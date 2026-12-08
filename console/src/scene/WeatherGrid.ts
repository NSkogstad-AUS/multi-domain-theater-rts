import * as THREE from "three";
import { geographic, sampleTerrain } from "../simulation/types";
import type { Scenario, TerrainData } from "../simulation/types";

/** Hourly per-cell weather written by tools/import_environment.py:
 * "east,north" cell index -> one row of `fields` per hour from `start`. */
export type WeatherGridData = {
  start: string;
  hours: number;
  step: number;
  fields: string[];
  cells: Record<string, (number | null)[][]>;
};
export type Values = Record<string, number | null | undefined>;

/** WMO code 3700 sea state for a significant wave height (m); matches the backend. */
export function seaState(waveHeight: number) {
  const i = [0, 0.1, 0.5, 1.25, 2.5, 4, 6, 9, 14].findIndex(
    (top) => waveHeight <= top,
  );
  return i < 0 ? 9 : i;
}

/** Blend two hourly rows like the backend: linear for amounts, shortest arc
 * for bearings. A missing value takes the nearer hour's. */
export function blendRows(
  fields: string[],
  a: (number | null)[],
  b: (number | null)[],
  f: number,
): Values {
  return Object.fromEntries(
    fields.map((name, i) => {
      const x = a[i],
        y = b[i];
      if (x == null || y == null) return [name, f < 0.5 ? x : y];
      if (/From|Toward|Direction/.test(name)) {
        const turn = ((((y - x + 180) % 360) + 360) % 360) - 180;
        return [name, (((x + turn * f) % 360) + 360) % 360];
      }
      return [name, x + (y - x) * f];
    }),
  );
}

// Minute-scale turbulence, identical to backend/weather.rs: a fixed sum of
// sines (17 s to 9 min) with phases hashed from the square, unit variance.
const PERIODS = [17, 41, 97, 233, 557];
const AMPLITUDES = [0.35, 0.45, 0.55, 0.45, 0.35];
const NORM = Math.sqrt(AMPLITUDES.reduce((s, a) => s + a * a, 0) / 2);
const CHANNEL_PACE = [1, 1, 3, 6, 12]; // wind, wind dir, waves, current, cloud

function phase(east: number, north: number, channel: number, k: number) {
  let h =
    (Math.imul(east, 73856093) ^
      Math.imul(north, 19349663) ^
      Math.imul(k + 8 * channel + 1, 83492791)) >>>
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h % 10000) / 10000;
}

export function noise(
  time: number,
  east: number,
  north: number,
  channel: number,
) {
  const t = time / CHANNEL_PACE[channel];
  let sum = 0;
  for (let k = 0; k < 5; k++)
    sum +=
      AMPLITUDES[k] *
      Math.sin(2 * Math.PI * (t / PERIODS[k] + phase(east, north, channel, k)));
  return sum / NORM;
}

/** Hourly means plus turbulence at `time` seconds into the grid, as the backend applies it. */
export function turbulent(
  v: Values,
  east: number,
  north: number,
  time: number,
) {
  const n = (channel: number) => noise(time, east, north, channel);
  const out = { ...v };
  if (v.windSpeed != null) {
    // Gust ≈ mean + 3σ; without a reported gust assume 10 % turbulence.
    const sigma =
      v.windGusts != null
        ? Math.max(v.windGusts - v.windSpeed, 0) / 3
        : 0.1 * v.windSpeed;
    out.windSpeed = Math.max(0, v.windSpeed + sigma * n(0));
    if (v.windFrom != null) {
      const wobble = Math.min(
        ((sigma / Math.max(v.windSpeed, 1)) * 180) / Math.PI,
        25,
      );
      out.windFrom = (((v.windFrom + wobble * n(1)) % 360) + 360) % 360;
    }
  }
  if (v.waveHeight != null)
    out.waveHeight = Math.max(0, v.waveHeight * (1 + 0.05 * n(2)));
  if (v.currentSpeed != null)
    out.currentSpeed = v.currentSpeed * (1 + 0.04 * n(3));
  // Cloud cover is an imported area fraction. Do not invent minute-scale
  // changes to the numerical readout; the cloud layer has its own observations.
  return out;
}

