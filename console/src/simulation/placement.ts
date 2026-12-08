import type { AssetDefinition } from "./types";

/** Starting altitude (+) or depth (−) in metres for a new unit of this type. */
export const startAltitude = (d: AssetDefinition) =>
  d.domain === "subsurface"
    ? -100
    : d.domain !== "air"
      ? 0
      : d.dynamics?.airframe === "rotary"
        ? 300
        : d.maxSpeed > 300
          ? 6000
          : 3000;
/** Why `d` cannot start at this ground height, or null when it can. */
export function placementProblem(d: AssetDefinition, ground: number) {
  if (d.domain === "ground" && ground < 0) return "Ground units start on land.";
  if (d.domain === "surface" && ground > -d.clearance)
    return `Needs water at least ${d.clearance} m deep.`;
  if (d.domain === "subsurface" && ground > -d.clearance - 5)
    return `Needs water at least ${d.clearance + 5} m deep.`;
  return null;
}
