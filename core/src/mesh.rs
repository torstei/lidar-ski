//! Geometry and textures for the WebGL renderer. Coordinates are metres with x east, y up and
//! z south, centred on the map so that `uv = xz / (cell_m * size) + 0.5`.

use crate::noise::{fbm, rand01, smoothstep, value_noise};
use crate::world::{World, flag, line, terrain};

pub const SKIRT_DEPTH_M: f32 = 60.0;
/// Ground-texture alpha marking groomed snow (1.0 is open water).
const GROOMED_ALPHA: f32 = 0.25;
/// Instances are `[x, y, z, sx, sy, sz, rotation, palette index]`.
pub const INSTANCE_FLOATS: usize = 8;

#[derive(Default)]
pub struct MeshOut {
    /// Interleaved position (3) and normal (3).
    pub verts: Vec<f32>,
    pub idx: Vec<u32>,
    pub albedo: Vec<u8>,
    pub albedo_w: usize,
    pub albedo_h: usize,
    pub trees: Vec<f32>,
    pub houses: Vec<f32>,
}

struct Frame {
    ox: f32,
    oz: f32,
    base: f32,
    cell: f32,
    exag: f32,
}

impl Frame {
    fn new(w: &World, exag: f32) -> Self {
        Frame { ox: (w.w - 1) as f32 * 0.5, oz: (w.h - 1) as f32 * 0.5, base: w.min_e, cell: w.cell_m, exag }
    }
    fn pos(&self, fx: f32, fy: f32, e: f32) -> [f32; 3] {
        [(fx - self.ox) * self.cell, (e - self.base) * self.exag, (fy - self.oz) * self.cell]
    }
}

