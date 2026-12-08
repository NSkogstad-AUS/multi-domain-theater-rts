import type { TerrainMetadata } from "../simulation/types";

export type CloudFrame = {
  time: string;
  file: string;
  scanStart: string;
  scanEnd: string;
  validPercent: number;
};

export type CloudData = {
  schemaVersion: 1;
  source: string;
  encoding: "rgba8-optical-depth-height16-validity";
  rowOrder: "north-to-south";
  width: number;
  height: number;
  widthMeters: number;
  heightMeters: number;
  center: { latitude: number; longitude: number };
  heightMaxMeters: number;
  opticalDepthMax: number;
  intervalSeconds: number;
  nativeResolutionMetersAtNadir: number;
  validUntil: string;
  frames: CloudFrame[];
};

/** Reject a pack for a different map, malformed observations, and remote paths. */
export function validateCloudData(value: CloudData, terrain: TerrainMetadata) {
  const finite = (n: number) => Number.isFinite(n) && n > 0;
  if (
    value?.schemaVersion !== 1 ||
    value.encoding !== "rgba8-optical-depth-height16-validity" ||
    value.rowOrder !== "north-to-south" ||
    ![value.width, value.height].every(
      (n) => Number.isInteger(n) && n >= 64 && n <= 1024,
    ) ||
    value.widthMeters !== terrain.widthMeters ||
    value.heightMeters !== terrain.heightMeters ||
    value.center?.latitude !== terrain.center.latitude ||
    value.center?.longitude !== terrain.center.longitude ||
    !finite(value.heightMaxMeters) ||
    value.heightMaxMeters > 20000 ||
    !finite(value.opticalDepthMax) ||
    value.opticalDepthMax > 100 ||
    !finite(value.intervalSeconds) ||
    value.intervalSeconds > 3600 ||
    !finite(value.nativeResolutionMetersAtNadir) ||
    !Array.isArray(value.frames) ||
    !value.frames.length ||
    value.frames.length > 2017
  )
    throw new Error("Satellite cloud pack does not match this terrain");
  let previous = -Infinity;
  for (const frame of value.frames) {
    const at = Date.parse(frame.time);
    const start = Date.parse(frame.scanStart),
      end = Date.parse(frame.scanEnd);
    if (
      !Number.isFinite(at) ||
      at <= previous ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end < start ||
      Math.abs(start - at) > 600e3 ||
      end - start > 600e3 ||
      !/^\d{8}T\d{4}\.png$/.test(frame.file) ||
      !Number.isFinite(frame.validPercent) ||
      frame.validPercent < 0 ||
      frame.validPercent > 100
    )
      throw new Error("Invalid satellite cloud observation");
    previous = at;
  }
  const until = Date.parse(value.validUntil);
  if (!Number.isFinite(until) || until < previous || until - previous > 600e3)
    throw new Error("Invalid satellite cloud observation window");
  return value;
}

/** UTC selection is independent of wind, frame rate, pause, and replay direction.
 * Never extend observations beyond the imported window or across missing scans. */
export function cloudFramePair(data: CloudData, utc: number) {
  const times = data.frames.map((frame) => Date.parse(frame.time));
  if (
    !Number.isFinite(utc) ||
    utc < times[0] ||
    utc > Date.parse(data.validUntil)
  )
    return null;
  let a = times.length - 1;
  for (let i = 1; i < times.length; i++) {
    if (times[i] > utc) {
      a = i - 1;
      break;
    }
  }
  const b = Math.min(a + 1, times.length - 1);
  if (
    a !== b &&
    utc > times[a] &&
    times[b] - times[a] > data.intervalSeconds * 1000 + 1000
  )
    return null;
  return {
    a,
    b,
    blend: a === b ? 0 : (utc - times[a]) / (times[b] - times[a]),
  };
}

export function cloudObservationLabel(
  data: CloudData,
  a: number,
  b: number,
  blend: number,
) {
  const stamp = (s: string) => s.replace("T", " ").slice(0, 16) + "Z";
  const frame = data.frames[a];
  const between = a !== b && blend > 0;
  const time = between
    ? `${stamp(frame.time)}–${data.frames[b].time.slice(11, 16)}Z · interpolated`
    : stamp(frame.time);
  const gaps = Math.min(frame.validPercent, data.frames[b].validPercent) < 100;
  return `JMA / NOAA Himawari-9 · ${time} · ${data.nativeResolutionMetersAtNadir / 1000} km at nadir${gaps ? " · retrieval gaps hidden" : ""}`;
}
