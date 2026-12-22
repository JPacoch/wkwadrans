# Network constructors: wk_load, wk_load_city, wk_from_place, wk_from_boundary, wk_from_pbf, wk_from_edges

WK_DEFAULT_CITY_BASE_URL <- "https://wkwadrans.jakubpacocha.com/data"
WK_WALK_DEFAULT_KMH <- 4.8
WK_BIKE_DEFAULT_KMH <- 15.0

wk_read_raw <- function(path) {
  readBin(path, what = "raw", n = file.info(path)$size)
}

wk_normalize_modes <- function(modes) {
  m <- tolower(trimws(as.character(modes)))
  build_walk <- any(m %in% c("walk", "walking", "foot", "pedestrian"))
  build_bike <- any(m %in% c("bike", "bicycle", "cycling"))
  if (!build_walk && !build_bike) {
    stop("`modes` must include 'walk' and/or 'bike'.", call. = FALSE)
  }
  list(walk = build_walk, bike = build_bike)
}

wk_pad_bbox_meters <- function(bbox, buffer_m) {
  if (!is.finite(buffer_m) || buffer_m <= 0) return(bbox)
  w <- bbox[1L]; s <- bbox[2L]; e <- bbox[3L]; n <- bbox[4L]
  mid_lat <- 0.5 * (s + n)
  dlat <- buffer_m / 110574.0
  dlon <- buffer_m / max(1000.0, 111320.0 * cos(mid_lat * pi / 180.0))
  c(w - dlon, s - dlat, e + dlon, n + dlat)
}

wk_resolve_boundary_bbox <- function(boundary, crs = 4326L) {
  if (is.numeric(boundary) && length(boundary) == 4L) {
    w <- boundary[1L]; s <- boundary[2L]; e <- boundary[3L]; n <- boundary[4L]
    if (!identical(crs, 4326L) && !identical(crs, 4326) &&
        !(is.character(crs) && toupper(crs) %in% c("EPSG:4326", "WGS84"))) {
      poly <- sf::st_as_sfc(sf::st_bbox(c(xmin = w, ymin = s, xmax = e, ymax = n), crs = crs))
      b <- sf::st_bbox(sf::st_transform(poly, 4326L))
      return(list(
        bbox = c(as.numeric(b[["xmin"]]), as.numeric(b[["ymin"]]), as.numeric(b[["xmax"]]), as.numeric(b[["ymax"]])),
        name = "bbox"
      ))
    }
    return(list(bbox = c(as.numeric(w), as.numeric(s), as.numeric(e), as.numeric(n)), name = "bbox"))
  }

  if (is.character(boundary) && length(boundary) == 1L) {
    if (!file.exists(boundary)) {
      stop(sprintf("Boundary file not found: %s", boundary), call. = FALSE)
    }
    gdf <- sf::st_read(boundary, quiet = TRUE)
    if (nrow(gdf) == 0L) stop("Boundary file contains no geometries.", call. = FALSE)
    if (!is.na(sf::st_crs(gdf)) && sf::st_crs(gdf) != sf::st_crs(4326L)) {
      gdf <- sf::st_transform(gdf, 4326L)
    }
    b <- sf::st_bbox(gdf)
    return(list(
      bbox = c(as.numeric(b[["xmin"]]), as.numeric(b[["ymin"]]), as.numeric(b[["xmax"]]), as.numeric(b[["ymax"]])),
      name = tools::file_path_sans_ext(basename(boundary))
    ))
  }

  if (inherits(boundary, "sf") || inherits(boundary, "sfc") || inherits(boundary, "sfg")) {
    obj <- if (inherits(boundary, "sfg")) sf::st_sfc(boundary, crs = crs) else boundary
    if (!is.na(sf::st_crs(obj)) && sf::st_crs(obj) != sf::st_crs(4326L)) {
      obj <- sf::st_transform(obj, 4326L)
    }
    b <- sf::st_bbox(obj)
    return(list(
      bbox = c(as.numeric(b[["xmin"]]), as.numeric(b[["ymin"]]), as.numeric(b[["xmax"]]), as.numeric(b[["ymax"]])),
      name = "boundary"
    ))
  }

  stop(
    "`boundary` must be a vector file path (.shp/.gpkg/.geojson), an `sf`/`sfc`/`sfg` object, or numeric c(west, south, east, north).",
    call. = FALSE
  )
}

