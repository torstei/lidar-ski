import { invert, lookAt, multiply, normalize, perspective, program, uniforms, type Mat4, type Vec3 } from "./gl";
import { Cell, foliageAtlas } from "./foliage";
import { birch, groundCover, house, IMPOSTOR_HALF, impostor, MESH_FLOATS, pine, rock, spruce } from "./meshes";
import { ROAD_FLOATS, roadMesh, streetFurniture } from "./roads";
import { routeMesh, type RouteLine } from "./route";
import { INSTANCE_FLOATS, type World } from "./wasm";

export interface RealOptions {
  exag: number;
  treeDensity: number;
  winter: boolean;
  fog: number;
  /** A grey sky: no direct sun, light from the whole sky, thicker haze. */
  overcast?: boolean;
}

const COMMON = /* glsl */ `
uniform vec3 uSunDir, uSunCol, uSkyCol, uZenithCol, uGroundCol, uCamPos;
uniform float uFogDensity;
vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
vec3 sky(vec3 d) {
  float up = max(d.y, 0.0);
  vec3 c = mix(uSkyCol, uZenithCol, pow(up, 0.45));
  float s = max(dot(d, uSunDir), 0.0);
  c += uSunCol * (pow(s, 6.0) * 0.12 + pow(s, 64.0) * 0.4);
  return c;
}
vec3 applyFog(vec3 col, vec3 wp) {
  vec3 v = wp - uCamPos;
  float d = length(v);
  float f = 1.0 - exp(-d * uFogDensity);
  return mix(col, sky(normalize(vec3(v.x, max(v.y, 0.0) * 0.2, v.z))), f);
}
vec4 finish(vec3 x) {
  x *= 0.8;
  x = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  return vec4(pow(x, vec3(1.0 / 2.2)), 1.0);
}`;

const TERRAIN_VS = /* glsl */ `#version 300 es
in vec3 aPos;
in vec3 aNor;
uniform mat4 uViewProj;
out vec3 vWp;
out vec3 vN;
void main() {
  vWp = aPos;
  vN = aNor;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const TERRAIN_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
uniform sampler2D uAlbedo, uShade;
uniform vec2 uMapM;
uniform float uTime;
in vec3 vWp;
in vec3 vN;
out vec4 frag;
void main() {
  vec2 uv = vWp.xz / uMapM + 0.5;
  vec3 n = normalize(vN);
  vec4 al = texture(uAlbedo, uv);
  vec2 sh = texture(uShade, uv).rg;
  vec3 base = toLinear(al.rgb);
  if (abs(n.y) < 0.01) {
    float band = fract(vWp.y * 0.04 + sin(vWp.x * 0.01 + vWp.z * 0.013) * 0.3);
    base = toLinear(mix(vec3(0.33, 0.25, 0.19), vec3(0.47, 0.39, 0.3), step(0.5, band)));
    sh.y = 0.7;
  }
  vec3 col;
  if (al.a > 0.5) {
    vec2 p = vWp.xz * 0.06;
    vec3 wn = normalize(vec3(
      sin(p.x * 3.1 + uTime * 1.1) * 0.025 + sin(p.y * 5.3 - uTime * 1.7) * 0.015,
      1.0,
      cos(p.y * 2.7 + uTime * 0.9) * 0.025 + cos(p.x * 4.9 + uTime * 1.3) * 0.015));
    vec3 v = normalize(uCamPos - vWp);
    vec3 r = reflect(-v, wn);
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(wn, v), 0.0), 5.0);
    float spec = pow(max(dot(r, uSunDir), 0.0), 300.0) * sh.x;
    vec3 body = base * (uSkyCol * 0.4 * sh.y + uSunCol * 0.15 * sh.x);
    col = mix(body, sky(r) * mix(0.55, 1.0, sh.y), fres) + uSunCol * spec * 6.0;
  } else {
    // Ground texels are metres wide; add fine variation that fades out with distance.
    float near = 1.0 - smoothstep(20.0, 300.0, length(uCamPos - vWp));
    float det = vnoise(vWp.xz * 0.6) * 0.5 + vnoise(vWp.xz * 2.3) * 0.3 + vnoise(vWp.xz * 9.0) * 0.2;
    base *= mix(1.0, 0.7 + 0.6 * det, near);
    if (al.a > 0.15 && al.a < 0.4) {
      // Groomed snow: corduroy ribs and groomer lanes running down the fall line.
      vec2 fall = normalize(n.xz + vec2(1e-4));
      float across = dot(vWp.xz, vec2(-fall.y, fall.x));
      float camDist = length(uCamPos - vWp);
      float rib = sin(across * 6.2832 / 0.35) * 0.5 + 0.5;
      float lane = sin(across * 6.2832 / 4.5) * 0.5 + 0.5;
      base *= mix(1.0, 0.9 + 0.1 * rib, 1.0 - smoothstep(4.0, 40.0, camDist));
      base *= 0.97 + 0.03 * lane;
    }
    float ndl = max(dot(n, uSunDir), 0.0);
    vec3 amb = mix(uGroundCol, uSkyCol, n.y * 0.5 + 0.5) * sh.y;
    col = base * (uSunCol * ndl * sh.x + amb);
  }
  frag = finish(applyFog(col, vWp));
}`;

const ROAD_VS = /* glsl */ `#version 300 es
in vec3 aPos;
in vec3 aNor;
in vec3 aCol;
uniform mat4 uViewProj;
out vec3 vWp;
out vec3 vN;
out vec3 vCol;
void main() {
  vWp = aPos;
  vN = aNor;
  vCol = aCol;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

const ROAD_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
uniform sampler2D uShade;
uniform vec2 uMapM;
in vec3 vWp;
in vec3 vN;
in vec3 vCol;
out vec4 frag;
void main() {
  vec2 sh = texture(uShade, vWp.xz / uMapM + 0.5).rg;
  vec3 n = normalize(vN);
  float near = 1.0 - smoothstep(10.0, 200.0, length(uCamPos - vWp));
  float grit = vnoise(vWp.xz * 3.0) * 0.6 + vnoise(vWp.xz * 11.0) * 0.4;
  vec3 base = toLinear(vCol) * mix(1.0, 0.85 + 0.3 * grit, near);
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 amb = mix(uGroundCol, uSkyCol, n.y * 0.5 + 0.5) * sh.y;
  frag = finish(applyFog(base * (uSunCol * ndl * sh.x + amb), vWp));
}`;

const INSTANCE_VS = /* glsl */ `#version 300 es
in vec3 aPos;
in vec3 aNor;
// Colour, then the vertex flags (see Flag in meshes.ts).
in vec4 aCol;
in vec2 aUv;
in vec4 aI0;
in vec4 aI1;
uniform mat4 uViewProj;
uniform vec3 uPalette[3];
uniform vec2 uMapM;
// Tilt about the model's forward (+x) axis, positive towards +z (the model's right), pivoting at y = 0.
uniform float uRoll;
// Above zero, hides instances whose footprint the camera is within this margin of, so it never sits inside a tree.
uniform float uNearHide;
uniform vec3 uCamPos;
// Above zero, hides instances within this distance of uLodCentre: those are drawn in more detail.
uniform float uLodNear;
uniform vec2 uLodCentre;
// 1 for trees: the instance's third size is its crown base (a fraction of its height), not a depth.
uniform float uTrees;
// Added to foliage atlas U, to pick the season's version of a cell.
uniform float uAtlasShift;
// 1 while rendering impostors: no per-instance variation.
uniform float uBake;
// Above zero, instances shrink away towards this distance from the camera.
uniform float uFadeFar;
// Size multiplier, for thinned-out distant trees standing in for the ones not drawn.
uniform float uScale;
out vec3 vWp;
out vec3 vN;
out vec3 vCol;
out vec2 vShadeUv;
out vec2 vTex;
out float vY;
flat out int vFlags;
vec3 roll(vec3 v) {
  float c = cos(uRoll), s = sin(uRoll);
  return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z);
}
void main() {
  int f = int(aCol.a + 0.5);
  vec3 size = vec3(aI0.w, aI1.x, aI1.y);
  float crownBase = 0.0;
  if (uTrees > 0.5) {
    crownBase = aI1.y;
    size = vec3(aI0.w, aI1.x, aI0.w);
  }
  size *= uScale;
  vec3 mp = aPos;
  if ((f & 2) != 0) {
    mp.y = crownBase + mp.y * (1.0 - crownBase);
  }
  if (uFadeFar > 0.0) {
    size *= 1.0 - smoothstep(uFadeFar * 0.7, uFadeFar, distance(aI0.xz, uCamPos.xz));
  }
  float c = cos(aI1.z), s = sin(aI1.z);
  vec3 p = roll(mp * size);
  p = vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
  vec3 n = roll(aNor / size);
  vN = normalize(vec3(c * n.x - s * n.z, n.y, s * n.x + c * n.z));
  vWp = p + aI0.xyz;
  // Palette surfaces vary a little per instance in brightness and hue, so no two trees match.
  float hv = fract(sin(dot(aI0.xz, vec2(12.9898, 78.233))) * 43758.5453);
  float hh = fract(hv * 17.13);
  vec3 vary = uBake > 0.5 ? vec3(1.0) : (0.82 + 0.36 * hv) * vec3(1.0 + 0.12 * (hh - 0.5), 1.0, 1.0 - 0.12 * (hh - 0.5));
  if ((f & 8) != 0) {
    vCol = vary;
  } else {
    vCol = (f & 1) != 0 ? uPalette[int(aI1.w + 0.5)] * aCol.rgb * vary : aCol.rgb;
  }
  vTex = aUv;
  if ((f & 4) != 0) {
    vTex.x += uAtlasShift;
  }
  if ((f & 8) != 0) {
    // Impostor slots: two per species, for crowns starting high (dense stands) and low (open ground).
    float slot = aI1.w * 2.0 + (crownBase < 0.3 ? 1.0 : 0.0);
    vTex = vec2((slot + aUv.x) / 8.0, 1.0 - aUv.y);
  }
  vFlags = f;
  vShadeUv = aI0.xz / uMapM + 0.5;
  vY = aPos.y;
  gl_Position = uViewProj * vec4(vWp, 1.0);
  if ((uNearHide > 0.0 && distance(aI0.xz, uCamPos.xz) < uNearHide + aI0.w * 0.5)
      || (uLodNear > 0.0 && distance(aI0.xz, uLodCentre) < uLodNear * clamp(aI1.x / 15.0, 0.3, 1.0))) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  }
}`;