pub fn build_mesh(w: &World, exag: f32, out: &mut MeshOut) {
    let fr = Frame::new(w, exag);
    let (gw, gh) = (w.w, w.h);
    out.verts.clear();
    out.idx.clear();
    out.verts.reserve(gw * gh * 6 + (gw + gh) * 24);
    for y in 0..gh {
        for x in 0..gw {
            let p = fr.pos(x as f32, y as f32, w.e(x, y));
            let n = w.normal_at(x, y, exag);
            out.verts.extend_from_slice(&[p[0], p[1], p[2], n[0], n[2], n[1]]);
        }
    }
    for y in 0..gh - 1 {
        for x in 0..gw - 1 {
            let a = (y * gw + x) as u32;
            let b = a + 1;
            let c = a + gw as u32;
            let d = c + 1;
            out.idx.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }
    // Skirts down the four map edges, so the map reads as a block of land.
    let edges: [(Vec<(usize, usize)>, [f32; 3]); 4] = [
        ((0..gw).map(|x| (x, 0)).collect(), [0.0, 0.0, -1.0]),
        ((0..gw).map(|x| (x, gh - 1)).collect(), [0.0, 0.0, 1.0]),
        ((0..gh).map(|y| (0, y)).collect(), [-1.0, 0.0, 0.0]),
        ((0..gh).map(|y| (gw - 1, y)).collect(), [1.0, 0.0, 0.0]),
    ];
    for (cells, n) in edges {
        let first = (out.verts.len() / 6) as u32;
        for &(x, y) in &cells {
            let top = fr.pos(x as f32, y as f32, w.e(x, y));
            out.verts.extend_from_slice(&[top[0], top[1], top[2], n[0], n[1], n[2]]);
            out.verts.extend_from_slice(&[top[0], -SKIRT_DEPTH_M, top[2], n[0], n[1], n[2]]);
        }
        for k in 0..cells.len() as u32 - 1 {
            let (t0, b0, t1, b1) = (first + k * 2, first + k * 2 + 1, first + k * 2 + 2, first + k * 2 + 3);
            out.idx.extend_from_slice(&[t0, b0, t1, t1, b0, b1]);
        }
    }
}

type Rgb = [f32; 3];

fn rgb(r: u8, g: u8, b: u8) -> Rgb {
    [r as f32, g as f32, b as f32]
}

fn lerp(a: Rgb, b: Rgb, t: f32) -> Rgb {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

/// Ground colour (sRGB 0–255) and water amount for a land-cover class at a texel.
fn ground(t: u8, winter: bool, fx: f32, fy: f32, steep: f32) -> (Rgb, f32) {
    let n = fbm(fx * 0.8, fy * 0.8, 5, 3);
    let (c, water) = if winter {
        match t {
            terrain::WATER => (lerp(rgb(196, 212, 226), rgb(220, 230, 240), n), 0.0),
            terrain::FOREST => (lerp(rgb(196, 206, 218), rgb(224, 230, 238), n), 0.0),
            terrain::BUILT => (lerp(rgb(170, 170, 174), rgb(232, 236, 242), n), 0.0),
            terrain::ROCK => (lerp(rgb(120, 118, 116), rgb(226, 230, 236), n), 0.0),
            _ => (lerp(rgb(226, 232, 240), rgb(246, 248, 252), n), 0.0),
        }
    } else {
        match t {
            terrain::FOREST => (lerp(rgb(28, 38, 24), rgb(50, 58, 34), n), 0.0),
            terrain::OPEN => (lerp(rgb(92, 104, 58), rgb(132, 136, 84), n), 0.0),
            terrain::FARMLAND => {
                let (bx, by) = ((fx / 6.0).floor() as i32, (fy / 6.0).floor() as i32);
                let crop = rand01(bx, by, 17);
                let base = if crop < 0.35 {
                    rgb(196, 178, 102)
                } else if crop < 0.75 {
                    rgb(104, 124, 60)
                } else {
                    rgb(150, 128, 92)
                };
                let angle = rand01(bx, by, 19) * std::f32::consts::PI;
                let stripe = ((fx * angle.cos() + fy * angle.sin()) * 9.0).sin() * 0.5 + 0.5;
                (lerp(base, [base[0] * 0.85, base[1] * 0.85, base[2] * 0.85], stripe * 0.6), 0.0)
            }
            terrain::BOG => {
                let pool = value_noise(fx * 2.5, fy * 2.5, 9);
                if pool > 0.78 { (rgb(48, 62, 60), 0.6) } else { (lerp(rgb(110, 108, 70), rgb(146, 136, 92), n), 0.0) }
            }
            terrain::WATER => (rgb(26, 46, 56), 1.0),
            terrain::BUILT => (lerp(rgb(122, 120, 116), rgb(104, 128, 70), n), 0.0),
            _ => (lerp(rgb(108, 106, 100), rgb(150, 146, 138), n), 0.0),
        }
    };
    if water > 0.0 || steep <= 0.0 {
        return (c, water);
    }
    let rock = if winter { rgb(112, 112, 114) } else { rgb(116, 112, 104) };
    (lerp(c, rock, steep), water)
}

/// Land-cover class at a fractional cell position. Each class gets the bilinear weight of the
/// four surrounding cells plus noise and the strongest wins, so boundaries follow smooth,
/// irregular contours instead of the cell staircase.
fn blended_class(w: &World, fx: f32, fy: f32) -> u8 {
    let fx = fx.clamp(0.0, (w.w - 1) as f32);
    let fy = fy.clamp(0.0, (w.h - 1) as f32);
    let (x0, y0) = (fx as usize, fy as usize);
    let (x1, y1) = ((x0 + 1).min(w.w - 1), (y0 + 1).min(w.h - 1));
    let (tx, ty) = (fx - x0 as f32, fy - y0 as f32);
    let mut weight = [0.0f32; 8];
    for (x, y, k) in [(x0, y0, (1.0 - tx) * (1.0 - ty)), (x1, y0, tx * (1.0 - ty)), (x0, y1, (1.0 - tx) * ty), (x1, y1, tx * ty)] {
        weight[(w.terrain[y * w.w + x] as usize).min(7)] += k;
    }
    let mut best = (0u8, f32::MIN);
    for (c, &wt) in weight.iter().enumerate() {
        if wt <= 0.0 {
            continue;
        }
        let score = wt + (value_noise(fx * 1.7, fy * 1.7, 200 + c as u32) - 0.5) * 0.45;
        if score > best.1 {
            best = (c as u8, score);
        }
    }
    best.0
}

pub fn build_albedo(w: &World, scale: usize, winter: bool, out: &mut MeshOut) {
    let (tw, th) = (w.w * scale, w.h * scale);
    out.albedo_w = tw;
    out.albedo_h = th;
    out.albedo.clear();
    out.albedo.resize(tw * th * 4, 0);
    let s = scale as f32;
    // Steepness from 30° to 45°, where bare rock takes over.
    let (cos_lo, cos_hi) = (30f32.to_radians().cos(), 45f32.to_radians().cos());
    for ty in 0..th {
        for tx in 0..tw {
            let fx = (tx as f32 + 0.5) / s - 0.5;
            let fy = (ty as f32 + 0.5) / s - 0.5;
            let wx = fx + (fbm(fx * 0.3, fy * 0.3, 11, 3) - 0.5) * 1.2;
            let wy = fy + (fbm(fx * 0.3, fy * 0.3, 23, 3) - 0.5) * 1.2;
            let class = blended_class(w, wx, wy);
            let nx = (fx.round().max(0.0) as usize).min(w.w - 1);
            let ny = (fy.round().max(0.0) as usize).min(w.h - 1);
            let up = w.normals[ny * w.w + nx][2];
            let steep = ((cos_lo - up) / (cos_lo - cos_hi)).clamp(0.0, 1.0);
            let (mut c, mut water) = ground(class, winter, fx, fy, steep);
            if winter && w.flags[ny * w.w + nx] & flag::PISTE != 0 && water == 0.0 {
                c = lerp(c, rgb(244, 247, 252), 0.7);
                water = GROOMED_ALPHA;
            }
            let detail = 0.88 + 0.24 * value_noise(fx * 4.0, fy * 4.0, 41);
            let o = (ty * tw + tx) * 4;
            out.albedo[o] = (c[0] * detail).clamp(0.0, 255.0) as u8;
            out.albedo[o + 1] = (c[1] * detail).clamp(0.0, 255.0) as u8;
            out.albedo[o + 2] = (c[2] * detail).clamp(0.0, 255.0) as u8;
            out.albedo[o + 3] = (water * 255.0) as u8;
        }
    }
    draw_lines(w, scale, winter, out);
}

struct LineStyle {
    kind: u32,
    width_m: f32,
    colour: Rgb,
    alpha: f32,
    water: bool,
}

fn line_styles(winter: bool) -> Vec<LineStyle> {
    let st = |kind, width_m, colour, alpha, water| LineStyle { kind, width_m, colour, alpha, water };
    if winter {
        vec![
            st(line::PISTE, 30.0, rgb(252, 253, 255), 0.8, false),
            st(line::STREAM, 3.0, rgb(184, 198, 210), 0.4, false),
            st(line::PATH, 1.5, rgb(238, 242, 248), 0.6, false),
            st(line::FOREST_ROAD, 5.0, rgb(250, 252, 255), 1.0, false),
            st(line::GRAVEL_ROAD, 5.5, rgb(242, 244, 248), 1.0, false),
            st(line::ROAD, 7.0, rgb(150, 144, 138), 1.0, false),
            st(line::RAIL, 3.5, rgb(92, 86, 80), 1.0, false),
            st(line::LIFT, 4.0, rgb(214, 218, 226), 0.8, false),
        ]
    } else {
        vec![
            st(line::PISTE, 30.0, rgb(150, 172, 104), 0.45, false),
            st(line::STREAM, 3.0, rgb(30, 54, 64), 1.0, true),
            st(line::PATH, 1.5, rgb(150, 128, 94), 0.75, false),
            st(line::FOREST_ROAD, 4.0, rgb(140, 120, 90), 1.0, false),
            st(line::GRAVEL_ROAD, 5.5, rgb(150, 138, 120), 1.0, false),
            st(line::ROAD, 7.0, rgb(84, 84, 88), 1.0, false),
            st(line::RAIL, 3.5, rgb(70, 60, 54), 1.0, false),
            st(line::LIFT, 4.0, rgb(120, 116, 100), 0.6, false),
        ]
    }
}

/// Anti-aliased polylines. Each kind is drawn into a coverage mask first, so overlapping
/// segments of one line don't double up at the joints.
fn draw_lines(w: &World, scale: usize, winter: bool, out: &mut MeshOut) {
    let (tw, th) = (out.albedo_w, out.albedo_h);
    let mut mask = vec![0u8; tw * th];
    let s = scale as f32;
    let m_per_texel = w.cell_m / s;
    let ribbons = crate::roads::has_ribbons(w);
    for style in line_styles(winter) {
        mask.fill(0);
        let mut any = false;
        for line in w.lines().filter(|l| l.kind == style.kind) {
            any = true;
            let mut width = line.width_or(style.width_m);
            if ribbons && crate::roads::is_road(line.kind) {
                // The road itself is drawn as geometry; the ground shows its verges.
                width += crate::roads::VERGE_M * 2.0;
            }
            let r = (width * 0.5 / m_per_texel).max(0.5);
            for k in 0..line.len().saturating_sub(1) {
                let (a, b) = (line.point(k), line.point(k + 1));
                segment_coverage(&mut mask, tw, th, (a.0 * s, a.1 * s), (b.0 * s, b.1 * s), r);
            }
        }
        if !any {
            continue;
        }
        let colour = if ribbons && crate::roads::is_road(style.kind) && !winter { crate::roads::VERGE_SUMMER } else { style.colour };
        for (p, &m) in mask.iter().enumerate() {
            if m == 0 {
                continue;
            }
            let a = m as f32 / 255.0 * style.alpha;
            let o = p * 4;
            for c in 0..3 {
                let v = out.albedo[o + c] as f32;
                out.albedo[o + c] = (v + (colour[c] - v) * a) as u8;
            }
            if style.water {
                let v = out.albedo[o + 3] as f32;
                out.albedo[o + 3] = (v + (255.0 - v) * a) as u8;
            }
        }
    }
}

/// Marks the cells under road, track, rail, path and stream lines in the flag grid, so
/// whatever grows or is placed on the ground keeps off them.
pub fn flag_lines(w: &mut World) {
    let widths = [
        (line::ROAD, 7.0, flag::ROAD),
        (line::FOREST_ROAD, 4.5, flag::FOREST_ROAD),
        (line::GRAVEL_ROAD, 6.0, flag::FOREST_ROAD),
        (line::RAIL, 5.0, flag::RAIL),
        (line::PATH, 1.8, flag::PATH),
        (line::STREAM, 2.0, flag::STREAM),
    ];
    let mut mask = vec![0u8; w.w * w.h];
    for (kind, width_m, bit) in widths {
        mask.fill(0);
        // Cells a narrow road only crosses a corner of still count, so the car finds the road.
        let min_r = if crate::roads::is_road(kind) { 0.75 } else { 0.5 };
        for line in w.lines().filter(|l| l.kind == kind) {
            let r = (line.width_or(width_m) * 0.5 / w.cell_m).max(min_r);
            for s in 0..line.len().saturating_sub(1) {
                segment_coverage(&mut mask, w.w, w.h, line.point(s), line.point(s + 1), r);
            }
        }
        for (f, &m) in w.flags.iter_mut().zip(&mask) {
            if m > 127 {
                *f |= bit;
            }
        }
    }
    mask.fill(0);
    for line in w.lines().filter(|l| crate::roads::is_road(l.kind)) {
        let half = line.width_or(crate::roads::usual_width(line.kind)) / 2.0;
        // Trees stand anywhere in their cell: reach half a cell diagonal further, so none stands closer.
        let r = (half + crate::roads::VERGE_M + ROADSIDE_CLEAR_M) / w.cell_m + std::f32::consts::FRAC_1_SQRT_2;
        for s in 0..line.len().saturating_sub(1) {
            segment_coverage(&mut mask, w.w, w.h, line.point(s), line.point(s + 1), r);
        }
    }
    for (f, &m) in w.flags.iter_mut().zip(&mask) {
        if m > 0 {
            *f |= flag::ROADSIDE;
        }
    }
}

/// Clear ground beyond a road's verges before trees may stand.
const ROADSIDE_CLEAR_M: f32 = 1.5;
/// Ground beyond the verge kept clear of trunks of trees whose crowns reach over a road.
const TRUNK_CLEAR_M: f32 = 0.5;

fn segment_coverage(mask: &mut [u8], tw: usize, th: usize, a: (f32, f32), b: (f32, f32), r: f32) {
    let pad = r + 1.0;
    let x0 = (a.0.min(b.0) - pad).floor().max(0.0) as usize;
    let y0 = (a.1.min(b.1) - pad).floor().max(0.0) as usize;
    let x1 = ((a.0.max(b.0) + pad).ceil() as usize).min(tw);
    let y1 = ((a.1.max(b.1) + pad).ceil() as usize).min(th);
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let len2 = (dx * dx + dy * dy).max(1e-9);
    for y in y0..y1 {
        for x in x0..x1 {
            let (px, py) = (x as f32 + 0.5 - a.0, y as f32 + 0.5 - a.1);
            let t = ((px * dx + py * dy) / len2).clamp(0.0, 1.0);
            let (ex, ey) = (px - dx * t, py - dy * t);
            let d = (ex * ex + ey * ey).sqrt();
            let cov = ((r + 0.5 - d).clamp(0.0, 1.0) * 255.0) as u8;
            let m = &mut mask[y * tw + x];
            *m = (*m).max(cov);
        }
    }
}

/// A tree before its crown is shaped: position in cells, height in metres, hash seed.
struct TreeSeed {
    fx: f32,
    fy: f32,
    h: f32,
    xi: i32,
    yi: i32,
}

/// Tree tops at the local maxima of measured canopy height.
fn canopy_seeds(w: &World, keep: f32) -> Vec<TreeSeed> {
    let r = ((2.5 / w.cell_m).round() as i64).max(1);
    let (gw, gh) = (w.w as i64, w.h as i64);
    let edges = crate::roads::RoadEdges::new(w);
    let mut seeds = Vec::new();
    for y in 0..gh {
        for x in 0..gw {
            let i = (y * gw + x) as usize;
            let c = w.canopy[i];
            if c < 30 || w.terrain[i] == terrain::WATER {
                continue;
            }
            let mut top = true;
            'scan: for ny in (y - r).max(0)..=(y + r).min(gh - 1) {
                for nx in (x - r).max(0)..=(x + r).min(gw - 1) {
                    let j = (ny * gw + nx) as usize;
                    // Ties go to the earlier cell, so a flat crown gives one tree.
                    if w.canopy[j] > c || (w.canopy[j] == c && j < i) {
                        top = false;
                        break 'scan;
                    }
                }
            }
            let (xi, yi) = (x as i32, y as i32);
            if !top || rand01(xi, yi, 90) > keep {
                continue;
            }
            let fx = x as f32 + (rand01(xi, yi, 91) - 0.5) * 0.8;
            let fy = y as f32 + (rand01(xi, yi, 92) - 0.5) * 0.8;
            // A crown can hang over a road; its trunk stands clear of the verge.
            if w.flags[i] & flag::ROADSIDE != 0 && edges.clearance_m(fx, fy) < crate::roads::VERGE_M + TRUNK_CLEAR_M {
                continue;
            }
            seeds.push(TreeSeed {
                fx,
                fy,
                h: c as f32 / 10.0,
                xi,
                yi,
            });
        }
    }
    seeds
}

/// Trees scattered by land cover, for maps without canopy height.
fn class_seeds(w: &World, density: f32) -> Vec<TreeSeed> {
    // Trees per cell scale with cell area; `density` is per 25 m × 25 m.
    let area = (w.cell_m / 25.0).powi(2);
    let blocked = flag::ROAD | flag::RAIL | flag::BUILDING | flag::PISTE | flag::FOREST_ROAD | flag::ROADSIDE;
    let mut seeds = Vec::new();
    for y in 0..w.h {
        for x in 0..w.w {
            let i = y * w.w + x;
            let mut p = density
                * area
                * match w.terrain[i] {
                    terrain::FOREST => 1.0,
                    terrain::BOG => 0.2,
                    terrain::OPEN => 0.05,
                    terrain::BUILT => 0.08,
                    _ => 0.0,
                };
            if w.flags[i] & blocked != 0 {
                p *= 0.05;
            }
            if w.normals[i][2] < 0.75 {
                p *= 0.3;
            }
            let (xi, yi) = (x as i32, y as i32);
            let count = p.floor() as u32 + u32::from(rand01(xi, yi, 61) < p.fract());
            for k in 0..count {
                let s = 100 + k * 8;
                seeds.push(TreeSeed {
                    fx: x as f32 + (rand01(xi, yi, s) - 0.5) * 0.98,
                    fy: y as f32 + (rand01(xi, yi, s + 1) - 0.5) * 0.98,
                    h: 9.0 + 15.0 * rand01(xi, yi, s + 2).powf(0.7),
                    xi: xi + k as i32 * 7919,
                    yi,
                });
            }
        }
    }
    seeds
}

/// Distance in metres from each tree to its nearest neighbour, capped at `cap`.
fn neighbour_distances(seeds: &[TreeSeed], cell_m: f32, cap: f32) -> Vec<f32> {
    let bucket = cap / cell_m;
    let (mut gw, mut gh) = (1usize, 1usize);
    for s in seeds {
        gw = gw.max((s.fx / bucket) as usize + 1);
        gh = gh.max((s.fy / bucket) as usize + 1);
    }
    let key = |s: &TreeSeed| (((s.fx / bucket).max(0.0) as usize).min(gw - 1), ((s.fy / bucket).max(0.0) as usize).min(gh - 1));
    // Trees sorted by bucket, with each bucket's start offset.
    let mut start = vec![0usize; gw * gh + 1];
    for s in seeds {
        let (bx, by) = key(s);
        start[by * gw + bx + 1] += 1;
    }
    for i in 1..start.len() {
        start[i] += start[i - 1];
    }
    let mut fill = start.clone();
    let mut order = vec![0usize; seeds.len()];
    for (i, s) in seeds.iter().enumerate() {
        let (bx, by) = key(s);
        order[fill[by * gw + bx]] = i;
        fill[by * gw + bx] += 1;
    }
    seeds
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let (bx, by) = key(s);
            let mut best2 = (cap / cell_m).powi(2);
            for ny in by.saturating_sub(1)..=(by + 1).min(gh - 1) {
                for nx in bx.saturating_sub(1)..=(bx + 1).min(gw - 1) {
                    let b = ny * gw + nx;
                    for &j in &order[start[b]..start[b + 1]] {
                        if j != i {
                            let o = &seeds[j];
                            best2 = best2.min((o.fx - s.fx).powi(2) + (o.fy - s.fy).powi(2));
                        }
                    }
                }
            }
            best2.sqrt() * cell_m
        })
        .collect()
}

