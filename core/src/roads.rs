//! Road beds. Elevation averaged to the cell size is as bumpy under a road as beside it, and
//! bare-ground models leave a gully under every bridge. On fine maps each road gets a bed that
//! is level across, follows a smoothed profile along, and runs straight over bridges; the ground
//! eases back to the terrain beyond the verges.

use crate::world::{World, line};

/// Shoulder on each side of a road, level with it.
pub const VERGE_M: f32 = 1.0;
/// Width of the slope from the verge back down (or up) to the terrain.
const BLEND_M: f32 = 4.0;
/// Ground colour of the verges, under the road geometry.
pub const VERGE_SUMMER: [f32; 3] = [132.0, 124.0, 104.0];
/// Half the length of road the profile is averaged over, for minor and major roads.
const SMOOTH_M: f32 = 12.0;
const SMOOTH_MAJOR_M: f32 = 25.0;
const MAJOR_WIDTH_M: f32 = 6.0;
/// A surveyed height further than this from the terrain is a placeholder or an error, not a bridge.
const MAX_MEASURED_OFFSET_M: f32 = 25.0;
/// Measured heights only need their survey noise evened out.
const MEASURED_SMOOTH_M: f32 = 4.0;

pub fn is_road(kind: u32) -> bool {
    matches!(kind, line::ROAD | line::GRAVEL_ROAD | line::FOREST_ROAD)
}

/// Roads are drawn as geometry, with beds, on maps fine enough to hold them.
pub fn has_ribbons(w: &World) -> bool {
    w.cell_m <= 5.0
}

pub fn usual_width(kind: u32) -> f32 {
    match kind {
        line::ROAD => 5.0,
        line::GRAVEL_ROAD => 4.5,
        _ => 3.2,
    }
}

/// Road edges for asking how far a point is from the nearest road surface.
pub struct RoadEdges {
    /// Segment ends in cell coordinates and half the road width in cells.
    segs: Vec<[f32; 5]>,
    grid: std::collections::HashMap<(i32, i32), Vec<u32>>,
    cell_m: f32,
}

/// Grid size, in cells, and how far beyond its edge a road is indexed, in metres.
const EDGE_GRID: f32 = 8.0;
const EDGE_REACH_M: f32 = 4.0;

impl RoadEdges {
    pub fn new(w: &World) -> RoadEdges {
        let mut edges = RoadEdges { segs: Vec::new(), grid: Default::default(), cell_m: w.cell_m };
        for road in w.lines().filter(|l| is_road(l.kind)) {
            let half = road.width_or(usual_width(road.kind)) / 2.0 / w.cell_m;
            let pad = half + EDGE_REACH_M / w.cell_m;
            for s in 0..road.len().saturating_sub(1) {
                // Line points are measured from the map's corner; cell centres sit at whole numbers.
                let (a, b) = (road.point(s), road.point(s + 1));
                let seg = [a.0 - 0.5, a.1 - 0.5, b.0 - 0.5, b.1 - 0.5, half];
                let i = edges.segs.len() as u32;
                let cells = |lo: f32, hi: f32| ((lo - pad) / EDGE_GRID).floor() as i32..=((hi + pad) / EDGE_GRID).floor() as i32;
                for gy in cells(seg[1].min(seg[3]), seg[1].max(seg[3])) {
                    for gx in cells(seg[0].min(seg[2]), seg[0].max(seg[2])) {
                        edges.grid.entry((gx, gy)).or_default().push(i);
                    }
                }
                edges.segs.push(seg);
            }
        }
        edges
    }

