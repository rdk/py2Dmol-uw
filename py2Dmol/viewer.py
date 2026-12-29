"""
py2Dmol/viewer.py
-----------------
AI Context: MAIN PYTHON INTERFACE
- Defines the `view` class, the primary entry point for Python users.
- Manages the internal list of objects and frames.
- Handles serialization of data to JSON for the frontend.
- Generates HTML/JS for embedding in Jupyter/Colab.
- Implements the "Live Mode" communication bridge (Python -> JS).
"""
import json
import os
import re
import urllib.error  # noqa: F401
import urllib.request  # noqa: F401
import uuid
import importlib.resources
from typing import Any, Dict, FrozenSet, Optional, Sequence, Tuple, Union

import gemmi
import numpy as np
from IPython.display import display, HTML, Javascript, update_display  # noqa: F401

from . import resources as py2dmol_resources
from ._html_builder import build_viewer_html as _build_viewer_html
from ._mutators import (
    add_bonds_impl as _add_bonds_impl,
    add_contacts_impl as _add_contacts_impl,
    add_plugin_impl as _add_plugin_impl,
    set_color_impl as _set_color_impl,
    set_slots_impl as _set_slots_impl,
)
from ._state_io import load_state_impl as _load_state_impl
from ._loaders import (
    _DEFAULT_WATER_NAMES as WATER_NAMES,
    add_pdb_into as _add_pdb_into,
    crowded_ions as _crowded_ions_impl,
    from_afdb_into as _from_afdb_into,
    from_pdb_into as _from_pdb_into,
    get_filepath_from_afdb_id as _get_filepath_from_afdb_id_impl,
    get_filepath_from_pdb_id as _get_filepath_from_pdb_id_impl,
    parse_model as _parse_model_impl,
    parse_pae_json as _parse_pae_json_impl,
)
from ._overlays import (
    contact_form as _contact_form_impl,
    parse_contact_color as _parse_contact_color_impl,
    parse_contacts_file as _parse_contacts_file_impl,
    parse_scatter_csv as _parse_scatter_csv_impl,
    process_bonds as _process_bonds_impl,
    process_contacts as _process_contacts_impl,
    process_scatter as _process_scatter_impl,
)
from ._display import (
    borrow_js as _borrow_js_impl,
    bundle_filename_for as _bundle_filename_for,
    html_escape as _html_escape,  # noqa: F401
    js_single_quoted as _js_single_quoted_impl,
    lend_js as _lend_js_impl,
    lender_on_page as _lender_on_page_impl,
    missing_library_js as _missing_library_js_impl,
    save_html_impl as _save_html_impl,
    to_html_impl as _to_html_impl,
)
from ._viewer_ops import (
    STYLE_ALIASES as _STYLE_ALIASES,
    add_frame_impl as _add_frame_impl,
    normalize_view_init_layout as _normalize_view_init_layout,
    replace_frame_impl as _replace_frame_impl,
    set_basepairs_impl as _set_basepairs_impl,
    set_frame_policy_impl as _set_frame_policy_impl,
    set_opacity_impl as _set_opacity_impl,
    set_sse_impl as _set_sse_impl,
    validate_viewer_scalars as _validate_viewer_scalars,
)
from ._frame_codec import (
    FRAME_ALWAYS,  # noqa: F401
    FRAME_FIELD_TABLE,  # noqa: F401
    FRAME_INHERITED,  # noqa: F401
    FRAME_SEND_NONE,  # noqa: F401
    MAP_LIMITS,  # noqa: F401
    MAP_LIMITS_DEFAULT,  # noqa: F401
    VALID_COLOR_MODES,  # noqa: F401
    _to_json_key,  # noqa: F401
    _to_json_native,
    downsample_square as _downsample_square,  # noqa: F401
    encode_map as _encode_map,  # noqa: F401
    flat_bytes_to_base64 as _flat_bytes,  # noqa: F401
    is_flat_number_list as _is_flat,  # noqa: F401
    map_cap as _map_cap,  # noqa: F401
    merge_advanced_color as _merge_advanced_color,
    normalize_color as _normalize_color,
    normalize_frame_input as _normalize_frame_input,
    strip_advanced_color as _strip_advanced_color,
    validate_saved_count as _saved_count,  # noqa: F401
    validate_saved_matrix as _saved_matrix,  # noqa: F401
)
from ._scene_snapshot import (
    RENDER_STATE_KEYS as _RENDER_STATE_KEYS,
    STATE_VERSIONS as _STATE_VERSIONS,  # noqa: F401
    any_frame_has_map as _snapshot_any_frame_has_map,
    decode_state_snapshot as _decode_state_snapshot,
    detect_redundant_fields as _snapshot_detect_redundant_fields,
    normalize_slots as _normalize_slots,
    project_save_snapshot as _project_save_snapshot,
    project_static_objects as _project_static_objects,
    resolve_current_object as _resolve_current_object,
    sync_viewer_settings_to_config as _snapshot_sync_viewer_settings_to_config,
)
from ._notebook_publisher import (
    NotebookPublisher,
    OP_APPEND,  # noqa: F401
    OP_METADATA_PATCH,  # noqa: F401
    OP_REPLACE_ALL,  # noqa: F401
    OP_REPLACE_LAST,  # noqa: F401
    WIRE_OP_INCREMENTAL as OP_INCREMENTAL_UPDATE,  # noqa: F401
    WIRE_OP_REPLACE_FRAME as OP_REPLACE_FRAME,  # noqa: F401
    collect_object_metadata as _collect_object_metadata,
    encode_script_json as _encode_script_json,
    page_shows_start_of as _snapshot_page_shows_start_of,
)


# ============================================================================
# CONFIG DEFAULTS - Single source of truth
# ============================================================================

DEFAULT_CONFIG = {
    "display": {
        "size": [400, 400],
        "rotate": False,
        "autoplay": False,
        "controls": True,
        "box": True,
        "background": "white"
    },
    "rendering": {
        "style": "tube",
        "thickness": 0,
        "sheet_flat": 0.0,
        "arrows": True,
        "pencil": 0.0,
        "detail": 4,
        "fade": 0,
        "smooth": True,
        "highlight": 1.8,
        "outline_tint": 0.0,
        "shadow": True,
        "shade": 1.0,
        "shadow_strength": 0.5,
        "outline": "full",
        "width": 3.0,
        "ortho": 0.5,
        "cyclic": True,
        # WHICH PAINTER, BY PICKING THE BUNDLE. A bundle carries exactly one,
        # and the renderer works out which from what is loaded - so this is not
        # a runtime switch, it chooses the file inlined into the cell. True
        # writes the WebGL2 one, False the 2D one, which is 46 KB smaller,
        # needs no WebGL2 and is the only one that can save an SVG.
        "gpu": True,
    },
    "color": {
        "mode": "auto",
        "colorblind": False
    },
    # The residue x residue heatmap panel. It draws the PAE and whatever
    # else a frame's `maps` carries; `pae=True` is the same switch under its
    # old name, and normalizeConfig in core/mol.js accepts either.
    "heatmap": {
        "enabled": False,
        "size": 300
    },
    # The confidence trace, one column per residue of the drawn frame. Off by
    # default like the heatmap: it adds a tab, which is a layout change.
    "plddt": {
        "enabled": False,
        "size": 300
    },
    "scatter": {
        "enabled": False,
        "size": 300
    },
    "overlay": {
        "enabled": False
    },
    # THE SELECTION PANEL, AND THE CLICK THAT FILLS IT - one key, off by
    # default. Both used to be the website's alone, because the panel was two
    # hundred lines of markup in index.html; parts/panel.js builds it for every
    # shell now, so a notebook can have it. Off unless asked, because turning
    # it on changes what a click DOES in every existing notebook.
    "selection": {
        "enabled": False
    },
    "cutoffs": {
        "protein_bond": 5.0,
        "nucleic_bond": 7.5,
        # 🔴 None, NOT 2.0 - "the renderer decides", which since src/io/bonds.js
        # means the element table. A default written out here is a value the
        # renderer cannot tell from a caller's choice, and it read it as one:
        # the flat 2.0 A won on every notebook, which is the exact path the
        # table was added for. A number here still means that number and
        # nothing else.
        "ligand_bond": None
    }
}





def _nest_config(**flat):
    """Convert flat kwargs to nested config."""
    config = json.loads(json.dumps(DEFAULT_CONFIG))  # Deep copy
    
    # Display
    if "size" in flat:
        config["display"]["size"] = flat["size"]
    if "rotate" in flat:
        config["display"]["rotate"] = flat["rotate"]
    if "autoplay" in flat:
        config["display"]["autoplay"] = flat["autoplay"]
    if "controls" in flat:
        config["display"]["controls"] = flat["controls"]
    if "box" in flat:
        config["display"]["box"] = flat["box"]
    if "bg" in flat:
        config["display"]["background"] = flat["bg"]
    
    # Rendering
    if "style" in flat:
        config["rendering"]["style"] = flat["style"]
    if "thickness" in flat:
        config["rendering"]["thickness"] = flat["thickness"]
    if "sheet_flat" in flat:
        config["rendering"]["sheet_flat"] = flat["sheet_flat"]
    if "arrows" in flat:
        config["rendering"]["arrows"] = flat["arrows"]
    if "pencil" in flat:
        config["rendering"]["pencil"] = flat["pencil"]
    if "detail" in flat:
        config["rendering"]["detail"] = flat["detail"]
    if "fade" in flat:
        config["rendering"]["fade"] = flat["fade"]
    if flat.get("smooth") is not None:
        config["rendering"]["smooth"] = flat["smooth"]
    if "highlight" in flat:
        config["rendering"]["highlight"] = flat["highlight"]
    if "outline_tint" in flat:
        config["rendering"]["outline_tint"] = flat["outline_tint"]
    if "shadow" in flat:
        config["rendering"]["shadow"] = flat["shadow"]
    if flat.get("shade") is not None:
        config["rendering"]["shade"] = flat["shade"]
    if "shadow_strength" in flat:
        config["rendering"]["shadow_strength"] = flat["shadow_strength"]
    if "outline" in flat:
        config["rendering"]["outline"] = flat["outline"]
    if "width" in flat:
        config["rendering"]["width"] = flat["width"]
    if "ortho" in flat:
        config["rendering"]["ortho"] = flat["ortho"]
    if "gpu" in flat:
        config["rendering"]["gpu"] = flat["gpu"]
    if "cyclic" in flat:
        config["rendering"]["cyclic"] = flat["cyclic"]
    # None = leave the key out so the renderer's default (plates on) applies
    if flat.get("base_plates") is not None:
        config["rendering"]["base_plates"] = flat["base_plates"]
    # named cartoon preset (GUI dropdown label; the VALUES travel as the
    # concrete settings above)
    if flat.get("preset") is not None:
        config["rendering"]["preset"] = flat["preset"]

    # Color
    if "color" in flat:
        config["color"]["mode"] = flat["color"]
    if "colorblind" in flat:
        config["color"]["colorblind"] = flat["colorblind"]
    # None = leave the key out so the renderer's default palette applies
    if flat.get("ss_palette") is not None:
        config["color"]["ss_palette"] = flat["ss_palette"]
    
    # The heatmap panel, under either name. `pae=` came first and is what
    # every notebook that exists passes, so it is accepted and NOT warned
    # about - a rename whose old spelling still works is the whole point.
    if "pae" in flat:
        config["heatmap"]["enabled"] = flat["pae"]
    if "pae_size" in flat:
        config["heatmap"]["size"] = flat["pae_size"]
    if flat.get("heatmap") is not None:
        config["heatmap"]["enabled"] = flat["heatmap"]
    if flat.get("heatmap_size") is not None:
        config["heatmap"]["size"] = flat["heatmap_size"]
    if flat.get("plddt") is not None:
        config["plddt"]["enabled"] = flat["plddt"]
    if flat.get("plddt_size") is not None:
        config["plddt"]["size"] = flat["plddt_size"]

    # Scatter
    if "scatter" in flat:
        if isinstance(flat["scatter"], dict):
            config["scatter"] = {
                "enabled": flat["scatter"].get("enabled", True),
                "size": flat["scatter"].get("size", 300)
            }
        elif flat["scatter"] is True:
            config["scatter"]["enabled"] = True
        elif flat["scatter"] is False:
            config["scatter"]["enabled"] = False
    if "scatter_size" in flat:
        config["scatter"]["size"] = flat["scatter_size"]

    # Overlay
    if "overlay" in flat:
        config["overlay"]["enabled"] = flat["overlay"]

    # Selection: the panel and the click, one key
    if "selection" in flat:
        config["selection"]["enabled"] = flat["selection"]

    # ...AND SEVERAL OBJECTS, which is a different question. Carried as a plain
    # top-level flag and resolved to a list of names in _display_viewer, where
    # the objects it would name actually exist.
    if flat.get("multi"):
        config["multi"] = True

    # Cutoffs
    if "cutoffs" in flat and isinstance(flat["cutoffs"], dict):
        for key in ("protein_bond", "nucleic_bond", "ligand_bond"):
            if key in flat["cutoffs"]:
                config["cutoffs"][key] = float(flat["cutoffs"][key])

    # Auto-dispose options (UI-wired viewers only; omitted when unset)
    if flat.get("auto_dispose") is not None:
        config["autoDispose"] = bool(flat["auto_dispose"])
    if flat.get("auto_dispose_grace_ms") is not None:
        config["autoDisposeGraceMs"] = flat["auto_dispose_grace_ms"]

    return config
    
