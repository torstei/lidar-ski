"""Fetch an area of Norway for lidar-ski: Kartverket elevation and canopy height,
plus OpenStreetMap features.

    tools/.venv/bin/python tools/fetch_area.py varingskollen
    tools/.venv/bin/python tools/fetch_area.py myarea --bbox 268000,6668800,269500,6670700 --cell 2

The bbox is min_e,min_n,max_e,max_n in EPSG:25833 (UTM 33N). Output goes to
web/public/maps/<name>/: meta.json, elevation.f32 (float32 metres, row-major from the
north-west corner) and canopy.u16 (vegetation height in decimetres). Downloads are cached under
tools/cache/.
"""

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
import requests
import tifffile
from pyproj import Transformer

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(__file__).resolve().parent / "cache"
USER_AGENT = "lidar-ski-fetch/0.1"
CRS = "EPSG:25833"
WCS = {
    "dtm": ("https://wcs.geonorge.no/skwms1/wcs.hoyde-dtm-nhm-25833", "nhm_dtm_topo_25833"),
    "dom": ("https://wcs.geonorge.no/skwms1/wcs.hoyde-dom-nhm-25833", "nhm_dom_topo_25833"),
}
OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
FETCH_M = 1.0
"""Resolution elevation is fetched at, before averaging down to the cell size."""

AREAS = {
    "varingskollen": dict(title="Varingskollen", bbox=(267900, 6668700, 269600, 6670800), cell=2.0),
    "kvitfjell": dict(title="Kvitfjell", bbox=(237950, 6820850, 242900, 6825350), cell=3.0),
}

# Land-cover classes and flags shared with the engine (core/src/world.rs).
FOREST, OPEN, WATER = 0, 1, 4
PISTE = 1 << 5
CANOPY_FOREST_M = 2.5
PISTE_LINE_HALF_WIDTH_M = 12.0
# Surface minus ground also measures roofs, lift pylons and cables: no vegetation there.
BUILDING_MARGIN_M = 1.5
LIFT_CLEAR_HALF_WIDTH_M = 6.0
LIFT_STATION_CLEAR_M = 12.0


TILE_PX = 1500
"""Largest side the WCS returns in one request; bigger areas are fetched in tiles."""


def fetch_raster(kind, bbox):
    min_e, min_n, max_e, max_n = bbox
    w, h = round((max_e - min_e) / FETCH_M), round((max_n - min_n) / FETCH_M)
    out = np.empty((h, w), dtype=np.float32)
    for r0 in range(0, h, TILE_PX):
        for c0 in range(0, w, TILE_PX):
            tw, th = min(TILE_PX, w - c0), min(TILE_PX, h - r0)
            e0, n1 = min_e + c0 * FETCH_M, max_n - r0 * FETCH_M
            out[r0:r0 + th, c0:c0 + tw] = fetch_tile(kind, (e0, n1 - th * FETCH_M, e0 + tw * FETCH_M, n1), tw, th)
    return out


def fetch_tile(kind, bbox, w, h):
    url, coverage = WCS[kind]
    min_e, min_n, max_e, max_n = bbox
    path = CACHE / f"{kind}-{min_e:.0f}-{min_n:.0f}-{max_e:.0f}-{max_n:.0f}-{FETCH_M}.tif"
    if not path.exists():
        print(f"  kartverket: {kind.upper()} {w}×{h}", file=sys.stderr)
        params = {
            "service": "WCS", "version": "1.0.0", "request": "GetCoverage", "coverage": coverage,
            "crs": CRS, "format": "GeoTIFF", "bbox": f"{min_e:.0f},{min_n:.0f},{max_e:.0f},{max_n:.0f}",
            "width": w, "height": h,
        }
        r = requests.get(url, params=params, headers={"User-Agent": USER_AGENT}, timeout=600)
        r.raise_for_status()
        if not r.headers.get("content-type", "").startswith("image/tiff"):
            sys.exit(f"kartverket: unexpected response {r.headers.get('content-type')}: {r.text[:300]}")
        path.write_bytes(r.content)
    data = tifffile.imread(path).astype(np.float32)
    if data.shape != (h, w):
        sys.exit(f"kartverket: expected {h}×{w}, got {data.shape}")
    return data


