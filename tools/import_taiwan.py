"""Import a compact, offline Taiwan Strait terrain from NOAA ETOPO 2022.

Run: uv run --group terrain python tools/import_taiwan.py
Native elevations are sampled with nearest neighbours, never procedurally filled
or vertically exaggerated. Source exports and checksums remain in the workspace.
"""
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import time
from urllib.parse import quote
from urllib.request import Request, urlopen

import numpy as np

import height_tiles

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'content/terrains/taiwan-strait'
OUT = PACK if (PACK/'metadata.json').exists() else ROOT/'.terrain-import/taiwan-strait'
CENTER_LAT, CENTER_LON = 23.8, 120.35
EXTENT = 1_000_000.
SEGMENTS, MAX_LEVEL = 128, 4
HEIGHT_STEP = 0.5  # metres per stored unit; the display grid is 488 m
LEVELS = [-8000, -6000, -4000, -2000, -1000, -500, -200, -100, -50,
          0, 100, 500, 1000, 1500, 2000, 2500, 3000, 3500]
DATASET = 'https://oceanwatch.pifsc.noaa.gov/erddap/griddap/ETOPO_2022_v1_15s'


def geographic_position(latitude, longitude, altitude=0.):
    return [(longitude-CENTER_LON)*111320*math.cos(math.radians(CENTER_LAT)),
            (latitude-CENTER_LAT)*111320, altitude]


def source_bounds():
    dy = EXTENT/2/111320 + .01
    dx = EXTENT/2/(111320*math.cos(math.radians(CENTER_LAT))) + .01
    return (math.floor((CENTER_LAT-dy+89.99791666666667)*240),
            math.ceil((CENTER_LAT+dy+89.99791666666667)*240),
            math.floor((CENTER_LON-dx-.0020833333333333)*240),
            math.ceil((CENTER_LON+dx-.0020833333333333)*240))


def parse_dods(raw):
    header, body = raw.split(b'Data:\n', 1)
    match = re.search(rb'Float32 z\[latitude = (\d+)\]\[longitude = (\d+)\]', header)
    if not match: raise ValueError('Unexpected NOAA DAP dimensions')
    rows, columns = map(int, match.groups())
    offset = 0
    def array(count, dtype):
        nonlocal offset
        lengths = struct.unpack_from('>II', body, offset); offset += 8
        if lengths != (count, count): raise ValueError('Invalid DAP array length')
        result = np.frombuffer(body, dtype=dtype, count=count, offset=offset).copy()
        offset += result.nbytes
        return result
    values = array(rows*columns, '>f4').reshape(rows, columns)
    latitudes = array(rows, '>f8'); longitudes = array(columns, '>f8')
    if offset != len(body): raise ValueError('Unexpected trailing source bytes')
    return values, latitudes, longitudes


