# Polite Nominatim & Overpass API helpers using Rust OSM classifiers

WK_USER_AGENT <- "wkwadrans-r/0.1.0 (+https://github.com/JPacoch/wkwadrans)"
WK_NOMINATIM_URL <- "https://nominatim.openstreetmap.org/search"
WK_OVERPASS_MIRRORS <- c(
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
)
WK_MAX_OVERPASS_AREA_KM2 <- 2500.0

wk_default_cache_dir <- function() {
  tools::R_user_dir("wkwadrans", which = "cache")
}

wk_simple_hash <- function(text) {
  tmp <- tempfile("wk_hash_")
  on.exit(unlink(tmp), add = TRUE)
  writeBin(charToRaw(as.character(text)[1L]), tmp)
  substr(unname(tools::md5sum(tmp)), 1L, 16L)
}

wk_geocode_place_boundary <- function(place, cache_dir = NULL, use_cache = TRUE) {
  cdir <- file.path(if (is.null(cache_dir)) wk_default_cache_dir() else cache_dir, "nominatim")
  key <- wk_simple_hash(tolower(trimws(place)))
  cache_file <- file.path(cdir, paste0(key, ".json"))

  chosen <- NULL
  if (isTRUE(use_cache) && file.exists(cache_file)) {
    chosen <- jsonlite::fromJSON(cache_file, simplifyVector = FALSE)
  }

  if (is.null(chosen)) {
    req <- httr2::request(WK_NOMINATIM_URL)
    req <- httr2::req_user_agent(req, WK_USER_AGENT)
    req <- httr2::req_headers(req, `Accept-Language` = "en,pl")
    req <- httr2::req_url_query(
      req,
      q = place,
      format = "jsonv2",
      polygon_geojson = 1L,
      limit = 5L
    )
    req <- httr2::req_timeout(req, 30)
    resp <- httr2::req_perform(req)
    candidates <- httr2::resp_body_json(resp, simplifyVector = FALSE)
    if (length(candidates) == 0L) {
      stop(sprintf("Nominatim found no boundary matching '%s'.", place), call. = FALSE)
    }
    for (item in candidates) {
      gj <- item$geojson
      if (!is.null(gj) && isTRUE(gj$type %in% c("Polygon", "MultiPolygon"))) {
        chosen <- item
        break
      }
    }
    if (is.null(chosen)) chosen <- candidates[[1L]]
    if (isTRUE(use_cache)) {
      dir.create(cdir, recursive = TRUE, showWarnings = FALSE)
      jsonlite::write_json(chosen, cache_file, auto_unbox = TRUE)
    }
  }

  display_name <- if (!is.null(chosen$display_name)) as.character(chosen$display_name) else place
  bb <- chosen$boundingbox
  if (!is.null(chosen$geojson) && isTRUE(chosen$geojson$type %in% c("Polygon", "MultiPolygon"))) {
    gj_str <- jsonlite::toJSON(chosen$geojson, auto_unbox = TRUE)
    geom <- sf::st_read(gj_str, quiet = TRUE)
    b <- sf::st_bbox(geom)
    bbox <- c(as.numeric(b[["xmin"]]), as.numeric(b[["ymin"]]), as.numeric(b[["xmax"]]), as.numeric(b[["ymax"]]))
    return(list(display_name = display_name, bbox = bbox, sf = geom))
  }

  if (is.null(bb) || length(bb) != 4L) {
    stop(sprintf("Nominatim result for '%s' lacked geometry and boundingbox.", place), call. = FALSE)
  }
  bbox <- c(as.numeric(bb[[3L]]), as.numeric(bb[[1L]]), as.numeric(bb[[4L]]), as.numeric(bb[[2L]]))
  list(display_name = display_name, bbox = bbox, sf = NULL)
}

