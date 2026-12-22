"""Qt5 (QGIS 3.x) and Qt6 (QGIS 4.0+) compatibility helpers."""

from __future__ import annotations

from typing import Any

from qgis.core import Qgis, QgsField, QgsProcessing, QgsProcessingParameterNumber, QgsWkbTypes
from qgis.PyQt.QtCore import QDateTime, Qt

try:
    from qgis.PyQt.QtGui import QAction
except ImportError:
    from qgis.PyQt.QtWidgets import QAction  # type: ignore[assignment]

try:
    from qgis.PyQt.QtCore import QMetaType  # type: ignore[attr-defined]
except ImportError:
    QMetaType = None  # type: ignore[assignment]

try:
    from qgis.PyQt.QtCore import QVariant
except ImportError:
    QVariant = None  # type: ignore[assignment]

try:
    from qgis.PyQt.QtCore import QTimeZone
except ImportError:
    QTimeZone = None  # type: ignore[assignment]


def make_field(name: str, kind: str) -> QgsField:
    """Create a QgsField cleanly on both QGIS 3.28+ (QVariant) and QGIS 4.0+ (QMetaType)."""
    if QMetaType is not None and hasattr(QMetaType, "Type"):
        mt = QMetaType.Type
        mapping = {
            "str": mt.QString,
            "int": mt.Int,
            "double": mt.Double,
            "bool": mt.Bool,
            "datetime": mt.QDateTime,
        }
        try:
            return QgsField(name, mapping[kind])
        except TypeError:
            pass

    assert QVariant is not None
    vmap = {
        "str": QVariant.String,
        "int": QVariant.Int,
        "double": QVariant.Double,
        "bool": QVariant.Bool,
        "datetime": QVariant.DateTime,
    }
    return QgsField(name, vmap[kind])


def utc_qdatetime_from_seconds(seconds: float) -> QDateTime:
    """Convert simulation offset in seconds (0..900) to a clean 2000-01-01 UTC QDateTime."""
    base_ms = 946684800000  # 2000-01-01T00:00:00Z
    ms = base_ms + int(round(max(0.0, float(seconds)) * 1000.0))
    if hasattr(QDateTime, "fromMSecsSinceEpoch") and QTimeZone is not None:
        try:
            return QDateTime.fromMSecsSinceEpoch(ms, QTimeZone.utc())
        except TypeError:
            pass
    dt = QDateTime.fromMSecsSinceEpoch(ms)
    if hasattr(Qt, "TimeSpec"):
        dt = dt.toTimeSpec(Qt.TimeSpec.UTC)
    elif hasattr(Qt, "UTC"):
        dt = dt.toTimeSpec(Qt.UTC)
    return dt


def cursor_cross() -> Any:
    if hasattr(Qt, "CursorShape"):
        return Qt.CursorShape.CrossCursor
    return Qt.CrossCursor


def dock_right_area() -> Any:
    if hasattr(Qt, "DockWidgetArea"):
        return Qt.DockWidgetArea.RightDockWidgetArea
    return Qt.RightDockWidgetArea


def source_type_point() -> Any:
    if hasattr(QgsProcessing, "SourceType"):
        return QgsProcessing.SourceType.TypeVectorPoint
    return QgsProcessing.TypeVectorPoint


def source_type_line() -> Any:
    if hasattr(QgsProcessing, "SourceType"):
        return QgsProcessing.SourceType.TypeVectorLine
    return QgsProcessing.TypeVectorLine


def source_type_polygon() -> Any:
    if hasattr(QgsProcessing, "SourceType"):
        return QgsProcessing.SourceType.TypeVectorPolygon
    return QgsProcessing.TypeVectorPolygon


def source_type_any_vector() -> Any:
    if hasattr(QgsProcessing, "SourceType"):
        return QgsProcessing.SourceType.TypeVectorAnyGeometry
    return QgsProcessing.TypeVectorAnyGeometry


def wkb_point() -> Any:
    if hasattr(QgsWkbTypes, "Type"):
        return QgsWkbTypes.Type.Point
    return QgsWkbTypes.Point


def wkb_linestring() -> Any:
    if hasattr(QgsWkbTypes, "Type"):
        return QgsWkbTypes.Type.LineString
    return QgsWkbTypes.LineString


def wkb_polygon() -> Any:
    if hasattr(QgsWkbTypes, "Type"):
        return QgsWkbTypes.Type.Polygon
    return QgsWkbTypes.Polygon


def wkb_no_geometry() -> Any:
    if hasattr(QgsWkbTypes, "Type"):
        return QgsWkbTypes.Type.NoGeometry
    return QgsWkbTypes.NoGeometry


def geom_type_point() -> Any:
    if hasattr(QgsWkbTypes, "GeometryType"):
        return QgsWkbTypes.GeometryType.PointGeometry
    return QgsWkbTypes.PointGeometry


def geom_type_line() -> Any:
    if hasattr(QgsWkbTypes, "GeometryType"):
        return QgsWkbTypes.GeometryType.LineGeometry
    return QgsWkbTypes.LineGeometry


def geom_type_polygon() -> Any:
    if hasattr(QgsWkbTypes, "GeometryType"):
        return QgsWkbTypes.GeometryType.PolygonGeometry
    return QgsWkbTypes.PolygonGeometry


def param_number_double() -> Any:
    if hasattr(QgsProcessingParameterNumber, "Type"):
        return QgsProcessingParameterNumber.Type.Double
    return QgsProcessingParameterNumber.Double


def msg_level_warning() -> Any:
    if hasattr(Qgis, "MessageLevel"):
        return Qgis.MessageLevel.Warning
    return Qgis.Warning
