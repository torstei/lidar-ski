/** Flat-shaded triangle building in the mesh vertex layout (see `MESH_FLOATS`). */

import type { Vec3 } from "./gl";

export type ToMesh = (x: number, y: number, z: number) => Vec3;
export type Uv = [number, number];

/** Flat-shaded triangles in the mesh vertex layout, each facing towards an `outward` hint. */
export function writer() {
  const out: number[] = [];
  const tri = (a: Vec3, b: Vec3, c: Vec3, col: Vec3, outward: Vec3, uv?: [Uv, Uv, Uv], flags = 0) => {
    const [u, v] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]];
    let n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(...n) || 1;
    const flip = n[0] * outward[0] + n[1] * outward[1] + n[2] * outward[2] < 0 ? -1 : 1;
    n = [(n[0] / len) * flip, (n[1] / len) * flip, (n[2] / len) * flip];
    [a, b, c].forEach((p, i) => out.push(...p, ...n, ...col, flags, ...(uv ? uv[i] : [0, 0])));
  };
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, col: Vec3, outward: Vec3, uv?: [Uv, Uv, Uv, Uv], flags = 0) => {
    tri(a, b, c, col, outward, uv && [uv[0], uv[1], uv[2]], flags);
    tri(a, c, d, col, outward, uv && [uv[0], uv[2], uv[3]], flags);
  };
  return { out, tri, quad };
}

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const along = (a: Vec3, d: Vec3, t: number): Vec3 => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
export const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Draws tapered tubes (`sides`-sided, capped) between points in physics metres. */
export function tubes({ quad, tri }: ReturnType<typeof writer>, toMesh: ToMesh) {
  return (a: Vec3, b: Vec3, r0: number, r1: number, col: Vec3, sides = 6) => {
    const d = unit(sub(b, a));
    const e1 = unit(cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const e2 = cross(d, e1);
    const ring = (c: Vec3, r: number) => Array.from({ length: sides }, (_, k) => {
      const t = (k / sides) * Math.PI * 2;
      return toMesh(...along(along(c, e1, Math.cos(t) * r), e2, Math.sin(t) * r));
    });
    const [ra, rb] = [ring(a, r0), ring(b, r1)];
    const [ma, mb] = [toMesh(...a), toMesh(...b)];
    for (let k = 0; k < sides; k++) {
      const j = (k + 1) % sides;
      quad(ra[k], rb[k], rb[j], ra[j], col, sub(ra[k], ma));
      tri(ma, ra[k], ra[j], col, sub(ma, mb));
      tri(mb, rb[k], rb[j], col, sub(mb, ma));
    }
  };
}
