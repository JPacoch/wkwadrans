"""Unified hybrid network facade: Pure-Python WKWG + automatic Rust accelerator.

When the `wkwadrans` PyPI wheel (containing `_wkwadrans` compiled Rust module)
is present in QGIS's Python environment, `HybridNetwork` automatically delegates
routing, batch scoring, OD matrices, and `.osm.pbf` parsing to Rust. Otherwise
it runs 100% natively in pure Python with zero external dependencies.
"""

from __future__ import annotations

import array
import importlib
import importlib.util
import json
import math
import os
import sys
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from .osm import (
    USER_AGENT,
    build_from_overpass_json,
    build_graph_from_polylines,
    default_cache_dir,
    fetch_overpass_json,
    geocode_place_bbox,
    pad_bbox_meters,
)
from .routing import (
    BatchScoreResult,
    CancelFn,
    OdMatrixResult,
    ProgressFn,
    ReachedPoi,
    ReachResult,
    compute_reach as py_compute_reach,
    score_points_batch as py_score_points_batch,
    travel_time_matrix as py_travel_time_matrix,
)
from .wkwg import (
    DEFAULT_CATEGORIES,
    CsrGraph,
    PoiIndex,
    WkwadransError,
    _from_le_bytes,
    _to_le_bytes,
)

DEFAULT_CITY_BASE_URL = "https://wkwadrans.jakubpacocha.com/data"

POLISH_CITIES: Tuple[Tuple[str, str, float, float], ...] = (
    ("bydgoszcz", "Bydgoszcz", 18.00028, 53.12195),
    ("warszawa", "Warszawa", 21.00790, 52.23155),
    ("krakow", "Krakow", 19.93730, 50.06190),
    ("wroclaw", "Wroclaw", 17.03260, 51.10980),
    ("poznan", "Poznan", 16.93350, 52.40820),
    ("trojmiasto", "Trojmiasto (Gdansk/Sopot/Gdynia)", 18.64910, 54.34850),
    ("lodz", "Lodz", 19.45600, 51.76870),
    ("szczecin", "Szczecin", 14.55280, 53.42850),
    ("lublin", "Lublin", 22.56840, 51.24770),
    ("bialystok", "Bialystok", 23.16880, 53.13250),
)
POLISH_CITY_SLUGS: Tuple[str, ...] = tuple(c[0] for c in POLISH_CITIES)

CATEGORY_META: Dict[str, Tuple[str, str]] = {
    "transit": ("Transit stops", "#38BDF8"),
    "parks": ("Parks & green", "#10B981"),
    "grocery": ("Grocery stores", "#A78BFA"),
    "pharmacy": ("Pharmacies", "#2DD4BF"),
    "coffee": ("Cafes", "#F59E0B"),
    "restaurant": ("Restaurants & food", "#F43F5E"),
    "playground": ("Playgrounds", "#FACC15"),
    "bakery": ("Bakeries", "#FB923C"),
}

_RUST_MOD_CHECKED = False
_RUST_MOD: Any = None


def _load_rust_module() -> Any:
    """Try loading `wkwadrans._wkwadrans` even if geopandas is not installed."""
    global _RUST_MOD_CHECKED, _RUST_MOD
    if _RUST_MOD_CHECKED:
        return _RUST_MOD
    _RUST_MOD_CHECKED = True

    try:
        from wkwadrans import _wkwadrans as mod  # type: ignore[import-not-found]

        _RUST_MOD = mod
        return _RUST_MOD
    except Exception:
        pass

    # Fallback: load the compiled `_wkwadrans*.so/.pyd` directly when installed
    # via `pip install --no-deps wkwadrans` (bypassing geopandas import in __init__.py)
    try:
        spec = importlib.util.find_spec("wkwadrans")
        if spec and spec.submodule_search_locations:
            pkg_dir = Path(list(spec.submodule_search_locations)[0])
            for ext in ("*.so", "*.pyd"):
                matches = sorted(pkg_dir.glob(f"_wkwadrans{ext}"))
                if matches:
                    sub_spec = importlib.util.spec_from_file_location("wkwadrans._wkwadrans", str(matches[0]))
                    if sub_spec and sub_spec.loader:
                        mod = importlib.util.module_from_spec(sub_spec)
                        sub_spec.loader.exec_module(mod)
                        _RUST_MOD = mod
                        return _RUST_MOD
    except Exception:
        pass

    _RUST_MOD = None
    return None


