use std::collections::VecDeque;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::error::CoreError;
use crate::graph::{CsrGraph, TravelMode, BIKE_SPEED_MPS, WALK_SPEED_MPS};
use crate::pois::{PoiIndex, PoiItem, DEFAULT_CATEGORIES};
use crate::projection::LocalProjection;

// ---------------------------------------------------------------------------
// OSM highway & POI classification rules (consistent with scripts/build_data.py)
// ---------------------------------------------------------------------------

fn is_blocked_highway(hw: &str) -> bool {
    matches!(
        hw,
        "proposed"
            | "construction"
            | "abandoned"
            | "razed"
            | "demolished"
            | "disused"
            | "bus_guideway"
            | "raceway"
            | "elevator"
            | "escalator"
            | "rest_area"
            | "services"
            | "platform"
            | "bus_stop"
            | "street_lamp"
            | "crossing"
            | "give_way"
            | "milestone"
            | "speed_camera"
            | "turning_circle"
            | "turning_loop"
            | "mini_roundabout"
            | "passing_place"
            | "stop"
            | "traffic_signals"
            | "corridor"
    )
}

fn is_yes(v: &str) -> bool {
    matches!(v, "yes" | "designated" | "permissive" | "official" | "destination")
}

fn is_no(v: &str) -> bool {
    matches!(v, "no" | "private" | "military" | "restricted")
}

fn is_unpaved_rough(s: &str) -> bool {
    matches!(
        s,
        "unpaved"
            | "dirt"
            | "earth"
            | "grass"
            | "ground"
            | "mud"
            | "sand"
            | "woodchips"
            | "pebblestone"
            | "gravel"
            | "cobblestone"
    )
}

fn is_unpaved_mild(s: &str) -> bool {
    matches!(
        s,
        "compacted"
            | "fine_gravel"
            | "sett"
            | "unhewn_cobblestone"
            | "paving_stones"
            | "grass_paver"
    )
}

pub fn road_class_of(hw: &str) -> u8 {
    match hw {
        "trunk" | "trunk_link" | "primary" | "primary_link" | "secondary" | "secondary_link"
        | "tertiary" | "tertiary_link" => 0,
        "unclassified" | "residential" | "living_street" | "service" | "road" => 1,
        "footway" | "pedestrian" | "path" | "cycleway" | "bridleway" => 2,
        _ => 3,
    }
}

pub fn eval_walk_tags<'a, F>(get: F) -> Option<f64>
where
    F: Fn(&str) -> Option<&'a str>,
{
    let hw = get("highway")?;
    if is_blocked_highway(hw) {
        return None;
    }
    if get("indoor") == Some("yes") {
        return None;
    }
    if get("area") == Some("yes") && !matches!(hw, "pedestrian" | "footway" | "living_street") {
        return None;
    }

    let foot = get("foot").unwrap_or("");
    let access = get("access").unwrap_or("");
    if is_no(foot) {
        return None;
    }
    if is_no(access) && !is_yes(foot) {
        return None;
    }

    if matches!(hw, "motorway" | "motorway_link") {
        return None;
    }
    if matches!(hw, "trunk" | "trunk_link") || get("motorroad") == Some("yes") {
        let sidewalk = get("sidewalk").unwrap_or("");
        if !is_yes(foot) && !matches!(sidewalk, "yes" | "both" | "left" | "right") {
            return None;
        }
    }
    if hw == "cycleway" && !is_yes(foot) && !matches!(get("segregated"), Some("yes" | "no")) {
        return None;
    }
    if hw == "service" {
        let svc = get("service").unwrap_or("");
        if matches!(
            svc,
            "driveway" | "emergency_access" | "bus" | "drive-through" | "parking_aisle"
        ) && !is_yes(foot)
        {
            return None;
        }
    }

    let mut speed = WALK_SPEED_MPS;
    let surface = get("surface").unwrap_or("");
    if hw == "steps" {
        speed *= 0.65;
    } else if hw == "track" {
        speed *= 0.90;
        if is_unpaved_rough(surface) {
            speed *= 0.90;
        }
    } else if matches!(surface, "sand" | "mud") {
        speed *= 0.80;
    }
    Some(speed)
}

