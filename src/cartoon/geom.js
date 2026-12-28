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

// INVARIANT: Thresholds for the C-alpha-only secondary-structure assignment.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l34-thresholds-for-the-c-alpha-o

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
// INVARIANT: Jane Richardson's hand-drawn convention, as a set of per-SS overrides on the same slab pipeline.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l99-jane-richardson-s-hand-drawn
const RICH_HALF_A = { H: 0.9667, E: 1.1, C: 0.35 };
// INVARIANT: Per-SS thickness, RELATIVE to the Thick setting rather than absolute.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l130-per-ss-thickness-relative-t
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
// INVARIANT: Graphite, not black: a pencil under-drawing is grey and slightly warm, and it has to sit UNDER the ink without competing with it.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l209-graphite-not-black-a-penci
const SKETCH_ON_WHITE = 'rgb(74, 68, 62)';
const SKETCH_ON_BLACK = 'rgb(228, 223, 213)';
let SKETCH_CSS = SKETCH_ON_WHITE;
// INVARIANT: ONE pencil line, continuous - not several passes overlaid.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l227-one-pencil-line-continuous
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
// INVARIANT: BASE PLATES. Only the C4' atom survives parsing (viewer.py keeps one point per nucleotide), so there is no glycosidic vector...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l344-base-plates-only-the-c4-at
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
// INVARIANT: (A rung's thickness is no longer its own number: it follows the backbone at half, so renderer.cartoonNaPlateTh no longer has...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l402-a-rung-s-thickness-is-no-lo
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
// INVARIANT: A LONE ATOM IS A BALL, AND ITS SIZE IS THE ELEMENT'S.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l462-a-lone-atom-is-a-ball-and-i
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

// INVARIANT: ...and its own THICKNESS, for the same reason.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l531-and-its-own-thickness-fo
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
// INVARIANT: NO ANGLE CUTOFF: every side chain gets its end square cut into the surface it leaves through, however shallowly it leaves.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l572-no-angle-cutoff-every-side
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
// INVARIANT: The twelve edges, each with the two faces that meet along it.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l615-the-twelve-edges-each-with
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
// INVARIANT: AND THERE IS NO SECOND RATE ANY MORE: EVERYTHING IS SAMPLED AT HELIX_SUB.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l709-and-there-is-no-second-rate
const {
    CO_BOND_MAX, CO_BOND_MIN, NA_PURINES, NUCLEIC_STEP_MAX, NUCLEIC_STEP_MIN,
    SHEET_FLAT_CYCLES, SHEET_PROJECT, SHEET_SMOOTH,
    assignSecondary, assignSecondaryOpen, buildSheetFrames, cellKey,
    dropShortStrands, linksOf, localFrame, predictBackbone,
    predictBaseFrames, ringsOf, smoothNucleicTrace,
} = window.py2dmolCartoonSS({ SS, _DBG, len3 });
const SUB = 6;            // loop samples per residue interval
const NA_SUB = 6;         // nucleic samples (coarser geometry, fatter tube)
// INVARIANT: DETAIL (renderer.cartoonDetail, an integer 1-4) is the ONLY thing that sets sampling: subdivisions per residue = the...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l741-detail-renderer-cartoondeta
const MIN_SUB = 2;
let detailCur = 1;
// INVARIANT: SAMPLING IS THE CONTROL, AND NOTHING ELSE.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l764-sampling-is-the-control-and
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
// INVARIANT: ... except in Richardson, where the highlight is BROAD.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l905-except-in-richardson-wh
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
// INVARIANT: Richardson mode LIGHTENS the inner face instead of shadowing it.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l932-richardson-mode-lightens-the
const RICH_INNER_TINT = 0.68;
// INVARIANT: ...AND THE SIGN OF THE CONCAVITY HAS TO MEAN SOMETHING BEFORE IT MAY DECIDE A COLOUR.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l952-and-the-sign-of-the-conca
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