/**
 * Young trees under and between the canopy, which canopy height maxima miss: one chance per
 * 4 m square of forest that is away from the tops.
 */
fn understory_seeds(w: &World, tops: &[TreeSeed]) -> Vec<TreeSeed> {
    let step = (4.0 / w.cell_m).max(1.0) as usize;
    let mut taken = vec![false; (w.w / step + 1) * (w.h / step + 1)];
    let gw = w.w / step + 1;
    for t in tops {
        taken[(t.fy as usize / step).min(w.h / step) * gw + (t.fx as usize / step).min(w.w / step)] = true;
    }
    let blocked = flag::ROAD | flag::RAIL | flag::BUILDING | flag::PISTE | flag::FOREST_ROAD | flag::ROADSIDE;
    let mut seeds = Vec::new();
    for gy in 0..w.h / step {
        for gx in 0..w.w / step {
            let (xi, yi) = (gx as i32, gy as i32);
            let fx = (gx * step) as f32 + rand01(xi, yi, 120) * step as f32;
            let fy = (gy * step) as f32 + rand01(xi, yi, 121) * step as f32;
            let i = (fy as usize).min(w.h - 1) * w.w + (fx as usize).min(w.w - 1);
            let canopy = w.canopy[i] as f32 / 10.0;
            if taken[gy * gw + gx] || w.terrain[i] != terrain::FOREST || w.flags[i] & blocked != 0 || canopy < 4.0 {
                continue;
            }
            if rand01(xi, yi, 122) > 0.45 {
                continue;
            }
            seeds.push(TreeSeed { fx, fy, h: (canopy * (0.2 + 0.35 * rand01(xi, yi, 123))).clamp(1.5, 9.0), xi: xi + 50_000, yi });
        }
    }
    seeds
}

