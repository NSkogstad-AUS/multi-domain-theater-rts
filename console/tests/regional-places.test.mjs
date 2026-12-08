import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { build } from "esbuild";
import * as THREE from "three";

async function load(relative) {
  const { outputFiles } = await build({
    entryPoints: [new URL(relative, import.meta.url).pathname],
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
  return import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
  );
}
const {
  decodeRegionalPlaces,
  mergeRegionalPlaces,
  affiliation,
  siteKind,
  siteCategory,
} = await load("../src/simulation/RegionalPlaces.ts");
const { referenceLabelLayout, ReferenceLabels } = await load(
  "../src/scene/ReferenceLabels.ts",
);
const catalogue = JSON.parse(
  await readFile(
    new URL(
      "../../content/terrains/taiwan-strait/places.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const scenario = JSON.parse(
  await readFile(
    new URL("../../content/scenarios/taiwan-strait.json", import.meta.url),
    "utf8",
  ),
);
const decoded = decodeRegionalPlaces(catalogue);
const merged = mergeRegionalPlaces(scenario.labels, decoded);

test("regional locations retain geographic coordinates, public sources and detailed settlement coverage", () => {
  assert.equal(decoded.length, catalogue.records.length);
  assert.ok(decoded.length > 35000);
  const counts = Object.groupBy(decoded, (p) => p.kind);
  for (const kind of [
    "city",
    "town",
    "village",
    "hamlet",
    "port",
    "airport",
    "airbase",
    "military-site",
    "naval-base",
  ])
    assert.ok(counts[kind].length > 0, kind);
  for (const p of decoded) {
    assert.ok(Math.hypot(...p.position.slice(0, 2)) <= 500001);
    assert.ok(
      p.sourceUrl.startsWith("https://www.openstreetmap.org/") ||
        p.sourceUrl.startsWith("https://ourairports.com/airports/"),
    );
    assert.ok(
      Math.abs(p.geographic.latitude - (23.8 + p.position[1] / 111320)) < 1e-8,
    );
  }
  assert.equal(new Set(decoded.map((p) => p.id)).size, decoded.length);
});

test("expanded references preserve scenario data and deduplicate nearby shared aerodromes", () => {
  assert.deepEqual(merged.slice(0, scenario.labels.length), scenario.labels);
  assert.equal(
    scenario.labels.length,
    42,
    "the display catalogue does not bloat backend annotations",
  );
  assert.equal(scenario.assets.length, 0);
  assert.ok(merged.length < decoded.length + scenario.labels.length);
  assert.ok(
    merged.some((p) =>
      /Zhangpu Air Base/i.test(`${p.name} ${p.localName ?? ""}`),
    ),
  );
  assert.ok(merged.some((p) => /Shuimen/i.test(p.name)));
  const base = {
    name: "Joint Air Base",
    kind: "airbase",
    position: [100, 100, 0],
  };
  const duplicate = {
    id: "airport:TEST",
    name: "Civil Airport",
    kind: "airport",
    position: [200, 100, 0],
  };
  const distant = {
    ...duplicate,
    id: "airport:FAR",
    position: [10000, 100, 0],
  };
  assert.deepEqual(mergeRegionalPlaces([base], [duplicate, distant]), [
    base,
    distant,
  ]);
  const heliport = {
    ...duplicate,
    id: "airport:HELIPORT",
    kind: "heliport",
    name: "Nearby hospital heliport",
  };
  assert.equal(
    mergeRegionalPlaces([base], [heliport]).length,
    2,
    "distinct nearby heliports remain separate",
  );
});

test("invalid catalogue coordinates, source IDs and HTML names never become markup", () => {
  const record = catalogue.records[0];
  const bad = [
    { ...catalogue, version: 2 },
    { version: 1, records: null },
  ];
  for (const data of bad) assert.throws(() => decodeRegionalPlaces(data));
  for (const modify of [
    (r) => (r[0] = "javascript:bad"),
    (r) => (r[3] = NaN),
    (r) => (r[4] = 300),
    (r) => (r[5] = -100),
    (r) => (r[1] = "weapon-position"),
  ]) {
    const r = [...record];
    modify(r);
    assert.equal(decodeRegionalPlaces({ version: 1, records: [r] }).length, 0);
  }
  const r = [...record];
  r[2] = "<script>text</script>";
  assert.equal(
    decodeRegionalPlaces({ version: 1, records: [r] })[0].name,
    r[2],
    "names remain plain text for textContent",
  );
});

test("zoom hierarchy and collision layout stay bounded while preserving the selected place", () => {
  const places = Array.from({ length: 300 }, (_, i) => ({
    id: `osm:node/${i}`,
    name: `Town ${i}`,
    kind: "town",
    position: [i * 100, 0, 0],
  }));
  places.push({
    id: "osm:node/999",
    name: "Village",
    kind: "village",
    position: [0, 0, 0],
  });
  const project = (p) => ({
    x: Math.abs(p.x) % 1000,
    y: 100 + Math.floor(p.x / 1000) * 25,
    visible: true,
  });
  const far = referenceLabelLayout(
    places,
    new THREE.Vector3(0, 100000, 0),
    project,
    { width: 1200, height: 900 },
    new Set(),
  );
  assert.ok(far.length <= 80);
  assert.ok(!far.some((p) => p.index === 300));
  const active = referenceLabelLayout(
    places,
    new THREE.Vector3(0, 100000, 0),
    project,
    { width: 1200, height: 900 },
    new Set([300]),
  );
  assert.equal(active[0].index, 300);
  const close = referenceLabelLayout(
    places,
    new THREE.Vector3(0, 1000, 0),
    project,
    { width: 1200, height: 900 },
    new Set([300]),
  );
  assert.ok(close.some((p) => p.index === 300));
});

test("label layout skips places the display filters exclude unless selected", () => {
  const places = [
    "city",
    "town",
    "island",
    "port",
    "airbase",
    "military-site",
  ].map((kind, i) => ({
    id: `osm:node/${i + 1}`,
    kind,
    name: kind,
    position: [i * 400, 0, 0],
  }));
  const project = (p) => ({ x: 50 + p.x / 4, y: 100, visible: true });
  const kinds = (include, active = new Set()) =>
    referenceLabelLayout(
      places,
      new THREE.Vector3(0, 1000, 0),
      project,
      { width: 1200, height: 900 },
      active,
      [],
      80,
      include,
    )
      .map((p) => places[p.index].kind)
      .sort();
  assert.equal(kinds(() => true).length, 6);
  const noNames = (p) => siteKind(p.kind);
  assert.deepEqual(kinds(noNames), ["airbase", "military-site", "port"]);
  assert.ok(
    kinds(noNames, new Set([0])).includes("city"),
    "a selected city stays labelled",
  );
  assert.deepEqual(
    [
      "port",
      "naval-base",
      "airbase",
      "airport",
      "heliport",
      "military-site",
    ].map(siteCategory),
    [
      "ports",
      "ports",
      "aerodromes",
      "aerodromes",
      "aerodromes",
      "militarySites",
    ],
  );
});

test("pooled map labels use the current camera transform on every animation frame", () => {
  const elements = [];
  const pool = new ReferenceLabels(() => {
    const el = {
      style: {},
      classList: { toggle() {} },
      remove() {
        this.removed = true;
      },
    };
    elements.push(el);
    return el;
  });
  pool.setPlaces([
    {
      id: "osm:node/1",
      kind: "town",
      name: "Town",
      position: [1000, 2000, 10],
    },
  ]);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 10000, 0);
  let offset = 10;
  const project = (p) => ({ x: p.x / 10 + offset, y: 100, visible: true });
  const update = (now) =>
    pool.update(camera, project, 1000, 800, now, () => true, null, null, []);
  update(1000);
  assert.equal(elements.length, 1);
  assert.equal(elements[0].style.transform, "translate(110px,100px)");
  offset = 40;
  update(1001);
  assert.equal(elements.length, 1);
  assert.equal(elements[0].style.transform, "translate(140px,100px)");
  pool.dispose();
  assert.ok(elements[0].removed);
});

test("all shipped catalogue labels can be selected through stable appended indices", () => {
  const selected = merged.findIndex((p) => p.id && p.kind === "military-site");
  assert.ok(selected >= scenario.labels.length);
  const point = merged[selected];
  assert.ok(
    point.geographic &&
      point.sourceUrl &&
      point.position.every(Number.isFinite),
  );
});

test("facilities are assigned to the side that holds the territory", () => {
  const at = (latitude, longitude) =>
    affiliation({
      name: "",
      position: [0, 0, 0],
      geographic: { latitude, longitude },
    });
  const cases = {
    "Taipei Songshan": [25.065, 121.561, "friend"],
    "Penghu Magong": [23.565, 119.633, "friend"],
    Kinmen: [24.43, 118.32, "friend"],
    "Matsu Nangan": [26.15, 119.94, "friend"],
    "Matsu Gaodeng": [26.272, 119.979, "friend"],
    "Matsu Dongyin": [26.37, 120.49, "friend"],
    "Orchid Island": [22.05, 121.55, "friend"],
    Xiamen: [24.48, 118.09, "hostile"],
    "Xiamen Xiang'an airport (Dadeng)": [24.55, 118.33, "hostile"],
    "Huangqi peninsula": [26.33, 119.89, "hostile"],
    Pingtan: [25.5, 119.78, "hostile"],
    Fuzhou: [26.07, 119.3, "hostile"],
    Yonaguni: [24.46, 123.0, "neutral"],
    Batanes: [20.45, 121.97, "neutral"],
  };
  for (const [name, [lat, lon, side]] of Object.entries(cases))
    assert.equal(at(lat, lon), side, name);
  const sites = decodeRegionalPlaces(catalogue).filter((p) => siteKind(p.kind));
  const sides = Object.groupBy(sites, affiliation);
  assert.ok(sides.friend.length > 200 && sides.hostile.length > 200);
});

test("threat rings use radar horizon and skip weather, OTH and missile boats", async () => {
  const { threat, radarHorizon, unitSymbol } = await load(
    "../src/scene/MilSymbol.ts",
  );
  const site = (name) => ({ kind: "military-site", name, position: [0, 0, 0] });
  // 4/3-earth horizon: 4.12 km * (sqrt(30 m mast) + sqrt(150 m target)).
  assert.ok(
    Math.abs(radarHorizon(0) - 4120 * (Math.sqrt(30) + Math.sqrt(150))) < 1,
  );
  assert.ok(
    radarHorizon(800) > radarHorizon(0) * 2,
    "hilltop radars see further",
  );
  assert.equal(threat(site("惠安雷达站"), 400).kind, "radar");
  assert.equal(threat(site("大罗山雷达站(气象)"), 400), null);
  assert.equal(threat(site("Zhushan Radar Station (OTH-SW)"), 400), null);
  assert.equal(threat(site("平潭岸基反舰导弹营区"), 0).kind, "missile");
  assert.equal(threat(site("导弹快艇大队"), 0), null);
  assert.equal(threat(site("Barrack"), 0), null);
  assert.match(
    unitSymbol("patrol-frigate", "surface", "blue", ""),
    /circle.*FF/s,
  );
  assert.match(
    unitSymbol("patrol-frigate", "surface", "red", ""),
    /M16 2 30 16/,
  );
});

test("radar coverage follows earth curvature and terrain shadows", async () => {
  const { radarCoverage, radarHorizon } = await load(
    "../src/scene/MilSymbol.ts",
  );
  // Open sea: every bearing reaches the smooth 4/3-earth horizon (within one 1 km step).
  const sea = radarCoverage(() => -50, 0, 0, 8);
  for (const r of sea)
    assert.ok(Math.abs(r - radarHorizon(0)) <= 1000, `sea ${r}`);
  // A 600 m ridge 20–22 km east hides the low flyer behind it; west stays open.
  const ridge = (e, n) =>
    e >= 20000 && e <= 22000 && Math.abs(n) < 30000 ? 600 : 0;
  const [east, , west] = radarCoverage(ridge, 0, 0, 4);
  assert.ok(east >= 20000 && east < 30000, `east ${east}`);
  assert.ok(Math.abs(west - radarHorizon(0)) <= 1000, `west ${west}`);
  // A hilltop site sees as far as its horizon formula says.
  const hill = (e, n) => (Math.hypot(e, n) < 500 ? 800 : -20);
  for (const r of radarCoverage(hill, 0, 0, 4))
    assert.ok(Math.abs(r - radarHorizon(800)) <= 1000, `hill ${r}`);
});

test("radar rings drop valley spikes and isolines trace closed edges", async () => {
  const { smoothRing } = await load("../src/scene/MilSymbol.ts");
  const { isoline } = await load("../src/scene/ContourStyle.ts");
  // Isolated one- or two-bearing fingers are removed; a seven-bearing lobe stays.
  const ranges = new Array(72).fill(10000);
  ranges[3] = 60000;
  ranges[20] = ranges[21] = 60000;
  for (let i = 30; i < 37; i++) ranges[i] = 40000;
  // A comb of fingers with one-bearing shadows becomes one solid fan.
  for (let i = 50; i < 62; i++) ranges[i] = i % 2 ? 50000 : 3000;
  const ring = smoothRing(ranges);
  assert.ok(ring[3] < 11000 && ring[20] < 11000 && ring[21] < 11000);
  assert.ok(ring[33] > 39000, "a seven-bearing lobe is real coverage");
  assert.ok(ring[54] > 45000 && ring[55] > 45000, "comb filled into a fan");
  // A raised 2×2 block in a 4×4 grid gives one closed loop of 8 segments.
  const block = [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0];
  assert.equal(isoline(block, 4, 0.5).length / 4, 8);
});

test("rings mostly inside a larger ring share its outline; distinct rings stay separate", async () => {
  const { groupRings, groupOutline } = await load("../src/scene/MilSymbol.ts");
  const ring = (east, north, r) => ({
    east,
    north,
    ranges: new Array(72).fill(r),
  });
  const big = ring(0, 0, 50000),
    inner = ring(10000, 0, 20000), // fully inside big
    halfOver = ring(60000, 0, 50000), // overlaps big by about a third
    far = ring(300000, 0, 20000);
  const groups = groupRings([inner, big, halfOver, far]);
  assert.equal(groups.length, 3);
  assert.ok(groups.some((g) => g.includes(big) && g.includes(inner)));
  assert.ok(groups.some((g) => g.length === 1 && g[0] === halfOver));
  // Outline points of two overlapping discs lie on the edge of their union.
  const outline = groupOutline(
    [ring(-6000, 0, 10000), ring(6000, 0, 10000)],
    1000,
  );
  assert.ok(outline.length > 40);
  for (let i = 0; i < outline.length; i += 2) {
    const [e, n] = outline.slice(i, i + 2);
    const edge =
      Math.min(Math.hypot(e + 6000, n), Math.hypot(e - 6000, n)) - 10000;
    assert.ok(
      Math.abs(edge) < 1000,
      `outline point ${e},${n} is ${edge} m from the edge`,
    );
  }
});

test("arcs inside another ring are split from the combined edge", async () => {
  const { splitCovered } = await load("../src/scene/MilSymbol.ts");
  const ring = (east, north, r) => ({
    east,
    north,
    ranges: new Array(72).fill(r),
  });
  // Circle of radius 10 km at the origin as segments; a 20 km ring at
  // +15 km east covers everything east of about -1.2 km; a far ring covers nothing.
  const segments = [];
  for (let i = 0; i < 72; i++)
    for (const j of [i, i + 1]) {
      const a = (j / 72) * 2 * Math.PI;
      segments.push(Math.cos(a) * 10000, Math.sin(a) * 10000);
    }
  const { edge, covered } = splitCovered(segments, [
    ring(15000, 0, 20000),
    ring(300000, 0, 20000),
  ]);
  assert.equal(edge.length + covered.length, segments.length);
  for (let i = 0; i < covered.length; i += 2)
    assert.ok(covered[i] > -2500, "covered arcs face the other ring");
  for (let i = 0; i < edge.length; i += 2)
    assert.ok(edge[i] < 0, "the far side stays on the edge");
  assert.deepEqual(splitCovered(segments, []).covered, []);
});

test("3D radar floor rises with the horizon and behind ridges", async () => {
  const { radarFloor, radarHorizon, RADAR_MAST } = await load(
    "../src/scene/MilSymbol.ts",
  );
  const re = (4 / 3) * 6371000;
  // Open sea: hidden only below the curved horizon, which starts near sqrt(2 Re h).
  const sea = radarFloor(() => -50, 0, 0, 4, 1000, 100000);
  const horizon = Math.sqrt(2 * re * RADAR_MAST);
  assert.equal(
    sea.floor[Math.floor(horizon / 1000) - 3],
    0,
    "sea before the horizon is visible",
  );
  const far = 100000;
  const expected = (far - horizon) ** 2 / (2 * re);
  assert.ok(
    Math.abs(sea.floor[99] - expected) < 0.05 * expected,
    `beyond horizon ${sea.floor[99]} vs ${expected}`,
  );
  // A 1,000 m ridge 10 km east lifts the floor behind it; west stays at sea level.
  const ridge = (e) => (e > 9500 && e < 10500 ? 1000 : -20);
  const r = radarFloor(ridge, 0, 0, 4, 1000, 30000);
  assert.ok(
    r.floor[19] > 1800 && r.floor[19] < 2100,
    `behind ridge ${r.floor[19]}`,
  );
  assert.equal(r.floor[2 * r.steps + 19], 0, "no ridge to the west");
  assert.ok(
    radarHorizon(0) > horizon,
    "low flyers are seen further than the sea surface",
  );
});

test("radar dome is the slant-range sphere above the antenna", async () => {
  const { domeHeight } = await load("../src/scene/MilSymbol.ts");
  assert.equal(domeHeight(100, 0, 300000), 300100, "apex straight up");
  assert.ok(
    domeHeight(100, 300000, 300000) < 10000,
    "meets the ground at full range",
  );
  assert.ok(domeHeight(100, 150000, 300000) > 250000, "rounded, not flat");
});

test("threats.json: assigned systems win, others get labelled defaults, radar rings cap at instrumented range", async () => {
  const { threat, radarHorizon } = await load("../src/scene/MilSymbol.ts");
  const catalogue = JSON.parse(
    await readFile(
      new URL(
        "../../content/terrains/taiwan-strait/threats.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  for (const [id, s] of Object.entries(catalogue.systems)) {
    assert.ok(["radar", "missile"].includes(s.kind) && s.range > 0, id);
    assert.ok(
      s.sources.every((x) => x.url.startsWith("https://")),
      id,
    );
  }
  for (const id of [
    ...Object.values(catalogue.defaults),
    ...Object.values(catalogue.sites),
  ])
    assert.ok(catalogue.systems[id], `unknown system ${id}`);
  const site = (name, id) => ({
    id,
    kind: "military-site",
    name,
    position: [0, 0, 0],
  });
  const generic = threat(site("惠安雷达站", "a"), 0, catalogue);
  assert.equal(generic.assigned, false);
  assert.equal(generic.system.name, "Generic coastal surveillance radar");
  assert.equal(generic.range, radarHorizon(0));
  const rule = threat(site("漳浦防空基地", "d"), 0, catalogue);
  assert.deepEqual(
    [rule.kind, rule.system.name, rule.assigned],
    ["missile", "Generic long-range SAM", false],
  );
  assert.equal(threat(site("导弹快艇大队", "e"), 0, catalogue), null);
  const sam = threat(site("Barrack", "b"), 0, {
    ...catalogue,
    sites: { b: "hq-9b" },
  });
  assert.deepEqual(
    [sam.kind, sam.range, sam.assigned],
    ["missile", 250000, true],
  );
  const short = { ...catalogue.systems["jy-27a"], range: 20000 };
  const capped = threat(site("x", "c"), 3000, {
    ...catalogue,
    systems: { ...catalogue.systems, short },
    sites: { c: "short" },
  });
  assert.equal(
    capped.range,
    20000,
    "a hilltop horizon cannot exceed the instrumented range",
  );
});
