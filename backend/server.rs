use anyhow::{bail, ensure, Context, Result};
use axum::{
    extract::{
        ws::{Message, Utf8Bytes, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader, BufWriter, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};
use theater::{
    content::Catalog,
    timestamp,
    world::{Motion, Snapshot, World},
};
use tokio::sync::{oneshot, watch};

const SEND_TIMEOUT: Duration = Duration::from_millis(500);
const MAX_MESSAGE: usize = 4_000_000;

struct Options {
    port: u16,
    scenario: String,
    content: PathBuf,
    /// Recording file; none unless `--log` is given (a long run records gigabytes).
    log: Option<PathBuf>,
    replay: Option<PathBuf>,
    speed: f64,
}
impl Options {
    fn parse() -> Result<Self> {
        let mut result = Self {
            port: 8765,
            scenario: "taiwan-strait".into(),
            content: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("content"),
            log: None,
            replay: None,
            speed: 1.,
        };
        let mut args = std::env::args().skip(1);
        while let Some(arg) = args.next() {
            if arg == "--help" || arg == "-h" {
                println!("theater-server [--port 8765] [--scenario taiwan-strait] [--content PATH] [--log PATH] [--replay PATH] [--speed 1]");
                std::process::exit(0);
            }
            let value = args
                .next()
                .with_context(|| format!("Missing value for {arg}"))?;
            match arg.as_str() {
                "--port" => result.port = value.parse()?,
                "--scenario" => result.scenario = value,
                "--content" => result.content = value.into(),
                "--log" => result.log = Some(value.into()),
                "--replay" => result.replay = Some(value.into()),
                "--speed" => result.speed = value.parse()?,
                _ => bail!("Unknown option: {arg}"),
            }
        }
        ensure!(
            result.speed.is_finite() && (0.01..=100.).contains(&result.speed),
            "Invalid replay speed"
        );
        Ok(result)
    }
}

struct Request {
    command: Value,
    reply: oneshot::Sender<std::result::Result<(), String>>,
}
#[derive(Clone)]
struct PublishedFrame {
    /// Latest full frame; static content (scenario, routes, catalog) is current.
    full: Utf8Bytes,
    /// Per-tick state since `full`, while static content is unchanged.
    motion: Option<Utf8Bytes>,
    static_id: Option<String>,
    state_id: Option<String>,
    heartbeat: Option<Utf8Bytes>,
}
impl PublishedFrame {
    /// The complete world frame, for clients that do not merge motion frames.
    fn complete(&self) -> Utf8Bytes {
        if self.motion.is_none() && self.heartbeat.is_none() {
            return self.full.clone();
        }
        let mut world: Value = serde_json::from_str(&self.full).unwrap_or_default();
        for delta in [&self.motion, &self.heartbeat].into_iter().flatten() {
            if let Ok(delta) = serde_json::from_str::<Value>(delta) {
                merge(&mut world, &delta);
            }
        }
        world.to_string().into()
    }
}
/// Apply a motion or heartbeat frame to a full world frame.
fn merge(world: &mut Value, delta: &Value) {
    let Some(fields) = delta.as_object() else {
        return;
    };
    let names: Vec<&str> = delta["fields"]
        .as_array()
        .map(|f| f.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    for (key, value) in fields {
        match key.as_str() {
            "type" | "fields" => (),
            "assets" => {
                if let (Some(assets), Some(rows)) = (world[key].as_array_mut(), value.as_array()) {
                    for (asset, row) in assets.iter_mut().zip(rows) {
                        for (name, v) in names.iter().zip(row.as_array().into_iter().flatten()) {
                            asset[*name] = v.clone();
                        }
                    }
                }
            }
            _ => world[key] = value.clone(),
        }
    }
}
#[derive(Clone)]
struct AppState {
    commands: mpsc::SyncSender<Request>,
    latest: watch::Receiver<Option<PublishedFrame>>,
    replay: bool,
    stop: watch::Receiver<bool>,
}

/// Writes recordings on a worker thread; does nothing without a path.
struct Recorder(Option<(mpsc::SyncSender<String>, std::thread::JoinHandle<Result<()>>)>);
impl Recorder {
    fn open(path: Option<&PathBuf>) -> Result<Self> {
        let Some(path) = path else {
            return Ok(Self(None));
        };
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)?;
        }
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        let (sender, receiver) = mpsc::sync_channel::<String>(32);
        let worker = std::thread::spawn(move || {
            let mut writer = BufWriter::with_capacity(256 * 1024, file);
            let mut flushed_at = Instant::now();
            loop {
                match receiver.recv_timeout(Duration::from_millis(250)) {
                    Ok(row) => writer.write_all(row.as_bytes())?,
                    Err(mpsc::RecvTimeoutError::Timeout) => (),
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
                if flushed_at.elapsed() >= Duration::from_millis(250) {
                    writer.flush()?;
                    flushed_at = Instant::now();
                }
            }
            writer.flush()?;
            Ok(())
        });
        Ok(Self(Some((sender, worker))))
    }
    fn record(&self, kind: &str, data: &str) -> Result<()> {
        let Some((sender, _)) = &self.0 else {
            return Ok(());
        };
        let row = format!(
            "{{\"recorded_at\":{},\"kind\":\"{kind}\",\"data\":{data}}}\n",
            timestamp()
        );
        sender.try_send(row).context(
            "Recording cannot keep up or its writer failed; stopping to avoid incomplete logs",
        )
    }
    fn close(self) -> Result<()> {
        let Some((sender, worker)) = self.0 else {
            return Ok(());
        };
        drop(sender);
        worker
            .join()
            .map_err(|_| anyhow::anyhow!("Recording thread panicked"))?
    }
}

struct Engine {
    world: World,
    catalog: Catalog,
    edit_revision: u64,
    /// Static identity of the last full frame published.
    published_static: Option<String>,
}
impl Engine {
    fn new(options: &Options) -> Result<Self> {
        let catalog = Catalog::load(&options.content)?;
        let scenario = catalog
            .scenarios
            .get(&options.scenario)
            .context("Unknown scenario")?;
        let mut world = World::new();
        world.load(
            &catalog.configuration(scenario)?,
            catalog.terrain(scenario)?,
        )?;
        Ok(Self {
            world,
            catalog,
            edit_revision: 0,
            published_static: None,
        })
    }
    fn command(&mut self, c: &Value) -> Result<()> {
        let action = c["action"].as_str().context("Command requires an action")?;
        match action {
            "load_scenario" => {
                let scenario = self
                    .catalog
                    .scenarios
                    .get(c["id"].as_str().context("Unknown scenario")?)
                    .context("Unknown scenario")?;
                self.world.load(
                    &self.catalog.configuration(scenario)?,
                    self.catalog.terrain(scenario)?,
                )
            }
            "import_scenario" => {
                let scenario = &c["scenario"];
                self.world.load(
                    &self.catalog.configuration(scenario)?,
                    self.catalog.terrain(scenario)?,
                )
            }
            "reload_content" => {
                let catalog = Catalog::load(&self.catalog.root)?;
                let scenario = catalog
                    .scenarios
                    .get(self.world.scenario["id"].as_str().unwrap_or(""))
                    .unwrap_or(&self.world.scenario);
                self.world.load(
                    &catalog.configuration(scenario)?,
                    catalog.terrain(scenario)?,
                )?;
                self.catalog = catalog;
                Ok(())
            }
            _ => self.world.command(c),
        }
    }
}

#[derive(Serialize)]
struct LiveFrame<'a> {
    #[serde(flatten)]
    world: Snapshot<'a>,
    run_id: String,
    replay: bool,
    sent_at: f64,
    catalog: &'a Value,
    static_id: String,
    state_id: String,
}
#[derive(Serialize)]
struct LiveMotion<'a> {
    #[serde(flatten)]
    world: Motion<'a>,
    run_id: String,
    replay: bool,
    sent_at: f64,
    static_id: String,
    state_id: String,
}
/// Full frames only when static content changes (load, reset, edits, harbour
/// route changes); per-tick motion frames while running; heartbeats while idle.
/// Recordings store the same rows, so long runs stay small.
fn publish(
    engine: &mut Engine,
    session: &str,
    latest: &watch::Sender<Option<PublishedFrame>>,
    recorder: &Recorder,
) -> Result<()> {
    let run_id = format!("{session}:{}", engine.world.generation);
    let static_id = format!(
        "{run_id}:{}:{}",
        engine.edit_revision, engine.world.revision
    );
    let state_id = format!("{static_id}:{}", engine.world.tick);
    let previous = latest
        .borrow()
        .clone()
        .filter(|_| engine.published_static.as_ref() == Some(&static_id));
    let Some(previous) = previous else {
        let frame = LiveFrame {
            static_id: static_id.clone(),
            state_id: state_id.clone(),
            run_id,
            replay: false,
            sent_at: timestamp(),
            catalog: &engine.catalog.summaries,
            world: engine.world.snapshot(),
        };
        let raw = serde_json::to_string(&frame)?;
        ensure!(
            raw.len() <= MAX_MESSAGE,
            "World frame exceeds transport budget"
        );
        recorder.record("world", &raw)?;
        engine.published_static = Some(static_id.clone());
        latest.send_replace(Some(PublishedFrame {
            full: raw.into(),
            motion: None,
            static_id: Some(static_id),
            state_id: Some(state_id),
            heartbeat: None,
        }));
        return Ok(());
    };
    if previous.state_id.as_ref() != Some(&state_id) {
        let frame = LiveMotion {
            static_id: static_id.clone(),
            state_id: state_id.clone(),
            run_id,
            replay: false,
            sent_at: timestamp(),
            world: engine.world.motion(),
        };
        let raw = serde_json::to_string(&frame)?;
        ensure!(
            raw.len() <= MAX_MESSAGE,
            "Motion frame exceeds transport budget"
        );
        recorder.record("motion", &raw)?;
        latest.send_replace(Some(PublishedFrame {
            motion: Some(raw.into()),
            state_id: Some(state_id),
            heartbeat: None,
            ..previous
        }));
        return Ok(());
    }
    // Unchanged state: a tiny freshness packet. Replay rebuilds the frame.
    let seq = engine.world.sequence;
    engine.world.sequence += 1;
    let (sensor_time, sent_at) = (timestamp(), timestamp());
    recorder.record(
        "heartbeat",
        &json!({"seq": seq, "sensor_time": sensor_time, "sent_at": sent_at}).to_string(),
    )?;
    latest.send_replace(Some(PublishedFrame {
        heartbeat: Some(
            json!({
                "type": "heartbeat", "run_id": run_id, "state_id": state_id,
                "seq": seq, "sensor_time": sensor_time, "sent_at": sent_at,
            })
            .to_string()
            .into(),
        ),
        ..previous
    }));
    Ok(())
}
fn execute(engine: &mut Engine, request: Request, recorder: &Recorder) -> Result<()> {
    let result = engine.command(&request.command);
    if result.is_ok() {
        engine.edit_revision += 1;
        recorder.record("command", &serde_json::to_string(&request.command)?)?;
    }
    let _ = request.reply.send(result.map_err(|e| e.to_string()));
    Ok(())
}
fn live(
    mut engine: Engine,
    options: Options,
    commands: mpsc::Receiver<Request>,
    latest: watch::Sender<Option<PublishedFrame>>,
    stop: Arc<AtomicBool>,
) -> Result<()> {
    let recorder = Recorder::open(options.log.as_ref())?;
    let session = uuid::Uuid::new_v4().to_string();
    let result = (|| {
        let mut deadline = Instant::now();
        let mut wall_tick = 0_u64;
        while !stop.load(Ordering::Relaxed) {
            // A command flood cannot starve the fixed-step clock.
            for _ in 0..256 {
                match commands.try_recv() {
                    Ok(request) => execute(&mut engine, request, &recorder)?,
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => return Ok(()),
                }
            }
            if Instant::now() >= deadline {
                if engine.world.running {
                    for _ in 0..engine.world.rate {
                        engine.world.step();
                    }
                }
                if wall_tick % 5 == 0 {
                    publish(&mut engine, &session, &latest, &recorder)?;
                }
                wall_tick += 1;
                deadline += Duration::from_millis(20);
            } else {
                match commands.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(request) => execute(&mut engine, request, &recorder)?,
                    Err(mpsc::RecvTimeoutError::Timeout) => (),
                    Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
                }
            }
        }
        Ok(())
    })();
    let recorded = recorder.close();
    result.and(recorded)
}
fn replay(
    options: Options,
    latest: watch::Sender<Option<PublishedFrame>>,
    stop: Arc<AtomicBool>,
) -> Result<()> {
    let session = uuid::Uuid::new_v4().to_string();
    let mut previous = None;
    let mut last_world: Option<Value> = None;
    for line in BufReader::new(File::open(options.replay.context("Missing replay file")?)?).lines()
    {
        if stop.load(Ordering::Relaxed) {
            return Ok(());
        }
        let row: Value = serde_json::from_str(&line?)?;
        if !["world", "motion", "heartbeat"].contains(&row["kind"].as_str().unwrap_or("")) {
            continue;
        }
        let at = row["recorded_at"]
            .as_f64()
            .context("Invalid recording timestamp")?;
        if let Some(previous) = previous {
            let delay: f64 = (at - previous) / options.speed;
            ensure!(
                delay.is_finite() && delay.max(0.) <= Duration::MAX.as_secs_f64() / 2.,
                "Invalid replay interval"
            );
            let deadline = Instant::now() + Duration::from_secs_f64(delay.max(0.));
            while Instant::now() < deadline {
                if stop.load(Ordering::Relaxed) {
                    return Ok(());
                }
                std::thread::sleep(
                    deadline
                        .saturating_duration_since(Instant::now())
                        .min(Duration::from_millis(20)),
                );
            }
        }
        previous = Some(at);
        let mut packet = if row["kind"] == "world" {
            let packet = row["data"].clone();
            last_world = Some(packet.clone());
            packet
        } else if row["kind"] == "motion" {
            let world = last_world
                .as_mut()
                .context("Recording motion requires a world frame")?;
            ensure!(
                row["data"]["static_id"] == world["static_id"],
                "Recording motion does not match its world frame"
            );
            merge(world, &row["data"]);
            world.clone()
        } else {
            let mut packet = last_world
                .clone()
                .context("Recording heartbeat requires a world frame")?;
            ensure!(
                row["data"]["seq"].as_u64().is_some(),
                "Invalid heartbeat sequence"
            );
            for field in ["sensor_time", "sent_at"] {
                ensure!(
                    row["data"][field].as_f64().is_some(),
                    "Invalid heartbeat timestamp"
                );
            }
            for field in ["seq", "sensor_time", "sent_at"] {
                packet[field] = row["data"][field].clone();
            }
            packet
        };
        ensure!(packet.is_object(), "Recorded world frame must be an object");
        let now = timestamp();
        let age = packet["sent_at"].as_f64().context("Missing sent_at")?
            - packet["sensor_time"]
                .as_f64()
                .context("Missing sensor_time")?;
        packet["run_id"] = json!(format!(
            "{session}:{}",
            packet["run_id"].as_str().context("Missing run_id")?
        ));
        packet["replay"] = json!(true);
        packet["sent_at"] = json!(now);
        packet["sensor_time"] = json!(now - age);
        latest.send_replace(Some(PublishedFrame {
            full: serde_json::to_string(&packet)?.into(),
            motion: None,
            static_id: None,
            state_id: packet["state_id"].as_str().map(str::to_owned),
            heartbeat: None,
        }));
    }
    // Keep the final frame available and replay read-only until shutdown.
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(20));
    }
    Ok(())
}

