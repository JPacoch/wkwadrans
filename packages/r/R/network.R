# High-level sf-first R API for wkwadrans networks and reach results

wk_new_network <- function(ptr, name = "custom", source = "memory") {
  structure(
    list(ptr = ptr, name = as.character(name)[1L], source = as.character(source)[1L]),
    class = "wk_network"
  )
}

wk_assert_network <- function(net) {
  if (!inherits(net, "wk_network")) {
    stop("`net` must be a `wk_network` object created by wk_load(), wk_load_city(), wk_from_place(), wk_from_boundary(), wk_from_pbf(), or wk_from_edges().", call. = FALSE)
  }
}

wk_assert_reach <- function(res) {
  if (!inherits(res, "wk_reach")) {
    stop("`res` must be a `wk_reach` object returned by wk_reach().", call. = FALSE)
  }
}

wk_resolve_threads <- function(n_threads = NULL) {
  if (!is.null(n_threads)) {
    return(as.integer(n_threads)[1L])
  }
  limit <- Sys.getenv("_R_CHECK_LIMIT_CORES_", "")
  if (nzchar(limit) && !identical(tolower(limit), "false")) {
    return(2L)
  }
  0L
}

wk_utm_epsg <- function(lon, lat) {
  zone <- max(1L, min(60L, as.integer(floor((lon + 180.0) / 6.0)) + 1L))
  if (lat >= 0.0) 32600L + zone else 32700L + zone
}

wk_to_wgs84_lonlat <- function(lon, lat, crs = 4326L) {
  if (is.null(crs) || identical(crs, 4326L) || identical(crs, 4326) ||
      (is.character(crs) && toupper(crs) %in% c("EPSG:4326", "WGS84", "OGC:CRS84"))) {
    return(c(as.numeric(lon)[1L], as.numeric(lat)[1L]))
  }
  pt <- sf::st_sfc(sf::st_point(c(as.numeric(lon)[1L], as.numeric(lat)[1L])), crs = crs)
  pt_wgs <- sf::st_transform(pt, 4326L)
  coords <- sf::st_coordinates(pt_wgs)
  c(as.numeric(coords[1L, 1L]), as.numeric(coords[1L, 2L]))
}

wk_extract_points_wgs84 <- function(x, crs = 4326L) {
  if (inherits(x, "sf") || inherits(x, "sfc")) {
    orig_sf <- if (inherits(x, "sf")) x else sf::st_sf(geometry = x)
    geom <- sf::st_geometry(orig_sf)
    gtypes <- as.character(sf::st_geometry_type(geom, by_geometry = TRUE))
    non_pts <- gtypes != "POINT"
    if (any(non_pts)) {
      geom[non_pts] <- suppressWarnings(sf::st_point_on_surface(geom[non_pts]))
    }
    if (!is.na(sf::st_crs(geom)) && sf::st_crs(geom) != sf::st_crs(4326L)) {
      geom <- sf::st_transform(geom, 4326L)
    }
    coords <- sf::st_coordinates(geom)
    return(list(
      lon = as.numeric(coords[, 1L]),
      lat = as.numeric(coords[, 2L]),
      base_sf = orig_sf
    ))
  }

  if (is.matrix(x) || is.data.frame(x)) {
    if (ncol(x) < 2L) {
      stop("Coordinate matrix/data.frame must have at least 2 columns (lon, lat).", call. = FALSE)
    }
    if (is.matrix(x)) {
      lon <- as.numeric(x[, 1L])
      lat <- as.numeric(x[, 2L])
    } else {
      lon <- as.numeric(x[[1L]])
      lat <- as.numeric(x[[2L]])
    }
    pts <- sf::st_as_sf(data.frame(lon = lon, lat = lat), coords = c("lon", "lat"), crs = crs)
    if (sf::st_crs(pts) != sf::st_crs(4326L)) {
      pts_wgs <- sf::st_transform(pts, 4326L)
      coords <- sf::st_coordinates(pts_wgs)
      lon <- as.numeric(coords[, 1L])
      lat <- as.numeric(coords[, 2L])
    }
    return(list(lon = lon, lat = lat, base_sf = pts))
  }

  stop("Expected an `sf`, `sfc`, matrix, or data.frame of coordinates.", call. = FALSE)
}

#' Default OpenStreetMap POI Categories
#'
#' @return Character vector of the 8 default POI category slugs.
#' @export
#' @examples
#' wk_default_categories()
wk_default_categories <- function() {
  c("coffee", "bakery", "restaurant", "transit", "parks", "grocery", "pharmacy", "playground")
}

