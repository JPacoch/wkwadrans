\name{wk_load}
\alias{wk_load}
\alias{print.wk_network}
\title{Load a Saved Network Archive, Directory, or WKWG Binary Graph}
\usage{
wk_load(path, name = NULL)

\method{print}{wk_network}(x, ...)
}
\arguments{
\item{path}{Path to a \code{.wkw}/\code{.zip} archive saved with \code{\link{wk_save}},
a city data directory containing \code{graph-walk.bin.gz} / \code{graph-bike.bin.gz} /
\code{pois.json}, or a single \code{.bin.gz}/\code{.bin} WKWG graph file.}

\item{name}{Optional display name override.}

\item{x}{A \code{wk_network} object.}

\item{...}{Unused additional arguments.}
}
\value{
A \code{wk_network} object.
}
\description{
Loads a previously saved \code{wkwadrans} street network or binary WKWG graph.
}
