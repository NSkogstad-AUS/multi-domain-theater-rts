"""Footprint conversion preserves mapped geometry and distinguishes estimates."""
import importlib.util
import json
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

    @unittest.skipUnless(importlib.util.find_spec('shapely'),'Terrain authoring extra required')
    def test_port_footprint_includes_actual_terminal_land_without_buffering_city(self):
        from shapely.geometry import Point,Polygon
        from shapely.ops import unary_union
        def parcel(ident,tags,x0,y0,x1,y1):
            return {'osm':ident,'tags':tags,'polygons':[[[[x0,y0],[x1,y0],[x1,y1],[x0,y1]]]]}
        basin=parcel('way/1',{'natural':'water','landuse':'harbour'},0,0,100,100)
        terminal=parcel('way/2',{'landuse':'industrial','name:en':'Container Terminal'},110,0,180,90)
        factory=parcel('way/3',{'landuse':'industrial','name':'Unrelated factory'},0,101,90,180)
        distant=parcel('way/4',{'landuse':'industrial','name':'Container depot'},210,0,280,90)
        quay=parcel('way/5',{'man_made':'pier'},80,20,120,30)
        result=self.m.port_footprint(basin,[terminal,factory,distant,quay,terminal])
        area=unary_union([Polygon(p[0],p[1:]) for p in result['polygons']])
        self.assertTrue(area.covers(Point(150,50)))
        self.assertTrue(area.covers(Point(90,25)))
        self.assertFalse(area.covers(Point(105,70)),'Adjacency tolerance must not fill the gap')
        self.assertFalse(area.covers(Point(20,150)),'Named adjacent factory stays excluded')
        self.assertFalse(area.covers(Point(240,50)),'Do not recursively grow through terminal parcels')
        self.assertEqual([s['osm'] for s in result['sources']],['way/1','way/2','way/5'])

    @unittest.skipUnless(importlib.util.find_spec('shapely'),'Terrain authoring extra required')
    def test_port_union_preserves_excluded_island_holes(self):
        basin={'osm':'way/1','tags':{'natural':'water'},'polygons':[[[[0,0],[100,0],[100,100],[0,100]],[[40,40],[40,60],[60,60],[60,40]]]]}
        result=self.m.port_footprint(basin,[])
        self.assertEqual(len(result['polygons'][0]),2)

    @unittest.skipUnless(importlib.util.find_spec('shapely'),'Terrain authoring extra required')
    def test_shipped_port_highlights_have_valid_land_coverage_and_source_receipts(self):
        from shapely.geometry import Polygon,Point
        from shapely.ops import unary_union
        sites=json.loads((ROOT/'content/terrains/taiwan-strait/structures/sites.json').read_text())['sites']
        ports=[s for s in sites if s['kind']=='port' and not s.get('id')]
        self.assertEqual(len(ports),4)
        for site in ports:
            polygons=[Polygon(p[0],p[1:]) for p in site['polygons']]
            self.assertTrue(all(p.is_valid for p in polygons),site['name'])
            self.assertTrue(unary_union(polygons).is_valid,site['name'])
            self.assertIn(site['scope'],('mapped-port-footprint','published-port-land-and-mapped-basin'))
            self.assertGreater(len(site['sources']),1,site['name'])
        kaohsiung=next(s for s in ports if s['name'].startswith('Kaohsiung'))
        area=unary_union([Polygon(p[0],p[1:]) for p in kaohsiung['polygons']])
        for lat,lon in [(22.6082,120.2839),(22.5615,120.310),(22.535,120.317)]:
            self.assertTrue(area.covers(Point(self.m.geographic_position(lat,lon)[:2])))
        self.assertFalse(area.covers(Point(self.m.geographic_position(22.632,120.301)[:2])))

    @unittest.skipUnless(importlib.util.find_spec('shapely') and importlib.util.find_spec('pyproj'),'Terrain authoring extra required')
    def test_taichung_published_estate_matches_coordinate_checkpoints_and_contains_port_land(self):
        from pyproj import Transformer
        from shapely.geometry import Polygon,Point
        from shapely.ops import unary_union
        definition=json.loads((ROOT/'content/references/port-boundaries.json').read_text())['ports'][0]
        convert=Transformer.from_crs(definition['crs'],4326,always_xy=True)
        # Independent WGS84 coordinates printed below the TWD97 table.
        for key,lon,lat in [('A',120+31/60+39.5149/3600,24+18/60+48.6039/3600),
                            ('D',120+28/60+5.5805/3600,24+12/60+45.4794/3600)]:
            actual=convert.transform(*definition['points'][key])
            self.assertAlmostEqual(actual[0],lon,places=5);self.assertAlmostEqual(actual[1],lat,places=5)
        sites=json.loads((ROOT/'content/terrains/taiwan-strait/structures/sites.json').read_text())['sites']
        site=next(s for s in sites if s['name']=='Taichung Port')
        area=unary_union([Polygon(p[0],p[1:]) for p in site['polygons']])
        self.assertEqual(site['scope'],'published-port-land-and-mapped-basin')
        self.assertTrue(area.covers(Point(self.m.geographic_position(24.215,120.482)[:2])))
        self.assertFalse(area.covers(Point(self.m.geographic_position(24.265,120.555)[:2])))
        self.assertFalse(area.covers(Point(self.m.geographic_position(24.29,120.48)[:2])))

if __name__=='__main__':unittest.main()
