"""Footprint conversion preserves mapped geometry and distinguishes estimates."""
import importlib.util
import math
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))

@unittest.skipUnless(importlib.util.find_spec('numpy'),'Terrain authoring extra required')
class MapConversionTests(unittest.TestCase):
    def setUp(self):
        import import_map_structures as importer
        self.m=importer

    def test_heights_use_tagged_values_and_mark_inferred_massings(self):
        self.assertEqual(self.m.height({'height':'508','building:levels':'101'}),(508,'tagged'))
        self.assertEqual(self.m.height({'building:levels':'8'}),(24,'levels-estimate'))
        self.assertEqual(self.m.height({'building':'warehouse'}),(6,'default-estimate'))
        self.assertEqual(self.m.height({'height':'unknown'}),(12,'default-estimate'))
        self.assertAlmostEqual(self.m.measure('100 ft'),30.48)
        self.assertIsNone(self.m.measure('999999'))

    def test_multipolygon_holes_join_reversed_segments_without_filling_courtyards(self):
        def way(ref,role,points):return {'type':'way','ref':ref,'role':role,'geometry':[{'lon':x,'lat':y} for x,y in points]}
        members=[way(1,'outer',[(0,0),(3,0),(3,3)]),way(2,'outer',[(0,0),(0,3),(3,3)]),
                 way(3,'inner',[(1,1),(2,1),(2,2),(1,2),(1,1)])]
        outer=self.m.joined_rings(members,'outer');inner=self.m.joined_rings(members,'inner')
        self.assertEqual(len(outer),1);self.assertEqual(len(inner),1)
        self.assertTrue(self.m.contains(outer[0],inner[0][0]))
        self.assertEqual(set(outer[0]),{(0,0),(3,0),(3,3),(0,3)})

    def test_only_closed_mapped_footprints_become_buildings_and_coordinates_roundtrip(self):
        def feature(ident,points):return {'type':'way','id':ident,'tags':{'building':'yes'},'geometry':[{'lon':x,'lat':y} for x,y in points]}
        closed=feature(1,[(121.56,25.03),(121.561,25.03),(121.561,25.031),(121.56,25.031),(121.56,25.03)])
        open_way=feature(2,[(121.56,25.03),(121.561,25.03),(121.561,25.031)])
        seen=set();features,stats=self.m.converted([closed,open_way],seen)
        self.assertEqual(len(features),1);self.assertEqual(stats['default-estimate'],1);self.assertEqual(stats['skipped'],1)
        self.assertEqual(features[0]['id'],'way/1');self.assertEqual(len(features[0]['ring']),4)
        x,y=features[0]['ring'][0];self.assertAlmostEqual(23.8+y/111320,25.03,places=6)
        self.assertEqual(self.m.converted([closed],seen)[0],[])
        self.assertEqual(features[0]['heightSource'],'default-estimate')

    def test_long_lines_split_into_tile_sized_pieces_that_share_endpoints(self):
        ring=[[x*500.0,0.0] for x in range(41)]  # 20 km road
        parts=list(self.m.pieces({'polygon':False,'ring':ring}))
        self.assertGreater(len(parts),5)
        self.assertTrue(all(math.dist(p['ring'][0],p['ring'][-1])<=2000 for p in parts))
        self.assertEqual([q for p in parts for q in p['ring'][:-1]]+[ring[-1]],ring)
        self.assertEqual(len(list(self.m.pieces({'polygon':True,'ring':ring}))),1)

if __name__=='__main__':unittest.main()
