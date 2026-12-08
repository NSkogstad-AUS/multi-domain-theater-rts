// Supplement existing mapped scenery without changing the road-network revision.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { geometry, polygon, bake } from './build_map_structures.mjs';

const folder = process.argv[2], out = process.argv[3];
if (!folder || !out) throw Error('Usage: node tools/build_building_detail.mjs <source> <output>');
mkdirSync(out, { recursive: true });
const source = JSON.parse(readFileSync(join(folder, 'sources.json')));
const tiles = [];
for (const name of readdirSync(folder).filter(n => /^cell-.*\.jsonl$/.test(n)).sort()) {
  const [x, y] = name.slice(5, -6).split('_').map(Number);
  const mesh = geometry([x * 4000 + 2000, y * 4000 + 2000]);
  for (const line of readFileSync(join(folder, name), 'utf8').split('\n')) {
    if (line) polygon(mesh, JSON.parse(line), 0, true);
  }
  if (mesh.positions.length) tiles.push({ id: `building-${x}-${y}`, ...bake(mesh, .5, out) });
  if (tiles.length % 100 === 0) console.error(`Baked ${tiles.length} building detail tiles`);
}
const manifest = {
  version: 1, provider: 'Overture Maps Foundation', release: source.release,
  attribution: '© Overture Maps Foundation, © OpenStreetMap contributors; Qian Shi et al.',
  attributionUrl: 'https://docs.overturemaps.org/attribution/',
  license: 'ODbL-1.0', sources: 'sources.json',
  heightNote: 'Footprints are sourced, including ML-derived roofprints. Source heights used when available; levels × 3 m and missing-height 6 m massing are estimates.',
  overview: null, overviews: [], tiles, areas: [],
  statistics: source.statistics,
  osmStructureRevision: source.osmStructureRevision,
};
manifest.revision = createHash('sha256').update(JSON.stringify(manifest)).digest('hex').slice(0, 16);
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(out, 'sources.json'), JSON.stringify(source, null, 2) + '\n');
writeFileSync(join(out, 'ATTRIBUTION.md'), `# Supplemental building footprints\n\n${manifest.attribution}. Derived geometry database: ODbL 1.0.\n\nhttps://docs.overturemaps.org/attribution/\nhttps://www.openstreetmap.org/copyright\nhttps://opendatacommons.org/licenses/odbl/1-0/\n\nQian Shi et al., A First High-quality Vector Data of Buildings in East Asian Countries Based on a Comprehensive Large-scale Mapping Framework (CC BY 4.0): https://doi.org/10.5281/zenodo.8174931\n\n${manifest.heightNote}\n\nOverture release ${source.release}. Coverage, contributing source datasets, acquisition time, filtering statistics and source SHA-256 are retained in sources.json. Existing OSM footprints take priority; additional footprints overlapping existing roof geometry are excluded. Cached source parquet remains in .terrain-import/buildings in the authoring workspace.\n`);
const live = new Set(tiles.map(t => t.file));
for (const name of readdirSync(out)) if (/^[a-f0-9]{16}\.bin\.gz$/.test(name) && !live.has(name)) unlinkSync(join(out, name));
console.log(JSON.stringify({ tiles: tiles.length, buildings: tiles.reduce((n, t) => n + t.counts.building, 0), bytes: tiles.reduce((n, t) => n + t.compressedBytes, 0), revision: manifest.revision }));
