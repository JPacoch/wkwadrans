\name{wk_from_edges}
\alias{wk_from_edges}
\title{Build a Network Directly From a Custom Street Layer}
\usage{
wk_from_edges(
  edges,
  mode = "walk",
  speed_kmh = NULL,
  speed_col = NULL,
  oneway_col = NULL,
  road_class_col = NULL,
  prune_islands = FALSE,
  simplify_tol_m = 0,
  name = "custom"
)
}
\arguments{
\item{edges}{An \code{sf}/\code{sfc} object of \code{LINESTRING}/\code{MULTILINESTRING}
geometries or a path to a vector file (\code{.shp}, \code{.gpkg}, \code{.geojson}).}

\item{mode}{Travel mode: \code{"walk"} (default) or \code{"bike"}.}

\item{speed_kmh}{Default travel speed in km/h (\code{NULL} uses 4.8 for walk, 15.0 for bike).}

\item{speed_col}{Optional column name with per-edge speeds in km/h.}

\item{oneway_col}{Optional column name with one-way flags (\code{"yes"}, \code{"-1"}, \code{"no"}, logical).}

\item{road_class_col}{Optional column name with integer road class (\code{0..3}).}

\item{prune_islands}{Logical; if \code{TRUE}, keeps only the largest connected component.}

\item{simplify_tol_m}{Optional Douglas-Peucker simplification tolerance in meters (default \code{0}).}

\item{name}{Optional network name.}
}
\value{
A \code{wk_network} object.
}
\description{
Builds a routable street network directly from a custom \code{sf} street layer or vector file
for urban-planning scenario modeling (such as testing a proposed pedestrian bridge).
}
\examples{
edges <- sf::st_sf(
  speed_kmh = c(4.8, 4.8),
  geometry = sf::st_sfc(
    sf::st_linestring(matrix(c(18.000, 53.120, 18.002, 53.120), ncol = 2, byrow = TRUE)),
    sf::st_linestring(matrix(c(18.002, 53.120, 18.002, 53.122), ncol = 2, byrow = TRUE)),
    crs = 4326
  )
)
net <- wk_from_edges(edges, mode = "walk", speed_col = "speed_kmh")
net
}