pub fn eval_bike_tags<'a, F>(get: F) -> Option<(f64, bool, bool)>
where
    F: Fn(&str) -> Option<&'a str>,
{
    let hw = get("highway")?;
    if is_blocked_highway(hw) {
        return None;
    }
    if get("indoor") == Some("yes") {
        return None;
    }
    if get("area") == Some("yes") && !matches!(hw, "pedestrian" | "footway" | "living_street") {
        return None;
    }
    if matches!(hw, "steps" | "motorway" | "motorway_link") {
        return None;
    }

    let bicycle = get("bicycle").unwrap_or("");
    let access = get("access").unwrap_or("");
    if is_no(bicycle) || bicycle == "dismount" {
        return None;
    }
    if is_no(access) && !is_yes(bicycle) {
        return None;
    }
    if (matches!(hw, "trunk" | "trunk_link") || get("motorroad") == Some("yes"))
        && !is_yes(bicycle)
    {
        return None;
    }
    if matches!(hw, "footway" | "bridleway" | "pedestrian") && !is_yes(bicycle) {
        return None;
    }
    if hw == "path" && !is_yes(bicycle) && get("foot") == Some("designated") {
        return None;
    }
    if hw == "service" {
        let svc = get("service").unwrap_or("");
        if matches!(
            svc,
            "driveway" | "emergency_access" | "bus" | "drive-through" | "parking_aisle"
        ) && !is_yes(bicycle)
        {
            return None;
        }
    }

    let mut speed = BIKE_SPEED_MPS;
    let surface = get("surface").unwrap_or("");
    let tracktype = get("tracktype").unwrap_or("");
    if is_unpaved_rough(surface) || matches!(tracktype, "grade4" | "grade5") {
        speed *= 0.70;
    } else if is_unpaved_mild(surface) || tracktype == "grade3" {
        speed *= 0.85;
    } else if hw == "track" && !matches!(surface, "asphalt" | "paved" | "concrete" | "compacted") {
        speed *= 0.78;
    } else if hw == "path"
        && !matches!(surface, "asphalt" | "paved" | "concrete" | "paving_stones")
    {
        speed *= 0.82;
    } else if hw == "living_street" {
        speed *= 0.88;
    } else if hw == "pedestrian" {
        speed *= 0.72;
    }

    let mut allow_fwd = true;
    let mut allow_bwd = true;
    let oneway = get("oneway").unwrap_or("");
    let junction = get("junction").unwrap_or("");
    if matches!(junction, "roundabout" | "circular") && oneway != "no" {
        allow_bwd = false;
    } else if matches!(oneway, "yes" | "1" | "true") {
        allow_bwd = false;
    } else if matches!(oneway, "-1" | "reverse") {
        allow_fwd = false;
    }

    let oneway_bike = get("oneway:bicycle").unwrap_or("");
    if matches!(oneway_bike, "no" | "0" | "false") {
        allow_fwd = true;
        allow_bwd = true;
    } else if matches!(oneway_bike, "yes" | "1" | "true") {
        allow_fwd = true;
        allow_bwd = false;
    } else if matches!(oneway_bike, "-1" | "reverse") {
        allow_fwd = false;
        allow_bwd = true;
    } else {
        for key in ["cycleway", "cycleway:left", "cycleway:right", "cycleway:both"] {
            if let Some(val) = get(key) {
                if val.contains("opposite") {
                    allow_fwd = true;
                    allow_bwd = true;
                    break;
                }
            }
        }
    }

    if !allow_fwd && !allow_bwd {
        return None;
    }
    Some((speed, allow_fwd, allow_bwd))
}

pub fn classify_poi_tags<'a, F>(get: F) -> Option<&'static str>
where
    F: Fn(&str) -> Option<&'a str>,
{
    let amenity = get("amenity").unwrap_or("");
    let shop = get("shop").unwrap_or("");
    let highway = get("highway").unwrap_or("");
    let railway = get("railway").unwrap_or("");
    let pt = get("public_transport").unwrap_or("");
    let leisure = get("leisure").unwrap_or("");
    let access = get("access").unwrap_or("");

    if amenity == "cafe" || shop == "coffee" {
        return Some("coffee");
    }
    if matches!(shop, "bakery" | "pastry") {
        return Some("bakery");
    }
    if matches!(amenity, "restaurant" | "fast_food" | "bar" | "pub") {
        return Some("restaurant");
    }
    if highway == "bus_stop" || railway == "tram_stop" {
        return Some("transit");
    }
    if pt == "platform" {
        if get("train") == Some("yes") && get("bus") != Some("yes") && get("tram") != Some("yes") {
            return None;
        }
        return Some("transit");
    }
    if matches!(shop, "supermarket" | "convenience" | "greengrocer") {
        return Some("grocery");
    }
    if amenity == "pharmacy" {
        return Some("pharmacy");
    }
    if leisure == "playground" {
        if is_no(access) {
            return None;
        }
        return Some("playground");
    }
    if matches!(leisure, "park" | "garden" | "nature_reserve") {
        if is_no(access) {
            return None;
        }
        if leisure == "garden" && get("garden:type") == Some("residential") {
            return None;
        }
        if leisure == "nature_reserve"
            && get("boundary") == Some("protected_area")
            && matches!(get("protect_class").unwrap_or(""), "5" | "6" | "97" | "98" | "99")
        {
            return None;
        }
        return Some("parks");
    }
    None
}

// ---------------------------------------------------------------------------
// Generic graph builder (shared by from_edges, Overpass, and native PBF)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct RawWay {
    /// `(node_key, lon, lat)` - for OSM this is OSM node ID; for custom layers a quantized coord key
    pub nodes: Vec<(i64, f64, f64)>,
    pub walk_speed: Option<f64>,
    pub bike_info: Option<(f64, bool, bool)>,
    pub road_class: u8,
}

#[derive(Debug, Clone)]
pub struct EdgePolylineInput {
    pub coords: Vec<(f64, f64)>,
    pub speed_mps: f64,
    pub allow_fwd: bool,
    pub allow_bwd: bool,
    pub road_class: u8,
}

