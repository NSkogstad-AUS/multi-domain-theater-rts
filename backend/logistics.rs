//! Bases and transport. Airfields, heliports and harbours come from the
//! terrain pack's places.json; their sizes and capacities are rule-based game
//! assumptions from the place kind and name, not published figures.
//!
//! Orders: aircraft `land` at a facility and `takeoff`; vessels `dock` at a
//! harbour long and deep enough for them and `undock`; ground units cross
//! water only aboard a transport (`embark` / `disembark`).
use crate::world::{Domain, Entity, Position, Terrain, World};
use anyhow::{bail, ensure, Context, Result};
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facility {
    /// The places.json id, so the console can match its place marker.
    pub id: String,
    pub name: String,
    /// "airfield" (runway), "heliport" (rotary only) or "port".
    pub kind: &'static str,
    pub class: &'static str,
    /// Airfields: the ground point. Ports: the berth, in mapped water.
    pub position: Position,
    /// Aircraft parking or vessel berths.
    pub slots: usize,
    /// Longest aircraft or vessel accepted, metres.
    pub max_length: f64,
    /// Ports: modelled water depth at the berth, metres.
    pub depth: f64,
}

/// (kind, class, slots, longest platform in m) for a place, if it is a base.
fn classify(kind: &str, name: &str) -> Option<(&'static str, &'static str, usize, f64)> {
    let has = |words: &[&str]| words.iter().any(|w| name.contains(w));
    Some(match kind {
        "airbase" => ("airfield", "Air base", 36, 80.),
        "airport" if has(&["International", "國際", "国际"]) => {
            ("airfield", "International airport", 30, 80.)
        }
        "airport" => ("airfield", "Regional airfield", 8, 45.),
        "heliport" => ("heliport", "Heliport", 2, 25.),
        "naval-base" => ("port", "Naval base", 12, 350.),
        "port" if has(&["遊艇", "游艇", "Yacht", "Marina", "風帆"]) => {
            ("port", "Marina", 6, 30.)
        }
        "port" if has(&["漁", "渔", "Fish"]) => ("port", "Fishing harbour", 6, 60.),
        "port" if has(&["渡", "Pier", "Wharf", "船澳", "觀光", "救", "Terminal Corp"]) => {
            ("port", "Pier", 2, 80.)
        }
        "port"
            if has(&[
                "Port of", "商港", "International", "國際", "国际", "Container", "集装箱",
                "貨櫃", "櫃", "Terminal", "港区", "專用港", "厦门港",
            ]) =>
        {
            ("port", "Commercial port", 16, 400.)
        }
        "port" => ("port", "Harbour", 6, 180.),
        _ => return None,
    })
}

const BERTH_DEPTH: f64 = 15.; // m; the DEM does not resolve harbour basins
const BERTH_SEARCH: f64 = 6000.; // m from the place point

/// Nearest mapped water at least BERTH_DEPTH deep: the deepest point on the
/// first 250 m ring that has any.
fn berth(t: &Terrain, p: Position) -> Option<(Position, f64)> {
    let mut r = 0.;
    while r <= BERTH_SEARCH {
        let steps = ((std::f64::consts::TAU * r / 250.).ceil() as usize).max(1);
        let best = (0..steps)
            .map(|i| {
                let a = std::f64::consts::TAU * i as f64 / steps as f64;
                [p[0] + r * a.sin(), p[1] + r * a.cos(), 0.]
            })
            .filter(|q| t.contains(*q))
            .map(|q| (q, -t.sample(q)))
            .filter(|(_, depth)| *depth >= BERTH_DEPTH)
            .max_by(|a, b| a.1.total_cmp(&b.1));
        if best.is_some() {
            return best;
        }
        r += 250.;
    }
    None
}

