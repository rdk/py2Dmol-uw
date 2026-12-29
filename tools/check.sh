#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

FAST=0
AUTO=0
BENCH=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST=1 ;;
    --auto) AUTO=1 ;;
    --bench) BENCH=1 ;;
    *)
      echo "Unknown option: $arg (expected --fast, --auto, or --bench)" >&2
      exit 2
      ;;
  esac
done

PY_BIN="${PY2DMOL_PYTHON:-}"
if [ -z "$PY_BIN" ]; then
  if [ -x "$ROOT/.venv/bin/python" ]; then
    PY_BIN="$ROOT/.venv/bin/python"
  else
    PY_BIN="python3"
  fi
fi

# THE GATE TESTS THE BYTES IT BUILDS (decision Q2). It runs in a staged copy of
# this working tree whose five bundles tools/staged.sh has just built from the
# sources under test, so nothing below loads a committed bundle, which on a
# branch may be older than the sources, and nothing is written into this
# checkout. Whether the committed bundles are current is the release check's
# question: `python3 tools/bundle.py verify`, which CI runs on main, on tags and
# on pull requests into main. Here it is only reported.
if [ -z "${PY2DMOL_STAGE_OF:-}" ]; then
  if python3 tools/bundle.py verify --fast >/dev/null 2>&1; then
    echo "The committed bundles match the sources (python3 tools/bundle.py verify --fast)."
  else
    echo "Note: the committed bundles are not what these sources build to. That is expected"
    echo "on a branch; main and tags need a release commit (python3 tools/bundle.py release)."
  fi
  exec "$ROOT/tools/staged.sh" bash tools/check.sh "$@"
fi
# The checkout this copy was made from: the sibling checkouts are beside it.
REAL_ROOT="$PY2DMOL_STAGE_OF"

echo "[1/8] Typography, cursor & lint hygiene"
python3 - "$REAL_ROOT" <<'PY'
import pathlib, re, subprocess, sys

real_root = sys.argv[1]
root = pathlib.Path(".")

# Pre-existing legacy docs/notes/lab-HTML and vendored TM-align with historical U+2014 em-dashes.
# New or cleaned files must stay plain ASCII without U+2014.
HISTORICAL_EM_DASH_ALLOWLIST = {
    "CHANGELOG.md",
    "README.md",
    "docs/DRAW_GRAPH.md",
    "docs/FOCUS_EXIT_FACES.md",
    "docs/FOCUS_REBUILD.md",
    "docs/FRAME_STABILITY.md",
    "docs/MULTI_OBJECT_PLAN.md",
    "docs/OPEN_WORK.md",
    "docs/PAINT_ORDER.md",
    "docs/SELECTION_MARK.md",
    "docs/STATION_MESH_PAIRING.md",
    "docs/archive/technical_readme.md",
    "src/align/align.js",
    "docs/archive/GPU3D_HANDOFF.md",
    "docs/archive/GPU3D_NOTES.md",
    "docs/archive/PERF_NOTES.md",
    "docs/archive/TEST_HARNESS_NOTES.md",
    "tests/README.md",
    "tests/gpu3d_lab.html",
    "tests/gpu3d_view.html",
    "tests/paint_order_lab.html",
}

TEXT_EXTS = (".js", ".mjs", ".py", ".sh", ".html", ".css", ".md", ".yml", ".yaml", ".ts", ".toml")
r = subprocess.run(["git", "-C", real_root, "ls-files"], capture_output=True, text=True)
if r.returncode != 0 or not r.stdout.strip():
    sys.exit(f"git ls-files failed for {real_root}: {r.stderr.strip()[:200]}")
tracked = [f.strip() for f in r.stdout.splitlines() if f.strip()]
tracked_set = set(tracked)

bad = []
for stale in sorted(HISTORICAL_EM_DASH_ALLOWLIST - tracked_set):
    bad.append(f"HISTORICAL_EM_DASH_ALLOWLIST has missing file: {stale}")

for rel in tracked:
    if not rel.endswith(TEXT_EXTS) or rel.endswith(".min.js"):
        continue
    p = root / rel
    if not p.is_file():
        continue
    text = p.read_text(encoding="utf-8", errors="ignore")
    if rel not in HISTORICAL_EM_DASH_ALLOWLIST and "\u2014" in text:
        for idx, line in enumerate(text.splitlines(), 1):
            if "\u2014" in line:
                bad.append(f"{rel}:{idx}: contains U+2014 em-dash")
                break
    if rel.startswith("src/") and rel.endswith(".js") and rel != "src/core/debug.js":
        for idx, line in enumerate(text.splitlines(), 1):
            # Allow window.__py2dmolDebug and the notebook wire-transport table window.__py2dmolTx.
            if re.search(r"window\.__(?!py2dmolDebug\b|py2dmolTx\b)[A-Za-z0-9_$]+", line):
                bad.append(f"{rel}:{idx}: scattered window.__ global (use window.__py2dmolDebug)")
    if rel.startswith("examples/") and rel.endswith((".html", ".css", ".js")):
        for idx, line in enumerate(text.splitlines(), 1):
            if re.search(r"cursor\s*:\s*help", line):
                bad.append(f"{rel}:{idx}: contains cursor: help")