#' Available Prebuilt Polish Cities
#'
#' @return Character vector of slugs supported by [wk_load_city()].
#' @export
#' @examples
#' wk_polish_cities()
wk_polish_cities <- function() {
  c(
    "bydgoszcz", "warszawa", "krakow", "wroclaw", "poznan",
    "trojmiasto", "lodz", "szczecin", "lublin", "bialystok"
  )
}

#' @export
print.wk_network <- function(x, ...) {
  modes <- wk_rs_modes(x$ptr)
  parts <- vapply(modes, function(m) {
    sprintf("%s=%d nodes/%d edges", m, wk_rs_node_count(x$ptr, m), wk_rs_edge_count(x$ptr, m))
  }, character(1L))
  cat(sprintf(
    "<wk_network '%s'> [%s] | POIs: %d entities\n",
    x$name,
    paste(parts, collapse = ", "),
    wk_rs_entity_count(x$ptr)
  ))
  invisible(x)
}

#' Compute Street-Network Reachability From a Single Origin
#'
#' Computes all reachable street segments and entity-deduplicated POIs within
#' `minutes` travel time along the real street network.
#'
#' @param net A `wk_network` object.
#' @param lon Longitude (or X coordinate in `crs`), or an `sf`/`sfc`/`sfg` `POINT`.
#' @param lat Latitude (or Y coordinate in `crs`). Ignored when `lon` is an `sf` geometry.
#' @param mode Travel mode: `"walk"` (default) or `"bike"`.
#' @param minutes Travel-time budget in minutes (default `15`).
#' @param max_snap_m Maximum snap distance in meters to the nearest graph node (default `250`).
#' @param crs Coordinate reference system of `(lon, lat)` (default `4326`).
#' @return A `wk_reach` object for use with [wk_edges()], [wk_isochrones()],
#'   [wk_pois()], [wk_origin()], and [wk_write_gpkg()].
#' @export
#' @examples
#' edges <- sf::st_sf(
#'   speed_kmh = c(4.8, 4.8),
#'   geometry = sf::st_sfc(
#'     sf::st_linestring(matrix(c(18.000, 53.120, 18.002, 53.120), ncol = 2, byrow = TRUE)),
#'     sf::st_linestring(matrix(c(18.002, 53.120, 18.002, 53.122), ncol = 2, byrow = TRUE)),
#'     crs = 4326
#'   )
#' )
#' net <- wk_from_edges(edges, mode = "walk", speed_col = "speed_kmh")
#' res <- wk_reach(net, 18.000, 53.120, mode = "walk", minutes = 10)
#' summary(res)
wk_reach <- function(
  net,
  lon,
  lat = NULL,
  mode = "walk",
  minutes = 15,
  max_snap_m = 250,
  crs = 4326L
) {
  wk_assert_network(net)
  if (inherits(lon, "sf") || inherits(lon, "sfc") || inherits(lon, "sfg")) {
    geom <- if (inherits(lon, "sf")) sf::st_geometry(lon)[[1L]] else if (inherits(lon, "sfc")) lon[[1L]] else lon
    g_crs <- if (inherits(lon, "sfg")) crs else sf::st_crs(lon)
    pt <- sf::st_sfc(geom, crs = if (is.na(g_crs)) crs else g_crs)
    if (!is.na(sf::st_crs(pt)) && sf::st_crs(pt) != sf::st_crs(4326L)) {
      pt <- sf::st_transform(pt, 4326L)
    }
    xy <- sf::st_coordinates(pt)
    w_lon <- as.numeric(xy[1L, 1L])
    w_lat <- as.numeric(xy[1L, 2L])
  } else {
    if (is.null(lat)) {
      stop("`lat` must be supplied when `lon` is numeric.", call. = FALSE)
    }
    xy <- wk_to_wgs84_lonlat(lon, lat, crs = crs)
    w_lon <- xy[1L]
    w_lat <- xy[2L]
  }

  raw <- wk_rs_reach(
    net$ptr,
    w_lon,
    w_lat,
    as.character(mode)[1L],
    as.numeric(minutes)[1L] * 60.0,
    as.numeric(max_snap_m)[1L]
  )
  structure(raw, class = "wk_reach")
}

#' @export
print.wk_reach <- function(x, ...) {
  cat(sprintf(
    "<wk_reach mode='%s', %.1f min> reached %.2f km (%d edges), %d POIs (snap %.1f m)\n",
    x$mode,
    x$max_seconds / 60.0,
    x$total_reached_m / 1000.0,
    length(x$edge_from_lon),
    length(x$poi_entity_id),
    x$snap_distance_m
  ))
  invisible(x)
}