/// Young stands (canopy 2.5–12 m) hold far more stems than canopy maxima can resolve, about
/// one per `height` m²: fills them to that density around the trees already found.
fn young_stand_seeds(w: &World, tops: &[TreeSeed]) -> Vec<TreeSeed> {
    let step = (2.0 / w.cell_m).max(1.0) as usize;
    let gw = w.w / step + 1;
    let mut taken = vec![false; gw * (w.h / step + 1)];
    for t in tops {
        taken[(t.fy as usize / step).min(w.h / step) * gw + (t.fx as usize / step).min(w.w / step)] = true;
    }
    let cell_area = (step as f32 * w.cell_m).powi(2);
    let blocked = flag::ROAD | flag::RAIL | flag::BUILDING | flag::PISTE | flag::FOREST_ROAD | flag::PATH | flag::ROADSIDE;
    let mut seeds = Vec::new();
    for gy in 0..w.h / step {
        for gx in 0..w.w / step {
            if taken[gy * gw + gx] {
                continue;
            }
            let (xi, yi) = (gx as i32 + 130_000, gy as i32);
            let fx = (gx * step) as f32 + rand01(xi, yi, 140) * step as f32;
            let fy = (gy * step) as f32 + rand01(xi, yi, 141) * step as f32;
            let i = (fy as usize).min(w.h - 1) * w.w + (fx as usize).min(w.w - 1);
            let canopy = w.canopy[i] as f32 / 10.0;
            if !(2.5..12.0).contains(&canopy) || w.terrain[i] == terrain::WATER || w.flags[i] & blocked != 0 {
                continue;
            }
            let stems_per_m2 = (1.0 / canopy).clamp(0.04, 0.3);
            // Part of each cell's share is already covered by the canopy maxima.
            if rand01(xi, yi, 142) > (stems_per_m2 * cell_area - 0.25).clamp(0.0, 0.85) {
                continue;
            }
            seeds.push(TreeSeed { fx, fy, h: canopy * (0.65 + 0.4 * rand01(xi, yi, 143)), xi, yi });
        }
    }
    seeds
}

