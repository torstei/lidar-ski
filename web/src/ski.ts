import type { Vec3 } from "./gl";
import { loadMap, type Feature } from "./map";
import { loadingScreen } from "./loading";
import { PLACES } from "./places";
import { RealView, SPRAY_FLOATS } from "./real";
import { routeColour } from "./route";
import { POLE_LENGTH, poles, skiPair, type PolePose } from "./skis";
import { SEASON_DAY, sunPosition } from "./sun";
import { Controller } from "./gamepad";
import { isTouch, touchControls } from "./touch";
import { Vr, vrSupported, type VrButton } from "./vr";
import { SkierModel } from "./skier";
import { INSTANCE_FLOATS, loadCore, World } from "./wasm";

const LATITUDE = 60.12;
const FINISH_RADIUS_M = 25;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const mapName = params.get("map") ?? "varingskollen";
const loading = loadingScreen();
loading.title(PLACES.find((p) => p.map === mapName)?.title ?? mapName);
// Rough shares of the wait on a big map, so the bar moves about evenly.
await loading.step("Downloading the map…", null);
const [core, map, skierModel] = await Promise.all([loadCore("lidar_ski_core.wasm"), loadMap(mapName), SkierModel.load("skier.bin")]).catch((err) => {
  loading.fail(`the map "${mapName}" couldn't be downloaded`);
  throw err;
});
await loading.step("Shading the terrain…", 0.3);
const world = new World(core, map);
await loading.step("Building the slopes…", 0.6);
const real = new RealView($("real"), world, false);
const viewOptions = { exag: 1, treeDensity: 1.5, winter: true, fog: 0.5 };
real.setOptions(viewOptions, { mesh: true });
await loading.step("Laying the snow…", 0.65);
real.setOptions(viewOptions, { albedo: true });
await loading.step("Growing the forest…", 0.8);
real.setOptions(viewOptions, { objects: true });
document.title = `${map.title} · lidar-ski`;
$("attribution").textContent = `${map.title} · ${map.width}×${map.height} × ${map.cellM} m · ${map.attribution}`;

/** Physics metres (from the centre of cell 0, 0) for a feature point in cells from the corner. */
const toMetres = ([x, y]: [number, number]): [number, number] => [(x - 0.5) * map.cellM, (y - 0.5) * map.cellM];
const elevationAt = ([x, y]: [number, number]) => world.heightAt(x / map.cellM, y / map.cellM);

interface Run {
  name: string;
  /** The piste's name in the map, for runs that follow one. */
  piste?: string;
  start: [number, number];
  heading: number;
  finish: [number, number] | null;
}

/** Downhill heading at a point: straight down the fall line. */
function fallLine([x, y]: [number, number]) {
  const e = map.cellM * 2;
  const gx = elevationAt([x + e, y]) - elevationAt([x - e, y]);
  const gy = elevationAt([x, y + e]) - elevationAt([x, y - e]);
  return Math.atan2(-gy, -gx);
}

/**
 * One run per piste name, from its highest point to its lowest, starting off facing along the
 * piste.
 */
function buildRuns(features: Feature[]): Run[] {
  const lifts = liftLines();
  const byName = new Map<string, [number, number][][]>();
  for (const f of features) {
    if (f.kind !== "piste" || !f.name) continue;
    byName.set(f.name, [...(byName.get(f.name) ?? []), f.pts.map(toMetres)]);
  }
  const runs: Run[] = [];
  for (const [name, lines] of byName) {
    const sorted = lines.flat().sort((a, b) => elevationAt(b) - elevationAt(a));
    const [top, bottom] = [sorted[0], sorted[sorted.length - 1]];
    const drop = elevationAt(top) - elevationAt(bottom);
    if (drop < 20) continue;
    runs.push({ name: `${name} (${drop.toFixed(0)} m drop)`, piste: name, start: top, heading: headingDown(lines, top), finish: bottom });
  }
  runs.sort((a, b) => a.name.localeCompare(b.name, "nb"));
  if (lifts.length) {
    const top = lifts.map((l) => l.top).sort((a, b) => elevationAt(b) - elevationAt(a))[0];
    runs.push({ name: "Free ride from the top lift", start: top, heading: fallLine(top), finish: null });
  }
  return runs;
}

/** Direction from `top` to the lower of its neighbours on the piste, or the fall line. */
function headingDown(lines: [number, number][][], top: [number, number]) {
  for (const line of lines) {
    const i = line.indexOf(top);
    if (i < 0) continue;
    const next = [line[i - 1], line[i + 1]].filter((p) => p && Math.hypot(p[0] - top[0], p[1] - top[1]) > 1)
      .sort((a, b) => elevationAt(a) - elevationAt(b))[0];
    if (next) return Math.atan2(next[1] - top[1], next[0] - top[0]);
  }
  return fallLine(top);
}

function liftLines() {
  return (map.features ?? []).filter((f) => f.kind === "lift").map((f) => {
    const [a, b] = [toMetres(f.pts[0]), toMetres(f.pts[f.pts.length - 1])];
    const [top, bottom] = elevationAt(a) > elevationAt(b) ? [a, b] : [b, a];
    return { name: f.name ?? "lift", top, bottom };
  });
}

