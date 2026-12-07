import { Anchor, LogIn, LogOut, Play, RotateCcw } from "lucide-react";
import type { World } from "../simulation/types";

export function HarbourControls({
  world,
  enabled,
  command,
}: {
  world: World;
  enabled: boolean;
  command: (action: string, fields?: Record<string, unknown>) => void;
}) {
  const state = world.harbour,
    spec = world.scenario.harbour;
  if (!state || !spec) return null;
  const ready = ["ready", "complete"].includes(state.stage);
  const start = (action: string, demo = false) => {
    command(action);
    if (demo) command("rate", { value: 16 });
    command("play");
  };
  const labels = {
    ready: "Ready at approach",
    arriving: "Arriving",
    berthed: "Berthed",
    departing: "Departing",
    complete: "Round trip complete",
  };
  return (
    <section className="inspector-section harbour-controls">
      <h3>
        <Anchor size={13} />
        Harbour operations
      </h3>
      <dl className="data-list">
        <div>
          <dt>Stage</dt>
          <dd aria-live="polite">{labels[state.stage]}</dd>
        </div>
        <div>
          <dt>Berth</dt>
          <dd>{state.berthName}</dd>
        </div>
        <div>
          <dt>Allocation</dt>
          <dd>
            {state.stage === "berthed"
              ? "Occupied"
              : state.berthReserved
                ? "Reserved"
                : "Available"}
          </dd>
        </div>
        {state.distanceRemainingMeters > 0 && (
          <div>
            <dt>To destination</dt>
            <dd>
              {Math.round(state.distanceRemainingMeters).toLocaleString()} m
            </dd>
          </div>
        )}
        {state.automatic && state.stage === "berthed" && (
          <div>
            <dt>Departure in</dt>
            <dd>{Math.ceil(state.waitRemaining)} simulated seconds</dd>
          </div>
        )}
      </dl>
      <div className="harbour-actions">
        <button
          disabled={!enabled || !ready}
          onClick={() => start("harbour_arrive")}
        >
          <LogIn size={13} />
          Start arrival
        </button>
        <button
          disabled={!enabled || state.stage !== "berthed"}
          onClick={() => start("harbour_depart")}
        >
          <LogOut size={13} />
          Depart
        </button>
        <button
          className="accent-button"
          disabled={!enabled || !ready}
          onClick={() => start("harbour_demo", true)}
        >
          <Play size={13} />
          Round trip · 16×
        </button>
        <button disabled={!enabled} onClick={() => command("reset")}>
          <RotateCcw size={13} />
          Reset exercise
        </button>
      </div>
      <p>
        Round trip arrives, waits {spec.dwellSeconds} simulated seconds, departs
        and pauses automatically. Run/Pause and Step control the shared clock.
      </p>
      <p className="harbour-scope">
        Mapped surface-water exercise lane. Harbour seabed and draft clearance
        are unverified.
      </p>
      <details>
        <summary>Port reference information</summary>
        <p>{spec.notice}</p>
        <p>
          <a
            href={spec.entrance.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Published entrance: {spec.entrance.publishedWidthMeters} m width ·{" "}
            {spec.entrance.publishedDepthMeters} m depth
          </a>
        </p>
        <p>
          <a
            href={spec.berth.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Published Wharf 2 reference depth: {spec.berth.publishedDepthMeters}{" "}
            m
          </a>
        </p>
        <p>
          Dashed line and mooring point are authored for this exercise. Quay
          heights and widths of line-mapped piers are display estimates.
        </p>
        <a href={spec.sourceUrl} target="_blank" rel="noopener noreferrer">
          © OpenStreetMap contributors · ODbL
        </a>
      </details>
    </section>
  );
}
