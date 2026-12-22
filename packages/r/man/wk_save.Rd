\name{wk_save}
\alias{wk_save}
\title{Save a Network to a Portable .wkw Archive or Directory}
\usage{
wk_save(net, path)
}
\arguments{
\item{net}{A \code{wk_network} object.}

\item{path}{Output \code{.wkw}/\code{.zip} file path or directory path.}
}
\value{
Invisibly returns the output path.
}
\description{
Serializes a \code{wk_network} into a single-file \code{.wkw} bundle or directory
of WKWG \code{.bin.gz} graphs and \code{pois.json} compatible with the web app
and Python SDK.
}