#[derive(Debug, Clone)]
pub struct RawPointPoi {
    pub cat: String,
    pub lon: f64,
    pub lat: f64,
    pub name: String,
    pub kind_rank: u8, // 0=area, 1=way, 2=node
    pub is_stop_pos: bool,
}

#[derive(Debug, Clone)]
pub struct RawParkRing {
    pub name: String,
    pub leisure: String,
    /// Closed or open exterior ring coordinates `(lon, lat)`
    pub ring: Vec<(f64, f64)>,
}

fn simplify_chain_dp(
    pts: &[(i64, f64, f64)],
    proj: &LocalProjection,
    tol_m: f64,
    max_seg_m: f64,
) -> Vec<(i64, f64, f64)> {
    let n = pts.len();
    if n <= 2 {
        return pts.to_vec();
    }
    let xy: Vec<(f64, f64)> = pts.iter().map(|&(_, lo, la)| proj.to_xy_f64(lo, la)).collect();
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;

    let mut stack = vec![(0usize, n - 1)];
    while let Some((i, j)) = stack.pop() {
        if j <= i + 1 {
            continue;
        }
        let (x1, y1) = xy[i];
        let (x2, y2) = xy[j];
        let dx = x2 - x1;
        let dy = y2 - y1;
        let seg_len_sq = dx * dx + dy * dy;
        let seg_len = seg_len_sq.sqrt();

        let mut max_d = -1.0f64;
        let mut idx = None;
        for k in (i + 1)..j {
            let (xk, yk) = xy[k];
            let d = if seg_len_sq == 0.0 {
                (xk - x1).hypot(yk - y1)
            } else {
                let t = (((xk - x1) * dx + (yk - y1) * dy) / seg_len_sq).clamp(0.0, 1.0);
                (xk - (x1 + t * dx)).hypot(yk - (y1 + t * dy))
            };
            if d > max_d {
                max_d = d;
                idx = Some(k);
            }
        }
        if let Some(mid) = idx {
            if max_d > tol_m || seg_len > max_seg_m {
                keep[mid] = true;
                stack.push((i, mid));
                stack.push((mid, j));
            }
        }
    }

    pts.iter()
        .zip(keep)
        .filter_map(|(&pt, k)| if k { Some(pt) } else { None })
        .collect()
}

fn largest_wcc(n: usize, adj: &[Vec<(usize, f32, u8)>]) -> Vec<bool> {
    let mut undir: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (u, nbrs) in adj.iter().enumerate() {
        for &(v, _, _) in nbrs {
            undir[u].push(v);
            undir[v].push(u);
        }
    }

    let mut visited = vec![false; n];
    let mut best: Vec<usize> = Vec::new();
    let mut q = VecDeque::new();

    for start in 0..n {
        if visited[start] || undir[start].is_empty() {
            continue;
        }
        let mut comp = Vec::new();
        visited[start] = true;
        q.push_back(start);
        while let Some(u) = q.pop_front() {
            comp.push(u);
            for &v in &undir[u] {
                if !visited[v] {
                    visited[v] = true;
                    q.push_back(v);
                }
            }
        }
        if comp.len() > best.len() {
            best = comp;
        }
    }

    let mut keep = vec![false; n];
    for idx in best {
        keep[idx] = true;
    }
    keep
}

fn largest_scc(n: usize, adj: &[Vec<(usize, f32, u8)>]) -> Vec<bool> {
    let mut index_counter: i32 = 0;
    let mut indices = vec![-1i32; n];
    let mut lowlink = vec![0i32; n];
    let mut on_stack = vec![false; n];
    let mut tarjan_stack: Vec<usize> = Vec::new();
    let mut call_stack: Vec<(usize, usize)> = Vec::new();
    let mut best: Vec<usize> = Vec::new();

    for start in 0..n {
        if indices[start] != -1 || adj[start].is_empty() {
            continue;
        }
        indices[start] = index_counter;
        lowlink[start] = index_counter;
        index_counter += 1;
        tarjan_stack.push(start);
        on_stack[start] = true;
        call_stack.push((start, 0));

        while let Some((v, ni)) = call_stack.last_mut() {
            let v = *v;
            let cur_ni = *ni;
            if cur_ni < adj[v].len() {
                *ni = cur_ni + 1;
                let w = adj[v][cur_ni].0;
                if indices[w] == -1 {
                    indices[w] = index_counter;
                    lowlink[w] = index_counter;
                    index_counter += 1;
                    tarjan_stack.push(w);
                    on_stack[w] = true;
                    call_stack.push((w, 0));
                } else if on_stack[w] && indices[w] < lowlink[v] {
                    lowlink[v] = indices[w];
                }
            } else {
                call_stack.pop();
                if let Some(&(parent, _)) = call_stack.last() {
                    if lowlink[v] < lowlink[parent] {
                        lowlink[parent] = lowlink[v];
                    }
                }
                if lowlink[v] == indices[v] {
                    let mut comp = Vec::new();
                    while let Some(w) = tarjan_stack.pop() {
                        on_stack[w] = false;
                        comp.push(w);
                        if w == v {
                            break;
                        }
                    }
                    if comp.len() > best.len() {
                        best = comp;
                    }
                }
            }
        }
    }

    let mut keep = vec![false; n];
    for idx in best {
        keep[idx] = true;
    }
    keep
}

