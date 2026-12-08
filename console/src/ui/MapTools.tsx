import { useEffect, useState } from "react";
import { Check, Ruler, Undo2, X } from "lucide-react";
import type { TheaterRenderer } from "../scene/TheaterRenderer";
import { TEAM_COLORS, type Asset } from "../simulation/types";
import {
  formatDuration,
  formationRoutes,
  pathLength,
  rangeBearing,
} from "../simulation/groups";

/** The ruler, or drafting a route on the map for one unit or a group. */
export type MapTool =
  | { kind: "ruler" }
  | { kind: "route"; ids: string[]; label: string };

type Point = [number, number];
const km = (m: number) =>
  m < 10000 ? (m / 1000).toFixed(2) : Math.round(m / 1000).toLocaleString();
const nm = (m: number) => (m / 1852).toFixed(m < 18520 ? 1 : 0);

/**
 * Clicks on the map add points; the line follows the pointer. Ruler: two
 * points give range, bearing and time to go. Route: Enter finishes,
 * Backspace removes the last point, Esc cancels.
 */
export function MapTools({
  tool,
  renderer,
  assets,
  selected,
  onExit,
  command,
}: {
  tool: MapTool;
  renderer: { current: TheaterRenderer | null };
  assets: Asset[];
  /** Unit whose cruise speed gives the ruler's time to go. */
  selected: Asset | null;
  onExit: () => void;
  command: (a: string, p: Record<string, unknown>) => void;
}) {
  const [points, setPoints] = useState<Point[]>([]),
    [hover, setHover] = useState<Point | null>(null),
    [repeat, setRepeat] = useState(false);
  const members = tool.kind === "route"
    ? assets.filter((a) => tool.ids.includes(a.id))
    : [];
  const color =
    tool.kind === "route" && members[0] ? TEAM_COLORS[members[0].team] : "#f2f2f2";
  // A route draft starts at the group's or unit's current position.
  const start: Point | null = members.length
    ? [
        members.reduce((s, m) => s + m.position[0], 0) / members.length,
        members.reduce((s, m) => s + m.position[1], 0) / members.length,
      ]
    : null;

  useEffect(() => {
    setPoints([]);
    setHover(null);
    setRepeat(false);
  }, [tool]);

  // Every map click adds a point; the renderer disarms after each one.
  useEffect(() => {
    const r = renderer.current;
    if (!r) return;
    const add = (e: number, n: number) => {
      r.setMoveTarget(add);
      setPoints((p) =>
        tool.kind === "ruler" && p.length >= 2 ? [[e, n]] : [...p, [e, n]],
      );
    };
    r.setMoveTarget(add);
    r.setHoverPoint((e, n) => setHover([e, n]));
    return () => {
      r.setMoveTarget(null);
      r.setHoverPoint(null);
      r.setSketch(null);
    };
  }, [tool, renderer]);

  const finish = () => {
    if (tool.kind !== "route" || !points.length) return;
    for (const { id, points: route } of formationRoutes(members, points))
      command("route", { id, points: route, loop: repeat });
    onExit();
  };

  // Keys go to the tool first while it is open.
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement && e.target.type !== "checkbox")
        return;
      if (e.key === "Escape") onExit();
      else if (e.key === "Enter" && tool.kind === "route") finish();
      else if (e.key === "Backspace") setPoints((p) => p.slice(0, -1));
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  });

  // Fixed points, then a rubber band to the pointer.
  const fixed: Point[] =
    tool.kind === "route" && start ? [start, ...points] : points;
  const live =
    hover && fixed.length && !(tool.kind === "ruler" && points.length >= 2)
      ? [...fixed, hover]
      : fixed;
  const shown =
    tool.kind === "route" && repeat && live.length > 2
      ? [...live, live[0]]
      : live;
  useEffect(() => {
    renderer.current?.setSketch(shown.length ? shown : null, color, fixed.length);
  });

  const length = pathLength(live);
  const leg = live.length >= 2 ? rangeBearing(live.at(-2)!, live.at(-1)!) : null;
  const slowest = members.length
    ? Math.min(...members.map((m) => m.cruiseSpeed || m.maxSpeed))
    : (selected?.cruiseSpeed ?? 0);

  return (
    <div className="map-tool-card" role="status">
      <div className="map-tool-head">
        <Ruler size={13} />
        <strong>
          {tool.kind === "ruler" ? "Measure" : `Route · ${tool.label}`}
        </strong>
        <button
          className="icon-button"
          title="Close (Esc)"
          aria-label="Close"
          onClick={onExit}
        >
          <X size={13} />
        </button>
      </div>
      {live.length < 2 ? (
        <p className="map-tool-hint">
          {tool.kind === "ruler"
            ? "Click two points on the map."
            : "Click the map to add waypoints."}
        </p>
      ) : (
        <dl className="map-tool-figures">
          <div>
            <dt>{tool.kind === "ruler" ? "Distance" : "Total"}</dt>
            <dd>
              {km(length)} km <span>{nm(length)} nm</span>
            </dd>
          </div>
          {leg && (
            <div>
              <dt>{tool.kind === "ruler" ? "Bearing" : "Last leg"}</dt>
              <dd>
                {Math.round(leg.bearing).toString().padStart(3, "0")}°
                {tool.kind === "route" && <span>{km(leg.distance)} km</span>}
              </dd>
            </div>
          )}
          {slowest > 0 && (
            <div>
              <dt>
                {tool.kind === "ruler" && selected
                  ? `${selected.name} at cruise`
                  : "At cruise speed"}
              </dt>
              <dd>{formatDuration(length / slowest)}</dd>
            </div>
          )}
        </dl>
      )}
      {tool.kind === "route" && (
        <div className="map-tool-actions">
          <label>
            <input
              type="checkbox"
              checked={repeat}
              onChange={(e) => setRepeat(e.target.checked)}
            />
            Repeat
          </label>
          <button
            className="icon-button"
            title="Remove last point (Backspace)"
            aria-label="Remove last point"
            disabled={!points.length}
            onClick={() => setPoints((p) => p.slice(0, -1))}
          >
            <Undo2 size={13} />
          </button>
          <button
            className="accent-button"
            disabled={!points.length}
            onClick={finish}
            title="Give this route (Enter)"
          >
            <Check size={13} />
            Go
          </button>
        </div>
      )}
    </div>
  );
}
