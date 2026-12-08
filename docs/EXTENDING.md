# Extending Theater

Content is deliberately separate from the engine, transport and renderer. A typical addition is a JSON file, followed by **Scenario menu → Reload content files**. Invalid content leaves the active simulation intact and reports an error.

## Add a platform type

Copy a file in `content/assets/`, give it a unique lowercase hyphenated ID, and edit its parameters:

```json
{
  "id": "coastal-observer",
  "name": "Coastal observation UAV",
  "domain": "air",
  "dimensions": [8, 15, 3],
  "maxSpeed": 60,
  "cruiseSpeed": 35,
  "acceleration": 4,
  "turnRate": 15,
  "climbRate": 8,
  "clearance": 100,
  "endurance": 21600,
  "sensorRange": 4000,
  "description": "Fictional observation platform for coastal exercises."
}
```

Domains are `air`, `surface`, `subsurface` and `ground`. Distances and dimensions are metres; speeds are m/s; turn rates are degrees/s; climb rates are m/s; endurance is simulated seconds at the current simplified consumption rate. The dimension order is length, width, height. Affiliation and callsign belong to scenario instances, not platform definitions.

Platforms use a domain-specific tactical SVG symbol at every zoom level. No model or geometry file is required. To change symbols, edit `markerIcons` in `console/src/scene/TheaterRenderer.ts`. Dimensions describe the platform; they do not scale the screen-space symbol. Selection, focus and follow operate on its physical position.

### Motion physics

Every platform moves under physics derived from these performance fields (`backend/dynamics.rs`):

- **Fixed-wing air:** point mass with lift, a drag polar, thrust that falls with air density, bank-to-turn, a stall limit and engine spool-up. `maxSpeed`, `cruiseSpeed`, `turnRate` (at cruise) and `climbRate` (at cruise) set wing loading, thrust and bank. Aircraft start airborne at cruise, fly past intermediate waypoints, climb or descend in an orbit, and orbit a final waypoint or hold point. They follow terrain ahead by `clearance`. A powered aircraft that hits terrain or sea is out of the exercise; one out of fuel glides.
- **Rotary air** (`"dynamics": {"airframe": "rotary"}`): rotor tilt up to `acceleration` against airframe drag. It hovers, stops on its final waypoint and autorotates without fuel.
- **Surface and subsurface:** thrust (`acceleration`) against quadratic hull drag, rudder → yaw rate with a first-order (Nomoto) response, and turning slowing with speed. Full rudder at `cruiseSpeed` gives `turnRate`. Submarines use planes for depth, limited by `climbRate`. Vessels look ahead by their stopping distance, stop short of shoal water and pivot slowly on thrusters toward clear water. Sea state slows surface craft (more for short hulls). Current carries all of them.
- **Ground:** bicycle-model steering, cornering below 0.35 g, slower on grades and blocked above `maxGrade`.

Fuel burn follows propulsion demand: `endurance` is the time at steady cruise; idling burns 10% of that rate.

Optional `dynamics` overrides refine a platform without code:

```json
"dynamics": {
  "airframe": "rotary",
  "stallSpeed": 45,
  "maxBank": 45,
  "maxLoadFactor": 2.5,
  "rollRate": 30,
  "spoolTime": 4,
  "maxRudder": 35,
  "rudderRate": 2.5,
  "maxGrade": 0.6
}
```

Speeds are m/s, angles and rates degrees or degrees/s, `spoolTime` seconds and `maxGrade` rise/run. Only `airframe` applies to `air` platforms; each field applies only to its domain. Unknown fields are rejected.

`sensorRange` drives detection in `backend/sensing.rs` (radar horizon, terrain masking, sea state). Optional `weapons` (`name`, `kind`: `sam` | `aam` | `anti-ship`, `range` m, `speed` m/s, `pk`, `rounds`) let a platform engage detected enemies; see `backend/combat.rs`.

## Add a scenario

Copy `content/scenarios-archive/coastal-watch.json`, or export the current world from the scenario menu. Keep `schemaVersion: 1`, choose a unique lowercase hyphenated ID, and reference an installed terrain pack:

