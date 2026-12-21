from __future__ import annotations

from pathlib import Path
from typing import Any

import geopandas as gpd
from shapely.geometry import Point, Polygon

import wkwadrans as wk
from wkwadrans import sources as wk_sources


def test_multi_ring_isochrones_both_methods_and_gpkg_export(tmp_path: Path) -> None:
    net = wk.load_city("bydgoszcz", modes=("walk",))
    res = net.reach(18.00028, 53.12195, mode="walk", minutes=15)

    # Default network-buffer isochrones (5, 10, 15 min)
    iso_buf = res.isochrones(minutes=[5, 10, 15], method="buffer", buffer_m=45.0)
    assert len(iso_buf) == 3
    assert list(iso_buf["minutes"]) == [5.0, 10.0, 15.0]
    assert iso_buf["area_km2"].iloc[0] < iso_buf["area_km2"].iloc[1] < iso_buf["area_km2"].iloc[2]

    # Concave-hull isochrones in metric CRS (EPSG:2180)
    iso_concave = res.isochrones(minutes=[5, 15], method="concave", crs="EPSG:2180")
    assert iso_concave.crs.to_epsg() == 2180
    assert iso_concave["area_km2"].iloc[0] < iso_concave["area_km2"].iloc[1]

    # Single-file GeoPackage export with all 4 layers ready for QGIS
    gpkg_path = res.to_gpkg(tmp_path / "bydgoszcz_reach.gpkg")
    assert gpkg_path.exists()
    layers = set(gpd.list_layers(gpkg_path)["name"].tolist())
    assert layers == {"origin", "edges", "isochrones", "pois"}
    edges_back = gpd.read_file(gpkg_path, layer="edges")
    assert len(edges_back) == res.edge_count


def test_attach_polygon_pois_deduplicates_multi_entrance_campus() -> None:
    net = wk.load_city("bydgoszcz", modes=("walk",))

    # Create a large custom polygon campus right beside Stary Rynek (sampled into multiple perimeter points)
    campus = Polygon(
        [
            (18.001, 53.121),
            (18.005, 53.121),
            (18.005, 53.124),
            (18.001, 53.124),
            (18.001, 53.121),
        ]
    )
    campuses_gdf = gpd.GeoDataFrame({"name": ["Central Campus"]}, geometry=[campus], crs="EPSG:4326")
    snapped_pts = net.attach_pois(campuses_gdf, category="campus", perimeter_step_m=120.0)
    assert snapped_pts >= 4  # multiple perimeter access points created

    res = net.reach(18.00028, 53.12195, mode="walk", minutes=15)
    # Must count the multi-entrance campus strictly ONCE
    assert res.category_counts["campus"] == 1
    campus_pois = res.pois_gdf(categories=["campus"])
    assert len(campus_pois) == 1
    assert campus_pois.iloc[0]["name"] == "Central Campus"


def test_save_and_load_wkw_archive_roundtrip_and_od_matrix(tmp_path: Path) -> None:
    net = wk.load_city("bialystok")
    archive = net.save(tmp_path / "bialystok_bundle.wkw")
    assert archive.exists()

    reloaded = wk.load(archive)
    assert set(reloaded.modes) == {"walk", "bike"}
    assert reloaded.node_count("walk") == net.node_count("walk")
    assert reloaded.entity_count == net.entity_count

    origins = gpd.GeoDataFrame(
        {"oid": ["rynek", "palac"]},
        geometry=[Point(23.1592, 53.1322), Point(23.16713, 53.13066)],
        crs="EPSG:4326",
    )
    dests = gpd.GeoDataFrame(
        {"did": ["rynek", "palac", "dworzec"]},
        geometry=[
            Point(23.1592, 53.1322),
            Point(23.16713, 53.13066),
            Point(23.1364, 53.1342),
        ],
        crs="EPSG:4326",
    )
    od = reloaded.travel_time_matrix(
        origins,
        dests,
        mode="bike",
        max_minutes=15,
        origin_id_col="oid",
        dest_id_col="did",
    )
    assert len(od) == 6  # all 2x3 pairs reachable within 15 min by bike
    rynek_to_palac = od[(od["origin_id"] == "rynek") & (od["dest_id"] == "palac")].iloc[0]
    assert 30.0 < float(rynek_to_palac["travel_time_s"]) < 300.0


def test_from_place_mocked_nominatim_and_overpass_builds_and_caches(
    tmp_path: Path, monkeypatch: Any
) -> None:
    fake_poly = Polygon(
        [
            (10.000, 50.000),
            (10.004, 50.000),
            (10.004, 50.004),
            (10.000, 50.004),
            (10.000, 50.000),
        ]
    )
    fake_overpass = {
        "elements": [
            {"type": "node", "id": 1, "lon": 10.001, "lat": 50.001},
            {"type": "node", "id": 2, "lon": 10.003, "lat": 50.001},
            {"type": "node", "id": 3, "lon": 10.003, "lat": 50.003},
            {"type": "node", "id": 4, "lon": 10.001, "lat": 50.003},
            {
                "type": "node",
                "id": 10,
                "lon": 10.003,
                "lat": 50.001,
                "tags": {"amenity": "cafe", "name": "Test Espresso"},
            },
            {
                "type": "way",
                "id": 100,
                "nodes": [1, 2, 3, 4, 1],
                "tags": {"highway": "residential"},
            },
        ]
    }

    overpass_calls = 0

    def fake_geocode(place: str, **_kwargs: Any) -> tuple[str, Polygon, tuple[float, float, float, float]]:
        return (place, fake_poly, fake_poly.bounds)

    def fake_fetch(_bbox: tuple[float, float, float, float], **_kwargs: Any) -> dict[str, Any]:
        nonlocal overpass_calls
        overpass_calls += 1
        return fake_overpass

    monkeypatch.setattr(wk_sources, "geocode_place_boundary", fake_geocode)
    monkeypatch.setattr(wk_sources, "fetch_overpass_json", fake_fetch)

    net1 = wk.from_place("Testville", modes=("walk", "bike"), buffer_m=0, cache=True, cache_dir=tmp_path)
    assert overpass_calls == 1
    assert net1.node_count("walk") == 4
    res = net1.reach(10.001, 50.001, mode="walk", minutes=15)
    assert res.category_counts["coffee"] == 1
    assert res.pois_gdf().iloc[0]["name"] == "Test Espresso"

    # Second call must hit disk cache without touching Overpass again
    net2 = wk.from_place("Testville", modes=("walk", "bike"), buffer_m=0, cache=True, cache_dir=tmp_path)
    assert overpass_calls == 1
    assert net2.node_count("walk") == 4
