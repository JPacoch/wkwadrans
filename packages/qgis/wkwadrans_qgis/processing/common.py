"""Shared QGIS Processing helpers: network loading, CRS transforms, and GEOS isochrones."""

from __future__ import annotations

import math
from collections import OrderedDict
from typing import Dict, List, Optional, Sequence, Tuple

from qgis.core import (
    QgsCoordinateReferenceSystem,
    QgsCoordinateTransform,
    QgsFeatureSource,
    QgsGeometry,
    QgsPointXY,
    QgsProcessingAlgorithm,
    QgsProcessingContext,
    QgsProcessingException,
    QgsProcessingFeedback,
    QgsProcessingLayerPostProcessorInterface,
    QgsProcessingParameterBoolean,
    QgsProcessingParameterEnum,
    QgsProcessingParameterFeatureSource,
    QgsProcessingParameterFile,
    QgsProcessingParameterNumber,
    QgsProcessingParameterString,
    QgsProject,
    QgsWkbTypes,
)

from ..engine import (
    POLISH_CITIES,
    POLISH_CITY_SLUGS,
    HybridNetwork,
    ReachResult,
    WkwadransError,
    sample_polygon_ring_perimeter,
)
from ..qt_compat import (
    geom_type_point,
    geom_type_polygon,
    source_type_any_vector,
    source_type_line,
)

WGS84 = QgsCoordinateReferenceSystem("EPSG:4326")

NETWORK_SOURCE_LABELS = [
    "Pre-built Polish city (10 cities)",
    "Portable network file (.wkw / .bin.gz)",
    "Place name worldwide (Nominatim + Overpass)",
    "Custom QGIS street layer (LineString)",
]
MODE_LABELS = ["Walk (4.8 km/h)", "Bike (15 km/h)"]
POLISH_CITY_LABELS = [label for _, label, _, _ in POLISH_CITIES]

# Small LRU cache so repeated runs on the same city/.wkw are instantaneous
_NET_CACHE: "OrderedDict[str, HybridNetwork]" = OrderedDict()
_MAX_CACHE = 4


def get_cached_network(cache_key: str) -> Optional[HybridNetwork]:
    net = _NET_CACHE.get(cache_key)
    if net is not None:
        _NET_CACHE.move_to_end(cache_key)
    return net


def put_cached_network(cache_key: str, net: HybridNetwork) -> None:
    _NET_CACHE[cache_key] = net
    _NET_CACHE.move_to_end(cache_key)
    while len(_NET_CACHE) > _MAX_CACHE:
        _NET_CACHE.popitem(last=False)


def clear_network_cache() -> None:
    _NET_CACHE.clear()


def local_utm_crs(lon: float, lat: float) -> QgsCoordinateReferenceSystem:
    zone = max(1, min(60, int(math.floor((lon + 180.0) / 6.0)) + 1))
    epsg = (32600 if lat >= 0.0 else 32700) + zone
    return QgsCoordinateReferenceSystem(f"EPSG:{epsg}")


def make_transform(
    src_crs: QgsCoordinateReferenceSystem,
    dst_crs: QgsCoordinateReferenceSystem,
    context: Optional[QgsProcessingContext] = None,
) -> Optional[QgsCoordinateTransform]:
    if not src_crs.isValid() or not dst_crs.isValid() or src_crs == dst_crs:
        return None
    tc = context.transformContext() if context is not None else QgsProject.instance().transformContext()
    return QgsCoordinateTransform(src_crs, dst_crs, tc)


def parse_minutes_list(text: str) -> List[float]:
    vals: List[float] = []
    for part in str(text).replace(";", ",").split(","):
        s = part.strip()
        if not s:
            continue
        v = float(s)
        if v <= 0.0:
            raise QgsProcessingException(f"Isochrone minute value must be > 0 (got {v}).")
        vals.append(v)
    if not vals:
        raise QgsProcessingException("Provide at least one positive minute value (e.g. '5, 10, 15').")
    return sorted(set(vals))


