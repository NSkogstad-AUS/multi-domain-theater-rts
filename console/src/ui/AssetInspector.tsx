import { Section } from "./Section";
import { useEffect, useRef, useState } from "react";
import {
  Crosshair,
  Copy,
  Check,
  Navigation,
  Pause,
  Play,
  Route,
  Trash2,
  X,
} from "lucide-react";
import { HarbourControls } from "./HarbourControls";
import { DomainIcon, UnitIcon } from "./DomainIcon";
import { DOMAIN_NAMES, geographic, TEAM_COLORS } from "../simulation/types";
import type { Asset, World } from "../simulation/types";
import { parseRoute } from "./interactions";

const WEAPON_KINDS = {
  sam: "surface-to-air",
  aam: "air-to-air",
  "anti-ship": "anti-ship",
} as const;
import { LogisticsOrders } from "./LogisticsOrders";

type Props = {
  asset: Asset;
  world: World;
  enabled: boolean;
  following: boolean;
  onFocus: () => void;
  onFollow: () => void;
  onClose: () => void;
  command: (a: string, p?: Record<string, unknown>) => void;
  onError: (m: string) => void;
  /** Arm a click-on-map move order for this asset. */
  onMove: () => void;
  /** Draft a multi-point route on the map. */
  onDrawRoute: () => void;
  onSelectGroup: (name: string) => void;
};
export function AssetInspector({
  asset: a,
  world,
  enabled,
  following,
  onFocus,
  onFollow,
  onClose,
  command,
  onError,
  onMove,
  onDrawRoute,
  onSelectGroup,
}: Props) {
  const d = world.definitions[a.type],
    geo = geographic(world.terrain, a.position);
  const harbourVessel = world.harbour?.vesselId === a.id;
  const harbourActive =
    harbourVessel && !["ready", "complete"].includes(world.harbour!.stage);
  const berthed = harbourVessel && world.harbour?.stage === "berthed";
  const [speed, setSpeed] = useState(String(a.cruiseSpeed));
  const [editing, setEditing] = useState(false),
    [route, setRoute] = useState("");
  const [routeError, setRouteError] = useState("");
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied">(
    "idle",
  );
  const copyRequest = useRef(0);
  useEffect(() => {
    setSpeed(String(a.cruiseSpeed));
    setEditing(false);
    setRouteError("");
    setCopyState("idle");
    return () => {
      copyRequest.current++;
    };
  }, [a.id, world.run_id]);
  useEffect(() => {
    if (copyState !== "copied") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copyState]);
  const copyCoordinates = async () => {
    const request = ++copyRequest.current;
    setCopyState("copying");
    try {
      await navigator.clipboard.writeText(
        a.position.map((value) => Number(value.toFixed(2))).join(", "),
      );
      if (request === copyRequest.current) setCopyState("copied");
    } catch {
      if (request !== copyRequest.current) return;
      setCopyState("idle");
      onError(
        "Coordinates could not be copied. Allow clipboard access, or select the position values in the inspector.",
      );
    }
  };
  const editRoute = () => {
    if (harbourActive) {
      onError(
        "Finish or reset the harbour transit before editing its exercise route.",
      );
      return;
    }
    setRoute(a.route.map((p) => p.join(", ")).join("\n"));
    setRouteError("");
    setEditing(true);
  };
  const saveRoute = () => {
    if (!enabled) return;
    try {
      const points = parseRoute(route);
      if (points.length > 500)
        throw new Error("Use at most 500 waypoints per asset.");
      const otherPoints = world.assets.reduce(
        (total, asset) => total + (asset.id === a.id ? 0 : asset.route.length),
        0,
      );
      if (otherPoints + points.length > 4000)
        throw new Error(
          "This scenario supports at most 4,000 waypoints in total.",
        );
      for (const [index, point] of points.entries()) {
        if (
          Math.abs(point[0]) > world.terrain.widthMeters / 2 ||
          Math.abs(point[1]) > world.terrain.heightMeters / 2
        )
          throw new Error(
            `Waypoint ${index + 1}: east and north must stay inside the terrain extent.`,
          );
        if (point[2] < -2000 || point[2] > 20000)
          throw new Error(
            `Waypoint ${index + 1}: altitude must be between −2,000 and 20,000 metres.`,
          );
      }
      command("route", { id: a.id, points });
      setEditing(false);
    } catch (e) {
      setRouteError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <div className="inspector-title">
        <span>Asset inspector</span>
        <button
          className="icon-button"
          title="Close inspector"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <div className="asset-identity">
        <span className="identity-symbol">
          <UnitIcon asset={a} size={27} />
        </span>
        <div>
          <h2>{a.name}</h2>
          <span className="asset-id">
            {a.id} / {DOMAIN_NAMES[a.domain]}
          </span>
        </div>
      </div>
      <p className="asset-class">{d.name}</p>
      <div className="asset-status">
        <span className={`team-dot ${a.team}`} />
        <span>
          {a.team === "blue"
            ? "Friendly"
            : a.team === "red"
              ? "Hostile"
              : "Neutral"}
        </span>
        <span className="state-label">{a.status}</span>
      </div>
      <div className="asset-tags">
        {a.team !== "neutral" && (
          <span
            className={`detect-tag ${a.detected ? "seen" : ""}`}
            title="Whether the other side currently holds a contact on this unit"
          >
            {(a.detected ?? 0) & (a.team === "blue" ? 2 : 1)
              ? "Detected by enemy"
              : "Undetected"}
          </span>
        )}
        {a.group && (
          <button
            className="group-tag"
            onClick={() => onSelectGroup(a.group!)}
            title="Select the whole task group"
          >
            Group {a.group}
          </button>
        )}
      </div>
      <div className="inspector-actions">
        <button className="accent-button" onClick={onFocus}>
          <Crosshair size={14} />
          Focus asset <kbd>F</kbd>
        </button>
        <button
          onClick={onFollow}
          className={following ? "active" : ""}
          aria-pressed={following}
          title="Release or restore the camera anchor (Shift + F)"
        >
          <Navigation size={13} />
          {following ? "Release anchor" : "Anchor camera"}
        </button>
      </div>
      {harbourVessel && (
        <HarbourControls world={world} enabled={enabled} command={command} />
      )}
      <Section
        title="Position & motion"
        aside={
          <>
            <button
              className="text-button"
              onClick={() => void copyCoordinates()}
              disabled={copyState === "copying"}
              title="Copy east, north, altitude in metres"
            >
              {copyState === "copied" ? (
                <Check size={12} />
              ) : (
                <Copy size={12} />
              )}
              <span role="status">
                {copyState === "copied"
                  ? "Copied"
                  : copyState === "copying"
                    ? "Copying…"
                    : "Copy position"}
              </span>
            </button>
          </>
        }
      >
        <dl className="data-list">
          <div>
            <dt>Latitude</dt>
            <dd>{geo.latitude.toFixed(5)}° N</dd>
          </div>
          <div>
            <dt>Longitude</dt>
            <dd>{geo.longitude.toFixed(5)}° E</dd>
          </div>
          <div>
            <dt>East / North</dt>
            <dd>
              {(a.position[0] / 1000).toFixed(2)} /{" "}
              {(a.position[1] / 1000).toFixed(2)} km
            </dd>
          </div>
          <div>
            <dt title={world.terrain.verticalReference}>
              {a.domain === "subsurface"
                ? "Depth (sea zero)"
                : "Altitude (sea zero)"}
            </dt>
            <dd>{Math.abs(a.position[2]).toFixed(0)} m</dd>
          </div>
          <div>
            <dt>Heading</dt>
            <dd>{a.heading.toFixed(0).padStart(3, "0")}°</dd>
          </div>
          <div>
            <dt>
              {a.domain === "air"
                ? "True airspeed"
                : a.domain === "ground"
                  ? "Speed"
                  : "Speed through water"}
            </dt>
            <dd>
              {(a.speed * 1.94384).toFixed(1)} kn{" "}
              <span>/ {a.speed.toFixed(1)} m/s</span>
            </dd>
          </div>
          {a.velocity && (
            <>
              <div>
                <dt>Ground speed / track</dt>
                <dd>
                  {(Math.hypot(a.velocity[0], a.velocity[1]) * 1.94384).toFixed(
                    1,
                  )}{" "}
                  kn{" "}
                  <span>
                    /{" "}
                    {(
                      ((Math.atan2(a.velocity[0], a.velocity[1]) * 180) /
                        Math.PI +
                        360) %
                      360
                    )
                      .toFixed(0)
                      .padStart(3, "0")}
                    °
                  </span>
                </dd>
              </div>
              {(a.domain === "air" || a.domain === "subsurface") && (
                <div>
                  <dt>Vertical speed</dt>
                  <dd>
                    {a.velocity[2] >= 0 ? "+" : "−"}
                    {Math.abs(a.velocity[2]).toFixed(1)} m/s
                  </dd>
                </div>
              )}
            </>
          )}
          {a.pitch !== undefined && a.roll !== undefined && (
            <div>
              <dt>Pitch / roll</dt>
              <dd>
                {a.pitch.toFixed(1)}° <span>/ {a.roll.toFixed(1)}°</span>
              </dd>
            </div>
          )}
          {a.throttle !== undefined && (
            <div>
              <dt>Power demand</dt>
              <dd>{(a.throttle * 100).toFixed(0)}%</dd>
            </div>
          )}
          <div>
            <dt>Fuel / energy</dt>
            <dd>{a.fuel.toFixed(1)}%</dd>
          </div>
        </dl>
      </Section>
      <Section
        title="Orders"
        aside={
          <>
            <span>
              {world.running ? "Simulation running" : "Simulation paused"}
            </span>
          </>
        }
      >
        <LogisticsOrders
          asset={a}
          world={world}
          enabled={enabled}
          command={command}
          onMove={onMove}
        />
        <div className="order-buttons">
          <button
            disabled={!enabled || a.holding}
            onClick={() => command("hold", { id: a.id })}
          >
            <Pause size={12} />
            Hold position
          </button>
          <button
            disabled={!enabled || !a.holding || !a.route.length || berthed}
            onClick={() => command("resume", { id: a.id })}
          >
            <Play size={12} />
            Resume route
          </button>
        </div>
        <form
          className="speed-form"
          onSubmit={(e) => {
            e.preventDefault();
            command("speed", { id: a.id, value: Number(speed) });
          }}
        >
          <label>
            Cruise speed <span>m/s</span>
            <input
              aria-label="Cruise speed"
              type="number"
              min="0"
              max={a.maxSpeed}
              step="0.1"
              required
              value={speed}
              onChange={(e) => setSpeed(e.target.value)}
            />
          </label>
          <button disabled={!enabled} type="submit">
            Set
          </button>
        </form>
      </Section>
      <Section
        title="Route"
        aside={
          <>
            <button
              className="text-button"
              disabled={!enabled || harbourActive}
              onClick={onDrawRoute}
              title="Click waypoints on the map. Drag a waypoint to move it."
            >
              <Route size={12} />
              Draw
            </button>
            <button
              className="text-button"
              disabled={!enabled}
              onClick={editRoute}
              title="Type waypoint coordinates"
            >
              Edit
            </button>
          </>
        }
      >
        {editing ? (
          <div
            className="route-editor"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setEditing(false);
              } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                saveRoute();
              }
            }}
          >
            <label>
              East, north, altitude (metres)
              <textarea
                aria-label="Route coordinates"
                aria-invalid={!!routeError}
                aria-describedby={routeError ? "route-error" : "route-help"}
                autoFocus
                rows={7}
                value={route}
                onChange={(e) => {
                  setRoute(e.target.value);
                  setRouteError("");
                }}
                spellCheck={false}
              />
            </label>
            <p id="route-help">
              One waypoint per line. Empty route holds position. Ground height
              follows terrain. Ctrl/Cmd + Enter applies · Esc cancels.
            </p>
            {routeError && (
              <p id="route-error" className="field-error" role="alert">
                {routeError}
              </p>
            )}
            <div>
              <button onClick={() => setEditing(false)}>Cancel</button>
              <button
                className="accent-button"
                disabled={!enabled}
                onClick={saveRoute}
              >
                Apply route
              </button>
            </div>
          </div>
        ) : a.route.length ? (
          <>
            {!!a.roadPath?.length && (
              <p className="muted-note">
                {a.roadPath.length === 1 && a.status === "route blocked"
                  ? "No connected road route. Choose a destination on the mapped road network."
                  : "Following mapped roads. Zoom in for the road route; zoom out for the destination arrow."}
              </p>
            )}
            <div className="route-summary">
              <span>{a.loop ? "Repeating patrol" : "One-way route"}</span>
              <span>
                {a.waypoint + 1} / {a.route.length}
              </span>
            </div>
            <ol className="waypoint-list">
              {a.route.slice(0, 12).map((p, i) => (
                <li key={i} className={i === a.waypoint ? "current" : ""}>
                  <span className="waypoint-number">{i + 1}</span>
                  <span>
                    {(p[0] / 1000).toFixed(1)}, {(p[1] / 1000).toFixed(1)} km
                  </span>
                  <span>{p[2].toFixed(0)} m</span>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className="muted-note">
            No route. Draw one, or right-click the map to move.
          </p>
        )}
      </Section>
      {!!a.weapons?.length && (
        <Section title="Weapons">
          <dl className="data-list">
            {a.weapons.map((w) => (
              <div key={w.name}>
                <dt>
                  {w.name} · {WEAPON_KINDS[w.kind]}
                </dt>
                <dd>
                  {w.rounds} left · {(w.range / 1000).toFixed(0)} km · Pk{" "}
                  {(w.pk * 100).toFixed(0)}%
                </dd>
              </div>
            ))}
          </dl>
          <p className="muted-note">
            Fires on its own at detected enemies in range. Pk is a planning
            assumption.
          </p>
        </Section>
      )}
      <Section title="Platform profile">
        <p className="profile-description">{d.description}</p>
        <dl className="data-list">
          <div>
            <dt>Dimensions L / W / H</dt>
            <dd>{d.dimensions.join(" / ")} m</dd>
          </div>
          <div>
            <dt>Maximum speed</dt>
            <dd>{d.maxSpeed} m/s</dd>
          </div>
          <div>
            <dt>Sensor range</dt>
            <dd>{(d.sensorRange / 1000).toFixed(1)} km</dd>
          </div>
        </dl>
        <p className="muted-note">
          Planning parameters. Terrain, the radar horizon and sea state shorten
          the sensor range.
        </p>
      </Section>
      <div className="inspector-remove">
        <button
          className="danger-button"
          disabled={!enabled || harbourVessel}
          onClick={() => {
            if (harbourActive) {
              onError(
                "Finish or reset the harbour transit before removing its vessel.",
              );
              return;
            }
            command("remove", { id: a.id });
            onClose();
          }}
        >
          <Trash2 size={13} />
          Remove asset
        </button>
      </div>
    </>
  );
}
