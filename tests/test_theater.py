"""Regression checks for the generic world and its content / WebSocket boundary."""
import argparse
from array import array
import asyncio
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import shlex
import signal
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
from websockets.asyncio.client import connect

ROOT=Path(__file__).resolve().parents[1]
ENGINE=Path(os.environ.get('THEATER_ENGINE',ROOT/'target/release/theater-core'))
SERVER=shlex.split(os.environ.get('THEATER_SERVER',str(ROOT/'target/release/theater-server')))
sys.path.insert(0,str(ROOT))
from bridge.content import Catalog, TerrainPack
from bridge.theater_server import TheaterGateway


def run_core(catalog,scenario=None,commands=(),steps=6,configuration=None):
    config=configuration or catalog.configuration(scenario or catalog.scenarios['northern-passage'])
    payload='\n'.join(json.dumps(c) for c in [config,*commands])+'\n'
    p=subprocess.run([str(ENGINE),'--steps',str(steps)],
                     input=payload,text=True,capture_output=True,check=True)
    return [json.loads(line) for line in p.stdout.splitlines()]


class CoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.catalog=Catalog()

    def test_pause_freezes_time_positions_and_energy_but_emits_fresh_samples(self):
        frames=run_core(self.catalog,steps=30)
        self.assertEqual(frames[0]['time'],0)
        self.assertEqual(frames[0]['assets'],frames[-1]['assets'])
        self.assertGreater(frames[-1]['seq'],frames[0]['seq'])
        self.assertGreaterEqual(frames[-1]['sensor_time'],frames[0]['sensor_time'])

    def test_step_is_exactly_one_second_and_motion_is_repeatable(self):
        first=run_core(self.catalog,commands=[{'action':'step'}])[-1]
        second=run_core(self.catalog,commands=[{'action':'step'}])[-1]
        self.assertEqual(first['time'],1)
        self.assertFalse(first['running'])
        self.assertEqual(first['assets'],second['assets'])
        self.assertNotEqual(first['assets'][0]['position'],self.catalog.scenarios['northern-passage']['assets'][0]['position'])

    def test_rate_uses_more_fixed_steps(self):
        normal=run_core(self.catalog,commands=[{'action':'play'}],steps=20)[-1]
        fast=run_core(self.catalog,commands=[{'action':'rate','value':16},{'action':'play'}],steps=20)[-1]
        self.assertEqual(fast['tick'],normal['tick']*16)
        self.assertEqual(fast['time'],normal['time']*16)

    def test_aircraft_climbs_in_an_orbit_to_its_final_waypoint(self):
        # A fixed-wing aircraft cannot climb in place: it orbits the point at
        # flying speed until it reaches the waypoint altitude, then holds there.
        scenario=copy.deepcopy(self.catalog.scenarios['coastal-watch'])
        scenario['assets']=[{'id':'VERTICAL','name':'Vertical climb','type':'patrol-aircraft',
            'team':'blue','position':[0,-5000,1000],'route':[[0,-5000,2000]],'loop':False}]
        unit=run_core(self.catalog,scenario,[{'action':'step'}])[-1]['assets'][0]
        self.assertGreater(unit['position'][2],1000)
        self.assertLess(unit['position'][2],1100)
        self.assertFalse(unit['holding'])
        self.assertGreater(unit['speed'],90)
        self.assertNotEqual(unit['position'][:2],[0,-5000])
        complete=run_core(self.catalog,scenario,[{'action':'rate','value':4},{'action':'play'}],steps=3000)[-1]['assets'][0]
        self.assertTrue(complete['holding'])
        self.assertEqual(complete['status'],'orbiting')
        self.assertAlmostEqual(complete['position'][2],2000,delta=5)

    def test_subsurface_altitude_stays_feasible_and_ground_follows_heightfield(self):
        frame=run_core(self.catalog,commands=[{'action':'play'}],steps=500)[-1]
        terrain=self.catalog.terrains['lofoten']
        for asset in frame['assets']:
            floor=terrain.sample(*asset['position'][:2])
            if asset['domain']=='ground': self.assertAlmostEqual(asset['position'][2],floor+1.5,places=3)
            if asset['domain']=='subsurface':
                clearance=self.catalog.definitions[asset['type']]['clearance']
                self.assertGreaterEqual(asset['position'][2]+.001,floor+clearance)
                self.assertLessEqual(asset['position'][2],-5)
            if asset['domain']=='surface': self.assertEqual(asset['position'][2],0)

    def test_reset_restarts_generation_and_resets_every_asset(self):
        initial=run_core(self.catalog)[-1]
        reset=run_core(self.catalog,commands=[{'action':'step'},{'action':'reset'}])[-1]
        self.assertEqual(reset['assets'],initial['assets'])
        self.assertEqual(reset['time'],0)
        self.assertEqual(reset['generation'],2)
        self.assertFalse(reset['running'])

    def test_world_carries_its_own_terrain_and_definition_generation(self):
        frame=run_core(self.catalog)[-1]
        self.assertEqual(frame['terrain']['revision'],self.catalog.terrains['lofoten'].metadata['revision'])
        self.assertNotIn('file',frame['terrain'])
        for asset in frame['assets']: self.assertIn(asset['type'],frame['definitions'])
        self.assertLess(len(json.dumps(frame)),2_000_000)

    def test_finite_run_reads_large_configuration_before_advancing(self):
        config=self.catalog.configuration(self.catalog.scenarios['northern-passage'])
        config['terrain']['provenanceNote']='x'*100000
        frame=run_core(self.catalog,configuration=config,commands=[{'action':'step'}])[-1]
        self.assertEqual(frame['generation'],1)
        self.assertEqual(frame['time'],1)
        self.assertEqual(len(frame['assets']),16)

    def test_water_route_stops_before_unsurveyed_terrain(self):
        scenario=copy.deepcopy(self.catalog.scenarios['coastal-watch'])
        scenario['assets']=[{'id':'GAP','name':'Gap probe','type':'survey-uuv',
            'position':[-.1,0,-40],'heading':90,'speed':2,'route':[[80,0,-40]],'loop':False}]
        config=self.catalog.configuration(self.catalog.scenarios['coastal-watch'])
        config['scenario']=scenario
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'grid.f32'
            path.write_bytes(array('f',[-100,-100,0]*3).tobytes())
            config['terrain']={**config['terrain'],'width':3,'height':3,'widthMeters':200,
                               'heightMeters':200,'file':str(path),'zeroIsNoData':True}
            frame=run_core(self.catalog,commands=[{'action':'play'}],steps=100,configuration=config)[-1]
        asset=frame['assets'][0]
        self.assertEqual(asset['status'],'route blocked')
        self.assertLess(asset['position'][0],0)
        self.assertEqual(asset['position'][2],-40)


class ContentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls): cls.catalog=Catalog()

    def test_invalid_renderer_fields_are_rejected(self):
        invalid=[('startTimeUTC','garbage'),('camera',{'position':None,'target':None}),
                 ('labels',{}),('features',[{'name':'Bad feature','points':[None]}])]
        for key,value in invalid:
            with self.subTest(key=key):
                scenario=copy.deepcopy(self.catalog.scenarios['coastal-watch']);scenario[key]=value
                with self.assertRaises(ValueError): self.catalog.validate_scenario(scenario)

    def test_shallow_submarine_spawn_is_rejected(self):
        terrain=self.catalog.terrains['lofoten'];m=terrain.metadata
        index=next(i for i,h in enumerate(terrain.values) if -22<h<-18)
        x=(index%m['width'])/(m['width']-1)*m['widthMeters']-m['widthMeters']/2
        n=m['heightMeters']/2-(index//m['width'])/(m['height']-1)*m['heightMeters']
        asset={'id':'SHALLOW','name':'Shallow submarine','type':'patrol-submarine','position':[x,n,-10],'route':[]}
        with self.assertRaises(ValueError): self.catalog.validate_asset(asset,terrain)

    def test_aggregate_route_budget(self):
        scenario=copy.deepcopy(self.catalog.scenarios['coastal-watch'])
        template=scenario['assets'][0]
        scenario['assets']=[{**template,'id':f'UNIT-{i}','route':[[0,-5000,1800]]*17} for i in range(250)]
        with self.assertRaises(ValueError): self.catalog.validate_scenario(scenario)

    def test_new_json_platform_and_scenario_are_discovered_without_code_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            shutil.copytree(ROOT/'content',root,dirs_exist_ok=True)
            platform={**self.catalog.definitions['recon-uav'],'id':'custom-observer','name':'Custom observer'}
            (root/'assets/custom-observer.json').write_text(json.dumps(platform))
            scenario=copy.deepcopy(self.catalog.scenarios['coastal-watch']);scenario['id']='custom-exercise'
            scenario['assets']=[{**scenario['assets'][0],'type':'custom-observer','position':[0,-5000,2000]}]
            (root/'scenarios/custom-exercise.json').write_text(json.dumps(scenario))
            updated=Catalog(root)
            self.assertIn('custom-observer',updated.definitions)
            self.assertIn('custom-exercise',updated.scenarios)
            platform['dimensions']=None
            (root/'assets/custom-observer.json').write_text(json.dumps(platform))
            with self.assertRaises(ValueError): Catalog(root)

    def test_changed_heightfield_changes_revision_at_the_same_url(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);shutil.copytree(ROOT/'content',root,dirs_exist_ok=True)
            before=Catalog(root).terrains['lofoten'].metadata
            path=root/'terrains/lofoten/elevation.f32'
            raw=bytearray(path.read_bytes())
            import struct
            struct.pack_into('<f',raw,0,-350)
            path.write_bytes(raw)
            after=Catalog(root).terrains['lofoten'].metadata
            self.assertEqual(before['heightfield'],after['heightfield'])
            self.assertNotEqual(before['revision'],after['revision'])

    def test_seabed_uses_retained_source_values_and_preserves_land(self):
        pack=ROOT/'content/terrains/lofoten'
        raw=(pack/'bathymetry-50m.asc').read_bytes()
        receipt=json.loads((pack/'bathymetry-source.json').read_text())
        self.assertEqual(hashlib.sha256(raw).hexdigest(),receipt['sha256'])
        source_values=set(array('f',(float(v) for line in raw.decode().splitlines()[6:] for v in line.split())))
        land=array('f');land.frombytes((pack/'land.f32').read_bytes())
        actual=self.catalog.terrains['lofoten'].values
        counts={'land':0,'bathymetry':0,'unknown':0}
        for original,height in zip(land,actual):
            if original>0:
                if original!=height: self.fail('Land elevation was modified')
                counts['land']+=1
            elif height==0: counts['unknown']+=1
            else:
                if height not in source_values: self.fail('Seabed contains a value absent from its native source')
                counts['bathymetry']+=1
        self.assertEqual(counts,self.catalog.terrains['lofoten'].metadata['coverageSamples'])
        self.assertGreater(counts['unknown'],0)

    def test_no_data_is_not_interpolated_into_water(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory)/'gap';folder.mkdir()
            metadata={**self.catalog.terrains['lofoten'].metadata,'id':'gap','width':3,'height':3,
                      'widthMeters':200,'heightMeters':200,'heightfield':'/terrains/gap/elevation.f32',
                      'zeroIsNoData':True}
            metadata.pop('detailManifest',None);metadata.pop('detailRevision',None)
            (folder/'metadata.json').write_text(json.dumps(metadata))
            (folder/'elevation.f32').write_bytes(array('f',[-100,-100,0]*3).tobytes())
            terrain=TerrainPack(folder)
            self.assertEqual(terrain.sample(-50,0),-100)
            self.assertEqual(terrain.sample(1,0),0)
            self.assertEqual(terrain.sample(99,0),0)
            with self.assertRaises(ValueError):
                self.catalog.validate_asset({'id':'VOID','name':'Void probe','type':'survey-uuv',
                    'position':[1,0,-40],'route':[]},terrain)

    @unittest.skipUnless(importlib.util.find_spec('numpy'),'Terrain authoring extra required')
    def test_detail_pyramid_shares_tile_edges_and_parent_samples(self):
        sys.path.insert(0,str(ROOT/'tools'));import height_tiles
        pack=ROOT/'content/terrains/lofoten';manifest=json.loads((pack/'detail/manifest.json').read_text())
        n=manifest['segments'];side=n+1;folder=pack/'detail'/manifest['revision']
        def tile(level,x,y):
            return height_tiles.read(folder/str(level)/f'{x}-{y}{height_tiles.SUFFIX}',manifest).ravel()
        for level in [2,4,6]:
            x=y=2**(level-1)
            a=tile(level,x,y);east=tile(level,x+1,y);south=tile(level,x,y+1)
            self.assertEqual(list(a[n::side]),list(east[0::side]))
            self.assertEqual(list(a[n*side:]),list(south[:side]))
            parent=tile(level-1,x//2,y//2)
            for row in range(0,n+1,2):
                for col in range(0,n+1,2):
                    self.assertEqual(a[row*side+col],parent[(row//2)*side+col//2])


class ReloadBoundaryTests(unittest.IsolatedAsyncioTestCase):
    async def test_buffered_old_frame_keeps_original_render_metadata(self):
        args=argparse.Namespace(scenario='northern-passage',replay=None)
        gateway=TheaterGateway(args)
        old=run_core(gateway.catalog)[-1]
        reader=asyncio.StreamReader();reader.feed_data((json.dumps(old)+'\n').encode());reader.feed_eof()

        class Process:
            stdout=reader
            returncode=None

        replacement=copy.copy(gateway.catalog)
        replacement.definitions={};replacement.terrains={}
        async def write(_): gateway.catalog=replacement
        gateway.write=write
        gateway.publish=AsyncMock()
        with patch('asyncio.create_subprocess_exec',AsyncMock(return_value=Process())):
            with self.assertRaises(RuntimeError): await gateway.simulator()
        packet=gateway.publish.call_args.args[0]
        self.assertIn(old['assets'][0]['type'],packet['definitions'])
        self.assertEqual(packet['terrain']['revision'],old['terrain']['revision'])


class TheaterIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp=tempfile.TemporaryDirectory();self.log=Path(self.temp.name)/'session.jsonl'
        with socket.socket() as s:
            s.bind(('127.0.0.1',0));self.port=s.getsockname()[1]
        await self.start()

    async def start(self,*extra):
        self.process=await asyncio.create_subprocess_exec(*SERVER,
            '--port',str(self.port),'--log',str(self.log),'--scenario','northern-passage',*extra,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
        for _ in range(100):
            try:
                self.ws=await connect(f'ws://127.0.0.1:{self.port}',proxy=None,max_size=2_000_000)
                self.initial=await self.receive();return
            except OSError: await asyncio.sleep(.05)
        self.fail('Theater gateway failed to start')

    async def stop(self):
        await self.ws.close();self.process.send_signal(signal.SIGINT);await asyncio.wait_for(self.process.wait(),4)

    async def asyncTearDown(self):
        if self.process.returncode is None: await self.stop()
        self.temp.cleanup()

    async def send(self,action,**fields): await self.ws.send(json.dumps({'action':action,**fields}))

    async def receive(self,predicate=lambda p:p.get('type')=='world'):
        async def read():
            async for raw in self.ws:
                packet=json.loads(raw)
                if predicate(packet): return packet
        return await asyncio.wait_for(read(),4)

    async def test_global_pause_and_scenario_switch(self):
        await self.send('play');await self.receive(lambda p:p.get('running') is True)
        await asyncio.sleep(.25);await self.send('pause')
        paused=await self.receive(lambda p:p.get('type')=='world' and not p['running'])
        another=await self.receive(lambda p:p.get('type')=='world' and p['seq']>paused['seq'])
        self.assertEqual(paused['time'],another['time']);self.assertEqual(paused['assets'],another['assets'])
        await self.send('load_scenario',id='coastal-watch')
        loaded=await self.receive(lambda p:p.get('scenario',{}).get('id')=='coastal-watch')
        self.assertEqual(len(loaded['assets']),5);self.assertFalse(loaded['running']);self.assertEqual(loaded['time'],0)
        self.assertNotEqual(loaded['run_id'],paused['run_id'])

    async def test_spawn_edit_hold_and_remove(self):
        asset={'id':'EXTRA','name':'Extra UAV','type':'recon-uav','team':'blue','position':[0,-7000,1500],'route':[]}
        await self.send('spawn',asset=asset)
        await self.receive(lambda p:any(a['id']=='EXTRA' for a in p.get('assets',[])))
        await self.send('route',id='EXTRA',points=[[1000,-7000,1600],[0,-7000,1500]])
        frame=await self.receive(lambda p:any(a['id']=='EXTRA' and len(a['route'])==2 for a in p.get('assets',[])))
        self.assertEqual(len(frame['assets']),17)
        await self.send('hold',id='EXTRA')
        await self.receive(lambda p:any(a['id']=='EXTRA' and a['holding'] for a in p.get('assets',[])))
        await self.send('remove',id='EXTRA')
        frame=await self.receive(lambda p:p.get('type')=='world' and not any(a['id']=='EXTRA' for a in p['assets']))
        self.assertEqual(len(frame['assets']),16)

    async def test_invalid_import_retains_active_scenario(self):
        scenario=copy.deepcopy(self.initial['scenario']);scenario['startTimeUTC']='garbage'
        await self.send('import_scenario',scenario=scenario)
        error=await self.receive(lambda p:p.get('type')=='error')
        self.assertIn('startTimeUTC',error['message'])
        world=await self.receive();self.assertEqual(world['run_id'],self.initial['run_id'])

    async def test_recorded_replay_contains_render_data_and_is_read_only(self):
        await self.send('step');await self.receive(lambda p:p.get('time',0)>=1)
        await self.stop();await self.start('--replay',str(self.log))
        self.assertTrue(self.initial['replay']);self.assertIn('definitions',self.initial);self.assertIn('revision',self.initial['terrain'])
        await self.send('play');error=await self.receive(lambda p:p.get('type')=='error')
        self.assertIn('read-only',error['message'])


if __name__=='__main__': unittest.main()
