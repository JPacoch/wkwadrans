#!/usr/bin/env python3
# /// script
# requires-python = ">=3.12"
# dependencies = [
#     "httpx>=0.28.1",
#     "osmium>=4.0.2",
#     "shapely>=2.0.7",
# ]
# ///
"""Offline OpenStreetMap data pipeline for the w kwadrans web app (10 Polish cities).

Downloads regional Geofabrik .osm.pbf files (cached under apps/web/scripts/.cache/)
and outputs compact binary CSR graphs and static JSON assets to apps/web/public/data/<city>/:
  - graph-walk.bin.gz
  - graph-bike.bin.gz
  - pois.json
  - basemap.json
  - streets.json

Usage (from apps/web/):
  uv run scripts/build_data.py --city bydgoszcz
  uv run scripts/build_data.py --city all
  uv run scripts/build_data.py --city warszawa --skip-download
"""

from __future__ import annotations

import argparse
import array
import gzip
import json
import math
import struct
import sys
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import osmium
import osmium.geom
from shapely import STRtree, clip_by_rect, unary_union, wkb
from shapely.geometry import (
    GeometryCollection,
    LineString,
    MultiLineString,
    MultiPolygon,
    Point,
    Polygon,
    box,
)
from shapely.geometry.base import BaseGeometry
from shapely.ops import polygonize

# ---------------------------------------------------------------------------
# City configuration (cleanly extensible for additional cities later)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CityConfig:
    slug: str
    name: str
    south: float
    west: float
    north: float
    east: float
    pbf_url: str
    pbf_filename: str
    curated_districts: tuple[tuple[str, float, float], ...] = ()


BYDGOSZCZ_CURATED_DISTRICTS: tuple[tuple[str, float, float], ...] = (
    ("Stare Miasto", 18.0005, 53.1220),
    ("Śródmieście", 18.0060, 53.1295),
    ("Bocianowo", 18.0030, 53.1365),
    ("Bielawy", 18.0320, 53.1355),
    ("Leśne", 18.0210, 53.1475),
    ("Myślęcinek", 18.0330, 53.1660),
    ("Bartodzieje", 18.0460, 53.1285),
    ("Skrzetusko", 18.0335, 53.1255),
    ("Babia Wieś", 18.0210, 53.1190),
    ("Szwederowo", 17.9910, 53.1125),
    ("Górzyskowo", 17.9770, 53.1055),
    ("Błonie", 17.9685, 53.1175),
    ("Wilczak", 17.9755, 53.1260),
    ("Okole", 17.9810, 53.1310),
    ("Miedzyń", 17.9430, 53.1305),
    ("Prądy", 17.9180, 53.1315),
    ("Czyżkówko", 17.9675, 53.1415),
    ("Flisy", 17.9495, 53.1425),
    ("Osowa Góra", 17.9240, 53.1485),
    ("Piaski", 17.9815, 53.1535),
    ("Smukała", 17.9665, 53.1735),
    ("Jachcice", 17.9890, 53.1430),
    ("Wzgórze Wolności", 18.0125, 53.1135),
    ("Glinki", 18.0255, 53.1005),
    ("Wyżyny", 18.0390, 53.1075),
    ("Kapuściska", 18.0575, 53.1095),
    ("Zimne Wody", 18.0750, 53.1140),
    ("Czersko Polskie", 18.1050, 53.1150),
    ("Brdyujście", 18.1180, 53.1290),
    ("Bydgoszcz Wschód", 18.0810, 53.1290),
    ("Fordon", 18.1520, 53.1520),
    ("Stary Fordon", 18.17385, 53.14942),
    ("Nowy Fordon", 18.1560, 53.1565),
    ("Tatrzańskie", 18.1650, 53.1645),
    ("Szybowników", 18.1510, 53.1620),
    ("Przylesie", 18.1445, 53.1670),
    ("Bohaterów", 18.1365, 53.1545),
    ("Bajka", 18.1500, 53.1490),
    ("Eskulapa", 18.1290, 53.1675),
    ("Mariampol", 18.1735, 53.1765),
    ("Łęgnowo", 18.1080, 53.0955),
)


def _geofabrik(region: str) -> tuple[str, str]:
    fname = f"{region}-latest.osm.pbf"
    return f"https://download.geofabrik.de/europe/poland/{fname}", fname


CITIES: dict[str, CityConfig] = {
    "bydgoszcz": CityConfig(
        slug="bydgoszcz",
        name="Bydgoszcz",
        south=53.065,
        west=17.900,
        north=53.195,
        east=18.210,
        pbf_url=_geofabrik("kujawsko-pomorskie")[0],
        pbf_filename=_geofabrik("kujawsko-pomorskie")[1],
        curated_districts=BYDGOSZCZ_CURATED_DISTRICTS,
    ),
    "warszawa": CityConfig(
        slug="warszawa",
        name="Warszawa",
        south=52.100,
        west=20.855,
        north=52.365,
        east=21.255,
        pbf_url=_geofabrik("mazowieckie")[0],
        pbf_filename=_geofabrik("mazowieckie")[1],
    ),
    "krakow": CityConfig(
        slug="krakow",
        name="Kraków",
        south=49.975,
        west=19.800,
        north=50.125,
        east=20.175,
        pbf_url=_geofabrik("malopolskie")[0],
        pbf_filename=_geofabrik("malopolskie")[1],
    ),
    "wroclaw": CityConfig(
        slug="wroclaw",
        name="Wrocław",
        south=51.045,
        west=16.840,
        north=51.195,
        east=17.170,
        pbf_url=_geofabrik("dolnoslaskie")[0],
        pbf_filename=_geofabrik("dolnoslaskie")[1],
    ),
    "poznan": CityConfig(
        slug="poznan",
        name="Poznań",
        south=52.315,
        west=16.790,
        north=52.495,
        east=17.070,
        pbf_url=_geofabrik("wielkopolskie")[0],
        pbf_filename=_geofabrik("wielkopolskie")[1],
    ),
    "trojmiasto": CityConfig(
        slug="trojmiasto",
        name="Trójmiasto",
        south=54.295,
        west=18.420,
        north=54.580,
        east=18.780,
        pbf_url=_geofabrik("pomorskie")[0],
        pbf_filename=_geofabrik("pomorskie")[1],
    ),
    "lodz": CityConfig(
        slug="lodz",
        name="Łódź",
        south=51.690,
        west=19.335,
        north=51.855,
        east=19.625,
        pbf_url=_geofabrik("lodzkie")[0],
        pbf_filename=_geofabrik("lodzkie")[1],
    ),
    "szczecin": CityConfig(
        slug="szczecin",
        name="Szczecin",
        south=53.360,
        west=14.440,
        north=53.505,
        east=14.745,
        pbf_url=_geofabrik("zachodniopomorskie")[0],
        pbf_filename=_geofabrik("zachodniopomorskie")[1],
    ),
    "lublin": CityConfig(
        slug="lublin",
        name="Lublin",
        south=51.180,
        west=22.460,
        north=51.295,
        east=22.665,
        pbf_url=_geofabrik("lubelskie")[0],
        pbf_filename=_geofabrik("lubelskie")[1],
    ),
    "bialystok": CityConfig(
        slug="bialystok",
        name="Białystok",
        south=53.075,
        west=23.065,
        north=53.185,
        east=23.255,
        pbf_url=_geofabrik("podlaskie")[0],
        pbf_filename=_geofabrik("podlaskie")[1],
    ),
}

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / "scripts" / ".cache"
OUT_DIR = ROOT / "public" / "data"

WALK_SPEED_MPS = 4.8 / 3.6  # 1.3333 m/s
BIKE_SPEED_MPS = 15.0 / 3.6  # 4.1667 m/s

CATEGORIES = [
    "coffee",
    "bakery",
    "restaurant",
    "transit",
    "parks",
    "grocery",
    "pharmacy",
    "playground",
]
CAT_INDEX = {c: i for i, c in enumerate(CATEGORIES)}

# ---------------------------------------------------------------------------
# Fast local metric helpers
# ---------------------------------------------------------------------------


