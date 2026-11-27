import { cross, normalize, sub, type Vec3 } from "./gl";
import { atlasUv, Cell } from "./foliage";

/** Interleaved position (3), normal (3), colour (3), flags (1), texture UV (2). */
export const MESH_FLOATS = 12;

/** Vertex flags, combined. */
export const Flag = {
  /** Colour is a brightness factor on the instance's palette colour. */
  PALETTE: 1,
  /** Part of the crown: its height maps into the span above the instance's crown base. */
  CROWN: 2,
  /** Textured from the foliage atlas. */
  ATLAS: 4,
  /** Textured from the instance's species impostor. */
  IMPOSTOR: 8,
  /** Opaque bark textured from the foliage atlas. */
  BARK: 16,
} as const;

/**
 * A fixed colour, or the instance's palette colour: `"palette"` as is, `{ tint }` scaled by a
 * brightness factor.
 */
type Colour = [number, number, number] | "palette" | { tint: number };
type Uv = [number, number];

class Builder {
  data: number[] = [];

  vertex(p: Vec3, n: Vec3, rgb: number[], flags: number, uv: Uv = [0, 0]) {
    this.data.push(...p, ...n, ...rgb, flags, ...uv);
  }

  /**
   * Adds a triangle, flipping it if its normal points towards `inside`. `normals` replaces the
   * flat normal per vertex, for surfaces meant to look rounder than their facets.
   */
  tri(a: Vec3, b: Vec3, c: Vec3, col: Colour | [Colour, Colour, Colour], inside: Vec3, normals?: [Vec3, Vec3, Vec3], flags = 0) {
    let n = normalize(cross(sub(b, a), sub(c, a)));
    const centre: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    const out = sub(centre, inside);
    let cols: Colour[] = Array.isArray(col) && col.length === 3 && typeof col[0] !== "number" ? (col as Colour[]) : [col as Colour, col as Colour, col as Colour];
    let ns = normals;
    if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) {
      [b, c] = [c, b];
      cols = [cols[0], cols[2], cols[1]];
      if (ns) ns = [ns[0], ns[2], ns[1]];
      n = [-n[0], -n[1], -n[2]];
    }
    [a, b, c].forEach((p, i) => {
      const cl = cols[i];
      const [rgb, pal] = cl === "palette" ? [[1, 1, 1], Flag.PALETTE] : "tint" in (cl as object) ? [Array(3).fill((cl as { tint: number }).tint), Flag.PALETTE] : [cl as number[], 0];
      this.vertex(p, ns ? ns[i] : n, rgb, pal | flags);
    });
  }

  /**
   * A textured quad p0 p1 p2 p3 (in order round its edge) with per-corner UVs, normals and
   * palette tints. Drawn from both sides.
   */
  card(p: [Vec3, Vec3, Vec3, Vec3], uv: [Uv, Uv, Uv, Uv], n: [Vec3, Vec3, Vec3, Vec3], tint: [number, number, number, number], flags: number) {
    for (const i of [0, 1, 2, 0, 2, 3]) this.vertex(p[i], n[i], [tint[i], tint[i], tint[i]], flags, uv[i]);
  }

  build() {
    return new Float32Array(this.data);
  }
}

const ring = (sides: number, r: number, y: number, phase = 0): Vec3[] =>
  Array.from({ length: sides }, (_, i) => {
    const a = phase + (i / sides) * Math.PI * 2;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  });

/** Deterministic pseudo-random value in [0, 1) for shaping a model. */
const rnd = (i: number) => {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
};

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * A tapered trunk from `base` to `top`, in segments of the given bark colours from the bottom.
 * With `texture`, the atlas cell is wrapped round it, its V span split between the segments.
 */
function trunk(b: Builder, sides: number, base: Vec3, top: Vec3, r0: number, r1: number, bark: [number, number, number][], flags = 0, texture?: { cell: number; v0: number; v1: number }) {
  const segs = bark.length;
  for (let k = 0; k < segs; k++) {
    if (texture) {
      barkSegment(b, sides, lerp3(base, top, k / segs), lerp3(base, top, (k + 1) / segs), r0 + (r1 - r0) * (k / segs), r0 + (r1 - r0) * ((k + 1) / segs), bark[k], flags,
        texture.cell, texture.v0 + (texture.v1 - texture.v0) * (k / segs), texture.v0 + (texture.v1 - texture.v0) * ((k + 1) / segs));
      continue;
    }
    const [t0, t1] = [k / segs, (k + 1) / segs];
    const [c0, c1] = [lerp3(base, top, t0), lerp3(base, top, t1)];
    const [lo, hi] = [ring(sides, r0 + (r1 - r0) * t0, 0), ring(sides, r0 + (r1 - r0) * t1, 0)];
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const p = (r: Vec3[], idx: number, c: Vec3): Vec3 => [c[0] + r[idx][0], c[1], c[2] + r[idx][2]];
      const radial = (idx: number): Vec3 => normalize([lo[idx][0], 0, lo[idx][2]]);
      b.tri(p(lo, i, c0), p(lo, j, c0), p(hi, j, c1), bark[k], c0, [radial(i), radial(j), radial(j)], flags);
      b.tri(p(lo, i, c0), p(hi, j, c1), p(hi, i, c1), bark[k], c0, [radial(i), radial(j), radial(i)], flags);
    }
  }
}

