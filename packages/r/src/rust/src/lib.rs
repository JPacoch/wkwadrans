use std::collections::HashMap;

use extendr_api::prelude::*;
use extendr_api::Result;
use wkwadrans_core::{
    build_from_pbf, build_graph_from_polylines, build_graph_from_ways, build_pois_from_raw,
    classify_poi_tags, compute_reach, eval_bike_tags, eval_walk_tags, road_class_of,
    score_points_batch, travel_time_matrix, CoreError, CsrGraph, EdgePolylineInput,
    LocalProjection, PoiIndex, RawParkRing, RawPointPoi, RawWay, TravelMode,
};

fn core_err(err: CoreError) -> Error {
    Error::Other(err.to_string())
}

fn union_bbox(walk: Option<&CsrGraph>, bike: Option<&CsrGraph>) -> [f64; 4] {
    match (walk, bike) {
        (Some(w), Some(b)) => [
            w.bbox[0].min(b.bbox[0]),
            w.bbox[1].min(b.bbox[1]),
            w.bbox[2].max(b.bbox[2]),
            w.bbox[3].max(b.bbox[3]),
        ],
        (Some(w), None) => w.bbox,
        (None, Some(b)) => b.bbox,
        (None, None) => [0.0; 4],
    }
}

pub struct RNetwork {
    walk: Option<CsrGraph>,
    bike: Option<CsrGraph>,
    pois: PoiIndex,
    bbox: [f64; 4],
}

impl RNetwork {
    fn graph_for(&self, mode: TravelMode) -> std::result::Result<&CsrGraph, CoreError> {
        match mode {
            TravelMode::Walk => self
                .walk
                .as_ref()
                .ok_or_else(|| CoreError::ModeNotLoaded("walk".into())),
            TravelMode::Bike => self
                .bike
                .as_ref()
                .ok_or_else(|| CoreError::ModeNotLoaded("bike".into())),
        }
    }
}

fn run_with_threads<T: Send, F: FnOnce() -> T + Send>(n_threads: i32, f: F) -> Result<T> {
    if n_threads <= 0 {
        return Ok(f());
    }
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(n_threads as usize)
        .build()
        .map_err(|e| Error::Other(format!("failed to create rayon thread pool: {e}")))?;
    Ok(pool.install(f))
}

#[extendr]
fn wk_rs_from_wkwg_bytes(
    walk_bytes: Nullable<Raw>,
    bike_bytes: Nullable<Raw>,
    pois_json_bytes: Nullable<Raw>,
) -> Result<ExternalPtr<RNetwork>> {
    let walk = match walk_bytes {
        Nullable::NotNull(raw) => Some(CsrGraph::from_bytes(raw.as_slice()).map_err(core_err)?),
        Nullable::Null => None,
    };
    let bike = match bike_bytes {
        Nullable::NotNull(raw) => Some(CsrGraph::from_bytes(raw.as_slice()).map_err(core_err)?),
        Nullable::Null => None,
    };
    if walk.is_none() && bike.is_none() {
        return Err(Error::Other(
            "at least one of walk_bytes or bike_bytes must be provided".into(),
        ));
    }
    let wn = walk.as_ref().map_or(0, |g| g.node_count);
    let bn = bike.as_ref().map_or(0, |g| g.node_count);
    let pois = match pois_json_bytes {
        Nullable::NotNull(raw) => {
            PoiIndex::from_json_bytes(raw.as_slice(), wn, bn).map_err(core_err)?
        }
        Nullable::Null => PoiIndex::empty(),
    };
    let bbox = union_bbox(walk.as_ref(), bike.as_ref());
    Ok(ExternalPtr::new(RNetwork {
        walk,
        bike,
        pois,
        bbox,
    }))
}

#[extendr]
fn wk_rs_from_single_wkwg_bytes(raw_bytes: Raw) -> Result<ExternalPtr<RNetwork>> {
    let g = CsrGraph::from_bytes(raw_bytes.as_slice()).map_err(core_err)?;
    let bbox = g.bbox;
    let (walk, bike) = match g.mode {
        TravelMode::Walk => (Some(g), None),
        TravelMode::Bike => (None, Some(g)),
    };
    Ok(ExternalPtr::new(RNetwork {
        walk,
        bike,
        pois: PoiIndex::empty(),
        bbox,
    }))
}

