import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import test from "node:test";
import * as THREE from "three";
import { transformWithEsbuild } from "vite";

const source = await readFile(
  new URL("../src/scene/TerrainPyramid.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "TerrainPyramid.ts", {
  loader: "ts",
});
const threeUrl = new URL(
  "../node_modules/three/build/three.module.js",
  import.meta.url,
).href;
const styleSource = await readFile(
  new URL("../src/scene/ContourStyle.ts", import.meta.url),
  "utf8",
);
const styleCode = (
  await transformWithEsbuild(styleSource, "ContourStyle.ts", { loader: "ts" })
).code;
const styleUrl = `data:text/javascript;base64,${Buffer.from(styleCode).toString("base64")}`;
const tilesSource = await readFile(
  new URL("../src/scene/heightTiles.ts", import.meta.url),
  "utf8",
);
const tilesCode = (
  await transformWithEsbuild(tilesSource, "heightTiles.ts", { loader: "ts" })
).code;
const tilesUrl = `data:text/javascript;base64,${Buffer.from(tilesCode).toString("base64")}`;
const { decodeHeights } = await import(tilesUrl);
const { TerrainPyramid, applyLowland } = await import(
  `data:text/javascript;base64,${Buffer.from(code.replace('from "three"', `from ${JSON.stringify(threeUrl)}`).replace('from "./ContourStyle"', `from ${JSON.stringify(styleUrl)}`).replace('from "./heightTiles"', `from ${JSON.stringify(tilesUrl)}`)).toString("base64")}`
);
const manifest = {
  version: 2,
  segments: 8,
  maxLevel: 1,
  widthMeters: 64,
  heightMeters: 64,
  sampleSpacingMeters: 4,
  heightStep: 0.5,
  revision: "test",
  tileRoot: "/test",
  minElevation: -100,
  maxElevation: 100,
};
const flush = async () => {
  for (let i = 0; i < 6; i++) await setImmediate();
};

test("detail geometry preserves heights and retains a valid triangle beside missing coverage", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (_url, options) =>
    new Promise((_resolve, reject) =>
      options.signal.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      ),
    );
  const pyramid = new TerrainPyramid(manifest, (m) => m);
  try {
    const heights = new Float32Array(81).fill(10);
    heights[0] = 0;
    heights[40] = 47.25;
    const view = pyramid.build(pyramid.tile(0, 0, 0), heights);
    const geometry = view.children[0].geometry;
    for (let i = 0; i < 81; i++)
      assert.equal(geometry.attributes.position.getY(i), heights[i]);
    for (const index of [4, 44, 76])
      assert.equal(
        geometry.attributes.normal.getY(index),
        1,
        "skirt walls must not darken a flat terrain edge",
      );
    const triangles = [];
    for (let i = 0; i < geometry.index.count; i += 3)
      triangles.push(Array.from(geometry.index.array.slice(i, i + 3)));
    assert.ok(
      triangles.some((t) => String(t) === "1,9,10"),
      "keep the known half of the cell",
    );
    assert.ok(
      !triangles.some((t) => String(t) === "0,9,1"),
      "omit the triangle touching no-data",
    );
    view.traverse((object) => object.geometry?.dispose());
  } finally {
    pyramid.dispose();
    globalThis.fetch = oldFetch;
    await flush();
  }
});

test("LOD keeps parent coverage until every replacement tile is ready", async () => {
  const oldFetch = globalThis.fetch,
    pending = new Map();
  // A flat 10 m tile: 20 steps at the corner, zero residual everywhere else.
  const residual = new Int16Array(81);
  residual[0] = 20;
  const zipped = gzipSync(new Uint8Array(residual.buffer));
  const bytes = zipped.buffer.slice(
    zipped.byteOffset,
    zipped.byteOffset + zipped.byteLength,
  );
  globalThis.fetch = (url, options) =>
    url.endsWith("/lowland.json")
      ? Promise.resolve(new Response(null, { status: 404 }))
      : url === "/test/0/0-0.h16.gz"
        ? Promise.resolve(new Response(bytes.slice(0)))
        : new Promise((resolve, reject) => {
            pending.set(url, resolve);
            options.signal.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          });
  const pyramid = new TerrainPyramid(manifest, (m) => m);
  try {
    await flush();
    const camera = new THREE.PerspectiveCamera(43, 1, 1, 10000);
    camera.position.set(0, 30, 50);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const root = pyramid.tile(0, 0, 0);
    pyramid.update(camera, 800, performance.now());
    assert.equal(root.view.visible, true);
    let entry = pending.entries().next().value;
    pending.delete(entry[0]);
    entry[1](new Response(bytes.slice(0)));
    await flush();
    pyramid.update(camera, 800, performance.now() + 200);
    assert.equal(
      root.view.visible,
      true,
      "partly loaded children must not remove parent",
    );
    while (pending.size) {
      const entries = [...pending];
      pending.clear();
      entries.forEach(([, resolve]) => resolve(new Response(bytes.slice(0))));
      await flush();
    }
    pyramid.update(camera, 800, performance.now() + 400);
    assert.equal(root.view.visible, false);
    assert.equal(
      [...pyramid.tiles.values()].filter((t) => t.view?.visible).length,
      4,
    );
  } finally {
    pyramid.dispose();
    globalThis.fetch = oldFetch;
    await flush();
  }
});

