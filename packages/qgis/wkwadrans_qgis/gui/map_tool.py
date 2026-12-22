"""Interactive Click-on-Map tool converting QGIS canvas clicks to WGS84 lon/lat."""

from __future__ import annotations

from qgis.core import QgsCoordinateReferenceSystem, QgsCoordinateTransform, QgsPointXY, QgsProject
from qgis.gui import QgsMapToolEmitPoint
from qgis.PyQt.QtCore import pyqtSignal

from ..qt_compat import cursor_cross

WGS84 = QgsCoordinateReferenceSystem("EPSG:4326")


class WkwadransMapTool(QgsMapToolEmitPoint):
    """Crosshair map tool emitting `(lon, lat)` in WGS84 whenever the user clicks the canvas."""

    pointSelected = pyqtSignal(float, float)

    def __init__(self, canvas) -> None:
        super().__init__(canvas)
        self._canvas = canvas
        self.setCursor(cursor_cross())

    def canvasReleaseEvent(self, event) -> None:  # noqa: N802
        pt_map = self.toMapCoordinates(event.pos())
        canvas_crs = self._canvas.mapSettings().destinationCrs()
        if canvas_crs.isValid() and canvas_crs != WGS84:
            xf = QgsCoordinateTransform(canvas_crs, WGS84, QgsProject.instance().transformContext())
            pt_wgs = xf.transform(QgsPointXY(pt_map))
        else:
            pt_wgs = pt_map
        self.pointSelected.emit(float(pt_wgs.x()), float(pt_wgs.y()))
