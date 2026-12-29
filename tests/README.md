# Cartoon renderer test pages

Visual test harness for the `style="cartoon"` renderer
(`src/cartoon/`).
These are eyeball tests, not assertions — they exist because the cartoon
failures that matter (paint order, silhouette breaks, tone pops) are things you
see, not things you can easily assert.

```bash
python tests/build.py --serve     # build all pages, serve on http://localhost:8931
python tests/build.py             # build only, into tests/out/
```

Needs `numpy` and `ipython` (py2Dmol imports IPython at module load), so run it
from an environment that has them — a bare system `python3` will fail on
`ModuleNotFoundError: No module named 'IPython'`.

Each page inlines the viewer JS at build time, so **rebuild after every edit to
`viewer-*.js`** — a stale page is indistinguishable from a fix that did nothing.
`build.py` runs against the working tree (it puts the repo root on `sys.path`),
so it picks up `cartoon/geom.js` directly; the `.min.js` bundle is only used
by the packaged Python path.

| Page | What it isolates |
| --- | --- |
| `box_test.html` | Slab ladder: one box (2 res), a straight beam (4 res, tests joints without curvature), a minimal 3-residue curve, and a 6-residue helix piece. Forces secondary structure via `renderer._forceSec`, so it exercises slab geometry with nothing else in the scene. |
| `helix_big.html` | Ideal 12-residue alpha helix. Smallest case that shows a full winding. |
| `helix_test.html` | Ideal 30-residue alpha helix on a 900px canvas. The main case for thickness-band paint order — the ribbon twists ~100°/residue, so every winding sweeps the width normal through the viewer. |
| `paint_order_lab.html` | Standalone, dependency-free ribbon/side-chain sorting lab. Compares the shipped body-centroid order, global per-surface order, one depth-sorted shared seam rail, adaptive ribbon and stick tiling, triangle primitives, and a triangle z-buffer reference. Includes two stress presets, independent tile sweeps, and a ribbon×stick error grid. Open this source file directly; `build.py` does not generate it. |
| `cartoon_test.html` | Real structures (1YNE, 1UBQ, 1BJP) with ribbon and cartoon side by side. Fetches from RCSB on first run. |
| `na_test.html` | Nucleic acids: B-DNA duplex, tRNA, nucleosome, poly(A)·poly(U), a modified-base complex. Base-pair plates and backbone frames. |
| `ligand_test.html` | Ligand occlusion (4HHB, 3PTB, 1HVR). Generic segments are painted as opaque strokes but are easy to leave out of the ink pass's occluder set, which shows as the backbone outline drawing straight through a ligand. |
| `richardson_test.html` | Richardson preset beside the plain cartoon on four SS compositions (3CHY, 1TIM, 2POR, 1BBH). 1TIM is the control — it is the subject of the original drawing. |
| `ribosome.html` | 4UG0, the large-structure performance case (17,789 positions). Built separately: `python tests/make_ribosome.py`. |

## Running them

    tests/run.sh            everything - about 35 seconds
    tests/run.sh node       the node checks alone - 3 seconds, no browser
    tests/run.sh ui         the browser probes that drive the app
    tests/run.sh gpu        the GPU probes, which time themselves

**Lanes, and why.** The node checks read the source and run in seconds; they
catch most regressions in the code they read. A browser probe costs 3-4
seconds of Chrome start before it measures anything, so the UI lane runs its
probes IN PARALLEL - each is its own process, its own port and its own Chrome
profile. The GPU probes run one at a time and last, because they measure TIME
("the reused toggles are not faster than the builds") and in parallel they
would be timing each other's contention.

**Frames and answers, not milliseconds.** The probes used to sleep a flat
300-1,500 ms after every action; multi_object alone spent 16 of its 23 seconds
asleep. Where a step is a click and a render, three animation frames say the
browser has painted (`settle()`); where it is asynchronous - a file parsed, a
session restored - the probe waits for the ANSWER (`until(cond)`), which is
both faster and steadier than guessing a duration. The suite went from four
minutes to 35 seconds, and two of the conversions turned up sleeps that were
too SHORT to be safe: a restored session is still assembling itself three
frames later, and both probes now say what they are waiting for.

