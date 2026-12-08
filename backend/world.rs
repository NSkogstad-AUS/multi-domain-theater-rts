use crate::content;
use crate::dynamics::{self, Environment, Kind, Model};
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
};

pub const DT: f64 = 0.02;
/// Engine budgets: one tick costs ~0.2 µs per asset; frames stay under the transport limit.
pub const MAX_ASSETS: usize = 1000;
pub const MAX_WAYPOINTS: usize = 16000;
pub type Position = [f64; 3];
pub type System = fn(&mut World, f64);

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Domain {
    Air,
    Surface,
    Subsurface,
    Ground,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    pub domain: Domain,
    pub max_speed: f64,
    pub cruise_speed: f64,
    pub acceleration: f64,
    pub turn_rate: f64,
    #[serde(default)]
    pub climb_rate: f64,
    pub endurance: f64,
    pub clearance: f64,
    pub dimensions: Position,
    #[serde(default)]
    pub dynamics: crate::dynamics::Overrides,
    /// Vehicle slots for transports.
    #[serde(default)]
    pub cargo: usize,
    /// Can land vehicles on a beach, not only at a harbour.
    #[serde(default)]
    pub amphibious: bool,
    /// Detection range, metres.
    #[serde(default)]
    pub sensor_range: f64,
    #[serde(default)]
    pub weapons: Vec<crate::combat::Weapon>,
}

#[derive(Clone, Deserialize)]
pub struct AssetSpec {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub platform_type: String,
    #[serde(default = "blue")]
    pub team: String,
    pub position: Position,
    #[serde(default)]
    pub speed: Option<f64>,
    #[serde(default)]
    pub heading: f64,
    #[serde(default)]
    pub route: Vec<Position>,
    #[serde(default = "yes")]
    pub r#loop: bool,
    /// Task group this unit belongs to; groups move and take orders together.
    #[serde(default)]
    pub group: Option<String>,
}
fn blue() -> String {
    "blue".into()
}
fn yes() -> bool {
    true
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entity {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub platform_type: String,
    pub domain: Domain,
    pub team: String,
    #[serde(serialize_with = "millimetres")]
    pub position: Position,
    #[serde(serialize_with = "hundredths")]
    pub heading: f64,
    #[serde(serialize_with = "thousandths")]
    pub speed: f64,
    pub cruise_speed: f64,
    pub max_speed: f64,
    #[serde(serialize_with = "thousandths")]
    pub fuel: f64,
    pub status: &'static str,
    pub holding: bool,
    pub route: Vec<Position>,
    pub waypoint: usize,
    #[serde(
        skip_serializing_if = "empty_road_path",
        serialize_with = "road_positions"
    )]
    pub road_path: Arc<Vec<Position>>,
    /// Index of the next `road_path` point; the client hides the driven part.
    pub road_cursor: usize,
    #[serde(skip)]
    pub road_stops: Arc<Vec<usize>>,
    #[serde(skip)]
    pub road_loop_start: usize,
    pub r#loop: bool,
    /// Ground-relative velocity [east, north, up], m/s.
    #[serde(serialize_with = "millimetres")]
    pub velocity: Position,
    /// Attitude in degrees: pitch nose-up positive, roll right-wing-down positive.
    #[serde(serialize_with = "hundredths")]
    pub pitch: f64,
    #[serde(serialize_with = "hundredths")]
    pub roll: f64,
    /// Propulsion demand 0–1.
    #[serde(serialize_with = "thousandths")]
    pub throttle: f64,
    #[serde(skip)]
    pub model: Model,
    /// Flight-path angle (aircraft) or pitch (submarine), radians.
    #[serde(skip)]
    pub gamma: f64,
    #[serde(skip)]
    pub yaw_rate: f64,
    /// Rudder or steering angle, radians.
    #[serde(skip)]
    pub control: f64,
    /// Hold, orbit or station-keeping point.
    #[serde(skip)]
    pub anchor: Option<Position>,
    /// Facility id the asset is parked at, alongside, or heading for.
    pub base: Option<String>,
    /// Transport a ground unit is aboard.
    pub carrier: Option<String>,
    pub group: Option<String>,
    /// Sides holding a contact on this unit: bit 1 blue, bit 2 red.
    pub detected: u8,
    #[serde(skip)]
    pub sensor_range: f64,
    /// Launchers and the rounds left in each.
    pub weapons: Vec<crate::combat::Weapon>,
}

