"""Unit tests for the QGIS plugin engine, pure-Python vs Rust parity, and ZIP packager."""

from __future__ import annotations

import ast
import configparser
import math
import sys
import zipfile
from pathlib import Path

import pytest

PKG_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = PKG_ROOT.parent.parent
BYDGOSZCZ_DIR = REPO_ROOT / "apps" / "web" / "public" / "data" / "bydgoszcz"
WARSZAWA_DIR = REPO_ROOT / "apps" / "web" / "public" / "data" / "warszawa"

sys.path.insert(0, str(PKG_ROOT))
sys.path.insert(0, str(PKG_ROOT / "scripts"))

from package_plugin import build_plugin_zip  # noqa: E402
from wkwadrans_qgis.engine import (  # noqa: E402
    HybridNetwork,
    WkwadransError,
    has_rust_backend,
    sample_polygon_ring_perimeter,
)
from wkwadrans_qgis.engine.osm import build_from_overpass_json  # noqa: E402


def test_all_plugin_python_files_parse_cleanly():
    plugin_dir = PKG_ROOT / "wkwadrans_qgis"
    py_files = sorted(plugin_dir.rglob("*.py"))
    assert len(py_files) >= 12
    for py_file in py_files:
        src = py_file.read_text(encoding="utf-8")
        ast.parse(src, filename=str(py_file))
        assert "—" not in src, f"Unexpected em dash in {py_file}"


def test_metadata_and_zip_packaging(tmp_path: Path):
    meta_path = PKG_ROOT / "wkwadrans_qgis" / "metadata.txt"
    cp = configparser.ConfigParser()
    cp.read(meta_path, encoding="utf-8")
    g = cp["general"]
    assert g["name"] == "w kwadrans"
    assert g["version"] == "0.1.0"
    assert g["email"] == "pacochp@gmail.com"
    assert g["homepage"] == "https://wkwadrans.jakubpacocha.com"
    assert g["hasProcessingProvider"] == "yes"
    assert float(g["qgisMinimumVersion"]) <= 3.34
    assert float(g["qgisMaximumVersion"]) >= 4.0

    zip_path = build_plugin_zip(tmp_path)
    assert zip_path.exists()
    assert zip_path.name == "wkwadrans_qgis-0.1.0.zip"
    with zipfile.ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        assert "wkwadrans_qgis/__init__.py" in names
        assert "wkwadrans_qgis/metadata.txt" in names
        assert "wkwadrans_qgis/icon.svg" in names
        assert "wkwadrans_qgis/LICENSE" in names
        assert "wkwadrans_qgis/processing/provider.py" in names
        assert "wkwadrans_qgis/gui/dock_widget.py" in names
        assert not any("__pycache__" in n or n.endswith(".pyc") for n in names)


@pytest.mark.skipif(not BYDGOSZCZ_DIR.exists(), reason="Monorepo Bydgoszcz data not present")
def test_pure_python_engine_routes_real_bydgoszcz_and_deduplicates_parks(tmp_path: Path):
    net = HybridNetwork.load(BYDGOSZCZ_DIR, prefer_rust=False)
    assert net.engine == "python"
    assert set(net.modes) == {"walk", "bike"}
    assert net.node_count("walk") > 20_000

    res = net.reach(18.00028, 53.12195, mode="walk", minutes=15.0)
    assert res.edge_count > 2_000
    assert res.reached_km > 30.0
    assert res.category_counts["coffee"] > 5
    # Park entity_id deduplication invariant
    assert len({p.entity_id for p in res.pois}) == len(res.pois)

    # Rejects click far outside Bydgoszcz
    with pytest.raises(WkwadransError):
        net.reach(21.0079, 52.23155, mode="walk", minutes=15.0, max_snap_m=250.0)

    # Save & reload portable .wkw archive
    archive = tmp_path / "bydgoszcz_test.wkw"
    net.save(archive)
    net2 = HybridNetwork.load(archive, prefer_rust=False)
    res2 = net2.reach(18.00028, 53.12195, mode="walk", minutes=15.0)
    assert res2.edge_count == res.edge_count
    assert res2.poi_count == res.poi_count
    assert abs(res2.reached_km - res.reached_km) < 1e-4


@pytest.mark.skipif(not BYDGOSZCZ_DIR.exists(), reason="Monorepo Bydgoszcz data not present")
def test_exact_parity_between_pure_python_and_rust_engine():
    if not has_rust_backend():
        pytest.skip("Optional compiled Rust accelerator (`wkwadrans`) not installed in this venv")

    py_net = HybridNetwork.load(BYDGOSZCZ_DIR, prefer_rust=False)
    rs_net = HybridNetwork.load(BYDGOSZCZ_DIR, prefer_rust=True)
    assert py_net.engine == "python"
    assert rs_net.engine == "rust"

    for mode in ("walk", "bike"):
        py_res = py_net.reach(18.00028, 53.12195, mode=mode, minutes=15.0)
        rs_res = rs_net.reach(18.00028, 53.12195, mode=mode, minutes=15.0)
        assert abs(py_res.edge_count - rs_res.edge_count) <= 2
        assert abs(py_res.poi_count - rs_res.poi_count) <= 1
        for cat in rs_res.category_counts:
            assert abs(py_res.category_counts[cat] - rs_res.category_counts[cat]) <= 1
        assert abs(py_res.reached_km - rs_res.reached_km) < 0.05

    pts = [(18.00028, 53.12195), (18.0408, 53.1292), (0.0, 0.0)]
    py_sc = py_net.score_points(pts, mode="walk", minutes=15.0)
    rs_sc = rs_net.score_points(pts, mode="walk", minutes=15.0)
    assert py_sc.snapped == rs_sc.snapped == [True, True, False]
    assert py_sc.counts == rs_sc.counts
    assert py_sc.categories_reached == rs_sc.categories_reached
    for a, b in zip(py_sc.reached_km, rs_sc.reached_km):
        assert abs(a - b) < 0.05

    py_od = py_net.travel_time_matrix(pts[:2], pts[:2], mode="bike", max_minutes=20.0)
    rs_od = rs_net.travel_time_matrix(pts[:2], pts[:2], mode="bike", max_minutes=20.0)
    assert py_od.origin_idx == rs_od.origin_idx
    assert py_od.dest_idx == rs_od.dest_idx
    for a, b in zip(py_od.travel_time_s, rs_od.travel_time_s):
        assert abs(a - b) < 0.5


