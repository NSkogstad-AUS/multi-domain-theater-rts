"""Import public OSM building footprints, streets and airfield geometry.

uv run --group terrain python tools/import_map_structures.py
Taiwan (incl. Penghu, Kinmen, Matsu), Fujian, Zhejiang, Guangdong and Jiangxi come from
Geofabrik extracts, downloaded once with their .md5 into .terrain-import/osm-taiwan/
and clipped to the display circle; Japanese and Philippine sites use cached
Overpass queries. Downloads are cached with checksums. No invented footprints or runway headings.
Height tags are retained; untagged buildings use explicitly estimated massing.
The output derived database is ODbL, with full source receipts retained locally.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from import_taiwan import ROOT, geographic_position

OUT = ROOT/'content/terrains/taiwan-strait/structures'
CACHE = ROOT/'.terrain-import/osm-taiwan'
ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter']
ROAD = 'motorway|trunk|primary|secondary|tertiary|residential|unclassified|service'
AERO = 'runway|taxiway|apron|hangar|terminal'
SMALL = '--small' in sys.argv


def query_for(place):
    geo=place['geographic']; lat=geo['latitude']; lon=geo['longitude']
    city=place['kind']=='city'
    radius=5500 if city else 2600
    around=f'(around:{radius},{lat},{lon})'
    wide=f'(around:{8500 if city else 5500},{lat},{lon})'
    # Relations retain inner rings. Building parts retain min_height and levels.
    return (f'[out:json][timeout:90];('
            f'nwr["building"]{around};nwr["building:part"]{around};'
            f'way["highway"~"^({ROAD})$"]{wide};'
            f'nwr["aeroway"~"^({AERO})$"]{wide};'
            f'nwr["landuse"~"^(residential|commercial|industrial|retail)$"]{wide};'
            f');out tags geom;')


def acquire(place):
    name=place['name']; key=re.sub('[^a-z0-9]+','-',name.lower()).strip('-')
    cache_query=query_for(place)
    geo=place['geographic'];lat=geo['latitude'];lon=geo['longitude']
    query=(f'[out:json][timeout:45];(way[\"building\"](around:1000,{lat},{lon});way[\"aeroway\"~\"^({AERO})$\"](around:5500,{lat},{lon});way[\"landuse\"~\"^(industrial|commercial)$\"](around:2500,{lat},{lon}););out tags geom;') if SMALL else cache_query
    path=CACHE/(key+'.json.gz'); receipt_path=CACHE/(key+'.receipt.json')
    if path.exists() and receipt_path.exists():
        raw=gzip.decompress(path.read_bytes()); receipt=json.loads(receipt_path.read_text())
        if receipt.get('cacheQuery',receipt['query'])!=cache_query or hashlib.sha256(raw).hexdigest()!=receipt['sha256']: raise ValueError('OSM cache checksum/query mismatch')
    else:
        last=None
        for endpoint in ENDPOINTS:
            try:
                url=endpoint+'?'+urlencode({'data':query})
                with urlopen(Request(url,headers={'User-Agent':'TheaterMapImporter/1.0 (local regional visualization)'}),timeout=115) as response:
                    raw=response.read()
                data=json.loads(raw)
                if data.get('remark'): raise ValueError(data['remark'])
                receipt={'query':query,'cacheQuery':cache_query,'scope':'Aeroways within 5.5 km, building footprints within 1 km and industrial/commercial areas within 2.5 km' if SMALL else 'Central buildings and surrounding mapped roads, landuse and aeroways','endpoint':endpoint,'sourceUrl':url,'sha256':hashlib.sha256(raw).hexdigest(),
                         'acquiredUTC':datetime.now(timezone.utc).isoformat(),'osmTimestamp':data.get('osm3s',{}).get('timestamp_osm_base')}
                path.write_bytes(gzip.compress(raw,compresslevel=6,mtime=0));receipt_path.write_text(json.dumps(receipt,indent=2)+'\n')
                break
            except Exception as error:
                last=error;print(f'{name}: {endpoint}: {type(error).__name__}: {error}',flush=True)
                time.sleep(15)
        else: raise RuntimeError(f'Could not acquire {name}: {last}')
    data=json.loads(raw)
    print(f'{name}: {len(data["elements"]):,} mapped features',flush=True)
    return place,data,receipt


def joined_rings(members, role):
    pieces=[]
    for member in members:
        if member.get('type')!='way' or (member.get('role') or 'outer')!=role: continue
        coords=[(p['lon'],p['lat']) for p in member.get('geometry',[]) if 'lon' in p and 'lat' in p]
        if len(coords)>1: pieces.append(coords)
    rings=[]
    while pieces:
        ring=pieces.pop()
        while ring[0]!=ring[-1]:
            found=False
            for i,other in enumerate(pieces):
                if ring[-1]==other[0]: ring+=other[1:]
                elif ring[-1]==other[-1]: ring+=list(reversed(other[:-1]))
                elif ring[0]==other[-1]: ring=other[:-1]+ring
                elif ring[0]==other[0]: ring=list(reversed(other[1:]))+ring
                else: continue
                pieces.pop(i);found=True;break
            if not found: break
        if len(ring)>3 and ring[0]==ring[-1]: rings.append(ring[:-1])
    return rings


def contains(ring,point):
    x,y=point;inside=False
    for (ax,ay),(bx,by) in zip(ring,ring[1:]+ring[:1]):
        if (ay>y)!=(by>y) and x<(bx-ax)*(y-ay)/(by-ay)+ax: inside=not inside
    return inside


def measure(value):
    if not isinstance(value,str): return None
    match=re.fullmatch(r'\s*([0-9]+(?:\.[0-9]+)?)\s*(m|ft|feet|\')?\s*',value)
    if not match:return None
    result=float(match[1])*(.3048 if match[2] in ['ft','feet',"'"] else 1)
    return result if 0<=result<=1000 else None


def height(tags):
    direct=measure(tags.get('height'))
    if direct and direct>=1:return direct,'tagged'
    levels=measure(tags.get('building:levels'))
    if levels and levels<=160:return max(3,levels*3),'levels-estimate'
    return (6 if tags.get('building') in ['hangar','industrial','warehouse'] else 12),'default-estimate'


def simplify(points,tolerance):
    if len(points)<=2:return points
    ax,ay=points[0];bx,by=points[-1];length=(bx-ax)**2+(by-ay)**2
    distances=[]
    for x,y in points[1:-1]:
        t=max(0,min(1,((x-ax)*(bx-ax)+(y-ay)*(by-ay))/length)) if length else 0
        distances.append(math.hypot(x-ax-t*(bx-ax),y-ay-t*(by-ay)))
    largest=max(distances,default=0)
    if largest<=tolerance:return [points[0],points[-1]]
    i=distances.index(largest)+1
    return simplify(points[:i+1],tolerance)[:-1]+simplify(points[i:],tolerance)


def converted(elements,seen):
    # Multipolygon member ways are superseded by the relation including holes.
    relation_members={m['ref'] for e in elements if e['type']=='relation' and any(k in e.get('tags',{}) for k in ['building','building:part','aeroway','landuse']) for m in e.get('members',[]) if m.get('type')=='way'}
    features=[];statistics={'tagged':0,'levels-estimate':0,'default-estimate':0,'skipped':0}
    for element in elements:
        ident=f'{element["type"]}/{element["id"]}'
        if ident in seen or element['type']=='node' or (element['type']=='way' and element['id'] in relation_members):continue
        tags=element.get('tags',{})
        kind='building' if any(tags.get(k) not in [None,'no','demolished','construction'] for k in ['building','building:part']) else 'aeroway' if 'aeroway' in tags else 'road' if 'highway' in tags else 'urban'
        if tags.get('building') in ['construction','demolished'] or tags.get('demolished:building'):continue
        polygon=kind in ['building','urban'] or (kind=='aeroway' and (tags['aeroway'] in ['apron','hangar','terminal'] or tags.get('area')=='yes'))
        if element['type']=='relation':
            outers=joined_rings(element.get('members',[]),'outer');inners=joined_rings(element.get('members',[]),'inner')
            shapes=[(ring,[hole for hole in inners if contains(ring,hole[0])]) for ring in outers]
        else:
            points=[(p['lon'],p['lat']) for p in element.get('geometry',[]) if 'lon' in p and 'lat' in p]
            if polygon and (len(points)<4 or points[0]!=points[-1]):statistics['skipped']+=1;continue
            shapes=[(points[:-1] if polygon else points,[])]
        emitted=False
        for ring,holes in shapes:
            if len(ring)<(3 if polygon else 2):continue
            def project(points,closed):
                p=[geographic_position(lat,lon)[:2] for lon,lat in points]
                tolerance=.5 if kind=='building' else 2
                if closed:
                    p=simplify(p+[p[0]],tolerance)[:-1]
                else:p=simplify(p,tolerance)
                return [[round(x,1),round(y,1)] for x,y in p]
            ring=project(ring,polygon);holes=[project(h,True) for h in holes]
            if len(ring)<(3 if polygon else 2) or any(len(h)<3 for h in holes):continue
            h,method=height(tags) if kind=='building' else (0,'none')
            minimum=measure(tags.get('min_height'))
            if minimum is None:
                minimum=(measure(tags.get('building:min_level')) or 0)*3
            if minimum>=h and kind=='building':statistics['skipped']+=1;continue
            width=measure(tags.get('width'))
            if width is None:
                if kind=='aeroway':width={'runway':45,'taxiway':18}.get(tags.get('aeroway'),10)
                else:width={'motorway':22,'trunk':18,'primary':14,'secondary':11,'tertiary':9,'residential':6}.get(tags.get('highway'),4)
            features.append({'id':ident,'kind':kind,'subtype':tags.get('aeroway',tags.get('highway',tags.get('landuse',''))),
                             'name':tags.get('name:en',tags.get('name','')),'ring':ring,'holes':holes,'polygon':polygon,
                             'height':h,'minHeight':minimum,'heightSource':method,'width':width,'widthSource':'tagged' if 'width' in tags else 'estimate',
                             'part':bool(tags.get('building:part'))})
            if kind=='building':statistics[method]+=1
            emitted=True
        if emitted:seen.add(ident)
    return features,statistics


URBAN = {'residential','commercial','industrial','retail'}
CELL = 64000  # Bucket size; a multiple of the builder's 8 km detail tiles.


# Geofabrik extracts overlapping the 500 km display circle, including eastern Jiangxi.
REGIONS={'taiwan':('Taiwan','asia/taiwan'),'fujian':('Fujian','asia/china/fujian'),
         'zhejiang':('Zhejiang','asia/china/zhejiang'),'guangdong':('Guangdong','asia/china/guangdong'),
         'jiangxi':('Jiangxi','asia/china/jiangxi')}
RADIUS=500000


def extract(region):
    """Latest cached extract for a region, downloading it once if absent."""
    local=sorted(CACHE.glob(f'{region}-[0-9]*.osm.pbf'))
    if local:return local[-1]
    base='https://download.geofabrik.de/'+REGIONS[region][1]+f'/{region}-latest.osm.pbf'
    with urlopen(Request(base,headers={'User-Agent':'TheaterMapImporter/1.0'}),timeout=60) as response:
        name=response.url.rsplit('/',1)[1];path=CACHE/name;part=path.with_suffix('.part')
        with open(part,'wb') as out:
            while chunk:=response.read(1<<20):out.write(chunk)
    with urlopen(response.url+'.md5',timeout=60) as response:(CACHE/(name+'.md5')).write_bytes(response.read())
    part.rename(path);print(f'Downloaded {name}',flush=True)
    return path


def pbf_receipt(pbf,region):
    """Verify the extract against Geofabrik's published MD5; record SHA-256."""
    raw=pbf.read_bytes()
    md5=pbf.with_name(pbf.name+'.md5')
    if not md5.exists() or md5.read_text().split()[0]!=hashlib.md5(raw).hexdigest():
        raise ValueError(f'{pbf.name}: missing or mismatched Geofabrik .md5')
    return {'name':f'{REGIONS[region][0]} (Geofabrik OpenStreetMap extract)','sourceUrl':f'https://download.geofabrik.de/{REGIONS[region][1]}/{pbf.name}',
            'md5':hashlib.md5(raw).hexdigest(),'sha256':hashlib.sha256(raw).hexdigest(),
            'acquiredUTC':datetime.fromtimestamp(pbf.stat().st_mtime,timezone.utc).isoformat(),
            'scope':'All mapped buildings, building parts, streets, urban land use and aeroways in the extract within the 500 km display circle'}


