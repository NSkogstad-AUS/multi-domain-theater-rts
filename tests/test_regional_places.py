"""Regional catalogue/source scope and published mesh integrity."""
import gzip
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]
PACK=ROOT/'content/terrains/taiwan-strait'

class RegionalPlaceTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec('shapely'),'Terrain authoring extra required')
    def test_taiwan_radar_points_are_inside_their_mapped_facility_footprints(self):
        from shapely.geometry import Point, Polygon
        stations=json.loads((PACK/'radar-sites.json').read_text())['sites']
        points={r[0]:r for r in json.loads((PACK/'places.json').read_text())['records']}
        footprints={s.get('id'):s for s in json.loads((PACK/'structures/sites.json').read_text())['sites']}
        self.assertEqual(len(stations),14)
        for station in stations:
            row=points[station['id']]
            east=(row[4]-120.35)*111320*math.cos(math.radians(23.8))
            north=(row[3]-23.8)*111320
            point=Point(east,north)
            self.assertTrue(any(Polygon(p[0],p[1:]).buffer(2).covers(point)
                                for p in footprints[station['id']]['polygons']),station['name'])
            self.assertEqual(row[1],'military-site')
            self.assertTrue(station['placementNote'].startswith('Mapped facility reference point'))

    def test_catalogue_has_complete_regional_source_receipts_and_preserves_scenario_scope(self):
        data=json.loads((PACK/'places.json').read_text());records=data['records']
        self.assertGreater(len(records),35000)
        self.assertEqual(len(records),len({r[0] for r in records}))
        sources=json.loads((PACK/'places-sources.json').read_text())
        for region in ('Taiwan','Fujian','Zhejiang','Guangdong','Jiangxi'):
            self.assertTrue(any(s['name'].startswith(region) and len(s['sha256'])==64 for s in sources['sources']))
        self.assertTrue(any(s['name'].startswith('OurAirports') and s['license']=='Public domain' for s in sources['sources']))
        scenario=json.loads((ROOT/'content/scenarios/taiwan-strait.json').read_text())
        self.assertEqual(len(scenario['labels']),42);self.assertEqual(len(scenario['assets']),0)

    @unittest.skipUnless(importlib.util.find_spec('shapely'),'Terrain authoring extra required')
    def test_named_mapped_facility_footprints_have_valid_topology_and_exact_source_ids(self):
        from shapely.geometry import Polygon
        data=json.loads((PACK/'structures/sites.json').read_text())
        ids={r[0] for r in json.loads((PACK/'places.json').read_text())['records']}
        added=[s for s in data['sites'] if s.get('id','').startswith('osm:')]
        self.assertGreater(len(added),900)
        for site in added:
            self.assertIn(site['id'],ids)
            self.assertEqual(site['id'],'osm:'+site['osm'])
            for polygon in site['polygons']:
                self.assertTrue(Polygon(polygon[0],polygon[1:]).is_valid,site['id'])

    def test_scenery_manifest_contains_jianxi_and_every_referenced_file_is_published(self):
        manifest=json.loads((PACK/'structures/manifest.json').read_text())
        area=next(a for a in manifest['areas'] if a['name'].startswith('Jiangxi'))
        self.assertGreater(area['features'],3000)
        self.assertLessEqual(len(manifest['tiles']),4096)
        entries=manifest['tiles']+manifest['overviews']
        for entry in entries:
            p=PACK/'structures'/entry['file']
            self.assertTrue(p.is_file(),entry['file']);self.assertEqual(p.stat().st_size,entry['compressedBytes'])
        western=[t for t in manifest['tiles'] if t['bounds'][0]<-400000]
        self.assertTrue(western)
        for entry in western[::max(1,len(western)//4)]:
            raw=gzip.decompress((PACK/'structures'/entry['file']).read_bytes())
            self.assertEqual(hashlib.sha256(raw).hexdigest(),entry['sha256'])

if __name__=='__main__':unittest.main()