/// Facilities from `<terrain folder>/places.json`; none if the pack has no file.
pub fn load(t: &Terrain) -> Result<Vec<Facility>> {
    let path = t.folder.join("places.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let pack: Value = serde_json::from_slice(&std::fs::read(&path)?)
        .with_context(|| format!("Invalid {}", path.display()))?;
    let columns: Vec<&str> = pack["columns"]
        .as_array()
        .context("places.json needs columns")?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let col = |k: &str| columns.iter().position(|c| *c == k).context("places.json column missing");
    let (id, kind, name, lat, lon, alt, local) = (
        col("id")?,
        col("kind")?,
        col("name")?,
        col("latitude")?,
        col("longitude")?,
        col("altitude")?,
        col("localName")?,
    );
    let (clat, clon) = (
        t.metadata["center"]["latitude"].as_f64().context("Terrain center")?,
        t.metadata["center"]["longitude"].as_f64().context("Terrain center")?,
    );
    let mut out = Vec::new();
    for r in pack["records"].as_array().context("places.json needs records")? {
        let text = |i: usize| r[i].as_str().unwrap_or("");
        let full = format!("{} {}", text(name), text(local));
        let Some((kind, class, slots, max_length)) = classify(text(kind), &full) else {
            continue;
        };
        let (Some(la), Some(lo)) = (r[lat].as_f64(), r[lon].as_f64()) else {
            continue;
        };
        let ground = [
            (lo - clon) * 111320. * clat.to_radians().cos(),
            (la - clat) * 111320.,
            0.,
        ];
        if !t.contains(ground) {
            continue;
        }
        let (position, depth) = if kind == "port" {
            // Inland marinas and lakes have no sea berth: not usable by ships.
            let Some(b) = berth(t, ground) else { continue };
            b
        } else {
            let z = r[alt].as_f64().unwrap_or(0.).max(t.sample(ground)).max(0.);
            ([ground[0], ground[1], z], 0.)
        };
        out.push(Facility {
            id: text(id).into(),
            name: text(name).into(),
            kind,
            class,
            position,
            slots,
            max_length,
            depth,
        });
    }
    Ok(out)
}

// ponytail: touchdown is a snap once inside the holding orbit (fixed wing
// orbits ~2.5 km out); add an approach and rollout if landings need to be seen.
const LAND_RADIUS: f64 = 5000.;
const DOCK_RADIUS: f64 = 400.;
const PORT_REACH: f64 = 8000.; // m: vehicles board or land this far from a docked ship
const BEACH_REACH: f64 = 3000.; // m: amphibious ships, from the beach
const REFUEL: f64 = 100. / 1800.; // %/s: empty to full in 30 minutes

fn flat(a: Position, b: Position) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}
fn land(t: &Terrain, p: Position) -> bool {
    let f = t.sample(p);
    t.contains(p) && f >= 0. && !(t.zero_is_no_data && f == 0.)
}
/// Nearest land within `reach` of `p`, on 250 m rings.
fn shore(t: &Terrain, p: Position, reach: f64) -> Option<Position> {
    let mut r = 0.;
    while r <= reach {
        let steps = ((std::f64::consts::TAU * r / 250.).ceil() as usize).max(1);
        for i in 0..steps {
            let a = std::f64::consts::TAU * i as f64 / steps as f64;
            let q = [p[0] + r * a.sin(), p[1] + r * a.cos(), 0.];
            if land(t, q) {
                return Some([q[0], q[1], t.sample(q) + 1.5]);
            }
        }
        r += 250.;
    }
    None
}
fn stop(e: &mut Entity, status: &'static str) {
    e.status = status;
    e.speed = 0.;
    e.velocity = [0.; 3];
    e.pitch = 0.;
    e.roll = 0.;
    e.throttle = 0.;
    e.gamma = 0.;
    e.yaw_rate = 0.;
    e.control = 0.;
    e.route.clear();
    e.road_path = std::sync::Arc::new(Vec::new());
    e.road_stops = std::sync::Arc::new(Vec::new());
    e.road_cursor = 0;
    e.road_loop_start = 0;
    e.waypoint = 0;
    e.holding = true;
    e.anchor = Some(e.position);
}
fn head_for(e: &mut Entity, base: &Facility, z: f64) {
    e.base = Some(base.id.clone());
    e.route = vec![[base.position[0], base.position[1], z]];
    e.waypoint = 0;
    e.r#loop = false;
    e.holding = false;
    e.anchor = None;
    e.status = "inbound";
}
/// Aircraft or vessels at, or heading for, a facility.
fn using(w: &World, facility: &str, except: &str) -> usize {
    w.entities
        .iter()
        .filter(|e| e.id != except && e.base.as_deref() == Some(facility))
        .count()
}
fn cargo(w: &World, carrier: &str) -> usize {
    w.entities
        .iter()
        .filter(|e| e.carrier.as_deref() == Some(carrier))
        .count()
}

