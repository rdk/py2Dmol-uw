// ============================================================================
// src/cartoon/geom.js
// ---------------------------------
// AI Context: CARTOON STYLE RENDERER (config.rendering.style === "cartoon")
// - Self-contained DRAW STAGE that replaces Pseudo3DRenderer's default
//   "tube" drawing. core/mol.js delegates here from _renderToContext()
//   once rotation and per-segment colors are computed; everything else
//   (data model, gestures, color hierarchy, selection/visibility, live
//   updates, PAE/seq/scatter sync) stays in core/mol.js and keeps working.
// - Geometry is a port of sokrypton/mpnn app/trace3d.js (itself from
//   CIRPIN-web src/trace3d.js), which encodes hard-won fixes: per-quad
//   depth sorting, flattened sheets, halo carving of nearer elements,
//   butt-capped halos so a segment's halo never eats its neighbour's fill.
// - Secondary structure is TM-align's make_sec (C-alpha only, no side
//   chains needed), via mpnn app/sec.js, plus its display smoothing pass.
// ============================================================================

(function () {
'use strict';

const _DBG = (typeof window !== 'undefined') ? (window.__py2dmolDebug || (window.__py2dmolDebug = {})) : {};

// LENGTH OF A VECTOR, WHICH IS NOT WHAT `Math.hypot` IS FOR. That builtin
// exists to survive arguments whose squares overflow or underflow a double,
// and it pays for that with a compensated summation. Nothing here is ever
// near 1e154: these are Angstroms and unit normals, and their squares live
// around 1e4. Measured over two million random triples in a 200A box the two
// answers differ 37.5% of the time, by at most 4.4e-16 relative - and ZERO of
// those differences survive `Math.fround`, which is the precision every one
// of these numbers is stored and drawn at.
function len3(x, y, z) { return Math.sqrt(x * x + y * y + z * z); }
function len2(x, y) { return Math.sqrt(x * x + y * y); }

// ------------------------------------------------------------------------
// Thresholds for the C-alpha-only secondary-structure assignment.
// ------------------------------------------------------------------------
//
// 🔴 THE ASSIGNMENT ITSELF IS NOT IN THIS FILE ANY MORE - see
// tests/ss_legacy.js. It is the superseded TMalign make_sec pipeline, kept
// only as the baseline tests/ss_bench.js scores the shipped assignment
// against, and nothing the app can reach calls it. It shipped in every
// bundle regardless, so every reader downloaded and parsed it to run a
// benchmark they were not running.
//
// These parameters stay because the LIVE path reads two of them:
// `SS.chainMax` sizes the ribbon's loop, and `SS.minStrand` drops a short
// strand run in assignSecondary. The rest are the baseline's, and
// tests/ss_tune.js sweeps them through py2dmolCartoon.SS_PARAMS.

// Tunable thresholds for the CA-only SS assignment, in one place so
// tests/ss_bench.js can sweep them against pydssp instead of them being
// guessed. Exported as py2dmolCartoon.SS_PARAMS; mutating it changes the
// assignment, which is the point - nothing else should write to it.
const SS = {
    helixDelta: 1.9,      // secStr tolerance on the helix distance set
    strandDelta: 1.42,    // ... and on the strand set
    extPasses: 8,         // extendSec growth iterations
    chainMax: 4.6,        // CA-CA above this is a chain break
    extMode: 'hyst',      // 'hyst' (hysteresis) | 'hbond' (original)
    pruneStrands: true,   // drop unpaired strand runs (see pruneStrands)
    helixDeltaExt: 2.6,   // relaxed helix tolerance when CONTINUING
    strandDeltaExt: 1.9,  // ... and when continuing a strand (unused at maxGrowE 0)
    // Growth is limited per class, and helices grow UNCONDITIONALLY.
    // Measured: gating helix growth on geometry is not merely unnecessary
    // but harmful (Q3 84.41 gated vs 84.64 ungated), while gating strand
    // growth is essential (82.74 ungated). The asymmetry is real - a helix
    // end is determined by its own preceding turn, so make_sec's window
    // truncates it predictably and the correction is just "put it back";
    // a strand only exists by pairing with another strand, so extending one
    // needs evidence that the pairing continues.
    maxGrowH: 1,          // helix residues restored at each end
    // Strands are NOT extended. Every gated variant tried scored worse than
    // none: the relaxed distance test is not selective enough to tell a
    // real strand continuation from the coil next to it, so growth costs
    // more in false positives than it recovers. The consequence is that
    // strands render about a residue short of DSSP at each end - the
    // honest state of a CA-only test, and the thing to fix with a better
    // feature (cross-strand pairing, or a virtual-dihedral term) rather
    // than with a looser threshold.
    maxGrowE: 0,          // strand residues, gated by strandDeltaExt
    minStrand: 2,         // strand runs shorter than this are dropped
    pairFrac: 0.67,       // fraction of a strand run needing a partner
    pairMinSep: 4,        // |i-j| below this is the same strand, not a pair
    h3lo: 4.3, h3hi: 5.9, // i->i+3 helix H-bond proxy window
    h4lo: 5.4, h4hi: 7.0, // i->i+4 helix H-bond proxy window
    splo: 4.1, sphi: 5.7, // cross-strand pairing window
};


// ------------------------------------------------------------------------
// Cartoon dimensions in ANGSTROMS, scaled at draw time by the width slider
// (renderer.lineWidth / 3.0, so the default slider position is 1x).
// Values match trace3d.js, where they were tuned against real renders.
// ------------------------------------------------------------------------
// ribbon half-width. C is only used by the SQUARE LOOP style, where a
// loop is built by the slab pipeline with width == thickness, giving a
// square-section tube instead of a stroked round one.
const SS_HALF_A = { H: 1.3, E: 1.1, C: 0.42 };
// ---- RICHARDSON PRESET -------------------------------------------------
// Jane Richardson's hand-drawn convention, as a set of per-SS overrides on
// the same slab pipeline. The differences from the default cartoon are all
// about which elements read as SOLID and which read as RIBBON:
//   - strands are the widest thing on the page and carry an ARROWHEAD, and
//     they have real thickness so the sheet reads as a slab you could
//     stack. They are also the only element with a light edge.
//   - helices are WIDE but essentially FLAT - a paper streamer coiling in
//     space. Thickness there would fight the coil, which is why the
//     default single global thickness cannot serve both.
//   - loops are thin and round, closer to a wire than a ribbon, so they
//     recede and let the elements dominate.
// C is 0.525 rather than 0.30 so that a loop keeps the size it had when its
// width was taken from the THICKNESS control: 0.525 * (2/3 width scale) is
// the 0.35 half-side it used to get from thickness 0.7. Same picture at the
// defaults, but Width now moves it.
// RESCALED SO THE WIDTH CONTROL MEANS THE SAME THING IN EVERY PRESET.
//
// These were 1.45 / 1.65 / 0.525, and richardson compensated for them by
// asking for a Width of 2.0 where the other presets ask for 3.0 - so with
// widthScale = lineWidth / 3, the drawn half-widths came out at 2/3 of the
// table. Two knobs cancelling each other: the slider read 2.0 against 3.0
// for the same ribbon on screen, richardson sat pinned on the slider's
// minimum, and giving all three presets one width silently made richardson
// half again as wide because it removed one side of the cancellation.
//
// The factor is folded in here instead. Every preset now starts at
// PRESET_WIDTH, one slider value means one width everywhere, and richardson
// draws exactly the ribbon it drew before: these are the old numbers times
// 2/3, which is what the old pairing produced.
const RICH_HALF_A = { H: 0.9667, E: 1.1, C: 0.35 };
// Per-SS thickness, RELATIVE to the Thick setting rather than absolute.
// The whole point of the preset is that one global thickness cannot give
// flat helices and solid strands at once - but the Thick slider still has
// to work, and thickness 0 still has to mean "flatten everything", so
// these are ratios and the slider supplies the scale. Loops are ignored
// here: they take thickness == width (square section) so they read round.
// 🔴 THE HELIX IS THIN, NOT FLAT, AND THE DIFFERENCE IS NOT COSMETIC. It was
// 0, and a zero-thickness slab is a DEGENERATE solid: its two broad faces are
// coincident, its two width bands have no area, and everything downstream has
// a special case for it - the interior weld's `flatPair` exemption, which
// exists because welding coincident quads once deleted both faces of every
// helix; the coincident pair the depth test has to break a tie on, which is
// where the two-tone flicker lives; and `nLenOf < 1e-6`, the zero-area skip.
// It is also a singularity in the middle of any interpolation between letters,
// which is what an SS axis would have to cross - see the plan in
// docs/archive/PERF_NOTES.md.
//
// 0.2 of RICH_THICK_DEFAULT is 0.14 A against a 1.93 A width: an aspect of
// about fourteen to one, which still reads as a flat streamer, and about one
// pixel at the scale a ribbon is drawn at - enough for the depth test to have
// an answer.
//
// 🔴 AND THERE IS NO SMALLER VALUE THAT COSTS LESS. Measured against the
// zero-thickness drawing: 0.05 moves 6.6% of 1UBQ and 18.1% of 3CHY, 1.0 moves
// 7.4% and 23.1%. The width bands are already in the face list - the count does
// not change at any value - they are simply zero-area today, so ANY thickness
// gives every helix two visible side faces and the outlines that go with them.
// The cliff is at zero; past it the curve is nearly flat.
const RICH_TH_REL = { H: 0.2, E: 1.0, C: 1.0 };
// Default total thickness when the Richardson style is selected. The
// global default is 0 (flat ribbons), which would cancel the preset
// entirely, so selecting this style seeds the Thick control instead of
// silently ignoring it.
const RICH_THICK_DEFAULT = 0.7;
// Outlines in the drawings are a dark tint of the element's own colour, not
// black - black flattens the palette and fights the pale sheet edges.
const RICH_TINT_DEFAULT = 0.8;
// The drawings carry a much stronger specular band than the default
// cartoon - it is what makes a helix read as a glossy coiled streamer.
const RICH_HILITE_DEFAULT = 3.0;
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
const PRESET_WIDTH = 3.0;
// Richardson sits at the TOP of the slider, and the slider's top is
// exactly the grain the preset used to apply (0.9 x 0.6 = 0.54 alpha). So
// pencil = 1 in plain cartoon now matches the Richardson default rather
// than overshooting it, and the control spans a useful range instead of
// spending its upper half beyond anything the style ever wanted.
const CEL_LEVELS = 8;          // flat tone bands when Poster is on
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
const DETAIL_MIN_N = 2;
const DETAIL_MAX_N = 8;
// Default 4: the midpoint of the range. The retired adaptive term
// produced ~8.7 subdivisions per helix residue on a 600px canvas and
// ~6 on a 430px one, so 4 is about half the old sampling for roughly
// half the frame time, and 8 reproduces the old look outright. 2 is
// the geometric floor (see MIN_SUB) and reads as deliberately faceted.
const DETAIL_DEFAULT_N = 4;
// --- HAND-DRAWN BUILD-UP (see animateDrawing in core/mol.js) ----------
// Graphite, not black: a pencil under-drawing is grey and slightly warm,
// and it has to sit UNDER the ink without competing with it. Light, too -
// this is the layer you are meant to look past.
// Dark warm graphite on white paper. It was lighter once, on the theory
// that an under-drawing should be something you look past - but the layer
// has to be READABLE first: thin strokes at low alpha over a white ground
// disappear long before they read as pencil. Fine AND dark is a sharp
// pencil; fine and pale is nothing at all.
//
// On a black ground the same argument runs the other way: graphite on black
// is invisible, and what an illustrator reaches for is a white pencil - so
// the layer flips with the background, exactly as the ink and the paper
// tone already do. Warm off-white rather than pure white, to keep it a
// pencil rather than a highlight.
const SKETCH_ON_WHITE = 'rgb(74, 68, 62)';
const SKETCH_ON_BLACK = 'rgb(228, 223, 213)';
let SKETCH_CSS = SKETCH_ON_WHITE;
// ONE pencil line, continuous - not several passes overlaid. The layers of
// the drawing do not accumulate on top of each other; each one ERASES what
// is under it as it advances. So a given stretch of the picture is pencil
// until the colour reaches it, and colour from then on, and the pencil
// exists only in the band between where the hand has drawn and where the
// brush has caught up.
//
// No dashes either. A dashed line is what a pencil looks like from close
// up on rough paper; on screen, at this size, it just looks dashed.
// Time to draw one residue: PACE_FLOOR on a dead straight run, plus
// PACE_CURVE x (turn angle / pi). Measured over 40 chains of the SS
// benchmark, this puts the sharpest 5% of turns at 2.0x the time of a
// straight step, loops at 1.28x and helices at 1.12x. A helix is close to
// straight here on purpose - its AXIS is what the hand follows, and paying
// for its per-residue coil made the pen crawl through most of a typical
// protein, which reads as uniformly slow rather than as slowing down.
//
// The floor matters as much as the coefficient: with the floor at 1 the
// whole range compresses into 1.0-1.5x and the effect stops being visible.
const PACE_FLOOR = 0.4;
const PACE_CURVE = 2.6;
// A gap longer than this is a chain break, not a corner.
const PACE_BREAK_A = 5.0;
// Half-width, in residues, of the smoothing applied before curvature is
// measured. 3 is a 7-residue window - about two turns of a helix, which is
// what it takes to average one down to its axis. At 2 the leftover coil
// still reads as curvature and helices come out 1.55x slow.
const PACE_SMOOTH = 3;
const SKETCH_ALPHA = 0.55;
// Pencil width in pixels, INDEPENDENT of the outline control. It used to be
// a fraction of the ink width, which tied the pencil to a setting that has
// nothing to do with it: the 3d preset draws no outline at all, so the
// pencil collapsed to its floor and the drawing was invisible, and even at
// the default outline it came out at 0.69px - a hairline that reads as a
// smudge rather than a line. A pencil is a pencil whatever the style does
// about outlines afterwards, so it is stated here in pixels, and only
// pxScale (the export factor) moves it.
const SKETCH_PX = 1.3;
// The pencil is not erased by the paint - it SHOWS THROUGH it. A wash is
// transparent, so the graphite under it stays visible; what happens to it
// is that it gets rubbed out at the end, once the ink is down, which is
// what the ERASE window in animateDrawing does. So behind the brush the
// line drops to a fraction of its strength rather than to nothing.
const SKETCH_UNDER = 0.45;
// Width of the step from full strength to that fraction, in fractions of
// the chain, and how many alpha levels it is drawn in. Stepped rather than
// per-segment because the whole layer is one stroked path per level; four
// is enough that it reads as the paint dulling the line rather than as a
// hard edge travelling over it.
const SKETCH_ERASE_U = 0.05;
const SKETCH_BANDS = 4;
// How far a sketch stroke wanders from the true line, in pixels. Big
// enough to read as a hand at a glance, small enough that the sketch still
// predicts where the ink lands - past about 2px the two layers stop
// looking like the same drawing.
const SKETCH_WOBBLE_PX = 0.9;
// Watercolour runs. A wash that stops exactly on its edge everywhere is
// the one thing that never happens on wet paper, but a wash that runs
// EVERYWHERE is a blur - so a minority of pieces bleed, faintly.
// How far the colour layer sits off register, in pixels. A hand colouring a
// drawing does not follow its own pencil exactly, and that near-miss is
// most of what makes the result read as painted rather than as computed.
const WASH_OFF_X = 0.9;
const WASH_OFF_Y = -0.7;
const WASH_SMEAR_FRAC = 0.18;   // share of pieces that run
const WASH_BLEED_ALPHA = 0.30;  // how strongly, relative to the wash
const WASH_BLEED_PX = 3.0;      // how far, mostly downhill
const PENCIL_DEFAULT = 1.0;    // grain amount when the preset is selected
const PENCIL_STRENGTH = 0.54;
// Paper tooth size, as a multiplier on the grain tile. Below 1 the texture
// is finer; the drawings it imitates have a tight tooth, and at 1.0 the
// speckle read as coarse against the ribbon widths at normal zoom.
// Going much below this starts washing the tooth into a flat tint - the
// clusters stop resolving and only the broad mottle survives.
const GRAIN_SCALE = 0.4;       // texture scale: <1 minifies, so finer
const PENCIL_TOOTH = 70;       // tooth amplitude (~3 px clusters)
const PENCIL_GRIT = 26;        // finest bite on top of the tooth
const PENCIL_MOTTLE = 40;      // broad paper unevenness amplitude
// Default sheet flattening for the preset. Strands in the drawings are
// flat; the pleat is a real feature of the backbone, so this is a
// deliberate stylisation and stays adjustable rather than hard-coded.
const SHEET_FLAT_DEFAULT = 1.0;
const RICH_ARROW_W = 1.5;    // arrowhead half-width, x the strand's own
const RICH_ARROW_TIP = 0.06; // half-width at the very point, in Angstroms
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
const CA_STEP_A = 3.8;
const ARROW_LEN_A = CA_STEP_A * 0.65;
// Nucleic backbone half-width. Wider than a protein coil (0.42) - the
// strand has to stay legible next to 3.6 A base plates, and a duplex
// read as thread when it matched the coil width - but NO WIDER THAN THE
// PROTEIN MAIN CHAIN (SS_HALF_A.H, 1.3). At 1.55 and above the rails are
// the fattest thing on a nucleosome and the DNA reads as the subject with
// the histones drawn around it; matched to the helix ribbon the two read
// as the same kind of object at the same scale, which is what a complex
// is. This is the width the Width slider used to reach only at its 2.0
// end, so a drawing that wanted it no longer has to spend the slider.
const NA_HALF_A = 1.33;
const LOOP_TUBE_A = 0.35;              // loop tube radius
const RIBBON_TH_A = 0.25;              // slab half-thickness (total 0.5 A)
// NUCLEIC GEOMETRY IS THICKER THAN PROTEIN. A duplex is drawn as two thin
// rails carrying a ladder of rungs, and at the ribbon's own 0.7-1.0 the
// rails read as tape rather than as the backbone of something with a
// diameter. 1.5 gives them body without touching protein, which needs none.
// Same rule the ligand section follows: a preset asking for FLAT still gets
// flat, so the ribbon preset is unaffected, and the Thickness control takes
// over the moment the user moves it.
const NA_THICK_DEFAULT = 1.5;
const NA_TUBE_A = 1.0;                 // nucleic backbone tube radius
// BASE PLATES. Only the C4' atom survives parsing (viewer.py keeps one
// point per nucleotide), so there is no glycosidic vector and no base
// plane to read - the plate frame has to come from the backbone curve
// itself. Smoothing the trace over roughly one helical turn yields the
// local helix AXIS; the base then lies along the inward radial direction,
// in the plane whose normal is the axis. That is exactly true for an ideal
// duplex and degrades gracefully elsewhere (see NA_PLATE_MIN/MAX).
// Fitted over 550 nucleotides from 1BNA/1EHZ/1AOI/355D/2R8S in the local
// (T, N, B) frame of the C4' trace. Direction of the base centroid from
// C4', and the base-plane normal; DNA and RNA are separate because the
// binormal term changes sign between B-form and A-form.
// An earlier attempt placed each base independently by a direction fitted
// in a local frame of the C4' trace (scripts kept in the scratchpad
// analysis: median error 8.3 deg for DNA, 18.4 for RNA). It is not used:
// pairing gives the frame EXACTLY, since a pair's midpoint lies on the
// helix axis, and a fitted per-residue direction cannot guarantee the two
// halves of a pair end up coplanar - which is the thing that makes them
// read as base pairs.
// Just enough to bury the joint. A flat ribbon's surface is the C4' plane
// itself, so anything much past it protrudes out the far side as a tab.
// 0.5, not 0.25. Measured facing (fraction of pairs whose ribbon face
// actually points at its partner): 1BNA 88% -> 100%, and the 1YNE RNA
// hairpin 45% -> 100%. A hairpin transports its frame THROUGH the
// unpaired loop with nothing to correct it, so it arrives on the
// returning strand rotated; a weak gain never catches up, which showed
// as the two halves not facing each other past the loop.
// The backbone face should point where the BASE points, not at the partner's
// C4' - those differ by ~40 deg. Fitted C4'->base direction in the local
// (T, N=curvature, B=TxN) frame; benchmarked in tests/na_bench.py, which
// scores the face against the real base centroid from full-atom structures.
// Overall median error 39.9 -> 21.6 deg, and 43 -> 14 on B-DNA duplexes.
// HYBRID frame (local tangent; second axis the radial toward the helix axis
// fitted through pair midpoints). Refit in exactly that frame - reusing the
// local-curvature constants here scored 47 deg because the frame changed and
// the numbers did not. Benchmark: overall median 21.2 -> 15.5 deg, B-DNA
// 14.4 -> 8.7. Held out (fit on 1BNA+1EHZ, scored on the other three) it
// reproduces, so this is not fitting itself.
const NA_BASE_DIR_D = [0.024, 0.679, 0.734];   // DNA, hybrid frame
const NA_BASE_DIR_R = [0.071, 0.914, 0.400];   // RNA, hybrid frame
// Fallback for unpaired residues, where there is no axis: the older fit in
// the raw local-curvature frame.
const NA_LOCAL_DIR_D = [0.012, 0.954, 0.299];
const NA_LOCAL_DIR_R = [0.051, 0.783, -0.620];
// 1.0, not 0.5: against the base-direction metric the gain is monotonic.
// 0.5 was optimal only for the old facing% test, which checks a SIGN and so
// read 100% while every face sat ~40 deg off the base.
const NA_TRACK_DEFAULT = 1.0;   // how hard the backbone frame follows the pairing
// Most the ribbon may twist between consecutive residues. A duplex turns
// ~32 deg per step, so this leaves normal helical twist untouched and only
// clamps the flips.
const NA_TWIST_MAX = 60 * Math.PI / 180;
// Only has to break exact coplanarity so the depth sort is deterministic -
// NOT to open a visible gap. At 0.30 A this was ~3 px at normal zoom and
// read as the rung floating off the backbone; the comparison is in world z,
// so a hair is enough.
const NA_PLATE_SEG = 4;      // rung depth-sort pieces at detail 1
const NA_JOINT_CLEAR = 0.02; // A, min offset from the backbone face
const NA_PLATE_W = 3.6;     // plate width along the helix axis, A (~the 3.4 A rise)
// (A rung's thickness is no longer its own number: it follows the
// backbone at half, so renderer.cartoonNaPlateTh no longer has an
// effect. NA_PLATE_W still sets the rung's WIDTH at the pair.)
// NEGATIVE: the outline stroke is wider than the plate (thPx + outlineW),
// so it has to be painted BEHIND the fills, which then cover its middle
// and leave only the rim. Biased in front it simply swallows the plate.
// BASE PAIRING. C4'-C4' across a Watson-Crick pair sits near 10.5 A in
// B-DNA and A-RNA alike (the sugars are on opposite backbones, so the
// span is set by the duplex diameter, not by which bases are involved).
// Pairing is what makes the plates read as RUNGS instead of two rows of
// inward stubs, so it is worth detecting even without base atoms.
// MEASURED, not assumed: across a Watson-Crick pair (identified by the
// N1/N3 H-bond being under 3.2 A) the C4'-C4' span is 14.61 A with sd 0.33
// in both 1BNA and 355D - a tight enough band to identify pairs on its own.
// An earlier guess of 10.5 A here excluded every real pair.
const NA_PAIR_MIN = 11.0;   // A, C4'-C4' across a pair
const NA_PAIR_MAX = 16.5;
const NA_PAIR_IDEAL = 14.6;
const NA_RUN_W = 0.6;         // weight on contiguous register length
const NA_WOBBLE_RUN_W = 0.5;  // what a bridging G.U contributes to that
// 6.8, not 7.5. True pairs sit at ~5.9-6.4 A; the false ones that survive
// cluster at 6.9-7.5, so the looser cutoff was letting exactly those in
// (measured on 9FOG and 5H0R). Tightening loses no true pairs.
// Base-geometry gate on a candidate pair. These are set for PREDICTED base
// frames (the only kind there are): centroid separation and coplanarity,
// wide enough to keep 86% of true pairs while rejecting three quarters of
// the false candidates. See tests/na_table.py for what the prediction is
// worth and viewer-cartoon's pairing test for how they are used.
const NA_BASE_SEP_MAX = 12.0;  // A, base-centroid separation across a pair
const NA_COPLANAR_MIN = 0.25;  // |n.n| between the two base planes
const NA_PAIR_SEQ_GAP = 3;  // ignore near-neighbours along the same strand
// Stem-growing pass. Measured over 291 consecutive true pairs: the step
// between neighbouring pair midpoints is 4.17 A median (p95 4.83, max
// 5.33) and the deviation from the axis is 1.56 A mean (p95 2.54).
const NA_RISE_MIN = 2.5;
const NA_RISE_MAX = 5.4;
const NA_AXIS_OFF = 2.6;
const NA_GROW_ROUNDS = 4;
const NA_AXIS_WIN = 3;      // +/- pairs in the least-squares helix-axis fit
// Loops recede: most of a trace IS loop, so this multiplies almost
// everything on screen - enough to let elements come forward, not enough
// to bleach the rest.
const LOOP_DIM = 0.85;
// How hard a ligand models, against the backbone tube's 1.0. Enough to say
// "this is round and lit from over there" and no more: a ligand is a detail
// inside the picture, and modelling it as strongly as the backbone made it
// the loudest thing on screen.
const LIGAND_MODEL = 0.35;
// --- LIGAND STICKS -----------------------------------------------------
// A bond is drawn as a BOX: two square end faces of half-side
// LIGAND_STICK_H, joined by four faces. Just under the Richardson loop's
// 0.35 A, so a ligand reads as finer than the backbone it hangs off.
// tests/junction_math.py derives everything here and checks it numerically.
const LIGAND_STICK_H = 0.30;
// A LIGAND KEEPS ITS OWN WIDTH. The Line Width control sets how heavy the
// BACKBONE is drawn, and a ligand is not part of that: sticks that grew and
// shrank with it stopped reading as a small thing sitting in a big one.
// 2.5 on the same scale the control uses, so the section no longer depends
// on it at all.
const LIGAND_WIDTH = 2.5;
// A LONE ATOM IS A BALL, AND ITS SIZE IS THE ELEMENT'S. A metal ion is a
// position with no bonds at all, so it misses every width the sticks use
// and came out at the 'L' baseline like everything else: 0.6 A of radius,
// the same for a zinc as for a chloride, and thinner than the bonds around
// it. Nothing else in a structure is drawn to a size that says WHAT it is,
// because nothing else is a bare atom - a ribbon stands for a residue.
//
// van der Waals radii, Bondi (1964) where he gives one and Alvarez (2013)
// for the transition metals he does not. NOT ionic radii: an ion in a
// structure is drawn at the size it occupies, which is the vdW sphere, and
// Zn(2+) at 0.74 A would be smaller than the sticks again.
// THE SAME NUMBERS PYMOL USES, taken from its ElementTable (pymol-open-source,
// layer2/AtomInfo.cpp). Bondi's van der Waals radii where Bondi has them, and
// 1.80 for everything else - which is most of the metals, and is why this is
// not simply "the vdW radii": the published sets disagree wildly above argon
// and Alvarez gives calcium 2.31 where PyMOL gives 1.80.
//
// Matching a reference people already have on screen beats being defensibly
// right on our own. Both complaints about the calcium were the distance from
// this table: 2.31 was visibly too big, and an ionic 1.00 visibly too small.
const VDW_A = {
    H: 1.20, LI: 1.82, C: 1.70, N: 1.55, O: 1.52, F: 1.47, NA: 2.27,
    MG: 1.73, AL: 2.00, SI: 2.10, P: 1.80, S: 1.80, CL: 1.75, K: 2.75,
    CA: 1.80, MN: 1.73, FE: 1.80, CO: 1.80, NI: 1.63, CU: 1.40, ZN: 1.39,
    SE: 1.90, BR: 1.85, RB: 1.80, SR: 1.80, MO: 1.80, AG: 1.72, CD: 1.58,
    I: 1.98, CS: 1.80, BA: 1.80, W: 1.80, PT: 1.75, AU: 1.66, HG: 1.55,
    PB: 2.02,
};
// PyMOL's own default for an element its table does not reach, rather than
// carbon's - an unknown here is far more likely to be a heavy atom than a
// light one.
const VDW_DEFAULT = 1.80;
// AT THE FULL RADIUS, not a fraction of it. A lone atom is the one thing in
// this drawing that IS an atom - everything else stands for a residue - so it
// is drawn the size an atom is. Zinc comes out smaller than a carbon, which is
// not what people expect of a metal and is what the table says.
const ION_VDW_FRAC = 1.0;
/**
 * How big a lone atom of this element is drawn, in Angstrom.
 *
 * EXPORTED, because two files need the same number: this one draws the ball,
 * and core/mol.js sizes the click target and the selection band from it. A
 * second copy of the table there would drift.
 */
/**
 * A SIDE CHAIN'S ATOMS ARE APPENDED POSITIONS; THE CA IT GROWS FROM IS NOT ONE
 * OF THEM - and that asymmetry is what the two predicates below are for. They
 * ask different questions about the same bond and it is worth being able to
 * see which is which at the call site:
 *
 *   bondTouchesSidechain   is this bond part of a side chain at all? Either
 *                          end will do, which puts the CA-CB bond with the
 *                          side chain where it belongs - it changes when the
 *                          side chain does. The mesh split is keyed on this.
 *   bondMeetsBackbone      is this the bond where a side chain JOINS the
 *                          backbone? Exactly one end, which is only ever true
 *                          of CA-CB. The stick is cut into the ribbon's
 *                          surface there.
 *
 * Putting the CA in the map would collapse the second one to false and the
 * join would float beside the ribbon again, which is why the set means what it
 * means.
 */

function loneAtomRadiusA(el) {
    const k = (el || '').toUpperCase();
    return (VDW_A[k] || VDW_DEFAULT) * ION_VDW_FRAC;
}

// ...and its own THICKNESS, for the same reason. 0.5 A total against the
// 0.5 A width the line above works out to, so the section is square. The
// control still takes it over the moment the user moves it (0 included,
// which is the flat single-face path); what this replaces is the ribbon
// PRESET reaching in - plain cartoon asks for 0 because it wants a flat
// ribbon, and a ligand followed it into being a sheet, so the same molecule
// changed shape between cartoon and richardson.
// A CONTACT IS CUT FOR DEPTH. Target length of one piece, in Angstrom, and
// a ceiling on how many: a contact can cross the whole structure, and past
// a point the extra pieces buy no ordering and cost prims. 2 A is about a
// residue's spacing, which is the scale at which it can pass behind one
// thing and in front of the next.
// A CONTACT KEEPS ITS OWN WIDTH, in ANGSTROM, on the same scale the Line
// Width control works in - so the control no longer reaches it at all (see
// the generic segment loop) but it still grows and shrinks with the
// structure. For reference the ribbon's own half-widths are SS_HALF_A:
// 0.42 A for a loop, 1.3 for a helix. Each contact then scales this by its
// own stored weight, which is at most 1.
// The SAME number core/mol.js calls CONTACT_WIDTH_A - a contact that
// changed width when you switched style is what this exists to stop, and
// tests/interaction.js checks the two against each other. It is HALF what
// tube used to draw at its widest: the Line Width slider tops out at 4.7,
// a contact took half of that, and half again is 1.175.
const CONTACT_WIDTH = 1.175;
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
const LIGAND_TH_DEFAULT = 0.5;
// Ceiling on that, in Angstrom, TOTAL thickness. Sticks are 0.3 A wide, so
// past this they stop reading as sticks; the ribbon has no such limit and
// carries on.
const LIGAND_TH_MAX = 0.5;
// NO ANGLE CUTOFF: every side chain gets its end square cut into the
// surface it leaves through, however shallowly it leaves. There was a 0.35
// floor on |axis.normal| - about a tenth of real side chains fall below it
// - on the grounds that the corners travel far and the section stretches
// into a sliver. The floor is gone because the CAUSE is: the runaway came
// from assuming the bond exits through the face, and picking the surface it
// really exits through bounds the travel instead. See ribbonSurfaceToward.
//
// This epsilon is only the divide-by-zero guard. A bond running exactly
// along a surface never meets its plane, so the divisor goes to zero and
// the corners go to infinity - a broken frame, not a shallow joint.
//
// TWO CORRECTIONS TO WHAT USED TO BE WRITTEN HERE, both worth keeping
// because both misled:
//
//  - a distance bound was once removed on the strength of "measured well
//    behaved down to |axis.normal| = 0.002". That was wrong. The real law
//    is corner travel = 0.37/|d.n| Angstrom, so 0.002 is 185 A; the
//    measurement that said otherwise happened to sample bonds whose offset
//    was tiny. A travel bound is back, at the side-chain cut, expressed as
//    "no corner past the bond it is cutting".
//  - the 379 A corner that prompted that bound in the first place was not
//    real either: it came of comparing a prim's PROJECTED corners, which
//    are screen pixels, against an Angstrom position.
const SC_FLUSH_EPS = 1e-4;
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
const STICK_FACES = [
    { q: [0, 1, 5, 4], ax: 0, sgn: 1 },     // +u
    { q: [1, 2, 6, 5], ax: 1, sgn: -1 },    // -v
    { q: [2, 3, 7, 6], ax: 0, sgn: -1 },    // -u
    { q: [3, 0, 4, 7], ax: 1, sgn: 1 },     // +v
    { q: [0, 3, 2, 1], ax: 2, sgn: -1 },    // cap at the first atom
    { q: [4, 5, 6, 7], ax: 2, sgn: 1 },     // cap at the second
];
// The twelve edges, each with the two faces that meet along it. `end` is 0
// or 1 for the rings round the two caps and -1 for the four running along
// the bond - which is how a cap ring is suppressed at an atom where other
// bonds arrive, without any geometric test.
// AT ZERO THICKNESS THE BOX IS A SHEET. The +u and -u faces land on each
// other and the remaining four have no area, so the solid's six faces
// collapse to one quad that has to be drawn from both sides. Its outline is
// simply its own four edges - with one face there is no front/back pair to
// test, and no interior crease to exclude, because there is no interior.
// `end` keeps the meaning it has for the box: those edges are the cap ring,
// and are inked only where the atom carries nothing else.
// AN N-SIDED SECTION, for a bond that is a TUBE rather than a box. The
// vertex layout is the box's generalised: 0..n-1 is the near section and
// n..2n-1 the far one, so every consumer that indexes V/W is unchanged.
// n = 4 returns the hand-written tables above rather than a generated copy,
// so a ligand stick's geometry is bit-for-bit what it was.
// The two per-face results emitSeg computes, reused across segments.
const STICK_SQ = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
// ...and the same four as two flat lists, for the loops that only want
// the signs. Written as an array literal inside a per-junction or
// per-station loop it is five allocations and an iterator each time.
// The corner a leg gives to the NEXT leg round the junction axis, top then
// bottom, and the one it gives to the PREVIOUS - see the mitre in drawSticks.
const RING_CACHE = new Map();
const ringTables = (n) => {
    if (n === 4) return { faces: STICK_FACES, edges: STICK_EDGES, ring: STICK_SQ };
    let t = RING_CACHE.get(n);
    if (t) return t;
    const faces = [];
    for (let i = 0; i < n; i++) {
        // ax IS A ROLE, NOT AN INDEX: 2 means "this is an end cap", and the
        // side facets must never claim it. The box uses 0 and 1 for its two
        // pairs of sides, so alternate the same way. Numbering the facets
        // instead made facet 2 of a 10-sided tube read as a cap - it came
        // out flagged as the square lying on the backbone, and its ink was
        // suppressed with it.
        faces.push({ q: [i, (i + 1) % n, n + ((i + 1) % n), n + i],
            ax: i % 2, sgn: 1 });
    }
    // the two caps, wound outward: the near one runs backwards round its
    // ring, the far one forwards, exactly as the box's do
    const capA = []; for (let i = n - 1; i >= 0; i--) capA.push(i);
    const capB = []; for (let i = 0; i < n; i++) capB.push(n + i);
    const iA = faces.length; faces.push({ q: capA, ax: 2, sgn: -1 });
    const iB = faces.length; faces.push({ q: capB, ax: 2, sgn: 1 });
    const edges = [];
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        edges.push({ a: i, b: j, f0: i, f1: iA, end: 0 });
        edges.push({ a: n + i, b: n + j, f0: i, f1: iB, end: 1 });
        // the rails: each is shared by two neighbouring side facets, and
        // the front/back test across that pair is what puts the outline on
        // the two rails that are actually the silhouette - which is the
        // whole reason a tube needs no special ink rule.
        edges.push({ a: i, b: n + i, f0: i, f1: (i - 1 + n) % n, end: -1 });
    }
    // THE UNIT RING IS THE SECTION'S, so it is cached with the tables it
    // belongs to. `stickBox` built it inside an IIFE on every call - a
    // closure and n arrays per BOND, for a table that depends on nothing
    // but n.
    const ring = [];
    for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n;
        ring.push([Math.cos(a), Math.sin(a)]);
    }
    t = { faces, edges, ring };
    RING_CACHE.set(n, t);
    return t;
};
const STICK_EDGES = [
    { a: 0, b: 1, f0: 0, f1: 4, end: 0 },
    { a: 1, b: 2, f0: 1, f1: 4, end: 0 },
    { a: 2, b: 3, f0: 2, f1: 4, end: 0 },
    { a: 3, b: 0, f0: 3, f1: 4, end: 0 },
    { a: 4, b: 5, f0: 0, f1: 5, end: 1 },
    { a: 5, b: 6, f0: 1, f1: 5, end: 1 },
    { a: 6, b: 7, f0: 2, f1: 5, end: 1 },
    { a: 7, b: 4, f0: 3, f1: 5, end: 1 },
    { a: 0, b: 4, f0: 0, f1: 3, end: -1 },
    { a: 1, b: 5, f0: 0, f1: 1, end: -1 },
    { a: 2, b: 6, f0: 1, f1: 2, end: -1 },
    { a: 3, b: 7, f0: 2, f1: 3, end: -1 },
];
// Screen width, in pixels, over which round shading fades in. Under the
// first there is less than a band's worth of line to shade.
const SHADE_W_MIN = 2.0;
const SHADE_W_FULL = 5.0;
// A helix turns every ~3.6 residues; one quad per residue facets visibly.
// Subdivision is cheap since a whole interval is one primitive, so sample
// finely enough that edges read as curves rather than chords.
const HELIX_SUB = 8;
// Strands drawn as flat plates (every cartoon convention flattens the
// pleat because it competes with reading the packing).
const FLAT_SHEETS = true;
// 🔴 AND THERE IS NO SECOND RATE ANY MORE: EVERYTHING IS SAMPLED AT
// HELIX_SUB. There used to be a SHEET_SUB of 6 for a flat strand and a loop,
// and the difference was the whole reason a letter could not change for free -
// a residue carries as many STATIONS as its rate, so H <-> C moved 3 stations,
// 2 pieces and 4 faces for one residue and 33/22/44 for a run of eleven, which
// stationsMatch compares, which is a rebuild.
//
// One rate makes an H <-> C flip move NOTHING - +0 stations, +0 pieces, +0
// faces, whole runs included - which is what tests/ss_axis.py measures, and it
// is why a trajectory that only reassigns letters never rebuilds. The cost is
// sampling everything at 8: measured at 823 -> 1021 stations on 3CHY.
//
// 🔴 AND HOLDING THE COUNTS STILL WAS NOT ENOUGH ON ITS OWN, which
// tests/station_unpinned.py caught the first time this was tried. Invariance is
// necessary and not sufficient: with the counts held the fast path REUSES the
// mesh across a letter change, and the letters also drive data baked into the
// instance row - the colour, the palette slot, the two-tone flag, `fullOutline`
// for a Richardson strand. An unpinned fast step drew 0.1529% of the frame
// differently from the same frame rebuilt. That data follows the frame now
// (see the piece row's two-tone candidacy in paintgl.js), and the probe reads
// 0.0287% at its worst - but the rule survives the fix: if you make a new
// quantity depend on the letter, it has to ride the per-frame tables, or the
// picture goes stale instead of the mesh going wrong, which is harder to see.
const {
    CO_BOND_MAX, CO_BOND_MIN, NA_PURINES, NUCLEIC_STEP_MAX, NUCLEIC_STEP_MIN,
    SHEET_FLAT_CYCLES, SHEET_PROJECT, SHEET_SMOOTH,
    assignSecondary, assignSecondaryOpen, buildSheetFrames, cellKey,
    dropShortStrands, linksOf, localFrame, predictBackbone,
    predictBaseFrames, ringsOf, smoothNucleicTrace,
} = window.py2dmolCartoonSS({ SS, _DBG, len3 });
const SUB = 6;            // loop samples per residue interval
const NA_SUB = 6;         // nucleic samples (coarser geometry, fatter tube)
// DETAIL (renderer.cartoonDetail, an integer 1-4) is the ONLY thing that
// sets sampling: subdivisions per residue = the per-element ratio above
// scaled by it (a helix, ratio 8, gets exactly Detail subdivisions).
//
// There used to be a second, ADAPTIVE term targeting a fixed on-screen
// chord length, and it usually won: a 30-residue helix on a 900px canvas
// ran at 27 subdivisions per residue while the floor asked for 8. That
// made Detail mostly decorative, made cost depend on canvas size and
// zoom in ways nobody could predict, and was the single largest term in
// the frame (halving sampling halves the frame). Removed: sampling is now
// exactly what the control says, and identical at every canvas size and
// zoom level. Magnified curves facet rather than resample - the
// deliberate "cartoon" look, and what Detail is for.
// 2 is a HARD FLOOR, not a preference. A helix turns ~100 degrees per
// residue, so a single sample per residue cannot represent the coil at
// all (it collapses to a flat zigzag), and with nsub 1 the sign-fold
// cutting loop below - `for k = 1; k < nsub` - never runs, so no piece
// is ever cut where a surface turns over and the depth sort has nothing
// to work with: overlapping faces and dropped outlines. The Detail range
// therefore starts at 2; the range, not the clamp, is what makes every
// step of the control distinct.
const MIN_SUB = 2;
let detailCur = 1;
// SAMPLING IS THE CONTROL, AND NOTHING ELSE. There used to be a second cap
// here, from how big a residue came out on screen: stations closer than a
// few pixels apart are curvature the display cannot show, so subdivision
// was capped by the projected scale. Removed - twice over, and the second
// reason is why it is gone for good:
//
//   * on the GPU the sampling is baked into a MESH, so the cap made the
//     detail of a picture depend on the zoom it was first built at - a
//     ribosome built while small stayed faceted when you zoomed in - and
//     tracking it properly meant rebuilding the mesh (1.1 s) whenever the
//     cap moved. A saving that costs a rebuild is not a saving;
//   * and it made the drawing depend on something invisible in the
//     controls. Detail said 4 and the picture was drawn at 2, with nothing
//     on screen to say why.
//
// Sampling is now exactly what the control asks for, at every canvas size,
// zoom and structure. Large structures cost what they cost; the Detail
// slider is how you buy that back, and it says what it does.
const subFloor = (base) => Math.max(MIN_SUB, Math.round(base * detailCur));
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
const SHADE_DEFAULT = 1;
const FADE_DEFAULT = 0;
let depthFloorCur = 1 - FADE_DEFAULT;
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
const INK_FADE_SCALE = 0.35;
let inkFloorCur = 1 - FADE_DEFAULT * INK_FADE_SCALE;
// The page behind the canvas (renderer.backgroundColor, white or black).
// core/mol.js paints the canvas with it when not transparent; the depth
// blend goes toward it, and the base INK is its opposite - black outlines
// vanish on a black page, so dark mode inks in white. Both are set per
// render from the renderer.
let PAPER = [255, 255, 255];
let INK_BASE = 0;
// Outline drawn under every element, matching py2Dmol's inked aesthetic;
// because it is painted back-to-front under each element's fill it
// doubles as the occlusion cue where elements cross.
let OUTLINE_CSS = 'rgb(0,0,0)';
// Ribbon mode inks each segment with its OWN colour darkened to 70%
// (core/mol.js, gapFillerColor), so outlines follow the colour scheme.
// Cartoon inked everything pure black, which holds the silhouette harder
// where elements cross but makes the two styles look like different
// viewers. renderer.cartoonOutlineTint mixes between them: 0 = black
// (default, the inked aesthetic), 1 = ribbon's 0.7 tint of the element
// colour. Anything between keeps a dark edge that still belongs to its
// element.
const RIBBON_INK_MUL = 0.7;   // matches core/mol.js gapFillerColor
// The drawn weight of an outline, and its floor, both relative to the
// Outline control. Named because the WebGL2 port needs the SAME numbers -
// it had its own 0.8 and 0.2 and drew every line 1.45x heavy.
const INK_W_MUL = 0.55;
const INK_W_MIN = 0.35;
function inkColor(rgb, tint, near) {
    // `near` applies the SAME depth fade the fills get (see shade):
    // without it the outline stayed full-strength black while the fill
    // behind it paled, and a faded structure read as a dark wireframe
    // floating over ghost geometry. Omitting `near` keeps full strength.
    const t = (tint && rgb) ? Math.min(1, Math.max(0, tint)) : 0;
    const f = near === undefined ? 1
        : inkFloorCur + (1 - inkFloorCur) * near;
    if (t === 0 && f >= 1) return OUTLINE_CSS;
    const r = rgb ? rgb.r : 0;
    const g = rgb ? rgb.g : 0;
    const b = rgb ? rgb.b : 0;
    const ch = (v) => Math.round(
        (t === 0 ? INK_BASE : v * RIBBON_INK_MUL * t) * f + PAPER[0] * (1 - f));
    return `rgb(${ch(r)},${ch(g)},${ch(b)})`;
}

