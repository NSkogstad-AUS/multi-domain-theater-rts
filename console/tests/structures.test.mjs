import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import * as THREE from "three";
import { transformWithEsbuild } from "vite";
import { setImmediate } from "node:timers/promises";
const source = await readFile(
  new URL("../src/scene/MapStructures.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "MapStructures.ts", {
  loader: "ts",
});
const { MapStructures, decodeStructures, decompressStructures } = await import(
  `data:text/javascript;base64,${Buffer.from(code.replace('from "three"', `from ${JSON.stringify(import.meta.resolve("three"))}`)).toString("base64")}`
);
function fixture(scale = 0.5) {
  const buffer = new ArrayBuffer(60),
    v = new DataView(buffer);
  [0x31534d54, 3, 3, 1, 0, 3, 0].forEach((n, i) => v.setUint32(i * 4, n, true));
  const positions = new Int16Array(buffer, 28, 9);
  positions.set([0, 0, 0, 20, 0, 0, 0, 0, -20]);
  new Uint32Array(buffer, 48, 3).set([0, 1, 2]);
  return {
    buffer,
    entry: {
      file: "0123456789abcdef.bin",
      sha256: createHash("sha256").update(new Uint8Array(buffer)).digest("hex"),
      bytes: 60,
      origin: [10000, 20000],
      scale,
      bounds: [10000, 0, -20010, 10010, 0, -20000],
      counts: { building: 1 },
    },
  };
}
const flush = async () => {
  for (let i = 0; i < 10; i++) await setImmediate();
};

test("day-mode urban ink recedes at regional scale and dark mode restores opaque materials", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 404 });
  const layer = new MapStructures({ id: "test" }, () => {});
  try {
    await flush();
    layer.setTheme(true);
    layer.eye.set(0, 200000, 0);
    layer.updateOpacity();
    const regional = layer.material.map((material) => material.opacity);
    assert.ok(
      regional[4] < 0.06,
      "built-up areas cannot become a speckled regional texture",
    );
    assert.ok(
      layer.material
        .slice(1)
        .every((material) => material.transparent && !material.depthWrite),
    );
    layer.eye.set(0, 10000, 0);
    layer.updateOpacity();
    assert.ok(
      layer.material
        .slice(1)
        .every((material, index) => material.opacity > regional[index + 1]),
      "detail becomes clearer on approach without replacing geometry",
    );
    assert.equal(
      layer.material[0].transparent,
      false,
      "buildings retain opaque, crisp roofs and walls",
    );
    assert.equal(layer.material[0].depthWrite, true);
    layer.setTheme(false);
    assert.ok(
      layer.material.every(
        (material) =>
          material.opacity === 1 &&
          !material.transparent &&
          material.depthWrite,
      ),
    );
  } finally {
    layer.dispose();
    globalThis.fetch = oldFetch;
  }
});

