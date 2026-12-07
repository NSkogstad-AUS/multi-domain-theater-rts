"""Mapped harbour geometry and content-boundary regression checks."""
import copy
import json
import math
from pathlib import Path
import unittest

from bridge.content import Catalog
from bridge.harbour import _distance,_inside

ROOT=Path(__file__).resolve().parents[1]
class HarbourContentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog=Catalog();cls.scenario=cls.catalog.scenarios['kaohsiung-harbour'];cls.spec=cls.scenario['harbour']

    def test_mapped_geometry_and_route_retain_reference_scope(self):
        spec=self.spec
        self.assertEqual(spec['navigationMode'],'mapped-water-exercise')
        self.assertEqual(len(spec['structures']),34)
        self.assertTrue(any(s['kind']=='breakwater' for s in spec['structures']))
        self.assertEqual(spec['entrance']['publishedDepthMeters'],12.5)
        self.assertEqual(spec['berth']['publishedDepthMeters'],8.5)
        self.assertIn('unverified',spec['notice'])
        def inside(p):return any(_inside(poly[0],p) and not any(_inside(r,p) for r in poly[1:]) for poly in spec['water'])
        for a,b in zip(spec['inboundRoute'],spec['inboundRoute'][1:]):
            for i in range(21):self.assertTrue(inside([a[0]+(b[0]-a[0])*i/20,a[1]+(b[1]-a[1])*i/20]))
        terrain=self.catalog.terrains[self.scenario['terrain']]
        self.assertGreater(terrain.sample(*spec['berth']['position'][:2]),0,'Regional terrain stays untouched; exercise water is an explicit separate layer')
        self.assertLess(terrain.sample(*spec['inboundRoute'][0][:2]),-3)
        self.assertLess(len(json.dumps(self.scenario).encode()),40000)

    def test_invalid_geometry_references_and_lane_edits_are_rejected(self):
        for modify in [
            lambda s:s['harbour'].__setitem__('structures',None),
            lambda s:s['harbour'].__setitem__('vesselId','missing'),
            lambda s:s['harbour']['entrance'].__setitem__('sourceUrl','javascript:bad'),
            lambda s:s['harbour']['inboundRoute'].__setitem__(1,[0,0,0]),
            lambda s:s['harbour'].__setitem__('speedMetersPerSecond',float('inf')),
            lambda s:s['harbour']['water'][0].__setitem__(0,[]),
        ]:
            scenario=copy.deepcopy(self.scenario);modify(scenario)
            with self.assertRaises(ValueError):self.catalog.validate_scenario(scenario)

    def test_segment_checks_detect_crossings_and_preserve_safe_parallel_separation(self):
        self.assertEqual(_distance([0,0],[10,10],[0,10],[10,0]),0)
        self.assertEqual(_distance([0,0],[10,0],[0,20],[10,20]),400)
        self.assertEqual(_distance([0,0],[10,0],[5,0],[20,0]),0)

if __name__=='__main__':unittest.main()
