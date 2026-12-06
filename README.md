# Theater

An extensible, local multi-domain simulation with a C++20 world and an interactive 3D console. Air, surface, underwater and ground assets share one fixed-step clock. The reference-driven presentation uses grayscale relief, charcoal water, tactical annotations and a compact inspector.

The initial **Northern Passage** exercise contains 16 assets across four domains. **Coastal Watch** is a five-asset starting example using the same terrain. Land elevations come from a locally stored Lofoten DEM; seabed elevations come from Kartverket's public 50 m bathymetric DTM. Assets use tactical symbols at every zoom level.

## Run

Requires CMake 3.20+, a C++20 compiler, Python 3.11+, uv, Node.js 22.12+, and a browser with WebGL 2. The C++ executable currently targets macOS/Linux because its input loop uses POSIX poll/read.

```sh
cmake -S . -B build
cmake --build build
uv sync
npm install --prefix console --include=dev
```

In one terminal:

```sh
uv run python bridge/theater_server.py
```

In another:

```sh
npm run dev --prefix console
```

Open **http://127.0.0.1:5173**. Scenarios load paused. Select **Run** or press **Space**. The gateway binds to 127.0.0.1:8765; the console binds to 127.0.0.1:5173. Only one gateway should occupy port 8765. The original survey gateway is a different executable and is not used by the new console.

## Use the theater

- Left-drag to orbit, middle- or right-drag to pan, scroll/pinch to zoom.
- Hold **W/A/S/D** to move across the map relative to the camera, with eased acceleration, turning and a gradual glide when released. **Q/E** move down/up; **Shift** moves three times faster. Speed scales with camera distance. Navigation remains active while paused and cancels focus/follow when you take control. Typing in fields and browser shortcuts are unaffected; losing window focus stops movement immediately.
- Wheel/trackpad zoom eases toward the terrain under the cursor. Zoom steps cover more distance in the overview and become finer near the surface; the zoom buttons use the same adaptive pacing. Reversing scroll reverses the zoom goal immediately, and large bursts respect the distance limits without teleporting.
- Click any unit symbol to inspect it. Double-click, or select **Focus asset**, to zoom to its position. **Follow** keeps the camera with a moving asset.
- **Assets** opens the searchable roster. Domain filters in the roster and display-layer toggles are independent.
- **Subsurface** makes water translucent over known seabed. Hatched water marks unknown depth coverage at sea level; it supplies no seabed geometry and remains blocked for waterborne navigation. Focusing an underwater asset enables the cutaway automatically.
- **Layers** controls annotations, contours, routes, coverage and domain visibility.
- **Run / Pause** freezes the simulation clock, motion and energy use; the camera remains interactive. **Step** advances exactly one simulated second while paused. Rates are 1×, 4× and 16×.
- The scenario menu loads exercises, imports/exports JSON, and reloads edited content files. Loading or restarting an exercise returns it to a paused initial state.
- Add or remove units, change their cruise speed, issue hold/resume orders and edit waypoint coordinates in the inspector. Export the scenario to keep changes before a reset or gateway restart.

Shortcuts: **Space** run/pause, **F** focus selected asset, **H** overview, **L** labels, **Esc** clear selection. Keyboard shortcuts do not intercept text fields or standard button activation.

## Extend it

Start with [the extension guide](docs/EXTENDING.md). Adding a platform of an existing domain requires one JSON file; adding a scenario requires another JSON file. Neither requires rebuilding C++ or changing React. **Reload content files** discovers additions and validates them before loading.

| Concern | Location | Typical change |
| --- | --- | --- |
| Platform catalog | `content/assets/*.json` | Speed, dimensions, domain, endurance, coverage |
| Scenarios | `content/scenarios/*.json` | Units, affiliations, routes, labels, initial camera |
| Terrain packs | `content/terrains/<id>/` | Heightfield, dimensions, metadata, attribution |
| Physics / behavior | `sim/theater/` | Register another fixed-step system or extend navigation |
| Transport / recording | `bridge/transport.py` | Streaming and replay independent of world behavior |
| Content validation | `bridge/content.py` | Extension boundary and aggregate limits |
| Commands | `bridge/theater_server.py`, `sim/theater/world.cpp` | Gateway validation and engine handling |
| Tactical symbols | `console/src/scene/TheaterRenderer.ts` | Edit the domain SVG symbols in `markerIcons` |
| Terrain / camera | `console/src/scene/TheaterRenderer.ts` | Presentation, selection and camera behavior |
| Terrain detail | `console/src/scene/TerrainPyramid.ts` | Camera-dependent tile refinement, loading and geometry |
| Interface structure / skin | `console/src/styles.css`, `reference.css` | Layout and the pinned monochrome presentation |

## Coordinates and model scope