#' @export
summary.wk_reach <- function(object, ...) {
  counts <- stats::setNames(as.integer(object$category_counts), object$categories)
  list(
    mode = object$mode,
    max_minutes = object$max_seconds / 60.0,
    origin = c(lon = object$start_lon, lat = object$start_lat),
    snapped = c(lon = object$snapped_lon, lat = object$snapped_lat),
    snap_distance_m = round(object$snap_distance_m, 2),
    reached_km = round(object$total_reached_m / 1000.0, 3),
    edge_count = length(object$edge_from_lon),
    poi_total = length(object$poi_entity_id),
    category_counts = counts
  )
}

#' Extract Reached Street Segments as an `sf` Object
#'
#' @param res A `wk_reach` object from [wk_reach()].
#' @param max_minutes Optional smaller travel-time cutoff in minutes (clips frontier segments).
#' @param crs Output CRS (default `4326`).
#' @return An `sf` data.frame of `LINESTRING` geometries with `t_start_s`,
#'   `t_end_s`, `t_end_min`, `road_class`, and `length_m`.
#' @export
wk_edges <- function(res, max_minutes = NULL, crs = 4326L) {
  wk_assert_reach(res)
  cutoff_s <- if (is.null(max_minutes)) res$max_seconds else min(res$max_seconds, as.numeric(max_minutes)[1L] * 60.0)

  fl <- res$edge_from_lon
  fa <- res$edge_from_lat
  tl <- res$edge_to_lon
  ta <- res$edge_to_lat
  ts <- res$edge_t_start
  te <- res$edge_t_end
  cls <- res$edge_class
  len <- res$edge_length_m

  if (cutoff_s < res$max_seconds - 1e-4 && length(fl) > 0L) {
    keep <- ts < cutoff_s
    fl <- fl[keep]
    fa <- fa[keep]
    tl <- tl[keep]
    ta <- ta[keep]
    ts <- ts[keep]
    te <- te[keep]
    cls <- cls[keep]
    len <- len[keep]

    partial <- te > cutoff_s
    if (any(partial)) {
      dt <- pmax(te[partial] - ts[partial], 1e-6)
      frac <- pmin(1.0, pmax(0.0, (cutoff_s - ts[partial]) / dt))
      tl[partial] <- fl[partial] + (tl[partial] - fl[partial]) * frac
      ta[partial] <- fa[partial] + (ta[partial] - fa[partial]) * frac
      len[partial] <- len[partial] * frac
      te[partial] <- cutoff_s
    }
  }

  n <- length(fl)
  if (n == 0L) {
    out <- sf::st_sf(
      t_start_s = numeric(0L),
      t_end_s = numeric(0L),
      t_end_min = numeric(0L),
      road_class = integer(0L),
      length_m = numeric(0L),
      geometry = sf::st_sfc(crs = 4326L)
    )
    return(if (!identical(crs, 4326L)) sf::st_transform(out, crs) else out)
  }

  geoms <- lapply(seq_len(n), function(i) {
    sf::st_linestring(matrix(c(fl[i], tl[i], fa[i], ta[i]), nrow = 2L, ncol = 2L))
  })
  out <- sf::st_sf(
    t_start_s = ts,
    t_end_s = te,
    t_end_min = te / 60.0,
    road_class = as.integer(cls),
    length_m = len,
    geometry = sf::st_sfc(geoms, crs = 4326L)
  )
  if (!identical(crs, 4326L)) sf::st_transform(out, crs) else out
}