pub fn build_graph_from_ways(
    ways: &[RawWay],
    mode: TravelMode,
    proj: &LocalProjection,
    simplify_tol_m: f64,
    max_seg_m: f64,
    prune_islands: bool,
) -> Result<CsrGraph, CoreError> {
    let mut active: Vec<(&[(i64, f64, f64)], f64, bool, bool, u8)> = Vec::new();
    for rw in ways {
        if rw.nodes.len() < 2 {
            continue;
        }
        match mode {
            TravelMode::Walk => {
                if let Some(spd) = rw.walk_speed {
                    active.push((&rw.nodes, spd, true, true, rw.road_class));
                }
            }
            TravelMode::Bike => {
                if let Some((spd, fwd, bwd)) = rw.bike_info {
                    active.push((&rw.nodes, spd, fwd, bwd, rw.road_class));
                }
            }
        }
    }
    build_graph_from_active(active, mode, proj, simplify_tol_m, max_seg_m, prune_islands)
}

fn build_graph_from_active<'a>(
    active: Vec<(&'a [(i64, f64, f64)], f64, bool, bool, u8)>,
    mode: TravelMode,
    proj: &LocalProjection,
    simplify_tol_m: f64,
    max_seg_m: f64,
    prune_islands: bool,
) -> Result<CsrGraph, CoreError> {
    if active.is_empty() {
        return Err(CoreError::EmptyNetwork);
    }

    let mut node_uses: FxHashMap<i64, u32> = Default::default();
    for &(nodes, _, _, _, _) in &active {
        *node_uses.entry(nodes[0].0).or_insert(0) += 2;
        *node_uses.entry(nodes[nodes.len() - 1].0).or_insert(0) += 2;
        for &(id, _, _) in &nodes[1..nodes.len() - 1] {
            *node_uses.entry(id).or_insert(0) += 1;
        }
    }

    let mut key_to_idx: FxHashMap<i64, usize> = Default::default();
    let mut coords: Vec<(f64, f64)> = Vec::new();
    let mut edge_map: FxHashMap<(usize, usize), (f32, u8)> = Default::default();

    let mut get_idx = |key: i64, lon: f64, lat: f64| -> usize {
        if let Some(&idx) = key_to_idx.get(&key) {
            return idx;
        }
        let idx = coords.len();
        key_to_idx.insert(key, idx);
        coords.push((lon, lat));
        idx
    };

    let mut add_edge = |u: usize, v: usize, dt: f32, cls: u8| {
        if u == v {
            return;
        }
        let dt = dt.max(0.1);
        edge_map
            .entry((u, v))
            .and_modify(|e| {
                if dt < e.0 {
                    *e = (dt, cls);
                }
            })
            .or_insert((dt, cls));
    };

    let mut chain: Vec<(i64, f64, f64)> = Vec::with_capacity(64);
    for (pts, speed, fwd, bwd, cls) in active {
        chain.clear();
        chain.push(pts[0]);
        for i in 1..pts.len() {
            chain.push(pts[i]);
            if i == pts.len() - 1 || node_uses.get(&pts[i].0).copied().unwrap_or(0) > 1 {
                let simp = if simplify_tol_m > 0.0 {
                    simplify_chain_dp(&chain, proj, simplify_tol_m, max_seg_m)
                } else {
                    chain.clone()
                };
                for win in simp.windows(2) {
                    let a = win[0];
                    let b = win[1];
                    let dist = proj.dist_m(a.1, a.2, b.1, b.2);
                    if dist < 0.2 {
                        continue;
                    }
                    let dt = (dist / speed) as f32;
                    let u = get_idx(a.0, a.1, a.2);
                    let v = get_idx(b.0, b.1, b.2);
                    if fwd {
                        add_edge(u, v, dt, cls);
                    }
                    if bwd {
                        add_edge(v, u, dt, cls);
                    }
                }
                chain.clear();
                chain.push(pts[i]);
            }
        }
    }

    let n = coords.len();
    if n == 0 || edge_map.is_empty() {
        return Err(CoreError::EmptyNetwork);
    }

    let mut adj: Vec<Vec<(usize, f32, u8)>> = vec![Vec::new(); n];
    for ((u, v), (dt, cls)) in edge_map {
        adj[u].push((v, dt, cls));
    }

    let keep = if prune_islands {
        let wcc = largest_wcc(n, &adj);
        let wcc_cnt = wcc.iter().filter(|&&k| k).count();
        if mode == TravelMode::Bike {
            let scc = largest_scc(n, &adj);
            let scc_cnt = scc.iter().filter(|&&k| k).count();
            if wcc_cnt > 0 && (scc_cnt as f64) / (wcc_cnt as f64) >= 0.90 {
                scc
            } else {
                wcc
            }
        } else {
            wcc
        }
    } else {
        let mut incident = vec![false; n];
        for (u, nbrs) in adj.iter().enumerate() {
            if !nbrs.is_empty() {
                incident[u] = true;
                for &(v, _, _) in nbrs {
                    incident[v] = true;
                }
            }
        }
        incident
    };

    let mut old_to_new = vec![-1i32; n];
    let mut lon_e5 = Vec::new();
    let mut lat_e5 = Vec::new();
    for old_i in 0..n {
        if keep[old_i] {
            old_to_new[old_i] = lon_e5.len() as i32;
            let (lon, lat) = coords[old_i];
            lon_e5.push((lon * 100_000.0).round() as i32);
            lat_e5.push((lat * 100_000.0).round() as i32);
        }
    }

    let new_n = lon_e5.len();
    if new_n == 0 {
        return Err(CoreError::EmptyNetwork);
    }

    // Build dense neighbor sets for O(1) bidirectional flagging
    let mut dense_adj: Vec<Vec<(i32, u16, u8)>> = vec![Vec::new(); new_n];
    let mut nbr_sets: Vec<FxHashSet<i32>> = vec![Default::default(); new_n];
    let mut edge_count = 0usize;

    for old_u in 0..n {
        let new_u = old_to_new[old_u];
        if new_u < 0 {
            continue;
        }
        let nu = new_u as usize;
        for &(old_v, dt, cls) in &adj[old_u] {
            let new_v = old_to_new[old_v];
            if new_v >= 0 {
                let td = (dt * 10.0).round().clamp(1.0, 65535.0) as u16;
                dense_adj[nu].push((new_v, td, cls));
                nbr_sets[nu].insert(new_v);
                edge_count += 1;
            }
        }
    }

    let mut head = Vec::with_capacity(new_n + 1);
    let mut to = Vec::with_capacity(edge_count);
    let mut time_deci = Vec::with_capacity(edge_count);
    let mut edge_class = Vec::with_capacity(edge_count);
    let mut edge_flags = Vec::with_capacity(edge_count);

    let mut cursor = 0i32;
    for u in 0..new_n {
        head.push(cursor);
        let u_i32 = u as i32;
        for &(v, td, cls) in &dense_adj[u] {
            to.push(v);
            time_deci.push(td);
            edge_class.push(cls);
            let is_bidir = u8::from(nbr_sets[v as usize].contains(&u_i32));
            edge_flags.push(is_bidir);
            cursor += 1;
        }
    }
    head.push(cursor);

    CsrGraph::from_parts(mode, lon_e5, lat_e5, head, to, time_deci, edge_class, edge_flags)
}

