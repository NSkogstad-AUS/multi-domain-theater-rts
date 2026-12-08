import { useEffect, useState } from "react";
import type { ReferencePlace } from "./types";
import { decodeRegionalPlaces } from "./RegionalPlaces";
import { applyRadarReferences } from "./RadarReferences";
import type { ThreatCatalogue, ThreatSystem } from "../scene/MilSymbol";

export function useRegionalPlaces(terrainId: string | undefined) {
  const [places, setPlaces] = useState<ReferencePlace[]>([]),
    [error, setError] = useState("");
  useEffect(() => {
    setPlaces([]);
    setError("");
    if (terrainId !== "taiwan-strait") return;
    const controller = new AbortController();
    fetch(`/terrains/${terrainId}/places.json`, { signal: controller.signal })
      .then(async (response) => {
        if (
          !response.ok ||
          response.headers.get("content-type")?.includes("text/html")
        )
          throw new Error(
            "Regional locations could not be loaded. Scenario references remain available.",
          );
        const records = decodeRegionalPlaces(await response.json());
        try {
          const radar = await fetch(`/terrains/${terrainId}/radar-sites.json`, {
            signal: controller.signal,
          });
          if (!radar.ok) throw new Error("Radar references unavailable");
          const enriched = applyRadarReferences(records, await radar.json());
          if (!controller.signal.aborted) setPlaces(enriched);
        } catch {
          if (!controller.signal.aborted) {
            setPlaces(records);
            setError(
              "Taiwan radar references could not be loaded. Standard map locations remain available.",
            );
          }
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [terrainId]);
  return { places, error };
}

/** The terrain pack's threats.json: system types and per-site assignments.
 * Missing or malformed, hostile sites fall back to built-in generic figures. */
export function useThreatCatalogue(terrainId: string | undefined) {
  const [catalogue, setCatalogue] = useState<ThreatCatalogue | null>(null);
  useEffect(() => {
    setCatalogue(null);
    if (!terrainId) return;
    const controller = new AbortController();
    fetch(`/terrains/${terrainId}/threats.json`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => {
        const valid =
          c &&
          typeof c.systems === "object" &&
          typeof c.sites === "object" &&
          typeof c.defaults === "object" &&
          Object.values(c.systems as Record<string, ThreatSystem>).every(
            (s) =>
              (s.kind === "radar" || s.kind === "missile") &&
              Number.isFinite(s.range) &&
              s.range > 0 &&
              s.range <= 2_000_000 &&
              Array.isArray(s.sources),
          );
        if (valid && !controller.signal.aborted) setCatalogue(c);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [terrainId]);
  return catalogue;
}
