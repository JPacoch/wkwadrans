\name{wk_pois}
\alias{wk_pois}
\title{Extract Reached Deduplicated POIs as an sf Object}
\usage{
wk_pois(res, categories = NULL, max_minutes = NULL, crs = 4326L)
}
\arguments{
\item{res}{A \code{wk_reach} object from \code{\link{wk_reach}}.}

\item{categories}{Optional character vector of category names to filter.}

\item{max_minutes}{Optional travel-time cutoff in minutes.}

\item{crs}{Output CRS (default \code{4326L}).}
}
\value{
An \code{sf} data.frame of \code{POINT} geometries with \code{entity_id},
\code{category}, \code{name}, \code{travel_time_s}, and \code{travel_time_min}.
}
\description{
Extracts entity-deduplicated reached points of interest from a \code{wk_reach} result.
}
