import * as THREE from "three";
import type { ReferencePlace } from "../simulation/types";
import { affiliation } from "../simulation/RegionalPlaces";
import { friendlyRadarEnvelope } from "./FriendlyRadarRings";
import { threat, type ThreatCatalogue } from "./MilSymbol";
import {
  RADAR_PREVIEWS,
  radarPreviewMatches,
  type RadarPreview,
} from "../simulation/RadarVisuals";

export type RadarRingInfo = {
  index: number;
  place: ReferencePlace;
  range: number;
  model: string;
  evidence: string;
  side: "friend" | "hostile";
};

export function radarRingInfo(
  place: ReferencePlace | undefined,
  index: number,
  ground: (e: number, n: number) => number,
  catalogue: ThreatCatalogue | null,
  selectedModel: RadarPreview | null,
): RadarRingInfo | null {
  if (!place || place.kind !== "military-site") return null;
  const side = affiliation(place);
  if (side === "friend") {
    const envelope = friendlyRadarEnvelope(place);
    if (!envelope) return null;
    const selected = radarPreviewMatches(place, selectedModel)
      ? selectedModel
      : null;
    const models = place.radar!.models.flatMap((r) =>
      RADAR_PREVIEWS.filter((m) => m.id === r.id && m.rotating),
    );
    const model =
      selected?.name ??
      (envelope.assumed
        ? "Unverified model"
        : models.map((m) => m.name).join(" / "));
    return {
      index,
      place,
      side,
      range: selected?.range ?? envelope.range,
      model,
      evidence: envelope.assumed
        ? "Assumed planning range"
        : envelope.conflicting
          ? "Conflicting reports · preview only"
          : "Dated model report · preview only",
    };
  }
  if (side !== "hostile") return null;
  const t = threat(
    place,
    Math.max(place.position[2], ground(place.position[0], place.position[1])),
    catalogue,
  );
  return t?.kind === "radar"
    ? {
        index,
        place,
        side,
        range: t.system.range,
        model: t.system.name,
        evidence: t.assigned
          ? "Exercise model assignment"
          : "Assumed exercise model",
      }
    : null;
}

type Screen = { x: number; y: number; visible: boolean };
/** Place the label on a visible full-range boundary point. At close zoom,
 * fall back to the station with an explicit off-screen-boundary message. */
export function radarRingLabelAnchor(
  points: THREE.Vector3[],
  centre: THREE.Vector3,
  project: (point: THREE.Vector3) => Screen,
  width: number,
  height: number,
  theaterRadius: number,
) {
  const visible = (p: Screen) =>
    p.visible &&
    p.x >= 12 &&
    p.x <= width - 12 &&
    p.y >= 12 &&
    p.y <= height - 32;
  let best: (Screen & { boundary: boolean; score: number }) | null = null;
  for (const point of points) {
    if (Math.hypot(point.x, point.z) > theaterRadius) continue;
    const p = project(point);
    if (!visible(p)) continue;
    const score = Math.abs(p.x - width * 0.65) + Math.abs(p.y - height * 0.25);
    if (!best || score < best.score) best = { ...p, boundary: true, score };
  }
  if (best) return best;
  const station = project(centre);
  return visible(station) ? { ...station, boundary: false, score: 0 } : null;
}

/** One highlighted ring and label keep overlapping maximum-range circles
 * readable without hiding or shortening any of them. */
export class RadarRingAnnotations {
  readonly group = new THREE.Group();
  private label: HTMLDivElement;
  private heading: HTMLElement;
  private detail: HTMLElement;
  private evidence: HTMLElement;
  private current: RadarRingInfo | null = null;
  private points: THREE.Vector3[] = [];
  private centre = new THREE.Vector3();
  private baseOpacity = new WeakMap<THREE.Material, number>();

  constructor(
    overlay: HTMLElement,
    private ground: (e: number, n: number) => number,
    private clip: <T extends THREE.Material>(material: T) => T,
  ) {
    this.label = document.createElement("div");
    this.label.className = "radar-ring-label";
    this.label.setAttribute("role", "status");
    this.heading = document.createElement("strong");
    this.detail = document.createElement("span");
    this.evidence = document.createElement("span");
    this.label.append(this.heading, this.detail, this.evidence);
    this.label.hidden = true;
    overlay.appendChild(this.label);
  }

  setFocus(info: RadarRingInfo | null, bases: THREE.Group[]) {
    for (const base of bases)
      for (const child of base.children) {
        const material = (child as THREE.LineSegments).material;
        for (const m of Array.isArray(material)
          ? material
          : material
            ? [material]
            : []) {
          if (!this.baseOpacity.has(m)) this.baseOpacity.set(m, m.opacity);
          m.opacity = this.baseOpacity.get(m)! * (info ? 0.18 : 1);
        }
      }
    const old = this.current;
    this.current = info;
    if (
      old?.index === info?.index &&
      old?.place === info?.place &&
      old?.range === info?.range &&
      old?.model === info?.model &&
      old?.evidence === info?.evidence
    )
      return;
    while (this.group.children.length) {
      const line = this.group.children[0] as THREE.Line;
      line.geometry.dispose();
      (line.material as THREE.Material).dispose();
      line.removeFromParent();
    }
    this.points = [];
    this.label.hidden = true;
    if (!info) return;
    const [east, north] = info.place.position;
    this.centre.set(east, Math.max(0, this.ground(east, north)) + 25, -north);
    for (let b = 0; b <= 180; b++) {
      const a = (b / 180) * Math.PI * 2;
      const e = east + Math.cos(a) * info.range;
      const n = north + Math.sin(a) * info.range;
      this.points.push(
        new THREE.Vector3(e, Math.max(0, this.ground(e, n)) + 25, -n),
      );
    }
    const color = info.side === "friend" ? "#b5d5ff" : "#ffb0a2";
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(this.points),
      this.clip(
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: 1,
          depthTest: false,
          depthWrite: false,
        }),
      ),
    );
    line.renderOrder = 9;
    this.group.add(line);
    this.label.style.setProperty(
      "--radar-label-color",
      `var(--team-${info.side === "friend" ? "blue" : "red"}, ${color})`,
    );
    this.heading.textContent = info.place.name;
    this.detail.textContent = `${info.model} · ${(info.range / 1000).toLocaleString()} km`;
    this.evidence.textContent = info.evidence;
  }

  update(
    project: (p: THREE.Vector3) => Screen,
    width: number,
    height: number,
    radius: number,
  ) {
    if (!this.current) return;
    const anchor = radarRingLabelAnchor(
      this.points,
      this.centre,
      project,
      width,
      height,
      radius,
    );
    this.label.hidden = !anchor;
    if (!anchor) return;
    this.evidence.textContent =
      this.current.evidence + (anchor.boundary ? "" : " · boundary off screen");
    const w = this.label.offsetWidth,
      h = this.label.offsetHeight;
    const x = Math.max(8, Math.min(width - w - 8, anchor.x + 8));
    const y = Math.max(8, Math.min(height - h - 8, anchor.y - h / 2));
    this.label.style.transform = `translate(${x}px,${y}px)`;
  }

  dispose() {
    this.setFocus(null, []);
    this.group.removeFromParent();
    this.label.remove();
  }
}