// A colour, straight, with no light and no depth blend on it. What an
// annotation wants: the flat stroke a contact used to be drew exactly this.
function rgbCss(c) {
    const q = (v) => Math.max(0, Math.min(255, Math.round(v || 0)));
    return `rgb(${q(c && c.r)},${q(c && c.g)},${q(c && c.b)})`;
}

/**
 * Blend toward the page background; opaque, so overlaps occlude.
 * `lum` (default 1) is a LIGHTING multiplier applied after the paper
 * blend - it darkens toward black (shadow), which is visually distinct
 * from the depth blend toward white.
 */
// NOTE: memoising this was tried and is NOT a win - measured neutral to
// slightly worse (1085 vs 1050 ms at 10000 residues). Computing a key and
// probing a Map costs about what building the string costs, and cel
// shading (which collapses 39k distinct colours to 4.6k) does not change
// that because the repeats are not adjacent in draw order.
function shade(rgb, near, dim, extra, lum) {
    const f = (depthFloorCur + (1 - depthFloorCur) * near) * dim * (extra || 1);
    const q = lum === undefined ? 1 : lum;
    // lum <= 1 multiplies toward black (shadow), exactly as before.
    // lum > 1 is a HIGHLIGHT: blend toward the paper white instead of
    // multiplying. Multiplying past 1 clips channels one at a time, which
    // slews the hue (a saturated blue clips to cyan before it looks lit);
    // blending toward white lifts all three together and keeps the hue.
    const mul = q < 1 ? q : 1;
    const hi = q > 1 ? Math.min(1, q - 1) : 0;
    const ch = (v, paper) => {
        const c = (v * f + paper * (1 - f)) * mul;
        // highlight lifts toward WHITE regardless of the paper: toward
        // a black paper it would darken, inverting its meaning
        return Math.round(hi > 0 ? c + (255 - c) * hi : c);
    };
    return `rgb(${ch(rgb.r, PAPER[0])},`
        + `${ch(rgb.g, PAPER[1])},`
        + `${ch(rgb.b, PAPER[2])})`;
}

// Directional light, VIEW space (+z toward the viewer, y up): from the
// upper left, in front. Ambient floor keeps shadowed faces readable.
const LIGHT = (() => {
    const v = [-0.45, 0.6, 0.75];
    const m = len3(v[0], v[1], v[2]);
    return [v[0] / m, v[1] / m, v[2] / m];
})();
const LIGHT_AMB = 0.72;
const LIGHT_DIFF = 0.28;
// HIGHLIGHT: the diffuse term above tops out at exactly 1.0, so the base
// colour was the ceiling - a face pointing straight at the light got the
// unmodified colour and everything else was darker, which reads muddy.
// This adds a term ABOVE 1 for faces past the knee, which shade() turns
// into a blend toward white. Off when renderer.cartoonHighlight is 0.
const LIGHT_HI = 0.22;    // peak lift above base colour
const HI_KNEE = 0.55;     // n.L below this gets no lift at all
// ... except in Richardson, where the highlight is BROAD. Measured on 1TIM,
// the fraction of each helix carrying any highlight and how much that
// fraction varies between helices:
//     knee 0.55   21% coverage, sd 10.9%, 3 of 49 helices get none
//     knee 0.25   38% coverage, sd  5.8%, none missed
// A tight knee is a specular highlight - it suits the '3d' preset, which is
// pretending to be a rendered solid. Richardson's are pencil, laid down
// broadly along every coil, which is why they read across the whole picture
// rather than picking out the helices that happen to face the light.
// NOTE the light ANGLE is not the lever here, though it looks like it
// should be: a helix spirals through every orientation, so any angle
// catches about the same fraction of each spiral. Measured across 0-60 deg
// off the view axis, coverage stayed ~21% and a head-on light was slightly
// WORSE (9 of 49 helices unhighlighted, against 3 at the current 45 deg).
// The angle moves highlights ALONG a helix; the knee decides how many
// helices have one at all.
const RICH_HI_KNEE = 0.25;
// extra darkening for the concave (inner) side of curved elements -
// "the inside of the helix is darker"
const INNER_SHADE = 0.22;
// ... scaled down on a face that already carries a palette `back` colour.
// The inner shadow and the pale underside hue encode the SAME fact - that
// this face looks into the backbone's concavity - so applying both at full
// strength double-counts it and drives the tan toward mud, losing the
// contrast with the dark outer face that is the whole point of the
// two-tone. Not zero: a little shading still models the ribbon's curl.
const BACK_INNER_SHADE = 0.3;
// Richardson mode LIGHTENS the inner face instead of shadowing it. Her
// paintings light the inside of a helix spiral brighter than the outside -
// a drawing convention, not a light-transport result, which is why it
// belongs to the STYLE and applies whatever palette is loaded.
// Done as a TINT TOWARD WHITE, not as a brightness multiplier. A multiplier
// cannot deliver this: palette hues are already near-saturated in their
// dominant channel (pymol helix red is 224), so scaling up clips at 255 and
// the effect flattens - measured, an 18% lift moved the inner face only
// ~1.8 luminance and tripling it bought ~1.2 more. A tint raises every
// channel toward 255 instead, so it keeps working on saturated colours.
// 0.68 was set against a palette that carried an explicit two-tone helix
// of its own (one of the Richardson pair, both since removed), so that
// every palette would read with the same inner/outer separation. Measured
// inner-minus-outer median luminance on an ideal helix at this value: 58.4
// for that palette's own two-tone, 57.3 pymol, 52.2 jmol. It has to be
// this large because the tint competes with an already-light outer face -
// at 0.40 the others reached only ~30-37, well short of it.
// Helices only: strand concavity sits AT zero about half the time, so
// tinting there would pick a side from sign noise and flicker on rotation.
const RICH_INNER_TINT = 0.68;
// 🔴 ...AND THE SIGN OF THE CONCAVITY HAS TO MEAN SOMETHING BEFORE IT MAY
// DECIDE A COLOUR. The note above says strands are excluded because their
// concavity sits at zero and the side would come from sign noise - and the
// SAME is true of the intervals a helix wins at its ends. `ssCls` gives a
// transition interval to the helix (both painters read `p.ss`), which is
// right for the COLOUR - the ribbon leaving a helix must not wear a stub of
// loop green - and it hands the two-tone rule an interval that is half loop.
// Measured on 6MRR, richardson, ss colouring: the 128 pieces INSIDE the four
// helices carry |kAvg| 0.717 to 0.975, median 0.939, and the 16 transition
// pieces carry 0.012 to 0.666, median 0.22 - and the sign CROSSES ZERO
// inside a single transition interval (58 runs -0.469, -0.187, +0.22, +0.417
// over its four pieces). So the pale face swapped sheets a quarter of the
// way along and the tint landed on the outside of the turn: a pale patch in
// the loop leaving a helix, with a hard step across the ribbon where the
// sign flipped. Reported exactly that way.
// THE RAMP, NOT A THRESHOLD. A cut-off moves the hard step rather than
// removing it; fading the tint out as the curvature stops being decisive
// leaves nothing to step. It is the same shape the inner SHADOW already has
// (`Math.min(1, inner)` in faceLum), which is why the shading was never
// reported: it was proportional all along and only the colour was binary.
// The two ends are set from that measurement - full tint by 0.6, which every
// piece inside a helix clears twice over, and nothing at all below 0.15.
const RICH_TINT_K0 = 0.15;
const RICH_TINT_K1 = 0.6;
// How much of the two-tone this face has earned: 0 where the ribbon is not
// curving enough for "inner" to mean anything, 1 inside a helix.
const richTintAmount = (k) => {
    const a = (Math.abs(k) - RICH_TINT_K0) / (RICH_TINT_K1 - RICH_TINT_K0);
    return a <= 0 ? 0 : (a >= 1 ? 1 : a);
};
const tintWhite = (c, f) => ({
    r: c.r + (255 - c.r) * f,
    g: c.g + (255 - c.g) * f,
    b: c.b + (255 - c.b) * f,
});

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
const HELIX_THETA = (100 * Math.PI) / 180;   // twist per residue, ideal alpha-helix
const HSIN1 = Math.sin(HELIX_THETA);
const HSIN2 = Math.sin(2 * HELIX_THETA);
const HTAN_B = (HELIX_THETA - HSIN1) / (2 * HSIN2 - 4 * HSIN1); // ~ -0.165
const HTAN_A = (1 - 4 * HTAN_B) / 2;                            // ~  0.829
// ONE-SIDED helix-exact stencil for run ends (same circle+rise
// conditions solved with only forward points): T(0) = a1*(p1-p0) +
// a2*(p2-p0) + a3*(p3-p0). The centered stencil clamps its missing
// neighbour at run boundaries, which visibly distorts the terminal
// interval - noticeable once SSE extension made end residues helical.
const HT1_A = 1.82814575;
const HT1_B = -1.2497675;
const HT1_C = 0.55712975;
// ... and the matching one-sided CURVATURE stencil (second derivative:
// axial 0, circular -theta^2), for the side vector at run ends
const HK1_A = -0.39633845;
const HK1_B = 2.14477528;
const HK1_C = -1.29773737;

/**
 * Catmull-Rom point between p1 and p2 (p0, p3 are neighbours).
 * Vec3 in, array out. Used for loops and nucleic tubes.
 */
function catmullV(p0, p1, p2, p3, t, o) {
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    o[0] = h00 * p1.x + h10 * 0.5 * (p2.x - p0.x) + h01 * p2.x + h11 * 0.5 * (p3.x - p1.x);
    o[1] = h00 * p1.y + h10 * 0.5 * (p2.y - p0.y) + h01 * p2.y + h11 * 0.5 * (p3.y - p1.y);
    o[2] = h00 * p1.z + h10 * 0.5 * (p2.z - p0.z) + h01 * p2.z + h11 * 0.5 * (p3.z - p1.z);
}

/**
 * Cubic Hermite point between p1 and p2 with explicit tangents m1, m2
 * (arrays). Vec3 endpoints in, array out.
 */
function hermiteV(p1, p2, m1, m2, t, o) {
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    o[0] = h00 * p1.x + h10 * m1[0] + h01 * p2.x + h11 * m2[0];
    o[1] = h00 * p1.y + h10 * m1[1] + h01 * p2.y + h11 * m2[1];
    o[2] = h00 * p1.z + h10 * m1[2] + h01 * p2.z + h11 * m2[2];
}

// PAPER. One 128px tile of two-octave value noise, cached on the renderer
// and multiplied over the finished frame by the coloured-pencil grain pass.
function paperTile(renderer) {
    if (renderer._pencilTile !== undefined) return renderer._pencilTile;
    if (typeof document === 'undefined') {
        renderer._pencilTile = null;
        return null;
    }
    const TS = 128;
    const tile = document.createElement('canvas');
    tile.width = TS; tile.height = TS;
    const tc = tile.getContext('2d');
    if (tc) {
        // TWO OCTAVES. Paper has a fine tooth AND a coarser
        // unevenness, and a single per-pixel noise gives only the
        // first - it reads as film grain, which stays flat and
        // uniform however strong it is pushed. The low-frequency
        // layer is what makes it look like a sheet of paper: broad
        // patches take slightly more pigment than their neighbours.
        // Wrapped sampling keeps the tile seamless when repeated.
        // Value noise on a wrapping grid, so the tile repeats
        // seamlessly. Grain is built from OCTAVES rather than
        // per-pixel randomness: independent noise at every pixel is
        // film static - it has no scale, so pushing it harder just
        // makes it louder, never more paper-like. Tooth is a
        // clustered thing, a couple of pixels across.
        const lerp = (a, b, t) => a + (b - a) * t;
        const smooth = (t) => t * t * (3 - 2 * t);
        // Seeded locally so the tile stays identical regardless of mount order
        // or external calls to Math.random().
        let rngState = 0x12345678;
        const nextRand = () => {
            rngState = (Math.imul(1664525, rngState) + 1013904223) >>> 0;
            return rngState / 4294967296;
        };
        const mkOctave = (G) => {
            const g = new Float32Array(G * G);
            for (let i = 0; i < G * G; i++) g[i] = nextRand();
            return (x, y) => {
                const gx = (x / TS) * G;
                const gy = (y / TS) * G;
                const x0 = Math.floor(gx);
                const y0 = Math.floor(gy);
                const fx = smooth(gx - x0);
                const fy = smooth(gy - y0);
                const ix = (a, b2) => g[((b2 % G) + G) % G * G
                    + ((a % G) + G) % G];
                return lerp(lerp(ix(x0, y0), ix(x0 + 1, y0), fx),
                    lerp(ix(x0, y0 + 1), ix(x0 + 1, y0 + 1), fx), fy);
            };
        };
        const mottleAt = mkOctave(8);    // broad paper unevenness
        const toothAt = mkOctave(44);    // ~3 px clusters: the tooth
        const gritAt = mkOctave(96);     // just enough bite on top
        const im = tc.createImageData(TS, TS);
        for (let y = 0; y < TS; y++) {
            for (let x = 0; x < TS; x++) {
                const i = y * TS + x;
                const tooth = toothAt(x, y) - 0.5;
                const grit = gritAt(x, y) - 0.5;
                const mott = mottleAt(x, y) - 0.5;
                let v = 232 + tooth * PENCIL_TOOTH
                    + grit * PENCIL_GRIT + mott * PENCIL_MOTTLE;
                v = v < 120 ? 120 : (v > 255 ? 255 : v);
                im.data[i * 4] = v;
                im.data[i * 4 + 1] = v;
                im.data[i * 4 + 2] = v - 3;   // faintly warm
                im.data[i * 4 + 3] = 255;
            }
        }
        tc.putImageData(im, 0, 0);
        renderer._pencilTile = tile;
    } else {
        // cache the failure too, or every frame retries the build
        renderer._pencilTile = null;
    }
    return renderer._pencilTile;
}

/**
 * The rungs of a duplex: one plate per base, cut where it meets the rail.
 *
 * FIVE HUNDRED AND EIGHTY-EIGHT LINES OUT OF render(), which was 6,890 and is
 * the largest single thing in this repo. Base plates are a self-contained
 * question - given the nucleic frames and the smoothed rails, which residues
 * show a plate and what shape is it - and they touch nothing after them:
 * everything they produce goes into `prims` and `renderer._naPick`.
 *
 * It takes a state object rather than twenty-two arguments, the same shape
 * core/mol.js hands _paintTubeSegments. The other five names the range reads -
 * LIGHT, NA_AXIS_WIN, NA_JOINT_CLEAR, NA_PLATE_SEG and subFloor - are declared
 * at this file's own scope and need no passing; free_vars lists them because
 * they are outside the RANGE, not because they are out of reach.
 *
 * @param {object} S - what render() worked out before it got here
 */
function buildBasePlates(S) {
    const { renderer, prims, colors, n, vis,
            project, persp, fl, naPos, naFrames, rbfP,
            pairOf, bbSeg, frameProbe, naHalfT, naSlabHalfT, naWidthA,
            naPlateWA, widthScale, inkKept, selInk, emitSlabInk,
            hasColorOverrides } = S;

// WHICH RESIDUES SHOW A BASE. `cartoonBasePlates` is still the master
// switch (the Python `base_plates` option); on top of it, a selection
// can name the nucleotides whose plates are drawn, the way it names the
// residues whose side chains are.
//
// NULL MEANS ALL, which is the opposite of how side chains read it and
// is deliberate: a duplex has always been drawn with its rungs, so an
// object nobody has touched has to keep them. An EMPTY set means none -
// that is what selecting everything and hiding it gives you, and it has
// to be distinguishable from "never asked".
// ...and per OBJECT: several can be on screen at once, each with its
// own set in its own numbering (see mergedObjectSet in core/mol.js).
const baseSet = renderer.mergedObjectSet
    ? renderer.mergedObjectSet('bases')
    : (renderer.currentObjectName
        && (renderer.objectsData || {})[renderer.currentObjectName]
        && (renderer.objectsData[renderer.currentObjectName].bases instanceof Set)
        ? renderer.objectsData[renderer.currentObjectName].bases : null);
const baseShown = (res) => !baseSet || baseSet.has(res);
if (renderer.cartoonBasePlates !== false) {
    const mid = (i) => {
        // bounds first: pairOf[-1] is undefined, and `undefined < 0` is
        // false, so an unguarded index walks off the ends of rotated[]
        if (i < 0 || i >= n) return null;
        const j = pairOf[i];
        if (j < 0 || j >= n) return null;
        // the SMOOTHED rails, like everything else the plate is built
        // from: this midpoint is what the whole helix axis is fitted
        // through, and an axis fitted to the raw trace tilts every
        // plate on a ribbon drawn through the smoothed one
        const a = naPos[i], b = naPos[j];
        return [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2];
    };
    // ---- ONE AXIS PER PAIR, THEN SMOOTHED ALONG THE STEM ----------
    // The axis is what the whole plate hangs off: the pair plane is
    // normal to it, so an axis that is d degrees wrong tilts the plate
    // by d degrees. It is computed for every pair first and smoothed
    // afterwards, because a pair on its own has only local evidence and
    // that evidence is weakest exactly where it matters most - at the
    // END of a helix, where the fitting window runs off the stem into a
    // loop and the predicted base normals stop being helical. Measured
    // against base planes fitted to the real ring atoms of 3A3A:
    // helix-interior pairs 10.0 deg median, helix-end pairs 18.5 deg,
    // and all three worst plates in the structure were end pairs.
    const rawAxis = (i, j) => {
        // local axis from the neighbouring pairs' midpoints
        // HELIX AXIS by least squares through a window of pair
        // midpoints. Two adjacent midpoints are not enough: a pair's
        // midpoint does NOT lie on the axis (the two C4' atoms sit at
        // different heights and angles, so the midpoint traces a small
        // helix around it), and measured on real duplexes the 2-point
        // direction swings 20-29 deg between neighbouring pairs. Fitting
        // a line averages that orbit out. Against the true base-pair
        // plane from the ring atoms: 2-point ~87 deg wrong, fitted ~20.
        const pts = [];
        for (let d = -NA_AXIS_WIN; d <= NA_AXIS_WIN; d++) {
            const mm = mid(i + d);
            if (mm) pts.push(mm);
        }
        if (pts.length < 2) return null;
        let cx0 = 0, cy0 = 0, cz0 = 0;
        for (const q of pts) { cx0 += q[0]; cy0 += q[1]; cz0 += q[2]; }
        cx0 /= pts.length; cy0 /= pts.length; cz0 /= pts.length;
        // dominant direction by power iteration on the covariance -
        // cheaper than a full SVD and this matrix is 3x3
        let ax = 0, ay = 0, az = 0;
        {
            const seed = mid(i + 1) || mid(i - 1) || pts[pts.length - 1];
            let vx = seed[0] - cx0, vy = seed[1] - cy0, vz = seed[2] - cz0;
            if (len3(vx, vy, vz) < 1e-9) { vx = 1; vy = 0; vz = 0; }
            for (let it = 0; it < 8; it++) {
                let nx2 = 0, ny2 = 0, nz2 = 0;
                for (const q of pts) {
                    const dx2 = q[0] - cx0, dy2 = q[1] - cy0, dz2 = q[2] - cz0;
                    const w2 = dx2 * vx + dy2 * vy + dz2 * vz;
                    nx2 += dx2 * w2; ny2 += dy2 * w2; nz2 += dz2 * w2;
                }
                const nl2 = len3(nx2, ny2, nz2);
                if (nl2 < 1e-12) break;
                vx = nx2 / nl2; vy = ny2 / nl2; vz = nz2 / nl2;
            }
            ax = vx; ay = vy; az = vz;
        }
        if (!Number.isFinite(ax) || len3(ax, ay, az) < 1e-9) return null;
        // Prefer the base-plane normals where the prediction gave us
        // some: the rung then lies in the plane the bases occupy rather
        // than one inferred from a fitted helix axis (~20 deg off).
        if (rbfP) {
            const oi = i * 6, oj = j * 6;
            let px2 = rbfP[oi + 3], py2 = rbfP[oi + 4], pz2 = rbfP[oi + 5];
            const qx = rbfP[oj + 3], qy = rbfP[oj + 4], qz = rbfP[oj + 5];
            if (len3(px2, py2, pz2) > 0.1 && len3(qx, qy, qz) > 0.1) {
                // the two normals are ~antiparallel across a pair; align
                // before averaging or they cancel
                const s2 = (px2 * qx + py2 * qy + pz2 * qz) < 0 ? -1 : 1;
                px2 += s2 * qx; py2 += s2 * qy; pz2 += s2 * qz;
                const pl2 = len3(px2, py2, pz2);
                if (pl2 > 1e-6) { ax = px2 / pl2; ay = py2 / pl2; az = pz2 / pl2; }
            }
        }
        return [ax, ay, az];
    };
    const axRaw = new Map();          // pair leader (lower index) -> axis
    for (let i = 0; i < n; i++) {
        const j = pairOf[i];
        if (j < 0 || j < i) continue;
        if (!vis(i) || !vis(j)) continue;
        const a = rawAxis(i, j);
        if (a) axRaw.set(i, a);
    }
    // Plain average with whichever register neighbours exist - the pair
    // one step along each strand in opposite directions, which is the
    // next pair UP THE SAME STEM. A terminal pair has one neighbour and
    // is pulled halfway toward it; an interior pair has two and barely
    // moves, which is what we want since it was already the reliable
    // case. Weighting the neighbours below 1 recovers less and a second
    // round recovers almost nothing more, so this stays a flat mean over
    // at most three pairs.
    //
    // tests/na_axis.js scores this against the real ring-atom base
    // planes, 98 chains / 4697 pairs:
    //                    median    p90    mean   >30deg
    //   stem ends     18.8->15.6  56->49  25->23  25.8->20.5%
    //   stem interior 12.0->11.3  20->19  13->13   1.3-> 1.7%
    //   all pairs     14.2->13.0  36->32  19->18  13.1->10.8%
    // The ends are where it pays, which is the point. Interior pairs
    // barely move and a few get marginally worse, pulled toward a bad
    // neighbour - worth it for a fifth off the end-pair failures.
    // 3A3A's worst plate, the anticodon stem's closing pair U28-A46,
    // goes 43.9 -> 24.9 deg.
    const axSm = new Map();
    for (const [i, a] of axRaw) {
        const j = pairOf[i];
        let sx = a[0], sy = a[1], sz = a[2];
        for (const d of [-1, 1]) {
            const c = i + d, e = j - d;
            if (c < 0 || c >= n || e < 0 || e >= n) continue;
            if (pairOf[c] !== e) continue;      // not the same stem
            const b = axRaw.get(c < e ? c : e);
            if (!b) continue;
            // an axis has no sign; align before averaging or they cancel
            const sg = (b[0] * a[0] + b[1] * a[1] + b[2] * a[2]) < 0 ? -1 : 1;
            sx += sg * b[0]; sy += sg * b[1]; sz += sg * b[2];
        }
        const sl = len3(sx, sy, sz);
        if (sl > 1e-9) axSm.set(i, [sx / sl, sy / sl, sz / sl]);
    }
    for (let i = 0; i < n; i++) {
        const j = pairOf[i];
        if (j < 0 || j < i) continue;          // emit each pair once
        if (!vis(i) || !vis(j)) continue;
        // A RUNG STARTS AT ITS OWN RAIL. These are the two ends of
        // the pair and everything about the rung is built from them -
        // where it leaves the ribbon, the pair midpoint it runs to,
        // the axis it sits normal to - so reading the RAW trace here
        // while the rails are drawn through the smoothed one starts
        // each rung up to an Angstrom off its ribbon: it begins inside
        // the band and stabs out of the far side, which is what the
        // plates looked like the moment the trace was smoothed.
        const pi = naPos[i], pj = naPos[j];
        let lx = pj.x - pi.x, ly = pj.y - pi.y, lz = pj.z - pi.z;
        const ll = len3(lx, ly, lz);
        if (ll < 1e-3) continue;
        lx /= ll; ly /= ll; lz /= ll;
        const aSm = axSm.get(i);
        if (!aSm) continue;
        let ax = aSm[0], ay = aSm[1], az = aSm[2];
        // perpendicular component only: the pair plane is normal to the axis
        const ad = ax * lx + ay * ly + az * lz;
        ax -= lx * ad; ay -= ly * ad; az -= lz * ad;
        const al = len3(ax, ay, az);
        if (al < 1e-4) continue;
        ax /= al; ay /= al; az /= al;
        if (renderer._naDebug) {
            (renderer._naAxis || (renderer._naAxis = []))
                .push({ i, j, a: [ax, ay, az] });
        }
        // in-plane width axis
        const wx = ay * lz - az * ly;
        const wy = az * lx - ax * lz;
        const wz = ax * ly - ay * lx;
        const hw = (naPlateWA / 2) * widthScale;
        // Bases are ALWAYS a plane. Thickness here was only ever a
        // stroke dilating from the quad's centre-plane, not real
        // geometry, so the join style became the corner shape and it
        // could not shade a face differently from a rim - it rounded off
        // when round-joined and spiked when mitred. A flat plate has
        // none of that. The Thick control still drives the backbone; the
        // rung just has to clear the slab it leaves, hence ribHalfT.
        // (Plain Angstroms, matching halfT(): halfW() is the one scaled
        // by widthScale, and mixing the two is what broke the clearance
        // before.)
        // the rail this rung leaves, so the two match by construction
        const ribHalfT = (naSlabHalfT !== null) ? naSlabHalfT : naHalfT;
        // HALF THE BACKBONE'S THICKNESS. A base is a thinner thing
        // than the strand it hangs off, but it is not a sheet: drawn
        // perfectly flat it vanished to a hairline whenever the duplex
        // turned edge-on and the rungs read as sticks. Following the
        // backbone means the Thick control drives both, and a preset
        // that asks for a flat ribbon still gets flat rungs.
        //
        // Carried in ANGSTROM and dilated at paint time rather than
        // built as a box: stroking the piece's own outline widens it by
        // exactly this much in every direction, which is what thickness
        // looks like edge-on, and six real faces would cost 6x the fills
        // for a difference only visible at grazing.
        const th = ribHalfT / 2;
        const half = ll / 2;
        // SUBDIVIDED along its length. A pair rung is ~14.6 A end to
        // end, so a half-rung spans a good fraction of the duplex; as a
        // single quad with one mean depth it cannot sort correctly
        // against a backbone ribbon that crosses it, and the plate
        // showed through the ribbon. Splitting it lets each piece sort
        // at its own depth - the same reason the ribbon itself is built
        // from per-station strips. Cross edges are inked only at the
        // real ends (capA/capB) so the cuts leave no internal lines.
        // A base plate is a plain RECTANGLE: constant width from the
        // backbone to the centre of the pair. It used to taper into the
        // backbone, which was meant to hide the joint but read as a
        // hexagon rather than a base. Thickness comes from the same
        // Thick control as the ribbon, so plates and backbone are one
        // material rather than two independently-sized things.
        // Built in the BACKBONE's frame, not the pair's. The plate
        // leaves along the ribbon's face normal and is as wide as the
        // ribbon's own side vector, so its base edge lies exactly on a
        // ribbon face - two boxes sharing a face, with no pitch-angle
        // wedge to bury or taper away. Only valid because the face normal
        // is solved to point at the partner; aimed the old way it would
        // have sent rungs out sideways. Which of the slab's two faces
        // that is depends on the sign the run settled on, so mk picks it
        // geometrically rather than assuming t x s - see faceSign.
        // ---- one half-rung, ONE primitive -------------------------
        // Rewritten. Every artifact this went through - dashed edges,
        // outlines going missing, ink drawn over the backbone - traced
        // back to the rung being SPLIT: either into depth-sorted
        // segments (whose strokes overwrite each other's ink, because
        // they paint in depth order rather than in sequence) or into a
        // fill plus a separate outline prim (which anything drawn
        // between them could erase). One primitive has no seam to show
        // and nothing can be inserted inside it, so ink, thickness and
        // fill are guaranteed to stay together.
        //
        // Splitting was only ever there for depth sorting, and it is not
        // needed: a rung runs from its own ribbon's FACE to the centre of
        // the pair, so it never crosses either backbone it connects.
        //
        // Shape is a trapezoid: at the joint it matches the ribbon's own
        // half-width and side vector, so the two line up exactly; by the
        // centre it has become the plate width on the shared pair axis,
        // so the two halves meet. The ~16 deg the helix pitch puts
        // between those frames is spread along the rung instead of
        // landing at either end.
        // `res` is WHOSE HALF THIS IS. Both halves of a pair are built
        // inside the same i/j loop, so using `i` for both made the two
        // indistinguishable downstream: selecting one residue lit the
        // whole rung, right across to its partner's backbone.
        // `slot` is WHICH COLOUR THIS RUNG TOOK - the same index into
        // `colors` its backbone residue took. Without it the GPU port
        // has to bake the colour into the mesh, and a mesh with one
        // baked face in it cannot be repainted from a new palette at
        // all: every colour change on any structure with a base pair
        // in it rebuilt the whole thing. Measured on 4UG0, 21,744 of
        // 167,824 faces were rungs, and a colour change cost 950 ms
        // against 30 ms for the upload it should have been.
        const mk = (base, fr, col, res, slot) => {
            const n0x = fr.t[1] * fr.s[2] - fr.t[2] * fr.s[1];
            const n0y = fr.t[2] * fr.s[0] - fr.t[0] * fr.s[2];
            const n0z = fr.t[0] * fr.s[1] - fr.t[1] * fr.s[0];
            const n0l = len3(n0x, n0y, n0z) || 1;
            // The face sign is not a property of the strand order.
            // Choose the slab face geometrically: a rung must leave
            // through the face that points toward the pair midpoint.
            // A fixed t x s sign selects the outer face on one strand
            // whenever the two antiparallel frames have opposite roll.
            const towardX = midP.x - base.x;
            const towardY = midP.y - base.y;
            const towardZ = midP.z - base.z;
            const faceSign = (n0x * towardX + n0y * towardY + n0z * towardZ) >= 0 ? 1 : -1;
            const faceX = faceSign * n0x / n0l;
            const faceY = faceSign * n0y / n0l;
            const faceZ = faceSign * n0z / n0l;
            // near edge: clear of the ribbon's face. Normally that is
            // just the slab's half-thickness, but at thickness 0 the slab
            // IS a plane and the rung would start exactly on it -
            // coplanar, so which of the two wins at the joint is
            // arbitrary and the rung's ink bled through the backbone.
            // A floor of NA_JOINT_CLEAR keeps them separable in depth.
            const off = Math.max(ribHalfT, NA_JOINT_CLEAR);
            const ncx = base.x + faceX * off;
            const ncy = base.y + faceY * off;
            const ncz = base.z + faceZ * off;
            const nearHW = naWidthA * widthScale;
            // far edge: the SHARED pair axis, taken with the same sign
            // for both halves. Flipping it per half - to agree with that
            // half's own side vector - let the two halves end up with
            // opposite far edges, so their corners crossed and the quads
            // did not line up at the centre. The near edge is symmetric
            // about the rung, so flipping THAT instead costs nothing.
            const vx2 = wx, vy2 = wy, vz2 = wz;
            let ux = fr.s[0], uy = fr.s[1], uz = fr.s[2];
            if (ux * vx2 + uy * vy2 + uz * vz2 < 0) { ux = -ux; uy = -uy; uz = -uz; }
            if (renderer._naDebug) {
                // the rung's TWIST is exactly the angle its width axis
                // turns through, joint to centre
                const c = Math.max(-1, Math.min(1,
                    ux * vx2 + uy * vy2 + uz * vz2));
                (renderer._naTwist || (renderer._naTwist = []))
                    .push(Math.acos(c) * 180 / Math.PI);
            }
            // SUBDIVIDED, for DEPTH. As one quad a rung carries a single
            // sort key across ~7 A, so it cannot order correctly against
            // everything it overlaps and rungs crossed each other wrongly.
            // Pieces sort individually. (It also tracks the ~50 deg twist
            // instead of flattening it.)
            // The seams this used to leave are handled where the pieces
            // are drawn - see the hairline stroke in the plate branch.
            // A RUNG IS A SLAB, SO IT IS BUILT AS ONE. It used to be a
            // flat quad with its thickness faked at paint time by
            // dilating the outline, which cannot be right in principle:
            // a stroke grows a shape in every direction, and a slab has
            // thickness in exactly one. That showed as the rung spilling
            // past the backbone at its joint and as its long edge
            // breaking into dashes where the pieces met.
            //
            // Now it produces the same four corner curves the ribbon
            // does and goes through the same painter and the same
            // silhouette (emitSlabInk), which is what the ligand boxes
            // taught: build the solid and let the existing machinery
            // draw it, rather than faking the look of one.
            //
            // Its geometry is SIMPLER than a ribbon interval's - the
            // centre line is straight, so there is no curve to evaluate
            // and the concavity term oK is 0 throughout.
            const nseg = subFloor(NA_PLATE_SEG);
            const Lp = []; const Lm = []; const Rp = []; const Rm = [];
            const oN = []; const oB = []; const oT = []; const oK = [];
            const oLb = []; const oLn = []; const oLt = [];
            // 🔴 THE RUNG'S OWN FRAME, so a base plate can live in a station
            // table like any other slab. It could not before: this emitter is
            // not evalSlab - a rung's centre line is straight, so it never went
            // through the Hermite path that carries the frame probe - and
            // paintgl's stationMeshOf skips a rib prim with no ub/wa/tv/half.
            // On a tRNA that is 84 of 237 prims, all of them plates, and they
            // fall into the tail the fast path draws from the BUILD frame. So
            // the backbone animated and the base pairs stood still.
            //
            // ...AND ITS OWN CENTRE LINE WITH IT. A backbone piece finds its
            // midpoints in the renderer's _ribbonTrace, indexed by gs0; a rung
            // is not on that curve and has no entry there, so it carries its
            // own. Same space as the frames below - stationMeshOf un-rotates
            // both, which is exactly what _storeRibbonTrace does to the trace.
            const mUb = []; const mWa = []; const mTv = [];
            const mHalf = []; const mMid = [];
            // the rung runs straight from the backbone face to the pair
            // centre, so its tangent is constant
            let ttx = midP.x - ncx; let tty = midP.y - ncy;
            let ttz = midP.z - ncz;
            const ttm = len3(ttx, tty, ttz) || 1;
            ttx /= ttm; tty /= ttm; ttz /= ttm;
            let zSum = 0; let okRung = true;
            for (let k = 0; k <= nseg && okRung; k++) {
                const u = k / nseg;
                const cx2 = ncx + (midP.x - ncx) * u;
                const cy2 = ncy + (midP.y - ncy) * u;
                const cz2 = ncz + (midP.z - ncz) * u;
                // Width axis turns from the backbone's own side vector
                // to the shared pair axis. BOTH ENDS ARE FIXED: the side
                // vector is what makes the base edge line up with the
                // ribbon's own cross-section rather than merely lie in
                // its plane (projecting the pair axis into that plane
                // keeps it flush but turns it WITHIN the face, which
                // misaligns the joint), and the pair axis is what makes
                // the two halves meet.
                //
                // What is free is the RATE. The two strands' side
                // vectors genuinely differ - the rails wind at ~59 deg
                // to the helix axis, so neither their tangents nor
                // their sides are antiparallel - and the turn each half
                // makes on its way in is 46 deg at the median. Blending
                // linearly is still most of the way through that
                // halfway along, so the two halves of a pair meet the
                // eye visibly rotated against each other. Easing puts
                // the turn where the rung is buried against the
                // backbone and leaves the visible plate flat, with
                // u = 0 and u = 1 both untouched.
                //
                // SLERP, not lerp: a straight blend of two unit vectors
                // is not a rotation, it slows in the middle and dips
                // toward the origin, which the renormalise then turns
                // into an uneven turn rate along the rung. ux is
                // sign-matched to vx2 just above, so the arc is always
                // the short one and never approaches the 180 deg
                // degenerate case.
                const fB = 1 - (1 - u) * (1 - u) * (1 - u);
                let cd = Math.max(-1, Math.min(1,
                    ux * vx2 + uy * vy2 + uz * vz2));
                const ca = Math.acos(cd);
                const cs = Math.sin(ca);
                let cw0 = 1 - fB; let cw1 = fB;
                if (cs > 1e-6) {
                    cw0 = Math.sin((1 - fB) * ca) / cs;
                    cw1 = Math.sin(fB * ca) / cs;
                }
                let wax = cw0 * ux + cw1 * vx2;
                let way = cw0 * uy + cw1 * vy2;
                let waz = cw0 * uz + cw1 * vz2;
                const wam = len3(wax, way, waz) || 1;
                wax /= wam; way /= wam; waz /= wam;
                // face normal: across both the length and the width
                let fnx = tty * waz - ttz * way;
                let fny = ttz * wax - ttx * waz;
                let fnz = ttx * way - tty * wax;
                const fnm = len3(fnx, fny, fnz) || 1;
                fnx /= fnm; fny /= fnm; fnz /= fnm;
                const hwU = nearHW + (hw - nearHW) * u;
                // THE END THAT MEETS THE BACKBONE IS CUT IN ITS FACE.
                // A rung leaves the ribbon at an angle - measured, its
                // own thickness axis sits ~62 deg from the ribbon's face
                // normal - so a square end cut carries one corner DOWN
                // into the slab and lifts the opposite one OUT of it. At
                // thickness 0 the end is a line lying in the face and
                // the joint is exact, which is why it only shows once
                // the rung is given depth: the error is the thickness
                // offset's component along the face normal.
                //
                // So at the joint the thickness offset is taken IN THE
                // FACE PLANE - the same oblique cut a mitred ligand
                // junction uses, for the same reason. Only the first
                // station: everywhere else the section stays square to
                // the rung.
                let ofx = fnx; let ofy = fny; let ofz = fnz;
                if (k === 0) {
                    const fd2 = ofx * (n0x / n0l) + ofy * (n0y / n0l)
                        + ofz * (n0z / n0l);
                    ofx -= (n0x / n0l) * fd2;
                    ofy -= (n0y / n0l) * fd2;
                    ofz -= (n0z / n0l) * fd2;
                }
                const P = (sw, sf) => project(
                    cx2 + wax * hwU * sw + ofx * th * sf,
                    cy2 + way * hwU * sw + ofy * th * sf,
                    cz2 + waz * hwU * sw + ofz * th * sf);
                const lp = P(1, 1); const lm = P(1, -1);
                const rp = P(-1, 1); const rm = P(-1, -1);
                if (!lp || !lm || !rp || !rm) { okRung = false; break; }
                Lp.push(lp); Lm.push(lm); Rp.push(rp); Rm.push(rm);
                // facing terms, in the same order evalSlab returns them
                let vx3 = 0; let vy3 = 0; let vz3 = 1;
                if (persp) {
                    vx3 = -cx2; vy3 = -cy2; vz3 = fl - cz2;
                    const vm = len3(vx3, vy3, vz3) || 1;
                    vx3 /= vm; vy3 /= vm; vz3 /= vm;
                }
                oN.push(wax * vx3 + way * vy3 + waz * vz3);
                oB.push(fnx * vx3 + fny * vy3 + fnz * vz3);
                oT.push(ttx * vx3 + tty * vy3 + ttz * vz3);
                oK.push(0);          // a straight rung has no concavity
                oLb.push(fnx * LIGHT[0] + fny * LIGHT[1] + fnz * LIGHT[2]);
                oLn.push(wax * LIGHT[0] + way * LIGHT[1] + waz * LIGHT[2]);
                oLt.push(ttx * LIGHT[0] + tty * LIGHT[1] + ttz * LIGHT[2]);
                if (frameProbe) {
                    // 🔴 THE OFFSET DIRECTION, NOT THE FACE NORMAL, and its
                    // length folded into the half-thickness. A station is
                    //     corner = mid +- wa * halfW +- ub * halfT
                    // with ub a UNIT vector, and the corners above are built
                    // from `of` - which is fn everywhere except the first
                    // station, where the joint with the backbone takes the
                    // thickness offset in the face plane and `of` comes out
                    // SHORTER than unit. Emitting fn there would square up an
                    // end that is deliberately oblique; normalising `of` and
                    // scaling halfT by what was removed reproduces `of * th`
                    // exactly, at every station.
                    const ofm = len3(ofx, ofy, ofz);
                    const ok2 = ofm > 1e-9;
                    mUb.push(ok2 ? [ofx / ofm, ofy / ofm, ofz / ofm]
                        : [fnx, fny, fnz]);
                    mHalf.push([hwU, th * (ok2 ? ofm : 1), 0]);
                    mWa.push([wax, way, waz]);
                    mTv.push([ttx, tty, ttz]);
                    mMid.push([cx2, cy2, cz2]);
                }
                zSum += (lp[2] + lm[2] + rp[2] + rm[2]) / 4;
            }
            if (!okRung || Lp.length < 2) return;
            // FILL IN PIECES, INK IN ONE RUN - the ribbon's own split.
            // A rung spans ~7 A, so a single prim carries one sort key
            // across the whole of it and cannot order against everything
            // it crosses; that is why this was subdivided in the first
            // place. But the OUTLINE must not be cut with it: an ink run
            // per piece is what left the long edge dashed, each piece's
            // fill painting over the previous piece's edge. So the fills
            // are sliced per station and the silhouette is emitted once,
            // over every station at once.
            for (let s = 0; s + 1 < Lp.length; s++) {
                const zPiece = (Lp[s][2] + Lm[s][2] + Rp[s][2] + Rm[s][2]
                    + Lp[s + 1][2] + Lm[s + 1][2] + Rp[s + 1][2]
                    + Rm[s + 1][2]) / 8;
                prims.push({
                    kind: 'rib',
                    ss: 'C',

                    // it IS a rib, and is drawn as one; the flag is only
                    // so a rung can be told from a backbone downstream
                    naRung: true,
                    // colour is the base's own, already chosen
                    co: true,
                    arrow: false,
                    Lp: Lp.slice(s, s + 2), Lm: Lm.slice(s, s + 2),
                    Rp: Rp.slice(s, s + 2), Rm: Rm.slice(s, s + 2),
                    oN: oN.slice(s, s + 2), oB: oB.slice(s, s + 2),
                    oT: oT.slice(s, s + 2), oK: oK.slice(s, s + 2),
                    oLb: oLb.slice(s, s + 2), oLn: oLn.slice(s, s + 2),
                    oLt: oLt.slice(s, s + 2),
                    // the frame, when it was asked for - the four arrays a
                    // station table needs, plus this rung's own midpoints
                    ub: frameProbe ? mUb.slice(s, s + 2) : undefined,
                    wa: frameProbe ? mWa.slice(s, s + 2) : undefined,
                    tv: frameProbe ? mTv.slice(s, s + 2) : undefined,
                    half: frameProbe ? mHalf.slice(s, s + 2) : undefined,
                    mid: frameProbe ? mMid.slice(s, s + 2) : undefined,
                    z: zPiece,
                    zShade: zPiece,
                    c: col,
                    // the near end is buried in the backbone slab and the
                    // far end meets its partner's rung exactly, so
                    // neither is a boundary wanting a cross-section
                    capStart: false,
                    capEnd: false,
                    // THE RESIDUE THIS RUNG BELONGS TO, stated rather
                    // than inferred. gs0 carries a sub-station offset so
                    // the pencil can vary along the rung, and a consumer
                    // that rounds it to get a residue lands on the NEXT
                    // one for every slice past the midpoint.
                    resId: res,
                    // ...and the palette slot, on the same terms the
                    // backbone states it (see the rib prim): only when
                    // the colour really did come from the palette, or a
                    // lookup would repaint it with something else. A
                    // rung is never protein, so the ss-mode half of
                    // that test cannot apply to it.
                    ci: frameProbe ? slot : undefined,
                    ciPalette: frameProbe ? !hasColorOverrides : undefined,
                    gs0: res + s / Math.max(1, nseg),
                    gsStep: 1 / Math.max(1, nseg),
                });
            }
            // the boundary of the top face, at EVERY station rather than
            // just the four extreme corners. A rung that twists on its
            // way out - which is most of them in a folded RNA - projects
            // to a shape the corner quad gets wrong, and where the twist
            // passes edge-on the corner quad self-intersects into a
            // bowtie, so the point-in-polygon test reports the middle of
            // the plate as outside it. Walking the rails costs a handful
            // of points and is exact for what is painted.
            const pickPoly = [];
            for (let s = 0; s < Lp.length; s++) {
                pickPoly.push([Lp[s][0], Lp[s][1]]);
            }
            for (let s = Rp.length - 1; s >= 0; s--) {
                pickPoly.push([Rp[s][0], Rp[s][1]]);
            }
            renderer._naPick.push({
                res,
                z: zSum / Lp.length,
                poly: pickPoly,
            });
            if (inkKept) {
                // THE LOOP RULE, so the rung carries no INNER line.
                // The hull test finds every silhouette corner, and on a
                // section with real depth the interior crease - where
                // the broad face turns into the thin edge - runs a hair
                // inside that silhouette and is picked up with it, which
                // draws as a second line down the rung rather than as
                // structure. Keeping only the corners extreme ACROSS the
                // rung leaves the outline exact and lets shading carry
                // the crease, which is what loops and strands already do
                // (see the same flag at the ribbon's own call).
                emitSlabInk(Lp, Lm, Rp, Rm, oN, oB, oK, col,
                    !!(selInk && selInk.has(res)), res, true, false);
            }
        };
        const fi = naFrames[i], fj = naFrames[j];
        if (!fi || !fj) continue;
        const reach = (fr, from2, to2) => {
            // how far the midpoint lies along this residue's face normal
            const n0 = [fr.t[1] * fr.s[2] - fr.t[2] * fr.s[1],
                fr.t[2] * fr.s[0] - fr.t[0] * fr.s[2],
                fr.t[0] * fr.s[1] - fr.t[1] * fr.s[0]];
            const l0 = len3(n0[0], n0[1], n0[2]) || 1;
            return ((to2.x - from2.x) * n0[0] + (to2.y - from2.y) * n0[1]
                + (to2.z - from2.z) * n0[2]) / l0;
        };
        const midP = { x: (pi.x + pj.x) / 2, y: (pi.y + pj.y) / 2,
            z: (pi.z + pj.z) / 2 };
        const ci = colors[bbSeg[i] >= 0 ? bbSeg[i] : bbSeg[i - 1]];
        const cj = colors[bbSeg[j] >= 0 ? bbSeg[j] : bbSeg[j - 1]];
        // each half spans its own backbone to the centre of the pair,
        // so the two colours meet in the middle of one continuous rung
        // start at the ribbon SURFACE (half its thickness out along the
        // face normal), run to the centre of the pair
        // Both halves on the SHARED pair axis, so they are collinear by
        // construction. Building each in its own backbone frame instead
        // gave a perfect joint but left the two halves 16 deg apart at
        // the middle - measured - and a rung that does not meet its
        // partner stops reading as a base pair.
        // each half is gated on ITS OWN residue: hiding one base of a
        // pair leaves the other's half rung standing, which is what
        // "show the bases I selected" has to mean when a selection
        // covers one strand of a duplex
        const si = bbSeg[i] >= 0 ? bbSeg[i] : bbSeg[i - 1];
        const sj = bbSeg[j] >= 0 ? bbSeg[j] : bbSeg[j - 1];
        if (ci && baseShown(i)) mk(pi, fi, ci, i, si);
        if (cj && baseShown(j)) mk(pj, fj, cj, j, sj);
    }
}

// ---- OFFSCREEN REDIRECT FOR THE PENCIL PASS ------------------------
// Grain has to apply to the structure and not the paper, and the only
// thing that distinguishes them is COVERAGE. On the real canvas there
// is none to read: viewer-mol fills it opaque white, so every pixel has
// full alpha. The first version recovered coverage by comparing pixels
// against the background colour, which meant a getImageData +
// putImageData round trip every frame - measured 26 ms on a 518 px
// canvas, about half the frame, and bounding the region did not help
// because the structure fills most of the view.
//
// Drawing into a TRANSPARENT offscreen canvas instead gives coverage
// for free as alpha, and the whole effect becomes GPU compositing:
//   grain tile -> masked by the structure's alpha (destination-in)
//              -> multiplied onto the structure (multiply)
//              -> blitted onto the real canvas
// Multiply with a transparent source leaves the destination untouched,
}

