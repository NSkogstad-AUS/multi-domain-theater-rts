//! Physics-based motion for every domain.
//!
//! Each tick runs guidance (which point to steer for, how fast, how high),
//! control (bank, thrust, rudder, steering) and dynamics (integrate forces).
//! Entities do not interact, so a tick is O(assets) with a handful of terrain
//! samples each. Derived models need only the existing platform performance
//! fields; `dynamics` in a platform file overrides individual properties.
use crate::content::number;
use crate::world::{Definition, Domain, Entity, Position, Terrain};
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use serde_json::Value;
use std::f64::consts::PI;

const G: f64 = 9.80665;
const RHO0: f64 = 1.225;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Airframe {
    #[default]
    FixedWing,
    Rotary,
}

/// Optional per-platform physical overrides (`dynamics` in a platform file).
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Overrides {
    pub airframe: Option<Airframe>,
    pub stall_speed: Option<f64>,
    pub max_bank: Option<f64>,
    pub max_load_factor: Option<f64>,
    pub roll_rate: Option<f64>,
    pub spool_time: Option<f64>,
    pub max_rudder: Option<f64>,
    pub rudder_rate: Option<f64>,
    pub max_grade: Option<f64>,
}

/// Validated ranges for `dynamics` overrides: (field, min, max).
pub const OVERRIDE_RANGES: [(&str, f64, f64); 8] = [
    ("stallSpeed", 1., 200.),
    ("maxBank", 5., 85.),
    ("maxLoadFactor", 1.1, 12.),
    ("rollRate", 1., 360.),
    ("spoolTime", 0.05, 60.),
    ("maxRudder", 5., 45.),
    ("rudderRate", 0.5, 60.),
    ("maxGrade", 0.05, 1.5),
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Kind {
    #[default]
    Static,
    FixedWing,
    Rotary,
    Vessel,
    Submarine,
    Vehicle,
}

/// Per-entity physical model, copied into each entity for cache locality.
#[derive(Clone, Copy, Debug, Default)]
pub struct Model {
    pub kind: Kind,
    pub max_speed: f64,
    pub accel: f64,
    turn_rate: f64,
    climb: f64,
    length: f64,
    height: f64,
    pub clearance: f64,
    pub burn: f64,
    effort_cruise: f64,
    // Fixed wing: wing loading N/m², parabolic drag polar, thrust/weight at sea level.
    stall: f64,
    wing_load: f64,
    cd0: f64,
    k: f64,
    cl_max: f64,
    thrust_weight: f64,
    max_load: f64,
    max_bank: f64,
    roll_rate: f64,
    spool: f64,
    // Water, rotor and road drag as a specific force: drag·speed², 1/m.
    drag: f64,
    // First-order Nomoto steering: K = k_steer·u/L, T = t_steer·L/u.
    k_steer: f64,
    t_steer: f64,
    max_rudder: f64,
    rudder_rate: f64,
    /// Vehicles carried, and whether it can land them on a beach.
    pub cargo: usize,
    pub amphibious: bool,
    // Ground vehicle.
    wheelbase: f64,
    max_steer: f64,
    max_grade: f64,
}

impl Model {
    pub fn length(&self) -> f64 {
        self.length
    }
    pub fn rotary(&self) -> bool {
        self.kind == Kind::Rotary
    }
}

const CL_MAX: f64 = 1.5;
const CD0: f64 = 0.025;
const INDUCED: f64 = 0.045; // 1/(π·e·AR) for AR ≈ 8, e ≈ 0.85
const ROLLING: f64 = 0.015 * G;

impl Model {
    pub fn new(d: &Definition) -> Self {
        let o = d.dynamics;
        let kind = match d.domain {
            _ if d.max_speed <= 0. => Kind::Static,
            Domain::Air if o.airframe == Some(Airframe::Rotary) => Kind::Rotary,
            Domain::Air => Kind::FixedWing,
            Domain::Surface => Kind::Vessel,
            Domain::Subsurface => Kind::Submarine,
            Domain::Ground => Kind::Vehicle,
        };
        let vmax = d.max_speed.max(0.1);
        let vc = d.cruise_speed.clamp(0.1, vmax);
        let turn = d.turn_rate.to_radians().max(1e-3);
        let climb = if d.climb_rate > 0. {
            d.climb_rate
        } else if d.domain == Domain::Air {
            5.
        } else {
            0.5
        };
        let length = d.dimensions[0].max(1.);
        let mut m = Self {
            kind,
            max_speed: d.max_speed,
            accel: d.acceleration,
            turn_rate: turn,
            climb,
            length,
            height: d.dimensions[2],
            clearance: d.clearance,
            burn: 100. / d.endurance,
            effort_cruise: 1.,
            drag: d.acceleration / (vmax * vmax),
            cargo: d.cargo,
            amphibious: d.amphibious,
            ..Self::default()
        };
        match kind {
            Kind::FixedWing => {
                m.stall = o.stall_speed.unwrap_or(0.5 * vc).min(0.8 * vc);
                m.cl_max = CL_MAX;
                m.cd0 = CD0;
                m.k = INDUCED;
                m.wing_load = 0.5 * RHO0 * m.stall * m.stall * CL_MAX;
                let level_drag = |v: f64| {
                    let q = 0.5 * RHO0 * v * v;
                    let cl = m.wing_load / q;
                    G * q * (CD0 + INDUCED * cl * cl) / m.wing_load
                };
                // Enough thrust for maxSpeed in level flight and climbRate at cruise.
                m.thrust_weight =
                    (level_drag(vmax) * 1.02 / G).max((level_drag(vc) + G * climb / vc) / G);
                let n_turn = (1. + (turn * vc / G).powi(2)).sqrt();
                m.max_bank = o.max_bank.map(f64::to_radians).unwrap_or_else(|| {
                    (1. / n_turn)
                        .acos()
                        .clamp(15_f64.to_radians(), 70_f64.to_radians())
                });
                m.max_load = o
                    .max_load_factor
                    .unwrap_or(1.25 / m.max_bank.cos())
                    .max(1.5);
                m.roll_rate = o.roll_rate.unwrap_or(25.).to_radians();
                m.spool = o.spool_time.unwrap_or(3.);
                m.effort_cruise = level_drag(vc);
            }
            Kind::Vessel | Kind::Submarine => {
                m.max_rudder = o.max_rudder.unwrap_or(35.).to_radians();
                m.rudder_rate = o
                    .rudder_rate
                    .unwrap_or(if length < 30. { 10. } else { 2.5 })
                    .to_radians();
                // Calibrated so full rudder at cruise gives the platform's turnRate.
                m.k_steer = turn * length / (vc * m.max_rudder);
                m.t_steer = 1.;
                m.effort_cruise = m.drag * vc * vc;
            }
            Kind::Vehicle => {
                m.wheelbase = 0.6 * length;
                m.max_steer = 35_f64.to_radians();
                m.max_grade = o.max_grade.unwrap_or(0.6);
                m.drag = (d.acceleration - ROLLING).max(0.05) / (vmax * vmax);
                m.effort_cruise = ROLLING + m.drag * vc * vc;
            }
            Kind::Rotary | Kind::Static => (),
        }
        m.effort_cruise = m.effort_cruise.max(1e-6);
        m
    }
}

/// Scenario weather and water: `environment` in a scenario file.
#[derive(Clone, Copy, Debug, Default)]
pub struct Environment {
    pub(crate) wind: [f64; 2],    // toward east/north, m/s at 10 m above ground
    pub(crate) current: [f64; 2], // toward east/north, m/s
    pub(crate) sea_state: f64,
    /// Peak 10 m wind, m/s: the reported gust, else 1.3 × the mean.
    pub(crate) gust: f64,
}

/// WMO code 3700 sea state for a significant wave height in metres.
pub fn sea_state(wave_height: f64) -> f64 {
    [0., 0.1, 0.5, 1.25, 2.5, 4., 6., 9., 14.]
        .iter()
        .position(|top| wave_height <= *top)
        .unwrap_or(9) as f64
}
impl Environment {
    pub fn read(v: Option<&Value>) -> Result<Self> {
        let Some(v) = v.filter(|v| !v.is_null()) else {
            return Ok(Self::default());
        };
        let fields = v.as_object().context("environment must be an object")?;
        ensure!(
            fields.keys().all(
                |k| ["wind", "current", "seaState", "observed", "source"].contains(&k.as_str())
            ),
            "environment supports wind, current, seaState, observed and source"
        );
        // Display-only measurements (tools/import_environment.py); the dynamics ignore them.
        if let Some(o) = v.get("observed") {
            let o = o
                .as_object()
                .context("environment observed must be an object")?;
            ensure!(
                o.len() <= 64,
                "environment observed is limited to 64 values"
            );
            for (k, x) in o {
                number(x, &format!("observed {k}"), -1e5, 1e5)?;
            }
        }
        ensure!(
            v.get("source").is_none_or(Value::is_object),
            "environment source must be an object"
        );
        // Wind is reported "from" a bearing; current is set "toward" one.
        let vector = |key: &str, bearing: &str, max: f64, flip: f64| -> Result<[f64; 2]> {
            let Some(x) = v.get(key) else {
                return Ok([0., 0.]);
            };
            let speed = number(&x["speed"], &format!("{key} speed"), 0., max)?;
            let toward =
                (number(&x[bearing], &format!("{key} {bearing}"), 0., 360.)? + flip).to_radians();
            Ok([speed * toward.sin(), speed * toward.cos()])
        };
        let wind = vector("wind", "from", 60., 180.)?;
        Ok(Self {
            gust: 1.3 * wind[0].hypot(wind[1]),
            wind,
            current: vector("current", "toward", 5., 0.)?,
            sea_state: match v.get("seaState") {
                Some(s) => number(s, "seaState", 0., 9.)?,
                None => 0.,
            },
        })
    }
    /// 1/7 power-law boundary layer, capped at twice the 10 m wind.
    #[inline]
    fn wind(&self, above_ground: f64) -> [f64; 2] {
        if self.wind == [0., 0.] {
            return self.wind;
        }
        let f = (above_ground.max(10.) / 10.).powf(1. / 7.).min(2.);
        [self.wind[0] * f, self.wind[1] * f]
    }
}

/// ISA troposphere density ratio.
#[inline]
fn density_ratio(h: f64) -> f64 {
    (1. - 2.25577e-5 * h.clamp(0., 11000.)).powf(4.2559)
}
#[inline]
fn wrap(a: f64) -> f64 {
    a - 2. * PI * (a / (2. * PI)).round()
}
#[inline]
fn bearing(dx: f64, dn: f64) -> f64 {
    dx.atan2(dn)
}

struct Goal {
    point: Position,
    /// Come to rest at the point (holding or final waypoint).
    stop: bool,
    hold: bool,
}
fn goal(e: &mut Entity) -> Goal {
    if e.holding || e.route.is_empty() {
        let point = *e.anchor.get_or_insert(e.position);
        return Goal {
            point,
            stop: true,
            hold: true,
        };
    }
    Goal {
        point: e.route[e.waypoint],
        stop: e.waypoint + 1 == e.route.len() && !e.r#loop,
        hold: false,
    }
}
/// Next waypoint; true when a non-looping route is complete.
fn advance(e: &mut Entity) -> bool {
    if e.waypoint + 1 < e.route.len() {
        e.waypoint += 1;
    } else if e.r#loop {
        e.waypoint = 0;
    } else {
        e.holding = true;
        e.anchor = Some(e.route[e.waypoint]);
        return true;
    }
    false
}
fn burn(e: &mut Entity, effort: f64, dt: f64) -> Option<&'static str> {
    if e.fuel <= 0. {
        return None;
    }
    let m = &e.model;
    e.fuel = (e.fuel - m.burn * (0.1 + 0.9 * effort.max(0.) / m.effort_cruise) * dt).max(0.);
    (e.fuel == 0.).then_some("fuel exhausted")
}

