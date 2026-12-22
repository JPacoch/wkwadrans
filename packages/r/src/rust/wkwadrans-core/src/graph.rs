use std::io::{Read, Write};
use std::path::Path;

use flate2::read::GzDecoder;
use flate2::{Compression, GzBuilder};
use rustc_hash::FxHashMap;
use serde::{Deserialize, Serialize};

use crate::error::CoreError;
use crate::projection::LocalProjection;

pub const WKWG_MAGIC: &[u8; 4] = b"WKWG";
pub const WKWG_VERSION: u32 = 1;
pub const WALK_SPEED_MPS: f64 = 4.8 / 3.6;
pub const BIKE_SPEED_MPS: f64 = 15.0 / 3.6;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TravelMode {
    Walk,
    Bike,
}

impl TravelMode {
    pub fn as_str(self) -> &'static str {
        match self {
            TravelMode::Walk => "walk",
            TravelMode::Bike => "bike",
        }
    }

    pub fn parse(s: &str) -> Result<Self, CoreError> {
        match s.trim().to_ascii_lowercase().as_str() {
            "walk" | "walking" | "foot" | "pedestrian" => Ok(TravelMode::Walk),
            "bike" | "bicycle" | "cycling" => Ok(TravelMode::Bike),
            other => Err(CoreError::InvalidInput(format!(
                "unsupported travel mode '{other}'; expected 'walk' or 'bike'"
            ))),
        }
    }

    pub fn default_speed_mps(self) -> f64 {
        match self {
            TravelMode::Walk => WALK_SPEED_MPS,
            TravelMode::Bike => BIKE_SPEED_MPS,
        }
    }
}

/// Uniform spatial grid index backed by compact CSR buckets for <0.05 ms node snapping.
#[derive(Debug, Clone)]
pub struct SpatialGrid {
    cell_m: f32,
    inv_cell: f32,
    cells: FxHashMap<(i32, i32), (u32, u32)>,
    bucket_nodes: Vec<u32>,
}

impl SpatialGrid {
    pub fn build(nodes_x: &[f32], nodes_y: &[f32], cell_m: f32) -> Self {
        let n = nodes_x.len();
        let inv_cell = 1.0 / cell_m;
        let mut counts: FxHashMap<(i32, i32), u32> =
            FxHashMap::with_capacity_and_hasher(n / 6 + 16, Default::default());

        for i in 0..n {
            let key = (
                (nodes_x[i] * inv_cell).floor() as i32,
                (nodes_y[i] * inv_cell).floor() as i32,
            );
            *counts.entry(key).or_insert(0) += 1;
        }

        let mut cells: FxHashMap<(i32, i32), (u32, u32)> =
            FxHashMap::with_capacity_and_hasher(counts.len(), Default::default());
        let mut offset: u32 = 0;
        for (k, c) in counts {
            cells.insert(k, (offset, 0));
            offset += c;
        }

        let mut bucket_nodes = vec![0u32; n];
        for i in 0..n {
            let key = (
                (nodes_x[i] * inv_cell).floor() as i32,
                (nodes_y[i] * inv_cell).floor() as i32,
            );
            if let Some((start, len)) = cells.get_mut(&key) {
                bucket_nodes[(*start + *len) as usize] = i as u32;
                *len += 1;
            }
        }

        Self {
            cell_m,
            inv_cell,
            cells,
            bucket_nodes,
        }
    }

    /// Find nearest node within `max_dist_m`. Returns `(node_idx, dist_m)` if found.
    pub fn nearest(
        &self,
        nodes_x: &[f32],
        nodes_y: &[f32],
        x: f32,
        y: f32,
        max_dist_m: f32,
    ) -> Option<(u32, f32)> {
        let cx = (x * self.inv_cell).floor() as i32;
        let cy = (y * self.inv_cell).floor() as i32;
        let max_r = (max_dist_m * self.inv_cell).ceil() as i32;

        let mut best_node: Option<u32> = None;
        let mut best_d2 = max_dist_m * max_dist_m;

        for r in 0..=max_r {
            if best_node.is_some() {
                let min_ring_dist = ((r - 1).max(0) as f32) * self.cell_m;
                if min_ring_dist * min_ring_dist >= best_d2 {
                    break;
                }
            }

            for dx in -r..=r {
                for dy in -r..=r {
                    if r > 0 && dx.abs() != r && dy.abs() != r {
                        continue;
                    }
                    if let Some(&(start, len)) = self.cells.get(&(cx + dx, cy + dy)) {
                        let slice = &self.bucket_nodes[start as usize..(start + len) as usize];
                        for &idx in slice {
                            let ddx = nodes_x[idx as usize] - x;
                            let ddy = nodes_y[idx as usize] - y;
                            let d2 = ddx * ddx + ddy * ddy;
                            if d2 < best_d2 {
                                best_d2 = d2;
                                best_node = Some(idx);
                            }
                        }
                    }
                }
            }
        }

        best_node.map(|idx| (idx, best_d2.sqrt()))
    }
}

