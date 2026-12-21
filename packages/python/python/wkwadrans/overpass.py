from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Any

import httpx
from shapely.geometry import shape
from shapely.geometry.base import BaseGeometry

from ._wkwadrans import (
    py_classify_poi_tags,
    py_eval_bike_tags,
    py_eval_walk_tags,
    py_road_class_of,
)

USER_AGENT = "wkwadrans-python/0.1.0 (+https://github.com/JPacoch/wkwadrans)"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
OVERPASS_MIRRORS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)

# Guard against accidental country-scale Overpass queries that would always time out
MAX_OVERPASS_AREA_KM2 = 2500.0


def default_cache_dir() -> Path:
    return Path.home() / ".cache" / "wkwadrans"


def geocode_place_boundary(
    place: str,
    *,
    cache_dir: Path | None = None,
    use_cache: bool = True,
    timeout_s: float = 30.0,
) -> tuple[str, BaseGeometry, tuple[float, float, float, float]]:
    """Resolve a place name (e.g. ``'Toruń, Poland'``) to a WGS84 polygon via Nominatim."""
    cdir = (cache_dir or default_cache_dir()) / "nominatim"
    key = hashlib.sha256(place.strip().lower().encode("utf-8")).hexdigest()[:16]
    cache_file = cdir / f"{key}.json"

    payload: dict[str, Any] | None = None
    if use_cache and cache_file.exists():
        payload = json.loads(cache_file.read_text(encoding="utf-8"))

    if payload is None:
        with httpx.Client(
            headers={"User-Agent": USER_AGENT, "Accept-Language": "en,pl"},
            timeout=timeout_s,
            follow_redirects=True,
        ) as client:
            resp = client.get(
                NOMINATIM_URL,
                params={
                    "q": place,
                    "format": "jsonv2",
                    "polygon_geojson": 1,
                    "limit": 5,
                },
            )
            resp.raise_for_status()
            candidates = resp.json()

        if not candidates:
            raise ValueError(f"Nominatim found no boundary matching {place!r}")

        chosen = None
        for item in candidates:
            gj = item.get("geojson")
            if gj and gj.get("type") in ("Polygon", "MultiPolygon"):
                chosen = item
                break
        if chosen is None:
            chosen = candidates[0]

        payload = chosen
        if use_cache:
            cdir.mkdir(parents=True, exist_ok=True)
            cache_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    display_name = str(payload.get("display_name") or place)
    gj = payload.get("geojson")
    if gj and gj.get("type") in ("Polygon", "MultiPolygon"):
        geom = shape(gj)
    else:
        bb = payload.get("boundingbox")
        if not bb or len(bb) != 4:
            raise ValueError(f"Nominatim result for {place!r} lacked geometry and boundingbox")
        s, n, w, e = float(bb[0]), float(bb[1]), float(bb[2]), float(bb[3])
        from shapely.geometry import box

        geom = box(w, s, e, n)

    minx, miny, maxx, maxy = geom.bounds
    return display_name, geom, (float(minx), float(miny), float(maxx), float(maxy))


def build_overpass_query(
    bbox: tuple[float, float, float, float],
    *,
    include_pois: bool = True,
    timeout_s: int = 120,
) -> str:
    """Build a compact Overpass QL query for streets, POIs, parks, and entrances in bbox."""
    w, s, e, n = bbox
    bb = f"{s:.5f},{w:.5f},{n:.5f},{e:.5f}"
    parts = [
        f'[out:json][timeout:{int(timeout_s)}];',
        "(",
        f'  way["highway"]["highway"!~"^(motorway|motorway_link|proposed|construction|abandoned|razed|demolished|disused|raceway|bus_guideway)$"]({bb});',
    ]
    if include_pois:
        parts.extend(
            [
                f'  nwr["amenity"~"^(cafe|restaurant|fast_food|bar|pub|pharmacy)$"]({bb});',
                f'  nwr["shop"~"^(coffee|bakery|pastry|supermarket|convenience|greengrocer)$"]({bb});',
                f'  nwr["leisure"~"^(park|garden|nature_reserve|playground)$"]({bb});',
                f'  node["highway"="bus_stop"]({bb});',
                f'  node["railway"="tram_stop"]({bb});',
                f'  nwr["public_transport"~"^(platform|stop_position)$"]({bb});',
                f'  node["entrance"]({bb});',
                f'  node["barrier"~"^(gate|kissing_gate|stile|cycle_barrier|entrance|lift_gate)$"]({bb});',
            ]
        )
    parts.append(");")
    parts.append("(._;>;);")
    parts.append("out body;")
    return "\n".join(parts)


