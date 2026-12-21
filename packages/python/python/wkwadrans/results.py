from __future__ import annotations

from collections.abc import Iterable, Sequence
from pathlib import Path
from typing import Any, Literal

import geopandas as gpd
import numpy as np
import shapely
from shapely.geometry import MultiPoint, Point, Polygon

WGS84 = "EPSG:4326"


class ReachResult:
    """Street-network reachability result from a single origin point."""

    def __init__(self, raw: dict[str, Any]) -> None:
        self.mode: str = str(raw["mode"])
        self.start_lon: float = float(raw["start_lon"])
        self.start_lat: float = float(raw["start_lat"])
        self.snapped_lon: float = float(raw["snapped_lon"])
        self.snapped_lat: float = float(raw["snapped_lat"])
        self.snap_distance_m: float = float(raw["snap_distance_m"])
        self.max_seconds: float = float(raw["max_seconds"])
        self.total_reached_m: float = float(raw["total_reached_m"])
        self.categories: list[str] = list(raw["categories"])
        self._category_counts: list[int] = [int(c) for c in raw["category_counts"]]

        self._from_lon = np.frombuffer(raw["edge_from_lon"], dtype="<f8")
        self._from_lat = np.frombuffer(raw["edge_from_lat"], dtype="<f8")
        self._to_lon = np.frombuffer(raw["edge_to_lon"], dtype="<f8")
        self._to_lat = np.frombuffer(raw["edge_to_lat"], dtype="<f8")
        self._t_start = np.frombuffer(raw["edge_t_start"], dtype="<f4")
        self._t_end = np.frombuffer(raw["edge_t_end"], dtype="<f4")
        self._edge_class = np.frombuffer(raw["edge_class"], dtype="u1")
        self._edge_length_m = np.frombuffer(raw["edge_length_m"], dtype="<f4")

        self._poi_entity_id = np.frombuffer(raw["poi_entity_id"], dtype="<u4")
        self._poi_cat_idx = np.frombuffer(raw["poi_cat_idx"], dtype="<u2")
        self._poi_lon = np.frombuffer(raw["poi_lon"], dtype="<f8")
        self._poi_lat = np.frombuffer(raw["poi_lat"], dtype="<f8")
        self._poi_t = np.frombuffer(raw["poi_travel_time_s"], dtype="<f4")
        self._poi_names: list[str] = list(raw["poi_names"])

    @property
    def max_minutes(self) -> float:
        return self.max_seconds / 60.0

    @property
    def reached_km(self) -> float:
        return self.total_reached_m / 1000.0

    @property
    def edge_count(self) -> int:
        return int(self._from_lon.shape[0])

    @property
    def poi_count(self) -> int:
        return int(self._poi_lon.shape[0])

    @property
    def category_counts(self) -> dict[str, int]:
        return {
            cat: self._category_counts[i] if i < len(self._category_counts) else 0
            for i, cat in enumerate(self.categories)
        }

    def summary(self) -> dict[str, Any]:
        """Return a concise dictionary summary of the reachability result."""
        return {
            "mode": self.mode,
            "max_minutes": round(self.max_minutes, 3),
            "origin": (self.start_lon, self.start_lat),
            "snapped": (self.snapped_lon, self.snapped_lat),
            "snap_distance_m": round(self.snap_distance_m, 2),
            "reached_km": round(self.reached_km, 3),
            "edge_count": self.edge_count,
            "poi_total": self.poi_count,
            "category_counts": self.category_counts,
        }

    def _sliced_edge_arrays(
        self, cutoff_s: float
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        if cutoff_s >= self.max_seconds - 1e-4:
            return (
                self._from_lon,
                self._from_lat,
                self._to_lon,
                self._to_lat,
                self._t_start,
                self._t_end,
                self._edge_class,
                self._edge_length_m,
            )

        mask = self._t_start < cutoff_s
        if not np.any(mask):
            empty_f8 = np.empty(0, dtype=np.float64)
            empty_f4 = np.empty(0, dtype=np.float32)
            empty_u1 = np.empty(0, dtype=np.uint8)
            return empty_f8, empty_f8, empty_f8, empty_f8, empty_f4, empty_f4, empty_u1, empty_f4

        fl = self._from_lon[mask]
        fa = self._from_lat[mask]
        tl = self._to_lon[mask].copy()
        ta = self._to_lat[mask].copy()
        ts = self._t_start[mask]
        te = self._t_end[mask].copy()
        cls = self._edge_class[mask]
        length = self._edge_length_m[mask].copy()

        partial = te > cutoff_s
        if np.any(partial):
            dt = np.maximum(te[partial] - ts[partial], 1e-6)
            frac = np.clip((cutoff_s - ts[partial]) / dt, 0.0, 1.0)
            tl[partial] = fl[partial] + (tl[partial] - fl[partial]) * frac
            ta[partial] = fa[partial] + (ta[partial] - fa[partial]) * frac
            length[partial] = length[partial] * frac.astype(np.float32)
            te[partial] = np.float32(cutoff_s)

        return fl, fa, tl, ta, ts, te, cls, length

    def edges_gdf(
        self,
        *,
        max_minutes: float | None = None,
        crs: Any = WGS84,
    ) -> gpd.GeoDataFrame:
        """Return reached street segments as a GeoDataFrame of LineStrings."""
        cutoff_s = self.max_seconds if max_minutes is None else min(self.max_seconds, float(max_minutes) * 60.0)
        fl, fa, tl, ta, ts, te, cls, length = self._sliced_edge_arrays(cutoff_s)

        n = fl.shape[0]
        if n == 0:
            gdf = gpd.GeoDataFrame(
                {
                    "t_start_s": np.empty(0, dtype=np.float32),
                    "t_end_s": np.empty(0, dtype=np.float32),
                    "t_end_min": np.empty(0, dtype=np.float32),
                    "road_class": np.empty(0, dtype=np.uint8),
                    "length_m": np.empty(0, dtype=np.float32),
                },
                geometry=gpd.GeoSeries([], crs=WGS84),
                crs=WGS84,
            )
            return gdf.to_crs(crs) if crs != WGS84 else gdf

        coords = np.empty((n, 2, 2), dtype=np.float64)
        coords[:, 0, 0] = fl
        coords[:, 0, 1] = fa
        coords[:, 1, 0] = tl
        coords[:, 1, 1] = ta
        geoms = shapely.linestrings(coords)

        gdf = gpd.GeoDataFrame(
            {
                "t_start_s": ts.copy(),
                "t_end_s": te.copy(),
                "t_end_min": (te / 60.0).astype(np.float32),
                "road_class": cls.copy(),
                "length_m": length.copy(),
            },
            geometry=geoms,
            crs=WGS84,
        )
        return gdf.to_crs(crs) if crs != WGS84 else gdf

    def pois_gdf(
        self,
        *,
        categories: Sequence[str] | None = None,
        max_minutes: float | None = None,
        crs: Any = WGS84,
    ) -> gpd.GeoDataFrame:
        """Return entity-deduplicated reached POIs as a GeoDataFrame of Points."""
        n = self._poi_lon.shape[0]
        if n == 0:
            gdf = gpd.GeoDataFrame(
                {
                    "entity_id": np.empty(0, dtype=np.uint32),
                    "category": [],
                    "name": [],
                    "travel_time_s": np.empty(0, dtype=np.float32),
                    "travel_time_min": np.empty(0, dtype=np.float32),
                },
                geometry=gpd.GeoSeries([], crs=WGS84),
                crs=WGS84,
            )
            return gdf.to_crs(crs) if crs != WGS84 else gdf

        mask = np.ones(n, dtype=bool)
        if max_minutes is not None:
            mask &= self._poi_t <= float(max_minutes) * 60.0 + 1e-4

        cat_names = [
            self.categories[c] if c < len(self.categories) else "unknown"
            for c in self._poi_cat_idx
        ]
        if categories is not None:
            allowed = {c.strip().lower() for c in categories}
            cat_mask = np.array([c in allowed for c in cat_names], dtype=bool)
            mask &= cat_mask

        idxs = np.flatnonzero(mask)
        if idxs.shape[0] == 0:
            gdf = gpd.GeoDataFrame(
                {
                    "entity_id": np.empty(0, dtype=np.uint32),
                    "category": [],
                    "name": [],
                    "travel_time_s": np.empty(0, dtype=np.float32),
                    "travel_time_min": np.empty(0, dtype=np.float32),
                },
                geometry=gpd.GeoSeries([], crs=WGS84),
                crs=WGS84,
            )
            return gdf.to_crs(crs) if crs != WGS84 else gdf

        geoms = shapely.points(self._poi_lon[idxs], self._poi_lat[idxs])
        t_sel = self._poi_t[idxs].copy()
        gdf = gpd.GeoDataFrame(
            {
                "entity_id": self._poi_entity_id[idxs].copy(),
                "category": [cat_names[i] for i in idxs],
                "name": [self._poi_names[i] for i in idxs],
                "travel_time_s": t_sel,
                "travel_time_min": (t_sel / 60.0).astype(np.float32),
            },
            geometry=geoms,
            crs=WGS84,
        )
        return gdf.to_crs(crs) if crs != WGS84 else gdf

    def origin_gdf(self, *, crs: Any = WGS84) -> gpd.GeoDataFrame:
        """Return a 1-row GeoDataFrame with the requested and snapped origin coordinates."""
        gdf = gpd.GeoDataFrame(
            {
                "mode": [self.mode],
                "max_minutes": [self.max_minutes],
                "snap_distance_m": [self.snap_distance_m],
                "reached_km": [self.reached_km],
                "poi_total": [self.poi_count],
                "snapped_lon": [self.snapped_lon],
                "snapped_lat": [self.snapped_lat],
            },
            geometry=[Point(self.start_lon, self.start_lat)],
            crs=WGS84,
        )
        return gdf.to_crs(crs) if crs != WGS84 else gdf

    def isochrones(
        self,
        minutes: float | Iterable[float] | None = None,
        *,
        method: Literal["buffer", "concave"] = "buffer",
        buffer_m: float = 45.0,
        concave_ratio: float = 0.25,
        crs: Any = WGS84,
    ) -> gpd.GeoDataFrame:
        """Build single or multi-ring isochrone polygons in local metric UTM CRS.

        Parameters
        ----------
        minutes:
            Single cutoff (e.g. ``15``) or sequence of cutoffs (e.g. ``[5, 10, 15]``).
            Defaults to ``[self.max_minutes]``.
        method:
            ``"buffer"`` (default): exact network corridor buffer around reached streets,
            respecting rivers, railways, and physical barriers.
            ``"concave"``: concave hull envelope around reached street vertices.
        buffer_m:
            Street buffer radius in meters when ``method="buffer"`` (or fallback when
            fewer than 3 vertices exist for ``method="concave"``).
        concave_ratio:
            Concavity ratio in ``[0.0, 1.0]`` passed to ``shapely.concave_hull``.
        crs:
            Output CRS (defaults to ``"EPSG:4326"``).
        """
        if method not in ("buffer", "concave"):
            raise ValueError(f"unsupported isochrone method '{method}'; expected 'buffer' or 'concave'")

        if minutes is None:
            cutoffs = [self.max_minutes]
        elif isinstance(minutes, (int, float)):
            cutoffs = [float(minutes)]
        else:
            cutoffs = sorted({float(m) for m in minutes})

        if not cutoffs or any(m <= 0 for m in cutoffs):
            raise ValueError("isochrone minutes must contain positive numbers")
        if any(m * 60.0 > self.max_seconds + 1e-3 for m in cutoffs):
            raise ValueError(
                f"requested isochrone cutoff exceeds computed reach ({self.max_minutes:.2f} min); "
                "re-run net.reach(..., minutes=...) with a larger cutoff"
            )

        origin_series = gpd.GeoSeries([Point(self.snapped_lon, self.snapped_lat)], crs=WGS84)
        utm_crs = origin_series.estimate_utm_crs()
        origin_metric = origin_series.to_crs(utm_crs).iloc[0]

        full_edges = self.edges_gdf(crs=utm_crs)
        rows_min: list[float] = []
        rows_sec: list[float] = []
        rows_area: list[float] = []
        geoms_metric: list[Any] = []

        for m in cutoffs:
            cutoff_s = m * 60.0
            if m < self.max_minutes - 1e-4:
                sub = self.edges_gdf(max_minutes=m, crs=utm_crs)
            else:
                sub = full_edges

            if sub.empty:
                poly = origin_metric.buffer(max(buffer_m, 15.0))
            elif method == "buffer":
                buffered = shapely.buffer(sub.geometry.to_numpy(), buffer_m, quad_segs=6)
                poly = shapely.union_all(buffered)
            else:
                coords = shapely.get_coordinates(sub.geometry.to_numpy())
                if coords.shape[0] < 3:
                    poly = shapely.union_all(
                        shapely.buffer(sub.geometry.to_numpy(), max(buffer_m, 20.0), quad_segs=6)
                    )
                else:
                    pts = MultiPoint(coords)
                    poly = shapely.concave_hull(pts, ratio=float(concave_ratio))
                    if poly.is_empty or poly.geom_type not in ("Polygon", "MultiPolygon"):
                        poly = shapely.union_all(
                            shapely.buffer(sub.geometry.to_numpy(), max(buffer_m, 20.0), quad_segs=6)
                        )
                    elif buffer_m > 0:
                        poly = poly.buffer(min(buffer_m * 0.35, 20.0))

            if isinstance(poly, Polygon) or poly.geom_type == "MultiPolygon":
                poly = shapely.make_valid(poly)
            area_km2 = float(poly.area) / 1_000_000.0
            rows_min.append(m)
            rows_sec.append(cutoff_s)
            rows_area.append(round(area_km2, 4))
            geoms_metric.append(poly)

        gdf = gpd.GeoDataFrame(
            {
                "mode": [self.mode] * len(rows_min),
                "minutes": rows_min,
                "max_seconds": rows_sec,
                "area_km2": rows_area,
            },
            geometry=gpd.GeoSeries(geoms_metric, crs=utm_crs),
            crs=utm_crs,
        )
        return gdf.to_crs(crs) if crs != utm_crs else gdf

    def to_gpkg(
        self,
        path: str | Path,
        *,
        isochrone_minutes: float | Iterable[float] | None = None,
        isochrone_method: Literal["buffer", "concave"] = "buffer",
        buffer_m: float = 45.0,
        crs: Any = WGS84,
    ) -> Path:
        """Export origin, reached street edges, isochrones, and POIs to a single GeoPackage."""
        out = Path(path)
        out.parent.mkdir(parents=True, exist_ok=True)
        if out.exists():
            out.unlink()

        if isochrone_minutes is None:
            default_rings = [m for m in (5.0, 10.0, 15.0) if m <= self.max_minutes + 1e-4]
            if not default_rings or abs(default_rings[-1] - self.max_minutes) > 1e-3:
                default_rings.append(self.max_minutes)
            isochrone_minutes = default_rings

        self.origin_gdf(crs=crs).to_file(out, layer="origin", driver="GPKG")
        self.edges_gdf(crs=crs).to_file(out, layer="edges", driver="GPKG")
        self.isochrones(
            minutes=isochrone_minutes,
            method=isochrone_method,
            buffer_m=buffer_m,
            crs=crs,
        ).to_file(out, layer="isochrones", driver="GPKG")
        self.pois_gdf(crs=crs).to_file(out, layer="pois", driver="GPKG")
        return out

    def __repr__(self) -> str:
        return (
            f"ReachResult(mode={self.mode!r}, minutes={self.max_minutes:g}, "
            f"reached_km={self.reached_km:.2f}, edges={self.edge_count}, pois={self.poi_count})"
        )
