import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { transformWithEsbuild } from "vite";
import { build } from "esbuild";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const source = await readFile(
  new URL("../src/ui/interactions.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "interactions.ts", {
  loader: "ts",
});
const {
  adjacentAsset,
  DEFAULT_VIEW,
  readViewOptions,
  revealAsset,
  shortcutFor,
  parseRoute,
} = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);

const { outputFiles } = await build({
  entryPoints: [
    new URL("../src/scene/TheaterRenderer.ts", import.meta.url).pathname,
  ],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  plugins: [
    {
      name: "resolve-three",
      setup(builder) {
        builder.onResolve({ filter: /^three(?:\/|$)/ }, ({ path }) => ({
          path: import.meta.resolve(path),
          external: true,
        }));
      },
    },
  ],
});
const { TheaterRenderer } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

test("light relief reaches existing and newly compiled terrain while dark mode restores the map palette", () => {
  const instance = Object.create(TheaterRenderer.prototype);
  instance.terrain = { metadata: { widthMeters: 1000, heightMeters: 1000 } };
  instance.themeUniform = { value: 0 };
  instance.depthUniform = { value: 0 };
  instance.harbourUniforms = {
    enabled: { value: 0 },
    texture: { value: null },
    bounds: { value: new THREE.Vector4() },
  };
  const clearColors = [];
  instance.renderer = { setClearColor: (color) => clearColors.push(color) };
  instance.water = { material: { uniforms: { uLightMode: { value: 0 } } } };
  instance.selectionRing = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial(),
  );
  instance.grid = new THREE.Group();
  for (const [color, opacity] of [
    ["#747474", 0.16],
    ["#b5b5b5", 0.28],
  ])
    instance.grid.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({ color, opacity }),
      ),
    );
  instance.contours = new THREE.Group();
  const coast = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: "#f2f2f2" }),
  );
  coast.userData.contour = 0;
  instance.contours.add(coast);
  instance.boundaryRings = [];
  instance.invalidate = () => {};
  const compileRelief = () => {
    const material = instance.clipToBoundary(
      new THREE.MeshStandardMaterial({ userData: { terrainRelief: true } }),
    );
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
    material.onBeforeCompile(shader, {});
    material.dispose();
    return shader;
  };
  const existing = compileRelief();
  assert.ok(existing.fragmentShader.includes("vec3 seaPalette("));
  assert.ok(
    existing.fragmentShader.indexOf("vec3 seaColor = seaPalette") >
      existing.fragmentShader.indexOf("#include <colorspace_fragment>"),
    "seabed colors finish in the same display space as the water shader",
  );
  assert.equal(existing.uniforms.uReliefLightMode.value, 0);
  instance.setTheme("light");
  assert.equal(
    existing.uniforms.uReliefLightMode.value,
    1,
    "live tiles use the shared appearance uniform",
  );
  assert.equal(
    compileRelief().uniforms.uReliefLightMode.value,
    1,
    "tiles arriving later inherit light mode",
  );
  assert.equal(instance.water.material.uniforms.uLightMode.value, 1);
  assert.equal(coast.material.color.getHexString(), "62625c");
  assert.equal(instance.grid.children[0].material.opacity, 0.035);
  instance.setTheme("dark");
  assert.equal(existing.uniforms.uReliefLightMode.value, 0);
  assert.equal(instance.water.material.uniforms.uLightMode.value, 0);
  assert.equal(coast.material.color.getHexString(), "f2f2f2");
  assert.equal(instance.grid.children[0].material.opacity, 0.16);
  assert.deepEqual(clearColors, ["#e8e8e5", "#000000"]);
  instance.selectionRing.geometry.dispose();
  instance.selectionRing.material.dispose();
  for (const object of [...instance.grid.children, coast]) {
    object.geometry.dispose();
    object.material.dispose();
  }
});

