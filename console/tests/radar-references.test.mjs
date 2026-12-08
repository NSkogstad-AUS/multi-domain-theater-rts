import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import * as THREE from "three";

const { outputFiles } = await build({
  stdin: {
    contents:
      'export * from "./simulation/RadarReferences"; export * from "./simulation/RegionalPlaces"; export * from "./scene/ReferenceLabels"; export * from "./scene/MilSymbol";',
    loader: "ts",
    resolveDir: new URL("../src/", import.meta.url).pathname,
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
const {
  applyRadarReferences,
  decodeRegionalPlaces,
  affiliation,
  mergeRegionalPlaces,
  referenceLabelLayout,
  installationIcon,
  installationSymbol,
  matchesReference,
  radarModelGroups,
  radarModelSummary,
} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);
const root = new URL("../../content/terrains/taiwan-strait/", import.meta.url);
const catalogue = JSON.parse(
  await readFile(new URL("radar-sites.json", root), "utf8"),
);
const places = decodeRegionalPlaces(
  JSON.parse(await readFile(new URL("places.json", root), "utf8")),
);
const enriched = applyRadarReferences(places, catalogue);
const radars = enriched.filter((place) => place.radar);

test("Taiwan radar references retain actual mapped positions, IDs and footprint links", async () => {
  assert.equal(radars.length, 14);
  assert.equal(
    enriched.length,
    places.length,
    "enrichment cannot invent extra facilities",
  );
  const footprints = JSON.parse(
    await readFile(new URL("structures/sites.json", root), "utf8"),
  );
  const ids = new Set(footprints.sites.map((site) => site.id));
  for (const radar of radars) {
    const original = places.find((place) => place.id === radar.id);
    assert.equal(affiliation(radar), "friend");
    assert.deepEqual(radar.position, original.position);
    assert.deepEqual(radar.geographic, original.geographic);
    assert.equal(radar.sourceUrl, original.sourceUrl);
    assert.ok(ids.has(radar.id), radar.name);
    assert.ok(!original.radar, "source catalogue is not mutated");
    assert.ok(radar.radar.sources.every((s) => s.url.startsWith("https://")));
  }
  const prc = places.find((place) => affiliation(place) === "hostile");
  assert.equal(
    enriched.find((place) => place.id === prc.id),
    prc,
  );
  assert.ok(radars.some((p) => p.name === "Dong'aoling Radar Station"));
  assert.ok(radars.some((p) => p.name === "Dahan Mountain Radar Station"));
  assert.ok(radars.some((p) => p.name === "Waipu Radar Station"));
});

test("overview radar markers remain visible, obey facility filters and do not crowd out a selection", () => {
  const military = places.find((p) => p.kind === "military-site" && !p.radar);
  const sample = [military, ...radars];
  const project = (point) => ({
    x: (sample.findIndex((p) => p.position[0] === point.x) + 1) * 40,
    y: 100,
    visible: true,
  });
  const camera = new THREE.Vector3(0, 1300000, 1500000);
  const layout = referenceLabelLayout(
    sample,
    camera,
    project,
    { width: 1600, height: 900 },
    new Set(),
  );
  assert.equal(layout.length, 14);
  assert.ok(layout.every((entry) => entry.width === 31 && entry.index !== 0));
  const busy = referenceLabelLayout(
    sample,
    camera,
    project,
    { width: 1600, height: 900 },
    new Set(),
    [{ x: 0, y: 0, width: 1600, height: 900 }],
  );
  assert.equal(
    busy.length,
    14,
    "nearby airfield labels must not hide the fixed radar locations",
  );
  assert.equal(
    referenceLabelLayout(
      sample,
      camera,
      project,
      { width: 1600, height: 900 },
      new Set(),
      [],
      80,
      () => false,
    ).length,
    0,
  );
  const selected = referenceLabelLayout(
    sample,
    camera,
    project,
    { width: 1600, height: 900 },
    new Set([0]),
    [],
    1,
  );
  assert.equal(selected[0].index, 0);
  assert.equal(selected.length, 1);
  assert.equal(
    mergeRegionalPlaces([], radars).length,
    radars.length,
    "distinct nearby stations remain distinct",
  );
});

test("Leshan uses a fixed-array symbol while unspecified stations retain the generic radar symbol", () => {
  const leshan = radars.find((p) => p.id === "osm:relation/6439539");
  assert.equal(installationIcon(leshan), "phasedArray");
  assert.notEqual(
    installationSymbol(leshan, "friend"),
    installationSymbol({ ...leshan, radar: undefined }, "friend"),
  );
  for (const station of radars.filter((p) => p !== leshan)) {
    assert.equal(station.radar.antennaType, "unspecified");
    assert.equal(installationIcon(station), "radar");
    assert.equal(
      station.radar.range,
      undefined,
      "no inferred hardware performance is attached to a location",
    );
  }
});

test("unknown facilities, duplicate entries and unsafe source links cannot turn into radar placements", () => {
  const badSource = structuredClone(catalogue);
  badSource.sources.leshan.url = "javascript:alert(1)";
  const missing = {
    ...catalogue,
    sites: [{ ...catalogue.sites[0], id: "osm:node/9999999999999999" }],
  };
  const duplicate = {
    ...catalogue,
    sites: [catalogue.sites[0], catalogue.sites[0]],
  };
  const prc = places.find(
    (p) => p.kind === "military-site" && affiliation(p) === "hostile",
  );
  const otherSide = {
    ...catalogue,
    sites: [{ ...catalogue.sites[0], id: prc.id }],
  };
  for (const value of [
    null,
    { version: 2 },
    badSource,
    missing,
    duplicate,
    otherSide,
  ])
    assert.throws(() => applyRadarReferences(places, value));
});

test("published model reports retain source dates, disagreements and unverified sites", () => {
  const groups = radarModelGroups(enriched);
  assert.equal(groups.length, 6);
  assert.equal(radars.filter((p) => p.radar.models.length).length, 9);
  assert.equal(radars.filter((p) => !p.radar.models.length).length, 5);
  const leshan = radars.find((p) => p.id === "osm:relation/6439539");
  assert.equal(leshan.radar.models[0].id, "fps-115");
  assert.equal(leshan.radar.models[0].status, "documented");
  assert.equal(leshan.radar.models[0].date, "2024-01-10");
  const songshan = radars.find((p) => p.name === "Songshan Radar Station");
  assert.deepEqual(
    songshan.radar.models.map((m) => m.id),
    ["hr-3000", "fps-117"],
  );
  assert.ok(songshan.radar.models.every((m) => m.status === "conflicting"));
  assert.match(radarModelSummary(songshan), /Conflicting reports/);
  assert.equal(songshan.radar.assignedModel, undefined);
  const waipu = radars.find((p) => p.name === "Waipu Radar Station");
  assert.ok(
    waipu.radar.models.every(
      (m) => m.status === "historical" && m.date === "2019-10-13",
    ),
  );
  assert.match(radarModelSummary(waipu), /Historical report/);
  const unverified = radars.find((p) => p.name === "Xiyu Radar Station");
  assert.equal(radarModelSummary(unverified), "Radar model unverified");
  assert.ok(
    catalogue.sources["air-force-journal"].sha256.match(/^[a-f0-9]{64}$/),
  );
});

test("model searches return the correct dated station references without moving their points", () => {
  assert.equal(radars.filter((p) => matchesReference(p, "fps117")).length, 6);
  assert.equal(
    radars.filter((p) => matchesReference(p, "AN/FPS-117")).length,
    6,
  );
  assert.equal(radars.filter((p) => matchesReference(p, "TPS-117")).length, 2);
  assert.equal(
    radars.filter((p) => matchesReference(p, "TPS-75(V)")).length,
    1,
  );
  assert.equal(
    radars.filter((p) => matchesReference(p, "PAVE PAWS")).length,
    1,
  );
  assert.equal(radars.filter((p) => matchesReference(p, "HR-3000")).length, 1);
  assert.equal(
    radars.filter((p) => matchesReference(p, "Taiwan radar")).length,
    14,
  );
  for (const { model, stations } of radarModelGroups(enriched)) {
    assert.ok(
      stations.every((station) => matchesReference(station, model.aliases[0])),
    );
    assert.ok(
      stations.every(
        (station) =>
          places.find((p) => p.id === station.id).position === station.position,
      ),
    );
  }
});

test("malformed model evidence cannot become a deployment claim", () => {
  const mutations = [
    (c) => {
      c.models = [];
    },
    (c) => {
      c.sites[0].modelReports[0].model = "invented";
    },
    (c) => {
      c.sites[0].modelReports[0].status = "confirmed-current";
    },
    (c) => {
      c.sites[0].modelReports[0].date = "2024-02-31";
    },
    (c) => {
      c.sites[0].modelReports[0].sources = [];
    },
    (c) => {
      c.sites[0].modelReports[0].sources = ["unknown-source"];
    },
    (c) => {
      c.sites[0].modelReports.push(c.sites[0].modelReports[0]);
    },
    (c) => {
      c.models["fps-115"].sources = ["unknown-source"];
    },
  ];
  for (const mutate of mutations) {
    const bad = structuredClone(catalogue);
    mutate(bad);
    assert.throws(() => applyRadarReferences(places, bad));
  }
});
