"""Viewer state deserialization helper extracted from py2Dmol/viewer.py."""
import json


def load_state_impl(self, filepath, *, known_plugin_names_fn):
    _known_plugin_names = known_plugin_names_fn
    try:
        with open(filepath, 'r') as f:
            state_data = json.load(f)
    except FileNotFoundError:
        print(f"Error: State file '{filepath}' not found.")
        return
    except json.JSONDecodeError:
        print(f"Error: State file '{filepath}' is not valid JSON.")
        return

    try:
        scene = self._read_state(state_data, consume=True)
    except (ValueError, TypeError, KeyError, AttributeError, IndexError) as e:
        raise ValueError(f"State file '{filepath}' could not be loaded, and"
                         f" the viewer was not changed: {e}") from e

    replaced = self.objects
    self.objects = scene["objects"]
    self._current_object_data = scene["current"]
    self._frame_colors_cache.clear()
    self._dirty_frame_colors.clear()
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
    if scene["config"] is not None:
        self.config = scene["config"]
    if scene["viewer_fields"] is not None:
        (self._clip, self._shown_objects, self._focus, self._slots,
         self._sidechains) = scene["viewer_fields"]
        self._sent_sidechains = 0
    else:
        self._clip = None
        self._shown_objects = None
        self._focus = None
        self._slots = None
        self._sidechains = []
        self._sent_sidechains = 0
    if scene.get("capture_sidechains") is not None:
        self._capture_sidechains = bool(scene["capture_sidechains"])
    self._plugins = scene["plugins"]
    unknown = sorted(n for n in self._plugins if n not in _known_plugin_names())
    if unknown:
        import warnings
        warnings.warn(
            "state file carries payloads for plugin%s %s, which %s not"
            " registered in this process (py2Dmol.register_plugin); %s kept"
            " as-is and written back by save_state(), but nothing will draw"
            " them until the plugin is registered" % (
                "s" if len(unknown) > 1 else "",
                ", ".join(repr(n) for n in unknown),
                "are" if len(unknown) > 1 else "is",
                "they are" if len(unknown) > 1 else "it is"),
            stacklevel=2)

    if self._is_live:
        if self._page_shows_start_of(replaced):
            handle = self._latest_output_handle
            self._send_incremental_update()
            if self._latest_output_handle is not handle:
                self._latest_output_handle = None
        else:
            self._publisher.reset_live_state()
            print("Note: the viewer on screen still shows its previous scene."
                  " A viewer on the page can be added to but not emptied, and"
                  " this file's scene does not begin with what it shows;"
                  " show() displays the restored scene.")

    if not self.objects:
        print("Warning: No objects loaded from state file.")
