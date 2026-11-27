import type { Vec3 } from "./gl";
import type { Feature, StreetDetails } from "./map";
import { tubes, writer } from "./shapes";
import { MESH_FLOATS } from "./meshes";

/** Floats per road vertex: position, normal, colour. */
export const ROAD_FLOATS = 9;

/** Matches the usual widths in core/src/roads.rs, for roads without one of their own. */
const USUAL_WIDTH: Record<string, number> = { road: 5, gravel: 4.5, track: 3.2 };
/** Height over the ground, so the road wins the depth test against the bed it lies on. */
const LIFT: Record<string, number> = { track: 0.05, gravel: 0.06, road: 0.07 };
const MARKING_LIFT = 0.02;
const MARKING_W = 0.12;
/** Norwegian centre line on two-lane roads: 3 m dashes, 9 m gaps. */
const DASH_M = 3;
const GAP_M = 9;
/** Line and gap lengths of the broken NVDB marking patterns. */
const DASHES: Record<string, [number, number] | undefined> = { dashed: [3, 9], warning: [9, 3], "dashed-edge": [1, 3] };
const WHITE: Vec3 = [0.86, 0.86, 0.84];
const YELLOW: Vec3 = [0.86, 0.68, 0.16];

type Colour = Vec3;
/** A cross-section: (fraction of the half width, −1 … 1 from left to right, colour). */
type Section = [number, Colour][];

function sections(kind: string, width: number, winter: boolean): Section {
  if (winter) {
    const [edge, snow, track] = kind === "road"
      ? [[0.93, 0.94, 0.96], [0.84, 0.85, 0.88], [0.62, 0.62, 0.65]] as Colour[]
      : [[0.95, 0.96, 0.98], [0.92, 0.93, 0.95], [0.8, 0.81, 0.85]] as Colour[];
    return lanes(width, edge, snow, track);
  }
  if (kind === "road") {
    const main: Colour = width >= 6 ? [0.3, 0.3, 0.31] : [0.35, 0.35, 0.35];
    return lanes(width, [main[0] + 0.04, main[1] + 0.04, main[2] + 0.04], main, [main[0] - 0.03, main[1] - 0.03, main[2] - 0.03]);
  }
  if (kind === "gravel") {
    const [edge, ridge, track]: Colour[] = [[0.56, 0.51, 0.43], [0.6, 0.55, 0.46], [0.47, 0.42, 0.35]];
    return [[-1, edge], [-0.75, ridge], [-0.5, track], [-0.25, ridge], [0.25, ridge], [0.5, track], [0.75, ridge], [1, edge]];
  }
  // Forest track: two ruts with grass between.
  const [edge, rut, grass]: Colour[] = [[0.42, 0.4, 0.3], [0.4, 0.33, 0.25], [0.36, 0.42, 0.22]];
  return [[-1, edge], [-0.55, rut], [-0.2, grass], [0.2, grass], [0.55, rut], [1, edge]];
}

/** Wheel tracks in each lane: one lane on narrow roads, two on wide ones. */
function lanes(width: number, edge: Colour, main: Colour, track: Colour): Section {
  if (width < 6) return [[-1, edge], [-0.8, main], [-0.45, track], [-0.1, main], [0.1, main], [0.45, track], [0.8, main], [1, edge]];
  return [[-1, edge], [-0.88, main], [-0.75, track], [-0.5, main], [-0.25, track], [-0.08, main],
    [0.08, main], [0.25, track], [0.5, main], [0.75, track], [0.88, main], [1, edge]];
}

/** Slow light and dark patches along a road, so it isn't one flat colour. */
function patch(x: number, y: number) {
  return 0.95 + 0.05 * Math.sin(x * 0.11 + Math.sin(y * 0.07) * 2) * Math.sin(y * 0.13 + Math.sin(x * 0.05) * 2);
}

/**
 * Road surfaces as indexed triangles in mesh space, draped over the ground: lanes with worn
 * wheel tracks, gravel with its ridge, forest tracks with grass down the middle, and on marked
 * roads white edge lines and a dashed yellow centre line. `surface` gives the ground height at
 * physics metres; `toMesh` maps physics metres to mesh space.
 */
