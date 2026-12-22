## Test environments

* GitHub Actions (Ubuntu 24.04, R 4.6.2): 0 errors | 0 warnings | 0 notes
* GitHub Actions (macOS 15, R 4.6.2): 0 errors | 0 warnings | 0 notes
* GitHub Actions (Windows Server 2022, R 4.6.2): 0 errors | 0 warnings | 0 notes
* win-builder (R-devel ucrt): 0 errors | 0 warnings | 1 note

## R CMD check results

0 errors | 0 warnings | 1 note

* This is a new release.
* Compiled code uses Rust via `extendr-api` (>= 0.9) with vendored dependencies
  packed in `src/rust/vendor.tar.xz` (including `osmpbf` for local `.osm.pbf`
  parsing and `rayon` for bounded parallel batch routing) so installation works
  100% offline on CRAN check machines without network access.
* The words `isochrones` and `reachability` in `DESCRIPTION` are standard GIS
  terminology.

## Downstream dependencies

None (new package).