```json
{
  "schemaVersion": 1,
  "id": "my-exercise",
  "name": "My coastal exercise",
  "subtitle": "A small starting scenario",
  "description": "One observation aircraft and a support vessel.",
  "terrain": "taiwan-strait",
  "startTimeUTC": "2026-06-01T06:00:00Z",
  "assets": [
    {
      "id": "A-001",
      "name": "OBSERVER 01",
      "type": "coastal-observer",
      "team": "blue",
      "position": [0, -5000, 1800],
      "heading": 90,
      "speed": 35,
      "loop": true,
      "route": [[3000, -5000, 1800], [3000, -8000, 1800], [0, -5000, 1800]]
    },
    {
      "id": "S-001",
      "name": "SUPPORT 01",
      "type": "support-vessel",
      "team": "blue",
      "position": [0, -7000, 0],
      "route": []
    }
  ]
}
```

Install the preceding platform example before loading this scenario. `team` is `blue` (friendly), `red` (opposing) or `neutral`. Instance IDs must be unique and use letters, digits, underscores or hyphens. Callsigns are display text. An empty route holds position; a non-looping route stops at its final horizontal and vertical arrival tolerances. Starting locations must satisfy the asset's domain and clearance constraints.

Optional `environment` sets weather and water for the whole theater:

```json
"environment": {
  "wind": { "speed": 6, "from": 225 },
  "current": { "speed": 0.4, "toward": 30 },
  "seaState": 3
}
```

Wind is m/s at 10 m above ground, blowing **from** a bearing, and strengthens with height (1/7 power law, capped at twice the surface value). Aircraft crab into it to hold their track. Current is m/s **toward** a bearing and carries surface and subsurface craft. `seaState` is 0–9 (WMO). Omit it for calm conditions.

Optional `labels` are `{name, position}` entries. Optional visual `features` are `{name, kind, points}` polylines; current examples use `kind: "road"` for authored exercise tracks. These are visual annotations, not real road data or movement constraints.

An optional `camera` has `position` and `target` vectors in **Three.js render coordinates [east, up, south]**, rather than scenario ENU. One render unit equals one metre on every axis. Omit camera settings to use the default overview.

Importing JSON from the UI creates an in-memory scenario. Export or copy it into `content/scenarios/` to keep it. Reloading a saved scenario or restarting restores its initial definition. Exported scenarios retain current coordinates and routes but reset runtime state when loaded.

## Content limits

- Up to 1,000 assets, 500 waypoints per asset and 16,000 waypoints in total.
- Scenario JSON up to 1.5 MB, complete platform library up to 200 KB.
- Up to 100 labels and 100 visual features; each feature has at most 500 points.
- Terrain grids from 2 × 2 to 2,048 × 2,048; finite float32 elevations.
- WebSocket messages and simulator output frames are bounded to 4 MB. Aggregate content limits keep valid frames below that budget. The engine separately checks asset and waypoint limits for rapid live edits.

The UI supports up to 1,000 assets; practical rendering performance depends on terrain complexity, marker count and the host GPU.

### Stream and recording format

A full `world` frame (scenario, definitions, routes, catalog) is sent only when static content changes: on load, reset, a command, or a harbour transit rewriting its route. While running, the console receives 10 Hz `motion` frames: one positional row per asset, named by the frame's `fields`, valid against the full frame with the same `static_id`. Idle periods send tiny heartbeats. Recordings store the same rows, and replay rebuilds full frames. Clients that do not request `?compact=1` still receive complete world frames.

Measured on an M-series Mac at 16× with 1,000 assets: the engine uses roughly 15–20% of one core. Each motion frame is about 100 KB, compared with about 750 KB for a full frame. Recordings grow at about 1 MB/s.

## Add terrain

Create `content/terrains/<id>/metadata.json` and `elevation.f32`. The ID must match the folder. Use the existing pack as a metadata example. Required metadata includes `id`, `name`, `width`, `height`, `widthMeters`, `heightMeters`, `sampleSpacingMeters`, `center.latitude`, `center.longitude`, `heightfield`, `source` and `bathymetry`.

`heightfield` must be `/terrains/<id>/elevation.f32`. Samples are row-major little-endian float32 metres relative to the pack's declared vertical reference: row zero is north; column zero is west. The whole grid spans the supplied physical width/height. Sea cells must be negative and deep enough for platform clearance. Land values are positive. Keep provenance and source licensing in the pack.

