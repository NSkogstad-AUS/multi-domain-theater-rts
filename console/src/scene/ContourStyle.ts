// Shared by tiled and fallback terrain. Only display styling changes; contour
// elevations and terrain samples retain their physical metre values.
export const CONTOUR_STYLES = [
  { color: "#f2f2f2", opacity: 1 }, // coastline
  { color: "#414141", opacity: 0.22 }, // land
  { color: "#606060", opacity: 0.16 }, // seabed
  { color: "#363636", opacity: 0.34 }, // major land
  { color: "#707070", opacity: 0.26 }, // major seabed
] as const;

export const LIGHT_CONTOUR_STYLES = [
  { color: "#62625c", opacity: 0.9 }, // coastline separates pale land and sea
  { color: "#898983", opacity: 0.16 },
  { color: "#7c7c76", opacity: 0.18 },
  { color: "#777771", opacity: 0.24 },
  { color: "#6e6e68", opacity: 0.28 },
] as const;

export function contourBucket(level: number, minimum: number, maximum: number) {
  if (level === 0) return 0;
  const step = (level < 0 ? Math.abs(minimum) : maximum) >= 1500 ? 1000 : 200;
  const major = Math.abs(level / step - Math.round(level / step)) < 1e-6;
  return level > 0 ? (major ? 3 : 1) : major ? 4 : 2;
}

export const CONTOUR_RENDER_ORDER = 3; // Draw after transparent water, retaining terrain depth tests.

/**
 * Marching squares on a row-major grid `columns` wide: segments where `values`
 * cross `level`, as [x0, y0, x1, y1] in fractional grid coordinates. Cells for
 * which `skip(cornerIndices)` is true are left out (missing coverage).
 */
export function isoline(
  values: ArrayLike<number>,
  columns: number,
  level: number,
  skip?: (corners: number[]) => boolean,
) {
  const rows = values.length / columns,
    segments: number[] = [],
    corner = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
  for (let y = 0; y + 1 < rows; y++)
    for (let x = 0; x + 1 < columns; x++) {
      const ids = corner.map(([dx, dy]) => (y + dy) * columns + x + dx);
      if (skip?.(ids)) continue;
      const crosses: number[] = [];
      for (let edge = 0; edge < 4; edge++) {
        const va = values[ids[edge]],
          vb = values[ids[(edge + 1) % 4]];
        if (va < level === vb < level) continue;
        const t = (level - va) / (vb - va),
          [ax, ay] = corner[edge],
          [bx, by] = corner[(edge + 1) % 4];
        crosses.push(x + ax + (bx - ax) * t, y + ay + (by - ay) * t);
      }
      // A level exactly on a corner yields a zero-length segment there; skip it.
      for (let i = 0; i + 3 < crosses.length; i += 4)
        if (crosses[i] !== crosses[i + 2] || crosses[i + 1] !== crosses[i + 3])
          segments.push(...crosses.slice(i, i + 4));
    }
  return segments;
}
