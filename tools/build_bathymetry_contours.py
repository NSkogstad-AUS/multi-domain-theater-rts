"""Stitch cartographic depth contours from the unchanged finest terrain tiles.

uv run --group terrain python tools/build_bathymetry_contours.py
No smoothing of heights, inferred depths, or changes to the simulation grid.
"""
from pathlib import Path
import json
import math

import contourpy
import numpy as np
from shapely.geometry import LineString

import height_tiles

ROOT=Path(__file__).resolve().parents[1]
PACK=ROOT/'content/terrains/taiwan-strait'
# The Taiwan Strait's shallow banks and channels need intervals below 100 m.
# These are isolines of the retained NOAA grid, not additional depth samples.
SHALLOW_LEVELS = [-10, -20, -30, -50, -75, -100, -150, -200, -300]


def main():
    manifest=json.loads((PACK/'detail/manifest.json').read_text())
    n=manifest['segments'];count=2**manifest['maxLevel'];size=n*count+1
    heights=np.empty((size,size),dtype=np.float32)
    folder=PACK/'detail'/manifest['revision']/str(manifest['maxLevel'])
    for y in range(count):
        for x in range(count):
            heights[y*n:y*n+n+1,x*n:x*n+n+1]=height_tiles.read(folder/f'{x}-{y}{height_tiles.SUFFIX}', manifest)
    width=manifest['widthMeters'];height=manifest['heightMeters']
    x=np.linspace(-width/2,width/2,size);north=np.linspace(height/2,-height/2,size)
    generator=contourpy.contour_generator(x=x,y=north,z=heights,line_type='Separate',corner_mask=False)
    tolerance=manifest['sampleSpacingMeters']/4
    paths=[]
    levels=sorted(set(SHALLOW_LEVELS + [level for level in manifest['contourLevels'] if level < 0]))
    for level in levels:
        if level>=0:continue
        for points in generator.lines(level):
            line=LineString(points)
            if line.length<manifest['sampleSpacingMeters']*2:continue
            line=line.simplify(tolerance,preserve_topology=True)
            if len(line.coords)<2:continue
            west,south,east,north=line.bounds
            paths.append({'level':level,'span':round(math.hypot(east-west,north-south)),
                          'points':[[round(a),round(b)] for a,b in line.coords]})
    result={'version':1,'sourceRevision':manifest['revision'],'sourceSpacingMeters':manifest['sampleSpacingMeters'],
            'levels':levels,'sourceUrl':'https://www.ncei.noaa.gov/products/etopo-global-relief-model',
            'simplificationMeters':tolerance,'note':'ETOPO depth isolines, stitched across tile boundaries. Cartographic simplification only; source heights are unchanged.',
            'paths':paths}
    out=PACK/'bathymetry-contours.json';out.write_text(json.dumps(result,separators=(',',':')))
    print(f'{len(paths)} continuous paths, {sum(len(p["points"]) for p in paths)} vertices; {out.stat().st_size} bytes')


if __name__=='__main__':main()
