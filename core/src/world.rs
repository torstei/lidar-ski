use crate::iso::Iso;
use crate::mesh::MeshOut;

/// Land-cover classes. Values match the Løype Tycoon map format so its maps load unchanged.
pub mod terrain {
    pub const FOREST: u8 = 0;
    pub const OPEN: u8 = 1;
    pub const FARMLAND: u8 = 2;
    pub const BOG: u8 = 3;
    pub const WATER: u8 = 4;
    pub const BUILT: u8 = 5;
    pub const ROCK: u8 = 6;
}

/// Linear features and objects on a cell, as bit flags.
pub mod flag {
    pub const ROAD: u16 = 1;
    pub const FOREST_ROAD: u16 = 2;
    pub const RAIL: u16 = 4;
    pub const PATH: u16 = 8;
    pub const STREAM: u16 = 16;
    pub const PISTE: u16 = 32;
    pub const BUILDING: u16 = 64;
    /// A road with its verges and a clear margin beyond, where no tree grows.
    pub const ROADSIDE: u16 = 128;
}

/// Polyline kinds in the flattened `lines` buffer: `[kind, n, width, attrs, x0, y0, … xn-1, yn-1]*`,
/// points in cell units with (0, 0) at the north-west corner of the map. `width` is in metres,
/// 0 for the kind's usual width; `attrs` holds `line::BRIDGE` and `line::HAS_Z`. With `HAS_Z`
/// the points are followed by n heights in metres (NaN where unknown).
pub mod line {
    pub const ROAD: u32 = 1;
    pub const FOREST_ROAD: u32 = 2;
    pub const RAIL: u32 = 3;
    pub const PATH: u32 = 4;
    pub const STREAM: u32 = 5;
    pub const PISTE: u32 = 6;
    pub const LIFT: u32 = 7;
    pub const GRAVEL_ROAD: u32 = 8;
    pub const BRIDGE: u32 = 1;
    pub const HAS_Z: u32 = 2;
}

/// One polyline from the `lines` buffer.
pub struct Line<'a> {
    pub kind: u32,
    /// Metres, or 0 for the kind's usual width.
    pub width_m: f32,
    pub bridge: bool,
    /// x0, y0, x1, y1, … in cells.
    pub pts: &'a [f32],
    /// Measured surface height at each point, where known.
    pub z: Option<&'a [f32]>,
}

impl Line<'_> {
    pub fn width_or(&self, usual: f32) -> f32 {
        if self.width_m > 0.0 { self.width_m } else { usual }
    }

    pub fn point(&self, i: usize) -> (f32, f32) {
        (self.pts[i * 2], self.pts[i * 2 + 1])
    }

    pub fn len(&self) -> usize {
        self.pts.len() / 2
    }
}

/// A heightfield map. Cell (x, y) has its centre at (x, y); x grows east, y grows south.
pub struct World {
    pub w: usize,
    pub h: usize,
    pub cell_m: f32,
    pub terrain: Vec<u8>,
    pub flags: Vec<u16>,
    pub elev_raw: Vec<f32>,
    /// Lightly smoothed elevation: source data rounded to whole metres otherwise shows terraces.
    pub elev: Vec<f32>,
    /// Unit normals as (east, south, up), at true vertical scale.
    pub normals: Vec<[f32; 3]>,
    pub min_e: f32,
    pub max_e: f32,
    /// Sky visibility, 0 (enclosed) … 1 (open).
    pub ao: Vec<f32>,
    /// Sun visibility on the ground, 0 (in shadow) … 1 (lit).
    pub vis: Vec<f32>,
    /// Sun visibility blocked by terrain only, for lighting the trees themselves.
    pub vis_terrain: Vec<f32>,
    /// Direction towards the sun as (east, south, up).
    pub sun: [f32; 3],
    /// `vis`, `ao`, `vis_terrain` and one spare byte per cell, ready for an RGBA8 texture.
    pub shade: Vec<u8>,
    pub lines: Vec<f32>,
    /// Height of vegetation above ground in decimetres, from a surface model; zero when unknown.
    pub canopy: Vec<u16>,
    pub has_canopy: bool,
    /// Ground plus vegetation: what blocks the sun. Same as `elev` without canopy data.
    pub occluder: Vec<f32>,
    pub max_occluder: f32,
    /// Tree trunks for collision, bucketed on a coarse grid.
    pub colliders: Colliders,
    pub skier: crate::ski::Skier,
    pub iso: Iso,
    pub out: MeshOut,
}

