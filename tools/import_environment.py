"""Snapshot real weather and sea conditions into a scenario's `environment`.

uv run python tools/import_environment.py [scenario-id] [--at LAT,LON]
Reads the hour at the scenario's startTimeUTC from Open-Meteo (no key):
ERA5 reanalysis for the atmosphere and the Marine API for waves, currents and SST.
Wind, current and seaState drive the dynamics; `observed` is display-only.
Also writes hourly per-cell weather for the map's 25 km grid into the terrain
pack (--hours, default 24): the backend blends it per vehicle as sim time runs
and the console shows it per square. Takes a few minutes to stay inside the
free API rate limit; a run of up to two weeks costs the same as one hour.
"""
import argparse
import json
import math
import sys
import time as clock
from datetime import datetime, timedelta
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive'
MARINE_API = 'https://marine-api.open-meteo.com/v1/marine'
# ponytail: one point for the whole theater; mid-strait open water, not the land-locked map center.
DEFAULT_AT = (24.2, 119.8)
ATMOSPHERE = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'cloud_cover', 'cloud_cover_low',
              'precipitation', 'temperature_2m', 'pressure_msl', 'relative_humidity_2m']
MARINE = ['wave_height', 'wave_direction', 'wave_period', 'swell_wave_height', 'swell_wave_direction',
          'ocean_current_velocity', 'ocean_current_direction', 'sea_surface_temperature', 'sea_level_height_msl']
# WMO code 3700 upper bounds on significant wave height (m) for sea states 0..8; above is 9.
SEA_STATE = [0, 0.1, 0.5, 1.25, 2.5, 4, 6, 9, 14]
GRID_FIELDS = ['windSpeed', 'windFrom', 'windGusts', 'cloudCover', 'waveHeight', 'waveFrom', 'wavePeriod',
               'currentSpeed', 'currentToward', 'seaSurfaceTemperature',
               # ERA5 bands: low below ~2 km, mid ~2-6 km, high above ~6 km.
               'lowCloudCover', 'midCloudCover', 'highCloudCover']


def sea_state(wave_height):
    return next((i for i, top in enumerate(SEA_STATE) if wave_height <= top), 9)


def fetch(url, params, variables, time, hours=1):
    """`hours` hourly rows of `variables` from `time` at each comma-separated location;
    one dict per location when hours == 1, else a list of them. None where a model has no data."""
    query = urlencode({**params, 'hourly': ','.join(variables)})
    for attempt in range(5):
        try:
            with urlopen(f'{url}?{query}', timeout=120) as r:
                body = json.load(r)
            break
        except HTTPError as e:
            if e.code != 429 or attempt == 4: raise
            clock.sleep(65)  # minutely rate limit
    rows = []
    for place in body if isinstance(body, list) else [body]:
        i = place['hourly']['time'].index(time)
        series = [{v: place['hourly'][v][i + k] for v in variables} for k in range(hours)]
        rows.append(series[0] if hours == 1 else series)
    return f'{url}?{query}', rows


def hour(url, params, variables, time):
    url, [values] = fetch(url, params, variables, time)
    missing = [v for v, x in values.items() if x is None or not math.isfinite(x)]
    if missing: raise SystemExit(f'No data for {", ".join(missing)} at {time}; pick a sea point or another date.')
    return url, values


def r(x, n=1):
    return None if x is None else round(x, n)


def snapshot(start, at):
    day, time = start[:10], start[:13] + ':00'
    base = {'latitude': at[0], 'longitude': at[1], 'start_date': day, 'end_date': day, 'timezone': 'UTC'}
    air_url, air = hour(ARCHIVE, {**base, 'wind_speed_unit': 'ms'}, ATMOSPHERE, time)
    sea_url, sea = hour(MARINE_API, {**base, 'cell_selection': 'sea'}, MARINE, time)
    return {
        'wind': {'speed': r(air['wind_speed_10m']), 'from': r(air['wind_direction_10m'], 0)},
        'current': {'speed': r(sea['ocean_current_velocity'] / 3.6, 2), 'toward': r(sea['ocean_current_direction'], 0)},
        'seaState': sea_state(sea['wave_height']),
        'observed': {
            'windGusts': r(air['wind_gusts_10m']),
            'cloudCover': r(air['cloud_cover'], 0), 'lowCloudCover': r(air['cloud_cover_low'], 0),
            'precipitation': r(air['precipitation']), 'airTemperature': r(air['temperature_2m']),
            'pressure': r(air['pressure_msl']), 'humidity': r(air['relative_humidity_2m'], 0),
            'waveHeight': r(sea['wave_height'], 2), 'waveDirection': r(sea['wave_direction'], 0),
            'wavePeriod': r(sea['wave_period']),
            'swellHeight': r(sea['swell_wave_height'], 2), 'swellDirection': r(sea['swell_wave_direction'], 0),
            'seaSurfaceTemperature': r(sea['sea_surface_temperature']), 'seaLevel': r(sea['sea_level_height_msl'], 2),
        },
        'source': {
            'name': 'Open-Meteo: ECMWF ERA5 reanalysis; Marine API (wave and ocean current models)',
            'time': time + 'Z', 'position': list(at), 'urls': [air_url, sea_url],
        },
    }