def extract_polylines_from_source(
    source: QgsFeatureSource,
    context: QgsProcessingContext,
    *,
    default_speed_kmh: float = 4.8,
    speed_field: str = "",
    oneway_field: str = "",
) -> List[Tuple[List[Tuple[float, float]], float, bool, bool, int]]:
    """Extract WGS84 polylines from any QGIS LineString / MultiLineString layer."""
    xf = make_transform(source.sourceCrs(), WGS84, context)
    default_mps = max(0.1, float(default_speed_kmh) / 3.6)
    out: List[Tuple[List[Tuple[float, float]], float, bool, bool, int]] = []

    for feat in source.getFeatures():
        geom = feat.geometry()
        if geom is None or geom.isEmpty():
            continue
        g = QgsGeometry(geom)
        if xf is not None:
            g.transform(xf)

        spd_mps = default_mps
        if speed_field and feat.fields().indexOf(speed_field) >= 0:
            raw_spd = feat[speed_field]
            if raw_spd is not None:
                try:
                    v = float(raw_spd)
                    if math.isfinite(v) and v > 0.0:
                        spd_mps = v / 3.6
                except (TypeError, ValueError):
                    pass

        allow_fwd, allow_bwd = True, True
        if oneway_field and feat.fields().indexOf(oneway_field) >= 0:
            ow = str(feat[oneway_field] or "").strip().lower()
            if ow in ("yes", "1", "true", "ft"):
                allow_fwd, allow_bwd = True, False
            elif ow in ("-1", "reverse", "tf"):
                allow_fwd, allow_bwd = False, True

        if g.isMultipart():
            lines = g.asMultiPolyline()
        else:
            line = g.asPolyline()
            lines = [line] if line else []

        for line in lines:
            if len(line) < 2:
                continue
            coords = [(float(pt.x()), float(pt.y())) for pt in line]
            out.append((coords, spd_mps, allow_fwd, allow_bwd, 1))

    if not out:
        raise QgsProcessingException("No valid line geometries found in the custom street layer.")
    return out


def extract_custom_pois_from_source(
    source: QgsFeatureSource,
    context: QgsProcessingContext,
    *,
    name_field: str = "",
    perimeter_step_m: float = 150.0,
) -> List[Tuple[int, float, float, str]]:
    """Extract point or perimeter-sampled polygon POIs from any QGIS vector layer."""
    xf = make_transform(source.sourceCrs(), WGS84, context)
    entries: List[Tuple[int, float, float, str]] = []
    group_id = 0

    for feat in source.getFeatures():
        geom = feat.geometry()
        if geom is None or geom.isEmpty():
            continue
        g = QgsGeometry(geom)
        if xf is not None:
            g.transform(xf)

        name = ""
        if name_field and feat.fields().indexOf(name_field) >= 0 and feat[name_field] is not None:
            name = str(feat[name_field])

        gtype = QgsWkbTypes.geometryType(g.wkbType())
        if gtype == geom_type_point():
            pts = g.asMultiPoint() if g.isMultipart() else [g.asPoint()]
            for pt in pts:
                entries.append((group_id, float(pt.x()), float(pt.y()), name))
            group_id += 1
        elif gtype == geom_type_polygon():
            polys = g.asMultiPolygon() if g.isMultipart() else [g.asPolygon()]
            added_any = False
            for poly in polys:
                if not poly or len(poly[0]) < 3:
                    continue
                ring = [(float(pt.x()), float(pt.y())) for pt in poly[0]]
                for slon, slat in sample_polygon_ring_perimeter(ring, step_m=perimeter_step_m):
                    entries.append((group_id, slon, slat, name))
                    added_any = True
            if added_any:
                group_id += 1
        else:
            pt = g.pointOnSurface().asPoint()
            entries.append((group_id, float(pt.x()), float(pt.y()), name))
            group_id += 1

    return entries


