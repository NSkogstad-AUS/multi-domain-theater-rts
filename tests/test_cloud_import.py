"""Scientific field encoding/navigation; run with the cloud import dependencies.

uv run --with h5py --with numpy --with pillow --with pyproj python -m unittest tests.test_cloud_import
"""
import unittest
try:
    import numpy as np
    from tools.import_clouds import encode, sample_indices
except ImportError:
    np = None


@unittest.skipIf(np is None, 'Run with the cloud import dependencies listed above')
class CloudImportTest(unittest.TestCase):
    def test_clear_sky_is_distinct_from_missing_or_failed_retrieval(self):
        mask = np.array([[0, 1, 2, 3, -128, 3, 3, 3]])
        height = np.array([[-999, -999, 1800, 12500, -999, -999, 1000, 1000]])
        depth = np.array([[-999, -999, .5, 20, -999, 3, -999, 3]])
        quality = np.array([[3, 3, 0, 1, -128, 0, 0, 2]])
        result = encode(mask, height, depth, quality)
        self.assertEqual(result[0, :, 3].tolist(), [255, 255, 255, 255, 0, 0, 0, 0])
        self.assertEqual(result[0, :2, :3].tolist(), [[0, 0, 0], [0, 0, 0]])
        decoded = (result[0, 2:4, 1].astype(float) * 256 + result[0, 2:4, 2]) / 65535 * 20000
        np.testing.assert_allclose(decoded, [1800, 12500], atol=.31)
        np.testing.assert_allclose(result[0, 2:4, 0].astype(float) / 255 * 20, [.5, 20], atol=.04)

    def test_geographic_orientation_and_ahi_centre(self):
        metadata = {'widthMeters': 1e6, 'heightMeters': 1e6,
                    'center': {'latitude': 23.8, 'longitude': 120.35}}
        rows, cols, lat, lon = sample_indices(metadata, 512)
        self.assertGreater(lat[0, 0], lat[-1, 0], 'first row is north')
        self.assertLess(lon[0, 0], lon[0, -1], 'first column is west')
        self.assertLess(rows[0, 256], rows[-1, 256], 'AHI rows run southward')
        self.assertLess(cols[256, 0], cols[256, -1], 'AHI columns run eastward')
        metadata['center'] = {'latitude': 0, 'longitude': 140.7}
        _, _, lat, lon = sample_indices(metadata, 512)
        # Projection is also validated against actual Latitude/Longitude arrays
        # on every frame import, not just against assumed projection constants.
        self.assertAlmostEqual(float(lat.mean()), 0)
        self.assertAlmostEqual(float(lon.mean()), 140.7)

    def test_no_silent_substitution_outside_satellite_coverage(self):
        metadata = {'widthMeters': 1e6, 'heightMeters': 1e6,
                    'center': {'latitude': 70, 'longitude': -80}}
        with self.assertRaisesRegex(ValueError, 'outside'):
            sample_indices(metadata, 64)


if __name__ == '__main__':
    unittest.main()
