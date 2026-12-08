"""Add sourced Overture building coverage beside the retained OSM scenery.

uv run --with overturemaps==2.1.1 --with shapely --with numpy tools/import_building_detail.py

Source parquet and checksums stay in .terrain-import; distributed meshes are
ODbL. Existing OSM buildings take priority. No generated footprints are used.
"""
from collections import Counter, OrderedDict
from datetime import datetime, timezone
import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path
import struct
import subprocess

import numpy as np
import shapely
from shapely import STRtree

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'content/terrains/taiwan-strait'
CACHE = ROOT / '.terrain-import/buildings'
RELEASE = '2026-11-18.0'
# Taiwan and offshore islands; mainland scenery retains its existing OSM data.
BBOX = (119.2, 21.8, 122.1, 25.5)


def geometry_source(sources):
    return next((s for s in sources if s['property'] == ''), {})


def acquire():
    import overturemaps.core as overture
    import pyarrow as pa
    import pyarrow.parquet as pq
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f'taiwan-{RELEASE}.parquet'
    receipt_path = path.with_suffix('.json')
    if path.exists() and receipt_path.exists():
        receipt = json.loads(receipt_path.read_text())
        if hashlib.sha256(path.read_bytes()).hexdigest() != receipt['sha256']:
            raise ValueError('Building source cache checksum mismatch')
        return path, receipt
    dataset, bounds = overture._prepare_query('building', bbox=BBOX, release=RELEASE,
                                              connect_timeout=20, request_timeout=90)
    columns = ['id', 'geometry', 'height', 'num_floors', 'sources', 'is_underground']
    temporary = path.with_suffix('.part')
    sources = Counter()
    count = scanned = 0
    writer = None
    try:
        for batch in dataset.to_batches(columns=columns, filter=bounds, batch_size=32768,
                                         batch_readahead=2, fragment_readahead=2):
            scanned += batch.num_rows
            rows = batch.column('sources').to_pylist()
            keep = [geometry_source(s).get('dataset') != 'OpenStreetMap' for s in rows]
            batch = batch.filter(pa.array(keep, type=pa.bool_()))
            if not batch.num_rows:
                continue
            if writer is None:
                writer = pq.ParquetWriter(temporary, batch.schema, compression='zstd')
            writer.write_batch(batch)
            count += batch.num_rows
            sources.update(geometry_source(s).get('dataset', 'unknown') for s, k in zip(rows, keep) if k)
            if count % 100000 < batch.num_rows:
                print(f'Downloaded {count:,} supplemental footprints ({scanned:,} total scanned)', flush=True)
    finally:
        if writer is not None:
            writer.close()
    if not count:
        raise ValueError('No additional building footprints in the requested coverage')
    temporary.replace(path)
    receipt = {
        'provider': 'Overture Maps Foundation', 'release': RELEASE, 'bbox': BBOX,
        'sourceUrl': f'https://overturemaps-us-west-2.s3.amazonaws.com/release/{RELEASE}/theme=buildings/type=building/',
        'documentation': 'https://docs.overturemaps.org/guides/buildings/',
        'license': 'ODbL-1.0', 'acquiredUTC': datetime.now(timezone.utc).isoformat(),
        'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'bytes': path.stat().st_size,
        'features': count, 'sourceDatasets': dict(sources),
        'scope': 'Non-OSM building footprints in Taiwan and offshore islands; existing OSM footprints take priority',
    }
    receipt_path.write_text(json.dumps(receipt, indent=2) + '\n')
    return path, receipt


def roof_triangles(raw, entry):
    """Recover footprint triangles from the actual existing roof geometry."""
    magic, vertices, indices, groups = struct.unpack_from('<4I', raw)
    if magic not in (0x31534d54, 0x32534d54):
        raise ValueError('Unsupported source mesh')
    start = 16 + groups * 12
    scale = entry['scale']
    positions = np.frombuffer(raw, dtype='<f4' if scale == 1 else '<i2',
                              count=vertices * 3, offset=start).copy().reshape(-1, 3)
    if magic == 0x32534d54 and scale != 1:
        positions = np.cumsum(positions.astype(np.int64), axis=0).astype(np.int16)
    offset = (start + positions.nbytes + 3) & ~3
    index = np.frombuffer(raw, dtype='<u4', count=indices, offset=offset)
    if magic == 0x32534d54:
        delta = (index >> 1).astype(np.int64) ^ -(index & 1).astype(np.int64)
        index = np.cumsum(delta).astype(np.uint32)
    for i in range(groups):
        first, count, material = struct.unpack_from('<3I', raw, 16 + i * 12)
        if material != 0:
            continue
        p = positions[index[first:first + count].reshape(-1, 3)].astype(np.float64) * scale
        roofs = p[np.ptp(p[:, :, 1], axis=1) < .01]
        xy = roofs[:, :, [0, 2]].copy()
        xy[:, :, 0] += entry['origin'][0]
        xy[:, :, 1] = entry['origin'][1] - xy[:, :, 1]
        polygons = shapely.polygons(xy)
        return polygons[shapely.area(polygons) > .1]
    return np.array([], dtype=object)