const {
    paperTile, _rdMapSheetSides, _rdProjectSheets, _rdFlattenSheets,
    _rdPaceAnim, _rdEmitSlabInk, _rdOneSided, _rdSideOf,
} = window.py2dmolCartoonHelpers({
    PENCIL_GRIT, PENCIL_MOTTLE, PENCIL_TOOTH,
    HK1_A, HK1_B, HK1_C, HT1_A, HT1_B, HT1_C,
    PACE_BREAK_A, PACE_CURVE, PACE_FLOOR, PACE_SMOOTH,
    SHEET_FLAT_CYCLES, len3, localFrame,
});
const {
    buildBasePlates, _rdBaseCode, _rdIsPurine, _rdPredictPairs,
    _drBaseDirAt, _drBuildNASides, _drElRunsAlign,
} = window.py2dmolCartoonNucleic({
    LIGHT, NA_AXIS_WIN, NA_JOINT_CLEAR, NA_PLATE_SEG, len3, subFloor,
    NA_AXIS_OFF, NA_BASE_SEP_MAX, NA_COPLANAR_MIN, NA_GROW_ROUNDS,
    NA_PAIR_IDEAL, NA_PAIR_MAX, NA_PAIR_MIN, NA_PAIR_SEQ_GAP, NA_PURINES,
    NA_RISE_MAX, NA_RISE_MIN, NA_RUN_W, NA_WOBBLE_RUN_W, cellKey,
    predictBaseFrames, NA_BASE_DIR_D, NA_BASE_DIR_R, NA_LOCAL_DIR_D,
    NA_LOCAL_DIR_R, NA_TRACK_DEFAULT, NA_TWIST_MAX,
    _drNaAxisAt, _drNaTanAt, _drOrtho, _drWrapIdx,
});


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
    // INVARIANT: Outline width follows the outline control, matching the ribbon style: black ink under/between the fills.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1180-outline-width-follows-the-ou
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
    // INVARIANT: the pencil is TRACED from the ink pass, so a sketch must keep it HYSTERESIS.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1274-the-pencil-is-traced-from-th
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
    // INVARIANT: NO INK ANYWHERE WHILE A DRAWING IS UP, OR WHILE A GESTURE HAS DROPPED IT.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1312-no-ink-anywhere-while-a-draw
    const paintInkW = (anim || dropInk) ? 0 : outlineW;
    // INVARIANT: SELECTION INK. The selected residues are outlined using the ink pass itself rather than a separate overlay: the silhouette...
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1329-selection-ink-the-selected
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
    // INVARIANT: ... which also means the ink pass has to RUN when the outline is off but something is selected.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1364-which-also-means-the-ink
    const inkWanted = (outlineW || !!selInk || !!anim) && !dropInk;
    renderer._inkRan = inkWanted;
    // Edge candidates for the ink pass (hull silhouette + crease edges)
    const inkCurves = [];