/**
 * Bonds joined into runs, and the joints where runs meet.
 *
 * A side chain is drawn as few long boxes rather than many short ones: a run
 * of collinear bonds with the same width and colour becomes one primitive,
 * and where runs meet, a mitre or a collar closes the corner.
 *
 * A THOUSAND AND SEVENTY-EIGHT LINES OUT OF render(). It was already a bare
 * `{ ... }` block - the author scoped it by hand so its locals could not leak
 * - which is the same judgement this makes one level further out, and is why
 * nothing needed untangling: free_vars found twenty names crossing the
 * boundary and three of those are this file's own constants.
 *
 * @param {object} S - what render() built before the sticks were joined
 */

const _NA_BASE_CODE_FAST = {
    A: 1, DA: 1, RA: 1,
    U: 2, T: 2, DU: 2, DT: 2, RU: 2, RT: 2,
    G: 3, DG: 3, RG: 3,
    C: 4, DC: 4, RC: 4,
    PSU: 2, H2U: 2, '4SU': 2, '5MU': 2, UR3: 2, '2MU': 2, OMU: 2,
    '5MC': 4, OMC: 4, '4OC': 4, '5IC': 4, '5MB': 4,
    '1MA': 1, '2MA': 1, '6MA': 1, MIA: 1,
    '2MG': 3, M2G: 3, '7MG': 3, OMG: 3, '1MG': 3, YYG: 3, YG: 3,
};

function _rdBaseCode(nm) {
    if (!nm) return 0;
    const fc = _NA_BASE_CODE_FAST[nm];
    if (fc !== undefined) return fc;
    const s = String(nm).trim().toUpperCase();
    const fc2 = _NA_BASE_CODE_FAST[s];
    if (fc2 !== undefined) return fc2;
    if (s.length === 1) return 0;
    if (s.length === 2 && (s[0] === 'D' || s[0] === 'R')) {
        return _NA_BASE_CODE_FAST[s[1]] || 0;
    }
    return 0;
}

function _rdIsPurine(naNames, i) {
    const nm = naNames[i];
    if (!nm) return false;
    if (NA_PURINES[nm] === 1) return true;
    const c = _NA_BASE_CODE_FAST[nm];
    if (c === 2 || c === 4) return false;
    return NA_PURINES[String(nm).trim().toUpperCase()] === 1;
}

function _rdPredictPairs(coords, n, positionTypes, naNames, runs, hasNA, forcedPairs, pairOf, isNucleotide, isPurine, isDna) {
    if (forcedPairs) {
        for (const k of Object.keys(forcedPairs)) {
            const i = Number(k);
            const j = Number(forcedPairs[k]);
            if (i >= 0 && i < n && j >= 0 && j < n && i !== j) {
                pairOf[i] = j;
                pairOf[j] = i;
            }
        }
        return;
    }
    if (!hasNA) return;
    const bf = predictBaseFrames(coords, n, isNucleotide, isPurine, isDna);
    const runOf = new Int32Array(n).fill(-1);
    const idx = [];
    for (let r = 0; r < runs.length; r++) {
        const rp = runs[r];
        const lo = rp[0], hi = rp[1];
        if (positionTypes[lo] === 'P') continue;
        for (let i = lo; i <= hi; i++) { runOf[i] = r; idx.push(i); }
    }
    const idxLen = idx.length;
    if (idxLen <= 1) return;

    const baseArr = new Uint8Array(n);
    let mnx = Infinity, mny = Infinity, mnz = Infinity;
    let mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
    for (let k = 0; k < idxLen; k++) {
        const i = idx[k];
        baseArr[i] = _rdBaseCode(naNames[i]);
        const c = coords[i];
        if (c.x < mnx) mnx = c.x; if (c.x > mxx) mxx = c.x;
        if (c.y < mny) mny = c.y; if (c.y > mxy) mxy = c.y;
        if (c.z < mnz) mnz = c.z; if (c.z > mxz) mxz = c.z;
    }

    const CELLA = NA_PAIR_MAX;
    const invC = 1 / CELLA;
    const nx = Math.max(1, Math.floor((mxx - mnx) * invC) + 1);
    const ny = Math.max(1, Math.floor((mxy - mny) * invC) + 1);
    const nz = Math.max(1, Math.floor((mxz - mnz) * invC) + 1);
    const nCell = nx * ny * nz;
    const useFlat = nCell <= 262144;
    let counts = null, items = null, bins = null;
    let bxArr = null, byArr = null, bzArr = null;
    const bxOff = Math.floor(mnx * invC), byOff = Math.floor(mny * invC), bzOff = Math.floor(mnz * invC);
    if (useFlat) {
        counts = new Int32Array(nCell + 1);
        bxArr = new Int32Array(idxLen);
        byArr = new Int32Array(idxLen);
        bzArr = new Int32Array(idxLen);
        const nx1 = nx - 1, ny1 = ny - 1, nz1 = nz - 1;
        for (let k = 0; k < idxLen; k++) {
            const c = coords[idx[k]];
            let ix = Math.floor(c.x * invC) - bxOff; if (ix < 0) ix = 0; else if (ix > nx1) ix = nx1;
            let iy = Math.floor(c.y * invC) - byOff; if (iy < 0) iy = 0; else if (iy > ny1) iy = ny1;
            let iz = Math.floor(c.z * invC) - bzOff; if (iz < 0) iz = 0; else if (iz > nz1) iz = nz1;
            bxArr[k] = ix; byArr[k] = iy; bzArr[k] = iz;
            counts[ix + nx * (iy + ny * iz) + 1]++;
        }
        for (let c = 0; c < nCell; c++) counts[c + 1] += counts[c];
        const fill = counts.slice(0, nCell);
        items = new Int32Array(idxLen);
        for (let k = 0; k < idxLen; k++) {
            const i = idx[k];
            const cid = bxArr[k] + nx * (byArr[k] + ny * bzArr[k]);
            items[fill[cid]++] = i;
        }
    } else {
        bins = new Map();
        for (let k = 0; k < idxLen; k++) {
            const i = idx[k];
            const c = coords[i];
            const key = cellKey(Math.floor(c.x * invC), Math.floor(c.y * invC), Math.floor(c.z * invC));
            let arr = bins.get(key);
            if (!arr) { arr = []; bins.set(key, arr); }
            arr.push(i);
        }
    }

    const minD2 = NA_PAIR_MIN * NA_PAIR_MIN;
    const maxD2 = NA_PAIR_MAX * NA_PAIR_MAX;
    const maxSep2 = NA_BASE_SEP_MAX * NA_BASE_SEP_MAX;
    const cand = new Map();
    const wob = new Set();
    for (let k = 0; k < idxLen; k++) {
        const i = idx[k];
        const bi = baseArr[i];
        if (!bi) continue;
        const ci = coords[i];
        const cix = ci.x, ciy = ci.y, ciz = ci.z;
        const bx = useFlat ? bxArr[k] : Math.floor(cix * invC);
        const by = useFlat ? byArr[k] : Math.floor(ciy * invC);
        const bz = useFlat ? bzArr[k] : Math.floor(ciz * invC);
        const oi = i * 6;
        const haveI = bf && (bf[oi] || bf[oi + 1] || bf[oi + 2]);
        const bfxI = cix + (bf ? bf[oi] : 0), bfyI = ciy + (bf ? bf[oi + 1] : 0), bfzI = ciz + (bf ? bf[oi + 2] : 0);
        for (let dx = -1; dx <= 1; dx++) {
            const cx = bx + dx;
            if (useFlat && (cx < 0 || cx >= nx)) continue;
            for (let dy = -1; dy <= 1; dy++) {
                const cy = by + dy;
                if (useFlat && (cy < 0 || cy >= ny)) continue;
                for (let dz = -1; dz <= 1; dz++) {
                    const cz = bz + dz;
                    if (useFlat && (cz < 0 || cz >= nz)) continue;
                    let from = 0, to = 0, arr = null;
                    if (useFlat) {
                        const cid = cx + nx * (cy + ny * cz);
                        from = counts[cid];
                        to = counts[cid + 1];
                        if (from >= to) continue;
                    } else {
                        arr = bins.get(cellKey(cx, cy, cz));
                        if (!arr) continue;
                        to = arr.length;
                    }
                    for (let q = from; q < to; q++) {
                        const j = useFlat ? items[q] : arr[q];
                        if (j <= i) continue;
                        if (runOf[i] === runOf[j] && j - i <= NA_PAIR_SEQ_GAP) continue;
                        const bj = baseArr[j];
                        if (!bj) continue;
                        const isComp = (bi === 1 && bj === 2) || (bi === 2 && bj === 1)
                            || (bi === 3 && bj === 4) || (bi === 4 && bj === 3);
                        const isWob = !isComp && ((bi === 3 && bj === 2) || (bi === 2 && bj === 3));
                        if (!isComp && !isWob) continue;
                        const cj = coords[j];
                        const cjx = cj.x, cjy = cj.y, cjz = cj.z;
                        const ddx = cjx - cix, ddy = cjy - ciy, ddz = cjz - ciz;
                        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
                        if (d2 < minD2 || d2 > maxD2) continue;
                        const d = Math.sqrt(d2);
                        const score = Math.abs(d - NA_PAIR_IDEAL);
                        const oj = j * 6;
                        const haveJ = bf && (bf[oj] || bf[oj + 1] || bf[oj + 2]);
                        if (haveI && haveJ) {
                            const sx = bfxI - (cjx + bf[oj]);
                            const sy = bfyI - (cjy + bf[oj + 1]);
                            const sz = bfzI - (cjz + bf[oj + 2]);
                            const sep2 = sx * sx + sy * sy + sz * sz;
                            if (sep2 > 1e-12) {
                                const cop = Math.abs(bf[oi + 3] * bf[oj + 3] + bf[oi + 4] * bf[oj + 4] + bf[oi + 5] * bf[oj + 5]);
                                if (sep2 > maxSep2 || cop < NA_COPLANAR_MIN) continue;
                            }
                        }
                        const key = i * n + j;
                        cand.set(key, score);
                        if (isWob) wob.add(key);
                    }
                }
            }
        }
    }

    const candN = cand.size;
    const scVal = new Float64Array(candN);
    const scI = new Int32Array(candN);
    const scJ = new Int32Array(candN);
    const scOrd = new Int32Array(candN);
    let scN = 0;
    for (const [k, s] of cand) {
        const i = Math.floor(k / n);
        const j = k % n;
        let runLen = 1;
        let a2 = i + 1, b2 = j - 1;
        while (a2 >= 0 && b2 >= 0 && a2 < n && b2 < n) {
            const pk = a2 < b2 ? a2 * n + b2 : b2 * n + a2;
            if (!cand.has(pk)) break;
            runLen += wob.has(pk) ? NA_WOBBLE_RUN_W : 1;
            a2++; b2--;
        }
        a2 = i - 1; b2 = j + 1;
        while (a2 >= 0 && b2 >= 0 && a2 < n && b2 < n) {
            const pk = a2 < b2 ? a2 * n + b2 : b2 * n + a2;
            if (!cand.has(pk)) break;
            runLen += wob.has(pk) ? NA_WOBBLE_RUN_W : 1;
            a2--; b2++;
        }
        if (runLen < 2 || wob.has(k)) continue;
        scVal[scN] = s - NA_RUN_W * runLen;
        scI[scN] = i;
        scJ[scN] = j;
        scOrd[scN] = scN;
        scN++;
    }
    const subOrd = scOrd.subarray(0, scN);
    subOrd.sort((a, b) => scVal[a] - scVal[b]);
    for (let si = 0; si < scN; si++) {
        const oi = subOrd[si];
        const i = scI[oi], j = scJ[oi];
        if (pairOf[i] >= 0 || pairOf[j] >= 0) continue;
        pairOf[i] = j; pairOf[j] = i;
    }

    const addC = [];
    const addD = [];
    for (let round = 0; round < NA_GROW_ROUNDS; round++) {
        addC.length = 0;
        addD.length = 0;
        for (let a = 0; a < n; a++) {
            const b = pairOf[a];
            if (b < 0 || b < a) continue;
            const xa = coords[a], yb = coords[b];
            const m0x = (xa.x + yb.x) * 0.5, m0y = (xa.y + yb.y) * 0.5, m0z = (xa.z + yb.z) * 0.5;
            for (let dir = 0; dir < 2; dir++) {
                const da = dir === 0 ? 1 : -1;
                const db = -da;
                const c = a + da, d = b + db;
                if (c < 0 || d < 0 || c >= n || d >= n) continue;
                if (pairOf[c] >= 0 || pairOf[d] >= 0) continue;
                if (runOf[c] < 0 || runOf[d] < 0) continue;
                if (runOf[c] === runOf[d] && Math.abs(d - c) <= NA_PAIR_SEQ_GAP) continue;
                const bc = baseArr[c], bd = baseArr[d];
                if (!bc || !bd) continue;
                const okPair = (bc === 1 && bd === 2) || (bc === 2 && bd === 1)
                    || (bc === 3 && bd === 4) || (bc === 4 && bd === 3)
                    || (bc === 3 && bd === 2) || (bc === 2 && bd === 3);
                if (!okPair) continue;
                const cc = coords[c], cd = coords[d];
                const dist = len3(cd.x - cc.x, cd.y - cc.y, cd.z - cc.z);
                if (dist < NA_PAIR_MIN || dist > NA_PAIR_MAX) continue;
                const m1x = (cc.x + cd.x) * 0.5, m1y = (cc.y + cd.y) * 0.5, m1z = (cc.z + cd.z) * 0.5;
                const vx = m1x - m0x, vy = m1y - m0y, vz = m1z - m0z;
                const step = len3(vx, vy, vz);
                if (step < NA_RISE_MIN || step > NA_RISE_MAX) continue;
                const pPrev = pairOf[a - da];
                if (pPrev >= 0) {
                    const xp = coords[a - da], yp = coords[pPrev];
                    const mpx = (xp.x + yp.x) * 0.5, mpy = (xp.y + yp.y) * 0.5, mpz = (xp.z + yp.z) * 0.5;
                    let ax = m0x - mpx, ay = m0y - mpy, az = m0z - mpz;
                    const al = len3(ax, ay, az);
                    if (al > 1e-6) {
                        ax /= al; ay /= al; az /= al;
                        const dot = vx * ax + vy * ay + vz * az;
                        const off = len3(vx - ax * dot, vy - ay * dot, vz - az * dot);
                        if (off > NA_AXIS_OFF) continue;
                    }
                }
                addC.push(c); addD.push(d);
            }
        }
        if (!addC.length) break;
        for (let k = 0; k < addC.length; k++) {
            const c = addC[k], d = addD[k];
            if (pairOf[c] >= 0 || pairOf[d] >= 0) continue;
            pairOf[c] = d; pairOf[d] = c;
        }
    }
}

function _rdMapSheetSides(sheetLocal, rotated, n, sec, ringWrap) {
    if (!sheetLocal) return null;
    const sheetSides = new Array(n).fill(null);
    const fr = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const atRot = (k) => rotated[k];
    for (let i = 0; i < n; i++) {
        const o = i * 3;
        const lx = sheetLocal[o], ly = sheetLocal[o + 1], lz = sheetLocal[o + 2];
        if (!lx && !ly && !lz) continue;
        if (!localFrame(atRot, n, i, fr, ringWrap ? ringWrap[i] : null)) continue;
        const x = fr[0] * lx + fr[3] * ly + fr[6] * lz;
        const y = fr[1] * lx + fr[4] * ly + fr[7] * lz;
        const z = fr[2] * lx + fr[5] * ly + fr[8] * lz;
        const l = len3(x, y, z);
        if (l > 1e-9) sheetSides[i] = [x / l, y / l, z / l];
    }
    for (let i = 0; i < n; i++) {
        if (sheetSides[i] || sec[i] !== 'E') continue;
        const wf = ringWrap ? ringWrap[i] : null;
        let src = null;
        for (let dirPass = 0; dirPass < 2 && !src; dirPass++) {
            const dir = dirPass === 0 ? -1 : 1;
            let j = i;
            for (let d = 0; d < 6 && !src; d++) {
                const k = wf ? wf(j + dir) : j + dir;
                if (k < 0 || k >= n || sec[k] !== 'E') break;
                j = k;
                if (sheetSides[j]) src = sheetSides[j];
            }
        }
        if (!src) continue;
        const a = rotated[wf ? wf(i - 1) : (i > 0 ? i - 1 : 0)];
        const b = rotated[wf ? wf(i + 1) : (i + 1 < n ? i + 1 : n - 1)];
        let tx = b.x - a.x, ty = b.y - a.y, tz = b.z - a.z;
        const tl = len3(tx, ty, tz);
        if (tl < 1e-9) continue;
        tx /= tl; ty /= tl; tz /= tl;
        const dp = src[0] * tx + src[1] * ty + src[2] * tz;
        const ox = src[0] - dp * tx, oy = src[1] - dp * ty, oz = src[2] - dp * tz;
        const ol = len3(ox, oy, oz);
        if (ol > 1e-9) sheetSides[i] = [ox / ol, oy / ol, oz / ol];
    }
    return sheetSides;
}

function _rdProjectSheets(sheet, sheetProject, basePos, rotated, n, ringWrap) {
    if (!sheet || !(sheetProject > 0.001)) return basePos;
    const out = new Array(n);
    const fr3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const atRot = (k) => rotated[k];
    for (let i = 0; i < n; i++) {
        const p = rotated[i];
        if (!sheet.onSheet[i] || !localFrame(atRot, n, i, fr3, ringWrap ? ringWrap[i] : null)) {
            out[i] = p;
            continue;
        }
        const o = i * 3;
        const lx = sheet.flatLocal[o] * sheetProject;
        const ly = sheet.flatLocal[o + 1] * sheetProject;
        const lz = sheet.flatLocal[o + 2] * sheetProject;
        out[i] = {
            x: p.x + fr3[0] * lx + fr3[3] * ly + fr3[6] * lz,
            y: p.y + fr3[1] * lx + fr3[4] * ly + fr3[7] * lz,
            z: p.z + fr3[2] * lx + fr3[5] * ly + fr3[8] * lz,
        };
    }
    return out;
}

function _rdFlattenSheets(sheetFlat, sec, basePos, rotated, n, positionTypes, runs, runClose) {
    if (!(sheetFlat > 0.001) || !sec) return basePos;
    let hasE = false;
    for (let i = 0; i < n; i++) {
        if (sec[i] === 'E' && (!positionTypes || positionTypes[i] === 'P')) { hasE = true; break; }
    }
    if (!hasE) return basePos;
    const runHi = new Int32Array(n).fill(-1);
    for (let r = 0; r < runs.length; r++) {
        const rp = runs[r];
        for (let i = rp[0]; i <= rp[1] && i < n; i++) runHi[i] = rp[1];
    }
    const posArr = basePos.slice();
    const onRing = new Int32Array(n).fill(-1);
    for (let r = 0; r < runs.length; r++) {
        if (runClose[r] < 0) continue;
        for (let i = runs[r][0]; i <= runs[r][1] && i < n; i++) onRing[i] = r;
    }
    const doneE = new Uint8Array(n);
    const idxs = [];
    for (let a = 0; a < n; a++) {
        if (doneE[a] || (positionTypes && positionTypes[a] !== 'P') || sec[a] !== 'E') continue;
        let st = a;
        for (;;) {
            const rr = onRing[st];
            const q = (rr >= 0 && st === runs[rr][0]) ? runs[rr][1] : st - 1;
            if (q < 0 || q === a) break;
            if ((positionTypes && positionTypes[q] !== 'P') || sec[q] !== 'E' || runHi[q] !== runHi[st]) break;
            st = q;
        }
        idxs.length = 0;
        idxs.push(st);
        doneE[st] = 1;
        for (;;) {
            const prev = idxs[idxs.length - 1];
            const rr = onRing[prev];
            const q = (rr >= 0 && prev === runs[rr][1]) ? runs[rr][0] : (prev + 1 < n ? prev + 1 : -1);
            if (q < 0 || q === st) break;
            if ((positionTypes && positionTypes[q] !== 'P') || sec[q] !== 'E' || runHi[q] !== runHi[st]) break;
            idxs.push(q);
            doneE[q] = 1;
        }
        const b = idxs[idxs.length - 1];
        if (idxs.length >= 3) {
            const len = idxs.length;
            const pvE = new Float64Array(len * 3);
            for (let q = 0; q < len; q++) {
                const j = idxs[q], k = q * 3, rv = rotated[j];
                pvE[k] = rv.x; pvE[k + 1] = rv.y; pvE[k + 2] = rv.z;
            }
            const tmpE = new Float64Array(len * 3);
            for (let c2 = 0; c2 < SHEET_FLAT_CYCLES; c2++) {
                for (let q = 1; q + 1 < len; q++) {
                    const k = q * 3;
                    tmpE[k] = (pvE[k - 3] + pvE[k] + pvE[k + 3]) / 3;
                    tmpE[k + 1] = (pvE[k - 2] + pvE[k + 1] + pvE[k + 4]) / 3;
                    tmpE[k + 2] = (pvE[k - 1] + pvE[k + 2] + pvE[k + 5]) / 3;
                }
                for (let q = 1; q + 1 < len; q++) {
                    const k = q * 3;
                    pvE[k] = tmpE[k]; pvE[k + 1] = tmpE[k + 1]; pvE[k + 2] = tmpE[k + 2];
                }
            }
            const w = Math.min(1, sheetFlat);
            for (let q = 1; q < len - 1; q++) {
                const j = idxs[q], k = q * 3;
                const v = rotated[j], p = posArr[j];
                posArr[j] = {
                    x: p.x + (pvE[k] - v.x) * w,
                    y: p.y + (pvE[k + 1] - v.y) * w,
                    z: p.z + (pvE[k + 2] - v.z) * w,
                };
            }
        }
        if (b > a) a = b;
    }
    return posArr;
}

