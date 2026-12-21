use std::collections::HashMap;

use pyo3::exceptions::{PyIOError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyBytes, PyDict};

use wkwadrans_core::{
    build_from_pbf, build_graph_from_polylines, build_graph_from_ways, build_pois_from_raw,
    classify_poi_tags, compute_reach, eval_bike_tags, eval_walk_tags, road_class_of,
    score_points_batch, travel_time_matrix, CoreError, CsrGraph, EdgePolylineInput,
    LocalProjection, PoiIndex, RawParkRing, RawPointPoi, RawWay, TravelMode,
};

fn core_err_to_py(err: CoreError) -> PyErr {
    match err {
        CoreError::Io(e) => PyIOError::new_err(e.to_string()),
        other => PyValueError::new_err(other.to_string()),
    }
}

fn f64_slice_to_pybytes<'py>(py: Python<'py>, data: &[f64]) -> Bound<'py, PyBytes> {
    let mut buf = Vec::with_capacity(data.len() * 8);
    for &v in data {
        buf.extend_from_slice(&v.to_le_bytes());
    }
    PyBytes::new(py, &buf)
}

fn f32_slice_to_pybytes<'py>(py: Python<'py>, data: &[f32]) -> Bound<'py, PyBytes> {
    let mut buf = Vec::with_capacity(data.len() * 4);
    for &v in data {
        buf.extend_from_slice(&v.to_le_bytes());
    }
    PyBytes::new(py, &buf)
}

fn u32_slice_to_pybytes<'py>(py: Python<'py>, data: &[u32]) -> Bound<'py, PyBytes> {
    let mut buf = Vec::with_capacity(data.len() * 4);
    for &v in data {
        buf.extend_from_slice(&v.to_le_bytes());
    }
    PyBytes::new(py, &buf)
}

fn u16_slice_to_pybytes<'py>(py: Python<'py>, data: &[u16]) -> Bound<'py, PyBytes> {
    let mut buf = Vec::with_capacity(data.len() * 2);
    for &v in data {
        buf.extend_from_slice(&v.to_le_bytes());
    }
    PyBytes::new(py, &buf)
}

