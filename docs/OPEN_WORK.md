# Open work, and what has already been ruled out

Written 2026-09-16 (reorganized 2026-12-25). Each open entry is something a
session STOPPED on rather than finished: what it is, what was measured, what
was ruled out and would be wasted effort to re-measure, and what the next step
would be. Already-resolved entries and recorded design decisions live at the
bottom under [Resolved & Recorded Decisions](#resolved--recorded-decisions).

Nothing here is a bug report against a fix that shipped; where a fix did ship
the entry says so and records what it cost.

---

## Open & Parked Items

## 5. The 2D painter is still sign-dependent

`d856487` made the GPU cut every ribbon quad along its shorter diagonal, so the
picture no longer depends on which way a ribbon frame points: negating every
side vector moves 0 px. The 2D painter still moves **10 px** (`3d`) and **29 px**
(`richardson`) under the same negation. It draws prims rather than a mesh, so
the fix does not carry over. Cosmetic, on specks; recorded so the next person
measuring sign-dependence knows which painter it lives in.

---

## 7. Focus mode and nucleotides

Suggested and never confirmed: in focus mode, hide base plates by default and
show the SIDE CHAINS of nucleotides that interact. Nothing was implemented; the
mode's entry/exit snapshot rules in `src/parts/focus.js` are what any attempt
has to respect.

---

## 9. protein_fighter vendors py2Dmol by hand

`../protein_fighter/vendor/py2Dmol.embed.min.js` is a copy of this repo's embed
bundle, updated by hand when the game needs a fix. Anything that changes the
embed bundle's behaviour should ask whether that copy needs refreshing: a
py2Dmol deploy does not touch it, and the game can sit on a bundle that is
older - or newer - than what the site serves. It was last refreshed at
`3e670c2` and this repo has moved on since, so check before assuming the two
agree.

**Status (2026-12-25):** `../protein_fighter` is not present on `lab`; re-check
on a host where that repo is checked out before assuming its vendored bundle
matches `v3.3.8`.

---

## 11. Two junction gates still decide a ligand's face count from the frame

The mitre's corner pairing and a run station's shared section both stopped
being frame decisions (the note in `tests/stick_topology.py` has the numbers:
the reported fold went from 9 of 9 steps rebuilding to 0 of 9). Over the WHOLE
25-frame trajectory two steps still rebuild, and they are two more gates of
the same family, both in `mergeBondRuns` / the junction pass of
`src/cartoon/geom_sticks.js`:

  * **`if (!collarBd && legs.length > 3) { ...; if (tilt > 0.50) continue; }`** -
    a four-leg centre is mitred when its legs stand around the axis and handed
    to the collar path when they do not, and a noise frame moved one junction
    across that line: `tilt4: 1` on frame 15 and not on 14 or 16, which is four
    faces (444 -> 440 -> 444) and a refusal at each crossing.
  * **the run walk itself** - ten stations reached the section code on every
    frame but eleven on frame 15, so which bonds are one RUN moved too
    (`throughPair` picks an atom's two continuing bonds).

`_traj_patho_3chy.pdb` carries a three-leg junction with one leg swinging
through 60 degrees of azimuth; the four-leg planarity gate does not fire on it
(three legs, not four) and its run decomposition holds. Extending that ligand
with a fourth leg crossing the 0.50 tilt exercises `renderer._junctionTopo`.

**The planarity half is now CACHED THAT WAY, AND ITS BENEFIT IS UNMEASURED.**
`mergeBondRuns` files each four-leg centre's answer - planar, collared (and
which leg), or neither - in `renderer._junctionTopo`, keyed by
`_topologyKey()`, and the collar's setback is clamped at 0.35 of the leg rather
than the collar being abandoned past it (the three-leg mitre's own clamp). On a
FRESH build it is a no-op: mesh digests identical to the code before it on
4HHB, 3PTB, 1HVR, 1EHZ and 1BNA, side chains out, three cameras each. The run
walk (`throughPair`) is already purely bond-graph topological (cycle length +
subtree reach + deterministic atom-index tie-breaker).

---

## 12. Fractional secondary structure - parked (branch absent)

A letter is a threshold crossed, and a residue sitting on the threshold crosses
it back and forth as a structure moves. Measured on `_traj_3ptb.pdb`: **one
residue flipping is 2,700-4,900 px of a ~28,000 px step**, arriving in a single
frame while the coordinates drift smoothly. On `_traj_unfold.pdb`, 20 flips are
22,366 px of a 124,738 px step.

Why it was parked rather than merged:

  * **A dial nobody has chosen.** Sharpening the posterior makes static widths
    faithful and makes flips step more (flips move 0.23/0.62 unsharpened vs
    0.27/0.83 sharpened on 3PTB/1TIM, where a bare letter flip moves 2.00;
    p(letter) on static structures is 0.79-0.84 vs 0.83-0.87).
  * **It changes static pictures:** 17 of 233 residues on 3PTB are partial.
  * `tests/paint_trace.js`'s eleven fixtures would need re-baselining.

Ruled out on the way (do not retry): a margin below the threshold alone (39 of
119 flips had a margin); raising transition persistence alone (0.98 took p(E) on
1UBQ from 0.69 to 0.35); a dihedral gate multiplying to zero inside its band
(halved every strand); omitting ladder extension spacing comfort (turned short
strand ends to coil); uncapped colour blending (`SS_COL_BLEND = 0.35`).

**Status (2026-12-20):** Note that the `sse-fractional` branch is no longer
present in local or `origin` branches.

---

## 13. A zoom on a huge structure is half rate, and it is the PRODUCT of the two sizes - not a regression

Measured with `zoomcast.py` (3 counterbalanced pairs against `f480c1b`) on 3J3Y
(271,425 positions) in a 1996x1996 canvas: 18 vsyncs missed out of ~119 on
both trees, presented-frame median 18.7-19.0 ms vs 18.4-19.3 ms, and **0 mesh
builds** during the gesture on either. It is fill-bound, not geometry-bound:

| 3J3Y, 271,425 positions, 998px box | presented frame, median |
|---|---|
| baseline (dpr 2, MSAA on, outline 3) | 25.6 ms |
| outline off | 21.8 ms (-16%) |
| the GL context without `antialias: true` | 22.5 ms (-12%) |
| backing store at dpr 1 instead of 2 | 16.7 ms, 0 frames over 20 |

| | canvas 1196x1196 | canvas 1996x1996 |
|---|---|---|
| 1AOI, 1,103 positions | 60 fps | 60 fps |
| 3J3Y, 271,425 positions | 60 fps | 30 fps, 50-58 ms hitches |

A half-resolution gesture scale was built, measured (3J3Y frames over 33 ms:
`18/119 -> 0/134`, median `18.7 -> 16.7 ms`, byte-identical restore), and
explicitly **reverted/disabled** at the user's request ("lets disable it for
now") because cartoon outlines soften at half scale and buffer reallocation
hitched (57 ms start, 188 ms settle). Also note: nulling `tubeSig` in
`renderTubeApp` on resize is a no-op because `tubeLive.sig === key` restores
it by value (0 instance builds either way). If ever revisited, measure with
`EXT_disjoint_timer_query_webgl2` (not rAF intervals) in a headed Chrome
screencast using trusted `Input.dispatchMouseEvent` wheels faster than 60 Hz,
and keep a latch so the resolution switch does not oscillate.

---

## Resolved & Recorded Decisions

| # | Summary | Resolution / Do-Not-Re-Litigate Note |
|---|---|---|
| `#1` | Loops trade light and dark under small motion | **Diagnosed (2026-12-19, `f41d7a3`):** NOT the station fast path, stale mesh, ribbon sign (`d856487` shorter-diagonal cut moves 0 px), or diagonal cut. Monotonic drift + 3-frame crop inspection on `afdb_P04637.cif` showed residue 272 flipping `E -> C -> E` (DSSP threshold flicker, see `#12`). A pure-loop all-`'C'` control dropped 10-40x (4-15 px worst). No runtime change shipped to avoid altering static renders. |
| `#2` | `tests/station_integrated.py` failing / outside lanes | **Fixed (2026-12-19, `f41d7a3`):** Removed stray `setStationDraw(true)` and 16-entry LRU cache hits (`maxEntries: 0`) in ARM 1, moved `checkRebuild` out of ARM 2. All 6 arms hit `33/33` fast-path steps, `0` rebuilds (`outline off <= 0.0004%`, `outline on <= 0.0509%`). Registered in `GPU_IDS` in `tests/inventory.py`. |
| `#3` | Most of suite tests old blit path instead of direct present | **Resolved (2026-12-19, `596e88f`):** `tests/probe_js.py` defaults direct presentation ON in `HELPERS` (67 probes). All 43 probes importing `HELPERS_BLIT` read pixels (`getImageData`, `toDataURL`, `readPixels`, `draw_diff`), 0 unnecessary opt-outs. |
| `#4` | `ui` lane starves itself (`no result posted`) | **Resolved (2026-12-19, `f41d7a3` / `751fe3e`):** With `request_queue_size = 128` in `tests/probe_js.py`, 0 starvation errors across fixture-free `ui` (3/3) and fixture-backed `ui` (12/12 at `JOBS=2` and `JOBS=4`). Fixed `render.html` and `tests/render_page.py` `#canvas` selector (`canvas[data-py2dmol-canvas], #canvas`). |
| `#6` | Round tube draws colour half a residue late | **Fixed (2026-12-21, `6765ace` / `v3.3.7`):** Added WeakMap-cached `_tubeEndpointColors(colors)` in `src/parts/colors.js` (without mutating `colors.halves`), midpoint splits in `_paintTubeSegments` (`src/core/mol.js`) and WebGL2 `VSTUBE`/`FSTUBE` (`TUBE_FLOATS = 18`, `aTColB`), and `_drEmitTubeInterval`/`_drFlushTubeRun` at `M<i>` midpoint joints (`src/cartoon/geom.js`). `tests/colour_centre.py` passed all 5 modes (`5.6x`-`18.0x`). |
| `#6b` | First Style drag on a still structure costs one build | **Decision recorded (`v3.3.4`):** Global `frames.length >= 1` station arming is a net regression after `_gpuRibCollector` (`00890c6`) and `prog3Clean` (`cold_load_large` +63%, cold shader 3.4x, spin regresses, 21-41 px FP32 delta). Keep lazy arming (`frames.length > 1 \|\| _stationEligible` + sliders). Fixed 3 real station-path bugs (`_wantRibbonTrace` cap excluding side chains, `stationMeshOf` `ribPrimsSeen` guard, `drawResident` tail span index, `stationsOnly` mesh cache retention). |
| `#8` | Detail 2 arrowheads rebuild on strand extension | **Shipped (do not re-litigate):** Arrowhead duplicates the station at `u = 0` to keep its square back edge (`0 of 79` fight steps rebuild at Detail 2 vs `60 of 79` before). Gated by `tests/ss_axis.py --detail=2` and `tests/ss_arrow_shape.py`. |
| `#10` | Sequential session loads leak first camera state | **Fixed (`v3.2.0`, `071903c`):** `loadViewerState` resets camera framing and extent state cleanly across sequential session loads (`tests/viewer_state.js`, `tests/state_roundtrip.py`). |
| `#14` | Colab reopen loses late-replayed plugin payload tail | **Fixed (2026-12-21, `b3514f5` / `v3.3.7`):** Positional tail placement with `null` hole skipping in `src/parts/plugins.js` (`selectPayloads`, `snapshot`, `restore`), split `plugin:<name>` and `plugin:<name>:source` watermarks in `src/parts/ui.js`. Verified in `tests/plugin_seam.js`, `tests/python_core.py`, and `tests/colab.py` (`plugin-late-past-window`). |
