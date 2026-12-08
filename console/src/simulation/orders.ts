import type { Asset, Facility, Position, World } from "./types";

export type Target =
  | { kind: "point"; east: number; north: number }
  | { kind: "place"; id: string; name: string; position: Position }
  | { kind: "asset"; id: string };
export type Order = [action: string, fields: Record<string, unknown>];
/** One entry in the right-click menu; `disabled` says why it cannot be done. */
export type Choice = { label: string; orders: Order[]; disabled?: string };

/** A map click this close to a usable base counts as the base. */
const SNAP = 2000;

/**
 * RTS right-click for a selected asset: the choices at a target, each as
 * server commands. Open map is a single move (aircraft orbit there); places,
 * bases and other assets offer land / dock / embark beside the move.
 * Parked or carried units leave first.
 */
export function orderChoices(
  world: World,
  a: Asset,
  target: Target,
): { title: string; choices: Choice[] } {
  const d = world.definitions[a.type];
  if (!d || d.maxSpeed <= 0) return { title: a.name, choices: [] };
  const id = a.id;
  const air = a.domain === "air",
    vessel = a.domain === "surface" || a.domain === "subsurface";
  const leave: Order[] =
    a.status === "landed"
      ? [["takeoff", { id }]]
      : a.status === "docked"
        ? [["undock", { id }]]
        : a.status === "embarked"
          ? [["disembark", { id }]]
          : [];
  /** Go to a point; aircraft orbit there. `what` names it ("here", a place). */
  const move = (what: string, east: number, north: number): Choice => ({
    label: air ? `Orbit ${what === "here" ? "here" : `over ${what}`}` : `Move ${what === "here" ? "here" : `to ${what}`}`,
    orders: [
      ...leave,
      [
        "route",
        {
          id,
          points: [
            [
              east,
              north,
              air
                ? a.status === "landed"
                  ? a.position[2] + 500
                  : a.position[2]
                : a.domain === "subsurface"
                  ? a.position[2]
                  : 0,
            ],
          ],
          loop: false,
        },
      ],
    ],
  });
  const usable = (f: Facility) =>
    air ? f.kind !== "port" : vessel && f.kind === "port";

  if (target.kind === "point") {
    const { east, north } = target;
    const off = (p: Position) => Math.hypot(p[0] - east, p[1] - north);
    const near = world.facilities
      ?.filter((f) => usable(f) && off(f.position) < SNAP)
      .sort((f, g) => off(f.position) - off(g.position))[0];
    if (!near)
      return { title: "Map point", choices: [move("here", east, north)] };
    target = {
      kind: "place",
      id: near.id,
      name: near.name,
      position: near.position,
    };
  }
  if (target.kind === "asset") {
    const other = target.id;
    const s = world.assets.find((x) => x.id === other);
    if (!s) return { title: "", choices: [] };
    const choices: Choice[] = [];
    const cargo = world.definitions[s.type]?.cargo ?? 0;
    if (a.domain === "ground" && cargo > 0 && s.team === a.team) {
      const used = world.assets.filter((v) => v.carrier === s.id).length;
      choices.push({
        label: `Embark on ${s.name}`,
        orders: [...leave, ["embark", { id, carrier: s.id }]],
        disabled:
          a.carrier === s.id
            ? "Already aboard"
            : used >= cargo
              ? `Full (${used}/${cargo})`
              : undefined,
      });
    }
    // A vehicle cannot drive to a ship or aircraft.
    if (a.domain !== "ground" || s.domain === "ground")
      choices.push(move(s.name, s.position[0], s.position[1]));
    return { title: s.name, choices };
  }

  const place = target;
  const choices: Choice[] = [];
  const f = world.facilities?.find((x) => x.id === place.id);
  if (f && usable(f)) {
    const length = d.dimensions[0];
    const used = world.assets.filter(
      (x) => x.base === f.id && x.id !== id,
    ).length;
    const rotary =
      (d as { dynamics?: { airframe?: string } }).dynamics?.airframe ===
      "rotary";
    const disabled =
      a.base === f.id && (a.status === "landed" || a.status === "docked")
        ? "Already here"
        : air && f.kind === "heliport" && !rotary
          ? "No runway: helicopters only"
          : length > f.maxLength
            ? `Too small: takes up to ${f.maxLength} m`
            : vessel && f.depth < d.clearance
              ? `Too shallow: ${f.depth.toFixed(0)} m`
              : used >= f.slots
                ? `Full (${used}/${f.slots})`
                : undefined;
    choices.push({
      label: `${air ? "Land at" : "Dock at"} ${f.name}`,
      orders: [...leave, [air ? "land" : "dock", { id, facility: f.id }]],
      disabled,
    });
  }
  choices.push(move(place.name, place.position[0], place.position[1]));
  return { title: place.name, choices };
}
