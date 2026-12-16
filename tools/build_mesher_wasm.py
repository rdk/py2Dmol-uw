#!/usr/bin/env python3
"""Build optional scalar and SIMD128 WebAssembly binaries for src/surface/mesher.js."""

from __future__ import annotations

import gzip
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CRATE_DIR = ROOT / "wasm" / "mesher"
MANIFEST = CRATE_DIR / "Cargo.toml"
DIST_DIR = CRATE_DIR / "dist"


def build_variant(name: str, target_dir: Path, rustflags: str | None = None) -> Path:
    env = os.environ.copy()
    if rustflags:
        existing = env.get("RUSTFLAGS", "").strip()
        env["RUSTFLAGS"] = f"{existing} {rustflags}".strip() if existing else rustflags
    cmd = [
        "cargo",
        "build",
        "--release",
        "--target",
        "wasm32-unknown-unknown",
        "--manifest-path",
        str(MANIFEST),
        "--target-dir",
        str(target_dir),
    ]
    proc = subprocess.run(cmd, env=env)
    if proc.returncode != 0:
        sys.exit(proc.returncode)
    built = target_dir / "wasm32-unknown-unknown" / "release" / "py2dmol_mesher_wasm.wasm"
    if not built.is_file():
        sys.exit(f"Expected built wasm artifact missing: {built}")
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    out = DIST_DIR / name
    shutil.copy2(built, out)
    raw = out.read_bytes()
    gz = gzip.compress(raw, compresslevel=9)
    print(f"Built {out.relative_to(ROOT)}: {len(raw):,} B ({len(raw)/1024:.1f} KiB) | gzip {len(gz):,} B ({len(gz)/1024:.1f} KiB)")
    return out


def main() -> int:
    build_variant("mesher_scalar.wasm", CRATE_DIR / "target-scalar")
    build_variant("mesher_simd.wasm", CRATE_DIR / "target-simd", "-C target-feature=+simd128")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
