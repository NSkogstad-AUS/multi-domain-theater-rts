"""Local WebSocket gateway for the C++ simulator; JSONL recording and replay."""
import argparse
import asyncio
import contextlib
import json
import math
from pathlib import Path
import random
import time
import uuid

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

ROOT = Path(__file__).resolve().parents[1]


class Faults:
    def __init__(self, seed=42):
        self.rng = random.Random(seed)
        self.loss = 0.0
        self.stale_until = 0.0
        self.frozen = None

    def apply(self, sample, now):
        if self.rng.random() < self.loss:
            return None
        if now < self.stale_until and self.frozen:
            # Transport sequence advances, but sensor values and sensor time freeze.
            return {**self.frozen, "seq": sample["seq"], "sent_at": now}
        self.frozen = dict(sample)
        return sample


class Gateway:
    def __init__(self, args):
        self.args = args
        self.clients = {}
        self.latest = None
        self.process = None
        self.run_id = str(uuid.uuid4())
        self.faults = Faults(args.seed)
        self.log = None
        self.lock = asyncio.Lock()

    def record(self, kind, data):
        if self.log:
            self.log.write(json.dumps({"recorded_at": time.time(), "kind": kind, "data": data}) + "\n")
            self.log.flush()

    async def publish(self, packet):
        self.latest = packet
        self.record("telemetry", packet)
        encoded = json.dumps(packet)
        for queue in tuple(self.clients.values()):
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(encoded)

    async def send_samples(self, connection, queue):
        try:
            while True:
                await asyncio.wait_for(connection.send(await queue.get()), 0.5)
        except TimeoutError:
            await connection.close(code=1013, reason="Telemetry consumer is too slow; reconnect")
        except ConnectionClosed:
            pass

    async def simulator(self):
        if self.args.replay:
            await self.replay()
            return
        self.process = await asyncio.create_subprocess_exec(
            str(ROOT / "build/survey_sim"), stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE)
        assert self.process.stdout
        previous_seq = None
        while line := await self.process.stdout.readline():
            packet = json.loads(line)
            # Identify reset from simulator output, after buffered old frames.
            if previous_seq is not None and packet["seq"] <= previous_seq:
                self.run_id = str(uuid.uuid4())
            previous_seq = packet["seq"]
            now = time.time()
            packet.update(run_id=self.run_id, sensor_time=now, sent_at=now, replay=False)
            packet = self.faults.apply(packet, now)
            if packet:
                await self.publish(packet)
            else:
                self.record("packet_dropped", {})
        raise RuntimeError("Simulator exited. Restart the gateway to recover.")

    async def replay(self):
        previous = None
        with Path(self.args.replay).open() as source:
            for line in source:
                row = json.loads(line)
                if row["kind"] != "telemetry":
                    continue
                if previous is not None:
                    await asyncio.sleep(max(0, row["recorded_at"] - previous) / self.args.speed)
                previous = row["recorded_at"]
                packet = row["data"]
                # Preserve original sensor timestamps as evidence; rebase freshness.
                age = packet["sent_at"] - packet["sensor_time"]
                now = time.time()
                packet.update(replay=True, run_id=f'{self.run_id}:{packet["run_id"]}',
                              sent_at=now, sensor_time=now-age)
                await self.publish(packet)
        await asyncio.Future()  # Last sample remains visible; UI marks replay as stale at EOF.

    async def command(self, data):
        if self.args.replay:
            raise ValueError("Replay is read-only. Restart without --replay to control the vehicle.")
        action = data.get("action")
        if action in {"start", "pause", "resume", "return", "reset"}:
            command = action
        elif action == "current":
            x, y = float(data["x"]), float(data["y"])
            if not math.isfinite(x+y) or math.hypot(x, y) > 3:
                raise ValueError("Current magnitude must be at most 3 m/s.")
            command = f"current {x} {y}"
        elif action == "battery":
            value = float(data["value"])
            if not math.isfinite(value) or not 0 <= value <= 100:
                raise ValueError("Battery must be between 0 and 100 percent.")
            command = f"battery {value}"
        elif action == "fault":
            loss, stale = float(data.get("loss", 0)), float(data.get("stale_seconds", 0))
            if not math.isfinite(loss+stale) or not 0 <= loss <= 1 or not 0 <= stale <= 30:
                raise ValueError("Loss must be 0–1; stale duration must be 0–30 seconds.")
            self.faults.loss = loss
            self.faults.stale_until = time.time()+stale
            self.record("command", data)
            return
        else:
            raise ValueError("Unknown command.")
        if not self.process or self.process.returncode is not None:
            raise ValueError("Simulator is unavailable. Restart the gateway.")
        async with self.lock:
            if action == "reset":
                self.faults = Faults(self.args.seed)
            self.process.stdin.write((command+"\n").encode())
            await self.process.stdin.drain()
            self.record("command", data)

    async def client(self, connection):
        queue = asyncio.Queue(maxsize=1)
        self.clients[connection] = queue
        if self.latest:
            queue.put_nowait(json.dumps(self.latest))
        sender = asyncio.create_task(self.send_samples(connection, queue))
        try:
            async for raw in connection:
                try:
                    data = json.loads(raw)
                    if not isinstance(data, dict):
                        raise ValueError("Command must be a JSON object.")
                    await self.command(data)
                    await connection.send(json.dumps({"type": "ack", "action": data["action"]}))
                except (ValueError, KeyError, TypeError, OverflowError) as error:
                    await connection.send(json.dumps({"type": "error", "message": str(error)}))
        except ConnectionClosed:
            pass
        finally:
            self.clients.pop(connection, None)
            sender.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await sender

    async def run(self):
        if not self.args.replay:
            path = Path(self.args.log)
            path.parent.mkdir(parents=True, exist_ok=True)
            self.log = path.open("a")
        try:
            async with serve(self.client, "127.0.0.1", self.args.port,
                             origins=["http://localhost:5173", "http://127.0.0.1:5173", None],
                             max_size=4096):
                print(f"Gateway: ws://127.0.0.1:{self.args.port}", flush=True)
                await self.simulator()
        finally:
            if self.process and self.process.returncode is None:
                self.process.terminate()
                await self.process.wait()
            if self.log:
                self.log.close()


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--log", default=str(ROOT / "logs" / f"session-{time.time_ns()}.jsonl"))
    parser.add_argument("--replay", help="Replay a recorded JSONL session without a simulator")
    parser.add_argument("--speed", type=float, default=1.0)
    args = parser.parse_args()
    if not math.isfinite(args.speed) or args.speed <= 0:
        parser.error("--speed must be positive and finite")
    return args


if __name__ == "__main__":
    with contextlib.suppress(KeyboardInterrupt):
        asyncio.run(Gateway(arguments()).run())
