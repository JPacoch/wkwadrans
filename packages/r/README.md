# wkwadrans (R)

[![r-universe status](https://jpacoch.r-universe.dev/badges/wkwadrans)](https://jpacoch.r-universe.dev/wkwadrans)

Fast 15-minute city street-network accessibility, multi-ring isochrones, and parallel POI scoring for R and [`sf`](https://r-spatial.github.io/sf/), powered by Rust (`wkwadrans-core`) via [`extendr`](https://extendr.rs/). Part of [w kwadrans](https://wkwadrans.jakubpacocha.com).

## Installation

### From [r-universe](https://jpacoch.r-universe.dev/wkwadrans) (recommended - pre-built Windows, macOS & Linux binaries, no Rust needed)

```r
install.packages(
  "wkwadrans",
  repos = c("https://jpacoch.r-universe.dev", "https://cloud.r-project.org")
)
```

### From GitHub (requires Rust `cargo` & `rustc >= 1.82`)

```r
# install.packages("remotes")
remotes::install_github("JPacoch/wkwadrans", subdir = "packages/r")
```

## Quickstart

```r
library(wkwadrans)
library(sf)

# Load a prebuilt Polish city OR build any area worldwide
net <- wk_load_city("bydgoszcz")
# net <- wk_from_place("Toruń, Poland")
# net <- wk_from_boundary("municipality.gpkg")
# net <- wk_from_pbf("kujawsko-pomorskie-latest.osm.pbf", boundary = "torun.shp")
# net <- wk_from_edges(my_streets_sf)

# Single-origin 15-minute reach, multi-ring isochrones, and QGIS GeoPackage export
res   <- wk_reach(net, lon = 18.00028, lat = 53.12195, mode = "walk", minutes = 15)
summary(res)

edges <- wk_edges(res)                                         # sf LINESTRING
iso   <- wk_isochrones(res, minutes = c(5, 10, 15))            # sf POLYGON (buffer or concave)
pois  <- wk_pois(res)                                          # sf POINT (parks deduplicated)
wk_write_gpkg(res, "bydgoszcz_stary_rynek_15min.gpkg")

# Parallel batch scoring across thousands of origins (auto-reprojects any CRS, e.g. EPSG:2180)
buildings <- st_read("buildings.gpkg", quiet = TRUE)
scored <- wk_score_points(net, buildings, mode = "walk", minutes = 15)

# Attach custom user POIs (points OR polygons with automatic perimeter sampling)
schools <- st_read("schools.gpkg", quiet = TRUE)
wk_attach_pois(net, schools, category = "school")

# Sparse parallel Origin-Destination travel-time matrix
od <- wk_travel_time_matrix(net, origins_sf, dests_sf, mode = "bike", max_minutes = 15)
```

## Preparing a CRAN Submission Tarball (Offline Vendored Rust Crates)

```bash
bash packages/r/tools/vendor.sh
R CMD build packages/r
R CMD check --as-cran wkwadrans_0.1.0.tar.gz
```
