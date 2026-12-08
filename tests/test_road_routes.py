"""Exercise offline road orders through the real Rust command boundary."""
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

import numpy as np
from tools.build_road_network import road_segments
from tools.simplify_road_network import simplify


ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / 'target/release/theater-core'


class RoadBakeTests(unittest.TestCase):
    def test_source_ribbons_recover_identical_centerlines_in_both_encodings(self):
        vertices = np.array([[0, 2, -1], [0, 2, 1], [10, 2, -1], [10, 2, 1]])
        indices = np.array([0, 1, 2, 1, 3, 2], dtype=np.int64)
        for compressed in (False, True):
            scale = .5 if compressed else 1.
            if compressed:
                coordinates = vertices * 2
                coordinates = np.diff(coordinates, axis=0, prepend=[[0, 0, 0]]).astype('<i2')
                delta = np.diff(indices, prepend=0)
                encoded = ((delta << 1) ^ (delta >> 63)).astype('<u4')
            else:
                coordinates = vertices.astype('<f4')
                encoded = indices.astype('<u4')
            raw = bytearray(struct.pack('<7I', 0x32534d54 if compressed else 0x31534d54,
                                        4, 6, 1, 0, 6, 1))
            raw.extend(coordinates.tobytes())
            raw.extend(bytes((-len(raw)) % 4))
            raw.extend(encoded.tobytes())
            segments = list(road_segments(raw, {'scale': scale, 'origin': [100, 200]}))
            self.assertEqual(segments, [((100., 200., 2.5), (110., 200., 2.5))])

    def test_compaction_preserves_junctions_bends_height_changes_and_closed_loops(self):
        points = np.array([[0, 0, 0], [5, 0, 0], [10, 0, 0], [20, 0, 0],
                           [10, 10, 0], [20, 10, 0]], dtype=np.float32)
        edges = np.array([[0, 1], [1, 2], [2, 3], [2, 4], [3, 5]], dtype=np.uint32)
        compact, links = simplify(points, edges)
        self.assertEqual(len(compact), 5)
        self.assertNotIn([5, 0, 0], compact.tolist())
        junction = compact.tolist().index([10, 0, 0])
        self.assertEqual(np.count_nonzero(links == junction), 3)
        self.assertIn([20, 0, 0], compact.tolist(), 'road bend must remain')
        points[1, 2] = 2
        elevated, _ = simplify(points, edges)
        self.assertIn([5, 0, 2], elevated.tolist(), 'vertical crest must remain')
        ring = np.array([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], dtype=np.float32)
        compact, links = simplify(ring, np.array([[0, 1], [1, 2], [2, 3], [0, 3]], dtype=np.uint32))
        self.assertEqual(len(compact), 4)
        self.assertTrue(np.all(np.bincount(links.ravel()) == 2), 'closed roads must not be cut')


class RoadOrderTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix='theater-road-orders-')
        pack = Path(self.folder.name)
        (pack / 'elevation.f32').write_bytes(struct.pack('<4f', *([10.] * 4)))
        (pack / 'structures').mkdir()
        (pack / 'structures/manifest.json').write_text('{"revision":"fixture"}')
        raw = (struct.pack('<4sII', b'RDN1', 3, 2)
               + struct.pack('<9f', 0, 0, 11.5, 1000, 0, 11.5, 1000, 1000, 11.5)
               + struct.pack('<4I', 0, 1, 1, 2))
        (pack / 'roads-0.bin').write_bytes(raw)
        (pack / 'roads.json').write_text(json.dumps({
            'parts': ['roads-0.bin'], 'sourceRevision': 'fixture',
            'sha256': hashlib.sha256(raw).hexdigest(),
        }))
        self.config = {
            'action': 'load',
            'terrain': {'width': 2, 'height': 2, 'widthMeters': 10000.,
                        'heightMeters': 10000., 'file': str(pack / 'elevation.f32')},
            'definitions': {'car': {
                'id': 'car', 'name': 'Car', 'description': 'Road test', 'domain': 'ground',
                'dimensions': [6, 3, 3], 'sensorRange': 0, 'maxSpeed': 15,
                'cruiseSpeed': 10, 'acceleration': 2, 'turnRate': 30,
                'clearance': 0, 'endurance': 30000,
            }},
            'scenario': {'schemaVersion': 1, 'id': 'road-test', 'name': 'Road test',
                         'description': 'Road test', 'terrain': 'road-test', 'assets': [{
                'id': 'CAR', 'name': 'Car', 'type': 'car', 'position': [0, 0, 0],
                'route': [], 'loop': False,
            }]},
        }
        self.order = {'action': 'route', 'id': 'CAR', 'points': [[1000, 1000, 0]], 'loop': False}

    def tearDown(self):
        self.folder.cleanup()

    def run_core(self, commands, steps=1):
        result = subprocess.run([str(ENGINE), '--steps', str(steps)],
                                input='\n'.join(map(json.dumps, [self.config, *commands])) + '\n',
                                text=True, capture_output=True, check=True)
        return [json.loads(line) for line in result.stdout.splitlines()]

    def test_lazy_order_plans_bends_preserves_editable_destinations_and_completes(self):
        frames = self.run_core([self.order, {'action': 'rate', 'value': 16}, {'action': 'play'}], 1800)
        self.assertTrue(all(f.get('type') != 'error' for f in frames), frames[:1])
        for frame in frames:
            car = frame['assets'][0]
            east, north, _ = car['position']
            self.assertTrue(abs(north) < .001 or abs(east - 1000) < .001, car['position'])
            self.assertEqual(car['route'], self.order['points'])
            self.assertIn([1000., 0., 11.5], car['roadPath'])
        car = frames[-1]['assets'][0]
        self.assertTrue(car['holding'])
        self.assertEqual(car['position'], [1000, 1000, 11.5])
        self.assertEqual(car['speed'], 0)

    def test_invalid_order_is_atomic_and_clear_removes_the_plan(self):
        baseline = self.run_core([self.order])[-1]['assets']
        frames = self.run_core([self.order, {**self.order, 'points': [[0, 2000, 0]]}])
        self.assertEqual(frames[0]['type'], 'error')
        self.assertIn('mapped road', frames[0]['message'])
        self.assertEqual(frames[-1]['assets'], baseline)
        cleared = self.run_core([self.order, {**self.order, 'points': []}])[-1]['assets'][0]
        self.assertNotIn('roadPath', cleared)
        self.assertTrue(cleared['holding'])
        reset = self.run_core([self.order, {'action': 'reset'}])[-1]['assets'][0]
        self.assertNotIn('roadPath', reset)
        self.assertEqual(reset['position'], [0, 0, 11.5])

    def test_hold_resume_and_patrol_keep_the_same_road_guidance(self):
        move = [self.order, *[{'action': 'step'} for _ in range(10)]]
        hold = [{'action': 'hold', 'id': 'CAR'}, *[{'action': 'step'} for _ in range(20)]]
        held = self.run_core([*move, *hold])[-1]['assets'][0]
        self.assertTrue(held['holding'])
        self.assertLess(held['speed'], .001)
        resumed = self.run_core([*move, *hold, {'action': 'resume', 'id': 'CAR'},
                                 *[{'action': 'step'} for _ in range(10)]])[-1]['assets'][0]
        self.assertGreater(resumed['position'][0], held['position'][0] + 10)
        self.assertEqual(resumed['roadPath'], held['roadPath'])
        patrol = {**self.order, 'points': [[800, 0, 0], [1000, 800, 0]], 'loop': True}
        frames = self.run_core([patrol, {'action': 'rate', 'value': 16}, {'action': 'play'}], 2600)
        after_first = [f['assets'][0] for f in frames if f['time'] > 150]
        self.assertTrue(all(not car['holding'] for car in after_first))
        self.assertTrue(all(car['position'][0] >= 799.999 for car in after_first))
        self.assertTrue(any(car['waypoint'] == 0 for car in after_first))
        self.assertTrue(any(car['waypoint'] == 1 for car in after_first))

    def test_unconnected_authored_patrol_blocks_only_its_unit(self):
        self.config['scenario']['assets'][0]['route'] = [[0, 2000, 0]]
        frames = self.run_core([{'action': 'play'}], 100)
        self.assertTrue(all(f.get('type') != 'error' for f in frames))
        car = frames[-1]['assets'][0]
        self.assertEqual(car['status'], 'route blocked')
        self.assertEqual(car['position'], [0, 0, 11.5])
        self.assertEqual(car['speed'], 0)
        self.assertEqual(car['route'], [[0, 2000, 0]])
        replaced = self.run_core([self.order, {'action': 'play'}], 100)[-1]['assets'][0]
        self.assertGreater(replaced['position'][0], 0)
        self.assertEqual(replaced['status'], 'patrolling')


if __name__ == '__main__':
    unittest.main()
