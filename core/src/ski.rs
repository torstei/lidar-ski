//! Downhill skier physics on the heightfield. Positions are metres with (0, 0) at the centre of
//! cell (0, 0), x east, y south, z up.
//!
//! The skier is a point mass. On snow, gravity and the normal force give the downhill pull;
//! the skis' edges resist sideways sliding up to a grip limit (carving below it, skidding
//! above); snow friction and air drag slow it down. The skier leaves the ground when the
//! surface curves away faster than gravity can pull it along.

use crate::v3::{V3, add, cross, dot, norm, scale};
use crate::world::World;

const G: f32 = 9.81;
const SUBSTEP: f32 = 1.0 / 240.0;
const SNOW_FRICTION: f32 = 0.045;
const PLOUGH_FRICTION: f32 = 0.35;
/// Air drag per metre: ½ ρ CdA / m for an 80 kg skier, standing and tucked.
const DRAG_STANDING: f32 = 0.0045;
const DRAG_TUCKED: f32 = 0.0019;
/// How fast the edges cancel sideways velocity, and the most sideways force they can hold.
const EDGE_GRIP: f32 = 9.0;
const MAX_EDGE_ACCEL: f32 = 16.0;
const LANDING_CRASH_SPEED: f32 = 10.0;
const SKIER_RADIUS: f32 = 0.35;

#[derive(Default)]
pub struct Skier {
    pub pos: [f32; 3],
    pub vel: [f32; 3],
    /// Direction the skis point, radians from east towards south.
    pub heading: f32,
    pub airborne: bool,
    pub crashed: bool,
    airtime: f32,
    slip: f32,
    /// Published for JS: see `ski_state_ptr`.
    pub state: [f32; 16],
}

/// Physics uses the smoothed bilinear surface: the drawn mesh has a crease at every triangle
/// edge, which would bounce a fast skier into the air at each one.
fn ground(w: &World, x: f32, y: f32) -> f32 {
    w.height(x / w.cell_m, y / w.cell_m)
}

fn normal(w: &World, x: f32, y: f32) -> V3 {
    let e = w.cell_m;
    let gx = (ground(w, x + e, y) - ground(w, x - e, y)) / (2.0 * e);
    let gy = (ground(w, x, y + e) - ground(w, x, y - e)) / (2.0 * e);
    norm([-gx, -gy, 1.0])
}

impl Skier {
    pub fn reset(&mut self, w: &World, x: f32, y: f32, heading: f32) {
        self.pos = [x, y, ground(w, x, y)];
        self.vel = [0.0; 3];
        self.heading = heading;
        self.airborne = false;
        self.crashed = false;
        self.airtime = 0.0;
        self.publish(w);
    }

    /// Back on your feet a few metres uphill of where you fell, at rest.
    pub fn get_up(&mut self, w: &World) {
        if !self.crashed {
            return;
        }
        let (dx, dy) = (self.heading.cos(), self.heading.sin());
        let (x, y) = (self.pos[0] - dx * 3.0, self.pos[1] - dy * 3.0);
        self.reset(w, x, y, self.heading);
    }

    /// Advances by `dt` seconds. `steer` is -1 (left) … 1 (right); `tuck` and `brake` are 0 … 1.
    /// Returns 0 on snow, 1 in the air, 2 crashed.
    pub fn step(&mut self, w: &World, dt: f32, steer: f32, tuck: f32, brake: f32) -> u32 {
        if !self.crashed {
            let n = (dt / SUBSTEP).ceil().clamp(1.0, 32.0) as usize;
            let h = dt / n as f32;
            for _ in 0..n {
                self.substep(w, h, steer, tuck, brake);
                if self.crashed {
                    break;
                }
            }
        }
        self.publish(w);
        if self.crashed {
            2
        } else if self.airborne {
            1
        } else {
            0
        }
    }

