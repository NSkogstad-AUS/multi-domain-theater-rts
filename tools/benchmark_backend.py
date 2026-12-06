"""Compare complete finite runs: loading, 16,000 fixed steps, and 200 JSON frames.

Build both candidates with optimizations first. This measures backend work only;
it does not measure gateway recording, WebSocket delivery, or browser frame time.
"""
import argparse
import copy
import json
import platform
from pathlib import Path
import statistics
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from bridge.content import Catalog


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cpp', type=Path, default=ROOT / 'build/theater_sim')
    parser.add_argument('--rust', type=Path, default=ROOT / 'target/release/theater-core')
    parser.add_argument('--repeats', type=int, default=5)
    parser.add_argument('--output', type=Path, help='Save raw timing results as JSON')
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error('--repeats must be positive')
    catalog = Catalog()
    measurements = []
    for count in (16, 250):
        scenario = copy.deepcopy(catalog.scenarios['northern-passage'])
        templates = scenario['assets']
        scenario['assets'] = [
            {**copy.deepcopy(templates[i % len(templates)]), 'id': f'BENCH-{i}'}
            for i in range(count)
        ]
        payload = ('\n'.join(json.dumps(c) for c in (
            catalog.configuration(scenario), {'action': 'rate', 'value': 16},
            {'action': 'play'},
        )) + '\n').encode()
        results = {}
        # Warm each candidate before measuring; alternate their order per repeat.
        binaries = [('cpp', args.cpp), ('rust', args.rust)]
        for _, binary in binaries:
            subprocess.run([str(binary), '--steps', '1000'], input=payload,
                           stdout=subprocess.DEVNULL, check=True)
        timings = {name: [] for name, _ in binaries}
        for repeat in range(args.repeats):
            for name, binary in binaries[::1 if repeat % 2 == 0 else -1]:
                start = time.perf_counter()
                subprocess.run([str(binary), '--steps', '1000'], input=payload,
                               stdout=subprocess.DEVNULL, check=True)
                timings[name].append(time.perf_counter() - start)
        for name, samples in timings.items():
            results[name] = {'median_seconds': statistics.median(samples), 'samples': samples}
        measurement = {'assets': count, 'fixed_steps': 16000, 'frames': 200,
                       'results': results,
                       'rust_speedup': results['cpp']['median_seconds'] / results['rust']['median_seconds']}
        measurements.append(measurement)
        print(json.dumps(measurement), flush=True)
    if args.output:
        args.output.write_text(json.dumps({
            'platform': platform.platform(),
            'rustc': subprocess.check_output(['rustc', '--version'], text=True).strip(),
            'cpp': subprocess.check_output(['c++', '--version'], text=True).splitlines()[0],
            'repeats': args.repeats,
            'scope': 'Finite process run: content/terrain loading, fixed stepping, JSON serialization and output. Excludes live gateway and browser.',
            'measurements': measurements,
        }, indent=2) + '\n')


if __name__ == '__main__':
    main()
