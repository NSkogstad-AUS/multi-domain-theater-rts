import { Section } from "./Section";
import { Compass, Crosshair, Navigation, X } from "lucide-react";
import type {
  Facility,
  ReferencePlace,
  TerrainMetadata,
} from "../simulation/types";
import type { threat as threatOf } from "../scene/MilSymbol";
import { RADAR_STATUS_LABELS } from "../simulation/RadarReferences";
import {
  CoverageCard,
  RadarStationVisual,
  SourceLink,
} from "./RadarStationVisual";
import {
  RADAR_RANGE_SOURCE,
  type RadarPreview,
} from "../simulation/RadarVisuals";
import {
  AFFILIATION_NAMES,
  affiliation,
  siteKind,
} from "../simulation/RegionalPlaces";

const http = (url?: string) =>
  url && /^https?:\/\//.test(url) ? url : undefined;

/**
 * A reference place: what it is, its coverage or capacity at a glance, and
 * where it is. Provenance and caveats live in a collapsed "Details & sources".
 */
export function PlaceInspector({
  place,
  terrain,
  threat,
  facility,
  radarPreview,
  radarPreviewShown,
  onRadarModel,
  onRadarPreviewShown,
  following,
  onFocus,
  onFollow,
  onClose,
}: {
  place: ReferencePlace;
  terrain: TerrainMetadata;
  /** The envelope drawn for a hostile site, if it is a threat. */
  threat?: ReturnType<typeof threatOf>;
  /** This place as a base, with assets using it. */
  facility?: { facility: Facility; used: number } | null;
  radarPreview: RadarPreview | null;
  radarPreviewShown: boolean;
  onRadarModel: (id: string) => void;
  onRadarPreviewShown: (shown: boolean) => void;
  following: boolean;
  onFocus: () => void;
  onFollow: () => void;
  onClose: () => void;
}) {
  const radar = place.radar;
  const source = http(place.sourceUrl);
  const kind = place.kind?.replaceAll("-", " ") ?? "Place";
  return (
    <>
      <div className="inspector-title">
        <span>{kind[0].toUpperCase() + kind.slice(1)}</span>
        <button
          className="icon-button"
          title="Close inspector"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <div className="asset-identity">
        <Compass size={27} />
        <div>
          <h2>{place.name}</h2>
          <span className="asset-id">
            {[
              place.localName !== place.name && place.localName,
              siteKind(place.kind) && AFFILIATION_NAMES[affiliation(place)],
            ]
              .filter(Boolean)
              .join(" · ") || kind}
          </span>
        </div>
      </div>
      <div className="inspector-actions">
        <button className="accent-button" onClick={onFocus}>
          <Crosshair size={14} />
          Focus <kbd>F</kbd>
        </button>
        <button onClick={onFollow} aria-pressed={following}>
          <Navigation size={13} />
          {following ? "Release" : "Follow"}
        </button>
      </div>

      {radar && (
        <div className="inspector-section">
          <RadarStationVisual
            key={place.id ?? place.name}
            place={place}
            preview={radarPreview}
            shown={radarPreviewShown}
            onModel={onRadarModel}
            onShown={onRadarPreviewShown}
          />
        </div>
      )}

      {threat && (
        <div className="inspector-section">
          <CoverageCard
            title={threat.system.name}
            range={threat.system.range}
            tone={threat.assigned ? "reported" : "assumed"}
            confidence={threat.assigned ? "Assigned" : "Assumed class"}
            facts={[
              threat.system.role,
              threat.kind === "radar"
                ? "Ring = maximum dome extent"
                : "Ring = published missile range",
            ]}
          />
        </div>
      )}

      {facility && (
        <Section title="Base capacity">
          <dl className="data-list">
            <div>
              <dt>
                {facility.facility.kind === "port" ? "Berths" : "Parking"}
              </dt>
              <dd>
                {facility.used} / {facility.facility.slots} in use
              </dd>
            </div>
            <div>
              <dt>
                Longest{" "}
                {facility.facility.kind === "port" ? "vessel" : "aircraft"}
              </dt>
              <dd>{facility.facility.maxLength} m</dd>
            </div>
            <div>
              <dt>Class</dt>
              <dd>
                {facility.facility.kind === "heliport"
                  ? "Helicopters only"
                  : facility.facility.class}
              </dd>
            </div>
          </dl>
        </Section>
      )}

      {radar && radar.models.length > 0 && (
        <Section title="Reported models">
          <ul className="model-list">
            {radar.models.map((m) => (
              <li key={m.id}>
                <strong>{m.name}</strong>
                <span>
                  {RADAR_STATUS_LABELS[m.status]} · {m.date}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Location">
        {place.geographic && (
          <p className="reference-coordinate">
            {place.geographic.latitude.toFixed(4)}° N,{" "}
            {place.geographic.longitude.toFixed(4)}° E
          </p>
        )}
        {source && (
          <SourceLink href={source}>{place.sourceName ?? "Source"}</SourceLink>
        )}
      </Section>

      <Section title="Details & sources">
        <div className="details-text">
          {place.description && <p>{place.description}</p>}
          {radarPreview && (
            <p>
              {radarPreview.assumed
                ? "The station's equipment is unknown, so a generic 300 km planning range is shown."
                : "The range previews a dated source claim; it does not confirm current equipment."}{" "}
              Geometry uses a nominal 30 m antenna and standard refraction; the
              sweep is illustrative, not measured coverage.
            </p>
          )}
          {radar?.placementNote && <p>{radar.placementNote}</p>}
          {radar?.note && <p>{radar.note}</p>}
          {radar?.models.some((m) => m.status === "conflicting") && (
            <p>Sources disagree; alternatives are not all installed.</p>
          )}
          {radar?.models.map(
            (m) =>
              (m.modelNote || m.note) && (
                <p key={m.id}>
                  <strong>{m.name}:</strong> {m.modelNote} {m.note}
                </p>
              ),
          )}
          {threat && (
            <p>
              {threat.assigned
                ? "Assigned for this exercise in threats.json."
                : "Generic class chosen from the site's name, not a claim about what is deployed. Assign one in threats.json to override."}{" "}
              {threat.system.reported}
            </p>
          )}
          {facility && (
            <p>Capacity is a game rule from the place type, not published.</p>
          )}
          {terrain.id === "taiwan-strait" && place.kind === "port" && (
            <p>
              {place.name === "Taichung Port"
                ? "Highlight follows the 2025 port-guide boundary, clipped to the coastline."
                : "Highlight covers mapped harbour water and port land; not an official boundary."}
            </p>
          )}
        </div>
        <div className="details-links">
          {http(place.relatedSourceUrl) && (
            <SourceLink href={place.relatedSourceUrl!}>
              {place.relatedSourceName ?? "Aerodrome source"}
            </SourceLink>
          )}
          {radar?.sources.map((s) => (
            <SourceLink key={s.url} href={s.url}>
              {s.name}
            </SourceLink>
          ))}
          {radar?.models.flatMap((m) =>
            m.sources.map((s) => (
              <SourceLink key={`${m.id}${s.url}`} href={s.url}>
                {s.name}
              </SourceLink>
            )),
          )}
          {radarPreview && !radarPreview.assumed && (
            <SourceLink href={RADAR_RANGE_SOURCE.url}>
              {RADAR_RANGE_SOURCE.name}
            </SourceLink>
          )}
          {threat?.system.sources
            .filter((s) => /^https:\/\//.test(s.url))
            .map((s) => (
              <SourceLink key={s.url} href={s.url}>
                {s.name}
              </SourceLink>
            ))}
          {terrain.id === "taiwan-strait" && place.name === "Taichung Port" && (
            <SourceLink href="https://tc.twport.com.tw/fapi/AttFile?id=3683&type=AttFile">
              TIPC port boundary · Appendix 1
            </SourceLink>
          )}
        </div>
      </Section>
    </>
  );
}