test("radar station selection switches and clears previews while retaining hostile context for friendly radars", () => {
  const instance = Object.create(TheaterRenderer.prototype);
  instance.scene = new THREE.Scene();
  instance.terrain = {
    elevations: new Float32Array(4),
    metadata: { width: 2, height: 2, widthMeters: 20000, heightMeters: 20000 },
  };
  instance.world = {
    scenario: {
      labels: [
        {
          name: "Taiwan radar",
          kind: "military-site",
          position: [0, 0, 0],
          radar: { models: [{ id: "fps-117" }, { id: "hr-3000" }] },
        },
        {
          name: "Radar station",
          kind: "military-site",
          position: [0, 0, 0],
          geographic: { latitude: 25, longitude: 119 },
        },
        {
          name: "Unknown Taiwan radar",
          kind: "military-site",
          position: [0, 0, 0],
          radar: { models: [] },
        },
      ],
    },
  };
  instance.threats = new THREE.Group();
  instance.friendlyRadarRings = new THREE.Group();
  const ring = new THREE.Object3D();
  instance.threats.add(ring);
  instance.radarVolume = null;
  instance.radarPreview = null;
  instance.clipToBoundary = (m) => m;
  instance.invalidate = () => {};
  instance.updateSiteHighlight = () => {};
  const preview = {
    id: "fps-117",
    name: "FPS117",
    range: 5000,
    rotating: true,
  };
  instance.setSelectedPlace(0);
  instance.setRadarPreview(preview);
  assert.ok(instance.radarVolume);
  assert.equal(
    instance.friendlyRadarRings.children[0].userData.range,
    preview.range,
    "selected ring matches the dome preview",
  );
  assert.equal(
    ring.visible,
    true,
    "friendly preview retains enabled hostile rings",
  );
  const old = instance.radarVolume;
  let disposed = false;
  old.group.children[0].geometry.addEventListener(
    "dispose",
    () => (disposed = true),
  );
  instance.setRadarPreview({ ...preview, id: "hr-3000", range: 7000 });
  assert.equal(
    instance.friendlyRadarRings.children[0].userData.range,
    7000,
    "alternative model updates the persistent ring radius",
  );
  assert.equal(disposed, true);
  assert.equal(old.group.parent, null);
  assert.notEqual(instance.radarVolume, old);
  instance.setRadarPreview(null);
  assert.equal(instance.radarVolume, null);
  instance.setSelectedPlace(1);
  assert.ok(instance.radarVolume, "hostile radar selection still works");
  assert.equal(
    ring.visible,
    false,
    "hostile dome retains its existing replacement behavior",
  );
  instance.setRadarPreview(preview);
  instance.setSelectedPlace(2);
  assert.equal(
    instance.radarVolume,
    null,
    "a named model cannot be assigned to an unverified station",
  );
  instance.setRadarPreview({
    id: "generic-unverified",
    name: "Unverified model",
    range: 300000,
    rotating: true,
    assumed: true,
  });
  assert.ok(
    instance.radarVolume,
    "unverified station gets its labelled generic planning dome",
  );
  assert.equal(
    instance.radarVolume.group.children[1].visible,
    true,
    "the dome wireframe is visible",
  );
  assert.equal(instance.radarVolume.rotating, true);
  instance.radarVolume.update(2, true);
  assert.equal(
    instance.radarVolume.group.children[3].visible,
    true,
    "generic dome has an illustrative sweep",
  );
  assert.equal(ring.visible, true);
  instance.setSelectedPlace(null);
  assert.equal(
    instance.scene.children.length,
    0,
    "clearing selection releases the preview",
  );
});

