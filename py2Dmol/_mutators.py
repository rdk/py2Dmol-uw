"""Viewer scene mutator helpers extracted from py2Dmol/viewer.py."""
import copy
import json
import re
from typing import Dict, FrozenSet, Optional, Tuple

import numpy as np


def set_slots_impl(self, *views, count=None, big=None, small=None, normalize_slots_fn):
    _normalize_slots = normalize_slots_fn
    for v in views:
        if v is not None and not isinstance(v, str):
            raise ValueError(
                'a slot takes a view name - "structure", "scatter" or a'
                f" map's key - or None to leave it as it is, not {v!r}")
    if small is not None and small is not False and not isinstance(small, str):
        raise ValueError(
            'small must be a view name, "none" for no second slot, or'
            f' None to leave it as it is - not {small!r}')
    if count is not None and (not isinstance(count, int)
                              or isinstance(count, bool) or count < 1):
        raise ValueError(f"count is how many slots to use, 1 or more"
                         f" - not {count!r}")
    # NAMING ONE SLOT LEAVES THE OTHERS ALONE. With one box the default,
    # `set_slots("pae")` must not quietly bring the second one back - the
    # caller said which view they wanted first, not how many boxes they
    # wanted. `set_slots()` with nothing is how you ask for automatic.
    if not views and count is None and big is None and small is None:
        self._slots = None
        if self._is_live:
            self._send_incremental_update()
        return
    # 🔴 A SLOT NAMED None IS AUTOMATIC; A SLOT NOT NAMED IS UNCHANGED,
    # and those are different answers - `set_slots(None, "contact")` hands
    # the first box back to the layout, where `set_slots("contact")` does
    # not touch the second. So what is merged is the positions the caller
    # WROTE, not the values they wrote there.
    named = {i: v for i, v in enumerate(views)}
    for i, v in ((0, big), (1, small)):
        if v is None:
            continue
        if v is False or v == "none":
            count = i if count is None else count
        else:
            named[i] = v
    current = _normalize_slots(self._slots) or {"views": [], "count": None}
    got = list(current["views"])
    while named and len(got) <= max(named):
        got.append(None)
    for i, v in named.items():
        got[i] = v
    # NO TRAILING TRIM. An explicit null is "this slot is automatic" and
    # has to travel: the browser's own `want` persists between calls (a
    # reader's tab click writes it too), so a list that stops short of a
    # slot leaves whatever was last asked for standing there.
    current["views"] = got
    if count is not None:
        current["count"] = count
    self._slots = current
    if self._is_live:
        self._send_incremental_update()