// ------------------------------------------------------------------------
// Main entry, called by Pseudo3DRenderer._renderToContext when
// style === 'cartoon'. `colors` is the per-segment color array the main
// pipeline already computed (respects the full 5-level color hierarchy).
// ------------------------------------------------------------------------
function _rdPaceAnim(anim, rotated, n) {
    const sm = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
        let sx = 0, sy = 0, sz = 0, cnt = 0;
        for (let j = i - PACE_SMOOTH; j <= i + PACE_SMOOTH; j++) {
            const q = rotated[j < 0 ? 0 : (j >= n ? n - 1 : j)];
            if (!q) continue;
            sx += q.x; sy += q.y; sz += q.z; cnt++;
        }
        if (!cnt) cnt = 1;
        sm[i * 3] = sx / cnt; sm[i * 3 + 1] = sy / cnt; sm[i * 3 + 2] = sz / cnt;
    }
    const cum = new Float64Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
        let ang = 0;
        if (i > 0 && i + 1 < n) {
            const ux = sm[i * 3] - sm[(i - 1) * 3];
            const uy = sm[i * 3 + 1] - sm[(i - 1) * 3 + 1];
            const uz = sm[i * 3 + 2] - sm[(i - 1) * 3 + 2];
            const vx = sm[(i + 1) * 3] - sm[i * 3];
            const vy = sm[(i + 1) * 3 + 1] - sm[i * 3 + 1];
            const vz = sm[(i + 1) * 3 + 2] - sm[i * 3 + 2];
            const lu = Math.sqrt(ux * ux + uy * uy + uz * uz);
            const lv = Math.sqrt(vx * vx + vy * vy + vz * vz);
            if (lu > 0.05 && lv > 0.05 && lu < PACE_BREAK_A && lv < PACE_BREAK_A) {
                const d = (ux * vx + uy * vy + uz * vz) / (lu * lv);
                ang = Math.acos(Math.max(-1, Math.min(1, d)));
            }
        }
        acc += PACE_FLOOR + PACE_CURVE * (ang / Math.PI);
        cum[i] = acc;
    }
    const paceU = (f) => {
        if (!(f > 0)) return 0;
        if (f >= 1 || acc <= 0 || n < 2) return 1;
        const want = f * acc;
        let lo = 0, hi = n - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (cum[mid] < want) lo = mid + 1; else hi = mid;
        }
        const prev = lo > 0 ? cum[lo - 1] : 0;
        const frac = cum[lo] > prev ? (want - prev) / (cum[lo] - prev) : 0;
        return Math.min(1, (lo + frac) / (n - 1));
    };
    return { sketch: paceU(anim.sketch), wash: paceU(anim.wash) };
}

const _hx = new Float64Array(8);
const _hy = new Float64Array(8);
const _idx8 = [0, 1, 2, 3, 4, 5, 6, 7];
const _hull = [];
const _v0 = new Float64Array(4);
const _v1 = new Float64Array(4);

function _rdEmitSlabInk(inkCurves, pxScale, Lp, Lm, Rp, Rm, oN, oB, oK, col, selFlag, gs0In, outerOnly, isBackbone) {
    const nsF = Lp.length;
    const curves = [Lp, Lm, Rp, Rm];
    const visC = [[], [], [], []];
    const hx = _hx, hy = _hy;
    const TOL2 = (1.5 * pxScale) * (1.5 * pxScale);
    for (let s = 0; s + 1 < nsF; s++) {
        for (let c = 0; c < 4; c++) {
            hx[c * 2] = curves[c][s][0];
            hy[c * 2] = curves[c][s][1];
            hx[c * 2 + 1] = curves[c][s + 1][0];
            hy[c * 2 + 1] = curves[c][s + 1][1];
            visC[c].push(false);
        }
        const idx = _idx8;
        for (let i = 1; i < 8; i++) {
            const key = idx[i], kx = hx[key], ky = hy[key];
            let j = i - 1;
            while (j >= 0) {
                const ik = idx[j], dx = hx[ik] - kx;
                if (dx > 0 || (dx === 0 && hy[ik] > ky)) { idx[j + 1] = ik; j--; }
                else break;
            }
            idx[j + 1] = key;
        }
        const hull = _hull;
        hull.length = 0;
        for (let ii = 0; ii < 8; ii++) {
            const iP = idx[ii];
            while (hull.length >= 2) {
                const a = hull[hull.length - 2], b = hull[hull.length - 1];
                if ((hx[b] - hx[a]) * (hy[iP] - hy[a]) - (hy[b] - hy[a]) * (hx[iP] - hx[a]) <= 0) hull.pop();
                else break;
            }
            hull.push(iP);
        }
        const lower = hull.length + 1;
        for (let k = 6; k >= 0; k--) {
            const iP = idx[k];
            while (hull.length >= lower) {
                const a = hull[hull.length - 2], b = hull[hull.length - 1];
                if ((hx[b] - hx[a]) * (hy[iP] - hy[a]) - (hy[b] - hy[a]) * (hx[iP] - hx[a]) <= 0) hull.pop();
                else break;
            }
            hull.push(iP);
        }
        hull.pop();
        const hLen = hull.length;
        for (let c8 = 0; c8 < 8; c8++) {
            let on = false;
            for (let h = 0; h < hLen && !on; h++) {
                const a = hull[h];
                if (a === c8) { on = true; break; }
                const b = hull[(h + 1) % hLen];
                const abx = hx[b] - hx[a], aby = hy[b] - hy[a];
                const L2 = abx * abx + aby * aby;
                let t = L2 > 1e-9 ? ((hx[c8] - hx[a]) * abx + (hy[c8] - hy[a]) * aby) / L2 : 0;
                if (t < 0) t = 0; else if (t > 1) t = 1;
                const ex = hx[a] + t * abx - hx[c8], ey = hy[a] + t * aby - hy[c8];
                if (ex * ex + ey * ey <= TOL2) on = true;
            }
            if (on) visC[c8 >> 1][s] = true;
        }
        const nMid = (oN[s] + oN[s + 1]) / 2;
        const bMid2 = (oB[s] + oB[s + 1]) / 2;
        const kMid = (oK[s] + oK[s + 1]) / 2;
        const CE = 0.25;
        const topOuter = bMid2 > CE && kMid <= 0.15;
        const botOuter = bMid2 < -CE && kMid >= -0.15;
        if (nMid > CE || topOuter) visC[0][s] = true;
        if (nMid > CE || botOuter) visC[1][s] = true;
        if (nMid < -CE || topOuter) visC[2][s] = true;
        if (nMid < -CE || botOuter) visC[3][s] = true;
        if (outerOnly) {
            let mx0 = 0, my0 = 0, mx1 = 0, my1 = 0;
            for (let c = 0; c < 4; c++) {
                mx0 += curves[c][s][0]; my0 += curves[c][s][1];
                mx1 += curves[c][s + 1][0]; my1 += curves[c][s + 1][1];
            }
            const perpX = (my0 - my1) / 4, perpY = (mx1 - mx0) / 4;
            if (perpX * perpX + perpY * perpY > 1e-4) {
                const v0 = _v0, v1 = _v1;
                let hi0 = -Infinity, lo0 = Infinity, hi1 = -Infinity, lo1 = Infinity;
                for (let c = 0; c < 4; c++) {
                    const a = curves[c][s][0] * perpX + curves[c][s][1] * perpY;
                    const b = curves[c][s + 1][0] * perpX + curves[c][s + 1][1] * perpY;
                    v0[c] = a; v1[c] = b;
                    if (a > hi0) hi0 = a; if (a < lo0) lo0 = a;
                    if (b > hi1) hi1 = b; if (b < lo1) lo1 = b;
                }
                for (let c = 0; c < 4; c++) {
                    if (!(v0[c] >= hi0 || v1[c] >= hi1 || v0[c] <= lo0 || v1[c] <= lo1)) visC[c][s] = false;
                }
            }
        }
    }
    for (let c = 0; c < 4; c++) {
        let any = false;
        for (let s = 0; s < visC[c].length; s++) if (visC[c][s]) { any = true; break; }
        if (any) {
            inkCurves.push({
                id: inkCurves.length,
                pts: curves[c],
                vis: visC[c],
                sel: selFlag,
                gs0: gs0In,
                gsStep: 1 / Math.max(1, nsF - 1),
                bb: isBackbone ? 1 : 0,
                c: col,
            });
        }
    }
}

function _rdOneSided(naPos, j, dir) {
    const p0 = naPos[j], pa = naPos[j + dir], pb = naPos[j + 2 * dir], pc = naPos[j + 3 * dir];
    const dpx0 = pa.x - p0.x, dpx1 = pb.x - p0.x, dpx2 = pc.x - p0.x;
    const dpy0 = pa.y - p0.y, dpy1 = pb.y - p0.y, dpy2 = pc.y - p0.y;
    const dpz0 = pa.z - p0.z, dpz1 = pb.z - p0.z, dpz2 = pc.z - p0.z;
    const tx = dir * (HT1_A * dpx0 + HT1_B * dpx1 + HT1_C * dpx2);
    const ty = dir * (HT1_A * dpy0 + HT1_B * dpy1 + HT1_C * dpy2);
    const tz = dir * (HT1_A * dpz0 + HT1_B * dpz1 + HT1_C * dpz2);
    const kx = HK1_A * dpx0 + HK1_B * dpx1 + HK1_C * dpx2;
    const ky = HK1_A * dpy0 + HK1_B * dpy1 + HK1_C * dpy2;
    const kz = HK1_A * dpz0 + HK1_B * dpz1 + HK1_C * dpz2;
    const sx = ty * kz - tz * ky;
    const sy = tz * kx - tx * kz;
    const sz = tx * ky - ty * kx;
    const m = Math.sqrt(sx * sx + sy * sy + sz * sz);
    if (m < 1e-9) return null;
    return [sx / m, sy / m, sz / m];
}

function _rdSideOf(naPos, i, lo, hi, cyc) {
    if (!cyc && i - 1 < lo && i + 3 <= hi) return _rdOneSided(naPos, i, 1);
    if (!cyc && i + 1 > hi && i - 3 >= lo) return _rdOneSided(naPos, i, -1);
    const a = naPos[i - 1 < lo ? (cyc ? hi : lo) : i - 1];
    const b = naPos[i];
    const c = naPos[i + 1 > hi ? (cyc ? lo : hi) : i + 1];
    const tx = c.x - a.x, ty = c.y - a.y, tz = c.z - a.z;
    const kx = a.x + c.x - 2 * b.x, ky = a.y + c.y - 2 * b.y, kz = a.z + c.z - 2 * b.z;
    const sx = ty * kz - tz * ky;
    const sy = tz * kx - tx * kz;
    const sz = tx * ky - ty * kx;
    const m = Math.sqrt(sx * sx + sy * sy + sz * sz);
    if (m < 1e-9) return null;
    return [sx / m, sy / m, sz / m];
}

function render(renderer, ctx, displayWidth, displayHeight, colors) {
    const _t0 = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
    const rotated = renderer.rotatedCoords;   // Vec3, rotated + centered, Angstroms
    const n = renderer.coords.length;
    const segments = renderer.segmentIndices;
    const vs = renderer.viewerState;
    const object = renderer.objectsData[renderer.currentObjectName];
    const positionTypes = renderer.positionTypes;

    // --- projection: identical to the ribbon path so zoom/ortho match ---
    // ...including the extent of what is DRAWN rather than of the current
    // object, which with several merged is a fraction of the picture.
    // 🔴 THE RENDERER'S, NOT A THIRD COPY OF IT. This computed
    // `min(w, h) * 0.9 / (2 * extent)` - the same extent on BOTH axes - which
    // is the isotropic fit `extentAspect` exists to replace, and it is the
    // path the cartoon actually draws through. So the aspect was measured by
    // parts/orient.js, stored on the viewer state, read by _viewportScale, and
    // then not used by the style that runs: 1UBQ was fitted into a square of
    // side min(520, 360) and drew across 251 of its 520 pixels. Reported as
    // Orient zooming out too much, and it is 1.44x on that canvas.
    //
    // CLAUDE.md already carried "there were two places computing the view
    // scale"; this was the third, and the one that mattered.
    const scale = renderer._viewportScale(displayWidth, displayHeight, object);
    const centerX = displayWidth / 2;
    const centerY = displayHeight / 2;
    // the scale this style actually drew at, so a pan drag can convert
    // screen pixels into Angstroms (see the pan handler in core/mol.js)
    renderer._viewScale = scale;
    // Emit each ribbon station's frame in MODEL space alongside the
    // projected corners. For consumers that keep the geometry and re-use it
    // at other views; see evalSlab for why a projected drawing is not
    // enough to recover it. Declared HERE, with the other render-scope
    // switches, because evalSlab reads it far above where the shading
    // parameters are set up.
    const frameProbe = !!renderer._frameProbe;
    const persp = (typeof vs.ortho === 'number') ? vs.ortho < 1 : false;
    const fl = vs.focalLength;
    const widthScale = (renderer.lineWidth || 3.0) / 3.0;
    const baseLineWidthPixels = (renderer.lineWidth || 3.0) * scale;

    // Returns [screenX, screenY, z, perspectiveFactor] or null if behind camera.
    const project = (x, y, z) => {
        if (persp) {
            const dz = fl - z;
            if (dz <= 0.1) return null;
            const pe = fl / dz;
            return [centerX + x * scale * pe, centerY - y * scale * pe, z, pe];
        }
        return [centerX + x * scale, centerY - y * scale, z, 1];
    };

    const mask = renderer.visiblePositions;
    const vis = (i) => !mask || mask.has(i);

    // --- partition segments: backbone (drawn as cartoon) vs everything else ---
    // A backbone segment is a consecutive-index polymer segment; explicit
    // bonds, cyclic closures, ligand bonds, contacts and lone-position dots
    // all stay generic and depth-sort against the cartoon.
    const bbSeg = new Int32Array(n).fill(-1);  // residue i -> segment index for (i, i+1)
    const genericSegs = [];
    // HEAD-TO-TAIL CLOSURE (cyclic peptides). core/mol.js emits a bond
    // between a chain's first and last polymer residue when they sit within
    // the chainbreak cutoff. It is a real peptide bond, but it is not
    // index-adjacent, so it used to fail the backbone test here and fall
    // through to the generic primitives - the cartoon drew a tube stub
    // across the seam while the ribbon terminated at both ends, and a
    // cyclic peptide read as a linear one with a stick glued on. Held aside
    // and matched against the runs below; a non-adjacent bond that does not
    // close a run exactly (a user-defined bond, say) goes back to generic.
    const closureCand = [];
    for (let s = 0; s < segments.length; s++) {
        const seg = segments[s];
        const isPoly = (seg.type === 'P' || seg.type === 'D' || seg.type === 'R')
            && seg.contactIdx1 === undefined;
        if (isPoly && seg.idx2 === seg.idx1 + 1) bbSeg[seg.idx1] = s;
        else if (isPoly && seg.idx2 > seg.idx1 + 1) closureCand.push(s);
        else genericSegs.push(s);
    }

    // EXPORT PIXEL SCALE. Most sizes here are Angstroms through `scale`, so
    // they follow the output resolution by themselves. A few are pixels by
    // definition - line widths the user set in pixels, and tolerances that
    // ask "do these project to the same spot on screen" - and those have to
    // be multiplied to keep their SCREEN meaning when a 300 dpi export
    // renders the same view three times larger. Without it an export comes
    // out with hairline outlines over a full-size structure.
    const pxScale = renderer._exportPxScale || 1;
    // Outline width follows the outline control, matching the ribbon
    // style: black ink under/between the fills. Declared before the
    // geometry loop because ribbon ink prims are emitted DURING
    // construction (sorted at their own depth).
    // No lower clamp beyond zero-means-off: the control is a width in
    // pixels and fractional widths are meaningful - canvas draws a
    // sub-pixel stroke as a lighter line, which is exactly what a finer
    // outline should look like. A floor of 1 here (with the ink floor
    // below) made the whole bottom half of the slider draw identically,
    // so the outline appeared to stop thinning and then snap off at 0.
    // THE OUTLINE SCALES WITH ZOOM, like everything else in the drawing.
    // The ribbon's own width is baseLineWidthPixels = lineWidth * scale, and
    // `scale` carries vs.zoom - so zooming out shrank the ribbon while the
    // outline stayed a fixed pixel width, and the ink took over the drawing
    // until a zoomed-out structure read as a mass of black. Anchored at
    // zoom 1, which is the fit-to-view scale, so the default look is
    // unchanged and only zooming away from it moves the weight.
    //
    // Clamped, and ASYMMETRICALLY, because the two failure modes are not
    // the same size. Zoomed out, a fixed-width outline swamps a shrinking
    // ribbon and the drawing turns into a mass of ink - that is the fault
    // being fixed, so real thinning is allowed, down to about a third.
    // Zoomed in, a fixed outline is merely a little fine, and following the
    // ribbon all the way up turns a drawn LINE into a band: 3 px would
    // reach 7.5 at 2.5x. So growth stops at 1.5x.
    //
    // KEPT, deliberately, when the thickness fade below was removed. They
    // look like the same thing and are not: this keeps the outline in
    // PROPORTION to a ribbon that is itself shrinking, so the drawing holds
    // its balance. The thickness fade changed the ribbon's actual geometry
    // - the same setting drew a solid slab or a flat strip depending on how
    // big the file was - which is a different fault.
    const zoomW = Math.max(0.35, Math.min(1.5,
        (renderer.viewerState && renderer.viewerState.zoom) || 1));
    // Ink the ring where a side chain meets the backbone? No, by default -
    // see scBase in the stick builder for why.
    const baseInk = renderer.cartoonBaseInk === true;
    const outlineW = renderer.outlineMode !== 'none'
        ? (renderer.relativeOutlineWidth === 0
            ? 0 : (renderer.relativeOutlineWidth || 3) * pxScale * zoomW)
        : 0;
    // HAND-DRAWN BUILD-UP. Null on every normal render, so all of this
    // costs one property read. When the drawing animation is running
    // (animateDrawing, core/mol.js) it carries how far each MEDIUM has
    // got, as a position along the chain in 0..1, plus how strongly to
    // paint it. Three layers in the order an illustrator works: graphite
    // under-drawing, colour wash over it, ink line last.
    // Chain position rather than depth or screen position is what makes it
    // read as drawing rather than as a wipe: the hand follows the molecule.
    let anim = renderer._drawAnim || null;
    if (anim) anim = _rdPaceAnim(anim, rotated, n);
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
    const chainU = (g) => (g.gs0 === undefined
        ? 1 : Math.min(1, g.gs0 / Math.max(1, n - 1)));
    // Pencil state. anim.sketch is where the drawing hand has got to.
    const sketching = !!(anim && anim.sketch > 0);
    const sketchMax = sketching ? anim.sketch : 0;
    const sketchSegs = [];   // x1,y1,x2,y2,u,curveId,station per segment
    // Deterministic wobble, keyed to WHERE ON THE MOLECULE a point is
    // rather than to time. A hand is unsteady, but it is unsteady in one
    // fixed way per drawing - jitter reseeded per frame is a boiling
    // outline, which reads as video noise rather than as pencil.
    const wobble = (a, b) => {
        const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
        return h - Math.floor(h) - 0.5;
    };
    // The ink pass strokes at a fraction of the outline width - the band
    // under the fills carries the weight, the ink only has to close it.
    // The floor exists so a hairline cannot vanish entirely; it is far
    // below any useful setting and, being a floor on a fraction, it never
    // makes a line thicker than the outline the user asked for.
    const gestureInk = renderer.cartoonGestureInk;
    const INK_GESTURE_MS = (typeof gestureInk === 'number') ? gestureInk : 25;
    // how far back under the budget the cost has to fall before the outline
    // comes back - see the hysteresis note at dropInk
    const INK_RESTORE_FRAC = 0.7;
    // inked frames needed before the degrade may fire at all
    const INK_MIN_SAMPLES = 3;
    // What a full frame costs relative to a bare one, until this structure
    // has been measured both ways. Measured at 900px: 1TIM 1.6x, 3A3A 2.3x,
    // 1BNA 2.6x. Guessing here only costs a frame - if the guess is low the
    // outline comes back, gets measured, and goes off again with the real
    // number; if it is high the outline stays off one gesture longer.
    const INK_COST_RATIO_DEFAULT = 2.0;
    const gesturing = !!(renderer.isDragging || renderer.isZooming);
    // the pencil is TRACED from the ink pass, so a sketch must keep it
    // HYSTERESIS. A structure whose cost sits near the budget would
    // otherwise flip between drags - outline on, outline off, outline on -
    // which reads as the viewer being unreliable rather than as it adapting.
    // Once dropped, the outline stays dropped until the cost falls clearly
    // back under; once kept, it is kept until the cost clearly exceeds.
    // Kept on its OWN field rather than reusing _inkSkipped: viewer-mol
    // clears that one on every settle, which would reset the hysteresis
    // between gestures - exactly where the flip-flop is visible.
    // WHAT A FULL-QUALITY FRAME WOULD COST RIGHT NOW. While the outline is
    // off there is no inked frame to measure, so it is estimated from the
    // bare frame that IS being measured every frame, times what the ink is
    // known to cost on this structure. That is what lets the outline come
    // back mid-gesture once the machine has warmed up, instead of the
    // decision standing on a measurement taken before it was made.
    let inkCost = renderer._lastInkedMs || 0;
    if (renderer._inkDegraded && renderer._lastBareMs !== undefined) {
        inkCost = renderer._lastBareMs
            * (renderer._inkRatio || INK_COST_RATIO_DEFAULT);
    }
    // ENOUGH SAMPLES TO HAVE AN OPINION. With one sample the "minimum of
    // five" is that one sample, and the first inked frame of a drag is a
    // warm-up: on 1TIM it costs 34 ms where every frame after it costs 11.
    // Degrading on it latched the outline off for the whole gesture, and
    // nothing could correct it - while the ink is off, no new sample is
    // taken. Waiting for three lets the warm-up be outvoted, and a
    // structure that really is slow simply degrades three frames later.
    const inkSamples = renderer._inkedMs ? renderer._inkedMs.length : 0;
    const dropInk = gesturing && !anim && gestureInk !== false
        && inkSamples >= INK_MIN_SAMPLES
        && (renderer._inkDegraded
            ? inkCost > INK_GESTURE_MS * INK_RESTORE_FRAC
            : inkCost > INK_GESTURE_MS);
    if (gesturing) renderer._inkDegraded = dropInk;
    // read by core/mol.js, which re-renders once the gesture settles -
    // otherwise the last degraded frame is what stays on screen
    renderer._inkSkipped = dropInk;
    const inkW = Math.max(INK_W_MIN * pxScale, outlineW * INK_W_MUL);
    // NO INK ANYWHERE WHILE A DRAWING IS UP, OR WHILE A GESTURE HAS DROPPED
    // IT. Switching the ink PASS off is not enough: ink is also laid down in
    // the paint loop, as the rim across the end of an element, the outline
    // under a tube or a ligand bond, and the long edges of a base plate.
    // Those kept drawing through the watercolour - most visibly as a dark
    // line across the tip of every strand, which is where a cap rim is.
    //
    // The gesture degrade had exactly the same hole, and in the same places:
    // a strand's C-terminal arrow and every nucleic base plate kept their
    // outlines through a rotation while the ribbon around them lost theirs,
    // so the drawing came apart into outlined and un-outlined halves rather
    // than simply going quieter. dropInk is decided above this line for that
    // reason.
    //
    // Selection ink is not ink in this sense and is exempt from the drawing
    // case: it is an indicator and has to stay legible.
    const paintInkW = (anim || dropInk) ? 0 : outlineW;
    // SELECTION INK. The selected residues are outlined using the ink pass
    // itself rather than a separate overlay: the silhouette machinery
    // already knows the exact contour of every element, so re-colouring its
    // curves gives an outline that hugs the ribbon for free, in the right
    // depth order, and in SVG export too.
    // Width is a CONSTANT, not the style's outline width: this is a UI
    // indicator, so at outline 0 it must still appear and at a heavy setting
    // it must not swamp the structure it points at.
    // NO IN-GEOMETRY SELECTION INK. The selection used to be inked into the
    // prims and depth-sorted with them, so a selected residue on the far
    // side of the molecule was covered by everything in front of it -
    // exactly the case you need it for. It is painted as a translucent band
    // over the finished frame instead: see _paintSelectionHalo in
    // core/mol.js, which the draw calls once this returns.
    //
    // Kept as a null rather than torn out: the `sel` flag it sets threads
    // through the prim builders, the merge test and both paint passes, and
    // this is the hottest code in the renderer. One switch, dead by
    // construction, until the ink path is removed in its own change.
    const selInk = null;
    const SELECTION_INK_CSS = 'rgb(255, 190, 0)';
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
    const SELECTION_INK_WIDTH = 2.5 * pxScale * zoomW;
    // ... which also means the ink pass has to RUN when the outline is off
    // but something is selected.
    // The pencil is traced from the ink pass's own visibility (see the
    // sketch collection there), so that pass has to RUN while a drawing is
    // being sketched even if the style has no outline at all.
    // DROP THE OUTLINE WHILE A GESTURE IS IN FLIGHT, on big structures.
    // Measured with the ink pass on and off, interleaved, minimum of 9:
    //   1k residues 20.8 -> 7.4 ms, 3k 32.3 -> 14.8, 8k 96.4 -> 41.9,
    //   20k 253.7 -> 109.5. The outline is 55-64% of the frame throughout,
    //   so this is a 2.2-2.8x speedup and nothing else comes close.
    //
    // This was deliberately REMOVED once before, because switching quality
    // mid-drag changes the drawing and snaps back when you stop, which
    // reads as the render breaking rather than adapting. That objection is
    // real and the threshold is the answer to it: below it nothing changes,
    // and it is set where the frame is already past ~2x the 60fps budget -
    // at which point the drag is visibly stuttering anyway, and a stable
    // drawing nobody can turn smoothly is the worse trade.
    //
    // THE TRIGGER IS THE MEASURED COST, not the size of the structure. A
    // segment count is a bad proxy for it: 5H0R draws 1736 segments in
    // 40 ms while 4HHB draws 738 in 15 ms, so any count that catches the
    // first also catches structures that never needed help. Cost also
    // accounts for canvas size, detail and the machine, none of which a
    // count knows about.
    //
    // renderer.cartoonGestureInk = false turns the degrade off; a NUMBER
    // sets the budget in milliseconds.
    const inkWanted = (outlineW || !!selInk || !!anim) && !dropInk;
    renderer._inkRan = inkWanted;
    // Edge candidates for the ink pass (hull silhouette + crease edges)
    const inkCurves = [];
// THE SILHOUETTE OF A SLAB STRIP, as ink prims. Lifted out of the ribbon
// interval so the nucleic RUNGS can use it too: a rung is the same shape - a
// slab swept along a path - and hand-rolling a second outline for it is what
// left the base edges dashed, every subdivision cut being a place for the
// line to break. It needs only the four corner curves and the facing terms,
// so anything that can build those gets the ribbon's own outline.
// `outerOnly` picks the extreme-corner rule (corners extreme across the
// chain) over the hull rule. A rung passes TRUE - see its call site: a base plate
// carries no inner line either.
//
// IT IS NOT ONLY LOOPS ANY MORE. The rule was written for them - a square
// loop's crease runs a hair inside the silhouette and reads as a doubled
// line rather than as structure - but the same is true of every ribbon
// outside richardson. Richardson is the style whose slabs are meant to read
// as solids, and it is the only one the WebGL2 port inks creases for
// (fullOutline = rich && ss === 'E'); the other presets keep their
// interiors clean. Passing `squareLoop || !rich` here is what makes the two
// renderers agree about that.
const emitSlabInk = (Lp, Lm, Rp, Rm, oN, oB, oK, col, selFlag, gs0In, outerOnly, isBackbone) =>
    _rdEmitSlabInk(inkCurves, pxScale, Lp, Lm, Rp, Rm, oN, oB, oK, col, selFlag, gs0In, outerOnly, isBackbone);

    // The Shade slider sets how much directional shading is applied:
    // 0 = flat colour, 1 = full modelling. It replaced an on/off switch,
    // and every lighting term below already had a neutral value it returned
    // when the switch was off - so the slider is just a blend toward that
    // same neutral, and 0 reproduces the old "off" exactly.
    const shadeAmt = (() => {
        const v = Number(renderer.cartoonShade);
        return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : SHADE_DEFAULT;
    })();
    // kept as a gate for the branches that switch technique rather than
    // scale a value (banded tubes, which need a minimum contrast to read)
    const lightOn = shadeAmt > 0.001;
    // Blend any lighting factor toward 1 (unshaded) by the slider amount.
    // Applied at each term's return rather than to the final colour so that
    // terms which multiply each other stay consistent with one another.
    const soft = (v) => 1 + (v - 1) * shadeAmt;
    // Nucleic tunables, overridable from the GUI; each falls back to the
    // fitted constant when unset.
    const numOr = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
    // per-residue ribbon frame for nucleic runs, shared with the plates
    const naFrames = {};
    if (renderer._naDebug) {
        renderer._naFrame = {}; renderer._naTwist = []; renderer._naAxis = [];
    }
    const naWidthA = numOr(renderer.cartoonNaWidth, NA_HALF_A);
    const naPlateWA = numOr(renderer.cartoonNaPlateW, NA_PLATE_W);
    // WHAT THE NUCLEIC SLAB ACTUALLY CAME OUT AS, recorded by the ribbon
    // run below and read by the rungs. The rung starts where the rail's face
    // is, so it needs the rail's REAL half-thickness, which under some
    // paths came from thickScaleRaw rather than from naHalfT at all. (It
    // also used to differ by the screen-space thickness fade, which is now
    // gone.) Two independent numbers meant the rung started at one offset
    // while the rail's face was at another: the plates sat off the backbone
    // until the Thickness slider was touched, at which point the two
    // happened to agree again and everything jumped into place.
    let naSlabHalfT = null;
    // WHERE EACH BASE PLATE IS ON SCREEN, so a click can land on one. The
    // pick otherwise only knows the backbone segments, and a rung reaches
    // several Angstrom away from those - clicking a plate either missed or
    // picked whatever backbone happened to be nearest. One entry per HALF,
    // tagged with that half's own residue, so a click selects the base it
    // is over and not its partner across the pair.
    renderer._naPick = [];
    // half-thickness for everything nucleic - both rails and rungs
    const naHalfT = (() => {
        const t = renderer.cartoonThickness;
        if (thicknessIsChosen(renderer) && t !== undefined) return t / 2;
        if (thicknessAsked(renderer) === 0) return (t || 0) / 2;                // a preset that wants it flat
        return NA_THICK_DEFAULT / 2;
    })();
    // TONE is the facing ramp: it pales grazing surfaces toward the paper.
    // That is a brightness cue like the lum terms, so it has to switch off
    // with the light too - otherwise shadow-off still shows a pale rim
    // along every helix edge (faces graze there, and sides/caps sit at a
    // constant 0.72). Flat light means flat tone: 1 everywhere.
    const FLAT_TONE = 0.72;
    const edgeTone = () => soft(FLAT_TONE);
    {
        const fd = Number(renderer.cartoonFade);
        const fadeAmt = Number.isFinite(fd)
            ? Math.min(1, Math.max(0, fd)) : FADE_DEFAULT;
        depthFloorCur = 1 - fadeAmt;
        inkFloorCur = 1 - fadeAmt * INK_FADE_SCALE;
        const dark = renderer.backgroundColor === '#000000';
        PAPER = dark ? [0, 0, 0] : [255, 255, 255];
        INK_BASE = dark ? 255 : 0;
        OUTLINE_CSS = dark ? 'rgb(255,255,255)' : 'rgb(0,0,0)';
        SKETCH_CSS = dark ? SKETCH_ON_BLACK : SKETCH_ON_WHITE;
    }
    // Detail is capped at the TUNED value (0.5) rather than at 2. Above it
    // the sampling only adds stations - and therefore cost, since fills
    // scale as stations x surfaces - without changing what the curves look
    // like, so the upper range was expense with nothing to show for it. The
    // slider tops out here too, so the control spans the range that
    // actually differs.
    const dRaw = Number(renderer.cartoonDetail);
    const G = (typeof window !== 'undefined') ? window.py2dmolCartoonGPU : null;
    const softConstrained = !!(G && typeof G.isConstrained === 'function' && G.isConstrained());
    let dUse = dRaw;
    if (softConstrained && !renderer._cartoonDetailExplicit && (!Number.isFinite(dRaw) || dRaw === 4)) {
        const nResEst = renderer.coords ? renderer.coords.length : 0;
        dUse = nResEst >= 220 ? 2 : 3;
    }
    const dN = Number.isFinite(dUse) && dUse > 0
        ? Math.min(DETAIL_MAX_N, Math.max(DETAIL_MIN_N, Math.round(dUse)))
        : DETAIL_DEFAULT_N;
    detailCur = dN / 8;
    // LOOP STYLE. 'tube' (default) is the original stroked round tube.
    // 'square' routes loops through the SAME slab pipeline as helices and
    // strands, with width == thickness so the cross-section is square.
    // The slab path has no joint artifacts by construction: neighbouring
    // intervals share their boundary stations exactly, edges stroke as
    // continuous polylines, and the silhouette comes from the ink pass
    // rather than from overlapping round caps. The tube code below is
    // left intact and is still what runs in 'tube' mode.
    // Escape hatch only - NOT a supported option and not in the UI or
    // the Python API. renderer._loopStyle = 'tube' | 'square' restores
    // the two earlier loop treatments for comparison; anything else (the
    // default) uses the continuous profiled strip.
    // Richardson preset: per-SS width AND thickness, plus strand
    // arrowheads. Everything else on this path is shared with the default
    // cartoon, so the preset is a profile change, not a second renderer.
    const rich = renderer.cartoonRichardson === true;
    // Strand arrowheads are the standard convention, so they are on for
    // every cartoon, not just the Richardson preset. Head length is a fixed
    // arc length (half a CA-CA step) and its width scales off the strand's
    // own width, so it lands correctly whichever style's profile is in use.
    const arrowsOn = renderer.cartoonArrows !== false;
    // colour-by-secondary-structure needs per-interval handling below
    const ssColor = (renderer._getEffectiveColorMode
        ? renderer._getEffectiveColorMode() : renderer.colorMode) === 'ss';
    const ssPal = ssPaletteOf(renderer);
    // Does this object carry any explicit per-position/chain colour? Gates
    // the per-interval override lookup below so structures without manual
    // colouring pay nothing for the feature.
    const hasColorOverrides = (() => {
        // ANY drawn object's - the fast path below is skipped for the whole
        // picture, and a second object's per-position colours are just as
        // real as the current one's.
        const names = renderer.drawnObjects ? renderer.drawnObjects()
            : [renderer.currentObjectName];
        for (const nm of names) {
            const c = (renderer.objectsData && renderer.objectsData[nm] || {}).color;
            if (c && c.type === 'advanced' && c.value
                && (c.value.position || c.value.chain)) return true;
        }
        return false;
    })();
    // 🔴 AFTER hasColorOverrides, NOT BEFORE IT. This block reads it, and a
    // const read above its declaration is a TDZ throw rather than an
    // undefined - the same trap paintgl.js records twice.
    // 🔴 WHAT THIS PASS RESOLVES, PUBLISHED, so the GPU can repaint from it.
    //
    // In ordinary modes a segment's colour IS colors[segIdx], so the palette
    // texture already holds the right thing and a colour change is an upload.
    // In ss mode, and where the object carries per-residue overrides, the
    // colour drawn is NOT colors[segIdx] - it is ssPal[ssCls] or the override -
    // so the face had to bake it, `ciPalette` said so, and every colour change
    // from then on rebuilt the whole mesh. Selecting a different SS palette,
    // which is one dropdown item to the next, cost a full rebuild.
    //
    // The resolution happens once, below, where both ends of an interval are
    // known. Writing it into an array indexed the way the palette is means the
    // texture can carry it and the face can stay a lookup - and the two cannot
    // disagree, because the same lines produce both.
    //
    // ONLY WHEN IT DIFFERS FROM colors. Nothing is allocated on the ordinary
    // path, which is every mode but this one.
    // 🔴 RESOLVED BEFORE ANY GEOMETRY, by the function the repaint path calls.
    // ss colouring needs the assignment, the palette and each segment's two
    // residues - none of them geometry - so it is answered up here and read
    // below. That is what lets a switch into ss mode be a texture upload: the
    // colours no longer wait on a mesh being built to exist.
    // 🔴 EVERY MODE NEEDS ONE NOW. It used to be ss and overrides alone,
    // because those were the only two that could give an interval's two ends
    // different colours - and that was the bug: the OTHER modes could too,
    // and simply were not asked. The GPU reads a rib face's colour from slot
    // 1 or 2 of its segment's three texels, so if nothing fills the halves
    // both fall back to the segment's own colour and the far half of every
    // interval draws the near residue's again. One array copy per build,
    // against the ~9.5 KB a FACE a build already allocates.
    const resolvedNeeded = true;
    const preResolved = (ssColor && !hasColorOverrides && window.py2dmolCartoon
        && window.py2dmolCartoon.resolveSegmentColors)
        ? window.py2dmolCartoon.resolveSegmentColors(renderer, colors) : null;
    const resolvedCols = preResolved
        || ((resolvedNeeded && colors) ? colors.slice() : null);
    // ...and the halves with it: an interval whose ends disagree is cut, and
    // each half needs its own texel. The app's own halves are the starting
    // point, not a replacement - a segment this pass does not touch keeps them.
    const resolvedHalves = resolvedCols
        ? ((colors.halves ? colors.halves.slice() : [])) : null;
    if (resolvedCols) resolvedCols.halves = resolvedHalves;
    renderer._cartoonPalette = resolvedCols;
    const legacyLoop = renderer._loopStyle;
    const loopSquare = legacyLoop === 'square';
    // 'continuous': the whole protein backbone is ONE strip whose
    // half-width and half-thickness are a PROFILE along the chain - full
    // ribbon width through helices and strands, narrow and square through
    // loops, blended across the transition. There are then no element
    // boundaries at all, so the junction stubs, end caps and type
    // switching that every other style has to reconcile simply do not
    // exist. 'square' keeps a constant width per interval; 'tube' is the
    // original stroked loop.
    const loopCont = legacyLoop !== 'tube' && legacyLoop !== 'square';
    // INK QUALITY. The exact hidden-line pass always runs; there is no
    // automatic downgrade. Gesture-based switching used to drop the outline
    // and clamp detail on large structures, which is a real speedup but
    // CHANGES THE DRAWING mid-drag and snaps back when you stop - that
    // reads as the render breaking rather than as adapting.
    // renderer._quality = 'fast' still selects the cheap painter ink
    // explicitly, for anyone who wants the frame rate on a huge complex.
    const perfectInk = renderer._quality !== 'fast';

    // 🔴 AN INK CURVE IS THE PAINTER'S, AND THE HARVEST THROWS EVERY ONE AWAY.
    // `captureFrom` sets `_probeOnly` and returns at the geometry seam with
    // the prims; `inkCurves` is read PAST that seam, by paintPrims - so the
    // whole silhouette pass was being built for a frame nobody paints. It is
    // not a small pass: every stick takes the convex hull of its eight
    // projected corners and tests both ends of every candidate edge against
    // it, and the ribbon and the base plates each emit a slab outline.
    // Measured on 1AOI with every side chain out, 87,920 faces: a rebuild
    // goes 190.1 ms -> 172.1, which is 19% off the CAPTURE half (86.9 -> 70.5)
    // and nothing at all off the mesh, whose digest is unchanged under three
    // cameras on four structures.
    //
    // THREE THINGS STILL READ THE CURVES BEFORE THE SEAM, and each keeps
    // them: the FAST ink path, which turns them into `ribStroke` prims
    // (reachable through renderer._quality = 'fast', which is what
    // `perfectInk` is false for); `_dumpCand`; and `_stickProbe`, which
    // tests/smoke.js fills from the ink block itself.
    //
    // `inkWanted` stays what it always was - what the READER asked for, which
    // is what `_inkRan` reports and what paintPrims is handed. This is the
    // narrower question of whether anything will ever look at the answer.
    const inkKept = inkWanted && !(renderer._probeOnly && perfectInk
        && !renderer._stickProbe && !renderer._dumpCand);

    // Contiguous runs of backbone. bbSeg[i] connects i to i+1, so a run
    // that stops having segments at i still INCLUDES residue i.
    const runs = [];
    let runStart = -1;
    for (let i = 0; i < n; i++) {
        if (bbSeg[i] >= 0) {
            if (runStart < 0) runStart = i;
        } else if (runStart >= 0) {
            runs.push([runStart, i]);
            runStart = -1;
        }
    }
    // A run is CYCLIC when a closure bond joins exactly its two ends.
    // Matching on both ends rather than on either one keeps an unrelated
    // long-range bond from silently turning a chain into a ring.
    const runClose = new Int32Array(runs.length).fill(-1);
    if (closureCand.length) {
        const byEnds = new Map();
        for (const s of closureCand) {
            byEnds.set(`${segments[s].idx1},${segments[s].idx2}`, s);
        }
        for (let r = 0; r < runs.length; r++) {
            const k = `${runs[r][0]},${runs[r][1]}`;
            if (byEnds.has(k)) { runClose[r] = byEnds.get(k); byEnds.delete(k); }
        }
        // whatever did not close a run is still an ordinary bond to draw
        for (const s of byEnds.values()) genericSegs.push(s);
    }
    // the cyclic runs, shared by the SS pass and the sheet-frame pass
    const ringRuns = [];
    for (let r = 0; r < runs.length; r++) {
        if (runClose[r] >= 0) ringRuns.push(runs[r]);
    }

    // --- secondary structure, cached per object/frame ---
    // Distances are rotation-invariant, so this never changes with the view.
    // guarded like secForColor below: render can run before overlayState exists
    // ...keyed on WHICH objects are in the array as well as which frame:
    // shown-set changes keep the object name and can keep the position
    // count, and a cached assignment from the other set is a structure
    // drawn with somebody else's helices.
    const secKey = secCacheKey(renderer, n);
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
    let cacheRebuilt = false;
    let sec = renderer._cartoonSec;
    let ladders = renderer._cartoonLadder;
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
    const secEvery = Math.max(1, Math.round(renderer.cartoonSecEvery || 1));
    const secStable = sseKey(renderer) + pairsKey(renderer) + '|' + n;
    if (sec && secEvery > 1 && renderer._cartoonSecKey !== secKey
        && renderer._cartoonSecStable === secStable
        && (renderer._cartoonSecAge || 0) + 1 < secEvery) {
        renderer._cartoonSecAge = (renderer._cartoonSecAge || 0) + 1;
        renderer._cartoonSecKey = secKey;
        renderer._cartoonLadderKey = secKey;
    }
    if (!sec || renderer._cartoonSecKey !== secKey) {
        if (renderer._cartoonSecKey !== secKey) cacheRebuilt = true;
        // HOW OFTEN THE ASSIGNMENT IS ACTUALLY RECOMPUTED, and what it costs.
        // This is the expensive half of what _invalidateSegmentCache throws
        // away - the segment list beside it is 0.7-2.3 ms even at 2,267
        // positions - so it is the number that decides whether a cache is
        // worth arguing about. Counted beside _DBG.faceBuilds and
        // _DBG.segmentBuilds.
        const secT0 = (typeof window !== 'undefined') ? performance.now() : 0;
        if (typeof window !== 'undefined') {
            _DBG.ssBuilds = (_DBG.ssBuilds || 0) + 1;
        }
        // A merged view has more than one structure in `coords` at once -
        // every frame of a trajectory in overlay mode, or several objects
        // side by side - so the source each position came from is handed
        // over as a bonding group: a residue may only bond within its own.
        const groupSrc = renderer.sourceGroups ? renderer.sourceGroups() : null;
        const ovMap = (groupSrc && groupSrc.length === n) ? groupSrc : null;
        // Which residues are actually one polymer, taken from the segments
        // the file gave us rather than guessed from distance. Runs are
        // already this: bbSeg[i] connects i to i+1.
        const linkId = new Int32Array(n).fill(-1);
        for (let r = 0; r < runs.length; r++) {
            for (let i = runs[r][0]; i <= runs[r][1]; i++) linkId[i] = r;
        }
        const assigned = assignSecondary(renderer.coords, n, positionTypes,
            { names: renderer.positionNames, rings: ringRuns,
                groups: ovMap, links: linkId });
        sec = applySse(assigned.sec, renderer);
        ladders = assigned.ladders;
        renderer._cartoonSec = sec;
        renderer._cartoonSecKey = secKey;
        renderer._cartoonLadder = ladders;
        renderer._cartoonLadderKey = secKey;
        renderer._cartoonSecStable = secStable;
        renderer._cartoonSecAge = 0;
        if (typeof window !== 'undefined') {
            _DBG.ssMs = (_DBG.ssMs || 0) + (performance.now() - secT0);
        }
    }
    if (!ladders || renderer._cartoonLadderKey !== secKey) ladders = [];
    // Base frames, predicted from the C4' trace - see predictBaseFrames.
    // Nothing per-nucleotide is stored or shipped: the trace is the input.
    const naNames = renderer.positionNames || [];
    let hasNA = false;
    for (let i = 0; i < n; i++) {
        const pt = positionTypes[i];
        if (pt === 'D' || pt === 'R') { hasNA = true; break; }
    }
    const isNucleotide = hasNA ? (i) => positionTypes[i] === 'D' || positionTypes[i] === 'R' : null;
    const isPurine = hasNA ? (i) => _rdIsPurine(naNames, i) : null;
    const isDna = hasNA ? (i) => positionTypes[i] === 'D' : null;
    const naSmoothOn = hasNA && renderer.naSmooth !== false;
    const naPos = naSmoothOn
        ? smoothNucleicTrace(rotated, n, positionTypes, runs, renderer.sidechainMap)
        : rotated;
    const baseFramesRot = hasNA ? predictBaseFrames(
        naPos, n, isNucleotide, isPurine, isDna) : null;

    const forcedPairs = pairsOf(renderer);
    let forcedSig = 'auto';
    if (forcedPairs) {
        let h = 0; let cnt = 0;
        for (const k of Object.keys(forcedPairs)) {
            h = (h * 31 + Number(k) * 7 + Number(forcedPairs[k])) >>> 0;
            cnt += 1;
        }
        forcedSig = cnt + ':' + h;
    }
    const topoKey = typeof renderer._topologyKey === 'function'
        ? renderer._topologyKey()
        : (renderer.currentObjectName || '') + '|' + n;
    let framesSig = '';
    if (typeof renderer.drawnObjects === 'function' && renderer.objectsData) {
        for (const nm of renderer.drawnObjects()) {
            const o = renderer.objectsData[nm];
            framesSig += ',' + (o && o.frames ? o.frames.length : 0);
        }
    }
    const pairKey = topoKey + '|' + forcedSig + '|f' + framesSig;
    let pairOf = renderer._cartoonPair;
    if (!pairOf || renderer._cartoonPairKey !== pairKey) {
        if (renderer._cartoonPairKey !== pairKey) cacheRebuilt = true;
        pairOf = new Int32Array(n).fill(-1);
        _rdPredictPairs(renderer.coords, n, positionTypes, naNames, runs, hasNA, forcedPairs, pairOf, isNucleotide, isPurine, isDna);
        renderer._cartoonPair = pairOf;
        renderer._cartoonPairKey = pairKey;
    }

    if (baseFramesRot && pairOf) {
        for (let i = 0; i < n; i++) {
            const j = pairOf[i];
            if (j < 0 || j >= n) continue;
            const o = i * 6;
            const a = rotated[i], b = rotated[j];
            const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
            if (baseFramesRot[o] * dx + baseFramesRot[o + 1] * dy
                + baseFramesRot[o + 2] * dz >= 0) continue;
            baseFramesRot[o] = -baseFramesRot[o];
            baseFramesRot[o + 1] = -baseFramesRot[o + 1];
            baseFramesRot[o + 2] = -baseFramesRot[o + 2];
        }
    }

    let sheet = renderer._cartoonSheet;
    if (!sheet || renderer._cartoonSheetKey !== secKey) {
        if (renderer._cartoonSheetKey !== secKey) cacheRebuilt = true;
        sheet = ladders.length
            ? buildSheetFrames(renderer.coords, n, sec, positionTypes, ladders,
                { names: renderer.positionNames, rings: ringRuns })
            : null;
        renderer._cartoonSheet = sheet;
        renderer._cartoonSheetKey = secKey;
    }
    let ringWrap = null;
    if (ringRuns.length) {
        ringWrap = new Array(n).fill(null);
        for (const [rl, rh] of ringRuns) {
            const span = rh - rl + 1;
            const f = (k) => rl + (((k - rl) % span) + span) % span;
            for (let i = rl; i <= rh && i < n; i++) ringWrap[i] = f;
        }
    }
    const sheetSides = _rdMapSheetSides(sheet && sheet.local, rotated, n, sec, ringWrap);

    if (renderer._forceSec) {
        sec = renderer._forceSec.split('');
    }

    const prims = [];
    const q0 = [0, 0, 0];
    const sheetFlat = Math.max(0, Math.min(1,
        renderer.cartoonSheetFlat !== undefined
            ? renderer.cartoonSheetFlat : (rich ? SHEET_FLAT_DEFAULT : 0)));
    const sheetProject = Math.max(0, Math.min(1,
        renderer.cartoonSheetProject !== undefined
            ? renderer.cartoonSheetProject : SHEET_PROJECT));
    const basePos = _rdProjectSheets(sheet, sheetProject, naPos, rotated, n, ringWrap);
    const posArr = _rdFlattenSheets(sheetFlat, sec, basePos, rotated, n, positionTypes, runs, runClose);
    // set renderer._posProbe = null before a render to receive the drawn
    // positions; used by the smoothing checks to measure per-class curvature
    // SIDE CHAINS KEEP THE ORIGINAL CA, and are deliberately NOT moved with
    // the flattened backbone.
    //
    // Flattening is a drawing device: it takes the pleat out of a strand so
    // the ribbon reads cleanly. The pleat, though, is real chemistry - it is
    // what decides which face of the sheet each side chain points at, and
    // consecutive residues alternate. Rebuilding a side chain in the
    // FLATTENED frame rotates it by however much the pleat was removed, so
    // the drawing would show side chains pointing somewhere the molecule
    // does not put them. The ribbon is already an abstraction and can be
    // idealised; the atoms are the measurement and cannot.
    //
    // So nothing happens here: _materialiseSidechains placed these atoms
    // against the file's own trace, and that is where they stay. The cost
    // is a visible offset between a flattened strand and the side chains
    // growing off it - the flattening distance itself, up to ~2 A - which
    // is a truthful depiction of the ribbon having been smoothed and the
    // atoms not. Nothing outside a strand moves at all, so loops, helices
    // and coil are unaffected either way.
    if (renderer._posProbe === null) renderer._posProbe = posArr;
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
    const traceProbe = renderer._traceProbe === null ? [] : null;
    const at = (i) => posArr[i];
    // UNFLATTENED positions. The ribbon's face direction must come from
    // these, never from the flattened ones - see sideOf. Nucleic smoothing
    // is not flattening: it is the trace this drawing is OF, so it belongs
    // in here too (naPos is `rotated` itself for anything not nucleic).
    const atRaw = (i) => naPos[i];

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
    const sideOf = (i, lo, hi, cyc) => _rdSideOf(naPos, i, lo, hi, cyc);

    // Joint bookkeeping for the outline: primitives meeting at a shared
    // residue (or ligand atom) register under the same key. After the
    // depth sort, the primitive drawn FIRST at a joint gets a round black
    // cap there (everything drawn later covers the cap's centre, leaving
    // just the outline rim), while later primitives keep butt caps so they
    // never paint black over a neighbour's fill. This is the same rule the
    // ribbon style uses for its outline endpoints.
    const jointMinOrder = new Map();
    const registerJoint = (key, prim) => {
        if (!prim.joints) prim.joints = [];
        prim.joints.push(key);
    };

    // ---- OFFSCREEN INTERVAL CULLING ----------------------------------
    // Rotation leaves the per-interval sampling alone (the adaptive term
    // is world-chord x zoom, by design), but zooming IN raises nsub
    // toward its cap for EVERY interval - including the ones that
    // project entirely off the canvas, which at high zoom is most of the
    // structure. Measured on 1TIM at 800px: prims and ink queries
    // plateau at their zoom-4 maximum all the way out to zoom 16, when
    // ~5% of the structure is visible - which is why zooming stuttered
    // while rotating stayed smooth. An interval whose projected segment
    // lies beyond the canvas by more than the geometry's own reach can
    // contribute nothing - no fill, no ink, and no occlusion of any
    // on-screen ink query - so it is skipped before any station is built.
    // The pad covers the widest profile (a Richardson arrowhead), the
    // Hermite's bulge past its chord, and the outline width.
    const cullPadA = 4.5 * Math.max(1, widthScale);
    // OFF-SCREEN CULLING, AND HOW TO TURN IT OFF. Dropping what falls
    // outside the viewport is right for painting a frame and wrong for
    // harvesting geometry: a consumer that keeps the primitives and re-uses
    // them at other views (the GPU prototype does exactly that) gets a model
    // with holes wherever this frame happened to look, and geometry winks in
    // and out as it turns. renderer._noViewCull keeps everything.
    const noViewCull = !!renderer._noViewCull;
    const cullSeg = (p1, p2) => {
        if (noViewCull) return false;
        const A = project(p1.x, p1.y, p1.z);
        const B = project(p2.x, p2.y, p2.z);
        if (!A || !B) return false;      // behind camera: keep, existing
        const m = cullPadA * scale * Math.max(A[3], B[3]) + outlineW + 4;
        return (A[0] < -m && B[0] < -m)
            || (A[0] > displayWidth + m && B[0] > displayWidth + m)
            || (A[1] < -m && B[1] < -m)
            || (A[1] > displayHeight + m && B[1] > displayHeight + m);
    };

    // Midpoint of a base pair - it lies on the local helix axis, and both
    // the ribbon frame and the plate frame are built from it so the two stay
    // consistent with each other.
    // ribbon side vector per residue, filled as each run is framed - see
    // the store below
    const protSide = new Array(n);
    const protHalfT = new Float64Array(n);
    // ...and the half-WIDTH, because a slab has two pairs of surfaces and a
    // side chain may leave through either - see ribbonSurfaceToward.
    const protHalfW = new Float64Array(n);
    // ONE RUN AT A TIME - see drawRun. The body was 1,888 lines inside this
    // loop; the context is built once rather than per run.
    const runCtx = {
        arrowsOn, at, baseFramesRot, bbSeg, colors,
        cullSeg, emitSlabInk, fl, frameProbe, gpuRibCap: (!inkKept && renderer._gpuRibCollector) ? renderer._gpuRibCollector : null,
        hasColorOverrides, inkKept, loopCont, loopSquare, n, naFrames,
        naHalfT, naPos, naWidthA, pairOf, persp,
        positionTypes, prims, project, protHalfT, protHalfW,
        protSide, q0, registerJoint, renderer, rich,
        rotated, runClose, runs, scale, sec, selInk,
        sheetSides, sideOf, ssColor, ssPal, vis,
        resolvedCols, resolvedHalves, preResolved,
        widthScale,
        naSlabHalfT,
        traceProbe,
    };
    for (let runIdx = 0; runIdx < runs.length; runIdx++) drawRun(runIdx, runCtx);
    // ...and the one thing a run leaves behind for the code after the loop.
    naSlabHalfT = runCtx.naSlabHalfT;
    if (traceProbe) renderer._traceProbe = traceProbe;

    // THE STICKS, drawn from one context rather than from render()'s own
    // scope - see drawSticks. 1,463 lines of render() lived here.
    drawSticks({
        at, baseInk, baseLineWidthPixels, colors, displayHeight,
        displayWidth, fl, frameProbe, genericSegs, inkCurves,
        inkKept, mask, noViewCull, outlineW, persp,
        prims, project, protHalfT, protHalfW, protSide,
        registerJoint, renderer, rotated, scale, segments,
        selInk, vs,
    });

    // --- depth range for shading ---
    let zMin = Infinity;
    let zMax = -Infinity;
    for (const g of prims) {
        if (g.z < zMin) zMin = g.z;
        if (g.z > zMax) zMax = g.z;
    }
    const zSpan = zMax - zMin;
    const nearOf = (z) => (zSpan > 1e-6 ? (z - zMin) / zSpan : 0.75);

    // THE PLUGIN SEAM. After the depth range, so a plugin's geometry takes no
    // part in the cartoon's depth shading (nearOf above is the structure's
    // alone); before the backbone-hide and clip-slab filters, so the slab
    // culls a plugin's prims by depth like everything else; before the sort
    // and the _primProbe export, so the z-order is shared and the GPU path -
    // which harvests the list through _probeOnly - sees them. One property
    // read when no plugin is loaded. See parts/plugins.js.
    if (typeof window !== 'undefined' && window.py2dmolPlugins
        && window.py2dmolPlugins.collect) {
        window.py2dmolPlugins.collect({
            renderer, object, prims, project, scale, persp, fl, ctx,
            displayWidth, displayHeight, light: LIGHT,
        });
    }

    const strokePath = (pts) => {
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let j = 1; j < pts.length; j++) ctx.lineTo(pts[j][0], pts[j][1]);
        ctx.stroke();
    };

    if (renderer._dumpCand) {
        renderer._candDump = inkCurves.map((cv) => ({
            vis: cv.vis.map((v) => (v ? 1 : 0)).join(''),
            pts: cv.pts.map((q) => [+q[0].toFixed(1), +q[1].toFixed(1), +q[2].toFixed(2)]),
        }));
    }
    // FAST ink: the painter approximation - candidates as depth-sorted
    // overlapping chunks biased UP one slab thickness. Skips the entire
    // occlusion grid, which is what makes fast mode actually fast; the
    // known artifact (user-accepted for interaction) is dotted ink along
    // inner edges at near-ties. The perfect pass replaces the frame the
    // moment the gesture ends.
    if (!perfectInk && outlineW) {
        const bias = 0.3 * widthScale;
        for (const cv of inkCurves) {
            const pts = cv.pts;
            const vis = cv.vis;
            let run = null;
            const flushRun = () => {
                if (run && run.length > 1) {
                    for (let a = 0; a + 1 < run.length; a += 1) {
                        const cp = run.slice(a, Math.min(run.length, a + 3));
                        if (cp.length < 2) break;
                        let zq = -Infinity;
                        for (const pq of cp) {
                            if (pq[2] > zq) zq = pq[2];
                        }
                        // cv.c, not col: `col` belongs to the per-interval
                        // loop far above and is out of scope here, so this
                        // threw "col is not defined" the moment the fast ink
                        // path ran. It stayed latent for a long time because
                        // nothing selected that path automatically; it is
                        // reachable now only via renderer._quality='fast'.
                        prims.push({ kind: 'ribStroke', pts: cp, z: zq + bias, c: cv.c,
                        gs0: cv.gs0 });
                        if (a + 3 >= run.length) break;
                    }
                }
                run = null;
            };
            for (let s = 0; s < vis.length; s++) {
                if (vis[s]) {
                    if (!run) run = [pts[s]];
                    run.push(pts[s + 1]);
                } else {
                    flushRun();
                }
            }
            flushRun();
        }
    }

    // ---- BASE PLATES -------------------------------------------------
    // Built per PAIR, in one frame shared by both halves, so the two bases
    // of a pair are exactly coplanar and collinear - independent
    // per-residue frames left them at visibly different angles, which is
    // what stopped them reading as base pairs.
    //
    // The frame is exact rather than fitted. The MIDPOINT of a pair lies on
    // the helix axis by construction, so consecutive pair midpoints give
    // the local axis direction directly - no smoothing window (which a
    // 12-mer duplex is too short to fill anyway) and no fitted constants.
    // The base-pair plane is perpendicular to that axis.
    const rbfP = baseFramesRot;
    // ...and the rungs, which read the frames above and write only prims
    // and the pick list. See parts of this file that no longer live here.
    buildBasePlates({
        renderer, prims, colors, n, vis,
        project, persp, fl, naPos, naFrames,
        rbfP, pairOf, bbSeg, frameProbe, naHalfT,
        naSlabHalfT, naWidthA, naPlateWA, widthScale, inkKept,
        selInk, emitSlabInk, hasColorOverrides,
    });
    // which is exactly why masking the grain FIRST protects the paper
    // without any per-pixel work.
    const pencilWanted = Math.max(0, Math.min(1,
        renderer.cartoonPencil !== undefined
            ? renderer.cartoonPencil : (rich ? PENCIL_DEFAULT : 0)));
    // Applied on EVERY frame, dragging included. It was skipped during
    // gestures when it cost 26 ms - half the frame - but the GPU
    // compositing path below runs in 0.6-1.6 ms, so skipping saves nothing
    // worth having and costs something real: the grain popped in the moment
    // the view settled, which reads as the render changing under you.
    const pencilOn = pencilWanted > 0.001;
    let realCtx = null;
    let offCv = null;
    if (pencilOn && typeof document !== 'undefined'
        && ctx.canvas && ctx.drawImage && ctx.createPattern) {
        const dw = ctx.canvas.width;
        const dh = ctx.canvas.height;
        if (dw > 0 && dh > 0) {
            offCv = renderer._pencilOff;
            if (!offCv || offCv.width !== dw || offCv.height !== dh) {
                offCv = document.createElement('canvas');
                offCv.width = dw; offCv.height = dh;
                renderer._pencilOff = offCv;
            }
            const oc = offCv.getContext('2d');
            if (oc) {
                oc.setTransform(1, 0, 0, 1, 0, 0);
                oc.clearRect(0, 0, dw, dh);
                // carry the real context's transform so every coordinate
                // computed above lands in the same place
                let m = null;
                if (ctx.getTransform) { try { m = ctx.getTransform(); } catch (e) { m = null; } }
                if (m) oc.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
                else {
                    const k = dw / Math.max(1, displayWidth);
                    oc.setTransform(k, 0, 0, k, 0, 0);
                }
                realCtx = ctx;
                ctx = oc;
            } else {
                offCv = null;
            }
        }
    }

    // ---- PAINT BACKEND SEAM --------------------------------------------
    // Every filled quad in the cartoon goes through painter.quad(). The
    // default backend below issues the canvas path calls this code always
    // made, so nothing changes; the point is that the geometry is now handed
    // over as DATA at a single choke point.
    //
    // Why here: profiling puts ~73% of a large frame in paint, and that cost
    // is draw-call COUNT - 262k calls at 10000 residues, ~1.9 us each, 4.2
    // fills per primitive with a different tone on every one. Batching at the
    // canvas level is therefore impossible (measured: no runs to merge, and
    // dropping the seam stroke bought only ~7%). A GPU backend wins by
    // consuming these same quads as vertex data - 260k triangles is one draw
    // call - and gets hardware depth testing, which also retires the
    // painter's-algorithm sorting this file works so hard around.
    //
    // A backend implements: quad(x0,y0,x1,y1,x2,y2,x3,y3, fillStyle,
    // strokeStyle, lineWidth) and is set as renderer.cartoonPainter.
    // SVG export keeps working through the canvas backend unchanged.
    const painter = renderer.cartoonPainter || {
        quad: (x0, y0, x1, y1, x2, y2, x3, y3, fill, strokeStyle, lw) => {
            ctx.fillStyle = fill;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.lineTo(x3, y3);
            ctx.lineTo(x0, y0);
            ctx.fill();
            if (strokeStyle) {
                ctx.strokeStyle = strokeStyle;
                ctx.lineWidth = lw || 1;
                ctx.stroke();
            }
        },
        begin: () => {},
        end: () => {},
    };
    if (painter.begin) painter.begin(displayWidth, displayHeight);

    // --- paint, back to front ---
    if (renderer._phase) renderer._phase.build = (typeof performance !== 'undefined'
        ? performance.now() : 0);
    // set renderer._primProbe = null before a render to receive the sorted
    // primitive list - each carries gs0 (its position along the backbone,
    // in residues) and c, which is what makes a colour boundary measurable
    // in residue units rather than in pixels
    if (renderer._primProbe === null) renderer._primProbe = prims;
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
    const bbHide = renderer.backboneHiddenSet ? renderer.backboneHiddenSet() : null;
    if (bbHide) {
        const isBackbonePrim = (kd) => kd === 'rib' || kd === 'ribStroke' || kd === 'tube';
        // WHICH RESIDUE A PRIM IS, from the position it carries along the
        // backbone. A piece spans a fraction of a residue to a couple of
        // them, so it is asked at its MIDDLE - the ends of a piece are
        // shared with its neighbours and would each answer twice.
        const resOf = (g) => {
            if (typeof g.gs0 !== 'number') return -1;
            const ns = (g.Lp && g.Lp.length) || (g.pts && g.pts.length) || 1;
            const step = typeof g.gsStep === 'number' ? g.gsStep : 0;
            return Math.round(g.gs0 + step * (ns - 1) / 2);
        };
        let k = 0;
        for (let i = 0; i < prims.length; i++) {
            const g = prims[i];
            if (isBackbonePrim(g.kind) && bbHide.has(resOf(g))) continue;
            prims[k++] = g;
        }
        prims.length = k;
    }
    if (renderer.clipSlabOn && renderer.clipSlabOn()) {
        let k = 0;
        for (let i = 0; i < prims.length; i++) {
            if (renderer.clipAccepts(prims[i].z)) prims[k++] = prims[i];
        }
        prims.length = k;
    }
    // 🔴 THE DEPTH SORT IS THE PAINTER'S, AND THE GPU IS NOT A PAINTER.
    //
    // Sorting back-to-front is what makes a 2D canvas draw a solid: it has no
    // depth buffer, so the order IS the occlusion. The GPU has one, and the
    // order it draws in is not this one anyway - `installParts` concatenates
    // the mesh as ribbon, then other sticks, then side chains, which throws
    // this ordering away before anything reaches the card.
    //
    // It is the most expensive line in a build. Measured on 1AOI with every
    // side chain out: the sort's own line is 32 ms, and REMOVING it saves 99.5
    // of 388 - 26%. The difference is locality. `sort` permutes an array of
    // pointers to objects that were allocated in emission order, so every pass
    // after it (facesOf, and the weld inside buildMeshPart) walks the heap at
    // random instead of forwards; two thirds of the cost is paid by the code
    // downstream, which is why the line profile understates it by 3x.
    //
    // WHAT IT COSTS IS 0.48% OF PIXELS, AND THEY ARE TIE-BREAKS. The face and
    // edge counts are IDENTICAL either way (87,920 and 95,936) - the geometry
    // is the same, and what moves is which of two coincident surfaces claimed
    // a welded edge first. 2,401 of 498,436 pixels, max channel delta 57, a
    // diffuse speckle rather than anything structural, and the two pictures
    // are indistinguishable side by side. That is the same trade, and the same
    // magnitude, as the three-part mesh split already documented in CLAUDE.md
    // (260 of 357,604, max delta 57) - and the tie-winner was arbitrary there
    // too.
    //
    // GATED ON `_probeOnly`, which is what `captureFrom` sets to harvest
    // geometry rather than paint a frame. The 2D painter still sorts, so
    // paint2d, the SVG export (which `_gpuWillTake` refuses, sending it down
    // the 2D path) and every digest in tests/paint_trace.json are untouched.
    if (!renderer._probeOnly) prims.sort((a, b) => a.z - b.z);
    if (renderer._phase) { renderer._phase.prims = prims.length;
        renderer._phase.sorted = (typeof performance !== 'undefined' ? performance.now() : 0); }
    // GEOMETRY ONLY. A consumer that wants the primitives and not the
    // picture - the GPU prototype harvesting a mesh - has everything it
    // came for by this line: the prims are built, and _primProbe already
    // holds them. Everything past here paints a frame nobody will look at,
    // and the ink pass alone is the larger half of it. Measured on 1UBQ,
    // 13 ms of a 44 ms capture.
    //
    // The sort above is deliberately kept: it costs nothing next to the
    // paint and it leaves the list in the order the painter would use,
    // which a consumer comparing against a painted reference wants.
    // GEOMETRY DONE. Everything above builds `prims`; everything below
    // paints them. The seam was already here as a probe hook - the GPU
    // path sets _probeOnly and takes the primitive list without paying for
    // a frame nobody looks at - and this makes it a real boundary with a
    // written-down interface instead of one shared closure.
    //
    // THE HANDOFF IS THE INTERFACE: every render() local the painting half
    // reads. tools/free_vars.js proposed most of it; the rest came from
    // running tests/paint_trace.js and adding what it said was missing,
    // because the heuristic cannot see a name a nested scope redeclares -
    // and missed `n`, which is simply `renderer.coords.length`.
    if (renderer._probeOnly) return;
    return paintPrims({
        renderer, ctx, displayWidth, displayHeight, colors, SELECTION_INK_WIDTH,
        _t0, anim, at, baseLineWidthPixels, cacheRebuilt, chainU,
        edgeTone, fl, inkCurves, inkW, inkWanted, jointMinOrder,
        lightOn, nearOf, offCv, outlineW, paintInkW, painter,
        pencilWanted, perfectInk, persp, prims, project, pxScale,
        realCtx, rich, rotated, scale, sketchMax, sketchSegs,
        sketching, soft, strokePath, wobble, n, vis,
    });
}

