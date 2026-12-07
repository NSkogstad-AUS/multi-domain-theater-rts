"""Import named settlements and public facility references across the theater.

uv run --group terrain python tools/import_regional_places.py
Uses MD5-verified regional OSM extracts and the retained public OurAirports CSV.
This display catalogue is separate from scenario annotations and exercise units.
"""
import csv
import hashlib
import json
import math
from pathlib import Path
import re
import sys
from collections import Counter
from datetime import datetime,timezone

import osmium
from shapely.geometry import Polygon
from shapely import set_precision
from shapely.ops import unary_union

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(Path(__file__).resolve().parent))
from bridge.content import Catalog
from tools.import_taiwan import ROOT,geographic_position
from tools.import_map_structures import REGIONS,extract,pbf_receipt,port_land,port_footprint

PACK=ROOT/'content/terrains/taiwan-strait'
SETTLEMENTS={'city','town','village','hamlet','suburb'}


def classify(tags):
    if tags.get('disused')=='yes' or tags.get('abandoned')=='yes' or tags.get('access')=='demolished':return None
    if tags.get('place') in SETTLEMENTS:return tags['place']
    military=tags.get('military')
    if military=='airfield':return 'airbase'
    if military=='naval_base':return 'naval-base'
    if tags.get('aeroway')=='aerodrome':return 'airbase' if tags.get('landuse')=='military' else 'airport'
    if tags.get('aeroway')=='heliport':return 'heliport'
    if military in ('barracks','base','training_area','academy') or tags.get('landuse')=='military':
        if military not in ('checkpoint','bunker','obstacle'):return 'military-site'
    if tags.get('landuse') in ('port','harbour') or tags.get('industrial')=='port' or tags.get('harbour')=='yes' or tags.get('seamark:type')=='harbour':return 'port'
    return None


def compact_footprint(polygons):
    shape=set_precision(unary_union([Polygon(p[0],p[1:]).buffer(0) for p in polygons]).simplify(1,preserve_topology=True),.1)
    parts=[shape] if shape.geom_type=='Polygon' else list(shape.geoms)
    return [[[[round(x,1),round(y,1)] for x,y in ring.coords[:-1]] for ring in [p.exterior,*p.interiors]] for p in parts if p.geom_type=='Polygon' and not p.is_empty]


