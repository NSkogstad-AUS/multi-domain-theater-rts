// Detail pyramid tiles ({x}-{y}.h16.gz): Int16 heights in heightStep units,
// stored as the 2D difference (sample − left − up + upper-left, 16-bit
// wrapping) and gzipped. Mirrors tools/height_tiles.py. No imports, so the
// Node bake script (tools/build_map_structures.mjs) can share it.
export const HEIGHT_TILE_SUFFIX = ".h16.gz";

const isGzip = (bytes: Uint8Array) =>
  bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

// Hosts may already decode .gz through Content-Encoding.
export async function gunzipped(buffer: ArrayBuffer) {
  if (!isGzip(new Uint8Array(buffer))) return buffer;
  if (typeof DecompressionStream === "undefined")
    throw new Error("Terrain detail needs a browser with gzip stream support.");
  const stream = new Blob([buffer])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export function decodeHeights(raw: ArrayBuffer, side: number, step: number) {
  if (raw.byteLength !== side * side * 2)
    throw new Error("Invalid terrain tile size");
  const residual = new Int16Array(raw),
    q = new Int16Array(side * side),
    heights = new Float32Array(side * side);
  for (let y = 0, i = 0; y < side; y++)
    for (let x = 0; x < side; x++, i++) {
      // Int16Array assignment wraps, matching the encoder's wrapping residuals.
      q[i] =
        residual[i] +
        (x ? q[i - 1] : 0) +
        (y ? q[i - side] : 0) -
        (x && y ? q[i - side - 1] : 0);
      heights[i] = q[i] * step;
    }
  return heights;
}
