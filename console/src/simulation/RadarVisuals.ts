import type { ReferencePlace } from "./types";
import photos from "../../public/radars/sources.json";

export type RadarPhoto = {
  src: string;
  caption: string;
  author: string;
  license: string;
  licenseUrl: string;
  source: string;
};
export type RadarPreview = {
  id: string;
  name: string;
  range: number;
  rotating: boolean;
  /** Explicit exercise assumption, never a station equipment assignment. */
  assumed?: boolean;
  photo?: RadarPhoto;
};

// Figure 8 reproduces 2019 secondary reports, not manufacturer specifications
// or measured performance. Keep this provenance separate from station evidence.
export const RADAR_RANGE_SOURCE = {
  name: "MND journal, Figure 8 · historical 2019 range reports",
  url: "https://www.mnd.gov.tw/en/File/53640#page=21",
};
const images = photos as Record<string, RadarPhoto>;
export const RADAR_PREVIEWS: RadarPreview[] = [
  { id: "fps-115", name: "AN/FPS-115", range: 5000000, rotating: false },
  { id: "fps-117", name: "AN/FPS-117", range: 350000, rotating: true },
  { id: "tps-117", name: "AN/TPS-117", range: 300000, rotating: true },
  { id: "tps-75v", name: "AN/TPS-75V", range: 440000, rotating: true },
  { id: "hr-3000", name: "HR-3000 (HADR)", range: 320000, rotating: true },
  { id: "ge-592-v1", name: "GE-592 (V1)", range: 350000, rotating: true },
].map((preview) => ({ ...preview, photo: images[preview.id] }));

export const GENERIC_RADAR_PREVIEW: RadarPreview = {
  id: "generic-unverified",
  name: "Unverified radar · generic preview",
  range: 300000,
  rotating: true,
  assumed: true,
};

/** Model reports restrict named equipment; an unknown station can use only
 * the explicitly labelled generic planning envelope. */
export function radarPreviewMatches(
  place: ReferencePlace | null | undefined,
  preview: RadarPreview | null,
) {
  if (!place?.radar || !preview) return false;
  return preview.assumed
    ? place.radar.models.length === 0 && preview.id === GENERIC_RADAR_PREVIEW.id
    : place.radar.models.some((m) => m.id === preview.id);
}

/** Unknown equipment stays unknown while its generic planning dome is usable. */
export function radarPreviewFor(
  place: ReferencePlace | null,
  id: string | null,
) {
  if (place?.radar && !place.radar.models.length && id === null)
    return GENERIC_RADAR_PREVIEW;
  if (!place?.radar || !place.radar.models.some((m) => m.id === id))
    return null;
  return RADAR_PREVIEWS.find((p) => p.id === id) ?? null;
}

/** A fixed array's sector bearings are unresolved: draw only the local floor,
 * with no rotating sweep or all-sky dome, and bound sampling to this theater. */
export function radarDrawingRange(
  preview: RadarPreview,
  theaterRadius: number,
) {
  return preview.rotating
    ? preview.range
    : Math.min(preview.range, theaterRadius * 2);
}