#' Extract Reached Deduplicated POIs as an `sf` Object
#'
#' @param res A `wk_reach` object from [wk_reach()].
#' @param categories Optional character vector of category names to filter.
#' @param max_minutes Optional travel-time cutoff in minutes.
#' @param crs Output CRS (default `4326`).
#' @return An `sf` data.frame of `POINT` geometries with `entity_id`, `category`,
#'   `name`, `travel_time_s`, and `travel_time_min`.
#' @export
wk_pois <- function(res, categories = NULL, max_minutes = NULL, crs = 4326L) {
  wk_assert_reach(res)
  n <- length(res$poi_entity_id)
  if (n == 0L) {
    out <- sf::st_sf(
      entity_id = integer(0L),
      category = character(0L),
      name = character(0L),
      travel_time_s = numeric(0L),
      travel_time_min = numeric(0L),
      geometry = sf::st_sfc(crs = 4326L)
    )
    return(if (!identical(crs, 4326L)) sf::st_transform(out, crs) else out)
  }

  keep <- rep(TRUE, n)
  if (!is.null(max_minutes)) {
    keep <- keep & (res$poi_travel_time_s <= as.numeric(max_minutes)[1L] * 60.0 + 1e-4)
  }
  if (!is.null(categories)) {
    allowed <- tolower(trimws(as.character(categories)))
    keep <- keep & (tolower(res$poi_category) %in% allowed)
  }

  if (!any(keep)) {
    out <- sf::st_sf(
      entity_id = integer(0L),
      category = character(0L),
      name = character(0L),
      travel_time_s = numeric(0L),
      travel_time_min = numeric(0L),
      geometry = sf::st_sfc(crs = 4326L)
    )
    return(if (!identical(crs, 4326L)) sf::st_transform(out, crs) else out)
  }

  df <- data.frame(
    entity_id = as.integer(res$poi_entity_id[keep]),
    category = as.character(res$poi_category[keep]),
    name = as.character(res$poi_name[keep]),
    travel_time_s = as.numeric(res$poi_travel_time_s[keep]),
    travel_time_min = as.numeric(res$poi_travel_time_s[keep]) / 60.0,
    lon = as.numeric(res$poi_lon[keep]),
    lat = as.numeric(res$poi_lat[keep]),
    stringsAsFactors = FALSE
  )
  out <- sf::st_as_sf(df, coords = c("lon", "lat"), crs = 4326L)
  if (!identical(crs, 4326L)) sf::st_transform(out, crs) else out
}

#' Extract Origin Point Metadata as an `sf` Object
#'
#' @param res A `wk_reach` object from [wk_reach()].
#' @param crs Output CRS (default `4326`).
#' @return A 1-row `sf` object with requested and snapped origin details.
#' @export
wk_origin <- function(res, crs = 4326L) {
  wk_assert_reach(res)
  out <- sf::st_sf(
    mode = res$mode,
    max_minutes = res$max_seconds / 60.0,
    snap_distance_m = res$snap_distance_m,
    reached_km = res$total_reached_m / 1000.0,
    poi_total = length(res$poi_entity_id),
    snapped_lon = res$snapped_lon,
    snapped_lat = res$snapped_lat,
    geometry = sf::st_sfc(sf::st_point(c(res$start_lon, res$start_lat)), crs = 4326L)
  )
  if (!identical(crs, 4326L)) sf::st_transform(out, crs) else out
}

#' Build Single or Multi-Ring Isochrone Polygons
#'
#' Generates travel-time isochrone polygons in local metric UTM coordinates and
#' reprojects to `crs`.
#'
#' @param res A `wk_reach` object from [wk_reach()].
#' @param minutes Numeric vector of travel-time cutoffs in minutes (e.g. `c(5, 10, 15)`).
#'   Defaults to the full reach budget.
#' @param method `"buffer"` (default; exact street-corridor buffer respecting rivers
#'   and barriers) or `"concave"` (concave hull envelope around reached street vertices).
#' @param buffer_m Street corridor buffer radius in meters when `method = "buffer"` (default `45`).
#' @param concave_ratio Concavity ratio in `[0, 1]` passed to [sf::st_concave_hull()]
#'   when `method = "concave"` (default `0.25`).
#' @param crs Output CRS (default `4326`).
#' @return An `sf` data.frame of `POLYGON`/`MULTIPOLYGON` geometries with
#'   `mode`, `minutes`, `max_seconds`, and `area_km2`.
#' @export
wk_isochrones <- function(
  res,
  minutes = NULL,
  method = c("buffer", "concave"),
  buffer_m = 45,
  concave_ratio = 0.25,
  crs = 4326L
) {
  wk_assert_reach(res)
  method <- match.arg(method)
  max_min <- res$max_seconds / 60.0
  cutoffs <- if (is.null(minutes)) max_min else sort(unique(as.numeric(minutes)))

  if (length(cutoffs) == 0L || any(!is.finite(cutoffs)) || any(cutoffs <= 0)) {
    stop("`minutes` must contain positive finite numbers.", call. = FALSE)
  }
  if (any(cutoffs * 60.0 > res$max_seconds + 1e-3)) {
    stop(
      sprintf("Requested cutoff exceeds computed reach (%.2f min).", max_min),
      call. = FALSE
    )
  }

  utm_crs <- wk_utm_epsg(res$snapped_lon, res$snapped_lat)
  origin_metric <- sf::st_transform(
    sf::st_sfc(sf::st_point(c(res$snapped_lon, res$snapped_lat)), crs = 4326L),
    utm_crs
  )[[1L]]

  geoms <- vector("list", length(cutoffs))
  areas <- numeric(length(cutoffs))

  for (idx in seq_along(cutoffs)) {
    m <- cutoffs[idx]
    edges_m <- wk_edges(res, max_minutes = m, crs = utm_crs)
    if (nrow(edges_m) == 0L) {
      poly <- sf::st_buffer(origin_metric, max(as.numeric(buffer_m), 15.0))
    } else if (method == "buffer") {
      bufs <- sf::st_buffer(sf::st_geometry(edges_m), as.numeric(buffer_m), nQuadSegs = 6L)
      poly <- sf::st_union(bufs)[[1L]]
    } else {
      coords <- sf::st_coordinates(edges_m)
      if (nrow(coords) < 3L) {
        bufs <- sf::st_buffer(sf::st_geometry(edges_m), max(as.numeric(buffer_m), 20.0), nQuadSegs = 6L)
        poly <- sf::st_union(bufs)[[1L]]
      } else {
        mp <- sf::st_sfc(sf::st_multipoint(coords[, 1:2, drop = FALSE]), crs = utm_crs)
        poly_sfc <- sf::st_concave_hull(mp, ratio = as.numeric(concave_ratio))
        gtype <- as.character(sf::st_geometry_type(poly_sfc, by_geometry = TRUE))
        if (length(poly_sfc) == 0L || !(gtype %in% c("POLYGON", "MULTIPOLYGON"))) {
          bufs <- sf::st_buffer(sf::st_geometry(edges_m), max(as.numeric(buffer_m), 20.0), nQuadSegs = 6L)
          poly <- sf::st_union(bufs)[[1L]]
        } else {
          poly <- poly_sfc[[1L]]
          if (buffer_m > 0) {
            poly <- sf::st_buffer(poly, min(as.numeric(buffer_m) * 0.35, 20.0))
          }
        }
      }
    }
    poly <- sf::st_make_valid(poly)
    areas[idx] <- round(as.numeric(sf::st_area(sf::st_sfc(poly, crs = utm_crs))) / 1e6, 4)
    geoms[[idx]] <- poly
  }

  out <- sf::st_sf(
    mode = rep(res$mode, length(cutoffs)),
    minutes = cutoffs,
    max_seconds = cutoffs * 60.0,
    area_km2 = areas,
    geometry = sf::st_sfc(geoms, crs = utm_crs)
  )
  sf::st_transform(out, crs)
}