def fetch_osm(bbox):
    to_ll = Transformer.from_crs(CRS, "EPSG:4326", always_xy=True)
    lons, lats = to_ll.transform([bbox[0], bbox[2], bbox[0], bbox[2]], [bbox[1], bbox[1], bbox[3], bbox[3]])
    s, w, n, e = min(lats), min(lons), max(lats), max(lons)
    path = CACHE / f"osm-{bbox[0]}-{bbox[1]}-{bbox[2]}-{bbox[3]}.json"
    if path.exists():
        return json.loads(path.read_text())
    b = f"({s:.6f},{w:.6f},{n:.6f},{e:.6f})"
    query = f"""[out:json][timeout:90];
(
  way["piste:type"="downhill"]{b};
  way["aerialway"]{b};
  way["highway"]{b};
  way["building"]{b};
  way["natural"="water"]{b};
  way["waterway"]{b};
);
out geom;"""
    for url in OVERPASS:
        try:
            print(f"  overpass: {url}", file=sys.stderr)
            r = requests.post(url, data={"data": query}, headers={"User-Agent": USER_AGENT}, timeout=180)
            r.raise_for_status()
            path.write_text(r.text)
            return r.json()
        except requests.RequestException as err:
            print(f"  overpass failed: {err}", file=sys.stderr)
    sys.exit("overpass: all endpoints failed")


def fill_polygon(mask, pts):
    """Sets cells whose centres lie inside the polygon (even-odd rule); pts in cell units."""
    h, w = mask.shape
    xs = np.array([p[0] for p in pts])
    ys = np.array([p[1] for p in pts])
    x0, x1 = np.roll(xs, 1), xs
    y0, y1 = np.roll(ys, 1), ys
    for row in range(max(0, int(ys.min())), min(h, int(math.ceil(ys.max())) + 1)):
        y = row + 0.5
        crosses = (y0 <= y) != (y1 <= y)
        if not crosses.any():
            continue
        t = (y - y0[crosses]) / (y1[crosses] - y0[crosses])
        xi = np.sort(x0[crosses] + t * (x1[crosses] - x0[crosses]))
        for a, b in zip(xi[0::2], xi[1::2]):
            c0, c1 = max(0, int(math.ceil(a - 0.5))), min(w - 1, int(math.floor(b - 0.5)))
            if c1 >= c0:
                mask[row, c0:c1 + 1] = True


def buffer_line(mask, pts, radius):
    """Sets cells whose centres lie within `radius` cells of the polyline."""
    h, w = mask.shape
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        c0, c1 = max(0, int(min(ax, bx) - radius - 1)), min(w, int(max(ax, bx) + radius + 2))
        r0, r1 = max(0, int(min(ay, by) - radius - 1)), min(h, int(max(ay, by) + radius + 2))
        if c0 >= c1 or r0 >= r1:
            continue
        cx, cy = np.meshgrid(np.arange(c0, c1) + 0.5, np.arange(r0, r1) + 0.5)
        dx, dy = bx - ax, by - ay
        t = np.clip(((cx - ax) * dx + (cy - ay) * dy) / max(dx * dx + dy * dy, 1e-9), 0, 1)
        d = np.hypot(cx - ax - t * dx, cy - ay - t * dy)
        mask[r0:r1, c0:c1] |= d <= radius


def oriented_box(pts):
    """Smallest-area rectangle around a footprint: (cx, cy, length, width, angle)."""
    p = np.array(pts[:-1] if pts[0] == pts[-1] else pts)
    best = None
    for a, b in zip(p, np.roll(p, -1, axis=0)):
        ang = math.atan2(b[1] - a[1], b[0] - a[0])
        c, s = math.cos(ang), math.sin(ang)
        u = p[:, 0] * c + p[:, 1] * s
        v = -p[:, 0] * s + p[:, 1] * c
        area = (u.max() - u.min()) * (v.max() - v.min())
        if best is None or area < best[0]:
            uc, vc = (u.max() + u.min()) / 2, (v.max() + v.min()) / 2
            best = (area, uc * c - vc * s, uc * s + vc * c, u.max() - u.min(), v.max() - v.min(), ang)
    _, cx, cy, du, dv, ang = best
    if dv > du:
        du, dv, ang = dv, du, ang + math.pi / 2
    return [round(cx, 2), round(cy, 2), round(du, 2), round(dv, 2), round(ang, 3)]


def polygon_area(pts):
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1]))) / 2