#[extendr]
fn wk_rs_from_pbf(
    pbf_path: &str,
    bbox: &[f64],
    build_walk: bool,
    build_bike: bool,
    include_pois: bool,
    n_threads: i32,
) -> Result<ExternalPtr<RNetwork>> {
    if bbox.len() != 4 {
        return Err(Error::Other(
            "bbox must be a numeric vector of length 4: c(west, south, east, north)".into(),
        ));
    }
    let bb = [bbox[0], bbox[1], bbox[2], bbox[3]];
    let path = pbf_path.to_string();
    let built = run_with_threads(n_threads, move || {
        build_from_pbf(path, bb, build_walk, build_bike, include_pois)
    })?
    .map_err(core_err)?;

    Ok(ExternalPtr::new(RNetwork {
        walk: built.walk,
        bike: built.bike,
        pois: built.pois,
        bbox: built.bbox,
    }))
}

#[extendr]
#[allow(clippy::too_many_arguments)]
fn wk_rs_from_polylines(
    edge_head: &[i32],
    coord_lon: &[f64],
    coord_lat: &[f64],
    speed_mps: &[f64],
    allow_fwd: Logicals,
    allow_bwd: Logicals,
    road_class: &[i32],
    mode: &str,
    prune_islands: bool,
    simplify_tol_m: f64,
) -> Result<ExternalPtr<RNetwork>> {
    let travel_mode = TravelMode::parse(mode).map_err(core_err)?;
    if edge_head.len() < 2 {
        return Err(Error::Other("no polylines provided".into()));
    }
    if coord_lon.len() != coord_lat.len() {
        return Err(Error::Other("coord_lon and coord_lat length mismatch".into()));
    }
    let n_edges = edge_head.len() - 1;
    if speed_mps.len() != n_edges
        || allow_fwd.len() != n_edges
        || allow_bwd.len() != n_edges
        || road_class.len() != n_edges
    {
        return Err(Error::Other("edge attribute vector length mismatch".into()));
    }

    let mut inputs = Vec::with_capacity(n_edges);
    for i in 0..n_edges {
        let s = edge_head[i].max(0) as usize;
        let e = (edge_head[i + 1].max(0) as usize).min(coord_lon.len());
        if e <= s + 1 {
            continue;
        }
        let mut coords = Vec::with_capacity(e - s);
        for k in s..e {
            coords.push((coord_lon[k], coord_lat[k]));
        }
        inputs.push(EdgePolylineInput {
            coords,
            speed_mps: speed_mps[i],
            allow_fwd: allow_fwd[i].is_true(),
            allow_bwd: allow_bwd[i].is_true(),
            road_class: road_class[i].clamp(0, 3) as u8,
        });
    }

    let graph = build_graph_from_polylines(&inputs, travel_mode, prune_islands, simplify_tol_m)
        .map_err(core_err)?;
    let bbox = graph.bbox;
    let (walk, bike) = match travel_mode {
        TravelMode::Walk => (Some(graph), None),
        TravelMode::Bike => (None, Some(graph)),
    };
    Ok(ExternalPtr::new(RNetwork {
        walk,
        bike,
        pois: PoiIndex::empty(),
        bbox,
    }))
}

