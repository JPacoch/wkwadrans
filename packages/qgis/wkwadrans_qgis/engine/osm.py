"""OSM tag rules, Nominatim/Overpass downloader, and pure-Python graph builder.

Mirrors `crates/wkwadrans-core/src/builder.rs` so networks built in QGIS without
the optional Rust accelerator follow identical walking/cycling speeds, one-way
bicycle rules, island pruning, and multi-entrance park sampling.
"""

from __future__ import annotations

import array
import hashlib
import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from .wkwg import (
    BIKE_SPEED_MPS,
    DEFAULT_CATEGORIES,
    WALK_SPEED_MPS,
    CsrGraph,
    LocalProjection,
    PoiIndex,
    PoiItem,
    WkwadransError,
)

USER_AGENT = "wkwadrans-qgis/0.1.0 (+https://github.com/JPacoch/wkwadrans)"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
OVERPASS_MIRRORS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)
MAX_OVERPASS_AREA_KM2 = 300.0

_BLOCKED_HW = frozenset(
    {
        "proposed",
        "construction",
        "abandoned",
        "razed",
        "demolished",
        "disused",
        "bus_guideway",
        "raceway",
        "elevator",
        "escalator",
        "rest_area",
        "services",
        "platform",
        "bus_stop",
        "street_lamp",
        "crossing",
        "give_way",
        "milestone",
        "speed_camera",
        "turning_circle",
        "turning_loop",
        "mini_roundabout",
        "passing_place",
        "stop",
        "traffic_signals",
        "corridor",
    }
)
_YES_VALS = frozenset({"yes", "designated", "permissive", "official", "destination"})
_NO_VALS = frozenset({"no", "private", "military", "restricted"})
_ROUGH_SURF = frozenset(
    {
        "unpaved",
        "dirt",
        "earth",
        "grass",
        "ground",
        "mud",
        "sand",
        "woodchips",
        "pebblestone",
        "gravel",
        "cobblestone",
    }
)
_MILD_SURF = frozenset(
    {
        "compacted",
        "fine_gravel",
        "sett",
        "unhewn_cobblestone",
        "paving_stones",
        "grass_paver",
    }
)


def road_class_of(hw: str) -> int:
    if hw in (
        "trunk",
        "trunk_link",
        "primary",
        "primary_link",
        "secondary",
        "secondary_link",
        "tertiary",
        "tertiary_link",
    ):
        return 0
    if hw in ("unclassified", "residential", "living_street", "service", "road"):
        return 1
    if hw in ("footway", "pedestrian", "path", "cycleway", "bridleway"):
        return 2
    return 3


def eval_walk_tags(tags: Dict[str, str]) -> Optional[float]:
    hw = tags.get("highway")
    if not hw or hw in _BLOCKED_HW:
        return None
    if tags.get("indoor") == "yes":
        return None
    if tags.get("area") == "yes" and hw not in ("pedestrian", "footway", "living_street"):
        return None

    foot = tags.get("foot", "")
    access = tags.get("access", "")
    if foot in _NO_VALS:
        return None
    if access in _NO_VALS and foot not in _YES_VALS:
        return None
    if hw in ("motorway", "motorway_link"):
        return None
    if hw in ("trunk", "trunk_link") or tags.get("motorroad") == "yes":
        sidewalk = tags.get("sidewalk", "")
        if foot not in _YES_VALS and sidewalk not in ("yes", "both", "left", "right"):
            return None
    if hw == "cycleway" and foot not in _YES_VALS and tags.get("segregated") not in ("yes", "no"):
        return None
    if hw == "service":
        svc = tags.get("service", "")
        if svc in ("driveway", "emergency_access", "bus", "drive-through", "parking_aisle") and foot not in _YES_VALS:
            return None

    speed = WALK_SPEED_MPS
    surface = tags.get("surface", "")
    if hw == "steps":
        speed *= 0.65
    elif hw == "track":
        speed *= 0.90
        if surface in _ROUGH_SURF:
            speed *= 0.90
    elif surface in ("sand", "mud"):
        speed *= 0.80
    return speed