def extract_origin_points(
    source: QgsFeatureSource,
    context: QgsProcessingContext,
) -> Tuple[List[Tuple[float, float]], List]:
    """Return `(wgs84_lonlat_pairs, features)` using pointOnSurface for non-point geometries."""
    xf = make_transform(source.sourceCrs(), WGS84, context)
    coords: List[Tuple[float, float]] = []
    feats = []
    for feat in source.getFeatures():
        feats.append(feat)
        geom = feat.geometry()
        if geom is None or geom.isEmpty():
            coords.append((float("nan"), float("nan")))
            continue
        g = QgsGeometry(geom)
        if QgsWkbTypes.geometryType(g.wkbType()) != geom_type_point():
            g = g.pointOnSurface()
        if xf is not None:
            g.transform(xf)
        pt = g.asMultiPoint()[0] if g.isMultipart() else g.asPoint()
        coords.append((float(pt.x()), float(pt.y())))
    return coords, feats


def add_network_source_parameters(alg: QgsProcessingAlgorithm) -> None:
    """Add standard w kwadrans network selector parameters to a Processing algorithm."""
    alg.addParameter(
        QgsProcessingParameterEnum(
            "NETWORK_SOURCE",
            "Network source",
            options=NETWORK_SOURCE_LABELS,
            defaultValue=0,
        )
    )
    alg.addParameter(
        QgsProcessingParameterEnum(
            "POLISH_CITY",
            "Pre-built Polish city",
            options=POLISH_CITY_LABELS,
            defaultValue=0,
            optional=True,
        )
    )
    alg.addParameter(
        QgsProcessingParameterFile(
            "NETWORK_FILE",
            "Portable network file (.wkw or .bin.gz)",
            fileFilter="w kwadrans networks (*.wkw *.bin.gz *.bin);;All files (*.*)",
            optional=True,
        )
    )
    alg.addParameter(
        QgsProcessingParameterString(
            "PLACE_NAME",
            "Place name worldwide (when using Nominatim + Overpass)",
            defaultValue="",
            optional=True,
        )
    )
    alg.addParameter(
        QgsProcessingParameterFeatureSource(
            "CUSTOM_STREETS",
            "Custom street layer (when using QGIS street layer)",
            [source_type_line()],
            optional=True,
        )
    )
    alg.addParameter(
        QgsProcessingParameterEnum(
            "MODE",
            "Travel mode",
            options=MODE_LABELS,
            defaultValue=0,
        )
    )


def add_custom_poi_parameters(alg: QgsProcessingAlgorithm) -> None:
    """Add optional custom POI attachment parameters (points or polygons)."""
    p_layer = QgsProcessingParameterFeatureSource(
        "CUSTOM_POIS",
        "Optional custom POI layer (points or polygons)",
        [source_type_any_vector()],
        optional=True,
    )
    p_cat = QgsProcessingParameterString(
        "CUSTOM_POI_CATEGORY",
        "Custom POI category name",
        defaultValue="custom_poi",
        optional=True,
    )
    alg.addParameter(p_layer)
    alg.addParameter(p_cat)


