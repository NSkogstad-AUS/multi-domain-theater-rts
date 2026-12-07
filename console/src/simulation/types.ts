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
};
export type Asset = AssetSpec & {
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
  /** Ground-relative [east, north, up] m/s. Absent from older gateways. */
  velocity?: Position;
  /** Degrees: nose-up and right-wing-down positive. */
  pitch?: number;
  roll?: number;
  /** Propulsion demand 0–1. */
  throttle?: number;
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
>;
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
  catalog: ScenarioSummary[];
  terrain: TerrainMetadata;
  sensor_time: number;
  sent_at: number;
  replay: boolean;
  events: { time: number; text: string }[];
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
  domains: Record<Domain, boolean>;
};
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
