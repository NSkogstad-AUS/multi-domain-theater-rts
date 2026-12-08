import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [new URL("../src/simulation/orders.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { orderChoices } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

const def = (domain, extra = {}) => ({ domain, maxSpeed: 10, clearance: 5, dimensions: [10, 5, 5], ...extra });
const unit = (id, type, domain, status = "holding", extra = {}) => ({
  id, name: id, type, domain, status, team: "blue", position: [0, 0, domain === "air" ? 1000 : 0], ...extra,
});
const world = {
  definitions: {
    jet: def("air"), ship: def("surface"), tank: def("ground"), lha: def("surface", { cargo: 4 }),
    carrier: def("surface", { dimensions: [305, 70, 60] }),
  },
  facilities: [
    { id: "field", name: "Field", kind: "airfield", class: "Air base", position: [20000, 0, 0], slots: 2, maxLength: 80, depth: 0 },
    { id: "cove", name: "Cove", kind: "port", class: "Fishing harbour", position: [-20000, 0, 0], slots: 6, maxLength: 60, depth: 15 },
  ],
  assets: [unit("L", "lha", "surface")],
};
const place = (id) => ({ kind: "place", id, name: id, position: [500, 600, 0] });
const labels = (m) => m.choices.map((c) => [c.label, c.disabled ?? null]);
const actions = (c) => c.orders.map(([a]) => a);

test("open map is a single move; aircraft orbit there", () => {
  const m = orderChoices(world, unit("J", "jet", "air"), { kind: "point", east: 1, north: 2 });
  assert.equal(m.title, "Map point");
  assert.deepEqual(labels(m), [["Orbit here", null]]);
  assert.deepEqual(m.choices[0].orders[0][1].points, [[1, 2, 1000]]);
  const landed = orderChoices(world, unit("J", "jet", "air", "landed"), { kind: "point", east: 1, north: 2 });
  assert.deepEqual(actions(landed.choices[0]), ["takeoff", "route"]);
});

test("bases offer land or dock beside the move, with reasons when they cannot", () => {
  assert.deepEqual(labels(orderChoices(world, unit("J", "jet", "air"), place("field"))), [
    ["Land at Field", null], ["Orbit over field", null],
  ]);
  // A click near a base counts as the base.
  assert.equal(orderChoices(world, unit("J", "jet", "air"), { kind: "point", east: 21000, north: 0 }).title, "Field");
  // A harbour is not an airfield: aircraft can only orbit it.
  assert.deepEqual(labels(orderChoices(world, unit("J", "jet", "air"), place("cove"))), [["Orbit over cove", null]]);
  assert.deepEqual(labels(orderChoices(world, unit("CV", "carrier", "surface"), place("cove"))), [
    ["Dock at Cove", "Too small: takes up to 60 m"], ["Move to cove", null],
  ]);
  const docked = orderChoices(world, unit("S", "ship", "surface", "docked"), place("town"));
  assert.deepEqual(actions(docked.choices[0]), ["undock", "route"]);
});

test("ground units embark on friendly transports but cannot drive to ships", () => {
  const m = orderChoices(world, unit("T", "tank", "ground"), { kind: "asset", id: "L" });
  assert.deepEqual(labels(m), [["Embark on L", null]]);
  assert.deepEqual(m.choices[0].orders, [["embark", { id: "T", carrier: "L" }]]);
  assert.deepEqual(
    orderChoices({ ...world, definitions: { ...world.definitions, tank: def("ground", { maxSpeed: 0 }) } }, unit("T", "tank", "ground"), place("x")).choices,
    [],
  );
});