For sourced seabed, retain the native grid, horizontal CRS, vertical datum, acquisition date and download request. Do not smooth or procedurally infill; a fine combined grid does not imply fine bathymetric detail. Use `bathymetryResolutionMeters`, `bathymetryCoveragePercent` and `verticalReference` to expose these limits in the console.

Set `zeroIsNoData: true` to reserve zero for missing coverage. Such cells are omitted from the terrain mesh and block waterborne assets. Sampling is conservative: any interpolation cell touching no-data returns zero, so it cannot turn a hole into a fictitious slope. Do not fabricate depths to fill survey gaps.

The gateway calculates a revision hash from metadata and heightfield bytes. The engine publishes the metadata belonging to its loaded generation; the browser fetches the revision URL and rebuilds its mesh. Restarting a scenario reuses its loaded terrain; select **Reload content files** after editing a pack.

For close-up detail, use `tools/import_taiwan.py` as a pyramid importer example. The physics grid remains bounded at 2,048 samples per side. `detailManifest` points to `detail/manifest.json`; `detailRevision` identifies its immutable tile directory. The manifest defines `version: 2`, `segments`, `maxLevel`, extent, min/max elevation, `heightStep` and `tileRoot`. Each tile at `<tileRoot>/<level>/<x>-<y>.h16.gz` holds `(segments + 1)²` shared-border samples as little-endian Int16 multiples of `heightStep`, stored as their 2D difference (sample − left − up + upper-left, wrapping) and gzipped. Encode and read tiles with `tools/height_tiles.py`; the console decodes them in `console/src/scene/heightTiles.ts`. Pick the coarsest `heightStep` below the source's vertical accuracy (Taiwan 0.5 m) that keeps min/max elevation within ±32,767 steps; nonzero heights never round to zero, so sea/land sign and zero-as-no-data are preserved. Use a new revision when source data changes.

`scene/TerrainPyramid.ts` refines according to projected cell size, keeps parents visible until every replacement child is ready, bounds active geometry/cache size, and aborts loads on disposal. Missing-data triangles are omitted independently. Border skirts conceal LOD cracks without changing top-surface heights. Contours use the same tile geometry. Do not use interpolated subdivisions or displacement noise as a substitute for a finer elevation source.

The coordinate conversion is local and approximate; it does not model Earth curvature or geodesic navigation. The circular display boundary is inscribed in the terrain extent, using half its shorter dimension as radius. Relief and contours are clipped to that same boundary; water, grid and rim use the same radius. The source heightfield and physical coordinates remain unchanged. Keep scenario assets and routes inside this visible disk. Adapt the renderer for much larger geographic theaters.

## Add a system

The Rust `World` in `backend/world.rs` owns typed `Entity` state and an ordered system registry. It advances every registered system with `dt = 0.02` seconds. Rates perform additional fixed steps; camera frames and network delivery do not drive physics.

For example, add a Rust system function in its own module and register it in `World::new()`:

```rust
world.register_system("my-system", |world, dt| {
    for entity in &mut world.entities {
        // Update explicitly owned state using dt and world terrain/state.
    }
});
```

Systems run in registration order; replacing a named system retains its position. Register dependencies first and test their ordering. Keep changes to unrelated state out of each system. Declare new modules in `backend/lib.rs`. The core contains no networking or recording dependencies in its state or stepping functions.

Add state fields to `Entity` in `backend/world.rs`; Serde serializes the wire fields, while `#[serde(skip)]` keeps internal dynamics private. Mirror the wire type in `console/src/simulation/types.ts`, then add an inspector or layer that reads it. The renderer does not own simulation decisions.

For a command: implement it in `World::command` and validate edits there using the helpers in `backend/content.rs`, so both the standalone core and WebSocket gateway enforce the same rules. Catalog commands such as scenario import and reload are validated by the server before loading. Add a regression test against the real binary or gateway. An `ack` means the Rust engine accepted and applied the command; world frames contain the resulting state. Validation errors are returned to the originating client without changing the active scenario. Use `theater-core --steps N` with JSONL commands on standard input for deterministic, unpaced core checks.

## Presentation

