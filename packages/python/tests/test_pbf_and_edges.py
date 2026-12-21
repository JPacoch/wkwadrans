from __future__ import annotations

from pathlib import Path

import geopandas as gpd
import pytest
from shapely.geometry import LineString, Point, Polygon

import wkwadrans as wk

REPO_ROOT = Path(__file__).resolve().parents[3]
PBF_PATH = REPO_ROOT / "apps" / "web" / "scripts" / ".cache" / "kujawsko-pomorskie-latest.osm.pbf"


def test_from_edges_urban_planning_bridge_scenario(tmp_path: Path) -> None:
    # Two neighborhoods separated by a river: before & after adding a pedestrian bridge
    base_lines = [
        # West bank
        LineString([(18.000, 53.120), (18.003, 53.120)]),
        LineString([(18.003, 53.120), (18.003, 53.122)]),
        # East bank (disconnected initially)
        LineString([(18.005, 53.122), (18.008, 53.122)]),
    ]
    gdf_before = gpd.GeoDataFrame({"speed_kmh": [4.8, 4.8, 4.8]}, geometry=base_lines, crs="EPSG:4326")
    # Save as Shapefile in EPSG:2180 to verify real SHP + CRS reprojection support
    shp_path = tmp_path / "streets_before.shp"
    gdf_before.to_crs("EPSG:2180").to_file(shp_path)

    net_before = wk.from_edges(shp_path, mode="walk", speed_col="speed_kmh", prune_islands=False)
    schools = gpd.GeoDataFrame(
        {"name": ["Primary School East"]},
        geometry=[Point(18.008, 53.122)],
        crs="EPSG:4326",
    )
    net_before.attach_pois(schools, category="school")
    res_before = net_before.reach(18.000, 53.120, mode="walk", minutes=15)
    assert res_before.category_counts.get("school", 0) == 0

    # Add a new pedestrian footbridge connecting (18.003, 53.122) -> (18.005, 53.122)
    gdf_after = gpd.GeoDataFrame(
        {"speed_kmh": [4.8, 4.8, 4.8, 4.8]},
        geometry=[*base_lines, LineString([(18.003, 53.122), (18.005, 53.122)])],
        crs="EPSG:4326",
    )
    net_after = wk.from_edges(gdf_after, mode="walk", speed_col="speed_kmh", prune_islands=False)
    net_after.attach_pois(schools, category="school")
    res_after = net_after.reach(18.000, 53.120, mode="walk", minutes=15)
    assert res_after.category_counts["school"] == 1
    assert res_after.reached_km > res_before.reached_km


def test_from_edges_respects_oneway_even_in_walk_mode() -> None:
    lines = [
        LineString([(18.000, 53.120), (18.002, 53.120)]),
    ]
    gdf = gpd.GeoDataFrame({"oneway": ["yes"]}, geometry=lines, crs="EPSG:4326")
    net = wk.from_edges(gdf, mode="walk", oneway_col="oneway", prune_islands=False)

    # Forward works, backward from east endpoint has 0 outgoing edges
    fwd = net.reach(18.000, 53.120, mode="walk", minutes=10)
    bwd = net.reach(18.002, 53.120, mode="walk", minutes=10)
    assert fwd.edge_count == 1
    assert bwd.edge_count == 0


@pytest.mark.skipif(not PBF_PATH.exists(), reason="cached regional .osm.pbf not present")
def test_from_pbf_with_shapefile_boundary_in_metric_crs(tmp_path: Path) -> None:
    # Build Toruń Old Town directly from the Kujawsko-Pomorskie PBF using a GeoPackage polygon in EPSG:2180!
    torun_poly = Polygon(
        [
            (18.595, 53.005),
            (18.620, 53.005),
            (18.620, 53.020),
            (18.595, 53.020),
            (18.595, 53.005),
        ]
    )
    boundary_gpkg = tmp_path / "torun_center.gpkg"
    gpd.GeoDataFrame({"name": ["Toruń"]}, geometry=[torun_poly], crs="EPSG:4326").to_crs("EPSG:2180").to_file(
        boundary_gpkg, driver="GPKG"
    )

    net = wk.from_pbf(PBF_PATH, boundary=boundary_gpkg, modes=("walk", "bike"), buffer_m=800)
    assert net.name == "torun_center"
    assert set(net.modes) == {"walk", "bike"}
    assert net.node_count("walk") > 2000

    # Toruń Rynek Staromiejski (18.6042, 53.0102)
    res = net.reach(18.6042, 53.0102, mode="walk", minutes=15)
    assert res.edge_count > 1000
    assert res.category_counts["coffee"] > 3
    assert res.category_counts["restaurant"] > 10
