"""Hybrid WKWG street-network accessibility engine for the w kwadrans QGIS plugin."""

from .network import (
    CATEGORY_META,
    DEFAULT_CITY_BASE_URL,
    POLISH_CITIES,
    POLISH_CITY_SLUGS,
    HybridNetwork,
    backend_name,
    has_rust_backend,
)
from .osm import sample_polygon_ring_perimeter
from .routing import BatchScoreResult, OdMatrixResult, ReachedPoi, ReachResult
from .wkwg import DEFAULT_CATEGORIES, CsrGraph, LocalProjection, PoiIndex, WkwadransError

__all__ = [
    "CATEGORY_META",
    "DEFAULT_CATEGORIES",
    "DEFAULT_CITY_BASE_URL",
    "POLISH_CITIES",
    "POLISH_CITY_SLUGS",
    "BatchScoreResult",
    "CsrGraph",
    "HybridNetwork",
    "LocalProjection",
    "OdMatrixResult",
    "PoiIndex",
    "ReachResult",
    "ReachedPoi",
    "WkwadransError",
    "backend_name",
    "has_rust_backend",
    "sample_polygon_ring_perimeter",
]
