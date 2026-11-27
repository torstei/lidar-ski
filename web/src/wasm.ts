import type { MapData } from "./map";

/**
 * The raw exports of lidar_ski_core.wasm. Pointers are byte offsets into `memory`; a `World` is
 * an opaque pointer to the Rust struct.
 */
interface Exports {
  memory: WebAssembly.Memory;
  world_new(w: number, h: number, cellM: number): number;
  world_free(p: number): void;
  world_terrain_ptr(p: number): number;
  world_flags_ptr(p: number): number;
  world_elevation_ptr(p: number): number;
  world_lines_alloc(p: number, floats: number): number;
  world_canopy_ptr(p: number): number;
  ski_reset(p: number, x: number, y: number, heading: number): void;
  ski_step(p: number, dt: number, steer: number, tuck: number, brake: number): number;
  ski_get_up(p: number): void;
  ski_state_ptr(p: number): number;
  world_prepare(p: number): void;
  world_set_sun(p: number, azimuth: number, altitude: number): void;
  world_shade_ptr(p: number): number;
  world_height_at(p: number, x: number, y: number): number;
  world_surface_height(p: number, x: number, y: number): number;
  world_min_elevation(p: number): number;
  world_max_elevation(p: number): number;
  iso_resize(p: number, w: number, h: number): void;
  iso_framebuffer_ptr(p: number): number;
  iso_set_options(p: number, rot: number, smooth: number, step: number, exag: number, winter: number, trees: number): void;
  iso_set_camera(p: number, cx: number, cy: number, zoom: number): void;
  iso_camera_x(p: number): number;
  iso_camera_y(p: number): number;
  iso_zoom(p: number): number;
  iso_pan(p: number, dx: number, dy: number): void;
  iso_zoom_at(p: number, factor: number, sx: number, sy: number): void;
  iso_render(p: number): void;
  iso_pick(p: number, sx: number, sy: number): number;
  mesh_build(p: number, exag: number): number;
  mesh_vertices_ptr(p: number): number;
  mesh_indices_ptr(p: number): number;
  mesh_index_count(p: number): number;
  albedo_build(p: number, scale: number, winter: number): number;
  albedo_ptr(p: number): number;
  trees_build(p: number, density: number, exag: number): number;
  trees_ptr(p: number): number;
  houses_build(p: number, exag: number): number;
  houses_ptr(p: number): number;
}

export const INSTANCE_FLOATS = 8;

/** Wall-clock milliseconds spent in recent WASM calls, by label. */
export const timings = new Map<string, number>();

function timed<T>(label: string, f: () => T): T {
  const t0 = performance.now();
  const r = f();
  timings.set(label, performance.now() - t0);
  return r;
}

export async function loadCore(url: string): Promise<Exports> {
  const { instance } = await WebAssembly.instantiateStreaming(fetch(url), {});
  return instance.exports as unknown as Exports;
}

/**
 * A map living in WASM memory. Typed-array views into `memory.buffer` are made fresh on every
 * access: when Rust grows its heap the old ArrayBuffer is detached and any view of it goes empty.
 */
export class World {
  readonly ptr: number;

  constructor(readonly x: Exports, readonly map: MapData) {
    const { width: w, height: h } = map;
    this.ptr = x.world_new(w, h, map.cellM);
    this.u8(x.world_terrain_ptr(this.ptr), w * h).set(map.terrain);
    this.u16(x.world_flags_ptr(this.ptr), w * h).set(map.flags);
    this.f32(x.world_elevation_ptr(this.ptr), w * h).set(map.elevation);
    if (map.canopy) this.u16(x.world_canopy_ptr(this.ptr), w * h).set(map.canopy);
    const linesPtr = x.world_lines_alloc(this.ptr, map.lines.length);
    this.f32(linesPtr, map.lines.length).set(map.lines);
    timed("prepare + AO", () => x.world_prepare(this.ptr));
    // Preparing marks roads, paths and streams from the lines in the flags; keep the map in step.
    map.flags.set(this.u16(x.world_flags_ptr(this.ptr), w * h));
  }

  get minElevation() { return this.x.world_min_elevation(this.ptr); }
  get maxElevation() { return this.x.world_max_elevation(this.ptr); }