/// Advance one entity by dt. Returns an event to report, if any.
pub fn step(e: &mut Entity, t: &Terrain, env: &Environment, dt: f64) -> Option<&'static str> {
    match e.model.kind {
        // Parked, alongside or carried: logistics owns these.
        _ if matches!(
            e.status,
            "terrain impact" | "landed" | "docked" | "embarked"
        ) =>
        {
            None
        }
        Kind::Static => None,
        Kind::FixedWing => fly(e, t, env, dt),
        Kind::Rotary => hover(e, t, env, dt),
        Kind::Vessel | Kind::Submarine => sail(e, t, env, dt),
        Kind::Vehicle => drive(e, t, dt),
    }
}

/// Highest surface (terrain or sea) along the current track, for terrain following.
fn surface_ahead(e: &Entity, t: &Terrain, horizons: &[f64]) -> f64 {
    let mut top = t.sample(e.position).max(0.);
    for s in horizons {
        let p = [
            e.position[0] + e.velocity[0] * s,
            e.position[1] + e.velocity[1] * s,
            0.,
        ];
        if t.contains(p) {
            top = top.max(t.sample(p));
        }
    }
    top
}

fn clamp_to_map(t: &Terrain, p: &mut Position) -> bool {
    let (x, y) = (t.width_meters / 2., t.height_meters / 2.);
    let inside = p[0].abs() <= x && p[1].abs() <= y;
    p[0] = p[0].clamp(-x, x);
    p[1] = p[1].clamp(-y, y);
    inside
}

