"""wkwadrans: fast 15-minute city street-network accessibility, isochrones, and POI scoring."""

from .network import Network
from .results import ReachResult
from .sources import (
    POLISH_CITIES,
    from_boundary,
    from_edges,
    from_pbf,
    from_place,
    load,
    load_city,
)

DEFAULT_CATEGORIES: tuple[str, ...] = (
    "coffee",
    "bakery",
    "restaurant",
    "transit",
    "parks",
    "grocery",
    "pharmacy",
    "playground",
)

__version__ = "0.1.0"

__all__ = [
    "DEFAULT_CATEGORIES",
    "POLISH_CITIES",
    "Network",
    "ReachResult",
    "__version__",
    "from_boundary",
    "from_edges",
    "from_pbf",
    "from_place",
    "load",
    "load_city",
]
