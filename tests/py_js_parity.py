"""Strict Python <-> JS parity checks for shared chemistry/filtering constants.

    python3 tests/py_js_parity.py

Verifies by actually evaluating the JS source files in Node (not regex scraping):
  - CRYSTAL_ADDITIVES: py2Dmol.viewer vs src/io/parse.js
  - CROWD_ION_COUNT:   py2Dmol.viewer vs src/io/parse.js
  - WATER_NAMES:       py2Dmol.viewer (_DEFAULT_WATER_NAMES) vs src/io/parse_bcif.js (_BCIF_WATER_NAMES)
  - _SIDECHAIN_BACKBONE:         py2Dmol.viewer vs src/io/sidechains.js (PROTEIN_BACKBONE_ATOMS)
  - _NUCLEIC_SIDECHAIN_BACKBONE: py2Dmol.viewer vs src/io/sidechains.js (NUCLEIC_BACKBONE_ATOMS)
"""
import ast
import json
import os
import pathlib
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _extract_py_constant(relpath, name):
    """Extract a top-level literal constant without importing optional runtime deps."""
    src = pathlib.Path(ROOT, relpath).read_text(encoding="utf-8")
    tree = ast.parse(src, filename=relpath)
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for tgt in node.targets:
                if isinstance(tgt, ast.Name) and tgt.id == name:
                    val = node.value
                    if isinstance(val, ast.Call) and isinstance(val.func, ast.Name) and val.func.id == "frozenset":
                        return ast.literal_eval(val.args[0])
                    return ast.literal_eval(val)
    raise KeyError(f"{name} not found as top-level literal in {relpath}")

JS_PROBE = r"""
'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const root = process.argv[1];

const sb = {
    window: { addEventListener() {}, dispatchEvent() {} },
    document: { createElement: () => ({ getContext: () => null }) },
    console,
    performance: { now: () => 0 },
    navigator: {},
    Float32Array, Float64Array, Int32Array, Uint8Array, Uint16Array, Uint32Array,
    DataView, ArrayBuffer, Map, Set, Math, Object, Array, JSON, Number, String, Boolean,
    Error, TypeError, RangeError, RegExp, Date, Promise, TextDecoder, TextEncoder,
    Event: function Event(t) { this.type = t; },
};
sb.window.window = sb.window;
sb.self = sb.window;
sb.globalThis = sb;
vm.createContext(sb);

for (const rel of [
    'src/io/math.js',
    'src/io/sidechains.js',
    'src/io/bonds.js',
    'src/io/bcif.js',
    'src/io/parse_pdb.js',
    'src/io/parse_cif.js',
    'src/io/biounit.js',
    'src/io/parse.js',
    'src/io/parse_bcif.js',
]) {
    vm.runInContext(fs.readFileSync(path.join(root, rel), 'utf8'), sb, { filename: rel });
}

const bcifSrc = fs.readFileSync(path.join(root, 'src/io/parse_bcif.js'), 'utf8');
const waterMatch = /const _BCIF_WATER_NAMES = (new Set\(\[[\s\S]*?\]\));/.exec(bcifSrc);
if (!waterMatch) throw new Error('_BCIF_WATER_NAMES not found in src/io/parse_bcif.js');
const waterNames = vm.runInContext('Array.from(' + waterMatch[1] + ').sort()', sb);

const out = vm.runInContext(`({
    CRYSTAL_ADDITIVES: Array.from(CRYSTAL_ADDITIVES).sort(),
    CROWD_ION_COUNT,
    SIDECHAIN_BACKBONE: Array.from(PROTEIN_BACKBONE_ATOMS).sort(),
    NUCLEIC_SIDECHAIN_BACKBONE: Array.from(NUCLEIC_BACKBONE_ATOMS).sort(),
})`, sb);
out.WATER_NAMES = waterNames;
process.stdout.write(JSON.stringify(out));
"""


def main():
    proc = subprocess.run(
        ["node", "-e", JS_PROBE, ROOT],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        sys.exit(f"FAIL: JS parity probe failed:\n{proc.stderr}")
    js = json.loads(proc.stdout)

    py = {
        "CRYSTAL_ADDITIVES": sorted(_extract_py_constant("py2Dmol/viewer.py", "CRYSTAL_ADDITIVES")),
        "CROWD_ION_COUNT": _extract_py_constant("py2Dmol/viewer.py", "CROWD_ION_COUNT"),
        "WATER_NAMES": sorted(_extract_py_constant("py2Dmol/_loaders.py", "_DEFAULT_WATER_NAMES")),
        "SIDECHAIN_BACKBONE": sorted(_extract_py_constant("py2Dmol/viewer.py", "_SIDECHAIN_BACKBONE")),
        "NUCLEIC_SIDECHAIN_BACKBONE": sorted(_extract_py_constant("py2Dmol/viewer.py", "_NUCLEIC_SIDECHAIN_BACKBONE")),
    }

    failures = []
    for key in py:
        if py[key] != js[key]:
            if isinstance(py[key], list) and isinstance(js[key], list):
                only_py = sorted(set(py[key]) - set(js[key]))
                only_js = sorted(set(js[key]) - set(py[key]))
                failures.append(f"{key} mismatch: only_py={only_py}, only_js={only_js}")
            else:
                failures.append(f"{key} mismatch: py={py[key]!r}, js={js[key]!r}")
        else:
            count = len(py[key]) if isinstance(py[key], list) else py[key]
            print(f"PASS {key} ({count})")

    if failures:
        for msg in failures:
            print("FAIL:", msg, file=sys.stderr)
        sys.exit(1)
    print("py_js_parity: ok (5/5 constants match identically)")


if __name__ == "__main__":
    main()
