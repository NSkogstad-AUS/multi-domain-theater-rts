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