def set_color_impl(self, color, name=None, chain=None, position=None, frame=None, *, normalize_color_fn, strip_advanced_color_fn, merge_advanced_color_fn):
    _normalize_color = normalize_color_fn
    _strip_advanced_color = strip_advanced_color_fn
    _merge_advanced_color = merge_advanced_color_fn
    self._frame_colors_cache.clear()
    # Find the object
    if name is None:
        # Use last object
        if not self.objects:
            print("Error: No objects exist to color.")
            return
        target_obj = self.objects[-1]
        name = target_obj.get("name", "")
    else:
        target_obj = self._find_object_by_name(name)
        if target_obj is None:
            print(f"Error: Object '{name}' not found.")
            return

    # CHAIN AND POSITION TOGETHER MEANT UNION, AND EVERY OTHER SURFACE
    # NOW READS IT AS INTERSECTION.
    #
    # These are written as two independent maps and the renderer resolves
    # them by hierarchy, so set_color("red", chain="A", position=10) has
    # always coloured the WHOLE of chain A red and position 10 red - a
    # union. The docstring called that "chain B AND position 10", which
    # reads as the opposite, and py2Dmol.show's selector really does mean
    # the opposite: {chain: 'A', residues: [10]} is one residue.
    #
    # Rather than change what this does under callers who may be relying
    # on it, or leave one word meaning two things across two languages,
    # the combination is refused and the two-call spelling named. Either
    # key alone is unchanged.
    if chain is not None and position is not None:
        raise ValueError(
            "set_color(chain=..., position=...) is ambiguous and no longer"
            " accepted: it used to colour ALL of the chain and ALSO those"
            " positions, while a selector elsewhere in py2Dmol reads the"
            " same pair as an intersection. Say which you meant:\n"
            "    set_color(color, chain=...)   # then\n"
            "    set_color(color, position=...)\n"
            " for the union - the two writes merge - or pass only"
            " position=... for the residues themselves.")

    # Handle intuitive chain/position/frame parameters
    if chain is not None or position is not None:
        # Build advanced color dict from simple parameters
        advanced_color = {}

        # Handle chain coloring
        if chain is not None:
            if chain is True:
                # Color is a dict: {"A": "red", "B": "blue"}
                if isinstance(color, dict):
                    advanced_color["chain"] = copy.deepcopy(color)
                else:
                    print("Error: When chain=True, color must be a dict like {'A': 'red', 'B': 'blue'}")
                    return
            else:
                # chain is a string like "A"
                advanced_color["chain"] = {str(chain): color}

        # Handle position coloring
        if position is not None:
            if position is True:
                # Color is a dict: {0: "red", 5: "blue"}
                if isinstance(color, dict):
                    advanced_color["position"] = {
                        (int(k) if isinstance(k, np.integer) else k): copy.deepcopy(v)
                        for k, v in color.items()
                    }
                else:
                    print("Error: When position=True, color must be a dict like {0: 'red', 5: 'blue'}")
                    return
            elif isinstance(position, (int, np.integer)) and not isinstance(position, bool):
                # Single position: position=5
                advanced_color["position"] = {int(position): color}
            elif isinstance(position, (list, tuple, range, np.ndarray)):
                # Multiple positions or range
                position_dict = {}

                # Handle tuple as range (start, end)
                if isinstance(position, tuple) and len(position) == 2:
                    position = range(int(position[0]), int(position[1]))

                # Convert to list if range
                if isinstance(position, range):
                    position = list(position)

                # Build position dict
                for pos in position:
                    position_dict[int(pos)] = color

                advanced_color["position"] = position_dict
            else:
                print(f"Error: position must be int, list, tuple, range, or True, got {type(position)}")
                return

        # If frame is specified, apply to that frame only
        if frame is not None:
            frames = target_obj.get("frames", [])
            is_frame_int = isinstance(frame, (int, np.integer)) and not isinstance(frame, bool)
            frame_i = int(frame) if is_frame_int else -1
            idx = frame_i if (is_frame_int and frame_i >= 0) else (len(frames) + frame_i if is_frame_int else -1)
            if is_frame_int and 0 <= idx < len(frames):
                if color is None:
                    _strip_advanced_color(frames[idx], advanced_color)
                    self._dirty_frame_colors.setdefault(name, set()).add(idx)
                    if self._is_live:
                        self._send_incremental_update()
                    return
                normalized_color = _normalize_color(advanced_color)
                if normalized_color:
                    frames[idx]["color"] = _merge_advanced_color(
                        frames[idx].get("color"), normalized_color
                    )
                    self._dirty_frame_colors.setdefault(name, set()).add(idx)
            else:
                print(f"Error: Frame {frame} does not exist (object has {len(frames)} frames)")
                return
        else:
            if color is None:
                _strip_advanced_color(target_obj, advanced_color)
                if self._is_live:
                    self._send_incremental_update()
                return
            normalized_color = _normalize_color(advanced_color)
            if normalized_color:
                target_obj["color"] = _merge_advanced_color(
                    target_obj.get("color"), normalized_color
                )
    else:
        # NO SELECTOR AND NO COLOUR IS "TAKE IT ALL OFF".
        if color is None:
            if frame is not None:
                frames = target_obj.get("frames", [])
                is_frame_int = isinstance(frame, (int, np.integer)) and not isinstance(frame, bool)
                frame_i = int(frame) if is_frame_int else -1
                idx = frame_i if (is_frame_int and frame_i >= 0) else (len(frames) + frame_i if is_frame_int else -1)
                if is_frame_int and 0 <= idx < len(frames):
                    frames[idx].pop("color", None)
                    self._dirty_frame_colors.setdefault(name, set()).add(idx)
                else:
                    print(f"Error: Frame {frame} does not exist"
                          f" (object has {len(frames)} frames)")
                    return
            else:
                target_obj["color"] = None
            if self._is_live:
                self._send_incremental_update()
            return
        # Standard color normalization (backward compatible)
        normalized_color = _normalize_color(color)
        if normalized_color is None:
            return

        # Handle frame-level colors if specified in legacy format
        if normalized_color.get("type") == "advanced" and normalized_color.get("value", {}).get("frames"):
            frames_spec = normalized_color["value"]["frames"]
            frames = target_obj.get("frames", [])

            # Apply frame-level colors to each frame
            for frame_idx, frame_color_spec in frames_spec.items():
                if isinstance(frame_idx, (int, np.integer)) and not isinstance(frame_idx, bool):
                    frame_idx_i = int(frame_idx)
                    idx = frame_idx_i if frame_idx_i >= 0 else len(frames) + frame_idx_i
                    if 0 <= idx < len(frames):
                        # Normalize the frame color
                        frame_color = _normalize_color(frame_color_spec)
                        if frame_color:
                            frames[idx]["color"] = frame_color
                            self._dirty_frame_colors.setdefault(name, set()).add(idx)

        # Handle specific frame parameter
        if frame is not None:
            frames = target_obj.get("frames", [])
            is_frame_int = isinstance(frame, (int, np.integer)) and not isinstance(frame, bool)
            frame_i = int(frame) if is_frame_int else -1
            idx = frame_i if (is_frame_int and frame_i >= 0) else (len(frames) + frame_i if is_frame_int else -1)
            if is_frame_int and 0 <= idx < len(frames):
                frames[idx]["color"] = normalized_color
                self._dirty_frame_colors.setdefault(name, set()).add(idx)
            else:
                print(f"Error: Frame {frame} does not exist (object has {len(frames)} frames)")
                return
        else:
            # Store at object level
            target_obj["color"] = normalized_color

    # Send update if in live mode.
    #
    # UNCONDITIONALLY. This used to read the resulting colour back and send
    # only if there was one, so taking a colour OFF a live viewer changed
    # Python and nothing else. _send_incremental_update decides for itself
    # whether there is anything to say, and now knows a removal is
    # something to say.
    if self._is_live:
        self._send_incremental_update()


