import type { ReferencePlace } from "./types";

const settlements = new Set(["city", "town", "village", "hamlet", "suburb"]);
const airports = new Set(["airbase", "airport", "heliport"]);
const kinds = new Set([
  ...settlements,
  ...airports,
  "port",
  "naval-base",
  "military-site",
]);
export function decodeRegionalPlaces(data: unknown): ReferencePlace[] {
  const catalogue = data as { version?: number; records?: unknown[] };
  if (
    catalogue?.version !== 1 ||
    !Array.isArray(catalogue.records) ||
    catalogue.records.length > 100000
  )
    throw new Error("Invalid regional location catalogue");
  return catalogue.records.flatMap((value) => {
    if (!Array.isArray(value) || value.length !== 8) return [];
    const [
      id,
      kind,
      name,
      latitude,
      longitude,
      altitude,
      population,
      localName,
    ] = value;
    if (
      typeof id !== "string" ||
      !/^(osm:(node|way|relation)\/\d+|airport:[\w-]+)$/.test(id) ||
      !kinds.has(kind) ||
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 200 ||
      ![latitude, longitude, altitude, population].every(Number.isFinite) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180 ||
      altitude < 0 ||
      altitude > 10000 ||
      typeof localName !== "string"
    )
      return [];
    const east =
        (longitude - 120.35) * 111320 * Math.cos((23.8 * Math.PI) / 180),
      north = (latitude - 23.8) * 111320;
    if (Math.hypot(east, north) > 500001) return [];
    const osm = id.startsWith("osm:");
    return [
      {
        id,
        kind,
        name,
        localName,
        population,
        position: [east, north, altitude],
        geographic: { latitude, longitude },
        sourceUrl: osm
          ? `https://www.openstreetmap.org/${id.slice(4)}`
          : `https://ourairports.com/airports/${id.slice(8)}/`,
        sourceName: osm
          ? "OpenStreetMap · public mapped reference"
          : "OurAirports · public-domain aerodrome reference",
        description: settlements.has(kind)
          ? "Mapped settlement reference. Buildings and streets show where the source map contains geometry; mapping is not complete everywhere."
          : "Public mapped facility reference. A marker does not establish current use, deployments, readiness or a surveyed perimeter.",
      } as ReferencePlace,
    ];
  });
}

function family(p: ReferencePlace) {
  return p.kind === "airbase" || p.kind === "airport"
    ? "aerodrome"
    : settlements.has(p.kind ?? "")
      ? "settlement"
      : p.kind;
}
const canonical = (name: string) =>
  name
    .toLowerCase()
    .split("·")[0]
    .replace(/\b(port|of|city)\b/g, "")
    .replace(/[\s\p{P}]/gu, "");