def building_boxes(pts, cell):
    """Boxes (cx, cy, length, width, angle) covering a footprint: its oriented box when it is
    nearly rectangular, otherwise rectangles along that box's axes that follow the outline, so an
    L-shaped building doesn't fill its inside corner."""
    box = oriented_box(pts)
    cx, cy, du, dv, ang = box
    ring = pts[:-1] if pts[0] == pts[-1] else pts
    if polygon_area(ring) >= 0.85 * du * dv or du * dv * cell * cell < 150:
        return [box]
    c, s = math.cos(ang), math.sin(ang)
    # Footprint in the box's frame, from its corner, rasterised finer than its short side.
    px = max(1.0, dv * cell / 12)
    local = [[((x - cx) * c + (y - cy) * s + du / 2) * cell / px, (-(x - cx) * s + (y - cy) * c + dv / 2) * cell / px] for x, y in ring]
    mask = np.zeros((math.ceil(dv * cell / px), math.ceil(du * cell / px)), dtype=bool)
    fill_polygon(mask, local + local[:1])
    # Runs of each row, carried down while the rows below have a run within a pixel of it at
    # both ends (slanted walls), narrowed to what every row covers.
    rects, open_runs = [], []
    for row in range(mask.shape[0] + 1):
        runs = []
        if row < mask.shape[0]:
            line = np.concatenate([[False], mask[row], [False]])
            edges = np.flatnonzero(line[1:] != line[:-1])
            runs = list(zip(edges[0::2], edges[1::2]))
        still = []
        for r in open_runs:
            match = next((q for q in runs if abs(q[0] - r[0]) <= 1 and abs(q[1] - r[1]) <= 1), None)
            if match:
                runs.remove(match)
                still.append([max(r[0], match[0]), min(r[1], match[1]), r[2]])
            else:
                rects.append((r[0] * px, r[2] * px, r[1] * px, row * px))
        open_runs = still + [[q[0], q[1], row] for q in runs]
    rects = sorted((r for r in rects if (r[2] - r[0]) * (r[3] - r[1]) >= 9), key=lambda r: -(r[2] - r[0]) * (r[3] - r[1]))[:16]
    out = []
    for u0, v0, u1, v1 in rects:
        u, v = ((u0 + u1) / 2) / cell - du / 2, ((v0 + v1) / 2) / cell - dv / 2
        length, width, a = (u1 - u0) / cell, (v1 - v0) / cell, ang
        if width > length:
            length, width, a = width, length, ang + math.pi / 2
        out.append([round(cx + u * c - v * s, 2), round(cy + u * s + v * c, 2), round(length, 2), round(width, 2), round(a, 3)])
    return out or [box]


