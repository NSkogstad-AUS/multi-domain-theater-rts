import type { Affiliation } from "../simulation/RegionalPlaces";
import type { Domain, ReferencePlace, Team } from "../simulation/types";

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
 * Union of several envelopes as a signed field on a square grid centred on
 * the theater: each sample holds how far inside the nearest-reaching envelope
 * it lies (negative outside), clamped to ±2 cells. Row 0 is north. Each
 * envelope gives a reach per bearing (counter-clockwise from east); a median
 * over three bearings drops single-bearing spikes through narrow valleys.
 */
export function coverageField(
  envelopes: { east: number; north: number; ranges: number[] }[],
  half: number,
  cell: number,
) {
  const columns = Math.round((2 * half) / cell) + 1,
    field = new Float32Array(columns * columns).fill(-2 * cell);
  for (const { east, north, ranges } of envelopes) {
    const n = ranges.length,
      reach = ranges.map((_, i) => {
        const [a, b, c] = [
          ranges[(i + n - 1) % n],
          ranges[i],
          ranges[(i + 1) % n],
        ];
        return Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
      }),
      far = Math.max(...reach),
      [x0, x1] = [east - far, east + far].map((e) =>
        Math.min(columns - 1, Math.max(0, Math.round((e + half) / cell))),
      ),
      [y0, y1] = [north + far, north - far].map((nn) =>
        Math.min(columns - 1, Math.max(0, Math.round((half - nn) / cell))),
      );
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const de = x * cell - half - east,
          dn = half - y * cell - north,
          f = ((Math.atan2(dn, de) / (2 * Math.PI) + 1) % 1) * n,
          i = Math.floor(f) % n,
          t = f - Math.floor(f),
          inside =
            reach[i] * (1 - t) + reach[(i + 1) % n] * t - Math.hypot(de, dn),
          k = y * columns + x;
        if (inside > field[k]) field[k] = Math.min(2 * cell, inside);
      }
  }
  return { field, columns };
}
