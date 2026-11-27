import { atlasUv, Cell } from "./foliage";
import type { Vec3 } from "./gl";
import { Flag } from "./meshes";
import { along, sub, tubes, unit, writer, type ToMesh, type Uv } from "./shapes";

/** Where the skis are: physics metres, as the ski state reports them. */
export interface SkiPose {
  /** Between the boots, on the snow. */
  x: number;
  y: number;
  z: number;
  heading: number;
  /** Tilt onto the edges, radians, positive onto the right-hand edges. */
  edge: number;
  /** 0 for parallel skis, 1 for a full snowplough with the tips together. */
  plough: number;
  /** On the snow, so each ski lies along it rather than flying straight. */
  grounded: boolean;
  /** Hip joints, left then right, in physics metres: the legs run from the boots up to them. */
  hips: [Vec3, Vec3];
}

const SHIN = 0.46;
const THIGH = 0.46;

const LENGTH = 1.9;
/** From the boot to the tip: long enough that the tips show below a first-person view in a tuck and at speed. */
const AHEAD = 1.2;
const THICK = 0.022;
/** Half the gap between the skis. */
const STANCE = 0.12;
const CURL = 0.2;
const RISE = 0.08;
/** Widths at the shovel, under the boot and at the tail: a carving sidecut. */
const SHOVEL = 0.112;
const WAIST = 0.074;
const TAIL = 0.1;
/** Distance back from the tip of the shovel's widest point. */
const SHOVEL_AT = 0.2;
const TIP_ROUND = 0.07;

const TOP: Vec3 = [1, 1, 1];
const SIDE: Vec3 = [0.45, 0.4, 0.32];
const BINDING: Vec3 = [0.1, 0.1, 0.11];
const ACCENT: Vec3 = [0.83, 0.34, 0.12];
const BOOT: Vec3 = [0.16, 0.17, 0.2];
const BUCKLE: Vec3 = [0.7, 0.72, 0.75];
const PANTS: Vec3 = [0.12, 0.13, 0.18];

/** Ski width at `d` metres back from the tip. */
function skiWidth(d: number) {
  if (d < TIP_ROUND) {
    const k = (TIP_ROUND - d) / TIP_ROUND;
    return Math.max(0.3, Math.sqrt(1 - k * k)) * SHOVEL * 0.97;
  }
  if (d < SHOVEL_AT) return SHOVEL * (0.97 + 0.03 * (d - TIP_ROUND) / (SHOVEL_AT - TIP_ROUND));
  if (d < AHEAD) return WAIST + (SHOVEL - WAIST) * ((AHEAD - d) / (AHEAD - SHOVEL_AT)) ** 2;
  return WAIST + (TAIL - WAIST) * ((d - AHEAD) / (LENGTH - AHEAD)) ** 2;
}

/** Sample distances back from the tip, closer together round the tip. */
const STATIONS = [
  ...Array.from({ length: 14 }, (_, i) => LENGTH - (i * (LENGTH - SHOVEL_AT)) / 14),
  SHOVEL_AT, 0.15, 0.1, 0.07, 0.05, 0.033, 0.02, 0.009, 0,
];

/**
 * Two skis as triangles in mesh space, lying along the snow under `pose`. `surface` gives the
 * snow height at physics metres; `toMesh` maps physics metres to mesh space.
 */