const runs = buildRuns(map.features ?? []);
const runSelect = $<HTMLSelectElement>("run");
runs.forEach((r, i) => runSelect.add(new Option(r.name, String(i))));
runSelect.addEventListener("change", () => {
  runSelect.blur();
  try {
    localStorage.setItem(`ski-run:${map.name}`, runs[Number(runSelect.value)].name);
  } catch {
    // Storage unavailable; the run choice just isn't remembered.
  }
  document.body.classList.remove("menu-open");
  restart();
});

/** `?run=` (a prefix of the piste name), else the last run chosen here. */
function initialRun(): number {
  const wanted = params.get("run")?.toLowerCase();
  if (wanted) {
    const i = runs.findIndex((r) => r.name.toLowerCase().startsWith(wanted));
    if (i >= 0) return i;
  }
  try {
    const last = localStorage.getItem(`ski-run:${map.name}`);
    const i = runs.findIndex((r) => r.name === last);
    if (i >= 0) return i;
  } catch {
    // Storage unavailable; start on the first run.
  }
  return 0;
}
runSelect.value = String(initialRun());

type Phase = "ready" | "running" | "crashed" | "finished";
let run = runs[0];
let phase: Phase = "ready";
let clock = 0;
let topSpeed = 0;
// First person unless the URL or the last choice says chase.
let firstPerson = (params.get("cam") ?? readCamera()) !== "chase";
let steer = 0;
let showRoute = readStored("ski-route") !== "off";
const keys = new Set<string>();

function readCamera() {
  return readStored("ski-camera");
}

function readStored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * While P has it on: the selected run's piste as a line on the snow in its difficulty colour, or
 * every piste in its own colour when skiing freely.
 */
function drawRoute(all = !run.piste) {
  const lines = (map.features ?? []).filter((f) => f.kind === "piste" && !f.area && f.pts.length > 1 && (all || f.name === run.piste));
  if (!showRoute || !lines.length) {
    real.setRoute(null);
    return;
  }
  // A run takes one colour, even where the map marks only some of its parts.
  const runColour = routeColour(lines.find((f) => f.difficulty)?.difficulty);
  real.setRoute(lines.map((f) => ({ pts: f.pts.map(toMetres), colour: all ? routeColour(f.difficulty) : runColour })));
}

function bestKey() {
  return `ski-best:${map.name}:${run.name}`;
}

function loadBest(): number | null {
  try {
    const v = localStorage.getItem(bestKey());
    return v ? parseFloat(v) : null;
  } catch {
    return null;
  }
}

function saveBest(t: number) {
  try {
    localStorage.setItem(bestKey(), String(t));
  } catch {
    // Storage unavailable; the best time just isn't remembered.
  }
}

/**
 * A recorded run: `GHOST_FLOATS` per sample of clock, x, y, z, heading, roll, and tuck as a
 * height scale from 1 upright to `TUCK_HEIGHT` tucked, the form saved ghosts have it in.
 */
interface Ghost {
  time: number;
  splits: number[];
  samples: Float32Array;
}
const GHOST_FLOATS = 7;
const TUCK_HEIGHT = 0.78;
const GHOST_INTERVAL = 0.05;
/** Splits are taken where the skier first drops below these fractions of the run's drop. */
const SPLIT_FRACTIONS = [0.25, 0.5, 0.75];

function ghostKey() {
  return `ski-ghost:${map.name}:${run.name}`;
}

function loadGhost(): Ghost | null {
  try {
    const raw = localStorage.getItem(ghostKey());
    if (!raw) return null;
    const { time, splits, samples } = JSON.parse(raw);
    const bytes = Uint8Array.from(atob(samples), (c) => c.charCodeAt(0));
    return { time, splits, samples: new Float32Array(bytes.buffer) };
  } catch {
    return null;
  }
}

function saveGhost(g: Ghost) {
  const bytes = new Uint8Array(g.samples.buffer, g.samples.byteOffset, g.samples.byteLength);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  try {
    localStorage.setItem(ghostKey(), JSON.stringify({ time: g.time, splits: g.splits, samples: btoa(bin) }));
  } catch {
    // Storage unavailable or full; the ghost just isn't kept.
  }
}

/** The ghost's pose at a clock time, interpolated between samples. */
function ghostPose(g: Ghost, t: number) {
  const d = g.samples, n = d.length / GHOST_FLOATS;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d[mid * GHOST_FLOATS] <= t) lo = mid;
    else hi = mid;
  }
  const [a, b] = [lo * GHOST_FLOATS, hi * GHOST_FLOATS];
  const span = d[b] - d[a];
  const k = span > 0 ? Math.max(0, Math.min(1, (t - d[a]) / span)) : 0;
  const mix = (i: number) => d[a + i] + (d[b + i] - d[a + i]) * k;
  const dh = Math.atan2(Math.sin(d[b + 4] - d[a + 4]), Math.cos(d[b + 4] - d[a + 4]));
  return { x: mix(1), y: mix(2), z: mix(3), heading: d[a + 4] + dh * k, roll: mix(5), crouch: mix(6) };
}

const fmtDelta = (d: number) => `${d < 0 ? "−" : "+"}${Math.abs(d).toFixed(2)}`;

