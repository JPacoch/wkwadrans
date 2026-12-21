use std::path::Path;

use osmpbf::{Element, ElementReader, RelMemberType};
use rustc_hash::{FxHashMap, FxHashSet};

use crate::builder::{
    build_graph_from_ways, build_pois_from_raw, classify_poi_tags, eval_bike_tags, eval_walk_tags,
    road_class_of, RawParkRing, RawPointPoi, RawWay,
};
use crate::error::CoreError;
use crate::graph::{CsrGraph, TravelMode};
use crate::pois::PoiIndex;
use crate::projection::LocalProjection;

#[derive(Debug, Clone)]
pub struct BuiltNetwork {
    pub walk: Option<CsrGraph>,
    pub bike: Option<CsrGraph>,
    pub pois: PoiIndex,
    pub bbox: [f64; 4],
}

#[derive(Default)]
struct Pass1Acc {
    nodes: Vec<(i64, i32, i32)>,
    point_pois: Vec<RawPointPoi>,
    entrances: Vec<(f64, f64)>,
    park_rels: Vec<(String, String, Vec<i64>)>, // (name, leisure, outer_way_ids)
}

#[derive(Default)]
struct Pass2Acc {
    ways: Vec<RawWay>,
    point_pois: Vec<RawPointPoi>,
    park_rings: Vec<RawParkRing>,
    rel_way_coords: Vec<(i64, Vec<(i64, f64, f64)>)>,
}

fn is_entrance_or_gate<'a, F>(get: F) -> bool
where
    F: Fn(&str) -> Option<&'a str>,
{
    let has_ent = get("entrance").is_some()
        || matches!(
            get("barrier").unwrap_or(""),
            "gate" | "kissing_gate" | "stile" | "cycle_barrier" | "entrance" | "lift_gate"
        );
    if !has_ent {
        return false;
    }
    let bad = |v: &str| matches!(v, "no" | "private" | "military" | "restricted");
    !bad(get("access").unwrap_or("")) && !bad(get("foot").unwrap_or(""))
}

/// Stitch unordered OSM multipolygon outer member ways into closed rings.
fn stitch_outer_rings(segments: &[Vec<(i64, f64, f64)>]) -> Vec<Vec<(f64, f64)>> {
    let mut unused: Vec<&[(i64, f64, f64)]> = segments
        .iter()
        .filter(|s| s.len() >= 2)
        .map(Vec::as_slice)
        .collect();
    let mut rings = Vec::new();

    while let Some(first) = unused.pop() {
        let mut chain: Vec<(i64, f64, f64)> = first.to_vec();
        loop {
            let start_id = chain.first().unwrap().0;
            let end_id = chain.last().unwrap().0;
            if start_id == end_id && chain.len() >= 4 {
                break;
            }
            let mut matched = None;
            for (idx, seg) in unused.iter().enumerate() {
                if seg[0].0 == end_id {
                    matched = Some((idx, false));
                    break;
                } else if seg[seg.len() - 1].0 == end_id {
                    matched = Some((idx, true));
                    break;
                }
            }
            if let Some((idx, rev)) = matched {
                let seg = unused.swap_remove(idx);
                if rev {
                    for &pt in seg[..seg.len() - 1].iter().rev() {
                        chain.push(pt);
                    }
                } else {
                    for &pt in &seg[1..] {
                        chain.push(pt);
                    }
                }
            } else {
                break;
            }
        }
        if chain.len() >= 3 {
            rings.push(chain.into_iter().map(|(_, lo, la)| (lo, la)).collect());
        }
    }
    rings
}

