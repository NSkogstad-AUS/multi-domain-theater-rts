# /// script
# requires-python = ">=3.11"
# dependencies = ["h5py>=3.11,<4", "numpy>=2,<3", "pillow>=11,<13", "pyproj>=3.7,<4"]
# ///
"""Import observed Himawari-9 cloud tops, not a procedural reconstruction.

uv run tools/import_clouds.py taiwan-strait --hours 24 --interval-minutes 60

Reads only regional HDF5 chunks with anonymous HTTP ranges; caches those chunks
under .terrain-import. Runtime is offline. CMSK classifies cloudy pixels; CHGT
provides retrieved height and optical depth. No guessed heights or gap filling.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta, timezone
from functools import lru_cache
import hashlib
import io
import json
import math
from pathlib import Path
import sys
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

import h5py
import numpy as np
from PIL import Image
from pyproj import Proj

ROOT = Path(__file__).resolve().parents[1]
BUCKET = 'https://noaa-himawari9.s3.amazonaws.com'
CACHE = ROOT / '.terrain-import/clouds'
BLOCK = 256 * 1024


def request(url, headers=None, method=None):
    for attempt in range(4):
        try:
            return urlopen(Request(url, headers=headers or {}, method=method), timeout=60)
        except OSError:
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


class RangeFile(io.RawIOBase):
    """Seekable, bounded HTTP reader for h5py, with a durable chunk cache."""
    def __init__(self, url):
        super().__init__()
        self.url, self.pos = url, 0
        self.cache = CACHE / hashlib.sha256(url.encode()).hexdigest()[:24]
        self.cache.mkdir(parents=True, exist_ok=True)
        size = self.cache / 'size'
        if not size.exists():
            with request(url, method='HEAD') as response:
                size.write_text(response.headers['Content-Length'])
        self.size = int(size.read_text())

    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos

    def seek(self, offset, whence=0):
        self.pos = offset if whence == 0 else self.pos + offset if whence == 1 else self.size + offset
        if self.pos < 0:
            raise ValueError('Negative seek')
        return self.pos

    @lru_cache(maxsize=128)
    def block(self, index):
        path = self.cache / str(index)
        if not path.exists():
            start = index * BLOCK
            end = min(start + BLOCK, self.size) - 1
            with request(self.url, {'Range': f'bytes={start}-{end}'}) as response:
                if response.status != 206:
                    raise ValueError('Satellite archive ignored HTTP range request')
                data = response.read()
            if len(data) != end - start + 1:
                raise ValueError('Truncated satellite archive range')
            temporary = path.with_suffix('.tmp')
            temporary.write_bytes(data)
            temporary.replace(path)
        return path.read_bytes()

    def read(self, size=-1):
        end = self.size if size < 0 else min(self.size, self.pos + size)
        chunks = []
        while self.pos < end:
            block = self.block(self.pos // BLOCK)
            offset = self.pos % BLOCK
            count = min(end - self.pos, len(block) - offset)
            if count <= 0:
                raise OSError('Empty satellite archive range')
            chunks.append(block[offset:offset + count])
            self.pos += count
        return b''.join(chunks)

    def readinto(self, target):
        data = self.read(len(target))
        target[:len(data)] = data
        return len(data)

    def close(self):
        self.block.cache_clear()
        super().close()


def products(at):
    prefix = at.strftime('AHI-L2-FLDK-Clouds/%Y/%m/%d/%H%M/')
    with request(f'{BUCKET}/?{urlencode({"list-type": 2, "prefix": prefix})}') as response:
        listing = ET.fromstring(response.read())
    keys = [e.text for e in listing.findall('.//{*}Contents/{*}Key')]
    found = {kind: sorted(k for k in keys if f'/AHI-{kind}_' in k) for kind in ['CMSK', 'CHGT']}
    if not all(found.values()):
        raise ValueError(f'No Himawari-9 cloud products at {at.isoformat()}')
    return {kind: f'{BUCKET}/{keys[-1]}' for kind, keys in found.items()}


def sample_indices(metadata, size):
    """Reproject local pixel centres into the native 5500×5500 AHI full disk.

    Standard AHI navigation: 140.7°E, CFAC/LFAC 20466275,
    COFF/LOFF 2750.5 (one-based), north-to-south, sweep=y.
    """
    width, height = metadata['widthMeters'], metadata['heightMeters']
    north = height / 2 - (np.arange(size) + .5) * height / size
    east = -width / 2 + (np.arange(size) + .5) * width / size
    lat0, lon0 = metadata['center']['latitude'], metadata['center']['longitude']
    lon, lat = np.meshgrid(lon0 + east / (111320 * math.cos(math.radians(lat0))), lat0 + north / 111320)
    projection = Proj(proj='geos', lon_0=140.7, h=35785863, a=6378137, b=6356752.3, sweep='y')
    x, y = projection(lon, lat)
    cfac = 20466275 / 65536
    col = np.rint(2749.5 + np.degrees(x / 35785863) * cfac)
    row = np.rint(2749.5 - np.degrees(y / 35785863) * cfac)
    if not np.all(np.isfinite(row) & np.isfinite(col) & (row >= 0) & (row < 5500) & (col >= 0) & (col < 5500)):
        raise ValueError('Terrain is outside the Himawari full-disk coverage')
    return row.astype(int), col.astype(int), lat, lon


def subset(file, name, rows, cols):
    r0, r1, c0, c1 = rows.min(), rows.max() + 1, cols.min(), cols.max() + 1
    data = file[name][r0:r1, c0:c1]
    return data[rows - r0, cols - c0]


def encode(mask, height, optical_depth, quality):
    """RGBA: optical depth / 20, height high byte, low byte, validity.

    A clear mask is a valid transparent sample. Cloud retrieval failures stay
    invalid, rather than turning into either clear sky or invented low cloud.
    """
    clear = (mask == 0) | (mask == 1)
    cloudy = (mask == 2) | (mask == 3)
    retrieved = (np.isfinite(height) & (height >= -300) & (height <= 20000)
                 & np.isfinite(optical_depth) & (optical_depth >= 0) & (optical_depth <= 20)
                 & ((quality == 0) | (quality == 1)))
    valid_cloud = cloudy & retrieved
    valid = clear | valid_cloud
    rgba = np.zeros((*mask.shape, 4), dtype=np.uint8)
    rgba[..., 0] = np.where(valid_cloud, np.rint(np.clip(optical_depth, 0, 20) / 20 * 255), 0).astype(np.uint8)
    heights = np.where(valid_cloud, np.rint(np.clip(height, 0, 20000) / 20000 * 65535), 0).astype(np.uint16)
    rgba[..., 1], rgba[..., 2] = heights >> 8, heights & 255
    rgba[..., 3] = valid.astype(np.uint8) * 255
    return rgba


def import_frame(job):
    at, metadata, size, folder = job
    folder = Path(folder)
    name = at.strftime('%Y%m%dT%H%M')
    receipt_path = folder / f'{name}.json'
    image_path = folder / f'{name}.png'
    if receipt_path.exists() and image_path.exists():
        return json.loads(receipt_path.read_text())
    urls = products(at)
    rows, cols, lat, lon = sample_indices(metadata, size)
    with RangeFile(urls['CMSK']) as remote, h5py.File(remote, 'r') as source:
        mask = subset(source, 'CloudMask', rows, cols)
        # Validate our navigation against geolocation stored in the actual file.
        source_lat = subset(source, 'Latitude', rows, cols)
        source_lon = subset(source, 'Longitude', rows, cols)
        if np.max(np.abs(source_lat - lat)) > .04 or np.max(np.abs(source_lon - lon)) > .04:
            raise ValueError('AHI navigation does not match source geolocation')
        scan_start = source.attrs['time_coverage_start'].decode()
        scan_end = source.attrs['time_coverage_end'].decode()
    with RangeFile(urls['CHGT']) as remote, h5py.File(remote, 'r') as source:
        if source.attrs['time_coverage_start'].decode() != scan_start:
            raise ValueError('Cloud mask and height scans do not match')
        height = subset(source, 'CldTopHght', rows, cols)
        depth = subset(source, 'CldOptDpth', rows, cols)
        quality = subset(source, 'CloudHgtQF', rows, cols)
    rgba = encode(mask, height, depth, quality)
    Image.fromarray(rgba).save(image_path)
    frame = {'time': at.isoformat().replace('+00:00', 'Z'), 'file': image_path.name,
             'scanStart': scan_start, 'scanEnd': scan_end, 'sources': urls,
             'validPercent': round(float(np.mean(rgba[..., 3] > 0) * 100), 2),
             'cloudyPercent': round(float(np.mean(mask >= 2) * 100), 2)}
    receipt_path.write_text(json.dumps(frame, indent=2) + '\n')
    print(f'Cloud observations {frame["time"]}: {frame["validPercent"]}% valid', file=sys.stderr, flush=True)
    return frame


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('scenario', nargs='?', default='taiwan-strait')
    parser.add_argument('--hours', type=int, default=24)
    parser.add_argument('--interval-minutes', type=int, default=60)
    parser.add_argument('--size', type=int, default=512)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    if not 0 <= args.hours <= 336 or args.interval_minutes not in [10, 20, 30, 60] or not 64 <= args.size <= 1024 or not 1 <= args.workers <= 8:
        parser.error('hours: 0..336; interval: 10/20/30/60; size: 64..1024; workers: 1..8')
    scenario_path = ROOT / 'content/scenarios' / f'{args.scenario}.json'
    scenario = json.loads(scenario_path.read_text())
    terrain = ROOT / 'content/terrains' / scenario['terrain']
    metadata = json.loads((terrain / 'metadata.json').read_text())
    start = datetime.fromisoformat(scenario['startTimeUTC'].replace('Z', '+00:00')).astimezone(timezone.utc)
    start = start.replace(minute=start.minute // 10 * 10, second=0, microsecond=0)
    # Validate coverage before starting any downloads.
    sample_indices(metadata, args.size)
    pack = f'clouds-{start:%Y%m%dT%H%M}-{args.interval_minutes}m-{args.size}'
    folder = terrain / pack
    folder.mkdir(parents=True, exist_ok=True)
    jobs = [(start + timedelta(minutes=minute), metadata, args.size, str(folder))
            for minute in range(0, args.hours * 60 + 1, args.interval_minutes)]
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        frames = list(pool.map(import_frame, jobs))
    manifest = {
        'schemaVersion': 1, 'source': 'JMA Himawari-9 / NOAA NESDIS enterprise cloud products',
        'sourceUrl': 'https://registry.opendata.aws/noaa-himawari/',
        'attribution': 'Derived from JMA Himawari-9 observations distributed by NOAA; reprojected and quantized.',
        'nativeResolutionMetersAtNadir': 2000, 'width': args.size, 'height': args.size,
        'widthMeters': metadata['widthMeters'], 'heightMeters': metadata['heightMeters'],
        'center': metadata['center'], 'heightMaxMeters': 20000, 'opticalDepthMax': 20,
        'intervalSeconds': args.interval_minutes * 60,
        'validUntil': frames[-1]['scanEnd'],
        'encoding': 'rgba8-optical-depth-height16-validity', 'rowOrder': 'north-to-south',
        'limitations': 'Retrieved uppermost cloud surface, not a measured 3D cloud volume. No invented lower layers. '
                        'Imported samples are interpolated in display time; cloud mask and retrieval gaps remain missing. '
                        'Native satellite navigation is used without cloud parallax correction. '
                        'No extrapolation beyond the imported observation window.',
        'frames': frames,
    }
    (folder / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    # Re-read so importing never overwrites unrelated scenario edits made during the download.
    scenario = json.loads(scenario_path.read_text())
    scenario.setdefault('environment', {}).setdefault('source', {})['clouds'] = f'/terrains/{scenario["terrain"]}/{pack}/manifest.json'
    scenario_path.write_text(json.dumps(scenario, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps({'manifest': str(folder / 'manifest.json'), 'frames': len(frames)}))


if __name__ == '__main__':
    main()
