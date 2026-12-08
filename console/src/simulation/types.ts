export type Domain = "air" | "surface" | "subsurface" | "ground";
export type Team = "blue" | "red" | "neutral";
export type Position = [number, number, number];
export type AssetDefinition = {
  id: string;
  name: string;
  domain: Domain;
  dimensions: Position;
  maxSpeed: number;
  cruiseSpeed: number;
  sensorRange: number;
  clearance: number;
  description: string;
  /** Vehicle slots on a transport; amphibious ones land them on a beach. */
  cargo?: number;
  amphibious?: boolean;
  /** "ROC" (Taiwan) or "PRC" (China); absent for generic platforms. */
  operator?: string;
  dynamics?: { airframe?: "fixed-wing" | "rotary" };
  weapons?: Weapon[];
};
/** A launcher: planning range (m), mean speed (m/s), kill chance, rounds left. */
export type Weapon = {
  name: string;
  kind: "sam" | "aam" | "anti-ship";
  range: number;
  speed: number;
  pk: number;
  rounds: number;
};
export type Missile = {
  id: number;
  team: Team;
  kind: Weapon["kind"];
  position: Position;
  target: string;
};
/** An airfield, heliport or harbour (the place's id), sized by rule. */
export type Facility = {
  id: string;
  name: string;
  kind: "airfield" | "heliport" | "port";
  class: string;
  position: Position;
  slots: number;
  maxLength: number;
  depth: number;
};
export type AssetSpec = {
  id: string;
  name: string;
  type: string;
  team: Team;
  position: Position;
  heading?: number;
  speed?: number;
  route?: Position[];
  loop?: boolean;
  /** Task group name; members move and take orders together. */
  group?: string | null;
};
export type Asset = AssetSpec & {
  weapons?: Weapon[];
  domain: Domain;
  speed: number;
  heading: number;
  fuel: number;
  cruiseSpeed: number;
  maxSpeed: number;
  status: string;
  holding: boolean;
  waypoint: number;
  route: Position[];
  /** Planned mapped-road geometry; route retains the user's destination waypoints. */
  roadPath?: Position[];
  /** Index of the next roadPath point; earlier points are already driven. */
  roadCursor?: number;
  /** Ground-relative [east, north, up] m/s. Absent from older gateways. */
  velocity?: Position;
  /** Degrees: nose-up and right-wing-down positive. */
  pitch?: number;
  roll?: number;
  /** Propulsion demand 0–1. */
  throttle?: number;
  /** Facility parked at, alongside or heading for. */
  base?: string | null;
  /** Transport a ground unit is aboard. */
  carrier?: string | null;
  /** Sides holding a contact on this unit: bit 1 blue, bit 2 red. */
  detected?: number;
};
/** Per-tick asset state; merged onto the last full world frame. */
export type AssetMotion = Pick<
  Asset,
  | "position"
  | "velocity"
  | "heading"
  | "speed"
  | "pitch"
  | "roll"
  | "throttle"
  | "fuel"
  | "status"
  | "holding"
  | "waypoint"
  | "detected"