// Decimal places shown; bearings and percentages get none, everything else one.
const PRECISION: Record<string, number> = { currentSpeed: 2, waveHeight: 2 };
export function rounded(v: Values): Values {
  return Object.fromEntries(
    Object.entries(v).map(([name, x]) => {
      if (x == null) return [name, x];
      const places = /From|Toward|Direction|Cover/.test(name)
        ? 0
        : (PRECISION[name] ?? 1);
      const value = Math.round(x * 10 ** places) / 10 ** places;
      return [name, /From|Toward|Direction/.test(name) ? value % 360 : value];
    }),
  );
}

const GRID_Y = 5; // TheaterRenderer draws the map grid on this plane.

/** Theater-wide values in the grid's field names, for cells without their own. */
function theaterValues(env: Scenario["environment"]): Values {
  const o = env?.observed ?? {};
  return {
    windSpeed: env?.wind?.speed,
    windFrom: env?.wind?.from,
    windGusts: o.windGusts,
    cloudCover: o.cloudCover,
    waveHeight: o.waveHeight,
    waveFrom: o.waveDirection,
    wavePeriod: o.wavePeriod,
    currentSpeed: env?.current?.speed,
    currentToward: env?.current?.toward,
    seaSurfaceTemperature: o.seaSurfaceTemperature,
  };
}

/** Tooltip lines for one cell; marine lines only over water. */
export function cellLines(
  latitude: number,
  longitude: number,
  depth: number,
  v: Values,
  local: boolean,
) {
  const has = (...k: string[]) => k.every((key) => v[key] != null);
  const sea = depth < 0;
  return [
    `${latitude.toFixed(2)}°N ${longitude.toFixed(2)}°E · ${sea ? `${Math.round(-depth)} m deep` : `${Math.round(depth)} m`}`,
    has("windSpeed", "windFrom") &&
      `Wind ${v.windFrom}° ${v.windSpeed} m/s${v.windGusts != null ? `, gusts ${v.windGusts}` : ""}`,
    sea &&
      has("waveHeight") &&
      `Waves ${v.waveHeight} m${has("wavePeriod") ? ` · ${v.wavePeriod} s` : ""}${has("waveFrom") ? ` from ${v.waveFrom}°` : ""}`,
    sea &&
      has("currentSpeed", "currentToward") &&
      `Current ${v.currentSpeed} m/s → ${v.currentToward}°`,
    [
      has("cloudCover") && `Cloud ${v.cloudCover}%`,
      sea && has("seaSurfaceTemperature") && `SST ${v.seaSurfaceTemperature}°C`,
    ]
      .filter(Boolean)
      .join(" · "),
    !local && "Theater-wide values",
  ].filter((line): line is string => !!line);
}

/** One map-grid square and the weather shown for it. */
export type GridCell = {
  key: string;
  east: number;
  north: number;
  center: [number, number, number];
  latitude: number;
  longitude: number;
  /** Terrain height at the center; negative is depth. */
  elevation: number;
  values: Values;
  /** False when the square has no data of its own and shows theater-wide values. */
  local: boolean;
  time?: string;
};

type Tile = THREE.Group & {
  userData: { east: number; north: number; lift: number };
};