#[extendr]
#[allow(clippy::too_many_arguments)]
fn wk_rs_from_osm_raw(
    way_head: &[i32],
    way_node_id: &[f64],
    way_node_lon: &[f64],
    way_node_lat: &[f64],
    way_walk_speed: &[f64],
    way_bike_speed: &[f64],
    way_bike_fwd: Logicals,
    way_bike_bwd: Logicals,
    way_class: &[i32],
    poi_cat: Strings,
    poi_lon: &[f64],
    poi_lat: &[f64],
    poi_name: Strings,
    poi_kind_rank: &[i32],
    poi_is_stop_pos: Logicals,
    park_head: &[i32],
    park_ring_lon: &[f64],
    park_ring_lat: &[f64],
    park_name: Strings,
    park_leisure: Strings,
    ent_lon: &[f64],
    ent_lat: &[f64],
    bbox: &[f64],
    build_walk: bool,
    build_bike: bool,
    include_pois: bool,
) -> Result<ExternalPtr<RNetwork>> {
    if bbox.len() != 4 {
        return Err(Error::Other("bbox must have length 4".into()));
    }
    let bb = [bbox[0], bbox[1], bbox[2], bbox[3]];

    let n_ways = way_head.len().saturating_sub(1);
    let mut raw_ways = Vec::with_capacity(n_ways);
    for i in 0..n_ways {
        let s = way_head[i].max(0) as usize;
        let e = (way_head[i + 1].max(0) as usize).min(way_node_lon.len());
        if e <= s + 1 {
            continue;
        }
        let mut nodes = Vec::with_capacity(e - s);
        for k in s..e {
            nodes.push((way_node_id[k] as i64, way_node_lon[k], way_node_lat[k]));
        }
        let ws = if way_walk_speed[i].is_finite() && way_walk_speed[i] > 0.0 {
            Some(way_walk_speed[i])
        } else {
            None
        };
        let bi = if way_bike_speed[i].is_finite() && way_bike_speed[i] > 0.0 {
            Some((
                way_bike_speed[i],
                way_bike_fwd[i].is_true(),
                way_bike_bwd[i].is_true(),
            ))
        } else {
            None
        };
        raw_ways.push(RawWay {
            nodes,
            walk_speed: ws,
            bike_info: bi,
            road_class: way_class[i].clamp(0, 3) as u8,
        });
    }

    let proj = LocalProjection::from_bbox(bb);
    let walk = if build_walk {
        Some(
            build_graph_from_ways(&raw_ways, TravelMode::Walk, &proj, 2.5, 85.0, true)
                .map_err(core_err)?,
        )
    } else {
        None
    };
    let bike = if build_bike {
        Some(
            build_graph_from_ways(&raw_ways, TravelMode::Bike, &proj, 2.5, 85.0, true)
                .map_err(core_err)?,
        )
    } else {
        None
    };

    let pois = if include_pois {
        let mut raw_pts = Vec::with_capacity(poi_lon.len());
        for i in 0..poi_lon.len() {
            raw_pts.push(RawPointPoi {
                cat: poi_cat[i].as_ref().to_string(),
                lon: poi_lon[i],
                lat: poi_lat[i],
                name: poi_name[i].as_ref().to_string(),
                kind_rank: poi_kind_rank[i].clamp(0, 3) as u8,
                is_stop_pos: poi_is_stop_pos[i].is_true(),
            });
        }
        let n_parks = park_head.len().saturating_sub(1);
        let mut raw_parks = Vec::with_capacity(n_parks);
        for i in 0..n_parks {
            let s = park_head[i].max(0) as usize;
            let e = (park_head[i + 1].max(0) as usize).min(park_ring_lon.len());
            if e <= s + 2 {
                continue;
            }
            let mut ring = Vec::with_capacity(e - s);
            for k in s..e {
                ring.push((park_ring_lon[k], park_ring_lat[k]));
            }
            raw_parks.push(RawParkRing {
                name: park_name[i].as_ref().to_string(),
                leisure: park_leisure[i].as_ref().to_string(),
                ring,
            });
        }
        let entrances: Vec<(f64, f64)> = ent_lon
            .iter()
            .zip(ent_lat.iter())
            .map(|(&lo, &la)| (lo, la))
            .collect();
        build_pois_from_raw(raw_pts, raw_parks, &entrances, walk.as_ref(), bike.as_ref(), bb, &proj)
    } else {
        PoiIndex::empty()
    };

    Ok(ExternalPtr::new(RNetwork {
        walk,
        bike,
        pois,
        bbox: bb,
    }))
}

#[extendr]
fn wk_rs_modes(net: ExternalPtr<RNetwork>) -> Vec<String> {
    let mut out = Vec::new();
    if net.walk.is_some() {
        out.push("walk".to_string());
    }
    if net.bike.is_some() {
        out.push("bike".to_string());
    }
    out
}

#[extendr]
fn wk_rs_bbox(net: ExternalPtr<RNetwork>) -> Vec<f64> {
    net.bbox.to_vec()
}

