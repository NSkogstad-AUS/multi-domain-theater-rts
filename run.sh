#!/usr/bin/env bash
# Run the whole theater: build, start the Rust gateway and the console, open the
# browser. Extra arguments go to the server, e.g. ./run.sh --scenario taiwan-strait
# Ctrl+C stops both.
set -euo pipefail
cd "$(dirname "$0")"

cargo build --release --locked
[ -d console/node_modules ] || npm install --prefix console --include=dev

./target/release/theater-server "$@" &
server=$!
trap 'kill $server 2>/dev/null || true' EXIT
sleep 1
kill -0 $server 2>/dev/null || { echo "Server failed to start (is port 8765 already in use?)" >&2; exit 1; }

npm run dev --prefix console -- --open
