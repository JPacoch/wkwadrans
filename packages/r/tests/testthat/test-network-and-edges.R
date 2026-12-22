test_that("custom street network supports urban-planning bridge scenario and CRS round-trip", {
  base_geoms <- sf::st_sfc(
    sf::st_linestring(matrix(c(18.000, 53.120, 18.003, 53.120), ncol = 2, byrow = TRUE)),
    sf::st_linestring(matrix(c(18.003, 53.120, 18.003, 53.122), ncol = 2, byrow = TRUE)),
    sf::st_linestring(matrix(c(18.005, 53.122, 18.008, 53.122), ncol = 2, byrow = TRUE)),
    crs = 4326
  )
  streets_before <- sf::st_sf(speed_kmh = c(4.8, 4.8, 4.8), geometry = base_geoms)

  # Save as GeoPackage in EPSG:2180 (PL-1992 metric CRS) to test file + CRS loading
  tmp_gpkg <- tempfile(fileext = ".gpkg")
  on.exit(unlink(tmp_gpkg), add = TRUE)
  sf::st_write(sf::st_transform(streets_before, 2180), tmp_gpkg, quiet = TRUE)

  net_before <- wk_from_edges(tmp_gpkg, mode = "walk", speed_col = "speed_kmh", prune_islands = FALSE)
  school <- sf::st_sf(
    name = "Primary School East",
    geometry = sf::st_sfc(sf::st_point(c(18.008, 53.122)), crs = 4326)
  )
  added <- wk_attach_pois(net_before, school, category = "school")
  expect_equal(added, 1L)

  res_before <- wk_reach(net_before, 18.000, 53.120, mode = "walk", minutes = 15)
  expect_equal(unname(summary(res_before)$category_counts[["school"]]), 0L)

  # Add pedestrian bridge linking east and west banks
  streets_after <- sf::st_sf(
    speed_kmh = c(4.8, 4.8, 4.8, 4.8),
    geometry = sf::st_sfc(
      base_geoms[[1]],
      base_geoms[[2]],
      base_geoms[[3]],
      sf::st_linestring(matrix(c(18.003, 53.122, 18.005, 53.122), ncol = 2, byrow = TRUE)),
      crs = 4326
    )
  )
  net_after <- wk_from_edges(streets_after, mode = "walk", speed_col = "speed_kmh", prune_islands = FALSE)
  wk_attach_pois(net_after, school, category = "school")
  res_after <- wk_reach(net_after, 18.000, 53.120, mode = "walk", minutes = 15)
  expect_equal(unname(summary(res_after)$category_counts[["school"]]), 1L)
  expect_gt(summary(res_after)$reached_km, summary(res_before)$reached_km)

  # Multi-ring buffer & concave isochrones + 4-layer GPKG export
  iso_buf <- wk_isochrones(res_after, minutes = c(5, 15), method = "buffer", buffer_m = 45)
  expect_equal(nrow(iso_buf), 2L)
  expect_lt(iso_buf$area_km2[1], iso_buf$area_km2[2])

  iso_conc <- wk_isochrones(res_after, minutes = 15, method = "concave", crs = 2180)
  expect_equal(sf::st_crs(iso_conc)$epsg, 2180)

  out_gpkg <- tempfile(fileext = ".gpkg")
  on.exit(unlink(out_gpkg), add = TRUE)
  wk_write_gpkg(res_after, out_gpkg)
  expect_setequal(sf::st_layers(out_gpkg)$name, c("origin", "edges", "isochrones", "pois"))
})

test_that("one-way walk edges, polygon POI deduplication, batch scoring, OD matrix, and .wkw archive work", {
  # Directed one-way street
  oneway_sf <- sf::st_sf(
    oneway = "yes",
    geometry = sf::st_sfc(
      sf::st_linestring(matrix(c(18.000, 53.120, 18.002, 53.120), ncol = 2, byrow = TRUE)),
      crs = 4326
    )
  )
  net_ow <- wk_from_edges(oneway_sf, mode = "walk", oneway_col = "oneway", prune_islands = FALSE)
  expect_equal(nrow(wk_edges(wk_reach(net_ow, 18.000, 53.120, minutes = 10))), 1L)
  expect_equal(nrow(wk_edges(wk_reach(net_ow, 18.002, 53.120, minutes = 10))), 0L)

  # Grid network with multi-entrance polygon campus
  grid_sf <- sf::st_sf(
    geometry = sf::st_sfc(
      sf::st_linestring(matrix(c(18.000, 53.120, 18.004, 53.120), ncol = 2, byrow = TRUE)),
      sf::st_linestring(matrix(c(18.004, 53.120, 18.004, 53.123), ncol = 2, byrow = TRUE)),
      sf::st_linestring(matrix(c(18.004, 53.123, 18.000, 53.123), ncol = 2, byrow = TRUE)),
      sf::st_linestring(matrix(c(18.000, 53.123, 18.000, 53.120), ncol = 2, byrow = TRUE)),
      crs = 4326
    )
  )
  net <- wk_from_edges(grid_sf, mode = "walk", prune_islands = FALSE)
  campus_poly <- sf::st_polygon(list(matrix(
    c(18.0005, 53.1205, 18.0035, 53.1205, 18.0035, 53.1225, 18.0005, 53.1225, 18.0005, 53.1205),
    ncol = 2, byrow = TRUE
  )))
  campus_sf <- sf::st_sf(name = "Central Campus", geometry = sf::st_sfc(campus_poly, crs = 4326))
  n_pts <- wk_attach_pois(net, campus_sf, category = "campus", perimeter_step_m = 100)
  expect_gte(n_pts, 4L)

  res <- wk_reach(net, 18.000, 53.120, minutes = 15)
  # Counted strictly once despite >= 4 perimeter access points
  expect_equal(unname(summary(res)$category_counts[["campus"]]), 1L)
  expect_equal(nrow(wk_pois(res, categories = "campus")), 1L)

  # Batch score in EPSG:2180 + OD matrix + save/load round-trip
  pts_2180 <- sf::st_transform(
    sf::st_sf(
      pid = c("A", "B"),
      geometry = sf::st_sfc(sf::st_point(c(18.000, 53.120)), sf::st_point(c(18.004, 53.123)), crs = 4326)
    ),
    2180
  )
  scored <- wk_score_points(net, pts_2180, mode = "walk", minutes = 15, n_threads = 2L)
  expect_equal(sf::st_crs(scored)$epsg, 2180)
  expect_true(all(scored$walk_15m_snapped))
  expect_true(all(scored$walk_15m_campus_count == 1L))

  od <- wk_travel_time_matrix(
    net, pts_2180, pts_2180,
    mode = "walk", max_minutes = 15, origin_id_col = "pid", dest_id_col = "pid", n_threads = 2L
  )
  expect_equal(nrow(od), 4L)

  archive <- tempfile(fileext = ".wkw")
  on.exit(unlink(archive), add = TRUE)
  wk_save(net, archive)
  reloaded <- wk_load(archive)
  res2 <- wk_reach(reloaded, 18.000, 53.120, minutes = 15)
  expect_equal(unname(summary(res2)$category_counts[["campus"]]), 1L)
})