def eval_bike_tags(tags: Dict[str, str]) -> Optional[Tuple[float, bool, bool]]:
    hw = tags.get("highway")
    if not hw or hw in _BLOCKED_HW:
        return None
    if tags.get("indoor") == "yes":
        return None
    if tags.get("area") == "yes" and hw not in ("pedestrian", "footway", "living_street"):
        return None
    if hw in ("steps", "motorway", "motorway_link"):
        return None

    bicycle = tags.get("bicycle", "")
    access = tags.get("access", "")
    if bicycle in _NO_VALS or bicycle == "dismount":
        return None
    if access in _NO_VALS and bicycle not in _YES_VALS:
        return None

    has_cw = any(
        tags.get(k, "") not in ("", "no", "none")
        for k in ("cycleway", "cycleway:left", "cycleway:right", "cycleway:both")
    )
    if (hw in ("trunk", "trunk_link") or tags.get("motorroad") == "yes") and bicycle not in _YES_VALS and not has_cw:
        return None
    if hw in ("footway", "pedestrian") and bicycle not in _YES_VALS and tags.get("footway") != "crossing":
        return None
    if hw == "service":
        svc = tags.get("service", "")
        if svc in ("driveway", "emergency_access", "bus", "drive-through", "parking_aisle") and bicycle not in _YES_VALS:
            return None

    oneway = tags.get("oneway", "")
    ow_bike = tags.get("oneway:bicycle", "")
    junction = tags.get("junction", "")
    fwd = True
    bwd = True
    if ow_bike == "no":
        fwd = bwd = True
    elif ow_bike in ("yes", "1", "true"):
        fwd, bwd = True, False
    elif ow_bike == "-1":
        fwd, bwd = False, True
    elif oneway in ("yes", "1", "true") or junction == "roundabout":
        has_contra = any(
            tags.get(k) in ("opposite", "opposite_lane", "opposite_track")
            for k in ("cycleway", "cycleway:left", "cycleway:right")
        )
        fwd, bwd = True, has_contra
    elif oneway == "-1":
        fwd, bwd = False, True

    speed = BIKE_SPEED_MPS
    surface = tags.get("surface", "")
    if surface in _ROUGH_SURF:
        speed *= 0.72
    elif surface in _MILD_SURF:
        speed *= 0.88
    elif hw == "track":
        speed *= 0.78
    elif hw == "path":
        speed *= 0.82
    elif hw in ("living_street", "pedestrian"):
        speed *= 0.75
    return (speed, fwd, bwd)


def classify_poi_tags(tags: Dict[str, str]) -> Optional[str]:
    amenity = tags.get("amenity", "")
    shop = tags.get("shop", "")
    hw = tags.get("highway", "")
    rw = tags.get("railway", "")
    pt = tags.get("public_transport", "")
    leisure = tags.get("leisure", "")

    if amenity == "cafe" or shop == "coffee":
        return "coffee"
    if shop in ("bakery", "pastry"):
        return "bakery"
    if amenity in ("restaurant", "fast_food", "bar", "pub"):
        return "restaurant"
    if hw == "bus_stop" or rw == "tram_stop" or pt in ("platform", "stop_position"):
        return "transit"
    if shop in ("supermarket", "convenience", "greengrocer"):
        return "grocery"
    if amenity == "pharmacy":
        return "pharmacy"
    if leisure == "playground":
        return "playground"
    return None


def _is_entrance_tags(tags: Dict[str, str]) -> bool:
    if tags.get("access", "") in _NO_VALS or tags.get("foot", "") in _NO_VALS:
        return False
    if "entrance" in tags:
        return True
    return tags.get("barrier", "") in (
        "gate",
        "kissing_gate",
        "stile",
        "cycle_barrier",
        "entrance",
        "lift_gate",
    )