/** One textured trunk segment: atlas U runs once round it, V from `v0` at its foot to `v1` at its top. */
function barkSegment(b: Builder, sides: number, c0: Vec3, c1: Vec3, r0: number, r1: number, rgb: number[], flags: number, cell: number, v0: number, v1: number) {
  for (let i = 0; i < sides; i++) {
    const [a0, a1] = [(i / sides) * Math.PI * 2, ((i + 1) / sides) * Math.PI * 2];
    const corner = (c: Vec3, r: number, a: number): Vec3 => [c[0] + Math.cos(a) * r, c[1], c[2] + Math.sin(a) * r];
    const n = (a: number): Vec3 => [Math.cos(a), 0, Math.sin(a)];
    const uv = (u: number, v: number) => atlasUv(cell, u, v);
    const [u0, u1] = [i / sides, (i + 1) / sides];
    const quad: [Vec3, Vec3, Vec3, Vec3] = [corner(c0, r0, a0), corner(c0, r0, a1), corner(c1, r1, a1), corner(c1, r1, a0)];
    const uvs = [uv(u0, v0), uv(u1, v0), uv(u1, v1), uv(u0, v1)];
    const ns = [n(a0), n(a1), n(a1), n(a0)];
    for (const j of [0, 2, 1, 0, 3, 2]) b.vertex(quad[j], ns[j], rgb, flags | Flag.BARK, uvs[j]);
  }
}

/** Foliage normal: out from the trunk axis and upward, so a crown shades as one rounded mass. */
const crownNormal = (p: Vec3, up = 0.55): Vec3 => normalize([p[0] * 2, up, p[2] * 2]);

/**
 * A clump of three crossed cards (one flat, two upright) showing an atlas cell, centred at `c`,
 * `size` across and `height` tall (both in model units).
 */
function cardClump(b: Builder, cell: number, c: Vec3, size: number, height: number, turn: number, tint: number, flags: number) {
  const uv: [Uv, Uv, Uv, Uv] = [atlasUv(cell, 0, 1), atlasUv(cell, 1, 1), atlasUv(cell, 1, 0), atlasUv(cell, 0, 0)];
  const h = size / 2;
  const [cs, sn] = [Math.cos(turn), Math.sin(turn)];
  const flat: [Vec3, Vec3, Vec3, Vec3] = [[-h, 0, -h], [h, 0, -h], [h, 0, h], [-h, 0, h]].map(([x, y, z]) =>
    add(c, [x * cs - z * sn, y + (x + z) * 0.08 * size, x * sn + z * cs])) as [Vec3, Vec3, Vec3, Vec3];
  const upright = (a: number): [Vec3, Vec3, Vec3, Vec3] => {
    const [dx, dz] = [Math.cos(a) * h, Math.sin(a) * h];
    return [add(c, [-dx, -height / 2, -dz]), add(c, [dx, -height / 2, dz]), add(c, [dx, height / 2, dz]), add(c, [-dx, height / 2, -dz])];
  };
  for (const quad of [flat, upright(turn + 0.6), upright(turn + 0.6 + Math.PI / 2)]) {
    const n = quad.map((p) => crownNormal(p)) as [Vec3, Vec3, Vec3, Vec3];
    const t = quad.map((p) => tint * (p[1] < c[1] ? 0.8 : 1.05)) as [number, number, number, number];
    b.card(quad, uv, n, t, flags);
  }
}

const FOLIAGE = Flag.PALETTE | Flag.CROWN | Flag.ATLAS;

/** Typical crown width over crown height, for keeping offsets inside a crown in proportion. */
const ASPECT = 0.45;

/**
 * A Norway spruce, 1 unit tall and 1 across at its widest. The trunk runs the full height; the
 * crown (heights 0–1 within it) sits above the instance's crown base: whorls of drooping branch
 * cards, longest at the bottom, dark near the trunk.
 */
