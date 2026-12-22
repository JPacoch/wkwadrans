\name{wk_from_pbf}
\alias{wk_from_pbf}
\title{Build a Network Offline From an OpenStreetMap .osm.pbf File}
\usage{
wk_from_pbf(
  pbf_path,
  boundary,
  modes = c("walk", "bike"),
  include_pois = TRUE,
  buffer_m = NULL,
  crs = 4326L,
  name = NULL,
  n_threads = NULL
)
}
\arguments{
\item{pbf_path}{Path to a local \code{.osm.pbf} file (e.g. from Geofabrik).}

\item{boundary}{Vector file path (\code{.shp}, \code{.gpkg}, \code{.geojson}),
an \code{sf}/\code{sfc} polygon, or numeric bbox \code{c(west, south, east, north)}.}

\item{modes}{Character vector containing \code{"walk"} and/or \code{"bike"}.}

\item{include_pois}{Logical; whether to extract and pre-snap OSM POIs and multi-entrance parks.}

\item{buffer_m}{Routing halo buffer around \code{boundary} in meters (\code{NULL}
defaults to 1500 m for walk-only or 3500 m when bike is included).}

\item{crs}{CRS used when \code{boundary} is a plain numeric bbox (default \code{4326L}).}

\item{name}{Optional network name.}

\item{n_threads}{Optional thread count (\code{NULL} uses all cores interactively, or 2 during checks).}
}
\value{
A \code{wk_network} object.
}
\description{
Uses the native multi-threaded Rust \code{.osm.pbf} parser inside \code{wkwadrans-core}
with zero external C++ dependencies.
}
