# py2Dmol Agent Instructions & Entry Map

Protein structure viewer (`src/` sources concatenated into five classic-script bundles under `py2Dmol/resources/bundles/` via `tools/bundle.py`).
Commit sources only; `./tools/check.sh` and `tools/staged.sh` build fresh bundles in a temporary directory (decision Q2).

## Read Next By Task

- Showcase HTML rule details, benchmark cadence, and hygiene rules: [`.agents/rules/showcase-examples.md`](.agents/rules/showcase-examples.md) and the sections below
- Performance gates, CI checks, and WebGL2 invariants (decision matrix & autoresearch guide): [`docs/PERFORMANCE_ONBOARDING.md`](docs/PERFORMANCE_ONBOARDING.md)
- Module boundaries, global scope, cartoon/GPU internals: [`docs/RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md)
- Multi-shell UI, panels, slots, and Python/notebook bridge: [`docs/PANELS_AND_NOTEBOOK.md`](docs/PANELS_AND_NOTEBOOK.md)
- Historical debugging investigations and traps: [`docs/INCIDENT_HISTORIES.md`](docs/INCIDENT_HISTORIES.md)
- Visual test pages and lane inventory: [`tests/README.md`](tests/README.md)

## Bundle Targets At A Glance

| Target | Output file (`py2Dmol/resources/bundles/`) | Consumer & scope |
|---|---|---|
| `notebook` | `py2Dmol.notebook.min.js` | Inlined once per document by `py2Dmol/viewer.py`; includes WebGL2 + 2D painters (`gpu` is a runtime flag) + `src/panels/heatmap.js`. |
| `web` | `py2Dmol.web.min.js` | Standalone web app (`index.html`, or generated `dev.html` for loose-source debugging); pairs with standalone `src/align/align.js`. |
| `embed` | `py2Dmol.embed.min.js` | HTTP embed build (`py2Dmol.show`, `showAsync`, `mountGridAsync`, WebGL2 + surface/pointcloud/camera + `src/panels/heatmap.js`); specified by `embed.html`. |
| `embed.cpu` | `py2Dmol.embed.cpu.min.js` | CPU/2D + SVG-capable embed build (no WebGL2 layers). |
| `full` | `py2Dmol.full.min.js` | `web` + `src/parts/embed.js` for hosts combining app panels (`#paeContainer` / `#heatmapContainer`, MSA, Seq, Scatter) with `py2Dmol.show`; requires standalone `src/align/align.js`. |

## Common Changes

| Change area | Owner file(s) | Public entry point | Focused test | Key invariant / doc link |
|---|---|---|---|---|
| PDB/mmCIF parsing & biounits | `src/io/parse.js`, `src/io/bonds.js`, `src/io/sidechains.js` | `py2Dmol.frameFromText`, `py2Dmol.framesFromText` | `tools/staged.sh node tests/loaders.js` | Match worker parity field-for-field; exclude `metalc`; [`docs/RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md) |
| BinaryCIF decoding & parsing | `src/io/bcif.js`, `src/io/parse_bcif.js` | `py2Dmol.frameFromText`, `py2Dmol.show` | `node tests/bcif.js` | Edit in `bcif-lite` and sync via `tools/sync_bcif_lite.py`; [`docs/INCIDENT_HISTORIES.md`](docs/INCIDENT_HISTORIES.md) |
| Worker pool & async loading | `src/io/worker_pool.js` | `py2Dmol.framesFromTextAsync`, `py2Dmol.showAsync` | `node tests/worker_pool.js` | Same fields as main thread; transferable buffers; cancel/CSP safe; [`docs/RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md) |
| Embed mount & lifetime | `src/parts/embed.js`, `src/parts/viewport.js`, `src/core/mol.js` | `py2Dmol.show`, `showAsync`, `mountGridAsync`, `dispose` | `tools/staged.sh python3 tests/lifetime_browser.py` | Latest mount wins (`AbortError`); `dispose()` frees all listeners/observers; [`docs/PERFORMANCE_ONBOARDING.md`](docs/PERFORMANCE_ONBOARDING.md) |
| Gaussian surfaces & IDW | `src/parts/surface.js`, `src/surface/mesher.js` | `setSurface`, `updateSurfaceStyle`, `setIsosurface` | `node tests/surface_mesher.js` | Closed 2-manifold (`openEdges === 0`), complete `_coordsStamp`, empty `SHARED_INFLIGHT`; [`docs/SURFACE_PERFORMANCE.md`](docs/SURFACE_PERFORMANCE.md) |
| Point clouds & 3D overlays | `src/parts/pointcloud.js`, `src/parts/shapes.js`, `src/parts/labels.js` | `setPointCloud`, `projectPointCloudToSurface`, `setShapes` | `tools/staged.sh python3 tests/layers_browser.py` | Clean GL (`glErr === 0`), no per-frame `bufferData`; [`docs/PERFORMANCE_ONBOARDING.md`](docs/PERFORMANCE_ONBOARDING.md) |
| Camera, orient & clip planes | `src/parts/camera.js`, `src/parts/orient.js`, `src/parts/clip.js` | `getCamera`, `setCamera`, `syncCameras`, `clipTo`, `setClipPlane` | `node tests/camera_state.js` | Coalesced rAF sync; motion-tier settling; `halfSpanOf` view span; [`docs/RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md) |
| Cartoon geometry & 2D/GPU paint | `src/cartoon/geom.js`, `src/cartoon/paint2d.js`, `src/cartoon/paintgl.js`, `src/cartoon/paintgl_layers.js` | `renderer.render`, `setStyle`, `py2Dmol.superpose` | `node tests/smoke.js`, `node tests/paint_trace.js` | Bond-graph-only topology; zero shader comments; shared `gpuDirectGroup` vs `scratch`; [`docs/DRAW_GRAPH.md`](docs/DRAW_GRAPH.md) |
| Shared UI, focus, selection, capture | `src/parts/panel.js`, `src/parts/selectpanel.js`, `src/parts/focus.js`, `src/parts/capture.js` | `py2Dmol.show` (`controls: true`), `saveImage`, `toImage` | `node tests/config.js`, `python3 tests/selection_shells.py` | Single panel table across 3 shells; container-scoped `byId`; [`docs/PANELS_AND_NOTEBOOK.md`](docs/PANELS_AND_NOTEBOOK.md) |
| Heatmap, slots, seq & MSA panels | `src/panels/heatmap.js`, `src/parts/slots.js`, `src/panels/seq.js`, `src/panels/msa.js` | `renderer.setSlots`, `Heatmap` / `PAE`, `MSA` | `python3 tests/slots.py`, `python3 tests/heatmap_maps.py` | Keep legacy `pae`/`big`/`small` aliases; residue-vs-cell once in `render()`; [`docs/PANELS_AND_NOTEBOOK.md`](docs/PANELS_AND_NOTEBOOK.md) |
| Plugins | `src/parts/plugins.js` | `window.py2dmolPlugins.register` | `node tests/plugin_seam.js`, `python3 tests/plugin_state.py` | Register via `py2dmolPlugins`, never `py2dmolMolParts`; key in `sharedGeometryKey`; [`docs/PLUGINS.md`](docs/PLUGINS.md) |
| Python & notebook delivery | `py2Dmol/viewer.py`, `py2Dmol/grid.py`, `src/parts/ui.js` | `py2Dmol.view`, `add`, `replace`, `save_state`, `load_state` | `python3 tests/packaging.py`, `python3 tests/state_roundtrip.py` | Reverse prepended script order; `FRAME_ALWAYS` / `STATIC_FRAME_FIELDS` parity; [`docs/PANELS_AND_NOTEBOOK.md`](docs/PANELS_AND_NOTEBOOK.md) |
| Bundles, staging & gates | `tools/bundle.py`, `tools/staged.sh`, `tools/check.sh` | `bundle.py check\|verify\|stage\|release` | `node tests/bundles.js`, `python3 tests/paths.py` | Single manifest (`MODULES`/`BUNDLES`); `tests/lift.js` `UTILS` matches `src/io/`; [`docs/RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md) |
| Showcase HTML examples | `examples/p2rank-visualization-examples.html`, `examples/surface-pointcloud-camera.html`, `examples/two-heatmaps.html` | `py2Dmol.show`, `py2Dmol.syncCameras` | `tools/staged.sh python3 tests/showcase_sync_browser.py` | Light theme default; 320x210 `scratch` previews; self-sufficient snippets; zero `U+2014`; [rules](.agents/rules/showcase-examples.md) |

## Essential Workflow Commands

```bash
# Fast gate (builds staged bundles, ~6-7 s: hygiene, manifest, bcif, packaging, Node parity)
./tools/check.sh --fast

# Full pre-commit gate (~36 s: fast gate + headless WebGL2 layers, showcase, lifetime checks)
./tools/check.sh

# Run any test against bundles freshly built from current working-tree sources
tools/staged.sh python3 tests/showcase_sync_browser.py
tools/staged.sh node tests/loaders.js

# Inspect bundle manifest, regenerate dev.html, release bundles, or verify committed bundles
python3 tools/bundle.py show
python3 tools/bundle.py dev
python3 tools/bundle.py release
python3 tools/bundle.py verify

# Navigate symbols, files, tests, and bundle targets deterministically
node tools/where.js symbol setVisibility
node tools/where.js file src/core/mol.js
node tools/where.js test interaction
node tools/where.js bundle embed

# Extract methods from src/core/mol.js into src/parts/<name>.js (using free_vars.js as pre-flight & bundle gate)
node tools/free_vars.js src/core/mol.js <fromLine> <toLine>
python3 tools/extract_part.py <name> <startLine> <endLine> --title "<TITLE>" --allow-free <N>
node tools/free_vars.js --bundles

# Path integrity & performance ladder
python3 tests/paths.py
./tools/bench.sh smoke      # ~6 s CPU surface + 4 WebGL2 hot scenarios
./tools/bench.sh quick      # < 20 s fast gate + CPU parity + 11 WebGL2 scenarios
./tools/bench.sh full       # HW showcase + 16-case GPU surface + 7-mode parity + N=1,4,9 scaling
```

## Non-Negotiable Repository Rules

- **Classic global `<script>` scope**: `src/` mixes wrapped IIFEs (`'use strict'`) and column-zero global files. Do not convert one into the other. `src/cartoon/` IIFEs use brace depth 1 as module scope.
- **Bundles are release artifacts**: Never commit files under `py2Dmol/resources/bundles/` on feature or packet branches; run `tools/staged.sh` or `./tools/check.sh` instead.
- **No `U+2014` em-dashes or `cursor: help`**: Checked by `./tools/check.sh`.
- **Keep `tests/paths.py` clean**: Run `python3 tests/paths.py` after `git add` when creating or moving files.

## Showcase Example HTML Documents (`examples/*.html`)

When creating or updating interactive showcase HTML documents in `examples/`:

1. **Default Theme, Restraint & Tasteful Palettes**:
   - Default to the **Light** theme (`<body class="light">`, `#ffffff` viewer canvas) and keep a top-bar toggle for Dark mode.
   - Default protein representation color uses the P2Rank PyMOL / ChimeraX cool light steel-grey (`#bcc5d6` light / `#a8b2cc` dark), never light green.
   - Avoid dark/muddy low-end colormaps (`viridis`, `turbo`) for score or sparse scalar channels; default to light-neutral ramps (`reds` `#f2ebe0 -> #d11a24`, `rwb`, `coolwarm`, or pearl-to-crimson RGBA) so background regions stay calm and hotspots read clearly.
   - Keep each example clean and visually restrained (do not mix redundant representations without a clear scientific reason) and state briefly in each recipe caption why it is interesting or visually effective.

2. **Companion Pre-Made Recipes Panel Under Every Complex-Config Panel**:
   - Every panel with complex configuration controls MUST have a companion **Pre-Made Recipes** panel directly underneath it containing **3 to 6** exceptionally well-tuned, visually striking or pleasant presets.
   - Each recipe card renders a **live interactive `py2Dmol` visualization window** (`cursor: grab` to orbit freely). Clicking or dragging inside the preview card MUST NOT move it into the main control panel above; **only clicking the explicit `Open in Controls` button** opens and applies that exact recipe inside the main panel (synchronizing all controls, sliders, dropdowns, checkboxes, camera framing, active card highlight, and code snippet).
   - Shared-context WebGL2 hygiene: default single and recipe mini-viewers to `gpuDirectMode: 'scratch'` (instead of setting page-wide `py2Dmol.configure({ gpuDirect: false })`), mount synchronized multi-view comparison containers into a shared `gpuDirectGroup` (`gpuDirectMode: 'auto'`, `position: relative` container, transparent `.viewer-box` with `border-radius: 2px`) wired with `py2Dmol.syncCameras(...)`, pass identical fixed dimensions (e.g. `320 x 210`, `follow: false`) to all recipe mini-viewers so they reuse a single FBO bucket out of `MAX_FBO_BUCKETS = 4`, lazy-mount offscreen trays via `IntersectionObserver` through a serialized async queue (mounting Section 1 eagerly), dispose mini-viewers cleanly on dataset reload, and re-theme them when Light/Dark toggles.

3. **Self-Sufficient, Formatted & Syntax-Highlighted Source Code**:
   - All displayed source code snippets MUST be **100% self-sufficient** and show **every element the user sees** in the canvas (data loading/parsing, `py2Dmol.show`, steel/context colors, sidechains, clipping, surfaces, point clouds, projections, and camera framing, with zero undefined helper placeholders).
   - Format snippets cleanly across multiple lines with indentation, Light/Dark syntax highlighting (`--syn-*` CSS variables, zero external CDN deps), and a working Copy button.

## Testing & Regular Benchmark Verification

- Full contributor & agent handbook (decision matrix, non-negotiable invariants, and autoresearch optimization rules): [`docs/PERFORMANCE_ONBOARDING.md`](docs/PERFORMANCE_ONBOARDING.md).
- Always run `./tools/check.sh` before every commit (`./tools/check.sh --fast` during inner loops; `./tools/check.sh` full run includes `bundle.py check`, `packaging.py`, Node unit/mesher/worker/camera/smoke/bcif tests, `layers_browser.py`, and `showcase_sync_browser.py`).
- Commit sources, not bundles: the files in `py2Dmol/resources/bundles/` are release artefacts (decision Q2). The gate builds bundles from your sources in a staged copy and tests those, so it passes with the committed ones stale. `python3 tools/bundle.py release` rewrites the committed ones, in a commit of its own, before `main` or a tag, where CI's release check (`python3 tools/bundle.py verify`) requires them to be current. To run one test on bundles built from your sources: `tools/staged.sh python3 tests/<test>.py`. After adding or moving a source file, `python3 tools/bundle.py dev` regenerates `dev.html` alone.
- Tiered benchmark launcher (`./tools/bench.sh`) and cadence:
  - **Smoke (`~6 s`)**: `./tools/bench.sh smoke` (CPU surface parity/timing vs committed [surface_cpu_baseline.json](tests/baselines/surface_cpu_baseline.json) + 4 hot WebGL2 scenarios).
  - **Quick (`< 20 s`)**: `./tools/bench.sh quick` (runs `./tools/check.sh --fast` + CPU surface parity + all 11 WebGL2 scenarios vs `--compare latest --max-regression-pct 15`).
  - **Full (pre-PR / hot-path rewrites)**: `./tools/bench.sh full` (adds HW showcase test, 16-case `tests/surface_gpu_bench.py`, 7-mode parity vs `f72243c`, and `N=1,4,9` scaling).
  - **Release (statistical multi-repeat cold-cache run before bigger releases / vendoring into `uniweave-web`)**: `./tools/bench.sh release --repeats 5` (fresh subprocesses per repeat, zero cache carryover, `p50` / `mean +- 95% CI` / `CV%` Markdown & JSON reports).

## Typography & Hygiene

- Never use em-dashes (`U+2014`) in UI copy, rules, comments, docs, or commit messages.
- Never use CSS help hover cursors (`cursor` set to `'help'`); use `default` on tooltip badges, `grab` on interactive canvas stages, and `pointer` on buttons/controls.
