use crate::content;
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path, sync::Arc};

pub const DT: f64 = 0.02;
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
    pub position: Position,
    pub heading: f64,
    pub speed: f64,
    pub cruise_speed: f64,
    pub max_speed: f64,
    pub fuel: f64,
    pub status: &'static str,
    pub holding: bool,
    pub route: Vec<Position>,
    pub waypoint: usize,
    pub r#loop: bool,
    #[serde(skip)]
    pub acceleration: f64,
    #[serde(skip)]
    pub turn_rate: f64,
    #[serde(skip)]
    pub climb_rate: f64,
    #[serde(skip)]
    pub endurance: f64,
    #[serde(skip)]
    pub clearance: f64,
}

pub struct Terrain {
    pub metadata: Value,
    pub width: usize,
    pub height: usize,
    pub width_meters: f64,
    pub height_meters: f64,
    pub zero_is_no_data: bool,
    elevations: Vec<f32>,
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
    pub definitions: Value,
    typed_definitions: BTreeMap<String, Definition>,
    pub scenario: Value,
    pub events: Vec<Value>,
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
            systems: vec![("navigation", navigation_system)],
            definitions: json!({}),
            scenario: json!({}),
            ..Self::default()
        }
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
    fn event(&mut self, text: String) {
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
        Ok(Entity {
            id: spec.id,
            name: spec.name,
            platform_type: spec.platform_type,
            domain: d.domain,
            team: spec.team,
            position,
            heading: spec.heading,
            speed: 0.,
            cruise_speed: spec.speed.unwrap_or(d.cruise_speed).clamp(0., d.max_speed),
            max_speed: d.max_speed,
            acceleration: d.acceleration,
            turn_rate: d.turn_rate,
            climb_rate: d.climb_rate,
            endurance: d.endurance,
            clearance: d.clearance,
            fuel: 100.,
            status: if holding { "holding" } else { "patrolling" },
            holding,
            route: spec.route,
            waypoint: 0,
            r#loop: spec.r#loop,
        })
    }
    pub fn load(&mut self, config: &Value, terrain: Arc<Terrain>) -> Result<()> {
        ensure!(
            serde_json::to_vec(config)?.len() <= 700000,
            "Content pack exceeds transport budget"
        );
        ensure!(
            serde_json::to_vec(&config["definitions"])?.len() <= 200000,
            "Platform library exceeds transport budget"
        );
        let defs = serde_json::from_value(config["definitions"].clone())?;
        let specs: Vec<AssetSpec> = serde_json::from_value(config["scenario"]["assets"].clone())?;
        ensure!(specs.len() <= 250, "Maximum 250 assets");
        ensure!(
            specs.iter().all(|s| s.route.len() <= 500)
                && specs.iter().map(|s| s.route.len()).sum::<usize>() <= 4000,
            "Waypoint budget exceeded"
        );
        let entities = specs
            .into_iter()
            .map(|s| Self::make_entity(s, &defs, &terrain))
            .collect::<Result<Vec<_>>>()?;
        self.entities = entities;
        self.initial = self.entities.clone();
        self.terrain = Some(terrain);
        self.typed_definitions = defs;
        self.definitions = config["definitions"].clone();
        self.scenario = config["scenario"].clone();
        self.restart();
        Ok(())
    }
    fn restart(&mut self) {
        if let Some(harbour) = &mut self.harbour {
            harbour.reset();
        }
        self.tick = 0;
        self.sequence = 0;
        self.running = false;
        self.generation += 1;
        self.events.clear();
        self.event(format!(
            "Scenario loaded: {}",
            self.scenario["name"].as_str().unwrap_or("")
        ));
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
                ensure!(self.entities.len() < 250, "Maximum 250 assets");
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
                            <= 4000,
                    "Waypoint budget exceeded"
                );
                let entity = Self::make_entity(
                    spec,
                    &self.typed_definitions,
                    self.terrain.as_ref().unwrap(),
                )?;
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
                                    <= 4000,
                            "Waypoint budget exceeded"
                        );
                        let e = &mut self.entities[index];
                        e.route = route;
                        e.waypoint = 0;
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
            events: &self.events,
            sensor_time: crate::timestamp(),
            definitions: &self.definitions,
            terrain: self.terrain.as_ref().map(|t| &t.metadata),
        }
    }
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
    events: &'a [Value],
    pub sensor_time: f64,
    definitions: &'a Value,
    terrain: Option<&'a Value>,
}