def pbf_elements(pbf):
    """Yield Overpass-shaped elements so one converter serves both sources."""
    import osmium
    fp=(osmium.FileProcessor(str(pbf)).with_locations().with_areas()
        .with_filter(osmium.filter.KeyFilter('building','building:part','highway','aeroway','landuse')))
    road=re.compile(f'^({ROAD})$')
    def geometry(nodes):return [{'lon':n.lon,'lat':n.lat} for n in nodes if n.location.valid()]
    for obj in fp:
        if obj.is_area():
            t=obj.tags
            if not ('building' in t or 'building:part' in t or t.get('landuse') in URBAN
                    or t.get('aeroway') in ('apron','hangar','terminal') or (t.get('aeroway') in ('runway','taxiway') and t.get('area')=='yes')):continue
            tags=dict(t)
            if obj.from_way():
                for outer in obj.outer_rings():
                    yield {'type':'way','id':obj.orig_id(),'tags':tags,'geometry':geometry(outer)}
            else:
                members=[]
                for outer in obj.outer_rings():
                    members.append({'type':'way','ref':0,'role':'outer','geometry':geometry(outer)})
                    members+=[{'type':'way','ref':0,'role':'inner','geometry':geometry(i)} for i in obj.inner_rings(outer)]
                yield {'type':'relation','id':obj.orig_id(),'tags':tags,'members':members}
        elif obj.is_way():
            t=obj.tags
            if road.match(t.get('highway','')) or t.get('aeroway') in ('runway','taxiway'):
                yield {'type':'way','id':obj.id,'tags':dict(t),'geometry':geometry(obj.nodes)}


