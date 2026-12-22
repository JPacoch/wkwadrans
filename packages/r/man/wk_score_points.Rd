\name{wk_score_points}
\alias{wk_score_points}
\title{Score 15-Minute Accessibility Across Many Origins in Parallel}
\usage{
wk_score_points(
  net,
  points,
  mode = "walk",
  minutes = 15,
  categories = NULL,
  max_snap_m = 250,
  prefix = NULL,
  crs = 4326L,
  n_threads = NULL
)
}
\arguments{
\item{net}{A \code{wk_network} object.}

\item{points}{An \code{sf}, \code{sfc}, or 2-column \code{(lon, lat)} matrix/data.frame.}

\item{mode}{Travel mode: \code{"walk"} (default) or \code{"bike"}.}

\item{minutes}{Travel-time budget in minutes (default \code{15}).}

\item{categories}{Optional character vector of POI categories to score.}

\item{max_snap_m}{Maximum snap distance in meters (default \code{250}).}

\item{prefix}{Optional column name prefix (defaults to e.g. \code{"walk_15m"}).}

\item{crs}{CRS used when \code{points} is a plain coordinate matrix/data.frame (default \code{4326L}).}

\item{n_threads}{Optional thread count (\code{NULL} uses all cores interactively, or 2 during checks).}
}
\value{
An \code{sf} data.frame in the original CRS with appended accessibility columns.
}
\description{
Runs multi-threaded Rust Dijkstra over all rows of \code{points} (any CRS; polygons
are evaluated at their interior surface point) and returns a copy enriched with
reachable street length, category completeness, per-category counts, and nearest
travel times in seconds.
}
