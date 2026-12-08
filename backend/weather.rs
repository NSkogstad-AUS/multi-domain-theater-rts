//! Hourly gridded weather from tools/import_environment.py, sampled per vehicle
//! as sim time runs. Each square blends its two surrounding hours, adds
//! minute-scale turbulence, then the four squares around a vehicle are blended.
//! Anything without data falls back to the scenario's theater-wide values.
//! console/src/scene/WeatherGrid.ts mirrors the per-square part exactly.
use crate::dynamics::{sea_state, Environment};
use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::collections::HashMap;
use std::f64::consts::TAU;
use std::path::Path;

/// Columns kept per square and hour; NaN = no data.
const FIELDS: [&str; 6] = [
    "windSpeed",
    "windFrom",
    "windGusts",
    "currentSpeed",
    "currentToward",
    "waveHeight",
];
const WIND: usize = 0;
const WIND_FROM: usize = 1;
const GUSTS: usize = 2;
const CURRENT: usize = 3;
const CURRENT_TOWARD: usize = 4;
const WAVES: usize = 5;

/// Turbulence: a fixed sum of sines (17 s to 9 min) with per-square phases,
/// scaled to unit standard deviation; peaks reach about 3.1.
const PERIODS: [f64; 5] = [17., 41., 97., 233., 557.];
const AMPLITUDES: [f64; 5] = [0.35, 0.45, 0.55, 0.45, 0.35];
/// Seconds of sim time per second of noise, by channel; slower for the sea.
pub const CHANNEL_PACE: [f64; 5] = [1., 1., 3., 6., 12.]; // wind, wind dir, waves, current, cloud

fn phase(east: i64, north: i64, channel: u32, k: u32) -> f64 {
    let mut h = (east as i32 as u32).wrapping_mul(73856093)
        ^ (north as i32 as u32).wrapping_mul(19349663)
        ^ (k + 8 * channel + 1).wrapping_mul(83492791);
    h = (h ^ (h >> 13)).wrapping_mul(1274126177);
    (h % 10000) as f64 / 10000.
}

/// Deterministic unit-variance noise for one square and channel.
pub fn noise(time: f64, east: i64, north: i64, channel: u32) -> f64 {
    let norm = (AMPLITUDES.iter().map(|a| a * a).sum::<f64>() / 2.).sqrt();
    let t = time / CHANNEL_PACE[channel as usize];
    (0..5)
        .map(|k| {
            AMPLITUDES[k] * (TAU * (t / PERIODS[k] + phase(east, north, channel, k as u32))).sin()
        })
        .sum::<f64>()
        / norm
}

/// Linear, or the short way round for bearings; a missing end takes the nearer hour.
fn lerp(a: f32, b: f32, f: f64, bearing: bool) -> f64 {
    let (a, b) = (a as f64, b as f64);
    if !a.is_finite() || !b.is_finite() {
        return if f < 0.5 { a } else { b };
    }
    if bearing {
        let turn = (b - a + 180.).rem_euclid(360.) - 180.;
        (a + turn * f).rem_euclid(360.)
    } else {
        a + (b - a) * f
    }
}

pub struct Weather {
    step: f64,
    /// Seconds from the file's first hour to sim time zero.
    offset: f64,
    hours: usize,
    cells: HashMap<(i64, i64), Vec<[f32; 6]>>,
    /// Off in tests that check the hourly means exactly.
    pub(crate) turbulence: bool,
}

impl Weather {
    pub fn load(path: &Path, scenario_start: &str) -> Result<Self> {
        let v: Value = serde_json::from_slice(
            &std::fs::read(path)
                .with_context(|| format!("Cannot read weather grid {}", path.display()))?,
        )?;
        // RFC 3339, also without seconds ("2026-06-01T06:00Z", as the tool writes).
        let time = |s: &str| {
            let full = match s.len() {
                17 => format!("{}:00Z", &s[..16]),
                _ => s.to_owned(),
            };
            chrono::DateTime::parse_from_rfc3339(&full)
                .with_context(|| format!("Invalid weather time {s}"))
        };
        let start = time(v["start"].as_str().context("Weather grid needs start")?)?;
        let offset = (time(scenario_start)? - start).num_seconds() as f64;
        let step = v["step"].as_f64().context("Weather grid needs step")?;
        let hours = v["hours"].as_u64().context("Weather grid needs hours")? as usize;
        ensure!(
            step >= 1000. && (1..=400).contains(&hours),
            "Invalid weather grid"
        );
        ensure!(offset >= 0., "Weather grid starts after the scenario");
        let fields: Vec<&str> = v["fields"]
            .as_array()
            .context("Weather grid needs fields")?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let columns = FIELDS.map(|name| fields.iter().position(|f| *f == name));
        ensure!(
            columns
                .iter()
                .enumerate()
                .all(|(i, c)| c.is_some() || i == GUSTS),
            "Weather grid needs wind, current and wave fields"
        );
        let mut cells = HashMap::new();
        for (key, series) in v["cells"].as_object().context("Weather grid needs cells")? {
            let (e, n) = key.split_once(',').context("Invalid weather cell key")?;
            let series = series
                .as_array()
                .context("Weather cell must be hourly rows")?;
            ensure!(
                series.len() == hours,
                "Weather cell {key} has the wrong hour count"
            );
            let rows = series
                .iter()
                .map(|row| {
                    columns.map(|c| {
                        c.and_then(|i| row.get(i))
                            .and_then(Value::as_f64)
                            .unwrap_or(f64::NAN) as f32
                    })
                })
                .collect();
            cells.insert((e.trim().parse()?, n.trim().parse()?), rows);
        }
        Ok(Self {
            step,
            offset,
            hours,
            cells,
            turbulence: true,
        })
    }