def _resource_text(relpath):
    """One shipped resource, by its path under py2Dmol/resources/.

    The flat, deprecated reader could only see the top of the package, and the
    resources live in core/, parts/, cartoon/ and panels/ now - so every read
    goes through files() and a relative path. tools/bundle.py and
    tests/packaging.py both scan for these calls to check that what the notebook
    inlines is what setup.py ships.
    """
    return importlib.resources.files(py2dmol_resources).joinpath(relpath).read_text(encoding='utf-8')


# --- PLUGINS (docs/PLUGINS.md) ---------------------------------------------
#
# A plugin is JavaScript that draws things that are not residues, and a payload
# Python hands it. The payload lives on the VIEWER (view._plugins), never on an
# object: save_state writes objects through a whitelist, so a per-object key is
# dropped on the way out - tests/plugin_state.py keeps that as a control.
#
# TRUST. A plugin's source is INLINE SCRIPT in the HTML the reader opens, which
# is exactly what the core is. There is no sandbox and no sandbox is promised:
# open a page with a plugin only as you would open one with any other script.

# Plugins that ship inside py2Dmol itself, so load_state does not call their
# payloads "unknown". None yet.
_BUILTIN_PLUGINS: FrozenSet[str] = frozenset()

# name -> (JavaScript source, version), for plugins registered in THIS process.
_PLUGIN_SOURCES: Dict[str, Tuple[str, Optional[str]]] = {}

_PLUGIN_NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$')


def _check_plugin_name(name):
    if not isinstance(name, str) or not _PLUGIN_NAME.match(name):
        raise ValueError(
            "plugin name %r: use letters, digits, '.', '_' or '-' (at most 64,"
            " starting with a letter or digit) - it becomes an HTML attribute"
            " and a key in the state file" % (name,))
    return name


def register_plugin(name: str, js_source: str, version: Optional[str] = None) -> None:
    """Register an external plugin's JavaScript, to be inlined into every page
    whose viewer carries a payload for ``name`` (see ``view.add_plugin``).

    The source must register itself with ``window.py2dmolPlugins``, in a way
    that works whether it runs before or after the viewer library (the
    notebook loads them in either order)::

        (function () {
          var P = window.py2dmolPlugins = window.py2dmolPlugins || {list: [], pending: []};
          var def = {name: "mine", version: "1", apiVersion: 1, prims: function (ctx) { ... }};
          if (P.register) P.register(def); else P.pending.push(def);
        })();

    THE SOURCE IS INLINED INTO A ``<script>`` ELEMENT, so two sequences cannot
    appear in it and are REFUSED with ValueError rather than escaped: escaping
    ``</script`` or ``<!--`` is only safe inside a string, and this function
    cannot know where in your code it is. Write ``"<\\/script>"`` or
    ``"<" + "!--"`` if you need the text.

    Trust model: plugin JavaScript is inline script in an HTML page the reader
    opens, exactly like the core - there is no sandbox.

    Args:
        name (str): the plugin's name; the key payloads are stored under.
        js_source (str): the JavaScript.
        version (str, optional): recorded with the source, for your own use.
    """
    _check_plugin_name(name)
    if not isinstance(js_source, str):
        raise TypeError("register_plugin: js_source must be str, not %s"
                        % type(js_source).__name__)
    low = js_source.lower()
    for bad in ('</script', '<!--'):
        if bad in low:
            raise ValueError(
                "register_plugin(%r): the source contains %r, which would end or"
                " confuse the <script> element it is inlined into. It cannot be"
                " escaped safely without knowing where in the code it is - write"
                " it so it does not appear literally (\"<\\/script>\","
                " \"<\" + \"!--\")." % (name, bad))
    _PLUGIN_SOURCES[name] = (js_source, version)


def _known_plugin_names():
    return set(_PLUGIN_SOURCES) | set(_BUILTIN_PLUGINS)


# NO best_view HERE ANY MORE. It ran an SVD with numpy on every first frame and
# shipped the resulting rotation in the payload, because the JavaScript side had
# no SVD of its own without numeric.js - a CDN script pulled into every page for
# that one routine. src/io/math.js grew svd3, numeric.js went, and the reason went
# with it.
#
# Orienting is now parts/orient.js, run once when the first frame lands, which
# is the same code the website's Orient button uses. One implementation instead
# of two that could drift - and they had already diverged: this one searched a
# fixed set of candidate orientations, and the JavaScript one relaxes toward the
# best.

# NO KABSCH HERE EITHER. It superposed each frame on the one before it before
# the payload was built, and src/io/math.js has had a Kabsch of its own since
# numeric.js was dropped - so this was a second implementation, in numpy, of an
# answer the browser could reach itself.
#
# src/core/mol.js's addFrame does it now, which is also the single funnel every
# frame arrives through: a static payload, a frame streamed into a live cell,
# and an embed calling addFrame directly. What travels from here is the REQUEST
# - align and allow_reflection - rather than the result.
#
# The last thing numpy did for the viewing geometry went with best_view a
# commit earlier. numpy is still needed for the coordinates themselves.

# Color helpers live in ._frame_codec (re-exported at module top).
# --- view Class ---

"""
PERSISTENCE & LIVE UPDATE SYSTEM
=================================

The `persistence` parameter controls whether output cells are preserved after notebook reload.

**Quick Summary:**
- persistence=True: add() creates new cells, replace() updates last cell  
- persistence=False: Both update single "mailbox" cell (ephemeral)
- add/replace controls JavaScript frame behavior (append vs replace), independent of persistence

**Implementation:**
- Uses DisplayHandle.update() throughout for safety
- MUST use display_id when calling display() for update() to work

For complete documentation, see: docs/archive/technical_readme.md → "Persistence Modes"
"""

# CRYSTALLISATION ADDITIVES - what a structure carries because of how it was
# GROWN rather than because of what it does: buffers, cryoprotectants,
# precipitants and the counter-ions that come with them.
#
# THE SAME LIST AS CRYSTAL_ADDITIVES IN src/io/parse.js, and it has to stay that
# way - a structure opened in the notebook and the same one dropped on the web
# page must not disagree about what is in it. tests/interaction.js compares the
# two and fails if they drift.
#
# Read the note beside the JS copy for what is deliberately NOT here: PO4, BCT,
# SPM, C8E and every transition metal stay visible, because hiding a real
# cofactor is a worse failure than showing a sulfate.
# ...AND A METAL IS FILTERED BY HOW MANY OF IT THERE ARE, not by what it is.
# One magnesium is an active site; 4UG0's 239 are the mortar a ribosome is
# built with. Counted per residue and only for single-atom ones, so a
# photosystem's 60 chlorophylls are untouched. Same number as CROWD_ION_COUNT
# in src/io/parse.js.
CROWD_ION_COUNT = 20

CRYSTAL_ADDITIVES = {
    # precipitants and cryoprotectants
    'SO4', 'GOL', 'EDO', 'PEG', 'PG4', 'PGE', 'P6G', '1PE', '2PE', 'PE4',
    'MPD', 'MRD', 'BU3', 'IPA', 'DIO', 'DOD', 'TRT', 'P33', 'XPE',
    # buffers
    'TRS', 'MES', 'EPE', 'BTB', 'CIT', 'FLC', 'TLA', 'MLA', 'MLI', 'SIN',
    'CAC', 'BIS', 'PIN', 'HEZ', 'IMD', 'TAR', 'MOH',
    # small anions and organics from the drop
    'ACT', 'ACY', 'FMT', 'OXL', 'NO3', 'AZI', 'CN', 'SCN', 'THJ',
    'DMS', 'DMF', 'ACN', 'EOH', 'MEO', 'URE', 'GAI',
    # reducing agents and thiols
    'BME', 'DTT', 'DTU', 'TCE', 'MTN',
    # counter-ions: the alkali metals and halides that come with the buffer.
    # The transition metals are NOT here.
    'NA', 'K', 'CS', 'RB', 'LI', 'CL', 'BR', 'IOD', 'F',
}






# LENDING, AS TWO SCRIPTS AND A QUESTION.
#
# Both carry the BUNDLE NAME as a key. gpu=False and a tube-only viewer are
# different libraries, and a borrower handed the wrong one would come up
# missing a painter with nothing to say about why - so a lender answers only
# for the key it holds.
def _lend_js(key):
    """Answer askers, and announce on arrival for anyone who asked too early."""
    return _lend_js_impl(key, encode_script_json_fn=_encode_script_json)


def _borrow_js(key):
    """Ask, take a copy - and then answer for it too."""
    return _borrow_js_impl(key, encode_script_json_fn=_encode_script_json)


def _can_ask_the_page():
    """Is there a synchronous way to ask the browser what it has?

    This is the whole of what decides whether the library is shared. Where
    the answer is yes, a stale assumption is caught at the next show() and
    costs nothing; where it is no, the only thing available is what this kernel
    remembers writing, and being wrong about that costs a viewer.
    """
    try:
        from google.colab import output as _colab_output   # noqa: PLC0415
        return callable(getattr(_colab_output, 'eval_js', None))
    except Exception:
        return False


def _lender_on_page(key):
    """Is a live frame able to lend this bundle? None when we cannot ask."""
    return _lender_on_page_impl(key, encode_script_json_fn=_encode_script_json)


# WHICH LIBRARY THIS KERNEL HAS ALREADY WRITTEN INTO A CELL.
_LENT_BUNDLE: Optional[str] = None
_LENT_WHERE: Optional[Tuple[Any, Any]] = None
_BUNDLE_KEYS: Dict[str, str] = {}


def _missing_library_js(head):
    """Say it, when the renderer is not there. See view.to_html."""
    return _missing_library_js_impl(head, encode_script_json_fn=_encode_script_json)


def _cell_identity():
    """(cell id, execution count) of the cell running now, or None.

    Read defensively from the kernel's parent header - JupyterLab puts a
    `cellId` in the message metadata and Colab a `colab.cell_id`. Anything
    unexpected returns None, which leaves the sharing exactly as it was.
    """
    try:
        from IPython import get_ipython                    # noqa: PLC0415
        shell = get_ipython()
        if shell is None:
            return None
        meta = (getattr(shell, 'parent_header', None) or {}).get('metadata') or {}
        cell = meta.get('cellId') or (meta.get('colab') or {}).get('cell_id')
        if not cell:
            return None
        return (cell, getattr(shell, 'execution_count', None))
    except Exception:
        return None


# THE ONE NAME FOR THE NOTEBOOK BUNDLE. _display_viewer had it typed in and
# so did the export path, which is two places for a string that must agree:
# save_html names its external file after a hash of THIS bundle, and a viewer
# inlining a different one would ship a page whose library is not the library
# its name claims.
_EXPORT_BUNDLE = "bundles/py2Dmol.notebook.min.js"


def _js_single_quoted(text):
    """Return a safe single-quoted JS string literal for inline <script> blocks."""
    return _js_single_quoted_impl(text, encode_script_json_fn=_encode_script_json)


def _share_key(bundle):
    """The name the lender and the borrower agree on - PATH PLUS CONTENT.

    🔴 IT USED TO BE THE PATH ALONE, and a borrower took whatever the page had
    under that name. In a notebook that is re-run cell by cell - which is how a
    notebook is used - the lending cell can be holding an OLDER library than
    the cell now asking for one, and a payload written by today's viewer.py is
    then handed to yesterday's renderer. Nothing errors: the viewer draws, and
    whatever the two versions disagree about is silently missing. The PAE went
    base64 and an older renderer had no decoder for it, so the plot came up
    empty on a page where everything else looked right.

    Hashing the bundle costs one read, cached here for the process. A borrower
    whose key is not on the page simply inlines its own copy, which is the
    behaviour that was always there for "nobody is lending".
    """
    key = _BUNDLE_KEYS.get(bundle)
    if key is None:
        import hashlib
        digest = hashlib.sha1(_resource_text(bundle).encode('utf-8')).hexdigest()
        key = bundle + '@' + digest[:12]
        _BUNDLE_KEYS[bundle] = key
    return key


# Frame field tables, slot normalization, and residue x residue map codecs are
# owned by py2Dmol._frame_codec and py2Dmol._scene_snapshot.

