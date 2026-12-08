import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import * as THREE from "three";

async function moduleFor(name) {
  const { outputFiles } = await build({
    entryPoints: [new URL(`../src/scene/${name}.ts`, import.meta.url).pathname],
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
const { SeabedContours, depthContourLimit } = await moduleFor("SeabedContours");
const { drapedBoundary, siteHighlight } = await moduleFor("SiteHighlight");
const { seaShade, SEA_FLAT_LIGHT, SEA_PALETTE_GLSL } =
  await moduleFor("SeaStyle");
const { roadDetailAtScale, destinationArrowPositions } =
  await moduleFor("RoutePresentation");

test("road detail enters at street scale and hysteresis keeps the transition stable", () => {
  assert.equal(roadDetailAtScale(100), false);
  assert.equal(roadDetailAtScale(12), true);
  assert.equal(roadDetailAtScale(15, true), true);
  assert.equal(roadDetailAtScale(15, false), false);
  assert.equal(roadDetailAtScale(19, true), false);
});

test("overview arrows reach the destination and retain readable arrowheads at any range", () => {
  for (const scale of [1, 10, 1000]) {
    const arrow = destinationArrowPositions([0, 3, 0], [100, 5, -100], scale);
    assert.equal(arrow.length, 18);
    assert.deepEqual(arrow.slice(0, 6), [0, 3, 0, 100, 5, -100]);
    assert.deepEqual(arrow.slice(9, 12), [100, 5, -100]);
    assert.deepEqual(arrow.slice(15, 18), [100, 5, -100]);
    assert.ok(arrow[6] < 100 && arrow[8] > -100);
    assert.ok(arrow[12] < 100 && arrow[14] > -100);
  }
  assert.ok(
    destinationArrowPositions([0, 0, 0], [0, 0, 0], 100).every(Number.isFinite),
  );
});

test("the entire sea has one base tone per theme, with only subtle slope lighting", () => {
  assert.doesNotMatch(
    SEA_PALETTE_GLSL,
    /\bdepth\b/,
    "depth cannot affect the shared water/seabed color formula",
  );
  for (const light of [false, true]) {
    assert.equal(seaShade(light), light ? 0.71 : 0.195);
    assert.equal(
      seaShade(light),
      seaShade(light, SEA_FLAT_LIGHT),
      "surface and flat seabed have identical brightness",
    );
    for (const hillshade of [0, 1]) {
      assert.ok(
        Math.abs(seaShade(light, hillshade) - seaShade(light)) < 0.04,
        "slope lighting stays subordinate to the common base tone",
      );
    }
  }
});

test("chart contours show the Strait's long shallow banks while removing tiny loops", () => {
  assert.ok(depthContourLimit(-1000, 1000) < 100);
  assert.ok(depthContourLimit(-1000, 100000) > 1000);
  assert.ok(depthContourLimit(-50, 100000) >= 1000);
  assert.ok(depthContourLimit(-100, 100000) >= 1400);
  assert.ok(depthContourLimit(-20, 1000) < 100);
  assert.ok(depthContourLimit(-200, 100000) <= 1000);
});

test("metre labels follow real contour points and disappear with the contour layer", async () => {
  const previousDocument = globalThis.document;
  const previousFetch = globalThis.fetch;
  const element = () => ({
    style: {},
    children: [],
    hidden: false,
    setAttribute() {},
    appendChild(child) {
      this.children.push(child);
    },
    remove() {
      this.removed = true;
    },
  });
  globalThis.document = { createElement: element };
  globalThis.fetch = async () => new Response(null, { status: 404 });
  const overlay = element();
  const layer = new SeabedContours(
    { id: "test" },
    () => {},
    (m) => m,
    overlay,
  );
  try {
    layer.build([
      {
        level: -50,
        span: 100000,
        points: [
          [-50000, 10000],
          [0, 10000],
          [50000, 10000],
        ],
      },
    ]);
    const camera = new THREE.PerspectiveCamera(45, 1, 1, 500000);
    camera.position.set(0, 100000, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    layer.setOptions(true, true);
    layer.update(camera, new THREE.Vector3(), 800);
    const label = overlay.children[0].children[0];
    assert.equal(label.textContent, "50 m");
    assert.equal(label.hidden, false);
    assert.match(label.style.transform, /translate\(400px,/);
    const geometry = layer.group.children[0].geometry.attributes.position;
    assert.equal(geometry.getY(0), -50, "labels do not change contour depth");
    layer.setOptions(false, true);
    assert.equal(overlay.children[0].hidden, true);
    layer.dispose();
    assert.equal(overlay.children[0].removed, true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.fetch = previousFetch;
  }
});

test("continuous paths switch between surface charts and true depth without changing source geometry", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        version: 1,
        sourceRevision: "test",
        paths: [
          {
            level: -1000,
            span: 100000,
            points: [
              [0, 0],
              [50000, 10000],
              [100000, 0],
            ],
          },
          {
            level: -50,
            span: 1000,
            points: [
              [0, 0],
              [1000, 0],
            ],
          },
        ],
      }),
      { headers: { "content-type": "application/json" } },
    );
  let loaded;
  const ready = new Promise((resolve) => (loaded = resolve));
  const layer = new SeabedContours(
    { id: "test", detailRevision: "test" },
    loaded,
    (m) => m,
  );
  try {
    await ready;
    const main = layer.group.children.find(
      (line) => line.userData.level === -1000,
    );
    const positions = main.geometry.attributes.position;
    assert.deepEqual(
      Array.from(positions.array, (value) => (value === 0 ? 0 : value)),
      [
        0, -1000, 0, 50000, -1000, -10000, 50000, -1000, -10000, 100000, -1000,
        0,
      ],
    );
    assert.equal(
      positions.getY(0) + main.position.y,
      2,
      "surface view is a chart on water",
    );
    layer.setOptions(true, true);
    assert.equal(
      positions.getY(0) + main.position.y,
      -998,
      "cutaway retains source depth with 2 m line clearance",
    );
    const camera = new THREE.PerspectiveCamera(45);
    camera.position.set(0, 0, 1000000);
    layer.update(camera, new THREE.Vector3(), 1000);
    assert.ok(main.visible);
    assert.equal(
      layer.group.children.find((line) => line.userData.level === -50).visible,
      false,
    );
    layer.setOptions(false, false);
    assert.equal(layer.group.visible, false);
  } finally {
    layer.dispose();
    globalThis.fetch = oldFetch;
  }
});

test("long facility perimeter edges follow intervening terrain rather than bridging over it", () => {
  const geometry = drapedBoundary(
    [
      [0, 0],
      [1000, 0],
      [1000, 100],
    ],
    (east) => (east === 500 ? 80 : 0),
    100,
  );
  const positions = geometry.attributes.position;
  assert.ok(
    Array.from({ length: positions.count }, (_, i) => [
      positions.getX(i),
      positions.getY(i),
    ]).some(([east, up]) => east === 500 && up === 85),
  );
  for (let i = 1; i < positions.count; i++)
    assert.ok(
      Math.hypot(
        positions.getX(i) - positions.getX(i - 1),
        positions.getZ(i) - positions.getZ(i - 1),
      ) <= 100.01,
    );
  geometry.dispose();
});

test("facility fill preserves source holes and releases its mask when the highlight is replaced", () => {
  const oldDocument = globalThis.document;
  const fillRules = [];
  let closed = 0;
  globalThis.document = {
    createElement() {
      return {
        getContext() {
          return {
            beginPath() {},
            moveTo() {},
            lineTo() {},
            closePath() {
              closed++;
            },
            fill(rule) {
              fillRules.push(rule);
            },
          };
        },
      };
    },
  };
  let group;
  try {
    group = siteHighlight(
      [
        [
          [
            [0, 0],
            [1000, 0],
            [1000, 1000],
            [0, 1000],
          ],
          [
            [400, 400],
            [600, 400],
            [600, 600],
            [400, 600],
          ],
        ],
      ],
      (x, y) => (x + y) / 10,
    );
    assert.deepEqual(fillRules, ["evenodd"]);
    assert.equal(closed, 2);
    const fill = group.children.find((child) => child.isMesh);
    assert.equal(fill.material.depthWrite, false);
    assert.ok(fill.geometry.attributes.position.count > 100);
    let disposed = false;
    fill.material.alphaMap.addEventListener("dispose", () => (disposed = true));
    const parent = new THREE.Group();
    parent.add(group);
    parent.remove(group);
    assert.equal(disposed, true);
  } finally {
    group?.traverse((child) => {
      child.geometry?.dispose();
      child.material?.dispose();
    });
    globalThis.document = oldDocument;
  }
});