// ONE RUN OF THE CHAIN - a stretch of consecutive polymer positions - turned
// into ribbon, sheet, arrow, tube or nucleic rail. This was the body of the
// `for (runIdx)` loop in render(), and 1,888 of its lines.
//
// free_vars named 68 free variables here and THREE of those readings are
// wrong, each in a way worth writing down.
//
// `e` is not mentioned in the range at all. The heuristic invents it, as
// CLAUDE.md records it doing once before, and passing it dutifully is what
// threw at the call site that time.
//
// 24 of them are module scope and need no passing - but THIS FILE IS AN IIFE,
// so module scope is brace depth ONE, not zero, and those declarations sit at
// column zero because the wrapper is a boundary rather than an indent level.
// Classifying them by indentation says they are all module scope, and one is
// not: emitSlabInk is written flush left at depth TWO, inside render(). It is
// the only name in the 25 that has to be passed, the extraction shipped
// without it, and `emitSlabInk is not defined` is what paint_trace said.
//
// TWO THINGS ARE NOT PLAIN ARGUMENTS. `continue` at the body's own level -
// there is exactly one, the empty-run guard - becomes `return`. And
// naSlabHalfT is LOOP-CARRIED: a nucleic run records what its slab came out
// as, the rest of that run reads it back, and so does the code after the
// loop. It lives on the context for that reason and is deliberately not
// destructured, because a local copy would be written and thrown away.
let _grStCap = 64;
let _grStRot = new Float64Array(64 * 12);
let _grStFr = new Float64Array(64 * 9);
let _grStDots = new Float64Array(64 * 6);
let _grStThin = new Uint8Array(64);
function _grEnsure(need) {
    if (need <= _grStCap) return;
    while (_grStCap < need) _grStCap *= 2;
    _grStRot = new Float64Array(_grStCap * 12);
    _grStFr = new Float64Array(_grStCap * 9);
    _grStDots = new Float64Array(_grStCap * 6);
    _grStThin = new Uint8Array(_grStCap);
}

// Module-level scratch for drawRun and its helpers (non-reentrant, per-interval).
const _drArrowCum = new Float64Array(17);
const _drTmpP = [0, 0, 0];
const _drMA = [0, 0, 0];
const _drMB = [0, 0, 0];
const _drNTanA = [0, 0, 0];
const _drNTanB = [0, 0, 0];
const _drUs = [];
const _drTmpList = [];
const _drCutSet = [];
let _drSeamIdx = -1;
let _drRimIdx = -1;
// Zero-alloc scratch outputs for _drEvalStationCore (shared by GPU and 2D station paths).
let _stTx = 0, _stTy = 0, _stTz = 0, _stTm = 1;
let _stNx = 0, _stNy = 0, _stNz = 1;
let _stUbx = 0, _stUby = 0, _stUbz = 0;
let _stHw = 0, _stHt = 0;
let _stC0x = 0, _stC0y = 0, _stC0z = 0;
let _stC1x = 0, _stC1y = 0, _stC1z = 0;
let _stC2x = 0, _stC2y = 0, _stC2z = 0;
let _stC3x = 0, _stC3y = 0, _stC3z = 0;
let _stNaFa = 0, _stNaFs = 0;

function _drWrapIdx(k, lo, hi, span, cyclic) {
    return cyclic
        ? lo + (((k - lo) % span) + span) % span
        : (k < lo ? lo : (k > hi ? hi : k));
}

function _drOrtho(vx, vy, vz, tv) {
    const d = vx * tv[0] + vy * tv[1] + vz * tv[2];
    const x = vx - tv[0] * d;
    const y = vy - tv[1] * d;
    const z = vz - tv[2] * d;
    const l = len3(x, y, z);
    return l > 1e-6 ? [x / l, y / l, z / l] : null;
}

function _drNaTanAt(rotated, i, lo, hi, span, cyclic) {
    const p0 = rotated[_drWrapIdx(i - 1, lo, hi, span, cyclic)];
    const p1 = rotated[_drWrapIdx(i, lo, hi, span, cyclic)];
    const p2 = rotated[_drWrapIdx(i + 1, lo, hi, span, cyclic)];
    const x0 = p1.x - p0.x, y0 = p1.y - p0.y, z0 = p1.z - p0.z;
    const x1 = p2.x - p1.x, y1 = p2.y - p1.y, z1 = p2.z - p1.z;
    const l0 = len3(x0, y0, z0), l1 = len3(x1, y1, z1);
    if (l0 < 1e-9 && l1 < 1e-9) return null;
    const d0x = l0 > 1e-9 ? x0 / l0 : 0, d0y = l0 > 1e-9 ? y0 / l0 : 0, d0z = l0 > 1e-9 ? z0 / l0 : 0;
    const d1x = l1 > 1e-9 ? x1 / l1 : 0, d1y = l1 > 1e-9 ? y1 / l1 : 0, d1z = l1 > 1e-9 ? z1 / l1 : 0;
    const sx = d0x + d1x, sy = d0y + d1y, sz = d0z + d1z;
    const sl = len3(sx, sy, sz);
    if (sl < 1e-9) return l1 > 1e-9 ? [d1x, d1y, d1z] : [d0x, d0y, d0z];
    return [sx / sl, sy / sl, sz / sl];
}

function _drNaAxisAt(i, n, pairOf, naPos) {
    const pts = [];
    for (let d = -NA_AXIS_WIN; d <= NA_AXIS_WIN; d++) {
        const k = i + d;
        if (k < 0 || k >= n) continue;
        const q = pairOf[k];
        if (q < 0 || q >= n) continue;
        const u = naPos[k], v = naPos[q];
        pts.push([(u.x + v.x) / 2, (u.y + v.y) / 2, (u.z + v.z) / 2]);
    }
    if (pts.length < 2) return null;
    let cx = 0, cy = 0, cz = 0;
    for (const q of pts) { cx += q[0]; cy += q[1]; cz += q[2]; }
    cx /= pts.length; cy /= pts.length; cz /= pts.length;
    let vx = pts[pts.length - 1][0] - cx;
    let vy = pts[pts.length - 1][1] - cy;
    let vz = pts[pts.length - 1][2] - cz;
    if (len3(vx, vy, vz) < 1e-9) { vx = 1; vy = 0; vz = 0; }
    for (let it = 0; it < 8; it++) {
        let nx = 0, ny = 0, nz = 0;
        for (const q of pts) {
            const dx = q[0] - cx, dy = q[1] - cy, dz = q[2] - cz;
            const w = dx * vx + dy * vy + dz * vz;
            nx += dx * w; ny += dy * w; nz += dz * w;
        }
        const nl = len3(nx, ny, nz);
        if (nl < 1e-12) break;
        vx = nx / nl; vy = ny / nl; vz = nz / nl;
    }
    return [vx, vy, vz];
}

function _drBaseDirAt(i, tv, n, lo, hi, span, cyclic, pairOf, naPos, baseFramesRot, positionTypes) {
    if (baseFramesRot) {
        const o = i * 6;
        const x = baseFramesRot[o], y = baseFramesRot[o + 1], z = baseFramesRot[o + 2];
        const l = Math.sqrt(x * x + y * y + z * z);
        if (l > 1e-6) return [x / l, y / l, z / l];
    }
    const j = pairOf[i];
    const ax = j >= 0 && j < n ? _drNaAxisAt(i, n, pairOf, naPos) : null;
    if (ax) {
        const q = naPos[j], pI = naPos[i];
        let rx = (pI.x + q.x) / 2 - pI.x;
        let ry = (pI.y + q.y) / 2 - pI.y;
        let rz = (pI.z + q.z) / 2 - pI.z;
        const ad = rx * ax[0] + ry * ax[1] + rz * ax[2];
        rx -= ax[0] * ad; ry -= ax[1] * ad; rz -= ax[2] * ad;
        const rt = rx * tv[0] + ry * tv[1] + rz * tv[2];
        rx -= tv[0] * rt; ry -= tv[1] * rt; rz -= tv[2] * rt;
        const rl = len3(rx, ry, rz);
        if (rl > 1e-6) {
            rx /= rl; ry /= rl; rz /= rl;
            const bx2 = tv[1] * rz - tv[2] * ry;
            const by2 = tv[2] * rx - tv[0] * rz;
            const bz2 = tv[0] * ry - tv[1] * rx;
            const co = positionTypes[i] === 'D' ? NA_BASE_DIR_D : NA_BASE_DIR_R;
            const dx = tv[0] * co[0] + rx * co[1] + bx2 * co[2];
            const dy = tv[1] * co[0] + ry * co[1] + by2 * co[2];
            const dz = tv[2] * co[0] + rz * co[1] + bz2 * co[2];
            const dl = len3(dx, dy, dz);
            if (dl > 1e-6) return [dx / dl, dy / dl, dz / dl];
        }
    }
    const a = _drWrapIdx(i - 1, lo, hi, span, cyclic);
    const b = _drWrapIdx(i + 1, lo, hi, span, cyclic);
    if (a === b) return null;
    const pA = naPos[a], pB = naPos[i], pC = naPos[b];
    let cx = pA.x - 2 * pB.x + pC.x;
    let cy = pA.y - 2 * pB.y + pC.y;
    let cz = pA.z - 2 * pB.z + pC.z;
    const cd = cx * tv[0] + cy * tv[1] + cz * tv[2];
    cx -= tv[0] * cd; cy -= tv[1] * cd; cz -= tv[2] * cd;
    const cl = len3(cx, cy, cz);
    if (cl < 1e-6) return null;
    cx /= cl; cy /= cl; cz /= cl;
    const bx = tv[1] * cz - tv[2] * cy;
    const by = tv[2] * cx - tv[0] * cz;
    const bz = tv[0] * cy - tv[1] * cx;
    const co = positionTypes[i] === 'D' ? NA_LOCAL_DIR_D : NA_LOCAL_DIR_R;
    const dx = tv[0] * co[0] + cx * co[1] + bx * co[2];
    const dy = tv[1] * co[0] + cy * co[1] + by * co[2];
    const dz = tv[2] * co[0] + cz * co[1] + bz * co[2];
    const dl = len3(dx, dy, dz);
    return dl > 1e-6 ? [dx / dl, dy / dl, dz / dl] : null;
}

