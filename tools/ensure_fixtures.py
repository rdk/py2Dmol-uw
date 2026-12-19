"""Materialize canonical gzipped test fixtures into a working or staged directory.

    python3 tools/ensure_fixtures.py --dest DIR
    python3 tools/ensure_fixtures.py --dest DIR --traj

Decompresses tests/fixtures/<name>.gz only when <dest>/<name> is missing,
and verifies SHA-256 against the pinned digests below. With --traj, also
generates _traj_1tim.pdb via tests/make_traj.py when absent.
"""
import argparse
import gzip
import hashlib
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURE_DIR = os.path.join(ROOT, "tests", "fixtures")

FIXTURES = {
    "1UBQ.cif": "056f98710cb2b36f633c45e41902a02eb446e82871da21ff2dd44f74a56ca0f6",
    "3CHY.cif": "cc45affe443523897fa38068e31d88e21b37f13c493b0d0227e2d75a16e721b9",
    "1EHZ.cif": "3021dd2b6461f850bb66d6748d3c22a5e1bb6cc891c625c15d793f38215b28ab",
    "1TIM.cif": "ceade3ae0730f20726672a822015722ce52c5b868a1270f2af85eff9bff5b0a1",
    "4HHB.cif": "2d3ca1bf21ddff35af2e2bc5d331720f7bfc46a16c4829ea3ec1b41062d5f5a6",
}


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def ensure(dest, make_traj=False, quiet=True):
    dest = os.path.abspath(dest)
    os.makedirs(dest, exist_ok=True)
    wrote = 0
    for name, expected_sha in FIXTURES.items():
        target = os.path.join(dest, name)
        if os.path.isfile(target):
            continue
        gz_path = os.path.join(FIXTURE_DIR, name + ".gz")
        if not os.path.isfile(gz_path):
            raise FileNotFoundError(f"Missing compressed fixture: {gz_path}")
        raw = gzip.decompress(open(gz_path, "rb").read())
        got_sha = sha256_bytes(raw)
        if got_sha != expected_sha:
            raise ValueError(
                f"SHA-256 mismatch for {name}: expected {expected_sha}, got {got_sha}"
            )
        with open(target, "wb") as f:
            f.write(raw)
        wrote += 1
        if not quiet:
            print(f"wrote {target} ({len(raw)} bytes, sha256 ok)")

    if make_traj:
        traj_path = os.path.join(dest, "_traj_1tim.pdb")
        if not os.path.isfile(traj_path):
            make_traj_py = os.path.join(dest, "tests", "make_traj.py")
            if not os.path.isfile(make_traj_py):
                make_traj_py = os.path.join(ROOT, "tests", "make_traj.py")
            subprocess.run(
                [sys.executable, make_traj_py, "1TIM.cif"],
                cwd=dest,
                check=True,
                stdout=subprocess.DEVNULL if quiet else None,
            )
            wrote += 1
            if not quiet:
                print(f"generated {traj_path}")
    return wrote


def main(argv=None):
    ap = argparse.ArgumentParser(description="Materialize canonical py2Dmol-uw test fixtures")
    ap.add_argument("--dest", default=ROOT, help="Destination directory (default: repo root)")
    ap.add_argument("--traj", action="store_true", help="Also generate _traj_1tim.pdb")
    ap.add_argument("--verbose", action="store_true", help="Print each written file")
    args = ap.parse_args(argv)
    ensure(args.dest, make_traj=args.traj, quiet=not args.verbose)
    return 0


if __name__ == "__main__":
    sys.exit(main())