export function spruce(): Float32Array {
  const b = new Builder();
  trunk(b, 6, [0, 0, 0], [0, 1, 0], 0.035, 0.004, [[0.3, 0.25, 0.21], [0.27, 0.22, 0.18]]);
  const whorls = 30;
  const branches = 8;
  const uvAt = (u: number, v: number) => atlasUv(Cell.spruceBranch, u, v);
  for (let k = 0; k < whorls; k++) {
    const t = k / whorls;
    const y = Math.pow(t, 0.92) * 0.97;
    const R = 0.5 * Math.pow(1 - t, 0.85) * (0.85 + 0.25 * rnd(k + 1)) + 0.03;
    for (let j = 0; j < branches; j++) {
      const a = (j / branches) * Math.PI * 2 + k * 2.4 + rnd(k * 7 + j) * 0.6;
      const dir: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      const side: Vec3 = [-Math.sin(a), 0, Math.cos(a)];
      const len = R * (0.8 + 0.35 * rnd(k * 13 + j));
      // The branch rises a little from the trunk, then its outer half droops. Crown heights are
      // stretched by the crown's height, about twice its width, so vertical offsets are halved.
      const along = (f: number): Vec3 => add(scale(dir, len * f), [0, y + len * ASPECT * (0.12 * f - 0.4 * f * f) - 0.003, 0]);
      const tilt = (rnd(k * 31 + j) - 0.5) * 0.6 * ASPECT;
      const across = (f: number, s: number): Vec3 => {
        const w = len * (0.12 + 0.3 * Math.sin(Math.PI * Math.min(1, f * 0.9 + 0.1)));
        return add(scale(side, s * w), [0, s * w * tilt, 0]);
      };
      const low = 0.8 + 0.25 * t;
      // Two cards per branch, each showing the spray, so needles stay small on long branches.
      for (const [f0, f1] of [[0, 0.58], [0.42, 1]]) {
        const quad: [Vec3, Vec3, Vec3, Vec3] = [add(along(f0), across(f0, -1)), add(along(f1), across(f1, -1)), add(along(f1), across(f1, 1)), add(along(f0), across(f0, 1))];
        const [u0, u1] = f0 === 0 ? [0, 1] : [0.12, 1];
        const uv: [Uv, Uv, Uv, Uv] = [uvAt(u0, 0.05), uvAt(u1, 0.05), uvAt(u1, 0.95), uvAt(u0, 0.95)];
        const tint = [0.55 + 0.45 * f0, 0.55 + 0.55 * f1, 0.55 + 0.55 * f1, 0.55 + 0.45 * f0].map((v) => v * low) as [number, number, number, number];
        b.card(quad, uv, quad.map((p) => crownNormal(p)) as [Vec3, Vec3, Vec3, Vec3], tint, FOLIAGE);
      }
    }
  }
  // The leader: two crossed upright cards at the very top.
  for (const a of [0, Math.PI / 2]) {
    const s: Vec3 = [Math.cos(a) * 0.06, 0, Math.sin(a) * 0.06];
    const quad: [Vec3, Vec3, Vec3, Vec3] = [add([0, 0.88, 0], scale(s, -1)), add([0, 1.0, 0], scale(s, -0.3)), add([0, 1.0, 0], s), add([0, 0.88, 0], s)];
    const uv: [Uv, Uv, Uv, Uv] = [atlasUv(Cell.spruceBranch, 0, 0), atlasUv(Cell.spruceBranch, 1, 0.3), atlasUv(Cell.spruceBranch, 1, 0.7), atlasUv(Cell.spruceBranch, 0, 1)];
    b.card(quad, uv, quad.map(() => [0, 1, 0] as Vec3) as [Vec3, Vec3, Vec3, Vec3], [1, 1, 1, 1], FOLIAGE);
  }
  return b.build();
}

/**
 * A Scots pine: a straight trunk, grey-brown low down and orange higher up, bare to a crown of
 * needle tufts on crooked boughs.
 */
export function pine(): Float32Array {
  const b = new Builder();
  trunk(b, 6, [0, 0, 0], [0, 0.97, 0], 0.03, 0.008, [[0.33, 0.27, 0.22], [0.42, 0.31, 0.23], [0.62, 0.39, 0.24], [0.68, 0.42, 0.26]]);
  const clumps = 16;
  for (let i = 0; i < clumps; i++) {
    const t = i / (clumps - 1);
    const y = 1 - t * 0.85 - rnd(i + 40) * 0.05;
    const a = i * 2.4 + rnd(i) * 0.8;
    const out = i === 0 ? 0.02 : (0.12 + 0.2 * rnd(i + 20)) * Math.sin(Math.PI * (0.25 + t * 0.6));
    const c: Vec3 = [Math.cos(a) * out, y, Math.sin(a) * out];
    if (out > 0.05) trunk(b, 3, [0, y - 0.08, 0], [c[0] * 0.9, y - 0.01, c[2] * 0.9], 0.008, 0.004, [[0.55, 0.36, 0.24]], Flag.CROWN);
    cardClump(b, Cell.pineTuft, c, 0.36 + 0.16 * rnd(i + 60), 0.22, rnd(i + 70) * 6, 0.9 + 0.2 * rnd(i + 3), FOLIAGE);
  }
  return b.build();
}