def main():
    terrain=Catalog().terrains['taiwan-strait'];records=[];outlines=[];parcels=[];sources=[];seen=set()
    for region in REGIONS:
        pbf=extract(region);sources.append(pbf_receipt(pbf,region));before=len(records)
        fp=(osmium.FileProcessor(str(pbf)).with_locations().with_areas()
            .with_filter(osmium.filter.KeyFilter('place','aeroway','military','landuse','industrial','harbour','seamark:type','man_made')))
        for obj in fp:
            if not obj.is_node() and not obj.is_area():continue
            tags=dict(obj.tags);kind=classify(tags);name=tags.get('name:en') or tags.get('int_name') or tags.get('name')
            candidate=port_land(tags) and obj.is_area()
            if not candidate and (not kind or not name):continue
            ident=f'{"node" if obj.is_node() else "way" if obj.from_way() else "relation"}/{obj.id if obj.is_node() else obj.orig_id()}'
            if ident in seen:continue
            seen.add(ident);polygons=[]
            if obj.is_node():
                if not obj.location.valid():continue
                lon,lat=obj.lon,obj.lat
                east,north=geographic_position(lat,lon)[:2]
            else:
                def ring(nodes):return [geographic_position(n.lat,n.lon)[:2] for n in nodes if n.location.valid()]
                polygons=[[ring(o),*[ring(h) for h in obj.inner_rings(o)]] for o in obj.outer_rings()]
                polygons=[p for p in polygons if all(len(r)>=4 for r in p)]
                if not polygons:continue
                shape=unary_union([Polygon(p[0],p[1:]).buffer(0) for p in polygons])
                if shape.is_empty:continue
                point=shape.representative_point();east,north=point.x,point.y
                lat=23.8+north/111320;lon=120.35+east/(111320*math.cos(math.radians(23.8)))
            if math.hypot(east,north)>500000:continue
            keep_tags={k:v for k,v in tags.items() if k in ('name','name:en','aeroway','military','landuse','industrial','harbour','natural','water','man_made','power')}
            if candidate:parcels.append({'osm':ident,'tags':keep_tags,'polygons':polygons})
            if not kind or not name:continue
            if kind in SETTLEMENTS and not obj.is_node():continue
            population=int(re.sub('[^0-9]','',tags.get('population','')) or '0')
            records.append([f'osm:{ident}',kind,name[:160],round(lat,7),round(lon,7),round(max(0,terrain.sample(east,north)),1),population,tags.get('name','') if tags.get('name')!=name else ''])
            if polygons and kind not in SETTLEMENTS:
                item={'id':f'osm:{ident}','name':name[:160],'kind':kind,'osm':ident,'tags':keep_tags,'polygons':polygons}
                outlines.append(item)
        print(f'{region}: {len(records)-before:,} named map references',flush=True)
    parcel_bounds=[]
    for p in parcels:
        points=[v for poly in p['polygons'] for v in poly[0]]
        parcel_bounds.append((min(x for x,y in points),min(y for x,y in points),max(x for x,y in points),max(y for x,y in points),p))
    for i,item in enumerate(outlines):
        if item['kind']=='port':
            points=[v for poly in item['polygons'] for v in poly[0]]
            west=min(x for x,y in points)-30;south=min(y for x,y in points)-30;east=max(x for x,y in points)+30;north=max(y for x,y in points)+30
            nearby=[p for a,b,c,d,p in parcel_bounds if a<=east and c>=west and b<=north and d>=south]
            outlines[i]=port_footprint(item,nearby)
        else:
            item['polygons']=compact_footprint(item['polygons'])
    airport_file=ROOT/'.terrain-import/osm-taiwan/ourairports.csv'
    raw=airport_file.read_bytes()
    sources.append({'name':'OurAirports public-domain airport data','sourceUrl':'https://davidmegginson.github.io/ourairports-data/airports.csv',
                    'sha256':hashlib.sha256(raw).hexdigest(),'license':'Public domain','acquiredUTC':datetime.fromtimestamp(airport_file.stat().st_mtime,timezone.utc).isoformat()})
    for row in csv.DictReader(raw.decode('utf-8-sig').splitlines()):
        if row['iso_country'] not in ('CN','TW') or row['type'] in ('closed','balloonport','seaplane_base'):continue
        lat,lon=float(row['latitude_deg']),float(row['longitude_deg']);east,north=geographic_position(lat,lon)[:2]
        if math.hypot(east,north)>500000:continue
        name=row['name'];kind='airbase' if re.search(r'air\s*base|army|military|naval air',name,re.I) else 'heliport' if row['type']=='heliport' else 'airport'
        records.append([f'airport:{row["ident"]}',kind,name,lat,lon,round(max(0,terrain.sample(east,north)),1),0,''])
    records.sort(key=lambda r:(r[0].startswith('airport:'),r[1],r[2],r[0]))
    data={'version':1,'attribution':'© OpenStreetMap contributors; OurAirports','license':'ODbL-1.0 for the OSM-derived catalogue; OurAirports source data is public domain',
          'scope':'Named mapped settlements and public facility references within the 500 km theater radius. Mapping may be incomplete; military labels do not establish current use, deployments or readiness.',
          'columns':['id','kind','name','latitude','longitude','altitude','population','localName'],'records':records}
    (PACK/'places.json').write_text(json.dumps(data,ensure_ascii=False,separators=(',',':')))
    (PACK/'places-sources.json').write_text(json.dumps({'sources':sources,'counts':dict(Counter(r[1] for r in records))},indent=2,ensure_ascii=False)+'\n')
    path=PACK/'structures/sites.json';existing=json.loads(path.read_text())
    # Preserve hand-curated and published facility footprints, replace only this import's entries.
    existing['sites']=[s for s in existing['sites'] if not s.get('id','').startswith('osm:')]+outlines
    path.write_text(json.dumps(existing,separators=(',',':'),ensure_ascii=False))
    print(f'{len(records):,} references, {len(outlines):,} mapped facility footprints; {dict(Counter(r[1] for r in records))}',flush=True)


if __name__=='__main__':main()
