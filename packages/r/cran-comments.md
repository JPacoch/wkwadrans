## R CMD check results

0 errors | 0 warnings | 1 note

* This is a new release.
* Compiled code uses Rust via `extendr-api` with vendored dependencies packed
  in `src/rust/vendor.tar.xz` (including `osmpbf` for local `.osm.pbf` parsing
  and `rayon` for bounded parallel batch routing) so installation works 100%
  offline on CRAN check machines without network access.

## Downstream dependencies

None (new package).
