import { useEffect, useState } from "react";
import {
  Anchor,
  MapPin,
  PlaneLanding,
  PlaneTakeoff,
  Ship,
  Truck,
} from "lucide-react";
import type { Asset, Facility, World } from "../simulation/types";

type Command = (a: string, p?: Record<string, unknown>) => void;
const km = (a: number[], b: number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1]) / 1000;

/** Assets using a facility: parked, alongside or inbound. */
export function occupancy(world: World, facility: string) {
  return world.assets.filter((a) => a.base === facility).length;
}

/** Base, harbour and transport orders, plus a click-on-map move. */
export function LogisticsOrders({
  asset: a,
  world,
  enabled,
  command,
  onMove,
}: {
  asset: Asset;
  world: World;
  enabled: boolean;
  command: Command;
  onMove: () => void;
}) {
  const d = world.definitions[a.type];
  const length = d.dimensions[0];
  const rotary = (d as { dynamics?: { airframe?: string } }).dynamics
    ?.airframe === "rotary";
  const facilities = world.facilities ?? [];
  const byId = (id?: string | null) => facilities.find((f) => f.id === id);
  const base = byId(a.base);
  const parked = a.status === "landed" || a.status === "docked";
  const mobile = d.maxSpeed > 0;

  // Candidate bases, nearest first, that this platform fits.
  const fits = (f: Facility) =>
    a.domain === "air"
      ? f.kind === "airfield" || (f.kind === "heliport" && rotary)
      : (a.domain === "surface" || a.domain === "subsurface") &&
        f.kind === "port" &&
        f.depth >= d.clearance;
  const options = facilities
    .filter(fits)
    .map((f) => ({
      f,
      distance: km(a.position, f.position),
      used: occupancy(world, f.id),
      big: length > f.maxLength,
    }))
    .sort((x, y) => x.distance - y.distance)
    .slice(0, 40);
  const transports = world.assets
    .filter(
      (s) =>
        s.team === a.team && (world.definitions[s.type]?.cargo ?? 0) > 0,
    )
    .map((s) => ({ s, distance: km(a.position, s.position) }))
    .sort((x, y) => x.distance - y.distance);
  const [target, setTarget] = useState("");
  useEffect(() => setTarget(""), [a.id]);
  const firstOpen = options.find((o) => !o.big && o.used < o.f.slots);
  const choice =
    target ||
    (a.domain === "ground" ? transports[0]?.s.id : firstOpen?.f.id) ||
    "";

  const cargo = d.cargo ?? 0;
  const aboard = world.assets.filter((v) => v.carrier === a.id);
  const carrier = world.assets.find((s) => s.id === a.carrier);

  return (
    <div className="logistics-orders">
      {mobile && !parked && a.status !== "embarked" && (
        <button disabled={!enabled} onClick={onMove} title="Then click the map">
          <MapPin size={12} />
          Move to map point
        </button>
      )}
      {(a.domain === "air" ||
        a.domain === "surface" ||
        a.domain === "subsurface") &&
        mobile &&
        (parked ? (
          <div className="logistics-row">
            <span>
              {a.status === "landed" ? "On the ground at" : "Alongside at"}{" "}
              <b>{base?.name ?? a.base}</b>
            </span>
            <button
              disabled={!enabled}
              onClick={() =>
                command(a.domain === "air" ? "takeoff" : "undock", {
                  id: a.id,
                })
              }
            >
              {a.domain === "air" ? (
                <PlaneTakeoff size={12} />
              ) : (
                <Ship size={12} />
              )}
              {a.domain === "air" ? "Take off" : "Undock"}
            </button>
          </div>
        ) : (
          <>
            {base && (
              <p className="logistics-note">
                Inbound to <b>{base.name}</b>
              </p>
            )}
            <div className="logistics-row">
              <select
                aria-label={a.domain === "air" ? "Airfield" : "Harbour"}
                value={choice}
                onChange={(e) => setTarget(e.target.value)}
              >
                {options.map(({ f, distance, used, big }) => (
                  <option
                    key={f.id}
                    value={f.id}
                    disabled={big || used >= f.slots}
                  >
                    {f.name} · {f.class} · {distance.toFixed(0)} km ·{" "}
                    {big
                      ? `too small (≤ ${f.maxLength} m)`
                      : `${used}/${f.slots}`}
                  </option>
                ))}
              </select>
              <button
                disabled={!enabled || !choice}
                onClick={() =>
                  command(a.domain === "air" ? "land" : "dock", {
                    id: a.id,
                    facility: choice,
                  })
                }
              >
                {a.domain === "air" ? (
                  <PlaneLanding size={12} />
                ) : (
                  <Anchor size={12} />
                )}
                {a.domain === "air" ? "Land" : "Dock"}
              </button>
            </div>
          </>
        ))}
      {a.domain === "ground" &&
        mobile &&
        (a.status === "embarked" ? (
          <div className="logistics-row">
            <span>
              Aboard <b>{carrier?.name ?? a.carrier}</b>
            </span>
            <button
              disabled={!enabled}
              onClick={() => command("disembark", { id: a.id })}
            >
              <Truck size={12} />
              Disembark
            </button>
          </div>
        ) : transports.length ? (
          <div className="logistics-row">
            <select
              aria-label="Transport"
              value={choice}
              onChange={(e) => setTarget(e.target.value)}
            >
              {transports.map(({ s, distance }) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {distance.toFixed(1)} km ·{" "}
                  {world.assets.filter((v) => v.carrier === s.id).length}/
                  {world.definitions[s.type].cargo}
                </option>
              ))}
            </select>
            <button
              disabled={!enabled || !choice}
              onClick={() => command("embark", { id: a.id, carrier: choice })}
            >
              <Ship size={12} />
              Embark
            </button>
          </div>
        ) : (
          <p className="logistics-note">
            Ground units cross water only aboard a landing ship or a ferry.
          </p>
        ))}
      {cargo > 0 && (
        <div className="logistics-row">
          <span>
            Vehicles {aboard.length}/{cargo}
            {d.amphibious ? " · beach landing" : " · harbour only"}
          </span>
          <button
            disabled={!enabled || !aboard.length}
            onClick={() =>
              aboard.forEach((v) => command("disembark", { id: v.id }))
            }
          >
            <Truck size={12} />
            Unload all
          </button>
        </div>
      )}
    </div>
  );
}