test("hostile radar rings match the full dome radius and keep their over-land boundary", () => {
  const instance = Object.create(TheaterRenderer.prototype);
  const places = [
    {
      name: "Radar station",
      kind: "military-site",
      position: [0, 0, 100],
      geographic: { latitude: 25, longitude: 119 },
    },
  ];
  instance.world = { scenario: { labels: places } };
  instance.scene = new THREE.Scene();
  instance.threats = new THREE.Group();
  instance.terrain = {
    elevations: new Float32Array(4).fill(100),
    metadata: {
      width: 2,
      height: 2,
      widthMeters: 1000000,
      heightMeters: 1000000,
    },
  };
  instance.selectedPlace = null;
  instance.radarVolume = null;
  instance.radarPreview = null;
  instance.threatCatalogue = null;
  instance.clipToBoundary = (m) => m;
  instance.invalidate = () => {};
  instance.updateSiteHighlight = () => {};
  instance.updateThreats(places);
  const ring = instance.threats.children[0];
  const xyz = ring.geometry.attributes.position.array;
  assert.equal(xyz.length, 180 * 2 * 3, "complete circle retained over land");
  instance.setSelectedPlace(0);
  const dome = instance.radarVolume;
  const radius = dome.data.steps * dome.data.step;
  assert.equal(radius, 300000);
  for (let i = 0; i < xyz.length; i += 3) {
    assert.ok(Math.abs(Math.hypot(xyz[i], xyz[i + 2]) - radius) < 0.1);
    assert.equal(xyz[i + 1], 125);
  }
  instance.setSelectedPlace(null);
  for (const r of instance.threats.children) {
    r.geometry.dispose();
    r.material.dispose();
  }
});
test("the continuous ocean uses live harbour mask uniforms across scenario changes", () => {
  const instance = Object.create(TheaterRenderer.prototype);
  const mask = new THREE.DataTexture(new Uint8Array(1), 1, 1, THREE.RedFormat);
  instance.harbourUniforms = {
    enabled: { value: 0 },
    texture: { value: mask },
    bounds: { value: new THREE.Vector4() },
  };
  instance.scene = new THREE.Scene();
  instance.terrain = {
    elevations: new Float32Array([0, 0, 0, 0]),
    metadata: { width: 2, height: 2, widthMeters: 100, heightMeters: 100 },
  };
  instance.buildWater();
  try {
    const material = instance.water.material;
    assert.ok(material.fragmentShader.includes("vec3 seaPalette("));
    assert.ok(
      !material.fragmentShader.includes("exp(-max(depth"),
      "water cannot retain a second independent shallow-water palette",
    );
    for (const chunk of ["logdepthbuf_pars_vertex", "logdepthbuf_vertex"])
      assert.ok(
        material.vertexShader.includes(`#include <${chunk}>`),
        "ocean vertices use the same logarithmic depth convention as terrain",
      );
    for (const chunk of ["logdepthbuf_pars_fragment", "logdepthbuf_fragment"])
      assert.ok(
        material.fragmentShader.includes(`#include <${chunk}>`),
        "ocean fragments can cover the seabed in surface view",
      );
    const uniforms = instance.water.material.uniforms;
    for (const [name, field] of [
      ["uHarbourEnabled", "enabled"],
      ["uHarbourWater", "texture"],
      ["uHarbourBounds", "bounds"],
    ])
      assert.equal(uniforms[name], instance.harbourUniforms[field]);
    instance.harbourUniforms.enabled.value = 1;
    assert.equal(uniforms.uHarbourEnabled.value, 1);
    instance.harbourUniforms.enabled.value = 0;
    assert.equal(uniforms.uHarbourEnabled.value, 0);
    assert.equal(
      instance.scene.children.length,
      1,
      "one water surface across the entire theater",
    );
  } finally {
    instance.water.geometry.dispose();
    instance.water.material.uniforms.uHeight.value.dispose();
    instance.water.material.dispose();
    mask.dispose();
  }
});
const zoomSource = await readFile(
  new URL("../src/scene/CameraZoom.ts", import.meta.url),
  "utf8",
);
const zoomCode = (
  await transformWithEsbuild(zoomSource, "CameraZoom.ts", { loader: "ts" })
).code;
const { CameraZoom } = await import(
  `data:text/javascript;base64,${Buffer.from(zoomCode.replace('from "three"', `from ${JSON.stringify(import.meta.resolve("three"))}`)).toString("base64")}`
);

test("shortcuts preserve typing, browser commands, composition, and native button activation", () => {
  const key = (key, extra = {}) => ({
    key,
    code: key === " " ? "Space" : "",
    ...extra,
  });
  const editor = {
    closest: (selector) => (selector.includes("input") ? {} : null),
  };
  const button = {
    closest: (selector) => (selector.includes("button") ? {} : null),
  };
  for (const extra of [
    { target: editor },
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { isComposing: true },
    { repeat: true },
    { defaultPrevented: true },
  ]) {
    assert.equal(shortcutFor(key("f", extra)), undefined);
    assert.equal(shortcutFor(key("/", extra)), undefined);
  }
  assert.equal(shortcutFor(key(" ", { target: button })), undefined);
  assert.equal(shortcutFor(key("f", { target: button })), "focus");
  assert.equal(shortcutFor(key("F", { shiftKey: true })), "follow");
  assert.equal(shortcutFor(key("l")), "labels");
  assert.equal(shortcutFor(key("L", { shiftKey: true })), "placeLabels");
  assert.equal(
    shortcutFor(key("L", { shiftKey: true, target: editor })),
    undefined,
  );
  assert.equal(shortcutFor(key("/")), "search");
  assert.equal(shortcutFor(key("?", { shiftKey: true })), "help");
  assert.equal(shortcutFor(key(".")), "step");
  assert.equal(shortcutFor(key("3")), "rate16");
});

test("asset cycling wraps and handles filtered-out selections and empty rosters", () => {
  const assets = [{ id: "A" }, { id: "B" }, { id: "C" }];
  assert.equal(adjacentAsset(assets, "C", 1).id, "A");
  assert.equal(adjacentAsset(assets, "A", -1).id, "C");
  assert.equal(adjacentAsset(assets, "hidden", 1).id, "A");
  assert.equal(adjacentAsset(assets, null, -1).id, "C");
  assert.equal(adjacentAsset([], null, 1), undefined);
});