/// Regrowth too low to have canopy maxima of its own (clearcuts, young stands): saplings on a
/// 2.5 m grid wherever the canopy is 0.8–3 m high.
fn regrowth_seeds(w: &World) -> Vec<TreeSeed> {
    let step = (2.5 / w.cell_m).max(1.0) as usize;
    let blocked = flag::ROAD | flag::RAIL | flag::BUILDING | flag::PISTE | flag::FOREST_ROAD | flag::PATH | flag::ROADSIDE;
    let mut seeds = Vec::new();
    for gy in 0..w.h / step {
        for gx in 0..w.w / step {
            let (xi, yi) = (gx as i32 + 90_000, gy as i32);
            let fx = (gx * step) as f32 + rand01(xi, yi, 130) * step as f32;
            let fy = (gy * step) as f32 + rand01(xi, yi, 131) * step as f32;
            let i = (fy as usize).min(w.h - 1) * w.w + (fx as usize).min(w.w - 1);
            let canopy = w.canopy[i] as f32 / 10.0;
            if !(0.8..3.0).contains(&canopy) || w.terrain[i] == terrain::WATER || w.flags[i] & blocked != 0 {
                continue;
            }
            if rand01(xi, yi, 132) > 0.6 {
                continue;
            }
            seeds.push(TreeSeed { fx, fy, h: (canopy * (0.8 + 0.35 * rand01(xi, yi, 133))).clamp(0.8, 3.2), xi, yi });
        }
    }
    seeds
}

