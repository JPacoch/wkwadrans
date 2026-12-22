"""Pure-Python WKWG v1 binary CSR codec, spatial grid, and POI index.

Zero external dependencies (Python stdlib only). Binary layout matches
`docs/format-wkwg.md` and `crates/wkwadrans-core` byte-for-byte.
"""

from __future__ import annotations

import array
import gzip
import io
import json
import math
import struct
import sys
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Tuple

WKWG_MAGIC = b"WKWG"
WKWG_VERSION = 1
WALK_SPEED_MPS = 4.8 / 3.6
BIKE_SPEED_MPS = 15.0 / 3.6
DEFAULT_CATEGORIES: Tuple[str, ...] = (
    "coffee",
    "bakery",
    "restaurant",
    "transit",
    "parks",
    "grocery",
    "pharmacy",
    "playground",
)


class WkwadransError(Exception):
    """Domain error raised by the w kwadrans routing and data engine."""


def _align4(n: int) -> int:
    return (n + 3) & ~3


def _from_le_bytes(typecode: str, buf: memoryview) -> array.array:
    arr = array.array(typecode)
    arr.frombytes(buf)
    if sys.byteorder != "little":
        arr.byteswap()
    return arr


def _to_le_bytes(arr: array.array) -> bytes:
    if sys.byteorder == "little":
        return arr.tobytes()
    copy = array.array(arr.typecode, arr)
    copy.byteswap()
    return copy.tobytes()


class LocalProjection:
    """Local equirectangular metric projection matching crates/wkwadrans-core."""

    __slots__ = ("center_lon", "center_lat", "kx", "ky")

    def __init__(self, center_lon: float, center_lat: float) -> None:
        self.center_lon = float(center_lon)
        self.center_lat = float(center_lat)
        self.kx = 111_320.0 * math.cos(math.radians(self.center_lat))
        self.ky = 110_574.0

    @classmethod
    def from_bbox(cls, bbox: Tuple[float, float, float, float]) -> "LocalProjection":
        return cls((bbox[0] + bbox[2]) * 0.5, (bbox[1] + bbox[3]) * 0.5)

    def to_xy(self, lon: float, lat: float) -> Tuple[float, float]:
        return ((lon - self.center_lon) * self.kx, (lat - self.center_lat) * self.ky)

    def dist_m(self, lon1: float, lat1: float, lon2: float, lat2: float) -> float:
        return math.hypot((lon2 - lon1) * self.kx, (lat2 - lat1) * self.ky)


class SpatialGrid:
    """Uniform ~120 m spatial grid for sub-millisecond nearest-node snapping."""

    __slots__ = ("min_x", "min_y", "cell_size", "cols", "rows", "cells")

    def __init__(
        self,
        xs: array.array,
        ys: array.array,
        cell_size: float = 120.0,
    ) -> None:
        n = len(xs)
        self.cell_size = float(cell_size)
        if n == 0:
            self.min_x = 0.0
            self.min_y = 0.0
            self.cols = 0
            self.rows = 0
            self.cells: Dict[int, List[int]] = {}
            return

        min_x = min(xs)
        max_x = max(xs)
        min_y = min(ys)
        max_y = max(ys)
        cols = max(1, int((max_x - min_x) / cell_size) + 1)
        rows = max(1, int((max_y - min_y) / cell_size) + 1)
        inv = 1.0 / cell_size

        cells: Dict[int, List[int]] = {}
        for i in range(n):
            cx = int((xs[i] - min_x) * inv)
            if cx < 0:
                cx = 0
            elif cx >= cols:
                cx = cols - 1
            cy = int((ys[i] - min_y) * inv)
            if cy < 0:
                cy = 0
            elif cy >= rows:
                cy = rows - 1
            cid = cy * cols + cx
            bucket = cells.get(cid)
            if bucket is None:
                cells[cid] = [i]
            else:
                bucket.append(i)

        self.min_x = float(min_x)
        self.min_y = float(min_y)
        self.cols = cols
        self.rows = rows
        self.cells = cells

    def nearest(
        self,
        qx: float,
        qy: float,
        xs: array.array,
        ys: array.array,
        max_dist_m: float,
    ) -> Optional[Tuple[int, float]]:
        if self.cols == 0 or self.rows == 0:
            return None
        inv = 1.0 / self.cell_size
        cx0 = int(math.floor((qx - self.min_x) * inv))
        cy0 = int(math.floor((qy - self.min_y) * inv))
        max_r = int(math.ceil(max_dist_m * inv)) + 1
        best_sq = max_dist_m * max_dist_m
        best_node = -1
        cols = self.cols
        rows = self.rows
        cells = self.cells

        for r in range(max_r + 1):
            if best_node >= 0 and r > 0:
                min_ring = (r - 1) * self.cell_size
                if min_ring * min_ring > best_sq:
                    break

            y_min = max(0, cy0 - r)
            y_max = min(rows - 1, cy0 + r)
            x_min = max(0, cx0 - r)
            x_max = min(cols - 1, cx0 + r)

            for cy in range(y_min, y_max + 1):
                row_off = cy * cols
                on_y_border = cy == cy0 - r or cy == cy0 + r
                for cx in range(x_min, x_max + 1):
                    if r > 0 and not on_y_border and cx != cx0 - r and cx != cx0 + r:
                        continue
                    bucket = cells.get(row_off + cx)
                    if bucket is None:
                        continue
                    for nid in bucket:
                        dx = xs[nid] - qx
                        dy = ys[nid] - qy
                        d2 = dx * dx + dy * dy
                        if d2 <= best_sq:
                            best_sq = d2
                            best_node = nid

        if best_node < 0:
            return None
        return (best_node, math.sqrt(best_sq))


