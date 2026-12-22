"""Headless PyQGIS integration tests (executed in GitHub Actions with qgis/qgis:ltr)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

qgis_core = pytest.importorskip("qgis.core")

from qgis.core import (  # noqa: E402
    QgsApplication,
    QgsCoordinateReferenceSystem,
    QgsFeature,
    QgsField,
    QgsGeometry,
    QgsPointXY,
    QgsVectorLayer,
)

PKG_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = PKG_ROOT.parent.parent
BYDGOSZCZ_DIR = REPO_ROOT / "apps" / "web" / "public" / "data" / "bydgoszcz"
sys.path.insert(0, str(PKG_ROOT))


@pytest.fixture(scope="session")
def qgis_processing():
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    qgs = QgsApplication([], False)
    qgs.initQgis()

    # Load QGIS built-in Processing plugin
    for candidate in (
        "/usr/share/qgis/python/plugins",
        "/usr/local/share/qgis/python/plugins",
    ):
        if Path(candidate).exists() and candidate not in sys.path:
            sys.path.insert(0, candidate)

    import processing  # type: ignore[import-not-found]
    from processing.core.Processing import Processing  # type: ignore[import-not-found]

    Processing.initialize()

    from wkwadrans_qgis.processing import WkwadransProvider

    provider = WkwadransProvider()
    QgsApplication.processingRegistry().addProvider(provider)
    yield processing
    QgsApplication.processingRegistry().removeProvider(provider)
    qgs.exitQgis()


def test_provider_registers_all_four_algorithms(qgis_processing):
    reg = QgsApplication.processingRegistry()
    algs = {a.id() for a in reg.algorithms() if a.provider() and a.provider().id() == "wkwadrans"}
    assert algs == {
        "wkwadrans:reach_isochrones",
        "wkwadrans:score_points",
        "wkwadrans:travel_time_matrix",
        "wkwadrans:build_network",
    }


def test_build_network_and_end_to_end_processing_algorithms(qgis_processing, tmp_path: Path):
    # 1. Build a custom street layer in EPSG:2180 (PL-1992 metric CRS)
    streets = QgsVectorLayer("LineString?crs=EPSG:4326", "streets", "memory")
    prov = streets.dataProvider()
    segs = [
        [(18.000, 53.120), (18.004, 53.120)],
        [(18.004, 53.120), (18.004, 53.123)],
        [(18.004, 53.123), (18.000, 53.123)],
        [(18.000, 53.123), (18.000, 53.120)],
    ]
    feats = []
    for seg in segs:
        f = QgsFeature()
        f.setGeometry(QgsGeometry.fromPolylineXY([QgsPointXY(x, y) for x, y in seg]))
        feats.append(f)
    prov.addFeatures(feats)
    streets.updateExtents()

    # Custom polygon POI (campus)
    pois = QgsVectorLayer("Polygon?crs=EPSG:4326", "campus", "memory")
    pf = QgsFeature()
    pf.setGeometry(
        QgsGeometry.fromPolygonXY(
            [
                [
                    QgsPointXY(18.0005, 53.1205),
                    QgsPointXY(18.0035, 53.1205),
                    QgsPointXY(18.0035, 53.1225),
                    QgsPointXY(18.0005, 53.1225),
                    QgsPointXY(18.0005, 53.1205),
                ]
            ]
        )
    )
    pois.dataProvider().addFeatures([pf])
    pois.updateExtents()

    out_wkw = tmp_path / "scenario.wkw"
    built = qgis_processing.run(
        "wkwadrans:build_network",
        {
            "SOURCE_TYPE": 4,
            "STREET_LAYER": streets,
            "MODES": 1,  # Walk only
            "PRUNE_ISLANDS": False,
            "CUSTOM_POIS": pois,
            "CUSTOM_POI_CATEGORY": "campus",
            "OUTPUT_WKW": str(out_wkw),
        },
    )
    assert Path(built["OUTPUT_WKW"]).exists()

    # 2. Run 15-Minute Reach & Isochrones on the built .wkw archive
    reach_out = qgis_processing.run(
        "wkwadrans:reach_isochrones",
        {
            "NETWORK_SOURCE": 1,
            "NETWORK_FILE": str(out_wkw),
            "MODE": 0,
            "ORIGIN": "18.000,53.120 [EPSG:4326]",
            "MINUTES": "5, 15",
            "ISO_METHOD": 0,
            "BUFFER_M": 45.0,
            "AUTO_STYLE": False,
            "OUTPUT_EDGES": "memory:",
            "OUTPUT_ISOCHRONES": "memory:",
            "OUTPUT_POIS": "memory:",
            "OUTPUT_ORIGIN": "memory:",
        },
    )
    edges_layer = reach_out["OUTPUT_EDGES"]
    iso_layer = reach_out["OUTPUT_ISOCHRONES"]
    pois_layer = reach_out["OUTPUT_POIS"]
    assert edges_layer.featureCount() >= 4
    assert edges_layer.fields().indexOf("t_start_dt") >= 0
    assert iso_layer.featureCount() == 2
    # Multi-entrance polygon POI counted strictly once
    assert pois_layer.featureCount() == 1

    # 3. Run Batch Accessibility Scoring on two origin points
    pts = QgsVectorLayer("Point?crs=EPSG:4326", "origins", "memory")
    pts_feats = []
    for x, y in ((18.000, 53.120), (18.004, 53.123)):
        f = QgsFeature()
        f.setGeometry(QgsGeometry.fromPointXY(QgsPointXY(x, y)))
        pts_feats.append(f)
    pts.dataProvider().addFeatures(pts_feats)
    pts.updateExtents()

    scored_out = qgis_processing.run(
        "wkwadrans:score_points",
        {
            "NETWORK_SOURCE": 1,
            "NETWORK_FILE": str(out_wkw),
            "MODE": 0,
            "INPUT": pts,
            "MINUTES": 15.0,
            "OUTPUT": "memory:",
        },
    )
    scored_layer = scored_out["OUTPUT"]
    assert scored_layer.featureCount() == 2
    for feat in scored_layer.getFeatures():
        assert feat["walk_15m_snapped"] is True
        assert feat["walk_15m_campus_n"] == 1

    # 4. Run Origin-Destination Travel-Time Matrix (with desire lines)
    od_out = qgis_processing.run(
        "wkwadrans:travel_time_matrix",
        {
            "NETWORK_SOURCE": 1,
            "NETWORK_FILE": str(out_wkw),
            "MODE": 0,
            "ORIGINS": pts,
            "DESTINATIONS": pts,
            "MAX_MINUTES": 15.0,
            "CREATE_DESIRE_LINES": True,
            "OUTPUT": "memory:",
        },
    )
    assert od_out["OUTPUT"].featureCount() == 4


@pytest.mark.skipif(not BYDGOSZCZ_DIR.exists(), reason="Monorepo Bydgoszcz data not present")
def test_reach_isochrones_on_real_bydgoszcz_dataset(qgis_processing):
    out = qgis_processing.run(
        "wkwadrans:reach_isochrones",
        {
            "NETWORK_SOURCE": 1,
            "NETWORK_FILE": str(BYDGOSZCZ_DIR / "graph-walk.bin.gz"),
            "MODE": 0,
            "ORIGIN": "18.00028,53.12195 [EPSG:4326]",
            "MINUTES": "5, 10, 15",
            "ISO_METHOD": 0,
            "BUFFER_M": 45.0,
            "OUTPUT_CRS": QgsCoordinateReferenceSystem("EPSG:2180"),
            "AUTO_STYLE": False,
            "OUTPUT_EDGES": "memory:",
            "OUTPUT_ISOCHRONES": "memory:",
            "OUTPUT_POIS": "memory:",
            "OUTPUT_ORIGIN": "memory:",
        },
    )
    assert out["OUTPUT_EDGES"].featureCount() > 2000
    assert out["OUTPUT_ISOCHRONES"].featureCount() == 3
    assert out["OUTPUT_ISOCHRONES"].crs().authid() == "EPSG:2180"
    areas = sorted(f["area_km2"] for f in out["OUTPUT_ISOCHRONES"].getFeatures())
    assert areas[0] < areas[1] < areas[2]