The user's tactical reference is pinned. `reference.css` is the authoritative achromatic skin over the layout in `styles.css`; renderer terrain, water colors and domain symbols live in `TheaterRenderer.ts`, affiliation colors in `simulation/types.ts`. Preserve the grayscale land and charcoal ocean when adding features. Use color to encode asset affiliation and state.

The scene displays physical coordinates at 1:1 vertical scale: one metre up is the same distance as one metre east or north. Preserve source elevations and depths without artificial height multipliers. Asset symbols retain their screen size while zooming. Vehicle meshes are deliberately absent.

## Validate an addition

```sh
cargo build --release --locked
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cmake --build build
uv run python -m unittest discover -s tests -v
npm test --prefix console
npm run build --prefix console
npm run format:check --prefix console
```

Then reload content, load the exercise paused, inspect the new asset, focus/follow it, run and pause, and export/re-import the scenario. Test malformed input and domain boundary behavior when adding new parameters.

## Regional reference locations and contours

Scenario `labels` may include `kind` (`airbase`, `naval-base`, `airport`, `port`, `city`, `island`), `description`, `sourceName`, `sourceUrl` (HTTP/HTTPS), and `geographic: {latitude, longitude}`. Keep published WGS84 coordinates and convert them with the terrain's local mapping: north = (latitude − center.latitude) × 111320; east = (longitude − center.longitude) × 111320 × cos(center.latitude). The gateway rejects geographic/scene coordinates differing by more than one metre. Elevation uses the model sample; reference markers do not impose movement constraints or instantiate forces. Public coordinate precision does not establish source positional accuracy.

`view: {bathymetry: true, contours: true}` supplies initial scene layer choices when switching scenarios. Terrain metadata and its detail manifest may include the same ascending `contourLevels` array (1–32 values, −12000 to 20000 metres), and `zeroIsNoData`. Set the latter to `false` when zero is a legitimate model elevation; it must agree across the pack. Regional camera bounds, navigation speed, far clipping and distance grid scale with terrain extent. Scenario camera coordinates retain the existing Three.js east/up/south convention; asset and label positions remain east/north/altitude.

Taiwan can be reproduced with `uv run --group terrain python tools/import_taiwan.py`, then `uv run --group terrain python tools/build_taiwan_scenario.py`. The importer reuses checksummed NOAA source exports; the scenario builder uses retained public reference coordinates. Original downloads remain available for provenance and do not enter the runtime bundle. The local equirectangular display approximates geodesic distances across a regional area; do not present its distances as survey measurements.

## City and airfield meshes

Run `uv run --group terrain python tools/import_map_structures.py` to acquire
and rebuild the Taiwan OpenStreetMap geometry. The tool caches verified public
source responses, joins multipolygon rings including courtyards, retains height
and building-part tags, and calls `tools/build_map_structures.mjs` to bake the
meshes. The builder uses the finest local terrain samples for scenery placement.
Source imports are explicit authoring steps; the browser makes no OSM requests.

`MapStructures.ts` discovers the optional local
`/terrains/<id>/structures/manifest.json`. A missing layer is normal for other
packs. Geometry uses batched material groups, half-metre local quantization,
immutable hashed filenames, checksummed transfers, and bounded nearby tile
loading. Distant views use urban areas, arterial streets, large buildings and
airfield outlines; close views reveal all retained footprints. The renderer
keeps the same east/up/south mapping and true vertical scale as terrain.
**Cities, roads & airfields** in Layers controls this scenery independently of
asset visibility and annotations. Retain ODbL attribution when distributing a
pack or extending these data.

`buildingManifest: "/terrains/<id>/buildings/manifest.json"` optionally adds a
separate building-only pack. The Taiwan pack supplements OSM with Overture
release 2026-11-18.0 within 119.2–122.1° E, 21.8–25.5° N. Its 1,476,863 extra
footprints are drawn from Qian Shi et al.'s East Asian dataset through Overture.
All currently use explicitly estimated 6 m heights. The original 747,041 OSM
buildings and all road geometry remain unchanged.

Rebuild after updating OSM scenery with
`uv run --with overturemaps==2.1.1 --with shapely --with numpy tools/import_building_detail.py`.
It downloads only the selected region and columns, caches checksummed source
GeoParquet in `.terrain-import/buildings`, excludes OSM-source duplicates and
footprints with at least 10% (minimum 2 m²) overlap with existing roof triangles,
and bakes 4 km tiles through the existing mesh writer. The supplement records
its OSM source revision; stale supplements report a rebuild while OSM scenery
remains usable. New footprints never alter the road-routing graph. Keep both
packs' attribution and source receipts when distributing the runtime.

