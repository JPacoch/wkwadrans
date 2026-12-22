use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("invalid WKWG binary graph: {0}")]
    InvalidBinary(String),

    #[error("travel mode '{0}' is not loaded in this network")]
    ModeNotLoaded(String),

    #[error(
        "origin ({lon:.5}, {lat:.5}) is {distance_m:.0} m from the nearest street (max {max_m:.0} m)"
    )]
    TooFarFromNetwork {
        lon: f64,
        lat: f64,
        distance_m: f64,
        max_m: f64,
    },

    #[error("no routable street network found inside the requested area")]
    EmptyNetwork,

    #[error("invalid input: {0}")]
    InvalidInput(String),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),

    #[cfg(feature = "pbf")]
    #[error("OSM PBF error: {0}")]
    Pbf(String),
}