// Frames carry rounded state: shorter JSON, identical across runs. The
// simulation itself keeps full precision.
fn round(v: f64, scale: f64) -> f64 {
    (v * scale).round() / scale
}
fn millimetres<S: serde::Serializer>(p: &Position, s: S) -> Result<S::Ok, S::Error> {
    p.map(|v| round(v, 1000.)).serialize(s)
}
fn thousandths<S: serde::Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    s.serialize_f64(round(*v, 1000.))
}
fn hundredths<S: serde::Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    s.serialize_f64(round(*v, 100.))
}
fn empty_road_path(path: &Arc<Vec<Position>>) -> bool {
    path.is_empty()
}
fn road_positions<S: serde::Serializer>(
    path: &Arc<Vec<Position>>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeSeq;
    let mut sequence = serializer.serialize_seq(Some(path.len()))?;
    for point in path.iter() {
        sequence.serialize_element(&point.map(|v| round(v, 1000.)))?;
    }
    sequence.end()
}

/// Names of the per-tick entity fields, in the order of a motion row.
pub const MOTION_FIELDS: [&str; 13] = [
    "position", "velocity", "heading", "speed", "pitch", "roll", "throttle", "fuel", "status",
    "holding", "waypoint", "detected", "roadCursor",
];
/// One entity's per-tick state as a positional row (see `MOTION_FIELDS`).
/// Rounding matches `Entity`, so a merged motion frame equals a full frame.
#[derive(Serialize)]
pub struct Moving<'a>(
    #[serde(serialize_with = "millimetres")] Position,
    #[serde(serialize_with = "millimetres")] Position,
    #[serde(serialize_with = "hundredths")] f64,
    #[serde(serialize_with = "thousandths")] f64,
    #[serde(serialize_with = "hundredths")] f64,
    #[serde(serialize_with = "hundredths")] f64,
    #[serde(serialize_with = "thousandths")] f64,
    #[serde(serialize_with = "thousandths")] f64,
    &'a str,
    bool,
    usize,
    u8,
    usize,
);
impl<'a> From<&'a Entity> for Moving<'a> {
    fn from(e: &'a Entity) -> Self {
        Self(
            e.position, e.velocity, e.heading, e.speed, e.pitch, e.roll, e.throttle, e.fuel,
            e.status, e.holding, e.waypoint, e.detected, e.road_cursor,
        )
    }
}

pub struct Terrain {
    pub metadata: Value,
    pub width: usize,
    pub height: usize,
    pub width_meters: f64,
    pub height_meters: f64,
    pub zero_is_no_data: bool,
    elevations: Vec<f32>,
    /// The pack's folder, for files that sit beside the heightfield.
    pub folder: PathBuf,
}
impl Terrain {
    pub fn load(metadata: Value, path: &Path) -> Result<Self> {
        let width = metadata["width"]
            .as_u64()
            .context("Invalid terrain width")? as usize;
        let height = metadata["height"]
            .as_u64()
            .context("Invalid terrain height")? as usize;
        let width_meters = metadata["widthMeters"]
            .as_f64()
            .context("Invalid terrain extent")?;
        let height_meters = metadata["heightMeters"]
            .as_f64()
            .context("Invalid terrain extent")?;
        ensure!(
            (2..=4096).contains(&width)
                && (2..=4096).contains(&height)
                && width_meters > 0.
                && height_meters > 0.,
            "Invalid terrain dimensions"
        );
        let raw = std::fs::read(path)
            .with_context(|| format!("Cannot read terrain {}", path.display()))?;
        ensure!(
            raw.len() == width * height * 4,
            "Invalid heightfield length"
        );
        let elevations: Vec<f32> = raw
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        ensure!(
            elevations.iter().all(|v| v.is_finite()),
            "Non-finite terrain elevation"
        );
        let zero_is_no_data = metadata["zeroIsNoData"].as_bool().unwrap_or(false);
        Ok(Self {
            metadata,
            width,
            height,
            width_meters,
            height_meters,
            zero_is_no_data,
            elevations,
            folder: path.parent().map(Path::to_path_buf).unwrap_or_default(),
        })
    }
    #[inline]
    pub fn contains(&self, p: Position) -> bool {
        p[0].abs() <= self.width_meters / 2. && p[1].abs() <= self.height_meters / 2.
    }
    #[inline]
    pub fn sample(&self, p: Position) -> f64 {
        let x = ((p[0] / self.width_meters + 0.5) * (self.width - 1) as f64)
            .clamp(0., (self.width - 1) as f64);
        let y = ((0.5 - p[1] / self.height_meters) * (self.height - 1) as f64)
            .clamp(0., (self.height - 1) as f64);
        let (ix, iy) = (x as usize, y as usize);
        let (nx, ny) = ((ix + 1).min(self.width - 1), (iy + 1).min(self.height - 1));
        let [a, b, c, d] = [
            self.elevations[iy * self.width + ix],
            self.elevations[iy * self.width + nx],
            self.elevations[ny * self.width + ix],
            self.elevations[ny * self.width + nx],
        ];
        if self.zero_is_no_data && [a, b, c, d].contains(&0.) {
            return 0.;
        }
        let (fx, fy) = (x - ix as f64, y - iy as f64);
        (1. - fy) * ((1. - fx) * a as f64 + fx * b as f64)
            + fy * ((1. - fx) * c as f64 + fx * d as f64)
    }
}

