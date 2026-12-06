import assert from "node:assert/strict";
import test from "node:test";
import {
  readFile,
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transformWithEsbuild } from "vite";

const source = await readFile(
  new URL("../src/scene/RenderLoop.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "RenderLoop.ts", {
  loader: "ts",
});
const { RenderLoop } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);
const types = await readFile(
  new URL("../src/simulation/types.ts", import.meta.url),
  "utf8",
);
const typesCode = (
  await transformWithEsbuild(types, "types.ts", { loader: "ts" })
).code;
const { worldStateKey } = await import(
  `data:text/javascript;base64,${Buffer.from(typesCode).toString("base64")}`
);

test("freshness heartbeats do not redraw paused worlds, while edits and replay boundaries still do", () => {
  const first = {
    run_id: "one",
    seq: 1,
    sent_at: 100,
    sensor_time: 100,
    tick: 0,
    assets: [{ id: "A", cruiseSpeed: 2 }],
  };
  const heartbeat = { ...first, seq: 2, sent_at: 101, sensor_time: 101 };
  assert.equal(worldStateKey(first), worldStateKey(heartbeat));
  assert.notEqual(
    worldStateKey(first),
    worldStateKey({ ...heartbeat, assets: [{ id: "A", cruiseSpeed: 3 }] }),
  );
  assert.notEqual(
    worldStateKey(first),
    worldStateKey({ ...heartbeat, tick: 1 }),
  );
  assert.notEqual(
    worldStateKey(first),
    worldStateKey({ ...heartbeat, run_id: "replay" }),
  );
  const token = { ...first, state_id: "state-1" };
  assert.equal(
    worldStateKey(token),
    worldStateKey({ ...heartbeat, state_id: "state-1" }),
  );
  assert.notEqual(
    worldStateKey(token),
    worldStateKey({ ...token, state_id: "state-2" }),
  );
});

function clock(draw) {
  const document = new EventTarget(),
    pending = new Map();
  document.visibilityState = "visible";
  let id = 0,
    idle = 0;
  const loop = new RenderLoop(draw, () => idle++, {
    document,
    requestAnimationFrame(callback) {
      pending.set(++id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      pending.delete(id);
    },
  });
  return {
    loop,
    pending,
    document,
    idle: () => idle,
    advance(now) {
      const callbacks = [...pending.values()];
      pending.clear();
      callbacks.forEach((callback) => callback(now));
    },
  };
}

test("rendering coalesces changes and stops scheduling when the view is idle", () => {
  let draws = 0;
  const c = clock(() => {
    draws++;
    return false;
  });
  for (let i = 0; i < 20; i++) c.loop.invalidate();
  assert.equal(c.pending.size, 1);
  c.advance(0);
  assert.equal(draws, 1);
  assert.equal(c.pending.size, 0);
  for (let time = 16; time <= 1000; time += 16) c.advance(time);
  assert.equal(
    draws,
    1,
    "an unchanged paused view must consume no more GPU frames",
  );
  c.loop.invalidate();
  c.advance(1010);
  assert.equal(draws, 2, "new input must wake an idle view");
  c.loop.dispose();
});

test("active rendering is capped near 60 fps and hidden tabs stop immediately", () => {
  let draws = 0;
  const c = clock(() => {
    draws++;
    return true;
  });
  c.loop.invalidate();
  for (let frame = 0; frame < 240; frame++) c.advance((frame * 1000) / 240);
  assert.ok(
    draws >= 58 && draws <= 61,
    `expected ~60 draws on a 240 Hz display; got ${draws}`,
  );
  c.document.visibilityState = "hidden";
  c.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(c.pending.size, 0);
  const previous = draws;
  c.loop.invalidate();
  c.advance(1100);
  assert.equal(draws, previous);
  c.document.visibilityState = "visible";
  c.document.dispatchEvent(new Event("visibilitychange"));
  c.advance(1200);
  assert.equal(draws, previous + 1);
  c.loop.dispose();
  c.loop.invalidate();
  assert.equal(c.pending.size, 0);
});

test("an invalidation during a draw is retained for asynchronously arriving terrain", () => {
  let draws = 0;
  const c = clock(() => {
    if (++draws === 1) c.loop.invalidate();
    return false;
  });
  c.loop.invalidate();
  c.advance(0);
  c.advance(20);
  assert.equal(draws, 2);
  assert.equal(c.pending.size, 0);
  c.loop.dispose();
});