def fetch_overpass_json(
    bbox: tuple[float, float, float, float],
    *,
    include_pois: bool = True,
    timeout_s: int = 120,
    mirrors: tuple[str, ...] = OVERPASS_MIRRORS,
) -> dict[str, Any]:
    """Fetch OSM JSON from Overpass API with mirror fallback and exponential backoff."""
    w, s, e, n = bbox
    mid_lat = 0.5 * (s + n)
    import math

    width_km = (e - w) * 111.32 * math.cos(math.radians(mid_lat))
    height_km = (n - s) * 110.574
    area_km2 = width_km * height_km
    if area_km2 > MAX_OVERPASS_AREA_KM2:
        raise ValueError(
            f"Requested Overpass bbox is ~{area_km2:.0f} km² (limit {MAX_OVERPASS_AREA_KM2:.0f} km²). "
            "For large regions, download a Geofabrik .osm.pbf and use wkwadrans.from_pbf(..., boundary=...)."
        )

    query = build_overpass_query(bbox, include_pois=include_pois, timeout_s=timeout_s)
    last_err: Exception | None = None

    with httpx.Client(
        headers={"User-Agent": USER_AGENT},
        timeout=httpx.Timeout(connect=20.0, read=float(timeout_s) + 30.0, write=20.0, pool=20.0),
        follow_redirects=True,
    ) as client:
        for attempt in range(4):
            url = mirrors[attempt % len(mirrors)]
            try:
                resp = client.post(url, data={"data": query})
                if resp.status_code in (429, 502, 503, 504):
                    raise httpx.HTTPStatusError(
                        f"Overpass returned HTTP {resp.status_code}",
                        request=resp.request,
                        response=resp,
                    )
                resp.raise_for_status()
                return resp.json()
            except Exception as exc:
                last_err = exc
                if attempt < 3:
                    time.sleep(min(20.0, 2.0 ** (attempt + 1)))

    raise RuntimeError(f"Failed to download OSM data from Overpass API: {last_err}") from last_err


def _is_entrance_or_gate(tags: dict[str, str]) -> bool:
    bad = {"no", "private", "military", "restricted"}
    if tags.get("access", "") in bad or tags.get("foot", "") in bad:
        return False
    return "entrance" in tags or tags.get("barrier", "") in {
        "gate",
        "kissing_gate",
        "stile",
        "cycle_barrier",
        "entrance",
        "lift_gate",
    }


def _stitch_outer_rings(segments: list[list[tuple[int, float, float]]]) -> list[list[tuple[float, float]]]:
    unused = [s for s in segments if len(s) >= 2]
    rings: list[list[tuple[float, float]]] = []
    while unused:
        chain = list(unused.pop())
        while True:
            if chain[0][0] == chain[-1][0] and len(chain) >= 4:
                break
            end_id = chain[-1][0]
            matched = None
            for idx, seg in enumerate(unused):
                if seg[0][0] == end_id:
                    matched = (idx, False)
                    break
                if seg[-1][0] == end_id:
                    matched = (idx, True)
                    break
            if matched is None:
                break
            idx, rev = matched
            seg = unused.pop(idx)
            if rev:
                chain.extend(reversed(seg[:-1]))
            else:
                chain.extend(seg[1:])
        if len(chain) >= 3:
            rings.append([(lo, la) for _, lo, la in chain])
    return rings


