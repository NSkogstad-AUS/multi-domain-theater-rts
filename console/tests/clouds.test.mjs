import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import * as THREE from "three";

const { outputFiles } = await build({
  stdin: {
    contents: 'export * from "./CloudData"; export * from "./CloudLayer";',
    resolveDir: new URL("../src/scene/", import.meta.url).pathname,
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  plugins: [
    {
      name: "three",
      setup(b) {
        b.onResolve({ filter: /^three$/ }, () => ({
          path: import.meta.resolve("three"),
          external: true,
        }));
      },
    },
  ],
});
const { cloudFramePair, cloudObservationLabel, validateCloudData, CloudLayer } =
  await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
  );
const terrain = {
  id: "test",
  widthMeters: 1e6,
  heightMeters: 1e6,
  center: { latitude: 23.8, longitude: 120.35 },
};
const frame = (hour) => ({
  time: `2026-06-01T${hour}:00:00Z`,
  file: `20260601T${hour}00.png`,
  scanStart: `2026-06-01T${hour}:00:21Z`,
  scanEnd: `2026-06-01T${hour}:09:40Z`,
  validPercent: 99,
});
const data = {
  schemaVersion: 1,
  source: "JMA / NOAA",
  encoding: "rgba8-optical-depth-height16-validity",
  rowOrder: "north-to-south",
  width: 512,
  height: 512,
  ...terrain,
  heightMaxMeters: 20000,
  opticalDepthMax: 20,
  intervalSeconds: 3600,
  nativeResolutionMetersAtNadir: 2000,
  validUntil: "2026-06-01T08:09:40Z",
  frames: [frame("06"), frame("07"), frame("08")],
};
const at = (s) => Date.parse(`2026-06-01T${s}Z`);

test("satellite frame selection follows UTC, including reverse seeks and window boundaries", () => {
  assert.deepEqual(cloudFramePair(data, at("06:00:00")), {
    a: 0,
    b: 1,
    blend: 0,
  });
  assert.deepEqual(cloudFramePair(data, at("07:30:00")), {
    a: 1,
    b: 2,
    blend: 0.5,
  });
  assert.deepEqual(cloudFramePair(data, at("06:15:00")), {
    a: 0,
    b: 1,
    blend: 0.25,
  });
  assert.deepEqual(cloudFramePair(data, at("08:09:40")), {
    a: 2,
    b: 2,
    blend: 0,
  });
  assert.equal(cloudFramePair(data, at("05:59:59")), null);
  assert.equal(cloudFramePair(data, at("08:09:41")), null);
  const gap = { ...data, frames: [frame("06"), frame("08")] };
  assert.deepEqual(cloudFramePair(gap, at("06:00:00")), {
    a: 0,
    b: 1,
    blend: 0,
  });
  assert.equal(cloudFramePair(gap, at("07:00:00")), null);
});

test("packs reject incorrect geography, paths, scan times and observation windows", () => {
  assert.equal(validateCloudData(data, terrain), data);
  for (const bad of [
    { ...data, center: { ...terrain.center, longitude: 0 } },
    { ...data, width: 4096 },
    { ...data, frames: [{ ...frame("06"), file: "../escape.png" }] },
    { ...data, frames: [frame("08"), frame("06")] },
    { ...data, frames: [{ ...frame("06"), scanEnd: "2026-06-01T07:30:00Z" }] },
    { ...data, validUntil: "2026-06-02T00:00:00Z" },
  ])
    assert.throws(() => validateCloudData(bad, terrain));
  assert.match(
    cloudObservationLabel(data, 0, 1, 0.5),
    /interpolated.*retrieval gaps hidden/,
  );
  assert.doesNotMatch(cloudObservationLabel(data, 0, 0, 0), /interpolated/);
});

