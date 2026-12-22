# `wkwadrans-core`

Pure Rust street-network routing, 15-minute accessibility scoring, and OpenStreetMap graph-building engine shared across the `w kwadrans` ecosystem (Python PyO3 and R `extendr` bindings today; optional QGIS/WASM backends next).

## Features

- **`WKWG` v1 binary CSR codec** ([spec](../../docs/format-wkwg.md)): reads and writes raw or deterministic gzip-compressed `.bin.gz` street graphs compatible with the web app.
- **Fast spatial snapping:** compact CSR `SpatialGrid` index (~120 m cells) snapping arbitrary WGS84 coordinates in < 0.05 ms.
- **Single-origin reach & frontier clipping:** binary-heap Dijkstra with exact partial-edge clipping at `max_seconds` and multi-entrance `entity_id` POI deduplication (parks, campuses).
- **Parallel batch scoring & OD matrices:** Rayon-parallelized `score_points_batch` and `travel_time_matrix` using thread-local reusable scratchpads with O(1) stamp resets (~1,000 origins in 502k-node Warsaw in ~85 ms).
- **Graph builders:**
  - `build_graph_from_polylines` - build a routable graph from any custom vector street layer (scenario testing).
  - `build_from_pbf` (default `pbf` feature) - native multi-threaded `.osm.pbf` parser via `osmpbf` (no `libosmium` C++ dependency) with pedestrian/cycling speeds, `oneway:bicycle`, surface penalties, and park multipolygon perimeter sampling.

## Running Tests

```bash
cargo test --manifest-path crates/wkwadrans-core/Cargo.toml --release
```