    /// One square at `t` seconds into the grid: [wind e, wind n, current e, current n, wave height, gust].
    fn square(&self, east: i64, north: i64, t: f64) -> Option<[f64; 6]> {
        let rows = self.cells.get(&(east, north))?;
        let h = (t / 3600.).clamp(0., (self.hours - 1) as f64);
        let (h0, f) = (h.floor() as usize, h.fract());
        let (a, b) = (&rows[h0], &rows[(h0 + 1).min(self.hours - 1)]);
        let x = |c: usize| lerp(a[c], b[c], f, c == WIND_FROM || c == CURRENT_TOWARD);
        let (mut wind, mut from, mut current, mut waves) =
            (x(WIND), x(WIND_FROM), x(CURRENT), x(WAVES));
        let gust = match x(GUSTS) {
            g if g.is_finite() => g.max(wind),
            _ => 1.3 * wind,
        };
        if self.turbulence {
            let n = |channel| noise(t, east, north, channel);
            // Gust ≈ mean + 3σ; without a reported gust assume 10 % turbulence.
            let sigma = match x(GUSTS) {
                g if g.is_finite() => (g - wind).max(0.) / 3.,
                _ => 0.1 * wind,
            };
            let wobble = (sigma / wind.max(1.)).to_degrees().min(25.);
            (wind, from) = ((wind + sigma * n(0)).max(0.), from + wobble * n(1));
            waves = (waves * (1. + 0.05 * n(2))).max(0.);
            current *= 1. + 0.04 * n(3);
        }
        // Wind is reported "from" a bearing; current is set "toward" one.
        let (w, c) = (
            vector(wind, from + 180.),
            vector(current, x(CURRENT_TOWARD)),
        );
        Some([w[0], w[1], c[0], c[1], waves, gust])
    }

    /// Conditions at `position` (east, north, ...) and sim `time`, over `base`.
    pub fn at(&self, base: &Environment, position: [f64; 3], time: f64) -> Environment {
        let t = time + self.offset;
        // Cell centers sit at (i + 0.5) * step; blend the four around the point.
        let (gx, gy) = (position[0] / self.step - 0.5, position[1] / self.step - 0.5);
        let (i, j) = (gx.floor(), gy.floor());
        let (fx, fy) = (gx - i, gy - j);
        let mut sum = [0f64; 6];
        let mut weight = [0f64; 6];
        for (di, dj, w) in [
            (0, 0, (1. - fx) * (1. - fy)),
            (1, 0, fx * (1. - fy)),
            (0, 1, (1. - fx) * fy),
            (1, 1, fx * fy),
        ] {
            let Some(row) = self.square(i as i64 + di, j as i64 + dj, t) else {
                continue;
            };
            for c in 0..6 {
                if row[c].is_finite() && w > 0. {
                    sum[c] += row[c] * w;
                    weight[c] += w;
                }
            }
        }
        let mean = |c: usize| (weight[c] > 1e-9).then(|| sum[c] / weight[c]);
        let mut env = *base;
        if let (Some(e), Some(n)) = (mean(0), mean(1)) {
            env.wind = [e, n];
        }
        if let (Some(e), Some(n)) = (mean(2), mean(3)) {
            env.current = [e, n];
        }
        if let Some(height) = mean(4) {
            env.sea_state = sea_state(height);
        }
        if let Some(gust) = mean(5) {
            env.gust = gust;
        }
        env
    }
}