  u8(ptr: number, len: number) { return new Uint8Array(this.x.memory.buffer, ptr, len); }
  u16(ptr: number, len: number) { return new Uint16Array(this.x.memory.buffer, ptr, len); }
  u32(ptr: number, len: number) { return new Uint32Array(this.x.memory.buffer, ptr, len); }
  f32(ptr: number, len: number) { return new Float32Array(this.x.memory.buffer, ptr, len); }

  setSun(azimuth: number, altitude: number) {
    timed("sun shadows", () => this.x.world_set_sun(this.ptr, azimuth, altitude));
  }

  /** Per cell: sun visibility on the ground, sky visibility, sun visibility past terrain only, spare. */
  shade() {
    return this.u8(this.x.world_shade_ptr(this.ptr), this.map.width * this.map.height * 4);
  }

  heightAt(x: number, y: number) { return this.x.world_height_at(this.ptr, x, y); }
  /** Elevation on the triangulated surface the WebGL mesh draws. */
  surfaceHeight(x: number, y: number) { return this.x.world_surface_height(this.ptr, x, y); }

  isoResize(w: number, h: number) { this.x.iso_resize(this.ptr, w, h); }
  isoRender(w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
    timed("iso render", () => this.x.iso_render(this.ptr));
    return new Uint8ClampedArray(this.x.memory.buffer as ArrayBuffer, this.x.iso_framebuffer_ptr(this.ptr), w * h * 4);
  }

  buildMesh(exag: number) {
    const verts = timed("terrain mesh", () => this.x.mesh_build(this.ptr, exag));
    const count = this.x.mesh_index_count(this.ptr);
    return {
      vertices: this.f32(this.x.mesh_vertices_ptr(this.ptr), verts * 6).slice(),
      indices: this.u32(this.x.mesh_indices_ptr(this.ptr), count).slice(),
    };
  }

  buildAlbedo(scale: number, winter: boolean) {
    const w = timed("ground texture", () => this.x.albedo_build(this.ptr, scale, winter ? 1 : 0));
    const h = this.map.height * scale;
    return { width: w, height: h, data: this.u8(this.x.albedo_ptr(this.ptr), w * h * 4).slice() };
  }

  buildTrees(density: number, exag: number) {
    const n = timed("tree placement", () => this.x.trees_build(this.ptr, density, exag));
    return this.f32(this.x.trees_ptr(this.ptr), n * INSTANCE_FLOATS).slice();
  }

  buildHouses(exag: number) {
    const { buildings, width, height, cellM } = this.map;
    if (!buildings) {
      const n = this.x.houses_build(this.ptr, exag);
      return this.f32(this.x.houses_ptr(this.ptr), n * INSTANCE_FLOATS).slice();
    }
    const out = new Float32Array(buildings.length * INSTANCE_FLOATS);
    buildings.forEach(([cx, cy, len, wid, angle], i) => {
      // Footprint centres are in cells from the north-west corner; cell centres sit at +0.5.
      const [gx, gy] = [cx - 0.5, cy - 0.5];
      const ground = this.surfaceHeight(gx, gy) - this.minElevation;
      const size = Math.min(len, wid) * cellM;
      const wall = Math.min(7, Math.max(3, size * 0.45));
      const palette = ((cx * 7.1 + cy * 3.7) % 3 + 3) % 3 | 0;
      out.set([
        (gx - (width - 1) / 2) * cellM, ground * exag, (gy - (height - 1) / 2) * cellM,
        len * cellM, wall, wid * cellM, angle, palette,
      ], i * INSTANCE_FLOATS);
    });
    return out;
  }

  /** Physics skier; see core/src/ski.rs. */
  skiReset(x: number, y: number, heading: number) { this.x.ski_reset(this.ptr, x, y, heading); }
  skiGetUp() { this.x.ski_get_up(this.ptr); }
  skiStep(dt: number, steer: number, tuck: number, brake: number) {
    this.x.ski_step(this.ptr, dt, steer, tuck, brake);
    const s = this.f32(this.x.ski_state_ptr(this.ptr), 16);
    return {
      x: s[0], y: s[1], z: s[2], vx: s[3], vy: s[4], vz: s[5], heading: s[6], speed: s[7],
      airborne: s[8] > 0, crashed: s[9] > 0, airtime: s[10], normal: [s[11], s[12], s[13]], slip: s[14],
    };
  }
}
