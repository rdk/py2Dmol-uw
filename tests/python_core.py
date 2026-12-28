"""Regression checks for Python packaging, downloads, locale encoding, and HTML/JS escaping.

Covers:
  - PY-5: urllib.request / urllib.error imports in from_pdb()/from_afdb() paths
  - PY-6: UTF-8 bundle reads under a strict C locale and setup.py python_requires >= 3.9
  - PY-7: Script/attribute escaping across object names, CIF chains, clip, viewer id,
          load_state(), live replace(), and external bundle URLs
"""
import ast
import contextlib
import html as html_lib
from html.parser import HTMLParser
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

# Stub IPython (and gemmi when absent) so this runs in headless/minimal Python environments.
CAPTURES = []
try:
    import IPython.display  # noqa: F401
except ImportError:
    _disp = types.ModuleType("IPython.display")

    class _HTML:
        def __init__(self, data=None, *args, **kwargs):
            self.data = data

    class _Handle:
        def __init__(self, display_id=None):
            self.display_id = display_id

        def update(self, obj, *args, **kwargs):
            CAPTURES.append(("update", self.display_id, getattr(obj, "data", str(obj))))

    def _display(obj, *args, display_id=None, **kwargs):
        CAPTURES.append(("display", display_id, getattr(obj, "data", str(obj))))
        return _Handle(display_id)

    _disp.HTML = _HTML
    _disp.Javascript = _HTML
    _disp.display = _display
    _disp.update_display = lambda *args, **kwargs: None
    _ip = types.ModuleType("IPython")
    _ip.display = _disp
    _ip.get_ipython = lambda: None
    sys.modules["IPython"] = _ip
    sys.modules["IPython.display"] = _disp

try:
    import gemmi  # noqa: F401
    HAS_REAL_GEMMI = True
except ImportError:
    sys.modules["gemmi"] = types.ModuleType("gemmi")
    HAS_REAL_GEMMI = False

import numpy as np  # noqa: E402
import py2Dmol  # noqa: E402

PAYLOAD = "</script><img src=x onerror=alert(document.domain)>"
EVIL_CIF_ID = "</script><img/src=x/onerror=alert(document.domain)>"


class _ScriptAndImgParser(HTMLParser):
    """Extract inline <script> blocks and detect any spurious <img> elements."""

    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.imgs = []
        self.scripts = []
        self._in_script = False
        self._script_attrs = {}
        self._script_buf = []

    def handle_starttag(self, tag, attrs):
        attr_map = dict(attrs)
        if tag == "img":
            self.imgs.append(attr_map)
        elif tag == "script":
            self._in_script = True
            self._script_attrs = attr_map
            self._script_buf = []

    def handle_data(self, data):
        if self._in_script:
            self._script_buf.append(data)

    def handle_endtag(self, tag):
        if tag == "script" and self._in_script:
            self.scripts.append((self._script_attrs, "".join(self._script_buf)))
            self._in_script = False
            self._script_attrs = {}
            self._script_buf = []


def _parse_html(html_text):
    p = _ScriptAndImgParser()
    p.feed(html_text)
    p.close()
    return p