test("mapped meshes preserve local coordinates and reject invalid or truncated geometry", () => {
  const { buffer, entry } = fixture();
  const g = decodeStructures(buffer, entry);
  assert.equal(
    g.attributes.position.getX(1) * entry.scale + entry.origin[0],
    10010,
  );
  assert.equal(
    g.attributes.position.getZ(2) * entry.scale - entry.origin[1],
    -20010,
  );
  assert.equal(g.attributes.normal.getY(0), 1);
  assert.deepEqual(g.groups, [{ start: 0, count: 3, materialIndex: 0 }]);
  g.dispose();
  assert.throws(() => decodeStructures(buffer.slice(0, -1), entry), /length/);
  const bad = buffer.slice(0);
  new Uint32Array(bad, 48, 3)[0] = 999;
  assert.throws(() => decodeStructures(bad, entry), /index/);
  const badGroup = buffer.slice(0);
  new DataView(badGroup).setUint32(24, 9, true);
  assert.throws(() => decodeStructures(badGroup, entry), /material/);
});
test("regional views fetch only outlines; nearby city detail loads once and can be hidden and disposed", async () => {
  const oldFetch = globalThis.fetch;
  const requests = [];
  const { buffer, entry } = fixture();
  const manifest = {
    version: 1,
    revision: "0123456789abcdef",
    overview: { ...entry, file: "1111111111111111.bin" },
    tiles: [{ ...entry, id: "city" }],
    areas: [],
  };
  globalThis.fetch = async (url) => {
    requests.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => manifest,
      arrayBuffer: async () => buffer.slice(0),
    };
  };
  const errors = [];
  let invalidations = 0;
  const layer = new MapStructures(
    { id: "test" },
    () => invalidations++,
    (m) => errors.push(m),
  );
  try {
    await flush();
    const camera = new THREE.PerspectiveCamera(43, 1, 1, 6000000);
    camera.position.set(0, 1000000, 1000000);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    layer.update(camera, 800, 200, true);
    await flush();
    assert.equal(
      requests.filter((r) => r.endsWith(".bin")).length,
      1,
      "overview does not eagerly fetch buildings",
    );
    camera.position.set(10000, 10000, -10000);
    camera.lookAt(10000, 0, -20000);
    camera.updateMatrixWorld();
    layer.update(camera, 800, 400, true);
    await flush();
    assert.equal(requests.filter((r) => r.endsWith(".bin")).length, 2);
    layer.update(camera, 800, 600, true);
    await flush();
    assert.equal(requests.length, 3, "unchanged camera reuses loaded geometry");
    assert.ok(invalidations >= 3);
    assert.ok(
      layer.group.children.every((mesh) => mesh.geometry.index.count === 3),
    );
    layer.setVisible(false);
    assert.equal(layer.group.visible, false);
    layer.update(camera, 800, 900, true);
    assert.equal(requests.length, 3);
    assert.ok(errors.every((m) => !m));
  } finally {
    layer.dispose();
    globalThis.fetch = oldFetch;
  }
  assert.equal(layer.group.children.length, 0);
});

test("precompressed city geometry decodes losslessly with static and compression-aware hosts", async () => {
  const { buffer, entry } = fixture();
  const compressed = gzipSync(new Uint8Array(buffer));
  const input = compressed.buffer.slice(
    compressed.byteOffset,
    compressed.byteOffset + compressed.byteLength,
  );
  const packed = { ...entry, compression: "gzip" };
  const decoded = await decompressStructures(input, packed);
  assert.deepEqual(new Uint8Array(decoded), new Uint8Array(buffer));
  assert.equal(await decompressStructures(buffer, packed), buffer);
  const geometry = decodeStructures(decoded, packed);
  assert.equal(geometry.index.count, 3);
  geometry.dispose();
});

test("regional overview meshes decode 2 m integer coordinates", () => {
  const { buffer, entry } = fixture(2);
  const g = decodeStructures(buffer, entry);
  assert.equal(
    g.attributes.position.getX(1) * entry.scale + entry.origin[0],
    10040,
  );
  g.dispose();
  assert.throws(
    () => decodeStructures(buffer, { ...entry, scale: 3 }),
    /scale/,
  );
});

test("delta-coded TMS2 meshes decode to the same geometry as raw TMS1", () => {
  const { buffer, entry } = fixture();
  const raw = decodeStructures(buffer.slice(0), entry);
  const packed = buffer.slice(0),
    v = new DataView(packed);
  v.setUint32(0, 0x32534d54, true);
  // Writer's encoding: per-axis wrapping deltas, zigzag index deltas.
  const p = new Int16Array(packed, 28, 9);
  p.set([0, 0, 0, 20, 0, 0, -20, 0, -20]);
  new Uint32Array(packed, 48, 3).set([0, 2, 2]);
  const g = decodeStructures(packed, entry);
  assert.deepEqual(
    [...g.attributes.position.array],
    [...raw.attributes.position.array],
  );
  assert.deepEqual([...g.index.array], [...raw.index.array]);
  g.dispose();
  raw.dispose();
});

