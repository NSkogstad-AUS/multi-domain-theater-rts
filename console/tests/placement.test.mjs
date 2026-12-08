import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [new URL("../src/simulation/placement.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { placementProblem, startAltitude } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

test("units start only in their own domain", () => {
  const ship = { domain: "surface", clearance: 9 };
  assert.equal(placementProblem(ship, -50), null);
  assert.match(placementProblem(ship, -4), /9 m deep/);
  assert.match(placementProblem({ domain: "ground", clearance: 1 }, -2), /land/);
  assert.equal(placementProblem({ domain: "ground", clearance: 1 }, 30), null);
  assert.match(placementProblem({ domain: "subsurface", clearance: 18 }, -20), /23 m/);
  assert.equal(placementProblem({ domain: "air", clearance: 150 }, 3000), null);
});

test("start altitude follows the platform", () => {
  assert.equal(startAltitude({ domain: "air", maxSpeed: 410 }), 6000);
  assert.equal(startAltitude({ domain: "air", maxSpeed: 80, dynamics: { airframe: "rotary" } }), 300);
  assert.equal(startAltitude({ domain: "subsurface" }), -100);
  assert.equal(startAltitude({ domain: "surface" }), 0);
});