def _assert_js_parses(js_list, context_label):
    if not js_list:
        raise AssertionError(f"{context_label}: expected at least one inline JS script")
    probe = (
        "const list = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
        "for (let i = 0; i < list.length; i++) { new Function(list[i]); }"
    )
    res = subprocess.run(
        ["node", "-e", probe],
        input=json.dumps(js_list),
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        raise AssertionError(f"{context_label}: JS SyntaxError in inline script:\n{res.stderr}")


def _assert_clean_html(html_text, context_label):
    parsed = _parse_html(html_text)
    if parsed.imgs:
        raise AssertionError(f"{context_label}: escaped markup produced <img>: {parsed.imgs!r}")
    js_blocks = [
        body
        for attrs, body in parsed.scripts
        if attrs.get("type") != "application/json" and body.strip()
    ]
    _assert_js_parses(js_blocks, context_label)
    return parsed


def _body_only(viewer):
    was = viewer._share_library
    viewer._share_library = False
    try:
        return viewer._display_viewer(
            static_data=viewer.objects, include_libs=False, mark_sent=False
        )
    finally:
        viewer._share_library = was


def test_py5_downloads():
    orig_urlretrieve = urllib.request.urlretrieve
    orig_cwd = os.getcwd()
    seen = []
    fail_mode = {"fail": False}

    def fake_urlretrieve(url, filename):
        seen.append((url, filename))
        if fail_mode["fail"]:
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
        with open(filename, "w", encoding="utf-8") as fh:
            fh.write("{}\n" if filename.endswith(".json") else "data_mock\n#\n")
        return filename, None

    urllib.request.urlretrieve = fake_urlretrieve
    try:
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            v = py2Dmol.view()
            pdb_path = v._get_filepath_from_pdb_id("1ubq")
            assert pdb_path == "1UBQ.cif", f"unexpected pdb path: {pdb_path!r}"
            af_struct, af_pae = v._get_filepath_from_afdb_id("p0a8i3", download_pae=True)
            assert af_struct == "AF-P0A8I3.cif", f"unexpected afdb path: {af_struct!r}"
            assert af_pae == "AF-P0A8I3-pae.json", f"unexpected pae path: {af_pae!r}"
            assert seen[0][0] == "https://files.rcsb.org/download/1UBQ.cif"
            assert seen[1][0] == "https://alphafold.ebi.ac.uk/files/AF-P0A8I3-F1-model_v6.cif"
            assert seen[2][0] == "https://alphafold.ebi.ac.uk/files/AF-P0A8I3-F1-predicted_aligned_error_v6.json"

            fail_mode["fail"] = True
            with contextlib.redirect_stdout(io.StringIO()):
                assert v._get_filepath_from_pdb_id("2abc") is None
                assert v._get_filepath_from_afdb_id("Q99999", download_pae=True) == (None, None)
                assert v.from_pdb("2abc", show=False) is None
                assert v.from_afdb("Q99999", show=False) is None
    finally:
        urllib.request.urlretrieve = orig_urlretrieve
        os.chdir(orig_cwd)
    print("PASS PY-5 download imports and HTTPError handling")


def test_py6_c_locale_and_setup_metadata():
    try:
        import tomllib
    except ModuleNotFoundError:
        import tomli as tomllib
    with open(Path(ROOT, "pyproject.toml"), "rb") as f:
        found_py_req = tomllib.load(f).get("project", {}).get("requires-python")
    assert found_py_req == ">=3.9", f"expected pyproject.toml requires-python='>=3.9', got {found_py_req!r}"

    child = f"""
import pathlib, sys, types
ROOT = {ROOT!r}
sys.path.insert(0, ROOT)
disp = types.ModuleType("IPython.display")
class _H:
    def __init__(self, data=None, *a, **k): self.data = data
class _Handle:
    def update(self, *a, **k): pass
for name in ("HTML", "Javascript"):
    setattr(disp, name, _H)
disp.display = lambda *a, **k: _Handle()
disp.update_display = lambda *a, **k: None
ip = types.ModuleType("IPython")
ip.display = disp
ip.get_ipython = lambda: None
sys.modules["IPython"] = ip
sys.modules["IPython.display"] = disp
try:
    import gemmi  # noqa: F401
except ImportError:
    sys.modules["gemmi"] = types.ModuleType("gemmi")
import numpy as np
import py2Dmol
_ = pathlib.Path(ROOT, "py2Dmol", "__init__.py").read_text(encoding="utf-8")
v = py2Dmol.view()
v.add(np.zeros((3, 3)))
v.show()
out = v.to_html()
assert len(out) > 1000
print("locale-ok")
"""
    env = dict(
        os.environ,
        LC_ALL="C",
        LANG="C",
        PYTHONCOERCECLOCALE="0",
        PYTHONUTF8="0",
        PYTHONDONTWRITEBYTECODE="1",
    )
    res = subprocess.run(
        [sys.executable, "-X", "utf8=0", "-c", child],
        env=env,
        capture_output=True,
        text=True,
    )
    if res.returncode != 0 or "locale-ok" not in res.stdout:
        raise AssertionError(
            f"PY-6 C-locale subprocess failed ({res.returncode}):\n{res.stdout}\n{res.stderr}"
        )
    print("PASS PY-6 C-locale UTF-8 read and pyproject.toml requires-python >= 3.9")


def test_py7_escaping():
    xyz = np.array([[0.0, 0.0, 0.0], [3.8, 0.0, 0.0], [7.6, 1.0, 0.0], [11.4, 0.0, 1.0]])

    # 1. Object name with </script><img ...>
    v1 = py2Dmol.view()
    v1.add(xyz, name="x" + PAYLOAD)
    _assert_clean_html(_body_only(v1), "vector 1 body")
    p1 = _assert_clean_html(v1.to_html(), "vector 1 to_html")
    assert any(
        "py2dmol_staticData" in body and "x" + PAYLOAD not in body
        for _, body in p1.scripts
    ), "static data script must escape <"

    # 2. Malicious chain id (plus real gemmi CIF parse when gemmi is available)
    v2 = py2Dmol.view()
    v2.add(xyz, chains=[EVIL_CIF_ID] * 4)
    _assert_clean_html(v2.to_html(), "vector 2 add chains")
    if HAS_REAL_GEMMI:
        hdr = (
            "data_evil\nloop_\n"
            + "".join(
                "_atom_site." + k + "\n"
                for k in (
                    "group_PDB id type_symbol label_atom_id label_alt_id label_comp_id "
                    "label_asym_id label_entity_id label_seq_id pdbx_PDB_ins_code "
                    "Cartn_x Cartn_y Cartn_z occupancy B_iso_or_equiv auth_seq_id "
                    "auth_asym_id pdbx_PDB_model_num"
                ).split()
            )
        )
        cif = hdr + "".join(
            f"ATOM {i} C CA . ALA A 1 {i} ? {i * 3.8} 0.0 0.0 1.0 50.0 {i} {EVIL_CIF_ID} 1\n"
            for i in range(1, 5)
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = os.path.join(tmp, "evil.cif")
            with open(p, "w", encoding="utf-8") as fh:
                fh.write(cif)
            vc = py2Dmol.view()
            with contextlib.redirect_stdout(io.StringIO()):
                vc.add_pdb(p)
            _assert_clean_html(vc.to_html(), "vector 2 mmCIF gemmi")

    # 3. Clip selector strings
    v3 = py2Dmol.view()
    v3.add(xyz, name="a")
    v3.clip(chain=PAYLOAD)
    _assert_clean_html(_body_only(v3), "vector 3 clip")

    # 4. Malicious viewer IDs evaluated in Node vm to check exact roundtrip and zero injection
    for evil_id in (
        "a'];alert(1);//",
        'x"><img src=x onerror=alert(1)></script>\\\'',
    ):
        v4 = py2Dmol.view(id=evil_id)
        v4.add(xyz, name="a")
        p4 = _assert_clean_html(_body_only(v4), f"vector 4 id={evil_id!r}")
        _assert_clean_html(v4.to_html(), f"vector 4 to_html id={evil_id!r}")
        cfg_scripts = [b for _, b in p4.scripts if "py2dmol_configs" in b]
        assert len(cfg_scripts) == 1, "expected config script"
        vm_check = (
            "const vm = require('vm');"
            "const inp = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
            "let alerts = 0;"
            "const sb = { window: null, alert: () => { alerts++; } };"
            "sb.window = sb;"
            "vm.runInNewContext(inp.script, sb);"
            "if (alerts !== 0) throw new Error('alert executed');"
            "if (!sb.py2dmol_configs || !sb.py2dmol_configs[inp.id]) throw new Error('missing config for id');"
            "if (sb.py2dmol_configs[inp.id].viewer_id !== inp.id) throw new Error('viewer_id mismatch');"
        )
        res = subprocess.run(
            ["node", "-e", vm_check],
            input=json.dumps({"id": evil_id, "script": cfg_scripts[0]}),
            capture_output=True,
            text=True,
        )
        if res.returncode != 0:
            raise AssertionError(f"vector 4 VM check failed for {evil_id!r}: {res.stderr}")

    # 5. State file load_state() with malicious object name
    with tempfile.TemporaryDirectory() as tmp:
        sp = os.path.join(tmp, "state.json")
        with open(sp, "w", encoding="utf-8") as fh:
            json.dump({"objects": [{"name": "x" + PAYLOAD, "frames": [{"coords": xyz.tolist()}]}]}, fh)
        v5 = py2Dmol.view()
        with contextlib.redirect_stdout(io.StringIO()):
            v5.load_state(sp)
        _assert_clean_html(_body_only(v5), "vector 5 load_state")

    # 6. Live replace() under persistence=True and persistence=False
    evil_name = 'my "best" </script> model'
    evil_live_id = 'vid"x</script>'
    for persist in (True, False):
        CAPTURES.clear()
        v6 = py2Dmol.view(id=evil_live_id, persistence=persist)
        v6._share_library = False
        v6.add(xyz, name=evil_name)
        v6.show()
        n_before = len(CAPTURES)
        v6.replace(xyz + 1, name=evil_name)
        assert len(CAPTURES) > n_before, "expected live replace output"
        html_out = CAPTURES[-1][2]
        p6 = _assert_clean_html(html_out, f"vector 6 live replace persist={persist}")
        if not persist:
            live_scripts = [attrs for attrs, _ in p6.scripts if str(attrs.get("id", "")).startswith("py2dmol_live_")]
            assert len(live_scripts) == 1
            raw_prefix = f'<script id="py2dmol_live_{html_lib.escape(evil_live_id, quote=True)}"'
            assert raw_prefix in html_out, "expected HTML-escaped mailbox script id"

    # 7. External bundle URL attribute escaping
    v7 = py2Dmol.view()
    v7.add(xyz, name="a")
    h7 = v7.to_html(bundle='x"><img src=x onerror=alert(1)>')
    _assert_clean_html(h7, "vector 7 external bundle attribute")

    print("PASS PY-7 HTML attribute and inline <script> XSS escaping")


def _notebook_bundle_for_core_tests():
    """Return path to notebook bundle (staged, verified, or temporary build)."""
    root = ROOT
    bundle_abs = os.path.join(root, "py2Dmol", "resources", "bundles", "py2Dmol.notebook.min.js")
    if os.environ.get("PY2DMOL_STAGE_OF"):
        return bundle_abs, None
    bundle_tool = os.path.join(root, "tools", "bundle.py")
    if os.path.isfile(bundle_tool):
        r = subprocess.run([sys.executable, bundle_tool, "verify", "--fast"], cwd=root, capture_output=True)
        if r.returncode == 0:
            return bundle_abs, None
        tmp = tempfile.mkdtemp(prefix="py2dmol_core_nb_")
        subprocess.check_call([sys.executable, bundle_tool, "build", "--out", tmp, "notebook"], cwd=root, stdout=subprocess.DEVNULL)
        return os.path.join(tmp, "py2Dmol.notebook.min.js"), tmp
    return bundle_abs, None


def test_py_1_to_4_publisher_and_compat():
    """Verify PY-1 (no seq reuse), PY-2 (v2.0 compat/NaN), PY-3 (no deepcopy), PY-4 (_last_op)."""
    import base64
    from py2Dmol._frame_codec import map_cap

    xyz = np.array([[0.0, 0.0, 0.0], [3.8, 0.0, 0.0], [7.6, 1.4, 0.0], [11.4, 0.0, 0.0]])

    # PY-1: interrupted send never reuses seq on subsequent live operation
    CAPTURES.clear()
    v1 = py2Dmol.view(persistence=True)
    with contextlib.redirect_stdout(io.StringIO()):
        v1.show()
    emitted_seqs = []
    v1._emit_to_output = lambda *a, **k: emitted_seqs.append(k.get("seq"))
    v1.add(xyz, align=False)
    assert emitted_seqs == [2], f"expected seq 2, got {emitted_seqs}"

    def _boom(*a, **k):
        raise KeyboardInterrupt("interrupted")

    v1._emit_to_output = _boom
    try:
        v1.add(xyz + 1.0, align=False)
        raise AssertionError("expected KeyboardInterrupt")
    except KeyboardInterrupt:
        pass
    assert v1._live_seq == 2, "seq should not commit after failed emit"
    v1._emit_to_output = lambda *a, **k: emitted_seqs.append(k.get("seq"))
    v1.add(xyz + 2.0, align=False)
    assert emitted_seqs == [2, 4], f"expected non-reused seq 4 after failed 3, got {emitted_seqs}"

    # PY-2: config.pae.size honored when heatmap missing; NaN refused; non-square map dropped not raised
    with tempfile.TemporaryDirectory() as tmp:
        sp_pae = os.path.join(tmp, "legacy_pae.json")
        raw_pae = np.zeros((4, 4), dtype=np.uint8)
        pae_b64 = base64.b64encode(raw_pae.tobytes()).decode("ascii")
        with open(sp_pae, "w", encoding="utf-8") as fh:
            json.dump({
                "version": "2.0",
                "config": {"viewer_id": "old", "pae": {"enabled": True, "size": 500}},
                "objects": [{
                    "name": "p",
                    "frames": [{
                        "coords": xyz.tolist(),
                        "pae": pae_b64,
                        "pae_n": 4,
                        "maps": {"bad_rect": {"data": [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]]}, "good": {"data": [[1.0, 0.5], [0.5, 1.0]]}},
                    }],
                }],
            }, fh)
        v2 = py2Dmol.view()
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            v2.load_state(sp_pae)
        assert v2.config["heatmap"]["size"] == 500 and map_cap(v2.config) == 500, f"got {v2.config['heatmap']}"
        loaded_maps = v2.objects[0]["frames"][0].get("maps") or {}
        assert "good" in loaded_maps and "bad_rect" not in loaded_maps, f"unexpected maps: {loaded_maps}"
        assert "Warning:" in buf.getvalue()

        # PY-2: non-square nested 2D PAE drops PAE with warning instead of refusing whole scene file
        sp_nsq = os.path.join(tmp, "legacy_nsq_pae.json")
        with open(sp_nsq, "w", encoding="utf-8") as fh:
            json.dump({
                "version": "2.0",
                "objects": [{
                    "name": "p",
                    "frames": [{
                        "coords": xyz.tolist(),
                        "pae": [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]],
                    }],
                }],
            }, fh)
        v_nsq = py2Dmol.view()
        buf_nsq = io.StringIO()
        with contextlib.redirect_stdout(buf_nsq):
            v_nsq.load_state(sp_nsq)
        assert len(v_nsq.objects) == 1 and len(v_nsq.objects[0]["frames"]) == 1
        assert "pae" not in v_nsq.objects[0]["frames"][0]
        assert "Warning:" in buf_nsq.getvalue()

        # Non-finite coords are rejected on add() and load_state()
        bad_coords = xyz.copy()
        bad_coords[0, 0] = np.nan
        try:
            v2.add(bad_coords)
            raise AssertionError("expected ValueError on NaN coords")
        except ValueError:
            pass

    # PY-3: replace() without metadata changes reuses sent_metadata bond list without deepcopy
    v3 = py2Dmol.view(persistence=False)
    big_bonds = [[i, i + 1] for i in range(3)] * 500
    v3.add(xyz, bonds=big_bonds, align=False)
    v3._emit_to_output = lambda *a, **k: None
    with contextlib.redirect_stdout(io.StringIO()):
        v3.show()
    meta_before = v3._sent_metadata["0"]["bonds"]
    v3.replace(xyz + 0.5, align=False)
    assert v3._sent_metadata["0"]["bonds"] is meta_before, "plain replace() should not deepcopy sent bonds"

    # PY-4: _last_op drops HTML/JSON/viewer refs after commit, and show() takes seq 1
    assert v3._publisher._last_op.seq == 2
    assert v3._publisher._last_op.html_content == ""
    assert v3._publisher._last_op.payload is None
    assert v3._publisher._last_op.payload_json is None
    assert v3._publisher._last_op._commit == {}

    print("PASS PY-1..4 publisher seq, v2.0 compat, replace metadata reuse, and _last_op pruning")


