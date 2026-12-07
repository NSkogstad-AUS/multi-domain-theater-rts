"""Build the ROC-held territory polygon the console uses to assign sides.

uv run --group terrain python tools/build_territory.py
Assembles OSM's Taiwan national boundary (relation 449220: Taiwan, Penghu,
Kinmen, Matsu and outlying islets) from the cached Geofabrik Taiwan extract and
writes a ~100 m simplification to console/src/simulation/rocTerritory.json.
Members outside the extract (far South China Sea holdings) form their own rings
and lie beyond the 500 km theater, so they are left out.
"""
import json
from pathlib import Path
import sys

import osmium
import shapely
from shapely.geometry import LineString, mapping
from shapely.ops import polygonize, unary_union

sys.path.insert(0, str(Path(__file__).resolve().parent))
from import_map_structures import ROOT, extract, pbf_receipt

RELATION = 449220
TOLERANCE = 0.001  # degrees, about 100 m; the Kinmen–Xiamen channel is ~2 km wide
OUT = ROOT / 'console/src/simulation/rocTerritory.json'


def main():
    pbf = extract('taiwan')
    outer = set()
    for relation in osmium.FileProcessor(str(pbf), osmium.osm.RELATION):
        if relation.id == RELATION:
            outer = {m.ref for m in relation.members if m.type == 'w' and m.role == 'outer'}
    if not outer:
        raise ValueError(f'Relation {RELATION} is not in {pbf.name}')
    lines = [LineString([(n.lon, n.lat) for n in way.nodes])
             for way in osmium.FileProcessor(str(pbf), osmium.osm.NODE | osmium.osm.WAY).with_locations()
             if way.is_way() and way.id in outer]
    merged = unary_union(lines)
    open_chains = [c for c in shapely.get_parts(shapely.line_merge(merged)) if not c.is_ring]
    if open_chains:
        raise ValueError(f'{len(open_chains)} boundary chains do not close; the extract cuts through the theater')
    territory = unary_union(list(polygonize(merged))).simplify(TOLERANCE)
    polygons = mapping(territory)['coordinates']
    if territory.geom_type == 'Polygon':
        polygons = [polygons]
    receipt = pbf_receipt(pbf, 'taiwan')
    receipt['scope'] = f'Outer ways of OSM relation {RELATION} (Taiwan national boundary)'
    OUT.write_text(json.dumps({
        'attribution': '© OpenStreetMap contributors', 'license': 'ODbL-1.0',
        'source': receipt, 'relation': RELATION, 'missingOuterWays': len(outer) - len(lines),
        'toleranceDegrees': TOLERANCE,
        # [polygon][ring][point] = [longitude, latitude]; the first ring is the outline.
        'polygons': [[[[round(x, 4), round(y, 4)] for x, y in ring] for ring in polygon] for polygon in polygons],
    }, separators=(',', ':')) + '\n')
    print(f'{len(polygons)} polygons, {shapely.get_num_coordinates(territory)} points, '
          f'{len(outer) - len(lines)} outer ways outside the extract -> {OUT.relative_to(ROOT)}')


if __name__ == '__main__':
    main()
