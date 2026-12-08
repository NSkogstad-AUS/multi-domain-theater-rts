"""Derive a bidirectional driving graph from the retained OSM road ribbons.

.venv/bin/python tools/build_road_network.py

The source cache is optional: road centerlines are recovered from the paired
triangles of the shipped fine road meshes, keeping routing aligned with the
roads actually drawn. This planning graph has no traffic/access restrictions.
"""
import gzip
import hashlib
import json
import math
from pathlib import Path
import struct
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'content/terrains/taiwan-strait'


def road_segments(raw, entry):
    magic, vertices, indices, groups = struct.unpack_from('<4I', raw)
    if magic not in (0x31534d54, 0x32534d54):
        raise ValueError('Unsupported structure encoding')
    start = 16 + groups * 12
    scale = entry['scale']
    dtype = '<f4' if scale == 1 else '<i2'
    coordinates = np.frombuffer(raw, dtype=dtype, count=vertices * 3, offset=start).copy().reshape(-1, 3)
    if magic == 0x32534d54 and scale != 1:
        coordinates = np.cumsum(coordinates.astype(np.int64), axis=0).astype(np.int16)
    offset = (start + coordinates.nbytes + 3) & ~3
    encoded = np.frombuffer(raw, dtype='<u4', count=indices, offset=offset)
    if magic == 0x32534d54:
        signed = ((encoded >> 1).astype(np.int64) ^ -(encoded & 1).astype(np.int64))
        encoded = np.cumsum(signed).astype(np.uint32)
    for group in range(groups):
        first, count, material = struct.unpack_from('<3I', raw, 16 + group * 12)
        if material != 1:
            continue
        if count % 6:
            raise ValueError('Road ribbon does not contain paired triangles')
        triangles = encoded[first:first + count].reshape(-1, 6)
        if not np.all(triangles[:, 1] == triangles[:, 3]) or not np.all(triangles[:, 2] == triangles[:, 5]):
            raise ValueError('Unexpected road ribbon triangle topology')
        p = coordinates[triangles[:, [0, 1, 2, 4]]].astype(np.float64) * scale
        a = (p[:, 0] + p[:, 1]) / 2
        b = (p[:, 2] + p[:, 3]) / 2
        for points in (a, b):
            points[:, 0] += entry['origin'][0]
            points[:, 2] -= entry['origin'][1]
            # Scene [east, up, -north] -> simulation [east, north, up].
        for aa, bb in zip(a, b):
            yield (aa[0], -aa[2], aa[1] + .5), (bb[0], -bb[2], bb[1] + .5)


def main():
    folder = PACK / 'structures'
    manifest = json.loads((folder / 'manifest.json').read_text())
    nodes = []
    buckets = {}
    edges = set()
    def node(p):
        cell = math.floor(p[0]), math.floor(p[1])
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for i in buckets.get((cell[0] + dx, cell[1] + dy), ()):
                    q = nodes[i]
                    if math.hypot(p[0] - q[0], p[1] - q[1]) <= .8 and abs(p[2] - q[2]) <= 5:
                        return i
        i = len(nodes)
        nodes.append(tuple(round(v, 2) for v in p))
        buckets.setdefault(cell, []).append(i)
        return i
    used = []
    for index, entry in enumerate(manifest['tiles']):
        if not entry.get('counts', {}).get('road'):
            continue
        raw = gzip.decompress((folder / entry['file']).read_bytes())
        if hashlib.sha256(raw).hexdigest() != entry['sha256']:
            raise ValueError(f"Road source checksum failed: {entry['file']}")
        used.append(entry['file'])
        for a, b in road_segments(raw, entry):
            if any(abs(p[0]) > 500000 or abs(p[1]) > 500000 for p in (a, b)):
                continue
            aa, bb = node(a), node(b)
            if aa != bb:
                edges.add((min(aa, bb), max(aa, bb)))
        if index % 200 == 0:
            print(f'{index}/{len(manifest["tiles"])} meshes: {len(nodes):,} nodes, {len(edges):,} edges', flush=True)
    raw = bytearray(struct.pack('<4sII', b'RDN1', len(nodes), len(edges)))
    raw.extend(np.asarray(nodes, dtype='<f4').tobytes())
    raw.extend(np.asarray(sorted(edges), dtype='<u4').tobytes())
    (PACK / 'roads.bin').write_bytes(raw)
    receipt = {
        'version': 1, 'file': 'roads.bin', 'sha256': hashlib.sha256(raw).hexdigest(),
        'nodes': len(nodes), 'edges': len(edges), 'bytes': len(raw),
        'sourceRevision': manifest['revision'], 'sourceMeshes': len(used),
        'source': 'Mapped OpenStreetMap road geometry retained in structures/manifest.json',
        'attribution': '© OpenStreetMap contributors', 'license': 'ODbL-1.0',
        'sourceUrl': 'https://www.openstreetmap.org/copyright',
        'note': 'Bidirectional planning graph derived from road ribbon centerlines. No one-way, turn, access, weight or bridge-clearance restrictions. Junctions share centerline endpoints within 0.8 m and 5 m height; grade-separated topology may be incomplete. No invented cross-water links.'
    }
    (PACK / 'roads.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(receipt), flush=True)


if __name__ == '__main__':
    main()
    import simplify_road_network
    simplify_road_network.main()
    import write_road_parts
    write_road_parts.main()
