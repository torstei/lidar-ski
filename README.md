# lidar-ski

Ski real Norwegian slopes in the browser: **https://torstei.github.io/lidar-ski/**

The hills come from Kartverket's laser-scanned terrain model, and every tree stands where the
laser scan of the forest found one. Pistes, lifts, roads and buildings come from OpenStreetMap. The
skier, the trees and the lighting run on a Rust core compiled to WebAssembly, drawn with WebGL2.

Places so far:

- **Varingskollen**: the local hill in Hakadal, north of Oslo, on 2 m cells.
- **Kvitfjell**: the 1994 Olympic downhill and the rest of the resort, Vesleseter included, on
  3 m cells.

Each named piste is a run, from its highest point to its lowest, marked on the snow by a dashed line
in the piste's colour. The page keeps your best time and a ghost of that run in your browser. Free
skiing, from the top lift or after taking a lift, shows every piste in its own colour.

## Controls

←→ steer · ↑ tuck (pole when slow) · ↓ snowplough · R restart · Space get up · G ghost ·
T take the nearest lift · P show or hide the piste lines · C first person / chase camera ·
hold V to look down at your skis

It needs a computer with a keyboard and a browser with WebGL2.

## Building

You need Rust with the `wasm32-unknown-unknown` target, and Node 22.

    rustup target add wasm32-unknown-unknown
    cd web
    npm ci
    npm run dev       # builds the wasm and serves on http://localhost:5173
    npm run build     # the site, in web/dist

`cargo test --release --manifest-path core/Cargo.toml` runs the core's tests.

Pushing to `main` builds the site and publishes it to GitHub Pages.

## Maps

The maps are generated files, committed under `web/public/maps/`, so a build always skis the same
hills. `tools/fetch_area.py` makes them from Kartverket's elevation services and OpenStreetMap:

    python3 -m venv tools/.venv
    tools/.venv/bin/pip install -r tools/requirements.txt
    tools/.venv/bin/python tools/fetch_area.py kvitfjell

Downloads are cached in `tools/cache/`. The **Update maps** workflow (Actions → Update maps → Run
workflow) does the same on GitHub for one place or all of them, commits the result and redeploys.

To add a place, give it a preset in `AREAS` in `tools/fetch_area.py` (a name, a title, a bounding
box in UTM 33N / EPSG:25833 and a cell size), generate it, and list it in `web/src/places.ts`.
Runs come from the named pistes in OpenStreetMap.

## The skier

The skier is modelled in [sculta](https://github.com/wrong-nebula/sculta): `models/skier/skier.sculta`
places the body parts from joint angles, and each `pose_*.sculta` sets the angles for one pose
(ready, tuck, snowplough). The game blends between the poses vertex by vertex. The packed model,
`web/public/skier.bin`, is committed; after changing the model, rebuild it with

    SCULTA=/path/to/sculta tools/pack_skier.py

which needs numpy. To preview one pose: `cat models/skier/pose_tuck.sculta models/skier/skier.sculta | sculta render --scene --view quad --out tuck.png -`.

## Data and licences

The code is under the [MIT License](LICENSE). The map data is not; it keeps its sources' licences:

- Elevation and canopy height © [Kartverket](https://www.kartverket.no/), under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Pistes, lifts, roads, paths, streams and buildings ©
  [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The features in
  `web/public/maps/*/meta.json`, and the land cover and flags derived from them, are made available
  under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
