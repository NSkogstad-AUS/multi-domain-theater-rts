import { Crosshair, Grid3x3, X } from "lucide-react";
import { Section } from "./Section";
import type { GridCell } from "../scene/WeatherGrid";

/** Inspector for a selected 25 km map-grid square and its weather. */
export function CellInspector({
  cell,
  onFocus,
  onClose,
}: {
  cell: GridCell;
  onFocus: () => void;
  onClose: () => void;
}) {
  const v = cell.values;
  const sea = cell.elevation < 0;
  const row = (label: string, value: string | false | null) =>
    value && (
      <div key={label}>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </div>
    );
  const has = (...k: string[]) => k.every((key) => v[key] != null);
  return (
    <>
      <div className="inspector-title">
        <span>Grid square</span>
        <button
          className="icon-button"
          title="Clear selection (Esc or right-click)"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      <div className="asset-identity">
        <Grid3x3 size={27} />
        <div>
          <h2>
            {cell.latitude.toFixed(2)}° N {cell.longitude.toFixed(2)}° E
          </h2>
          <span className="asset-id">
            Square {cell.east}, {cell.north} ·{" "}
            {sea
              ? `${Math.round(-cell.elevation)} m deep`
              : `${Math.round(cell.elevation)} m elevation`}
          </span>
        </div>
      </div>
      <div className="inspector-actions">
        <button className="accent-button" onClick={onFocus}>
          <Crosshair size={14} />
          Focus square <kbd>F</kbd>
        </button>
      </div>
      <Section title="Weather">
        <dl className="data-list">
          {row(
            "Wind",
            has("windSpeed", "windFrom") &&
              `${v.windSpeed} m/s from ${v.windFrom}°`,
          )}
          {row("Gusts", has("windGusts") && `${v.windGusts} m/s`)}
          {row("Cloud cover", has("cloudCover") && `${v.cloudCover}%`)}
          {row(
            "Low / mid / high",
            has("lowCloudCover", "midCloudCover", "highCloudCover") &&
              `${v.lowCloudCover}% / ${v.midCloudCover}% / ${v.highCloudCover}%`,
          )}
        </dl>
      </Section>
      {sea && (
        <Section title="Sea">
          <dl className="data-list">
            {row(
              "Waves",
              has("waveHeight") &&
                `${v.waveHeight} m${has("wavePeriod") ? ` · ${v.wavePeriod} s` : ""}${has("waveFrom") ? ` from ${v.waveFrom}°` : ""}`,
            )}
            {row(
              "Current",
              has("currentSpeed", "currentToward") &&
                `${v.currentSpeed} m/s toward ${v.currentToward}°`,
            )}
            {row(
              "Surface temp.",
              has("seaSurfaceTemperature") && `${v.seaSurfaceTemperature} °C`,
            )}
          </dl>
        </Section>
      )}
      <Section title="Source">
        <p>
          {cell.local
            ? `Hourly values for this 25 km square, now showing ${cell.time}. Vehicles feel them blended between neighbouring squares and hours.`
            : `No data for this square; showing theater-wide values${cell.time ? ` from ${cell.time}` : ""}.`}{" "}
          Open-Meteo: ECMWF ERA5 reanalysis and marine wave and current models.
        </p>
      </Section>
    </>
  );
}
