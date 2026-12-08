use crate::dynamics::{Environment, OVERRIDE_RANGES};
use crate::world::{AssetSpec, Definition, Domain, Terrain, MAX_ASSETS, MAX_WAYPOINTS};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::Arc,
};

pub fn number(v: &Value, label: &str, low: f64, high: f64) -> Result<f64> {
    let n = v
        .as_f64()
        .with_context(|| format!("{label} must be a finite number from {low} to {high}"))?;
    ensure!(
        n.is_finite() && n >= low && n <= high,
        "{label} must be a finite number from {low} to {high}"
    );
    Ok(n)
}
fn text<'a>(v: &'a Value, label: &str, min: usize, max: usize) -> Result<&'a str> {
    let s = v
        .as_str()
        .with_context(|| format!("{label} must be text"))?;
    ensure!(
        (min..=max).contains(&s.chars().count()),
        "Invalid {label} length"
    );
    Ok(s)
}
fn identifier(v: &Value, label: &str, upper: bool) -> Result<()> {
    let s = text(v, label, 1, 64)?;
    ensure!(
        s.bytes().all(|c| c.is_ascii_lowercase()
            || c.is_ascii_digit()
            || c == b'-'
            || (upper && (c.is_ascii_uppercase() || c == b'_'))),
        "Invalid {label}"
    );
    Ok(())
}
fn vector(v: &Value, label: &str, low: f64, high: f64) -> Result<()> {
    let p = v
        .as_array()
        .context("Positions must have three coordinates")?;
    ensure!(p.len() == 3, "Positions must have three coordinates");
    for v in p {
        number(v, label, low, high)?;
    }
    Ok(())
}
fn json_files(folder: &Path) -> Result<Vec<PathBuf>> {
    let mut files = std::fs::read_dir(folder)?
        .map(|p| p.map(|p| p.path()))
        .collect::<std::io::Result<Vec<_>>>()?;
    files.retain(|p| p.extension().is_some_and(|e| e == "json"));
    files.sort();
    Ok(files)
}
fn read_json(path: &Path) -> Result<Value> {
    serde_json::from_slice(&std::fs::read(path)?)
        .with_context(|| format!("Invalid JSON in {}", path.display()))
}

pub fn validate_definitions(definitions: &Value) -> Result<BTreeMap<String, Definition>> {
    let entries = definitions
        .as_object()
        .context("Platform library must be an object")?;
    ensure!(
        serde_json::to_vec(definitions)?.len() <= 200000,
        "Platform library exceeds 200 KB transport budget"
    );
    for (id, d) in entries {
        identifier(&d["id"], "platform type ID", false)?;
        ensure!(d["id"] == *id, "Platform ID must match its key");
        for k in ["name", "description"] {
            text(&d[k], k, 1, 500)?;
        }
        let dims = d["dimensions"]
            .as_array()
            .context("dimensions must be [length, width, height]")?;
        ensure!(
            dims.len() == 3,
            "dimensions must be [length, width, height]"
        );
        for n in dims {
            number(n, "platform dimension", 0.1, 1000.)?;
        }
        number(&d["sensorRange"], "sensorRange", 0., 200000.)?;
        if let Some(v) = d.get("cargo") {
            number(v, "cargo", 0., 200.)?;
            ensure!(d["domain"] == "surface", "Only surface vessels carry vehicles");
        }
        if let Some(v) = d.get("amphibious") {
            ensure!(v.is_boolean(), "amphibious must be true or false");
        }
        if let Some(v) = d.get("weapons") {
            let list = v.as_array().context("weapons must be a list")?;
            ensure!(list.len() <= 4, "At most 4 weapons per platform");
            for w in list {
                text(&w["name"], "weapon name", 1, 100)?;
                ensure!(
                    ["sam", "aam", "anti-ship"].contains(&w["kind"].as_str().unwrap_or("")),
                    "Weapon kind must be sam, aam or anti-ship"
                );
                number(&w["range"], "weapon range", 1000., 1_000_000.)?;
                number(&w["speed"], "weapon speed", 50., 5000.)?;
                number(&w["pk"], "weapon pk", 0., 1.)?;
                number(&w["rounds"], "weapon rounds", 0., 200.)?;
            }
        }
        for k in [
            "maxSpeed",
            "cruiseSpeed",
            "acceleration",
            "turnRate",
            "climbRate",
            "clearance",
            "endurance",
        ] {
            if k == "climbRate" && d.get(k).is_none() {
                continue;
            }
            number(&d[k], k, 0., 1e7)?;
        }
        ensure!(
            d["endurance"].as_f64().unwrap() > 0. && d["acceleration"].as_f64().unwrap() > 0.,
            "Endurance and acceleration must be positive"
        );
        if let Some(dynamics) = d.get("dynamics") {
            let fields = dynamics.as_object().context("dynamics must be an object")?;
            for (key, value) in fields {
                if key == "airframe" {
                    ensure!(
                        d["domain"] == "air"
                            && ["fixed-wing", "rotary"].contains(&value.as_str().unwrap_or("")),
                        "airframe must be fixed-wing or rotary, on air platforms"
                    );
                    continue;
                }
                let (_, low, high) = OVERRIDE_RANGES
                    .iter()
                    .find(|r| r.0 == key)
                    .with_context(|| format!("Unknown dynamics field {key}"))?;
                number(value, key, *low, *high)?;
            }
        }
    }
    Ok(serde_json::from_value(definitions.clone())?)
}

