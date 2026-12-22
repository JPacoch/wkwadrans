# `WKWG` v1 Binary Street-Graph Format Specification

All components of **w kwadrans** (Web App, Rust core, Python & R SDKs, and future QGIS integration) share the same compact binary Compressed Sparse Row (CSR) street-graph format so city datasets are built once and loaded in milliseconds with zero JSON parsing.

## File Naming & Compression

- Uncompressed: `graph-walk.bin` / `graph-bike.bin`
- Gzip-compressed (recommended for distribution): `graph-walk.bin.gz` / `graph-bike.bin.gz` (RFC 1952 gzip, deterministic `mtime = 0`, compression level 9)
- Portable multi-mode archive (`.wkw`): standard ZIP container holding:
  - `manifest.json` (`DEFLATED`) - format metadata (`name`, `modes`, `bbox`)
  - `graph-walk.bin.gz` (`STORED`) - optional pedestrian graph
  - `graph-bike.bin.gz` (`STORED`) - optional cycling graph
  - `pois.json` (`DEFLATED`) - normalized, pre-snapped POI index

Readers detect gzip automatically via the leading magic bytes `0x1F 0x8B` before parsing the `WKWG` payload.

## Binary Layout (Little-Endian, 4-Byte Aligned)

### Header (24 bytes)

| Offset | Type | Field | Description |
| ---: | :--- | :--- | :--- |
| `0` | `[u8; 4]` | `magic` | ASCII `WKWG` (`0x57 0x4B 0x57 0x47`) |
| `4` | `u32` | `version` | Format version (`1`) |
| `8` | `u32` | `node_count` (`N`) | Number of graph nodes |
| `12` | `u32` | `edge_count` (`E`) | Number of directed edges |
| `16` | `u32` | `flags` | Bit `0`: `0` = walk, `1` = bike |
| `20` | `u32` | `reserved` | Reserved (`0`) |

### Body Sections

Every variable-length section is zero-padded to a 4-byte boundary so typed arrays (`Int32Array`, `Uint16Array`, `Uint8Array`) can be mapped directly onto the decoded `ArrayBuffer` without copying.

| Order | Type | Length | Semantics |
| ---: | :--- | :--- | :--- |
| 1 | `i32[N]` | `4 * N` bytes | `lon_e5`: node longitude × `100_000` (~1.1 m precision) |
| 2 | `i32[N]` | `4 * N` bytes | `lat_e5`: node latitude × `100_000` (~1.1 m precision) |
| 3 | `i32[N + 1]` | `4 * (N + 1)` bytes | `head`: CSR row offsets (`head[0] == 0`, `head[N] == E`) |
| 4 | `i32[E]` | `4 * E` bytes | `to`: target node index (`0 <= to[e] < N`) |
| 5 | `u16[E]` | `align4(2 * E)` bytes | `time_deci`: edge traversal time in tenths of a second (`1..65535`, i.e., `0.1 s` to `6553.5 s`) |
| 6 | `u8[E]` | `align4(E)` bytes | `edge_class`: `0` = major arterial, `1` = urban/residential, `2` = footway/cycleway/path, `3` = track/steps |
| 7 | `u8[E]` | `align4(E)` bytes | `edge_flags`: bit `0` = `1` if reverse edge `(v -> u)` exists in graph (precomputed for O(1) rendering/length deduplication) |

## Companion `pois.json` Schema

```json
{
  "categories": ["coffee", "bakery", "restaurant", "transit", "parks", "grocery", "pharmacy", "playground"],
  "entityCount": 2881,
  "items": [
    [0, 42, 18.00045, 53.12210, 12345, 3.2, 6789, 1.1, "Kawiarnia Przykładowa"]
  ]
}
```

Each tuple in `items` encodes:
`[categoryIndex, entityId, lon, lat, walkNodeIdx, walkSnapSeconds, bikeNodeIdx, bikeSnapSeconds, name]`

Multiple access points (for example, entrances and perimeter sample points of a large park or campus) share the same `entityId` so routing engines count each physical entity strictly once at its earliest arrival time.