fn parse_lonlat_pairs(bytes: &[u8]) -> PyResult<Vec<(f64, f64)>> {
    if bytes.len() % 16 != 0 {
        return Err(PyValueError::new_err(
            "coordinates buffer must contain interleaved float64 (lon, lat) pairs",
        ));
    }
    let count = bytes.len() / 16;
    let mut out = Vec::with_capacity(count);
    for chunk in bytes.chunks_exact(16) {
        let lon = f64::from_le_bytes(chunk[0..8].try_into().unwrap());
        let lat = f64::from_le_bytes(chunk[8..16].try_into().unwrap());
        out.push((lon, lat));
    }
    Ok(out)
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

#[pyclass(name = "RustNetwork")]
pub struct PyNetwork {
    walk: Option<CsrGraph>,
    bike: Option<CsrGraph>,
    pois: PoiIndex,
    bbox: [f64; 4],
}

impl PyNetwork {
    fn graph_for(&self, mode: TravelMode) -> Result<&CsrGraph, CoreError> {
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

#[pymethods]
impl PyNetwork {
    #[staticmethod]
    #[pyo3(signature = (walk_bytes=None, bike_bytes=None, pois_json_bytes=None))]
    fn from_wkwg_bytes(
        py: Python<'_>,
        walk_bytes: Option<&[u8]>,
        bike_bytes: Option<&[u8]>,
        pois_json_bytes: Option<&[u8]>,
    ) -> PyResult<Self> {
        if walk_bytes.is_none() && bike_bytes.is_none() {
            return Err(PyValueError::new_err(
                "at least one of walk_bytes or bike_bytes must be provided",
            ));
        }
        let w_owned = walk_bytes.map(|b| b.to_vec());
        let b_owned = bike_bytes.map(|b| b.to_vec());
        let p_owned = pois_json_bytes.map(|b| b.to_vec());

        let (walk, bike, pois) = py
            .allow_threads(move || -> Result<_, CoreError> {
                let walk = match w_owned {
                    Some(buf) => Some(CsrGraph::from_bytes(&buf)?),
                    None => None,
                };
                let bike = match b_owned {
                    Some(buf) => Some(CsrGraph::from_bytes(&buf)?),
                    None => None,
                };
                let wn = walk.as_ref().map_or(0, |g| g.node_count);
                let bn = bike.as_ref().map_or(0, |g| g.node_count);
                let pois = match p_owned {
                    Some(buf) => PoiIndex::from_json_bytes(&buf, wn, bn)?,
                    None => PoiIndex::empty(),
                };
                Ok((walk, bike, pois))
            })
            .map_err(core_err_to_py)?;

        let bbox = union_bbox(walk.as_ref(), bike.as_ref());
        Ok(Self {
            walk,
            bike,
            pois,
            bbox,
        })
    }

    #[staticmethod]
    fn from_single_wkwg_bytes(py: Python<'_>, raw_bytes: &[u8]) -> PyResult<Self> {
        let owned = raw_bytes.to_vec();
        let graph = py
            .allow_threads(move || CsrGraph::from_bytes(&owned))
            .map_err(core_err_to_py)?;
        let bbox = graph.bbox;
        let (walk, bike) = match graph.mode {
            TravelMode::Walk => (Some(graph), None),
            TravelMode::Bike => (None, Some(graph)),
        };
        Ok(Self {
            walk,
            bike,
            pois: PoiIndex::empty(),
            bbox,
        })
    }

    #[staticmethod]
    #[pyo3(signature = (pbf_path, bbox, build_walk=true, build_bike=true, include_pois=true))]
    fn from_pbf(
        py: Python<'_>,
        pbf_path: String,
        bbox: [f64; 4],
        build_walk: bool,
        build_bike: bool,
        include_pois: bool,
    ) -> PyResult<Self> {
        let built = py
            .allow_threads(move || {
                build_from_pbf(pbf_path, bbox, build_walk, build_bike, include_pois)
            })
            .map_err(core_err_to_py)?;
        Ok(Self {
            walk: built.walk,
            bike: built.bike,
            pois: built.pois,
            bbox: built.bbox,
        })
    }

    /// Build a single-mode network directly from polyline edges:
    /// `edges`: list of `(coords: list[(lon, lat)], speed_mps: float, allow_fwd: bool, allow_bwd: bool, road_class: int)`
    #[staticmethod]
    #[pyo3(signature = (edges, mode="walk", prune_islands=true, simplify_tol_m=0.0))]
    fn from_polylines(
        py: Python<'_>,
        edges: Vec<(Vec<(f64, f64)>, f64, bool, bool, u8)>,
        mode: &str,
        prune_islands: bool,
        simplify_tol_m: f64,
    ) -> PyResult<Self> {
        let travel_mode = TravelMode::parse(mode).map_err(core_err_to_py)?;
        let inputs: Vec<EdgePolylineInput> = edges
            .into_iter()
            .map(|(coords, speed_mps, allow_fwd, allow_bwd, road_class)| EdgePolylineInput {
                coords,
                speed_mps,
                allow_fwd,
                allow_bwd,
                road_class,
            })
            .collect();

        let graph = py
            .allow_threads(move || {
                build_graph_from_polylines(&inputs, travel_mode, prune_islands, simplify_tol_m)
            })
            .map_err(core_err_to_py)?;

        let bbox = graph.bbox;
        let (walk, bike) = match travel_mode {
            TravelMode::Walk => (Some(graph), None),
            TravelMode::Bike => (None, Some(graph)),
        };
        Ok(Self {
            walk,
            bike,
            pois: PoiIndex::empty(),
            bbox,
        })
    }

    /// Build walk/bike graphs and deduplicated POIs from raw Overpass-extracted OSM elements.
    #[staticmethod]
    #[pyo3(signature = (ways, point_pois, park_rings, entrances, bbox, build_walk=true, build_bike=true, include_pois=true))]
    #[allow(clippy::too_many_arguments)]
    fn from_osm_raw(
        py: Python<'_>,
        ways: Vec<(Vec<(i64, f64, f64)>, Option<f64>, Option<(f64, bool, bool)>, u8)>,
        point_pois: Vec<(String, f64, f64, String, u8, bool)>,
        park_rings: Vec<(String, String, Vec<(f64, f64)>)>,
        entrances: Vec<(f64, f64)>,
        bbox: [f64; 4],
        build_walk: bool,
        build_bike: bool,
        include_pois: bool,
    ) -> PyResult<Self> {
        let raw_ways: Vec<RawWay> = ways
            .into_iter()
            .map(|(nodes, walk_speed, bike_info, road_class)| RawWay {
                nodes,
                walk_speed,
                bike_info,
                road_class,
            })
            .collect();
        let raw_pts: Vec<RawPointPoi> = point_pois
            .into_iter()
            .map(|(cat, lon, lat, name, kind_rank, is_stop_pos)| RawPointPoi {
                cat,
                lon,
                lat,
                name,
                kind_rank,
                is_stop_pos,
            })
            .collect();
        let raw_parks: Vec<RawParkRing> = park_rings
            .into_iter()
            .map(|(name, leisure, ring)| RawParkRing {
                name,
                leisure,
                ring,
            })
            .collect();

        let (walk, bike, pois) = py
            .allow_threads(move || -> Result<_, CoreError> {
                let proj = LocalProjection::from_bbox(bbox);
                let walk = if build_walk {
                    Some(build_graph_from_ways(
                        &raw_ways,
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
                        &raw_ways,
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
                    build_pois_from_raw(
                        raw_pts,
                        raw_parks,
                        &entrances,
                        walk.as_ref(),
                        bike.as_ref(),
                        bbox,
                        &proj,
                    )
                } else {
                    PoiIndex::empty()
                };
                Ok((walk, bike, pois))
            })
            .map_err(core_err_to_py)?;

        Ok(Self {
            walk,
            bike,
            pois,
            bbox,
        })
    }

    fn modes(&self) -> Vec<&'static str> {
        let mut out = Vec::new();
        if self.walk.is_some() {
            out.push("walk");
        }
        if self.bike.is_some() {
            out.push("bike");
        }
        out
    }

    fn bbox(&self) -> (f64, f64, f64, f64) {
        (self.bbox[0], self.bbox[1], self.bbox[2], self.bbox[3])
    }

    fn node_count(&self, mode: &str) -> PyResult<usize> {
        let m = TravelMode::parse(mode).map_err(core_err_to_py)?;
        Ok(self.graph_for(m).map_err(core_err_to_py)?.node_count)
    }

    fn edge_count(&self, mode: &str) -> PyResult<usize> {
        let m = TravelMode::parse(mode).map_err(core_err_to_py)?;
        Ok(self.graph_for(m).map_err(core_err_to_py)?.edge_count)
    }

    fn categories(&self) -> Vec<String> {
        self.pois.categories.clone()
    }

    fn poi_count(&self) -> usize {
        self.pois.items.len()
    }

    fn entity_count(&self) -> u32 {
        self.pois.entity_count
    }

    fn to_wkwg_gzip_bytes<'py>(&self, py: Python<'py>, mode: &str) -> PyResult<Bound<'py, PyBytes>> {
        let m = TravelMode::parse(mode).map_err(core_err_to_py)?;
        let g = self.graph_for(m).map_err(core_err_to_py)?;
        let gz = py
            .allow_threads(|| g.to_wkwg_gzip_bytes())
            .map_err(core_err_to_py)?;
        Ok(PyBytes::new(py, &gz))
    }

    fn pois_to_json_bytes<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyBytes>> {
        let bytes = self.pois.to_json_bytes().map_err(core_err_to_py)?;
        Ok(PyBytes::new(py, &bytes))
    }

    #[pyo3(signature = (category, entries, max_snap_m=250.0, replace_category=false))]
    fn attach_custom_pois(
        &mut self,
        category: &str,
        entries: Vec<(u32, f64, f64, String)>,
        max_snap_m: f64,
        replace_category: bool,
    ) -> usize {
        self.pois.attach_custom(
            category,
            &entries,
            self.walk.as_ref(),
            self.bike.as_ref(),
            max_snap_m,
            replace_category,
        )
    }

    #[pyo3(signature = (lon, lat, mode="walk", max_seconds=900.0, max_snap_m=250.0))]
    fn reach<'py>(
        &self,
        py: Python<'py>,
        lon: f64,
        lat: f64,
        mode: &str,
        max_seconds: f32,
        max_snap_m: f64,
    ) -> PyResult<Bound<'py, PyDict>> {
        let m = TravelMode::parse(mode).map_err(core_err_to_py)?;
        let g = self.graph_for(m).map_err(core_err_to_py)?;
        let pois = &self.pois;

        let res = py
            .allow_threads(|| compute_reach(g, pois, lon, lat, max_seconds, max_snap_m))
            .map_err(core_err_to_py)?;

        let out = PyDict::new(py);
        out.set_item("mode", res.mode.as_str())?;
        out.set_item("start_lon", res.start_lon)?;
        out.set_item("start_lat", res.start_lat)?;
        out.set_item("snapped_lon", res.snapped_lon)?;
        out.set_item("snapped_lat", res.snapped_lat)?;
        out.set_item("snap_distance_m", res.snap_distance_m)?;
        out.set_item("max_seconds", res.max_seconds)?;
        out.set_item("total_reached_m", res.total_reached_m)?;
        out.set_item("edge_count", res.edge_from_lon.len())?;

        out.set_item("edge_from_lon", f64_slice_to_pybytes(py, &res.edge_from_lon))?;
        out.set_item("edge_from_lat", f64_slice_to_pybytes(py, &res.edge_from_lat))?;
        out.set_item("edge_to_lon", f64_slice_to_pybytes(py, &res.edge_to_lon))?;
        out.set_item("edge_to_lat", f64_slice_to_pybytes(py, &res.edge_to_lat))?;
        out.set_item("edge_t_start", f32_slice_to_pybytes(py, &res.edge_t_start))?;
        out.set_item("edge_t_end", f32_slice_to_pybytes(py, &res.edge_t_end))?;
        out.set_item("edge_class", PyBytes::new(py, &res.edge_class))?;
        out.set_item("edge_length_m", f32_slice_to_pybytes(py, &res.edge_length_m))?;

        let n_pois = res.pois.len();
        let mut p_eid = Vec::with_capacity(n_pois);
        let mut p_cat = Vec::with_capacity(n_pois);
        let mut p_lon = Vec::with_capacity(n_pois);
        let mut p_lat = Vec::with_capacity(n_pois);
        let mut p_t = Vec::with_capacity(n_pois);
        let mut p_names = Vec::with_capacity(n_pois);
        for p in res.pois {
            p_eid.push(p.entity_id);
            p_cat.push(p.cat_idx);
            p_lon.push(p.lon);
            p_lat.push(p.lat);
            p_t.push(p.travel_time_s);
            p_names.push(p.name);
        }
        out.set_item("poi_count", n_pois)?;
        out.set_item("poi_entity_id", u32_slice_to_pybytes(py, &p_eid))?;
        out.set_item("poi_cat_idx", u16_slice_to_pybytes(py, &p_cat))?;
        out.set_item("poi_lon", f64_slice_to_pybytes(py, &p_lon))?;
        out.set_item("poi_lat", f64_slice_to_pybytes(py, &p_lat))?;
        out.set_item("poi_travel_time_s", f32_slice_to_pybytes(py, &p_t))?;
        out.set_item("poi_names", p_names)?;
        out.set_item("categories", self.pois.categories.clone())?;
        out.set_item("category_counts", res.category_counts)?;

        Ok(out)
    }

    #[pyo3(signature = (origins_f64_bytes, mode="walk", max_seconds=900.0, max_snap_m=250.0, categories=None))]
    fn score_points<'py>(
        &self,
        py: Python<'py>,
        origins_f64_bytes: &[u8],
        mode: &str,
        max_seconds: f32,
        max_snap_m: f64,
        categories: Option<Vec<String>>,
    ) -> PyResult<Bound<'py, PyDict>> {
        let m = TravelMode::parse(mode).map_err(core_err_to_py)?;
        let g = self.graph_for(m).map_err(core_err_to_py)?;
        let origins = parse_lonlat_pairs(origins_f64_bytes)?;

        let cat_filter: Option<Vec<u16>> = match categories {
            Some(names) => {
                let mut idxs = Vec::with_capacity(names.len());
                for name in names {
                    let idx = self.pois.category_index(&name).ok_or_else(|| {
                        PyValueError::new_err(format!("unknown POI category '{name}'"))
                    })?;
                    idxs.push(idx);
                }
                Some(idxs)
            }
            None => None,
        };

        let pois = &self.pois;
        let res = py
            .allow_threads(|| {
                score_points_batch(g, pois, &origins, max_seconds, max_snap_m, cat_filter.as_deref())
            })
            .map_err(core_err_to_py)?;

        let snapped_u8: Vec<u8> = res.snapped.into_iter().map(u8::from).collect();
        let out = PyDict::new(py);
        out.set_item("num_origins", res.num_origins)?;
        out.set_item("categories", res.categories)?;
        out.set_item("snapped", PyBytes::new(py, &snapped_u8))?;
        out.set_item("snap_distance_m", f32_slice_to_pybytes(py, &res.snap_distance_m))?;
        out.set_item("reached_km", f32_slice_to_pybytes(py, &res.reached_km))?;
        out.set_item("counts", u32_slice_to_pybytes(py, &res.counts))?;
        out.set_item("nearest_s", f32_slice_to_pybytes(py, &res.nearest_s))?;
        out.set_item(
            "categories_reached",
            u16_slice_to_pybytes(py, &res.categories_reached),
        )?;
        Ok(out)
    }

    #[pyo3(signature = (origins_f64_bytes, destinations_f64_bytes, mode="walk", max_seconds=900.0, max_snap_m=250.0))]
    fn travel_time_matrix<'py>(
        &self,
        py: Python<'py>,
        origins_f64_bytes: &[u8],
        destinations_f64_bytes: &[u8],
        mode: &str,
        max_seconds: f32,
        max_snap_m: f64,
    ) -> PyResult<Bound<'py, PyDict>> {
        let m = TravelMode::parse(mode).map_err(core_err_to_py)?;
        let g = self.graph_for(m).map_err(core_err_to_py)?;
        let origins = parse_lonlat_pairs(origins_f64_bytes)?;
        let dests = parse_lonlat_pairs(destinations_f64_bytes)?;

        let res = py
            .allow_threads(|| travel_time_matrix(g, &origins, &dests, max_seconds, max_snap_m))
            .map_err(core_err_to_py)?;

        let out = PyDict::new(py);
        out.set_item("origin_idx", u32_slice_to_pybytes(py, &res.origin_idx))?;
        out.set_item("dest_idx", u32_slice_to_pybytes(py, &res.dest_idx))?;
        out.set_item("travel_time_s", f32_slice_to_pybytes(py, &res.travel_time_s))?;
        Ok(out)
    }
}

#[pyfunction]
fn py_eval_walk_tags(tags: HashMap<String, String>) -> Option<f64> {
    eval_walk_tags(|k| tags.get(k).map(String::as_str))
}

#[pyfunction]
fn py_eval_bike_tags(tags: HashMap<String, String>) -> Option<(f64, bool, bool)> {
    eval_bike_tags(|k| tags.get(k).map(String::as_str))
}

#[pyfunction]
fn py_classify_poi_tags(tags: HashMap<String, String>) -> Option<&'static str> {
    classify_poi_tags(|k| tags.get(k).map(String::as_str))
}

#[pyfunction]
fn py_road_class_of(highway: &str) -> u8 {
    road_class_of(highway)
}

#[pymodule]
fn _wkwadrans(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_class::<PyNetwork>()?;
    m.add_function(wrap_pyfunction!(py_eval_walk_tags, m)?)?;
    m.add_function(wrap_pyfunction!(py_eval_bike_tags, m)?)?;
    m.add_function(wrap_pyfunction!(py_classify_poi_tags, m)?)?;
    m.add_function(wrap_pyfunction!(py_road_class_of, m)?)?;
    Ok(())
}