    fn substep(&mut self, w: &World, h: f32, steer: f32, tuck: f32, brake: f32) {
        let speed = dot(self.vel, self.vel).sqrt();
        let turn_rate = if self.airborne { 0.8 } else { 2.6 / (1.0 + speed / 14.0) + if speed < 2.0 { 1.2 } else { 0.0 } };
        self.heading += steer * turn_rate * h;
        let drag = DRAG_STANDING + (DRAG_TUCKED - DRAG_STANDING) * tuck;
        let mut a = add([0.0, 0.0, -G], scale(self.vel, -drag * speed));

        if self.airborne {
            self.airtime += h;
            self.vel = add(self.vel, scale(a, h));
            self.pos = add(self.pos, scale(self.vel, h));
            let g = ground(w, self.pos[0], self.pos[1]);
            if self.pos[2] <= g {
                let n = normal(w, self.pos[0], self.pos[1]);
                let vn = dot(self.vel, n);
                if vn < -LANDING_CRASH_SPEED {
                    self.crash();
                    return;
                }
                self.vel = add(self.vel, scale(n, -vn.min(0.0)));
                self.pos[2] = g;
                self.airborne = false;
            }
        } else {
            self.airtime = 0.0;
            let n = normal(w, self.pos[0], self.pos[1]);
            self.vel = add(self.vel, scale(n, -dot(self.vel, n)));
            // The snow pushes back against whatever presses into it.
            let an = dot(a, n);
            let normal_force = (-an).max(0.0);
            a = add(a, scale(n, normal_force));

            let skis = norm([self.heading.cos(), self.heading.sin(), 0.0]);
            let along = norm(add(skis, scale(n, -dot(skis, n))));
            let side = cross(n, along);
            let v_side = dot(self.vel, side);
            let edge = (-v_side * EDGE_GRIP * (1.0 - 0.5 * brake)).clamp(-MAX_EDGE_ACCEL, MAX_EDGE_ACCEL);
            self.slip = (v_side.abs() - MAX_EDGE_ACCEL / EDGE_GRIP).max(0.0);
            a = add(a, scale(side, edge));

            let v_along = dot(self.vel, along);
            if tuck > 0.0 && v_along < 4.0 {
                a = add(a, scale(along, 2.2 * tuck));
            }

            let friction = (SNOW_FRICTION + PLOUGH_FRICTION * brake) * normal_force;
            let mut vel = add(self.vel, scale(a, h));
            let sp = dot(vel, vel).sqrt();
            vel = if sp > friction * h { scale(vel, 1.0 - friction * h / sp) } else { [0.0; 3] };
            self.vel = vel;
            self.pos = add(self.pos, scale(self.vel, h));

            let g = ground(w, self.pos[0], self.pos[1]);
            let n2 = normal(w, self.pos[0], self.pos[1]);
            let leaving = dot(self.vel, n2);
            // Staying on a convex surface needs a centripetal pull; gravity is all there is.
            if leaving > G * n2[2] * h * 1.5 && self.pos[2] >= g - 0.05 {
                self.airborne = true;
            } else {
                self.vel = add(self.vel, scale(n2, -leaving));
                self.pos[2] = g;
            }
        }

        let (wm, hm) = ((w.w - 1) as f32 * w.cell_m, (w.h - 1) as f32 * w.cell_m);
        if self.pos[0] < 0.0 || self.pos[1] < 0.0 || self.pos[0] > wm || self.pos[1] > hm {
            self.pos[0] = self.pos[0].clamp(0.0, wm);
            self.pos[1] = self.pos[1].clamp(0.0, hm);
            self.vel = [0.0; 3];
        }
        if let Some(_tree) = w.colliders.hit(self.pos[0], self.pos[1], SKIER_RADIUS) {
            let g = ground(w, self.pos[0], self.pos[1]);
            if self.pos[2] - g < 6.0 {
                self.crash();
            }
        }
    }

    fn crash(&mut self) {
        self.crashed = true;
        self.airborne = false;
        self.vel = [0.0; 3];
    }

    fn publish(&mut self, w: &World) {
        let on_mesh = w.surface_height(self.pos[0] / w.cell_m, self.pos[1] / w.cell_m);
        let z = if self.airborne { self.pos[2].max(on_mesh) } else { on_mesh };
        let n = normal(w, self.pos[0], self.pos[1]);
        self.state = [
            self.pos[0],
            self.pos[1],
            z,
            self.vel[0],
            self.vel[1],
            self.vel[2],
            self.heading,
            dot(self.vel, self.vel).sqrt(),
            f32::from(u8::from(self.airborne)),
            f32::from(u8::from(self.crashed)),
            self.airtime,
            n[0],
            n[1],
            n[2],
            self.slip,
            0.0,
        ];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A plane falling towards the east at the given slope.
    fn slope(grade: f32) -> World {
        let mut w = World::new(200, 50, 2.0);
        for y in 0..50 {
            for x in 0..200 {
                w.elev_raw[y * 200 + x] = 500.0 - x as f32 * 2.0 * grade;
            }
        }
        w.prepare();
        w
    }

    #[test]
    fn straight_run_accelerates_downhill() {
        let w = slope(0.3);
        let mut s = Skier::default();
        s.reset(&w, 20.0, 50.0, 0.0);
        for _ in 0..180 {
            s.step(&w, 1.0 / 60.0, 0.0, 0.0, 0.0);
        }
        // g·sin θ − μ·g·cos θ ≈ 2.4 m/s² on a 30 % grade: about 7 m/s and 11 m after 3 s.
        assert!((s.pos[0] - 20.0 - 10.8).abs() < 1.0, "expected ~10.8 m, moved {}", s.pos[0] - 20.0);
        assert!((s.state[7] - 7.2).abs() < 0.6, "expected ~7.2 m/s, got {}", s.state[7]);
        assert!(!s.airborne && !s.crashed);
    }

    #[test]
    fn skis_across_the_slope_hold_their_line() {
        let w = slope(0.3);
        let mut s = Skier::default();
        s.reset(&w, 100.0, 20.0, std::f32::consts::FRAC_PI_2);
        s.vel = [0.0, 10.0, 0.0];
        for _ in 0..60 {
            s.step(&w, 1.0 / 60.0, 0.0, 0.0, 0.0);
        }
        // A second at 10 m/s across a 30 % slope: carving skis barely drift downhill.
        assert!((s.pos[0] - 100.0).abs() < 2.0, "drifted to {}", s.pos[0]);
    }

    #[test]
    fn brake_stops_on_gentle_slope() {
        let w = slope(0.05);
        let mut s = Skier::default();
        s.reset(&w, 20.0, 50.0, 0.0);
        s.vel = [8.0, 0.0, -0.4];
        for _ in 0..600 {
            s.step(&w, 1.0 / 60.0, 0.0, 0.0, 1.0);
        }
        assert!(s.state[7] < 0.5, "still moving at {}", s.state[7]);
    }
}