/** Hover and selection highlights, plus the hover tooltip, for map-grid cells. */
export class WeatherGrid {
  readonly object = new THREE.Group();
  private tip = document.createElement("div");
  private data: WeatherGridData | null = null;
  private env: Scenario["environment"];
  private hovered: string | null = null;
  private selected: string | null = null;
  private hoverTile: Tile;
  private selectTile: Tile;
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -GRID_Y);
  private hit = new THREE.Vector3();
  private abort: AbortController | null = null;
  private cellKeys: string[] = [];
  /** Called once a scenario's grid file has loaded. */
  onLoad = () => {};
  /** Sim seconds, and seconds from the grid's first hour to sim time zero. */
  private time = 0;
  private offset = 0;

  constructor(
    overlay: HTMLElement,
    private terrain: TerrainData,
    private step: number,
    private clip: <T extends THREE.Material>(material: T) => T,
    private relief = 1,
  ) {
    this.tip.className = "grid-tooltip";
    this.tip.hidden = true;
    overlay.appendChild(this.tip);
    this.hoverTile = this.tile("#9fd4e8", 0.12, 0.7, 0.03);
    this.selectTile = this.tile("#d8f1f8", 0.24, 1, 0.045);
    this.object.add(this.hoverTile, this.selectTile);
    this.object.renderOrder = 3;
  }

  /** A raised tile: translucent top plus its edges, built at cell (0, 0) one
   * unit tall; `move` stretches it to clear the square's highest terrain. */
  private tile(color: string, fill: number, edge: number, height: number) {
    const s = this.step;
    const box = new THREE.BoxGeometry(s, 1, s).translate(s / 2, 0.5, -s / 2);
    const top = new THREE.Mesh(
      new THREE.PlaneGeometry(s, s)
        .rotateX(-Math.PI / 2)
        .translate(s / 2, 1, -s / 2),
      this.clip(
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: fill,
          depthWrite: false,
        }),
      ),
    );
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(box),
      this.clip(
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: edge,
        }),
      ),
    );
    box.dispose();
    const group = new THREE.Group() as Tile;
    group.add(top, edges);
    group.userData = { east: 0, north: 0, lift: s * height };
    group.visible = false;
    return group;
  }

  /** Geometry is moved, not the group: the theater clip reads object-space xz. */
  private move(tile: Tile, key: string | null) {
    if (key === null) return void (tile.visible = false);
    const [east, north] = key.split(",").map(Number);
    const dx = (east - tile.userData.east) * this.step,
      dz = -(north - tile.userData.north) * this.step;
    tile.userData = { ...tile.userData, east, north };
    tile.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments)
        o.geometry.translate(dx, 0, dz);
    });
    // Scaling y keeps object-space xz, which the theater clip reads.
    tile.scale.y = this.peak(east, north) + tile.userData.lift;
    tile.visible = true;
  }

  /** Fractional hour into the grid for the current sim time, held at its ends. */
  private hour() {
    if (!this.data) return 0;
    return Math.min(
      this.data.hours - 1,
      Math.max(0, (this.time + this.offset) / 3600),
    );
  }

  /** Follows the sim clock; an open tooltip follows it too. */
  setTime(time: number) {
    if (time === this.time) return;
    this.time = time;
    if (this.hovered !== null) this.writeTip(this.hovered);
  }

  setScenario(scenario: Scenario) {
    this.env = scenario.environment;
    const start = Date.parse(scenario.startTimeUTC);
    const url = scenario.environment?.source?.grid;
    this.abort?.abort();
    this.data = null;
    this.cellKeys = [];
    // Only this terrain pack's own files.
    if (!url || !url.startsWith(`/terrains/${this.terrain.metadata.id}/`))
      return;
    this.abort = new AbortController();
    fetch(url, { signal: this.abort.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: WeatherGridData | null) => {
        if (d?.step !== this.step || !d.cells || !(d.hours >= 1)) return;
        this.data = d;
        this.cellKeys = Object.keys(d.cells);
        this.offset = (start - Date.parse(d.start)) / 1000 || 0;
        this.onLoad();
      })
      .catch(() => {});
  }

  private peaks = new Map<string, number>();
  /** Highest scene height of terrain (or the grid plane) in a square, sampled 9×9. */
  private peak(east: number, north: number) {
    const key = `${east},${north}`;
    let top = this.peaks.get(key);
    if (top === undefined) {
      top = GRID_Y;
      for (let i = 0; i <= 8; i++)
        for (let j = 0; j <= 8; j++)
          top = Math.max(
            top,
            sampleTerrain(
              this.terrain,
              (east + i / 8) * this.step,
              (north + j / 8) * this.step,
            ) * this.relief,
          );
      this.peaks.set(key, top);
    }
    return top;
  }

  /** The square where `ray` meets the terrain (or the grid plane over water),
   * inside the theater, as its "east,north" key. */
  keyAt(ray: THREE.Ray | null, radius: number) {
    const point = this.pointAt(ray, radius);
    return point
      ? `${Math.floor(point.x / this.step)},${Math.floor(-point.z / this.step)}`
      : null;
  }
  /** Where `ray` meets the terrain or sea, inside the theater (scene coordinates). */
  pointAt(ray: THREE.Ray | null, radius: number) {
    if (!ray) return null;
    // Walk the ray down to the surface: intersect a level plane, sample the
    // ground there, move the plane toward it, repeat.
    let level = GRID_Y,
      point: THREE.Vector3 | null = null;
    for (let i = 0; i < 12; i++) {
      this.plane.constant = -level;
      point = ray.intersectPlane(this.plane, this.hit);
      if (!point) return null;
      const ground = Math.max(
        GRID_Y,
        sampleTerrain(this.terrain, point.x, -point.z) * this.relief,
      );
      if (Math.abs(ground - level) < 2) break;
      level += (ground - level) * 0.7;
    }
    if (!point || Math.hypot(point.x, point.z) > radius) return null;
    return point;
  }

  /** Squares with data of their own. */
  keys() {
    return this.cellKeys;
  }

  /** The square containing a latitude/longitude (inverse of `geographic`). */
  keyAtGeographic(latitude: number, longitude: number) {
    const c = this.terrain.metadata.center;
    const east =
      (longitude - c.longitude) *
      111320 *
      Math.cos((c.latitude * Math.PI) / 180);
    const north = (latitude - c.latitude) * 111320;
    return `${Math.floor(east / this.step)},${Math.floor(north / this.step)}`;
  }

  /** `gusty` false: the smooth hourly blend without minute-scale turbulence. */
  cell(key: string, gusty = true): GridCell {
    const [east, north] = key.split(",").map(Number);
    const center: [number, number, number] = [
      (east + 0.5) * this.step,
      (north + 0.5) * this.step,
      0,
    ];
    const hour = this.hour(),
      rows = this.data?.cells[key],
      h0 = Math.floor(hour);
    const own =
      rows &&
      rounded(
        ((v: Values) =>
          gusty ? turbulent(v, east, north, this.time + this.offset) : v)(
          blendRows(
            this.data!.fields,
            rows[h0],
            rows[Math.min(h0 + 1, rows.length - 1)],
            hour - h0,
          ),
        ),
      );
    return {
      key,
      east,
      north,
      center,
      ...geographic(this.terrain.metadata, center),
      elevation: sampleTerrain(this.terrain, center[0], center[1]),
      values: own ?? theaterValues(this.env),
      local: !!own,
      time: own
        ? new Date(Date.parse(this.data!.start) + hour * 3600e3)
            .toISOString()
            .slice(11, 19) + "Z"
        : this.env?.source?.time,
    };
  }

  /** Returns true when a highlight changed and a redraw is needed. */
  hover(key: string | null, x = 0, y = 0, details = true) {
    this.tip.hidden = key === null || !details;
    if (key !== null && key !== this.hovered) this.writeTip(key);
    if (key !== null) this.place(x, y);
    if (key === this.hovered) return false;
    this.hovered = key;
    this.move(this.hoverTile, key === this.selected ? null : key);
    return true;
  }

  private writeTip(key: string) {
    const c = this.cell(key);
    this.tip.textContent = cellLines(
      c.latitude,
      c.longitude,
      c.elevation,
      c.values,
      c.local,
    ).join("\n");
  }

  select(key: string | null) {
    if (key === this.selected) return false;
    this.selected = key;
    this.move(this.selectTile, key);
    this.move(this.hoverTile, this.hovered === key ? null : this.hovered);
    return true;
  }

  /** Beside the cursor, flipped to stay inside the map. */
  private place(x: number, y: number) {
    const box = this.tip.parentElement!;
    const left =
      x + 14 + this.tip.offsetWidth > box.clientWidth
        ? x - 14 - this.tip.offsetWidth
        : x + 14;
    const top =
      y + 14 + this.tip.offsetHeight > box.clientHeight
        ? y - 14 - this.tip.offsetHeight
        : y + 14;
    this.tip.style.transform = `translate(${left}px, ${top}px)`;
  }

  dispose() {
    this.abort?.abort();
    this.tip.remove();
    this.object.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
    });
  }
}
