# Taiwan Strait terrain

## Shallow-water depth presentation

The Taiwan Strait depth chart adds 10, 20, 30, 50, 75, 100, 150, 200 and 300 m
isolines extracted from the retained NOAA elevation tiles. The added contours
and metre labels reveal banks and channels already present in the model; they
do not add measured soundings, change source elevations or exaggerate geometry.
Sea color uses one base gray per theme across shallow banks and deep basins.
True-scale geometry, slope lighting, fine contours and metre labels identify
depth variations without changing the sea's base brightness with depth.

Source availability checked 8 December 2026: [NOAA ETOPO 2022](https://www.ncei.noaa.gov/products/etopo-global-relief-model)
provides the freely reusable 15 arc-second regional model used here.
[GEBCO 2025](https://www.gebco.net/data-products-gridded-bathymetry-data/gebco2025-grid)
also uses a 15 arc-second grid. Taiwan's [Ocean Data Bank](https://www.odb.ntu.edu.tw/bathy/)
describes a 200 m grid covering 119–123° E, 21–26° N, but requires a data request;
it has not been imported or substituted into this pack.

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

## Road planning graph

`roads.json` and `roads-*.bin` are derived from the OpenStreetMap road ribbons
in `structures/`, © OpenStreetMap contributors, licensed under
[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The receipt records their source mesh revision and checksum. This bidirectional
planning graph omits traffic, one-way, access, turn, weight and clearance rules;
grade-separated junction connectivity may be incomplete.

## Supplemental building footprints

`buildings/` contains 1,476,863 additional footprints from Overture Maps release
2026-11-18.0, derived from Qian Shi et al., *A First High-quality Vector Data of
Buildings in East Asian Countries Based on a Comprehensive Large-scale Mapping
Framework*, [doi:10.5281/zenodo.8174931](https://doi.org/10.5281/zenodo.8174931),
licensed under CC BY 4.0. Overture's derived building database is ODbL 1.0.
[Overture attribution](https://docs.overturemaps.org/attribution/).
Coverage is 119.2–122.1° E and 21.8–25.5° N, clipped to the display circle.
Existing OSM roof geometry takes priority; overlaps are excluded. These are
sourced, partly ML-derived roofprints, with estimated 6 m display heights.
`buildings/sources.json` retains release, contributing dataset, bounding box,
acquisition time, source checksum and filtering counts. Buildings are visual
context and do not establish current occupation, exact height or condition.
