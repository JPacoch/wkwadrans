# Contributing to w kwadrans

Thank you for your interest in contributing! This repository is a monorepo containing the Polish 15-minute city web app, the shared Rust routing core, the Python and R GIS libraries, and the QGIS plugin.

## Repository Layout

- `apps/web/` - 10-city Polish web application (Vite, React 19, TypeScript, Tailwind CSS, Canvas 2D)
- `crates/wkwadrans-core/` - Shared Rust routing engine, `WKWG` binary codec, and native `.osm.pbf` builder
- `packages/python/` - Python GIS package (`wkwadrans`, PyO3 + `maturin` + GeoPandas)
- `packages/r/` - R GIS package (`wkwadrans`, `extendr` + `sf`, live on [r-universe](https://jpacoch.r-universe.dev/wkwadrans), CRAN-ready)
- `packages/qgis/` - QGIS 3.28+ & 4.0+ Plugin & Processing Provider (hybrid pure-Python WKWG + Rust accelerator)
- `docs/` - Shared format and architecture documentation

---

## Local Development & Testing

### 1. Web App (`apps/web/`)

Requires [Bun](https://bun.sh/).

```bash
cd apps/web
bun install
bun run dev          # Local dev server
bun run typecheck    # TypeScript check
bun run test         # Vitest suite (includes all 10 cities)
bun run build        # Production bundle
```

To rebuild OpenStreetMap city datasets (requires [uv](https://docs.astral.sh/uv/)):

```bash
cd apps/web
uv run scripts/build_data.py --city bydgoszcz
```

### 2. Rust Core (`crates/wkwadrans-core/`)

Requires a stable Rust toolchain (`rustup`).

```bash
cargo test --manifest-path crates/wkwadrans-core/Cargo.toml --release
```

### 3. Python Package (`packages/python/`)

Requires Rust + [uv](https://docs.astral.sh/uv/).

```bash
cd packages/python
uv sync --extra dev --no-install-project
uv run --no-sync maturin develop --release
uv run --no-sync pytest -v
```

*(From the repository root you can also run `uv run --directory packages/python --no-sync pytest -v`.)*

### 4. R Package (`packages/r/`)

Requires R (`>= 4.1`), `sf`, and a Rust toolchain. After editing `crates/wkwadrans-core/`, sync it into `packages/r/` first:

```bash
bash packages/r/tools/sync-core.sh
# Build offline CRAN vendor archive & run full CRAN check:
bash packages/r/tools/vendor.sh
R CMD build --no-manual packages/r
R CMD check --as-cran --no-manual wkwadrans_*.tar.gz
```

### 5. QGIS Plugin (`packages/qgis/`)

```bash
# Run pure-Python engine & Rust parity tests
uv run --directory packages/python --no-sync pytest ../qgis/tests/test_engine_and_parity.py -v

# Build clean QGIS plugin ZIP archive
python3 packages/qgis/scripts/package_plugin.py
```

---

## Versioning & Release Tags

Because multiple products share one repository, each product uses its own Git tag prefix so releases never collide:

| Component | Tag Pattern | Triggered Automation |
| :--- | :--- | :--- |
| **Web App** | `vX.Y.Z` (e.g. `v0.2.0`) | `.github/workflows/release.yml` + Vercel production deploy & footer version |
| **Python Package** | `py-vX.Y.Z` (e.g. `py-v0.1.0`) | `.github/workflows/publish-python.yml` (Linux/macOS/Windows wheels + sdist → PyPI & GitHub Release) |
| **Rust Core** *(future)* | `core-vX.Y.Z` | crates.io release |
| **QGIS Plugin** | `qgis-vX.Y.Z` (e.g. `qgis-v0.1.0`) | `.github/workflows/release-qgis.yml` (headless QGIS LTR tests + `wkwadrans_qgis-*.zip` -> GitHub Release) |
| **R Package** | `r-vX.Y.Z` (e.g. `r-v0.1.0`) | `.github/workflows/release-r.yml` (Linux/macOS/Windows `--as-cran` check + offline CRAN tarball -> GitHub Release; binaries built automatically by [r-universe](https://jpacoch.r-universe.dev/wkwadrans)) |

---

## Guidelines

- **Web App UI copy (`apps/web/`):** all user-facing text must be written in natural, idiomatic Polish.
- **SDK / Libraries (`crates/`, `packages/`):** public APIs, docstrings, and documentation are in English.
- Run the relevant test suites (`bun run test && bun run build`, `cargo test`, `pytest`) before opening a Pull Request.
- Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
