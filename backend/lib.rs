pub mod content;
pub mod dynamics;
pub mod harbour;
pub mod weather;
pub mod logistics;
pub mod combat;
pub mod sensing;
pub mod world;
pub mod roads;

pub fn timestamp() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}
