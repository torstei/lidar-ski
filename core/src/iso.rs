//! Software isometric renderer: draws the heightfield into an RGBA framebuffer that JS blits
//! to a canvas. Cells are drawn back to front (painter's algorithm), which is exact for a
//! heightfield of columns seen from above.

use crate::noise::{rand01, smoothstep};
use crate::world::{World, flag, terrain};

pub struct Iso {
    pub fb: Vec<u32>,
    /// Cell index + 1 per pixel, 0 where no cell was drawn; used for picking.
    pub ids: Vec<u32>,
    pub fw: usize,
    pub fh: usize,
    /// Camera centre in cell coordinates.
    pub cx: f32,
    pub cy: f32,
    pub zoom: f32,
    /// Quarter turns, 0…3.
    pub rot: u32,
    pub smooth: bool,
    pub step_m: f32,
    pub exag: f32,
    pub winter: bool,
    pub trees: bool,
}

impl Default for Iso {
    fn default() -> Self {
        Iso {
            fb: Vec::new(),
            ids: Vec::new(),
            fw: 0,
            fh: 0,
            cx: 0.0,
            cy: 0.0,
            zoom: 1.0,
            rot: 0,
            smooth: false,
            step_m: 4.0,
            exag: 2.0,
            winter: false,
            trees: true,
        }
    }
}

impl Iso {
    pub fn resize(&mut self, fw: usize, fh: usize) {
        self.fw = fw;
        self.fh = fh;
        self.fb = vec![0; fw * fh];
        self.ids = vec![0; fw * fh];
    }

    fn half_width(&self) -> f32 {
        16.0 * self.zoom
    }

    /// Screen-pixel offset to a vector in rotated cell coordinates.
    fn screen_to_rot(&self, dx: f32, dy: f32) -> (f32, f32) {
        let hw = self.half_width();
        let hh = hw * 0.5;
        ((dx / hw + dy / hh) * 0.5, (dy / hh - dx / hw) * 0.5)
    }

    pub fn pan(&mut self, w: &World, dx: f32, dy: f32) {
        let (rx, ry) = self.screen_to_rot(dx, dy);
        let (wx, wy) = rot_vec_to_world(self.rot, rx, ry);
        self.cx = (self.cx - wx).clamp(0.0, (w.w - 1) as f32);
        self.cy = (self.cy - wy).clamp(0.0, (w.h - 1) as f32);
    }

    /// Zoom by `factor`, keeping the ground under screen point (sx, sy) in place.
    pub fn zoom_at(&mut self, w: &World, factor: f32, sx: f32, sy: f32) {
        let (ox, oy) = (sx - self.fw as f32 * 0.5, sy - self.fh as f32 * 0.5);
        let before = self.screen_to_rot(ox, oy);
        self.zoom = (self.zoom * factor).clamp(0.04, 8.0);
        let after = self.screen_to_rot(ox, oy);
        let (wx, wy) = rot_vec_to_world(self.rot, before.0 - after.0, before.1 - after.1);
        self.cx = (self.cx + wx).clamp(0.0, (w.w - 1) as f32);
        self.cy = (self.cy + wy).clamp(0.0, (w.h - 1) as f32);
    }

    pub fn pick(&self, sx: i32, sy: i32) -> i32 {
        if sx < 0 || sy < 0 || sx as usize >= self.fw || sy as usize >= self.fh {
            return -1;
        }
        self.ids[sy as usize * self.fw + sx as usize] as i32 - 1
    }
}

/// Rotated-grid vector to world-grid vector.
fn rot_vec_to_world(rot: u32, dx: f32, dy: f32) -> (f32, f32) {
    match rot & 3 {
        0 => (dx, dy),
        1 => (-dy, dx),
        2 => (-dx, -dy),
        _ => (dy, -dx),
    }
}