let ghost: Ghost | null = null;
let showGhost = true;
let recording: number[] = [];
let splits: number[] = [];
let splitLevels: number[] = [];
let splitShownAt = -Infinity;
/** False after taking a lift mid-run: the clock still runs but nothing is recorded. */
let timed = true;

function showSplit(i: number) {
  const el = $("split");
  const ref = ghost?.splits[i];
  el.textContent = `split ${i + 1}/${SPLIT_FRACTIONS.length}  ${fmt(splits[i])}${ref !== undefined ? `  ${fmtDelta(splits[i] - ref)}` : ""}`;
  el.className = ref === undefined ? "" : splits[i] < ref ? "ahead" : "behind";
  splitShownAt = performance.now();
}

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

function showBest() {
  const best = loadBest();
  $("run-name").textContent = run.name;
  $("best").textContent = best !== null ? `best ${fmt(best)}` : run.finish ? "no time yet" : "";
}

/** The controls named in messages, as the player sees them. */
const KEY = isTouch ? { up: "▲", getUp: "▲", restart: "↻" } : { up: "↑", getUp: "Space", restart: "R" };
const PAD_KEY = { up: "A", getUp: "A", restart: "B" };
const keyName = (k: keyof typeof KEY) => (controller.connected ? PAD_KEY : KEY)[k];

function message(text: string) {
  $("message").textContent = text;
}

function restart() {
  run = runs[Number(runSelect.value)] ?? runs[0];
  drawRoute();
  world.skiReset(run.start[0], run.start[1], run.heading);
  phase = "ready";
  clock = 0;
  topSpeed = 0;
  camPos = null;
  roll = 0;
  spray.clear();
  ghost = loadGhost();
  recording = [];
  splits = [];
  timed = true;
  splitLevels = run.finish
    ? SPLIT_FRACTIONS.map((f) => {
      const [top, bottom] = [elevationAt(run.start), elevationAt(run.finish!)];
      return top - (top - bottom) * f;
    })
    : [];
  $("split").textContent = "";
  showBest();
  message(`${keyName("up")} to push off`);
}

function takeLift() {
  const s = world.skiStep(0, 0, 0, 0);
  const nearest = liftLines().sort((a, b) =>
    Math.hypot(a.bottom[0] - s.x, a.bottom[1] - s.y) - Math.hypot(b.bottom[0] - s.x, b.bottom[1] - s.y))[0];
  if (!nearest) return;
  world.skiReset(nearest.top[0], nearest.top[1], fallLine(nearest.top));
  phase = "ready";
  clock = 0;
  camPos = null;
  timed = false;
  ghost = null;
  drawRoute(true);
  $("split").textContent = "";
  message(`${nearest.name}: at the top\nfree skiing, ${keyName("restart")} for a timed run`);
}

addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLSelectElement) return;
  const k = e.key.toLowerCase();
  if (k.startsWith("arrow") || k === " ") e.preventDefault();
  keys.add(k);
  audio.start();
  act(k);
});
addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
addEventListener("blur", () => keys.clear());

/** What a key does when pressed, beyond being held. */
function act(k: string) {
  if (k === "r") restart();
  if (k === "c" && !vr) {
    firstPerson = !firstPerson;
    try {
      localStorage.setItem("ski-camera", firstPerson ? "first" : "chase");
    } catch {
      // Storage unavailable; the camera choice just isn't remembered.
    }
  }
  if (k === "g") showGhost = !showGhost;
  if (k === "t") takeLift();
  if (k === "p") {
    showRoute = !showRoute;
    drawRoute(!timed || !run.piste);
    try {
      localStorage.setItem("ski-route", showRoute ? "on" : "off");
    } catch {
      // Storage unavailable; the choice just isn't remembered.
    }
  }
  if (k === " " && phase === "crashed") {
    world.skiGetUp();
    phase = "running";
    message("");
  }
}

if (isTouch) {
  // Safari lets sound start only from a touchend or click, not from the pointerdown that
  // presses a button, and suspends it again when the page is left.
  for (const type of ["touchend", "click"]) addEventListener(type, () => audio.start(), true);
  document.body.classList.add("touch");
  $("touch-help").hidden = false;
  $("key-help").hidden = true;
  touchControls(keys, (k) => {
    audio.start();
    if (k === "menu") document.body.classList.toggle("menu-open");
    // ▲ also gets the skier up after a fall, as Space does on a keyboard.
    else act(k === "arrowup" ? " " : k);
  });
}

const controller = new Controller(() => $("panel"), (open) => {
  if (isTouch) document.body.classList.toggle("menu-open", open);
}, () => {
  $("pad-help").hidden = false;
  $("key-help").hidden = true;
  if (phase === "ready" && timed) message(`${PAD_KEY.up} to push off`);
});

/** Moves the run choice by one, as picking it in the panel does. */
function shiftRun(by: number) {
  const i = (Number(runSelect.value) + by + runs.length) % runs.length;
  runSelect.value = String(i);
  runSelect.dispatchEvent(new Event("change"));
}