def acquire():
    source = OUT/'source'; source.mkdir(parents=True, exist_ok=True)
    first, last, west, east = source_bounds()
    slices = [(row, min(last, row+255)) for row in range(first, last+1, 256)]
    def fetch(bounds):
        start, stop = bounds
        query = f'z[{start}:1:{stop}][{west}:1:{east}]'
        url = DATASET+'.dods?'+quote(query, safe=':,')
        path = source/f'etopo2022-{start}-{stop}.dods.gz'
        manifest = path.with_suffix('.json')
        if path.exists() and manifest.exists():
            raw = gzip.decompress(path.read_bytes()); item = json.loads(manifest.read_text())
            if item['url'] != url or hashlib.sha256(raw).hexdigest() != item['sha256']:
                raise ValueError('Cached NOAA export failed its checksum')
        else:
            for attempt in range(3):
                try:
                    with urlopen(Request(url, headers={'User-Agent': 'TheaterTerrainImporter/1.0'}), timeout=60) as response:
                        raw = response.read()
                    parse_dods(raw)
                    break
                except Exception as error:
                    print(f'NOAA rows {start}-{stop}: {type(error).__name__}; attempt {attempt+1}', flush=True)
                    if attempt == 2: raise
                    time.sleep(2)
            item = {'url': url, 'sha256': hashlib.sha256(raw).hexdigest(), 'uncompressedBytes': len(raw),
                    'acquiredUTC': datetime.now(timezone.utc).isoformat(), 'sourceArchive': str(path.relative_to(OUT))}
            temporary = path.with_suffix('.part')
            temporary.write_bytes(gzip.compress(raw, compresslevel=6, mtime=0)); temporary.replace(path)
            manifest.write_text(json.dumps(item, indent=2)+'\n')
        values, latitudes, longitudes = parse_dods(raw)
        print(f'NOAA rows {start}-{stop}: {values.shape[0]} × {values.shape[1]} verified samples', flush=True)
        return values, latitudes, longitudes, item
    print(f'Fetching {len(slices)} resumable binary NOAA subsets', flush=True)
    with ThreadPoolExecutor(max_workers=3) as pool: parts = list(pool.map(fetch, slices))
    values = np.concatenate([part[0] for part in parts], axis=0)
    latitudes = np.concatenate([part[1] for part in parts])
    longitudes = parts[0][2]
    receipt = {'dataset': 'NOAA NCEI ETOPO 2022 v1, 15 arc-second, ice surface',
               'metadataUrl': DATASET + '.das',
               'providerUrl': 'https://www.ncei.noaa.gov/products/etopo-global-relief-model',
               'acquiredUTC': datetime.now(timezone.utc).isoformat(),
               'sha256': hashlib.sha256(values.astype('<f4').tobytes()).hexdigest(),
               'exports': [part[3] for part in parts],
               'license': 'NOAA data are freely usable and redistributable; see provider terms.'}
    (OUT/'elevation-source.json').write_text(json.dumps(receipt, indent=2)+'\n')
    return values, latitudes, longitudes, receipt