fn world_vec_to_rot(rot: u32, dx: f32, dy: f32) -> (f32, f32) {
    match rot & 3 {
        0 => (dx, dy),
        1 => (dy, -dx),
        2 => (-dx, -dy),
        _ => (-dy, dx),
    }
}

struct View {
    rot: u32,
    w: usize,
    h: usize,
    rw: usize,
    rh: usize,
    hw: f32,
    hh: f32,
    zs: f32,
    obj_zs: f32,
    zref: f32,
    crx: f32,
    cry: f32,
    ox: f32,
    oy: f32,
}

impl View {
    fn to_world(&self, rx: usize, ry: usize) -> (usize, usize) {
        match self.rot & 3 {
            0 => (rx, ry),
            1 => (self.w - 1 - ry, rx),
            2 => (self.w - 1 - rx, self.h - 1 - ry),
            _ => (ry, self.h - 1 - rx),
        }
    }

    fn screen(&self, rx: f32, ry: f32, z: f32) -> (f32, f32) {
        (
            (rx - ry - (self.crx - self.cry)) * self.hw + self.ox,
            (rx + ry - (self.crx + self.cry)) * self.hh - (z - self.zref) * self.zs + self.oy,
        )
    }

    fn elev_rot(&self, world: &World, rx: i64, ry: i64) -> f32 {
        let rx = rx.clamp(0, self.rw as i64 - 1) as usize;
        let ry = ry.clamp(0, self.rh as i64 - 1) as usize;
        let (x, y) = self.to_world(rx, ry);
        world.e(x, y)
    }
}

type Rgb = [f32; 3];
type P = (f32, f32);

struct Light {
    amb: Rgb,
    sun: Rgb,
    dir: [f32; 3],
}

impl Light {
    fn new(sun: [f32; 3]) -> Self {
        let day = smoothstep(-0.1, 0.17, sun[2]);
        let warm = 1.0 - smoothstep(0.05, 0.5, sun[2]);
        let s = 0.85 * day;
        let a = 0.22 + 0.3 * day;
        Light {
            amb: [a * 0.85, a * 0.92, a * 1.08],
            sun: [s, s * (0.95 - 0.2 * warm), s * (0.88 - 0.42 * warm)],
            dir: sun,
        }
    }

    fn mix(&self, ambient: f32, direct: f32) -> Rgb {
        [
            self.amb[0] * ambient + self.sun[0] * direct,
            self.amb[1] * ambient + self.sun[1] * direct,
            self.amb[2] * ambient + self.sun[2] * direct,
        ]
    }

    fn face(&self, nx: f32, ny: f32, vis: f32) -> Rgb {
        self.mix(0.75, (nx * self.dir[0] + ny * self.dir[1]).max(0.0) * vis)
    }
}

fn rgb(r: u8, g: u8, b: u8) -> Rgb {
    [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0]
}