**A probe that cannot finish fails fast.** Its page script is parsed (`node
--check`) BEFORE a browser is started, and the wait for a result is capped at
30 seconds (`probe_js.DEADLINE`), with the runner killing anything still alive
at 60. This is not theoretical: one mis-escaped newline in a JS string literal
- `'\n'` inside a Python triple-quoted string is a real newline - meant the
page never parsed, so the result could never arrive, and the probe sat out its
whole 400-second deadline saying nothing more useful than "no result posted".
That single probe was longer than the entire suite. It now says which line and
which file, in under a second.

**Fixtures are as small as the question.** selection_panel measured a panel's
row layout with 1YNE - 19,700 atoms - where 355D's 660 lay out identically.

## Plugin probes: what depends on how you run them

`tests/plugin_state.py` holds one claim that needs bytes from outside the tree under test: a viewer
with no plugin writes the same `to_html()` and `save_state()` as before the plugin work. It can only
check that against a golden recorded from a tree that has no plugin work, so bare it prints a `SKIP`
line for the comparison, and the rest runs. Nothing stops running silently -
read the SKIP. To record the golden once and compare with it:

    python3 tests/plugin_state.py --write-golden /tmp/golden     # in a checkout without the plugin work
    python3 tests/plugin_state.py --golden /tmp/golden           # in the tree under test: no SKIP

`tests/plugin_browser.py` runs on the default synthetic helix, and on a real structure with
`PLUGIN_STRUCTURE=<file.pdb>`; outside the maintainer's Mac it needs `PY2DMOL_CHROME=<chrome binary>`.
A bare pass count is therefore not comparable across machines.

## Every probe, and which lane runs it

Generated - `python3 tests/index.py --write` - and checked by the node lane, so
a probe that is added and never run shows up here as `tool` rather than
disappearing into the directory. `tool` is right for the benches, the fitting
scripts and the by-hand demonstrations; on anything else it is a question.

<!-- INDEX: generated by tests/index.py, do not edit by hand -->