Scenario positions are **[east, north, altitude]**, in metres relative to the terrain pack center. Altitude is positive up; underwater depths are negative. Ground height follows the DEM and surface assets remain at sea zero. The renderer maps these to Three.js east/up/south coordinates. **One scene unit equals one metre on every axis**, including terrain heights, bathymetric depths, contours and asset altitudes. No vertical exaggeration is applied. Platforms are clickable vector symbols, without vehicle meshes or external model files.

Navigation uses bounded speed, acceleration, turning and climb/descent rates. It follows waypoints, stops when its domain cannot traverse a proposed step, and consumes illustrative fuel/energy. Aircraft remain above configured terrain clearance; submerged platforms maintain seabed clearance and a five-metre surface ceiling. A blocked route is reported in the inspector and must be revised; the engine does not currently plan a path around obstacles.

This version is a scenario and movement sandbox. Hydrodynamics, detailed vehicle dynamics, detection, damage, objectives and engagement rules are separate future systems. The displayed coverage ring is illustrative and does not establish sensor detections. Terrain, shoreline contours, water and grid share a circular display boundary inscribed in the source extent (29.1 km diameter for Lofoten). The full square heightfield is retained for physical sampling; the display crops its corners without stretching geography or altering elevations.

## Terrain provenance

The terrain pack spans a roughly 29.1 km square of Lofoten. **Land now uses Kartverket's national laser DTM**, exported at approximately **3.55 m spacing** into a local quadtree pyramid. The renderer refines tiles as the camera approaches; close views no longer use the old 28 m mesh. Shorelines and contours refine with the terrain. Parent coverage remains visible while child tiles load, and the tile cache and active geometry are bounded. The engine retains a 2,048 × 2,048 grid at approximately 14.2 m spacing for physical sampling.

Underwater terrain uses Kartverket's **native 50 m** seabed DTM, reprojected with nearest-neighbour sampling. Fine land tiles do not add bathymetric survey detail. Available bathymetry covers **82.42%** of cells outside positive land elevations in the revised land model. Missing cells remain zero-valued no-data, appear as gaps in the seabed mesh, and block waterborne movement and spawning. Mesh triangles touching missing data are omitted individually rather than discarding an entire grid square. No generated shelf, displacement noise, smoothing filter or gap filling is applied.

Geometry uses source heights at 1:1 vertical scale; grayscale shading and contours are display treatments. The detailed model peaks at approximately 941 m and reaches approximately −398 m underwater. Downward skirts at tile borders conceal seams between levels of detail; they do not change the top surface or bridge missing coverage. Source exports, request URLs, checksums and acquisition dates are retained in [the terrain pack](content/terrains/lofoten/ATTRIBUTION.md).

Coastal bathymetry is referenced to **chart datum**, while the national land DTM uses **NN2000**. The simulator has a static sea at zero and applies no tidal or vertical datum conversion. This is a visual and kinematic terrain sandbox, not a seamless surveyed vertical datum or navigation chart.

All runtime terrain data is local. To rebuild the pack explicitly:

```sh
uv run --group terrain python tools/import_detail_terrain.py
```

The detail importer retains 64 GeoTIFF exports, resumes from validated local files, and generates seven levels of 129 × 129 height tiles. The current pack is roughly 600 MB including retained sources and physics grids. No external terrain requests occur at runtime. `tools/import_terrain.py` remains a legacy Mapzen importer; it replaces the pack and is not the detailed renderer's source. To refresh the bathymetric source, run `tools/import_bathymetry.py` and then rebuild the detail pyramid. Content reload updates the engine metadata and browser mesh together.

## Recording and replay

World frames and commands are recorded as timestamped JSONL in `logs/`. Engine timestamps identify sensor freshness; each client has a bounded latest-sample queue so a slow browser cannot hold up simulation consumption.

After stopping the live gateway:

```sh
uv run python bridge/theater_server.py --replay logs/theater-EXAMPLE.jsonl --speed 2
```

Replay is read-only and preserves scenario/reset boundaries. Each recorded frame includes the corresponding terrain metadata and platform definitions. Replay still requires the referenced local heightfield pack; changing its bytes after recording does not restore historical terrain. Scenario export is an editable new initial definition, not a complete runtime checkpoint: it saves current positions and route definitions, but not elapsed time, fuel, active waypoint, per-unit hold state, or global playback state.

## Verification

```sh
uv run python -m unittest discover -s tests -v
npm test --prefix console
npm run build --prefix console
npm run format:check --prefix console
```

Tests run the actual C++ executables and local WebSocket gateways. They cover fixed stepping, pause/rate/reset, vertical waypoints, domain clearance, content discovery/validation, aggregate budgets, reload-generation boundaries, same-URL terrain revisions, scenario switching, unit editing, recording/replay, and the original survey/fault tests.

Third-party code: Three.js, React, Lucide, Vite, websockets, and vendored nlohmann/json v3.12.0. The latter's MIT license is retained under `sim/vendor/nlohmann/` so C++ builds do not download dependencies.