test("regional relief retains zero elevations and configured major land and seabed contours", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (_url, options) =>
    new Promise((_resolve, reject) =>
      options.signal.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      ),
    );
  const pyramid = new TerrainPyramid(
    {
      ...manifest,
      zeroIsNoData: false,
      minElevation: -4000,
      maxElevation: 4000,
      contourLevels: [-4000, -1000, 0, 1000, 3000],
    },
    (m) => m,
  );
  try {
    const heights = Float32Array.from(
      { length: 81 },
      (_, i) => ((i % 9) - 4) * 1000,
    );
    const view = pyramid.build(pyramid.tile(0, 0, 0), heights);
    const geometry = view.children[0].geometry;
    assert.ok(
      Array.from(geometry.index.array).includes(4),
      "sea-zero samples remain real geometry",
    );
    for (const [buckets, allowed] of [
      [
        [1, 3],
        [1000.8, 3000.8],
      ],
      [
        [2, 4],
        [-3999.2, -999.2],
      ],
    ]) {
      const lines = view.children.filter((c) =>
        buckets.includes(c.userData.contour),
      );
      assert.ok(
        lines.reduce((n, c) => n + c.geometry.attributes.position.count, 0) > 0,
        "configured contours exist",
      );
      for (const child of lines)
        for (let i = 0; i < child.geometry.attributes.position.count; i++)
          assert.ok(
            allowed.some(
              (h) =>
                Math.abs(child.geometry.attributes.position.getY(i) - h) <
                0.001,
            ),
          );
    }
    view.traverse((object) => object.geometry?.dispose());
  } finally {
    pyramid.dispose();
    globalThis.fetch = oldFetch;
  }
});

test("seabed contours remain visible through surface water and respect contour toggles and terrain occlusion", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (_url, options) =>
    new Promise((_resolve, reject) =>
      options.signal.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      ),
    );
  const pyramid = new TerrainPyramid(
    {
      ...manifest,
      zeroIsNoData: false,
      minElevation: -4000,
      maxElevation: 4000,
      contourLevels: [-4000, -1000, -500, 0, 500, 1000],
    },
    (m) => m,
  );
  try {
    const heights = Float32Array.from(
      { length: 81 },
      (_, i) => ((i % 9) - 4) * 1000,
    );
    const tile = pyramid.tile(0, 0, 0);
    tile.view = pyramid.build(tile, heights);
    pyramid.setOptions(true, false);
    const seabed = tile.view.children.filter((c) =>
      [2, 4].includes(c.userData.contour),
    );
    assert.ok(
      seabed.every((c) => c.visible),
      "surface mode still shows depth contours",
    );
    assert.ok(
      seabed.every(
        (c) =>
          c.renderOrder > 1 && c.material.depthTest && !c.material.depthWrite,
      ),
      "water cannot wash out the lines, while solid terrain can occlude them",
    );
    pyramid.setOptions(false, true);
    assert.ok(
      tile.view.children
        .filter(
          (c) => c.userData.contour !== undefined && c.userData.contour !== 0,
        )
        .every((c) => !c.visible),
    );
    assert.equal(
      tile.view.children.find((c) => c.userData.contour === 0).visible,
      true,
      "shoreline remains visible",
    );
    pyramid.setOptions(true, true);
    assert.ok(seabed.every((c) => c.visible));
    assert.ok(
      seabed.find((c) => c.userData.contour === 4).material.opacity >
        seabed.find((c) => c.userData.contour === 2).material.opacity,
      "major depth contours are emphasized",
    );
  } finally {
    pyramid.dispose();
    globalThis.fetch = oldFetch;
  }
});

test("lowland mask lifts only marked below-zero samples, at every LOD", () => {
  // 2 levels of 2-segment tiles: finest grid is 2*2^1+1 = 5 columns.
  const columns = 5,
    mask = new Uint8Array(columns * columns);
  mask[2 * columns + 2] = 1; // centre sample
  mask[4 * columns + 3] = 1; // finest-only sample
  const fine = new Float32Array(9).fill(-3);
  applyLowland(fine, mask, columns, { level: 1, x: 1, y: 1 }, 2, 1, 2);
  // Tile (1,1) starts at finest (2,2): its corner is the marked centre.
  assert.deepEqual([...fine], [2, -3, -3, -3, -3, -3, -3, 2, -3]);
  const coarse = new Float32Array(9).fill(-3);
  coarse[4] = 50; // land stays untouched
  applyLowland(coarse, mask, columns, { level: 0, x: 0, y: 0 }, 2, 1, 2);
  assert.deepEqual([...coarse], [-3, -3, -3, -3, 50, -3, -3, -3, -3]);
  const root = new Float32Array(9).fill(-3);
  mask[2 * columns + 2] = 1;
  applyLowland(root, mask, columns, { level: 0, x: 0, y: 0 }, 2, 1, 2);
  assert.equal(root[4], 2, "coarse tiles hit every 2nd finest sample");
});

test("height tiles decode wrapping residuals and match the Python encoder", async () => {
  // 2×2 grid [30000, -30000; 0, 0] steps: residuals -60000 and 60000 wrap in 16 bits.
  const residual = Int16Array.from([30000, -60000, -30000, 60000]);
  assert.deepEqual(
    [...decodeHeights(residual.buffer, 2, 0.5)],
    [15000, -15000, 0, 0],
  );
  assert.throws(() => decodeHeights(new ArrayBuffer(6), 2, 0.5), /size/);
  // A tile written by tools/height_tiles.py stays inside the manifest's range.
  const pack = new URL("../../content/terrains/taiwan-strait/", import.meta.url);
  const detail = JSON.parse(await readFile(new URL("detail/manifest.json", pack), "utf8"));
  const raw = gunzipSync(
    await readFile(new URL(`detail/${detail.revision}/0/0-0.h16.gz`, pack)),
  );
  const heights = decodeHeights(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
    detail.segments + 1,
    detail.heightStep,
  );
  const step = detail.heightStep;
  assert.ok(heights.every((h) => h >= detail.minElevation - step && h <= detail.maxElevation + step));
  assert.ok(heights.some((h) => h < -1000) && heights.some((h) => h > 1000), "sea and mountains both present");
});
