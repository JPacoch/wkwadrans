#!/usr/bin/env python3
"""Build a clean, deterministic QGIS plugin ZIP ready for plugins.qgis.org."""

from __future__ import annotations

import argparse
import configparser
import zipfile
from pathlib import Path

EXCLUDE_DIRS = {"__pycache__", ".pytest_cache", ".mypy_cache", ".git"}
EXCLUDE_SUFFIXES = {".pyc", ".pyo", ".swp", ".DS_Store"}


def read_plugin_version(plugin_dir: Path) -> str:
    meta = plugin_dir / "metadata.txt"
    if not meta.exists():
        raise FileNotFoundError(f"Missing {meta}")
    cp = configparser.ConfigParser()
    cp.read(meta, encoding="utf-8")
    ver = cp.get("general", "version", fallback="").strip()
    if not ver:
        raise ValueError("metadata.txt [general] version is missing or empty")
    return ver


def build_plugin_zip(out_dir: Path) -> Path:
    pkg_root = Path(__file__).resolve().parent.parent
    plugin_dir = pkg_root / "wkwadrans_qgis"
    version = read_plugin_version(plugin_dir)

    out_dir.mkdir(parents=True, exist_ok=True)
    zip_path = out_dir / f"wkwadrans_qgis-{version}.zip"

    files = []
    for p in sorted(plugin_dir.rglob("*")):
        if not p.is_file():
            continue
        if any(part in EXCLUDE_DIRS for part in p.parts):
            continue
        if p.suffix in EXCLUDE_SUFFIXES or p.name in EXCLUDE_SUFFIXES:
            continue
        files.append(p)

    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for file_path in files:
            arcname = str(Path("wkwadrans_qgis") / file_path.relative_to(plugin_dir)).replace("\\", "/")
            info = zipfile.ZipInfo(arcname, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, file_path.read_bytes())

    return zip_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Package w kwadrans QGIS plugin as a clean ZIP.")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "dist",
        help="Directory to write wkwadrans_qgis-<version>.zip",
    )
    args = parser.parse_args()
    out = build_plugin_zip(args.out_dir)
    print(f"Built QGIS plugin archive: {out} ({out.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