def add_contacts_impl(self, contacts, name=None):
    if contacts is None or (isinstance(contacts, (list, tuple)) and not contacts):
        processed_contacts = None
    else:
        processed_contacts = self._process_contacts(contacts)
        if processed_contacts is None:
            print("Warning: No valid contacts to add.")
            return
    
    # Find target object
    if name is None:
        # Add to last object
        if not self.objects:
            print("Error: No objects available. Add a structure first.")
            return
        target_obj = self.objects[-1]
    else:
        # Find object by name
        target_obj = None
        for obj in self.objects:
            if obj.get("name") == name:
                target_obj = obj
                break
        if target_obj is None:
            print(f"Error: Object '{name}' not found.")
            return
    
    # Store contacts (replace existing)
    target_obj["contacts"] = processed_contacts

    # Send update if in live mode
    if self._is_live:
        self._send_incremental_update()


def add_bonds_impl(self, bonds, name=None):
    clearing = bonds is None or (isinstance(bonds, (list, tuple, np.ndarray)) and len(bonds) == 0)

    # Validate bond format (expects list/array format [[idx1, idx2], ...])
    processed_bonds = []
    if not clearing:
        for bond in bonds:
            if isinstance(bond, (list, tuple, np.ndarray)) and len(bond) >= 2:
                idx1, idx2 = bond[0], bond[1]
                if (
                    isinstance(idx1, (int, np.integer)) and not isinstance(idx1, bool)
                    and isinstance(idx2, (int, np.integer)) and not isinstance(idx2, bool)
                    and int(idx1) >= 0 and int(idx2) >= 0
                ):
                    processed_bonds.append([int(idx1), int(idx2)])

        if not processed_bonds:
            print("Warning: No valid bonds could be processed.")
            return

    # Find target object
    if name is None:
        # Add to last object
        if not self.objects:
            print("Error: No objects available. Add a structure first.")
            return
        target_obj = self.objects[-1]
    else:
        # Find object by name
        target_obj = None
        for obj in self.objects:
            if obj.get("name") == name:
                target_obj = obj
                break
        if target_obj is None:
            print(f"Error: Object '{name}' not found.")
            return

    # Store bonds (replace existing); None rather than [] when clearing,
    # so it reads as "unset" everywhere downstream like every other field.
    target_obj["bonds"] = processed_bonds or None

    # Send update if in live mode
    if self._is_live:
        self._send_incremental_update()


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


def add_plugin_impl(self, name, payload, object=None, frame=None, options=None, version=None, api_version=None, *, check_plugin_name_fn, to_json_native_fn):
    _check_plugin_name = check_plugin_name_fn
    _to_json_native = to_json_native_fn
    _check_plugin_name(name)
    # EVERY ARGUMENT IS CHECKED BEFORE ANYTHING IS STORED, so a refusal leaves
    # no half-made entry behind. A bool is an int in Python and is not a frame.
    if object is not None and not isinstance(object, str):
        raise TypeError("add_plugin: object must be an object NAME (str) or None, not %r" % (object,))
    if frame is not None:
        if isinstance(frame, bool) or not isinstance(frame, (int, np.integer)):
            raise TypeError("add_plugin: frame must be an int or None, not %r" % (frame,))
        frame = int(frame)
    if api_version is not None:
        if isinstance(api_version, bool) or not isinstance(api_version, (int, np.integer)):
            raise TypeError("add_plugin: api_version must be an int or None, not %r" % (api_version,))
        api_version = int(api_version)
    if version is not None and not isinstance(version, str):
        raise TypeError("add_plugin: version must be a str or None, not %r" % (version,))
    try:
        # a COPY, through JSON: the caller may go on editing its own dict,
        # and what is stored is exactly what will round-trip
        payload = json.loads(json.dumps(_to_json_native(payload), allow_nan=False))
        options = json.loads(json.dumps(_to_json_native(options or {}), allow_nan=False))
    except ValueError as e:
        raise ValueError("add_plugin(%r): the payload must be JSON (%s)" % (name, e)) from None
    except TypeError as e:
        raise TypeError("add_plugin(%r): the payload must be JSON (%s)" % (name, e)) from None
    p = self._plugins.setdefault(name, {
        "version": version, "apiVersion": api_version, "options": {}, "payloads": []})
    if version is not None:
        p["version"] = version
    if api_version is not None:
        p["apiVersion"] = api_version
    p["payloads"].append({"object": object, "frame": frame, "payload": payload})
    p["options"].update(options)
    if self._is_live:
        self._send_incremental_update()
    return self
