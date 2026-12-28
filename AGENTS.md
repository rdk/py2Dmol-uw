# py2Dmol Agent Instructions & Entry Map

Protein structure viewer (`src/` sources concatenated into five classic-script bundles under `py2Dmol/resources/bundles/` via `tools/bundle.py`).
Committed bundles are release artifacts (decision Q2): never commit `py2Dmol/resources/bundles/` on feature or `develop` branches. `./tools/check.sh` and `tools/staged.sh` build fresh bundles in a temporary directory and test those bytes; `python3 tools/bundle.py release` writes the committed bundles in a dedicated commit before `main` or a tag.

## Read Next By Task

- Showcase HTML rules, recipe trays, and palette restraint: [`.agents/rules/showcase-examples.md`](.agents/rules/showcase-examples.md)
- Performance gates, CI checks, and WebGL2 invariants (Q5 / V6 protocol): [`docs/PERFORMANCE_ONBOARDING.md`](docs/PERFORMANCE_ONBOARDING.md)
- Module boundaries, global scope, cartoon/GPU internals: [`docs/RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md)
- Multi-shell UI, panels, slots, and Python/notebook bridge: [`docs/PANELS_AND_NOTEBOOK.md`](docs/PANELS_AND_NOTEBOOK.md)
- Historical debugging investigations and invariants: [`docs/INCIDENT_HISTORIES.md`](docs/INCIDENT_HISTORIES.md)
- Visual test pages and lane inventory: [`tests/README.md`](tests/README.md)

## Bundle Targets At A Glance

| Target | Output file (`py2Dmol/resources/bundles/`) | Consumer & scope |
|---|---|---|
| `notebook` | `py2Dmol.notebook.min.js` | Inlined once per document by `py2Dmol/viewer.py`; WebGL2 + 2D painters + `src/panels/heatmap.js`. |
| `web` | `py2Dmol.web.min.js` | Standalone web app (`index.html`, or generated `dev.html`); pairs with standalone `src/align/align.js`. |
| `embed` | `py2Dmol.embed.min.js` | HTTP embed build (`py2Dmol.show`, `showAsync`, `mountGridAsync`, WebGL2 + surface/pointcloud/camera + heatmap). |
| `embed.cpu` | `py2Dmol.embed.cpu.min.js` | CPU/2D + SVG-capable embed build (no WebGL2 layers). |
| `full` | `py2Dmol.full.min.js` | `web` + `src/parts/embed.js` for hosts combining app panels with `py2Dmol.show`; requires standalone `src/align/align.js`. |

## Common Changes

| Change area | Owner file(s) | Public entry point | Focused test | Doc |
|---|---|---|---|---|
| PDB/mmCIF parsing & biounits | `src/io/parse.js`, `src/io/biounit.js`, `src/io/parse_pdb.js`, `src/io/parse_cif.js`, `src/io/bonds.js`, `src/io/sidechains.js` | `py2Dmol.frameFromText`, `py2Dmol.framesFromText` | `tools/staged.sh node tests/loaders.js` | [`RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md) |
| BinaryCIF decoding & parsing | `src/io/bcif.js`, `src/io/parse_bcif.js` | `py2Dmol.frameFromText`, `py2Dmol.show` | `node tests/bcif.js` | [`INCIDENT_HISTORIES.md`](docs/INCIDENT_HISTORIES.md) |
| Worker pool & async loading | `src/io/worker_pool.js` | `py2Dmol.framesFromTextAsync`, `py2Dmol.showAsync` | `node tests/worker_pool.js` | [`RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md) |
| Embed mount & lifetime | `src/parts/embed.js`, `src/parts/viewport.js`, `src/core/mol.js`, `src/core/scheduler.js`, `src/parts/coords.js`, `src/parts/draw_frame.js`, `src/parts/tube_render.js` | `py2Dmol.show`, `showAsync`, `mountGridAsync`, `dispose` | `tools/staged.sh python3 tests/lifetime_browser.py` | [`PERFORMANCE_ONBOARDING.md`](docs/PERFORMANCE_ONBOARDING.md) |
| Gaussian surfaces & IDW | `src/parts/surface.js`, `src/surface/cache.js`, `src/surface/mesher.js` | `setSurface`, `updateSurfaceStyle`, `setIsosurface` | `node tests/surface_mesher.js` | [`SURFACE_PERFORMANCE.md`](docs/SURFACE_PERFORMANCE.md) |
| Point clouds & 3D overlays | `src/parts/pointcloud.js`, `src/parts/shapes.js`, `src/parts/labels.js` | `setPointCloud`, `projectPointCloudToSurface`, `setShapes` | `tools/staged.sh python3 tests/layers_browser.py` | [`PERFORMANCE_ONBOARDING.md`](docs/PERFORMANCE_ONBOARDING.md) |
| Camera, orient & clip planes | `src/parts/camera.js`, `src/parts/orient.js`, `src/parts/clip.js` | `getCamera`, `setCamera`, `syncCameras`, `clipTo`, `setClipPlane` | `node tests/camera_state.js` | [`RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md) |
| Cartoon geometry & 2D/GPU paint | `src/cartoon/geom.js`, `src/cartoon/geom_{ss,nucleic,helpers,sticks}.js`, `src/cartoon/paint2d.js`, `src/cartoon/paintgl.js`, `src/cartoon/paintgl_{stations,tube,debug,layers}.js` | `renderer.render`, `setStyle`, `py2Dmol.superpose` | `node tests/smoke.js`, `node tests/paint_trace.js` | [`DRAW_GRAPH.md`](docs/DRAW_GRAPH.md) |
| Shared UI, state, focus, capture | `src/parts/panel.js`, `src/parts/selectpanel.js`, `src/parts/focus.js`, `src/parts/capture.js`, `src/parts/visibility.js`, `src/parts/style.js`, `src/parts/frames.js`, `src/parts/residue_sets.js`, `src/parts/controls.js`, `src/parts/picking.js`, `src/parts/playback.js`, `src/parts/ui_sync.js` | `py2Dmol.show` (`controls: true`), `saveImage`, `toImage` | `node tests/config.js`, `python3 tests/selection_shells.py` | [`PANELS_AND_NOTEBOOK.md`](docs/PANELS_AND_NOTEBOOK.md) |
| Heatmap, slots, seq & MSA panels | `src/panels/heatmap.js`, `src/parts/slots.js`, `src/panels/seq{,_render,_interact}.js`, `src/panels/msa{,_data,_render,_interact}.js`, `src/app/{main,pending}.js` | `renderer.setSlots`, `Heatmap` / `PAE`, `MSA` | `python3 tests/slots.py`, `python3 tests/heatmap_maps.py` | [`PANELS_AND_NOTEBOOK.md`](docs/PANELS_AND_NOTEBOOK.md) |
| Plugins | `src/parts/plugins.js` | `window.py2dmolPlugins.register` | `node tests/plugin_seam.js`, `python3 tests/plugin_state.py` | [`PLUGINS.md`](docs/PLUGINS.md) |
| Python & notebook delivery | `py2Dmol/viewer.py`, `py2Dmol/grid.py`, `py2Dmol/_{html_builder,mutators,state_io,frame_codec,notebook_publisher,overlays,loaders}.py`, `src/parts/ui.js` | `py2Dmol.view`, `add`, `replace`, `save_state`, `load_state` | `python3 tests/packaging.py`, `python3 tests/state_roundtrip.py` | [`PANELS_AND_NOTEBOOK.md`](docs/PANELS_AND_NOTEBOOK.md) |
| Bundles, staging & gates | `tools/bundle.py`, `tools/staged.sh`, `tools/check.sh` | `bundle.py check\|verify\|stage\|release` | `node tests/bundles.js`, `python3 tests/paths.py` | [`RENDERER_ARCHITECTURE.md`](docs/RENDERER_ARCHITECTURE.md) |
| Showcase HTML examples | `examples/*.html`, `examples/p2rank/*.js` | `py2Dmol.show`, `py2Dmol.syncCameras` | `tools/staged.sh python3 tests/showcase_sync_browser.py` | [`.agents/rules/showcase-examples.md`](.agents/rules/showcase-examples.md) |

