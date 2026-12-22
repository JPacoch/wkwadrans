# Generated wrappers for extendr C entrypoints (src/rust/src/lib.rs)

wk_rs_from_wkwg_bytes <- function(walk_bytes, bike_bytes, pois_json_bytes) {
  .Call(wrap__wk_rs_from_wkwg_bytes, walk_bytes, bike_bytes, pois_json_bytes)
}

wk_rs_from_single_wkwg_bytes <- function(raw_bytes) {
  .Call(wrap__wk_rs_from_single_wkwg_bytes, raw_bytes)
}

wk_rs_from_pbf <- function(pbf_path, bbox, build_walk, build_bike, include_pois, n_threads) {
  .Call(wrap__wk_rs_from_pbf, pbf_path, bbox, build_walk, build_bike, include_pois, n_threads)
}

wk_rs_from_polylines <- function(
  edge_head,
  coord_lon,
  coord_lat,
  speed_mps,
  allow_fwd,
  allow_bwd,
  road_class,
  mode,
  prune_islands,
  simplify_tol_m
) {
  .Call(
    wrap__wk_rs_from_polylines,
    edge_head,
    coord_lon,
    coord_lat,
    speed_mps,
    allow_fwd,
    allow_bwd,
    road_class,
    mode,
    prune_islands,
    simplify_tol_m
  )
}

wk_rs_from_osm_raw <- function(
  way_head,
  way_node_id,
  way_node_lon,
  way_node_lat,
  way_walk_speed,
  way_bike_speed,
  way_bike_fwd,
  way_bike_bwd,
  way_class,
  poi_cat,
  poi_lon,
  poi_lat,
  poi_name,
  poi_kind_rank,
  poi_is_stop_pos,
  park_head,
  park_ring_lon,
  park_ring_lat,
  park_name,
  park_leisure,
  ent_lon,
  ent_lat,
  bbox,
  build_walk,
  build_bike,
  include_pois
) {
  .Call(
    wrap__wk_rs_from_osm_raw,
    way_head,
    way_node_id,
    way_node_lon,
    way_node_lat,
    way_walk_speed,
    way_bike_speed,
    way_bike_fwd,
    way_bike_bwd,
    way_class,
    poi_cat,
    poi_lon,
    poi_lat,
    poi_name,
    poi_kind_rank,
    poi_is_stop_pos,
    park_head,
    park_ring_lon,
    park_ring_lat,
    park_name,
    park_leisure,
    ent_lon,
    ent_lat,
    bbox,
    build_walk,
    build_bike,
    include_pois
  )
}

wk_rs_modes <- function(net) {
  .Call(wrap__wk_rs_modes, net)
}

wk_rs_bbox <- function(net) {
  .Call(wrap__wk_rs_bbox, net)
}

wk_rs_node_count <- function(net, mode) {
  .Call(wrap__wk_rs_node_count, net, mode)
}

wk_rs_edge_count <- function(net, mode) {
  .Call(wrap__wk_rs_edge_count, net, mode)
}

wk_rs_categories <- function(net) {
  .Call(wrap__wk_rs_categories, net)
}

wk_rs_poi_count <- function(net) {
  .Call(wrap__wk_rs_poi_count, net)
}

wk_rs_entity_count <- function(net) {
  .Call(wrap__wk_rs_entity_count, net)
}

wk_rs_to_wkwg_gzip_bytes <- function(net, mode) {
  .Call(wrap__wk_rs_to_wkwg_gzip_bytes, net, mode)
}

wk_rs_pois_to_json_bytes <- function(net) {
  .Call(wrap__wk_rs_pois_to_json_bytes, net)
}

wk_rs_attach_custom_pois <- function(
  net,
  category,
  entity_groups,
  lon,
  lat,
  names,
  max_snap_m,
  replace_category
) {
  .Call(
    wrap__wk_rs_attach_custom_pois,
    net,
    category,
    entity_groups,
    lon,
    lat,
    names,
    max_snap_m,
    replace_category
  )
}

wk_rs_reach <- function(net, lon, lat, mode, max_seconds, max_snap_m) {
  .Call(wrap__wk_rs_reach, net, lon, lat, mode, max_seconds, max_snap_m)
}

wk_rs_score_points <- function(net, lon, lat, mode, max_seconds, max_snap_m, categories, n_threads) {
  .Call(wrap__wk_rs_score_points, net, lon, lat, mode, max_seconds, max_snap_m, categories, n_threads)
}

wk_rs_travel_time_matrix <- function(
  net,
  orig_lon,
  orig_lat,
  dest_lon,
  dest_lat,
  mode,
  max_seconds,
  max_snap_m,
  n_threads
) {
  .Call(
    wrap__wk_rs_travel_time_matrix,
    net,
    orig_lon,
    orig_lat,
    dest_lon,
    dest_lat,
    mode,
    max_seconds,
    max_snap_m,
    n_threads
  )
}

wk_rs_eval_walk_tags <- function(keys, vals) {
  .Call(wrap__wk_rs_eval_walk_tags, keys, vals)
}

wk_rs_eval_bike_tags <- function(keys, vals) {
  .Call(wrap__wk_rs_eval_bike_tags, keys, vals)
}

wk_rs_classify_poi_tags <- function(keys, vals) {
  .Call(wrap__wk_rs_classify_poi_tags, keys, vals)
}

wk_rs_road_class_of <- function(highway) {
  .Call(wrap__wk_rs_road_class_of, highway)
}