def pieces(feature,limit=2000):
    """Split long lines so each piece fits a quantized 8 km detail tile."""
    if feature['polygon'] or len(feature['ring'])<3:yield feature;return
    ring=feature['ring'];start=0;length=0
    for i in range(1,len(ring)):
        length+=math.dist(ring[i-1],ring[i])
        if length>=limit and i<len(ring)-1:
            yield {**feature,'ring':ring[start:i+1]};start=i;length=0
    yield {**feature,'ring':ring[start:]}


class Buckets:
    """Stream features to 64 km cell files, keeping memory bounded."""
    def __init__(self,folder):
        self.folder=folder;folder.mkdir(parents=True,exist_ok=True)
        for old in folder.glob('cell-*.ndjson'):old.unlink()
        self.files={};self.covered=set()
    def add(self,feature):
        r=feature['ring']
        # Provinces extend past the display circle; keep only what can be seen.
        if math.hypot(sum(p[0] for p in r)/len(r),sum(p[1] for p in r)/len(r))>RADIUS:return 0
        for part in pieces(feature):
            r=part['ring'];x=sum(p[0] for p in r)/len(r);y=sum(p[1] for p in r)/len(r)
            key=f'{math.floor(x/CELL)}_{math.floor(y/CELL)}'
            if key not in self.files:self.files[key]=open(self.folder/f'cell-{key}.ndjson','a')
            self.files[key].write(json.dumps(part,separators=(',',':'))+'\n')
            self.covered.add((round(x/2000),round(y/2000)))
        if len(self.files)>200:self.close()
        return 1
    def close(self):
        for f in self.files.values():f.close()
        self.files={}