def _prune_largest_wcc(
    node_count: int,
    adj: List[List[Tuple[int, int, int]]],
) -> List[int]:
    if node_count == 0:
        return []
    undir: List[List[int]] = [[] for _ in range(node_count)]
    for u in range(node_count):
        for v, _, _ in adj[u]:
            undir[u].append(v)
            undir[v].append(u)

    comp = [-1] * node_count
    best_cid = 0
    best_size = 0
    cid = 0
    for s in range(node_count):
        if comp[s] != -1:
            continue
        q = deque([s])
        comp[s] = cid
        sz = 0
        while q:
            u = q.popleft()
            sz += 1
            for nb in undir[u]:
                if comp[nb] == -1:
                    comp[nb] = cid
                    q.append(nb)
        if sz > best_size:
            best_size = sz
            best_cid = cid
        cid += 1
    return [i for i in range(node_count) if comp[i] == best_cid]


def _finalize_csr(
    mode: str,
    nodes: List[Tuple[float, float]],
    raw_edges: List[Tuple[int, int, int, int]],
    prune_islands: bool = True,
) -> CsrGraph:
    """Deduplicate directed edges, optionally keep largest WCC, and pack CSR."""
    n = len(nodes)
    if n == 0 or not raw_edges:
        return CsrGraph(
            mode,
            array.array("i"),
            array.array("i"),
            array.array("i", [0]),
            array.array("i"),
            array.array("H"),
            array.array("B"),
            array.array("B"),
        )

    best_edge: Dict[Tuple[int, int], Tuple[int, int]] = {}
    for u, v, td, rc in raw_edges:
        if u == v:
            continue
        key = (u, v)
        prev = best_edge.get(key)
        if prev is None or td < prev[0]:
            best_edge[key] = (td, rc)

    adj: List[List[Tuple[int, int, int]]] = [[] for _ in range(n)]
    for (u, v), (td, rc) in best_edge.items():
        adj[u].append((v, td, rc))

    if prune_islands:
        keep = _prune_largest_wcc(n, adj)
    else:
        used = [False] * n
        for u, v in best_edge:
            used[u] = True
            used[v] = True
        keep = [i for i in range(n) if used[i]]

    remap = {old: new for new, old in enumerate(keep)}
    new_n = len(keep)
    lon_e5 = array.array("i", (int(round(nodes[old][0] * 1e5)) for old in keep))
    lat_e5 = array.array("i", (int(round(nodes[old][1] * 1e5)) for old in keep))

    new_edge_set = set()
    for (u, v) in best_edge:
        nu = remap.get(u)
        nv = remap.get(v)
        if nu is not None and nv is not None:
            new_edge_set.add((nu, nv))

    head = array.array("i", [0] * (new_n + 1))
    to_list: List[int] = []
    td_list: List[int] = []
    rc_list: List[int] = []
    ef_list: List[int] = []

    for new_u, old_u in enumerate(keep):
        entries = []
        for old_v, td, rc in adj[old_u]:
            new_v = remap.get(old_v)
            if new_v is not None:
                entries.append((new_v, td, rc))
        entries.sort(key=lambda x: x[0])
        for new_v, td, rc in entries:
            to_list.append(new_v)
            td_list.append(td)
            rc_list.append(rc)
            ef_list.append(1 if (new_v, new_u) in new_edge_set else 0)
        head[new_u + 1] = len(to_list)

    return CsrGraph(
        mode,
        lon_e5,
        lat_e5,
        head,
        array.array("i", to_list),
        array.array("H", td_list),
        array.array("B", rc_list),
        array.array("B", ef_list),
    )