impl World {
    pub fn new(w: usize, h: usize, cell_m: f32) -> Self {
        let n = w * h;
        World {
            w,
            h,
            cell_m,
            terrain: vec![0; n],
            flags: vec![0; n],
            elev_raw: vec![0.0; n],
            elev: vec![0.0; n],
            normals: vec![[0.0, 0.0, 1.0]; n],
            min_e: 0.0,
            max_e: 0.0,
            ao: vec![1.0; n],
            vis: vec![1.0; n],
            vis_terrain: vec![1.0; n],
            sun: [0.0, 0.0, 1.0],
            shade: vec![255; n * 4],
            lines: Vec::new(),
            canopy: vec![0; n],
            has_canopy: false,
            occluder: Vec::new(),
            max_occluder: 0.0,
            colliders: Colliders::default(),
            skier: crate::ski::Skier::default(),
            iso: Iso::default(),
            out: MeshOut::default(),
        }
    }

    #[inline]
    pub fn e(&self, x: usize, y: usize) -> f32 {
        self.elev[y * self.w + x]
    }

    #[inline]
    pub fn in_bounds(&self, fx: f32, fy: f32) -> bool {
        fx >= 0.0 && fy >= 0.0 && fx <= (self.w - 1) as f32 && fy <= (self.h - 1) as f32
    }

    /// Bilinear elevation at a fractional cell position, clamped to the map.
    pub fn height(&self, fx: f32, fy: f32) -> f32 {
        let fx = fx.clamp(0.0, (self.w - 1) as f32);
        let fy = fy.clamp(0.0, (self.h - 1) as f32);
        let (x0, y0) = (fx as usize, fy as usize);
        let (x1, y1) = ((x0 + 1).min(self.w - 1), (y0 + 1).min(self.h - 1));
        let (tx, ty) = (fx - x0 as f32, fy - y0 as f32);
        let a = self.e(x0, y0) + (self.e(x1, y0) - self.e(x0, y0)) * tx;
        let b = self.e(x0, y1) + (self.e(x1, y1) - self.e(x0, y1)) * tx;
        a + (b - a) * ty
    }

    /// Elevation on the triangulated surface the WebGL mesh draws (each cell quad split along
    /// its north-east to south-west diagonal), so things placed on it don't sink into the mesh.
    pub fn surface_height(&self, fx: f32, fy: f32) -> f32 {
        let fx = fx.clamp(0.0, (self.w - 1) as f32);
        let fy = fy.clamp(0.0, (self.h - 1) as f32);
        let (x0, y0) = ((fx as usize).min(self.w - 2), (fy as usize).min(self.h - 2));
        let (tx, ty) = (fx - x0 as f32, fy - y0 as f32);
        let (a, b) = (self.e(x0, y0), self.e(x0 + 1, y0));
        let (c, d) = (self.e(x0, y0 + 1), self.e(x0 + 1, y0 + 1));
        if tx + ty <= 1.0 {
            a + (b - a) * tx + (c - a) * ty
        } else {
            d + (c - d) * (1.0 - tx) + (b - d) * (1.0 - ty)
        }
    }

    /// Bilinear height of ground plus vegetation.
    pub fn occluder_height(&self, fx: f32, fy: f32) -> f32 {
        let (x0, y0) = (fx as usize, fy as usize);
        let (x1, y1) = ((x0 + 1).min(self.w - 1), (y0 + 1).min(self.h - 1));
        let (tx, ty) = (fx - x0 as f32, fy - y0 as f32);
        let o = |x: usize, y: usize| self.occluder[y * self.w + x];
        let a = o(x0, y0) + (o(x1, y0) - o(x0, y0)) * tx;
        let b = o(x0, y1) + (o(x1, y1) - o(x0, y1)) * tx;
        a + (b - a) * ty
    }

    pub fn normal_at(&self, x: usize, y: usize, exag: f32) -> [f32; 3] {
        let (xl, xr) = (x.saturating_sub(1), (x + 1).min(self.w - 1));
        let (yn, ys) = (y.saturating_sub(1), (y + 1).min(self.h - 1));
        let dzdx = (self.e(xr, y) - self.e(xl, y)) / ((xr - xl).max(1) as f32 * self.cell_m);
        let dzdy = (self.e(x, ys) - self.e(x, yn)) / ((ys - yn).max(1) as f32 * self.cell_m);
        let n = [-dzdx * exag, -dzdy * exag, 1.0];
        let len = (n[0] * n[0] + n[1] * n[1] + 1.0).sqrt();
        [n[0] / len, n[1] / len, n[2] / len]
    }

