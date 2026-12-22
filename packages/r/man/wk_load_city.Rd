\name{wk_load_city}
\alias{wk_load_city}
\title{Load a Prebuilt Polish City Pack}
\usage{
wk_load_city(
  city,
  modes = c("walk", "bike"),
  data_dir = NULL,
  base_url = "https://wkwadrans.jakubpacocha.com/data",
  cache_dir = NULL
)
}
\arguments{
\item{city}{City slug (see \code{\link{wk_polish_cities}}).}

\item{modes}{Character vector containing \code{"walk"} and/or \code{"bike"}.}

\item{data_dir}{Optional local directory containing prebuilt city folders.}

\item{base_url}{Remote base URL for city packs.}

\item{cache_dir}{Optional local cache directory (defaults to \code{\link[tools]{R_user_dir}}).}
}
\value{
A \code{wk_network} object.
}
\description{
Downloads and caches one of the 10 prebuilt Polish city bundles. For any other
city worldwide, use \code{\link{wk_from_place}}, \code{\link{wk_from_boundary}},
or \code{\link{wk_from_pbf}}.
}
\examples{
\donttest{
if (interactive()) {
  net <- wk_load_city("bydgoszcz", modes = "walk")
  res <- wk_reach(net, 18.00028, 53.12195)
  summary(res)
}
}
}
