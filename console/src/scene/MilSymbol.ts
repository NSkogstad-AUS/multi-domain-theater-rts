import type { Affiliation } from "../simulation/RegionalPlaces";
import type { Domain, ReferencePlace, Team } from "../simulation/types";
import { isoline } from "./ContourStyle";

// MIL-STD-2525D / APP-6D style installation symbol: frame shape and fill give
// affiliation (friend rectangle, hostile diamond, neutral square), the bar on
// top marks a fixed installation, the icon gives the function. Drawn as
// outlines in currentColor to match the asset markers. Icons are
// simplified drawings of the standard's, not certified symbology.
const frames: Record<Affiliation, string> = {
  friend:
    '<rect x="2" y="8" width="28" height="20"/><rect x="11" y="3" width="10" height="5"/>',
  hostile:
    '<path d="M16 5 29 18 16 31 3 18Z"/><rect x="12" y="1" width="8" height="4"/>',
  neutral:
    '<rect x="5" y="8" width="22" height="22"/><rect x="11" y="3" width="10" height="5"/>',
};
const icons = {
  aircraft:
    '<path fill="currentColor" stroke="none" d="m3 13 8-3V3l1-1 1 1v7l8 3v2l-8-1v6l3 2H8l3-2v-6l-8 1Z"/>',
  heliport: '<path stroke-width="3" d="M7 5v14M17 5v14M7 12h10"/>',
  anchor:
    '<circle cx="12" cy="4" r="2"/><path d="M12 6v15M7 10h10M3 14v3q9 9 18 0v-3M3 14l4 2m14-2-4 2"/>',
  naval:
    '<circle cx="12" cy="4" r="2"/><path d="M12 6v15M7 10h10M3 14v3q9 9 18 0v-3M3 14l4 2m14-2-4 2"/><path stroke-width="2" d="M2 23h20"/>',
  radar:
    '<path d="M5 9a9 9 0 0 0 10 10ZM10 14l6-6M14 4l6 6M15 3l1 1M20 8l1 1"/>',
  missile:
    '<path fill="currentColor" stroke="none" d="M12 1 15 6v12l3 4H6l3-4V6Z"/>',
  military: "",
};
export function installationIcon(place: ReferencePlace) {
  const name = `${place.name} ${place.localName ?? ""}`;
  switch (place.kind) {
    case "airbase":
    case "airport":
      return "aircraft";
    case "heliport":
      return "heliport";
    case "port":
      return "anchor";
    case "naval-base":
      return "naval";
  }
  if (/radar|雷[达達]/i.test(name)) return "radar";
  if (/missile|导弹|[飛飞]彈|飞弹/i.test(name)) return "missile";
  return "military";
}
export function installationSymbol(place: ReferencePlace, side: Affiliation) {
  const centre =
    side === "hostile" ? "8 10" : side === "neutral" ? "9 12" : "9 11";
  return `<svg width="23" height="23" viewBox="0 0 32 32" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2">${frames[side]}</g><g transform="translate(${centre}) scale(${side === "hostile" ? 0.67 : 0.58})" fill="none" stroke="currentColor" stroke-width="2.6">${icons[installationIcon(place)]}</g></svg>`;
}

// Unit frames by battle dimension (2525D): air frames are open at the bottom,
// subsurface frames open at the top. [frame, icon centre x, y].
const unitFrames: Record<
  Affiliation,
  Record<Domain, [string, number, number]>
> = {
  friend: {
    air: ['<path d="M4 29V17a12 12 0 0 1 24 0v12"/>', 16, 19],
    surface: ['<circle cx="16" cy="16" r="13"/>', 16, 16],
    subsurface: ['<path d="M4 3v12a12 12 0 0 0 24 0V3"/>', 16, 13],
    ground: ['<rect x="2" y="7" width="28" height="19"/>', 16, 16.5],
  },
  hostile: {
    air: ['<path d="M4 29V17L16 4l12 13v12"/>', 16, 19],
    surface: ['<path d="M16 2 30 16 16 30 2 16Z"/>', 16, 16],
    subsurface: ['<path d="M4 3v12l12 13 12-13V3"/>', 16, 12],
    ground: ['<path d="M16 2 30 16 16 30 2 16Z"/>', 16, 16],
  },
  neutral: {
    air: ['<path d="M4 29V5h24v24"/>', 16, 17],
    surface: ['<rect x="4" y="4" width="24" height="24"/>', 16, 16],
    subsurface: ['<path d="M4 3v24h24V3"/>', 16, 15],
    ground: ['<rect x="4" y="4" width="24" height="24"/>', 16, 16],
  },
};
const text = (t: string) =>
  `<text x="12" y="${t.length > 2 ? 16 : 17}" text-anchor="middle" font-size="${t.length > 2 ? 11 : 14}" font-weight="600" font-family="IBM Plex Mono,monospace" fill="currentColor" stroke="none">${t}</text>`;