fn lerp3(a: Rgb, b: Rgb, t: f32) -> Rgb {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

fn pack(c: Rgb, l: Rgb) -> u32 {
    let ch = |v: f32| (v.clamp(0.0, 1.0) * 255.0) as u32;
    ch(c[0] * l[0]) | ch(c[1] * l[1]) << 8 | ch(c[2] * l[2]) << 16 | 0xff00_0000
}

fn cell_colour(t: u8, f: u16, winter: bool, x: usize, y: usize) -> Rgb {
    let base = if winter {
        match t {
            terrain::FOREST => rgb(214, 222, 232),
            terrain::WATER => rgb(200, 218, 232),
            terrain::BUILT => rgb(212, 212, 216),
            terrain::ROCK => rgb(176, 180, 186),
            _ => rgb(238, 242, 248),
        }
    } else {
        match t {
            terrain::FOREST => rgb(46, 80, 42),
            terrain::OPEN => rgb(150, 170, 90),
            terrain::FARMLAND => {
                if rand01((x / 5) as i32, (y / 5) as i32, 3) < 0.5 {
                    rgb(200, 186, 108)
                } else {
                    rgb(132, 162, 72)
                }
            }
            terrain::BOG => rgb(140, 140, 96),
            terrain::WATER => rgb(58, 108, 160),
            terrain::BUILT => rgb(170, 162, 150),
            _ => rgb(150, 150, 146),
        }
    };
    let overlay = if f & flag::ROAD != 0 {
        Some((if winter { rgb(130, 124, 118) } else { rgb(92, 92, 98) }, 1.0))
    } else if f & flag::RAIL != 0 {
        Some((rgb(84, 72, 66), 1.0))
    } else if f & flag::FOREST_ROAD != 0 {
        Some((if winter { rgb(252, 252, 255) } else { rgb(152, 126, 90) }, 1.0))
    } else if f & flag::STREAM != 0 {
        Some((if winter { rgb(200, 216, 230) } else { rgb(70, 120, 170) }, 0.75))
    } else if f & flag::PISTE != 0 {
        Some((if winter { rgb(252, 253, 255) } else { rgb(176, 196, 120) }, 0.8))
    } else if f & flag::PATH != 0 {
        Some((if winter { rgb(244, 246, 250) } else { rgb(176, 150, 108) }, 0.5))
    } else {
        None
    };
    let c = match overlay {
        Some((o, a)) => lerp3(base, o, a),
        None => base,
    };
    let v = 0.94 + 0.12 * rand01(x as i32, y as i32, 7);
    [c[0] * v, c[1] * v, c[2] * v]
}

struct Target<'a> {
    fb: &'a mut [u32],
    ids: &'a mut [u32],
    fw: usize,
    fh: usize,
}

impl Target<'_> {
    /// Fills a triangle, computing each row's span analytically from the three edges.
    fn tri(&mut self, a: P, b: P, c: P, col: u32, id: u32) {
        let area = (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0);
        if area.abs() < 1e-6 {
            return;
        }
        let (b, c) = if area < 0.0 { (c, b) } else { (b, c) };
        let miny = a.1.min(b.1).min(c.1).floor().max(0.0) as i32;
        let maxy = a.1.max(b.1).max(c.1).ceil().min(self.fh as f32 - 1.0) as i32;
        let minx = a.0.min(b.0).min(c.0).floor().max(0.0);
        let maxx = a.0.max(b.0).max(c.0).ceil().min(self.fw as f32 - 1.0);
        if minx > maxx {
            return;
        }
        let edges = [(a, b), (b, c), (c, a)];
        for py in miny..=maxy {
            let y = py as f32 + 0.5;
            let (mut lo, mut hi) = (minx, maxx + 1.0);
            let mut empty = false;
            for &(p, q) in &edges {
                // Inside when (q-p) x (r-p) >= 0, linear in r.x: A * x + B >= 0.
                let a_ = -(q.1 - p.1);
                let b_ = (q.0 - p.0) * (y - p.1) + (q.1 - p.1) * p.0;
                if a_ > 1e-9 {
                    lo = lo.max(-b_ / a_);
                } else if a_ < -1e-9 {
                    hi = hi.min(-b_ / a_);
                } else if b_ < 0.0 {
                    empty = true;
                }
            }
            if empty {
                continue;
            }
            let x0 = (lo - 0.5).ceil().max(minx) as usize;
            let x1 = (hi - 0.5).floor().min(maxx) as i64;
            if (x1 as f32) < x0 as f32 {
                continue;
            }
            let row = py as usize * self.fw;
            self.fb[row + x0..=row + x1 as usize].fill(col);
            self.ids[row + x0..=row + x1 as usize].fill(id);
        }
    }

    fn quad(&mut self, a: P, b: P, c: P, d: P, col: u32, id: u32) {
        self.tri(a, b, c, col, id);
        self.tri(a, c, d, col, id);
    }
}

