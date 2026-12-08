import { unitSymbol } from "../scene/MilSymbol";
import { Plane, Ship, Truck, Waves } from "lucide-react";
import { TEAM_COLORS, type Asset, type Domain } from "../simulation/types";
const icons = { air: Plane, surface: Ship, subsurface: Waves, ground: Truck };
export function DomainIcon({
  domain,
  size = 16,
}: {
  domain: Domain;
  size?: number;
}) {
  const Icon = icons[domain];
  return <Icon size={size} strokeWidth={1.5} aria-hidden="true" />;
}

/** The same 2525-style frame the map draws for this asset. */
export function UnitIcon({
  asset,
  size = 16,
}: {
  asset: Pick<Asset, "type" | "domain" | "team">;
  size?: number;
}) {
  return (
    <span
      className="unit-icon"
      style={{
        width: size,
        height: size,
        color: `var(--team-${asset.team}, ${TEAM_COLORS[asset.team]})`,
      }}
      dangerouslySetInnerHTML={{
        __html: unitSymbol(asset.type, asset.domain, asset.team, ""),
      }}
    />
  );
}
