"""Cartographic styling and Temporal Controller setup for w kwadrans QGIS layers."""

from __future__ import annotations

from typing import Optional

from qgis.core import (
    QgsCategorizedSymbolRenderer,
    QgsFillSymbol,
    QgsGraduatedSymbolRenderer,
    QgsLineSymbol,
    QgsMarkerSymbol,
    QgsRendererCategory,
    QgsRendererRange,
    QgsSingleSymbolRenderer,
    QgsVectorLayer,
    QgsVectorLayerTemporalProperties,
)
from qgis.PyQt.QtGui import QColor

from ..engine import CATEGORY_META

# Clean 5-step editorial ramp matching w kwadrans cobalt blue (0 -> 15 min)
_TIME_RAMP_COLORS = (
    ("#0F3B99", 0.0, 3.0, "0 - 3 min", 1.15),
    ("#1A59D4", 3.0, 6.0, "3 - 6 min", 1.00),
    ("#3B82F6", 6.0, 9.0, "6 - 9 min", 0.88),
    ("#60A5FA", 9.0, 12.0, "9 - 12 min", 0.78),
    ("#93C5FD", 12.0, 60.0, "12+ min", 0.68),
)

_ISOCHRONE_PALETTE = (
    "#1A59D4",
    "#3B82F6",
    "#60A5FA",
    "#93C5FD",
    "#BFDBFE",
)


def configure_temporal_layer(
    layer: QgsVectorLayer,
    start_field: str,
    end_field: Optional[str] = None,
) -> None:
    """Enable QGIS Temporal Controller animation (00:00 -> 15:00) on a vector layer."""
    props = layer.temporalProperties()
    if not isinstance(props, QgsVectorLayerTemporalProperties):
        return
    props.setIsActive(True)
    if end_field is not None:
        if hasattr(QgsVectorLayerTemporalProperties, "TemporalMode"):
            props.setMode(QgsVectorLayerTemporalProperties.TemporalMode.ModeFeatureDateTimeStartAndEndFromFields)
        else:
            props.setMode(QgsVectorLayerTemporalProperties.ModeFeatureDateTimeStartAndEndFromFields)
        props.setStartField(start_field)
        props.setEndField(end_field)
    else:
        if hasattr(QgsVectorLayerTemporalProperties, "TemporalMode"):
            props.setMode(QgsVectorLayerTemporalProperties.TemporalMode.ModeFeatureDateTimeInstantFromField)
        else:
            props.setMode(QgsVectorLayerTemporalProperties.ModeFeatureDateTimeInstantFromField)
        props.setStartField(start_field)
        props.setDurationUnits(getattr(props, "durationUnits", lambda: 0)())


def style_edges_layer(layer: QgsVectorLayer, max_minutes: float = 15.0, enable_temporal: bool = True) -> None:
    """Apply graduated travel-time line styling + optional Temporal Controller."""
    scale = max(1.0, float(max_minutes) / 15.0)
    ranges = []
    for idx, (hex_col, lo, hi, _lbl, width) in enumerate(_TIME_RAMP_COLORS):
        lo_m = round(lo * scale, 1)
        hi_m = round(hi * scale, 1) if idx < len(_TIME_RAMP_COLORS) - 1 else max(float(max_minutes) + 1.0, 60.0)
        label = f"{lo_m:g} - {hi_m:g} min" if idx < len(_TIME_RAMP_COLORS) - 1 else f"> {lo_m:g} min"
        sym = QgsLineSymbol.createSimple(
            {
                "color": hex_col,
                "width": f"{width}",
                "capstyle": "round",
                "joinstyle": "round",
            }
        )
        ranges.append(QgsRendererRange(lo_m, hi_m, sym, label))

    renderer = QgsGraduatedSymbolRenderer("t_min", ranges)
    layer.setRenderer(renderer)
    if enable_temporal and layer.fields().indexOf("t_start_dt") >= 0:
        configure_temporal_layer(layer, "t_start_dt", "t_end_dt")
    layer.triggerRepaint()


def style_isochrones_layer(layer: QgsVectorLayer) -> None:
    """Apply translucent nested ring styling for multi-ring isochrones."""
    values = sorted({float(f["minutes"]) for f in layer.getFeatures() if f["minutes"] is not None})
    if not values:
        values = [5.0, 10.0, 15.0]

    cats = []
    for idx, val in enumerate(values):
        hex_col = _ISOCHRONE_PALETTE[min(idx, len(_ISOCHRONE_PALETTE) - 1)]
        fill = QColor(hex_col)
        fill.setAlpha(int(max(24, 66 - idx * 14)))
        stroke = QColor(hex_col)
        stroke.setAlpha(185)
        sym = QgsFillSymbol.createSimple(
            {
                "color": f"{fill.red()},{fill.green()},{fill.blue()},{fill.alpha()}",
                "outline_color": f"{stroke.red()},{stroke.green()},{stroke.blue()},{stroke.alpha()}",
                "outline_width": "0.55",
            }
        )
        cats.append(QgsRendererCategory(val, sym, f"{val:g} min"))

    renderer = QgsCategorizedSymbolRenderer("minutes", cats)
    layer.setRenderer(renderer)
    layer.triggerRepaint()


def style_pois_layer(layer: QgsVectorLayer, enable_temporal: bool = True) -> None:
    """Apply categorized POI dots matching the w kwadrans web color palette."""
    present = []
    seen = set()
    for feat in layer.getFeatures():
        cat = str(feat["category"])
        if cat not in seen:
            seen.add(cat)
            present.append(cat)

    ordered = [c for c in CATEGORY_META if c in seen] + [c for c in present if c not in CATEGORY_META]
    cats = []
    for cat in ordered:
        label, hex_col = CATEGORY_META.get(cat, (cat.replace("_", " ").title(), "#1A59D4"))
        sym = QgsMarkerSymbol.createSimple(
            {
                "name": "circle",
                "color": hex_col,
                "outline_color": "#FFFFFF",
                "outline_width": "0.45",
                "size": "2.8",
            }
        )
        cats.append(QgsRendererCategory(cat, sym, label))

    if cats:
        layer.setRenderer(QgsCategorizedSymbolRenderer("category", cats))
    if enable_temporal and layer.fields().indexOf("t_hit_dt") >= 0:
        configure_temporal_layer(layer, "t_hit_dt", "t_end_dt")
    layer.triggerRepaint()


def style_origin_layer(layer: QgsVectorLayer) -> None:
    """Crisp dark origin pin with white ring halo."""
    sym = QgsMarkerSymbol.createSimple(
        {
            "name": "circle",
            "color": "#161920",
            "outline_color": "#FFFFFF",
            "outline_width": "1.1",
            "size": "4.6",
        }
    )
    layer.setRenderer(QgsSingleSymbolRenderer(sym))
    layer.triggerRepaint()