def test_py_8_to_22_protocol_and_api():
    """Verify PY-8..22 across publisher, codec, viewer API, gemmi add_pdb, and Node ui.js receiver."""
    import base64
    import shutil
    import threading
    import warnings

    xyz = np.array([[0.0, 0.0, 0.0], [3.8, 0.0, 0.0], [7.6, 1.4, 0.0], [11.4, 0.0, 0.0]])

    # PY-9: persistence=True replace() never overwrites an add() cell
    CAPTURES.clear()
    v9 = py2Dmol.view(persistence=True)
    v9._share_library = False
    with contextlib.redirect_stdout(io.StringIO()):
        v9.show()
    CAPTURES.clear()
    v9.add(xyz, align=False)
    add1_id = CAPTURES[-1][1]
    v9.add(xyz + 1.0, align=False)
    add2_id = CAPTURES[-1][1]
    v9.replace(xyz + 2.0, align=False)
    assert CAPTURES[-1][0] == "display" and CAPTURES[-1][1] != add2_id and CAPTURES[-1][1] != add1_id, (
        f"replace() must not overwrite add cell: {CAPTURES[-1][:2]} vs {add2_id}"
    )
    rep_id = CAPTURES[-1][1]
    v9.replace(xyz + 3.0, align=False)
    assert CAPTURES[-1] == ("update", rep_id, CAPTURES[-1][2]), "consecutive replace updates its own cell"

    # PY-12, PY-17, PY-18, PY-19, PY-20, PY-21 (Python side)
    # PY-12: numpy int64/ndarray in residue_numbers, bonds, contacts, set_color, clip, add_bonds
    v12 = py2Dmol.view(persistence=False)
    v12._emit_to_output = lambda *a, **k: None
    with contextlib.redirect_stdout(io.StringIO()):
        v12.show()
    v12.add(
        xyz,
        chains=["A", "A", "A", "A"],
        residue_numbers=np.arange(10, 14, dtype=np.int64),
        contacts=[[np.int64(0), np.int64(2), np.float32(0.5)]],
        bonds=np.array([[0, 1], [1, 2]], dtype=np.int64),
        align=False,
    )
    v12.add_bonds(np.array([[2, 3]], dtype=np.int64))
    v12.set_color("red", position=np.int64(0), frame=np.int64(0))
    v12.clip(position=np.int64(1))
    assert isinstance(v12.objects[0]["frames"][0]["residue_numbers"][0], int)
    # Failed add on live viewer leaves objects untouched and viewer live
    n_frames_before = len(v12.objects[0]["frames"])
    bad_xyz = xyz.copy()
    bad_xyz[1, 1] = np.nan
    try:
        v12.add(bad_xyz, align=False)
        raise AssertionError("expected ValueError for NaN coords")
    except ValueError:
        pass
    assert len(v12.objects[0]["frames"]) == n_frames_before
    v12.add(xyz + 1.0, align=False)
    assert len(v12.objects[0]["frames"]) == n_frames_before + 1

    # PY-17: no dict aliasing + frame-level chain/position merge
    palette = {"A": "red"}
    va = py2Dmol.view()
    vb = py2Dmol.view()
    va.add(xyz, chains=["A", "A", "B", "B"], align=False)
    vb.add(xyz, chains=["A", "A", "B", "B"], align=False)
    va.set_color(palette, chain=True)
    vb.set_color(palette, chain=True)
    va.set_color("blue", chain="B")
    assert palette == {"A": "red"}, f"caller dict mutated: {palette}"
    assert vb.objects[0]["color"] == {"type": "advanced", "value": {"chain": {"A": "red"}}}, (
        f"sibling viewer color aliased: {vb.objects[0]['color']}"
    )
    va.set_color("green", chain="A", frame=0)
    va.set_color("yellow", chain="B", frame=0)
    assert va.objects[0]["frames"][0]["color"] == {
        "type": "advanced",
        "value": {"chain": {"A": "green", "B": "yellow"}},
    }, f"frame colors overwrote instead of merging: {va.objects[0]['frames'][0]['color']}"

    # PY-18: float32 coords round cleanly via float64
    v18 = py2Dmol.view()
    f32 = np.array([[1.23, 2.51, 3.77], [4.11, 5.19, 6.23], [7.01, 8.02, 9.03]], dtype=np.float32)
    v18.add(f32, align=False)
    assert v18.objects[0]["frames"][0]["coords"][0] == [1.23, 2.51, 3.77], v18.objects[0]["frames"][0]["coords"][0]

    # PY-19: failed batched add restores _is_live = True
    v19 = py2Dmol.view(persistence=False)
    v19._emit_to_output = lambda *a, **k: None
    with contextlib.redirect_stdout(io.StringIO()):
        v19.show()
    batch = np.stack([xyz, xyz.copy()], axis=0)
    batch[1, 0, 0] = np.nan
    try:
        v19.add(batch, align=False)
        raise AssertionError("expected ValueError on batch nan frame")
    except ValueError:
        pass
    assert v19._is_live is True, "batched add failure left viewer non-live"

    # PY-20: two concurrent threads produce strictly unique monotonic seqs
    v20 = py2Dmol.view(persistence=False)
    seq_log = []
    log_lock = threading.Lock()
    v20._emit_to_output = lambda *a, **k: seq_log.append(k.get("seq"))
    with contextlib.redirect_stdout(io.StringIO()):
        v20.show()
    errs = []

    def worker_fn(offset):
        try:
            for k in range(10):
                v20.add(xyz + offset + k * 0.1, align=False)
        except BaseException as exc:
            with log_lock:
                errs.append(exc)

    t1 = threading.Thread(target=worker_fn, args=(0.0,))
    t2 = threading.Thread(target=worker_fn, args=(10.0,))
    t1.start(); t2.start(); t1.join(); t2.join()
    assert not errs, f"thread race errors: {errs}"
    assert len(seq_log) == 20 and len(set(seq_log)) == 20, f"duplicate/missing seqs: {seq_log}"

    # PY-21: NaN PAE -> byte 255, to_html keeps orient, frame name preserved, configless load clears settings
    v21 = py2Dmol.view(sidechains=True)
    pae_nan = np.array([[1.0, np.nan], [np.nan, 2.0]], dtype=np.float64)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        v21.add(xyz[:2], pae=pae_nan, name="obj1", align=False)
    assert not caught, f"unexpected warnings on NaN PAE: {caught}"
    raw_bytes = base64.b64decode(v21.objects[0]["frames"][0]["pae"])
    assert raw_bytes[1] == 255 and raw_bytes[2] == 255, f"NaN PAE should encode as 255, got {list(raw_bytes)}"
    v21.orient()
    assert v21._orient_request is not None
    _ = v21.to_html()
    assert v21._orient_request is not None, "to_html() consumed queued orient()"
    assert "orient" not in v21.config, f"to_html() mutated config['orient']: {v21.config.get('orient')}"
    v21.clip(chain="A")
    v21.objects[0]["frames"][0]["name"] = "named_step"
    with tempfile.TemporaryDirectory() as tmp:
        # PY-21: NaN in saved plddts maps to 0 without RuntimeWarning
        sp_nan_p = os.path.join(tmp, "nan_plddts.json")
        with open(sp_nan_p, "w", encoding="utf-8") as fh:
            json.dump({
                "version": "2.0",
                "objects": [{
                    "name": "np_obj",
                    "frames": [{
                        "coords": xyz[:3].tolist(),
                        "plddts": [90.0, float("nan"), 70.0],
                    }],
                }],
            }, fh)
        v_nan_p = py2Dmol.view()
        with warnings.catch_warnings(record=True) as caught_p:
            warnings.simplefilter("always")
            with contextlib.redirect_stdout(io.StringIO()):
                v_nan_p.load_state(sp_nan_p)
        assert not caught_p, f"unexpected warnings on NaN plddts: {caught_p}"
        assert v_nan_p.objects[0]["frames"][0]["plddts"] == [90, 0, 70]

        sp21 = os.path.join(tmp, "s21.json")
        v21.save_state(sp21)
        v21b = py2Dmol.view()
        with contextlib.redirect_stdout(io.StringIO()):
            v21b.load_state(sp21)
        assert v21b.objects[0]["frames"][0].get("name") == "named_step"
        assert v21b._capture_sidechains is True
        sp_nocfg = os.path.join(tmp, "nocfg.json")
        with open(sp_nocfg, "w", encoding="utf-8") as fh:
            json.dump({"objects": [{"name": "fresh", "frames": [{"coords": xyz.tolist()}]}]}, fh)
        with contextlib.redirect_stdout(io.StringIO()):
            v21b.load_state(sp_nocfg)
        assert v21b._clip is None and v21b._shown_objects is None and v21b._focus is None

    # PY-14 & PY-15: add_pdb(chains=[...]) with multi-copy assembly + add_pdb(name=<earlier>) contacts/scatter
    if HAS_REAL_GEMMI:
        cif_multi = "\n".join([
            "data_TEST",
            "#",
            "loop_",
            "_struct_asym.id",
            "_struct_asym.entity_id",
            "A 1",
            "B 2",
            "#",
            "loop_",
            "_atom_site.group_PDB",
            "_atom_site.id",
            "_atom_site.type_symbol",
            "_atom_site.label_atom_id",
            "_atom_site.label_alt_id",
            "_atom_site.label_comp_id",
            "_atom_site.label_asym_id",
            "_atom_site.label_entity_id",
            "_atom_site.label_seq_id",
            "_atom_site.pdbx_PDB_ins_code",
            "_atom_site.Cartn_x",
            "_atom_site.Cartn_y",
            "_atom_site.Cartn_z",
            "_atom_site.occupancy",
            "_atom_site.B_iso_or_equiv",
            "_atom_site.pdbx_formal_charge",
            "_atom_site.auth_seq_id",
            "_atom_site.auth_comp_id",
            "_atom_site.auth_asym_id",
            "_atom_site.auth_atom_id",
            "_atom_site.pdbx_PDB_model_num",
            "ATOM 1 C CA . ALA A 1 1 ? 0.0 0.0 0.0 1.0 80.0 ? 1 ALA A CA 1",
            "ATOM 2 C CA . GLY A 1 2 ? 3.8 0.0 0.0 1.0 80.0 ? 2 GLY A CA 1",
            "ATOM 3 C CA . ALA B 2 1 ? 0.0 10.0 0.0 1.0 80.0 ? 1 ALA B CA 1",
            "ATOM 4 C CA . GLY B 2 2 ? 3.8 10.0 0.0 1.0 80.0 ? 2 GLY B CA 1",
            "#",
            "loop_",
            "_pdbx_struct_assembly.id",
            "_pdbx_struct_assembly.details",
            "_pdbx_struct_assembly.method_details",
            "_pdbx_struct_assembly.oligomeric_details",
            "_pdbx_struct_assembly.oligomeric_count",
            "1 author_defined_assembly PISA dimeric 2",
            "#",
            "loop_",
            "_pdbx_struct_assembly_gen.assembly_id",
            "_pdbx_struct_assembly_gen.oper_expression",
            "_pdbx_struct_assembly_gen.asym_id_list",
            "1 1,2 A,B",
            "#",
            "loop_",
            "_pdbx_struct_oper_list.id",
            "_pdbx_struct_oper_list.type",
            "_pdbx_struct_oper_list.matrix[1][1]", "_pdbx_struct_oper_list.matrix[1][2]", "_pdbx_struct_oper_list.matrix[1][3]", "_pdbx_struct_oper_list.vector[1]",
            "_pdbx_struct_oper_list.matrix[2][1]", "_pdbx_struct_oper_list.matrix[2][2]", "_pdbx_struct_oper_list.matrix[2][3]", "_pdbx_struct_oper_list.vector[2]",
            "_pdbx_struct_oper_list.matrix[3][1]", "_pdbx_struct_oper_list.matrix[3][2]", "_pdbx_struct_oper_list.matrix[3][3]", "_pdbx_struct_oper_list.vector[3]",
            "1 'identity operation' 1 0 0 0 0 1 0 0 0 0 1 0",
            "2 'crystal symmetry operation' 1 0 0 50 0 1 0 0 0 0 1 0",
            "#",
        ]) + "\n"
        with tempfile.TemporaryDirectory() as tmp:
            cp = os.path.join(tmp, "m.cif")
            with open(cp, "w", encoding="utf-8") as fh:
                fh.write(cif_multi)
            v14 = py2Dmol.view()
            v14.add_pdb(cp, chains=["A"])
            assert len(v14.objects[0]["frames"]) == 1 and len(v14.objects[0]["frames"][0]["coords"]) == 4, (
                f"expected 2 assembly copies of chain A (4 positions), got {v14.objects[0]}"
            )
            assert set(v14.objects[0]["frames"][0]["chains"]) == {"A1", "A2"}, v14.objects[0]["frames"][0]["chains"]
            buf14 = io.StringIO()
            with contextlib.redirect_stdout(buf14):
                v14.add_pdb(cp, chains=["ZZ"], name="none_matched")
            assert "matched no chains" in buf14.getvalue()

            v15 = py2Dmol.view(scatter=True)
            v15.add(xyz, name="earlier", align=False)
            v15.add(xyz + 1.0, name="later", align=False)
            v15.add_pdb(cp, name="earlier", contacts=[[0, 1, 1.0]], scatter=[[1.0, 2.0]])
            assert v15.objects[0].get("contacts") == [[0, 1, 1.0]], f"contacts missed earlier obj: {v15.objects[0]}"
            assert v15.objects[1].get("contacts") is None, f"later obj received earlier contacts: {v15.objects[1]}"
    else:
        # Lightweight mock gemmi so PY-14 & PY-15 still verify under minimal system python3
        import py2Dmol.viewer as _vm

        class _StubAtom:
            def __init__(self, name, pos, element="C", b_iso=80.0):
                self.name = name
                self.pos = types.SimpleNamespace(
                    x=pos[0], y=pos[1], z=pos[2],
                    tolist=lambda p=pos: [float(p[0]), float(p[1]), float(p[2])],
                )
                self.element = types.SimpleNamespace(name=element)
                self.b_iso = b_iso

        class _StubResidue:
            def __init__(self, name, num, atoms):
                self.name = name
                self.seqid = types.SimpleNamespace(num=num)
                self._atoms = atoms

            def __contains__(self, atom_name):
                return any(a.name == atom_name for a in self._atoms)

            def __getitem__(self, atom_name):
                return [a for a in self._atoms if a.name == atom_name]

            def __iter__(self):
                return iter(self._atoms)

            def __len__(self):
                return len(self._atoms)

        class _StubChain:
            def __init__(self, name, residues):
                self.name = name
                self._residues = residues

            def __iter__(self):
                return iter(self._residues)

        class _StubModel:
            def __init__(self, chains):
                self._chains = list(chains)

            def __iter__(self):
                return iter(self._chains)

            def clone(self):
                return _StubModel([_StubChain(c.name, list(c._residues)) for c in self._chains])

            def remove_chain(self, cname):
                self._chains = [c for c in self._chains if c.name != cname]

        class _StubStruct:
            def __init__(self, models, assemblies):
                self._models = models
                self.assemblies = assemblies

            def __len__(self):
                return len(self._models)

            def __iter__(self):
                return iter(self._models)

            def __getitem__(self, idx):
                return self._models[idx]

        def _mk_stub_struct():
            r1 = _StubResidue("ALA", 1, [_StubAtom("CA", (0.0, 0.0, 0.0))])
            r2 = _StubResidue("GLY", 2, [_StubAtom("CA", (3.8, 0.0, 0.0))])
            m0 = _StubModel([_StubChain("A", [r1, r2]), _StubChain("B", [r1, r2])])
            return _StubStruct([m0], [types.SimpleNamespace(name="1")])

        orig_gemmi = _vm.gemmi
        stub_gemmi = types.SimpleNamespace(
            HowToNameCopiedChain=types.SimpleNamespace(AddNumber=1),
            read_structure=lambda fp: _mk_stub_struct(),
            make_assembly=lambda asm, m, how: _StubModel(
                [_StubChain(c.name + str(cp), list(c._residues)) for cp in (1, 2) for c in m]
            ),
            find_tabulated_residue=lambda nm: types.SimpleNamespace(
                is_amino_acid=lambda: nm in ("ALA", "GLY"),
                is_nucleic_acid=lambda: False,
            ),
        )
        _vm.gemmi = stub_gemmi
        try:
            v14 = py2Dmol.view()
            v14.add_pdb("stub.cif", chains=["A"])
            assert len(v14.objects[0]["frames"][0]["coords"]) == 4
            assert set(v14.objects[0]["frames"][0]["chains"]) == {"A1", "A2"}

            v15 = py2Dmol.view(scatter=True)
            v15.add(xyz, name="earlier", align=False)
            v15.add(xyz + 1.0, name="later", align=False)
            v15.add_pdb("stub.cif", name="earlier", contacts=[[0, 1, 1.0]], scatter=[[1.0, 2.0]])
            assert v15.objects[0].get("contacts") == [[0, 1, 1.0]]
            assert v15.objects[1].get("contacts") is None
        finally:
            _vm.gemmi = orig_gemmi

    # PY-8, PY-10, PY-11, PY-13, PY-16, PY-22 via Node vm + notebook bundle
    # Build static show() payload for PY-8
    CAPTURES.clear()
    v8 = py2Dmol.view()
    v8._share_library = False
    for k in range(3):
        v8.add(xyz + k, plddts=[91.0] * 4, chains=["A" if k == 0 else "B"] * 4, align=False)
    v8_html = _body_only(v8)
    p8 = _ScriptAndImgParser()
    p8.feed(v8_html)
    static_scripts = [b for _, b in p8.scripts if "py2dmol_staticData" in b]
    assert len(static_scripts) == 1

    # PY-16 distinct container ids on repeated show() of one viewer
    v16 = py2Dmol.view()
    v16._share_library = False
    v16.add(xyz, align=False)
    h16_1 = v16._display_viewer(static_data=v16.objects, include_libs=False)
    v16.clear()
    v16.add(xyz, align=False)
    h16_2 = v16._display_viewer(static_data=v16.objects, include_libs=False)
    vid16 = v16.config["viewer_id"]
    assert f'id="{vid16}"' in h16_1 and f'id="{vid16}__d2"' in h16_2, "repeated show() must assign fresh container DOM id"

    # Prepare live update scripts for PY-11 & PY-22 and sidechain add/replace for PY-13
    CAPTURES.clear()
    v11 = py2Dmol.view(persistence=False)
    v11._share_library = False
    with contextlib.redirect_stdout(io.StringIO()):
        v11.show()
    CAPTURES.clear()
    v11.add(xyz + 1.0, align=False)
    s11_a = CAPTURES[-1][2]
    v11.add(xyz + 2.0, align=False)
    s11_b = CAPTURES[-1][2]

    # PY-8: static payload for scatter / position_names omit-clear parity
    v8r = py2Dmol.view()
    v8r._share_library = False
    v8r.add(xyz, scatter=[1.0, 2.0], position_names=["ALA"] * 4, align=False)
    v8r.add(xyz + 1.0, align=False)
    v8r.add(xyz + 2.0, position_names=["GLY"] * 4, align=False)
    v8r_html = _body_only(v8r)
    p8r = _ScriptAndImgParser()
    p8r.feed(v8r_html)
    v8r_scripts = [b for _, b in p8r.scripts if "py2dmol_staticData" in b]
    assert len(v8r_scripts) == 1

    CAPTURES.clear()
    v22 = py2Dmol.view(persistence=True)
    v22._share_library = False
    with contextlib.redirect_stdout(io.StringIO()):
        v22.show()
    CAPTURES.clear()
    v22.add(xyz + 1.0, align=False)
    s22_a = CAPTURES[-1][2]

    CAPTURES.clear()
    v22_late = py2Dmol.view(persistence=True)
    v22_late._share_library = False
    with contextlib.redirect_stdout(io.StringIO()):
        v22_late.show()
    CAPTURES.clear()
    v22_late.add(xyz + 1.0, align=False)
    v22_late.add(xyz + 2.0, align=False)
    s22_late_a = CAPTURES[0][2]
    s22_late_b = CAPTURES[1][2]

    def _script_body(h):
        sp = _ScriptAndImgParser()
        sp.feed(h)
        return sp.scripts[-1][1]

    v13 = py2Dmol.view(persistence=False, sidechains=True)
    v13._share_library = False
    sc_atoms = [
        [1, "ASN", [["CB", 3.8, 1.5, 0.0, "C"], ["CG", 3.8, 2.2, 1.2, "C"], ["OD1", 4.8, 2.6, 1.8, "O"], ["ND2", 2.7, 2.6, 1.7, "N"]]],
    ]
    CAPTURES.clear()
    with contextlib.redirect_stdout(io.StringIO()):
        v13.show()
    CAPTURES.clear()
    v13.add(xyz, sidechain_atoms=sc_atoms, align=False)
    v13.replace(xyz + 0.5, sidechain_atoms=sc_atoms, align=False)
    import re as _re
    m_add = _re.search(r"const p=(\{.*?\});const f=", CAPTURES[0][2])
    m_rep = _re.search(r"const p=(\{.*?\});const obj=", CAPTURES[1][2])
    assert m_add and m_rep
    p13_add = json.loads(m_add.group(1))
    p13_rep = json.loads(m_rep.group(1))

    bundle_path, tmp_dir = _notebook_bundle_for_core_tests()
    try:
        node_inp = {
            "bundle_path": bundle_path,
            "v8_id": v8.config["viewer_id"],
            "v8_static_script": static_scripts[0],
            "v8r_id": v8r.config["viewer_id"],
            "v8r_static_script": v8r_scripts[0],
            "v11_id": v11.config["viewer_id"],
            "s11_a": _script_body(s11_a),
            "s11_b": _script_body(s11_b),
            "v22_id": v22.config["viewer_id"],
            "s22_a": _script_body(s22_a),
            "v22_late_id": v22_late.config["viewer_id"],
            "s22_late_a": _script_body(s22_late_a),
            "s22_late_b": _script_body(s22_late_b),
            "p13_add": p13_add,
            "p13_rep": p13_rep,
        }
        node_js = r"""
'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const inp = JSON.parse(fs.readFileSync(0, 'utf8'));
const bundleCode = fs.readFileSync(inp.bundle_path, 'utf8');

const channels = new Map();
class MockBroadcastChannel {
    constructor(name) {
        this.name = name;
        this.onmessage = null;
        if (!channels.has(name)) channels.set(name, new Set());
        channels.get(name).add(this);
    }
    postMessage(msg) {
        for (const peer of Array.from(channels.get(this.name) || [])) {
            if (peer !== this && typeof peer.onmessage === 'function') peer.onmessage({ data: msg });
        }
    }
    close() {
        const set = channels.get(this.name);
        if (set) set.delete(this);
    }
}

const makeEl = (tag) => ({
    tagName: String(tag || '').toUpperCase(),
    textContent: '',
    style: {}, dataset: {}, width: 400, height: 400, options: [], value: '', checked: false, hidden: false, disabled: false,
    children: [], nextSibling: null,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    setAttribute() {}, getAttribute: () => null, appendChild() {},
    getBoundingClientRect: () => ({ width: 400, height: 400 }),
    getContext: () => ({
        canvas: { width: 400, height: 400 }, scale() {}, save() {}, restore() {}, clearRect() {},
        fillRect() {}, strokeRect() {}, setTransform() {}, resetTransform() {}, translate() {}, rotate() {},
        clip() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {}, arc() {},
        quadraticCurveTo() {}, bezierCurveTo() {}, fillText() {}, strokeText() {},
        measureText: () => ({ width: 10 }), setLineDash() {}, createLinearGradient: () => ({ addColorStop() {} }),
    }),
    querySelector: () => null, querySelectorAll: () => [], closest: () => null, matches: () => false,
    parentNode: { insertBefore() {}, appendChild() {}, removeChild() {} },
});

const doc = {
    head: { appendChild(el) { if (el && el.tagName === 'SCRIPT' && el.textContent) vm.runInContext(el.textContent, sandbox); } },
    documentElement: { appendChild() {} },
    body: { appendChild() {} },
    createElement: makeEl,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
};

const sandbox = {
    console, Math, Number, String, Boolean, Array, Object, Set, Map, Date,
    Float32Array, Int32Array, Uint16Array, Uint8Array, ArrayBuffer,
    Error, TypeError, RangeError, RegExp, Promise, JSON,
    BroadcastChannel: MockBroadcastChannel,
    Event: function Event(t) { this.type = t; },
    CustomEvent: function CustomEvent(t, opts) { this.type = t; this.detail = opts && opts.detail; },
    setTimeout: () => 0, clearTimeout: () => {}, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    performance: { now: () => 0 }, navigator: {}, TextDecoder,
    ResizeObserver: function () { return { observe() {}, disconnect() {} }; },
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    document: doc,
};
sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
sandbox.window.py2dmol_viewers = {};
sandbox.window.py2dmol_configs = {};
vm.createContext(sandbox);
vm.runInContext(bundleCode, sandbox);

function mount(id, extraCfg) {
    const c = makeEl();
    c.id = id;
    c.isConnected = true;
    const canvasEl = makeEl();
    canvasEl.ownerDocument = doc; c.ownerDocument = doc;
    const skip = new Set(['#stylePanelMount', '#selectionPanelMount', '#selectionPanel', '#scatterContainer', '#scatterCanvas', '#heatmapCanvas', '#objectSelect']);
    const cache = new Map([['#canvas', canvasEl]]);
    c.querySelector = (sel) => skip.has(sel) ? null : (cache.get(sel) || (() => { const e = makeEl(); cache.set(sel, e); return e; })());
    sandbox.window.py2dmol_configs[id] = Object.assign({
        viewer_id: id, display: { size: [400, 400], controls: false, box: false }, rendering: { gpu: false, style: 'tube' },
    }, extraCfg || {});
    sandbox.initializePy2DmolViewer(c, id);
    return sandbox.window.py2dmol_viewers[id];
}

// PY-8: static payload frame inheritance carries plddts & B-chains properly without undefined keys
vm.runInContext(inp.v8_static_script, sandbox);
const api8 = mount(inp.v8_id);
const f8 = api8.renderer.objectsData['0'].frames;
assert.strictEqual(f8.length, 3);
assert.strictEqual(f8[0].plddts[0], 91);
assert.strictEqual(f8[1].plddts[0], 91, 'inherited plddt frame 1');
assert.strictEqual(f8[2].plddts[0], 91, 'inherited plddt frame 2');
assert.strictEqual(f8[1].chains[0], 'B');
assert.strictEqual(f8[2].chains[0], 'B', 'inherited chain frame 2 must not revert to frame 0 A');
for (const k of Object.keys(f8[1])) assert.notStrictEqual(f8[1][k], undefined, 'no undefined own key ' + k);

// PY-8 (R7): omitted scatter / position_names clear instead of carrying forward in static mode
vm.runInContext(inp.v8r_static_script, sandbox);
const api8r = mount(inp.v8r_id);
const f8r = api8r.renderer.objectsData['0'].frames;
assert.strictEqual(f8r.length, 3);
assert.deepStrictEqual(Array.from(f8r[0].scatter), [1.0, 2.0]);
assert.strictEqual(f8r[1].scatter, undefined, 'R7: omitted scatter must not carry forward on static frame 1');
assert.strictEqual(f8r[2].scatter, undefined, 'R7: omitted scatter must not carry forward on static frame 2');
assert.strictEqual(f8r[0].position_names[0], 'ALA');
assert.strictEqual(f8r[1].position_names, undefined, 'R7: omitted position_names must not carry forward on static frame 1');
assert.strictEqual(f8r[2].position_names[0], 'GLY');

// PY-10: out-of-order live appends stay ordered by seq
const api10 = mount('py10_id');
api10.handleIncrementalStateUpdate({ '0': [{ coords: [[3,0,0],[7,0,0],[11,1.4,0],[15,0,0]], align: false }] }, {}, 3, null);
api10.handleIncrementalStateUpdate({ '0': [{ coords: [[2,0,0],[6,0,0],[10,1.4,0],[14,0,0]], align: false }] }, {}, 2, null);
const f10 = api10.renderer.objectsData['0'].frames;
assert.strictEqual(f10.length, 2, 'out-of-order seq 2 must not be dropped');
assert.strictEqual(f10[0].coords[0][0], 2, 'seq 2 ordered before seq 3');
assert.strictEqual(f10[1].coords[0][0], 3);

// PY-10 causal replace + R1 metadata/viewerBlock OOO protection
const mkF = (x) => ({ coords: [[x,0,0],[x+3.8,0,0],[x+7.6,1.4,0],[x+11.4,0,0]], align: false });
const api10r = mount('py10_rep_a');
api10r.handleIncrementalStateUpdate({ '0': [mkF(1)] }, {}, 2, null);
api10r.handleIncrementalStateUpdate({ '0': [mkF(3)] }, {}, 5, null);
api10r.handleReplaceFrame(mkF(9), {}, '0', 4);
api10r.handleIncrementalStateUpdate({ '0': [mkF(2)] }, {}, 3, null);
assert.deepStrictEqual(Array.from(api10r.renderer.objectsData['0'].frames.map((f) => f.coords[0][0])), [1, 9, 3], 'PY-10 [1,2,5,4,3]');

const api10r2 = mount('py10_rep_b');
api10r2.handleIncrementalStateUpdate({ '0': [mkF(3)] }, {}, 5, null);
api10r2.handleReplaceFrame(mkF(9), {}, '0', 4);
api10r2.handleIncrementalStateUpdate({ '0': [mkF(2)] }, {}, 3, null);
api10r2.handleIncrementalStateUpdate({ '0': [mkF(1)] }, {}, 2, null);
assert.deepStrictEqual(Array.from(api10r2.renderer.objectsData['0'].frames.map((f) => f.coords[0][0])), [1, 9, 3], 'PY-10 [1,5,4,3,2]');

const api10m = mount('py10_meta');
api10m.handleIncrementalStateUpdate({ '0': [mkF(1)] }, {}, 2, null);
api10m.handleIncrementalStateUpdate({}, { '0': { color: 'blue' } }, 4, { clip: null });
api10m.handleIncrementalStateUpdate({}, { '0': { color: 'red' } }, 3, { clip: { chain: 'A' } });
assert.strictEqual(api10m.renderer.objectsData['0'].color, 'blue', 'R1: older metadata seq 3 must not overwrite seq 4');

// OPEN_WORK #14: past-window out-of-order plugin tails heal by position while keeping options/source watermarks
const api14 = mount('py14_plug');
const plugSrcV1 = "window.py2dmolPlugins.register({name:'p14',version:'1',apiVersion:1,prims:function(){}});";
const plugSrcOld = "window.__p14OldRan = true; window.py2dmolPlugins.register({name:'p14',version:'0',apiVersion:1,prims:function(){}});";
api14.handleIncrementalStateUpdate({}, {}, 6, { plugins: { p14: { version: '1', apiVersion: 1, options: { shown: true }, payloads_from: 2, payloads: [{ object: null, frame: null, payload: 'p2' }] } } });
api14.handleIncrementalStateUpdate({}, {}, 4, { plugins: { p14: { version: '1', apiVersion: 1, options: { shown: false } } } });
api14.handleIncrementalStateUpdate({}, {}, 3, { plugins: { p14: { version: '1', apiVersion: 1, options: { shown: false }, source: plugSrcV1, payloads: [{ object: null, frame: null, payload: 'p0' }] } } });
api14.handleIncrementalStateUpdate({}, {}, 5, { plugins: { p14: { version: '1', apiVersion: 1, options: { shown: false }, payloads_from: 1, payloads: [{ object: null, frame: null, payload: 'p1' }] } } });
api14.handleIncrementalStateUpdate({}, {}, 2, { plugins: { p14: { version: '0', apiVersion: 1, options: { shown: false }, source: plugSrcOld } } });
const snap14 = sandbox.window.py2dmolPlugins.snapshot(api14.renderer).p14;
assert.deepStrictEqual(snap14.payloads.map((p) => p.payload), ['p0', 'p1', 'p2'], '#14: late plugin tails heal in positional order');
assert.strictEqual(snap14.options.shown, true, '#14: stale options must not overwrite higher seq');
assert(sandbox.window.py2dmolPlugins.list.some((d) => d.name === 'p14'), '#14: late initial source registers plugin');
assert.strictEqual(sandbox.window.__p14OldRan, undefined, '#14: older source below source watermark must not run');

// PY-16: _base_seq ignores stale mailbox & prunes __py2dmolTx.held from prior show()
sandbox.window.__py2dmolTx = {
    py16_base: { held: new Map([[2, { operation: 'incrementalStateUpdate', seq: 2 }], [4, { operation: 'incrementalStateUpdate', seq: 4 }]]) },
};
const api16b = mount('py16_base', { _base_seq: 3 });
assert.strictEqual(sandbox.window.__py2dmolTx.py16_base.held.has(2), false, 'PY-16: held seq <= _base_seq pruned');
assert.strictEqual(sandbox.window.__py2dmolTx.py16_base.held.has(4), true, 'PY-16: held seq > _base_seq retained');
api16b.handleIncrementalStateUpdate({ '0': [mkF(1)] }, {}, 2, null);
assert.strictEqual((api16b.renderer.objectsData['0'] && api16b.renderer.objectsData['0'].frames.length) || 0, 0, 'PY-16: seq <= _base_seq dropped');

// PY-11: pre-ready burst in persistence=False holds ALL messages until viewerReady
vm.runInContext(inp.s11_a, sandbox);
vm.runInContext(inp.s11_b, sandbox);
const held11 = sandbox.window.__py2dmolTx[inp.v11_id].held;
assert.strictEqual(held11.size, 2, 'pre-ready persistence=False holds both updates');
const heard11 = [];
const probe11 = new MockBroadcastChannel('py2dmol_' + inp.v11_id);
probe11.onmessage = (e) => { if (e.data && e.data.operation === 'incrementalStateUpdate') heard11.push(e.data.seq); };
probe11.postMessage({ operation: 'viewerReady', sourceInstanceId: 'p11' });
assert.deepStrictEqual(heard11, [2, 3]);

// PY-13: live add and replace build sidechains table from sidechain_atoms
const api13 = mount('py13_id');
api13.handleIncrementalStateUpdate(inp.p13_add.frames, {}, inp.p13_add.seq, null);
assert(api13.renderer.objectsData['0'].frames[0].sidechains, 'live add builds sidechains table');
api13.handleReplaceFrame(inp.p13_rep.frame, {}, '0', inp.p13_rep.seq);
assert(api13.renderer.objectsData['0'].frames[0].sidechains, 'live replace builds sidechains table');

// PY-16: remounting with same viewerId disposes prior viewer cleanly
const r1_prev = api13.renderer;
const api13_new = mount('py13_id');
assert.strictEqual(r1_prev._disposed, true, 'prior renderer disposed on remount');
assert.strictEqual(!!api13_new.renderer._disposed, false);

// PY-22: Jupyter direct delivery and late-init same-window viewerReady release __py2dmolTx[vid].held
mount(inp.v22_id);
vm.runInContext(inp.s22_a, sandbox);
assert.strictEqual(sandbox.window.__py2dmolTx[inp.v22_id].held.size, 0, 'persistence=True direct delivery holds nothing in memory');
vm.runInContext(inp.s22_late_a, sandbox);
vm.runInContext(inp.s22_late_b, sandbox);
assert.strictEqual(sandbox.window.__py2dmolTx[inp.v22_late_id].held.size, 2, 'pre-mount persistence=True buffers until viewerReady');
const origST = sandbox.setTimeout;
const pendingTimers = [];
sandbox.setTimeout = (fn) => { pendingTimers.push(fn); return pendingTimers.length; };
const api22Late = mount(inp.v22_late_id);
sandbox.setTimeout = origST;
for (const fn of pendingTimers) fn();
assert.strictEqual(api22Late.renderer.objectsData['0'].frames.length, 2, 'late-init viewerReady replays all buffered frames');
assert.strictEqual(sandbox.window.__py2dmolTx[inp.v22_late_id].held.size, 0, 'PY-22: same-window viewerReady clears held after replay');
console.log('Node PY-8/10/11/13/16/22 checks: ok');
"""
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
            json.dump(node_inp, tf)
            tf_path = tf.name
        try:
            wrapped_js = node_js.replace("fs.readFileSync(0, 'utf8')", f"fs.readFileSync({json.dumps(tf_path)}, 'utf8')")
            subprocess.run(["node", "-e", wrapped_js], check=True)
        finally:
            if os.path.exists(tf_path):
                os.remove(tf_path)
    finally:
        if tmp_dir:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    # LIFE-1: auto_dispose / auto_dispose_grace_ms on view() and Grid()
    v_def = py2Dmol.view()
    assert "autoDispose" not in v_def.config and "autoDisposeGraceMs" not in v_def.config, v_def.config
    v_ad = py2Dmol.view(auto_dispose=False, auto_dispose_grace_ms=250)
    assert v_ad.config["autoDispose"] is False and v_ad.config["autoDisposeGraceMs"] == 250, v_ad.config
    v_ad_f = py2Dmol.view(auto_dispose=True, auto_dispose_grace_ms=0.5)
    assert v_ad_f.config["autoDispose"] is True and v_ad_f.config["autoDisposeGraceMs"] == 0.5, v_ad_f.config
    g_ad = py2Dmol.grid(auto_dispose=False, auto_dispose_grace_ms=500)
    gv_ad = g_ad.view()
    assert gv_ad.config["autoDispose"] is False and gv_ad.config["autoDisposeGraceMs"] == 500, gv_ad.config
    for bad_grace in (-1, float("nan"), float("inf"), True, "fast"):
        try:
            py2Dmol.view(auto_dispose_grace_ms=bad_grace)
            raise AssertionError(f"expected ValueError for auto_dispose_grace_ms={bad_grace!r}")
        except ValueError:
            pass

    # PY-1: post-delivery interrupt commits Python cursors; pre-delivery error auto-flushes on next add()
    x_p1 = np.array([[0.0, 0.0, 0.0], [3.8, 0.0, 0.0], [7.6, 1.0, 0.0]])
    v_p1 = py2Dmol.view(persistence=True)
    with contextlib.redirect_stdout(io.StringIO()):
        v_p1.show()
        v_p1.add(x_p1, align=False)
    orig_emit = v_p1._emit_to_output

    def post_deliver_boom(*a, **k):
        orig_emit(*a, **k)
        raise KeyboardInterrupt

    v_p1._emit_to_output = post_deliver_boom
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            v_p1.add(x_p1 + 1.0, align=False)
        raise AssertionError("expected KeyboardInterrupt")
    except KeyboardInterrupt:
        pass
    assert v_p1._publisher.seq == 3 and v_p1._publisher.sent_frame_count.get("0") == 2, (
        v_p1._publisher.seq, v_p1._publisher.sent_frame_count
    )
    assert v_p1._publisher._pending_op is None
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            v_p1.replace(x_p1 + 9.0, align=False)
        raise AssertionError("expected KeyboardInterrupt on replace")
    except KeyboardInterrupt:
        pass
    assert v_p1._publisher.seq == 4 and v_p1.objects[0]["frames"][-1]["coords"][0][0] == 9.0
    v_p1._emit_to_output = orig_emit

    # Interrupted show() after display() completes still commits live state & seq
    v_sh = py2Dmol.view(persistence=True)
    with contextlib.redirect_stdout(io.StringIO()):
        v_sh.add(x_p1, align=False)
    orig_disp = v_sh._display_html

    def post_show_boom(html_str):
        orig_disp(html_str)
        raise KeyboardInterrupt

    v_sh._display_html = post_show_boom
    try:
        with contextlib.redirect_stdout(io.StringIO()):
            v_sh.show()
        raise AssertionError("expected KeyboardInterrupt on show")
    except KeyboardInterrupt:
        pass
    assert v_sh._is_live is True and v_sh._publisher.seq == 1 and v_sh._publisher._issued_seq == 1
    assert "_base_seq" not in v_sh.config

    # PY-12: remaining numpy scalar/array paths serialize cleanly (while NaN still fails)
    v_np = py2Dmol.view()
    with contextlib.redirect_stdout(io.StringIO()):
        v_np.add(x_p1, color={"position": {np.int64(0): "red"}}, align=False)
        json.dumps(v_np.objects[0]["color"], allow_nan=False)
        v_np.set_color("blue", frame=np.int64(0))
        assert v_np.objects[0]["frames"][0]["color"]["value"] == "blue"
        v_np.add_contacts(np.array([[0, 3, 1.0]]))
        assert v_np.objects[0]["contacts"] == [[0.0, 3.0, 1.0]]
        v_np.add_plugin("p_np", {"n": np.int64(1), "v": np.array([1.5])}, frame=np.int64(0), api_version=np.int64(1))
        v_np.set_plugin_option("p_np", "k", np.float32(2.5))
        assert v_np._plugins["p_np"]["payloads"][0]["payload"] == {"n": 1, "v": [1.5]}
        assert v_np._plugins["p_np"]["options"]["k"] == 2.5
        try:
            v_np.add_plugin("p_nan", {"x": np.float64(np.nan)})
            raise AssertionError("expected ValueError for NaN plugin payload")
        except ValueError:
            pass

    # PY-9: persistence=True keeps separate replace handles per object
    handles = {}
    orig_display = py2Dmol.viewer.display

    class _FakeHandle:
        def __init__(self, did, content):
            self.display_id = did
            self.history = [str(content.data if hasattr(content, "data") else content)]

        def update(self, content):
            self.history.append(str(content.data if hasattr(content, "data") else content))

    def fake_display(content, display_id=None):
        h = _FakeHandle(display_id, content)
        handles[display_id] = h
        return h

    py2Dmol.viewer.display = fake_display
    try:
        v_p9 = py2Dmol.view(persistence=True)
        with contextlib.redirect_stdout(io.StringIO()):
            v_p9.show()
            v_p9.add(x_p1, name="a", align=False)
            v_p9.add(x_p1, name="b", align=False)
            v_p9.replace(x_p1, name="a", align=False)
            rep_a_ids = [k for k in handles if k and k.startswith("py2dmol_rep_")]
            assert len(rep_a_ids) == 1
            v_p9.replace(x_p1, name="b", align=False)
            rep_ids = [k for k in handles if k and k.startswith("py2dmol_rep_")]
            assert len(rep_ids) == 2, f"PY-9: expected distinct replace handles for a and b, got {rep_ids}"
            ha, hb = handles[rep_ids[0]], handles[rep_ids[1]]
            assert len(ha.history) == 1 and len(hb.history) == 1
            v_p9.replace(x_p1, name="a", align=False)
            assert len(ha.history) == 2 and len(hb.history) == 1, "PY-9: second replace(a) updates a only"
            v_p9.add(x_p1, name="a", align=False)
            assert "a" not in v_p9._publisher.latest_replace_handles
            assert "b" in v_p9._publisher.latest_replace_handles, "PY-9: add(a) clears only a replace handle"
    finally:
        py2Dmol.viewer.display = orig_display

    print("PASS PY-8..22 Python protocol, compatibility, threading, and receiver checks")