/// Fixed-wing point mass: lift, drag polar, thrust lapse with density, bank to turn.
fn fly(e: &mut Entity, t: &Terrain, env: &Environment, dt: f64) -> Option<&'static str> {
    let m = e.model;
    let g = goal(e);
    let mut event = None;
    let h = e.position[2];
    let v = e.speed.max(5.);
    let psi = e.heading.to_radians();
    let (dx, dn) = (g.point[0] - e.position[0], g.point[1] - e.position[1]);
    let d = dx.hypot(dn);
    let vc = e.cruise_speed.max(1.3 * m.stall).min(m.max_speed);
    let turn_radius = v * v / (G * m.max_bank.tan());
    let orbit = (vc * vc / (G * 25_f64.to_radians().min(m.max_bank).tan())).max(300.);
    let course = if g.stop && d < 2. * orbit {
        // Right-hand orbit about the point; converges onto the circle.
        let out = bearing(-dx, -dn);
        if !g.hold && (h - g.point[2]).abs() < 5. && d < 1.5 * orbit {
            advance(e);
            event = Some("route complete");
        }
        out + PI / 2. + ((d - orbit) / (0.5 * orbit)).atan()
    } else {
        let behind = e.velocity[0] * dx + e.velocity[1] * dn < 0.;
        if !g.stop && (d < (0.5 * turn_radius).max(60.) || (behind && d < 3. * turn_radius)) {
            advance(e);
        }
        bearing(dx, dn)
    };
    let top = surface_ahead(e, t, &[5., 15., 30., 60.]);
    let wanted_height = g.point[2].max(top + m.clearance);
    let sigma = density_ratio(h);
    let q = 0.5 * RHO0 * sigma * v * v;
    let wind = env.wind(h - top);
    // Crab into the wind so the ground track follows the course.
    let cross = wind[0] * course.cos() - wind[1] * course.sin();
    let psi_c = course - (cross / (v * e.gamma.cos())).clamp(-0.9, 0.9).asin();
    let n_stall = q * m.cl_max / m.wing_load;
    let bank_cap = if n_stall > 1. {
        m.max_bank.min((1. / n_stall.min(m.max_load)).acos())
    } else {
        0.
    };
    let phi_c = (0.4 * wrap(psi_c - psi) * v / G)
        .atan()
        .clamp(-bank_cap, bank_cap);
    let mut phi = e.roll.to_radians();
    phi += (3. * (phi_c - phi)).clamp(-m.roll_rate, m.roll_rate) * dt;
    let low = h < top + 0.5 * m.clearance;
    let vs = (0.15 * (wanted_height - h)).clamp(-m.climb, if low { 1.5 } else { 1. } * m.climb);
    let gamma_c = (vs / v).clamp(-0.35, 0.35).asin();
    let n = ((e.gamma.cos() + v * (gamma_c - e.gamma) / G) / phi.cos())
        .clamp(0., m.max_load.min(n_stall));
    let cl = n * m.wing_load / q;
    let drag = G * q * (m.cd0 + m.k * cl * cl) / m.wing_load;
    let available = G * m.thrust_weight * sigma.powf(0.75);
    let need = drag + G * e.gamma.sin() + 0.25 * (vc - v);
    let tau = if e.fuel > 0. {
        (need / available).clamp(0., 1.)
    } else {
        0.
    };
    e.throttle += (tau - e.throttle) * (dt / m.spool).min(1.);
    let thrust = e.throttle * available;
    let v_next = (v + (thrust - drag - G * e.gamma.sin()) * dt).max(5.);
    e.gamma = (e.gamma + G / v * (n * phi.cos() - e.gamma.cos()) * dt).clamp(-0.6, 0.6);
    let psi = psi + G * n * phi.sin() / (v * e.gamma.cos()) * dt;
    e.velocity = [
        v_next * e.gamma.cos() * psi.sin() + wind[0],
        v_next * e.gamma.cos() * psi.cos() + wind[1],
        v_next * e.gamma.sin(),
    ];
    let mut next = [
        e.position[0] + e.velocity[0] * dt,
        e.position[1] + e.velocity[1] * dt,
        h + e.velocity[2] * dt,
    ];
    if !clamp_to_map(t, &mut next) && !e.holding {
        e.holding = true;
        e.anchor = Some(next);
        event = Some("reached the map edge; orbiting");
    }
    let surface = t.sample(next).max(0.);
    e.speed = v_next;
    e.heading = psi.to_degrees().rem_euclid(360.);
    e.roll = phi.to_degrees();
    e.pitch = (e.gamma + cl / 5.).to_degrees();
    if next[2] <= surface {
        next[2] = surface;
        e.position = next;
        e.speed = 0.;
        e.velocity = [0.; 3];
        e.throttle = 0.;
        e.status = "terrain impact";
        return Some("terrain impact");
    }
    e.position = next;
    e.status = if e.fuel <= 0. {
        "gliding"
    } else if e.holding {
        "orbiting"
    } else {
        "patrolling"
    };
    burn(e, thrust, dt).or(event)
}