def resolve_network_from_parameters(
    alg: QgsProcessingAlgorithm,
    parameters: dict,
    context: QgsProcessingContext,
    feedback: QgsProcessingFeedback,
) -> Tuple[HybridNetwork, str]:
    """Load or build a HybridNetwork from standard Processing parameters."""
    src_idx = alg.parameterAsEnum(parameters, "NETWORK_SOURCE", context)
    mode_idx = alg.parameterAsEnum(parameters, "MODE", context)
    mode = "walk" if mode_idx == 0 else "bike"

    try:
        if src_idx == 0:
            city_idx = alg.parameterAsEnum(parameters, "POLISH_CITY", context)
            slug = POLISH_CITY_SLUGS[city_idx]
            ckey = f"city:{slug}"
            net = get_cached_network(ckey)
            if net is None:
                feedback.pushInfo(f"Loading pre-built city pack '{slug}'...")
                net = HybridNetwork.load_city(slug)
                put_cached_network(ckey, net)
        elif src_idx == 1:
            fpath = alg.parameterAsFile(parameters, "NETWORK_FILE", context)
            if not fpath:
                raise QgsProcessingException("Select a .wkw or .bin.gz network file.")
            ckey = f"file:{fpath}"
            net = get_cached_network(ckey)
            if net is None:
                feedback.pushInfo(f"Loading network from '{fpath}'...")
                net = HybridNetwork.load(fpath)
                put_cached_network(ckey, net)
        elif src_idx == 2:
            place = alg.parameterAsString(parameters, "PLACE_NAME", context).strip()
            if not place:
                raise QgsProcessingException("Enter a place name (e.g. 'Torun, Poland' or 'Ghent, Belgium').")
            ckey = f"place:{place.lower()}:{mode}"
            net = get_cached_network(ckey)
            if net is None:
                feedback.pushInfo(f"Downloading OSM street network for '{place}' (cached offline)...")
                net = HybridNetwork.from_place(place, modes=(mode,))
                put_cached_network(ckey, net)
        elif src_idx == 3:
            street_src = alg.parameterAsSource(parameters, "CUSTOM_STREETS", context)
            if street_src is None:
                raise QgsProcessingException("Select a custom LineString street layer.")
            default_kmh = 4.8 if mode == "walk" else 15.0
            polylines = extract_polylines_from_source(street_src, context, default_speed_kmh=default_kmh)
            feedback.pushInfo(f"Building custom {mode} graph from {len(polylines)} street features...")
            net = HybridNetwork.from_polylines(polylines, mode=mode, prune_islands=False)
        else:
            raise QgsProcessingException(f"Unsupported network source index: {src_idx}")
    except WkwadransError as exc:
        raise QgsProcessingException(str(exc)) from exc

    # Optional custom POI attachment (works on a fresh shallow attachment if user supplied one)
    custom_poi_src = alg.parameterAsSource(parameters, "CUSTOM_POIS", context)
    if custom_poi_src is not None:
        cat_name = alg.parameterAsString(parameters, "CUSTOM_POI_CATEGORY", context).strip() or "custom_poi"
        entries = extract_custom_pois_from_source(custom_poi_src, context)
        added = net.attach_custom_pois(cat_name, entries, replace_category=True)
        feedback.pushInfo(f"Attached {added} custom POI access points under category '{cat_name}'.")

    feedback.pushInfo(
        f"Active engine: {net.engine.upper()} | network '{net.name}' "
        f"({net.node_count(mode):,} nodes, {net.edge_count(mode):,} directed edges, {net.entity_count():,} POI entities)."
    )
    return net, mode