/// Reject plain movement orders that a base or transport state forbids.
pub fn guard(e: &Entity, action: &str) -> Result<()> {
    if action == "speed" {
        return Ok(());
    }
    match e.status {
        "landed" => bail!("{} is on the ground: order a take-off first", e.name),
        "docked" => bail!("{} is alongside: undock first", e.name),
        "embarked" if action != "remove" => {
            bail!("{} is aboard a transport: disembark first", e.name)
        }
        _ => Ok(()),
    }
}

pub fn command(w: &mut World, action: &str, c: &Value) -> Result<String> {
    let id = c["id"].as_str().context("Asset ID is required")?;
    let i = w
        .entities
        .iter()
        .position(|e| e.id == id)
        .context("Unknown asset")?;
    let t = w.terrain.clone().context("Load a scenario first")?;
    let e = &w.entities[i];
    let length = e.model.length();
    match action {
        "land" | "dock" => {
            let fid = c["facility"].as_str().context("Facility is required")?;
            let f = w
                .facilities
                .iter()
                .find(|f| f.id == fid)
                .context("Unknown facility")?
                .clone();
            if action == "land" {
                ensure!(e.domain == Domain::Air, "Only aircraft land at airfields");
                ensure!(
                    f.kind == "airfield" || (f.kind == "heliport" && e.model.rotary()),
                    "{} has no runway: only helicopters can land there",
                    f.name
                );
            } else {
                ensure!(
                    matches!(e.domain, Domain::Surface | Domain::Subsurface),
                    "Only vessels dock at harbours"
                );
                ensure!(f.kind == "port", "{} is not a harbour", f.name);
                ensure!(
                    f.depth >= e.model.clearance,
                    "{} is too shallow for {} ({:.0} m modelled, {:.0} m needed)",
                    f.name,
                    e.name,
                    f.depth,
                    e.model.clearance
                );
            }
            ensure!(
                !["landed", "docked", "embarked"].contains(&e.status),
                "{} must be under way first",
                e.name
            );
            ensure!(
                length <= f.max_length,
                "{} ({:.0} m) is too large for {} ({}, up to {:.0} m)",
                e.name,
                length,
                f.name,
                f.class,
                f.max_length
            );
            ensure!(
                using(w, &f.id, id) < f.slots,
                "{} is full ({} of {} {})",
                f.name,
                f.slots,
                f.slots,
                if action == "land" { "parking slots" } else { "berths" }
            );
            let e = &mut w.entities[i];
            let z = if action == "land" {
                f.position[2] + e.model.clearance.max(300.)
            } else {
                0.
            };
            head_for(e, &f, z);
            Ok(format!("{} inbound to {}", e.name, f.name))
        }
        "takeoff" | "undock" => {
            ensure!(
                e.status == if action == "takeoff" { "landed" } else { "docked" },
                "{} is not {}",
                e.name,
                if action == "takeoff" { "on the ground" } else { "alongside" }
            );
            if action == "takeoff" {
                let p = w.entities[i].position;
                let gust = match &w.weather {
                    Some(x) => x.at(&w.environment, p, w.time()).gust,
                    None => w.environment.gust,
                };
                // ponytail: one gust limit per airframe class, not per type or runway heading.
                let limit = if w.entities[i].model.rotary() { 23. } else { 30. };
                ensure!(
                    gust <= limit,
                    "{} cannot take off: gusts {gust:.0} m/s exceed its {limit:.0} m/s limit",
                    w.entities[i].name
                );
            }
            let e = &mut w.entities[i];
            let name = e.base.take().unwrap_or_default();
            e.status = "holding";
            if action == "takeoff" {
                // ponytail: instant rotation to a 300 m climb-out; no ground roll or runway heading.
                let floor = t.sample(e.position).max(0.);
                e.position[2] = floor + e.model.clearance.max(300.);
                e.anchor = Some(e.position);
                if !e.model.rotary() {
                    e.speed = e.cruise_speed;
                }
            }
            Ok(format!("{} departed {name}", e.name))
        }
        "embark" => {
            let cid = c["carrier"].as_str().context("Carrier is required")?;
            let k = w
                .entities
                .iter()
                .position(|x| x.id == cid)
                .context("Unknown carrier")?;
            let (v, s) = (&w.entities[i], &w.entities[k]);
            ensure!(v.domain == Domain::Ground, "Only ground units embark");
            ensure!(v.model.max_speed > 0., "{} is a fixed site", v.name);
            ensure!(v.status != "embarked", "{} is already aboard", v.name);
            ensure!(s.model.cargo > 0, "{} carries no vehicles", s.name);
            ensure!(s.team == v.team, "{} belongs to another side", s.name);
            ensure!(
                cargo(w, cid) < s.model.cargo,
                "{} is full ({} vehicles)",
                s.name,
                s.model.cargo
            );
            let reach = reach(s)?;
            ensure!(
                flat(v.position, s.position) <= reach,
                "{} must be within {:.0} km of {}",
                v.name,
                reach / 1000.,
                s.name
            );
            let v = &mut w.entities[i];
            stop(v, "embarked");
            v.carrier = Some(cid.into());
            Ok(format!("{} embarked on {cid}", v.name))
        }
        "disembark" => {
            ensure!(e.status == "embarked", "{} is not aboard a transport", e.name);
            let cid = e.carrier.clone().unwrap_or_default();
            let s = w
                .entities
                .iter()
                .find(|x| x.id == cid)
                .context("Transport is missing")?;
            let at = shore(&t, s.position, reach(s)?)
                .with_context(|| format!("No land within reach of {}", s.name))?;
            let v = &mut w.entities[i];
            v.carrier = None;
            v.position = at;
            stop(v, "holding");
            Ok(format!("{} landed ashore from {cid}", v.name))
        }
        _ => bail!("Unknown command"),
    }
}
/// How far from a stopped transport vehicles can board or land.
fn reach(s: &Entity) -> Result<f64> {
    ensure!(s.speed < 1., "{} must stop first", s.name);
    if s.status == "docked" {
        Ok(PORT_REACH)
    } else if s.model.amphibious {
        Ok(BEACH_REACH)
    } else {
        bail!("{} is not a landing ship: dock it at a harbour first", s.name)
    }
}

