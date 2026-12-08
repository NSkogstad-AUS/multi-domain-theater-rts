import * as THREE from "three";
import type { ReferencePlace } from "../simulation/types";
import { affiliation } from "../simulation/RegionalPlaces";
import {
  GENERIC_RADAR_PREVIEW,
  RADAR_PREVIEWS,
  radarPreviewMatches,
  type RadarPreview,
} from "../simulation/RadarVisuals";

/** Maximum-range planning rings, independent of station selection. Conflicting
 * model reports use the largest reported limit; unknowns stay assumptions.
 * Fixed arrays are omitted while their scan-sector bearings are unresolved. */
export function friendlyRadarEnvelope(place: ReferencePlace) {
  if (
    !place.radar ||
    place.kind !== "military-site" ||
    affiliation(place) !== "friend"
  )
    return null;
  const reports = place.radar.models;
  const models = reports.length
    ? reports.flatMap((r) =>
        RADAR_PREVIEWS.filter((m) => m.id === r.id && m.rotating),
      )
    : [GENERIC_RADAR_PREVIEW];
  if (!models.length) return null;
  return {
    range: Math.max(...models.map((m) => m.range)),
    assumed: !reports.length,
    conflicting: reports.some((r) => r.status === "conflicting"),
  };
}

export function createFriendlyRadarRings(
  places: ReferencePlace[],
  ground: (east: number, north: number) => number,
  clip: <T extends THREE.Material>(material: T) => T,
  selected?: { place: ReferencePlace; model: RadarPreview },
) {
  const group = new THREE.Group();
  for (const place of places) {
    let envelope = friendlyRadarEnvelope(place);
    if (!envelope) continue;
    if (
      selected?.place === place &&
      radarPreviewMatches(place, selected.model)
    ) {
      envelope = { ...envelope, range: selected.model.range };
    }
    const [east, north] = place.position;
    const bearings = 180;
    const points: THREE.Vector3[] = [];
    for (let b = 0; b < bearings; b++) {
      for (const j of [b, (b + 1) % bearings]) {
        const angle = (j / bearings) * Math.PI * 2;
        const e = east + Math.cos(angle) * envelope.range;
        const n = north + Math.sin(angle) * envelope.range;
        points.push(new THREE.Vector3(e, Math.max(0, ground(e, n)) + 25, -n));
      }
    }
    const style = {
      color: "#6799d5",
      transparent: true,
      opacity: 0.52,
      depthTest: false,
      depthWrite: false,
    };
    const material =
      envelope.assumed || envelope.conflicting
        ? new THREE.LineDashedMaterial({
            ...style,
            dashSize: 3000,
            gapSize: 2500,
          })
        : new THREE.LineBasicMaterial(style);
    const line = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(points),
      clip(material),
    );
    line.computeLineDistances();
    line.renderOrder = 7;
    line.userData = { stationId: place.id, ...envelope };
    group.add(line);
  }
  return group;
}
