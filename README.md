<div align="center">
  <br />
  <img src="apps/web/public/readme-logo.svg" alt="w kwadrans" height="72" />
  <p><strong>15-minute city accessibility toolkit: interactive web maps, a Rust routing core, Python &amp; R GIS libraries, and a QGIS plugin.</strong></p>

  <p>
    <strong>English</strong> &nbsp;·&nbsp; <a href="README.pl.md">Polski (wersja polska)</a>
  </p>

  <p>
    <a href="https://wkwadrans.jakubpacocha.com">
      <img src="https://img.shields.io/badge/web_app-wkwadrans.jakubpacocha.com-1A59D4" alt="Live web app" />
    </a>
    <a href="https://pypi.org/project/wkwadrans/">
      <img src="https://img.shields.io/pypi/v/wkwadrans?label=PyPI&color=1A59D4" alt="PyPI version" />
    </a>
    <a href="https://jpacoch.r-universe.dev/wkwadrans">
      <img src="https://jpacoch.r-universe.dev/badges/wkwadrans" alt="r-universe version" />
    </a>
    <a href="https://github.com/JPacoch/wkwadrans/releases">
      <img src="https://img.shields.io/github/v/release/JPacoch/wkwadrans?display_name=tag&label=release&color=1A59D4" alt="Latest release" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/github/license/JPacoch/wkwadrans?label=license&color=158638" alt="MIT License" />
    </a>
  </p>
</div>

---

## Choose Your Tool

**w kwadrans** (*"in a quarter-hour"*) started as an interactive 15-minute city web map for Polish cities and now shares one compact binary graph format ([`WKWG` v1](docs/format-wkwg.md)) and routing engine across multiple tools:

