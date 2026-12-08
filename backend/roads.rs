//! Offline road planning on the same mapped centerlines the console draws.
use crate::world::{Position, Terrain};
use anyhow::{bail, ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    collections::{BinaryHeap, HashMap, HashSet},
    path::Path,
    sync::Arc,
};

pub const MAX_ROAD_POINTS: usize = 16000;
const CELL: f64 = 1000.;
const SNAP: f64 = 500.;
const SEARCH_LIMIT: usize = 500000;

pub struct RoadNetwork {
    points: Vec<Position>,
    edges: Vec<[u32; 2]>,
    offsets: Vec<u32>,
    neighbors: Vec<u32>,
    components: Vec<u32>,
    cells: HashMap<(i32, i32), Vec<u32>>,
}
#[derive(Default)]
pub struct Plan {
    pub points: Vec<Position>,
    pub stops: Vec<usize>,
    pub loop_start: usize,
}
#[derive(Clone)]
struct Snap {
    edge: usize,
    point: Position,
    distance: f64,
}
#[derive(Clone, Copy)]
struct Visit {
    cost: f64,
    parent: Option<u32>,
    root: usize,
}
#[derive(Clone, Copy)]
struct Queue {
    score: f64,
    node: u32,
    cost: f64,
}
impl PartialEq for Queue {
    fn eq(&self, b: &Self) -> bool {
        self.score == b.score && self.node == b.node
    }
}
impl Eq for Queue {}
impl PartialOrd for Queue {
    fn partial_cmp(&self, b: &Self) -> Option<Ordering> {
        Some(self.cmp(b))
    }
}
impl Ord for Queue {
    fn cmp(&self, b: &Self) -> Ordering {
        b.score
            .total_cmp(&self.score)
            .then_with(|| b.node.cmp(&self.node))
    }
}
fn distance(a: Position, b: Position) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}
fn cell(p: Position) -> (i32, i32) {
    ((p[0] / CELL).floor() as i32, (p[1] / CELL).floor() as i32)
}
fn project(p: Position, a: Position, b: Position) -> Position {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let t =
        (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy).max(1e-9)).clamp(0., 1.);
    [a[0] + t * dx, a[1] + t * dy, a[2] + t * (b[2] - a[2])]
}
fn append(out: &mut Vec<Position>, p: Position) {
    if out.last().is_none_or(|q| distance(*q, p) > 0.05) {
        out.push(p);
    }
}
impl RoadNetwork {
    pub fn load_optional(folder: &Path) -> Result<Option<Arc<Self>>> {
        let manifest = folder.join("roads.json");
        if !manifest.exists() {
            return Ok(None);
        }
        let receipt: serde_json::Value = serde_json::from_slice(&std::fs::read(manifest)?)?;
        let parts = receipt["parts"]
            .as_array()
            .context("Road network needs runtime parts")?;
        ensure!(
            !parts.is_empty() && parts.len() <= 8,
            "Invalid road graph parts"
        );
        let mut bytes = Vec::new();
        for (index, part) in parts.iter().enumerate() {
            let expected = format!("roads-{index}.bin");
            ensure!(
                part.as_str() == Some(expected.as_str()),
                "Invalid road graph part path"
            );
            use std::io::Read;
            std::fs::File::open(folder.join(expected))?
                .take(32 * 1024 * 1024 + 1)
                .read_to_end(&mut bytes)?;
            ensure!(
                bytes.len() <= (index + 1) * 32 * 1024 * 1024,
                "Road graph part exceeds its byte budget"
            );
        }
        ensure!(
            format!("{:x}", Sha256::digest(&bytes)) == receipt["sha256"].as_str().unwrap_or(""),
            "Mapped road graph checksum failed; rebuild the road network"
        );
        let structures: serde_json::Value =
            serde_json::from_slice(&std::fs::read(folder.join("structures/manifest.json"))?)?;
        ensure!(
            receipt["sourceRevision"] == structures["revision"],
            "Road graph does not match mapped roads; rebuild the road network"
        );
        Ok(Some(Arc::new(Self::decode(&bytes)?)))
    }
    fn decode(bytes: &[u8]) -> Result<Self> {
        ensure!(
            bytes.len() >= 12 && &bytes[..4] == b"RDN1",
            "Invalid road network header"
        );
        let word = |i| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
        let n = word(4) as usize;
        let m = word(8) as usize;
        ensure!(
            n > 0 && n <= 12000000 && m <= 16000000 && bytes.len() == 12 + n * 12 + m * 8,
            "Invalid road network dimensions"
        );
        let mut points = Vec::with_capacity(n);
        for i in 0..n {
            let p = std::array::from_fn(|k| f32::from_bits(word(12 + i * 12 + k * 4)) as f64);
            ensure!(
                p.iter().all(|x| x.is_finite())
                    && p[0].abs() <= 1000000.
                    && p[1].abs() <= 1000000.
                    && (-1000. ..=20000.).contains(&p[2]),
                "Invalid road coordinates"
            );
            points.push(p);
        }
        let mut edges = Vec::with_capacity(m);
        let mut offsets = vec![0u32; n + 1];
        let mut cells: HashMap<_, Vec<u32>> = HashMap::new();
        for i in 0..m {
            let a = word(12 + n * 12 + i * 8);
            let b = word(16 + n * 12 + i * 8);
            ensure!(
                a != b && (a as usize) < n && (b as usize) < n,
                "Invalid road edge"
            );
            ensure!(
                distance(points[a as usize], points[b as usize]) <= 20000.,
                "Road edge exceeds mapped segment budget"
            );
            edges.push([a, b]);
            offsets[a as usize + 1] += 1;
            offsets[b as usize + 1] += 1;
            let ca = cell(points[a as usize]);
            let cb = cell(points[b as usize]);
            for x in ca.0.min(cb.0)..=ca.0.max(cb.0) {
                for y in ca.1.min(cb.1)..=ca.1.max(cb.1) {
                    cells.entry((x, y)).or_default().push(i as u32);
                }
            }
        }
        for i in 1..offsets.len() {
            offsets[i] += offsets[i - 1];
        }
        let mut neighbors = vec![0u32; m * 2];
        let mut next = offsets[..n].to_vec();
        for &[a, b] in &edges {
            neighbors[next[a as usize] as usize] = b;
            next[a as usize] += 1;
            neighbors[next[b as usize] as usize] = a;
            next[b as usize] += 1;
        }
        let mut components = vec![u32::MAX; n];
        let mut stack = Vec::new();
        for i in 0..n {
            if components[i] != u32::MAX {
                continue;
            }
            components[i] = i as u32;
            stack.push(i as u32);
            while let Some(at) = stack.pop() {
                for &to in
                    &neighbors[offsets[at as usize] as usize..offsets[at as usize + 1] as usize]
                {
                    if components[to as usize] == u32::MAX {
                        components[to as usize] = i as u32;
                        stack.push(to);
                    }
                }
            }
        }
        Ok(Self {
            points,
            edges,
            offsets,
            neighbors,
            components,
            cells,
        })
    }
    fn snaps(&self, p: Position, terrain: &Terrain) -> Vec<Snap> {
        let c = cell(p);
        let mut seen = HashSet::new();
        let mut found = Vec::new();
        for dx in -1..=1 {
            for dy in -1..=1 {
                if let Some(edges) = self.cells.get(&(c.0 + dx, c.1 + dy)) {
                    for &index in edges {
                        if !seen.insert(index) {
                            continue;
                        }
                        let [a, b] = self.edges[index as usize];
                        let point = project(p, self.points[a as usize], self.points[b as usize]);
                        let d = distance(p, point);
                        if d > SNAP {
                            continue;
                        }
                        // Only the short entry/exit connector can go off road. It must
                        // remain on known land; mapped road segments may include bridges.
                        let steps = (d / 10.).ceil().max(1.) as usize;
                        if (0..steps).any(|i| {
                            let f = i as f64 / steps as f64;
                            let q = [
                                p[0] + f * (point[0] - p[0]),
                                p[1] + f * (point[1] - p[1]),
                                0.,
                            ];
                            let h = terrain.sample(q);
                            !terrain.contains(q) || h < 0. || (terrain.zero_is_no_data && h == 0.)
                        }) {
                            continue;
                        }
                        found.push(Snap {
                            edge: index as usize,
                            point,
                            distance: d,
                        });
                    }
                }
            }
        }
        found.sort_by(|a, b| a.distance.total_cmp(&b.distance).then(a.edge.cmp(&b.edge)));
        if let Some(first) = found.first() {
            let nearest = first.distance;
            found.retain(|snap| snap.distance <= nearest + 1.);
        }
        found.truncate(12);
        found
    }
    pub fn path(&self, from: Position, to: Position, terrain: &Terrain) -> Result<Vec<Position>> {
        let starts = self.snaps(from, terrain);
        let ends = self.snaps(to, terrain);
        ensure!(
            !starts.is_empty(),
            "No mapped road within 500 m of the ground unit"
        );
        ensure!(
            !ends.is_empty(),
            "No mapped road within 500 m of the destination"
        );
        let end_components: HashSet<_> = ends
            .iter()
            .map(|s| self.components[self.edges[s.edge][0] as usize])
            .collect();
        let mut visits: HashMap<u32, Visit> = HashMap::new();
        let mut queue = BinaryHeap::new();
        let mut goals: HashMap<u32, (f64, usize)> = HashMap::new();
        for (i, s) in ends.iter().enumerate() {
            for node in self.edges[s.edge] {
                let cost = s.distance + distance(s.point, self.points[node as usize]);
                if goals.get(&node).is_none_or(|v| cost < v.0) {
                    goals.insert(node, (cost, i));
                }
            }
        }
        let mut best = f64::INFINITY;
        let mut direct = None;
        let mut finish = None;
        for (i, s) in starts.iter().enumerate() {
            if !end_components.contains(&self.components[self.edges[s.edge][0] as usize]) {
                continue;
            }
            for (j, e) in ends.iter().enumerate().filter(|(_, e)| e.edge == s.edge) {
                let cost = s.distance + distance(s.point, e.point) + e.distance;
                if cost < best {
                    best = cost;
                    direct = Some((i, j));
                }
            }
            for node in self.edges[s.edge] {
                let cost = s.distance + distance(s.point, self.points[node as usize]);
                if visits.get(&node).is_none_or(|v| cost < v.cost) {
                    visits.insert(
                        node,
                        Visit {
                            cost,
                            parent: None,
                            root: i,
                        },
                    );
                    queue.push(Queue {
                        node,
                        cost,
                        score: cost + distance(self.points[node as usize], to),
                    });
                }
            }
        }
        ensure!(
            !queue.is_empty(),
            "No connected mapped road route between these points"
        );
        let mut expanded = 0;
        while let Some(q) = queue.pop() {
            if q.score >= best {
                break;
            }
            let Some(v) = visits.get(&q.node).copied() else {
                continue;
            };
            if q.cost > v.cost {
                continue;
            }
            expanded += 1;
            ensure!(
                expanded <= SEARCH_LIMIT,
                "Road search is too large; add an intermediate destination"
            );
            if let Some(&(cost, end)) = goals.get(&q.node) {
                if v.cost + cost < best {
                    best = v.cost + cost;
                    finish = Some((q.node, end));
                    direct = None;
                }
            }
            for &node in &self.neighbors
                [self.offsets[q.node as usize] as usize..self.offsets[q.node as usize + 1] as usize]
            {
                let cost =
                    v.cost + distance(self.points[q.node as usize], self.points[node as usize]);
                if visits.get(&node).is_none_or(|old| cost < old.cost) {
                    visits.insert(
                        node,
                        Visit {
                            cost,
                            parent: Some(q.node),
                            root: v.root,
                        },
                    );
                    queue.push(Queue {
                        node,
                        cost,
                        score: cost + distance(self.points[node as usize], to),
                    });
                }
            }
        }
        let mut path = vec![from];
        if let Some((start, end)) = direct {
            append(&mut path, starts[start].point);
            append(&mut path, ends[end].point);
        } else if let Some((node, end)) = finish {
            let root = visits[&node].root;
            let mut chain = vec![node];
            let mut at = node;
            while let Some(parent) = visits[&at].parent {
                chain.push(parent);
                at = parent;
            }
            append(&mut path, starts[root].point);
            for node in chain.into_iter().rev() {
                append(&mut path, self.points[node as usize]);
            }
            append(&mut path, ends[end].point);
        } else {
            bail!("No connected mapped road route between these points");
        }
        let mut to = to;
        to[2] = terrain.sample(to) + 1.5;
        append(&mut path, to);
        ensure!(
            path.len() <= MAX_ROAD_POINTS,
            "Road route is too long; use shorter orders"
        );
        Ok(path)
    }
    pub fn plan(
        &self,
        from: Position,
        targets: &[Position],
        looping: bool,
        terrain: &Terrain,
    ) -> Result<Plan> {
        let mut plan = Plan::default();
        let mut from = from;
        for target in targets {
            let path = self.path(from, *target, terrain)?;
            for point in path {
                append(&mut plan.points, point);
            }
            plan.stops.push(plan.points.len().saturating_sub(1));
            from = *target;
            ensure!(
                plan.points.len() <= MAX_ROAD_POINTS,
                "Road route is too long; use shorter orders"
            );
        }
        plan.loop_start = plan.stops.first().copied().unwrap_or(0);
        if looping && targets.len() > 1 {
            for point in self.path(from, targets[0], terrain)? {
                append(&mut plan.points, point);
            }
            ensure!(
                plan.points.len() <= MAX_ROAD_POINTS,
                "Road route is too long; use shorter orders"
            );
        }
        Ok(plan)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn terrain() -> Terrain {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let file = std::env::temp_dir().join(format!(
            "theater-road-test-{}-{}.f32",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        std::fs::write(&file, 10f32.to_le_bytes().repeat(4)).unwrap();
        let result = Terrain::load(
            json!({"width":2,"height":2,"widthMeters":10000.,"heightMeters":10000.}),
            &file,
        )
        .unwrap();
        std::fs::remove_file(file).unwrap();
        result
    }
    fn graph(points: &[Position], edges: &[[u32; 2]]) -> RoadNetwork {
        let mut raw = b"RDN1".to_vec();
        raw.extend_from_slice(&(points.len() as u32).to_le_bytes());
        raw.extend_from_slice(&(edges.len() as u32).to_le_bytes());
        for p in points {
            for v in p {
                raw.extend_from_slice(&(*v as f32).to_le_bytes());
            }
        }
        for e in edges {
            for v in e {
                raw.extend_from_slice(&v.to_le_bytes());
            }
        }
        RoadNetwork::decode(&raw).unwrap()
    }
    #[test]
    fn follows_bends_and_snaps_to_segment_interiors() {
        let t = terrain();
        let roads = graph(
            &[[0., 0., 11.5], [1000., 0., 11.5], [1000., 1000., 11.5]],
            &[[0, 1], [1, 2]],
        );
        let path = roads
            .path([200., 0., 11.5], [1000., 800., 11.5], &t)
            .unwrap();
        assert!(path.contains(&[1000., 0., 11.5]));
        assert_eq!(path.first().unwrap(), &[200., 0., 11.5]);
        assert_eq!(path.last().unwrap(), &[1000., 800., 11.5]);
        let direct = roads.path([200., 0., 11.5], [700., 0., 11.5], &t).unwrap();
        assert_eq!(direct, vec![[200., 0., 11.5], [700., 0., 11.5]]);
    }
    #[test]
    fn disconnected_roads_do_not_get_a_fake_straight_link() {
        let t = terrain();
        let roads = graph(
            &[
                [0., 0., 11.5],
                [1000., 0., 11.5],
                [0., 1000., 11.5],
                [1000., 1000., 11.5],
            ],
            &[[0, 1], [2, 3]],
        );
        assert!(roads
            .path([100., 0., 11.5], [100., 1000., 11.5], &t)
            .unwrap_err()
            .to_string()
            .contains("connected"));
    }
    #[test]
    fn patrol_closes_on_the_first_destination_not_the_original_start() {
        let t = terrain();
        let roads = graph(
            &[[0., 0., 11.5], [1000., 0., 11.5], [1000., 1000., 11.5]],
            &[[0, 1], [1, 2]],
        );
        let plan = roads
            .plan(
                [0., 0., 11.5],
                &[[800., 0., 0.], [1000., 800., 0.]],
                true,
                &t,
            )
            .unwrap();
        assert_eq!(plan.points.last().unwrap()[..2], [800., 0.]);
        assert_eq!(plan.points[plan.loop_start][..2], [800., 0.]);
    }
    #[test]
    #[ignore = "Loads the full offline regional graph"]
    fn shipped_taipei_roads_route_through_real_connected_segments() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("content/terrains/taiwan-strait");
        let meta: serde_json::Value =
            serde_json::from_slice(&std::fs::read(root.join("metadata.json")).unwrap()).unwrap();
        let t = Terrain::load(meta, &root.join("elevation.f32")).unwrap();
        let now = std::time::Instant::now();
        let roads = RoadNetwork::load_optional(&root).unwrap().unwrap();
        let wanted = [120000., 138000., 0.];
        let start = roads
            .points
            .iter()
            .enumerate()
            .min_by(|a, b| distance(*a.1, wanted).total_cmp(&distance(*b.1, wanted)))
            .unwrap()
            .0;
        let component = roads.components[start];
        let wanted = [wanted[0] + 3000., wanted[1] + 3000., 0.];
        let end = roads
            .points
            .iter()
            .enumerate()
            .filter(|(i, _)| roads.components[*i] == component)
            .min_by(|a, b| distance(*a.1, wanted).total_cmp(&distance(*b.1, wanted)))
            .unwrap()
            .0;
        let from = roads.points[start];
        let to = roads.points[end];
        let path = roads.path(from, to, &t).unwrap();
        assert!(path.len() > 5);
        assert!(distance(from, to) > 2000.);
        eprintln!(
            "Regional graph load + Taipei route: {:?}; {} mapped route points",
            now.elapsed(),
            path.len()
        );
    }
}