if bad:
    print("\n".join(bad), file=sys.stderr)
    sys.exit(1)
print(f"  hygiene: ok ({len(tracked)} tracked files scanned)")
PY

OXLINT_BIN="$REAL_ROOT/node_modules/.bin/oxlint"
if [ ! -x "$OXLINT_BIN" ] && [ -x "$ROOT/node_modules/.bin/oxlint" ]; then
  OXLINT_BIN="$ROOT/node_modules/.bin/oxlint"
fi
if [ -x "$OXLINT_BIN" ]; then
  "$OXLINT_BIN" -c .oxlintrc.json src/
else
  echo "  FAIL: oxlint binary not found (run npm ci)" >&2
  exit 1
fi

echo "[2/8] Bundle manifest check"
python3 tools/bundle.py check

# Before anything loads a bundle: the bundles in this staged copy were built
# from its sources a moment ago. This is the cheap proof that they were, and
# that nothing changed the sources since.
echo "[3/8] Bundles under test: built from these sources"
python3 tools/bundle.py verify --fast

echo "[4/8] Bundle free-variable check"
if [ "$FAST" -eq 1 ] || [ "$AUTO" -eq 1 ]; then
  FREE_TARGETS="$(python3 - "$REAL_ROOT" <<'PY'
import os, subprocess, sys
sys.path.insert(0, os.path.join(os.getcwd(), "tools"))
import bundle

repo = sys.argv[1]
changed = set()
r = subprocess.run(["git", "-C", repo, "status", "--porcelain"], capture_output=True, text=True)
if r.returncode == 0:
    for line in r.stdout.splitlines():
        path = line[3:].split(" -> ")[-1].strip()
        if path:
            changed.add(path)
if not changed:
    r2 = subprocess.run(["git", "-C", repo, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"], capture_output=True, text=True)
    if r2.returncode == 0:
        changed.update(line.strip() for line in r2.stdout.splitlines() if line.strip())

if any(p in ("tools/free_vars.js", "tools/bundle.py", "tools/check.sh") for p in changed):
    targets = list(bundle.BUNDLES)
else:
    js_changed = {p for p in changed if p.endswith(".js") and p.startswith("src/")}
    if js_changed:
        targets = [t for t in bundle.BUNDLES if js_changed & set(bundle.bundle_paths(t))]
    else:
        targets = []
print(",".join(targets))
PY
)"
  if [ -n "$FREE_TARGETS" ]; then
    node tools/free_vars.js --bundles --targets "$FREE_TARGETS"
  else
    echo "  (no src/*.js or tool changes in fast mode; full gate scans all 5 bundles)"
  fi
else
  node tools/free_vars.js --bundles
fi

echo "[5/8] BinaryCIF decoder: the committed file is the recorded one"
python3 tools/sync_bcif_lite.py verify

echo "[6/8] Inventory & test index checks"
python3 tests/inventory.py --check
python3 tests/index.py --check

if [ "$FAST" -eq 1 ]; then
  echo "[7/8] Gate-fast suite (tests/inventory.py via tests/run.py)"
  "$PY_BIN" tests/run.py gate-fast --strict
  echo "[8/8] Headless WebGL2 browser & Python live stream checks (skipped via --fast)"
elif [ "$AUTO" -eq 1 ]; then
  AUTO_PLAN="$(node - "$REAL_ROOT" <<'JS'
const { execFileSync } = require('child_process');
const out = execFileSync('node', ['tools/where.js', 'changed', '--json'], { cwd: process.argv[1], encoding: 'utf8' });
const d = JSON.parse(out);
console.log(JSON.stringify({ fullGate: !!d.fullGate, gateTests: d.gateTests || [] }));
JS
)"
  AUTO_FULL="$(python3 -c 'import json,sys; print("1" if json.loads(sys.argv[1])["fullGate"] else "0")' "$AUTO_PLAN")"
  AUTO_IDS="$(python3 -c 'import json,sys; print(",".join(json.loads(sys.argv[1])["gateTests"]))' "$AUTO_PLAN")"
  if [ "$AUTO_FULL" = "1" ]; then
    echo "[7/8] Auto gate: core/tooling changed, preparing trajectory fixtures"
    "$PY_BIN" tools/ensure_fixtures.py --traj --dest "$ROOT"
    echo "[8/8] Auto gate: running full gate suite"
    "$PY_BIN" tests/run.py gate --strict --allow-missing-optional gemmi
  else
    echo "[7/8] Auto gate: gate-fast suite"
    "$PY_BIN" tests/run.py gate-fast --strict
    AUTO_EXTRA="$(python3 - "$AUTO_IDS" <<'PY'
