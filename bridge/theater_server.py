"""Scenario-aware gateway for the multi-domain C++ simulation."""
import argparse
import asyncio
import contextlib
import json
from pathlib import Path
import sys
import time

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from bridge.content import Catalog, finite
from bridge.transport import RecordedGateway


class TheaterGateway(RecordedGateway):
    def __init__(self,args):
        super().__init__(args)
        self.catalog=Catalog()
        self.current=self.catalog.scenarios[args.scenario]

    async def write(self,command):
        if not self.process or self.process.returncode is not None: raise ValueError('Simulation engine unavailable; restart the gateway')
        async with self.lock:
            self.process.stdin.write((json.dumps(command,allow_nan=False)+'\n').encode())
            await self.process.stdin.drain()

    async def simulator(self):
        self.process=await asyncio.create_subprocess_exec(str(ROOT/'build/theater_sim'),
            stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,limit=2_000_000)
        await self.write(self.catalog.configuration(self.current))
        while line:=await self.process.stdout.readline():
            packet=json.loads(line)
            if packet.get('type')=='error':
                raw=json.dumps(packet)
                for queue in tuple(self.clients.values()):
                    if queue.full(): queue.get_nowait()
                    queue.put_nowait(raw)
                continue
            if not packet['generation']: continue
            # Definitions and terrain metadata travel with the engine generation.
            # Buffered frames must never be decorated from a newer catalog.
            packet.update(run_id=f'{self.session}:{packet["generation"]}',replay=False,
                          sent_at=time.time(),catalog=self.catalog.summaries())
            await self.publish(packet)
        raise RuntimeError('Simulation engine exited')

    async def command(self,c):
        action=c.get('action')
        if action=='load_scenario':
            scenario=self.catalog.scenarios.get(c.get('id'))
            if scenario is None: raise ValueError('Unknown scenario')
            await self.write(self.catalog.configuration(scenario));self.current=scenario;return
        if action=='import_scenario':
            scenario=self.catalog.validate_scenario(c['scenario'])
            await self.write(self.catalog.configuration(scenario));self.current=scenario;return
        if action=='reload_content':
            catalog=Catalog()
            scenario=catalog.scenarios.get(self.current['id'],self.current)
            config=catalog.configuration(scenario)
            await self.write(config);self.catalog=catalog;self.current=scenario;return
        if action=='spawn':
            terrain=self.catalog.terrains[self.current['terrain']]
            self.catalog.validate_asset(c['asset'],terrain)
            if self.latest and len(self.latest['assets'])>=250: raise ValueError('Maximum 250 assets')
        elif action=='rate':
            if c.get('value') not in [1,4,16]: raise ValueError('Choose 1×, 4× or 16×')
        elif action in {'hold','resume','remove','speed','route'}:
            asset=next((a for a in (self.latest or {}).get('assets',[]) if a['id']==c.get('id')),None)
            if not asset: raise ValueError('Unknown asset')
            if action=='speed': finite(c.get('value'),'speed',0,asset['maxSpeed'])
            if action=='route':
                updated={**asset,'speed':asset['cruiseSpeed'],'route':c['points']}
                self.catalog.validate_asset(updated,self.catalog.terrains[self.current['terrain']])
        elif action not in {'play','pause','reset','step'}: raise ValueError('Unknown command')
        await self.write(c)


def arguments():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--port',type=int,default=8765)
    p.add_argument('--scenario',default='northern-passage')
    p.add_argument('--log',default=str(ROOT/'logs'/f'theater-{time.time_ns()}.jsonl'))
    p.add_argument('--replay')
    p.add_argument('--speed',type=float,default=1)
    args=p.parse_args()
    finite(args.speed,'replay speed',.01,100)
    return args


if __name__=='__main__':
    with contextlib.suppress(KeyboardInterrupt): asyncio.run(TheaterGateway(arguments()).run())
