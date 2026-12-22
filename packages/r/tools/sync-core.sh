#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
R_PKG_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${R_PKG_DIR}/../.." && pwd)"
SRC_CORE="${REPO_ROOT}/crates/wkwadrans-core"
DST_CORE="${R_PKG_DIR}/src/rust/wkwadrans-core"

if [[ ! -d "${SRC_CORE}/src" ]]; then
  echo "error: ${SRC_CORE}/src not found" >&2
  exit 1
fi

rm -rf "${DST_CORE}"
mkdir -p "${DST_CORE}/src"
cp "${SRC_CORE}/Cargo.toml" "${DST_CORE}/Cargo.toml"
cp "${SRC_CORE}/src/"*.rs "${DST_CORE}/src/"
echo "Synced ${SRC_CORE} -> ${DST_CORE}"