#[derive(Default)]
pub struct World {
    systems: Vec<(&'static str, System)>,
    pub entities: Vec<Entity>,
    initial: Vec<Entity>,
    pub terrain: Option<Arc<Terrain>>,
    pub roads: Option<Arc<crate::roads::RoadNetwork>>,
    pub definitions: Value,
    typed_definitions: BTreeMap<String, Definition>,
    pub scenario: Value,
    pub harbour: Option<crate::harbour::HarbourState>,
    pub environment: Environment,
    /// Hourly gridded weather over `environment`, when the scenario names one.
    pub weather: Option<Arc<crate::weather::Weather>>,
    /// Airfields and harbours from the terrain pack.
    pub facilities: Arc<Vec<crate::logistics::Facility>>,
    pub events: Vec<Value>,
    /// Fixed radar and launcher sites from the terrain pack, as loaded and as fought.
    site_pack: Vec<crate::combat::Site>,
    pub sites: Vec<crate::combat::Site>,
    pub missiles: Vec<crate::combat::Missile>,
    pub missile_seq: u64,
    /// Combat draws (see combat::draw).
    pub rng: u64,
    /// Saved states for scrubbing back through the run, oldest first.
    history: Vec<Frame>,
    /// Changes when the simulation itself rewrites routes (harbour transits),
    /// so the server knows static frame content is stale without an edit.
    pub revision: u64,
    pub tick: u64,
    pub generation: u64,
    pub sequence: u64,
    pub running: bool,
    pub rate: u32,
}
impl World {
    pub fn new() -> Self {
        Self {
            rate: 1,
            systems: vec![
                ("navigation", navigation_system),
                ("logistics", crate::logistics::system),
                ("sensing", crate::sensing::system),
                ("combat", crate::combat::system),
                ("history", history_system),
            ],
            definitions: json!({}),
            scenario: json!({}),
            ..Self::default()
        }
    }
    /// `environment.source.grid`: a weather file in the scenario's own terrain pack.
    fn weather(
        scenario: &Value,
        terrain: &Terrain,
    ) -> Result<Option<Arc<crate::weather::Weather>>> {
        let Some(url) = scenario["environment"]["source"]["grid"].as_str() else {
            return Ok(None);
        };
        let id = terrain.metadata["id"].as_str().unwrap_or("");
        let name = url
            .strip_prefix(&format!("/terrains/{id}/"))
            .filter(|n| {
                n.starts_with("weather-")
                    && n.ends_with(".json")
                    && !n.contains(['/', '\\'])
                    && !n.contains("..")
            })
            .context("Weather grid must be a weather-*.json file in the scenario's terrain pack")?;
        let start = scenario["startTimeUTC"]
            .as_str()
            .context("Weather grid needs startTimeUTC")?;
        Ok(Some(Arc::new(crate::weather::Weather::load(
            &terrain.folder.join(name),
            start,
        )?)))
    }
    pub fn time(&self) -> f64 {
        self.tick as f64 * DT
    }
    /// Systems execute in registration order. Re-registering replaces in place.
    pub fn register_system(&mut self, name: &'static str, system: System) {
        if let Some(entry) = self.systems.iter_mut().find(|entry| entry.0 == name) {
            entry.1 = system;
        } else {
            self.systems.push((name, system));
        }
    }
    pub(crate) fn event(&mut self, text: String) {
        if self.events.len() == 40 {
            self.events.remove(0);
        }
        self.events.push(json!({"time":self.time(),"text":text}));
    }
    fn make_entity(
        spec: AssetSpec,
        defs: &BTreeMap<String, Definition>,
        terrain: &Terrain,
    ) -> Result<Entity> {
        let d = defs
            .get(&spec.platform_type)
            .context("Unknown asset type")?;
        let mut position = spec.position;
        let floor = terrain.sample(position);
        match d.domain {
            Domain::Ground => position[2] = floor + 1.5,
            Domain::Surface => position[2] = 0.,
            Domain::Air => position[2] = position[2].max(floor + d.clearance),
            Domain::Subsurface => {
                ensure!(
                    floor + d.clearance <= -5.,
                    "Insufficient water depth for submarine clearance"
                );
                position[2] = position[2].clamp(floor + d.clearance, -5.);
            }
        }
        let holding = spec.route.is_empty();
        let model = Model::new(d);
        let cruise_speed = spec.speed.unwrap_or(d.cruise_speed).clamp(0., d.max_speed);
        // Aircraft start airborne at cruise; everything else starts at rest.
        let speed = if model.kind == Kind::FixedWing {
            cruise_speed.max(d.cruise_speed)
        } else {
            0.
        };
        let (s, c) = spec.heading.to_radians().sin_cos();
        Ok(Entity {
            id: spec.id,
            name: spec.name,
            platform_type: spec.platform_type,
            domain: d.domain,
            team: spec.team,
            position,
            heading: spec.heading,
            speed,
            cruise_speed,
            max_speed: d.max_speed,
            velocity: [speed * s, speed * c, 0.],
            pitch: 0.,
            roll: 0.,
            throttle: 0.,
            model,
            gamma: 0.,
            yaw_rate: 0.,
            control: 0.,
            anchor: None,
            base: None,
            carrier: None,
            group: spec.group,
            detected: 0,
            sensor_range: d.sensor_range,
            weapons: d.weapons.clone(),
            fuel: 100.,
            status: if holding { "holding" } else { "patrolling" },
            holding,
            route: spec.route,
            road_path: Arc::new(Vec::new()),
            road_cursor: 0,
            road_stops: Arc::new(Vec::new()),
            road_loop_start: 0,
            waypoint: 0,
            r#loop: spec.r#loop,
        })
    }
    pub fn load(&mut self, config: &Value, terrain: Arc<Terrain>) -> Result<()> {
        ensure!(
            serde_json::to_vec(config)?.len() <= 2_000_000,
            "Content pack exceeds transport budget"
        );
        ensure!(
            serde_json::to_vec(&config["definitions"])?.len() <= 200000,
            "Platform library exceeds transport budget"
        );
        let defs = serde_json::from_value(config["definitions"].clone())?;
        let specs: Vec<AssetSpec> = serde_json::from_value(config["scenario"]["assets"].clone())?;
        ensure!(specs.len() <= MAX_ASSETS, "Maximum {MAX_ASSETS} assets");
        ensure!(
            specs.iter().all(|s| s.route.len() <= 500)
                && specs.iter().map(|s| s.route.len()).sum::<usize>() <= MAX_WAYPOINTS,
            "Waypoint budget exceeded"
        );
        let mut entities = specs
            .into_iter()
            .map(|s| Self::make_entity(s, &defs, &terrain))
            .collect::<Result<Vec<_>>>()?;
        let roads = if self
            .terrain
            .as_ref()
            .is_some_and(|old| Arc::ptr_eq(old, &terrain))
            && self.roads.is_some()
        {
            self.roads.clone()
        } else if entities
            .iter()
            .any(|e| e.domain == Domain::Ground && !e.route.is_empty())
        {
            crate::roads::RoadNetwork::load_optional(&terrain.folder)?
        } else {
            None
        };
        let mut blocked_roads = Vec::new();
        for entity in &mut entities {
            if let Err(error) = Self::plan_ground(entity, roads.as_deref(), &terrain) {
                // Older scenarios can contain authored off-road patrols. Keep
                // their editable orders, but never silently drive across fields
                // or fail the entire scenario because no road connects them.
                entity.road_path = Arc::new(vec![entity.position]);
                entity.status = "route blocked";
                blocked_roads.push(format!("Road route blocked: {}: {error}", entity.name));
            }
        }
        ensure!(
            entities.iter().map(|e| e.road_path.len()).sum::<usize>()
                <= crate::roads::MAX_ROAD_POINTS,
            "Road path budget exceeded"
        );
        let environment = Environment::read(config["scenario"].get("environment"))?;
        let weather = Self::weather(&config["scenario"], &terrain)?;
        if self
            .terrain
            .as_ref()
            .map(|t| t.folder != terrain.folder)
            .unwrap_or(true)
        {
            self.facilities = Arc::new(crate::logistics::load(&terrain)?);
            self.site_pack = crate::combat::load(&terrain)?;
        }
        let harbour = crate::harbour::HarbourSpec::read(&config["scenario"], &defs, &terrain)?
            .map(crate::harbour::HarbourState::new);
        self.harbour = harbour;
        self.environment = environment;
        self.weather = weather;
        self.entities = entities;
        self.roads = roads;
        self.initial = self.entities.clone();
        self.terrain = Some(terrain);
        self.typed_definitions = defs;
        self.definitions = config["definitions"].clone();
        self.scenario = config["scenario"].clone();
        self.restart();
        for message in blocked_roads {
            self.event(message);
        }
        Ok(())
    }
    fn restart(&mut self) {
        if let Some(harbour) = &mut self.harbour {
            harbour.reset();
        }
        self.tick = 0;
        self.sites.clone_from(&self.site_pack);
        self.missiles.clear();
        self.missile_seq = 0;
        self.rng = 0x9E37_79B9_7F4A_7C15;
        self.history.clear();
        self.sequence = 0;
        self.running = false;
        self.generation += 1;
        self.events.clear();
        self.event(format!(
            "Scenario loaded: {}",
            self.scenario["name"].as_str().unwrap_or("")
        ));
    }
    fn plan_ground(
        entity: &mut Entity,
        roads: Option<&crate::roads::RoadNetwork>,
        terrain: &Terrain,
    ) -> Result<()> {
        entity.road_path = Arc::new(Vec::new());
        entity.road_stops = Arc::new(Vec::new());
        entity.road_cursor = 0;
        entity.road_loop_start = 0;
        if entity.domain != Domain::Ground || entity.route.is_empty() {
            return Ok(());
        }
        if let Some(roads) = roads {
            let plan = roads.plan(entity.position, &entity.route, entity.r#loop, terrain)?;
            entity.road_path = Arc::new(plan.points);
            entity.road_stops = Arc::new(plan.stops);
            entity.road_loop_start = plan.loop_start;
            // The first path point is the current position, never a teleport.
            entity.road_cursor = usize::from(entity.road_path.len() > 1);
        }
        Ok(())
    }
    pub fn command(&mut self, c: &Value) -> Result<()> {
        let action = c["action"].as_str().context("Command requires an action")?;
        ensure!(self.terrain.is_some(), "Load a scenario first");
        if action.starts_with("harbour_") {
            let harbour = self
                .harbour
                .as_mut()
                .context("This scenario has no harbour exercise")?;
            let vessel = self
                .entities
                .iter_mut()
                .find(|e| e.id == harbour.vessel_id)
                .context("Harbour vessel is missing")?;
            let text = harbour.command(action, vessel)?;
            self.event(text);
            return Ok(());
        }
        if ["land", "takeoff", "dock", "undock", "embark", "disembark"].contains(&action) {
            let text = crate::logistics::command(self, action, c)?;
            self.event(text);
            return Ok(());
        }
        match action {
            "play" => {
                self.running = true;
                self.event("Simulation running".into());
            }
            "pause" => {
                self.running = false;
                self.event("Simulation paused".into());
            }
            "reset" => {
                self.entities.clone_from(&self.initial);
                self.restart();
            }
            "seek" => {
                let time = c["time"].as_f64().context("Seek needs a time")?;
                let i = self
                    .history
                    .iter()
                    .rposition(|f| f.tick as f64 * DT <= time + 1e-9)
                    .context("Nothing recorded that early")?;
                self.history.truncate(i + 1);
                let f = self.history[i].clone();
                (self.tick, self.entities, self.sites, self.missiles) =
                    (f.tick, f.entities, f.sites, f.missiles);
                (self.missile_seq, self.rng, self.events, self.harbour) =
                    (f.missile_seq, f.rng, f.events, f.harbour);
                self.running = false;
                self.revision += 1;
            }
            "rate" => {
                let rate = c["value"].as_u64().context("Rate must be 1, 4 or 16")?;
                ensure!([1, 4, 16].contains(&rate), "Rate must be 1, 4 or 16");
                self.rate = rate as u32;
            }
            "step" => {
                ensure!(!self.running, "Pause before stepping");
                for _ in 0..50 {
                    self.step();
                }
            }
            "spawn" => {
                ensure!(
                    self.entities.len() < MAX_ASSETS,
                    "Maximum {MAX_ASSETS} assets"
                );
                let spec = content::validate_asset(
                    &c["asset"],
                    &self.typed_definitions,
                    self.terrain.as_ref().unwrap(),
                )?;
                ensure!(
                    !self.entities.iter().any(|e| e.id == spec.id),
                    "Duplicate asset ID"
                );
                ensure!(
                    spec.route.len() <= 500
                        && spec.route.len()
                            + self.entities.iter().map(|e| e.route.len()).sum::<usize>()
                            <= MAX_WAYPOINTS,
                    "Waypoint budget exceeded"
                );
                let mut entity = Self::make_entity(
                    spec,
                    &self.typed_definitions,
                    self.terrain.as_ref().unwrap(),
                )?;
                if self.roads.is_none()
                    && entity.domain == Domain::Ground
                    && !entity.route.is_empty()
                {
                    self.roads = crate::roads::RoadNetwork::load_optional(
                        &self.terrain.as_ref().unwrap().folder,
                    )?;
                }
                Self::plan_ground(
                    &mut entity,
                    self.roads.as_deref(),
                    self.terrain.as_ref().unwrap(),
                )?;
                ensure!(
                    entity.road_path.len()
                        + self
                            .entities
                            .iter()
                            .map(|e| e.road_path.len())
                            .sum::<usize>()
                        <= crate::roads::MAX_ROAD_POINTS,
                    "Road path budget exceeded"
                );
                self.event(format!("Asset added: {}", entity.name));
                self.entities.push(entity);
            }
            "remove" | "hold" | "resume" | "speed" | "route" => {
                let id = c["id"].as_str().context("Asset ID is required")?;
                let index = self
                    .entities
                    .iter()
                    .position(|e| e.id == id)
                    .context("Unknown asset")?;
                crate::logistics::guard(&self.entities[index], action)?;
                if let Some(harbour) = &self.harbour {
                    ensure!(action!="remove"||harbour.vessel_id!=id,"This harbour exercise requires its launch; load another scenario to remove it");
                    if harbour.controls(id) {
                        ensure!(!["route", "remove"].contains(&action), "Finish or reset the harbour transit before editing its route or removing its vessel");
                        ensure!(
                            action != "resume" || harbour.stage != "berthed",
                            "Use Depart to leave the harbour berth"
                        );
                    }
                }
                match action {
                    "remove" => {
                        let e = self.entities.remove(index);
                        self.event(format!("Asset removed: {}", e.name));
                    }
                    "route" => {
                        let mut spec = serde_json::to_value(&self.entities[index])?;
                        spec["speed"] = json!(self.entities[index].cruise_speed);
                        spec["route"] = c["points"].clone();
                        let route = content::validate_asset(
                            &spec,
                            &self.typed_definitions,
                            self.terrain.as_ref().unwrap(),
                        )?
                        .route;
                        ensure!(
                            route.len() <= 500
                                && route.len()
                                    + self
                                        .entities
                                        .iter()
                                        .filter(|e| e.id != id)
                                        .map(|e| e.route.len())
                                        .sum::<usize>()
                                    <= MAX_WAYPOINTS,
                            "Waypoint budget exceeded"
                        );
                        let mut planned = self.entities[index].clone();
                        if self.roads.is_none()
                            && planned.domain == Domain::Ground
                            && !route.is_empty()
                        {
                            self.roads = crate::roads::RoadNetwork::load_optional(
                                &self.terrain.as_ref().unwrap().folder,
                            )?;
                        }
                        planned.route = route;
                        if let Some(v) = c["loop"].as_bool() {
                            planned.r#loop = v;
                        }
                        Self::plan_ground(
                            &mut planned,
                            self.roads.as_deref(),
                            self.terrain.as_ref().unwrap(),
                        )?;
                        ensure!(
                            planned.road_path.len()
                                + self
                                    .entities
                                    .iter()
                                    .enumerate()
                                    .filter(|(i, _)| *i != index)
                                    .map(|(_, e)| e.road_path.len())
                                    .sum::<usize>()
                                <= crate::roads::MAX_ROAD_POINTS,
                            "Road path budget exceeded"
                        );
                        self.entities[index] = planned;
                        let e = &mut self.entities[index];
                        e.base = None;
                        e.waypoint = 0;
                        e.anchor = None;
                        e.holding = e.route.is_empty();
                        e.status = if e.holding { "holding" } else { "patrolling" };
                        let name = e.name.clone();
                        self.event(format!("Route updated: {name}"));
                    }
                    "speed" => {
                        let e = &mut self.entities[index];
                        e.cruise_speed = content::number(&c["value"], "speed", 0., e.max_speed)?;
                    }
                    _ => {
                        let e = &mut self.entities[index];
                        e.holding = action == "hold";
                        if e.holding {
                            e.base = None;
                        }
                        e.anchor = e.holding.then_some(e.position);
                        e.status = if e.holding { "holding" } else { "patrolling" };
                        let text = format!(
                            "{} {}",
                            e.name,
                            if e.holding {
                                "holding position"
                            } else {
                                "resuming route"
                            }
                        );
                        self.event(text);
                    }
                }
            }
            _ => bail!("Unknown command"),
        }
        Ok(())
    }
    pub fn step(&mut self) {
        for index in 0..self.systems.len() {
            let system = self.systems[index].1;
            system(self, DT);
        }
        self.tick += 1;
    }
    // Serialize borrowed state directly; avoid constructing/cloning a JSON tree per tick.
    pub fn snapshot(&mut self) -> Snapshot<'_> {
        let seq = self.sequence;
        self.sequence += 1;
        Snapshot {
            r#type: "world",
            generation: self.generation,
            seq,
            tick: self.tick,
            time: self.time(),
            running: self.running,
            rate: self.rate,
            scenario: &self.scenario,
            harbour: self.harbour.as_ref(),
            assets: &self.entities,
            missiles: &self.missiles,
            history: self.recorded(),
            events: &self.events,
            sensor_time: crate::timestamp(),
            definitions: &self.definitions,
            facilities: &self.facilities,
            terrain: self.terrain.as_ref().map(|t| &t.metadata),
        }
    }
}

/// Simulated seconds between saved states, and the most kept; past that,
/// every other one is dropped so the whole run stays reachable, more coarsely.
const RECORD_EVERY: f64 = 10.;
const RECORDS: usize = 720;

#[derive(Clone)]
struct Frame {
    tick: u64,
    entities: Vec<Entity>,
    sites: Vec<crate::combat::Site>,
    missiles: Vec<crate::combat::Missile>,
    missile_seq: u64,
    rng: u64,
    events: Vec<Value>,
    harbour: Option<crate::harbour::HarbourState>,
}

/// Runs last, so a frame holds the state after a whole tick.
fn history_system(world: &mut World, _dt: f64) {
    // Saved at tick 0 too: the state a seek to the start restores.
    if world.tick % (RECORD_EVERY / DT).round() as u64 != 0
        || world.history.last().is_some_and(|f| f.tick == world.tick)
    {
        return;
    }
    if world.history.len() >= RECORDS {
        let mut keep = false;
        world.history.retain(|_| {
            keep = !keep;
            keep
        });
    }
    world.history.push(Frame {
        tick: world.tick,
        entities: world.entities.clone(),
        sites: world.sites.clone(),
        missiles: world.missiles.clone(),
        missile_seq: world.missile_seq,
        rng: world.rng,
        events: world.events.clone(),
        harbour: world.harbour.clone(),
    });
}

impl World {
    /// Sim-time span a seek can reach: the oldest saved state to now.
    fn recorded(&self) -> [f64; 2] {
        let start = self
            .history
            .first()
            .map_or(self.time(), |f| f.tick as f64 * DT);
        [start, self.time()]
    }
    /// Per-tick state only: no scenario, definitions, terrain or routes.
    /// Valid only against a full snapshot with the same assets and routes.
    pub fn motion(&mut self) -> Motion<'_> {
        let seq = self.sequence;
        self.sequence += 1;
        Motion {
            r#type: "motion",
            generation: self.generation,
            seq,
            tick: self.tick,
            time: self.time(),
            running: self.running,
            rate: self.rate,
            harbour: self.harbour.as_ref(),
            fields: &MOTION_FIELDS,
            assets: self.entities.iter().map(Moving::from).collect(),
            missiles: &self.missiles,
            history: self.recorded(),
            events: &self.events,
            sensor_time: crate::timestamp(),
        }
    }
}

