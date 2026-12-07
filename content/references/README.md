# Taiwan Strait geography

The scenario retains published reference points independently of its invented
units, routes, teams and start time. It is a regional exercise, not a current
operational picture. No installation boundaries, force inventories, readiness,
weapons positions or deployments are inferred.

- **Terrain:** [NOAA NCEI ETOPO 2022](https://www.ncei.noaa.gov/products/etopo-global-relief-model),
  15 arc-second land and bathymetric relief. Raw binary exports, acquisition
  timestamps and SHA-256 checksums are retained in the Taiwan terrain pack.
  EGM2008 heights use a static zero sea surface. The model includes estimated
  seabed elevations; complete model coverage does not establish survey coverage.
- **Airfields:** [OurAirports public-domain data](https://ourairports.com/data/).
  `taiwan-airports.json` retains the relevant regional rows, source URL, terms
  and original CSV checksum. The builder selects major published facilities;
  it does not interpret the complete airport list as military installations.
  Joint civil/military fields use their published aerodrome reference point.
- **Naval base:** [Zuoying Naval Base](https://en.wikipedia.org/wiki/Zuoying_Naval_Base),
  published area reference at 22.70444° N, 120.28000° E. This is a point marker,
  not a perimeter or claim that a force is present.
- **Commercial ports:** Taiwan International Ports Corporation publishes the
  reference coordinates for [Keelung](https://kl.twport.com.tw/en/port/Articles?a=1211),
  [Taichung](https://tc.twport.com.tw/en/about/Articles?a=758),
  [Kaohsiung's first entrance](https://kh.twport.com.tw/en/port/Articles?a=918),
  and [Suao Commercial Port](https://kl.twport.com.tw/fapi/AttFile?id=13309&l=2&type=AttFile).
- **Islands and cities:** `taiwan-geography.json` retains published Wikipedia
  coordinate API results and the request URL. Each scenario label links to its
  own geographic source. Lanyu uses the published airport reference coordinate.

The display spans a 1,000 km square, cropped to a 500 km radius circle. Pratas
falls outside that circle and is not represented as an in-view island. Taiwan,
coastal Fujian, Penghu, Kinmen, Matsu, Lanyu, Green Island, Yonaguni, Ishigaki and
Batanes are within the displayed area. Tiny islands may be below source or
display resolution; point markers do not fabricate island geometry.

Runtime detail samples are about 488 m apart; physical sampling uses about
977 m spacing. Source elevations are selected by nearest neighbour without
invented depths or vertical exaggeration. The local projection preserves the
coordinate mapping between terrain and labels, but approximates regional
geodesic distances. Decimal coordinates are retained for reproducibility;
their digit count does not establish positional accuracy. Modelled shorelines,
facility points and commercial-port entrances should not be treated as a
navigation chart.

## Mapped city and airfield graphics

`content/terrains/taiwan-strait/structures/` contains a local derived
OpenStreetMap database, licensed under ODbL 1.0, with attribution and source
query receipts. It includes building footprints and building parts, streets,
urban land-use areas, runways, taxiways and aprons where mapped. Taiwan, Penghu,
Kinmen and Matsu come from a complete [Geofabrik](https://download.geofabrik.de/asia/taiwan.html)
OpenStreetMap extract (MD5-verified, SHA-256 recorded in `sources.json`), so
coverage there is as complete as OSM mapping. The visible portions of Fujian,
Zhejiang, Guangdong and eastern Jiangxi also use complete regional extracts;
retained Japanese and Philippine island-airport areas use local Overpass extracts.
The footprint positions and runway alignments come from mapped geometry; no
procedural city grid or inferred military layout is generated.

Heights use OSM `height` tags when present. Otherwise levels are converted at
3 m per level; untagged warehouses/hangars use 6 m and other buildings use 12 m.
These are display estimates, disclosed in the location inspector. Untagged road
and runway widths also use cartographic estimates. Detailed building parts
replace their parent outline where available, preserving stepped massing such
as Taipei 101. Windows, facade materials, roof details and unrecorded structures
are not reconstructed. Ground placement follows the regional terrain model,
which cannot establish survey-level foundation elevations.

Hovering or selecting a facility keeps its label visible and highlights its
available footprint (`structures/sites.json`): the
`aeroway=aerodrome`/`military=airfield` area for airfields, `landuse=port` or
`harbour` areas for ports, and `military=naval_base`/`landuse=military` for the
naval base. The boundary containing the published reference point is preferred,
otherwise the nearest within 3 km. Sites without a mapped boundary keep their
label. Taichung instead retains its published port-land boundary clipped to the
mapped coastline, plus its inner basin. Other footprints show OSM mapping and
do not establish current use.

## Regional place catalogue

`content/terrains/taiwan-strait/places.json` contains 36,009 compact source
records for named cities, towns, villages, hamlets, suburbs, aerodromes, ports
and publicly mapped military facilities throughout the current 500 km display
radius. It uses complete Geofabrik extracts for Taiwan, Fujian, Zhejiang,
Guangdong and eastern Jiangxi, plus the OurAirports public-domain CSV.
`places-sources.json` records source URLs, acquisition times and SHA-256 hashes.
The authoring sources remain under `.terrain-import/osm-taiwan/`.

The browser merges duplicates without changing scenario annotations or the
fictional exercise assets. Mapped aerodrome positions/footprints are retained;
independent OurAirports names and military classifications carry a second
source link. Small settlements become visible on zoom, with a bounded label
pool and overlap filtering. Search includes local-language names as well as
English aliases. Buildings and streets stream wherever the map source contains
geometry; a settlement marker does not fabricate missing structures.

New facility footprints retain their exact OSM IDs. Polygon labels use an
interior reference point, not a published aerodrome coordinate or a surveyed
entrance. Public military mapping may be incomplete or dated and does not
establish current operation, forces, readiness or deployments. No exercise
affiliation is assigned to real mapped facilities. Taichung retains the
separately documented published port-land footprint instead of replacing it
with a generic imported basin.

Rebuild the catalogue with
`uv run --group terrain python tools/import_regional_places.py` after acquiring
the regional extracts and retaining the OurAirports CSV. The scenery cache can
be extended with `tools/extend_map_region.py <region>`; it verifies source
checksums, deduplicates IDs and stages the mesh build before publishing its
manifest. A complete import remains available through `import_map_structures.py`.

The geometry is static scenery and does not change navigation, collision,
visibility or sensor physics. Real mapped facilities remain separate from the
fictional exercise units. Footprints do not establish current use or readiness.

The original API responses and SHA-256 checksums remain under
`.terrain-import/osm-taiwan/` for authoring. The shipped derived database consists
of quantized mesh files, a manifest, source receipts and an ODbL attribution
notice. The build copies the current manifest's files and leaves archived
responses and obsolete revisions out of the deployed directory.
