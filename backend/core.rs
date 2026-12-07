//! JSONL compatibility runner and reproducible, unpaced performance harness.
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    path::Path,
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};
use theater::{
    content,
    world::{Terrain, World},
};

fn apply(world: &mut World, line: &str) -> Result<()> {
    let c: Value = serde_json::from_str(line)?;
    if c["action"] == "load" {
        let mut metadata = c["terrain"].clone();
        let file = metadata["file"]
            .as_str()
            .context("Terrain file is required")?
            .to_owned();
        metadata
            .as_object_mut()
            .context("Terrain metadata must be an object")?
            .remove("file");
        let terrain = Arc::new(Terrain::load(metadata, Path::new(&file))?);
        let defs = content::validate_definitions(&c["definitions"])?;
        content::validate_scenario(&c["scenario"], &defs, &terrain)?;
        world.load(&c, terrain)
    } else {
        world.command(&c)
    }
}
fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let steps = match args.as_slice() {
        [] => None,
        [flag, n] if flag == "--steps" => match n.parse::<u64>() {
            Ok(n) => Some(n),
            Err(_) => std::process::exit(2),
        },
        _ => std::process::exit(2),
    };
    let (tx, rx) = mpsc::sync_channel(256);
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            match line {
                Ok(line) => {
                    if tx.send(line).is_err() {
                        return;
                    }
                }
                Err(_) => return,
            }
        }
    });
    let mut world = World::new();
    let mut out = io::BufWriter::new(io::stdout().lock());
    let report = |world: &mut World,
                  line: &str,
                  out: &mut io::BufWriter<io::StdoutLock<'_>>|
     -> Result<()> {
        if let Err(e) = apply(world, line) {
            serde_json::to_writer(&mut *out, &json!({"type":"error","message":e.to_string()}))?;
            writeln!(out)?;
            out.flush()?;
        }
        Ok(())
    };
    if steps.is_some() {
        for line in &rx {
            report(&mut world, &line, &mut out)?;
        }
    }
    let mut deadline = Instant::now();
    let mut wall_tick = 0;
    loop {
        if steps.is_some_and(|n| wall_tick >= n) {
            break;
        }
        if steps.is_none() {
            loop {
                match rx.try_recv() {
                    Ok(line) => report(&mut world, &line, &mut out)?,
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => return Ok(()),
                }
            }
        }
        if world.running {
            for _ in 0..world.rate {
                world.step();
            }
        }
        if wall_tick % 5 == 0 {
            serde_json::to_writer(&mut out, &world.snapshot())?;
            writeln!(out)?;
            if steps.is_none() {
                out.flush()?;
            }
        }
        wall_tick += 1;
        if steps.is_none() {
            deadline += Duration::from_millis(20);
            std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
        }
    }
    out.flush()?;
    Ok(())
}
