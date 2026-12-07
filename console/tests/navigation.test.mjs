import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { transformWithEsbuild } from "vite";

const source = await readFile(
  new URL("../src/scene/CameraNavigation.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "CameraNavigation.ts", {
  loader: "ts",
});
const threeUrl = new URL(
  "../node_modules/three/build/three.module.js",
  import.meta.url,
).href;
const { CameraNavigation, configureMapMouse } = await import(
  `data:text/javascript;base64,${Buffer.from(code.replace('from "three"', `from ${JSON.stringify(threeUrl)}`)).toString("base64")}`
);
const zoomSource = await readFile(
  new URL("../src/scene/CameraZoom.ts", import.meta.url),
  "utf8",
);
const zoomCode = (
  await transformWithEsbuild(zoomSource, "CameraZoom.ts", { loader: "ts" })
).code;
const { CameraZoom } = await import(
  `data:text/javascript;base64,${Buffer.from(zoomCode.replace('from "three"', `from ${JSON.stringify(threeUrl)}`)).toString("base64")}`
);

function event(type, properties = {}) {
  return Object.assign(new Event(type, { cancelable: true }), {
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...properties,
  });
}
function setup(position = new THREE.Vector3(0, 1000, 1000)) {
  const doc = new EventTarget(),
    view = new EventTarget(),
    canvas = new EventTarget();
  Object.assign(doc, {
    defaultView: view,
    visibilityState: "visible",
    activeElement: canvas,
  });
  Object.assign(canvas, {
    ownerDocument: doc,
    style: {},
    clientWidth: 800,
    clientHeight: 600,
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 600 };
    },
    focus() {
      doc.activeElement = canvas;
    },
    setPointerCapture() {},
    releasePointerCapture() {},
  });
  const camera = new THREE.PerspectiveCamera(43, 4 / 3, 1, 180000),
    target = new THREE.Vector3();
  camera.position.copy(position);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  let manual = 0;
  const navigation = new CameraNavigation(
    camera,
    target,
    canvas,
    () => manual++,
  );
  const key = (type, code, extra = {}) => {
    const e = event(type, { code, ...extra });
    view.dispatchEvent(e);
    return e;
  };
  return {
    doc,
    view,
    canvas,
    camera,
    target,
    navigation,
    key,
    manual: () => manual,
  };
}
const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);

test("WASD translates camera and pivot relative to heading without changing altitude or zoom", () => {
  const s = setup(new THREE.Vector3(1000, 1000, 0));
  try {
    const before = s.camera.position.clone(),
      offset = before.clone().sub(s.target);
    assert.equal(s.key("keydown", "KeyW").defaultPrevented, true);
    assert.equal(s.navigation.update(1 / 60), true);
    assert.ok(s.camera.position.x < before.x);
    near(s.camera.position.z, before.z);
    near(s.camera.position.y, before.y);
    assert.ok(
      s.camera.position.clone().sub(s.target).distanceTo(offset) < 1e-7,
    );
    assert.ok(s.manual() > 0);
    s.key("keyup", "KeyW");
    assert.equal(s.navigation.update(1 / 60), true);
    for (let i = 0; i < 240; i++) s.navigation.update(1 / 60);
    assert.equal(s.navigation.update(1 / 60), false);
  } finally {
    s.navigation.dispose();
  }
});

test("movement is frame-rate independent and diagonals do not move faster", () => {
  function travel(frames, codes = ["KeyW"], fast = false) {
    const s = setup(),
      before = s.camera.position.clone();
    try {
      codes.forEach((code) => s.key("keydown", code, { shiftKey: fast }));
      for (let i = 0; i < frames; i++) s.navigation.update(1 / frames);
      return s.camera.position.distanceTo(before);
    } finally {
      s.navigation.dispose();
    }
  }
  near(travel(30), travel(120));
  near(travel(60), travel(60, ["KeyW", "KeyD"]));
  near(travel(60, ["KeyW"], true), travel(60) * 3);
});

