import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [
    new URL("../src/scene/WeatherGrid.ts", import.meta.url).pathname,
  ],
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
const { cellLines, seaState, blendRows, noise, turbulent, rounded } =
  await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
  );

const values = {
  windSpeed: 6.4,
  windFrom: 13,
  windGusts: 9.6,
  cloudCover: 20,
  waveHeight: 0.9,
  wavePeriod: 4.3,
  waveFrom: 27,
  currentSpeed: 0.42,
  currentToward: 159,
  seaSurfaceTemperature: 26.8,
};

test("sea cells show wind, waves, current and SST", () => {
  assert.deepEqual(cellLines(24.2, 119.8, -62.4, values, true), [
    "24.20°N 119.80°E · 62 m deep",
    "Wind 13° 6.4 m/s, gusts 9.6",
    "Waves 0.9 m · 4.3 s from 27°",
    "Current 0.42 m/s → 159°",
    "Cloud 20% · SST 26.8°C",
  ]);
});

test("land cells drop marine lines and flag theater-wide fallback", () => {
  assert.deepEqual(
    cellLines(23.5, 121, 1200, { ...values, windGusts: null }, false),
    [
      "23.50°N 121.00°E · 1200 m",
      "Wind 13° 6.4 m/s",
      "Cloud 20%",
      "Theater-wide values",
    ],
  );
});

test("sea state follows the WMO wave-height bands the backend uses", () => {
  assert.deepEqual([0, 0.3, 1, 2, 3, 20].map(seaState), [0, 2, 3, 4, 5, 9]);
});

test("hourly rows blend linearly, and bearings take the short way round", () => {
  const fields = ["windSpeed", "windFrom", "currentSpeed", "cloudCover"];
  assert.deepEqual(
    rounded(blendRows(fields, [4, 350, 0.1, null], [8, 10, 0.2, 50], 0.25)),
    { windSpeed: 5, windFrom: 355, currentSpeed: 0.13, cloudCover: null },
  );
  assert.equal(
    rounded(blendRows(fields, [4, 10, 0, 0], [8, 350, 0, 0], 0.75)).windFrom,
    355,
  );
});

test("turbulence noise matches the backend exactly", () => {
  // Same values asserted in backend/weather.rs.
  for (const [args, expected] of [
    [[0, 0, 0, 0], -0.398909086765],
    [[100, -3, 7, 1], 1.24421312475],
    [[1234.5, 12, -9, 4], 1.892182566451],
  ])
    assert.ok(Math.abs(noise(...args) - expected) < 1e-9, `${args}`);
});

test("wind varies minute to minute around the hourly mean, within the gust", () => {
  const speeds = Array.from(
    { length: 3600 },
    (_, t) => turbulent({ windSpeed: 10, windGusts: 16 }, 0, 0, t).windSpeed,
  );
  const mean = speeds.reduce((a, b) => a + b) / speeds.length;
  assert.ok(Math.abs(mean - 10) < 0.5, `mean ${mean}`);
  assert.ok(Math.max(...speeds) <= 16.5);
  assert.notEqual(speeds[0].toFixed(1), speeds[60].toFixed(1));
});

test("cloud coverage preserves imported values without synthetic fluctuations", () => {
  const observed = {
    cloudCover: 42,
    lowCloudCover: 20,
    midCloudCover: 12,
    highCloudCover: 34,
  };
  for (const time of [0, 60, 1800, 3600])
    assert.deepEqual(turbulent(observed, -3, 7, time), observed);
});
