"""Build an offline terrain pyramid from Kartverket NHM DTM and public bathymetry.

64 elevation exports, two concurrent requests, resume from retained GeoTIFFs.
The finest display spacing is ~3.55 m, sampled from the national laser DTM.
No procedural displacement or bathymetric infill is applied.
Run: uv run --group terrain python tools/import_detail_terrain.py
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import hashlib
import io
import json
import math
from pathlib import Path
import time
import urllib.parse
import urllib.request

import numpy as np
from pyproj import Transformer
from tifffile import TiffFile

import height_tiles

PACK = Path(__file__).resolve().parents[1] / 'content/terrains/lofoten'
ENDPOINT = 'https://hoydedata.no/arcgis/rest/services/DTM/ImageServer/exportImage'
SEGMENTS, LEVELS, EXPORTS, EXPORT_SEGMENTS = 128, 6, 8, 1024
HEIGHT_STEP = 0.05  # metres per stored unit; well inside the laser DTM's accuracy


def read_export(raw):
    # ArcGIS writes sparse TIFF blocks (offset/count zero) for no-data. These
    # are valid missing coverage, not a truncated image or zero-height ground.
    with TiffFile(io.BytesIO(raw)) as tif:
        page = tif.pages[0]
        if page.dtype != np.dtype('float32') or page.shape != (EXPORT_SEGMENTS+1,)*2:
            raise ValueError('Expected a float32 elevation GeoTIFF')
        if any(offset and offset+count>len(raw) for offset,count in zip(page.dataoffsets,page.databytecounts)):
            raise ValueError('Incomplete elevation GeoTIFF')
        return page.asarray(), page.tags[33550].value, page.tags[33922].value


def main():
    meta = json.loads((PACK / 'metadata.json').read_text())
    cache = PACK / 'land-source'
    cache.mkdir(exist_ok=True)
    scale = math.cos(math.radians(meta['center']['latitude']))
    r = 6378137
    mx = r * math.radians(meta['center']['longitude'])
    my = r * math.asinh(math.tan(math.radians(meta['center']['latitude'])))
    width, height = meta['widthMeters'], meta['heightMeters']
    total_segments = SEGMENTS * 2**LEVELS
    size = total_segments + 1
    step_x, step_y = width / total_segments / scale, height / total_segments / scale
    fingerprint = hashlib.sha256(json.dumps([width, height, mx, my, size]).encode()).hexdigest()[:16]

    def fetch(tile):
        x, y = tile
        left = mx - width / 2 / scale + x * EXPORT_SEGMENTS * step_x
        top = my + height / 2 / scale - y * EXPORT_SEGMENTS * step_y
        bbox = [left-step_x/2, top-EXPORT_SEGMENTS*step_y-step_y/2,
                left+EXPORT_SEGMENTS*step_x+step_x/2, top+step_y/2]
        url = ENDPOINT + '?' + urllib.parse.urlencode(dict(
            bbox=','.join(map(str, bbox)), bboxSR=3857, imageSR=3857,
            size=f'{EXPORT_SEGMENTS+1},{EXPORT_SEGMENTS+1}', format='tiff', pixelType='F32',
            noData=-9999, renderingRule=json.dumps({'rasterFunction': 'None'}),
            interpolation='RSP_BilinearInterpolation', adjustAspectRatio='false', f='image'))
        path = cache / f'{fingerprint}-{x}-{y}.tif'
        if path.exists():
            raw = path.read_bytes()
            try:
                read_export(raw)
            except (OSError, ValueError):
                path.unlink()
        if not path.exists():
            for attempt in range(3):
                try:
                    with urllib.request.urlopen(url, timeout=120) as response:
                        raw = response.read()
                    read_export(raw)
                    path.write_bytes(raw)
                    break
                except Exception:
                    if attempt == 2: raise
                    time.sleep(2 * (attempt + 1))
        values, pixel_scale, tiepoint = read_export(raw)
        # Verify pixel-center registration, not merely the requested extent.
        sx, sy, _ = pixel_scale
        _, _, _, origin_x, origin_y, _ = tiepoint
        if not (abs(sx-step_x)<.001 and abs(sy-step_y)<.001
                and abs(origin_x+sx/2-left)<.01 and abs(origin_y-sy/2-top)<.01):
            raise ValueError('DTM export grid is misregistered')
        receipt = {'requestUrl': url, 'file': path.name, 'sha256': hashlib.sha256(raw).hexdigest(),
                   'accessed': date.today().isoformat()}
        print(f'Land export {x+1},{y+1} / {EXPORTS},{EXPORTS}', flush=True)
        return x, y, values, receipt

    land = np.empty((size, size), dtype='<f4')
    receipts = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        for x, y, values, receipt in pool.map(fetch, [(x,y) for y in range(EXPORTS) for x in range(EXPORTS)]):
            row, col = y*EXPORT_SEGMENTS, x*EXPORT_SEGMENTS
            land[row:row+EXPORT_SEGMENTS+1, col:col+EXPORT_SEGMENTS+1] = values
            receipts.append(receipt)
    (cache / 'receipt.json').write_text(json.dumps({'source': 'Kartverket NHM DTM',
        'nativeProductResolutionMeters': 1, 'displaySpacingMeters': width/total_segments,
        'crs': 'EPSG:3857', 'verticalDatum': 'NN2000', 'exports': receipts}, indent=2)+'\n')

    # Keep unknown land explicit. This source includes near-zero coastal water;
    # only positive ground is combined with the independently surveyed seabed.
    land[~np.isfinite(land) | (land <= -9990)] = 0
    lines = (PACK / 'bathymetry-50m.asc').read_text().splitlines()
    header = {k.lower():float(v) for k,v in (line.split() for line in lines[:6])}
    depths = np.fromstring(' '.join(lines[6:]), sep=' ', dtype=np.float32).reshape(int(header['nrows']),int(header['ncols']))
    combined = np.empty_like(land)
    transform = Transformer.from_crs(3857,25833,always_xy=True)
    xs = mx + (np.arange(size)/total_segments-.5)*width/scale
    ys = my + (.5-np.arange(size)/total_segments)*height/scale
    for row in range(0,size,128):
        end = min(size,row+128)
        ex, ny = transform.transform(np.broadcast_to(xs,(end-row,size)),
                                    np.broadcast_to(ys[row:end,None],(end-row,size)))
        ix = np.floor((ex-header['xllcorner'])/50).astype(np.int32)
        iy = np.floor((header['yllcorner']+header['nrows']*50-ny)/50).astype(np.int32)
        if np.any(ix<0) or np.any(iy<0) or np.any(ix>=depths.shape[1]) or np.any(iy>=depths.shape[0]):
            raise ValueError('Retained seabed does not cover detail terrain')
        source_land = land[row:end]
        combined[row:end] = np.where(source_land>0,source_land,depths[iy,ix])
    print('Merged measured land and seabed; building display pyramid.',flush=True)
    detail_hash = hashlib.sha256((''.join(v['sha256'] for v in receipts)
        + hashlib.sha256((PACK/'bathymetry-50m.asc').read_bytes()).hexdigest()
        + fingerprint).encode()).hexdigest()[:16]
    out = PACK / 'detail' / detail_hash
    for level in range(LEVELS+1):
        folder = out / str(level); folder.mkdir(parents=True, exist_ok=True)
        stride = 2**(LEVELS-level)
        for y in range(2**level):
            for x in range(2**level):
                row, col = y*SEGMENTS*stride, x*SEGMENTS*stride
                tile = combined[row:row+SEGMENTS*stride+1:stride,col:col+SEGMENTS*stride+1:stride]
                (folder / f'{x}-{y}{height_tiles.SUFFIX}').write_bytes(height_tiles.encode(tile, HEIGHT_STEP))
        print(f'Pyramid level {level}: {4**level} tiles',flush=True)
    manifest = {'version':2, 'segments':SEGMENTS, 'maxLevel':LEVELS,
        'widthMeters':width,'heightMeters':height,'sampleSpacingMeters':width/total_segments,'heightStep':HEIGHT_STEP,
        'revision':detail_hash,'tileRoot':f'/terrains/lofoten/detail/{detail_hash}',
        'minElevation':float(combined.min()),'maxElevation':float(combined.max()),
        'source':'Kartverket national laser DTM, sampled at 3.55 m; Kartverket 50 m seabed',
        'zeroIsNoData':True}
    (PACK/'detail/manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')

    # Keep the engine's bounded 2048 grid; all close-view geometry comes from the
    # separate pyramid. Retain source values rather than manufacturing fine noise.
    indices = np.rint(np.linspace(0,total_segments,meta['width'])).astype(int)
    base_land = land[np.ix_(indices,indices)]
    base = combined[np.ix_(indices,indices)]
    base_land.astype('<f4').tofile(PACK/'land.f32')
    base.astype('<f4').tofile(PACK/'elevation.f32')
    counts = {'land':int(np.sum(base_land>0)), 'bathymetry':int(np.sum((base_land<=0)&(base!=0))),
              'unknown':int(np.sum((base_land<=0)&(base==0)))}
    meta.update(source='Kartverket NHM national laser DTM; retained GeoTIFF exports in land-source/',
        sourceUrls=[ENDPOINT],landSourceReceipt='/terrains/lofoten/land-source/receipt.json',accessed=date.today().isoformat(),
        minElevation=manifest['minElevation'], maxElevation=manifest['maxElevation'],
        coverageSamples=counts,bathymetryCoveragePercent=round(100*counts['bathymetry']/(counts['bathymetry']+counts['unknown']),2),
        detailManifest='/terrains/lofoten/detail/manifest.json',detailRevision=detail_hash,
        landDetailSpacingMeters=width/total_segments,attributionShort='Terrain © Kartverket',
        verticalReference='Land: NN2000. Seabed: chart datum. Static sea at zero; no tide or vertical datum conversion.')
    (PACK/'metadata.json').write_text(json.dumps(meta,indent=2)+'\n')
    print(json.dumps({'detail':manifest,'baseCoverage':counts},indent=2),flush=True)


if __name__=='__main__': main()
