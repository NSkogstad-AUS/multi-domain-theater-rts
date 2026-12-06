import { useState } from "react";
import { Plus, X } from "lucide-react";
import type {
  AssetSpec,
  Domain,
  Position,
  Team,
  World,
} from "../simulation/types";

const defaults: Record<Domain, Position> = {
  air: [0, -5000, 1800],
  surface: [0, -7000, 0],
  subsurface: [0, -7000, -100],
  ground: [-4500, 4000, 0],
};
export function AddAsset({
  world,
  enabled,
  onClose,
  command,
}: {
  world: World;
  enabled: boolean;
  onClose: () => void;
  command: (a: string, p: Record<string, unknown>) => void;
}) {
  const definitions = Object.values(world.definitions);
  const [type, setType] = useState(definitions[0].id),
    [name, setName] = useState(`NEW ${world.assets.length + 1}`),
    [team, setTeam] = useState<Team>("blue");
  const [position, setPosition] = useState<Position>(
    defaults[definitions[0].domain],
  );
  const [behaviour, setBehaviour] = useState("hold");
  const d = world.definitions[type];
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const radius = d.domain === "ground" ? 200 : 1000;
    const [x, n, z] = position;
    const asset: AssetSpec = {
      id: `UNIT-${crypto.randomUUID().slice(0, 8)}`,
      name,
      type,
      team,
      position,
      route:
        behaviour === "patrol"
          ? [
              [x + radius, n, z],
              [x + radius, n + radius, z],
              [x, n + radius, z],
              [x, n, z],
            ]
          : [],
      loop: true,
    };
    command("spawn", { asset });
  };
  return (
    <>
      <div className="inspector-title">
        <span>Add an asset</span>
        <button
          className="icon-button"
          title="Close asset editor"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <form className="asset-form" onSubmit={submit}>
        <h2>Build the scenario</h2>
        <p>
          Spawn a platform from the content library. Positions use the local
          east / north / up frame.
        </p>
        <label>
          Platform type
          <select
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setPosition(defaults[world.definitions[e.target.value].domain]);
            }}
          >
            {definitions.map((d) => (
              <option value={d.id} key={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Callsign
          <input
            maxLength={64}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Affiliation
          <select
            value={team}
            onChange={(e) => setTeam(e.target.value as Team)}
          >
            <option value="blue">Friendly</option>
            <option value="red">Opposing</option>
            <option value="neutral">Neutral</option>
          </select>
        </label>
        <div className="position-inputs">
          {["East (m)", "North (m)", "Altitude / depth (m)"].map((label, i) => (
            <label key={label}>
              {label}
              <input
                type="number"
                required
                step="1"
                value={position[i]}
                onChange={(e) =>
                  setPosition(
                    (old) =>
                      old.map((v, j) =>
                        j === i ? Number(e.target.value) : v,
                      ) as Position,
                  )
                }
              />
            </label>
          ))}
        </div>
        <p className="muted-note">
          Ground and surface heights are snapped automatically. Use negative
          altitude underwater. Units must start in their own domain.
        </p>
        <label>
          Initial behaviour
          <select
            value={behaviour}
            onChange={(e) => setBehaviour(e.target.value)}
          >
            <option value="hold">Hold position</option>
            <option value="patrol">Local square patrol</option>
          </select>
        </label>
        <button type="submit" className="accent-button" disabled={!enabled}>
          <Plus size={14} />
          Add asset
        </button>
        <p className="muted-note">
          Use Export scenario to keep your changes. New platform types are
          ordinary JSON files in content/assets/.
        </p>
      </form>
    </>
  );
}