pub fn validate_asset(
    asset: &Value,
    defs: &BTreeMap<String, Definition>,
    terrain: &Terrain,
) -> Result<AssetSpec> {
    identifier(&asset["id"], "asset ID", true)?;
    text(&asset["name"], "asset name", 1, 64)?;
    let spec: AssetSpec = serde_json::from_value(asset.clone()).context("Invalid asset fields")?;
    let d = defs
        .get(&spec.platform_type)
        .context("Unknown asset type")?;
    ensure!(
        ["blue", "red", "neutral"].contains(&spec.team.as_str()),
        "Unknown affiliation"
    );
    if let Some(speed) = asset.get("speed") {
        number(speed, "speed", 0., d.max_speed)?;
    }
    ensure!(
        spec.heading >= 0. && spec.heading <= 360.,
        "Invalid heading"
    );
    ensure!(
        spec.route.len() <= 500,
        "Route must contain at most 500 waypoints"
    );
    for p in std::iter::once(&spec.position).chain(spec.route.iter()) {
        ensure!(
            p.iter().all(|v| v.is_finite())
                && p[0].abs() <= terrain.width_meters / 2.
                && p[1].abs() <= terrain.height_meters / 2.
                && (-2000. ..=20000.).contains(&p[2]),
            "Positions must be [east, north, altitude] within terrain bounds"
        );
    }
    let floor = terrain.sample(spec.position);
    match d.domain {
        Domain::Ground => {
            ensure!(
                floor >= 0. && !(terrain.zero_is_no_data && floor == 0.),
                "Ground asset must start on known land"
            );
            for p in &spec.route {
                let f = terrain.sample(*p);
                ensure!(
                    f >= 0. && !(terrain.zero_is_no_data && f == 0.),
                    "Ground units cross water only aboard a transport: route over land, or embark on a landing ship or ferry"
                );
            }
        }
        Domain::Surface => ensure!(
            floor <= -d.clearance,
            "Choose water deeper than the platform clearance"
        ),
        Domain::Subsurface => ensure!(
            floor <= -d.clearance - 5.,
            "Choose water deeper than the platform clearance"
        ),
        Domain::Air => (),
    }
    Ok(spec)
}