#' Load a Saved Network Archive, Directory, or WKWG Binary Graph
#'
#' @param path Path to a `.wkw`/`.zip` archive saved with [wk_save()], a city data
#'   directory containing `graph-walk.bin.gz` / `graph-bike.bin.gz` / `pois.json`,
#'   or a single `.bin.gz`/`.bin` WKWG graph file.
#' @param name Optional override name.
#' @return A `wk_network` object.
#' @export
wk_load <- function(path, name = NULL) {
  path <- as.character(path)[1L]
  if (!file.exists(path)) {
    stop(sprintf("Network path not found: %s", path), call. = FALSE)
  }

  if (dir.exists(path)) {
    w_p <- file.path(path, "graph-walk.bin.gz")
    if (!file.exists(w_p)) w_p <- file.path(path, "graph-walk.bin")
    b_p <- file.path(path, "graph-bike.bin.gz")
    if (!file.exists(b_p)) b_p <- file.path(path, "graph-bike.bin")
    p_p <- file.path(path, "pois.json")
    m_p <- file.path(path, "manifest.json")

    walk_b <- if (file.exists(w_p)) wk_read_raw(w_p) else NULL
    bike_b <- if (file.exists(b_p)) wk_read_raw(b_p) else NULL
    pois_b <- if (file.exists(p_p)) wk_read_raw(p_p) else NULL
    m_name <- basename(normalizePath(path))
    if (file.exists(m_p)) {
      mf <- jsonlite::fromJSON(m_p)
      if (!is.null(mf$name)) m_name <- as.character(mf$name)
    }
    ptr <- wk_rs_from_wkwg_bytes(walk_b, bike_b, pois_b)
    return(wk_new_network(ptr, name = if (is.null(name)) m_name else name, source = path))
  }

  if (grepl("\\.(wkw|zip)$", path, ignore.case = TRUE)) {
    stage <- tempfile("wkw_unzip_")
    dir.create(stage, recursive = TRUE)
    on.exit(unlink(stage, recursive = TRUE), add = TRUE)
    utils::unzip(path, exdir = stage)
    return(wk_load(stage, name = if (is.null(name)) tools::file_path_sans_ext(basename(path)) else name))
  }

  ptr <- wk_rs_from_single_wkwg_bytes(wk_read_raw(path))
  wk_new_network(ptr, name = if (is.null(name)) tools::file_path_sans_ext(basename(path)) else name, source = path)
}

