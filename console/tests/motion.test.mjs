import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { transformWithEsbuild } from "vite";

const source = await readFile(
  new URL("../src/simulation/types.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "types.ts", {
  loader: "ts",
});
const { applyMotion } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);

const world = {
  type: "world",
  run_id: "r:1",
  static_id: "r:1:3:0",
  state_id: "r:1:3:0:10",
  tick: 10,
  time: 0.2,
  scenario: { id: "s" },
  assets: [
    {
      id: "A",
      name: "Alpha",
      route: [[0, 0, 0]],
      position: [0, 0, 100],
      speed: 50,
    },
  ],
};

test("motion rows update per-tick fields and keep static content", () => {
  const next = applyMotion(world, {
    type: "motion",
    run_id: "r:1",
    static_id: "r:1:3:0",
    state_id: "r:1:3:0:15",
    tick: 15,
    time: 0.3,
    fields: ["position", "speed", "status"],
    assets: [[[5, 0, 101], 51, "orbiting"]],
  });
  assert.deepEqual(next.assets[0].position, [5, 0, 101]);
  assert.equal(next.assets[0].speed, 51);
  assert.equal(next.assets[0].status, "orbiting");
  assert.equal(next.assets[0].name, "Alpha");
  assert.equal(next.assets[0].route, world.assets[0].route);
  assert.equal(next.scenario, world.scenario);
  assert.equal(next.tick, 15);
  assert.equal(next.type, "world");
});

test("motion for another full frame is ignored", () => {
  const stale = {
    type: "motion",
    static_id: "r:1:4:0",
    fields: [],
    assets: [[]],
  };
  assert.equal(applyMotion(world, stale), null);
  assert.equal(
    applyMotion(world, { ...stale, static_id: world.static_id, assets: [] }),
    null,
  );
});
