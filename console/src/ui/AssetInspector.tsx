import { useEffect, useState } from "react";
import {
  Crosshair,
  Navigation,
  Pause,
  Play,
  Route,
  Trash2,
  X,
} from "lucide-react";
import { DomainIcon } from "./DomainIcon";
import { DOMAIN_NAMES, geographic, TEAM_COLORS } from "../simulation/types";
import type { Asset, World, Position } from "../simulation/types";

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
}: Props) {
  const d = world.definitions[a.type],
    geo = geographic(world.terrain, a.position);
  const [speed, setSpeed] = useState(String(a.cruiseSpeed));
  const [editing, setEditing] = useState(false),
    [route, setRoute] = useState("");
  useEffect(() => {
    setSpeed(String(a.cruiseSpeed));
    setEditing(false);
  }, [a.id, world.run_id]);
  const editRoute = () => {
    setRoute(
      a.route.map((p) => p.map((v) => Math.round(v)).join(", ")).join("\n"),
    );
    setEditing(true);
  };
  const saveRoute = () => {
    try {
      const points: Position[] = route.trim()
        ? route
            .trim()
            .split("\n")
            .map((line) => {
              const numbers = line.split(",").map((s) => Number(s.trim()));
              if (
                numbers.length !== 3 ||
                numbers.some((n) => !Number.isFinite(n))
              )
                throw new Error(
                  "Enter one east, north, altitude coordinate per line.",
                );
              return numbers as Position;
            })
        : [];
      command("route", { id: a.id, points });
      setEditing(false);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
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
        <span
          className="identity-symbol"
          style={{ color: TEAM_COLORS[a.team] }}
        >
          <DomainIcon domain={a.domain} size={27} />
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
              ? "Opposing"
              : "Neutral"}
        </span>
        <span className="state-label">{a.status}</span>
      </div>
      <div className="inspector-actions">
        <button className="accent-button" onClick={onFocus}>
          <Crosshair size={14} />
          Focus asset <kbd>F</kbd>
        </button>
        <button onClick={onFollow} className={following ? "active" : ""}>
          <Navigation size={13} />
          {following ? "Following" : "Follow"}
        </button>
      </div>
      <section className="inspector-section">
        <h3>Position & motion</h3>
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
            <dt>Ground speed</dt>
            <dd>
              {(a.speed * 1.94384).toFixed(1)} kn{" "}
              <span>/ {a.speed.toFixed(1)} m/s</span>
            </dd>
          </div>
          <div>
            <dt>Fuel / energy</dt>
            <dd>{a.fuel.toFixed(1)}%</dd>
          </div>
        </dl>
      </section>
      <section className="inspector-section">
        <div className="section-label">
          <h3>Orders</h3>
          <span>
            {world.running ? "Simulation running" : "Simulation paused"}
          </span>
        </div>
        <div className="order-buttons">
          <button
            disabled={!enabled || a.holding}
            onClick={() => command("hold", { id: a.id })}
          >
            <Pause size={12} />
            Hold position
          </button>
          <button
            disabled={!enabled || !a.holding || !a.route.length}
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
      </section>
      <section className="inspector-section">
        <div className="section-label">
          <h3>Route</h3>
          <button
            className="text-button"
            disabled={!enabled}
            onClick={editRoute}
          >
            <Route size={12} />
            Edit route
          </button>
        </div>
        {editing ? (
          <div className="route-editor">
            <label>
              East, north, altitude (metres)
              <textarea
                aria-label="Route coordinates"
                rows={7}
                value={route}
                onChange={(e) => setRoute(e.target.value)}
                spellCheck={false}
              />
            </label>
            <p>
              One waypoint per line. Empty route holds position. Ground height
              follows terrain.
            </p>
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
            No route assigned. Add waypoints to move this asset.
          </p>
        )}
      </section>
      <section className="inspector-section">
        <h3>Platform profile</h3>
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
            <dt>Coverage radius</dt>
            <dd>{(d.sensorRange / 1000).toFixed(1)} km</dd>
          </div>
        </dl>
        <p className="muted-note">
          Fictional platform parameters. Coverage is an illustrative radius,
          without detection modelling.
        </p>
      </section>
      <div className="inspector-remove">
        <button
          className="danger-button"
          disabled={!enabled}
          onClick={() => {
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
