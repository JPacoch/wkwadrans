use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::CoreError;
use crate::graph::{CsrGraph, TravelMode};

pub const DEFAULT_CATEGORIES: [&str; 8] = [
    "coffee",
    "bakery",
    "restaurant",
    "transit",
    "parks",
    "grocery",
    "pharmacy",
    "playground",
];

#[derive(Debug, Clone)]
pub struct PoiItem {
    pub cat_idx: u16,
    pub entity_id: u32,
    pub lon: f64,
    pub lat: f64,
    pub walk_node: i32,
    pub walk_snap_s: f32,
    pub bike_node: i32,
    pub bike_snap_s: f32,
    pub name: String,
}

/// Compact CSR index mapping graph node -> attached POI indices for fast local traversal.
#[derive(Debug, Clone, Default)]
pub struct NodePoiLookup {
    pub head: Vec<u32>,
    pub poi_indices: Vec<u32>,
}

impl NodePoiLookup {
    pub fn build(node_count: usize, items: &[PoiItem], mode: TravelMode) -> Self {
        if node_count == 0 || items.is_empty() {
            return Self::default();
        }
        let mut counts = vec![0u32; node_count];
        let mut valid_total = 0usize;
        for it in items {
            let n = match mode {
                TravelMode::Walk => it.walk_node,
                TravelMode::Bike => it.bike_node,
            };
            if n >= 0 && (n as usize) < node_count {
                counts[n as usize] += 1;
                valid_total += 1;
            }
        }
        let mut head = vec![0u32; node_count + 1];
        for i in 0..node_count {
            head[i + 1] = head[i] + counts[i];
        }
        let mut cursors = head[..node_count].to_vec();
        let mut poi_indices = vec![0u32; valid_total];
        for (idx, it) in items.iter().enumerate() {
            let n = match mode {
                TravelMode::Walk => it.walk_node,
                TravelMode::Bike => it.bike_node,
            };
            if n >= 0 && (n as usize) < node_count {
                let nu = n as usize;
                let pos = cursors[nu] as usize;
                poi_indices[pos] = idx as u32;
                cursors[nu] += 1;
            }
        }
        Self { head, poi_indices }
    }

    #[inline]
    pub fn slice(&self, node: usize) -> &[u32] {
        if node + 1 >= self.head.len() {
            return &[];
        }
        let s = self.head[node] as usize;
        let e = self.head[node + 1] as usize;
        &self.poi_indices[s..e]
    }
}

/// Normalized, deduplicated POI store supporting multi-entrance entities (parks, campuses)
/// and dynamically attached custom user POI categories.
#[derive(Debug, Clone)]
pub struct PoiIndex {
    pub categories: Vec<String>,
    pub entity_count: u32,
    pub items: Vec<PoiItem>,
    pub walk_lookup: NodePoiLookup,
    pub bike_lookup: NodePoiLookup,
}

#[derive(Debug, Serialize, Deserialize)]
struct RawPoisFile {
    categories: Vec<String>,
    #[serde(rename = "entityCount")]
    entity_count: u32,
    items: Vec<(u16, u32, f64, f64, i32, f32, i32, f32, String)>,
}

impl PoiIndex {
    pub fn empty() -> Self {
        Self {
            categories: DEFAULT_CATEGORIES.iter().map(|s| (*s).to_string()).collect(),
            entity_count: 0,
            items: Vec::new(),
            walk_lookup: NodePoiLookup::default(),
            bike_lookup: NodePoiLookup::default(),
        }
    }

    pub fn new(
        categories: Vec<String>,
        entity_count: u32,
        items: Vec<PoiItem>,
        walk_node_count: usize,
        bike_node_count: usize,
    ) -> Self {
        let walk_lookup = NodePoiLookup::build(walk_node_count, &items, TravelMode::Walk);
        let bike_lookup = NodePoiLookup::build(bike_node_count, &items, TravelMode::Bike);
        Self {
            categories,
            entity_count,
            items,
            walk_lookup,
            bike_lookup,
        }
    }

    pub fn rebuild_lookups(&mut self, walk_node_count: usize, bike_node_count: usize) {
        self.walk_lookup = NodePoiLookup::build(walk_node_count, &self.items, TravelMode::Walk);
        self.bike_lookup = NodePoiLookup::build(bike_node_count, &self.items, TravelMode::Bike);
    }