function _drBuildNASides(sides, lo, hi, span, cyclic, n, rotated, pairOf, naPos, baseFramesRot, positionTypes, naFrames, renderer) {
    const ntRaw = Number(renderer.cartoonNaTrack);
    const naTrack = Number.isFinite(ntRaw) ? Math.min(1, Math.max(0, ntRaw)) : NA_TRACK_DEFAULT;
    let prevT = null;
    let s = null;
    for (let k = 0; k < sides.length; k++) {
        const tv = _drNaTanAt(rotated, lo + k, lo, hi, span, cyclic);
        if (!tv) continue;
        const pairIdx = pairOf[lo + k];
        let pairSide = null;
        if (pairIdx >= 0 && pairIdx < n) {
            const aPair = rotated[lo + k], bPair = rotated[pairIdx];
            const towardPair = _drOrtho(bPair.x - aPair.x, bPair.y - aPair.y, bPair.z - aPair.z, tv);
            if (towardPair) {
                pairSide = [
                    towardPair[1] * tv[2] - towardPair[2] * tv[1],
                    towardPair[2] * tv[0] - towardPair[0] * tv[2],
                    towardPair[0] * tv[1] - towardPair[1] * tv[0],
                ];
            }
        }
        const hasPairFrame = !!pairSide;
        if (pairSide) s = pairSide;
        if (!s) {
            if (pairIdx >= 0 && pairIdx < n) {
                const a = rotated[lo + k], b = rotated[pairIdx];
                const pv = _drOrtho(b.x - a.x, b.y - a.y, b.z - a.z, tv);
                if (pv) {
                    s = [
                        pv[1] * tv[2] - pv[2] * tv[1],
                        pv[2] * tv[0] - pv[0] * tv[2],
                        pv[0] * tv[1] - pv[1] * tv[0],
                    ];
                }
            }
            if (!s) {
                const sv0 = sides[k];
                s = _drOrtho(sv0[0], sv0[1], sv0[2], tv);
            }
            if (!s) { prevT = tv; continue; }
        } else if (prevT && !hasPairFrame) {
            const ax = prevT[1] * tv[2] - prevT[2] * tv[1];
            const ay = prevT[2] * tv[0] - prevT[0] * tv[2];
            const az = prevT[0] * tv[1] - prevT[1] * tv[0];
            const sn = len3(ax, ay, az);
            if (sn > 1e-9) {
                const ux = ax / sn, uy = ay / sn, uz = az / sn;
                const ang = Math.atan2(sn, prevT[0] * tv[0] + prevT[1] * tv[1] + prevT[2] * tv[2]);
                const ca = Math.cos(ang), sa = Math.sin(ang);
                const dt = ux * s[0] + uy * s[1] + uz * s[2];
                const cx = uy * s[2] - uz * s[1];
                const cy = uz * s[0] - ux * s[2];
                const cz = ux * s[1] - uy * s[0];
                s = [
                    s[0] * ca + cx * sa + ux * dt * (1 - ca),
                    s[1] * ca + cy * sa + uy * dt * (1 - ca),
                    s[2] * ca + cz * sa + uz * dt * (1 - ca),
                ];
            }
            const o = _drOrtho(s[0], s[1], s[2], tv);
            if (o) s = o;
        }
        if (naTrack > 0 && !hasPairFrame) {
            const j2 = pairOf[lo + k];
            if (j2 >= 0 && j2 < n) {
                const a2 = rotated[lo + k], b2 = rotated[j2];
                const tgt = _drBaseDirAt(lo + k, tv, n, lo, hi, span, cyclic, pairOf, naPos, baseFramesRot, positionTypes);
                const pv2 = tgt
                    ? _drOrtho(tgt[0], tgt[1], tgt[2], tv)
                    : _drOrtho(b2.x - a2.x, b2.y - a2.y, b2.z - a2.z, tv);
                if (pv2) {
                    let gx = pv2[1] * tv[2] - pv2[2] * tv[1];
                    let gy = pv2[2] * tv[0] - pv2[0] * tv[2];
                    let gz = pv2[0] * tv[1] - pv2[1] * tv[0];
                    const gl = Math.sqrt(gx * gx + gy * gy + gz * gz);
                    if (gl > 1e-6) {
                        gx /= gl; gy /= gl; gz /= gl;
                        const cosA = Math.max(-1, Math.min(1, s[0] * gx + s[1] * gy + s[2] * gz));
                        const crx = s[1] * gz - s[2] * gy;
                        const cry = s[2] * gx - s[0] * gz;
                        const crz = s[0] * gy - s[1] * gx;
                        const sinA = crx * tv[0] + cry * tv[1] + crz * tv[2];
                        const ang = Math.atan2(sinA, cosA) * naTrack;
                        const ca2 = Math.cos(ang), sa2 = Math.sin(ang);
                        const dt2 = tv[0] * s[0] + tv[1] * s[1] + tv[2] * s[2];
                        const kx = tv[1] * s[2] - tv[2] * s[1];
                        const ky = tv[2] * s[0] - tv[0] * s[2];
                        const kz = tv[0] * s[1] - tv[1] * s[0];
                        const o2 = _drOrtho(
                            s[0] * ca2 + kx * sa2 + tv[0] * dt2 * (1 - ca2),
                            s[1] * ca2 + ky * sa2 + tv[1] * dt2 * (1 - ca2),
                            s[2] * ca2 + kz * sa2 + tv[2] * dt2 * (1 - ca2),
                            tv,
                        );
                        if (o2) s = o2;
                    }
                }
            }
        }
        if (k > 0 && sides[k - 1] && !hasPairFrame) {
            const pS = sides[k - 1];
            const cs = Math.max(-1, Math.min(1, pS[0] * s[0] + pS[1] * s[1] + pS[2] * s[2]));
            const turn = Math.acos(cs);
            if (turn > NA_TWIST_MAX) {
                const sgn = (tv[0] * (pS[1] * s[2] - pS[2] * s[1])
                    + tv[1] * (pS[2] * s[0] - pS[0] * s[2])
                    + tv[2] * (pS[0] * s[1] - pS[1] * s[0])) < 0 ? -1 : 1;
                const a2 = sgn * NA_TWIST_MAX;
                const ca3 = Math.cos(a2), sa3 = Math.sin(a2);
                const dt3 = tv[0] * pS[0] + tv[1] * pS[1] + tv[2] * pS[2];
                const kx3 = tv[1] * pS[2] - tv[2] * pS[1];
                const ky3 = tv[2] * pS[0] - tv[0] * pS[2];
                const kz3 = tv[0] * pS[1] - tv[1] * pS[0];
                const capped = _drOrtho(
                    pS[0] * ca3 + kx3 * sa3 + tv[0] * dt3 * (1 - ca3),
                    pS[1] * ca3 + ky3 * sa3 + tv[1] * dt3 * (1 - ca3),
                    pS[2] * ca3 + kz3 * sa3 + tv[2] * dt3 * (1 - ca3),
                    tv,
                );
                if (capped) s = capped;
            }
        }
        sides[k] = s;
        naFrames[lo + k] = { s: [s[0], s[1], s[2]], t: [tv[0], tv[1], tv[2]] };
        prevT = tv;
    }
    let finalSide = null;
    for (let k = 0; k < sides.length; k++) {
        let sv = sides[k];
        if (!sv) continue;
        if (finalSide && (sv[0] * finalSide[0] + sv[1] * finalSide[1] + sv[2] * finalSide[2]) < 0) {
            sv = [-sv[0], -sv[1], -sv[2]];
            sides[k] = sv;
        }
        finalSide = sv;
        const f = naFrames[lo + k];
        if (f) f.s = [sv[0], sv[1], sv[2]];
        if (renderer._naDebug && f) {
            (renderer._naFrame || (renderer._naFrame = {}))[lo + k] = {
                s: [sv[0], sv[1], sv[2]],
                t: [f.t[0], f.t[1], f.t[2]],
                p: [rotated[lo + k].x, rotated[lo + k].y, rotated[lo + k].z],
                j: pairOf[lo + k],
            };
        }
    }
}

function _drElRunsAlign(sides, lo, hi, span, cyclic, sec, sheetSides) {
    const seen = new Uint8Array(span);
    const elems = [];
    for (let i = lo; i <= hi; i++) {
        if (!(sec[i] === 'H' || (sec[i] === 'E' && sheetSides && sheetSides[i])) || seen[i - lo]) continue;
        let s0 = i;
        if (cyclic) {
            let g = 0;
            while (g++ < span) {
                const pw = _drWrapIdx(s0 - 1, lo, hi, span, true);
                if (!(sec[pw] === 'H' || (sec[pw] === 'E' && sheetSides && sheetSides[pw]))) break;
                s0 = pw;
            }
        } else {
            while (s0 > lo) {
                const pw = s0 - 1;
                if (!(sec[pw] === 'H' || (sec[pw] === 'E' && sheetSides && sheetSides[pw]))) break;
                s0 = pw;
            }
        }
        const list = [];
        let j = s0;
        let g = 0;
        while ((sec[j] === 'H' || (sec[j] === 'E' && sheetSides && sheetSides[j])) && !seen[j - lo] && g++ <= span) {
            seen[j - lo] = 1;
            list.push(j);
            if (!cyclic && j >= hi) break;
            j = cyclic ? _drWrapIdx(j + 1, lo, hi, span, true) : j + 1;
        }
        if (list.length) elems.push(list);
    }
    for (let ei = 0; ei < elems.length; ei++) {
        const el = elems[ei];
        for (let k = 1; k < el.length; k++) {
            const a = sides[el[k - 1] - lo];
            const b = sides[el[k] - lo];
            if (!a || !b) continue;
            if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0) {
                sides[el[k] - lo] = [-b[0], -b[1], -b[2]];
            }
        }
    }
}

function _drBuildRunSides(lo, hi, span, cyclic, isProt, ctx) {
    const { sideOf, sheetSides, sec, n, rotated, pairOf, naPos, baseFramesRot, positionTypes, naFrames, renderer } = ctx;
    const sides = new Array(span);
    let firstDef = -1;
    for (let j = 0, i = lo; i <= hi; i++, j++) {
        const s = sideOf(i, lo, hi, cyclic);
        sides[j] = s;
        if (firstDef < 0 && s) firstDef = j;
    }
    if (firstDef > 0) {
        const defS = sides[firstDef];
        for (let j = 0; j < firstDef; j++) sides[j] = defS;
    }
    let prevSide = null;
    for (let j = 0; j < sides.length; j++) {
        let sv = sides[j] || prevSide || [0, 0, 1];
        if (prevSide && (sv[0] * prevSide[0] + sv[1] * prevSide[1] + sv[2] * prevSide[2]) < 0) {
            sv = [-sv[0], -sv[1], -sv[2]];
        }
        sides[j] = sv;
        prevSide = sv;
    }
    if (!isProt) {
        _drBuildNASides(sides, lo, hi, span, cyclic, n, rotated, pairOf, naPos, baseFramesRot, positionTypes, naFrames, renderer);
    }
    let fromSheet = null;
    if (isProt && sheetSides) {
        fromSheet = new Uint8Array(hi - lo + 1);
        let prevSh = null;
        for (let i = lo; i <= hi; i++) {
            const k = i - lo;
            const sv0 = sheetSides[i];
            if (!sv0) { prevSh = null; continue; }
            let sv = sv0;
            if (prevSh && (sv[0] * prevSh[0] + sv[1] * prevSh[1] + sv[2] * prevSh[2]) < 0) {
                sv = [-sv[0], -sv[1], -sv[2]];
            }
            sides[k] = sv;
            fromSheet[k] = 1;
            prevSh = sv;
        }
    }
    if (FLAT_SHEETS) {
        let src = null;
        for (let i = lo; i <= hi; i++) {
            if (sec[i] !== 'E') continue;
            if (fromSheet && fromSheet[i - lo]) continue;
            if (!src) src = sides.slice();
            let ax = 0, ay = 0, az = 0;
            for (let j = i - SHEET_SMOOTH; j <= i + SHEET_SMOOTH; j++) {
                if (j < lo || j > hi || sec[j] !== 'E') continue;
                const v = src[j - lo];
                ax += v[0]; ay += v[1]; az += v[2];
            }
            const m = len3(ax, ay, az);
            if (m > 1e-9) sides[i - lo] = [ax / m, ay / m, az / m];
        }
    }
    if (isProt) {
        _drElRunsAlign(sides, lo, hi, span, cyclic, sec, sheetSides);
    }
    return sides;
}

function _drHalfW(isProt, naWidthA, widthScale, WIDTHS, sec, lo, hi, span, cyclic, j) {
    if (!isProt) return naWidthA * widthScale;
    const t = sec[_drWrapIdx(j, lo, hi, span, cyclic)];
    return (WIDTHS[t] || WIDTHS.C) * widthScale;
}

function _drHalfT(rich, isProt, thickScale, hxRel, sec, lo, hi, span, cyclic, j) {
    if (!rich || !isProt) return thickScale;
    const t = sec[_drWrapIdx(j, lo, hi, span, cyclic)];
    const k = t === 'H' ? hxRel : (RICH_TH_REL[t] !== undefined ? RICH_TH_REL[t] : RICH_TH_REL.C);
    return thickScale * k;
}

function _drIsArrowInterval(arrowsOn, isProt, cyclic, lo, hi, span, sec, j) {
    if (!arrowsOn || !isProt) return false;
    if (cyclic) {
        if (j < lo || j > hi) return false;
        return sec[j] === 'E'
            && sec[_drWrapIdx(j + 1, lo, hi, span, true)] === 'E'
            && sec[_drWrapIdx(j + 2, lo, hi, span, true)] !== 'E';
    }
    return j >= lo && j + 1 <= hi
        && sec[j] === 'E' && sec[j + 1] === 'E'
        && (j + 2 > hi || sec[j + 2] !== 'E');
}

function _drSameElem(j, t, cyclic, lo, hi, closeSeg, bbSeg, colors, vis, isProt, sec) {
    if (cyclic) {
        if (j < lo || j > hi) return false;
        const jN = j === hi ? lo : j + 1;
        const sIdx = j === hi ? closeSeg : bbSeg[j];
        if (sIdx < 0 || !colors[sIdx]) return false;
        if (!vis(j) || !vis(jN)) return false;
        if (!isProt) return false;
        return sec[j] === t && sec[jN] === t;
    }
    if (j < lo || j >= hi) return false;
    const sIdx = bbSeg[j];
    if (sIdx < 0 || !colors[sIdx]) return false;
    if (!vis(j) || !vis(j + 1)) return false;
    if (!isProt) return false;
    return sec[j] === t && sec[j + 1] === t;
}

function _drFlushTubeRun(tubeRun, registerJoint, prims) {
    if (tubeRun && tubeRun.pts.length >= 2) {
        const pts = tubeRun.pts;
        const cuts = [0];
        for (let k = 1; k + 1 < pts.length; k++) {
            const dPrev = pts[k][2] - pts[k - 1][2];
            const dNext = pts[k + 1][2] - pts[k][2];
            if (dPrev !== 0 && dNext !== 0 && (dPrev > 0) !== (dNext > 0)) cuts.push(k);
        }
        cuts.push(pts.length - 1);
        for (let c = 0; c + 1 < cuts.length; c++) {
            const a0 = cuts[c];
            const e0 = cuts[c + 1];
            if (e0 <= a0) continue;
            const seg = pts.slice(a0, e0 + 1);
            let zs = 0, ps = 0;
            for (const q of seg) { zs += q[2]; ps += q[3]; }
            const prim = {
                kind: 'tube',
                pts: seg,
                gs0: tubeRun.i0 + (tubeRun.i1 - tubeRun.i0) * (a0 / Math.max(1, pts.length - 1)),
                ext: (a0 === 0 && e0 === pts.length - 1) ? tubeRun.ext : null,
                z: zs / seg.length,
                pe: ps / seg.length,
                c: tubeRun.c,
                tubeA: tubeRun.tubeA,
            };
            registerJoint(a0 === 0 ? (tubeRun.startKey || `R${tubeRun.i0}`) : `T${tubeRun.i0}_${a0}`, prim);
            registerJoint(e0 === pts.length - 1 ? (tubeRun.endKey || `R${tubeRun.i1}`) : `T${tubeRun.i0}_${e0}`, prim);
            prims.push(prim);
        }
    }
    return null;
}

function _drTanAtInto(at, lo, hi, span, cyclic, j, out) {
    const q1 = at(_drWrapIdx(j - 1, lo, hi, span, cyclic));
    const q2 = at(_drWrapIdx(j + 1, lo, hi, span, cyclic));
    if (!cyclic && j - 2 < lo && j + 3 <= hi) {
        const p0 = at(j), pa = at(j + 1), pb = at(j + 2), pc = at(j + 3);
        out[0] = HT1_A * (pa.x - p0.x) + HT1_B * (pb.x - p0.x) + HT1_C * (pc.x - p0.x);
        out[1] = HT1_A * (pa.y - p0.y) + HT1_B * (pb.y - p0.y) + HT1_C * (pc.y - p0.y);
        out[2] = HT1_A * (pa.z - p0.z) + HT1_B * (pb.z - p0.z) + HT1_C * (pc.z - p0.z);
        return;
    }
    if (!cyclic && j + 2 > hi && j - 3 >= lo) {
        const p0 = at(j), pa = at(j - 1), pb = at(j - 2), pc = at(j - 3);
        out[0] = -(HT1_A * (pa.x - p0.x) + HT1_B * (pb.x - p0.x) + HT1_C * (pc.x - p0.x));
        out[1] = -(HT1_A * (pa.y - p0.y) + HT1_B * (pb.y - p0.y) + HT1_C * (pc.y - p0.y));
        out[2] = -(HT1_A * (pa.z - p0.z) + HT1_B * (pb.z - p0.z) + HT1_C * (pc.z - p0.z));
        return;
    }
    const q0w = at(_drWrapIdx(j - 2, lo, hi, span, cyclic));
    const q3w = at(_drWrapIdx(j + 2, lo, hi, span, cyclic));
    out[0] = HTAN_A * (q2.x - q1.x) + HTAN_B * (q3w.x - q0w.x);
    out[1] = HTAN_A * (q2.y - q1.y) + HTAN_B * (q3w.y - q0w.y);
    out[2] = HTAN_A * (q2.z - q1.z) + HTAN_B * (q3w.z - q0w.z);
}

function _drSideTanAtInto(sides, lo, hi, span, cyclic, t0, j, out) {
    const q1 = sides[_drWrapIdx(j - 1, lo, hi, span, cyclic) - lo];
    const q2 = sides[_drWrapIdx(j + 1, lo, hi, span, cyclic) - lo];
    if (t0 === 'H') {
        const jl = j - lo;
        const nL = hi - lo;
        if (jl - 2 < 0 && jl + 3 <= nL) {
            const p0 = sides[jl], pa = sides[jl + 1], pb = sides[jl + 2], pc = sides[jl + 3];
            out[0] = HT1_A * (pa[0] - p0[0]) + HT1_B * (pb[0] - p0[0]) + HT1_C * (pc[0] - p0[0]);
            out[1] = HT1_A * (pa[1] - p0[1]) + HT1_B * (pb[1] - p0[1]) + HT1_C * (pc[1] - p0[1]);
            out[2] = HT1_A * (pa[2] - p0[2]) + HT1_B * (pb[2] - p0[2]) + HT1_C * (pc[2] - p0[2]);
            return;
        }
        if (jl + 2 > nL && jl - 3 >= 0) {
            const p0 = sides[jl], pa = sides[jl - 1], pb = sides[jl - 2], pc = sides[jl - 3];
            out[0] = -(HT1_A * (pa[0] - p0[0]) + HT1_B * (pb[0] - p0[0]) + HT1_C * (pc[0] - p0[0]));
            out[1] = -(HT1_A * (pa[1] - p0[1]) + HT1_B * (pb[1] - p0[1]) + HT1_C * (pc[1] - p0[1]));
            out[2] = -(HT1_A * (pa[2] - p0[2]) + HT1_B * (pb[2] - p0[2]) + HT1_C * (pc[2] - p0[2]));
            return;
        }
        const q0w = sides[_drWrapIdx(j - 2, lo, hi, span, cyclic) - lo];
        const q3w = sides[_drWrapIdx(j + 2, lo, hi, span, cyclic) - lo];
        out[0] = HTAN_A * (q2[0] - q1[0]) + HTAN_B * (q3w[0] - q0w[0]);
        out[1] = HTAN_A * (q2[1] - q1[1]) + HTAN_B * (q3w[1] - q0w[1]);
        out[2] = HTAN_A * (q2[2] - q1[2]) + HTAN_B * (q3w[2] - q0w[2]);
        return;
    }
    out[0] = 0.5 * (q2[0] - q1[0]);
    out[1] = 0.5 * (q2[1] - q1[1]);
    out[2] = 0.5 * (q2[2] - q1[2]);
}

function _drArrowSeamU(pa, pb, mA, mB, headFillsInterval, arrowBase, i, renderer) {
    let arrowU = 0.5;
    let headLen = 0;
    const SN = 16;
    const cum = _drArrowCum;
    const tmpP = _drTmpP;
    cum[0] = 0;
    let px = 0, py = 0, pz = 0;
    for (let k = 0; k <= SN; k++) {
        hermiteV(pa, pb, mA, mB, k / SN, tmpP);
        if (k > 0) {
            cum[k] = cum[k - 1] + len3(tmpP[0] - px, tmpP[1] - py, tmpP[2] - pz);
        }
        px = tmpP[0]; py = tmpP[1]; pz = tmpP[2];
    }
    const total = cum[SN];
    if (total > 1e-6) {
        headLen = headFillsInterval ? total : Math.min(total * 0.85, ARROW_LEN_A);
        if (headFillsInterval) {
            arrowU = 0;
        } else {
            const target = total - headLen;
            let k = SN;
            while (k > 0 && cum[k - 1] > target) k--;
            const c0 = cum[Math.max(0, k - 1)];
            const c1 = cum[k];
            const f = c1 > c0 ? (target - c0) / (c1 - c0) : 0;
            arrowU = Math.min(0.98, Math.max(0.02, (k - 1 + f) / SN));
        }
    }
    if (renderer._arrowProbe) {
        renderer._arrowProbe.push({
            i,
            len: +headLen.toFixed(4),
            w: +(arrowBase * RICH_ARROW_W).toFixed(4),
            u: +arrowU.toFixed(4),
            interval: +total.toFixed(4),
        });
    }
    return arrowU;
}

function _drBuildUs(nsub0, arrowHead, dupSeam, dupRim, arrowU) {
    const us = _drUs;
    us.length = 0;
    let seamIdx = -1;
    let rimIdx = -1;
    if (dupSeam || dupRim) {
        const dups = (dupSeam ? 1 : 0) + (dupRim ? 1 : 0);
        const seg = nsub0 - dups;
        const list = _drTmpList;
        list.length = 0;
        let seamPos = -1;
        if (dupSeam) {
            const shaftN = Math.max(1, Math.floor(seg / 2));
            const barbN = seg - shaftN;
            for (let k = 0; k <= shaftN; k++) list.push(arrowU * k / shaftN);
            seamPos = list.length - 1;
            for (let k = 1; k <= barbN; k++) list.push(arrowU + (1 - arrowU) * k / barbN);
        } else {
            for (let k = 0; k <= seg; k++) list.push(k / seg);
        }
        for (let k = 0; k < list.length; k++) {
            if (k === 0 && dupRim) { rimIdx = us.length; us.push(0); }
            us.push(list[k]);
            if (k === seamPos) { seamIdx = us.length - 1; us.push(list[k]); }
        }
        if (arrowHead && seamIdx < 0 && rimIdx >= 0) seamIdx = rimIdx;
    } else if (arrowHead) {
        us.push(0);
        seamIdx = 0;
        for (let k = 0; k < nsub0; k++) us.push(k / (nsub0 - 1));
    } else {
        for (let k = 0; k <= nsub0; k++) us.push(k / nsub0);
    }
    _drSeamIdx = seamIdx;
    _drRimIdx = rimIdx;
    return us.length - 1;
}

function _drInitSlerpAngles(s1, s2, naSlerp) {
    _stNaFa = 0;
    _stNaFs = 0;
    if (!naSlerp) return;
    let fd = s1[0] * s2[0] + s1[1] * s2[1] + s1[2] * s2[2];
    if (fd > 1) fd = 1; else if (fd < -1) fd = -1;
    _stNaFa = Math.acos(fd);
    _stNaFs = Math.sin(_stNaFa);
}

function _drEvalStationCore(
    pa, pb, mA, mB, nTanA, nTanB, s1, s2, q0, naSlerp,
    profiled, hw, ht, hwA, hwB, htA, htB,
    arrowHead, arrowBase, arrowU, tipHW, startStep, dupRim, nsub0, hwRim, htRim,
    u, sk, seamIdx, rimIdx
) {
    const afterSeam = arrowHead && sk > seamIdx;
    const atRim = rimIdx >= 0 && sk === rimIdx;
    hermiteV(pa, pb, mA, mB, u, q0);
    const t2 = u * u, t3 = t2 * u;
    const d00 = 6 * t2 - 6 * u, d10 = 3 * t2 - 4 * u + 1, d01 = -6 * t2 + 6 * u, d11 = 3 * t2 - 2 * u;
    const tx = d00 * pa.x + d10 * mA[0] + d01 * pb.x + d11 * mB[0];
    const ty = d00 * pa.y + d10 * mA[1] + d01 * pb.y + d11 * mB[1];
    const tz = d00 * pa.z + d10 * mA[2] + d01 * pb.z + d11 * mB[2];
    const tm = len3(tx, ty, tz) || 1;
    let nx, ny, nz;
    if (naSlerp) {
        let fw0 = 1 - u, fw1 = u;
        if (_stNaFs > 1e-6) {
            fw0 = Math.sin((1 - u) * _stNaFa) / _stNaFs;
            fw1 = Math.sin(u * _stNaFa) / _stNaFs;
        }
        nx = fw0 * s1[0] + fw1 * s2[0];
        ny = fw0 * s1[1] + fw1 * s2[1];
        nz = fw0 * s1[2] + fw1 * s2[2];
        const td = (nx * tx + ny * ty + nz * tz) / (tm * tm);
        nx -= tx * td; ny -= ty * td; nz -= tz * td;
        const nl = len3(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
    } else {
        const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + u, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
        nx = h00 * s1[0] + h10 * nTanA[0] + h01 * s2[0] + h11 * nTanB[0];
        ny = h00 * s1[1] + h10 * nTanA[1] + h01 * s2[1] + h11 * nTanB[1];
        nz = h00 * s1[2] + h10 * nTanA[2] + h01 * s2[2] + h11 * nTanB[2];
        const m0 = len3(nx, ny, nz) || 1;
        nx /= m0; ny /= m0; nz /= m0;
    }
    let bx = ty * nz - tz * ny;
    let by = tz * nx - tx * nz;
    let bz = tx * ny - ty * nx;
    const bm = len3(bx, by, bz) || 1;
    const ubx = bx / bm, uby = by / bm, ubz = bz / bm;
    let hwU = hw, htU = ht;
    if (profiled) {
        const uu = u * u * (3 - 2 * u);
        hwU = hwA + (hwB - hwA) * uu;
        htU = htA + (htB - htA) * uu;
    }
    if (arrowHead) {
        const v = afterSeam ? (u - arrowU) / (1 - arrowU) : 0;
        hwU = afterSeam ? arrowBase * RICH_ARROW_W + (tipHW - arrowBase * RICH_ARROW_W) * v : arrowBase;
    }
    if (atRim) { hwU = hwRim; htU = htRim; }
    else if (startStep && !dupRim) {
        const uv = Math.min(1, u * nsub0);
        const uu = uv * uv * (3 - 2 * uv);
        hwU = hwRim + (hwU - hwRim) * uu;
        htU = htRim + (htU - htRim) * uu;
    }
    bx = ubx * htU; by = uby * htU; bz = ubz * htU;
    const wx = nx * hwU, wy = ny * hwU, wz = nz * hwU;
    _stTx = tx; _stTy = ty; _stTz = tz; _stTm = tm;
    _stNx = nx; _stNy = ny; _stNz = nz;
    _stUbx = ubx; _stUby = uby; _stUbz = ubz;
    _stHw = hwU; _stHt = htU;
    _stC0x = q0[0] + wx + bx; _stC0y = q0[1] + wy + by; _stC0z = q0[2] + wz + bz;
    _stC1x = q0[0] + wx - bx; _stC1y = q0[1] + wy - by; _stC1z = q0[2] + wz - bz;
    _stC2x = q0[0] - wx + bx; _stC2y = q0[1] - wy + by; _stC2z = q0[2] - wz + bz;
    _stC3x = q0[0] - wx - bx; _stC3y = q0[1] - wy - by; _stC3z = q0[2] - wz - bz;
}

function _drEvalStationsGpu(
    pa, pb, mA, mB, nTanA, nTanB, s1, s2, kvx, kvy, kvz, q0, naSlerp,
    profiled, hw, ht, hwA, hwB, htA, htB,
    arrowHead, arrowBase, arrowU, tipHW, startStep, dupRim, nsub0, hwRim, htRim,
    persp, fl, scale, us, nsub, seamIdx, rimIdx, centres
) {
    _grEnsure(nsub + 1);
    _drInitSlerpAngles(s1, s2, naSlerp);
    let stWriteIdx = 0;
    for (let sk = 0; sk <= nsub; sk++) {
        _drEvalStationCore(
            pa, pb, mA, mB, nTanA, nTanB, s1, s2, q0, naSlerp,
            profiled, hw, ht, hwA, hwB, htA, htB,
            arrowHead, arrowBase, arrowU, tipHW, startStep, dupRim, nsub0, hwRim, htRim,
            us[sk], sk, seamIdx, rimIdx
        );
        const c0x = _stC0x, c0y = _stC0y, c0z = _stC0z;
        const c1x = _stC1x, c1y = _stC1y, c1z = _stC1z;
        const c2x = _stC2x, c2y = _stC2y, c2z = _stC2z;
        const c3x = _stC3x, c3y = _stC3y, c3z = _stC3z;
        if (persp && (fl - c0z <= 0.1 || fl - c1z <= 0.1 || fl - c2z <= 0.1 || fl - c3z <= 0.1)) return -1;
        const nx = _stNx, ny = _stNy, nz = _stNz;
        const ubx = _stUbx, uby = _stUby, ubz = _stUbz;
        let vx = 0, vy = 0, vz = 1;
        if (persp) {
            vx = -q0[0]; vy = -q0[1]; vz = fl - q0[2];
            const vm = len3(vx, vy, vz) || 1;
            vx /= vm; vy /= vm; vz /= vm;
        }
        const k = stWriteIdx++;
        const rb = k * 12;
        _grStRot[rb] = c0x; _grStRot[rb + 1] = c0y; _grStRot[rb + 2] = c0z;
        _grStRot[rb + 3] = c1x; _grStRot[rb + 4] = c1y; _grStRot[rb + 5] = c1z;
        _grStRot[rb + 6] = c2x; _grStRot[rb + 7] = c2y; _grStRot[rb + 8] = c2z;
        _grStRot[rb + 9] = c3x; _grStRot[rb + 10] = c3y; _grStRot[rb + 11] = c3z;
        const fb = k * 9;
        const invTm = 1 / _stTm;
        const utx = _stTx * invTm, uty = _stTy * invTm, utz = _stTz * invTm;
        _grStFr[fb] = ubx; _grStFr[fb + 1] = uby; _grStFr[fb + 2] = ubz;
        _grStFr[fb + 3] = nx; _grStFr[fb + 4] = ny; _grStFr[fb + 5] = nz;
        _grStFr[fb + 6] = utx; _grStFr[fb + 7] = uty; _grStFr[fb + 8] = utz;
        const db = k * 6;
        _grStDots[db] = nx * vx + ny * vy + nz * vz;
        _grStDots[db + 1] = ubx * vx + uby * vy + ubz * vz;
        _grStDots[db + 2] = utx * vx + uty * vy + utz * vz;
        _grStDots[db + 3] = ubx * kvx + uby * kvy + ubz * kvz;
        _grStDots[db + 4] = ubx * LIGHT[0] + uby * LIGHT[1] + ubz * LIGHT[2];
        _grStDots[db + 5] = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2];
        let dx, dy;
        if (persp) {
            const pe0 = fl / (fl - c0z), pe1 = fl / (fl - c1z);
            dx = (c0x * pe0 - c1x * pe1) * scale;
            dy = (c1y * pe1 - c0y * pe0) * scale;
        } else {
            dx = (c0x - c1x) * scale;
            dy = (c1y - c0y) * scale;
        }
        const dz = c0z - c1z;
        _grStThin[k] = (dx * dx + dy * dy + dz * dz <= 0.0004) ? 1 : 0;
        if (centres) centres.push([q0[0], q0[1], q0[2]]);
    }
    return stWriteIdx;
}

