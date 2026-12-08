"""Content discovery and validation. JSON packs are the simulator's extension API."""
from array import array
from datetime import datetime
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import sys

ROOT=Path(__file__).resolve().parents[1]
CONTENT=ROOT/'content'
DOMAINS={'air','surface','subsurface','ground'}


def finite(value, label, low=-1e9, high=1e9):
    if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or not low<=value<=high:
        raise ValueError(f'{label} must be a finite number from {low} to {high}.')
    return value


def validate_contours(metadata):
    if 'contourLevels' in metadata:
        levels=metadata['contourLevels']
        if not isinstance(levels,list) or not 1<=len(levels)<=32: raise ValueError('Use 1 to 32 contour levels')
        previous=-12001
        for value in levels:
            value=finite(value,'contour level',-12000,20000)
            if value<=previous: raise ValueError('Contour levels must be ascending and unique')
            previous=value
    if 'zeroIsNoData' in metadata and not isinstance(metadata['zeroIsNoData'],bool): raise ValueError('zeroIsNoData must be true or false')


class TerrainPack:
    def __init__(self, folder):
        self.metadata=json.loads((folder/'metadata.json').read_text())
        m=self.metadata
        validate_contours(m)
        for key in ['name','source','bathymetry']:
            if not isinstance(m.get(key),str): raise ValueError(f'Terrain {key} must be text')
        if 'attributionShort' in m and not isinstance(m['attributionShort'],str): raise ValueError('Terrain attribution must be text')
        if 'zeroIsNoData' in m and not isinstance(m['zeroIsNoData'],bool): raise ValueError('zeroIsNoData must be true or false')
        if 'bathymetryResolutionMeters' in m: finite(m['bathymetryResolutionMeters'],'bathymetryResolutionMeters',.01,1e7)
        if 'bathymetryCoveragePercent' in m: finite(m['bathymetryCoveragePercent'],'bathymetryCoveragePercent',0,100)
        if 'landDetailSpacingMeters' in m: finite(m['landDetailSpacingMeters'],'landDetailSpacingMeters',.01,1e7)
        if 'detailManifest' in m:
            if m['detailManifest']!=f'/terrains/{folder.name}/detail/manifest.json': raise ValueError('Detail manifest must reference its local terrain pack')
            detail=json.loads((folder/'detail/manifest.json').read_text())
            validate_contours(detail)
            if any(detail.get(k)!=m.get(k) for k in ['contourLevels','zeroIsNoData']): raise ValueError('Detail terrain semantics mismatch')
            revision=m.get('detailRevision','')
            if not isinstance(revision,str) or not re.fullmatch(r'[a-f0-9]{16}',revision): raise ValueError('Invalid detail terrain revision')
            if detail.get('version')!=2 or detail.get('revision')!=revision: raise ValueError('Detail terrain revision mismatch')
            if type(detail.get('segments')) is not int or not 8<=detail['segments']<=256: raise ValueError('Invalid detail tile dimensions')
            if type(detail.get('maxLevel')) is not int or not 0<=detail['maxLevel']<=8: raise ValueError('Invalid detail terrain levels')
            if any(detail.get(k)!=m.get(k) for k in ['widthMeters','heightMeters']): raise ValueError('Detail terrain extent mismatch')
            if detail.get('tileRoot')!=f'/terrains/{folder.name}/detail/{revision}': raise ValueError('Invalid detail terrain tile path')
            for key in ['minElevation','maxElevation']: finite(detail.get(key),f'detail.{key}',-12000,20000)
            # Tiles store Int16 multiples of heightStep (tools/height_tiles.py).
            step=finite(detail.get('heightStep'),'detail.heightStep',1e-3,10)
            if max(-detail['minElevation'],detail['maxElevation'])/step>32767: raise ValueError('Detail heights exceed the Int16 range at heightStep')
            try: root=gzip.decompress((folder/'detail'/revision/'0/0-0.h16.gz').read_bytes())
            except (OSError,EOFError) as error: raise ValueError('Invalid detail root tile') from error
            if len(root)!=(detail['segments']+1)**2*2: raise ValueError('Invalid detail root tile')
        if m.get('id')!=folder.name: raise ValueError('Terrain ID must match its folder')
        for key in ['width','height']:
            if type(m.get(key)) is not int or not 2<=m[key]<=2048: raise ValueError('Terrain dimensions must be integers from 2 to 2048')
        for key in ['widthMeters','heightMeters','sampleSpacingMeters']:
            finite(m.get(key),key,.01,1e7)
        for key in ['latitude','longitude']: finite(m.get('center',{}).get(key),key,-180,180)
        if m.get('heightfield')!=f'/terrains/{folder.name}/elevation.f32': raise ValueError('Terrain heightfield must reference its local pack')
        self.file=folder/'elevation.f32'
        raw=self.file.read_bytes()
        self.values=array('f'); self.values.frombytes(raw)
        if sys.byteorder!='little': self.values.byteswap()
        if len(self.values)!=self.metadata['width']*self.metadata['height']:
            raise ValueError(f'Invalid heightfield length: {folder.name}')
        if any(not math.isfinite(v) for v in self.values): raise ValueError('Heightfield contains non-finite values')
        self.metadata['revision']=hashlib.sha256(raw+json.dumps(m,sort_keys=True).encode()).hexdigest()[:16]

    def sample(self, east, north):
        m=self.metadata
        x=max(0,min(m['width']-1,(east/m['widthMeters']+.5)*(m['width']-1)))
        y=max(0,min(m['height']-1,(.5-north/m['heightMeters'])*(m['height']-1)))
        ix,iy=int(x),int(y); nx,ny=min(ix+1,m['width']-1),min(iy+1,m['height']-1)
        fx,fy=x-ix,y-iy; w=m['width']; v=self.values
        if m.get('zeroIsNoData') and any(v[i]==0 for i in [iy*w+ix,iy*w+nx,ny*w+ix,ny*w+nx]): return 0
        return (1-fy)*((1-fx)*v[iy*w+ix]+fx*v[iy*w+nx])+fy*((1-fx)*v[ny*w+ix]+fx*v[ny*w+nx])


