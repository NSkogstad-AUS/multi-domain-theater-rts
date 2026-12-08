import * as THREE from "three";
import { CONTOUR_STYLES, LIGHT_CONTOUR_STYLES } from "./ContourStyle";
import type { TerrainMetadata } from "../simulation/types";

type Path = { level: number; span: number; points: [number, number][] };
export function depthContourLimit(level: number, span: number) {
  const depth = Math.abs(level);
  const depthLimit =
    depth <= 10
      ? 160
      : depth <= 30
        ? 450
        : depth === 50
          ? 1400
          : depth === 100
            ? 1800
            : depth <= 200
              ? 900
              : depth <= 500
                ? 1000
                : Infinity;
  return Math.min(
    depthLimit,
    2 ** Math.floor(Math.log2(Math.max(1, span))) / 16,
  );
}

export function majorDepthContour(level: number) {
  return (
    [50, 100, 200, 500].includes(Math.abs(level)) || Math.abs(level) >= 1000
  );
}

type DepthLabel = {
  point: THREE.Vector3;
  level: number;
  limit: number;
  element: HTMLSpanElement;
};

// Continuous, source-derived chart paths. The surface view charts depths on
// the ocean; the cutaway places the same paths at their physical elevations.
export class SeabedContours {
  readonly group = new THREE.Group();
  ready = false;
  private enabled = true;
  private cutaway = false;
  private light = false;
  private labels: HTMLDivElement | null = null;
  private depthLabels: DepthLabel[] = [];
  private abort = new AbortController();
  constructor(
    metadata: TerrainMetadata,
    private onReady: () => void,
    private clip: <T extends THREE.Material>(material: T) => T,
    overlay?: HTMLElement,
  ) {
    if (overlay) {
      this.labels = document.createElement("div");
      this.labels.className = "seabed-contour-labels";
      this.labels.setAttribute("aria-hidden", "true");
      overlay.appendChild(this.labels);
    }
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
      const major = majorDepthContour(level);
      const material = this.clip(
        new THREE.LineBasicMaterial({
          ...(this.light ? LIGHT_CONTOUR_STYLES : CONTOUR_STYLES)[
            major ? 4 : 2
          ],
          transparent: true,
          depthWrite: false,
          userData: { terrainContour: major ? 4 : 2 },
        }),
      );
      const line = new THREE.LineSegments(geometry, material);
      line.userData = { level, limit, contour: major ? 4 : 2 };
      line.renderOrder = 3;
      this.group.add(line);
    }
    if (this.labels) {
      const perLevel = new Map<number, Path[]>();
      for (const path of paths) {
        if (
          !Number.isFinite(path.level) ||
          path.level >= 0 ||
          !majorDepthContour(path.level) ||
          !Number.isFinite(path.span) ||
          path.span < 25000 ||
          !Array.isArray(path.points) ||
          path.points.length < 2 ||
          !path.points.every(
            (p) =>
              Array.isArray(p) && p.length === 2 && p.every(Number.isFinite),
          )
        )
          continue;
        const candidates = perLevel.get(path.level) ?? [];
        candidates.push(path);
        perLevel.set(path.level, candidates);
      }
      for (const [level, candidates] of perLevel) {
        for (const path of candidates
          .sort((a, b) => b.span - a.span)
          .slice(0, 6)) {
          const [east, north] = path.points[Math.floor(path.points.length / 2)];
          const element = document.createElement("span");
          element.className = "seabed-contour-label";
          element.textContent = `${Math.abs(level).toLocaleString()} m`;
          element.hidden = true;
          this.labels.appendChild(element);
          this.depthLabels.push({
            point: new THREE.Vector3(east, 0, -north),
            level,
            limit: depthContourLimit(level, path.span),
            element,
          });
        }
      }
    }
    this.setOptions(this.enabled, this.cutaway);
  }
  setTheme(light: boolean) {
    this.light = light;
    const styles = light ? LIGHT_CONTOUR_STYLES : CONTOUR_STYLES;
    for (const child of this.group.children) {
      const material = (child as THREE.LineSegments)
        .material as THREE.LineBasicMaterial;
      const style = styles[child.userData.contour];
      material.color.set(style.color);
      material.opacity = style.opacity;
    }
  }

  setOptions(enabled: boolean, cutaway: boolean) {
    this.enabled = enabled;
    this.cutaway = cutaway;
    this.group.visible = enabled;
    if (this.labels) this.labels.hidden = !enabled;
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
    const width = height * camera.aspect;
    const occupied: { x: number; y: number }[] = [];
    for (const label of this.depthLabels) label.element.hidden = true;
    if (!this.enabled) return;
    const candidates = [...this.depthLabels].sort(
      (a, b) =>
        a.point.distanceToSquared(target) - b.point.distanceToSquared(target),
    );
    for (const label of candidates) {
      if (occupied.length >= 9 || metersPerPixel > label.limit) continue;
      const point = label.point.clone();
      point.y = this.cutaway ? label.level + 2 : 2;
      point.project(camera);
      const x = ((point.x + 1) * width) / 2;
      const y = ((1 - point.y) * height) / 2;
      if (
        point.z < -1 ||
        point.z > 1 ||
        x < 50 ||
        y < 50 ||
        x > width - 60 ||
        y > height - 70 ||
        occupied.some((p) => Math.abs(p.x - x) < 100 && Math.abs(p.y - y) < 45)
      )
        continue;
      label.element.hidden = false;
      label.element.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
      occupied.push({ x, y });
    }
  }
  dispose() {
    this.abort.abort();
    this.labels?.remove();
    this.depthLabels = [];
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