#' Load a Prebuilt Polish City Pack
#'
#' Downloads and caches one of the 10 prebuilt Polish city bundles
#' (`bydgoszcz`, `warszawa`, `krakow`, `wroclaw`, `poznan`, `trojmiasto`,
#' `lodz`, `szczecin`, `lublin`, `bialystok`). For any other city worldwide,
#' use [wk_from_place()], [wk_from_boundary()], or [wk_from_pbf()].
#'
#' @param city City slug (see [wk_polish_cities()]).
#' @param modes Character vector containing `"walk"` and/or `"bike"`.
#' @param data_dir Optional local directory containing prebuilt city folders.
#' @param base_url Remote base URL for city packs.
#' @param cache_dir Optional local cache directory (defaults to [tools::R_user_dir()]).
#' @return A `wk_network` object.
#' @export
#' @examples
#' \donttest{
#' if (interactive()) {
#'   net <- wk_load_city("bydgoszcz", modes = "walk")
#'   res <- wk_reach(net, 18.00028, 53.12195)
#'   summary(res)
#' }
#' }
wk_load_city <- function(
  city,
  modes = c("walk", "bike"),
  data_dir = NULL,
  base_url = "https://wkwadrans.jakubpacocha.com/data",
  cache_dir = NULL
) {
  slug <- tolower(trimws(as.character(city)[1L]))
  if (!(slug %in% wk_polish_cities())) {
    stop(sprintf(
      "Unknown prebuilt city '%s'. Available: %s. For any other city worldwide, use wk_from_place() or wk_from_boundary().",
      city, paste(wk_polish_cities(), collapse = ", ")
    ), call. = FALSE)
  }
  ms <- wk_normalize_modes(modes)

  local_dir <- NULL
  if (!is.null(data_dir)) {
    cand <- file.path(data_dir, slug)
    local_dir <- if (dir.exists(cand)) cand else data_dir
  } else {
    # Check monorepo apps/web/public/data/<slug> if running inside a local checkout
    cur <- getwd()
    for (depth in seq_len(5L)) {
      cand <- file.path(cur, "apps", "web", "public", "data", slug)
      if (file.exists(file.path(cand, "graph-walk.bin.gz"))) {
        local_dir <- cand
        break
      }
      parent <- dirname(cur)
      if (identical(parent, cur)) break
      cur <- parent
    }
  }

  if (!is.null(local_dir) &&
      (file.exists(file.path(local_dir, "graph-walk.bin.gz")) ||
       file.exists(file.path(local_dir, "graph-bike.bin.gz")))) {
    walk_b <- if (ms$walk && file.exists(file.path(local_dir, "graph-walk.bin.gz"))) {
      wk_read_raw(file.path(local_dir, "graph-walk.bin.gz"))
    } else NULL
    bike_b <- if (ms$bike && file.exists(file.path(local_dir, "graph-bike.bin.gz"))) {
      wk_read_raw(file.path(local_dir, "graph-bike.bin.gz"))
    } else NULL
    pois_b <- if (file.exists(file.path(local_dir, "pois.json"))) {
      wk_read_raw(file.path(local_dir, "pois.json"))
    } else NULL
    ptr <- wk_rs_from_wkwg_bytes(walk_b, bike_b, pois_b)
    return(wk_new_network(ptr, name = slug, source = local_dir))
  }

  cdir <- file.path(if (is.null(cache_dir)) wk_default_cache_dir() else cache_dir, "cities", slug)
  dir.create(cdir, recursive = TRUE, showWarnings = FALSE)
  origin <- sub("/+$", "", base_url)

  needed <- c("pois.json")
  if (ms$walk) needed <- c(needed, "graph-walk.bin.gz")
  if (ms$bike) needed <- c(needed, "graph-bike.bin.gz")

  for (fn in needed) {
    target <- file.path(cdir, fn)
    if (file.exists(target) && isTRUE(file.info(target)$size > 0)) next
    req <- httr2::request(paste0(origin, "/", slug, "/", fn))
    req <- httr2::req_user_agent(req, WK_USER_AGENT)
    req <- httr2::req_timeout(req, 120)
    resp <- httr2::req_perform(req)
    tmp <- paste0(target, ".part")
    writeBin(httr2::resp_body_raw(resp), tmp)
    file.rename(tmp, target)
  }

  walk_b <- if (ms$walk) wk_read_raw(file.path(cdir, "graph-walk.bin.gz")) else NULL
  bike_b <- if (ms$bike) wk_read_raw(file.path(cdir, "graph-bike.bin.gz")) else NULL
  pois_b <- if (file.exists(file.path(cdir, "pois.json"))) wk_read_raw(file.path(cdir, "pois.json")) else NULL
  ptr <- wk_rs_from_wkwg_bytes(walk_b, bike_b, pois_b)
  wk_new_network(ptr, name = slug, source = paste0(origin, "/", slug))
}