test("display preferences survive invalid storage and reveal underwater assets without mutating other layers", () => {
  const options = readViewOptions({
    getItem: () =>
      '{"labels":false,"grid":"wrong","domains":{"subsurface":false}}',
  });
  assert.equal(options.labels, false);
  assert.equal(
    options.placeLabels,
    false,
    "legacy combined-label preference is preserved",
  );
  const assetsOnly = readViewOptions({
    getItem: () => '{"labels":true,"placeLabels":false}',
  });
  assert.equal(assetsOnly.labels, true);
  assert.equal(assetsOnly.placeLabels, false);
  assert.equal(
    revealAsset(assetsOnly, "air").placeLabels,
    false,
    "focusing an asset preserves hidden place references",
  );
  assert.equal(options.grid, DEFAULT_VIEW.grid);
  assert.equal(
    options.friendlyRadarRings,
    true,
    "old preferences enable the new blue ring layer",
  );
  assert.equal(
    readViewOptions({ getItem: () => '{"friendlyRadarRings":false}' })
      .friendlyRadarRings,
    false,
  );
  assert.equal(options.domains.air, true);
  const revealed = revealAsset(options, "subsurface");
  assert.equal(revealed.bathymetry, true);
  assert.equal(revealed.domains.subsurface, true);
  assert.equal(revealed.labels, false);
  assert.equal(options.domains.subsurface, false);
  for (const storage of [
    { getItem: () => "broken" },
    {
      getItem: () => {
        throw new Error("blocked");
      },
    },
  ])
    assert.deepEqual(readViewOptions(storage), DEFAULT_VIEW);
  revealed.domains.air = false;
  assert.equal(DEFAULT_VIEW.domains.air, true);
});

test("route editing preserves coordinate precision and rejects missing values instead of turning them into zero", () => {
  const points = [
    [100.123456789, -200.987654321, -75.25],
    [0, -100, -50],
  ];
  assert.deepEqual(
    parseRoute(points.map((point) => point.join(", ")).join("\r\n")),
    points,
  );
  assert.deepEqual(parseRoute(" \n "), []);
  for (const text of [
    "1, , 3",
    "1, 2,",
    "1, 2",
    "1, 2, Infinity",
    "1, 2, 3\n4, x, 6",
  ])
    assert.throws(() => parseRoute(text), /Waypoint [12]:/);
});

function rendererState() {
  const changes = [];
  const instance = Object.assign(Object.create(TheaterRenderer.prototype), {
    world: {
      scenario: {},
      assets: [{ id: "SUB", position: [100, 200, -60], domain: "subsurface" }],
    },
    terrain: { metadata: { sampleSpacingMeters: 14.2 } },
    placeAnchor: null,
    selected: null,
    follow: false,
    camera: new THREE.PerspectiveCamera(),
    controls: { target: new THREE.Vector3(), update() {} },
    navigation: { clear() {} },
    zoomMotion: { cancel() {} },
    onFollowChange: (following) => changes.push(following),
    updateSelection() {},
    rebuildRoutes() {},
  });
  return { instance, changes };
}

test("focus selects the requested asset and targets its physical altitude; repeated selection keeps follow active", () => {
  const { instance, changes } = rendererState();
  instance.focus("SUB");
  assert.equal(instance.selected, "SUB");
  assert.deepEqual(instance.tween.targetTo.toArray(), [100, -60, -200]);
  assert.equal(instance.isFollowing(), true);
  instance.setSelected("SUB"); // React delivers the same selection after the click callback.
  assert.equal(instance.isFollowing(), true);
  assert.deepEqual(changes, [true]);
  instance.topDown();
  assert.equal(instance.isFollowing(), true);
  assert.deepEqual(changes, [true]);
  instance.setFollow(false);
  instance.focus("missing");
  assert.equal(instance.isFollowing(), false);
});

test("marker double-clicks always activate the asset anchor", () => {
  const { instance } = rendererState();
  const activations = [],
    selections = [];
  instance.onActivate = (id) => activations.push(id);
  instance.onSelect = (id) => selections.push(id);

  const previousDocument = globalThis.document;
  class Label extends EventTarget {
    style = { setProperty() {} };
    setAttribute() {}
    querySelector() {
      return { textContent: "" };
    }
  }
  globalThis.document = { createElement: () => new Label() };
  instance.scene = new THREE.Scene();
  instance.overlay = { appendChild() {} };
  try {
    const visual = instance.makeVisual({
      id: "SUB",
      name: "Submarine",
      team: "blue",
      domain: "subsurface",
    });
    visual.label.dispatchEvent(new Event("click"));
    visual.label.dispatchEvent(
      Object.assign(new Event("dblclick"), { shiftKey: false }),
    );
    visual.label.dispatchEvent(
      Object.assign(new Event("dblclick"), { shiftKey: true }),
    );
    assert.deepEqual(selections, ["SUB"]);
    assert.deepEqual(activations, ["SUB", "SUB"]);
    visual.stem.geometry.dispose();
    visual.stem.material.dispose();
    visual.trail.geometry.dispose();
    visual.trail.material.dispose();
  } finally {
    globalThis.document = previousDocument;
  }
});

