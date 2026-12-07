// Shared by tiled and fallback terrain. Only display styling changes; contour
// elevations and terrain samples retain their physical metre values.
export const CONTOUR_STYLES = [
  { color: "#f2f2f2", opacity: 1 }, // coastline
  { color: "#414141", opacity: 0.22 }, // land
  { color: "#606060", opacity: 0.16 }, // seabed
  { color: "#363636", opacity: 0.34 }, // major land
  { color: "#707070", opacity: 0.26 }, // major seabed
] as const;

export function contourBucket(level: number, minimum: number, maximum: number) {
  if (level === 0) return 0;
  const step = (level < 0 ? Math.abs(minimum) : maximum) >= 1500 ? 1000 : 200;
  const major = Math.abs(level / step - Math.round(level / step)) < 1e-6;
  return level > 0 ? (major ? 3 : 1) : major ? 4 : 2;
}

export const CONTOUR_RENDER_ORDER = 3; // Draw after transparent water, retaining terrain depth tests.
