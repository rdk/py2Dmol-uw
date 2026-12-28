"""Portable test runner backed by tests/inventory.py.

    tests/run.sh [all|node|ui|gpu|gate|gate-fast|tool]
    tools/staged.sh python3 tests/run.py node
    python3 tests/run.py --only grid,python_page
    python3 tests/run.py --owner loaders
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
if TESTS_DIR not in sys.path:
    sys.path.insert(0, TESTS_DIR)

import cdp  # noqa: E402
import inventory  # noqa: E402


def _has_chrome():
    try:
        cdp.chrome_binary()
        return True, None
    except Exception as e:
        return False, str(e)


def _check_prereqs(entry, chrome_ok, chrome_err, node_ok, allow_missing_optional=()):
    """Return None when all prerequisites exist, or (reason, rerun_cmd, is_optional_skip)."""
    cmd = entry["command"]
    if not cmd:
        return ("library module (not directly runnable)", None, False)

    req = entry["restrictions"]["requires"]
    missing = []
    optional_only = True
    rerun_hint = entry["restrictions"].get("build_hint")
    cmd_str = " ".join(cmd)

    if "node" in req and not node_ok:
        missing.append("missing executable: node")
        optional_only = False
    for mod in ("numpy", "gemmi", "playwright"):
        if mod in req and importlib.util.find_spec(mod) is None:
            missing.append(f"missing python module: {mod}")
            if mod not in allow_missing_optional:
                optional_only = False
    if "chrome" in req and not chrome_ok:
        missing.append(f"missing Chrome binary ({chrome_err})")
        optional_only = False

    missing_files = [
        f for f in entry["fixtures"]
        if not os.path.exists(os.path.join(ROOT, f))
    ]
    if missing_files:
        missing.append("missing fixture(s): " + ", ".join(missing_files))
        optional_only = False

    if not missing:
        return None

    rerun = rerun_hint or cmd_str
    return "; ".join(missing), rerun, optional_only


def _resolved_command(entry, lane):
    resolved = list(entry["command"])
    if resolved[0] == "python3":
        resolved[0] = sys.executable
    if lane == "gate-fast":
        extra = inventory.GATE_FAST_ARGS.get(entry["id"])
        if extra:
            resolved.extend(extra)
    return resolved


def _extract_failure_line(out):
    lines = [l.strip() for l in out.splitlines() if l.strip()]
    for pat in (r"^FAIL", r"ReferenceError:", r"AssertionError", r"Error:", r"^page error:", r"^missing "):
        for l in lines:
            if re.search(pat, l):
                return l[:180]
    return (lines[-1][:180] if lines else "non-zero exit with no output")


def _run_one(entry, lane="all"):
    t0 = time.time()
    cmd = _resolved_command(entry, lane)
    timeout = entry["restrictions"]["timeout"]
    try:
        proc = subprocess.run(
            cmd,
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        dt = time.time() - t0
        out = (proc.stdout or "") + (proc.stderr or "")
        return {
            "entry": entry,
            "ok": proc.returncode == 0,
            "rc": proc.returncode,
            "elapsed": dt,
            "summary": _extract_failure_line(out) if proc.returncode != 0 else "",
            "output": out,
        }
    except subprocess.TimeoutExpired as e:
        dt = time.time() - t0
        return {
            "entry": entry,
            "ok": False,
            "rc": -1,
            "elapsed": dt,
            "summary": f"timed out after {timeout}s",
            "output": (e.stdout or "") + (e.stderr or ""),
        }


def _select_entries(args):
    if args.only:
        ids = [x.strip() for x in args.only.split(",") if x.strip()]
        entries = [inventory.by_id(i) for i in ids]
    elif args.owner:
        entries = inventory.by_owner(args.owner)
        if not entries:
            sys.exit(f"No tests found for owner: {args.owner}")
    else:
        entries = inventory.for_lane(args.lane)
        if not entries:
            sys.exit(f"Unknown or empty lane: {args.lane}")

    if args.skip_legacy:
        entries = [e for e in entries if not e["restrictions"].get("legacy_note")]
    return [e for e in entries if e["command"] is not None]


def main(argv=None):
    ap = argparse.ArgumentParser(description="Run py2Dmol-uw tests from tests/inventory.py")
    ap.add_argument("lane", nargs="?", default="all",
                    choices=("all", "node", "ui", "gpu", "gate", "gate-fast", "tool"),
                    help="Test lane to run (default: all)")
    ap.add_argument("--owner", help="Filter by subsystem owner (e.g. loaders, surface, python)")
    ap.add_argument("--only", help="Comma-separated test IDs to run")
    ap.add_argument("--id", dest="only", help="Alias for --only")
    ap.add_argument("-j", "--jobs", type=int, default=int(os.environ.get("JOBS", "2")),
                    help="Max parallel workers for non-serial tests (default: JOBS env or 2)")
    ap.add_argument("--list", action="store_true", help="List selected tests without running")
    ap.add_argument("--print-needs-bundles", action="store_true",
                    help="Print 1 if any selected test reads built bundles, else 0")
    ap.add_argument("--skip-legacy", action="store_true",
                    help="Exclude entries with a documented legacy_note")
    ap.add_argument("--strict", action="store_true",
                    help="Exit non-zero if any selected test is unavailable")
    ap.add_argument("--allow-missing-optional", default="",
                    help="Comma-separated optional python modules allowed to skip under --strict (e.g. gemmi)")
    args = ap.parse_args(argv)

    inv_errors = inventory.validate()
    if inv_errors:
        for e in inv_errors:
            print("INVENTORY ERROR:", e, file=sys.stderr)
        return 2

    entries = _select_entries(args)
    if args.print_needs_bundles:
        print("1" if any(e["restrictions"].get("needs_bundles", True) for e in entries) else "0")
        return 0
    if args.list:
        for e in entries:
            mode = "serial" if e["restrictions"]["serial"] else "parallel"
            fix = (" fixtures=" + ",".join(e["fixtures"])) if e["fixtures"] else ""
            bnd = "" if e["restrictions"].get("needs_bundles", True) else " no-bundles"
            print(f"{e['id']:28s} lane={e['lane']:4s} owner={e['owner']:9s} {mode}{bnd}{fix}")
        return 0

    allow_opt = tuple(x.strip() for x in args.allow_missing_optional.split(",") if x.strip())
    node_ok = shutil.which("node") is not None
    need_chrome = any("chrome" in e["restrictions"]["requires"] for e in entries)
    chrome_ok, chrome_err = _has_chrome() if need_chrome else (True, None)

    runnable = []
    unavailable = []
    skipped_optional = []
    for e in entries:
        blocked = _check_prereqs(e, chrome_ok, chrome_err, node_ok, allow_opt)
        if blocked is not None:
            reason, rerun, is_opt = blocked
            if is_opt and allow_opt:
                skipped_optional.append((e, reason))
                print(f"SKIP {e['lane']} {e['id']} (missing optional: {reason})", flush=True)
            else:
                unavailable.append((e, reason, rerun))
        else:
            runnable.append(e)

    passed = []
    failed = []

    parallel = [
        e for e in runnable
        if not e["restrictions"]["serial"] and not e["restrictions"].get("browser_parallel")
    ]
    browser_parallel = [
        e for e in runnable
        if not e["restrictions"]["serial"] and e["restrictions"].get("browser_parallel")
    ]
    serial = [e for e in runnable if e["restrictions"]["serial"]]

    t_start = time.time()
    if parallel:
        workers = max(1, args.jobs)
        if all(e["runtime"] in ("node", "python") for e in parallel):
            workers = max(workers, min(4, len(parallel)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [pool.submit(_run_one, e, args.lane) for e in parallel]
            for fut in as_completed(futs):
                res = fut.result()
                e = res["entry"]
                if res["ok"]:
                    passed.append(res)
                    print(f"PASS {e['lane']} {e['id']} ({res['elapsed']:.2f}s)", flush=True)
                else:
                    failed.append(res)
                    print(f"FAIL {e['lane']} {e['id']} (exit {res['rc']}, {res['elapsed']:.2f}s): {res['summary']}", flush=True)

    # Functional SwiftShader browser probes run in a bounded 2-way pool before
    # timing-sensitive serial probes.
    if browser_parallel:
        b_workers = min(2, max(1, args.jobs))
        with ThreadPoolExecutor(max_workers=b_workers) as pool:
            futs = [pool.submit(_run_one, e, args.lane) for e in browser_parallel]
            for fut in as_completed(futs):
                res = fut.result()
                e = res["entry"]
                if res["ok"]:
                    passed.append(res)
                    print(f"PASS {e['lane']} {e['id']} ({res['elapsed']:.2f}s)", flush=True)
                else:
                    failed.append(res)
                    print(f"FAIL {e['lane']} {e['id']} (exit {res['rc']}, {res['elapsed']:.2f}s): {res['summary']}", flush=True)

    # Serial tests (timing-sensitive probes and unverified GPU probes) run one at a time.
    for e in serial:
        res = _run_one(e, args.lane)
        if res["ok"]:
            passed.append(res)
            print(f"PASS {e['lane']} {e['id']} ({res['elapsed']:.2f}s)", flush=True)
        else:
            failed.append(res)
            print(f"FAIL {e['lane']} {e['id']} (exit {res['rc']}, {res['elapsed']:.2f}s): {res['summary']}", flush=True)

    total_s = time.time() - t_start
    print()
    opt_msg = f" skipped_optional={len(skipped_optional)}" if skipped_optional else ""
    print(f"=== SUMMARY ({args.lane}, {total_s:.1f}s): "
          f"passed={len(passed)} failed={len(failed)} unavailable={len(unavailable)}{opt_msg} ===")

    if passed:
        print(f"\nPASSED ({len(passed)}):")
        print("  " + ", ".join(sorted(r["entry"]["id"] for r in passed)))

    if failed:
        print(f"\nFAILED ({len(failed)}):")
        for r in sorted(failed, key=lambda x: x["entry"]["id"]):
            e = r["entry"]
            note = e["restrictions"].get("legacy_note")
            print(f"  - {e['id']} [{e['lane']}/{e['owner']}]: {r['summary']}")
            if note:
                print(f"    note: {note}")
            print(f"    rerun: {' '.join(e['command'])}")

    if unavailable:
        print(f"\nUNAVAILABLE ({len(unavailable)}):")
        for e, reason, rerun in sorted(unavailable, key=lambda x: x[0]["id"]):
            print(f"  - {e['id']} [{e['lane']}/{e['owner']}]: {reason}")
            if rerun:
                print(f"    rerun: {rerun}")

    if skipped_optional:
        print(f"\nSKIPPED OPTIONAL ({len(skipped_optional)}):")
        for e, reason in sorted(skipped_optional, key=lambda x: x[0]["id"]):
            print(f"  - {e['id']} [{e['lane']}/{e['owner']}]: {reason}")

    if failed or (args.strict and unavailable):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