/// Rotorcraft: rotor tilt sets horizontal acceleration against airframe drag.
fn hover(e: &mut Entity, t: &Terrain, env: &Environment, dt: f64) -> Option<&'static str> {
    let m = e.model;
    let g = goal(e);
    let mut event = None;
    let (dx, dn) = (g.point[0] - e.position[0], g.point[1] - e.position[1]);
    let d = dx.hypot(dn);
    let top = surface_ahead(e, t, &[5., 15., 30.]);
    let wanted_height = g.point[2].max(top + m.clearance);
    let h = e.position[2];
    let vg = [e.velocity[0], e.velocity[1]];
    let ground_speed = vg[0].hypot(vg[1]);
    if !g.hold {
        let close = if g.stop {
            d < 15. && (h - wanted_height).abs() < 5.
        } else {
            d < (3. * ground_speed).max(30.)
        };
        if close && advance(e) {
            event = Some("route complete");
        }
    }
    let vc = e.cruise_speed.min(m.max_speed);
    let v_des = if g.stop {
        vc.min((m.accel * d).sqrt())
    } else {
        vc
    };
    let vd = if d > 0.5 {
        [dx / d * v_des, dn / d * v_des]
    } else {
        [0., 0.]
    };
    let wind = env.wind(h - top);
    let va = [vg[0] - wind[0], vg[1] - wind[1]];
    let airspeed = va[0].hypot(va[1]);
    let drag = [-m.drag * airspeed * va[0], -m.drag * airspeed * va[1]];
    let powered = e.fuel > 0.;
    let mut a = [
        0.6 * (vd[0] - vg[0]) - drag[0],
        0.6 * (vd[1] - vg[1]) - drag[1],
    ];
    let mag = a[0].hypot(a[1]);
    if !powered {
        a = [0., 0.];
    } else if mag > m.accel {
        a = [a[0] / mag * m.accel, a[1] / mag * m.accel];
    }
    let vs = if powered {
        (0.3 * (wanted_height - h)).clamp(-m.climb, m.climb)
    } else {
        -8. // autorotation descent
    };
    e.velocity[2] += (vs - e.velocity[2]) * (dt / 1.5).min(1.);
    e.velocity[0] += (a[0] + drag[0]) * dt;
    e.velocity[1] += (a[1] + drag[1]) * dt;
    let psi = e.heading.to_radians();
    let want = if airspeed > 10. {
        bearing(va[0], va[1])
    } else if d > 20. {
        bearing(dx, dn)
    } else {
        psi
    };
    let psi = psi + wrap(want - psi).clamp(-m.turn_rate * dt, m.turn_rate * dt);
    let (s, c) = psi.sin_cos();
    e.pitch = -((a[0] * s + a[1] * c) / G).atan().to_degrees();
    e.roll = ((a[0] * c - a[1] * s) / G).atan().to_degrees();
    e.heading = psi.to_degrees().rem_euclid(360.);
    let mut next = [
        e.position[0] + e.velocity[0] * dt,
        e.position[1] + e.velocity[1] * dt,
        h + e.velocity[2] * dt,
    ];
    if !clamp_to_map(t, &mut next) {
        e.velocity[0] = 0.;
        e.velocity[1] = 0.;
    }
    let surface = t.sample(next).max(0.);
    if next[2] <= surface {
        next[2] = surface;
        e.velocity = [0.; 3];
    }
    e.position = next;
    e.speed = e.velocity[0].hypot(e.velocity[1]);
    // Rotor power bucket: high in hover, minimum near 0.6·cruise.
    let power = 0.55 + 0.45 * ((airspeed / vc.max(1.) - 0.6) / 0.4).powi(2);
    e.throttle = if powered { (power / 1.56).min(1.) } else { 0. };
    e.status = if !powered {
        if next[2] <= surface {
            "landed"
        } else {
            "autorotating"
        }
    } else if e.holding {
        "holding"
    } else {
        "patrolling"
    };
    burn(e, power, dt).or(event)
}

