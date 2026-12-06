import { Plane, Ship, Truck, Waves } from "lucide-react";
import type { Domain } from "../simulation/types";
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
