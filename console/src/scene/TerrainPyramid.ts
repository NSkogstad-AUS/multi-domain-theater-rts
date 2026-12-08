import * as THREE from "three";
import {
  CONTOUR_STYLES,
  LIGHT_CONTOUR_STYLES,
  CONTOUR_RENDER_ORDER,
  contourBucket,
} from "./ContourStyle";
import type { TerrainPyramid as Manifest } from "../simulation/types";
import { HEIGHT_TILE_SUFFIX, decodeHeights, gunzipped } from "./heightTiles";

type Tile = {
  key: string;
  level: number;
  x: number;
  y: number;
  bounds: THREE.Box3;
  view?: THREE.Group;
  loading?: boolean;
  retryAt: number;
  lastUsed: number;
};

/**
 * Lift below-zero samples the OSM coastline puts on land (dike-protected or
 * reclaimed lowland) to `height`, so they render as land rather than sea.
 * `mask` covers the finest level; coarser tiles hit every 2^k-th sample.
 */
export function applyLowland(
  heights: Float32Array,
  mask: Uint8Array,
  columns: number,
  tile: { level: number; x: number; y: number },
  segments: number,
  maxLevel: number,
  height: number,
) {
  const step = 2 ** (maxLevel - tile.level),
    side = segments + 1;
  for (let y = 0; y <= segments; y++)
    for (let x = 0; x <= segments; x++) {
      const i = y * side + x;
      if (
        heights[i] < height &&
        mask[
          (tile.y * segments + y) * step * columns +
            (tile.x * segments + x) * step
        ]
      )
        heights[i] = height;
    }
}

// A local quadtree keeps screen-space detail bounded. Parents remain visible
// until every replacement child is ready, so a tile load never opens a hole.
export class TerrainPyramid {
  readonly group = new THREE.Group();
  private tiles = new Map<string, Tile>();
  private material: THREE.MeshStandardMaterial;
  private lineMaterials: THREE.LineBasicMaterial[];
  private abort = new AbortController();
  private pending = 0;
  private queued = new Set<string>();
  private lastUpdate = -Infinity;
  private contours = true;
  private seabedContours = true;
  private disposed = false;
  private frustum = new THREE.Frustum();
  private matrix = new THREE.Matrix4();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private nextRetry = Infinity;
  private lowland: Promise<{
    mask: Uint8Array;
    columns: number;
    height: number;
  } | null>;

