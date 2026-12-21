pub mod builder;
pub mod error;
pub mod graph;
#[cfg(feature = "pbf")]
pub mod pbf;
pub mod pois;
pub mod projection;
pub mod routing;

pub use builder::{
    build_graph_from_polylines, build_graph_from_ways, build_pois_from_raw, classify_poi_tags,
    eval_bike_tags, eval_walk_tags, road_class_of, EdgePolylineInput, RawParkRing, RawPointPoi,
    RawWay,
};
pub use error::CoreError;
pub use graph::{CsrGraph, SpatialGrid, TravelMode, BIKE_SPEED_MPS, WALK_SPEED_MPS};
#[cfg(feature = "pbf")]
pub use pbf::{build_from_pbf, BuiltNetwork};
pub use pois::{PoiIndex, PoiItem, DEFAULT_CATEGORIES};
pub use projection::LocalProjection;
pub use routing::{
    compute_reach, score_points_batch, travel_time_matrix, BatchScoreResult, OdMatrixResult,
    ReachResult, ReachedPoi,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Instant;

    fn repo_data_dir(city: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/web/public/data")
            .join(city)
    }

    #[test]
    fn loads_real_bydgoszcz_wkwg_roundtrips_and_routes() {
        let dir = repo_data_dir("bydgoszcz");
        let walk = CsrGraph::from_file(dir.join("graph-walk.bin.gz")).expect("load walk bin.gz");
        let bike = CsrGraph::from_file(dir.join("graph-bike.bin.gz")).expect("load bike bin.gz");
        let pois = PoiIndex::from_json_file(
            dir.join("pois.json"),
            walk.node_count,
            bike.node_count,
        )
        .expect("load pois.json");

        assert!(walk.node_count > 100_000);
        assert!(bike.node_count > 60_000);
        assert_eq!(walk.mode, TravelMode::Walk);
        assert_eq!(bike.mode, TravelMode::Bike);

        // Lossless binary gzip round-trip check
        let gz = walk.to_wkwg_gzip_bytes().expect("encode gzip");
        let walk2 = CsrGraph::from_bytes(&gz).expect("decode roundtrip");
        assert_eq!(walk.node_count, walk2.node_count);
        assert_eq!(walk.edge_count, walk2.edge_count);
        assert_eq!(walk.lon_e5[0], walk2.lon_e5[0]);

        // Stary Rynek 15 min walk
        let t0 = Instant::now();
        let res = compute_reach(&walk, &pois, 18.00028, 53.12195, 900.0, 250.0).expect("route");
        let dt_ms = t0.elapsed().as_secs_f64() * 1000.0;
        assert!(res.edge_from_lon.len() > 2000);
        assert!(res.total_reached_m > 30_000.0);
        assert!(res.pois.len() > 100);
        assert!(dt_ms < 50.0, "expected fast walk reach, got {dt_ms:.2} ms");

        // Verify zero duplicate entity_ids (multi-entrance park deduplication!)
        let mut seen = rustc_hash::FxHashSet::default();
        for p in &res.pois {
            assert!(seen.insert(p.entity_id), "duplicate entity_id {}", p.entity_id);
        }

        // Batch score 6 Bydgoszcz presets in parallel
        let presets = vec![
            (18.00028, 53.12195),
            (17.99645, 53.12232),
            (17.99042, 53.13372),
            (18.04670, 53.12655),
            (18.00762, 53.11464),
            (18.17451, 53.14942),
        ];
        let batch = score_points_batch(&walk, &pois, &presets, 900.0, 250.0, None).expect("batch");
        assert_eq!(batch.num_origins, 6);
        assert!(batch.snapped.iter().all(|&s| s));
        assert!(batch.reached_km[0] > 30.0);
        assert!(batch.categories_reached[0] >= 7);

        // OD matrix among presets
        let od = travel_time_matrix(&bike, &presets, &presets, 900.0, 250.0).expect("od");
        assert!(od.origin_idx.len() >= 6);
        // Stary Rynek <-> Wyspa Młyńska is reachable within 3 minutes by bike
        let pair_t = od
            .origin_idx
            .iter()
            .zip(&od.dest_idx)
            .zip(&od.travel_time_s)
            .find(|&((&o, &d), _)| o == 0 && d == 1)
            .map(|(_, &t)| t)
            .expect("Stary Rynek -> Wyspa Młyńska reachable");
        assert!(pair_t < 180.0);
    }

    #[test]
    fn builds_custom_edges_scenario_and_attaches_custom_pois() {
        // Two disconnected streets separated by a gap, then connected by adding a footbridge
        let base_edges = vec![
            EdgePolylineInput {
                coords: vec![(18.000, 53.120), (18.002, 53.120)],
                speed_mps: WALK_SPEED_MPS,
                allow_fwd: true,
                allow_bwd: true,
                road_class: 1,
            },
            EdgePolylineInput {
                coords: vec![(18.002, 53.120), (18.002, 53.122)],
                speed_mps: WALK_SPEED_MPS,
                allow_fwd: true,
                allow_bwd: true,
                road_class: 1,
            },
            EdgePolylineInput {
                coords: vec![(18.002, 53.122), (18.005, 53.122)],
                speed_mps: WALK_SPEED_MPS,
                allow_fwd: true,
                allow_bwd: true,
                road_class: 2,
            },
        ];
        let g = build_graph_from_polylines(&base_edges, TravelMode::Walk, false, 0.0).expect("build");
        let mut pois = PoiIndex::empty();
        // Two entrances of the SAME custom park (entity_group = 42)
        let added = pois.attach_custom(
            "school",
            &[
                (42, 18.002, 53.120, "SP 1 (gate A)".into()),
                (42, 18.005, 53.122, "SP 1 (gate B)".into()),
            ],
            Some(&g),
            None,
            100.0,
            false,
        );
        assert_eq!(added, 2);

        let res = compute_reach(&g, &pois, 18.000, 53.120, 900.0, 100.0).expect("reach");
        // Must count the 2-gate entity strictly ONCE at gate A's earlier arrival time
        assert_eq!(res.pois.len(), 1);
        assert_eq!(res.pois[0].name, "SP 1 (gate A)");
    }

    #[cfg(feature = "pbf")]
    #[test]
    fn parses_real_osm_pbf_into_graph_and_pois() {
        let pbf_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../apps/web/scripts/.cache/kujawsko-pomorskie-latest.osm.pbf");
        if !pbf_path.exists() {
            return;
        }
        // Small central Bydgoszcz bbox (~3x2 km) for fast CI/local PBF verification
        let bbox = [17.98, 53.115, 18.025, 53.135];
        let built = build_from_pbf(&pbf_path, bbox, true, true, true).expect("build from pbf");
        let walk = built.walk.expect("walk graph");
        let bike = built.bike.expect("bike graph");
        assert!(walk.node_count > 1000);
        assert!(bike.node_count > 500);
        assert!(built.pois.items.len() > 100);
        let res = compute_reach(&walk, &built.pois, 18.00028, 53.12195, 900.0, 250.0).expect("reach");
        assert!(res.pois.len() > 50);
    }
}
