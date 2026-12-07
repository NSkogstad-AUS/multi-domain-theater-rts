//! Explicit surface-water exercise lanes. These never replace the terrain or
//! certify draft clearance: harbour bathymetry is unresolved in the regional DEM.
use crate::{
    content::number,
    world::{Definition, Domain, Entity, Position, Terrain},
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

type Point = [f64; 2];
type Water = Vec<Vec<Vec<Point>>>;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Berth {
    pub id: String,
    pub name: String,
    pub position: Position,
    pub heading: f64,
    pub published_depth_meters: f64,
    pub source_url: String,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entrance {
    pub published_depth_meters: f64,
    pub published_width_meters: f64,
    pub source_url: String,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Structure {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub rings: Vec<Vec<Point>>,
    pub height_meters: f64,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarbourSpec {
    pub id: String,
    pub name: String,
    pub vessel_id: String,
    pub navigation_mode: String,
    pub speed_meters_per_second: f64,
    pub dwell_seconds: f64,
    pub berth: Berth,
    pub inbound_route: Vec<Position>,
    pub water: Water,
    pub bounds: [f64; 4],
    pub notice: String,
    pub source_url: String,
    pub attribution: String,
    pub entrance: Entrance,
    pub structures: Vec<Structure>,
}
fn point_segment_squared(p: Point, a: Point, b: Point) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let length = dx * dx + dy * dy;
    let t = if length > 0. {
        ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length
    } else {
        0.
    }
    .clamp(0., 1.);
    (p[0] - a[0] - dx * t).powi(2) + (p[1] - a[1] - dy * t).powi(2)
}
fn cross(a: Point, b: Point, c: Point) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}
fn segment_squared(a: Point, b: Point, c: Point, d: Point) -> f64 {
    if (cross(a, b, c) > 0.) != (cross(a, b, d) > 0.)
        && (cross(c, d, a) > 0.) != (cross(c, d, b) > 0.)
    {
        return 0.;
    }
    point_segment_squared(a, c, d)
        .min(point_segment_squared(b, c, d))
        .min(point_segment_squared(c, a, b))
        .min(point_segment_squared(d, a, b))
}
fn inside(ring: &[Point], p: Point) -> bool {
    let mut result = false;
    for (a, b) in ring
        .iter()
        .zip(ring.iter().cycle().skip(1))
        .take(ring.len())
    {
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            result = !result;
        }
    }
    result
}
impl HarbourSpec {
    pub fn read(
        scenario: &Value,
        defs: &BTreeMap<String, Definition>,
        terrain: &Terrain,
    ) -> Result<Option<Self>> {
        let Some(value) = scenario.get("harbour") else {
            return Ok(None);
        };
        let spec: Self =
            serde_json::from_value(value.clone()).context("Invalid harbour exercise")?;
        ensure!(
            spec.navigation_mode == "mapped-water-exercise",
            "Harbour navigation must be an explicit mapped-water exercise"
        );
        for text in [
            &spec.id,
            &spec.name,
            &spec.vessel_id,
            &spec.berth.id,
            &spec.berth.name,
        ] {
            ensure!(
                !text.is_empty() && text.len() <= 120,
                "Invalid harbour name or ID"
            );
        }
        ensure!(
            spec.notice.len() <= 2000 && !spec.notice.is_empty(),
            "Harbour exercise requires a model-scope notice"
        );
        ensure!(
            spec.berth.source_url.starts_with("https://") && spec.berth.source_url.len() <= 2000,
            "Invalid berth source URL"
        );
        number(&value["speedMetersPerSecond"], "exercise speed", 0.25, 5.)?;
        number(&value["dwellSeconds"], "berth dwell", 1., 300.)?;
        number(
            &value["berth"]["publishedDepthMeters"],
            "published berth depth",
            1.,
            50.,
        )?;
        number(&value["berth"]["heading"], "berth heading", 0., 360.)?;
        ensure!(
            spec.bounds.iter().all(|n| n.is_finite())
                && spec.bounds[2] > spec.bounds[0]
                && spec.bounds[3] > spec.bounds[1]
                && spec.bounds[2] - spec.bounds[0] <= 20000.
                && spec.bounds[3] - spec.bounds[1] <= 20000.,
            "Harbour bounds exceed local exercise budget"
        );
        let asset = scenario["assets"]
            .as_array()
            .context("Assets must be an array")?
            .iter()
            .find(|a| a["id"] == spec.vessel_id)
            .context("Harbour vessel is missing")?;
        let definition = defs
            .get(asset["type"].as_str().unwrap_or(""))
            .context("Unknown harbour vessel type")?;
        ensure!(
            definition.domain == Domain::Surface,
            "Harbour orders require a surface vessel"
        );
        ensure!(
            definition.clearance <= spec.berth.published_depth_meters
                && definition.max_speed >= spec.speed_meters_per_second,
            "Vessel exceeds harbour exercise reference limits"
        );
        ensure!(
            definition.dimensions[0].hypot(definition.dimensions[1]) / 2. <= 12.,
            "Harbour exercise lane supports hulls up to 24 m diagonal"
        );
        ensure!(
            !spec.water.is_empty() && spec.water.len() <= 32,
            "Invalid harbour water polygons"
        );
        for url in [&spec.source_url, &spec.entrance.source_url] {
            ensure!(
                url.starts_with("https://") && url.len() <= 2000,
                "Invalid harbour reference URL"
            );
        }
        ensure!(
            !spec.attribution.is_empty() && spec.attribution.len() <= 300,
            "Harbour attribution is required"
        );
        ensure!(
            spec.entrance.published_depth_meters.is_finite()
                && (1.0..=50.0).contains(&spec.entrance.published_depth_meters)
                && spec.entrance.published_width_meters.is_finite()
                && (1.0..=2000.0).contains(&spec.entrance.published_width_meters),
            "Invalid published entrance reference"
        );
        ensure!(
            spec.structures.len() <= 200,
            "Harbour structure budget exceeded"
        );
        for structure in &spec.structures {
            ensure!(
                !structure.id.is_empty()
                    && structure.id.len() <= 120
                    && !structure.name.is_empty()
                    && structure.name.len() <= 200
                    && ["pier", "breakwater", "quay"].contains(&structure.kind.as_str())
                    && structure.height_meters.is_finite()
                    && (0.0..=20.0).contains(&structure.height_meters),
                "Invalid mapped harbour structure"
            );
            ensure!(
                !structure.rings.is_empty() && structure.rings.len() <= 32,
                "Invalid structure rings"
            );
            for ring in &structure.rings {
                ensure!(
                    (3..=2048).contains(&ring.len())
                        && ring.iter().all(|p| p.iter().all(|n| n.is_finite())
                            && p[0] >= spec.bounds[0] - 0.1
                            && p[0] <= spec.bounds[2] + 0.1
                            && p[1] >= spec.bounds[1] - 0.1
                            && p[1] <= spec.bounds[3] + 0.1),
                    "Mapped harbour structure outside its bounds"
                );
            }
        }
        let mut vertices = 0;
        for polygon in &spec.water {
            ensure!(
                !polygon.is_empty() && polygon.len() <= 32,
                "Invalid harbour polygon rings"
            );
            for ring in polygon {
                vertices += ring.len();
                ensure!(
                    (3..=2048).contains(&ring.len()),
                    "Invalid harbour shoreline ring"
                );
                for p in ring {
                    ensure!(
                        p.iter().all(|n| n.is_finite())
                            && terrain.contains([p[0], p[1], 0.])
                            && p[0] >= spec.bounds[0] - 0.1
                            && p[0] <= spec.bounds[2] + 0.1
                            && p[1] >= spec.bounds[1] - 0.1
                            && p[1] <= spec.bounds[3] + 0.1,
                        "Harbour shoreline outside its bounds"
                    );
                }
            }
        }
        ensure!(vertices <= 4096, "Harbour shoreline exceeds vertex budget");
        ensure!(
            (2..=128).contains(&spec.inbound_route.len()),
            "Harbour approach needs 2 to 128 points"
        );
        for p in spec
            .inbound_route
            .iter()
            .chain(std::iter::once(&spec.berth.position))
        {
            ensure!(
                p.iter().all(|n| n.is_finite())
                    && terrain.contains(*p)
                    && p[2] == 0.
                    && spec.contains([p[0], p[1]]),
                "Harbour route must stay in mapped surface water"
            );
        }
        let mut length = 0.;
        for pair in spec.inbound_route.windows(2) {
            let a = [pair[0][0], pair[0][1]];
            let b = [pair[1][0], pair[1][1]];
            length += (a[0] - b[0]).hypot(a[1] - b[1]);
            for polygon in &spec.water {
                for ring in polygon {
                    for (c, d) in ring
                        .iter()
                        .zip(ring.iter().cycle().skip(1))
                        .take(ring.len())
                    {
                        ensure!(
                            segment_squared(a, b, *c, *d) >= 14.9_f64.powi(2),
                            "Harbour route crosses or approaches mapped shore too closely"
                        );
                    }
                }
            }
        }
        ensure!(
            length <= 20000.,
            "Harbour route exceeds local exercise budget"
        );
        let start = spec.inbound_route[0];
        let end = spec.inbound_route.last().unwrap();
        let position: Position = serde_json::from_value(asset["position"].clone())?;
        ensure!(
            (start[0] - position[0]).hypot(start[1] - position[1]) < 0.5,
            "Harbour vessel must start at its approach point"
        );
        ensure!(
            (end[0] - spec.berth.position[0]).hypot(end[1] - spec.berth.position[1]) < 0.5,
            "Harbour route must finish at the exercise berth"
        );
        Ok(Some(spec))
    }
    pub fn contains(&self, p: Point) -> bool {
        self.water.iter().any(|polygon| {
            inside(&polygon[0], p) && !polygon[1..].iter().any(|ring| inside(ring, p))
        })
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarbourState {
    pub vessel_id: String,
    pub berth_name: String,
    pub stage: &'static str,
    pub automatic: bool,
    pub wait_remaining: f64,
    pub berth_reserved: bool,
    pub distance_remaining_meters: f64,
    #[serde(skip)]
    pub spec: HarbourSpec,
}
impl HarbourState {
    pub fn new(spec: HarbourSpec) -> Self {
        Self {
            vessel_id: spec.vessel_id.clone(),
            berth_name: spec.berth.name.clone(),
            stage: "ready",
            automatic: false,
            wait_remaining: 0.,
            berth_reserved: false,
            distance_remaining_meters: 0.,
            spec,
        }
    }
    pub fn reset(&mut self) {
        *self = Self::new(self.spec.clone());
    }
    pub fn controls(&self, id: &str) -> bool {
        self.vessel_id == id && !["ready", "complete"].contains(&self.stage)
    }
    fn start(&mut self, e: &mut Entity, inbound: bool) {
        e.route = self.spec.inbound_route.clone();
        if !inbound {
            e.route.reverse();
        }
        e.waypoint = 1;
        e.r#loop = false;
        e.holding = false;
        e.speed = 0.;
        self.stage = if inbound { "arriving" } else { "departing" };
        e.status = self.stage;
        self.berth_reserved = true;
        self.distance_remaining_meters = e
            .route
            .windows(2)
            .map(|p| (p[0][0] - p[1][0]).hypot(p[0][1] - p[1][1]))
            .sum();
    }
    pub fn command(&mut self, action: &str, e: &mut Entity) -> Result<String> {
        if action == "harbour_depart" {
            ensure!(
                self.stage == "berthed",
                "Vessel must be berthed before departing"
            );
            ensure!(e.fuel > 0., "Harbour vessel has exhausted its fuel");
            self.automatic = false;
            self.wait_remaining = 0.;
            self.start(e, false);
            return Ok("Harbour departure started".into());
        }
        ensure!(
            ["harbour_arrive", "harbour_demo"].contains(&action),
            "Unknown harbour order"
        );
        ensure!(
            ["ready", "complete"].contains(&self.stage),
            "The harbour transit is already active"
        );
        let start = self.spec.inbound_route[0];
        ensure!(
            (e.position[0] - start[0]).hypot(e.position[1] - start[1]) < 20.,
            "Return the exercise vessel to its approach point first"
        );
        ensure!(e.fuel > 0., "Harbour vessel has exhausted its fuel");
        self.automatic = action == "harbour_demo";
        self.start(e, true);
        Ok("Harbour arrival started; exercise lane, depth clearance unverified".into())
    }
    /// Returns true when an automatic round trip completes, so its clock can stop.
    pub fn step(&mut self, e: &mut Entity, dt: f64, events: &mut Vec<String>) -> bool {
        if self.stage == "berthed" {
            if self.automatic {
                self.wait_remaining = (self.wait_remaining - dt).max(0.);
                if self.wait_remaining == 0. {
                    self.start(e, false);
                    events.push("Berth dwell complete; harbour departure started".into());
                }
            }
            return false;
        }
        if !["arriving", "departing"].contains(&self.stage) || e.holding {
            return false;
        }
        if e.fuel <= 0. {
            e.speed = 0.;
            e.status = "fuel exhausted";
            return false;
        }
        let remaining = e.route[e.waypoint..]
            .iter()
            .fold((0., e.position), |(sum, a), b| {
                (sum + (a[0] - b[0]).hypot(a[1] - b[1]), *b)
            })
            .0;
        self.distance_remaining_meters = remaining;
        let wanted = self
            .spec
            .speed_meters_per_second
            .min(e.cruise_speed)
            .min((2. * e.model.accel * remaining).sqrt());
        e.speed += (wanted - e.speed).clamp(-e.model.accel * dt, e.model.accel * dt);
        let mut travel = e.speed * dt;
        // Tiny final distances must settle exactly rather than asymptotically.
        if remaining < 0.05 {
            travel = remaining;
        }
        while travel > 0. {
            let target = e.route[e.waypoint];
            let dx = target[0] - e.position[0];
            let dy = target[1] - e.position[1];
            let distance = dx.hypot(dy);
            let movement = travel.min(distance);
            let next = if distance <= movement {
                [target[0], target[1], 0.]
            } else {
                [
                    e.position[0] + dx / distance * movement,
                    e.position[1] + dy / distance * movement,
                    0.,
                ]
            };
            if !self.spec.contains([next[0], next[1]]) {
                e.speed = 0.;
                e.holding = true;
                e.status = "route blocked";
                events.push("Harbour transit stopped outside mapped water".into());
                return false;
            }
            if distance > 0. {
                e.heading = dx.atan2(dy).to_degrees().rem_euclid(360.);
            }
            e.position = next;
            travel -= movement;
            if movement >= distance {
                if e.waypoint + 1 < e.route.len() {
                    e.waypoint += 1;
                } else {
                    e.speed = 0.;
                    e.holding = true;
                    self.distance_remaining_meters = 0.;
                    if self.stage == "arriving" {
                        self.stage = "berthed";
                        e.status = "docked";
                        e.heading = self.spec.berth.heading;
                        self.wait_remaining = if self.automatic {
                            self.spec.dwell_seconds
                        } else {
                            0.
                        };
                        events.push(format!("Docked: {}", self.berth_name));
                    } else {
                        self.stage = "complete";
                        e.status = "departure complete";
                        self.berth_reserved = false;
                        events.push("Harbour round trip complete".into());
                        return self.automatic;
                    }
                    break;
                }
            } else {
                break;
            }
        }
        if !e.holding {
            e.status = self.stage;
        }
        e.fuel = (e.fuel - e.model.burn * dt).max(0.);
        false
    }
}

#[cfg(test)]
mod tests {
    use crate::{content::Catalog, world::World};
    use serde_json::json;
    fn exercise() -> (Catalog, World) {
        let catalog =
            Catalog::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("content"))
                .unwrap();
        let scenario = &catalog.scenarios["kaohsiung-harbour"];
        let mut world = World::new();
        world
            .load(
                &catalog.configuration(scenario).unwrap(),
                catalog.terrain(scenario).unwrap(),
            )
            .unwrap();
        (catalog, world)
    }
    #[test]
    fn round_trip_berths_waits_departs_and_pauses_without_changing_seabed() {
        let (_, mut world) = exercise();
        let start = world.entities[0].position;
        let berth = world.harbour.as_ref().unwrap().spec.berth.position;
        let floor = world.terrain.as_ref().unwrap().sample(berth);
        assert!(
            floor > 0.,
            "fixture must exercise the unresolved regional harbour terrain"
        );
        world.command(&json!({"action":"harbour_demo"})).unwrap();
        world.command(&json!({"action":"play"})).unwrap();
        let mut docked = false;
        let mut waiting_ticks = 0;
        for _ in 0..150000 {
            world.step();
            let harbour = world.harbour.as_ref().unwrap();
            assert!(harbour
                .spec
                .contains([world.entities[0].position[0], world.entities[0].position[1]]));
            if harbour.stage == "berthed" {
                docked = true;
                waiting_ticks += 1;
                assert_eq!(world.entities[0].position, berth);
                assert_eq!(world.entities[0].speed, 0.);
                assert!(harbour.berth_reserved);
            }
            if !world.running {
                break;
            }
        }
        assert!(docked);
        assert!((999..=1001).contains(&waiting_ticks));
        assert!(!world.running);
        assert_eq!(world.harbour.as_ref().unwrap().stage, "complete");
        assert!(!world.harbour.as_ref().unwrap().berth_reserved);
        assert_eq!(world.entities[0].position, start);
        assert!(world.entities[0].fuel < 100.);
        assert_eq!(world.terrain.as_ref().unwrap().sample(berth), floor);
        world.command(&json!({"action":"reset"})).unwrap();
        assert_eq!(world.harbour.as_ref().unwrap().stage, "ready");
        assert_eq!(world.entities[0].position, start);
        assert_eq!(world.tick, 0);
    }
    #[test]
    fn manual_arrival_and_departure_preserve_hold_and_reject_mid_transit_edits() {
        let (_, mut world) = exercise();
        assert!(world.command(&json!({"action":"harbour_depart"})).is_err());
        assert_eq!(world.harbour.as_ref().unwrap().stage, "ready");
        world.command(&json!({"action":"harbour_arrive"})).unwrap();
        for action in ["route", "remove"] {
            assert!(world
                .command(&json!({"action":action,"id":"H-001","points":[]}))
                .is_err());
        }
        for _ in 0..500 {
            world.step();
        }
        world
            .command(&json!({"action":"hold","id":"H-001"}))
            .unwrap();
        let held = world.entities[0].position;
        for _ in 0..200 {
            world.step();
        }
        assert_eq!(world.entities[0].position, held);
        world
            .command(&json!({"action":"resume","id":"H-001"}))
            .unwrap();
        for _ in 0..80000 {
            world.step();
            if world.harbour.as_ref().unwrap().stage == "berthed" {
                break;
            }
        }
        assert_eq!(world.harbour.as_ref().unwrap().stage, "berthed");
        let dock = world.entities[0].position;
        for _ in 0..1500 {
            world.step();
        }
        assert_eq!(world.entities[0].position, dock);
        assert!(world
            .command(&json!({"action":"resume","id":"H-001"}))
            .is_err());
        world.command(&json!({"action":"harbour_depart"})).unwrap();
        for _ in 0..80000 {
            world.step();
            if world.harbour.as_ref().unwrap().stage == "complete" {
                break;
            }
        }
        assert_eq!(world.harbour.as_ref().unwrap().stage, "complete");
    }
    #[test]
    fn imported_routes_cannot_cross_land_or_teleport_to_the_berth() {
        let (catalog, _) = exercise();
        let original = &catalog.scenarios["kaohsiung-harbour"];
        let mut scenario = original.clone();
        scenario["harbour"]["inboundRoute"][1] = json!([0, 0, 0]);
        assert!(catalog.validate_scenario(&scenario).is_err());
        scenario = original.clone();
        scenario["harbour"]["vesselId"] = json!("missing");
        assert!(catalog.validate_scenario(&scenario).is_err());
        scenario = original.clone();
        scenario["harbour"]["berth"]["sourceUrl"] = json!("javascript:bad");
        assert!(catalog.validate_scenario(&scenario).is_err());
        scenario = original.clone();
        scenario["harbour"]["inboundRoute"][0] = scenario["harbour"]["berth"]["position"].clone();
        assert!(catalog.validate_scenario(&scenario).is_err());
    }
}