test("top-down movement remains stable and Q/E change altitude without changing orientation", () => {
  const s = setup(new THREE.Vector3(0, 1000, 0.001));
  try {
    s.key("keydown", "KeyW");
    s.navigation.update(1 / 60);
    assert.ok(s.camera.position.z < 0.001);
    assert.ok(s.camera.position.toArray().every(Number.isFinite));
    s.key("keyup", "KeyW");
    const offset = s.camera.position.clone().sub(s.target),
      before = s.camera.position.y;
    s.key("keydown", "KeyE");
    s.navigation.update(1 / 60);
    assert.ok(s.camera.position.y > before);
    assert.ok(
      s.camera.position.clone().sub(s.target).distanceTo(offset) < 1e-7,
    );
    s.key("keydown", "KeyQ");
    for (let i = 0; i < 240; i++) s.navigation.update(1 / 60);
    assert.equal(s.navigation.update(1 / 60), false);
  } finally {
    s.navigation.dispose();
  }
});

test("typing and browser shortcuts do not move the camera or consume keys", () => {
  const s = setup();
  try {
    s.doc.activeElement = { closest: () => ({}) };
    assert.equal(s.key("keydown", "KeyW").defaultPrevented, false);
    assert.equal(s.navigation.update(1 / 60), false);
    s.doc.activeElement = s.canvas;
    assert.equal(
      s.key("keydown", "KeyW", { metaKey: true }).defaultPrevented,
      false,
    );
    assert.equal(
      s.key("keydown", "KeyA", { ctrlKey: true }).defaultPrevented,
      false,
    );
    assert.equal(s.navigation.update(1 / 60), false);
  } finally {
    s.navigation.dispose();
  }
});

test("blur, hidden tabs, editor focus and disposal release held movement keys", () => {
  const s = setup();
  const start = () => {
    s.key("keydown", "KeyW");
    s.navigation.update(1 / 60);
  };
  try {
    start();
    s.view.dispatchEvent(new Event("blur"));
    assert.equal(s.navigation.update(1 / 60), false);
    start();
    s.doc.visibilityState = "hidden";
    s.doc.dispatchEvent(new Event("visibilitychange"));
    s.doc.visibilityState = "visible";
    assert.equal(s.navigation.update(1 / 60), false);
    start();
    s.doc.activeElement = { closest: () => ({}) };
    assert.equal(s.navigation.update(1 / 60), false);
    s.doc.activeElement = s.canvas;
    assert.equal(s.navigation.update(1 / 60), false);
    start();
    s.navigation.dispose();
    start();
    assert.equal(s.navigation.update(1 / 60), false);
  } finally {
    s.navigation.dispose();
  }
});

test("resuming after a stalled frame cannot cause a large camera jump", () => {
  const a = setup(),
    b = setup();
  try {
    a.key("keydown", "KeyW");
    b.key("keydown", "KeyW");
    a.navigation.update(15);
    b.navigation.update(0.05);
    assert.ok(a.camera.position.distanceTo(b.camera.position) < 1e-7);
  } finally {
    a.navigation.dispose();
    b.navigation.dispose();
  }
});

test("movement accelerates, eases direction changes, and brakes briefly on release", () => {
  const s = setup();
  try {
    s.key("keydown", "KeyW");
    const first = s.camera.position.clone();
    s.navigation.update(1 / 60);
    const firstStep = s.camera.position.distanceTo(first);
    let previous = s.camera.position.clone();
    for (let i = 0; i < 30; i++) s.navigation.update(1 / 60);
    previous.copy(s.camera.position);
    s.navigation.update(1 / 60);
    const cruiseStep = s.camera.position.distanceTo(previous);
    assert.ok(
      firstStep < cruiseStep * 0.2,
      "avoid a full-speed jump on keydown",
    );
    s.key("keyup", "KeyW");
    previous.copy(s.camera.position);
    s.navigation.update(1 / 60);
    const releaseStep = s.camera.position.distanceTo(previous);
    assert.ok(
      releaseStep > 0 && releaseStep < cruiseStep,
      "release must decelerate rather than snap",
    );
    for (let i = 0; i < 240; i++) s.navigation.update(1 / 60);
    assert.equal(s.navigation.update(1 / 60), false);
    s.key("keydown", "KeyW");
    for (let i = 0; i < 30; i++) s.navigation.update(1 / 60);
    s.key("keyup", "KeyW");
    s.key("keydown", "KeyS");
    const before = s.camera.position.clone();
    s.navigation.update(1 / 60);
    assert.ok(
      s.camera.position.z < before.z,
      "reverse through zero velocity smoothly",
    );
  } finally {
    s.navigation.dispose();
  }
});