#' Export a Reach Result to a Multi-Layer GeoPackage (QGIS-Ready)
#'
#' Writes four layers (`origin`, `edges`, `isochrones`, `pois`) into a single `.gpkg` file.
#'
#' @param res A `wk_reach` object from [wk_reach()].
#' @param path Output `.gpkg` path.
#' @param isochrone_minutes Numeric vector of isochrone cutoffs (defaults to `c(5, 10, 15)`
#'   clipped to `res$max_seconds / 60`).
#' @param isochrone_method `"buffer"` (default) or `"concave"`.
#' @param buffer_m Buffer radius in meters for `"buffer"` isochrones (default `45`).
#' @param crs Output CRS (default `4326`).
#' @return Invisibly returns the normalized output file path.
#' @export
wk_write_gpkg <- function(
  res,
  path,
  isochrone_minutes = NULL,
  isochrone_method = c("buffer", "concave"),
  buffer_m = 45,
  crs = 4326L
) {
  wk_assert_reach(res)
  isochrone_method <- match.arg(isochrone_method)
  path <- as.character(path)[1L]
  dir.create(dirname(path), recursive = TRUE, showWarnings = FALSE)
  if (file.exists(path)) {
    unlink(path)
  }

  max_min <- res$max_seconds / 60.0
  if (is.null(isochrone_minutes)) {
    rings <- c(5, 10, 15)
    rings <- rings[rings <= max_min + 1e-4]
    if (length(rings) == 0L || abs(rings[length(rings)] - max_min) > 1e-3) {
      rings <- c(rings, max_min)
    }
    isochrone_minutes <- rings
  }

  sf::st_write(wk_origin(res, crs = crs), path, layer = "origin", driver = "GPKG", quiet = TRUE)
  sf::st_write(wk_edges(res, crs = crs), path, layer = "edges", driver = "GPKG", append = TRUE, quiet = TRUE)
  sf::st_write(
    wk_isochrones(res, minutes = isochrone_minutes, method = isochrone_method, buffer_m = buffer_m, crs = crs),
    path,
    layer = "isochrones",
    driver = "GPKG",
    append = TRUE,
    quiet = TRUE
  )
  sf::st_write(wk_pois(res, crs = crs), path, layer = "pois", driver = "GPKG", append = TRUE, quiet = TRUE)
  invisible(path)
}

