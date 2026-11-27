use crate::noise::smoothstep;
use crate::world::World;

const AO_DIRS: usize = 12;
const AO_RADII_M: [f32; 12] = [4.0, 9.0, 16.0, 25.0, 50.0, 90.0, 140.0, 200.0, 300.0, 450.0, 670.0, 1000.0];

/// Sky visibility per cell from the horizon angle in a ring of directions.
pub fn compute_ao(w: &mut World) {
    let dirs: Vec<(f32, f32)> = (0..AO_DIRS)
        .map(|d| {
            let a = d as f32 * std::f32::consts::TAU / AO_DIRS as f32;
            (a.cos(), a.sin())
        })
        .collect();
    let mut ao = vec![1.0f32; w.w * w.h];
    for y in 0..w.h {
        for x in 0..w.w {
            let h0 = w.e(x, y);
            let mut occ = 0.0;
            for &(dx, dy) in &dirs {
                let mut max_slope = 0.0f32;
                for r_m in AO_RADII_M {
                    if r_m < w.cell_m * 0.9 {
                        continue;
                    }
                    let r = r_m / w.cell_m;
                    let (sx, sy) = (x as f32 + dx * r, y as f32 + dy * r);
                    if !w.in_bounds(sx, sy) {
                        break;
                    }
                    max_slope = max_slope.max((w.height(sx, sy) - h0) / r_m);
                }
                occ += max_slope / (1.0 + max_slope * max_slope).sqrt();
            }
            ao[y * w.w + x] = 1.0 - occ / AO_DIRS as f32;
        }
    }
    w.ao = ao;
    pack_shade(w);
}

/// Sun visibility per cell by marching a ray towards the sun across the heightfield.
/// Azimuth is degrees clockwise from north; altitude is degrees above the horizon.
pub fn compute_sun(w: &mut World, azimuth_deg: f32, altitude_deg: f32) {
    let (az, alt) = (azimuth_deg.to_radians(), altitude_deg.to_radians());
    w.sun = [az.sin() * alt.cos(), -az.cos() * alt.cos(), alt.sin()];
    if alt <= 0.0 {
        w.vis.fill(0.0);
        w.vis_terrain.fill(0.0);
        pack_shade(w);
        return;
    }
    // On the ground, trees shade the snow; trees themselves are only shaded by terrain.
    let vis = march_sun(w, az, alt, |fx, fy| w.occluder_height(fx, fy), w.max_occluder, 1);
    // Terrain shadows are broad and only light the trees, so a sparser grid is enough.
    let vis_terrain = if w.has_canopy {
        let every = ((8.0 / w.cell_m) as usize).max(1);
        march_sun(w, az, alt, |fx, fy| w.height(fx, fy), w.max_e, every)
    } else {
        vis.clone()
    };
    w.vis = vis;
    w.vis_terrain = vis_terrain;
    pack_shade(w);
}

/// Sun visibility for every `every`-th cell in each direction, interpolated in between.
fn march_sun(w: &World, az: f32, alt: f32, occluder: impl Fn(f32, f32) -> f32, max_h: f32, every: usize) -> Vec<f32> {
    let (mut dx, mut dy) = (az.sin(), -az.cos());
    let m = dx.abs().max(dy.abs());
    dx /= m;
    dy /= m;
    let step_m = (dx * dx + dy * dy).sqrt() * w.cell_m;
    let rise = alt.tan() * step_m;
    // Angular softness, wide enough to hide the cell grid in the shadow edges.
    let soft = 0.015;
    let (wf, hf) = ((w.w - 1) as f32, (w.h - 1) as f32);
    let max_stride = (50.0 / w.cell_m).max(1.0);
    let (cw, ch) = ((w.w - 1).div_ceil(every) + 1, (w.h - 1).div_ceil(every) + 1);
    let mut coarse = vec![1.0f32; cw * ch];
    for cy in 0..ch {
        for cx in 0..cw {
            let (x, y) = ((cx * every).min(w.w - 1), (cy * every).min(w.h - 1));
            let mut ray = w.e(x, y) + 1.0;
            let (mut px, mut py, mut dist) = (x as f32, y as f32, 0.0f32);
            let mut clear = f32::MAX;
            // Steps grow with distance: far occluders only need to be found, not resolved.
            let mut stride = 1.0f32;
            loop {
                px += dx * stride;
                py += dy * stride;
                ray += rise * stride;
                dist += step_m * stride;
                stride = (stride * 1.04).min(max_stride);
                if px < 0.0 || py < 0.0 || px > wf || py > hf || ray > max_h {
                    break;
                }
                let c = (ray - occluder(px, py)) / dist;
                if c < clear {
                    clear = c;
                    if clear < -soft {
                        break;
                    }
                }
            }
            coarse[cy * cw + cx] = if clear == f32::MAX { 1.0 } else { smoothstep(-soft, soft, clear) };
        }
    }
    if every == 1 {
        return coarse;
    }
    let mut vis = vec![1.0f32; w.w * w.h];
    for y in 0..w.h {
        let fy = y as f32 / every as f32;
        let (y0, ty) = ((fy as usize).min(ch - 2), fy.fract());
        for x in 0..w.w {
            let fx = x as f32 / every as f32;
            let (x0, tx) = ((fx as usize).min(cw - 2), fx.fract());
            let c = |i: usize, j: usize| coarse[j * cw + i];
            let a = c(x0, y0) + (c(x0 + 1, y0) - c(x0, y0)) * tx;
            let b = c(x0, y0 + 1) + (c(x0 + 1, y0 + 1) - c(x0, y0 + 1)) * tx;
            vis[y * w.w + x] = a + (b - a) * ty;
        }
    }
    vis
}

fn pack_shade(w: &mut World) {
    for i in 0..w.w * w.h {
        w.shade[i * 4] = (w.vis[i] * 255.0) as u8;
        w.shade[i * 4 + 1] = (w.ao[i].clamp(0.0, 1.0) * 255.0) as u8;
        w.shade[i * 4 + 2] = (w.vis_terrain[i] * 255.0) as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A ridge running north–south in the middle of a flat plain.
    fn ridge() -> World {
        let mut w = World::new(64, 64, 25.0);
        for y in 0..64 {
            for x in 0..64 {
                w.elev_raw[y * 64 + x] = if (30..34).contains(&x) { 300.0 } else { 100.0 };
            }
        }
        w.prepare();
        w
    }

    #[test]
    fn low_western_sun_shades_the_east_side_of_a_ridge() {
        let mut w = ridge();
        compute_sun(&mut w, 270.0, 10.0);
        assert!(w.vis[32 * 64 + 40] < 0.05, "east of ridge should be in shadow");
        assert!(w.vis[32 * 64 + 20] > 0.95, "west of ridge should be lit");
    }

    #[test]
    fn valley_floor_next_to_ridge_sees_less_sky_than_open_plain() {
        let w = ridge();
        assert!(w.ao[32 * 64 + 35] < w.ao[32 * 64 + 5]);
    }
}
