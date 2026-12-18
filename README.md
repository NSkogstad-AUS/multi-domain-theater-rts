# Theater

An extensible, local multi-domain simulation with a Rust backend and an interactive React/Three.js console. Air, surface, underwater and ground assets share one fixed-step clock and move under per-domain physics: fixed-wing and rotary flight, ship and submarine handling, and ground vehicles, with scenario wind, current and sea state ([details](docs/EXTENDING.md#motion-physics)). The reference-driven presentation uses grayscale relief, charcoal water, tactical annotations and a compact inspector.

The archived **Northern Passage** (16 assets across four domains) and **Coastal Watch** (five assets) exercises sit off the Taitung coast and double as regression fixtures. Assets use tactical symbols at every zoom level.

**Taiwan Strait** adds a 1,000 km regional theater covering Taiwan, the Fujian coast, Penghu, Kinmen, Matsu, Lanyu, Green Island, Yonaguni, Ishigaki and Batanes. Its 42 scenario references are supplemented by a catalogue of about **36,000 named map records**: cities, towns, villages, hamlets, airports, ports and publicly mapped military facilities. Eight fictional exercise assets operate separately from those references. Open it through **Scenarios → Taiwan Strait**, or launch the server with `--scenario taiwan-strait`.

Taiwan uses [NOAA ETOPO 2022](https://www.ncei.noaa.gov/products/etopo-global-relief-model) land and ocean relief at 15 arc seconds, with approximately 488 m display samples and 977 m physics samples. Land and seabed contours open enabled, at true vertical scale. This adds approximately 25.7 MiB of runtime terrain, streamed in detail tiles as needed. Reference coordinates retain their public sources in the inspector; they do not represent installation boundaries or current deployments. Small islets and nearshore depths are limited by the regional source resolution. Dike-protected and reclaimed lowland that ETOPO places below 0 m (notably the subsided Yunlin–Chiayi–Tainan coast and newer Fujian fill) is drawn as land at +2 m wherever the mapped OSM coastline puts it on land; mapped rivers stay water. This is a display correction only: simulation heights are unchanged. Rebuild it after a terrain or OSM update with `uv run --group terrain python tools/build_lowland_mask.py` (`content/terrains/taiwan-strait/lowland.json`). See [geographic provenance](content/references/README.md).


ss
Taiwan also includes **mapped 3D scenery** from OpenStreetMap: mapped buildings, streets, built-up areas and airfields throughout the visible portions of Taiwan, Fujian, Zhejiang, Guangdong and eastern Jiangxi, plus retained island-airport extracts. Regional views show built-up areas, the road network and large structures; individual buildings stream in as you zoom closer. **Layers → Cities, roads & airfields** toggles the scenery. Tagged heights are used where available; other heights and untagged road widths are estimates. Buildings remain static scenery without collision or sensor physics. Ground movement uses the mapped road centerlines. [© OpenStreetMap contributors, ODbL](https://www.openstreetmap.org/copyright).

Taiwan has an additional **1,476,863 sourced building footprints** from Overture's
18 November 2026 release, bringing the theater to **2,223,904 buildings**, about
three times its previous coverage. These supplement gaps around Taiwan and
nearby offshore islands; existing OSM footprints take priority. Their footprints
come from Qian Shi et al.'s East Asian building dataset via Overture, and their
6 m display heights are estimates. A larger, byte-bounded tile budget keeps
more neighborhoods visible on approach. [Overture attribution](https://docs.overturemaps.org/attribution/)
· [Qian Shi et al., CC BY 4.0](https://doi.org/10.5281/zenodo.8174931).

**Find asset or location** searches the whole regional catalogue by English/local name or type. Double-click a map label or use its focus button to anchor the camera. Towns, villages and hamlets appear progressively on zoom; collision filtering and an 80-label pool keep extra map labels bounded. Duplicate aerodromes share a label while retaining their mapped footprint and independent OurAirports source. More than 1,000 mapped facility footprints are available for highlighting. Reference mapping can be incomplete or dated; military-site markers do not describe current deployments, readiness or affiliation, and missing buildings are not invented.

Hover or select a port label to highlight its footprint while keeping its name readable. Boundaries and fills follow sampled terrain instead of stretching sparse polygon triangles over it. Taichung uses the port-region boundary published in TIPC's 2025 VTS guide (Appendix 1, page 25), clipped to the mapped coastline and combined with the mapped inner basin; offshore administrative waters are omitted. Its coordinate table and source are retained in `content/references/port-boundaries.json`. Other ports retain OSM mapped basins and adjoining mapped parcels, with gaps where land is unmapped. Source IDs, dates and footprint scope are retained in `structures/sites.json`.

## Run

Requires Rust 1.89+, Node.js 22.12+, and a browser with WebGL 2. Use the release build for performance. Python and C++ are needed only for terrain import tools, regression tests, and the retained reference implementation.

One command builds everything, starts the gateway and console, and opens the browser; Ctrl+C stops both. Extra arguments go to the server:

```sh
./run.sh
./run.sh --scenario taiwan-strait
```

To run the pieces yourself:

```sh
cargo build --release --locked
npm install --prefix console --include=dev
```

In one terminal:

```sh
./target/release/theater-server
```

In another:

```sh
npm run dev --prefix console
```

Open **http://127.0.0.1:5173**. Scenarios load paused. Select **Run** or press **Space**. The gateway binds to 127.0.0.1:8765; the console binds to 127.0.0.1:5173. Stop any existing Python theater gateway before starting the Rust server on that port. The original survey gateway is a different executable and is not used by the console.

Use the **sun/moon button** in the command bar to switch between light and dark
mode. The console follows your system appearance until you choose a mode, then
remembers your choice locally. The interface and map ocean change together;
terrain elevations and simulation state stay the same.

Use the map toolbar's **Seabed depth** button or **B** to inspect the real NOAA
seafloor. The Taiwan Strait now has shallow 10–200 m contours, metre labels and
relief that expose its banks and channels. These are derived from the
existing 15 arc-second ETOPO 2022 model at true vertical scale; no depths are
invented. Click a sea grid square for its model depth and source context.

The Rust executable owns the simulation, content catalog, WebSocket gateway, recording and replay in one process. It preserves the browser protocol and existing scenario and terrain formats. Options include `--scenario`, `--port`, `--content`, `--log`, `--replay` and `--speed`; run `./target/release/theater-server --help` for usage. The retained C++/Python implementation remains available for reference and parity testing.

For regular local use, build the console once and run `npm run preview --prefix console` instead of the development server (stop the development server first, since both use port 5173). The web build includes only runtime terrain, definitions, scenarios and attribution; import TIFFs, intermediate rasters and obsolete detail revisions stay in the source workspace. The Rust server can use the same runtime pack with `--content console/dist`. See [browser size and power notes](docs/PERFORMANCE.md#browser-size-and-power).

## Use the theater

- Left-drag to orbit, middle- or right-drag to pan, scroll/pinch to zoom.
- Hold **W/A/S/D** to move across the map relative to the camera, with eased acceleration, turning and a gradual glide when released. **Q/E** move down/up; **Shift** moves three times faster. Speed scales with camera distance. Navigation remains active while paused and cancels focus/follow when you take control. Typing in fields and browser shortcuts are unaffected; losing window focus stops movement immediately.
- Wheel/trackpad zoom eases toward the terrain under the cursor in free-camera mode; while anchored, it zooms around the asset and keeps it centered. Zoom steps cover more distance in the overview and become finer near the surface; the zoom buttons use the same adaptive pacing. Reversing scroll reverses the zoom goal immediately, and large bursts respect the distance limits without teleporting.
- Click any unit symbol to inspect it; click empty map space to clear the selection. Double-click a marker or roster entry, or select **Focus asset**, to focus and anchor the camera to it. Left-drag orbits around the asset, scroll zooms, and the pivot follows its position as it moves. Focusing reveals the asset's domain and enables the underwater cutaway when needed. Top-down view preserves the anchor. Right/middle-drag or WASD releases it for free navigation; **Release anchor** or **Shift + F** toggles the anchor explicitly.
- Select **Center** on the map toolbar, or press **H**, to release the anchor and reset the camera to the terrain center. This changes only the view; it keeps the exercise and selection intact.
- Reference markers can be clicked for published coordinates and a source link. Double-click a marker or its roster entry to focus and anchor around the location; **F** refocuses, and **H** returns to the theater center. Facilities use MIL-STD-2525/APP-6-style installation symbols coloured by territorial control: blue for Taiwan-held, red for the PRC, green for third countries. Radar rings use each model’s full maximum range, matching the dome’s outer horizontal extent; terrain and horizon masking remain in the dome floor; anti-ship missile rings use a nominal 280 km. Both are planning assumptions, not intelligence.
- **Assets** opens the searchable roster. Domain filters in the roster and display-layer toggles are independent.
- **Seabed cutaway** (map toolbar, or **B**) makes water translucent over known seabed. Hatched water marks unknown depth coverage at sea level; it supplies no seabed geometry and remains blocked for waterborne navigation. Focusing an underwater asset enables the cutaway automatically.
- **Layers** (top bar) groups display choices as Labels, Map, Facilities (airports, ports, military sites, hostile radar and missile rings), Planning and Assets. Taiwan's depth contours are continuous paths extracted once across the finest terrain tiles, with cartographic simplification bounded to a quarter of a source sample. Surface view charts them on the ocean; **Subsurface / B** places them at their actual depths. Regional views retain major depth contours; shallow levels and small loops appear on zoom. Land lines remain dark and coastlines remain bright. Rebuild the paths after importing terrain with `uv run --group terrain python tools/build_bathymetry_contours.py`; simulation heights are unchanged.
- Display-layer choices are remembered in this browser. **Reset layers** restores the defaults.
- Press **/** to search across all asset domains, use **↑/↓** to select a result and **Enter** to focus and anchor to it. **[ / ]** cycles visible assets, respecting the roster's search/filter when it is open. Search has a clear button and a no-results reset; selected entries scroll into view.
- The inspector's **Position & motion** shows speed through the air or water separately from ground speed and track, so wind and current drift are visible. It also shows vertical speed, pitch/roll and power demand. Aircraft orbit when holding or at the end of a route; vessels decelerate and keep station; anything that cannot continue shows **route blocked**.
- **Copy position** in the inspector copies east, north, altitude in metres. Route editing retains full coordinate precision, highlights malformed or out-of-bounds waypoints inline, and supports **Ctrl/Cmd + Enter** to apply and **Esc** to cancel.
- **Run / Pause** freezes the simulation clock, motion and energy use; the camera remains interactive. **Step** advances exactly one simulated second while paused. Rates are 1×, 4× and 16×.
- The scenario menu loads exercises, imports/exports JSON, and reloads edited content files. Loading or restarting an exercise returns it to a paused initial state.
- Add or remove units, change their cruise speed, issue hold/resume orders and edit waypoint coordinates in the inspector. Export the scenario to keep changes before a reset or gateway restart.

For a view showing only asset markers and names over the map, turn off **Layers → Place names & references**, or press **Shift + L**. This hides settlement names, geographic reference markers and facility highlights while keeping asset labels independent. The preference survives refreshes and scenario changes.

Taiwan's **14 radar facility references** stay visible as blue installation symbols at regional zoom under **Layers → Military sites**. The separate [`radar-sites.json`](content/terrains/taiwan-strait/radar-sites.json) catalogue enriches existing OSM facility IDs, preserving their mapped coordinates, terrain heights and footprint links through map reimports. A placement check confirms each point lies inside its associated mapped footprint, with a 2 m tolerance for cartographic rounding. This validates map consistency, not surveyed antenna positions or current equipment. Air-force and naval sites can share a locality or station name. Civil aviation and weather radars remain separate.

Open **Assets → Taiwan radar models** to browse six published designations: AN/FPS-115 (Taiwan SRP / PAVE PAWS), AN/FPS-117, AN/TPS-117, AN/TPS-75V, HR-3000 (HADR) and GE-592 (V1). Select a model to filter its station references, or search by designation such as `FPS117` or `PAVE PAWS`. Nine station references have dated model reports; five remain unverified. These are station references, not counts of installed radar sets. The inspector links each claim to its source and labels it **Documented**, **Reported**, **Historical report** or **Sources disagree**. Leshan's FPS-115 description comes from Taiwan INDSR (10 January 2024). Songshan has conflicting HR-3000 and FPS-117 reports; neither is selected as a current assignment. The October 2025 MND journal's Figure 8, printed p. 66 / PDF p. 21, reproduces a 13 October 2019 secondary source: its associations retain the 2019 date, rather than becoming 2025/2026 confirmations. Transportable models are not treated as permanently stationed. Model reports do not create additional antenna objects or change simulated sensor detections. Click a Taiwan radar symbol or a station in the reference roster to open **Radar visual**: select a reported model to see its blue, terrain-masked range envelope and an attributed equipment photograph where available. The envelope uses the historical ranges in Figure 8, not current measured performance; the dome is an illustrative slant-range bound, with a nominal 30 m antenna height and standard refraction. The ten-second rotating sweep is illustrative and follows **Layers → Radar sweep animation**. Leshan’s fixed array shows only the local line-of-sight floor, with no dome or rotating sweep because its scan sectors are unresolved. Stations with no verified model, including Xiyu, show a generic 300 km planning dome and illustrative sweep. The inspector and map legend explicitly label its range as assumed; this does not assign an equipment type or establish actual coverage. **Layers → Taiwan radar rings** is enabled by default and draws blue maximum-range planning rings without selecting a station. Blue and red radar rings match their domes’ full horizontal extent, without low-flyer horizon caps or terrain shortening, and remain visible across land. Terrain and horizon masking still shape the dome floor. Solid lines use dated model reports; dashed lines identify assumed or conflicting equipment. Conflicting reports use the largest reported range as an upper bound until a model is selected; the selected station’s ring then follows that model’s dome radius. These are illustrative planning limits, not actual detection coverage. Leshan is omitted because its fixed-array sector bearings are unresolved. The blue and hostile-ring switches are independent, and selecting or clearing a radar leaves the persistent rings visible. The photo panel identifies foreign examples and family references explicitly; verified reusable images are currently available for FPS-115, FPS-117, TPS-75 and HR-3000. TPS-117 and GE-592(V1) show an unavailable-photo message. Photos load locally, with original sources, licenses and checksums in `console/public/radars/sources.json`.

Shortcuts: **Space** run/pause, **.** step one second while paused, **1 / 2 / 3** set 1× / 4× / 16×, **F** focus and anchor to the selected asset, **Shift + F** release/restore anchor, **H** center theater, **T** top-down, **+ / −** zoom, **L** asset labels, **Shift + L** place names (facilities stay visible), **R** routes, **B** seabed, **M** map only (hide all panels), **/** search, **[ / ]** previous/next visible asset, **?** help. **Esc** closes the current panel before clearing the selection; in search it clears the query first. Help and layers dismiss when clicking outside. Keyboard shortcuts preserve typing, browser commands and standard button activation. Focus transitions respect reduced-motion preferences.

## Extend it

Start with [the extension guide](docs/EXTENDING.md). Adding a platform of an existing domain requires one JSON file; adding a scenario requires another JSON file. Neither requires rebuilding Rust or changing React. **Reload content files** discovers additions and validates them before loading.

| Concern | Location | Typical change |
| --- | --- | --- |
| Platform catalog | `content/assets/*.json` | Speed, dimensions, domain, endurance, coverage |
| Scenarios | `content/scenarios/*.json` | Units, affiliations, routes, labels, initial camera |
| Terrain packs | `content/terrains/<id>/` | Heightfield, dimensions, metadata, attribution |
| Physics / behavior | `backend/world.rs` | Register another fixed-step system or extend navigation |
| Transport / recording | `backend/server.rs` | Streaming and replay independent of world behavior |
| Content validation | `backend/content.rs` | Extension boundary and aggregate limits |
| Commands | `backend/server.rs`, `backend/world.rs` | Gateway validation and engine handling |
| Tactical symbols | `console/src/scene/TheaterRenderer.ts` | Edit the domain SVG symbols in `markerIcons` |
| Terrain / camera | `console/src/scene/TheaterRenderer.ts` | Presentation, selection and camera behavior |
| Terrain detail | `console/src/scene/TerrainPyramid.ts` | Camera-dependent tile refinement, loading and geometry |
| Interface structure / skin | `console/src/styles.css`, `reference.css` | Layout and the pinned monochrome presentation |

## Coordinates and model scope

The **Satellite clouds** layer uses locally stored JMA Himawari-9 observations distributed by [NOAA's open archive](https://registry.opendata.aws/noaa-himawari/). The Taiwan Strait pack includes 25 hourly observations from **1 June 2026, 06:00 UTC** through **2 June, 06:00 UTC**, matched to the exercise clock. Cloud footprints come from the enterprise cloud mask; retrieved cloud-top heights displace the surface at true metre scale, and retrieved optical depth controls opacity. There is no procedural cloud pattern or surface-wind drift. The legend shows the source, observation time, native resolution (2 km at nadir, coarser away from the satellite centre) and interpolation status. The hourly Open-Meteo grid remains the source for the numerical coverage readout.

These are satellite-derived cloud tops, rather than a photograph or a measured cloud volume. Lower decks hidden beneath the uppermost cloud are unresolved. Clear sky and failed retrievals remain distinct; missing retrievals are hidden and identified in the legend. Heights and optical depth are spatially interpolated for rendering, and hourly frames blend between observations. Positions use native satellite navigation without cloud-parallax correction. Times outside the imported window show an unavailable message, with no extrapolated clouds. Runtime needs no network access.

Reimport with `uv run tools/import_clouds.py taiwan-strait --hours 24 --interval-minutes 60`. Use `--interval-minutes 10` for the native scan cadence and a larger pack. This script installs its own import dependencies, reads only regional chunks from the full-disk files, retains per-scan source URLs and actual scan start/end times in the manifest, and caches raw chunks under `.terrain-import/clouds/`. Other maps need their own in-coverage observation pack. After importing, use **Scenarios → Reload content files**, then load the scenario to pick up its new cloud manifest.

Scenario positions are **[east, north, altitude]**, in metres relative to the terrain pack center. Altitude is positive up; underwater depths are negative. Ground height follows the DEM and surface assets remain at sea zero. The renderer maps these to Three.js east/up/south coordinates. **One scene unit equals one metre on every axis**, including terrain heights, bathymetric depths and asset altitudes. No vertical exaggeration is applied. Taiwan's surface depth chart projects isolines onto the ocean; the cutaway retains their physical depths. Platforms are clickable vector symbols, without vehicle meshes or external model files.

Navigation uses bounded speed, acceleration, turning and climb/descent rates. It follows waypoints, stops when its domain cannot traverse a proposed step, and consumes illustrative fuel/energy. Aircraft remain above configured terrain clearance; submerged platforms maintain seabed clearance and a five-metre surface ceiling. A blocked route is reported in the inspector and must be revised.

On Taiwan, ground orders automatically plan along the offline mapped roads. Zoom in to see the road-following route; zoom out for the destination arrow (the next stop for a patrol). Vehicles slow for bends and stop at their destination. Entry and exit connectors can cross up to 500 m of known land; orders without a connected mapped road return an error and keep the previous order. Older authored patrols without a connected road show **route blocked** until given a valid order. Other terrain packs without a road graph retain terrain-following waypoint movement. This bidirectional planning graph does not model traffic, one-way streets, turn/access restrictions, vehicle clearance or full grade-separated junction topology. Other domains still require authored obstacle-free routes.

Detection, missile engagements, weather effects on sensors and takeoff, and a replay timeline are modelled coarsely; see `backend/sensing.rs` and `backend/combat.rs` for what each leaves out. Terrain, shoreline contours, water and grid share a circular display boundary inscribed in the source extent. The full square heightfield is retained for physical sampling; the display crops its corners without stretching geography or altering elevations.

## Terrain provenance

The Taiwan Strait pack uses NOAA ETOPO 2022 (15 arc-second) relief for land and seabed, sampled without smoothing, infill or vertical exaggeration. Sources, checksums and licensing are in [the terrain pack](content/terrains/taiwan-strait/ATTRIBUTION.md). To rebuild it:

```sh
uv run --group terrain python tools/import_taiwan.py
```

No external terrain requests occur at runtime. Content reload updates the engine metadata and browser mesh together.

## Recording and replay

Recording is off by default: pass `--log PATH` to record world frames and commands as timestamped JSONL (a long run can reach gigabytes). Unchanged paused frames are stored as small `heartbeat` records containing sequence and freshness timestamps; Rust replay reconstructs their complete world state and original pacing. Every accepted edit and every running frame is still recorded in full. Existing full-frame recordings remain supported. Engine timestamps identify sensor freshness. The simulation runs on its own thread; each client reads a shared latest frame, with bounded buffering and a send timeout. Snapshots serialize borrowed world state once, and clients share the resulting bytes. Recording uses a separate buffered writer thread and flushes at least every 250 ms while active, plus on graceful shutdown. Recording queue exhaustion or write failure stops the server with an error instead of silently dropping records.

The browser requests `?compact=1` on its default WebSocket endpoint: it receives a full initial frame, small paused heartbeats, and a full frame after each edit or scenario change. Clients without that query keep the complete world-frame protocol. A custom `ws` URL is used unchanged; append `compact=1` to it to opt in. A client that misses an edit due to coalescing is resynchronized with a full frame before receiving further heartbeats.

After stopping the live gateway:

```sh
./target/release/theater-server --replay recordings/run.jsonl --speed 2
```

Replay is read-only and preserves scenario/reset boundaries. Each recorded frame includes the corresponding terrain metadata and platform definitions. Replay still requires the referenced local heightfield pack; changing its bytes after recording does not restore historical terrain. Scenario export is an editable new initial definition, not a complete runtime checkpoint: it saves current positions and route definitions, but not elapsed time, fuel, active waypoint, per-unit hold state, or global playback state.

## Verification

The migration tests compare Rust world output against the retained C++ reference, including every domain, scenario, fixed stepping, rate changes and resets. CMake 3.20+, a C++20 compiler, Python 3.11+ and uv are required for the complete regression suite. The reference C++ runner uses POSIX input APIs; these tests currently target macOS/Linux.

```sh
cargo build --release --locked
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build
uv sync
uv run python -m unittest discover -s tests -v
npm test --prefix console
npm run build --prefix console
npm run format:check --prefix console
```
sssssss
Tests run the actual Rust backend, C++ reference executables and local WebSocket gateways. They cover fixed stepping, pause/rate/reset, vertical waypoints, domain clearance, content discovery/validation, aggregate budgets, reload-generation boundaries, same-URL terrain revisions, scenario switching, unit editing, recording/replay, and the original survey/fault tests. Set `THEATER_ENGINE` and `THEATER_SERVER` to override the theater test executables when checking the reference implementation.

For reproducible backend timing, see [performance measurements](docs/PERFORMANCE.md). Browser frame rate and GPU terrain rendering require separate profiling.

Third-party runtime code includes Three.js, React, Lucide, Vite, Tokio, Axum, Serde, SHA-2, Chrono and UUID. Rust dependencies are locked in `Cargo.lock`. Reference/tooling dependencies include Python websockets and vendored nlohmann/json v3.12.0. The latter's MIT license is retained under `sim/vendor/nlohmann/` so reference C++ builds do not download dependencies.

## Kaohsiung harbour exercise

Choose **Scenarios → Kaohsiung Harbour**, select **HARBOUR 01**, then use
**Round trip · 16×** in its inspector. The launch follows the authored approach,
moors at an exercise point beside the Wharf 2 area, waits 20 simulated seconds,
returns offshore and pauses automatically. **Start arrival** and **Depart** run
the stages separately. Global Pause/Step and vessel Hold/Resume remain available;
Reset exercise restores the approach position. **H** returns the camera to the
harbour overview in this local exercise.

The scene adds 34 mapped piers and breakwaters, a mapped shoreline, an opaque
harbour water surface, a dashed exercise lane and a berth marker. OpenStreetMap
shorelines resolve harbour water that the regional DEM classifies as land.
This surface layer removes the conflicting positive terrain only at mapped
water; it does not generate a seabed or change the terrain heightfield.

The port authority's published 12.5 m entrance depth, 98 m effective entrance
width and 8.5 m Wharf 2 reference depth appear in the inspector with sources.
The route, mooring point, launch, speeds and timing are authored for the exercise.
Harbour bathymetry and draft clearance remain unverified. Underwater and ordinary
free-route vessel navigation continue to use the sourced regional terrain;
only the designated launch receives the explicitly validated 2D harbour orders.
This native Rust extension is outside the retained C++ reference's feature set.

To rebuild the local exercise with the retained Taiwan OSM extract:
`uv run --group terrain python tools/build_kaohsiung.py`.
Source receipts are in `content/references/kaohsiung-harbour-source.json`.
