# Backend performance

Measured on 6 December 2026 on macOS arm64, with Rust 1.89.0 and Apple Clang 21.0.0. Both executables use optimized release builds. Raw samples and toolchain details are retained in [backend-benchmark.json](backend-benchmark.json).

| Assets | C++ median | Rust median | C++ time / Rust time |
| --- | ---: | ---: | ---: |
| 16 | 62.35 ms | 30.18 ms | 2.07× |
| 250 | 645.46 ms | 278.23 ms | 2.32× |

Each sample starts a fresh process, loads the local content and physics heightfield, advances 16,000 fixed steps, and emits 200 JSON frames. Both implementations receive the same scenario and commands. The larger scenario repeats the Northern Passage platform mix with unique asset IDs. Each candidate is warmed once, execution order alternates, and the table uses the median of five runs. Timings include process startup and loading; the warmup means these are warm filesystem-cache measurements.

This measures the complete finite core runner. It excludes the live WebSocket gateway, recording, terrain tile rendering, browser frame rate, and GPU work. These local timings do not establish an equivalent improvement in interactive frame rate or isolate simulation stepping from serialization and startup.

To reproduce from the repository root:

```sh
cargo build --release --locked
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build
uv run python tools/benchmark_backend.py --repeats 5 --output docs/backend-benchmark.json
```

Run without other CPU-heavy tasks for more comparable samples. Re-running overwrites the raw sample file; update the table when recording new measurements.

## Browser size and power

The December 2026 audit found roughly 578 MiB of file contents in the former web build, including terrain import archives. The runtime-only build contains approximately 364 MiB, a reduction of about 37%, without changing runtime elevation values or removing a detail level. Approximately 1.1 MiB is frontend assets; almost all of the remainder is the full-resolution local terrain pack. The browser loads detail tiles on demand rather than downloading that complete pack at startup. The physics heightfield is still fetched as one 16 MiB file.

The Taiwan Strait addition contributes about 25.7 MiB of runtime terrain: a 1,025² float32 physics grid and 341 detail tiles across five levels, up to 2,049² samples. Its physics grid downloads as approximately 4 MiB; the first detail tile is approximately 25 KiB. NOAA acquisition archives remain in the authoring workspace. The original 364 MiB figure above describes the Lofoten-only build before adding Taiwan; the combined build is approximately 390 MiB. Rendering and caching limits remain bounded independently of the regional extent.

Since the December 2026 tile encoding change, detail tiles store heights as gzipped Int16 steps of 5 cm (Lofoten) and 0.5 m (Taiwan) with a 2D difference predictor, and mapped structure meshes store delta-coded positions and indices. Lofoten's detail pyramid fell from 347 MiB to 31 MiB and Taiwan's from 21.6 MiB to 5.3 MiB; structure meshes fell from 300 MiB to 112 MiB with identical geometry. The whole runtime build, including Taiwan's mapped structures, is approximately 215 MiB. Every tile and mesh is fetched on demand.

`npm run build --prefix console` copies the platform/scenario JSON, physics heightfield, current detail pyramid, metadata, source receipts and attribution. Original TIFFs, intermediate rasters and older detail revisions stay under `content/` for future imports. They are excluded from `console/dist`. Build caches, dependencies and recordings are also outside the deployed web directory. Existing recordings are retained.

Rendering now uses an invalidation loop: an unchanged paused view schedules no GPU frames after camera damping and terrain loading settle, active camera animation is capped at 60 fps, and hidden tabs suspend rendering. Input, changed simulation frames, resizes and arriving terrain tiles wake the view. Running-world updates retain the same 50 Hz simulation and 10 Hz delivery; the renderer redraws when new state arrives. Asset anchoring, orbiting, cursor zoom, cutaways and full terrain detail remain available. Coverage geometry is reused while its position and range are unchanged. The WebGL context requests the browser's low-power GPU preference; the browser makes the final device selection.

The frontend tracks freshness separately from meaningful world changes, so heartbeats do not rebuild paused routes, terrain or inspector state. Default browser connections opt into compact paused heartbeats; other clients retain full-frame delivery. Paused heartbeat records preserve replay sequence numbers and timestamps while taking less than 2% of a full frame in the regression scenario. Running recordings continue to store full frames, so recording growth still depends on usage.

These are file-size and scheduling measurements, not measured battery savings. Device-level CPU/GPU and energy profiling is needed for a power figure.

For browser hosting, the next transfer-size reduction is HTTP compression for JavaScript, CSS and binary terrain files, plus caching of revisioned tile URLs. A lossless gzip test reduced the existing 16 MiB physics heightfield to about 6.3 MiB. Configure the host to negotiate compression and send the correct `Content-Encoding`; renaming a compressed file alone will break terrain loading. This deployment setting depends on the chosen host and is not configured by the local build. Reducing terrain resolution or extent could shrink the pack further, with a corresponding loss of geographic detail.
