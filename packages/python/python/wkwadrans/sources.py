from __future__ import annotations

import hashlib
import json
import math
import zipfile
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import geopandas as gpd
import httpx
import pandas as pd
from shapely.geometry import box
from shapely.geometry.base import BaseGeometry

from ._wkwadrans import RustNetwork
from .network import Network
from .overpass import (
    USER_AGENT,
    default_cache_dir,
    fetch_overpass_json,
    geocode_place_boundary,
    parse_overpass_elements,
)
from .results import WGS84

POLISH_CITIES: tuple[str, ...] = (
    "bydgoszcz",
    "warszawa",
    "krakow",
    "wroclaw",
    "poznan",
    "trojmiasto",
    "lodz",
    "szczecin",
    "lublin",
    "bialystok",
)

DEFAULT_CITY_DATA_BASE_URL = "https://wkwadrans.jakubpacocha.com/data"
WALK_DEFAULT_KMH = 4.8
BIKE_DEFAULT_KMH = 15.0


def _normalize_modes(modes: str | Sequence[str]) -> tuple[bool, bool]:
    if isinstance(modes, str):
        items = [modes]
    else:
        items = list(modes)
    norm = {m.strip().lower() for m in items}
    build_walk = bool(norm & {"walk", "walking", "foot", "pedestrian"})
    build_bike = bool(norm & {"bike", "bicycle", "cycling"})
    if not build_walk and not build_bike:
        raise ValueError(f"modes must include 'walk' and/or 'bike'; got {modes!r}")
    return build_walk, build_bike


def _pad_bbox_meters(
    bbox: tuple[float, float, float, float],
    buffer_m: float,
) -> tuple[float, float, float, float]:
    if buffer_m <= 0:
        return bbox
    w, s, e, n = bbox
    mid_lat = 0.5 * (s + n)
    dlat = buffer_m / 110_574.0
    dlon = buffer_m / max(1000.0, 111_320.0 * math.cos(math.radians(mid_lat)))
    return (w - dlon, s - dlat, e + dlon, n + dlat)


def _resolve_boundary_bbox(
    boundary: str | Path | gpd.GeoDataFrame | gpd.GeoSeries | BaseGeometry | tuple[float, float, float, float],
    *,
    crs: Any = WGS84,
) -> tuple[tuple[float, float, float, float], str]:
    """Accept a file path (.shp/.gpkg/.geojson/.parquet), GeoDataFrame, Shapely geom, or bbox tuple."""
    if isinstance(boundary, tuple) and len(boundary) == 4 and all(isinstance(v, (int, float)) for v in boundary):
        w, s, e, n = (float(boundary[0]), float(boundary[1]), float(boundary[2]), float(boundary[3]))
        if crs is not None and str(crs).upper() not in ("EPSG:4326", "WGS84", "OGC:CRS84"):
            gs = gpd.GeoSeries([box(w, s, e, n)], crs=crs).to_crs(WGS84)
            minx, miny, maxx, maxy = gs.total_bounds
            return (float(minx), float(miny), float(maxx), float(maxy)), "bbox"
        return (w, s, e, n), "bbox"

    if isinstance(boundary, (str, Path)):
        path = Path(boundary)
        if not path.exists():
            raise FileNotFoundError(f"Boundary file not found: {path}")
        gdf = gpd.read_parquet(path) if path.suffix.lower() == ".parquet" else gpd.read_file(path)
        if gdf.empty:
            raise ValueError(f"Boundary file {path} contains no geometries")
        if gdf.crs is not None and not gdf.crs.equals(WGS84):
            gdf = gdf.to_crs(WGS84)
        minx, miny, maxx, maxy = gdf.total_bounds
        return (float(minx), float(miny), float(maxx), float(maxy)), path.stem

    if isinstance(boundary, gpd.GeoDataFrame):
        if boundary.empty:
            raise ValueError("Boundary GeoDataFrame is empty")
        gdf = boundary if (boundary.crs is None or boundary.crs.equals(WGS84)) else boundary.to_crs(WGS84)
        minx, miny, maxx, maxy = gdf.total_bounds
        return (float(minx), float(miny), float(maxx), float(maxy)), "boundary"

    if isinstance(boundary, gpd.GeoSeries):
        if boundary.empty:
            raise ValueError("Boundary GeoSeries is empty")
        gs = boundary if (boundary.crs is None or boundary.crs.equals(WGS84)) else boundary.to_crs(WGS84)
        minx, miny, maxx, maxy = gs.total_bounds
        return (float(minx), float(miny), float(maxx), float(maxy)), "boundary"

    if isinstance(boundary, BaseGeometry):
        if boundary.is_empty:
            raise ValueError("Boundary geometry is empty")
        if crs is not None and str(crs).upper() not in ("EPSG:4326", "WGS84", "OGC:CRS84"):
            gs = gpd.GeoSeries([boundary], crs=crs).to_crs(WGS84)
            minx, miny, maxx, maxy = gs.total_bounds
        else:
            minx, miny, maxx, maxy = boundary.bounds
        return (float(minx), float(miny), float(maxx), float(maxy)), "boundary"

    raise TypeError(
        "boundary must be a file path (.shp/.gpkg/.geojson/.parquet), GeoDataFrame, "
        "GeoSeries, Shapely geometry, or (west, south, east, north) tuple"
    )


