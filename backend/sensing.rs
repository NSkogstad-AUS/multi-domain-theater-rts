//! Who can see whom. Once a simulated second, every blue and red unit's sensor
//! looks for units of the other side; `Entity::detected` records which sides
//! currently hold a contact on each unit (bit 1 blue, bit 2 red).
//!
//! The model is deliberately coarse:
//! - Radar and visual sensors (air, surface, ground) need line of sight: the
//!   4/3-earth radar horizon between both heights, then no terrain above the
//!   straight line between them.
//! - Submerged targets are found by sonar: subsurface sensors at full range,
//!   surface and air sensors (hull sonar, sonobuoys) at `SONAR_SHARE` of theirs.
//! - Subsurface sensors do not see aircraft or ground units.
//!
//! - Fixed sites from the terrain pack (`combat::Site`) with a radar look
//!   like ground units, from their antenna height, and never find submarines.
//! - Weather: sea clutter shortens radar range against ships and boats, and
//!   rough water shortens sonar range (see `clutter`, `sonar`).
//!
//! Range is the platform's `sensorRange` or the site's radar range; emissions
//! control, target size and jamming are not modelled.
use crate::world::{Domain, Entity, Position, Terrain, World, DT};

/// Seconds between detection sweeps.
const SWEEP: f64 = 1.;
/// Antenna height above a ship, vehicle or the ground, metres.
const MAST: f64 = 20.;
/// Share of sensor range against submerged targets for surface and air sensors.
// ponytail: flat share; a real model needs sonar type and depth.
const SONAR_SHARE: f64 = 0.1;
const TERRAIN_SAMPLES: usize = 24;
pub const BLUE: u8 = 1;
pub const RED: u8 = 2;

pub fn side(team: &str) -> u8 {
    match team {
        "blue" => BLUE,
        "red" => RED,
        _ => 0,
    }
}

/// Share of radar range left against a surface target at a sea state.
// ponytail: one linear factor; real clutter depends on band, grazing angle and target size.
pub fn clutter(sea_state: f64) -> f64 {
    (1. - 0.08 * sea_state).max(0.4)
}
/// Share of sonar range left at a sea state (flow and wave noise).
pub fn sonar(sea_state: f64) -> f64 {
    (1. - 0.1 * sea_state).max(0.3)
}

/// A sensor: where it is, what carries it and how far it reaches.
pub struct Sensor {
    pub position: Position,
    pub domain: Domain,
    pub range: f64,
    /// A fixed site: no sonar at all.
    pub site: bool,
}
impl From<&Entity> for Sensor {
    fn from(e: &Entity) -> Self {
        Self { position: e.position, domain: e.domain, range: e.sensor_range, site: false }
    }
}

/// Whether `s` can detect `t` now, with the sea state at the target.
pub fn detects(s: &Sensor, t: &Entity, terrain: &Terrain, sea_state: f64) -> bool {
    let d = ((s.position[0] - t.position[0]).powi(2) + (s.position[1] - t.position[1]).powi(2))
        .sqrt();
    let range = match (s.domain, t.domain) {
        _ if s.site && t.domain == Domain::Subsurface => return false,
        (Domain::Ground, Domain::Subsurface) => return false,
        (Domain::Subsurface, Domain::Air | Domain::Ground) => return false,
        (Domain::Subsurface, _) => return d <= s.range * sonar(sea_state),
        (_, Domain::Subsurface) => s.range * SONAR_SHARE * sonar(sea_state),
        (_, Domain::Surface) => s.range * clutter(sea_state),
        _ => s.range,
    };
    if range <= 0. || d > range {
        return false;
    }
    if t.domain == Domain::Subsurface {
        return true;
    }
    let zs = s.position[2].max(0.) + if s.domain == Domain::Air { 0. } else { MAST };
    let ht = match t.domain {
        Domain::Air => t.position[2].max(0.),
        _ => t.position[2].max(0.) + MAST,
    };
    if d > 4120. * (zs.sqrt() + ht.sqrt()) {
        return false;
    }
    let zt = t.position[2].max(0.) + 2.;
    (1..TERRAIN_SAMPLES).all(|i| {
        let f = i as f64 / TERRAIN_SAMPLES as f64;
        let p = [
            s.position[0] + (t.position[0] - s.position[0]) * f,
            s.position[1] + (t.position[1] - s.position[1]) * f,
            0.,
        ];
        terrain.sample(p) <= zs + (zt - zs) * f
    })
}

