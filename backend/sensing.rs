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
//! Range is the platform's `sensorRange`; weather, emissions control, target
//! size and jamming are not modelled.
use crate::world::{Domain, Entity, Terrain, World, DT};

/// Seconds between detection sweeps.
const SWEEP: f64 = 1.;
/// Antenna height above a ship, vehicle or the ground, metres.
const MAST: f64 = 20.;
/// Share of sensor range against submerged targets for surface and air sensors.
// ponytail: flat share; a real model needs sonar type, sea state and depth.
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

/// Antenna or target height above sea level used for the radar horizon.
fn height(e: &Entity) -> f64 {
    match e.domain {
        Domain::Air => e.position[2].max(0.),
        _ => e.position[2].max(0.) + MAST,
    }
}

/// Whether `s` can detect `t` now.
pub fn detects(s: &Entity, t: &Entity, terrain: &Terrain) -> bool {
    let range = s.sensor_range;
    let d = ((s.position[0] - t.position[0]).powi(2) + (s.position[1] - t.position[1]).powi(2))
        .sqrt();
    if range <= 0. || d > range {
        return false;
    }
    let submerged = t.domain == Domain::Subsurface;
    match (s.domain, t.domain) {
        (Domain::Subsurface, Domain::Air | Domain::Ground) => return false,
        (Domain::Subsurface, _) => return true,
        _ if submerged => return d <= range * SONAR_SHARE,
        _ => (),
    }
    let (hs, ht) = (height(s), height(t));
    if d > 4120. * (hs.sqrt() + ht.sqrt()) {
        return false;
    }
    let (zs, zt) = (s.position[2].max(0.) + if s.domain == Domain::Air { 0. } else { MAST }, t.position[2].max(0.) + 2.);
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
    let mut seen = vec![0u8; world.entities.len()];
    for (j, t) in world.entities.iter().enumerate() {
        if !active(t) {
            continue;
        }
        for s in &world.entities {
            let bit = side(&s.team);
            if bit == 0 || bit == side(&t.team) || seen[j] & bit != 0 || !active(s) {
                continue;
            }
            if detects(s, t, &terrain) {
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
}