# Mapped facility boundaries highlighted when a site label is hovered or selected.
SITE_CLASSES={'airbase':{'airfield'},'airport':{'airfield'},'port':{'port'},'naval-base':{'naval','military'}}


def boundary_class(tags):
    if tags.get('aeroway')=='aerodrome' or tags.get('military')=='airfield':return 'airfield'
    if tags.get('military')=='naval_base':return 'naval'
    if tags.get('landuse') in ('port','harbour') or tags.get('industrial')=='port' or tags.get('harbour')=='yes' or tags.get('seamark:type')=='harbour':return 'port'
    if tags.get('landuse')=='military':return 'military'
    return None


def ring_area(r):return abs(sum(a[0]*b[1]-b[0]*a[1] for a,b in zip(r,r[1:]+r[:1])))/2


def port_land(tags):
    """Mapped port-facing parcels, never a radius-expanded port boundary."""
    if tags.get('natural')=='water' or tags.get('water'):return False
    if tags.get('man_made') in ('pier','quay','breakwater'):return True
    if tags.get('landuse') in ('port','harbour') or tags.get('industrial')=='port':return True
    if tags.get('landuse')!='industrial':return False
    name=' '.join(tags.get(k,'') for k in ('name','name:en')).lower()
    # An unnamed mapped waterfront yard is usable; a named unrelated factory,
    # industrial park, power plant, etc. must not silently become port estate.
    return (not name.strip() and not tags.get('industrial') and not tags.get('power')) or any(
        term in name for term in ('container','terminal','cargo','碼頭','貨櫃','港埠'))