/**
 * A birch: a slender, slightly bent white trunk with a dark foot, under a tall, loose crown of
 * hanging twig clumps (leaves in summer, bare twigs in winter: the renderer picks the cell).
 */
export function birch(): Float32Array {
  const b = new Builder();
  const lean = (y: number): Vec3 => [0.04 * y * y, y, 0.02 * y];
  const segs = 5;
  for (let k = 0; k < segs; k++) {
    const [y0, y1] = [(k / segs) * 0.95, ((k + 1) / segs) * 0.95];
    trunk(b, 6, lean(y0), lean(y1), 0.03 - k * 0.005, 0.025 - k * 0.005, [[0.95, 0.95, 0.93]], 0, { cell: Cell.birchBark, v0: 1 - y0, v1: 1 - y1 });
  }
  const clumps = 22;
  for (let i = 0; i < clumps; i++) {
    const t = i / (clumps - 1);
    const y = 0.96 - t * 0.85 - rnd(i + 45) * 0.04;
    const a = i * 2.4 + rnd(i + 5);
    const out = Math.sin(Math.PI * (0.12 + t * 0.75)) * (0.14 + 0.12 * rnd(i + 15));
    const c: Vec3 = [Math.cos(a) * out + 0.03, y, Math.sin(a) * out];
    cardClump(b, Cell.birchLeaves, c, 0.28 + 0.14 * Math.sin(Math.PI * t), 0.18, rnd(i + 30) * 6, 0.85 + 0.25 * rnd(i + 9), FOLIAGE);
  }
  return b.build();
}

/**
 * Ground cover showing an atlas cell (rooted at its bottom centre) on three upright cards
 * crossed at 60°, 1 unit tall and about 1.4 across.
 */
export function groundCover(cell: number): Float32Array {
  const b = new Builder();
  const uv: [Uv, Uv, Uv, Uv] = [atlasUv(cell, 0, 1), atlasUv(cell, 1, 1), atlasUv(cell, 1, 0), atlasUv(cell, 0, 0)];
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI) / 3;
    const [dx, dz] = [Math.cos(a) * 0.7, Math.sin(a) * 0.7];
    const quad: [Vec3, Vec3, Vec3, Vec3] = [[-dx, -0.05, -dz], [dx, -0.05, dz], [dx, 1, dz], [-dx, 1, -dz]];
    b.card(quad, uv, quad.map((p) => normalize([p[0], 1.2, p[2]])) as [Vec3, Vec3, Vec3, Vec3], [0.6, 0.6, 1.05, 1.05], Flag.PALETTE | Flag.ATLAS);
  }
  return b.build();
}

/** A lumpy boulder, 1 unit across and half a unit tall above the ground, sunk a little into it. */
export function rock(): Float32Array {
  const b = new Builder();
  const [sides, stacks] = [10, 6];
  const pt = (si: number, st: number): Vec3 => {
    const theta = (st / stacks) * Math.PI;
    const phi = (si / sides) * Math.PI * 2;
    const bump = st === 0 || st === stacks ? 1 : 0.75 + 0.45 * rnd(si * 7 + st * 31);
    return [Math.sin(theta) * Math.cos(phi) * 0.5 * bump, Math.cos(theta) * 0.45 * bump + 0.12, Math.sin(theta) * Math.sin(phi) * 0.5 * bump];
  };
  for (let st = 0; st < stacks; st++) {
    for (let si = 0; si < sides; si++) {
      const [p, q, r, t] = [pt(si, st), pt(si + 1, st), pt(si + 1, st + 1), pt(si, st + 1)];
      const tint = (v: Vec3): Colour => ({ tint: 0.75 + 0.35 * rnd(v[0] * 91 + v[2] * 37) });
      if (st > 0) b.tri(p, q, r, [tint(p), tint(q), tint(r)], [0, 0.12, 0]);
      if (st < stacks - 1) b.tri(p, r, t, [tint(p), tint(r), tint(t)], [0, 0.12, 0]);
    }
  }
  return b.build();
}