const unitIcons: Record<string, string> = {
  "patrol-aircraft": icons.aircraft,
  "recon-uav":
    '<path fill="currentColor" stroke="none" d="M2 7l10 6 10-6v4l-10 6-10-6Z"/>',
  "utility-helicopter":
    '<path fill="currentColor" stroke="none" d="M3 7l18 10V7L3 17Z"/>',
  "patrol-frigate": text("FF"),
  "support-vessel": text("AUX"),
  "patrol-submarine": text("SS"),
  "survey-uuv": text("UUV"),
  "recon-vehicle": '<path d="M1 21 23 3"/>',
  "field-station": text("OP"),
};
export const TEAM_AFFILIATION: Record<Team, Affiliation> = {
  blue: "friend",
  red: "hostile",
  neutral: "neutral",
};
/** 2525-style unit symbol; `fallback` is a 24-box icon for unknown types. */
export function unitSymbol(
  type: string,
  domain: Domain,
  team: Team,
  fallback: string,
) {
  const [frame, x, y] = unitFrames[TEAM_AFFILIATION[team]][domain];
  const s = 0.75;
  return `<svg viewBox="0 0 32 32" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2">${frame}</g><g transform="translate(${x - 12 * s} ${y - 12 * s}) scale(${s})" fill="none" stroke="currentColor" stroke-width="2.4">${unitIcons[type] ?? fallback}</g></svg>`;
}

// Planning envelopes for hostile sites. Radar coverage follows terrain and
// earth curvature; mast height and missile range are nominal, not unit-specific
// intelligence. ponytail: one public range for every coastal anti-ship site;
// per-site ranges need a sourced dataset.
export const LOW_FLYER_ALTITUDE = 150; // m above the ground or sea beneath the target
export const RADAR_MAST = 30; // m above ground, assumed antenna height
export const ANTI_SHIP_RANGE = 280000; // m, public estimates for YJ-62 class
const EFFECTIVE_EARTH = (4 / 3) * 6371000; // m, standard refraction
/** 4/3-earth radar horizon against a target at LOW_FLYER_ALTITUDE, metres. */
export const radarHorizon = (groundAltitude: number) =>
  4120 *
  (Math.sqrt(Math.max(0, groundAltitude) + RADAR_MAST) +
    Math.sqrt(LOW_FLYER_ALTITUDE));
/**
 * Low-flyer coverage on `bearings` evenly spaced bearings (counter-clockwise
 * from east): the distance at which terrain or the curved sea surface first
 * hides a target LOW_FLYER_ALTITUDE above the surface beneath it. Coverage
 * that reappears beyond a ridge is not counted. Over open sea this equals
 * radarHorizon. `ground` returns elevation; negative values are sea.
 */
export function radarCoverage(
  ground: (east: number, north: number) => number,
  east: number,
  north: number,
  bearings = 180,
  step = 1000,
  limit = 600000,
) {
  const antenna = Math.max(0, ground(east, north)) + RADAR_MAST;
  return Array.from({ length: bearings }, (_, b) => {
    const a = (b / bearings) * 2 * Math.PI,
      dx = Math.cos(a),
      dy = Math.sin(a);
    // Steepest sight-line slope to the surface so far: anything below it is hidden.
    let mask = -Infinity;
    for (let d = step; d <= limit; d += step) {
      const surface =
        Math.max(0, ground(east + dx * d, north + dy * d)) -
        (d * d) / (2 * EFFECTIVE_EARTH) -
        antenna;
      if ((surface + LOW_FLYER_ALTITUDE) / d < mask) return d - step;
      mask = Math.max(mask, surface / d);
    }
    return limit;
  });
}
export function threat(
  place: ReferencePlace,
  groundAltitude: number,
): { kind: "radar" | "missile"; range: number } | null {
  const name = `${place.name} ${place.localName ?? ""}`;
  const icon = installationIcon(place);
  // Weather radars are not threats; OTH radars see the whole theatre.
  if (icon === "radar" && !/气象|weather|meteorolog|OTH/i.test(name))
    return { kind: "radar", range: radarHorizon(groundAltitude) };
  if (icon === "missile" && /反舰|岸基|CDMF|anti-ship/i.test(name))
    return { kind: "missile", range: ANTI_SHIP_RANGE };
  return null;
}
/**
 * Display outline for one site's ranges (bearings wrap). On a ~1 km grid each
 * bearing either clears a small headland or island or not, so coastal sites
 * read as a comb of thin fingers. Fill gaps, then drop fingers, narrower than
 * 2k + 1 bearings (14° at k = 3); wider shadows and lobes stay. A
 * three-bearing mean rounds the steps. Coverage physics stays in radarCoverage.
 */