  constructor(
    private manifest: Manifest,
    clip: <T extends THREE.Material>(material: T) => T,
    private onChange: () => void = () => {},
  ) {
    this.material = clip(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.96,
        metalness: 0,
        userData: { terrainRelief: true },
      }),
    );
    this.lineMaterials = CONTOUR_STYLES.map((style, index) =>
      clip(
        new THREE.LineBasicMaterial({
          ...style,
          transparent: true,
          depthWrite: false,
          userData: { terrainContour: index },
        }),
      ),
    );
    // Optional display correction; a pack without it renders unchanged.
    const lowlandUrl = /\/detail\/[^/]+$/.test(manifest.tileRoot)
      ? manifest.tileRoot.replace(/\/detail\/[^/]+$/, "/lowland.json")
      : null;
    this.lowland = (
      lowlandUrl
        ? fetch(lowlandUrl, { signal: this.abort.signal })
        : Promise.resolve(null)
    )
      .then((r) =>
        r?.ok && !r.headers.get("content-type")?.includes("text/html")
          ? r.json()
          : null,
      )
      .then((data) => {
        if (
          data?.version !== 1 ||
          data.sourceRevision !== manifest.revision ||
          data.columns !== manifest.segments * 2 ** manifest.maxLevel + 1
        )
          return null;
        const mask = new Uint8Array(data.columns * data.columns);
        for (const i of data.indices) mask[i] = 1;
        return {
          mask,
          columns: data.columns,
          height: data.displayHeightMeters,
        };
      })
      .catch(() => null);
    this.request(this.tile(0, 0, 0));
  }

  private tile(level: number, x: number, y: number): Tile {
    const key = `${level}/${x}-${y}`;
    const cached = this.tiles.get(key);
    if (cached) return cached;
    const m = this.manifest,
      count = 2 ** level;
    const west = (x / count - 0.5) * m.widthMeters;
    const south = (y / count - 0.5) * m.heightMeters;
    const tile: Tile = {
      key,
      level,
      x,
      y,
      retryAt: 0,
      lastUsed: performance.now(),
      bounds: new THREE.Box3(
        new THREE.Vector3(west, m.minElevation, south),
        new THREE.Vector3(
          west + m.widthMeters / count,
          m.maxElevation,
          south + m.heightMeters / count,
        ),
      ),
    };
    this.tiles.set(key, tile);
    return tile;
  }

  private request(tile: Tile) {
    if (tile.retryAt > performance.now()) {
      this.scheduleRetry(tile.retryAt);
      return;
    }
    if (tile.view || tile.loading || this.disposed) return;
    this.queued.add(tile.key);
    this.pump();
  }
  private scheduleRetry(at: number) {
    if (this.disposed || at >= this.nextRetry) return;
    clearTimeout(this.retryTimer);
    this.nextRetry = at;
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = undefined;
        this.nextRetry = Infinity;
        if (!this.disposed) {
          this.lastUpdate = -Infinity;
          this.onChange();
        }
      },
      Math.max(0, at - performance.now()),
    );
  }
  private pump() {
    while (this.pending < 3 && this.queued.size && !this.disposed) {
      const key = this.queued.values().next().value!;
      this.queued.delete(key);
      const tile = this.tiles.get(key);
      if (!tile || tile.view || tile.loading) continue;
      tile.loading = true;
      this.pending++;
      fetch(`${this.manifest.tileRoot}/${key}${HEIGHT_TILE_SUFFIX}`, {
        signal: this.abort.signal,
      })
        .then(async (response) => {
          if (!response.ok)
            throw new Error(`Terrain tile ${key}: ${response.status}`);
          const bytes = await gunzipped(await response.arrayBuffer());
          if (this.disposed) return;
          const values = decodeHeights(
            bytes,
            this.manifest.segments + 1,
            this.manifest.heightStep,
          );
          if (values.some((v) => !Number.isFinite(v)))
            throw new Error(`Non-finite terrain tile ${key}`);
          const lowland = await this.lowland;
          if (this.disposed) return;
          if (lowland)
            applyLowland(
              values,
              lowland.mask,
              lowland.columns,
              tile,
              this.manifest.segments,
              this.manifest.maxLevel,
              lowland.height,
            );
          tile.view = this.build(tile, values);
          tile.view.visible = false;
          this.group.add(tile.view);
          this.lastUpdate = -Infinity;
          this.onChange();
        })
        .catch((error) => {
          if (this.disposed) return;
          if (error.name !== "AbortError") {
            tile.retryAt = performance.now() + 5000;
            this.scheduleRetry(tile.retryAt);
            console.warn(
              "Detailed terrain tile unavailable; retaining parent.",
              error,
            );
          }
        })
        .finally(() => {
          tile.loading = false;
          this.pending--;
          this.pump();
        });
    }
  }

  private build(tile: Tile, heights: Float32Array) {
    const n = this.manifest.segments,
      side = n + 1;
    const width = tile.bounds.max.x - tile.bounds.min.x;
    const depth = tile.bounds.max.z - tile.bounds.min.z;
    const positions: number[] = [],
      colors: number[] = [],
      indices: number[] = [];
    const low = new THREE.Color("#474747"),
      rock = new THREE.Color("#727272"),
      ridge = new THREE.Color("#8a8a8a"),
      deep = new THREE.Color("#242424"),
      color = new THREE.Color();
    for (let y = 0; y <= n; y++)
      for (let x = 0; x <= n; x++) {
        const i = y * side + x,
          h = heights[i];
        positions.push(
          tile.bounds.min.x + (x / n) * width,
          h,
          tile.bounds.min.z + (y / n) * depth,
        );
        const dx =
          (heights[y * side + Math.min(n, x + 1)] -
            heights[y * side + Math.max(0, x - 1)]) /
          ((width / n) * (x === 0 || x === n ? 1 : 2));
        const dy =
          (heights[Math.min(n, y + 1) * side + x] -
            heights[Math.max(0, y - 1) * side + x]) /
          ((depth / n) * (y === 0 || y === n ? 1 : 2));
        if (h < 0)
          color
            .copy(deep)
            .multiplyScalar(0.7 + Math.max(0, 1 + h / 450) * 0.35);
        else {
          color
            .copy(low)
            .lerp(rock, Math.min(1, h / 500 + Math.hypot(dx, dy) * 0.7));
          if (h > 650) color.lerp(ridge, Math.min(0.2, (h - 650) / 1200));
        }
        colors.push(color.r, color.g, color.b);
      }
    const lines: number[][] = CONTOUR_STYLES.map(() => []);
    const levels = this.manifest.contourLevels ?? [
      0, 100, 200, 400, 600, 800, -100, -200, -300,
    ];
    const missing = (index: number) =>
      this.manifest.zeroIsNoData !== false && heights[index] === 0;
    const triangle = (a: number, b: number, c: number) => {
      if (missing(a) || missing(b) || missing(c)) return;
      indices.push(a, b, c);
      const low = Math.min(heights[a], heights[b], heights[c]);
      const high = Math.max(heights[a], heights[b], heights[c]);
      for (const level of levels) {
        if (level < low || level > high) continue;
        const ids = [a, b, c],
          crosses: number[] = [];
        for (let edge = 0; edge < 3; edge++) {
          const u = ids[edge],
            v = ids[(edge + 1) % 3],
            hu = heights[u],
            hv = heights[v];
          if (hu < level === hv < level) continue;
          const t = (level - hu) / (hv - hu);
          crosses.push(
            positions[u * 3] + (positions[v * 3] - positions[u * 3]) * t,
            level + 0.8,
            positions[u * 3 + 2] +
              (positions[v * 3 + 2] - positions[u * 3 + 2]) * t,
          );
        }
        if (crosses.length === 6)
          lines[
            contourBucket(
              level,
              this.manifest.minElevation,
              this.manifest.maxElevation,
            )
          ].push(...crosses);
      }
    };
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const a = y * side + x,
          b = a + side,
          c = a + 1,
          d = b + 1;
        triangle(a, b, c);
        triangle(c, b, d);
      }
    // Downward edge skirts conceal cracks between neighboring LODs. They never
    // replace top-surface elevations or bridge missing survey cells.
    const edges = [
      Array.from({ length: side }, (_, i) => i),
      Array.from({ length: side }, (_, i) => i * side + n),
      Array.from({ length: side }, (_, i) => n * side + n - i),
      Array.from({ length: side }, (_, i) => (n - i) * side),
    ];
    const skirtDepth = Math.max(15, width / n);
    for (const edge of edges)
      for (let i = 0; i < n; i++) {
        const a = edge[i],
          b = edge[i + 1];
        if (missing(a) || missing(b)) continue;
        const c = positions.length / 3;
        // Separate wall vertices keep vertical faces out of the top-surface
        // normal average; sharing them creates an artificial dark tile grid.
        for (const [j, drop] of [
          [a, 0],
          [b, 0],
          [a, skirtDepth],
          [b, skirtDepth],
        ]) {
          positions.push(
            positions[j * 3],
            positions[j * 3 + 1] - drop,
            positions[j * 3 + 2],
          );
          colors.push(colors[j * 3], colors[j * 3 + 1], colors[j * 3 + 2]);
        }
        indices.push(c, c + 1, c + 2, c + 1, c + 3, c + 2);
      }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3),
    );
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geometry, this.material));
    lines.forEach((points, index) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
      const line = new THREE.LineSegments(g, this.lineMaterials[index]);
      line.userData.contour = index;
      line.renderOrder = CONTOUR_RENDER_ORDER;
      line.visible =
        index === 0 ||
        (this.contours && (this.seabedContours || ![2, 4].includes(index)));
      group.add(line);
    });
    return group;
  }

  setTheme(light: boolean) {
    const styles = light ? LIGHT_CONTOUR_STYLES : CONTOUR_STYLES;
    this.lineMaterials.forEach((material, index) => {
      material.color.set(styles[index].color);
      material.opacity = styles[index].opacity;
    });
  }

  setOptions(contours: boolean, _bathymetry: boolean) {
    this.contours = contours;
    for (const tile of this.tiles.values())
      for (const child of tile.view?.children ?? []) {
        const index = child.userData.contour;
        if (index !== undefined)
          child.visible =
            index === 0 ||
            (contours && (this.seabedContours || ![2, 4].includes(index)));
      }
  }

  setSeabedContours(visible: boolean) {
    this.seabedContours = visible;
    this.setOptions(this.contours, false);
  }

  update(
    camera: THREE.PerspectiveCamera,
    viewportHeight: number,
    now: number,
    settled = false,
  ) {
    if ((!settled && now - this.lastUpdate < 180) || this.disposed) return;
    this.lastUpdate = now;
    const root = this.tile(0, 0, 0);
    if (!root.view) {
      this.request(root);
      return;
    }
    this.matrix.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    this.frustum.setFromProjectionMatrix(this.matrix);
    const focal =
      viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    const selected: Tile[] = [root];
    const waiting = new Set<string>();
    const radius =
      Math.min(this.manifest.widthMeters, this.manifest.heightMeters) / 2;
    while (selected.length < 157) {
      let best: Tile | undefined,
        bestError = 3;
      for (const node of selected) {
        if (
          node.level >= this.manifest.maxLevel ||
          waiting.has(node.key) ||
          !this.frustum.intersectsBox(node.bounds)
        )
          continue;
        const distance = Math.max(
          50,
          node.bounds.distanceToPoint(camera.position),
        );
        const error =
          (((node.bounds.max.x - node.bounds.min.x) / this.manifest.segments) *
            focal) /
          distance;
        if (error > bestError) {
          best = node;
          bestError = error;
        }
      }
      if (!best) break;
      const children: Tile[] = [];
      for (let y = 0; y < 2; y++)
        for (let x = 0; x < 2; x++) {
          const child = this.tile(
            best.level + 1,
            best.x * 2 + x,
            best.y * 2 + y,
          );
          const nearX = THREE.MathUtils.clamp(
            0,
            child.bounds.min.x,
            child.bounds.max.x,
          );
          const nearZ = THREE.MathUtils.clamp(
            0,
            child.bounds.min.z,
            child.bounds.max.z,
          );
          if (Math.hypot(nearX, nearZ) > radius) continue;
          children.push(child);
          child.lastUsed = now;
          this.request(child);
        }
      if (children.some((c) => !c.view)) {
        waiting.add(best.key);
        continue;
      }
      selected.splice(selected.indexOf(best), 1, ...children);
    }
    for (const tile of this.tiles.values())
      if (tile.view) tile.view.visible = false;
    for (const tile of selected) {
      tile.view!.visible = true;
      tile.lastUsed = now;
    }
    const evictable = [...this.tiles.values()]
      .filter((t) => t.view && !t.view.visible && t.level > 0 && !t.loading)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    const loaded = [...this.tiles.values()].filter((t) => t.view).length;
    for (const tile of evictable.slice(0, Math.max(0, loaded - 240))) {
      this.disposeView(tile);
      tile.view = undefined;
    }
  }

  private disposeView(tile: Tile) {
    tile.view?.traverse((object) => {
      (object as THREE.Mesh).geometry?.dispose();
    });
    tile.view?.removeFromParent();
  }
  dispose() {
    this.disposed = true;
    this.abort.abort();
    clearTimeout(this.retryTimer);
    this.queued.clear();
    for (const tile of this.tiles.values()) this.disposeView(tile);
    this.tiles.clear();
    this.material.dispose();
    this.lineMaterials.forEach((m) => m.dispose());
    this.group.removeFromParent();
  }
}