test("the shipped Taiwan cloud sequence is complete, georeferenced and usable offline", async () => {
  const content = new URL("../../content/", import.meta.url);
  const scenario = JSON.parse(
    await readFile(new URL("scenarios/taiwan-strait.json", content), "utf8"),
  );
  const metadata = JSON.parse(
    await readFile(
      new URL("terrains/taiwan-strait/metadata.json", content),
      "utf8",
    ),
  );
  const manifestUrl = new URL(
    scenario.environment.source.clouds.slice(1),
    content,
  );
  const manifest = validateCloudData(
    JSON.parse(await readFile(manifestUrl, "utf8")),
    metadata,
  );
  assert.equal(manifest.frames.length, 25);
  assert.equal(manifest.frames[0].time, scenario.startTimeUTC);
  assert.equal(manifest.frames.at(-1).time, "2026-06-02T06:00:00Z");
  for (const frame of manifest.frames) {
    const image = await readFile(new URL(frame.file, manifestUrl));
    assert.deepEqual(
      image.subarray(0, 8),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    assert.equal(image.readUInt32BE(16), manifest.width);
    assert.equal(image.readUInt32BE(20), manifest.height);
    assert.match(
      frame.sources.CMSK,
      /^https:\/\/noaa-himawari9\.s3\.amazonaws\.com\//,
    );
    assert.match(
      frame.sources.CHGT,
      /^https:\/\/noaa-himawari9\.s3\.amazonaws\.com\//,
    );
  }
});

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise(setImmediate);
};
test("cloud loading wakes a paused view and clears old imagery on scenario changes", async () => {
  const originalFetch = globalThis.fetch,
    originalLoad = THREE.TextureLoader.prototype.loadAsync;
  const updates = [],
    disposed = [];
  globalThis.fetch = async () => ({ ok: true, json: async () => data });
  THREE.TextureLoader.prototype.loadAsync = async () => {
    const texture = new THREE.DataTexture(new Uint8Array(4), 512, 512);
    texture.addEventListener("dispose", () => disposed.push(texture));
    return texture;
  };
  const clouds = new CloudLayer(terrain, 5e5, 1, (s) => updates.push(s));
  const scenario = {
    startTimeUTC: "2026-06-01T06:00:00Z",
    environment: {
      source: { clouds: "/terrains/test/clouds-pack/manifest.json" },
    },
  };
  try {
    clouds.setScenario({ startTimeUTC: scenario.startTimeUTC });
    assert.match(updates.at(-1), /No satellite/);
    clouds.setScenario(scenario);
    clouds.show(true);
    await flush();
    assert.equal(clouds.object.children[0].visible, true);
    const { position, uv } = clouds.object.children[0].geometry.attributes;
    assert.equal(uv.getY(0), 1);
    assert.equal(
      position.getZ(0),
      -terrain.heightMeters / 2,
      "north of the image stays north on the map",
    );
    assert.match(updates.at(-1), /2026-06-01 06:00Z/);
    const count = updates.length;
    assert.equal(
      clouds.update(0),
      false,
      "paused simulation does not keep redrawing clouds",
    );
    assert.equal(updates.length, count);
    clouds.update(1800);
    assert.match(updates.at(-1), /interpolated/);
    clouds.update(3600 * 48);
    assert.equal(clouds.object.children[0].visible, false);
    assert.match(updates.at(-1), /No satellite.*time/);
    clouds.update(0);
    assert.equal(clouds.object.children[0].visible, true);
    clouds.setScenario({ startTimeUTC: scenario.startTimeUTC });
    assert.equal(clouds.object.children[0].visible, false);
    assert.ok(disposed.length >= 2);
  } finally {
    clouds.dispose();
    globalThis.fetch = originalFetch;
    THREE.TextureLoader.prototype.loadAsync = originalLoad;
  }
});

test("failed image loads report unavailable and never show the previous time's clouds", async () => {
  const originalFetch = globalThis.fetch,
    originalLoad = THREE.TextureLoader.prototype.loadAsync;
  const updates = [];
  globalThis.fetch = async () => ({ ok: true, json: async () => data });
  THREE.TextureLoader.prototype.loadAsync = async () => {
    throw new Error("404");
  };
  const clouds = new CloudLayer(terrain, 5e5, 1, (s) => updates.push(s));
  try {
    clouds.setScenario({
      startTimeUTC: "2026-06-01T06:00:00Z",
      environment: {
        source: { clouds: "/terrains/test/clouds-pack/manifest.json" },
      },
    });
    clouds.show(true);
    await flush();
    assert.equal(clouds.object.children[0].visible, false);
    assert.match(updates.at(-1), /image unavailable/);
  } finally {
    clouds.dispose();
    globalThis.fetch = originalFetch;
    THREE.TextureLoader.prototype.loadAsync = originalLoad;
  }
});