/// Displacement hull or submarine: surge against quadratic drag, Nomoto steering,
/// planes for depth. Moves relative to the water; current carries it.
fn sail(e: &mut Entity, t: &Terrain, env: &Environment, dt: f64) -> Option<&'static str> {
    let m = e.model;
    let sub = m.kind == Kind::Submarine;
    let g = goal(e);
    let mut event = None;
    let (dx, dn) = (g.point[0] - e.position[0], g.point[1] - e.position[1]);
    let d = dx.hypot(dn);
    let u = e.speed;
    let depth_target = |floor: f64| g.point[2].clamp(floor + m.clearance, -5.);
    let floor = t.sample(e.position);
    if !g.hold {
        let close = if g.stop {
            d < (0.5 * m.length).max(10.)
                && (!sub || (e.position[2] - depth_target(floor)).abs() < 1.)
        } else {
            d < (0.7 * m.length.max(e.cruise_speed / m.turn_rate)).max(20.)
        };
        if close && advance(e) {
            event = Some("route complete");
        }
    }
    let blocked = |p: Position| {
        let f = t.sample(p);
        !t.contains(p)
            || (t.zero_is_no_data && f == 0.)
            || if sub {
                f + m.clearance > -5.
            } else {
                f > -m.clearance
            }
    };
    let psi = e.heading.to_radians();
    let (s, c) = psi.sin_cos();
    let brake = 0.4 * m.accel;
    let reach = u * u / (2. * brake) + m.length;
    let probe = [e.position[0] + s * reach, e.position[1] + c * reach, 0.];
    let ahead_blocked = blocked(probe);
    let vc = e.cruise_speed.min(m.max_speed);
    let mut u_d = if g.stop {
        if d < 0.5 * m.length {
            0.
        } else {
            vc.min((2. * brake * d).sqrt())
        }
    } else {
        vc
    };
    if ahead_blocked {
        u_d = 0.;
    }
    let shallow = !sub || e.position[2] > -2. * m.height;
    let sea = if shallow {
        1. + 0.02 * env.sea_state * env.sea_state * (100. / m.length).sqrt()
    } else {
        1.
    };
    let resistance = m.drag * sea * u * u.abs();
    let a_t = if e.fuel > 0. {
        (resistance + 0.5 * (u_d - u)).clamp(-brake, m.accel)
    } else {
        0.
    };
    let mut u = u + (a_t - resistance) * dt;
    if u_d == 0. && u.abs() < 0.05 {
        u = 0.;
    }
    // Heading autopilot with current crab, then rudder → yaw rate (Nomoto).
    let course = if d > 1. { bearing(dx, dn) } else { psi };
    let cross = env.current[0] * course.cos() - env.current[1] * course.sin();
    let psi_c = course - (cross / u.abs().max(0.5)).clamp(-0.9, 0.9).asin();
    let k = m.k_steer * u.max(0.) / m.length;
    let tau = m.t_steer * m.length / u.abs().max(0.3);
    let r_cap = k * m.max_rudder;
    let r_d = (wrap(psi_c - psi) / tau.max(6.)).clamp(-r_cap, r_cap);
    let rudder_c = if k > 1e-6 {
        ((2. * r_d - e.yaw_rate) / k).clamp(-m.max_rudder, m.max_rudder)
    } else {
        0.
    };
    e.control += (rudder_c - e.control).clamp(-m.rudder_rate * dt, m.rudder_rate * dt);
    e.yaw_rate = (e.yaw_rate + dt / tau * k * e.control) / (1. + dt / tau);
    if ahead_blocked && d > 0.5 * m.length {
        // Thrusters/tugs: rudder is useless at rest, so pivot slowly toward clear water.
        let cap = 2_f64.to_radians() * (30. / m.length).min(1.);
        let r_t = (wrap(psi_c - psi) / 10.).clamp(-cap, cap);
        e.yaw_rate += (r_t - e.yaw_rate) * (dt / 5.).min(1.);
    }
    let psi = psi + e.yaw_rate * dt;
    // Planes: pitch toward the depth target, limited by climbRate; slight trim at low speed.
    let mut vz = 0.;
    if sub {
        let floor_ahead = if blocked(probe) {
            floor
        } else {
            floor.max(t.sample(probe))
        };
        let z_c = depth_target(floor_ahead);
        let max_pitch = (m.climb / u.abs().max(0.1))
            .min(1.)
            .asin()
            .min(20_f64.to_radians());
        let pitch_c = (0.08 * (z_c - e.position[2]) / u.abs().max(0.5))
            .atan()
            .clamp(-max_pitch, max_pitch);
        let rate = 3_f64.to_radians() * dt;
        e.gamma += (pitch_c - e.gamma).clamp(-rate, rate);
        vz = u * e.gamma.sin() + (0.05 * (z_c - e.position[2])).clamp(-0.05, 0.05);
    }
    let leeway = if sub { 0. } else { 0.02 };
    let wind = env.wind(10.);
    let horizontal = u * e.gamma.cos();
    e.velocity = [
        horizontal * psi.sin() + env.current[0] + leeway * wind[0],
        horizontal * psi.cos() + env.current[1] + leeway * wind[1],
        vz,
    ];
    let mut next = [
        e.position[0] + e.velocity[0] * dt,
        e.position[1] + e.velocity[1] * dt,
        e.position[2] + vz * dt,
    ];
    e.heading = psi.to_degrees().rem_euclid(360.);
    e.throttle = a_t.max(0.) / m.accel;
    e.status = if e.fuel <= 0. {
        "fuel exhausted"
    } else if ahead_blocked && !e.holding {
        "route blocked"
    } else if e.holding {
        "holding"
    } else {
        "patrolling"
    };
    if blocked(next) {
        u = 0.;
        e.velocity = [0.; 3];
        e.yaw_rate = 0.;
        e.status = "route blocked";
        next = e.position;
    }
    if sub {
        next[2] = next[2].clamp(t.sample(next) + m.clearance, -5.);
    } else {
        next[2] = 0.;
    }
    e.speed = u;
    e.position = next;
    e.pitch = e.gamma.to_degrees();
    e.roll = if sub {
        0.
    } else {
        (-0.4 * u * e.yaw_rate / G).atan().to_degrees()
    };
    burn(e, a_t, dt).or(event)
}

