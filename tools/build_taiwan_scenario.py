"""Build the regional exercise from retained public reference coordinates.

Run after import_taiwan.py. Reference sites are annotations, never simulated
forces. All exercise assets, routes, affiliations and timings are fictional.
"""
import json
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge.content import Catalog
from tools.import_taiwan import ROOT, geographic_position


def build():
    catalog = Catalog(ROOT / 'content')
    terrain = catalog.terrains['taiwan-strait']
    airports = {r['ident']: r for r in json.loads((ROOT/'content/references/taiwan-airports.json').read_text())['records']}
    geography = json.loads((ROOT/'content/references/taiwan-geography.json').read_text())['places']
    labels = []

    def place(name, kind, lat, lon, source, source_name, description):
        position = geographic_position(lat, lon)
        if math.hypot(*position[:2]) > 500_000:
            raise ValueError(f'{name} outside displayed theater')
        position[2] = max(0, terrain.sample(*position[:2]))
        labels.append(dict(name=name, kind=kind, position=position,
                           geographic=dict(latitude=lat, longitude=lon),
                           sourceUrl=source, sourceName=source_name, description=description))

    for ident, name in [
        ('RCPO','Hsinchu Air Base'), ('RCMQ','Ching Chuan Kang Air Base'),
        ('RCKU','Chiayi Air Base'), ('RCNN','Tainan Air Base'),
        ('RCAY','Gangshan Air Force Base'), ('RCDC','Pingtung Air Base'),
        ('RCQS','Chihhang Air Base'), ('RCYU','Hualien Air Base'),
        ('RCQC','Magong Air Base'), ('CN-0149','Fuzhou Air Base'),
        ('CN-0152','Huian Air Base'), ('CN-0158','Longtian Air Base'),
        ('CN-0183','Zhangzhou Longxi Airfield'),
    ]:
        row = airports[ident]
        place(name, 'airbase', float(row['latitude_deg']), float(row['longitude_deg']),
              f'https://ourairports.com/airports/{ident}/', 'OurAirports · public aerodrome reference',
              'Published airfield reference point. Some facilities share civilian operations. The marker does not describe boundaries, readiness or deployments.')
    place('Zuoying Naval Base', 'naval-base', 22.70444, 120.28,
          'https://en.wikipedia.org/wiki/Zuoying_Naval_Base', 'Published naval-base reference',
          'Reference point for the naval-base area; not a surveyed boundary or a representation of forces present.')
    for ident in ['RCTP','ZSAM','ZSFZ','RCBS','RCFG','RCMT','ROYN','ROIG','RPUO']:
        row = airports[ident]
        place(row['name'], 'airport', float(row['latitude_deg']), float(row['longitude_deg']),
              f'https://ourairports.com/airports/{ident}/', 'OurAirports · public-domain aerodrome data',
              'Published airport reference point; not a runway or facility boundary.')
    for name, lat, lon, url in [
        ('Keelung Port',25+9/60+10.1/3600,121+45/60+22.8/3600,'https://kl.twport.com.tw/en/port/Articles?a=1211'),
        ('Taichung Port',24+17/60+40.3/3600,120+29/60+27.3/3600,'https://tc.twport.com.tw/en/about/Articles?a=758'),
        ('Kaohsiung Port · first entrance',22+37/60+1/3600,120+15/60+25/3600,'https://kh.twport.com.tw/en/port/Articles?a=918'),
        ('Suao Commercial Port',24+35/60+40/3600,121+52/60+32/3600,'https://kl.twport.com.tw/fapi/AttFile?id=13309&l=2&type=AttFile'),
    ]:
        place(name, 'port', lat, lon, url, 'Taiwan International Ports Corporation',
              'Published commercial-port reference coordinate. No port geometry is inferred from this point.')
    for title in ['Taiwan','Penghu','Kinmen','Matsu Islands','Green Island, Taiwan','Yonaguni','Ishigaki Island','Batanes',
                  'Taipei','Taichung','Kaohsiung','Fuzhou','Xiamen','Quanzhou']:
        geo = geography[title]
        kind = 'city' if title in ['Taipei','Taichung','Kaohsiung','Fuzhou','Xiamen','Quanzhou'] else 'island'
        place(title.replace(', Taiwan',''), kind, geo['lat'], geo['lon'],
              'https://en.wikipedia.org/wiki/'+title.replace(' ','_'), 'Published geographic reference',
              'Geographic label point; island and city shapes come from the NOAA relief model.')
    row = airports['RCLY']
    place('Lanyu / Orchid Island', 'island', float(row['latitude_deg']), float(row['longitude_deg']),
          'https://ourairports.com/airports/RCLY/', 'OurAirports · Lanyu airport reference',
          'Island label uses the published Lanyu airport coordinate.')
    # Pratas lies just beyond the circular display; do not draw a false island.
    assets = []
    def unit(ident, name, kind, team, points):
        positions = [geographic_position(*point) for point in points]
        assets.append(dict(id=ident,name=name,type=kind,team=team,position=positions[0],route=positions[1:]+positions[:1],loop=True))
    unit('A-201','EAST PATROL','patrol-aircraft','blue',[(24.7,122.4,6000),(22.1,122.4,6000),(22.1,123.,6000),(24.7,123.,6000)])
    unit('A-202','COAST PATROL','patrol-aircraft','red',[(25.3,118.7,6500),(26.,119.,6500),(25.7,119.5,6500)])
    unit('A-203','STRAIT OBSERVER','recon-uav','neutral',[(23.5,119.5,4500),(24.,119.7,4500),(24.3,119.3,4500)])
    unit('S-201','EAST WATCH','patrol-frigate','blue',[(23.8,122.2,0),(24.6,122.2,0),(24.6,122.7,0),(23.8,122.7,0)])
    unit('S-202','STRAIT WATCH','patrol-frigate','red',[(24.3,119.4,0),(24.9,119.5,0),(24.7,119.8,0)])
    unit('S-203','SURVEY SUPPORT','support-vessel','neutral',[(21.5,120.7,0),(21.3,121.5,0),(21.,121.2,0)])
    unit('U-201','EAST SURVEY','survey-uuv','neutral',[(23.,122.,-150),(23.1,122.,-150),(23.1,122.1,-150),(23.,122.1,-150)])
    p = geographic_position(24.1,121.1)
    assets.append(dict(id='G-201', name='FIELD OBSERVER', type='field-station',team='blue',position=p,route=[],loop=False))
    scenario = dict(schemaVersion=1,id='taiwan-strait',name='Taiwan Strait',
                    subtitle='Taiwan · Fujian coast · regional island approaches',
                    description='A fictional multi-domain observation exercise across a 1,000 km regional terrain. Taiwan, coastal Fujian, Penghu, Kinmen, Matsu, Lanyu, Green Island, the western Sakishima Islands and Batanes appear at geographic coordinates. Published airfields, a naval-base reference, civil airports and ports are reference annotations, not live deployments. NOAA ETOPO 2022 supplies land and seabed relief at 15 arc seconds; local detail spacing is about 488 m, without vertical exaggeration. Distances use a regional planar approximation. Small islets and installation boundaries are not resolved by this terrain. All moving units, teams and routes are invented.',
                    terrain='taiwan-strait',startTimeUTC='2026-06-01T06:00:00Z',
                    view=dict(bathymetry=True,contours=True),
                    camera=dict(position=[350000,650000,800000],target=[0,0,0]),
                    labels=labels,features=[],assets=assets)
    catalog.validate_scenario(scenario)
    path = ROOT/'content/scenarios/taiwan-strait.json'
    path.write_text(json.dumps(scenario,indent=2,ensure_ascii=False)+'\n')
    print(f'Wrote {len(labels)} geographic references and {len(assets)} fictional exercise assets')


if __name__ == '__main__':
    build()