test("street-scale coverage keeps substantially more than 24 tiles visible within a byte budget", async () => {
  const oldFetch = globalThis.fetch;
  const { entry } = fixture();
  const tiles = Array.from({ length: 100 }, (_, i) => ({
    ...entry,
    id: String(i),
    origin: [i * 30, 0],
    bounds: [i * 30, 0, -10, i * 30 + 10, 20, 0],
  }));
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      version: 1,
      revision: "0123456789abcdef",
      overview: null,
      tiles,
      areas: [],
    }),
  });
  const layer = new MapStructures({ id: "test" }, () => {});
  try {
    await flush();
    layer.request = () => {};
    const camera = new THREE.PerspectiveCamera(43, 1.5, 1, 6000000);
    camera.position.set(1500, 30000, 1);
    camera.lookAt(1500, 0, 0);
    camera.updateMatrixWorld();
    layer.update(camera, 1000, 200, true);
    assert.equal(
      layer.tiles.filter((t) => t.wanted).length,
      100,
      "small roofs remain visible farther out without the old 24-tile cutoff",
    );
    layer.tiles.forEach((t) => (t.entry.bytes = 24 * 1024 * 1024));
    layer.update(camera, 1000, 400, true);
    assert.equal(
      layer.tiles.filter((t) => t.wanted).length,
      4,
      "dense geometry stays bounded by the 96 MiB visible budget",
    );
  } finally {
    layer.dispose();
    globalThis.fetch = oldFetch;
  }
});

test("supplemental buildings load beside the existing scenery with their own root and checksum", async () => {
  const oldFetch = globalThis.fetch;
  const { entry, buffer } = fixture();
  const requests = [],
    errors = [];
  const base = {
    version: 1,
    revision: "0123456789abcdef",
    overview: null,
    tiles: [entry],
    areas: [],
  };
  const extra = {
    ...base,
    revision: "1111111111111111",
    osmStructureRevision: base.revision,
    tiles: [{ ...entry, file: "2222222222222222.bin" }],
  };
  globalThis.fetch = async (url) => {
    requests.push(url);
    return {
      ok: true,
      json: async () => (url.includes("/buildings/") ? extra : base),
      arrayBuffer: async () => buffer.slice(0),
    };
  };
  const layer = new MapStructures(
    { id: "test", buildingManifest: "/terrains/test/buildings/manifest.json" },
    () => {},
    (e) => errors.push(e),
  );
  try {
    await flush();
    assert.equal(layer.tiles.length, 2);
    const camera = new THREE.PerspectiveCamera(43, 1, 1, 6000000);
    camera.position.set(10000, 10000, -10000);
    camera.lookAt(10000, 0, -20000);
    camera.updateMatrixWorld();
    layer.update(camera, 800, 200, true);
    await flush();
    assert.ok(
      requests.includes("/terrains/test/buildings/2222222222222222.bin"),
    );
    assert.ok(
      requests.includes("/terrains/test/structures/0123456789abcdef.bin"),
    );
    assert.equal(layer.group.children.length, 2);
    assert.ok(errors.every((e) => !e));
  } finally {
    layer.dispose();
    globalThis.fetch = oldFetch;
  }
});

test("stale extra footprints report a rebuild while preserving the existing scenery", async () => {
  const oldFetch = globalThis.fetch;
  const { entry } = fixture();
  const base = {
    version: 1,
    revision: "0123456789abcdef",
    overview: null,
    tiles: [entry],
    areas: [],
  };
  globalThis.fetch = async (url) => ({
    ok: true,
    json: async () =>
      url.includes("/buildings/")
        ? { ...base, osmStructureRevision: "1111111111111111" }
        : base,
  });
  const errors = [];
  const layer = new MapStructures(
    { id: "test", buildingManifest: "/terrains/test/buildings/manifest.json" },
    () => {},
    (e) => errors.push(e),
  );
  try {
    await flush();
    assert.equal(layer.tiles.length, 1);
    assert.ok(errors.some((e) => /rebuilding/.test(e)));
  } finally {
    layer.dispose();
    globalThis.fetch = oldFetch;
  }
});
