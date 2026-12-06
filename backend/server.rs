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
    world::{Snapshot, World},
};
use tokio::sync::{oneshot, watch};

const SEND_TIMEOUT: Duration = Duration::from_millis(500);
const MAX_MESSAGE: usize = 2_000_000;

struct Options {
    port: u16,
    scenario: String,
    content: PathBuf,
    log: PathBuf,
    replay: Option<PathBuf>,
    speed: f64,
}
impl Options {
    fn parse() -> Result<Self> {
        let mut result = Self {
            port: 8765,
            scenario: "northern-passage".into(),
            content: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("content"),
            log: PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join(format!("logs/theater-{}.jsonl", uuid::Uuid::new_v4())),
            replay: None,
            speed: 1.,
        };
        let mut args = std::env::args().skip(1);
        while let Some(arg) = args.next() {
            if arg == "--help" || arg == "-h" {
                println!("theater-server [--port 8765] [--scenario northern-passage] [--content PATH] [--log PATH] [--replay PATH] [--speed 1]");
                std::process::exit(0);
            }
            let value = args
                .next()
                .with_context(|| format!("Missing value for {arg}"))?;
            match arg.as_str() {
                "--port" => result.port = value.parse()?,
                "--scenario" => result.scenario = value,
                "--content" => result.content = value.into(),
                "--log" => result.log = value.into(),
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
    full: Utf8Bytes,
    state_id: Option<String>,
    heartbeat: Option<Utf8Bytes>,
}
#[derive(Clone)]
struct AppState {
    commands: mpsc::SyncSender<Request>,
    latest: watch::Receiver<Option<PublishedFrame>>,
    replay: bool,
    stop: watch::Receiver<bool>,
}

struct Recorder {
    sender: mpsc::SyncSender<String>,
    worker: std::thread::JoinHandle<Result<()>>,
}
impl Recorder {
    fn open(path: &PathBuf) -> Result<Self> {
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
        Ok(Self { sender, worker })
    }
    fn record(&self, kind: &str, data: &str) -> Result<()> {
        let row = format!(
            "{{\"recorded_at\":{},\"kind\":\"{kind}\",\"data\":{data}}}\n",
            timestamp()
        );
        self.sender.try_send(row).context(
            "Recording cannot keep up or its writer failed; stopping to avoid incomplete logs",
        )
    }
    fn close(self) -> Result<()> {
        drop(self.sender);
        self.worker
            .join()
            .map_err(|_| anyhow::anyhow!("Recording thread panicked"))?
    }
}

struct Engine {
    world: World,
    catalog: Catalog,
    edit_revision: u64,
    record_full_frame: bool,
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
            record_full_frame: true,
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
    state_id: String,
}
fn publish(
    engine: &mut Engine,
    session: &str,
    latest: &watch::Sender<Option<PublishedFrame>>,
    recorder: &Recorder,
) -> Result<()> {
    let run_id = format!("{session}:{}", engine.world.generation);
    let record_full_frame = engine.record_full_frame || engine.world.running;
    let frame = LiveFrame {
        state_id: format!("{run_id}:{}:{}", engine.world.tick, engine.edit_revision),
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
    if record_full_frame {
        recorder.record("world", &raw)?;
        engine.record_full_frame = false;
    } else {
        // Reconstruct the identical paused frame during replay without writing
        // the unchanged terrain, catalog, scenario and routes every 100 ms.
        recorder.record(
            "heartbeat",
            &serde_json::to_string(&json!({
                "seq": frame.world.seq,
                "sensor_time": frame.world.sensor_time,
                "sent_at": frame.sent_at,
            }))?,
        )?;
    }
    let heartbeat = if record_full_frame {
        None
    } else {
        Some(json!({
        "type": "heartbeat", "run_id": frame.run_id, "state_id": frame.state_id,
        "seq": frame.world.seq, "sensor_time": frame.world.sensor_time, "sent_at": frame.sent_at,
    }).to_string().into())
    };
    latest.send_replace(Some(PublishedFrame {
        full: raw.into(),
        state_id: Some(frame.state_id),
        heartbeat,
    }));
    Ok(())
}
fn execute(engine: &mut Engine, request: Request, recorder: &Recorder) -> Result<()> {
    let result = engine.command(&request.command);
    if result.is_ok() {
        engine.edit_revision += 1;
        engine.record_full_frame = true;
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
    let recorder = Recorder::open(&options.log)?;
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
        if row["kind"] != "world" && row["kind"] != "heartbeat" {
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
    let initial = state.latest.borrow_and_update().clone();
    let mut delivered_state = None;
    if let Some(packet) = initial {
        delivered_state = packet.state_id;
        if !send(&mut socket, Message::Text(packet.full)).await {
            return;
        }
    }
    loop {
        tokio::select! {
            _=state.stop.changed()=>return,
            changed=state.latest.changed()=> {
                if changed.is_err() {return;}
                let packet=state.latest.borrow_and_update().clone();
                if let Some(packet)=packet {
                    let raw = if compact && packet.state_id.is_some() && packet.state_id == delivered_state {
                        packet.heartbeat.unwrap_or(packet.full)
                    } else { packet.full };
                    delivered_state = packet.state_id;
                    if !send(&mut socket,Message::Text(raw)).await {return;}
                }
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