    /// Metres from (x, y), in cells, to the nearest road surface: negative on it, and at least
    /// `EDGE_REACH_M` when no road is that close.
    pub fn clearance_m(&self, x: f32, y: f32) -> f32 {
        let mut best = EDGE_REACH_M / self.cell_m;
        let key = ((x / EDGE_GRID).floor() as i32, (y / EDGE_GRID).floor() as i32);
        for &i in self.grid.get(&key).map_or(&[][..], |v| v.as_slice()) {
            let [ax, ay, bx, by, half] = self.segs[i as usize];
            let (dx, dy) = (bx - ax, by - ay);
            let t = (((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy).max(1e-9)).clamp(0.0, 1.0);
            best = best.min((x - ax - dx * t).hypot(y - ay - dy * t) - half);
        }
        best * self.cell_m
    }
}

pub fn grade(w: &mut World) {
    if !has_ribbons(w) {
        return;
    }
    // Surveyed roads first. The rest then meet them at the height they were given, and keep off
    // their carriageways and verges, so a driveway can't put a lump in the main road.
    let surveyed = beds(w, |l| l.z.is_some(), None);
    apply(w, &surveyed);
    let rest = beds(w, |l| l.z.is_none(), Some(&surveyed.0));
    apply(w, &rest);
}

/// Per cell: distance beyond the nearest road's edge (metres) and that road's bed height, for
/// the roads `pick` chooses. Cells within the verges of a road in `keep_clear` are left out.
fn beds(w: &World, pick: impl Fn(&crate::world::Line) -> bool, keep_clear: Option<&[f32]>) -> (Vec<f32>, Vec<f32>) {
    let cell = w.cell_m;
    let mut beyond = vec![f32::MAX; w.w * w.h];
    let mut bed = vec![0.0f32; w.w * w.h];
    for road in w.lines().filter(|l| is_road(l.kind) && pick(l)) {
        let half = road.width_or(usual_width(road.kind)) / 2.0;
        // Line points are measured from the map's corner; cell (x, y) has its centre at (x + ½, y + ½).
        let pts: Vec<(f32, f32)> = resample(road.pts, 0.5).into_iter().map(|(x, y)| (x - 0.5, y - 0.5)).collect();
        if pts.len() < 2 {
            continue;
        }
        let measured = road.z.map(|z| resample_values(road.pts, z, 0.5));
        // NaN compares as out of range below, so unknown heights fall back to the terrain.
        let profile: Vec<f32> = if let Some(z) = measured {
            // Surveyed centreline heights, bridge decks included; terrain where they are missing.
            let raw: Vec<f32> = pts
                .iter()
                .zip(&z)
                .map(|(&(x, y), &h)| {
                    let ground = w.height(x, y);
                    if (h - ground).abs() <= MAX_MEASURED_OFFSET_M { h } else { ground }
                })
                .collect();
            smooth(&raw, (MEASURED_SMOOTH_M / (0.5 * cell)) as usize)
        } else if road.bridge {
            let (a, b) = (w.height(pts[0].0, pts[0].1), w.height(pts[pts.len() - 1].0, pts[pts.len() - 1].1));
            let n = (pts.len() - 1) as f32;
            (0..pts.len()).map(|i| a + (b - a) * i as f32 / n).collect()
        } else {
            let raw: Vec<f32> = pts.iter().map(|&(x, y)| w.height(x, y)).collect();
            let smooth_m = if half * 2.0 >= MAJOR_WIDTH_M { SMOOTH_MAJOR_M } else { SMOOTH_M };
            smooth(&raw, (smooth_m / (0.5 * cell)) as usize)
        };
        let reach = (half + VERGE_M + BLEND_M) / cell + 1.0;
        for k in 0..pts.len() - 1 {
            let ((ax, ay), (bx, by)) = (pts[k], pts[k + 1]);
            let x0 = (ax.min(bx) - reach).floor().max(0.0) as usize;
            let y0 = (ay.min(by) - reach).floor().max(0.0) as usize;
            let x1 = ((ax.max(bx) + reach).ceil() as usize).min(w.w - 1);
            let y1 = ((ay.max(by) + reach).ceil() as usize).min(w.h - 1);
            let (dx, dy) = (bx - ax, by - ay);
            let len2 = (dx * dx + dy * dy).max(1e-9);
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let i = y * w.w + x;
                    if keep_clear.is_some_and(|k| k[i] <= VERGE_M) {
                        continue;
                    }
                    let t = (((x as f32 - ax) * dx + (y as f32 - ay) * dy) / len2).clamp(0.0, 1.0);
                    let d = (x as f32 - ax - t * dx).hypot(y as f32 - ay - t * dy) * cell;
                    let e = d - half;
                    if e < beyond[i] {
                        beyond[i] = e;
                        bed[i] = profile[k] + (profile[k + 1] - profile[k]) * t;
                    }
                }
            }
        }
    }
    (beyond, bed)
}

