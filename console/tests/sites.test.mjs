import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildSites } from "../tooling/build-sites.mjs";

test("sites.json matches the console's radar and threat rules", async () => {
  const built = await buildSites();
  const file = await readFile(
    new URL("../../content/terrains/taiwan-strait/sites.json", import.meta.url),
    "utf8",
  );
  assert.equal(file, built, "run: node tooling/build-sites.mjs");
  const { sites } = JSON.parse(built);
  assert.ok(sites.some((s) => s.team === "blue" && s.radar > 0));
  assert.ok(sites.some((s) => s.team === "red" && s.weapon?.kind === "sam"));
  assert.ok(
    sites.some((s) => s.team === "red" && s.weapon?.kind === "anti-ship"),
  );
});