let vr: Vr | null = null;
/** The keys the controllers' face buttons stand in for. */
const VR_KEYS: Record<VrButton, string> = { a: " ", b: "r", x: "t", y: "p" };
const vrButton = $<HTMLButtonElement>("vr");
vrSupported().then((ok) => {
  vrButton.hidden = !ok;
  $("vr-help").hidden = !ok;
});
vrButton.addEventListener("click", async () => {
  if (vr) {
    await vr.exit();
    return;
  }
  audio.start();
  const chosen = firstPerson;
  try {
    vr = await Vr.enter(real, (t) => frame(t), () => {
      vr = null;
      firstPerson = chosen;
      vrButton.textContent = "Enter VR";
      requestAnimationFrame(frame);
    });
  } catch (err) {
    message(`VR couldn't start: ${err instanceof Error ? err.message : err}`);
    return;
  }
  // The chase camera would carry the player around without their say; VR is always first person.
  firstPerson = true;
  vrButton.textContent = "Exit VR";
  vrButton.blur();
});

function updateSun() {
  const hour = parseFloat($<HTMLInputElement>("time").value);
  const { azimuth, altitude } = sunPosition(LATITUDE, SEASON_DAY.winter, hour);
  world.setSun(azimuth, altitude);
  const [az, alt] = [azimuth * Math.PI / 180, altitude * Math.PI / 180];
  real.updateSun([Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt)]);
  const hh = Math.floor(hour), mm = Math.round((hour - hh) * 60) % 60;
  $("time-out").textContent = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")} · sun ${altitude.toFixed(1)}°`;
}
// Shadows on a fine map take a moment, so they follow the slider when it is released.
$("time").addEventListener("change", () => {
  updateSun();
  $("time").blur();
});

/** Wind roar and edge scrape from filtered noise, louder and brighter with speed. */
const audio = (() => {
  let ctx: AudioContext | null = null;
  let wind: GainNode, windFilter: BiquadFilterNode, scrape: GainNode;
  return {
    start() {
      if (ctx) {
        if (ctx.state !== "running") void ctx.resume();
        return;
      }
      // Without this, iOS mutes web audio whenever the phone's silent switch is on.
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = "playback";
      ctx = new AudioContext();
      if (ctx.state !== "running") void ctx.resume();
      const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const source = (filter: BiquadFilterNode, gain: GainNode) => {
        const s = ctx!.createBufferSource();
        s.buffer = noise;
        s.loop = true;
        s.connect(filter).connect(gain).connect(ctx!.destination);
        s.start();
      };
      windFilter = ctx.createBiquadFilter();
      windFilter.type = "lowpass";
      wind = ctx.createGain();
      wind.gain.value = 0;
      source(windFilter, wind);
      const scrapeFilter = ctx.createBiquadFilter();
      scrapeFilter.type = "bandpass";
      scrapeFilter.frequency.value = 2500;
      scrapeFilter.Q.value = 0.8;
      scrape = ctx.createGain();
      scrape.gain.value = 0;
      source(scrapeFilter, scrape);
    },
    update(speed: number, slip: number, onSnow: boolean) {
      if (!ctx) return;
      const t = ctx.currentTime;
      const v = Math.min(1, speed / 35);
      wind.gain.setTargetAtTime(0.5 * v * v, t, 0.1);
      windFilter.frequency.setTargetAtTime(200 + 1800 * v, t, 0.1);
      scrape.gain.setTargetAtTime(onSnow ? Math.min(0.25, slip * 0.05 + v * 0.03) : 0, t, 0.05);
    },
  };
})();

const GRAVITY = 9.81;

/** Snow thrown up by the skis, simulated in physics metres and drawn as lit, fading points. */
const spray = (() => {
  const MAX = 4000;
  const [x, y, z, vx, vy, vz, age, life, size] = Array.from({ length: 9 }, () => new Float32Array(MAX));
  const out = new Float32Array(MAX * SPRAY_FLOATS);
  let n = 0;
  let owed = 0;
  return {
    clear() {
      n = 0;
      owed = 0;
    },
    emit(px: number, py: number, pz: number, pvx: number, pvy: number, pvz: number, s: number) {
      if (n === MAX) return;
      [x[n], y[n], z[n], vx[n], vy[n], vz[n]] = [px, py, pz, pvx, pvy, pvz];
      age[n] = 0;
      life[n] = 0.5 + Math.random() * 0.8;
      size[n] = s;
      n++;
    },
    /** Particles to emit this frame for a rate per second, carrying the fraction over. */
    due(rate: number, dt: number) {
      owed += rate * dt;
      const k = Math.floor(owed);
      owed -= k;
      return k;
    },
    step(dt: number) {
      const drag = Math.exp(-2.5 * dt);
      for (let i = 0; i < n; i++) {
        age[i] += dt;
        vx[i] *= drag;
        vy[i] *= drag;
        vz[i] = vz[i] * drag - GRAVITY * 0.6 * dt;
        x[i] += vx[i] * dt;
        y[i] += vy[i] * dt;
        z[i] += vz[i] * dt;
        const ground = world.surfaceHeight(x[i] / map.cellM, y[i] / map.cellM);
        if (z[i] < ground) {
          z[i] = ground;
          vz[i] = 0;
          age[i] += dt * 3;
        }
        if (age[i] >= life[i]) {
          n--;
          for (const a of [x, y, z, vx, vy, vz, age, life, size]) a[i] = a[n];
          i--;
        }
      }
    },
    publish() {
      for (let i = 0; i < n; i++) {
        const t = age[i] / life[i];
        out.set([...real.meshPoint(x[i], y[i], z[i]), size[i] * (1 + t * 2.5), 0.75 * (1 - t) * (1 - t)], i * SPRAY_FLOATS);
      }
      real.setSpray(out, n);
    },
  };
})();