class CsrGraph:
    """Compact CSR street network matching WKWG v1 binary layout."""

    __slots__ = (
        "mode",
        "node_count",
        "edge_count",
        "lon_e5",
        "lat_e5",
        "head",
        "to",
        "time_deci",
        "edge_class",
        "edge_flags",
        "bbox",
        "proj",
        "xs",
        "ys",
        "grid",
    )

    def __init__(
        self,
        mode: str,
        lon_e5: array.array,
        lat_e5: array.array,
        head: array.array,
        to: array.array,
        time_deci: array.array,
        edge_class: array.array,
        edge_flags: array.array,
    ) -> None:
        if mode not in ("walk", "bike"):
            raise WkwadransError(f"Unsupported travel mode '{mode}'. Expected 'walk' or 'bike'.")
        self.mode = mode
        self.node_count = len(lon_e5)
        self.edge_count = len(to)
        self.lon_e5 = lon_e5
        self.lat_e5 = lat_e5
        self.head = head
        self.to = to
        self.time_deci = time_deci
        self.edge_class = edge_class
        self.edge_flags = edge_flags

        if self.node_count > 0:
            self.bbox = (
                min(lon_e5) * 1e-5,
                min(lat_e5) * 1e-5,
                max(lon_e5) * 1e-5,
                max(lat_e5) * 1e-5,
            )
        else:
            self.bbox = (0.0, 0.0, 0.0, 0.0)

        self.proj = LocalProjection.from_bbox(self.bbox)
        cx = self.proj.center_lon
        cy = self.proj.center_lat
        kx = self.proj.kx
        ky = self.proj.ky
        self.xs = array.array("f", ((lon_e5[i] * 1e-5 - cx) * kx for i in range(self.node_count)))
        self.ys = array.array("f", ((lat_e5[i] * 1e-5 - cy) * ky for i in range(self.node_count)))
        self.grid = SpatialGrid(self.xs, self.ys, 120.0)

    def snap(self, lon: float, lat: float, max_dist_m: float) -> Optional[Tuple[int, float]]:
        qx, qy = self.proj.to_xy(lon, lat)
        return self.grid.nearest(qx, qy, self.xs, self.ys, max_dist_m)

    def node_lon(self, idx: int) -> float:
        return self.lon_e5[idx] * 1e-5

    def node_lat(self, idx: int) -> float:
        return self.lat_e5[idx] * 1e-5

    def edge_length_m(self, u: int, v: int) -> float:
        return math.hypot(self.xs[v] - self.xs[u], self.ys[v] - self.ys[u])

    @classmethod
    def from_bytes(cls, raw: bytes) -> "CsrGraph":
        if len(raw) >= 2 and raw[0] == 0x1F and raw[1] == 0x8B:
            raw = gzip.decompress(raw)
        if len(raw) < 24:
            raise WkwadransError("WKWG payload is too short (< 24 bytes).")
        magic, version, node_count, edge_count, flags, _reserved = struct.unpack_from("<4sIIIII", raw, 0)
        if magic != WKWG_MAGIC:
            raise WkwadransError(f"Invalid WKWG magic bytes: {magic!r}")
        if version != WKWG_VERSION:
            raise WkwadransError(f"Unsupported WKWG version: {version}")
        mode = "bike" if (flags & 1) else "walk"

        mv = memoryview(raw)
        off = 24
        n_bytes = 4 * node_count
        lon_e5 = _from_le_bytes("i", mv[off : off + n_bytes])
        off += n_bytes
        lat_e5 = _from_le_bytes("i", mv[off : off + n_bytes])
        off += n_bytes
        head_bytes = 4 * (node_count + 1)
        head = _from_le_bytes("i", mv[off : off + head_bytes])
        off += head_bytes
        e_bytes = 4 * edge_count
        to = _from_le_bytes("i", mv[off : off + e_bytes])
        off += e_bytes
        td_bytes = 2 * edge_count
        time_deci = _from_le_bytes("H", mv[off : off + td_bytes])
        off += _align4(td_bytes)
        edge_class = _from_le_bytes("B", mv[off : off + edge_count])
        off += _align4(edge_count)
        edge_flags = _from_le_bytes("B", mv[off : off + edge_count])
        off += _align4(edge_count)

        if off > len(raw):
            raise WkwadransError("Truncated WKWG binary payload.")
        return cls(mode, lon_e5, lat_e5, head, to, time_deci, edge_class, edge_flags)

    def to_wkwg_bytes(self) -> bytes:
        flags = 1 if self.mode == "bike" else 0
        header = struct.pack(
            "<4sIIIII",
            WKWG_MAGIC,
            WKWG_VERSION,
            self.node_count,
            self.edge_count,
            flags,
            0,
        )
        parts = [
            header,
            _to_le_bytes(self.lon_e5),
            _to_le_bytes(self.lat_e5),
            _to_le_bytes(self.head),
            _to_le_bytes(self.to),
        ]
        td = _to_le_bytes(self.time_deci)
        parts.append(td)
        td_pad = _align4(len(td)) - len(td)
        if td_pad:
            parts.append(b"\x00" * td_pad)

        ec = _to_le_bytes(self.edge_class)
        parts.append(ec)
        ec_pad = _align4(len(ec)) - len(ec)
        if ec_pad:
            parts.append(b"\x00" * ec_pad)

        ef = _to_le_bytes(self.edge_flags)
        parts.append(ef)
        ef_pad = _align4(len(ef)) - len(ef)
        if ef_pad:
            parts.append(b"\x00" * ef_pad)
        return b"".join(parts)

    def to_wkwg_gzip_bytes(self) -> bytes:
        buf = io.BytesIO()
        with gzip.GzipFile(filename="", mode="wb", fileobj=buf, compresslevel=9, mtime=0) as gz:
            gz.write(self.to_wkwg_bytes())
        return buf.getvalue()