async fn upgrade(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(parameters): Query<BTreeMap<String, String>>,
) -> Response {
    if let Some(origin) = headers.get("origin") {
        if !matches!(
            origin.to_str(),
            Ok("http://localhost:5173" | "http://127.0.0.1:5173")
        ) {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    ws.max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(move |socket| {
            client(
                socket,
                state,
                parameters.get("compact").is_some_and(|value| value == "1"),
            )
        })
}
async fn send(socket: &mut WebSocket, message: Message) -> bool {
    matches!(
        tokio::time::timeout(SEND_TIMEOUT, socket.send(message)).await,
        Ok(Ok(()))
    )
}
async fn client(mut socket: WebSocket, mut state: AppState, compact: bool) {
    let mut delivered_static = None;
    let mut delivered_state = None;
    let mut packet = state.latest.borrow_and_update().clone();
    loop {
        if let Some(packet) = packet.take() {
            // Compact clients merge motion onto the last full frame they hold.
            let mut messages = Vec::with_capacity(2);
            if !compact {
                messages.push(packet.complete());
            } else if packet.static_id.is_none() || packet.static_id != delivered_static {
                messages.push(packet.full.clone());
                messages.extend(packet.motion.clone());
            } else if packet.state_id == delivered_state {
                messages.extend(packet.heartbeat.clone());
            } else {
                messages.extend(packet.motion.clone());
            }
            delivered_static = packet.static_id;
            delivered_state = packet.state_id;
            for raw in messages {
                if !send(&mut socket, Message::Text(raw)).await {
                    return;
                }
            }
        }
        tokio::select! {
            _=state.stop.changed()=>return,
            changed=state.latest.changed()=> {
                if changed.is_err() {return;}
                packet=state.latest.borrow_and_update().clone();
            }
            received=socket.recv()=> {
                let raw=match received {
                    Some(Ok(Message::Text(raw)))=>raw.to_string(),
                    Some(Ok(Message::Binary(raw)))=>match String::from_utf8(raw.to_vec()) {Ok(raw)=>raw,Err(_)=>return},
                    Some(Ok(Message::Ping(_)|Message::Pong(_)))=>continue,
                    _=>return,
                };
                let response=match serde_json::from_str::<Value>(&raw) {
                    Ok(c) if c.is_object()=> {
                        let action=c["action"].clone();
                        let result=if state.replay {Err("Replay is read-only".into())} else {
                            let (reply,answer)=oneshot::channel();
                            match state.commands.try_send(Request {command:c,reply}) {
                                Ok(())=>match answer.await {Ok(result)=>result,Err(_)=>Err("Simulation engine unavailable".into())},
                                Err(_)=>Err("Simulation command queue unavailable or busy".into()),
                            }
                        };
                        match result {
                            Ok(())=>json!({"type":"ack","action":action}),
                            Err(message)=>json!({"type":"error","message":message}),
                        }
                    }
                    _=>json!({"type":"error","message":"Command must be a JSON object"}),
                };
                if !send(&mut socket,Message::Text(response.to_string().into())).await {return;}
            }
        }
    }
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<()> {
    let options = Options::parse()?;
    let port = options.port;
    let is_replay = options.replay.is_some();
    // Validate initial content before exposing a listening server.
    let engine = if is_replay {
        None
    } else {
        Some(Engine::new(&options)?)
    };
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    let (latest, frames) = watch::channel(None);
    let (commands, receiver) = mpsc::sync_channel(256);
    let stop = Arc::new(AtomicBool::new(false));
    let thread_stop = stop.clone();
    let (stopped, stop_rx) = watch::channel(false);
    let worker_stopped = stopped.clone();
    let worker = std::thread::spawn(move || {
        let result = match engine {
            Some(engine) => live(engine, options, receiver, latest, thread_stop),
            None => replay(options, latest, thread_stop),
        };
        worker_stopped.send_replace(true);
        result
    });
    let app = Router::new()
        .route("/", any(upgrade))
        .route("/ws", any(upgrade))
        .with_state(AppState {
            commands,
            latest: frames,
            replay: is_replay,
            stop: stop_rx.clone(),
        });
    println!("Theater Rust gateway: ws://127.0.0.1:{port}");
    let mut exit_rx = stop_rx;
    let shutdown_stop = stop.clone();
    let result = axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            tokio::select! {_=tokio::signal::ctrl_c()=>(),_=exit_rx.changed()=>()}
            shutdown_stop.store(true, Ordering::Relaxed);
            stopped.send_replace(true);
        })
        .await;
    stop.store(true, Ordering::Relaxed);
    let worker_result = tokio::task::spawn_blocking(move || worker.join())
        .await?
        .map_err(|_| anyhow::anyhow!("Simulation thread panicked"))?;
    result?;
    worker_result
}
