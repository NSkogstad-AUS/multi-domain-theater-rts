import { useEffect, useRef } from "react";
import type { TheaterRenderer } from "../scene/TheaterRenderer";

/** North arrow that turns with the camera heading. */
export function MapCompass({
  renderer,
}: {
  renderer: { current: TheaterRenderer | null };
}) {
  const dial = useRef<SVGGElement>(null);
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const heading = renderer.current?.heading() ?? 0;
      dial.current?.setAttribute("transform", `rotate(${-heading} 20 20)`);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [renderer]);
  return (
    <div className="map-compass" aria-hidden="true">
      <svg viewBox="0 0 40 40" width="40" height="40">
        <circle
          cx="20"
          cy="20"
          r="17"
          fill="var(--theme-panel, #1a1a1acc)"
          stroke="var(--theme-line, #555)"
        />
        <g ref={dial}>
          <path d="M20 6 24.5 20H15.5Z" fill="var(--theme-danger, #e2523f)" />
          <path d="M20 34 24.5 20H15.5Z" fill="var(--theme-muted, #888)" />
          <text
            x="20"
            y="5"
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize="7"
            fill="var(--theme-text, #ddd)"
          >
            N
          </text>
        </g>
      </svg>
    </div>
  );
}
