"""Depth-chart paths must remain continuous and tied to unchanged source heights."""
import importlib.util
import json
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))

@unittest.skipUnless(importlib.util.find_spec('numpy'),'Terrain authoring extra required')
class BathymetryContourTests(unittest.TestCase):
    def test_paths_are_stitched_globally_and_follow_source_elevations(self):
        import numpy as np
        pack=ROOT/'content/terrains/taiwan-strait'
        manifest=json.loads((pack/'detail/manifest.json').read_text())
        data=json.loads((pack/'bathymetry-contours.json').read_text())
        self.assertEqual(data['sourceRevision'],manifest['revision'])
        self.assertLessEqual(data['simplificationMeters'],manifest['sampleSpacingMeters']/2)
        n=manifest['segments'];count=2**manifest['maxLevel'];size=n*count+1
        heights=np.empty((size,size),dtype=np.float32)
        for y in range(count):
            for x in range(count):
                import height_tiles
                path=pack/'detail'/manifest['revision']/str(manifest['maxLevel'])/f'{x}-{y}{height_tiles.SUFFIX}'
                heights[y*n:y*n+n+1,x*n:x*n+n+1]=height_tiles.read(path,manifest)
        for path in data['paths']:
            self.assertIn(path['level'],manifest['contourLevels']);self.assertLess(path['level'],0)
            a,b=path['points'][0],path['points'][-1]
            if a!=b:
                for x,y in (a,b):
                    self.assertTrue(abs(abs(x)-manifest['widthMeters']/2)<=1 or abs(abs(y)-manifest['heightMeters']/2)<=1,
                                    'An open path may end at the source boundary, never at an internal tile seam')
        for path in data['paths'][::max(1,len(data['paths'])//100)]:
            x,y=path['points'][0]
            column=(x/manifest['widthMeters']+.5)*(size-1)
            row=(.5-y/manifest['heightMeters'])*(size-1)
            col=min(size-2,max(0,int(column)));r=min(size-2,max(0,int(row)))
            dx=column-col;dy=row-r;v=heights[r:r+2,col:col+2].astype(float)
            sample=(v[0,0]*(1-dx)+v[0,1]*dx)*(1-dy)+(v[1,0]*(1-dx)+v[1,1]*dx)*dy
            tolerance=max(2,float(np.ptp(v))/manifest['sampleSpacingMeters']*2)
            self.assertLessEqual(abs(sample-path['level']),tolerance)

if __name__=='__main__':unittest.main()