def build_graph_from_polylines(
    polylines: Sequence[Tuple[Sequence[Tuple[float, float]], float, bool, bool, int]],
    mode: str = "walk",
    prune_islands: bool = True,
) -> CsrGraph:
    """Build a routable CSR graph from custom vector street polylines.

    Each polyline entry is `(coords, speed_mps, allow_fwd, allow_bwd, road_class)`.
    """
    if not polylines:
        raise WkwadransError("Cannot build a network from an empty street layer.")

    all_lons = [pt[0] for coords, *_ in polylines for pt in coords]
    all_lats = [pt[1] for coords, *_ in polylines for pt in coords]
    if not all_lons:
        raise WkwadransError("No valid line coordinates found in street layer.")
    proj = LocalProjection.from_bbox((min(all_lons), min(all_lats), max(all_lons), max(all_lats)))

    node_key_to_idx: Dict[Tuple[int, int], int] = {}
    nodes: List[Tuple[float, float]] = []
    raw_edges: List[Tuple[int, int, int, int]] = []

    def get_node(lon: float, lat: float) -> int:
        key = (int(round(lon * 1e5)), int(round(lat * 1e5)))
        idx = node_key_to_idx.get(key)
        if idx is None:
            idx = len(nodes)
            node_key_to_idx[key] = idx
            nodes.append((lon, lat))
        return idx

    for coords, speed_mps, allow_fwd, allow_bwd, rclass in polylines:
        if len(coords) < 2 or speed_mps <= 0.0:
            continue
        prev_idx = get_node(coords[0][0], coords[0][1])
        prev_lon, prev_lat = coords[0]
        for lon, lat in coords[1:]:
            cur_idx = get_node(lon, lat)
            if cur_idx != prev_idx:
                dist_m = proj.dist_m(prev_lon, prev_lat, lon, lat)
                td = max(1, min(65535, int(round((dist_m / speed_mps) * 10.0))))
                rc = max(0, min(3, int(rclass)))
                if allow_fwd:
                    raw_edges.append((prev_idx, cur_idx, td, rc))
                if allow_bwd:
                    raw_edges.append((cur_idx, prev_idx, td, rc))
            prev_idx = cur_idx
            prev_lon, prev_lat = lon, lat

    return _finalize_csr(mode, nodes, raw_edges, prune_islands=prune_islands)


def sample_polygon_ring_perimeter(
    ring: Sequence[Tuple[float, float]],
    step_m: float = 150.0,
) -> List[Tuple[float, float]]:
    """Sample points roughly every `step_m` along a closed polygon exterior ring."""
    if len(ring) < 3:
        return list(ring)
    lons = [p[0] for p in ring]
    lats = [p[1] for p in ring]
    proj = LocalProjection.from_bbox((min(lons), min(lats), max(lons), max(lats)))

    pts = list(ring)
    if pts[0] != pts[-1]:
        pts.append(pts[0])

    sampled: List[Tuple[float, float]] = [pts[0]]
    acc = 0.0
    step = max(15.0, float(step_m))
    for i in range(len(pts) - 1):
        lon1, lat1 = pts[i]
        lon2, lat2 = pts[i + 1]
        seg = proj.dist_m(lon1, lat1, lon2, lat2)
        if seg <= 1e-6:
            continue
        pos = step - acc
        while pos <= seg:
            frac = pos / seg
            sampled.append((lon1 + (lon2 - lon1) * frac, lat1 + (lat2 - lat1) * frac))
            pos += step
        acc = seg - (pos - step)
    return sampled


def _polygon_area_m2(ring: Sequence[Tuple[float, float]], proj: LocalProjection) -> float:
    if len(ring) < 3:
        return 0.0
    area2 = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = proj.to_xy(ring[i][0], ring[i][1])
        x2, y2 = proj.to_xy(ring[(i + 1) % n][0], ring[(i + 1) % n][1])
        area2 += x1 * y2 - x2 * y1
    return abs(area2) * 0.5


def default_cache_dir() -> Path:
    xdg = os.environ.get("XDG_CACHE_HOME")
    if xdg:
        base = Path(xdg) / "wkwadrans"
    elif os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        base = Path(local_app) / "wkwadrans" / "cache"
    else:
        base = Path.home() / ".cache" / "wkwadrans"
    base.mkdir(parents=True, exist_ok=True)
    return base


def _http_get_json(url: str, timeout_s: float = 30.0) -> object:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        return json.loads(resp.read().decode("utf-8"))


