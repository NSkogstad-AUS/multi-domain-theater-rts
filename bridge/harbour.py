"""Validate the native harbour extension while retaining the Python content API.
The retained C++ runner has no harbour navigation system.
"""
import math


def _number(v,low,high):
    if isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) or not low<=v<=high:raise ValueError('Invalid harbour numeric reference')
    return v


def _inside(ring,p):
    x,y=p;inside=False
    for a,b in zip(ring,ring[1:]+ring[:1]):
        if (a[1]>y)!=(b[1]>y) and x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]:inside=not inside
    return inside


def _point_distance(p,a,b):
    dx=b[0]-a[0];dy=b[1]-a[1];length=dx*dx+dy*dy
    t=max(0,min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)) if length else 0
    return (p[0]-a[0]-dx*t)**2+(p[1]-a[1]-dy*t)**2


def _distance(a,b,c,d):
    def cross(a,b,c):return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
    if (cross(a,b,c)>0)!=(cross(a,b,d)>0) and (cross(c,d,a)>0)!=(cross(c,d,b)>0):return 0
    return min(_point_distance(a,c,d),_point_distance(b,c,d),_point_distance(c,a,b),_point_distance(d,a,b))


def validate_harbour(scenario,definitions,terrain):
    if 'harbour' not in scenario:return
    spec=scenario['harbour']
    if not isinstance(spec,dict) or spec.get('navigationMode')!='mapped-water-exercise':raise ValueError('Harbour navigation must be an explicit mapped-water exercise')
    def text(value,limit=120):
        if not isinstance(value,str) or not 1<=len(value)<=limit:raise ValueError('Invalid harbour text')
    def url(value):
        text(value,2000)
        if not value.startswith('https://'):raise ValueError('Invalid harbour reference URL')
    for key in ['id','name','vesselId']:text(spec.get(key))
    text(spec.get('notice'),2000);text(spec.get('attribution'),300);url(spec.get('sourceUrl'))
    berth=spec.get('berth');entrance=spec.get('entrance')
    if not isinstance(berth,dict) or not isinstance(entrance,dict):raise ValueError('Harbour reference data is required')
    text(berth.get('id'));text(berth.get('name'));url(berth.get('sourceUrl'));url(entrance.get('sourceUrl'))
    _number(berth.get('heading'),0,360);depth=_number(berth.get('publishedDepthMeters'),1,50)
    _number(entrance.get('publishedDepthMeters'),1,50);_number(entrance.get('publishedWidthMeters'),1,2000)
    speed=_number(spec.get('speedMetersPerSecond'),.25,5);_number(spec.get('dwellSeconds'),1,300)
    bounds=spec.get('bounds')
    if not isinstance(bounds,list) or len(bounds)!=4:raise ValueError('Invalid harbour bounds')
    for v in bounds:_number(v,-1e7,1e7)
    if not 0<bounds[2]-bounds[0]<=20000 or not 0<bounds[3]-bounds[1]<=20000:raise ValueError('Harbour bounds exceed local exercise budget')
    def rings(polygon):
        if not isinstance(polygon,list) or not 1<=len(polygon)<=32:raise ValueError('Invalid harbour rings')
        for ring in polygon:
            if not isinstance(ring,list) or not 3<=len(ring)<=2048:raise ValueError('Invalid harbour shoreline ring')
            for p in ring:
                if not isinstance(p,list) or len(p)!=2:raise ValueError('Invalid mapped harbour point')
                _number(p[0],bounds[0]-.1,bounds[2]+.1);_number(p[1],bounds[1]-.1,bounds[3]+.1)
                if abs(p[0])>terrain.metadata['widthMeters']/2 or abs(p[1])>terrain.metadata['heightMeters']/2:raise ValueError('Harbour geometry outside terrain')
    water=spec.get('water')
    if not isinstance(water,list) or not 1<=len(water)<=32:raise ValueError('Invalid harbour water polygons')
    for polygon in water:rings(polygon)
    if sum(len(r) for p in water for r in p)>4096:raise ValueError('Harbour shoreline exceeds vertex budget')
    structures=spec.get('structures')
    if not isinstance(structures,list) or len(structures)>200:raise ValueError('Harbour structure budget exceeded')
    for structure in structures:
        if not isinstance(structure,dict) or structure.get('kind') not in ['pier','breakwater','quay']:raise ValueError('Invalid mapped harbour structure')
        text(structure.get('id'));text(structure.get('name'),200);_number(structure.get('heightMeters'),0,20);rings(structure.get('rings'))
    route=spec.get('inboundRoute')
    if not isinstance(route,list) or not 2<=len(route)<=128:raise ValueError('Harbour approach needs 2 to 128 points')
    def contains(p):return any(_inside(poly[0],p) and not any(_inside(r,p) for r in poly[1:]) for poly in water)
    for p in route+[berth.get('position')]:
        if not isinstance(p,list) or len(p)!=3 or p[2]!=0:raise ValueError('Harbour route must use surface positions')
        _number(p[0],bounds[0],bounds[2]);_number(p[1],bounds[1],bounds[3])
        if not contains(p[:2]):raise ValueError('Harbour route must stay in mapped surface water')
    length=0
    for a,b in zip(route,route[1:]):
        length+=math.dist(a[:2],b[:2])
        for polygon in water:
            for ring in polygon:
                for c,d in zip(ring,ring[1:]+ring[:1]):
                    if _distance(a,b,c,d)<14.9**2:raise ValueError('Harbour route crosses or approaches mapped shore too closely')
    if length>20000:raise ValueError('Harbour route exceeds local exercise budget')
    asset=next((a for a in scenario['assets'] if a['id']==spec['vesselId']),None)
    if asset is None:raise ValueError('Harbour vessel is missing')
    definition=definitions[asset['type']]
    if definition['domain']!='surface' or definition['clearance']>depth or definition['maxSpeed']<speed:raise ValueError('Vessel exceeds harbour exercise reference limits')
    if math.hypot(*definition['dimensions'][:2])/2>12:raise ValueError('Harbour exercise lane supports hulls up to 24 m diagonal')
    if math.dist(asset['position'][:2],route[0][:2])>=.5 or math.dist(berth['position'][:2],route[-1][:2])>=.5:raise ValueError('Harbour route must connect the approach vessel and exercise berth')
