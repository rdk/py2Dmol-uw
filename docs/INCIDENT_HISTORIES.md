# py2Dmol Incident Histories & Debugging Traps

This document preserves the per-incident debugging histories, benchmark experiments, rejected approaches, and implementation traps accumulated across py2Dmol development (extracted from the original `CLAUDE.md` during refactoring packet C2).

For current architectural contracts and file ownership, see [`docs/RENDERER_ARCHITECTURE.md`](RENDERER_ARCHITECTURE.md) and [`docs/PANELS_AND_NOTEBOOK.md`](PANELS_AND_NOTEBOOK.md).

---

## 1. Loaders, Parsers & Configuration Traps

- **Biological assembly missing from mmCIF**: `extractCIFBiounitOperations` called `parseMinimalCIF_light(text)` with no `keepPrefixes` (which returns an empty list) and read assemblies only as `loop_`, whereas single-assembly mmCIF files write key-value items. `index.html` enables Load Biounit by default, so fixing it turned 2OMF into a trimer (`tests/align_objects.py` disables biounit to compare deposited chains). In Python, `viewer.py` initially read only `structure[0]` (dropping NMR models) and `gemmi.make_assembly` renamed monomer chain `A` to `A1` until assembly expansion was skipped when atom counts match.
- **Ribose cofactors promoted to nucleic acid (`py2Dmol/viewer.py`)**: `_parse_model` promoted any residue with `C4'+O4'+C1'` to nucleotide for 1EHZ's modified bases, collapsing SAM, SAH, ATP, NAD, and FAD onto a single `C4'` sphere. `src/io/parse.js` already required a known nucleic residue plus connectivity. Gated Python promotion on the chain holding nucleic acid (`tests/parse_ligand.py`).
- **`_struct_conn` excludes `metalc`**: Metal coordination records (`metalc`) drawn as sticks close artificial four-rings (e.g. 7P1E Ca 506 chelated by carboxylate oxygens) and previously resolved protein ends only halfway because protein residues carry CA only. `metalc` stays excluded until a dedicated coordination layer exists.
- **Ligand bond cutoffs & Python default**: `src/io/bonds.js` replaced separate cutoffs between `src/io/parse.js` and `src/core/mol.js`'s flat 2.0 A fallback (`tests/minimal_input.py`). Widening the spatial prefilter from 2.0 to 3.0 A (3.4x candidates) measured zero slowdown on worst-case 7Y7A (511,631 positions, 206,884 ligand atoms, ~475 ms table vs ~483 ms flat, 526,177 segments; run counterbalanced because warm-up shifts 20% between first and second). `viewer.py` initially pinned `"ligand_bond": 2.0`, overriding the table until changed to `None`. Blank elements still fall back to 2.0 A.
- **CONECT fixed-width columns**: PDB `CONECT` records use columns 1-6 (name), 7-11 (serial), and 12-16, 17-21, 22-26, 27-31 (partners). `src/io/parse.js` started at column 13, masked by right-justification up to serial 9,999; at 5 digits (`12346`), reading one column late read `23461` or `1`, drawing cross-structure bonds (`tests/interaction.js`).
- **`position_atoms` removed, `position_elements` kept**: `position_atoms` had 21 transport sites in `src/` and 11 in `py2Dmol/viewer.py` with zero readers (costing 2.7 KB/frame on 4HHB). Initially `position_elements` was gated on `anyAtomNames` / `any(position_atoms)`, so each now gates on its own array. Atom names and elements differ (`ATOM C CA ILE` vs `HETATM CA CA CA` in 3PTB). Missing columns 77-78 infer element from atom name, whereas garbage in 77-78 (e.g. serial `"16"` in `embed.html`'s old trimmed trypsin) turns ligands monochromatic.
- **Saved side-chain `elements` dropped by `trimSidechainTable`**: Dropping `elements` caused reloaded sessions on 3PTB to drop from 744 side-chain elements (566 C, 100 O, 64 N, 14 S) to 0, and half-colored bonds dropped from 202 to 2, despite a misleading comment claiming `sidechainMap.el` still worked. Saved as a compact comma-joined string (1.5 KB vs 3.0 KB JSON array on 3PTB). `getAtomColor` cannot detect this because it returns the residue's base color by contract; `tests/session_elements.py` checks `colors.halves[i]`.
- **Field-by-field config & frame builders**:
  - `normalizeConfig` rebuilds `rendering` field by field and silently dropped `gpu`, `shade`, and `ortho` (`tests/config.js` compares against `viewer.py`).
  - `viewer.py`'s `light_frame` (`FRAME_INHERITED` / `FRAME_ALWAYS`) and `src/parts/ui.js`'s `STATIC_FRAME_FIELDS` dropped `align`, `position_atoms`/`position_elements`, and `frame_policy` until unified (`tests/config.js`, `tests/minimal_input.py`).
  - `src/app/session.js` dropped `maps` and `pae_n` at `frameData` / `resolvedFrame` (`tests/heatmap_names.py`).
- **Package data & dead globs**: `setuptools-scm` sweeps tracked files locally, hiding dead `package_data` entries until release builds; `tests/packaging.py` checks raw unexpanded globs.

---

## 2. Python & Notebook Bridge Traps

- **Prepending `<script>` tags**: `py2Dmol/viewer.py` prepends scripts, reversing execution order relative to file-read order. Reading `src/cartoon/paint2d.js` after `src/cartoon/geom.js` executed `paint2d.js` first and failed silently; `tests/minimal_input.py` covers `_display_viewer`.
- **`py2dmol_lib_loaded` & `py2dmol_scatter_loaded`**: `py2dmol_lib_loaded` had no dispatcher (replaced by a bounded 2 s poll that logs by name). `py2dmol_scatter_loaded` was dispatched on `document` (`new Event` does not bubble) while listened on `window`; both now use `document`.
- **Confirmation ping for bundle borrowing**: `can_borrow = seen if seen is not None else flag` treated unanswered pings (`eval_js` failing to reach output frames) as `False` or conversely caused stale borrows across cells (3,872 KB -> 645 KB across 8 viewers). Now requires explicit `True` confirmation, uses content hash in `_share_key` (`tests/grid.py`), and tracks `_cell_identity()` in `_LENT_WHERE` so re-running a lender cell does not borrow from replaced outputs.
- **Notebook bundle unification**: Unifying GPU, 2D, and tube notebook builds into one bundle (`~455 KB` vs `429 + 384 KB`, with `paint2d.js` adding 26 KB minified / 81% comments) makes `gpu` a runtime option and enables SVG export everywhere.
- **Colab iframe ordering & sizing**: Colab executes output iframes concurrently and isolates DOMs; `BroadcastChannel` uses `viewerReady` handshake + an 800 ms sort window over `seq` watermarks (`tests/colab.py`, noting `_emit_to_output` spends seq numbers 1, 3, 5). `persistence=False` intentionally retains only the latest mailbox cell on reopen. Colab measures iframe height via `innerHTML` before `<script>` runs, so `viewer.py` substitutes container dimensions inline (`tests/python_multi.py`).
- **`_is_live` vs `_managed` in `Grid`**: Using `_is_live` to suppress auto-display caused `Grid.view()` to emit 28 empty `<script style="display:none">` outputs for 4 viewers (`tests/grid.py`). Split into `_managed` and `_mark_published()`.
- **Metadata live updates & unsetting**: `handleIncrementalStateUpdate` drifted from `applyMetadataToObject` (dropping `set_sse()` on live viewers). `_send_incremental_update` also omitted `None` fields and skipped `{}` under `if current_metadata:`, preventing removal of colors, contacts, or SSE overrides. Removals now travel as explicit `None` (`set_color(None)`, `add_contacts([])`), and `frame_colors` travelled as an authoritative per-object map before U6.
- **Per-field renderer caches across objects**: `_setDataField` fell back to the previous array when `length === n`, leaking `chains` and 6 other fields between equal-length objects on `_switchToObject` -> `setFrame` (`setCoords` clears caches when `_dataCacheObject !== currentObjectName`; tested in `tests/python_page.py` before merge).
- **`view.save_image()` removed**: Prototyping headless CDP `view.save_image(path)` was reverted in favor of `render.html` (`toImage`) to avoid shipping a CDP client and duplicating batch workflows in Python.

---

## 3. UI Shells, Controls, Selection, Heatmap & MSA Incidents

- **Three-shells drift & CSS scoping**:
  - `src/parts/panel.js` eliminated three-way drift between `index.html`, `viewer.html`, and `src/parts/embed.js` (missing Bases, Cyclic, Orient, and mismatched heights 28/30px vs 24px).
  - `SHELL_CSS` needed `margin`/`box-sizing`/`font-family` resets against host page `button` rules (`embed.html`, +13px column height), `box-sizing` on `.py2dmol-viewer-instance` itself, `display: contents` on `#stylePanelMount`, and `[aria-expanded="true"]`/`[aria-pressed="true"]` skinning rather than `#styleToggle`.
  - `#colorSelect` inherited `170px` width from `#objectSelect`; SSE `<button>` needed computed metrics copied from neighbouring `<select>`.
- **Selection panel multi-shell lessons (`tests/selection_panel.py`, `tests/selection_shells.py`)**:
  - Needed `:root` `var()` fallbacks, explicit `line-height` (against `viewer.py`'s `line-height: 0`), `CSS.escape(id)` for UUIDs starting with digits (failed ~60% randomly), inline `<svg>` for Copy/Cut/Delete icons, container queries placed **last** in `SELECTION_PANEL_CSS` (cannot style `.selection-panel` itself), removal of phantom `<label>` padding (25px hidden gap), `byId` container scoping via capturing listener (fixing clicks opening an earlier viewer on `embed.html`), `opts.controls` gating so play-only embeds do not mount a hidden panel first in the document, `.selection-row-pair` wrapper (`display: contents` under 260px), and `tests/bundles.js` checking for unescaped backticks in `SELECTION_PANEL_CSS`.
- **Play button & tab strip DOM destruction (`tests/play_stop.py`)**:
  - `updateUIControls` replaced `playButton.innerHTML` every frame tick (25-100 ms), destroying the `<i>` node between `mousedown` and `mouseup` and swallowing Chrome clicks (4/4 swallowed at high speed). Mutating `icon.className` in place fixes it. Required real CDP `Input.dispatchMouseEvent` + `Emulation.setDeviceMetricsOverride` (`MouseEvent` synthesis passes against the bug) and serving `dev.html` (not `index.html` stale bundle). Same pattern fixed `_syncTabs` in `src/panels/heatmap.js`.
- **Sequence strip rebuild hover echo & scroll performance (`src/panels/seq.js`)**:
  - `buildSequenceView` destroyed the hovered `<canvas>`, preventing `mouseleave`; fixed by `forgetPositionState()` at schedule time (including Cut without `clear()`).
  - 7Y7A scrolling (511,631 positions, 309,416 cells) took 84 ms/notch because `cellsOfChain` scanned all 309k cells x 20 visible labels/frame; caching `__chainCells` reduced frame time to 16.6 ms (labels section 70.6 -> 0.3 ms).
- **Object picker, Multi & pending queue (`tests/slots.py`, `tests/save_multi.py`, `tests/object_reload.py`)**:
  - Object picker `#objectSelect` stays visible for 1 object (`objectSelect.closest('.toggle-item')` previously hid Multi/prev/next on `index.html` too, masked by `#objectRow` flex override).
  - `clearAllObjects` leaving `new Set()` instead of `null` forced subsequent loads and session restores into Multi mode (disappearing PAE, broken confidence).
  - `pendingObjects` in `src/app/main.js` resurrected deleted structures until `removeObject` and `clearAllObjects` both invoked `py2dmolForgetPending`.
- **Heatmap / PAE panel incidents (`tests/heatmap_names.py`, `tests/heatmap_maps.py`, `tests/heatmap_resize_paint.py`)**:
  - Five residue-vs-cell crossings on resampled PAE matrices (e.g. 360 residues into 300 cells) affected drag hit-tests, selection mask, sequence highlights, `_drawSelectionBoxes`, and `_drawChainBoundaries`.
  - Chain boundaries leaked across intermediate contact maps (3,048 px vs 1,528 px) and vanished when side chains appended positions (`chains.length !== _baseCount`) or before coordinates loaded (`drawnResidues === N || chains.length === N`). Tested only after rebuilding `py2Dmol.notebook.min.js` (stale inline bundle hid 6 rounds of measurements, visible from minified constructor name `f`).
  - Generic maps (`GENERIC_SCALE`) clamped at 1 instead of `255 / perUnit` (caught by `examples/two-heatmaps.html` distogram rendering black).
  - Map tab strip moved from overlay to inset reserved band (`updateSize` adjusts canvas margin; `_syncTabs` triggers relayout on visibility changes; captions centered identically at 1 px via flex). Removed `title` field in favor of map keys (`tests/heatmap_maps.py` uses `aria-selected`, raw base64 source identity + `!this.baseCanvas`, and red-minus-blue ratio under 70% wash).
  - Assigning `canvas.width` cleared `{alpha: false}` heatmap canvases to black for one frame (perceived as ~1 s during fold inference), visible only via 30 fps `Page.startScreencast` on headed Chrome (`updateSize` now calls `hm.render()` synchronously).
- **Slots (`tests/slots.py`, `tests/mobile_layout.py`)**:
  - `big`/`small` slots confused slot order, sizes (300 vs 420), and resize handles; replaced by numbered slots with `big`/`small` aliases.
  - `setupViewport` clamped parked hidden `#canvasContainer` to 1x1 and wrote width onto `#viewerWrapper`; mobile 980px rules raced `.py2dmol-fs` specificity (`0,3,0` order); between-frame object reload blinked slot tabs off for 27 ms until guarded on `renderer.coords` (`tests/slots.py`).
- **Paired & AF3 MSA incidents (`tests/msa_paired.js`, `tests/msa_paired_ui.py`)**:
  - Concatenated queries missed `sequencesMatch` 10% length filter; homodimers anchored both chains at column 0 without a moving cursor; unpaired rows scored `<= 0.5` against the 0.75 default coverage filter until scored per occupied block (`scoringMaskFor`); filtered copies dropped `chainBlocks`; `applySelectionToMSA` was simplified to `null` (view-only); `addMetadataToExistingObject` skipped `updateMSAContainerVisibility`; chain letters overlapped tick numbers (39 px -> 0 px); AF3 4-file pairing paired by row instead of UniProt entry name mnemonic (`HELPY` 928 pairs vs `OX=` 910 pairs), deduplicating unpaired rows and treating shared alignment objects densely as homomers.

---

## 4. Camera, Orient, Focus, Selection & Colour Incidents

- **Presets & backgrounds**: `setPreset` skipped arriving at `cartoon` (leaving tube pixels on canvas), and `_recallStyleSettings` skipped `backgroundColor` (leaving `3d` white on revisit or config load).
- **Opening orient & spin**: Automatic initial orient turned `autoRotate` off until given `keepSpin`.
- **Multi-object timeline (`tests/frame_policy.py`, `tests/session_append.py`, `tests/multi_step.py`)**:
  - Switching objects with unequal frame counts froze shorter objects or blanked the canvas (`setFrame` / `animate()` / `parts/orient.js` indexing `object.frames[currentFrame]`, measured via 160x160 canvas digests because coordinate checks passed while canvas held still).
  - Alone, objects open on their last frame (`_switchToObject` + `objectSelect` handler), except when re-clicking the already-active object (`panels/seq.js`, `app/session.js`), which must not jump to frame 0 or the end.
  - `_mergedStats` measured the current merged frame, causing `maxExtent` to drift (`119.85 -> 120.71`), camera breathing, and 42-59 ms full rebuilds instead of 21-25 ms station steps (`tests/multi_step.py`). `_mergedStatsOfFrames` fixes this (with 2D capture 10-12 ms, station+GPU ~10 ms, SS 2.1 ms, segments 0.3 ms).
- **Focus mode (`tests/focus_mode.py`)**:
  - Snapshot moved from first click to `enterFocusMode`; rotation excluded; `outline` mark restored only on `exitFocusMode` (`!_focusMode`); pre-existing selection focused immediately under `_focusBusy` guard; `_focusByObject` recalled after switch settle draw; `clearFocus` widened camera only when `drawn` set changed (`tests/cut_ligands.py` failed on mere side-chain extent growth); `setShownObjects` dropped stale focus memories when `_focusMode` was active and picture changed; `residuesWithin` mapped side-chain atoms via `sidechainMap` (`4HHB:748`); merged mode disabled recall; `baselinePositions` in `panels/seq.js` returned empty set in focus mode; `clearAllObjects` called `_resetFocusState()`.
  - `focusCamera` clamped extent to 8 A (`FOCUS_MIN_EXTENT_A`) without clamping `extentAspect`, causing magnification to swing `143 -> 166 -> 164` across single-residue clicks (`143, 143, 143` after fix); measured on single residues, not runs.
  - Side-chain selection announcements ran after `_materialiseSidechains`, costing 47.8 ms vs 0.2 ms for strip/panel listeners (69.8 -> 48.3 ms cold focus click). Direct writes to `renderer.residueSelection` in `panels/seq.js` and `app/main.js` bypassed the wrap until banned by `tests/interaction.js`.
- **Camera framing & flights**:
  - `extentAspect` was computed from origin instead of centroid, omitted from `cartoon/geom.js`'s 3rd copy of view scale (leaving 1UBQ at 0.48 instead of 0.69 width, 1TIM 0.61 -> 0.87, 6MRR 0.52 -> 0.74), omitted from `paintgl.js` resident scale, snapped on orient/focus completion (44% single-frame zoom jump), and broke `tests/python_multi.py`'s `!!extentAspect` settle check until replaced by waiting for stable values.
  - `focalLength` re-derivation during orient flights caused depth-dependent zoom pumping (`521.5 -> 283.4` on 40-residue selection) until fixed to structure-wide `focalLengthFor` and `cameraAt` geometric/screen-pan interpolation. Note `renderer.focalLength` was not `renderer.viewerState.focalLength`, and embeds/notebooks defaulted `ortho` to `1` until `_orthoSetting()` unified it to `0.5`.
  - `_viewHalfSpan` / `_framingHalfSpan` collapsed `(extent, extentAspect, zoom)` into one half-span pair (verified byte-identical across 11 `paint_trace` fixtures).
- **2D / GPU Colour & Side-Chain Bugs**:
  - `_gpuWillDraw(ctx)` skipped 2D occlusion even for SVG exports (`gpu + tube + svg` exported flat tubes: 2 vs 46 stroke colors in `tests/minimal_input.py`).
  - `_calculatePlddtColors` skipped mixed-bond `halves` on override branch (`ov`), flattening O/N tips in `plddt` and `deepmind` modes.
  - `resolveSegmentColors` read `seg.idx1` instead of `_colorSegmentPosition`, turning every `CA-CB` bond the backbone color on GPU repaints (`73/73` bonds fixed in `tests/gpu_recolour.py`, measured via pixel inspection & palette upload after array checks missed it).
  - `cartoon/geom.js` `hasColorOverrides` branch used `getAtomColor(iN)` instead of `ovN || colFar`, shifting the entire protein away from averaged pLDDT ramps when 11 residues were overridden (`10,937` vs `3,279` px on custom pLDDT ramp in `tests/plddt_override.py`; invisible on 1UBQ B-factors and `deepmind` 4-band mode).
  - Selection panel color modes (`tests/selection_panel.py`): seeding `buildSwatches` with `currentMode()` threw at wire time; `ss:pymol` collapsed to `ss`; Auto cleared override rather than writing `'auto'`.
  - Selection mark halo (`tests/selection_mark.py`, `tests/minimal_input.py`): used `this.bonds` instead of `segmentIndices` (0/10 bonds on notebook ligands, 9/10 on web); `destination-out` outline punched middle out (requiring scratch layer, SVG/dark fallback, and `SELECTION_HALO_GAIN`); chorded helices (295.8 px chords vs 328 px `_traceProbe`, dropped prematurely on `invalidate()` after Cyclic toggle until kept across builds and gated on style).

---

## 5. Cartoon Geometry, GPU Mesh & Performance Incidents

- **GPU `cartoonThickness` floor (`tests/gpu_stick_flat.py`)**: `paintgl.js` raised `cartoonThickness` to `0.05` A (`GPU_RIBBON_THICK`), causing `geom.js`'s `thickness === 0` flat-sidechain test to fail and draw fat 3D side chains in flat `ribbon` mode until dragging the slider set `_thicknessUserSet` (26,714 pixels changed). Fixed with `thicknessAsked()` / `thicknessIsChosen()` comparing against the look's default (also caught `3d` asking 1.0, not 0.5).
- **Line prim repack in `paintgl.js`**: Dropped `zBias` and `wA`, causing contacts to unproject `0.5` A toward the initial camera and rotate out of place on later depth rotations.
- **Rotated cyclic peptides (`tests/cyclic_partner.js`, `tests/cyclic_bench.js`)**: Rotated ring passes ran without partner chains and overwrote partner-induced beta-strands (`CEEEEECCEEEEEC` -> `CEECEECCEECCEC` on 14-res cyclic peptide + GABARAP). Refusing structure loss unless `span === n` fixed it (isolated rings keep the 1.1 Q3 gain).
- **Arrowheads & 2D culling (`tests/arrow_faces_2d.py`, `tests/ss_arrow_shape.py`, `tests/ss_axis.py`, `tests/sheet_merge.py`)**:
  - 2D painter culled arrowheads with `oN`/`oB` and `if (g.arrow) showTop = showBot = true`, painting back-facing broad quads over the back edge (1,238 vs 199 px). Fixed by per-triangle projected winding on side strips, removing the override, joining trailing loops (`tipStep` above Detail 2, `tipHW` square end at Detail 2 so sub-intervals can bend on 6MRR, avoiding spearpoint / pinch).
  - Duplicating `u = 0` at Detail 2 stopped `1UBQ` +12 station rebuilds (`60/79 -> 0/79` fight steps), and `slantHead` was removed (0 hits across 4x4x3 matrix). Separate back-edge surface experiment (68/183/166/199 px) was reverted.
  - `applySse` runs `dropShortStrands` uniformly across DSSP, overrides, and `set_sse` (1-residue `'E'` draws coil).
- **Stick topology, ligands & station fast path (`tests/stick_topology.py`, `tests/station_ligand.py`, `tests/weld_open.py`)**:
  - Per-frame 18-deg twist K and 0.35 mitre abandonment swung station counts (`942..976`, `20/24` rebuilds on AF3 fold). Removing twist K (only 15/791 bonds ever twisted > 18 deg; max 132/357,604 px) and clamping cut at 0.35 held `976` stations and `0` rebuilds. Memos failed (`17-18` rebuilds/pass). Pathological `CONECT` breathing ligand (`_traj_patho_3chy.pdb`, apex 40-90 deg) covers shared-section angle exit (`1..2/11 -> 0/11` rebuilds).
  - Mitred leg corner pairing (`140` pairings, `8` flipping/step) replaced nearest-of-4 search with deterministic `v`-sign ordering; run shared sections clamp reach `r * tan(phi)` instead of `tan(theta/2)` (inert on 12 digests, prevents zero-width point at 90 deg; corner-id weld experiment rejected).
  - Tail unprojection used `resident.scale` instead of `mesh.capScale` (`11,218` px error at zoom 3; `make_traj.py` fixed to emit `HETATM` for 3PTB/1HVR ligands).
  - Mesh part ordering with side chains + ligands swapped spans 1 and 2 (`residentStationedSide` stored per cached mesh; `12/12 -> 0/12` rebuilds).
  - RNA base pairing cached on `secKey` moved (`42 -> 36 -> 40` pairs on `_traj_1ehz`); moved to `_topologyKey()`, stopped `_materialiseSidechains` clearing it, and fixed `stationMeshOf` two-pass mesh order (`6,494 -> 4 px` on 1EHZ, `4,506 -> 37` on 1BNA).
  - Collapsed-ribbon edge welds stayed welded when sheet reformed (`clipOpenWelds` clips opened pairs; `153 -> 27` dark pixels in `tests/weld_open.py`).
  - Station fast path set `appColourKey` without uploading palette texture (missed during live folds, visible after session restore on AF3 frames with 0 vs final pLDDT; fixed and tested in `tests/gpu_recolour.py` using double-frame read).
  - `mirrorUniforms` called `gl.getUniform` 40+ times/frame (2.1 ms -> 0.15 ms via `shadowUniforms`, 0/119,223 px delta in `tests/station_ligand.py`).
- **Mesh & capture optimization measurements (on 4HHB, 1AOI, 1EHZ, 1TIM, 4UG0)**:
  - **3-part mesh split (`tests/gpu_mesh_reuse.py`)**: Ribbon/other/sidechains (`71.7 -> 37.3 ms` on 4HHB; `0` mixed welds across `30,119` edges; 260 seam tie-break pixels on 400 side chains; sampled face hash `0.9 ms` vs `10 ms` closure; `CA-CB` classified by `src/cartoon/geom.js` not `min(a,b)`). Note `gpu_mesh_reuse.py` asserts both non-sidechain parts reuse cache (`p.gs0` check previously misclassified stick faces as `other`).
  - **Edge table flat arrays** (4UG0, 188,738 faces): `488 -> 390 MB` peak (`288 -> 259 MB` live GC peak, `nCount` preserves null-normal occupancy bit, iteration order preserved). Pre-allocating face fields worsened speed (`950-1000 ms` vs `748-818 ms`); open-addressed Smi/typed hash tables measured null (`733` vs `721 ms`, `104.8` vs `105.5 ms`).
  - **Skip `_probeOnly` depth sort**: `-11%` to `-13%` (1AOI `295.8 -> 256.5 ms`; 2,401 tie-break pixels; Node profile misattributed 18.2% to `hashPt` vs 1.8% in Chrome via CDP `tests/cdp.py` `positionTicks`; non-counterbalanced A/B misreported `25.7%` vs `-2.5%`).
  - **`buildMeshPart` flat `M` offsets, `unprojInto`, hoisted constants & one-pass weld**: `-25%` to `-34%` (1AOI `138.2 -> 101.7 ms`, 1TIM `11.1 -> 7.3 ms`), identical 12 `__meshDigest`s; Newell length moved to `Float64Array` saved 3-7 MB peak heap vs face property.
  - **`captureFrom` skip `inkKept` + `emitSeg` direct `W[vi]` indexing**: `-23%` to `-31%` (1AOI `74.3 -> 51.1 ms`, 1EHZ `11.4 -> 8.2 ms`), keeping `inkWanted` for fast ink (`_quality = 'fast'`), `_dumpCand`, and `_stickProbe`.
  - **Hoisting loop array literals & `ringTables.ring` & `addEdge` args**: `-9%` to `-19%` (1AOI `170.7 -> 155.0 ms`, 1EHZ `24.2 -> 19.5 ms`); `pieceId * 16 + surf` string-free donor key; `nnOwn` guard against negating shared piece normals.
  - **`len3(x,y,z)` replacing `Math.hypot` across 127 sites**: `-8.6%` to `-15.4%` (1AOI `156.7 -> 142.1 ms`); 37.5% float differences (`<= 4.4e-16` rel) vanish under `Math.fround` and match 12 digests + `paint_trace` (20,619 ops).
  - **Measured dead ends (noise floor ~3-5%, do not retry)**: moving `addEdge` args to face slots (-3.1% vs -2.7% control), open-addressed edge bucket table (-3.6% vs -3.7% control), `stickFrame` trig removal (2.05% total), removing half-bond split faces (-6.5% protein time, -31% RNA), ablating outline pass (60-74% of registered edges emit ink), ligand prim caching (~3 ms of 27 ms focus click).
  - **Trajectory allocation & `--trace-gc` calibration**: Live frames allocate `~9.5 KB/face` (1TIM 37 MB -> 81.7 MB with side chains, 4HHB 123.8 MB over 60 frames). `HeapProfiler.startSampling` missed `Float32Array` backing stores and dropped garbage (reporting 45 KB and blaming `len3` at 12.1%); `--trace-gc` recovers 40-55% against an in-page 50 MB control (`scratchpad/gcrate.py`). JSON-cloning frames drops `sidechains` tables and breaks coords (`[x,y,z]` vs `{x,y,z}`).
  - **Stick LOD (`stickLodFlat`, `< 2 px`)**: 1AOI `87,920 -> 30,431` faces, `151.8 -> 73.9 ms` rebuild; 1EHZ settled from false `-12.8%` (3 rounds) to `-1.6%` (6 rounds); excluded round tubes (`STICK_FACES_FLAT` applies to boxes only); both `stickIsFlat` and `bFlat` required updating; answer stored in `signatureOf`.
  - **Detail slider scaling**: Detail 4 -> 2 cuts ribbon faces/time `-33%` to `-41%` (`-10%` to `-16%` with side chains); Detail 8 adds `+98%` faces / `+85-106%` time.

---

## 6. Extraction, Plugins & Test Suite Incidents

- **Brace depth 1 in `src/cartoon/geom.js`**: Indentation misled extraction of `render()` (`emitSlabInk` at depth 2 flushed left); `drawSticks` (1,463 lines) and `drawRun` (1,888 lines, `naSlabHalfT` loop-carried, top `continue` -> `return`) succeeded with 11 `paint_trace` fixtures (15,905 ops) byte-identical. `free_vars.js` can miss nested object literals (`hasColorOverrides`) and invent false positives (`e`); always verify in browser.
- **Node harness stub lifting**: `tests/smoke.js`, `tests/paint_trace.js`, and `tests/na_frame.js` lift `_viewportScale`, `_viewHalfSpan`, and `halfSpanOf` via `tests/lift.js` instead of reimplementing. `tests/na_frame.js` previously swallowed 153 exceptions and exited 0 (`nChains === 0 || nRes === 0` now fails; fixture `tests/out/na_truth.json` rebuilt via `python3 tests/na_table.py --build`); `tests/paths.py` checks newly `git add`ed files only after staging; `tests/interaction.js` prefers `lift.js` over fragile `indexOf` prose scans; never truncate a test file before writing (`node` exits 0 on 0 bytes).
- **Plugins (`docs/PLUGINS.md`, `tests/plugin_seam.js`, `tests/plugin_state.py`, `tests/plugin_browser.py`)**:
  - Must use `window.py2dmolPlugins.pending` (not sealed `py2dmolMolParts`), never throw at load time (`rejected`), fold extent into `floorViewSpan` / `widenForPlugins` per event (never per frame or focus span shrinks/breathes), put registry key in `sharedGeometryKey` (not topological key), refresh edge tails in `refreshSticksFrom` (`tests/station_tail.py` on 1TIM), assign residue `-1` on `tri`/`dot` so opacity fades spare them, and send incremental `viewer.plugins` deltas (`payloads_from`, `source` on re-register, `setPayload` instead of re-`init` on existing binding, `carries_frames` so `persistence=True` `replace()` does not wipe payload tails).
  - Tube plugin drawing: 2D tube interleaves by depth; GPU tube draws capsule instances (`collectModel`) and delegates triangles to 2D tube, keeping zero-width skirt on no-ink capsules so prepass depth does not punch white holes, and skipping tube depth fold (`gl_FragDepth` clamps).
- **UI lane contention & test timeouts**: Parallel browsers on a loaded host caused `no result posted` flakes (load 89-133 failed 5-7 probes; load 3 passed all; kill stale `Google Chrome --headless` before timed/UI runs). Probes crossing 30 s (`mobile_layout`, `selection_shells`, `embed`, `colab`, `focus_mode`) needed explicit `probe_cap` or stability checks (`multi_object` 5% threshold moved to 10% where painters legitimately differ by 4.8%; `cut_ligands` polling notes rAF as race-free alternative).

---

## 7. Archived Bundle-Size History & Orphaned Docstrings

Moved from `tools/bundle.py` and `src/core/mol.js` during repository cleanup. Historical mega-diaries (`PERF_NOTES.md`, `GPU3D_NOTES.md`, `GPU3D_HANDOFF.md`) live in `docs/archive/`.

- **Superseded single-painter bundle sizes (`tools/bundle.py`)**:
  - `notebook`: `478 -> 453 KB` when dropping `paint2d` (`-25 KB`; later unified back with both painters once BroadcastChannel sharing arrived).
  - `embed`: `321 -> 414 KB` when swapping `paint2d` for `paintgl` (`+93 KB`).
  - `embed-tube` (removed): tube-only build without cartoon geometry was `195 KB` vs `embed` `321 KB`, growing to `313 KB` vs `415 KB` with `paintgl`, so it was dropped.
  - Line-count vs minified-byte ratio: `paint2d.js` (2,487 lines, ~81% comment/whitespace) minified to `25 KB`, vs `paintgl.js` (5,834 lines, ~62% comment/whitespace) minifying to `118 KB` before GLSL comment stripping.
  - Rationale measured at the time: `26 ms/frame` on a capsid vs `840 ms` (2D), `455 ms` to first paint vs `1,813 ms`.
- **Orphaned `saveImage` JSDoc (`src/core/mol.js`, real method lives in `src/parts/capture.js`)**:
  - `opts.format`: `'svg' | 'svgz' | 'png'`; `opts.dpi`: PNG scale factor (CSS pixels are 96 dpi).
  - Detail is not forced up for export (`subFloor` cap removed so exports match on-screen sampling).
  - Exports are always transparent regardless of viewer background preset.

---

## 8. Archived Inline Invariant Notes (Wave P3)

Condensed 301 inline comment essays (5976 net lines removed from `src/`).

### main-l1003-pymol-s-clip-as-one-control
Source: `src/app/main.js:1003-1018` (16 lines archived)

```text
PyMOL's clip, as ONE control: two handles on a single track, Far on the left
and Near on the right. They cannot cross - the renderer keeps them half an
Angstrom apart - so the range always names a slab that exists.

The travel is the structure's reach plus half of it at either end, so a
handle can be pushed right through (drawing nothing, a legible mistake) or
pulled clear of it (cutting nothing).
The RANGE is what this object can span - its rest state, which is the reach
of the structure - and the VALUES are where the planes currently are. Taking
the range from the current slab instead shrinks the track every time it is
refilled: after switching away from a clipped object and back, the handles
could not be pulled out past the cut they were already at.
THE TRACK IS THE STRUCTURE'S DEPTH IN THIS VIEW, so moving a knob cuts
something straight away. The ENDS mean off - a knob at its limit stores the
rest state (a radius) rather than this number, so parking it there cuts
nothing however the structure is then turned. See clipViewExtent.
```

### main-l1505-the-page-opens-on-cartoon-s
Source: `src/app/main.js:1505-1527` (23 lines archived)

```text
THE PAGE OPENS ON CARTOON, so a structure can arrive that the cartoon build
cannot survive - a capsid asks for gigabytes of prims and takes the tab with
it. setStyle refuses that switch, but nothing refuses a structure loaded into
a viewer already in cartoon, which before the default changed could not
happen. Same test setStyle uses, same escape hatch (renderer.cartoonForce).
TUBE IS THE DEFAULT PAST TWO THOUSAND RESIDUES.

Not the same rule as dropToTubeIfCartoonWontFit below, which is about a
cartoon that cannot be BUILT - tens of thousands of positions and a heap
that will not hold them. This one is about what is worth looking at: past
a couple of thousand residues the ribbon is a tangle at any zoom that fits
it on screen, it costs several times a tube to draw, and the first thing to
do with it is turn it down. Starting there and letting the user reach for
the cartoon is the better of the two wrong-by-default choices.

It was a thousand, which took the cartoon away from structures that still
read perfectly well as one - a ribosomal subunit is a tangle, a couple of
ordinary chains is not.

ONLY WHILE NOBODY HAS CHOSEN. Picking a style in the Style panel sets
renderer.styleChosen, and a restored session sets it too - a saved view says
what it wants. Without that, loading a second structure would undo a choice
made after the first.
```

### objects-l163-a-latch-not-a-one-way-door
Source: `src/app/objects.js:163-182` (20 lines archived)

```text
🔴 A LATCH, NOT A ONE-WAY DOOR. The button lights up while its
selection stands, and a lit button that does nothing when you press
it is the worst kind: it looks like the click was missed. Pressing
again clears, which is what Clip already does and what the arrow on
the button's own state promises.

Asked of the SELECTION, not of the attribute: the attribute is the
answer syncObjectSeleState computed on the last selection change,
and one question with two answers is how they come to disagree.
🔴 A PER-OBJECT TOGGLE THAT COMPOSES, AND NO MODIFIER TO KNOW ABOUT.
Each button owns its own object's residues: click to put them in,
click again to take them out, and what the other rows put in stays
where it is. Two structures selected is two clicks, and letting one
go is a click on the one you want gone - not a rebuild of the
selection from whichever row you happen to press next.

It was a replace with shift for the relative pair, which is the
convention a file list uses; here every row is a whole object rather
than one of a thousand lines, so the modifier bought a rule to learn
and nothing else.
```

### pending-l670-step-3-nothing-frames-keep
Source: `src/app/pending.js:670-694` (25 lines archived)

```text
========================================================================
STEP 3: NOTHING. FRAMES KEEP THE COORDINATES THEIR FILE GAVE THEM.
========================================================================
There was a centring here, and it moved every frame so that its first
chain's centroid sat on the reference frame's - the object's own first
frame, or the first of the batch. It was for DRIFT: frame 30 of a
trajectory that has wandered off, put back beside frame 0.

🔴 IT ONLY EVER RAN WITH ALIGN FRAMES OFF, WHICH IS THE ONE STATE THAT
ASKS FOR NOTHING TO MOVE. With the switch on, STEP 2 has already placed
every frame by Kabsch - the rotation AND the translation - so the block
took a zero offset and did nothing; with it off, it translated each
frame onto the first one's centre. Reported exactly that way: "when I
disable this, frames are still being aligned, or at least being centred
to match the first frame". A switch whose OFF position still moves the
structure halfway is worse than no switch.

So the drift removal is gone rather than gated: gated on the switch it
is unreachable code, since the only state it fires in is the one the
switch turns off. Align Frames is the whole of "put these frames on top
of each other"; off means the file's own coordinates, which is also what
makes an unaligned trajectory show the drift it actually has.
The camera still frames each object on its own centre
(_recomputeObjectStats), so a structure far from the origin is drawn
where it always was.
```

### session-l396-create-state-object-the-conf
Source: `src/app/session.js:396-410` (15 lines archived)

```text
Create state object
THE CONFIG IS BROUGHT UP TO DATE BEFORE IT IS WRITTEN.

window.viewerConfig holds the values the viewer STARTED with, and
saving it as-is put a stale copy of every render setting in the file
beside the live one: a session showing a cartoon recorded
`config.rendering.style: "tube"` next to `viewer_state.style:
"cartoon"`, which reads as a bug in the file and is the first thing
anyone opening it notices.

It cannot simply be dropped: py2Dmol/viewer.py does
`self.config = state_data["config"]` when it loads a state, so a
session opened in Python takes its whole configuration from here.
Made to AGREE instead - one set of values, written twice for two
readers, rather than two sets that disagree.
```

### session-l1203-and-the-objects-that-were
Source: `src/app/session.js:1203-1229` (27 lines archived)

```text
...AND THE OBJECTS THAT WERE ON SCREEN WITH IT.
After setFrame, because the merge is built from the
frame each object is parked on and the current one's
is only settled here. Names whose objects did not
come back are dropped by setShownObjects.
...INCLUDING AN EMPTY ONE, which is every object
switched off. Null - the default - is not written at
all, so an older session restores as it always did.
🔴 AND null NEEDS NO RESTORING BECAUSE THE CLEAR AT
THE TOP OF THIS FUNCTION LEAVES THE RESTING STATE.
That is a dependency, so it is written down: this
used to accumulate instead, because clearAllObjects
left an empty SET - which is Multi, on, with every
object switched off - and addObject joins each new
object to a set when there is one. A session whose
reader never pressed Multi therefore came back with
every object merged. The fix is in clearAllObjects;
`tests/save_multi.py` asserts that a Clear All
leaves the Multi button OFF, which is what keeps
this line honest. Calling setShownObjects(null) here
as well was measured as a no-op and is not here.
...and NOT ON AN APPEND, where it is the page's
own answer: the shown set is the VIEWER's, like the
camera and the slab above, and a session saved with
Multi on would switch it on for a page that never
asked - naming its own objects, so what the reader
was looking at goes off screen.
```

### geom-l34-thresholds-for-the-c-alpha-o
Source: `src/cartoon/geom.js:34-48` (15 lines archived)

```text
------------------------------------------------------------------------
Thresholds for the C-alpha-only secondary-structure assignment.
------------------------------------------------------------------------

🔴 THE ASSIGNMENT ITSELF IS NOT IN THIS FILE ANY MORE - see
tests/ss_legacy.js. It is the superseded TMalign make_sec pipeline, kept
only as the baseline tests/ss_bench.js scores the shipped assignment
against, and nothing the app can reach calls it. It shipped in every
bundle regardless, so every reader downloaded and parsed it to run a
benchmark they were not running.

These parameters stay because the LIVE path reads two of them:
`SS.chainMax` sizes the ribbon's loop, and `SS.minStrand` drops a short
strand run in assignSecondary. The rest are the baseline's, and
tests/ss_tune.js sweeps them through py2dmolCartoon.SS_PARAMS.
```

### geom-l99-jane-richardson-s-hand-drawn
Source: `src/cartoon/geom.js:99-128` (30 lines archived)

```text
---- RICHARDSON PRESET -------------------------------------------------
Jane Richardson's hand-drawn convention, as a set of per-SS overrides on
the same slab pipeline. The differences from the default cartoon are all
about which elements read as SOLID and which read as RIBBON:
  - strands are the widest thing on the page and carry an ARROWHEAD, and
    they have real thickness so the sheet reads as a slab you could
    stack. They are also the only element with a light edge.
  - helices are WIDE but essentially FLAT - a paper streamer coiling in
    space. Thickness there would fight the coil, which is why the
    default single global thickness cannot serve both.
  - loops are thin and round, closer to a wire than a ribbon, so they
    recede and let the elements dominate.
C is 0.525 rather than 0.30 so that a loop keeps the size it had when its
width was taken from the THICKNESS control: 0.525 * (2/3 width scale) is
the 0.35 half-side it used to get from thickness 0.7. Same picture at the
defaults, but Width now moves it.
RESCALED SO THE WIDTH CONTROL MEANS THE SAME THING IN EVERY PRESET.

These were 1.45 / 1.65 / 0.525, and richardson compensated for them by
asking for a Width of 2.0 where the other presets ask for 3.0 - so with
widthScale = lineWidth / 3, the drawn half-widths came out at 2/3 of the
table. Two knobs cancelling each other: the slider read 2.0 against 3.0
for the same ribbon on screen, richardson sat pinned on the slider's
minimum, and giving all three presets one width silently made richardson
half again as wide because it removed one side of the cancellation.

The factor is folded in here instead. Every preset now starts at
PRESET_WIDTH, one slider value means one width everywhere, and richardson
draws exactly the ribbon it drew before: these are the old numbers times
2/3, which is what the old pairing produced.
```

### geom-l130-per-ss-thickness-relative-t
Source: `src/cartoon/geom.js:130-157` (28 lines archived)

```text
Per-SS thickness, RELATIVE to the Thick setting rather than absolute.
The whole point of the preset is that one global thickness cannot give
flat helices and solid strands at once - but the Thick slider still has
to work, and thickness 0 still has to mean "flatten everything", so
these are ratios and the slider supplies the scale. Loops are ignored
here: they take thickness == width (square section) so they read round.
🔴 THE HELIX IS THIN, NOT FLAT, AND THE DIFFERENCE IS NOT COSMETIC. It was
0, and a zero-thickness slab is a DEGENERATE solid: its two broad faces are
coincident, its two width bands have no area, and everything downstream has
a special case for it - the interior weld's `flatPair` exemption, which
exists because welding coincident quads once deleted both faces of every
helix; the coincident pair the depth test has to break a tie on, which is
where the two-tone flicker lives; and `nLenOf < 1e-6`, the zero-area skip.
It is also a singularity in the middle of any interpolation between letters,
which is what an SS axis would have to cross - see the plan in
docs/archive/PERF_NOTES.md.

0.2 of RICH_THICK_DEFAULT is 0.14 A against a 1.93 A width: an aspect of
about fourteen to one, which still reads as a flat streamer, and about one
pixel at the scale a ribbon is drawn at - enough for the depth test to have
an answer.

🔴 AND THERE IS NO SMALLER VALUE THAT COSTS LESS. Measured against the
zero-thickness drawing: 0.05 moves 6.6% of 1UBQ and 18.1% of 3CHY, 1.0 moves
7.4% and 23.1%. The width bands are already in the face list - the count does
not change at any value - they are simply zero-area today, so ANY thickness
gives every helix two visible side faces and the outlines that go with them.
The cliff is at zero; past it the curve is nearly flat.
```

### geom-l209-graphite-not-black-a-penci
Source: `src/cartoon/geom.js:209-223` (15 lines archived)

```text
--- HAND-DRAWN BUILD-UP (see animateDrawing in core/mol.js) ----------
Graphite, not black: a pencil under-drawing is grey and slightly warm,
and it has to sit UNDER the ink without competing with it. Light, too -
this is the layer you are meant to look past.
Dark warm graphite on white paper. It was lighter once, on the theory
that an under-drawing should be something you look past - but the layer
has to be READABLE first: thin strokes at low alpha over a white ground
disappear long before they read as pencil. Fine AND dark is a sharp
pencil; fine and pale is nothing at all.

On a black ground the same argument runs the other way: graphite on black
is invisible, and what an illustrator reaches for is a white pencil - so
the layer flips with the background, exactly as the ink and the paper
tone already do. Warm off-white rather than pure white, to keep it a
pencil rather than a highlight.
```

### geom-l227-one-pencil-line-continuous
Source: `src/cartoon/geom.js:227-245` (19 lines archived)

```text
ONE pencil line, continuous - not several passes overlaid. The layers of
the drawing do not accumulate on top of each other; each one ERASES what
is under it as it advances. So a given stretch of the picture is pencil
until the colour reaches it, and colour from then on, and the pencil
exists only in the band between where the hand has drawn and where the
brush has caught up.

No dashes either. A dashed line is what a pencil looks like from close
up on rough paper; on screen, at this size, it just looks dashed.
Time to draw one residue: PACE_FLOOR on a dead straight run, plus
PACE_CURVE x (turn angle / pi). Measured over 40 chains of the SS
benchmark, this puts the sharpest 5% of turns at 2.0x the time of a
straight step, loops at 1.28x and helices at 1.12x. A helix is close to
straight here on purpose - its AXIS is what the hand follows, and paying
for its per-residue coil made the pen crawl through most of a typical
protein, which reads as uniformly slow rather than as slowing down.

The floor matters as much as the coefficient: with the floor at 1 the
whole range compresses into 1.0-1.5x and the effect stops being visible.
```

### geom-l344-base-plates-only-the-c4-at
Source: `src/cartoon/geom.js:344-380` (37 lines archived)

```text
BASE PLATES. Only the C4' atom survives parsing (viewer.py keeps one
point per nucleotide), so there is no glycosidic vector and no base
plane to read - the plate frame has to come from the backbone curve
itself. Smoothing the trace over roughly one helical turn yields the
local helix AXIS; the base then lies along the inward radial direction,
in the plane whose normal is the axis. That is exactly true for an ideal
duplex and degrades gracefully elsewhere (see NA_PLATE_MIN/MAX).
Fitted over 550 nucleotides from 1BNA/1EHZ/1AOI/355D/2R8S in the local
(T, N, B) frame of the C4' trace. Direction of the base centroid from
C4', and the base-plane normal; DNA and RNA are separate because the
binormal term changes sign between B-form and A-form.
An earlier attempt placed each base independently by a direction fitted
in a local frame of the C4' trace (scripts kept in the scratchpad
analysis: median error 8.3 deg for DNA, 18.4 for RNA). It is not used:
pairing gives the frame EXACTLY, since a pair's midpoint lies on the
helix axis, and a fitted per-residue direction cannot guarantee the two
halves of a pair end up coplanar - which is the thing that makes them
read as base pairs.
Just enough to bury the joint. A flat ribbon's surface is the C4' plane
itself, so anything much past it protrudes out the far side as a tab.
0.5, not 0.25. Measured facing (fraction of pairs whose ribbon face
actually points at its partner): 1BNA 88% -> 100%, and the 1YNE RNA
hairpin 45% -> 100%. A hairpin transports its frame THROUGH the
unpaired loop with nothing to correct it, so it arrives on the
returning strand rotated; a weak gain never catches up, which showed
as the two halves not facing each other past the loop.
The backbone face should point where the BASE points, not at the partner's
C4' - those differ by ~40 deg. Fitted C4'->base direction in the local
(T, N=curvature, B=TxN) frame; benchmarked in tests/na_bench.py, which
scores the face against the real base centroid from full-atom structures.
Overall median error 39.9 -> 21.6 deg, and 43 -> 14 on B-DNA duplexes.
HYBRID frame (local tangent; second axis the radial toward the helix axis
fitted through pair midpoints). Refit in exactly that frame - reusing the
local-curvature constants here scored 47 deg because the frame changed and
the numbers did not. Benchmark: overall median 21.2 -> 15.5 deg, B-DNA
14.4 -> 8.7. Held out (fit on 1BNA+1EHZ, scored on the other three) it
reproduces, so this is not fitting itself.
```

### geom-l402-a-rung-s-thickness-is-no-lo
Source: `src/cartoon/geom.js:402-416` (15 lines archived)

```text
(A rung's thickness is no longer its own number: it follows the
backbone at half, so renderer.cartoonNaPlateTh no longer has an
effect. NA_PLATE_W still sets the rung's WIDTH at the pair.)
NEGATIVE: the outline stroke is wider than the plate (thPx + outlineW),
so it has to be painted BEHIND the fills, which then cover its middle
and leave only the rim. Biased in front it simply swallows the plate.
BASE PAIRING. C4'-C4' across a Watson-Crick pair sits near 10.5 A in
B-DNA and A-RNA alike (the sugars are on opposite backbones, so the
span is set by the duplex diameter, not by which bases are involved).
Pairing is what makes the plates read as RUNGS instead of two rows of
inward stubs, so it is worth detecting even without base atoms.
MEASURED, not assumed: across a Watson-Crick pair (identified by the
N1/N3 H-bond being under 3.2 A) the C4'-C4' span is 14.61 A with sd 0.33
in both 1BNA and 355D - a tight enough band to identify pairs on its own.
An earlier guess of 10.5 A here excluded every real pair.
```

### geom-l462-a-lone-atom-is-a-ball-and-i
Source: `src/cartoon/geom.js:462-481` (20 lines archived)

```text
A LONE ATOM IS A BALL, AND ITS SIZE IS THE ELEMENT'S. A metal ion is a
position with no bonds at all, so it misses every width the sticks use
and came out at the 'L' baseline like everything else: 0.6 A of radius,
the same for a zinc as for a chloride, and thinner than the bonds around
it. Nothing else in a structure is drawn to a size that says WHAT it is,
because nothing else is a bare atom - a ribbon stands for a residue.

van der Waals radii, Bondi (1964) where he gives one and Alvarez (2013)
for the transition metals he does not. NOT ionic radii: an ion in a
structure is drawn at the size it occupies, which is the vdW sphere, and
Zn(2+) at 0.74 A would be smaller than the sticks again.
THE SAME NUMBERS PYMOL USES, taken from its ElementTable (pymol-open-source,
layer2/AtomInfo.cpp). Bondi's van der Waals radii where Bondi has them, and
1.80 for everything else - which is most of the metals, and is why this is
not simply "the vdW radii": the published sets disagree wildly above argon
and Alvarez gives calcium 2.31 where PyMOL gives 1.80.

Matching a reference people already have on screen beats being defensibly
right on our own. Both complaints about the calcium were the distance from
this table: 2.31 was visibly too big, and an ionic 1.00 visibly too small.
```

### geom-l531-and-its-own-thickness-fo
Source: `src/cartoon/geom.js:531-553` (23 lines archived)

```text
...and its own THICKNESS, for the same reason. 0.5 A total against the
0.5 A width the line above works out to, so the section is square. The
control still takes it over the moment the user moves it (0 included,
which is the flat single-face path); what this replaces is the ribbon
PRESET reaching in - plain cartoon asks for 0 because it wants a flat
ribbon, and a ligand followed it into being a sheet, so the same molecule
changed shape between cartoon and richardson.
A CONTACT IS CUT FOR DEPTH. Target length of one piece, in Angstrom, and
a ceiling on how many: a contact can cross the whole structure, and past
a point the extra pieces buy no ordering and cost prims. 2 A is about a
residue's spacing, which is the scale at which it can pass behind one
thing and in front of the next.
A CONTACT KEEPS ITS OWN WIDTH, in ANGSTROM, on the same scale the Line
Width control works in - so the control no longer reaches it at all (see
the generic segment loop) but it still grows and shrinks with the
structure. For reference the ribbon's own half-widths are SS_HALF_A:
0.42 A for a loop, 1.3 for a helix. Each contact then scales this by its
own stored weight, which is at most 1.
The SAME number core/mol.js calls CONTACT_WIDTH_A - a contact that
changed width when you switched style is what this exists to stop, and
tests/interaction.js checks the two against each other. It is HALF what
tube used to draw at its widest: the Line Width slider tops out at 4.7,
a contact took half of that, and half again is 1.175.
```

### geom-l572-no-angle-cutoff-every-side
Source: `src/cartoon/geom.js:572-595` (24 lines archived)

```text
NO ANGLE CUTOFF: every side chain gets its end square cut into the
surface it leaves through, however shallowly it leaves. There was a 0.35
floor on |axis.normal| - about a tenth of real side chains fall below it
- on the grounds that the corners travel far and the section stretches
into a sliver. The floor is gone because the CAUSE is: the runaway came
from assuming the bond exits through the face, and picking the surface it
really exits through bounds the travel instead. See ribbonSurfaceToward.

This epsilon is only the divide-by-zero guard. A bond running exactly
along a surface never meets its plane, so the divisor goes to zero and
the corners go to infinity - a broken frame, not a shallow joint.

TWO CORRECTIONS TO WHAT USED TO BE WRITTEN HERE, both worth keeping
because both misled:

 - a distance bound was once removed on the strength of "measured well
   behaved down to |axis.normal| = 0.002". That was wrong. The real law
   is corner travel = 0.37/|d.n| Angstrom, so 0.002 is 185 A; the
   measurement that said otherwise happened to sample bonds whose offset
   was tiny. A travel bound is back, at the side-chain cut, expressed as
   "no corner past the bond it is cutting".
 - the 379 A corner that prompted that bound in the first place was not
   real either: it came of comparing a prim's PROJECTED corners, which
   are screen pixels, against an Angstrom position.
```

### geom-l615-the-twelve-edges-each-with
Source: `src/cartoon/geom.js:615-631` (17 lines archived)

```text
The twelve edges, each with the two faces that meet along it. `end` is 0
or 1 for the rings round the two caps and -1 for the four running along
the bond - which is how a cap ring is suppressed at an atom where other
bonds arrive, without any geometric test.
AT ZERO THICKNESS THE BOX IS A SHEET. The +u and -u faces land on each
other and the remaining four have no area, so the solid's six faces
collapse to one quad that has to be drawn from both sides. Its outline is
simply its own four edges - with one face there is no front/back pair to
test, and no interior crease to exclude, because there is no interior.
`end` keeps the meaning it has for the box: those edges are the cap ring,
and are inked only where the atom carries nothing else.
AN N-SIDED SECTION, for a bond that is a TUBE rather than a box. The
vertex layout is the box's generalised: 0..n-1 is the near section and
n..2n-1 the far one, so every consumer that indexes V/W is unchanged.
n = 4 returns the hand-written tables above rather than a generated copy,
so a ligand stick's geometry is bit-for-bit what it was.
The two per-face results emitSeg computes, reused across segments.
```

### geom-l709-and-there-is-no-second-rate
Source: `src/cartoon/geom.js:709-731` (23 lines archived)

```text
🔴 AND THERE IS NO SECOND RATE ANY MORE: EVERYTHING IS SAMPLED AT
HELIX_SUB. There used to be a SHEET_SUB of 6 for a flat strand and a loop,
and the difference was the whole reason a letter could not change for free -
a residue carries as many STATIONS as its rate, so H <-> C moved 3 stations,
2 pieces and 4 faces for one residue and 33/22/44 for a run of eleven, which
stationsMatch compares, which is a rebuild.

One rate makes an H <-> C flip move NOTHING - +0 stations, +0 pieces, +0
faces, whole runs included - which is what tests/ss_axis.py measures, and it
is why a trajectory that only reassigns letters never rebuilds. The cost is
sampling everything at 8: measured at 823 -> 1021 stations on 3CHY.

🔴 AND HOLDING THE COUNTS STILL WAS NOT ENOUGH ON ITS OWN, which
tests/station_unpinned.py caught the first time this was tried. Invariance is
necessary and not sufficient: with the counts held the fast path REUSES the
mesh across a letter change, and the letters also drive data baked into the
instance row - the colour, the palette slot, the two-tone flag, `fullOutline`
for a Richardson strand. An unpinned fast step drew 0.1529% of the frame
differently from the same frame rebuilt. That data follows the frame now
(see the piece row's two-tone candidacy in paintgl.js), and the probe reads
0.0287% at its worst - but the rule survives the fix: if you make a new
quantity depend on the letter, it has to ride the per-frame tables, or the
picture goes stale instead of the mesh going wrong, which is harder to see.
```

### geom-l741-detail-renderer-cartoondeta
Source: `src/cartoon/geom.js:741-761` (21 lines archived)

```text
DETAIL (renderer.cartoonDetail, an integer 1-4) is the ONLY thing that
sets sampling: subdivisions per residue = the per-element ratio above
scaled by it (a helix, ratio 8, gets exactly Detail subdivisions).

There used to be a second, ADAPTIVE term targeting a fixed on-screen
chord length, and it usually won: a 30-residue helix on a 900px canvas
ran at 27 subdivisions per residue while the floor asked for 8. That
made Detail mostly decorative, made cost depend on canvas size and
zoom in ways nobody could predict, and was the single largest term in
the frame (halving sampling halves the frame). Removed: sampling is now
exactly what the control says, and identical at every canvas size and
zoom level. Magnified curves facet rather than resample - the
deliberate "cartoon" look, and what Detail is for.
2 is a HARD FLOOR, not a preference. A helix turns ~100 degrees per
residue, so a single sample per residue cannot represent the coil at
all (it collapses to a flat zigzag), and with nsub 1 the sign-fold
cutting loop below - `for k = 1; k < nsub` - never runs, so no piece
is ever cut where a surface turns over and the depth sort has nothing
to work with: overlapping faces and dropped outlines. The Detail range
therefore starts at 2; the range, not the clamp, is what makes every
step of the control distinct.
```

### geom-l764-sampling-is-the-control-and
Source: `src/cartoon/geom.js:764-781` (18 lines archived)

```text
SAMPLING IS THE CONTROL, AND NOTHING ELSE. There used to be a second cap
here, from how big a residue came out on screen: stations closer than a
few pixels apart are curvature the display cannot show, so subdivision
was capped by the projected scale. Removed - twice over, and the second
reason is why it is gone for good:

  * on the GPU the sampling is baked into a MESH, so the cap made the
    detail of a picture depend on the zoom it was first built at - a
    ribosome built while small stayed faceted when you zoomed in - and
    tracking it properly meant rebuilding the mesh (1.1 s) whenever the
    cap moved. A saving that costs a rebuild is not a saving;
  * and it made the drawing depend on something invisible in the
    controls. Detail said 4 and the picture was drawn at 2, with nothing
    on screen to say why.

Sampling is now exactly what the control asks for, at every canvas size,
zoom and structure. Large structures cost what they cost; the Detail
slider is how you buy that back, and it says what it does.
```

### geom-l905-except-in-richardson-wh
Source: `src/cartoon/geom.js:905-920` (16 lines archived)

```text
... except in Richardson, where the highlight is BROAD. Measured on 1TIM,
the fraction of each helix carrying any highlight and how much that
fraction varies between helices:
    knee 0.55   21% coverage, sd 10.9%, 3 of 49 helices get none
    knee 0.25   38% coverage, sd  5.8%, none missed
A tight knee is a specular highlight - it suits the '3d' preset, which is
pretending to be a rendered solid. Richardson's are pencil, laid down
broadly along every coil, which is why they read across the whole picture
rather than picking out the helices that happen to face the light.
NOTE the light ANGLE is not the lever here, though it looks like it
should be: a helix spirals through every orientation, so any angle
catches about the same fraction of each spiral. Measured across 0-60 deg
off the view axis, coverage stayed ~21% and a head-on light was slightly
WORSE (9 of 49 helices unhighlighted, against 3 at the current 45 deg).
The angle moves highlights ALONG a helix; the knee decides how many
helices have one at all.
```

### geom-l932-richardson-mode-lightens-the
Source: `src/cartoon/geom.js:932-950` (19 lines archived)

```text
Richardson mode LIGHTENS the inner face instead of shadowing it. Her
paintings light the inside of a helix spiral brighter than the outside -
a drawing convention, not a light-transport result, which is why it
belongs to the STYLE and applies whatever palette is loaded.
Done as a TINT TOWARD WHITE, not as a brightness multiplier. A multiplier
cannot deliver this: palette hues are already near-saturated in their
dominant channel (pymol helix red is 224), so scaling up clips at 255 and
the effect flattens - measured, an 18% lift moved the inner face only
~1.8 luminance and tripling it bought ~1.2 more. A tint raises every
channel toward 255 instead, so it keeps working on saturated colours.
0.68 was set against a palette that carried an explicit two-tone helix
of its own (one of the Richardson pair, both since removed), so that
every palette would read with the same inner/outer separation. Measured
inner-minus-outer median luminance on an ideal helix at this value: 58.4
for that palette's own two-tone, 57.3 pymol, 52.2 jmol. It has to be
this large because the tint competes with an already-light outer face -
at 0.40 the others reached only ~30-37, well short of it.
Helices only: strand concavity sits AT zero about half the time, so
tinting there would pick a side from sign noise and flicker on rotation.
```

### geom-l952-and-the-sign-of-the-conca
Source: `src/cartoon/geom.js:952-973` (22 lines archived)

```text
🔴 ...AND THE SIGN OF THE CONCAVITY HAS TO MEAN SOMETHING BEFORE IT MAY
DECIDE A COLOUR. The note above says strands are excluded because their
concavity sits at zero and the side would come from sign noise - and the
SAME is true of the intervals a helix wins at its ends. `ssCls` gives a
transition interval to the helix (both painters read `p.ss`), which is
right for the COLOUR - the ribbon leaving a helix must not wear a stub of
loop green - and it hands the two-tone rule an interval that is half loop.
Measured on 6MRR, richardson, ss colouring: the 128 pieces INSIDE the four
helices carry |kAvg| 0.717 to 0.975, median 0.939, and the 16 transition
pieces carry 0.012 to 0.666, median 0.22 - and the sign CROSSES ZERO
inside a single transition interval (58 runs -0.469, -0.187, +0.22, +0.417
over its four pieces). So the pale face swapped sheets a quarter of the
way along and the tint landed on the outside of the turn: a pale patch in
the loop leaving a helix, with a hard step across the ribbon where the
sign flipped. Reported exactly that way.
THE RAMP, NOT A THRESHOLD. A cut-off moves the hard step rather than
removing it; fading the tint out as the curvature stops being decisive
leaves nothing to step. It is the same shape the inner SHADOW already has
(`Math.min(1, inner)` in faceLum), which is why the shading was never
reported: it was proportional all along and only the colour was binary.
The two ends are set from that measurement - full tint by 0.6, which every
piece inside a helix clears twice over, and nothing at all below 0.15.
```

### geom-l1180-outline-width-follows-the-ou
Source: `src/cartoon/geom.js:1180-1211` (32 lines archived)

```text
Outline width follows the outline control, matching the ribbon
style: black ink under/between the fills. Declared before the
geometry loop because ribbon ink prims are emitted DURING
construction (sorted at their own depth).
No lower clamp beyond zero-means-off: the control is a width in
pixels and fractional widths are meaningful - canvas draws a
sub-pixel stroke as a lighter line, which is exactly what a finer
outline should look like. A floor of 1 here (with the ink floor
below) made the whole bottom half of the slider draw identically,
so the outline appeared to stop thinning and then snap off at 0.
THE OUTLINE SCALES WITH ZOOM, like everything else in the drawing.
The ribbon's own width is baseLineWidthPixels = lineWidth * scale, and
`scale` carries vs.zoom - so zooming out shrank the ribbon while the
outline stayed a fixed pixel width, and the ink took over the drawing
until a zoomed-out structure read as a mass of black. Anchored at
zoom 1, which is the fit-to-view scale, so the default look is
unchanged and only zooming away from it moves the weight.

Clamped, and ASYMMETRICALLY, because the two failure modes are not
the same size. Zoomed out, a fixed-width outline swamps a shrinking
ribbon and the drawing turns into a mass of ink - that is the fault
being fixed, so real thinning is allowed, down to about a third.
Zoomed in, a fixed outline is merely a little fine, and following the
ribbon all the way up turns a drawn LINE into a band: 3 px would
reach 7.5 at 2.5x. So growth stops at 1.5x.

KEPT, deliberately, when the thickness fade below was removed. They
look like the same thing and are not: this keeps the outline in
PROPORTION to a ribbon that is itself shrinking, so the drawing holds
its balance. The thickness fade changed the ribbon's actual geometry
- the same setting drew a solid slab or a flat strip depending on how
big the file was - which is a different fault.
```

### geom-l1274-the-pencil-is-traced-from-th
Source: `src/cartoon/geom.js:1274-1288` (15 lines archived)

```text
the pencil is TRACED from the ink pass, so a sketch must keep it
HYSTERESIS. A structure whose cost sits near the budget would
otherwise flip between drags - outline on, outline off, outline on -
which reads as the viewer being unreliable rather than as it adapting.
Once dropped, the outline stays dropped until the cost falls clearly
back under; once kept, it is kept until the cost clearly exceeds.
Kept on its OWN field rather than reusing _inkSkipped: viewer-mol
clears that one on every settle, which would reset the hysteresis
between gestures - exactly where the flip-flop is visible.
WHAT A FULL-QUALITY FRAME WOULD COST RIGHT NOW. While the outline is
off there is no inked frame to measure, so it is estimated from the
bare frame that IS being measured every frame, times what the ink is
known to cost on this structure. That is what lets the outline come
back mid-gesture once the machine has warmed up, instead of the
decision standing on a measurement taken before it was made.
```

### geom-l1312-no-ink-anywhere-while-a-draw
Source: `src/cartoon/geom.js:1312-1327` (16 lines archived)

```text
NO INK ANYWHERE WHILE A DRAWING IS UP, OR WHILE A GESTURE HAS DROPPED
IT. Switching the ink PASS off is not enough: ink is also laid down in
the paint loop, as the rim across the end of an element, the outline
under a tube or a ligand bond, and the long edges of a base plate.
Those kept drawing through the watercolour - most visibly as a dark
line across the tip of every strand, which is where a cap rim is.

The gesture degrade had exactly the same hole, and in the same places:
a strand's C-terminal arrow and every nucleic base plate kept their
outlines through a rotation while the ribbon around them lost theirs,
so the drawing came apart into outlined and un-outlined halves rather
than simply going quieter. dropInk is decided above this line for that
reason.

Selection ink is not ink in this sense and is exempt from the drawing
case: it is an indicator and has to stay legible.
```

### geom-l1329-selection-ink-the-selected
Source: `src/cartoon/geom.js:1329-1347` (19 lines archived)

```text
SELECTION INK. The selected residues are outlined using the ink pass
itself rather than a separate overlay: the silhouette machinery
already knows the exact contour of every element, so re-colouring its
curves gives an outline that hugs the ribbon for free, in the right
depth order, and in SVG export too.
Width is a CONSTANT, not the style's outline width: this is a UI
indicator, so at outline 0 it must still appear and at a heavy setting
it must not swamp the structure it points at.
NO IN-GEOMETRY SELECTION INK. The selection used to be inked into the
prims and depth-sorted with them, so a selected residue on the far
side of the molecule was covered by everything in front of it -
exactly the case you need it for. It is painted as a translucent band
over the finished frame instead: see _paintSelectionHalo in
core/mol.js, which the draw calls once this returns.

Kept as a null rather than torn out: the `sel` flag it sets threads
through the prim builders, the merge test and both paint passes, and
this is the hottest code in the renderer. One switch, dead by
construction, until the ink path is removed in its own change.
```

### geom-l1364-which-also-means-the-ink
Source: `src/cartoon/geom.js:1364-1391` (28 lines archived)

```text
... which also means the ink pass has to RUN when the outline is off
but something is selected.
The pencil is traced from the ink pass's own visibility (see the
sketch collection there), so that pass has to RUN while a drawing is
being sketched even if the style has no outline at all.
DROP THE OUTLINE WHILE A GESTURE IS IN FLIGHT, on big structures.
Measured with the ink pass on and off, interleaved, minimum of 9:
  1k residues 20.8 -> 7.4 ms, 3k 32.3 -> 14.8, 8k 96.4 -> 41.9,
  20k 253.7 -> 109.5. The outline is 55-64% of the frame throughout,
  so this is a 2.2-2.8x speedup and nothing else comes close.

This was deliberately REMOVED once before, because switching quality
mid-drag changes the drawing and snaps back when you stop, which
reads as the render breaking rather than adapting. That objection is
real and the threshold is the answer to it: below it nothing changes,
and it is set where the frame is already past ~2x the 60fps budget -
at which point the drag is visibly stuttering anyway, and a stable
drawing nobody can turn smoothly is the worse trade.

THE TRIGGER IS THE MEASURED COST, not the size of the structure. A
segment count is a bad proxy for it: 5H0R draws 1736 segments in
40 ms while 4HHB draws 738 in 15 ms, so any count that catches the
first also catches structures that never needed help. Cost also
accounts for canvas size, detail and the machine, none of which a
count knows about.

renderer.cartoonGestureInk = false turns the degrade off; a NUMBER
sets the budget in milliseconds.
```

### geom-l1396-the-silhouette-of-a-slab-str
Source: `src/cartoon/geom.js:1396-1413` (18 lines archived)

```text
THE SILHOUETTE OF A SLAB STRIP, as ink prims. Lifted out of the ribbon
interval so the nucleic RUNGS can use it too: a rung is the same shape - a
slab swept along a path - and hand-rolling a second outline for it is what
left the base edges dashed, every subdivision cut being a place for the
line to break. It needs only the four corner curves and the facing terms,
so anything that can build those gets the ribbon's own outline.
`outerOnly` picks the extreme-corner rule (corners extreme across the
chain) over the hull rule. A rung passes TRUE - see its call site: a base plate
carries no inner line either.

IT IS NOT ONLY LOOPS ANY MORE. The rule was written for them - a square
loop's crease runs a hair inside the silhouette and reads as a doubled
line rather than as structure - but the same is true of every ribbon
outside richardson. Richardson is the style whose slabs are meant to read
as solids, and it is the only one the WebGL2 port inks creases for
(fullOutline = rich && ss === 'E'); the other presets keep their
interiors clean. Passing `squareLoop || !rich` here is what makes the two
renderers agree about that.
```

### geom-l1504-loop-style-tube-default
Source: `src/cartoon/geom.js:1504-1518` (15 lines archived)

```text
LOOP STYLE. 'tube' (default) is the original stroked round tube.
'square' routes loops through the SAME slab pipeline as helices and
strands, with width == thickness so the cross-section is square.
The slab path has no joint artifacts by construction: neighbouring
intervals share their boundary stations exactly, edges stroke as
continuous polylines, and the silhouette comes from the ink pass
rather than from overlapping round caps. The tube code below is
left intact and is still what runs in 'tube' mode.
Escape hatch only - NOT a supported option and not in the UI or
the Python API. renderer._loopStyle = 'tube' | 'square' restores
the two earlier loop treatments for comparison; anything else (the
default) uses the continuous profiled strip.
Richardson preset: per-SS width AND thickness, plus strand
arrowheads. Everything else on this path is shared with the default
cartoon, so the preset is a profile change, not a second renderer.
```

### geom-l1545-after-hascoloroverrides-not
Source: `src/cartoon/geom.js:1545-1577` (33 lines archived)

```text
🔴 AFTER hasColorOverrides, NOT BEFORE IT. This block reads it, and a
const read above its declaration is a TDZ throw rather than an
undefined - the same trap paintgl.js records twice.
🔴 WHAT THIS PASS RESOLVES, PUBLISHED, so the GPU can repaint from it.

In ordinary modes a segment's colour IS colors[segIdx], so the palette
texture already holds the right thing and a colour change is an upload.
In ss mode, and where the object carries per-residue overrides, the
colour drawn is NOT colors[segIdx] - it is ssPal[ssCls] or the override -
so the face had to bake it, `ciPalette` said so, and every colour change
from then on rebuilt the whole mesh. Selecting a different SS palette,
which is one dropdown item to the next, cost a full rebuild.

The resolution happens once, below, where both ends of an interval are
known. Writing it into an array indexed the way the palette is means the
texture can carry it and the face can stay a lookup - and the two cannot
disagree, because the same lines produce both.

ONLY WHEN IT DIFFERS FROM colors. Nothing is allocated on the ordinary
path, which is every mode but this one.
🔴 RESOLVED BEFORE ANY GEOMETRY, by the function the repaint path calls.
ss colouring needs the assignment, the palette and each segment's two
residues - none of them geometry - so it is answered up here and read
below. That is what lets a switch into ss mode be a texture upload: the
colours no longer wait on a mesh being built to exist.
🔴 EVERY MODE NEEDS ONE NOW. It used to be ss and overrides alone,
because those were the only two that could give an interval's two ends
different colours - and that was the bug: the OTHER modes could too,
and simply were not asked. The GPU reads a rib face's colour from slot
1 or 2 of its segment's three texels, so if nothing fills the halves
both fall back to the segment's own colour and the far half of every
interval draws the near residue's again. One array copy per build,
against the ~9.5 KB a FACE a build already allocates.
```

### geom-l1611-an-ink-curve-is-the-painter
Source: `src/cartoon/geom.js:1611-1631` (21 lines archived)

```text
🔴 AN INK CURVE IS THE PAINTER'S, AND THE HARVEST THROWS EVERY ONE AWAY.
`captureFrom` sets `_probeOnly` and returns at the geometry seam with
the prims; `inkCurves` is read PAST that seam, by paintPrims - so the
whole silhouette pass was being built for a frame nobody paints. It is
not a small pass: every stick takes the convex hull of its eight
projected corners and tests both ends of every candidate edge against
it, and the ribbon and the base plates each emit a slab outline.
Measured on 1AOI with every side chain out, 87,920 faces: a rebuild
goes 190.1 ms -> 172.1, which is 19% off the CAPTURE half (86.9 -> 70.5)
and nothing at all off the mesh, whose digest is unchanged under three
cameras on four structures.

THREE THINGS STILL READ THE CURVES BEFORE THE SEAM, and each keeps
them: the FAST ink path, which turns them into `ribStroke` prims
(reachable through renderer._quality = 'fast', which is what
`perfectInk` is false for); `_dumpCand`; and `_stickProbe`, which
tests/smoke.js fills from the ink block itself.

`inkWanted` stays what it always was - what the READER asked for, which
is what `_inkRan` reports and what paintPrims is handed. This is the
narrower question of whether anything will ever look at the answer.
```

### geom-l1851-set-renderer-posprobe-nul
Source: `src/cartoon/geom.js:1851-1871` (21 lines archived)

```text
set renderer._posProbe = null before a render to receive the drawn
positions; used by the smoothing checks to measure per-class curvature
SIDE CHAINS KEEP THE ORIGINAL CA, and are deliberately NOT moved with
the flattened backbone.

Flattening is a drawing device: it takes the pleat out of a strand so
the ribbon reads cleanly. The pleat, though, is real chemistry - it is
what decides which face of the sheet each side chain points at, and
consecutive residues alternate. Rebuilding a side chain in the
FLATTENED frame rotates it by however much the pleat was removed, so
the drawing would show side chains pointing somewhere the molecule
does not put them. The ribbon is already an abstraction and can be
idealised; the atoms are the measurement and cannot.

So nothing happens here: _materialiseSidechains placed these atoms
against the file's own trace, and that is where they stay. The cost
is a visible offset between a flattened strand and the side chains
growing off it - the flattening distance itself, up to ~2 A - which
is a truthful depiction of the ribbon having been smoothed and the
atoms not. Nothing outside a strand moves at all, so loops, helices
and coil are unaffected either way.
```

### geom-l2146-every-filled-quad-in-the-car
Source: `src/cartoon/geom.js:2146-2163` (18 lines archived)

```text
---- PAINT BACKEND SEAM --------------------------------------------
Every filled quad in the cartoon goes through painter.quad(). The
default backend below issues the canvas path calls this code always
made, so nothing changes; the point is that the geometry is now handed
over as DATA at a single choke point.

Why here: profiling puts ~73% of a large frame in paint, and that cost
is draw-call COUNT - 262k calls at 10000 residues, ~1.9 us each, 4.2
fills per primitive with a different tone on every one. Batching at the
canvas level is therefore impossible (measured: no runs to merge, and
dropping the seam stroke bought only ~7%). A GPU backend wins by
consuming these same quads as vertex data - 260k triangles is one draw
call - and gets hardware depth testing, which also retires the
painter's-algorithm sorting this file works so hard around.

A backend implements: quad(x0,y0,x1,y1,x2,y2,x3,y3, fillStyle,
strokeStyle, lineWidth) and is set as renderer.cartoonPainter.
SVG export keeps working through the canvas backend unchanged.
```

### geom-l2233-the-depth-sort-is-the-painte
Source: `src/cartoon/geom.js:2233-2262` (30 lines archived)

```text
🔴 THE DEPTH SORT IS THE PAINTER'S, AND THE GPU IS NOT A PAINTER.

Sorting back-to-front is what makes a 2D canvas draw a solid: it has no
depth buffer, so the order IS the occlusion. The GPU has one, and the
order it draws in is not this one anyway - `installParts` concatenates
the mesh as ribbon, then other sticks, then side chains, which throws
this ordering away before anything reaches the card.

It is the most expensive line in a build. Measured on 1AOI with every
side chain out: the sort's own line is 32 ms, and REMOVING it saves 99.5
of 388 - 26%. The difference is locality. `sort` permutes an array of
pointers to objects that were allocated in emission order, so every pass
after it (facesOf, and the weld inside buildMeshPart) walks the heap at
random instead of forwards; two thirds of the cost is paid by the code
downstream, which is why the line profile understates it by 3x.

WHAT IT COSTS IS 0.48% OF PIXELS, AND THEY ARE TIE-BREAKS. The face and
edge counts are IDENTICAL either way (87,920 and 95,936) - the geometry
is the same, and what moves is which of two coincident surfaces claimed
a welded edge first. 2,401 of 498,436 pixels, max channel delta 57, a
diffuse speckle rather than anything structural, and the two pictures
are indistinguishable side by side. That is the same trade, and the same
magnitude, as the three-part mesh split already documented in CLAUDE.md
(260 of 357,604, max delta 57) - and the tie-winner was arbitrary there
too.

GATED ON `_probeOnly`, which is what `captureFrom` sets to harvest
geometry rather than paint a frame. The 2D painter still sorts, so
paint2d, the SVG export (which `_gpuWillTake` refuses, sending it down
the 2D path) and every digest in tests/paint_trace.json are untouched.
```

### geom-l2266-geometry-only-a-consumer-th
Source: `src/cartoon/geom.js:2266-2286` (21 lines archived)

```text
GEOMETRY ONLY. A consumer that wants the primitives and not the
picture - the GPU prototype harvesting a mesh - has everything it
came for by this line: the prims are built, and _primProbe already
holds them. Everything past here paints a frame nobody will look at,
and the ink pass alone is the larger half of it. Measured on 1UBQ,
13 ms of a 44 ms capture.

The sort above is deliberately kept: it costs nothing next to the
paint and it leaves the list in the order the painter would use,
which a consumer comparing against a painted reference wants.
GEOMETRY DONE. Everything above builds `prims`; everything below
paints them. The seam was already here as a probe hook - the GPU
path sets _probeOnly and takes the primitive list without paying for
a frame nobody looks at - and this makes it a real boundary with a
written-down interface instead of one shared closure.

THE HANDOFF IS THE INTERFACE: every render() local the painting half
reads. tools/free_vars.js proposed most of it; the rest came from
running tests/paint_trace.js and adding what it said was missing,
because the heuristic cannot see a name a nested scope redeclares -
and missed `n`, which is simply `renderer.coords.length`.
```

### geom-l2299-one-run-of-the-chain-a-str
Source: `src/cartoon/geom.js:2299-2323` (25 lines archived)

```text
ONE RUN OF THE CHAIN - a stretch of consecutive polymer positions - turned
into ribbon, sheet, arrow, tube or nucleic rail. This was the body of the
`for (runIdx)` loop in render(), and 1,888 of its lines.

free_vars named 68 free variables here and THREE of those readings are
wrong, each in a way worth writing down.

`e` is not mentioned in the range at all. The heuristic invents it, as
CLAUDE.md records it doing once before, and passing it dutifully is what
threw at the call site that time.

24 of them are module scope and need no passing - but THIS FILE IS AN IIFE,
so module scope is brace depth ONE, not zero, and those declarations sit at
column zero because the wrapper is a boundary rather than an indent level.
Classifying them by indentation says they are all module scope, and one is
not: emitSlabInk is written flush left at depth TWO, inside render(). It is
the only name in the 25 that has to be passed, the extraction shipped
without it, and `emitSlabInk is not defined` is what paint_trace said.

TWO THINGS ARE NOT PLAIN ARGUMENTS. `continue` at the body's own level -
there is exactly one, the empty-run guard - becomes `return`. And
naSlabHalfT is LOOP-CARRIED: a nucleic run records what its slab came out
as, the rest of that run reads it back, and so does the code after the
loop. It lives on the context for that reason and is deliberately not
destructured, because a local copy would be written and thrown away.
```

### geom-l3175-ss-colouring-is-per-interval
Source: `src/cartoon/geom.js:3175-3191` (17 lines archived)

```text
SS COLOURING IS PER-INTERVAL, NOT PER-RESIDUE.
core/mol.js gives every segment the colour of ONE residue -
segInfo.origIndex, its first - which is fine for schemes that
vary smoothly along the chain but wrong for a scheme with
hard class boundaries. The interval spanning a strand's last
residue and the following loop residue inherited the strand's
green, so the loop leaving an arrow tip was always painted as
sheet. An interval belongs to an element only if BOTH of its
ends do; a transition interval is coil.
... EXCEPT that a HELIX wins its transition intervals. A
strand stops dead at its arrow tip, so the interval leaving
the tip really is loop - that is the case this rule was
written for. A helix does not stop: the ribbon is still
spiralling across the interval that leaves it, and calling
that interval coil cut the spiral a residue early and left a
stub of loop colour on the end of every helix. So: both ends
agree -> that class; otherwise H if either end is H; else coil.
```

### geom-l3204-a-colour-belongs-to-a-residu
Source: `src/cartoon/geom.js:3204-3219` (16 lines archived)

```text
A COLOUR BELONGS TO A RESIDUE, BUT AN INTERVAL SPANS TWO.

colors[segIdx] is getAtomColor(idx1) - a segment takes its
FIRST residue's colour - so colouring residue 5 painted the
ribbon from 5 to 6 and left 4 to 5 alone: a band the right
width but half a residue late, sitting between residues
rather than around the one that was picked. The ss-palette
path had the opposite fault, taking an override from EITHER
end, which painted both neighbouring intervals and made one
residue read as two.

Both ends are resolved instead, and where they differ the
interval is cut at its midpoint (below) so each half takes
its own end's colour. A single coloured residue then runs
from the midpoint before it to the midpoint after it - one
residue's width, centred on the residue.
```

### geom-l3253-the-override-on-top-not-the
Source: `src/cartoon/geom.js:3253-3270` (18 lines archived)

```text
🔴 THE OVERRIDE ON TOP, NOT THE WHOLE FAR COLOUR. This read
`colFar = renderer.getAtomColor(iN)`, which is the same
answer only where a segment's colour IS its first
residue's - and not in plddt/deepmind, where
`_calculatePlddtColors` gives a backbone segment the
AVERAGE of its two ends. So one manual colour anywhere
switched every OTHER interval from the averaged ramp to the
un-averaged one: 8,763 pixels against 834 on AF-Q5VSL9.

🔴 AND IT IS ASKED LIVE, which is why the branch is here at
all rather than deleted. `colors[]` carries an override
only once it has been RECOMPUTED, and a caller may set
`obj.color` and invalidate the segment cache without
touching `colorsNeedUpdate`. Same lookup
`resolveSegmentColors` applies on the repaint path, which
is what the two have to agree about.
tests/plddt_override.py and tests/gpu_recolour.py, one
mutation each.
```

### geom-l3307-the-whole-interval-is-one-st
Source: `src/cartoon/geom.js:3307-3326` (20 lines archived)

```text
The whole interval is ONE strip primitive holding all its
subdivision stations. Edges stroke as continuous
polylines with round joins and the outline band is a
single polygon, where per-quad primitives left a seam
and a paint-order notch at every subdivision.
A junction interval has t0 = 'H' or 'E' but is being
drawn as a loop, so the width must come from the LOOP
entry, not from t0 - otherwise the stub leaving a helix
is drawn at full helix width.
A NUCLEIC RAIL IS A SQUARE SECTION, so its thickness and
its width are the same number - which is why the Thickness
control never appeared to reach it. For nucleic that one
number is naHalfT, so the rail has the body a duplex
backbone needs instead of the 0.42 coil half-width it
inherited from protein loops.
...floored at the coil half-width it used to have, so a
rail keeps its WIDTH when the thickness goes to zero.
Without the floor a flat preset took the whole section to
nothing and the nucleic backbone disappeared: thickness 0
means flat, not absent.
```

### geom-l3393-ribbons-have-thickness-an-i
Source: `src/cartoon/geom.js:3393-3434` (42 lines archived)

```text
Ribbons have THICKNESS. An infinitely thin strip
projects to a degenerate sliver at tangency, and
everything downstream of that (fold detection, cusp
interpolation, cut curves, sliver modes, lobe ordering)
existed to patch around the degeneracy. A slab never
degenerates: at grazing you see its SIDE face, and the
silhouette is the pointwise outermost of four
well-defined corner curves - nothing to detect.

Sampling comes from the Detail control alone (see
subFloor): the same subdivisions per residue at every
canvas size, zoom and rotation.
🔴 ONE PATH FOR EVERY LETTER. This branched on `t0 === 'H'`
twice - here for the sampling and below for the tangent
stencil - and those two branches were the whole difference
between a helix and everything else. Everything downstream
is shared: the same corner curves, the same frames, the same
faces. A letter chose a CONSTRUCTION and then a profile;
now it chooses only a profile.

🔴 AND THAT IS WHAT MAKES THE LETTER MOVABLE. Two branches
meant two obstacles, both measured (tests/ss_axis.py and the
centre-line assertion in tests/cartoon_station.js):

  * a helix carried more STATIONS per residue than a loop, so
    changing a letter changed the station, piece and face
    counts - 3, 2 and 4 for a single residue - and every one
    of those is a full rebuild;
  * and the two stencils put the centre line in different
    places, 0.3367 A apart over the same residues, so the
    ribbon JUMPED when a letter changed.

With one path both read zero. An H <-> C flip moves +0
stations, +0 pieces, +0 faces, and pinning the assignment
moves the centre line by 0.0000 A - and that zero is now a
real one: the old test could only compare the ENDPOINTS
while the sample counts differed, and endpoints always match.

It costs sampling: everything is at HELIX_SUB now, 823 ->
1,021 stations on 3CHY and 449 -> 605 on 1UBQ. What it buys
besides the axis is that the loops stop faceting - they were
the ones sampled coarsely - which is visible.
```

### geom-l3511-slab-corners-at-chain-parame
Source: `src/cartoon/geom.js:3511-3547` (37 lines archived)

```text
Slab corners at chain parameter u in [0, 1]: width
direction n (C1 Hermite - tangents shared across residue
boundaries, so the edges have no boundary kinks), face
normal b = tangent x n; corners = centre +-n*hw +-b*ht.
Thickness option: config.rendering.thickness (A,
total) via renderer.cartoonThickness; 0 = flat
single-sheet ribbons (the original look).
ABSOLUTE, not scaled by the Width slider: thickness
is its own option now, and coupling it to width made
the Width control appear to change thickness too.
Square section for loops: half-thickness == half-width,
so the slab is a square-section tube and reads as a
loop rather than a flattened ribbon. Helices and
strands keep the user's thickness setting.
A NUCLEIC RAIL IS NOT LOCKED SQUARE. Protein loops are -
ht = hw is what makes a coil read as a tube - but tying
the two together for nucleic means thickness 0 can only
be reached by taking the width to 0 as well, and the
backbone vanishes instead of going flat. Width and
thickness are separate here, so ribbon mode gives a flat
rail of full width and the extra faces have no area at
all (see the zero-thickness guard in the painter).
THE PER-SS RATIO DELIBERATELY DOES NOT REACH HERE.

Routing this through halfT() was tried, on the reasoning
that the richardson ratios should apply on every path and
not only through htA/htB on the `profiled` one. It is a
defensible reading, but it is a GEOMETRY change to both
renderers, not a fix: on a non-profiled interval a helix
went from the Thick slider's value to exactly zero, which
moves silhouettes across the whole structure and so moves
every outline that follows them. Reverted rather than
carried while the outline rules were being changed
underneath it - two moving parts, one picture.

If it is wanted, the change is `halfT(i)` here, and it
needs looking at on its own with the ink rules stable.
```

### geom-l3603-in-continuous-mode-the-chain
Source: `src/cartoon/geom.js:3603-3629` (27 lines archived)

```text
In continuous mode the chain is one uninterrupted
strip, so the only cross-section rims are the run's own
termini - capping at element boundaries would draw a
rim straight across the middle of a continuous surface.
NO cap at the arrow shoulder. A cap is a cross-edge
spanning the FULL width, so at a shoulder it draws a line
straight across the shaft - which is not how the arrow is
drawn: the shaft runs on into the head uninterrupted, and
only the two barbs standing proud of it are outlined.
Those come from the head's own side edges, so removing
the cap loses nothing but the spurious line.
A strand now BEGINS at full width rather than ramping up
to it, so its first cross-section is a real rim and needs
the flat end face - without it you see straight into the
hollow back of the sheet at its N-terminus.
Tied to the ARROWS option, not to the style: a strand
drawn as an arrow is a plate with a point at one end and a
blunt end at the other, so the flat internal end belongs
to the same convention. Turning arrows off puts strands
back to flowing continuously out of their loops at both
ends.
A ring has no first or last residue, so `i === lo` is not
an element start and `iN === hi` is not an element end -
taking them as such put a flat cap on both sides of the
seam, cutting a helix that runs straight through it. Fall
back to the neighbour's class, which is what decides every
other element boundary anyway.
```

### geom-l3631-a-ring-has-no-first-or-last
Source: `src/cartoon/geom.js:3631-3648` (18 lines archived)

```text
A ring has no first or last residue, so lo and hi are
not element ends and get no cap. Note this SUPPRESSES the
profiled cap on a ring rather than switching to the
sameElem test: `profiled` covers every interval in the
run, so consulting sameElem here put a cross-edge stroke
at EVERY residue of a cyclic peptide - visible as lines
ruled across the ribbon (5KX0).
🔴 AND NO CAP AT THE STRAND'S START ANY MORE. It was
`strandStart || ...`, and it was the one face a change of
letter could still create: measured on _traj_1tim.pdb as 8
rebuilds in 29 steps with everything else already free, and 0
with it gone. The rim it covered is still there and still
square - it is made of the zero-length band between the
duplicated station at u = 0 and its neighbour, whose four
trapezoids ARE the end wall, so there is nothing hollow to
see into and nothing for a cap to close. See `startStep`.
The non-profiled path caps at every element boundary through
sameElem and always did.
```

### geom-l3679-side-chains-ligands-and-con
Source: `src/cartoon/geom.js:3679-3719` (41 lines archived)

```text
SIDE CHAINS, LIGANDS AND CONTACTS: everything drawn as a STICK rather than
as a ribbon, and the ribbon-surface geometry the sticks meet the backbone
on. Cut out of render(), which was 5,238 lines in one function.

A CONTEXT OBJECT, because the block reads 27 things and reassigns none of
them: seven of the projection (project, persp, scale, at, fl, vs, rotated),
five of the style (baseLineWidthPixels, outlineW, protHalfW, protHalfT,
protSide), four it writes into (prims, inkCurves, genericSegs,
registerJoint), five flags (inkKept, baseInk, selInk, noViewCull,
frameProbe), and render()'s own parameters. The arrays are mutated in
place, which is why passing them by value is safe; nothing here rebinds a
name, which was checked before the cut rather than assumed.

The thirteen module-scope names it also uses - LIGAND_*, CONTACT_*, LIGHT,
SS, SC_FLUSH_EPS, loneAtomRadiusA, mergeBondRuns, ringTables - need no
passing, because this function sits beside them.
THE STICK SECTION - its half-width, its half-thickness, and whether it is
drawn flat, the last two being functions of the renderer alone.

LEVEL OF DETAIL, AND THE THRESHOLD IS IN PIXELS BECAUSE THAT IS WHERE THE
DIFFERENCE LIVES. A box thinner than about two pixels has no interior to
show: its four side facets are sub-pixel bands and what reaches the screen
is the one quad facing the eye. Drawing it as a solid spends six faces on
that quad, and the mesh build, the edge pass and the face hash all pay for
the five nobody sees - on a nucleosome with every side chain out, 70,362
of the 87,920 faces, and half the rebuild.

Measured by rendering both and looking, which is the only instrument for
this: at 3.9 px/A (4HHB, a 2.0px stick) the two pictures are
indistinguishable; at 6.1 the flat one is visibly lighter, and at 9.8 they
are plainly different - solid rounded side chains against flat blades. So
the rule cannot be a thickness in Angstrom.

🔴 AND THE DECISION IS BAKED INTO A RESIDENT MESH, WHICH THE ZOOM THAT
MOVES IT DOES NOT OTHERWISE REBUILD. That is exactly the trap the sampling
rule refuses ("a ribosome built while small stayed faceted when you zoomed
in"), and the answer is not to drop the rule but to put its ANSWER - one
boolean, not the zoom - into cartoon/paintgl.js's rebuild signature. A
crossing then costs one rebuild and zooming inside a regime costs nothing.
This function is exported for that second caller: two files must agree
about it, so there is one of it.
```

### geom-l3729-half-thickness-follows-the-t
Source: `src/cartoon/geom.js:3729-3747` (19 lines archived)

```text
HALF-THICKNESS FOLLOWS THE THICKNESS CONTROL, and the control is a
thickness in ANGSTROM - the value is the total, so the half is half of it,
the same expression the ribbon uses. One number means one distance
everywhere.

A LIGAND KEEPS ITS OWN SECTION, the way it keeps its own width: a preset
does not get to reshape it just because it reshaped the ribbon. So
richardson's 0.7 and 3d's 0.5 both leave the stick at its own
LIGAND_TH_DEFAULT, and a ligand looks the same under either.

THE ONE EXCEPTION IS A PRESET THAT ASKS FOR FLAT. Ribbon (plain cartoon)
sets thickness 0 because flatness IS the look it means, not as a side
effect, and a solid stick sitting in flat ribbons reads wrong. So a preset
0 does reach the ligand; every other preset value does not.

And the reader outranks all of it: once the Thickness control has been
touched it owns the section, 0 included, which is the flat single-face
path - the same path the level of detail above takes for a different
reason.
```

### geom-l3946-tube-starts-from-the-ribbon
Source: `src/cartoon/geom.js:3946-3962` (17 lines archived)

```text
TUBE STARTS FROM THE RIBBON VALUES, but it is a STYLE in its own right -
tube and cartoon are the two the Style control offers - so it needs its
own table, not a reference to someone else's.

This used to be `STYLE_DEFAULTS.tube = STYLE_DEFAULTS.cartoon`, which
shares the OBJECT rather than the values: the two could never hold
different settings, and an edit meant for one silently moved the other.
Giving Ribbon a 2.0 outline moved tube's with it, twice.

A COPY OF EVERYTHING, not a lean table of the few keys tube actually
draws with (width and outline; the cartoon* keys belong to the plugin,
which only draws the cartoon style). That is the rule at the top of
LOOK_DEFAULTS and it is load-bearing: _applyLookDefaults guards the
optional keys with `!== undefined`, so a key left out here is not
defaulted, it is SKIPPED - and the previous style's value survives into
this one. Spelling out only what differs keeps the two in step as the
table grows.
```

### geom-l3968-colour-by-secondary-structur
Source: `src/cartoon/geom.js:3968-3984` (17 lines archived)

```text
---- 'ss' COLOR MODE ---------------------------------------------------
Colour by secondary structure. Registered as a normal custom colour mode,
so it works with any style - it is only grouped here because this file
owns the SS assignment.

Reuses renderer._cartoonSec when the cartoon path has already built it.
Colours are resolved BEFORE the draw stage, so on the very first paint of
a viewer that cache does not exist yet; rather than return grey and
depend on a second render to self-correct, it computes the assignment
itself using the same run-splitting rule (consecutive backbone protein
positions, minimum 5 residues) and caches it the same way.
Named palettes for the 'ss' mode, selected by renderer.ssPalette (the
SSE dropdown in the Style panel, or ss_palette from Python). H/E/C are
the protein classes; N is the nucleic backbone (base plates inherit the
backbone colour, so they follow it); L is everything else (ligands).
All values are pre-lightened for this renderer's white paper - shade()
dims by depth on top of them, so dark saturated colours go muddy.
```

### geom-l4155-the-same-statement-the-mesh
Source: `src/cartoon/geom.js:4155-4182` (28 lines archived)

```text
THE SAME STATEMENT THE MESH KEYS ASK FOR (core/mol.js:_coordsKey):
which objects, which frames, how many positions, and three samples of
the coordinates themselves - which this key used to be unable to see
move, so a live-mode replace() left the assignment in place and
_invalidateSegmentCache had to clear it by hand. Plus the forced SSE,
which is this cache's own business.

🔴 AND IT NAMES THE FRAME, WHICH IS WHY A TRAJECTORY RECOMPUTES ALL THREE.
The caches on this key - the assignment, the base pairing, the sheet frames -
answer questions about which residues these are and how they are connected,
not about where they currently sit, so on a trajectory whose topology is
fixed they give the same answer every frame and are rebuilt for every one.

🔴 KEEP SSE USED TO SWAP IN A KEY THAT DID NOT NAME THE FRAME
(parts/multi.js:_topologyKey) and it has been REMOVED. What it bought was
real - measured at 2 mesh rebuilds against 0 over twelve frames of
_traj_1tim.pdb with side chains showing - and what it cost was a mode whose
promise the caller had to make and could not check: a folding trajectory is
the same objects, the same length and a different fold every frame, and kept
across those the assignment draws the last frame's helices on the first
frame's coordinates.

🔴 AND PINNING THE ASSIGNMENT WAS NOT WHAT PAID. Measured: writing the
current frame's letters into `obj.sse` for all 494 protein positions - a
provably stable assignment, 0 letters differing across a frame step - still
rebuilt twice. Neither half of the flag paid alone either. Whatever is worth
having here is in the CACHE KEY and not in the secondary structure. See
docs/FRAME_STABILITY.md, which is the clean slate this was cleared for.
```

### geom-l4381-the-position-the-renderer-re
Source: `src/cartoon/geom.js:4381-4398` (18 lines archived)

```text
🔴 THE POSITION THE RENDERER RESOLVES A SEGMENT FROM, NOT
idx1. A bond with one end on a side chain takes that end's
colour - `_colorSegmentPosition`, written for exactly this -
and the CA-CB bond is the case: its idx1 is the BACKBONE alpha
carbon. Asking the override at idx1 gave that bond the main
chain's colour and left every other bond of the same side
chain with the side chain's, so colouring the backbone turned
the first stick of every side chain with it. Reported as
"I color sidechains yellow, then color backbone red, and the
ca-cb bond is red".

🔴 AND ONLY THE GPU SHOWED IT. `colors` already has the right
answer here - `_calculateSegmentColors` goes through the same
translation - and the 2D painter draws from that array every
frame. This function exists for the repaint path, so its
answer is what the palette texture holds: the two painters
disagreed about one bond per side chain, which is the second
copy of a rule doing what second copies do.
```

### geom-nucleic-l156-plain-average-with-whichever
Source: `src/cartoon/geom_nucleic.js:156-175` (20 lines archived)

```text
Plain average with whichever register neighbours exist - the pair
one step along each strand in opposite directions, which is the
next pair UP THE SAME STEM. A terminal pair has one neighbour and
is pulled halfway toward it; an interior pair has two and barely
moves, which is what we want since it was already the reliable
case. Weighting the neighbours below 1 recovers less and a second
round recovers almost nothing more, so this stays a flat mean over
at most three pairs.

tests/na_axis.js scores this against the real ring-atom base
planes, 98 chains / 4697 pairs:
                   median    p90    mean   >30deg
  stem ends     18.8->15.6  56->49  25->23  25.8->20.5%
  stem interior 12.0->11.3  20->19  13->13   1.3-> 1.7%
  all pairs     14.2->13.0  36->32  19->18  13.1->10.8%
The ends are where it pays, which is the point. Interior pairs
barely move and a few get marginally worse, pulled toward a bad
neighbour - worth it for a fifth off the end-pair failures.
3A3A's worst plate, the anticodon stem's closing pair U28-A46,
goes 43.9 -> 24.9 deg.
```

### geom-nucleic-l254-subdivided-along-its-length
Source: `src/cartoon/geom_nucleic.js:254-309` (56 lines archived)

```text
SUBDIVIDED along its length. A pair rung is ~14.6 A end to
end, so a half-rung spans a good fraction of the duplex; as a
single quad with one mean depth it cannot sort correctly
against a backbone ribbon that crosses it, and the plate
showed through the ribbon. Splitting it lets each piece sort
at its own depth - the same reason the ribbon itself is built
from per-station strips. Cross edges are inked only at the
real ends (capA/capB) so the cuts leave no internal lines.
A base plate is a plain RECTANGLE: constant width from the
backbone to the centre of the pair. It used to taper into the
backbone, which was meant to hide the joint but read as a
hexagon rather than a base. Thickness comes from the same
Thick control as the ribbon, so plates and backbone are one
material rather than two independently-sized things.
Built in the BACKBONE's frame, not the pair's. The plate
leaves along the ribbon's face normal and is as wide as the
ribbon's own side vector, so its base edge lies exactly on a
ribbon face - two boxes sharing a face, with no pitch-angle
wedge to bury or taper away. Only valid because the face normal
is solved to point at the partner; aimed the old way it would
have sent rungs out sideways. Which of the slab's two faces
that is depends on the sign the run settled on, so mk picks it
geometrically rather than assuming t x s - see faceSign.
---- one half-rung, ONE primitive -------------------------
Rewritten. Every artifact this went through - dashed edges,
outlines going missing, ink drawn over the backbone - traced
back to the rung being SPLIT: either into depth-sorted
segments (whose strokes overwrite each other's ink, because
they paint in depth order rather than in sequence) or into a
fill plus a separate outline prim (which anything drawn
between them could erase). One primitive has no seam to show
and nothing can be inserted inside it, so ink, thickness and
fill are guaranteed to stay together.

Splitting was only ever there for depth sorting, and it is not
needed: a rung runs from its own ribbon's FACE to the centre of
the pair, so it never crosses either backbone it connects.

Shape is a trapezoid: at the joint it matches the ribbon's own
half-width and side vector, so the two line up exactly; by the
centre it has become the plate width on the shared pair axis,
so the two halves meet. The ~16 deg the helix pitch puts
between those frames is spread along the rung instead of
landing at either end.
`res` is WHOSE HALF THIS IS. Both halves of a pair are built
inside the same i/j loop, so using `i` for both made the two
indistinguishable downstream: selecting one residue lit the
whole rung, right across to its partner's backbone.
`slot` is WHICH COLOUR THIS RUNG TOOK - the same index into
`colors` its backbone residue took. Without it the GPU port
has to bake the colour into the mesh, and a mesh with one
baked face in it cannot be repainted from a new palette at
all: every colour change on any structure with a base pair
in it rebuilt the whole thing. Measured on 4UG0, 21,744 of
167,824 faces were rungs, and a colour change cost 950 ms
against 30 ms for the upload it should have been.
```

### geom-nucleic-l355-subdivided-for-depth-as-on
Source: `src/cartoon/geom_nucleic.js:355-378` (24 lines archived)

```text
SUBDIVIDED, for DEPTH. As one quad a rung carries a single
sort key across ~7 A, so it cannot order correctly against
everything it overlaps and rungs crossed each other wrongly.
Pieces sort individually. (It also tracks the ~50 deg twist
instead of flattening it.)
The seams this used to leave are handled where the pieces
are drawn - see the hairline stroke in the plate branch.
A RUNG IS A SLAB, SO IT IS BUILT AS ONE. It used to be a
flat quad with its thickness faked at paint time by
dilating the outline, which cannot be right in principle:
a stroke grows a shape in every direction, and a slab has
thickness in exactly one. That showed as the rung spilling
past the backbone at its joint and as its long edge
breaking into dashes where the pieces met.

Now it produces the same four corner curves the ribbon
does and goes through the same painter and the same
silhouette (emitSlabInk), which is what the ligand boxes
taught: build the solid and let the existing machinery
draw it, rather than faking the look of one.

Its geometry is SIMPLER than a ribbon interval's - the
centre line is straight, so there is no curve to evaluate
and the concavity term oK is 0 throughout.
```

### geom-nucleic-l411-width-axis-turns-from-the-ba
Source: `src/cartoon/geom_nucleic.js:411-438` (28 lines archived)

```text
Width axis turns from the backbone's own side vector
to the shared pair axis. BOTH ENDS ARE FIXED: the side
vector is what makes the base edge line up with the
ribbon's own cross-section rather than merely lie in
its plane (projecting the pair axis into that plane
keeps it flush but turns it WITHIN the face, which
misaligns the joint), and the pair axis is what makes
the two halves meet.

What is free is the RATE. The two strands' side
vectors genuinely differ - the rails wind at ~59 deg
to the helix axis, so neither their tangents nor
their sides are antiparallel - and the turn each half
makes on its way in is 46 deg at the median. Blending
linearly is still most of the way through that
halfway along, so the two halves of a pair meet the
eye visibly rotated against each other. Easing puts
the turn where the rung is buried against the
backbone and leaves the visible plate flat, with
u = 0 and u = 1 both untouched.

SLERP, not lerp: a straight blend of two unit vectors
is not a rotation, it slows in the middle and dips
toward the origin, which the renormalise then turns
into an uneven turn rate along the rung. ux is
sign-matched to vx2 just above, so the arc is always
the short one and never approaches the 180 deg
degenerate case.
```

### geom-nucleic-l461-the-end-that-meets-the-backb
Source: `src/cartoon/geom_nucleic.js:461-475` (15 lines archived)

```text
THE END THAT MEETS THE BACKBONE IS CUT IN ITS FACE.
A rung leaves the ribbon at an angle - measured, its
own thickness axis sits ~62 deg from the ribbon's face
normal - so a square end cut carries one corner DOWN
into the slab and lifts the opposite one OUT of it. At
thickness 0 the end is a line lying in the face and
the joint is exact, which is why it only shows once
the rung is given depth: the error is the thickness
offset's component along the face normal.

So at the joint the thickness offset is taken IN THE
FACE PLANE - the same oblique cut a mitred ligand
junction uses, for the same reason. Only the first
station: everywhere else the section stays square to
the rung.
```

### geom-nucleic-l662-grain-has-to-apply-to-the-st
Source: `src/cartoon/geom_nucleic.js:662-677` (16 lines archived)

```text
---- OFFSCREEN REDIRECT FOR THE PENCIL PASS ------------------------
Grain has to apply to the structure and not the paper, and the only
thing that distinguishes them is COVERAGE. On the real canvas there
is none to read: viewer-mol fills it opaque white, so every pixel has
full alpha. The first version recovered coverage by comparing pixels
against the background colour, which meant a getImageData +
putImageData round trip every frame - measured 26 ms on a 518 px
canvas, about half the frame, and bounding the region did not help
because the structure fills most of the view.

Drawing into a TRANSPARENT offscreen canvas instead gives coverage
for free as alpha, and the whole effect becomes GPU compositing:
  grain tile -> masked by the structure's alpha (destination-in)
             -> multiplied onto the structure (multiply)
             -> blitted onto the real canvas
Multiply with a transparent source leaves the destination untouched,
```

### geom-ss-l196-a-c4-trace-is-not-a-smooth
Source: `src/cartoon/geom_ss.js:196-231` (36 lines archived)

```text
---- NUCLEIC TRACE SMOOTHING ------------------------------------------

A C4' trace is not a smooth curve. The atom sits one bond out from the
base and the sugar pucker swings it about the glycosidic axis, so
consecutive C4' positions alternate in and out - and everything the
drawing infers from the LOCAL SCREW of that trace inherits the wobble.
Measured on 1BNA and 355D, the angle between consecutive predicted base
normals (~12 degrees on real stacked bases):

    raw C4'              46.2 deg +/- 55.2      (the spread is the wave)
    smoothed, 0.5 x2     11.5 deg +/-  3.4
    C1' trace instead    28.4 deg +/- 16.7

So the fix is not a different atom - a C1' trace is steadier here but
takes 9.3 A steps in folded RNA, and a P trace is the worst of the three
(2.0-2.7 A off an ideal helix against C4's 1.4-2.0) - it is to stop
reading a jagged path as if it were a curve.

ONE ARRAY FOR EVERYTHING NUCLEIC. The smoothed positions feed the ribbon
path, the base frames, the rungs and the appended base atoms alike. The
sheet-flattening pass below is protein-only precisely because it moves
the trace and nothing else - plates read the rotated array directly and
would be left behind - so this moves them together instead.
TAUBIN, NOT A PLAIN AVERAGE. Averaging a curve shrinks it: two Laplacian
passes pull a duplex in by 5-6% and move every point 1.18 A, which showed
up as the ribbon losing a tenth of its ink and the sharp turns of a tRNA
rounding off. Taubin alternates a positive pass with a slightly larger
negative one, which removes the high-frequency wobble and puts the scale
back. Measured on 1BNA, base-normal turn per step and what it cost:

    raw                46.2 deg +/- 55.2   spread 100%   moved 0.00 A
    laplacian 0.5 x2   11.5 deg +/-  3.4   spread  94%   moved 1.18 A
    taubin  x2 (this)  12.0 deg +/-  5.5   spread 100%   moved 0.30 A

0.6/-0.62 was tried and is unstable - it blew one rail of 1BNA back out
to 41 +/- 61 - so the pair is left at the textbook ratio.
```

### geom-ss-l265-and-the-two-ends-take-the
Source: `src/cartoon/geom_ss.js:265-299` (35 lines archived)

```text
...AND THE TWO ENDS TAKE THE MOVE THEY WOULD HAVE HAD.

Pinning them is the obvious thing and it is the same mistake
the centered tangent stencil makes at a run end (HT1_A, which
exists to solve exactly this for helices). It does not show
where you expect. Take an IDEAL B-DNA (r 9.0, rise 3.38,
twist 36 deg) and cut it: the filter moves every interior
point 0.071 A straight at the axis and nothing along it, so
the pinned terminal residue is only 0.071 A behind - but its
NEIGHBOUR, with one fixed point to average against, moves
0.441 A, six times too far, and lands 0.382 A off the helix.
The end does not lag; it DRAGS, and the last turn of the
duplex is pulled off its own axis.

The move the end should have had is exact and needs no
extrapolated position: a helix is homogeneous, so every point
gets the same displacement in its own local frame, and one
step along that frame is one turn about the helix axis - the
rotation that carries the next chord onto this one. Measured
on the ideal helix, transporting the neighbour's displacement
that way reproduces the true end displacement to 0.0000 A at
every residue, so a cut duplex smooths exactly as the uncut
one did. Over 153 real chains the path turn at the seam goes
25.5 -> 30.0 deg median against an interior of 32.1: the
point is not that the corner gets gentler - pinning already
did that, by flattening it - but that the end now bends like
the rest of the helix. Terminal base direction against real
ring geometry is unchanged (19.6 -> 19.9 deg median).

Reading a POSITION out of the raw trace instead - continue
the screw past the end and average against that - is also
exact on an ideal helix, but on a real one it is built from
the three raw terminal points, which is where the pucker
wobble is: it extrapolates the wobble, measured 31.8 deg at
the seam, and folded the terminal interval visibly.
```

### geom-ss-l477-py2dmol-holds-c-alphas-and-n
Source: `src/cartoon/geom_ss.js:477-506` (30 lines archived)

```text
---- BACKBONE, PREDICTED FROM THE C-ALPHA TRACE -------------------------

py2Dmol holds C-alphas and nothing else, but two things the cartoon needs
are properties of the full backbone:

  secondary structure  DSSP reads backbone hydrogen bonds. Without them
                       the assignment has to be guessed from C-alpha
                       geometry (TM-align's make_sec, still here as
                       makeSec), which costs mostly strands: Q3 85% with
                       strand recall 73%.
  which way a strand faces  a strand's carbonyls point at the strand it
                       pairs with, so they give both the ladder pairing
                       and the plane the ribbon lies in. C-alpha
                       curvature does not - see SHEET_FRAME_RELAX.

So the backbone is rebuilt, PULCHRA-style (Rotkiewicz & Skolnick 2008):
bin the local internal coordinates, look up the peptide geometry. PULCHRA
stores a fragment per bin and superimposes it; only C and N are needed
here, so this is one table read and one frame per residue - no fragment
library, no superposition.

The table holds, per bin, the offsets of C(i) and N(i+1) from CA(i) in the
local frame of C-alphas i-1..i+2. O is not stored: the carbonyl carbon is
sp2, so O sits in the CA-C-N plane opposite the bisector, 1.231 A out.

Fitted by `python tests/sheet_bench.py --fit` over half of
tests/natives.zip and scored on the other half: C to 0.21 A rms, N to
0.17 A, the C=O direction to 8.8 deg median. Running DSSP on the result
reproduces DSSP on the real backbone at Q3 90.0%, strand recall 94.0%
(tests/ss_bench.js), against 85.3% / 72.4% for the C-alpha-only make_sec.
```

### geom-ss-l869-real-dssp-rules-kabsch-sa
Source: `src/cartoon/geom_ss.js:869-895` (27 lines archived)

```text
---- SECONDARY STRUCTURE FROM THE REBUILT BACKBONE ----------------------

Real DSSP rules (Kabsch & Sander) on the predicted backbone, following
pydssp's formulation:

  H-bond   E = 0.084 * 332 * (1/r_ON + 1/r_CH - 1/r_OH - 1/r_CN) kcal/mol,
           bonded below -0.5, with |i - j| > 2. The amide H sits 1.01 A
           from N along the bisector of N->C(prev) and N->CA.
  helix    two consecutive n-turns, n = 4 first (alpha), then 3 and 5
           wherever the alpha helix has not already claimed the residue.
  strand   a residue in any bridge, parallel or antiparallel.

The bridge pairs fall out of the same pass and ARE the sheet ladders, so
the strand frames downstream are built on real hydrogen bonding rather
than on a distance-and-angle guess.

Scored against pydssp on the true backbones of tests/natives.zip: Q3 90.0%
with 94.0% strand recall, against 85.3% / 72.4% for the C-alpha-only
makeSec it replaces. See tests/ss_bench.js, which also prints what each
choice here costs.
DSSP's own cutoff is -0.5 kcal/mol. This backbone is PREDICTED, so the
energies carry the table's error (C to 0.21 A rms), which scatters
marginal bonds either side of the line - and a lost bond can cost a whole
strand: 1TIM chain B dropped the eighth barrel strand that chain A kept.
Measured over the natives, -0.4 recovers strand recall at no cost in Q3;
looser than that trades precision for recall and Q3 starts falling.
tests/ss_bench.js prints the comparison against DSSP's own -0.5.
```

### geom-ss-l899-and-it-is-not-the-bond-s-len
Source: `src/cartoon/geom_ss.js:899-913` (15 lines archived)

```text
🔴 AND IT IS NOT THE BOND'S LENGTH, WHICH IS THE TEMPTING SHRINK. The energy
test is on O...N at 5.5 A, so a 5.5 A cell looks sufficient and is not: the
grid is built on C-ALPHAS, and the O and the N stand off their own alphas, so
a bonded pair's alphas are further apart than the bond. Measured over the 151
chains of tests/out/ss_truth.json, the longest C-alpha separation of an
ACCEPTED bond is 8.502 A - a cell smaller than that no longer guarantees the
pair is among the 27 neighbours, and 9.0 is that bound with a margin.

Tried anyway, because the candidate count scales with the cell's VOLUME: at
7.0 the assignment is identical over all 16,899 residues and at 6.5 it is
not. The identical one is luck rather than a guarantee - a pair 8.5 A apart
falls in adjacent 7 A cells only when it straddles the boundaries kindly - and
a search that is right on the fixtures and wrong on a structure nobody has
tried is worse than a slow one. `_DBG.hbSpan = {max: 0}` before an
assignment measures the bound again on anything else.
```

### geom-ss-l1091-a-rotation-may-add-structure
Source: `src/cartoon/geom_ss.js:1091-1124` (34 lines archived)

```text
🔴 A ROTATION MAY ADD STRUCTURE, NEVER TAKE IT AWAY.

An artificial break DESTROYS evidence - it cuts the i to
i+4 bonds of a helix and the continuity a ladder is read
along - so a rotation that finds MORE has found what the
old seam hid, and that is the whole point of rotating.
A rotation that finds LESS has not disproved anything: it
ran on the ring's residues ALONE, so it cannot see a bond
to any other chain, and pass 0 could.

That asymmetry was the bug. `ladders` was already a union
across passes; `sec` was an overwrite, so a context-free
pass beat a fully-informed one wherever its margin was
larger - which on a SHORT ring is nearly everywhere.
Measured on a 14-residue cyclic peptide bound to GABARAP:
two clean five-residue strands, CEEEEECCEEEEEC, came back
as CEECEECCEECCEC the moment the ring was closed. The
strands are to the PARTNER, which the ring pass cannot
see. Reported as the SS getting worse when Cyclic is
ticked.

The margin is left alone on a refusal, so a later pass
that does find structure there can still take it.

...AND THE REFUSAL IS ONLY RIGHT WHEN THE PASS IS LESS
INFORMED. When the ring IS the whole structure - which is
the ordinary case for a cyclic peptide on its own - the
rotated pass sees exactly what pass 0 saw, so a coil it
reports is a real finding and refusing it throws away the
correction the rotation exists to make. Measured on
tests/cyclic_bench.js: refusing unconditionally costs
1.1 points of seam Q3 across 24 isolated rings, and
allowing it there keeps 87.0% while the GABARAP peptide
above stays whole.
```

### geom-ss-l1987-steps-1-3-give-each-strand-a
Source: `src/cartoon/geom_ss.js:1987-2002` (16 lines archived)

```text
--- 4. THE SHEET SURFACE ITSELF ---

Steps 1-3 give each strand a smooth frame of its own, which is as far
as PyMOL goes, and it is not far enough: neighbouring strands still
sat 19 deg apart, which is what "the sheet is not flat" looks like.

A sheet is a surface, so read the frame off the surface. For each
strand residue, fit a plane through its own neighbourhood AND the
neighbourhoods of the residues it hydrogen bonds to - a patch of the
sheet about two rungs wide - and take the normal. Paired residues then
agree because they are looking at nearly the same patch of it.
Measured over the natives: the fitted normals of two paired residues
agree to 4.7 deg, against 19.1 for per-residue peptide normals.

Residues with too small a patch (an edge strand's tip, an isolated
bridge) keep the frame from steps 1-3.
```

### geom-sticks-l124-a-tetrahedral-centre-is-thre
Source: `src/cartoon/geom_sticks.js:124-141` (18 lines archived)

```text
A TETRAHEDRAL CENTRE IS THREE LEGS PLUS ONE. The mitre below
walks the legs in angular order about an axis, which is a
two-dimensional idea: an sp3 centre has no such order, and
forcing one puts the two corners that are meant to be a single
point 0.36 A apart - most of a stick's width - which snapping
then paints over. So it used to give up here and let the boxes
overlap.

But four sp3 directions SUM TO ZERO, so the sum of any three
is exactly minus the fourth. The mitre's axis for a triple is
that sum, therefore the leg left out points exactly back down
the axis - straight through the middle of the bottom triangle
the mitre already leaves behind. Nothing has to be invented:
mitre three (exact, unchanged), and run a COLLAR from that
triangle to the fourth leg's section instead of filling it.
Measured in tests/junction_sp3.py: the leg leaves 0.00 deg off
axis on an ideal centre and 1.1 / 10.6 deg on GDP's two real
phosphates, and the mitre's residual goes 0.36 A -> 0.010 A.
```

### geom-sticks-l254-the-legs-stop-where-they-mee
Source: `src/cartoon/geom_sticks.js:254-283` (30 lines archived)

```text
THE LEGS STOP WHERE THEY MEET, AND A POLYGON FILLS THE REST.
Each leg is cut by the BISECTOR plane it shares with every
neighbour - the same rule a two-way bend already uses - so the
boxes cut EACH OTHER rather than being set back from the atom.
Where two legs meet, their top faces meet along a ridge; the
ridges meet three at a time, and the corners collapse to one
point per pair. What is left open is a single polygon at each
end - a triangle for three legs, a quadrilateral for four.

Checked in tests/junction_math.py: every edge of the finished
solid is used exactly twice, for a planar centre, a shallow
pyramid and a full sp3 one alike. Nothing is widened, narrowed
or sheared: each leg keeps its own square section, and its
cut is where the neighbour actually is.

THE AXIS the sections are rolled onto is the PLANE'S NORMAL
wherever the legs have a plane, and only otherwise the way the
tripod points.

Deciding that by whether the legs sum to zero is wrong, and
wrong in the worst way: a real planar centre is not perfectly
symmetric - a haem's ring carbons come out at 127/124/106 -
so its legs sum to something appreciable, lying IN the plane.
Rolling the sections onto that stands every one of them on
edge, and a flat porphyrin comes out twisted.

So the plane is looked for first: fit a normal, and if every
leg lies near it, that is the axis. A tripod that genuinely
has no plane - an sp3 centre, 50 degrees out - falls through
to the sum, which is what points along its apex.
```

### geom-sticks-l378-clamped-not-abandoned-beca
Source: `src/cartoon/geom_sticks.js:378-394` (17 lines archived)

```text
🔴 CLAMPED, NOT ABANDONED, BECAUSE THIS DECIDES TOPOLOGY.
A mitred junction emits two shared end polygons and an
abandoned one emits none, so "is this cut too deep" moved the
station and face counts - and it is measured from THIS
frame's geometry, so a side chain swinging a little flipped
it and the station fast path rebuilt the step. Measured on a
25-frame fold with every side chain shown: the stations were
exactly 904 plus the number of mitred junctions, which swung
between 38 and 56 frame to frame.

What the test protects against is a leg cut back so far that
the mitre eats it, and clamping gives exactly that protection
without changing what is DRAWN: the cut stops at 0.35 of the
leg either way. The difference is that the junction keeps its
polygons, so the mesh a trajectory steps through has the
topology of the BOND GRAPH - which no frame can move - rather
than of whichever frame happened to be drawn first.
```

### geom-sticks-l409-neighbours-are-snapped-toget
Source: `src/cartoon/geom_sticks.js:409-439` (31 lines archived)

```text
NEIGHBOURS ARE SNAPPED TOGETHER. Two legs' cuts land on the
same point only where they are mirror images about their
bisector; a real side chain is not that even, and the pair
came out about 0.03 A apart - a hairline at the ridge. Each
shared corner is moved to the midpoint of the two, which costs
nothing visible and makes the faces meet exactly.

🔴 WHICH CORNER FACES WHICH NEIGHBOUR IS THE FRAME'S HANDEDNESS,
NOT A DISTANCE. This was a nearest-of-four search over the two top
corners of each leg and then the two bottom ones - and a search
between two points 0.03 A apart is a coin toss that the molecule
tosses again on every frame. Measured on an AlphaFold 3 fold with a
43-atom ligand: 70 junctions and 140 pairings on EVERY frame, the
same legs in the same order, and the chosen index pair flipping on
about eight of them a step. A flip is not harmless - the two
neighbours of one leg can land on the SAME corner, which welds three
cuts into one point instead of two pairs - so the ligand's 444 faces
came out as anything from 568 to 692 outline edges, `refreshSticksFrom`
refused the part, and every step rebuilt the whole mesh, protein
included.

There is nothing to search for. `u` is the AX-WARD vector of the
leg's plane, so `v = d x u` is proportional to `d x ax` for every
leg alike - which is minus the tangential direction of INCREASING
angle about `ax`, the coordinate `ord` sorts on. So a leg's `v`
negative corner always faces the NEXT leg round and its `v` positive
corner always faces the PREVIOUS one, at every junction and on every
frame. With SQ_V = [+1, -1, -1, +1] that is corner 1 and corner 2
forward, corner 0 and corner 3 back - and because forward and back
are different corners by construction, each leg gives exactly two
away and the count cannot move.
```

### geom-sticks-l546-the-collar-the-fourth-leg-l
Source: `src/cartoon/geom_sticks.js:546-560` (15 lines archived)

```text
THE COLLAR. The fourth leg leaves down the axis, through the
bottom triangle, so that triangle is not filled: it is the far
rim of a band running to the fourth leg's own section. Three
points to four, stitched by angle about the leg - seven
triangles, and every edge of the finished solid still used
exactly twice (tests/junction_sp3.py, stage 8).
...but only where there is a solid to collar. At zero
thickness the fourth leg's section is a LINE, not a square,
and a band stitched from a triangle to a line is degenerate.
The three mitred legs still join perfectly well, so the leg is
simply left to overlap - what must NOT happen is losing the
whole junction, which is what gating the TRIPLE on flatness
did: collarBd stayed null, the four-way then hit the tilt
bail, and a joined phosphate came apart the moment the
Thickness control reached 0.
```

### geom-sticks-l721-a-linear-run-is-merged-the
Source: `src/cartoon/geom_sticks.js:721-737` (17 lines archived)

```text
A LINEAR RUN IS MERGED, THE WAY A LOOP IS. A chain of atoms each
carrying exactly two sticks - a propionate, a vinyl - is one path,
and mitring it bond by bond is what wrings it. An exact mitre of
SQUARE sections only closes when a section axis is perpendicular
to both legs, so each bend pins the roll to its own local plane;
along a zig-zag those planes swing, and the box twists to follow.
Measured on a heme: 5 bonds twisting 25 to 66 degrees, every one
of them touching a two-stick atom.

So the run stops being mitred and starts being SWEPT. One section
is built per station, perpendicular to the bisector of the two
bonds there, and the SAME polygon is handed to both of them: they
share a face by construction, which needs no alignment at all and
frees the roll. The roll is then carried along by minimal
rotation, and whatever residual the far end's junction demands is
spread evenly over the run rather than dumped into one bond.
Worst twist per bond drops from 40 degrees to 12.
```

### geom-sticks-l741-the-path-through-a-three-way
Source: `src/cartoon/geom_sticks.js:741-764` (24 lines archived)

```text
THE PATH THROUGH A THREE-WAY ATOM IS A TOPOLOGICAL QUESTION,
not a geometric one. A ring carbon carrying a substituent is
trigonal: its three angles come out around 127/124/106, a
spread of twenty degrees, so there is no "straight through"
pair to pick out by angle - measured on a haem, the widest
pair at C2A is a ring bond paired with the PROPIONATE arm,
and at NA it is a ring bond paired with the bond to the IRON.
Both read as the branch being smoothed into the ring.

What distinguishes the ring path is that its two legs lie on
a common cycle, and on the SMALLEST one: at NA every pair
lies on some cycle, because the macrocycle joins everything,
and only ring size separates the five-membered pyrrole from
the way round through the iron. So for each pair of legs,
measure the shortest way back from one neighbour to the other
WITHOUT passing through this atom - that plus one is the
smallest ring through both - and take the pair with the
smallest, when it is a strict winner.

Only where the mitre did not already solve the junction: a
mitred one is exact and its legs already share their corners,
so there is nothing to gain. And only for exactly three legs
- with four the choice is genuinely ambiguous (an iron has
two trans pairs, and no run can fork to take both).
```

### geom-sticks-l804-no-cycle-here-the-path-is-t
Source: `src/cartoon/geom_sticks.js:804-821` (18 lines archived)

```text
NO CYCLE HERE: THE PATH IS THE TWO LEGS CARRYING MOST.
An acyclic branch point has no ring to appeal to, but it
is still a chain with something hanging off it, and what
separates them is how much structure each leg leads to.
Rank every leg by the size of what lies beyond it and take
the two largest: on a phosphate that picks the two oxygens
continuing the backbone over the two loose ones, and on an
ILE it picks CG1 - which carries CD1 - over the bare CG2.

EVERY leg is ranked, not only the ones leading onward. A
terminal methyl is still a bond that should flow out of
the chain rather than sit against it, and on a trimmed
side chain there may be only one leg leading anywhere at
all: ILE, LEU, VAL and THR all have sp3 branch points with
one onward leg or none, and asking for two left them as
loose boxes. Ties are broken by the lower atom index -
a symmetric centre has no better answer, and any answer
beats none as long as it is the same one every frame.
```

### geom-sticks-l988-a-free-start-is-not-a-constr
Source: `src/cartoon/geom_sticks.js:988-1013` (26 lines archived)

```text
A FREE START IS NOT A CONSTRAINT, SO TURN THE
WHOLE RUN. Only a junction pins a roll; at an open
end the section may sit any way round, and the
value the roll rule produced there is arbitrary.
So when a run starts free there is nothing to
spread the residual BETWEEN - rotating every
station by the same amount lands the far end on
its pin and leaves no twist anywhere. Relative
twist is untouched, since each station turns by
the same angle about its own tangent.

This is what a side chain is: HIS runs CA-CB-CG,
free at CA and pinned at the imidazole, and
sharing the residual out gave 39 degrees on one
bond and 51 on the other where none was needed.

SPREAD OVER THE BONDS when BOTH ends are pinned
and the residual has to go somewhere. There are
nB bonds and nB - 1 interior stations, and it is
the BONDS that carry it: station i takes i/nB, so
every bond turns the same a/nB, the last one
included. Dividing by nB - 1 instead brought the
last station all the way onto the pin, leaving
the final bond flat and cramming the residual into
the ones before it - on a two-bond run, all of it
into the first. The closed-run case divides by nB.
```

### geom-sticks-l1067-a-station-exists-because-the
Source: `src/cartoon/geom_sticks.js:1067-1096` (30 lines archived)

```text
🔴 A STATION EXISTS BECAUSE THE BOND GRAPH SAYS TWO BONDS
MEET HERE, so it emits its shared section on every frame. Three
geometric exits used to skip one - an unusable bisector, a cut
too oblique to fit the bonds, a frame parallel to the plane -
and each of them is the SAME fault as the mitre's abandoned cut
two hundred lines above: a shared section is one polygon that
both boxes end on, and skipping it gives each its own square
end. That is a different mesh. Measured on an AlphaFold 3 fold
whose ligand is still diffusing, where the bond angles are
nonsense early and settle later: of ten stations that reach this
test, between 0 and 10 fired per frame - the ratio swinging from
0.75 to 34 - so the ligand's outline moved by forty edges a step,
`refreshSticksFrom` refused the part, and the whole mesh rebuilt.

So the topology is fixed and the GEOMETRY degrades instead:
  - no bisector (the run doubles back on itself) means a plane
    square across the outgoing bond, which for antiparallel
    tangents is square across the incoming one too. 🔴 NEVER
    OBSERVED: 3,343 stations on _traj_3ptb, 3,512 on _traj_1ehz
    and 261 over every frame of the diffusing ligand this was
    written for, and not one of them had `tIn + tOut` round to
    zero. It is here so the rule has no exception - the
    alternative at that station is the `continue` this replaced,
    which is a topology that depends on the frame - and not
    because it was seen. The same goes for the floor under the
    narrowing below;
  - too oblique means the section is NARROWED until its reach
    fits, which is the mitre's clamp by the other handle - there
    the cut stops short, here the polygon it cuts with does;
  - a frame parallel to the plane takes any perpendicular.
```

### geom-sticks-l1102-how-far-the-cut-reaches-alon
Source: `src/cartoon/geom_sticks.js:1102-1117` (16 lines archived)

```text
HOW FAR THE CUT REACHES ALONG EACH BOND, from the PLANE
rather than from the bend. A plane whose normal makes an
angle phi with a bond carries its corners r*tan(phi) along
that bond, and the bisector makes the same angle - half the
bend - with both, which is the `r * tan(theta / 2)` this
used to say.

🔴 IT HAS TO BE THE PLANE'S because the plane is not always
the bisector any more: where a run doubles back there is no
bisector to normalise and the section is cut square across
the outgoing bond instead. Asked of the BEND, that case
reports tan(90 degrees) - so the narrowing below took the
section to a POINT at exactly the station the fallback
exists to serve. Asked of the plane it reports ~0, which is
what a square cut costs. Identical for a bisector, which is
every other station.
```

### geom-sticks-l1125-and-the-section-is-not-narro
Source: `src/cartoon/geom_sticks.js:1125-1142` (18 lines archived)

```text
🔴 AND THE SECTION IS NOT NARROWED, BECAUSE THE PINCH IS
THE THING A READER SEES. This shrank the shared section to
`lim / reach` - as far as a twentieth of the width - so that
its corners would not reach more than 0.30 of the shorter
neighbour along the bond. What that costs is a NOTCH at
every sharp elbow: reported as lost faces in the side chains
while rotating, and visible on a lysine's zigzag at the
reader's own saved view, where each bend showed a step.

What the reach costs, on the other hand, is OVERLAP - the
section's corners slide along a bond that is already solid
and already that colour - and overlap inside an opaque solid
cannot be seen. The pre-e915167 code made the same trade by
SKIPPING the section at such a station, which left each box
its own square end; those ends interpenetrate near the
corner and read as closed. Sharing the polygon keeps the
topology frame-independent, which is what the station fast
path needs, so the polygon stays shared and full width.
```

### geom-sticks-l1148-one-polygon-traversed-two-w
Source: `src/cartoon/geom_sticks.js:1148-1162` (15 lines archived)

```text
ONE POLYGON, TRAVERSED TWO WAYS. The section is built
once, in the plane bisecting the two bonds, so both
boxes end on the very same four points and the seam
is a shared face rather than two faces that have to
agree. Taking v from each bond's own tangent instead
would rotate one quad against the other by the bend
angle - measured 0.32 A of daylight at the join.

What does differ per bond is the ORDER. A bond is
stored with whatever endpoints it came with, so its
tangent may run into this station rather than out of
it, which reverses the corner cycle; walking it the
wrong way turns the box inside out and culls every
face. Reversing v maps the cycle (+u+v, +u-v, -u-v,
-u+v) onto indices 1, 0, 3, 2 of the forward one.
```

### geom-sticks-l1204-a-contact-is-cut-into-pieces
Source: `src/cartoon/geom_sticks.js:1204-1218` (15 lines archived)

```text
A CONTACT IS CUT INTO PIECES, for the same reason a base
plate is: "as one quad a rung carries a single sort key
across ~7 A, so it cannot order correctly against everything
it overlaps". A contact reaches further than any rung - it
joins two residues anywhere in the structure - and as one
prim it sorts as though it were all at its midpoint, so it
passes in front of what it should go behind and behind what
it should cross in front of, along its whole length.

Stations are interpolated in 3D and projected one by one, not
interpolated on screen: under perspective those are different
curves, and it is the DEPTH of each piece that this is for.

Cartoon only - this file is the cartoon. The tube path draws
its contacts as one stroke and stays that way.
```

### geom-sticks-l1386-which-surface-does-it-leave
Source: `src/cartoon/geom_sticks.js:1386-1421` (36 lines archived)

```text
WHICH SURFACE DOES IT LEAVE THROUGH? A ray/slab exit: run out
from the CA along the bond and take whichever surface it reaches
FIRST, the face at halfT/|d.n| or the side at halfW/|d.s|.

Cutting every stick against the FACE, as this used to, assumes
they all leave that way - very nearly true wherever the ribbon
has a real frame, not true at all where it does not:

  |bond . face normal|, 21,274 CA-CB bonds over the whole corpus
    helix   0 of 7,607 below 0.17     strand  2 of 4,581
    coil    9.5% below 0.17, min 0.0004

A helix and a strand FIX the ribbon's roll, so their side chains
genuinely come out of the faces. A loop's roll is a free choice
made for smoothness, so the side chain points wherever it likes
relative to it, and ~10% of the time that is edge-on. Edge-on the
cut runs away: each corner slides (offset)/(d.n) along the bond,
measured at 0.37/|d.n| Angstrom, which at the observed minimum is
1009 A. THAT is the "random long lines". The exit test takes the
worst corner travel over the corpus to 1.0 A.

TWO WRONG ANSWERS, both measured, because both look plausible:

 - Take the better-CONDITIONED plane, the one the bond meets most
   squarely. Fixes the runaway and breaks helices: a helix ribbon
   is ~3x wider than thick and its side chains leave at a median
   50 deg to the face normal, so |d.s| routinely beats |d.n| on a
   bond that plainly exits the FACE. That put the joint out at
   the ribbon's edge and the flush contact was gone. The exit
   test weighs the angle against how far each surface actually
   is, which is the difference.
 - Turn the ribbon to face the side chain. The CB axis swings a
   median 57 deg between consecutive loop residues against 18 deg
   for the frame in use, so the ribbon would tumble through every
   loop. Its job is to be smooth; reading the right surface off
   it costs it nothing.
```

### geom-sticks-l1427-every-surface-is-available
Source: `src/cartoon/geom_sticks.js:1427-1446` (20 lines archived)

```text
EVERY SURFACE IS AVAILABLE, on every element.

A helix was briefly restricted to its two faces, to stop the
ATTACHMENT POINT jumping between surfaces when contacts anchored
on them. That restriction does not survive the move to cropping,
and cannot: a line that genuinely leaves through the EDGE has no
face to be cropped at, so halfT/|d.n| runs away with it. Measured
on a helix slab, faces-only against the true exit:

    90 deg off the face normal   >50 A   against  1.30 A
    80 deg                        2.59 A          1.32 A
    70 deg                        1.32 A          1.32 A

and past 80 degrees the crop guard clamps, taking most of the
contact with it.

compared as 1/t, so a surface the bond runs parallel to is one it
never reaches rather than a division to guard. Both cannot be
zero: d is a unit vector, and the two axes span everything but
its component along the chain.
```

### geom-sticks-l1580-proline-s-ring-closes-on-a-b
Source: `src/cartoon/geom_sticks.js:1580-1600` (21 lines archived)

```text
PROLINE'S RING CLOSES ON A BACKBONE ATOM, and the backbone here is
a solid. Its N sits 1.46 A from the CA - inside the ribbon at any
normal width - so the arm that closes the ring ran into the slab
and vanished, and the pentagon read as a loop diving through the
tube.

THE WHOLE RING MOVES, as one. Lifting the buried atom alone bends
the pentagon: that vertex ends up on the face while the other
three stay where they were, and a ring with one corner pulled in
is a worse drawing than one sitting a third of an Angstrom out.
The shift is what it takes to bring the buried atom to the nearer
FACE of the slab, along that face's normal, and every atom of the
residue takes it - so the ring keeps its shape and rests on the
ribbon instead of cutting through it. The two bonds back to the
CA stretch by the same amount and stay anchored, and the existing
cut at the surface takes care of where they meet it.

Only what is DRAWN moves. The atoms keep their measured positions
for everything else - element colour, picking, the distance
search - which is the same split a base plate makes when it runs
from its ribbon's face rather than from the trace inside it.
```

### geom-sticks-l1635-a-side-chain-leaves-through
Source: `src/cartoon/geom_sticks.js:1635-1651` (17 lines archived)

```text
A SIDE CHAIN LEAVES THROUGH THE RIBBON'S FACE, not out of its
middle. Its CA end is a backbone position, which is the CENTRE of
the slab - so the first stick began inside the ribbon, the two
solids interpenetrated, and no paint order was correct for both:
seen along a sheet the side chains printed over the backbone.

This is what a base plate already does, and for the same reason -
"a rung runs from its own ribbon's FACE to the centre of the
pair, so it never crosses either backbone it connects". Moving
the start out to the surface separates the two solids, and then
ordinary depth sorting is enough.

Only the CA END moves. The side-chain atoms stay exactly where
they were measured - their direction is real geometry (see the
flattening note in the posArr pass) and this must not rotate it.
It also closes the gap flattening leaves: the stick now starts on
the ribbon you can see rather than beside it.
```

### geom-sticks-l1662-the-bond-keeps-its-own-axis
Source: `src/cartoon/geom_sticks.js:1662-1686` (25 lines archived)

```text
THE BOND KEEPS ITS OWN AXIS. It used to have this end
MOVED out to the ribbon's surface, which is a shift
along the face normal - sideways to the bond - so the
stick stopped being collinear with the CA-CB bond it
represents and leant off it by the slab's
half-thickness. What actually happens physically is
that the bond runs all the way to the CA and the
BACKBONE CUTS IT: the stick is whole, and the slab's
surface takes a slice off the end. Where that slice
falls along the bond then depends on the thickness,
which is right - a thicker ribbon swallows more of it.

So only the cutting plane is recorded here; the end
point stays where the atom is. (Recorded just below,
once the end index is known.)
ROLL THE SECTION ONTO THE RIBBON. A stick's square is
otherwise rolled by its neighbours, so it meets the
surface at whatever angle that happened to give and
the joint shows a corner. Taking the ribbon's face
normal as the section's thickness axis lays the box's
flat faces parallel to the ribbon's own and its width
across the surface - which is what a base plate does
at its joint, "matches the ribbon's own half-width and
side vector, so the two line up exactly".
which END of this bond is the ribbon one
```

### geom-sticks-l1723-a-contact-runs-ca-to-ca-and
Source: `src/cartoon/geom_sticks.js:1723-1746` (24 lines archived)

```text
A CONTACT RUNS CA TO CA AND THE RIBBON CROPS IT - the same
thing the backbone does to a side chain, and for the same reason.

It used to be drawn from CA to CA with nothing removed, and a CA
is the CENTRE of the slab, so both ends began buried inside the
ribbon they point at: line and slab interpenetrate, no paint
order is right for both, and the contact reads as passing THROUGH
the backbone. So the line keeps its full CA-to-CA axis and each
end is cut back to where it leaves the slab - a crop along its
own direction, which cannot tilt it off the two residues it
names.

WHERE THE CROP FALLS DEPENDS ON THICKNESS AND WIDTH, because the
slab it is leaving has both: the exit is the nearer of
halfT/|d.n| and halfW/|d.s|, bounded by the residue's own
half-step along the chain. A thicker or wider ribbon swallows
more of the contact, which is what those controls are for.

Anchoring each end at the surface point straight out from the CA
was tried instead. It puts every joint at the same spot, but the
line then no longer points at the partner - each end is displaced
by up to the ribbon's half-extent, about 23 degrees of bearing
over a 6 A contact - and a contact's whole job is to say WHICH
TWO residues are in contact.
```

### geom-sticks-l1815-a-contact-sorts-on-its-near
Source: `src/cartoon/geom_sticks.js:1815-1839` (25 lines archived)

```text
A CONTACT SORTS ON ITS NEAR SURFACE. It is drawn as a flat stroke
but stands for something with thickness, so what should sort is
the surface facing the viewer, not the centre line. The case that
matters is a contact joining two parts at the same depth - two
strands of a flat sheet above all - where the centre lines
coincide and the order is a coin toss.

...UNLESS THE RIBBON IS THICKER, in which case it genuinely is in
front and should cover the contact. So the bias is the difference
of the two radii and never negative.

IT GOES IN THE DEPTH CHANNEL, not on the sort key. project()
returns [x, y, z, pe] with z the world depth in Angstrom, and
that third slot is what the painter sorts on AND what the ink
pass registers as an occluder. Biasing only the sort key - as
this used to - left the two modelling different solids: the
painter drew the contact over a ribbon while the ink pass still
believed the ribbon was in front, so the ribbon's outline showed
through the contact. Biasing the channel keeps them agreed, and
costs nothing: x and y are already fixed, so the drawn line does
not move.
...AND A BOX DOES NOT NEED IT. The bias exists because a flat
stroke "stands for something with thickness" and has no near
surface of its own to sort on. A box has one, so biasing it as
well would push it in front of things it genuinely sits behind.
```

### geom-sticks-l1959-bonds-join-up-into-runs-befo
Source: `src/cartoon/geom_sticks.js:1959-1973` (15 lines archived)

```text
BONDS JOIN UP INTO RUNS before they are drawn, the same way the
backbone's intervals do. One primitive per bond meant one round cap
per bond END: at every junction the later-painted bond laid its
full-width shadow band over its neighbour's narrow highlight, so each
bond read as a separate capsule and a ligand came out as a string of
sausages. A run is a single polyline, stroked once per band, so the
joints inside it are lineJoin's problem and simply disappear.

A run stops where the chain branches (an atom with three bonds is a
fork, and there is no single polyline through it), and wherever
colour, width or kind changes - a run has one of each.
How many bonds each atom carries, and which they are. Needed by the
sticks (a cap ring is drawn only where an atom has ONE bond, and the
section's roll is read off the neighbours) and by the run merging
below, so both read one copy.
```

### geom-sticks-l1993-one-box-per-bond-running-at
Source: `src/cartoon/geom_sticks.js:1993-2013` (21 lines archived)

```text
--- LIGAND STICKS ---------------------------------------------------
One box per bond, running atom to atom. Boxes at a shared atom simply
OVERLAP: the union of two opaque solids is a solid, and every part of
one that lies inside the other is behind its surface, so the ink
pass removes it. There is no junction geometry, so there is nothing
at a junction to get wrong.

The section's ROLL comes from the local plane normal - the sum of
t x (q - mid) over the bonded neighbours of both atoms. Each term is
perpendicular to the bond and to the plane through it and that
neighbour, so bonds sharing a plane come out sharing their face
planes exactly (measured: 0.0 degrees around an aromatic ring).
It is built from the molecule, so it turns with it.
WHAT THE SECTION IS: v spans the width, u the thickness - u being the
axis a mitre rolls onto its junction plane, which is what makes it the
thickness direction everywhere below. The numbers, the preset rule and
the flat test are all `stickHalfThickness` / `sectionIsFlat` at module
scope, because cartoon/paintgl.js has to ask the same question; the
pair is destructured at the top of this function, ABOVE the generic
segment loop, since the side-chain cut needs the half-thickness to know
how far its corners will travel.
```

### geom-sticks-l2040-each-neighbour-gives-t-x-q
Source: `src/cartoon/geom_sticks.js:2040-2063` (24 lines archived)

```text
Each neighbour gives t x (q - mid), which is perpendicular to
the bond and to the plane through it and that neighbour. They are
summed to average out of a noisy environment - but the sign of
each term depends on WHICH SIDE the neighbour is on, so a
symmetrically substituted centre (the commonest kind: a trigonal
carbon with two neighbours either side) cancels to nothing and
the rule falls through to its fallback, leaving the section
rolled arbitrarily. So each term is flipped to agree with the
first before adding: a plane has a normal, not a signed normal.
Each neighbour gives t x (q - mid), which names a PLANE through
the bond - a direction with no sign to it. Averaging such things
by flipping each term to agree with the running total works until
a term lands square across that total: the sign is then decided
by whichever way the rounding fell, and at a tetrahedral centre,
where the remaining neighbours sit symmetrically about the bond,
that is exactly what happens. The inputs are ROTATED coordinates,
so it fell differently at different viewing angles and the roll
jumped between two answers 60 degrees apart - the boxes spun and
flickered as the structure turned.

Undirected directions are averaged by DOUBLING THE ANGLE, where
a direction and its opposite land on the same place and there is
no sign to get wrong. The basis it is measured in cancels out of
the answer, so any perpendicular pair will do.
```

### geom-sticks-l2219-the-four-corners-at-each-end
Source: `src/cartoon/geom_sticks.js:2219-2238` (20 lines archived)

```text
The four corners at each end: the mitred quad where a junction
solved one, otherwise the plain square section.
ONE SECTION FRAME PER END, not one per bond. A mitred end is
rolled onto its own junction's plane, and a bond running between
two junctions in different planes has to TWIST from one to the
other along its length - the ruled side faces do exactly that.
The half turn is a symmetry of a square, so the far end's sign is
flipped where that turns it the shorter way, keeping the twist
under 90 degrees; past that a square prism starts to pinch. That
flip relabels the corners by two places, so a mitred quad already
written in the other sign is rotated to match rather than being
rebuilt.
AN UNPINNED END TAKES THE OTHER END'S ROLL. Only a junction or a
sweep fixes a section; an end with neither is free to sit any way
round, and the value the roll rule produced there is arbitrary.
Keeping it anyway is twist for nothing: the bond turns from that
arbitrary roll to whatever the pinned end needs. A terminal bond
off a junction is the common case - measured on an ILE with its
sp3 centre mitred, CA-CB turned 28 degrees and CB-CG2 24, both
with a free far end that could simply have matched.
```

### geom-sticks-l2275-only-a-side-chain-s-sticks-c
Source: `src/cartoon/geom_sticks.js:2275-2290` (16 lines archived)

```text
🔴 ONLY A SIDE CHAIN'S STICKS CARRY STATIONS, BECAUSE ONLY THEY ARE
IN A PART THE TABLE CAN COVER. The mesh is ribbon, then side chains,
then `other` - ligands, base plates, contacts - and the station
table describes a PREFIX of it. A ligand's sticks are four-sided
like a side chain's, so they were stationed and counted by the
table, which then described more faces than the prefix holds and
was REFUSED outright: `the station table describes 4298 faces and
the mesh holds 4150`.

What that cost is the whole trajectory fast path for any structure
with a ligand in it - measured as every frame rebuilding on 3PTB,
4HHB and a 41-model diffusion trajectory with a bound peptide. The
limitation was known and written down here; this is the fix.

The ligand's sticks are rebuilt by refreshSticksFrom like the rest
of `other`, which is where they were being drawn from anyway.
```

### geom-sticks-l2325-orientation-against-the-eye
Source: `src/cartoon/geom_sticks.js:2325-2343` (19 lines archived)

```text
Orientation against the EYE RAY, taken once at the bond's middle
- the same quantity the ribbon uses, for the same reason: under
perspective the rays diverge, so a face near the edge of the
canvas can look at the eye while its normal's raw z is negative.

IN VIEW SPACE, WHERE THE NORMALS LIVE. The camera sits at
(0, 0, fl) in Angstroms, so the ray from a point to the eye is
simply (-x, -y, fl - z) there. Feeding the PROJECTED point in
instead mixes spaces: screen x and y carry the canvas-centre
offset and the pixel scale while z stays in Angstroms, so the
centre offset dominates and the "eye ray" points off sideways.
Faces that plainly face the viewer then test as back-facing and
are culled - whole sides of a stick go missing, but only under
perspective, because ortho never evaluates this branch.
ONE SUM, TWO DIVISORS. This mean and the solid's centre below
walked the same corners in two passes - and they are NOT the same
point: one divides by a literal 8 and the other by W.length, which
part company the moment a bond is a TUBE rather than a box. So the
sum is shared and the two divisions are not.
```

### geom-sticks-l2488-a-cap-is-interior-exactly-wh
Source: `src/cartoon/geom_sticks.js:2488-2528` (41 lines archived)

```text
A CAP IS INTERIOR EXACTLY WHEN ITS END WAS CUT. An interior
face has material on both sides, and painting one is a fault
no depth sort can repair: it is front-facing for exactly one
of the two solids that share it, and that one paints it over
its neighbour. From behind a bend it read as a panel laid
across the joint.

An end is cut in exactly two situations, and both put solid
on the far side:
  MERGED SEAM  - the neighbouring box holds the identical
                 polygon, so the two are face to face;
  MITRED JOINT - the cut quad is the side wall of the little
                 prism in the middle, which is solid and is
                 filled top and bottom.
Checked rather than assumed: with the cut quads dropped, the
remaining faces use every edge exactly twice - a closed
surface - for 3-way and 4-way junctions alike, so nothing can
show through. See tests/junction_math.py.

An end that is FREE, or that merely OVERLAPS its neighbours
(a tetrahedral centre, where there is no shared plane and so
no prism), is never cut, and its cap is boundary. Suppressing
those by degree alone opened real holes - 2.7% of a three-way
planar centre's area, 3.1% of a heme's.
A SIDE CHAIN'S CA END KEEPS ITS CAP ONLY IF THAT CAP LIES IN
THE RIBBON. Cut into the surface plane it IS the square lying
on the backbone, and drawing it is what closes the box - drop
it and you see in through the end. Where the cut declined -
the bond running too nearly along the surface to solve - the
cap is back to being perpendicular to the stick, a lid at the
wrong angle over the join, and is buried instead, exactly
like the internal joints the same flag already covers.
WHICH END this cap belongs to: ax 2 is the pair of end
sections, and its sign says which.
...AND ONLY ON THE RUN'S OWN OUTER ENDS. A long bond is cut
into pieces, and every piece reads the same bond record - so
each of them thought its end sections were the ones meeting
the ribbon. The interior ones are buried and never painted,
so it did not show as a wrong face, but it did suppress their
ink and mark them as bases. A contact makes it easy to hit:
it is the one bond long enough to be cut routinely.
```

### geom-sticks-l2659-a-silhouette-edge-lies-on-th
Source: `src/cartoon/geom_sticks.js:2659-2673` (15 lines archived)

```text
A SILHOUETTE EDGE LIES ON THE OUTLINE. That is what the word
means, and for a convex box with flat faces the front/back
test below delivers it. A junction solved out of plane does
not give a box like that: its section is rolled onto the
junction's plane at one end and carried at the other, so the
side faces are RULED and the test can pass for an edge that
sits well inside the shape. Drawn, it is a line ruled across
the face - the exact fault this whole construction exists to
avoid. Measured on a 3-legged centre lifted out of plane, it
reached 12 px inside at 25 degrees of pyramidalisation.

So the rule is checked against the outline itself: the hull
of the box's own eight projected corners. An edge both of
whose ends lie clearly inside it is not a silhouette, whatever
the face test says.
```

### geom-sticks-l2733-break-the-bond-up-to-give-th
Source: `src/cartoon/geom_sticks.js:2733-2753` (21 lines archived)

```text
BREAK THE BOND UP TO GIVE THE TWIST SOMEWHERE TO GO. The two ends
of a bond can be pinned by different things - a junction's plane
at one, a sweep's carried frame at the other - and where those
disagree the section has to turn on the way across. Over a single
box that turn happens all at once, and the stick reads as wrung.
Split into enough pieces and the same total turn is shared out:
each piece carries the SAME shape, only less of the rotation, and
consecutive pieces hold the identical section polygon between
them so no seam can open.

The count comes from the turn itself, so a straight bond stays a
single box and pays nothing. Only the interior sections are new
geometry; the two ends are exactly what they were, mitre or
sweep or square.
THE SECTION. Four corners is a square box; more is a tube, and
the ring is the SAME shape the square is - u is the thickness
axis and v the width, so a tube with unequal half-sizes is an
ellipse, and it rolls onto the ribbon and cuts into its plane
through exactly the code the square does. The 4-point case keeps
its own corner list so a ligand stick is unchanged: a generated
ring of 4 would be the same square rotated 45 degrees.
```

### geom-sticks-l2767-a-square-that-lies-on-the-ba
Source: `src/cartoon/geom_sticks.js:2767-2782` (16 lines archived)

```text
A SQUARE THAT LIES ON THE BACKBONE.

A stick's end section is perpendicular to the STICK. Where it
meets the ribbon that is the wrong plane: unless the side chain
happens to leave exactly along the face normal, a perpendicular
cap cuts down through the surface on one side and lifts off it on
the other, and no amount of placing or rolling the box makes that
edge sit flat. What lies flat on the ribbon is a section in the
RIBBON's plane, so the four corners are slid along the bond until
they reach it - an oblique cut, the same thing a mitred junction
does to a leg, and the answer to "how would you draw a square
that lays on the backbone".

Declines only when the bond runs exactly ALONG the surface, where
it never meets the plane and the slide is unbounded. There is no
angle cutoff above that - see SC_FLUSH_EPS.
```

### geom-sticks-l2832-how-many-pieces-one-bond-is
Source: `src/cartoon/geom_sticks.js:2832-2861` (30 lines archived)

```text
🔴 HOW MANY PIECES ONE BOND IS CUT INTO IS A QUESTION ABOUT THE
BOND GRAPH, NOT ABOUT THIS FRAME. It used to be cut until no piece
twisted more than MAX_SEG_TWIST - and the twist is the rotation of
the section frame between the two ends, which every frame of a
trajectory moves. So a side chain turning a little further asked for
another piece, that piece is stations and faces, and the station fast
path refused the step: 20 of 24 steps of a 25-frame fold rebuilt with
"the station mapping moved", with the ribbon itself rock steady.

Both halves of the old rule are still here where they are constant:
a CONTACT raises K by its own pitch over its length, and a
two-coloured bond takes an even K so a piece boundary lands at the
middle. What has gone is the term measured from the drawn frame.

🔴 WHAT IT COSTS is the case that rule was written for: a bond
carrying real twist now spans it in one ruled piece, whose two
triangles fold. That was measured before it was accepted - at 4
degrees per segment against the shipped 18, over a full rotation of
this fold with every side chain shown, 16 of 18 angles are pixel
IDENTICAL and the two that differ do so by 227 and 51 pixels. The
twist rule was paying for itself on 15 bonds of 791 (its own note),
and it was costing every trajectory its fast path.

What that rule knew, kept because it is still true of the geometry:
twist is the rotation of the section frame between a bond's two ends,
so a SHORT bond can carry all of it and a length gate (`bl > 3.0`)
refused all fifteen of 3PTB's twisted bonds, the worst 2.72 A turning
59 degrees. And a CONTACT twists not at all while crossing the whole
structure, so its pitch (`bd.segA`) raises K by LENGTH - which is why
that term survives here and the twist one does not.
```

### paint2d-l328-round-shading-for-anything-s
Source: `src/cartoon/paint2d.js:328-346` (19 lines archived)

```text
ROUND SHADING FOR ANYTHING STROKED AS A CYLINDER: the backbone
tube, and now ligand bonds too. A run of nested strokes, each
narrower than the last and pushed further toward the light, reads as
a round section - no gradients, so it survives the SVG export the way
a gradient fill would not.

Factored out of the tube branch rather than reimplemented: the
fiddly parts (per-point normals signed toward the light, and the
longitudinal extension that stops a narrow band being erased at a
joint by the next primitive's full-width band) are exactly as
necessary for a bond meeting another bond as for two tube pieces.

`ext` carries one extension point beyond each end where the caller
has them, for a true central difference at the ends.
`gain` scales how far the modelling goes, in tone AND in how much of
the section the lit core covers. The tube uses the full amount; a
ligand uses a fraction of it, because a stick that models as hard as
the backbone stops reading as a small thing in front of a big one and
starts competing with the structure it sits in.
```

### paint2d-l570-fill-one-sub-quad-splitting
Source: `src/cartoon/paint2d.js:570-593` (24 lines archived)

```text
fill one sub-quad, splitting BOW-TIES (twisted quads whose
outline self-intersects fill only two opposing triangles;
the uncovered pair flashes against the lighting)
Goes through painter.quad() - see the backend seam above.
fillStyle/strokeStyle are read off ctx so the many call sites
that set them before calling keep working unchanged.
The seam stroke stays: removing it measured only ~7% and
reintroduces the antialiasing seams it exists to hide.
ONE path, always. A twisted quad projects to a BOW-TIE, and
the nonzero winding rule already fills it correctly: each
lobe winds +-1 so both paint, while the two remaining
triangles of the hull wind 0 and stay empty - which is
right, because no ruling of the surface between (a0,b0) and
(a1,b1) ever sweeps them.

This used to special-case the bow-tie and emit all four
triangles of the four corners. That covers the whole convex
hull - measured 100% MORE area than the surface actually
occupies - and the surplus paints over whatever neighbouring
face lies behind it. Which quads were classified as bow-ties
changed with the view, so faces appeared and vanished as the
structure turned. It showed only with smooth shading on,
because cel faces go through pathStrip (a single closed path,
already nonzero-filled) and never reached this code.
```

### paint2d-l598-side-strips-per-sub-quad-wit
Source: `src/cartoon/paint2d.js:598-623` (26 lines archived)

```text
SIDE strips per sub-quad with the same twist handling:
the thin thickness bands twist at every flank, and the
whole-piece path left bow-tie holes that flickered
LOOP ROUNDNESS. A loop is a slab of SQUARE section, and what
makes it read as square is not its silhouette - at loop width
that is 2-3 px - but its SHADING: four surfaces, four flat
tones, meeting at hard steps. A cylinder is the same lighting
sampled continuously around the section, so interpolating
toward "round" means giving the thickness bands the same
directional model the broad faces already use, evaluated on
the band's own outward direction (+-n instead of +-b).
At 0 the bands keep the constant neutral value they were
purged down to; at 1 all four surfaces are lit consistently
and the section reads as a tube.

Reusing faceLum rather than raw diffuse matters: it carries
the grazing/dive convergence to LUM_NEUTRAL, which is what
stops edge bands flashing when overlapping pieces swap paint
order - the reason side shading was removed in the first
place.
Applies to EVERY element, not just loops. The thickness band
is the same surface whether it edges a loop, a helix or a
sheet, and lighting it consistently is what stops an element's
edge reading as a flat facet against its own face. Restricting
it to loops left helix and sheet edges shaded by a constant,
which is the discontinuity it exists to remove.
```

### paint2d-l640-cel-shading-same-as-paintfa
Source: `src/cartoon/paint2d.js:640-656` (17 lines archived)

```text
CEL SHADING, same as paintFace above. This branch was
MISSING, so with smooth off the broad faces went flat
and the thickness bands kept their per-station gradient
- one surface of every loop still airbrushed while the
rest of the drawing was banded. The constant sideLumAt
below is why it went unnoticed: it reads as though the
sides were already flat, but BOTH call sites pass a
non-zero `outward`, so that constant is never the value
actually used.

Piece means of the band's OWN outward direction (+-n),
exactly as paintFace means over +-b. The quantization
range is paintFace's with the inner-shadow term at
zero, which is what it collapses to here (k = 0), so a
side band lands on the SAME level ladder as the faces
it meets - a band off the faces' ladder puts a visible
step along an edge that should be continuous.
```

### paint2d-l746-an-arrowhead-s-side-strips-a
Source: `src/cartoon/paint2d.js:746-761` (16 lines archived)

```text
🔴 AN ARROWHEAD'S SIDE STRIPS ARE CULLED QUAD BY QUAD.
oN describes a strip as a whole, which is right for a
plain slab whose two sides are parallel to n. A head is
not one: a barb's outer edge slants, so its outward is
part n and part tangent, and the BACK EDGE - the quad
between two stations at the same point with different
widths - faces along the tangent alone. Culled by oN a
whole strip went, and with it the white card edge of a
barb or half of the back edge: reported from three
angles as faces missing from the arrow, drawn as an
outline with nothing inside it.

After projection a quad's WINDING is its facing, with no
normal needed, and it is per sub-quad - so the near edge
is kept and the far one dropped, which is what the strip
cull was for. Only arrow pieces pay for it.
```

### paint2d-l859-fills-all-six-surfaces-of-t
Source: `src/cartoon/paint2d.js:859-880` (22 lines archived)

```text
Fills: all six surfaces of the slab are painted in one
depth-sorted pass at the end of this branch (see "SURFACE
ORDER WITHIN THE PIECE"), so the nearest of them - face,
thickness band, or cap - is the one painted last. Face
colours ramp smoothly with the piece's mean orientation so
grazing pieces converge to one mid-tone instead of flipping
bright/dark.
BACKFACE CULLING: the piece is a closed slab, so any
surface whose outward direction points away from the viewer
across the WHOLE piece is covered by the piece's own front
surfaces and can never be seen. Skipping it removes exactly
the paint that flashes when the depth order of overlapping
pieces swaps during rotation. Mixed/grazing surfaces still
draw (they carry the silhouette); the margin keeps a
surface alive until it is clearly turned away.
0.12, not hairline: culling assumes the front faces
cover a culled face's projection exactly, but the strips
are POLYLINES - at extreme grazing the discretized front
strips undercover by a sliver and the culled thickness
face shows as a white gap along the rim. Keep any surface
alive until it is clearly turned away; a nearly-edge-on
extra face is sub-pixel overdraw at the side tone.
```

### paint2d-l929-arrowhead-faces-are-culled-l
Source: `src/cartoon/paint2d.js:929-950` (22 lines archived)

```text
🔴 ARROWHEAD FACES ARE CULLED LIKE ANY OTHER FACE NOW, and the
special case that used to force them is gone. It read `if
(g.arrow) { showTop = true; showBot = true; }`, on the reasoning
that the barb step rode in the TOP/BOTTOM strips and was culled
by oB, which says nothing about a face whose normal is the
tangent. The reasoning was half right: the step's normal IS the
tangent - but it rides in the SIDE strips, and those top/bottom
quads are collinear, with no area to force. What the override did
do was draw the arrow's BACK-facing broad face as well, and at
orientations where the piece paints after the step, that face
covered the step's wall: measured on 6MRR 34-37 seen from behind
and below, the white back edge of the head came out as a teal
sliver, 1,320 px off the GPU's picture against 281 without the
override. The step is reached through the side strips now, by
the winding cull in paintSide, so nothing is left for the
override to rescue.
Terminal cross-section rim: the ORIGINAL piece-attached
understroke, drawn just before this piece's fills. Under
the fills it yields to everything painted later (loops at
the junction included), which reads correctly at element
ends - the depth-sorted thin-rim experiment either crossed
the junction loop (up-bias) or hollowed out (down-bias).
```

### paint2d-l994-interior-cap-when-the-chain
Source: `src/cartoon/paint2d.js:994-1008` (15 lines archived)

```text
INTERIOR CAP: when the chain tangent points nearly at (or
away from) the viewer, all four strips project edge-on -
they degenerate to the OUTLINE of the cross-section
rectangle and its interior goes unpainted (the missing
face inside a winding seen down the tube). Fill the
cross-section explicitly in that regime; where the strips
still have area, every sorted strip below paints after and
covers it (this is the one fill that is deliberately NOT
depth-sorted - it is a backstop for a hole, not a surface).
0.85, not 0.6: the interior cap only needs to cover the
degenerate-projection hole near a TRUE dive (|oT| ~ 1).
Switching on at 0.6 painted neutral-toned patches all
along the flanks, phase-locked per winding - the "brighter
regions between residue boundaries" (measured: bright
bumps repeating at exactly the winding pitch).
```

### paint2d-l1116-cel-shading-cartoonsmooth-o
Source: `src/cartoon/paint2d.js:1116-1143` (28 lines archived)

```text
CEL SHADING (cartoonSmooth off): one flat tone per face
per piece, filled as a SINGLE strip path. The smooth path
below varies tone per sub-quad (and per station within it),
which is physically right but reads as an airbrushed render
rather than a cartoon. Flat tone is the whole point of the
cartoon look, so this is not a quality reduction - it is a
different target.
Uses the piece MEANS, so the tone still steps between
pieces (that is the cel banding), and pathStrip rather than
per-sub-quad quads because equal-toned neighbouring quads
still leave antialiasing seams that let the face underneath
show through as thin lines.
CEL LEVELS: flat-per-piece was not flat enough on its own.
Pieces are quarter-cut AND cut at every orientation fold,
so a 30-residue helix carries ~120 of them; one mean tone
each still stepped ~165 distinct colours down the ribbon,
which is visually a gradient however it is computed.
Quantizing tone and lum to a few levels collapses that to a
handful of bands per colour - the actual cartoon look.
Face tone painted PER SUB-QUAD, each with a two-stop
gradient whose endpoint tones come from the SHARED
stations: the tone field is then continuous across every
sub-quad AND piece boundary by construction. A single
per-piece gradient runs along the piece's chord axis, and
neighbouring pieces' axes twist ~25 deg apart - their
gradients disagreed along the slanted cross-section cut,
which parked a visible tone edge on the cut that jumped a
quarter-piece at a time under rotation.
```

### paint2d-l1147-two-tone-ribbon-a-palette-m
Source: `src/cartoon/paint2d.js:1147-1168` (22 lines archived)

```text
TWO-TONE RIBBON: a palette may give an SS class a second
colour for the ribbon's INNER face, so a helix reads dark
on the outside of the spiral and pale on the inside the
way Richardson hand-coloured them. Only in ss colouring -
by chain or b-factor the ribbon is one colour by
definition and a second hue would be a lie.
Selected by CONCAVITY, not by isTop: which of Lp/Rp and
Lm/Rm is the physical outside of the spiral depends on how
the local frame came out for this piece, so keying off the
top/bottom label put the dark face inward on some helices
and outward on others. `inner` is the same frame-
independent term faceLum uses to shade the concave face,
which is why the shading was already right when the colour
was not. On 1TIM the two rules disagree on 55% of helix
pieces, which is what made the pale face land inside on
some helices and outside on others.
NOTE for anyone giving a palette an explicit inner
colour per SS class - which one of them used to have: a
helix curves hard enough for this call to be decisive
(|kAvg| median 0.87, nothing below 0.02), but flat strands
sit AT zero half the time, so an inner colour on E would
pick a side from sign noise and flicker under rotation.
```

### paint2d-l1325-surface-order-within-the-pie
Source: `src/cartoon/paint2d.js:1325-1352` (28 lines archived)

```text
SURFACE ORDER WITHIN THE PIECE: the slab is a closed body,
so its own surfaces paint back-to-front by how much each
outward direction points at the eye. oN/oB/oT are all unit
dot products against the SAME eye ray (evalSlab), so the
six keys below are directly comparable: top +bAvg, bottom
-bAvg, left +nAvg, right -nAvg, start cap -oT[0], end cap
+oT[last]. Ascending order = most-turned-away first.

This used to be positional: both side bands, then the caps,
then the two faces ordered by bAvg alone. That hard-codes
"a wide face is always nearer than a thickness band", which
is false for a large part of every helix winding (the
ribbon twists ~100 deg per residue, so |oN| > |oB| often).
A convex body's visible faces tile without overlap, so the
order would not matter if the projection were exact - but
three things make neighbouring surfaces overlap for real:
CULL_EPS deliberately keeps turned-away surfaces drawing,
fillQuadSafe strokes each sub-quad at lineWidth 1 (so every
strip is dilated ~0.5px past its polygon), and a twisted
slab is a saddle, not convex. The last painter wins in that
overlap band, so a fixed order let the wide face eat ~1px
of the thickness band along its whole length whenever the
band was actually in front.

Sign-fold cutting (see cutSet above) splits pieces wherever
oN or oB changes sign, so within one piece each key holds a
constant sign and the per-piece mean is an honest key, not
an average over a fold.
```

### paint2d-l1407-butt-caps-for-the-banded-pat
Source: `src/cartoon/paint2d.js:1407-1426` (20 lines archived)

```text
BUTT caps for the banded path. Round caps extend half a
line width PAST each endpoint, so the next tube's
full-width shadow band reached backwards over the previous
tube's highlight and chopped the stripe into dashes at
every residue - the depth sort draws the two tubes at
different times, so the overlap is not self-covering the
way a single-tone stroke was. Butt caps abut exactly at the
shared knot instead. (The single-stroke fallback below
keeps round caps: one tone per tube means overlap is
invisible there, and free run-ends want the rounding.)
CYLINDER SHADING. A tube is radially symmetric, so its
cross-section shading is fully determined by the light's
component PERPENDICULAR to the tube on screen - no surface
normals needed in the primitive (it carries none). Paint
the full width at the shadow tone, then progressively
narrower strokes offset toward the light at brighter
tones: nested bands across the tube, which is the standard
comic treatment and reuses the same cel levels the ribbon
faces use. Falls back to the old flat stroke when the light
is off or the tube is too thin for bands to resolve.
```

### paint2d-l1582-occluder-grid-pitch-sized-f
Source: `src/cartoon/paint2d.js:1582-1622` (41 lines archived)

```text
Occluder grid pitch, sized from the occluder COUNT rather than
fixed. A fixed pitch cannot win at both ends: coarse cells pile
unrelated occluders into every list (measured 4284 per cell and
99.85% bounding-box rejects at 10000 residues, which is what made
the ink pass scale ~n^1.8), while a fixed fine pitch pays for a
huge mostly-empty grid on small inputs. Target a few occluders
per cell and let density pick the pitch.
OCCLUSION BACKEND. 'grid' (default) is the exact analytic test.
'zbuf' rasterises every occluder into a depth buffer once, making
a visibility query a single array lookup. Opt in with
renderer._inkMode = 'zbuf'.

The zbuf path is much faster at what it does: the grid path
spends most of a large frame in the query loop - measured at
10000 residues, 515 ms of 1093 ms, doing 68.5 M occluder scans
for 271 k queries, i.e. 253 scans per query, and that ratio GROWS
with n (29 -> 79 -> 76 -> 150 -> 253 across 500..10000). The
adaptive cell pitch does not fix it: cells are sorted far-to-near
and the loop breaks at the first occluder that is not nearer, but
in a dense structure most surfaces genuinely ARE nearer, so the
break never fires and every query walks its whole list.
Rasterising is linear in covered pixels instead. Ink output stays
vector either way (SVG-safe) - only the visibility TEST changes.

It is NOT the default because of where the win lands. Measured:
  - ink pass 3-5x faster (ribosome 356 -> 143 ms), but the ink
    pass is only ~28% of a real frame, so end to end it is 1.20x
    on 4UG0 and 1.2x on the nucleic set. The 1.8x on synthetic
    10000-residue chains is not representative - those render as
    sub-pixel-thin ribbons where ink dominates.
  - a depth buffer answers at pixel resolution where the analytic
    test answers exactly at the query point, so ~5-12% of drawn
    pixels differ and outline segments flip 2x as often between
    nearly identical views (churn 3.9 vs 1.9 per 1000 segments
    per 0.02 deg). That is visible as flickering outlines.
  - the speedup lands on every frame now that there is no
    gesture downgrade, but so does the flicker, and a wrong
    outline is more noticeable than a slower one.
Slope bias and sample filtering were both tuned against this
(see BIAS_K and hiddenZBilinear); neither closes the gap, because
the error is quantisation, not bias or noise.
```

### paint2d-l2343-one-composite-pass-over-the
Source: `src/cartoon/paint2d.js:2343-2360` (18 lines archived)

```text
--- COLOURED-PENCIL GRAIN -----------------------------------------
One composite pass over the finished frame, not a change to how any
surface is painted. That is the whole reason it is affordable: the
per-quad path is untouched, so this costs one fillRect regardless of
structure size.

Multiply blending is what makes it read as pencil rather than as
dirt on the lens - it darkens where the tooth of the paper catches
pigment and leaves the highlights alone, which is how a pencil
actually lays down colour. The tile is generated once and cached; it
is deliberately low-contrast, because grain that is legible as
individual dots looks like noise rather than paper.

RASTER ONLY. SVG export runs this same function through
SimpleCanvas2SVG, which has no pattern or composite support, so the
guard below skips the pass entirely and exports come out as clean
flat colour. That is a deliberate, graceful degradation rather than a
broken export - an SVG equivalent would need a filter primitive.
```

### paint2d-l2396-the-grain-does-not-zoom-the
Source: `src/cartoon/paint2d.js:2396-2419` (24 lines archived)

```text
THE GRAIN DOES NOT ZOOM. The paper is the MEDIUM, not
part of the subject: a drawing is made on one sheet at
one tooth, and moving closer to it does not coarsen the
tooth. So the tile is pinned to the canvas and stays
fine at every zoom.

It used to scale with the view, on the argument that a
fixed speckle over a shrinking drawing reads as the
noise coarsening rather than the drawing shrinking.
That is true of the zoomed-OUT end and wrong at the
other: following the zoom up multiplied the tile by as
much as 3, and grain that coarse stops being paper and
becomes a visible texture laid over the picture, which
is the more damaging of the two. It also meant the same
structure never looked like the same sheet twice.

GRAIN_SCALE shrinks the whole texture, all three
octaves together. Done here rather than by raising the
octave grid counts because the finest octave already
sits near one cell per 1.3 px on a 128 px tile - push
that further and it degenerates into the per-pixel
film static the octave construction exists to avoid.
Minifying a texture is filtered by the browser, so it
softens rather than aliases.
```

### paint2d-l2527-what-a-full-quality-frame-co
Source: `src/cartoon/paint2d.js:2527-2565` (39 lines archived)

```text
WHAT A FULL-QUALITY FRAME COSTS, which is what the gesture degrade
decides on. Recorded ONLY when the ink actually ran: measuring every
frame would feed the decision its own result - drop the ink, the
frame gets fast, the ink comes straight back - and the outline would
flicker on and off through the drag.
A frame that REBUILT the caches is not a sample of what a gesture
frame costs. Secondary structure, pairing and sheet frames are keyed
on secKey, which a drag never changes, so that work happens once and
then never again for the whole gesture - but it lands in the same
timer. Measured at 900px, Richardson, ink on:
    1TIM (494 residues)  cold 46.0, 49.6, 38.3, 30.1, 23.1 ms
                         warm 11.2 ms median
    3A3A ( 86 residues)  cold 22.7 ms   warm  3.5 ms
A five-frame history cannot absorb this on its own, by either
estimator: the cold frames arrive CONSECUTIVELY, so right after any
cache invalidation EVERY sample in the window is cold - a median of
38 ms, and a minimum still of 23. Hence the exclusion here rather
than a cleverer average. A drag started at that moment dropped the
outline on a 494-residue protein, and - because nothing is recorded
while the ink is off - stayed degraded for the entire gesture. A
drag started a second later read 11 ms and behaved perfectly. That
is the whole of the
reported "sometimes fine, sometimes not": the decision was reading the
cost of building the structure, not the cost of drawing it.
THE HISTORY BELONGS TO A STRUCTURE. It used to persist across loads,
so opening a ribosome and then a small protein left the small one
carrying the ribosome's 260 ms samples, and spent its first drags
degraded for no reason. (The minimum recovers from a stale history
in ONE cheap sample where the median needed three - but only once
such a sample is taken, and while the outline is off none is.)
Keyed on the object rather than on
secKey, which also changes per FRAME: a trajectory step is the same
structure at the same cost, and resetting there would mean the history
never fills during playback.
...AND TO THE CANVAS, because cost is per pixel as much as per
structure. Measured: keeping the key on the object alone, a resize
from 900 to 1400 px - 2.4x the pixels - left the 900 px samples and
their median in place to decide 1400 px frames. Rounded to 100 px so
a drag on a resize handle does not clear the history every frame.
```

### paint2d-l2583-the-minimum-of-the-last-five
Source: `src/cartoon/paint2d.js:2583-2615` (33 lines archived)

```text
THE MINIMUM OF THE LAST FIVE, not the last one and not their
median. A single frame is a bad estimate - the first render
after any change pays JIT and cache costs (measured 52 and 60 ms
on a structure that settles at 16), and a GC can land anywhere.

The min rather than the median because EVERY SOURCE OF NOISE HERE
IS ONE-SIDED. JIT, a cold cache, a GC pause, another tab getting
the CPU - all of them only ever make a frame slower; nothing
makes one faster than the work it does. So the cheapest of the
last five IS the cost of the frame, and the dearer ones are that
cost plus an accident. The median only helps against noise that
goes both ways, and against a RUN of consecutive cold frames -
which is exactly how warm-up arrives - its median is cold too.
Measured, six 5-frame drags on 1UBQ with nothing else changing:
the median read 27.7 ms on the first and 6.1 on the second, so
the first drag dropped the outline and the rest kept it. That is
the whole of the reported "same structure, sometimes slow".

It biases LOW, which is the safe direction: an underestimate
keeps the outline on for a frame or two more and is corrected by
the next sample, while an overestimate drops it for the whole
gesture and - with no inked frame left to measure - cannot be.

BOTH KINDS OF FRAME ARE TIMED, into their own histories. Timing
only the inked ones was a one-way door: the moment the outline
came off, the estimate froze at whatever had just been measured -
and what had just been measured was the warm-up, since the drag's
first inked frames are its most expensive. On 1TIM those first
frames cost 27 ms against a 25 ms budget while frame 30 of the
same drag cost 9, so the estimate latched 3x high and the outline
stayed off for a gesture that could easily have carried it.
Timing the bare frames too means the estimate keeps tracking while
degraded and the outline can come back.
```

### paint2d-l2628-what-the-ink-costs-as-a-mul
Source: `src/cartoon/paint2d.js:2628-2646` (19 lines archived)

```text
What the ink COSTS, as a multiplier on a bare frame. Measured at
900px: 1BNA 2.6x, 3A3A 2.3x, 1TIM 1.6x - it falls as the structure
grows, because the fills grow faster than the silhouette does.
Taken from this structure's own two histories once both are real,
so it needs no constant.
Updated ONLY on a frame where the ink actually ran, so the two
sides of the ratio are contemporaneous. Recomputing it every frame
was circular and did nothing: while degraded the inked estimate
is frozen, so bare x (frozenInked / bare) is just frozenInked
again.
CLAMPED AT 1, because a frame that also draws the ink cannot
be cheaper than the same frame without it. Measured on one
structure across six drags the raw quotient read 4.26, 0.94,
1.12, 0.94, 0.97 and 0.77 - the two sides are measured at
different moments, so a warm bare frame divided into a
cold inked one, or the reverse, gives a number the geometry
forbids. Below 1 it made the degraded estimate cheaper than the
bare frame it is built from, which brings the outline back and
the next cold frame takes it away again: the flip-flop.
```

### paintgl-l113-and-the-size-cap-is-what
Source: `src/cartoon/paintgl.js:113-130` (18 lines archived)

```text
...AND THE SIZE CAP IS WHAT DECIDES IT, NOT THE OBJECT COUNT.

This used to read "buys nothing at all for a viewer with one object in it,
which has no eye to switch", and was switched on only past two objects. The
eye is not the only thing that comes back to a picture already built: side
chains, the backbone, bases, contacts, arrows, detail - every one of those
alternates, and every alternation is a signature this slot already holds.
Measured on 1UBQ, one object, seven toggles:

    as shipped   1 1 1 1 1 1 1     seven rebuilds
    kept         1 0 0 0 1 0 0     two

The memory argument was real and is handled by MESH_KEEP_MAX_BYTES on its
own: `hold` below refuses anything over 16 MB, captureMesh returns null
without lastFill, so a ribosome's 45-67 MB was never held whatever this flag
said. The object count was a second gate on the same risk that also cost the
commonest page there is - one structure in a notebook cell - a full rebuild
on every toggle.
```

### paintgl-l950-the-capture-the-station-path
Source: `src/cartoon/paintgl.js:950-968` (19 lines archived)

```text
🔴 THE CAPTURE THE STATION PATH ALREADY PAID FOR, kept for the rebuild that
may follow it.

A step that tries the fast path and is declined captured the frame to find
that out - stationMeshNow runs captureFrom to get the prims the mapping is
compared from - and the rebuild below then captured the SAME frame again.
Measured on _traj_1tim.pdb with the pin off: 59 captures over 29 steps,
against 29 when the pin makes every step take the path.

A capture is the most expensive thing in a step (7.88 ms of a 12.36 ms step
unpinned, because without the pin it re-derives the segment list and the
secondary structure inside), so paying for two is most of the difference
between a declining step and a taken one.

Held only between those two points and cleared at the top of every frame, so
it can never describe a frame that is over. The prims are the largest thing
a build allocates - 541 MB on a 135,780-position assembly - which is why the
fast path drops this the moment it succeeds rather than holding it for the
life of the frame.
```

### paintgl-l970-and-the-automatic-table-give
Source: `src/cartoon/paintgl.js:970-1000` (31 lines archived)

```text
🔴 AND THE AUTOMATIC TABLE GIVES UP WHERE IT NEVER PAYS.

A trajectory gets the station table without asking, which is worth 1.3x-1.9x
where the mapping sometimes holds. Where it never holds it is pure cost: the
table is built on every rebuild and declined on every frame.

    _traj_1tim.pdb   494 positions   14 of 29 steps take it   1.28x
    _traj_unfold     128             23 of 29                 1.48x
    _traj_1ehz        76              7 of 7                  1.91x
    _traj_9fog.pdb  3348              0 of 14                 a wash
    _traj_syn5000.pdb 5000            0 of 19                 152 ms -> 166

The pattern is SIZE, and it is not a coincidence: the mapping holds only if
NO residue changes its secondary structure that step, and the chance of that
falls as the residue count rises. 1TIM changes 1.3 letters of 494 a step and
often changes none; 9FOG and syn5000 change some every time.

So the rule gives up on a structure the table has NEVER helped: twelve
declines with not one step taken. Once a single step has been taken it never
gives up again, whatever follows.

🔴 CONSECUTIVE DECLINES WAS THE FIRST RULE AND IT MISFIRED. Eight in a row
looked safe - 1TIM's longest run is two - until tests/station_unpinned.py
dropped from 23 of 29 steps to none: that file INVALIDATES between steps to
build a reference frame, and every invalidated rebuild counted as a strike.
Anything that invalidates does: a colour mode, a slider, a resize. A rule
that a user's unrelated action can trip is the wrong rule, and "has this
ever paid" cannot be tripped by anything except the answer being no.

Only the AUTOMATIC table gives up - a slider that asked for it owns it,
and a decline is not their answer to reverse.
```

### paintgl-l1129-no-gpu-only-thickness-ribbo
Source: `src/cartoon/paintgl.js:1129-1162` (34 lines archived)

```text
NO GPU-ONLY THICKNESS. Ribbon asks for thickness 0 and this renderer used to
floor it at 0.3 A, because a zero-thickness piece has no outward direction and
every awkward case lived there: normals whose sign means nothing, shared edges
that are interior with nothing to test, coincident front and back faces.

Those are fixed properly now - a double-sided boundary edge is drawn on its
own flag, a degenerate face borrows its neighbour's normal - so the floor buys
nothing and costs the one thing that matters here: the two renderers were
drawing different geometry for the same setting. Kept as a knob for testing;
0 means the GPU builds exactly what the 2D pass builds.
Where a fully-outlined surface counts a corner as a crease. A slab's broad
face meets its side at 90 degrees; a ribbon bends a few degrees per station.
how near zero a cross product counts as an extreme-corner handoff
OFF, and the widening it controls is degenerate rather than merely too big.

`c = cross_z(eDir, r)` is a normal's component across the edge, and for a
rail both adjacent normals lie in the plane perpendicular to the chain. Seen
broadside - the ordinary way to look at a base plate - the BROAD face points
at the viewer, so its normal projects to nearly nothing on screen and
min(|c0|,|c1|) is tiny at ALL FOUR corners. The test then reads every corner
as a handoff and draws every rail, crease included. That is the inner line on
a plate, and it is why only plates showed it: in richardson a ribbon uses the
facing rule, so the plates are the only pieces this term reaches.

The sweep is still worth recording, because it says the widening was never
buying agreement anyway - it traded missing ink for extra ink almost 1:1 and
the TOTAL disagreement barely moved: 10504 / 10200 / 10122 / 10222 / 10438 /
10393 px at 0 / .05 / .10 / .15 / .20 / .35. So switching it off costs some
back-side outline and removes a line the reference never draws, which is the
right side of that trade.

A real handoff needs the corner projections at BOTH stations, which is what
the 2D has and an edge-at-a-time test does not. Overridable as
renderer.cartoonHandoff to try again.
```

### paintgl-l1168-0-05-a-and-the-outline-is-w
Source: `src/cartoon/paintgl.js:1168-1186` (19 lines archived)

```text
0.05 A, AND THE OUTLINE IS WHY. At exactly 0 a ribbon piece has no outward
direction, so it is carried as one double-sided face - and the silhouette
rule needs TWO faces to compare, so the edge table came out with no boundary
edges and no creases at all: 3,422 edges against 6,988, and a drawing with
almost no lines on it. Measured on 1TIM at the ribbon preset, dark pixels
against the 2D pass's 14,789:

  floor   dark    ink     mean abs difference from the 2D drawing
  0       1,049   0.92x   8.60      <- the outline is simply gone
  0.02    16,004  1.00x   2.98
  0.05    15,987  1.01x   3.32
  0.1     15,869  1.03x   4.43
  0.3     14,621  1.10x   9.79      <- now visibly thicker than flat

0.02 matches marginally better and 0.05 is the safer of the two: the
coincidence cull drops a piece to one face when its two surfaces land within
0.02 PROJECTED units, and the capture runs at the live zoom, so the thinner
floor is the one that falls back through the cull first when zoomed out -
and falling through it is exactly the no-outline case above.
```

### paintgl-l1222-where-the-outline-skirt-sits
Source: `src/cartoon/paintgl.js:1222-1253` (32 lines archived)

```text
WHERE THE OUTLINE SKIRT SITS IN DEPTH, as a fraction of the tube radius
toward the eye. It was a whole radius - as near as the tube ever gets, chosen
so a rim would never lose to its own fill - and that is too near: a rim then
punches through tubes that are in front of it, and along a shared boundary
the contest with the neighbour's bulge alternates pixel by pixel, which is
the rim "chopped into dashes" recorded in FSTUBE.

A QUARTER, AND THE REASON IS THE CROSSES AT THE JOINTS.

Two segments that meet SHARE a position, so their axes coincide there. A
skirt sitting uSkirtZ radii toward the eye therefore beats its neighbour's
fill wherever that neighbour's bulge is under uSkirtZ * r - a band just
inside the neighbour's silhouette, which prints as a dash across the joint,
and two of them meeting is the cross. The band closes as uSkirtZ goes to 0.

Measured on 1TIM at zoom 4, interior ink the 2D pass does not draw against
rim ink it does:

    uSkirtZ    crosses    missing rim
       0          209        3139
       0.25       210        2880
       0.5        270        2613
       1.0        511        2419

0.25 is at the cross floor - indistinguishable from 0 - while keeping some of
the rim that 0 gives up, so it dominates both ends. A blurred-ink comparison
against the 2D pass prefers 0.5 by 1-5%, and is ignored here on purpose: it
is dominated by the antialiasing fringe, which is not fixable at this price,
and it barely sees a thin interior line, which the eye goes straight to.

It costs nothing: one multiply in the fragment shader, no extra pass.
cartoonSkirtZ overrides it.
```

### paintgl-l1255-and-where-a-joint-cap-sit
Source: `src/cartoon/paintgl.js:1255-1271` (17 lines archived)

```text
...and where a JOINT cap sits, which is a different question. The disc is
centred on a position two tubes share, so it has to lose to BOTH of their
fills, and it has to lose to them everywhere except where the 2D pass's own
disc survives - outside the elbow, against the background.

At the joint's own axis (0) it still surfaces as a complete ring through
tubes it should be behind. Sunk two radii it does not, and it costs almost
nothing to sink it: measured against the 2D pass, extra ink against rim the
2D draws and this does not -

                caps off        capZ -2      capZ -1.4    capZ -1
    1TIM      206 / 4089     219 / 1401    326 / 1323   407 / 1294
    1UBQ       82 / 1819      93 /  806    124 /  754   176 /  754

- so -2 buys back two thirds of the missing rim for thirteen pixels of ink.
Going further only buries the rim again. cartoonCapZ overrides it, and
cartoonJointCaps = false turns the whole thing off.
```

### paintgl-l1658-six-vertices-from-four-corne
Source: `src/cartoon/paintgl.js:1658-1672` (15 lines archived)

```text
SIX VERTICES FROM FOUR CORNERS.

Every instanced quad here is two triangles over four corners, and each
pass synthesised the six vertices from gl_VertexID - which means the
vertex shader runs SIX times per quad, because two of the six carry
distinct gl_VertexID values for the same corner and nothing can tell the
GPU they are the same point.

Drawn through an index buffer, gl_VertexID is the index VALUE, so the two
repeats are the same vertex and the post-transform cache serves them. It
is four invocations per quad instead of six for one buffer of six bytes.
That is worth having because the cartoon draw is GEOMETRY-bound: measured
on 4UG0, shrinking the structure to a 144th of its screen area only takes
the surface pass from 11.07 ms to 8.15, so the floor is the million
vertex invocations and not the fragments.
```

### paintgl-l1791-the-view-is-one-accumulated
Source: `src/cartoon/paintgl.js:1791-1807` (17 lines archived)

```text
THE VIEW IS ONE ACCUMULATED MATRIX, not a pair of Euler angles - the same way
core/mol.js keeps `viewerState.rotation`. Yaw-and-pitch was fine for
stepping to a named angle in a measurement, and wrong the moment a person
dragged it: once pitched, a horizontal drag turns the model about the WORLD y
axis rather than about the screen's vertical, so the structure rolls under
the cursor and gimbal-locks looking down the axis.

glRotX and glRotY are byte for byte the app's rotationMatrixX and
rotationMatrixY, and the accumulation below is its update, so a drag here
feels like a drag there.

THE COPY STAYS, and it is named differently on purpose. This file is loaded ON
ITS OWN by four GPU tests, so it cannot reach into core/mol.js for two
three-line helpers - and sharing the app's NAMES made it the one file in the
tree whose wrapper was load-bearing for parsing: concatenated into a bundle,
`rotationMatrixX` was declared twice and the whole thing was a SyntaxError.
Six duplicated lines under their own names cost less than either fix.
```

### paintgl-l1830-zoom-is-a-view-parameter-so
Source: `src/cartoon/paintgl.js:1830-1863` (34 lines archived)

```text
ZOOM IS A VIEW PARAMETER, so it must not rebuild the mesh. Under an
orthographic camera zooming scales x and y and leaves depth ordering
untouched, which is exactly one multiplier on uScale in the shader - the
resident buffer is unaffected and a zoom costs the same as a rotation.

The MESH IS ALWAYS CAPTURED AT ZOOM 1 for that to hold: `capture` renders
through the 2D renderer to get its prims, and its `_viewScale` would
otherwise already carry the zoom, which the shader would then apply a second
time. `capturing` is the flag that keeps the two apart.
THE CAMERA. `ortho` is the app's 0..1 slider and the renderer's own test is
`persp = ortho < 1`, so anything below 1 is a perspective view - and the app
SHIPS at 0.5. The focal length is viewerState.focalLength.

Perspective was assumed to be out of reach here because the resident mesh is
recovered by inverting the projection. It is not: `project` returns
[x, y, z, pe] and carries z through UNCHANGED, so pe = fl / (fl - z) is
recoverable at every captured point and divides straight back out. What
perspective really changes is the VIEW VECTOR - (0,0,1) everywhere under
ortho, normalize(-x, -y, fl - z) per point otherwise - which is what oB, oT
and oN are dotted against. oLb and oLn use the fixed light and do not move.
FOCAL LENGTH IS WHERE THE ORTHO SLIDER'S CONTINUITY LIVES. The renderer's own
test is just `persp = ortho < 1` - a boolean - so the slider does nothing on
its own, and with a fixed focal length it reads as a two-position switch.
The app maps it (src/app/main.js):

  baseSize    = object.stdDev * 2.0            // stdDev is the RMS radius
  multiplier  = 1.5 + (20.0 - 1.5) * ortho     // 1.5 near, 20 far
  focalLength = baseSize * multiplier

So it scales with the structure - a ribosome and a hexapeptide get the same
apparent perspective at the same slider value - and approaches orthographic
as it rises. Reproduced here rather than approximated, because the reference
renderer is driven by the same number and any disagreement shows up as the
two projecting differently.
```

### paintgl-l1894-nothing-is-culled-while-capt
Source: `src/cartoon/paintgl.js:1894-1912` (19 lines archived)

```text
NOTHING IS CULLED WHILE CAPTURING. The 2D renderer drops what falls outside
its viewport, which is right for painting a frame and wrong for harvesting
geometry: the mesh would hold only what was on screen at the capture view,
and turning it afterwards opens holes where side chains used to be - atoms
winking in and out as it rotates.

`renderer._noViewCull` (cartoon/geom.js) switches that off at the source,
which beats capturing into an oversized viewport: no second set of
dimensions to thread through unproject, and no scale arithmetic to keep in
step.
INERTIA, with the app's own numbers (core/mol.js): velocity smoothed at
0.5 while dragging, then applied per frame as rotationMatrix*(v * 0.005) and
damped by 0.95 until it drops under 1e-4.

Whether to run it at all is decided by MEASURED FRAME COST, not by the size
of the structure - the same call cartoon/geom.js makes for its gesture ink
degrade, and for the same reason it gives there: a segment count is a bad
proxy, because it knows nothing about canvas size, detail or the machine. A
throw that stutters is worse than no throw.
```

### paintgl-l2781-three-groups-and-each-one-c
Source: `src/cartoon/paintgl.js:2781-2812` (32 lines archived)

```text
THREE GROUPS, AND EACH ONE CHANGES FOR ITS OWN REASONS.

  ribbon   the backbone. Unchanged by anything a click does.
  other    ligands, base plates, contacts. A heme is 2,000 faces on
           4HHB and is exactly as unchanged by a side-chain click as
           the ribbon is - it was being rebuilt because it happened to
           be made of sticks.
  side     the side chains, which are what the click changed.

The cut between the last two is `sc`, and it comes from cartoon/geom.js
rather than being worked out here: the CA-CB bond has one end on the
backbone and one in the side-chain map, and classifying by the position
index reads it as backbone while the CB-CG bond beside it reads as side
chain. Those two share a welded face. Measured with geom's own flag:
0 mixed welds and 0 shared edges on 4HHB, 3PTB and 1EHZ.
🔴 AND A LONE ATOM IS NOT THE RIBBON, however unlike a stick it is.

The grouping asked one question - is it a stick? - so a disc, which is
neither, fell into the ribbon group. Group 0 is the part the station
table describes, and the table is built by walking `rib` prims, which a
disc is not: so part 0 held nine more faces than the table did, and
refreshSticksFrom declines on exactly that mismatch ("the tail is not
just sticks"). Nine magnesium and manganese ions took the whole
trajectory fast path away from 1EHZ - every control, every frame - and
the decline named the count without naming the cause, which is what
stationDecline() was added to fix.

A disc belongs with the ligands and the base plates: it is not on the
backbone curve, it has no stations, and it IS rebuilt per frame - its
quad is emitted in projected space and unprojected, so it has to be.
Group 1 is refreshed by refreshSticksFrom, which is where it wanted to be
all along.
```

### paintgl-l4197-a-content-digest-which-it-s
Source: `src/cartoon/paintgl.js:4197-4214` (18 lines archived)

```text
🔴 A CONTENT DIGEST, WHICH IT SAID IT WAS AND WAS NOT. This held idOf(colors)
- a serial number handed out per ARRAY OBJECT - so it answered "is this the
same array?" and never "are these the same colours?". Both clauses of the
test below were then the same test, and any recolour that allocates a fresh
array took the expensive branch whatever was in it.

Where the palette is complete that cost a wasted texture upload, which is
nothing. Where it is NOT - ss mode, or an object carrying explicit colour
overrides - the else branch is a full rebuild, so re-selecting the mode you
are already in, or anything else that recomputes colours without changing
them, rebuilt the entire mesh. Measured on 1UBQ: switching to ss while
already in ss, one rebuild, with the signature unmoved.

colourKeyOf is the digest the TUBE path has always used for exactly this
reason, and its own comment says so: "BY CONTENT, so coming back to a picture
already built is an upload, not a build." The cartoon now asks the same
question. It is cached per array, so a new array costs one walk and a
repeated one costs a lookup.
```

### paintgl-l4413-what-the-coordinate-array-ho
Source: `src/cartoon/paintgl.js:4413-4433` (21 lines archived)

```text
WHAT THE COORDINATE ARRAY HOLDS AND WHAT IS IN IT, in the
renderer's own words (core/mol.js:_coordsKey): every drawn object
with the frame it is showing, the appended side-chain atoms, and
three samples of the coordinates themselves.

Not the array's IDENTITY - the merge is rebuilt from scratch
whenever the drawn set changes, so switching an object off and back
on yields the same picture in a new array, and identity rebuilt the
mesh for nothing (measured: 70-80 ms on every eye toggle). Not its
LENGTH alone either, which is what the cartoon's key used to keep
and cannot see an alignment move the coordinates inside a frame.

The same statement the secondary-structure cache asks for, which is
the point: three hand-written versions of this list disagreed.
(The fallback is for the test harnesses, which build a renderer by
hand and have no objects behind it.)
🔴 WITHOUT THE COORDINATES, WHEN ASKED. The trajectory fast path needs
to know whether ANYTHING BUT the atoms moved - a colour, an eye, a
side chain, the canvas size - because the instance row carries all of
those and only the textures are being rewritten. Same key, one term
swapped: see parts/multi.js for the pair.
```

### paintgl-l4482-the-strand-set-is-not-in-her
Source: `src/cartoon/paintgl.js:4482-4498` (17 lines archived)

```text
🔴 THE STRAND SET IS NOT IN HERE, and it was for an hour. The
outline's edge set is baked per strand face, so a residue that stops
being a strand keeps its creases until something rebuilds - and
hashing the strand set here forces that rebuild. It was added to stop
a reported flicker and it cannot: the same trajectory flickers
identically with EVERY FRAME REBUILT, because what moves is the
assignment underneath (docs/archive/PERF_NOTES.md has the measurement -
1 to 6 letters a frame on _traj_3ptb.pdb). So the term bought
rebuilds and nothing else: 4 of 5 steps on a beta protein, 9.00 ms a
step against 6.30.

What it bought was exactness between a fast frame and a rebuild of
the same frame, and that is not free either: a strand that GROWS
keeps the crease at its old boundary, which is a line across the
middle of a sheet. That is what the cross edges below are for - the
row exists whatever the letter is, and which frames draw it is
decided per frame.
```

### paintgl-l4542-thickness-and-flatness-are-n
Source: `src/cartoon/paintgl.js:4542-4558` (17 lines archived)

```text
🔴 THICKNESS AND FLATNESS ARE NOT TOPOLOGY, so they are left out of
the topological key - the one the station fast path compares.

Both move coordinates and the two per-station scalars and nothing
else: measured on 1UBQ, 201 ribbon prims, 454 stations and 1019 mesh
faces at sheetFlat 0, 0.5 and 1, and the same three numbers at
thickness 0, 0.5 and 1.5. A station already carries halfW and halfT -
slots 3 and 7 - so this is exactly the update the table exists to do,
the same one every trajectory step makes.

They stay in the FULL signature, because the mesh a repaint would
reuse really is different geometry; what changes is that the station
path is now allowed to answer instead of the rebuild.

DETAIL IS DIFFERENT and stays in both: it is the subdivision count,
so it changes the stations themselves - 325 at detail 2, 454 at 4,
809 at 8 - and no table can be updated across that.
```

### paintgl-l4587-richardson-stays-and-it-is
Source: `src/cartoon/paintgl.js:4587-4602` (16 lines archived)

```text
🔴 RICHARDSON STAYS, AND IT IS THE COUNTEREXAMPLE TO THE WHOLE RULE
ABOVE. It leaves the piece, station and face counts alone on both a
protein and a nucleic chain - 196/449/1019 on 1UBQ, 234/543/1238 on
1EHZ - so it looks exactly like thickness and line width, and
tests/topology_survey.py names it on the counts alone.

Taking it out was measured and reverted. The station path then drew
1.4975% of the frame differently at a worst channel of 171, against
a control effect of 8.7303% and a same-build floor of 0 - it
reproduces 17% of its own change wrongly. Richardson is not only a
profile: it moves the shading knee, the pale inner face of a helix
and the arrow tips, and those are baked per FACE, not per station.

Equal counts are necessary and NOT sufficient. That is what
tests/station_controls.py is for, and this is the line that proves
the file earns its runtime.
```

### paintgl-l4613-and-the-thing-that-makes
Source: `src/cartoon/paintgl.js:4613-4630` (18 lines archived)

```text
...and the thing that makes a colour change GEOMETRY. Where an
interval's two ends disagree the renderer CUTS it at its midpoint and
gives each half its own end's colour, so a single coloured residue
runs from the midpoint before it to the midpoint after it. Repainting
the old cut structure with new colours would put every transition
half a residue late - the loop after a strand coming out
strand-coloured - so what causes those cuts is in the signature.

🔴 ONLY AN OVERRIDE DOES. `colorMode === 'ss'` stood here too and
does not belong: ss resolves ONE colour per interval, both ends
taking ssPal[ssCls], so col === colFar and no cut is added anywhere -
1019 mesh faces and 201 ribbon prims in chain, rainbow and ss alike.
What kept it here was that the ss colours were computed INSIDE the
draw pass, so a repaint had nothing to upload; resolveSegmentColors
answers that without a build and the term goes.

An override is per RESIDUE, so ovI and ovN differ across an interval
and the cut is real. That one stays.
```

### paintgl-l4643-the-outline-is-91-of-a-buil
Source: `src/cartoon/paintgl.js:4643-4660` (18 lines archived)

```text
🔴 THE OUTLINE IS 91% OF A BUILD AND IS SKIPPED WHEN IT IS OFF, so
switching it ON is a rebuild by construction and deliberately so -
see wantEdges in buildMeshPart: the edge pass is not paid on every
structure for a box nobody ticked.

Switching it OFF is not. The edges are already in the buffer and the
draw pass already gates on sp.ink, so the whole cost of turning them
off is not issuing a draw call - and this term flipping threw the
mesh away, so turning them back on paid the 91% a second time. A
toggle cost two full rebuilds where it owes at most one.

ONE TERM, THEN: does this frame need edges the resident mesh does
not have? Off with edges present keeps the key it already had.

...and the MODE is not in here at all any more. 'partial' against
'full' is uEndCaps, a uniform the draw pass sets (see uEndCaps), and
the width is another - neither has ever been a reason to rebuild.
Only 'none' is, and only in the direction that needs building.
```

### paintgl-l4743-give-the-flat-pieces-a-real
Source: `src/cartoon/paintgl.js:4743-4757` (15 lines archived)

```text
GIVE THE FLAT PIECES A REAL THICKNESS, on this path only.

Ribbon asks for thickness 0 and a richardson helix for exactly 0, and in
the 2D pass that is free: it paints polygons and a zero-thickness slab is
simply one polygon. This renderer rebuilds a SURFACE, and a piece with no
thickness has no outward direction - so it is carried as double-sided and
oriented at the eye every frame, which is where the awkward cases live:
normals whose sign means nothing, shared edges that are interior with
nothing to test, and a front face and a back face at identical depth.

A fraction of an Angstrom makes each piece an ordinary closed solid and
all of that goes away by construction rather than by special case. Both
are floors, so raising Thick past them still does what it says, and both
are tunable: cartoonGpuRibbonThick / cartoonGpuHelixTh, either set to 0
to get the old geometry back.
```

### paintgl-l4771-and-no-orientation-fold-cuts
Source: `src/cartoon/paintgl.js:4771-4806` (36 lines archived)

```text
🔴 AND NO ORIENTATION-FOLD CUTS, ON THIS PATH, ALWAYS.

geom.js cuts a ribbon piece wherever the face or width normal crosses
zero. That cut is for a PAINTER THAT SORTS: a piece spanning a fold
carries its near half's depth key, and the painter then hoists the whole
footprint, folded-away part included, over lines plainly in front of it.
A depth buffer resolves that per fragment and needs none of it - so on
this path the cuts buy nothing, and they cost twice.

They cost PRIMS: 201 pieces against 196 on 1UBQ, 1478 against 1454 on
1TIM. And they cost REBUILDS, which is the expensive half: oB and oN
follow the geometry, so a cut MOVES when the structure does and the
face-to-station mapping moves with it. That is why a flatness drag still
rebuilt 2 or 3 times in 8 - at 0.7 the piece count went 201 -> 202 and
the station comparison correctly stood down.

Measured with the outline ON, which is the case the caveat was about,
because a cut is also a piece boundary and piece boundaries are where the
outline is drawn: ink 8.77% either way on 1UBQ and 19.27% on 1TIM, and
0.0000% of pixels moved, worst 1 level of 255. See
tests/station_foldcuts.py.

🔴 HERE AND NOT ON A BUTTON, which is where it used to be set.
This is a renderer flag geom.js reads on BOTH paths, so pinning it there
also took the cuts away from the 2D painter - which does sort, and does
need them. Set inside the capture and put back in the finally, it reaches
the mesh and nothing else.

🔴 AND AN ESCAPE HATCH THAT IS ALSO THE GATE. `_keepFoldCuts` puts them
back on this path, and tests/station_foldcuts.py is the reason it exists:
without it that probe sets _noFoldCuts, this line overrules it in both
arms, and the file compares a picture with itself and reports 0.0000% of
pixels moved - a perfect score from measuring nothing, which is the
failure mode this repository keeps paying for. With it the comparison is
real, and anyone who finds a structure where the cuts matter has a switch
rather than a patch.
```

### paintgl-l4828-captured-at-the-live-zoom-n
Source: `src/cartoon/paintgl.js:4828-4843` (16 lines archived)

```text
CAPTURED AT THE LIVE ZOOM, not at 1. The unprojection divides the view
scale back out, and it divides by whatever scale the renderer used - so
any zoom works, and everything zoom-INDEPENDENT comes back identical
either way.

What is not zoom-independent is the ribbon's drawn THICKNESS: it fades
with projected size, so a ribbon small on screen really is drawn thinner
than the control says. The contact crop reads that thickness, and so does
the side-chain attachment. Capturing at zoom 1 while the 2D pass drew at
the live zoom therefore had the two renderers disagreeing about where a
contact ends - measured 0.24 A at zoom 0.5 on 1UBQ, and nothing at all at
zoom 1 and above, where the fade has saturated. Capturing at the zoom
being looked at makes the mesh agree with the 2D pass exactly, and the
draw divides that zoom out again so turning and zooming stay redraws.
...and never with the grain: it is composited over the finished frame,
and there is no finished frame here.
```

### paintgl-l5135-a-mesh-cached-before-the-tab
Source: `src/cartoon/paintgl.js:5135-5149` (15 lines archived)

```text
🔴 A MESH CACHED BEFORE THE TABLE EXISTED IS NOT A RESTORE - IT IS THE
TABLE THROWN AWAY. activateStations(null) clears the live one and puts
nothing back, so returning to a value whose mesh was cached while the
station path was off leaves the next change with no table at all, and
that change rebuilds. A slider's OWN DEFAULT is always such a value: the
page built its mesh at load, long before anything asked for a table, so
sliding back to where the handle started threw the table away and the
next move paid a full rebuild.

Refusing the restore costs one rebuild, which is what was being paid
anyway, and it is the last one: the build that follows installs a table
and the mesh kept under that signature carries it, so the second visit
to the same value is free. Only when there IS a live table to lose -
with none, a restore takes nothing away and the ordinary decline
handles it.
```

### paintgl-l5913-do-not-build-a-mesh-for-a-si
Source: `src/cartoon/paintgl.js:5913-5929` (17 lines archived)

```text
🔴 DO NOT BUILD A MESH FOR A SIZE NOBODY CHOSE.

parts/viewport.js sets this while the container measures nothing - the
state index.html is in until a structure arrives, because the viewer
lives inside a `display: none` parent until then. The canvas size is
config.display.size, everything built at it is thrown away when the
viewer is shown, and on a large structure that is a whole mesh nobody
ever saw.

DECLINING, NOT SKIPPING THE FRAME. false is the answer this path gives
whenever it cannot help, and the 2D renderer draws instead - so a hidden
container still produces pixels, which tests/render_page.py,
tests/embed.py and tests/colab.py depend on. What is saved is facesOf,
buildMeshPart and the uploads.

An embed has no #canvasContainer to measure and is never provisional; an
export composes and is exempt.
```

### paintgl-l5943-and-the-spare-is-dropped
Source: `src/cartoon/paintgl.js:5943-5959` (17 lines archived)

```text
...and the SPARE IS DROPPED, because it holds a mesh captured on the
old canvas and the slot is found by SIGNATURE. Come back to a
signature that was current before the resize - clear a contact, hide
an object and show it again - and the restore hands back that mesh,
and the frame drawn from it is not this canvas's frame. Measured
through tests/embed.py, which does exactly that: setContacts([]) left
a picture that did not match the one before the contacts, every run,
and dropping the slot here makes it match every run.

🔴 THE RESIDENT MESH IS KEPT AND THE SPARE IS NOT, which looks
inconsistent and is not: the resident one carries capW/capH and the
draw's ratio corrects for them (that is what makes a resize a redraw
at all), while the spare is a SECOND answer to a question the
signature no longer distinguishes. One mesh in the slot cannot be
right for two canvases.
`sig` below now appends `|wh${w}x${h}`, so distinct canvas sizes own separate
cache keys cleanly and we no longer clear `meshCache` when concurrent viewers differ in size.
```

### paintgl-l6009-a-trajectory-gets-the-statio
Source: `src/cartoon/paintgl.js:6009-6045` (37 lines archived)

```text
🔴 A TRAJECTORY GETS THE STATION TABLE WITHOUT BEING ASKED, and it
is a claim about nothing: where the face-to-station mapping happens
to hold, the frame is updated in place; where it does not,
stationsMatch says so and the frame rebuilds exactly as it would
have.

🔴 AND "THE PICTURE IS THE SAME EITHER WAY" IS NOT ESTABLISHED. This
used to say so and cite tests/station_integrated.py - which only ever
ran the table BESIDE the removed Keep SSE pin, so the unpinned case
it was being credited with was never compared. Run unpinned on
_traj_unfold.pdb it reports 0.083% of pixels differing from a rebuild
of the same frame, worst channel 223, and the same numbers appear on
the commit before Keep SSE was removed. So the auto-enable ships a
configuration whose correctness nothing checks. OPEN, and the first
thing docs/FRAME_STABILITY.md says to fix.

The table is worth having on any trajectory:
Interleaved medians of four, both orders:

    _traj_1tim.pdb    17.26 ms a step -> 13.45   (14 of 29 steps)
    _traj_unfold.pdb   3.88 ms        ->  2.63   (23 of 29)
    _traj_1ehz.pdb     5.63 ms        ->  2.94   (7 of 7)

A nucleic trajectory never moves its assignment at all, so the
mapping holds for every step of it.

ONLY EVER SWITCHED ON HERE. Turning it off automatically would undo
the slider latch (see wantStationTable in parts/ui.js) and the
button; both of those own the off switch, and a single structure
still pays nothing until something asks.

`renderer._autoStationTable = false` turns this off, and three gates
need it: they measure the station path AGAINST a trajectory with no
table, and that baseline stops existing the moment this is automatic.
A switch is better than each of them reaching for setStationDraw and
having it undone on the next frame.
...and a different structure is a fresh question
```

### paintgl-l6070-a-restored-mesh-does-not-cla
Source: `src/cartoon/paintgl.js:6070-6085` (16 lines archived)

```text
🔴 A RESTORED MESH DOES NOT CLAIM THE SIGNATURE WHILE THE STATION
TABLE STILL DESCRIBES ANOTHER FRAME. The slot holds the fills, the
edges and the centroids; on the station path the ribbon's geometry is
in neither - it is in the station textures, and those still hold
whatever was drawn last. Claiming the signature here told the station
branch below that nothing had changed, so it never wrote them: this
frame's rows and flags on the last frame's stations, 10.27% of the
picture at a worst channel of 214 on the first wrap of a playback of
_traj_1bna.pdb, and once per wrap for as long as the slot was filled.

🔴 AND THE RESTORE ITSELF IS KEPT, which the first version of this
fix threw away by declining outright - and tests/rebuild_actions.py
caught it: toggling side chains off returns to the picture from two
steps ago, and the slot is exactly what makes that a swap rather than
a rebuild. Leaving `appSig` alone costs one station update, which is
two texture writes, and is what that branch does anyway.
```

### paintgl-l6138-the-trajectory-fast-path-an
Source: `src/cartoon/paintgl.js:6138-6182` (45 lines archived)

```text
🔴 THE TRAJECTORY FAST PATH, AND IT ARMS ITSELF.
A frame change moves the atoms and nothing else: the face list, the
flags, the colours and the palette are all still right, so the mesh
does not have to be rebuilt - only the two geometry textures written.

🔴 THIS USED TO SAY "DEAD CODE UNLESS ASKED FOR" AND IT IS NOT TRUE
ANY MORE. The auto-switch a hundred lines above turns stationDraw on
for any object with more than one frame, so a trajectory takes this
path without anyone pressing anything. What is still true is the half
that matters: a SINGLE structure never steps, never arms the switch,
and pays nothing for any of it.
Measured on a 30-frame trajectory of 1TIM: 12.0 ms a step against
4.0, with the picture the same to 0.0002% of pixels
(tests/station_frames.py).

Three things have to hold, and each of them is a way this would
otherwise be wrong:

  stationDraw       the table is on - because the object has frames
                    and the switch armed itself, or because the
                    slider latch or the button asked. Only ever
                    turned ON automatically; the off switch belongs
                    to the two callers that own it.
  topology unchanged  everything but the coordinates is the same. If
                    a colour or an eye or the canvas moved, the
                    instance row is stale and only a rebuild fixes it.
  updateStations    the face-to-station MAPPING survived. geom.js
                    cuts at orientation folds, which follow the
                    geometry, so a cut can move and the row then
                    points at the wrong slice. It compares, and says
                    no when it must - and this falls straight through
                    to the rebuild below.
🔴 THE OUTLINE MOVES TOO, NOW. It used to be the reason this declined
whenever outlines were on - drawInk's instance buffer is edge
endpoints and face normals in model space, and nothing updated it, so
the ribbon moved and its outline did not: 5.4% of pixels at worst
224. updateStations rewrites those twelve floats a row from the same
stations, using the provenance the edge pass records.
...and when it does not match, WHICH TERM moved. A topology key that
shifts on a frame change is a rebuild nobody asked for, and the key is
a dozen terms joined by a bar - so this names the index rather than
leaving a reader to diff two long strings. It found the one that
mattered: the segment COUNT, 3336 to 3337 and back, twice a cycle,
because one CA-CA pair sat on the connectivity threshold and the
trajectory pushed it across.
```

### paintgl-l6199-and-the-table-must-cover-the
Source: `src/cartoon/paintgl.js:6199-6220` (22 lines archived)

```text
🔴 AND THE TABLE MUST COVER THE WHOLE MESH, NOT A PREFIX OF IT.

The table describes rib prims - the backbone and, since base plates
were given a frame, the base plates. Everything else is a STICK: side
chains, ligands, contacts, lone atoms. Those rows sit after the
ribbon in the concatenation and drawResident issues them from the
buffer exactly as they were built, which is right on the frame they
were built for and wrong on every frame after it. Measured on
_traj_1tim.pdb with 74 side chains shown: the steps that took this
path drew them 1.53% of the frame out of place, at a worst channel of
224, standing still while the backbone moved.

installStations already argued this and then it was not done: "a path
that quietly drops a whole class of geometry is worse than one that
declines". A stale row is the same fault as a dropped one.

Declining costs nothing on the structures this path exists for - a
protein or a nucleic trajectory with no side chains showing has a
tail of exactly zero rows (6927 of 6927 on 1TIM, 1238 of 1238 on a
tRNA, 1795 of 1795 on the unfolding one). It costs the speedup when
side chains or ligands are on screen, which is the correct trade
until those get a table of their own.
```

### paintgl-l6268-a-resize-is-a-redraw-for-the
Source: `src/cartoon/paintgl.js:6268-6286` (19 lines archived)

```text
🔴 A RESIZE IS A REDRAW FOR THE RIBBON AND NOT YET FOR THE TAIL. The
ribbon's stations are model space and the draw's scale carries the
canvas the mesh was captured on, so a resized frame reuses them
exactly - 0.0000% against the same frame rebuilt on 1UBQ.

The tail is rebuilt by refreshSticksFrom, which UNPROJECTS the
capture's quads with the scale it is handed - so that scale has to be
the one the capture was projected at. `resident.scale` is the mesh's,
which is right until the canvas moves. Two other numbers were tried
and neither is it: the capture's own `scale` field, which on a GPU
frame is the PREVIOUS frame's drawScale (the 2D block that would set
it does not run), and the live span fit, which is what the frame is
DRAWN at rather than what it was projected at. On 1EHZ's nine ions
those read 1.41% and 1.20% of the frame at a worst channel of 255,
against 1.92% doing nothing - closer, and not right.

So while there is a tail, a canvas change declines and rebuilds. What
it needs is the scale the 2D pass actually projected the capture at,
recorded by captureFrom rather than inferred here.
```

### paintgl-l6356-and-the-colours-are-uploaded
Source: `src/cartoon/paintgl.js:6356-6374` (19 lines archived)

```text
🔴 AND THE COLOURS ARE UPLOADED, NOT MERELY RECORDED. This
assigned `appColourKey = colourKeyOf(colors)` and stopped,
which tells the branch below - the one that turns a colour
change into three texels per segment - that these colours
are already on the card. They are not: `updateStations`
rewrites POSITIONS. So a frame whose colours changed while
the mesh held still kept the colours of the last real BUILD,
and the key said so from then on, permanently.

Reported through LocalFold as an AlphaFold 3 fold's pLDDT
not reaching the structure. Its sampler frames are written
with a ZERO B-factor on purpose and the finished one carries
the confidence head's answer, so stepping to the last frame
is a colour change over a resident mesh - exactly this. It
was invisible during a live fold, where every frame is added
and therefore rebuilt, and appeared after a session restore,
where the mesh is resident and the station path takes every
step. Measured: frame 14 (pLDDT 0) drew the finished frame's
green, and only `invalidate()` put the red back.
```

### paintgl-l6408-a-decline-on-a-structure-the
Source: `src/cartoon/paintgl.js:6408-6436` (29 lines archived)

```text
🔴 A DECLINE ON A STRUCTURE THE TABLE HAS NEVER HELPED. Twelve of
those and it stops being offered for this object - see stationTries.
Counted here rather than inside the branch above because a frame can
decline before it gets that far (no previous key, a mapping that
moved), and every one of those is the same answer.

🔴 AND A MOVED KEY IS NOT ONE OF THOSE. A decline because the
topological key moved is new geometry - a bond across the threshold,
a letter changing - and says nothing about whether the table can
follow this structure once it holds still; only a decline with the
key MATCHED (the mapping moved, or updateStations refused) does. A
diffusion trajectory opens with dozens of frames of noise, every one
a moved key, and the twelfth switched the path off for the object:
measured on 60 added frames, the first 40 noisy, and the 20 settled
ones after them all rebuilt (__stationGaveUp 1). So a moved key
starts the count over - the structure it is being asked about is a
different one - and a key mismatch costs only the signature, since
the capture is behind the match above.

🔴 AND A MAPPING THAT MOVED WAS BRIEFLY RESET HERE TOO, WHICH IS THE
OPPOSITE OF WHAT THE PARAGRAPH ABOVE SAYS. It was written while a
ligand with side chains was refusing every frame and giving the
object up twelve frames later - a symptom of the part-order fault in
refreshSticksFrom, not of the counter. With that fixed the same fold
declines TWICE in twenty-four steps, and removing the reset changes
nothing there (2 of 24 either way, measured). A decline with the key
MATCHED is the one piece of evidence this counter has; resetting on
it would leave the path being offered forever to a structure it
cannot follow.
```

### paintgl-l6644-and-the-ribbon-s-share-of-th
Source: `src/cartoon/paintgl.js:6644-6660` (17 lines archived)

```text
🔴 AND THE RIBBON'S SHARE OF THE DEPTH RANGE IS RETAKEN FROM
THE TABLE, because that is where every LATER frame takes it
from. The build had it from the faces' own corners and a
station update has it from the table; the two agree to the
eighth digit, which sounds like nothing until you remember
it feeds uZRange and uZRange maps every vertex's depth. Two
coincident surfaces - the two sides of a zero-thickness
Richardson slab - then resolve differently, and the reader
sees the other side of the slab on the frames that did not
rebuild. Measured at 8 frames in 20 with every other byte on
the card identical: tests/outline_sync.py.

🔴 IT HAS TO BE HERE AND NOT IN makeResident. installStations
runs after it, so `residentStations` there is still the
PREVIOUS mesh's table and the correction silently used the
wrong face count - which is the version of this that changed
nothing at all.
```

### paintgl-pack-l332-keep-the-faces-the-renderer
Source: `src/cartoon/paintgl_pack.js:332-346` (15 lines archived)

```text
KEEP THE FACES THE RENDERER CULLED. `draw` is false for a face
that pointed away AT THE CAPTURE VIEW, and dropping those bakes
one camera into the mesh: rotate the resident model and the back
of every stick is missing, because it was never uploaded. A
resident mesh has to carry the whole solid and cull per frame,
which is what the shader does below.

Buried faces come along too and cost nothing: they are inside a
closed box, so the depth buffer hides them without being asked.
THE PRIM'S OWN nl (face normal . LIGHT) IS CARRIED so the
normal can be oriented. A quad's winding does not say which way
its face points, and for a stick that is fatal rather than
cosmetic: the wrong sign makes max(0, n.L) clamp to zero, the
knee is never crossed, and the side chain gets no highlight at
all - which is exactly how they looked.
```

### paintgl-pack-l384-a-junction-plate-is-never-in
Source: `src/cartoon/paintgl_pack.js:384-399` (16 lines archived)

```text
A JUNCTION PLATE IS NEVER INKED, because it is not inked
in the 2D pass either - and there the reason is explicit
twice over: a joint prim carries no ink curves at all,
and a leg's end cut is only stroked at a FREE end
(`if (e.end === 0 && !prim.free0) continue`), which a
junction is not. So nothing is drawn where three bonds
meet, and the legs' own sides carry the outline.

This pass derives its edges from geometry and has no idea
what a free end is, so the plate's boundary - which lies
exactly along the legs' end cuts - came out as strokes
down the sides of the junction. At zero thickness the
plate is double-sided, so those edges are drawn whatever
way the model is turned. Hence lines at every three-way
side-chain branch. noInk vetoes the whole edge, including
where a leg claims the same one.
```

### paintgl-pack-l416-a-lone-atom-a-metal-ion-m
Source: `src/cartoon/paintgl_pack.js:416-434` (19 lines archived)

```text
A LONE ATOM - a metal ion, most often - IS A BALL, and the GPU
had no way to draw one: `dot` fell through to the skip list, so
every ion was simply absent from the GPU frame while the 2D pass
drew it. Measured on 1EHZ, {dot: 9} skipped - six magnesiums and
three manganeses, gone; on the 1TF6 zinc fingers, all six zincs.

ONE QUAD, TURNED TO FACE THE EYE IN THE VERTEX SHADER, with the
circle and its two tones solved in the fragment. A real sphere of
facets was tried first and is the wrong drawing: this renderer
draws a lone atom as a flat disc with concentric bands (see
fillRound), and a lit, smoothly-shaded ball put a piece of a
different picture into the frame. It also cost ~50 faces an atom
against this one, which is 240 of them on a capsid.

The quad is emitted as a SQUARE of the ball's diameter about the
centre, in projected space like every other prim, so it
unprojects to a square in model space and the mesh's own
machinery - bounds, depth range, visibility - all still work on
it. The shader keeps only its centre and half-diagonal.
```

### paintgl-pack-l455-a-flat-stroke-a-contact-o
Source: `src/cartoon/paintgl_pack.js:455-476` (22 lines archived)

```text
A FLAT STROKE - a contact, or a bond with no box. It is not a
surface and never was: the renderer draws it as a bright line of
its own width, from either side, and that is annotation rather
than structure. Carried whole and turned into ink instances once
the geometry is in model space.
...WITH THE DEPTH BIAS AND THE ANGSTROM WIDTH, both of which
this dropped. A contact's projected z carries a near-surface
bias (geom.js: zBias) and the unprojection below takes it back
off - except it never arrived, so `zb` was always 0 and the
correction was dead code. The bias then unprojects into MODEL
space as half an Angstrom toward the eye, along whichever way
the view happened to be pointing when the mesh was built, and
turns with the structure from then on: the contact sits right
until you rotate, and snaps back the next time anything rebuilds
the mesh. Which is what "the old contact moves when I add
another one" is.

wA went the same way, leaving the width to fall back to pixels
over the capture's scale - wrong under zoom.
...A PLUGIN'S STROKE is told apart: it carries no dark border when
the plugin said noInk, and its extent counts towards the depth
range (see buildMeshPart) - a contact's never did and must not.
```

### paintgl-shaders-l98-resident-geometry-the-mesh
Source: `src/cartoon/paintgl_shaders.js:98-118` (21 lines archived)

```text
RESIDENT GEOMETRY. The mesh is uploaded ONCE in model space and the camera is
a uniform, which is the whole structural argument for a 3D port: the ribbon
is a function of coordinates and secondary structure, not of the view, so
turning it should not rebuild it. Recovering the model mesh from the
captured primitives is possible because the projection is ORTHOGRAPHIC and
therefore invertible - see unproject().

The tone is computed here rather than on the CPU, from the rotated face
normal, because a resident mesh has no CPU pass left to compute it in. This
is the first piece of shade() actually living in a shader.
THE RENDERER'S OWN SHADING, ported. Every input faceLum() and faceTone()
take is a dot product of the ribbon's LOCAL FRAME with either the view
direction or the fixed light:

  oB  = ub·v     the ±b face's facing        oLb = ub·L   face normal · light
  oT  = t·v      the tangent's dive          oK  = ub·k   inner-ness, view-FREE

so the frame is all that has to travel. It is recoverable from the face
itself - ub is the face normal, t runs along the strip - which is why this
can be done from captured geometry at all. Rotating those two vectors by the
camera reproduces the dots exactly, and the rest is shade() transcribed.
```

### paintgl-shaders-l865-and-the-two-tone-candidac
Source: `src/cartoon/paintgl_shaders.js:865-882` (18 lines archived)

```text
...and the two-tone CANDIDACY the same way, for the same reason. The row
bakes `colMode` 3 for a Richardson helix's broad faces, and which pieces
are helices is the ASSIGNMENT - so on a frame whose letters have drifted
since the build, the row names the wrong pieces. The piece texture is
rewritten every frame and carries the answer in its spare slot.

A SIDE face is never a candidate whatever its piece is (`!isSide` in
facesOf), and a piece that has STOPPED being one falls back to 0 - the
value the else branch there would have produced, since 1 and 2 both
require a palette slot the candidate branch does not take.
🔴 THE ANCHOR IS THE WHOLE DECLARATION, because the substitution is a
STATEMENT plus a declaration and the old anchor sat INSIDE one:
`float aPal = aFlags2.x, aColMode = aFlags2.y;`. Replacing the second
half with anything that declares its own variable produced
`float aPal = aFlags2.x, float aCandBits = ...` and the program stopped
linking - "0:221: 'float' : syntax error" - which tests/station_shader.py
says out loud and every pixel probe downstream reports as a picture that
moved by 15%.
```

### paintgl-shaders-l965-gpu-hidden-line-outline-the
Source: `src/cartoon/paintgl_shaders.js:965-981` (17 lines archived)

```text
GPU HIDDEN-LINE OUTLINE.

The point of difference from the renderer's `zbuf` ink backend, which was
measured and rejected: that one keeps the analytic pass's shape - ONE binary
visible/hidden decision per ink segment - and only swaps where the answer
comes from. Every artefact in docs/archive/PERF_NOTES.md follows from that collapse, which is
why supersampling the depth buffer made churn WORSE (4.74 -> 5.49) instead of
better. You cannot supersample away a decision that was already reduced to
one bit per segment.

Here there is no query and no segment-level decision. The edge is real
geometry and the depth test runs per FRAGMENT, so a line slides out from
behind an occluder pixel by pixel. The failure mode changes from a segment
blinking to a line stippling where it grazes its own surface, and stippling
is what the depth bias (and later an ID buffer) is for.

One instanced quad per edge; 6 vertices from gl_VertexID, no quad buffer.
```

### paintgl-shaders-l1433-screen-space-occlusion-and
Source: `src/cartoon/paintgl_shaders.js:1433-1468` (36 lines archived)

```text
SCREEN-SPACE OCCLUSION, and the reason it exists rather than the CPU pass.

The 2D renderer shades a segment by testing it against every other segment
in front of it: two nested loops over the visible list, a grid above a size
threshold. It is the single most expensive thing in the style - on 9FOG it
is ~90% of the frame - and it grows with the structure, which is the wrong
direction when the whole point of the GPU path is 3J3Q.

The kernels below are the CPU's, unchanged: a rational stand-in for a
sigmoid, c^2 / (c^2 + d^2 * 2), summed for shadow and maxed for tint, with
the same cutoffs derived from the same reference bond lengths. What changes
is WHAT IS SUMMED OVER. The CPU sums over segments; this sums over samples
of the depth field the capsules just wrote, so the cost is a function of the
number of PIXELS and not of the number of segments. Ten thousand segments
cost exactly what five hundred do.

Two consequences worth naming, because they are visible:

 - It is better at crossings. The CPU compares segment CENTRES, so where one
   strand passes over another the shadow is attributed to the whole segment
   and the crossing softens into a general darkening. Sampling the depth
   field puts the darkening where the strands actually cross, and the two
   read as two, which is the thing a tube drawing has to get right.
 - It only sees the front-most surface along each ray, where the CPU counts
   every segment behind it too. That undercounts burial by a roughly
   constant factor, which is what uDensity absorbs.
THE MATCHING RESOLVE. A 4x4 box, which is exactly the period of the
interleaved rotation above, so every output pixel averages one full set of
sixteen sample orientations.

It is depth-weighted, and that is not a refinement. A plain box would drag
the dark band from behind a crossing out across the strand in front of it,
and that halo is what makes screen-space occlusion look dirty. Weighting each
tap by how near its depth is to the centre's keeps the average inside one
surface: smooth along a tube, hard where one passes over another - which is
the one place the drawing needs an edge.
```

### paintgl-stations-l103-the-capture-is-in-rotated-
Source: `src/cartoon/paintgl_stations.js:103-124` (22 lines archived)

```text
🔴 THE CAPTURE IS IN ROTATED SPACE AND THE MESH IS NOT. geom.js says so
where it builds the frame probe - "ROTATED space, like everything else
here; the consumer un-rotates" - and buildMeshPart duly un-rotates every
frame it reads. A station table that skipped that would bake the view the
capture happened at into the geometry: right until the model turns, and
then wrong in a way that reads as the lighting coming unstuck rather than
as a bad table. The rotation is orthonormal, so its inverse is its
transpose.
🔴 THE TRANSPOSE, AND IT IS READ COLUMN-WISE. mol.js's _storeRibbonTrace
un-rotates the centre line with m[0][0]*p[0] + m[1][0]*p[1] + ... - the
COLUMNS - and the frames have to travel the same way or the table holds a
centre line in one space and a frame in another. Written row-wise first,
which is the rotation applied FORWARD: every face came out 0.9-3.3 A
adrift, evenly across all four surfaces and unfixable by any per-axis
scale, which is what a residual rotation looks like and what told us it
was one.
🔴 AND THE VIEW CENTRE COMES BACK OFF. _storeRibbonTrace ADDS it when it
un-rotates - the trace is for the selection halo, which wants world
coordinates - while the mesh buildMeshPart uploads does not carry it. A
table built without this is the right geometry about the wrong origin,
30 A out on this structure, and it is a CONSTANT, so it survives every
check that looks at shape and none that looks at position.
```

### paintgl-stations-l343-the-piece-means-which-are-
Source: `src/cartoon/paintgl_stations.js:343-358` (16 lines archived)

```text
🔴 THE PIECE MEANS, WHICH ARE NOT PER STATION AND NOT STATIC. The
shader's flat normal is the piece mean of the station normals - the
reference quantises one value per piece per side, and feeding it a
per-quad value snaps the two into different bands at every station
boundary. So they move with the geometry and travel in their own
small table, one entry a piece.

A PLAIN NORMALISED MEAN, deliberately. buildMeshPart sign-aligns the
frames before averaging, but only when the frame probe did NOT supply
them - "nothing to decide when the frame came from the renderer: its
sign is the one every captured dot product was taken against". This
path always has the probe, so that branch never runs.

...and w is MINUS wa: buildMeshPart stores the frame's w negated,
because R - L runs along -wa and the L side's outward direction is
minus that.
```

### paintgl-stations-l384-and-the-spare-slot-carries
Source: `src/cartoon/paintgl_stations.js:384-414` (31 lines archived)

```text
🔴 AND THE SPARE SLOT CARRIES THE TWO-TONE CANDIDACY, FRESH. The
instance row bakes it as `colMode` 3 - facesOf writes
`twoCand = !isSide && rich && p.ss === 'H' && !p.co` - and that is a
SECONDARY STRUCTURE test, so a frame whose assignment has drifted
since the mesh was built draws the last assignment's helices.

Invisible today because a change of letter also changes the station
count and forces a rebuild. The moment the sampling is made uniform
it stops doing that (tests/ss_axis.py) and this is what is left: the
measured 0.1376% of _traj_1tim.pdb's frame 2, thirty-two rows of
lane 15, which tests/station_unpinned.py catches.

It goes here because the piece table is rewritten from the prims on
every frame, which is the same reason `aK` is read from slot 3
rather than from the row beside it.
🔴 AND THE STRAND'S PALE SIDE FACES RIDE THE SAME SLOT, as bit 2.
`edgeWhite = isSide && rich && (p.ss === 'E' || p.naRung)` in facesOf
paints a Richardson strand's two side faces 244,246,240 and bakes
colMode 2 to say so - and that is a letter, exactly like the helix
test above. Once an arrowhead stopped forcing a rebuild, a residue
becoming a strand without one left those sides the loop's colour:
0.7565% of _traj_unfold.pdb's frame at a worst channel of 172,
measured by tests/station_unpinned.py, against 0.0287% before.

One float rather than two because a piece row is eight and both
texels are full: bit 1 is the two-tone candidate, bit 2 the pale
side, and the shader takes them apart.
...and bit 4 is `fullOutline`: exactly `rich && ss === 'E'`, which is
NOT the same test as bit 2 - that one takes a nucleic rung too, and a
rung draws no creases. refreshEdgesFromStations reads this one to
decide whether a strip's cross edge is drawn this frame.
```

### paintgl-stations-l494-a-cached-mesh-holds-its-st
Source: `src/cartoon/paintgl_stations.js:494-523` (30 lines archived)

```text
====================================================================
A CACHED MESH HOLDS ITS STATION TABLE AS DATA, NEVER AS GL OBJECTS

A station table is CPU arrays - the mapping, the static rows, the padded
geometry - plus three GL handles: the row buffer and the station and piece
textures. The card owns ONE live set of those, and clearResidentStations
deletes it whenever a new table is installed.

🔴 captureMesh kept the table with `Object.assign({}, residentStations)`,
which copied the HANDLES along with the arrays. The very next build deleted
the objects they named, so every mesh in the cache was holding a table whose
buffer and textures no longer existed - and a restore handed that table back.
Every check on the fast path reads the arrays, which were intact, so all of
them agreed: mapping equal, counts equal, `stale` false. updateStations wrote
into a deleted texture, which WebGL no-ops without a word, and the draw bound
objects that were gone. Measured on 1YNE, Hide / Plate / Hide and
Hide / Show / Hide: the third press takes the station path with
`live: false`, and the hairpin comes back as two translucent spheres and a
handful of stray lines. The 2D painter drew every one of those states
correctly, and a forced invalidate() - which throws both halves away - always
fixed it, which is how it read as a cache fault for three rounds before the
handles were checked.

So the cache holds a SNAPSHOT: every field but the handles. A restore makes
the live set from it, the same way activateMesh already re-uploads the fill
and the edges from the CPU arrays a mesh keeps - so the card's objects always
belong to exactly one table, the live one, and there is nothing in the cache
for a delete to leave dangling. The cost is paid on a mesh EXCHANGE - one
buffer and two texture uploads of data already in hand - and not on a frame
step, which never exchanges a mesh.
```

### paintgl-stations-l775-the-table-has-to-cover-eve
Source: `src/cartoon/paintgl_stations.js:775-799` (25 lines archived)

```text
🔴 THE TABLE HAS TO COVER EVERY FACE THE MESH HOLDS, and on a nucleosome
it does not. stationMeshOf walks `rib` prims; base plates, ligands and
contacts are the OTHER group and arrive as faces with no station behind
them. Drawing 15,216 instances where the mesh holds 17,558 loses the
plates - measured on 1AOI as 14.5% of the frame inked against 13.6% - and
a path that quietly drops a whole class of geometry is worse than one
that declines.

Declining is right for now and not forever: makeResident already keeps
the three groups apart, so the ribbon can be drawn from stations and the
rest from its rows in a second pass. Until that exists, this says no and
says why.
🔴 THE TABLE COVERS A PREFIX, NOT NECESSARILY THE WHOLE MESH, and that is
the difference between working on real structures and not. stationMeshOf
walks `rib` prims; base plates, ligands, contacts and lone atoms are the
OTHER groups, and makeResident concatenates them AFTER the ribbon. So the
ribbon is instances [0, count) and the rest is [count, resident.count),
and drawResident issues one draw for each.

Refusing on any mismatch was the first cut, and on a 10,000-residue chain
it cost the whole path for ONE face: 139,622 described against 139,623
held. A stray lone atom should not decide whether a trajectory animates.
...counted from whichever source the rows will come from. An empty fill
means the ribbon's rows were never built (see makeResident), and the face
list is then what has to cover the table.
```

### paintgl-stations-l1566-and-the-mesh-s-bounds-mov
Source: `src/cartoon/paintgl_stations.js:1566-1584` (19 lines archived)

```text
🔴 AND THE MESH'S BOUNDS MOVE WITH IT. `resident` still holds frame 0's
centroids and depth range, and both are read every draw: shadeRange maps
depth to shading from the centroids, uZRange from zMin/zMax. Left behind,
the whole structure shades as though it were still where it started -
5.4% of the pixels, at a worst channel of 224, from geometry that is
otherwise exactly right.

The centroids are the four corners averaged, which is the same arithmetic
the shader does, on the CPU once a face. srKey is cleared because
shadeRange caches on the rotation and the face count, neither of which
changes when a trajectory steps.
🔴 >=, NOT ===. This was an equality, so the whole centroid and radius
pass was skipped the moment the mesh held anything the table does not
describe - which is every structure with a side chain or a ligand
showing. The shade range and the depth range then stayed at the build
frame, which is the 5.4%-of-pixels fault this comment warns about,
reintroduced by the guard meant to protect it. Only the first
residentStations.count entries are written here; refreshSticksFrom fills
its own spans and reports its own radius, and the two are combined below.
```

### paintgl-tube-l384-a-free-end-gets-a-cap-writt
Source: `src/cartoon/paintgl_tube.js:384-411` (28 lines archived)

```text
a free end gets a cap. Written out rather than through a closure
built per segment, which is what it was.
WHO CARRIES THE CAP AT A JOINT.

The 2D pass lays a filled outline disc at every interior joint - for
whichever segment is drawn FIRST there - and the neighbours' fills
cover all but the outside of the elbow. That rim around every bend is
the biggest single difference between the two outlines: 490 of 1TIM's
984 segment ends, 17,353 of 4UG0's 34,896.

Letting BOTH segments round at a joint does not reproduce it - they
fight, and print the arc across the joint that the butt cut exists to
stop (measured: six times the interior marks). Only ONE may carry it.

Which one does not matter, and that is what makes this portable. The
two share the position, so they would draw the SAME disc - same
centre, same radius, same depth - where the 2D pass has to pick the
back-most because it paints in order. So the owner is simply the
first segment to reach the position here: deterministic, independent
of the view, and therefore no reason to rebuild when the model turns.

2 marks a joint cap, 1 a free end. They differ in depth - see uCapZ.
...AND THE CLAIM IS MADE WHETHER OR NOT THE OUTLINE WANTS IT. The
owner's round FILL is what closes the elbow now that the other side
is cut square there, so a joint always needs an owner; 3 is that
owner with no outline arc, which is what cartoonJointCaps = false
asks for. Gating the claim itself on the flag left both sides butt-
cut and opened a notch at every bend.
```

### paintgl-tube-l504-how-many-segments-per-square
Source: `src/cartoon/paintgl_tube.js:504-537` (34 lines archived)

```text
HOW MANY SEGMENTS PER SQUARE ANGSTROM the occlusion pass should assume.
Each of its taps stands for a patch of the sampling disc, and what the
CPU sums over that patch is SEGMENTS - so the two only agree if the pass
is told the areal density.

MEASURED, THIS WAS THE THING MAKING STRUCTURES DISAGREE. It used to be
count / (pi * rad^2) with rad the distance to the FARTHEST atom - an
extreme, so one long loop set it for the whole structure and the density,
which goes as 1/r^2, collapsed for the bulk nowhere near it. On Q5VSL9
the farthest CA is 77.9 A out against an RMS radius of 35.7.

Replacing the extreme with the RMS radius fixes that much, and measuring
what the shader actually NEEDS says to go further. Sweeping the gain
against the 2D pass on six structures from 75 to 311,880 segments, the
product the shader consumes - density x gain - comes out essentially
constant, while the measured density does not:

    1UBQ      75 seg   required product 0.173
    3CHY     127                        0.160
    1TIM     492                        0.181
    Q5VSL9   836                        0.187
    4UG0  17,448                        0.127
    3J3Q 311,880                        0.162

1.5x across the set, against 4.3x for the RMS density and 5.3x for the
old one. So the measurement was contributing the variance rather than
removing it, and the honest value is a constant. The occlusion estimate
already responds to crowding on its own - a tap in a crowded structure
hits something nearer - which is presumably why scaling it by crowding
a second time overshot.

tubeAOGain still multiplies this, so it stays the knob it was.
HOW MANY TIMES THE INSTANCE DATA HAS BEEN BUILT, for the probes: a
restore that quietly rebuilt would otherwise look identical.
```

### paintgl-tube-l979-rebuilt-every-frame-and-tha
Source: `src/cartoon/paintgl_tube.js:979-997` (19 lines archived)

```text
REBUILT EVERY FRAME, and that is not a compromise. The visible list,
the depth order and the occlusion shading are all decided upstream per
frame, so there is no view for which last frame's instances are still
right. It is one Float32Array of twelve floats per drawn segment - 480 KB
at ten thousand segments - against the thousands of arc and stroke
calls it replaces.
REBUILT WHEN IT CHANGES, NOT EVERY FRAME.

It used to be rebuilt every frame, on the reasoning that the visible
list, the depth order and the occlusion shading are decided per frame
upstream. Two of those three are no longer true and the third never
was: the GPU sorts with a depth buffer, it computes its own occlusion
from a depth prepass, and the instance data - two model-space
endpoints, a radius in Angstrom, a colour and two cap flags - has
never contained a single view-dependent number. Turning the model
does not change one byte of it.

Measured on 4UG0: 18 ms of a 26 ms frame, every frame, to arrive at
the buffer that was already there.
```

### mol-l33-one-way-to-say-which-residue
Source: `src/core/mol.js:33-80` (48 lines archived)

```text
============================================================================
ONE WAY TO SAY WHICH RESIDUES
============================================================================

AT MODULE SCOPE IN core/mol.js, NOT IN THE EMBED. It started in
parts/embed.js because the embed was the only caller, and that put the
project's one way of naming residues inside a file the notebook and the
website do not load. Three things need it: the embed's verbs, contact
ENDPOINTS - which are an address of one residue and were drifting their own
key names - and eventually the web app, whose panel does this by hand.

Declared bare here, which is what core/mol.js's module scope is for: those
declarations ARE the interface (see CLAUDE.md, two kinds of file).

There were four, and no two agreed. setColor took {chain}/{positions}/{range}
on an object; select took a bare array of indices; setVisibility took Sets of
what STAYS plus a mode; and contacts named endpoints by chain and AUTHOR
RESIDUE NUMBER, which nothing else accepted at all. Four spellings of one
idea, each with its own edge cases, is most of what made this API hard to
hold - and the visibility one was documented backwards for a year without
anything noticing.

So: ONE selector, understood everywhere, resolved to a Set of position
indices. The forms are

    'B'                          a chain, by id
    [3, 4, 5]  /  new Set(...)   positions outright
    {chain: 'B'}                 the same, spelled out
    {positions: [3, 4, 5]}
    {range: [0, 20]}             positions 0..19, half open, as in Python
    {residues: [12, 13]}         AUTHOR residue numbers, what the file says
    {object: 'A', ...}           within that object, not the merged array
    {type: 'L'}                  ligands ('P' protein, 'N' nucleic)
    {near: sel}                  within 5 A of that, atom to atom
    {near: sel, angstroms: 8}    ...or another distance
    'all' / null                 everything drawn

KEYS COMBINE BY AND, index keys first: {chain: 'B', residues: [12, 13]} is
two residues of one chain, not a chain plus two residues. positions and range
union with each other because both name indices, then the chain and residue
tests narrow what is left.

🔴 positions AND residues ARE NOT THE SAME NUMBERS, and both are integers, so
nothing will tell you when you pass one for the other. A POSITION is an index
into what is drawn, counting from zero across every chain. A RESIDUE is the
number in the file - it starts wherever the depositor started, repeats across
chains and skips gaps. `residues` is here because contacts already worked
this way and there was no way to say it anywhere else.
```

### mol-l290-object-only-means-anything
Source: `src/core/mol.js:290-327` (38 lines archived)

```text
'object' only means anything with more than one object merged in, and is what
'auto' resolves to there - see setCoords.

🔴 AT MODULE SCOPE, AND RETURNED AS IT STANDS WHERE THERE ARE NO CUSTOM
COLOURS. This was two array literals and a concat per call, and the call is
inside resolveColorHierarchy's applySpec - which runs up to six times per
POSITION. On a capsid that is twelve million rebuilds of a constant list, and
it cost 208 ms of a load.

Not memoised against window.py2dmol_customColors, deliberately: that is a
user-facing extension point and nothing stops it being MUTATED rather than
reassigned, so a cache keyed on its identity would go stale in exactly the
way this codebase has already been bitten by three times. Where it is absent
- which is almost always - there is nothing to build.
🔴 LEFT EXACTLY AS IT WAS, AND THAT IS A MEASUREMENT RATHER THAN NEGLECT.

The profile puts 208 ms here on a capsid load, because resolveColorHierarchy
runs per POSITION and its applySpec asks this on every string spec. Two ways
to make it cheaper were tried and BOTH were worse:

  the list at module scope, returned frozen where there are no custom
  colours - avoids the two literals and the concat, and cost 537 ms. The
  `typeof window` and the global property read are slower than letting V8
  allocate a small literal array it can see the lifetime of.

  the answer hoisted to the top of resolveColorHierarchy - one call per
  position instead of up to six. 318 ms, because applySpec sees a string
  about once per position anyway, so it bought nothing and cost the calls
  where no spec exists at all.

Restored, and 211 ms - the number it started at. A memo per resolution is
still in the history if anyone wants it; it measured as noise.

🔴 AND IT CANNOT USE A MODULE-LEVEL CONSTANT EVEN IF SOMEONE WANTS TO.
tests/interaction.js LIFTS this function on its own - L.topFunction pulls
the source out and evals it into a sandbox - so a const beside it is not
there, and the attempt failed two node tests with
"BUILTIN_COLOR_MODES is not defined".
```

### mol-l382-the-vocabulary-at-module-sc
Source: `src/core/mol.js:382-398` (17 lines archived)

```text
============================================================================
THE VOCABULARY, at module scope.
============================================================================
Vector maths, the colour palettes and their converters, the colour-resolution
hierarchy, the drawing constants and the config schema. All pure: no DOM, no
viewer, no state.

It lived inside initializePy2DmolViewer, which meant it was rebuilt on every
viewer and - the reason it moved - was invisible to any sibling file. A
method extracted from Pseudo3DRenderer into a file of its own cannot see a
local of the factory, and almost every method reaches one of these: hexToRgb,
Vec3, DEFAULT_CONFIG, a SHADOW_ constant. Hoisting them is what makes the
rest of the split possible.

Measured with tools/free_vars.js before the move: zero enclosing-scope
locals over all 607 lines, one global (getAllValidColorModes, already at
module scope here).
```

### mol-l466-selection-halo-painted-as-a
Source: `src/core/mol.js:466-483` (18 lines archived)

```text
SELECTION HALO. Painted as a translucent band OVER the finished drawing
rather than inked into the geometry, so it does not go behind anything.
The old indicator was part of the depth sort - a selected residue on the
far side of the molecule was hidden by everything in front of it, which
is exactly when you most need to see where it is.
The SAME yellow the sequence viewer uses for its hover highlight
(rgba(255,255,0) in panels/seq.js), so pointing at a residue there and
selecting it here read as the same colour of feedback rather than two
different signals. Lower alpha than the hover: this one lies over the
structure and has to leave it legible, where hover marks bare canvas.
A side chain rides the ligand path but is part of its residue, so it is
drawn heavier than a ligand - and thinner than the backbone it hangs off,
so the backbone still reads as the main line.

An ABSOLUTE baseline, on the same scale as TYPE_BASELINES ('P' is 1.0),
rather than a multiplier on the ligand's 0.4: this number is the thing
anyone would want to tune, and expressing it as a boost meant retuning
the LIGAND width would silently move side chains with it.
```

### mol-l526-how-far-the-band-reaches-pas
Source: `src/core/mol.js:526-555` (30 lines archived)

```text
HOW FAR THE BAND REACHES PAST THE GEOMETRY, as a multiple of what is
drawn rather than a number of pixels.

It was a flat 7 px, which is a band around the ribbon at the zoom the
number was chosen at and a stripe with a ribbon inside it anywhere else:
zoomed out on 1TIM the drawn radius is 2 px and the band was 18 px wide -
four and a half times the thing it was marking - and on a structure big
enough to pin the radius at its floor (3J3Q) it was 18 px at every zoom.

PROPORTION, AND NOTHING ELSE. The band is 1.3 x the radius of whatever
it marks, so a highlight looks the same at every zoom and on every kind
of thing - and the two clamps that used to bound it were exactly where it
stopped doing that:

  the FLOOR was added to the margin, so a small mark got a band far wider
  than its proportion - 2.5 px around a 1.7 px zinc, which is why a
  selected metal started out looking too heavy;
  the CEILING held the margin at 14 px, so a big mark stopped growing -
  2.30x the radius at 7 px and 1.52x at 27, which is why it then refused
  to keep up on the way in.

Between the two it was proportional only in the middle, which is where a
ribbon happens to live (2-7 px) - so the rule looked right for years and
was wrong for the first thing drawn at a size of its own.

What survives is a floor on the WHOLE BAND rather than on the margin: a
hairline still has to be markable, and 2.5 px of band around a half-pixel
strand does that without touching anything bigger. Nothing else needs a
bound - a band around a big thing is big, and that is what proportion
means. The default view is unchanged either way (12.5 px, as before).
```

### mol-l606-and-the-picker-s-own-colo
Source: `src/core/mol.js:606-621` (16 lines archived)

```text
...AND THE PICKER'S OWN COLOURS ARE PyMOL'S, ORGANISED AS PyMOL ORGANISES
THEM: one ROW PER FAMILY, each running its own shades - reds, greens, blues,
yellows, magentas, cyans, oranges, tints, grays. That is the structure of
PyMOL's colour menu (`all_colors_list` in modules/pymol/menu.py) and these
are its values (`reg_named_color` in layer1/Color.cpp), the greys from its
own `grey<NN> = NN/99` loop.

It used to be the CHAIN CYCLE - the 40 colours PyMOL hands to chains, in the
order it hands them, which is deliberately unlike itself from one entry to
the next so that neighbouring chains contrast. As a chain palette that is
exactly right and it still is one; as a grid to pick from it was confetti,
and finding "a darker red" meant reading all 43 squares. The two lists
answer different questions, which is why they are now two lists.

The rows are what src/app/main.js draws, one <div> each, so the layout is
the data - nothing there had to change.
```

### mol-l713-a-dichromat-has-roughly-two
Source: `src/core/mol.js:713-728` (16 lines archived)

```text
A dichromat has roughly TWO usable dimensions - luminance and the
blue-yellow axis - and the ordinary colourblind ramp is a LINE
along one of them. A line cannot close: running blue to yellow
and back would give every colour twice over. Hue alone therefore
cannot make a cyclic ramp that a dichromat can read.

A closed LOOP in that plane can. Blue to yellow on the way out at
high lightness, yellow to blue on the way back at low lightness,
so position round the ring is (blue-yellow, light-dark) and every
point is unique. Simulated against deuteranopia, protanopia and
tritanopia, the closest pair more than a sixth of the ring apart
scores 0.105 / 0.130 / 0.041 - better on every axis than the
straight ramp this replaces (0.057 / 0.078 / 0.008), because the
loop uses a second dimension the line left idle. The amplitude
below is the measured optimum; more lightness helps tritanopes
and costs the far more common red-green cases.
```

### mol-l1068-normalize-legacy-flat-config
Source: `src/core/mol.js:1068-1083` (16 lines archived)

```text
Normalize legacy flat configs into the nested structure expected by the renderer
THE NAMES A CALLER USES, AND THE PAIR THEY MEAN.

Inside, a look is a STYLE (which draw path: the backbone trace, or the
cartoon) and a PRESET (which profile the cartoon draws with). That split is
real and stays - they are different questions, and setPreset only makes sense
for one of the two paths.

It is not a distinction a caller should have to hold. `cartoon` on its own is
not a look at all: setStyle('cartoon') immediately delegates to
setPreset(stylePreset || 'richardson'), so choosing it means choosing a
preset with extra steps - and having to keep two fields agreeing is what let
a viewer report richardson and draw ribbon for as long as both existed.

So the API takes ONE name from a flat list, and this is where it becomes a
pair. 'cartoon' is still accepted and still means richardson.
```

### mol-l1132-a-look-carries-its-page-and
Source: `src/core/mol.js:1132-1148` (17 lines archived)

```text
A LOOK CARRIES ITS PAGE, AND THE CONFIG PATH WAS THE ONE THAT
MISSED IT. `3d` is solid shaded geometry meant to be seen on
black, and _applyLookBackground says so - but that runs from
setStyle and setPreset only, and a viewer built from a config
never calls either. So py2Dmol.show({style: '3d'}) came up as
solid geometry on white paper, which is the one background it is
not drawn for. viewer.py already worked around this in Python
("bg = black if is3d"); this is the same rule one layer down, so
the embed and the notebook agree without either restating it.

AN EXPLICIT bg STILL WINS, which is why the default is computed
here rather than assigned in the constructor: by the time the
renderer reads this field, 'white' from a caller and 'white' from
a default are the same string.
...the EFFECTIVE preset, because an outright `preset` beats the
one the style name implies (see _rawPreset below) - so
{style: 'ribbon', preset: '3d'} is a 3d look and gets 3d's page.
```

### mol-l1165-the-backend-and-it-was-miss
Source: `src/core/mol.js:1165-1182` (18 lines archived)

```text
THE BACKEND, AND IT WAS MISSING FROM THIS LIST.

This block is rebuilt field by field, so a key absent from it is
a key thrown away - and `gpu` was absent. viewer.py sets
config["rendering"]["gpu"], the constructor reads
`config.rendering?.gpu === true`, and in between this function
dropped it: py2Dmol.view(gpu=True) turned nothing on, for as long
as the flag has existed. The carry-over loop below did not save
it either - that walks TOP-LEVEL keys, and `rendering` is already
in knownKeys.

The web app never noticed because it does not come through here:
src/app/main.js assigns renderer.useGPU straight from the
checkbox.

DEFAULTS TO OFF, and `=== true` in the constructor means only an
explicit true counts. A build with no WebGL2 painter must ask for
the GPU deliberately.
```

### mol-l1303-parts-of-pseudo3drenderer-th
Source: `src/core/mol.js:1303-1327` (25 lines archived)

```text
============================================================================
PARTS OF Pseudo3DRenderer THAT LIVE IN SIBLING FILES
============================================================================
A part file pushes `{name, proto, statics}` onto window.py2dmolMolParts and
this installs it. That is how a coherent block of methods - shadows, clip,
capture - can be its own file without the class being split in two.

WHY NOT JUST DECLARE THEM IN THE CLASS. Because the class is inside
initializePy2DmolViewer, one per viewer, and a sibling file at module scope
cannot reach into a closure. Installing onto the prototype from in here is
the only way round that which does not require hoisting the class - see the
commit that hoisted the vocabulary for why the class stays put.

defineProperties AND NOT Object.assign: assign READS a getter and copies its
value, which would turn `static get ELEMENT_COLORS()` from a fresh object per
access into one shared mutable table. Descriptors keep the getter a getter.

A DUPLICATE NAME IS AN ERROR, not a last-one-wins. Two parts defining the
same method is a merge accident, and the symptom - one of them silently not
running - is unfindable.

THE PARTS MUST ALL BE LOADED BEFORE THE FIRST VIEWER IS CREATED. The manifest
guarantees it by load order, and after the first install the array's `push`
is replaced with one that says so rather than accepting a part nobody will
ever apply.
```

### mol-l1602-width-is-a-shared-control
Source: `src/core/mol.js:1602-1617` (16 lines archived)

```text
Width is a SHARED control - ribbon uses it too - so a style switch
has to decide whether to impose the new style's preset on it. The
rule is "until the user says otherwise": a switch adopts the
preset, and stops doing so once the Width slider has been dragged.
Keying this off the CONFIG instead was wrong: both shipped pages
and every py2Dmol.view() send a width whether or not anyone chose
it, so richardson kept ribbon's 3.0 while taking every other
preset value.
WIDTH IS REMEMBERED PER STYLE. The slider is one control but it
is not one quantity: in tube it is the radius of the tube, in
cartoon it scales the ribbon. A width dragged in tube used to
follow the switch into cartoon and arrive as a ribbon several
times too wide - invisible until opening a second, smaller
structure started switching style on its own, and then it looked
like the tube's settings being copied into cartoon, which is
what it was.
```

### mol-l1619-same-idea-for-thickness-and
Source: `src/core/mol.js:1619-1635` (17 lines archived)

```text
Same idea for THICKNESS, and for the ligand's sake. The plain
cartoon preset sets thickness 0 because a flat ribbon is the look
it means; a ligand stick at 0 is not a thinner stick, it is a
sheet. So a ligand falls back to the richardson default whenever
the 0 came from a preset rather than from the user - see
cartoon/geom.js. Once the control has been touched, it is the
user's, 0 included.
The reader's own thickness needs no flag: cartoon/geom.js compares
the value with the look's own default, which is the whole of
"did a person ask for this". See thicknessIsChosen there.
...FROM THE LOOK, like every other style-owned default above it.
This was a bare 3.0, so a viewer built as richardson came up with
a 3.0 outline where the preset asks for 1.0 - "the outline states
the edge, it does not weigh it down" - while one SWITCHED to
richardson got the 1.0, because _applyLookDefaults reads the
table and this did not. Python sends the outline MODE and never a
width, so nothing else could have corrected it.
```

### mol-l1809-unified-selection-model-seq
Source: `src/core/mol.js:1809-1830` (22 lines archived)

```text
Unified selection model (sequence/chain + PAE)
positions: Set of position indices (0, 1, 2, ...) - one position per entry in frame data
chains: Set of chain IDs (empty => all chains)
heatmapBoxes: selection rectangles dragged on the heatmap panel,
  in RESIDUE space - {i_start,i_end,j_start,j_end}. Not cells: see
  cellsToResidues in src/panels/heatmap.js.
visibilityMode: 'default' = empty selection means "show all" (initial state)
               'explicit' = empty selection means "show nothing" (user cleared)
CLICK-SELECTION IS OFF UNLESS SOMETHING TURNS IT ON.

The Python path loads core/mol.js and the cartoon plugin and
nothing else - no sequence strip, no selection panel - so a click
there changed a selection with no way to see it, act on it or
clear it except by clicking the background again. Selection is
done in Python by scripting, which does not go through the mouse.

The web app turns it on when it wires the selection tools, so the
switch is owned by whoever can actually show the result - and
that is now a config key rather than "whichever shell happens to
have the markup", because parts/panel.js builds the panel for
all three. parts/ui.js reads the SAME flag to decide whether to
mount it, so the control and the gesture cannot disagree.
```

### mol-l2259-everything-the-cartoon-path
Source: `src/core/mol.js:2259-2292` (34 lines archived)

```text
Everything the cartoon path derives from the unrotated coordinates
goes stale whenever segments do. All three caches are keyed on
object|frame|n|overlay, which a live-mode replace() leaves
untouched, so the key alone cannot catch a coordinate swap:
  _cartoonSec   secondary structure assignment
  _cartoonPair  nucleic base pairing
  _ssColorSec   SS assignment behind the 'ss' color mode
  _cartoonLadder / _cartoonSheet  beta ladders, and the strand
                frames built on them

🔴 ...AND KEEP SSE ONCE MADE AN EXCEPTION HERE, WHERE DROPPING
THEM WAS THE WHOLE FAULT. The reasoning above is that the key -
object|frame|n - cannot catch a coordinate swap, so the caches
are cleared outright. That mode swapped in _topologyKey()
instead, which names the object, the drawn set, the side-chain
count and the position count and DELIBERATELY not the frame:
that is what
pinning the assignment means. A key that strong does not need the
blanket clear, and the blanket clear destroys it.

It mattered because _materialiseSidechains ends by calling this,
and it runs EVERY FRAME - side-chain indices are reissued each
time, so it cannot be skipped. So with side chains showing, the
secondary structure was re-derived from every frame's geometry
while the mode claimed to be holding it. Measured on
_traj_1tim.pdb between two frames: three intervals moved C -> H
and a fourth resubdivided, the ribbon went 1452 -> 1460 prims,
and the station table refused every step because its
face-to-station mapping had moved. The mode's own promise, broken
by its own cache invalidation.

Anything that genuinely changes the topology changes
_topologyKey() and misses on the key, which is the check these
caches already carry.
```

### mol-l2296-the-pairing-is-not-cleared-h
Source: `src/core/mol.js:2296-2324` (29 lines archived)

```text
🔴 THE PAIRING IS NOT CLEARED HERE, AND THAT IS THE SAME
LESSON THE PARAGRAPH ABOVE RECORDS. `_materialiseSidechains`
calls this EVERY FRAME, so a blanket clear re-predicts the
nucleic base pairing from every frame's geometry - and a
plate is emitted per PAIR, so the prim list and the station
mapping follow it. Measured on _traj_1ehz.pdb with side
chains showing and the positions and bonds identical on
every frame: 42, 42, 42, 36, 40, 40 pairs, and 3 of 9 steps
rebuilt. With the ribbon alone - where this clear does not
run per frame - the same trajectory held at 42.

`_cartoonPairKey` is `_topologyKey()` plus any forced
pairing (see the note in cartoon/geom.js) - which names what
is drawn, how it is merged and how long the array is, and
never the coordinates - so anything that genuinely changes
what is being drawn misses on the key by itself. What a
clear here would add is exactly what must not happen: a
re-prediction because the molecule MOVED.

🔴 AND THE OTHER FOUR WERE AUDITED RATHER THAN ASSUMED, which
is the question to ask of anything added to this block: does
this cache's own key already catch what the clear is for?
`_cartoonSec`, `_cartoonLadder`, `_cartoonSheet` and
`_ssColorSec` are all keyed on `secKey`, which HOLDS the
coordinates - they follow the fold on purpose, and for them
the clear is load-bearing for exactly the case the paragraph
above names: a live replace() that swaps coordinates under an
unchanged object|frame|n. Pairing was the only one in here
whose answer belongs to the molecule.
```

### mol-l2592-a-side-chain-is-not-a-ligand
Source: `src/core/mol.js:2592-2613` (22 lines archived)

```text
A SIDE CHAIN IS NOT A LIGAND, even though it is drawn as ligand
positions so the ligand machinery can build it. TYPE_BASELINES
gives 'L' a deliberately thin 0.4 - a ligand is a guest and
should not out-weigh the chain it sits in - but a side chain is
part of its residue, and at 0.4 it came out as a hairline hanging
off a full-width backbone. This is what "side chains do not work
in tube mode" looked like: they were drawn all along, just far
too faint to read as part of the structure. See SIDECHAIN_WIDTH.
...AND THE BOND THAT JOINS IT TO THE BACKBONE IS PART OF IT.

This asked for type 'L' as well, and the CA-CB bond is not: it
runs [owner, CB], the owner is a protein position, and the
segment builder takes the most restrictive of the two types - so
that one link came out 'P' and took the BACKBONE's full width
while every other bond in the same side chain took 0.5. Half the
side chain drawn at twice the weight of the rest of it, and
most visible in tube mode where the backbone is thickest.

Asked through _isSidechainSegment, which is the same question
the drawing and the visibility mask already ask, so the three
cannot drift apart again. Contacts never reach here - type 'C'
returns above.
```

### mol-l2704-draw-is-a-2d-effect-so-the
Source: `src/core/mol.js:2704-2718` (15 lines archived)

```text
DRAW IS A 2D EFFECT, so the frame has to be a 2D one.

The build-up is three layers in an illustrator's order - graphite
under-drawing, colour wash, ink line - revealed along the chain by
a pen whose pace follows the local curvature, and all of it is
canvas compositing in cartoon/geom.js. The GPU knows nothing
about it, so with the GPU on it simply drew the finished picture
and the animation ran invisibly: measured 33% of the way through a
build-up, the canvas held 99.5% of the finished ink.

The reveal itself would port (a pen position against each
instance's residue is one uniform and one comparison); the
watercolour is the work - off-register washes, bleed, grain. Until
someone does that, Draw takes the 2D path and hands it back when
it is switched off.
```

### mol-l3890-and-a-size-nobody-chose-i
Source: `src/core/mol.js:3890-3906` (17 lines archived)

```text
...AND A SIZE NOBODY CHOSE IS THE SAME KIND OF HOLD.

index.html keeps the viewer inside a `display: none` parent until
a structure arrives, so the container measures nothing and
parts/viewport.js sizes the canvas from config.display.size -
100x100 - and marks it provisional. The GPU painter has declined
that canvas since it was written ("do not build a mesh for a size
nobody chose"), which left the whole structure being painted by
the 2D path instead, at the wrong size, and thrown away when the
observer measures the real box a moment later. Measured on 1AOI,
1103 residues: 122 ms of a 440 ms load, for a picture that exists
for one animation frame at a seventh of its final width.

The flag is cleared by a REAL measurement and by nothing else,
and only index.html sets it - `cssSized` is opt-in markup, so an
embed and the notebook, which size the canvas themselves, never
see this branch. The frame they need still gets drawn.
```

### bonds-l96-the-ligand-bonds-the-rendere
Source: `src/io/bonds.js:96-130` (35 lines archived)

```text
============================================================================
THE LIGAND BONDS THE RENDERER FILLS IN, as functions the renderer and the
tests both call.

core/mol.js draws every bond a frame lists, and then, inside each ligand the
list does not fully describe, a bond between any two atoms closer than their
pair's limit above. So a frame's `bonds` need not be complete, and two
loaders that hand over different lists can still draw the same ligand. The
only way to tell whether they do is to ask the rule the renderer asks.
It lived inside setCoords, where nothing outside a browser could reach it;
tests/loaders.js compares the two loaders' frames in Node through these.

DISTANCE BONDING IS A GUESS, AND ONLY FILLS IN WHERE THE FILE SAID NOTHING.
A structure that carries its own connectivity - CONECT records, or a
chemical component definition - has already been believed; re-deriving the
same ligand from a cutoff can only agree with it or contradict it, and where
it contradicts, the file is right. A cutoff has no way to know a bond is
dative, or that two atoms sit close without being bonded. Measured on
4HHB's haem: dropping the guess loses O1A-O2A (1.54 A) and O1D-O2D (1.94 A),
the paired oxygens of a carboxylate, never bonded to each other, and gains
the four Fe-N coordinations (2.15-2.23 A, past the cutoff) plus two
stretched propionate C-C. Better both ways. On BEN (3PTB) and G3A (9FOG) the
two sets are identical.

The test is per LIGAND, not per structure: a file may name the bonds of one
ligand and say nothing about the next, and that next one still needs them
derived. And "described" means the whole ligand, not one atom of it.
_struct_conn records INTER-residue links - a metal coordination, a covalent
tether to the protein - so a haem whose file mentions only the Fe-His bond
would pass a does-any-atom-have-a-bond test and lose all 50 of its real
ones. So only bonds with BOTH ends inside the ligand count, and every atom
must have at least one. Partial connectivity falls through and is
supplemented by distance; the caller's dedupe keeps that from restating
what the list already said.
============================================================================
```

### math-l36-3x3-linear-algebra-so-this
Source: `src/io/math.js:36-51` (16 lines archived)

```text
============================================================================
3x3 LINEAR ALGEBRA, so this file needs no library
============================================================================
These five replaced numeric.js, a CDN script loaded on every page for one
routine: the SVD of a 3x3. Everything else it was used for here - a
transpose, two matrix products, a determinant - is four lines each.

svd3 is the only one with any depth. It eigendecomposes the symmetric matrix
H^T H by cyclic Jacobi rotations, which is exact for 3x3 in a handful of
sweeps, and recovers U from H V S^-1. It returns {U, S, V} with H = U S V^T
and S descending, which is the shape numeric.svd returned, so the two call
sites did not have to change.

A degenerate singular value (a flat or linear point cloud, which a structure
viewer meets constantly) leaves the corresponding column of U undetermined by
that formula; it is filled by completing the orthonormal basis instead.
```

### math-l541-construct-rotation-matrix-py
Source: `src/io/math.js:541-568` (28 lines archived)

```text
Construct rotation matrix
Python: a_aligned = a_cent @ v, where v has eigenvectors as COLUMNS
       v[:,0] = largest variance, v[:,1] = second, v[:,2] = smallest
       result[i][j] = sum(a_cent[i][k] * v[k][j])

Our renderer: screen_x = R[0][0]*x + R[0][1]*y + R[0][2]*z
              screen_y = R[1][0]*x + R[1][1]*y + R[1][2]*z
              So R[0] is x-axis direction, R[1] is y-axis direction

To match Python's rotation, we need R = v^T (transpose)
So if v has eigenvectors as columns, R should have them as rows
R[0] = first row = first column of v = first eigenvector
R[1] = second row = second column of v = second eigenvector

But wait - we want to map largest variance to longest screen axis
If isXLonger: R[0] should be largest variance eigenvector
If !isXLonger: R[1] should be largest variance eigenvector

Currently we're setting:
  if isXLonger: r0 = e1 (largest), r1 = e2 (second)
  if !isXLonger: r0 = e2 (second), r1 = e1 (largest)

Then R = [[r0[0], r1[0], r2[0]], [r0[1], r1[1], r2[1]], [r0[2], r1[2], r2[2]]]
So R[0] = r0, R[1] = r1

This should be correct! But all candidates show VarX > VarY...
Maybe the issue is that we're not actually using the right eigenvectors?
Or maybe the variance calculation is wrong?
```

### math-l570-construct-rotation-matrix-th
Source: `src/io/math.js:570-584` (15 lines archived)

```text
Construct rotation matrix
The renderer applies rotation as:
  out.x = m[0][0]*subX + m[0][1]*subY + m[0][2]*subZ
  out.y = m[1][0]*subX + m[1][1]*subY + m[1][2]*subZ
So m[0] is the x-axis direction, m[1] is the y-axis direction

We want:
  R[0] = x-axis direction = eigenvector we want on x-axis
  R[1] = y-axis direction = eigenvector we want on y-axis
  R[2] = z-axis direction = cross product

So R should be:
  R = [[r0[0], r0[1], r0[2]],    // Row 0 = x-axis
       [r1[0], r1[1], r1[2]],    // Row 1 = y-axis
       [r2[0], r2[1], r2[2]]]    // Row 2 = z-axis
```

### parse-l55-where-the-neighbours-are-so
Source: `src/io/parse.js:55-79` (25 lines archived)

```text
WHERE THE NEIGHBOURS ARE, so nobody has to look through everything to find
four of them.

isResidueConnected wants the residues in the same chain whose number is
within two of its own - at most four candidates - and used to find them by
walking the whole residue list. That is fine when a handful of residues ask.
7Y7A asks 8,830 times of a list 309,602 long, twice over, which is billions
of comparisons and a browser that never comes back. 3J3Q never showed it
because a capsid is standard residues nearly all the way down, and standard
residues answer without asking.

The index is cached on the array itself. Both callers build the list, sort
it and then only read it, so it cannot go stale underneath us; the length
check catches the case where someone starts.
====================================================================
RESIDUES GROUPED BY CHAIN, THE CHAINS IN THE ORDER THE FILE GIVES THEM

🔴 THIS LIST IS THE FRAME'S POSITION ORDER, NOT ONLY A NEIGHBOUR LIST. It
used to sort chains by `localeCompare`, for the neighbour checks - and the
loop that builds the frame walks the same array, so a file written B then A
was drawn A then B. A page that counts positions in its own file's order and
colours by them then lands on the wrong chain. The neighbour checks need
nothing from the order (residuesByChainSeq looks neighbours up by chain and
number), so the chains keep the file's order: each at its first appearance.
Within a chain residues stay sorted by number, as they always were.
```

### parse-l2091-sought-not-walked-this-is
Source: `src/io/parse.js:2091-2111` (21 lines archived)

```text
SOUGHT, NOT WALKED.

This is the pre-scan that finds the small metadata loops - struct_conn,
chem_comp, chem_comp_bond, the assembly operators. It used to read the
file from front to back, and on a capsid essentially all of that was
spent on the one loop it does not want: 2.4 million _atom_site rows,
each one tokenised just to learn how many tokens it had, so the walk
would still be in step when the loop ended.

It does not need to be in step with a loop it is not reading. The tags
it wants can be found directly, and String.indexOf over the flat text is
a different order of thing from a per-line walk: 242 MB in 30-70 ms per
tag. So each wanted category is sought, the header block around the hit
is recovered by walking BACKWARDS over the tag lines above it, and only
the rows of loops actually being read are ever tokenised. The 2.4 M rows
are not visited at all.

Consequence worth stating: the returned list now holds ONLY the loops
asked for. It used to carry a header-only entry for every other loop in
the file too, and nothing ever read them - `skipped` marked those and
had no consumer either.
```

### parse-l2414-crystallisation-additives-w
Source: `src/io/parse.js:2414-2438` (25 lines archived)

```text
CRYSTALLISATION ADDITIVES: what a structure carries because of how it was
GROWN rather than because of what it does.

Buffers, cryoprotectants, precipitants and the salts that come with them.
They are real atoms in the file and they are not what anyone opened the
structure to look at: a hen lysozyme comes with a dozen sulfates, and drawn
beside the one inhibitor that matters they are noise with the same weight.

A LIST OF CODES, WHICH IS A JUDGEMENT AND NOT A FACT. Everything here is
something these files are grown in, but a few of them are occasionally the
point - a sulfate IS the ligand in a sulfate transporter. So this is a
default and not a rule: the Filter Additives switch turns it off and every
atom comes back. What is DELIBERATELY ABSENT matters as much as what is
here, and the borderline cases are left visible on purpose:

  PO4  phosphate is a buffer AND half of biochemistry (4HHB carries one)
  BCT  bicarbonate is a standard additive AND a photosystem II cofactor
  SPM  spermine is a DNA crystallisation additive AND biologically real
  C8E  a detergent, which in a porin sits where the membrane lipid would
  metals - a zinc or a magnesium is structural far more often than not,
        and they are drawn at their own size and colour precisely so they
        can be read. Only the alkali/halide counter-ions below go.

Hiding a real cofactor is a worse failure than showing a sulfate, so where
it is a toss-up the atom stays.
```

### parse-cif-l1777-hand-the-browser-a-turn-so
Source: `src/io/parse_cif.js:1777-1796` (20 lines archived)

```text
Hand the browser a turn, so the bar it was just told about can actually be
painted before the next slice of work begins.

A PLAIN TIMER, and the two cleverer options were both tried and rejected.
Measured on a capsid, sampling the bar inside requestAnimationFrame - which
is what the screen actually got, rather than what style.width was set to:

  MessageChannel   the usual trick for dodging the ~4 ms timer clamp. A
                   stream of postMessage tasks gets serviced ahead of both
                   timers and rendering, so the load yields and the frame
                   still never comes: the last 700 ms painted nothing and
                   the bar's final visible value was 81%.
  scheduler.yield  continues at high priority, which throttles rendering to
                   about 18 fps however fine the slices are - 17 visible
                   steps over the load.
  setTimeout       36 fps, 37 visible steps. Costs the 4 ms clamp per yield,
                   which is why the slices above are megabytes and not
                   kilobytes: at 8 MB that is 30 yields, ~120 ms.

The bar exists to be watched. The one that lets the browser draw wins.
```

### parse-pdb-l175-conect-is-fixed-width-the-r
Source: `src/io/parse_pdb.js:175-190` (16 lines archived)

```text
CONECT is fixed-width: the record name in columns 1-6, this
atom's serial in 7-11, and up to FOUR partners in 12-16, 17-21,
22-26 and 27-31. Zero-based that is 6..11, then 11..16 and every
five after it.

🔴 THE PARTNERS STARTED AT 12, ONE COLUMN LATE, and `trim()` hid
it for nine thousand nine hundred and ninety-nine atoms. A field
is RIGHT-justified, so a serial of four digits or fewer sits at
12..16 with a space in front and reading 12..17 gives the same
number with a space after it. At five digits there is no padding
left: `12346` written at 11..16 is read as `23461` - the leading
digit of the serial dropped and the first digit of the NEXT
partner picked up. What comes back is a bond to an atom that is
usually not there (dropped in silence) and occasionally is
(drawn between the wrong two atoms). Every structure past 9,999
atoms, which is most of the ones that carry CONECT at all.
```

### parse-pdb-l316-parsing-in-slices-you-can-s
Source: `src/io/parse_pdb.js:316-339` (24 lines archived)

```text
PARSING, IN SLICES YOU CAN STOP BETWEEN.

The body below is a generator so the same code can be drained two ways: all
at once by parseCIF, which is what the tests and any synchronous caller
want, or a slice at a time by parseCIFAsync, which hands control back to the
browser between slices so the tab stays alive and the progress line can move
on something real - the cursor's position in the file, not a timer.

It yields a number in [0,1]: how much of the text the atom walk has passed.
A slice is a fixed number of BYTES rather than of rows, since that is what
the fraction is measured in and what makes each slice take about the same
time.
HOW OFTEN THE BAR CAN MOVE, which is the same question as how much the
smoothness costs. Every yield lets the browser produce a frame, and a frame
on this page is not free. Measured end to end on a 242 MB capsid through the
real fetch button, counting the DISTINCT values the bar actually showed at
frame time:

  3 MB slices, timer yield    47 steps   3,650 ms
  12 MB slices, timer yield   34 steps   3,225 ms
  8 MB slices, scheduler.yield 17 steps  3,125 ms

12 MB is a step roughly every 90 ms - plainly moving - for about 100 ms over
the cheapest option that still yields at all.
```

### sidechains-l80-names-that-mean-the-same-ato
Source: `src/io/sidechains.js:80-99` (20 lines archived)

```text
NAMES THAT MEAN THE SAME ATOM. The table is written in PDB v3 names, and
older files use v2 for a handful of heavy atoms - isoleucine's terminal
carbon is CD1 in v3 and CD in v2, and selenomethionine's selenium is written
both SE and SED. Without this an ILE from a v2 file loses its CD1 bond and
the tip comes away. Symmetric pairs that merely swap between files - ASP's
OD1/OD2, PHE's CD1/CD2 - need nothing here: both bond to the same parent, so
which is which does not change the connectivity.
...AND THE SAME FOR A BASE, from the chemistry rather than from distances.

The anchor is C4' (the trace atom the position was taken from), and the two
sugar atoms that carry the base come with it: C4'-O4'-C1' are real bonds and
they are what puts the ring where it belongs. Everything after C1' is the
base itself.

Written out for the same reason the protein table is: a distance rule has to
be tuned between the shortest bond and the shortest non-bond, and it gets
both wrong on refined-but-scattered geometry - a ring that misses one bond
draws as an open chain, and a base with an unmodelled atom draws a bond
across the hole. Purines and pyrimidines here, DNA and RNA both; anything
else (a modified base) still falls to the distance rule.
```

### sidechains-l138-where-a-bond-stops-being-a-b
Source: `src/io/sidechains.js:138-172` (35 lines archived)

```text
WHERE A BOND STOPS BEING A BOND.

Ideal side-chain bonds run 1.43 (C-O) to 1.81 (C-S), so a 1.9 cutoff looks
generous - and is not. Refined geometry scatters, and older structures
scatter further: on 4HHB, 69 atoms came out with no bond at all, their
nearest neighbour sitting at 1.90-1.94 A. CA-CB, CD-CE, CE-NZ - real bonds,
just long. Each drew as an isolated sphere beside a gap.

The ceiling is the shortest NON-bonded distance in a residue: two atoms one
bond apart from a common neighbour. Tetrahedral that is 2*1.53*sin(54.75) =
2.50 A, aromatic 2*1.39*sin(60) = 2.41 A. Measured over 25,946 side-chain
atoms, atoms with an impossible number of neighbours stay flat to 2.10 and
then break sharply - 3 at 1.90, 6 at 2.10, 109 at 2.20, 3004 at 2.40 - so a
single threshold cannot both catch a 2.2 A bond and avoid inventing them.

So there are TWO numbers. The threshold below is deliberately tight, tight
enough that it never bonds a 1,3 pair; what it misses is repaired afterwards
by joining each detached fragment to the rest through its single SHORTEST
link (see the reachability pass). One shortest link per fragment cannot
over-coordinate anything, which is what lets the repair reach further than
the threshold safely.

The repair also makes this threshold uncritical: 1.9, 2.0 and 2.1 all give
the identical table on 4HHB, because whatever the threshold misses the
repair puts back. It is the repair's reach below that decides the answer,
which is where the tests are pointed.
A NUCLEOTIDE'S BACKBONE, for the same job: everything the table must NOT
carry. What is left is the base ring plus the two sugar atoms that hold it -
O4' and C1' - so the drawn chain runs C4'(the trace position) - O4' - C1' -
N9/N1 - ring, and every stick in it is a real bond. Dropping O4' as well
would leave the base to be anchored straight to C4', which is 3.9 A of
nothing through the middle of the sugar.

Both spellings: PDB v2 wrote the primes as asterisks (C1*, O4*) and plenty
of files still do.
```

### heatmap-l68-what-a-map-is-a-byte-codec
Source: `src/panels/heatmap.js:68-91` (24 lines archived)

```text
============================================================================
WHAT A MAP IS: A BYTE CODEC AND A RAMP
============================================================================
This panel draws an N x N matrix over residues, one BYTE per cell, and
everything else it does - the drag, the cells/residues crossing, the chain
rules, the dim mask, the selection outlines - is about that shape and not
about what the numbers mean. Only two things were ever PAE: how a value
becomes a byte, and what colour a byte is.

`vmin`/`vmax` are that codec: a byte is the position between them, so
`byte = round((value - vmin) / (vmax - vmin) * 255)`. PAE is 0 - 31.875 A,
a sixteenth of an Angstrom a byte - and both PAE ramps clamp at 30, so the
top fifteen bytes are one colour. That is the behaviour there has always
been and it is reproduced here exactly. A MAP MAY STATE ITS OWN, along
with `colors` (stops) and `xlabel`/`ylabel`; all of them beat the registry
entry for its key, which is what makes the panel configurable without
editing this file. The tab's NAME is the key - see labelFor.

`ramp` takes the DECODED value, in the map's own units, which is what lets
getPAEColor stay written the way it was written. It is also handed the
viewer's colour mode - and PAE'S RAMP IS THE ONLY ONE THAT MAY READ IT.
Picking the DeepMind green because the structure is coloured DeepMind-style
is a statement about predicted aligned error; a probability inherits none
of it.
```

### heatmap-l264-shaped-like-a-browser-tab-r
Source: `src/panels/heatmap.js:264-278` (15 lines archived)

```text
SHAPED LIKE A BROWSER TAB: rounded on top only and no bottom border, so it
sits ON the plot's top edge and reads as attached to it. That says "this is
the one you are looking at" from the SHAPE; the pills this replaced said it
only through fill, which gets weaker the more tabs there are.
NO BAR LINE UNDER IT: the strip carried a hairline for the active tab to
merge into, and across a plot that is a rule drawn over the data for no
reason - the tab's own outline is the whole cue. The active fill is the
panel's white, which every shell gives the container.
🔴 A TAB HAS TO LOOK LIKE ONE, WHICH MEANS A BASELINE IT BREAKS THROUGH.
These were a white chip on a white panel with a #dcdcdc hairline, which is
almost invisible - the reader could not tell there were two maps, let alone
which was showing. The strip now carries a bottom rule and the ACTIVE tab
overlaps it by a pixel (margin-bottom: -1px, no bottom border, white fill),
so it reads as continuous with the plot while the others sit behind the
line. That is the oldest tab idiom there is and it needs no colour.
```

### heatmap-l775-and-an-empty-set-is-the-same
Source: `src/panels/heatmap.js:775-791` (17 lines archived)

```text
🔴 AND AN EMPTY SET IS THE SAME CASE, WHICH THE TEST ABOVE CANNOT
SEE. `entry` is null when there are no maps at all, so `same` is
false on every call and a structure with no PAE ran _selectMap,
_loadMatrix and a full relayout on every frame of every trajectory -
a forced layout and a canvas resize per step for a panel that is not
on screen. Measured on _traj_1tim.pdb: 60 relayouts over 30 steps
(setFrame asks twice - _loadFrameData and setFrame itself), 0.23 ms
a step, 1.7% of the step in a sampling profile.

`_emptied` rather than `!previous`, because the FIRST empty call has
work to do: it is what clears a matrix left by the object before.
Once the panel holds nothing, being handed nothing again is a no-op.

🔴 AND IT ASKS `previous` AS WELL AS THE FLAG, because setData()
writes `this.maps` without coming through here: a direct
setData(bytes) followed by setMaps({}) must still clear, and it is
`previous` being non-null that says so.
```

### heatmap-l1424-and-the-chain-array-has-to-b
Source: `src/panels/heatmap.js:1424-1454` (31 lines archived)

```text
🔴 AND THE CHAIN ARRAY HAS TO BE THIS MATRIX'S. `renderer.chains`
belongs to whatever is DRAWN, and a map can be on screen while it
is not: a fold's trunk shows a contact map for the sequence being
folded, over an object that still holds the PREVIOUS fold - so a
longer stale array was walked and its boundaries ruled across a
smaller matrix. Reported as chain lines from previous objects, of
a different length, bleeding through the intermediate maps.

The guard below only stopped the walk running off the END of the
array, which is the case where the stale one is SHORTER; a longer
one indexed cleanly and drew nonsense.

Unmerged, the array covers exactly the matrix's residues, so
spanning it means being exactly as long; merged, it covers every
source and this object starts at `off`, so the most that can be
asked is that it reaches. Not a guess in either case: a boundary
list that does not span the picture is not the picture's.
🔴 AND THE COUNT IS `_baseCount`, NOT `chains.length`. The chain
array is per POSITION, and showing side chains APPENDS positions -
so an exact comparison against its length switched the lines off
for every structure with its side chains out, which is a different
bug of the same size. `_baseCount` is the positions before those
were materialised, which is the residue count this matrix is in.
🔴 AND THE ARRAY IS ASKED AS WELL AS THE DRAWING, because a map can
be on screen before there IS a drawing: a fold's intermediate
contact map is the sequence being folded, the object it opened is
still empty, and the page writes that sequence's chain ids straight
onto the renderer. `_baseCount()` is then 0 and the array is exactly
the matrix - so asking the drawing alone took the boundaries off
every intermediate map. Reported as losing the lines between chains
during intermediate contact map views.
```

### heatmap-l1639-painted-now-not-next-frame
Source: `src/panels/heatmap.js:1639-1663` (25 lines archived)

```text
🔴 PAINTED NOW, NOT NEXT FRAME, BECAUSE THE LINE THAT RESIZED IT
ALREADY WIPED IT. Assigning `canvas.width` resets the backing
store, and this context is `alpha: false` (see the constructor),
so what it resets TO is opaque BLACK - not transparent. A
scheduled render paints it on the next animation frame, and
between the two the panel composites as a black rectangle.

Reported as the big viewer going black for a brief second when
the layout switches from one slot to two. Every one of those
resizes this canvas: the reveal at the start of a fold, a slot
switch, a drag of the divider, a window resize. Caught on a real
headed Chrome by screencasting a live fold at 30 frames a second
- one frame of 592, the big slot 100% black, at the moment the
trunk's contact map took it.

🔴 AND THE GAP IS A FRAME ONLY WHEN THE PAGE IS IDLE. During a
fold the main thread is running inference, so the rAF that
scheduleRender waits for can be hundreds of milliseconds away -
which is why it reads as a second rather than a flicker, and why
it shows up in LocalFold and not in a quiet page.

The fix is not a paper-coloured background under the canvas, nor
dropping `alpha: false`: both leave the canvas unpainted and
merely change what shows through. The rule is that a canvas is
never left cleared - the resize and the paint are one act.
```

### msa-l207-paired-alignments-one-query
Source: `src/panels/msa.js:207-228` (22 lines archived)

```text
============================================================================
PAIRED ALIGNMENTS: ONE QUERY, SEVERAL CHAINS
============================================================================

A multimer alignment is the chains' queries concatenated, and row s is one
organism ACROSS all of them - which is the statement the whole thing
exists to make, and the one that dies the moment the alignment is cut
into per-chain pieces. `msaData.chainBlocks` is where each chain's
columns are: [{chain, start, end, seqStart, length}], half-open, in query
columns. Absent means an ordinary single-chain alignment and every rule
below is the arithmetic that was already here.

🔴 AND COVERAGE AND IDENTITY ARE MEASURED OVER THE BLOCKS A ROW OCCUPIES,
NOT OVER THE WHOLE WIDTH. Half the rows of a paired MSA are UNPAIRED by
construction - they are one chain's homolog with the other chain's
columns all gaps - so on the full width a two-chain alignment scores
every one of them at most 0.5, and the coverage filter's DEFAULT of 0.5
deletes the entire unpaired block. The staircase that is the picture
people come here for would be filtered away before it was drawn. Scored
over its own blocks, a row scores exactly what it would have scored in
that chain's own alignment, which is what keeps the filter meaning the
same thing either side of the split.
```

### msa-l253-pairing-per-chain-alignments
Source: `src/panels/msa.js:253-270` (18 lines archived)

```text
============================================================================
PAIRING PER-CHAIN ALIGNMENTS BY SPECIES
============================================================================

🔴 THE ALPHAFOLD 3 SERVER SHIPS ITS PAIRING AS FOUR FILES, AND THEY ARE
NOT ROW-ALIGNED. A download carries `*_paired_msa_chains_a.a3m` and
`*_paired_msa_chains_b.a3m` beside the unpaired pair, and the obvious
reading - row s of one is row s of the other - is wrong: measured on a
two-chain job they are 1,849 and 933 rows and their species differ from
the first row down. The pairing is expressed in the HEADERS, as the
UniProt organism id, and it is recovered the way AlphaFold's own
featuriser recovers it (`pair_msa_sequences` matches on species).

What comes out is the same concatenated alignment a ColabFold complex
search returns - query row, paired rows, then the unpaired ones block
diagonally - so everything downstream (the boundaries, the paired-first
ordering, the block-aware scores, the chain-aware selection) is the code
that was already here.
```

### msa-l2848-the-parent-s-own-numbers-sl
Source: `src/panels/msa.js:2848-2863` (16 lines archived)

```text
THE PARENT'S OWN NUMBERS, SLICED - not recomputed.

A copy has to show the same conservation for a residue as the
structure it was cut from, or the same residue reads two ways in
two windows. Recomputing cannot do that: the parent's entropy is
over the sequences that pass the coverage cutoff, coverage is
non-gap over LENGTH, and the copy's length is the selection - so
a different set passes and the numbers move. Counting all
sequences instead put residue 105 of AF-P0A8I3 at 0.2881 in a
copy where the parent read 0.2569; filtering on the copy's own
columns fixed that for one copy and broke it again for a copy of
a copy, by 0.045.

Taking the columns the parent already computed is exact at any
depth and needs no sequences at all. They are still carried, so
moving the copy's own sliders recomputes from them as usual.
```

### msa-data-l309-the-paired-block-built-the
Source: `src/panels/msa_data.js:309-324` (16 lines archived)

```text
THE PAIRED BLOCK, built the way AlphaFold builds it
(`model/msa_pairing.py: create_paired_features`). Four rules, and
each of them changes the picture:

 1. A species has to appear in AT LEAST TWO chains, not in all of
    them - on three chains a species in two of them still pairs, and
    the third gets a row of gaps.
 2. Within a species, rows pair IN FILE ORDER - the first hit of a
    species in one chain against the first in the other - and the
    block is cropped to the smallest number of hits any chain that
    HAS the species contributed, at most MAX_HITS_PER_SPECIES.
 3. Species appearing in more chains rank first.
 4. Inside that, rows rank by the PRODUCT of their positions in each
    chain's own file, ascending, so a pair that is near the top of
    both alignments comes before one that is near the top of one.
    A chain with no hit for the species contributes 1.
```

### plddt-l259-x-axis-friendly-residue-num
Source: `src/panels/plddt.js:259-274` (16 lines archived)

```text
X AXIS: FRIENDLY RESIDUE NUMBERS, PER CHAIN.

The ticks are chosen in RESIDUE-NUMBER space, not index space, so
they land on round numbers a reader would have picked - 10, 20, 30 -
and per CHAIN, because numbering restarts at every one of them: a
single axis across two chains would have to count through B's
residue 1 as though it came after A's last.

The step is a power of ten times 1, 2 or 5, so a short chain reads
1,2,3, a domain reads 10,20,30 and a ribosomal protein reads
100,200,300, with the count falling as the box narrows.

🔴 AND THE LABEL IS THE NUMBER THAT IS THERE. Where numbering has a
GAP the tick goes to the first residue at or past the round number
and is labelled with what that residue actually is - so a plot never
claims a residue the structure does not contain.
```

### seq-l160-a-residue-whose-letter-chang
Source: `src/panels/seq.js:160-175` (16 lines archived)

```text
============================================================================
A RESIDUE WHOSE LETTER CHANGED FLASHES.

A designed sequence changes frame by frame - a hunt's cycles, a trajectory
of mutations - and the strip used to swap the letters in silence, so the
one thing worth seeing (which residues moved) had to be found by reading
two rows against each other. Every build remembers each residue's letter by
object, chain and number; the next build's differences light up and fade
over FLASH_MS. Keyed on the residue and not the position index, because an
index is the renderer's and shifts when anything before it does.

The first build after clear(), an empty strip, or a replaced object
instance remembers and flashes nothing: those mean the structure under the
strip is a different one, and every letter of a new structure is not a
change.
============================================================================
```

### seq-l826-what-the-build-below-actuall
Source: `src/panels/seq.js:826-856` (31 lines archived)

```text
🔴 WHAT THE BUILD BELOW ACTUALLY READS, HASHED - not which frame it came
from. The strip used to be keyed on `frameIndex`, so every step of a
trajectory rebuilt it: a new canvas, a new layout, 494 cells re-measured
and re-drawn, for a strip whose letters had not moved. Nothing the build
reads is per-frame (grep `section.` between the guard and the end of the
build: entries, boundaries, chainSequenceTypes, ligandGroups, name,
hasPositionNames), and what IS per-frame - the colours and the selection
- is applied by the two calls the guard makes instead.

🔴 THE KEY IS ASKED FOR SEPARATELY AND IN CONSTANT TIME. Everything
above is a deterministic function of position_names, chains,
residue_numbers and position_types plus `n` and the offset - the entries,
their order, the boundaries and the per-chain sequence types alike - so
sectionKeyOf answers the whole question from those four identities
without materialising a single entry.

The first version hashed every entry's chain, residue name, number, index
and type, character by character. On a capsid that is 2,081,520 entries,
and `mix` and `mixStr` came to 3.7% of a 12.9 s load - a cost this file
introduced while removing a larger one.

🔴 IT ONLY WORKS BECAUSE addFrame SHARES THOSE ARRAYS between the frames
of a trajectory (see tests/frame_share.py). Before that, every frame
carried its own equal-but-distinct copies and identity would have said
"different" on every step, which is the answer this key exists to avoid.

🔴 AND THE FOUR TERMS ARE NECESSARY TOGETHER AND UNFALSIFIABLE APART.
Dropping any one of them leaves every gate passing, because the cases
they run - a trajectory of one molecule, then a different structure -
move all four at once or none. They are all here because the entries read
all four, not because anything proves each one.
```

### seq-l915-the-strip-s-own-buttons-are
Source: `src/panels/seq.js:915-930` (16 lines archived)

```text
============================================================================
🔴 THE STRIP'S OWN BUTTONS ARE WIRED HERE, NOT BY THE APP.

Select all, Unselect and Invert sit in the strip's header (#selectAllResidues,
#clearAllResidues, #invertSelection) and this file enables and disables them,
but their listeners were in src/app/main.js's initializeApp - so a host that
mounts the strip itself (the markup beside its own viewer, the renderer
through setCallbacks) got three buttons that greyed and un-greyed correctly
and did nothing when pressed, and had to write the same three handlers out
again. They act on the renderer `getRenderer` names, through the selection
setters, so a host's viewer and the website's are the same case.

Wired once per element (a build is frequent and a second listener is a second
selection change), at the first build - the earliest moment a renderer can
exist - and on load for a page whose buttons are there before any structure.
============================================================================
```

### seq-l1006-the-strip-is-a-bitmap-and-it
Source: `src/panels/seq.js:1006-1025` (20 lines archived)

```text
============================================================================
🔴 THE STRIP IS A BITMAP AND ITS BOX IS FLUID NOW.

The canvas is laid out at `width: 100%` and its backing store is sized once,
from the container width measured AT BUILD TIME. While the page was a fixed
948px those could not disagree. Fluid, they disagree the moment anything
resizes - a rotated phone, a dragged window, a panel opening - and the
browser simply scales the bitmap into the new box: measured on a 6MRR strip,
the horizontal scale ran 0.75x at 320px to 2.74x at 1200 while the vertical
stayed exactly 1.0. That is what "the letters are squished" is.

WIDTH ONLY, or this is an infinite loop: a rebuild sets the canvas HEIGHT
from the content it just laid out, which resizes this same element.

It rebuilds through buildSequenceViewDeferred so it inherits the two things
a rebuild has to do - forgetPositionState() at SCHEDULE time, because the
canvas the pointer is over is about to be destroyed and no mouseleave will
ever arrive, and the rAF coalescing that stops a drag-resize rebuilding
every frame.
============================================================================
```

### seq-l1191-is-this-the-same-strip-the
Source: `src/panels/seq.js:1191-1231` (41 lines archived)

```text
IS THIS THE SAME STRIP? The sections answer it completely: which
objects, which frame of each, and how many rows each came to - the
last of those is what changes when side chains appear or a Copy
renumbers something.

It used to compare the current object's frame with the one built
last, which meant that changing WHICH OBJECT IS EDITED rebuilt the
whole strip - a new canvas, losing the scroll position and any
element a caller was holding - to draw exactly the same rows with a
different heading marked.

🔴 AND IT IS THE CONTENT, NOT THE FRAME NUMBER. `frameIndex` in this key
meant every step of a trajectory was a different strip - and a
trajectory's frames are the same molecule, so the rebuilt strip was
letter for letter the one it replaced. sectionKeyOf keys on exactly what
the build reads (see buildObjectSection); the per-frame part, which is
the colouring and the selection, is what the two calls below apply.
Measured on _traj_1tim.pdb, 494 residues: 1.29 ms a step, one build a
step, and the strip's scroll position thrown away on each.

🔴 AND THE BOX IS AN INPUT TOO, WHICH THE DEAD GUARD WAS HIDING. The
layout below divides the container's width into characters per line, so
the same letters in a narrower box are a DIFFERENT strip - and while the
early-out could never fire, every resize rebuilt by accident. With it
alive, a resize that is not in this key leaves a bitmap of the old width
stretched across the new box: tests/mobile_layout.py caught exactly that,
at 0.78x, 1.40x and 2.57x. `sequenceObservedWidth` is what the resize
observer already maintains, so this costs no layout read of its own.
The mode is here for the same reason - it changes what the rows contain.
...and before the FIRST build there is no observer to have measured it.
Left at its initial 0 the first key would name a width the strip was
never laid out at, and the next call would rebuild once to correct it -
harmless, and it shows up as a rebuild in tests/panel_idle.py, which is
reason enough not to have it. One layout read, once, and never again:
the observer owns the number from here on.

🔴 AND THE KEY IS ASKED BEFORE THE SECTIONS ARE BUILT, not after. Every
term of it comes from array identities and two numbers, so it costs
nothing - while BUILDING the sections to ask is 2,081,520 entry objects
on a capsid and 3,348 on every step of a 9FOG trajectory, thrown away
the moment the key matches.
```

### seq-l1723-how-many-lines-the-strip-sho
Source: `src/panels/seq.js:1723-1740` (18 lines archived)

```text
========================================================================
HOW MANY LINES THE STRIP SHOWS, and 🔴 A FIXED COUNT IS THE WRONG CEILING.

32 lines is width-independent, and the number of lines a sequence needs
is not: narrow the box and each line holds fewer residues, so it takes
MORE lines - the strip grows exactly as the screen it has to fit gets
smaller. Measured on 4HHB, the box was 294px of a 1200px desktop (35% of
the viewport) and 544px on a 390px phone (64%), pinned at the 32-line
ceiling the whole way down.

The count is now whatever fits a quarter of the VIEWPORT, capped at 32
and floored at 8, so it shrinks with the thing it has to fit in. A phone
shows about 14 lines, a tall window still shows its 32, and the desktop
is untouched for anything that never reached the old ceiling - 4HHB needs
17 lines and gets them. The custom scrollbar already handles whatever
does not fit, so this costs scrolling and nothing else.
========================================================================
HOW MANY LINES WE SHOW is the setting; the height follows from it.
```

### seq-l2059-and-every-set-of-position
Source: `src/panels/seq.js:2059-2081` (23 lines archived)

```text
🔴 ...AND EVERY SET OF POSITION INDICES THIS MODULE IS HOLDING.

clear() runs on viewer disposal/reset when the structure under the
strip is gone (object switches go through buildView, which tracks
objectsData references in lastObjectRefs to suppress flashes across
replaced structures and empty strips). An index only
means a residue against the structure it was taken from. The hover
and the drag preview are sets of them, and neither was dropped:

  * `hoverAtoms` lives here and `renderer.highlightedAtoms` lives
    there, and the ONLY thing that ever took them back was a
    mousemove or a mouseleave on the strip's canvas. A rebuild
    DESTROYS that canvas (`innerHTML = ''`), so the mouseleave can
    never arrive: the last hover stayed lit over residues that now
    mean something else. Copy a selection, move the pointer up to a
    chain label, and part of the old selection is still marked -
    reported as an echo of past positions.
  * `previewByObject` is keyed by object NAME, so a preview survives
    the object that made it. That is right for a switch, where the
    object is unchanged, and wrong after a CUT, which removes
    residues from the source and renumbers what is left.

...through the one helper, which the rebuild calls too.
```

### seq-interact-l285-applies-to-chain-sequence
Source: `src/panels/seq_interact.js:285-303` (19 lines archived)

```text
=== Unified selection handlers (press → optional drag → release) ===
Applies to chain, sequence, and ligand. Chain toggles on release (no drag),
sequence/ligand preview during drag; commit on release.
---- ONE GESTURE PATH FOR MOUSE AND TOUCH ---------------------------

These used to be two independent handlers with two copies of the
selection logic, and the touch copy was the older of the two: a tap
on a chain label toggled that chain's VISIBILITY (the pre-selection
behaviour) while a click on desktop toggled its SELECTION, dragging
across chain labels did nothing, and the scrollbar - the only way to
reach a long sequence, since a phone has no wheel event - could not
be touched at all. Any behaviour added to one path silently skipped
the other.

So there is one path now. A gesture is opened with a canvas position
and the modifier state, and is driven by moveTo/finish; the mouse and
touch listeners below do nothing but translate their own events into
those three calls. A new behaviour cannot land on one pointer type
only, because there is only one place to put it.
```

### capture-l264-re-render-at-the-target-size
Source: `src/parts/capture.js:264-281` (18 lines archived)

```text
Re-render at the target size, exactly as the PNG export does:
_exportPxScale keeps the quantities that are PIXELS by definition
- outline width, selection ink - the size they are on screen,
while everything measured in Angstrom follows the resolution.
ONE RENDER PER FRAME, NOT TWO.

The recorders used to render to the screen and then, for a scaled
recording, render AGAIN into the offscreen canvas - so every
frame was drawn twice at two different sizes. On the 2D path that
is simply double the work (4HHB: 33 ms + 40 ms a frame). On the
GPU path it is worse than double: the mesh cache is keyed on the
output size, so alternating 598 px and 1196 px REBUILT THE MESH
TWICE A FRAME - 91 ms a frame against about 2 for the same
recording at screen size.

So the offscreen render is the only one, and the screen is shown
a scaled-down copy of it. That is a blit, and it costs nothing
next to a render.
```

### capture-l840-reveals-the-picture-the-way
Source: `src/parts/capture.js:840-862` (23 lines archived)

```text
--- HAND-DRAWN BUILD-UP ------------------------------------------
Reveals the picture the way an illustrator builds one: graphite
under-drawing first, colour wash over it, ink line last, with the
pencil erased at the end. Each layer sweeps N->C along the chain, so
the hand follows the molecule rather than wiping across the canvas.

The layers OVERLAP in time on purpose. Nobody finishes sketching the
whole page before opening the paints - the wash follows a little way
behind the pencil, and the pen follows the wash - and that overlap is
most of what makes it look like someone working rather than three
separate animations played in sequence.

All of it is a gate on the normal render (see _drawAnim in
cartoon/geom.js): every frame is an ordinary depth-sorted drawing
of the part that exists so far, so occlusion stays correct and the
final frame is EXACTLY the normal picture, not an approximation of
it that happens to look close.
WHERE EVERY LAYER IS AT TIME t (0..1 over the run). Pulled out of the
animation loop because two things drive it: the live animation, off
requestAnimationFrame, and the video recorder, which steps t itself
at a fixed frame rate. Both have to produce identical pictures.

Phase windows are [start, end] fractions of the run.
```

### clip-l50-clip-the-way-pymol-does-it
Source: `src/parts/clip.js:50-66` (17 lines archived)

```text
====================================================================
CLIP, THE WAY PyMOL DOES IT

A slab in CAMERA space: keep what lies between clipFar and clipNear
along the view's own z, and cut everything else. Not a selection and
not a visibility state - the geometry is CUT, so a ribbon that
crosses the plane is drawn up to it and stops, and the interior it
exposes is open to the camera. That is what "clip" means in PyMOL,
and it is why this lives in the draw rather than in the mask.

Being camera space it follows the view for nothing: turn the
structure and the slab stays where the camera is, which is the whole
point of clipping into something.

Nothing is committed and nothing is remembered per object: switch it
off and the drawing is whole again.
====================================================================
```

### clip-l218-and-the-thickness-is-a-de
Source: `src/parts/clip.js:218-234` (17 lines archived)

```text
...AND THE THICKNESS IS A DEPTH, NOT A RADIUS.

This used to be the selection's 3D bounding radius, on the
reasoning that a radius does not rotate and so the slab could
track by moving one point. True, and the price is that a radius
is the WORST-CASE depth over every possible view: measured on a
trypsin pocket, radius 8.2 A against an actual depth of 4.2 -
so the slab came out 22 A thick on a 40 A protein and left three
quarters of the model standing. The cut did not go far enough,
and could not, at any angle.

So the SET is remembered rather than a radius, and the half
thickness is recomputed from its extent along the view - which
is the same arithmetic _autoClipDepth already does for the
centre, over a handful more points. Capped, because a selection
can be the whole ribosome and this runs every frame; beyond the
cap it samples, which can only widen the slab slightly.
```

### controls-l103-and-the-frame-is-the-one
Source: `src/parts/controls.js:103-119` (17 lines archived)

```text
...AND THE FRAME IS THE ONE THE SWITCH SETTLED ON, which
is where the two answers to this question became one.
The timeline stays where it was while several objects
are on screen, for the same reason the camera does (see
_switchToObject): both structures are in front of you
and picking which one to work on is not a request to
move anything. Alone, an object opens on its LAST frame
- the one it ended on, which for a prediction is the
answer and for a fold's first frame is the coarsest
sampler step.

🔴 AND THIS LINE USED TO SAY 0 AND WIN. `_switchToObject`
sets the frame and this ran straight after it, so the
last-frame rule was true of every caller except the one
a reader uses - the picker. Reported as: switching
between objects should start at the last frame, since
that is the final prediction for each object.
```

### controls-l162-ask-for-the-station-table-t
Source: `src/parts/controls.js:162-178` (17 lines archived)

```text
🔴 ASK FOR THE STATION TABLE, THE WAY THICKNESS AND FLAT
DO. The width is in the full mesh signature and OUT of
the topological one (cartoon/paintgl.js) precisely so the
station path can answer it - widthScale moves each
station's halfW and nothing else - but the path is only
armed automatically for a TRAJECTORY, and a single
structure has to ask. Thickness and Flat ask from
parts/ui.js; this slider is wired here instead, and was
simply never told.
Measured by dragging every control of the Style panel on
1TIM and counting mesh rebuilds: Width was 7 of 7 steps,
the only control in the panel that rebuilt on every one,
against 1 for Flat and 2 for Thickness - which is the
single build that MAKES the table. What the path then
draws is right: tests/station_controls.py puts a
3 -> 5.5 width at 0.0002% of the frame against its own
6.69% effect, the same figure thickness and flat report.
```

### controls-l674-update-play-button-checkbo
Source: `src/parts/controls.js:674-689` (16 lines archived)

```text
Update play button - checkbox style (grey when off, blue when on)

🔴 THE ICON IS MUTATED, NEVER REPLACED, AND THAT IS WHAT MAKES THE
BUTTON CLICKABLE WHILE IT PLAYS. This function is called from the
frame-advance timer on EVERY tick - 100 ms at 1x, 25 ms at 4x -
and it used to assign `innerHTML`, which destroys the <i> the
pointer went down on and builds a fresh one. Chrome fires `click`
only when mousedown and mouseup share a live common ancestor, so
a tick landing between a human's press and release (about 100 ms,
i.e. most of them) SWALLOWS THE PRESS ENTIRELY. Reported as the
play button not always responding when you press it to stop, and
needing several clicks - and it gets worse the faster you play,
which is the tell that it is the tick and not the handler.

The record button below has always done it this way (it assigns
`icon.className`), which is why only Play had the fault.
```

### coords-l96-the-types-of-the-frame-being
Source: `src/parts/coords.js:96-110` (15 lines archived)

```text
THE TYPES OF THE FRAME BEING MATERIALISED, not the renderer's.

this.positionTypes still describes the array that is being
REPLACED - setCoords has not run yet - so on any load that
changes the shape of the array it answers about the wrong
structure. Leaving Multi with a nucleic object on screen is that
case: the types were the merged array's, so index 3 of the RNA
read as some protein residue of the object beside it, the base
was rebuilt through the peptide's step range, localFrame failed
for every one of them, and all 347 atoms were dropped in
silence - the bases the user had just switched to full atoms
simply were not drawn.

The frame carries its own types, exactly as long as its
coordinates. There is nothing to be out of step with.
```

### coords-l245-disulfides-found-in-the-geo
Source: `src/parts/coords.js:245-268` (24 lines archived)

```text
DISULFIDES, FOUND IN THE GEOMETRY, between the cysteines whose
side chains are actually drawn.

The file's own record is no use here. `_struct_conn` is parsed
and its `disulf` rows reach convertParsedToFrameData, but they
name atoms - chain:seq:SG - and a protein's positions are one per
residue, so the lookup finds no SG and the bond is dropped in
silence. Measured on 3PTB: six disulf records in, zero bonds out,
every bond that reached the renderer belonging to the ligand.
Detecting them here instead also covers PDB files with no SSBOND
records and CIFs with no struct_conn at all.

2.5 A, and the number is not a guess. Over every SG-SG pair in
the corpus the bonded ones run 1.79-2.09 A and the next pair is
at 3.36 - a 1.3 A gap, so anything from 2.1 to 3.3 finds exactly
the same 16 disulfides. 2.5 sits in the middle of it.

ONLY BETWEEN MATERIALISED ATOMS, which is what makes "if both are
enabled" fall out for free: an SG exists as a position only while
its cysteine's side chain is shown, so a bond to a hidden partner
has nothing to attach to and is simply not found. It is also why
this is redone on every materialisation rather than stored -
indices are reissued whenever the set changes, and a remembered
pair would point at the wrong atoms.
```

### coords-l282-the-file-first-and-then-not
Source: `src/parts/coords.js:282-302` (21 lines archived)

```text
🔴 THE FILE FIRST, AND THEN NOTHING ELSE. A disulfide is a fact
about the molecule, not about this frame's coordinates, and the
mmCIF says so: `_struct_conn` carries disulf rows and src/io/parse.js
now keeps them as RESIDUE pairs, because as atom pairs they never
resolved - a protein residue is one position and there is no SG
to look up.

Deriving them from a 2.5 A distance is right on a still
structure - over the corpus the bonded SG-SG pairs run 1.79-2.09 A
and the next pair is at 3.36, so the threshold sits in a 1.3 A
gap - and wrong the moment anything moves. On a 0.45 A breathing
trajectory of 3PTB the count took FOUR DISTINCT VALUES IN SIX
FRAMES, losing real bonds and finding them again, and the segment
list, the ribbon and the sticks all moved with it. A sampler
trajectory is the same fault with the volume up: its early steps
are not a molecule yet.

So where the file declares them, they are the answer, whole. A
file that bothers to write disulf rows writes all of them, and
supplementing a declared set from the geometry would put the
flicker straight back.
```

### coords-l356-and-the-file-s-other-covalen
Source: `src/parts/coords.js:356-375` (20 lines archived)

```text
🔴 AND THE FILE'S OTHER COVALENT LINKS, WHICH NEED THE SAME
MACHINERY AND NOT THE DISTANCE RULE. A `covale` record naming a
side-chain atom - CYS SG to a haem's CAB, an inhibitor's CF to
CYS 188 on 1A09 - resolves to nothing while the protein is one
position per residue, so src/io/parse.js keeps it as a residue
plus an atom NAME and this is where it becomes a bond.

NO DISTANCE FALLBACK HERE, deliberately, where the disulfides
have one. A disulfide is an SG to an SG at a length nothing else
in a protein takes, so a geometric rule can find them; a covalent
link is any atom to any atom at any of the lengths an ordinary
contact also has, and guessing them would draw sticks through
every bound ligand in the corpus. What is not declared is not
drawn.

ONLY BETWEEN MATERIALISED ATOMS, the same rule the disulfides
get for free: an end naming a side-chain atom exists only while
that side chain is shown, and a link with one end missing is not
half a bond, it is no bond. An end with NO atom name is a ligand
atom, which is a position whether anything is shown or not.
```

### coords-l503-mark-colors-as-needing-updat
Source: `src/parts/coords.js:503-519` (17 lines archived)

```text
Mark colors as needing update when coordinates change

🔴 ...AND REMEMBER WHETHER ANYONE ELSE HAD ALREADY ASKED. The
colours do not read a coordinate - every mode resolves from
chains, names, pLDDTs, entropy or the palette - so a frame step
of a trajectory recomputes an array identical to the one it
replaces. Measured on _traj_9fog.pdb: 9 of 10 steps, 1.1 ms a
step of a 4.2 ms step.

The recompute at the end of this function can therefore be
skipped when nothing the colours DO read has moved - but only
when the flag was raised HERE and not by the colourblind toggle,
an element edit, a mode switch or a reset, which have their own
reasons and no key of ours would see. Reading it before setting
it is what tells the two apart, and it needs no cooperation from
any of those sites: a new one that sets the flag is HARD by
default, which is the safe polarity.
```

### coords-l524-the-caches-belong-to-one-obj
Source: `src/parts/coords.js:524-541` (18 lines archived)

```text
THE CACHES BELONG TO ONE OBJECT, and nothing said so.

_setDataField falls back to the last array it saw whenever the
frame does not carry one, which is right WITHIN an object - a
trajectory writes chains on frame 0 and omits them after - and
wrong the moment the object changes. The only guard was
`length === n`, so two objects of the SAME LENGTH inherit each
other's: load a 60-residue two-chain complex, switch to a
60-residue single-chain model that carries no chains of its own,
and it is drawn as two chains, coloured by a chain break that is
not in it. Every field routed through here does it - plddts,
types, names, residue numbers, atoms and elements alike.

So the run of calls below is one object's, and the caches are
dropped when that object is not the one they were filled for.
Here rather than inside _setDataField, because the seven calls
share the decision: the first would flip the owner and the other
six would then read the stale arrays as if they belonged.
```

### coords-l629-keyed-by-source-and-chain
Source: `src/parts/coords.js:629-643` (15 lines archived)

```text
...keyed by SOURCE AND CHAIN when several objects are merged, so
🔴 THE CHAIN TABLES ARE NOT A FUNCTION OF THE COORDINATES, and
this whole section was rebuilt on every setCoords - which is
every frame of a trajectory. It walks the positions twice with a
string chain key per position, allocates `perChainIndices` and
(with more than one object loaded) `_chainColorKeys` at full
length, and builds the chain index map from a Set and a sort per
object. On a 3,348-position tube step the profile put 6% of the
frame in _buildChainIndexMap and chainKeyAt alone.

What it reads: the chains array, the position types, the source
grouping, which objects are loaded and which one is current. A
trajectory changes none of them - it hands the same arrays to
every frame - so the tables are keyed on those by IDENTITY and
rebuilt when one of them is a different array.
```

### coords-l660-and-the-tables-are-emptied-i
Source: `src/parts/coords.js:660-676` (17 lines archived)

```text
🔴 AND THE TABLES ARE EMPTIED INSIDE THE GUARD, NOT ABOVE IT.
These two lines stood before the freshness test, so EVERY
setCoords wiped them and only a fresh frame filled them in
again - which is fine while every frame is fresh, and is a
silent failure the moment one is not. A held mesh makes frames
that are not: with the tables held across a step, the map was
cleared and never rebuilt, every chainIndexMap.get missed,
and getAtomColor fell through to `colorArray[0]`. Ten chains
of a nucleosome all came out the same green. Measured on
_traj_1aoi.pdb: ten distinct segment colours before a
playback and one after, with chainKeyAt still answering
'A', 'B', 'E', 'H' correctly the whole time - the keys were
never the problem, the map they were looked up in was empty.

A cache that is CLEARED outside the test that refills it is
not a cache; it is a way of losing data on the exact path the
test was added to make fast.
```

### coords-l754-where-each-residue-sits-alon
Source: `src/parts/coords.js:754-768` (15 lines archived)

```text
WHERE EACH RESIDUE SITS ALONG ITS CHAIN, and how long that
chain is - one walk, because the second answer falls out of the
first. The index counts 0, 1, 2... along each chain, so the
rainbow's range for that chain is 0 to the last index it handed
out; it was recomputed by a second pass over every position that
could only ever arrive at the same two numbers, and both passes
built a chain key per position to do it.

A MERGED VIEW RAMPS EACH SOURCE ON ITS OWN - each frame of a
trajectory, or each object, running its own blue-to-red rather
than taking a slice of one ramp spread over the lot. Two copies
of the same protein should look like two copies of it. So the
count along a chain restarts at each source, and the scales are
kept per source; with one source they are kept per chain, and
the other table is left null so nothing reads the wrong one.
```

### coords-l836-check-if-we-can-reuse-cached
Source: `src/parts/coords.js:836-861` (26 lines archived)

```text
Check if we can reuse cached segment indices (bonds don't change within a frame)
...AND THE ARRAY IT WAS BUILT FROM, by identity. The frame and
the object name do not describe the coordinate array once
several objects can be merged into it, or once side chains can
be appended to it: both leave that pair unchanged. Every path
that replaces the array does build a NEW one (see
_loadDataIntoRenderer), so a pointer comparison is exact - and
it cannot be forgotten the way an explicit invalidation can.

The explicit invalidations stay: they are for the other
direction, where the array is the same and the segments are not
- a contact added, a bond list changed, the backbone hidden.
🔴 AND CONNECTIVITY IS STILL INFERRED FROM A DISTANCE, which is
what Keep SSE used to paper over. 5.0 A between protein alpha
carbons, with no hysteresis, so a pair sitting near the threshold
crosses it as the structure breathes: measured on a 3,348-residue
trajectory the segment count goes 3336 -> 3337 -> 3336, twice
every fifteen frames. The ribbon visibly breaks and rejoins, the
face list changes, this cache misses and the frame rebuilds.

Keep SSE asserted "these frames are one molecule moving" and let
the cache outlive the frame on that promise. It was REMOVED, and
the threshold it was covering for is the thing to fix: hysteresis
on the bond test, which needs no flag and no mode. The whole of
that argument, with the measurements and the dead ends, is in
docs/FRAME_STABILITY.md - read it before rebuilding any of it.
```

### coords-l917-a-chain-break-is-a-fact-abou
Source: `src/parts/coords.js:917-945` (29 lines archived)

```text
🔴 A CHAIN BREAK IS A FACT ABOUT THE SEQUENCE, NOT A DISTANCE.

Residue i is bonded to i+1 because they are consecutive in a
chain. The distance test exists to catch the case where they
are NOT consecutive - missing density, an unmodelled loop -
and the residue NUMBERING already names that: a gap in the
numbering is the break, and it says so whatever the atoms are
doing.

Deciding it from geometry instead is wrong exactly where the
geometry is not a molecule yet. On the x_t track of a sampler
trajectory (tests/make_traj.py --diffusion) every one of the
127 consecutive CA-CA distances at step 0 is over the 5.0 A
line, so the chain shatters into 128 pieces and the first four
steps draw no cartoon at all; the segment count then takes ten
distinct values over sixteen steps and every step is a full
rebuild.

OFF BY DEFAULT, and the reason is the same as everywhere else
here: it changes what is drawn, so it is measured and opted
into rather than assumed. renderer.sequenceConnectivity, or
config.cutoffs.chainbreak = 'sequence'.

🔴 AND IT FALLS BACK PER PAIR, not per structure. A file with
no usable numbering - a synthetic trace, a format that drops
it - would otherwise bond its whole chain into one line
regardless of what the coordinates say. Where either number
is missing, that pair is decided by distance exactly as
before.
```

### draw-frame-l211-the-tube-style-on-the-gpu-t
Source: `src/parts/draw_frame.js:211-227` (17 lines archived)

```text
THE TUBE STYLE ON THE GPU, TAKEN BEFORE THE 2D RECKONING.

It used to be taken at the bottom, beside the stroking loop it
replaces, on the reasoning that everything it needs is decided by
then. That was true and it was still wrong: almost nothing it
needs is decided there. Measured on 4UG0 (17,789 positions), a
60 ms GPU tube frame spent 15.5 ms sorting by depth, 10.7 ms
deciding which endpoints get round caps, 6.3 ms projecting
positions and 3.8 ms on depth normalisation - 36 ms of a 60 ms
frame computing answers the GPU throws away. The depth buffer
sorts, buildTube derives its own caps from the topology, and the
vertex shader projects. The actual GL work was 0.4 ms.

So the branch moved up here, beside the cartoon one, and the
whole block below it is now what runs only when the GPU declines
the frame - which it still can, and then nothing above has been
skipped that the 2D pass needs.
```

### draw-frame-l423-will-the-gpu-take-this-frame
Source: `src/parts/draw_frame.js:423-448` (26 lines archived)

```text
WILL THE GPU TAKE THIS FRAME? It changes when the occlusion is
worth computing, not whether.

`shadows` and `tints` ARE the style: every segment tested against
everything in front of it, which is what makes a buried loop sit
behind an exposed one. Nothing cheap looks like it - a depth ramp
darkens the whole back of the structure including the parts that
are plainly in the open - so the GPU keeps using these exact
numbers rather than an approximation of them.

What it does not do is recompute them mid-gesture. The pass is
~90% of a tube frame (9FOG: 67 ms against 6.8 ms without), and
this is already the policy for large structures, where the
occlusion is allowed to go stale during a drag and is brought up
to date the moment the view settles. Occlusion changes slowly
under rotation, so the staleness is nearly invisible; the cost is
not. On the GPU path the drawing itself is ~1 ms, so that policy
has to apply at EVERY size or the occlusion is the whole frame.

Deliberately a guess, not a promise: renderTube may still decline
the frame, and the 2D pass then draws with whatever these hold -
possibly a gesture out of date, never wrong.

...ASKED OF THIS CONTEXT. An export context is one the GPU will
refuse, and skipping the occlusion for it is not a stale guess
but a missing pass - see _gpuWillDraw.
```

### draw-frame-l900-4-final-render-if-needed-no
Source: `src/parts/draw_frame.js:900-915` (16 lines archived)

```text
4. Final render if needed

🔴 NOT WHILE THE CANVAS CANNOT BE SEEN. A viewer in a container
that is display:none (a closed dialog, a collapsed panel) went on
drawing every frame it had a reason to, auto-rotation being one -
and the GPU painter keeps ONE mesh for the page, so each of its
draws replaced the visible viewer's mesh and each of the visible
viewer's draws rebuilt it back. Measured on protein_fighter: a
closed preview dialog left spinning beside a 1,068-residue arena
turned every arena draw into a full rebuild ("the topological key
moved at 0: preview -> arena"), 1.9 frames a second at CPU x4
against 4.3 with no second viewer. The draw is owed, not dropped:
held until the canvas is shown, then made, frame change included.
...and which view is in which slot, before anything is drawn -
a signature compare that returns at once unless a structure, a
map or scatter data came or went (parts/slots.js).
```

### edit-l145-the-frame-a-coefficient-is-e
Source: `src/parts/edit.js:145-163` (19 lines archived)

```text
THE FRAME A COEFFICIENT IS EXPRESSED IN MAY NOT EXIST IN THE COPY,
and where it does exist it may not be the SAME frame: it is built
from the anchor's neighbours, and a selection with a gap in it
puts a different residue next door. Both cases used to go
unnoticed - the rows were carried across with their numbers
renumbered and their coefficients untouched, so a copy of one
residue drew no side chain at all (measured: 3 rows in the table,
0 atoms on screen), four residues drew one of four, and two runs
of three drew five of thirteen.

So each row is taken back to a world offset using the frame it
was built in, and then put into whichever frame the copy can
actually build at that anchor - or left as a world offset, with
anchor -1, when the copy can build none.
BOTH coordinate arrays are required, and deliberately not
defaulted: the whole job here is comparing the frame the copy can
build against the one the source had, and a caller that passed
neither would get a table that renumbers cleanly and draws
nothing - which is the bug this exists to fix.
```

### edit-l426-the-centre-spread-and-exten
Source: `src/parts/edit.js:426-440` (15 lines archived)

```text
🔴 THE CENTRE, SPREAD AND EXTENT OF EVERY FRAME, ON EVERY addFrame -
AND IT WAS A WALK OVER EVERY POSITION OF EVERY FRAME, two Vec3s a
point. So a live trajectory paid O(frames) per add() and O(frames^2)
in all: measured on the ProteinEBM notebook's pattern (34 CA, one
add() per Langevin step) at 4.3 ms an add by 10,000 frames, part of
an add() that reached 30 ms by 20,000 - and the sampler produces
faster than that, so the page fell behind until the tab died.

Each frame is summarised ONCE (sum, sum of squares, a bounding
sphere), cached against its coords array, which nothing edits in
place. The centre and the spread are exact sums of those. The
EXTENT stays exact too: a frame's sphere bounds its farthest point
from any centre, so only frames whose bound beats the best distance
found so far are walked - and the frame that held the extent last
time is walked first, which on a trajectory means almost no others.
```

### embed-l593-the-panel-and-the-click-one
Source: `src/parts/embed.js:593-611` (19 lines archived)

```text
THE PANEL AND THE CLICK, one key, AND IT HAS TO BE IN THE CONFIG.
`renderer.selectionEnabled = opts.select !== false` below is the same
decision, but it runs AFTER the viewer is built - and parts/ui.js
mounts the selection panel during that build, on this flag. Set only
there, an embed with chrome came up with picking on and no panel to
show what was picked.

🔴 `opts.controls`, NOT `wantsChrome`. The two differ for a PLAY-ONLY
embed: `wantsChrome` is also true when `play` was asked for, because
the play strip lives in the same shell - and the line below then
HIDES the whole control column, which is where the panel goes. So a
play-only embed mounted a selection panel into a hidden box, and
being in the document was enough to do damage: the panel is looked up
by id, so the FIRST one on the page is the one every click drove.
Measured on embed.html, where clicking the controls example opened
the play example's invisible panel five sections up.

A bare canvas still PICKS - the halo paints on it and select() is on
the API - and has nowhere to put a panel, which is the same split.
```

### embed-l1074-a-selection-redraws-the-canv
Source: `src/parts/embed.js:1074-1094` (21 lines archived)

```text
A SELECTION REDRAWS THE CANVAS, WHOEVER MADE IT.

setResidueSelection and clearResidueSelection change the field, dispatch
py2dmol-residue-selection-change and stop. That is not an oversight in
the renderer: in the web app the panel is listening and redraws as part
of rebuilding itself, so a render here would be a second one.

In an embed nobody is listening, and the effect was a halo that appeared
LATE - the pick landed, the canvas kept the old picture, and the next
rotate or zoom brought the halo in with it. Every click looked ignored
until you moved the structure. (An earlier check here missed this: it
compared the canvas against a frame from several steps back rather than
against the one immediately before the click, so any difference at all
read as a repaint.)

WRAPPED, NOT EVENT-SUBSCRIBED. The bus is document-scoped, so a listener
would fire once per viewer on the page for a selection made in any one of
them. This is the renderer's own pair of methods, so it redraws exactly
the canvas whose selection changed - and it catches every route in: the
click, shift-click, double-click-for-a-chain and the background clear all
go through these two, as does select() below.
```

### embed-l1186-what-is-drawn-as-three-verb
Source: `src/parts/embed.js:1186-1201` (16 lines archived)

```text
WHAT IS DRAWN, AS THREE VERBS INSTEAD OF AN INVERTED PATCH.

setVisibility takes the set that STAYS - so hiding a chain meant passing
the other ones, and an empty set means "unset" and shows everything
unless you also say visibilityMode:'explicit'. Both of those are real and
neither is guessable; embed.html documented the first one backwards for
as long as it had a reference, and the demo button labelled "hide chain
B" drew chain B alone.

hide and show say what they do. This is the web app's own model -
parts/selectpanel.js setSelectionVisible - which starts from what is visible
now, adds or removes, DERIVES THE CHAIN SET from what survives, and
switches to the explicit mode. The chain derivation is not optional: an
empty chain set means "all chains" under the default mode and "no chains"
under explicit, so leaving it alone made every chain label read as
unselected while most of the structure was still on screen.
```

### embed-l1423-and-turned-to-face-the-re
Source: `src/parts/embed.js:1423-1441` (19 lines archived)

```text
...AND TURNED TO FACE THE READER. Every other entry point does this and
the embed did not: a structure came up in whatever frame its file was
deposited in - for most PDB entries an arbitrary crystal setting - with
the rotation matrix reading as the identity.

It was not an oversight in one place so much as a branch nobody came
through. The orient in parts/ui.js sits in the STATIC-PAYLOAD path, the
objects viewer.py writes into the config; show() does not go that way, it
feeds the renderer here.

EVERY OBJECT, NOT JUST THE FIRST, which is what the website does -
app/main.js calls applyBestViewRotation(false) for each newly applied
object. The camera is per-object anyway (addObject gives each its own
viewerState), so a second structure was arriving at the identity while
the first sat correctly oriented, and the reader's view of the first is
not disturbed either way.

NOT ANIMATED, for ui.js's reason: the viewer has only just appeared, and
something that opens mid-flight reads as a bug rather than a flourish.
```

### focus-l142-and-never-to-a-camera-tha
Source: `src/parts/focus.js:142-159` (18 lines archived)

```text
🔴 ...AND NEVER TO A CAMERA THAT DOES NOT SHOW WHAT IS DRAWN.
The snapshot was measured on the picture that was there when the
mode was entered, and the picture can change under it: turning
Multi on adds an object without re-framing (an eye toggle moves
nothing, deliberately - see parts/multi.js), so a click on the
background restored a camera framed on one object and left the
rest off the screen, every time. Reported as being stuck zoomed
out, and Orient was the only way back.

Widen only, and only when it does not fit: a reader who was
zoomed in when they entered gets their zoom back, because zoom
and extent are different fields.
...ONLY WHEN THE PICTURE ITSELF CHANGED, which is what the
snapshot's `drawn` records. Materialising side chains grows the
drawn extent by a few Angstrom without changing the picture, and
comparing extents alone made clearFocus hand back 36 where it
had borrowed 33 - the mode's whole contract is that it gives
back what it took.
```

### focus-l203-the-mark-goes-back-when-the
Source: `src/parts/focus.js:203-219` (17 lines archived)

```text
THE MARK GOES BACK WHEN THE MODE IS OVER, AND NOT BEFORE.
🔴 This restored it on every clearFocus, and clearFocus INSIDE
the mode is the way out of one focus rather than out of the
mode - so a click on the background, or anything else that
empties the selection, took the outline off and left the mode
running with the reader's mark on. Loading a new structure is
exactly that: it clears the selection, ui.js reads an empty
selection as the background gesture, and the Sele dropdown
dropped to Highlight while Focus stayed lit. `_focusMode` is
already false by the time exitFocusMode restores, so this needs
no argument.

Same line as the rotation otherwise: what focus changed, focus
puts back; what the reader changed while they were in there is
theirs. If they picked Highlight or None from the panel
mid-focus, that is a choice about how they want selections
marked, not a thing the mode borrowed.
```

### focus-l451-side-chain-to-side-chain-no
Source: `src/parts/focus.js:451-475` (25 lines archived)

```text
🔴 SIDE CHAIN TO SIDE CHAIN, NOT ATOM TO ATOM.

residuesWithin counts the TRACE POINT as an atom unless told
otherwise, and a residue is one CA plus its side chain in this
model. Two things follow that are not interactions:

  i-1 and i+1, always. Consecutive CAs are 3.8 A apart, so the
  sequence neighbours are inside any useful cutoff on the
  backbone alone. They are the chain, not something it is doing.

  THE RESIDUE ACROSS A SHEET. Adjacent strands sit ~5 A apart CA
  to CA, so the partner opposite is picked up even when its side
  chain points at the other face. Measured on 1UBQ, seeded at
  residue 4 mid-strand: atom-to-atom finds 3, 5 and 11 that side
  chain to side chain does not, and 11 is exactly that partner.

A LIGAND IS ALL SIDE CHAIN, so this does not weaken the case
focus exists for - residuesWithin says so and slices nothing off
a ligand.

AND IT NEEDS A TABLE. Without one every residue is a bare trace
point, side-chain-only measures nothing and the answer would be
the seed alone - so a structure with no side chains (a CA trace,
or anything a notebook payload carries) falls back to what it
always did.
```

### focus-l524-the-halo-first-and-the-side
Source: `src/parts/focus.js:524-541` (18 lines archived)

```text
THE HALO FIRST, AND THE SIDE CHAINS AFTER.

🔴 THE OTHER ORDER COST 48 ms A CLICK. setResidueSelection
dispatches py2dmol-residue-selection-change on DOCUMENT, and the
listeners - the sequence strip, the selection panel - rebuild
themselves against a structure whose position count has just
changed, because materialising side chains APPENDS real
positions. Announced before that change it is 0.2 ms on 4HHB;
announced after it, 47.8. The search everyone suspects
(residuesWithin) is 0.2 either way.

Safe in this order because side-chain positions are APPENDED:
every index the selection names still means the same residue
afterwards.

The halo stays on WHAT WAS CLICKED, not on the neighbourhood:
the side chains already say what is near, and lighting all of it
up leaves nothing to say which residue you asked about.
```

### focus-l627-and-the-floor-applies-to-the
Source: `src/parts/focus.js:627-644` (18 lines archived)

```text
🔴 AND THE FLOOR APPLIES TO THE SHAPE TOO, or it does not do its
job. The extent is floored so that every focused residue is
drawn at the same magnification - and the aspect was measured
raw, from the residue's own blob, which at this size is noise:
one click gave (0.431, 1), the next (1, 0.861), the next
(1, 0.874). The scale is min(w / ax, h / ay) / 2 * extent, so
that noise went straight into the magnification and the zoom
swung 10-15% on every click while the extent never moved off 8.
Reported as clicking from side chain to side chain zooming in,
moving, and zooming back out.

Flooring the half-spans by the SAME number makes a neighbourhood
smaller than the floor come out isotropic - which is what it is,
since what gets framed is the floor's own sphere and not the
residue - and leaves a genuinely elongated selection, a chain or
a pocket, with the shape it really has. Continuous across the
boundary, because a half-span at exactly the floor is unchanged
by the max().
```

### focus-l729-the-shape-is-interpolated-to
Source: `src/parts/focus.js:729-743` (15 lines archived)

```text
🔴 THE SHAPE IS INTERPOLATED TOO, AND IT HAS TO BE. It
used to be applied at once, on the reasoning that it
belongs to the target and lerping it would make the
picture "breathe sideways" - but nothing here scales
anisotropically. The aspect only decides WHICH side of
the viewport binds, and what comes out is a single
isotropic scale (min(w / ax, h / ay) / 2 * extent). So
snapping it is not a shape correction, it is a step in
the ZOOM - and every click on a side chain lands on a
neighbourhood of a different shape, so every click
stepped. Reported as an abrupt zoom in and out per
click, once the drawn scale started honouring the live
aspect at all (see cartoon/paintgl.js's framing
multiplier); before that this was invisible rather than
absent.
```

### frames-l16-one-settle-however-many-swi
Source: `src/parts/frames.js:16-33` (18 lines archived)

```text
🔴 ONE SETTLE, HOWEVER MANY SWITCHES ARRIVE IN ONE TASK.

"One draw per switch" is not the same rule as one draw per
BATCH, and loading a single file makes two switches -
addObject makes one and applyPendingObjects makes another
for the object it decided to show. Both queued their own
frame callback, both fired in the same animation frame, and
the first drew a full picture that the second overwrote
before anything could see it. Measured on 1AOI at the
provisional 100x100 canvas the load starts at: 129.6 ms and
101.4 ms of 2D painting in a 581 ms load, one of them for
nothing.

The TAIL is re-bound rather than dropped, so the focus
recall belongs to the LAST switch and reads that switch's
own `mergedMask` - which is why it is a closure and not two
saved arguments: `mergedMask` is declared below this point,
and reading it here would be a temporal dead zone.
```

### frames-l112-switch-to-new-object-and
Source: `src/parts/frames.js:112-126` (15 lines archived)

```text
Switch to new object
... and drop the residue selection with it: the selection is a set
of position indices, meaningful only against the object it was
made on (see clearResidueSelection).

NOT WHILE SEVERAL ARE MERGED. There the indices are the merged
array's and mean the same thing whichever object is being
edited - and the strip SETS the edited object from where you
clicked, so clearing here would throw away the selection that
asked for the switch.
...BUT THE FOCUS MODE KEEPS ONE PER OBJECT. The camera already
is per object, so dropping the selection alone left a returning
reader parked at the pocket they had focused with nothing marked
and no side chains. parts/focus.js holds the memory; it is the
MODE's and is dropped with it.
```

### frames-l299-and-its-style-for-the-sa
Source: `src/parts/frames.js:299-315` (17 lines archived)

```text
...AND ITS STYLE, for the same reason the clip travels: what is
right for a ribosome is not right for the peptide beside it.
An object that has never been drawn (no saved style) keeps
whatever is on screen, and the loader's size rule decides for it
a moment later - see tubeByDefaultIfBig in src/app/.

setStyle, not an assignment: a style carries a whole profile of
defaults with it, and half-switching leaves the panel describing
one style while the renderer draws another.
...AND THE STYLE FOLLOWS UNDER A MERGE TOO, now that the style
belongs to the object. It used to be held back here: one array
was drawn one way, so adopting the newly picked object's style
would have restyled every other structure with it. It no longer
does - each drawn object is painted in its own style (see
drawnStyleGroups) - so what this changes is only which object
the Style panel is describing, which is exactly what picking an
object in Multi is asking for.
```

### frames-l356-switching-to-an-object-shows
Source: `src/parts/frames.js:356-380` (25 lines archived)

```text
🔴 SWITCHING TO AN OBJECT SHOWS ITS LAST FRAME, WHICH IS THE ONE
IT ENDED ON. Asked for: "when switching between objects, can we
have the last frame displayed? since that is the final". For a
fold the first frame is the coarsest sampler step - half
collapsed, backbone that does not join up - and the last is the
answer the model gives.

🔴 AND A REMEMBERED POSITION IS NOT KEPT, because the one that
matters most is STALE. An object's frame is written when you
switch AWAY from it, so a fold left at frame 0 while it had one
frame keeps that 0 while the sampler goes on filling it - and
coming back lands at the beginning of a trajectory whose end the
reader has never seen. Keeping the old position sounds kinder
and is wrong exactly where it was asked about. Measured: 0 of 4.

Never on the MERGED path: several objects share one timeline
there, and moving it is what "picking an object to work on does
not move anything" refuses.
🔴 AND ONLY WHEN THE OBJECT ACTUALLY CHANGES. `_switchToObject`
is called with the name already current by two paths that are
not switches at all - `panels/seq.js` when a residue of the
drawn object is clicked, and `app/session.js` to put a
selection back - and moving the frame there takes a reader who
has scrubbed to the middle of a trajectory and drops them at
the end for clicking on it. Reported as: this broke something.
```

### frames-l581-superpose-onto-the-frame-bef
Source: `src/parts/frames.js:581-600` (20 lines archived)

```text
SUPERPOSE ONTO THE FRAME BEFORE IT, which viewer.py used to do
with numpy before the payload was built.

TO THE PREVIOUS FRAME, because Python chained it: each frame was
aligned to the running result, which then became the reference.

The two are all but indistinguishable in practice - Kabsch is very
nearly transitive, and chained against align-to-frame-zero differs
by at most 0.0006 A over rigid, sheared and twisting trajectories
measured against numpy. This matches what the notebook did, which
is the reason to prefer it; do not expect a test to catch a change
here, because none can.

Only when the shapes match: a frame with a different number of
positions is a different structure, and Kabsch has nothing to say
about it. That was Python's test too.

It runs HERE because addFrame is the one funnel - a static load
from show(), a frame streamed into a live cell, and an embed's
own addFrame all arrive through it.
```

### frames-l645-a-trajectory-s-frames-descri
Source: `src/parts/frames.js:645-664` (20 lines archived)

```text
🔴 A TRAJECTORY'S FRAMES DESCRIBE ONE MOLECULE, AND ONLY ITS
COORDINATES MOVE. Every model of a multi-model file is parsed on
its own, so each frame arrived carrying its OWN chains, names,
residue numbers, types and elements - thirty copies of five
identical arrays on a thirty-frame trajectory. Beyond the memory,
nothing downstream could tell that two frames' metadata were the
same thing, because they were not the same object: every cache
that could have compared them by identity had to compare them by
content, or give up and recompute.

Shared here, at the one funnel every frame arrives through, and
only where the contents are equal - so this cannot change what
any frame says, only how many arrays say it. Chained through the
previous frame, so a whole trajectory collapses onto frame 0's.

🔴 IT IS SAFE BECAUSE THESE ARRAYS ARE READ AND NEVER WRITTEN.
Both writers copy first: _materialiseSidechains slices before it
appends, and the length padding in the segment build now builds a
new array instead of pushing into this one - which it had no
right to do even when the array belonged to one frame.
```

### halo-l236-only-now-and-only-because-t
Source: `src/parts/halo.js:236-262` (27 lines archived)

```text
Only now, and only because there IS a selection to place. On the
GPU tube path the frame did not project anything; this is where
that debt is settled, and it is settled once per frame at most.

🔴 AND ONLY FOR WHAT IS MARKED, WHERE THAT IS THE SMALLER JOB.
The full projection is O(positions) and runs every frame a
selection is on screen: 70.87 ms a frame against 0.13 with
nothing selected, on a capsid. _projectMarks does the same
arithmetic for the marks alone and leaves the pending frame
standing, so a later CLICK still gets the whole structure
projected. See the note there.

The threshold is not a tuning knob so much as "is there anything
to save": below it the full projection is already cheap, and
taking the partial path would leave a debt for the next pick to
settle for no gain.
`_haloFullProjection` forces the old path, which is what
tests/halo_partial.py compares against - a halo that lands one
pixel off is a wrong picture, not a slow one.
🔴 BOTH SWITCHES EXIST FOR tests/halo_partial.py, and the second
one is not optional: the threshold keeps SMALL structures on the
full path, which is right - the projection is already cheap there
- and it means a gate that only compared the two paths where the
threshold allows would compare the full path with itself on every
structure small enough to test quickly. `_haloMarksProjection`
forces the partial path so the arithmetic is checked everywhere,
and the file asserts the path was actually taken.
```

### halo-l287-the-band-follows-what-is-act
Source: `src/parts/halo.js:287-304` (18 lines archived)

```text
THE BAND FOLLOWS WHAT IS ACTUALLY CONNECTED.

A backbone is a linear chain, so consecutive residues of the same
chain join up. AN ATOM IS NOT: a side chain is a tree - a leucine
branches at CG - and a ligand is whatever the chemistry says,
with its atoms sitting in the array in the order the file listed
them. Index order says nothing about which of those are bonded.
Joining them by index draws a bond from CD1 to CD2 that does not
exist, runs a band from the last atom of one side chain to the
first of the next straight through empty space, and - reported
on 3PTB - joins a calcium ion to the first carbon of a
benzamidine that is 20 A away, because they are neighbours in the
array. So every atom position is joined along its BONDS instead,
the same connectivity the sticks themselves are drawn from.

Type 'L' is the test rather than the side-chain map: an appended
side-chain atom and a ligand atom of the file's own are both
atoms, and only one of the two is in that map.
```

### halo-l323-from-the-segments-which-is
Source: `src/parts/halo.js:323-349` (27 lines archived)

```text
🔴 FROM THE SEGMENTS, WHICH IS WHAT THE STICKS ARE DRAWN FROM.

This used to read `this.bonds` - the bond list a FILE carried -
and the comment above already claimed it was using the sticks'
own connectivity. On the website the two agree, because
src/io/parse.js derives ligand bonds and hands them over. On the
NOTEBOOK path they do not: viewer.py only ever passes bonds a
caller supplied by hand, so `this.bonds` is null for an ordinary
ligand - and the renderer falls back to distance for the STICKS
("No bonds - will use distance calculation" in setCoords) while
the mark had no fallback at all. Every atom came out as an
isolated position, and an isolated position is drawn as a
zero-length segment with a round cap: a ring around each atom
instead of a band along the bonds. Reported from a notebook,
where 3PTB's benzamidine has ten bonds in the segment list and
none in `this.bonds`.

The segment list is the one answer both are built from, so there
is nothing to keep in step.
...AND ONLY WHEN SOMETHING SELECTED IS AN ATOM. Every edge this
finds has an atom at one end - that is the test inside the loop -
so a selection of ordinary residues cannot produce one, and
walking the segment list to discover that is pure cost: it is one
entry per drawn bond, 13,689 on a ribosome, EVERY FRAME while
anything is selected. Measured on 4UG0 with 20 residues selected:
0.46 ms a frame against 0.02. The scan for an atom is over the
SELECTION, which is the small set.
```

### halo-l402-one-path-stroked-once-a-tr
Source: `src/parts/halo.js:402-432` (31 lines archived)

```text
ONE path, stroked ONCE. A translucent colour composites per draw
call, so anything drawn twice comes out darker where it overlaps:
a selected stretch would be banded light and dark residue by
residue, and every branch point would show as a blot. A single
stroked path composites the whole union in one go and comes out
flat. That is also why an isolated atom is a ZERO-LENGTH segment
rather than a filled arc - with a round cap it draws the same
circle, but inside the same path and the same single stroke.
EACH PART GETS THE BAND ITS OWN THICKNESS ASKS FOR. One width for
the whole selection is the max over it, so a side chain - a stick
a third the backbone's width - was marked with the backbone's
band and disappeared inside it. The width is a function of the
radius, so the edges are bucketed by the width they want and each
bucket is stroked once.
THE PICKING RADIUS IS NOT THE DRAWN ONE, anywhere. screenRadius is
a residue-sized CLICK TARGET - the same 5.29 px for a CA as the
5.33 for the CD1 hanging off it - and banding at face value made
the mark heavier than the thing it marks. The side chains were
the loud case, because their sticks really are half the width;
the backbone was over-banded by the same rule and looked normal
only because it had always looked like that.

So one fraction, everywhere: the band is measured off half the
picking radius, which puts it around the ribbon rather than over
it and takes the default view from 24.9 px to 12.5.
ONE QUESTION, ASKED ONCE: how big is this position drawn. The
projection answers it (screenDrawRadius) - exactly for a lone
atom, and by the old half-the-click-target estimate for a ribbon,
which is what this fraction always meant. Asking it here instead
needs a branch per kind of thing, and a metal was the first kind
the estimate was wrong about rather than the only one.
```

### halo-l456-an-edge-takes-the-thinner-of
Source: `src/parts/halo.js:456-474` (19 lines archived)

```text
an edge takes the THINNER of its two ends: the band has to sit
inside the thicker one rather than swallow the thinner
🔴 ALONG THE RIBBON, NOT ACROSS IT. A straight line between two
residues chords the drawn curve, and on a helix - which is a
ribbon spiralling THROUGH those residues - the chord falls 17 to
22 px from the curve at a working zoom, against a band 9 px
wide. The mark zig-zagged over the thing it was marking.

cartoon/geom.js records where it actually ran (`_traceProbe`,
about five points per residue) and the renderer keeps it in the
pre-rotation space, so this is the DRAWING's own curve rather
than a second smoothing to keep in step with it. Absent - the
tube, a structure over the size cap, a frame the cartoon has not
drawn - it is the straight line it always was, which is what the
tube draws anyway.
...AND ONLY WHILE A CARTOON IS WHAT DREW IT. The trace outlives
a build on purpose, so after switching to the tube it is still
there, describing a ribbon that is no longer on the screen - and
a tube IS the straight lines between its residues.
```

### multi-l72-the-shown-set-is-a-set-in-mu
Source: `src/parts/multi.js:72-90` (19 lines archived)

```text
the shown set is a Set in Multi and null in the ordinary mode -
see setShownObjects

🔴 A SET OF ONE IS NOT MULTI, AND REFUSING IT HID THE PANEL FROM
A VIEWER SHOWING EXACTLY ONE OBJECT. The rule above is "the
matrix belongs to one, so it waits until the viewer is back to
one" - and a one-element set IS back to one, whether it got
there by switching everything else off or by a host narrowing
the set to the object it just opened. Any Set answering null
made this depend on HOW the viewer arrived at one object rather
than on whether it is showing one.

It hid on a restored session and not on a live one, which is the
shape that made it hard to see: `updateVisibility` runs when the
panel is asked to change, so a page that showed the panel while
the set was still null kept it on screen after the set became a
Set - visible by inertia, with nothing to recompute it. Loading
a session recomputes everything from nothing, and the panel that
had been on screen all along did not come back.
```

### multi-l369-what-is-on-screen-has-change
Source: `src/parts/multi.js:369-385` (17 lines archived)

```text
🔴 WHAT IS ON SCREEN HAS CHANGED, SO A FOCUS IS ON THE WRONG
THING. A focus is one residue's NEIGHBOURHOOD - its side chains,
a slab cut to its depth, the camera moved in - and all three are
measured against the picture that was there when it was made.
Merge a second structure in and the slab, fitted to a residue of
the first, cuts straight through the one that has just arrived,
while the camera sits in a pocket that is now a corner of a
bigger scene. The mode STAYS ON - the reader did not leave it,
and the next click focuses in the new picture - but this focus
goes, the way it does when they click the background. The
per-object memories go with it: they name residues of a picture
that no longer exists.
...THE MODE ONLY. `view.focus()` and the embed's `v.focus(sel)`
call focusOn without ever entering it, and `focus()` then
`show_objects()` is two instructions of which both were asked
for. What this drops is a focus a READER made by clicking, whose
picture then changed under them.
```

### multi-l1605-and-it-is-lenient-on-purpose
Source: `src/parts/multi.js:1605-1624` (20 lines archived)

```text
🔴 AND IT IS LENIENT ON PURPOSE, WHICH IS NOT THE SAME AS
RIGHT. For any name at all, while nothing is merged, this
answers with the whole array - so a selector naming an object
that is not drawn addresses the one that is. That is how
`showSidechains({object: '1UBQ', ...})` came to write onto 6MRR.

Refusing here was tried and is WRONG AT THIS LEVEL: returning an
empty window for a name that is not current broke five gates at
once, because the load path resolves selectors - the clip, the
focus - at moments when the object they name is not yet the
current one, and "not current right now" is not the same
question as "not this object". A caller that knows it is writing
to ONE NAMED OBJECT can ask addressesObject and take
objectPositions instead, which is what parts/sidechains.js does.
Everything else keeps the behaviour it was built against.
A LONE OBJECT OWNS EVERYTHING, however long the array turns out
to be. Answering with a counted length instead means every path
that runs before the coordinates are in - the panel's, in
particular - materialises an empty set and reads as "nothing
here" rather than "all of it".
```

### object-api-l615-and-back-to-the-resting-s
Source: `src/parts/object_api.js:615-635` (21 lines archived)

```text
...AND BACK TO THE RESTING STATE, WHICH IS null. It was an
empty SET, and the reasoning was sound as far as it went - a set
naming objects that no longer exist would open the next load
into a merge of one - but an empty set is not "nothing is shown".
`objectMultiOn` IS `shownObjects instanceof Set`, so an empty one
is MULTI, ON, with every object switched off: a mode the reader
never asked for, surviving a Clear All.

And in that mode `addObject` joins each new object to the set,
which is exactly right when the reader chose Multi - a file
dropped while two structures are up must appear - so loading
three files after a Clear All merged all three. Nothing in the
markup said so beyond the Multi button being lit.

null has no dead names either, which is the whole of what the
empty set was for, and it is the state a fresh viewer starts in.
Reported through LocalFold, where each object is a different
prediction run: a restored session came back merged, so the
frames would not advance and `auto` colouring resolved to chain
instead of pLDDT (a merge of two objects has no PAE - see
_mergeObjects).
```

### object-api-l772-and-the-look-from-the-on
Source: `src/parts/object_api.js:772-789` (18 lines archived)

```text
...AND THE LOOK, FROM THE ONE PLACE THAT KNOWS IT.

This method used to state cartoonShade, lineWidth,
relativeOutlineWidth and outlineMode as literals - a fourth copy
of numbers that LOOK_DEFAULTS already holds - so Clear All
dropped richardson's shade of 0.7 to 1 and its outline of 1.0 to
3.0 and left them there, on a viewer still calling itself
richardson. Loading again did not put them back, because nothing
re-enters the style you are already in.

The latches go first: a reset that kept "the user has dragged
this" would restore the preset and then immediately override it
with the drag it is supposed to be clearing.
_widthByStyle is the per-style memory of a dragged Width; there
is deliberately no single "the user took it over" latch, because
one flag for both styles is how a tube radius arrived in cartoon
as a ribbon width - see tests/interaction.js, which forbids the
name outright and caught it being written back here.
```

### orient-l23-one-flight-per-viewer-not-o
Source: `src/parts/orient.js:23-89` (67 lines archived)

```text
ONE FLIGHT PER VIEWER, NOT ONE PER PAGE.

This was a module-level object, so every viewer on the page shared a single
animation state - and the last one to press Orient took it. The symptom is
quiet and looks like the feature is broken rather than the state: the
earlier viewer stops mid-flight at whatever angle it had reached, with
isOrientAnimating stuck true, so it never finishes and never clears its
shadow cache. Found on embed.html, where two sections orient as the page
loads and the first one simply did not zoom.

Held on the renderer, which is the thing a flight belongs to.
============================================================================
THE CAMERA PATH
============================================================================
A flight moves three things: where the camera looks (`centre`), how much it
takes in (`extent`), and the shape of that (`aspect`). Interpolating each of
them linearly is the obvious thing and it is why Orient overshot.

🔴 MAGNIFICATION IS 1 / EXTENT, SO A LINEAR RAMP IN EXTENT IS NOT A LINEAR
RAMP IN ZOOM. Going 38 A -> 8 A linearly, half the flight is spent between
38 and 23 - a magnification change of 1.6x - and the remaining 2.9x arrives
in the second half. The picture creeps, then rushes. Zoom is MULTIPLICATIVE,
so the even path is the geometric one:

    e(t) = e0 * (e1 / e0)^t

🔴 AND A PAN MUST BE EVEN ON THE SCREEN, NOT IN THE MOLECULE. Moving the
centre linearly while the extent shrinks fivefold means the last frames
cover five times the screen distance of the first. Together with the zoom
that reads as the camera swooping out and back - which is what was reported.

Screen speed is (dc/dt) / e, so for it to be constant dc/dt must be
proportional to e(t). Integrating e0 * k^t gives the pan weight:

    w(t) = (k^t - 1) / (k - 1),   k = e1 / e0

which is the fraction of the pan completed at t. At k = 1 that is 0/0 and
the answer is t - with no zoom, an even pan already IS even on screen - and
near 1 the expression is numerically poor, hence the explicit branch.

This is the core of Van Wijk & Nuij's smooth zoom-and-pan, minus the part
that also chooses the DURATION; the duration here is still the rotation's,
which is what keeps a flight feeling like one movement rather than two.
🔴 AND `zoom` IS PART OF THE MAGNIFICATION, NOT A SEPARATE MOVEMENT.
_viewportScale returns `baseScale(extent, aspect) * zoom`, and orient ramped
the zoom LINEARLY to 1.0 while this ramped the extent geometrically. A
geometric ramp times a linear one is not monotonic: with the reader zoomed
in at 2.5 and the extent closing on a selection, the product rises, dips and
rises again - sudden zoom in and out, mid-flight, with each half of the
camera doing exactly what it was told. Caught by counting writes to
viewerState during one flight: extent 58, center 58, zoom 57.

Both are multiplicative - a zoom of 2 means twice as big, exactly as half
the extent does - so both take the geometric path and their quotient, which
is what the eye sees, is geometric too.
...written through core/mol.js's setViewSpan, so the extent and the aspect
cannot be put down separately or in two conventions. Orient measures a
radius and a shape; what is STORED is the half-span pair, normalised one way
for everybody.
🔴 `frame` IS A TRAJECTORY FRAME IN THIS PROJECT, NEVER THE VIEWPORT.
The camera's is a VIEW SPAN. This helper was called `frame` for one
commit and `const frame = object.frames[currentFrame]`, eighty lines
below, shadowed it inside the very function that needed it - so the
call read `frame is not a function`, which is a shadowed binding and
looks nothing like a missing one. The two meanings had already been
mixed in `viewSpanOf`, `viewScaleMul` and `setViewTransform` before
they were renamed.
```

### orient-l94-and-what-must-be-even-is-the
Source: `src/parts/orient.js:94-116` (23 lines archived)

```text
🔴 AND WHAT MUST BE EVEN IS THE MAGNIFICATION ITSELF, NOT ITS INGREDIENTS.

The scale is `padding * min(w / ax, h / ay) / (2 * extent) * zoom`. Making
the extent geometric and the aspect linear makes each INPUT well behaved and
still leaves the output free to misbehave, because of the `min`: if one axis
grows while the other shrinks, the term that binds SWAPS part way, and the
minimum of a rising and a falling function rises and then falls. The picture
zooms in and back out with every input moving monotonically.

So the magnification is interpolated directly - geometric between the two
endpoint scales - and the extent is SOLVED to produce it:

    M(t) = M0 * (M1 / M0)^t          and      e(t) = S(a(t)) * zoom(t) / M(t)

where S(a) = min(w / ax, h / ay). At t = 0 that returns e0 exactly and at
t = 1, e1, so the flight still lands where it was told. **And when the two
endpoints have the SAME magnification it is constant for the whole flight**
- a reframing that does not change the zoom no longer animates one, which
is the case that was reported.

Needs the viewport, which is the one thing here that is not camera state;
without it this falls back to the geometric extent, which is what it did
before and is right whenever the aspect is not moving.
```

### orient-l237-what-to-orient-on-selection
Source: `src/parts/orient.js:237-259` (23 lines archived)

```text
WHAT TO ORIENT ON:
  selection INTERSECTED WITH what is visible, or just what is visible
  when nothing is selected. A hidden residue is not something you are
  looking at, so it cannot pull the view towards itself either way.

ASK THE MASK, NOT THE MODEL. This used to read getVisibility().positions,
which is the visibility MODEL - and that field is normalised to hold
every position whenever the mode is 'default'. Hide a chain (which sets
.chains and leaves the mode alone) or drag a PAE box (which sets
.heatmapBoxes and never touches .positions at all) and the field still said
"all of them", so the first branch matched and Orient framed the whole
structure. renderer.visiblePositions is the composed mask the renderer
actually draws from: null means everything is visible, an empty Set
means nothing is.

residueSelection is a Set, or null when nothing is selected; some paths
hand back an array, so normalise before asking for .size
WHAT TO ORIENT ON, WHEN THE CALLER SAYS SO. opts.positions is a set
handed in - parts/embed.js resolves a selector into it, so v.orient({type:
'L'}) frames the ligand - and it stands in for the live selection rather
than adding to it. Without this an embed could only orient on whatever
happened to be selected, which for a scripted close-up is the wrong
question: it framed the PREVIOUS selection and looked plausible.
```

### panel-l333-the-panel-s-skin-and-why-it
Source: `src/parts/panel.js:333-352` (20 lines archived)

```text
============================================================================
THE PANEL'S SKIN, AND WHY IT IS HERE RATHER THAN IN A STYLESHEET
----------------------------------------------------------------------------
The Style panel's rule is "one panel, two skins" - the markup is shared and
each page's own CSS dresses it. That worked because it is a handful of rules
per shell. This panel is FORTY-SIX, and they lived in src/app/style.css and
nowhere else - so mounting it in a notebook gave correct markup, working
verbs and a 340px column of browser-default buttons.

So the skin travels WITH the rows. `SCOPE` in front of every selector is
what makes it safe to inject into someone else's page: the embed passes its
container id (`#${id}`, the same scoping SHELL_CSS uses and for the same
reason), and a page that owns its whole document passes nothing.
🔴 EVERY var() CARRIES ITS FALLBACK, and that is not tidiness. These rules
were src/app/style.css's, where `--btn-radius` and `--color-gray-300` are
declared on :root a hundred lines above them; viewer.html and the embed's
shell declare neither, so an unresolved var() is not a default - it is an
INVALID declaration, dropped. The Show/Hide switch came out with no border,
no radius and height: auto, which is a browser-default button wearing the
right class. Measured as `switchRadius: 0` in tests/selection_shells.py.
```

### panel-l981-the-selection-panel-once-b
Source: `src/parts/panel.js:981-1000` (20 lines archived)

```text
============================================================================
THE SELECTION PANEL, ONCE (buildSelectionPanel)
----------------------------------------------------------------------------
The same move this file already made for the Style panel, one panel along.
It was two hundred lines of markup in index.html and nowhere else, so the
notebook and the embed had `parts/selectpanel.js`'s verbs in the download and
no control that could reach them - the shape of gap clip, orient, focus and
the side chains each came back from.

THE IDS ARE THE CONTRACT. Every verb in parts/selectpanel.js looks its own
DOM up by `getElementById`, so what makes them portable is that these ids are
the same in whichever shell mounted the panel. Renaming one here is renaming
it there.

🔴 AND THE ICONS ARE INLINE SVG, NOT A FONT. index.html loads Font Awesome
and `viewer.html` and the embed's shell do not, so `<i class="fa-solid
fa-trash-can">` is a bin on the website and an EMPTY SQUARE THAT DELETES
THINGS everywhere else. tests/selection_panel.py already had that rule and
checked it as a font family, which is the one spelling that cannot travel.
Three paths, ~600 bytes, and the button carries its own ink.
```

### panel-l1070-three-buttons-and-each-one
Source: `src/parts/panel.js:1070-1085` (16 lines archived)

```text
🔴 THREE BUTTONS, AND EACH ONE NAMES WHAT YOU GET. This was a
Show/Hide pair with a separate Plate switch beside it, and Show then
meant "whichever way it was last drawn" - which on a nucleotide is
the plate. So pressing Show on RNA gave you a plate, and a plate is
emitted per BASE PAIR: on a tRNA 42 of 76 bases have one, on
single-stranded RNA none at all. The reader pressed the button that
says Show and nothing appeared, which is github.com/sokrypton/py2Dmol#28.

Show is the real atoms now, which every residue has and which always
draws. Plate is the schematic, offered only where one can exist.
Nothing here decides between them on the reader's behalf any more.

The third button is added to the SAME `pair` kind rather than a new
one: the builder already loops over `buttons`, and the row wants one
segmented control rather than a control plus a modifier - which is
what the old arrangement was, and why the question had two shapes.
```

### picking-l58-the-index-is-earned-by-the-s
Source: `src/parts/picking.js:58-73` (16 lines archived)

```text
🔴 THE INDEX IS EARNED BY THE SECOND PICK OF A PROJECTION, and
that is not a tuning detail - without it this is a REGRESSION on
the very structure it was written for.

The index is keyed on screenFrameId, which bumps on every drawn
frame. Building it walks every position and every segment: 146 ms
on a 2,081,520-position capsid, against 44 ms for the scan it
replaces. So one pick per projection - which is exactly what
hovering over a view that is auto-rotating gives you, a new frame
between every mouse move - would build an index, use it once,
and throw it away, three times slower than scanning.

Counting picks per projection separates the two cases with no
guessing: a still view being hovered picks many times against one
projection and the build is repaid on the second pick; a moving
view picks once per projection and never builds at all.
```

### playback-l105-apply-selection-mask-after-f
Source: `src/parts/playback.js:105-119` (15 lines archived)

```text
Apply selection mask after frame data is loaded
🔴 QUIETLY, AND THE COMMENT BELOW USED TO BE WRONG BECAUSE OF
IT. _composeAndApplyMask renders unless told not to, so
"render once unless skipped" was two renders a frame - every
step of every trajectory drew the picture twice. Counted by
wrapping render() during playback of _traj_1tim.pdb:
["_composeAndApplyMask", "setFrame"] on every frame.

The load beside it already knew: _loadFrameData is passed
`true` on the line above, for exactly this reason.

It also hid the reason a frame rebuilt: stationDecline is
cleared at the top of each frame, so the second render wiped
what the first had recorded and every decline read "no reason
recorded".
```

### residue-sets-l502-and-a-change-here-is-a-chang
Source: `src/parts/residue_sets.js:502-523` (22 lines archived)

```text
🔴 AND A CHANGE HERE IS A CHANGE TO THE GEOMETRY, so it has to
say so. A base plate is built in the CAPTURE - it is a rung
between two rails, in group 1 of the mesh beside the ligands -
so turning the bases off removes faces from the drawing, and a
plain repaint draws the resident mesh that still has them.

Nothing else was saying it. The panel's own path happens to
invalidate whenever the SIDE CHAINS also changed, because
_setSidechains does - and it returns early when they did not, so
Hide on a structure with no side chains shown (which is every
nucleic structure at rest) changed the bases and rebuilt nothing.
Reported on 1YNE: hide, plate, hide, and the hairpin came back as
two translucent spheres and a handful of stray lines, drawn from
a mesh built for a state that no longer existed. The 2D painter
drew the same state correctly throughout, which is what said the
geometry was right and the MESH was stale.

The same shape as every other cache fault in this file, and the
same fix: the verb that changes what is drawn is the verb that
invalidates. Doing it here rather than in the panel also gives it
to the embed's and the notebook's routes, which never touched the
panel at all.
```

### savepanel-l94-what-there-is-to-record-inc
Source: `src/parts/savepanel.js:94-115` (22 lines archived)

```text
WHAT THERE IS TO RECORD, INCLUDING THE COMBINATIONS. A
trajectory can play while the view turns, and a drawing can build
up while it turns - the recorders could always do both, but the
panel had one button per source and no way to say "both", so the
combination depended on whether Rotate happened to be on when you
pressed Frames. It is a choice now, and pressing record cannot
mean two things.
FOUR WAYS TO PUT A TRAJECTORY AND A TURN IN ONE FILE, and the
difference between them is WHO DECIDES HOW LONG IT IS:

  F    the frames, played once, not turning. The trajectory
       decides: N frames at the chosen rate.
  R    a turn on the spot. You decide, in seconds.
  FR   frames-led. Every frame is played, once, and the rotation
       is fitted into however long that takes.
  RF   rotation-led. The turn runs for the seconds you asked for
       and the whole trajectory is fitted into it - so a long
       trajectory is sampled and a short one holds frames.

Which controls are worth showing follows straight from that
column: Sec means something only where YOU set the length, so it
is offered for R and RF and derived for the other two.
```

### savepanel-l165-wraps-the-embedded-viewer-s
Source: `src/parts/savepanel.js:165-179` (15 lines archived)

```text
WRAPS. The embedded viewer's panel is 180px wide and the
standalone page's column is wider; a row that wraps fits both,
where a fixed layout has to pick one and hang out of the other.
ONE ROW PER SUBJECT, WRAPPING FREELY. The embedded viewer's
panel is 180px wide and the standalone page's column is three
times that: a row that wraps fits both, and the controls simply
take a second line where they have to. What must NOT be here is
anything that forces a break - a spacer with flex-grow pushed the
camera button to the right edge, which in the narrow panel meant
a line of its own with nothing on it.
THE SETTINGS AREA IS A GRID TOO, of equal cells. As a wrapping
flex line the pairs packed edge to edge at whatever width each
happened to be, so nothing lined up with anything above it and a
row of six controls read as a paragraph. Equal cells put every
field in a column.
```

### savepanel-l198-one-size-for-every-control
Source: `src/parts/savepanel.js:198-217` (20 lines archived)

```text
ONE SIZE FOR EVERY CONTROL, AND THE PAGE DECIDES WHAT IT IS.

This was a hardcoded 28, under a note saying that both pages'
buttons were 28 too - which was true when it was written and
stopped being true the moment the notebook's buttons went to 24.
A number copied from somewhere else is a number that goes stale
silently: the Capture panel's selects stood 4px taller than the
Style panel's, in a column 180px wide where that reads as two
different kinds of control.

So it is MEASURED off the skin found above, which is the same
lookup the buttons already use. 28 remains the answer for a page
with no CSS at all - the standalone HTML export ships none, and
every control in it is inline-styled for exactly that reason.
MEASURED OFF THE ANCHOR, which is the Capture button this panel
is opening from and is therefore visible by definition. Querying
for the skin class instead finds #playButton first, and that is
display:none whenever the object has one frame - a measured
height of zero, which the guard below caught and turned back into
the stale 28 it was meant to replace.
```

### savepanel-l253-a-grid-three-columns-what
Source: `src/parts/savepanel.js:253-273` (21 lines archived)

```text
A GRID, THREE COLUMNS: what the row is, what it is set to, and
the button that does it. Everything used to be one wrapping line
per row, so the button sat wherever the settings left it - at the
end of the line, halfway along, or on a line of its own - and
the two rows lined up with each other only by accident. The
action column is fixed at the right, so Save and the record dot
are always in the same place, on top of each other, whatever is
showing between.
THE SAME RHYTHM AS EVERYTHING ELSE IN THE COLUMN. This box had
its own numbers - 8px of padding against the style panel's 5, a
6px top margin on top of the container's own 3px gap, and 6px
between rows against 3 - so it read as a different piece of
furniture sitting in the same drawer. Inline, because this panel
has to survive a page with no CSS at all (the standalone HTML
export ships none), so the numbers are repeated here rather than
inherited - but they are the same numbers.

No top margin: the container spaces its children with a gap, and
a margin on top of that is the gap counted twice. Where there is
no gap the panel simply sits against the button that opened it,
which is what "expands in place" means.
```

### savepanel-l653-no-second-name-for-the-same
Source: `src/parts/savepanel.js:653-671` (19 lines archived)

```text
NO SECOND NAME FOR THE SAME THING. This row used to be called
Record, under a row called Video, which read as two subjects;
it is the same one - the settings above, the button that uses
them here - so the block is named once and this row lines its
buttons up under them. With nothing recordable it is the only
video row there is, and then it does say Video.
THE RECORD BUTTONS GO ON THE VIDEO ROW, at the end of the
controls they use. They had a row of their own called Record,
which is a second name for one subject and, in a panel of
wrapping rows, a line break nobody asked for. The row wraps on
its own when it has to, and the button follows the settings
instead of sitting under them.
NO ROW WHERE THERE IS NOTHING TO RECORD. A Vid row whose only
content is "you cannot" is a rule, a name and a sentence spent
on an absence - and the panel is rebuilt whenever Rotate or Draw
is switched on or a trajectory arrives, so the row appears the
moment it can do something. The exception is a browser with no
recorder at all: video is missing there for a reason worth
saying, since nothing the user does will bring it back.
```

### selectpanel-l421-what-the-toggles-show-each
Source: `src/parts/selectpanel.js:421-440` (20 lines archived)

```text
WHAT THE TOGGLES SHOW. Each reflects the selection it applies to, so a
press is never a guess about the current state - which the +/- pairs it
replaced could not do at all: a selection already showing its side chains
looked exactly like one that was not.

THREE STATES, because a selection is a set. All of it has the thing, none
of it does, or some does - and "some" is neither, so it reads
indeterminate rather than picking a side. Clicking an indeterminate box
checks it, so the mixture resolves by turning everything on.
IS THIS ROW ABOUT A LIGAND? A ligand atom is a position of the file's
own: it owns no side chain and has no base plate, so a selection made
only of them reaches the side-chain row for one reason - its elements -
and every control on that row then means the LIGAND rather than a side
chain nothing in the selection has. One definition, read by the panel and
by the handlers behind it, so the row and its controls cannot disagree
about which of the two it is.

A MIXED selection is a side-chain row. Renaming the row the moment one
ligand atom joined a dozen residues would take the side-chain controls
away from the residues that do have them.
```

### selectpanel-l645-which-of-the-two-is-on-the-r
Source: `src/parts/selectpanel.js:645-666` (22 lines archived)

```text
WHICH OF THE TWO IS ON THE ROW. A protein side chain is drawn or it
is not; only a nucleotide has the plate as well, and only there is a
menu worth reading. Never both - two controls for one question is
what this row stopped being.
BY ITS LABEL, NOT ITS CHECKBOX. The input is invisible on its own -
absolutely positioned at zero opacity, with the label carrying the
word - so hiding it left "Show" on the row beside the menu that had
replaced it. The select IS its own visible element and hides itself.
...and on a LIGAND row the switch stays, meaning the ligand itself:
drawn or not drawn, which is the same two states a protein side chain
has. The menu never appears there - a ligand has no plate.
SHOW FIRST, ALWAYS, AND THE STYLE AFTER IT.

Every row on this panel answers "is this drawn" with a Show switch,
and the side-chain row answered it with a three-way menu instead
wherever the selection had a nucleotide - so the same question had
two shapes depending on what you had picked, and None hid inside a
list where every other row has a switch. The switch is the question
now; the menu is the second question, WHICH WAY, and it appears
beside it only where there is a choice to make - a nucleotide, which
can be a plate or its real atoms. A protein side chain and a ligand
have one way of being drawn, so they have no menu.
```

### selectpanel-l736-whether-the-main-chain-is-dr
Source: `src/parts/selectpanel.js:736-750` (15 lines archived)

```text
WHETHER THE MAIN CHAIN IS DRAWN, which two separate things can
answer no to, and the control has to mean both:

  the per-residue switch  (backboneHiddenSet - this row's own),
  and the visibility mask (a box drawn on the PAE matrix, a chain
  hidden, Hide pressed on a selection).

Reading only the switch, a residue hidden by a PAE box sat there
saying "Show" while nothing of it was on screen - reported exactly
that way. The set names what is HIDDEN, so a position in it is a
toggle that is off; the mask names what is VISIBLE, and null is
everything.
...over residues too: an appended atom is not a backbone position, so
it is never in the hidden set, and a chain whose backbone is hidden
read as Mixed as soon as its side chains were drawn.
```

### selectpanel-l797-and-plate-is-an-answer-onl
Source: `src/parts/selectpanel.js:797-815` (19 lines archived)

```text
🔴 AND `plate` IS AN ANSWER ONLY A NUCLEOTIDE HAS, so it is applied only
to the nucleotides. This asked `mode === 'full'` of the whole selection,
which is right while a selection is all one kind and silently destructive
the moment it is not: a protein residue has ONE way of being drawn, so
"draw it as a plate" resolves to "do not draw it".

Reported as github.com/sokrypton/py2Dmol#28 - 3Q0R, select chain B, Find
interactions, press Show, nothing happens. Chain B there is an
8-nucleotide RNA rather than the ligand it looks like, so the 48 residues
the Find had just gathered were 8 nucleotides and 40 protein; Show asks
hasBasesFor about the SET, gets true, picks `plate` - and that then turned
the side chains OFF for all 48, including the 40 the reader was looking
for. On 121P, whose chain C is a ligand and carries no nucleotide, the
same press picks `full` and works, which is exactly the report.

So the style question is per KIND, not per selection: the nucleotides
take the plate-or-atoms answer, and everything else is drawn whenever
anything is. `none` is still every residue, because "nothing drawn" is
an answer they all have.
```

### selectpanel-l1060-how-many-and-across-how-man
Source: `src/parts/selectpanel.js:1060-1076` (17 lines archived)

```text
HOW MANY, AND ACROSS HOW MANY OBJECTS - and no more than that. The
count changes what pressing a button does, so it earns its place;
the residue ranges beside it ("A 11-13, 20-21; B 5, 7") did not. In
a 340px panel they were set small, ran past the edge of the head and
were cut short, and the tooltip that held the rest is not something
anybody hovers a header for. The strip below shows what is selected,
in the place made for showing it.
🔴 AND THE COUNT IS GONE TOO. It was the last thing left in the head
after the residue ranges came out, and it is the same kind of thing: the
sequence strip below already shows what is selected, in the place made
for showing it, and a number over the top of that is a second answer to a
question nobody asked twice. What the head keeps is the word Selection
and the three actions.

The element stays, because the head's flex layout uses it as the
stretching middle between the title and the actions - and because
something else may yet want to say something there. It is left empty.
```

### selectpanel-l1217-the-panel-a-gesture-came-fro
Source: `src/parts/selectpanel.js:1217-1234` (18 lines archived)

```text
🔴 THE PANEL A GESTURE CAME FROM IS THE CURRENT ONE.

The host is module scope, so naming a root at wire time only changes
WHICH viewer wins on a page with two of them - the last to be built
instead of the first in document order. Neither is the one that was
clicked.

So each panel claims the host on the way in, from a CAPTURING listener
on its own container: capture runs before any listener on a descendant,
so by the time a control's own handler executes, `byId` and
`selectionHost.renderer()` already answer for the viewer the reader is
touching. One hook per panel rather than a wrapper around forty
handlers, and it covers the controls built later too - the colour cells
are made on the first open of a menu.

The canvas is inside the container as well, so a PICK claims it too,
which is what makes the right panel open when the right structure is
clicked.
```

### selectpanel-l1347-the-colour-modes-from-the-o
Source: `src/parts/selectpanel.js:1347-1369` (23 lines archived)

```text
THE COLOUR MODES, FROM THE ONE LIST THAT ALREADY EXISTS.

The Style panel's #colorSelect is built from parts/panel.js and is
the project's list of colour modes; reading its options here means a
mode added there appears in the picker too, and - the part that
cannot be rewritten from a table - the picker inherits the panel's
decision about which are HIDDEN UNTIL USEFUL. `object` means nothing
with one structure on screen and `entropy` means nothing without an
MSA, and both are hidden by the same code that hides them above.

'auto' is dropped because the select's own first entry is Auto and
means something STRONGER: not "resolve the global mode here" but
"have no opinion at all", which is a cleared override.
🔴 AND `ss:pymol` IS A COMPOSITE, WHICH THIS LIST MUST COLLAPSE.
It is the only value the Style dropdown carries that says two
things - the mode `ss` AND the viewer-wide `ssPalette` - and
resolveColorHierarchy knows only the first: stored at a position it
is not a mode name, so applySpec files it as a LITERAL and the
residues draw from hexToRgb('ss:pymol'), which is grey. Splitting it
the way parts/ui.js does is no better here, because the palette is
the VIEWER's: picking Jmol for four residues would repaint every
sheet on the page. The picker chooses the SCHEME and leaves the
palette where it belongs, so both options collapse to one `ss`.
```

### selectpanel-l1396-a-mode-is-a-colour-answer-n
Source: `src/parts/selectpanel.js:1396-1413` (18 lines archived)

```text
A MODE IS A COLOUR ANSWER, NOT A COLOUR, so it cannot be a
swatch - and a selection can hold one. The hierarchy has
taken a mode name at position level since it was written
(applySpec in core/mol.js), and obj.sidechainColor takes one
too; nothing could SAY one. Set the backbone to Chain and a
pocket's side chains to Hydropathy and both answers are on
one picture.

AUTO IS THIS CONTROL'S FIRST ENTRY, not a button beside it.
It used to be a row of its own, which was right while the
menu held colours and nothing else; with a mode list in the
same menu, two things reading Auto a few pixels apart is a
coin toss over which one you want. Auto here is the same
action it always was - CLEAR the override - which is what
makes it stronger than the 'auto' MODE: that one resolves
the global scheme at this position, this one leaves the
position with no opinion, so an object-wide colour still
reaches it.
```

### sidechains-l124-a-covalently-bound-ligand-op
Source: `src/parts/sidechains.js:124-146` (23 lines archived)

```text
====================================================================
A COVALENTLY BOUND LIGAND OPENS ATTACHED

The file's `covale` records name a side-chain ATOM - CYS SG to a
haem's CAB - and src/io/parse.js keeps them as `covalentLinks` for
_materialiseSidechains to resolve. That resolution needs the atom to
EXIST, which it does only while its side chain is shown, so on a
structure nobody has clicked yet the bond the file declares is a bond
nothing can draw: the ligand opens floating beside a ribbon with no
visible attachment, which is the picture github.com/sokrypton/py2Dmol#29
reported.

So the residues at the ends of a DECLARED link open with their side
chains out. It is a small set by construction - one residue per chain
on 1A09, two on 1BBH, one on 1BJP - because it is not "residues near
a ligand", which is a binding site and a different picture; it is the
handful the file went out of its way to say are BONDED to one.

🔴 ONCE, AT LOAD, NOT A RULE RE-APPLIED PER FRAME. A reader who turns
one of these off has said something, and a default that came back on
the next frame step would be overriding them. The flag is what makes
it a starting state rather than a policy, and it is on the OBJECT so
a second structure loaded beside the first gets its own.
```

### sidechains-l172-and-what-colour-they-are-wh
Source: `src/parts/sidechains.js:172-195` (24 lines archived)

```text
====================================================================
AND WHAT COLOUR THEY ARE, WHICH IS A SEPARATE QUESTION

The storage has been here since the selection panel was written -
`obj.sidechainColor`, keyed by RESIDUE because a side-chain atom is
a position only while it is drawn and its index is reissued whenever
the set changes - and `src/parts/selectpanel.js` was the only thing that
could reach it. Same rule as _setSidechains above, one layer along:
a capability in the bundle that no interface reaches is not shipped.

UNSET MEANS FOLLOW THE RESIDUE. That is what makes this worth having
rather than colouring the residues: recolour a main chain and the
side chains that were never given a colour of their own come with
it, and the ones that were stay put. Colouring side chains by
hydropathy over a backbone coloured by pLDDT is two questions on one
picture, and there is no other way to ask both.

ONLY THE CARBON SKELETON MOVES. Element colouring is on by default
and resolves FIRST, so oxygen stays red and sulfur stays gold - the
element table returns null for carbon and for a bond's midpoint, so
those are the atoms that fall through to this. That is PyMOL's
colour-by-element too, and `hideElements(sel)` is how you get a flat
colour instead.
====================================================================
```

### slots-l209-every-slot-is-the-same-size
Source: `src/parts/slots.js:209-224` (16 lines archived)

```text
🔴 EVERY SLOT IS THE SAME SIZE UNLESS SOMETHING SAYS OTHERWISE, and
that is the size the caller asked the VIEWER for. It used to be the
display size for the structure and `heatmap.size` for the panel - two
different numbers for two boxes side by side, because one of them was
called small. `heatmap.size` still decides what a MAP is: the panel
outside a slot, and how far a matrix is resampled on the way over
(viewer.py's _map_cap). Neither of those is a box in a row of boxes.
"Something" is the shell's stylesheet (`cssOwned`) or an inline size on
the box itself, which makeSlot has already moved onto the body - so
this only fills in what nobody stated.
🔴 AND THE MAP IS STILL CAPPED AT `heatmap.size`, 300 by default: in a
box larger than that a resampled matrix is drawn up to the box, which
is a hair softer than it was when the box was 300 too. The dial is
`heatmap_size`; the cap is not raised with the box because the matrix
is the biggest thing a notebook payload carries and doubling it is not
something a size= should do quietly.
```

### slots-l324-a-structure-that-blinks-is-n
Source: `src/parts/slots.js:324-353` (30 lines archived)

```text
🔴 A STRUCTURE THAT BLINKS IS NOT A STRUCTURE THAT LEFT. The empty case
above - "with nothing to draw, the first slot takes the first thing
there is" - is a FIRST-TIME default, and it was being re-decided on
every frame. Every ingestion path empties an object before the new
frames land (`existing.frames.length = 0`, then addFrame), so for the
one or two frames in between there are no coordinates, and a
renderer-level map - LocalFold keeps a live contact map through a whole
fold - was the first thing there was. Slot 1 swapped to it and back.

Reported as: when the last frame is added, after diffusion and the
confidence come back, the contact map briefly replaces the structure.
Measured on that sequence, sampling the slot every animation frame:
structure -> contact -> structure.

So the default applies while no structure has EVER been there, which is
the case it was written for - a fold whose trunk has produced a map and
no coordinates yet. After that slot 1 is the structure's and an empty
canvas for two frames is the honest picture: it is what the reader was
already looking at, with nothing in it for a moment.
A host that WANTS the map first says so (`setSlots`), and that is
`want[0]`, which is tested first and is how LocalFold opens a fold.

🔴 AND THE HOLD IS PER OBJECT, OR IT SWALLOWS THE CASE IT IS FOR. A
reader who SWITCHES to an object with no coordinates - a trunk that has
produced a map and nothing else - must still get the map first; that is
a standing state, not a blink. What separates the two is which object is
being drawn: a blink is the SAME object mid-update, a switch is a
different one. So this remembers the object the coordinates belonged to
and holds the slot only for that one. tests/slots.py already asserts the
switch case and fails a hold that does not make the distinction.
```

### style-l105-a-named-preset-is-two-steps
Source: `src/parts/style.js:105-120` (16 lines archived)

```text
A NAMED PRESET IS TWO STEPS FROM TUBE, IN THIS ORDER.

setPreset assigns this.style = 'cartoon' but does none of the work
of ARRIVING there - the heap check, the recalled per-style
settings, the cache invalidation below. Called from tube it left
every field saying cartoon while the canvas went on showing the
tube, and only a second switch repainted.

Setting stylePreset and falling through does not work either: the
path below short-circuits on _recallStyleSettings, which restores
whatever cartoon was last set to and returns - so tube -> ribbon
drew richardson, the remembered one, while reporting ribbon.

So: enter the cartoon by the normal route, then switch preset. The
guard is `style !== 'cartoon'`, because 'cartoon' resolves to
richardson too and would recurse here forever.
```

### ui-l213-the-style-panel-is-built-no
Source: `src/parts/ui.js:213-228` (16 lines archived)

```text
THE STYLE PANEL IS BUILT, NOT WRITTEN OUT - and built HERE, before anything
below reaches for a control inside it. Both pages used to carry the same two
hundred lines of markup under a note saying to edit both, and had already
drifted apart; parts/panel.js is the one copy now.

The order matters and cost an hour: inserting it further down, next to the
Style button that opens it, left `colorSelect` null two hundred lines earlier
and wireViewerUI died on an unguarded addEventListener - reported as
"Failed to initialize viewer" with no viewer and no clue.

A page that still ships its own panel keeps it, so a hand-made shell is safe.
WHERE IT GOES IS THE PAGE'S BUSINESS, and it says so with an empty
#stylePanelMount. Deriving the spot from the Style button does not work: the
two pages put that button in different containers - a .btn-row grid in one, a
.toolbar-row flex in the other - so the panel landed inside a toolbar and
rendered 111px wide with zero-width sliders.
```

### ui-l234-and-the-selection-panel
Source: `src/parts/ui.js:234-250` (17 lines archived)

```text
...AND THE SELECTION PANEL, the same way and for the same reason. It was two
hundred lines of markup in index.html, so the verbs in parts/selectpanel.js -
colour, side chains, elements, bases, SSE, contacts, visibility, Find - were
in every download and reachable from one page.

AFTER the style panel, not before: the colour picker's list of schemes is
read off #colorSelect, which the style panel builds, and wireSelectionPanel
runs it at wire time. Built first, the picker comes up with no schemes at all
and nothing says so.

🔴 AND IT IS ASKED FOR, WHERE THE STYLE PANEL IS NOT. Mounting it always
would put it in every existing notebook, where a click picks nothing - so
the panel would sit there, never opening, which is the "control the shared
panel shows and no shell wires" fault wearing a new coat. `selection.enabled`
is the one key: the renderer reads it for the CLICK and this reads it for the
PANEL, so the gesture and the thing that shows its result arrive together or
not at all.
```

### ui-l725-how-wide-the-width-control-g
Source: `src/parts/ui.js:725-747` (23 lines archived)

```text
HOW WIDE THE WIDTH CONTROL GOES, PER STYLE.

A tube is a solid stroke and keeps reading as one when it fattens, so it
goes to 5.0; the cartoon keeps the 4.7 the control has always had.

The ceiling is deliberately modest, because the two renderers agree less
well the wider the stroke gets. Measured on 1TIM, GPU against the 2D
pass, mean absolute difference per pixel: 3.40 at width 2, 3.41 at 3,
3.85 at 4, 4.14 at 5. The visible part is the outlines: as capsules
overlap more, the GPU keeps fewer of them than the 2D pass does (thin
dark pixels at width 5: 7,233 against 9,913), so a wide tube reads as a
smoother mass there and as a drawn one here. None of that is new - the
same gap is in the pre-GPU-optimisation build at the default width - it
just grows with the control, which is reason enough not to open the
control very far.

The VALUE comes down with the ceiling when the style changes. A slider
pinned at its maximum while the renderer holds a larger number is a
control that lies about the drawing, which is the same failure the
LOOK_DEFAULTS table exists to prevent. Width is remembered per style
now (_widthByStyle), so a tube at 5 no longer walks into a cartoon whose
slider stops at 4.7 - this stays as the guard for a width arriving from
anywhere else, a restored session among them.
```

### ui-l1121-a-station-table-earned-by-t
Source: `src/parts/ui.js:1121-1140` (20 lines archived)

```text
🔴 A STATION TABLE, EARNED BY THE GESTURE RATHER THAN TAXED ON EVERYONE.

Thickness and flatness move coordinates and the two per-station scalars
and nothing else - 201 ribbon prims, 454 stations and 1019 mesh faces at
every value of either - so the station table can update them instead of
rebuilding. But the table is only BUILT when stationDraw is on, and that
costs 3-5% on every mesh build (15.2 ms against 16.0 at 494 residues,
79.1 against 81.4 at 2,500), which is why it is gated in the first place.

So it is switched on by touching one of these sliders. The first change
rebuilds and builds the table with it; every one after is a station
update. Someone who never touches them never pays, and someone who does
pays once.

🔴 THE TABLE IS THE MACHINERY AND A SLIDER MAY ASK FOR IT. It used to be
paired with a pin - the promise that the secondary structure holds
still across frames - and the two were deliberately kept apart here, because
turning the pin on would have frozen the assignment of a structure nobody
asked to freeze. The pin is gone; the table is not, and a flatness change
still takes the fast path and draws what a rebuild draws.
```

### ui-l1657-set-view-to-the-first-frame
Source: `src/parts/ui.js:1657-1673` (17 lines archived)

```text
Set view to the first frame of the FIRST object, and deliberately.

🔴 CHOOSING BY FRAME COUNT WAS TRIED AND DECLINED. A static backdrop
added beside an animated object opens on the backdrop, which has no
play controls - reported as "the player doesn't have the protein
visible" - and the obvious repair is to open on whichever object has
the most frames. It was built, measured and turned down: a viewer
that reorders your objects behind your back is a surprise of its own,
and the order they were added in is the one thing the author of the
page actually chose. The remedy for that report is to add the
animated object first, or to use the Object menu.

What the attempt cost, kept because it is worth knowing: moving this
line moves what EVERY load-time request resolves against, and one of
those - show_sidechains(name=...) - silently stopped arriving. See
_writeTargets in parts/sidechains.js, which is the real bug it found
and which stays fixed.
```

### ui-l1702-and-turn-it-to-face-the-r
Source: `src/parts/ui.js:1702-1716` (15 lines archived)

```text
...AND TURN IT TO FACE THE READER, which Python used to do.

best_view() ran in viewer.py with numpy and shipped a matrix in
the payload, because the JS side had no SVD without numeric.js -
a CDN script on every page. svd3 in src/io/math.js replaced that, so
the search runs here now and there is one implementation of it
rather than two that could disagree.

Not animated: the viewer has only just appeared, and a cell that
opens mid-flight looks like a bug rather than a flourish.

...OF WHAT IS ON SCREEN, so which objects those are is settled
first. Several structures reframe the camera between them, and
orienting before that framed one of them and then widened away
from the answer.
```

### ui-sync-l753-the-replay-window-broadcast
Source: `src/parts/ui_sync.js:753-767` (15 lines archived)

```text
THE REPLAY WINDOW. BroadcastChannel does not retain: a cell output
that posted its frames before this viewer's channel was open lost
them for good. On a notebook REOPEN that is the normal case, not an
edge - every output iframe loads at once and the viewer's is half a
megabyte against an update cell's kilobyte.

So the viewer announces itself and the update cells post again (see
_send_incremental_update in viewer.py). They arrive in whatever order
the iframes happen to run, so during the 800 ms replay window messages
are held and sorted by seq before delivery. Outside the window nothing
is held and a live stream pays nothing: appliedSeqs deduplicates
already-applied updates (e.g. Jupyter direct call followed by its
broadcast copy), and causal op-log replay handles late out-of-order
updates. NotebookPublisher emits contiguous +1 sequence numbers
(show() takes seq 1).
```

### viewport-l41-an-inline-width-is-a-width-n
Source: `src/parts/viewport.js:41-64` (24 lines archived)

```text
====================================================================
🔴 AN INLINE WIDTH IS A WIDTH NO STYLESHEET CAN OVERRIDE, AND THAT IS
WHY THIS PAGE COULD NOT BE MADE RESPONSIVE IN CSS.

`canvasContainer.style.width = ...` is an inline style. No media
query, no container query and no amount of specificity beats one -
only `!important` does. So every responsive rule written against
#canvasContainer lost to an attribute this function had already set,
and the failure looks like a media query that is not matching.

A page that sizes its own viewer SAYS SO, on the container, and then
this writes nothing and CSS owns the box. The ResizeObserver below
needs no change at all - it already reads the container's measured
size and drives the canvas from it, which is exactly what a fluid
layout wants.

OPT-IN, BECAUSE THE NOTEBOOK NEEDS THE OPPOSITE AND NEEDS IT IN THE
MARKUP. viewer.py substitutes the size as an inline style and RAISES
if the token is gone - Colab inserts output HTML with innerHTML,
which never runs a script, and sizes its output iframe from what it
measures in that window. Take the inline size away there and the
measurement falls back to the stylesheet's 600x600, which is the
white space under a grid that rule exists to prevent.
====================================================================
```

### viewport-l156-a-host-s-box-contains-the-ca
Source: `src/parts/viewport.js:156-171` (16 lines archived)

```text
🔴 A HOST'S BOX CONTAINS THE CANVAS, SO FOLLOWING IT WHOLE FEEDS BACK.
#canvasContainer is a box of its own whose size the page sets, and the
canvas fills it - no loop. A bare host is not: its height is whatever its
contents come to, the canvas among them, so "make the canvas the height of
its host" reads its own answer back. With anything else inside the host -
a caption, a toolbar, one div - each pass added that thing's height to the
canvas, the host grew by the same amount, and round it went: measured, a
60px block took a 152px canvas to 2,312px in under a second, with Chrome
logging "ResizeObserver loop completed with undelivered notifications".

What the canvas may have is the space LEFT: the host's content box, less
everything else in it, less the canvas's own margins - which is exactly
the canvas's current height when it is the only thing there, so the
measurement is a fixed point and the loop cannot start. A host with a
height of its own still hands over what it has, which is the case this
follow exists for.
```

### viewport-l235-a-box-that-measures-nothing
Source: `src/parts/viewport.js:235-250` (16 lines archived)

```text
🔴 A BOX THAT MEASURES NOTHING IS HIDDEN, NOT SMALL. This clamped
it to a 1x1 canvas, which cost nothing while the only hidden
viewer was one not yet shown - and a view in a slot's park
(parts/slots.js) is hidden and coming back, so every trip there
threw the drawing buffer away and the return rebuilt the mesh at
the size it had left at. `measure` already said this; the
observer did not ask it.

🔴 AND COMING BACK IS NOT ALWAYS A CHANGE OF SIZE. Skipping the
hidden entry leaves `lastWidth` at whatever it was, so a box that
is hidden and shown again at the SAME width reports "not moved"
and nothing re-applies - which is right when the canvas kept its
size, and wrong when anything resized it meanwhile. Measured: a
clear and a fresh load left a 100x100 canvas in a 600px box, for
good. So being hidden is remembered, and the first real
measurement after it is applied whether or not the number moved.
```

### visibility-l172-and-the-same-answer-without
Source: `src/parts/visibility.js:172-186` (15 lines archived)

```text
🔴 AND THE SAME ANSWER WITHOUT BUILDING IT, where the record
already says it covers everything. `positions` is in the object's
own numbering and the span is its length, so a set at least that
big names every local index there is - which is "all of this
object", which is null. Nothing else may be restricting: a chain
set or a heatmap box would cut it down again.

This is the common case, not a corner: setVisibility normalises
default mode by filling `positions` with every index, so an
object nobody has touched arrives here with a full set. Building
it out cost 395 ms on a capsid, for null.

An OVERLAY does not take this path and must not: `positions` is
in frame 0's numbering while the span covers every frame, so the
comparison is false and the loop below runs, which is right.
```

### visibility-l239-a-set-that-covers-the-whole
Source: `src/parts/visibility.js:239-258` (20 lines archived)

```text
🔴 A SET THAT COVERS THE WHOLE OBJECT IS "ALL OF THIS OBJECT",
WHICH IS WHAT NULL MEANS. Saying it as a set rather than as null
is the same answer at ten times the price, and the caller then
discovers it covers everything and produces a null mask anyway.

It is reached constantly, not rarely: setVisibility normalises
default mode by populating `positions` with EVERY index - "this
ensures default mode always has positions filled, simplifying all
selection logic" - so hasPos is true for an object nobody has
touched, and this builds one entry per position to say so.

Measured inside _composeAndApplyMask on a 2,081,520-position
capsid, which ends with visiblePositions === null either way:

    this loop            395 ms -> 0
    copying it into vis  204 ms -> 0

The span is finite here - the caller passes the next object's
offset, or the base count for the last - so this is a count, not
a guess.
```


<a id="mol-l152-richardson-is-the-cartoon-draw-path-with-a-per-s"></a>
### `src/core/mol.js` (around line 152)

```text
// Richardson is the cartoon draw path with a per-SS profile preset.
// ...set properly a few lines down, once stylePreset is resolved.
// It used to be decided HERE, by whether the config NAMED the
// preset - while stylePreset below defaults to richardson when it
// does not. So a viewer built with style:'cartoon' and no preset
// reported stylePreset 'richardson' and drew none of it: every
// fallback in this constructor asks cartoonRichardson, and it was
// false. py2Dmol.view(style='cartoon') has never been Richardson.
```

<a id="mol-l839-the-default-is-built-once-per-shape-not-once-per"></a>
### `src/core/mol.js` (around line 839)

```text
// 🔴 THE DEFAULT IS BUILT ONCE PER SHAPE, NOT ONCE PER FRAME. A
// field the frames do not carry - position_elements on a CA-only
// trajectory, say - took a fresh n-element array on every step, so
// its contents never changed and its IDENTITY changed every time.
// That is an allocation a frame, and it defeats every cache that
// asks "is this the same data?" the cheap way: the segment colour
// key compared six arrays by identity and one of them was new each
// step, so the key never matched once.
//
// Cached per field and per length, and only for the DEFAULT - a
// real array is passed through exactly as before.
```

<a id="mol-l872-the-ribbon-trace-is-not-dropped-here-and-it-used"></a>
### `src/core/mol.js` (around line 872)

```text
// 🔴 THE RIBBON TRACE IS NOT DROPPED HERE, and it used to be.
//
// The reasoning looked sound - the trace is a curve through these
// segments, so it goes stale with them - and it broke the thing it
// was protecting: toggling Cyclic invalidates AFTER the rebuild
// that would have refilled it, so the trace went to null and
// nothing ever asked for another. The selection went back to
// chording every helix and stayed that way.
//
// It does not need dropping. A cartoon BUILD refills it, and a
// build happens exactly when the ribbon changes - that is what the
// mesh signature is for, and it is deliberately generous. Between
// two builds the ribbon is the same ribbon.
```

<a id="mol-l1252-a-2d-canvas-is-a-2d-canvas-the-screen-s-or-an-ex"></a>
### `src/core/mol.js` (around line 1252)

```text
// A 2D CANVAS IS A 2D CANVAS, the screen's or an export's. It used
// to insist on the screen one, which is why Capture was always the
// 2D drawing however the viewer was drawn: saveImage renders into a
// canvas of its own at k times the size, and that is a display of
// k times the density as far as this stage is concerned. An SVG
// context is still refused - there is no vector to hand back from a
// raster - and so is a buffer the driver will not make that big,
// which the GPU module checks for itself.
```

<a id="mol-l1665-and-no-wider-than-it-has-to-be-every-depth-bias-"></a>
### `src/core/mol.js` (around line 1665)

```text
// ...AND NO WIDER THAN IT HAS TO BE. Every depth bias in both
// shaders - the outline's, the tube's skirt and caps - is a
// constant in NDC, so widening the range makes each of them stand
// for a LARGER distance in Angstrom. Measured on 1TIM + 1UBQ with
// a range 20% too wide: the cartoon's outline lost to the tube
// behind it over a fifth of the pixels where the two overlap.
// maxExtent is already the bounding radius of what is drawn; the
// margin covers a capsule's bulge and a ribbon's thickness.
```

<a id="mol-l1738-which-segments-are-drawn-and-in-no-particular-or"></a>
### `src/core/mol.js` (around line 1738)

```text
// WHICH SEGMENTS ARE DRAWN - and in no particular order, which is
// the whole point of being here. The 2D pass sorts this list back
// to front because its painter has nothing else to resolve overlap
// with; the GPU has a depth buffer.
//
// KEPT BETWEEN FRAMES. The answer depends on the mask and the
// segment list and on nothing else - not on the view - so turning
// the model does not change it. Rescanning anyway cost 2.5 ms of a
// 20 ms frame at 320,000 positions.
//
// Pointer comparison is exact here: core/mol.js only ever
// ASSIGNS visiblePositions (null, a new Set, or a freshly combined
// one) and rebuilds segmentIndices into a new array. Neither is
// edited in place, so an unchanged pointer is an unchanged answer.
```

<a id="mol-l1986-and-the-context-when-there-is-one-this-asked-fro"></a>
### `src/core/mol.js` (around line 1986)

```text
// 🔴 AND THE CONTEXT, WHEN THERE IS ONE. This asked from STATE
// alone, and the comment beside it said being wrong costs a
// repaint and never a wrong picture - which was true while the
// answer only chose WHEN to do work. It also gates the CPU
// occlusion pass, and that is work the fallback NEEDS: an SVG
// export refuses the GPU (see _gpuWillTake) but this said yes, so
// the shadows were never computed and the vector came out flat.
// gpu + tube + svg, reported as "the shadow is lost".
```

<a id="mol-l2483-and-the-container-wired-to-it-the-canvas-the-con"></a>
### `src/core/mol.js` (around line 2483)

```text
// ...and the container wired to it: the canvas, the controls, the data
// the page arrived with, and the public API. See parts/ui.js.
//
// TWO WIRERS, CHOSEN BY THE CONFIG AND NEVER BY WHAT HAPPENS TO BE LOADED.
// parts/ui.js expects the notebook's markup - forty-two controls it looks
// up by id - and parts/embed.js expects a bare canvas. A page that asks for
// the embed and did not load it gets a clear error here, not the panel
// wirer reaching for controls that are not there.
```

<a id="mol_config-l125-and-what-is-near-it-residueswithin-is-the-render"></a>
### `src/core/mol_config.js` (around line 125)

```text
// ...AND WHAT IS NEAR IT. residuesWithin is the renderer's own search, on
// a spatial grid it keeps between calls, and it already backs the web app's
// Find-interactions button. {near: sel} is that search as a selector, so
// "the residues lining this pocket" is one expression rather than a script.
//
// TWO FLAT KEYS, not one nested object. This was
// {within: {of: sel, angstroms: 5}} - a selector inside a wrapper inside a
// selector, three levels deep to say one thing - and `angstroms` is nearly
// always left at its default anyway.
//
// ATOM TO ATOM, not centre to centre: a residue counts if any of its atoms
// is within the cutoff, side chains included, which is what makes 5 A a
// contact shell rather than a rough sphere.
```

<a id="mol_config-l148-and-the-complement-last-not-x-is-everything-the-"></a>
### `src/core/mol_config.js` (around line 148)

```text
// ...AND THE COMPLEMENT, LAST. {not: x} is everything the rest of this
// selector matched, minus what x matches - so {not: 'B'} on its own is
// every position except chain B's, and {chain: 'A', not: {residues: [1]}}
// is chain A without its first residue.
//
// It composes with the verbs rather than replacing them: hide and show are
// OPERATIONS on the visible set and this is an OPERAND. Inverting one is
// not the same as inverting the other - resetVisibility() then
// hide({not: x}) draws only x, while hide(x) alone leaves whatever else
// was already off the screen where it was.
```

<a id="mol_config-l362-named-color-map-for-common-color-names"></a>
### `src/core/mol_config.js` (around line 362)

```text
// Named color map for common color names
// Selection indicator. The cartoon plugin has its own copy of the colour
// (cartoon/geom.js, SELECTION_INK_CSS) because it is a separate file
// loaded independently; keep the two in step. The WIDTHS differ by design:
// this style adds to its line width, the cartoon sets an absolute stroke,
// hence EXTRA here and WIDTH there.
// Click targets are sized from the tube stroke, but the cartoon draws a
// ribbon several times wider; without this the fat parts of a helix are
// not clickable. Kept modest so background clicks still deselect.
```

<a id="mol_config-l550-a-ring-has-no-first-or-last-residue-but-the-ramp"></a>
### `src/core/mol_config.js` (around line 550)

```text
// A ring has no first or last residue, but the ramp does: it runs
// out of hue at the C-term and puts blue hard against red exactly
// where the backbone closes, drawing a seam the structure does not
// have. Going the full circle - blue, cyan, green, yellow, red,
// magenta, back to blue - makes the colour as continuous as the
// chain. The span is one residue LONGER than the chain so the step
// from the last residue round to the first is the same size as
// every other step, instead of landing on the same hue twice.
```

<a id="mol_config-l651-five-buckets-not-a-ramp-a-gradient-over-twenty-r"></a>
### `src/core/mol_config.js` (around line 651)

```text
// FIVE BUCKETS, NOT A RAMP. A gradient over twenty residues reads as twenty
// slightly different colours, which is a picture you cannot name anything in.
// Buckets you can point at - "the orange ones are the core" - and that is the
// whole reason to colour by hydropathy rather than by anything else.
//
// The ramp is orange to blue, so it survives every kind of colour blindness
// and there is no second table for it - unlike the chain and rainbow palettes,
// which are hue wheels and need one.
```

<a id="mol_config-l984-one-switch-two-spellings-and-the-same-object-und"></a>
### `src/core/mol_config.js` (around line 984)

```text
// 🔴 ONE SWITCH, TWO SPELLINGS, AND THE SAME OBJECT UNDER BOTH.
// The panel draws the PAE and whatever else a frame carries, so the
// key is `heatmap` - but `pae` is what Python's `view(pae=True)`
// sends, what every config a host page has written says, and what a
// saved session holds. An unrecognised key here is not an error, it
// is a panel that never mounts with nothing thrown, which is the
// same reason the markup ids kept their old spellings.
//
// ALIASED BELOW TO THE SAME OBJECT rather than copied: two fields
// that must agree are two fields that can disagree, and this file
// has half a dozen entries about exactly that.
```

<a id="mol_config-l1018-style-preset-keys-are-passed-through-only-when-t"></a>
### `src/core/mol_config.js` (around line 1018)

```text
// Style-preset keys are passed through ONLY when the caller actually set
// one. Substituting a default here would make every value look explicit
// to the renderer, which resolves the per-style presets (richardson wants
// thickness 0.7, width 2.0, a tinted outline, no cel banding) for exactly
// the keys that were left out - so defaulting them silently flattened
// richardson into cartoon for any caller who set only `style`.
// arrows/pencil/sheet_flat additionally used to be dropped outright:
// they were absent from this object, so view(arrows=False) never reached
// the renderer at all.
```

<a id="mol_config-l1082-and-the-panel-s-switch-answers-to-its-old-name-a"></a>
### `src/core/mol_config.js` (around line 1082)

```text
// ...and the panel's switch answers to its old name as well. THE SAME
// OBJECT, not a copy: `config.pae.enabled` is what a host page, a saved
// session and this tree's own older readers all say, and an alias that
// can drift from what it aliases is worse than no alias. (`pae_size` is
// already folded into `heatmap.size` above, so nothing is left to
// preserve separately - the block that used to sit here wrote
// `normalized.pae.size` and became a TypeError the moment `pae` stopped
// being the normalised key.)
```

<a id="geom-l23-length-of-a-vector-which-is-not-what-math-hypot-"></a>
### `src/cartoon/geom.js` (around line 23)

```text
// LENGTH OF A VECTOR, WHICH IS NOT WHAT `Math.hypot` IS FOR. That builtin
// exists to survive arguments whose squares overflow or underflow a double,
// and it pays for that with a compensated summation. Nothing here is ever
// near 1e154: these are Angstroms and unit normals, and their squares live
// around 1e4. Measured over two million random triples in a 200A box the two
// answers differ 37.5% of the time, by at most 4.4e-16 relative - and ZERO of
// those differences survive `Math.fround`, which is the precision every one
// of these numbers is stored and drawn at.
```

<a id="geom-l50-growth-is-limited-per-class-and-helices-grow-unc"></a>
### `src/cartoon/geom.js` (around line 50)

```text
// Growth is limited per class, and helices grow UNCONDITIONALLY.
// Measured: gating helix growth on geometry is not merely unnecessary
// but harmful (Q3 84.41 gated vs 84.64 ungated), while gating strand
// growth is essential (82.74 ungated). The asymmetry is real - a helix
// end is determined by its own preceding turn, so make_sec's window
// truncates it predictably and the correction is just "put it back";
// a strand only exists by pairing with another strand, so extending one
// needs evidence that the pairing continues.
```

<a id="geom-l59-strands-are-not-extended-every-gated-variant-tri"></a>
### `src/cartoon/geom.js` (around line 59)

```text
// Strands are NOT extended. Every gated variant tried scored worse than
// none: the relaxed distance test is not selective enough to tell a
// real strand continuation from the coil next to it, so growth costs
// more in false positives than it recovers. The consequence is that
// strands render about a residue short of DSSP at each end - the
// honest state of a CA-only test, and the thing to fix with a better
// feature (cross-strand pairing, or a virtual-dihedral term) rather
// than with a looser threshold.
```

<a id="geom-l102-width-slider-default-for-the-preset-rich-half-a-"></a>
### `src/cartoon/geom.js` (around line 102)

```text
// Width slider default for the preset. RICH_HALF_A already sets the per-SS
// proportions; this sets the overall scale they are drawn at.
// ONE WIDTH FOR EVERY PRESET. Richardson used to ask for 2.0 while cartoon
// and 3d asked for 3.0, which made the same structure change width when you
// switched preset - and because widthScale is lineWidth / 3.0, that is a
// third narrower, not a nuance. Width is not part of what distinguishes
// these looks: thickness, outline, tint, pencil and the per-SS profile are.
//
// It also sat exactly on the Width slider's own minimum, so richardson was
// pinned to the left end with no room below it, and "the preset did not
// apply" was indistinguishable from "the slider is at its floor".
//
// Shared as one constant rather than three literals so they cannot drift
// apart again.
```

<a id="geom-l123-detail-is-an-integer-1-4-the-number-of-subdivisi"></a>
### `src/cartoon/geom.js` (around line 123)

```text
// Detail is an INTEGER, 1-4: the number of subdivisions each helix
// residue gets at the sampling floor (other elements keep their tuned
// ratios). Internally it maps to the old fraction (N/8), so Detail 4
// renders identically to the previous tuned ceiling of 0.5; above that
// extra stations cost time without changing the drawn curves.
// Detail is subdivisions per residue for a HELIX (ratio 8, so detailCur
// = N/8 gives exactly N); flatter elements take their own ratio of it.
// The range runs 2-8: 2 is the geometric floor (see MIN_SUB) and 8 is
// where the retired adaptive term used to sit when it was floor-bound,
// i.e. the old smooth look is still reachable at the top of the slider.
```

<a id="geom-l158-pencil-width-in-pixels-independent-of-the-outlin"></a>
### `src/cartoon/geom.js` (around line 158)

```text
// Pencil width in pixels, INDEPENDENT of the outline control. It used to be
// a fraction of the ink width, which tied the pencil to a setting that has
// nothing to do with it: the 3d preset draws no outline at all, so the
// pencil collapsed to its floor and the drawing was invisible, and even at
// the default outline it came out at 0.69px - a hairline that reads as a
// smudge rather than a line. A pencil is a pencil whatever the style does
// about outlines afterwards, so it is stated here in pixels, and only
// pxScale (the export factor) moves it.
```

<a id="geom-l213-arrowhead-length-in-angstroms-along-the-centreli"></a>
### `src/cartoon/geom.js` (around line 213)

```text
// Arrowhead length in ANGSTROMS along the centreline - about two thirds of
// a CA-CA step. NOT a fixed fraction of the interval's parameter u: the
// centreline is a Hermite curve whose speed depends on its end tangents, so
// equal spans of u are unequal spans of ARC LENGTH, and heads came out
// visibly different sizes from strand to strand. Solving for u by arc
// length makes every head the same physical length.
// Was 0.5 (1.90 A) and read slightly stubby against the width the head
// already flares to (RICH_ARROW_W = 1.5x the strand); 0.65 is 2.47 A.
// A short final interval still clamps the head to 85% of its arc length,
// so this cannot eat a whole strand.
```

<a id="geom-l225-nucleic-backbone-half-width-wider-than-a-protein"></a>
### `src/cartoon/geom.js` (around line 225)

```text
// Nucleic backbone half-width. Wider than a protein coil (0.42) - the
// strand has to stay legible next to 3.6 A base plates, and a duplex
// read as thread when it matched the coil width - but NO WIDER THAN THE
// PROTEIN MAIN CHAIN (SS_HALF_A.H, 1.3). At 1.55 and above the rails are
// the fattest thing on a nucleosome and the DNA reads as the subject with
// the histones drawn around it; matched to the helix ribbon the two read
// as the same kind of object at the same scale, which is what a complex
// is. This is the width the Width slider used to reach only at its 2.0
// end, so a drawing that wanted it no longer has to spend the slider.
```

<a id="geom-l276-6-8-not-7-5-true-pairs-sit-at-5-9-6-4-a-the-fals"></a>
### `src/cartoon/geom.js` (around line 276)

```text
// 6.8, not 7.5. True pairs sit at ~5.9-6.4 A; the false ones that survive
// cluster at 6.9-7.5, so the looser cutoff was letting exactly those in
// (measured on 9FOG and 5H0R). Tightening loses no true pairs.
// Base-geometry gate on a candidate pair. These are set for PREDICTED base
// frames (the only kind there are): centroid separation and coplanarity,
// wide enough to keep 86% of true pairs while rejecting three quarters of
// the false candidates. See tests/na_table.py for what the prediction is
// worth and viewer-cartoon's pairing test for how they are used.
```

<a id="geom-l370-a-contact-sits-toward-the-viewer-by-its-own-radi"></a>
### `src/cartoon/geom.js` (around line 370)

```text
// A CONTACT SITS TOWARD THE VIEWER BY ITS OWN RADIUS. It is drawn as a line
// but stands for something with thickness, so what should sort is its NEAR
// SURFACE, not its centre line. The case that matters is a contact joining
// two parts at the same depth - two strands of a flat sheet above all -
// where the centre lines coincide and the sort is a coin toss.
//
// ...UNLESS THE RIBBON IS THICKER. A slab has a near surface too, and if it
// stands proud of the contact's then it genuinely is in front and should
// cover it. So the bias is the difference of the two radii and never
// negative: at the default thickness the contact wins by a little, and past
// the point where the ribbon is fatter than the contact the ribbon wins,
// which is what a thickness control is for.
```

<a id="geom-l390-thickness-does-reach-the-ligand-from-the-same-co"></a>
### `src/cartoon/geom.js` (around line 390)

```text
// Thickness DOES reach the ligand, from the same control the ribbon uses,
// and carries the same unit it does there: the value is the TOTAL thickness
// in Angstrom, so the half is thickness/2 and Thickness 1 is a stick 1 A
// thick. Zero is honoured exactly rather than floored - see stickIsFlat.
// Vertices are (+u+v, +u-v, -u-v, -u+v) at each end - a CYCLE round the
// square, not a bit pattern. Every face below is then a simple quad; the
// bow-ties in the previous attempt came from indexing corners in the
// ribbon's (+n+b, +n-b, -n+b, -n-b) order, where opposite corners are
// adjacent in the array.
//   ax 0 = u, 1 = v, 2 = t   sgn = which way the face looks
```

<a id="geom-l505-depth-fade-disabled-by-default-user-decision-1-0"></a>
### `src/cartoon/geom.js` (around line 505)

```text
// Depth fade DISABLED by default (user decision): 1.0 = uniform tone
// at any depth. The old 0.45 fade read as "the object fading into the
// screen" / a shade stuck to the view. Re-enable per renderer with
// renderer.cartoonFade, the Fade slider: 0 = uniform tone at any depth,
// 1 = the far side fully bleached into the paper. Internally the fade is
// a FLOOR on the shade factor (floor = 1 - fade); the old always-on cue
// sat at floor 0.45 and read as "a shade stuck to the view", so the
// default is OFF - the slider is there when depth separation is wanted.
// Shade slider: 0 = flat colour, 1 = full directional modelling. This
// replaced an on/off switch; 0 reproduces the old "off" exactly.
```

<a id="geom-l518-the-outline-fades-less-than-the-fill-it-surround"></a>
### `src/cartoon/geom.js` (around line 518)

```text
// The OUTLINE fades less than the fill it surrounds. In Richardson's
// paintings the receding parts are washed out in TONE but still fully
// drawn - the pen line holds all the way back, and it is the colour that
// drains. Fading both together instead turned distant structure into a
// vague smudge and lost the read of what crosses what, which is the one
// thing the outline is there for. At 0.35 a fully faded fill still keeps
// roughly two thirds of its line.
// (The opposite error is just as bad and is why inkColor takes `near` at
// all: an outline at FULL strength over a bleached fill reads as a dark
// wireframe floating over ghost geometry.)
```

<a id="geom-l541-ribbon-mode-inks-each-segment-with-its-own-colou"></a>
### `src/cartoon/geom.js` (around line 541)

```text
// Ribbon mode inks each segment with its OWN colour darkened to 70%
// (core/mol.js, gapFillerColor), so outlines follow the colour scheme.
// Cartoon inked everything pure black, which holds the silhouette harder
// where elements cross but makes the two styles look like different
// viewers. renderer.cartoonOutlineTint mixes between them: 0 = black
// (default, the inked aesthetic), 1 = ribbon's 0.7 tint of the element
// colour. Anything between keeps a dark edge that still belongs to its
// element.
```

<a id="geom-l659-tangent-stencil-that-makes-a-cubic-hermite-repro"></a>
### `src/cartoon/geom.js` (around line 659)

```text
// Tangent stencil that makes a cubic Hermite reproduce an ideal helix
// essentially exactly. A helix is a circle plus a linear rise, and no
// single scale on the chord (p+1 - p-1) fits both: the chord's circular
// part has magnitude 2r*sin(theta) (true tangent r*theta, so it needs
// scale theta/(2 sin theta) ~ 0.886 at the 100 degrees between helix
// residues) while its axial part is 2c (true tangent c, needing 0.5).
// Catmull-Rom's 0.5 scallops the circle; 0.886 alone makes the rise
// overshoot ~77% and the "helix" waves along its axis instead. The
// two-term stencil a*(p+1 - p-1) + b*(p+2 - p-2) has two coefficients
// for the two conditions:
//   axial:    2a + 4b = 1
//   circular: 2a*sin(theta) + 2b*sin(2*theta) = theta
```

<a id="geom-l825-head-to-tail-closure-cyclic-peptides-core-mol-js"></a>
### `src/cartoon/geom.js` (around line 825)

```text
// HEAD-TO-TAIL CLOSURE (cyclic peptides). core/mol.js emits a bond
// between a chain's first and last polymer residue when they sit within
// the chainbreak cutoff. It is a real peptide bond, but it is not
// index-adjacent, so it used to fail the backbone test here and fall
// through to the generic primitives - the cartoon drew a tube stub
// across the seam while the ribbon terminated at both ends, and a
// cyclic peptide read as a linear one with a stick glued on. Held aside
// and matched against the runs below; a non-adjacent bond that does not
// close a run exactly (a user-defined bond, say) goes back to generic.
```

<a id="geom-l863-hand-drawn-build-up-null-on-every-normal-render-"></a>
### `src/cartoon/geom.js` (around line 863)

```text
// HAND-DRAWN BUILD-UP. Null on every normal render, so all of this
// costs one property read. When the drawing animation is running
// (animateDrawing, core/mol.js) it carries how far each MEDIUM has
// got, as a position along the chain in 0..1, plus how strongly to
// paint it. Three layers in the order an illustrator works: graphite
// under-drawing, colour wash over it, ink line last.
// Chain position rather than depth or screen position is what makes it
// read as drawing rather than as a wipe: the hand follows the molecule.
```

<a id="geom-l873-where-a-piece-sits-along-the-chain-0-1-only-ribb"></a>
### `src/cartoon/geom.js` (around line 873)

```text
// Where a piece sits along the chain, 0..1. Only ribbons and ink curves
// carry a chain coordinate; ligands, base plates and lone atoms do not,
// and 1 puts them at the END, which is where the details of a drawing
// go anyway.
// CLAMPED AT 1. The interval that closes a CYCLIC chain runs from the
// last residue back to the first, so its stations carry gs0 values
// PAST the end of the chain - n-1 and a bit. Unclamped they never
// satisfy `<= 1`, so the piece joining C back to N was skipped at every
// point of the run, including the finished painting: a cyclic peptide
// came out drawn as an open arc.
```

<a id="geom-l948-absolute-stroke-width-here-unlike-core-mol-js-s"></a>
### `src/cartoon/geom.js` (around line 948)

```text
// absolute stroke width here, unlike core/mol.js's
// SELECTION_INK_EXTRA, which is ADDED to the line width.
//
// ...AND IT FOLLOWS THE ZOOM, like every other ink width in this pass
// (zoomW, above). Flat, it is the one part of a selection mark that
// does not shrink with the thing it marks, and on a LONE ATOM that is
// the whole mark: a zinc is 1.7 px at zoom 0.25 and this rim was 2.5,
// so the ball plus its rim came to 4.2 px - which is exactly where the
// selection band's outer edge falls. Measured, the visible band around
// a selected metal was 6.5 px at the default view, 2.0 at half zoom
// and 0.0 at a quarter: the highlight stopped tracking the atom on the
// way out, because a constant cannot track anything. Scaled, the ring
// holds at 0.87-1.03 x the ball's radius from zoom 0.25 to 4.
```

<a id="geom-l999-what-the-nucleic-slab-actually-came-out-as-recor"></a>
### `src/cartoon/geom.js` (around line 999)

```text
// WHAT THE NUCLEIC SLAB ACTUALLY CAME OUT AS, recorded by the ribbon
// run below and read by the rungs. The rung starts where the rail's face
// is, so it needs the rail's REAL half-thickness, which under some
// paths came from thickScaleRaw rather than from naHalfT at all. (It
// also used to differ by the screen-space thickness fade, which is now
// gone.) Two independent numbers meant the rung started at one offset
// while the rail's face was at another: the plates sat off the backbone
// until the Thickness slider was touched, at which point the two
// happened to agree again and everything jumped into place.
```

<a id="geom-l1105-continuous-the-whole-protein-backbone-is-one-str"></a>
### `src/cartoon/geom.js` (around line 1105)

```text
// 'continuous': the whole protein backbone is ONE strip whose
// half-width and half-thickness are a PROFILE along the chain - full
// ribbon width through helices and strands, narrow and square through
// loops, blended across the transition. There are then no element
// boundaries at all, so the junction stubs, end caps and type
// switching that every other style has to reconcile simply do not
// exist. 'square' keeps a constant width per interval; 'tube' is the
// original stroked loop.
```

<a id="geom-l1170-note"></a>
### `src/cartoon/geom.js` (around line 1170)

```text
//
// The assignment runs over the WHOLE structure at once rather than per
// run: sheets pair strands from different chains, and a hydrogen bond
// does not care that its two ends were parsed as separate segments. The
// bridge partners come back with it, and are the sheet ladders. What it
// is told, below, is which residues are one POLYMER and which may bond
// at all - two different questions, and neither of them "same chain".
// DID THIS FRAME PAY THE ONE-OFF BUILD? Secondary structure, base
// pairing and sheet frames are cached on secKey, which a gesture never
// changes - so the frame that rebuilds them costs several times what
// every following frame costs, and that cost will never be paid again
// during the drag. It must NOT be timed as if it were a normal frame:
// see the record at the end of render().
```

<a id="geom-l1186-how-often-an-animation-pays-for-the-assignment-t"></a>
### `src/cartoon/geom.js` (around line 1186)

```text
// 🔴 HOW OFTEN AN ANIMATION PAYS FOR THE ASSIGNMENT. The cache key holds the
// coordinates, so a structure that MOVES misses it every frame and reassigns:
// 1.9 ms a draw on a 1,068-residue scene in protein_fighter, the largest single
// item left in a frame there. A caller that knows its structure's fold changes
// slowly - a body walking, a trajectory of one molecule - sets
// `cartoonSecEvery` to how many changed frames may share one assignment.
// Default 1: every frame that moves is assigned, which is what every page did
// before this existed. Only the COORDINATES may go stale this way: the rest of
// the key (an sse override, forced pairing, the position count) is compared as
// before, so switching a control still reassigns on the spot.
```

<a id="geom-l1358-where-the-ribbon-actually-runs-station-by-statio"></a>
### `src/cartoon/geom.js` (around line 1358)

```text
// WHERE THE RIBBON ACTUALLY RUNS, station by station, for a consumer that
// has to follow the drawn curve rather than the residues it was drawn
// from. `_posProbe` above is one point per residue; between two of them a
// helix is a spiral and a strand is a flattened arc, and anything joining
// those points with a straight line chords the drawing - measured at 17 to
// 22 px against a 9 px selection band on 4HHB.
//
// Same terms as _frameProbe: off unless something set it to null before
// the render, because it is an array per residue that a normal frame never
// reads. ROTATED space, like everything else here; the consumer un-rotates
// (parts/paintgl.js already does exactly that for the frame probe).
```

<a id="geom-l1377-side-vector-for-the-ribbon-face-curvature-direct"></a>
### `src/cartoon/geom.js` (around line 1377)

```text
// Side vector for the ribbon face: curvature direction crossed with the
// tangent, so the ribbon twists the way the backbone does.
//
// Reads the UNFLATTENED backbone (atRaw), which matters only when sheet
// flattening is on. A strand's dominant curvature IS its pleat, so
// flattening removes precisely the vector this frame is built from: at
// full flattening the cross product collapses to numerical noise, or to
// null via the degeneracy guard below, and the ribbon - arrowheads
// worst of all, being the widest part - tears up. Flattening is meant
// to move the CENTRELINE, not to reorient the ribbon, and the pleat is
// the honest source for which way a strand faces. Taking the frame from
// the raw coordinates separates the two cleanly and leaves every
// unflattened style bit-identical.
```

<a id="geom-l1662-the-clip-slab-on-the-2d-path-is-a-cull-rather-th"></a>
### `src/cartoon/geom.js` (around line 1662)

```text
// THE CLIP SLAB, on the 2D path, is a CULL rather than a cut: a canvas
// paints whole primitives, so a piece straddling a plane is kept or
// dropped by its own depth and the cut comes out stepped at the scale
// of one station (a residue over `detail`). The GPU path cuts per
// fragment and is exact; this is the fallback, and it is the same slab
// - renderer.clipAccepts is the single test both ask.
// THE BACKBONE SWITCH, at the same place the clip cuts. Two questions,
// both per prim: is this backbone at all - only the ribbon and the loop
// tube are, while sticks, joints, base plates and contact lines are
// what a side chain is made of - and does it belong to a residue whose
// backbone the user hid. The CA stays either way: the sticks are drawn
// from it and it is a point on a face, not a prim of its own.
```

<a id="geom-l1886-what-the-painters-share-cartoon-paint2d-js-reads"></a>
### `src/cartoon/geom.js` (around line 1886)

```text
// WHAT THE PAINTERS SHARE. cartoon/paint2d.js reads these 36 names - the
// shading and sketching vocabulary - and nothing else from this file. The
// list is computed, not curated: every name declared at this scope that the
// painter mentions.
//
// AT THE END OF THE IIFE ON PURPOSE. It was where paintPrims used to sit,
// which is before SHEET_EDGE_RGB is declared - so that one could not be in
// it, and the painter died on a sheet edge in the browser while every node
// fixture passed.
//
// Kept off py2dmolCartoon deliberately: that object is the public API, and
// this is a seam between two halves of one renderer.
```

<a id="geom_sticks-l129-only-where-the-mitre-cannot-reach-a-planar-four-"></a>
### `src/cartoon/geom_sticks.js` (around line 129)

```text
// ONLY WHERE THE MITRE CANNOT REACH. A PLANAR four-way - a
// haem's iron, a square-planar metal - stands around its own
// plane normal and mitres exactly, and must be left alone. It
// also passes the collar's own test with full marks, because in
// a planar cross the three remaining legs sum to the opposite of
// the one left out, so the omitted leg reads as leaving straight
// down the axis. Gating on "four legs" alone therefore stole
// every planar centre and distorted the iron. The collar is for
// centres with NO plane.
```

<a id="geom_sticks-l188-which-leg-to-leave-out-is-a-property-of-the-mole"></a>
### `src/cartoon/geom_sticks.js` (around line 188)

```text
// WHICH LEG TO LEAVE OUT IS A PROPERTY OF THE MOLECULE, and
// has to be decided like one. An IDEAL tetrahedron ties all
// four triples at exactly 1, and this runs on ROTATED
// coordinates, so picking the numerical maximum let rounding
// choose - a different triple per view, and the section
// visibly rolled 38 deg as the structure turned. So near-ties
// are broken by the bonded atom's own index, which no camera
// can change.
```

<a id="geom_sticks-l391-a-sheet-s-joint-is-seen-from-both-sides-ax-s-sig"></a>
### `src/cartoon/geom_sticks.js` (around line 391)

```text
// A SHEET'S JOINT IS SEEN FROM BOTH SIDES. ax's sign comes
// from sign-aligned cross products of the legs, so which way
// it points is a property of the leg ORDER, not of the view.
// A solid gets away with that because it emits the polygon
// twice and the wrong-facing copy is inside the solid; the
// sheet emits it once, and then that arbitrary sign decides
// whether the junction is lit or sits at bare ambient.
// Measured on a flat haem: 10 of 23 joints came out dark -
// the triangles and squares visible at the junctions. So
// orient it at the eye, the same rule the flat faces use.
```

<a id="geom_sticks-l440-and-a-junction-is-stationed-only-with-the-sticks"></a>
### `src/cartoon/geom_sticks.js` (around line 440)

```text
// 🔴 AND A JUNCTION IS STATIONED ONLY WITH THE STICKS IT
// WELDS TO - the side chains'. `pts` is what makes the WebGL
// port station this plate, and a ligand's junction carries
// its faces into the `other` part, which the station table
// cannot cover: the table then described more faces than the
// prefix held and was refused, taking the trajectory fast
// path away from every structure with a ligand in it. Same
// rule as the stick faces above, asked of the same flag.
```

<a id="geom_sticks-l468-the-fourth-leg-lies-on-the-axis-which-is-the-who"></a>
### `src/cartoon/geom_sticks.js` (around line 468)

```text
// THE FOURTH LEG LIES ON THE AXIS - which is the whole
// point of choosing it, and exactly so on an ideal sp3
// centre, so this branch is the NORMAL case and not an
// edge one. There is no "ax across the leg" left to roll
// onto, so the roll has to come from somewhere else -
// and it must be the MOLECULE. A screen axis here keyed
// the section to the camera and it rolled 38 deg as the
// structure turned (smoke test 13). Take it from a
// sibling leg instead: about 109 deg away, so never
// parallel, and it turns with the structure.
```

<a id="geom_sticks-l764-coming-back-to-the-start-is-not-the-same-as-clos"></a>
### `src/cartoon/geom_sticks.js` (around line 764)

```text
// COMING BACK TO THE START IS NOT THE SAME AS CLOSING ON IT.
// A ring hanging off a junction - an imidazole on its CG, a
// phenyl on its CG - is walked out of that atom, round, and
// back to it, so the walk returns to where it began. But the
// atom is a JUNCTION, already solved by the mitre, and
// treating the run as closed makes the sweep join there too:
// it overwrote the mitre's cut on the two ring legs and left
// the third carrying the mitre's, so one junction was built
// by two constructions that disagree. It is only closed if
// the atom it closes on is a station the sweep may own.
```

<a id="geom_sticks-l818-a-quarter-turn-is-not-nothing-the-square-s"></a>
### `src/cartoon/geom_sticks.js` (around line 818)

```text
// A QUARTER TURN IS NOT NOTHING. The square's
// OUTLINE repeats every 90 degrees, but its four
// faces do not - they carry different normals, so a
// section turned a quarter of the way round is lit
// differently all along the bond, and reads as a
// twist however little the silhouette moved.
// Folding the residual to 45 degrees therefore
// threw away up to a quarter turn per run and left
// it in the geometry: across 53 real ligands the
// worst bond twisted 94 degrees, every one of the
// worst ten running from a merged seam to a mitred
// junction. Only the HALF turn is free, because a
// mitred end needs its section on the junction's
// plane and either way round satisfies that.
```

<a id="geom_sticks-l985-the-depth-bias-so-a-consumer-that-reads"></a>
### `src/cartoon/geom_sticks.js` (around line 985)

```text
// THE DEPTH BIAS, so a consumer that reads
// POSITION out of the depth channel can take
// it back off - see the note where it is
// applied. The 2D pass only sorts on that
// channel, so moving it does not move the
// drawn line; the WebGL2 path unprojects
// from it, and a biased z plants the whole
// contact half an Angstrom toward the eye in
// MODEL space, where it then swings around
// with the structure as the view turns.
```

<a id="geom_sticks-l998-positional-the-ink-pass-reads-joints-0"></a>
### `src/cartoon/geom_sticks.js` (around line 998)

```text
// POSITIONAL: the ink pass reads joints[0]
// for the START point and joints[1] for the
// END. Registering only the outer ends left
// the last piece with its outer key in slot
// 0, so it capped at its START - an internal
// cut, showing as a dark tick across the
// contact at some angles.
//
// The two real ends cap; the internal cuts
// get NOTHING. A cap fills the gap an angled
// joint leaves, and a contact is a straight
// line - there is no gap to fill, so a cap
// there is only something extra to see.
```

<a id="geom_sticks-l1136-how-far-out-that-surface-is-and-no-further-the-s"></a>
### `src/cartoon/geom_sticks.js` (around line 1136)

```text
// HOW FAR OUT THAT SURFACE IS, and no further: the stick's AXIS
// lands on it so its box straddles it and the two solids merge with
// no seam. Clearing the stick's own half-width as well would set
// them apart and leave a visible joint - and the overlap costs
// nothing, for the reason the ligand junctions already rely on:
// where two boxes interpenetrate the hidden-line pass removes
// whatever is inside. What mattered was starting at the SURFACE
// rather than at the centre, which is what stopped a side chain
// sitting half inside the ribbon with no correct paint order.
//
// A face sits at the half-THICKNESS, a side at the half-WIDTH -
// which on a strand is three times further out, so reading the
// wrong one would plant the cutting plane inside the ribbon or well
// outside it.
```

<a id="geom_sticks-l1185-the-stick-section-s-thickness-resolved-here-beca"></a>
### `src/cartoon/geom_sticks.js` (around line 1185)

```text
// THE STICK SECTION'S THICKNESS, resolved here because two passes need
// it: the box builder far below, and the side-chain cut in the loop
// that follows, which has to know how far its corners will travel
// before it agrees to make the cut. See the long note at the box
// builder for why a stick stops thickening before the ribbon does.
// ...AS THE READER ASKED. This rule asks whether the value is EXACTLY
// zero - plain cartoon saying "flat is the look" - and the GPU's floor
// made that false, giving every side chain the ligand's own 0.5: fat 3D
// side chains in flat ribbons. One helper, so the two stick rules cannot
// read different numbers.
// ...and the half-width beside it. Both come from module scope, where
// cartoon/paintgl.js can ask the same question: it has to know when the
// flat decision below changes under a zoom.
```

<a id="geom_sticks-l1215-a-contact-is-a-flat-bright-stroke-that-is-the-de"></a>
### `src/cartoon/geom_sticks.js` (around line 1215)

```text
// A CONTACT IS A FLAT BRIGHT STROKE. That is the default and it is a
// deliberate one: a contact is annotation OVER the picture, not part of
// it, and anything with a lit surface and an outline reads as part of
// it however carefully it is attached.
//
// Drawing it as a solid was tried - a box, then a cylinder, both
// attached the way a side chain is, with each end's section cut into
// the ribbon's own plane so it lies in the surface. The attachment is
// the good part of that and the machinery for it is still here, behind
// this flag, because it is the section that was wrong rather than the
// join. Set cartoonContactBoxes = true for the solid, and
// cartoonContactSides for its section: 4 is a square rod, 10 a
// cylinder. Both are painted unlit, one flat colour.
```

<a id="geom_sticks-l1229-round-not-square-a-contact-is-a-tie-between-two-"></a>
### `src/cartoon/geom_sticks.js` (around line 1229)

```text
// ROUND, not square. A contact is a tie between two residues rather than
// a piece of chemistry, and a square rod reads as the latter - the flat
// faces catch the light in bands and the corners give it an orientation
// it has no business having. A tube has neither: it is the same solid
// from every side, which is what an annotation that happens to be three
// dimensional should be. It attaches exactly as the square did - the
// ring rolls onto the ribbon's face and its section is cut into that
// plane, so the end lies in the surface as an ELLIPSE instead of a
// square, which is the same connection and a quieter join.
//
// 10 facets: at a contact's width on screen the silhouette is smooth
// by 8, and the outline pass puts ink on exactly the two rails that
// are the silhouette, so the facet count costs geometry and nothing
// else. Set cartoonContactSides to 4 for the square.
```

<a id="geom_sticks-l1330-the-corners-must-not-travel-past-the-bond-each-o"></a>
### `src/cartoon/geom_sticks.js` (around line 1330)

```text
// THE CORNERS MUST NOT TRAVEL PAST THE BOND. Each one
// slides along the bond by (its distance from the
// plane)/dn, so the section stretches by 1/dn - and a
// cut that carries a corner beyond the far atom is no
// longer a slice of THIS bond at all. Choosing the
// right surface above already bounds dn well away from
// zero (worst 0.101 over the corpus, against 0.0004
// when the face was assumed); this is the backstop for
// the residual, and it is expressed in the quantity
// that actually breaks rather than as an angle.
//
// The plane sits `off` out from the CA and the section
// reaches half its own thickness either side of that,
// so the furthest corner is (off + halfThick)/dn.
```

<a id="geom_sticks-l1375-and-then-it-attaches-the-way-a-side-chain-does-t"></a>
### `src/cartoon/geom_sticks.js` (around line 1375)

```text
// ...AND THEN IT ATTACHES THE WAY A SIDE CHAIN DOES. The crop
// above puts each end ON the surface, which stops the two
// solids interpenetrating; what it cannot do is make the end
// look like it belongs there, because a perpendicular cut
// across a bond that meets the ribbon obliquely is a square
// standing on a slope. The same surfaces the crop just found
// are handed on as roll planes, so each end's section is rolled
// onto the ribbon's own face and sliced into its plane - the
// side chain's "square that lies on the backbone", at both ends
// instead of one.
//
// A contact is the only bond that can need this at BOTH ends,
// which is why the roll data is a pair.
```

<a id="geom_sticks-l1401-and-the-section-s-centre-must-barely-move-the-en"></a>
### `src/cartoon/geom_sticks.js` (around line 1401)

```text
// ...AND THE SECTION'S CENTRE MUST BARELY MOVE. The end
// has already been cropped ONTO this surface, so the
// slice should only tilt the square, not slide it: the
// centre travels ((plane - end).n)/dn, and where that is
// more than the crop itself the two disagree about where
// the surface is and the cut is not a slice of this bond
// any more. Measured at 150 degrees off the face normal,
// where it reached -1.29 A of "crop" on a slab 1.1 A
// thick - backwards, and further than the slab is deep.
```

<a id="geom_sticks-l1465-pa-pb-keep-the-full-projected-points-x-y-z-pe-al"></a>
### `src/cartoon/geom_sticks.js` (around line 1465)

```text
// pA/pB keep the FULL projected points ([x, y, z, pe]) alongside the
// flattened screen coords, because the ink pass needs the
// perspective attribute to occlusion-test against these - see the
// 'line'/'dot' occluder branches.
// Selected? Generic prims (ligand atoms and their bonds, contacts,
// explicit bonds, lone dots) are not ribbon pieces, so they carry no
// ink curves - without this a selected ligand showed no outline at
// all while the backbone around it did.
```

<a id="geom_sticks-l1497-where-the-two-ends-are-different-elements-what-e"></a>
### `src/cartoon/geom_sticks.js` (around line 1497)

```text
// WHERE THE TWO ENDS ARE DIFFERENT ELEMENTS, what each half
// should be. The box is cut at its middle and painted from
// this - see the K loop in stickBox.
//
// OFF THE COLOUR ARRAY THIS RENDER WAS GIVEN, never off the
// renderer: colour arrays are cached, and a half-colour list
// held separately gets served beside a DIFFERENT segment
// list - the halves then land on whatever bond now sits at
// that index, and carbon bonds come out red.
```

<a id="geom_sticks-l1654-and-if-there-are-no-neighbours-to-read-an-isolat"></a>
### `src/cartoon/geom_sticks.js` (around line 1654)

```text
// ...and if there are no neighbours to read - an isolated bond -
// there is nothing in the neighbourhood to read a roll from. A
// section still has to be rolled SOMEHOW, and the one thing that
// must not decide it is the view: a square has only four-fold
// symmetry, so a roll taken off a screen axis stays put while the
// structure turns under it, and the rod visibly refuses to rotate.
// Measured on a lone centred bond: 34 degrees of drift across 16
// viewing angles.
//
// So the choice is made in MODEL space, where the molecule sits
// still, and carried into view space by the same rotation that put
// the coordinates there. Any fixed axis will do as the seed - what
// matters is only that it is fixed in the MOLECULE.
```

<a id="geom_sticks-l1695-each-fallback-is-a-direction-the-molecule-suppli"></a>
### `src/cartoon/geom_sticks.js` (around line 1695)

```text
// Each fallback is a direction the MOLECULE supplies, so it turns
// with the structure: a neighbour first, then the line back to the
// centre of the view volume. The axis triple at the end is fixed in
// VIEW space and so does not - but by then the bond has no
// neighbours and no offset from the centre, and a lone rod on the
// axis looks the same whichever way its square is rolled.
// Either end's surface will do as the SEED: it only sets which way
// the square is rolled along the whole bond, and each end is then
// cut into its own plane on top of that. End 0 first so a side
// chain, which only ever has one, is unchanged.
```

<a id="geom_sticks-l1770-segc-the-colour-for-this-sub-segment-a-box-is-al"></a>
### `src/cartoon/geom_sticks.js` (around line 1770)

```text
// segC: the colour for THIS sub-segment. A box is already cut into
// K pieces that SHARE their sections - that is how twist is handled
// - so giving the pieces different colours cuts a bond in two
// without cutting the solid: no second box, no abutting caps, no
// seam to ink, and nothing added to any graph. It is the machinery
// that was already here.
// THE SECTION TABLES ARE THE BOND'S, not the segment's - bSides
// does not change between a bond's pieces - so they are looked up
// once here rather than once per emitSeg call.
```

<a id="geom_sticks-l1838-one-normal-per-face-taken-from-the-face-s-own-co"></a>
### `src/cartoon/geom_sticks.js` (around line 1838)

```text
// ONE NORMAL PER FACE, taken from the face's own corners rather
// than from the box's axes. A mitred end is an OBLIQUE cut, so its
// outward normal is the mitre plane's, not the bond axis: culling
// and lighting it as though it faced along the bond drops it at the
// wrong angles, which shows as a hole where the junction should be.
// The cross product of the diagonals also copes with a face that is
// slightly non-planar, which a twisted box has.
// the mean of all eight, which is inside any convex solid; the
// midpoint of two opposite corners is not, once an end is cut
// obliquely, and a centre outside the box flips some of its
// normals inward
```

<a id="geom_sticks-l1866-newell-over-however-many-corners-the-face-has-a-"></a>
### `src/cartoon/geom_sticks.js` (around line 1866)

```text
// NEWELL, over however many corners the face has. A tube's
// caps are n-gons, and the two-diagonal cross product is only
// the quad's special case of this - it reads f.q[3] and there
// may not be one. Newell is also the right answer for a
// non-planar face, which a twisted side facet is.
// THE FACE'S CORNERS ARE INDICES INTO W, so they are read
// through f.q rather than gathered into an array of their own:
// `f.q.map((vi) => W[vi])` built a closure and a four-slot array
// for every face of every segment, and the three loops below are
// the only readers. (`p0`/`p1` stood here, declared and never
// used.)
```

<a id="geom_sticks-l1911-a-twisted-box-has-non-planar-sides-once-an-end-i"></a>
### `src/cartoon/geom_sticks.js` (around line 1911)

```text
// A TWISTED BOX HAS NON-PLANAR SIDES. Once an end is rolled onto
// its junction's plane the bond turns along its length, and a
// side face is then a ruled surface, not a flat quad: it can
// face the eye down one half and away down the other. Culling
// it on the averaged normal alone throws the whole face away
// and takes the visible half with it. So the face is kept if
// EITHER of its triangles faces the eye, while the averaged
// normal - which is what the surface does on the whole - still
// decides how the face is lit and how squarely it reads.
```

<a id="geom_sticks-l1954-one-primitive-per-face-not-per-box-prims-carry-a"></a>
### `src/cartoon/geom_sticks.js` (around line 1954)

```text
// ONE PRIMITIVE PER FACE, not per box. Prims carry a single depth
// key and are painted in that order, and a whole box is far too big
// to have one: where two boxes overlap at an atom their ends
// interleave, so sorting by box paints a surface that is behind
// over one in front. Measured on a real heme, 3.3% of the pixels
// where sticks overlap had a farther face painted last - which is
// seen as a chunk of the stick missing. A face is small and flat,
// so its own centroid depth is an honest key.
//
// Every face is emitted, including the ones turned away. They are
// not painted, but they belong in the occluder sets: the cap faces
// at a shared atom are what hides the neighbouring box's buried
// edges.
```

<a id="geom_sticks-l1977-the-base-the-square-that-lies-flat-on-the-backbo"></a>
### `src/cartoon/geom_sticks.js` (around line 1977)

```text
// THE BASE: the square that lies flat on the backbone, at the
// end of the side chain that was cut into the ribbon's own
// plane. It is a real face and is painted; what it does not get
// is a RING OF INK around it. A side chain is part of the
// residue, not an object standing on it, and an inked ring says
// the opposite - it draws the join as a seam. Dropping it also
// makes the one thing that can go wrong there far less visible:
// where the box pokes a little through the ribbon surface, an
// untraced edge reads as nothing much and an inked one reads as
// a mistake.
```

<a id="geom_sticks-l2008-is-this-bond-part-of-a-side-chain-asked-of-both-"></a>
### `src/cartoon/geom_sticks.js` (around line 2008)

```text
// 🔴 IS THIS BOND PART OF A SIDE CHAIN? Asked of BOTH ends,
// which is the whole subtlety: the CA-CB bond has one end in
// the side-chain map and one on the backbone, and a consumer
// classifying by `gs0` - which is min(a, b), the CA - reads it
// as backbone while the CB-CG bond beside it reads as side
// chain. Those two share a welded face, and splitting the mesh
// on that classification broke 50 of 702 welds on 4HHB: the
// doubled lines the weld exists to remove, at every
// attachment. Only the drawing knows which bonds it drew for a
// side chain, so it says so here.
```

<a id="geom_sticks-l2032-double-sided-and-a-consumer-has-to-be-told-at-ze"></a>
### `src/cartoon/geom_sticks.js` (around line 2032)

```text
// DOUBLE-SIDED, and a consumer has to be told. At zero
// thickness the box collapses to ONE quad with nothing
// behind it (STICK_FACES_FLAT), and the rule above is
// `orient it at the eye` - which is a per-VIEW decision.
// A consumer that keeps the geometry and re-lights it from
// a new angle (the WebGL2 port) must redo that, or it
// lights the face from wherever the camera was when the
// prims were taken and back-face culls it the moment the
// model turns - every side chain vanishing as it goes
// round. Absent on a solid stick, where each face has a
// real outward direction.
```

<a id="geom_sticks-l2057-ink-the-silhouette-and-nothing-else-an-edge-is-d"></a>
### `src/cartoon/geom_sticks.js` (around line 2057)

```text
// INK: THE SILHOUETTE, AND NOTHING ELSE. An edge is drawn only
// where one of the two faces meeting along it faces the viewer and
// the other does not. An interior crease - both faces visible, the
// edge you see running along a stick - fails that test by
// construction, so no line can ever cross a face. There is no
// fallback branch here for foreshortened bonds: when a bond points
// at the viewer the test simply yields fewer edges, which is right,
// because there is less outline to draw.
//
// Cap rings are dropped at any atom that carries another bond:
// there the ring is inside the neighbouring box, and inking it is
// exactly the line ruled across the stick that this whole rewrite
// is about.
```

<a id="geom_sticks-l2200-the-turn-is-read-off-the-sections-not-off-the-ro"></a>
### `src/cartoon/geom_sticks.js` (around line 2200)

```text
// THE TURN IS READ OFF THE SECTIONS, NOT OFF THE ROLLS. Where an end
// is cut by a junction its corners come from the corner solve, and
// the roll is only the axis that solve was built on - at an oblique
// cut the two are not the same, and the roll angle can read as
// nothing while the corners are most of a quarter turn apart. Since
// it is the CORNERS that the side faces connect, and the corners the
// eye sees, the section is asked directly: corners 0 and 1 are the
// +u pair, so their midpoint marks that face, and the angle between
// those marks across the bond is the turn to be shared out.
```

<a id="heatmap-l102-a-contact-map-captions-its-axes-because-pae-does"></a>
### `src/panels/heatmap.js` (around line 102)

```text
// 🔴 A CONTACT MAP CAPTIONS ITS AXES BECAUSE PAE DOES. Both are
// symmetric in the residue index and neither caption says anything
// surprising - but the panel reserves its axis bands for the maps it
// HOLDS, so a map with no caption beside one with two makes the
// reservation change the moment the second arrives. A prediction adds
// them at different times: the contact map comes off the trunk before
// there is a structure, the PAE only after the confidence head. So the
// plot resized mid-fold, which is the same jump switching tabs used to
// produce and has the same cure.
```

<a id="heatmap-l125-a-map-this-file-has-never-heard-of-is-not-a-pae-"></a>
### `src/panels/heatmap.js` (around line 125)

```text
// 🔴 A MAP THIS FILE HAS NEVER HEARD OF IS NOT A PAE. Falling back to the
// default key gave an unknown map PAE's ramp AND PAE's codec: a 0-1 quantity
// decoded at eight bytes per unit is every cell inside the first eighth of
// the scale, drawn as one flat blue - a plausible picture of nothing. The
// generic scale is a probability, because that is what an unnamed residue x
// residue map almost always is, and it is GREY so that it cannot be mistaken
// for one of the two the panel actually understands. Its `per_unit` still
// arrives with the data and wins; this is only what to do without one.
```

<a id="heatmap-l138-and-it-ramps-over-the-map-s-own-domain-not-over-"></a>
### `src/panels/heatmap.js` (around line 138)

```text
// 🔴 AND IT RAMPS OVER THE MAP'S OWN DOMAIN, NOT OVER 0-1. A scale with
// no opinion about units has no business assuming the values are
// probabilities - `perUnit` is exactly the declaration that they are
// not, since a map states its own `vmin`/`vmax`. The first version
// clamped the decoded VALUE at 1, so a distance map over 0-127 A drew
// its top 99% as flat black: arithmetically fine, visually empty, and it
// passed a "has it got more than 20 colours" check because the bottom 1%
// still ramped. `frac` is the byte over 255, which IS the position
// between whatever vmin and vmax the map declared.
```

<a id="heatmap-l155-a-ramp-that-a-caller-can-state-has-to-be-data-no"></a>
### `src/panels/heatmap.js` (around line 155)

```text
// 🔴 A RAMP THAT A CALLER CAN STATE HAS TO BE DATA, NOT A FUNCTION. It comes
// from Python through JSON and from a host page through a config object, so
// `colors` is a list of stops and this turns it into the same (value, cb,
// mode, frac) callback the built-in ramps are. Two forms:
//
//   ['#ffffff', '#253494']                     evenly spaced
//   [[0, '#00f'], [0.5, '#fff'], [1, '#f00']]  positions stated
//
// It ramps on `frac` - the position between the map's vmin and vmax - which
// is what a stop list means. The built-ins stay functions because PAE's is
// HSV-based and not a lerp; a caller's `colors` overrides whichever it is.
```

<a id="heatmap-l211-the-markup-ids-took-the-same-treatment-as-window"></a>
### `src/panels/heatmap.js` (around line 211)

```text
// 🔴 THE MARKUP IDS TOOK THE SAME TREATMENT AS `window.PAE`, and it was
// inconsistent not to at first. A host page OWNS this markup - three shells
// here and every embedding page elsewhere - so renaming the id outright is a
// panel that silently never mounts. But an id that says `pae` on a box
// holding a contact map is exactly the confusion the rename exists to
// remove, and it is the MOST visible of the old names because it is the one
// a host page author types. So: the new id wins, the old one still works,
// and the documentation teaches the new. Same shape as the JS aliases and
// the `paeBoxes:` patch key.
```

<a id="heatmap-l254-the-tab-s-text-what-the-panel-calls-that-kind-of"></a>
### `src/panels/heatmap.js` (around line 254)

```text
// The tab's text: what the panel calls that kind of map, else the KEY.
// There is no per-map `title`. The key already names the map, and a second
// name for the same thing bought nothing but a way for the two to disagree -
// and it cost a per-frame mutation path of its own, because a title can
// change between frames where a key cannot: the strip is rebuilt only when
// the key SET changes (rebuilding destroys the button under the pointer), so
// a retitled map needed its text patched in place every frame. Name the key
// what you want to read.
```

<a id="heatmap-l711-keep-the-reader-on-the-tab-they-chose-a-frame-st"></a>
### `src/panels/heatmap.js` (around line 711)

```text
// KEEP THE READER ON THE TAB THEY CHOSE. A frame step and an object
// switch both come through here, and throwing them back to the first
// map every time would make the strip unusable during playback.
//
// 🔴 AND A CHOICE OUTLIVES A FRAME THAT CANNOT HONOUR IT. The maps
// are resolved backwards per frame, so a contact map that starts at
// frame 2 simply does not exist at frame 0 - and falling back there
// used to overwrite the chosen key, so scrubbing to the start and
// forward again left the reader on PAE with no way to tell why.
// `_wantKey` is what they CLICKED; `mapKey` is what is on screen.
```

<a id="heatmap-l725-a-frame-that-inherited-the-same-map-redraws-noth"></a>
### `src/panels/heatmap.js` (around line 725)

```text
// 🔴 A FRAME THAT INHERITED THE SAME MAP REDRAWS NOTHING. Every frame
// step comes through here, and _selectMap ends in _syncAxes, which
// relayouts - which resizes the canvas, and a resized canvas is a
// CLEARED one. During a live trajectory that is one clear-and-repaint
// per frame as frames arrive: the panel flickers. `setMap` has guarded
// on the key alone since it was written; this needs the ENTRY too,
// because a contact map that changes every recycle keeps one key while
// its data moves. Identity is the right test - the maps are resolved
// by backward search, so an inherited one is the SAME object, and a
// new one never is.
```

<a id="heatmap-l1324-the-map-s-own-layout-wins-and-it-defines-its-own"></a>
### `src/panels/heatmap.js` (around line 1324)

```text
// 🔴 THE MAP'S OWN LAYOUT WINS, AND IT DEFINES ITS OWN RESIDUE AXIS.
// Everything below is the fallback for a map that says nothing - a
// parsed structure's PAE, where the renderer's array IS this
// matrix's.
//
// 🔴 AND IT SCALES BY ITS OWN LENGTH, NOT BY `this.residues`. That
// field comes from a DIFFERENT key of the same entry (`n`/`pae_n`),
// so the two are independent inputs and can disagree - and this file
// has the scar to prove what that costs: a residue index scaled by
// the wrong count is a line ruled in the wrong place, silently, which
// is the whole fault the field exists to stop. Saying the array is
// the axis removes the dependency instead of testing it, and it is
// EXACTLY `residueToCell` wherever the two agree, which is every
// payload anything in this tree produces.
```

<a id="heatmap-l1496-the-plot-is-centred-and-the-caption-lives-in-its"></a>
### `src/panels/heatmap.js` (around line 1496)

```text
// 🔴 THE PLOT IS CENTRED, AND THE CAPTION LIVES IN ITS
// MARGIN - it does not add to it. Centring the ASSEMBLY
// (caption plus plot) is defensible arithmetic and looks
// wrong: a 15px column of thin vertical text reads as part
// of the white space, so the eye sees the plot sitting 27px
// from one edge and 10 from the other. Measured on a 340px
// panel, that is a 17px lean. Centre the PLOT and the
// caption sits in the margin the centring already left.
//
// The `max` is what keeps it honest when the plot is nearly
// as wide as the panel: the caption still gets its column,
// and the lean comes back rather than the text being clipped.
```

<a id="heatmap-l1531-both-captions-are-centred-in-a-band-of-the-same"></a>
### `src/panels/heatmap.js` (around line 1531)

```text
// 🔴 BOTH CAPTIONS ARE CENTRED IN A BAND OF THE SAME
// THICKNESS, which is the only way they end up the same
// distance from their edges. The y one was already centred
// in its 15px column - 2.5px of clearance for 10px text -
// while the x one was pinned at `bottom: 1px`, so it sat
// closer to the edge and the pair looked lopsided. Centring
// is stated the same way for both rather than by working
// out one offset from the other, which drifts the moment
// the font changes.
```

<a id="heatmap-l1581-and-the-rule-the-active-tab-breaks-through-it-is"></a>
### `src/panels/heatmap.js` (around line 1581)

```text
// ...and the rule the active tab breaks through. It is the
// strip's own bottom border, so it spans the plot's full
// width rather than stopping at the last tab.
// 🔴 ABOVE THE BOX, NOT INSIDE IT. `bottom: 100%` puts the
// strip on the container's outer top edge, so the tabs read as
// controls OVER the panel the way a folder tab does. Inside, in
// a reserved white band, they read as part of the plot - and
// they cost the plot that band. The box's own top border is
// the baseline the active tab breaks through, so the strip
// needs none of its own.
```

<a id="heatmap-l1723-the-codec-arrives-with-the-data-viewer-py-encode"></a>
### `src/panels/heatmap.js` (around line 1723)

```text
// 🔴 THE CODEC ARRIVES WITH THE DATA. viewer.py encodes
// `byte = round(value * per_unit)` and SENDS the number
// rather than trusting this file's table to match its
// own - a scale looked up on both sides is two tables
// that must agree. The registry's is the fallback, for a
// host page that wrote bytes into `frame.maps` itself.
// WHAT THE MAP SAYS ABOUT ITSELF, all optional and all
// beating the built-in registry: the value bounds the
// bytes were encoded against, the colour stops to draw
// them with, and what to call it on its tab.
```

<a id="heatmap-l1738-and-whose-chains-these-are-the-boundaries-were-r"></a>
### `src/panels/heatmap.js` (around line 1738)

```text
// 🔴 AND WHOSE CHAINS THESE ARE. The boundaries were ruled
// from `renderer.chains`, which belongs to whatever is
// DRAWN - and during a fold that is the PREVIOUS job's
// structure, because the new object has none yet. The
// guard that stood there compared LENGTHS, which cannot
// tell "this array describes this matrix" from "this
// array happens to be the same size": change the copy
// count or the sequence length so the totals coincide and
// the last job's boundaries are ruled across this
// picture. A map that states its own layout cannot be
// wrong about it.
```

<a id="heatmap-l1787-no-special-case-for-pae-this-delegated-that-key-"></a>
### `src/panels/heatmap.js` (around line 1787)

```text
// 🔴 NO SPECIAL CASE FOR `pae`. This delegated that key to
// resolveFrame - which reads the LEGACY `frame.pae` field and knows
// nothing about `frame.maps` - so a PAE handed over as a full map
// entry resolved to null on every frame and simply never appeared.
// `mapsOfFrame` already folds the legacy field in under this key, so
// one generic walk is correct for both and there is nothing to keep
// in step. `resolveFrame` still exists for `resolveData`, which
// core/mol.js calls.
```

<a id="heatmap-l1801-the-cache-is-a-floor-not-an-answer-returning-fra"></a>
### `src/panels/heatmap.js` (around line 1801)

```text
// 🔴 THE CACHE IS A FLOOR, NOT AN ANSWER. Returning frames[c] straight
// out skips every frame BETWEEN c and frameIndex - so once the cache
// held frame 0, a frame carrying no map of its own resolved to the
// FIRST map in the trajectory rather than the nearest one behind it.
// A host that attaches a map just after adding its frame - which is
// what computing one off the critical path means - lands in exactly
// that window on every frame: the panel jumps back to the original
// map and then snaps forward when the map arrives. It reads as a
// flicker and it is a wrong answer.
//
// As a floor it still saves the scan it was written for: nothing below
// c needs looking at, because c is known to have the map.
```

<a id="ui-l236-the-skin-travels-with-the-rows-and-it-is-scoped-"></a>
### `src/parts/ui.js` (around line 236)

```text
// THE SKIN TRAVELS WITH THE ROWS, and it is scoped to this container.
// Forty-six rules lived in src/app/style.css and nowhere else, so a
// notebook mounting this panel got working verbs under browser-default
// buttons. Scoping by the container's id is what stops them reaching a
// host page's own controls - the same reason SHELL_CSS does it - and
// two viewers sharing an id share one identical stylesheet, which is
// the right answer rather than a collision.
// 🔴 AND THE ID IS ESCAPED, BECAUSE A NOTEBOOK'S IS A UUID.
// viewer.py wraps each viewer in `<div id="{uuid4}">`, and a uuid4
// begins with a digit about six times in ten - `#3f2b1c...` is not a
// valid CSS selector at all, so EVERY rule under it is dropped and the
// panel comes up in browser defaults. Flaky by construction: the same
// code drew a correct panel or a bare one depending on a random id, and
// it took three runs of tests/selection_shells.py to see a second face.
```

<a id="ui-l260-and-now-the-canvas-is-measured-against-the-finis"></a>
### `src/parts/ui.js` (around line 260)

```text
// 🔴 AND NOW THE CANVAS IS MEASURED AGAINST THE FINISHED SHELL.
//
// setupViewport sized it above, before either panel existed - and the panels
// are most of the shell's width, so that measurement was of a DOM that was
// still being built. Nothing had drawn yet, so nothing was wrong to look at;
// what it cost was the first draw happening at one size and everything being
// thrown away and built again when the ResizeObserver noticed the real one.
// Measured on 1UBQ, two mesh builds a page load, at 100x600 and then 706x706.
//
// This is the same measurement the observer makes, called once here where the
// DOM it measures is complete. It is silent - no render - because the first
// draw has not happened yet, so there is nothing to correct, only something to
// avoid. The observer stays for what it is actually for: the window changing
// afterwards.
```

<a id="ui-l275-the-listeners-once-the-panel-is-somewhere-whethe"></a>
### `src/parts/ui.js` (around line 275)

```text
// The listeners, once the panel is somewhere - whether this built it or the
// page shipped its own. A shell that mounted neither wires nothing.
//
// AND THIS IS WHERE THE HOST LEARNS WHICH VIEWER. py2dmolSelectionHost MERGES,
// so naming the renderer here leaves a status bar or an afterChange the shell
// set at load time alone - and being called once per viewer is exactly right:
// the newest viewer is the one the panel edits. Without it the wiring's own
// closing updateSelectionToolsState() runs against no renderer at all, which
// is the throw-halfway-through-the-wiring that reads from outside as a panel
// that never opens.
```

<a id="ui-l296-4-setup-the-heatmap-panel-if-enabled"></a>
### `src/parts/ui.js` (around line 296)

```text
// 4. Setup the heatmap panel (if enabled).
//
// `config.heatmap.enabled` is the switch, and `config.pae.enabled` is the
// same object under its old name - normalizeConfig aliases them, so a host
// page or a saved session written before the rename still turns the panel
// ...and the confidence trace, which is the same decision one panel along: the
// module is in every bundle and does nothing at all until a container exists,
// so what turns it on is the switch AND the markup. `panels/plddt.js` finds
// its own box (#plddtContainer), scoped to this viewer and falling back to the
// page, because an embed's host puts it BESIDE the viewer.
```

<a id="ui-l516-wait-for-scatter-script-to-load-online-mode"></a>
### `src/parts/ui.js` (around line 516)

```text
// Wait for scatter script to load (online mode).
// ON `document`, WHICH IS WHERE IT IS SENT. panels/scatter.js
// does document.dispatchEvent(new Event(...)) and a bare
// Event does not bubble, so a window listener never heard
// it. Load order has masked this: the panel is in the
// bundle, so ScatterPlotViewer is already there and the
// branch above is the one that runs. It stops being masked
// the moment the panel arrives any other way.
```

<a id="ui-l572-one-option-per-sse-palette-from-the-cartoon-s-ow"></a>
### `src/parts/ui.js` (around line 572)

```text
// ONE OPTION PER SSE PALETTE, from the cartoon's own table rather than a
// second list here: 'SSE (PyMOL)', 'SSE (Jmol)'. The dropdown's value is
// `ss:<palette>` for those, which is the only composite value it carries - so
// everything that reads or writes it goes through the two helpers below.
//
// This replaces a whole second control: a custom dropdown under Color that
// drew each palette as five colour chips, because a native <select> cannot
// colour its options. Ninety lines, the only thing in the panel that was
// neither a select nor a toggle, and it never did look like its neighbours.
```

<a id="ui-l659-no-sse-palette-widget-any-more-it-was-a-custom-d"></a>
### `src/parts/ui.js` (around line 659)

```text
// NO SSE PALETTE WIDGET ANY MORE. It was a custom dropdown in the Style panel
// that drew each palette as five colour chips - C H E N L, each letter on its
// own palette colour - because a native <select> cannot colour its options.
// Ninety lines, the only control in the panel that was neither a select nor a
// toggle, and it never looked like its neighbours: it needed the sibling
// select's border, radius, height, font and padding copied onto it at runtime,
// a `flex: none` so the panel's own flex rule would stop overriding its
// height, and its own caret. The Color dropdown carries one option per palette
// instead - see the expansion above. `renderer._syncSsPaletteChip` went with
// it; core/mol.js calls _colorSelectValue() now, which covers every palette
// change from any source.
```

<a id="ui-l873-cyclic-the-fourth-control-the-shared-panel-showe"></a>
### `src/parts/ui.js` (around line 873)

```text
// CYCLIC, THE FOURTH CONTROL THE SHARED PANEL SHOWED AND ONLY THE WEBSITE
// WIRED. parts/panel.js is one table and every shell mounts it, so the box was
// there in the notebook and in the embed - unchecked whatever the config said,
// and inert when clicked. Same shape as Orient and Clip before them: a control
// that exists, looks like the website's, and does nothing.
//
// The ring is closed in setCoords, not in render, so a repaint alone changes
// nothing: the frame has to be reloaded. reloadDrawn does whatever is on
// screen, which may be several objects.
```

<a id="ui-l902-focus-as-a-mode-and-a-top-level-button-because-w"></a>
### `src/parts/ui.js` (around line 902)

```text
// FOCUS, AS A MODE - and a top-level BUTTON, because what it changes is what a
// CLICK does and a reader looking for that does not open a style panel. It
// LATCHES, so it says aria-pressed and wears the same lit skin as Clip.
//
// WRAPPED, NOT SUBSCRIBED. setResidueSelection dispatches
// py2dmol-residue-selection-change on DOCUMENT, so two viewers on one page
// would each act on the other's clicks - parts/embed.js wraps for the same
// reason and says so. The guard is not optional either: focusOn calls
// setResidueSelection itself, to put the halo on what was clicked.
//
// CLICKING THE BACKGROUND COMES BACK OUT. A click on nothing is an empty
// selection, which is the same signal the mode reads to focus - so the way
// back needs no second control and no second gesture.
```

<a id="ui-l959-a-mode-with-a-door-at-each-end-entering-remember"></a>
### `src/parts/ui.js` (around line 959)

```text
// A MODE WITH A DOOR AT EACH END. Entering remembers everything -
// the selection, every object's side chains, the slab, and the
// whole camera including its angle - and then clears the
// decorations so the session starts from the structure and not
// from the reader's leftovers. Leaving puts all of it back.
//
// The CAMERA is not reset on the way in: the mode's promise is
// that it does not rotate, so the first click moves in from
// wherever the reader was standing.
```

<a id="ui-l1031-6-setup-animation-and-object-controls"></a>
### `src/parts/ui.js` (around line 1031)

```text
// 6. Setup animation and object controls
// ...DECLARED, at last. This was the one control never fetched here: it was
// passed to setUIControls as a bare `controlsContainer`, which nothing in the
// repo declares, and resolved through the browser's legacy named access on
// window - <div id="controlsContainer"> quietly becomes window.controlsContainer.
// It therefore ignored containerElement entirely, so two viewers on one page
// both drove the FIRST one's strip, and a page without the id killed
// wireViewerUI with a ReferenceError from a line that reads like a local.
```

<a id="ui-l1050-which-object-is-being-edited-the-picker-beside-t"></a>
### `src/parts/ui.js` (around line 1050)

```text
// WHICH OBJECT IS BEING EDITED - the picker beside the sequence strip. It
// sits in the sequence panel, which is a sibling of the viewer container
// rather than inside it, so the container query comes back empty and the
// renderer would have no picker at all: no options, no change listener,
// and no way to switch objects. Falls back to the document, and stays
// container-first so two viewers on one page keep their own.
// ...and only when there is EXACTLY ONE on the page. Several viewers can
// share a document - see the grid - and a fallback that takes the first
// match would hand this renderer another viewer's picker, so both would
// drive the same one.
```

<a id="ui-l1094-same-rule-as-the-width-slider-only-a-real-gestur"></a>
### `src/parts/ui.js` (around line 1094)

```text
// Same rule as the Width slider: only a real gesture takes the
// control over. Nothing dispatches a synthetic 'input' at this
// slider today, but the two latches are siblings and drifted once
// already - the guard makes that impossible rather than lucky.
// NOTHING TO RECORD. cartoon/geom.js asks whether the value differs
// from the look's own default, which a drag makes true by itself -
// where the Width slider beside this one has a real per-style memory
// to keep. See thicknessIsChosen in cartoon/geom.js.
```

<a id="ui-l1117-no-cache-invalidation-here-and-the-comment-that-"></a>
### `src/parts/ui.js` (around line 1117)

```text
// 🔴 NO CACHE INVALIDATION HERE, AND THE COMMENT THAT WAS SAID "strand
// geometry changes, so cached segment geometry is stale". The first
// half is true and the second does not follow: _invalidateSegmentCache
// drops which residues form segments, the cyclic chains, the secondary
// structure assignment and the nucleic base pairing, and not one of
// those depends on how flat a strand is drawn. Its key does not even
// mention it - object, frame, count, overlay - so keeping the cache is
// correct by construction rather than by luck.
//
// It cost a third of a drag. On 1AOI, 1103 positions, eight steps, with
// the station path taking every one of them and no mesh rebuilt either
// way: 173.9 ms against 117.7, medians of six interleaved runs in both
// orders. The picture is identical - 0.0000% of pixels, worst channel
// 0 - which is what makes this a removal rather than a trade.
```

<a id="ui-l1158-no-cache-invalidation-for-the-reason-the-sheet-f"></a>
### `src/parts/ui.js` (around line 1158)

```text
// NO CACHE INVALIDATION, for the reason the sheet-flat slider above
// gives: an arrowhead is ribbon geometry and this cache holds which
// residues form segments, the cyclic chains, the SS assignment and the
// base pairing. Arrows change the mesh - they are topology, 196 pieces
// against 186 on 1UBQ, so a rebuild happens either way - but the
// rebuild can start from the assignment it already has. 418.6 ms
// against 377.8 on 1AOI over eight toggles, same eight rebuilds, and
// the same picture to the last channel.
```

<a id="ui-l1279-which-objects-are-on-screen-asked-for-from-pytho"></a>
### `src/parts/ui.js` (around line 1279)

```text
// WHICH OBJECTS ARE ON SCREEN, asked for from Python - the renderer's own
// setter and nothing else. setShownObjects is what keeps _framedObjects, the
// record of which objects the camera has already accommodated; assigning
// shownObjects and rebuilding by hand skips it and the view never widens onto
// the second structure. parts/embed.js's showObjects() calls the same setter.
//
// Python sends an EXPLICIT LIST - show_objects() resolves "all of them" in
// Python, at the moment of the call - so there is no second spelling of "all"
// for the two sides to disagree about.
```

<a id="ui-l1416-handle-box"></a>
### `src/parts/ui.js` (around line 1416)

```text
// Handle box
//
// 🔴 THE BOX IS THE FRAME; bg IS THE PAPER, and turning the frame off used to
// repaint the paper. `canvas.style.background = 'transparent'` ran AFTER the
// seeding above and threw the requested colour away, and setClearColor(true)
// stopped the renderer painting one either way - so `bg` did nothing whenever
// `box` was false. py2Dmol.grid defaults box to FALSE, which is why this read
// as "bg does not work in a grid".
//
// White is the default and cannot be told apart from "not asked for", so it
// keeps the old behaviour: no box and no colour means a viewer that floats on
// whatever the page is. Any other colour is a request, and is honoured.
```

<a id="ui-l1787-a-frame-s-own-colour-set-after-that-frame-was-al"></a>
### `src/parts/ui.js` (around line 1787)

```text
// A FRAME'S OWN COLOUR, set after that frame was already delivered.
// `color` above is the object's; set_color(..., frame=N) writes the
// frame's, and the frame is only ever sent once - _sent_frame_count sees
// to that - so there was no way for the change to travel and the call did
// nothing at all on a live viewer. Keyed by frame index, as Python's map
// is; JSON makes the key a string.
//
// The map is AUTHORITATIVE rather than a patch: Python sends every frame
// that has a colour, so a frame missing from it is a frame whose colour
// was taken off, and merging would make that one uncleared.
```