/** Half the width of an impostor quad: wide enough for the longest branches. */
export const IMPOSTOR_HALF = 0.65;

/** Two crossed upright quads showing the instance's species impostor, 1 unit tall. */
export function impostor(): Float32Array {
  const b = new Builder();
  for (const a of [0, Math.PI / 2]) {
    const [dx, dz] = [Math.cos(a) * IMPOSTOR_HALF, Math.sin(a) * IMPOSTOR_HALF];
    const n: Vec3 = [Math.sin(a), 0, -Math.cos(a)];
    b.card([[-dx, 0, -dz], [dx, 0, dz], [dx, 1, dz], [-dx, 1, -dz]], [[0, 1], [1, 1], [1, 0], [0, 0]], [n, n, n, n], [1, 1, 1, 1], Flag.PALETTE | Flag.IMPOSTOR);
  }
  return b.build();
}

/**
 * A house with a gable roof: footprint 1 × 1, walls 1 tall, ridge along x. Walls extend below
 * ground so houses on slopes don't float.
 */
export function house(): Float32Array {
  const b = new Builder();
  const roof: Colour = [0.22, 0.2, 0.2];
  const c: Vec3 = [0, 0.4, 0];
  const [x0, x1, z0, z1, y0, y1, ridge] = [-0.5, 0.5, -0.5, 0.5, -0.6, 1, 1.5];
  const quad = (p: Vec3, q: Vec3, r: Vec3, s: Vec3, col: Colour, inside: Vec3) => {
    b.tri(p, q, r, col, inside);
    b.tri(p, r, s, col, inside);
  };
  quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], "palette", c);
  quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], "palette", c);
  quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], "palette", c);
  quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], "palette", c);
  b.tri([x0, y1, z0], [x0, y1, z1], [x0, ridge, 0], "palette", c);
  b.tri([x1, y1, z0], [x1, y1, z1], [x1, ridge, 0], "palette", c);
  const e = 0.08;
  quad([x0 - e, y1 - 0.05, z0 - e], [x1 + e, y1 - 0.05, z0 - e], [x1 + e, ridge, 0], [x0 - e, ridge, 0], roof, [0, 0, 0.5]);
  quad([x0 - e, y1 - 0.05, z1 + e], [x1 + e, y1 - 0.05, z1 + e], [x1 + e, ridge, 0], [x0 - e, ridge, 0], roof, [0, 0, -0.5]);
  return b.build();
}

/** A skier facing +x, about 1.75 m tall, skis 1.7 m long. */
export function skier(): Float32Array {
  const b = new Builder();
  const box = (c: Vec3, size: Vec3, col: Colour, lean = 0) => {
    const [hx, hy, hz] = [size[0] / 2, size[1] / 2, size[2] / 2];
    // Leaning forward: the top of the box shifts along +x.
    const p = (sx: number, sy: number, sz: number): Vec3 => [c[0] + sx * hx + (sy > 0 ? lean : 0), c[1] + sy * hy, c[2] + sz * hz];
    const v = [p(-1, -1, -1), p(1, -1, -1), p(1, 1, -1), p(-1, 1, -1), p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1)];
    const centre: Vec3 = [c[0] + lean / 2, c[1], c[2]];
    for (const [a, bb, cc, d] of [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [3, 2, 6, 7], [0, 3, 7, 4], [1, 2, 6, 5]]) {
      b.tri(v[a], v[bb], v[cc], col, centre);
      b.tri(v[a], v[cc], v[d], col, centre);
    }
  };
  const [jacket, pants, skin, ski, boot]: Colour[] = [[0.75, 0.12, 0.1], [0.12, 0.13, 0.18], [0.85, 0.65, 0.5], [0.95, 0.8, 0.1], [0.1, 0.1, 0.1]];
  for (const z of [-0.13, 0.13]) {
    box([0.05, 0.02, z], [1.7, 0.03, 0.09], ski);
    box([0, 0.12, z], [0.28, 0.2, 0.12], boot);
    box([0.05, 0.5, z], [0.16, 0.6, 0.15], pants, 0.12);
    box([0.25, 1.05, z * 2.2], [0.1, 0.5, 0.09], jacket, 0.1);
    box([0.42, 0.62, z * 2.6], [0.02, 1.1, 0.02], boot, -0.25);
  }
  box([0.12, 1.12, 0], [0.26, 0.55, 0.4], jacket, 0.15);
  box([0.33, 1.52, 0], [0.22, 0.24, 0.2], skin);
  box([0.33, 1.65, 0], [0.25, 0.08, 0.23], [0.95, 0.95, 0.95]);
  return b.build();
}
