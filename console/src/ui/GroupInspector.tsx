import {
  Crosshair,
  MousePointerClick,
  Pause,
  Play,
  Route,
  Trash2,
  X,
} from "lucide-react";
import {
  visibleTo,
  type Asset,
  type ViewSide,
  type World,
} from "../simulation/types";
import { formationRoutes } from "../simulation/groups";
import { UnitIcon } from "./DomainIcon";

/** A task group: its members, and orders that keep the formation. */
export function GroupInspector({
  name,
  members,
  world,
  enabled,
  onSelect,
  onFocus,
  onMove,
  onDraw,
  onClose,
  command,
}: {
  name: string;
  members: Asset[];
  world: World;
  enabled: boolean;
  onSelect: (id: string) => void;
  onFocus: () => void;
  /** Arm a click on the map: the group moves there in formation. */
  onMove: (pick: (east: number, north: number) => void) => void;
  onDraw: () => void;
  onClose: () => void;
  command: (a: string, p?: Record<string, unknown>) => void;
}) {
  const all = (action: string) =>
    members.forEach((m) => command(action, { id: m.id }));
  const holding = members.every((m) => m.holding);
  const slowest = Math.min(...members.map((m) => m.cruiseSpeed));
  return (
    <>
      <div className="inspector-title">
        <span>Task group</span>
        <button
          className="icon-button"
          title="Close inspector"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <div className="asset-identity">
        {members[0] && (
          <span className="identity-symbol">
            <UnitIcon asset={members[0]} size={27} />
          </span>
        )}
        <div>
          <h2>{name}</h2>
          <span className="asset-id">
            {members.length} units · moves at {slowest.toFixed(0)} m/s
          </span>
        </div>
      </div>
      <div className="inspector-actions">
        <button className="accent-button" onClick={onFocus}>
          <Crosshair size={14} />
          Focus <kbd>F</kbd>
        </button>
      </div>
      <section className="inspector-section">
        <div className="group-orders">
          <button
            disabled={!enabled}
            onClick={() =>
              onMove((e, n) => {
                for (const { id, points } of formationRoutes(members, [[e, n]]))
                  command("route", { id, points, loop: false });
              })
            }
            title="Click the map: the group moves there in formation. Or right-click the map."
          >
            <MousePointerClick size={13} />
            Move
          </button>
          <button disabled={!enabled} onClick={onDraw}>
            <Route size={13} />
            Draw route
          </button>
          {holding ? (
            <button disabled={!enabled} onClick={() => all("resume")}>
              <Play size={12} />
              Resume
            </button>
          ) : (
            <button disabled={!enabled} onClick={() => all("hold")}>
              <Pause size={12} />
              Hold
            </button>
          )}
        </div>
      </section>
      <section className="inspector-section">
        <ul className="group-members">
          {members.map((m) => (
            <li key={m.id}>
              <button onClick={() => onSelect(m.id)}>
                <UnitIcon asset={m} size={16} />
                <span>{m.name}</span>
                <small>{world.definitions[m.type]?.name}</small>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <div className="inspector-remove">
        <button
          className="danger-button"
          disabled={!enabled}
          onClick={() => {
            all("remove");
            onClose();
          }}
        >
          <Trash2 size={12} />
          Remove group
        </button>
      </div>
    </>
  );
}

/** Roster section: one row per task group the current side can see. */
export function TaskGroups({
  groups,
  side,
  selected,
  onSelect,
}: {
  groups: Map<string, Asset[]>;
  side: ViewSide;
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  // A side sees its own groups as groups; enemy contacts appear one by one.
  const rows = [...groups].filter(
    ([, m]) => side === "all" || (m[0].team === side && visibleTo(m[0], side)),
  );
  if (!rows.length) return null;
  return (
    <section className="domain-group">
      <div className="domain-heading">
        <h3>Task groups</h3>
        <span>{rows.length}</span>
      </div>
      {rows.map(([name, members]) => (
        <div
          className={`unit-row ${selected === name ? "selected" : ""}`}
          key={name}
        >
          <button
            className="unit-main"
            aria-pressed={selected === name}
            onClick={() => onSelect(name)}
          >
            <span className="unit-symbol">
              <UnitIcon asset={members[0]} size={18} />
            </span>
            <span className="unit-copy">
              <strong>{name}</strong>
              <span>{members.length} units</span>
            </span>
          </button>
        </div>
      ))}
    </section>
  );
}