import os, sys
sys.path.insert(0, os.path.join(os.getcwd(), "tests"))
import inventory
ids = [x.strip() for x in sys.argv[1].split(",") if x.strip()]
extra = [tid for tid in ids if tid not in inventory.GATE_FAST]
by_id = {t["id"]: t for t in inventory.TESTS}
need_traj = any(
    any(f.startswith("_traj") for f in by_id.get(tid, {}).get("fixtures", ()))
    for tid in extra
)
print(",".join(extra))
print("1" if need_traj else "0")
PY
)"
    AUTO_EXTRA_IDS="$(printf '%s\n' "$AUTO_EXTRA" | sed -n '1p')"
    AUTO_NEED_TRAJ="$(printf '%s\n' "$AUTO_EXTRA" | sed -n '2p')"
    if [ -n "$AUTO_EXTRA_IDS" ]; then
      echo "[8/8] Auto gate: owner-matched gate tests ($AUTO_EXTRA_IDS)"
      if [ "$AUTO_NEED_TRAJ" = "1" ]; then
        "$PY_BIN" tools/ensure_fixtures.py --traj --dest "$ROOT"
      fi
      "$PY_BIN" tests/run.py --only "$AUTO_EXTRA_IDS" --strict --allow-missing-optional gemmi
    else
      echo "[8/8] Auto gate: no extra owner-matched gate tests (already covered by gate-fast)"
    fi
  fi
else
  echo "[7/8] Preparing trajectory fixtures"
  "$PY_BIN" tools/ensure_fixtures.py --traj --dest "$ROOT"
  echo "[8/8] Full gate suite (tests/inventory.py via tests/run.py)"
  "$PY_BIN" tests/run.py gate --strict --allow-missing-optional gemmi
fi

if [ "$BENCH" -eq 1 ]; then
  echo "[bench] Surface CPU benchmark"
  if [ -f "$ROOT/tests/baselines/surface_cpu_baseline.json" ]; then
    node tests/surface_bench.js --check-ref tests/baselines/surface_cpu_baseline.json
  else
    node tests/surface_bench.js
  fi
  BENCH_SUITE="${PY2DMOL_BENCH_DIR:-$REAL_ROOT/../py2Dmol_bench}/bench_suite.py"
  if [ -f "$BENCH_SUITE" ]; then
    PY_PLAYWRIGHT=""
    if [ -n "${PY2DMOL_BENCH_PYTHON:-}" ] && [ -x "${PY2DMOL_BENCH_PYTHON:-}" ]; then
      PY_PLAYWRIGHT="$PY2DMOL_BENCH_PYTHON"
    elif [ -x "$REAL_ROOT/../uniweave-web/.venv/bin/python" ]; then
      PY_PLAYWRIGHT="$REAL_ROOT/../uniweave-web/.venv/bin/python"
    elif python3 -c "import playwright" 2>/dev/null; then
      PY_PLAYWRIGHT="python3"
    fi
    if [ -n "$PY_PLAYWRIGHT" ]; then
      BUNDLE_PATH="$ROOT/py2Dmol/resources/bundles/py2Dmol.embed.min.js"
      BUNDLE_SHA="$(python3 -c 'import hashlib, pathlib, sys; print(hashlib.sha256(pathlib.Path(sys.argv[1]).read_bytes()).hexdigest())' "$BUNDLE_PATH")"
      echo "[bench] repo=$ROOT bundle_sha256=$BUNDLE_SHA"
      BENCH_GPU="auto"
      if [ "${PY2DMOL_GPU_HOLD:-0}" = "1" ]; then
        BENCH_GPU="swiftshader"
        echo "[bench] PY2DMOL_GPU_HOLD=1 active: forcing --gpu swiftshader"
      fi
      echo "[bench] py2Dmol_bench synced_3up_surface_drag + surface_lifecycle_churn invariant gate"
      "$PY_PLAYWRIGHT" "$BENCH_SUITE" --versions worktree --repo "$ROOT" --expect-bundle-sha256 "$BUNDLE_SHA" --only synced_3up_surface_drag,surface_lifecycle_churn --gpu "$BENCH_GPU" --assert-invariants
    fi
  fi
fi

echo "check.sh: ALL PASSED"
