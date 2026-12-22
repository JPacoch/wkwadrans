\name{wk_edges}
\alias{wk_edges}
\title{Extract Reached Street Segments as an sf Object}
\usage{
wk_edges(res, max_minutes = NULL, crs = 4326L)
}
\arguments{
\item{res}{A \code{wk_reach} object from \code{\link{wk_reach}}.}

\item{max_minutes}{Optional smaller travel-time cutoff in minutes (clips frontier segments).}

\item{crs}{Output CRS (default \code{4326L}).}
}
\value{
An \code{sf} data.frame of \code{LINESTRING} geometries with \code{t_start_s},
\code{t_end_s}, \code{t_end_min}, \code{road_class}, and \code{length_m}.
}
\description{
Converts reached street network segments from a \code{wk_reach} result into an \code{sf} layer.
}
