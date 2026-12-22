\name{wk_from_boundary}
\alias{wk_from_boundary}
\title{Build a Network From Any Vector Boundary or Bounding Box}
\usage{
wk_from_boundary(
  boundary,
  modes = c("walk", "bike"),
  include_pois = TRUE,
  pbf_path = NULL,
  buffer_m = NULL,
  crs = 4326L,
  name = NULL,
  cache = TRUE,
  cache_dir = NULL
)
}
\arguments{
\item{boundary}{Vector file path (\code{.shp}, \code{.gpkg}, \code{.geojson}),
an \code{sf}/\code{sfc}/\code{sfg} geometry, or numeric \code{c(west, south, east, north)}.}

\item{modes}{Character vector containing \code{"walk"} and/or \code{"bike"}.}

\item{include_pois}{Logical; whether to include OSM POIs and parks.}

\item{pbf_path}{Optional path to a local \code{.osm.pbf} file for offline extraction.}

\item{buffer_m}{Optional routing halo buffer in meters.}

\item{crs}{CRS used when \code{boundary} is a plain numeric bbox (default \code{4326L}).}

\item{name}{Optional network name.}

\item{cache}{Logical; if \code{TRUE}, caches Overpass-built bundles locally.}

\item{cache_dir}{Optional cache directory.}
}
\value{
A \code{wk_network} object.
}
\description{
Accepts a Shapefile, GeoPackage, GeoJSON, \code{sf} polygon, or numeric bbox in any CRS.
Parses \code{pbf_path} offline when supplied; otherwise downloads OpenStreetMap streets
and POIs via Overpass API and caches the built \code{.wkw} bundle.
}