fn navigation_system(world: &mut World, dt: f64) {
    if let Some(terrain) = &world.terrain {
        for entity in &mut world.entities {
            navigate(entity, terrain, dt);
        }
    }
}

fn navigate(e: &mut Entity, t: &Terrain, dt: f64) {
    if e.holding || e.route.is_empty() || e.fuel <= 0. {
        e.speed = 0.;
        e.status = if e.fuel <= 0. {
            "fuel exhausted"
        } else {
            "holding"
        };
        return;
    }
    let mut target = e.route[e.waypoint];
    let dx = target[0] - e.position[0];
    let dn = target[1] - e.position[1];
    let distance = dx.hypot(dn);
    let current_floor = t.sample(e.position);
    let arrival_altitude = match e.domain {
        Domain::Ground => current_floor + 1.5,
        Domain::Surface => 0.,
        Domain::Air => target[2].max(current_floor + e.clearance),
        Domain::Subsurface => {
            if current_floor + e.clearance > -5. {
                e.status = "route blocked";
                e.speed = 0.;
                return;
            }
            target[2].clamp(current_floor + e.clearance, -5.)
        }
    };
    let horizontal_arrival = distance < 15_f64.max(e.speed * dt * 2.);
    let vertical_arrival =
        (e.position[2] - arrival_altitude).abs() < if e.domain == Domain::Air { 5. } else { 0.5 };
    if horizontal_arrival && vertical_arrival {
        if e.waypoint + 1 < e.route.len() {
            e.waypoint += 1;
        } else if e.r#loop {
            e.waypoint = 0;
        } else {
            e.holding = true;
            e.status = "route complete";
            e.speed = 0.;
            return;
        }
        target = e.route[e.waypoint];
    }
    let wanted = (target[0] - e.position[0])
        .atan2(target[1] - e.position[1])
        .to_degrees();
    let diff = wanted - e.heading;
    // C++ std::remainder uses ties-to-even, unlike Rust's % operator.
    let delta = diff - 360. * (diff / 360.).round_ties_even();
    e.heading = (e.heading + delta.clamp(-e.turn_rate * dt, e.turn_rate * dt) + 360.) % 360.;
    let target_speed = if horizontal_arrival && !vertical_arrival {
        0.
    } else {
        e.cruise_speed
            .min((2. * e.acceleration * distance.max(1.)).sqrt())
    };
    e.speed += (target_speed - e.speed).clamp(-e.acceleration * dt, e.acceleration * dt);
    let mut next = e.position;
    next[0] += e.heading.to_radians().sin() * e.speed * dt;
    next[1] += e.heading.to_radians().cos() * e.speed * dt;
    let floor = t.sample(next);
    if !t.contains(next)
        || match e.domain {
            Domain::Surface => floor > -e.clearance,
            Domain::Subsurface => floor + e.clearance > -5.,
            Domain::Ground => floor < 0. || (t.zero_is_no_data && floor == 0.),
            Domain::Air => false,
        }
    {
        e.speed = 0.;
        e.status = "route blocked";
        return;
    }
    match e.domain {
        Domain::Ground => next[2] = floor + 1.5,
        Domain::Surface => next[2] = 0.,
        Domain::Air | Domain::Subsurface => {
            let desired = if e.domain == Domain::Air {
                target[2].max(floor + e.clearance)
            } else {
                target[2].clamp(floor + e.clearance, -5.)
            };
            next[2] += (desired - next[2]).clamp(-e.climb_rate * dt, e.climb_rate * dt);
            next[2] = next[2].max(floor + e.clearance);
        }
    }
    e.position = next;
    e.status = "patrolling";
    e.fuel = (e.fuel - 100. / e.endurance * dt).max(0.);
}