fn apply(w: &mut World, (beyond, bed): &(Vec<f32>, Vec<f32>)) {
    for i in 0..w.elev.len() {
        if beyond[i] == f32::MAX {
            continue;
        }
        let t = ((beyond[i] - VERGE_M) / BLEND_M).clamp(0.0, 1.0);
        let keep = t * t * (3.0 - 2.0 * t);
        w.elev[i] = bed[i] + (w.elev[i] - bed[i]) * keep;
    }
}

/// Points along a polyline (x0, y0, x1, y1, …) about `step` apart, keeping its vertices.
pub fn resample(pts: &[f32], step: f32) -> Vec<(f32, f32)> {
    let n = pts.len() / 2;
    let mut out = Vec::new();
    for i in 0..n.saturating_sub(1) {
        let (ax, ay, bx, by) = (pts[i * 2], pts[i * 2 + 1], pts[i * 2 + 2], pts[i * 2 + 3]);
        let parts = ((bx - ax).hypot(by - ay) / step).ceil().max(1.0) as usize;
        for k in 0..parts {
            let t = k as f32 / parts as f32;
            out.push((ax + (bx - ax) * t, ay + (by - ay) * t));
        }
    }
    if n > 0 {
        out.push((pts[n * 2 - 2], pts[n * 2 - 1]));
    }
    out
}

/// Values given at each polyline vertex, at the points `resample` returns.
fn resample_values(pts: &[f32], values: &[f32], step: f32) -> Vec<f32> {
    let n = pts.len() / 2;
    let mut out = Vec::new();
    for i in 0..n.saturating_sub(1) {
        let (ax, ay, bx, by) = (pts[i * 2], pts[i * 2 + 1], pts[i * 2 + 2], pts[i * 2 + 3]);
        let parts = ((bx - ax).hypot(by - ay) / step).ceil().max(1.0) as usize;
        for k in 0..parts {
            let t = k as f32 / parts as f32;
            out.push(values[i] + (values[i + 1] - values[i]) * t);
        }
    }
    if n > 0 {
        out.push(values[n - 1]);
    }
    out
}