| Probe | Lane | What it answers |
| --- | --- | --- |
| `against_baseline.py` | tool | THIS TREE AGAINST origin/main, on the ordinary path: every frame rebuilds. |
| `align.js` | node | TM-align, and the four decisions the viewer makes around it. |
| `align_objects.py` | ui | Superposing one object onto another, in the browser. |
| `anim_profile.py` | tool | A CPU profile of a trajectory being stepped, aggregated by function. |
| `arrow_faces_2d.py` | gpu | THE 2D PAINTER DRAWS AN ARROWHEAD'S FACES WHERE THE GPU DOES. |
| `arrow_rebuilds.py` | gpu | ARROWS NO LONGER MAKE A TRAJECTORY REBUILD, and this is the gate on that. |
| `bcif.js` | node | THE REAL FILES ARE COMMITTED, SO THE REAL-FILE CHECKS ALWAYS RUN. They used |
| `bench.js` | tool | Render-time benchmark. Requires tests/out/bench.html (python tests/make_bench.py). |
| `bleed.py` | tool | Does one amino acid bleed through one helical turn? Worked out, not drawn. |
| `bundles.js` | node | WHAT EACH SHIPPED BUNDLE PUTS ON THE PAGE, AND WHAT IT MUST NOT. |
| `camera_state.js` | node | Camera state, SO(3) SLERP/Rodrigues, orient null-endpoint flight & pocket framing tests. |
| `capture_once.py` | gpu | ONE 2D GEOMETRY PASS PER FRAME, rebuild or not. |
| `cartoon_station.js` | node | WHAT A RIBBON STATION IS, pinned as an invariant. |
| `chain_order.js` | node | A FILE'S CHAINS ARE DRAWN IN THE FILE'S ORDER. |
| `chainbreak_hysteresis.py` | gpu | A pair breathing across the chain-break distance does not cut the ribbon. |
| `clip_sync_draws_browser.py` | gpu | Clip-sync draw count and staged embed host-interface checks in headless WebGL2. |
| `colab.py` | ui | COLAB PUTS EVERY CELL OUTPUT IN ITS OWN IFRAME, and that is the whole test. |
| `colour_cache.py` | gpu | THE SEGMENT COLOURS DO NOT READ A COORDINATE, SO A FRAME STEP NEED NOT |
| `colour_centre.py` | ui | A colour belongs to a residue, so its band is centred on that residue. |
| `colour_repaint.py` | gpu | A colour change is a texture upload, and these are the exceptions. |
| `config.js` | node | EVERY SETTING PYTHON SENDS HAS TO SURVIVE THE TRANSLATION. |
| `config_reads.py` | node | Every config path viewer.py reads exists on a default viewer. |
| `contacts_forms.py` | node | The three spellings of a contact, and the one that draws nothing. |
| `copy_selection.js` | node | What a COPY of part of a structure carries with it: |
| `covalent_links.js` | node | A COVALENT BOND WHOSE PROTEIN END IS A SIDE-CHAIN ATOM. |
| `cut_ligands.py` | ui | What an edit leaves behind: the object's LIGAND GROUPS. |
| `cyclic_bench.js` | tool | Score the renderer's secondary structure on CYCLIC peptides. |
| `cyclic_bench.py` | tool | Build the cyclic-peptide secondary-structure benchmark. |
| `cyclic_partner.js` | node | A CYCLIC PEPTIDE BOUND TO SOMETHING ELSE MUST NOT LOSE ITS STRANDS. |
| `default_object.py` | gpu | Which object a viewer opens on when several arrive together. |
| `dev_loose_load.js` | node | Check dev.html loose-script loading order so top-level exports never fire |
| `dev_rebuild_light.py` | gpu | The dev page says when the cartoon mesh was rebuilt, and only then. |
| `diffusion_connectivity.py` | gpu | A SAMPLER TRAJECTORY IS NOT A MOLECULE YET, AND THE DISTANCE TEST KNOWS IT. |
| `disulfides.py` | gpu | A disulfide comes from the file, and lands on two cysteines. |
| `edge_phases.py` | tool | WHERE A RIBBON BUILD'S TIME GOES, phase by phase, medians over rounds. |
| `element_halves.py` | ui | A side chain's oxygen is red on both painters, and `halves` is shared. |
| `embed.py` | ui | The embed bundle, in a browser, on a page that has nothing else. |
| `embed_follow.py` | ui | A BARE EMBED FOLLOWS ITS HOST ELEMENT. |
| `export_html.py` | gpu | Four exported files, opened one at a time: do they draw? |
| `focus_cost.py` | tool | What a focus click costs, step by step: mesh rebuilds, what was rebuilt, |
| `focus_faces.py` | tool | SIDE-CHAIN FACES THAT GO MISSING AFTER A VISIT TO FOCUS MODE. |
| `focus_mode.py` | ui | Focus is a MODE: it borrows the viewer and gives it back. |
| `focus_pixels.py` | tool | A focus click that reused the ribbon must draw what a forced rebuild of the |
| `focus_rebuilds.py` | tool | A FOCUS SESSION MUST NOT REBUILD THE RIBBON. |
| `frame_policy.py` | ui | Two objects of DIFFERENT LENGTH share one timeline, and the policy is what |
| `frame_revisit.py` | gpu | A FRAME DRAWN AGAIN IS THE SAME FRAME - including the outline. |
| `frame_share.py` | gpu | A TRAJECTORY'S FRAMES DESCRIBE ONE MOLECULE, AND ONLY ITS COORDINATES MOVE. |
| `fullscreen_host.py` | ui | A HOST CAN NAME WHAT GOES FULL SCREEN. |
| `gpu3d_core.js` | tool | The GPU cartoon MEASUREMENT HARNESS, shared by gpu3d_lab.html (the numbers) |
| `gpu_bench.py` | tool | Per-pass GPU timings for the tube path, on the real GPU, from the shell. |
| `gpu_direct.py` | gpu | THE GL CANVAS ON THE PAGE, not copied into the viewer's. |
| `gpu_mesh_reuse.py` | gpu | Switching an object off and on again reuses its mesh instead of rebuilding. |
| `gpu_mixed_style.py` | gpu | Two objects, two styles, one picture - and the depth buffer decides. |
| `gpu_prototype.js` | tool | WebGL2 painter: accumulates every quad into one interleaved buffer and draws |
| `gpu_recolour.py` | gpu | A colour change repaints the GPU mesh; it does not rebuild it. |
| `gpu_state.js` | node | Node mock-WebGL2 tests for src/cartoon/paintgl.js and paintgl_layers*.js (TEST-5 + Wave 1 regressions). |
| `gpu_stick_flat.py` | gpu | A preset that asks for FLAT gets flat SIDE CHAINS, without touching a knob. |
| `gpu_tube_reuse.py` | gpu | An eye toggle in TUBE style comes back to the instance buffer it built. |
| `grid.py` | node | A grid emits ONE output, and its viewers go live only once they are on it. |
| `halo_partial.py` | gpu | THE HALO MUST LAND WHERE IT LANDED, HOWEVER IT WAS PROJECTED. |
| `heatmap_auto.py` | node | The panel is decided by the DATA, not by a flag the caller must remember. |
| `heatmap_maps.py` | ui | The map panel shows more than one map, and the selection rules do not move. |
| `heatmap_names.py` | ui | The panel is `heatmap` now, and the names other people hold still work. |
| `heatmap_objects.py` | ui | The PAE panel belongs to one object, and Multi has no panel at all. |
| `heatmap_resize_paint.py` | ui | A RESIZED CANVAS IS NEVER LEFT CLEARED, BECAUSE AN OPAQUE ONE CLEARS TO |
| `heatmap_resolve.js` | node | Which frame's map the panel shows, when the drawn frame has none of its own. |
| `heatmap_visibility.py` | ui | A PAE box is a selection like any other, and survives like one. |
| `hidden_reload.py` | ui | Everything switched off is a state you can come back from. |
| `host_interface.js` | node | Verify package.json types, downstream TS compilation against types/py2dmol.embed.d.ts, and staged embed exports. |
| `hover_echo.py` | ui | A rebuilt sequence strip forgets the hover; a copy does not echo. |
| `index.py` | node | Every probe in this directory must be findable from tests/README.md. |
| `interaction.js` | node | Gesture-degrade, rendering, side-chain, clip, capture, merge, and invariant tests. |
| `junction_math.py` | tool | Geometry of the ligand sticks in the cartoon renderer, derived and checked. |
| `junction_sp3.py` | tool | Can an sp3 (tetrahedral) junction be mitred the way a planar one is? |
| `layers_browser.py` | gpu | Headless WebGL2 browser verification for py2Dmol Gaussian Surface, |
| `lifetime_browser.py` | gpu | What a viewer takes from the page, and gives back: headless WebGL2 checks. |
| `lift.js` | tool | LIFTING SHIPPED CODE OUT OF THE SOURCE, from however many files it lives in. |
| `live_python.py` | node | A LIVE add() IN PYTHON COSTS THE SAME AT FRAME 12,000 AS AT 2,000. |
| `live_stream.py` | ui | A LONG LIVE STREAM COSTS THE SAME PER add() AT FRAME 3,000 AS AT FRAME 500. |
| `load_work.py` | gpu | WHAT LOADING A STRUCTURE COSTS, IN THINGS DONE RATHER THAN MILLISECONDS. |
| `loaders.js` | node | ============================================================================ |
| `math.js` | node | The 3x3 linear algebra that replaced numeric.js. |
| `minimal_input.py` | ui | The bare minimum: an Nx3 array of CA coordinates and nothing else. |
| `mixed_sidechains.py` | ui | SHOW, OVER A SELECTION THAT IS NOT ALL ONE KIND OF RESIDUE. |
| `mobile_layout.py` | ui | index.html at real phone widths: it must FIT, not merely not overflow. |
| `msa_paired.js` | node | A PAIRED MSA: ONE ALIGNMENT, SEVERAL CHAINS. |
| `msa_paired_ui.py` | ui | A paired MSA reaches the panel, is drawn with its chains apart, and points |
| `multi_frame_fit.py` | ui | Focus never restores a camera that does not show what is drawn. |
| `multi_object.py` | ui | Two objects on screen at once, in a real browser. |
| `multi_step.py` | gpu | A FRAME STEP WITH SEVERAL OBJECTS DRAWN MUST NOT REBUILD THE MESH. |
| `na_axis.js` | tool | Score the BASE-PAIR AXIS the renderer builds its plates on. |
| `na_bench.js` | tool | Score the base-frame prediction the renderer actually ships. |
| `na_bench.py` | tool | Benchmark: does the nucleic backbone's ribbon face point at the BASE? |
| `na_frame.js` | tool | Score the NUCLEIC RAIL FRAME the renderer ends up with. |
| `na_table.py` | tool | Fit the base-frame table the cartoon predicts nucleotide bases with. |
| `named_object.py` | gpu | A request that NAMES an object must reach that object, drawn or not. |
| `notebook_narrow.py` | ui | The notebook shell in a cell too narrow for canvas-plus-panel. |
| `nucleic_multi.py` | ui | A nucleic object keeps its atoms when the viewer drops out of Multi. |
| `object_reload.py` | ui | Loading another file must not disturb the objects already loaded. |
| `opacity.py` | gpu | Ghosting a selection: it must change the picture and rebuild nothing. |
| `opacity_2d.py` | ui | Ghosting a selection on the 2D PAINTER: a crossfade of two whole frames. |
| `outline_sync.py` | gpu | DOES THE OUTLINE MOVE WITH THE SURFACE, FRAME BY FRAME THROUGH A PLAY? |
| `p2rank_showcase_bench.py` | tool |  |
| `packaging.py` | node | Every resource viewer.py opens must be in the wheel. |
| `paint_order_audit.js` | tool | Paint-order audit, written once and plainly. |
| `paint_order_bench.js` | tool | Comprehensive benchmark and regression tester for ribbon and side-chain paint ordering. |
| `paint_trace.js` | tool | WHAT THE PAINTER ACTUALLY DREW, as a hash you can diff. |
| `pair_append.py` | ui | A DUPLEX STREAMED IN FRAME BY FRAME PAIRS LIKE THE SAME DUPLEX LOADED WHOLE. |
| `panel.py` | ui | The built Style panel renders at a usable size, on the page's own skin. |
| `panel_drag.py` | gpu | DRAGGING A STYLE CONTROL COSTS ONE BUILD, NOT ONE PER STEP. |
| `panel_idle.py` | gpu | A PANEL WITH NOTHING NEW TO SHOW DOES NOTHING PER FRAME. |
| `parse_ligand.py` | node | A RIBOSE IS NOT A NUCLEOTIDE ON ITS OWN. |
| `parsing_parity.js` | node | PARSING PARITY SUITE (PARSE-1..12) |
| `paths.py` | node | Every repo path named in a comment or a doc must exist. |
| `pick_empty.py` | ui | Clicking the viewer with every object switched off must select nothing. |
| `pick_index.py` | gpu | THE PICK INDEX MUST ANSWER WHAT THE SCAN ANSWERS, POINT BY POINT. |
| `play_stop.py` | ui | The play button has to survive being pressed WHILE IT IS PLAYING. |
| `plddt_override.py` | tool | Colouring a few residues by hand must not recolour the whole structure. |
| `plddt_panel.py` | ui | The confidence trace as a slot view: the tab, the picture, and the drag. |
| `plugin_browser.py` | gpu | A plugin's wireframe in a REAL browser: both painters, capture, rotation, the key. |
| `plugin_seam.js` | node | THE PLUGIN SEAM on the 2D painter: registry, render(), paint2d - no browser. |
| `plugin_state.py` | node | Plugin payloads through the Python side: add, save_state, load_state, the page. |
| `py_js_parity.py` | node | Strict Python <-> JS parity checks for shared chemistry/filtering constants. |
| `python_core.py` | node | Regression checks for Python packaging, downloads, locale encoding, and HTML/JS escaping. |
| `python_multi.py` | ui | WHAT PYTHON ASKS FOR, AND WHETHER THE PAGE DOES IT. |
| `python_opacity.py` | gpu | set_opacity from Python: does it reach the picture, and survive a session? |
| `python_page.py` | ui | The PYTHON api's own page, with two objects, checked in a real browser. |
| `rebuild_actions.py` | gpu | WHAT A SESSION REBUILDS, ACTION BY ACTION, AND WHY. |
| `rebuild_returns.py` | gpu | COMING BACK TO A PICTURE ALREADY BUILT MUST NOT REBUILD IT. |
| `render_counts.py` | gpu | ONE ACTION, ONE RENDER. |
| `render_page.py` | ui | render.html - drop a folder of structures in, get every picture out. |
| `resize_reuse.py` | gpu | A RESIZE IS A CAMERA, NOT A REBUILD - and it draws what a rebuild draws. |
| `ribbon_bypass.py` | tool | A SKIPPED RIBBON MUST DRAW WHAT A BUILT ONE DRAWS, whatever was changed. |
| `richardson_tint.py` | ui | The pale inner face belongs to the helix, and stops where the helix does. |
| `save_multi.py` | ui | A Multi session comes back the way it was saved. |
| `scale_indep.py` | tool | Is the built mesh the SAME mesh at two zooms? The ribbon part's cache key |
| `selection_mark.py` | ui | Three ways to mark a selection, and each has to do its own job. |
| `selection_panel.py` | ui | The selection panel's Show / Hide pairs, driven as a user drives them. |
| `selection_shells.py` | ui | The selection panel in the two shells that never had it. |
| `sequence.js` | node | The sequence strip's input layer, end to end: |
| `sequence_connectivity.py` | gpu | A chain break is a gap in the numbering, not a distance. |
| `session_append.py` | ui | A saved session over what is on screen, or BESIDE it. |
| `session_elements.py` | ui | A SAVED SESSION CARRIES WHAT THE DRAWING READS, AND THE SIDE CHAINS' ELEMENTS |
| `sheet_bench.js` | tool | Score the strand frames the cartoon draws sheets with. |
| `sheet_bench.py` | tool | Fit the peptide table the cartoon rebuilds backbones with, and score the frames. |
| `sheet_merge.py` | gpu | A GAP IN A SHEET CLOSING MUST NOT LEAVE A LINE ACROSS IT. |
| `short_peptide.js` | node | A PEPTIDE TOO SHORT TO HAVE A SHAPE IS DRAWN AS WHAT IT IS: A LIGAND. |
| `showcase_sync_browser.py` | gpu | Headless WebGL2 browser verification for showcase HTML examples & 125Hz synced drags. |
| `sidechain_chain.js` | node | Side chains, end to end through the WEB APP's own chain: |
| `sidechain_toggle.py` | ui | Side chains survive the eyes: toggling one object must not strip another's. |
| `slots.py` | ui | N slots, every view, and nothing paid twice. |
| `smoke.js` | node | Node smoke test runner for the cartoon renderer. |
| `splice_window.py` | gpu | HOW BIG A PARTIAL REBUILD'S WINDOW WOULD ACTUALLY BE. |
| `ss_agree.py` | gpu | THE ASSIGNMENT BEHIND THE COLOURS IS THE ONE BEHIND THE GEOMETRY. |
| `ss_arrow_shape.py` | gpu | WHAT A SHORT STRAND IS SHAPED LIKE, at every Detail. |
| `ss_axis.py` | gpu | DOES A SECONDARY-STRUCTURE CHANGE MOVE THE TOPOLOGY? |
| `ss_bench.js` | tool | Score the renderer's CA-only secondary structure against pydssp. |
| `ss_bench.py` | tool | Score the renderer's secondary-structure assignment against pydssp. |
| `ss_every.py` | gpu | HOW OFTEN A MOVING STRUCTURE PAYS FOR ITS SECONDARY STRUCTURE. |
| `ss_legacy.js` | tool | THE SUPERSEDED C-ALPHA-ONLY SECONDARY STRUCTURE, kept as a baseline. |
| `ss_tune.js` | tool | Tune the CA-only SS parameters against pydssp by coordinate descent. |
| `state_roundtrip.py` | node | A STATE FILE COMES BACK AS IT WAS SAVED, INTO THE VIEWER THAT LOADS IT. |
| `station_controls.py` | gpu | DOES THE STATION PATH DRAW WHAT A REBUILD DRAWS, CONTROL BY CONTROL? |
| `station_corners.py` | gpu | The corners a station table implies are the corners the mesh was built from. |
| `station_edges.py` | gpu | THE EDGE ARRAYS, BUILT TWICE AND DIFFED ELEMENT BY ELEMENT. |
| `station_faces.js` | node | EVERY RIBBON FACE IS (a piece, a station, a surface) - the other half of |
| `station_foldcuts.py` | gpu | What dropping the orientation-fold cuts costs, and what it buys. |
| `station_frames.py` | gpu | What a trajectory step costs when only the stations are uploaded. |
| `station_integrated.py` | gpu | End-to-end station fast-path gate across protein and nucleic trajectories. |
| `station_ligand.py` | gpu | A ligand does not cost the trajectory fast path. |
| `station_overlay.py` | gpu | What is drawn ON TOP of the canvas follows the station fast path. |
| `station_pixels.py` | gpu | The station path draws the same picture. |
| `station_restore.py` | ui | A MESH TAKEN BACK OUT OF THE CACHE, AND THE STATION TABLE IT IS DRAWN FROM. |
| `station_rows.py` | gpu | THE STATION ROW'S FIFTEEN STATIC FLOATS, DERIVED BOTH WAYS. |
| `station_shader.py` | gpu | The station shader compiles, links, and has not forked from VS3D. |
| `station_sidechains.py` | gpu | Side chains, ligands and contacts are never drawn from a stale row. |
| `station_stick_faces.py` | gpu | A STICK FACE MUST BE DRAWN THE SAME WHETHER THE STATIONS OR THE ROWS DERIVE IT. |
| `station_tail.py` | gpu | A trajectory's contacts and plugin lines follow it on the station fast path. |
| `station_unpinned.py` | gpu | A TRAJECTORY TAKES THE STATION PATH WITHOUT BEING ASKED, AND DRAWS THE SAME. |
| `stick_topology.py` | gpu | WHAT IS DRAWN IS THE GRAPH'S TO DECIDE, SO A TRAJECTORY STEPS WITHOUT A |
| `strip_flash.py` | ui | A RESIDUE WHOSE LETTER CHANGED FLASHES ON THE SEQUENCE STRIP. |
| `strip_host.py` | ui | THE SEQUENCE STRIP'S BUTTONS WORK ON A HOST'S PAGE, NOT ONLY ON THE WEBSITE. |
| `style_per_object.py` | ui | The style belongs to the object, and its settings belong to the style. |
| `surface_bench.js` | tool | CPU micro-benchmark and geometric/AO/IDW parity harness for py2Dmol Surface Mesher. |
| `surface_gpu_bench.py` | tool | Headless WebGL2 micro-benchmark and pixel-parity harness for py2Dmol surfaces. |
| `surface_mesher.js` | node | Unit tests for Mode A / Mode B heavy atoms, Gaussian surface mesher, |
| `test_absolute_focus.py` | tool | ABSOLUTE FOCUS TEST: Compares renders before entering focus mode directly against |
| `topology_survey.py` | gpu | WHICH CONTROLS ACTUALLY CHANGE THE MESH'S TOPOLOGY, and which only move it. |
| `unknown_nucleotides.js` | node | THE DICTIONARY'S UNKNOWN NUCLEOTIDES, DN AND N, ARE NUCLEIC. |
| `viewer_state.js` | node | Comprehensive tests for Viewer state, Object API, updateFrameInPlace, session camera reset, |
| `weld_open.py` | gpu | A WELD ACROSS A COLLAPSED STATION MUST NOT OUTLIVE THE COLLAPSE. |
| `worker_pool.js` | node | Node test suite for src/io/worker_pool.js: |

<!-- END INDEX -->

## Detailed probe & harness notes

Quick commands (no browser required for the Node suites):

```bash
node tests/smoke.js
node tests/smoke.js py2Dmol/resources/bundles/py2Dmol.notebook.min.js
node tests/interaction.js
node tests/sequence.js
node tests/copy_selection.js
```

Selected browser and benchmark probes:

```bash
python3 tests/make_bench.py && node tests/bench.js --quick
python3 tests/colab.py
```

Historical narrative, design rationales, debug knobs, and per-subsystem probe
notes have been archived verbatim:

- `docs/archive/TEST_HARNESS_NOTES.md` - detailed notes for `smoke.js`,
  `interaction.js`, `gpu3d_view.html`, `gpu3d_lab.html`, `sidechain_chain.js`,
  debug knobs, selection, saved state, contacts, benchmarks, secondary
  structure, nucleic frames, alignment, and Colab cross-cell delivery.
- `docs/archive/PERF_NOTES.md` - 2D cartoon profiling and phase breakdowns.
- `docs/archive/GPU3D_NOTES.md` - WebGL2 cartoon design notes and baselines.
- `docs/archive/GPU3D_HANDOFF.md` - GPU renderer status and handoff guide.