UNPAVED = {"unpaved", "gravel", "fine_gravel", "compacted", "dirt", "ground"}
ROAD_CLASSES = ("motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "service")
# Carriageway widths in metres by highway class, where OSM gives no width.
ROAD_WIDTH_M = {
    "motorway": 11.0, "trunk": 8.0, "primary": 8.0, "secondary": 7.0, "tertiary": 6.5, "unclassified": 5.0,
    "residential": 5.0, "living_street": 4.5, "service": 3.5, "link": 5.0, "track": 3.2,
}
# Classes with a centre line and edge lines.
MARKED = {"motorway", "trunk", "primary", "secondary", "tertiary"}


def road_width(tags):
    try:
        w = float(tags.get("width", "").replace(",", ".").removesuffix(" m"))
        if 2.0 <= w <= 25.0:
            return w
    except ValueError:
        pass
    hw = tags.get("highway", "")
    return ROAD_WIDTH_M["link" if hw.endswith("_link") else hw]


def feature_kind(tags):
    if tags.get("piste:type") == "downhill":
        return "piste"
    if "aerialway" in tags:
        return "lift"
    hw = tags.get("highway", "")
    if hw in ROAD_CLASSES or (hw.removesuffix("_link") in ROAD_CLASSES and hw.endswith("_link")):
        return "gravel" if tags.get("surface") in UNPAVED else "road"
    if hw == "track":
        return "track"
    if hw in ("path", "footway", "bridleway", "cycleway"):
        return "path"
    if tags.get("waterway") in ("stream", "river", "ditch"):
        return "stream"
    return None


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("name")
    ap.add_argument("--title")
    ap.add_argument("--bbox", help="min_e,min_n,max_e,max_n in EPSG:25833")
    ap.add_argument("--cell", type=float, help="metres per cell (default 2)")
    args = ap.parse_args()

    preset = AREAS.get(args.name, {})
    bbox = tuple(int(v) for v in args.bbox.split(",")) if args.bbox else preset.get("bbox")
    if not bbox:
        sys.exit(f"unknown area {args.name!r}; pass --bbox")
    cell = args.cell or preset.get("cell", 2.0)
    title = args.title or preset.get("title", args.name)
    k = round(cell / FETCH_M)
    if abs(k * FETCH_M - cell) > 1e-6:
        sys.exit(f"--cell must be a multiple of {FETCH_M} m")
    CACHE.mkdir(exist_ok=True)

    dtm_fine = fetch_raster("dtm", bbox)
    dom_fine = fetch_raster("dom", bbox)
    h, w = dtm_fine.shape[0] // k, dtm_fine.shape[1] // k
    dtm_fine, dom_fine = dtm_fine[: h * k, : w * k], dom_fine[: h * k, : w * k]
    elevation = dtm_fine.reshape(h, k, w, k).mean(axis=(1, 3))
    # Tallest object above ground in each cell: individual tree tops survive the downsampling.
    chm_fine = np.where((dom_fine > -100) & (dtm_fine > -100), dom_fine - dtm_fine, 0)
    canopy = np.clip(chm_fine.reshape(h, k, w, k).max(axis=(1, 3)), 0, 60)

    to_utm = Transformer.from_crs("EPSG:4326", CRS, always_xy=True)
    min_e, max_n = bbox[0], bbox[3]

    def to_cells(geom):
        es, ns = to_utm.transform([g["lon"] for g in geom], [g["lat"] for g in geom])
        return [[round((e - min_e) / cell, 2), round((max_n - n) / cell, 2)] for e, n in zip(es, ns)]

    flags = np.zeros((h, w), dtype=np.uint16)
    water = np.zeros((h, w), dtype=bool)
    built = np.zeros((h, w), dtype=bool)
    groomed = np.zeros((h, w), dtype=bool)
    features, buildings = [], []
    for el in fetch_osm(bbox)["elements"]:
        if el.get("type") != "way" or "geometry" not in el:
            continue
        tags = el.get("tags", {})
        pts = to_cells(el["geometry"])
        closed = len(pts) > 3 and pts[0] == pts[-1]
        if "building" in tags and closed:
            buildings.extend(building_boxes(pts, cell))
            fill_polygon(built, pts)
            buffer_line(built, pts, BUILDING_MARGIN_M / cell)
            continue
        if tags.get("natural") == "water" and closed:
            fill_polygon(water, pts)
            continue
        kind = feature_kind(tags)
        if not kind:
            continue
        area = closed and tags.get("area") == "yes"
        if kind == "lift":
            buffer_line(built, pts, LIFT_CLEAR_HALF_WIDTH_M / cell)
            for end in (pts[0], pts[-1]):
                buffer_line(built, [end, end], LIFT_STATION_CLEAR_M / cell)
        if kind == "piste":
            if closed and tags.get("area") == "yes":
                fill_polygon(groomed, pts)
            else:
                buffer_line(groomed, pts, PISTE_LINE_HALF_WIDTH_M / cell)
        feature = {"kind": kind, "pts": pts}
        if tags.get("name"):
            feature["name"] = tags["name"]
        if tags.get("piste:difficulty"):
            feature["difficulty"] = tags["piste:difficulty"]
        if area:
            feature["area"] = True
        if kind in ("road", "gravel", "track") and not area:
            feature["width"] = road_width(tags)
            if kind == "road" and tags["highway"] in MARKED:
                feature["marked"] = True
            if tags.get("bridge") not in (None, "no"):
                feature["bridge"] = True
        features.append(feature)

    canopy[built] = 0
    terrain = np.where(canopy >= CANOPY_FOREST_M, FOREST, OPEN).astype(np.uint8)
    terrain[water] = WATER
    flags[groomed] = PISTE

    attribution = "Elevation and canopy © Kartverket (CC BY 4.0); © OpenStreetMap contributors (ODbL)"

    out = ROOT / "web" / "public" / "maps" / args.name
    out.mkdir(parents=True, exist_ok=True)
    elevation.astype("<f4").tofile(out / "elevation.f32")
    np.round(canopy * 10).astype("<u2").tofile(out / "canopy.u16")
    terrain.tofile(out / "terrain.u8")
    flags.astype("<u2").tofile(out / "flags.u16")
    meta = {
        "format": "terrain-area/1",
        "name": args.name,
        "title": title,
        "crs": CRS,
        "origin": {"e": min_e, "n": max_n},
        "cellM": cell,
        "width": w,
        "height": h,
        "features": features,
        "buildings": buildings,
        "attribution": attribution,
    }
    (out / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")))
    kinds = {}
    for f in features:
        kinds[f["kind"]] = kinds.get(f["kind"], 0) + 1
    print(f"{args.name}: {w}×{h} cells of {cell} m, elevation {elevation.min():.0f}–{elevation.max():.0f} m, "
          f"forest {np.mean(terrain == FOREST):.0%}, {len(buildings)} buildings, features {kinds}", file=sys.stderr)


if __name__ == "__main__":
    main()