def port_footprint(primary, candidates):
    """Union the basin with mapped adjoining port parcels; retain source IDs.

    A 30 m adjacency tolerance bridges map seams / quay-side service roads.
    Only original polygons are included, never the tolerance buffer itself.
    No recursive proximity growth into surrounding industrial/city parcels.
    """
    from shapely import set_precision
    from shapely.geometry import Polygon
    from shapely.ops import unary_union
    def geometry(polygons):
        return unary_union([Polygon(p[0],p[1:]).buffer(0) for p in polygons])
    basin=geometry(primary['polygons'])
    parts=[basin];sources=[{'osm':primary['osm'],'tags':primary['tags']}]
    seen={primary['osm']}
    for candidate in candidates:
        if candidate['osm'] in seen or not port_land(candidate['tags']):continue
        land=geometry(candidate['polygons'])
        if land.is_empty or basin.distance(land)>30:continue
        parts.append(land);seen.add(candidate['osm'])
        sources.append({'osm':candidate['osm'],'tags':candidate['tags']})
    # Snap topologically before serialization: independently rounding vertices
    # can turn near-touching quay edges into self-intersecting rings.
    merged=set_precision(unary_union(parts).simplify(1,preserve_topology=True),.1)
    polygons=[merged] if merged.geom_type=='Polygon' else list(merged.geoms)
    return {**primary,'scope':'mapped-port-footprint','sources':sources,
            'polygons':[[[[round(x,1),round(y,1)] for x,y in ring.coords[:-1]]
                         for ring in [p.exterior,*p.interiors]] for p in polygons if p.geom_type=='Polygon']}


def published_port_footprint(primary, definition, coastlines):
    """Published port estate on mapped land, plus the mapped inner basin.

    Offshore administrative waters are deliberately kept out of the visual
    facility footprint. No parcel-name/proximity heuristic defines this estate.
    """
    from pyproj import Transformer
    from shapely import set_precision
    from shapely.geometry import Polygon,LineString,box
    from shapely.ops import polygonize,unary_union
    project=Transformer.from_crs(definition['crs'],4326,always_xy=True)
    def point(p):
        lon,lat=project.transform(*p);return geographic_position(lat,lon)[:2]
    region=Polygon([point(definition['points'][key]) for key in definition['ring']])
    if not region.is_valid:raise ValueError('Invalid published port boundary')
    west,south,east,north=region.bounds;frame=box(west-2000,south-2000,east+2000,north+2000)
    segments=[];ids=[]
    for ident,coords in coastlines:
        line=LineString(coords)
        if not frame.intersects(line):continue
        clipped=line.intersection(frame)
        if clipped.is_empty:continue
        ids.append(ident)
        # Retain OSM coastline direction: land is on the left.
        for a,b in zip(coords,coords[1:]):
            segment=LineString([a,b])
            if frame.intersects(segment):segments.append(segment)
    if not segments:raise ValueError('No mapped coast for published port boundary')
    land=[]
    for polygon in polygonize(unary_union([frame.boundary,*[s.intersection(frame) for s in segments]])):
        sample=polygon.representative_point()
        nearest=min(segments,key=lambda s:s.distance(sample))
        a,b=nearest.coords
        if (b[0]-a[0])*(sample.y-a[1])-(b[1]-a[1])*(sample.x-a[0])>0:land.append(polygon)
    basin=unary_union([Polygon(p[0],p[1:]).buffer(0) for p in primary['polygons']])
    footprint=set_precision(unary_union([unary_union(land).intersection(region),basin]).simplify(1,preserve_topology=True),.1)
    parts=[footprint] if footprint.geom_type=='Polygon' else list(footprint.geoms)
    return {**primary,'scope':'published-port-land-and-mapped-basin',
            'boundarySource':{k:definition[k] for k in ('sourceUrl','sourceName','boundaryNote','crs')},
            'sources':[{'osm':primary['osm'],'tags':primary['tags']},*({'osm':ident,'tags':{'natural':'coastline'}} for ident in sorted(set(ids)))],
            'polygons':[[[[round(x,1),round(y,1)] for x,y in r.coords[:-1]] for r in [p.exterior,*p.interiors]] for p in parts if p.geom_type=='Polygon']}


