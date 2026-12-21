from __future__ import annotations

import json
import zipfile
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import pyproj
import shapely
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from ._wkwadrans import RustNetwork
from .results import WGS84, ReachResult


def _to_wgs84_lonlat(lon: float, lat: float, crs: Any) -> tuple[float, float]:
    if crs is None or str(crs).upper() in ("EPSG:4326", "WGS84", "OGC:CRS84"):
        return float(lon), float(lat)
    transformer = pyproj.Transformer.from_crs(crs, WGS84, always_xy=True)
    x, y = transformer.transform(float(lon), float(lat))
    return float(x), float(y)


def _extract_points_wgs84(
    points: gpd.GeoDataFrame | gpd.GeoSeries | Sequence[tuple[float, float]],
    *,
    crs: Any = WGS84,
) -> tuple[np.ndarray, np.ndarray, gpd.GeoDataFrame | None]:
    if isinstance(points, gpd.GeoDataFrame):
        base = points.copy()
        geom_wgs = base.geometry
        if base.crs is not None and not base.crs.equals(WGS84):
            # Compute representative points in original metric CRS before reprojecting
            non_pts = ~geom_wgs.geom_type.isin(["Point"])
            if non_pts.any():
                geom_wgs = geom_wgs.copy()
                geom_wgs.loc[non_pts] = geom_wgs.loc[non_pts].representative_point()
            geom_wgs = geom_wgs.to_crs(WGS84)
        else:
            non_pts = ~geom_wgs.geom_type.isin(["Point"])
            if non_pts.any():
                geom_wgs = geom_wgs.copy()
                geom_wgs.loc[non_pts] = geom_wgs.loc[non_pts].representative_point()
        lons = geom_wgs.x.to_numpy(dtype=np.float64)
        lats = geom_wgs.y.to_numpy(dtype=np.float64)
        return lons, lats, base

    if isinstance(points, gpd.GeoSeries):
        gdf = gpd.GeoDataFrame(geometry=points, crs=points.crs or crs)
        return _extract_points_wgs84(gdf, crs=crs)

    coords = np.asarray(points, dtype=np.float64)
    if coords.size == 0:
        return np.empty(0, dtype=np.float64), np.empty(0, dtype=np.float64), None
    if coords.ndim != 2 or coords.shape[1] != 2:
        raise ValueError("coordinate sequences must have shape (N, 2) of (lon, lat) pairs")
    lons = coords[:, 0]
    lats = coords[:, 1]
    if crs is not None and str(crs).upper() not in ("EPSG:4326", "WGS84", "OGC:CRS84"):
        transformer = pyproj.Transformer.from_crs(crs, WGS84, always_xy=True)
        lons, lats = transformer.transform(lons, lats)
        lons = np.asarray(lons, dtype=np.float64)
        lats = np.asarray(lats, dtype=np.float64)
    return lons, lats, None


def _pack_lonlat_f64(lons: np.ndarray, lats: np.ndarray) -> bytes:
    if lons.shape[0] == 0:
        return b""
    paired = np.empty((lons.shape[0], 2), dtype="<f8")
    paired[:, 0] = lons
    paired[:, 1] = lats
    return paired.tobytes()


def _sample_polygon_perimeter_wgs84(
    geom_metric: BaseGeometry,
    transformer_to_wgs: pyproj.Transformer,
    step_m: float = 150.0,
) -> list[tuple[float, float]]:
    polys = []
    if geom_metric.geom_type == "Polygon":
        polys = [geom_metric]
    elif geom_metric.geom_type == "MultiPolygon":
        polys = list(geom_metric.geoms)
    elif geom_metric.geom_type == "GeometryCollection":
        polys = [g for g in geom_metric.geoms if g.geom_type == "Polygon"]

    pts: list[tuple[float, float]] = []
    for poly in polys:
        ext = poly.exterior
        perim = float(ext.length)
        if perim < 1.0:
            c = poly.representative_point()
            lo, la = transformer_to_wgs.transform(c.x, c.y)
            pts.append((float(lo), float(la)))
            continue
        actual_step = step_m if perim >= 3.0 * step_m else max(55.0, perim / max(1, round(perim / 75.0)))
        n = max(1, int(np.ceil(perim / actual_step)))
        for i in range(n):
            p = ext.interpolate((i / n) * perim)
            lo, la = transformer_to_wgs.transform(p.x, p.y)
            pts.append((float(lo), float(la)))
    return pts


