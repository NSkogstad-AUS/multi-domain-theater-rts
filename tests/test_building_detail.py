"""Offline supplement provenance, duplicate handling and mesh integrity."""
import gzip
import hashlib
import json
from pathlib import Path
import struct
import unittest

import numpy as np
import shapely
from tools.import_building_detail import ExistingBuildings, geometry_source, roof_triangles


PACK = Path(__file__).resolve().parents[1] / 'content/terrains/taiwan-strait'


class BuildingDetailTests(unittest.TestCase):
    def test_geometry_source_uses_footprint_provenance_instead_of_height_provenance(self):
        source = geometry_source([{'property': '/height', 'dataset': 'height source'},
                                  {'property': '', 'dataset': 'footprint source'}])
        self.assertEqual(source['dataset'], 'footprint source')

    def test_roof_index_excludes_vertical_walls_and_keeps_scene_coordinates(self):
        positions = np.array([[0, 10, 0], [10, 10, 0], [0, 10, -10], [0, 0, 0]], dtype='<f4')
        indices = np.array([0, 1, 2, 0, 3, 1], dtype='<u4')
        raw = struct.pack('<7I', 0x31534d54, 4, 6, 1, 0, 6, 0) + positions.tobytes() + indices.tobytes()
        roofs = roof_triangles(raw, {'scale': 1, 'origin': [100, 200]})
        self.assertEqual(len(roofs), 1)
        self.assertEqual(roofs[0].area, 50)
        self.assertEqual(roofs[0].bounds, (100, 200, 110, 210))

    def test_overlaps_exclude_duplicates_while_preserving_adjacent_buildings(self):
        existing = ExistingBuildings.__new__(ExistingBuildings)
        tree = shapely.STRtree([shapely.box(0, 0, 10, 10)])
        existing.tree = lambda x, y: tree
        polygons = np.array([shapely.box(0, 0, 10, 10), shapely.box(10, 0, 20, 10),
                             shapely.box(9.5, 0, 19.5, 10), shapely.box(7, 0, 17, 10)])
        self.assertEqual(existing.overlaps(polygons, 0, 0).tolist(), [True, False, False, True])

    def test_shipped_coverage_is_fresh_sourced_and_all_meshes_are_valid(self):
        folder = PACK / 'buildings'
        manifest = json.loads((folder / 'manifest.json').read_text())
        source = json.loads((folder / 'sources.json').read_text())
        osm = json.loads((PACK / 'structures/manifest.json').read_text())
        roads = json.loads((PACK / 'roads.json').read_text())
        self.assertEqual(manifest['osmStructureRevision'], osm['revision'])
        self.assertEqual(source['osmStructureRevision'], osm['revision'])
        self.assertEqual(roads['sourceRevision'], osm['revision'], 'buildings must not stale the roads')
        self.assertEqual(manifest['release'], source['release'])
        self.assertEqual(manifest['license'], 'ODbL-1.0')
        self.assertIn('doi:10.5281/zenodo.8174931', source['sourceDatasets'])
        self.assertEqual(sum(t['counts']['building'] for t in manifest['tiles']), 1476863)
        self.assertGreater(source['statistics']['osmOverlapExcluded'], 0)
        for entry in manifest['tiles']:
            with self.subTest(tile=entry['id']):
                raw = gzip.decompress((folder / entry['file']).read_bytes())
                self.assertEqual(hashlib.sha256(raw).hexdigest(), entry['sha256'])
                self.assertEqual(len(raw), entry['bytes'])
                magic, vertices, indices, groups = struct.unpack_from('<4I', raw)
                self.assertEqual(magic, 0x32534d54)
                self.assertEqual(groups, 1)
                self.assertEqual(struct.unpack_from('<3I', raw, 16), (0, indices, 0))
                self.assertEqual(entry['scale'], .5)
                offset = (28 + vertices * 6 + 3) & ~3
                self.assertEqual(offset + indices * 4, len(raw))
                encoded = np.frombuffer(raw, dtype='<u4', count=indices, offset=offset)
                delta = (encoded >> 1).astype(np.int64) ^ -(encoded & 1).astype(np.int64)
                decoded = np.cumsum(delta)
                self.assertGreaterEqual(decoded.min(), 0)
                self.assertLess(decoded.max(), vertices)
                self.assertLess(entry['bytes'], 64_000_000)


if __name__ == '__main__':
    unittest.main()
