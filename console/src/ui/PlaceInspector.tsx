import { Section } from "./Section";
import { Compass, Crosshair, ExternalLink, Navigation, X } from "lucide-react";
import type { ReferencePlace, TerrainMetadata } from "../simulation/types";
import {
  AFFILIATION_NAMES,
  affiliation,
  siteKind,
} from "../simulation/RegionalPlaces";

export function PlaceInspector({
  place,
  terrain,
  following,
  onFocus,
  onFollow,
  onClose,
}: {
  place: ReferencePlace;
  terrain: TerrainMetadata;
  following: boolean;
  onFocus: () => void;
  onFollow: () => void;
  onClose: () => void;
}) {
  const source =
    place.sourceUrl && /^https?:\/\//.test(place.sourceUrl)
      ? place.sourceUrl
      : null;
  return (
    <>
      <div className="inspector-title">
        <span>Reference location</span>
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
            {place.kind?.replaceAll("-", " ") ?? "Geographic label"}
            {siteKind(place.kind) &&
              ` · ${AFFILIATION_NAMES[affiliation(place)]}`}
          </span>
        </div>
      </div>
      <div className="inspector-actions">
        <button className="accent-button" onClick={onFocus}>
          <Crosshair size={14} />
          Focus location <kbd>F</kbd>
        </button>
        <button onClick={onFollow} aria-pressed={following}>
          <Navigation size={13} />
          {following ? "Release anchor" : "Anchor camera"}
        </button>
      </div>
      <Section
        title={
          place.id?.startsWith("osm:")
            ? "Mapped reference point"
            : "Published reference point"
        }
      >
        {place.localName && <p>{place.localName}</p>}
        {place.geographic && (
          <p className="reference-coordinate">
            {place.geographic.latitude.toFixed(5)}° N<br />
            {place.geographic.longitude.toFixed(5)}° E
          </p>
        )}
        <p>{place.description ?? "Geographic annotation for this scenario."}</p>
        {source && (
          <a
            className="reference-source"
            href={source}
            target="_blank"
            rel="noopener noreferrer"
          >
            {place.sourceName ?? "View source"}
            <ExternalLink size={12} />
          </a>
        )}
        {place.relatedSourceUrl?.startsWith("https://ourairports.com/") && (
          <a
            className="reference-source"
            href={place.relatedSourceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {place.relatedSourceName ?? "Aerodrome source"}
            <ExternalLink size={12} />
          </a>
        )}
        {terrain.id === "taiwan-strait" && place.kind === "port" && (
          <p>
            {place.name === "Taichung Port" ? (
              <>
                Land follows the port-region boundary published in the 2025 port
                guide, clipped to the mapped coastline, plus the inner harbour
                basin. Offshore administrative waters are omitted.
                <a
                  className="reference-source"
                  href="https://tc.twport.com.tw/fapi/AttFile?id=3683&type=AttFile"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  TIPC port boundary · Appendix 1, page 25
                  <ExternalLink size={12} />
                </a>
              </>
            ) : (
              <>
                The highlight includes mapped harbour water and adjoining port
                terminals, cargo yards and quays. OpenStreetMap coverage may
                omit unmapped parcels and does not establish official property
                boundaries.
              </>
            )}
          </p>
        )}
      </Section>
      <Section title="Terrain and map scale">
        <p>
          {terrain.landSourceName ?? "Regional terrain"} · detail samples about{" "}
          {(
            terrain.landDetailSpacingMeters ?? terrain.sampleSpacingMeters
          ).toFixed(0)}{" "}
          m apart. Elevations and depths use their true vertical scale.
        </p>
        {place.sourceUrl && (
          <p>
            Markers retain published coordinates. Small islets and facility
            boundaries may be below the terrain resolution. Exercise units and
            affiliations are fictional.
          </p>
        )}
        {terrain.id === "taiwan-strait" && (
          <p>
            Mapped city buildings, streets and airfield layouts appear as you
            zoom closer. OpenStreetMap footprints retain their map positions.
            Tagged heights are used when available; heights inferred from levels
            and untagged buildings are estimates. Scenery does not add collision
            physics.
            <a
              className="reference-source"
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noopener noreferrer"
            >
              © OpenStreetMap contributors · ODbL
              <ExternalLink size={12} />
            </a>
          </p>
        )}
        {terrain.contourLevels && (
          <p>
            Contour elevations, metres: {terrain.contourLevels.join(", ")}.
            Negative values are seabed depths.
            {terrain.id === "taiwan-strait" &&
              " Depth contours are charted on the ocean surface; the seabed cutaway shows their actual depths. Detail increases as you zoom closer."}
          </p>
        )}
      </Section>
    </>
  );
}