/// Compact Compressed Sparse Row (CSR) street graph matching WKWG v1 binary layout.
#[derive(Debug, Clone)]
pub struct CsrGraph {
    pub mode: TravelMode,
    pub node_count: usize,
    pub edge_count: usize,
    pub lon_e5: Vec<i32>,
    pub lat_e5: Vec<i32>,
    pub nodes_x: Vec<f32>,
    pub nodes_y: Vec<f32>,
    pub head: Vec<i32>,
    pub to: Vec<i32>,
    pub time_deci: Vec<u16>,
    pub edge_class: Vec<u8>,
    pub edge_flags: Vec<u8>,
    pub bbox: [f64; 4],
    pub proj: LocalProjection,
    pub grid: SpatialGrid,
}

#[inline]
fn align4(n: usize) -> usize {
    (n + 3) & !3
}

#[inline]
fn read_u32_le(buf: &[u8], off: usize) -> Result<u32, CoreError> {
    let bytes: [u8; 4] = buf
        .get(off..off + 4)
        .ok_or_else(|| CoreError::InvalidBinary("unexpected EOF reading header".into()))?
        .try_into()
        .unwrap();
    Ok(u32::from_le_bytes(bytes))
}

impl CsrGraph {
    pub fn from_parts(
        mode: TravelMode,
        lon_e5: Vec<i32>,
        lat_e5: Vec<i32>,
        head: Vec<i32>,
        to: Vec<i32>,
        time_deci: Vec<u16>,
        edge_class: Vec<u8>,
        edge_flags: Vec<u8>,
    ) -> Result<Self, CoreError> {
        let node_count = lon_e5.len();
        let edge_count = to.len();
        if node_count == 0 {
            return Err(CoreError::EmptyNetwork);
        }
        if lat_e5.len() != node_count {
            return Err(CoreError::InvalidBinary("lat_e5 length mismatch".into()));
        }
        if head.len() != node_count + 1 {
            return Err(CoreError::InvalidBinary("head length mismatch".into()));
        }
        if time_deci.len() != edge_count
            || edge_class.len() != edge_count
            || edge_flags.len() != edge_count
        {
            return Err(CoreError::InvalidBinary("edge array length mismatch".into()));
        }
        if head[0] != 0 || head[node_count] as usize != edge_count {
            return Err(CoreError::InvalidBinary(
                "CSR head endpoints do not match edge_count".into(),
            ));
        }

        let mut min_lon = i32::MAX;
        let mut max_lon = i32::MIN;
        let mut min_lat = i32::MAX;
        let mut max_lat = i32::MIN;
        for i in 0..node_count {
            let lo = lon_e5[i];
            let la = lat_e5[i];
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
        let bbox = [
            min_lon as f64 * 1e-5,
            min_lat as f64 * 1e-5,
            max_lon as f64 * 1e-5,
            max_lat as f64 * 1e-5,
        ];
        let proj = LocalProjection::from_bbox(bbox);

        let mut nodes_x = Vec::with_capacity(node_count);
        let mut nodes_y = Vec::with_capacity(node_count);
        for i in 0..node_count {
            nodes_x.push(proj.lon_to_x(lon_e5[i] as f64 * 1e-5));
            nodes_y.push(proj.lat_to_y(lat_e5[i] as f64 * 1e-5));
        }

        let grid = SpatialGrid::build(&nodes_x, &nodes_y, 120.0);

        Ok(Self {
            mode,
            node_count,
            edge_count,
            lon_e5,
            lat_e5,
            nodes_x,
            nodes_y,
            head,
            to,
            time_deci,
            edge_class,
            edge_flags,
            bbox,
            proj,
            grid,
        })
    }

    /// Decode either raw `WKWG` v1 bytes or gzip-compressed `.bin.gz` bytes.
    pub fn from_bytes(raw: &[u8]) -> Result<Self, CoreError> {
        let owned;
        let buf: &[u8] = if raw.len() >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
            let mut decoder = GzDecoder::new(raw);
            let mut decompressed = Vec::with_capacity(raw.len() * 2);
            decoder
                .read_to_end(&mut decompressed)
                .map_err(|e| CoreError::InvalidBinary(format!("gzip decode failed: {e}")))?;
            owned = decompressed;
            &owned
        } else {
            raw
        };

        if buf.len() < 24 {
            return Err(CoreError::InvalidBinary("buffer shorter than 24-byte header".into()));
        }
        if &buf[0..4] != WKWG_MAGIC {
            return Err(CoreError::InvalidBinary("missing WKWG magic header".into()));
        }
        let version = read_u32_le(buf, 4)?;
        if version != WKWG_VERSION {
            return Err(CoreError::InvalidBinary(format!(
                "unsupported WKWG version {version}"
            )));
        }
        let node_count = read_u32_le(buf, 8)? as usize;
        let edge_count = read_u32_le(buf, 12)? as usize;
        let flags = read_u32_le(buf, 16)?;
        let mode = if (flags & 1) == 1 {
            TravelMode::Bike
        } else {
            TravelMode::Walk
        };

        let mut off = 24usize;
        let need_i32 = |off: &mut usize, count: usize| -> Result<Vec<i32>, CoreError> {
            let byte_len = count
                .checked_mul(4)
                .ok_or_else(|| CoreError::InvalidBinary("size overflow".into()))?;
            let slice = buf
                .get(*off..*off + byte_len)
                .ok_or_else(|| CoreError::InvalidBinary("truncated i32 section".into()))?;
            *off += byte_len;
            let mut out = Vec::with_capacity(count);
            for chunk in slice.chunks_exact(4) {
                out.push(i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
            }
            Ok(out)
        };

        let lon_e5 = need_i32(&mut off, node_count)?;
        let lat_e5 = need_i32(&mut off, node_count)?;
        let head = need_i32(&mut off, node_count + 1)?;
        let to = need_i32(&mut off, edge_count)?;

        let time_bytes = edge_count
            .checked_mul(2)
            .ok_or_else(|| CoreError::InvalidBinary("size overflow".into()))?;
        let time_slice = buf
            .get(off..off + time_bytes)
            .ok_or_else(|| CoreError::InvalidBinary("truncated time_deci section".into()))?;
        let mut time_deci = Vec::with_capacity(edge_count);
        for chunk in time_slice.chunks_exact(2) {
            time_deci.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        off += align4(time_bytes);

        let edge_class = buf
            .get(off..off + edge_count)
            .ok_or_else(|| CoreError::InvalidBinary("truncated edge_class section".into()))?
            .to_vec();
        off += align4(edge_count);

        let edge_flags = buf
            .get(off..off + edge_count)
            .ok_or_else(|| CoreError::InvalidBinary("truncated edge_flags section".into()))?
            .to_vec();

        // Validate target node indices so routing inner loop stays bounds-safe
        let n_i32 = node_count as i32;
        for &v in &to {
            if v < 0 || v >= n_i32 {
                return Err(CoreError::InvalidBinary(format!(
                    "edge target node {v} out of range 0..{node_count}"
                )));
            }
        }

        Self::from_parts(mode, lon_e5, lat_e5, head, to, time_deci, edge_class, edge_flags)
    }

    pub fn from_file(path: impl AsRef<Path>) -> Result<Self, CoreError> {
        let bytes = std::fs::read(path)?;
        Self::from_bytes(&bytes)
    }

    /// Serialize to raw 4-byte-aligned WKWG v1 bytes.
    pub fn to_wkwg_bytes(&self) -> Vec<u8> {
        let time_bytes = self.edge_count * 2;
        let total = 24
            + self.node_count * 4
            + self.node_count * 4
            + (self.node_count + 1) * 4
            + self.edge_count * 4
            + align4(time_bytes)
            + align4(self.edge_count)
            + align4(self.edge_count);

        let mut out = Vec::with_capacity(total);
        out.extend_from_slice(WKWG_MAGIC);
        out.extend_from_slice(&WKWG_VERSION.to_le_bytes());
        out.extend_from_slice(&(self.node_count as u32).to_le_bytes());
        out.extend_from_slice(&(self.edge_count as u32).to_le_bytes());
        let flags: u32 = match self.mode {
            TravelMode::Walk => 0,
            TravelMode::Bike => 1,
        };
        out.extend_from_slice(&flags.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());

        for &v in &self.lon_e5 {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.lat_e5 {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.head {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.to {
            out.extend_from_slice(&v.to_le_bytes());
        }
        for &v in &self.time_deci {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out.resize(out.len() + (align4(time_bytes) - time_bytes), 0);

        out.extend_from_slice(&self.edge_class);
        out.resize(out.len() + (align4(self.edge_count) - self.edge_count), 0);

        out.extend_from_slice(&self.edge_flags);
        out.resize(out.len() + (align4(self.edge_count) - self.edge_count), 0);

        out
    }

    /// Serialize to deterministic gzip-compressed WKWG v1 bytes (`mtime = 0`).
    pub fn to_wkwg_gzip_bytes(&self) -> Result<Vec<u8>, CoreError> {
        let raw = self.to_wkwg_bytes();
        let mut encoder = GzBuilder::new()
            .mtime(0)
            .write(Vec::with_capacity(raw.len() / 2), Compression::best());
        encoder.write_all(&raw)?;
        Ok(encoder.finish()?)
    }

    #[inline]
    pub fn node_lon(&self, idx: usize) -> f64 {
        self.lon_e5[idx] as f64 * 1e-5
    }

    #[inline]
    pub fn node_lat(&self, idx: usize) -> f64 {
        self.lat_e5[idx] as f64 * 1e-5
    }

    #[inline]
    pub fn snap(&self, lon: f64, lat: f64, max_dist_m: f64) -> Option<(u32, f32)> {
        let x = self.proj.lon_to_x(lon);
        let y = self.proj.lat_to_y(lat);
        self.grid
            .nearest(&self.nodes_x, &self.nodes_y, x, y, max_dist_m as f32)
    }

    #[inline]
    pub fn edge_length_m(&self, u: usize, v: usize) -> f32 {
        let dx = self.nodes_x[v] - self.nodes_x[u];
        let dy = self.nodes_y[v] - self.nodes_y[u];
        dx.hypot(dy)
    }
}