    pub fn from_json_bytes(
        bytes: &[u8],
        walk_node_count: usize,
        bike_node_count: usize,
    ) -> Result<Self, CoreError> {
        let raw: RawPoisFile = serde_json::from_slice(bytes)?;
        let mut max_eid = raw.entity_count;
        let items: Vec<PoiItem> = raw
            .items
            .into_iter()
            .map(
                |(cat_idx, entity_id, lon, lat, walk_node, walk_snap_s, bike_node, bike_snap_s, name)| {
                    if entity_id >= max_eid {
                        max_eid = entity_id + 1;
                    }
                    PoiItem {
                        cat_idx,
                        entity_id,
                        lon,
                        lat,
                        walk_node,
                        walk_snap_s,
                        bike_node,
                        bike_snap_s,
                        name,
                    }
                },
            )
            .collect();
        Ok(Self::new(
            raw.categories,
            max_eid,
            items,
            walk_node_count,
            bike_node_count,
        ))
    }

    pub fn from_json_file(
        path: impl AsRef<Path>,
        walk_node_count: usize,
        bike_node_count: usize,
    ) -> Result<Self, CoreError> {
        let bytes = std::fs::read(path)?;
        Self::from_json_bytes(&bytes, walk_node_count, bike_node_count)
    }

    pub fn to_json_bytes(&self) -> Result<Vec<u8>, CoreError> {
        let raw = RawPoisFile {
            categories: self.categories.clone(),
            entity_count: self.entity_count,
            items: self
                .items
                .iter()
                .map(|it| {
                    (
                        it.cat_idx,
                        it.entity_id,
                        (it.lon * 100_000.0).round() * 1e-5,
                        (it.lat * 100_000.0).round() * 1e-5,
                        it.walk_node,
                        if it.walk_node >= 0 {
                            (it.walk_snap_s * 10.0).round() * 0.1
                        } else {
                            -1.0
                        },
                        it.bike_node,
                        if it.bike_node >= 0 {
                            (it.bike_snap_s * 10.0).round() * 0.1
                        } else {
                            -1.0
                        },
                        it.name.clone(),
                    )
                })
                .collect(),
        };
        Ok(serde_json::to_vec(&raw)?)
    }

    pub fn category_index(&self, name: &str) -> Option<u16> {
        let needle = name.trim().to_ascii_lowercase();
        self.categories
            .iter()
            .position(|c| c.eq_ignore_ascii_case(&needle))
            .map(|i| i as u16)
    }

    pub fn get_or_add_category(&mut self, name: &str) -> u16 {
        let clean = name.trim().to_ascii_lowercase();
        if let Some(idx) = self.category_index(&clean) {
            return idx;
        }
        let idx = self.categories.len() as u16;
        self.categories.push(clean);
        idx
    }

    /// Attach custom access points belonging to a category.
    ///
    /// Each input tuple is `(entity_group, lon, lat, name)`. Points sharing the same
    /// `entity_group` share one deduplicated `entity_id` (useful for multi-entrance parks,
    /// campuses, or transit hubs).
    /// Returns the number of access points successfully snapped to at least one graph.
    pub fn attach_custom(
        &mut self,
        category: &str,
        entries: &[(u32, f64, f64, String)],
        walk_graph: Option<&CsrGraph>,
        bike_graph: Option<&CsrGraph>,
        max_snap_m: f64,
        replace_category: bool,
    ) -> usize {
        let cat_idx = self.get_or_add_category(category);
        if replace_category {
            self.items.retain(|it| it.cat_idx != cat_idx);
        }

        let mut group_to_eid: rustc_hash::FxHashMap<u32, u32> = Default::default();
        let mut added = 0usize;

        for (group, lon, lat, name) in entries {
            let (wn, wt) = match walk_graph.and_then(|g| g.snap(*lon, *lat, max_snap_m)) {
                Some((n, d)) => (n as i32, (d as f64 / TravelMode::Walk.default_speed_mps()) as f32),
                None => (-1, -1.0),
            };
            let (bn, bt) = match bike_graph.and_then(|g| g.snap(*lon, *lat, max_snap_m)) {
                Some((n, d)) => (n as i32, (d as f64 / TravelMode::Bike.default_speed_mps()) as f32),
                None => (-1, -1.0),
            };
            if wn == -1 && bn == -1 {
                continue;
            }
            let eid = *group_to_eid.entry(*group).or_insert_with(|| {
                let id = self.entity_count;
                self.entity_count += 1;
                id
            });
            self.items.push(PoiItem {
                cat_idx,
                entity_id: eid,
                lon: *lon,
                lat: *lat,
                walk_node: wn,
                walk_snap_s: wt,
                bike_node: bn,
                bike_snap_s: bt,
                name: name.clone(),
            });
            added += 1;
        }

        self.rebuild_lookups(
            walk_graph.map_or(0, |g| g.node_count),
            bike_graph.map_or(0, |g| g.node_count),
        );
        added
    }

    #[inline]
    pub fn lookup(&self, mode: TravelMode) -> &NodePoiLookup {
        match mode {
            TravelMode::Walk => &self.walk_lookup,
            TravelMode::Bike => &self.bike_lookup,
        }
    }
}