>;
export type RadarModelReport = {
  id: string;
  name: string;
  aliases: string[];
  role: string;
  mobility: "fixed" | "transportable" | "unspecified";
  modelNote?: string;
  status: "documented" | "reported" | "historical" | "conflicting";
  date: string;
  sources: { name: string; url: string }[];
  note?: string;
};
export type ReferencePlace = {
  id?: string;
  name: string;
  position: Position;
  kind?:
    | "airbase"
    | "naval-base"
    | "airport"
    | "heliport"
    | "port"
    | "military-site"
    | "city"
    | "town"
    | "village"
    | "hamlet"
    | "suburb"
    | "island";
  localName?: string;
  population?: number;
  geographic?: { latitude: number; longitude: number };
  sourceUrl?: string;
  sourceName?: string;
  relatedSourceUrl?: string;
  relatedSourceName?: string;
  description?: string;
  /** Public fixed-radar reference, independent of exercise sensor coverage. */
  radar?: {
    antennaType: "phased-array" | "unspecified";
    role: string;
    sources: { name: string; url: string }[];
    models: RadarModelReport[];
    placementNote?: string;
    note?: string;
  };
};
export type HarbourSpec = {
  id: string;
  name: string;
  vesselId: string;
  navigationMode: "mapped-water-exercise";
  speedMetersPerSecond: number;
  dwellSeconds: number;
  berth: {
    id: string;
    name: string;
    position: Position;
    heading: number;
    publishedDepthMeters: number;
    sourceUrl: string;
  };
  entrance: {
    name: string;
    publishedDepthMeters: number;
    publishedWidthMeters: number;
    sourceUrl: string;
  };
  inboundRoute: Position[];
  water: number[][][][];
  structures: {
    id: string;
    name: string;
    kind: string;
    rings: number[][][];
    heightMeters: number;
  }[];
  bounds: [number, number, number, number];
  notice: string;
  sourceUrl: string;
  attribution: string;
};
export type HarbourState = {
  vesselId: string;
  berthName: string;
  stage: "ready" | "arriving" | "berthed" | "departing" | "complete";
  automatic: boolean;
  waitRemaining: number;
  berthReserved: boolean;
  distanceRemainingMeters: number;
};
export type Scenario = {
  schemaVersion: 1;
  id: string;
  name: string;
  subtitle: string;
  description: string;
  terrain: string;
  startTimeUTC: string;
  environment?: {
    wind?: { speed: number; from: number };
    current?: { speed: number; toward: number };
    seaState?: number;
    /** Display-only measurements from tools/import_environment.py. */
    observed?: Record<string, number>;
    /** `grid`: per-cell weather file in the terrain pack. */
    source?: {
      name?: string;
      time?: string;
      grid?: string;
      /** Local manifest of satellite cloud-mask, height and optical-depth observations. */
      clouds?: string;
      position?: [number, number];
    };
  };
  view?: { bathymetry?: boolean; contours?: boolean };
  harbour?: HarbourSpec;
  camera?: { position: Position; target: Position };
  assets: AssetSpec[];
  labels?: ReferencePlace[];
  features?: { name: string; kind: string; points: Position[] }[];
};
export type ScenarioSummary = Pick<
  Scenario,
  "id" | "name" | "subtitle" | "description"
> & { assetCount: number };
export type TerrainMetadata = {
  revision: string;
  attributionShort?: string;
  id: string;
  name: string;
  width: number;
  height: number;
  widthMeters: number;
  heightMeters: number;
  heightfield: string;
  minElevation: number;
  maxElevation: number;
  sampleSpacingMeters: number;
  center: { latitude: number; longitude: number };
  bathymetry: string;
  bathymetryResolutionMeters?: number;
  bathymetryCoveragePercent?: number;
  verticalReference?: string;
  zeroIsNoData?: boolean;
  detailManifest?: string;
  /** Optional sourced building coverage supplement, separate from road geometry. */
  buildingManifest?: string;
  detailRevision?: string;
  landDetailSpacingMeters?: number;
  landSourceName?: string;
  contourLevels?: number[];
  source: string;
};
export type TerrainPyramid = {
  version: number;
  segments: number;
  maxLevel: number;
  widthMeters: number;
  heightMeters: number;
  sampleSpacingMeters: number;
  heightStep: number;
  revision: string;
  zeroIsNoData?: boolean;
  contourLevels?: number[];
  tileRoot: string;
  minElevation: number;
  maxElevation: number;
};
export type TerrainData = {
  metadata: TerrainMetadata;
  elevations: Float32Array;
  detail?: TerrainPyramid;
};
export type World = {
  type: "world";
  run_id: string;
  static_id?: string;
  state_id?: string;
  seq: number;
  generation: number;
  tick: number;
  time: number;
  running: boolean;
  rate: number;
  scenario: Scenario;
  harbour?: HarbourState;
  assets: Asset[];
  definitions: Record<string, AssetDefinition>;
  facilities?: Facility[];
  catalog: ScenarioSummary[];
  terrain: TerrainMetadata;
  sensor_time: number;
  sent_at: number;
  replay: boolean;
  events: { time: number; text: string }[];
  missiles?: Missile[];
  /** Sim-time span a seek can return to: [oldest saved state, now]. */
  history?: [number, number];
};
export type ViewOptions = {
  labels: boolean;
  placeLabels: boolean;
  grid: boolean;
  contours: boolean;
  routes: boolean;
  bathymetry: boolean;
  coverage: boolean;
  structures: boolean;
  aerodromes: boolean;
  ports: boolean;
  militarySites: boolean;
  threats: boolean;
  /** Persistent blue Taiwan station planning rings, independent of selection. */
  friendlyRadarRings: boolean;
  /** Sweep the selected radar's beam; off keeps the map still. */
  radarSweep: boolean;
  /** Hover a grid square for its weather; click to select it. */
  gridInspect: boolean;
  /** One weather overlay at a time, or none. */
  weather: WeatherLayerId | null;
  domains: Record<Domain, boolean>;
  /** Whose picture the map shows: everything, or what one side has detected. */
  viewSide: ViewSide;
};
export const WEATHER_LAYER_IDS = [
  "wind",
  "current",
  "waves",
  "cloud",
  "sst",
] as const;
export type WeatherLayerId = (typeof WEATHER_LAYER_IDS)[number];
/** Motion frames carry only per-tick fields while static content is unchanged. */
export type WorldMotion = Pick<
  World,
  | "run_id"
  | "static_id"
  | "state_id"
  | "seq"
  | "generation"
  | "tick"
  | "time"
  | "running"
  | "rate"
  | "harbour"
  | "events"
  | "missiles"
  | "history"
  | "sensor_time"
  | "sent_at"
  | "replay"
