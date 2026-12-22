"""QGIS Processing Provider exposing all 4 w kwadrans algorithms."""

from __future__ import annotations

from pathlib import Path

from qgis.core import QgsProcessingProvider
from qgis.PyQt.QtGui import QIcon

from .alg_build_network import BuildNetworkAlgorithm
from .alg_od_matrix import TravelTimeMatrixAlgorithm
from .alg_reach_isochrones import ReachIsochronesAlgorithm
from .alg_score_points import ScorePointsAlgorithm


class WkwadransProvider(QgsProcessingProvider):
    def id(self) -> str:
        return "wkwadrans"

    def name(self) -> str:
        return "w kwadrans"

    def longName(self) -> str:
        return "w kwadrans - 15-Minute City Accessibility"

    def icon(self) -> QIcon:
        icon_path = Path(__file__).resolve().parent.parent / "icon.svg"
        if icon_path.exists():
            return QIcon(str(icon_path))
        return super().icon()

    def loadAlgorithms(self) -> None:
        self.addAlgorithm(ReachIsochronesAlgorithm())
        self.addAlgorithm(ScorePointsAlgorithm())
        self.addAlgorithm(TravelTimeMatrixAlgorithm())
        self.addAlgorithm(BuildNetworkAlgorithm())