pub fn validate_scenario(
    s: &Value,
    defs: &BTreeMap<String, Definition>,
    terrain: &Terrain,
) -> Result<()> {
    ensure!(
        s["schemaVersion"].as_u64() == Some(1),
        "Scenario schemaVersion must be 1"
    );
    ensure!(
        serde_json::to_vec(s)?.len() <= 1_500_000,
        "Scenario exceeds 1.5 MB content budget"
    );
    identifier(&s["id"], "scenario ID", false)?;
    text(&s["name"], "scenario name", 1, 100)?;
    let stamp = s
        .get("startTimeUTC")
        .and_then(Value::as_str)
        .unwrap_or("2026-06-01T06:00:00Z");
    ensure!(
        s.get("startTimeUTC").is_none() || s["startTimeUTC"].is_string(),
        "startTimeUTC must be a valid ISO 8601 time with timezone"
    );
    chrono::DateTime::parse_from_rfc3339(stamp)
        .context("startTimeUTC must be a valid ISO 8601 time with timezone")?;
    for k in ["subtitle", "description"] {
        if let Some(v) = s.get(k) {
            text(v, k, 0, 2000)?;
        }
    }
    if let Some(view) = s.get("view") {
        let fields = view
            .as_object()
            .context("Scenario view must be an object")?;
        for (key, value) in fields {
            ensure!(
                ["bathymetry", "contours"].contains(&key.as_str()) && value.is_boolean(),
                "Invalid scenario view option"
            );
        }
    }
    if let Some(camera) = s.get("camera") {
        let camera_limit = 200000_f64.max(terrain.width_meters.max(terrain.height_meters) * 4.);
        for k in ["position", "target"] {
            vector(&camera[k], "camera coordinate", -camera_limit, camera_limit)?;
        }
        ensure!(
            camera["position"] != camera["target"],
            "Camera position and target must differ"
        );
    }
    for key in ["labels", "features"] {
        let annotation_limit = 200000_f64.max(terrain.width_meters.max(terrain.height_meters) / 2.);
        if let Some(items) = s.get(key) {
            let items = items.as_array().context("Annotations must be arrays")?;
            ensure!(
                items.len() <= 100,
                "Annotations support at most 100 entries"
            );
            for item in items {
                text(&item["name"], "annotation name", 1, 100)?;
                if key == "labels" {
                    validate_place(item, terrain)?;
                    vector(
                        &item["position"],
                        "annotation coordinate",
                        -annotation_limit,
                        annotation_limit,
                    )?;
                } else {
                    let points = item["points"]
                        .as_array()
                        .context("Invalid annotation points")?;
                    ensure!(points.len() <= 500, "Invalid annotation points");
                    for p in points {
                        vector(
                            p,
                            "annotation coordinate",
                            -annotation_limit,
                            annotation_limit,
                        )?;
                    }
                }
            }
        }
    }
    let assets = s["assets"].as_array().context("Assets must be an array")?;
    ensure!(
        assets.len() <= MAX_ASSETS,
        "Scenarios support up to {MAX_ASSETS} assets"
    );
    let mut ids = BTreeSet::new();
    let mut points = 0;
    for a in assets {
        let spec = validate_asset(a, defs, terrain)?;
        points += spec.route.len();
        ensure!(ids.insert(spec.id), "Duplicate asset ID");
    }
    ensure!(
        points <= MAX_WAYPOINTS,
        "Maximum {MAX_WAYPOINTS} waypoints per scenario"
    );
    Environment::read(s.get("environment"))?;
    crate::harbour::HarbourSpec::read(s, defs, terrain)?;
    Ok(())
}

fn validate_place(item: &Value, terrain: &Terrain) -> Result<()> {
    if let Some(kind) = item.get("kind") {
        ensure!(
            ["airbase", "naval-base", "airport", "port", "city", "island"]
                .contains(&kind.as_str().unwrap_or("")),
            "Invalid reference location kind"
        );
    }
    for key in ["sourceName", "description"] {
        if let Some(v) = item.get(key) {
            text(v, key, 0, 2000)?;
        }
    }
    if let Some(v) = item.get("sourceUrl") {
        let url = text(v, "source URL", 1, 2000)?;
        ensure!(
            url.starts_with("https://") || url.starts_with("http://"),
            "Source URL must use HTTP or HTTPS"
        );
    }
    if let Some(geo) = item.get("geographic") {
        let lat = number(&geo["latitude"], "reference latitude", -90., 90.)?;
        let lon = number(&geo["longitude"], "reference longitude", -180., 180.)?;
        let center_lat = terrain.metadata["center"]["latitude"].as_f64().unwrap();
        let center_lon = terrain.metadata["center"]["longitude"].as_f64().unwrap();
        let east = (lon - center_lon) * 111320. * center_lat.to_radians().cos();
        let north = (lat - center_lat) * 111320.;
        ensure!(
            (item["position"][0].as_f64().unwrap_or(f64::INFINITY) - east).abs() <= 1.
                && (item["position"][1].as_f64().unwrap_or(f64::INFINITY) - north).abs() <= 1.,
            "Reference coordinate does not match its geographic position"
        );
    }
    Ok(())
}