#[inline]
fn quantize_coord_key(lon: f64, lat: f64) -> i64 {
    let lo = (lon * 100_000.0).round() as i64;
    let la = (lat * 100_000.0).round() as i64;
    (lo << 32) ^ (la & 0xFFFF_FFFF)
}

/// Build a `CsrGraph` directly from custom GeoDataFrame / vector polylines.
/// Endpoints & vertices within ~1.1 m (`1e-5` deg) merge topologically into intersections.
pub fn build_graph_from_polylines(
    edges: &[EdgePolylineInput],
    mode: TravelMode,
    prune_islands: bool,
    simplify_tol_m: f64,
) -> Result<CsrGraph, CoreError> {
    if edges.is_empty() {
        return Err(CoreError::EmptyNetwork);
    }
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for e in edges {
        for &(lo, la) in &e.coords {
            if lo < min_lon {
                min_lon = lo;
            }
            if lo > max_lon {
                max_lon = lo;
            }
            if la < min_lat {
                min_lat = la;
            }
            if la > max_lat {
                max_lat = la;
            }
        }
    }
    if !min_lon.is_finite() {
        return Err(CoreError::EmptyNetwork);
    }
    let proj = LocalProjection::from_bbox([min_lon, min_lat, max_lon, max_lat]);

    let mut prepared: Vec<(Vec<(i64, f64, f64)>, f64, bool, bool, u8)> =
        Vec::with_capacity(edges.len());
    for e in edges {
        if e.coords.len() < 2 || e.speed_mps <= 0.0 || (!e.allow_fwd && !e.allow_bwd) {
            continue;
        }
        let nodes: Vec<(i64, f64, f64)> = e
            .coords
            .iter()
            .map(|&(lo, la)| (quantize_coord_key(lo, la), lo, la))
            .collect();
        prepared.push((nodes, e.speed_mps, e.allow_fwd, e.allow_bwd, e.road_class));
    }
    let active: Vec<(&[(i64, f64, f64)], f64, bool, bool, u8)> = prepared
        .iter()
        .map(|(n, spd, fwd, bwd, cls)| (n.as_slice(), *spd, *fwd, *bwd, *cls))
        .collect();

    build_graph_from_active(active, mode, &proj, simplify_tol_m, 85.0, prune_islands)
}

// ---------------------------------------------------------------------------
// POI deduplication & park perimeter sampling
// ---------------------------------------------------------------------------

fn normalize_name(name: &str) -> String {
    name.split_whitespace()
        .map(|w| w.to_lowercase())
        .collect::<Vec<_>>()
        .join(" ")
}