def load(path: str | Path, *, name: str | None = None) -> Network:
    """Load a ``Network`` from a saved ``.wkw`` archive, a city data directory, or a ``.bin.gz`` graph."""
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"Network path not found: {p}")

    if p.is_dir():
        walk_path = p / "graph-walk.bin.gz"
        if not walk_path.exists():
            walk_path = p / "graph-walk.bin"
        bike_path = p / "graph-bike.bin.gz"
        if not bike_path.exists():
            bike_path = p / "graph-bike.bin"
        pois_path = p / "pois.json"

        walk_bytes = walk_path.read_bytes() if walk_path.exists() else None
        bike_bytes = bike_path.read_bytes() if bike_path.exists() else None
        pois_bytes = pois_path.read_bytes() if pois_path.exists() else None

        manifest_name = p.name
        manifest_path = p / "manifest.json"
        if manifest_path.exists():
            manifest_name = str(json.loads(manifest_path.read_text(encoding="utf-8")).get("name", p.name))

        rust = RustNetwork.from_wkwg_bytes(walk_bytes, bike_bytes, pois_bytes)
        return Network(rust, name=name or manifest_name, source=str(p))

    if zipfile.is_zipfile(p):
        with zipfile.ZipFile(p, "r") as zf:
            names = set(zf.namelist())
            walk_bytes = zf.read("graph-walk.bin.gz") if "graph-walk.bin.gz" in names else None
            bike_bytes = zf.read("graph-bike.bin.gz") if "graph-bike.bin.gz" in names else None
            pois_bytes = zf.read("pois.json") if "pois.json" in names else None
            manifest_name = p.stem
            if "manifest.json" in names:
                manifest_name = str(json.loads(zf.read("manifest.json")).get("name", p.stem))
        rust = RustNetwork.from_wkwg_bytes(walk_bytes, bike_bytes, pois_bytes)
        return Network(rust, name=name or manifest_name, source=str(p))

    # Single raw or gzipped WKWG file (mode decoded directly from binary header)
    rust = RustNetwork.from_single_wkwg_bytes(p.read_bytes())
    return Network(rust, name=name or p.stem, source=str(p))


def _find_repo_city_dir(city_slug: str) -> Path | None:
    here = Path(__file__).resolve()
    for parent in here.parents:
        for rel in (("apps", "web", "public", "data"), ("public", "data")):
            candidate = parent.joinpath(*rel, city_slug)
            if (candidate / "graph-walk.bin.gz").exists():
                return candidate
    return None