test("orbiting and off-center wheel zoom retain the moving asset as the camera pivot", () => {
  const { instance } = rendererState();
  const doc = new EventTarget(),
    view = new EventTarget(),
    canvas = new EventTarget();
  Object.assign(doc, { defaultView: view, visibilityState: "visible" });
  Object.assign(canvas, {
    ownerDocument: doc,
    style: {},
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    setPointerCapture() {},
    releasePointerCapture() {},
  });
  canvas.addEventListener(
    "pointerdown",
    (event) => instance.beginPointerGesture(event),
    { capture: true },
  );
  const controls = new OrbitControls(instance.camera, canvas);
  instance.controls = controls;
  controls.enableDamping = true;
  controls.addEventListener("start", () => instance.beginCameraGesture());
  const zoom = new CameraZoom(
    instance.camera,
    controls,
    canvas,
    () => instance.beginZoomGesture(),
    (ray) => instance.zoomSurfacePoint(ray),
  );
  instance.zoomMotion = zoom;
  const event = (type, properties) =>
    Object.assign(new Event(type, { cancelable: true }), {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      ...properties,
    });
  const near = (actual, expected) =>
    assert.ok(actual.distanceTo(expected) < 1e-7);
  try {
    instance.focus("SUB");
    instance.camera.position.copy(instance.tween.to);
    controls.target.copy(instance.tween.targetTo);
    instance.tween = null;
    controls.update();
    const pivot = controls.target.clone();
    const before = instance.camera.position.clone();
    const range = before.distanceTo(pivot);
    canvas.dispatchEvent(
      event("pointerdown", {
        clientX: 200,
        clientY: 200,
        pageX: 200,
        pageY: 200,
      }),
    );
    doc.dispatchEvent(
      event("pointermove", {
        clientX: 330,
        clientY: 250,
        pageX: 330,
        pageY: 250,
      }),
    );
    doc.dispatchEvent(event("pointerup", {}));
    for (let i = 0; i < 120; i++) {
      controls.update();
      instance.synchronizeAnchor();
    }
    assert.equal(instance.isFollowing(), true);
    near(controls.target, pivot);
    assert.ok(
      instance.camera.position.distanceTo(before) > 10,
      "drag must orbit instead of locking the camera",
    );
    assert.ok(
      Math.abs(instance.camera.position.distanceTo(pivot) - range) < 1e-7,
    );

    canvas.dispatchEvent(
      event("wheel", {
        clientX: 700,
        clientY: 100,
        deltaY: -100,
        deltaMode: 0,
      }),
    );
    for (let i = 0; i < 120; i++) {
      zoom.update(1 / 60);
      controls.update();
      instance.synchronizeAnchor();
    }
    assert.ok(instance.camera.position.distanceTo(pivot) < range);
    near(controls.target, pivot);
    assert.equal(instance.isFollowing(), true);

    const offset = instance.camera.position.clone().sub(controls.target);
    instance.world.assets[0].position = [180, 150, -40];
    instance.synchronizeAnchor();
    near(controls.target, new THREE.Vector3(180, -40, -150));
    near(instance.camera.position.clone().sub(controls.target), offset);
    instance.beginPointerGesture(event("pointerdown", { button: 2 }));
    assert.equal(
      instance.isFollowing(),
      false,
      "right-drag explicitly releases the anchor for free panning",
    );
  } finally {
    controls.dispose();
    zoom.dispose();
  }
});

test("Center theater releases the anchor, cancels motion, and returns to the terrain center", () => {
  const { instance, changes } = rendererState();
  instance.world.scenario.camera = {
    position: [19000, 19000, 24000],
    target: [0, 0, 1500],
  };
  instance.world.time = 42;
  instance.focus("SUB");
  instance.camera.position.copy(instance.tween.to);
  instance.controls.target.copy(instance.tween.targetTo);
  instance.centerTheater();
  assert.equal(instance.isFollowing(), false);
  assert.deepEqual(changes, [true, false]);
  assert.deepEqual(instance.tween.targetTo.toArray(), [0, 0, 0]);
  assert.deepEqual(instance.tween.to.toArray(), [19000, 19000, 22500]);
  assert.equal(instance.world.time, 42);
  assert.equal(instance.selected, "SUB");
  instance.camera.position.copy(instance.tween.to);
  instance.controls.target.copy(instance.tween.targetTo);
  instance.world.assets[0].position = [800, 500, -70];
  instance.synchronizeAnchor();
  assert.deepEqual(instance.controls.target.toArray(), [0, 0, 0]);
});