pub fn render(world: &World, iso: &mut Iso) {
    let (fw, fh) = (iso.fw, iso.fh);
    if fw == 0 || fh == 0 {
        return;
    }
    let bg = if iso.winter { 0xff3a_3028 } else { 0xff2a_2420 };
    iso.fb.fill(bg);
    iso.ids.fill(0);

    let rot = iso.rot & 3;
    let (rw, rh) = if rot % 2 == 0 { (world.w, world.h) } else { (world.h, world.w) };
    let hw = iso.half_width();
    let hh = hw * 0.5;
    let px_per_m = hw / world.cell_m * 1.22;
    let (crx, cry) = {
        let (wm, hm) = ((world.w - 1) as f32, (world.h - 1) as f32);
        match rot {
            0 => (iso.cx, iso.cy),
            1 => (iso.cy, wm - iso.cx),
            2 => (wm - iso.cx, hm - iso.cy),
            _ => (hm - iso.cy, iso.cx),
        }
    };
    let v = View {
        rot,
        w: world.w,
        h: world.h,
        rw,
        rh,
        hw,
        hh,
        zs: px_per_m * iso.exag,
        obj_zs: px_per_m * 1.3,
        zref: world.height(iso.cx, iso.cy),
        crx,
        cry,
        ox: fw as f32 * 0.5,
        oy: fh as f32 * 0.5,
    };
    let light = Light::new(world.sun);
    let base_z = world.min_e - 20.0;
    let top_z = |x: usize, y: usize| -> f32 {
        let e = world.e(x, y);
        if iso.smooth { e } else { (e / iso.step_m).round() * iso.step_m }
    };
    let wall_col = if iso.winter { rgb(178, 182, 192) } else { rgb(122, 98, 72) };
    let face_rx = rot_vec_to_world(rot, 1.0, 0.0);
    let face_ry = rot_vec_to_world(rot, 0.0, 1.0);
    // Which half of a tree faces the sun on screen.
    let sun_rot = world_vec_to_rot(rot, world.sun[0], world.sun[1]);
    let sun_right = sun_rot.0 - sun_rot.1 > 0.0;
    let draw_trees = iso.trees && hw >= 4.0;

    let mut t = Target { fb: &mut iso.fb, ids: &mut iso.ids, fw, fh };
    let max_lift = (world.max_e - v.zref).max(0.0) * v.zs + 30.0 * v.obj_zs;
    let max_drop = (v.zref - base_z).max(0.0) * v.zs;
    let c_sum = crx + cry;
    let c_diff = crx - cry;

    for d in 0..(rw + rh - 1) as i64 {
        let base_y = (d as f32 - c_sum) * hh + v.oy;
        if base_y - hh - max_lift > fh as f32 {
            break;
        }
        if base_y + hh + max_drop < 0.0 {
            continue;
        }
        let kmin = ((-v.ox - 2.0 * hw) / hw + c_diff).floor() as i64;
        let kmax = ((fw as f32 - v.ox + 2.0 * hw) / hw + c_diff).ceil() as i64;
        let lo = ((d + kmin) as f32 / 2.0).ceil() as i64;
        let hi = ((d + kmax) as f32 / 2.0).floor() as i64;
        let lo = lo.max(0).max(d - (rh as i64 - 1));
        let hi = hi.min(rw as i64 - 1).min(d);
        for rx in lo..=hi {
            let ry = d - rx;
            let (rxu, ryu) = (rx as usize, ry as usize);
            let (x, y) = v.to_world(rxu, ryu);
            let i = y * world.w + x;
            let id = i as u32 + 1;
            let n = world.normals[i];
            let lam = (n[0] * light.dir[0] + n[1] * light.dir[1] + n[2] * light.dir[2]).max(0.0);
            let vis = world.vis[i];
            let top_light = light.mix(world.ao[i], lam * vis);
            let col = pack(cell_colour(world.terrain[i], world.flags[i], iso.winter, x, y), top_light);
            let (sx, sy) = v.screen(rx as f32, ry as f32, v.zref);

            let ground_z;
            if !iso.smooth {
                let zt = top_z(x, y);
                ground_z = zt;
                let lift = (zt - v.zref) * v.zs;
                let (pn, pe, ps, pw) = ((sx, sy - hh - lift), (sx + hw, sy - lift), (sx, sy + hh - lift), (sx - hw, sy - lift));
                t.quad(pn, pe, ps, pw, col, id);
                let zn = if rxu + 1 < rw {
                    let (nx, ny) = v.to_world(rxu + 1, ryu);
                    top_z(nx, ny)
                } else {
                    base_z
                };
                if zn < zt {
                    let drop = (zt - zn) * v.zs;
                    let c = pack(wall_col, light.face(face_rx.0, face_rx.1, vis));
                    t.quad(pe, ps, (ps.0, ps.1 + drop), (pe.0, pe.1 + drop), c, id);
                }
                let zn = if ryu + 1 < rh {
                    let (nx, ny) = v.to_world(rxu, ryu + 1);
                    top_z(nx, ny)
                } else {
                    base_z
                };
                if zn < zt {
                    let drop = (zt - zn) * v.zs;
                    let c = pack(wall_col, light.face(face_ry.0, face_ry.1, vis));
                    t.quad(ps, pw, (pw.0, pw.1 + drop), (ps.0, ps.1 + drop), c, id);
                }
            } else {
                let e = |dx: i64, dy: i64| v.elev_rot(world, rx + dx, ry + dy);
                let hn = (e(-1, -1) + e(0, -1) + e(-1, 0) + e(0, 0)) * 0.25;
                let he = (e(0, -1) + e(1, -1) + e(0, 0) + e(1, 0)) * 0.25;
                let hs = (e(0, 0) + e(1, 0) + e(0, 1) + e(1, 1)) * 0.25;
                let hwz = (e(-1, 0) + e(0, 0) + e(-1, 1) + e(0, 1)) * 0.25;
                ground_z = world.e(x, y);
                let l = |z: f32| (z - v.zref) * v.zs;
                let (pn, pe, ps, pw) = ((sx, sy - hh - l(hn)), (sx + hw, sy - l(he)), (sx, sy + hh - l(hs)), (sx - hw, sy - l(hwz)));
                t.tri(pn, pe, ps, col, id);
                t.tri(pn, ps, pw, col, id);
                if rxu + 1 == rw {
                    let c = pack(wall_col, light.face(face_rx.0, face_rx.1, vis));
                    t.quad(pe, ps, (ps.0, sy + hh - l(base_z)), (pe.0, sy - l(base_z)), c, id);
                }
                if ryu + 1 == rh {
                    let c = pack(wall_col, light.face(face_ry.0, face_ry.1, vis));
                    t.quad(ps, pw, (pw.0, sy - l(base_z)), (ps.0, sy + hh - l(base_z)), c, id);
                }
            }

            let f = world.flags[i];
            let blocked = flag::ROAD | flag::FOREST_ROAD | flag::RAIL | flag::BUILDING | flag::PISTE | flag::ROADSIDE;
            if draw_trees && world.terrain[i] == terrain::FOREST && f & blocked == 0 {
                let mut trees = [(0.0f32, 0.0f32, 0.0f32); 2];
                for (k, tr) in trees.iter_mut().enumerate() {
                    let jx = rand01(x as i32, y as i32, 11 + k as u32 * 2) - 0.5;
                    let jy = rand01(x as i32, y as i32, 12 + k as u32 * 2) - 0.5;
                    let (jx, jy) = (jx * 0.7, jy * 0.7);
                    let (drx, dry) = world_vec_to_rot(rot, jx, jy);
                    let size = 11.0 + 9.0 * rand01(x as i32, y as i32, 31 + k as u32);
                    *tr = (drx, dry, size);
                }
                if trees[0].0 + trees[0].1 > trees[1].0 + trees[1].1 {
                    trees.swap(0, 1);
                }
                for (drx, dry, size) in trees {
                    let gz = if iso.smooth {
                        let (wx, wy) = rot_vec_to_world(rot, drx, dry);
                        world.height(x as f32 + wx, y as f32 + wy)
                    } else {
                        ground_z
                    };
                    let base = v.screen(rx as f32 + drx, ry as f32 + dry, gz);
                    tree(&mut t, base, size * v.obj_zs, iso.winter, sun_right, &light, vis, id);
                }
            }
            if f & flag::BUILDING != 0 && hw >= 3.0 {
                house(&mut t, &v, rx as f32, ry as f32, ground_z, x, y, &light, vis, face_rx, face_ry, id);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn tree(t: &mut Target, base: P, height: f32, winter: bool, sun_right: bool, light: &Light, vis: f32, id: u32) {
    let (bx, by) = base;
    let width = height * 0.42;
    let col = if winter { lerp3(rgb(40, 70, 50), rgb(230, 236, 244), 0.35) } else { rgb(34, 70, 40) };
    let lit = pack(col, light.mix(0.9, 0.8 * vis));
    let dark = pack(col, light.mix(0.7, 0.15 * vis));
    let (left, right) = if sun_right { (dark, lit) } else { (lit, dark) };
    let trunk = pack(rgb(80, 60, 40), light.mix(0.8, 0.3 * vis));
    t.quad((bx - width * 0.06, by - height * 0.2), (bx + width * 0.06, by - height * 0.2), (bx + width * 0.06, by), (bx - width * 0.06, by), trunk, id);
    for (apex, base_y, w) in [(0.72, 0.15, 1.0), (1.0, 0.48, 0.72)] {
        let ap = (bx, by - height * apex);
        let yb = by - height * base_y;
        let hw = width * 0.5 * w;
        t.tri(ap, (bx - hw, yb), (bx, yb), left, id);
        t.tri(ap, (bx, yb), (bx + hw, yb), right, id);
    }
}

#[allow(clippy::too_many_arguments)]
fn house(t: &mut Target, v: &View, rx: f32, ry: f32, gz: f32, x: usize, y: usize, light: &Light, vis: f32, face_rx: (f32, f32), face_ry: (f32, f32), id: u32) {
    let r = rand01(x as i32, y as i32, 51);
    let wall = if r < 0.45 {
        rgb(164, 52, 40)
    } else if r < 0.8 {
        rgb(226, 220, 204)
    } else {
        rgb(214, 178, 88)
    };
    let roof = rgb(62, 58, 58);
    let (a, b) = (0.24, 0.17);
    let h = 6.5 * v.obj_zs;
    let ridge = 3.0 * v.obj_zs;
    let p = |dx: f32, dy: f32, lift: f32| {
        let s = v.screen(rx + dx, ry + dy, gz);
        (s.0, s.1 - lift)
    };
    let (ne_g, se_g, sw_g) = (p(a, -b, 0.0), p(a, b, 0.0), p(-a, b, 0.0));
    let (nw_t, ne_t, se_t, sw_t) = (p(-a, -b, h), p(a, -b, h), p(a, b, h), p(-a, b, h));
    t.quad(ne_t, se_t, se_g, ne_g, pack(wall, light.face(face_rx.0, face_rx.1, vis)), id);
    t.quad(se_t, sw_t, sw_g, se_g, pack(wall, light.face(face_ry.0, face_ry.1, vis)), id);
    let apex = p(0.0, 0.0, h + ridge);
    let back = pack(roof, light.mix(0.9, 0.5 * vis));
    t.tri(nw_t, ne_t, apex, back, id);
    t.tri(sw_t, nw_t, apex, back, id);
    t.tri(ne_t, se_t, apex, pack(roof, light.face(face_rx.0, face_rx.1, vis)), id);
    t.tri(se_t, sw_t, apex, pack(roof, light.face(face_ry.0, face_ry.1, vis)), id);
}