/// Parse an OpenStreetMap `.osm.pbf` file in parallel (2 passes, multi-threaded)
/// and build routable walk/bike CSR graphs plus deduplicated POIs inside `bbox`
/// `[west, south, east, north]`.
pub fn build_from_pbf(
    pbf_path: impl AsRef<Path>,
    bbox: [f64; 4],
    build_walk: bool,
    build_bike: bool,
    include_pois: bool,
) -> Result<BuiltNetwork, CoreError> {
    let [west, south, east, north] = bbox;
    if !(west < east && south < north) {
        return Err(CoreError::InvalidInput(
            "bbox must satisfy west < east and south < north".into(),
        ));
    }
    if !build_walk && !build_bike {
        return Err(CoreError::InvalidInput(
            "at least one travel mode ('walk' or 'bike') must be requested".into(),
        ));
    }

    let pad_w = west - 0.012;
    let pad_e = east + 0.012;
    let pad_s = south - 0.008;
    let pad_n = north + 0.008;

    let in_bbox = |lo: f64, la: f64| lo >= west && lo <= east && la >= south && la <= north;
    let in_pad = |lo: f64, la: f64| lo >= pad_w && lo <= pad_e && la >= pad_s && la <= pad_n;

    // Pass 1: Parallel scan of Nodes/DenseNodes (in padded bbox) + Park Multipolygon Relations
    let reader1 = ElementReader::from_path(pbf_path.as_ref())
        .map_err(|e| CoreError::Pbf(e.to_string()))?;

    let pass1 = reader1
        .par_map_reduce(
            |el| {
                let mut acc = Pass1Acc::default();
                match el {
                    Element::DenseNode(dn) => {
                        let lo = dn.lon();
                        let la = dn.lat();
                        if !in_pad(lo, la) {
                            return acc;
                        }
                        acc.nodes.push((
                            dn.id(),
                            (lo * 100_000.0).round() as i32,
                            (la * 100_000.0).round() as i32,
                        ));
                        if include_pois && in_bbox(lo, la) {
                            let tags: Vec<(&str, &str)> = dn.tags().collect();
                            if !tags.is_empty() {
                                let get = |k: &str| {
                                    tags.iter().find(|&&(tk, _)| tk == k).map(|&(_, v)| v)
                                };
                                if is_entrance_or_gate(get) {
                                    acc.entrances.push((lo, la));
                                }
                                if get("public_transport") == Some("stop_position") {
                                    if get("bus") == Some("yes") || get("tram") == Some("yes") {
                                        acc.point_pois.push(RawPointPoi {
                                            cat: "transit".into(),
                                            lon: lo,
                                            lat: la,
                                            name: get("name").unwrap_or("").trim().to_string(),
                                            kind_rank: 2,
                                            is_stop_pos: true,
                                        });
                                    }
                                } else if let Some(cat) = classify_poi_tags(get) {
                                    acc.point_pois.push(RawPointPoi {
                                        cat: cat.to_string(),
                                        lon: lo,
                                        lat: la,
                                        name: get("name").unwrap_or("").trim().to_string(),
                                        kind_rank: 2,
                                        is_stop_pos: false,
                                    });
                                }
                            }
                        }
                    }
                    Element::Node(n) => {
                        let lo = n.lon();
                        let la = n.lat();
                        if !in_pad(lo, la) {
                            return acc;
                        }
                        acc.nodes.push((
                            n.id(),
                            (lo * 100_000.0).round() as i32,
                            (la * 100_000.0).round() as i32,
                        ));
                        if include_pois && in_bbox(lo, la) {
                            let tags: Vec<(&str, &str)> = n.tags().collect();
                            if !tags.is_empty() {
                                let get = |k: &str| {
                                    tags.iter().find(|&&(tk, _)| tk == k).map(|&(_, v)| v)
                                };
                                if is_entrance_or_gate(get) {
                                    acc.entrances.push((lo, la));
                                }
                                if get("public_transport") == Some("stop_position") {
                                    if get("bus") == Some("yes") || get("tram") == Some("yes") {
                                        acc.point_pois.push(RawPointPoi {
                                            cat: "transit".into(),
                                            lon: lo,
                                            lat: la,
                                            name: get("name").unwrap_or("").trim().to_string(),
                                            kind_rank: 2,
                                            is_stop_pos: true,
                                        });
                                    }
                                } else if let Some(cat) = classify_poi_tags(get) {
                                    acc.point_pois.push(RawPointPoi {
                                        cat: cat.to_string(),
                                        lon: lo,
                                        lat: la,
                                        name: get("name").unwrap_or("").trim().to_string(),
                                        kind_rank: 2,
                                        is_stop_pos: false,
                                    });
                                }
                            }
                        }
                    }
                    Element::Relation(r) if include_pois => {
                        let tags: Vec<(&str, &str)> = r.tags().collect();
                        if tags.is_empty() {
                            return acc;
                        }
                        let get = |k: &str| tags.iter().find(|&&(tk, _)| tk == k).map(|&(_, v)| v);
                        if get("type") == Some("multipolygon") && classify_poi_tags(get) == Some("parks") {
                            let mut outer_ways = Vec::new();
                            for m in r.members() {
                                if m.member_type == RelMemberType::Way {
                                    let role = m.role().unwrap_or("");
                                    if role.is_empty() || role == "outer" {
                                        outer_ways.push(m.member_id);
                                    }
                                }
                            }
                            if !outer_ways.is_empty() {
                                acc.park_rels.push((
                                    get("name").unwrap_or("").trim().to_string(),
                                    get("leisure").unwrap_or("park").to_string(),
                                    outer_ways,
                                ));
                            }
                        }
                    }
                    _ => {}
                }
                acc
            },
            Pass1Acc::default,
            |mut a, mut b| {
                if b.nodes.len() > a.nodes.len() {
                    std::mem::swap(&mut a, &mut b);
                }
                a.nodes.extend(b.nodes);
                a.point_pois.extend(b.point_pois);
                a.entrances.extend(b.entrances);
                a.park_rels.extend(b.park_rels);
                a
            },
        )
        .map_err(|e| CoreError::Pbf(e.to_string()))?;

    if pass1.nodes.is_empty() {
        return Err(CoreError::EmptyNetwork);
    }

    let mut node_coords: FxHashMap<i64, (i32, i32)> =
        FxHashMap::with_capacity_and_hasher(pass1.nodes.len(), Default::default());
    for (id, lo, la) in pass1.nodes {
        node_coords.insert(id, (lo, la));
    }

    let mut park_rel_way_ids: FxHashSet<i64> = Default::default();
    for (_, _, wids) in &pass1.park_rels {
        for &wid in wids {
            park_rel_way_ids.insert(wid);
        }
    }

    // Pass 2: Parallel scan of Ways (highways + area POIs + multipolygon park member ways)
    let reader2 = ElementReader::from_path(pbf_path.as_ref())
        .map_err(|e| CoreError::Pbf(e.to_string()))?;

    let pass2 = reader2
        .par_map_reduce(
            |el| {
                let mut acc = Pass2Acc::default();
                let Element::Way(w) = el else {
                    return acc;
                };

                let is_rel_member = include_pois && park_rel_way_ids.contains(&w.id());
                let tags: Vec<(&str, &str)> = w.tags().collect();
                if tags.is_empty() && !is_rel_member {
                    return acc;
                }
                let get = |k: &str| tags.iter().find(|&&(tk, _)| tk == k).map(|&(_, v)| v);
                let has_hw = get("highway").is_some();
                let poi_cat = if include_pois { classify_poi_tags(get) } else { None };
                if !has_hw && poi_cat.is_none() && !is_rel_member {
                    return acc;
                }

                let mut pts: Vec<(i64, f64, f64)> = Vec::new();
                let mut any_in_bbox = false;
                for nref in w.refs() {
                    if let Some(&(lo_e5, la_e5)) = node_coords.get(&nref) {
                        let lo = lo_e5 as f64 * 1e-5;
                        let la = la_e5 as f64 * 1e-5;
                        if !any_in_bbox && in_bbox(lo, la) {
                            any_in_bbox = true;
                        }
                        pts.push((nref, lo, la));
                    }
                }
                if pts.len() < 2 {
                    return acc;
                }

                if is_rel_member {
                    acc.rel_way_coords.push((w.id(), pts.clone()));
                }
                if !any_in_bbox {
                    return acc;
                }

                if has_hw {
                    let ws = if build_walk { eval_walk_tags(get) } else { None };
                    let bi = if build_bike { eval_bike_tags(get) } else { None };
                    if ws.is_some() || bi.is_some() {
                        let cls = road_class_of(get("highway").unwrap_or(""));
                        acc.ways.push(RawWay {
                            nodes: pts.clone(),
                            walk_speed: ws,
                            bike_info: bi,
                            road_class: cls,
                        });
                    }
                }

                if let Some(cat) = poi_cat {
                    let is_closed = pts.len() >= 4 && pts[0].0 == pts[pts.len() - 1].0;
                    if cat == "parks" && is_closed {
                        acc.park_rings.push(RawParkRing {
                            name: get("name").unwrap_or("").trim().to_string(),
                            leisure: get("leisure").unwrap_or("park").to_string(),
                            ring: pts.iter().map(|&(_, lo, la)| (lo, la)).collect(),
                        });
                    } else if is_closed {
                        // Area POI centroid (mean of exterior vertices)
                        let m = pts.len() - 1;
                        let mut slo = 0.0;
                        let mut sla = 0.0;
                        for &(_, lo, la) in &pts[..m] {
                            slo += lo;
                            sla += la;
                        }
                        let clo = slo / (m as f64);
                        let cla = sla / (m as f64);
                        if in_bbox(clo, cla) {
                            acc.point_pois.push(RawPointPoi {
                                cat: cat.to_string(),
                                lon: clo,
                                lat: cla,
                                name: get("name").unwrap_or("").trim().to_string(),
                                kind_rank: 0,
                                is_stop_pos: false,
                            });
                        }
                    } else if cat == "transit" && get("public_transport") == Some("platform") {
                        let mid = pts[pts.len() / 2];
                        if in_bbox(mid.1, mid.2) {
                            acc.point_pois.push(RawPointPoi {
                                cat: "transit".into(),
                                lon: mid.1,
                                lat: mid.2,
                                name: get("name").unwrap_or("").trim().to_string(),
                                kind_rank: 1,
                                is_stop_pos: false,
                            });
                        }
                    }
                }

                acc
            },
            Pass2Acc::default,
            |mut a, mut b| {
                if b.ways.len() > a.ways.len() {
                    std::mem::swap(&mut a, &mut b);
                }
                a.ways.extend(b.ways);
                a.point_pois.extend(b.point_pois);
                a.park_rings.extend(b.park_rings);
                a.rel_way_coords.extend(b.rel_way_coords);
                a
            },
        )
        .map_err(|e| CoreError::Pbf(e.to_string()))?;

    let proj = LocalProjection::from_bbox(bbox);

    let walk = if build_walk {
        Some(build_graph_from_ways(
            &pass2.ways,
            TravelMode::Walk,
            &proj,
            2.5,
            85.0,
            true,
        )?)
    } else {
        None
    };

    let bike = if build_bike {
        Some(build_graph_from_ways(
            &pass2.ways,
            TravelMode::Bike,
            &proj,
            2.5,
            85.0,
            true,
        )?)
    } else {
        None
    };

    let pois = if include_pois {
        let mut all_points = pass1.point_pois;
        all_points.extend(pass2.point_pois);

        let mut all_parks = pass2.park_rings;
        if !pass1.park_rels.is_empty() && !pass2.rel_way_coords.is_empty() {
            let mut rel_ways_map: FxHashMap<i64, Vec<(i64, f64, f64)>> = Default::default();
            for (wid, coords) in pass2.rel_way_coords {
                rel_ways_map.insert(wid, coords);
            }
            for (name, leisure, outer_wids) in pass1.park_rels {
                let segs: Vec<Vec<(i64, f64, f64)>> = outer_wids
                    .iter()
                    .filter_map(|wid| rel_ways_map.get(wid).cloned())
                    .collect();
                if segs.is_empty() {
                    continue;
                }
                for ring in stitch_outer_rings(&segs) {
                    if ring.iter().any(|&(lo, la)| in_bbox(lo, la)) {
                        all_parks.push(RawParkRing {
                            name: name.clone(),
                            leisure: leisure.clone(),
                            ring,
                        });
                    }
                }
            }
        }

        build_pois_from_raw(
            all_points,
            all_parks,
            &pass1.entrances,
            walk.as_ref(),
            bike.as_ref(),
            bbox,
            &proj,
        )
    } else {
        PoiIndex::empty()
    };

    Ok(BuiltNetwork {
        walk,
        bike,
        pois,
        bbox,
    })
}
