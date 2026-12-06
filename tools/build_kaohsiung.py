"""Build a mapped Kaohsiung harbour exercise without synthesizing seabed depths.

uv run --group terrain python tools/build_kaohsiung.py
Footprints and shorelines come from the retained OSM/Geofabrik Taiwan extract.
The approach, mooring point and timing are fictional exercise instructions.
"""
from pathlib import Path
import hashlib
import heapq
import json
import math
import sys

import osmium
from shapely.geometry import LineString, Point, Polygon, box, mapping
from shapely.ops import nearest_points, polygonize, unary_union

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from tools.import_taiwan import geographic_position
from bridge.content import Catalog

CACHE=ROOT/'.terrain-import/harbours'
SOURCE=CACHE/'kaohsiung-osm.json'


def acquire():
    CACHE.mkdir(parents=True,exist_ok=True)
    if SOURCE.exists():
        data=json.loads(SOURCE.read_text())
        pbf=ROOT/'.terrain-import/osm-taiwan'/data['pbf']
        if not pbf.exists():raise ValueError(f"Retain the original {data['pbf']} extract to rebuild this cached harbour source")
        return data,pbf
    from tools.import_map_structures import extract
    pbf=extract('taiwan')
    fp=osmium.FileProcessor(str(pbf)).with_locations().with_areas().with_filter(osmium.filter.KeyFilter('man_made','natural','waterway','water','seamark:type','harbour','industrial'))
    items=[]
    def coords(nodes):return [[n.lon,n.lat] for n in nodes if n.location.valid()]
    def near(ring):return any(120.235<x<120.32 and 22.585<y<22.65 for x,y in ring)
    for obj in fp:
        tags=dict(obj.tags)
        if obj.is_way():
            ring=coords(obj.nodes)
            if near(ring) and (tags.get('natural')=='coastline' or tags.get('man_made') in ['pier','breakwater','quay'] or tags.get('waterway')=='dock'):
                items.append({'type':'way','id':obj.id,'tags':tags,'rings':[ring]})
        elif obj.is_area() and (tags.get('natural')=='water' or tags.get('man_made') in ['pier','breakwater','quay'] or tags.get('waterway')=='dock'):
            for outer in obj.outer_rings():
                ring=coords(outer)
                if near(ring):items.append({'type':'way' if obj.from_way() else 'relation','id':obj.orig_id(),'tags':tags,'rings':[ring,*[coords(h) for h in obj.inner_rings(outer)]]})
    data={'pbf':pbf.name,'items':items};SOURCE.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
    return data,pbf


def xy(lon,lat):return geographic_position(lat,lon)[:2]
def polygons(geometry):
    if geometry.geom_type=='Polygon':return [geometry]
    return [p for p in geometry.geoms if p.geom_type=='Polygon']
def rings(polygon):
    return [[[round(x,2),round(y,2)] for x,y in r.coords[:-1]] for r in [polygon.exterior,*polygon.interiors]]


def connect(area,start,end):
    """Shortest visible path inside an already inset mapped water polygon."""
    sight=area.buffer(.05)
    if sight.covers(LineString([start,end])):return [start,end]
    vertices=[start,end]
    for p in polygons(area):
        for ring in [p.exterior,*p.interiors]:vertices.extend(list(ring.coords[:-1]))
    # A visibility graph routes around the mapped quays; it does not infer depths.
    paths={0:[0]};costs={0:0};queue=[(0,0)]
    while queue:
        cost,index=heapq.heappop(queue)
        if cost>costs[index]:continue
        if index==1:return [vertices[i] for i in paths[index]]
        for j,p in enumerate(vertices):
            if j==index:continue
            candidate=cost+math.dist(vertices[index],p)
            if candidate>=costs.get(j,float('inf')):continue
            if sight.covers(LineString([vertices[index],p])):
                costs[j]=candidate;paths[j]=paths[index]+[j];heapq.heappush(queue,(candidate,j))
    raise ValueError('No route through mapped harbour water')


