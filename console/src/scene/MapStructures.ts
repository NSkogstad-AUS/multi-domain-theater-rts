import * as THREE from "three";
import type { TerrainMetadata } from "../simulation/types";

export type StructureEntry = {
  id?: string;
  file: string;
  sha256: string;
  bytes: number;
  compression?: "gzip";
  compressedBytes?: number;
  origin: [number, number];
  scale: number;
  bounds: [number, number, number, number, number, number];
  counts: Record<string, number>;
};
export type StructureManifest = {
  version: number;
  revision: string;
  attribution: string;
  attributionUrl: string;
  heightNote: string;
  overview: StructureEntry | null;
  overviews?: StructureEntry[];
  tiles: StructureEntry[];
  areas: {
    name: string;
    kind: string;
    center: [number, number];
    features: number;
    statistics: Record<string, number>;
  }[];
  osmStructureRevision?: string;
};

type Tile = {
  root: string;
  entry: StructureEntry;
  box: THREE.Box3;
  mesh?: THREE.Mesh;
  loading?: boolean;
  wanted: boolean;
  used: number;
  retryAt: number;
};

/**
 * Flat features (roads, runways, aprons, built-up areas) are height-sampled
 * only at their vertices, so terrain between vertices can cut through them.
 * Pull their log depth ~0.5% toward the camera: enough to stay above the
 * ground they lie on, far too little to show through hills in front.
 */
export const DRAPE_DEPTH_BIAS = 0.0003;
export function drapeOverTerrain(material: THREE.Material) {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <logdepthbuf_fragment>",
      `#include <logdepthbuf_fragment>
#if defined( USE_LOGARITHMIC_DEPTH_BUFFER )
gl_FragDepth -= ${DRAPE_DEPTH_BIAS.toFixed(6)};
#endif`,
    );
  };
  material.customProgramCacheKey = () => "map-structure-drape-v1";
}

// TMS1: raw positions and indices. TMS2: Int16 positions as per-axis deltas,
// indices as zigzag deltas (see tools/build_map_structures.mjs).
const TMS1 = 0x31534d54,
  TMS2 = 0x32534d54,
  MAGICS = [TMS1, TMS2];