class Catalog:
    def __init__(self, root=CONTENT):
        self.definitions={}
        for path in sorted((root/'assets').glob('*.json')):
            d=json.loads(path.read_text())
            d.setdefault('climbRate',0)
            if not re.fullmatch(r'[a-z0-9-]{1,64}',d.get('id','')): raise ValueError('Invalid platform type ID')
            for key in ['name','description']:
                if not isinstance(d.get(key),str) or not 1<=len(d[key])<=500: raise ValueError(f'{key} is required in platform definitions')
            dims=d.get('dimensions')
            if not isinstance(dims,list) or len(dims)!=3: raise ValueError('dimensions must be [length, width, height]')
            for v in dims: finite(v,'platform dimension',.1,1000)
            finite(d.get('sensorRange'),'sensorRange',0,200000)
            if d['id'] in self.definitions: raise ValueError('Duplicate asset definition ID')
            if d['domain'] not in DOMAINS: raise ValueError('Unknown domain')
            for key in ['maxSpeed','cruiseSpeed','acceleration','turnRate','climbRate','clearance','endurance']:
                finite(d[key],f'{d["id"]}.{key}',0,1e7)
            if d['endurance']<=0 or d['acceleration']<=0: raise ValueError('Endurance and acceleration must be positive')
            self.definitions[d['id']]=d
        if len(json.dumps(self.definitions))>200000: raise ValueError('Platform library exceeds 200 KB transport budget')
        self.terrains={p.name:TerrainPack(p) for p in (root/'terrains').iterdir() if p.is_dir()}
        self.scenarios={};self.listed=[]
        # Archived scenarios stay loadable by id (tests, imports) but are not listed.
        for folder in ['scenarios','scenarios-archive']:
            for path in sorted((root/folder).glob('*.json')):
                scenario=self.validate_scenario(json.loads(path.read_text()))
                if scenario['id'] in self.scenarios: raise ValueError('Duplicate scenario ID')
                self.scenarios[scenario['id']]=scenario
                if folder=='scenarios': self.listed.append(scenario['id'])

    def validate_asset(self, asset, terrain):
        if not isinstance(asset,dict): raise ValueError('Asset must be an object')
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}',asset.get('id','')): raise ValueError('Asset ID must use 1–64 letters, digits, underscores or hyphens')
        if not isinstance(asset.get('name'),str) or not 1<=len(asset['name'])<=64: raise ValueError('Asset name is required (maximum 64 characters)')
        if asset.get('type') not in self.definitions: raise ValueError('Unknown asset type')
        if asset.get('team','blue') not in {'blue','red','neutral'}: raise ValueError('Unknown affiliation')
        definition=self.definitions[asset['type']]
        finite(asset.get('speed',definition['cruiseSpeed']),'speed',0,definition['maxSpeed'])
        finite(asset.get('heading',0),'heading',0,360)
        route=asset.get('route',[])
        if not isinstance(route,list) or len(route)>500: raise ValueError('Route must contain at most 500 waypoints')
        for p in [asset.get('position'),*route]:
            if not isinstance(p,list) or len(p)!=3: raise ValueError('Positions must be [east, north, altitude] in metres')
            finite(p[0],'east',-terrain.metadata['widthMeters']/2,terrain.metadata['widthMeters']/2)
            finite(p[1],'north',-terrain.metadata['heightMeters']/2,terrain.metadata['heightMeters']/2)
            finite(p[2],'altitude',-2000,20000)
        if not isinstance(asset.get('loop',True),bool): raise ValueError('loop must be true or false')
        floor=terrain.sample(*asset['position'][:2])
        if definition['domain']=='ground' and (floor<0 or (floor==0 and terrain.metadata.get('zeroIsNoData'))): raise ValueError(f'{asset["name"]}: ground asset must start on known land')
        if definition['domain'] in {'surface','subsurface'} and floor>-definition['clearance']-(5 if definition['domain']=='subsurface' else 0):
            raise ValueError(f'{asset["name"]}: choose water deeper than the platform clearance')
        return asset

    def validate_scenario(self, scenario):
        if not isinstance(scenario,dict) or scenario.get('schemaVersion')!=1: raise ValueError('Scenario schemaVersion must be 1')
        if len(json.dumps(scenario,allow_nan=False))>400000: raise ValueError('Scenario exceeds 400 KB content budget')
        if not re.fullmatch(r'[a-z0-9-]{1,64}',scenario.get('id','')): raise ValueError('Invalid scenario ID')
        if not isinstance(scenario.get('name'),str) or not 1<=len(scenario['name'])<=100: raise ValueError('Scenario name is required')
        if scenario.get('terrain') not in self.terrains: raise ValueError('Unknown terrain pack')
        stamp=scenario.get('startTimeUTC','2026-06-01T06:00:00Z')
        try:
            parsed=datetime.fromisoformat(stamp.replace('Z','+00:00'))
            if parsed.tzinfo is None: raise ValueError('Missing timezone')
        except (ValueError,TypeError,AttributeError): raise ValueError('startTimeUTC must be a valid ISO 8601 time with timezone')
        for key in ['subtitle','description']:
            if key in scenario and (not isinstance(scenario[key],str) or len(scenario[key])>2000): raise ValueError(f'{key} must be text under 2000 characters')
        if 'view' in scenario:
            if not isinstance(scenario['view'],dict) or any(k not in ['bathymetry','contours'] or not isinstance(v,bool) for k,v in scenario['view'].items()): raise ValueError('Invalid scenario view option')
        if 'camera' in scenario:
            camera_limit=max(200000,max(self.terrains[scenario['terrain']].metadata[k] for k in ['widthMeters','heightMeters'])*4)
            camera=scenario['camera']
            if not isinstance(camera,dict): raise ValueError('camera must have position and target vectors')
            for key in ['position','target']:
                p=camera.get(key)
                if not isinstance(p,list) or len(p)!=3: raise ValueError(f'camera.{key} must have three coordinates')
                for v in p: finite(v,f'camera.{key}',-camera_limit,camera_limit)
            if camera['position']==camera['target']: raise ValueError('Camera position and target must differ')
        for key in ['labels','features']:
            annotation_limit=max(200000,max(self.terrains[scenario['terrain']].metadata[k] for k in ['widthMeters','heightMeters'])/2)
            items=scenario.get(key,[])
            if not isinstance(items,list) or len(items)>100: raise ValueError(f'{key} must be an array of at most 100 entries')
            for item in items:
                if not isinstance(item,dict) or not isinstance(item.get('name'),str) or not 1<=len(item['name'])<=100: raise ValueError(f'{key} entries require a name')
                if key=='labels':
                    if 'kind' in item and item['kind'] not in ['airbase','naval-base','airport','port','city','island']: raise ValueError('Invalid reference location kind')
                    for field in ['sourceName','description']:
                        if field in item and (not isinstance(item[field],str) or len(item[field])>2000): raise ValueError('Invalid reference text')
                    if 'sourceUrl' in item and (not isinstance(item['sourceUrl'],str) or len(item['sourceUrl'])>2000 or not item['sourceUrl'].startswith(('https://','http://'))): raise ValueError('Source URL must use HTTP or HTTPS')
                    if 'geographic' in item:
                        geo=item['geographic']
                        if not isinstance(geo,dict): raise ValueError('Invalid reference coordinate')
                        lat=finite(geo.get('latitude'),'reference latitude',-90,90)
                        lon=finite(geo.get('longitude'),'reference longitude',-180,180)
                        center=self.terrains[scenario['terrain']].metadata['center']
                        expected=[(lon-center['longitude'])*111320*math.cos(math.radians(center['latitude'])),(lat-center['latitude'])*111320]
                        if not isinstance(item.get('position'),list) or len(item['position'])!=3 or any(not isinstance(item['position'][i],(int,float)) or abs(item['position'][i]-expected[i])>1 for i in range(2)): raise ValueError('Reference coordinate does not match its geographic position')
                points=[item.get('position')] if key=='labels' else item.get('points')
                if not isinstance(points,list) or len(points)>500: raise ValueError('Invalid annotation points')
                for point in points:
                    if not isinstance(point,list) or len(point)!=3: raise ValueError('Annotation points must have three coordinates')
                    for v in point: finite(v,'annotation coordinate',-annotation_limit,annotation_limit)
        assets=scenario.get('assets')
        if not isinstance(assets,list) or len(assets)>250: raise ValueError('Scenarios support up to 250 assets')
        ids=set()
        if sum(len(a.get('route',[])) for a in assets if isinstance(a,dict))>4000: raise ValueError('Maximum 4000 waypoints per scenario')
        for asset in assets:
            self.validate_asset(asset,self.terrains[scenario['terrain']])
            if asset['id'] in ids: raise ValueError('Duplicate asset ID')
            ids.add(asset['id'])
        from bridge.harbour import validate_harbour
        validate_harbour(scenario,self.definitions,self.terrains[scenario['terrain']])
        return scenario

    def configuration(self, scenario):
        scenario=self.validate_scenario(scenario)
        terrain=self.terrains[scenario['terrain']]
        return {'action':'load','scenario':scenario,'definitions':self.definitions,
                'terrain':{**terrain.metadata,'file':str(terrain.file)}}

    def summaries(self):
        return [{'id':s['id'],'name':s['name'],'subtitle':s.get('subtitle',''),
                 'description':s.get('description',''),'assetCount':len(s['assets'])} for s in map(self.scenarios.get,self.listed)]