#[extendr]
fn wk_rs_node_count(net: ExternalPtr<RNetwork>, mode: &str) -> Result<i32> {
    let m = TravelMode::parse(mode).map_err(core_err)?;
    Ok(net.graph_for(m).map_err(core_err)?.node_count as i32)
}

#[extendr]
fn wk_rs_edge_count(net: ExternalPtr<RNetwork>, mode: &str) -> Result<i32> {
    let m = TravelMode::parse(mode).map_err(core_err)?;
    Ok(net.graph_for(m).map_err(core_err)?.edge_count as i32)
}

#[extendr]
fn wk_rs_categories(net: ExternalPtr<RNetwork>) -> Vec<String> {
    net.pois.categories.clone()
}

#[extendr]
fn wk_rs_poi_count(net: ExternalPtr<RNetwork>) -> i32 {
    net.pois.items.len() as i32
}

#[extendr]
fn wk_rs_entity_count(net: ExternalPtr<RNetwork>) -> i32 {
    net.pois.entity_count as i32
}

#[extendr]
fn wk_rs_to_wkwg_gzip_bytes(net: ExternalPtr<RNetwork>, mode: &str) -> Result<Raw> {
    let m = TravelMode::parse(mode).map_err(core_err)?;
    let g = net.graph_for(m).map_err(core_err)?;
    let bytes = g.to_wkwg_gzip_bytes().map_err(core_err)?;
    Ok(Raw::from_bytes(&bytes))
}

#[extendr]
fn wk_rs_pois_to_json_bytes(net: ExternalPtr<RNetwork>) -> Result<Raw> {
    let bytes = net.pois.to_json_bytes().map_err(core_err)?;
    Ok(Raw::from_bytes(&bytes))
}

#[extendr]
#[allow(clippy::too_many_arguments)]
fn wk_rs_attach_custom_pois(
    mut net: ExternalPtr<RNetwork>,
    category: &str,
    entity_groups: &[i32],
    lon: &[f64],
    lat: &[f64],
    names: Strings,
    max_snap_m: f64,
    replace_category: bool,
) -> Result<i32> {
    let n = entity_groups.len();
    if lon.len() != n || lat.len() != n || names.len() != n {
        return Err(Error::Other(
            "entity_groups, lon, lat, and names must have equal lengths".into(),
        ));
    }
    let mut entries = Vec::with_capacity(n);
    for i in 0..n {
        let name = if names[i].is_na() {
            String::new()
        } else {
            names[i].as_ref().to_string()
        };
        entries.push((entity_groups[i].max(0) as u32, lon[i], lat[i], name));
    }
    let inner = &mut *net;
    let added = inner.pois.attach_custom(
        category,
        &entries,
        inner.walk.as_ref(),
        inner.bike.as_ref(),
        max_snap_m,
        replace_category,
    );
    Ok(added as i32)
}

