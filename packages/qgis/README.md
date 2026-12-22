# w kwadrans (QGIS Plugin & Processing Provider)

15-minute city street-network accessibility, multi-ring isochrones, parallel POI scoring, Origin-Destination travel-time matrices, and interactive Click-on-Map exploration inside **QGIS 3.28+ (Qt5) and QGIS 4.0+ (Qt6)**. Part of [w kwadrans](https://wkwadrans.jakubpacocha.com).

## Highlights

- **Zero dependencies out of the box:** Includes a built-in pure-Python `WKWG` v1 binary CSR engine that works immediately after 1-click installation (no compiler, no `pip` install needed).
- **Automatic Rust accelerator:** If [`wkwadrans`](https://pypi.org/project/wkwadrans/) is installed in QGIS's Python environment (`pip install --no-deps wkwadrans`), the plugin automatically switches to the multi-threaded Rust core for 50-100x faster batch scoring, OD matrices, and native `.osm.pbf` parsing.
- **Works anywhere in the world:** Use the 10 pre-built Polish city packs, any city/place name worldwide (Nominatim + Overpass), any QGIS Polygon boundary layer, local `.osm.pbf` files, custom QGIS LineString street layers (*"what if?"* urban-planning scenarios), or portable `.wkw` archives shared with the Python and R packages.
- **Temporal Controller animation:** Reachable street segments and POIs carry `t_start_dt` / `t_hit_dt` timestamps (`00:00 -> 15:00`) and auto-configure QGIS Temporal Controller so pressing Play animates the 15-minute wavefront directly on your map canvas.

## Installation

### Option 1: Install from ZIP (GitHub Releases)

1. Download `wkwadrans_qgis-<version>.zip` from [GitHub Releases](https://github.com/JPacoch/wkwadrans/releases).
2. In QGIS, open **Plugins -> Manage and Install Plugins... -> Install from ZIP**.
3. Select the downloaded `.zip` and click **Install Plugin**.

### Option 2: Optional Rust Accelerator (50-100x Speedup + `.osm.pbf`)

Open your QGIS Python environment (e.g. **OSGeo4W Shell** on Windows or QGIS Python console) and install only the lightweight Rust binary wheel without touching QGIS's GDAL/PROJ stack:

```bash
pip install --no-deps wkwadrans
```

Restart QGIS - the dock panel status banner will automatically switch to **Engine: Rust accelerator active (wkwadrans)**.

## Included Tools

### Processing Toolbox (`w kwadrans`)

1. **`wkwadrans:reach_isochrones` (15-Minute Reach & Isochrones)** - Computes clipped street segments, multi-ring buffer or concave-hull isochrones, entity-deduplicated POIs, and snapped origin summary with automatic cartographic styling.
2. **`wkwadrans:score_points` (Batch Accessibility Scoring)** - Scores any QGIS Point or Polygon layer (buildings, parcels, H3 hexagons) in any CRS for reached street km, unique POI counts, and nearest POI travel times per category.
3. **`wkwadrans:travel_time_matrix` (Origin-Destination Travel-Time Matrix)** - Sparse OD travel-time table (or desire-line LineStrings) between any two QGIS layers within `max_minutes`.
4. **`wkwadrans:build_network` (Build Portable Network `.wkw`)** - Builds a reusable `.wkw` archive from a Polish city pack, Nominatim/Overpass place name, polygon boundary, local `.osm.pbf`, or custom QGIS LineString street layer (with optional custom POI attachment).

### Interactive Click-on-Map Dock Panel

Click the **w kwadrans** icon on the QGIS toolbar (or **Plugins -> w kwadrans**) to open the interactive dock panel:
- Choose a pre-built Polish city, `.wkw` file, place name worldwide, or active LineString layer.
- Pick walking or cycling, ring minutes (`5, 10, 15`), and click anywhere on the map canvas to immediately render styled isochrones, graduated streets, categorized POIs, and live category totals.

## Development & Packaging

```bash
# Run engine & Rust-parity unit tests
uv run --directory packages/python --no-sync pytest ../qgis/tests/test_engine_and_parity.py -v

# Build clean plugins.qgis.org ZIP archive
python3 packages/qgis/scripts/package_plugin.py
```
