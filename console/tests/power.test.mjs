import assert from "node:assert/strict";
import test from "node:test";
import {
  readFile,
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transformWithEsbuild } from "vite";
import { copyRuntimeContent } from "../tooling/runtimeContent.mjs";

const source = await readFile(
  new URL("../src/scene/RenderLoop.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "RenderLoop.ts", {
  loader: "ts",
});
const { RenderLoop } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);
const types = await readFile(
  new URL("../src/simulation/types.ts", import.meta.url),
  "utf8",
);
const typesCode = (
  await transformWithEsbuild(types, "types.ts", { loader: "ts" })
).code;
const { worldStateKey } = await import(
  `data:text/javascript;base64,${Buffer.from(typesCode).toString("base64")}`
);

test("freshness heartbeats do not redraw paused worlds, while edits and replay boundaries still do", () => {
  const first = {
    run_id: "one",
    seq: 1,
    sent_at: 100,
    sensor_time: 100,
    tick: 0,
    assets: [{ id: "A", cruiseSpeed: 2 }],
  };
  const heartbeat = { ...first, seq: 2, sent_at: 101, sensor_time: 101 };
  assert.equal(worldStateKey(first), worldStateKey(heartbeat));
  assert.notEqual(
    worldStateKey(first),
    worldStateKey({ ...heartbeat, assets: [{ id: "A", cruiseSpeed: 3 }] }),
  );
  assert.notEqual(
    worldStateKey(first),
    worldStateKey({ ...heartbeat, tick: 1 }),
  );
  assert.notEqual(
    worldStateKey(first),
    worldStateKey({ ...heartbeat, run_id: "replay" }),
  );
  const token = { ...first, state_id: "state-1" };
  assert.equal(
    worldStateKey(token),
    worldStateKey({ ...heartbeat, state_id: "state-1" }),
  );
  assert.notEqual(
    worldStateKey(token),
    worldStateKey({ ...token, state_id: "state-2" }),
  );
});