/** Throws snow from the ski tails: a light trail at speed, sheets when skidding or ploughing. */
function emitSpray(s: ReturnType<typeof world.skiStep>, dt: number, brake: number, roll: number) {
  const [fx, fy] = [Math.cos(s.heading), Math.sin(s.heading)];
  const [rx, ry] = [-fy, fx];
  const side = s.vx * rx + s.vy * ry;
  const rate = s.speed * 3 + Math.abs(side) * 70 + brake * s.speed * 30 + Math.abs(roll) * s.speed * 12;
  const k = Math.min(200, spray.due(rate * (firstPerson ? 1.5 : 1), dt));
  for (let i = 0; i < k; i++) {
    const foot = Math.random() < 0.5 ? -0.13 : 0.13;
    // Seen first person, snow comes off the whole length of the ski, tips included.
    const back = firstPerson ? -1.1 + Math.random() * 2 : 0.4 + Math.random() * 0.5;
    const px = s.x - fx * back + rx * foot, py = s.y - fy * back + ry * foot;
    const pz = world.surfaceHeight(px / map.cellM, py / map.cellM) + 0.05;
    // Snow keeps part of the ski's speed, flies the way the skis slide, and outward from a carve.
    const throwSide = side * (0.6 + Math.random() * 0.8) - roll * s.speed * 0.12;
    // First person keeps more of the ski's speed, so the snow stays in view a moment.
    const keep = firstPerson ? 0.8 : 0.5;
    const j = () => (Math.random() - 0.5) * 1.2;
    spray.emit(px, py, pz,
      s.vx * keep + rx * throwSide + j(),
      s.vy * keep + ry * throwSide + j(),
      0.4 + Math.random() * 1.2 + Math.abs(side) * 0.25,
      0.06 + Math.random() * 0.14);
  }
}

/** A cloud of snow, for landings and falls. */
function burst(s: ReturnType<typeof world.skiStep>, count: number, power: number) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, r = Math.random() * power;
    spray.emit(s.x + Math.cos(a) * 0.4, s.y + Math.sin(a) * 0.4, s.z + 0.1,
      s.vx * 0.3 + Math.cos(a) * r, s.vy * 0.3 + Math.sin(a) * r, 0.5 + Math.random() * power,
      0.1 + Math.random() * 0.2);
  }
}

let roll = 0;
let crashBurst = false;
let wasAirborne = false;
let travelHeading: number | null = null;
let camPos: Vec3 | null = null;
/** First-person view: smoothed look direction, eye height above the snow, and pitch. */
let fpDir: [number, number] | null = null;
let fpEye = 1.6;
let fpPitch = -0.15;
/** 0 … 1 while V is held: looking down at the skis. */
let fpGlance = 0;
const GLANCE_PITCH = 0.9;
let plough = 0;
/** 0 … 1: how far into the tuck the third-person skier is. */
let tuckPose = 0;
const skierMesh = skierModel.newMesh();
const ghostMesh = skierModel.newMesh();

/**
 * First-person poles, left then right. A pole rests by the body, swings forward to plant in the
 * snow, stays put in the snow while the skier passes it, then swings back. Positions other than
 * the planted tip are kept relative to the hand, in (forward, right, up) metres.
 */
type PolePhase = "rest" | "swing" | "planted" | "return";
const poleState = [-1, 1].map((side) => ({ side, phase: "rest" as PolePhase, t: 0, from: [0, 0, 0] as Vec3, tip: [0, 0, 0] as Vec3 }));
let turnSide = 0;
const POLE_SWING_S = 0.18;
const POLE_RETURN_S = 0.3;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);
const unit3 = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** The upper body's axes in physics space, leaning `tilt` radians to the right: forward, right, up. */
function bodyFrame([fx, fy]: [number, number], tilt: number) {
  const [rx, ry] = [-fy, fx];
  const [c, sn] = [Math.cos(tilt), Math.sin(tilt)];
  const axes: [Vec3, Vec3, Vec3] = [[fx, fy, 0], [rx * c, ry * c, -sn], [rx * sn, ry * sn, c]];
  const toWorld = (o: Vec3, l: Vec3): Vec3 => [0, 1, 2].map((i) => o[i] + axes[0][i] * l[0] + axes[1][i] * l[1] + axes[2][i] * l[2]) as Vec3;
  const toLocal = (d: Vec3): Vec3 => axes.map((a) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2]) as Vec3;
  return { toWorld, toLocal };
}

