"""Pure-Python Dijkstra routing, frontier clipping, batch scoring, and OD matrices.

Matches `crates/wkwadrans-core/src/routing.rs` semantics including exact
partial frontier clipping and multi-entrance `entity_id` park deduplication.
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from .wkwg import CsrGraph, PoiIndex, WkwadransError

ProgressFn = Optional[Callable[[int, int], None]]
CancelFn = Optional[Callable[[], bool]]


@dataclass
class ReachedPoi:
    entity_id: int
    category: str
    lon: float
    lat: float
    travel_time_s: float
    name: str


@dataclass
class ReachResult:
    mode: str
    start_lon: float
    start_lat: float
    snapped_lon: float
    snapped_lat: float
    snap_distance_m: float
    max_seconds: float
    total_reached_m: float
    edge_from_lon: List[float]
    edge_from_lat: List[float]
    edge_to_lon: List[float]
    edge_to_lat: List[float]
    edge_t_start: List[float]
    edge_t_end: List[float]
    edge_class: List[int]
    edge_length_m: List[float]
    pois: List[ReachedPoi]
    categories: List[str]
    category_counts: Dict[str, int]

    @property
    def reached_km(self) -> float:
        return self.total_reached_m / 1000.0

    @property
    def edge_count(self) -> int:
        return len(self.edge_from_lon)

    @property
    def poi_count(self) -> int:
        return len(self.pois)


@dataclass
class BatchScoreResult:
    categories: List[str]
    snapped: List[bool]
    snap_distance_m: List[float]
    reached_km: List[float]
    counts: List[List[int]]
    nearest_s: List[List[float]]
    categories_reached: List[int]


@dataclass
class OdMatrixResult:
    origin_idx: List[int]
    dest_idx: List[int]
    travel_time_s: List[float]


def _dijkstra(
    graph: CsrGraph,
    start_node: int,
    max_seconds: float,
) -> Tuple[Dict[int, float], List[int]]:
    max_deci = int(math.floor(max_seconds * 10.0 + 1e-6))
    dist_deci: Dict[int, int] = {start_node: 0}
    settled: List[int] = []
    heap: List[Tuple[int, int]] = [(0, start_node)]
    head = graph.head
    to = graph.to
    time_deci = graph.time_deci
    heappop = heapq.heappop
    heappush = heapq.heappush
    dist_get = dist_deci.get

    while heap:
        d, u = heappop(heap)
        if d > dist_deci[u]:
            continue
        if d > max_deci:
            break
        settled.append(u)
        e_start = head[u]
        e_end = head[u + 1]
        for e in range(e_start, e_end):
            nd = d + time_deci[e]
            if nd > max_deci:
                continue
            v = to[e]
            prev = dist_get(v)
            if prev is None or nd < prev:
                dist_deci[v] = nd
                heappush(heap, (nd, v))

    dist = {u: d * 0.1 for u, d in dist_deci.items()}
    return dist, settled


def compute_reach(
    graph: CsrGraph,
    pois: PoiIndex,
    lon: float,
    lat: float,
    max_seconds: float = 900.0,
    max_snap_m: float = 250.0,
) -> ReachResult:
    if not (math.isfinite(lon) and math.isfinite(lat)) or max_seconds <= 0.0:
        raise WkwadransError("Origin lon/lat must be finite and max_seconds must be > 0.")

    snapped = graph.snap(lon, lat, max_snap_m)
    if snapped is None:
        far = graph.snap(lon, lat, 50_000.0)
        dist_txt = f"{far[1]:.0f} m" if far is not None else "> 50 km"
        raise WkwadransError(
            f"Origin ({lon:.5f}, {lat:.5f}) is {dist_txt} from the street network (max {max_snap_m:.0f} m)."
        )
    start_node, snap_dist_m = snapped
    dist, settled = _dijkstra(graph, start_node, max_seconds)

    head = graph.head
    to = graph.to
    time_deci = graph.time_deci
    edge_class_arr = graph.edge_class
    edge_flags = graph.edge_flags
    lon_e5 = graph.lon_e5
    lat_e5 = graph.lat_e5
    xs = graph.xs
    ys = graph.ys
    dist_get = dist.get
    inf = float("inf")

    edge_from_lon: List[float] = []
    edge_from_lat: List[float] = []
    edge_to_lon: List[float] = []
    edge_to_lat: List[float] = []
    edge_t_start: List[float] = []
    edge_t_end: List[float] = []
    edge_class: List[int] = []
    edge_length_m: List[float] = []
    total_reached_m = 0.0

    for u in settled:
        du = dist[u]
        ulon = lon_e5[u] * 1e-5
        ulat = lat_e5[u] * 1e-5
        ux = xs[u]
        uy = ys[u]
        for e in range(head[u], head[u + 1]):
            v = to[e]
            dv = dist_get(v, inf)
            if (edge_flags[e] & 1) and (dv < du or (dv == du and v < u)):
                continue
            dt = time_deci[e] * 0.1
            vlon = lon_e5[v] * 1e-5
            vlat = lat_e5[v] * 1e-5
            full_len = math.hypot(xs[v] - ux, ys[v] - uy)
            t_end = du + dt
            if t_end <= max_seconds:
                edge_from_lon.append(ulon)
                edge_from_lat.append(ulat)
                edge_to_lon.append(vlon)
                edge_to_lat.append(vlat)
                edge_t_start.append(du)
                edge_t_end.append(t_end)
                edge_class.append(edge_class_arr[e])
                edge_length_m.append(full_len)
                total_reached_m += full_len
            elif du < max_seconds and dt > 0.0:
                frac = min(1.0, max(0.0, (max_seconds - du) / dt))
                if frac > 1e-4:
                    clip_len = full_len * frac
                    edge_from_lon.append(ulon)
                    edge_from_lat.append(ulat)
                    edge_to_lon.append(ulon + (vlon - ulon) * frac)
                    edge_to_lat.append(ulat + (vlat - ulat) * frac)
                    edge_t_start.append(du)
                    edge_t_end.append(max_seconds)
                    edge_class.append(edge_class_arr[e])
                    edge_length_m.append(clip_len)
                    total_reached_m += clip_len

    # Deduplicate multi-entrance entities (e.g. parks, campuses)
    lookup = pois.lookup(graph.mode)
    is_walk = graph.mode == "walk"
    best_by_entity: Dict[int, Tuple[float, int]] = {}
    items = pois.items
    for u in settled:
        bucket = lookup.get(u)
        if bucket is None:
            continue
        du = dist[u]
        for poi_idx in bucket:
            it = items[poi_idx]
            snap_s = it.walk_snap_s if is_walk else it.bike_snap_s
            if snap_s < 0.0:
                continue
            t_hit = du + snap_s
            if t_hit > max_seconds:
                continue
            prev = best_by_entity.get(it.entity_id)
            if prev is None or t_hit < prev[0]:
                best_by_entity[it.entity_id] = (t_hit, poi_idx)

    cat_names = list(pois.categories)
    counts = {c: 0 for c in cat_names}
    reached_pois: List[ReachedPoi] = []
    for eid, (t_hit, poi_idx) in best_by_entity.items():
        it = items[poi_idx]
        cname = cat_names[it.cat_idx] if it.cat_idx < len(cat_names) else "unknown"
        if cname in counts:
            counts[cname] += 1
        reached_pois.append(
            ReachedPoi(
                entity_id=eid,
                category=cname,
                lon=it.lon,
                lat=it.lat,
                travel_time_s=t_hit,
                name=it.name,
            )
        )
    reached_pois.sort(key=lambda p: p.travel_time_s)

    return ReachResult(
        mode=graph.mode,
        start_lon=lon,
        start_lat=lat,
        snapped_lon=graph.node_lon(start_node),
        snapped_lat=graph.node_lat(start_node),
        snap_distance_m=snap_dist_m,
        max_seconds=max_seconds,
        total_reached_m=total_reached_m,
        edge_from_lon=edge_from_lon,
        edge_from_lat=edge_from_lat,
        edge_to_lon=edge_to_lon,
        edge_to_lat=edge_to_lat,
        edge_t_start=edge_t_start,
        edge_t_end=edge_t_end,
        edge_class=edge_class,
        edge_length_m=edge_length_m,
        pois=reached_pois,
        categories=cat_names,
        category_counts=counts,
    )


def score_points_batch(
    graph: CsrGraph,
    pois: PoiIndex,
    origins: Sequence[Tuple[float, float]],
    max_seconds: float = 900.0,
    max_snap_m: float = 250.0,
    categories: Optional[Sequence[str]] = None,
    progress_cb: ProgressFn = None,
    cancel_cb: CancelFn = None,
) -> BatchScoreResult:
    if categories is None:
        selected = list(pois.categories)
    else:
        selected = []
        for c in categories:
            if c not in pois.categories:
                raise WkwadransError(f"Unknown POI category '{c}'.")
            selected.append(c)
    cat_to_slot = {pois.categories.index(c): idx for idx, c in enumerate(selected)}
    k = len(selected)
    total = len(origins)

    snapped_out: List[bool] = []
    snap_dist_out: List[float] = []
    reached_km_out: List[float] = []
    counts_out: List[List[int]] = []
    nearest_out: List[List[float]] = []
    cats_reached_out: List[int] = []

    lookup = pois.lookup(graph.mode)
    is_walk = graph.mode == "walk"
    items = pois.items
    head = graph.head
    to = graph.to
    time_deci = graph.time_deci
    edge_flags = graph.edge_flags
    xs = graph.xs
    ys = graph.ys
    inf = float("inf")
    nan = float("nan")

    for i, (lon, lat) in enumerate(origins):
        if cancel_cb is not None and cancel_cb():
            raise WkwadransError("Operation canceled by user.")
        if progress_cb is not None and (i == 0 or (i + 1) % 10 == 0 or i + 1 == total):
            progress_cb(i + 1, total)

        snap = graph.snap(lon, lat, max_snap_m) if (math.isfinite(lon) and math.isfinite(lat)) else None
        if snap is None:
            snapped_out.append(False)
            snap_dist_out.append(nan)
            reached_km_out.append(0.0)
            counts_out.append([0] * k)
            nearest_out.append([nan] * k)
            cats_reached_out.append(0)
            continue

        start_node, snap_m = snap
        dist, settled = _dijkstra(graph, start_node, max_seconds)
        dist_get = dist.get

        reached_m = 0.0
        for u in settled:
            du = dist[u]
            ux = xs[u]
            uy = ys[u]
            for e in range(head[u], head[u + 1]):
                v = to[e]
                dv = dist_get(v, inf)
                if (edge_flags[e] & 1) and (dv < du or (dv == du and v < u)):
                    continue
                dt = time_deci[e] * 0.1
                full_len = math.hypot(xs[v] - ux, ys[v] - uy)
                if du + dt <= max_seconds:
                    reached_m += full_len
                elif du < max_seconds and dt > 0.0:
                    frac = min(1.0, max(0.0, (max_seconds - du) / dt))
                    if frac > 1e-4:
                        reached_m += full_len * frac

        best_by_entity: Dict[int, Tuple[float, int]] = {}
        for u in settled:
            bucket = lookup.get(u)
            if bucket is None:
                continue
            du = dist[u]
            for poi_idx in bucket:
                it = items[poi_idx]
                slot = cat_to_slot.get(it.cat_idx)
                if slot is None:
                    continue
                snap_s = it.walk_snap_s if is_walk else it.bike_snap_s
                if snap_s < 0.0:
                    continue
                t_hit = du + snap_s
                if t_hit > max_seconds:
                    continue
                prev = best_by_entity.get(it.entity_id)
                if prev is None or t_hit < prev[0]:
                    best_by_entity[it.entity_id] = (t_hit, slot)

        row_counts = [0] * k
        row_nearest = [nan] * k
        for t_hit, slot in best_by_entity.values():
            row_counts[slot] += 1
            cur = row_nearest[slot]
            if math.isnan(cur) or t_hit < cur:
                row_nearest[slot] = t_hit

        snapped_out.append(True)
        snap_dist_out.append(snap_m)
        reached_km_out.append(reached_m / 1000.0)
        counts_out.append(row_counts)
        nearest_out.append(row_nearest)
        cats_reached_out.append(sum(1 for c in row_counts if c > 0))

    return BatchScoreResult(
        categories=selected,
        snapped=snapped_out,
        snap_distance_m=snap_dist_out,
        reached_km=reached_km_out,
        counts=counts_out,
        nearest_s=nearest_out,
        categories_reached=cats_reached_out,
    )


def travel_time_matrix(
    graph: CsrGraph,
    origins: Sequence[Tuple[float, float]],
    destinations: Sequence[Tuple[float, float]],
    max_seconds: float = 900.0,
    max_snap_m: float = 250.0,
    progress_cb: ProgressFn = None,
    cancel_cb: CancelFn = None,
) -> OdMatrixResult:
    base_speed = 4.8 / 3.6 if graph.mode == "walk" else 15.0 / 3.6
    dest_by_node: Dict[int, List[Tuple[int, float]]] = {}
    for d_idx, (dlon, dlat) in enumerate(destinations):
        if not (math.isfinite(dlon) and math.isfinite(dlat)):
            continue
        snap = graph.snap(dlon, dlat, max_snap_m)
        if snap is None:
            continue
        d_node, d_dist = snap
        d_snap_s = d_dist / base_speed
        bucket = dest_by_node.get(d_node)
        if bucket is None:
            dest_by_node[d_node] = [(d_idx, d_snap_s)]
        else:
            bucket.append((d_idx, d_snap_s))

    out_o: List[int] = []
    out_d: List[int] = []
    out_t: List[float] = []
    total = len(origins)

    for o_idx, (olon, olat) in enumerate(origins):
        if cancel_cb is not None and cancel_cb():
            raise WkwadransError("Operation canceled by user.")
        if progress_cb is not None and (o_idx == 0 or (o_idx + 1) % 10 == 0 or o_idx + 1 == total):
            progress_cb(o_idx + 1, total)
        if not (math.isfinite(olon) and math.isfinite(olat)):
            continue
        snap = graph.snap(olon, olat, max_snap_m)
        if snap is None:
            continue
        o_node, o_dist = snap
        o_snap_s = o_dist / base_speed
        rem = max_seconds - o_snap_s
        if rem < 0.0:
            continue
        dist, settled = _dijkstra(graph, o_node, rem)
        pairs: List[Tuple[int, float]] = []
        for u in settled:
            dbucket = dest_by_node.get(u)
            if dbucket is None:
                continue
            du = dist[u]
            for d_idx, d_snap_s in dbucket:
                tot = o_snap_s + du + d_snap_s
                if tot <= max_seconds:
                    pairs.append((d_idx, tot))
        pairs.sort(key=lambda item: item[0])
        for d_idx, tot in pairs:
            out_o.append(o_idx)
            out_d.append(d_idx)
            out_t.append(tot)

    return OdMatrixResult(origin_idx=out_o, dest_idx=out_d, travel_time_s=out_t)
