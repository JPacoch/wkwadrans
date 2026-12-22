#!/usr/bin/env bash
# Prepare a 100% offline CRAN-ready vendor.tar.xz archive inside packages/r/src/rust/.
# Run before `R CMD build packages/r` when preparing a CRAN submission tarball.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
R_PKG_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
RUST_DIR="${R_PKG_DIR}/src/rust"

bash "${SCRIPT_DIR}/sync-core.sh"

cd "${RUST_DIR}"
rm -rf vendor vendor.tar.xz vendor-config.toml
cargo vendor --locked vendor > vendor-config.toml

# Deterministic xz archive (preserve .cargo-checksum.json integrity)
TAR_FLAGS=()
if tar --version 2>/dev/null | grep -qi gnu; then
  TAR_FLAGS+=(--sort=name --mtime='UTC 2025-01-01' --owner=0 --group=0 --numeric-owner)
fi
XZ_OPT="${XZ_OPT:--9e}" tar "${TAR_FLAGS[@]}" -cJf vendor.tar.xz vendor
rm -rf vendor

SIZE_KB=$(du -k vendor.tar.xz | cut -f1)
echo "Created ${RUST_DIR}/vendor.tar.xz (${SIZE_KB} KB) + vendor-config.toml"
if (( SIZE_KB > 4800 )); then
  echo "warning: vendor.tar.xz exceeds 4.8 MB; mention vendored Rust crates in cran-comments.md" >&2
fi