#' Score 15-Minute Accessibility Across Many Origins in Parallel
#'
#' Runs multi-threaded Rust Dijkstra over all rows of `points` (any CRS; polygons are
#' evaluated at their surface interior point) and returns a copy in the original CRS
#' enriched with reachable street length, category completeness, per-category counts,
#' and nearest travel times in seconds.
#'
#' @param net A `wk_network` object.
#' @param points An `sf`, `sfc`, or 2-column `(lon, lat)` matrix/data.frame.
#' @param mode Travel mode: `"walk"` (default) or `"bike"`.
#' @param minutes Travel-time budget in minutes (default `15`).
#' @param categories Optional character vector of POI categories to score.
#' @param max_snap_m Maximum snap distance in meters (default `250`).
#' @param prefix Optional column name prefix (defaults to e.g. `"walk_15m"`).
#' @param crs CRS used if `points` is a plain coordinate matrix/data.frame (default `4326`).
#' @param n_threads Optional thread count (`NULL` uses all cores interactively, or `2` during `R CMD check`).
#' @return An `sf` data.frame in the original CRS with appended accessibility columns.
#' @export
wk_score_points <- function(
  net,
  points,
  mode = "walk",
  minutes = 15,
  categories = NULL,
  max_snap_m = 250,
  prefix = NULL,
  crs = 4326L,
  n_threads = NULL
) {
  wk_assert_network(net)
  ext <- wk_extract_points_wgs84(points, crs = crs)
  cats_arg <- if (is.null(categories)) NULL else as.character(categories)
  raw <- wk_rs_score_points(
    net$ptr,
    ext$lon,
    ext$lat,
    as.character(mode)[1L],
    as.numeric(minutes)[1L] * 60.0,
    as.numeric(max_snap_m)[1L],
    cats_arg,
    wk_resolve_threads(n_threads)
  )

  out <- ext$base_sf
  n <- as.integer(raw$num_origins)
  out_cats <- as.character(raw$categories)
  c_count <- length(out_cats)

  min_tag <- if (abs(minutes - round(minutes)) < 1e-6) {
    sprintf("%dm", as.integer(round(minutes)))
  } else {
    sprintf("%gm", minutes)
  }
  col_prefix <- if (is.null(prefix)) sprintf("%s_%s", mode, min_tag) else as.character(prefix)[1L]

  out[[paste0(col_prefix, "_snapped")]] <- as.logical(raw$snapped)
  out[[paste0(col_prefix, "_snap_m")]] <- as.numeric(raw$snap_distance_m)
  out[[paste0(col_prefix, "_reached_km")]] <- as.numeric(raw$reached_km)
  out[[paste0(col_prefix, "_categories_reached")]] <- as.integer(raw$categories_reached)

  if (c_count > 0L && n > 0L) {
    cnt_mat <- matrix(as.integer(raw$counts), nrow = n, ncol = c_count, byrow = TRUE)
    near_mat <- matrix(as.numeric(raw$nearest_s), nrow = n, ncol = c_count, byrow = TRUE)
    for (ci in seq_len(c_count)) {
      cname <- out_cats[ci]
      out[[paste0(col_prefix, "_", cname, "_count")]] <- cnt_mat[, ci]
      vals <- near_mat[, ci]
      vals[is.nan(vals)] <- NA_real_
      out[[paste0(col_prefix, "_", cname, "_nearest_s")]] <- vals
    }
  }
  out
}

#' Compute Sparse Parallel Origin-Destination Travel-Time Matrix
#'
#' @param net A `wk_network` object.
#' @param origins An `sf`, `sfc`, or 2-column `(lon, lat)` matrix/data.frame.
#' @param destinations An `sf`, `sfc`, or 2-column `(lon, lat)` matrix/data.frame.
#' @param mode Travel mode: `"walk"` (default) or `"bike"`.
#' @param max_minutes Maximum travel time in minutes (default `15`).
#' @param max_snap_m Maximum snap distance in meters (default `250`).
#' @param origin_id_col Optional column name in `origins` used for `origin_id`.
#' @param dest_id_col Optional column name in `destinations` used for `dest_id`.
#' @param crs CRS used if plain coordinate matrices are passed (default `4326`).
#' @param n_threads Optional thread count.
#' @return A `data.frame` with columns `origin_id`, `dest_id`, `travel_time_s`, and `travel_time_min`.
#' @export
wk_travel_time_matrix <- function(
  net,
  origins,
  destinations,
  mode = "walk",
  max_minutes = 15,
  max_snap_m = 250,
  origin_id_col = NULL,
  dest_id_col = NULL,
  crs = 4326L,
  n_threads = NULL
) {
  wk_assert_network(net)
  o_ext <- wk_extract_points_wgs84(origins, crs = crs)
  d_ext <- wk_extract_points_wgs84(destinations, crs = crs)

  raw <- wk_rs_travel_time_matrix(
    net$ptr,
    o_ext$lon,
    o_ext$lat,
    d_ext$lon,
    d_ext$lat,
    as.character(mode)[1L],
    as.numeric(max_minutes)[1L] * 60.0,
    as.numeric(max_snap_m)[1L],
    wk_resolve_threads(n_threads)
  )

  oi <- as.integer(raw$origin_idx)
  di <- as.integer(raw$dest_idx)
  ts <- as.numeric(raw$travel_time_s)

  o_ids <- if (!is.null(origin_id_col) && origin_id_col %in% names(o_ext$base_sf)) {
    o_ext$base_sf[[origin_id_col]][oi]
  } else {
    oi
  }
  d_ids <- if (!is.null(dest_id_col) && dest_id_col %in% names(d_ext$base_sf)) {
    d_ext$base_sf[[dest_id_col]][di]
  } else {
    di
  }

  data.frame(
    origin_id = o_ids,
    dest_id = d_ids,
    travel_time_s = ts,
    travel_time_min = ts / 60.0,
    stringsAsFactors = FALSE
  )
}

