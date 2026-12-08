"""Coastline side rule for the display-only lowland mask."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'content/terrains/taiwan-strait'
sys.path.insert(0, str(ROOT / 'tools'))

try:
    import shapely
    from tools.build_lowland_mask import classify
except ImportError:  # terrain group not installed
    shapely = None


class LowlandMaskTest(unittest.TestCase):
    @unittest.skipIf(shapely is None, 'needs: uv run --group terrain')
    def test_land_is_left_of_coastline_and_rivers_stay_water(self):
        # Counter-clockwise island: OSM puts land on the left, i.e. inside.
        ring = [(0, 0), (4000, 0), (4000, 4000), (0, 4000), (0, 0)]
        segments = list(zip(ring, ring[1:]))
        river = shapely.Polygon([(1800, 1800), (2200, 1800), (2200, 2200), (1800, 2200)])
        points = [(500, 2000), (4500, 2000), (2000, 2000), (20000, 20000)]
        self.assertEqual(classify(points, segments, [river]), [True, False, False, None])

    @unittest.skipIf(shapely is None, 'needs: uv run --group terrain')
    def test_corner_ties_use_the_turn_direction(self):
        from tools.build_lowland_mask import land_side
        a, v, b = (0, 0), (1000, 0), (1000, 1000)  # left turn: convex land corner
        self.assertFalse(land_side((1500, -500), [(a, v), (v, b)]))  # sea beyond the corner
        a, v, b = (0, 0), (1000, 0), (1000, -1000)  # right turn: reflex land corner
        self.assertTrue(land_side((1500, 500), [(a, v), (v, b)]))  # land inside the notch

    def test_shipped_mask_matches_the_detail_revision(self):
        mask = json.loads((PACK / 'lowland.json').read_text())
        manifest = json.loads((PACK / 'detail/manifest.json').read_text())
        self.assertEqual(mask['sourceRevision'], manifest['revision'])
        self.assertEqual(mask['columns'], manifest['segments'] * 2 ** manifest['maxLevel'] + 1)
        self.assertEqual(mask['indices'], sorted(set(mask['indices'])))


if __name__ == '__main__':
    unittest.main()