def load_city(
    city: str,
    *,
    modes: str | Sequence[str] = ("walk", "bike"),
    data_dir: str | Path | None = None,
    base_url: str = DEFAULT_CITY_DATA_BASE_URL,
    cache_dir: str | Path | None = None,
) -> Network:
    """Load one of the prebuilt Polish city packs (cached locally after first download).

    Available slugs: ``bydgoszcz``, ``warszawa``, ``krakow``, ``wroclaw``, ``poznan``,
    ``trojmiasto``, ``lodz``, ``szczecin``, ``lublin``, ``bialystok``.
    """
    slug = city.strip().lower()
    if slug not in POLISH_CITIES:
        raise ValueError(
            f"Unknown prebuilt city {city!r}. Available: {', '.join(POLISH_CITIES)}. "
            "For any other city worldwide, use wkwadrans.from_place(...) or wkwadrans.from_boundary(...)."
        )

    build_walk, build_bike = _normalize_modes(modes)

    # 1. Explicit data_dir or local monorepo public/data/<slug>
    local_dir: Path | None = None
    if data_dir is not None:
        candidate = Path(data_dir) / slug
        local_dir = candidate if candidate.is_dir() else Path(data_dir)
    else:
        local_dir = _find_repo_city_dir(slug)

    if local_dir is not None and (local_dir / "graph-walk.bin.gz").exists():
        walk_b = (local_dir / "graph-walk.bin.gz").read_bytes() if build_walk else None
        bike_b = (local_dir / "graph-bike.bin.gz").read_bytes() if build_bike else None
        pois_p = local_dir / "pois.json"
        pois_b = pois_p.read_bytes() if pois_p.exists() else None
        rust = RustNetwork.from_wkwg_bytes(walk_b, bike_b, pois_b)
        return Network(rust, name=slug, source=str(local_dir))

    # 2. Download & cache locally
    cdir = (Path(cache_dir) if cache_dir else default_cache_dir()) / "cities" / slug
    cdir.mkdir(parents=True, exist_ok=True)
    origin = base_url.rstrip("/")

    files_needed = ["pois.json"]
    if build_walk:
        files_needed.append("graph-walk.bin.gz")
    if build_bike:
        files_needed.append("graph-bike.bin.gz")

    with httpx.Client(headers={"User-Agent": USER_AGENT}, timeout=120.0, follow_redirects=True) as client:
        for fname in files_needed:
            target = cdir / fname
            if target.exists() and target.stat().st_size > 0:
                continue
            resp = client.get(f"{origin}/{slug}/{fname}")
            resp.raise_for_status()
            tmp = target.with_suffix(target.suffix + ".part")
            tmp.write_bytes(resp.content)
            tmp.replace(target)

    walk_b = (cdir / "graph-walk.bin.gz").read_bytes() if build_walk else None
    bike_b = (cdir / "graph-bike.bin.gz").read_bytes() if build_bike else None
    pois_b = (cdir / "pois.json").read_bytes() if (cdir / "pois.json").exists() else None
    rust = RustNetwork.from_wkwg_bytes(walk_b, bike_b, pois_b)
    return Network(rust, name=slug, source=f"{origin}/{slug}")


def from_pbf(
    pbf_path: str | Path,
    *,
    boundary: str | Path | gpd.GeoDataFrame | gpd.GeoSeries | BaseGeometry | tuple[float, float, float, float] | None = None,
    bbox: tuple[float, float, float, float] | None = None,
    modes: str | Sequence[str] = ("walk", "bike"),
    include_pois: bool = True,
    buffer_m: float | None = None,
    crs: Any = WGS84,
    name: str | None = None,
) -> Network:
    """Build a ``Network`` offline from a local OpenStreetMap ``.osm.pbf`` file in parallel Rust.

    Provide either ``boundary`` (Shapefile, GeoPackage, GeoJSON, Parquet, GeoDataFrame, Shapely
    geometry, or bbox tuple) or ``bbox=(west, south, east, north)``.
    """
    p = Path(pbf_path)
    if not p.exists():
        raise FileNotFoundError(f"OSM PBF file not found: {p}")

    build_walk, build_bike = _normalize_modes(modes)
    if boundary is not None:
        raw_bbox, inferred_name = _resolve_boundary_bbox(boundary, crs=crs)
    elif bbox is not None:
        raw_bbox, inferred_name = _resolve_boundary_bbox(bbox, crs=crs)
    else:
        raise ValueError("either 'boundary' or 'bbox' must be provided when reading an OSM PBF")

    halo = float(buffer_m) if buffer_m is not None else (3500.0 if build_bike else 1500.0)
    padded_bbox = _pad_bbox_meters(raw_bbox, halo)

    rust = RustNetwork.from_pbf(
        str(p),
        padded_bbox,
        build_walk=build_walk,
        build_bike=build_bike,
        include_pois=bool(include_pois),
    )
    return Network(rust, name=name or inferred_name, source=str(p))