pub fn build_trees(w: &mut World, density: f32, exag: f32, out: &mut MeshOut) {
    out.trees.clear();
    let mut seeds = if w.has_canopy { canopy_seeds(w, (density / 1.5).min(1.0)) } else { class_seeds(w, density) };
    if w.has_canopy {
        let young = understory_seeds(w, &seeds);
        let stands = young_stand_seeds(w, &seeds);
        seeds.extend(young);
        seeds.extend(stands);
        seeds.extend(regrowth_seeds(w));
    }
    let spacing = neighbour_distances(&seeds, w.cell_m, 12.0);
    let fr = Frame::new(w, exag);
    let mut colliders = std::mem::take(&mut w.colliders);
    colliders.reset(w.w as f32 * w.cell_m, w.h as f32 * w.cell_m);
    for (s, &nn) in seeds.iter().zip(&spacing) {
        let site = tree_site(w, s.fx, s.fy);
        let kind = tree_species(&site, s.h, nn, s.xi, s.yi);
        let crown = crown_shape(kind, s.h, nn, site.open_edge, rand01(s.xi, s.yi, 94));
        let pos = fr.pos(s.fx, s.fy, w.surface_height(s.fx, s.fy));
        let rot = rand01(s.xi, s.yi, 96) * std::f32::consts::TAU;
        out.trees.extend_from_slice(&[pos[0], pos[1], pos[2], crown.width, s.h, crown.base, rot, kind]);
        colliders.add(s.fx * w.cell_m, s.fy * w.cell_m, collider_radius(kind, &crown));
    }
    w.colliders = colliders;
}

/// Tree species, stored as the instance palette index.
pub mod species {
    pub const SPRUCE: f32 = 0.0;
    pub const PINE: f32 = 1.0;
    pub const BIRCH: f32 = 2.0;
}