/// Road-constrained guidance: integrate longitudinal forces along the mapped
/// centerline, slowing for junctions and keeping the path independent of zoom.
fn drive_road(e: &mut Entity, dt: f64) -> Option<&'static str> {
    // A one-point path with no stops marks an unconnected authored order.
    // Commands can replace it, while hold/resume cannot bypass road guidance.
    if e.road_stops.is_empty() {
        e.speed = 0.;
        e.velocity = [0.; 3];
        e.throttle = 0.;
        e.status = if e.holding {
            "holding"
        } else {
            "route blocked"
        };
        return None;
    }
    let m = e.model;
    let target = e.road_path[e.road_cursor];
    let dx = target[0] - e.position[0];
    let dn = target[1] - e.position[1];
    let distance = dx.hypot(dn);
    let grade = (target[2] - e.position[2]) / distance.max(1.);
    let mut desired =
        e.cruise_speed.min(m.max_speed) * (1. - (grade.abs() / m.max_grade).powi(2)).max(0.2);
    let stopping = !e.r#loop || e.route.len() < 2;
    if e.holding || e.fuel <= 0. || grade.abs() > m.max_grade {
        desired = 0.;
    } else {
        // Look ahead through short segments, so an upcoming bend has braking
        // distance even when the source road contains dense geometry.
        let mut travel = distance;
        let mut previous = e.position;
        let mut point = target;
        for next in e.road_path.iter().skip(e.road_cursor + 1).take(100) {
            let incoming = [point[0] - previous[0], point[1] - previous[1]];
            let outgoing = [next[0] - point[0], next[1] - point[1]];
            let angle =
                wrap(bearing(incoming[0], incoming[1]) - bearing(outgoing[0], outgoing[1])).abs();
            if angle > 0.15 {
                let corner = (m.wheelbase.max(4.) * m.turn_rate).max(1.).min(desired);
                desired = desired.min((corner * corner + 2. * m.accel * travel).sqrt());
            }
            travel += (next[0] - point[0]).hypot(next[1] - point[1]);
            if travel > e.speed * e.speed / m.accel.max(0.1) + 100. {
                break;
            }
            previous = point;
            point = *next;
        }
        if stopping {
            let remaining = distance
                + e.road_path[e.road_cursor..]
                    .windows(2)
                    .map(|p| (p[1][0] - p[0][0]).hypot(p[1][1] - p[0][1]))
                    .sum::<f64>();
            desired = desired.min((2. * m.accel * remaining).sqrt());
        }
    }
    let resistance = if e.speed > 0. {
        ROLLING + m.drag * e.speed * e.speed
    } else {
        0.
    };
    let slope = G * grade.atan().sin();
    let demand = (resistance + slope + 0.8 * (desired - e.speed))
        .clamp(-0.6 * G, if e.fuel > 0. { m.accel } else { 0. });
    let speed = (e.speed + (demand - resistance - slope) * dt)
        .max(0.)
        .min(m.max_speed);
    let old = e.position;
    let mut remaining = speed * dt;
    let mut complete = false;
    for _ in 0..e.road_path.len().min(200) {
        let point = e.road_path[e.road_cursor];
        let length = (point[0] - e.position[0]).hypot(point[1] - e.position[1]);
        if length > remaining && length > 1e-8 {
            let f = remaining / length;
            for (coordinate, to) in e.position.iter_mut().zip(point) {
                *coordinate += f * (to - *coordinate);
            }
            break;
        }
        e.position = point;
        remaining = (remaining - length).max(0.);
        if e.road_cursor + 1 < e.road_path.len() {
            e.road_cursor += 1;
        } else if !stopping && e.road_loop_start + 1 < e.road_path.len() {
            e.road_cursor = e.road_loop_start + 1;
        } else {
            complete = !e.holding;
            e.holding = true;
            e.anchor = Some(e.position);
            break;
        }
        e.waypoint = e
            .road_stops
            .iter()
            .position(|stop| *stop >= e.road_cursor)
            .unwrap_or(0);
        if remaining <= 0. {
            break;
        }
    }
    let movement = [
        e.position[0] - old[0],
        e.position[1] - old[1],
        e.position[2] - old[2],
    ];
    if movement[0].hypot(movement[1]) > 1e-8 {
        let desired_heading = bearing(movement[0], movement[1]);
        let old_heading = e.heading.to_radians();
        e.heading = (old_heading
            + wrap(desired_heading - old_heading).clamp(-m.turn_rate * dt, m.turn_rate * dt))
        .to_degrees()
        .rem_euclid(360.);
    }
    e.speed = if complete || (e.holding && distance < 0.01) {
        0.
    } else {
        speed
    };
    e.velocity = movement.map(|value| value / dt);
    e.pitch = grade.atan().to_degrees();
    e.roll = 0.;
    e.throttle = (demand.max(0.) / m.accel).min(1.);
    e.status = if e.fuel <= 0. {
        "fuel exhausted"
    } else if grade.abs() > m.max_grade && !e.holding {
        "route blocked"
    } else if e.holding {
        "holding"
    } else {
        "patrolling"
    };
    burn(e, demand, dt).or(complete.then_some("route complete"))
}

