import * as THREE from "three";
import type { ReferencePlace } from "../simulation/types";
import { siteKind } from "../simulation/RegionalPlaces";

const ranges: Record<string, number> = {
  city: Infinity,
  town: 260000,
  village: 60000,
  hamlet: 18000,
  suburb: 100000,
  airport: 500000,
  airbase: 600000,
  heliport: 40000,
  port: 260000,
  "naval-base": 250000,
  "military-site": 65000,
};
const priorities: Record<string, number> = {
  city: 1,
  airbase: 2,
  airport: 3,
  "naval-base": 3,
  port: 4,
  town: 5,
  "military-site": 6,
  suburb: 7,
  village: 8,
  heliport: 8,
  hamlet: 9,
};
type Screen = { x: number; y: number; visible: boolean };
type Rect = { x: number; y: number; width: number; height: number };
export function referenceLabelLayout(
  places: ReferencePlace[],
  camera: THREE.Vector3,
  project: (p: THREE.Vector3) => Screen,
  viewport: { width: number; height: number },
  active: Set<number>,
  occupied: Rect[] = [],
  budget = 80,
  include: (p: ReferencePlace) => boolean = () => true,
) {
  const candidates: (Rect & { index: number; priority: number })[] = [];
  const point = new THREE.Vector3();
  for (let index = 0; index < places.length; index++) {
    const p = places[index];
    if (!p.id) continue;
    point.set(p.position[0], p.position[2], -p.position[1]);
    const distance = point.distanceTo(camera);
    const facility = siteKind(p.kind);
    if (!active.has(index) && !include(p)) continue;
    if (
      !active.has(index) &&
      !p.radar &&
      distance > (ranges[p.kind ?? ""] ?? 60000)
    )
      continue;
    const screen = project(point);
    if (
      !screen.visible ||
      screen.x < 0 ||
      screen.x > viewport.width ||
      screen.y < 0 ||
      screen.y > viewport.height
    )
      continue;
    candidates.push({
      index,
      x: screen.x,
      y: screen.y,
      width:
        facility && distance > 160000 && !active.has(index)
          ? 31
          : Math.min(
              210,
              24 +
                Array.from(p.name).reduce(
                  (n, c) => n + (c.charCodeAt(0) > 255 ? 12 : 7.5),
                  0,
                ),
            ),
      height: 26,
      priority: active.has(index)
        ? -100
        : p.radar
          ? 0
          : (priorities[p.kind ?? ""] ?? 9) -
            Math.min(0.8, Math.log10(Math.max(1, p.population ?? 0)) / 10),
    });
  }
  candidates.sort((a, b) => a.priority - b.priority || a.index - b.index);
  const result: typeof candidates = [];
  for (const candidate of candidates) {
    if (result.length >= budget && !active.has(candidate.index)) continue;
    const overlap = (a: Rect, b: Rect) =>
      a.x < b.x + b.width + 5 &&
      a.x + a.width + 5 > b.x &&
      a.y < b.y + b.height + 4 &&
      a.y + a.height + 4 > b.y;
    if (
      !active.has(candidate.index) &&
      // Fixed station symbols, like scenario airfields, stay at their mapped
      // points even near another facility. Zoom separates close neighbours.
      !places[candidate.index].radar &&
      [...occupied, ...result].some((r) => overlap(candidate, r))
    )
      continue;
    result.push(candidate);
  }
  return result;
}

// A bounded DOM pool: map records never become thousands of hidden buttons.
export class ReferenceLabels {
  private places: ReferencePlace[] = [];
  private elements = new Map<number, HTMLButtonElement>();
  private lastLayout = -Infinity;
  constructor(private create: (index: number) => HTMLButtonElement) {}
  setPlaces(places: ReferencePlace[]) {
    if (places === this.places) return;
    this.clear();
    this.places = places;
    this.lastLayout = -Infinity;
  }
  setActive(hovered: number | null, selected: number | null) {
    for (const [index, element] of this.elements)
      element.classList.toggle(
        "site-active",
        index === hovered || index === selected,
      );
    this.lastLayout = -Infinity;
  }
  update(
    camera: THREE.PerspectiveCamera,
    project: (p: THREE.Vector3) => Screen,
    width: number,
    height: number,
    now: number,
    include: (p: ReferencePlace) => boolean,
    hovered: number | null,
    selected: number | null,
    occupied: Rect[],
  ) {
    const active = new Set(
      [hovered, selected].filter((i): i is number => i !== null),
    );
    if (now - this.lastLayout > 120) {
      this.lastLayout = now;
      const layout = referenceLabelLayout(
        this.places,
        camera.position,
        project,
        { width, height },
        active,
        occupied,
        80,
        include,
      );
      const wanted = new Set(layout.map((p) => p.index));
      for (const [index, element] of this.elements)
        if (!wanted.has(index)) {
          element.remove();
          this.elements.delete(index);
        }
      for (const p of layout)
        if (!this.elements.has(p.index))
          this.elements.set(p.index, this.create(p.index));
    }
    const point = new THREE.Vector3();
    for (const [index, element] of this.elements) {
      const p = this.places[index];
      point.set(p.position[0], p.position[2], -p.position[1]);
      const screen = project(point);
      element.style.display = screen.visible ? "" : "none";
      element.style.transform = `translate(${screen.x}px,${screen.y}px)`;
      element.classList.toggle(
        "symbol-only",
        point.distanceTo(camera.position) > 160000,
      );
      element.classList.toggle("site-active", active.has(index));
    }
  }
  clear() {
    for (const element of this.elements.values()) element.remove();
    this.elements.clear();
  }
  dispose() {
    this.clear();
    this.places = [];
  }
}
