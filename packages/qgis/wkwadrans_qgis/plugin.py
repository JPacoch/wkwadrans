"""Main QGIS plugin class registering the Processing provider, toolbar, and Dock Panel."""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from qgis.core import QgsApplication
from qgis.PyQt.QtGui import QIcon

from .gui.dock_widget import WkwadransDockWidget
from .processing.provider import WkwadransProvider
from .qt_compat import QAction, dock_right_area


class WkwadransPlugin:
    def __init__(self, iface) -> None:
        self.iface = iface
        self.provider: Optional[WkwadransProvider] = None
        self.action: Optional[QAction] = None
        self.dock: Optional[WkwadransDockWidget] = None

    def initProcessing(self) -> None:  # noqa: N802
        if self.provider is None:
            self.provider = WkwadransProvider()
            QgsApplication.processingRegistry().addProvider(self.provider)

    def initGui(self) -> None:  # noqa: N802
        self.initProcessing()

        icon_path = Path(__file__).resolve().parent / "icon.svg"
        icon = QIcon(str(icon_path)) if icon_path.exists() else QIcon()

        self.action = QAction(icon, "w kwadrans - Interactive 15' Reach", self.iface.mainWindow())
        self.action.setCheckable(True)
        self.action.triggered.connect(self._toggle_dock)

        self.iface.addToolBarIcon(self.action)
        self.iface.addPluginToMenu("&w kwadrans", self.action)

    def _toggle_dock(self, checked: bool) -> None:
        if self.dock is None:
            self.dock = WkwadransDockWidget(self.iface, self.iface.mainWindow())
            self.dock.visibilityChanged.connect(self._on_dock_visibility_changed)
            self.iface.addDockWidget(dock_right_area(), self.dock)

        if checked:
            self.dock.show()
            self.dock.raise_()
        else:
            self.dock.deactivate_tool()
            self.dock.hide()

    def _on_dock_visibility_changed(self, visible: bool) -> None:
        if self.action is not None:
            self.action.setChecked(visible)
        if not visible and self.dock is not None:
            self.dock.deactivate_tool()

    def unload(self) -> None:
        if self.dock is not None:
            self.dock.deactivate_tool()
            self.iface.removeDockWidget(self.dock)
            self.dock.deleteLater()
            self.dock = None

        if self.action is not None:
            self.iface.removePluginMenu("&w kwadrans", self.action)
            self.iface.removeToolBarIcon(self.action)
            self.action = None

        if self.provider is not None:
            QgsApplication.processingRegistry().removeProvider(self.provider)
            self.provider = None