export function roadMesh(features: Feature[], street: StreetDetails | undefined, cellM: number, [mapW, mapH]: [number, number], winter: boolean,
  surface: (x: number, y: number) => number, toMesh: (x: number, y: number, z: number) => Vec3) {
  const verts: number[] = [];
  const idx: number[] = [];
  const step = Math.min(cellM, 3);
  const normalAt = (x: number, y: number): Vec3 => {
    const gx = (surface(x + 1, y) - surface(x - 1, y)) / 2;
    const gy = (surface(x, y + 1) - surface(x, y - 1)) / 2;
    const a = toMesh(x, y, 0), b = toMesh(x - gx, y - gy, 1);
    const n: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(...n) || 1;
    return [n[0] / l, n[1] / l, n[2] / l];
  };

  /** A strip along the centreline from `cross` (metres right of the centre), drawn between stations where `on` holds. */
  const strip = (pts: [number, number][], tangents: [number, number][], cross: [number, Colour][], lift: number,
    on: (i: number) => boolean) => {
    let prevBase = -1;
    for (let i = 0; i < pts.length; i++) {
      if (!on(i) && !(i > 0 && on(i - 1))) {
        prevBase = -1;
        continue;
      }
      const base = verts.length / ROAD_FLOATS;
      const [px, py] = pts[i];
      const [tx, ty] = tangents[i];
      const k = patch(px, py);
      for (const [o, col] of cross) {
        const [x, y] = [px - ty * o, py + tx * o];
        verts.push(...toMesh(x, y, surface(x, y) + lift), ...normalAt(x, y), col[0] * k, col[1] * k, col[2] * k);
      }
      if (prevBase >= 0) {
        for (let j = 0; j + 1 < cross.length; j++) {
          const [a, b, c, d] = [prevBase + j, prevBase + j + 1, base + j + 1, base + j];
          idx.push(a, b, c, a, c, d);
        }
      }
      prevBase = on(i) ? base : -1;
    }
  };

  /** A polyline in cells as stations about `every` metres apart, in physics metres. */
  const path = (cells: [number, number][], every: number) => {
    const pts = resampled(cells.map(([x, y]) => [(x - 0.5) * cellM, (y - 0.5) * cellM]), every);
    const dist = [0];
    for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const tangents = pts.map((_, i) => {
      const [a, b] = [pts[Math.max(0, i - 1)], pts[Math.min(pts.length - 1, i + 1)]];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l] as [number, number];
    });
    // OSM ways run on past the edge of the map, where there is no ground to lie on.
    const inside = pts.map(([x, y]) => x >= 0 && y >= 0 && x <= mapW && y <= mapH);
    return { pts, dist, tangents, inside };
  };
  const line = (o: number, w: number, col: Colour): [number, Colour][] => [[o - w / 2, col], [o + w / 2, col]];

  const junctions = junctionTest(features, cellM);
  features.forEach((f, id) => {
    const usual = USUAL_WIDTH[f.kind];
    if (usual === undefined || f.pts.length < 2) return;
    const width = f.width ?? usual;
    const half = width / 2;
    const { pts, dist, tangents, inside } = path(f.pts, step);
    const lift = LIFT[f.kind];
    strip(pts, tangents, sections(f.kind, width, winter).map(([t, c]) => [t * half, c]), lift, (i) => inside[i]);
    if (f.marked && !winter) {
      // Markings stop where another road joins or crosses.
      const clear = pts.map((p, i) => inside[i] && !junctions(p, tangents[i], id));
      const edge = (f.carriageway ?? width - 0.6) / 2;
      for (const sd of [-1, 1]) strip(pts, tangents, line(sd * edge, MARKING_W, WHITE), lift + MARKING_LIFT, (i) => clear[i]);
      strip(pts, tangents, line(0, MARKING_W, YELLOW), lift + MARKING_LIFT, (i) => clear[i] && dist[i] % (DASH_M + GAP_M) < DASH_M);
    }
  });

  // Public roads' own markings, already placed on their side of the road.
  for (const m of winter ? [] : street?.markings ?? []) {
    const { pts, dist, tangents, inside } = path(m.pts, 1);
    const col = m.colour === "yellow" ? YELLOW : WHITE;
    const lift = LIFT.road + MARKING_LIFT;
    const dashes = DASHES[m.pattern];
    const on = (i: number) => inside[i] && (!dashes || dist[i] % (dashes[0] + dashes[1]) < dashes[0]);
    if (m.pattern === "double") {
      for (const sd of [-1, 1]) strip(pts, tangents, line(sd * (m.w / 2 + 0.05), m.w, col), lift, on);
    } else {
      strip(pts, tangents, line(0, m.w, col), lift, on);
    }
  }
  return { vertices: Float32Array.from(verts), indices: Uint32Array.from(idx) };
}

/**
 * Whether a point on road `self` lies on another road meeting it at an angle: a junction. Roads
 * running the same way are the same road continued in another OSM way, and don't count.
 */
function junctionTest(features: Feature[], cellM: number) {
  const BUCKET = 16;
  const grid = new Map<string, { id: number; a: [number, number]; b: [number, number]; half: number }[]>();
  const key = (x: number, y: number) => `${Math.floor(x / BUCKET)},${Math.floor(y / BUCKET)}`;
  features.forEach((f, id) => {
    const usual = USUAL_WIDTH[f.kind];
    if (usual === undefined) return;
    const half = (f.width ?? usual) / 2;
    const m = f.pts.map(([x, y]) => [(x - 0.5) * cellM, (y - 0.5) * cellM] as [number, number]);
    for (let i = 0; i + 1 < m.length; i++) {
      const [a, b] = [m[i], m[i + 1]];
      const pad = half + 1;
      for (let bx = Math.floor((Math.min(a[0], b[0]) - pad) / BUCKET); bx <= Math.floor((Math.max(a[0], b[0]) + pad) / BUCKET); bx++) {
        for (let by = Math.floor((Math.min(a[1], b[1]) - pad) / BUCKET); by <= Math.floor((Math.max(a[1], b[1]) + pad) / BUCKET); by++) {
          const k = `${bx},${by}`;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k)!.push({ id, a, b, half });
        }
      }
    }
  });
  return ([x, y]: [number, number], [tx, ty]: [number, number], self: number) => {
    for (const s of grid.get(key(x, y)) ?? []) {
      if (s.id === self) continue;
      const [dx, dy] = [s.b[0] - s.a[0], s.b[1] - s.a[1]];
      const len = Math.hypot(dx, dy) || 1;
      if (Math.abs((dx * tx + dy * ty) / len) > 0.9) continue;
      const t = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (y - s.a[1]) * dy) / (len * len)));
      if (Math.hypot(x - s.a[0] - dx * t, y - s.a[1] - dy * t) < s.half + 0.5) return true;
    }
    return false;
  };
}

