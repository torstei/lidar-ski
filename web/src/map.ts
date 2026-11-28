/** A map in the engine's neutral input format. */
export interface MapData {
  name: string;
  title: string;
  width: number;
  height: number;
  /** Metres per cell. */
  cellM: number;
  terrain: Uint8Array;
  flags: Uint16Array;
  elevation: Float32Array;
  /** Flattened polylines: `[kind, n, width, attrs, x0, y0, …]*` in cell units from the north-west corner. */
  lines: Float32Array;
  attribution: string;
  /** Vegetation height above ground in decimetres, when known; trees are then placed from it. */
  canopy?: Uint16Array;
  /** Building footprints: centre x, y and length, width in cells, angle in radians. */
  buildings?: [number, number, number, number, number][];
  /** Named polylines (pistes, lifts, …) in cell units from the north-west corner. */
  features?: Feature[];
  street?: StreetDetails;
}

export interface Feature {
  kind: string;
  name?: string;
  difficulty?: string;
  /** A closed outline of an area rather than a line along it. */
  area?: boolean;
  /** Roads: paved width in metres, centre and edge lines guessed from the class, and whether it is a bridge. */
  width?: number;
  marked?: boolean;
  bridge?: boolean;
  /** Public roads, from NVDB: width between the edge lines, speed limit, surveyed height per point. */
  carriageway?: number;
  speed?: number;
  z?: (number | null)[];
  pts: [number, number][];
}

/** Public road details from NVDB, in cells from the north-west corner (see tools/nvdb.py). */
export interface StreetDetails {
  markings: { pts: [number, number][]; colour: "white" | "yellow"; pattern: "solid" | "dashed" | "warning" | "double" | "dashed-edge"; w: number }[];
  barriers: { pts: [number, number][]; wood?: boolean; bridge?: boolean }[];
  /** x, y and the direction the lamp arm reaches, radians from east towards south. */
  lights: [number, number, number][];
}

export const TERRAIN_NAMES = ["forest", "open land", "farmland", "bog", "water", "built-up", "rock"];
export const FLAG_NAMES: [number, string][] = [
  [1, "road"], [2, "forest road"], [4, "railway"], [8, "path"],
  [16, "stream"], [32, "piste"], [64, "building"], [128, "roadside"],
];

const LINE_KINDS: Record<string, number> = {
  road: 1, forest_road: 2, track: 2, rail: 3, path: 4, stream: 5, piste: 6, lift: 7, gravel: 8,
};

/** Attribute bits in the lines buffer (see core/src/world.rs). */
const LINE_BRIDGE = 1;
const LINE_HAS_Z = 2;

function flattenLines(lines: { kind: string; pts: [number, number][]; width?: number; bridge?: boolean; z?: (number | null)[] }[]) {
  const out: number[] = [];
  for (const l of lines) {
    const kind = LINE_KINDS[l.kind];
    if (!kind || l.pts.length < 2) continue;
    const z = l.z?.length === l.pts.length ? l.z : null;
    out.push(kind, l.pts.length, l.width ?? 0, (l.bridge ? LINE_BRIDGE : 0) | (z ? LINE_HAS_Z : 0));
    for (const [x, y] of l.pts) out.push(x, y);
    if (z) for (const h of z) out.push(h ?? NaN);
  }
  return Float32Array.from(out);
}

interface TycoonMap {
  name: string;
  title: string;
  width: number;
  height: number;
  tileSize: number;
  terrain: number[];
  flags: number[];
  elevation: number[];
  lines: { kind: string; pts: [number, number][] }[];
  attribution: string;
}

/** Reads a map in the Løype Tycoon JSON format. */
export function fromTycoonJson(doc: TycoonMap): MapData {
  return {
    name: doc.name,
    title: doc.title,
    width: doc.width,
    height: doc.height,
    cellM: doc.tileSize,
    terrain: Uint8Array.from(doc.terrain),
    flags: Uint16Array.from(doc.flags),
    elevation: Float32Array.from(doc.elevation),
    lines: flattenLines(doc.lines),
    attribution: doc.attribution,
  };
}

interface AreaMeta {
  format: string;
  name: string;
  title: string;
  cellM: number;
  width: number;
  height: number;
  features: Feature[];
  buildings: [number, number, number, number, number][];
  street?: StreetDetails;
  attribution: string;
}

/** Reads an area written by tools/fetch_area.py: meta.json plus raw little-endian rasters. */
async function loadArea(name: string, meta: AreaMeta): Promise<MapData> {
  const raster = async (file: string) => {
    const res = await fetch(`maps/${name}/${file}`);
    if (!res.ok) throw new Error(`${name}/${file}: HTTP ${res.status}`);
    return res.arrayBuffer();
  };
  const [elevation, canopy, terrain, flags] = await Promise.all(
    ["elevation.f32", "canopy.u16", "terrain.u8", "flags.u16"].map(raster));
  return {
    name: meta.name,
    title: meta.title,
    width: meta.width,
    height: meta.height,
    cellM: meta.cellM,
    terrain: new Uint8Array(terrain),
    flags: new Uint16Array(flags),
    elevation: new Float32Array(elevation),
    canopy: new Uint16Array(canopy),
    lines: flattenLines(meta.features),
    buildings: meta.buildings,
    features: meta.features,
    street: meta.street,
    attribution: meta.attribution,
  };
}

export async function loadMap(name: string): Promise<MapData> {
  const area = await fetch(`maps/${name}/meta.json`);
  if (area.ok && area.headers.get("content-type")?.includes("json")) return loadArea(name, await area.json());
  const res = await fetch(`maps/${name}.json`);
  if (!res.ok) throw new Error(`map ${name}: HTTP ${res.status}`);
  return fromTycoonJson(await res.json());
}
