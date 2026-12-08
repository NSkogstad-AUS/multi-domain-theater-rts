"""Restore at-grade junctions removed by display-polyline simplification.

Only intersecting mapped centerlines and road endpoints within 2.5 m are joined.
No long-distance, disconnected-component or cross-water shortcut is invented.
"""
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import struct

import numpy as np
import shapely
from shapely import STRtree

PACK = Path(__file__).resolve().parents[1] / 'content/terrains/taiwan-strait'
CELL = 8000
HEIGHT = 3.0
ENDPOINT = 2.5


def connect(points, edges, progress=lambda message: None):
    """Split real line crossings; snap only tiny gaps at dangling junctions."""
    xy = points[edges, :2].astype(np.float64)
    heights = points[edges, 2].astype(np.float64)
    direction = xy[:, 1] - xy[:, 0]
    length2 = np.maximum(1e-12, np.sum(direction * direction, axis=1))
    lower, upper = xy.min(axis=1), xy.max(axis=1)
    centers = np.floor(xy.mean(axis=1) / CELL).astype(np.int32)
    # Segments are < 8 km, so the owner cell and its eight neighbors suffice.
    if np.any(np.sqrt(length2) >= CELL):
        raise ValueError('Split long mapped segments before junction repair')
    keys = centers[:, 0].astype(np.int64) * 10000 + centers[:, 1]
    order = np.argsort(keys, kind='stable')
    unique, first, counts = np.unique(keys[order], return_index=True, return_counts=True)
    buckets = {int(key): order[start:start + count] for key, start, count in zip(unique, first, counts)}
    cells = sorted({(int(x) + dx, int(y) + dy) for x, y in np.unique(centers, axis=0)
                    for dx in (-1, 0, 1) for dy in (-1, 0, 1)})
    degrees = np.bincount(edges.ravel(), minlength=len(points))
    dangling = np.flatnonzero(degrees == 1)
    endpoint_cells = defaultdict(list)
    for node in dangling:
        endpoint_cells[tuple(np.floor(points[node, :2] / CELL).astype(int))].append(int(node))
    cuts = defaultdict(list)
    extra_points = []
    links = set()
    intersection_nodes = defaultdict(list)
    crossings = gaps = 0

    def node(point, candidates=()):
        for candidate in candidates:
            p = points[candidate]
            if np.linalg.norm(p[:2] - point[:2]) <= .8 and abs(p[2] - point[2]) <= HEIGHT:
                return int(candidate)
        key = tuple(np.rint(np.asarray(point[:2]) * 4).astype(int))
        for index in intersection_nodes[key]:
            if abs(extra_points[index][2] - point[2]) <= HEIGHT:
                return len(points) + index
        index = len(extra_points)
        extra_points.append(tuple(point))
        intersection_nodes[key].append(index)
        return len(points) + index

    def parameters(at, coords):
        return np.clip(np.sum((coords - xy[at, 0]) * direction[at], axis=1) / length2[at], 0, 1)

    for number, (x, y) in enumerate(cells):
        chunks = [buckets.get((x + dx) * 10000 + y + dy, [])
                  for dx in (-1, 0, 1) for dy in (-1, 0, 1)]
        local = np.concatenate(chunks).astype(np.int64)
        if not len(local):
            continue
        inside = ((lower[local, 0] <= (x + 1) * CELL + ENDPOINT)
                  & (upper[local, 0] >= x * CELL - ENDPOINT)
                  & (lower[local, 1] <= (y + 1) * CELL + ENDPOINT)
                  & (upper[local, 1] >= y * CELL - ENDPOINT))
        local = local[inside]
        if not len(local):
            continue
        lines = shapely.linestrings(xy[local])
        tree = STRtree(lines)
        pairs = tree.query(lines, predicate='intersects')
        a, b = local[pairs[0]], local[pairs[1]]
        # Shared endpoints already connect the graph. Do not split them again.
        valid = ((a < b) & (edges[a, 0] != edges[b, 0]) & (edges[a, 0] != edges[b, 1])
                 & (edges[a, 1] != edges[b, 0]) & (edges[a, 1] != edges[b, 1]))
        a, b = a[valid], b[valid]
        if len(a):
            intersections = shapely.intersection(shapely.linestrings(xy[a]), shapely.linestrings(xy[b]))
            valid = shapely.get_type_id(intersections) == 0  # Point, not collinear overlap.
            coords = np.column_stack((shapely.get_x(intersections[valid]), shapely.get_y(intersections[valid])))
            a, b = a[valid], b[valid]
            owned = np.all(np.floor(coords / CELL).astype(int) == (x, y), axis=1)
            a, b, coords = a[owned], b[owned], coords[owned]
            ta, tb = parameters(a, coords), parameters(b, coords)
            za = heights[a, 0] + ta * (heights[a, 1] - heights[a, 0])
            zb = heights[b, 0] + tb * (heights[b, 1] - heights[b, 0])
            for aa, bb, p, t1, t2, z1, z2 in zip(a, b, coords, ta, tb, za, zb):
                if abs(z1 - z2) > HEIGHT:
                    continue
                index = node((p[0], p[1], (z1 + z2) / 2), (*edges[aa], *edges[bb]))
                cuts[int(aa)].append((float(t1), index))
                cuts[int(bb)].append((float(t2), index))
                crossings += 1
        endpoints = np.asarray(endpoint_cells.get((x, y), []), dtype=np.int64)
        if len(endpoints):
            pairs = tree.query(shapely.points(points[endpoints, :2]), predicate='dwithin', distance=ENDPOINT)
            ends, at = endpoints[pairs[0]], local[pairs[1]]
            valid = (edges[at, 0] != ends) & (edges[at, 1] != ends)
            ends, at = ends[valid], at[valid]
            t = parameters(at, points[ends, :2])
            projected = xy[at, 0] + t[:, None] * direction[at]
            z = heights[at, 0] + t * (heights[at, 1] - heights[at, 0])
            for end, edge, p, ratio, altitude in zip(ends, at, projected, t, z):
                if abs(points[end, 2] - altitude) > HEIGHT:
                    continue
                index = node((p[0], p[1], altitude), edges[edge])
                cuts[int(edge)].append((float(ratio), index))
                if index != end:
                    links.add((min(int(end), index), max(int(end), index)))
                    gaps += 1
        if number % 100 == 0:
            progress(f'Junction cells {number}/{len(cells)}: {crossings:,} crossings, {gaps:,} tiny endpoint gaps')
    # Replace each affected edge with its ordered, road-aligned pieces.
    keep = np.ones(len(edges), dtype=bool)
    replacements = list(links)
    for index, split in cuts.items():
        keep[index] = False
        ordered = sorted([(0., int(edges[index, 0])), (1., int(edges[index, 1])), *split])
        chain = []
        for _, at in ordered:
            if not chain or chain[-1] != at:
                chain.append(at)
        replacements.extend((min(a, b), max(a, b)) for a, b in zip(chain, chain[1:]) if a != b)
    output = np.unique(np.concatenate((edges[keep], np.asarray(replacements, dtype=np.uint32).reshape(-1, 2))), axis=0)
    result = np.concatenate((points, np.asarray(extra_points, dtype=np.float32).reshape(-1, 3)))
    live = np.unique(output)
    remap = np.full(len(result), -1, dtype=np.int32)
    remap[live] = np.arange(len(live), dtype=np.int32)
    return result[live], remap[output].astype(np.uint32), {'crossingsRestored': crossings, 'endpointGapsRestored': gaps}