/// Moving average over up to `radius` samples each side, narrowing towards the ends so they
/// keep their own heights, where roads meet the terrain or each other.
fn smooth(v: &[f32], radius: usize) -> Vec<f32> {
    let mut sum = vec![0.0f64; v.len() + 1];
    for (i, &x) in v.iter().enumerate() {
        sum[i + 1] = sum[i] + x as f64;
    }
    (0..v.len())
        .map(|i| {
            let k = radius.min(i).min(v.len() - 1 - i);
            ((sum[i + k + 1] - sum[i - k]) / (2 * k + 1) as f64) as f32
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bed_is_level_across_a_road_on_a_side_slope() {
        let mut w = World::new(60, 60, 2.0);
        for y in 0..60 {
            for x in 0..60 {
                w.elev_raw[y * 60 + x] = 100.0 + x as f32 * 0.5;
            }
        }
        // A 6 m road running north–south across the slope.
        w.lines = vec![line::ROAD as f32, 2.0, 6.0, 0.0, 30.0, 0.0, 30.0, 59.0];
        w.prepare();
        let (l, c, r) = (w.e(29, 30), w.e(30, 30), w.e(31, 30));
        assert!((l - c).abs() < 0.01 && (r - c).abs() < 0.01, "across the road: {l} {c} {r}");
        assert!((w.e(45, 30) - (100.0 + 45.0 * 0.5)).abs() < 0.3, "terrain beyond the road is kept");
    }

    #[test]
    fn bridge_runs_straight_over_a_gully() {
        let mut w = World::new(60, 20, 2.0);
        for y in 0..20 {
            for x in 0..60 {
                let gully = if (25..35).contains(&x) { -8.0 } else { 0.0 };
                w.elev_raw[y * 60 + x] = 100.0 + gully;
            }
        }
        w.lines = vec![line::ROAD as f32, 2.0, 5.0, line::BRIDGE as f32, 18.0, 10.0, 42.0, 10.0];
        w.prepare();
        assert!(w.e(30, 10) > 98.5, "bed over the gully at {}", w.e(30, 10));
    }

    #[test]
    fn bed_lies_under_the_line_not_half_a_cell_off() {
        let mut w = World::new(60, 60, 4.0);
        for y in 0..60 {
            for x in 0..60 {
                w.elev_raw[y * 60 + x] = 100.0 + x as f32 * 2.0;
            }
        }
        // A 10 m road whose centreline runs along the middle of column 30 (x = 30.5 from the corner).
        w.lines = vec![line::ROAD as f32, 2.0, 10.0, 0.0, 30.5, 0.0, 30.5, 60.0];
        w.prepare();
        let (l, c, r) = (w.e(29, 30), w.e(30, 30), w.e(31, 30));
        assert!((l - c).abs() < 0.05 && (r - c).abs() < 0.05, "bed centred on column 30: {l} {c} {r}");
        assert!((c - 160.0).abs() < 0.6, "at the terrain height of the centreline: {c}");
    }

    #[test]
    fn measured_heights_set_the_bed() {
        let mut w = World::new(60, 20, 2.0);
        w.elev_raw.iter_mut().for_each(|e| *e = 100.0);
        // A surveyed road on a 2 m embankment, unknown at its far end.
        w.lines = vec![line::ROAD as f32, 3.0, 6.0, line::HAS_Z as f32, 5.0, 10.0, 30.0, 10.0, 55.0, 10.0, 102.0, 102.0, f32::NAN];
        w.prepare();
        assert!((w.e(20, 10) - 102.0).abs() < 0.05, "bed at {}", w.e(20, 10));
        assert!((w.e(20, 2) - 100.0).abs() < 0.05, "terrain beside it at {}", w.e(20, 2));
    }

    #[test]
    fn a_side_road_does_not_dent_a_surveyed_one() {
        let mut w = World::new(60, 60, 2.0);
        w.elev_raw.iter_mut().for_each(|e| *e = 100.0);
        // A surveyed main road on a 1.5 m embankment, and a side road joining it at ground level.
        let mut lines = vec![line::ROAD as f32, 2.0, 8.0, line::HAS_Z as f32, 30.0, 0.0, 30.0, 59.0, 101.5, 101.5];
        lines.extend([line::ROAD as f32, 2.0, 4.0, 0.0, 30.0, 30.0, 59.0, 30.0]);
        w.lines = lines;
        w.prepare();
        for x in 28..=32 {
            assert!((w.e(x, 30) - 101.5).abs() < 0.05, "main road at x {x}: {}", w.e(x, 30));
        }
    }

    #[test]
    fn placeholder_heights_fall_back_to_the_terrain() {
        let mut w = World::new(40, 20, 2.0);
        w.elev_raw.iter_mut().for_each(|e| *e = 100.0);
        w.lines = vec![line::ROAD as f32, 2.0, 6.0, line::HAS_Z as f32, 2.0, 10.0, 38.0, 10.0, -999_999.0, 100.0];
        w.prepare();
        assert!(w.min_e > 99.0, "lowest ground {}", w.min_e);
    }
}