test("reference locations keep a fixed geographic orbit pivot across React selection synchronization and reset", () => {
  const { instance } = rendererState();
  instance.terrain.metadata.sampleSpacingMeters = 976.5625;
  instance.focusPlace([123456, 234567, 2500]);
  assert.equal(instance.follow, true);
  assert.deepEqual(instance.tween.targetTo.toArray(), [123456, 2500, -234567]);
  assert.ok(instance.tween.to.distanceTo(instance.tween.targetTo) > 19000);
  // SceneView synchronizes the cleared asset selection after focusing the place.
  instance.setSelected(null);
  assert.equal(instance.follow, true);
  instance.tween = null;
  instance.controls.target.copy(instance.placeAnchor);
  const before = instance.camera.position.clone();
  instance.controls.target.x += 10;
  instance.camera.position.x += 10;
  instance.synchronizeAnchor();
  assert.deepEqual(instance.controls.target.toArray(), [123456, 2500, -234567]);
  assert.deepEqual(instance.camera.position.toArray(), before.toArray());
  instance.centerTheater();
  assert.equal(instance.follow, false);
  assert.deepEqual(instance.tween.targetTo.toArray(), [0, 0, 0]);
  instance.setSelected(null, true);
  assert.equal(instance.placeAnchor, null);
});

test("paused asset and place markers match the rendered camera during repeated orbit, pan, zoom, and idle frames", () => {
  const { instance } = rendererState();
  const coordinates = [
    [10000, -10000, 0],
    [0, -2000, 500],
    [-20000, 30000, 6000],
    [14000, 9000, -150],
  ];
  instance.world = {
    assets: coordinates.map((position, i) => ({
      id: String(i),
      position: [...position],
      domain: ["surface", "ground", "air", "subsurface"][i],
    })),
    scenario: {
      labels: [
        {
          name: "Fixed reference",
          kind: "island",
          position: [12000, 13000, 0],
        },
      ],
    },
  };
  const original = structuredClone(instance.world);
  const element = () => ({ style: {}, classList: { toggle() {} } });
  instance.visuals = new Map(
    instance.world.assets.map((a) => {
      const root = new THREE.Group();
      root.position.set(a.position[0], a.position[2], -a.position[1]);
      return [
        a.id,
        {
          root,
          label: element(),
          stem: {},
          trail: {},
          goal: {},
          goalMarker: element(),
          goalPoint: null,
        },
      ];
    }),
  );
  instance.placeLabels = [element()];
  instance.host = { clientWidth: 1200, clientHeight: 800 };
  instance.options = {
    labels: true,
    domains: { air: true, ground: true, surface: true, subsurface: true },
  };
  instance.camera = new THREE.PerspectiveCamera(43, 1200 / 800, 1, 6000000);
  instance.camera.position.set(350000, 650000, 800000);
  instance.camera.lookAt(0, 0, 0);
  instance.camera.updateMatrixWorld();
  instance.controls = {
    target: new THREE.Vector3(),
    update() {
      instance.camera.lookAt(this.target);
      return false;
    },
  };
  instance.routes = new THREE.Group();
  instance.navigation = { update: () => false };
  instance.navigationDelta = new THREE.Vector3();
  instance.zoomMotion = { translateAnchor() {}, update: () => false };
  instance.frames = 0;
  instance.statsAt = 0;
  instance.lastFrame = 0;
  instance.onStats = () => {};
  instance.renderer = {
    render(_scene, camera) {
      // WebGLRenderer updates matrices before drawing 3D terrain and route geometry.
      camera.updateMatrixWorld();
    },
  };
  const assertMarker = (label, point, enabled = true) => {
    const projected = point.clone().project(instance.camera);
    const expectedX = (projected.x * 0.5 + 0.5) * 1200;
    const expectedY = (-projected.y * 0.5 + 0.5) * 800;
    const pixels = label.style.transform.match(
      /translate\(([^p]+)px,([^p]+)px\)/,
    );
    const error = Math.hypot(
      Number(pixels[1]) - expectedX,
      Number(pixels[2]) - expectedY,
    );
    assert.ok(
      error < 1e-6,
      `marker differs from its rendered world position by ${error.toFixed(2)} pixels`,
    );
    const visible =
      enabled &&
      projected.z < 1 &&
      projected.z > -1 &&
      Math.abs(projected.x) < 1.25 &&
      Math.abs(projected.y) < 1.25;
    assert.equal(label.style.display, visible ? "" : "none");
  };
  for (let i = 0; i < 100; i++) {
    const range = i % 2 ? 800000 : 40000;
    const angle = i * 0.37;
    instance.camera.position.set(
      Math.sin(angle) * range,
      range * 0.65,
      Math.cos(angle) * range,
    );
    instance.controls.target.set(i * 800, 0, -i * 1200);
    instance.follow = i % 3 === 0;
    instance.selected = "3";
    instance.placeAnchor =
      i % 5 === 0 ? new THREE.Vector3(12000, 0, -13000) : null;
    instance.renderFrame((i + 1) * 17);
    for (const visual of instance.visuals.values())
      assertMarker(visual.label, visual.root.position);
    assertMarker(instance.placeLabels[0], new THREE.Vector3(12000, 0, -13000));
  }
  // Paused, on-demand rendering must also leave the final frame aligned.
  instance.renderFrame(1717);
  for (const visual of instance.visuals.values())
    assertMarker(visual.label, visual.root.position);
  instance.options.placeLabels = false;
  instance.renderFrame(1734);
  assertMarker(
    instance.placeLabels[0],
    new THREE.Vector3(12000, 0, -13000),
    false,
  );
  for (const visual of instance.visuals.values())
    assertMarker(visual.label, visual.root.position);
  assert.equal(
    instance.options.labels,
    true,
    "hiding places does not hide asset names",
  );
  assert.deepEqual(
    instance.world,
    original,
    "camera movement must not change simulation coordinates",
  );
});

