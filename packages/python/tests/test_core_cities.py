from __future__ import annotations

import time
from pathlib import Path

import geopandas as gpd
import pytest
from shapely.geometry import Point

import wkwadrans as wk

REPO_ROOT = Path(__file__).resolve().parents[3]
DATA_ROOT = REPO_ROOT / "apps" / "web" / "public" / "data"


def test_load_city_bydgoszcz_and_single_reach() -> None:
    net = wk.load_city("bydgoszcz")
    assert set(net.modes) == {"walk", "bike"}
    assert net.node_count("walk") > 100_000
    assert net.node_count("bike") > 60_000
    assert "parks" in net.categories

    res = net.reach(18.00028, 53.12195, mode="walk", minutes=15)
    assert res.edge_count > 2000
    assert res.reached_km > 30.0
    assert res.poi_count > 100
    assert res.category_counts["coffee"] > 5

    # Entity deduplication: no duplicate park/POI entity_ids
    pois = res.pois_gdf()
    assert pois["entity_id"].is_unique
    assert pois.crs.to_epsg() == 4326

    # Sliced edges at 5 minutes must be strictly shorter than 15 minutes
    edges_15 = res.edges_gdf()
    edges_5 = res.edges_gdf(max_minutes=5)
    assert len(edges_5) < len(edges_15)
    assert float(edges_5["t_end_s"].max()) <= 300.01


def test_warszawa_parallel_batch_scoring_speed() -> None:
    net = wk.load_city("warszawa", modes=("walk",))
    assert net.modes == ("walk",)

    # 100 origins in central Warsaw (EPSG:2180 PL-1992 metric CRS round-trip!)
    pts_wgs = [Point(20.99 + (i % 10) * 0.005, 52.21 + (i // 10) * 0.004) for i in range(100)]
    gdf_2180 = gpd.GeoDataFrame(
        {"building_id": [f"B{i}" for i in range(100)]},
        geometry=pts_wgs,
        crs="EPSG:4326",
    ).to_crs("EPSG:2180")

    t0 = time.perf_counter()
    scored = net.score_points(gdf_2180, mode="walk", minutes=15)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert scored.crs.to_epsg() == 2180
    assert len(scored) == 100
    assert int(scored["walk_15m_snapped"].sum()) >= 95
    assert float(scored["walk_15m_transit_count"].median()) > 5
    assert float(scored["walk_15m_reached_km"].median()) > 20.0
    # 100 parallel Dijkstra runs on 500k-node Warsaw should be blazing fast
    assert elapsed_ms < 2500.0, f"expected fast parallel scoring, took {elapsed_ms:.1f} ms"


def test_load_single_wkwg_file_detects_mode_from_header(tmp_path: Path) -> None:
    # Copy bike graph under an arbitrary filename without 'bike' in its name
    src = DATA_ROOT / "bydgoszcz" / "graph-bike.bin.gz"
    dst = tmp_path / "custom_network_file.bin.gz"
    dst.write_bytes(src.read_bytes())

    net = wk.load(dst)
    assert net.modes == ("bike",)
    res = net.reach(18.00028, 53.12195, mode="bike", minutes=10)
    assert res.edge_count > 1000


def test_reach_rejects_point_far_from_network() -> None:
    net = wk.load_city("bydgoszcz", modes=("walk",))
    with pytest.raises(ValueError, match="nearest street"):
        net.reach(17.5, 53.0, mode="walk", minutes=15)
