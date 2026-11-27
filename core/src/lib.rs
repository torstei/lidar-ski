//! Terrain engine compiled to WebAssembly. The API is plain `extern "C"` functions over a
//! `World` handle; bulk data moves through pointers into linear memory, which JS reads and
//! writes through typed-array views.

mod iso;
mod light;
mod mesh;
mod noise;
mod roads;
mod ski;
mod v3;
mod world;

use world::World;

fn world<'a>(p: *mut World) -> &'a mut World {
    unsafe { &mut *p }
}

#[unsafe(no_mangle)]
pub extern "C" fn world_new(width: u32, height: u32, cell_m: f32) -> *mut World {
    Box::into_raw(Box::new(World::new(width as usize, height as usize, cell_m)))
}

#[unsafe(no_mangle)]
pub extern "C" fn world_free(p: *mut World) {
    if !p.is_null() {
        drop(unsafe { Box::from_raw(p) });
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn world_terrain_ptr(p: *mut World) -> *mut u8 {
    world(p).terrain.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn world_flags_ptr(p: *mut World) -> *mut u16 {
    world(p).flags.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn world_elevation_ptr(p: *mut World) -> *mut f32 {
    world(p).elev_raw.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn world_canopy_ptr(p: *mut World) -> *mut u16 {
    world(p).canopy.as_mut_ptr()
}

/// Reserves the polyline buffer (see `world::line`) and returns where to write it.
#[unsafe(no_mangle)]
pub extern "C" fn world_lines_alloc(p: *mut World, floats: u32) -> *mut f32 {
    let w = world(p);
    w.lines = vec![0.0; floats as usize];
    w.lines.as_mut_ptr()
}

/// Call once the input arrays are filled: smooths elevation, computes normals and sky visibility.
#[unsafe(no_mangle)]
pub extern "C" fn world_prepare(p: *mut World) {
    world(p).prepare();
}

#[unsafe(no_mangle)]
pub extern "C" fn world_set_sun(p: *mut World, azimuth_deg: f32, altitude_deg: f32) {
    light::compute_sun(world(p), azimuth_deg, altitude_deg);
}

#[unsafe(no_mangle)]
pub extern "C" fn world_shade_ptr(p: *mut World) -> *const u8 {
    world(p).shade.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn world_height_at(p: *mut World, x: f32, y: f32) -> f32 {
    world(p).height(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn world_surface_height(p: *mut World, x: f32, y: f32) -> f32 {
    world(p).surface_height(x, y)
}

#[unsafe(no_mangle)]
pub extern "C" fn world_min_elevation(p: *mut World) -> f32 {
    world(p).min_e
}

#[unsafe(no_mangle)]
pub extern "C" fn world_max_elevation(p: *mut World) -> f32 {
    world(p).max_e
}

// Isometric view.

#[unsafe(no_mangle)]
pub extern "C" fn iso_resize(p: *mut World, width: u32, height: u32) {
    world(p).iso.resize(width as usize, height as usize);
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_framebuffer_ptr(p: *mut World) -> *const u32 {
    world(p).iso.fb.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_set_options(p: *mut World, rot: u32, smooth: u32, step_m: f32, exag: f32, winter: u32, trees: u32) {
    let iso = &mut world(p).iso;
    iso.rot = rot & 3;
    iso.smooth = smooth != 0;
    iso.step_m = step_m.max(0.5);
    iso.exag = exag;
    iso.winter = winter != 0;
    iso.trees = trees != 0;
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_set_camera(p: *mut World, cx: f32, cy: f32, zoom: f32) {
    let iso = &mut world(p).iso;
    iso.cx = cx;
    iso.cy = cy;
    iso.zoom = zoom;
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_camera_x(p: *mut World) -> f32 {
    world(p).iso.cx
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_camera_y(p: *mut World) -> f32 {
    world(p).iso.cy
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_zoom(p: *mut World) -> f32 {
    world(p).iso.zoom
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_pan(p: *mut World, dx: f32, dy: f32) {
    let w = world(p);
    let mut iso = std::mem::take(&mut w.iso);
    iso.pan(w, dx, dy);
    w.iso = iso;
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_zoom_at(p: *mut World, factor: f32, sx: f32, sy: f32) {
    let w = world(p);
    let mut iso = std::mem::take(&mut w.iso);
    iso.zoom_at(w, factor, sx, sy);
    w.iso = iso;
}

#[unsafe(no_mangle)]
pub extern "C" fn iso_render(p: *mut World) {
    let w = world(p);
    let mut iso = std::mem::take(&mut w.iso);
    iso::render(w, &mut iso);
    w.iso = iso;
}

/// Cell index under a screen pixel, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn iso_pick(p: *mut World, sx: i32, sy: i32) -> i32 {
    world(p).iso.pick(sx, sy)
}

// Realistic (WebGL) view.

/// Builds the terrain mesh; returns the vertex count.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_build(p: *mut World, exag: f32) -> u32 {
    let w = world(p);
    let mut out = std::mem::take(&mut w.out);
    mesh::build_mesh(w, exag, &mut out);
    w.out = out;
    (w.out.verts.len() / 6) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn mesh_vertices_ptr(p: *mut World) -> *const f32 {
    world(p).out.verts.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mesh_indices_ptr(p: *mut World) -> *const u32 {
    world(p).out.idx.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn mesh_index_count(p: *mut World) -> u32 {
    world(p).out.idx.len() as u32
}

/// Builds the RGBA ground texture at `scale` texels per cell; returns its width.
#[unsafe(no_mangle)]
pub extern "C" fn albedo_build(p: *mut World, scale: u32, winter: u32) -> u32 {
    let w = world(p);
    let mut out = std::mem::take(&mut w.out);
    mesh::build_albedo(w, scale.max(1) as usize, winter != 0, &mut out);
    w.out = out;
    w.out.albedo_w as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn albedo_ptr(p: *mut World) -> *const u8 {
    world(p).out.albedo.as_ptr()
}

/// Places trees; returns the instance count (see `mesh::INSTANCE_FLOATS`).
#[unsafe(no_mangle)]
pub extern "C" fn trees_build(p: *mut World, density: f32, exag: f32) -> u32 {
    let w = world(p);
    let mut out = std::mem::take(&mut w.out);
    mesh::build_trees(w, density, exag, &mut out);
    w.out = out;
    (w.out.trees.len() / mesh::INSTANCE_FLOATS) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn trees_ptr(p: *mut World) -> *const f32 {
    world(p).out.trees.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn houses_build(p: *mut World, exag: f32) -> u32 {
    let w = world(p);
    let mut out = std::mem::take(&mut w.out);
    mesh::build_houses(w, exag, &mut out);
    w.out = out;
    (w.out.houses.len() / mesh::INSTANCE_FLOATS) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn houses_ptr(p: *mut World) -> *const f32 {
    world(p).out.houses.as_ptr()
}

// Downhill skier. Positions are metres from the centre of cell (0, 0), x east, y south.

#[unsafe(no_mangle)]
pub extern "C" fn ski_reset(p: *mut World, x: f32, y: f32, heading: f32) {
    let w = world(p);
    let mut s = std::mem::take(&mut w.skier);
    s.reset(w, x, y, heading);
    w.skier = s;
}

/// Returns 0 on snow, 1 airborne, 2 crashed.
#[unsafe(no_mangle)]
pub extern "C" fn ski_step(p: *mut World, dt: f32, steer: f32, tuck: f32, brake: f32) -> u32 {
    let w = world(p);
    let mut s = std::mem::take(&mut w.skier);
    let r = s.step(w, dt, steer, tuck, brake);
    w.skier = s;
    r
}

#[unsafe(no_mangle)]
pub extern "C" fn ski_get_up(p: *mut World) {
    let w = world(p);
    let mut s = std::mem::take(&mut w.skier);
    s.get_up(w);
    w.skier = s;
}

/// 16 floats: x, y, z, vx, vy, vz, heading, speed, airborne, crashed, airtime, normal (3), slip, 0.
#[unsafe(no_mangle)]
pub extern "C" fn ski_state_ptr(p: *mut World) -> *const f32 {
    world(p).skier.state.as_ptr()
}