wk_build_overpass_query <- function(bbox, include_pois = TRUE, timeout_s = 120L) {
  w <- bbox[1L]; s <- bbox[2L]; e <- bbox[3L]; n <- bbox[4L]
  bb <- sprintf("%.5f,%.5f,%.5f,%.5f", s, w, n, e)
  parts <- c(
    sprintf("[out:json][timeout:%d];", as.integer(timeout_s)),
    "(",
    sprintf('  way["highway"]["highway"!~"^(motorway|motorway_link|proposed|construction|abandoned|razed|demolished|disused|raceway|bus_guideway)$"](%s);', bb)
  )
  if (isTRUE(include_pois)) {
    parts <- c(
      parts,
      sprintf('  nwr["amenity"~"^(cafe|restaurant|fast_food|bar|pub|pharmacy)$"](%s);', bb),
      sprintf('  nwr["shop"~"^(coffee|bakery|pastry|supermarket|convenience|greengrocer)$"](%s);', bb),
      sprintf('  nwr["leisure"~"^(park|garden|nature_reserve|playground)$"](%s);', bb),
      sprintf('  node["highway"="bus_stop"](%s);', bb),
      sprintf('  node["railway"="tram_stop"](%s);', bb),
      sprintf('  nwr["public_transport"~"^(platform|stop_position)$"](%s);', bb),
      sprintf('  node["entrance"](%s);', bb),
      sprintf('  node["barrier"~"^(gate|kissing_gate|stile|cycle_barrier|entrance|lift_gate)$"](%s);', bb)
    )
  }
  paste(c(parts, ");", "(._;>;);", "out body;"), collapse = "\n")
}

wk_fetch_overpass_json <- function(bbox, include_pois = TRUE, timeout_s = 120L) {
  w <- bbox[1L]; s <- bbox[2L]; e <- bbox[3L]; n <- bbox[4L]
  mid_lat <- 0.5 * (s + n)
  area_km2 <- ((e - w) * 111.32 * cos(mid_lat * pi / 180.0)) * ((n - s) * 110.574)
  if (area_km2 > WK_MAX_OVERPASS_AREA_KM2) {
    stop(sprintf(
      "Requested Overpass bbox is ~%.0f km^2 (limit %.0f km^2). Download a regional .osm.pbf and use wk_from_pbf().",
      area_km2, WK_MAX_OVERPASS_AREA_KM2
    ), call. = FALSE)
  }

  query <- wk_build_overpass_query(bbox, include_pois = include_pois, timeout_s = timeout_s)
  last_err <- NULL
  for (attempt in seq_len(4L)) {
    url <- WK_OVERPASS_MIRRORS[((attempt - 1L) %% length(WK_OVERPASS_MIRRORS)) + 1L]
    res <- tryCatch({
      req <- httr2::request(url)
      req <- httr2::req_user_agent(req, WK_USER_AGENT)
      req <- httr2::req_body_form(req, data = query)
      req <- httr2::req_timeout(req, as.numeric(timeout_s) + 30.0)
      resp <- httr2::req_perform(req)
      httr2::resp_body_json(resp, simplifyVector = FALSE)
    }, error = function(e) {
      last_err <<- e
      NULL
    })
    if (!is.null(res)) return(res)
    if (attempt < 4L) Sys.sleep(min(20, 2^attempt))
  }
  stop(sprintf("Failed to download OSM data from Overpass API: %s", conditionMessage(last_err)), call. = FALSE)
}

wk_is_entrance_tags <- function(tags) {
  bad <- c("no", "private", "military", "restricted")
  acc <- if (!is.null(tags$access)) as.character(tags$access) else ""
  ft <- if (!is.null(tags$foot)) as.character(tags$foot) else ""
  if (acc %in% bad || ft %in% bad) return(FALSE)
  if (!is.null(tags$entrance)) return(TRUE)
  bar <- if (!is.null(tags$barrier)) as.character(tags$barrier) else ""
  bar %in% c("gate", "kissing_gate", "stile", "cycle_barrier", "entrance", "lift_gate")
}