class ExistingBuildings:
    def __init__(self):
        self.folder = PACK / 'structures'
        self.manifest = json.loads((self.folder / 'manifest.json').read_text())
        self.entries = {}
        self.cache = OrderedDict()
        for entry in self.manifest['tiles']:
            if entry['counts'].get('building'):
                self.entries.setdefault(entry['id'], []).append(entry)

    def tree(self, x, y):
        key = (x, y)
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key]
        polygons = []
        # Adjacent tiles cover buildings whose footprint crosses a tile edge.
        for xx in range(x - 1, x + 2):
            for yy in range(y - 1, y + 2):
                for entry in self.entries.get(f'{xx}-{yy}', []):
                    raw = gzip.decompress((self.folder / entry['file']).read_bytes())
                    if hashlib.sha256(raw).hexdigest() != entry['sha256']:
                        raise ValueError('Existing building mesh checksum mismatch')
                    polygons.extend(roof_triangles(raw, entry))
        tree = STRtree(polygons)
        self.cache[key] = tree
        while len(self.cache) > 12:
            self.cache.popitem(last=False)
        return tree

    def overlaps(self, polygons, x, y):
        tree = self.tree(x, y)
        pairs = tree.query(polygons, predicate='intersects')
        area = np.zeros(len(polygons))
        if pairs.shape[1]:
            intersections = shapely.intersection(polygons[pairs[0]], tree.geometries[pairs[1]])
            area = np.bincount(pairs[0], weights=shapely.area(intersections), minlength=len(polygons))
        return area >= np.maximum(2., shapely.area(polygons) * .1)


def prepare(path, receipt):
    import pyarrow.parquet as pq
    folder = CACHE / 'features'
    folder.mkdir(exist_ok=True)
    for old in folder.glob('cell-*.jsonl'):
        old.unlink()
    existing = ExistingBuildings()
    metadata = json.loads((PACK / 'metadata.json').read_text())
    lat, lon = metadata['center']['latitude'], metadata['center']['longitude']
    factor = 111320 * math.cos(math.radians(lat))

    def project(coordinates):
        return np.column_stack(((coordinates[:, 0] - lon) * factor,
                                (coordinates[:, 1] - lat) * 111320))

    totals = Counter()
    for batch in pq.ParquetFile(path).iter_batches(batch_size=32768):
        rows = batch.to_pydict()
        shapes = shapely.from_wkb(rows['geometry'])
        shapes = shapely.transform(shapes, project)
        shapes = shapely.simplify(shapes, .5, preserve_topology=True)
        polygons, parents = shapely.get_parts(shapes, return_index=True)
        centers = shapely.centroid(polygons)
        xy = np.column_stack((shapely.get_x(centers), shapely.get_y(centers)))
        valid = (shapely.is_valid(polygons) & (shapely.area(polygons) >= 10)
                 & (np.hypot(xy[:, 0], xy[:, 1]) < metadata['widthMeters'] / 2))
        cells = np.floor(xy / 8000).astype(np.int64)
        kept = valid.copy()
        for x, y in np.unique(cells[valid], axis=0):
            selected = np.flatnonzero(valid & (cells[:, 0] == x) & (cells[:, 1] == y))
            duplicate = existing.overlaps(polygons[selected], int(x), int(y))
            kept[selected[duplicate]] = False
            totals['osmOverlapExcluded'] += int(np.count_nonzero(duplicate))
        files = {}
        try:
            for i in np.flatnonzero(kept):
                parent = parents[i]
                if rows['is_underground'][parent]:
                    continue
                polygon = polygons[i]
                if polygon.geom_type != 'Polygon':
                    continue
                height = rows['height'][parent]
                method = 'source-height'
                if height is None or not 1 <= height < 900:
                    floors = rows['num_floors'][parent]
                    height = floors * 3 if floors and 0 < floors < 160 else 6
                    method = 'levels-estimate' if floors else 'default-estimate'
                p = xy[i]
                cell = (math.floor(p[0] / 4000), math.floor(p[1] / 4000))
                if cell not in files:
                    files[cell] = (folder / f'cell-{cell[0]}_{cell[1]}.jsonl').open('a')
                feature = {
                    'id': rows['id'][parent], 'kind': 'building', 'polygon': True,
                    'ring': [[round(x, 2), round(y, 2)] for x, y in polygon.exterior.coords[:-1]],
                    'holes': [[[round(x, 2), round(y, 2)] for x, y in r.coords[:-1]] for r in polygon.interiors],
                    'height': height, 'minHeight': 0, 'heightSource': method,
                }
                files[cell].write(json.dumps(feature, separators=(',', ':')) + '\n')
                totals['building'] += 1
                totals[method] += 1
        finally:
            for stream in files.values():
                stream.close()
        print(f'Prepared {totals["building"]:,} new footprints; {totals["osmOverlapExcluded"]:,} overlaps excluded', flush=True)
    source = {**receipt, 'osmStructureRevision': existing.manifest['revision'], 'statistics': dict(totals)}
    (folder / 'sources.json').write_text(json.dumps(source, indent=2) + '\n')
    return folder


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--download-only', action='store_true')
    args = parser.parse_args()
    path, receipt = acquire()
    if args.download_only:
        return
    folder = prepare(path, receipt)
    subprocess.run(['node', str(ROOT / 'tools/build_building_detail.mjs'), str(folder),
                    str(PACK / 'buildings')], check=True)
    metadata_path = PACK / 'metadata.json'
    metadata = json.loads(metadata_path.read_text())
    metadata['buildingManifest'] = '/terrains/taiwan-strait/buildings/manifest.json'
    metadata_path.write_text(json.dumps(metadata, indent=2) + '\n')


if __name__ == '__main__':
    main()
