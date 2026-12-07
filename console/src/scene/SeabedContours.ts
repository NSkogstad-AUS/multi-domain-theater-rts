import * as THREE from "three";
import { CONTOUR_STYLES } from "./ContourStyle";
import type { TerrainMetadata } from "../simulation/types";

type Path = { level: number; span: number; points: [number, number][] };
export function depthContourLimit(level: number, span: number) {
  const depth = Math.abs(level);
  const depthLimit =
    depth <= 50
      ? 100
      : depth <= 100
        ? 180
        : depth <= 200
          ? 400
          : depth <= 500
            ? 1000
            : Infinity;
  return Math.min(
    depthLimit,
    2 ** Math.floor(Math.log2(Math.max(1, span))) / 16,
  );
}

// Continuous, source-derived chart paths. The surface view charts depths on
// the ocean; the cutaway places the same paths at their physical elevations.
export class SeabedContours {
  readonly group = new THREE.Group();
  ready = false;
  private enabled = true;
  private cutaway = false;
  private abort = new AbortController();
  constructor(
    metadata: TerrainMetadata,
    private onReady: () => void,
    private clip: <T extends THREE.Material>(material: T) => T,
  ) {
    void this.load(metadata);
  }
  private async load(metadata: TerrainMetadata) {
    try {
      const response = await fetch(
        `/terrains/${metadata.id}/bathymetry-contours.json`,
        { signal: this.abort.signal },
      );
      if (
        !response.ok ||
        response.headers.get("content-type")?.includes("text/html")
      )
        return;
      const data = await response.json();
      if (
        this.abort.signal.aborted ||
        data.version !== 1 ||
        data.sourceRevision !== metadata.detailRevision ||
        !Array.isArray(data.paths)
      )
        return;
      this.build(data.paths);
      this.ready = this.group.children.length > 0;
      if (this.ready) this.onReady();
    } catch (error) {
      if (!this.abort.signal.aborted)
        console.warn(
          "Retaining terrain depth contours; chart paths unavailable.",
          error,
        );
    }
  }
  build(paths: Path[]) {
    const batches = new Map<
      string,
      { level: number; limit: number; points: number[] }
    >();
    for (const path of paths) {
      if (
        !Number.isFinite(path.level) ||
        !(path.level < 0) ||
        !Number.isFinite(path.span) ||
        path.span <= 0 ||
        !Array.isArray(path.points) ||
        path.points.length < 2 ||
        !path.points.every(
          (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite),
        )
      )
        continue;
      const limit = depthContourLimit(path.level, path.span);
      const key = `${path.level}/${limit}`;
      let batch = batches.get(key);
      if (!batch) {
        batch = { level: path.level, limit, points: [] };
        batches.set(key, batch);
      }
      for (let i = 1; i < path.points.length; i++) {
        const a = path.points[i - 1],
          b = path.points[i];
        batch.points.push(a[0], path.level, -a[1], b[0], path.level, -b[1]);
      }
    }
    for (const { level, limit, points } of batches.values()) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.Float32BufferAttribute(points, 3),
      );
      const major = Math.abs(level) >= 1000;
      const material = this.clip(
        new THREE.LineBasicMaterial({
          ...CONTOUR_STYLES[major ? 4 : 2],
          transparent: true,
          depthWrite: false,
        }),
      );
      const line = new THREE.LineSegments(geometry, material);
      line.userData = { level, limit };
      line.renderOrder = 3;
      this.group.add(line);
    }
    this.setOptions(this.enabled, this.cutaway);
  }
  setOptions(enabled: boolean, cutaway: boolean) {
    this.enabled = enabled;
    this.cutaway = cutaway;
    this.group.visible = enabled;
    for (const line of this.group.children)
      line.position.y = cutaway ? 2 : 2 - line.userData.level;
  }
  update(
    camera: THREE.PerspectiveCamera,
    target: THREE.Vector3,
    height: number,
  ) {
    const metersPerPixel =
      (2 *
        camera.position.distanceTo(target) *
        Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) /
      Math.max(1, height);
    for (const line of this.group.children)
      line.visible = metersPerPixel <= line.userData.limit;
  }
  dispose() {
    this.abort.abort();
    for (const child of this.group.children) {
      const line = child as THREE.LineSegments<
        THREE.BufferGeometry,
        THREE.Material
      >;
      line.geometry.dispose();
      line.material.dispose();
    }
    this.group.clear();
    this.group.removeFromParent();
  }
}
