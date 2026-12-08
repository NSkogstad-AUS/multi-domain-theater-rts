import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithEsbuild } from "vite";

const source = await readFile(
  new URL("../src/ui/theme.ts", import.meta.url),
  "utf8",
);
const { code } = await transformWithEsbuild(source, "theme.ts", {
  loader: "ts",
});
const { readTheme, saveTheme, applyTheme, THEME_KEY } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);

function environment(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
}

test("appearance follows the system until a valid explicit choice is saved", (t) => {
  let light = true;
  const entries = new Map();
  environment(t, {
    matchMedia: () => ({ matches: light }),
    localStorage: {
      getItem: (key) => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
    },
  });
  assert.equal(readTheme(), "light");
  light = false;
  assert.equal(readTheme(), "dark");
  saveTheme("light");
  assert.equal(
    readTheme(),
    "light",
    "saved light choice overrides a dark system",
  );
  saveTheme("dark");
  light = true;
  assert.equal(
    readTheme(),
    "dark",
    "saved dark choice survives reload on a light system",
  );
  entries.set(THEME_KEY, "invalid");
  assert.equal(
    readTheme(),
    "light",
    "invalid preferences fall back to the system",
  );
});

test("blocked storage does not prevent reading or switching appearance", (t) => {
  environment(t, {
    matchMedia: undefined,
    localStorage: {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    },
  });
  assert.equal(readTheme(), "dark");
  assert.doesNotThrow(() => saveTheme("light"));
});

test("appearance updates the page, native controls and browser theme together", (t) => {
  let color;
  const root = { dataset: {}, style: {} };
  environment(t, {
    document: {
      documentElement: root,
      querySelector: () => ({
        setAttribute: (name, value) => {
          color = value;
        },
      }),
    },
  });
  applyTheme("light");
  assert.equal(root.dataset.theme, "light");
  assert.equal(root.style.colorScheme, "light");
  assert.equal(color, "#f5f5f3");
  applyTheme("dark");
  assert.equal(root.dataset.theme, "dark");
  assert.equal(root.style.colorScheme, "dark");
  assert.equal(color, "#191919");
});

test("light theme text and control boundaries stay legible on neutral surfaces", async () => {
  const css = await readFile(
    new URL("../src/themes.css", import.meta.url),
    "utf8",
  );
  const tokens = Object.fromEntries(
    [...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]),
  );
  const resolve = (key) =>
    tokens[key].startsWith("var(")
      ? resolve(tokens[key].slice(4, -1))
      : tokens[key];
  const luminance = (hex) => {
    const [r, g, b] = hex
      .slice(1)
      .match(/../g)
      .map((c) => parseInt(c, 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  for (const surface of [
    "--bg",
    "--panel",
    "--raised",
    "--theme-hover",
    "--theme-selected",
  ]) {
    for (const text of [
      "--text",
      "--muted",
      "--green",
      "--orange",
      "--blue",
      "--theme-danger",
    ]) {
      assert.ok(
        contrast(luminance(resolve(text)), luminance(resolve(surface))) >= 4.5,
        `${text} on ${surface} meets WCAG AA`,
      );
    }
    assert.ok(
      contrast(luminance(resolve("--line")), luminance(resolve(surface))) >= 3,
      `control border on ${surface}`,
    );
  }
});