| Component | Best for | Status | Location / Link |
| :--- | :--- | :--- | :--- |
| **Web App** (*w kwadrans*) | Exploring 10 Polish cities in the browser, comparing POI categories, exporting MP4/GIF | Live | [wkwadrans.jakubpacocha.com](https://wkwadrans.jakubpacocha.com) · [`apps/web`](apps/web/README.md) |
| **Python Package (`wkwadrans`)** | GeoPandas workflows for **any place/boundary worldwide**, multi-ring isochrones, parallel batch scoring, OD matrices, QGIS `.gpkg` export | Live on [PyPI](https://pypi.org/project/wkwadrans/) | [`packages/python`](packages/python/README.md) |
| **R Package (`wkwadrans`)** | `sf` accessibility workflows via `extendr` wrapping `wkwadrans-core` (CRAN-ready) | Live on [r-universe](https://jpacoch.r-universe.dev/wkwadrans) | [`packages/r`](packages/r/README.md) |
| **Rust Core (`wkwadrans-core`)** | Sub-millisecond CSR Dijkstra, multi-entrance park deduplication, Rayon parallel batching, native `.osm.pbf` parsing | Alpha | [`crates/wkwadrans-core`](crates/wkwadrans-core/README.md) |
| **QGIS Plugin & Processing** | Processing Toolbox (4 algorithms), interactive Click-on-Map Dock, auto-styling, Temporal Controller animation | Ready (ZIP / `plugins.qgis.org`) | [`packages/qgis`](packages/qgis/README.md) |

---

## Repository Structure

```text
wkwadrans/
├── apps/
│   └── web/                # Interactive 10-city Polish web app (Vite + React + TS + Canvas 2D)
├── crates/
│   └── wkwadrans-core/     # Shared Rust routing engine, WKWG codec, and native OSM PBF builder
├── packages/
│   ├── python/             # Python GIS package (PyO3 + maturin + GeoPandas, live on PyPI)
│   ├── r/                  # R GIS package (extendr + sf, live on r-universe, CRAN-ready)
│   └── qgis/               # QGIS 3.28+ & 4.0+ Plugin + Processing Provider (hybrid Python + Rust)
├── docs/
│   └── format-wkwg.md      # Open WKWG v1 binary street-graph format specification
└── .github/workflows/      # Isolated CI & release workflows (Web, Rust, Python/PyPI, R, QGIS)
```

---

## Quickstart

### Web App (10 Polish Cities)

Open [wkwadrans.jakubpacocha.com](https://wkwadrans.jakubpacocha.com) directly (Bydgoszcz, Warszawa, Kraków, Wrocław, Poznań, Trójmiasto, Łódź, Szczecin, Lublin, Białystok), or run locally with [Bun](https://bun.sh/):

```bash
cd apps/web
bun install
bun run dev
```

See [`apps/web/README.md`](apps/web/README.md) for data pipeline instructions (`scripts/build_data.py`).

### Python GIS Package (Worldwide)

Works with any city name, Shapefile, GeoPackage, GeoJSON, GeoParquet, local `.osm.pbf`, custom street layer, or the 10 prebuilt Polish city packs:

```python
import geopandas as gpd
import wkwadrans as wk

# Load a prebuilt Polish city OR build any area worldwide
net = wk.load_city("warszawa")
# net = wk.from_place("Ghent, Belgium")
# net = wk.from_boundary("municipality.gpkg")
# net = wk.from_pbf("region-latest.osm.pbf", boundary="study_area.shp")
# net = wk.from_edges(custom_streets_gdf)

# Single-origin reach, multi-ring isochrones, and QGIS GeoPackage export
res = net.reach(21.0079, 52.23155, mode="walk", minutes=15)
iso = res.isochrones(minutes=[5, 10, 15], method="buffer", buffer_m=45)
res.to_gpkg("warszawa_15min.gpkg")

# Parallel batch scoring across thousands of origins (any CRS)
buildings = gpd.read_file("buildings.gpkg")
scored = net.score_points(buildings, mode="walk", minutes=15)
```

See [`packages/python/README.md`](packages/python/README.md) for installation (`pip install wkwadrans` / `uv add wkwadrans`), local builds, and full API reference.

### R GIS Package (`sf`)

Install pre-built Windows, macOS, and Linux binaries from [r-universe](https://jpacoch.r-universe.dev/wkwadrans) (no Rust compiler needed):

```r
install.packages(
  "wkwadrans",
  repos = c("https://jpacoch.r-universe.dev", "https://cloud.r-project.org")
)

library(wkwadrans)
library(sf)

net <- wk_load_city("warszawa")
res <- wk_reach(net, 21.0079, 52.23155, mode = "walk", minutes = 15)
iso <- wk_isochrones(res, minutes = c(5, 10, 15))
wk_write_gpkg(res, "warszawa_15min.gpkg")
```

See [`packages/r/README.md`](packages/r/README.md) for installation ([r-universe](https://jpacoch.r-universe.dev/wkwadrans) / GitHub / CRAN tarball) and full API overview.

### QGIS Plugin & Processing Provider

Download `wkwadrans_qgis-<version>.zip` from [GitHub Releases](https://github.com/JPacoch/wkwadrans/releases) and install via **Plugins -> Manage and Install Plugins -> Install from ZIP** (QGIS 3.28+ and 4.0+). Works out of the box with zero external dependencies and automatically switches to the Rust engine if `pip install --no-deps wkwadrans` is installed in QGIS Python. See [`packages/qgis/README.md`](packages/qgis/README.md).

---

## Data Sources

- Street networks, water bodies, and POIs: [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL).
- Web geocoding: [Photon](https://photon.komoot.io/) backed by local street & district indices; Python & R place boundaries via [Nominatim](https://nominatim.openstreetmap.org/) and [Overpass API](https://overpass-api.de/).

## Contributing & Releases

Contributions, bug reports, and ideas are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for local commands across each component, release tag conventions (`v*` for web, `py-v*` for Python, `r-v*` for R, `qgis-v*` for QGIS), and guidelines. Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

## License & Author

MIT License - see [LICENSE](LICENSE). Created by [Jakub Pacocha](https://www.jakubpacocha.com/).