def has_rust_backend() -> bool:
    return _load_rust_module() is not None


def backend_name(use_rust: bool = True) -> str:
    return "rust" if (use_rust and has_rust_backend()) else "python"


def _pack_lonlat_f64(points: Sequence[Tuple[float, float]]) -> bytes:
    arr = array.array("d")
    for lon, lat in points:
        arr.append(float(lon))
        arr.append(float(lat))
    return _to_le_bytes(arr)


def _unpack_array(typecode: str, raw: bytes) -> List[Any]:
    return list(_from_le_bytes(typecode, memoryview(raw)))


def _find_monorepo_city_dir(city: str) -> Optional[Path]:
    cur = Path(__file__).resolve()
    for _ in range(8):
        cand = cur / "apps" / "web" / "public" / "data" / city
        if (cand / "graph-walk.bin.gz").exists():
            return cand
        if cur.parent == cur:
            break
        cur = cur.parent
    return None


def _download_file(url: str, dest: Path, timeout_s: float = 60.0) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        tmp.write_bytes(resp.read())
    os.replace(tmp, dest)


class HybridNetwork:
    """Street-network accessibility engine backed by Rust (if installed) or pure Python."""

    def __init__(
        self,
        *,
        name: str = "custom",
        rust_net: Any = None,
        walk_graph: Optional[CsrGraph] = None,
        bike_graph: Optional[CsrGraph] = None,
        pois: Optional[PoiIndex] = None,
    ) -> None:
        if rust_net is None and walk_graph is None and bike_graph is None:
            raise WkwadransError("Network requires at least one of walk or bike graph.")
        self.name = name
        self._rust = rust_net
        self._walk = walk_graph
        self._bike = bike_graph
        self._pois = pois if pois is not None else PoiIndex.empty()

    @property
    def engine(self) -> str:
        return "rust" if self._rust is not None else "python"

    @property
    def modes(self) -> List[str]:
        if self._rust is not None:
            return list(self._rust.modes())
        out = []
        if self._walk is not None:
            out.append("walk")
        if self._bike is not None:
            out.append("bike")
        return out

    @property
    def bbox(self) -> Tuple[float, float, float, float]:
        if self._rust is not None:
            bb = self._rust.bbox()
            return (float(bb[0]), float(bb[1]), float(bb[2]), float(bb[3]))
        if self._walk is not None and self._bike is not None:
            w, b = self._walk.bbox, self._bike.bbox
            return (min(w[0], b[0]), min(w[1], b[1]), max(w[2], b[2]), max(w[3], b[3]))
        g = self._walk or self._bike
        assert g is not None
        return g.bbox

    @property
    def categories(self) -> List[str]:
        if self._rust is not None:
            return list(self._rust.categories())
        return list(self._pois.categories)

    def node_count(self, mode: str = "walk") -> int:
        if self._rust is not None:
            return int(self._rust.node_count(mode))
        g = self._graph_for(mode)
        return g.node_count

    def edge_count(self, mode: str = "walk") -> int:
        if self._rust is not None:
            return int(self._rust.edge_count(mode))
        g = self._graph_for(mode)
        return g.edge_count

    def poi_count(self) -> int:
        if self._rust is not None:
            return int(self._rust.poi_count())
        return len(self._pois.items)

    def entity_count(self) -> int:
        if self._rust is not None:
            return int(self._rust.entity_count())
        return self._pois.entity_count

    def _graph_for(self, mode: str) -> CsrGraph:
        if mode == "walk" and self._walk is not None:
            return self._walk
        if mode == "bike" and self._bike is not None:
            return self._bike
        raise WkwadransError(f"Travel mode '{mode}' is not loaded in network '{self.name}'.")

    @classmethod
    def from_wkwg_bytes(
        cls,
        walk_bytes: Optional[bytes] = None,
        bike_bytes: Optional[bytes] = None,
        pois_bytes: Optional[bytes] = None,
        *,
        name: str = "custom",
        prefer_rust: bool = True,
    ) -> "HybridNetwork":
        if prefer_rust:
            rmod = _load_rust_module()
            if rmod is not None:
                rnet = rmod.RustNetwork.from_wkwg_bytes(walk_bytes, bike_bytes, pois_bytes)
                return cls(name=name, rust_net=rnet)

        walk = CsrGraph.from_bytes(walk_bytes) if walk_bytes is not None else None
        bike = CsrGraph.from_bytes(bike_bytes) if bike_bytes is not None else None
        wn = walk.node_count if walk is not None else 0
        bn = bike.node_count if bike is not None else 0
        pois = PoiIndex.from_json_bytes(pois_bytes, wn, bn) if pois_bytes is not None else PoiIndex.empty()
        return cls(name=name, walk_graph=walk, bike_graph=bike, pois=pois)

    @classmethod
    def load(
        cls,
        path: str | Path,
        *,
        prefer_rust: bool = True,
    ) -> "HybridNetwork":
        p = Path(path)
        if not p.exists():
            raise WkwadransError(f"Network path does not exist: {p}")

        if p.is_dir():
            walk_p = p / "graph-walk.bin.gz"
            if not walk_p.exists():
                walk_p = p / "graph-walk.bin"
            bike_p = p / "graph-bike.bin.gz"
            if not bike_p.exists():
                bike_p = p / "graph-bike.bin"
            pois_p = p / "pois.json"
            wb = walk_p.read_bytes() if walk_p.exists() else None
            bb = bike_p.read_bytes() if bike_p.exists() else None
            pb = pois_p.read_bytes() if pois_p.exists() else None
            if wb is None and bb is None:
                raise WkwadransError(f"No graph-walk.bin.gz or graph-bike.bin.gz found in {p}")
            return cls.from_wkwg_bytes(wb, bb, pb, name=p.name, prefer_rust=prefer_rust)

        if p.suffix.lower() in (".wkw", ".zip"):
            with zipfile.ZipFile(p, "r") as zf:
                names = set(zf.namelist())
                manifest = json.loads(zf.read("manifest.json").decode("utf-8")) if "manifest.json" in names else {}
                wb = zf.read("graph-walk.bin.gz") if "graph-walk.bin.gz" in names else (
                    zf.read("graph-walk.bin") if "graph-walk.bin" in names else None
                )
                bb = zf.read("graph-bike.bin.gz") if "graph-bike.bin.gz" in names else (
                    zf.read("graph-bike.bin") if "graph-bike.bin" in names else None
                )
                pb = zf.read("pois.json") if "pois.json" in names else None
            return cls.from_wkwg_bytes(wb, bb, pb, name=str(manifest.get("name", p.stem)), prefer_rust=prefer_rust)

        raw = p.read_bytes()
        if prefer_rust:
            rmod = _load_rust_module()
            if rmod is not None:
                rnet = rmod.RustNetwork.from_single_wkwg_bytes(raw)
                return cls(name=p.stem, rust_net=rnet)
        g = CsrGraph.from_bytes(raw)
        if g.mode == "walk":
            return cls(name=p.stem, walk_graph=g, pois=PoiIndex.empty())
        return cls(name=p.stem, bike_graph=g, pois=PoiIndex.empty())

    @classmethod
    def load_city(
        cls,
        city: str,
        modes: Sequence[str] = ("walk", "bike"),
        *,
        data_dir: Optional[str | Path] = None,
        base_url: str = DEFAULT_CITY_BASE_URL,
        cache_dir: Optional[str | Path] = None,
        prefer_rust: bool = True,
    ) -> "HybridNetwork":
        slug = city.strip().lower()
        if slug not in POLISH_CITY_SLUGS:
            raise WkwadransError(
                f"Unknown pre-built city '{city}'. Available: {', '.join(POLISH_CITY_SLUGS)}."
            )
        want_walk = "walk" in modes
        want_bike = "bike" in modes
        if not want_walk and not want_bike:
            raise WkwadransError("At least one of 'walk' or 'bike' must be requested.")

        local: Optional[Path] = None
        if data_dir is not None:
            cand = Path(data_dir) / slug
            if (cand / "graph-walk.bin.gz").exists() or (cand / "graph-bike.bin.gz").exists():
                local = cand
        if local is None:
            local = _find_monorepo_city_dir(slug)

        if local is None:
            cdir = (Path(cache_dir) if cache_dir is not None else default_cache_dir()) / "cities" / slug
            cdir.mkdir(parents=True, exist_ok=True)
            base = base_url.rstrip("/")
            needed = ["pois.json"]
            if want_walk:
                needed.append("graph-walk.bin.gz")
            if want_bike:
                needed.append("graph-bike.bin.gz")
            for fn in needed:
                target = cdir / fn
                if not target.exists():
                    _download_file(f"{base}/{slug}/{fn}", target)
            local = cdir

        wb = (local / "graph-walk.bin.gz").read_bytes() if (want_walk and (local / "graph-walk.bin.gz").exists()) else None
        bb = (local / "graph-bike.bin.gz").read_bytes() if (want_bike and (local / "graph-bike.bin.gz").exists()) else None
        pb = (local / "pois.json").read_bytes() if (local / "pois.json").exists() else None
        return cls.from_wkwg_bytes(wb, bb, pb, name=slug, prefer_rust=prefer_rust)

    @classmethod
    def from_place(
        cls,
        place: str,
        modes: Sequence[str] = ("walk", "bike"),
        *,
        include_pois: bool = True,
        buffer_m: Optional[float] = None,
        pbf_path: Optional[str | Path] = None,
        cache_dir: Optional[str | Path] = None,
        prefer_rust: bool = True,
    ) -> "HybridNetwork":
        cdir = Path(cache_dir) if cache_dir is not None else default_cache_dir()
        raw_bbox, display = geocode_place_bbox(place, cache_dir=cdir)
        return cls.from_bbox(
            raw_bbox,
            modes=modes,
            include_pois=include_pois,
            buffer_m=buffer_m,
            pbf_path=pbf_path,
            name=display.split(",")[0].strip() or place,
            cache_dir=cdir,
            prefer_rust=prefer_rust,
        )

    @classmethod
    def from_bbox(
        cls,
        bbox: Tuple[float, float, float, float],
        modes: Sequence[str] = ("walk", "bike"),
        *,
        include_pois: bool = True,
        buffer_m: Optional[float] = None,
        pbf_path: Optional[str | Path] = None,
        name: str = "boundary",
        cache_dir: Optional[str | Path] = None,
        prefer_rust: bool = True,
    ) -> "HybridNetwork":
        want_walk = "walk" in modes
        want_bike = "bike" in modes
        if not want_walk and not want_bike:
            raise WkwadransError("At least one of 'walk' or 'bike' must be requested.")
        pad = buffer_m if buffer_m is not None else (3800.0 if want_bike else 1400.0)
        padded = pad_bbox_meters(bbox, pad)

        if pbf_path is not None:
            return cls.from_pbf(
                pbf_path,
                bbox=padded,
                modes=modes,
                include_pois=include_pois,
                name=name,
            )

        cdir = Path(cache_dir) if cache_dir is not None else default_cache_dir()
        ovp = fetch_overpass_json(padded, include_pois=include_pois, cache_dir=cdir)
        walk_g, bike_g, pois = build_from_overpass_json(
            ovp,
            padded,
            build_walk=want_walk,
            build_bike=want_bike,
            include_pois=include_pois,
        )
        if prefer_rust and has_rust_backend():
            wb = walk_g.to_wkwg_bytes() if walk_g is not None else None
            bb = bike_g.to_wkwg_bytes() if bike_g is not None else None
            pb = pois.to_json_bytes()
            return cls.from_wkwg_bytes(wb, bb, pb, name=name, prefer_rust=True)
        return cls(name=name, walk_graph=walk_g, bike_graph=bike_g, pois=pois)

    @classmethod
    def from_pbf(
        cls,
        pbf_path: str | Path,
        bbox: Tuple[float, float, float, float],
        modes: Sequence[str] = ("walk", "bike"),
        *,
        include_pois: bool = True,
        name: Optional[str] = None,
    ) -> "HybridNetwork":
        rmod = _load_rust_module()
        if rmod is None:
            raise WkwadransError(
                "Parsing local .osm.pbf files requires the compiled Rust engine (`wkwadrans`). "
                "Install it in QGIS's Python environment with `pip install --no-deps wkwadrans` "
                "(or use Overpass / a pre-built .wkw archive)."
            )
        p = Path(pbf_path)
        if not p.exists():
            raise WkwadransError(f"PBF file not found: {p}")
        want_walk = "walk" in modes
        want_bike = "bike" in modes
        rnet = rmod.RustNetwork.from_pbf(str(p), [float(x) for x in bbox], want_walk, want_bike, include_pois)
        return cls(name=name or p.stem, rust_net=rnet)

    @classmethod
    def from_polylines(
        cls,
        polylines: Sequence[Tuple[Sequence[Tuple[float, float]], float, bool, bool, int]],
        mode: str = "walk",
        *,
        prune_islands: bool = True,
        name: str = "custom_streets",
        prefer_rust: bool = True,
    ) -> "HybridNetwork":
        if prefer_rust:
            rmod = _load_rust_module()
            if rmod is not None:
                # Rust expects [(coords_list, speed_mps, allow_fwd, allow_bwd, road_class)]
                rust_in = [
                    ([(float(lo), float(la)) for lo, la in coords], float(spd), bool(fwd), bool(bwd), int(rc))
                    for coords, spd, fwd, bwd, rc in polylines
                ]
                rnet = rmod.RustNetwork.from_polylines(rust_in, mode, prune_islands, 0.0)
                return cls(name=name, rust_net=rnet)

        g = build_graph_from_polylines(polylines, mode=mode, prune_islands=prune_islands)
        if mode == "walk":
            return cls(name=name, walk_graph=g, pois=PoiIndex.empty())
        return cls(name=name, bike_graph=g, pois=PoiIndex.empty())

    def attach_custom_pois(
        self,
        category: str,
        entries: Sequence[Tuple[int, float, float, str]],
        *,
        max_snap_m: float = 250.0,
        replace_category: bool = False,
    ) -> int:
        if self._rust is not None:
            clean = [(int(g), float(lo), float(la), str(nm)) for g, lo, la, nm in entries]
            return int(self._rust.attach_custom_pois(category, clean, float(max_snap_m), bool(replace_category)))
        return self._pois.attach_custom(
            category,
            entries,
            self._walk,
            self._bike,
            max_snap_m=max_snap_m,
            replace_category=replace_category,
        )

    def reach(
        self,
        lon: float,
        lat: float,
        *,
        mode: str = "walk",
        minutes: float = 15.0,
        max_snap_m: float = 250.0,
    ) -> ReachResult:
        max_seconds = float(minutes) * 60.0
        if self._rust is not None:
            raw = self._rust.reach(float(lon), float(lat), mode, float(max_seconds), float(max_snap_m))
            cat_names = list(raw["categories"])
            cat_counts = {c: int(n) for c, n in zip(cat_names, raw["category_counts"])}
            p_eids = _unpack_array("I", raw["poi_entity_id"])
            p_cidx = _unpack_array("H", raw["poi_cat_idx"])
            p_lons = _unpack_array("d", raw["poi_lon"])
            p_lats = _unpack_array("d", raw["poi_lat"])
            p_ts = _unpack_array("f", raw["poi_travel_time_s"])
            p_names = list(raw["poi_names"])
            pois = [
                ReachedPoi(
                    entity_id=int(p_eids[i]),
                    category=cat_names[p_cidx[i]] if p_cidx[i] < len(cat_names) else "unknown",
                    lon=float(p_lons[i]),
                    lat=float(p_lats[i]),
                    travel_time_s=float(p_ts[i]),
                    name=str(p_names[i]),
                )
                for i in range(int(raw["poi_count"]))
            ]
            return ReachResult(
                mode=str(raw["mode"]),
                start_lon=float(raw["start_lon"]),
                start_lat=float(raw["start_lat"]),
                snapped_lon=float(raw["snapped_lon"]),
                snapped_lat=float(raw["snapped_lat"]),
                snap_distance_m=float(raw["snap_distance_m"]),
                max_seconds=float(raw["max_seconds"]),
                total_reached_m=float(raw["total_reached_m"]),
                edge_from_lon=_unpack_array("d", raw["edge_from_lon"]),
                edge_from_lat=_unpack_array("d", raw["edge_from_lat"]),
                edge_to_lon=_unpack_array("d", raw["edge_to_lon"]),
                edge_to_lat=_unpack_array("d", raw["edge_to_lat"]),
                edge_t_start=_unpack_array("f", raw["edge_t_start"]),
                edge_t_end=_unpack_array("f", raw["edge_t_end"]),
                edge_class=list(raw["edge_class"]),
                edge_length_m=_unpack_array("f", raw["edge_length_m"]),
                pois=pois,
                categories=cat_names,
                category_counts=cat_counts,
            )

        return py_compute_reach(
            self._graph_for(mode),
            self._pois,
            float(lon),
            float(lat),
            max_seconds=max_seconds,
            max_snap_m=float(max_snap_m),
        )

    def score_points(
        self,
        origins: Sequence[Tuple[float, float]],
        *,
        mode: str = "walk",
        minutes: float = 15.0,
        max_snap_m: float = 250.0,
        categories: Optional[Sequence[str]] = None,
        progress_cb: ProgressFn = None,
        cancel_cb: CancelFn = None,
    ) -> BatchScoreResult:
        max_seconds = float(minutes) * 60.0
        if self._rust is not None:
            buf = _pack_lonlat_f64(origins)
            cat_arg = list(categories) if categories is not None else None
            raw = self._rust.score_points(buf, mode, float(max_seconds), float(max_snap_m), cat_arg)
            cats = list(raw["categories"])
            k = len(cats)
            n = int(raw["num_origins"])
            snapped = [bool(b) for b in raw["snapped"]]
            snap_dist = _unpack_array("f", raw["snap_distance_m"])
            reached_km = _unpack_array("f", raw["reached_km"])
            flat_counts = _unpack_array("I", raw["counts"])
            flat_nearest = _unpack_array("f", raw["nearest_s"])
            cats_reached = _unpack_array("H", raw["categories_reached"])
            counts_rows = [flat_counts[i * k : (i + 1) * k] for i in range(n)]
            nearest_rows = [flat_nearest[i * k : (i + 1) * k] for i in range(n)]
            if progress_cb is not None:
                progress_cb(n, n)
            return BatchScoreResult(
                categories=cats,
                snapped=snapped,
                snap_distance_m=snap_dist,
                reached_km=reached_km,
                counts=counts_rows,
                nearest_s=nearest_rows,
                categories_reached=cats_reached,
            )

        return py_score_points_batch(
            self._graph_for(mode),
            self._pois,
            origins,
            max_seconds=max_seconds,
            max_snap_m=float(max_snap_m),
            categories=categories,
            progress_cb=progress_cb,
            cancel_cb=cancel_cb,
        )

    def travel_time_matrix(
        self,
        origins: Sequence[Tuple[float, float]],
        destinations: Sequence[Tuple[float, float]],
        *,
        mode: str = "walk",
        max_minutes: float = 15.0,
        max_snap_m: float = 250.0,
        progress_cb: ProgressFn = None,
        cancel_cb: CancelFn = None,
    ) -> OdMatrixResult:
        max_seconds = float(max_minutes) * 60.0
        if self._rust is not None:
            raw = self._rust.travel_time_matrix(
                _pack_lonlat_f64(origins),
                _pack_lonlat_f64(destinations),
                mode,
                float(max_seconds),
                float(max_snap_m),
            )
            if progress_cb is not None:
                progress_cb(len(origins), len(origins))
            return OdMatrixResult(
                origin_idx=_unpack_array("I", raw["origin_idx"]),
                dest_idx=_unpack_array("I", raw["dest_idx"]),
                travel_time_s=_unpack_array("f", raw["travel_time_s"]),
            )

        return py_travel_time_matrix(
            self._graph_for(mode),
            origins,
            destinations,
            max_seconds=max_seconds,
            max_snap_m=float(max_snap_m),
            progress_cb=progress_cb,
            cancel_cb=cancel_cb,
        )

    def save(self, path: str | Path) -> Path:
        out = Path(path)
        out.parent.mkdir(parents=True, exist_ok=True)
        manifest = {
            "format": "wkw",
            "version": 1,
            "name": self.name,
            "modes": self.modes,
            "bbox": list(self.bbox),
            "categories": self.categories,
        }
        with zipfile.ZipFile(out, "w") as zf:
            zf.writestr("manifest.json", json.dumps(manifest, indent=2), compress_type=zipfile.ZIP_DEFLATED)
            for m in self.modes:
                if self._rust is not None:
                    gz_bytes = bytes(self._rust.to_wkwg_gzip_bytes(m))
                else:
                    gz_bytes = self._graph_for(m).to_wkwg_gzip_bytes()
                zf.writestr(f"graph-{m}.bin.gz", gz_bytes, compress_type=zipfile.ZIP_STORED)
            if self._rust is not None:
                pois_bytes = bytes(self._rust.pois_to_json_bytes())
            else:
                pois_bytes = self._pois.to_json_bytes()
            zf.writestr("pois.json", pois_bytes, compress_type=zipfile.ZIP_DEFLATED)
        return out