wk_build_network_from_overpass <- function(
  overpass_json,
  bbox,
  build_walk = TRUE,
  build_bike = TRUE,
  include_pois = TRUE,
  name = "overpass"
) {
  w <- bbox[1L]; s <- bbox[2L]; e <- bbox[3L]; n <- bbox[4L]
  in_bbox <- function(lo, la) lo >= w && lo <= e && la >= s && la <= n
  elements <- overpass_json$elements
  if (is.null(elements) || length(elements) == 0L) {
    stop("Overpass response contained no OSM elements.", call. = FALSE)
  }

  # 1. Index nodes
  node_env <- new.env(hash = TRUE, parent = emptyenv())
  poi_cat <- character(0L); poi_lon <- numeric(0L); poi_lat <- numeric(0L)
  poi_name <- character(0L); poi_kind <- integer(0L); poi_stop <- logical(0L)
  ent_lon <- numeric(0L); ent_lat <- numeric(0L)

  for (el in elements) {
    if (!identical(el$type, "node")) next
    nid_str <- as.character(el$id)
    lo <- as.numeric(el$lon); la <- as.numeric(el$lat)
    node_env[[nid_str]] <- c(as.numeric(el$id), lo, la)

    tags <- el$tags
    if (is.null(tags) || !isTRUE(include_pois) || !in_bbox(lo, la)) next
    if (wk_is_entrance_tags(tags)) {
      ent_lon <- c(ent_lon, lo); ent_lat <- c(ent_lat, la)
    }
    if (identical(tags$public_transport, "stop_position")) {
      if (identical(tags$bus, "yes") || identical(tags$tram, "yes")) {
        poi_cat <- c(poi_cat, "transit")
        poi_lon <- c(poi_lon, lo); poi_lat <- c(poi_lat, la)
        poi_name <- c(poi_name, if (!is.null(tags$name)) trimws(as.character(tags$name)) else "")
        poi_kind <- c(poi_kind, 2L); poi_stop <- c(poi_stop, TRUE)
      }
    } else {
      ks <- names(tags)
      vs <- vapply(tags, as.character, character(1L))
      cat_hit <- wk_rs_classify_poi_tags(ks, vs)
      if (!is.null(cat_hit)) {
        poi_cat <- c(poi_cat, cat_hit)
        poi_lon <- c(poi_lon, lo); poi_lat <- c(poi_lat, la)
        poi_name <- c(poi_name, if (!is.null(tags$name)) trimws(as.character(tags$name)) else "")
        poi_kind <- c(poi_kind, 2L); poi_stop <- c(poi_stop, FALSE)
      }
    }
  }

  # 2. Extract ways and closed-way POIs/parks
  way_head <- c(0L)
  way_node_id <- numeric(0L); way_node_lon <- numeric(0L); way_node_lat <- numeric(0L)
  way_walk_speed <- numeric(0L); way_bike_speed <- numeric(0L)
  way_bike_fwd <- logical(0L); way_bike_bwd <- logical(0L); way_class <- integer(0L)

  park_head <- c(0L)
  park_ring_lon <- numeric(0L); park_ring_lat <- numeric(0L)
  park_name <- character(0L); park_leisure <- character(0L)

  for (el in elements) {
    if (!identical(el$type, "way")) next
    nrefs <- el$nodes
    if (is.null(nrefs) || length(nrefs) < 2L) next
    pts <- lapply(nrefs, function(r) node_env[[as.character(r)]])
    pts <- pts[!vapply(pts, is.null, logical(1L))]
    if (length(pts) < 2L) next

    ids <- vapply(pts, `[`, numeric(1L), 1L)
    los <- vapply(pts, `[`, numeric(1L), 2L)
    las <- vapply(pts, `[`, numeric(1L), 3L)
    if (!any(los >= w & los <= e & las >= s & las <= n)) next

    tags <- el$tags
    if (is.null(tags)) next
    ks <- names(tags)
    vs <- vapply(tags, as.character, character(1L))

    if (!is.null(tags$highway)) {
      ws <- if (isTRUE(build_walk)) wk_rs_eval_walk_tags(ks, vs) else NULL
      bi <- if (isTRUE(build_bike)) wk_rs_eval_bike_tags(ks, vs) else NULL
      if (!is.null(ws) || !is.null(bi)) {
        way_node_id <- c(way_node_id, ids)
        way_node_lon <- c(way_node_lon, los)
        way_node_lat <- c(way_node_lat, las)
        way_head <- c(way_head, length(way_node_lon))
        way_walk_speed <- c(way_walk_speed, if (is.null(ws)) NA_real_ else as.numeric(ws))
        way_bike_speed <- c(way_bike_speed, if (is.null(bi)) NA_real_ else as.numeric(bi$speed))
        way_bike_fwd <- c(way_bike_fwd, if (is.null(bi)) FALSE else isTRUE(bi$fwd))
        way_bike_bwd <- c(way_bike_bwd, if (is.null(bi)) FALSE else isTRUE(bi$bwd))
        way_class <- c(way_class, wk_rs_road_class_of(as.character(tags$highway)))
      }
    }

    if (isTRUE(include_pois)) {
      cat_hit <- wk_rs_classify_poi_tags(ks, vs)
      if (!is.null(cat_hit)) {
        is_closed <- length(ids) >= 4L && ids[1L] == ids[length(ids)]
        nm <- if (!is.null(tags$name)) trimws(as.character(tags$name)) else ""
        if (identical(cat_hit, "parks") && is_closed) {
          park_ring_lon <- c(park_ring_lon, los)
          park_ring_lat <- c(park_ring_lat, las)
          park_head <- c(park_head, length(park_ring_lon))
          park_name <- c(park_name, nm)
          park_leisure <- c(park_leisure, if (!is.null(tags$leisure)) as.character(tags$leisure) else "park")
        } else if (is_closed) {
          m <- length(ids) - 1L
          clo <- mean(los[seq_len(m)]); cla <- mean(las[seq_len(m)])
          if (in_bbox(clo, cla)) {
            poi_cat <- c(poi_cat, cat_hit)
            poi_lon <- c(poi_lon, clo); poi_lat <- c(poi_lat, cla)
            poi_name <- c(poi_name, nm)
            poi_kind <- c(poi_kind, 0L); poi_stop <- c(poi_stop, FALSE)
          }
        } else if (identical(cat_hit, "transit") && identical(tags$public_transport, "platform")) {
          mid <- as.integer(length(ids) / 2L) + 1L
          if (in_bbox(los[mid], las[mid])) {
            poi_cat <- c(poi_cat, "transit")
            poi_lon <- c(poi_lon, los[mid]); poi_lat <- c(poi_lat, las[mid])
            poi_name <- c(poi_name, nm)
            poi_kind <- c(poi_kind, 1L); poi_stop <- c(poi_stop, FALSE)
          }
        }
      }
    }
  }

  ptr <- wk_rs_from_osm_raw(
    as.integer(way_head),
    as.numeric(way_node_id),
    as.numeric(way_node_lon),
    as.numeric(way_node_lat),
    as.numeric(way_walk_speed),
    as.numeric(way_bike_speed),
    as.logical(way_bike_fwd),
    as.logical(way_bike_bwd),
    as.integer(way_class),
    as.character(poi_cat),
    as.numeric(poi_lon),
    as.numeric(poi_lat),
    as.character(poi_name),
    as.integer(poi_kind),
    as.logical(poi_stop),
    as.integer(park_head),
    as.numeric(park_ring_lon),
    as.numeric(park_ring_lat),
    as.character(park_name),
    as.character(park_leisure),
    as.numeric(ent_lon),
    as.numeric(ent_lat),
    as.numeric(bbox),
    isTRUE(build_walk),
    isTRUE(build_bike),
    isTRUE(include_pois)
  )
  wk_new_network(ptr, name = name, source = "overpass")
}
