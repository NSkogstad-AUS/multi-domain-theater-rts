import { Radar } from "lucide-react";
import type { radarModelGroups } from "../simulation/RadarReferences";

/** A list of published designations, with dated reports behind each result. */
export function RadarModelCatalogue({
  groups,
  onFind,
}: {
  groups: ReturnType<typeof radarModelGroups>;
  onFind: (query: string) => void;
}) {
  if (!groups.length) return null;
  return (
    <details className="domain-group radar-model-catalogue">
      <summary className="domain-heading">
        <Radar size={13} />
        <span>Taiwan radar models</span>
        <span>{groups.length}</span>
      </summary>
      <p className="radar-catalogue-note">
        Published designations with dated station reports. Select a model to
        find its references.
      </p>
      {groups.map(({ model, stations }) => (
        <div className="unit-row" key={model.id}>
          <button
            className="unit-main"
            onClick={() => onFind(model.aliases[0] ?? model.name)}
            aria-label={`Find station reports for ${model.name}`}
          >
            <span className="unit-symbol">
              <Radar size={16} />
            </span>
            <span className="unit-copy">
              <strong>{model.name}</strong>
              <span>
                {stations.length} station{" "}
                {stations.length === 1 ? "reference" : "references"}
              </span>
            </span>
          </button>
        </div>
      ))}
    </details>
  );
}