export function skiPair(pose: SkiPose, surface: (x: number, y: number) => number, toMesh: ToMesh): Float32Array {
  const w = writer();
  const { out, quad } = w;
  const tube = tubes(w, toMesh);
  const [hx, hy] = [Math.cos(pose.heading), Math.sin(pose.heading)];
  const [ce, se] = [Math.cos(pose.edge), Math.sin(pose.edge)];
  for (const side of [-1, 1]) {
    // In a plough the tips turn in towards each other and the tails push apart.
    const yaw = pose.heading - side * 0.22 * pose.plough;
    const [fx, fy] = [Math.cos(yaw), Math.sin(yaw)];
    const [rx, ry] = [-fy, fx];
    const spread = side * (STANCE + 0.1 * pose.plough);
    const [bx, by] = [pose.x - hy * spread, pose.y + hx * spread];
    const slope = (surface(bx + fx * 0.7, by + fy * 0.7) - surface(bx - fx * 0.7, by - fy * 0.7)) / 1.4;
    // Tilted onto an edge, the ski rises so its lower edge stays on the snow.
    const lift = (SHOVEL / 2) * Math.abs(se);
    // Per station: bottom-left, top-left, bottom-right, top-right; and the topsheet's V.
    const baseZ = (t: number) => {
      let z = pose.z + slope * t;
      if (pose.grounded) z = Math.max(z, surface(bx + fx * t, by + fy * t) + 0.005);
      const k = Math.max(0, (t - (AHEAD - CURL)) / CURL);
      return z + lift + RISE * k * k;
    };
    // A point on the ski: `t` metres ahead of the boot, `lat` to its right, `v` above its base.
    const bootZ = baseZ(0);
    const place = (t: number, lat: number, v: number, z = baseZ(t)): Vec3 =>
      [bx + fx * t + rx * lat * ce, by + fy * t + ry * lat * ce, z + v - lat * se];
    const rows = STATIONS.map((d) => {
      const t = AHEAD - d;
      const z = baseZ(t);
      const width = skiWidth(d);
      return [-0.5, 0.5].flatMap((u) => [0, THICK].map((v) => toMesh(...place(t, u * width, v, z))));
    });
    const box = (t0: number, t1: number, half: number, v0: number, v1: number, col: Vec3) => {
      const c = [t0, t1].flatMap((t) => [-half, half].flatMap((l) => [v0, v1].map((v) => toMesh(...place(t, l, v, bootZ)))));
      const mid = toMesh(...place((t0 + t1) / 2, 0, (v0 + v1) / 2, bootZ));
      for (const [a, b, cc, d] of [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]]) {
        quad(c[a], c[b], c[cc], c[d], col, sub(c[a], mid));
      }
    };
    // Bindings, boot and shin, seen when glancing down.
    box(0.15, 0.22, 0.035, THICK, THICK + 0.05, BINDING);
    box(-0.26, -0.18, 0.035, THICK, THICK + 0.055, BINDING);
    box(0.17, 0.19, 0.036, THICK + 0.05, THICK + 0.058, ACCENT);
    box(-0.19, 0.17, 0.052, THICK + 0.02, THICK + 0.1, BOOT);
    box(-0.15, 0.06, 0.055, THICK + 0.1, THICK + 0.24, BOOT);
    box(-0.13, 0.04, 0.056, THICK + 0.15, THICK + 0.17, BUCKLE);
    // The knee bends forward, as far as the shin and thigh lengths need to join ankle and hip.
    const ankle = place(-0.04, 0, THICK + 0.22, bootZ);
    const hip = pose.hips[side < 0 ? 0 : 1];
    const span = sub(hip, ankle);
    const dist = Math.hypot(...span);
    const axis = unit(span);
    const fwd: Vec3 = [fx, fy, 0];
    const dot = fwd[0] * axis[0] + fwd[1] * axis[1] + fwd[2] * axis[2];
    const bend = unit([fwd[0] - axis[0] * dot, fwd[1] - axis[1] * dot, fwd[2] - axis[2] * dot]);
    const reach = Math.min(dist / 2, SHIN);
    const knee = along(along(ankle, axis, reach), bend, Math.sqrt(Math.max(0, SHIN * SHIN - reach * reach)));
    const hipEnd = along(knee, unit(sub(hip, knee)), THIGH);
    tube(ankle, knee, 0.065, 0.075, PANTS, 8);
    tube(knee, hipEnd, 0.075, 0.095, PANTS, 8);
    const up: Vec3 = [0, 1, 0];
    const right: Vec3 = [rx, 0, ry];
    const left: Vec3 = [-rx, 0, -ry];
    const uv = (u: number, d: number) => atlasUv(Cell.skiTop, 0.02 + 0.96 * u, Math.min(0.995, d / LENGTH)) as Uv;
    for (let i = 0; i + 1 < rows.length; i++) {
      const [a, b] = [rows[i], rows[i + 1]];
      const [da, db] = [STATIONS[i], STATIONS[i + 1]];
      quad(a[1], b[1], b[3], a[3], TOP, up, [uv(0, da), uv(0, db), uv(1, db), uv(1, da)], Flag.BARK);
      quad(a[0], b[0], b[1], a[1], SIDE, left);
      quad(a[2], b[2], b[3], a[3], SIDE, right);
    }
    const tail = rows[0];
    quad(tail[0], tail[2], tail[3], tail[1], SIDE, [-fx, 0, -fy]);
  }
  return new Float32Array(out);
}

/** A ski pole held in a gloved hand: physics metres. */
export interface PolePose {
  hand: Vec3;
  /** Unit vector from the grip towards the pole tip. */
  dir: Vec3;
  /** Unit vector from the hand back up the forearm. */
  arm: Vec3;
  shoulder: Vec3;
}

export const POLE_LENGTH = 1.25;
const SHAFT: Vec3 = [0.72, 0.74, 0.78];
const GRIP: Vec3 = [0.08, 0.08, 0.09];
const GLOVE: Vec3 = [0.14, 0.14, 0.16];
const CAP: Vec3 = [0.8, 0.84, 0.84];
const SLEEVE: Vec3 = [0.75, 0.12, 0.1];

/** Poles, gloves and the ends of the sleeves as triangles in mesh space. */
export function poles(list: PolePose[], toMesh: ToMesh): Float32Array {
  const w = writer();
  const tube = tubes(w, toMesh);
  for (const p of list) {
    const tip = along(p.hand, p.dir, POLE_LENGTH);
    // The grip's light top cap shows above the fist.
    tube(along(p.hand, p.dir, -0.1), along(p.hand, p.dir, -0.075), 0.02, 0.02, CAP, 8);
    tube(along(p.hand, p.dir, -0.075), along(p.hand, p.dir, 0.1), 0.018, 0.014, GRIP);
    tube(along(p.hand, p.dir, 0.1), along(p.hand, p.dir, POLE_LENGTH - 0.08), 0.009, 0.006, SHAFT);
    tube(along(p.hand, p.dir, POLE_LENGTH - 0.08), tip, 0.005, 0.002, GRIP, 4);
    // Basket near the tip.
    tube(along(p.hand, p.dir, POLE_LENGTH - 0.11), along(p.hand, p.dir, POLE_LENGTH - 0.1), 0.055, 0.05, GRIP, 8);
    // A fist round the grip, then the cuff and sleeve running back up the forearm.
    tube(along(p.hand, p.dir, -0.06), along(p.hand, p.dir, 0.07), 0.05, 0.047, GLOVE);
    tube(p.hand, along(p.hand, p.arm, 0.15), 0.045, 0.05, GLOVE);
    const elbow = along(p.hand, p.arm, 0.32);
    tube(along(p.hand, p.arm, 0.13), elbow, 0.058, 0.07, SLEEVE);
    tube(elbow, p.shoulder, 0.07, 0.085, SLEEVE);
  }
  return new Float32Array(w.out);
}