pub fn system(world: &mut World, _dt: f64) {
    let every = (SWEEP / DT).round() as u64;
    if world.tick % every != 0 {
        return;
    }
    let Some(terrain) = world.terrain.clone() else {
        return;
    };
    let active = |e: &Entity| e.status != "embarked";
    let mut sensors: Vec<(u8, Sensor)> = world
        .entities
        .iter()
        .filter(|e| active(e) && side(&e.team) != 0)
        .map(|e| (side(&e.team), Sensor::from(e)))
        .collect();
    sensors.extend(world.sites.iter().filter(|s| s.radar > 0.).map(|s| {
        (side(&s.team), Sensor { position: s.position, domain: Domain::Ground, range: s.radar, site: true })
    }));
    let (base, time) = (world.environment, world.time());
    let mut seen = vec![0u8; world.entities.len()];
    for (j, t) in world.entities.iter().enumerate() {
        if !active(t) {
            continue;
        }
        let sea = match &world.weather {
            Some(w) => w.at(&base, t.position, time).sea_state,
            None => base.sea_state,
        };
        for (bit, s) in &sensors {
            if *bit == side(&t.team) || seen[j] & bit != 0 {
                continue;
            }
            if detects(s, t, &terrain, sea) {
                seen[j] |= bit;
            }
        }
    }
    let mut events = Vec::new();
    for (e, now) in world.entities.iter_mut().zip(seen) {
        for (bit, who) in [(BLUE, "Blue"), (RED, "Red")] {
            let (was, is) = (e.detected & bit != 0, now & bit != 0);
            if is && !was {
                events.push(format!("{who} detected {}", e.name));
            } else if was && !is {
                events.push(format!("{who} lost contact with {}", e.name));
            }
        }
        e.detected = now;
    }
    for text in events {
        world.event(text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::World;
    use serde_json::json;
    use std::sync::Arc;

    fn flat(depth: f32) -> Arc<Terrain> {
        let dir = std::env::temp_dir().join(format!("sensing-{depth}"));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("elevation.f32");
        std::fs::write(&path, [depth; 4].iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>()).unwrap();
        Arc::new(
            Terrain::load(
                json!({"width":2,"height":2,"widthMeters":800000.,"heightMeters":800000.}),
                &path,
            )
            .unwrap(),
        )
    }
    fn world(assets: serde_json::Value) -> World {
        let defs = json!({
            "ship": {"id":"ship","name":"s","description":"d","domain":"surface","dimensions":[100,15,30],
                "sensorRange":100000,"maxSpeed":15,"cruiseSpeed":8,"acceleration":0.4,"turnRate":3,"clearance":8,"endurance":100000},
            "jet": {"id":"jet","name":"j","description":"d","domain":"air","dimensions":[15,10,5],
                "sensorRange":150000,"maxSpeed":400,"cruiseSpeed":250,"acceleration":15,"turnRate":18,"clearance":150,"endurance":10000},
            "sub": {"id":"sub","name":"u","description":"d","domain":"subsurface","dimensions":[70,8,14],
                "sensorRange":30000,"maxSpeed":10,"cruiseSpeed":4,"acceleration":0.2,"turnRate":4,"clearance":18,"endurance":100000}
        });
        let mut w = World::new();
        w.load(&json!({"definitions":defs,"scenario":{"id":"t","name":"t","assets":assets}}), flat(-3000.)).unwrap();
        w
    }
    fn detected(w: &mut World) -> Vec<u8> {
        system(w, DT);
        w.entities.iter().map(|e| e.detected).collect()
    }

    #[test]
    fn radar_horizon_hides_low_ships_but_not_aircraft() {
        // Two ships 60 km apart are beyond each other's ~37 km horizon; a jet
        // at 6 km altitude 90 km from the red ship sees it and is seen.
        let mut w = world(json!([
            {"id":"B","name":"B","type":"ship","team":"blue","position":[0,0,0]},
            {"id":"R","name":"R","type":"ship","team":"red","position":[60000,0,0]},
            {"id":"J","name":"J","type":"jet","team":"blue","position":[-30000,0,6000]}
        ]));
        assert_eq!(detected(&mut w), [0, BLUE, RED]);
        assert!(w.events.iter().any(|e| e["text"] == "Blue detected R"));
    }

    #[test]
    fn submarines_are_found_by_sonar_only_at_short_range() {
        let mut w = world(json!([
            {"id":"S","name":"S","type":"sub","team":"red","position":[0,0,-100]},
            {"id":"F","name":"F","type":"ship","team":"blue","position":[15000,0,0]},
            {"id":"N","name":"N","type":"ship","team":"blue","position":[0,8000,0]}
        ]));
        // Ship sonar reaches 10 km: only N finds S. S hears both ships.
        assert_eq!(detected(&mut w), [BLUE, RED, RED]);
    }

    #[test]
    fn rough_seas_hide_ships_from_radar() {
        // A jet with 150 km radar, 100 km from a ship: clutter at sea state 5 leaves 90 km.
        let assets = json!([
            {"id":"J","name":"J","type":"jet","team":"blue","position":[0,0,6000]},
            {"id":"R","name":"R","type":"ship","team":"red","position":[100000,0,0]}
        ]);
        let mut w = world(assets.clone());
        assert_eq!(detected(&mut w)[1], BLUE);
        let mut w = world(assets);
        w.environment.sea_state = 5.;
        assert_eq!(detected(&mut w)[1], 0);
    }

    #[test]
    fn fixed_radar_sites_see_for_their_side() {
        let mut w = world(json!([
            {"id":"R","name":"R","type":"ship","team":"red","position":[30000,0,0]},
            {"id":"S","name":"S","type":"sub","team":"red","position":[2000,0,-100]}
        ]));
        w.sites.push(crate::combat::Site {
            id: "x".into(), name: "Radar".into(), team: "blue".into(),
            position: [0., 0., 100.], radar: 300000., weapon: None,
        });
        assert_eq!(detected(&mut w), [BLUE, 0]);
    }
}