def build_isochrone_geometries(
    res: ReachResult,
    minutes_list: Sequence[float],
    *,
    method: str = "buffer",
    buffer_m: float = 45.0,
    concave_ratio: float = 0.25,
    output_crs: QgsCoordinateReferenceSystem = WGS84,
    context: Optional[QgsProcessingContext] = None,
) -> List[Tuple[float, QgsGeometry, float, float]]:
    """Build multi-ring isochrone QgsGeometries using native QGIS GEOS in local UTM.

    Returns list of `(minutes, geom_in_output_crs, area_km2, reached_km)` sorted
    from largest ring to smallest (or ascending, callers can sort).
    """
    utm = local_utm_crs(res.snapped_lon, res.snapped_lat)
    to_utm = make_transform(WGS84, utm, context)
    from_utm = make_transform(utm, output_crs, context)
    assert to_utm is not None

    # Pre-transform segment endpoints to metric UTM once
    n = res.edge_count
    p1_utm: List[QgsPointXY] = []
    p2_utm: List[QgsPointXY] = []
    for i in range(n):
        p1_utm.append(to_utm.transform(QgsPointXY(res.edge_from_lon[i], res.edge_from_lat[i])))
        p2_utm.append(to_utm.transform(QgsPointXY(res.edge_to_lon[i], res.edge_to_lat[i])))
    origin_utm = to_utm.transform(QgsPointXY(res.snapped_lon, res.snapped_lat))

    rings: List[Tuple[float, QgsGeometry, float, float]] = []
    for mins in sorted(minutes_list):
        cutoff_s = float(mins) * 60.0
        seg_geoms: List[QgsGeometry] = []
        pts_utm: List[QgsPointXY] = [origin_utm]
        reached_m = 0.0

        for i in range(n):
            ts = res.edge_t_start[i]
            if ts > cutoff_s:
                continue
            te = res.edge_t_end[i]
            a = p1_utm[i]
            b = p2_utm[i]
            elen = res.edge_length_m[i]
            if te <= cutoff_s or te <= ts:
                seg_geoms.append(QgsGeometry.fromPolylineXY([a, b]))
                pts_utm.append(a)
                pts_utm.append(b)
                reached_m += elen
            else:
                frac = min(1.0, max(0.0, (cutoff_s - ts) / (te - ts)))
                if frac > 1e-4:
                    c = QgsPointXY(a.x() + (b.x() - a.x()) * frac, a.y() + (b.y() - a.y()) * frac)
                    seg_geoms.append(QgsGeometry.fromPolylineXY([a, c]))
                    pts_utm.append(a)
                    pts_utm.append(c)
                    reached_m += elen * frac

        if not seg_geoms:
            poly_utm = QgsGeometry.fromPointXY(origin_utm).buffer(max(10.0, buffer_m), 8)
        elif method == "concave":
            mp = QgsGeometry.fromMultiPointXY(pts_utm)
            poly_utm = None
            if hasattr(mp, "concaveHull"):
                try:
                    poly_utm = mp.concaveHull(float(concave_ratio), False)
                except Exception:
                    poly_utm = None
            if poly_utm is None or poly_utm.isEmpty():
                poly_utm = mp.convexHull()
            poly_utm = poly_utm.buffer(max(5.0, buffer_m * 0.25), 6)
        else:
            # Buffer dissolved network collection in metric UTM
            coll = QgsGeometry.collectGeometry(seg_geoms)
            poly_utm = coll.buffer(max(5.0, float(buffer_m)), 6)

        area_km2 = poly_utm.area() / 1_000_000.0 if (poly_utm is not None and not poly_utm.isEmpty()) else 0.0
        out_geom = QgsGeometry(poly_utm)
        if from_utm is not None:
            out_geom.transform(from_utm)
        rings.append((float(mins), out_geom, float(area_km2), reached_m / 1000.0))

    return rings


class _LayerStylePostProcessor(QgsProcessingLayerPostProcessorInterface):
    def __init__(self, kind: str, max_minutes: float = 15.0, enable_temporal: bool = True) -> None:
        super().__init__()
        self._kind = kind
        self._max_minutes = max_minutes
        self._enable_temporal = enable_temporal

    def postProcessLayer(self, layer, context, feedback) -> None:  # noqa: N802
        if layer is None:
            return
        from ..gui.styling import (
            style_edges_layer,
            style_isochrones_layer,
            style_origin_layer,
            style_pois_layer,
        )

        if self._kind == "edges":
            style_edges_layer(layer, max_minutes=self._max_minutes, enable_temporal=self._enable_temporal)
        elif self._kind == "isochrones":
            style_isochrones_layer(layer)
        elif self._kind == "pois":
            style_pois_layer(layer, enable_temporal=self._enable_temporal)
        elif self._kind == "origin":
            style_origin_layer(layer)


_POST_PROCESSORS: Dict[str, _LayerStylePostProcessor] = {}


def attach_style_postprocessor(
    context: QgsProcessingContext,
    layer_id: Optional[str],
    kind: str,
    *,
    max_minutes: float = 15.0,
    enable_temporal: bool = True,
) -> None:
    """Attach a persistent style post-processor to a Processing output layer."""
    if not layer_id or not context.willLoadLayerOnCompletion(layer_id):
        return
    pp = _LayerStylePostProcessor(kind, max_minutes=max_minutes, enable_temporal=enable_temporal)
    _POST_PROCESSORS[layer_id] = pp
    context.layerToLoadOnCompletionDetails(layer_id).setPostProcessor(pp)