#' Attach Custom Point or Polygon POIs to a Network
#'
#' Snaps user-supplied point or polygon facilities (e.g. schools, clinics, parks)
#' into `net` in place. Polygons are automatically sampled along their perimeter
#' every `perimeter_step_m` meters with a shared `entity_id` so each facility is
#' counted strictly once at its earliest reachable entrance.
#'
#' @param net A `wk_network` object (mutated in place).
#' @param pois An `sf` object or path to a vector file (`.shp`, `.gpkg`, `.geojson`).
#' @param category Category name (e.g. `"school"`).
#' @param name_col Optional name attribute column (default `"name"`).
#' @param max_snap_m Maximum snap distance in meters (default `250`).
#' @param replace If `TRUE`, replaces any existing POIs in `category`.
#' @param perimeter_step_m Perimeter sampling spacing in meters for polygon features (default `150`).
#' @return Integer number of snapped POI access points added.
#' @export
wk_attach_pois <- function(
  net,
  pois,
  category,
  name_col = "name",
  max_snap_m = 250,
  replace = FALSE,
  perimeter_step_m = 150
) {
  wk_assert_network(net)
  gdf <- if (is.character(pois) && length(pois) == 1L) {
    sf::st_read(pois, quiet = TRUE)
  } else if (inherits(pois, "sf")) {
    pois
  } else if (inherits(pois, "sfc")) {
    sf::st_sf(geometry = pois)
  } else {
    stop("`pois` must be an `sf`/`sfc` object or a vector file path.", call. = FALSE)
  }

  if (nrow(gdf) == 0L) {
    return(0L)
  }

  work <- if (!is.na(sf::st_crs(gdf)) && sf::st_crs(gdf) != sf::st_crs(4326L)) {
    sf::st_transform(gdf, 4326L)
  } else {
    gdf
  }

  bb <- sf::st_bbox(work)
  utm_crs <- wk_utm_epsg(0.5 * (bb[["xmin"]] + bb[["xmax"]]), 0.5 * (bb[["ymin"]] + bb[["ymax"]]))
  has_name <- !is.null(name_col) && name_col %in% names(work)

  groups <- integer(0L)
  lons <- numeric(0L)
  lats <- numeric(0L)
  labels <- character(0L)

  geom_col <- sf::st_geometry(work)
  for (i in seq_len(nrow(work))) {
    g <- geom_col[[i]]
    if (is.null(g) || sf::st_is_empty(g)) next
    lbl <- if (has_name && !is.na(work[[name_col]][i])) trimws(as.character(work[[name_col]][i])) else ""
    gtype <- as.character(sf::st_geometry_type(g))

    if (gtype == "POINT") {
      xy <- sf::st_coordinates(g)
      groups <- c(groups, i)
      lons <- c(lons, as.numeric(xy[1L, 1L]))
      lats <- c(lats, as.numeric(xy[1L, 2L]))
      labels <- c(labels, lbl)
    } else if (gtype == "MULTIPOINT") {
      xy <- sf::st_coordinates(g)
      m <- nrow(xy)
      groups <- c(groups, rep(i, m))
      lons <- c(lons, as.numeric(xy[, 1L]))
      lats <- c(lats, as.numeric(xy[, 2L]))
      labels <- c(labels, rep(lbl, m))
    } else if (gtype %in% c("POLYGON", "MULTIPOLYGON")) {
      gm <- sf::st_transform(sf::st_sfc(g, crs = 4326L), utm_crs)
      boundary_m <- sf::st_cast(sf::st_boundary(gm), "LINESTRING", warn = FALSE)
      pts_m_list <- lapply(seq_along(boundary_m), function(k) {
        line_k <- boundary_m[k]
        perim <- as.numeric(sf::st_length(line_k))
        if (!is.finite(perim) || perim < 1.0) {
          return(suppressWarnings(sf::st_point_on_surface(gm)))
        }
        step <- if (perim >= 3.0 * perimeter_step_m) {
          as.numeric(perimeter_step_m)
        } else {
          max(55.0, perim / max(1.0, round(perim / 75.0)))
        }
        n_s <- max(1L, as.integer(ceiling(perim / step)))
        sf::st_line_sample(line_k, n = n_s, type = "regular")
      })
      pts_wgs <- sf::st_transform(do.call(c, pts_m_list), 4326L)
      xy <- sf::st_coordinates(pts_wgs)
      m <- nrow(xy)
      if (m > 0L) {
        groups <- c(groups, rep(i, m))
        lons <- c(lons, as.numeric(xy[, 1L]))
        lats <- c(lats, as.numeric(xy[, 2L]))
        labels <- c(labels, rep(lbl, m))
      }
    } else {
      pt <- suppressWarnings(sf::st_point_on_surface(g))
      xy <- sf::st_coordinates(pt)
      groups <- c(groups, i)
      lons <- c(lons, as.numeric(xy[1L, 1L]))
      lats <- c(lats, as.numeric(xy[1L, 2L]))
      labels <- c(labels, lbl)
    }
  }

  if (length(groups) == 0L) {
    return(0L)
  }

  wk_rs_attach_custom_pois(
    net$ptr,
    as.character(category)[1L],
    as.integer(groups),
    as.numeric(lons),
    as.numeric(lats),
    as.character(labels),
    as.numeric(max_snap_m)[1L],
    isTRUE(replace)
  )
}