class Network:
    """High-performance street-network routing and 15-minute accessibility engine."""

    def __init__(
        self,
        rust_network: RustNetwork,
        *,
        name: str = "custom",
        source: str = "memory",
    ) -> None:
        self._rust = rust_network
        self.name = name
        self.source = source

    @property
    def modes(self) -> tuple[str, ...]:
        return tuple(self._rust.modes())

    @property
    def bbox(self) -> tuple[float, float, float, float]:
        """Bounding box as ``(west, south, east, north)`` in WGS84."""
        return self._rust.bbox()

    @property
    def categories(self) -> list[str]:
        return self._rust.categories()

    @property
    def poi_count(self) -> int:
        return self._rust.poi_count()

    @property
    def entity_count(self) -> int:
        return self._rust.entity_count()

    def node_count(self, mode: str = "walk") -> int:
        return self._rust.node_count(mode)

    def edge_count(self, mode: str = "walk") -> int:
        return self._rust.edge_count(mode)

    def reach(
        self,
        lon: float | Point,
        lat: float | None = None,
        *,
        mode: str = "walk",
        minutes: float = 15.0,
        max_snap_m: float = 250.0,
        crs: Any = WGS84,
    ) -> ReachResult:
        """Compute reachable street segments and deduplicated POIs from a single origin.

        Accepts either ``reach(lon, lat)`` or ``reach(shapely.Point(x, y), crs=...)``.
        """
        if isinstance(lon, Point):
            x, y = float(lon.x), float(lon.y)
        else:
            if lat is None:
                raise ValueError("lat must be provided when lon is a number")
            x, y = float(lon), float(lat)

        w_lon, w_lat = _to_wgs84_lonlat(x, y, crs)
        raw = self._rust.reach(
            w_lon,
            w_lat,
            mode=mode,
            max_seconds=float(minutes) * 60.0,
            max_snap_m=float(max_snap_m),
        )
        return ReachResult(raw)

    def score_points(
        self,
        points: gpd.GeoDataFrame | gpd.GeoSeries | Sequence[tuple[float, float]],
        *,
        mode: str = "walk",
        minutes: float = 15.0,
        categories: Sequence[str] | None = None,
        max_snap_m: float = 250.0,
        prefix: str | None = None,
        crs: Any = WGS84,
    ) -> gpd.GeoDataFrame:
        """Score 15-minute accessibility across many origin points in parallel (Rust/Rayon).

        Accepts a ``GeoDataFrame`` in any CRS (polygons are automatically evaluated at their
        representative point) and returns a copy in the original CRS enriched with per-category
        counts, nearest travel times in seconds, reachable street length (km), and category
        completeness.
        """
        lons, lats, base_gdf = _extract_points_wgs84(points, crs=crs)
        buf = _pack_lonlat_f64(lons, lats)
        cat_list = list(categories) if categories is not None else None
        raw = self._rust.score_points(
            buf,
            mode=mode,
            max_seconds=float(minutes) * 60.0,
            max_snap_m=float(max_snap_m),
            categories=cat_list,
        )

        if base_gdf is None:
            base_gdf = gpd.GeoDataFrame(
                geometry=shapely.points(lons, lats),
                crs=WGS84,
            )

        n = int(raw["num_origins"])
        out_cats: list[str] = list(raw["categories"])
        c_count = len(out_cats)

        min_tag = f"{int(minutes)}m" if float(minutes).is_integer() else f"{minutes:g}m"
        col_prefix = prefix if prefix is not None else f"{mode}_{min_tag}"

        snapped = np.frombuffer(raw["snapped"], dtype=np.uint8).astype(bool)
        snap_m = np.frombuffer(raw["snap_distance_m"], dtype="<f4").copy()
        reached_km = np.frombuffer(raw["reached_km"], dtype="<f4").copy()
        cats_reached = np.frombuffer(raw["categories_reached"], dtype="<u2").copy()

        base_gdf[f"{col_prefix}_snapped"] = snapped
        base_gdf[f"{col_prefix}_snap_m"] = snap_m
        base_gdf[f"{col_prefix}_reached_km"] = reached_km
        base_gdf[f"{col_prefix}_categories_reached"] = cats_reached

        if c_count > 0:
            counts = np.frombuffer(raw["counts"], dtype="<u4").reshape((n, c_count)).copy()
            nearest = np.frombuffer(raw["nearest_s"], dtype="<f4").reshape((n, c_count)).copy()
            for ci, cname in enumerate(out_cats):
                base_gdf[f"{col_prefix}_{cname}_count"] = counts[:, ci]
                base_gdf[f"{col_prefix}_{cname}_nearest_s"] = nearest[:, ci]

        return base_gdf

    def travel_time_matrix(
        self,
        origins: gpd.GeoDataFrame | gpd.GeoSeries | Sequence[tuple[float, float]],
        destinations: gpd.GeoDataFrame | gpd.GeoSeries | Sequence[tuple[float, float]],
        *,
        mode: str = "walk",
        max_minutes: float = 15.0,
        max_snap_m: float = 250.0,
        origin_id_col: str | None = None,
        dest_id_col: str | None = None,
        crs: Any = WGS84,
    ) -> pd.DataFrame:
        """Compute a sparse parallel Origin-Destination travel-time table within ``max_minutes``."""
        o_lon, o_lat, o_gdf = _extract_points_wgs84(origins, crs=crs)
        d_lon, d_lat, d_gdf = _extract_points_wgs84(destinations, crs=crs)

        raw = self._rust.travel_time_matrix(
            _pack_lonlat_f64(o_lon, o_lat),
            _pack_lonlat_f64(d_lon, d_lat),
            mode=mode,
            max_seconds=float(max_minutes) * 60.0,
            max_snap_m=float(max_snap_m),
        )

        o_idx = np.frombuffer(raw["origin_idx"], dtype="<u4").copy()
        d_idx = np.frombuffer(raw["dest_idx"], dtype="<u4").copy()
        t_sec = np.frombuffer(raw["travel_time_s"], dtype="<f4").copy()

        if o_gdf is not None and origin_id_col is not None:
            o_ids = o_gdf[origin_id_col].to_numpy()[o_idx]
        elif o_gdf is not None:
            o_ids = o_gdf.index.to_numpy()[o_idx]
        else:
            o_ids = o_idx

        if d_gdf is not None and dest_id_col is not None:
            d_ids = d_gdf[dest_id_col].to_numpy()[d_idx]
        elif d_gdf is not None:
            d_ids = d_gdf.index.to_numpy()[d_idx]
        else:
            d_ids = d_idx

        return pd.DataFrame(
            {
                "origin_id": o_ids,
                "dest_id": d_ids,
                "travel_time_s": t_sec,
                "travel_time_min": (t_sec / 60.0).astype(np.float32),
            }
        )

    def attach_pois(
        self,
        pois: gpd.GeoDataFrame | str | Path,
        *,
        category: str,
        name_col: str | None = "name",
        max_snap_m: float = 250.0,
        replace: bool = False,
        perimeter_step_m: float = 150.0,
    ) -> int:
        """Attach custom point or polygon POIs (e.g. schools, clinics, parcel lockers).

        Polygon features are automatically sampled along their perimeter every
        ``perimeter_step_m`` meters with a shared entity ID so each facility is counted
        only once at its earliest reachable entrance.
        """
        if isinstance(pois, (str, Path)):
            path = Path(pois)
            gdf = gpd.read_parquet(path) if path.suffix.lower() == ".parquet" else gpd.read_file(path)
        else:
            gdf = pois

        if gdf.empty:
            return 0

        work = gdf if (gdf.crs is None or gdf.crs.equals(WGS84)) else gdf.to_crs(WGS84)
        has_polys = bool(work.geometry.geom_type.isin(["Polygon", "MultiPolygon", "GeometryCollection"]).any())
        utm_crs = work.estimate_utm_crs() if has_polys else None
        work_metric = work.to_crs(utm_crs) if utm_crs is not None else None
        to_wgs = pyproj.Transformer.from_crs(utm_crs, WGS84, always_xy=True) if utm_crs is not None else None

        entries: list[tuple[int, float, float, str]] = []
        has_name = name_col is not None and name_col in work.columns

        for row_i, (_, row) in enumerate(work.iterrows()):
            geom = row.geometry
            if geom is None or geom.is_empty:
                continue
            label = ""
            if has_name:
                val = row[name_col]
                if pd.notna(val):
                    label = str(val).strip()

            gtype = geom.geom_type
            if gtype == "Point":
                entries.append((row_i, float(geom.x), float(geom.y), label))
            elif gtype == "MultiPoint":
                for pt in geom.geoms:
                    entries.append((row_i, float(pt.x), float(pt.y), label))
            elif gtype in ("Polygon", "MultiPolygon", "GeometryCollection") and work_metric is not None and to_wgs is not None:
                mgeom = work_metric.geometry.iloc[row_i]
                for lo, la in _sample_polygon_perimeter_wgs84(mgeom, to_wgs, step_m=perimeter_step_m):
                    entries.append((row_i, lo, la, label))
            else:
                rep = geom.representative_point()
                entries.append((row_i, float(rep.x), float(rep.y), label))

        return self._rust.attach_custom_pois(
            category,
            entries,
            max_snap_m=float(max_snap_m),
            replace_category=bool(replace),
        )

    def save(self, path: str | Path) -> Path:
        """Save this network to a portable single-file ``.wkw`` archive or a directory.

        * If ``path`` ends with ``.wkw`` or ``.zip`` (or has no existing directory), writes a
          single portable archive containing ``manifest.json``, ``graph-*.bin.gz``, and ``pois.json``.
        * If ``path`` ends with ``/`` or points to an existing directory, writes raw
          ``graph-walk.bin.gz``, ``graph-bike.bin.gz``, and ``pois.json`` files compatible
          with the ``w kwadrans`` web app.
        """
        out = Path(path)
        as_dir = out.is_dir() or str(path).endswith("/") or (not out.suffix and not out.exists())
        if as_dir and out.suffix.lower() not in (".wkw", ".zip"):
            out.mkdir(parents=True, exist_ok=True)
            for m in self.modes:
                (out / f"graph-{m}.bin.gz").write_bytes(self._rust.to_wkwg_gzip_bytes(m))
            (out / "pois.json").write_bytes(self._rust.pois_to_json_bytes())
            manifest = {
                "format": "wkwadrans-bundle",
                "version": 1,
                "name": self.name,
                "modes": list(self.modes),
                "bbox": list(self.bbox),
            }
            (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
            return out

        out.parent.mkdir(parents=True, exist_ok=True)
        manifest = {
            "format": "wkwadrans-bundle",
            "version": 1,
            "name": self.name,
            "modes": list(self.modes),
            "bbox": list(self.bbox),
        }
        with zipfile.ZipFile(out, mode="w") as zf:
            zf.writestr(
                "manifest.json",
                json.dumps(manifest, ensure_ascii=False, separators=(",", ":")),
                compress_type=zipfile.ZIP_DEFLATED,
            )
            for m in self.modes:
                zf.writestr(
                    f"graph-{m}.bin.gz",
                    self._rust.to_wkwg_gzip_bytes(m),
                    compress_type=zipfile.ZIP_STORED,
                )
            zf.writestr(
                "pois.json",
                self._rust.pois_to_json_bytes(),
                compress_type=zipfile.ZIP_DEFLATED,
            )
        return out

    def __repr__(self) -> str:
        mode_summary = ", ".join(
            f"{m}={self.node_count(m):,}n/{self.edge_count(m):,}e" for m in self.modes
        )
        return f"Network(name={self.name!r}, {mode_summary}, pois={self.entity_count:,})"