fn ring_area_m2(ring: &[(f64, f64)], proj: &LocalProjection) -> f64 {
    if ring.len() < 3 {
        return 0.0;
    }
    let mut sum = 0.0f64;
    for i in 0..ring.len() {
        let (x1, y1) = proj.to_xy_f64(ring[i].0, ring[i].1);
        let (x2, y2) = proj.to_xy_f64(ring[(i + 1) % ring.len()].0, ring[(i + 1) % ring.len()].1);
        sum += x1 * y2 - x2 * y1;
    }
    0.5 * sum.abs()
}

fn point_in_ring(lon: f64, lat: f64, ring: &[(f64, f64)]) -> bool {
    let mut inside = false;
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = ring[i];
        let (xj, yj) = ring[j];
        let intersects = ((yi > lat) != (yj > lat))
            && (lon < (xj - xi) * (lat - yi) / ((yj - yi) + 1e-18) + xi);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn point_to_ring_dist_m(lon: f64, lat: f64, ring: &[(f64, f64)], proj: &LocalProjection) -> f64 {
    let (px, py) = proj.to_xy_f64(lon, lat);
    let mut best = f64::INFINITY;
    for i in 0..ring.len() {
        let (x1, y1) = proj.to_xy_f64(ring[i].0, ring[i].1);
        let (x2, y2) = proj.to_xy_f64(ring[(i + 1) % ring.len()].0, ring[(i + 1) % ring.len()].1);
        let dx = x2 - x1;
        let dy = y2 - y1;
        let l2 = dx * dx + dy * dy;
        let d = if l2 < 1e-12 {
            (px - x1).hypot(py - y1)
        } else {
            let t = (((px - x1) * dx + (py - y1) * dy) / l2).clamp(0.0, 1.0);
            (px - (x1 + t * dx)).hypot(py - (y1 + t * dy))
        };
        if d < best {
            best = d;
        }
    }
    best
}

pub fn build_pois_from_raw(
    raw_points: Vec<RawPointPoi>,
    raw_parks: Vec<RawParkRing>,
    entrances: &[(f64, f64)],
    walk_graph: Option<&CsrGraph>,
    bike_graph: Option<&CsrGraph>,
    bbox: [f64; 4],
    proj: &LocalProjection,
) -> PoiIndex {
    let categories: Vec<String> = DEFAULT_CATEGORIES.iter().map(|s| (*s).to_string()).collect();
    let cat_index = |name: &str| -> Option<u16> {
        categories
            .iter()
            .position(|c| c == name)
            .map(|i| i as u16)
    };

    // Index entrances in a spatial grid (80 m cells) for fast park perimeter matching
    let ent_cell = 80.0f64;
    let mut ent_grid: FxHashMap<(i32, i32), Vec<(f64, f64)>> = Default::default();
    for &(lon, lat) in entrances {
        let (x, y) = proj.to_xy_f64(lon, lat);
        let key = ((x / ent_cell).floor() as i32, (y / ent_cell).floor() as i32);
        ent_grid.entry(key).or_default().push((lon, lat));
    }

    let mut by_cat: FxHashMap<String, Vec<RawPointPoi>> = Default::default();
    for p in raw_points {
        by_cat.entry(p.cat.clone()).or_default().push(p);
    }

    let mut items: Vec<PoiItem> = Vec::new();
    let mut next_entity_id: u32 = 0;

    // 1. Non-park POIs with spatial + name deduplication
    for &cat in &DEFAULT_CATEGORIES {
        if cat == "parks" {
            continue;
        }
        let Some(mut raw_list) = by_cat.remove(cat) else {
            continue;
        };
        let Some(c_idx) = cat_index(cat) else {
            continue;
        };
        raw_list.sort_by_key(|p| (u8::from(p.is_stop_pos), u8::from(p.name.is_empty()), p.kind_rank));

        let dedup_cell = 50.0f64;
        let mut kept: Vec<(f64, f64, String)> = Vec::new();
        let mut kept_grid: FxHashMap<(i32, i32), Vec<usize>> = Default::default();

        for p in raw_list {
            let (x, y) = proj.to_xy_f64(p.lon, p.lat);
            let cx = (x / dedup_cell).floor() as i32;
            let cy = (y / dedup_cell).floor() as i32;
            let norm = normalize_name(&p.name);
            let mut dup = false;

            'outer: for dx in -1..=1 {
                for dy in -1..=1 {
                    if let Some(bucket) = kept_grid.get(&(cx + dx, cy + dy)) {
                        for &ki in bucket {
                            let (ol, oa, ref onorm) = kept[ki];
                            let d = proj.dist_m(p.lon, p.lat, ol, oa);
                            if cat == "transit" {
                                if !norm.is_empty() && norm == *onorm && d <= 22.0 {
                                    dup = true;
                                    break 'outer;
                                }
                                if (norm.is_empty() || onorm.is_empty()) && d <= 12.0 {
                                    dup = true;
                                    break 'outer;
                                }
                                if p.is_stop_pos && d <= 28.0 {
                                    dup = true;
                                    break 'outer;
                                }
                            } else {
                                if !norm.is_empty() && norm == *onorm && d <= 22.0 {
                                    dup = true;
                                    break 'outer;
                                }
                                if norm.is_empty() && d <= 10.0 {
                                    dup = true;
                                    break 'outer;
                                }
                            }
                        }
                    }
                }
            }
            if dup {
                continue;
            }
            if p.is_stop_pos && norm.is_empty() {
                continue;
            }

            let (wn, wt) = match walk_graph.and_then(|g| g.snap(p.lon, p.lat, 250.0)) {
                Some((n, d)) => (n as i32, (d as f64 / WALK_SPEED_MPS) as f32),
                None => (-1, -1.0),
            };
            let (bn, bt) = match bike_graph.and_then(|g| g.snap(p.lon, p.lat, 250.0)) {
                Some((n, d)) => (n as i32, (d as f64 / BIKE_SPEED_MPS) as f32),
                None => (-1, -1.0),
            };
            if wn == -1 && bn == -1 {
                continue;
            }

            let ki = kept.len();
            kept_grid.entry((cx, cy)).or_default().push(ki);
            kept.push((p.lon, p.lat, norm));
            items.push(PoiItem {
                cat_idx: c_idx,
                entity_id: next_entity_id,
                lon: p.lon,
                lat: p.lat,
                walk_node: wn,
                walk_snap_s: wt,
                bike_node: bn,
                bike_snap_s: bt,
                name: p.name,
            });
            next_entity_id += 1;
        }
    }

    // 2. Parks: perimeter sampling + tagged entrances with shared entity_id
    let parks_cat_idx = cat_index("parks").unwrap_or(4);
    let mut kept_park_rings: Vec<(String, [f64; 4], Vec<(f64, f64)>)> = Vec::new();
    let mut named_park_eids: FxHashMap<String, u32> = Default::default();

    for pa in raw_parks {
        if pa.ring.len() < 3 {
            continue;
        }
        let area = ring_area_m2(&pa.ring, proj);
        if area > 20_000_000.0 {
            continue;
        }
        let has_name = !pa.name.is_empty();
        if pa.leisure == "garden" {
            if (has_name && area < 1_000.0) || (!has_name && area < 10_000.0) {
                continue;
            }
        } else if (has_name && area < 1_500.0) || (!has_name && area < 8_000.0) {
            continue;
        }

        let mut min_lo = f64::INFINITY;
        let mut max_lo = f64::NEG_INFINITY;
        let mut min_la = f64::INFINITY;
        let mut max_la = f64::NEG_INFINITY;
        for &(lo, la) in &pa.ring {
            if lo < min_lo {
                min_lo = lo;
            }
            if lo > max_lo {
                max_lo = lo;
            }
            if la < min_la {
                min_la = la;
            }
            if la > max_la {
                max_la = la;
            }
        }

        let mut candidates: Vec<(f64, f64)> = Vec::new();

        // a) Tagged entrances within 18 m of park boundary
        let (x0, y0) = proj.to_xy_f64(min_lo, min_la);
        let (x1, y1) = proj.to_xy_f64(max_lo, max_la);
        let cx0 = (x0 / ent_cell).floor() as i32 - 1;
        let cy0 = (y0 / ent_cell).floor() as i32 - 1;
        let cx1 = (x1 / ent_cell).floor() as i32 + 1;
        let cy1 = (y1 / ent_cell).floor() as i32 + 1;
        for cx in cx0..=cx1 {
            for cy in cy0..=cy1 {
                if let Some(bucket) = ent_grid.get(&(cx, cy)) {
                    for &(elo, ela) in bucket {
                        if point_to_ring_dist_m(elo, ela, &pa.ring, proj) <= 18.0 {
                            candidates.push((elo, ela));
                        }
                    }
                }
            }
        }

        // b) Perimeter sampling every ~150 m (denser for smaller parks)
        let mut closed = pa.ring.clone();
        if closed.first() != closed.last() {
            if let Some(&first) = closed.first() {
                closed.push(first);
            }
        }
        let mut cum = Vec::with_capacity(closed.len());
        cum.push(0.0f64);
        for win in closed.windows(2) {
            cum.push(cum.last().copied().unwrap_or(0.0) + proj.dist_m(win[0].0, win[0].1, win[1].0, win[1].1));
        }
        let perim = *cum.last().unwrap_or(&0.0);
        if perim >= 1.0 {
            let step = if perim >= 450.0 {
                150.0
            } else {
                (perim / (perim / 75.0).round().max(1.0)).max(55.0)
            };
            let n_samples = (perim / step).ceil().max(1.0) as usize;
            let actual_step = perim / (n_samples as f64);
            let mut seg_i = 0usize;
            for s_idx in 0..n_samples {
                let target_d = (s_idx as f64) * actual_step;
                while seg_i + 2 < cum.len() && cum[seg_i + 1] < target_d {
                    seg_i += 1;
                }
                let seg_len = cum[seg_i + 1] - cum[seg_i];
                let t = if seg_len > 0.0 {
                    (target_d - cum[seg_i]) / seg_len
                } else {
                    0.0
                };
                let lo = closed[seg_i].0 + t * (closed[seg_i + 1].0 - closed[seg_i].0);
                let la = closed[seg_i].1 + t * (closed[seg_i + 1].1 - closed[seg_i].1);
                candidates.push((lo, la));
            }
        }

        // Deduplicate access points within 35 m & snap to streets
        let mut chosen: Vec<(f64, f64, i32, f32, i32, f32)> = Vec::new();
        for &(lo, la) in &candidates {
            if lo < bbox[0] || lo > bbox[2] || la < bbox[1] || la > bbox[3] {
                continue;
            }
            if chosen.iter().any(|c| proj.dist_m(lo, la, c.0, c.1) < 35.0) {
                continue;
            }
            let (wn, wt) = match walk_graph.and_then(|g| g.snap(lo, la, 150.0)) {
                Some((n, d)) => (n as i32, (d as f64 / WALK_SPEED_MPS) as f32),
                None => (-1, -1.0),
            };
            let (bn, bt) = match bike_graph.and_then(|g| g.snap(lo, la, 150.0)) {
                Some((n, d)) => (n as i32, (d as f64 / BIKE_SPEED_MPS) as f32),
                None => (-1, -1.0),
            };
            if wn == -1 && bn == -1 {
                continue;
            }
            chosen.push((lo, la, wn, wt, bn, bt));
        }

        if chosen.is_empty() {
            let mut best: Option<(f32, f64, f64, i32, f32, i32, f32)> = None;
            for &(lo, la) in &candidates {
                let ws = walk_graph.and_then(|g| g.snap(lo, la, 300.0));
                let bs = bike_graph.and_then(|g| g.snap(lo, la, 300.0));
                if ws.is_none() && bs.is_none() {
                    continue;
                }
                let score = ws.map(|(_, d)| d).unwrap_or_else(|| bs.unwrap().1);
                if best.as_ref().is_none_or(|b| score < b.0) {
                    let (wn, wt) = ws
                        .map(|(n, d)| (n as i32, (d as f64 / WALK_SPEED_MPS) as f32))
                        .unwrap_or((-1, -1.0));
                    let (bn, bt) = bs
                        .map(|(n, d)| (n as i32, (d as f64 / BIKE_SPEED_MPS) as f32))
                        .unwrap_or((-1, -1.0));
                    best = Some((score, lo, la, wn, wt, bn, bt));
                }
            }
            if let Some((_, lo, la, wn, wt, bn, bt)) = best {
                chosen.push((lo, la, wn, wt, bn, bt));
            }
        }
        if chosen.is_empty() {
            continue;
        }

        let norm = normalize_name(&pa.name);
        let eid = if !norm.is_empty() {
            *named_park_eids.entry(norm.clone()).or_insert_with(|| {
                let id = next_entity_id;
                next_entity_id += 1;
                id
            })
        } else {
            let id = next_entity_id;
            next_entity_id += 1;
            id
        };

        kept_park_rings.push((norm, [min_lo, min_la, max_lo, max_la], pa.ring));
        for (lo, la, wn, wt, bn, bt) in chosen {
            items.push(PoiItem {
                cat_idx: parks_cat_idx,
                entity_id: eid,
                lon: lo,
                lat: la,
                walk_node: wn,
                walk_snap_s: wt,
                bike_node: bn,
                bike_snap_s: bt,
                name: pa.name.clone(),
            });
        }
    }

    // 3. Standalone park node POIs not already covered by a kept park polygon
    if let Some(park_nodes) = by_cat.remove("parks") {
        for p in park_nodes {
            let norm = normalize_name(&p.name);
            let mut covered = false;
            for (pname, rbbox, ring) in &kept_park_rings {
                if p.lon < rbbox[0] - 0.002
                    || p.lon > rbbox[2] + 0.002
                    || p.lat < rbbox[1] - 0.0015
                    || p.lat > rbbox[3] + 0.0015
                {
                    continue;
                }
                if point_in_ring(p.lon, p.lat, ring) {
                    covered = true;
                    break;
                }
                if !norm.is_empty() && norm == *pname && point_to_ring_dist_m(p.lon, p.lat, ring, proj) < 150.0 {
                    covered = true;
                    break;
                }
            }
            if covered {
                continue;
            }
            let (wn, wt) = match walk_graph.and_then(|g| g.snap(p.lon, p.lat, 200.0)) {
                Some((n, d)) => (n as i32, (d as f64 / WALK_SPEED_MPS) as f32),
                None => (-1, -1.0),
            };
            let (bn, bt) = match bike_graph.and_then(|g| g.snap(p.lon, p.lat, 200.0)) {
                Some((n, d)) => (n as i32, (d as f64 / BIKE_SPEED_MPS) as f32),
                None => (-1, -1.0),
            };
            if wn == -1 && bn == -1 {
                continue;
            }
            items.push(PoiItem {
                cat_idx: parks_cat_idx,
                entity_id: next_entity_id,
                lon: p.lon,
                lat: p.lat,
                walk_node: wn,
                walk_snap_s: wt,
                bike_node: bn,
                bike_snap_s: bt,
                name: p.name,
            });
            next_entity_id += 1;
        }
    }

    PoiIndex::new(
        categories,
        next_entity_id,
        items,
        walk_graph.map_or(0, |g| g.node_count),
        bike_graph.map_or(0, |g| g.node_count),
    )
}
