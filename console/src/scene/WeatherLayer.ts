import * as THREE from "three";
import type { Values, WeatherGrid } from "./WeatherGrid";
import type { WeatherLayerId } from "../simulation/types";

type LayerSpec = {
  label: string;
  unit: string;
  field: string;
  range: [number, number];
  /** Color stops from range[0] to range[1]. */
  colors: string[];
  /** Bearing the arrows point toward, if the layer has a direction. */
  toward?: (v: Values) => number | null | undefined;
  /** Cloud fades in with cover instead of a fixed opacity. */
  alphaByValue?: boolean;
  /** Extra line for the legend. */
  note?: string;
};

export const WEATHER_LAYERS: Record<WeatherLayerId, LayerSpec> = {
  wind: {
    label: "Wind speed",
    unit: "m/s",
    field: "windSpeed",
    range: [0, 20],
    colors: ["#26406e", "#2a7fb8", "#3fbfa0", "#e8d454", "#e8743b", "#c2306b"],
    toward: (v) => (v.windFrom == null ? null : v.windFrom + 180),
  },
  current: {
    label: "Ocean current",
    unit: "m/s",
    field: "currentSpeed",
    range: [0, 2],
    colors: ["#1c2b4c", "#1f6f8b", "#3fbfa0", "#c8eaa0"],
    toward: (v) => v.currentToward,
  },
  waves: {
    label: "Wave height",
    unit: "m",
    field: "waveHeight",
    range: [0, 5],
    colors: ["#1c2b4c", "#2a5fa0", "#6a4cc0", "#c04ca8", "#f29080"],
    toward: (v) => (v.waveFrom == null ? null : v.waveFrom + 180),
  },
  cloud: {
    label: "Satellite clouds",
    unit: "%",
    field: "cloudCover",
    range: [0, 100],
    colors: ["#9aa7ad", "#f4f7f8"],
    alphaByValue: true,
    note: "Observed cloud tops · JMA / NOAA Himawari-9",
  },
  sst: {
    label: "Sea surface temp.",
    unit: "°C",
    field: "seaSurfaceTemperature",
    range: [22, 32],
    colors: ["#2b3a8c", "#2f8fcf", "#55c0a0", "#e8d454", "#e8743b", "#c0303a"],
  },
};

/** Color at fraction 0..1 along a layer's stops. */
function ramp(colors: THREE.Color[], f: number, out: THREE.Color) {
  const x = Math.min(1, Math.max(0, f)) * (colors.length - 1);
  const i = Math.min(colors.length - 2, Math.floor(x));
  return out.copy(colors[i]).lerp(colors[i + 1], x - i);
}

/** Map overlay for one weather field: a smooth heatmap plus direction arrows. */
export class WeatherLayer {
  readonly object = new THREE.Group();
  private texture: THREE.DataTexture;
  private pixels: Uint8Array;
  private arrows: THREE.InstancedMesh;
  private n: number;
  private layer: WeatherLayerId | null = null;
  private drawnAt = NaN;

  constructor(
    private grid: WeatherGrid,
    private step: number,
    private radius: number,
    clip: <T extends THREE.Material>(material: T) => T,
  ) {
    this.n = Math.ceil(radius / step);
    const size = 2 * this.n;
    this.pixels = new Uint8Array(size * size * 4);
    this.texture = new THREE.DataTexture(this.pixels, size, size);
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter;
    // Drawn over terrain and water alike, like a weather chart.
    const heat = new THREE.Mesh(
      new THREE.PlaneGeometry(size * step, size * step).rotateX(-Math.PI / 2),
      clip(
        new THREE.MeshBasicMaterial({
          map: this.texture,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      ),
    );
    heat.position.y = 6;
    heat.renderOrder = 4;
    // A flat arrow one unit long, pointing north (−z), centered on its middle.
    const shape = new THREE.Shape()
      .moveTo(-0.05, -0.5)
      .lineTo(0.05, -0.5)
      .lineTo(0.05, 0.12)
      .lineTo(0.18, 0.12)
      .lineTo(0, 0.5)
      .lineTo(-0.18, 0.12)
      .lineTo(-0.05, 0.12)
      .closePath();
    this.arrows = new THREE.InstancedMesh(
      new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: "#eef6f8",
        transparent: true,
        opacity: 0.8,
        depthTest: false,
        depthWrite: false,
      }),
      size * size,
    );
    this.arrows.renderOrder = 5;
    this.arrows.frustumCulled = false;
    this.object.add(heat, this.arrows);
    this.object.visible = false;
  }

