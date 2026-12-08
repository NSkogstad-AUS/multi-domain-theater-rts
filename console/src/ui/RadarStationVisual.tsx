import { useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import type { ReferencePlace } from "../simulation/types";
import type { RadarPreview } from "../simulation/RadarVisuals";
import { RADAR_STATUS_LABELS } from "../simulation/RadarReferences";

/** A range at a glance: big number, what it is, how sure we are. */
export function CoverageCard({
  title,
  range,
  confidence,
  tone,
  facts,
  children,
}: {
  title: ReactNode;
  range: number;
  confidence: string;
  /** "assumed" reads as a caution, "reported" as sourced. */
  tone: "assumed" | "reported";
  facts: string[];
  children?: ReactNode;
}) {
  return (
    <section className="coverage-card">
      <div className="coverage-head">
        <span className="coverage-title">{title}</span>
        <span className={`confidence-chip ${tone}`}>{confidence}</span>
      </div>
      <div className="coverage-range">
        <strong>{Math.round(range / 1000).toLocaleString()}</strong>
        <span>km range</span>
      </div>
      <ul className="coverage-facts">
        {facts.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      {children}
    </section>
  );
}

/** Radar coverage for a station: model, range, photo and the map toggle. */
export function RadarStationVisual({
  place,
  preview,
  shown,
  onModel,
  onShown,
}: {
  place: ReferencePlace;
  preview: RadarPreview | null;
  shown: boolean;
  onModel: (id: string) => void;
  onShown: (shown: boolean) => void;
}) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const reports = place.radar?.models ?? [];
  const report = reports.find((m) => m.id === preview?.id);
  if (!preview) return null;
  const photo =
    preview.photo && failedPhoto !== preview.photo.src ? preview.photo : null;
  return (
    <CoverageCard
      title={
        reports.length > 1 ? (
          <select
            aria-label="Reported radar model"
            value={preview.id}
            onChange={(e) => onModel(e.target.value)}
          >
            {reports.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        ) : preview.assumed ? (
          "Unknown model"
        ) : (
          preview.name
        )
      }
      range={preview.range}
      tone={preview.assumed ? "assumed" : "reported"}
      confidence={
        preview.assumed
          ? "Assumed"
          : report
            ? `${RADAR_STATUS_LABELS[report.status]} · ${report.date}`
            : "Reported"
      }
      facts={[
        preview.rotating
          ? "Rotating antenna · dome and sweep"
          : "Fixed array · ground footprint only",
        "Terrain-masked · 30 m antenna",
      ]}
    >
      {photo && (
        <figure className="coverage-photo">
          <img
            src={photo.src}
            alt={photo.caption}
            onError={() => setFailedPhoto(photo.src)}
          />
          <figcaption>
            <a href={photo.source} target="_blank" rel="noopener noreferrer">
              {photo.author}
            </a>{" "}
            ·{" "}
            <a
              href={photo.licenseUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {photo.license}
            </a>
          </figcaption>
        </figure>
      )}
      <label className="switch-row">
        <span>Show on map</span>
        <input
          type="checkbox"
          role="switch"
          checked={shown}
          onChange={(e) => onShown(e.target.checked)}
        />
      </label>
    </CoverageCard>
  );
}

/** An external source link. */
export function SourceLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      className="reference-source"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
      <ExternalLink size={11} />
    </a>
  );
}