export function mergeRegionalPlaces(
  primary: ReferencePlace[],
  catalogue: ReferencePlace[],
) {
  const result = [...primary];
  const original = new Set(primary);
  const names = new Map<string, ReferencePlace[]>(),
    cells = new Map<string, ReferencePlace[]>();
  const add = (p: ReferencePlace) => {
    for (const name of new Set([p.name, p.localName].filter(Boolean))) {
      const key = `${family(p)}/${canonical(name!)}`;
      names.set(key, [...(names.get(key) ?? []), p]);
    }
    if (family(p) === "aerodrome" || p.kind === "heliport") {
      const key = `${family(p)}/${Math.floor(p.position[0] / 2000)}/${Math.floor(p.position[1] / 2000)}`;
      cells.set(key, [...(cells.get(key) ?? []), p]);
    }
  };
  primary.forEach(add);
  for (const p of catalogue) {
    const near = (q: ReferencePlace, distance: number) =>
      Math.hypot(p.position[0] - q.position[0], p.position[1] - q.position[1]) <
      distance;
    let duplicate = [p.name, p.localName]
      .filter(Boolean)
      .flatMap((name) => names.get(`${family(p)}/${canonical(name!)}`) ?? [])
      .find((q) => near(q, p.kind === "port" ? 20000 : 1800));
    if (!duplicate && (family(p) === "aerodrome" || p.kind === "heliport")) {
      const x = Math.floor(p.position[0] / 2000),
        y = Math.floor(p.position[1] / 2000);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          duplicate ??= cells
            .get(`${family(p)}/${x + dx}/${y + dy}`)
            ?.find((q) => near(q, p.kind === "heliport" ? 100 : 1800));
    }
    if (duplicate) {
      // Keep the mapped footprint/position and retain the independent airport
      // name/classification, with both source links in the inspector.
      if (
        !original.has(duplicate) &&
        p.id?.startsWith("airport:") &&
        duplicate.id?.startsWith("osm:")
      ) {
        if (
          /[^\x00-\x7F]/.test(duplicate.name) &&
          !/[^\x00-\x7F]/.test(p.name)
        ) {
          duplicate.localName = [duplicate.name, duplicate.localName]
            .filter(Boolean)
            .join(" · ");
          duplicate.name = p.name;
        } else if (p.name !== duplicate.name)
          duplicate.localName = [duplicate.localName, p.name]
            .filter(Boolean)
            .join(" · ");
        if (p.kind === "airbase") duplicate.kind = "airbase";
        duplicate.relatedSourceUrl = p.sourceUrl;
        duplicate.relatedSourceName = p.sourceName;
        add(duplicate);
      }
      continue;
    }
    const entry = { ...p };
    result.push(entry);
    add(entry);
  }
  return result;
}

export const localityKind = (kind: string | undefined) =>
  settlements.has(kind ?? "");
/** Which facility filter in the display layers controls this kind. */
export const siteCategory = (kind: string | undefined) =>
  kind === "military-site"
    ? "militarySites"
    : kind === "port" || kind === "naval-base"
      ? "ports"
      : "aerodromes";
// Ports, aerodromes and military sites: kept on screen when place names are hidden.
export const siteKind = (kind: string | undefined) =>
  kinds.has(kind ?? "") && !settlements.has(kind ?? "");

// Territorial control by coordinate boxes. ponytail: hand-drawn boxes around
// ROC-held islands (Kinmen and Matsu sit within a few km of the mainland);
// swap for coastline polygons if sites ever land on the wrong side.
const box = (
  lat: number,
  lon: number,
  [s, n, w, e]: [number, number, number, number],
) => lat >= s && lat <= n && lon >= w && lon <= e;
const roc: [number, number, number, number][] = [
  [21.8, 25.4, 119.95, 122.2], // Taiwan, Green Island, Orchid Island
  [25.4, 25.8, 121.5, 122.2], // Pengjia and northern islets
  [23.1, 23.85, 119.25, 119.75], // Penghu
  [24.37, 24.505, 118.21, 118.48], // Kinmen and Lieyu
  [25.92, 26.3, 119.91, 120.06], // Matsu: Juguang, Nangan, Beigan, Gaodeng
  [26.32, 26.42, 120.2, 120.55], // Matsu: Liang, Dongyin
];
export type Affiliation = "friend" | "hostile" | "neutral";
export const AFFILIATION_NAMES: Record<Affiliation, string> = {
  friend: "Taiwan (ROC) · friendly",
  hostile: "PRC · hostile",
  neutral: "Third country · neutral",
};
export function affiliation(place: ReferencePlace): Affiliation {
  const lat = place.geographic?.latitude ?? 23.8 + place.position[1] / 111320,
    lon =
      place.geographic?.longitude ??
      120.35 + place.position[0] / (111320 * Math.cos((23.8 * Math.PI) / 180));
  if (roc.some((b) => box(lat, lon, b))) return "friend";
  // Yaeyama (Japan) and Batanes (Philippines) fall inside the theater radius.
  if (lon >= 122.5 || (lat < 21.5 && lon > 121)) return "neutral";
  return "hostile";
}