fn validate_contours(metadata: &Value) -> Result<()> {
    if let Some(levels) = metadata.get("contourLevels") {
        let levels = levels
            .as_array()
            .context("Contour levels must be an array")?;
        ensure!(
            !levels.is_empty() && levels.len() <= 32,
            "Use 1 to 32 contour levels"
        );
        let mut previous = -12001.;
        for value in levels {
            let level = number(value, "contour level", -12000., 20000.)?;
            ensure!(
                level > previous,
                "Contour levels must be ascending and unique"
            );
            previous = level;
        }
    }
    if let Some(value) = metadata.get("zeroIsNoData") {
        ensure!(value.is_boolean(), "zeroIsNoData must be true or false");
    }
    Ok(())
}

pub struct Catalog {
    pub root: PathBuf,
    pub definitions: Value,
    pub typed_definitions: BTreeMap<String, Definition>,
    pub terrains: BTreeMap<String, Arc<Terrain>>,
    pub scenarios: BTreeMap<String, Value>,
    pub summaries: Value,
}
impl Catalog {
    pub fn load(root: &Path) -> Result<Self> {
        let mut definitions = json!({});
        for path in json_files(&root.join("assets"))? {
            let mut d = read_json(&path)?;
            ensure!(d.is_object(), "Platform definition must be an object");
            if d.get("climbRate").is_none() {
                d["climbRate"] = json!(0);
            }
            let id = d["id"]
                .as_str()
                .context("Invalid platform type ID")?
                .to_owned();
            ensure!(
                definitions.get(&id).is_none(),
                "Duplicate asset definition ID"
            );
            definitions[&id] = d;
        }
        let typed_definitions = validate_definitions(&definitions)?;
        let mut terrains = BTreeMap::new();
        for entry in std::fs::read_dir(root.join("terrains"))? {
            let folder = entry?.path();
            if !folder.is_dir() {
                continue;
            }
            let id = folder
                .file_name()
                .and_then(|s| s.to_str())
                .context("Invalid terrain folder")?
                .to_owned();
            let mut metadata = read_json(&folder.join("metadata.json"))?;
            validate_contours(&metadata)?;
            identifier(&metadata["id"], "terrain ID", false)?;
            ensure!(metadata["id"] == id, "Terrain ID must match its folder");
            for k in ["name", "source", "bathymetry"] {
                text(&metadata[k], k, 0, usize::MAX)?;
            }
            if let Some(v) = metadata.get("attributionShort") {
                text(v, "attribution", 0, usize::MAX)?;
            }
            if let Some(v) = metadata.get("zeroIsNoData") {
                ensure!(v.is_boolean(), "zeroIsNoData must be true or false");
            }
            for k in ["width", "height"] {
                ensure!(
                    metadata[k]
                        .as_u64()
                        .is_some_and(|n| (2..=2048).contains(&n)),
                    "Terrain dimensions must be integers from 2 to 2048"
                );
            }
            for k in ["widthMeters", "heightMeters", "sampleSpacingMeters"] {
                number(&metadata[k], k, 0.01, 1e7)?;
            }
            for k in ["latitude", "longitude"] {
                number(&metadata["center"][k], k, -180., 180.)?;
            }
            for k in ["bathymetryResolutionMeters", "landDetailSpacingMeters"] {
                if let Some(v) = metadata.get(k) {
                    number(v, k, 0.01, 1e7)?;
                }
            }
            if let Some(v) = metadata.get("bathymetryCoveragePercent") {
                number(v, "bathymetry coverage", 0., 100.)?;
            }
            ensure!(
                metadata["heightfield"] == format!("/terrains/{id}/elevation.f32"),
                "Terrain heightfield must reference its local pack"
            );
            if metadata.get("detailManifest").is_some() {
                ensure!(
                    metadata["detailManifest"] == format!("/terrains/{id}/detail/manifest.json"),
                    "Detail manifest must reference its local terrain pack"
                );
                let revision = metadata["detailRevision"]
                    .as_str()
                    .context("Invalid detail terrain revision")?;
                ensure!(
                    revision.len() == 16
                        && revision
                            .bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
                    "Invalid detail terrain revision"
                );
                let detail = read_json(&folder.join("detail/manifest.json"))?;
                validate_contours(&detail)?;
                for key in ["contourLevels", "zeroIsNoData"] {
                    ensure!(
                        detail.get(key) == metadata.get(key),
                        "Detail terrain semantics mismatch"
                    );
                }
                ensure!(
                    detail["version"].as_u64() == Some(2) && detail["revision"] == revision,
                    "Detail terrain revision mismatch"
                );
                let n = detail["segments"]
                    .as_u64()
                    .context("Invalid detail tile dimensions")?;
                ensure!((8..=256).contains(&n), "Invalid detail tile dimensions");
                ensure!(
                    detail["maxLevel"].as_u64().is_some_and(|v| v <= 8),
                    "Invalid detail terrain levels"
                );
                for k in ["widthMeters", "heightMeters"] {
                    ensure!(detail[k] == metadata[k], "Detail terrain extent mismatch");
                }
                ensure!(
                    detail["tileRoot"] == format!("/terrains/{id}/detail/{revision}"),
                    "Invalid detail terrain tile path"
                );
                for k in ["minElevation", "maxElevation"] {
                    number(&detail[k], k, -12000., 20000.)?;
                }
                // Tiles store Int16 multiples of heightStep, gzipped (tools/height_tiles.py).
                let step = number(&detail["heightStep"], "detail.heightStep", 1e-3, 10.)?;
                let (low, high) = (
                    detail["minElevation"].as_f64().unwrap_or(0.),
                    detail["maxElevation"].as_f64().unwrap_or(0.),
                );
                ensure!(
                    (-low).max(high) / step <= 32767.,
                    "Detail heights exceed the Int16 range at heightStep"
                );
                let root = std::fs::read(folder.join(format!("detail/{revision}/0/0-0.h16.gz")))
                    .context("Invalid detail root tile")?;
                ensure!(root.starts_with(&[0x1f, 0x8b]), "Invalid detail root tile");
            }
            // Hash source metadata as well as data, so same-URL edits invalidate browser caches.
            metadata.as_object_mut().unwrap().remove("revision");
            let mut hash = Sha256::new();
            hash.update(std::fs::read(folder.join("elevation.f32"))?);
            hash.update(serde_json::to_vec(&metadata)?);
            metadata["revision"] = json!(format!("{:x}", hash.finalize())[..16]);
            let terrain = Terrain::load(metadata, &folder.join("elevation.f32"))?;
            terrains.insert(id, Arc::new(terrain));
        }
        let mut catalog = Self {
            root: root.into(),
            definitions,
            typed_definitions,
            terrains,
            scenarios: BTreeMap::new(),
            summaries: json!([]),
        };
        // Archived scenarios stay loadable by id (tests, imports) but are not listed.
        let mut listed = Vec::new();
        let archive = root.join("scenarios-archive");
        let mut paths = json_files(&root.join("scenarios"))?;
        let shown = paths.len();
        if archive.is_dir() {
            paths.extend(json_files(&archive)?);
        }
        for (i, path) in paths.iter().enumerate() {
            let s = read_json(path)?;
            catalog.validate_scenario(&s)?;
            let id = s["id"].as_str().unwrap().to_owned();
            if i < shown {
                listed.push(id.clone());
            }
            ensure!(
                catalog.scenarios.insert(id, s).is_none(),
                "Duplicate scenario ID"
            );
        }
        catalog.summaries=Value::Array(listed.iter().map(|id|&catalog.scenarios[id]).map(|s|json!({
            "id":s["id"],"name":s["name"],"subtitle":s["subtitle"].as_str().unwrap_or(""),
            "description":s["description"].as_str().unwrap_or(""),"assetCount":s["assets"].as_array().unwrap().len()
        })).collect());
        Ok(catalog)
    }
    pub fn validate_scenario(&self, s: &Value) -> Result<()> {
        let terrain = self.terrain(s)?;
        validate_scenario(s, &self.typed_definitions, &terrain)
    }
    pub fn terrain(&self, s: &Value) -> Result<Arc<Terrain>> {
        Ok(self
            .terrains
            .get(s["terrain"].as_str().context("Unknown terrain pack")?)
            .context("Unknown terrain pack")?
            .clone())
    }
    pub fn configuration(&self, s: &Value) -> Result<Value> {
        self.validate_scenario(s)?;
        Ok(json!({"scenario":s,"definitions":self.definitions,"terrain":self.terrain(s)?.metadata}))
    }
}