test("WASD release has a noticeable, smoothly decreasing glide across frame rates", () => {
  function coast(frames) {
    const s = setup();
    try {
      s.key("keydown", "KeyW");
      for (let i = 0; i < 60; i++) s.navigation.update(1 / 60);
      const before = s.camera.position.clone();
      s.navigation.update(1 / 60);
      const cruising = s.camera.position.distanceTo(before);
      s.key("keyup", "KeyW");
      let previous = s.camera.position.clone(),
        last = cruising,
        quarterStep;
      for (let i = 0; i < frames; i++) {
        s.navigation.update(1 / frames);
        const distance = s.camera.position.distanceTo(previous);
        assert.ok(distance <= last / (i ? 1 : 60 / frames) + 1e-7);
        last = distance;
        previous.copy(s.camera.position);
        if (i === Math.round(frames * 0.25) - 1)
          quarterStep = (distance * frames) / 60;
      }
      assert.ok(
        quarterStep > cruising * 0.18,
        "retain perceptible motion a quarter-second after release",
      );
      assert.ok(
        (last * frames) / 60 < cruising * 0.01,
        "settle gently rather than drifting indefinitely",
      );
      return s.camera.position.clone();
    } finally {
      s.navigation.dispose();
    }
  }
  assert.ok(coast(60).distanceTo(coast(120)) < 1e-7);
});

function zoomSetup(position, overlay) {
  const s = setup(position);
  const controls = {
    target: s.target,
    minDistance: 12,
    maxDistance: 85000,
    enabled: true,
    enableZoom: true,
  };
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let anchor;
  const zoom = new CameraZoom(
    s.camera,
    controls,
    s.canvas,
    () => {},
    (ray) => {
      anchor = ray.intersectPlane(plane, new THREE.Vector3());
      return anchor;
    },
    overlay,
  );
  return {
    ...s,
    controls,
    zoom,
    anchor: () => anchor,
    dispose() {
      zoom.dispose();
      s.navigation.dispose();
    },
  };
}

test("zoom buttons ease quickly with larger overview steps and finer close-up steps", () => {
  function ratio(distance) {
    const s = zoomSetup(new THREE.Vector3(0, 0, distance));
    try {
      s.zoom.step("in");
      near(s.camera.position.length(), distance);
      s.zoom.update(1 / 60);
      assert.ok(
        s.camera.position.length() < distance &&
          s.camera.position.length() > distance * 0.8,
      );
      for (let i = 0; i < 90; i++) s.zoom.update(1 / 60);
      return s.camera.position.distanceTo(s.target) / distance;
    } finally {
      s.dispose();
    }
  }
  const far = ratio(50000),
    close = ratio(60);
  assert.ok(
    far < 0.75,
    "overview zoom should cover more distance than the old 25% step",
  );
  assert.ok(close > 0.85 && close < 1, "close-up zoom should be more precise");
});

test("wheel zoom keeps the surface beneath the cursor fixed on screen", () => {
  const s = zoomSetup(new THREE.Vector3(0, 1000, 1000));
  try {
    const wheel = event("wheel", {
      clientX: 600,
      clientY: 360,
      deltaY: -100,
      deltaMode: 0,
    });
    s.canvas.dispatchEvent(wheel);
    assert.equal(wheel.defaultPrevented, true);
    const before = s.anchor().clone().project(s.camera);
    for (let i = 0; i < 90; i++) s.zoom.update(1 / 60);
    s.camera.updateMatrixWorld();
    const after = s.anchor().clone().project(s.camera);
    near(before.x, after.x);
    near(before.y, after.y);
  } finally {
    s.dispose();
  }
});

