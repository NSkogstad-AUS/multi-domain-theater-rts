import { useEffect, useState } from "react";
import type { ReferencePlace } from "./types";
import { decodeRegionalPlaces } from "./RegionalPlaces";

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
        if (!controller.signal.aborted) setPlaces(records);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [terrainId]);
  return { places, error };
}