export async function decompressStructures(
  buffer: ArrayBuffer,
  entry: StructureEntry,
) {
  // A host may already decode a .gz file through Content-Encoding. Detect the
  // mesh magic before decompressing, so static and compression-aware hosts work.
  if (
    buffer.byteLength >= 4 &&
    MAGICS.includes(new DataView(buffer).getUint32(0, true))
  )
    return buffer;
  if (entry.compression !== "gzip") return buffer;
  if (typeof DecompressionStream === "undefined")
    throw new Error("City detail needs a browser with gzip stream support.");
  const stream = new Blob([buffer])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export function decodeStructures(buffer: ArrayBuffer, entry: StructureEntry) {
  if (buffer.byteLength < 16 || buffer.byteLength !== entry.bytes)
    throw new Error("Mapped structure mesh has an invalid length.");
  const header = new DataView(buffer);
  const magic = header.getUint32(0, true),
    vertices = header.getUint32(4, true),
    indices = header.getUint32(8, true),
    groups = header.getUint32(12, true);
  if (
    !MAGICS.includes(magic) ||
    !vertices ||
    vertices > 2_000_000 ||
    indices > 6_000_000 ||
    groups > 5
  )
    throw new Error("Mapped structure mesh has an invalid header.");
  if (![0.5, 1, 2].includes(entry.scale))
    throw new Error("Unsupported structure mesh scale.");
  const start = 16 + groups * 12;
  const positionBytes = vertices * 3 * (entry.scale === 1 ? 4 : 2);
  const indexOffset = (start + positionBytes + 3) & ~3;
  if (indexOffset + indices * 4 !== buffer.byteLength)
    throw new Error("Invalid structure mesh dimensions.");
  const positions =
    entry.scale === 1
      ? new Float32Array(buffer, start, vertices * 3)
      : new Int16Array(buffer, start, vertices * 3);
  const index = new Uint32Array(buffer, indexOffset, indices);
  if (magic === TMS2) {
    // Int16Array assignment wraps, matching the writer's wrapping deltas.
    if (entry.scale !== 1)
      for (let i = 3; i < positions.length; i++)
        positions[i] += positions[i - 3];
    for (let i = 0, prev = 0; i < indices; i++) {
      const z = index[i];
      prev = (prev + ((z >>> 1) ^ -(z & 1))) >>> 0;
      index[i] = prev;
    }
  }
  for (const value of positions)
    if (!Number.isFinite(value)) throw new Error("Invalid mapped coordinate.");
  for (const value of index)
    if (value >= vertices) throw new Error("Invalid structure triangle index.");
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  for (let i = 0; i < groups; i++) {
    const at = 16 + i * 12;
    const first = header.getUint32(at, true),
      count = header.getUint32(at + 4, true),
      material = header.getUint32(at + 8, true);
    if (first + count > indices || count % 3 || material > 4) {
      geometry.dispose();
      throw new Error("Invalid mapped material group.");
    }
    geometry.addGroup(first, count, material);
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function validEntry(entry: StructureEntry) {
  return (
    entry &&
    /^[a-f0-9]{16}\.bin(?:\.gz)?$/.test(entry.file) &&
    /^[a-f0-9]{64}$/.test(entry.sha256) &&
    Number.isInteger(entry.bytes) &&
    entry.bytes >= 16 &&
    entry.bytes <= 64_000_000 &&
    [0.5, 1, 2].includes(entry.scale) &&
    Array.isArray(entry.origin) &&
    entry.origin.length === 2 &&
    entry.origin.every(Number.isFinite) &&
    Array.isArray(entry.bounds) &&
    entry.bounds.length === 6 &&
    entry.bounds.every(Number.isFinite)
  );
}

function validManifest(manifest: StructureManifest) {
  return (
    manifest.version === 1 &&
    /^[a-f0-9]{16}$/.test(manifest.revision) &&
    Array.isArray(manifest.tiles) &&
    manifest.tiles.length <= 4096 &&
    manifest.tiles.every(validEntry) &&
    (!manifest.overview || validEntry(manifest.overview)) &&
    (manifest.overviews === undefined ||
      (Array.isArray(manifest.overviews) &&
        manifest.overviews.length <= 1024 &&
        manifest.overviews.every(validEntry)))
  );
}

// Byte budgets let sparse/rural tiles stay visible instead of stopping at an
// arbitrary 24-tile wall, while bounding dense-city geometry and GPU memory.
export const STRUCTURE_VISIBLE_BYTES = 96 * 1024 * 1024;
export const STRUCTURE_CACHE_BYTES = 160 * 1024 * 1024;

// Local, optional mapped scenery. Cities share batched meshes and a bounded
// cache; distant views use urban/airfield outlines instead of loading buildings.
export class MapStructures {
  readonly group = new THREE.Group();
  private material: THREE.MeshStandardMaterial[];
  private abort = new AbortController();
  private manifest?: StructureManifest;
  private tiles: Tile[] = [];
  private overviews: Tile[] = [];
  private pending = 0;
  private disposed = false;
  private enabled = true;
  private light = false;
  private lastUpdate = -Infinity;
  private frustum = new THREE.Frustum();
  private projection = new THREE.Matrix4();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private root: string;
  private buildingManifest?: string;
  private eye = new THREE.Vector3();

  constructor(
    terrain: TerrainMetadata,
    private changed: () => void,
    private status: (message: string) => void = () => {},
  ) {
    this.root = `/terrains/${terrain.id}/structures/`;
    if (
      terrain.buildingManifest ===
      `/terrains/${terrain.id}/buildings/manifest.json`
    )
      this.buildingManifest = terrain.buildingManifest;
    // buildings, roads, runways, aprons, built-up areas. Area fills stay a
    // faint tint over the #474747 lowland so they do not read as white blotches.
    this.material = ["#c4c4c4", "#9c9c9c", "#3a3a3a", "#585858", "#4e4e4e"].map(
      (color, index) => {
        const material = new THREE.MeshStandardMaterial({
          color,
          roughness: 1,
          metalness: 0,
          flatShading: true,
          side: THREE.DoubleSide,
        });
        if (index > 0) drapeOverTerrain(material);
        return material;
      },
    );
    void this.loadManifest();
  }
  private async loadManifest() {
    try {
      const response = await fetch(this.root + "manifest.json", {
        signal: this.abort.signal,
      });
      if (
        response.status === 404 ||
        response.headers?.get("content-type")?.includes("text/html")
      )
        return; // Other terrain packs need not carry city data.
      if (!response.ok)
        throw new Error(`Mapped scenery unavailable (${response.status}).`);
      const manifest: StructureManifest = await response.json();
      if (!validManifest(manifest))
        throw new Error("Mapped scenery manifest is invalid.");
      if (this.disposed) return;
      this.manifest = manifest;
      const tile = (entry: StructureEntry, root = this.root): Tile => ({
        root,
        entry,
        box: new THREE.Box3(
          new THREE.Vector3(...entry.bounds.slice(0, 3)),
          new THREE.Vector3(...entry.bounds.slice(3, 6)),
        ),
        wanted: false,
        used: 0,
        retryAt: 0,
      });
      this.tiles = manifest.tiles.map((entry) => tile(entry));
      this.overviews = (
        manifest.overviews ?? (manifest.overview ? [manifest.overview] : [])
      ).map((entry) => tile(entry));
      this.status("");
      this.lastUpdate = -Infinity;
      this.changed();
      if (this.buildingManifest) {
        const response = await fetch(this.buildingManifest, {
          signal: this.abort.signal,
        });
        if (!response.ok)
          throw new Error(
            `Extra building coverage unavailable (${response.status}).`,
          );
        const extra: StructureManifest = await response.json();
        if (
          !validManifest(extra) ||
          extra.osmStructureRevision !== manifest.revision
        )
          throw new Error(
            "Extra building coverage needs rebuilding for this scenery revision.",
          );
        if (this.disposed) return;
        const root = this.buildingManifest.replace(/manifest\.json$/, "");
        this.tiles.push(...extra.tiles.map((entry) => tile(entry, root)));
        this.lastUpdate = -Infinity;
        this.changed();
      }
    } catch (error) {
      if (!this.disposed)
        this.status(error instanceof Error ? error.message : String(error));
    }
  }
  setTheme(light: boolean) {
    this.light = light;
    const colors = light
      ? ["#aaaaa4", "#85857f", "#999993", "#b6b6af", "#bdbdb6"]
      : ["#c4c4c4", "#9c9c9c", "#3a3a3a", "#585858", "#4e4e4e"];
    this.material.forEach((material, index) => {
      material.color.set(colors[index]);
      material.transparent = light && index > 0;
      material.depthWrite = !light || index === 0;
      material.needsUpdate = true;
    });
    this.updateOpacity();
    this.changed();
  }

  private updateOpacity() {
    // Regional roads and urban polygons are context, not a stippled texture.
    // Keep full geometry and restore its detail as the camera approaches.
    const regional = THREE.MathUtils.smoothstep(this.eye.y, 50000, 200000);
    const opacities = [1, 0.45, 0.65, 0.25, 0.16];
    this.material.forEach((material, index) => {
      material.opacity =
        this.light && index > 0 ? opacities[index] * (1 - regional * 0.65) : 1;
    });
  }

  setVisible(visible: boolean) {
    if (visible && !this.enabled && !this.manifest) void this.loadManifest();
    this.lastUpdate = -Infinity;
    this.enabled = visible;
    this.group.visible = visible;
    this.changed();
  }
  private request(tile: Tile) {
    if (
      tile.mesh ||
      tile.loading ||
      this.pending >= 4 ||
      tile.retryAt > performance.now()
    )
      return;
    tile.loading = true;
    this.pending++;
    void fetch(tile.root + tile.entry.file, { signal: this.abort.signal })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            `Mapped scenery tile unavailable (${response.status}).`,
          );
        const downloaded = await response.arrayBuffer();
        const buffer = await decompressStructures(downloaded, tile.entry);
        if (this.disposed) return;
        if (globalThis.crypto?.subtle) {
          const hash = await globalThis.crypto.subtle.digest("SHA-256", buffer);
          const digest = Array.from(new Uint8Array(hash), (value) =>
            value.toString(16).padStart(2, "0"),
          ).join("");
          if (digest !== tile.entry.sha256)
            throw new Error("Mapped scenery checksum mismatch.");
        }
        if (this.disposed) return;
        const geometry = decodeStructures(buffer, tile.entry);
        const mesh = new THREE.Mesh(geometry, this.material);
        mesh.position.set(tile.entry.origin[0], 0, -tile.entry.origin[1]);
        mesh.scale.setScalar(tile.entry.scale);
        mesh.visible = tile.wanted && this.enabled;
        tile.mesh = mesh;
        this.group.add(mesh);
        tile.retryAt = 0;
        this.status("");
      })
      .catch((error) => {
        if (!this.disposed) {
          tile.retryAt = performance.now() + 10000;
          this.status(error instanceof Error ? error.message : String(error));
          if (!this.timer)
            this.timer = setTimeout(() => {
              this.timer = undefined;
              this.lastUpdate = -Infinity;
              this.changed();
            }, 10050);
        }
      })
      .finally(() => {
        tile.loading = false;
        this.pending--;
        this.lastUpdate = -Infinity;
        if (!this.disposed) this.changed();
      });
  }
  update(
    camera: THREE.PerspectiveCamera,
    height: number,
    now: number,
    force = false,
  ) {
    if (
      !this.enabled ||
      !this.manifest ||
      (!force && now - this.lastUpdate < 120)
    )
      return;
    this.lastUpdate = now;
    this.projection.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    this.frustum.setFromProjectionMatrix(this.projection);
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    this.updateOpacity();
    const wanted: Tile[] = [];
    for (const tile of this.tiles) {
      const distance = tile.box.distanceToPoint(this.eye);
      // Building massing becomes useful when a typical 15 m roof spans a pixel.
      const pixels =
        (15 * height) /
        (2 *
          Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) *
          Math.max(1, distance));
      tile.wanted =
        pixels > (tile.wanted ? 0.25 : 0.35) &&
        distance < 120000 &&
        this.frustum.intersectsBox(tile.box);
      if (tile.wanted) {
        wanted.push(tile);
      }
      if (tile.mesh) tile.mesh.visible = tile.wanted;
    }
    wanted.sort(
      (a, b) =>
        a.box.distanceToPoint(this.eye) - b.box.distanceToPoint(this.eye),
    );
    let visibleBytes = 0,
      visibleTiles = 0;
    for (const tile of wanted) {
      tile.wanted =
        visibleTiles < 192 &&
        visibleBytes + tile.entry.bytes <= STRUCTURE_VISIBLE_BYTES;
      if (tile.mesh) tile.mesh.visible = tile.wanted;
      if (!tile.wanted) continue;
      visibleBytes += tile.entry.bytes;
      visibleTiles++;
      tile.used = now;
      this.request(tile);
    }
    // Regional overview tiles hold built-up areas, airfields, the road network
    // and large structures. Fine tiles draw the same flat layers on top.
    for (const tile of this.overviews) {
      tile.wanted = this.frustum.intersectsBox(tile.box);
      if (tile.wanted) this.request(tile);
      if (!tile.mesh) continue;
      tile.mesh.visible = tile.wanted;
      // Far views draw coarser terrain that can bury the draped overview;
      // lift it with altitude once fine tiles (within ~20 km) are out of range.
      tile.mesh.position.y = Math.max(-0.75, (this.eye.y - 25000) * 0.004);
    }
    const cached = this.tiles.filter((t) => t.mesh);
    let cachedBytes = cached.reduce((sum, tile) => sum + tile.entry.bytes, 0);
    let cachedTiles = cached.length;
    for (const tile of cached
      .filter((t) => !t.wanted)
      .sort((a, b) => a.used - b.used)) {
      if (cachedTiles <= 256 && cachedBytes <= STRUCTURE_CACHE_BYTES) break;
      tile.mesh!.geometry.dispose();
      tile.mesh!.removeFromParent();
      tile.mesh = undefined;
      cachedBytes -= tile.entry.bytes;
      cachedTiles--;
    }
  }
  dispose() {
    this.disposed = true;
    this.abort.abort();
    clearTimeout(this.timer);
    for (const tile of [...this.tiles, ...this.overviews]) {
      tile.mesh?.geometry.dispose();
      tile.mesh?.removeFromParent();
    }
    for (const material of this.material) material.dispose();
  }
}