function _drEvalStations2D(
    pa, pb, mA, mB, nTanA, nTanB, s1, s2, kvx, kvy, kvz, q0, naSlerp,
    profiled, hw, ht, hwA, hwB, htA, htB,
    arrowHead, arrowBase, arrowU, tipHW, startStep, dupRim, nsub0, hwRim, htRim,
    persp, fl, project, us, nsub, seamIdx, rimIdx, centres, frameProbe,
    Lp, Lm, Rp, Rm, oN, oB, oT, oK, oLb, oLn, oLt, mUb, mWa, mT, mHalf
) {
    _drInitSlerpAngles(s1, s2, naSlerp);
    let zSum = 0;
    for (let sk = 0; sk <= nsub; sk++) {
        _drEvalStationCore(
            pa, pb, mA, mB, nTanA, nTanB, s1, s2, q0, naSlerp,
            profiled, hw, ht, hwA, hwB, htA, htB,
            arrowHead, arrowBase, arrowU, tipHW, startStep, dupRim, nsub0, hwRim, htRim,
            us[sk], sk, seamIdx, rimIdx
        );
        const c0 = project(_stC0x, _stC0y, _stC0z);
        const c1 = project(_stC1x, _stC1y, _stC1z);
        const c2 = project(_stC2x, _stC2y, _stC2z);
        const c3 = project(_stC3x, _stC3y, _stC3z);
        if (!c0 || !c1 || !c2 || !c3) return NaN;
        const tx = _stTx, ty = _stTy, tz = _stTz, tm = _stTm;
        const nx = _stNx, ny = _stNy, nz = _stNz;
        const ubx = _stUbx, uby = _stUby, ubz = _stUbz;
        let vx = 0, vy = 0, vz = 1;
        if (persp) {
            vx = -q0[0]; vy = -q0[1]; vz = fl - q0[2];
            const vm = len3(vx, vy, vz) || 1;
            vx /= vm; vy /= vm; vz /= vm;
        }
        Lp.push(c0); Lm.push(c1); Rp.push(c2); Rm.push(c3);
        oN.push(nx * vx + ny * vy + nz * vz);
        oB.push(ubx * vx + uby * vy + ubz * vz);
        oT.push((tx * vx + ty * vy + tz * vz) / tm);
        oK.push(ubx * kvx + uby * kvy + ubz * kvz);
        oLb.push(ubx * LIGHT[0] + uby * LIGHT[1] + ubz * LIGHT[2]);
        oLn.push(nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
        oLt.push((tx * LIGHT[0] + ty * LIGHT[1] + tz * LIGHT[2]) / tm);
        if (frameProbe) {
            mUb.push([ubx, uby, ubz]);
            mWa.push([nx, ny, nz]);
            mT.push([tx / tm, ty / tm, tz / tm]);
            mHalf.push([_stHw, _stHt, 0]);
        }
        if (centres) centres.push([q0[0], q0[1], q0[2]]);
        zSum += (c0[2] + c1[2] + c2[2] + c3[2]) * 0.25;
    }
    return zSum;
}

function _drBuildCutSet(renderer, nsub, seamIdx, oB, oN) {
    const cutSet = _drCutSet;
    cutSet.length = 0;
    const cutMode = renderer._cuts || 'quarter';
    if (cutMode === 'none') {
        cutSet.push(0, nsub);
    } else if (cutMode === 'half' || nsub < 4) {
        cutSet.push(0, Math.max(1, Math.floor(nsub / 2)), nsub);
    } else {
        const q1 = Math.max(1, Math.floor(nsub / 4));
        const q2c = Math.max(q1 + 1, Math.floor(nsub / 2));
        const q3 = Math.max(q2c + 1, Math.floor((3 * nsub) / 4));
        cutSet.push(0, q1, q2c, q3, nsub);
    }
    let needSort = false;
    if (renderer._noFoldCuts !== true) {
        if (typeof window !== 'undefined') _DBG.foldCutScans = (_DBG.foldCutScans || 0) + 1;
        for (let k = 1; k < nsub; k++) {
            if ((oB[k - 1] < 0) !== (oB[k] < 0) || (oN[k - 1] < 0) !== (oN[k] < 0)) {
                cutSet.push(k);
                needSort = true;
                if (typeof window !== 'undefined') _DBG.foldCutsFound = (_DBG.foldCutsFound || 0) + 1;
            }
        }
    }
    if (seamIdx > 0) { cutSet.push(seamIdx); needSort = true; }
    let midCut = -1;
    let bestD = Infinity;
    const halfNsub = nsub * 0.5;
    for (let ci = 0; ci < cutSet.length; ci++) {
        const c = cutSet[ci];
        if (c <= 0 || c >= nsub) continue;
        const d = Math.abs(c - halfNsub);
        if (d < bestD) { bestD = d; midCut = c; }
    }
    if (midCut < 0) {
        midCut = Math.max(1, Math.min(nsub - 1, Math.round(halfNsub)));
        cutSet.push(midCut);
        needSort = true;
    }
    if (needSort) cutSet.sort((a, b) => a - b);
    return midCut;
}

function _drEmitGpuRibPieces(
    gpuRibCap, stWriteIdx, cutSet, midCut, nsub, ssCls, squareLoop,
    seamIdx, capStartV, capEndV, col, colFar, ovI, ovN, i, segIdx
) {
    const stBase = gpuRibCap.pushStations(_grStRot, _grStFr, _grStDots, _grStThin, stWriteIdx);
    const ssCode = ssCls === 'H' ? 1 : (ssCls === 'E' ? 2 : 0);
    const sqBit = squareLoop ? 32 : 0;
    const seamAbs = seamIdx > 0 ? seamIdx : -1;
    for (let ci = 0; ci + 1 < cutSet.length; ci++) {
        const a0 = cutSet[ci];
        const e0 = cutSet[ci + 1];
        if (e0 <= a0) continue;
        const far = a0 >= midCut;
        const pieceCol = far ? colFar : col;
        const halfSlot = far ? 2 : 1;
        const pieceOv = far ? ovN : ovI;
        const nsPiece = e0 - a0 + 1;
        let nSum = 0, bSum = 0, tSum = 0, kSum = 0, lbSum = 0, lnSum = 0;
        for (let sk = a0; sk <= e0; sk++) {
            const db = sk * 6;
            nSum += _grStDots[db];
            bSum += _grStDots[db + 1];
            tSum += _grStDots[db + 2];
            kSum += _grStDots[db + 3];
            lbSum += _grStDots[db + 4];
            lnSum += _grStDots[db + 5];
        }
        const invN = 1 / nsPiece;
        const capStartB = (a0 === 0 && capStartV) ? 1 : 0;
        const capEndB = (e0 === nsub && capEndV) ? 2 : 0;
        const s0B = (seamIdx > 0 && a0 === seamIdx) ? 4 : 0;
        const s1B = (seamIdx > 0 && e0 === seamIdx) ? 8 : 0;
        const coB = pieceOv ? 16 : 0;
        const flags = capStartB | capEndB | s0B | s1B | coB | sqBit | (ssCode << 6);
        gpuRibCap.pushPiece(
            stBase + a0, nsPiece,
            Math.round(i + a0 / nsub),
            segIdx * 3 + halfSlot, segIdx * 3,
            seamAbs, a0, flags,
            pieceCol.r, pieceCol.g, pieceCol.b,
            kSum * invN, bSum * invN, lbSum * invN,
            tSum * invN, nSum * invN, lnSum * invN
        );
    }
}

function _drEmit2DRibPrims(
    cutSet, midCut, nsub, ssCls, squareLoop, arrowHead, seamIdx,
    capStartV, capEndV, col, colFar, ovI, ovN, i, iN, segIdx, zShade,
    frameProbe, Lp, Lm, Rp, Rm, oN, oB, oT, oK, oLb, oLn, oLt,
    mUb, mWa, mT, mHalf, registerJoint, prims, inkKept, emitSlabInk, selInk, rich
) {
    for (let ci = 0; ci + 1 < cutSet.length; ci++) {
        const a0 = cutSet[ci];
        const e0 = cutSet[ci + 1];
        if (e0 <= a0) continue;
        let zSeg = 0;
        for (let k = a0; k <= e0; k++) {
            zSeg += (Lp[k][2] + Lm[k][2] + Rp[k][2] + Rm[k][2]) / 4;
        }
        const zSort = zSeg / (e0 - a0 + 1);
        const far = a0 >= midCut;
        const pieceCol = far ? colFar : col;
        const halfSlot = far ? 2 : 1;
        const pieceOv = far ? ovN : ovI;
        const prim = {
            kind: 'rib',
            squareLoop,
            ss: ssCls,
            co: !!pieceOv,
            arrow: arrowHead,
            seam0: seamIdx > 0 && a0 === seamIdx,
            seam1: seamIdx > 0 && e0 === seamIdx,
            seamA: seamIdx > 0 ? seamIdx : -1,
            st0: a0,
            Lp: Lp.slice(a0, e0 + 1),
            Lm: Lm.slice(a0, e0 + 1),
            Rp: Rp.slice(a0, e0 + 1),
            Rm: Rm.slice(a0, e0 + 1),
            oN: oN.slice(a0, e0 + 1),
            oB: oB.slice(a0, e0 + 1),
            oT: oT.slice(a0, e0 + 1),
            oK: oK.slice(a0, e0 + 1),
            oLb: oLb.slice(a0, e0 + 1),
            oLn: oLn.slice(a0, e0 + 1),
            oLt: oLt.slice(a0, e0 + 1),
            ub: frameProbe ? mUb.slice(a0, e0 + 1) : undefined,
            half: frameProbe ? mHalf.slice(a0, e0 + 1) : undefined,
            wa: frameProbe ? mWa.slice(a0, e0 + 1) : undefined,
            tv: frameProbe ? mT.slice(a0, e0 + 1) : undefined,
            z: zSort,
            zShade,
            c: pieceCol,
            ci: frameProbe ? segIdx : undefined,
            ciPalette: frameProbe ? true : undefined,
            ciHalf: frameProbe ? halfSlot : undefined,
            capStart: a0 === 0 && capStartV,
            capEnd: e0 === nsub && capEndV,
            gs0: i + a0 / nsub,
            gsStep: 1 / nsub,
        };
        if (a0 === 0) registerJoint(`R${i}`, prim);
        if (e0 === nsub) registerJoint(`R${iN}`, prim);
        prims.push(prim);
    }
    if (inkKept) {
        emitSlabInk(Lp, Lm, Rp, Rm, oN, oB, oK, col,
            !!(selInk && (selInk.has(i) || selInk.has(iN))), i,
            squareLoop || !rich, true);
    }
}

function _drEmitTubeInterval(
    tubeRun, i, iN, lo, hi, span, cyclic, isProt, widthScale,
    at, project, q0, col, colFar, registerJoint, prims
) {
    const p0 = at(_drWrapIdx(i - 1, lo, hi, span, cyclic));
    const p1 = at(i);
    const p2 = at(iN);
    const p3 = at(_drWrapIdx(i + 2, lo, hi, span, cyclic));
    const sub = subFloor(isProt ? SUB : NA_SUB);
    const halfSteps = Math.max(1, Math.round(sub / 2));
    const totalSteps = halfSteps * 2;
    const tubeA = (isProt ? LOOP_TUBE_A : NA_TUBE_A) * widthScale;
    const ptsA = [];
    const ptsB = [];
    for (let k = 0; k <= totalSteps; k++) {
        catmullV(p0, p1, p2, p3, k / totalSteps, q0);
        const A = project(q0[0], q0[1], q0[2]);
        if (!A) continue;
        if (k <= halfSteps) ptsA.push(A);
        if (k >= halfSteps) ptsB.push(A);
    }
    const appendHalf = (halfPts, halfCol, u0, u1, startKey, endKey) => {
        if (halfPts.length < 2) {
            if (tubeRun) tubeRun = _drFlushTubeRun(tubeRun, registerJoint, prims);
            return;
        }
        const sameCol = tubeRun && tubeRun.c && halfCol
            && tubeRun.c.r === halfCol.r && tubeRun.c.g === halfCol.g && tubeRun.c.b === halfCol.b;
        if (tubeRun && (!sameCol || tubeRun.tubeA !== tubeA || tubeRun.endKey !== startKey)) {
            tubeRun = _drFlushTubeRun(tubeRun, registerJoint, prims);
        }
        if (!tubeRun) {
            tubeRun = {
                pts: [], ext: [], zSum: 0, peSum: 0,
                c: halfCol, tubeA, i0: u0, i1: u0,
                startKey, endKey: startKey,
            };
        } else {
            halfPts = halfPts.slice(1);
        }
        for (let pi = 0; pi < halfPts.length; pi++) {
            const A = halfPts[pi];
            tubeRun.pts.push(A);
            tubeRun.zSum += A[2];
            tubeRun.peSum += A[3];
        }
        tubeRun.i1 = u1;
        tubeRun.endKey = endKey;
        tubeRun.ext = null;
    };
    const midKey = `M${i}`;
    appendHalf(ptsA, col, i, i + 0.5, `R${i}`, midKey);
    appendHalf(ptsB, colFar || col, i + 0.5, iN, midKey, `R${iN}`);
    return tubeRun;
}

function drawRun(runIdx, ctx) {
    const {
        arrowsOn, at, bbSeg, colors,
        cullSeg, emitSlabInk, fl, frameProbe, gpuRibCap, hasColorOverrides,
        inkKept, loopCont, loopSquare, naHalfT, naWidthA, persp,
        prims, project, protHalfT, protHalfW,
        protSide, q0, registerJoint, renderer, rich,
        runClose, runs, scale, sec, selInk,
        ssColor, ssPal, vis,
        resolvedCols, resolvedHalves, preResolved,
        widthScale, traceProbe,
    } = ctx;
        const [lo, hi] = runs[runIdx];
        if (hi <= lo) return;
        const isProt = ctx.positionTypes[lo] === 'P';
        // head-to-tail closure segment for this run, or -1
        const closeSeg = runClose[runIdx];
        const cyclic = closeSeg >= 0;
        // Neighbour lookup for the spline stencils. A ring has no ends, so
        // clamping at lo/hi would fold a neighbour onto the point itself
        // and flatten the curve at exactly the seam - the one interval the
        // clamp was never meant to describe. Wraps for a cyclic run and
        // clamps otherwise, so the linear path keeps its old behaviour.
        const span = hi - lo + 1;
        const sides = _drBuildRunSides(lo, hi, span, cyclic, isProt, ctx);
        if (renderer._sideProbe === null) renderer._sideProbe = {};
        if (renderer._sideProbe && isProt) {
            for (let j = lo; j <= hi; j++) {
                const sv = sides[j - lo];
                if (sv) renderer._sideProbe[j] = [sv[0], sv[1], sv[2]];
            }
        }
        const WIDTHS = rich ? RICH_HALF_A : SS_HALF_A;
        const thickScale = !isProt ? naHalfT
            : (renderer.cartoonThickness !== undefined
                ? renderer.cartoonThickness / 2 : RIBBON_TH_A);
        if (!isProt) ctx.naSlabHalfT = thickScale;
        const hxRel = (typeof renderer.cartoonHelixThRel === 'number'
            && renderer.cartoonHelixThRel >= 0)
            ? renderer.cartoonHelixThRel : RICH_TH_REL.H;
        if (isProt && protSide) {
            for (let j = lo; j <= hi; j++) {
                const sv = sides[j - lo];
                if (sv) protSide[j] = sv;
                protHalfT[j] = _drHalfT(rich, true, thickScale, hxRel, sec, lo, hi, span, cyclic, j);
                protHalfW[j] = _drHalfW(true, naWidthA, widthScale, WIDTHS, sec, lo, hi, span, cyclic, j);
            }
        }
        const arrowBase = (WIDTHS.E || SS_HALF_A.E) * widthScale;
        const nsub0 = subFloor(HELIX_SUB);
        const headAtFloor = nsub0 < 3;
        let tubeRun = null;

        // A CYCLIC run takes one extra step, from hi back to lo, so the
        // closure is built by the same ribbon code as every other interval
        // rather than drawn as a separate stick. iN is the next residue,
        // wrapping on that last step; the body below is otherwise unchanged
        // and simply never sees the seam as special.
        const lastStep = cyclic ? hi : hi - 1;
        for (let i = lo; i <= lastStep; i++) {
            const iN = (i === hi) ? lo : i + 1;
            const segIdx = (i === hi) ? closeSeg : bbSeg[i];
            if (segIdx < 0) { if (tubeRun) tubeRun = _drFlushTubeRun(tubeRun, registerJoint, prims); continue; }
            if (!vis(i) || !vis(iN)) { if (tubeRun) tubeRun = _drFlushTubeRun(tubeRun, registerJoint, prims); continue; }
            // SS COLOURING IS PER-INTERVAL, NOT PER-RESIDUE.
            // core/mol.js gives every segment the colour of ONE residue -
            // segInfo.origIndex, its first - which is fine for schemes that
            // vary smoothly along the chain but wrong for a scheme with
            // hard class boundaries. The interval spanning a strand's last
            // residue and the following loop residue inherited the strand's
            // green, so the loop leaving an arrow tip was always painted as
            // sheet. An interval belongs to an element only if BOTH of its
            // ends do; a transition interval is coil.
            // ... EXCEPT that a HELIX wins its transition intervals. A
            // strand stops dead at its arrow tip, so the interval leaving
            // the tip really is loop - that is the case this rule was
            // written for. A helix does not stop: the ribbon is still
            // spiralling across the interval that leaves it, and calling
            // that interval coil cut the spiral a residue early and left a
            // stub of loop colour on the end of every helix. So: both ends
            // agree -> that class; otherwise H if either end is H; else coil.
            const ssCls = isProt
                ? ((sec[i] === sec[iN]) ? sec[i]
                    : ((sec[i] === 'H' || sec[iN] === 'H') ? 'H' : 'C'))
                : 'C';
            // Is this interval's colour EXPLICIT (set by hand from the
            // selection tools or set_color) rather than coming from a mode?
            // Only asked when the object actually carries overrides, so the
            // usual path costs nothing.
            const ovI = hasColorOverrides && renderer.getColorOverride
                ? renderer.getColorOverride(i) : null;
            const ovN = hasColorOverrides && renderer.getColorOverride
                ? renderer.getColorOverride(iN) : null;
            // A COLOUR BELONGS TO A RESIDUE, BUT AN INTERVAL SPANS TWO.
            //
            // colors[segIdx] is getAtomColor(idx1) - a segment takes its
            // FIRST residue's colour - so colouring residue 5 painted the
            // ribbon from 5 to 6 and left 4 to 5 alone: a band the right
            // width but half a residue late, sitting between residues
            // rather than around the one that was picked. The ss-palette
            // path had the opposite fault, taking an override from EITHER
            // end, which painted both neighbouring intervals and made one
            // residue read as two.
            //
            // Both ends are resolved instead, and where they differ the
            // interval is cut at its midpoint (below) so each half takes
            // its own end's colour. A single coloured residue then runs
            // from the midpoint before it to the midpoint after it - one
            // residue's width, centred on the residue.
            let col = colors[segIdx];
            // 🔴 THE FAR HALF IS THE NEXT RESIDUE'S COLOUR, IN EVERY MODE.
            // `colors[segIdx]` is getAtomColor of the interval's FIRST
            // residue, and this used to default to the same value - so only
            // ss colouring and explicit overrides ever centred a colour on
            // its residue, and every MODE drew the band from i to i+1 instead
            // of from i-0.5 to i+0.5. `bbSeg[j]` is the segment joining j to
            // j+1 and it takes j's colour, so the neighbour's answer is an
            // array read; at the last residue of a chain there is no such
            // segment and the renderer is asked directly, which happens once
            // per chain rather than once per interval.
            const segFar = bbSeg[iN];
            let colFar = (segFar >= 0 ? colors[segFar] : null)
                || (renderer.getAtomColor ? renderer.getAtomColor(iN) : null)
                || col;
            if (ssColor && isProt) {
                // An explicit per-residue/chain colour BEATS the palette:
                // ss colouring is a mode, and a colour the user set by hand
                // (selection tools, or set_color from Python) is not. Without
                // this the palette overwrote it and manual colouring silently
                // did nothing in ss mode.
                //
                // 🔴 THE CLASS COLOUR COMES FROM resolveSegmentColors WHERE IT
                // RESOLVED ONE, and is computed here only when it did not -
                // which is when the object carries overrides, the case that has
                // to rebuild anyway. Two places deciding what colour a helix is
                // would drift, and the drift would be one interval at each
                // element boundary: visible, and easy to live with for months.
                const pal = (preResolved && preResolved[segIdx])
                    || ssPal[ssCls] || ssPal.C;
                col = ovI || pal || col;
                colFar = ovN || pal || colFar;
            } else if (hasColorOverrides) {
                // 🔴 THE OVERRIDE ON TOP, NOT THE WHOLE FAR COLOUR. This read
                // `colFar = renderer.getAtomColor(iN)`, which is the same
                // answer only where a segment's colour IS its first
                // residue's - and not in plddt/deepmind, where
                // `_calculatePlddtColors` gives a backbone segment the
                // AVERAGE of its two ends. So one manual colour anywhere
                // switched every OTHER interval from the averaged ramp to the
                // un-averaged one: 8,763 pixels against 834 on AF-Q5VSL9.
                //
                // 🔴 AND IT IS ASKED LIVE, which is why the branch is here at
                // all rather than deleted. `colors[]` carries an override
                // only once it has been RECOMPUTED, and a caller may set
                // `obj.color` and invalidate the segment cache without
                // touching `colorsNeedUpdate`. Same lookup
                // `resolveSegmentColors` applies on the repaint path, which
                // is what the two have to agree about.
                // tests/plddt_override.py and tests/gpu_recolour.py, one
                // mutation each.
                col = ovI || col;
                colFar = ovN || colFar;
            }
            // 🔴 `twoTone` IS GONE, AND ITS ABSENCE IS THE POINT. It asked
            // whether the two ends of this interval happen to have different
            // colours, and three things hung off the answer: whether to cut,
            // which colour each piece took, and which palette slot it read.
            // All three are now unconditional - the cut is one the interval
            // already has, each piece takes its own residue's colour, and the
            // slot names the half - so none of the geometry or the instance
            // rows depends on the colours any more, which is what keeps a
            // colour change a texture upload rather than a rebuild.
            // ...and into the published palette, base and both halves. Slot 0
            // is what an uncut piece reads and slot a/b are the two sides of a
            // cut, which is exactly how setPalette lays a segment out.
            if (resolvedCols && segIdx >= 0 && segIdx < resolvedCols.length) {
                resolvedCols[segIdx] = col;
                // UNCONDITIONALLY, because the slot a face reads is now
                // unconditional too: a face asking for slot 2 must find the
                // far residue's colour there whether or not it differs.
                resolvedHalves[segIdx] = { a: col, b: colFar };
            }
            if (!col) { if (tubeRun) tubeRun = _drFlushTubeRun(tubeRun, registerJoint, prims); continue; }
            // Offscreen: contributes nothing on screen and cannot occlude
            // anything that is - skip before building any geometry. Ends
            // the current tube run exactly like an invisible interval.
            if (cullSeg(at(i), at(iN))) { if (tubeRun) tubeRun = _drFlushTubeRun(tubeRun, registerJoint, prims); continue; }
            const t0 = isProt ? sec[i] : 'C';
            const t1 = isProt ? sec[iN] : 'C';
            const isElem = (t0 === 'H' || t0 === 'E') && t0 === t1;
            const squareLoop = (loopSquare || loopCont) && !isElem;
            const ribbon = isElem || squareLoop;
            const profiled = loopCont;

            if (ribbon) {
                if (tubeRun) tubeRun = _drFlushTubeRun(tubeRun, registerJoint, prims);
                // The whole interval is ONE strip primitive holding all its
                // subdivision stations. Edges stroke as continuous
                // polylines with round joins and the outline band is a
                // single polygon, where per-quad primitives left a seam
                // and a paint-order notch at every subdivision.
                // A junction interval has t0 = 'H' or 'E' but is being
                // drawn as a loop, so the width must come from the LOOP
                // entry, not from t0 - otherwise the stub leaving a helix
                // is drawn at full helix width.
                // A NUCLEIC RAIL IS A SQUARE SECTION, so its thickness and
                // its width are the same number - which is why the Thickness
                // control never appeared to reach it. For nucleic that one
                // number is naHalfT, so the rail has the body a duplex
                // backbone needs instead of the 0.42 coil half-width it
                // inherited from protein loops.
                // ...floored at the coil half-width it used to have, so a
                // rail keeps its WIDTH when the thickness goes to zero.
                // Without the floor a flat preset took the whole section to
                // nothing and the nucleic backbone disappeared: thickness 0
                // means flat, not absent.
                const hw = (!isProt ? Math.max(SS_HALF_A.C, naHalfT)
                    : (squareLoop ? SS_HALF_A.C : SS_HALF_A[t0]))
                    * widthScale;
                // Profile endpoints for this interval. halfW/halfT are
                // keyed on the RESIDUE, not the interval, so the value at
                // a shared residue is identical from both sides and the
                // strip is C0 continuous across every interval boundary.
                // The interval FOLLOWING an arrowhead drops straight to
                // loop size instead of restarting at strand size.
                // Width is keyed on the residue, and a strand's last
                // residue is still 'E', so this interval used to begin at
                // full strand width - immediately after the head had
                // tapered to a point - and narrow again over one step. That
                // second taper is a triangle sitting right behind the tip,
                // which reads as a second arrowhead. Starting it at the
                // loop's own profile makes the loop leave the point at loop
                // size, with no ghost.
                const afterArrow = _drIsArrowInterval(arrowsOn, isProt, cyclic, lo, hi, span, sec, cyclic ? _drWrapIdx(i - 1, lo, hi, span, true) : i - 1);
                const beforeStrand = arrowsOn && isProt && iN <= hi
                    && sec[iN] === 'E' && sec[i] !== 'E';
                const iPrev = cyclic ? _drWrapIdx(i - 1, lo, hi, span, true) : i - 1;
                const startStep = arrowsOn && isProt && profiled
                    && sec[i] === 'E'
                    && (cyclic ? sec[iPrev] !== 'E'
                        : (i > lo && sec[i - 1] !== 'E'));
                const hwA = profiled
                    ? _drHalfW(isProt, naWidthA, widthScale, WIDTHS, sec, lo, hi, span, cyclic, afterArrow ? iN : i) : hw;
                const hwB = profiled
                    ? _drHalfW(isProt, naWidthA, widthScale, WIDTHS, sec, lo, hi, span, cyclic, beforeStrand ? i : iN) : hw;
                const htA = profiled
                    ? _drHalfT(rich, isProt, thickScale, hxRel, sec, lo, hi, span, cyclic, afterArrow ? iN : i) : null;
                const htB = profiled
                    ? _drHalfT(rich, isProt, thickScale, hxRel, sec, lo, hi, span, cyclic, beforeStrand ? i : iN) : null;
                const tipStep = profiled && afterArrow && !startStep && !headAtFloor
                    && _drHalfT(rich, isProt, thickScale, hxRel, sec, lo, hi, span, cyclic, i) > 1e-6;
                const hwRim = startStep
                    ? _drHalfW(isProt, naWidthA, widthScale, WIDTHS, sec, lo, hi, span, cyclic, iPrev)
                    : (tipStep ? RICH_ARROW_TIP * widthScale : 0);
                const htRim = startStep
                    ? _drHalfT(rich, isProt, thickScale, hxRel, sec, lo, hi, span, cyclic, iPrev)
                    : (tipStep ? _drHalfT(rich, isProt, thickScale, hxRel, sec, lo, hi, span, cyclic, i) : null);
                const arrowHead = _drIsArrowInterval(arrowsOn, isProt, cyclic, lo, hi, span, sec, i);
                const iAfter = cyclic ? _drWrapIdx(iN + 1, lo, hi, span, true) : iN + 1;
                const tipHW = (arrowHead && headAtFloor && (cyclic || iAfter <= hi))
                    ? _drHalfW(isProt, naWidthA, widthScale, WIDTHS, sec, lo, hi, span, cyclic, iAfter) : RICH_ARROW_TIP * widthScale;
                const s1 = sides[i - lo];
                let s2 = sides[iN - lo];
                // BOWTIE GUARD. A strip whose two end sides point opposite
                // ways crosses itself - the corners swap and the interval
                // renders as an hourglass. Inside a run this cannot happen:
                // the continuity pass above walks lo..hi flipping each side
                // to agree with its predecessor. The closure interval is
                // the one pair that pass never compares, so whatever sign
                // the ring accumulates on its way round lands exactly here
                // (1YP8 model 2, where the two sheet frames themselves
                // agree to within 0.1 degree - it is the propagated sign,
                // not the frame, that is inverted). Flip it back for this
                // strip; a ring whose parity is genuinely odd still has to
                // put half a twist somewhere, but a smooth twist beats a
                // self-intersection.
                if (s1 && s2
                    && s1[0] * s2[0] + s1[1] * s2[1] + s1[2] * s2[2] < 0) {
                    s2 = [-s2[0], -s2[1], -s2[2]];
                }
                const pa = at(i);
                const pb = at(iN);
                // Ribbons have THICKNESS. An infinitely thin strip
                // projects to a degenerate sliver at tangency, and
                // everything downstream of that (fold detection, cusp
                // interpolation, cut curves, sliver modes, lobe ordering)
                // existed to patch around the degeneracy. A slab never
                // degenerates: at grazing you see its SIDE face, and the
                // silhouette is the pointwise outermost of four
                // well-defined corner curves - nothing to detect.
                //
                // Sampling comes from the Detail control alone (see
                // subFloor): the same subdivisions per residue at every
                // canvas size, zoom and rotation.
                // 🔴 ONE PATH FOR EVERY LETTER. This branched on `t0 === 'H'`
                // twice - here for the sampling and below for the tangent
                // stencil - and those two branches were the whole difference
                // between a helix and everything else. Everything downstream
                // is shared: the same corner curves, the same frames, the same
                // faces. A letter chose a CONSTRUCTION and then a profile;
                // now it chooses only a profile.
                //
                // 🔴 AND THAT IS WHAT MAKES THE LETTER MOVABLE. Two branches
                // meant two obstacles, both measured (tests/ss_axis.py and the
                // centre-line assertion in tests/cartoon_station.js):
                //
                //   * a helix carried more STATIONS per residue than a loop, so
                //     changing a letter changed the station, piece and face
                //     counts - 3, 2 and 4 for a single residue - and every one
                //     of those is a full rebuild;
                //   * and the two stencils put the centre line in different
                //     places, 0.3367 A apart over the same residues, so the
                //     ribbon JUMPED when a letter changed.
                //
                // With one path both read zero. An H <-> C flip moves +0
                // stations, +0 pieces, +0 faces, and pinning the assignment
                // moves the centre line by 0.0000 A - and that zero is now a
                // real one: the old test could only compare the ENDPOINTS
                // while the sample counts differed, and endpoints always match.
                //
                // It costs sampling: everything is at HELIX_SUB now, 823 ->
                // 1,021 stations on 3CHY and 449 -> 605 on 1UBQ. What it buys
                // besides the axis is that the loops stop faceting - they were
                // the ones sampled coarsely - which is visible.
                let dupSeam = arrowHead && nsub0 >= 3;
                let dupRim = (startStep && nsub0 >= (dupSeam ? 4 : 2)) || tipStep;
                // 🔴 AND WHERE IT CANNOT HAVE BOTH, THE BLUNT START WINS. A
                // two-residue strand is one interval that is its own start and
                // its own arrow, so it buys the rim's duplicate and the seam's
                // out of one budget. At Detail 4 it can afford both: a rim, a
                // shaft, a seam, a barb. At Detail 3 it could afford the SEAM
                // and not the rim, so the start fell back to the chamfer ramp -
                // and a chamfer running straight into the barbs with 1.3 A of
                // shaft between them does not read as an arrow, it reads as a
                // stubby pentagon. Taking the rim instead gives exactly what
                // the floor draws, which is a clean triangle: the rim's own
                // duplicate becomes the head's seam (see the station layout
                // below), the head fills the interval, and the extra
                // sub-interval Detail 3 has over Detail 2 just samples the
                // curve more finely.
                if (arrowHead && startStep && !(dupSeam && dupRim)) {
                    dupSeam = false;
                    dupRim = true;      // nsub0 is at least MIN_SUB (2)
                }
                // ...so a head has a shaft in front of it exactly when it has a
                // seam of its own to start at.
                const headFillsInterval = !dupSeam;
                // The helix-exact two-term stencil, for everything. It is a
                // smoothing filter fitted to a helix's 100 degrees a residue;
                // on a straight run it is very nearly linear, which is why the
                // strands do not move and the loops only get smoother.
                //
                // 🔴 AND THE OTHER STENCIL IS GONE, not disabled. Unifying the
                // two left `if (true) {` around the helix arm with the plain
                // central difference `0.5 * (q[j+1] - q[j-1])` stranded behind
                // it - five lines that cannot run, under a condition that
                // cannot be false, which reads like a switch somebody might
                // still flip. There is one stencil; this is it.
                _drTanAtInto(at, lo, hi, span, cyclic, i, _drMA);
                _drTanAtInto(at, lo, hi, span, cyclic, iN, _drMB);
                const mA = _drMA;
                const mB = _drMB;
                const arrowU = arrowHead
                    ? _drArrowSeamU(pa, pb, mA, mB, headFillsInterval, arrowBase, i, renderer)
                    : 0.5;
                const nTanA = _drNTanA;
                const nTanB = _drNTanB;
                if (isProt || !s1 || !s2) {
                    _drSideTanAtInto(sides, lo, hi, span, cyclic, t0, i, _drNTanA);
                    _drSideTanAtInto(sides, lo, hi, span, cyclic, t0, iN, _drNTanB);
                }
                // Concavity of the CENTERLINE (discrete second
                // difference, averaged over the interval ends): points
                // toward the inside of the local curve - for a helix,
                // toward the axis. This is what "inner face" means
                // geometrically; the +-b labels are an accident of the
                // side-vector seed and differ between helices. Nearly
                // straight strands have tiny curvature and the weight
                // fades the distinction out.
                let kvx = 0;
                let kvy = 0;
                let kvz = 0;
                {
                    const qm = at(_drWrapIdx(i - 1, lo, hi, span, cyclic));
                    const q1 = at(i);
                    const q2 = at(iN);
                    const qp = at(_drWrapIdx(i + 2, lo, hi, span, cyclic));
                    kvx = (qm.x + q2.x - 2 * q1.x + q1.x + qp.x - 2 * q2.x) / 2;
                    kvy = (qm.y + q2.y - 2 * q1.y + q1.y + qp.y - 2 * q2.y) / 2;
                    kvz = (qm.z + q2.z - 2 * q1.z + q1.z + qp.z - 2 * q2.z) / 2;
                    const km = len3(kvx, kvy, kvz);
                    // weight: full for helix-like curvature (~5 A per
                    // residue^2), zero for nearly straight strands
                    const kw = Math.min(1, Math.max(0, (km - 0.5) / 1.5));
                    if (km > 1e-9) {
                        kvx = (kvx / km) * kw;
                        kvy = (kvy / km) * kw;
                        kvz = (kvz / km) * kw;
                    }
                }
                // Slab corners at chain parameter u in [0, 1]: width
                // direction n (C1 Hermite - tangents shared across residue
                // boundaries, so the edges have no boundary kinks), face
                // normal b = tangent x n; corners = centre +-n*hw +-b*ht.
                // Thickness option: config.rendering.thickness (A,
                // total) via renderer.cartoonThickness; 0 = flat
                // single-sheet ribbons (the original look).
                // ABSOLUTE, not scaled by the Width slider: thickness
                // is its own option now, and coupling it to width made
                // the Width control appear to change thickness too.
                // Square section for loops: half-thickness == half-width,
                // so the slab is a square-section tube and reads as a
                // loop rather than a flattened ribbon. Helices and
                // strands keep the user's thickness setting.
                // A NUCLEIC RAIL IS NOT LOCKED SQUARE. Protein loops are -
                // ht = hw is what makes a coil read as a tube - but tying
                // the two together for nucleic means thickness 0 can only
                // be reached by taking the width to 0 as well, and the
                // backbone vanishes instead of going flat. Width and
                // thickness are separate here, so ribbon mode gives a flat
                // rail of full width and the extra faces have no area at
                // all (see the zero-thickness guard in the painter).
                // THE PER-SS RATIO DELIBERATELY DOES NOT REACH HERE.
                //
                // Routing this through halfT() was tried, on the reasoning
                // that the richardson ratios should apply on every path and
                // not only through htA/htB on the `profiled` one. It is a
                // defensible reading, but it is a GEOMETRY change to both
                // renderers, not a fix: on a non-profiled interval a helix
                // went from the Thick slider's value to exactly zero, which
                // moves silhouettes across the whole structure and so moves
                // every outline that follows them. Reverted rather than
                // carried while the outline rules were being changed
                // underneath it - two moving parts, one picture.
                //
                // If it is wanted, the change is `halfT(i)` here, and it
                // needs looking at on its own with the ink rules stable.
                const htFlat = !isProt ? (ctx.naSlabHalfT !== null ? ctx.naSlabHalfT : naHalfT)
                    : (squareLoop ? hw
                        : (renderer.cartoonThickness !== undefined
                            ? renderer.cartoonThickness / 2
                            : RIBBON_TH_A));
                const ht = htFlat;
                const Lp = gpuRibCap ? null : [];
                const Lm = gpuRibCap ? null : [];
                const Rp = gpuRibCap ? null : [];
                const Rm = gpuRibCap ? null : [];
                const oN = gpuRibCap ? null : [];
                const oB = gpuRibCap ? null : [];
                const oT = gpuRibCap ? null : [];
                const oK = gpuRibCap ? null : [];
                const oLb = gpuRibCap ? null : [];
                const oLn = gpuRibCap ? null : [];
                const oLt = gpuRibCap ? null : [];
                const centres = traceProbe ? [] : null;
                // model-space frame per station, only when asked for
                const mUb = (gpuRibCap || !frameProbe) ? null : [];
                const mWa = (gpuRibCap || !frameProbe) ? null : [];
                const mT = (gpuRibCap || !frameProbe) ? null : [];
                const mHalf = (gpuRibCap || !frameProbe) ? null : [];
                const nsub = _drBuildUs(nsub0, arrowHead, dupSeam, dupRim, arrowU);
                const seamIdx = _drSeamIdx;
                const rimIdx = _drRimIdx;
                const naSlerp = !isProt && !!(s1 && s2);
                let stWriteIdx = 0;
                let zShade = 0;
                if (gpuRibCap) {
                    stWriteIdx = _drEvalStationsGpu(
                        pa, pb, mA, mB, nTanA, nTanB, s1, s2, kvx, kvy, kvz, q0, naSlerp,
                        profiled, hw, ht, hwA, hwB, htA, htB,
                        arrowHead, arrowBase, arrowU, tipHW, startStep, dupRim, nsub0, hwRim, htRim,
                        persp, fl, scale, _drUs, nsub, seamIdx, rimIdx, centres
                    );
                    if (stWriteIdx < 0) {
                        if (traceProbe && centres.length) traceProbe[i] = centres;
                        continue;
                    }
                } else {
                    const zSum = _drEvalStations2D(
                        pa, pb, mA, mB, nTanA, nTanB, s1, s2, kvx, kvy, kvz, q0, naSlerp,
                        profiled, hw, ht, hwA, hwB, htA, htB,
                        arrowHead, arrowBase, arrowU, tipHW, startStep, dupRim, nsub0, hwRim, htRim,
                        persp, fl, project, _drUs, nsub, seamIdx, rimIdx, centres, frameProbe,
                        Lp, Lm, Rp, Rm, oN, oB, oT, oK, oLb, oLn, oLt, mUb, mWa, mT, mHalf
                    );
                    if (Number.isNaN(zSum)) {
                        if (traceProbe && centres.length) traceProbe[i] = centres;
                        continue;
                    }
                    zShade = zSum / (nsub + 1);
                }
                if (traceProbe && centres.length) traceProbe[i] = centres;
                // In continuous mode the chain is one uninterrupted
                // strip, so the only cross-section rims are the run's own
                // termini - capping at element boundaries would draw a
                // rim straight across the middle of a continuous surface.
                // NO cap at the arrow shoulder. A cap is a cross-edge
                // spanning the FULL width, so at a shoulder it draws a line
                // straight across the shaft - which is not how the arrow is
                // drawn: the shaft runs on into the head uninterrupted, and
                // only the two barbs standing proud of it are outlined.
                // Those come from the head's own side edges, so removing
                // the cap loses nothing but the spurious line.
                // A strand now BEGINS at full width rather than ramping up
                // to it, so its first cross-section is a real rim and needs
                // the flat end face - without it you see straight into the
                // hollow back of the sheet at its N-terminus.
                // Tied to the ARROWS option, not to the style: a strand
                // drawn as an arrow is a plate with a point at one end and a
                // blunt end at the other, so the flat internal end belongs
                // to the same convention. Turning arrows off puts strands
                // back to flowing continuously out of their loops at both
                // ends.
                // A ring has no first or last residue, so `i === lo` is not
                // an element start and `iN === hi` is not an element end -
                // taking them as such put a flat cap on both sides of the
                // seam, cutting a helix that runs straight through it. Fall
                // back to the neighbour's class, which is what decides every
                // other element boundary anyway.
                const iP = iPrev;
                // A ring has no first or last residue, so lo and hi are
                // not element ends and get no cap. Note this SUPPRESSES the
                // profiled cap on a ring rather than switching to the
                // sameElem test: `profiled` covers every interval in the
                // run, so consulting sameElem here put a cross-edge stroke
                // at EVERY residue of a cyclic peptide - visible as lines
                // ruled across the ribbon (5KX0).
                // 🔴 AND NO CAP AT THE STRAND'S START ANY MORE. It was
                // `strandStart || ...`, and it was the one face a change of
                // letter could still create: measured on _traj_1tim.pdb as 8
                // rebuilds in 29 steps with everything else already free, and 0
                // with it gone. The rim it covered is still there and still
                // square - it is made of the zero-length band between the
                // duplicated station at u = 0 and its neighbour, whose four
                // trapezoids ARE the end wall, so there is nothing hollow to
                // see into and nothing for a cap to close. See `startStep`.
                // The non-profiled path caps at every element boundary through
                // sameElem and always did.
                const capStartV = profiled
                    ? (i === lo && !cyclic)
                    : !_drSameElem(iP, t0, cyclic, lo, hi, closeSeg, bbSeg, colors, vis, isProt, sec);
                const capEndV = profiled
                    ? (iN === hi && !cyclic)
                    : !_drSameElem(iN, t0, cyclic, lo, hi, closeSeg, bbSeg, colors, vis, isProt, sec);
                const midCut = _drBuildCutSet(renderer, nsub, seamIdx, oB, oN);
                if (gpuRibCap) {
                    _drEmitGpuRibPieces(
                        gpuRibCap, stWriteIdx, _drCutSet, midCut, nsub, ssCls, squareLoop,
                        seamIdx, capStartV, capEndV, col, colFar, ovI, ovN, i, segIdx
                    );
                } else {
                    _drEmit2DRibPrims(
                        _drCutSet, midCut, nsub, ssCls, squareLoop, arrowHead, seamIdx,
                        capStartV, capEndV, col, colFar, ovI, ovN, i, iN, segIdx, zShade,
                        frameProbe, Lp, Lm, Rp, Rm, oN, oB, oT, oK, oLb, oLn, oLt,
                        mUb, mWa, mT, mHalf, registerJoint, prims, inkKept, emitSlabInk, selInk, rich
                    );
                }
            } else {
                tubeRun = _drEmitTubeInterval(
                    tubeRun, i, iN, lo, hi, span, cyclic, isProt, widthScale,
                    at, project, q0, col, colFar, registerJoint, prims
                );
            }
        }
        if (tubeRun) _drFlushTubeRun(tubeRun, registerJoint, prims);
}

// SIDE CHAINS, LIGANDS AND CONTACTS: everything drawn as a STICK rather than
// as a ribbon, and the ribbon-surface geometry the sticks meet the backbone
// on. Cut out of render(), which was 5,238 lines in one function.
//
// A CONTEXT OBJECT, because the block reads 27 things and reassigns none of
// them: seven of the projection (project, persp, scale, at, fl, vs, rotated),
// five of the style (baseLineWidthPixels, outlineW, protHalfW, protHalfT,
// protSide), four it writes into (prims, inkCurves, genericSegs,
// registerJoint), five flags (inkKept, baseInk, selInk, noViewCull,
// frameProbe), and render()'s own parameters. The arrays are mutated in
// place, which is why passing them by value is safe; nothing here rebinds a
// name, which was checked before the cut rather than assumed.
//
// The thirteen module-scope names it also uses - LIGAND_*, CONTACT_*, LIGHT,
// SS, SC_FLUSH_EPS, loneAtomRadiusA, mergeBondRuns, ringTables - need no
// passing, because this function sits beside them.
// THE STICK SECTION - its half-width, its half-thickness, and whether it is
// drawn flat, the last two being functions of the renderer alone.
//
// LEVEL OF DETAIL, AND THE THRESHOLD IS IN PIXELS BECAUSE THAT IS WHERE THE
// DIFFERENCE LIVES. A box thinner than about two pixels has no interior to
// show: its four side facets are sub-pixel bands and what reaches the screen
// is the one quad facing the eye. Drawing it as a solid spends six faces on
// that quad, and the mesh build, the edge pass and the face hash all pay for
// the five nobody sees - on a nucleosome with every side chain out, 70,362
// of the 87,920 faces, and half the rebuild.
//
// Measured by rendering both and looking, which is the only instrument for
// this: at 3.9 px/A (4HHB, a 2.0px stick) the two pictures are
// indistinguishable; at 6.1 the flat one is visibly lighter, and at 9.8 they
// are plainly different - solid rounded side chains against flat blades. So
// the rule cannot be a thickness in Angstrom.
//
// 🔴 AND THE DECISION IS BAKED INTO A RESIDENT MESH, WHICH THE ZOOM THAT
// MOVES IT DOES NOT OTHERWISE REBUILD. That is exactly the trap the sampling
// rule refuses ("a ribosome built while small stayed faceted when you zoomed
// in"), and the answer is not to drop the rule but to put its ANSWER - one
// boolean, not the zoom - into cartoon/paintgl.js's rebuild signature. A
// crossing then costs one rebuild and zooming inside a regime costs nothing.
// This function is exported for that second caller: two files must agree
// about it, so there is one of it.
const STICK_FLAT_PX = 2.0;
// The half-width is a module constant and stays one - it multiplies every
// section corner of every bond, so there is no reason to hand it back through
// a call. (An earlier version returned the pair as `{hw, ht}` and appeared to
// cost 2.6 ms of 18.4 on 1EHZ; six counterbalanced rounds instead of three
// put that at -1.6%, which is the harness floor. The pair of shapes is a
// matter of taste and the measurement said nothing - recorded because three
// rounds at this size will say it again.)
const STICK_HW = LIGAND_STICK_H * (LIGAND_WIDTH / 3);
// HALF-THICKNESS FOLLOWS THE THICKNESS CONTROL, and the control is a
// thickness in ANGSTROM - the value is the total, so the half is half of it,
// the same expression the ribbon uses. One number means one distance
// everywhere.
//
// A LIGAND KEEPS ITS OWN SECTION, the way it keeps its own width: a preset
// does not get to reshape it just because it reshaped the ribbon. So
// richardson's 0.7 and 3d's 0.5 both leave the stick at its own
// LIGAND_TH_DEFAULT, and a ligand looks the same under either.
//
// THE ONE EXCEPTION IS A PRESET THAT ASKS FOR FLAT. Ribbon (plain cartoon)
// sets thickness 0 because flatness IS the look it means, not as a side
// effect, and a solid stick sitting in flat ribbons reads wrong. So a preset
// 0 does reach the ligand; every other preset value does not.
//
// And the reader outranks all of it: once the Thickness control has been
// touched it owns the section, 0 included, which is the flat single-face
// path - the same path the level of detail above takes for a different
// reason.
const stickHalfThickness = (renderer) => {
    // THE PRESET'S NUMBER OR THE READER'S. See thicknessAsked: the GPU floors
    // cartoonThickness before geom.js reads it, and this rule asks whether the
    // value is EXACTLY zero - plain cartoon saying "flat is the look".
    const thPreset = thicknessAsked(renderer);
    const thLig = Math.min(LIGAND_TH_MAX,
        (thicknessIsChosen(renderer) && thPreset !== undefined)
            ? thPreset
            : (thPreset === 0 ? 0 : LIGAND_TH_DEFAULT));
    return Math.max(0, thLig / 2);
};
// AT ZERO THE BOX HAS NO INTERIOR: the +u and -u faces land on each other and
// the other four have no area, so drawing it as a solid costs six faces, four
// of them degenerate, to paint one quad. FLAT draws that quad once,
// double-sided. That was always the point of taking the thickness to zero on
// a preset; the pixel term below reaches the same path from the other side.
const effectiveStickScale = (renderer, scale) => {
    const s = Math.max(1e-6, Number.isFinite(scale) ? scale : 0);
    const minScale = (renderer && Number.isFinite(renderer.cartoonLigandMinScale) && renderer.cartoonLigandMinScale > 0)
        ? renderer.cartoonLigandMinScale
        : 0;
    return minScale > s ? minScale : s;
};
const sectionIsFlat = (hw, ht, scale) => ht <= 0.5 * hw * 0.02
    || ht < STICK_FLAT_PX / (2 * Math.max(1e-6, scale));
const stickLodFlat = (renderer, scale) => {
    if (renderer && renderer.cartoonLigandsFlat === true) return true;
    return sectionIsFlat(STICK_HW, stickHalfThickness(renderer), effectiveStickScale(renderer, scale));
};

const { drawSticks } = window.py2dmolCartoonSticks({
    CONTACT_WIDTH, SC_FLUSH_EPS, STICK_FLAT_PX, STICK_HW, LIGHT, SS,
    len2, len3, loneAtomRadiusA, ringTables, effectiveStickScale,
    sectionIsFlat, stickHalfThickness,
});

// THE PAINTER IS A SEPARATE FILE, and may not be in this build: the
// WebGL target ships the geometry and cartoon/paintgl.js and no 2D
// painter at all. Say so rather than returning quietly, which would be a
// blank canvas with nothing in the console.
function paintPrims(S) {
    const paint = window.py2dmolCartoonPaint;
    if (!paint) {
        if (!render._warnedNoPainter) {
            render._warnedNoPainter = true;
            console.error("py2dmol: no 2D cartoon painter in this build"
                + " - load cartoon/paint2d.js, or use the WebGL path");
        }
        return undefined;
    }
    return paint(S);
}


// extendSec is exported alongside makeSec/smoothSec so tests/ss_bench.js can
// run the EXACT pipeline the renderer runs. Scoring a reimplementation
// instead lets the two drift apart silently, which has happened before.
// Per-style preset values, in ONE place. core/mol.js applies these on a
// style switch so every control lands on that style's default instead of
// keeping whatever the previous style left behind.
/* WHAT EACH LOOK SETS EVERY CONTROL TO.
 *
 * A LOOK is one of four things the drawing can be: the `tube` STYLE, or
 * one of the cartoon style's three PRESETS - `richardson`, `ribbon`, `3d`.
 * Those are the only names that appear as keys, and they are the names the
 * app uses everywhere else for the same things.
 *
 * The plain-cartoon entry used to be keyed `cartoon`, which reads as "the
 * cartoon STYLE" and is not: it is the ribbon preset, and setPreset had to
 * translate ('ribbon' -> 'cartoon') on the way in. Anything that passed a
 * style name straight through got the ribbon look and no warning - which
 * is what silently redrew a Richardson cartoon as a plain ribbon the first
 * time a picture held both styles at once.
 */
/**
 * HAS THE READER ASKED FOR THIS THICKNESS, or is it just the look's own?
 *
 * A side-chain stick and a nucleic slab keep their OWN section under a
 * preset's thickness - a preset reshapes the ribbon, not them - and give it up
 * once the reader says a number themselves. That needs the two cases told
 * apart, and the difference IS the number: a look asks for one thickness, and
 * anything else came from a person.
 *
 * 🔴 IT USED TO BE STATE. First `_thicknessUserSet`, one latch for all three
 * presets - so a drag in `3d` said "the reader owns thickness" in `ribbon`
 * too, and plain cartoon drew solid side chains in flat ribbons. Then a
 * per-look MEMORY of dragged values, which fixed that and brought a recorder,
 * an isTrusted rule, a session key and three places to lose it. Comparing the
 * value with the look's own default needs none of it and cannot go stale: a
 * switch replaces the value with the new look's default, so the leak is gone
 * by construction rather than by bookkeeping.
 *
 * Dragging to exactly the look's default reads as "not chosen" - and that is
 * the one case where it makes no difference, because the number is the one the
 * look asked for anyway.
 */
function thicknessAsked(renderer) {
    // AS ASKED, not as the GPU floored it. paintgl raises cartoonThickness to
    // GPU_RIBBON_THICK while it captures so a ribbon piece is a closed solid,
    // and records what it raised FROM. Two rules read the thickness for a
    // stick - is it the reader's, and how thick is it - and both must ask the
    // same question, so both come through here.
    return (renderer._thickAsAsked !== undefined)
        ? renderer._thickAsAsked : renderer.cartoonThickness;
}

function thicknessIsChosen(renderer) {
    const asked = thicknessAsked(renderer);
    if (asked === undefined || asked === null) return false;
    const look = renderer.style === 'cartoon'
        ? (renderer.stylePreset || 'richardson') : 'tube';
    const d = LOOK_DEFAULTS[look];
    if (!d || typeof d.thickness !== 'number') return true;   // no default to be
    return asked !== d.thickness;
}

const LOOK_DEFAULTS = {
    // Every style-owned control appears here, because a switch of look
    // re-asserts all of them: any key left out kept whatever the previous
    // one's slider was at - a high Outline set in cartoon silently
    // survived into richardson, whose panel hides the slider, leaving no
    // way to see or fix it.
    //
    // WIDTH IS THE SAME IN ALL THREE (PRESET_WIDTH). It is shared rather
    // than style-owned, so switching preset never moves it; _lineWidthUserSet
    // in core/mol.js still lets a real drag survive a switch, but with the
    // three values equal that latch no longer decides what you see.
    richardson: {
        width: PRESET_WIDTH,
        // Lighter ink than the plain ribbon's 2.0. A Richardson drawing is
        // pencil: the outline states the edge, it does not weigh it down.
        outlineWidth: 1.0,
        thickness: RICH_THICK_DEFAULT,
        outlineTint: RICH_TINT_DEFAULT,
        highlight: RICH_HILITE_DEFAULT,
        sheetFlat: SHEET_FLAT_DEFAULT,
        pencil: PENCIL_DEFAULT,
        arrows: true,
        detail: DETAIL_DEFAULT_N,
        fade: FADE_DEFAULT,
        // Richardson is pencil on paper: the modelling is lighter than a
        // rendered solid, and the inner face of a helix is meant to read
        // pale rather than shadowed.
        shade: 0.7,
        // Richardson shades smoothly: the drawings are pencil on paper,
        // graded rather than posterised, and the grain supplies the texture
        // that flat banding would otherwise have to.
        smooth: true,
    },
    ribbon: {
        width: PRESET_WIDTH,
        outlineWidth: 2.0,
        thickness: 0,
        outlineTint: 0,
        highlight: 1.8,
        sheetFlat: 0,
        pencil: 0,
        arrows: true,
        detail: DETAIL_DEFAULT_N,
        fade: FADE_DEFAULT,
        shade: 1,
        smooth: false,
    },
    // '3D': shaded solid geometry - a real slab, no ink, smooth shading
    // at full highlight, flattened sheets. A PRESET of the cartoon style
    // (like richardson), reachable from the Preset dropdown or
    // view(preset='3d'); unlike richardson it keeps the standard per-SS
    // geometry profile.
    '3d': {
        width: PRESET_WIDTH,
        outlineWidth: 0,
        // 1.0 A of slab - a half-thickness of 0.5, four times the ribbon's
        // usual RIBBON_TH_A. This preset is solid shaded geometry rather
        // than a drawing, and a thin slab under full highlight reads as a
        // lit sheet of paper rather than as an object.
        //
        // The control is a TOTAL thickness in Angstrom. It used to sit at
        // 0.5 so that the LIGAND sticks, which followed it, came out square;
        // that is no longer a consideration - a ligand keeps its own section
        // and only a preset asking for 0 reaches it - so this value now
        // describes the ribbon alone.
        thickness: 1.0,
        outlineTint: 0,
        // 3.0, as richardson's: the preset is shaded solid geometry with no ink, so the
        // highlight is the only thing that states an edge, and at 2.0 a helix turning away
        // read flat. Measured against 2.0 on a barrel: 12.4% of the inked pixels move, by
        // a mean of 14 levels and a worst of 45 - the lit faces lift, the geometry is
        // untouched. Asked for on protein_fighter, which draws its dark theme with it.
        highlight: 3.0,
        sheetFlat: 1.0,
        pencil: 0,
        arrows: true,
        detail: DETAIL_DEFAULT_N,
        fade: FADE_DEFAULT,
        shade: 1,
        smooth: true,
    },
};
// TUBE STARTS FROM THE RIBBON VALUES, but it is a STYLE in its own right -
// tube and cartoon are the two the Style control offers - so it needs its
// own table, not a reference to someone else's.
//
// This used to be `STYLE_DEFAULTS.tube = STYLE_DEFAULTS.cartoon`, which
// shares the OBJECT rather than the values: the two could never hold
// different settings, and an edit meant for one silently moved the other.
// Giving Ribbon a 2.0 outline moved tube's with it, twice.
//
// A COPY OF EVERYTHING, not a lean table of the few keys tube actually
// draws with (width and outline; the cartoon* keys belong to the plugin,
// which only draws the cartoon style). That is the rule at the top of
// LOOK_DEFAULTS and it is load-bearing: _applyLookDefaults guards the
// optional keys with `!== undefined`, so a key left out here is not
// defaulted, it is SKIPPED - and the previous style's value survives into
// this one. Spelling out only what differs keeps the two in step as the
// table grows.
LOOK_DEFAULTS.tube = Object.assign({}, LOOK_DEFAULTS.ribbon, {
    // the heavier outline tube has always had; Ribbon is 2.0, Richardson 1.0
    outlineWidth: 3.0,
});

// ---- 'ss' COLOR MODE ---------------------------------------------------
// Colour by secondary structure. Registered as a normal custom colour mode,
// so it works with any style - it is only grouped here because this file
// owns the SS assignment.
//
// Reuses renderer._cartoonSec when the cartoon path has already built it.
// Colours are resolved BEFORE the draw stage, so on the very first paint of
// a viewer that cache does not exist yet; rather than return grey and
// depend on a second render to self-correct, it computes the assignment
// itself using the same run-splitting rule (consecutive backbone protein
// positions, minimum 5 residues) and caches it the same way.
// Named palettes for the 'ss' mode, selected by renderer.ssPalette (the
// SSE dropdown in the Style panel, or ss_palette from Python). H/E/C are
// the protein classes; N is the nucleic backbone (base plates inherit the
// backbone colour, so they follow it); L is everything else (ligands).
// All values are pre-lightened for this renderer's white paper - shade()
// dims by depth on top of them, so dark saturated colours go muddy.
const SS_PALETTES = {
    // the canonical PyMOL idiom (color red, ss h / yellow, ss s / green
    // loops); orange nucleic, and a magenta ligand that pops the binding
    // site the way a PyMOL selection does. THE DEFAULT.
    pymol: {
        H: { r: 224, g: 96, b: 96 },
        E: { r: 240, g: 208, b: 96 },
        C: { r: 126, g: 200, b: 126 },
        N: { r: 240, g: 160, b: 90 },
        L: { r: 200, g: 120, b: 200 },
    },
    // RasMol / Jmol "structure" colouring: magenta helices, yellow
    // sheets, near-white coil - carried by the ink outlines here.
    jmol: {
        H: { r: 232, g: 100, b: 170 },
        E: { r: 240, g: 208, b: 96 },
        C: { r: 235, g: 235, b: 230 },
        N: { r: 150, g: 190, b: 235 },
        L: { r: 150, g: 150, b: 150 },
    },
};
const ssPaletteOf = (renderer) =>
    SS_PALETTES[renderer && renderer.ssPalette] || SS_PALETTES.pymol;

// predictBackbone and assignSecondary are exported for tests/sheet_bench.js
// and tests/ss_bench.js: scoring a reimplementation lets the two drift apart
// silently, so the benchmarks call the same functions the renderer calls.
//
// 🔴 makeSec, smoothSec AND extendSec ARE NOT HERE ANY MORE. They were the
// superseded C-alpha-only pipeline, exported for no reason but that the
// benchmarks compare against them - nothing the app can reach called them, and
// they shipped in every bundle anyway. They live in tests/ss_legacy.js now,
// which loads into the same context and puts them back on this object; the app
// neither downloads nor parses them. SS_PARAMS stays because the live path
// reads two of its fields.

window.py2dmolCartoon = { render, SS_PARAMS: SS,
    // ...and the one rule that decides whether a side chain follows the
    // Thickness control. Exported so it can be asked directly rather than
    // through a picture: it is a pure function of four renderer fields, and
    // the cases that matter (a floored value, a look switch, a preset's own
    // number) are cheaper to state than to render. See tests/smoke.js.
    thicknessIsChosen, thicknessAsked,
    // ...and the stick level of detail, for cartoon/paintgl.js's rebuild
    // signature: the answer is baked into a resident mesh and the zoom
    // that moves it rebuilds nothing on its own.
    stickLodFlat,
    predictBackbone, predictBaseFrames, assignSecondary, assignSecondaryOpen,
    smoothNucleicTrace, loneAtomRadiusA,
    ringsOf, buildSheetFrames, localFrame,
    NUCLEIC_STEP_MIN, NUCLEIC_STEP_MAX, CO_BOND_MIN, CO_BOND_MAX,
    // THE PAPER, and the three numbers that place it. The WebGL2 port
    // multiplies the same grain in its fragment shaders, and it has to be
    // the SAME SHEET: the tile is built from Math.random(), so a second
    // generator would give the two renderers different paper and every
    // comparison between them would be dominated by noise that means
    // nothing. `paperTile` caches on whatever object it is handed, so
    // passing the renderer shares one tile between both paths.
    paperTile,
    PENCIL: { STRENGTH: PENCIL_STRENGTH, DEFAULT: PENCIL_DEFAULT,
        TILE: 128, GRAIN_SCALE },
    // THE SHADING NUMBERS, for the same reason paperTile is shared: a
    // second copy in the WebGL2 port is a second source of truth, and the
    // two drift silently because nothing compares them. Every one of these
    // had already been restated over there, and one pair had drifted.
    SHADING: { HI_KNEE, RICH_HI_KNEE, LIGHT_AMB, LIGHT_DIFF, LIGHT_HI,
        BACK_INNER_SHADE, RIBBON_INK_MUL, INK_FADE_SCALE,
        INK_W_MUL, INK_W_MIN, RICH_TINT_K0, RICH_TINT_K1 },
    LOOK_DEFAULTS, SS_PALETTES };
// Near-white, not pure white: a pure white edge disappears into the page.
const SHEET_EDGE_RGB = { r: 244, g: 246, b: 240 };
// PER-RESIDUE SECONDARY-STRUCTURE OVERRIDE.
// renderer.objectsData[name].sse maps a position index to 'H', 'E' or 'C' and wins over
// whatever the assignment produced, so a user can force a region to draw as
// helix/strand/loop from the GUI (or from Python) without touching geometry.
// Applied in BOTH places that derive sec - the draw stage and secForColor -
// because those are separately cached, and colouring from a different SS
// string than the geometry is exactly the bug secForColor exists to prevent.
const SS_LETTERS = { H: 1, E: 1, C: 1 };
// Stored PER OBJECT as `sse`, exactly like `color`: both are keyed by
// position index, so both are only meaningful against the object they were
// set on. Python's set_sse and the GUI's SSE control write the same field.
const sseOf = (renderer) => {
    if (!renderer) return null;
    // MERGED INDICES, like everything else the drawing reads. Each object
    // stores the override in its own numbering, so a second object's
    // forced helix would land on the first object's residues.
    const ms = renderer.multiState;
    if (ms && ms.enabled && ms.sourceNames && renderer.sourceOffsetOf) {
        const out = {};
        let any = false;
        for (const nm of ms.sourceNames) {
            const ob = renderer.objectsData && renderer.objectsData[nm];
            const own = (ob && ob.sse) || null;
            if (!own) continue;
            const off = renderer.sourceOffsetOf(nm);
            for (const k of Object.keys(own)) { out[Number(k) + off] = own[k]; any = true; }
        }
        return any ? out : null;
    }
    const o = renderer.objectsData && renderer.currentObjectName
        ? renderer.objectsData[renderer.currentObjectName] : null;
    return (o && o.sse) || null;
};
const sseKey = (renderer) => {
    const ov = sseOf(renderer);
    if (!ov) return '';
    // part of the cache key, so editing the override invalidates both caches
    const ks = Object.keys(ov);
    return '|ss' + ks.length + ':' + ks.join(',') + ':' + ks.map((k) => ov[k]).join('');
};

// Stored PER OBJECT as `pairs`: { [i]: j, [j]: i } mapping paired nucleotide
// position indices for DNA/RNA duplex rungs. Python's set_basepairs and the
// set_basepairs writes this field.
const pairsOf = (renderer) => {
    if (!renderer) return null;
    const ms = renderer.multiState;
    if (ms && ms.enabled && ms.sourceNames && renderer.sourceOffsetOf) {
        const out = {};
        let any = false;
        for (const nm of ms.sourceNames) {
            const ob = renderer.objectsData && renderer.objectsData[nm];
            const own = (ob && ob.pairs) || null;
            if (!own) continue;
            const off = renderer.sourceOffsetOf(nm);
            for (const k of Object.keys(own)) {
                out[Number(k) + off] = Number(own[k]) + off;
                any = true;
            }
        }
        return any ? out : null;
    }
    const o = renderer.objectsData && renderer.currentObjectName
        ? renderer.objectsData[renderer.currentObjectName] : null;
    return (o && o.pairs) || null;
};

const pairsKey = (renderer) => {
    const ov = pairsOf(renderer);
    if (!ov) return '';
    const ks = Object.keys(ov);
    return '|pairs' + ks.length + ':' + ks.join(',') + ':' + ks.map((k) => ov[k]).join(',');
};

// EXPORTED, because the WebGL2 port's rebuild signature needs this exact
// digest. An sse edit changes which residues are helix, strand or loop, so
// it changes the GEOMETRY - and the port cannot reach it through
// _cartoonSecKey: that is only refreshed while the 2D pass runs, which on
// the GPU path happens inside the capture, i.e. AFTER the signature has
// been compared. The mesh would never rebuild, so the capture would never
// run, so the key would never update - a stale picture that stays stale.
//
// Attached here rather than in the export literal above because that
// literal is built before this const exists.
if (typeof window !== 'undefined' && window.py2dmolCartoon) {
    window.py2dmolCartoon.sseKey = sseKey;
    window.py2dmolCartoon.pairsKey = pairsKey;
}
/**
 * WHAT AN SS ASSIGNMENT WAS COMPUTED FOR - the object, the frame, the size,
 * both merges, and any forced letters.
 *
 * ONE BUILDER, because there were two and they disagreed: the draw stage
 * named the merged objects in its key and the colour path did not, so with
 * several objects on screen the colour path could never match the cache
 * the drawing had just filled and recomputed the whole assignment for
 * itself - and its shorter key could describe two different merges of the
 * same total length.
 */
// THE SAME STATEMENT THE MESH KEYS ASK FOR (core/mol.js:_coordsKey):
// which objects, which frames, how many positions, and three samples of
// the coordinates themselves - which this key used to be unable to see
// move, so a live-mode replace() left the assignment in place and
// _invalidateSegmentCache had to clear it by hand. Plus the forced SSE,
// which is this cache's own business.
//
// 🔴 AND IT NAMES THE FRAME, WHICH IS WHY A TRAJECTORY RECOMPUTES ALL THREE.
// The caches on this key - the assignment, the base pairing, the sheet frames -
// answer questions about which residues these are and how they are connected,
// not about where they currently sit, so on a trajectory whose topology is
// fixed they give the same answer every frame and are rebuilt for every one.
//
// 🔴 KEEP SSE USED TO SWAP IN A KEY THAT DID NOT NAME THE FRAME
// (parts/multi.js:_topologyKey) and it has been REMOVED. What it bought was
// real - measured at 2 mesh rebuilds against 0 over twelve frames of
// _traj_1tim.pdb with side chains showing - and what it cost was a mode whose
// promise the caller had to make and could not check: a folding trajectory is
// the same objects, the same length and a different fold every frame, and kept
// across those the assignment draws the last frame's helices on the first
// frame's coordinates.
//
// 🔴 AND PINNING THE ASSIGNMENT WAS NOT WHAT PAID. Measured: writing the
// current frame's letters into `obj.sse` for all 494 protein positions - a
// provably stable assignment, 0 letters differing across a frame step - still
// rebuilt twice. Neither half of the flag paid alone either. Whatever is worth
// having here is in the CACHE KEY and not in the secondary structure. See
// docs/FRAME_STABILITY.md, which is the clean slate this was cleared for.
const secCacheKey = (renderer, n) => (
    ((renderer._coordsKey ? renderer._coordsKey()
            : `${renderer.currentObjectName}|${renderer.currentFrame}|${n}`
              + `|${!!(renderer.overlayState && renderer.overlayState.enabled)}`
              + `|${(renderer.multiState && renderer.multiState.enabled
                  && renderer.multiState.sourceNames)
                  ? renderer.multiState.sourceNames.join(',') : ''}`))
    + sseKey(renderer)
    + pairsKey(renderer));

const applySse = (sec, renderer) => {
    const ov = sseOf(renderer);
    if (!sec) return sec;
    if (ov) {
        for (const k in ov) {
            const i = +k;
            if (i >= 0 && i < sec.length && SS_LETTERS[ov[k]]) sec[i] = ov[k];
        }
    }
    // ...and an override is held to the same rule our own answer is - see
    // dropShortStrands, which is where that rule and its reasons live.
    return dropShortStrands(sec);
};

const secForColor = (renderer) => {
    const n = renderer.coords ? renderer.coords.length : 0;
    if (!n) return null;
    const key = secCacheKey(renderer, n);
    if (renderer._cartoonSec && renderer._cartoonSecKey === key) {
        return renderer._cartoonSec;
    }
    if (renderer._ssColorSec && renderer._ssColorKey === key) {
        return renderer._ssColorSec;
    }
    // Same call the draw stage makes, so the colours cannot disagree with
    // the geometry: colouring from a different pipeline used to tint the
    // last residue of every helix as coil while the ribbon drew it as helix.
    const groupSrcC = renderer.sourceGroups ? renderer.sourceGroups() : null;
    const assigned = assignSecondary(renderer.coords, n, renderer.positionTypes,
        { names: renderer.positionNames,
            rings: ringsOf(renderer.segmentIndices, n),
            groups: (groupSrcC && groupSrcC.length === n) ? groupSrcC : null,
            links: linksOf(renderer.segmentIndices, n) });
    const sec = applySse(assigned.sec, renderer);
    renderer._ssColorSec = sec;
    renderer._ssColorKey = key;
    return sec;
};
// 🔴 ATTACHED HERE AND NOT IN THE EXPORT BLOCK ABOVE, which runs before this
// const exists: assigning it there throws "Cannot access 'secCacheKey' before
// initialization" the first time anything renders, which is the same trap the
// sseKey note beside that block describes.
//
// paintgl's rebuild signature is the consumer: the outline's edge set is baked
// per strand face, so the signature has to know which residues are strands THIS
// frame. `renderer._cartoonSec` is the last frame the draw stage ran, and a
// signature reading that notices a letter one frame late - it draws one stale
// picture and rebuilds after. secForColor is keyed on the frame and caches, so
// asking it costs the assignment once rather than twice.
if (typeof window !== 'undefined' && window.py2dmolCartoon) {
    window.py2dmolCartoon.secForColor = secForColor;
}
// ...AND ANYONE ELSE WHO NEEDS THE ASSIGNMENT CAN ASK FOR IT.
//
// The selection panel used to read renderer._cartoonSec directly and give
// up when it was absent - which is most of the time, because it is a
// render-time cache that _invalidateSegmentCache clears, and adding a
// contact or a side chain clears it. So the panel's SSE control said
// "Helix" after one click and "DSSP" after the next, with nothing about
// the structure having changed. It computes on a miss and caches the same
// way the colour path does.
if (typeof window !== 'undefined' && window.py2dmolCartoon) {
    window.py2dmolCartoon.secondaryFor = secForColor;

    /**
     * WHAT COLOUR EACH SEGMENT IS IN ss MODE, resolved WITHOUT drawing.
     *
     * ss colouring is not a palette lookup: the colour is `ssPal[ssCls]` for
     * the interval, and that was computed inside the geometry pass, where the
     * secondary structure and the interval's two residues were already to hand.
     * So the resolved palette only existed after a mesh had been built, and
     * entering or leaving ss mode had to rebuild one - not because the geometry
     * differs (it does not: 1019 mesh faces and 201 ribbon prims in chain,
     * rainbow and ss alike) but because the colours were computed in there.
     *
     * The rule needs three things and none of them are geometry: the SS
     * assignment, which secForColor already caches; the palette; and each
     * segment's two residues, which segmentIndices carries as idx1 and idx2.
     * So it is resolvable here, and the draw pass READS this rather than
     * computing its own - one answer, two callers, and no way for the picture
     * and the texture to disagree about what colour a helix is.
     *
     * 🔴 NULL FOR ANYTHING BUT PLAIN ss. An override is per RESIDUE, so the two
     * ends of an interval can differ, and that difference CUTS the ribbon at
     * its midpoint - real geometry, which no repaint can produce. Those still
     * rebuild, and `hasColorOverrides` stays in the mesh signature for them.
     *
     * 🔴 AND THE CLASS RULE IS THE DRAW PASS'S, COPIED EXACTLY: both ends agree
     * -> that class; otherwise H if either end is H; else coil. A helix wins
     * its transition intervals because the ribbon is still spiralling across
     * them, where a strand stops dead at its arrow tip. Getting this wrong
     * would tint one interval at each element boundary and nothing else, which
     * is the kind of difference that survives a long time.
     */
    const resolveSegmentColors = (renderer, colors) => {
        if (!renderer || !colors) return null;
        const mode = renderer._getEffectiveColorMode
            ? renderer._getEffectiveColorMode() : renderer.colorMode;
        const ssMode = mode === 'ss';
        const getOv = renderer.getColorOverride
            ? renderer.getColorOverride.bind(renderer) : null;
        // 🔴 OVERRIDES TOO, AND THAT IS NOT SCOPE CREEP - IT IS THE FIX.
        // Resolving only ss left the OTHER resolution living on
        // renderer._cartoonPalette, written by the draw pass. Leaving ss
        // without a rebuild then repainted from that field, which still held
        // the ss colours: 7.84% of the frame wrong, worst channel 152. A
        // second, staler source of the same answer is exactly the thing this
        // function exists to remove, so it answers for both and the field is
        // never consulted on the repaint path at all.
        const hasOv = !!(getOv && (() => {
            const names = renderer.drawnObjects ? renderer.drawnObjects()
                : [renderer.currentObjectName];
            for (const nm of names) {
                const c = (renderer.objectsData && renderer.objectsData[nm] || {}).color;
                if (c && c.type === 'advanced' && c.value
                    && (c.value.position || c.value.chain)) return true;
            }
            return false;
        })());
        // 🔴 IT NO LONGER RETURNS NULL FOR A PLAIN MODE, because `colors` is
        // NOT already the answer: it gives each segment its FIRST residue's
        // colour, and the drawing cuts every interval at its midpoint so the
        // far half can take the SECOND residue's. Those halves are what the
        // GPU's slot 2 reads, and this is the function the repaint path calls
        // - so without them a colour change that does not rebuild drew every
        // band half a residue downstream, which is the fault in the draw
        // pass by a second route.
        const segs = renderer.segmentIndices;
        if (!segs || !segs.length) return null;
        // residue -> the segment that STARTS at it, which is the one holding
        // its colour. Built once here rather than searched per segment.
        let nPos = 0;
        for (const seg of segs) {
            if (!seg) continue;
            if (seg.idx1 + 1 > nPos) nPos = seg.idx1 + 1;
            if (seg.idx2 + 1 > nPos) nPos = seg.idx2 + 1;
        }
        const segAt = new Int32Array(nPos).fill(-1);
        // 🔴 BACKBONE SEGMENTS ONLY, AND THE TEST IS bbSeg's OWN. `halves` is
        // shared: core/mol.js puts a MIXED BOND's two element colours there -
        // the carbon end takes the residue's colour and the far end its
        // element's - and the ribbon's colour cut writes into the same map.
        // They never collide because a backbone bond is carbon to carbon, so
        // nothing fills a half for one; write halves for every segment in the
        // list and the ribbon's answer lands on every SIDE-CHAIN bond as
        // well, and the oxygen loses its red and the nitrogen its blue.
        // Reported that way within the hour.
        const isBackbone = (seg) => !!seg
            && (seg.type === 'P' || seg.type === 'D' || seg.type === 'R')
            && seg.contactIdx1 === undefined && seg.idx2 === seg.idx1 + 1;
        for (let k = 0; k < segs.length; k++) {
            if (isBackbone(segs[k]) && segAt[segs[k].idx1] < 0) segAt[segs[k].idx1] = k;
        }
        const sec = ssMode ? secForColor(renderer) : null;
        if (ssMode && !sec) return null;
        const getCol = renderer.getAtomColor
            ? renderer.getAtomColor.bind(renderer) : null;
        const ssPal = ssPaletteOf(renderer);
        const types = renderer.positionTypes;
        const out = colors.slice();
        const halves = colors.halves ? colors.halves.slice() : [];
        out.halves = halves;
        // Multiple segments often share the same atom/residue override lookup; memoize within this pass.
        const ovMemo = hasOv ? new Array(nPos) : null;
        const ovFor = (idx) => {
            if (!hasOv) return null;
            if (idx < 0 || idx >= nPos) return getOv(idx);
            let v = ovMemo[idx];
            if (v === undefined) {
                v = getOv(idx);
                ovMemo[idx] = v;
            }
            return v;
        };
        for (let k = 0; k < segs.length && k < out.length; k++) {
            const seg = segs[k];
            if (!seg) continue;
            const i = seg.idx1;
            const iN = seg.idx2;
            const isProt = !types || (types[i] === 'P' && types[iN] === 'P');
            // the draw pass's own rule, copied: both ends agree -> that class;
            // otherwise H if either end is H; else coil. A helix wins its
            // transition intervals because the ribbon is still spiralling
            // across them, where a strand stops dead at its arrow tip.
            const pal = (ssMode && isProt)
                ? (ssPal[(sec[i] === sec[iN]) ? sec[i]
                    : ((sec[i] === 'H' || sec[iN] === 'H') ? 'H' : 'C')] || ssPal.C)
                : null;
            // 🔴 THE POSITION THE RENDERER RESOLVES A SEGMENT FROM, NOT
            // idx1. A bond with one end on a side chain takes that end's
            // colour - `_colorSegmentPosition`, written for exactly this -
            // and the CA-CB bond is the case: its idx1 is the BACKBONE alpha
            // carbon. Asking the override at idx1 gave that bond the main
            // chain's colour and left every other bond of the same side
            // chain with the side chain's, so colouring the backbone turned
            // the first stick of every side chain with it. Reported as
            // "I color sidechains yellow, then color backbone red, and the
            // ca-cb bond is red".
            //
            // 🔴 AND ONLY THE GPU SHOWED IT. `colors` already has the right
            // answer here - `_calculateSegmentColors` goes through the same
            // translation - and the 2D painter draws from that array every
            // frame. This function exists for the repaint path, so its
            // answer is what the palette texture holds: the two painters
            // disagreed about one bond per side chain, which is the second
            // copy of a rule doing what second copies do.
            const ovAt = (typeof renderer._colorSegmentPosition === 'function')
                ? renderer._colorSegmentPosition(seg) : i;
            const ovI = ovFor(ovAt);
            const ovN = ovFor(iN);
            const base = colors[k];
            // the far end's own colour, the same way the draw pass reads it
            const kFar = (iN >= 0 && iN < segAt.length) ? segAt[iN] : -1;
            const baseFar = (kFar >= 0 ? colors[kFar] : null)
                || (getCol ? getCol(iN) : null) || base;
            const col = ovI || pal || base;
            const colFar = ovN || pal || baseFar;
            if (col) out[k] = col;
            // ...and BOTH halves, always - for a RIBBON segment: the rib
            // face reads slot 1 or 2 of its segment whether or not the two
            // ends differ, so leaving them out is the far half drawing the
            // near residue's colour. Anything else keeps whatever the caller
            // put there, which for a mixed bond is its element split.
            if (col && colFar && isBackbone(seg)) halves[k] = { a: col, b: colFar };
        }
        return out;
    };
    window.py2dmolCartoon.resolveSegmentColors = resolveSegmentColors;
}
// WRITTEN DIRECTLY, AND core/mol.js IS NOT ASSUMED TO BE THERE. The old comment
// here said the register helper was "module scoped ... and not exposed on
// window", which was simply untrue - core/mol.js declares at global scope, so
// its functions are as reachable as getAllValidColorModes is from three other
// files. The real reason is thirteen test harnesses that load this file ALONE,
// against a mock canvas, with no renderer anywhere: calling into core would
// make every one of them throw on load. A subsystem that can be loaded by
// itself cannot reach upward, so it writes the table it shares.
if (!window.py2dmol_customColors) window.py2dmol_customColors = {};
{
    window.py2dmol_customColors.ss = ((i, renderer) => {
        const pal = ssPaletteOf(renderer);
        const types = renderer.positionTypes;
        if (types && types[i] !== 'P') {
            // nucleic backbone (and, through it, the base plates) gets
            // its own colour; everything else non-protein is ligand
            return (types[i] === 'D' || types[i] === 'R') ? pal.N : pal.L;
        }
        const sec = secForColor(renderer);
        if (!sec) return pal.C;
        return pal[sec[i]] || pal.C;
    });
}
window.dispatchEvent(new Event('py2dmol_cartoon_loaded'));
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
window.py2dmolCartoonShared = {
    BACK_INNER_SHADE, CEL_LEVELS, GRAIN_SCALE, HI_KNEE, INNER_SHADE,
    LIGAND_MODEL, LIGHT, LIGHT_AMB, LIGHT_DIFF, LIGHT_HI,
    LOOP_DIM, OUTLINE_CSS, PENCIL_STRENGTH, RICH_HI_KNEE, RICH_INNER_TINT,
    richTintAmount,
    SHADE_W_FULL, SHADE_W_MIN, SHEET_EDGE_RGB, SKETCH_ALPHA, SKETCH_BANDS,
    SKETCH_CSS, SKETCH_ERASE_U, SKETCH_PX, SKETCH_UNDER, SKETCH_WOBBLE_PX,
    SS, WASH_BLEED_ALPHA, WASH_BLEED_PX, WASH_OFF_X, WASH_OFF_Y,
    WASH_SMEAR_FRAC, inkColor, paperTile, rgbCss, shade,
    tintWhite,
};

})();