/// Arrivals, refuelling and carried vehicles. Runs after navigation.
pub fn system(w: &mut World, dt: f64) {
    let mut events = Vec::new();
    let mut changed = false;
    for k in 0..w.entities.len() {
        let e = &w.entities[k];
        // Dynamics rewrite status each tick: a base without a parked state is inbound.
        if e.base.is_some() && !matches!(e.status, "landed" | "docked") {
            let Some(f) = w.facilities.iter().find(|f| Some(&f.id) == e.base.as_ref()) else {
                continue;
            };
            let (air, at) = (e.domain == Domain::Air, f.position);
            if flat(e.position, at) > if air { LAND_RADIUS } else { DOCK_RADIUS } {
                continue;
            }
            let name = f.name.clone();
            let e = &mut w.entities[k];
            e.position = if air { [at[0], at[1], at[2] + 1.] } else { [at[0], at[1], e.position[2].max(-5.)] };
            stop(e, if air { "landed" } else { "docked" });
            events.push(format!("{} {} at {name}", e.name, if air { "landed" } else { "docked" }));
            changed = true;
        } else if matches!(e.status, "landed" | "docked") {
            let e = &mut w.entities[k];
            e.fuel = (e.fuel + REFUEL * dt).min(100.);
        }
    }
    // Vehicles ride with their transport; lost with it if it is removed.
    let mut lost = Vec::new();
    for k in 0..w.entities.len() {
        let Some(cid) = w.entities[k].carrier.clone() else { continue };
        match w.entities.iter().find(|x| x.id == cid) {
            Some(s) => {
                let (p, h, v, u) = (s.position, s.heading, s.velocity, s.speed);
                let e = &mut w.entities[k];
                e.position = [p[0], p[1], p[2] + 4.];
                (e.heading, e.velocity, e.speed) = (h, v, u);
            }
            None => lost.push(k),
        }
    }
    for k in lost.into_iter().rev() {
        let e = w.entities.remove(k);
        events.push(format!("{} lost with its transport", e.name));
        changed = true;
    }
    if changed {
        w.revision += 1;
    }
    for text in events {
        w.event(text);
    }
}