#' Build a Network Offline From an OpenStreetMap `.osm.pbf` File
#'
#' Uses the native multi-threaded Rust `.osm.pbf` parser inside `wkwadrans-core`
#' with zero external C++ dependencies.
#'
#' @param pbf_path Path to a local `.osm.pbf` file (e.g. from Geofabrik).
#' @param boundary Vector file path (`.shp`, `.gpkg`, `.geojson`), `sf`/`sfc` polygon,
#'   or numeric bbox `c(west, south, east, north)`.
#' @param modes Character vector containing `"walk"` and/or `"bike"`.
#' @param include_pois Whether to extract and pre-snap OSM POIs and multi-entrance parks.
#' @param buffer_m Routing halo buffer around `boundary` in meters (`NULL` defaults to
#'   `1500` for walk-only or `3500` when bike is included).
#' @param crs CRS used if `boundary` is a plain numeric bbox (default `4326`).
#' @param name Optional network name.
#' @param n_threads Optional thread count.
#' @return A `wk_network` object.
#' @export
wk_from_pbf <- function(
  pbf_path,
  boundary,
  modes = c("walk", "bike"),
  include_pois = TRUE,
  buffer_m = NULL,
  crs = 4326L,
  name = NULL,
  n_threads = NULL
) {
  pbf_path <- as.character(pbf_path)[1L]
  if (!file.exists(pbf_path)) {
    stop(sprintf("OSM PBF file not found: %s", pbf_path), call. = FALSE)
  }
  ms <- wk_normalize_modes(modes)
  resolved <- wk_resolve_boundary_bbox(boundary, crs = crs)
  halo <- if (is.null(buffer_m)) (if (ms$bike) 3500.0 else 1500.0) else as.numeric(buffer_m)[1L]
  padded <- wk_pad_bbox_meters(resolved$bbox, halo)

  ptr <- wk_rs_from_pbf(
    normalizePath(pbf_path),
    as.numeric(padded),
    ms$walk,
    ms$bike,
    isTRUE(include_pois),
    wk_resolve_threads(n_threads)
  )
  wk_new_network(ptr, name = if (is.null(name)) resolved$name else name, source = pbf_path)
}

#' Build a Network From Any Vector Boundary or Bounding Box
#'
#' Accepts a Shapefile, GeoPackage, GeoJSON, `sf` polygon, or numeric bbox in any CRS.
#' Parses `pbf_path` offline when provided; otherwise downloads OpenStreetMap streets
#' and POIs for the buffered boundary via Overpass API and caches the `.wkw` bundle.
#'
#' @param boundary Vector file path, `sf`/`sfc`/`sfg` geometry, or `c(west, south, east, north)`.
#' @param modes Character vector containing `"walk"` and/or `"bike"`.
#' @param include_pois Whether to include OSM POIs and parks.
#' @param pbf_path Optional path to a local `.osm.pbf` file for offline extraction.
#' @param buffer_m Optional routing halo buffer in meters.
#' @param crs CRS used if `boundary` is a plain numeric bbox (default `4326`).
#' @param name Optional network name.
#' @param cache If `TRUE`, caches Overpass-built bundles locally.
#' @param cache_dir Optional cache directory.
#' @return A `wk_network` object.
#' @export
wk_from_boundary <- function(
  boundary,
  modes = c("walk", "bike"),
  include_pois = TRUE,
  pbf_path = NULL,
  buffer_m = NULL,
  crs = 4326L,
  name = NULL,
  cache = TRUE,
  cache_dir = NULL
) {
  if (!is.null(pbf_path)) {
    return(wk_from_pbf(
      pbf_path = pbf_path,
      boundary = boundary,
      modes = modes,
      include_pois = include_pois,
      buffer_m = buffer_m,
      crs = crs,
      name = name
    ))
  }

  ms <- wk_normalize_modes(modes)
  resolved <- wk_resolve_boundary_bbox(boundary, crs = crs)
  halo <- if (is.null(buffer_m)) (if (ms$bike) 3000.0 else 1500.0) else as.numeric(buffer_m)[1L]
  padded <- wk_pad_bbox_meters(resolved$bbox, halo)
  label <- if (is.null(name)) resolved$name else as.character(name)[1L]

  cdir <- file.path(if (is.null(cache_dir)) wk_default_cache_dir() else cache_dir, "overpass")
  key <- wk_simple_hash(sprintf(
    "%.4f,%.4f,%.4f,%.4f|%s|%s|%s",
    padded[1L], padded[2L], padded[3L], padded[4L], ms$walk, ms$bike, include_pois
  ))
  cache_file <- file.path(cdir, paste0(key, ".wkw"))
  if (isTRUE(cache) && file.exists(cache_file)) {
    return(wk_load(cache_file, name = label))
  }

  ov <- wk_fetch_overpass_json(padded, include_pois = include_pois)
  net <- wk_build_network_from_overpass(
    ov,
    padded,
    build_walk = ms$walk,
    build_bike = ms$bike,
    include_pois = include_pois,
    name = label
  )
  if (isTRUE(cache)) {
    dir.create(cdir, recursive = TRUE, showWarnings = FALSE)
    wk_save(net, cache_file)
  }
  net
}