test("hiding place names keeps facility markers, outlines and features", () => {
  const instance = Object.create(TheaterRenderer.prototype);
  instance.annotations = new THREE.Group();
  instance.siteHighlight = new THREE.Group();
  instance.threats = new THREE.Group();
  instance.grid = new THREE.Group();
  instance.friendlyRadarRings = new THREE.Group();
  instance.contours = new THREE.Group();
  instance.water = { material: { uniforms: { uOpacity: { value: 1 } } } };
  instance.hoveredPlace = null;
  instance.rebuildRoutes = () => {};
  instance.updateSelection = () => {};
  instance.setOptions({ ...DEFAULT_VIEW, placeLabels: false });
  assert.equal(instance.annotations.visible, true);
  assert.equal(instance.siteHighlight.visible, true);
  assert.equal(instance.options.labels, true);
  assert.equal(instance.threats.visible, false, "threat rings are opt-in");
  assert.equal(
    instance.friendlyRadarRings.visible,
    true,
    "blue rings are visible without a selection",
  );
  instance.setOptions({ ...DEFAULT_VIEW, threats: true });
  assert.equal(instance.threats.visible, true);
  instance.setOptions({
    ...DEFAULT_VIEW,
    friendlyRadarRings: false,
    threats: true,
  });
  assert.equal(instance.friendlyRadarRings.visible, false);
  assert.equal(
    instance.threats.visible,
    true,
    "red and blue layers are independent",
  );
});

test("persistent blue ring geometry survives selection and is rebuilt only for changed station content", () => {
  const instance = Object.create(TheaterRenderer.prototype);
  instance.friendlyRadarRings = new THREE.Group();
  instance.threats = new THREE.Group();
  instance.scene = new THREE.Scene();
  instance.terrain = {
    metadata: {
      width: 2,
      height: 2,
      widthMeters: 1000000,
      heightMeters: 1000000,
    },
    elevations: new Float32Array(4).fill(-100),
  };
  instance.clipToBoundary = (m) => m;
  instance.invalidate = () => {};
  instance.updateSiteHighlight = () => {};
  const places = [
    {
      id: "xiyu",
      name: "Xiyu Radar Station",
      kind: "military-site",
      position: [0, 0, 0],
      radar: { models: [] },
    },
  ];
  instance.world = { scenario: { labels: places } };
  instance.radarVolume = null;
  instance.radarPreview = null;
  instance.updateFriendlyRadarRings(places);
  const ring = instance.friendlyRadarRings.children[0];
  assert.ok(ring);
  instance.setSelectedPlace(0);
  instance.setSelectedPlace(null);
  assert.equal(instance.friendlyRadarRings.children[0], ring);
  assert.equal(
    ring.visible,
    true,
    "clearing a selection does not hide the blue ring",
  );
  instance.updateFriendlyRadarRings(places);
  assert.equal(
    instance.friendlyRadarRings.children[0],
    ring,
    "world heartbeats reuse geometry",
  );
  let disposed = false;
  ring.geometry.addEventListener("dispose", () => (disposed = true));
  instance.updateFriendlyRadarRings([]);
  assert.equal(disposed, true);
  assert.equal(instance.friendlyRadarRings.children.length, 0);
});

