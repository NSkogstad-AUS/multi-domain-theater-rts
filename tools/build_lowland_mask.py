"""Mark ETOPO samples below 0 m that the OSM coastline puts on land.

uv run --group terrain python tools/build_lowland_mask.py

Dike-protected coastal plains (south-west Taiwan's subsided fish-pond coast,
reclaimed Fujian/Zhejiang flats) sit a few metres below the model sea. Rendered
naively they flood as sea with a stair-stepped coastline. OSM coastlines carry
land on their left, so the nearest coastline segment decides each sample's side;
mapped rivers stay water. Only display uses the result: physics heights and the
detail tiles are unchanged. Samples with no coastline nearby (no OSM coverage,
e.g. Yaeyama, Batanes) are left as they are.
"""
from pathlib import Path
import json
import math

import numpy as np
import osmium
import shapely
from shapely.geometry import LineString, Point
from shapely.strtree import STRtree

import height_tiles

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'content/terrains/taiwan-strait'
OSM = ROOT / '.terrain-import/osm-taiwan'
CENTER = (23.8, 120.35)
EVIDENCE_METERS = 12000  # nearest coastline must be this close to decide
NEAR_LAND_SAMPLES = 8    # only test below-zero samples within ~4 km of land
DEEPEST = -30.0          # deeper than this is never dry land here


def project(lon, lat):
    return ((lon - CENTER[1]) * 111320 * math.cos(math.radians(CENTER[0])),
            (lat - CENTER[0]) * 111320)


def load_coast(sources):
    """Coastline segments and river-area polygons from the cached extracts."""
    segments, rivers = [], []
    for pbf in sources:
        fp = (osmium.FileProcessor(str(pbf)).with_locations().with_areas()
              .with_filter(osmium.filter.KeyFilter('natural', 'waterway', 'water')))
        for obj in fp:
            tags = obj.tags
            if obj.is_way() and tags.get('natural') == 'coastline':
                try:
                    points = [project(n.lon, n.lat) for n in obj.nodes]
                except osmium.InvalidLocationError:
                    continue
                segments += zip(points, points[1:])
            elif obj.is_area() and (tags.get('waterway') == 'riverbank'
                                    or tags.get('water') in ('river', 'canal')):
                for outer in obj.outer_rings():
                    ring = [project(n.lon, n.lat) for n in outer]
                    if len(ring) >= 4:
                        rivers.append(shapely.Polygon(ring))
    return segments, rivers


def side(point, a, b):
    """>0 when point is left of a→b (OSM coastline: land)."""
    return (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0])


def land_side(p, tied):
    """Land/water from the nearest coastline segment(s).

    When the nearest point is a vertex shared by an incoming a→v and outgoing
    v→b segment, a convex land corner (left turn) is land only if p is left of
    both; a reflex corner is land if p is left of either.
    """
    votes = [side(p, *s) > 0 for s in tied]
    if all(votes) or not any(votes):
        return votes[0]
    for (a, v), (v2, b) in ((x, y) for x in tied for y in tied if x[1] == y[0]):
        if v == v2:
            convex = side(b, a, v) > 0
            left = side(p, a, v) > 0, side(p, v, b) > 0
            return all(left) if convex else any(left)
    return sum(votes) > len(votes) / 2


def classify(points, segments, rivers):
    """True for points the coastline puts on land; None without evidence."""
    lines = [LineString(s) for s in segments]
    tree = STRtree(lines)
    river_tree = STRtree(rivers) if rivers else None
    result = []
    for p in points:
        point = Point(p)
        if river_tree is not None and len(river_tree.query(point, predicate='within')):
            result.append(False)
            continue
        near = tree.query(point.buffer(EVIDENCE_METERS))
        if not len(near):
            result.append(None)
            continue
        distances = [lines[i].distance(point) for i in near]
        best = min(distances)
        tied = [segments[i] for i, d in zip(near, distances) if d <= best + 1e-6]
        result.append(land_side(p, tied))
    return result


def main():
    manifest = json.loads((PACK / 'detail/manifest.json').read_text())
    n = manifest['segments']; count = 2 ** manifest['maxLevel']; size = n * count + 1
    heights = np.empty((size, size), dtype=np.float32)
    folder = PACK / 'detail' / manifest['revision'] / str(manifest['maxLevel'])
    for y in range(count):
        for x in range(count):
            heights[y*n:y*n+n+1, x*n:x*n+n+1] = height_tiles.read(folder / f'{x}-{y}{height_tiles.SUFFIX}', manifest)
    spacing = manifest['widthMeters'] / (size - 1)
    land = heights >= 0
    near = land.copy()
    for _ in range(NEAR_LAND_SAMPLES):  # 4-neighbour dilation
        near[1:] |= near[:-1]; near[:-1] |= near[1:]; near[:, 1:] |= near[:, :-1]; near[:, :-1] |= near[:, 1:]
    rows, cols = np.where(near & ~land & (heights > DEEPEST))
    points = [((c - (size - 1) / 2) * spacing, ((size - 1) / 2 - r) * spacing) for r, c in zip(rows, cols)]

    sources = sorted(OSM.glob('*-[0-9]*.osm.pbf'))
    segments, rivers = load_coast(sources)
    print(f'{len(segments)} coastline segments, {len(rivers)} river areas, {len(points)} candidates')
    verdict = classify(points, segments, rivers)
    indices = sorted(int(r) * size + int(c) for r, c, v in zip(rows, cols, verdict) if v)
    result = {
        'version': 1, 'sourceRevision': manifest['revision'], 'columns': size,
        'spacingMeters': spacing, 'displayHeightMeters': 2,
        'note': 'ETOPO samples below 0 m on the land side of the mapped OSM coastline '
                '(dike-protected or reclaimed lowland). Display only: drawn as land just '
                'above the model sea; simulation heights are unchanged.',
        'sources': [p.name for p in sources], 'attribution': '© OpenStreetMap contributors, ODbL',
        'indices': indices,
    }
    out = PACK / 'lowland.json'
    out.write_text(json.dumps(result, separators=(',', ':')))
    print(f'{len(indices)} lowland samples of {len(points)} tested; {out.stat().st_size} bytes')


if __name__ == '__main__':
    main()
