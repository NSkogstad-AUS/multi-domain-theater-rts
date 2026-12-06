"""Rust migration checks against the C++ reference and real native gateway."""
import asyncio
import copy
import json
import math
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import test_theater as shared

ROOT = shared.ROOT
RUST = ROOT / 'target/release/theater-core'
SERVER = ROOT / 'target/release/theater-server'
CPP = ROOT / 'build/theater_sim'


def run(binary, config, commands, steps):
    payload = '\n'.join(json.dumps(c) for c in [config, *commands]) + '\n'
    result = subprocess.run([str(binary), '--steps', str(steps)], input=payload,
                            capture_output=True, text=True, check=True)
    return [json.loads(line) for line in result.stdout.splitlines()]


class RustParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = shared.Catalog()

    def compare(self, a, b, path='world'):
        if isinstance(a, dict):
            self.assertEqual(a.keys(), b.keys(), path)
            for key in a:
                if key != 'sensor_time':
                    self.compare(a[key], b[key], f'{path}.{key}')
        elif isinstance(a, list):
            self.assertEqual(len(a), len(b), path)
            for i, (x, y) in enumerate(zip(a, b)):
                self.compare(x, y, f'{path}[{i}]')
        elif isinstance(a, (float, int)) and not isinstance(a, bool):
            self.assertTrue(math.isclose(a, b, abs_tol=1e-7, rel_tol=1e-10), f'{path}: {a} != {b}')
        else:
            self.assertEqual(a, b, path)

    def test_world_matches_cpp_across_scenarios_rates_and_resets(self):
        for scenario in self.catalog.scenarios.values():
            for commands, steps in [([], 10), ([{'action': 'step'}], 6),
                                    ([{'action': 'rate', 'value': 16}, {'action': 'play'}], 1000),
                                    ([{'action': 'step'}, {'action': 'reset'}], 10)]:
                with self.subTest(scenario=scenario['id'], commands=commands):
                    config = self.catalog.configuration(scenario)
                    self.compare(run(CPP, config, commands, steps), run(RUST, config, commands, steps))

    def test_commands_match_cpp(self):
        config = self.catalog.configuration(self.catalog.scenarios['northern-passage'])
        asset = {'id': 'ADDED', 'name': 'Added aircraft', 'type': 'recon-uav',
                 'position': [0, -7000, 1500], 'route': []}
        commands = [{'action': 'spawn', 'asset': asset},
                    {'action': 'route', 'id': 'ADDED', 'points': [[1000, -7000, 1600]]},
                    {'action': 'hold', 'id': 'ADDED'}, {'action': 'resume', 'id': 'ADDED'},
                    {'action': 'speed', 'id': 'ADDED', 'value': 20}, {'action': 'step'}]
        self.compare(run(CPP, config, commands, 6), run(RUST, config, commands, 6))

    def test_invalid_core_options_fail_with_usage_exit(self):
        for arguments in [['--steps', '-1'], ['--steps', '4junk'], ['--unknown']]:
            self.assertEqual(subprocess.run([str(RUST), *arguments], capture_output=True).returncode, 2)

    def test_core_rejects_invalid_edits_without_mutation_and_keeps_running(self):
        config = self.catalog.configuration(self.catalog.scenarios['northern-passage'])
        asset = next(a for a in config['scenario']['assets'] if a['type'] == 'recon-uav')
        invalid = [
            {'action': 'speed', 'id': asset['id'], 'value': -1},
            {'action': 'speed', 'id': asset['id'], 'value': 1e8},
            {'action': 'route', 'id': asset['id'], 'points': [[1e8, 0, 1500]]},
            {'action': 'spawn', 'asset': {**asset, 'id': 'BAD', 'team': 'unknown'}},
            {'action': 'spawn', 'asset': {**asset, 'id': 'BAD', 'position': [1e8, 0, 1500]}},
        ]
        for command in invalid:
            for following in ([], [{'action': 'step'}]):
                with self.subTest(command=command, following=following):
                    frames = run(RUST, config, [command, *following], 1)
                    self.assertEqual(frames[0]['type'], 'error')
                    self.assertEqual(len(frames), 2)
                    self.compare(run(RUST, config, following, 1)[0], frames[1])


