find_monorepo_web_data <- function(city) {
  cur <- getwd()
  for (depth in seq_len(6L)) {
    cand <- file.path(cur, "apps", "web", "public", "data", city)
    if (file.exists(file.path(cand, "graph-walk.bin.gz"))) return(cand)
    parent <- dirname(cur)
    if (identical(parent, cur)) break
    cur <- parent
  }
  NULL
}

test_that("real Bydgoszcz WKWG binary bundle routes and deduplicates parks", {
  byd_dir <- find_monorepo_web_data("bydgoszcz")
  skip_if(is.null(byd_dir), "monorepo apps/web/public/data/bydgoszcz not present")

  net <- wk_load(byd_dir)
  res <- wk_reach(net, 18.00028, 53.12195, mode = "walk", minutes = 15)
  s <- summary(res)
  expect_gt(s$edge_count, 2000L)
  expect_gt(s$reached_km, 30.0)
  expect_gt(s$category_counts[["coffee"]], 5L)

  pois <- wk_pois(res)
  expect_equal(length(unique(pois$entity_id)), nrow(pois))

  # Single bike .bin.gz under arbitrary filename detects mode from WKWG header
  tmp_bin <- tempfile(fileext = ".bin.gz")
  on.exit(unlink(tmp_bin), add = TRUE)
  file.copy(file.path(byd_dir, "graph-bike.bin.gz"), tmp_bin)
  net_bike <- wk_load(tmp_bin)
  res_bike <- wk_reach(net_bike, 18.00028, 53.12195, mode = "bike", minutes = 10)
  expect_gt(summary(res_bike)$edge_count, 1000L)
})