def from_boundary(
    boundary: str | Path | gpd.GeoDataFrame | gpd.GeoSeries | BaseGeometry | tuple[float, float, float, float],
    *,
    modes: str | Sequence[str] = ("walk", "bike"),
    include_pois: bool = True,
    pbf_path: str | Path | None = None,
    buffer_m: float | None = None,
    crs: Any = WGS84,
    name: str | None = None,
    cache: bool = True,
    cache_dir: str | Path | None = None,
) -> Network:
    """Build a ``Network`` for any GIS boundary (Shapefile, GPKG, GeoJSON, Parquet, Shapely, or bbox).

    Uses ``pbf_path`` offline when provided; otherwise downloads OSM streets and POIs for the
    buffered boundary via Overpass API and caches the built ``.wkw`` bundle locally.
    """
    if pbf_path is not None:
        return from_pbf(
            pbf_path,
            boundary=boundary,
            modes=modes,
            include_pois=include_pois,
            buffer_m=buffer_m,
            crs=crs,
            name=name,
        )

    build_walk, build_bike = _normalize_modes(modes)
    raw_bbox, inferred_name = _resolve_boundary_bbox(boundary, crs=crs)
    halo = float(buffer_m) if buffer_m is not None else (3000.0 if build_bike else 1500.0)
    padded_bbox = _pad_bbox_meters(raw_bbox, halo)
    label = name or inferred_name

    cdir = (Path(cache_dir) if cache_dir else default_cache_dir()) / "overpass"
    cache_key_src = f"{padded_bbox[0]:.4f},{padded_bbox[1]:.4f},{padded_bbox[2]:.4f},{padded_bbox[3]:.4f}|{build_walk}|{build_bike}|{include_pois}"
    cache_file = cdir / f"{hashlib.sha256(cache_key_src.encode()).hexdigest()[:16]}.wkw"

    if cache and cache_file.exists():
        return load(cache_file, name=label)

    overpass_json = fetch_overpass_json(padded_bbox, include_pois=include_pois)
    ways, point_pois, park_rings, entrances = parse_overpass_elements(
        overpass_json,
        padded_bbox,
        build_walk=build_walk,
        build_bike=build_bike,
        include_pois=include_pois,
    )
    rust = RustNetwork.from_osm_raw(
        ways,
        point_pois,
        park_rings,
        entrances,
        padded_bbox,
        build_walk=build_walk,
        build_bike=build_bike,
        include_pois=bool(include_pois),
    )
    net = Network(rust, name=label, source="overpass")
    if cache:
        cdir.mkdir(parents=True, exist_ok=True)
        net.save(cache_file)
    return net


def from_place(
    place: str,
    *,
    modes: str | Sequence[str] = ("walk", "bike"),
    include_pois: bool = True,
    pbf_path: str | Path | None = None,
    buffer_m: float | None = None,
    cache: bool = True,
    cache_dir: str | Path | None = None,
) -> Network:
    """Build a ``Network`` for any city or town worldwide by name (e.g. ``'Toruń, Poland'``)."""
    cdir = Path(cache_dir) if cache_dir else default_cache_dir()
    display_name, geom, _ = geocode_place_boundary(
        place,
        cache_dir=cdir,
        use_cache=cache,
    )
    return from_boundary(
        geom,
        modes=modes,
        include_pois=include_pois,
        pbf_path=pbf_path,
        buffer_m=buffer_m,
        crs=WGS84,
        name=place.strip() or display_name,
        cache=cache,
        cache_dir=cdir,
    )