class LocalProj:
    def __init__(self, center_lon: float, center_lat: float) -> None:
        self.lon0 = center_lon
        self.lat0 = center_lat
        self.kx = 111_320.0 * math.cos(math.radians(center_lat))
        self.ky = 110_574.0

    def to_xy(self, lon: float, lat: float) -> tuple[float, float]:
        return (lon - self.lon0) * self.kx, (lat - self.lat0) * self.ky

    def dist_m(self, lon1: float, lat1: float, lon2: float, lat2: float) -> float:
        dx = (lon2 - lon1) * self.kx
        dy = (lat2 - lat1) * self.ky
        return math.hypot(dx, dy)

    def deg_area_to_m2(self, deg_area: float) -> float:
        return deg_area * self.kx * self.ky


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    r = 6_371_000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp * 0.5) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl * 0.5) ** 2
    return 2.0 * r * math.asin(math.sqrt(min(1.0, a)))


def normalize_name(name: str) -> str:
    return " ".join(name.strip().lower().split())


def round5(v: float) -> float:
    return round(v, 5)


# ---------------------------------------------------------------------------
# Download PBF with exponential backoff
# ---------------------------------------------------------------------------


def download_pbf(city: CityConfig, refresh: bool = False) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    target = CACHE_DIR / city.pbf_filename
    if target.exists() and target.stat().st_size > 1_000_000 and not refresh:
        mb = target.stat().st_size / (1024 * 1024)
        print(f"[download] Using cached {target.name} ({mb:.1f} MB)")
        return target

    tmp = target.with_suffix(".pbf.part")
    max_attempts = 5
    for attempt in range(1, max_attempts + 1):
        try:
            print(f"[download] Fetching {city.pbf_url} (attempt {attempt}/{max_attempts})...")
            with httpx.Client(
                follow_redirects=True,
                timeout=httpx.Timeout(connect=30.0, read=120.0, write=30.0, pool=30.0),
                headers={"User-Agent": "Bydgoszcz15-DataBuilder/1.0 (+https://openstreetmap.org)"},
            ) as client:
                with client.stream("GET", city.pbf_url) as resp:
                    resp.raise_for_status()
                    total = int(resp.headers.get("content-length", "0"))
                    downloaded = 0
                    last_pct = -1
                    with tmp.open("wb") as fh:
                        for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                            fh.write(chunk)
                            downloaded += len(chunk)
                            if total > 0:
                                pct = int(downloaded * 100 / total)
                                if pct >= last_pct + 10:
                                    last_pct = pct
                                    print(
                                        f"  {pct:3d}% ({downloaded / 1048576:.1f} / {total / 1048576:.1f} MB)",
                                        flush=True,
                                    )
            tmp.replace(target)
            print(f"[download] Saved {target} ({target.stat().st_size / 1048576:.1f} MB)")
            return target
        except Exception as exc:
            wait = min(60, 2**attempt)
            print(f"[download] Error: {exc}.", file=sys.stderr)
            if attempt == max_attempts:
                raise
            print(f"[download] Retrying in {wait}s...", file=sys.stderr)
            time.sleep(wait)
    raise RuntimeError("Unreachable")


# ---------------------------------------------------------------------------
# Highway classification & speeds
# ---------------------------------------------------------------------------