def parse_overpass_elements(
    data: dict[str, Any],
    bbox: tuple[float, float, float, float],
    *,
    build_walk: bool = True,
    build_bike: bool = True,
    include_pois: bool = True,
) -> tuple[
    list[tuple[list[tuple[int, float, float]], float | None, tuple[float, bool, bool] | None, int]],
    list[tuple[str, float, float, str, int, bool]],
    list[tuple[str, str, list[tuple[float, float]]]],
    list[tuple[float, float]],
]:
    """Convert raw Overpass JSON elements into inputs for ``RustNetwork.from_osm_raw``."""
    w, s, e, n = bbox
    in_bbox = lambda lo, la: w <= lo <= e and s <= la <= n

    elements = data.get("elements", [])
    nodes: dict[int, tuple[float, float]] = {}
    way_nodes: dict[int, list[tuple[int, float, float]]] = {}
    point_pois: list[tuple[str, float, float, str, int, bool]] = []
    park_rings: list[tuple[str, str, list[tuple[float, float]]]] = []
    entrances: list[tuple[float, float]] = []
    ways_out: list[
        tuple[list[tuple[int, float, float]], float | None, tuple[float, bool, bool] | None, int]
    ] = []

    # 1. Nodes
    for el in elements:
        if el.get("type") != "node":
            continue
        nid = int(el["id"])
        lo = float(el["lon"])
        la = float(el["lat"])
        nodes[nid] = (lo, la)

        tags = el.get("tags")
        if not tags or not include_pois or not in_bbox(lo, la):
            continue
        stags = {str(k): str(v) for k, v in tags.items()}
        if _is_entrance_or_gate(stags):
            entrances.append((lo, la))
        if stags.get("public_transport") == "stop_position":
            if stags.get("bus") == "yes" or stags.get("tram") == "yes":
                point_pois.append(("transit", lo, la, stags.get("name", "").strip(), 2, True))
        else:
            cat = py_classify_poi_tags(stags)
            if cat is not None:
                point_pois.append((cat, lo, la, stags.get("name", "").strip(), 2, False))

    # 2. Ways
    for el in elements:
        if el.get("type") != "way":
            continue
        wid = int(el["id"])
        pts: list[tuple[int, float, float]] = []
        any_in = False
        for nref in el.get("nodes", ()):
            coord = nodes.get(int(nref))
            if coord is not None:
                lo, la = coord
                if not any_in and in_bbox(lo, la):
                    any_in = True
                pts.append((int(nref), lo, la))
        if len(pts) < 2:
            continue
        way_nodes[wid] = pts

        tags = el.get("tags")
        if not tags or not any_in:
            continue
        stags = {str(k): str(v) for k, v in tags.items()}

        if "highway" in stags:
            ws = py_eval_walk_tags(stags) if build_walk else None
            bi = py_eval_bike_tags(stags) if build_bike else None
            if ws is not None or bi is not None:
                cls = py_road_class_of(stags["highway"])
                ways_out.append((pts, ws, bi, cls))

        if include_pois:
            cat = py_classify_poi_tags(stags)
            if cat is not None:
                is_closed = len(pts) >= 4 and pts[0][0] == pts[-1][0]
                if cat == "parks" and is_closed:
                    park_rings.append(
                        (
                            stags.get("name", "").strip(),
                            stags.get("leisure", "park"),
                            [(lo, la) for _, lo, la in pts],
                        )
                    )
                elif is_closed:
                    m = len(pts) - 1
                    clo = sum(p[1] for p in pts[:m]) / m
                    cla = sum(p[2] for p in pts[:m]) / m
                    if in_bbox(clo, cla):
                        point_pois.append((cat, clo, cla, stags.get("name", "").strip(), 0, False))
                elif cat == "transit" and stags.get("public_transport") == "platform":
                    mid = pts[len(pts) // 2]
                    if in_bbox(mid[1], mid[2]):
                        point_pois.append(("transit", mid[1], mid[2], stags.get("name", "").strip(), 1, False))

    # 3. Park multipolygon relations
    if include_pois:
        for el in elements:
            if el.get("type") != "relation":
                continue
            tags = el.get("tags")
            if not tags:
                continue
            stags = {str(k): str(v) for k, v in tags.items()}
            if stags.get("type") != "multipolygon":
                continue
            if py_classify_poi_tags(stags) != "parks":
                continue
            segs: list[list[tuple[int, float, float]]] = []
            for m in el.get("members", ()):
                if m.get("type") == "way" and m.get("role", "") in ("", "outer"):
                    pts = way_nodes.get(int(m["ref"]))
                    if pts:
                        segs.append(pts)
            if segs:
                pname = stags.get("name", "").strip()
                pleisure = stags.get("leisure", "park")
                for ring in _stitch_outer_rings(segs):
                    if any(in_bbox(lo, la) for lo, la in ring):
                        park_rings.append((pname, pleisure, ring))

    return ways_out, point_pois, park_rings, entrances
