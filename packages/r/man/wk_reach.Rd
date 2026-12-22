\name{wk_reach}
\alias{wk_reach}
\alias{print.wk_reach}
\alias{summary.wk_reach}
\title{Compute Street-Network Reachability From a Single Origin}
\usage{
wk_reach(
  net,
  lon,
  lat = NULL,
  mode = "walk",
  minutes = 15,
  max_snap_m = 250,
  crs = 4326L
)

\method{print}{wk_reach}(x, ...)

\method{summary}{wk_reach}(object, ...)
}
\arguments{
\item{net}{A \code{wk_network} object.}

\item{lon}{Longitude (or X coordinate in \code{crs}), or an \code{sf}/\code{sfc}/\code{sfg} \code{POINT}.}

\item{lat}{Latitude (or Y coordinate in \code{crs}). Ignored when \code{lon} is an \code{sf} geometry.}

\item{mode}{Travel mode: \code{"walk"} (default) or \code{"bike"}.}

\item{minutes}{Travel-time budget in minutes (default \code{15}).}

\item{max_snap_m}{Maximum snap distance in meters to the nearest graph node (default \code{250}).}

\item{crs}{Coordinate reference system of \code{(lon, lat)} (default \code{4326L}).}

\item{x}{A \code{wk_reach} object.}

\item{object}{A \code{wk_reach} object.}

\item{...}{Unused additional arguments.}
}
\value{
A \code{wk_reach} object for use with \code{\link{wk_edges}}, \code{\link{wk_isochrones}},
\code{\link{wk_pois}}, \code{\link{wk_origin}}, and \code{\link{wk_write_gpkg}}.
}
\description{
Computes all reachable street segments and entity-deduplicated POIs within
\code{minutes} travel time along the street network.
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
res <- wk_reach(net, 18.000, 53.120, mode = "walk", minutes = 10)
summary(res)
}
