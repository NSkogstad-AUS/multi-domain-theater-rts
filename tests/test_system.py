"""Physics, state transitions, real WebSockets, seeded faults, and process restarts."""
import asyncio
import argparse
import contextlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from websockets.asyncio.client import connect

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from bridge.server import Faults, Gateway


def simulate(*args):
    result = subprocess.run([str(ROOT / "build/survey_sim"), *args],
                            capture_output=True, text=True, check=True)
    return [json.loads(line) for line in result.stdout.splitlines()]


class PhysicsTests(unittest.TestCase):
    def test_entire_survey_and_recovery(self):
        samples = simulate("--steps", "30000", "--autostart")
        self.assertTrue(any(t["state"] == "surveying" and t["waypoint"] == 7 for t in samples))
        self.assertTrue(any(t["state"] == "returning" for t in samples))
        self.assertEqual(samples[-1]["state"], "completed")
        self.assertEqual(samples[-1]["reached_waypoints"], 8)
        self.assertEqual([samples[-1][k] for k in ("x", "y", "depth")], [0, 0, 0])
        # Route geometry is about 468 m including the recovery leg; corner
        # tolerances and the velocity response slightly shorten the track.
        self.assertGreater(samples[-1]["distance"], 450)
        self.assertLess(samples[-1]["distance"], 480)
        self.assertTrue(all(t["depth"] >= 0 and 0 <= t["battery"] <= 100 for t in samples))
        self.assertTrue(all(a["battery"] >= b["battery"] for a, b in zip(samples, samples[1:])))

    def test_fixed_step_and_deterministic_output(self):
        one = simulate("--steps", "250", "--autostart")
        self.assertEqual(one, simulate("--steps", "250", "--autostart"))
        self.assertEqual(one[-1]["tick"], 250)
        self.assertEqual(one[-1]["sim_time"], 5)
        self.assertEqual(len(one), 51)
        self.assertTrue(all(b["tick"] - a["tick"] == 5 for a, b in zip(one, one[1:])))

    def test_idle_does_not_drift(self):
        sample = simulate("--steps", "500")[-1]
        self.assertEqual(sample["state"], "idle")
        self.assertEqual((sample["x"], sample["y"], sample["depth"]), (0, 0, 0))

    def test_depleted_vehicle_has_no_propulsion(self):
        # Travel away from home first, then exhaust the return reserve.
        sample = simulate("--steps", "10000", "--autostart", "--drain", "1")[-1]
        self.assertEqual(sample["state"], "depleted")
        self.assertAlmostEqual(sample["speed"], (0.15**2+0.05**2)**0.5, places=3)
        self.assertEqual(sample["battery"], 0)

    def test_invalid_numeric_configuration_fails_cleanly(self):
        for flag, value in [("--battery", "nan"), ("--battery", "101"),
                            ("--drain", "-1"), ("--drain", "inf"),
                            ("--steps", "-2"), ("--steps", "5junk")]:
            with self.subTest(flag=flag, value=value):
                result = subprocess.run([str(ROOT / "build/survey_sim"), flag, value],
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")


class BackpressureTests(unittest.IsolatedAsyncioTestCase):
    async def test_slow_consumer_does_not_delay_source_and_queue_is_bounded(self):
        gateway = Gateway(argparse.Namespace(seed=42))
        blocked = asyncio.Event()
        started = asyncio.Event()

        class SlowConsumer:
            async def send(self, packet):
                started.set()
                await blocked.wait()

        consumer = SlowConsumer()
        queue = asyncio.Queue(maxsize=1)
        gateway.clients[consumer] = queue
        sender = asyncio.create_task(gateway.send_samples(consumer, queue))
        await gateway.publish({"seq": 0})
        await started.wait()
        for i in range(1, 100):
            await asyncio.wait_for(gateway.publish({"seq": i}), 0.05)
        self.assertEqual(gateway.latest["seq"], 99)
        self.assertEqual(queue.qsize(), 1)
        self.assertEqual(json.loads(queue.get_nowait())["seq"], 99)
        sender.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await sender


class FaultTests(unittest.TestCase):
    def test_loss_is_seeded_and_preserves_sequence_gaps(self):
        def stream(seed):
            faults = Faults(seed)
            faults.loss = 0.4
            return [i for i in range(100) if faults.apply({"seq": i}, i) is not None]
        one = stream(42)
        self.assertEqual(one, stream(42))
        self.assertNotEqual(one, stream(43))
        self.assertTrue(40 < len(one) < 80)
        self.assertTrue(any(b-a > 1 for a, b in zip(one, one[1:])))

    def test_stale_sensors_while_transport_advances(self):
        faults = Faults()
        faults.apply({"seq": 0, "sensor_time": 100, "depth": 4}, 100)
        faults.stale_until = 107
        frozen = faults.apply({"seq": 1, "sensor_time": 104, "depth": 9}, 104)
        self.assertEqual(frozen["seq"], 1)
        self.assertEqual(frozen["sensor_time"], 100)
        self.assertEqual(frozen["depth"], 4)
        self.assertEqual(frozen["sent_at"], 104)
        recovered = faults.apply({"seq": 2, "sensor_time": 108, "depth": 10}, 108)
        self.assertEqual(recovered["depth"], 10)


class IntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        # Bind an ephemeral port briefly to select an available local test port.
        import socket
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.path = Path(self.temp.name) / "run.jsonl"
        self.process = None
        await self.start_gateway()

    async def start_gateway(self, *extra):
        self.process = await asyncio.create_subprocess_exec(
            sys.executable, str(ROOT / "bridge/server.py"), "--port", str(self.port),
            "--log", str(self.path), *extra, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE)
        for _ in range(80):
            try:
                self.ws = await connect(f"ws://127.0.0.1:{self.port}", proxy=None)
                self.initial = await self.receive()
                return
            except OSError:
                await asyncio.sleep(0.05)
        self.fail("Gateway did not start")

    async def stop_gateway(self):
        await self.ws.close()
        # SIGINT exercises graceful asyncio shutdown and C++ child cleanup.
        import signal
        self.process.send_signal(signal.SIGINT)
        await asyncio.wait_for(self.process.wait(), 4)

    async def asyncTearDown(self):
        if self.process and self.process.returncode is None:
            await self.stop_gateway()
        self.temp.cleanup()

    async def receive(self, predicate=lambda t: t.get("type") == "telemetry", timeout=4):
        async def wait():
            async for raw in self.ws:
                value = json.loads(raw)
                if predicate(value):
                    return value
        return await asyncio.wait_for(wait(), timeout)

    async def send(self, action, **kwargs):
        await self.ws.send(json.dumps({"action": action, **kwargs}))

    async def state(self, state):
        return await self.receive(lambda t: t.get("state") == state)

    async def test_pause_resume_current_and_low_battery(self):
        await self.send("start")
        await self.state("surveying")
        await asyncio.sleep(0.7)
        await self.send("pause")
        paused = await self.state("paused")
        await asyncio.sleep(1.1)
        held = await self.state("paused")
        self.assertLess(abs(held["x"]-paused["x"]), 1.0)
        await self.send("current", x=0.5, y=-0.2)
        current = await self.receive(lambda t: t.get("current_x") == 0.5)
        self.assertEqual(current["current_y"], -0.2)
        await self.send("resume")
        await self.state("surveying")
        await self.send("battery", value=19)
        returned = await self.state("returning")
        self.assertIn("Low battery", returned["reason"])
        await self.send("resume")
        self.assertIn((await self.receive())["state"], ("returning", "completed"))

    async def test_invalid_commands_do_not_kill_connection(self):
        await self.send("current", x=100, y=0)
        error = await self.receive(lambda t: t.get("type") == "error")
        self.assertIn("3 m/s", error["message"])
        await self.ws.send('["start"]')
        await self.receive(lambda t: t.get("type") == "error")
        await self.send("start")
        await self.state("surveying")

    async def test_live_packet_loss_and_stale_recovery(self):
        await self.send("start")
        await self.state("surveying")
        await self.send("fault", loss=0.5)
        samples = [await self.receive() for _ in range(8)]
        self.assertTrue(any(b["seq"]-a["seq"] > 1 for a, b in zip(samples, samples[1:])))
        await self.send("fault", loss=0, stale_seconds=0.7)
        one = await self.receive()
        two = await self.receive()
        self.assertGreater(two["seq"], one["seq"])
        self.assertEqual(two["sensor_time"], one["sensor_time"])
        recovered = await self.receive(lambda t: t.get("sensor_time", 0) > one["sensor_time"])
        self.assertGreater(recovered["sim_time"], one["sim_time"])

    async def test_service_restart_creates_new_session(self):
        before = self.initial["run_id"]
        await self.send("start")
        await self.state("surveying")
        await self.stop_gateway()
        await self.start_gateway()
        self.assertNotEqual(before, self.initial["run_id"])
        self.assertEqual(self.initial["state"], "idle")

    async def test_reset_changes_identity_only_on_reset_sample(self):
        old_id = self.initial["run_id"]
        await self.send("start")
        await self.state("surveying")
        await asyncio.sleep(0.25)
        await self.send("reset")
        reset = await self.receive(lambda t: t.get("type") == "telemetry" and t["run_id"] != old_id)
        self.assertEqual(reset["state"], "idle")
        self.assertEqual(reset["seq"], 0)
        self.assertEqual(reset["x"], 0)
        self.assertLessEqual(reset["sim_time"], 0.1)

    async def test_replay_preserves_session_boundary_at_equal_simulation_times(self):
        await self.stop_gateway()
        sample = {**self.initial, "sim_time": 0.1}
        rows = [{"recorded_at": 100+i*0.2, "kind": "telemetry",
                 "data": {**sample, "run_id": run}} for i, run in enumerate(["first", "second"])]
        self.path.write_text("\n".join(json.dumps(r) for r in rows)+"\n")
        await self.start_gateway("--replay", str(self.path))
        first = self.initial
        second = await self.receive(lambda t: t.get("type") == "telemetry" and t["run_id"] != first["run_id"])
        self.assertEqual(first["sim_time"], second["sim_time"])
        self.assertNotEqual(first["run_id"], second["run_id"])

    async def test_log_replays_telemetry_and_is_read_only(self):
        await self.send("start")
        await self.state("surveying")
        await asyncio.sleep(0.25)
        await self.stop_gateway()
        rows = [json.loads(s) for s in self.path.read_text().splitlines()]
        self.assertTrue(any(r["kind"] == "command" and r["data"]["action"] == "start" for r in rows))
        self.assertTrue(all("recorded_at" in r for r in rows))
        await self.start_gateway("--replay", str(self.path), "--speed", "1")
        self.assertTrue(self.initial["replay"])
        await self.send("start")
        error = await self.receive(lambda t: t.get("type") == "error")
        self.assertIn("read-only", error["message"])


if __name__ == "__main__":
    unittest.main()