#' Save a Network to a Portable `.wkw` Archive or Directory
#'
#' @param net A `wk_network` object.
#' @param path Output `.wkw`/`.zip` file path or directory path.
#' @return Invisibly returns the output path.
#' @export
wk_save <- function(net, path) {
  wk_assert_network(net)
  path <- as.character(path)[1L]
  modes <- wk_rs_modes(net$ptr)
  bbox <- wk_rs_bbox(net$ptr)
  manifest <- list(
    format = "wkwadrans-bundle",
    version = 1L,
    name = net$name,
    modes = as.list(modes),
    bbox = as.list(bbox)
  )

  is_archive <- grepl("\\.(wkw|zip)$", path, ignore.case = TRUE)
  if (!is_archive) {
    dir.create(path, recursive = TRUE, showWarnings = FALSE)
    for (m in modes) {
      writeBin(wk_rs_to_wkwg_gzip_bytes(net$ptr, m), file.path(path, paste0("graph-", m, ".bin.gz")))
    }
    writeBin(wk_rs_pois_to_json_bytes(net$ptr), file.path(path, "pois.json"))
    jsonlite::write_json(manifest, file.path(path, "manifest.json"), auto_unbox = TRUE, pretty = TRUE)
    return(invisible(path))
  }

  dir.create(dirname(path), recursive = TRUE, showWarnings = FALSE)
  stage <- tempfile("wkw_stage_")
  dir.create(stage, recursive = TRUE)
  on.exit(unlink(stage, recursive = TRUE), add = TRUE)

  files <- character(0L)
  jsonlite::write_json(manifest, file.path(stage, "manifest.json"), auto_unbox = TRUE)
  files <- c(files, "manifest.json")
  for (m in modes) {
    fn <- paste0("graph-", m, ".bin.gz")
    writeBin(wk_rs_to_wkwg_gzip_bytes(net$ptr, m), file.path(stage, fn))
    files <- c(files, fn)
  }
  writeBin(wk_rs_pois_to_json_bytes(net$ptr), file.path(stage, "pois.json"))
  files <- c(files, "pois.json")

  abs_out <- normalizePath(path, mustWork = FALSE)
  if (file.exists(abs_out)) unlink(abs_out)
  old_wd <- getwd()
  on.exit(setwd(old_wd), add = TRUE, after = FALSE)
  setwd(stage)
  status <- utils::zip(abs_out, files = files, flags = "-q")
  if (!identical(as.integer(status), 0L)) {
    stop("Failed to write .wkw zip archive (ensure a `zip` utility is available on PATH).", call. = FALSE)
  }
  invisible(path)
}
