"""QGIS plugin entrypoint (`classFactory`)."""

from __future__ import annotations


def classFactory(iface):  # noqa: N802
    from .plugin import WkwadransPlugin

    return WkwadransPlugin(iface)