#[cfg(test)]
mod tests {
    use super::classify;
    use crate::world::{Terrain, World, DT};
    use serde_json::{json, Value};
    use std::sync::Arc;

    /// Land rising west of x = 0, sea deepening east at 10 m/km; an airfield,
    /// a heliport and two harbours on the coast.
    fn world(assets: Value) -> World {
        let dir = std::env::temp_dir().join(format!("theater-log-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let field = dir.join("height.f32");
        std::fs::write(&field, [500f32, -500., 500., -500.].iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>()).unwrap();
        let deg = |m: f64| m / 111320.;
        std::fs::write(dir.join("places.json"), json!({
            "columns": ["id","kind","name","latitude","longitude","altitude","population","localName"],
            "records": [
                ["air","airport","Small Field",0.0,deg(-20000.),0,0,""],
                ["heli","heliport","Pad",deg(10000.),deg(-3000.),0,0,""],
                ["fish","port","Cove 漁港",deg(20000.),deg(-1000.),0,0,""],
                ["big","port","Port of Test",deg(-20000.),deg(-1000.),0,0,""],
            ]}).to_string()).unwrap();
        let t = Terrain::load(json!({"width":2,"height":2,"widthMeters":100000.,"heightMeters":100000.,
            "center":{"latitude":0.0,"longitude":0.0}}), &field).unwrap();
        let def = |id: &str, domain: &str, len: f64, extra: Value| {
            let mut d = json!({"id":id,"name":id,"description":"d","domain":domain,"dimensions":[len,10,5],
                "sensorRange":0,"maxSpeed":12,"cruiseSpeed":8,"acceleration":0.3,"turnRate":3,"clearance":10,"endurance":100000});
            d.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            d
        };
        let defs = json!({
            "jet": def("jet","air",20.,json!({"maxSpeed":180,"cruiseSpeed":105,"acceleration":8,"turnRate":9,"climbRate":18,"clearance":100})),
            "heavy": def("heavy","air",47.,json!({"maxSpeed":230,"cruiseSpeed":200,"acceleration":4,"turnRate":4,"clearance":300})),
            "helo": def("helo","air",15.,json!({"maxSpeed":70,"cruiseSpeed":60,"acceleration":3,"turnRate":20,"clearance":100,"dynamics":{"airframe":"rotary"}})),
            "carrier": def("carrier","surface",305.,json!({})),
            "ferry": def("ferry","surface",170.,json!({"cargo":1})),
            "lha": def("lha","surface",200.,json!({"cargo":2,"amphibious":true})),
            "tank": def("tank","ground",8.,json!({"maxSpeed":17,"cruiseSpeed":8,"acceleration":1.2,"turnRate":30,"clearance":1})),
        });
        crate::content::validate_definitions(&defs).unwrap();
        let mut w = World::new();
        w.load(&json!({"definitions":defs,"scenario":{"id":"t","name":"t","assets":assets}}), Arc::new(t)).unwrap();
        w.command(&json!({"action":"play"})).unwrap();
        w
    }
    fn asset(id: &str, kind: &str, p: [f64; 3]) -> Value {
        json!({"id":id,"name":id,"type":kind,"position":p,"route":[]})
    }
    fn run(w: &mut World, seconds: f64) {
        for _ in 0..(seconds / DT) as usize {
            w.step();
        }
    }
    fn order(w: &mut World, c: Value) -> Result<(), String> {
        w.command(&c).map_err(|e| e.to_string())
    }
    fn status<'a>(w: &'a World, id: &str) -> &'a str {
        w.entities.iter().find(|e| e.id == id).unwrap().status
    }

