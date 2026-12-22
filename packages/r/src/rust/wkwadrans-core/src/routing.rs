use std::cmp::Ordering;
use std::collections::BinaryHeap;

use rayon::prelude::*;

use crate::error::CoreError;
use crate::graph::{CsrGraph, TravelMode};
use crate::pois::PoiIndex;

#[derive(Copy, Clone)]
struct HeapState {
    dist: f32,
    node: u32,
}

impl PartialEq for HeapState {
    fn eq(&self, other: &Self) -> bool {
        self.dist.to_bits() == other.dist.to_bits() && self.node == other.node
    }
}
impl Eq for HeapState {}

impl PartialOrd for HeapState {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for HeapState {
    fn cmp(&self, other: &Self) -> Ordering {
        // Min-heap ordering: smaller dist has higher priority
        other
            .dist
            .total_cmp(&self.dist)
            .then_with(|| other.node.cmp(&self.node))
    }
}

/// Reusable per-thread scratchpad enabling O(1) state resets between Dijkstra runs.
pub struct DijkstraScratch {
    dist: Vec<f32>,
    seen_stamp: Vec<u32>,
    stamp: u32,
    settled: Vec<u32>,
    heap: BinaryHeap<HeapState>,
    entity_best: Vec<f32>,
    entity_poi: Vec<u32>,
    entity_stamp: Vec<u32>,
    entity_gen: u32,
    touched_entities: Vec<u32>,
}

impl DijkstraScratch {
    pub fn new(node_count: usize, entity_count: usize) -> Self {
        Self {
            dist: vec![f32::INFINITY; node_count],
            seen_stamp: vec![0u32; node_count],
            stamp: 0,
            settled: Vec::with_capacity(8192),
            heap: BinaryHeap::with_capacity(4096),
            entity_best: vec![f32::INFINITY; entity_count],
            entity_poi: vec![0u32; entity_count],
            entity_stamp: vec![0u32; entity_count],
            entity_gen: 0,
            touched_entities: Vec::with_capacity(512),
        }
    }

    #[inline]
    fn ensure_capacity(&mut self, node_count: usize, entity_count: usize) {
        if self.dist.len() < node_count {
            self.dist.resize(node_count, f32::INFINITY);
            self.seen_stamp.resize(node_count, 0);
        }
        if self.entity_best.len() < entity_count {
            self.entity_best.resize(entity_count, f32::INFINITY);
            self.entity_poi.resize(entity_count, 0);
            self.entity_stamp.resize(entity_count, 0);
        }
    }

    #[inline]
    fn next_stamp(&mut self) -> u32 {
        self.stamp = self.stamp.wrapping_add(1);
        if self.stamp == 0 {
            self.seen_stamp.fill(0);
            self.stamp = 1;
        }
        self.stamp
    }

    #[inline]
    fn next_entity_gen(&mut self) -> u32 {
        self.entity_gen = self.entity_gen.wrapping_add(1);
        if self.entity_gen == 0 {
            self.entity_stamp.fill(0);
            self.entity_gen = 1;
        }
        self.entity_gen
    }

    /// Run single-source Dijkstra bounded by `max_seconds`.
    /// Populates `self.settled` with all nodes having `dist <= max_seconds`.
    fn run_dijkstra(&mut self, graph: &CsrGraph, start_node: u32, max_seconds: f32) -> u32 {
        self.ensure_capacity(graph.node_count, 0);
        let stamp = self.next_stamp();
        self.settled.clear();
        self.heap.clear();

        let s = start_node as usize;
        self.seen_stamp[s] = stamp;
        self.dist[s] = 0.0;
        self.heap.push(HeapState {
            dist: 0.0,
            node: start_node,
        });

        while let Some(HeapState { dist: d, node: u }) = self.heap.pop() {
            let uu = u as usize;
            if d > self.dist[uu] {
                continue;
            }
            if d > max_seconds {
                break;
            }
            self.settled.push(u);

            let e_start = graph.head[uu] as usize;
            let e_end = graph.head[uu + 1] as usize;
            for e in e_start..e_end {
                let v = graph.to[e] as usize;
                let nd = d + (graph.time_deci[e] as f32) * 0.1;
                if nd > max_seconds {
                    continue;
                }
                let prev = if self.seen_stamp[v] == stamp {
                    self.dist[v]
                } else {
                    f32::INFINITY
                };
                if nd < prev {
                    self.seen_stamp[v] = stamp;
                    self.dist[v] = nd;
                    self.heap.push(HeapState {
                        dist: nd,
                        node: v as u32,
                    });
                }
            }
        }
        stamp
    }