def test_custom_polylines_scenario_polygon_poi_dedup_and_od_matrix():
    # Two disconnected banks before adding a pedestrian bridge
    base_lines = [
        ([(18.000, 53.120), (18.003, 53.120)], 4.8 / 3.6, True, True, 1),
        ([(18.003, 53.120), (18.003, 53.122)], 4.8 / 3.6, True, True, 1),
        ([(18.005, 53.122), (18.008, 53.122)], 4.8 / 3.6, True, True, 1),
    ]
    net_before = HybridNetwork.from_polylines(base_lines, mode="walk", prune_islands=False, prefer_rust=False)
    campus_ring = [
        (18.0055, 53.1218),
        (18.0075, 53.1218),
        (18.0075, 53.1226),
        (18.0055, 53.1226),
        (18.0055, 53.1218),
    ]
    sampled = sample_polygon_ring_perimeter(campus_ring, step_m=80.0)
    assert len(sampled) >= 4
    entries = [(0, lon, lat, "East Campus") for lon, lat in sampled]
    added = net_before.attach_custom_pois("campus", entries)
    assert added >= 4

    res_before = net_before.reach(18.000, 53.120, mode="walk", minutes=15.0)
    assert res_before.category_counts["campus"] == 0

    # Add pedestrian bridge linking east and west banks
    bridge_lines = base_lines + [([(18.003, 53.122), (18.005, 53.122)], 4.8 / 3.6, True, True, 2)]
    net_after = HybridNetwork.from_polylines(bridge_lines, mode="walk", prune_islands=False, prefer_rust=False)
    net_after.attach_custom_pois("campus", entries)
    res_after = net_after.reach(18.000, 53.120, mode="walk", minutes=15.0)
    # Counted strictly once despite >= 4 perimeter access points
    assert res_after.category_counts["campus"] == 1
    assert res_after.reached_km > res_before.reached_km

    # Directed one-way street
    oneway = [([(18.000, 53.120), (18.002, 53.120)], 4.8 / 3.6, True, False, 1)]
    net_ow = HybridNetwork.from_polylines(oneway, mode="walk", prune_islands=False, prefer_rust=False)
    assert net_ow.reach(18.000, 53.120, mode="walk", minutes=10.0).edge_count == 1
    assert net_ow.reach(18.002, 53.120, mode="walk", minutes=10.0).edge_count == 0

    # OD matrix on bridge network
    od = net_after.travel_time_matrix(
        [(18.000, 53.120)],
        [(18.008, 53.122)],
        mode="walk",
        max_minutes=15.0,
    )
    assert od.origin_idx == [0]
    assert od.dest_idx == [0]
    assert 300.0 < od.travel_time_s[0] < 900.0


def test_overpass_json_builder_parses_ways_transit_dedup_and_parks():
    fake_overpass = {
        "elements": [
            {"type": "node", "id": 1, "lon": 18.000, "lat": 53.120},
            {"type": "node", "id": 2, "lon": 18.002, "lat": 53.120},
            {"type": "node", "id": 3, "lon": 18.002, "lat": 53.122},
            {"type": "node", "id": 4, "lon": 18.000, "lat": 53.122},
            {"type": "node", "id": 10, "lon": 18.001, "lat": 53.120, "tags": {"amenity": "cafe", "name": "Test Cafe"}},
            {
                "type": "node",
                "id": 11,
                "lon": 18.0015,
                "lat": 53.120,
                "tags": {"highway": "bus_stop", "name": "Rynek"},
            },
            {
                "type": "node",
                "id": 12,
                "lon": 18.00155,
                "lat": 53.12002,
                "tags": {"public_transport": "stop_position", "name": "Rynek"},
            },
            {
                "type": "way",
                "id": 100,
                "nodes": [1, 2, 3, 4, 1],
                "tags": {"highway": "residential", "oneway": "yes"},
            },
            {
                "type": "way",
                "id": 200,
                "nodes": [1, 2, 3, 4, 1],
                "tags": {"leisure": "park", "name": "Central Park"},
            },
        ]
    }
    w_g, b_g, pois = build_from_overpass_json(
        fake_overpass,
        (17.999, 53.119, 18.003, 53.123),
        build_walk=True,
        build_bike=True,
        include_pois=True,
    )
    assert w_g is not None and b_g is not None
    # Walk is bidirectional (8 directed edges on 4-node square), bike respects oneway=yes (4 edges)
    assert w_g.edge_count == 8
    assert b_g.edge_count == 4

    net = HybridNetwork(name="mock", walk_graph=w_g, bike_graph=b_g, pois=pois)
    res = net.reach(18.000, 53.120, mode="walk", minutes=15.0)
    assert res.category_counts["coffee"] == 1
    # Co-located bus_stop + stop_position deduplicated to 1 transit stop
    assert res.category_counts["transit"] == 1
    # Multi-entrance park counted strictly once
    assert res.category_counts["parks"] == 1
    assert not math.isnan(res.reached_km) and res.reached_km > 0.5