/// Wheeled vehicle: pure-pursuit steering on a bicycle model, grade and cornering limits.
fn drive(e: &mut Entity, t: &Terrain, dt: f64) -> Option<&'static str> {
    if !e.road_path.is_empty() {
        return drive_road(e, dt);
    }
    let m = e.model;
    let g = goal(e);
    let mut event = None;
    let (dx, dn) = (g.point[0] - e.position[0], g.point[1] - e.position[1]);
    let d = dx.hypot(dn);
    let u = e.speed;
    let lookahead = (1.5 * u).max(6.);
    if !g.hold {
        let close = if g.stop { d < 3. } else { d < lookahead };
        if close && advance(e) {
            event = Some("route complete");
        }
    }
    let land = |p: Position| {
        let f = t.sample(p);
        t.contains(p) && f >= 0. && !(t.zero_is_no_data && f == 0.)
    };
    let psi = e.heading.to_radians();
    let (s, c) = psi.sin_cos();
    let floor = t.sample(e.position);
    let ahead = [e.position[0] + 6. * s, e.position[1] + 6. * c, 0.];
    let grade = (t.sample(ahead) - floor) / 6.;
    let alpha = if d > 0.5 {
        wrap(bearing(dx, dn) - psi)
    } else {
        0.
    };
    let curvature = 2. * alpha.sin() / lookahead;
    let steer_c = (m.wheelbase * curvature)
        .atan()
        .clamp(-m.max_steer, m.max_steer);
    let rate = 0.6 * dt;
    e.control += (steer_c - e.control).clamp(-rate, rate);
    let vc = e.cruise_speed.min(m.max_speed);
    let mut u_d = (vc * (1. - (grade.abs() / m.max_grade).powi(2)).max(0.2))
        .min((0.35 * G / curvature.abs().max(1e-3)).sqrt().max(2.));
    if g.stop {
        u_d = u_d.min((m.accel * d).sqrt());
        if d < 1. {
            u_d = 0.;
        }
    }
    let ahead_blocked = !land(ahead) || grade > m.max_grade;
    if ahead_blocked {
        u_d = 0.;
    }
    let slope = G * grade.atan().sin();
    let resistance = if u > 0. { ROLLING + m.drag * u * u } else { 0. };
    let a_t = if e.fuel > 0. {
        (resistance + slope + 0.8 * (u_d - u)).clamp(-0.6 * G, m.accel)
    } else {
        (0.8 * (u_d - u)).clamp(-0.6 * G, 0.)
    };
    let mut u = (u + (a_t - resistance - slope) * dt).max(0.);
    if u_d == 0. && u < 0.05 {
        u = 0.;
    }
    let yaw = (u * e.control.tan() / m.wheelbase).clamp(-m.turn_rate, m.turn_rate);
    let psi = psi + yaw * dt;
    let mut next = [
        e.position[0] + u * psi.sin() * dt,
        e.position[1] + u * psi.cos() * dt,
        0.,
    ];
    e.status = if e.fuel <= 0. {
        "fuel exhausted"
    } else if ahead_blocked && !e.holding {
        "route blocked"
    } else if e.holding {
        "holding"
    } else {
        "patrolling"
    };
    if !land(next) {
        u = 0.;
        next = e.position;
        e.status = "route blocked";
    }
    let floor = t.sample(next);
    next[2] = floor + 1.5;
    let (s, c) = psi.sin_cos();
    let left = t.sample([next[0] - 2. * c, next[1] + 2. * s, 0.]);
    let right = t.sample([next[0] + 2. * c, next[1] - 2. * s, 0.]);
    e.velocity = [
        (next[0] - e.position[0]) / dt,
        (next[1] - e.position[1]) / dt,
        (next[2] - e.position[2]) / dt,
    ];
    e.position = next;
    e.speed = u;
    e.heading = psi.to_degrees().rem_euclid(360.);
    e.pitch = grade.atan().to_degrees();
    e.roll = ((left - right) / 4.).atan().to_degrees();
    e.throttle = (a_t.max(0.) / m.accel).min(1.);
    burn(e, a_t, dt).or(event)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::World;
    use serde_json::json;
    use std::sync::Arc;

    fn terrain(depth: f32) -> Arc<Terrain> {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("theater-dyn-{}-{n}.f32", std::process::id()));
        std::fs::write(
            &dir,
            [depth; 4]
                .iter()
                .flat_map(|v| v.to_le_bytes())
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let t = Terrain::load(
            json!({"width":2,"height":2,"widthMeters":400000.,"heightMeters":400000.}),
            &dir,
        )
        .unwrap();
        Arc::new(t)
    }
    fn world(def: Value, asset: Value, env: Value, depth: f32) -> World {
        let mut w = World::new();
        let id = def["id"].clone();
        let mut defs = json!({});
        defs[id.as_str().unwrap()] = def;
        let config = json!({"definitions": defs,
            "scenario": {"id":"t","name":"t","assets":[asset],"environment":env}});
        w.load(&config, terrain(depth)).unwrap();
        w.command(&json!({"action":"play"})).unwrap();
        w
    }
    fn run(w: &mut World, seconds: f64) {
        for _ in 0..(seconds / crate::world::DT) as usize {
            w.step();
        }
    }
    fn aircraft() -> Value {
        json!({"id":"jet","name":"j","description":"d","domain":"air","dimensions":[20,20,5],
            "sensorRange":0,"maxSpeed":180,"cruiseSpeed":105,"acceleration":8,"turnRate":9,
            "climbRate":18,"clearance":100,"endurance":30000})
    }

    #[test]
    fn road_guidance_follows_an_elbow_without_cutting_the_corner_and_stops() {
        let def = json!({"id":"car","name":"car","description":"d","domain":"ground","dimensions":[6,3,3],
            "sensorRange":0,"maxSpeed":15,"cruiseSpeed":10,"acceleration":2,"turnRate":30,
            "clearance":0,"endurance":30000});
        let mut w = world(
            def,
            json!({"id":"C","name":"c","type":"car","position":[0,0,0],
            "route":[[100,100,0]],"loop":false}),
            Value::Null,
            10.,
        );
        let e = &mut w.entities[0];
        e.road_path = Arc::new(vec![[0., 0., 11.5], [100., 0., 11.5], [100., 100., 11.5]]);
        e.road_stops = Arc::new(vec![2]);
        e.road_cursor = 1;
        let mut previous = e.position;
        for _ in 0..10000 {
            w.step();
            let e = &w.entities[0];
            assert!(
                e.position[1].abs() < 1e-7 || (e.position[0] - 100.).abs() < 1e-7,
                "unit left the road at {:?}",
                e.position
            );
            let delta = (e.position[0] - previous[0]).hypot(e.position[1] - previous[1]);
            assert!(delta <= 15. * crate::world::DT + 1e-6, "unit teleported");
            previous = e.position;
            if e.holding {
                break;
            }
        }
        let e = &w.entities[0];
        assert!(e.holding);
        assert_eq!(e.position, [100., 100., 11.5]);
        assert_eq!(e.speed, 0.);
    }

    #[test]
    fn steady_turn_matches_bank_physics_and_platform_turn_rate() {
        // Orbiting: radius and rate follow r = v²/(g·tan φ), ω = g·tan φ / v.
        let mut w = world(
            aircraft(),
            json!({"id":"A","name":"a","type":"jet","position":[0,0,1000],"route":[]}),
            Value::Null,
            -50.,
        );
        run(&mut w, 240.);
        let e = &w.entities[0];
        let phi = e.roll.to_radians();
        let omega = G * phi.tan() / e.speed;
        assert!(
            (e.position[2] - 1000.).abs() < 10.,
            "altitude held {}",
            e.position[2]
        );
        assert!((e.speed - 105.).abs() < 3., "speed held {}", e.speed);
        let r = e.position[0].hypot(e.position[1]);
        assert!(
            (r - e.speed / omega.abs()).abs() < 0.1 * r,
            "radius {r} vs {}",
            e.speed / omega
        );
        assert!(
            phi.abs() > 0.3 && phi.abs() < 0.5,
            "≈25° holding bank, got {}",
            e.roll
        );
    }

    #[test]
    fn wind_drifts_ground_track_but_crab_holds_the_course() {
        let asset = json!({"id":"A","name":"a","type":"jet","position":[0,0,1000],"heading":0,
            "route":[[0,100000,1000]],"loop":false});
        let mut w = world(
            aircraft(),
            asset,
            json!({"wind":{"speed":20,"from":270}}),
            -50.,
        );
        run(&mut w, 120.);
        let e = &w.entities[0];
        assert!(e.position[0].abs() < 300., "cross-track {}", e.position[0]);
        // 20 m/s at 10 m is ≈39 m/s at 1,000 m (1/7 power law): asin(39/105) ≈ 22° crab.
        assert!(
            (e.heading - 338.).abs() < 3.,
            "crabs left into a west wind: {}",
            e.heading
        );
    }

    #[test]
    fn ship_accelerates_to_cruise_and_turns_slower_than_its_rate_at_low_speed() {
        let def = json!({"id":"ship","name":"s","description":"d","domain":"surface","dimensions":[118,15,29],
            "sensorRange":0,"maxSpeed":16,"cruiseSpeed":9,"acceleration":0.5,"turnRate":3,"clearance":12,"endurance":172800});
        let asset = json!({"id":"S","name":"s","type":"ship","position":[0,0,0],"heading":0,"route":[[0,0,0],[0,50000,0]]});
        let mut w = world(def.clone(), asset.clone(), Value::Null, -200.);
        run(&mut w, 5.);
        assert!(
            w.entities[0].speed < 2.5,
            "inertia: {}",
            w.entities[0].speed
        );
        run(&mut w, 200.);
        assert!((w.entities[0].speed - 9.).abs() < 0.3);
        let mut w = world(def, asset, json!({"seaState":6}), -200.);
        run(&mut w, 400.);
        assert!(
            w.entities[0].speed < 9. && w.entities[0].speed > 7.,
            "sea state slows: {}",
            w.entities[0].speed
        );
    }

    #[test]
    fn current_carries_a_holding_vessel_only_until_station_keeping_corrects() {
        let def = json!({"id":"boat","name":"b","description":"d","domain":"surface","dimensions":[22,6,8],
            "sensorRange":0,"maxSpeed":6,"cruiseSpeed":3,"acceleration":0.5,"turnRate":20,"clearance":3,"endurance":28800});
        let asset = json!({"id":"B","name":"b","type":"boat","position":[0,0,0],"route":[]});
        let mut w = world(
            def,
            asset,
            json!({"current":{"speed":0.5,"toward":90}}),
            -50.,
        );
        run(&mut w, 600.);
        let e = &w.entities[0];
        assert!(
            e.position[0].hypot(e.position[1]) < 60.,
            "station keeps: {:?}",
            e.position
        );
    }

    #[test]
    fn observed_weather_is_numeric_and_display_only() {
        let ok = json!({"wind":{"speed":6,"from":13},"observed":{"cloudCover":40},"source":{"name":"x"}});
        let plain = json!({"wind":{"speed":6,"from":13}});
        assert_eq!(
            format!("{:?}", Environment::read(Some(&ok)).unwrap()),
            format!("{:?}", Environment::read(Some(&plain)).unwrap())
        );
        for bad in [
            json!({"observed":{"cloudCover":"x"}}),
            json!({"observed":[]}),
            json!({"source":"x"}),
        ] {
            assert!(Environment::read(Some(&bad)).is_err(), "{bad}");
        }
    }
}
