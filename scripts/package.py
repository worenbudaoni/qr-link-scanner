#!/usr/bin/env python3
"""Build a release zip from extension/.

Usage:
    python scripts/package.py

Output:
    dist/qr-link-scanner-<version>.zip  (manifest.json at zip root, ready to load / share)
"""
from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"
DIST_DIR = ROOT / "dist"

REQUIRED = {"manifest.json", "background.js", "popup.html", "popup.js"}
FORBIDDEN_PARTS = {"node_modules", ".git", "__pycache__"}


def main() -> int:
    manifest_path = EXT_DIR / "manifest.json"
    if not manifest_path.is_file():
        print(f"error: missing {manifest_path}", file=sys.stderr)
        return 1

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    version = manifest["version"]
    out_path = DIST_DIR / f"qr-link-scanner-{version}.zip"

    files = sorted(
        p for p in EXT_DIR.rglob("*")
        if p.is_file() and not (FORBIDDEN_PARTS & set(p.relative_to(EXT_DIR).parts))
    )
    names = [p.relative_to(EXT_DIR).as_posix() for p in files]

    missing = REQUIRED - set(names)
    if missing:
        print(f"error: extension is missing required files: {sorted(missing)}", file=sys.stderr)
        return 1
    if "manifest.json" not in names:
        print("error: manifest.json must be at the zip root", file=sys.stderr)
        return 1

    DIST_DIR.mkdir(exist_ok=True)
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path, arcname in zip(files, names):
            zf.write(path, arcname)

    # Sanity check the produced archive.
    with zipfile.ZipFile(out_path) as zf:
        bad = zf.testzip()
        entries = zf.namelist()
    if bad is not None:
        print(f"error: zip integrity check failed at {bad}", file=sys.stderr)
        return 1
    if "manifest.json" not in entries:
        print("error: manifest.json is not at the zip root", file=sys.stderr)
        return 1

    size_kb = out_path.stat().st_size / 1024
    print(f"Built {out_path.relative_to(ROOT).as_posix()} ({len(entries)} files, {size_kb:.1f} KiB)")
    for name in entries:
        print(f"  {name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
