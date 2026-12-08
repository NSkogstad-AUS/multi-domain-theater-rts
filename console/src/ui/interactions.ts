import type { Asset, Domain, ViewOptions } from "../simulation/types";

export const DEFAULT_VIEW: ViewOptions = {
  labels: true,
  placeLabels: true,
  grid: true,
  contours: true,
  routes: false,
  bathymetry: false,
  coverage: false,
  structures: true,
  aerodromes: true,
  ports: true,
  militarySites: true,
  threats: false,
  friendlyRadarRings: true,
  radarSweep: true,
  gridInspect: false,
  weather: null,
  domains: { air: true, surface: true, subsurface: true, ground: true },
  viewSide: "all",
};
const VIEW_KEY = "theater.display.v1";

export function readViewOptions(
  storage?: Pick<Storage, "getItem">,
): ViewOptions {
  const result = { ...DEFAULT_VIEW, domains: { ...DEFAULT_VIEW.domains } };
  try {
    // Until chosen, the sweep follows the system reduced-motion preference.
    result.radarSweep = !globalThis.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const saved = JSON.parse(
      (storage ?? localStorage).getItem(VIEW_KEY) ?? "null",
    );
    for (const key of [
      "labels",
      "placeLabels",
      "grid",
      "contours",
      "routes",
      "bathymetry",
      "coverage",
      "structures",
      "aerodromes",
      "ports",
      "militarySites",
      "threats",
      "friendlyRadarRings",
      "radarSweep",
      "gridInspect",
    ] as const)
      if (typeof saved?.[key] === "boolean") result[key] = saved[key];
    // Same ids as WEATHER_LAYER_IDS; this module stays import-free for its tests.
    if (["wind", "current", "waves", "cloud", "sst"].includes(saved?.weather))
      result.weather = saved.weather;
    if (["all", "blue", "red"].includes(saved?.viewSide))
      result.viewSide = saved.viewSide;
    // Older preferences used one switch for both asset and place labels.
    if (
      typeof saved?.placeLabels !== "boolean" &&
      typeof saved?.labels === "boolean"
    )
      result.placeLabels = saved.labels;
    for (const domain of Object.keys(result.domains) as Domain[])
      if (typeof saved?.domains?.[domain] === "boolean")
        result.domains[domain] = saved.domains[domain];
  } catch {
    // Private browsing or stale settings must not prevent the theater opening.
  }
  return result;
}

export function saveViewOptions(options: ViewOptions) {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(options));
  } catch {
    // Display controls still work when browser storage is unavailable.
  }
}

export function revealAsset(options: ViewOptions, domain: Domain): ViewOptions {
  return {
    ...options,
    domains: { ...options.domains, [domain]: true },
    bathymetry: options.bathymetry || domain === "subsurface",
  };
}

export function adjacentAsset<T extends Pick<Asset, "id">>(
  assets: T[],
  selected: string | null,
  direction: number,
): T | undefined {
  if (!assets.length) return;
  const index = assets.findIndex((a) => a.id === selected);
  if (index < 0) return direction > 0 ? assets[0] : assets[assets.length - 1];
  return assets[(index + direction + assets.length) % assets.length];
}

export function isTextEntry(target: EventTarget | null) {
  return !!(
    target &&
    "closest" in target &&
    (target as Element).closest(
      'input,textarea,select,[role="textbox"],[contenteditable]:not([contenteditable="false"])',
    )
  );
}

export type Shortcut =
  | "playback"
  | "focus"
  | "follow"
  | "overview"
  | "topDown"
  | "labels"
  | "placeLabels"
  | "routes"
  | "bathymetry"
  | "search"
  | "previous"
  | "next"
  | "step"
  | "zoomIn"
  | "zoomOut"
  | "help"
  | "escape"
  | "rate1"
  | "rate4"
  | "rate16";

export function shortcutFor(event: KeyboardEvent): Shortcut | undefined {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.isComposing ||
    event.repeat
  )
    return;
  if (event.key === "Escape") return "escape";
  if (isTextEntry(event.target)) return;
  // Keep Space/Enter activation native on focused buttons and links.
  if (event.code === "Space") {
    if (
      event.target &&
      "closest" in event.target &&
      (event.target as Element).closest('button,a,[role="button"]')
    )
      return;
    return "playback";
  }
  if (event.key.toLowerCase() === "f")
    return event.shiftKey ? "follow" : "focus";
  if (event.key.toLowerCase() === "l")
    return event.shiftKey ? "placeLabels" : "labels";
  return (
    {
      h: "overview",
      t: "topDown",
      l: "labels",
      r: "routes",
      b: "bathymetry",
      "/": "search",
      "[": "previous",
      "]": "next",
      ".": "step",
      "+": "zoomIn",
      "=": "zoomIn",
      "-": "zoomOut",
      "?": "help",
      "1": "rate1",
      "2": "rate4",
      "3": "rate16",
    } as Record<string, Shortcut>
  )[event.key.toLowerCase()];
}

export function parseRoute(text: string): [number, number, number][] {
  if (!text.trim()) return [];
  return text
    .trim()
    .split(/\r?\n/)
    .map((line, index) => {
      const parts = line.split(",").map((part) => part.trim());
      const values = parts.map(Number);
      if (
        parts.length !== 3 ||
        parts.some((part) => !part) ||
        values.some((value) => !Number.isFinite(value))
      )
        throw new Error(
          `Waypoint ${index + 1}: enter three numbers separated by commas (east, north, altitude).`,
        );
      return values as [number, number, number];
    });
}
