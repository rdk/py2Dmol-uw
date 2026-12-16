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
    setup_tree = ast.parse(Path(ROOT, "setup.py").read_text(encoding="utf-8"))
    found_py_req = None
    for node in ast.walk(setup_tree):
        if isinstance(node, ast.keyword) and node.arg == "python_requires":
            found_py_req = ast.literal_eval(node.value)
    assert found_py_req == ">=3.9", f"expected setup.py python_requires='>=3.9', got {found_py_req!r}"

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
    print("PASS PY-6 C-locale UTF-8 read and setup.py python_requires >= 3.9")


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


if __name__ == "__main__":
    test_py5_downloads()
    test_py6_c_locale_and_setup_metadata()
    test_py7_escaping()
    print("python_core: ALL PASSED")