function updatePoles(s: ReturnType<typeof world.skiStep>, dt: number, eye: Vec3, dir: [number, number], tilt: number, crouch: number, poling: boolean): PolePose[] {
  const [fx, fy] = dir;
  const [rx, ry] = [-fy, fx];
  const { toWorld, toLocal } = bodyFrame(dir, tilt);
  const grounded = !s.airborne && !s.crashed;

  // Plant the inside pole as each new turn starts.
  const side = roll > 0.25 ? 1 : roll < -0.25 ? -1 : turnSide;
  const newTurn = side !== turnSide && side !== 0;
  turnSide = side;

  return poleState.map((p) => {
    const sd = p.side;
    const hand = toWorld(eye, [mix(0.72, 0.62, crouch), sd * mix(0.36, 0.2, crouch), -mix(0.64, 0.44, crouch)]);
    // At rest the poles hang down and back; tucked, they lie back under the arms.
    const rest = unit3([mix(-0.3, -1, crouch), sd * mix(0.16, -0.05, crouch), mix(-1, -0.35, crouch)]);
    const restTip: Vec3 = [rest[0] * POLE_LENGTH, rest[1] * POLE_LENGTH, rest[2] * POLE_LENGTH];
    const plantAt = (): Vec3 => {
      const [ahead, out] = poling ? [0.35, 0.35] : [0.75, 0.45];
      const [x, y] = [s.x + fx * ahead + rx * sd * out, s.y + fy * ahead + ry * sd * out];
      const z = world.surfaceHeight(x / map.cellM, y / map.cellM);
      return toLocal([x - hand[0], y - hand[1], z - hand[2]]);
    };
    p.t += dt;
    let local: Vec3 = restTip;
    if (p.phase === "rest") {
      if (grounded && (poling || (newTurn && sd === side && s.speed > 4 && crouch < 0.5))) {
        Object.assign(p, { phase: "swing", t: 0, from: restTip });
      }
    }
    if (p.phase === "swing") {
      const k = ease(Math.min(1, p.t / POLE_SWING_S));
      const to = plantAt();
      local = [mix(p.from[0], to[0], k), mix(p.from[1], to[1], k), mix(p.from[2], to[2], k)];
      if (p.t >= POLE_SWING_S) Object.assign(p, { phase: "planted", t: 0, tip: toWorld(hand, to) });
    }
    if (p.phase === "planted") {
      local = toLocal([p.tip[0] - hand[0], p.tip[1] - hand[1], p.tip[2] - hand[2]]);
      if (!grounded || Math.hypot(...local) > POLE_LENGTH * 1.02 || local[0] < -0.6 || p.t > 0.8) {
        Object.assign(p, { phase: "return", t: 0, from: local });
      }
    }
    if (p.phase === "return") {
      const k = ease(Math.min(1, p.t / POLE_RETURN_S));
      local = [mix(p.from[0], restTip[0], k), mix(p.from[1], restTip[1], k), mix(p.from[2], restTip[2], k)];
      if (p.t >= POLE_RETURN_S) Object.assign(p, { phase: "rest", t: 0 });
    }
    const d = unit3(toWorld([0, 0, 0], local));
    // Forearms run down and back out of the bottom of the view.
    const arm = unit3(toWorld([0, 0, 0], [mix(-0.45, -0.6, crouch), sd * mix(0.35, 0.25, crouch), mix(-0.65, -0.45, crouch)]));
    return { hand, dir: d, arm, shoulder: toWorld(eye, [-0.15, sd * 0.21, -0.32]) };
  });
}
const instance = new Float32Array(INSTANCE_FLOATS);
const ghostInstance = new Float32Array(INSTANCE_FLOATS);
let last = performance.now();
let frames = 0, fpsAt = last, fps = 0;