def grid_cells(metadata):
    """Map-grid cells overlapping the theater disk, as (east, north) indices; mirrors TheaterRenderer."""
    step = max(1000, 1000 * round(metadata['widthMeters'] / 40000))
    radius = min(metadata['widthMeters'], metadata['heightMeters']) / 2
    n = math.ceil(radius / step)
    near = lambda i: 0 if i <= 0 < i + 1 else min(abs(i), abs(i + 1)) * step
    return step, [(i, j) for i in range(-n, n) for j in range(-n, n) if math.hypot(near(i), near(j)) < radius]


def grid(start, terrain, hours):
    """Hourly per-cell weather for the map grid, `hours` + 1 rows from the start hour."""
    m = json.loads((ROOT / 'content/terrains' / terrain / 'metadata.json').read_text())
    step, cells = grid_cells(m)
    lat0, lon0 = m['center']['latitude'], m['center']['longitude']
    first = datetime.fromisoformat(start[:13])
    day, end, time = start[:10], (first + timedelta(hours=hours)).date().isoformat(), start[:13] + ':00'
    air_vars = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'cloud_cover',
                'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high']
    sea_vars = ['wave_height', 'wave_direction', 'wave_period', 'ocean_current_velocity',
                'ocean_current_direction', 'sea_surface_temperature']
    rows = []
    # ponytail: 100 locations per request, paced under Open-Meteo's free 600 calls/minute.
    for b in range(0, len(cells), 100):
        batch = cells[b:b + 100]
        lats = [lat0 + (j + .5) * step / 111320 for _, j in batch]
        lons = [lon0 + (i + .5) * step / (111320 * math.cos(math.radians(lat0))) for i, _ in batch]
        base = {'latitude': ','.join(f'{x:.4f}' for x in lats), 'longitude': ','.join(f'{x:.4f}' for x in lons),
                'start_date': day, 'end_date': end, 'timezone': 'UTC'}
        _, air = fetch(ARCHIVE, {**base, 'wind_speed_unit': 'ms'}, air_vars, time, hours + 1)
        _, sea = fetch(MARINE_API, base, sea_vars, time, hours + 1)
        rows += [[{**a, **s} for a, s in zip(ah, sh)] for ah, sh in zip(air, sea)]
        print(f'grid {len(rows)}/{len(cells)}', file=sys.stderr)
        if b + 100 < len(cells): clock.sleep(25)
    values = lambda w: [r(w['wind_speed_10m']), r(w['wind_direction_10m'], 0), r(w['wind_gusts_10m']),
                        r(w['cloud_cover'], 0), r(w['wave_height'], 2), r(w['wave_direction'], 0),
                        r(w['wave_period']),
                        None if w['ocean_current_velocity'] is None else round(w['ocean_current_velocity'] / 3.6, 2),
                        r(w['ocean_current_direction'], 0), r(w['sea_surface_temperature']),
                        r(w['cloud_cover_low'], 0), r(w['cloud_cover_mid'], 0), r(w['cloud_cover_high'], 0)]
    name = f'weather-{time[:13]}.json'
    # cells: "east,north" grid index -> one row of GRID_FIELDS per hour from `start`.
    (ROOT / 'content/terrains' / terrain / name).write_text(json.dumps(
        {'start': time + 'Z', 'hours': hours + 1, 'step': step, 'fields': GRID_FIELDS,
         'cells': {f'{i},{j}': [values(w) for w in series] for (i, j), series in zip(cells, rows)}},
        separators=(',', ':')) + '\n')
    return f'/terrains/{terrain}/{name}'


def main():
    p = argparse.ArgumentParser()
    p.add_argument('scenario', nargs='?', default='taiwan-strait')
    p.add_argument('--hours', type=int, default=24, help='hours of weather after the start (max 336)')
    p.add_argument('--at', type=lambda s: tuple(map(float, s.split(','))), default=DEFAULT_AT, help='LAT,LON at sea')
    args = p.parse_args()
    if not 0 <= args.hours <= 336: p.error('--hours must be 0..336')
    path = ROOT / 'content/scenarios' / f'{args.scenario}.json'
    scenario = json.loads(path.read_text())
    clouds = scenario.get('environment', {}).get('source', {}).get('clouds')
    scenario['environment'] = snapshot(scenario['startTimeUTC'], args.at)
    if clouds:
        scenario['environment']['source']['clouds'] = clouds
    scenario['environment']['source']['grid'] = grid(scenario['startTimeUTC'], scenario['terrain'], args.hours)
    path.write_text(json.dumps(scenario, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps(scenario['environment'], indent=2))


if __name__ == '__main__':
    assert [sea_state(h) for h in [0, 0.3, 1, 3, 20]] == [0, 2, 3, 5, 9]
    step, cells = grid_cells({'widthMeters': 1e6, 'heightMeters': 1e6})
    assert step == 25000 and (-20, -20) not in cells and (0, 0) in cells and (-1, -1) in cells and len(cells) < 1600
    main()
