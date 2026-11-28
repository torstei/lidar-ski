import type { Vec3 } from "./gl";
import { ROAD_FLOATS } from "./roads";

/** Dashes along a run's line on the snow, in metres. */
const DASH_M = 4;
const GAP_M = 3;
const WIDTH_M = 0.6;
/** Height over the snow, so the line wins the depth test against the ground it lies on. */
const LIFT_M = 0.06;
const STEP_M = 1;

/** Norwegian piste colours by OpenStreetMap `piste:difficulty`, in sRGB. */
const COLOURS: Record<string, Vec3> = {
  novice: [0.1, 0.6, 0.25],
  easy: [0.1, 0.35, 0.85],
  intermediate: [0.85, 0.1, 0.1],
  advanced: [0.06, 0.06, 0.07],
  expert: [0.06, 0.06, 0.07],
};
const UNKNOWN: Vec3 = [0.95, 0.5, 0.05];

export const routeColour = (difficulty: string | undefined): Vec3 => (difficulty && COLOURS[difficulty]) || UNKNOWN;

/** A polyline in physics metres and the colour to draw it in. */
export interface RouteLine {
  pts: [number, number][];
  colour: Vec3;
}

/**
 * A dashed line draped over the ground along each polyline, as road-shader triangles.
 * `surface` gives the ground height at physics metres; `toMesh` maps to mesh space.
 */
export function routeMesh(lines: RouteLine[],
  surface: (x: number, y: number) => number, toMesh: (x: number, y: number, z: number) => Vec3) {
  const verts: number[] = [];
  const idx: number[] = [];
  const normalAt = (x: number, y: number): Vec3 => {
    const gx = (surface(x + 1, y) - surface(x - 1, y)) / 2;
    const gy = (surface(x, y + 1) - surface(x, y - 1)) / 2;
    const a = toMesh(x, y, 0), b = toMesh(x - gx, y - gy, 1);
    const n: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(...n) || 1;
    return [n[0] / l, n[1] / l, n[2] / l];
  };
  for (const { pts: line, colour } of lines) {
    // Stations every STEP_M along the line, with the distance run so far.
    const pts: [number, number, number][] = [];
    let run = 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const [a, b] = [line[i], line[i + 1]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.ceil(len / STEP_M));
      for (let k = i === 0 ? 0 : 1; k <= n; k++) pts.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, run + len * k / n]);
      run += len;
    }
    let prev = -1;
    for (let i = 0; i < pts.length; i++) {
      const [x, y, d] = pts[i];
      const on = d % (DASH_M + GAP_M) < DASH_M;
      if (!on) {
        prev = -1;
        continue;
      }
      const [p, q] = [pts[Math.max(0, i - 1)], pts[Math.min(pts.length - 1, i + 1)]];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const [tx, ty] = [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
      const base = verts.length / ROAD_FLOATS;
      for (const o of [-WIDTH_M / 2, WIDTH_M / 2]) {
        const [vx, vy] = [x - ty * o, y + tx * o];
        verts.push(...toMesh(vx, vy, surface(vx, vy) + LIFT_M), ...normalAt(vx, vy), ...colour);
      }
      if (prev >= 0) idx.push(prev, prev + 1, base + 1, prev, base + 1, base);
      prev = base;
    }
  }
  return { vertices: new Float32Array(verts), indices: new Uint32Array(idx) };
}