#[extendr]
fn wk_rs_reach(
    net: ExternalPtr<RNetwork>,
    lon: f64,
    lat: f64,
    mode: &str,
    max_seconds: f64,
    max_snap_m: f64,
) -> Result<List> {
    let m = TravelMode::parse(mode).map_err(core_err)?;
    let g = net.graph_for(m).map_err(core_err)?;
    let res = compute_reach(g, &net.pois, lon, lat, max_seconds as f32, max_snap_m)
        .map_err(core_err)?;

    let t_start: Vec<f64> = res.edge_t_start.iter().map(|&v| v as f64).collect();
    let t_end: Vec<f64> = res.edge_t_end.iter().map(|&v| v as f64).collect();
    let edge_class: Vec<i32> = res.edge_class.iter().map(|&v| v as i32).collect();
    let edge_len: Vec<f64> = res.edge_length_m.iter().map(|&v| v as f64).collect();

    let n_pois = res.pois.len();
    let mut p_eid = Vec::with_capacity(n_pois);
    let mut p_cat = Vec::with_capacity(n_pois);
    let mut p_lon = Vec::with_capacity(n_pois);
    let mut p_lat = Vec::with_capacity(n_pois);
    let mut p_t = Vec::with_capacity(n_pois);
    let mut p_name = Vec::with_capacity(n_pois);
    for p in res.pois {
        p_eid.push(p.entity_id as i32);
        let cname = net
            .pois
            .categories
            .get(p.cat_idx as usize)
            .cloned()
            .unwrap_or_else(|| "unknown".to_string());
        p_cat.push(cname);
        p_lon.push(p.lon);
        p_lat.push(p.lat);
        p_t.push(p.travel_time_s as f64);
        p_name.push(p.name);
    }

    let cat_counts: Vec<i32> = res.category_counts.iter().map(|&c| c as i32).collect();

    Ok(list!(
        mode = res.mode.as_str(),
        start_lon = res.start_lon,
        start_lat = res.start_lat,
        snapped_lon = res.snapped_lon,
        snapped_lat = res.snapped_lat,
        snap_distance_m = res.snap_distance_m as f64,
        max_seconds = res.max_seconds as f64,
        total_reached_m = res.total_reached_m,
        edge_from_lon = res.edge_from_lon,
        edge_from_lat = res.edge_from_lat,
        edge_to_lon = res.edge_to_lon,
        edge_to_lat = res.edge_to_lat,
        edge_t_start = t_start,
        edge_t_end = t_end,
        edge_class = edge_class,
        edge_length_m = edge_len,
        poi_entity_id = p_eid,
        poi_category = p_cat,
        poi_lon = p_lon,
        poi_lat = p_lat,
        poi_travel_time_s = p_t,
        poi_name = p_name,
        categories = net.pois.categories.clone(),
        category_counts = cat_counts
    ))
}

#[extendr]
#[allow(clippy::too_many_arguments)]
fn wk_rs_score_points(
    net: ExternalPtr<RNetwork>,
    lon: &[f64],
    lat: &[f64],
    mode: &str,
    max_seconds: f64,
    max_snap_m: f64,
    categories: Nullable<Strings>,
    n_threads: i32,
) -> Result<List> {
    if lon.len() != lat.len() {
        return Err(Error::Other("lon and lat must have equal lengths".into()));
    }
    let m = TravelMode::parse(mode).map_err(core_err)?;
    let g = net.graph_for(m).map_err(core_err)?;
    let origins: Vec<(f64, f64)> = lon
        .iter()
        .zip(lat.iter())
        .map(|(&lo, &la)| (lo, la))
        .collect();

    let cat_filter: Option<Vec<u16>> = match categories {
        Nullable::NotNull(s) => {
            let mut idxs = Vec::with_capacity(s.len());
            for item in s.iter() {
                let name: &str = item.as_ref();
                let idx = net
                    .pois
                    .category_index(name)
                    .ok_or_else(|| Error::Other(format!("unknown POI category '{name}'")))?;
                idxs.push(idx);
            }
            Some(idxs)
        }
        Nullable::Null => None,
    };

    let pois = &net.pois;
    let res = run_with_threads(n_threads, || {
        score_points_batch(
            g,
            pois,
            &origins,
            max_seconds as f32,
            max_snap_m,
            cat_filter.as_deref(),
        )
    })?
    .map_err(core_err)?;

    let snap_m: Vec<f64> = res.snap_distance_m.iter().map(|&v| v as f64).collect();
    let reached_km: Vec<f64> = res.reached_km.iter().map(|&v| v as f64).collect();
    let counts: Vec<i32> = res.counts.iter().map(|&v| v as i32).collect();
    let nearest_s: Vec<f64> = res.nearest_s.iter().map(|&v| v as f64).collect();
    let cats_reached: Vec<i32> = res.categories_reached.iter().map(|&v| v as i32).collect();

    Ok(list!(
        num_origins = res.num_origins as i32,
        categories = res.categories,
        snapped = res.snapped,
        snap_distance_m = snap_m,
        reached_km = reached_km,
        counts = counts,
        nearest_s = nearest_s,
        categories_reached = cats_reached
    ))
}