/// What a tree's surroundings say about it.
struct TreeSite {
    /// Metres above the ground 40 m around.
    ridge: f32,
    slope: f32,
    dry: bool,
    /// Open ground (non-forest, piste or road) within about 6 m.
    open_edge: bool,
    /// Low-frequency noise in [-0.5, 0.5] grouping trees into stands.
    stand: f32,
}

fn tree_site(w: &World, fx: f32, fy: f32) -> TreeSite {
    let m = w.cell_m;
    let (cx, cy) = ((fx.round() as usize).min(w.w - 1), (fy.round() as usize).min(w.h - 1));
    let i = cy * w.w + cx;
    let r = 40.0 / m;
    let around: f32 = (0..8)
        .map(|k| {
            let a = k as f32 * std::f32::consts::FRAC_PI_4;
            w.height(fx + a.cos() * r, fy + a.sin() * r)
        })
        .sum::<f32>()
        / 8.0;
    let edge_r = (6.0 / m).max(1.0) as i64;
    let open_edge = [(edge_r, 0), (-edge_r, 0), (0, edge_r), (0, -edge_r)].iter().any(|&(dx, dy)| {
        let (nx, ny) = (cx as i64 + dx, cy as i64 + dy);
        if nx < 0 || ny < 0 || nx >= w.w as i64 || ny >= w.h as i64 {
            return false;
        }
        let j = ny as usize * w.w + nx as usize;
        w.terrain[j] != terrain::FOREST || w.flags[j] & (flag::PISTE | flag::ROAD | flag::FOREST_ROAD | flag::ROADSIDE) != 0
    });
    TreeSite {
        ridge: w.height(fx, fy) - around,
        slope: 1.0 - w.normals[i][2],
        dry: matches!(w.terrain[i], terrain::ROCK | terrain::BOG),
        open_edge,
        stand: value_noise(fx * m / 90.0, fy * m / 90.0, 97) - 0.5,
    }
}

/// Guesses a tree's species from where it grows: pine on dry, exposed ground (ridges, steep
/// slopes, rock, bog) and standing alone, birch as young trees and along open edges, spruce
/// elsewhere.
fn tree_species(site: &TreeSite, height_m: f32, spacing_m: f32, xi: i32, yi: i32) -> f32 {
    // Tall trees standing alone are mostly pines: seed trees left on clearcuts, or bog and rock pines.
    let lone = smoothstep(0.5, 0.8, spacing_m / height_m) * smoothstep(12.0, 18.0, height_m);
    let pine = (0.1
        + lone * 0.6
        + smoothstep(1.0, 6.0, site.ridge) * 0.5
        + smoothstep(0.12, 0.35, site.slope) * 0.25
        + if site.dry { 0.4 } else { 0.0 }
        + site.stand * 0.6)
        .clamp(0.0, 0.9);
    let birch = (0.06
        + smoothstep(12.0, 5.0, height_m) * 0.15
        + if site.open_edge { 0.15 } else { 0.0 }
        - site.stand * 0.3)
        .clamp(0.0, 0.6);
    let roll = rand01(xi, yi, 98);
    if roll < pine {
        species::PINE
    } else if roll < (pine + birch).min(0.95) {
        species::BIRCH
    } else {
        species::SPRUCE
    }
}

struct Crown {
    /// Crown diameter in metres.
    width: f32,
    /// Height of the lowest live branches, as a fraction of tree height.
    base: f32,
}

/// Crowns fill the space to the neighbours: in a dense stand they are narrow and start high on
/// a bare trunk; on open ground and along edges they are wide and reach far down.
fn crown_shape(kind: f32, height_m: f32, spacing_m: f32, open_edge: bool, r: f32) -> Crown {
    let (min_ratio, max_ratio, dense_base, open_base) = if kind == species::SPRUCE {
        (0.25, 0.36, 0.55, 0.05)
    } else if kind == species::PINE {
        (0.2, 0.45, 0.65, 0.35)
    } else {
        (0.22, 0.5, 0.5, 0.2)
    };
    let mut open = smoothstep(0.3, 0.7, spacing_m / height_m);
    if open_edge {
        open = open.max(0.6);
    }
    let width = (spacing_m * (0.9 + 0.3 * r)).clamp(height_m * min_ratio, height_m * max_ratio * (0.85 + 0.15 * r));
    // Young stands keep their branches however dense they are; lower branches die off with age.
    let dense_base = open_base + (dense_base - open_base) * smoothstep(6.0, 16.0, height_m);
    let base = (dense_base + (open_base - dense_base) * open + (r - 0.5) * 0.12).clamp(0.02, 0.8);
    Crown { width, base }
}

/// Low branches can be brushed past; a bare trunk is all that stops a skier.
fn collider_radius(kind: f32, crown: &Crown) -> f32 {
    if kind == species::SPRUCE && crown.base < 0.2 { 0.25 + crown.width * 0.12 } else { 0.3 }
}

