import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents:
      'export * from "./simulation/RadarVisuals"; export * from "./scene/RadarVolume"; export * from "./scene/FriendlyRadarRings"; export { radarFloor } from "./scene/MilSymbol";',
    loader: "ts",
    resolveDir: new URL("../src/", import.meta.url).pathname,
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const {
  RADAR_PREVIEWS,
  GENERIC_RADAR_PREVIEW,
  radarPreviewFor,
  radarPreviewMatches,
  radarDrawingRange,
  RadarVolume,
  radarFloor,
  createFriendlyRadarRings,
  friendlyRadarEnvelope,
} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);
const known = {
  name: "Reported station",
  radar: {
    models: [
      { id: "hr-3000", status: "conflicting" },
      { id: "fps-117", status: "conflicting" },
    ],
  },
};

test("persistent blue rings include reported and unknown stations without drawing unresolved fixed-array sectors", async () => {
  const catalogue = JSON.parse(
    await readFile(
      new URL(
        "../../content/terrains/taiwan-strait/radar-sites.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const places = catalogue.sites.map((s) => ({
    ...s,
    kind: "military-site",
    position: [0, 0, 0],
    radar: { models: s.modelReports.map((r) => ({ ...r, id: r.model })) },
  }));
  const group = createFriendlyRadarRings(
    places,
    () => -100,
    (m) => m,
  );
  assert.equal(
    group.children.length,
    13,
    "all stations except Leshan's unresolved fixed array",
  );
  assert.equal(group.children.filter((r) => r.userData.assumed).length, 5);
  assert.equal(group.children.filter((r) => r.userData.conflicting).length, 1);
  assert.ok(
    group.children.find((r) => r.userData.stationId === "osm:way/495122312"),
    "Xiyu has a persistent ring",
  );
  assert.equal(
    friendlyRadarEnvelope(places.find((p) => p.name.startsWith("Leshan"))),
    null,
  );
  assert.equal(friendlyRadarEnvelope({ ...places[0], radar: undefined }), null);
  const disputed = friendlyRadarEnvelope(
    places.find((p) => p.name === "Songshan Radar Station"),
  );
  assert.equal(
    disputed.range,
    350000,
    "conflicting reports use the largest historical range limit",
  );
  for (const ring of group.children) {
    assert.ok(ring.material.color.b > ring.material.color.r);
    assert.equal(
      ring.material.isLineDashedMaterial === true,
      ring.userData.assumed || ring.userData.conflicting,
    );
    const xyz = ring.geometry.attributes.position.array;
    assert.ok(Array.from(xyz).every(Number.isFinite));
    assert.deepEqual(
      Array.from(xyz.slice(0, 3)),
      Array.from(xyz.slice(-3)),
      "ring closes",
    );
    for (let i = 0; i < xyz.length; i += 3) {
      assert.equal(xyz[i + 1], 25, "water ring is lifted above the surface");
      assert.ok(
        Math.abs(Math.hypot(xyz[i], xyz[i + 2]) - ring.userData.range) < 0.1,
        "every bearing reaches the full dome radius, beyond the low-flyer horizon",
      );
    }
    ring.geometry.dispose();
    ring.material.dispose();
  }
});

test("blue rings retain full radius over high terrain and follow the selected alternative model", () => {
  const place = { ...known, kind: "military-site", position: [0, 0, 0] };
  const preview = RADAR_PREVIEWS.find((p) => p.id === "hr-3000");
  const group = createFriendlyRadarRings(
    [place],
    () => 3000,
    (m) => m,
    { place, model: preview },
  );
  const ring = group.children[0];
  assert.equal(ring.userData.range, preview.range);
  const xyz = ring.geometry.attributes.position.array;
  assert.equal(xyz.length, 180 * 2 * 3, "all bearings survive over land");
  for (let i = 0; i < xyz.length; i += 3) {
    assert.ok(Math.abs(Math.hypot(xyz[i], xyz[i + 2]) - preview.range) < 0.1);
    assert.equal(xyz[i + 1], 3025);
  }
  ring.geometry.dispose();
  ring.material.dispose();
});

test("station previews require a matching model report and clear with the selection", () => {
  assert.equal(radarPreviewFor(null, "fps-117"), null);
  assert.equal(
    radarPreviewFor({ name: "Unknown", radar: { models: [] } }, "fps-117"),
    null,
  );
  assert.equal(radarPreviewFor(known, "tps-117"), null);
  assert.equal(radarPreviewFor(known, null), null);
  assert.equal(radarPreviewFor(known, "hr-3000").id, "hr-3000");
  assert.equal(radarPreviewFor(known, "fps-117").id, "fps-117");
});