_SIDECHAIN_BACKBONE = frozenset(('N', 'CA', 'C', 'O', 'OXT'))
# Matches NUCLEIC_BACKBONE_ATOMS in src/io/sidechains.js (keeps O4' and C1' for ribose/base).
_NUCLEIC_SIDECHAIN_BACKBONE = frozenset((
    'P', 'OP1', 'OP2', 'OP3', 'O1P', 'O2P', 'O3P',
    "O5'", "C5'", "C4'", "C3'", "O3'", "C2'", "O2'",
    'O5*', 'C5*', 'C4*', 'C3*', 'O3*', 'C2*', 'O2*',
))


def _sidechain_atoms(residue, is_nucleic=False):
    """One residue's side chain, as the browser's table builder wants it.

    RAW ATOMS, not a table. buildSidechainTable (src/io/sidechains.js) stores
    each atom in the residue's OWN BACKBONE FRAME, using localFrame from the
    cartoon - so the coefficients follow the backbone through a trajectory, an
    alignment and a re-centring. Porting that to Python would be a second copy
    of the geometry, which is how the SAM cofactor came to draw as one sphere.

    The backbone is dropped here rather than there: it is three quarters of the
    atoms of a small residue, and the table has no use for it. PRO and HYP keep
    their N, which the builder needs to close the ring - it asks for it by name
    through SIDECHAIN_KEEP_BACKBONE, so this cannot drop it.
    """
    if is_nucleic:
        backbone = _NUCLEIC_SIDECHAIN_BACKBONE
        keep = None
    else:
        backbone = _SIDECHAIN_BACKBONE
        keep = 'N' if residue.name in ('PRO', 'HYP') else None
    out = []
    for a in residue:
        nm = a.name
        if nm in backbone and nm != keep:
            continue
        if a.element.name.upper() in ('H', 'D'):
            continue
        p = a.pos
        out.append([nm, round(p.x, 2), round(p.y, 2), round(p.z, 2),
                    a.element.name.upper()])
    return out


def _publisher_prop(attr, cast=None):
    """Build a forwarding property onto ``self._publisher.<attr>``."""
    def _get(self):
        return getattr(self._publisher, attr)

    if cast is None:
        def _set(self, value):
            setattr(self._publisher, attr, value)
    else:
        def _set(self, value):
            setattr(self._publisher, attr, cast(value))

    return property(_get, _set)