def main():
    source = PACK / 'roads.bin'
    receipt = json.loads((PACK / 'roads.json').read_text())
    if source.exists():
        raw = source.read_bytes()
    else:
        raw = b''.join((PACK / name).read_bytes() for name in receipt['parts'])
    if hashlib.sha256(raw).hexdigest() != receipt['sha256']:
        raise ValueError('Road source checksum failed')
    magic, n, m = struct.unpack_from('<4sII', raw)
    if magic != b'RDN1' or len(raw) != 12 + n * 12 + m * 8:
        raise ValueError('Invalid road graph')
    points = np.frombuffer(raw, dtype='<f4', count=n * 3, offset=12).reshape(-1, 3)
    edges = np.frombuffer(raw, dtype='<u4', count=m * 2, offset=12 + n * 12).reshape(-1, 2)
    points, edges, statistics = connect(points, edges, lambda s: print(s, flush=True))
    result = (struct.pack('<4sII', b'RDN1', len(points), len(edges))
              + points.astype('<f4').tobytes() + edges.astype('<u4').tobytes())
    source.write_bytes(result)
    receipt.update(nodes=len(points), edges=len(edges), bytes=len(result), sha256=hashlib.sha256(result).hexdigest(),
                   geometricJunctions={**statistics, 'maxHeightDifferenceMeters': HEIGHT, 'maxEndpointGapMeters': ENDPOINT})
    receipt['note'] = ('Bidirectional planning graph from mapped road ribbons, with at-grade geometric crossings restored and '
                       'dangling junction endpoints joined within 2.5 m horizontally and 3 m vertically. '
                       'No one-way, turn, access, weight or bridge-clearance restrictions. '
                       'Grade-separated topology may be incomplete. No invented long-distance or cross-water links.')
    (PACK / 'roads.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(receipt), flush=True)


if __name__ == '__main__':
    main()
    import write_road_parts
    write_road_parts.main()
