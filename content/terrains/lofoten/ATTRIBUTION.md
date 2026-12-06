# Lofoten terrain pack

Land elevations: © Kartverket, National Elevation Model / NHM DTM, CC BY 4.0.
The national terrain model serves 1 m or coarser elevation data based on scale.
This pack exports that source at **3.54763 m** local spacing; it does not claim
1 m display geometry. Land is referenced to **NN2000**.

- Product: https://www.kartverket.no/api-og-data/terrengdata
- Whole-country zone 33 service: https://wcs.geonorge.no/skwms1/wcs.hoyde-dtm-nhm-25833?service=WCS&request=GetCapabilities
- Export endpoint: https://hoydedata.no/arcgis/rest/services/DTM/ImageServer
- License: https://creativecommons.org/licenses/by/4.0/

`land-source/receipt.json` records 64 exact export requests, retained GeoTIFF
filenames, SHA-256 checksums and acquisition dates. Exports are registered by pixel
centers in EPSG:3857 to the locally scaled Web Mercator extent. Sparse TIFF blocks
retain their no-data meaning. `tools/import_detail_terrain.py` builds seven local
levels of 129 × 129 float32 height tiles. Fine geometry uses the source data, not
procedural displacement noise. `land.f32` and `elevation.f32` are the coarser
2,048 × 2,048 physics grids; positive land samples remain unchanged in the merge.

Seabed: © Kartverket, **Dybdedata – terrengmodeller 50 meters grid**, CC BY 4.0.
The public 50 m DTM is based on hydrographic surveys. Product quality varies;
50 m grid spacing does not imply individual soundings at every grid cell.

- Dataset: https://data.norge.no/nb/datasets/71f17c0c-f3f7-33d5-ae82-68dfe913a246/dybdedata-terrengmodeller-50-meters-grid
- WCS: https://wms.geonorge.no/skwms1/wms.dtm2?SERVICE=WCS&REQUEST=GetCapabilities&VERSION=1.0.0
- License: https://creativecommons.org/licenses/by/4.0/
- Vertical reference: https://register.geonorge.no/data/documents/Sj%C3%B8%20terrengmodeller_Produktark_Kartverket_Sj%C3%B8%20terrengmodeller.pdf

`bathymetry-50m.asc` retains the downloaded native-resolution AAIGRID in ETRS89 /
UTM zone 33 (EPSG:25833). `bathymetry-source.json` records its exact WCS request,
acquisition date and SHA-256. `tools/import_bathymetry.py` reprojects it into the
existing land mosaic using nearest-neighbour sampling. The source is not filtered,
smoothed, or supplemented with generated shelves or noise. Native bathymetric
resolution remains **50 m**, even though the combined pack has 14.2 m spacing.

The retained source covers 82.42% of the pack's non-positive-land cells. Missing
coverage remains zero-valued no-data, omitted from seabed geometry and blocked
for waterborne movement. No depths are invented for survey gaps or mismatched
coastline cells.

Coastal depths retain **chart datum (sjøkartnull)**. The land DTM uses **NN2000**.
The simulator applies no tidal or vertical-datum conversion
and uses a static zero sea plane. This is not a seamless surveyed vertical datum.
Geometry uses a 1:1 vertical scale, preserving source elevations and depths.
Shading, contours, linear triangle surfaces and downward tile-edge skirts are
display treatments. Skirts conceal LOD seams without changing the measured top
surface or filling missing coverage. No satellite imagery is included. The legacy
Mapzen importer remains available, but is no longer the source of this pack.