def _parse_oneway(val: Any) -> tuple[bool, bool]:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return True, True
    if isinstance(val, bool):
        return (True, False) if val else (True, True)
    s = str(val).strip().lower()
    if s in ("yes", "1", "true", "f", "ft", "forward"):
        return True, False
    if s in ("-1", "reverse", "t", "tf", "backward"):
        return False, True
    return True, True


def from_edges(
    edges: gpd.GeoDataFrame | str | Path,
    *,
    mode: str = "walk",
    speed_kmh: float | None = None,
    speed_col: str | None = None,
    oneway_col: str | None = None,
    road_class_col: str | None = None,
    prune_islands: bool = False,
    simplify_tol_m: float = 0.0,
    name: str = "custom",
) -> Network:
    """Build a ``Network`` directly from a custom vector street layer (GeoDataFrame, SHP, GPKG, GeoJSON).

    Ideal for urban-planning scenario modeling (e.g. adding a proposed pedestrian bridge or
    testing sidewalk continuity fixes). Shared vertices within ~1.1 m merge into junctions.
    """
    if isinstance(edges, (str, Path)):
        path = Path(edges)
        gdf = gpd.read_parquet(path) if path.suffix.lower() == ".parquet" else gpd.read_file(path)
        if name == "custom":
            name = path.stem
    else:
        gdf = edges

    if gdf.empty:
        raise ValueError("edges GeoDataFrame is empty")

    work = gdf if (gdf.crs is None or gdf.crs.equals(WGS84)) else gdf.to_crs(WGS84)
    m_low = mode.strip().lower()
    default_kmh = (
        float(speed_kmh)
        if speed_kmh is not None
        else (BIKE_DEFAULT_KMH if m_low in ("bike", "bicycle", "cycling") else WALK_DEFAULT_KMH)
    )
    if default_kmh <= 0:
        raise ValueError("speed_kmh must be > 0")

    has_speed = speed_col is not None and speed_col in work.columns
    has_oneway = oneway_col is not None and oneway_col in work.columns
    has_cls = road_class_col is not None and road_class_col in work.columns

    polylines: list[tuple[list[tuple[float, float]], float, bool, bool, int]] = []

    for _, row in work.iterrows():
        geom = row.geometry
        if geom is None or geom.is_empty:
            continue

        spd_kmh = default_kmh
        if has_speed:
            v = row[speed_col]
            if pd.notna(v) and float(v) > 0:
                spd_kmh = float(v)
        spd_mps = spd_kmh / 3.6

        allow_fwd, allow_bwd = _parse_oneway(row[oneway_col]) if has_oneway else (True, True)
        rcls = int(row[road_class_col]) if (has_cls and pd.notna(row[road_class_col])) else 1
        rcls = max(0, min(3, rcls))

        lines = []
        if geom.geom_type == "LineString":
            lines = [geom]
        elif geom.geom_type == "MultiLineString":
            lines = list(geom.geoms)
        elif geom.geom_type == "GeometryCollection":
            lines = [g for g in geom.geoms if g.geom_type == "LineString"]

        for line in lines:
            coords = [(float(c[0]), float(c[1])) for c in line.coords]
            if len(coords) >= 2:
                polylines.append((coords, spd_mps, allow_fwd, allow_bwd, rcls))

    if not polylines:
        raise ValueError("no valid LineString geometries found in edges")

    rust = RustNetwork.from_polylines(
        polylines,
        mode=mode,
        prune_islands=bool(prune_islands),
        simplify_tol_m=float(simplify_tol_m),
    )
    return Network(rust, name=name, source="edges")