def site_boundaries(pbfs,places):
    """Pick, per site, the mapped boundary containing (or nearest to) its point."""
    import osmium
    sites=[p for p in places if p['kind'] in SITE_CLASSES]
    found={p['name']:[] for p in sites}
    port_parcels=[]
    definitions={p['name']:p for p in json.loads((ROOT/'content/references/port-boundaries.json').read_text())['ports']}
    coastlines=[]
    for pbf in pbfs:
        fp=(osmium.FileProcessor(str(pbf)).with_locations().with_areas()
            .with_filter(osmium.filter.KeyFilter('aeroway','military','landuse','industrial','harbour','seamark:type','man_made','natural')))
        for obj in fp:
            if obj.is_way() and obj.tags.get('natural')=='coastline':
                coords=[geographic_position(n.lat,n.lon)[:2] for n in obj.nodes if n.location.valid()]
                if len(coords)>1:coastlines.append((f'way/{obj.id}',coords))
                continue
            if not obj.is_area():continue
            cls=boundary_class(obj.tags)
            land=port_land(obj.tags)
            if not cls and not land:continue
            def ring(nodes):return [geographic_position(n.lat,n.lon)[:2] for n in nodes if n.location.valid()]
            # Each polygon: outer ring then its holes (basins, excluded parcels).
            polygons=[[ring(outer)]+[ring(i) for i in obj.inner_rings(outer)] for outer in obj.outer_rings()]
            polygons=[[r for r in poly if len(r)>3] for poly in polygons if len(poly[0])>3]
            rings=[poly[0] for poly in polygons]
            if not rings:continue
            xs=[x for r in rings for x,_ in r];ys=[y for r in rings for _,y in r]
            ident=f'{"way" if obj.from_way() else "relation"}/{obj.orig_id()}'
            tags={k:v for k,v in dict(obj.tags).items() if k in ('name','name:en','aeroway','military','landuse','industrial','harbour','iata','icao','natural','water','man_made','power')}
            if land and any(p['kind']=='port' and min(xs)-20000<=p['position'][0]<=max(xs)+20000 and min(ys)-20000<=p['position'][1]<=max(ys)+20000 for p in sites):
                port_parcels.append({'osm':ident,'tags':tags,'polygons':polygons})
            area=sum(ring_area(p[0])-sum(ring_area(h) for h in p[1:]) for p in polygons)
            for place in sites:
                x,y=place['position'][:2]
                # Port reference points sit at harbour entrances, offshore.
                reach=6000 if place['kind']=='port' else 3000
                if cls not in SITE_CLASSES[place['kind']] or not (min(xs)-reach<=x<=max(xs)+reach and min(ys)-reach<=y<=max(ys)+reach):continue
                inside=any(contains(p[0],(x,y)) and not any(contains(h,(x,y)) for h in p[1:]) for p in polygons)
                distance=0 if inside else min(math.dist(p,(x,y)) for r in rings for p in r)
                if distance>reach:continue
                found[place['name']].append((not inside,distance,-area,ident,tags,polygons))
    result=[]
    for place in sites:
        if not found[place['name']]:continue
        # Prefer a boundary containing the point; then the largest (the whole facility).
        _,_,_,ident,tags,polygons=min(found[place['name']],key=lambda c:c[:3])
        if place['kind']=='port':
            primary={'name':place['name'],'kind':'port','osm':ident,'tags':tags,'polygons':polygons}
            if place['name'] in definitions:result.append(published_port_footprint(primary,definitions[place['name']],coastlines))
            else:result.append(port_footprint(primary,port_parcels))
            continue
        def compact(r):return [[round(x,1),round(y,1)] for x,y in simplify(r+[r[0]],5)[:-1]]
        polygons=[[compact(r) for r in poly] for poly in polygons]
        polygons=[[r for r in poly if len(r)>=3] for poly in polygons if len(poly[0])>=3]
        result.append({'name':place['name'],'kind':place['kind'],'osm':ident,
                       'tags':{k:v for k,v in tags.items() if k in ('name','name:en','aeroway','military','landuse','industrial','harbour','iata','icao')},
                       'polygons':polygons})
    return result