def geocode_place_bbox(
    place: str,
    cache_dir: Optional[Path] = None,
) -> Tuple[Tuple[float, float, float, float], str]:
    cdir = (cache_dir or default_cache_dir()) / "nominatim"
    cdir.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(place.strip().lower().encode("utf-8")).hexdigest()[:16]
    cpath = cdir / f"{key}.json"
    if cpath.exists():
        cached = json.loads(cpath.read_text(encoding="utf-8"))
        return (tuple(cached["bbox"]), str(cached["display_name"]))  # type: ignore[return-value]

    qs = urllib.parse.urlencode({"q": place, "format": "jsonv2", "limit": 1})
    data = _http_get_json(f"{NOMINATIM_URL}?{qs}", timeout_s=30.0)
    if not isinstance(data, list) or not data:
        raise WkwadransError(f"Nominatim could not resolve place '{place}'.")
    hit = data[0]
    bb = hit.get("boundingbox")
    if not bb or len(bb) != 4:
        raise WkwadransError(f"Nominatim returned no bounding box for '{place}'.")
    # Nominatim returns [south, north, west, east]
    bbox = (float(bb[2]), float(bb[0]), float(bb[3]), float(bb[1]))
    display = str(hit.get("display_name", place))
    cpath.write_text(json.dumps({"bbox": list(bbox), "display_name": display}), encoding="utf-8")
    return bbox, display


def pad_bbox_meters(
    bbox: Tuple[float, float, float, float],
    buffer_m: float,
) -> Tuple[float, float, float, float]:
    w, s, e, n = bbox
    if buffer_m <= 0.0:
        return bbox
    mid_lat = 0.5 * (s + n)
    dlat = buffer_m / 110_574.0
    dlon = buffer_m / max(1000.0, 111_320.0 * math.cos(math.radians(mid_lat)))
    return (w - dlon, s - dlat, e + dlon, n + dlat)