test("Center theater returns local harbour exercises to their harbour camera target", () => {
  const { instance } = rendererState();
  instance.world.scenario = {
    harbour: { id: "local" },
    camera: { position: [10000, 4000, -130000], target: [8000, 0, -133000] },
  };
  instance.centerTheater();
  assert.deepEqual(instance.tween.targetTo.toArray(), [8000, 0, -133000]);
  assert.deepEqual(instance.tween.to.toArray(), [10000, 4000, -130000]);
  assert.equal(instance.isFollowing(), false);
});

test("road orders draw the planned bends close up and only an arrow at overview scale", () => {
  const { instance } = rendererState();
  const asset = {
    id: "CAR",
    team: "blue",
    domain: "ground",
    status: "patrolling",
    position: [0, 0, 11.5],
    route: [[1000, 1000, 0]],
    loop: false,
    roadPath: [
      [0, 0, 11.5],
      [1000, 0, 11.5],
      [1000, 1000, 11.5],
    ],
  };
  instance.world = { assets: [asset], scenario: {} };
  const original = structuredClone(instance.world);
  instance.options = { ...DEFAULT_VIEW, routes: true };
  instance.selected = asset.id;
  instance.terrain = {
    metadata: { width: 2, height: 2, widthMeters: 10000, heightMeters: 10000 },
    elevations: new Float32Array([10, 10, 10, 10]),
  };
  instance.routes = new THREE.Group();
  instance.roadDetail = false;
  instance.host = { clientWidth: 1000, clientHeight: 800 };
  instance.visuals = new Map();
  TheaterRenderer.prototype.rebuildRoutes.call(instance);
  assert.equal(
    instance.routes.children.length,
    3,
    "one cased road line and one ordered destination, not a marker at every road vertex",
  );
  const road = instance.routes.children[1];
  const positions = road.geometry.attributes.instanceStart;
  assert.equal(positions.count, 2, "two road segments");
  assert.deepEqual(
    [positions.getX(1), positions.getZ(1) + 0], // -north: avoid -0
    [1000, 0],
    "route includes the road elbow",
  );
  assert.equal(road.visible, false);
  const element = () => ({ style: {}, classList: { toggle() {} } });
  const visual = {
    root: new THREE.Group(),
    label: element(),
    goalMarker: element(),
    stem: {},
    trail: {},
    goalPoint: new THREE.Vector3(1000, 15, -1000),
    goal: new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(18), 3),
      ),
    ),
  };
  visual.root.position.set(0, 11.5, 0);
  instance.visuals = new Map([[asset.id, visual]]);
  // Halfway up the second road leg: the first leg is driven and hidden.
  asset.roadCursor = 2;
  visual.root.position.set(1000, 11.5, -500);
  TheaterRenderer.prototype.trimRoadRoutes.call(instance);
  assert.equal(road.geometry.instanceCount, 1, "driven road leg is hidden");
  const end = road.geometry.attributes.instanceEnd;
  assert.deepEqual(
    [end.getX(0), end.getZ(0)],
    [1000, -500],
    "remaining route starts at the unit",
  );
  delete asset.roadCursor;
  visual.root.position.set(0, 11.5, 0);
  instance.placeLabels = [];
  instance.host = { clientWidth: 1000, clientHeight: 800 };
  instance.camera = new THREE.PerspectiveCamera(43, 1.25, 1, 6000000);
  instance.controls = {
    target: new THREE.Vector3(),
    update() {
      instance.camera.lookAt(this.target);
      return false;
    },
  };
  instance.navigation = { update: () => false };
  instance.navigationDelta = new THREE.Vector3();
  instance.zoomMotion = { translateAnchor() {}, update: () => false };
  instance.frames = instance.statsAt = instance.lastFrame = 0;
  instance.renderer = { render() {} };
  instance.onStats = () => {};
  for (const [range, detailed] of [
    [100000, false],
    [5000, true],
    [15000, true],
    [100000, false],
  ]) {
    instance.camera.position.set(0, range, 1);
    instance.renderFrame(instance.lastFrame + 17);
    assert.equal(road.visible, detailed);
    assert.equal(instance.routes.children[0].visible, detailed);
    assert.equal(instance.routes.children[2].visible, detailed);
    assert.equal(visual.goal.visible, !detailed);
  }
  assert.deepEqual(
    instance.world,
    original,
    "zoom never rewrites the simulation route",
  );
});