#' Build a Network For Any City or Place Worldwide By Name
#'
#' Resolves `place` (e.g. `"Toruń, Poland"` or `"Ghent, Belgium"`) via Nominatim
#' and extracts its buffered street network and POIs via Overpass API or a local `.osm.pbf`.
#'
#' @param place Place name string.
#' @param modes Character vector containing `"walk"` and/or `"bike"`.
#' @param include_pois Whether to extract OSM POIs and parks.
#' @param pbf_path Optional path to a local `.osm.pbf` file.
#' @param buffer_m Optional routing halo buffer in meters.
#' @param cache Whether to cache Nominatim & Overpass results locally.
#' @param cache_dir Optional cache directory.
#' @return A `wk_network` object.
#' @export
#' @examples
#' \donttest{
#' if (interactive()) {
#'   net <- wk_from_place("Torun, Poland", modes = "walk")
#'   res <- wk_reach(net, 18.6042, 53.0102)
#'   summary(res)
#' }
#' }
wk_from_place <- function(
  place,
  modes = c("walk", "bike"),
  include_pois = TRUE,
  pbf_path = NULL,
  buffer_m = NULL,
  cache = TRUE,
  cache_dir = NULL
) {
  cdir <- if (is.null(cache_dir)) wk_default_cache_dir() else cache_dir
  geo <- wk_geocode_place_boundary(place, cache_dir = cdir, use_cache = cache)
  wk_from_boundary(
    boundary = geo$bbox,
    modes = modes,
    include_pois = include_pois,
    pbf_path = pbf_path,
    buffer_m = buffer_m,
    crs = 4326L,
    name = trimws(as.character(place)[1L]),
    cache = cache,
    cache_dir = cdir
  )
}

wk_parse_oneway <- function(val) {
  if (is.null(val) || length(val) == 0L || is.na(val)) return(c(TRUE, TRUE))
  if (is.logical(val)) return(if (isTRUE(val)) c(TRUE, FALSE) else c(TRUE, TRUE))
  s <- tolower(trimws(as.character(val)))
  if (s %in% c("yes", "1", "true", "f", "ft", "forward")) return(c(TRUE, FALSE))
  if (s %in% c("-1", "reverse", "t", "tf", "backward")) return(c(FALSE, TRUE))
  c(TRUE, TRUE)
}

