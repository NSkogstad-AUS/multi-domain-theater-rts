# Taiwan Strait terrain

NOAA National Centers for Environmental Information, ETOPO 2022 v1, 15 arc-second global relief. Land and ocean use the same source model and EGM2008 height reference.

[Dataset](https://www.ncei.noaa.gov/products/etopo-global-relief-model) · [ERDDAP metadata](https://oceanwatch.pifsc.noaa.gov/erddap/info/ETOPO_2022_v1_15s/index.html)

The source export, request URL, acquisition timestamp and SHA-256 are retained in `source/*.dods.gz` and `elevation-source.json`. NOAA data may be used and redistributed freely.

The 1,000 km display uses a local equirectangular approximation. Landmarks are converted from WGS84 using the same coordinate mapping as terrain sampling. The display detail grid is 488.28 m and the physics grid is 976.56 m. Native spacing is 15 arc-seconds (about 464 m north/south). Samples use nearest-neighbour selection with no fabricated depths, smoothing, or vertical exaggeration. Small island coastlines and nearshore depths are limited by the regional source resolution.

ETOPO includes measured and estimated seafloor elevations. Model coverage is not survey coverage. This is a regional visualization, not a navigation chart or a current operational picture.

## Regional names and facility footprints

`places.json` and OSM-derived facility footprints are © OpenStreetMap contributors,
licensed under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
[OpenStreetMap attribution](https://www.openstreetmap.org/copyright).
Named places use complete regional Geofabrik extracts for Taiwan, Fujian,
Zhejiang, Guangdong and Jiangxi, clipped to the theater radius. Independent
airport names/coordinates come from [OurAirports public-domain data](https://ourairports.com/data/).
`places-sources.json` retains source URLs, dates and SHA-256 checksums.
Mapped military-site references do not establish current use, readiness or deployments.