pub fn build_houses(w: &World, exag: f32, out: &mut MeshOut) {
    let fr = Frame::new(w, exag);
    out.houses.clear();
    let per_cell = ((w.cell_m / 25.0).powi(2)).min(1.0);
    for y in 0..w.h {
        for x in 0..w.w {
            let i = y * w.w + x;
            let (xi, yi) = (x as i32, y as i32);
            if w.flags[i] & flag::BUILDING == 0 || rand01(xi, yi, 70) > per_cell {
                continue;
            }
            let fx = x as f32 + (rand01(xi, yi, 71) - 0.5) * 0.4;
            let fy = y as f32 + (rand01(xi, yi, 72) - 0.5) * 0.4;
            let pos = fr.pos(fx, fy, w.height(fx, fy));
            let len = 9.0 + 8.0 * rand01(xi, yi, 73);
            let wid = 6.5 + 3.5 * rand01(xi, yi, 74);
            let h = 4.5 + 2.5 * rand01(xi, yi, 75);
            let rot = (rand01(xi, yi, 76) * 4.0).floor() * std::f32::consts::FRAC_PI_2 + (rand01(xi, yi, 77) - 0.5) * 0.4;
            let c = rand01(xi, yi, 78);
            let palette = if c < 0.45 { 0.0 } else if c < 0.8 { 1.0 } else { 2.0 };
            out.houses.extend_from_slice(&[pos[0], pos[1], pos[2], len, h, wid, rot, palette]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A forested plain with one sharp 30 m knoll in the middle.
    fn knoll_world() -> World {
        let (n, cell) = (200, 2.0);
        let mut w = World::new(n, n, cell);
        for y in 0..n {
            for x in 0..n {
                let d = ((x as f32 - 100.0).powi(2) + (y as f32 - 100.0).powi(2)).sqrt() * cell;
                w.elev_raw[y * n + x] = 200.0 + 30.0 * (-(d / 25.0).powi(2)).exp();
                w.canopy[y * n + x] = (180.0 + 40.0 * rand01(x as i32, y as i32, 5)) as u16;
            }
        }
        w.has_canopy = true;
        w.prepare();
        w
    }

    #[test]
    fn crowded_spruces_have_bare_trunks_and_lone_ones_branch_low() {
        let dense = crown_shape(species::SPRUCE, 20.0, 4.0, false, 0.5);
        let lone = crown_shape(species::SPRUCE, 20.0, 12.0, false, 0.5);
        assert!(dense.base > 0.4, "dense crown base {}", dense.base);
        assert!(lone.base < 0.15, "lone crown base {}", lone.base);
        assert!(lone.width > dense.width * 1.2, "lone width {} vs dense {}", lone.width, dense.width);
    }

    #[test]
    fn species_follow_the_ground() {
        let mut w = knoll_world();
        let mut out = MeshOut::default();
        build_trees(&mut w, 1.5, 1.0, &mut out);
        let (mut top, mut plain) = ([0usize; 3], [0usize; 3]);
        let half = (w.w as f32 - 1.0) / 2.0 * w.cell_m;
        for t in out.trees.chunks(INSTANCE_FLOATS) {
            let d = ((t[0]).powi(2) + (t[2]).powi(2)).sqrt();
            let kind = t[7] as usize;
            if d < 15.0 {
                top[kind] += 1;
            } else if d > 80.0 && d < half - 20.0 {
                plain[kind] += 1;
            }
        }
        let share = |c: [usize; 3], k: usize| c[k] as f32 / c.iter().sum::<usize>().max(1) as f32;
        assert!(share(top, 1) > 0.5, "knoll top should be mostly pine: {top:?}");
        assert!(share(plain, 0) > 0.5, "plain should be mostly spruce: {plain:?}");
        assert!(plain.iter().all(|&c| c > 0), "plain should have all three species: {plain:?}");
    }

    #[test]
    fn crowns_over_a_road_leave_their_trunks_off_it() {
        let (n, cell) = (100, 2.0);
        let mut w = World::new(n, n, cell);
        w.elev_raw.iter_mut().for_each(|e| *e = 100.0);
        w.terrain.iter_mut().for_each(|t| *t = terrain::FOREST);
        // A 5 m road along y = 50 (cell centres), with the canopy peaking all along it.
        w.lines = vec![crate::world::line::ROAD as f32, 2.0, 5.0, 0.0, 0.0, 50.5, 100.0, 50.5];
        for y in 0..n {
            for x in 0..n {
                let over = (y as f32 - 50.0).abs() < 2.0;
                w.canopy[y * n + x] = if over { 250 } else { (150.0 + 40.0 * rand01(x as i32, y as i32, 5)) as u16 };
            }
        }
        w.prepare();
        let seeds = canopy_seeds(&w, 1.0);
        assert!(!seeds.is_empty());
        let edges = crate::roads::RoadEdges::new(&w);
        for s in &seeds {
            let c = edges.clearance_m(s.fx, s.fy);
            assert!(c >= crate::roads::VERGE_M + TRUNK_CLEAR_M, "trunk {c:.1} m from the road at ({}, {})", s.fx, s.fy);
        }
        assert!((edges.clearance_m(30.0, 50.0) + 2.5).abs() < 0.01, "centreline is half a width inside");
    }
}