/// Speed along a compass bearing, as [east, north].
fn vector(speed: f64, bearing: f64) -> [f64; 2] {
    let b = bearing.to_radians();
    [speed * b.sin(), speed * b.cos()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn grid(cells: Value, start: &str, turbulence: bool) -> Weather {
        static FILES: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = FILES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("theater-weather-{}-{n}.json", std::process::id()));
        let hours = cells
            .as_object()
            .and_then(|c| c.values().next())
            .map_or(1, |s| s.as_array().unwrap().len());
        std::fs::write(
            &path,
            json!({"start":start,"hours":hours,"step":25000,
                "fields":["windSpeed","windFrom","currentSpeed","currentToward","waveHeight","windGusts"],
                "cells":cells})
            .to_string(),
        )
        .unwrap();
        let mut w = Weather::load(&path, "2026-06-01T06:30:00Z");
        std::fs::remove_file(path).ok();
        if let Ok(w) = &mut w {
            w.turbulence = turbulence;
        }
        w.unwrap()
    }

    #[test]
    fn blends_squares_and_hours_and_falls_back_where_empty() {
        let w = grid(
            json!({
                "0,0": [[10, 270, 1, 0, 1, 12], [20, 270, 1, 0, 3, 24]],
                "1,0": [[0, 270, null, null, null, 0], [0, 270, null, null, null, 0]]
            }),
            "2026-06-01T06:00Z",
            false,
        );
        let base = Environment::read(Some(&json!({"current":{"speed":2,"toward":90}}))).unwrap();
        // Center of square 0,0, half an hour after the file starts: 15 m/s from the west.
        let e = w.at(&base, [12500., 12500., 0.], 0.);
        assert!(
            (e.wind[0] - 15.).abs() < 1e-3 && e.wind[1].abs() < 1e-3,
            "{:?}",
            e.wind
        );
        assert!((e.current[1] - 1.).abs() < 1e-3, "{:?}", e.current);
        assert_eq!(e.sea_state, 4.); // 2 m waves
                                     // Halfway to square 1,0 the wind halves; its missing current does not dilute 0,0's.
        let e = w.at(&base, [25000., 12500., 0.], 0.);
        assert!((e.wind[0] - 7.5).abs() < 1e-3, "{:?}", e.wind);
        assert!((e.current[1] - 1.).abs() < 1e-3);
        // Far from any square: theater-wide values; past the last hour: hold it.
        let far = w.at(&base, [-9e5, 0., 0.], 0.);
        assert!((far.current[0] - 2.).abs() < 1e-9);
        let late = w.at(&base, [12500., 12500., 0.], 1e6);
        assert!((late.wind[0] - 20.).abs() < 1e-3);
    }

    #[test]
    fn bearings_blend_the_short_way_round() {
        let w = grid(
            json!({"0,0": [[10, 350, 0, 0, 1, 10], [10, 10, 0, 0, 1, 10]]}),
            "2026-06-01T06:00Z",
            false,
        );
        // Half past: from due north, so blowing south.
        let e = w.at(&Environment::default(), [12500., 12500., 0.], 0.);
        assert!(
            e.wind[0].abs() < 1e-3 && (e.wind[1] + 10.).abs() < 1e-3,
            "{:?}",
            e.wind
        );
    }

    #[test]
    fn turbulence_varies_by_the_minute_around_the_hourly_mean_and_repeats() {
        // Steady 10 m/s from the west gusting 16: sigma 2 m/s.
        let w = grid(
            json!({"0,0": [[10, 270, 0.5, 0, 1, 16], [10, 270, 0.5, 0, 1, 16]]}),
            "2026-06-01T06:30:00Z",
            true,
        );
        let base = Environment::default();
        let speed = |t: f64| {
            let e = w.at(&base, [12500., 12500., 0.], t);
            e.wind[0].hypot(e.wind[1])
        };
        let samples: Vec<f64> = (0..3600).map(|t| speed(t as f64)).collect();
        let mean = samples.iter().sum::<f64>() / samples.len() as f64;
        let sd = (samples.iter().map(|s| (s - mean).powi(2)).sum::<f64>() / 3600.).sqrt();
        assert!((mean - 10.).abs() < 0.5, "mean {mean}");
        assert!((sd - 2.).abs() < 0.5, "sd {sd}");
        assert!(
            samples.iter().all(|s| *s <= 16.5),
            "peaks stay near the gust"
        );
        assert!(
            (speed(60.) - speed(0.)).abs() > 0.05,
            "changes within a minute"
        );
        assert_eq!(speed(123.4), speed(123.4), "deterministic");
    }

    #[test]
    fn noise_matches_the_console() {
        // The same values are asserted in console/tests/weather-grid.test.mjs.
        for ((t, e, n, c), expected) in [
            ((0., 0, 0, 0), -0.398909086765),
            ((100., -3, 7, 1), 1.244213124750),
            ((1234.5, 12, -9, 4), 1.892182566451),
        ] {
            assert!((noise(t, e, n, c) - expected).abs() < 1e-9);
        }
    }

    #[test]
    fn rejects_grids_that_start_after_the_scenario() {
        let path =
            std::env::temp_dir().join(format!("theater-weather-late-{}.json", std::process::id()));
        std::fs::write(&path, json!({"start":"2026-06-01T07:00Z","hours":1,"step":25000,
            "fields":["windSpeed","windFrom","currentSpeed","currentToward","waveHeight"],"cells":{}}).to_string()).unwrap();
        assert!(Weather::load(&path, "2026-06-01T06:30:00Z").is_err());
        std::fs::remove_file(path).ok();
    }
}