BLOCKED_HIGHWAYS = {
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

MAJOR_HIGHWAYS = {
    "trunk",
    "trunk_link",
    "primary",
    "primary_link",
    "secondary",
    "secondary_link",
    "tertiary",
    "tertiary_link",
}

URBAN_HIGHWAYS = {
    "unclassified",
    "residential",
    "living_street",
    "service",
    "road",
}

UNPAVED_ROUGH = {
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

UNPAVED_MILD = {
    "compacted",
    "fine_gravel",
    "sett",
    "unhewn_cobblestone",
    "paving_stones",
    "grass_paver",
}

YES_VALUES = {"yes", "designated", "permissive", "official", "destination"}
NO_VALUES = {"no", "private", "military", "restricted"}


def road_class_of(hw: str) -> int:
    if hw in MAJOR_HIGHWAYS:
        return 0
    if hw in URBAN_HIGHWAYS:
        return 1
    if hw in {"footway", "pedestrian", "path", "cycleway", "bridleway"}:
        return 2
    return 3  # track, steps


def eval_walk(tags: dict[str, str]) -> float | None:
    """Return walking speed in m/s or None if impassable."""
    hw = tags.get("highway")
    if not hw or hw in BLOCKED_HIGHWAYS:
        return None
    if tags.get("indoor") == "yes":
        return None

    foot = tags.get("foot", "")
    access = tags.get("access", "")

    if foot in NO_VALUES:
        return None
    if access in NO_VALUES and foot not in YES_VALUES:
        return None

    if hw in {"motorway", "motorway_link"}:
        return None
    if hw in {"trunk", "trunk_link"} or tags.get("motorroad") == "yes":
        sidewalk = tags.get("sidewalk", "")
        if foot not in YES_VALUES and sidewalk not in {"yes", "both", "left", "right"}:
            return None

    if hw == "cycleway":
        if foot not in YES_VALUES and tags.get("segregated") not in {"yes", "no"}:
            return None

    if hw == "service":
        svc = tags.get("service", "")
        if svc in {"driveway", "emergency_access", "bus", "drive-through", "parking_aisle"}:
            if foot not in YES_VALUES:
                return None

    speed = WALK_SPEED_MPS
    if hw == "steps":
        speed *= 0.65
    elif hw == "track":
        speed *= 0.90
        if tags.get("surface") in UNPAVED_ROUGH:
            speed *= 0.90
    elif tags.get("surface") in {"sand", "mud"}:
        speed *= 0.80

    return speed


def eval_bike(tags: dict[str, str]) -> tuple[float, bool, bool] | None:
    """Return (speed_mps, allow_forward, allow_backward) or None if impassable."""
    hw = tags.get("highway")
    if not hw or hw in BLOCKED_HIGHWAYS:
        return None
    if tags.get("indoor") == "yes":
        return None
    if hw in {"steps", "motorway", "motorway_link"}:
        return None

    bicycle = tags.get("bicycle", "")
    access = tags.get("access", "")

    if bicycle in NO_VALUES or bicycle == "dismount":
        return None
    if access in NO_VALUES and bicycle not in YES_VALUES:
        return None

    if hw in {"trunk", "trunk_link"} or tags.get("motorroad") == "yes":
        if bicycle not in YES_VALUES:
            return None

    if hw in {"footway", "bridleway"}:
        if bicycle not in YES_VALUES:
            return None
    elif hw == "pedestrian":
        if bicycle not in YES_VALUES:
            return None
    elif hw == "path":
        # Allow path if bicycle allowed or not exclusively foot-designated
        foot = tags.get("foot", "")
        if bicycle not in YES_VALUES and foot == "designated":
            return None
    elif hw == "service":
        svc = tags.get("service", "")
        if svc in {"driveway", "emergency_access", "bus", "drive-through", "parking_aisle"}:
            if bicycle not in YES_VALUES:
                return None

    speed = BIKE_SPEED_MPS
    surface = tags.get("surface", "")
    tracktype = tags.get("tracktype", "")
    if surface in UNPAVED_ROUGH or tracktype in {"grade4", "grade5"}:
        speed *= 0.70
    elif surface in UNPAVED_MILD or tracktype == "grade3":
        speed *= 0.85
    elif hw == "track" and surface not in {"asphalt", "paved", "concrete", "compacted"}:
        speed *= 0.78
    elif hw == "path" and surface not in {"asphalt", "paved", "concrete", "paving_stones"}:
        speed *= 0.82
    elif hw == "living_street":
        speed *= 0.88
    elif hw == "pedestrian":
        speed *= 0.72

    # Oneway rules
    allow_fwd = True
    allow_bwd = True
    oneway = tags.get("oneway", "")
    junction = tags.get("junction", "")
    if junction in {"roundabout", "circular"} and oneway != "no":
        allow_bwd = False
    elif oneway in {"yes", "1", "true"}:
        allow_bwd = False
    elif oneway in {"-1", "reverse"}:
        allow_fwd = False

    oneway_bike = tags.get("oneway:bicycle", "")
    if oneway_bike in {"no", "0", "false"}:
        allow_fwd = True
        allow_bwd = True
    elif oneway_bike in {"yes", "1", "true"}:
        allow_fwd = True
        allow_bwd = False
    elif oneway_bike in {"-1", "reverse"}:
        allow_fwd = False
        allow_bwd = True
    else:
        for key in ("cycleway", "cycleway:left", "cycleway:right", "cycleway:both"):
            val = tags.get(key, "")
            if "opposite" in val:
                allow_fwd = True
                allow_bwd = True
                break

    if not allow_fwd and not allow_bwd:
        return None
    return speed, allow_fwd, allow_bwd


# ---------------------------------------------------------------------------
# POI classification
# ---------------------------------------------------------------------------


def classify_poi(tags: dict[str, str]) -> str | None:
    amenity = tags.get("amenity", "")
    shop = tags.get("shop", "")
    highway = tags.get("highway", "")
    railway = tags.get("railway", "")
    pt = tags.get("public_transport", "")
    leisure = tags.get("leisure", "")
    access = tags.get("access", "")

    if amenity == "cafe" or shop == "coffee":
        return "coffee"
    if shop in {"bakery", "pastry"}:
        return "bakery"
    if amenity in {"restaurant", "fast_food", "bar", "pub"}:
        return "restaurant"
    if highway == "bus_stop" or railway == "tram_stop":
        return "transit"
    if pt == "platform":
        # Exclude pure intercity rail platforms unless also bus/tram
        if tags.get("train") == "yes" and tags.get("bus") != "yes" and tags.get("tram") != "yes":
            return None
        return "transit"
    if shop in {"supermarket", "convenience", "greengrocer"}:
        return "grocery"
    if amenity == "pharmacy":
        return "pharmacy"
    if leisure == "playground":
        if access in NO_VALUES:
            return None
        return "playground"
    if leisure in {"park", "garden", "nature_reserve"}:
        if access in NO_VALUES:
            return None
        if leisure == "garden" and tags.get("garden:type") == "residential":
            return None
        # Exclude regional landscape-park / Natura 2000 boundary overlays
        if (
            leisure == "nature_reserve"
            and tags.get("boundary") == "protected_area"
            and tags.get("protect_class", "") in {"5", "6", "97", "98", "99"}
        ):
            return None
        return "parks"
    return None


def is_water_area(tags: dict[str, str]) -> bool:
    if tags.get("natural") == "water":
        if tags.get("water") in {"wastewater", "sewage"}:
            return False
        return True
    if tags.get("waterway") in {"riverbank", "dock", "canal"}:
        return True
    if tags.get("landuse") in {"reservoir", "basin"}:
        return tags.get("basin") != "infiltration"
    return False


def is_park_basemap(tags: dict[str, str]) -> bool:
    if tags.get("access") in {"private", "no"}:
        return False
    leisure = tags.get("leisure", "")
    if leisure in {"park", "nature_reserve", "recreation_ground", "garden"}:
        if leisure == "garden" and tags.get("garden:type") == "residential":
            return False
        if (
            leisure == "nature_reserve"
            and tags.get("boundary") == "protected_area"
            and tags.get("protect_class", "") in {"5", "6", "97", "98", "99"}
        ):
            return False
        return True
    if tags.get("landuse") == "recreation_ground":
        return True
    return False


# ---------------------------------------------------------------------------
# OSM Extraction Handler
# ---------------------------------------------------------------------------


@dataclass
class RawWay:
    nodes: list[tuple[int, float, float]]  # (osm_id, lon, lat)
    walk_speed: float | None
    bike_info: tuple[float, bool, bool] | None
    road_class: int


@dataclass
class RawPointPoi:
    cat: str
    lon: float
    lat: float
    name: str
    osm_kind: str  # "node" | "way" | "area"
    osm_id: int
    is_stop_pos: bool = False


@dataclass
class RawParkArea:
    osm_id: int
    name: str
    geom: BaseGeometry
    leisure: str


class BydgoszczHandler(osmium.SimpleHandler):
    def __init__(self, city: CityConfig) -> None:
        super().__init__()
        self.city = city
        self.pad_s = city.south - 0.008
        self.pad_n = city.north + 0.008
        self.pad_w = city.west - 0.012
        self.pad_e = city.east + 0.012
        self.wkbfab = osmium.geom.WKBFactory()

        self.ways: list[RawWay] = []
        self.point_pois: list[RawPointPoi] = []
        self.park_areas: list[RawParkArea] = []
        self.entrances: list[tuple[float, float]] = []
        self.water_polys: list[BaseGeometry] = []
        self.water_lines: list[BaseGeometry] = []
        self.coastline_ways: list[list[tuple[float, float]]] = []
        self.park_basemap_polys: list[BaseGeometry] = []
        self.districts: dict[str, tuple[float, float, int]] = {}  # name -> (lon, lat, priority)
        self.street_samples: dict[str, list[tuple[float, float]]] = defaultdict(list)

        self._way_count = 0

    def _in_bbox(self, lon: float, lat: float) -> bool:
        return self.city.west <= lon <= self.city.east and self.city.south <= lat <= self.city.north

    def _in_pad(self, lon: float, lat: float) -> bool:
        return self.pad_w <= lon <= self.pad_e and self.pad_s <= lat <= self.pad_n

    def node(self, n: Any) -> None:
        if not n.tags:
            return
        loc = n.location
        if not loc.valid():
            return
        lon, lat = loc.lon, loc.lat
        if not self._in_bbox(lon, lat):
            return

        tags = {t.k: t.v for t in n.tags}

        # Park entrances / gates for perimeter access snapping
        if "entrance" in tags or tags.get("barrier") in {
            "gate",
            "kissing_gate",
            "stile",
            "cycle_barrier",
            "entrance",
            "lift_gate",
        }:
            if tags.get("access") not in NO_VALUES and tags.get("foot") not in NO_VALUES:
                self.entrances.append((lon, lat))

        # Districts / neighborhoods for offline reverse-geocoding & squares/junctions
        place = tags.get("place")
        if place in {"suburb", "quarter", "neighbourhood"}:
            name = tags.get("name", "").strip()
            if name:
                prio = {"suburb": 3, "quarter": 2, "neighbourhood": 1}[place]
                prev = self.districts.get(name)
                if prev is None or prio > prev[2]:
                    self.districts[name] = (lon, lat, prio)
        elif place == "square":
            name = tags.get("name", "").strip()
            if name:
                self.street_samples[name].append((lon, lat))

        # POIs
        if tags.get("public_transport") == "stop_position":
            if tags.get("bus") == "yes" or tags.get("tram") == "yes":
                self.point_pois.append(
                    RawPointPoi(
                        cat="transit",
                        lon=lon,
                        lat=lat,
                        name=tags.get("name", "").strip(),
                        osm_kind="node",
                        osm_id=n.id,
                        is_stop_pos=True,
                    )
                )
            return

        cat = classify_poi(tags)
        if cat:
            self.point_pois.append(
                RawPointPoi(
                    cat=cat,
                    lon=lon,
                    lat=lat,
                    name=tags.get("name", "").strip(),
                    osm_kind="node",
                    osm_id=n.id,
                )
            )

    def way(self, w: Any) -> None:
        if not w.tags:
            return
        self._way_count += 1
        has_hw = "highway" in w.tags
        has_ww = "waterway" in w.tags
        has_pt = w.tags.get("public_transport") == "platform"
        has_coast = w.tags.get("natural") == "coastline"
        if not (has_hw or has_ww or has_pt or has_coast):
            return

        coords: list[tuple[int, float, float]] = []
        any_in = False
        any_in_coast = False
        c_w, c_e = self.pad_w - 0.08, self.pad_e + 0.08
        c_s, c_n = self.pad_s - 0.08, self.pad_n + 0.08
        for nr in w.nodes:
            if not nr.location.valid():
                continue
            lon, lat = nr.location.lon, nr.location.lat
            if not any_in and self._in_pad(lon, lat):
                any_in = True
            if has_coast and not any_in_coast and c_w <= lon <= c_e and c_s <= lat <= c_n:
                any_in_coast = True
            coords.append((nr.ref, lon, lat))

        if len(coords) < 2:
            return
        if has_coast and any_in_coast:
            self.coastline_ways.append([(lon, lat) for _, lon, lat in coords])
        if not any_in:
            return

        tags = {t.k: t.v for t in w.tags}

        if has_hw:
            st_name = tags.get("name", "").strip()
            if st_name and tags.get("highway") not in BLOCKED_HIGHWAYS and tags.get("highway") not in {"motorway", "motorway_link"}:
                mid = coords[len(coords) // 2]
                if self._in_bbox(mid[1], mid[2]):
                    self.street_samples[st_name].append((mid[1], mid[2]))
            # Skip non-routable areas unless pedestrian square/living_street
            if tags.get("area") == "yes" and tags.get("highway") not in {
                "pedestrian",
                "footway",
                "living_street",
            }:
                pass
            else:
                ws = eval_walk(tags)
                bi = eval_bike(tags)
                # OSM continuity fix (Bydgoszcz, ul. Żeglarska -> ul. Unii Lubelskiej under the Brda railway bridges):
                # way 301667988 is tagged foot=no + sidewalk:both=separate, leaving a ~54 m gap between the
                # southern railway bridge exit (3057574449) and the start of both sidewalks (2281222901, 415030442).
                if self.city.slug == "bydgoszcz" and w.id == 301667988 and ws is None:
                    bridge_ids = {3057574449, 2281222901, 4383017563, 4383017564, 415030442}
                    patch_pts = [pt for pt in coords if pt[0] in bridge_ids]
                    if len(patch_pts) >= 2:
                        self.ways.append(RawWay(patch_pts, WALK_SPEED_MPS, None, 2))
                if ws is not None or bi is not None:
                    # Clip way segments loosely to bbox so far-away endpoints don't bloat graph
                    trimmed: list[tuple[int, float, float]] = []
                    for i, pt in enumerate(coords):
                        in_now = self._in_bbox(pt[1], pt[2])
                        if in_now:
                            if not trimmed and i > 0 and self._in_pad(coords[i - 1][1], coords[i - 1][2]):
                                trimmed.append(coords[i - 1])
                            trimmed.append(pt)
                        elif trimmed:
                            if self._in_pad(pt[1], pt[2]):
                                trimmed.append(pt)
                            if len(trimmed) >= 2:
                                self.ways.append(
                                    RawWay(trimmed, ws, bi, road_class_of(tags["highway"]))
                                )
                            trimmed = []
                    if len(trimmed) >= 2:
                        self.ways.append(RawWay(trimmed, ws, bi, road_class_of(tags["highway"])))

        if has_ww and tags.get("waterway") in {"river", "canal"} and tags.get("tunnel") != "culvert":
            line = LineString([(lon, lat) for _, lon, lat in coords])
            clipped = clip_by_rect(line, self.pad_w, self.pad_s, self.pad_e, self.pad_n)
            if not clipped.is_empty:
                self.water_lines.append(clipped)

        if has_pt and not w.is_closed():
            if not (tags.get("train") == "yes" and tags.get("bus") != "yes" and tags.get("tram") != "yes"):
                mid = coords[len(coords) // 2]
                if self._in_bbox(mid[1], mid[2]):
                    self.point_pois.append(
                        RawPointPoi(
                            cat="transit",
                            lon=mid[1],
                            lat=mid[2],
                            name=tags.get("name", "").strip(),
                            osm_kind="way",
                            osm_id=w.id,
                        )
                    )

    def area(self, a: Any) -> None:
        if not a.tags:
            return
        tags = {t.k: t.v for t in a.tags}
        water = is_water_area(tags)
        park_bm = is_park_basemap(tags)
        cat = classify_poi(tags)
        if not (water or park_bm or cat):
            return

        try:
            raw_wkb = self.wkbfab.create_multipolygon(a)
        except RuntimeError:
            return
        geom = wkb.loads(raw_wkb)
        if geom.is_empty:
            return
        minx, miny, maxx, maxy = geom.bounds
        if maxx < self.pad_w or minx > self.pad_e or maxy < self.pad_s or miny > self.pad_n:
            return

        if not geom.is_valid:
            geom = geom.buffer(0)
            if geom.is_empty:
                return

        clipped = clip_by_rect(geom, self.pad_w, self.pad_s, self.pad_e, self.pad_n)
        if clipped.is_empty:
            return

        if water:
            self.water_polys.append(clipped)
        if park_bm:
            self.park_basemap_polys.append(clipped)

        if cat == "parks":
            self.park_areas.append(
                RawParkArea(
                    osm_id=a.id,
                    name=tags.get("name", "").strip(),
                    geom=clipped,
                    leisure=tags.get("leisure", "park"),
                )
            )
        elif cat is not None:
            rep = clipped.representative_point()
            if self._in_bbox(rep.x, rep.y):
                self.point_pois.append(
                    RawPointPoi(
                        cat=cat,
                        lon=rep.x,
                        lat=rep.y,
                        name=tags.get("name", "").strip(),
                        osm_kind="area",
                        osm_id=a.id,
                    )
                )


# ---------------------------------------------------------------------------
# Graph simplification, pruning & serialization
# ---------------------------------------------------------------------------


def simplify_chain_dp(
    pts: list[tuple[int, float, float]],
    proj: LocalProj,
    tol_m: float = 2.5,
    max_seg_m: float = 85.0,
) -> list[tuple[int, float, float]]:
    """Douglas-Peucker on a way chain between intersections, keeping long segments subdivided."""
    n = len(pts)
    if n <= 2:
        return pts

    xy = [proj.to_xy(lon, lat) for _, lon, lat in pts]
    keep = [False] * n
    keep[0] = True
    keep[-1] = True

    stack = [(0, n - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        x1, y1 = xy[i]
        x2, y2 = xy[j]
        dx = x2 - x1
        dy = y2 - y1
        seg_len_sq = dx * dx + dy * dy
        seg_len = math.sqrt(seg_len_sq)

        max_d = -1.0
        idx = -1
        for k in range(i + 1, j):
            xk, yk = xy[k]
            if seg_len_sq == 0.0:
                d = math.hypot(xk - x1, yk - y1)
            else:
                t = ((xk - x1) * dx + (yk - y1) * dy) / seg_len_sq
                t = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
                px = x1 + t * dx
                py = y1 + t * dy
                d = math.hypot(xk - px, yk - py)
            if d > max_d:
                max_d = d
                idx = k

        if idx != -1 and (max_d > tol_m or seg_len > max_seg_m):
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))

    return [pt for pt, k in zip(pts, keep) if k]


def largest_wcc(n: int, adj: list[list[tuple[int, float, int]]]) -> set[int]:
    undir: list[list[int]] = [[] for _ in range(n)]
    for u, nbrs in enumerate(adj):
        for v, _, _ in nbrs:
            undir[u].append(v)
            undir[v].append(u)

    visited = bytearray(n)
    best: list[int] = []
    for start in range(n):
        if visited[start] or not undir[start]:
            continue
        comp: list[int] = []
        q = deque([start])
        visited[start] = 1
        while q:
            u = q.popleft()
            comp.append(u)
            for v in undir[u]:
                if not visited[v]:
                    visited[v] = 1
                    q.append(v)
        if len(comp) > len(best):
            best = comp
    return set(best)


def largest_scc(n: int, adj: list[list[tuple[int, float, int]]]) -> set[int]:
    """Iterative Tarjan's algorithm to keep the largest strongly connected component."""
    index_counter = 0
    indices = [-1] * n
    lowlink = [0] * n
    on_stack = bytearray(n)
    tarjan_stack: list[int] = []
    best: list[int] = []

    for start in range(n):
        if indices[start] != -1 or not adj[start]:
            continue
        call_stack: list[tuple[int, int]] = [(start, 0)]
        indices[start] = lowlink[start] = index_counter
        index_counter += 1
        tarjan_stack.append(start)
        on_stack[start] = 1

        while call_stack:
            v, ni = call_stack[-1]
            nbrs = adj[v]
            if ni < len(nbrs):
                call_stack[-1] = (v, ni + 1)
                w = nbrs[ni][0]
                if indices[w] == -1:
                    indices[w] = lowlink[w] = index_counter
                    index_counter += 1
                    tarjan_stack.append(w)
                    on_stack[w] = 1
                    call_stack.append((w, 0))
                elif on_stack[w]:
                    if indices[w] < lowlink[v]:
                        lowlink[v] = indices[w]
            else:
                call_stack.pop()
                if call_stack:
                    parent = call_stack[-1][0]
                    if lowlink[v] < lowlink[parent]:
                        lowlink[parent] = lowlink[v]
                if lowlink[v] == indices[v]:
                    comp: list[int] = []
                    while True:
                        w = tarjan_stack.pop()
                        on_stack[w] = 0
                        comp.append(w)
                        if w == v:
                            break
                    if len(comp) > len(best):
                        best = comp
    return set(best)


def build_graph(
    ways: list[RawWay],
    mode: str,
    proj: LocalProj,
) -> tuple[list[float], list[list[list[Any]]]]:
    """Build compacted, pruned graph: (flat_nodes, adjacency_list)."""
    # Count way occurrences of each OSM node to identify intersections & endpoints
    node_uses: dict[int, int] = defaultdict(int)
    active_ways: list[tuple[list[tuple[int, float, float]], float, bool, bool, int]] = []
    for rw in ways:
        if mode == "walk":
            if rw.walk_speed is None:
                continue
            active_ways.append((rw.nodes, rw.walk_speed, True, True, rw.road_class))
        else:
            if rw.bike_info is None:
                continue
            spd, fwd, bwd = rw.bike_info
            active_ways.append((rw.nodes, spd, fwd, bwd, rw.road_class))

        pts = rw.nodes
        node_uses[pts[0][0]] += 2  # always keep way endpoints
        node_uses[pts[-1][0]] += 2
        for osm_id, _, _ in pts[1:-1]:
            node_uses[osm_id] += 1

    osm_to_idx: dict[int, int] = {}
    coords_list: list[tuple[float, float]] = []
    edge_map: dict[tuple[int, int], tuple[float, int]] = {}

    def get_idx(osm_id: int, lon: float, lat: float) -> int:
        idx = osm_to_idx.get(osm_id)
        if idx is None:
            idx = len(coords_list)
            osm_to_idx[osm_id] = idx
            coords_list.append((lon, lat))
        return idx

    def add_edge(u: int, v: int, dt: float, cls: int) -> None:
        if u == v:
            return
        dt = max(0.1, dt)
        key = (u, v)
        prev = edge_map.get(key)
        if prev is None or dt < prev[0]:
            edge_map[key] = (dt, cls)

    for pts, speed, fwd, bwd, cls in active_ways:
        # Split into chains between intersections/endpoints
        chain: list[tuple[int, float, float]] = [pts[0]]
        for i in range(1, len(pts)):
            chain.append(pts[i])
            if i == len(pts) - 1 or node_uses[pts[i][0]] > 1:
                simp = simplify_chain_dp(chain, proj, tol_m=2.5, max_seg_m=85.0)
                for a, b in zip(simp, simp[1:]):
                    dist = proj.dist_m(a[1], a[2], b[1], b[2])
                    if dist < 0.2:
                        continue
                    dt = dist / speed
                    u = get_idx(a[0], a[1], a[2])
                    v = get_idx(b[0], b[1], b[2])
                    if fwd:
                        add_edge(u, v, dt, cls)
                    if bwd:
                        add_edge(v, u, dt, cls)
                chain = [pts[i]]

    n = len(coords_list)
    adj: list[list[tuple[int, float, int]]] = [[] for _ in range(n)]
    for (u, v), (dt, cls) in edge_map.items():
        adj[u].append((v, dt, cls))

    wcc = largest_wcc(n, adj)
    if mode == "bike":
        scc = largest_scc(n, adj)
        ratio = len(scc) / max(1, len(wcc))
        print(f"[graph:{mode}] raw={n}, WCC={len(wcc)}, SCC={len(scc)} ({ratio:.1%})")
        keep_set = scc if ratio >= 0.90 else wcc
    else:
        print(f"[graph:{mode}] raw={n}, WCC={len(wcc)}")
        keep_set = wcc

    # Remap node indices densely
    old_to_new: dict[int, int] = {}
    flat_nodes: list[float] = []
    for old_i in sorted(keep_set):
        old_to_new[old_i] = len(old_to_new)
        lon, lat = coords_list[old_i]
        flat_nodes.append(round5(lon))
        flat_nodes.append(round5(lat))

    new_adj: list[list[list[Any]]] = [[] for _ in range(len(old_to_new))]
    edge_count = 0
    for old_u, new_u in old_to_new.items():
        row: list[list[Any]] = []
        for old_v, dt, cls in adj[old_u]:
            new_v = old_to_new.get(old_v)
            if new_v is not None:
                row.append([new_v, round(dt, 1), cls])
                edge_count += 1
        new_adj[new_u] = row

    print(f"[graph:{mode}] kept nodes={len(old_to_new)}, directed edges={edge_count}")
    return flat_nodes, new_adj


# ---------------------------------------------------------------------------
# Uniform spatial grid for fast snapping
# ---------------------------------------------------------------------------


class SpatialGrid:
    def __init__(self, flat_nodes: list[float], proj: LocalProj, cell_m: float = 120.0) -> None:
        self.proj = proj
        self.cell_m = cell_m
        self.inv = 1.0 / cell_m
        self.n = len(flat_nodes) // 2
        self.xs = [0.0] * self.n
        self.ys = [0.0] * self.n
        self.cells: dict[tuple[int, int], list[int]] = defaultdict(list)
        for i in range(self.n):
            x, y = proj.to_xy(flat_nodes[i * 2], flat_nodes[i * 2 + 1])
            self.xs[i] = x
            self.ys[i] = y
            self.cells[(math.floor(x * self.inv), math.floor(y * self.inv))].append(i)

    def nearest(self, lon: float, lat: float, max_dist_m: float = 250.0) -> tuple[int, float]:
        x, y = self.proj.to_xy(lon, lat)
        cx = math.floor(x * self.inv)
        cy = math.floor(y * self.inv)
        max_r = math.ceil(max_dist_m * self.inv)
        best_i = -1
        best_d2 = max_dist_m * max_dist_m

        for r in range(max_r + 1):
            found_lower_bound = (max(0, r - 1) * self.cell_m) ** 2
            if best_i != -1 and found_lower_bound >= best_d2:
                break
            for dx in range(-r, r + 1):
                for dy in range(-r, r + 1):
                    if r > 0 and abs(dx) != r and abs(dy) != r:
                        continue
                    bucket = self.cells.get((cx + dx, cy + dy))
                    if not bucket:
                        continue
                    for idx in bucket:
                        ddx = self.xs[idx] - x
                        ddy = self.ys[idx] - y
                        d2 = ddx * ddx + ddy * ddy
                        if d2 < best_d2:
                            best_d2 = d2
                            best_i = idx
        if best_i == -1:
            return -1, -1.0
        return best_i, math.sqrt(best_d2)


# ---------------------------------------------------------------------------
# POI normalization, deduplication & park perimeter sampling
# ---------------------------------------------------------------------------


def iter_polygons(geom: BaseGeometry) -> list[Polygon]:
    if isinstance(geom, Polygon):
        return [geom] if not geom.is_empty else []
    if isinstance(geom, MultiPolygon):
        return [g for g in geom.geoms if not g.is_empty]
    if isinstance(geom, GeometryCollection):
        out: list[Polygon] = []
        for g in geom.geoms:
            out.extend(iter_polygons(g))
        return out
    return []


def iter_lines(geom: BaseGeometry) -> list[LineString]:
    if isinstance(geom, LineString):
        return [geom] if not geom.is_empty else []
    if isinstance(geom, MultiLineString):
        return [g for g in geom.geoms if not g.is_empty]
    if isinstance(geom, GeometryCollection):
        out: list[LineString] = []
        for g in geom.geoms:
            out.extend(iter_lines(g))
        return out
    return []


def build_pois(
    handler: BydgoszczHandler,
    walk_grid: SpatialGrid,
    bike_grid: SpatialGrid,
    proj: LocalProj,
    city: CityConfig,
) -> dict[str, Any]:
    # 1. Index entrances in a spatial grid for fast park perimeter matching
    ent_cell = 80.0
    ent_grid: dict[tuple[int, int], list[tuple[float, float]]] = defaultdict(list)
    for lon, lat in handler.entrances:
        x, y = proj.to_xy(lon, lat)
        ent_grid[(math.floor(x / ent_cell), math.floor(y / ent_cell))].append((lon, lat))

    # 2. Separate non-park POIs and deduplicate
    by_cat: dict[str, list[RawPointPoi]] = defaultdict(list)
    for p in handler.point_pois:
        by_cat[p.cat].append(p)

    # Prefer area/platform over node/stop_position, and named over unnamed
    kind_rank = {"area": 0, "way": 1, "node": 2}
    items: list[list[Any]] = []
    next_entity_id = 0

    for cat in CATEGORIES:
        if cat == "parks":
            continue
        raw_list = by_cat[cat]
        raw_list.sort(
            key=lambda p: (
                1 if p.is_stop_pos else 0,
                0 if p.name else 1,
                kind_rank.get(p.osm_kind, 3),
            )
        )
        kept: list[RawPointPoi] = []
        dedup_cell = 50.0
        kept_grid: dict[tuple[int, int], list[int]] = defaultdict(list)

        for p in raw_list:
            # Drop standalone stop_position unless no platform exists nearby - wait:
            # stop_position is only used to avoid double counting with platform, or
            # keep if it has no platform within 25 m and isn't purely stop_position.
            # Actually OSM stops in Poland sometimes lack platform tags; keeping a
            # named stop_position only when nothing within 25m works cleanly.
            x, y = proj.to_xy(p.lon, p.lat)
            cx, cy = math.floor(x / dedup_cell), math.floor(y / dedup_cell)
            norm = normalize_name(p.name)
            dup = False
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for ki in kept_grid.get((cx + dx, cy + dy), ()):
                        other = kept[ki]
                        d = proj.dist_m(p.lon, p.lat, other.lon, other.lat)
                        if cat == "transit":
                            if norm and norm == normalize_name(other.name) and d <= 22.0:
                                dup = True
                                break
                            if (not norm or not other.name) and d <= 12.0:
                                dup = True
                                break
                            if p.is_stop_pos and d <= 28.0:
                                dup = True
                                break
                        else:
                            if norm and norm == normalize_name(other.name) and d <= 22.0:
                                dup = True
                                break
                            if not norm and d <= 10.0:
                                dup = True
                                break
                    if dup:
                        break
                if dup:
                    break
            if dup:
                continue
            if p.is_stop_pos:
                # Only keep stop_position if it is named (avoids stray track nodes)
                if not norm:
                    continue

            wn, wd = walk_grid.nearest(p.lon, p.lat, max_dist_m=250.0)
            bn, bd = bike_grid.nearest(p.lon, p.lat, max_dist_m=250.0)
            if wn == -1 and bn == -1:
                continue
            wt = round(wd / WALK_SPEED_MPS, 1) if wn != -1 else -1
            bt = round(bd / BIKE_SPEED_MPS, 1) if bn != -1 else -1

            kept_grid[(cx, cy)].append(len(kept))
            kept.append(p)
            items.append(
                [
                    CAT_INDEX[cat],
                    next_entity_id,
                    round5(p.lon),
                    round5(p.lat),
                    wn,
                    wt,
                    bn,
                    bt,
                    p.name,
                ]
            )
            next_entity_id += 1

    # 3. Parks: sample perimeter access points & tagged entrances, sharing entityId.
    # Also retain simplified park polygon shapes + a single representative center per
    # park entity so the map highlights real park polygons instead of scattering dots
    # at every entrance.
    park_polygons_kept: list[tuple[str, Polygon]] = []
    park_shapes_by_eid: dict[int, tuple[str, list[Polygon]]] = {}
    named_park_eids: dict[str, int] = {}
    park_entity_count = 0
    park_access_count = 0

    for pa in handler.park_areas:
        area_m2 = proj.deg_area_to_m2(pa.geom.area)
        if area_m2 > 20_000_000.0:
            # Skip oversized regional protected areas (> 20 km²; Myślęcinek is ~8.3 km²)
            continue
        has_name = bool(pa.name)
        if pa.leisure == "garden":
            if has_name:
                if area_m2 < 1_000.0:
                    continue
            elif area_m2 < 10_000.0:
                # Skip unnamed residential/courtyard garden plots
                continue
        else:
            if has_name:
                if area_m2 < 1_500.0:
                    continue
            elif area_m2 < 8_000.0:
                # Skip tiny unnamed grass strips / micro-lawns (< 0.8 ha)
                continue

        polys = iter_polygons(pa.geom)
        if not polys:
            continue

        candidates: list[tuple[float, float]] = []

        # a) Tagged entrances near exterior ring (within 15m)
        for poly in polys:
            ext = poly.exterior
            minx, miny, maxx, maxy = ext.bounds
            x0, y0 = proj.to_xy(minx, miny)
            x1, y1 = proj.to_xy(maxx, maxy)
            cx0, cy0 = math.floor(x0 / ent_cell) - 1, math.floor(y0 / ent_cell) - 1
            cx1, cy1 = math.floor(x1 / ent_cell) + 1, math.floor(y1 / ent_cell) + 1
            for cx in range(cx0, cx1 + 1):
                for cy in range(cy0, cy1 + 1):
                    for elon, elat in ent_grid.get((cx, cy), ()):
                        if ext.distance(Point(elon, elat)) * proj.ky <= 18.0:
                            candidates.append((elon, elat))

        # b) Sample perimeter every ~150 m (denser for smaller parks)
        for poly in polys:
            ring_coords = list(poly.exterior.coords)
            if len(ring_coords) < 3:
                continue
            # Compute cumulative distance in meters
            cum = [0.0]
            for (x_a, y_a), (x_b, y_b) in zip(ring_coords, ring_coords[1:]):
                cum.append(cum[-1] + proj.dist_m(x_a, y_a, x_b, y_b))
            perim = cum[-1]
            if perim < 1.0:
                continue
            step = 150.0 if perim >= 450.0 else max(55.0, perim / max(1, round(perim / 75.0)))
            n_samples = max(1, int(math.ceil(perim / step)))
            actual_step = perim / n_samples
            seg_i = 0
            for s_idx in range(n_samples):
                target_d = s_idx * actual_step
                while seg_i < len(cum) - 2 and cum[seg_i + 1] < target_d:
                    seg_i += 1
                seg_len = cum[seg_i + 1] - cum[seg_i]
                t = (target_d - cum[seg_i]) / seg_len if seg_len > 0 else 0.0
                lon = ring_coords[seg_i][0] + t * (ring_coords[seg_i + 1][0] - ring_coords[seg_i][0])
                lat = ring_coords[seg_i][1] + t * (ring_coords[seg_i + 1][1] - ring_coords[seg_i][1])
                candidates.append((lon, lat))

        # Deduplicate access points for this park within 35 m and snap to streets
        chosen: list[tuple[float, float, int, float, int, float]] = []
        for lon, lat in candidates:
            if not (city.west <= lon <= city.east and city.south <= lat <= city.north):
                continue
            if any(proj.dist_m(lon, lat, cl, ca) < 35.0 for cl, ca, *_ in chosen):
                continue
            wn, wd = walk_grid.nearest(lon, lat, max_dist_m=150.0)
            bn, bd = bike_grid.nearest(lon, lat, max_dist_m=150.0)
            if wn == -1 and bn == -1:
                continue
            chosen.append(
                (
                    lon,
                    lat,
                    wn,
                    round(wd / WALK_SPEED_MPS, 1) if wn != -1 else -1,
                    bn,
                    round(bd / BIKE_SPEED_MPS, 1) if bn != -1 else -1,
                )
            )

        # Fallback: single closest perimeter point if all were > 150 m from street
        if not chosen and candidates:
            best = None
            for lon, lat in candidates:
                wn, wd = walk_grid.nearest(lon, lat, max_dist_m=300.0)
                bn, bd = bike_grid.nearest(lon, lat, max_dist_m=300.0)
                if wn == -1 and bn == -1:
                    continue
                score = wd if wn != -1 else bd
                if best is None or score < best[0]:
                    best = (
                        score,
                        lon,
                        lat,
                        wn,
                        round(wd / WALK_SPEED_MPS, 1) if wn != -1 else -1,
                        bn,
                        round(bd / BIKE_SPEED_MPS, 1) if bn != -1 else -1,
                    )
            if best is not None:
                chosen.append(best[1:])

        if not chosen:
            continue

        norm_pname = normalize_name(pa.name)
        if norm_pname and norm_pname in named_park_eids:
            eid = named_park_eids[norm_pname]
        else:
            eid = next_entity_id
            next_entity_id += 1
            park_entity_count += 1
            if norm_pname:
                named_park_eids[norm_pname] = eid
        for poly in polys:
            park_polygons_kept.append((norm_pname, poly))
        if eid in park_shapes_by_eid:
            park_shapes_by_eid[eid][1].extend(polys)
        else:
            park_shapes_by_eid[eid] = (pa.name, list(polys))

        for lon, lat, wn, wt, bn, bt in chosen:
            items.append(
                [CAT_INDEX["parks"], eid, round5(lon), round5(lat), wn, wt, bn, bt, pa.name]
            )
            park_access_count += 1

    # Also include standalone park node POIs if not already inside/near a kept park polygon
    for p in by_cat["parks"]:
        pt = Point(p.lon, p.lat)
        norm = normalize_name(p.name)
        covered = False
        for pname, poly in park_polygons_kept:
            minx, miny, maxx, maxy = poly.bounds
            if p.lon < minx - 0.002 or p.lon > maxx + 0.002 or p.lat < miny - 0.0015 or p.lat > maxy + 0.0015:
                continue
            if poly.contains(pt):
                covered = True
                break
            if norm and norm == pname and poly.distance(pt) * proj.ky < 150.0:
                covered = True
                break
        if covered:
            continue
        wn, wd = walk_grid.nearest(p.lon, p.lat, max_dist_m=200.0)
        bn, bd = bike_grid.nearest(p.lon, p.lat, max_dist_m=200.0)
        if wn == -1 and bn == -1:
            continue
        items.append(
            [
                CAT_INDEX["parks"],
                next_entity_id,
                round5(p.lon),
                round5(p.lat),
                wn,
                round(wd / WALK_SPEED_MPS, 1) if wn != -1 else -1,
                bn,
                round(bd / BIKE_SPEED_MPS, 1) if bn != -1 else -1,
                p.name,
            ]
        )
        next_entity_id += 1
        park_entity_count += 1
        park_access_count += 1

    # Report per-category counts (unique entities vs total entries)
    counts_ent: dict[str, set[int]] = defaultdict(set)
    counts_raw: dict[str, int] = defaultdict(int)
    for it in items:
        cname = CATEGORIES[it[0]]
        counts_ent[cname].add(it[1])
        counts_raw[cname] += 1
    print("[pois] Category breakdown (unique entities / total access points):")
    for c in CATEGORIES:
        print(f"  - {c:11s}: {len(counts_ent[c]):4d} unique / {counts_raw[c]:4d} entries")
    print(f"[pois] Parks multi-entrance: {park_entity_count} parks -> {park_access_count} access points")

    # Serialize simplified park shapes linked to entityId (for polygon highlighting)
    park_shapes: list[list[Any]] = []
    for eid, (pname, plist) in park_shapes_by_eid.items():
        # Representative center on the largest polygon part so the single dot sits inside the park
        largest = max(plist, key=lambda g: g.area)
        rep = largest.representative_point()
        for poly in plist:
            sg = poly.simplify(0.00005, preserve_topology=True)
            for sp in iter_polygons(sg):
                ext = ring_to_flat(sp.exterior.coords)
                if len(ext) < 6:
                    continue
                rings = [ext]
                for interior in sp.interiors:
                    if proj.deg_area_to_m2(Polygon(interior).area) < 350.0:
                        continue
                    hf = ring_to_flat(interior.coords)
                    if len(hf) >= 6:
                        rings.append(hf)
                park_shapes.append([eid, pname, round5(rep.x), round5(rep.y), rings])

    return {
        "categories": CATEGORIES,
        "entityCount": next_entity_id,
        "items": items,
        "parkShapes": park_shapes,
    }


# ---------------------------------------------------------------------------
# Basemap simplification & serialization
# ---------------------------------------------------------------------------


def ring_to_flat(coords: Any) -> list[float]:
    flat: list[float] = []
    # Drop duplicate closing vertex (Canvas closePath handles it)
    seq = list(coords)
    if len(seq) > 1 and seq[0] == seq[-1]:
        seq = seq[:-1]
    for lon, lat in seq:
        flat.append(round5(lon))
        flat.append(round5(lat))
    return flat


def simplify_polys(
    geoms: list[BaseGeometry],
    proj: LocalProj,
    tol_deg: float,
    min_area_m2: float,
    min_hole_m2: float,
) -> list[list[list[float]]]:
    out: list[list[list[float]]] = []
    for g in geoms:
        sg = g.simplify(tol_deg, preserve_topology=True)
        for poly in iter_polygons(sg):
            if proj.deg_area_to_m2(poly.area) < min_area_m2:
                continue
            ext = ring_to_flat(poly.exterior.coords)
            if len(ext) < 6:
                continue
            rings = [ext]
            for interior in poly.interiors:
                hole_poly = Polygon(interior)
                if proj.deg_area_to_m2(hole_poly.area) < min_hole_m2:
                    continue
                hf = ring_to_flat(interior.coords)
                if len(hf) >= 6:
                    rings.append(hf)
            out.append(rings)
    return out


def simplify_lines(
    geoms: list[BaseGeometry],
    proj: LocalProj,
    tol_deg: float,
    min_len_m: float,
) -> list[list[float]]:
    out: list[list[float]] = []
    for g in geoms:
        sg = g.simplify(tol_deg, preserve_topology=False)
        for line in iter_lines(sg):
            coords = list(line.coords)
            if len(coords) < 2:
                continue
            length = sum(
                proj.dist_m(a[0], a[1], b[0], b[1]) for a, b in zip(coords, coords[1:])
            )
            if length < min_len_m:
                continue
            flat: list[float] = []
            for lon, lat in coords:
                flat.append(round5(lon))
                flat.append(round5(lat))
            out.append(flat)
    return out


def extract_sea_polygons(
    coastline_ways: list[list[tuple[float, float]]],
    pad_w: float,
    pad_s: float,
    pad_e: float,
    pad_n: float,
) -> list[Polygon]:
    """Reconstruct sea/bay water polygons inside the padded bbox from OSM natural=coastline ways.

    OSM coastline convention: land is on the LEFT of the way direction, sea is on the RIGHT.
    """
    if not coastline_ways:
        return []
    bbox = box(pad_w, pad_s, pad_e, pad_n)
    lines: list[BaseGeometry] = [bbox.boundary]
    for pts in coastline_ways:
        if len(pts) >= 2:
            clipped = clip_by_rect(LineString(pts), pad_w, pad_s, pad_e, pad_n)
            if not clipped.is_empty:
                lines.append(clipped)
    if len(lines) <= 1:
        return []

    noded = unary_union(lines)
    faces = [p for p in polygonize(noded) if not p.is_empty and p.area > 1e-10]
    if not faces:
        return []

    tree = STRtree(faces)
    scores = [0.0] * len(faces)
    eps = 0.00004  # ~3-4 m perpendicular offset
    for pts in coastline_ways:
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            mx = (x0 + x1) * 0.5
            my = (y0 + y1) * 0.5
            if not (pad_w < mx < pad_e and pad_s < my < pad_n):
                continue
            dx = x1 - x0
            dy = y1 - y0
            seg_len = math.hypot(dx, dy)
            if seg_len < 1e-8:
                continue
            nx = (dy / seg_len) * eps
            ny = (-dx / seg_len) * eps
            p_sea = Point(mx + nx, my + ny)
            for idx in tree.query(p_sea):
                if faces[idx].contains(p_sea):
                    scores[idx] += seg_len
                    break
            p_land = Point(mx - nx, my - ny)
            for idx in tree.query(p_land):
                if faces[idx].contains(p_land):
                    scores[idx] -= seg_len
                    break

    return [faces[i] for i, sc in enumerate(scores) if sc > 0.0]


def build_basemap(
    handler: BydgoszczHandler,
    proj: LocalProj,
    city: CityConfig,
) -> dict[str, Any]:
    large = (city.east - city.west) > 0.32 or (city.north - city.south) > 0.22
    w_tol = 0.00006 if large else 0.00004
    p_tol = 0.00008 if large else 0.00006
    sea_polys = extract_sea_polygons(
        handler.coastline_ways, handler.pad_w, handler.pad_s, handler.pad_e, handler.pad_n
    )
    if sea_polys:
        print(f"[basemap] reconstructed {len(sea_polys)} sea/bay polygon(s) from coastline")
    water = simplify_polys(
        handler.water_polys + sea_polys,
        proj,
        tol_deg=w_tol,
        min_area_m2=260.0 if large else 180.0,
        min_hole_m2=180.0 if large else 120.0,
    )
    water_lines = simplify_lines(handler.water_lines, proj, tol_deg=w_tol, min_len_m=60.0 if large else 40.0)
    parks = simplify_polys(
        handler.park_basemap_polys, proj, tol_deg=p_tol, min_area_m2=1000.0 if large else 600.0, min_hole_m2=500.0 if large else 400.0
    )

    merged: dict[str, dict[str, Any]] = {}
    for name, (lon, lat, _) in handler.districts.items():
        merged[normalize_name(name)] = {"name": name, "lon": round5(lon), "lat": round5(lat)}
    for name, lon, lat in city.curated_districts:
        key = normalize_name(name)
        if key not in merged:
            merged[key] = {"name": name, "lon": round5(lon), "lat": round5(lat)}
    districts = sorted(merged.values(), key=lambda d: d["name"])

    print(
        f"[basemap] water_polys={len(water)}, water_lines={len(water_lines)}, "
        f"park_polys={len(parks)}, districts={len(districts)}"
    )
    return {
        "city": city.name,
        "bbox": [city.west, city.south, city.east, city.north],
        "water": water,
        "waterLines": water_lines,
        "parks": parks,
        "districts": districts,
    }


def _pad4(n: int) -> bytes:
    rem = n & 3
    return b"\x00" * ((4 - rem) & 3)


def write_graph_bin(
    path: Path,
    flat_nodes: list[float],
    edges: list[list[list[Any]]],
    mode: str,
) -> None:
    """Write 4-byte aligned WKWG v1 binary CSR graph for instant zero-JSON parsing in Web Workers."""
    node_count = len(flat_nodes) // 2
    edge_count = sum(len(row) for row in edges)

    # Precompute bidirectional edge lookup so the browser never runs O(E log d) flagging
    nbr_sets = [{e[0] for e in row} for row in edges]

    lon_e5 = array.array("i", (int(round(flat_nodes[i * 2] * 100_000)) for i in range(node_count)))
    lat_e5 = array.array("i", (int(round(flat_nodes[i * 2 + 1] * 100_000)) for i in range(node_count)))

    head = array.array("i", [0] * (node_count + 1))
    to = array.array("i", [0] * edge_count)
    time_deci = array.array("H", [0] * edge_count)
    edge_class = bytearray(edge_count)
    edge_flags = bytearray(edge_count)

    cursor = 0
    for u, row in enumerate(edges):
        head[u] = cursor
        for v, dt, cls in row:
            to[cursor] = v
            t_d = int(round(dt * 10.0))
            time_deci[cursor] = 1 if t_d < 1 else (65535 if t_d > 65535 else t_d)
            edge_class[cursor] = cls & 0xFF
            edge_flags[cursor] = 1 if u in nbr_sets[v] else 0
            cursor += 1
    head[node_count] = cursor

    if sys.byteorder != "little":
        lon_e5.byteswap()
        lat_e5.byteswap()
        head.byteswap()
        to.byteswap()
        time_deci.byteswap()

    flags = 1 if mode == "bike" else 0
    header = struct.pack("<4sIIIII", b"WKWG", 1, node_count, edge_count, flags, 0)
    time_bytes = time_deci.tobytes()
    cls_bytes = bytes(edge_class)
    flg_bytes = bytes(edge_flags)

    raw = b"".join(
        [
            header,
            lon_e5.tobytes(),
            lat_e5.tobytes(),
            head.tobytes(),
            to.tobytes(),
            time_bytes,
            _pad4(len(time_bytes)),
            cls_bytes,
            _pad4(len(cls_bytes)),
            flg_bytes,
            _pad4(len(flg_bytes)),
        ]
    )
    gz_bytes = gzip.compress(raw, compresslevel=9, mtime=0)
    path.write_bytes(gz_bytes)
    print(f"[write] {path.name:21s}: {len(raw) / 1024:8.1f} KB raw | {len(gz_bytes) / 1024:7.1f} KB gzip")


def write_json_compact(path: Path, payload: Any) -> None:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gz_bytes = gzip.compress(raw, compresslevel=9, mtime=0)
    path.write_bytes(gz_bytes)
    print(f"[write] {path.name:21s}: {len(raw) / 1024:8.1f} KB raw | {len(gz_bytes) / 1024:7.1f} KB gzip")


def build_city(city: CityConfig, refresh: bool, download_only: bool, skip_download: bool) -> None:
    t0 = time.perf_counter()
    print(f"\n================ {city.name} ({city.slug}) ================")

    if skip_download:
        pbf_path = CACHE_DIR / city.pbf_filename
        if not pbf_path.exists():
            print(f"Cached PBF not found: {pbf_path}", file=sys.stderr)
            sys.exit(1)
    else:
        pbf_path = download_pbf(city, refresh=refresh)
        if download_only:
            return

    print(f"[parse] Scanning {pbf_path.name} with libosmium (locations + areas)...")
    handler = BydgoszczHandler(city)
    handler.apply_file(str(pbf_path), locations=True, idx="flex_mem")
    print(
        f"[parse] Done in {time.perf_counter() - t0:.1f}s: "
        f"ways={len(handler.ways)}, point_pois={len(handler.point_pois)}, "
        f"park_areas={len(handler.park_areas)}, entrances={len(handler.entrances)}, "
        f"water={len(handler.water_polys)}, water_lines={len(handler.water_lines)}"
    )

    proj = LocalProj((city.west + city.east) * 0.5, (city.south + city.north) * 0.5)

    walk_nodes, walk_edges = build_graph(handler.ways, "walk", proj)
    bike_nodes, bike_edges = build_graph(handler.ways, "bike", proj)

    walk_grid = SpatialGrid(walk_nodes, proj, cell_m=120.0)
    bike_grid = SpatialGrid(bike_nodes, proj, cell_m=120.0)

    pois_bundle = build_pois(handler, walk_grid, bike_grid, proj, city)
    park_shapes = pois_bundle.pop("parkShapes")
    basemap = build_basemap(handler, proj, city)
    basemap["parkShapes"] = park_shapes
    print(f"[basemap] linked park_shapes={len(park_shapes)}")

    districts = basemap["districts"]
    streets_out: list[list[Any]] = []
    for name in sorted(handler.street_samples.keys()):
        pts = handler.street_samples[name]
        pts_sorted = sorted(pts, key=lambda p: (p[0], p[1]))
        lon, lat = pts_sorted[len(pts_sorted) // 2]
        best_dist = ""
        best_d = 1e18
        for d in districts:
            dd = proj.dist_m(lon, lat, d["lon"], d["lat"])
            if dd < best_d:
                best_d = dd
                best_dist = d["name"]
        streets_out.append([name, round5(lon), round5(lat), best_dist])
    print(f"[streets] indexed {len(streets_out)} named streets & squares")

    city_out = OUT_DIR / city.slug
    city_out.mkdir(parents=True, exist_ok=True)
    write_graph_bin(city_out / "graph-walk.bin.gz", walk_nodes, walk_edges, "walk")
    write_graph_bin(city_out / "graph-bike.bin.gz", bike_nodes, bike_edges, "bike")
    write_json_compact(city_out / "pois.json", pois_bundle)
    write_json_compact(city_out / "basemap.json", basemap)
    write_json_compact(city_out / "streets.json", streets_out)

    print(f"[done] Built {city.slug} in {time.perf_counter() - t0:.1f}s")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Polish 15-min city OSM data assets.")
    parser.add_argument(
        "--city",
        default="bydgoszcz",
        help=f"City slug(s), comma-separated or 'all'. Available: {', '.join(CITIES.keys())}",
    )
    parser.add_argument("--refresh", action="store_true", help="Re-download PBF even if cached")
    parser.add_argument("--download-only", action="store_true", help="Only download PBF and exit")
    parser.add_argument("--skip-download", action="store_true", help="Require cached PBF without network")
    args = parser.parse_args()

    if args.city.strip().lower() == "all":
        selected = list(CITIES.values())
    else:
        slugs = [s.strip().lower() for s in args.city.split(",") if s.strip()]
        selected = []
        for s in slugs:
            if s not in CITIES:
                print(f"Unknown city '{s}'. Available: {', '.join(CITIES.keys())}", file=sys.stderr)
                sys.exit(1)
            selected.append(CITIES[s])

    for city in selected:
        build_city(
            city,
            refresh=args.refresh,
            download_only=args.download_only,
            skip_download=args.skip_download,
        )


if __name__ == "__main__":
    main()