export function smoothRing(ranges: number[], k = 3) {
  const n = ranges.length,
    window = (values: number[], pick: (...v: number[]) => number) =>
      values.map((_, i) =>
        pick(
          ...Array.from(
            { length: 2 * k + 1 },
            (_, j) => values[(i + j - k + n) % n],
          ),
        ),
      ),
    filled = window(window(ranges, Math.max), Math.min),
    open = window(window(filled, Math.min), Math.max);
  return open.map(
    (_, i) => (open[(i + n - 1) % n] + open[i] + open[(i + 1) % n]) / 3,
  );
}

export type Envelope = { east: number; north: number; ranges: number[] };
/** How far a point lies inside a ring (negative outside); the ring gives a
 *  reach per bearing, counter-clockwise from east, interpolated between. */
function margin({ east, north, ranges }: Envelope, e: number, n: number) {
  const de = e - east,
    dn = n - north,
    f = ((Math.atan2(dn, de) / (2 * Math.PI) + 1) % 1) * ranges.length,
    i = Math.floor(f) % ranges.length,
    t = f - Math.floor(f);
  return (
    ranges[i] * (1 - t) +
    ranges[(i + 1) % ranges.length] * t -
    Math.hypot(de, dn)
  );
}
/**
 * Fold rings lying mostly (`share` of their area) inside a larger ring's group
 * into that group, smallest first. Each group is drawn as one outline, so no
 * site's coverage is dropped while near-duplicate rings stop piling up.
 */
export function groupRings(rings: Envelope[], share = 0.9) {
  const weights = [0.1, 0.3, 0.5, 0.7, 0.9];
  // Area samples: five radii per bearing, weighted by the area each stands for.
  const samples = rings.map(({ east, north, ranges }) =>
    ranges.flatMap((r, b) => {
      const a = (b / ranges.length) * 2 * Math.PI;
      return weights.map((f) => [
        east + Math.cos(a) * f * r,
        north + Math.sin(a) * f * r,
        f * r * r,
      ]);
    }),
  );
  const area = samples.map((s) => s.reduce((sum, [, , w]) => sum + w, 0)),
    far = rings.map((r) => Math.max(...r.ranges)),
    groups = rings.map((r) => [r]);
  const order = rings.map((_, i) => i).sort((a, b) => area[a] - area[b]);
  for (const i of order) {
    let best = -1,
      bestShare = share;
    for (const j of order) {
      if (j === i || !groups[j].length || area[j] < area[i]) continue;
      if (
        Math.hypot(
          rings[i].east - rings[j].east,
          rings[i].north - rings[j].north,
        ) >
        far[i] + far[j]
      )
        continue;
      // Stop as soon as too much of ring i is known to lie outside.
      let outside = 0;
      for (const [e, n, w] of samples[i]) {
        if (groups[j].some((m) => margin(m, e, n) >= 0)) continue;
        outside += w;
        if (outside > (1 - bestShare) * area[i]) break;
      }
      const inside = 1 - outside / area[i];
      if (inside >= bestShare) {
        best = j;
        bestShare = inside;
      }
    }
    if (best >= 0) groups[best].push(...groups[i].splice(0));
  }
  return groups.filter((g) => g.length);
}
/**
 * Outline of a group's combined coverage as [east, north] segment endpoints
 * (pairs of points), traced on a `cell`-metre grid over the group's extent.
 */
export function groupOutline(group: Envelope[], cell = 2000) {
  const reach = group.map((r) => Math.max(...r.ranges)),
    west = Math.min(...group.map((r, i) => r.east - reach[i])) - 2 * cell,
    east = Math.max(...group.map((r, i) => r.east + reach[i])) + 2 * cell,
    south = Math.min(...group.map((r, i) => r.north - reach[i])) - 2 * cell,
    north = Math.max(...group.map((r, i) => r.north + reach[i])) + 2 * cell,
    columns = Math.ceil((east - west) / cell) + 1,
    rows = Math.ceil((north - south) / cell) + 1,
    field = new Float32Array(columns * rows);
  // Signed distance inside the nearest-reaching member, clamped to ±2 cells.
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++) {
      const e = west + x * cell,
        n = north - y * cell;
      let best = -2 * cell;
      for (const member of group) best = Math.max(best, margin(member, e, n));
      field[y * columns + x] = Math.min(2 * cell, best);
    }
  return isoline(field, columns, 0).map((v, i) =>
    i % 2 ? north - v * cell : west + v * cell,
  );
}
