"""Reusable recorded WebSocket transport. No world or vehicle behavior lives here."""
import asyncio
import contextlib
import json
from pathlib import Path
import time
import uuid
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed


class RecordedGateway:
    def __init__(self,args):
        self.args=args; self.clients={}; self.latest=None; self.process=None
        self.session=str(uuid.uuid4()); self.log=None; self.lock=asyncio.Lock()

    def record(self,kind,data):
        if self.log:
            self.log.write(json.dumps({'recorded_at':time.time(),'kind':kind,'data':data})+'\n')
            self.log.flush()

    async def publish(self,packet):
        self.latest=packet; self.record('world',packet)
        raw=json.dumps(packet)
        for queue in tuple(self.clients.values()):
            if queue.full(): queue.get_nowait()
            queue.put_nowait(raw)

    async def sender(self,connection,queue):
        try:
            while True: await asyncio.wait_for(connection.send(await queue.get()),.5)
        except TimeoutError:
            await connection.close(code=1013,reason='Slow consumer; reconnect')
        except ConnectionClosed: pass

    async def client(self,connection):
        queue=asyncio.Queue(maxsize=1); self.clients[connection]=queue
        if self.latest: queue.put_nowait(json.dumps(self.latest))
        task=asyncio.create_task(self.sender(connection,queue))
        try:
            async for raw in connection:
                try:
                    command=json.loads(raw)
                    if not isinstance(command,dict): raise ValueError('Command must be a JSON object')
                    if self.args.replay: raise ValueError('Replay is read-only')
                    await self.command(command)
                    self.record('command',command)
                    await connection.send(json.dumps({'type':'ack','action':command['action']}))
                except (ValueError,KeyError,TypeError,OverflowError) as error:
                    await connection.send(json.dumps({'type':'error','message':str(error)}))
        except ConnectionClosed: pass
        finally:
            self.clients.pop(connection,None); task.cancel()
            with contextlib.suppress(asyncio.CancelledError): await task

    async def replay(self):
        previous=None
        with Path(self.args.replay).open() as source:
            for line in source:
                row=json.loads(line)
                if row['kind']!='world': continue
                if previous is not None: await asyncio.sleep(max(0,row['recorded_at']-previous)/self.args.speed)
                previous=row['recorded_at']; packet=row['data']; now=time.time()
                age=packet['sent_at']-packet['sensor_time']
                packet.update(run_id=f'{self.session}:{packet["run_id"]}',replay=True,sent_at=now,sensor_time=now-age)
                await self.publish(packet)
        await asyncio.Future()

    async def run(self):
        if not self.args.replay:
            path=Path(self.args.log);path.parent.mkdir(parents=True,exist_ok=True);self.log=path.open('a')
        try:
            async with serve(self.client,'127.0.0.1',self.args.port,
                origins=['http://localhost:5173','http://127.0.0.1:5173',None],max_size=2_000_000):
                print(f'Theater gateway: ws://127.0.0.1:{self.args.port}',flush=True)
                await (self.replay() if self.args.replay else self.simulator())
        finally:
            if self.process and self.process.returncode is None:
                self.process.terminate();await self.process.wait()
            if self.log: self.log.close()