test("all five unverified stations, including Xiyu, have an explicitly assumed dome without an equipment assignment", async () => {
  const catalogue = JSON.parse(
    await readFile(
      new URL(
        "../../content/terrains/taiwan-strait/radar-sites.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const unknown = catalogue.sites.filter((s) => !s.modelReports.length);
  assert.equal(unknown.length, 5);
  assert.ok(unknown.some((s) => s.name === "Xiyu Radar Station"));
  for (const station of unknown) {
    const place = { ...station, radar: { models: [] } };
    const preview = radarPreviewFor(place, null);
    assert.equal(preview, GENERIC_RADAR_PREVIEW);
    assert.equal(preview.assumed, true);
    assert.equal(preview.rotating, true);
    assert.equal(preview.photo, undefined);
    assert.equal(radarPreviewMatches(place, preview), true);
    assert.deepEqual(
      place.radar.models,
      [],
      "preview does not assign equipment",
    );
  }
  assert.equal(radarPreviewMatches(known, GENERIC_RADAR_PREVIEW), false);
  assert.equal(
    radarPreviewMatches({ name: "Other location" }, GENERIC_RADAR_PREVIEW),
    false,
  );
  assert.equal(radarPreviewFor(null, null), null);
});

test("fixed-array previews bound sampling to the theater and never rotate", () => {
  const fixed = RADAR_PREVIEWS.find((p) => p.id === "fps-115");
  assert.ok(radarDrawingRange(fixed, 300000) < fixed.range);
  const data = radarFloor(() => 20, 0, 0, 36, 1000, 5000);
  const fixedVolume = new RadarVolume(0, 0, data, (m) => m, 10000, {
    color: "#6799d5",
    rotating: false,
    dome: false,
  });
  fixedVolume.update(4, true);
  assert.equal(fixedVolume.rotating, false);
  assert.equal(fixedVolume.group.children[1].visible, false);
  assert.equal(fixedVolume.group.children[3].visible, false);
  const rotating = new RadarVolume(0, 0, data, (m) => m, 10000, {
    color: "#6799d5",
  });
  rotating.update(4, true);
  assert.equal(rotating.group.children[3].visible, true);
  rotating.update(4, false);
  assert.equal(rotating.group.children[3].visible, false);
  for (const volume of [fixedVolume, rotating]) {
    for (const child of volume.group.children) {
      assert.ok(
        Array.from(child.geometry.attributes.position.array).every(
          Number.isFinite,
        ),
      );
      child.geometry.dispose();
      child.material.dispose();
    }
  }
});

test("friendly and hostile sweep shaders use separate cached programs and colours", () => {
  const data = radarFloor(() => 0, 0, 0, 36, 1000, 5000);
  const blue = new RadarVolume(0, 0, data, (m) => m, 10000, {
    color: "#6799d5",
  });
  const red = new RadarVolume(0, 0, data, (m) => m, 10000);
  assert.notEqual(
    blue.group.children[0].material.customProgramCacheKey(),
    red.group.children[0].material.customProgramCacheKey(),
  );
  const rgb = blue.group.children[0].geometry.attributes.color.array;
  assert.ok(rgb[2] > rgb[0], "friendly envelope is blue");
  for (const v of [blue, red])
    for (const c of v.group.children) {
      c.geometry.dispose();
      c.material.dispose();
    }
});

test("local equipment photographs retain attribution, licensing and integrity receipts", async () => {
  const sources = JSON.parse(
    await readFile(
      new URL("../public/radars/sources.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(Object.keys(sources).length, 4);
  for (const [id, source] of Object.entries(sources)) {
    assert.ok(RADAR_PREVIEWS.some((p) => p.id === id));
    assert.ok(
      source.author &&
        source.license &&
        source.licenseUrl.startsWith("https://"),
    );
    assert.ok(
      source.source.startsWith("https://commons.wikimedia.org/wiki/File:"),
    );
    const file = await readFile(
      new URL(`../public${source.src}`, import.meta.url),
    );
    assert.equal(
      createHash("sha256").update(file).digest("hex"),
      source.sha256,
    );
    assert.equal(file[0], 255);
    assert.equal(file[1], 216);
  }
  assert.equal(RADAR_PREVIEWS.find((p) => p.id === "tps-117").photo, undefined);
  assert.equal(
    RADAR_PREVIEWS.find((p) => p.id === "ge-592-v1").photo,
    undefined,
  );
});