test("scrolling over a place label or marker zooms instead of stalling", () => {
  const overlay = new EventTarget();
  const s = zoomSetup(new THREE.Vector3(0, 1000, 1000), overlay);
  try {
    const range = s.camera.position.distanceTo(s.target);
    const wheel = event("wheel", { clientX: 600, clientY: 360, deltaY: -100, deltaMode: 0 });
    overlay.dispatchEvent(wheel);
    assert.equal(wheel.defaultPrevented, true);
    for (let i = 0; i < 90; i++) s.zoom.update(1 / 60);
    assert.ok(s.camera.position.distanceTo(s.target) < range * 0.95);
  } finally {
    s.dispose();
  }
});

test("reversing zoom immediately reverses a still-pending zoom goal", () => {
  const s = zoomSetup(new THREE.Vector3(0, 0, 10000));
  try {
    for (let i = 0; i < 10; i++) s.zoom.step("out");
    s.zoom.update(1 / 60);
    const before = s.camera.position.distanceTo(s.target);
    s.zoom.step("in");
    s.zoom.update(1 / 60);
    assert.ok(s.camera.position.distanceTo(s.target) < before);
  } finally {
    s.dispose();
  }
});

test("repeated zoom respects bounds and loses momentum immediately on blur", () => {
  const s = zoomSetup(new THREE.Vector3(0, 0, 50000));
  try {
    for (let i = 0; i < 100; i++) s.zoom.step("in");
    const before = s.camera.position.length();
    s.zoom.update(1 / 60);
    assert.ok(
      s.camera.position.length() > before * 0.8,
      "batched wheel input must not teleport",
    );
    for (let i = 0; i < 300; i++) {
      s.zoom.update(1 / 60);
      assert.ok(s.camera.position.distanceTo(s.target) >= 12 - 1e-7);
    }
    near(s.camera.position.distanceTo(s.target), 12);
    for (let i = 0; i < 100; i++) s.zoom.step("out");
    for (let i = 0; i < 300; i++) {
      s.zoom.update(1 / 60);
      assert.ok(s.camera.position.distanceTo(s.target) <= 85000 + 1e-7);
    }
    near(s.camera.position.distanceTo(s.target), 85000);
    s.zoom.step("in");
    s.view.dispatchEvent(new Event("blur"));
    assert.equal(s.zoom.update(1 / 60), false);
  } finally {
    s.dispose();
  }
});

test("middle and right mouse drag pan the real OrbitControls without dollying or orbiting", () => {
  for (const button of [1, 2]) {
    const s = setup(),
      controls = new OrbitControls(s.camera, s.canvas);
    configureMapMouse(controls);
    try {
      const offset = s.camera.position.clone().sub(controls.target),
        height = s.camera.position.y;
      const start = event("pointerdown", {
        pointerId: 1,
        pointerType: "mouse",
        button,
        clientX: 200,
        clientY: 200,
        pageX: 200,
        pageY: 200,
      });
      s.canvas.dispatchEvent(start);
      s.doc.dispatchEvent(
        event("pointermove", {
          pointerId: 1,
          pointerType: "mouse",
          clientX: 300,
          clientY: 250,
          pageX: 300,
          pageY: 250,
        }),
      );
      s.doc.dispatchEvent(
        event("pointerup", { pointerId: 1, pointerType: "mouse", button }),
      );
      assert.ok(controls.target.length() > 1);
      near(s.camera.position.y, height);
      assert.ok(
        s.camera.position.clone().sub(controls.target).distanceTo(offset) <
          1e-7,
      );
      if (button === 1)
        assert.equal(
          start.defaultPrevented,
          true,
          "disable browser middle-click autoscroll",
        );
    } finally {
      controls.dispose();
      s.navigation.dispose();
    }
  }
});