    pub fn lines(&self) -> impl Iterator<Item = Line<'_>> {
        let mut i = 0;
        std::iter::from_fn(move || {
            if i + 4 > self.lines.len() {
                return None;
            }
            let n = self.lines[i + 1] as usize;
            let attrs = self.lines[i + 3] as u32;
            let has_z = attrs & line::HAS_Z != 0;
            let line = Line {
                kind: self.lines[i] as u32,
                width_m: self.lines[i + 2],
                bridge: attrs & line::BRIDGE != 0,
                pts: &self.lines[i + 4..i + 4 + n * 2],
                z: has_z.then(|| &self.lines[i + 4 + n * 2..i + 4 + n * 3]),
            };
            i += 4 + n * if has_z { 3 } else { 2 };
            Some(line)
        })
    }

    pub fn prepare(&mut self) {
        crate::mesh::flag_lines(self);
        self.elev = self.elev_raw.clone();
        // Coarse data is rounded to whole metres and needs more smoothing than fine lidar data.
        let passes = if self.cell_m >= 20.0 { 2 } else if self.cell_m >= 5.0 { 3 } else { 1 };
        self.has_canopy = self.canopy.iter().any(|&c| c > 0);
        for _ in 0..passes {
            box_blur(&mut self.elev, self.w, self.h);
        }
        crate::roads::grade(self);
        self.min_e = self.elev.iter().copied().fold(f32::MAX, f32::min);
        self.max_e = self.elev.iter().copied().fold(f32::MIN, f32::max);
        self.occluder = self.elev.iter().zip(&self.canopy).map(|(&e, &c)| e + c as f32 / 10.0).collect();
        self.max_occluder = self.occluder.iter().copied().fold(f32::MIN, f32::max);
        for y in 0..self.h {
            for x in 0..self.w {
                self.normals[y * self.w + x] = self.normal_at(x, y, 1.0);
            }
        }
        crate::light::compute_ao(self);
    }
}

/// Circles (x, y, radius) in metres, with (0, 0) at the centre of cell (0, 0).
#[derive(Default)]
pub struct Colliders {
    pub circles: Vec<[f32; 3]>,
    buckets: Vec<Vec<u32>>,
    cols: usize,
    rows: usize,
}

const BUCKET_M: f32 = 8.0;

impl Colliders {
    pub fn reset(&mut self, width_m: f32, height_m: f32) {
        self.cols = (width_m / BUCKET_M).ceil() as usize + 1;
        self.rows = (height_m / BUCKET_M).ceil() as usize + 1;
        self.circles.clear();
        self.buckets = vec![Vec::new(); self.cols * self.rows];
    }

    pub fn add(&mut self, x: f32, y: f32, r: f32) {
        let i = self.circles.len() as u32;
        self.circles.push([x, y, r]);
        let (c, row) = self.bucket(x, y);
        self.buckets[row * self.cols + c].push(i);
    }

    fn bucket(&self, x: f32, y: f32) -> (usize, usize) {
        (((x / BUCKET_M).max(0.0) as usize).min(self.cols - 1), ((y / BUCKET_M).max(0.0) as usize).min(self.rows - 1))
    }

    /// First circle overlapping a circle of radius `r` at (x, y).
    pub fn hit(&self, x: f32, y: f32, r: f32) -> Option<[f32; 3]> {
        if self.buckets.is_empty() {
            return None;
        }
        let (c, row) = self.bucket(x, y);
        for br in row.saturating_sub(1)..=(row + 1).min(self.rows - 1) {
            for bc in c.saturating_sub(1)..=(c + 1).min(self.cols - 1) {
                for &i in &self.buckets[br * self.cols + bc] {
                    let t = self.circles[i as usize];
                    let (dx, dy) = (t[0] - x, t[1] - y);
                    if dx * dx + dy * dy < (t[2] + r) * (t[2] + r) {
                        return Some(t);
                    }
                }
            }
        }
        None
    }
}

fn box_blur(a: &mut [f32], w: usize, h: usize) {
    let mut tmp = vec![0.0f32; a.len()];
    for y in 0..h {
        for x in 0..w {
            let l = a[y * w + x.saturating_sub(1)];
            let r = a[y * w + (x + 1).min(w - 1)];
            tmp[y * w + x] = (l + a[y * w + x] + r) / 3.0;
        }
    }
    for y in 0..h {
        for x in 0..w {
            let n = tmp[y.saturating_sub(1) * w + x];
            let s = tmp[(y + 1).min(h - 1) * w + x];
            a[y * w + x] = (n + tmp[y * w + x] + s) / 3.0;
        }
    }
}