const INSTANCE_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
uniform sampler2D uShade;
uniform sampler2D uAtlas;
uniform sampler2D uImpostors;
uniform float uSnow;
uniform float uBake;
// 1 for trees: trunks darken only a little towards the foot.
uniform float uTreesF;
// Above zero, draws a pale see-through ghost with this opacity.
uniform float uGhost;
in vec3 vWp;
in vec3 vN;
in vec3 vCol;
in vec2 vShadeUv;
in vec2 vTex;
in float vY;
flat in int vFlags;
out vec4 frag;
void main() {
  bool atlas = (vFlags & 4) != 0;
  bool imp = (vFlags & 8) != 0;
  bool bark = (vFlags & 16) != 0;
  bool foliage = atlas || imp;
  vec4 tex = vec4(1.0);
  if (atlas || bark) {
    tex = texture(uAtlas, vTex);
  } else if (imp) {
    tex = texture(uImpostors, vTex);
  }
  if (foliage && tex.a < (uBake > 0.5 ? 0.5 : 0.15)) {
    discard;
  }
  vec3 n = normalize(vN);
  if (!foliage && !gl_FrontFacing) {
    n = -n;
  }
  if (imp) {
    // A rounded normal across the flat impostor, so the far crown is lit as a solid.
    vec3 facing = gl_FrontFacing ? n : -n;
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), facing));
    float u = fract(vTex.x * 8.0) * 2.0 - 1.0;
    n = normalize(right * u * 0.9 + vec3(0.0, 0.45, 0.0) + facing * 0.6);
  }
  vec3 snow = vec3(0.85, 0.88, 0.92);
  vec3 base;
  if (imp) {
    base = toLinear(tex.rgb) * vCol;
  } else {
    base = toLinear(vCol * tex.rgb);
  }
  if (atlas) {
    // A powdery dusting on the needles, patchy and strongest on upward-facing branches.
    float dust = (0.55 + 0.45 * vnoise(vTex * 120.0)) * smoothstep(0.2, 0.75, n.y);
    base = mix(base, snow * mix(0.7, 1.0, tex.r), uSnow * dust);
  } else if (!imp) {
    base = mix(base, snow, uSnow * smoothstep(0.2, 0.6, n.y));
  }
  if (uBake > 0.5) {
    frag = vec4(pow(base, vec3(1.0 / 2.2)), 1.0);
    return;
  }
  vec3 shade = texture(uShade, vShadeUv).rgb;
  vec2 sh = vec2(shade.b, shade.g);
  // Lower down a tree, more of the sky is hidden by its own and its neighbours' crowns.
  float ao = sh.y * mix(foliage ? 0.4 : (uTreesF > 0.5 ? 0.8 : 0.55), 1.0, clamp(vY, 0.0, 1.0));
  float ndl = max(dot(n, uSunDir), 0.0);
  float through = 0.0;
  if (foliage) {
    ndl = max((dot(n, uSunDir) + 0.4) / 1.4, 0.0) * 0.85;
    through = pow(max(dot(normalize(vWp - uCamPos), uSunDir), 0.0), 6.0) * 0.5;
  }
  vec3 amb = mix(uGroundCol, uSkyCol, n.y * 0.5 + 0.5) * ao;
  vec3 col = base * (uSunCol * (ndl + through) * sh.x + amb);
  if (uGhost > 0.0) {
    col = mix(col, vec3(0.55, 0.75, 1.1) * (0.4 + ndl * 0.6), 0.6);
  }
  frag = finish(applyFog(col, vWp));
  if (foliage) {
    // Sharpened for alpha to coverage: crisp cut-outs that still antialias.
    frag.a = clamp((tex.a - 0.5) / max(fwidth(tex.a), 0.0001) + 0.5, 0.0, 1.0);
  }
  if (uGhost > 0.0) {
    frag.a = uGhost;
  }
}`;

const SPRAY_VS = /* glsl */ `#version 300 es
in vec4 aP;
in float aAlpha;
uniform mat4 uViewProj;
uniform vec2 uMapM;
uniform sampler2D uShade;
uniform float uPxPerM, uMaxPoint;
out float vAlpha;
out float vSun;
out vec3 vWp;
void main() {
  vWp = aP.xyz;
  gl_Position = uViewProj * vec4(aP.xyz, 1.0);
  gl_PointSize = clamp(aP.w * uPxPerM / gl_Position.w, 1.0, uMaxPoint);
  // Particles too small to cover a pixel fade instead of shrinking.
  vAlpha = aAlpha * min(1.0, aP.w * uPxPerM / gl_Position.w);
  // Particles right at a first-person camera would fill the screen.
  vAlpha *= smoothstep(0.3, 1.0, gl_Position.w);
  vSun = texture(uShade, aP.xz / uMapM + 0.5).r;
}`;

const SPRAY_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
in float vAlpha;
in float vSun;
in vec3 vWp;
out vec4 frag;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = dot(d, d);
  if (r > 1.0) discard;
  vec3 col = toLinear(vec3(0.92, 0.94, 0.98)) * (uSunCol * vSun * 0.55 + uSkyCol * 0.9);
  frag = vec4(finish(applyFog(col, vWp)).rgb, vAlpha * (1.0 - r));
}`;

/** Floats per spray particle: mesh-space position (3), diameter in metres, opacity. */
export const SPRAY_FLOATS = 5;

const SKY_VS = /* glsl */ `#version 300 es
out vec2 vNdc;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  vNdc = p;
  gl_Position = vec4(p, 0.999, 1.0);
}`;

const SKY_FS = /* glsl */ `#version 300 es
precision highp float;
${COMMON}
uniform mat4 uInvViewProj;
in vec2 vNdc;
out vec4 frag;
void main() {
  vec4 p = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 d = normalize(p.xyz / p.w - uCamPos);
  vec3 c = sky(d);
  c += uSunCol * smoothstep(0.9995, 0.9998, dot(d, uSunDir)) * 8.0;
  frag = finish(c);
}`;

/** Trees nearer the camera than this get the detailed model. */
const TREE_DETAIL_M = 90;
/** Small trees switch to their impostor sooner; must match the instance vertex shader. */
const detailScale = (height: number) => Math.min(1, Math.max(0.3, height / 15));
/** How far the camera moves before the set of detailed trees is rebuilt. */
const TREE_DETAIL_STEP_M = 10;
/** Side of the square tiles distant trees are culled and thinned by. */
const TREE_TILE_M = 256;
/** Every tree is drawn this close; beyond, a share falling with distance, each made larger. */
const TREE_FULL_M = 700;
const TREE_MIN_SHARE = 0.08;

/** Trees of one tile: their range in the forest buffer and the box they fill, in mesh space. */
interface TreeTile {
  first: number;
  count: number;
  box: [number, number, number, number, number, number];
}

/**
 * Per species (the instance palette index): sRGB foliage colour in summer and winter, how much
 * snow its foliage holds, and which atlas cell its foliage shows in winter (as a U shift).
 */