class RustGatewayTests(unittest.IsolatedAsyncioTestCase):
    # Reuse connection helpers without rerunning the inherited test cases.
    asyncSetUp = shared.TheaterIntegrationTests.asyncSetUp
    asyncTearDown = shared.TheaterIntegrationTests.asyncTearDown
    start = shared.TheaterIntegrationTests.start
    stop = shared.TheaterIntegrationTests.stop
    send = shared.TheaterIntegrationTests.send
    receive = shared.TheaterIntegrationTests.receive

    async def test_harbour_orders_pause_step_reset_and_invalid_import_are_atomic(self):
        await self.send('load_scenario', id='kaohsiung-harbour')
        first = await self.receive(lambda p: p.get('harbour', {}).get('stage') == 'ready')
        self.assertFalse(first['running'])
        await self.send('harbour_depart')
        await self.receive(lambda p: p.get('type') == 'error')
        current = await self.receive()
        self.assertEqual(current['run_id'],first['run_id'])
        self.assertEqual(current['harbour']['stage'],'ready')
        await self.send('harbour_arrive')
        await self.send('play')
        await self.receive(lambda p: p.get('harbour', {}).get('stage') == 'arriving' and p.get('time',0) > .1)
        await self.send('pause')
        paused = await self.receive(lambda p: p.get('harbour', {}).get('stage') == 'arriving' and not p.get('running',True))
        later = await self.receive(lambda p: p.get('seq',0) > paused['seq'])
        self.assertEqual(paused['assets'],later['assets'])
        self.assertEqual(paused['harbour'],later['harbour'])
        await self.send('step')
        stepped = await self.receive(lambda p: p.get('time',0) >= paused['time']+1-.001)
        self.assertNotEqual(stepped['assets'][0]['position'],paused['assets'][0]['position'])
        invalid = copy.deepcopy(stepped['scenario']);invalid['harbour']['structures']=None
        await self.send('import_scenario',scenario=invalid)
        await self.receive(lambda p: p.get('type') == 'error')
        retained = await self.receive()
        self.assertEqual(retained['run_id'],first['run_id'])
        await self.send('reset')
        reset = await self.receive(lambda p: p.get('harbour', {}).get('stage') == 'ready' and p.get('tick') == 0)
        self.assertEqual(reset['assets'][0]['position'],first['assets'][0]['position'])
        self.assertFalse(reset['harbour']['berthReserved'])

    async def test_taiwan_load_retains_regional_camera_and_sourced_references(self):
        await self.send('load_scenario', id='taiwan-strait')
        frame = await self.receive(lambda p: p.get('scenario', {}).get('id') == 'taiwan-strait')
        self.assertFalse(frame['running'])
        self.assertEqual(frame['time'], 0)
        self.assertEqual(frame['terrain']['widthMeters'], 1_000_000)
        self.assertGreater(frame['scenario']['camera']['position'][1], 200_000)
        self.assertEqual(len(frame['scenario']['labels']), 42)
        self.assertEqual(len(frame['assets']), 8)
        self.assertIn(-4000, frame['terrain']['contourLevels'])
        for modify in [
            lambda s: s['labels'][0]['position'].__setitem__(0, 0),
            lambda s: s['labels'][0].__setitem__('sourceUrl', 'javascript:alert(1)'),
            lambda s: s['view'].__setitem__('domains', None),
        ]:
            scenario = copy.deepcopy(frame['scenario']); modify(scenario)
            await self.send('import_scenario', scenario=scenario)
            await self.receive(lambda p: p.get('type') == 'error')
            current = await self.receive()
            self.assertEqual(current['run_id'], frame['run_id'])
        await self.send('step')
        stepped = await self.receive(lambda p: p.get('time') == 1)
        self.assertEqual(stepped['scenario']['labels'], frame['scenario']['labels'])
        self.assertNotEqual(stepped['assets'][0]['position'], frame['assets'][0]['position'])

    async def test_compact_browser_stream_sends_full_edits_and_small_paused_heartbeats(self):
        from websockets.asyncio.client import connect
        async with connect(f'ws://127.0.0.1:{self.port}/?compact=1', proxy=None) as compact:
            first = json.loads(await asyncio.wait_for(compact.recv(), 2))
            self.assertEqual(first['type'], 'world')
            while True:
                raw = await asyncio.wait_for(compact.recv(), 2)
                packet = json.loads(raw)
                if packet['type'] == 'heartbeat':
                    self.assertLess(len(raw), len(json.dumps(first)) * .02)
                    self.assertEqual(packet['state_id'], first['state_id'])
                    break
            unit = first['assets'][0]
            await compact.send(json.dumps({'action': 'speed', 'id': unit['id'], 'value': unit['cruiseSpeed'] + .2}))
            while True:
                packet = json.loads(await asyncio.wait_for(compact.recv(), 2))
                if packet['type'] == 'world' and packet['state_id'] != first['state_id']:
                    self.assertAlmostEqual(packet['assets'][0]['cruiseSpeed'], unit['cruiseSpeed'] + .2)
                    break
            # Existing/reference clients retain the complete world-frame protocol.
            normal = await self.receive(lambda p: p.get('type') == 'world' and p['state_id'] == packet['state_id'])
            self.assertEqual(normal['assets'], packet['assets'])

    async def test_running_compact_stream_sends_motion_that_merges_into_full_frames(self):
        from websockets.asyncio.client import connect
        async with connect(f'ws://127.0.0.1:{self.port}/?compact=1', proxy=None) as compact:
            full = json.loads(await asyncio.wait_for(compact.recv(), 2))
            await self.send('play')
            sizes, motion = [], None
            while len(sizes) < 5:
                raw = await asyncio.wait_for(compact.recv(), 2)
                packet = json.loads(raw)
                if packet['type'] == 'world':
                    full = packet
                elif packet['type'] == 'motion':
                    self.assertEqual(packet['static_id'], full['static_id'])
                    self.assertNotIn('route', packet['fields'])
                    sizes.append(len(raw)); motion = packet
            self.assertLess(max(sizes), len(json.dumps(full)) * .5)
            normal = await self.receive(lambda p: p.get('state_id') == motion['state_id'])
            merged = {**full, **{k: v for k, v in motion.items() if k not in ('type', 'fields', 'assets')}}
            merged['assets'] = [{**a, **dict(zip(motion['fields'], row))} for a, row in zip(full['assets'], motion['assets'])]
            self.assertEqual(merged['assets'], normal['assets'])
            self.assertEqual(merged['time'], normal['time'])
        await self.send('pause')
        paused = await self.receive(lambda p: p.get('type') == 'world' and not p['running'])
        await self.stop()
        records = [json.loads(line) for line in self.log.read_text().splitlines()]
        self.assertIn('motion', {row['kind'] for row in records})
        await self.start('--replay', str(self.log))
        replayed = await self.receive(lambda p: p.get('state_id') == paused['state_id'])
        self.assertEqual(replayed['assets'], paused['assets'])

    async def test_paused_heartbeats_keep_live_edits_and_replay_without_repeated_world_data(self):
        first = self.initial
        next_frame = await self.receive(lambda p: p.get('seq', 0) > first['seq'])
        self.assertEqual(first['state_id'], next_frame['state_id'])
        unit = first['assets'][0]
        await self.send('speed', id=unit['id'], value=unit['cruiseSpeed'] + .1)
        changed = await self.receive(lambda p: p.get('type') == 'world' and p['state_id'] != first['state_id'])
        self.assertEqual(changed['tick'], first['tick'])
        self.assertNotEqual(changed['assets'][0]['cruiseSpeed'], first['assets'][0]['cruiseSpeed'])
        target = await self.receive(lambda p: p.get('seq', 0) > changed['seq'])
        await self.stop()
        records = [json.loads(line) for line in self.log.read_text().splitlines()]
        heartbeats = [row for row in records if row['kind'] == 'heartbeat']
        self.assertTrue(any(row['data']['seq'] == target['seq'] for row in heartbeats))
        self.assertTrue(all(len(json.dumps(row)) < len(json.dumps(first)) * .02 for row in heartbeats))
        await self.start('--replay', str(self.log))
        frame = await self.receive(lambda p: p.get('seq') == target['seq'])
        self.assertTrue(frame['replay'])
        for key in ['assets', 'definitions', 'scenario', 'terrain', 'state_id', 'time', 'tick']:
            self.assertEqual(frame[key], target[key], key)
        self.assertTrue(frame['run_id'].endswith(target['run_id']))

    async def test_native_validation_rejects_malformed_imports_atomically(self):
        invalid = [('camera', {'position': None, 'target': None}), ('labels', {}),
                   ('features', [{'name': 'Bad', 'points': [None]}]),
                   ('startTimeUTC', 'garbage')]
        for field, value in invalid:
            scenario = copy.deepcopy(self.initial['scenario'])
            scenario[field] = value
            await self.send('import_scenario', scenario=scenario)
            await self.receive(lambda p: p.get('type') == 'error')
            frame = await self.receive()
            self.assertEqual(frame['run_id'], self.initial['run_id'])

    async def test_native_asset_and_waypoint_budgets(self):
        scenario = copy.deepcopy(self.initial['scenario'])
        template = next(a for a in scenario['assets'] if a['type'] == 'recon-uav')
        scenario['assets'] = [{**template, 'id': f'LIMIT-{i}', 'route': []} for i in range(250)]
        await self.send('import_scenario', scenario=scenario)
        frame = await self.receive(lambda p: len(p.get('assets', [])) == 250)
        await self.send('spawn', asset={**template, 'id': 'OVER-LIMIT'})
        error = await self.receive(lambda p: p.get('type') == 'error')
        self.assertIn('250', error['message'])
        for asset in scenario['assets']:
            asset['route'] = [template['position']] * 17
        await self.send('import_scenario', scenario=scenario)
        error = await self.receive(lambda p: p.get('type') == 'error')
        self.assertIn('4000', error['message'])
        self.assertEqual((await self.receive())['run_id'], frame['run_id'])

    async def test_invalid_commands_leave_world_and_connection_usable(self):
        cases = [(['play'], 'object'), ({'action': 'rate', 'value': True}, 'Rate'),
                 ({'action': 'speed', 'id': self.initial['assets'][0]['id'], 'value': -1}, 'speed'),
                 ({'action': 'remove', 'id': 'missing'}, 'Unknown asset'),
                 ({'action': 'spawn', 'asset': self.initial['scenario']['assets'][0]}, 'Duplicate')]
        for command, message in cases:
            await self.ws.send(json.dumps(command))
            error = await self.receive(lambda p: p.get('type') == 'error')
            self.assertIn(message, error['message'])
        await self.send('step')
        frame = await self.receive(lambda p: p.get('time') == 1)
        self.assertEqual(frame['run_id'], self.initial['run_id'])

    async def test_step_while_running_is_rejected(self):
        await self.send('play')
        await self.receive(lambda p: p.get('running') is True)
        await self.send('step')
        error = await self.receive(lambda p: p.get('type') == 'error')
        self.assertIn('Pause', error['message'])

    async def test_failed_reload_is_atomic_and_terrain_revision_changes(self):
        await self.stop()
        with tempfile.TemporaryDirectory() as folder:
            content = Path(folder)
            shutil.copytree(ROOT / 'content/assets', content / 'assets')
            shutil.copytree(ROOT / 'content/scenarios', content / 'scenarios')
            terrain = content / 'terrains/lofoten'
            terrain.mkdir(parents=True)
            for pack in (ROOT / 'content/terrains').iterdir():
                if pack.is_dir() and pack.name != 'lofoten':
                    (content / 'terrains' / pack.name).symlink_to(pack, target_is_directory=True)
            for name in ['metadata.json', 'elevation.f32']:
                shutil.copyfile(ROOT / 'content/terrains/lofoten' / name, terrain / name)
            (terrain / 'detail').symlink_to(ROOT / 'content/terrains/lofoten/detail', target_is_directory=True)
            await self.start('--content', str(content))
            initial = self.initial
            platform = content / 'assets/recon-uav.json'
            original = platform.read_text()
            for malformed in ['{"id":"broken"}', '[]']:
                platform.write_text(malformed)
                await self.send('reload_content')
                await self.receive(lambda p: p.get('type') == 'error')
                frame = await self.receive()
                self.assertEqual(frame['run_id'], initial['run_id'])
                self.assertEqual(frame['definitions'], initial['definitions'])
            platform.write_text(original)
            import struct
            with (terrain / 'elevation.f32').open('r+b') as file:
                file.write(struct.pack('<f', -350))
            await self.send('reload_content')
            frame = await self.receive(lambda p: p.get('type') == 'world' and p['run_id'] != initial['run_id'])
            self.assertNotEqual(frame['terrain']['revision'], initial['terrain']['revision'])
            self.assertEqual(frame['terrain']['heightfield'], initial['terrain']['heightfield'])
            self.assertFalse(frame['running'])
            await self.stop()

    async def test_replay_preserves_generation_boundaries_and_final_frame(self):
        await self.stop()
        frames = [{**self.initial, 'run_id': run_id, 'time': 0} for run_id in ['first', 'second']]
        self.log.write_text('\n'.join(json.dumps({'recorded_at': 100 + i * .3, 'kind': 'world', 'data': frame})
                                     for i, frame in enumerate(frames)) + '\n')
        await self.start('--replay', str(self.log))
        first = self.initial
        last = await self.receive(lambda p: p.get('type') == 'world' and p['run_id'] != first['run_id'])
        self.assertTrue(last['replay'])
        from websockets.asyncio.client import connect
        async with connect(f'ws://127.0.0.1:{self.port}', proxy=None) as other:
            self.assertEqual(json.loads(await asyncio.wait_for(other.recv(), 2))['run_id'], last['run_id'])


if __name__ == '__main__':
    unittest.main()