def fetch_overpass_json(
    bbox: Tuple[float, float, float, float],
    include_pois: bool = True,
    cache_dir: Optional[Path] = None,
    timeout_s: int = 120,
) -> dict:
    w, s, e, n = bbox
    mid_lat = 0.5 * (s + n)
    area_km2 = ((e - w) * 111.32 * math.cos(math.radians(mid_lat))) * ((n - s) * 110.574)
    if area_km2 > MAX_OVERPASS_AREA_KM2:
        raise WkwadransError(
            f"Requested Overpass bbox is ~{area_km2:.0f} km^2 (limit {MAX_OVERPASS_AREA_KM2:.0f} km^2). "
            "Use a smaller boundary or a local .osm.pbf file with the Rust accelerator."
        )

    cdir = (cache_dir or default_cache_dir()) / "overpass"
    cdir.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(f"{w:.4f},{s:.4f},{e:.4f},{n:.4f}:{int(include_pois)}".encode("utf-8")).hexdigest()[:16]
    cpath = cdir / f"{key}.json.gz"
    if cpath.exists():
        import gzip as _gzip

        return json.loads(_gzip.decompress(cpath.read_bytes()).decode("utf-8"))

    bb_str = f"{s:.5f},{w:.5f},{n:.5f},{e:.5f}"
    parts = [f'way["highway"]({bb_str});']
    if include_pois:
        parts.extend(
            [
                f'nwr["amenity"~"^(cafe|restaurant|fast_food|bar|pub|pharmacy)$"]({bb_str});',
                f'nwr["shop"~"^(coffee|bakery|pastry|supermarket|convenience|greengrocer)$"]({bb_str});',
                f'nwr["highway"="bus_stop"]({bb_str});',
                f'nwr["railway"="tram_stop"]({bb_str});',
                f'nwr["public_transport"~"^(platform|stop_position)$"]({bb_str});',
                f'nwr["leisure"~"^(park|garden|nature_reserve|playground)$"]({bb_str});',
                f'node["entrance"]({bb_str});',
                f'node["barrier"~"^(gate|kissing_gate|stile|cycle_barrier|entrance|lift_gate)$"]({bb_str});',
            ]
        )
    query = f"[out:json][timeout:{int(timeout_s)}];({''.join(parts)});out body;>;out skel qt;"
    body = urllib.parse.urlencode({"data": query}).encode("utf-8")

    last_err: Optional[Exception] = None
    for attempt in range(4):
        mirror = OVERPASS_MIRRORS[attempt % len(OVERPASS_MIRRORS)]
        try:
            req = urllib.request.Request(
                mirror,
                data=body,
                headers={
                    "User-Agent": USER_AGENT,
                    "Content-Type": "application/x-www-form-urlencoded",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout_s + 30) as resp:
                raw_bytes = resp.read()
                parsed = json.loads(raw_bytes.decode("utf-8"))
                import gzip as _gzip

                cpath.write_bytes(_gzip.compress(raw_bytes, compresslevel=6))
                return parsed
        except Exception as exc:
            last_err = exc
            if attempt < 3:
                time.sleep(min(12.0, 2.0 ** (attempt + 1)))

    raise WkwadransError(f"Failed to download OSM data from Overpass API: {last_err}")


def build_from_overpass_json(
    overpass_json: dict,
    bbox: Tuple[float, float, float, float],
    build_walk: bool = True,
    build_bike: bool = True,
    include_pois: bool = True,
) -> Tuple[Optional[CsrGraph], Optional[CsrGraph], PoiIndex]:
    """Parse Overpass JSON into walk/bike CSR graphs and entity-deduplicated POIs."""
    elements = overpass_json.get("elements", [])
    node_coords: Dict[int, Tuple[float, float]] = {}
    entrances: List[Tuple[float, float]] = []
    raw_point_pois: List[Tuple[str, float, float, str, bool]] = []
    ways_raw: List[dict] = []

    for el in elements:
        etype = el.get("type")
        if etype == "node":
            nid = int(el["id"])
            lon = float(el["lon"])
            lat = float(el["lat"])
            node_coords[nid] = (lon, lat)
            tags = el.get("tags")
            if tags:
                if include_pois and _is_entrance_tags(tags):
                    entrances.append((lon, lat))
                if include_pois:
                    cat = classify_poi_tags(tags)
                    if cat is not None:
                        raw_point_pois.append(
                            (
                                cat,
                                lon,
                                lat,
                                str(tags.get("name", "")),
                                tags.get("public_transport") == "stop_position",
                            )
                        )
        elif etype == "way":
            ways_raw.append(el)

    proj = LocalProjection.from_bbox(bbox)
    w_node_map: Dict[int, int] = {}
    w_nodes: List[Tuple[float, float]] = []
    w_edges: List[Tuple[int, int, int, int]] = []
    b_node_map: Dict[int, int] = {}
    b_nodes: List[Tuple[float, float]] = []
    b_edges: List[Tuple[int, int, int, int]] = []
    park_rings: List[Tuple[str, str, List[Tuple[float, float]]]] = []

    def get_mode_node(nmap: Dict[int, int], nlist: List[Tuple[float, float]], osm_id: int, lon: float, lat: float) -> int:
        idx = nmap.get(osm_id)
        if idx is None:
            idx = len(nlist)
            nmap[osm_id] = idx
            nlist.append((lon, lat))
        return idx

    for el in ways_raw:
        tags = el.get("tags") or {}
        nds = el.get("nodes") or []
        coords = [node_coords[nid] for nid in nds if nid in node_coords]
        if len(coords) < 2:
            continue

        if "highway" in tags:
            rclass = road_class_of(tags["highway"])
            w_spd = eval_walk_tags(tags) if build_walk else None
            b_info = eval_bike_tags(tags) if build_bike else None
            if w_spd is not None or b_info is not None:
                valid_nds = [(nid, node_coords[nid]) for nid in nds if nid in node_coords]
                for i in range(len(valid_nds) - 1):
                    id1, (lon1, lat1) = valid_nds[i]
                    id2, (lon2, lat2) = valid_nds[i + 1]
                    if id1 == id2:
                        continue
                    dist_m = proj.dist_m(lon1, lat1, lon2, lat2)
                    if w_spd is not None:
                        u = get_mode_node(w_node_map, w_nodes, id1, lon1, lat1)
                        v = get_mode_node(w_node_map, w_nodes, id2, lon2, lat2)
                        td = max(1, min(65535, int(round((dist_m / w_spd) * 10.0))))
                        w_edges.append((u, v, td, rclass))
                        w_edges.append((v, u, td, rclass))
                    if b_info is not None:
                        b_spd, b_fwd, b_bwd = b_info
                        u = get_mode_node(b_node_map, b_nodes, id1, lon1, lat1)
                        v = get_mode_node(b_node_map, b_nodes, id2, lon2, lat2)
                        td = max(1, min(65535, int(round((dist_m / b_spd) * 10.0))))
                        if b_fwd:
                            b_edges.append((u, v, td, rclass))
                        if b_bwd:
                            b_edges.append((v, u, td, rclass))

        if include_pois:
            leisure = tags.get("leisure", "")
            if leisure in ("park", "garden", "nature_reserve") and len(coords) >= 4:
                park_rings.append((str(tags.get("name", "")), leisure, coords))
            else:
                cat = classify_poi_tags(tags)
                if cat is not None:
                    clon = sum(p[0] for p in coords) / len(coords)
                    clat = sum(p[1] for p in coords) / len(coords)
                    raw_point_pois.append((cat, clon, clat, str(tags.get("name", "")), False))

    walk_graph = _finalize_csr("walk", w_nodes, w_edges, prune_islands=True) if build_walk else None
    bike_graph = _finalize_csr("bike", b_nodes, b_edges, prune_islands=True) if build_bike else None

    if not include_pois:
        return walk_graph, bike_graph, PoiIndex.empty()

    cat_to_idx = {c: i for i, c in enumerate(DEFAULT_CATEGORIES)}
    items: List[PoiItem] = []
    next_eid = 0

    def snap_both(lon: float, lat: float, max_m: float = 200.0) -> Tuple[int, float, int, float]:
        wn, ws = -1, -1.0
        if walk_graph is not None:
            r = walk_graph.snap(lon, lat, max_m)
            if r is not None:
                wn, ws = r[0], r[1] / WALK_SPEED_MPS
        bn, bs = -1, -1.0
        if bike_graph is not None:
            r = bike_graph.snap(lon, lat, max_m)
            if r is not None:
                bn, bs = r[0], r[1] / BIKE_SPEED_MPS
        return wn, ws, bn, bs

    # Deduplicate co-located transit stops (~22 m with same name)
    transit_seen: List[Tuple[str, float, float]] = []
    for cat, lon, lat, name, is_stop_pos in raw_point_pois:
        if cat == "transit":
            norm_name = name.strip().lower()
            dup = False
            for prev_name, plon, plat in transit_seen:
                if (norm_name and norm_name == prev_name) or is_stop_pos:
                    if proj.dist_m(lon, lat, plon, plat) <= 22.0:
                        dup = True
                        break
            if dup:
                continue
            transit_seen.append((norm_name, lon, lat))
        wn, ws, bn, bs = snap_both(lon, lat, 180.0)
        if wn < 0 and bn < 0:
            continue
        items.append(
            PoiItem(
                cat_idx=cat_to_idx[cat],
                entity_id=next_eid,
                lon=lon,
                lat=lat,
                walk_node=wn,
                walk_snap_s=ws,
                bike_node=bn,
                bike_snap_s=bs,
                name=name,
            )
        )
        next_eid += 1

    # Multi-entrance parks (shared entity_id per park polygon)
    park_cat_idx = cat_to_idx["parks"]
    for pname, leisure, ring in park_rings:
        area_m2 = _polygon_area_m2(ring, proj)
        if area_m2 < 1200.0 and not pname:
            continue
        sampled = sample_polygon_ring_perimeter(ring, step_m=150.0)
        if not sampled:
            continue
        eid = next_eid
        added_any = False
        for slon, slat in sampled:
            wn, ws, bn, bs = snap_both(slon, slat, 180.0)
            if wn < 0 and bn < 0:
                continue
            items.append(
                PoiItem(
                    cat_idx=park_cat_idx,
                    entity_id=eid,
                    lon=slon,
                    lat=slat,
                    walk_node=wn,
                    walk_snap_s=ws,
                    bike_node=bn,
                    bike_snap_s=bs,
                    name=pname,
                )
            )
            added_any = True
        if added_any:
            next_eid += 1

    pois = PoiIndex(
        list(DEFAULT_CATEGORIES),
        next_eid,
        items,
        walk_graph.node_count if walk_graph is not None else 0,
        bike_graph.node_count if bike_graph is not None else 0,
    )
    return walk_graph, bike_graph, pois
