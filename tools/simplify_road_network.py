"""Compact degree-two centerlines while preserving junctions and road geometry."""
import hashlib
import json
from pathlib import Path
import struct

import numpy as np


def simplify(points, edges):
    n = len(points)
    starts = np.concatenate((edges[:, 0], edges[:, 1]))
    neighbors = np.concatenate((edges[:, 1], edges[:, 0]))
    order = np.argsort(starts, kind='stable')
    neighbors = neighbors[order]
    del starts, order
    counts = np.bincount(edges.ravel(), minlength=n)
    offsets = np.zeros(n + 1, dtype=np.int64)
    np.cumsum(counts, out=offsets[1:])
    seen = np.zeros(n, dtype=bool)
    output = []

    def reduce_chain(chain):
        keep = {0, len(chain) - 1}
        stack = [(0, len(chain) - 1)]
        samples = points[chain].astype(np.float64)
        while stack:
            first, last = stack.pop()
            if last - first < 2:
                continue
            vector = samples[last] - samples[first]
            length_squared = vector[0] ** 2 + vector[1] ** 2
            inner = samples[first + 1:last] - samples[first]
            t = np.clip((inner[:, 0] * vector[0] + inner[:, 1] * vector[1])
                        / max(length_squared, 1e-9), 0, 1)
            xy_error = np.hypot(inner[:, 0] - t * vector[0], inner[:, 1] - t * vector[1]) / .5
            height_error = np.abs(inner[:, 2] - t * vector[2]) / 1.0
            errors = np.maximum(xy_error, height_error)
            at = int(np.argmax(errors))
            if errors[at] > 1:
                mid = first + 1 + at
                keep.add(mid)
                stack.extend(((first, mid), (mid, last)))
        return [chain[i] for i in sorted(keep)]

    def trace(start, to):
        chain = [start]
        previous, at = start, int(to)
        while True:
            chain.append(at)
            if counts[at] != 2 or seen[at]:
                break
            seen[at] = True
            left, right = neighbors[offsets[at]:offsets[at + 1]]
            following = int(right if left == previous else left)
            previous, at = at, following
        compact = reduce_chain(chain)
        output.extend((min(x, y), max(x, y)) for x, y in zip(compact, compact[1:]) if x != y)

    for i in np.flatnonzero(counts != 2):
        i = int(i)
        for neighbor in neighbors[offsets[i]:offsets[i + 1]]:
            if counts[neighbor] == 2 and seen[neighbor]:
                continue
            trace(i, neighbor)
    # Components consisting entirely of degree-two nodes are closed road loops.
    for i in np.flatnonzero((counts == 2) & ~seen):
        if not seen[i]:
            trace(int(i), neighbors[offsets[i]])
    compact_edges = np.unique(np.asarray(output, dtype=np.uint32).reshape(-1, 2), axis=0)
    live = np.unique(compact_edges)
    remap = np.full(n, -1, dtype=np.int32)
    remap[live] = np.arange(len(live), dtype=np.int32)
    return points[live], remap[compact_edges].astype(np.uint32)


def main():
    pack = Path(__file__).resolve().parents[1] / 'content/terrains/taiwan-strait'
    raw = (pack / 'roads.bin').read_bytes()
    magic, n, m = struct.unpack_from('<4sII', raw)
    if magic != b'RDN1' or len(raw) != 12 + n * 12 + m * 8:
        raise ValueError('Invalid road graph')
    points = np.frombuffer(raw, dtype='<f4', count=n * 3, offset=12).reshape(-1, 3)
    edges = np.frombuffer(raw, dtype='<u4', count=m * 2, offset=12 + n * 12).reshape(-1, 2)
    points, edges = simplify(points, edges)
    result = (struct.pack('<4sII', b'RDN1', len(points), len(edges))
              + points.astype('<f4').tobytes() + edges.astype('<u4').tobytes())
    (pack / 'roads.bin').write_bytes(result)
    receipt = json.loads((pack / 'roads.json').read_text())
    receipt.update(nodes=len(points), edges=len(edges), bytes=len(result),
                   sha256=hashlib.sha256(result).hexdigest(),
                   centerlineSimplificationMeters=.5, heightSimplificationMeters=1.0,
                   junctionsPreserved=True)
    (pack / 'roads.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(json.dumps(receipt), flush=True)


if __name__ == '__main__':
    main()
