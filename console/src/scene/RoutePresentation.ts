/** Show road bends only when streets are readable; hysteresis avoids flicker. */
export function roadDetailAtScale(metresPerPixel: number, detailed = false) {
  return metresPerPixel <= (detailed ? 18 : 12);
}

/** Shaft and two arrowhead strokes in scene [east, up, -north] coordinates. */
export function destinationArrowPositions(
  from: [number, number, number],
  to: [number, number, number],
  metresPerPixel: number,
) {
  const dx = to[0] - from[0],
    dz = to[2] - from[2];
  const distance = Math.hypot(dx, dz);
  const head = Math.min(distance * 0.25, Math.max(3, metresPerPixel * 8));
  const x = dx / Math.max(distance, 1e-9),
    z = dz / Math.max(distance, 1e-9);
  return [
    ...from,
    ...to,
    to[0] - head * x - head * 0.45 * z,
    to[1],
    to[2] - head * z + head * 0.45 * x,
    ...to,
    to[0] - head * x + head * 0.45 * z,
    to[1],
    to[2] - head * z - head * 0.45 * x,
    ...to,
  ];
}