def write_sites(pbfs,places):
    sites=site_boundaries(pbfs,places)
    (OUT/'sites.json').write_text(json.dumps({'version':1,'attribution':'© OpenStreetMap contributors','license':'ODbL-1.0',
        'note':'Reference facility footprints. Published port-region land boundaries are clipped to mapped coastline where available, plus mapped inner basins. Other facilities use OSM mapped footprints; unmapped parcels may be absent. Source dates and scope are retained per facility.','sites':sites},separators=(',',':')))
    missing=[p['name'] for p in places if p['kind'] in SITE_CLASSES and p['name'] not in {s['name'] for s in sites}]
    print(f'Site boundaries: {len(sites)} mapped; none found for: {", ".join(missing) or "-"}',flush=True)


def main():
    CACHE.mkdir(parents=True,exist_ok=True);OUT.mkdir(parents=True,exist_ok=True)
    scenario=json.loads((ROOT/'content/scenarios/taiwan-strait.json').read_text())
    places=[p for p in scenario['labels'] if p.get('kind') in ['city','airbase','naval-base','airport','port']]
    places.sort(key=lambda p:(p['kind']!='city',p['name']!='Taipei'))
    if '--sites-only' in sys.argv:
        write_sites([extract(r) for r in REGIONS],places);return
    buckets=Buckets(CACHE/'build');seen=set();areas=[];receipts=[];failures=[]
    pbfs=[]
    for region in REGIONS:
        try:pbf=extract(region)
        except Exception as error:failures.append(f'{region} extract: {error}');continue
        pbfs.append(pbf);receipt=pbf_receipt(pbf,region);receipts.append(receipt)
        statistics={'tagged':0,'levels-estimate':0,'default-estimate':0,'skipped':0};count=0
        for element in pbf_elements(pbf):
            features,stats=converted([element],seen)
            for k,v in stats.items():statistics[k]+=v
            for f in features:count+=buckets.add(f)
            if count and count%250000==0:print(f'{region}: {count:,} features',flush=True)
        print(f'{region}: {count:,} features in view',flush=True)
        areas.append({'name':receipt['name'],'kind':'region','origin':[0,0],'features':count,'statistics':statistics})
    # Overpass covers sites outside the extract; skip places the extract already maps.
    def mapped(place):
        x,y=place['position'][:2];cx,cy=round(x/2000),round(y/2000)
        # Ports sit at harbour entrances, so look ~6 km around the reference point.
        return any((cx+i,cy+j) in buckets.covered for i in range(-3,4) for j in range(-3,4))
    remote=[p for p in places if not mapped(p)]
    def fetch_one(place):
        try:return acquire(place)
        except Exception as error:failures.append(str(error));return None
    with ThreadPoolExecutor(max_workers=1 if SMALL else 2) as pool:results=[r for r in pool.map(fetch_one,remote) if r]
    if not results and not pbfs:raise RuntimeError('No map areas could be acquired: '+'; '.join(failures))
    # Build what is cached; rerunning fetches only the missing areas.
    for failure in failures:print('MISSING (rerun to retry):',failure,file=sys.stderr)
    for place,data,receipt in results:
        features,statistics=converted(data['elements'],seen)
        for f in features:buckets.add(f)
        areas.append({'name':place['name'],'kind':place['kind'],'origin':place['position'][:2],'features':len(features),'statistics':statistics})
        receipts.append({'name':place['name'],**receipt})
    buckets.close()
    (buckets.folder/'areas.json').write_text(json.dumps({'areas':areas}))
    (OUT/'sources.json').write_text(json.dumps({'provider':'OpenStreetMap contributors','license':'ODbL-1.0',
        'licenseUrl':'https://www.openstreetmap.org/copyright','exports':receipts,'missing':failures},indent=2)+'\n')
    write_sites(pbfs,places)
    subprocess.run(['node','--max-old-space-size=8192',str(ROOT/'tools/build_map_structures.mjs'),str(buckets.folder)],check=True,cwd=ROOT)
    if failures:sys.exit(1)


if __name__=='__main__':main()
