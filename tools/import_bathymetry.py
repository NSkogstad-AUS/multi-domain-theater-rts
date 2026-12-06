"""Import Kartverket's public native 50 m seabed grid, without procedural infill.

Run after import_terrain.py. Runtime uses the resulting local pack only.
The downloaded AAIGRID and its request receipt are retained for offline rebuilds:
    uv run --group terrain python tools/import_bathymetry.py --offline
"""
import argparse
from array import array
from datetime import date
import hashlib
import json
import math
from pathlib import Path
import sys
import urllib.parse
import urllib.request

from pyproj import Transformer

PACK = Path(__file__).resolve().parents[1] / 'content/terrains/lofoten'
ENDPOINT = 'https://wms.geonorge.no/skwms1/wms.dtm2'


def read_grid(raw):
    lines = raw.decode().splitlines()
    header = {k.lower(): float(v) for k, v in (line.split() for line in lines[:6])}
    values = array('f', (float(v) for line in lines[6:] for v in line.split()))
    if len(values) != int(header['ncols'] * header['nrows']):
        raise ValueError('Bathymetry grid length does not match its header')
    if header['cellsize'] != 50 or any(not math.isfinite(v) for v in values):
        raise ValueError('Expected finite native 50 metre bathymetry')
    return header, values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    meta = json.loads((PACK / 'metadata.json').read_text())
    w, h = meta['width'], meta['height']
    land = array('f')
    land.frombytes((PACK / 'land.f32').read_bytes())
    if sys.byteorder != 'little':
        land.byteswap()
    if len(land) != w * h:
        raise ValueError('Land grid length does not match metadata')
    # Invert the existing locally scaled Web Mercator mosaic, then transform to
    # ETRS89 / UTM 33. This co-registers seabed and land without moving the coast.
    r = 6378137
    scale = math.cos(math.radians(meta['center']['latitude']))
    mx = r * math.radians(meta['center']['longitude'])
    my = r * math.asinh(math.tan(math.radians(meta['center']['latitude'])))
    transform = Transformer.from_crs(3857, 25833, always_xy=True)
    xs = [mx + (x / (w - 1) - .5) * meta['widthMeters'] / scale for x in range(w)]
    ys = [my + (.5 - y / (h - 1)) * meta['heightMeters'] / scale for y in range(h)]
    corners = [transform.transform(x, y) for x in [xs[0], xs[-1]] for y in [ys[0], ys[-1]]]
    bbox = [math.floor(min(x for x, _ in corners) / 50) * 50 - 100,
            math.floor(min(y for _, y in corners) / 50) * 50 - 100,
            math.ceil(max(x for x, _ in corners) / 50) * 50 + 100,
            math.ceil(max(y for _, y in corners) / 50) * 50 + 100]
    url = ENDPOINT + '?' + urllib.parse.urlencode(dict(
        SERVICE='WCS', VERSION='1.0.0', REQUEST='GetCoverage', COVERAGE='bathymetry50m',
        CRS='EPSG:25833', RESPONSE_CRS='EPSG:25833', BBOX=','.join(map(str, bbox)),
        RESX=50, RESY=50, FORMAT='AAIGRID', INTERPOLATION='nearest'))
    source = PACK / 'bathymetry-50m.asc'
    receipt = PACK / 'bathymetry-source.json'
    if args.offline:
        provenance = json.loads(receipt.read_text())
        if provenance['requestUrl'] != url:
            raise ValueError('Retained bathymetry does not cover this terrain configuration')
        raw = source.read_bytes()
        if hashlib.sha256(raw).hexdigest() != provenance['sha256']:
            raise ValueError('Retained bathymetry source checksum mismatch')
    else:
        with urllib.request.urlopen(url, timeout=90) as response:
            raw = response.read()
        read_grid(raw)  # Validate before replacing retained files.
        provenance = {'requestUrl': url, 'accessed': date.today().isoformat(),
                      'sha256': hashlib.sha256(raw).hexdigest(), 'crs': 'EPSG:25833',
                      'verticalDatum': 'Chart datum (sjokartnull); no tidal datum conversion',
                      'resolutionMeters': 50, 'resampling': 'nearest neighbour; no filters or infill'}
        source.write_bytes(raw)
        receipt.write_text(json.dumps(provenance, indent=2) + '\n')
    grid, depths = read_grid(raw)
    combined = array('f')
    counts = {'land': 0, 'bathymetry': 0, 'unknown': 0}
    for y in range(h):
        east, north = transform.transform(xs, [ys[y]] * w)
        for x in range(w):
            if land[y * w + x] > 0:
                combined.append(land[y * w + x]); counts['land'] += 1
                continue
            ix = math.floor((east[x] - grid['xllcorner']) / grid['cellsize'])
            iy = math.floor((grid['yllcorner'] + grid['nrows'] * grid['cellsize'] - north[x]) / grid['cellsize'])
            if not (0 <= ix < grid['ncols'] and 0 <= iy < grid['nrows']):
                raise ValueError('Bathymetry source does not cover terrain extent')
            depth = depths[iy * int(grid['ncols']) + ix]
            known = depth != grid['nodata_value']
            combined.append(depth if known else 0)
            counts['bathymetry' if known else 'unknown'] += 1
    meta.update(
        minElevation=round(min(combined), 2), maxElevation=round(max(combined), 2),
        bathymetry='Kartverket public 50 m seabed DTM; nearest-neighbour reprojection, no smoothing or generated infill. Zero marks missing coverage.',
        bathymetrySource=provenance, bathymetryResolutionMeters=50,
        bathymetryCoveragePercent=round(100 * counts['bathymetry'] / (counts['bathymetry'] + counts['unknown']), 2),
        coverageSamples=counts, zeroIsNoData=True,
        landHeightfield='/terrains/lofoten/land.f32',
        attributionShort='Terrain © Kartverket / Mapzen',
        verticalReference='Land: source DEM datum. Seabed: chart datum. Static sea at zero; no tide or vertical datum conversion.')
    if sys.byteorder != 'little':
        combined.byteswap()
    (PACK / 'elevation.f32').write_bytes(combined.tobytes())
    (PACK / 'metadata.json').write_text(json.dumps(meta, indent=2) + '\n')
    print(json.dumps({'coverage': counts, 'oceanCoveragePercent': meta['bathymetryCoveragePercent'],
                      'minElevation': meta['minElevation'], 'source': provenance}, indent=2))


if __name__ == '__main__':
    main()
