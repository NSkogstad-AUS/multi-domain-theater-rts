"""Build an offline, attributed terrain pack from public Mapzen Terrarium tiles.

Run: uv run --group terrain python tools/import_terrain.py
The application never contacts a terrain service at runtime.
"""
from array import array
from datetime import date
from concurrent.futures import ThreadPoolExecutor
import io
import json
import math
from pathlib import Path
import sys
import urllib.request

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ZOOM = 12
LAT, LON = 68.16, 14.43
COUNT = 8


def tile(latitude, longitude):
    n = 2**ZOOM
    return ((longitude+180)/360*n,
            (1-math.asinh(math.tan(math.radians(latitude)))/math.pi)/2*n)


def main():
    tx, ty = tile(LAT, LON)
    # Even alignment retains the same geographic extent as the original z11 pack.
    left, top = int(tx/2)*2-COUNT//2, int(ty/2)*2-COUNT//2
    size = COUNT*256
    image = Image.new("RGB", (size, size))
    urls = []

    def fetch(offset):
        x, y = offset
        url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{ZOOM}/{left+x}/{top+y}.png"
        with urllib.request.urlopen(url, timeout=45) as response:
            body = response.read()
        return x, y, url, Image.open(io.BytesIO(body)).convert("RGB")

    with ThreadPoolExecutor(max_workers=4) as pool:
        for x, y, url, part in pool.map(fetch, [(x,y) for y in range(COUNT) for x in range(COUNT)]):
            image.paste(part, (x*256,y*256))
            urls.append(url)
            print(f"Downloaded {x+1},{y+1}", flush=True)
    values = array('f', (r*256+g+b/256-32768 for r,g,b in image.get_flattened_data()))
    # Web Mercator tiles are square; local scale at the pack's centre.
    center_y = top+COUNT/2
    center_lat = math.degrees(math.atan(math.sinh(math.pi*(1-2*center_y/2**ZOOM))))
    center_lon = (left+COUNT/2)/2**ZOOM*360-180
    width = 2*math.pi*6378137*math.cos(math.radians(center_lat))/2**ZOOM*COUNT
    out = ROOT / "content/terrains/lofoten"
    out.mkdir(parents=True, exist_ok=True)
    if sys.byteorder != "little":
        values.byteswap()
    (out/"land.f32").write_bytes(values.tobytes())
    (out/"elevation.f32").write_bytes(values.tobytes())
    metadata = {
        "id":"lofoten", "name":"Lofoten archipelago", "width":size, "height":size,
        "widthMeters":round(width,3), "heightMeters":round(width,3),
        "center":{"latitude":center_lat,"longitude":center_lon},
        "heightfield":"/terrains/lofoten/elevation.f32", "encoding":"float32-little-endian",
        "minElevation":round(min(values),2), "maxElevation":round(max(values),2),
        "sampleSpacingMeters":round(width/(size-1),2),
        "source":"Mapzen Terrain Tiles, hosted on AWS; underlying source attribution in ATTRIBUTION.md",
        "sourceUrls":urls, "accessed":date.today().isoformat(),
        "bathymetry":"Source ocean elevations are coarse; cells near sea level are not navigation charts.",
        "projection":"Local equirectangular approximation of a Web Mercator tile mosaic; east/north/up, metres."
    }
    (out/"metadata.json").write_text(json.dumps(metadata,indent=2)+"\n")
    # Useful review artifact, not an application asset.
    review = Image.new('RGB', (size,size))
    review.putdata([(int(35+max(0,v)/1300*170),)*3 if v>0 else (12,31,40) for v in values])
    review.save('/private/tmp/lofoten-terrain-review.png')
    print(json.dumps({k:v for k,v in metadata.items() if k!='sourceUrls'},indent=2))


if __name__ == '__main__':
    main()
