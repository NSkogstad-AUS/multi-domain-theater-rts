import type { RadarModelReport, ReferencePlace } from "./types";
import { affiliation } from "./RegionalPlaces";

type Source = { name: string; url: string };
type Model = {
  name: string;
  aliases: string[];
  role: string;
  mobility: RadarModelReport["mobility"];
  sources: string[];
  note?: string;
};
type ModelReport = {
  model: string;
  status: RadarModelReport["status"];
  date: string;
  sources: string[];
  note?: string;
};
type RadarSite = {
  id: string;
  name: string;
  localName: string;
  antennaType: "phased-array" | "unspecified";
  role: string;
  sources: string[];
  note?: string;
  modelReports?: ModelReport[];
  placementNote?: string;
};
type RadarCatalogue = {
  version: 1;
  sources: Record<string, Source>;
  sites: RadarSite[];
  models?: Record<string, Model>;
};

const safeText = (v: unknown, limit = 300): v is string =>
  typeof v === "string" && !!v.trim() && v.length <= limit;
const safeSource = (source: Source) =>
  source &&
  safeText(source.name) &&
  safeText(source.url, 2000) &&
  /^https:\/\/[^\s]+$/.test(source.url);

/** Enrich existing, sourced facility records. The station point and footprint
 * stay tied to their original OSM ID; no missing station or dish is guessed. */
export function applyRadarReferences(places: ReferencePlace[], value: unknown) {
  const catalogue = value as RadarCatalogue;
  if (
    catalogue?.version !== 1 ||
    !catalogue.sources ||
    !Array.isArray(catalogue.sites) ||
    catalogue.sites.length > 1000
  )
    throw new Error("Invalid radar reference catalogue");
  const models = catalogue.models === undefined ? {} : catalogue.models;
  const sourcesValid = (ids: string[]) =>
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.length <= 10 &&
    ids.every(
      (id) =>
        typeof id === "string" &&
        Object.hasOwn(catalogue.sources, id) &&
        safeSource(catalogue.sources[id]),
    );
  if (
    !models ||
    typeof models !== "object" ||
    Array.isArray(models) ||
    Object.keys(models).length > 100
  )
    throw new Error("Invalid radar model catalogue");
  for (const [id, model] of Object.entries(models)) {
    if (
      !/^[a-z][a-z0-9-]{0,63}$/.test(id) ||
      !model ||
      !safeText(model.name, 200) ||
      !safeText(model.role) ||
      !["fixed", "transportable", "unspecified"].includes(model.mobility) ||
      !Array.isArray(model.aliases) ||
      model.aliases.length > 20 ||
      !model.aliases.every((s) => safeText(s, 100)) ||
      !sourcesValid(model.sources) ||
      (model.note !== undefined && !safeText(model.note, 1000))
    )
      throw new Error("Invalid radar model reference");
  }
  const mapped = new Map(places.map((place) => [place.id, place]));
  const sites = new Map<string, RadarSite>();
  for (const site of catalogue.sites) {
    if (
      !site ||
      !/^osm:(node|way|relation)\/\d+$/.test(site.id) ||
      !safeText(site.name, 200) ||
      !safeText(site.localName, 200) ||
      !safeText(site.role) ||
      !["phased-array", "unspecified"].includes(site.antennaType) ||
      !Array.isArray(site.sources) ||
      site.sources.length > 10 ||
      !site.sources.every(
        (id) => typeof id === "string" && safeSource(catalogue.sources[id]),
      ) ||
      (site.note !== undefined && !safeText(site.note, 1000)) ||
      (site.placementNote !== undefined &&
        !safeText(site.placementNote, 1000)) ||
      sites.has(site.id)
    )
      throw new Error("Invalid radar station reference");
    const reports = site.modelReports ?? [];
    if (
      !Array.isArray(reports) ||
      reports.length > 10 ||
      new Set(reports.map((r) => r?.model)).size !== reports.length
    )
      throw new Error("Invalid radar model reports");
    for (const report of reports) {
      if (
        !report ||
        !Object.hasOwn(models, report.model) ||
        !["documented", "reported", "historical", "conflicting"].includes(
          report.status,
        ) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(report.date) ||
        !Number.isFinite(Date.parse(report.date)) ||
        new Date(report.date).toISOString().slice(0, 10) !== report.date ||
        !sourcesValid(report.sources) ||
        (report.note !== undefined && !safeText(report.note, 1000))
      )
        throw new Error("Invalid radar model evidence");
    }
    const place = mapped.get(site.id);
    if (
      !place ||
      place.kind !== "military-site" ||
      affiliation(place) !== "friend"
    )
      throw new Error(
        `Radar station ${site.id} has no matching Taiwan facility`,
      );
    sites.set(site.id, site);
  }
  return places.map((place) => {
    const site = place.id && sites.get(place.id);
    if (
      !site ||
      place.kind !== "military-site" ||
      affiliation(place) !== "friend"
    )
      return place;
    return {
      ...place,
      name: site.name,
      localName: site.localName,
      radar: {
        antennaType: site.antennaType,
        role: site.role,
        sources: site.sources.map((id) => ({ ...catalogue.sources[id] })),
        models: (site.modelReports ?? []).map((report) => {
          const model = models[report.model];
          return {
            id: report.model,
            name: model.name,
            aliases: [...model.aliases],
            role: model.role,
            mobility: model.mobility,
            modelNote: model.note,
            status: report.status,
            date: report.date,
            sources: report.sources.map((id) => ({ ...catalogue.sources[id] })),
            note: report.note,
          };
        }),
        placementNote: site.placementNote,
        note: site.note,
      },
    };
  });
}

export const RADAR_STATUS_LABELS = {
  documented: "Documented",
  reported: "Reported",
  historical: "Historical report",
  conflicting: "Sources disagree",
} as const;

/** Search references by station, local name or a published equipment designation. */
export function matchesReference(place: ReferencePlace, query: string) {
  const normalize = (s: string) =>
    s
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\p{P}]/gu, "");
  const models = place.radar?.models ?? [];
  return normalize(
    [
      place.name,
      place.localName,
      place.kind,
      place.radar && "Taiwan radar station",
      place.radar?.role,
      ...models.flatMap((m) => [m.name, ...m.aliases]),
    ]
      .filter(Boolean)
      .join(" "),
  ).includes(normalize(query));
}

export function radarModelSummary(place: ReferencePlace) {
  if (!place.radar)
    return place.kind?.replaceAll("-", " ") ?? "Geographic reference";
  if (!place.radar.models.length) return "Radar model unverified";
  const names = place.radar.models.map((model) => model.name).join(" · ");
  const status = place.radar.models.some(
    (model) => model.status === "conflicting",
  )
    ? "Conflicting reports"
    : place.radar.models.every((model) => model.status === "historical")
      ? "Historical report"
      : place.radar.models.every((model) => model.status === "documented")
        ? "Documented"
        : "Reported";
  return `${status}: ${names}`;
}

/** Counts are station references in the catalogue, never numbers of radar sets. */
export function radarModelGroups(places: ReferencePlace[]) {
  const groups = new Map<
    string,
    { model: RadarModelReport; stations: ReferencePlace[] }
  >();
  for (const place of places)
    for (const model of place.radar?.models ?? []) {
      const group = groups.get(model.id) ?? { model, stations: [] };
      group.stations.push(place);
      groups.set(model.id, group);
    }
  return [...groups.values()].sort((a, b) =>
    a.model.name.localeCompare(b.model.name),
  );
}
