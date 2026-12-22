\name{wk_from_place}
\alias{wk_from_place}
\title{Build a Network For Any City or Place Worldwide By Name}
\usage{
wk_from_place(
  place,
  modes = c("walk", "bike"),
  include_pois = TRUE,
  pbf_path = NULL,
  buffer_m = NULL,
  cache = TRUE,
  cache_dir = NULL
)
}
\arguments{
\item{place}{Place name string (e.g. \code{"Torun, Poland"} or \code{"Ghent, Belgium"}).}

\item{modes}{Character vector containing \code{"walk"} and/or \code{"bike"}.}

\item{include_pois}{Logical; whether to extract OSM POIs and parks.}

\item{pbf_path}{Optional path to a local \code{.osm.pbf} file.}

\item{buffer_m}{Optional routing halo buffer in meters.}

\item{cache}{Logical; whether to cache Nominatim and Overpass results locally.}

\item{cache_dir}{Optional cache directory.}
}
\value{
A \code{wk_network} object.
}
\description{
Resolves \code{place} via Nominatim and extracts its buffered street network and
POIs via Overpass API or a local \code{.osm.pbf} file.
}
\examples{
\donttest{
if (interactive()) {
  net <- wk_from_place("Torun, Poland", modes = "walk")
  res <- wk_reach(net, 18.6042, 53.0102)
  summary(res)
}
}
}