function clock(draw) {
  const document = new EventTarget(),
    pending = new Map();
  document.visibilityState = "visible";
  let id = 0,
    idle = 0;
  const loop = new RenderLoop(draw, () => idle++, {
    document,
    requestAnimationFrame(callback) {
      pending.set(++id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      pending.delete(id);
    },
  });
  return {
    loop,
    pending,
    document,
    idle: () => idle,
    advance(now) {
      const callbacks = [...pending.values()];
      pending.clear();
      callbacks.forEach((callback) => callback(now));
    },
  };
}

test("rendering coalesces changes and stops scheduling when the view is idle", () => {
  let draws = 0;
  const c = clock(() => {
    draws++;
    return false;
  });
  for (let i = 0; i < 20; i++) c.loop.invalidate();
  assert.equal(c.pending.size, 1);
  c.advance(0);
  assert.equal(draws, 1);
  assert.equal(c.pending.size, 0);
  for (let time = 16; time <= 1000; time += 16) c.advance(time);
  assert.equal(
    draws,
    1,
    "an unchanged paused view must consume no more GPU frames",
  );
  c.loop.invalidate();
  c.advance(1010);
  assert.equal(draws, 2, "new input must wake an idle view");
  c.loop.dispose();
});

test("active rendering is capped near 60 fps and hidden tabs stop immediately", () => {
  let draws = 0;
  const c = clock(() => {
    draws++;
    return true;
  });
  c.loop.invalidate();
  for (let frame = 0; frame < 240; frame++) c.advance((frame * 1000) / 240);
  assert.ok(
    draws >= 58 && draws <= 61,
    `expected ~60 draws on a 240 Hz display; got ${draws}`,
  );
  c.document.visibilityState = "hidden";
  c.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(c.pending.size, 0);
  const previous = draws;
  c.loop.invalidate();
  c.advance(1100);
  assert.equal(draws, previous);
  c.document.visibilityState = "visible";
  c.document.dispatchEvent(new Event("visibilitychange"));
  c.advance(1200);
  assert.equal(draws, previous + 1);
  c.loop.dispose();
  c.loop.invalidate();
  assert.equal(c.pending.size, 0);
});

test("an invalidation during a draw is retained for asynchronously arriving terrain", () => {
  let draws = 0;
  const c = clock(() => {
    if (++draws === 1) c.loop.invalidate();
    return false;
  });
  c.loop.invalidate();
  c.advance(0);
  c.advance(20);
  assert.equal(draws, 2);
  assert.equal(c.pending.size, 0);
  c.loop.dispose();
});

test("web builds retain runtime terrain bytes and attribution while excluding import archives", async () => {
  const folder = await mkdtemp(join(tmpdir(), "theater-runtime-"));
  const source = join(folder, "content"),
    output = join(folder, "dist");
  const revision = "0123456789abcdef",
    root = join(source, "terrains/test");
  const fixture = async (name, bytes) => {
    const path = join(source, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, bytes);
  };
  try {
    await fixture("assets/platform.json", "{}");
    await fixture("scenarios/test.json", "{}");
    await fixture(
      "terrains/test/metadata.json",
      JSON.stringify({
        heightfield: "/terrains/test/elevation.f32",
        detailManifest: "/terrains/test/detail/manifest.json",
        detailRevision: revision,
      }),
    );
    await fixture("terrains/test/elevation.f32", Buffer.from([1, 2, 3, 4]));
    await fixture("terrains/test/ATTRIBUTION.md", "Source attribution");
    await fixture("terrains/test/roads.json", '{"parts":["roads-0.bin"]}');
    await fixture("terrains/test/roads-0.bin", Buffer.from([1, 4, 7, 9]));
    await fixture(
      "terrains/test/roads.bin",
      "unpackaged authoring intermediate",
    );
    await fixture(
      `terrains/test/detail/${revision}/0/0-0.h16.gz`,
      Buffer.from([5, 6, 7, 8]),
    );
    await fixture("terrains/test/detail/manifest.json", "{}");
    await fixture("terrains/test/land-source/receipt.json", "{}");
    await fixture("terrains/test/land-source/source.tif", "archive");
    await fixture("terrains/test/land.f32", "import intermediate");
    await fixture(
      "terrains/test/structures/manifest.json",
      JSON.stringify({ overview: null, tiles: [{ file: `${revision}.bin` }] }),
    );
    await fixture(
      `terrains/test/structures/${revision}.bin`,
      Buffer.from([9, 8, 7, 6]),
    );
    await fixture(
      "terrains/test/structures/sources.json",
      '{"license":"ODbL-1.0"}',
    );
    await fixture(
      "terrains/test/structures/ATTRIBUTION.md",
      "© OpenStreetMap contributors",
    );
    await fixture("terrains/test/structures/old.bin", "obsolete city revision");
    await fixture(
      "terrains/test/buildings/manifest.json",
      JSON.stringify({
        tiles: [{ file: `${revision}.bin` }],
        overviews: [],
        overview: null,
      }),
    );
    await fixture(
      `terrains/test/buildings/${revision}.bin`,
      Buffer.from([4, 6, 8]),
    );
    await fixture(
      "terrains/test/buildings/sources.json",
      '{"license":"ODbL-1.0"}',
    );
    await fixture(
      "terrains/test/buildings/ATTRIBUTION.md",
      "Overture building attribution",
    );
    await fixture(
      "terrains/test/buildings/old.bin",
      "obsolete building revision",
    );
    await fixture(
      "terrains/test/clouds-test/manifest.json",
      JSON.stringify({
        frames: [{ file: "20260601T0600.png" }],
      }),
    );
    await fixture(
      "terrains/test/clouds-test/20260601T0600.png",
      Buffer.from([1, 3, 5, 7]),
    );
    await fixture("terrains/test/clouds-test/full-disk.nc", "import source");
    await fixture(
      "terrains/test/clouds-test/20260601T0600.json",
      "import receipt",
    );
    await fixture("terrains/test/bathymetry-50m.asc", "raw source");
    await fixture(
      "terrains/test/detail/old/0/0-0.h16.gz",
      "obsolete detail revision",
    );
    copyRuntimeContent(source, output);
    for (const file of [
      "assets/platform.json",
      "scenarios/test.json",
      "terrains/test/elevation.f32",
      "terrains/test/ATTRIBUTION.md",
      "terrains/test/roads.json",
      "terrains/test/roads-0.bin",
      `terrains/test/detail/${revision}/0/0-0.h16.gz`,
      "terrains/test/detail/manifest.json",
      "terrains/test/land-source/receipt.json",
      "terrains/test/structures/manifest.json",
      `terrains/test/structures/${revision}.bin`,
      "terrains/test/structures/sources.json",
      "terrains/test/structures/ATTRIBUTION.md",
      "terrains/test/buildings/manifest.json",
      `terrains/test/buildings/${revision}.bin`,
      "terrains/test/buildings/sources.json",
      "terrains/test/buildings/ATTRIBUTION.md",
      "terrains/test/clouds-test/manifest.json",
      "terrains/test/clouds-test/20260601T0600.png",
    ])
      assert.deepEqual(
        await readFile(join(output, file)),
        await readFile(join(source, file)),
      );
    for (const file of [
      "land-source/source.tif",
      "land.f32",
      "roads.bin",
      "bathymetry-50m.asc",
      "detail/old/0/0-0.h16.gz",
      "structures/old.bin",
      "buildings/old.bin",
      "clouds-test/full-disk.nc",
      "clouds-test/20260601T0600.json",
    ])
      await assert.rejects(access(join(output, "terrains/test", file)), {
        code: "ENOENT",
      });
    assert.equal(
      (await readFile(join(root, "land-source/source.tif"))).toString(),
      "archive",
      "authoring sources remain intact",
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