/** Points along a polyline about `every` metres apart, keeping its vertices. */
function resampled(m: number[][], every: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i + 1 < m.length; i++) {
    const [a, b] = [m[i], m[i + 1]];
    const parts = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / every));
    for (let k = 0; k < parts; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]);
  }
  if (m.length) pts.push([m[m.length - 1][0], m[m.length - 1][1]]);
  return pts;
}

const GALVANISED: Vec3 = [0.66, 0.68, 0.7];
const WOOD: Vec3 = [0.36, 0.27, 0.18];
const LAMP: Vec3 = [0.85, 0.85, 0.8];
const LAMP_POLE_M = 8;
const LAMP_ARM_M = 1.6;
const RAIL_LOW = 0.5;
const RAIL_HIGH = 0.82;

/**
 * Crash barriers (posts and a steel rail along the road side) and street lights (pole, arm out
 * over the road, lamp head), as indexed triangles like `roadMesh`.
 */
export function streetFurniture(street: StreetDetails, cellM: number,
  surface: (x: number, y: number) => number, toMesh: (x: number, y: number, z: number) => Vec3) {
  const w = writer();
  const tube = tubes(w, toMesh);
  const metres = ([x, y]: [number, number]): [number, number] => [(x - 0.5) * cellM, (y - 0.5) * cellM];

  for (const b of street.barriers) {
    const pts = resampled(b.pts.map(metres), 2);
    const post = b.wood ? WOOD : GALVANISED;
    for (const [x, y] of pts) {
      const g = surface(x, y);
      tube([x, y, g - 0.2], [x, y, g + RAIL_HIGH], b.wood ? 0.08 : 0.05, b.wood ? 0.08 : 0.05, post, 4);
    }
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, c] = [pts[i], pts[i + 1]];
      const [ga, gc] = [surface(a[0], a[1]), surface(c[0], c[1])];
      const [dx, dy] = [c[0] - a[0], c[1] - a[1]];
      const out: Vec3 = (() => {
        const p = toMesh(a[0] - dy, a[1] + dx, ga), q = toMesh(a[0], a[1], ga);
        return [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
      })();
      // The rail's corrugation: a shallow V between its top and bottom edges.
      const mid = (RAIL_LOW + RAIL_HIGH) / 2;
      for (const [h0, h1, shade] of [[RAIL_LOW, mid, 0.85], [mid, RAIL_HIGH, 1]] as const) {
        const col: Vec3 = [GALVANISED[0] * shade, GALVANISED[1] * shade, GALVANISED[2] * shade];
        const quad = [toMesh(a[0], a[1], ga + h0), toMesh(c[0], c[1], gc + h0), toMesh(c[0], c[1], gc + h1), toMesh(a[0], a[1], ga + h1)] as const;
        w.quad(...quad, col, out);
        w.quad(...quad, col, [-out[0], -out[1], -out[2]]);
      }
      if (b.bridge) tube([a[0], a[1], ga + 1.1], [c[0], c[1], gc + 1.1], 0.04, 0.04, GALVANISED, 5);
    }
  }

  for (const [cx, cy, arm] of street.lights) {
    const [x, y] = metres([cx, cy]);
    const g = surface(x, y);
    const [ax, ay] = [Math.cos(arm), Math.sin(arm)];
    const top: Vec3 = [x, y, g + LAMP_POLE_M];
    const end: Vec3 = [x + ax * LAMP_ARM_M, y + ay * LAMP_ARM_M, g + LAMP_POLE_M + 0.25];
    tube([x, y, g - 0.3], top, 0.09, 0.06, GALVANISED, 6);
    tube(top, end, 0.04, 0.035, GALVANISED, 5);
    tube([end[0] - ax * 0.1, end[1] - ay * 0.1, end[2] - 0.05], [end[0] + ax * 0.5, end[1] + ay * 0.5, end[2] - 0.08], 0.12, 0.08, LAMP, 6);
  }

  // Repack the shape writer's flat triangles into this file's indexed vertex layout.
  const n = w.out.length / MESH_FLOATS;
  const vertices = new Float32Array(n * ROAD_FLOATS);
  for (let i = 0; i < n; i++) vertices.set(w.out.slice(i * MESH_FLOATS, i * MESH_FLOATS + ROAD_FLOATS), i * ROAD_FLOATS);
  return { vertices, indices: Uint32Array.from({ length: n }, (_, i) => i) };
}