> & {
  type: "motion";
  /** Asset field names, in the order of each row in `assets`. */
  fields: (keyof AssetMotion)[];
  assets: unknown[][];
};
/** Apply a motion frame, or return null when it belongs to another full frame. */
export function applyMotion(world: World, motion: WorldMotion): World | null {
  if (
    !motion.static_id ||
    world.static_id !== motion.static_id ||
    world.assets.length !== motion.assets.length
  )
    return null;
  const { type: _, fields: names, assets: rows, ...fields } = motion;
  return {
    ...world,
    ...fields,
    assets: world.assets.map((asset, i) => {
      const next: Record<string, unknown> = { ...asset };
      names.forEach((name, j) => (next[name] = rows[i][j]));
      return next as Asset;
    }),
  };
}
export function worldStateKey(world: World) {
  if (world.state_id) return JSON.stringify([world.run_id, world.state_id]);
  // Older/reference gateways have no state token. Ignore only freshness fields
  // so paused edits still invalidate the view on those gateways too.
  const { seq, sent_at, sensor_time, ...state } = world;
  return JSON.stringify(state);
}
export const DOMAINS: Domain[] = ["air", "surface", "subsurface", "ground"];
export const DOMAIN_NAMES: Record<Domain, string> = {
  air: "Air",
  surface: "Surface",
  subsurface: "Underwater",
  ground: "Ground",
};
export const TEAM_COLORS: Record<Team, string> = {
  blue: "#6799d5",
  red: "#e2523f",
  neutral: "#2cbb69",
};
export const formatTime = (seconds: number) => {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 3600)
    .toString()
    .padStart(2, "0")}:${Math.floor((s % 3600) / 60)
    .toString()
    .padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;
};
export function sampleTerrain(
  terrain: TerrainData,
  east: number,
  north: number,
) {
  const m = terrain.metadata;
  const x = Math.max(
    0,
    Math.min(m.width - 1, (east / m.widthMeters + 0.5) * (m.width - 1)),
  );
  const y = Math.max(
    0,
    Math.min(m.height - 1, (0.5 - north / m.heightMeters) * (m.height - 1)),
  );
  const ix = Math.floor(x),
    iy = Math.floor(y),
    nx = Math.min(ix + 1, m.width - 1),
    ny = Math.min(iy + 1, m.height - 1);
  const fx = x - ix,
    fy = y - iy,
    v = terrain.elevations;
  if (
    m.zeroIsNoData &&
    [
      v[iy * m.width + ix],
      v[iy * m.width + nx],
      v[ny * m.width + ix],
      v[ny * m.width + nx],
    ].some((h) => h === 0)
  )
    return 0;
  return (
    (1 - fy) * ((1 - fx) * v[iy * m.width + ix] + fx * v[iy * m.width + nx]) +
    fy * ((1 - fx) * v[ny * m.width + ix] + fx * v[ny * m.width + nx])
  );
}
export function geographic(terrain: TerrainMetadata, position: Position) {
  const latitude = terrain.center.latitude + position[1] / 111320;
  const longitude =
    terrain.center.longitude +
    position[0] /
      (111320 * Math.cos((terrain.center.latitude * Math.PI) / 180));
  return { latitude, longitude };
}

export type ViewSide = "all" | "blue" | "red";
export const SIDE_BIT: Record<Team, number> = { blue: 1, red: 2, neutral: 0 };
/** Whether `side` sees this unit: its own and neutral units, else a contact. */
export const visibleTo = (
  a: Pick<Asset, "team" | "detected">,
  side: ViewSide,
) =>
  side === "all" ||
  a.team === side ||
  a.team === "neutral" ||
  ((a.detected ?? 0) & SIDE_BIT[side]) !== 0;
