\name{wk_isochrones}
\alias{wk_isochrones}
\title{Build Single or Multi-Ring Isochrone Polygons}
\usage{
wk_isochrones(
  res,
  minutes = NULL,
  method = c("buffer", "concave"),
  buffer_m = 45,
  concave_ratio = 0.25,
  crs = 4326L
)
}
\arguments{
\item{res}{A \code{wk_reach} object from \code{\link{wk_reach}}.}

\item{minutes}{Numeric vector of travel-time cutoffs in minutes (e.g. \code{c(5, 10, 15)}).
Defaults to the full reach budget.}

\item{method}{\code{"buffer"} (default; street-corridor buffer respecting rivers and
barriers) or \code{"concave"} (concave hull envelope around reached street vertices).}

\item{buffer_m}{Street corridor buffer radius in meters when \code{method = "buffer"} (default \code{45}).}

\item{concave_ratio}{Concavity ratio in \code{[0, 1]} passed to \code{\link[sf]{st_concave_hull}}
when \code{method = "concave"} (default \code{0.25}).}

\item{crs}{Output CRS (default \code{4326L}).}
}
\value{
An \code{sf} data.frame of \code{POLYGON}/\code{MULTIPOLYGON} geometries with
\code{mode}, \code{minutes}, \code{max_seconds}, and \code{area_km2}.
}
\description{
Generates travel-time isochrone polygons in local metric UTM coordinates and
reprojects them to \code{crs}.
}
