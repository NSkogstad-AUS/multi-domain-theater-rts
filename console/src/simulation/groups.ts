import type { Asset, Position } from "./types";

/** A task group added in one click: platform types at [east, north] offsets in metres. */
export type GroupTemplate = {
  id: string;
  name: string;
  /** Prefix for the group's name on the map, e.g. "CSG" → "CSG 1". */
  short: string;
  operator: "ROC" | "PRC";
  members: { type: string; at: [number, number] }[];
};

const flight = (type: string): GroupTemplate["members"] => [
  { type, at: [0, 0] },
  { type, at: [1500, -1500] },
  { type, at: [-1500, -1500] },
  { type, at: [3000, -3000] },
];

// Illustrative compositions in the style of each navy's and air force's
// published task groupings; spacing is a planning formation, not doctrine.
export const GROUP_TEMPLATES: GroupTemplate[] = [
  {
    id: "roc-sag",
    name: "Surface action group",
    short: "SAG",
    operator: "ROC",
    members: [
      { type: "roc-keelung-ddg", at: [0, 0] },
      { type: "roc-cheng-kung-ffg", at: [-4000, -3000] },
      { type: "roc-kang-ding-ffg", at: [4000, -3000] },
      { type: "roc-panshi-aor", at: [0, -6000] },
    ],
  },
  {
    id: "roc-pgg",
    name: "Missile corvette flotilla",
    short: "PGG",
    operator: "ROC",
    members: [-3000, -1000, 1000, 3000].map((e) => ({
      type: "roc-tuo-chiang",
      at: [e, 0] as [number, number],
    })),
  },
  {
    id: "roc-viper",
    name: "F-16V flight",
    short: "VIPER",
    operator: "ROC",
    members: flight("roc-f-16v"),
  },
  {
    id: "roc-asw",
    name: "Anti-submarine group",
    short: "ASW",
    operator: "ROC",
    members: [
      { type: "roc-kang-ding-ffg", at: [-3000, 0] },
      { type: "roc-cheng-kung-ffg", at: [3000, 0] },
      { type: "roc-p-3c", at: [0, -8000] },
    ],
  },
  {
    id: "roc-armour",
    name: "Armoured task force",
    short: "ARMOR",
    operator: "ROC",
    members: [
      { type: "roc-m1a2t", at: [-300, 0] },
      { type: "roc-m1a2t", at: [0, 0] },
      { type: "roc-m1a2t", at: [300, 0] },
      { type: "roc-cm-34", at: [-150, -300] },
      { type: "roc-cm-34", at: [150, -300] },
    ],
  },
  {
    id: "prc-csg",
    name: "Carrier strike group",
    short: "CSG",
    operator: "PRC",
    members: [
      { type: "prc-shandong-cv", at: [0, 0] },
      { type: "prc-type-055", at: [0, 8000] },
      { type: "prc-type-052d", at: [-6000, -3000] },
      { type: "prc-type-052d", at: [6000, -3000] },
      { type: "prc-type-054a", at: [0, -8000] },
      { type: "prc-type-901", at: [0, -4000] },
      { type: "prc-type-093", at: [0, 12000] },
    ],
  },
  {
    id: "prc-arg",
    name: "Amphibious ready group",
    short: "ARG",
    operator: "PRC",
    members: [
      { type: "prc-type-075", at: [0, 0] },
      { type: "prc-type-071", at: [-3000, -2000] },
      { type: "prc-type-072a", at: [3000, -2000] },
      { type: "prc-type-072a", at: [6000, -4000] },
      { type: "prc-type-052d", at: [0, 5000] },
      { type: "prc-type-054a", at: [-5000, 3000] },
      { type: "prc-type-054a", at: [5000, 3000] },
    ],
  },
  {
    id: "prc-flanker",
    name: "J-16 flight",
    short: "J16",
    operator: "PRC",
    members: flight("prc-j-16"),
  },
  {
    id: "prc-strike",
    name: "Bomber strike package",
    short: "STRIKE",
    operator: "PRC",
    members: [
      { type: "prc-h-6k", at: [-1000, 0] },
      { type: "prc-h-6k", at: [1000, 0] },
      { type: "prc-j-20", at: [-1500, 4000] },
      { type: "prc-j-20", at: [1500, 4000] },
      { type: "prc-kj-500", at: [0, -15000] },
    ],
  },
  {
    id: "prc-cab",
    name: "Combined-arms battalion",
    short: "CAB",
    operator: "PRC",
    members: [
      { type: "prc-ztz-99a", at: [-300, 0] },
      { type: "prc-ztz-99a", at: [0, 0] },
      { type: "prc-ztz-99a", at: [300, 0] },
      { type: "prc-phl-16", at: [0, -600] },
      { type: "prc-hq-9b", at: [0, -1000] },
    ],
  },
];

/** Next free name for a template, e.g. "CSG 2" when "CSG 1" exists. */
export function nextGroupName(short: string, assets: Pick<Asset, "group">[]) {
  const used = new Set(assets.map((a) => a.group));
  let n = 1;
  while (used.has(`${short} ${n}`)) n++;
  return `${short} ${n}`;
}

/** Members of each group, in roster order. */
export function groupsOf<T extends Pick<Asset, "group">>(assets: T[]) {
  const groups = new Map<string, T[]>();
  for (const a of assets)
    if (a.group) groups.set(a.group, [...(groups.get(a.group) ?? []), a]);
  return groups;
}

/** Height a member keeps on a new route: aircraft and submarines hold theirs. */
const keepHeight = (a: Pick<Asset, "domain" | "position">) =>
  a.domain === "air" || a.domain === "subsurface" ? a.position[2] : 0;

/**
 * One route per member that keeps the current formation: each member flies
 * `path` shifted by its offset from the group's centre.
 */
export function formationRoutes(
  members: Pick<Asset, "id" | "domain" | "position">[],
  path: [number, number][],
) {
  const n = members.length || 1;
  const ce = members.reduce((s, m) => s + m.position[0], 0) / n,
    cn = members.reduce((s, m) => s + m.position[1], 0) / n;
  return members.map((m) => ({
    id: m.id,
    points: path.map(
      ([e, north]): Position => [
        e + m.position[0] - ce,
        north + m.position[1] - cn,
        keepHeight(m),
      ],
    ),
  }));
}

/** Planar distance, metres, and true bearing, degrees, from a to b. */
export function rangeBearing(a: [number, number], b: [number, number]) {
  const de = b[0] - a[0],
    dn = b[1] - a[1];
  return {
    distance: Math.hypot(de, dn),
    bearing: ((Math.atan2(de, dn) * 180) / Math.PI + 360) % 360,
  };
}

/** Total length of a path, metres. */
export const pathLength = (path: [number, number][]) =>
  path.reduce(
    (sum, p, i) => (i ? sum + rangeBearing(path[i - 1], p).distance : 0),
    0,
  );

/** "1 h 05 min" style duration. */
export function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds)) return "—";
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}