def test_wave10b_regressions():
    """Verify Wave 10B P0 fixes: overlay center, stale _center, atomic load/download, batch slice, biounit, waters, nucleic sc."""
    import http.server
    import threading
    import time
    from py2Dmol import _loaders

    rng = np.random.default_rng(10)
    # 1. Overlay center parity + near-linear timing (200x400)
    N, F = 400, 200
    base = np.cumsum(rng.normal(size=(N, 3)) * 2.0, axis=0)
    frames = [base + rng.normal(size=(N, 3)) * 0.5 for _ in range(F)]
    vo = py2Dmol.view(overlay=True)
    t0 = time.perf_counter()
    for fr in frames:
        vo.add(fr, align=False)
    ov_ms = (time.perf_counter() - t0) * 1000.0
    ref_parts = [np.asarray(f["coords"], dtype=np.float64) for f in vo.objects[0]["frames"][:-1]]
    ref_parts.append(np.asarray(frames[-1], dtype=np.float64))
    ref_center = np.vstack(ref_parts).mean(axis=0)
    got_center = np.asarray(vo.objects[0]["center"], dtype=np.float64)
    assert np.max(np.abs(got_center - ref_center)) < 1e-12, (got_center, ref_center)

    # 2. Stale cross-object _center must not leak onto an empty existing object
    vc = py2Dmol.view(overlay=True)
    vc.add(base[:10] + 100.0, name="a", align=False)
    vc.add(base[:10] + 200.0, name="a", align=False)
    assert vc._center is not None
    vc.new_obj("b")
    vc.add(base[:10], name="a", align=False)
    assert vc._center is not None
    vc.add(base[:10] - 50.0, name="b", align=False)
    assert vc.objects[1].get("center") is None, f"stale _center leaked onto object b: {vc.objects[1].get('center')}"

    # 3. Batch _slice does not mangle shared (2, 2) maps/PAE/plddts/scatter/sidechain_atoms when batch_size == 2
    b_coords = np.stack([
        np.array([[0.0, 0.0, 0.0], [3.8, 0.0, 0.0]]),
        np.array([[1.0, 0.0, 0.0], [4.8, 0.0, 0.0]]),
    ], axis=0)
    shared_pae = np.array([[0.0, 4.0], [4.0, 0.0]])
    shared_map = [[0.0, 1.0], [1.0, 0.0]]
    shared_sc = [
        [0, "ALA", [["CB", 0.0, 1.5, 0.0, "C"]]],
        [1, "ALA", [["CB", 3.8, 1.5, 0.0, "C"]]],
    ]
    vb = py2Dmol.view()
    vb.add(
        b_coords,
        plddts=[85.0, 92.0],
        pae=shared_pae,
        maps={"contact": shared_map},
        scatter=[1.5, 2.5],
        sidechain_atoms=shared_sc,
        align=False,
    )
    assert len(vb.objects[0]["frames"]) == 2
    for fi in (0, 1):
        fr = vb.objects[0]["frames"][fi]
        assert fr.get("plddts") == [85, 92], f"frame {fi} plddts mangled: {fr.get('plddts')}"
        assert fr.get("pae_n") == 2 and fr.get("pae"), f"frame {fi} shared 2x2 pae mangled: {fr.get('pae')}"
        assert fr.get("maps", {}).get("contact", {}).get("n") == 2, f"frame {fi} shared 2x2 map mangled"
        assert fr.get("scatter") == [1.5, 2.5], f"frame {fi} shared scatter mangled: {fr.get('scatter')}"
        assert len(fr.get("sidechain_atoms") or []) == 2, f"frame {fi} shared sidechain_atoms mangled"

    # 4. Atomic download cleans temp file and leaves no truncated dest when server closes early
    class _TruncHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Length", "100")
            self.end_headers()
            self.wfile.write(b"partial")

        def log_message(self, format, *args):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _TruncHandler)
    port = srv.server_address[1]
    thr = threading.Thread(target=srv.serve_forever, daemon=True)
    thr.start()
    try:
        with tempfile.TemporaryDirectory() as tmp:
            dest = os.path.join(tmp, "bad.cif")
            failed = False
            try:
                _loaders._download_atomic(f"http://127.0.0.1:{port}/bad.cif", dest, timeout=5)
            except IOError:
                failed = True
            assert failed, "expected IOError on truncated download"
            assert not os.path.exists(dest), "truncated destination file must not exist"
            assert os.listdir(tmp) == [], f"leftover temp file(s): {os.listdir(tmp)}"
    finally:
        srv.shutdown()
        srv.server_close()

    # 5. Failed add_pdb leaves viewer objects/contacts/scatter untouched
    v_fail = py2Dmol.view(scatter=True)
    v_fail.add(base[:4], name="existing", align=False)
    before_objs = json.dumps(v_fail.objects)
    with contextlib.redirect_stdout(io.StringIO()):
        v_fail.add_pdb("definitely_missing_wave10b.cif", name="new_bad", contacts=[[0, 1, 1.0]])
    assert json.dumps(v_fail.objects) == before_objs, "failed add_pdb mutated viewer state"

    # 6. Subset biounit (2-chain ASU -> 1-chain biounit), water filtering, and nucleic sidechain_atoms
    class _At:
        def __init__(self, nm, pos, elem="C", b=80.0):
            self.name = nm
            self.pos = types.SimpleNamespace(
                x=float(pos[0]), y=float(pos[1]), z=float(pos[2]),
                tolist=lambda p=pos: [float(p[0]), float(p[1]), float(p[2])],
            )
            self.element = types.SimpleNamespace(name=elem)
            self.b_iso = b

    class _Res:
        def __init__(self, nm, num, atoms):
            self.name = nm
            self.seqid = types.SimpleNamespace(num=num)
            self._atoms = atoms

        def __contains__(self, nm):
            return any(a.name == nm for a in self._atoms)

        def __getitem__(self, nm):
            return [a for a in self._atoms if a.name == nm]

        def __iter__(self):
            return iter(self._atoms)

        def __len__(self):
            return len(self._atoms)

    class _Ch:
        def __init__(self, nm, residues):
            self.name = nm
            self._residues = residues

        def __iter__(self):
            return iter(self._residues)

    class _Mod:
        def __init__(self, chains):
            self._chains = list(chains)

        def __iter__(self):
            return iter(self._chains)

        def clone(self):
            return _Mod([_Ch(c.name, list(c._residues)) for c in self._chains])

        def remove_chain(self, nm):
            self._chains = [c for c in self._chains if c.name != nm]

    class _St:
        def __init__(self, models, assemblies):
            self._models = models
            self.assemblies = assemblies

        def __len__(self):
            return len(self._models)

        def __iter__(self):
            return iter(self._models)

        def __getitem__(self, idx):
            return self._models[idx]

    import py2Dmol.viewer as _vm
    rna_res = _Res("A", 1, [
        _At("P", (0, 0, 0), "P"),
        _At("OP1", (0, 1, 0), "O"),
        _At("C4'", (1, 0, 0), "C"),
        _At("O4'", (2, 0, 0), "O"),
        _At("C1'", (3, 0, 0), "C"),
        _At("N9", (4, 0, 0), "N"),
    ])
    prot_res = _Res("ALA", 2, [_At("CA", (0, 0, 0), "C"), _At("CB", (0, 1.5, 0), "C")])
    water_res = _Res("WAT", 3, [_At("O", (5, 5, 5), "O")])
    sol_res = _Res("SOL", 4, [_At("OW", (6, 6, 6), "O")])
    m_asu = _Mod([_Ch("A", [rna_res, water_res, sol_res]), _Ch("B", [prot_res])])
    m_sub = _Mod([_Ch("A", [rna_res])])
    orig_gemmi = _vm.gemmi
    _vm.gemmi = types.SimpleNamespace(
        HowToNameCopiedChain=types.SimpleNamespace(AddNumber=1),
        read_structure=lambda fp: _St([m_asu], [types.SimpleNamespace(name="1")]),
        make_assembly=lambda asm, m, how: m_sub,
        find_tabulated_residue=lambda nm: types.SimpleNamespace(
            is_amino_acid=lambda: nm == "ALA",
            is_nucleic_acid=lambda: nm == "A",
        ),
    )
    try:
        vs = py2Dmol.view(sidechains=True)
        with contextlib.redirect_stdout(io.StringIO()):
            vs.add_pdb("subset_biounit.cif", use_biounit=True, biounit_name="1")
        f0 = vs.objects[0]["frames"][0]
        assert f0["chains"] == ["A"], f"subset biounit dropped to ASU: {f0['chains']}"
        assert f0["position_types"] == ["R"], f0["position_types"]
        sc_rows = f0.get("sidechain_atoms") or []
        assert len(sc_rows) == 1 and sc_rows[0][0] == 0 and sc_rows[0][1] == "A", sc_rows
        kept_names = [a[0] for a in sc_rows[0][2]]
        assert kept_names == ["O4'", "C1'", "N9"], f"unexpected nucleic sidechain atoms: {kept_names}"

        # Water filtering on direct _parse_model call
        parsed = vs._parse_model(m_asu, chains_filter=None)
        assert parsed[2] == ["A", "B"], f"WAT/SOL were not filtered as water: {parsed[2]}"
    finally:
        _vm.gemmi = orig_gemmi

    print(f"PASS Wave 10B regressions (200x400 overlay={ov_ms:.1f} ms)")


if __name__ == "__main__":
    test_py5_downloads()
    test_py6_c_locale_and_setup_metadata()
    test_py7_escaping()
    test_py_1_to_4_publisher_and_compat()
    test_py_8_to_22_protocol_and_api()
    test_wave10b_regressions()
    print("python_core: ALL PASSED")
