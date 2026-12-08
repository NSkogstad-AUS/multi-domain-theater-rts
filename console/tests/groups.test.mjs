import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const load = async (file) => {
  const { outputFiles } = await build({
    entryPoints: [new URL(`../src/simulation/${file}`, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);
};
const groups = await load("groups.ts");
const types = await load("types.ts");

test("a group keeps its formation on a new route", () => {
  const members = [
    { id: "A", domain: "surface", position: [0, 0, 0] },
    { id: "B", domain: "air", position: [2000, 1000, 6000] },
  ];
  // Centre is [1000, 500]: A sits 1 km west and 0.5 km south of it.
  assert.deepEqual(groups.formationRoutes(members, [[10000, 0]]), [
    { id: "A", points: [[9000, -500, 0]] },
    { id: "B", points: [[11000, 500, 6000]] },
  ]);
});

test("range and bearing are true-north planar", () => {
  const east = groups.rangeBearing([0, 0], [3000, 0]);
  assert.equal(east.distance, 3000);
  assert.equal(east.bearing, 90);
  assert.equal(groups.rangeBearing([0, 0], [0, -5]).bearing, 180);
  assert.equal(groups.pathLength([[0, 0], [3000, 0], [3000, 4000]]), 7000);
  assert.equal(groups.formatDuration(3900), "1 h 05 min");
});

test("group names count up past ones in use", () => {
  assert.equal(groups.nextGroupName("CSG", [{ group: "CSG 1" }, {}]), "CSG 2");
});

test("templates use platform types from the library", async () => {
  const { readdirSync } = await import("node:fs");
  const ids = new Set(
    readdirSync(new URL("../../content/assets", import.meta.url)).map((f) => f.replace(/\.json$/, "")),
  );
  for (const t of groups.GROUP_TEMPLATES)
    for (const m of t.members) assert.ok(ids.has(m.type), `${t.id}: ${m.type}`);
});

test("a side sees its own and neutral units, and contacts", () => {
  const red = { team: "red", detected: 0 };
  assert.equal(types.visibleTo(red, "all"), true);
  assert.equal(types.visibleTo(red, "red"), true);
  assert.equal(types.visibleTo(red, "blue"), false);
  assert.equal(types.visibleTo({ team: "red", detected: 1 }, "blue"), true);
  assert.equal(types.visibleTo({ team: "neutral" }, "red"), true);
});