def main():
    source, source_latitudes, source_longitudes, receipt = acquire()
    if not np.isfinite(source).all() or np.any(source <= -999999):
        raise ValueError('Source contains missing data; do not fill gaps with invented terrain')
    spacing = float(source_latitudes[1]-source_latitudes[0])
    west = float(source_longitudes[0]); south = float(source_latitudes[0])
    size = SEGMENTS*2**MAX_LEVEL+1
    norths = np.linspace(EXTENT/2, -EXTENT/2, size)
    easts = np.linspace(-EXTENT/2, EXTENT/2, size)
    latitudes = CENTER_LAT+norths/111320
    longitudes = CENTER_LON+easts/(111320*math.cos(math.radians(CENTER_LAT)))
    rows = np.rint((latitudes-south)/spacing).astype(int)
    columns = np.rint((longitudes-west)/spacing).astype(int)
    if min(rows.min(), columns.min()) < 0 or rows.max() >= source.shape[0] or columns.max() >= source.shape[1]:
        raise ValueError('NOAA source does not cover the requested projected extent')
    detail = np.asarray(source[np.ix_(rows, columns)], dtype='<f4')
    physics = np.ascontiguousarray(detail[::2, ::2])
    physics.tofile(OUT/'elevation.f32')
    revision = hashlib.sha256(detail.tobytes()+json.dumps(LEVELS).encode()).hexdigest()[:16]
    tile_root = OUT/'detail'/revision
    for level in range(MAX_LEVEL+1):
        step = 2**(MAX_LEVEL-level)
        folder = tile_root/str(level); folder.mkdir(parents=True, exist_ok=True)
        count = 2**level
        for y in range(count):
            for x in range(count):
                tile = detail[y*SEGMENTS*step:(y+1)*SEGMENTS*step+1:step,
                              x*SEGMENTS*step:(x+1)*SEGMENTS*step+1:step]
                assert tile.shape == (SEGMENTS+1, SEGMENTS+1)
                (folder/f'{x}-{y}{height_tiles.SUFFIX}').write_bytes(height_tiles.encode(tile, HEIGHT_STEP))
        print(f'Wrote terrain level {level}: {count*count} tiles', flush=True)
    manifest = {'version': 2, 'segments': SEGMENTS, 'maxLevel': MAX_LEVEL,
                'widthMeters': EXTENT, 'heightMeters': EXTENT,
                'sampleSpacingMeters': EXTENT/(size-1), 'heightStep': HEIGHT_STEP, 'revision': revision,
                'minElevation': float(detail.min()), 'maxElevation': float(detail.max()),
                'tileRoot': f'/terrains/taiwan-strait/detail/{revision}',
                'zeroIsNoData': False, 'contourLevels': LEVELS}
    (OUT/'detail/manifest.json').write_text(json.dumps(manifest, indent=2)+'\n')
    metadata = {'id': 'taiwan-strait', 'name': 'Taiwan Strait & regional approaches',
                'width': physics.shape[1], 'height': physics.shape[0],
                'widthMeters': EXTENT, 'heightMeters': EXTENT,
                'center': {'latitude': CENTER_LAT, 'longitude': CENTER_LON},
                'heightfield': '/terrains/taiwan-strait/elevation.f32',
                'encoding': 'float32-little-endian',
                'sampleSpacingMeters': EXTENT/(physics.shape[0]-1),
                'landDetailSpacingMeters': EXTENT/(size-1),
                'landSourceName': 'NOAA ETOPO 2022',
                'minElevation': manifest['minElevation'], 'maxElevation': manifest['maxElevation'],
                'source': 'NOAA NCEI ETOPO 2022, 15 arc-second global relief; nearest-neighbour local subset.',
                'bathymetry': 'ETOPO regional bathymetric model, combining measured and estimated source depths. Complete model coverage does not establish survey coverage or navigational accuracy.',
                'bathymetryResolutionMeters': round(111320/240, 2),
                'sourceAngularResolutionArcSeconds': 15,
                'bathymetryCoveragePercent': 100., 'zeroIsNoData': False,
                'verticalReference': 'ETOPO 2022 EGM2008 heights; static model sea at zero; no tidal correction.',
                'projection': 'Local equirectangular display centered at 23.8 N, 120.35 E; 111320 m/degree latitude and cos(center latitude) longitude scale. Regional planar approximation, not geodesic distances.',
                'attributionShort': 'Terrain: NOAA NCEI ETOPO 2022',
                'detailManifest': '/terrains/taiwan-strait/detail/manifest.json',
                'detailRevision': revision, 'contourLevels': LEVELS,
                'sourceReceipt': 'elevation-source.json'}
    (OUT/'metadata.json').write_text(json.dumps(metadata, indent=2)+'\n')
    (OUT/'ATTRIBUTION.md').write_text(
        '# Taiwan Strait terrain\n\n'
        'NOAA National Centers for Environmental Information, ETOPO 2022 v1, 15 arc-second global relief. '
        'Land and ocean use the same source model and EGM2008 height reference.\n\n'
        '[Dataset](https://www.ncei.noaa.gov/products/etopo-global-relief-model) · '
        '[ERDDAP metadata](https://oceanwatch.pifsc.noaa.gov/erddap/info/ETOPO_2022_v1_15s/index.html)\n\n'
        'The source export, request URL, acquisition timestamp and SHA-256 are retained in '
        '`source/*.dods.gz` and `elevation-source.json`. NOAA data may be used and redistributed freely.\n\n'
        'The 1,000 km display uses a local equirectangular approximation. Landmarks are converted from WGS84 '
        'using the same coordinate mapping as terrain sampling. The display detail grid is 488.28 m and '
        'the physics grid is 976.56 m. Native spacing is 15 arc-seconds (about 464 m north/south). '
        'Samples use nearest-neighbour selection with no fabricated depths, smoothing, or vertical exaggeration. '
        'Small island coastlines and nearshore depths are limited by the regional source resolution.\n\n'
        'ETOPO includes measured and estimated seafloor elevations. Model coverage is not survey coverage. '
        'This is a regional visualization, not a navigation chart or a current operational picture.\n')
    print(json.dumps({'physicsShape': physics.shape, 'detailShape': detail.shape,
                      'min': float(detail.min()), 'max': float(detail.max()),
                      'revision': revision, 'sourceSHA256': receipt['sha256']}), flush=True)
    if OUT != PACK:
        if PACK.exists():
            for folder in sorted(PACK.rglob('*'), reverse=True):
                folder.rmdir()
            PACK.rmdir()
        OUT.rename(PACK)


if __name__ == '__main__':
    main()
