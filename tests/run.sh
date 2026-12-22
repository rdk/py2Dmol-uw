#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

# Always test bundles built from the working tree's sources (decision Q2),
# except when every selected test is declared source-only in tests/inventory.py.
if [ -z "${PY2DMOL_STAGE_OF:-}" ]; then
  NEEDS_BUNDLES="$(python3 tests/run.py --print-needs-bundles "$@" 2>/dev/null || echo 1)"
  if [ "$NEEDS_BUNDLES" = "0" ]; then
    exec python3 tests/run.py "$@"
  fi
  exec tools/staged.sh python3 tests/run.py "$@"
fi

exec python3 tests/run.py "$@"
