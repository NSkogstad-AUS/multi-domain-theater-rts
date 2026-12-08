"""Regional geography, provenance and exercise clearance checks."""
import copy
import gzip
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import struct
import sys
import unittest

from bridge.content import Catalog, validate_contours

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))


class TaiwanTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog()
        cls.scenario = cls.catalog.scenarios['taiwan-strait']
        cls.terrain = cls.catalog.terrains['taiwan-strait']

    def test_reference_coordinates_roundtrip_and_cover_both_coasts_and_islands(self):
        labels = self.scenario['labels']
        names = {p['name'] for p in labels}
        self.assertTrue({'Taiwan','Fuzhou','Xiamen','Penghu','Kinmen','Matsu Islands',
                         'Lanyu / Orchid Island','Green Island','Yonaguni','Ishigaki Island',
                         'Batanes','Hsinchu Air Base','Longtian Air Base','Zuoying Naval Base'} <= names)
        self.assertEqual(len(labels), 42)
        for p in labels:
            geo = p['geographic']; x,y,_ = p['position']
            self.assertAlmostEqual(23.8+y/111320, geo['latitude'], places=9)
            self.assertAlmostEqual(120.35+x/(111320*math.cos(math.radians(23.8))), geo['longitude'], places=9)
            self.assertLessEqual(math.hypot(x,y), 500000)
            self.assertTrue(p['sourceUrl'].startswith('https://'))
        airports = {r['ident']: r for r in json.loads((ROOT/'content/references/taiwan-airports.json').read_text())['records']}
        for name, ident in [('Hsinchu Air Base','RCPO'), ('Longtian Air Base','CN-0158')]:
            point = next(p for p in labels if p['name']==name)
            self.assertEqual(point['geographic']['latitude'], float(airports[ident]['latitude_deg']))
            self.assertEqual(point['geographic']['longitude'], float(airports[ident]['longitude_deg']))

    def test_relief_orientation_and_land_and_deep_seabed_contours(self):
        m = self.terrain.metadata
        def sample(lat,lon):
            return self.terrain.sample((lon-120.35)*111320*math.cos(math.radians(23.8)),(lat-23.8)*111320)
        self.assertGreater(sample(23.5,121.), 500)  # Central Taiwan mountains
        self.assertGreater(sample(25.5,117.5), 0)  # Mainland Fujian
        self.assertLess(sample(24.,119.5), -20)  # Taiwan Strait
        self.assertLess(sample(22.5,123.), -3000)  # Philippine Sea
        self.assertFalse(m['zeroIsNoData'])
        self.assertIn(-4000, m['contourLevels'])
        self.assertIn(3500, m['contourLevels'])
        self.assertEqual(self.scenario['view'], {'bathymetry':True, 'contours':True})

    def test_entire_fictional_routes_have_domain_clearance(self):
        # Assets removed for now; checks any that come back.
        for a in self.scenario['assets']:
            definition = self.catalog.definitions[a['type']]
            domain = definition['domain']
            if domain == 'ground':
                self.assertGreater(self.terrain.sample(*a['position'][:2]), 0)
                continue
            route = [a['position'], *a['route']]
            for start, end in zip(route,route[1:]):
                count = max(1,math.ceil(math.dist(start[:2], end[:2])/250))
                for i in range(count+1):
                    p = [x+(y-x)*i/count for x,y in zip(start,end)]
                    floor = self.terrain.sample(*p[:2])
                    clearance = -floor if domain == 'surface' else p[2]-floor
                    self.assertGreaterEqual(clearance, definition['clearance'], a['name'])

    def test_import_rejects_moved_reference_points_and_unsafe_or_invalid_options(self):
        for mutate in [
            lambda s: s['labels'][0]['position'].__setitem__(0, 0),
            lambda s: s['labels'][0].__setitem__('sourceUrl','javascript:alert(1)'),
            lambda s: s['view'].__setitem__('domains', None),
            lambda s: s['view'].__setitem__('bathymetry', 'yes'),
        ]:
            s = copy.deepcopy(self.scenario); mutate(s)
            with self.assertRaises(ValueError): self.catalog.validate_scenario(s)
        for levels in [[0,-100], [0,0], [float('nan')], list(range(33))]:
            with self.assertRaises(ValueError): validate_contours({'contourLevels':levels})

    @unittest.skipUnless(importlib.util.find_spec('numpy'), 'Terrain authoring extra required')
    def test_noaa_receipts_and_runtime_samples_match_retained_source(self):
        import numpy as np
        from tools.import_taiwan import parse_dods
        folder = ROOT/'content/terrains/taiwan-strait'
        receipt = json.loads((folder/'elevation-source.json').read_text())
        all_values = []; all_latitudes = []; longitudes = None
        for export in receipt['exports']:
            raw = gzip.decompress((folder/export['sourceArchive']).read_bytes())
            self.assertEqual(hashlib.sha256(raw).hexdigest(), export['sha256'])
            values, latitudes, longitudes = parse_dods(raw)
            all_values.append(values); all_latitudes.append(latitudes)
        values = np.concatenate(all_values); latitudes = np.concatenate(all_latitudes)
        self.assertEqual(hashlib.sha256(values.astype('<f4').tobytes()).hexdigest(), receipt['sha256'])
        m = self.terrain.metadata
        for row,col in [(0,0),(220,520),(512,512),(750,820),(1024,1024)]:
            lat = 23.8+(0.5-row/1024)*1e6/111320
            lon = 120.35+(col/1024-0.5)*1e6/(111320*math.cos(math.radians(23.8)))
            # Exact half-cell ties can round either way in float arithmetic.
            # Verify the retained value is from an equally nearest source cell.
            ys = np.flatnonzero(abs(latitudes-lat) <= min(abs(latitudes-lat))+1e-10)
            xs = np.flatnonzero(abs(longitudes-lon) <= min(abs(longitudes-lon))+1e-10)
            self.assertIn(self.terrain.values[row*m['width']+col], values[np.ix_(ys,xs)].flatten().tolist())
        detail = json.loads((folder/'detail/manifest.json').read_text())
        import height_tiles
        tile = height_tiles.read(folder/f"detail/{detail['revision']}/0/0-0{height_tiles.SUFFIX}", detail)
        physics = np.array(self.terrain.values).reshape(1025,1025)
        # Display tiles store heights in heightStep units; tiny heights move a full step to keep their sign.
        np.testing.assert_allclose(tile,physics[::8,::8],rtol=0,atol=detail['heightStep']+1e-3)
        np.testing.assert_array_equal(tile<0,physics[::8,::8]<0)

    @unittest.skipUnless(importlib.util.find_spec('numpy'), 'Terrain authoring extra required')
    def test_dap_decoder_rejects_truncated_or_mismatched_arrays(self):
        from tools.import_taiwan import parse_dods
        header = b'Dataset { Grid { ARRAY: Float32 z[latitude = 1][longitude = 2]; } z; } x;\nData:\n'
        raw = header + struct.pack('>II2fII1dII2d',2,2,-100,200,1,1,23.8,2,2,120.,121.)
        values,lat,lon = parse_dods(raw)
        self.assertEqual(values.tolist(),[[-100,200]])
        self.assertEqual(lat.tolist(),[23.8]); self.assertEqual(lon.tolist(),[120.,121.])
        with self.assertRaises((ValueError,struct.error)): parse_dods(raw[:-1])
        with self.assertRaises(ValueError): parse_dods(raw+b'extra')


if __name__ == '__main__': unittest.main()
