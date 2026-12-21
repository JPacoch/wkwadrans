from typing import Any

class RustNetwork:
    @staticmethod
    def from_wkwg_bytes(
        walk_bytes: bytes | None = None,
        bike_bytes: bytes | None = None,
        pois_json_bytes: bytes | None = None,
    ) -> RustNetwork: ...
    @staticmethod
    def from_single_wkwg_bytes(raw_bytes: bytes) -> RustNetwork: ...
    @staticmethod
    def from_pbf(
        pbf_path: str,
        bbox: tuple[float, float, float, float],
        build_walk: bool = True,
        build_bike: bool = True,
        include_pois: bool = True,
    ) -> RustNetwork: ...
    @staticmethod
    def from_polylines(
        edges: list[tuple[list[tuple[float, float]], float, bool, bool, int]],
        mode: str = "walk",
        prune_islands: bool = True,
        simplify_tol_m: float = 0.0,
    ) -> RustNetwork: ...
    @staticmethod
    def from_osm_raw(
        ways: list[
            tuple[
                list[tuple[int, float, float]],
                float | None,
                tuple[float, bool, bool] | None,
                int,
            ]
        ],
        point_pois: list[tuple[str, float, float, str, int, bool]],
        park_rings: list[tuple[str, str, list[tuple[float, float]]]],
        entrances: list[tuple[float, float]],
        bbox: tuple[float, float, float, float],
        build_walk: bool = True,
        build_bike: bool = True,
        include_pois: bool = True,
    ) -> RustNetwork: ...
    def modes(self) -> list[str]: ...
    def bbox(self) -> tuple[float, float, float, float]: ...
    def node_count(self, mode: str) -> int: ...
    def edge_count(self, mode: str) -> int: ...
    def categories(self) -> list[str]: ...
    def poi_count(self) -> int: ...
    def entity_count(self) -> int: ...
    def to_wkwg_gzip_bytes(self, mode: str) -> bytes: ...
    def pois_to_json_bytes(self) -> bytes: ...
    def attach_custom_pois(
        self,
        category: str,
        entries: list[tuple[int, float, float, str]],
        max_snap_m: float = 250.0,
        replace_category: bool = False,
    ) -> int: ...
    def reach(
        self,
        lon: float,
        lat: float,
        mode: str = "walk",
        max_seconds: float = 900.0,
        max_snap_m: float = 250.0,
    ) -> dict[str, Any]: ...
    def score_points(
        self,
        origins_f64_bytes: bytes,
        mode: str = "walk",
        max_seconds: float = 900.0,
        max_snap_m: float = 250.0,
        categories: list[str] | None = None,
    ) -> dict[str, Any]: ...
    def travel_time_matrix(
        self,
        origins_f64_bytes: bytes,
        destinations_f64_bytes: bytes,
        mode: str = "walk",
        max_seconds: float = 900.0,
        max_snap_m: float = 250.0,
    ) -> dict[str, Any]: ...

def py_eval_walk_tags(tags: dict[str, str]) -> float | None: ...
def py_eval_bike_tags(tags: dict[str, str]) -> tuple[float, bool, bool] | None: ...
def py_classify_poi_tags(tags: dict[str, str]) -> str | None: ...
def py_road_class_of(highway: str) -> int: ...
