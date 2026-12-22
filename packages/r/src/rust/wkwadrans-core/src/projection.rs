/// Local equirectangular metric projection matching `src/engine/projection.ts`
/// and `scripts/build_data.py` to sub-millimeter precision over city scales.
#[derive(Debug, Clone, Copy)]
pub struct LocalProjection {
    pub center_lon: f64,
    pub center_lat: f64,
    pub kx: f64,
    pub ky: f64,
}

impl LocalProjection {
    pub fn new(center_lon: f64, center_lat: f64) -> Self {
        let kx = 111_320.0 * center_lat.to_radians().cos();
        let ky = 110_574.0;
        Self {
            center_lon,
            center_lat,
            kx,
            ky,
        }
    }

    pub fn from_bbox(bbox: [f64; 4]) -> Self {
        Self::new((bbox[0] + bbox[2]) * 0.5, (bbox[1] + bbox[3]) * 0.5)
    }

    #[inline]
    pub fn lon_to_x(&self, lon: f64) -> f32 {
        ((lon - self.center_lon) * self.kx) as f32
    }

    #[inline]
    pub fn lat_to_y(&self, lat: f64) -> f32 {
        ((lat - self.center_lat) * self.ky) as f32
    }

    #[inline]
    pub fn to_xy_f64(&self, lon: f64, lat: f64) -> (f64, f64) {
        ((lon - self.center_lon) * self.kx, (lat - self.center_lat) * self.ky)
    }

    #[inline]
    pub fn x_to_lon(&self, x: f64) -> f64 {
        self.center_lon + x / self.kx
    }

    #[inline]
    pub fn y_to_lat(&self, y: f64) -> f64 {
        self.center_lat + y / self.ky
    }

    #[inline]
    pub fn dist_m(&self, lon1: f64, lat1: f64, lon2: f64, lat2: f64) -> f64 {
        let dx = (lon2 - lon1) * self.kx;
        let dy = (lat2 - lat1) * self.ky;
        dx.hypot(dy)
    }

    #[inline]
    pub fn deg_area_to_m2(&self, deg_area: f64) -> f64 {
        deg_area * self.kx * self.ky
    }
}