// INVARIANT: THE SILHOUETTE OF A SLAB STRIP, as ink prims.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l1396-the-silhouette-of-a-slab-str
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
    // INVARIANT: LOOP STYLE. 'tube' (default) is the original stroked round tube.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1504-loop-style-tube-default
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
    // INVARIANT: AFTER hasColorOverrides, NOT BEFORE IT.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1545-after-hascoloroverrides-not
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

    // INVARIANT: AN INK CURVE IS THE PAINTER'S, AND THE HARVEST THROWS EVERY ONE AWAY.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1611-an-ink-curve-is-the-painter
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
        if (renderer._ssColorKey === secKey && renderer._ssColorSec && renderer._ssColorLadders) {
            sec = renderer._ssColorSec;
            ladders = renderer._ssColorLadders;
            renderer._cartoonSec = sec;
            renderer._cartoonSecKey = secKey;
            renderer._cartoonLadder = ladders;
            renderer._cartoonLadderKey = secKey;
            renderer._cartoonSecStable = secStable;
            renderer._cartoonSecAge = 0;
        } else {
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
    // INVARIANT: set renderer._posProbe = null before a render to receive the drawn positions; used by the smoothing checks to measure...
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l1851-set-renderer-posprobe-nul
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

    // INVARIANT: Every filled quad in the cartoon goes through painter.quad().
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l2146-every-filled-quad-in-the-car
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
    // INVARIANT: THE DEPTH SORT IS THE PAINTER'S, AND THE GPU IS NOT A PAINTER.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l2233-the-depth-sort-is-the-painte
    if (!renderer._probeOnly) prims.sort((a, b) => a.z - b.z);
    if (renderer._phase) { renderer._phase.prims = prims.length;
        renderer._phase.sorted = (typeof performance !== 'undefined' ? performance.now() : 0); }
    // INVARIANT: GEOMETRY ONLY. A consumer that wants the primitives and not the picture - the GPU prototype harvesting a mesh - has everything...
    // Full note: docs/INCIDENT_HISTORIES.md#geom-l2266-geometry-only-a-consumer-th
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

// INVARIANT: ONE RUN OF THE CHAIN - a stretch of consecutive polymer positions - turned into ribbon, sheet, arrow, tube or nucleic rail.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l2299-one-run-of-the-chain-a-str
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
        const whole = !frameProbe && a0 === 0 && e0 === nsub;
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
            Lp: whole ? Lp : Lp.slice(a0, e0 + 1),
            Lm: whole ? Lm : Lm.slice(a0, e0 + 1),
            Rp: whole ? Rp : Rp.slice(a0, e0 + 1),
            Rm: whole ? Rm : Rm.slice(a0, e0 + 1),
            oN: whole ? oN : oN.slice(a0, e0 + 1),
            oB: whole ? oB : oB.slice(a0, e0 + 1),
            oT: whole ? oT : oT.slice(a0, e0 + 1),
            oK: whole ? oK : oK.slice(a0, e0 + 1),
            oLb: whole ? oLb : oLb.slice(a0, e0 + 1),
            oLn: whole ? oLn : oLn.slice(a0, e0 + 1),
            oLt: whole ? oLt : oLt.slice(a0, e0 + 1),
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
            // INVARIANT: SS COLOURING IS PER-INTERVAL, NOT PER-RESIDUE.
            // Full note: docs/INCIDENT_HISTORIES.md#geom-l3175-ss-colouring-is-per-interval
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
            // INVARIANT: A COLOUR BELONGS TO A RESIDUE, BUT AN INTERVAL SPANS TWO.
            // Full note: docs/INCIDENT_HISTORIES.md#geom-l3204-a-colour-belongs-to-a-residu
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
                // INVARIANT: THE OVERRIDE ON TOP, NOT THE WHOLE FAR COLOUR.
                // Full note: docs/INCIDENT_HISTORIES.md#geom-l3253-the-override-on-top-not-the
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
                // INVARIANT: The whole interval is ONE strip primitive holding all its subdivision stations.
                // Full note: docs/INCIDENT_HISTORIES.md#geom-l3307-the-whole-interval-is-one-st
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
                // INVARIANT: Ribbons have THICKNESS. An infinitely thin strip projects to a degenerate sliver at tangency, and everything downstream of...
                // Full note: docs/INCIDENT_HISTORIES.md#geom-l3393-ribbons-have-thickness-an-i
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
                // INVARIANT: Slab corners at chain parameter u in [0, 1]: width direction n (C1 Hermite - tangents shared across residue boundaries, so the...
                // Full note: docs/INCIDENT_HISTORIES.md#geom-l3511-slab-corners-at-chain-parame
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
                // INVARIANT: In continuous mode the chain is one uninterrupted strip, so the only cross-section rims are the run's own termini - capping at...
                // Full note: docs/INCIDENT_HISTORIES.md#geom-l3603-in-continuous-mode-the-chain
                const iP = iPrev;
                // INVARIANT: A ring has no first or last residue, so lo and hi are not element ends and get no cap.
                // Full note: docs/INCIDENT_HISTORIES.md#geom-l3631-a-ring-has-no-first-or-last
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

// INVARIANT: SIDE CHAINS, LIGANDS AND CONTACTS: everything drawn as a STICK rather than as a ribbon, and the ribbon-surface geometry the...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l3679-side-chains-ligands-and-con
const STICK_FLAT_PX = 2.0;
// The half-width is a module constant and stays one - it multiplies every
// section corner of every bond, so there is no reason to hand it back through
// a call. (An earlier version returned the pair as `{hw, ht}` and appeared to
// cost 2.6 ms of 18.4 on 1EHZ; six counterbalanced rounds instead of three
// put that at -1.6%, which is the harness floor. The pair of shapes is a
// matter of taste and the measurement said nothing - recorded because three
// rounds at this size will say it again.)
const STICK_HW = LIGAND_STICK_H * (LIGAND_WIDTH / 3);
// INVARIANT: HALF-THICKNESS FOLLOWS THE THICKNESS CONTROL, and the control is a thickness in ANGSTROM - the value is the total, so the half...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l3729-half-thickness-follows-the-t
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
// INVARIANT: TUBE STARTS FROM THE RIBBON VALUES, but it is a STYLE in its own right - tube and cartoon are the two the Style control offers...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l3946-tube-starts-from-the-ribbon
LOOK_DEFAULTS.tube = Object.assign({}, LOOK_DEFAULTS.ribbon, {
    // the heavier outline tube has always had; Ribbon is 2.0, Richardson 1.0
    outlineWidth: 3.0,
});

// INVARIANT: Colour by secondary structure.
// Full note: docs/INCIDENT_HISTORIES.md#geom-l3968-colour-by-secondary-structur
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
// INVARIANT: THE SAME STATEMENT THE MESH KEYS ASK FOR (core/mol.js:_coordsKey): which objects, which frames, how many positions, and three...
// Full note: docs/INCIDENT_HISTORIES.md#geom-l4155-the-same-statement-the-mesh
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
    const secT0 = (typeof window !== 'undefined') ? performance.now() : 0;
    if (typeof window !== 'undefined') {
        _DBG.ssBuilds = (_DBG.ssBuilds || 0) + 1;
    }
    const groupSrcC = renderer.sourceGroups ? renderer.sourceGroups() : null;
    const assigned = assignSecondary(renderer.coords, n, renderer.positionTypes,
        { names: renderer.positionNames,
            rings: ringsOf(renderer.segmentIndices, n),
            groups: (groupSrcC && groupSrcC.length === n) ? groupSrcC : null,
            links: linksOf(renderer.segmentIndices, n) });
    const sec = applySse(assigned.sec, renderer);
    renderer._ssColorSec = sec;
    renderer._ssColorLadders = assigned.ladders;
    renderer._ssColorKey = key;
    if (typeof window !== 'undefined') {
        _DBG.ssMs = (_DBG.ssMs || 0) + (performance.now() - secT0);
    }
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
            // INVARIANT: THE POSITION THE RENDERER RESOLVES A SEGMENT FROM, NOT idx1.
            // Full note: docs/INCIDENT_HISTORIES.md#geom-l4381-the-position-the-renderer-re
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
