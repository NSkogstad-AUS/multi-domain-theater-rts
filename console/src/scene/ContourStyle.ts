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

/** Join isoline segments end to end into polylines of [x, y, x, y, ...]. */
export function chainSegments(segments: number[]) {
  const key = (x: number, y: number) => `${x.toFixed(4)},${y.toFixed(4)}`,
    ends = new Map<string, number[]>(),
    used = new Uint8Array(segments.length / 4),
    lines: number[][] = [];
  for (let s = 0; s < used.length; s++)
    for (const at of [0, 2]) {
      const k = key(segments[s * 4 + at], segments[s * 4 + at + 1]);
      ends.set(k, [...(ends.get(k) ?? []), s]);
    }
  // Walk from the end of `line` through unused segments sharing that point.
  const extend = (line: number[]) => {
    for (;;) {
      const k = key(line[line.length - 2], line[line.length - 1]),
        next = ends.get(k)?.find((s) => !used[s]);
      if (next === undefined) return;
      used[next] = 1;
      const [x0, y0, x1, y1] = segments.slice(next * 4, next * 4 + 4);
      line.push(...(key(x0, y0) === k ? [x1, y1] : [x0, y0]));
    }
  };
  for (let s = 0; s < used.length; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const line = segments.slice(s * 4, s * 4 + 4);
    extend(line);
    const back = [];
    for (let i = line.length - 2; i >= 0; i -= 2)
      back.push(line[i], line[i + 1]);
    extend(back); // open lines: grow the other end too
    lines.push(back);
  }
  return lines;
}