def main():
    source,pbf=acquire()
    west,south=xy(120.244,22.605);east,north=xy(120.288,22.631)
    bounds=box(west,south,east,north)
    coast=[];known=[];structures=[];seen=set()
    for item in source['items']:
        tag=item['tags'];r=[[xy(lon,lat) for lon,lat in ring] for ring in item['rings']]
        if tag.get('natural')=='coastline' and len(r[0])>=2:coast.append(LineString(r[0]).intersection(bounds))
        if tag.get('water')=='sea' and len(r[0])>=4:
            p=Polygon(r[0],r[1:]).buffer(0).intersection(bounds)
            if not p.is_empty:known.append(p)
        if tag.get('man_made') not in ['pier','breakwater','quay']:continue
        key=f"{item['type']}/{item['id']}"
        if key in seen:continue
        seen.add(key);closed=len(r[0])>3 and r[0][0]==r[0][-1]
        p=Polygon(r[0],r[1:]).buffer(0) if closed else LineString(r[0]).buffer(2,cap_style=2,join_style=2)
        p=p.intersection(bounds)
        for part in polygons(p):
            if part.area<2:continue
            structures.append({'id':key,'kind':tag['man_made'],'name':tag.get('name:en',tag.get('name','Mapped '+tag['man_made'])),
                               'rings':rings(part.simplify(.5,preserve_topology=True)),'heightMeters':2,
                               'heightSource':'display-estimate','footprintSource':'mapped-polygon' if closed else 'mapped-line-buffer-4m-estimate'})
    start=xy(120.248,22.6172)
    water_parts=list(polygonize(unary_union([*coast,bounds.boundary])))
    ocean=next(p for p in water_parts if p.covers(Point(start)))
    water=unary_union([ocean,*known]).intersection(bounds)
    if structures:
        water=water.difference(unary_union([Polygon(s['rings'][0],s['rings'][1:]) for s in structures]))
    water=unary_union([p for p in polygons(water) if p.area>=1]).simplify(.5,preserve_topology=True)
    usable=water.buffer(-20,join_style=2).simplify(.25,preserve_topology=True)
    usable=next(p for p in polygons(usable) if p.covers(Point(start)))
    # Published Fisherman's Wharf point identifies the Wharf 2 area. The actual
    # mooring point is authored in adjacent mapped water, not claimed as surveyed.
    wharf=xy(120.27694,22.61889)
    berth=list(nearest_points(usable,Point(wharf))[0].coords)[0]
    gates=[start,xy(120.2570,22.6185),xy(120.2635,22.6170),xy(120.270,22.6175),berth]
    gates=[tuple(nearest_points(usable,Point(p))[0].coords[0]) for p in gates]
    route=[]
    for a,b in zip(gates,gates[1:]):route+=connect(usable,a,b)[:-1]
    route.append(gates[-1]);route=[[round(x,2),round(y,2),0] for x,y in route]
    # Ensure the simplified route and the vessel's hull stay clear of shore.
    for a,b in zip(route,route[1:]):
        if not water.buffer(-15).covers(LineString([a[:2],b[:2]])):raise ValueError('Exercise lane too close to mapped shoreline')
    shoreline=water.boundary;near=nearest_points(shoreline,Point(berth))[0]
    along=shoreline.interpolate(max(0,shoreline.project(near)-5));ahead=shoreline.interpolate(shoreline.project(near)+5)
    heading=math.degrees(math.atan2(ahead.x-along.x,ahead.y-along.y))%360
    harbour={'id':'kaohsiung-north','name':'Kaohsiung · North Harbour','vesselId':'H-001',
             'navigationMode':'mapped-water-exercise','speedMetersPerSecond':3,'dwellSeconds':20,
             'berth':{'id':'exercise-berth-2','name':'Exercise berth · Wharf 2 area','position':route[-1],'heading':round(heading,2),
                      'publishedDepthMeters':8.5,'sourceUrl':'https://kh.twport.com.tw/en/port/Articles?a=919'},
             'entrance':{'name':'First (north) entrance','publishedDepthMeters':12.5,'publishedWidthMeters':98,
                         'sourceUrl':'https://kh.twport.com.tw/en/port/Articles?a=922'},
             'inboundRoute':route,'water':[rings(p) for p in polygons(water)],'structures':structures,
             'bounds':[west,south,east,north],
             'notice':'Fictional docking exercise on mapped surface water. The regional DEM cannot resolve this harbour; seabed, draft clearance and live port restrictions are unverified. Published entrance and berth depths are reference facts, not a bathymetric model or approved route.',
             'attribution':'© OpenStreetMap contributors · ODbL','sourceUrl':'https://www.openstreetmap.org/way/534086819'}
    asset={'id':'H-001','name':'HARBOUR 01','type':'harbour-launch','team':'neutral','position':route[0], 'route':[],'heading':90,'loop':False}
    labels=[{'name':name,'kind':'port','position':position,'geographic':{'latitude':23.8+position[1]/111320,'longitude':120.35+position[0]/(111320*math.cos(math.radians(23.8)))},
             'sourceUrl':url,'sourceName':'Mapped harbour reference','description':description} for name,position,url,description in [
                 ('North harbour entrance',[*xy(120.2569444,22.6169444),0],'https://kh.twport.com.tw/en/port/Articles?a=918','Published port reference point; the exercise lane is authored separately.'),
                 ('Exercise berth · Wharf 2 area',route[-1],'https://kh.twport.com.tw/en/port/Articles?a=919','Authored mooring point beside mapped quay geometry; 8.5 m is the published Wharf 2 reference depth, not a measured sounding at this point.')]]
    target=[sum(p[0] for p in route)/len(route),0,-sum(p[1] for p in route)/len(route)]
    scenario={'schemaVersion':1,'id':'kaohsiung-harbour','name':'Kaohsiung Harbour','subtitle':'North entrance · arrival, berth and departure',
              'description':'A fictional harbour-launch round trip through mapped Kaohsiung surface water. Start arrival, hold at the exercise berth near Wharf 2, then depart; Run round trip automates the sequence. Published port depths are reference information. The regional seabed is unresolved here; this is a constrained 2D exercise lane, not depth-validated navigation.',
              'terrain':'taiwan-strait','startTimeUTC':'2026-06-01T06:00:00Z','assets':[asset],
              'view':{'bathymetry':False,'contours':True},'camera':{'position':[target[0]+1600,4300,target[2]+3600],'target':target},
              'labels':labels,'features':[],'harbour':harbour}
    out=ROOT/'content/scenarios/kaohsiung-harbour.json';out.write_text(json.dumps(scenario,ensure_ascii=False,indent=2)+'\n')
    receipt={'provider':'OpenStreetMap contributors / Geofabrik','sourceUrl':f'https://download.geofabrik.de/asia/taiwan/{pbf.name}',
             'pbfSha256':hashlib.sha256(pbf.read_bytes()).hexdigest(),'derivedSourceSha256':hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
             'derivedSource':str(SOURCE.relative_to(ROOT)),'waterMethod':'Clipped mapped coastlines polygonized from an offshore water seed, unioned with mapped sea water; mapped pier and breakwater footprints excluded.',
             'geometryLicense':'ODbL-1.0','licenseUrl':'https://www.openstreetmap.org/copyright',
             'exerciseRoute':'Authored approach, 20 m shoreline inset, exercise berth and dwell time; not an official fairway or navigational clearance.',
             'referenceSources':['https://kh.twport.com.tw/en/port/Articles?a=919','https://kh.twport.com.tw/en/port/Articles?a=922','https://en.wikipedia.org/wiki/Kaohsiung_Fisherman%27s_Wharf']}
    (ROOT/'content/references/kaohsiung-harbour-source.json').write_text(json.dumps(receipt,indent=2)+'\n')
    print(f'Wrote {len(structures)} mapped structures, {sum(len(r) for p in harbour["water"] for r in p)} shoreline vertices, {len(route)} route points; {round(LineString([p[:2] for p in route]).length)} m inbound')


if __name__=='__main__':main()