#[extendr]
#[allow(clippy::too_many_arguments)]
fn wk_rs_travel_time_matrix(
    net: ExternalPtr<RNetwork>,
    orig_lon: &[f64],
    orig_lat: &[f64],
    dest_lon: &[f64],
    dest_lat: &[f64],
    mode: &str,
    max_seconds: f64,
    max_snap_m: f64,
    n_threads: i32,
) -> Result<List> {
    if orig_lon.len() != orig_lat.len() || dest_lon.len() != dest_lat.len() {
        return Err(Error::Other("coordinate vector lengths must match".into()));
    }
    let m = TravelMode::parse(mode).map_err(core_err)?;
    let g = net.graph_for(m).map_err(core_err)?;
    let origins: Vec<(f64, f64)> = orig_lon
        .iter()
        .zip(orig_lat.iter())
        .map(|(&lo, &la)| (lo, la))
        .collect();
    let dests: Vec<(f64, f64)> = dest_lon
        .iter()
        .zip(dest_lat.iter())
        .map(|(&lo, &la)| (lo, la))
        .collect();

    let res = run_with_threads(n_threads, || {
        travel_time_matrix(g, &origins, &dests, max_seconds as f32, max_snap_m)
    })?
    .map_err(core_err)?;

    // Convert 0-based Rust indices to 1-based R indices
    let o_idx: Vec<i32> = res.origin_idx.iter().map(|&i| (i as i32) + 1).collect();
    let d_idx: Vec<i32> = res.dest_idx.iter().map(|&i| (i as i32) + 1).collect();
    let t_s: Vec<f64> = res.travel_time_s.iter().map(|&v| v as f64).collect();

    Ok(list!(
        origin_idx = o_idx,
        dest_idx = d_idx,
        travel_time_s = t_s
    ))
}

fn strings_to_map(keys: &Strings, vals: &Strings) -> HashMap<String, String> {
    let n = keys.len().min(vals.len());
    let mut map = HashMap::with_capacity(n);
    for i in 0..n {
        if !keys[i].is_na() && !vals[i].is_na() {
            map.insert(keys[i].as_ref().to_string(), vals[i].as_ref().to_string());
        }
    }
    map
}

#[extendr]
fn wk_rs_eval_walk_tags(keys: Strings, vals: Strings) -> Nullable<f64> {
    let map = strings_to_map(&keys, &vals);
    match eval_walk_tags(|k| map.get(k).map(String::as_str)) {
        Some(spd) => Nullable::NotNull(spd),
        None => Nullable::Null,
    }
}

#[extendr]
fn wk_rs_eval_bike_tags(keys: Strings, vals: Strings) -> Nullable<List> {
    let map = strings_to_map(&keys, &vals);
    match eval_bike_tags(|k| map.get(k).map(String::as_str)) {
        Some((spd, fwd, bwd)) => Nullable::NotNull(list!(speed = spd, fwd = fwd, bwd = bwd)),
        None => Nullable::Null,
    }
}

#[extendr]
fn wk_rs_classify_poi_tags(keys: Strings, vals: Strings) -> Nullable<String> {
    let map = strings_to_map(&keys, &vals);
    match classify_poi_tags(|k| map.get(k).map(String::as_str)) {
        Some(cat) => Nullable::NotNull(cat.to_string()),
        None => Nullable::Null,
    }
}

#[extendr]
fn wk_rs_road_class_of(highway: &str) -> i32 {
    road_class_of(highway) as i32
}

extendr_module! {
    mod wkwadrans;
    fn wk_rs_from_wkwg_bytes;
    fn wk_rs_from_single_wkwg_bytes;
    fn wk_rs_from_pbf;
    fn wk_rs_from_polylines;
    fn wk_rs_from_osm_raw;
    fn wk_rs_modes;
    fn wk_rs_bbox;
    fn wk_rs_node_count;
    fn wk_rs_edge_count;
    fn wk_rs_categories;
    fn wk_rs_poi_count;
    fn wk_rs_entity_count;
    fn wk_rs_to_wkwg_gzip_bytes;
    fn wk_rs_pois_to_json_bytes;
    fn wk_rs_attach_custom_pois;
    fn wk_rs_reach;
    fn wk_rs_score_points;
    fn wk_rs_travel_time_matrix;
    fn wk_rs_eval_walk_tags;
    fn wk_rs_eval_bike_tags;
    fn wk_rs_classify_poi_tags;
    fn wk_rs_road_class_of;
}