## Essential Workflow Commands

```bash
./tools/check.sh --fast        # fast gate on staged bundles (~7 s)
./tools/check.sh               # full pre-commit gate (~117 s on local SwiftShader)
./tools/check.sh --auto        # diff-aware owner gate (after Phase 2)
tools/staged.sh python3 tests/showcase_sync_browser.py

python3 tools/bundle.py dev    # regenerate dev.html after adding/moving source files
python3 tools/bundle.py show|check|verify|release

node tools/where.js symbol renderApp
node tools/where.js file src/cartoon/paintgl.js --top 20
node tools/where.js changed
node tools/where.js test interaction
node tools/where.js bundle embed

node tools/free_vars.js src/core/mol.js <fromLine> <toLine>
python3 tools/extract_part.py <name> <startLine> <endLine> --title "<TITLE>" --allow-free <N>
node tools/free_vars.js --bundles

python3 tests/paths.py
./tools/bench.sh smoke|quick|full
```

## Non-Negotiable Repository Rules

- **Classic global `<script>` scope**: `src/` mixes wrapped IIFEs (`'use strict'`) and column-zero global files. Do not convert to ES modules.
- **No `U+2014` em-dashes, no `cursor: help`, no scattered `window.__*` globals**: enforced by `./tools/check.sh` (only `window.__py2dmolDebug` and `window.__py2dmolTx` are allowed).
- **Keep `tests/paths.py` clean**: run `python3 tests/paths.py` after `git add` when creating, moving, or deleting files.
- **Search hygiene**: `.rgignore` / `.ignore` skip `py2Dmol/resources/bundles/`, `py2Dmol_demo*.ipynb`, `docs/archive/`, `scratchpad/`, `tests/baselines/`, and binary assets.