@dataclass
class PoiItem:
    cat_idx: int
    entity_id: int
    lon: float
    lat: float
    walk_node: int
    walk_snap_s: float
    bike_node: int
    bike_snap_s: float
    name: str


class PoiIndex:
    """Normalized, entity-deduplicated POI store with per-node lookup tables."""

    def __init__(
        self,
        categories: List[str],
        entity_count: int,
        items: List[PoiItem],
        walk_node_count: int = 0,
        bike_node_count: int = 0,
    ) -> None:
        self.categories = list(categories)
        self.entity_count = int(entity_count)
        self.items = list(items)
        self.walk_lookup: Dict[int, List[int]] = {}
        self.bike_lookup: Dict[int, List[int]] = {}
        self.rebuild_lookups(walk_node_count, bike_node_count)

    @classmethod
    def empty(cls) -> "PoiIndex":
        return cls(list(DEFAULT_CATEGORIES), 0, [])

    def rebuild_lookups(self, walk_node_count: int, bike_node_count: int) -> None:
        w_map: Dict[int, List[int]] = {}
        b_map: Dict[int, List[int]] = {}
        for idx, it in enumerate(self.items):
            if 0 <= it.walk_node < walk_node_count:
                bucket = w_map.get(it.walk_node)
                if bucket is None:
                    w_map[it.walk_node] = [idx]
                else:
                    bucket.append(idx)
            if 0 <= it.bike_node < bike_node_count:
                bucket = b_map.get(it.bike_node)
                if bucket is None:
                    b_map[it.bike_node] = [idx]
                else:
                    bucket.append(idx)
        self.walk_lookup = w_map
        self.bike_lookup = b_map

    def lookup(self, mode: str) -> Dict[int, List[int]]:
        return self.walk_lookup if mode == "walk" else self.bike_lookup

    def category_index(self, name: str) -> Optional[int]:
        try:
            return self.categories.index(name)
        except ValueError:
            return None

    @classmethod
    def from_json_bytes(
        cls,
        raw: bytes,
        walk_node_count: int,
        bike_node_count: int,
    ) -> "PoiIndex":
        data = json.loads(raw.decode("utf-8"))
        categories = [str(c) for c in data.get("categories", DEFAULT_CATEGORIES)]
        raw_items = data.get("items", [])
        items: List[PoiItem] = []
        max_eid = -1
        for row in raw_items:
            eid = int(row[1])
            if eid > max_eid:
                max_eid = eid
            items.append(
                PoiItem(
                    cat_idx=int(row[0]),
                    entity_id=eid,
                    lon=float(row[2]),
                    lat=float(row[3]),
                    walk_node=int(row[4]),
                    walk_snap_s=float(row[5]),
                    bike_node=int(row[6]),
                    bike_snap_s=float(row[7]),
                    name=str(row[8]) if len(row) > 8 and row[8] is not None else "",
                )
            )
        entity_count = max(int(data.get("entityCount", 0)), max_eid + 1)
        return cls(categories, entity_count, items, walk_node_count, bike_node_count)

    def to_json_bytes(self) -> bytes:
        payload = {
            "categories": self.categories,
            "entityCount": self.entity_count,
            "items": [
                [
                    it.cat_idx,
                    it.entity_id,
                    round(it.lon, 5),
                    round(it.lat, 5),
                    it.walk_node,
                    round(it.walk_snap_s, 1),
                    it.bike_node,
                    round(it.bike_snap_s, 1),
                    it.name,
                ]
                for it in self.items
            ],
        }
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    def attach_custom(
        self,
        category: str,
        entries: Sequence[Tuple[int, float, float, str]],
        walk_graph: Optional[CsrGraph],
        bike_graph: Optional[CsrGraph],
        max_snap_m: float = 250.0,
        replace_category: bool = False,
    ) -> int:
        cat_idx = self.category_index(category)
        if cat_idx is None:
            cat_idx = len(self.categories)
            self.categories.append(category)
        elif replace_category:
            self.items = [it for it in self.items if it.cat_idx != cat_idx]

        group_to_eid: Dict[int, int] = {}
        added = 0
        for group_id, lon, lat, name in entries:
            w_node = -1
            w_snap = -1.0
            if walk_graph is not None:
                res = walk_graph.snap(lon, lat, max_snap_m)
                if res is not None:
                    w_node = res[0]
                    w_snap = res[1] / WALK_SPEED_MPS
            b_node = -1
            b_snap = -1.0
            if bike_graph is not None:
                res = bike_graph.snap(lon, lat, max_snap_m)
                if res is not None:
                    b_node = res[0]
                    b_snap = res[1] / BIKE_SPEED_MPS
            if w_node < 0 and b_node < 0:
                continue

            eid = group_to_eid.get(group_id)
            if eid is None:
                eid = self.entity_count
                self.entity_count += 1
                group_to_eid[group_id] = eid
            self.items.append(
                PoiItem(
                    cat_idx=cat_idx,
                    entity_id=eid,
                    lon=float(lon),
                    lat=float(lat),
                    walk_node=w_node,
                    walk_snap_s=float(w_snap),
                    bike_node=b_node,
                    bike_snap_s=float(b_snap),
                    name=str(name or ""),
                )
            )
            added += 1

        self.rebuild_lookups(
            walk_graph.node_count if walk_graph is not None else 0,
            bike_graph.node_count if bike_graph is not None else 0,
        )
        return added