Fine scenery enters at a projected 0.35 pixels per typical 15 m roof and stays
until 0.25 pixels to avoid flicker. The renderer permits up to 192 visible tiles
within 96 MiB of decoded source geometry, with a 256-tile / 160 MiB cache and
four concurrent requests. The byte limits keep dense cities bounded while
allowing much broader coverage than a fixed 24-tile cutoff. Building roofs and
walls write depth in both themes; translucent ink remains for flat map layers.

## Ground road routing

Run `.venv/bin/python tools/build_road_network.py` after rebuilding the Taiwan
structures. It recovers centerlines from the retained fine road ribbons, joins
shared endpoints within 0.8 m horizontally and 5 m vertically, and simplifies
degree-two chains within 0.5 m horizontally and 1 m vertically while preserving
junctions. No import cache or online routing service is required. Keep the
generated `roads.json` and `roads-*.bin` parts with the terrain pack; the receipt
records source revision, SHA-256, counts and ODbL attribution.

The Rust engine loads the graph on the first ground order, checks its checksum
and structure revision, and uses A* between nearby road projections. Only short
entry/exit connectors (up to 500 m, checked over known land) leave the mapped
roads. Disconnected and over-budget orders are rejected atomically. An
authored patrol without a connected road stays stationary with `route blocked`
and an explanatory event, so older scenarios still load. A replacement order
must pass normal road planning. An optional
`roadPath` in full asset frames carries the computed geometry; original `route`
destinations remain editable and exportable. Motion frames retain the existing
protocol. Paths share immutable storage across history frames; the world permits
16,000 planned road points in total. Hold/resume, patrols, reset and fuel usage
remain active. Packs without `roads.json` retain waypoint steering.

This is a bidirectional planning graph derived from display geometry. It has no
one-way, turn, access, weight or bridge-clearance rules, and grade-separated
connectivity may be incomplete. It neither creates links across missing road
data nor establishes that a road is suitable for a particular vehicle. Road
heights follow the mapped geometry, which can differ from the coarse physics
DEM. The console enters detailed road routes at 12 m per screen pixel and
returns to destination arrows above 18 m per pixel to avoid zoom flicker.

`tests/test_road_routes.py` checks the native command boundary. The additional
regional data check is `cargo test --release --lib
shipped_taipei_roads_route_through_real_connected_segments -- --ignored`.

## Harbour operations

A scenario's optional `harbour` object describes one designated surface vessel,
a berth, an authored inbound route, mapped water polygons with holes, pier and
breakwater footprints, and source/model-scope information. `backend/harbour.rs`
validates the complete lane against the shoreline with at least 14.9 m centreline
clearance; the hull diagonal is limited to 24 m. The approach vessel must start
at the route's first point in valid regional-model water, and the route must end
at the exercise berth. The Python content API validates the same contract.

Native commands are `harbour_arrive`, `harbour_depart` and `harbour_demo`. The
last command automates arrival, simulated dwell and departure; the frontend's
Round trip action also chooses 16× and starts the clock. The engine stops the
clock on automatic completion. Global pause/step, vessel hold/resume, fuel usage
and scenario reset remain active. Mid-transit route editing and removal are
rejected; a docked vessel uses Depart rather than Resume. Existing scenarios
omit the optional `harbour` world field and retain their original protocol.

This is a constrained surface-water exercise system, not bathymetric gap filling.
The regional heightfield is unchanged. `HarbourLayer.ts` supplies a mask for
conflicting positive rendered terrain inside mapped water. The shared ocean
shader uses the same mask to retain opaque water there, with unknown-depth
hatching in cutaway mode. There is no separate water plane or differently
shaded rectangular extract. The unresolved seabed stays unresolved. Ordinary
surface/subsurface navigation still uses the regional model. Coastlines and
closed pier polygons retain mapped geometry; 2 m quay heights and 4 m buffers
for line-only piers are explicit display estimates. Source receipts document
the authored route, berth vicinity and published reference dimensions.