const SPECIES = [
  { mesh: spruce, summer: [0.24, 0.34, 0.25], winter: [0.24, 0.32, 0.26], snow: 0.85, winterShift: 0 },
  { mesh: pine, summer: [0.33, 0.4, 0.25], winter: [0.3, 0.36, 0.26], snow: 0.7, winterShift: 0 },
  { mesh: birch, summer: [0.34, 0.45, 0.24], winter: [0.36, 0.32, 0.33], snow: 0.15, winterShift: 0.25 },
];

/** Ground cover kinds (the instance palette index): sRGB colour per season and snow held. */
const COVER = [
  { mesh: () => groundCover(Cell.shrub), summer: [0.33, 0.44, 0.22], winter: [0.38, 0.31, 0.25], snow: 0.5 },
  { mesh: () => groundCover(Cell.grass), summer: [0.56, 0.62, 0.32], winter: [0.62, 0.56, 0.42], snow: 0.3 },
  // Mossy grey in summer.
  { mesh: rock, summer: [0.42, 0.44, 0.38], winter: [0.46, 0.46, 0.45], snow: 0.9 },
];
/** Ground cover is scattered this far round the camera, on a grid of this spacing. */
const COVER_RADIUS_M = 55;
const COVER_CELL_M = 1.6;
/** Flags (see world.rs) on which nothing grows: roads, rail, paths, pistes, buildings. */
const COVER_BLOCKED = 1 | 2 | 4 | 8 | 32 | 64 | 128;
/** Chance of [shrub, grass, rock] in a cover cell, by terrain class (see world.rs). */
const COVER_ODDS: Record<number, [number, number, number]> = {
  0: [0.45, 0.15, 0.03],
  1: [0.08, 0.45, 0.01],
  2: [0.02, 0.3, 0],
  3: [0.25, 0.55, 0],
  5: [0.02, 0.12, 0],
  6: [0.05, 0.1, 0.18],
};

const hash01 = (i: number, j: number, k: number) => {
  let h = Math.imul(i, 0x8da6b343) ^ Math.imul(j, 0xd8163841) ^ Math.imul(k, 0xcb1ab31f);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 8) / 16777216;
};

/** Impostor texture: one 256 × 768 slot per species and crown type. */
const IMPOSTOR_SLOT = [256, 768] as const;
const IMPOSTOR_SLOTS = 8;
/** Crown bases the two impostor slots per species are rendered with. */
const IMPOSTOR_BASES = [0.5, 0.12];

/** Terrain chunk side, in cells. */
const TERRAIN_CHUNK = 64;
/** Coarser levels of a chunk sample every 2nd, 4th, … cell. */
const TERRAIN_LODS = 5;
/** Chunks nearer than this many cells are drawn in full; each doubling of the distance halves the detail. */
const TERRAIN_LOD_CELLS = 100;
/** How far chunk edges hang down, hiding gaps where neighbours of different detail meet. */
const TERRAIN_SKIRT_M = 20;

interface TerrainChunk {
  /** (x0, y0, z0, x1, y1, z1) in mesh space. */
  box: number[];
  /** Per level of detail: first index and index count. */
  lods: [number, number][];
}

/**
 * Splits the terrain grid (`w` × `h` vertices of 6 floats, first in `mesh`) into chunks with
 * several levels of detail, each skirted. The rest of `indices` after the grid is the map's
 * edge walls, kept as they are.
 */
function terrainChunks(mesh: Float32Array, indices: Uint32Array, w: number, h: number, skirt: number) {
  const V = 6;
  const gridIndices = (w - 1) * (h - 1) * 6;
  const meshVerts = mesh.length / V;
  const samples = (lo: number, hi: number, step: number) => {
    const out: number[] = [];
    for (let v = lo; v < hi; v += step) out.push(v);
    out.push(hi);
    return out;
  };
  const spans: [number, number, number, number][] = [];
  for (let y = 0; y < h - 1; y += TERRAIN_CHUNK) {
    for (let x = 0; x < w - 1; x += TERRAIN_CHUNK) spans.push([x, y, Math.min(x + TERRAIN_CHUNK, w - 1), Math.min(y + TERRAIN_CHUNK, h - 1)]);
  }
  // Skirt vertices: a lowered copy of every vertex on a chunk edge.
  const skirtOf = new Int32Array(w * h).fill(-1);
  let extra = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x % TERRAIN_CHUNK === 0 || y % TERRAIN_CHUNK === 0 || x === w - 1 || y === h - 1) skirtOf[y * w + x] = meshVerts + extra++;
    }
  }
  const vertices = new Float32Array(mesh.length + extra * V);
  vertices.set(mesh);
  for (let i = 0; i < w * h; i++) {
    const j = skirtOf[i];
    if (j < 0) continue;
    vertices.set(mesh.subarray(i * V, i * V + V), j * V);
    vertices[j * V + 1] -= skirt;
  }
  // Count first, then fill one index buffer.
  const plan = spans.map(([x0, y0, x1, y1]) => Array.from({ length: TERRAIN_LODS }, (_, l) => {
    const xs = samples(x0, x1, 1 << l), ys = samples(y0, y1, 1 << l);
    return { xs, ys, count: (xs.length - 1) * (ys.length - 1) * 6 + 2 * ((xs.length - 1) + (ys.length - 1)) * 6 };
  }));
  const wallCount = indices.length - gridIndices;
  const total = plan.reduce((a, p) => a + p.reduce((b, l) => b + l.count, 0), 0) + wallCount;
  const index = new Uint32Array(total);
  let o = 0;
  const chunks: TerrainChunk[] = spans.map(([x0, y0, x1, y1], c) => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = (y * w + x) * V;
        for (let k = 0; k < 3; k++) {
          box[k] = Math.min(box[k], mesh[i + k]);
          box[k + 3] = Math.max(box[k + 3], mesh[i + k]);
        }
      }
    }
    box[1] -= skirt;
    const lods = plan[c].map(({ xs, ys, count }): [number, number] => {
      const first = o;
      for (let j = 0; j + 1 < ys.length; j++) {
        for (let i = 0; i + 1 < xs.length; i++) {
          const a = ys[j] * w + xs[i], b = ys[j] * w + xs[i + 1], cc = ys[j + 1] * w + xs[i], d = ys[j + 1] * w + xs[i + 1];
          index.set([a, cc, b, b, cc, d], o);
          o += 6;
        }
      }
      const edge = (pts: number[]) => {
        for (let k = 0; k + 1 < pts.length; k++) {
          const [a, b] = [pts[k], pts[k + 1]];
          index.set([a, skirtOf[a], b, b, skirtOf[a], skirtOf[b]], o);
          o += 6;
        }
      };
      edge(xs.map((x) => ys[0] * w + x));
      edge(xs.map((x) => ys[ys.length - 1] * w + x));
      edge(ys.map((y) => y * w + xs[0]));
      edge(ys.map((y) => y * w + xs[xs.length - 1]));
      return [first, count];
    });
    return { box, lods };
  });
  const walls: [number, number] = [o, wallCount];
  index.set(indices.subarray(gridIndices), o);
  return { vertices, index, chunks, walls };
}

/** Whether any of a box (x0, y0, z0, x1, y1, z1) may be on screen: no clip plane has all eight corners outside it. */
function inView(m: Float32Array, b: readonly number[]) {
  let out = 0b111111;
  for (let k = 0; k < 8; k++) {
    const [x, y, z] = [b[k & 1 ? 3 : 0], b[k & 2 ? 4 : 1], b[k & 4 ? 5 : 2]];
    const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
    const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    out &= (cx < -cw ? 1 : 0) | (cx > cw ? 2 : 0) | (cy < -cw ? 4 : 0) | (cy > cw ? 8 : 0) | (cz < -cw ? 16 : 0) | (cz > cw ? 32 : 0);
    if (!out) return true;
  }
  return false;
}

/** One camera to draw: the whole canvas normally, or one eye of a headset. */
export interface EyeView {
  viewProj: Mat4;
  eye: Vec3;
  viewport: [number, number, number, number];
  /** Pixels per metre at a distance of one metre, for sizing point sprites. */
  pxPerM: number;
}

interface Instanced {
  vao: WebGLVertexArrayObject;
  /** Per-instance data. */
  buffer: WebGLBuffer;
  /** The mesh's vertices. */
  meshBuffer: WebGLBuffer;
  vertices: number;
  count: number;
}

/**
 * Realistic view in WebGL2. WASM generates every buffer (terrain mesh, ground texture, sun and
 * sky visibility, tree and house placements); this file uploads them and draws.
 */
