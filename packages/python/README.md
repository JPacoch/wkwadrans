# wkwadrans (Python)

Fast 15-minute city street-network routing, multi-ring isochrones, and parallel accessibility scoring powered by Rust (`wkwadrans-core`) with a native GeoPandas API. Part of [w kwadrans](https://wkwadrans.jakubpacocha.com), published on [PyPI](https://pypi.org/project/wkwadrans/).

## Installation

```bash
pip install wkwadrans
# or with uv
uv add wkwadrans
```

Pre-built binary wheels (`abi3`, Python 3.10+) are distributed for Linux, macOS, and Windows - no Rust compiler needed.

## Key Capabilities

- **Works anywhere in the world:**
  - `wkwadrans.from_place("Toruń, Poland")` - resolves boundary via Nominatim and fetches OSM streets + POIs via Overpass (cached offline).
  - `wkwadrans.from_boundary("study_area.shp")` - accepts Shapefile, GeoPackage, GeoJSON, GeoParquet, GeoDataFrame, Shapely Polygon, or bbox in any CRS.
  - `wkwadrans.from_pbf("region-latest.osm.pbf", boundary=...)` - offline multi-threaded Rust `.osm.pbf` parser (no `libosmium` required).
  - `wkwadrans.from_edges(streets_gdf)` - build a routable network from any custom street layer for urban-planning *"what if?"* scenario modeling.
  - `wkwadrans.load_city("bydgoszcz")` - instant access to pre-built Polish city packs (`bydgoszcz`, `warszawa`, `krakow`, `wroclaw`, `poznan`, `trojmiasto`, `lodz`, `szczecin`, `lublin`, `bialystok`).
- **Accurate pedestrian & cycling rules:** Respects `oneway:bicycle`, steps, surface penalties, and multi-entrance park deduplication (each park counted strictly once at its earliest reachable entrance).
- **High-throughput parallel batch analysis:** Score thousands of buildings, census cells, or H3 hexagons across all CPU cores with Rayon.
- **GIS-native outputs:** Returns GeoDataFrames in any CRS, network-buffer or concave-hull multi-ring isochrones, sparse OD travel-time matrices, and one-line `.to_gpkg()` export ready for QGIS.

## Quickstart

```python
import geopandas as gpd
import wkwadrans as wk

# Load a prebuilt city or build any area worldwide
net = wk.load_city("bydgoszcz")
# net = wk.from_place("Ghent, Belgium")
# net = wk.from_boundary("municipality.gpkg")
# net = wk.from_pbf("kujawsko-pomorskie-latest.osm.pbf", boundary="torun.shp")

# Single-origin 15-minute reach
res = net.reach(18.00028, 53.12195, mode="walk", minutes=15)
print(res.summary())

edges = res.edges_gdf()
iso = res.isochrones(minutes=[5, 10, 15], method="buffer", buffer_m=45)
pois = res.pois_gdf()
res.to_gpkg("bydgoszcz_stary_rynek_15min.gpkg")

# Parallel batch scoring on any GeoDataFrame (auto-reprojects any CRS)
buildings = gpd.read_file("buildings.gpkg")
scored = net.score_points(buildings, mode="walk", minutes=15)

# Attach custom user POIs (points or polygons)
schools = gpd.read_file("schools.gpkg")
net.attach_pois(schools, category="school")
```

## Development (Local Build with `uv` + `maturin`)

```bash
cd packages/python
uv sync --extra dev
uv run maturin develop --release
uv run pytest
```