    #[test]
    fn aircraft_land_where_they_fit_and_fields_fill_up() {
        let mut w = world(json!([
            asset("J","jet",[-10000.,0.,1500.]), asset("H","heavy",[-10000.,5000.,1500.]),
            asset("H1","helo",[-5000.,10000.,500.]), asset("H2","helo",[-5000.,9000.,500.]),
            asset("H3","helo",[-5000.,8000.,500.]),
        ]));
        assert_eq!(w.facilities.len(), 4);
        assert!(order(&mut w, json!({"action":"land","id":"H","facility":"air"})).unwrap_err().contains("too large"));
        assert!(order(&mut w, json!({"action":"land","id":"J","facility":"heli"})).unwrap_err().contains("only helicopters"));
        order(&mut w, json!({"action":"land","id":"J","facility":"air"})).unwrap();
        order(&mut w, json!({"action":"land","id":"H1","facility":"heli"})).unwrap();
        order(&mut w, json!({"action":"land","id":"H2","facility":"heli"})).unwrap();
        assert!(order(&mut w, json!({"action":"land","id":"H3","facility":"heli"})).unwrap_err().contains("full"));
        run(&mut w, 300.);
        assert_eq!(status(&w, "J"), "landed");
        assert_eq!(status(&w, "H1"), "landed");
        assert!(order(&mut w, json!({"action":"route","id":"J","points":[[0,0,1000]]})).unwrap_err().contains("take-off"));
        order(&mut w, json!({"action":"takeoff","id":"J"})).unwrap();
        run(&mut w, 10.);
        assert!(w.entities[0].position[2] > 200. && w.entities[0].speed > 50.);
    }

    #[test]
    fn ships_dock_only_where_they_fit_and_ferries_need_a_harbour() {
        let mut w = world(json!([
            asset("CV","carrier",[4000.,-15000.,0.]), asset("F","ferry",[4000.,-25000.,0.]),
            asset("L","lha",[2000.,0.,0.]),
            asset("T1","tank",[-2000.,-20000.,0.]), asset("T2","tank",[-500.,0.,0.]),
        ]));
        assert!(order(&mut w, json!({"action":"dock","id":"CV","facility":"fish"})).unwrap_err().contains("too large"));
        assert!(order(&mut w, json!({"action":"route","id":"T1","points":[[5000,-20000,0]]})).unwrap_err().contains("aboard a transport"));
        assert!(order(&mut w, json!({"action":"embark","id":"T1","carrier":"F"})).unwrap_err().contains("dock it"));
        order(&mut w, json!({"action":"dock","id":"F","facility":"big"})).unwrap();
        run(&mut w, 1500.);
        assert_eq!(status(&w, "F"), "docked");
        order(&mut w, json!({"action":"embark","id":"T1","carrier":"F"})).unwrap();
        assert!(order(&mut w, json!({"action":"embark","id":"T2","carrier":"F"})).unwrap_err().contains("full"));
        // Amphibious ships land vehicles on a beach, once stopped.
        order(&mut w, json!({"action":"embark","id":"T2","carrier":"L"})).unwrap();
        order(&mut w, json!({"action":"disembark","id":"T2"})).unwrap();
        let t2 = w.entities.iter().find(|e| e.id == "T2").unwrap();
        assert!(t2.position[0] <= 0. && t2.carrier.is_none());
        // Cargo rides along; removing the transport loses it.
        order(&mut w, json!({"action":"undock","id":"F"})).unwrap();
        order(&mut w, json!({"action":"route","id":"F","points":[[6000,-20000,0]]})).unwrap();
        run(&mut w, 200.);
        let (f, t1) = (&w.entities[1], w.entities.iter().find(|e| e.id == "T1").unwrap());
        assert_eq!((t1.position[0], t1.position[1]), (f.position[0], f.position[1]));
        order(&mut w, json!({"action":"remove","id":"F"})).unwrap();
        run(&mut w, 1.);
        assert!(w.entities.iter().all(|e| e.id != "T1"));
    }

    #[test]
    fn rules_size_bases_by_name() {
        let c = |k, n| classify(k, n).map(|x| (x.1, x.3));
        assert_eq!(c("port", "Anping Fishing Port 安平漁港"), Some(("Fishing harbour", 60.)));
        assert_eq!(c("port", "Port of Hualien 花蓮港"), Some(("Commercial port", 400.)));
        assert_eq!(c("port", "淡水遊艇碼頭 "), Some(("Marina", 30.)));
        assert_eq!(c("heliport", "x"), Some(("Heliport", 25.)));
        assert_eq!(
            c("airport", "Kaohsiung International Airport"),
            Some(("International airport", 80.))
        );
        assert_eq!(c("town", "x"), None);
    }
}
