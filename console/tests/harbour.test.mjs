import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { transformWithEsbuild } from "vite";
const source = await readFile(
  new URL("../src/scene/HarbourLayer.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "HarbourLayer.ts", {
  loader: "ts",
});
const { harbourShape, HarbourLayer } = await import(
  `data:text/javascript;base64,${Buffer.from(code.replace('from "three"', `from ${JSON.stringify(import.meta.resolve("three"))}`)).toString("base64")}`
);
test("harbour scenery supplies a shoreline mask without a second opaque water plane", () => {
  const originalDocument = globalThis.document;
  globalThis.document = {
    createElement() {
      return {
        getContext() {
          return {
            beginPath() {},
            moveTo() {},
            lineTo() {},
            closePath() {},
            fill() {},
            getImageData(_x, _y, width, height) {
              return { data: new Uint8ClampedArray(width * height * 4) };
            },
          };
        },
      };
    },
  };
  let layer;
  try {
    layer = new HarbourLayer({
      bounds: [0, 0, 100, 100],
      water: [
        [
          [
            [0, 0],
            [100, 0],
            [100, 100],
            [0, 100],
          ],
        ],
      ],
      structures: [],
      inboundRoute: [
        [10, 10, 0],
        [20, 20, 0],
      ],
      berth: { position: [20, 20, 0] },
    });
    const meshes = layer.group.children.filter((object) => object.isMesh);
    assert.equal(
      meshes.length,
      1,
      "only the berth marker needs a mesh without quay structures",
    );
    assert.equal(meshes[0].geometry.type, "RingGeometry");
    assert.deepEqual(layer.maskBounds.toArray(), [0, -100, 100, 100]);
    assert.equal(layer.texture.image.width, 1024);
  } finally {
    layer?.dispose();
    globalThis.document = originalDocument;
  }
});
function geometryArea(geometry) {
  const positions = geometry.attributes.position,
    index = geometry.index;
  let area = 0;
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  for (let i = 0; i < index.count; i += 3) {
    a.fromBufferAttribute(positions, index.getX(i));
    b.fromBufferAttribute(positions, index.getX(i + 1));
    c.fromBufferAttribute(positions, index.getX(i + 2));
    area += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  return area;
}
function ringArea(ring) {
  return (
    Math.abs(
      ring.reduce((sum, p, i) => {
        const q = ring[(i + 1) % ring.length];
        return sum + p[0] * q[1] - q[0] * p[1];
      }, 0),
    ) / 2
  );
}
test("harbour water geometry preserves shoreline holes and the scene coordinate convention", () => {
  const rings = [
    [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
    [
      [40, 40],
      [40, 60],
      [60, 60],
      [60, 40],
    ],
  ];
  const geometry = new THREE.ShapeGeometry(harbourShape(rings));
  geometry.rotateX(-Math.PI / 2);
  assert.ok(Math.abs(geometryArea(geometry) - 9600) < 1e-6);
  geometry.computeBoundingBox();
  assert.equal(geometry.boundingBox.min.z, -100);
  assert.equal(geometry.boundingBox.max.x, 100);
  geometry.dispose();
});
test("Kaohsiung water triangles cover the mapped area without filling quays or extending the extract", async () => {
  const scenario = JSON.parse(
    await readFile(
      new URL(
        "../../content/scenarios-archive/kaohsiung-harbour.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const spec = scenario.harbour;
  for (const polygon of spec.water) {
    const geometry = new THREE.ShapeGeometry(harbourShape(polygon));
    const expected =
      ringArea(polygon[0]) -
      polygon.slice(1).reduce((n, r) => n + ringArea(r), 0);
    const perimeter = polygon.reduce(
      (sum, ring) =>
        sum +
        ring.reduce((n, p, i) => {
          const q = ring[(i + 1) % ring.length];
          return n + Math.hypot(p[0] - q[0], p[1] - q[1]);
        }, 0),
      0,
    );
    // World-space Float32 coordinates at this northing have centimetre precision.
    assert.ok(
      Math.abs(geometryArea(geometry) - expected) <
        Math.max(expected * 0.002, perimeter * 0.02),
      `Water area ${geometryArea(geometry)} differs from mapped area ${expected}; ${polygon[0].length} outer vertices`,
    );
    geometry.computeBoundingBox();
    const bounds = geometry.boundingBox;
    assert.ok(
      bounds.min.x >= spec.bounds[0] - 0.1 &&
        bounds.max.x <= spec.bounds[2] + 0.1,
    );
    assert.ok(
      bounds.min.y >= spec.bounds[1] - 0.1 &&
        bounds.max.y <= spec.bounds[3] + 0.1,
    );
    geometry.dispose();
  }
});