class view:
    def __init__(
        self,
        size: Tuple[int, int] = (400, 400),
        controls: bool = True,
        box: bool = True,
        color: str = "auto",
        colorblind: bool = False,
        ss_palette: Optional[str] = None,
        style: str = "tube",
        preset: Optional[str] = None,
        smooth: Optional[bool] = None,
        thickness: Optional[float] = None,
        sheet_flat: Optional[float] = None,
        pencil: Optional[float] = None,
        arrows: bool = True,
        base_plates: Optional[bool] = None,
        detail: int = 4,
        fade: float = 0,
        highlight: Optional[float] = None,
        outline_tint: Optional[float] = None,
        shadow: bool = True,
        shade: Optional[float] = None,
        shadow_strength: float = 0.5,
        outline: Optional[str] = None,
        width: Optional[float] = None,
        ortho: float = 0.5,
        gpu: bool = True,
        bg: Optional[str] = None,
        rotate: bool = False,
        autoplay: bool = False,
        heatmap: Union[bool, str, None] = None,
        heatmap_size: Union[int, Sequence[int]] = 300,
        pae: Union[bool, str, None] = None,
        pae_size: Union[int, Sequence[int], None] = None,
        plddt: Optional[bool] = None,
        plddt_size: int = 300,
        scatter: Union[bool, Dict[str, Any], None] = None,
        scatter_size: Union[int, Sequence[int]] = 300,
        overlay: bool = False,
        multi: bool = False,
        cyclic: bool = True,
        sidechains: bool = False,
        selection: bool = False,
        persistence: bool = True,
        id: Optional[str] = None,
        cutoffs: Optional[Dict[str, float]] = None,
        slots: Optional[int] = None,
        auto_dispose: Optional[bool] = None,
        auto_dispose_grace_ms: Optional[float] = None,
    ) -> None:
        """
        Initialize a py2Dmol viewer.

        Args:
            size (tuple): Canvas dimensions (width, height) in pixels. Default (400, 400).
            controls (bool): Show playback controls. Default True.
            box (bool): Show bounding box. Default True.
            color (str): Color mode - "auto", "chain", "rainbow", "plddt", "deepmind", "entropy", "ss" (secondary structure). Default "auto".
            colorblind (bool): Use colorblind-friendly palette. Default False.
            ss_palette (str): Named palette for the "ss" colour mode -
                "pymol" (red/yellow/green, the default) or "jmol"
                (magenta/yellow/white). The SSE dropdown in the Style panel
                while colouring by SSE.
            base_plates (bool): Draw DNA/RNA base plates (the rungs of a
                duplex). None (default) leaves the renderer's default (on).
                The Bases toggle in the Style panel.
            thickness (float): Cartoon slab thickness in Angstroms (default
                0, flat single-sheet ribbons). Raise it for solid slabs.
            detail (int): Cartoon subdivisions per residue, 2-8 (default 4).
                Higher is smoother and proportionally slower. 2 is the
                geometric floor - below it a helix cannot represent its own
                coil and the depth sort has nothing to cut on.
            fade (float): Depth fade, 0-1 (default 0 = off) - geometry
                further back pales toward the page. The Fade slider.
                Lower is deliberately faceted and proportionally faster. Values
                above 0.5 are clamped: past the tuned value the extra stations
                cost time without changing the drawn curves.
            smooth (bool): Smooth shading gradients; False draws one flat
                tone per cartoon face (cel shading) - the Smooth toggle.
                Defaults to False for style="cartoon", True otherwise.
            highlight (float): Brightness lift on faces pointing at the light,
                >= 0 (default 1.8). 0 restores the old behaviour where the base
                colour was the ceiling and lighting could only darken.
            outline_tint (float): Cartoon outline colour, 0-1 (default 0.0).
                0 inks pure black; 1 uses a 0.7 tint of the element's own
                colour, matching ribbon mode.
            preset (str): Named cartoon preset, the Preset dropdown in the
                Style panel - "richardson" (the default for style="cartoon":
                the hand-drawn convention of flat wide helices, thick arrowed
                strands, thin round loops), "ribbon" (plain cartoon) or "3d"
                (solid shaded geometry: thickness 1.0, no outline, smooth
                shading, flat sheets, on a black page). Implies
                style="cartoon". An explicit argument always wins over it.

                You can pass these to style= instead - style="ribbon" is the
                same as preset="ribbon" - and that is usually the clearer way
                to say it.
            style (str): Render style - "tube" (smooth backbone trace) or
                "cartoon" (secondary-structure cartoon: helix/strand ribbons,
                loop tubes). Default "tube". These are the only two, because
                they are the only two draw paths; richardson is a preset.
            shadow (bool): Ribbon cast-shadow effect. Default True.
            shade (float): Cartoon directional shading strength, 0-1
                (default 1). 0 is flat colour; 1 is full light, highlight and
                inner shadow, paired with `highlight` in the panel).
            shadow_strength (float): Shadow intensity 0-1. Default 0.5.
            outline (str): Outline mode - "none", "partial", "full". Default "full".
            bg (str): Page background - "white", or "black" (the default
                for preset="3d"). Black
                inks outlines in white and fades depth toward black. The Dark
                toggle.
            width (float): Line width. Default 3.0.
            ortho (float): Orthographic projection strength 0-1. Default 0.5.
            rotate (bool): Auto-rotate the structure. Default False.
            autoplay (bool): Auto-play animation on load. Default False.
            heatmap (bool): show the residue x residue heatmap panel - the
                PAE and any other map a frame carries. Default False.
            heatmap (bool | str): show the heatmap panel (PAE, contact, ...).
                True puts it BESIDE the structure; **"tab"** puts it on a tab
                over a single viewer instead, which is the same picture in
                half the width -- every view is on the tab strip either way.
            heatmap_size (int): what a MAP is, in pixels - the panel outside a
                slot, and how far a wider matrix is resampled on the way over.
                Default 300. It is NOT the size of the second box: every slot
                is the size this viewer asked for (`size`), and each can be
                dragged from its own corner. Raise it for a big viewer, where
                a 300-cell matrix is drawn up to a larger box.
            pae (bool): the old name for `heatmap`; still accepted.
            pae_size (int): the old name for `heatmap_size`; still accepted.
            scatter (bool/dict): Enable scatter plot. Default None.
            scatter_size (int): Scatter plot size in pixels. Default 300.
            slots (int): how many boxes the viewer has - 1 puts every view on
                the tab strip over the one box, 2 is the structure with a
                panel beside it. Default 2, or 1 when the panel was asked for
                as a tab (`heatmap="tab"`). Which view goes in which is
                `set_slots`.
            overlay (bool): Enable overlay mode (show all frames simultaneously). Default False.
            multi (bool): Draw every object at once rather than one at a time.
                Default False. `overlay` is about FRAMES of one object; this is
                about OBJECTS - two structures added under different names,
                both on screen, the camera widened to take them both in. The
                same thing the website's Multi button does. See show_objects()
                for naming a subset.
            selection (bool): Show the selection panel, and let a click on the
                canvas pick a residue. Default False.

                ONE KEY FOR BOTH, because they are one decision: the panel is
                what shows, acts on and clears a selection, and a click that
                makes one with none of those available is worse than no click -
                which is why picking has always been off in a notebook.

                What the panel gives you is the website's: colour (a PyMOL
                palette, or a scheme, on the main chain and the side chains
                separately), Show/Hide per part, element colours, base plates,
                a secondary-structure override, contacts between a pair, Find
                interactions, and Copy / Cut / Delete. Every one of those is a
                verb the library already had; until now only index.html could
                reach them.

                It costs about 44 KB in the payload, which a notebook pays once
                per document rather than once per viewer.

            sidechains (bool): Carry each residue's side-chain atoms, so they
                can be drawn and so Focus can measure side chain to side chain
                rather than trace to trace. Default False.

                THIS IS THE DATA, NOT THE DRAWING. With it on, name the ones
                you want with show_sidechains() / hide_sidechains(), or let
                focus() pick a neighbourhood's for you. Without it there is
                nothing to draw and show_sidechains() says so.

                THE COST IS PER FRAME, because side-chain atoms are
                coordinates and every frame's differ: a 251-residue design goes
                from 9.0 KB a frame to 37.2, so six frames is 54 KB against 223
                and a hundred would be 2.8 MB. A notebook inlines the payload,
                so that is paid in the .ipynb.

                A VIEWER-WIDE setting rather than a per-load one: the table is
                per FRAME with no inheritance, so a viewer holding some frames
                with side chains and some without would make them appear and
                vanish as the reader steps through.
            cyclic (bool): Close a chain end to end when its termini are within
                bonding range - a cyclic peptide drawn as the ring it is rather
                than as a line with two loose ends. Default True. The Cyclic
                toggle in the Style panel is the same setting.
                RENAMED in 2.0.0 from `detect_cyclic`, to match the toggle and
                the rest of view(), where every argument names a state rather
                than an action.
            persistence (bool): If True (default), each incremental update uses a fresh output
                                cell (classic behavior). If False, updates reuse a single hidden
                                cell (mailbox) to avoid output bloat.
            id (str): Custom viewer ID. If None, auto-generated. Default None.
            auto_dispose (bool, optional): Whether to auto-dispose a UI-wired
                viewer when its container stays detached from the DOM past
                auto_dispose_grace_ms. None (default) leaves the JS default
                (True). Pass False to keep detached viewers alive.
            auto_dispose_grace_ms (float, optional): Grace window in ms before
                a detached UI-wired viewer is auto-disposed (>= 0). None
                (default) leaves the JS default (1000 ms).
            cutoffs (dict): Maximum distances (Å) for drawing bonds. Keys:
                            "protein_bond" (CA-CA, default 5.0),
                            "nucleic_bond" (C4'-C4', default 7.5),
                            "ligand_bond" (heavy-atom). Left unset, bonds are
                            judged per element pair - S-S out to 2.4 A, C-O to
                            1.65, C-I to 2.4 - from src/io/bonds.js, the same
                            table the file parser uses. Give a number and that
                            number is used for every pair, as it always was.
        """
        heatmap, heatmap_size, scatter_size, slots, self._heatmap_asked, self._slots_asked = (
            _normalize_view_init_layout(heatmap, pae, heatmap_size, pae_size, scatter_size, slots)
        )

        # ONE flat list of styles resolving to (draw_path, preset); preset= wins.
        if style not in _STYLE_ALIASES:
            raise ValueError(
                f'Invalid style "{style}" - expected one of '
                + ", ".join(f'"{k}"' for k in _STYLE_ALIASES) + ".")
        if preset is not None and preset not in ("richardson", "ribbon", "3d"):
            raise ValueError(
                f'Invalid preset "{preset}" - expected "richardson", "ribbon" or "3d".')
        if preset is not None:
            style = "cartoon"
        else:
            style, preset = _STYLE_ALIASES[style]
        is3d = preset == "3d"
        if thickness is None:
            thickness = 0.7 if preset == "richardson" else (1.0 if is3d else 0)
        if outline_tint is None:
            outline_tint = 0.8 if preset == "richardson" else 0.0
        if outline is None:
            outline = "none" if is3d else "full"
        if bg is None:
            bg = "black" if is3d else "white"
        if smooth is None:
            smooth = (style != "cartoon") or preset in ("richardson", "3d")
        if highlight is None:
            highlight = 3.0 if preset == "richardson" else (2.0 if is3d else 1.8)
        if shade is None:
            shade = 0.7 if preset == "richardson" else 1.0
        else:
            shade = float(shade)
            if not 0.0 <= shade <= 1.0:
                raise ValueError(
                    "shade must be between 0.0 (flat colour) and 1.0 (full shading)."
                )
        if pencil is None:
            pencil = 1.0 if preset == "richardson" else 0.0
        if sheet_flat is None:
            sheet_flat = 1.0 if (preset == "richardson" or is3d) else 0.0
        (
            detail, fade, pencil, sheet_flat, thickness, smooth, highlight,
            outline_tint, base_plates, auto_dispose, auto_dispose_grace_ms,
        ) = _validate_viewer_scalars(
            detail=detail,
            fade=fade,
            pencil=pencil,
            sheet_flat=sheet_flat,
            thickness=thickness,
            smooth=smooth,
            highlight=highlight,
            outline_tint=outline_tint,
            ss_palette=ss_palette,
            base_plates=base_plates,
            bg=bg,
            auto_dispose=auto_dispose,
            auto_dispose_grace_ms=auto_dispose_grace_ms,
        )

        # Create nested config (accepts flat kwargs for backward compat)
        self.config = _nest_config(
            size=size,
            controls=controls,
            box=box,
            color=color,
            colorblind=colorblind,
            style=style,
            thickness=thickness,
            sheet_flat=sheet_flat,
            arrows=bool(arrows),
            pencil=pencil,
            detail=detail,
            fade=fade,
            smooth=smooth,
            highlight=highlight,
            outline_tint=outline_tint,
            ss_palette=ss_palette,
            base_plates=base_plates,
            # the RESOLVED preset, not just 3d: the viewer derives the
            # richardson geometry profile (cartoonRichardson) from this, so
            # sending None for richardson gave its slider values without its
            # geometry - it used to ride in on style="richardson" instead.
            preset=preset,
            shadow=shadow,
            shade=shade,
            shadow_strength=shadow_strength,
            outline=outline,
            width=width,
            ortho=ortho,
            gpu=gpu,
            bg=bg,
            rotate=rotate,
            autoplay=autoplay,
            heatmap=heatmap,
            heatmap_size=heatmap_size,
            # 🔴 NAMED HERE OR THROWN AWAY. `_nest_config` is called with
            # explicit keywords, so a parameter this call does not name is
            # a parameter the viewer never hears about - the same shape as
            # `align`, `maps` and the per-atom columns, each of which was
            # a working feature that did nothing on one path.
            plddt=plddt,
            plddt_size=plddt_size,
            scatter=scatter,
            scatter_size=scatter_size,
            overlay=overlay,
            selection=selection,
            multi=multi,
            cyclic=cyclic,
            cutoffs=cutoffs,
            auto_dispose=auto_dispose,
            auto_dispose_grace_ms=auto_dispose_grace_ms,
        )
        
        # Add viewer_id to root level
        if id is not None:
            self.config["viewer_id"] = str(id)
        else:
            self.config["viewer_id"] = str(uuid.uuid4())
        
        # The viewer's mode is determined by when .show() is called.
        self.objects: list[Dict[str, Any]] = []  # Store all data
        self._current_object_data: Optional[list[Dict[str, Any]]] = None  # List to hold frames for current object
        self._publisher = NotebookPublisher(persistence=bool(persistence))
        self._data_display_id: Optional[str] = None  # For updating data cell only (not viewer)
        self._coords: Any = None
        self._center: Any = None
        self._overlay_center_acc: Any = None
        self._align = True
        self._allow_reflection = False
        self._plddts: Any = None
        self._chains: Any = None
        self._position_types: Any = None
        self._pae: Any = None
        self._maps: Any = None
        self._scatter: Any = None
        self._position_names: Any = None
        self._position_residue_numbers: Any = None
        self._position_elements: Any = None
        self._sidechain_atoms: Any = None
        # Share the library across notebook cells unless patched off (e.g. tests/colab.py).
        self._share_library = True
        self._display_nonce = 0
        # Durable viewer-level camera/selection/panel settings.
        self._clip: Optional[Dict[str, Any]] = None
        self._shown_objects: Optional[list[str]] = None
        self._focus: Optional[Dict[str, Any]] = None
        if not isinstance(slots, int) or isinstance(slots, bool) or slots < 1:
            raise ValueError(f"slots is how many boxes you want, 1 or more"
                             f" - not {slots!r}")
        if slots > 2:
            raise ValueError(f"slots must be 1 or 2: the shells ship two boxes"
                             f" (the canvas and the panel), not {slots}")
        self._slots: Optional[Dict[str, Any]] = None if slots == 2 else {"views": [], "count": slots}
        self._sidechains: list[Dict[str, Any]] = []
        self._plugins: Dict[str, Any] = {}
        self._capture_sidechains = bool(sidechains)
        self._orient_request: Optional[Dict[str, Any]] = None

    _is_live = _publisher_prop("is_live", bool)
    _managed = _publisher_prop("managed", bool)

    @property
    def _live_seq(self):
        return self._publisher.seq

    @_live_seq.setter
    def _live_seq(self, value):
        seq_val = int(value)
        self._publisher.seq = seq_val
        self._publisher._issued_seq = seq_val

    _mailbox_handle = _publisher_prop("mailbox_handle")
    _latest_output_handle = _publisher_prop("latest_output_handle")
    _persistence = _publisher_prop("persistence", bool)
    _sent_frame_count = _publisher_prop("sent_frame_count")
    _frame_colors_cache = _publisher_prop("frame_colors_cache")
    _dirty_frame_colors = _publisher_prop("dirty_frame_colors")
    _sent_metadata = _publisher_prop("sent_metadata")
    _sent_clip = _publisher_prop("sent_clip")
    _sent_shown_objects = _publisher_prop("sent_shown_objects")
    _sent_focus = _publisher_prop("sent_focus")
    _sent_sidechains = _publisher_prop("sent_sidechains", int)
    _sent_slots = _publisher_prop("sent_slots")
    _sent_plugins = _publisher_prop("sent_plugins")
    _sent_plugin_sources = _publisher_prop("sent_plugin_sources")

    def _apply_frame_state(self, state_attrs: Dict[str, Any]) -> None:
        """Store raw input attributes produced by ``_normalize_frame_input``."""
        for attr, val in state_attrs.items():
            setattr(self, attr, val)

    def _emit_publish_op(self, op) -> None:
        """Forward a prepared ``PublishOperation`` through ``_emit_to_output``."""
        self._emit_to_output(
            op.html_content,
            payload_json=op.payload_json,
            update_last_add=op.update_last_add,
            carries_frames=op.carries_frames,
            seq=op.seq,
            object_name=op.object_name,
            frame_objects=op.frame_objects,
        )

    def _emit_to_output(self, html_content: str, payload_json: Optional[str] = None, update_last_add: bool = False,
                        carries_frames: bool = True, seq: Optional[int] = None,
                        object_name: Optional[str] = None, frame_objects=None) -> None:
        """Emit HTML/JSON payload to the active notebook display handle."""
        viewer_id = self.config["viewer_id"]
        self._publisher.emit_to_output(
            viewer_id,
            html_content,
            payload_json=payload_json,
            update_last_add=update_last_add,
            carries_frames=carries_frames,
            seq=seq,
            object_name=object_name,
            frame_objects=frame_objects,
            display_fn=display,
            html_cls=HTML,
        )

    def _get_data_dict(self):
        """Serialize current raw coordinate/annotation state into a frame dict."""
        if self._coords is None:
            return {}
        frame, _ = _normalize_frame_input(
            self._coords,
            plddts=self._plddts,
            chains=self._chains,
            position_types=self._position_types,
            pae=self._pae,
            scatter=self._scatter,
            align=getattr(self, "_align", False),
            position_names=self._position_names,
            residue_numbers=self._position_residue_numbers,
            allow_reflection=getattr(self, "_allow_reflection", False),
            position_elements=self._position_elements,
            sidechain_atoms=self._sidechain_atoms,
            maps={k: {"data": m, **opts} for k, (m, opts) in self._maps.items()} if self._maps else None,
            config=self.config,
        )
        frame.pop("name", None)
        return frame

    def _update(self, coords, plddts=None, chains=None, position_types=None, pae=None, scatter=None, align=True, position_names=None, residue_numbers=None, atom_types=None, allow_reflection=False, position_elements=None, sidechain_atoms=None, maps=None):
        """Normalize raw input for one frame via the frame codec."""
        frame, state_attrs = _normalize_frame_input(
            coords,
            plddts=plddts,
            chains=chains,
            position_types=position_types,
            pae=pae,
            scatter=scatter,
            align=align,
            position_names=position_names,
            residue_numbers=residue_numbers,
            atom_types=atom_types,
            allow_reflection=allow_reflection,
            position_elements=position_elements,
            sidechain_atoms=sidechain_atoms,
            maps=maps,
            config=self.config,
        )
        self._apply_frame_state(state_attrs)
        return frame

    def _find_object_by_name(self, name):
        """Find and return object by name, or None if not found."""
        for obj in self.objects:
            if obj.get("name") == name:
                return obj
        return None

    def _object_metadata(self, obj: Dict[str, Any]) -> Dict[str, Any]:
        """Collect per-object metadata fields for incremental tracking and diffing."""
        return _collect_object_metadata(obj)

    def _live_post_js(self, op: str, args_js: str) -> str:
        """Build the BroadcastChannel JS snippet for a live update."""
        return self._publisher.live_post_js(op, args_js)

    def _send_incremental_update(self) -> None:
        """Send an ordered incremental update or metadata patch to live viewers."""
        self._publisher.publish_incremental(
            self,
            objects=self.objects,
            plugin_sources=_PLUGIN_SOURCES,
            emit_fn=self._emit_publish_op,
        )

    def _send_replace_update(self, object_name: str, frame_data: Dict[str, Any], meta: Dict[str, Any]) -> None:
        """Send a replace-last update for ``object_name`` when live."""
        self._publisher.publish_replace_last(
            self,
            object_name,
            self._find_object_by_name(object_name),
            frame_data,
            meta,
            mutate_target=False,
            emit_fn=self._emit_publish_op,
        )

    def _any_frame_has_map(self):
        """Return True if any added frame holds ``maps`` or ``pae``."""
        return _snapshot_any_frame_has_map(self.objects)

    def _sync_viewer_settings_to_config(self, *, mark_sent=False):
        """Sync viewer-level settings into self.config before rendering or saving."""
        _snapshot_sync_viewer_settings_to_config(self, self.config, mark_sent=mark_sent)

    def _display_viewer(self, static_data=None, include_libs=True, mark_sent=True):
        """
        Internal: Renders the viewer's HTML directly into a div.

        Args:
            static_data (list, optional):
                - A list of objects (for static 'show()' or hybrid modes).
            include_libs (bool, optional):
                - If True, includes the viewer library scripts (default).
                - If False, skips library injection (for grid cells that reuse libraries).
            mark_sent (bool, optional):
                - Whether rendering updates live publisher sent-state tracking.

        Returns:
            str: The complete HTML string to be displayed.
        """
        html_template = _resource_text('viewer.html')
        def _set_lent_state(share_key, here):
            global _LENT_BUNDLE, _LENT_WHERE
            _LENT_BUNDLE = share_key
            _LENT_WHERE = here
        return _build_viewer_html(
            self,
            html_template=html_template,
            bundle_name=_EXPORT_BUNDLE,
            static_data=static_data,
            include_libs=include_libs,
            mark_sent=mark_sent,
            lent_bundle=_LENT_BUNDLE,
            lent_where=_LENT_WHERE,
            set_lent_fn=_set_lent_state,
            plugin_sources=_PLUGIN_SOURCES,
            resource_text=_resource_text,
            share_key_fn=_share_key,
            borrow_js_fn=_borrow_js,
            lend_js_fn=_lend_js,
            lender_on_page_fn=_lender_on_page,
            cell_identity_fn=_cell_identity,
            encode_script_json_fn=_encode_script_json,
            js_single_quoted_fn=_js_single_quoted,
            project_static_objects_fn=_project_static_objects,
        )

    def _display_html(self, html_string):
        """Displays the HTML simply, without widgets."""
        # We no longer use ipywidgets, just display directly.
        # The .show() method will now print a *new* cell.
        display(HTML(html_string))
        self._last_display_delivered = True

    def clear(self) -> None:
        """Clears all objects and frames from the viewer."""
        self.objects = []
        self._current_object_data = None
        self._coords = None
        self._center = None
        self._overlay_center_acc = None
        self._align = True
        self._allow_reflection = False
        self._plddts = None
        self._chains = None
        self._position_types = None
        self._pae = None
        self._maps = None
        self._scatter = None
        self._position_names = None
        self._position_residue_numbers = None
        self._position_elements = None
        self._sidechain_atoms = None
        self._plugins = {}
        self._publisher.reset_live_state()

    def _parse_contact_color(self, color_str):
        """Parse color string (name, hex, or rgba) to RGB dict."""
        return _parse_contact_color_impl(color_str)

    def _parse_contacts_file(self, filepath):
        """Parse .cst contact file into a list of contact arrays."""
        return _parse_contacts_file_impl(filepath)

    def _contact_form(self, contact):
        """Return ``(color_slot, (end1, end2))`` for a contact, or None."""
        return _contact_form_impl(contact)

    def _process_contacts(self, contacts):
        """Process contacts input (filepath string or list of lists)."""
        return _process_contacts_impl(contacts, _to_json_native)

    def _parse_scatter_csv(self, filepath):
        """Parse a CSV file containing scatter plot data."""
        return _parse_scatter_csv_impl(filepath)

    def _process_scatter(self, scatter):
        """Process scatter input (filepath string or list/array of points)."""
        return _process_scatter_impl(scatter)

    def _process_bonds(self, bonds):
        """Process bonds input (list of [idx1, idx2] bond pairs)."""
        return _process_bonds_impl(bonds)

    def new_obj(self, name: Optional[str] = None, scatter_config: Optional[Dict[str, Any]] = None) -> None:
        """Starts a new object for subsequent 'add' calls.

        Args:
            name (str, optional): Object name; defaults to incremental index.
            scatter_config (dict, optional): Per-object scatter settings (xlabel, ylabel, xlim, ylim).
        """

        # This is a new object, reset the alignment reference
        self._coords = None
        self._center = None
        self._overlay_center_acc = None
        self._align = True
        self._allow_reflection = False
        self._plddts = None
        self._chains = None
        self._position_types = None
        self._pae = None
        self._maps = None
        self._scatter = None
        self._position_names = None
        self._position_residue_numbers = None
        self._position_elements = None
        self._sidechain_atoms = None

        if name is None:
            name = f"{len(self.objects)}"
            
        self._current_object_data = []
        self.objects.append({
            "name": name,
            "frames": self._current_object_data,
            "contacts": None,
            "bonds": None,
            "color": None,
            "scatter_config": scatter_config,
        })
        
        # Send message *only if* in dynamic/hybrid mode and already displayed
        if self._is_live:
            self._send_incremental_update()
    
    def add(
        self,
        coords: Any,
        plddts: Any = None,
        chains: Optional[Sequence[str]] = None,
        position_types: Optional[Sequence[str]] = None,
        pae: Any = None,
        scatter: Any = None,
        name: Optional[str] = None,
        align: bool = True,
        position_names: Optional[Sequence[str]] = None,
        residue_numbers: Optional[Sequence[int]] = None,
        atom_types: Optional[Sequence[str]] = None,
        contacts: Any = None,
        bonds: Any = None,
        color: Any = None,
        scatter_config: Optional[Dict[str, Any]] = None,
        allow_reflection: bool = False,
        position_elements: Optional[Sequence[str]] = None,
        sidechain_atoms: Any = None,
        maps: Optional[Dict[str, Any]] = None,
    ) -> None:
        """
        Adds a new *frame* of data to the viewer.

        Behavior depends on when .show() is called.

        Args:
            coords (np.array): Nx3 array of coordinates.
                               Also supports batched input with shape (batch, N, 3).
            plddts (np.array, optional): N-length array of pLDDT scores.
            chains (list, optional): N-length list of chain identifiers.
            position_types (list, optional): N-length list of position types ('P', 'D', 'R', 'L').
            pae (np.array, optional): LxL PAE matrix.
            maps (dict, optional): more LxL matrices over the same residues,
                by name - `{"contact": p}` - drawn in the same panel, which
                grows a tab strip when there is more than one. The selection
                is unchanged: a box dragged on any of them is the same range
                of residues.

                A bare matrix takes the built-in scale for its name - `pae`
                is 0-31.875 A blue to red, `contact` is 0-1 white to indigo,
                and anything else is read as a probability and drawn in grey.
                A map can say all of it itself instead, and what it says wins:

                    maps={"contact": {"data": m,
                                      "vmin": 0, "vmax": 1,
                                      "colors": ["#ffffff", "#253494"],
                                      "xlabel": "Residue"}}

                `vmin`/`vmax` are the value bounds the bytes are encoded
                against (matplotlib's names, for matplotlib's reason).
                `colors` is a list of stops, evenly spaced or each given a
                position - `[[0, "#00f"], [0.5, "#fff"], [1, "#f00"]]`.
                The map's NAME on its tab is its key - `pae` and `contact`
                are shown as "PAE" and "Contact" and anything else as itself,
                so name the key what you want to read. The tab is always
                shown, so a lone map is named too.
                `xlabel`/`ylabel` caption the axes;
                `pae` defaults to "Scored position" / "Aligned position",
                which is what its two indices mean, and everything else has
                no caption unless you give it one.

                `maps={"pae": {...}}` is a full entry and beats `pae=m`,
                which is the plain door with no styling.
            scatter (list/tuple/dict, optional): Scatter plot data point for this frame.
                   Accepts: [x, y], (x, y), or {"x": x, "y": y}
            name (str, optional): Name for the object. If a different name is provided than the current object, a new object is created.
            align (bool, optional): If True, aligns subsequent frames to the first frame.
                                   Best-view rotation is ALWAYS computed for first frame. Defaults to True.
            allow_reflection (bool, optional): If True, allows mirroring during alignment (may flip chirality). Defaults to False.
            position_names (list, optional): N-length list of position names.
            residue_numbers (list, optional): N-length list of PDB residue sequence numbers (resSeq).
                                              One per position. For ligands, multiple positions may share the same residue number.
            atom_types (list, optional): Backward compatibility alias for position_types (deprecated).
            contacts: Optional contact restraints. Can be a filepath (str) or list of contact arrays.
            bonds (list, optional): List of bonds. Each bond is [atom_idx1,
                atom_idx2]. Given, they are what is drawn. Absent, a ligand's
                bonds are DERIVED from distance - see position_elements.
            position_elements (list, optional): N-length list of chemical
                elements ('C', 'N', 'O', 'S', 'FE', ...). Two things read them:
                atoms are coloured by element, and a ligand's bonds are judged
                per PAIR of elements - S-S out to 2.4 A, C-O to 1.65, C-I to
                2.4 - rather than by one distance for everything. Without them
                every pair uses `cutoffs["ligand_bond"]`, 2.0 A, which misses a
                disulfide at 2.05 and joins an O...O contact at 1.9. Only
                ligand atoms and drawn side chains have an element to read.
            color: Frame-level color. Can be:
                   - String (mode): "chain", "plddt", "rainbow", "auto", "entropy", "deepmind"
                   - String (literal): "red", "#ff0000", etc.
                   - Dict (advanced): {"frame": mode/color, "chain": {...}, "position": {...}}
        """

        return _add_frame_impl(
            self, coords, plddts=plddts, chains=chains, position_types=position_types,
            pae=pae, scatter=scatter, name=name, align=align,
            position_names=position_names, residue_numbers=residue_numbers,
            atom_types=atom_types, contacts=contacts, bonds=bonds, color=color,
            scatter_config=scatter_config, allow_reflection=allow_reflection,
            position_elements=position_elements, sidechain_atoms=sidechain_atoms, maps=maps,
            normalize_frame_input_fn=_normalize_frame_input,
            encode_script_json_fn=_encode_script_json,
            resolve_current_object_fn=_resolve_current_object,
        )

    def replace(
        self,
        coords: Any,
        plddts: Any = None,
        chains: Optional[Sequence[str]] = None,
        position_types: Optional[Sequence[str]] = None,
        pae: Any = None,
        scatter: Any = None,
        name: Optional[str] = None,
        align: bool = True,
        position_names: Optional[Sequence[str]] = None,
        residue_numbers: Optional[Sequence[int]] = None,
        atom_types: Optional[Sequence[str]] = None,
        contacts: Any = None,
        bonds: Any = None,
        color: Any = None,
        scatter_config: Optional[Dict[str, Any]] = None,
        allow_reflection: bool = False,
        position_elements: Optional[Sequence[str]] = None,
        sidechain_atoms: Any = None,
        maps: Optional[Dict[str, Any]] = None,
    ) -> None:
        """
        Replace the last frame of an object in streaming mode (appending if empty).

        Replaces the last frame in both persistence modes (persistence=False
        and persistence=True), matching the browser handler, while cell
        persistence still controls output delivery.
        """
        return _replace_frame_impl(
            self, coords, plddts=plddts, chains=chains, position_types=position_types,
            pae=pae, scatter=scatter, name=name, align=align,
            position_names=position_names, residue_numbers=residue_numbers,
            atom_types=atom_types, contacts=contacts, bonds=bonds, color=color,
            scatter_config=scatter_config, allow_reflection=allow_reflection,
            position_elements=position_elements, sidechain_atoms=sidechain_atoms, maps=maps,
            normalize_frame_input_fn=_normalize_frame_input,
            encode_script_json_fn=_encode_script_json,
        )

    def _positions_on_object(self, verb, name, chain, position, target_obj=None):
        """(the object, the position indices) for a per-object setter.

        ONE READING OF position= AND chain=, for the verbs that write a map
        keyed by position index onto an object - set_sse and set_opacity. It
        was written out inside set_sse, and a second copy in the next verb is
        a second place for the tuple rule to be half-remembered.
        """
        if target_obj is None:
            if not self.objects:
                print(f"Error: No objects loaded. Cannot {verb}.")
                return None, []
            target_obj = self.objects[-1] if name is None else next(
                (o for o in self.objects if o.get("name") == name), None)
            if target_obj is None:
                print(f'Error: Object "{name}" not found.')
                return None, []
        indices = []
        if position is not None:
            if isinstance(position, (int, np.integer)) and not isinstance(position, bool):
                indices = [int(position)]
            elif isinstance(position, tuple) and len(position) == 2:
                indices = list(range(int(position[0]), int(position[1])))
            elif isinstance(position, (list, range, np.ndarray)):
                indices = [int(p) for p in position]
            else:
                raise ValueError(
                    "position must be an int, list, range or (start, end) tuple.")
        if chain is not None:
            frames = target_obj.get("frames") or []
            chains = frames[0].get("chains") if frames else None
            if not chains:
                print("Error: object has no chain information.")
                return None, []
            indices += [i for i, c in enumerate(chains) if c == chain]
        if not indices:
            raise ValueError(f"{verb} needs position= and/or chain=.")
        return target_obj, indices

    @staticmethod
    def _selector(name=None, chain=None, position=None):
        """
        Python's three selector arguments as ONE selector dict, in the JS
        selector's own words, so nothing has to translate it on arrival.
        `positions` is the renderer's index into what it draws, which is what
        Python's `position` has always meant.

        Returns None when nothing was named - which every caller reads as "all
        of it" or "off", and neither needs a second spelling.
        """
        if name is None and chain is None and position is None:
            return None
        sel = {}
        if name is not None:
            sel["object"] = str(name)
        if chain is not None:
            sel["chain"] = str(chain)
        if position is not None:
            if isinstance(position, (int, np.integer)) and not isinstance(position, bool):
                sel["positions"] = [int(position)]
            elif isinstance(position, tuple) and len(position) == 2:
                sel["positions"] = list(range(int(position[0]), int(position[1])))
            elif isinstance(position, (list, range, np.ndarray)):
                sel["positions"] = [int(p) for p in position]
            else:
                raise ValueError(
                    "position must be an int, list, range or (start, end)"
                    " tuple.")
        return sel

    def clip(self, name: Optional[str] = None, chain: Optional[str] = None, position: Any = None) -> None:
        """
        Cut a slab as deep as a selection, and keep it over that selection.

        The depth is the selection's own depth along the view - there is no
        thickness to set. To cut deeper, clip to less. The renderer refits it
        every frame, so it follows the residues as the structure turns rather
        than staying at a fixed depth.

        Args:
            name (str, optional): Object to clip to. Defaults to the last added.
            chain (str, optional): Clip to a whole chain.
            position (int, list, tuple, range, optional): Position index or
                indices. A 2-tuple is a half-open range, matching set_color.

        Examples:
            view.clip(position=(40, 60))   # a slab over residues 40-59
            view.clip(chain="B")           # ...as deep as chain B
            view.clip()                    # off

        Note:
            The same slab the website's Clip panel sets and the embed's
            `v.clip(sel)` asks for - one implementation, in parts/clip.js,
            which every build already carried and none but the website could
            reach.
        """
        self._clip = self._selector(name=name, chain=chain, position=position)
        if self._is_live:
            self._send_incremental_update()

    def show_sidechains(self, name: Optional[str] = None, chain: Optional[str] = None, position: Any = None) -> "view":
        """
        Draw these residues' side chains.

            view = py2Dmol.view(sidechains=True)   # REQUIRED - see below
            view.add_pdb("3PTB")
            view.show_sidechains(position=(40, 60))
            view.show_sidechains(chain="A")
            view.hide_sidechains()                 # all of them off again

        Relative, both of them: show adds to what is drawn and hide subtracts
        from it, and with nothing named the selector means every residue. So
        show_sidechains(chain="A") then hide_sidechains(position=45) is chain A
        without residue 45.

        IT NEEDS THE ATOMS, AND THEY ARE NOT SENT BY DEFAULT. A side chain is
        drawn from its own coordinates, which is a per-frame cost - so
        py2Dmol.view(sidechains=True) is what carries them, and without it
        there is nothing to draw and this raises. See view()'s `sidechains`.

        Args:
            name (str, optional): Object to draw in. Defaults to the current.
            chain (str, optional): A whole chain's side chains.
            position (int, list, tuple, range, optional): Position index or
                indices. A 2-tuple is a half-open range, matching set_color.

        Note:
            The same verb the embed's `v.showSidechains(sel)` calls and the
            website's selection panel drives - one implementation, in
            parts/sidechains.js. focus() draws a neighbourhood's side chains
            for you; this is how to name them yourself.
        """
        return self._request_sidechains(True, name, chain, position)

    def hide_sidechains(self, name: Optional[str] = None, chain: Optional[str] = None, position: Any = None) -> "view":
        """
        Take these residues' side chains away again.

            view.hide_sidechains(position=45)   # one of them
            view.hide_sidechains()              # all of them

        See show_sidechains() - this is its other half, and with nothing named
        it clears every side chain that is out.
        """
        return self._request_sidechains(False, name, chain, position)

    def _request_sidechains(self, on, name, chain, position):
        sel = self._selector(name=name, chain=chain, position=position)
        # HIDE-EVERYTHING IS A RESET, and it is what keeps this list bounded:
        # nothing before it can still be showing, so the requests before it
        # cannot matter to the replay.
        if not on and sel is None:
            self._sidechains = []
            self._sent_sidechains = 0
        self._sidechains.append({"sel": sel, "on": bool(on)})
        if self._is_live:
            self._send_incremental_update()
        return self

    def focus(self, name: Optional[str] = None, chain: Optional[str] = None, position: Any = None, cutoff: Optional[float] = None) -> None:
        """
        Look at one residue or ligand and what it is doing.

            view.focus(chain="C", position=0)   # the ligand and its pocket
            view.focus(position=(40, 41))       # one residue, close up
            view.focus()                        # back out again

        Four things at once, and the next call replaces them rather than
        piling up: the residue is selected, the side chains of everything
        within 5 A of it are drawn (and the last focus's are taken away), the
        camera moves in on the neighbourhood, and a slab is cut around it.

        IT DOES NOT TURN THE STRUCTURE. Only the centre and the zoom move, so
        focusing from one residue to the next walks THROUGH a structure rather
        than spinning it - which is the difference between this and orient().

        Args:
            name (str, optional): Object to focus in. Defaults to the current.
            chain (str, optional): Focus on a whole chain.
            position (int, list, tuple, range, optional): Position index or
                indices. A 2-tuple is a half-open range, matching set_color.
            cutoff (float, optional): How near counts as the neighbourhood, in
                Angstrom. Default 5 - a hydrogen bond is under 3.5 and a salt
                bridge under 4, and past about 6 it is the whole
                neighbourhood.

        Note:
            With nothing named this CLEARS the focus, putting back the side
            chains, the slab and the camera it found. That is why it is one
            verb rather than a focus() and an unfocus().
        """
        sel = self._selector(name=name, chain=chain, position=position)
        if sel is not None and cutoff is not None:
            sel = dict(sel)
            sel["cutoff"] = float(cutoff)
        self._focus = sel
        if self._is_live:
            self._send_incremental_update()

    def set_slots(self, *views: Optional[str], count: Optional[int] = None, big: Union[str, bool, None] = None, small: Union[str, bool, None] = None) -> Any:
        """
        Choose what each slot shows.

            view = py2Dmol.view(pae=True)
            view.add_pdb("AF-Q5VSL9")
            view.set_slots("pae")                       # PAE first
            view.set_slots("structure", "contact")      # slot 1, slot 2
            view.set_slots(None, "contact")             # slot 1 automatic
            view.set_slots("pae", count=1)              # ONE box, tabs over it
            view.set_slots()                            # back to automatic

        A viewer is an ordered list of slots - slot 1 where the structure is,
        slot 2 where the heatmap is - and each can show the structure, any map
        the frames carry (by its key: "pae", "contact", ...) or the scatter
        plot. The same tabs are over every slot, so a reader can swap them by
        hand; this is the same choice made from code.

        Args:
            *views (str): one name per slot, in order: "structure", "scatter",
                or a map's key. `None` in the list hands that slot back to the
                automatic layout, which is not the same as leaving it out -
                a slot you do not name keeps whatever it was told last.

                A SHORT LIST NAMES THE SLOTS IT REACHES and says nothing about
                the rest, so `set_slots("pae")` puts the PAE first and leaves
                the second box exactly as it was. How many boxes there are is
                a different question with its own answer, below.
            count (int, optional): how many slots to use. 1 is one box with
                every view on its tab strip, which is what a notebook cell
                that already chose its own width usually wants; it is also
                `py2Dmol.view(slots=1)`. None leaves the number alone.
            big, small (str, optional): the names this took before the slots
                were numbered, still accepted and still meaning slots 1 and 2.
                `small="none"` (or False) is `count=1`.

        Note:
            A STANDING CHOICE, not a move. A map named before it exists - a PAE
            for a prediction still running - takes its slot when it arrives,
            and until then the slot shows what it would have anyway. With
            nothing named the layout is automatic: the structure first, a map
            beside it, and a map first when there is no structure to draw.
        """
        return _set_slots_impl(self, *views, count=count, big=big, small=small, normalize_slots_fn=_normalize_slots)

    def show_objects(self, names: Union[str, Sequence[str], None] = None) -> None:
        """
        Draw several objects at once, or go back to one at a time.

            view.show_objects()                # every object loaded
            view.show_objects(["apo", "holo"]) # those two
            view.show_objects("apo")           # just that one
            view.show_objects([])              # nothing

        `overlay=True` shows every FRAME of one object; this shows every
        OBJECT. The camera widens once to take in whatever is newly on screen.

        The renderer has drawn several objects at once since the website grew
        its Multi button, and the embed has exposed it as `v.showObjects()`;
        Python had no way to ask for it. `py2Dmol.view(multi=True)` is the same
        thing as a flag, resolved at show() time.

        Args:
            names (str, list, optional): Object names to draw. None (the
                default) means every object that has been added.

        Note:
            "All of them" is resolved here, at the moment of the call, so what
            travels to the browser is always an explicit list.

            NAMING A SET TURNS `multi=True` OFF. The flag means "every object,
            including the ones not added yet", which is a standing instruction
            rather than a list; a caller who names a set has replaced it, and
            leaving the flag on would put the next add() back on screen behind
            their back.
        """
        if names is None:
            self._shown_objects = [o["name"] for o in self.objects]
        else:
            self.config.pop("multi", None)
            if isinstance(names, str):
                self._shown_objects = [names]
            else:
                self._shown_objects = [str(n) for n in names]
        if self._is_live:
            self._send_incremental_update()

    def orient(self, name: Optional[str] = None, chain: Optional[str] = None, position: Any = None, animate: bool = True) -> None:
        """
        Turn the structure to face the reader.

            view.orient()                   # best view of what is on screen
            view.orient(chain="B")          # ...of chain B
            view.orient(position=(40, 60))  # ...of a loop, close up

        A viewer already does this once, unprompted, when the first frame
        lands. This is for afterwards - after show_objects(), after a colour or
        a clip has made some other part of the structure the point.

        Args:
            name (str, optional): Object to frame. Defaults to the current one.
            chain (str, optional): Frame a whole chain.
            position (int, list, tuple, range, optional): Position index or
                indices. A 2-tuple is a half-open range, matching set_color.
            animate (bool): Fly there (default) or jump. A static viewer always
                jumps - it has only just appeared, and a cell that opens
                mid-flight reads as a bug rather than a flourish.

        Note:
            The search is parts/orient.js's, the one the website's Orient
            button, the notebook's Orient button and the first frame all use.
            It orients on WHAT YOU CAN SEE: a hidden residue cannot pull the
            view towards itself.
        """
        # ONE OBJECT, SELECTOR AND OPTIONS TOGETHER, because that is the shape
        # parts/orient.js's orientTo already takes - the same call the embed's
        # v.orient() makes. Nothing on either side has to unpack it.
        #
        # AN ACTION, NOT A STATE. Queued rather than stored: the same request
        # asked for twice means fly there twice, and a state that is diffed
        # against what was last sent would drop the second.
        req = dict(self._selector(name=name, chain=chain, position=position) or {})
        req["animate"] = bool(animate)
        self._orient_request = req
        if self._is_live:
            self._send_incremental_update()

    def set_frame_policy(self, policy: str, name: Optional[str] = None) -> None:
        """
        What this object does when the timeline runs past its last frame.

        Several objects on screen share ONE timeline, as long as the longest
        of them - a frame index is a position in that timeline, not a clock
        each object keeps for itself. This says what a SHORTER object makes of
        a position it does not have a frame for.

        Args:
            policy (str): one of

                "hold" (the default) - stop on the last frame. "There is no
                    more data." A static reference structure beside a
                    trajectory is one frame held, which is what you want.
                "loop" - start again from frame 0. Says the object is
                    PERIODIC, which an MD run or a folding path is not; right
                    for two independent simulations played side by side.
                "stretch" - spread this object's whole trajectory over the
                    whole timeline, so a 20-frame run plays in step with a
                    100-frame one. Says the two are the SAME process sampled
                    at different rates, and invents a correspondence between
                    frames if they are not.

            name (str, optional): Object to apply to. Defaults to the last one
                added.

        Examples:
            view.add(ref)                          # 1 frame
            view.add(traj, name="run")             # 100 frames
            view.set_frame_policy("loop", "run")

        Note:
            With equal frame counts all three policies are the identity, so
            this only ever matters for objects of differing length. "hold" is
            the default because it is the only one that does not assert
            something about data that is not there.
        """
        return _set_frame_policy_impl(self, policy, name=name)

    def set_sse(self, sse: Optional[str], name: Optional[str] = None, chain: Optional[str] = None, position: Any = None) -> None:
        """
        Override the secondary structure of specific residues.

        The automatic assignment is good but not infallible, and a figure
        sometimes wants a region drawn as a helix or strand regardless. This is
        the same override the web interface's SSE control writes, so a structure
        looks the same however it was set up.

        Args:
            sse (str or None): "H" helix, "E" strand/sheet, "C" coil/loop, or
                None to clear the override and return those residues to the
                automatic assignment.
            name (str, optional): Object to apply to. Defaults to the last one added.
            chain (str, optional): Apply to every residue of this chain.
            position (int, list, tuple, range, optional): Position index/indices.
                A 2-tuple is a half-open range, matching set_color.

        Examples:
            view.set_sse("H", position=(20, 35))     # force 20-34 to helix
            view.set_sse("E", chain="B")             # all of chain B as strand
            view.set_sse(None, position=(20, 35))    # back to automatic

        Note:
            Overrides are stored by POSITION INDEX, so they belong to one
            object's numbering - the same limitation the GUI has.
        """
        return _set_sse_impl(self, sse, name=name, chain=chain, position=position)

    def set_basepairs(self, pairs: Any, name: Optional[str] = None) -> None:
        """
        Override the base pairing of nucleic acid residues (DNA/RNA).

        Controls which nucleotides pair as rungs in the double helix cartoon.
        By default, base pairing is inferred from 3D coordinates, complementarity,
        and stacking. This method allows specifying canonical, non-canonical, or
        experimentally determined base pairs directly.

        Args:
            pairs (dict, list of tuples, or None):
                - dict mapping {pos1: pos2, ...}
                - list of tuples [(pos1, pos2), ...]
                - None to clear custom base pairs and return to automatic detection.
            name (str, optional): Object to apply to. Defaults to the last one added.

        Examples:
            view.set_basepairs([(0, 23), (1, 22), (2, 21)])  # duplex rungs
            view.set_basepairs({0: 23, 1: 22})
            view.set_basepairs(None)                         # return to automatic
        """
        return _set_basepairs_impl(self, pairs, name=name)

    def set_opacity(self, opacity: float, name: Optional[str] = None, chain: Optional[str] = None, position: Any = None) -> None:
        """
        Fade residues so what is behind them shows through.

        The case this exists for is a side chain INSIDE the fold: drawn, in the
        scene, and hidden by the cartoon in front of it from every angle worth
        looking from - so moving the camera is not a fix. Fade the backbone
        over it instead.

        Args:
            opacity (float): 1 is solid, 0 hides it, anything between ghosts it.
            name (str, optional): Object name. Defaults to the last added.
            chain (str, optional): Chain id.
            position (int, list, tuple, range, optional): Position index/indices.
                A 2-tuple is a half-open range, matching set_color.

        Examples:
            view.set_opacity(0.25, position=(40, 90))   # ghost 40-89
            view.set_opacity(0.3, chain="A")            # ghost a whole chain
            view.set_opacity(1, chain="A")              # ...and back to solid

        Note:
            Stored by POSITION INDEX against the object, like set_sse and
            set_color, so it travels with the object and survives a save.

            🔴 IT IS A GPU EFFECT. The fade is drawn by dropping pixels on an
            ordered dither, which the WebGL painter does and the 2D fallback
            does not - a viewer that has fallen back to the canvas painter
            draws the structure solid. The panel hides its own slider there for
            the same reason.
        """
        return _set_opacity_impl(self, opacity, name=name, chain=chain, position=position)

    def set_color(self, color: Any, name: Optional[str] = None, chain: Optional[str] = None, position: Any = None, frame: Optional[int] = None) -> Any:
        """
        Set or override color for an object, chain, position, or frame.

        Args:
            color: Color specification. Can be:
                   - String (mode): "chain", "plddt", "rainbow", "auto", "entropy", "deepmind"
                   - String (literal): "red", "#ff0000", etc.
                   - Dict: {"A": "red", "B": "blue"} when chain=True or position=True
                   - Dict (advanced): {"object": mode, "frames": {...}} (legacy format)
                   - None: CLEAR, as far as the same selector reaches - the
                     whole object, or just the chain / positions / frame named.
                     This is how set_color undoes itself, and it works on a
                     live viewer as well as before show().
            name (str, optional): Name of the object to color.
                                 If None, colors the last (most recently added) object.
            chain (str or bool, optional):
                   - str: Single chain ID to color (e.g., "A")
                   - True: Color is a dict mapping chains to colors
                   - None: No chain-specific coloring
            position (int, list, tuple, range, or bool, optional):
                   - int: Single position index to color
                   - list: List of position indices [5, 10, 15, 20]
                   - tuple: Range of positions (start, end) - e.g., (5, 15) colors 5-14
                   - range: Range object - e.g., range(5, 15) colors 5-14
                   - True: Color is a dict mapping positions to colors
                   - None: No position-specific coloring
            frame (int, optional): Specific frame index to color (0-based)

        Examples:
            # Simple: Color entire object
            viewer.set_color("red")
            viewer.set_color("plddt")

            # ...and off again
            viewer.set_color(None)                  # the whole object
            viewer.set_color(None, chain="A")       # chain A only, B untouched
            viewer.set_color(None, position=[2])    # one residue back to default

            # Chain-specific (SIMPLE!)
            viewer.set_color("red", chain="B")                    # Color chain B red
            viewer.set_color({"A": "red", "B": "blue"}, chain=True)  # Multiple chains

            # Position-specific (SIMPLE!)
            viewer.set_color("yellow", position=5)                # Color position 5 yellow
            viewer.set_color("red", position=[5, 10, 15])         # Color multiple positions
            viewer.set_color("blue", position=(10, 20))           # Color range 10-19
            viewer.set_color("green", position=range(0, 10))      # Color range 0-9
            viewer.set_color({0: "red", 10: "blue"}, position=True)  # Dict mapping

            # Frame-specific
            viewer.set_color("green", frame=0)                    # Color frame 0 green

            # Combined with a frame or an object
            viewer.set_color("red", chain="A", frame=0)           # Chain A, in frame 0 only
            viewer.set_color("green", position=(5, 15), frame=1)  # Positions 5-14 in frame 1
            viewer.set_color("yellow", position=[0, 5, 10], name="protein1")

            # chain= and position= TOGETHER are refused - they used to mean
            # the union and a selector elsewhere reads the pair as the
            # intersection. Write the two calls; they merge.

            # Legacy format still works
            viewer.set_color({"frames": {0: "red"}})
        """
        return _set_color_impl(self, color, name, chain, position, frame, normalize_color_fn=_normalize_color, strip_advanced_color_fn=_strip_advanced_color, merge_advanced_color_fn=_merge_advanced_color)


    def add_pdb(
        self,
        filepath: Union[str, os.PathLike[str]],
        chains: Optional[Sequence[str]] = None,
        name: Optional[str] = None,
        paes: Any = None,
        align: bool = True,
        use_biounit: bool = True,
        biounit_name: str = "1",
        load_ligands: bool = True,
        filter_additives: bool = True,
        contacts: Any = None,
        scatter: Any = None,
        color: Any = None,
        scatter_config: Optional[Dict[str, Any]] = None,
        maps: Optional[Dict[str, Any]] = None,
    ) -> Any:
        """
        Loads a structure from a local PDB or CIF file and adds it to the viewer
        as a new frame (or object).

        This method does *not* call .show().

        Multi-model files are added as a single object.

        Args:
            filepath (str): Path to the PDB or CIF file.
            chains (list, optional): Specific chains to load. Defaults to all.
            name (str, optional): Name for the object. If a different name is provided than the current object, a new object is created.
            paes (list, optional): List of PAE matrices to associate with each model.
            maps (dict, optional): more residue x residue matrices by name -
                see add(). A value that is a list as long as the model count
                is one matrix per model, the way `paes` is; anything else is
                shared by every model.
            align (bool, optional): If True, aligns subsequent frames to the first frame.
                                   Best-view rotation is ALWAYS computed for first frame. Defaults to True.
            use_biounit (bool): Build the biological assembly, which is what
                                the molecule actually is - a trimer rather than
                                one protomer. On by default, as on the website.
                                A file with no assembly records is loaded as it
                                is. False for the asymmetric unit.
            biounit_name (str): The name of the assembly to generate (default "1").
            load_ligands (bool): If True, loads ligand atoms. Defaults to True.
            filter_additives (bool): If True, leaves out buffers, cryoprotectants
                and counter-ions - what the crystal was grown in rather than what
                the molecule is. See CRYSTAL_ADDITIVES. Defaults to True.
            contacts: Optional contact restraints. Can be a filepath (str) or list of contact arrays.
            scatter: Optional scatter plot data for trajectory visualization. Can be:
                    - String: filepath to CSV file (first row = header with xlabel,ylabel; subsequent rows = x,y data)
                    - List/array: [[x1, y1], [x2, y2], ...] - one point per model/frame
                    When CSV is provided, xlabel/ylabel are extracted and scatter config is updated.
            color (str, optional): Color for this structure. Can be a color mode (e.g., "chain", "plddt",
                                  "rainbow", "auto", "entropy", "deepmind") or a literal color (e.g., "red", "#ff0000").
        """
        return _add_pdb_into(
            self,
            filepath,
            chains=chains,
            name=name,
            paes=paes,
            align=align,
            use_biounit=use_biounit,
            biounit_name=biounit_name,
            load_ligands=load_ligands,
            filter_additives=filter_additives,
            contacts=contacts,
            scatter=scatter,
            color=color,
            scatter_config=scatter_config,
            maps=maps,
            gemmi_mod=gemmi,
        )

    @staticmethod
    def _crowded_ions(model):
        """Single-atom het residues this model has more than CROWD_ION_COUNT of."""
        return _crowded_ions_impl(model, CROWD_ION_COUNT)

    def _parse_model(self, model, chains_filter, load_ligands=True, filter_additives=True):
        """Helper function to parse a gemmi.Model object."""
        return _parse_model_impl(
            model,
            chains_filter,
            load_ligands=load_ligands,
            filter_additives=filter_additives,
            capture_sidechains=self._capture_sidechains,
            crystal_additives=CRYSTAL_ADDITIVES,
            crowd_ion_count=CROWD_ION_COUNT,
            sidechain_atoms_fn=_sidechain_atoms,
            crowded_ions_fn=self._crowded_ions,
            gemmi_mod=gemmi,
            water_names=WATER_NAMES,
        )

    def add_contacts(self, contacts: Any, name: Optional[str] = None) -> Any:
        """
        Add contact restraints to an object.
        
        Args:
            contacts: Either a filepath (str) to a .cst file, or a list of contact arrays.
                     Contact arrays can be:
                     - Position indices: [idx1, idx2, weight, color?]
                     - Chain+residue: [chain1, res1, chain2, res2, weight, color?]
            name (str, optional): Name of the object to add contacts to.
                                 If None, adds to the last (most recently added) object.
        
        Examples:
            # Load from file
            viewer.add_contacts("contacts.cst")
            viewer.add_contacts("contacts.cst", name="protein1")
            
            # Set programmatically
            contacts = [[10, 50, 1.0], ["A", 10, "B", 50, 0.5, {"r": 255, "g": 0, "b": 0}]]
            viewer.add_contacts(contacts)

            # Take them all off again - this REPLACES rather than appends, so
            # passing nothing is how you say "none"
            viewer.add_contacts([])

        A contact is a LINE BETWEEN TWO POSITIONS. One naming the same position
        at both ends draws nothing and is refused here by name - to colour a
        single residue use `add_pdb(..., color={"position": {i: "#hex"}})` or
        `set_color(color, position=i)`, which are a different path entirely.

        A colour may be a name or a hex string in every form, as in a .cst
        file, or the `{"r": .., "g": .., "b": ..}` the renderer reads.
        """
        return _add_contacts_impl(self, contacts, name)

    def add_bonds(self, bonds: Any, name: Optional[str] = None) -> Any:
        """
        Define explicit bonds between atoms.

        If provided, these bonds replace the default distance-based bonding (2.0 Å cutoff).
        This is useful for ligands or other structures where the automatic bonding is inaccurate.

        Args:
            bonds: A list of bond definitions. Each bond is a list/tuple of:
                   [idx1, idx2]  - Position indices (0-based) of atoms to connect

                   Example: [[0, 1], [1, 2], [2, 3]]  # Connect atoms 0-1, 1-2, 2-3
            name (str, optional): Name of the object to add bonds to.
                                 If None, adds to the last (most recently added) object.

        Examples:
            # Define explicit bonds
            viewer.add_pdb('structure.pdb')
            bonds = [
                [0, 1],   # Connect atom 0 to atom 1
                [1, 2],   # Connect atom 1 to atom 2
                [2, 3],   # Connect atom 2 to atom 3
            ]
            viewer.add_bonds(bonds)
            viewer.show()

            # ...and back to the automatic 2.0 A distance bonding these replace
            viewer.add_bonds([])
        """
        return _add_bonds_impl(self, bonds, name)

    def _get_filepath_from_pdb_id(self, pdb_id):
        """Return a local path for a PDB file or downloaded 4-char PDB code."""
        return _get_filepath_from_pdb_id_impl(pdb_id)

    def _parse_pae_json(self, pae_filepath):
        """Parse a PAE JSON file into a numpy array, or return None."""
        return _parse_pae_json_impl(pae_filepath)

    def _get_filepath_from_afdb_id(self, uniprot_id, download_pae=False):
        """Download an AlphaFold DB structure (and optional PAE) by UniProt ID."""
        return _get_filepath_from_afdb_id_impl(uniprot_id, download_pae=download_pae)

    def from_pdb(
        self,
        pdb_id: str,
        chains: Optional[Sequence[str]] = None,
        name: Optional[str] = None,
        align: bool = True,
        use_biounit: bool = True,
        biounit_name: str = "1",
        load_ligands: bool = True,
        filter_additives: bool = True,
        contacts: Any = None,
        scatter: Any = None,
        color: Any = None,
        ignore_ligands: Optional[bool] = None,
        show: Optional[bool] = None,
        scatter_config: Optional[Dict[str, Any]] = None,
    ) -> Any:
        """
        Loads a structure from a PDB code (downloads from RCSB if not found locally)
        and adds it to the viewer.

        Each call creates a new object (separate structure), but all structures appear
        in the same viewer window. The viewer is displayed on the first call (unless show=False).

        Args:
            pdb_id (str): 4-character PDB code or a path to a local PDB/CIF file.
            chains (list, optional): Specific chains to load. Defaults to all.
            name (str, optional): Name for the object. If not provided, uses the PDB ID.
                                  A different name will automatically create a new object.
            align (bool, optional): If True, aligns coordinates to best view. Defaults to True.
            use_biounit (bool): Build the biological assembly, which is what
                                the molecule actually is - a trimer rather than
                                one protomer. On by default, as on the website.
                                A file with no assembly records is loaded as it
                                is. False for the asymmetric unit.
            biounit_name (str): The name of the assembly to generate (default "1").
            load_ligands (bool): If True, loads ligand atoms. Defaults to True.
            filter_additives (bool): If True, leaves out buffers, cryoprotectants
                and counter-ions - what the crystal was grown in rather than what
                the molecule is. See CRYSTAL_ADDITIVES. Defaults to True.
            contacts: Optional contact restraints. Can be a filepath (str) or list of contact arrays.
            scatter: Optional scatter plot data for trajectory visualization. Can be:
                    - String: filepath to CSV file (first row = header with xlabel,ylabel; subsequent rows = x,y data)
                    - List/array: [[x1, y1], [x2, y2], ...] - one point per model/frame
            color (str, optional): Color for this structure. Can be a color mode (e.g., "chain", "plddt",
                                  "rainbow", "auto", "entropy", "deepmind") or a literal color (e.g., "red", "#ff0000").
            ignore_ligands (bool, optional): Deprecated. If provided, overrides load_ligands.
                                            If True, skips loading ligand atoms (load_ligands=False).
            show (bool, optional): If True, automatically displays the viewer after loading (default behavior).
                                  If False, suppresses auto-display (useful when viewer is managed by Grid).
                                  If None (default), auto-shows unless viewer is in live mode.
        """
        return _from_pdb_into(
            self,
            pdb_id,
            chains=chains,
            name=name,
            align=align,
            use_biounit=use_biounit,
            biounit_name=biounit_name,
            load_ligands=load_ligands,
            filter_additives=filter_additives,
            contacts=contacts,
            scatter=scatter,
            color=color,
            ignore_ligands=ignore_ligands,
            show=show,
            scatter_config=scatter_config,
        )

    def from_afdb(
        self,
        uniprot_id: str,
        chains: Optional[Sequence[str]] = None,
        name: Optional[str] = None,
        align: bool = True,
        use_biounit: bool = True,
        biounit_name: str = "1",
        load_ligands: bool = True,
        scatter: Any = None,
        color: Any = None,
        show: Optional[bool] = None,
    ) -> Any:
        """
        Loads a structure from an AlphaFold DB UniProt ID (downloads from EBI)
        and adds it to the viewer.

        Each call creates a new object (separate structure), but all structures appear
        in the same viewer window. The viewer is displayed on the first call (unless show=False).

        If `pae=True` was set in the `view()` constructor, this will also
        download and display the PAE matrix.

        Args:
            uniprot_id (str): UniProt accession code (e.g., "P0A8I3").
            chains (list, optional): Specific chains to load. Defaults to all.
            name (str, optional): Name for the object. If not provided, uses the UniProt ID.
                                  A different name will automatically create a new object.
            align (bool, optional): If True, aligns coordinates to best view. Defaults to True.
            use_biounit (bool): Build the biological assembly, which is what
                                the molecule actually is - a trimer rather than
                                one protomer. On by default, as on the website.
                                A file with no assembly records is loaded as it
                                is. False for the asymmetric unit.
            biounit_name (str): The name of the assembly to generate (default "1").
            load_ligands (bool): If True, loads ligand atoms. Defaults to True.
            filter_additives (bool): If True, leaves out buffers, cryoprotectants
                and counter-ions - what the crystal was grown in rather than what
                the molecule is. See CRYSTAL_ADDITIVES. Defaults to True.
            scatter: Optional scatter plot data for trajectory visualization. Can be:
                    - String: filepath to CSV file (first row = header with xlabel,ylabel; subsequent rows = x,y data)
                    - List/array: [[x1, y1], [x2, y2], ...] - one point per model/frame
            color (str, optional): Color for this structure. Can be a literal color (e.g., "red", "#ff0000") or a color mode
                                  (e.g., "chain", "plddt", "rainbow", "auto", "entropy", "deepmind").
            show (bool, optional): If True, automatically displays the viewer after loading (default behavior).
                                  If False, suppresses auto-display (useful when viewer is managed by Grid).
                                  If None (default), auto-shows unless viewer is in live mode.
        """
        return _from_afdb_into(
            self,
            uniprot_id,
            chains=chains,
            name=name,
            align=align,
            use_biounit=use_biounit,
            biounit_name=biounit_name,
            load_ligands=load_ligands,
            scatter=scatter,
            color=color,
            show=show,
            download_pae=bool((self.config.get("heatmap") or {}).get("enabled")),
        )
        

    def _mark_published(self):
        """Mark already-rendered objects/settings as live-delivered on the page."""
        self._publisher.mark_published(
            self,
            plugin_sources=_PLUGIN_SOURCES,
            mark_objects=True,
        )

    def show(self) -> None:
        """
        Displays the viewer.

        - If called *before* adding data, it creates an empty "live" viewer
          that will be dynamically updated.

        - If called *after* adding data, it creates a final, 100% static
          viewer that is persistent in the notebook.

        - If already displayed (live), subsequent calls are ignored.
        """
        if self._is_live:
            return

        has_frames = any(obj.get("frames") for obj in self.objects)
        static_arg = self.objects if (has_frames or self.objects) else None
        self._publisher.publish_replace_all(
            self,
            has_frames=has_frames,
            render_html_fn=lambda: self._display_viewer(static_data=static_arg, mark_sent=False),
            display_html_fn=self._display_html,
            plugin_sources=_PLUGIN_SOURCES,
        )
        self._data_display_id = None

    def _detect_redundant_fields(self, frames):
        """Detect fields that are identical across all frames."""
        return _snapshot_detect_redundant_fields(frames)

    def add_plugin(
        self,
        name: str,
        payload: Any,
        object: Optional[str] = None,
        frame: Optional[int] = None,
        options: Optional[Dict[str, Any]] = None,
        version: Optional[str] = None,
        api_version: Optional[int] = None,
    ) -> Any:
        """Give plugin ``name`` a JSON payload to draw from.

        The plugin defines the payload's schema; py2Dmol only carries it - in
        the generated page, and through ``save_state`` / ``load_state``, where
        it is kept even by a process that has never heard of the plugin. It
        lives on the VIEWER, not on an object, and is sent with ``show()``; on
        a viewer already on the page it is sent at once, with the plugin's
        JavaScript if the page does not have it yet. Every style draws it.

        Args:
            name (str): the plugin. Its JavaScript comes from ``register_plugin``
                or ships with py2Dmol.
            payload: anything ``json.dumps`` takes (no NaN, no sets).
            object (str, optional): the object the payload belongs to, as
                ``add_contacts`` binds. None: whatever is drawn.
            frame (int, optional): the frame it belongs to. None: every frame.
            options (dict, optional): plugin options, merged over earlier ones.
            version (str, optional): the plugin version this payload was made for.
            api_version (int, optional): the plugin API version it was made for.

        Returns:
            view: self, so calls chain.
        """
        return _add_plugin_impl(self, name, payload, object, frame, options, version, api_version, check_plugin_name_fn=_check_plugin_name, to_json_native_fn=_to_json_native)

    def set_plugin_option(self, name: str, key: str, value: Any) -> "view":
        """Set one option of plugin ``name`` (it must have a payload already).
        On a viewer already on the page the option is sent at once, without
        re-sending the payloads."""
        if name not in self._plugins:
            raise KeyError("no payload for plugin %r has been added - call"
                           " add_plugin first" % (name,))
        try:
            value = json.loads(json.dumps(_to_json_native(value), allow_nan=False))
        except (TypeError, ValueError) as e:
            raise type(e)("set_plugin_option(%r, %r): the value must be JSON (%s)"
                          % (name, key, e)) from None
        self._plugins[name]["options"][key] = value
        if self._is_live:
            self._send_incremental_update()
        return self

    def _plugin_delta(self):
        """Compute unsent plugin delta and commit plugin tracking."""
        out, next_plugins, next_sources = self._publisher._plan_plugin_delta(
            self._plugins, _PLUGIN_SOURCES
        )
        for name, plug_snap in next_plugins.items():
            self._sent_plugins[name] = plug_snap
        for name, src in next_sources.items():
            self._sent_plugin_sources[name] = src
        return out

    def save_state(self, filepath: Union[str, os.PathLike[str]], indent: Optional[int] = None) -> None:
        """
        Saves the current viewer state (objects, frames, viewer settings, selection) to a JSON file.

        Args:
            filepath (str): Path to save the state file.
            indent (int, optional): JSON indentation level. Defaults to None (compact JSON).
        """
        try:
            dir_path = os.path.dirname(filepath) if os.path.dirname(filepath) else '.'
            os.makedirs(dir_path, exist_ok=True)
        except OSError as e:
            print(f"Error: Could not create directory for state file: {e}")
            return

        state_data = _project_save_snapshot(self, render_state_keys=_RENDER_STATE_KEYS)

        with open(filepath, 'w') as f:
            if indent is None:
                f.write(json.dumps(state_data, separators=(",", ":")))
            else:
                json.dump(state_data, f, indent=indent)

        print(f"State saved to {filepath}")

    def _read_state(self, state_data, *, consume=False):
        """Decode and validate a saved state dict without mutating this viewer."""
        return _decode_state_snapshot(
            state_data,
            receiver_config=self.config,
            default_config=DEFAULT_CONFIG,
            render_state_keys=_RENDER_STATE_KEYS,
            consume=consume,
        )

    def _page_shows_start_of(self, replaced):
        """Return True if the page shows a prefix of the scene now held."""
        return _snapshot_page_shows_start_of(
            self.objects,
            replaced,
            self._sent_frame_count,
            self._sent_metadata,
        )

    def load_state(self, filepath: Union[str, os.PathLike[str]]) -> Any:
        """
        Loads a saved viewer state from a JSON file.

        Reads into a temporary scene before mutating this viewer so invalid files
        raise ValueError cleanly without partial mutation. Preserves destination
        ``viewer_id`` and live notebook handles when compatible.
        """
        return _load_state_impl(self, filepath, known_plugin_names_fn=_known_plugin_names)

    # --- STANDALONE EXPORT ------------------------------------------------
    #
    # 🔴 A FILE IS NOT A PAGE WITH A LENDER, AND ASSUMING IT IS DREW NOTHING.
    # Library sharing is right for a notebook - the first show() of a session
    # writes the bundle and every later one writes a two-line request for it,
    # which is what stops a document carrying twenty copies. It is decided per
    # KERNEL: `_LENT_BUNDLE` records that this process has already lent, so the
    # second view() in the same process writes a request whoever reads it.
    #
    # Capture those four viewers into four separate .html files and three of
    # them ask a page that has no lender on it. Nothing errors - the bootstrap
    # waits for `initializePy2DmolViewer` to appear and it never does - so the
    # file opens blank, and the only way anyone found out was opening it.
    # Reported from a conference-talk build: three of four exports blank, and
    # the caller's repair was to reach past the public API for
    # `_share_library = False`, which is exactly the flag this should never
    # have made them find.
    #
    # So: an export path that never borrows. to_html() and save_html() set the
    # flag off for the duration of the call whatever the viewer was doing, and
    # a live viewer stays live afterwards.

    def to_html(self, title: Optional[str] = None, bundle: str = 'inline') -> str:
        """The viewer as a complete HTML document that opens on its own.

        Args:
            title (str, optional): the document's <title>.
            bundle (str): where the renderer comes from.
                'inline'   - written into the file (default). One file, and it
                             works from a file:// URL with no server.
                'external' - referenced as <script src="py2Dmol-<hash>.min.js">,
                             which save_html() writes beside the page. Several
                             exports on one page then share one download
                             instead of carrying 1.8 MB of library each.
                Any other string is used as the src verbatim, for a bundle the
                caller is hosting themselves.

        Returns:
            str: the document.

        🔴 THE EXTERNAL NAME CARRIES THE BUNDLE'S HASH, and that is the guard
        rather than a decoration. A page referencing a library that has since
        been rebuilt is the failure #2 of the same report describes - today's
        payload drawn by yesterday's renderer, silently missing whatever the
        two disagree about. A hashed name cannot be stale: it is either there
        or it is a 404, and the loader below turns the 404 into a sentence in
        the box instead of an empty one.
        """
        return _to_html_impl(
            self,
            title=title,
            bundle=bundle,
            encode_script_json_fn=_encode_script_json,
            share_key_fn=_share_key,
            export_bundle=_EXPORT_BUNDLE,
        )

    def _bundle_filename(self):
        """`py2Dmol-<12 hex>.min.js` - the name IS the content hash. See to_html."""
        return _bundle_filename_for(_EXPORT_BUNDLE, share_key_fn=_share_key)

    def save_html(self, filepath: Union[str, os.PathLike[str]], title: Optional[str] = None, bundle: str = 'inline') -> str:
        """Write to_html() to a file, and the external bundle beside it if asked.

        Args:
            filepath (str): where to write the page.
            title (str, optional): the document's <title>.
            bundle (str): as to_html(). 'external' also writes
                `py2Dmol-<hash>.min.js` into the same directory, skipping it if
                a file of that name is already there - the name is a content
                hash, so one that exists has the right bytes in it.

        Returns:
            str: the path written.
        """
        return _save_html_impl(
            self,
            filepath,
            title=title,
            bundle=bundle,
            export_bundle=_EXPORT_BUNDLE,
            resource_text_fn=_resource_text,
            share_key_fn=_share_key,
        )