#[derive(Serialize)]
pub struct Motion<'a> {
    r#type: &'static str,
    generation: u64,
    pub seq: u64,
    tick: u64,
    time: f64,
    running: bool,
    rate: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    harbour: Option<&'a crate::harbour::HarbourState>,
    fields: &'static [&'static str],
    assets: Vec<Moving<'a>>,
    missiles: &'a [crate::combat::Missile],
    history: [f64; 2],
    events: &'a [Value],
    pub sensor_time: f64,
}

#[derive(Serialize)]
pub struct Snapshot<'a> {
    r#type: &'static str,
    generation: u64,
    pub seq: u64,
    tick: u64,
    time: f64,
    running: bool,
    rate: u32,
    scenario: &'a Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    harbour: Option<&'a crate::harbour::HarbourState>,
    assets: &'a [Entity],
    missiles: &'a [crate::combat::Missile],
    history: [f64; 2],
    events: &'a [Value],
    pub sensor_time: f64,
    definitions: &'a Value,
    facilities: &'a [crate::logistics::Facility],
    terrain: Option<&'a Value>,
}

fn navigation_system(world: &mut World, dt: f64) {
    let mut events = Vec::new();
    let mut complete = false;
    if let Some(harbour) = &mut world.harbour {
        let stage = harbour.stage;
        if let Some(vessel) = world
            .entities
            .iter_mut()
            .find(|e| e.id == harbour.vessel_id)
        {
            complete = harbour.step(vessel, dt, &mut events);
        }
        if harbour.stage != stage {
            world.revision += 1;
        }
    }
    for event in events {
        world.event(event);
    }
    if complete {
        world.running = false;
    }
    let Some(terrain) = world.terrain.clone() else {
        return;
    };
    let (base, harbour, time) = (world.environment, world.harbour.as_ref(), world.time());
    let weather = world.weather.clone();
    let mut reports = Vec::new();
    for entity in &mut world.entities {
        if harbour.is_some_and(|h| {
            h.controls(&entity.id)
                || (h.vessel_id == entity.id && h.stage == "complete" && entity.holding)
        }) {
            continue;
        }
        let env = match &weather {
            Some(w) => w.at(&base, entity.position, time),
            None => base,
        };
        if let Some(text) = dynamics::step(entity, &terrain, &env, dt) {
            reports.push(format!("{}: {text}", entity.name));
        }
    }
    for text in reports {
        world.event(text);
    }
}