  /** Returns true when something changed and a redraw is needed. */
  show(layer: WeatherLayerId | null) {
    if (layer === this.layer) return false;
    this.layer = layer;
    this.object.visible = layer !== null;
    this.drawnAt = NaN;
    return true;
  }

  /** Redraw for sim `time`; at most once per sim second. Returns true if redrawn. */
  update(time: number) {
    if (!this.layer || Math.abs(time - this.drawnAt) < 1) return false;
    const keys = this.grid.keys();
    if (!keys.length) return false;
    this.drawnAt = time;
    const spec = WEATHER_LAYERS[this.layer];
    const stops = spec.colors.map((c) => new THREE.Color(c));
    const [low, high] = spec.range;
    const size = 2 * this.n,
      px = this.pixels,
      color = new THREE.Color();
    px.fill(0);
    const matrix = new THREE.Matrix4(),
      rotation = new THREE.Quaternion(),
      up = new THREE.Vector3(0, 1, 0),
      position = new THREE.Vector3(),
      scale = new THREE.Vector3();
    let count = 0;
    for (const key of keys) {
      const c = this.grid.cell(key);
      const value = c.values[spec.field];
      const col = c.east + this.n,
        row = c.north + this.n;
      if (value == null || col < 0 || row < 0 || col >= size || row >= size)
        continue;
      const f = (value - low) / (high - low);
      ramp(stops, f, color);
      const at = (row * size + col) * 4;
      px[at] = color.r * 255;
      px[at + 1] = color.g * 255;
      px[at + 2] = color.b * 255;
      px[at + 3] = (spec.alphaByValue ? Math.min(1, f) * 0.85 : 0.55) * 255;
      const toward = spec.toward?.(c.values);
      if (
        toward == null ||
        Math.hypot(c.center[0], c.center[1]) > this.radius - this.step / 2
      )
        continue;
      const length = this.step * 0.8 * Math.min(1, 0.3 + 0.7 * f);
      rotation.setFromAxisAngle(up, (-toward * Math.PI) / 180);
      position.set(c.center[0], 8, -c.center[1]);
      scale.set(length, 1, length);
      this.arrows.setMatrixAt(
        count++,
        matrix.compose(position, rotation, scale),
      );
    }
    this.bleed();
    this.texture.needsUpdate = true;
    this.arrows.count = count;
    this.arrows.instanceMatrix.needsUpdate = true;
    return true;
  }

  /** Give empty texels a neighbour's color (still transparent), so linear
   * filtering fades edges out instead of darkening them. */
  private bleed() {
    const size = 2 * this.n,
      px = this.pixels;
    for (let row = 0; row < size; row++)
      for (let col = 0; col < size; col++) {
        const at = (row * size + col) * 4;
        if (px[at + 3]) continue;
        for (const [dr, dc] of [
          [0, 1],
          [0, -1],
          [1, 0],
          [-1, 0],
        ]) {
          const r = row + dr,
            c = col + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const from = (r * size + c) * 4;
          if (!px[from + 3]) continue;
          px[at] = px[from];
          px[at + 1] = px[from + 1];
          px[at + 2] = px[from + 2];
          break;
        }
      }
  }

  dispose() {
    this.texture.dispose();
    this.object.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
    });
  }
}