export class RealView {
  readonly gl: WebGL2RenderingContext;
  private terrainProg: WebGLProgram;
  private roadProg: WebGLProgram;
  private roads: { vao: WebGLVertexArrayObject | null; buffers: WebGLBuffer[]; count: number } = { vao: null, buffers: [], count: 0 };
  private furniture: { vao: WebGLVertexArrayObject | null; buffers: WebGLBuffer[]; count: number } = { vao: null, buffers: [], count: 0 };
  private route: { vao: WebGLVertexArrayObject | null; buffers: WebGLBuffer[]; count: number } = { vao: null, buffers: [], count: 0 };
  private instProg: WebGLProgram;
  private skyProg: WebGLProgram;
  private sprayProg: WebGLProgram;
  private spray: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; count: number };
  private maxPoint: number;
  private skierRoll = 0;
  private ghost: Instanced;
  private nearMesh: Instanced;
  private ghostRoll = 0;
  private terrainVao!: WebGLVertexArrayObject;
  private terrainBuffers: WebGLBuffer[] = [];
  private terrainChunks: TerrainChunk[] = [];
  /** The skirts down the map's edges, in the index buffer. */
  private terrainWalls: [number, number] = [0, 0];
  private albedoTex: WebGLTexture;
  private shadeTex: WebGLTexture;
  /** Every tree as an impostor, ordered by tile and shuffled within each, so drawing the start of a tile's range thins it evenly. */
  private forest: Instanced;
  private treeData = new Float32Array(0);
  private treeTiles: TreeTile[] = [];
  private treeTileCols = 0;
  /** Per species: the detailed model, for trees near the camera. */
  private nearTrees: Instanced[];
  private detailCentre: [number, number] | null = null;
  private cover: Instanced[];
  private atlasTex: WebGLTexture;
  private impostorTex: WebGLTexture;
  /** The season the impostors were last rendered for. */
  private impostorSeason: boolean | null = null;
  private houses: Instanced;
  private opts: RealOptions = { exag: 1.5, treeDensity: 1.5, winter: false, fog: 1 };
  private sun: Vec3 = [0, 1, 0];
  private mapM: [number, number];
  private u: Record<"sky" | "terrain" | "road" | "inst" | "spray", (name: string) => WebGLUniformLocation | null>;

  private target: [number, number] = [0, 0];
  private yaw = 0.7;
  private pitch = 0.42;
  private dist = 5000;
  private keys = new Set<string>();
  private walking = false;
  /** When set, the game drives the camera and orbit/walk input is ignored. */
  cameraOverride: { eye: Vec3; target: Vec3; fov: number; up?: Vec3 } | null = null;
  /** While in VR: the headset's framebuffer and its eyes, drawn in place of the camera. */
  xr: { framebuffer: WebGLFramebuffer | null; views: EyeView[] } | null = null;
  private skierInst: Instanced;
  private walker = { x: 0, z: 0, yaw: 0, pitch: 0, stride: 0, speed: 0 };
  onWalkChange: (walking: boolean) => void = () => {};
  private lastFrame = performance.now();

  constructor(readonly canvas: HTMLCanvasElement, readonly world: World, readonly controls = true) {
    const gl = canvas.getContext("webgl2", { antialias: true });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    const { map } = world;
    this.mapM = [map.width * map.cellM, map.height * map.cellM];
    this.terrainProg = program(gl, TERRAIN_VS, TERRAIN_FS);
    this.roadProg = program(gl, ROAD_VS, ROAD_FS);
    this.instProg = program(gl, INSTANCE_VS, INSTANCE_FS);
    this.skyProg = program(gl, SKY_VS, SKY_FS);
    this.sprayProg = program(gl, SPRAY_VS, SPRAY_FS);
    this.u = {
      sky: uniforms(gl, this.skyProg),
      terrain: uniforms(gl, this.terrainProg),
      road: uniforms(gl, this.roadProg),
      inst: uniforms(gl, this.instProg),
      spray: uniforms(gl, this.sprayProg),
    };
    gl.useProgram(this.instProg);
    gl.uniform1f(this.u.inst("uScale"), 1);
    this.albedoTex = gl.createTexture()!;
    this.shadeTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.shadeTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, map.width, map.height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.cover = COVER.map((c) => this.instanced(c.mesh()));
    this.forest = this.instanced(impostor());
    this.nearTrees = SPECIES.map((sp) => this.instanced(sp.mesh()));
    this.atlasTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, foliageAtlas());
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.impostorTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.impostorTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, IMPOSTOR_SLOT[0] * IMPOSTOR_SLOTS, IMPOSTOR_SLOT[1], 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.houses = this.instanced(house());
    this.skierInst = this.instanced(new Float32Array(0));
    this.ghost = this.instanced(new Float32Array(0));
    this.nearMesh = this.instanced(new Float32Array(0));
    this.spray = this.sprayBuffer();
    this.maxPoint = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1];
    this.dist = Math.max(this.mapM[0], this.mapM[1]) * 0.55;
    if (controls) this.bindInput();
  }

  /**
   * One skier instance (see `INSTANCE_FLOATS`), or null to hide it. `roll` tilts the body
   * about its direction of travel, in radians, positive to the skier's right. `mesh` replaces the
   * skier's model (see `SkierModel`); there is none until one is given.
   */
  setSkier(instance: Float32Array | null, roll = 0, mesh?: Float32Array) {
    this.placeOne(this.skierInst, instance, mesh);
    this.skierRoll = roll;
  }

  /**
   * A model rebuilt each frame, such as the skis and poles seen first person: a mesh in mesh space (see
   * `meshPoint`) relative to `origin`, where its sun and shade are taken.
   * Null hides it.
   */
  setNearMesh(mesh: Float32Array | null, origin: Vec3 = [0, 0, 0]) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nearMesh.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...origin, 1, 1, 1, 0, 0]), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nearMesh.meshBuffer);
    if (mesh) gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.DYNAMIC_DRAW);
    this.nearMesh.vertices = mesh ? mesh.length / MESH_FLOATS : 0;
    this.nearMesh.count = mesh ? 1 : 0;
  }

  /** A see-through rival skier, like `setSkier`. */
  setGhost(instance: Float32Array | null, roll = 0, mesh?: Float32Array) {
    this.placeOne(this.ghost, instance, mesh);
    this.ghostRoll = roll;
  }

  private placeOne(inst: Instanced, instance: Float32Array | null, mesh?: Float32Array) {
    const gl = this.gl;
    if (mesh) {
      gl.bindBuffer(gl.ARRAY_BUFFER, inst.meshBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.DYNAMIC_DRAW);
      inst.vertices = mesh.length / MESH_FLOATS;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, inst.buffer);
    if (instance) gl.bufferData(gl.ARRAY_BUFFER, instance, gl.DYNAMIC_DRAW);
    inst.count = instance && inst.vertices ? 1 : 0;
  }

  /** Snow spray particles: `count` records of `SPRAY_FLOATS` in mesh space. */
  setSpray(data: Float32Array, count: number) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spray.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * SPRAY_FLOATS), gl.STREAM_DRAW);
    this.spray.count = count;
  }

  private sprayBuffer() {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const loc = (n: string) => gl.getAttribLocation(this.sprayProg, n);
    gl.enableVertexAttribArray(loc("aP"));
    gl.vertexAttribPointer(loc("aP"), 4, gl.FLOAT, false, SPRAY_FLOATS * 4, 0);
    gl.enableVertexAttribArray(loc("aAlpha"));
    gl.vertexAttribPointer(loc("aAlpha"), 1, gl.FLOAT, false, SPRAY_FLOATS * 4, 16);
    gl.bindVertexArray(null);
    return { vao, buffer, count: 0 };
  }

  /** Mesh-space position of a point in physics metres (from the centre of cell 0, 0). */
  meshPoint(x: number, y: number, z: number): Vec3 {
    const { map, minElevation } = this.world;
    return [x - ((map.width - 1) / 2) * map.cellM, (z - minElevation) * this.opts.exag, y - ((map.height - 1) / 2) * map.cellM];
  }

  setOptions(o: RealOptions, rebuild: { mesh?: boolean; albedo?: boolean; objects?: boolean }) {
    this.opts = o;
    if (rebuild.mesh) this.uploadTerrain();
    if (rebuild.albedo) this.uploadAlbedo();
    if (rebuild.objects) this.uploadObjects();
  }

  /** Call after `world.setSun`; `dir` points towards the sun as (east, up, south). */
  updateSun(dir: Vec3) {
    this.sun = dir;
    const gl = this.gl;
    const { width, height } = this.world.map;
    gl.bindTexture(gl.TEXTURE_2D, this.shadeTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, this.world.shade());
  }

  private uploadTerrain() {
    const gl = this.gl;
    const { map } = this.world;
    const { vertices: mesh, indices } = this.world.buildMesh(this.opts.exag);
    const { vertices, index, chunks, walls } = terrainChunks(mesh, indices, map.width, map.height, TERRAIN_SKIRT_M * this.opts.exag);
    for (const b of this.terrainBuffers) gl.deleteBuffer(b);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    this.terrainBuffers = [vb, ib];
    const loc = (n: string) => gl.getAttribLocation(this.terrainProg, n);
    gl.enableVertexAttribArray(loc("aPos"));
    gl.vertexAttribPointer(loc("aPos"), 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(loc("aNor"));
    gl.vertexAttribPointer(loc("aNor"), 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
    if (this.terrainVao) gl.deleteVertexArray(this.terrainVao);
    this.terrainVao = vao;
    this.terrainChunks = chunks;
    this.terrainWalls = walls;
  }

  private uploadAlbedo() {
    const gl = this.gl;
    const { map } = this.world;
    // About a metre per texel for fine maps, capped to keep the texture within 4096².
    const scale = Math.max(1, Math.min(6, Math.floor(4096 / Math.max(map.width, map.height)), Math.ceil(map.cellM)));
    const { width, height, data } = this.world.buildAlbedo(scale, this.opts.winter);
    gl.deleteTexture(this.albedoTex);
    this.albedoTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.albedoTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  private uploadObjects() {
    const fill = (inst: Instanced, data: Float32Array) => {
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, inst.buffer);
      this.gl.bufferData(this.gl.ARRAY_BUFFER, data, this.gl.STATIC_DRAW);
      inst.count = data.length / INSTANCE_FLOATS;
    };
    this.tileTrees(this.world.buildTrees(this.opts.treeDensity, this.opts.exag));
    fill(this.forest, this.treeData);
    this.detailCentre = null;
    fill(this.houses, this.world.buildHouses(this.opts.exag));
    this.uploadRoads();
  }

  /** Sorts trees into `treeData` by tile, shuffled within each tile, and records the tiles. */
  private tileTrees(trees: Float32Array) {
    const F = INSTANCE_FLOATS;
    const n = trees.length / F;
    const [hw, hh] = [this.mapM[0] / 2, this.mapM[1] / 2];
    const cols = Math.ceil(this.mapM[0] / TREE_TILE_M);
    const rows = Math.ceil(this.mapM[1] / TREE_TILE_M);
    const tileOf = new Int32Array(n);
    const counts = new Int32Array(cols * rows);
    for (let i = 0; i < n; i++) {
      const c = Math.min(cols - 1, Math.max(0, Math.floor((trees[i * F] + hw) / TREE_TILE_M)));
      const r = Math.min(rows - 1, Math.max(0, Math.floor((trees[i * F + 2] + hh) / TREE_TILE_M)));
      tileOf[i] = r * cols + c;
      counts[tileOf[i]]++;
    }
    const starts = new Int32Array(cols * rows + 1);
    for (let t = 0; t < cols * rows; t++) starts[t + 1] = starts[t] + counts[t];
    const order = new Int32Array(n);
    const next = starts.slice(0, cols * rows);
    for (let i = 0; i < n; i++) order[next[tileOf[i]]++] = i;
    const data = new Float32Array(trees.length);
    const tiles: TreeTile[] = [];
    for (let t = 0; t < cols * rows; t++) {
      const [first, end] = [starts[t], starts[t + 1]];
      // The same shuffle every time, so the trees kept in the distance don't change between loads.
      for (let k = end - 1; k > first; k--) {
        const j = first + Math.floor(hash01(t, k, 7) * (k - first + 1));
        [order[k], order[j]] = [order[j], order[k]];
      }
      const box: TreeTile["box"] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let k = first; k < end; k++) {
        const src = trees.subarray(order[k] * F, (order[k] + 1) * F);
        data.set(src, k * F);
        box[0] = Math.min(box[0], src[0] - src[3]);
        box[1] = Math.min(box[1], src[1]);
        box[2] = Math.min(box[2], src[2] - src[3]);
        box[3] = Math.max(box[3], src[0] + src[3]);
        box[4] = Math.max(box[4], src[1] + src[4] / TREE_MIN_SHARE ** 0.5);
        box[5] = Math.max(box[5], src[2] + src[3]);
      }
      tiles.push({ first, count: end - first, box });
    }
    this.treeData = data;
    this.treeTiles = tiles;
    this.treeTileCols = cols;
  }

  /** Road surfaces, barriers and street lights as geometry, on maps fine enough to hold them (see core/src/roads.rs). */
  private uploadRoads() {
    const gl = this.gl;
    const { map } = this.world;
    for (const part of [this.roads, this.furniture]) {
      for (const b of part.buffers) gl.deleteBuffer(b);
      if (part.vao) gl.deleteVertexArray(part.vao);
    }
    this.roads = { vao: null, buffers: [], count: 0 };
    this.furniture = { vao: null, buffers: [], count: 0 };
    if (map.cellM > 5 || !map.features?.length) return;
    const surface = (x: number, y: number) => this.world.surfaceHeight(x / map.cellM, y / map.cellM);
    const toMesh = (x: number, y: number, z: number) => this.meshPoint(x, y, z);
    const mapM: [number, number] = [(map.width - 1) * map.cellM, (map.height - 1) * map.cellM];
    this.roads = this.roadBuffers(roadMesh(map.features, map.street, map.cellM, mapM, this.opts.winter, surface, toMesh));
    if (map.street) this.furniture = this.roadBuffers(streetFurniture(map.street, map.cellM, surface, toMesh));
  }

  /** Dashed lines on the ground, or none. */
  setRoute(lines: RouteLine[] | null) {
    const gl = this.gl;
    for (const b of this.route.buffers) gl.deleteBuffer(b);
    if (this.route.vao) gl.deleteVertexArray(this.route.vao);
    this.route = { vao: null, buffers: [], count: 0 };
    if (!lines?.length) return;
    const { map } = this.world;
    const surface = (x: number, y: number) => this.world.surfaceHeight(x / map.cellM, y / map.cellM);
    this.route = this.roadBuffers(routeMesh(lines, surface, (x, y, z) => this.meshPoint(x, y, z)));
  }

  private roadBuffers({ vertices, indices }: { vertices: Float32Array; indices: Uint32Array }) {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    const stride = ROAD_FLOATS * 4;
    for (const [name, offset] of [["aPos", 0], ["aNor", 12], ["aCol", 24]] as const) {
      const loc = gl.getAttribLocation(this.roadProg, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, stride, offset);
    }
    gl.bindVertexArray(null);
    return { vao, buffers: [vb, ib], count: indices.length };
  }

  /** Camera as `x,z,yaw,pitch,dist`, for sharing a view in the URL. */
  get camera() {
    const v = this.walking
      ? [this.walker.x, this.walker.z, this.walker.yaw, this.walker.pitch, 0]
      : [...this.target, this.yaw, this.pitch, this.dist];
    return v.map((n) => +n.toFixed(2)).join(",");
  }

  set camera(s: string) {
    const v = s.split(",").map(Number);
    if (v.length !== 5 || v.some(Number.isNaN)) return;
    if (v[4] === 0) {
      this.setWalking(true);
      Object.assign(this.walker, { x: v[0], z: v[1], yaw: v[2], pitch: v[3] });
    } else {
      [this.target[0], this.target[1], this.yaw, this.pitch, this.dist] = v;
    }
  }

  get treeCount() {
    return this.forest.count;
  }

  /** Re-selects the trees near (x, z) for the detailed model. */
  private updateDetail(x: number, z: number) {
    const gl = this.gl;
    const F = INSTANCE_FLOATS;
    const data = this.treeData;
    const picked: number[][] = this.nearTrees.map(() => []);
    const cols = this.treeTileCols;
    const [hw, hh] = [this.mapM[0] / 2, this.mapM[1] / 2];
    const [c0, c1] = [Math.floor((x - TREE_DETAIL_M + hw) / TREE_TILE_M), Math.floor((x + TREE_DETAIL_M + hw) / TREE_TILE_M)];
    const [r0, r1] = [Math.floor((z - TREE_DETAIL_M + hh) / TREE_TILE_M), Math.floor((z + TREE_DETAIL_M + hh) / TREE_TILE_M)];
    for (let r = Math.max(0, r0); r <= r1; r++) {
      for (let c = Math.max(0, c0); c <= Math.min(cols - 1, c1); c++) {
        const tile = this.treeTiles[r * cols + c];
        if (!tile) continue;
        for (let k = tile.first; k < tile.first + tile.count; k++) {
          const o = k * F;
          if (Math.hypot(data[o] - x, data[o + 2] - z) < TREE_DETAIL_M * detailScale(data[o + 4])) picked[data[o + 7]].push(o);
        }
      }
    }
    this.nearTrees.forEach((inst, kind) => {
      const near = new Float32Array(picked[kind].length * F);
      picked[kind].forEach((o, i) => near.set(data.subarray(o, o + F), i * F));
      gl.bindBuffer(gl.ARRAY_BUFFER, inst.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, near, gl.DYNAMIC_DRAW);
      inst.count = picked[kind].length;
    });
    this.detailCentre = [x, z];
    this.updateCover(x, z);
  }

  /** Scatters shrubs, grass and rocks round (x, z) by land cover, the same every time. */
  private updateCover(x: number, z: number) {
    const { map } = this.world;
    const winter = this.opts.winter;
    const out: number[][] = COVER.map(() => []);
    const [c, R] = [COVER_CELL_M, COVER_RADIUS_M];
    for (let i = Math.floor((x - R) / c); i <= Math.ceil((x + R) / c); i++) {
      for (let j = Math.floor((z - R) / c); j <= Math.ceil((z + R) / c); j++) {
        const [px, pz] = [(i + hash01(i, j, 1)) * c, (j + hash01(i, j, 2)) * c];
        if (Math.hypot(px - x, pz - z) > R) continue;
        const [gx, gy] = this.toGrid(px, pz).map(Math.round);
        if (gx < 0 || gy < 0 || gx >= map.width || gy >= map.height) continue;
        const g = gy * map.width + gx;
        const odds = COVER_ODDS[map.terrain[g]];
        if (!odds || map.flags[g] & COVER_BLOCKED) continue;
        // Snow buries most of the low growth; only the taller tips show.
        const keep = winter ? [0.35, 0.2, 1] : [1, 1, 1];
        let roll = hash01(i, j, 3);
        const kind = odds.findIndex((p, k) => (roll -= p * keep[k]) < 0);
        if (kind < 0) continue;
        const r = hash01(i, j, 4);
        const [wd, ht] = kind === 0
          ? [0.5 + 0.5 * r, (0.3 + 0.4 * r) * (winter ? 0.7 : 1)]
          : kind === 1
            ? [0.4 + 0.4 * r, 0.3 + 0.35 * r]
            : [0.3 + 0.9 * r * r, (0.3 + 0.9 * r * r) * 0.8];
        out[kind].push(px, this.surfaceY(px, pz), pz, wd, ht, 0, hash01(i, j, 5) * Math.PI * 2, kind);
      }
    }
    const gl = this.gl;
    this.cover.forEach((inst, k) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, inst.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out[k]), gl.DYNAMIC_DRAW);
      inst.count = out[k].length / INSTANCE_FLOATS;
    });
  }

  /**
   * The impostor trees, tile by tile: tiles out of view are skipped, and distant ones draw only
   * the first part of their shuffled range, each tree enlarged to cover for the rest.
   */
  private drawFarTrees(ui: (name: string) => WebGLUniformLocation | null, viewProj: Float32Array, eye: Vec3) {
    const gl = this.gl;
    const inst = this.forest;
    gl.bindVertexArray(inst.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, inst.buffer);
    const locs = (["aI0", "aI1"] as const).map((n) => gl.getAttribLocation(this.instProg, n));
    const stride = INSTANCE_FLOATS * 4;
    for (const tile of this.treeTiles) {
      if (!tile.count || !inView(viewProj, tile.box)) continue;
      const [x0, , z0, x1, , z1] = tile.box;
      const d = Math.hypot(Math.max(x0 - eye[0], 0, eye[0] - x1), Math.max(z0 - eye[2], 0, eye[2] - z1));
      const share = Math.max(TREE_MIN_SHARE, Math.min(1, TREE_FULL_M / d));
      const count = Math.ceil(tile.count * share);
      gl.uniform1f(ui("uScale"), 1 / Math.sqrt(share));
      locs.forEach((loc, i) => gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, stride, tile.first * stride + i * 16));
      gl.drawArraysInstanced(gl.TRIANGLES, 0, inst.vertices, count);
    }
    gl.uniform1f(ui("uScale"), 1);
  }

  private instanced(mesh: Float32Array): Instanced {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const meshBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, meshBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    const loc = (n: string) => gl.getAttribLocation(this.instProg, n);
    const stride = MESH_FLOATS * 4;
    gl.enableVertexAttribArray(loc("aPos"));
    gl.vertexAttribPointer(loc("aPos"), 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(loc("aNor"));
    gl.vertexAttribPointer(loc("aNor"), 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(loc("aCol"));
    gl.vertexAttribPointer(loc("aCol"), 4, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(loc("aUv"));
    gl.vertexAttribPointer(loc("aUv"), 2, gl.FLOAT, false, stride, 40);
    const buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [name, offset] of [["aI0", 0], ["aI1", 16]] as const) {
      gl.enableVertexAttribArray(loc(name));
      gl.vertexAttribPointer(loc(name), 4, gl.FLOAT, false, INSTANCE_FLOATS * 4, offset);
      gl.vertexAttribDivisor(loc(name), 1);
    }
    gl.bindVertexArray(null);
    return { vao, buffer, meshBuffer, vertices: mesh.length / MESH_FLOATS, count: 0 };
  }

  /**
   * Renders each species' detailed model, side on, into its impostor slots: the far trees are
   * these pictures on crossed quads. Snow and the season's atlas cells are baked in.
   */
  private bakeImpostors(ui: (name: string) => WebGLUniformLocation | null) {
    const gl = this.gl;
    const winter = this.opts.winter;
    const [sw, sh] = IMPOSTOR_SLOT;
    const fb = gl.createFramebuffer();
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, sw * IMPOSTOR_SLOTS, sh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.impostorTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    // Model x in ±IMPOSTOR_HALF and y in 0..1 fill the slot; looking along -z.
    const k = 1 / IMPOSTOR_HALF;
    gl.uniformMatrix4fv(ui("uViewProj"), false, new Float32Array([k, 0, 0, 0, 0, 2, 0, 0, 0, 0, -k * 0.5, 0, 0, -1, 0, 1]));
    gl.uniform1f(ui("uBake"), 1);
    gl.uniform1f(ui("uTrees"), 1);
    gl.uniform1f(ui("uTreesF"), 1);
    gl.uniform1f(ui("uRoll"), 0);
    gl.uniform1f(ui("uGhost"), 0);
    gl.uniform1f(ui("uLodNear"), 0);
    gl.uniform1f(ui("uNearHide"), 0);
    gl.enable(gl.SCISSOR_TEST);
    const bake = new Float32Array(INSTANCE_FLOATS);
    SPECIES.forEach((sp, kind) => {
      const col = winter ? sp.winter : sp.summer;
      // Snow reads stronger in a small distant picture than on near branches; bake less of it.
      gl.uniform1f(ui("uSnow"), winter ? sp.snow * 0.6 : 0);
      gl.uniform1f(ui("uAtlasShift"), winter ? sp.winterShift : 0);
      IMPOSTOR_BASES.forEach((crownBase, variant) => {
        const x = (kind * 2 + variant) * sw;
        gl.viewport(x, 0, sw, sh);
        gl.scissor(x, 0, sw, sh);
        // Transparent texels carry a foliage colour so filtering doesn't darken the edges.
        gl.clearColor(col[0] * 0.3, col[1] * 0.3, col[2] * 0.3, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        bake.set([0, 0, 0, 1, 1, crownBase, 0, kind]);
        const near = this.nearTrees[kind];
        gl.bindBuffer(gl.ARRAY_BUFFER, near.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, bake, gl.DYNAMIC_DRAW);
        gl.bindVertexArray(near.vao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, near.vertices, 1);
      });
    });
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteRenderbuffer(depth);
    gl.bindTexture(gl.TEXTURE_2D, this.impostorTex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform1f(ui("uBake"), 0);
    // The bake overwrote the near-tree buffers.
    this.detailCentre = null;
    this.impostorSeason = winter;
  }

  private toGrid(x: number, z: number): [number, number] {
    const { map } = this.world;
    return [x / map.cellM + (map.width - 1) / 2, z / map.cellM + (map.height - 1) / 2];
  }

  /** Ground height in mesh space under a mesh-space (x, z). */
  private groundY(x: number, z: number) {
    const [gx, gy] = this.toGrid(x, z);
    return (this.world.heightAt(gx, gy) - this.world.minElevation) * this.opts.exag;
  }

  /** Exact height of the drawn terrain surface, for standing on it. */
  private surfaceY(x: number, z: number) {
    const [gx, gy] = this.toGrid(x, z);
    return (this.world.surfaceHeight(gx, gy) - this.world.minElevation) * this.opts.exag;
  }

  /** Open water can't be walked on in summer; in winter the lakes are frozen. */
  private walkable(x: number, z: number) {
    const [hw, hh] = [this.mapM[0] / 2 - 1, this.mapM[1] / 2 - 1];
    if (Math.abs(x) > hw || Math.abs(z) > hh) return false;
    if (this.opts.winter) return true;
    const { map } = this.world;
    const [gx, gy] = this.toGrid(x, z);
    return map.terrain[Math.round(gy) * map.width + Math.round(gx)] !== 4;
  }

  get isWalking() {
    return this.walking;
  }

  /** Ground mode: stand where the orbit camera looks, facing the same way, or go back up. */
  setWalking(on: boolean) {
    if (on === this.walking) return;
    this.walking = on;
    if (on) {
      Object.assign(this.walker, { x: this.target[0], z: this.target[1], yaw: this.yaw, pitch: 0, speed: 0 });
    } else {
      this.target = [this.walker.x, this.walker.z];
      this.yaw = this.walker.yaw;
      this.pitch = 0.35;
      this.dist = 400;
    }
    this.onWalkChange(on);
  }

  /** Starts walking at a map cell position, facing `yaw`. */
  walkAt(gx: number, gy: number, yaw: number) {
    const { map } = this.world;
    this.target = [(gx - (map.width - 1) / 2) * map.cellM, (gy - (map.height - 1) / 2) * map.cellM];
    this.yaw = yaw;
    this.setWalking(true);
  }

  /** Where the walker stands, for the status panel. */
  get walkerInfo() {
    const { map } = this.world;
    const [gx, gy] = this.toGrid(this.walker.x, this.walker.z);
    return {
      elevation: this.world.surfaceHeight(gx, gy),
      cell: Math.round(gy) * map.width + Math.round(gx),
      speed: this.walker.speed,
    };
  }

  private walk(dt: number) {
    const k = this.keys;
    const wk = this.walker;
    const turn = (k.has("arrowleft") ? 1 : 0) - (k.has("arrowright") ? 1 : 0);
    wk.yaw += turn * 1.8 * dt;
    if (k.has("q")) wk.yaw += 1.8 * dt;
    if (k.has("e")) wk.yaw -= 1.8 * dt;
    const fwd = (k.has("arrowup") || k.has("w") ? 1 : 0) - (k.has("arrowdown") || k.has("s") ? 1 : 0);
    const side = (k.has("d") ? 1 : 0) - (k.has("a") ? 1 : 0);
    const target = (fwd || side) ? (k.has("shift") ? 22 : 6) : 0;
    wk.speed += (target - wk.speed) * Math.min(1, dt * 6);
    if (wk.speed < 0.01) return;
    const len = Math.hypot(fwd, side) || 1;
    const [sy, cy] = [Math.sin(wk.yaw), Math.cos(wk.yaw)];
    const step = wk.speed * dt / len;
    const dx = (-sy * fwd + cy * side) * step;
    const dz = (-cy * fwd - sy * side) * step;
    // Slide along obstacles by trying each axis separately.
    if (this.walkable(wk.x + dx, wk.z)) wk.x += dx;
    if (this.walkable(wk.x, wk.z + dz)) wk.z += dz;
    wk.stride += wk.speed * dt;
  }

  private bindInput() {
    const c = this.canvas;
    let mode: "orbit" | "pan" | null = null;
    let lx = 0, ly = 0;
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    c.addEventListener("pointerdown", (e) => {
      mode = e.button === 2 || e.shiftKey ? "pan" : "orbit";
      lx = e.clientX;
      ly = e.clientY;
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener("pointerup", () => (mode = null));
    c.addEventListener("pointermove", (e) => {
      if (!mode) return;
      const dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX;
      ly = e.clientY;
      if (this.walking) {
        this.walker.yaw -= dx * 0.004;
        this.walker.pitch = Math.min(1.4, Math.max(-1.4, this.walker.pitch - dy * 0.004));
      } else if (mode === "orbit") {
        this.yaw -= dx * 0.005;
        this.pitch = Math.min(1.5, Math.max(0.03, this.pitch + dy * 0.005));
      } else {
        this.pan(-dx * this.dist * 0.0012, -dy * this.dist * 0.0012);
      }
    });
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (this.walking) return;
      this.dist = Math.min(30000, Math.max(30, this.dist * Math.exp(e.deltaY * 0.0012)));
    }, { passive: false });
    addEventListener("keydown", (e) => {
      if (this.canvas.hidden || e.target instanceof HTMLInputElement) return;
      if (e.key.startsWith("Arrow")) e.preventDefault();
      if (e.key.toLowerCase() === "f") this.setWalking(!this.walking);
      this.keys.add(e.key.toLowerCase());
    });
    addEventListener("blur", () => this.keys.clear());
    addEventListener("keyup", (e) => this.keys.delete(e.key.toLowerCase()));
  }

  /** Moves the target right/forward relative to the view direction. */
  private pan(right: number, forward: number) {
    const [sx, cx] = [Math.sin(this.yaw), Math.cos(this.yaw)];
    this.target[0] += cx * right - sx * forward;
    this.target[1] += -sx * right - cx * forward;
    const [hw, hh] = [this.mapM[0] / 2, this.mapM[1] / 2];
    this.target[0] = Math.min(hw, Math.max(-hw, this.target[0]));
    this.target[1] = Math.min(hh, Math.max(-hh, this.target[1]));
  }

  private lighting() {
    const s = this.sun;
    const day = Math.min(1, Math.max(0, (s[1] + 0.1) / 0.27));
    const warm = 1 - Math.min(1, Math.max(0, (s[1] - 0.05) / 0.45));
    const i = 2.6 * day;
    if (this.opts.overcast) {
      const g = 0.95 * day + 0.03;
      return {
        sunCol: [i * 0.05, i * 0.05, i * 0.05],
        skyCol: [g, g * 1.01, g * 1.04],
        zenith: [g * 0.82, g * 0.84, g * 0.88],
        groundCol: this.opts.winter ? [0.6 * day, 0.62 * day, 0.66 * day] : [0.14 * day, 0.15 * day, 0.11 * day],
      };
    }
    return {
      sunCol: [i, i * (0.92 - 0.25 * warm), i * (0.82 - 0.45 * warm)],
      skyCol: [0.55 * day + 0.03 + 0.25 * warm * day, 0.66 * day + 0.04, 0.85 * day + 0.07],
      zenith: [0.12 * day + 0.01, 0.28 * day + 0.015, 0.68 * day + 0.04],
      groundCol: this.opts.winter ? [0.5 * day, 0.52 * day, 0.56 * day] : [0.12 * day, 0.13 * day, 0.08 * day],
    };
  }

  frame(time: number) {
    const gl = this.gl;
    const dt = Math.min(0.1, (time - this.lastFrame) / 1000);
    this.lastFrame = time;
    const k = this.keys;
    if (this.walking) {
      this.walk(dt);
    } else {
      const step = this.dist * 0.8 * dt;
      if (k.has("w") || k.has("arrowup")) this.pan(0, step);
      if (k.has("s") || k.has("arrowdown")) this.pan(0, -step);
      if (k.has("a")) this.pan(-step, 0);
      if (k.has("d")) this.pan(step, 0);
      if (k.has("q") || k.has("arrowleft")) this.yaw += dt;
      if (k.has("e") || k.has("arrowright")) this.yaw -= dt;
    }

    // Beyond 2× the extra pixels cost a phone more frame rate than they add sharpness.
    const dpr = Math.min(devicePixelRatio, 2);
    const w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    let eye: Vec3, target: Vec3, near: number, far: number;
    let up: Vec3 = [0, 1, 0];
    let fov = this.walking ? 1.1 : 0.9;
    if (this.cameraOverride) {
      ({ eye, target, fov } = this.cameraOverride);
      up = this.cameraOverride.up ?? up;
      [near, far] = [0.25, 25000];
    } else if (this.walking) {
      const wk = this.walker;
      const bob = Math.sin(wk.stride * 1.3) * 0.04 * Math.min(1, wk.speed / 6);
      eye = [wk.x, this.surfaceY(wk.x, wk.z) + 1.7 + bob, wk.z];
      const cp = Math.cos(wk.pitch);
      target = [eye[0] - Math.sin(wk.yaw) * cp, eye[1] + Math.sin(wk.pitch), eye[2] - Math.cos(wk.yaw) * cp];
      [near, far] = [0.3, 25000];
    } else {
      target = [this.target[0], this.groundY(this.target[0], this.target[1]), this.target[1]];
      eye = [
        target[0] + this.dist * Math.cos(this.pitch) * Math.sin(this.yaw),
        target[1] + this.dist * Math.sin(this.pitch),
        target[2] + this.dist * Math.cos(this.pitch) * Math.cos(this.yaw),
      ];
      eye[1] = Math.max(eye[1], this.groundY(eye[0], eye[2]) + 8);
      [near, far] = [Math.max(1, this.dist * 0.005), 60000];
    }
    const proj = perspective(fov, w / h, near, far);
    const views: EyeView[] = this.xr?.views
      ?? [{ viewProj: multiply(proj, lookAt(eye, target, up)), eye, viewport: [0, 0, w, h], pxPerM: h / (2 * Math.tan(fov / 2)) }];
    if (this.impostorSeason !== this.opts.winter) {
      gl.useProgram(this.instProg);
      this.bakeImpostors(this.u.inst);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.xr?.framebuffer ?? null);
    // Both eyes share one framebuffer, so each clears only its own half.
    gl.enable(gl.SCISSOR_TEST);
    for (const v of views) {
      gl.viewport(...v.viewport);
      gl.scissor(...v.viewport);
      this.drawView(v, time);
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  private drawView({ viewProj, eye, pxPerM }: EyeView, time: number) {
    const gl = this.gl;
    const L = this.lighting();
    const fog = this.opts.fog * 0.000025 * (this.opts.overcast ? 3 : 1);
    const common = (u: (n: string) => WebGLUniformLocation | null) => {
      gl.uniform3fv(u("uSunDir"), normalize(this.sun));
      gl.uniform3fv(u("uSunCol"), L.sunCol);
      gl.uniform3fv(u("uSkyCol"), L.skyCol);
      gl.uniform3fv(u("uZenithCol"), L.zenith);
      gl.uniform3fv(u("uGroundCol"), L.groundCol);
      gl.uniform3fv(u("uCamPos"), eye);
      gl.uniform1f(u("uFogDensity"), fog);
      gl.uniformMatrix4fv(u("uViewProj"), false, viewProj);
      gl.uniform2fv(u("uMapM"), this.mapM);
    };

    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.skyProg);
    const us = this.u.sky;
    common(us);
    gl.uniformMatrix4fv(us("uInvViewProj"), false, invert(viewProj));
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(this.terrainProg);
    const ut = this.u.terrain;
    common(ut);
    gl.uniform1f(ut("uTime"), time / 1000);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.albedoTex);
    gl.uniform1i(ut("uAlbedo"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadeTex);
    gl.uniform1i(ut("uShade"), 1);
    gl.bindVertexArray(this.terrainVao);
    const lod0 = TERRAIN_LOD_CELLS * this.world.map.cellM;
    for (const chunk of this.terrainChunks) {
      if (!inView(viewProj, chunk.box)) continue;
      const [x0, y0, z0, x1, y1, z1] = chunk.box;
      const d = Math.hypot(Math.max(x0 - eye[0], 0, eye[0] - x1), Math.max(y0 - eye[1], 0, eye[1] - y1), Math.max(z0 - eye[2], 0, eye[2] - z1));
      const lod = Math.min(chunk.lods.length - 1, Math.max(0, Math.floor(Math.log2(d / lod0)) + 1));
      const [first, count] = chunk.lods[lod];
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, first * 4);
    }
    gl.drawElements(gl.TRIANGLES, this.terrainWalls[1], gl.UNSIGNED_INT, this.terrainWalls[0] * 4);

    if (this.roads.count) {
      gl.useProgram(this.roadProg);
      const ur = this.u.road;
      common(ur);
      gl.uniform1i(ur("uShade"), 1);
      // Pulled towards the camera so the road stays on top of the bed it lies on, even far away.
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -6);
      gl.bindVertexArray(this.roads.vao);
      gl.drawElements(gl.TRIANGLES, this.roads.count, gl.UNSIGNED_INT, 0);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      if (this.furniture.count) {
        gl.bindVertexArray(this.furniture.vao);
        gl.drawElements(gl.TRIANGLES, this.furniture.count, gl.UNSIGNED_INT, 0);
      }
    }
    if (this.route.count) {
      gl.useProgram(this.roadProg);
      const ur = this.u.road;
      common(ur);
      gl.uniform1i(ur("uShade"), 1);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-3, -8);
      gl.bindVertexArray(this.route.vao);
      gl.drawElements(gl.TRIANGLES, this.route.count, gl.UNSIGNED_INT, 0);
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }

    gl.useProgram(this.instProg);
    const ui = this.u.inst;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.uniform1i(ui("uAtlas"), 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.impostorTex);
    gl.uniform1i(ui("uImpostors"), 3);
    gl.uniform3fv(ui("uPalette"), SPECIES.flatMap((sp) => (this.opts.winter ? sp.winter : sp.summer)));
    common(ui);
    gl.uniform1i(ui("uShade"), 1);
    gl.uniform1f(ui("uRoll"), 0);
    gl.uniform1f(ui("uGhost"), 0);
    gl.uniform1f(ui("uFadeFar"), 0);
    gl.uniform1f(ui("uNearHide"), this.cameraOverride ? 1.5 : 0);
    const winter = this.opts.winter;
    const dc = this.detailCentre;
    if (!dc || Math.hypot(eye[0] - dc[0], eye[2] - dc[1]) > TREE_DETAIL_STEP_M) this.updateDetail(eye[0], eye[2]);
    gl.uniform1f(ui("uTrees"), 1);
    gl.uniform1f(ui("uTreesF"), 1);
    gl.uniform2fv(ui("uLodCentre"), this.detailCentre!);
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.uniform1f(ui("uLodNear"), TREE_DETAIL_M);
    this.drawFarTrees(ui, viewProj, eye);
    gl.uniform1f(ui("uLodNear"), 0);
    this.nearTrees.forEach((inst, kind) => {
      gl.uniform1f(ui("uAtlasShift"), winter ? SPECIES[kind].winterShift : 0);
      gl.uniform1f(ui("uSnow"), winter ? SPECIES[kind].snow : 0);
      gl.bindVertexArray(inst.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, inst.vertices, inst.count);
    });
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.uniform1f(ui("uTrees"), 1);
    gl.uniform1f(ui("uNearHide"), 0);
    gl.uniform1f(ui("uLodNear"), 0);
    gl.uniform1f(ui("uAtlasShift"), 0);
    gl.uniform1f(ui("uFadeFar"), COVER_RADIUS_M);
    gl.uniform3fv(ui("uPalette"), COVER.flatMap((c) => (winter ? c.winter : c.summer)));
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    this.cover.forEach((inst, k) => {
      gl.uniform1f(ui("uSnow"), winter ? COVER[k].snow : 0);
      gl.bindVertexArray(inst.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, inst.vertices, inst.count);
    });
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.uniform1f(ui("uFadeFar"), 0);
    gl.uniform1f(ui("uTrees"), 0);
    gl.uniform1f(ui("uTreesF"), 0);
    gl.uniform1f(ui("uNearHide"), this.cameraOverride ? 1.5 : 0);
    gl.uniform1f(ui("uSnow"), winter ? 0.9 : 0);
    gl.uniform3fv(ui("uPalette"), [0.62, 0.17, 0.12, 0.88, 0.86, 0.8, 0.84, 0.68, 0.3]);
    gl.bindVertexArray(this.houses.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.houses.vertices, this.houses.count);
    gl.uniform1f(ui("uNearHide"), 0);
    if (this.skierInst.count) {
      gl.uniform1f(ui("uSnow"), 0);
      gl.uniform1f(ui("uRoll"), this.skierRoll);
      gl.bindVertexArray(this.skierInst.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, this.skierInst.vertices, 1);
    }
    if (this.nearMesh.count) {
      gl.uniform1f(ui("uSnow"), 0);
      gl.uniform1f(ui("uRoll"), 0);
      gl.bindVertexArray(this.nearMesh.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, this.nearMesh.vertices, 1);
    }
    if (this.ghost.count) {
      // Depth first so only the ghost's nearest surface blends over the scene.
      gl.uniform1f(ui("uSnow"), 0);
      gl.uniform1f(ui("uRoll"), this.ghostRoll);
      gl.bindVertexArray(this.ghost.vao);
      gl.colorMask(false, false, false, false);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, this.ghost.vertices, 1);
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(ui("uGhost"), 0.45);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, this.ghost.vertices, 1);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.depthFunc(gl.LESS);
    }
    if (this.spray.count) {
      gl.useProgram(this.sprayProg);
      const up = this.u.spray;
      common(up);
      gl.uniform1i(up("uShade"), 1);
      gl.uniform1f(up("uPxPerM"), pxPerM);
      gl.uniform1f(up("uMaxPoint"), this.maxPoint);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindVertexArray(this.spray.vao);
      gl.drawArrays(gl.POINTS, 0, this.spray.count);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
  }
}