#' Build a Network Directly From a Custom Street Layer (`sf` or Vector File)
#'
#' Ideal for urban-planning *"what if?"* scenario modeling (for example, adding a
#' proposed pedestrian bridge or fixing a broken sidewalk link). Shared endpoints
#' within ~1.1 m merge automatically into topological junctions.
#'
#' @param edges An `sf` object of `LINESTRING`/`MULTILINESTRING` geometries or a
#'   path to a vector file (`.shp`, `.gpkg`, `.geojson`).
#' @param mode Travel mode: `"walk"` (default) or `"bike"`.
#' @param speed_kmh Default travel speed in km/h (`NULL` uses `4.8` for walk, `15.0` for bike).
#' @param speed_col Optional column name with per-edge speeds in km/h.
#' @param oneway_col Optional column name with one-way flags (`"yes"`, `"-1"`, `"no"`, logical).
#' @param road_class_col Optional column name with integer road class (`0..3`).
#' @param prune_islands If `TRUE`, keeps only the largest connected component (default `FALSE`).
#' @param simplify_tol_m Optional Douglas-Peucker tolerance in meters (default `0`).
#' @param name Optional network name.
#' @return A `wk_network` object.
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
#' net
wk_from_edges <- function(
  edges,
  mode = "walk",
  speed_kmh = NULL,
  speed_col = NULL,
  oneway_col = NULL,
  road_class_col = NULL,
  prune_islands = FALSE,
  simplify_tol_m = 0,
  name = "custom"
) {
  gdf <- if (is.character(edges) && length(edges) == 1L) {
    if (identical(name, "custom")) name <- tools::file_path_sans_ext(basename(edges))
    sf::st_read(edges, quiet = TRUE)
  } else if (inherits(edges, "sf")) {
    edges
  } else if (inherits(edges, "sfc")) {
    sf::st_sf(geometry = edges)
  } else {
    stop("`edges` must be an `sf`/`sfc` object or a vector file path.", call. = FALSE)
  }

  if (nrow(gdf) == 0L) stop("`edges` contains no features.", call. = FALSE)
  work <- if (!is.na(sf::st_crs(gdf)) && sf::st_crs(gdf) != sf::st_crs(4326L)) {
    sf::st_transform(gdf, 4326L)
  } else {
    gdf
  }

  m_low <- tolower(trimws(as.character(mode)[1L]))
  default_kmh <- if (!is.null(speed_kmh)) {
    as.numeric(speed_kmh)[1L]
  } else if (m_low %in% c("bike", "bicycle", "cycling")) {
    WK_BIKE_DEFAULT_KMH
  } else {
    WK_WALK_DEFAULT_KMH
  }
  if (!is.finite(default_kmh) || default_kmh <= 0) {
    stop("`speed_kmh` must be > 0.", call. = FALSE)
  }

  # Explode MULTILINESTRING into individual LINESTRING rows preserving attributes
  lines_sf <- suppressWarnings(sf::st_cast(work, "LINESTRING"))
  has_speed <- !is.null(speed_col) && speed_col %in% names(lines_sf)
  has_ow <- !is.null(oneway_col) && oneway_col %in% names(lines_sf)
  has_cls <- !is.null(road_class_col) && road_class_col %in% names(lines_sf)

  n_lines <- nrow(lines_sf)
  edge_head <- integer(n_lines + 1L)
  coord_lon_list <- vector("list", n_lines)
  coord_lat_list <- vector("list", n_lines)
  speed_mps <- numeric(n_lines)
  allow_fwd <- logical(n_lines)
  allow_bwd <- logical(n_lines)
  road_class <- integer(n_lines)

  geom_col <- sf::st_geometry(lines_sf)
  cursor <- 0L
  for (i in seq_len(n_lines)) {
    edge_head[i] <- cursor
    xy <- sf::st_coordinates(geom_col[[i]])
    if (nrow(xy) >= 2L) {
      coord_lon_list[[i]] <- as.numeric(xy[, 1L])
      coord_lat_list[[i]] <- as.numeric(xy[, 2L])
      cursor <- cursor + nrow(xy)
    } else {
      coord_lon_list[[i]] <- numeric(0L)
      coord_lat_list[[i]] <- numeric(0L)
    }

    spd <- default_kmh
    if (has_speed && !is.na(lines_sf[[speed_col]][i]) && as.numeric(lines_sf[[speed_col]][i]) > 0) {
      spd <- as.numeric(lines_sf[[speed_col]][i])
    }
    speed_mps[i] <- spd / 3.6

    ow <- if (has_ow) wk_parse_oneway(lines_sf[[oneway_col]][i]) else c(TRUE, TRUE)
    allow_fwd[i] <- ow[1L]
    allow_bwd[i] <- ow[2L]

    cls <- if (has_cls && !is.na(lines_sf[[road_class_col]][i])) as.integer(lines_sf[[road_class_col]][i]) else 1L
    road_class[i] <- max(0L, min(3L, cls))
  }
  edge_head[n_lines + 1L] <- cursor

  ptr <- wk_rs_from_polylines(
    as.integer(edge_head),
    unlist(coord_lon_list, use.names = FALSE),
    unlist(coord_lat_list, use.names = FALSE),
    as.numeric(speed_mps),
    as.logical(allow_fwd),
    as.logical(allow_bwd),
    as.integer(road_class),
    as.character(mode)[1L],
    isTRUE(prune_islands),
    as.numeric(simplify_tol_m)[1L]
  )
  wk_new_network(ptr, name = name, source = "edges")
}
