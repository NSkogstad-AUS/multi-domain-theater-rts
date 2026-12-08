import { useEffect, useMemo, useState } from "react";
import { MousePointerClick, Search, X } from "lucide-react";
import {
  DOMAINS,
  DOMAIN_NAMES,
  sampleTerrain,
  type AssetDefinition,
  type AssetSpec,
  type Domain,
  type Team,
  type TerrainData,
  type World,
} from "../simulation/types";
import { DomainIcon, UnitIcon } from "./DomainIcon";
import { placementProblem, startAltitude } from "../simulation/placement";
import {
  GROUP_TEMPLATES,
  nextGroupName,
  type GroupTemplate,
} from "../simulation/groups";

const OPERATORS = [
  ["ROC", "Taiwan"],
  ["PRC", "China"],
  ["", "Generic"],
] as const;
const SIDES: [Team, string][] = [
  ["blue", "Friendly"],
  ["red", "Hostile"],
  ["neutral", "Neutral"],
];
const sideFor = (d: { operator?: string }): Team =>
  d.operator === "PRC" ? "red" : "blue";
/** Short callsign stem from a platform name: "Type 055 (Renhai)…" → "Type". */
const stem = (d: AssetDefinition) => d.name.split(/[ (]/)[0];
/**
 * Pick a platform, then click the map: each click places one unit there.
 * Altitude, side and callsign default from the platform; change them later in
 * the asset inspector or with right-click orders.
 */
export function AddAsset({
  world,
  terrain,
  enabled,
  onClose,
  onPick,
  onSelect,
  onSelectGroup,
  command,
}: {
  world: World;
  terrain: TerrainData | null;
  enabled: boolean;
  onClose: () => void;
  onPick: (pick: ((east: number, north: number) => void) | null) => void;
  onSelect: (id: string) => void;
  onSelectGroup: (name: string) => void;
  command: (a: string, p: Record<string, unknown>) => void;
}) {
  const all = Object.values(world.definitions);
  const [operator, setOperator] = useState<string>("ROC"),
    [domain, setDomain] = useState<Domain | "all">("all"),
    [query, setQuery] = useState(""),
    [type, setType] = useState<string | null>(null),
    [team, setTeam] = useState<Team>("blue"),
    [altitude, setAltitude] = useState(0),
    [problem, setProblem] = useState(""),
    [placed, setPlaced] = useState<
      { id: string; name: string; group?: boolean }[]
    >([]),
    [mode, setMode] = useState<"units" | "groups">("units"),
    [templateId, setTemplateId] = useState<string | null>(null);
  const d = mode === "units" && type ? world.definitions[type] : null;
  const template =
    mode === "groups"
      ? (GROUP_TEMPLATES.find((t) => t.id === templateId) ?? null)
      : null;
  const templates = GROUP_TEMPLATES.filter(
    (t) =>
      t.operator === operator &&
      t.members.every((m) => world.definitions[m.type]) &&
      t.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const shown = useMemo(
    () =>
      all.filter(
        (p) =>
          (p.operator ?? "") === operator &&
          (domain === "all" || p.domain === domain) &&
          `${p.name} ${p.description}`
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      ),
    [all, operator, domain, query],
  );
  const chooseGroup = (t: GroupTemplate) => {
    setTemplateId(t.id);
    setTeam(sideFor(t));
    setProblem("");
  };
  // One unit's spec at a map point, or the reason it cannot start there.
  const specAt = (
    p: AssetDefinition,
    east: number,
    north: number,
    alt: number,
    name: string,
    group?: string,
  ): AssetSpec | string => {
    const ground = terrain ? sampleTerrain(terrain, east, north) : 0;
    const issue = placementProblem(p, ground);
    if (issue) return issue;
    return {
      id: `UNIT-${crypto.randomUUID().slice(0, 8)}`,
      name: name.slice(0, 64),
      type: p.id,
      team,
      position: [
        east,
        north,
        p.domain === "air"
          ? Math.max(alt, Math.max(0, ground) + p.clearance)
          : p.domain === "subsurface"
            ? Math.max(alt, ground + p.clearance + 5)
            : 0,
      ],
      route: [],
      loop: true,
      ...(group ? { group } : {}),
    };
  };
  const choose = (p: AssetDefinition) => {
    setType(p.id);
    setTeam(sideFor(p));
    setAltitude(startAltitude(p));
    setProblem("");
  };
  // Armed while a platform or group is chosen; every map click places it.
  useEffect(() => {
    if ((!d && !template) || !enabled) return onPick(null);
    const place = (east: number, north: number) => {
      onPick(place);
      if (d) {
        const count =
          world.assets.filter((a) => a.type === d.id).length +
          placed.length +
          1;
        const spec = specAt(d, east, north, altitude, `${stem(d)} ${count}`);
        setProblem(typeof spec === "string" ? spec : "");
        if (typeof spec === "string") return;
        command("spawn", { asset: spec });
        setPlaced((p) => [{ id: spec.id, name: spec.name }, ...p].slice(0, 5));
        return;
      }
      const t = template!;
      const group = nextGroupName(t.short, [
        ...world.assets,
        ...placed.map((p) => ({ group: p.name })),
      ]);
      const specs = t.members.map((m, i) => {
        const p = world.definitions[m.type];
        const spec = specAt(
          p,
          east + m.at[0],
          north + m.at[1],
          startAltitude(p),
          `${group}-${i + 1} ${stem(p)}`,
          group,
        );
        return typeof spec === "string" ? `${p.name}: ${spec}` : spec;
      });
      const issue = specs.find((x) => typeof x === "string");
      setProblem(issue ?? "");
      if (issue) return;
      for (const asset of specs) command("spawn", { asset });
      setPlaced((p) =>
        [{ id: group, name: group, group: true }, ...p].slice(0, 5),
      );
    };
    onPick(place);
    return () => onPick(null);
  }, [d, template, team, altitude, enabled, terrain, placed.length]);

  return (
    <>
      <div className="inspector-title">
        <span>Add assets</span>
        <button
          className="icon-button"
          title="Done adding (Esc)"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <div className="add-asset">
        <div className="segmented" role="tablist" aria-label="Operator">
          {OPERATORS.map(([id, label]) => (
            <button
              key={label}
              role="tab"
              aria-selected={operator === id}
              className={operator === id ? "active" : ""}
              onClick={() => setOperator(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {operator && (
          <div className="segmented small" aria-label="Add units or groups">
            {(
              [
                ["units", "Single units"],
                ["groups", "Task groups"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                className={mode === id ? "active" : ""}
                aria-pressed={mode === id}
                onClick={() => setMode(id)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="platform-filters">
          <label className="roster-search">
            <Search size={13} />
            <input
              placeholder={
                mode === "groups" ? "Search groups…" : "Search platforms…"
              }
              aria-label="Search platforms"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="domain-filters" hidden={mode === "groups"}>
            <button
              className={domain === "all" ? "active" : ""}
              onClick={() => setDomain("all")}
            >
              All
            </button>
            {DOMAINS.map((x) => (
              <button
                key={x}
                className={domain === x ? "active" : ""}
                title={DOMAIN_NAMES[x]}
                aria-label={`Show ${DOMAIN_NAMES[x]} platforms`}
                onClick={() => setDomain(x)}
              >
                <DomainIcon domain={x} size={14} />
              </button>
            ))}
          </div>
        </div>
        <div className="platform-list" role="listbox" aria-label="Platforms">
          {mode === "groups" &&
            templates.map((t) => (
              <button
                key={t.id}
                role="option"
                aria-selected={templateId === t.id}
                className={`platform-row ${templateId === t.id ? "selected" : ""}`}
                title={t.members
                  .map((m) => world.definitions[m.type].name)
                  .join(", ")}
                onClick={() =>
                  templateId === t.id ? setTemplateId(null) : chooseGroup(t)
                }
              >
                <UnitIcon
                  asset={{
                    type: t.members[0].type,
                    domain: world.definitions[t.members[0].type].domain,
                    team: templateId === t.id ? team : sideFor(t),
                  }}
                  size={18}
                />
                <span>{t.name}</span>
                <small>{t.members.length}</small>
              </button>
            ))}
          {mode === "units" &&
            shown.map((p) => (
              <button
                key={p.id}
                role="option"
                aria-selected={type === p.id}
                className={`platform-row ${type === p.id ? "selected" : ""}`}
                title={p.description}
                onClick={() => (type === p.id ? setType(null) : choose(p))}
              >
                <UnitIcon
                  asset={{
                    type: p.id,
                    domain: p.domain,
                    team: type === p.id ? team : sideFor(p),
                  }}
                  size={18}
                />
                <span>{p.name}</span>
              </button>
            ))}
          {!(mode === "groups" ? templates : shown).length && (
            <p className="muted-note">Nothing matches.</p>
          )}
        </div>
        {(d || template) && (
          <div className="placement">
            <p className="placement-prompt">
              <MousePointerClick size={15} />
              Click the map to place {(d ?? template)!.name}
            </p>
            <div className="placement-fields">
              <div className="segmented small" aria-label="Side">
                {SIDES.map(([id, label]) => (
                  <button
                    key={id}
                    className={team === id ? `active team-${id}` : ""}
                    aria-pressed={team === id}
                    onClick={() => setTeam(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {d && (d.domain === "air" || d.domain === "subsurface") && (
                <label>
                  {d.domain === "air" ? "Altitude (m)" : "Depth (m)"}
                  <input
                    type="number"
                    step={d.domain === "air" ? 100 : 10}
                    value={Math.abs(altitude)}
                    onChange={(e) =>
                      setAltitude(
                        (d.domain === "air" ? 1 : -1) *
                          Math.abs(Number(e.target.value)),
                      )
                    }
                  />
                </label>
              )}
            </div>
            {problem && (
              <p className="field-error" role="alert">
                {problem}
              </p>
            )}
          </div>
        )}
        {placed.length > 0 && (
          <div className="placed-list">
            <span>Placed</span>
            {placed.map((p) => (
              <button
                key={p.id}
                onClick={() => (p.group ? onSelectGroup(p.id) : onSelect(p.id))}
              >
                {p.name}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
