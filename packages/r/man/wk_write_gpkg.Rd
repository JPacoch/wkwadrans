\name{wk_write_gpkg}
\alias{wk_write_gpkg}
\title{Export a Reach Result to a Multi-Layer GeoPackage}
\usage{
wk_write_gpkg(
  res,
  path,
  isochrone_minutes = NULL,
  isochrone_method = c("buffer", "concave"),
  buffer_m = 45,
  crs = 4326L
)
}
\arguments{
\item{res}{A \code{wk_reach} object from \code{\link{wk_reach}}.}

\item{path}{Output \code{.gpkg} file path.}

\item{isochrone_minutes}{Numeric vector of isochrone cutoffs (defaults to \code{c(5, 10, 15)}
clipped to \code{res$max_seconds / 60}).}

\item{isochrone_method}{\code{"buffer"} (default) or \code{"concave"}.}

\item{buffer_m}{Buffer radius in meters for \code{"buffer"} isochrones (default \code{45}).}

\item{crs}{Output CRS (default \code{4326L}).}
}
\value{
Invisibly returns the output file path.
}
\description{
Writes four QGIS-ready layers (\code{origin}, \code{edges}, \code{isochrones},
and \code{pois}) into a single GeoPackage file.
}