function frame(t: number) {
  const dt = Math.max(0, Math.min(0.05, (t - last) / 1000));
  last = t;

  for (const b of vr?.presses() ?? []) act(VR_KEYS[b]);
  controller.poll();
  for (const k of controller.takePresses()) {
    audio.start();
    if (k === "prev-run" || k === "next-run") shiftRun(k === "next-run" ? 1 : -1);
    else act(k);
  }
  const pad = vr?.input;
  const gp = controller.input;
  const left = keys.has("arrowleft") || keys.has("a");
  const right = keys.has("arrowright") || keys.has("d");
  const target = Math.max(-1, Math.min(1, (right ? 1 : 0) - (left ? 1 : 0) + (pad?.steer ?? 0) + gp.steer));
  steer += (target - steer) * Math.min(1, dt * 8);
  const tuck = keys.has("arrowup") || keys.has("w") || pad?.tuck || gp.tuck ? 1 : 0;
  const brake = keys.has("arrowdown") || keys.has("s") || pad?.brake || gp.brake ? 1 : 0;

  if (phase === "ready" && tuck) {
    phase = "running";
    message("");
  }
  const active = phase === "running" || phase === "finished";
  const s = world.skiStep(active ? dt : 0, active ? steer : 0, tuck, brake);
  // The clock keeps running while crashed: falling costs time.
  if (phase === "running" || phase === "crashed") clock += dt;
  if (phase === "running") {
    topSpeed = Math.max(topSpeed, s.speed);
    if (timed && splits.length < splitLevels.length && s.z < splitLevels[splits.length]) {
      splits.push(clock);
      showSplit(splits.length - 1);
    }
    if (s.crashed) {
      phase = "crashed";
      message(`Crashed!\n${keyName("getUp")} to get up · ${keyName("restart")} to restart`);
    } else if (timed && run.finish && Math.hypot(s.x - run.finish[0], s.y - run.finish[1]) < FINISH_RADIUS_M) {
      phase = "finished";
      const best = loadBest();
      const record = best === null || clock < best;
      const vsGhost = ghost ? `  ${fmtDelta(clock - ghost.time)}` : "";
      if (record) {
        saveBest(clock);
        recording.push(clock, s.x, s.y, s.z, s.heading, roll, 1 - (1 - TUCK_HEIGHT) * tuckPose);
        saveGhost({ time: clock, splits, samples: new Float32Array(recording) });
      }
      message(`${fmt(clock)}${vsGhost}${record ? "  new best!" : ""}\ntop speed ${(topSpeed * 3.6).toFixed(0)} km/h · ${keyName("restart")} to go again`);
      showBest();
    }
  }
  audio.update(s.speed, s.slip, !s.airborne && !s.crashed);

  // Lean into the turn so the body balances the sideways acceleration: tan(lean) = v·ω / g.
  // Heading grows clockwise seen from above, so a positive turn rate is a right turn.
  const heading = Math.atan2(s.vy, s.vx);
  let leanTarget = 0;
  if (s.crashed) {
    leanTarget = roll >= 0 ? 1.45 : -1.45;
  } else if (s.airborne) {
    leanTarget = roll * 0.9;
  } else if (s.speed > 1.5 && travelHeading !== null && dt > 0) {
    const turn = Math.atan2(Math.sin(heading - travelHeading), Math.cos(heading - travelHeading)) / dt;
    leanTarget = Math.max(-0.9, Math.min(0.9, Math.atan((s.speed * turn) / GRAVITY)));
  }
  travelHeading = s.speed > 1.5 ? heading : null;
  roll += (leanTarget - roll) * Math.min(1, dt * (s.crashed ? 6 : 10));

  if (active && !s.crashed) {
    if (!s.airborne) emitSpray(s, dt, brake, roll);
    if (wasAirborne && !s.airborne) burst(s, 40 + Math.min(80, s.speed * 3), 1.5);
  }
  if (s.crashed && phase === "crashed" && clock > 0 && !crashBurst) {
    burst(s, 160, 3);
    crashBurst = true;
  }
  if (!s.crashed) crashBurst = false;
  wasAirborne = s.airborne;
  spray.step(dt);
  spray.publish();

  // Skier: the model faces +x, which the instance rotates to the heading.
  plough += ((brake && !s.crashed ? 1 : 0) - plough) * Math.min(1, dt * 8);
  tuckPose += ((tuck && s.speed > 3 && !s.crashed ? 1 : 0) - tuckPose) * Math.min(1, dt * 6);
  const body = real.meshPoint(s.x, s.y, s.z);
  instance.set([body[0], body[1], body[2], 1, 1, 1, s.heading, 0]);
  if (!firstPerson) skierModel.pose(skierMesh, tuckPose, plough * (1 - tuckPose));
  real.setSkier(firstPerson ? null : instance, roll, firstPerson ? undefined : skierMesh);

  const lastSample = recording.length ? recording[recording.length - GHOST_FLOATS] : -Infinity;
  if (timed && (phase === "running" || phase === "crashed") && clock - lastSample >= GHOST_INTERVAL) {
    recording.push(clock, s.x, s.y, s.z, s.heading, roll, 1 - (1 - TUCK_HEIGHT) * tuckPose);
  }
  if (ghost && showGhost && timed) {
    const g = ghostPose(ghost, phase === "ready" ? 0 : clock);
    const gp = real.meshPoint(g.x, g.y, g.z);
    ghostInstance.set([gp[0], gp[1], gp[2], 1, 1, 1, g.heading, 0]);
    skierModel.pose(ghostMesh, Math.max(0, Math.min(1, (1 - g.crouch) / (1 - TUCK_HEIGHT))), 0);
    real.setGhost(ghostInstance, g.roll, ghostMesh);
  } else {
    real.setGhost(null);
  }
  if (performance.now() - splitShownAt > 3000) $("split").textContent = "";

  // Camera: chase from behind the direction of travel, widening the view with speed.
  const moving = s.speed > 1.5;
  const dir: [number, number] = moving
    ? [s.vx / Math.hypot(s.vx, s.vy), s.vy / Math.hypot(s.vx, s.vy)]
    : [Math.cos(s.heading), Math.sin(s.heading)];
  const speedT = Math.min(1, s.speed / 30);
  let eye: Vec3, look: Vec3;
  let up: Vec3 = [0, 1, 0];
  let fov = 1.0 + speedT * 0.5;
  if (firstPerson) {
    fpDir ??= dir;
    const k = Math.min(1, dt * 8);
    const [dx, dy] = [fpDir[0] + (dir[0] - fpDir[0]) * k, fpDir[1] + (dir[1] - fpDir[1]) * k];
    fpDir = [dx / Math.hypot(dx, dy), dy / Math.hypot(dx, dy)];
    const [fx, fy] = fpDir;
    const [rx, ry] = [-fy, fx];
    const wantEye = s.crashed ? 0.5 : tuck && s.speed > 3 ? 1.15 : brake ? 1.45 : 1.6;
    fpEye += (wantEye - fpEye) * Math.min(1, dt * 5);
    // The head sits just ahead of the boots, in an athletic stance, and further forward to glance down.
    fpGlance += ((keys.has("v") || gp.glance ? 1 : 0) - fpGlance) * Math.min(1, dt * 7);
    // The upper body leans into the turn as one piece, about half as far as the balance lean.
    const tilt = Math.asin(0.5 * Math.sin(roll));
    const body = bodyFrame(fpDir, tilt);
    const back = -0.05 - 0.2 * ease(fpGlance);
    const [ex, ey, ez] = body.toWorld([s.x, s.y, s.z], [-back, 0, fpEye]);
    eye = real.meshPoint(ex, ey, ez);
    const origin = real.meshPoint(s.x, s.y, s.z);
    const toMesh = (x: number, y: number, z: number): Vec3 => {
      const p = real.meshPoint(x, y, z);
      return [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
    };
    const crouchT = Math.max(0, Math.min(1, (1.6 - fpEye) / 0.45));
    // Hips a little behind the boots, swung into the turn with the upper body, and lower in a tuck.
    const hips = [-1, 1].map((sd) => body.toWorld([s.x, s.y, s.z], [-0.25, sd * 0.1, fpEye - mix(0.65, 0.55, crouchT)])) as [Vec3, Vec3];
    const skis = skiPair({ x: s.x, y: s.y, z: s.z, heading: s.heading, edge: Math.max(-0.9, Math.min(0.9, roll * 0.8)), plough, grounded: !s.airborne, hips },
      (x, y) => world.surfaceHeight(x / map.cellM, y / map.cellM), toMesh);
    const poling = active && tuck > 0 && s.speed < 4 && !s.airborne && !s.crashed;
    const held = poles(updatePoles(s, dt, [ex, ey, ez], fpDir, tilt, crouchT, poling), toMesh);
    const mesh = new Float32Array(skis.length + held.length);
    mesh.set(skis);
    mesh.set(held, skis.length);
    real.setNearMesh(mesh, origin);
    // Look at the snow ahead, so the view pitches with the slope.
    const ahead = 10;
    const snow = world.surfaceHeight((s.x + fx * ahead) / map.cellM, (s.y + fy * ahead) / map.cellM);
    const wantPitch = Math.atan2(snow - (s.z + fpEye), ahead) - 0.06;
    fpPitch += (wantPitch - fpPitch) * Math.min(1, dt * 4);
    const pitch = fpPitch - GLANCE_PITCH * ease(fpGlance);
    const [cp, sp] = [Math.cos(pitch), Math.sin(pitch)];
    look = [eye[0] + fx * cp, eye[1] + sp, eye[2] + fy * cp];
    // Mesh space has y up and physics y along z.
    up = [rx * Math.sin(tilt), Math.cos(tilt), ry * Math.sin(tilt)];
    fov = 1.2 + speedT * 0.45;
  } else {
    fpDir = null;
    real.setNearMesh(null);
    const back = 4.5 + speedT * 1.5;
    const want = real.meshPoint(s.x - dir[0] * back, s.y - dir[1] * back, s.z + 2.0);
    const ground = world.surfaceHeight((s.x - dir[0] * back) / map.cellM, (s.y - dir[1] * back) / map.cellM);
    want[1] = Math.max(want[1], real.meshPoint(0, 0, ground + 1.2)[1]);
    if (!camPos) camPos = want;
    const k = Math.min(1, dt * 6);
    camPos = [camPos[0] + (want[0] - camPos[0]) * k, camPos[1] + (want[1] - camPos[1]) * k, camPos[2] + (want[2] - camPos[2]) * k];
    eye = camPos;
    look = real.meshPoint(s.x + dir[0] * 4, s.y + dir[1] * 4, s.z + 0.8);
  }
  if (vr && fpDir) {
    // Upright over the boots: leaning, pitching and shaking the view are left to the player's own head.
    vr.place(real.meshPoint(s.x + fpDir[0] * 0.05, s.y + fpDir[1] * 0.05, s.z + fpEye), fpDir);
  } else {
    // Rattle at speed on snow, more when the edges let go.
    const shake = !s.airborne && !s.crashed ? (speedT * speedT * 0.04 + Math.min(0.05, s.slip * 0.01)) : 0;
    eye = [eye[0] + (Math.random() - 0.5) * shake, eye[1] + (Math.random() - 0.5) * shake, eye[2] + (Math.random() - 0.5) * shake];
  }
  real.cameraOverride = { eye, target: look, fov, up };
  real.frame(t);

  $("kmh").textContent = (s.speed * 3.6).toFixed(0);
  $("clock").textContent = fmt(clock);
  frames++;
  if (t - fpsAt > 500) {
    fps = (frames * 1000) / (t - fpsAt);
    frames = 0;
    fpsAt = t;
    $("stats").textContent = `${fps.toFixed(0)} fps · ${real.treeCount.toLocaleString()} trees${s.airborne ? " · airborne" : ""}`;
  }
  // In VR the headset calls each frame instead.
  if (!vr) requestAnimationFrame(frame);
}

await loading.step("Casting shadows…", 0.95);
updateSun();
restart();
requestAnimationFrame(frame);
await loading.done();