    /// Collect deduplicated POIs reachable from `self.settled` within `max_seconds`.
    fn collect_pois(&mut self, pois: &PoiIndex, mode: TravelMode, max_seconds: f32) -> u32 {
        self.ensure_capacity(0, pois.entity_count as usize);
        let egen = self.next_entity_gen();
        self.touched_entities.clear();
        let lookup = pois.lookup(mode);

        for &u in &self.settled {
            let du = self.dist[u as usize];
            for &poi_idx in lookup.slice(u as usize) {
                let it = &pois.items[poi_idx as usize];
                let snap_s = match mode {
                    TravelMode::Walk => it.walk_snap_s,
                    TravelMode::Bike => it.bike_snap_s,
                };
                if snap_s < 0.0 {
                    continue;
                }
                let t_hit = du + snap_s;
                if t_hit > max_seconds {
                    continue;
                }
                let eid = it.entity_id as usize;
                if self.entity_stamp[eid] != egen {
                    self.entity_stamp[eid] = egen;
                    self.entity_best[eid] = t_hit;
                    self.entity_poi[eid] = poi_idx;
                    self.touched_entities.push(it.entity_id);
                } else if t_hit < self.entity_best[eid] {
                    self.entity_best[eid] = t_hit;
                    self.entity_poi[eid] = poi_idx;
                }
            }
        }
        egen
    }
}

#[derive(Debug, Clone)]
pub struct ReachedPoi {
    pub poi_index: u32,
    pub entity_id: u32,
    pub cat_idx: u16,
    pub lon: f64,
    pub lat: f64,
    pub travel_time_s: f32,
    pub name: String,
}

#[derive(Debug, Clone)]
pub struct ReachResult {
    pub mode: TravelMode,
    pub start_lon: f64,
    pub start_lat: f64,
    pub snapped_lon: f64,
    pub snapped_lat: f64,
    pub snap_distance_m: f32,
    pub max_seconds: f32,
    pub total_reached_m: f64,
    pub edge_from_lon: Vec<f64>,
    pub edge_from_lat: Vec<f64>,
    pub edge_to_lon: Vec<f64>,
    pub edge_to_lat: Vec<f64>,
    pub edge_t_start: Vec<f32>,
    pub edge_t_end: Vec<f32>,
    pub edge_class: Vec<u8>,
    pub edge_length_m: Vec<f32>,
    pub pois: Vec<ReachedPoi>,
    pub category_counts: Vec<u32>,
}

/// Compute single-origin reach along the street network, including partial frontier
/// edges clipped cleanly at `max_seconds` and entity-deduplicated POIs.
pub fn compute_reach(
    graph: &CsrGraph,
    pois: &PoiIndex,
    lon: f64,
    lat: f64,
    max_seconds: f32,
    max_snap_m: f64,
) -> Result<ReachResult, CoreError> {
    if !lon.is_finite() || !lat.is_finite() || max_seconds <= 0.0 {
        return Err(CoreError::InvalidInput(
            "lon/lat must be finite and max_seconds must be > 0".into(),
        ));
    }

    let (start_node, snap_distance_m) = match graph.snap(lon, lat, max_snap_m) {
        Some(res) => res,
        None => {
            // Find actual distance up to 50 km for a helpful error message
            let actual = graph
                .snap(lon, lat, 50_000.0)
                .map_or(f64::INFINITY, |(_, d)| d as f64);
            return Err(CoreError::TooFarFromNetwork {
                lon,
                lat,
                distance_m: actual,
                max_m: max_snap_m,
            });
        }
    };

    let mut scratch = DijkstraScratch::new(graph.node_count, pois.entity_count as usize);
    let stamp = scratch.run_dijkstra(graph, start_node, max_seconds);

    let est_edges = scratch.settled.len() * 2;
    let mut edge_from_lon = Vec::with_capacity(est_edges);
    let mut edge_from_lat = Vec::with_capacity(est_edges);
    let mut edge_to_lon = Vec::with_capacity(est_edges);
    let mut edge_to_lat = Vec::with_capacity(est_edges);
    let mut edge_t_start = Vec::with_capacity(est_edges);
    let mut edge_t_end = Vec::with_capacity(est_edges);
    let mut edge_class = Vec::with_capacity(est_edges);
    let mut edge_length_m = Vec::with_capacity(est_edges);
    let mut total_reached_m = 0.0f64;

    for &u_u32 in &scratch.settled {
        let u = u_u32 as usize;
        let du = scratch.dist[u];
        let e_start = graph.head[u] as usize;
        let e_end = graph.head[u + 1] as usize;
        let ulon = graph.node_lon(u);
        let ulat = graph.node_lat(u);

        for e in e_start..e_end {
            let v = graph.to[e] as usize;
            let dt = (graph.time_deci[e] as f32) * 0.1;
            let dv = if scratch.seen_stamp[v] == stamp {
                scratch.dist[v]
            } else {
                f32::INFINITY
            };

            // Deduplicate bidirectional streets: emit once from the earlier-reached endpoint
            if (graph.edge_flags[e] & 1) == 1 && (dv < du || (dv == du && v < u)) {
                continue;
            }

            let vlon = graph.node_lon(v);
            let vlat = graph.node_lat(v);
            let full_len = graph.edge_length_m(u, v);
            let t_end = du + dt;

            if t_end <= max_seconds {
                edge_from_lon.push(ulon);
                edge_from_lat.push(ulat);
                edge_to_lon.push(vlon);
                edge_to_lat.push(vlat);
                edge_t_start.push(du);
                edge_t_end.push(t_end);
                edge_class.push(graph.edge_class[e]);
                edge_length_m.push(full_len);
                total_reached_m += full_len as f64;
            } else if du < max_seconds && dt > 0.0 {
                // Clip partial frontier segment accurately at `max_seconds`
                let frac = ((max_seconds - du) / dt).clamp(0.0, 1.0) as f64;
                if frac > 1e-4 {
                    let clip_lon = ulon + (vlon - ulon) * frac;
                    let clip_lat = ulat + (vlat - ulat) * frac;
                    let clip_len = full_len * (frac as f32);
                    edge_from_lon.push(ulon);
                    edge_from_lat.push(ulat);
                    edge_to_lon.push(clip_lon);
                    edge_to_lat.push(clip_lat);
                    edge_t_start.push(du);
                    edge_t_end.push(max_seconds);
                    edge_class.push(graph.edge_class[e]);
                    edge_length_m.push(clip_len);
                    total_reached_m += clip_len as f64;
                }
            }
        }
    }

    scratch.collect_pois(pois, graph.mode, max_seconds);
    let mut category_counts = vec![0u32; pois.categories.len()];
    let mut reached_pois = Vec::with_capacity(scratch.touched_entities.len());
    for &eid in &scratch.touched_entities {
        let poi_idx = scratch.entity_poi[eid as usize];
        let t_hit = scratch.entity_best[eid as usize];
        let it = &pois.items[poi_idx as usize];
        if (it.cat_idx as usize) < category_counts.len() {
            category_counts[it.cat_idx as usize] += 1;
        }
        reached_pois.push(ReachedPoi {
            poi_index: poi_idx,
            entity_id: eid,
            cat_idx: it.cat_idx,
            lon: it.lon,
            lat: it.lat,
            travel_time_s: t_hit,
            name: it.name.clone(),
        });
    }
    reached_pois.sort_by(|a, b| a.travel_time_s.total_cmp(&b.travel_time_s));

    Ok(ReachResult {
        mode: graph.mode,
        start_lon: lon,
        start_lat: lat,
        snapped_lon: graph.node_lon(start_node as usize),
        snapped_lat: graph.node_lat(start_node as usize),
        snap_distance_m,
        max_seconds,
        total_reached_m,
        edge_from_lon,
        edge_from_lat,
        edge_to_lon,
        edge_to_lat,
        edge_t_start,
        edge_t_end,
        edge_class,
        edge_length_m,
        pois: reached_pois,
        category_counts,
    })
}

#[derive(Debug, Clone)]
pub struct BatchScoreResult {
    pub num_origins: usize,
    pub categories: Vec<String>,
    pub snapped: Vec<bool>,
    pub snap_distance_m: Vec<f32>,
    pub reached_km: Vec<f32>,
    /// Row-major `num_origins x num_categories`
    pub counts: Vec<u32>,
    /// Row-major `num_origins x num_categories` (`f32::NAN` when none reachable)
    pub nearest_s: Vec<f32>,
    pub categories_reached: Vec<u16>,
}

/// Parallel multi-origin accessibility scoring using Rayon with zero per-origin allocations.
pub fn score_points_batch(
    graph: &CsrGraph,
    pois: &PoiIndex,
    origins: &[(f64, f64)],
    max_seconds: f32,
    max_snap_m: f64,
    selected_categories: Option<&[u16]>,
) -> Result<BatchScoreResult, CoreError> {
    if max_seconds <= 0.0 {
        return Err(CoreError::InvalidInput("max_seconds must be > 0".into()));
    }

    let cat_indices: Vec<u16> = match selected_categories {
        Some(sel) if !sel.is_empty() => sel.to_vec(),
        _ => (0..pois.categories.len() as u16).collect(),
    };
    let num_cats = cat_indices.len();
    let mut cat_to_col = vec![u16::MAX; pois.categories.len()];
    let mut out_categories = Vec::with_capacity(num_cats);
    for (col, &ci) in cat_indices.iter().enumerate() {
        let ciu = ci as usize;
        if ciu >= pois.categories.len() {
            return Err(CoreError::InvalidInput(format!(
                "category index {ci} out of bounds"
            )));
        }
        cat_to_col[ciu] = col as u16;
        out_categories.push(pois.categories[ciu].clone());
    }

    struct RowOut {
        snapped: bool,
        snap_m: f32,
        reached_km: f32,
        counts: Vec<u32>,
        nearest_s: Vec<f32>,
        cats_reached: u16,
    }

    let rows: Vec<RowOut> = origins
        .par_iter()
        .map_init(
            || DijkstraScratch::new(graph.node_count, pois.entity_count as usize),
            |scratch, &(lon, lat)| {
                let mut counts = vec![0u32; num_cats];
                let mut nearest_s = vec![f32::NAN; num_cats];
                if !lon.is_finite() || !lat.is_finite() {
                    return RowOut {
                        snapped: false,
                        snap_m: f32::NAN,
                        reached_km: 0.0,
                        counts,
                        nearest_s,
                        cats_reached: 0,
                    };
                }
                let Some((start_node, snap_m)) = graph.snap(lon, lat, max_snap_m) else {
                    return RowOut {
                        snapped: false,
                        snap_m: f32::NAN,
                        reached_km: 0.0,
                        counts,
                        nearest_s,
                        cats_reached: 0,
                    };
                };

                let stamp = scratch.run_dijkstra(graph, start_node, max_seconds);

                // Reached street network length
                let mut reached_m = 0.0f64;
                for &u_u32 in &scratch.settled {
                    let u = u_u32 as usize;
                    let du = scratch.dist[u];
                    let e_start = graph.head[u] as usize;
                    let e_end = graph.head[u + 1] as usize;
                    for e in e_start..e_end {
                        let v = graph.to[e] as usize;
                        let dt = (graph.time_deci[e] as f32) * 0.1;
                        let dv = if scratch.seen_stamp[v] == stamp {
                            scratch.dist[v]
                        } else {
                            f32::INFINITY
                        };
                        if (graph.edge_flags[e] & 1) == 1 && (dv < du || (dv == du && v < u)) {
                            continue;
                        }
                        let len = graph.edge_length_m(u, v) as f64;
                        if du + dt <= max_seconds {
                            reached_m += len;
                        } else if du < max_seconds && dt > 0.0 {
                            reached_m += len * (((max_seconds - du) / dt).clamp(0.0, 1.0) as f64);
                        }
                    }
                }

                // Entity-deduplicated POIs
                scratch.collect_pois(pois, graph.mode, max_seconds);
                for &eid in &scratch.touched_entities {
                    let poi_idx = scratch.entity_poi[eid as usize];
                    let t_hit = scratch.entity_best[eid as usize];
                    let c = pois.items[poi_idx as usize].cat_idx as usize;
                    if c < cat_to_col.len() {
                        let col = cat_to_col[c];
                        if col != u16::MAX {
                            let col_u = col as usize;
                            counts[col_u] += 1;
                            if nearest_s[col_u].is_nan() || t_hit < nearest_s[col_u] {
                                nearest_s[col_u] = t_hit;
                            }
                        }
                    }
                }
                let cats_reached = counts.iter().filter(|&&c| c > 0).count() as u16;

                RowOut {
                    snapped: true,
                    snap_m,
                    reached_km: (reached_m * 0.001) as f32,
                    counts,
                    nearest_s,
                    cats_reached,
                }
            },
        )
        .collect();

    let n = origins.len();
    let mut snapped = Vec::with_capacity(n);
    let mut snap_distance_m = Vec::with_capacity(n);
    let mut reached_km = Vec::with_capacity(n);
    let mut counts = Vec::with_capacity(n * num_cats);
    let mut nearest_s = Vec::with_capacity(n * num_cats);
    let mut categories_reached = Vec::with_capacity(n);

    for r in rows {
        snapped.push(r.snapped);
        snap_distance_m.push(r.snap_m);
        reached_km.push(r.reached_km);
        counts.extend_from_slice(&r.counts);
        nearest_s.extend_from_slice(&r.nearest_s);
        categories_reached.push(r.cats_reached);
    }

    Ok(BatchScoreResult {
        num_origins: n,
        categories: out_categories,
        snapped,
        snap_distance_m,
        reached_km,
        counts,
        nearest_s,
        categories_reached,
    })
}

#[derive(Debug, Clone)]
pub struct OdMatrixResult {
    pub origin_idx: Vec<u32>,
    pub dest_idx: Vec<u32>,
    pub travel_time_s: Vec<f32>,
}

/// Parallel sparse Origin-Destination travel-time matrix capped at `max_seconds`.
pub fn travel_time_matrix(
    graph: &CsrGraph,
    origins: &[(f64, f64)],
    destinations: &[(f64, f64)],
    max_seconds: f32,
    max_snap_m: f64,
) -> Result<OdMatrixResult, CoreError> {
    if max_seconds <= 0.0 {
        return Err(CoreError::InvalidInput("max_seconds must be > 0".into()));
    }

    let speed = graph.mode.default_speed_mps();

    // Pre-snap destinations and index them per graph node
    let mut node_counts = vec![0u32; graph.node_count];
    let mut dest_snaps: Vec<Option<(u32, f32)>> = Vec::with_capacity(destinations.len());
    let mut total_valid = 0usize;
    for &(lon, lat) in destinations {
        if lon.is_finite() && lat.is_finite() {
            if let Some((node, dist_m)) = graph.snap(lon, lat, max_snap_m) {
                let snap_s = (dist_m as f64 / speed) as f32;
                node_counts[node as usize] += 1;
                dest_snaps.push(Some((node, snap_s)));
                total_valid += 1;
                continue;
            }
        }
        dest_snaps.push(None);
    }

    let mut d_head = vec![0u32; graph.node_count + 1];
    for i in 0..graph.node_count {
        d_head[i + 1] = d_head[i] + node_counts[i];
    }
    let mut cursors = d_head[..graph.node_count].to_vec();
    let mut d_entries: Vec<(u32, f32)> = vec![(0, 0.0); total_valid];
    for (j, snap) in dest_snaps.iter().enumerate() {
        if let Some((node, snap_s)) = *snap {
            let nu = node as usize;
            let pos = cursors[nu] as usize;
            d_entries[pos] = (j as u32, snap_s);
            cursors[nu] += 1;
        }
    }

    let per_origin: Vec<Vec<(u32, f32)>> = origins
        .par_iter()
        .map_init(
            || DijkstraScratch::new(graph.node_count, 0),
            |scratch, &(lon, lat)| {
                let mut pairs = Vec::new();
                if !lon.is_finite() || !lat.is_finite() {
                    return pairs;
                }
                let Some((start_node, start_dist_m)) = graph.snap(lon, lat, max_snap_m) else {
                    return pairs;
                };
                let start_snap_s = (start_dist_m as f64 / speed) as f32;
                if start_snap_s > max_seconds {
                    return pairs;
                }
                let net_budget = max_seconds - start_snap_s;
                scratch.run_dijkstra(graph, start_node, net_budget);

                for &u in &scratch.settled {
                    let uu = u as usize;
                    let s = d_head[uu] as usize;
                    let e = d_head[uu + 1] as usize;
                    if s == e {
                        continue;
                    }
                    let du = scratch.dist[uu];
                    for &(dest_j, dest_snap_s) in &d_entries[s..e] {
                        let total = start_snap_s + du + dest_snap_s;
                        if total <= max_seconds {
                            pairs.push((dest_j, total));
                        }
                    }
                }
                pairs.sort_unstable_by_key(|&(j, _)| j);
                pairs
            },
        )
        .collect();

    let total_pairs: usize = per_origin.iter().map(Vec::len).sum();
    let mut origin_idx = Vec::with_capacity(total_pairs);
    let mut dest_idx = Vec::with_capacity(total_pairs);
    let mut travel_time_s = Vec::with_capacity(total_pairs);

    for (i, pairs) in per_origin.into_iter().enumerate() {
        for (j, t) in pairs {
            origin_idx.push(i as u32);
            dest_idx.push(j);
            travel_time_s.push(t);
        }
    }

    Ok(OdMatrixResult {
        origin_idx,
        dest_idx,
        travel_time_s,
    })
}
