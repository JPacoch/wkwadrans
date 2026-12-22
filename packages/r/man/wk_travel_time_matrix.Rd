\name{wk_travel_time_matrix}
\alias{wk_travel_time_matrix}
\title{Compute Sparse Parallel Origin-Destination Travel-Time Matrix}
\usage{
wk_travel_time_matrix(
  net,
  origins,
  destinations,
  mode = "walk",
  max_minutes = 15,
  max_snap_m = 250,
  origin_id_col = NULL,
  dest_id_col = NULL,
  crs = 4326L,
  n_threads = NULL
)
}
\arguments{
\item{net}{A \code{wk_network} object.}

\item{origins}{An \code{sf}, \code{sfc}, or 2-column \code{(lon, lat)} matrix/data.frame.}

\item{destinations}{An \code{sf}, \code{sfc}, or 2-column \code{(lon, lat)} matrix/data.frame.}

\item{mode}{Travel mode: \code{"walk"} (default) or \code{"bike"}.}

\item{max_minutes}{Maximum travel time in minutes (default \code{15}).}

\item{max_snap_m}{Maximum snap distance in meters (default \code{250}).}

\item{origin_id_col}{Optional column name in \code{origins} used for \code{origin_id}.}

\item{dest_id_col}{Optional column name in \code{destinations} used for \code{dest_id}.}

\item{crs}{CRS used if plain coordinate matrices are passed (default \code{4326L}).}

\item{n_threads}{Optional thread count.}
}
\value{
A \code{data.frame} with columns \code{origin_id}, \code{dest_id},
\code{travel_time_s}, and \code{travel_time_min}.
}
\description{
Computes all reachable origin-destination pairs within \code{max_minutes} in parallel.
}
