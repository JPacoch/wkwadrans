\name{wk_origin}
\alias{wk_origin}
\title{Extract Origin Point Metadata as an sf Object}
\usage{
wk_origin(res, crs = 4326L)
}
\arguments{
\item{res}{A \code{wk_reach} object from \code{\link{wk_reach}}.}

\item{crs}{Output CRS (default \code{4326L}).}
}
\value{
A 1-row \code{sf} object containing origin and snap summary attributes.
}
\description{
Returns the starting point and summary statistics of a \code{wk_reach} calculation.
}
