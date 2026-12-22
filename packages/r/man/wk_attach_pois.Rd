\name{wk_attach_pois}
\alias{wk_attach_pois}
\title{Attach Custom Point or Polygon POIs to a Network}
\usage{
wk_attach_pois(
  net,
  pois,
  category,
  name_col = "name",
  max_snap_m = 250,
  replace = FALSE,
  perimeter_step_m = 150
)
}
\arguments{
\item{net}{A \code{wk_network} object (mutated in place).}

\item{pois}{An \code{sf}/\code{sfc} object or path to a vector file (\code{.shp}, \code{.gpkg}, \code{.geojson}).}

\item{category}{Category name (e.g. \code{"school"}).}

\item{name_col}{Optional name attribute column (default \code{"name"}).}

\item{max_snap_m}{Maximum snap distance in meters (default \code{250}).}

\item{replace}{Logical; if \code{TRUE}, replaces any existing POIs in \code{category}.}

\item{perimeter_step_m}{Perimeter sampling spacing in meters for polygon features (default \code{150}).}
}
\value{
Integer number of snapped POI access points added.
}
\description{
Snaps user-supplied point or polygon facilities (such as schools, clinics, or parks)
into \code{net}. Polygons are automatically sampled along their perimeter with a
shared entity ID so each facility is counted strictly once at its earliest reachable entrance.
}
