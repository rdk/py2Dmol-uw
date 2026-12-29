// ============================================================================
// src/core/mol_config.js
// ----------------------
// AI Context: SELECTORS, CAMERA CONSTANTS, VEC3, COLOR PALETTES & NORMALIZECONFIG
// Extracted verbatim from src/core/mol.js (classic global script scope).
// ============================================================================
// ============================================================================
// src/core/mol.js
// -----------------------------
// AI Context: CORE RENDERER (Pseudo3DRenderer)
// - This is the heart of the visualization.
// - Implements `Pseudo3DRenderer` class.
// - Handles 3D projection, depth sorting, and canvas drawing.
// - Manages the scene graph (objects, frames, atoms).
// - Handles user interaction (rotation, zoom, selection).
// - Shared by both the Python widget and the standalone Web App.
// ============================================================================
// GLOBAL REGISTRY
// ============================================================================
// Global registry for all viewer instances
if (!window.py2dmol_viewers) {
    window.py2dmol_viewers = Object.create(null);
}


// Registry for custom color modes (e.g., "binding", "conservation", etc.)
if (!window.py2dmol_customColors) {
    window.py2dmol_customColors = {};
}

// ...and NO register helper. There was a six-line registerCustomColorMode here
// that nothing ever called: the one real registrant, cartoon/geom.js's 'ss',
// writes the table itself because it has to work when loaded alone. A public
// extension point the only extension cannot use is not one.

/**
 * Get all valid color modes (including custom ones)
 */
// INVARIANT: ONE WAY TO SAY WHICH RESIDUES AT MODULE SCOPE IN core/mol.js, NOT IN THE EMBED.
// Full note: docs/INCIDENT_HISTORIES.md#mol-l33-one-way-to-say-which-residue

// `object`, NOT `name`. Two different questions were both spelled name:
// which object do you mean (this), and what shall I call the one you are
// loading (v.load's second argument). One word for both is how you end up
// reading a selector and not knowing which it is.
const SELECTOR_KEYS = ['object', 'chain', 'positions', 'range',
    'residues', 'type', 'near', 'angstroms', 'not'];

/** A selector, as the Set of position indices it names. */
/** [a, b) as a list, which is what Python's (start, end) tuple means. */
function selectorRange(a, b) {
    const out = [];
    for (let i = a; i < b; i++) out.push(i);
    return out;
}

function positionsFor(renderer, sel) {
    const n = (renderer.coords || []).length;
    if (sel === undefined || sel === null || sel === 'all') {
        return new Set(selectorRange(0, n));
    }
    // ...the two shorthands. A string is a chain because a chain id is the one
    // thing anybody writes bare; an array or Set is positions.
    if (typeof sel === 'string') sel = { chain: sel };
    else if (Array.isArray(sel) || sel instanceof Set) sel = { positions: sel };
    if (typeof sel !== 'object') {
        throw new Error('py2Dmol: a selector is a chain id, a list of positions,'
            + ` or an object with ${SELECTOR_KEYS.join('/')} - got ` + typeof sel);
    }
    // A TYPO MUST NOT SELECT EVERYTHING. {chian: 'B'} matches no key, narrows
    // nothing, and would quietly mean "the whole structure" - which for hide()
    // is the entire model disappearing and for setColor is every residue
    // repainted. Named keys only.
    for (const k of Object.keys(sel)) {
        if (!SELECTOR_KEYS.includes(k)) {
            throw new Error(`py2Dmol: unknown selector key ${JSON.stringify(k)}`
                + ` - expected ${SELECTOR_KEYS.join(', ')}`);
        }
    }

    // WHICH OBJECT, first. With several structures merged, the arrays are one
    // array and an object owns a slice of it; naming one makes `positions` and
    // `range` that object's own numbering, which is what a caller who loaded it
    // under a name means by "position 4". With no name they are the merged
    // array's, and for the single-structure case those are the same thing.
    const win = (sel.object && renderer.localRangeOf)
        ? renderer.localRangeOf(sel.object) : { off: 0, end: Infinity };
    const lo = win.off;
    const hi = Math.min(n, win.end === Infinity ? n : win.end);

    let out;
    if (sel.positions || sel.range) {
        out = new Set();
        const push = (i) => { const k = i + lo; if (k >= lo && k < hi) out.add(k); };
        if (sel.positions) for (const i of sel.positions) push(i);
        if (sel.range) for (const i of selectorRange(sel.range[0], sel.range[1])) push(i);
    } else {
        out = new Set(selectorRange(lo, hi));
    }
    // ONE KEY FOR ONE IDEA. This was `chain` for one and `chains` for several,
    // which is two spellings of the same question and a coin toss every time
    // you write it. One key, and it takes either.
    if (sel.chain !== undefined) {
        const want = new Set([].concat(sel.chain));
        for (const i of [...out]) {
            if (!want.has((renderer.chains || [])[i])) out.delete(i);
        }
    }
    if (sel.residues) {
        const want = new Set(sel.residues);
        for (const i of [...out]) {
            if (!want.has((renderer.residueNumbers || [])[i])) out.delete(i);
        }
    }
    // ...WHAT KIND OF THING IT IS. 'L' is a ligand, 'P' protein, 'N' nucleic -
    // the renderer's own per-position type, which is how it decides what to
    // draw. {type: 'L'} is the whole of "select the ligand", which otherwise
    // means knowing its residue number.
    if (sel.type) {
        const want = new Set([].concat(sel.type));
        for (const i of [...out]) {
            if (!want.has((renderer.positionTypes || [])[i])) out.delete(i);
        }
    }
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
    if (sel.near !== undefined) {
        const seed = positionsFor(renderer, sel.near);
        const cut = Number(sel.angstroms !== undefined ? sel.angstroms : 5);
        const near = renderer.residuesWithin
            ? renderer.residuesWithin(seed, cut) : seed;
        for (const i of [...out]) if (!near.has(i)) out.delete(i);
        // ...the seed itself is part of the answer unless asked otherwise,
        // because "within 5 A of the ligand" that excludes the ligand is a
        // different question and the caller can say {not: ...} for it.
    }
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
    if (sel.not !== undefined) {
        for (const i of positionsFor(renderer, sel.not)) out.delete(i);
    }
    return out;
}


/**
 * WRITE A FRAMING AS ONE ACT.
 *
 * `extent` and `extentAspect` are one fact in two fields, and every camera bug
 * in this file came from writing one without the other or with a different
 * convention: orient normalising by the 3D radius while focus normalised by
 * `max(hx, hy)`, the aspect assigned on completion while the extent
 * interpolated, a session saving the first and not the second.
 *
 * The fields STAY - they are copied by Object.assign, serialised into sessions
 * and stored per object, and an accessor property survives none of that - but
 * nothing writes them apart any more. Give this the half-spans and it puts
 * both down together, in one convention: the extent is the larger half-span
 * and the aspect is the pair over it, so `extent * aspect.x === half.x`
 * exactly.
 *
 * @param {Object} viewerState the camera to write into
 * @param {{x: number, y: number}|null} half Angstrom, or null for "no framing
 *     of its own", which is what falls back to the object's own extent.
 */
/**
 * The pair `setViewSpan` wants, from the three fields a caller measured in.
 *
 * The inverse of what setViewSpan stores, and the second half of having one
 * convention: orient measures a radius and a shape, focus measures a radius
 * and a shape, and both had written this multiplication out themselves - twice
 * each, once for the jump and once for the flight.
 *
 * `zoom` divides, because `_viewHalfSpan` divides by it on the way back out;
 * pass 1 (or nothing) for a span that is not being scaled by the reader's
 * multiplier.
 */
// How far the camera stands back, for a given ortho setting and a given
// structure. 1.5x the structure at ortho 0, 20x at ortho 1 - so "orthographic"
// is a camera far enough away that the divergence is invisible rather than a
// separate projection.
const PERSPECTIVE_MIN_MULT = 1.5;
const PERSPECTIVE_MAX_MULT = 20.0;
const PERSPECTIVE_STD_DEV_MULT = 2.0;
const PERSPECTIVE_DEFAULT_SIZE = 30.0;

/**
 * The focal length an ortho setting asks for, against what is on screen.
 *
 * Written out in the ortho slider's handler and, until it was deleted, again
 * in parts/orient.js - which is how a flight came to move the perspective and
 * the zoom at once. One copy, and the slider is now just one of its callers.
 */
function focalLengthFor(stats, ortho) {
    let baseSize = PERSPECTIVE_DEFAULT_SIZE;
    if (stats && stats.stdDev > 0) baseSize = stats.stdDev * PERSPECTIVE_STD_DEV_MULT;
    else if (stats && stats.maxExtent > 0) baseSize = stats.maxExtent;
    const t = (typeof ortho === 'number') ? ortho : 1;
    const mult = (t >= 1) ? PERSPECTIVE_MAX_MULT
        : PERSPECTIVE_MIN_MULT + (PERSPECTIVE_MAX_MULT - PERSPECTIVE_MIN_MULT) * t;
    return baseSize * mult;
}

function halfSpanOf(extent, aspect, zoom) {
    if (!(extent > 0)) return null;
    const z = (zoom > 0) ? zoom : 1;
    return {
        x: extent * ((aspect && aspect.x > 0) ? aspect.x : 1) / z,
        y: extent * ((aspect && aspect.y > 0) ? aspect.y : 1) / z,
    };
}

function setViewSpan(viewerState, half) {
    viewerState._wholeSceneSpan = false;
    viewerState._baseHalf = null;
    if (!half || !(half.x > 0) || !(half.y > 0)) {
        viewerState.extent = null;
        viewerState.extentAspect = null;
        return;
    }
    const e = Math.max(half.x, half.y);
    viewerState.extent = e;
    viewerState.extentAspect = { x: half.x / e, y: half.y / e };
}
if (typeof window !== 'undefined') {
    window.py2dmolSetViewSpan = setViewSpan;
    window.py2dmolHalfSpanOf = halfSpanOf;
    window.py2dmolFocalLengthFor = focalLengthFor;
}

// INVARIANT: 'object' only means anything with more than one object merged in, and is what 'auto' resolves to there - see setCoords.
// Full note: docs/INCIDENT_HISTORIES.md#mol-l290-object-only-means-anything
/**
 * 🔴 CALLED TWO MILLION TIMES ON A CAPSID LOAD, AND IT BUILT THREE ARRAYS EACH
 * TIME. `_getEffectiveColorMode(atIndex)` asks for the list on every call and
 * is asked once per POSITION, so a 2,081,520-residue load made 2,077,432 calls
 * of a function that allocates a literal, an Object.keys and a concat - about
 * six million arrays, which is a good share of the 13.8% the garbage collector
 * took of that load.
 *
 * The answer only changes when something registers or removes a custom mode,
 * and cartoon/geom.js registers `ss` once on load. Cached against the table's
 * IDENTITY and its key COUNT, so replacing the table or adding to it is
 * noticed; the count is taken with a for-in rather than Object.keys, because
 * Object.keys is itself the allocation being avoided.
 *
 * 🔴 THE CACHE HANGS ON THE FUNCTION OBJECT ON PURPOSE. tests/interaction.js
 * LIFTS this function on its own - `L.topFunction(name)` evaluated into a bare
 * global - so a module-scope variable beside it does not exist in that scope,
 * and referring to one is how an earlier attempt at this broke with
 * "BUILTIN_COLOR_MODES is not defined".
 *
 * 🔴 AND THE ARRAY IS SHARED, so no caller may mutate it. None does today:
 * every reader asks `.includes` or `.length`.
 */
function getAllValidColorModes() {
    const custom = (typeof window !== 'undefined' && window.py2dmol_customColors)
        ? window.py2dmol_customColors : null;
    let n = 0;
    if (custom) {
        for (const k in custom) {
            if (Object.prototype.hasOwnProperty.call(custom, k)) n += 1;
        }
    }
    const self = getAllValidColorModes;
    if (self._modes && self._src === custom && self._n === n) return self._modes;
    const builtinModes = ['auto', 'chain', 'rainbow', 'plddt', 'deepmind',
        'entropy', 'object', 'hydrophobicity'];
    const customModes = custom ? Object.keys(custom) : [];
    self._src = custom;
    self._n = n;
    self._modes = builtinModes.concat(customModes);
    return self._modes;
}


// ============================================================================
// VIEWER INITIALIZATION
// ============================================================================

/**
 * Initializes a py2dmol viewer instance within a specific container.
 * All logic is scoped to this container.
 * @param {HTMLElement} containerElement The root <div> element for this viewer.
 */

// INVARIANT: THE VOCABULARY, at module scope.
// Full note: docs/INCIDENT_HISTORIES.md#mol-l382-the-vocabulary-at-module-sc

// Helper function to normalize ortho value from old (50-200) or new (0-1) format
function normalizeOrthoValue(value) {
    if (typeof value !== 'number') return 1.0; // Default
    if (value >= 50 && value <= 200) {
        // Old format: convert 50-200 to 0-1
        return (value - 50) / 150;
    }
    if (value >= 0 && value <= 1) {
        // New format: already normalized
        return value;
    }
    return 0.5; // Default if out of range
}

// ============================================================================
// VECTOR MATH
// ============================================================================
class Vec3 {
    constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
    add(v) { return new Vec3(this.x + v.x, this.y + v.y, this.z + v.z); }
    sub(v) { return new Vec3(this.x - v.x, this.y - v.y, this.z - v.z); }
    mul(s) { return new Vec3(this.x * s, this.y * s, this.z * s); }
    dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
    length() { return Math.sqrt(this.dot(this)); }
    distanceToSq(v) { const dx = this.x - v.x, dy = this.y - v.y, dz = this.z - v.z; return dx * dx + dy * dy + dz * dz; }
    normalize() {
        const len = this.length();
        return len > 0 ? this.mul(1 / len) : new Vec3(0, 0, 1);
    }
}
function rotationMatrixX(angle) { const c = Math.cos(angle), s = Math.sin(angle); return [[1, 0, 0], [0, c, -s], [0, s, c]]; }
function rotationMatrixY(angle) { const c = Math.cos(angle), s = Math.sin(angle); return [[c, 0, s], [0, 1, 0], [-s, 0, c]]; }
function multiplyMatrices(a, b) { const r = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i][j] += a[i][k] * b[k][j]; return r; }
// ============================================================================
// COLOR UTILITIES
// ============================================================================
const pymolColors = ["#33ff33", "#00ffff", "#ff33cc", "#ffff00", "#ff9999", "#e5e5e5", "#7f7fff", "#ff7f00", "#7fff7f", "#199999", "#ff007f", "#ffdd5e", "#8c3f99", "#b2b2b2", "#007fff", "#c4b200", "#8cb266", "#00bfbf", "#b27f7f", "#fcd1a5", "#ff7f7f", "#ffbfdd", "#7fffff", "#ffff7f", "#00ff7f", "#337fcc", "#d8337f", "#bfff3f", "#ff7fff", "#d8d8ff", "#3fffbf", "#b78c4c", "#339933", "#66b2b2", "#ba8c84", "#84bf00", "#b24c66", "#7f7f7f", "#3f3fa5", "#a5512b"];
const colorblindSafeChainColors = [
    "#1F77B4", "#FF7F0E", "#2CA02C", "#D62728", "#9467BD",
    "#8C564B", "#E377C2", "#7F7F7F", "#BCBD22", "#17BECF",
    "#AEC7E8", "#FFBB78", "#98DF8A", "#FF9896", "#C5B0D5",
    "#C49C94", "#F7B6D2", "#C7C7C7", "#DBDB8D", "#9EDAE5",
    "#393B79", "#637939", "#8C6D31", "#843C39", "#7B4173",
    "#5254A3", "#8CA252", "#BD9E39", "#AD494A", "#A55194"];
// Perspective is not a flag, it is what an ortho value below 1 MEANS. Read
// through here so there is one definition; `ortho` missing (an old saved
// state) reads as fully orthographic, which is what those sessions had.
const isPerspective = (vs) => (vs && typeof vs.ortho === 'number')
    ? vs.ortho < 1
    : false;

const LIGHTEN_FACTOR = 0.25;

// Named color map for common color names
// Selection indicator. The cartoon plugin has its own copy of the colour
// (cartoon/geom.js, SELECTION_INK_CSS) because it is a separate file
// loaded independently; keep the two in step. The WIDTHS differ by design:
// this style adds to its line width, the cartoon sets an absolute stroke,
// hence EXTRA here and WIDTH there.
// Click targets are sized from the tube stroke, but the cartoon draws a
// ribbon several times wider; without this the fat parts of a helix are
// not clickable. Kept modest so background clicks still deselect.
const PICK_WIDTH_SCALE = 2.2;

const SELECTION_INK_CSS = 'rgb(255, 190, 0)';
const SELECTION_INK_EXTRA = 5;
// INVARIANT: SELECTION HALO. Painted as a translucent band OVER the finished drawing rather than inked into the geometry, so it does not go...
// Full note: docs/INCIDENT_HISTORIES.md#mol-l466-selection-halo-painted-as-a
const SIDECHAIN_WIDTH = 0.5;
// How far an atom can sit from its residue's trace point: an arginine's tip
// is ~7 A from its CA and a purine's ~7 from its C4'. Used to widen a
// distance search's first pass, so the exact one never misses a pair.
const SIDECHAIN_REACH_A = 8;
// A CONTACT IS ONE WIDTH IN BOTH STYLES, and does not follow the Line Width
// control in either. That control sets how heavy the BACKBONE is drawn; a
// contact is an annotation over the structure, and one that changed weight
// with the backbone stopped reading as a separate mark.
//
// HALF of what tube used to draw at its widest: the Line Width slider tops
// out at 4.7 and TYPE_BASELINES gives a contact half of that, so 2.35, and
// half again is 1.175. That is what a weight of 1.0 means - full width for
// a contact - and the per-contact slider only takes it down from there.
//
// cartoon/geom.js carries the same number as CONTACT_WIDTH; the two are
// checked against each other in tests/interaction.js, since a contact that
// changes width when you switch style is exactly what this exists to stop.
const CONTACT_WIDTH_A = 1.175;
// TWO MARKS AND A THIRD OPTION, chosen by `selectionMark` - see
// docs/SELECTION_MARK.md for the six that were drawn and the two rejected.
//
//   'highlight'  the band below, laid over the residue. The default, and what
//                this has always been.
//   'outline'    the same band with its middle punched out, so what reaches
//                the canvas is the rim and the geometry inside is untouched.
//                Thin enough to be quiet BECAUSE it covers nothing - the
//                highlight has to be pale for the opposite reason.
//   'none'       no mark. Legible only where something else says where you
//                are; in focus mode the zoom does, up to a point.
const SELECTION_MARKS = ['highlight', 'outline', 'none'];
const SELECTION_HALO_CSS = 'rgba(255, 255, 0, 0.45)';
// ...and the same colour split in two, for the scratch layer: opaque while
// the widths are drawn, composited once at the alpha they share.
const SELECTION_HALO_SOLID_CSS = 'rgb(255, 255, 0)';
const SELECTION_HALO_ALPHA = 0.45;
// The hover MARK has no colour of its own: it is the selection band, drawn
// over what the pointer is on. Only the readout needs one, and it follows
// the paper rather than sitting on a plate of its own.
const HOVER_TEXT_LIGHT_CSS = 'rgba(40, 40, 40, 0.9)';    // on white paper
const HOVER_TEXT_DARK_CSS = 'rgba(235, 235, 235, 0.9)';  // on the 3d preset's black
const HOVER_TEXT_MARGIN = 10;
// INVARIANT: HOW FAR THE BAND REACHES PAST THE GEOMETRY, as a multiple of what is drawn rather than a number of pixels.
// Full note: docs/INCIDENT_HISTORIES.md#mol-l526-how-far-the-band-reaches-pas
const SELECTION_HALO_RADIUS_FRAC = 0.5;
/**
 * How wide the band over something of drawn radius `rad` is - a DIAMETER,
 * because it is used as a stroke width.
 *
 * Module scope so it can be tested: the proportion it holds is the whole
 * point of it, and it is not visible in a screenshot of one zoom.
 */
function selectionBandFor(rad, pxScale, ref, gain) {
    const r = rad || 2;
    // THE RING IS A PEN, THE INNER EDGE IS THE THING. Its thickness comes
    // from `ref` - the ordinary residue radius at this view - and not from
    // r, so a mark sticks out by the same amount whatever it is drawn
    // around. Defaults to r, which is the same number for everything that
    // is drawn at the residue radius, so this changes nothing there.
    const g = (typeof gain === 'number') ? gain : SELECTION_HALO_GAIN;
    const m = g * (ref === undefined ? r : ref);
    return 2 * Math.max(r + m, SELECTION_HALO_MIN_PX * pxScale);
}
const SELECTION_HALO_GAIN = 1.3;
// ...AND THE OUTLINE'S OWN, because the gain belongs to the SHAPE: a band
// reads at its outer edge and a ring at its inner one, so the number that puts
// a wash's edge in the right place leaves an outline standing off the thing it
// traces. 1.0 hugs it.
const SELECTION_OUTLINE_GAIN = 1.0;
// A pencil line, and it follows the paper: an ink line on the 3d preset's
// black says nothing is selected at all, which is worse than saying it loudly.
// The same rule the hover readout follows.
const SELECTION_OUTLINE_LIGHT = 'rgb(40, 42, 55)';    // on white paper
const SELECTION_OUTLINE_DARK = 'rgb(238, 238, 244)';  // on black
const SELECTION_OUTLINE_ALPHA = 0.45;
const SELECTION_OUTLINE_PX = 1.4;
const SELECTION_HALO_MIN_PX = 2.5;

const namedColorsMap = {
    "red": "#ff0000", "green": "#00ff00", "blue": "#0000ff", "yellow": "#ffff00", "cyan": "#00ffff", "magenta": "#ff00ff",
    "orange": "#ffa500", "purple": "#800080", "pink": "#ffc0cb", "brown": "#8b4513", "gray": "#808080", "grey": "#808080",
    "white": "#ffffff", "black": "#000000", "lime": "#00ff00", "navy": "#000080", "teal": "#008080",
    "silver": "#c0c0c0", "maroon": "#800000", "olive": "#808000", "aqua": "#00ffff", "fuchsia": "#ff00ff"
};

// Swatches for the selection colour picker: the SAME colours chains are
// drawn in, so the palette is the app's own vocabulary rather than a second
// one to learn - pick "the green one" and you get the green chains are.
// Follows colourblind mode for the same reason. Three neutrals are appended
// because white/grey/black are constantly wanted and are not chain colours.
// white / grey / black are constantly wanted and are not chain colours, so
// they join the end of the same run rather than sitting in a row of their own.
const PALETTE_NEUTRALS = ['#FFFFFF', '#808080', '#000000'];

// INVARIANT: ...AND THE PICKER'S OWN COLOURS ARE PyMOL'S, ORGANISED AS PyMOL ORGANISES THEM: one ROW PER FAMILY, each running its own...
// Full note: docs/INCIDENT_HISTORIES.md#mol-l606-and-the-picker-s-own-colo
const PYMOL_COLOR_FAMILIES = [
    // reds
    ['#ff0000', '#ff3333', '#b24c66', '#ba8c85', '#ff9999', '#ff8080', '#d93380', '#b22121', '#993333', '#8e391c', '#a6522b'],
    // greens
    ['#00ff00', '#33ff33', '#80ff00', '#85bf00', '#8cb266', '#a6e6a6', '#00ff80', '#80ff80', '#bfff40', '#339933'],
    // blues
    ['#0000ff', '#4c4cff', '#0080ff', '#8080ff', '#bfbfff', '#3380cc', '#8000ff', '#4040a6', '#1a1a99'],
    // yellows
    ['#ffff00', '#ffff33', '#ffff80', '#ffde5e', '#bfff40', '#fcd1a6', '#b88c4c'],
    // magentas
    ['#ff00ff', '#ff33cc', '#ff0080', '#ffa6d9', '#ffbfde', '#b28080', '#ff80ff', '#8c4099', '#bf00bf', '#991a99'],
    // cyans
    ['#00ffff', '#ccffff', '#80ffff', '#40ffbf', '#00bfbf', '#1a9999', '#66b2b2'],
    // oranges
    ['#ff8000', '#ff8c26', '#ffb233', '#ffcc80', '#ffde5e', '#c4b200', '#99991a'],
    // tints
    ['#fcd1a6', '#a6e6a6', '#bfbfff', '#ffff80', '#ffbfde', '#ccffff', '#ffcc80', '#d9d9ff'],
    // grays
    ['#ffffff', '#e8e8e8', '#cecece', '#b4b4b4', '#9b9b9b', '#818181', '#676767', '#4d4d4d', '#343434', '#1a1a1a', '#000000'],
];

function getPaletteColors(colorblind) {
    // COLOURBLIND MODE KEEPS ITS OWN LIST, which is a categorical palette
    // chosen to stay distinguishable - reorganising it by hue would be
    // organising the thing it exists to avoid relying on.
    if (!colorblind) return PYMOL_COLOR_FAMILIES.map((row) => row.slice());
    const src = chainColorsColorblind;
    const rgbToHex = (c) => '#' + [c.r, c.g, c.b]
        .map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    const cells = src
        .map((c) => (typeof c === 'string' ? c : rgbToHex(c)))
        .concat(PALETTE_NEUTRALS);
    // One continuous grid. The row width is chosen so the last row is not a
    // near-empty stub - with 42 chain colours + 3 neutrals, 14 per row left a
    // single black swatch stranded on a row of its own.
    const perRow = Math.ceil(cells.length / Math.max(1, Math.round(cells.length / 15)));
    const rows = [];
    for (let i = 0; i < cells.length; i += perRow) rows.push(cells.slice(i, i + perRow));
    return rows;
}
window.py2dmol_paletteColors = getPaletteColors;
// ...and the colour MODES, beside the colours and for the same reason: the
// selection panel offers both now, and app/main.js reads its list from here
// rather than keeping one. getAllValidColorModes already folds in whatever
// cartoon/geom.js and anyone else registered in py2dmol_customColors, so a
// mode that exists is a mode the picker can offer.
window.py2dmol_colorModes = getAllValidColorModes;

function hexToRgb(hex) {
    if (!hex || typeof hex !== 'string') return { r: 128, g: 128, b: 128 };
    const cache = hexToRgb._c || (hexToRgb._c = new Map());
    const hit = cache.get(hex);
    if (hit !== undefined) return hit;
    const rgb = Object.freeze({
        r: parseInt(hex.slice(1, 3), 16),
        g: parseInt(hex.slice(3, 5), 16),
        b: parseInt(hex.slice(5, 7), 16),
    });
    if (cache.size >= 512) cache.clear();
    cache.set(hex, rgb);
    return rgb;
}
function rgbToHex({ r, g, b }) { const clamp = (v) => Math.max(0, Math.min(255, Math.round(v))); const cr = clamp(r).toString(16).padStart(2, '0'); const cg = clamp(g).toString(16).padStart(2, '0'); const cb = clamp(b).toString(16).padStart(2, '0'); return `#${cr}${cg}${cb}`; }
function lightenRgb(color, factor = LIGHTEN_FACTOR) { return { r: Math.round(color.r * (1 - factor) + 255 * factor), g: Math.round(color.g * (1 - factor) + 255 * factor), b: Math.round(color.b * (1 - factor) + 255 * factor) }; }
function lightenHex(hex, factor = LIGHTEN_FACTOR) { return rgbToHex(lightenRgb(hexToRgb(hex), factor)); }
const chainColors = pymolColors.map(hex => lightenHex(hex));
const chainColorsColorblind = colorblindSafeChainColors.map(hex => lightenHex(hex));
const DEFAULT_GREY = { r: 160, g: 160, b: 160 };
const DEFAULT_CONTACT_COLOR = { r: 255, g: 255, b: 0 };
// hsvToRgb lives in src/io/math.js (shared across all bundles).
function lightenColor(color) { return lightenRgb(color, LIGHTEN_FACTOR); }

// N-term (blue) to C-term (red/yellow); a CYCLIC chain goes all the way
// round the wheel instead, so its two ends meet.
function getRainbowColor(value, min, max, colorblind = false, cyclic = false) {
    if (max - min < 1e-6) return lightenColor(hsvToRgb(240, 1.0, 1.0)); // Default to blue
    if (cyclic && !colorblind) {
        // A ring has no first or last residue, but the ramp does: it runs
        // out of hue at the C-term and puts blue hard against red exactly
        // where the backbone closes, drawing a seam the structure does not
        // have. Going the full circle - blue, cyan, green, yellow, red,
        // magenta, back to blue - makes the colour as continuous as the
        // chain. The span is one residue LONGER than the chain so the step
        // from the last residue round to the first is the same size as
        // every other step, instead of landing on the same hue twice.
        let t = (value - min) / (max - min + 1);
        t = Math.max(0, Math.min(1, t));
        const hue = (240 - 360 * t + 360) % 360;
        return lightenColor(hsvToRgb(hue, 1.0, 1.0));
    }
    if (cyclic && colorblind) {
        // INVARIANT: A dichromat has roughly TWO usable dimensions - luminance and the blue-yellow axis - and the ordinary colourblind ramp is a...
        // Full note: docs/INCIDENT_HISTORIES.md#mol-l713-a-dichromat-has-roughly-two
        const th = 2 * Math.PI * Math.max(0, Math.min(1, (value - min) / (max - min + 1)));
        const u = (1 - Math.cos(th)) / 2;         // 0 blue -> 1 yellow -> 0 blue
        const L = 0.5 + 0.38 * Math.sin(th);      // out in the light, back in the dark
        const base = hsvToRgb(240 - 180 * u, 1.0, 1.0);
        let c;
        if (L >= 0.5) {
            const k = (L - 0.5) * 2 * 0.85;
            c = { r: base.r + (255 - base.r) * k,
                g: base.g + (255 - base.g) * k,
                b: base.b + (255 - base.b) * k };
        } else {
            const k = (0.5 - L) * 2 * 0.8;
            c = { r: base.r * (1 - k), g: base.g * (1 - k), b: base.b * (1 - k) };
        }
        return lightenColor({ r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) });
    }
    let normalized = (value - min) / (max - min);
    normalized = Math.max(0, Math.min(1, normalized));
    const hue = colorblind
        ? 240 - normalized * 180  // Blue (240°) → Yellow (60°)
        : 240 * (1 - normalized);  // Blue (240°) → Red (0°)
    return lightenColor(hsvToRgb(hue, 1.0, 1.0));
}

// pLDDT rainbow: 50 (red/yellow) to 90 (blue)
function getPlddtRainbowColor(value, min, max, colorblind = false) {
    if (max - min < 1e-6) {
        return lightenColor(hsvToRgb(colorblind ? 60 : 0, 1.0, 1.0)); // Default to yellow or red
    }
    let normalized = (value - min) / (max - min);
    normalized = Math.max(0, Math.min(1, normalized));
    const hue = colorblind
        ? 60 + normalized * 180   // Yellow (60°) → Blue (240°)
        : normalized * 240;        // Red (0°) → Blue (240°)
    return lightenColor(hsvToRgb(hue, 1.0, 1.0));
}

function getPlddtColor(plddt, colorblind = false) {
    return getPlddtRainbowColor(plddt, 50, 90, colorblind);
}



// AlphaFold pLDDT color scheme (4 categories based on confidence)
// Based on PyMOL AlphaFold plugin colors
function getPlddtAFColor(plddt, colorblind = false) {
    if (colorblind) {
        // Colorblind-safe: Blue → Green → Yellow → Red
        if (plddt >= 90) return { r: 0, g: 100, b: 255 };      // Blue
        else if (plddt >= 70) return { r: 0, g: 200, b: 100 }; // Green
        else if (plddt >= 50) return { r: 255, g: 255, b: 0 }; // Yellow
        else return { r: 255, g: 0, b: 0 };                    // Red
    } else {
        // Official AlphaFold: Dark Blue → Cyan → Yellow → Orange
        if (plddt >= 90) return { r: 13, g: 87, b: 211 };      // Dark Blue
        else if (plddt >= 70) return { r: 106, g: 203, b: 241 }; // Cyan
        else if (plddt >= 50) return { r: 254, g: 217, b: 54 }; // Yellow
        else return { r: 253, g: 125, b: 77 };                 // Orange
    }
}

// ============================================================================
// HYDROPHOBICITY
// ============================================================================
// Kyte & Doolittle 1982, J Mol Biol 157:105-132 - the hydropathy scale
// everyone means when they say "colour it by hydrophobicity".
//
// BY THREE-LETTER NAME, because that is what a structure carries: the renderer
// keeps positionNames, not a sequence, and a viewer that only knew one-letter
// codes could not answer for the residues a PDB actually names.
const KYTE_DOOLITTLE = {
    ILE: 4.5, VAL: 4.2, LEU: 3.8, PHE: 2.8, CYS: 2.5, MET: 1.9, ALA: 1.8,
    GLY: -0.4, THR: -0.7, SER: -0.8, TRP: -0.9, TYR: -1.3, PRO: -1.6,
    HIS: -3.2, GLU: -3.5, GLN: -3.5, ASP: -3.5, ASN: -3.5, LYS: -3.9,
    ARG: -4.5,
    // ...and the spellings a real file uses for the same residues.
    // Selenomethionine IS a methionine - the connectivity table already knows
    // MSE, so a structure phased that way draws its side chains, and without
    // this row they would have been the one thing on screen coloured grey.
    // The histidine protonation states and CYX come out of Amber and its
    // relatives, which is where a trajectory comes from.
    MSE: 1.9, HID: -3.2, HIE: -3.2, HIP: -3.2, HSD: -3.2, HSE: -3.2,
    HSP: -3.2, CYX: 2.5, CYM: 2.5,
};

// FIVE BUCKETS, NOT A RAMP. A gradient over twenty residues reads as twenty
// slightly different colours, which is a picture you cannot name anything in.
// Buckets you can point at - "the orange ones are the core" - and that is the
// whole reason to colour by hydropathy rather than by anything else.
//
// The ramp is orange to blue, so it survives every kind of colour blindness
// and there is no second table for it - unlike the chain and rainbow palettes,
// which are hue wheels and need one.
const HYDROPHOBICITY_BANDS = [
    { min: 3.0, hex: '#f2994a', label: 'very hydrophobic' },
    { min: 1.0, hex: '#f2c94c', label: 'hydrophobic' },
    { min: -1.0, hex: '#cfd8d4', label: 'neutral' },
    { min: -3.0, hex: '#56b9dc', label: 'hydrophilic' },
    { min: -Infinity, hex: '#187bd1', label: 'very hydrophilic' },
];

/**
 * A residue's hydropathy colour, from its three-letter name.
 *
 * Anything the scale does not name - a nucleotide, a ligand, UNK - comes back
 * GREY rather than the middle band. "No answer" and "neither hydrophobic nor
 * hydrophilic" are different things, and the neutral colour would say the
 * second while meaning the first.
 */
function getHydrophobicityColor(resName) {
    const v = KYTE_DOOLITTLE[(resName || '').toUpperCase()];
    if (v === undefined) return DEFAULT_GREY;
    for (const band of HYDROPHOBICITY_BANDS) {
        if (v >= band.min) return hexToRgb(band.hex);
    }
    return DEFAULT_GREY;
}

// PAE color functions moved to panels/heatmap.js

// ============================================================================
// COLOR RESOLUTION (Unified Hierarchy System)
// ============================================================================

/**
 * Resolves color through the hierarchy: position > chain > frame > object > global
 * @param {Object} context - { frameIndex, posIndex, chainId, renderer }
 * @param {Object} colorSpec - { type: "mode"|"literal"|"advanced", value: ... }
 * @returns {Object} - {resolvedMode: "chain"|"plddt"|etc, resolvedColor: "#hex"|{r,g,b}|null}
 */
function resolveColorHierarchy(context, colorSpec) {
    let { frameIndex, posIndex } = context;
    const { chainId, renderer } = context;
    // EVERY LEVEL OF THIS IS PER OBJECT - a colour set on the object, on
    // one of its frames, on one of its chains, on one of its positions -
    // and in a merged view the position index arriving here belongs to
    // whichever object it came from, not to the current one. Resolved back
    // to that object and its own numbering, or the second structure takes
    // the first one's per-position colours.
    const owner = renderer.ownerOf ? renderer.ownerOf(posIndex) : null;
    const objectName = owner ? owner.name : renderer.currentObjectName;
    const object = renderer.objectsData[objectName];
    if (owner) { posIndex = owner.local; frameIndex = owner.frame; }

    let resolvedMode = renderer.colorMode || 'auto';  // Global default
    let resolvedLiteralColor = null;

    /**
     * One entry of an advanced spec, applied.
     *
     * A STRING NAMING A MODE SELECTS THE MODE AND CANCELS ANY LITERAL BELOW IT;
     * anything else IS the literal. That rule was written out six times - once
     * per level, object/chain/position at both object and frame scope - and had
     * already drifted: the object-level copy did not clear the literal. Harmless
     * only because it runs first, while there is nothing to clear. One copy now.
     */
    const applySpec = (value) => {
        if (typeof value === 'string'
            && getAllValidColorModes().includes(value.toLowerCase())) {
            resolvedMode = value.toLowerCase();
            resolvedLiteralColor = null;
        } else {
            resolvedLiteralColor = value;
        }
    };

    // === Level 1: Object-level color ===
    if (object && object.color) {
        const objColor = object.color;
        if (objColor.type === 'mode') {
            resolvedMode = objColor.value;
        } else if (objColor.type === 'literal') {
            resolvedLiteralColor = objColor.value;
        } else if (objColor.type === 'advanced') {
            // Advanced dict at object level
            const adv = objColor.value;

            // Check object-level key first
            if (adv.object) {
                applySpec(adv.object);
            }

            // Check chain-level at object scope
            if (adv.chain && chainId && Object.prototype.hasOwnProperty.call(adv.chain, chainId)) {
                applySpec(adv.chain[chainId]);
            }

            // Check position-level at object scope (highest priority)
            if (adv.position && adv.position[posIndex] !== undefined) {
                applySpec(adv.position[posIndex]);
            }
        }
    }

    // === Level 2: Frame-level color ===
    if (frameIndex >= 0 && object && object.frames && object.frames[frameIndex]) {
        const frameData = object.frames[frameIndex];
        if (frameData.color) {
            const frameColor = frameData.color;
            if (frameColor.type === 'mode') {
                resolvedMode = frameColor.value;
                resolvedLiteralColor = null;  // Reset literal when switching to mode
            } else if (frameColor.type === 'literal') {
                resolvedLiteralColor = frameColor.value;
                // Keep resolvedMode for fallback, but literal takes priority
            } else if (frameColor.type === 'advanced') {
                const adv = frameColor.value;
                // Check frame-level key first
                if (adv.frame) {
                    applySpec(adv.frame);
                }

                // === Level 3: Chain-level color ===
                if (adv.chain && chainId && Object.prototype.hasOwnProperty.call(adv.chain, chainId)) {
                    applySpec(adv.chain[chainId]);
                }

                // === Level 4: Position-level color (highest priority) ===
                if (adv.position && adv.position[posIndex] !== undefined) {
                    applySpec(adv.position[posIndex]);
                }
            }
        }
    }

    return {
        resolvedMode: resolvedMode,
        resolvedLiteralColor: resolvedLiteralColor
    };
}

// ============================================================================
// RENDERING CONSTANTS
// ============================================================================


// Type-specific baseline multipliers (maintains visual hierarchy)
const TYPE_BASELINES = {
    'L': 0.4,   // Ligands: thinner baseline
    'P': 1.0,   // Proteins: standard baseline
    'D': 1.6,   // DNA: thicker baseline
    'R': 1.6,   // RNA: thicker baseline
    'C': 0.5    // Contacts: half width of proteins
};

// Reference lengths for length normalization (typical segment lengths in Å)
const REF_LENGTHS = {
    'L': 1.5,   // Typical ligand bond
    'P': 3.8,   // Typical protein CA-CA distance
    'D': 5.9,   // Typical DNA C4'-C4' distance (adjacent nucleotides)
    'R': 5.9    // Typical RNA C4'-C4' distance (adjacent nucleotides)
};

// Width calculation parameters
const ATOM_WIDTH_MULTIPLIER = 0.5;      // Fixed width for positions (zero-length segments)

// Shadow/tint parameters
const SHADOW_CUTOFF_MULTIPLIER = 2.0;   // shadow_cutoff = avgLen * 2.0
const TINT_CUTOFF_MULTIPLIER = 0.5;     // tint_cutoff = avgLen * 0.5
const SHADOW_OFFSET_MULTIPLIER = 2.5;   // Proportional offset multiplier
const TINT_OFFSET_MULTIPLIER = 2.5;     // Proportional offset multiplier
const MAX_SHADOW_SUM = 12;              // Maximum accumulated shadow sum (saturating accumulation)

// The clip's soft edge, as a fraction of the slab's thickness. The panel
// shows it as a percentage - 10 - and the renderer works in fractions.
const CLIP_FADE_DEFAULT = 0.1;

// Default nested config used by both Python and standalone HTML
const DEFAULT_CONFIG = {
    viewer_id: null,
    display: {
        size: [300, 300],
        follow: false,
        rotate: false,
        autoplay: false,
        controls: true,
        box: true
    },
    rendering: {
        style: "tube",
        // SUBDIVISIONS PER RESIDUE, 2-8, matching the slider and the
        // Python default. It read 0.5 here, left over from when detail was
        // a fractional sampling density: the constructor rounds and clamps
        // to 2..8, so 0.5 came out as 2 - the LOWEST setting - for any
        // caller that went through normalizeConfig without naming one.
        detail: 4,
        // THE GL CANVAS ON THE PAGE, under the viewer's, instead of copied into
        // it every frame (cartoon/paintgl.js, direct presentation). On: the
        // drawing is then on the layer under the canvas, and a host that reads
        // pixels composes the two or asks for false. A recording holds it off
        // while it runs.
        gpuDirect: true,
        // thickness / cel / highlight / outline_tint / width / arrows /
        // pencil / sheet_flat are deliberately absent: they are resolved
        // per style in the renderer constructor (see PRESET_KEYS in
        // normalizeConfig), so a default here would override the preset.
        shadow: true,
        shadow_strength: 0.5,
        outline: "full",
        ortho: 0.5,
        cyclic: true
    },
    color: {
        mode: "auto",
        colorblind: false
    },
    // The residue x residue heatmap panel. `pae` is the same switch under
    // its old name - see normalizeConfig, which accepts both and hands back
    // ONE object under both keys.
    heatmap: {
        enabled: false,
        size: 300
    },
    // The confidence trace. OFF by default like the heatmap, and for the same
    // reason: it adds a tab to every viewer that exists, and a tab is a
    // layout change rather than a decoration.
    plddt: {
        enabled: false,
        size: 300
    },
    scatter: {
        enabled: false,
        size: 300
    },
    overlay: {
        enabled: false
    },
    // THE SELECTION PANEL, AND THE CLICK THAT FILLS IT - one key, because they
    // are one decision. `selectionEnabled` is off in the constructor on the
    // reasoning that a click which changes a selection nobody can see, act on
    // or clear is worse than no click; that reasoning is about the PANEL, and
    // the panel used to be markup in index.html so only the website could ever
    // answer yes. It is parts/panel.js's now, so the question is a config key
    // and every shell can ask it.
    selection: {
        enabled: false
    }
};

// INVARIANT: Normalize legacy flat configs into the nested structure expected by the renderer THE NAMES A CALLER USES, AND THE PAIR THEY MEAN.
// Full note: docs/INCIDENT_HISTORIES.md#mol-l1068-normalize-legacy-flat-config
const STYLE_ALIASES = {
    tube: { style: 'tube', preset: null },
    cartoon: { style: 'cartoon', preset: 'richardson' },
    richardson: { style: 'cartoon', preset: 'richardson' },
    ribbon: { style: 'cartoon', preset: 'ribbon' },
    '3d': { style: 'cartoon', preset: '3d' },
};

/** A style name from the flat list, as the (style, preset) it stands for. */
function resolveStyleName(name) {
    return STYLE_ALIASES[name] || null;
}

/**
 * ...and back: the one name that stands for a (style, preset) pair.
 *
 * THIS IS WHAT A DROPDOWN HOLDS. Assigning the internal style to a select that
 * lists the flat names sets it to 'cartoon', which is not one of its options -
 * and a <select> given a value it does not have goes EMPTY. In the app
 * syncStylePanel put it back a moment later, so the only visible symptom was in
 * an embed, whose strip has no panel to re-sync it.
 */
function styleNameFor(style, preset) {
    return style === 'cartoon' ? (preset || 'richardson') : (style || 'tube');
}

function normalizeConfig(rawConfig = {}) {
    const cfg = rawConfig || {};

    // Support legacy flat color config: { color: "auto", colorblind: false }
    const colorMode = typeof cfg.color === 'string' ? cfg.color : cfg.color?.mode;

    // ...one name in, a (style, preset) pair out. An explicitly named preset
    // still wins, which is what Python has always done: preset implies cartoon.
    const _rawStyle = cfg.rendering?.style ?? cfg.style ?? DEFAULT_CONFIG.rendering.style;
    const _styleName = resolveStyleName(_rawStyle)
        || { style: DEFAULT_CONFIG.rendering.style, preset: null };
    const _rawPreset = cfg.rendering?.preset ?? cfg.preset;

    const normalized = {
        viewer_id: cfg.viewer_id ?? DEFAULT_CONFIG.viewer_id,
        display: {
            size: cfg.display?.size || cfg.size || DEFAULT_CONFIG.display.size,
            follow: cfg.display?.follow ?? DEFAULT_CONFIG.display.follow,   // a bare embed's canvas follows its host element (parts/viewport.js)
            rotate: cfg.display?.rotate ?? cfg.rotate ?? DEFAULT_CONFIG.display.rotate,
            autoplay: cfg.display?.autoplay ?? cfg.autoplay ?? DEFAULT_CONFIG.display.autoplay,
            controls: cfg.display?.controls ?? cfg.controls ?? DEFAULT_CONFIG.display.controls,
            box: cfg.display?.box ?? cfg.box ?? DEFAULT_CONFIG.display.box,
            // INVARIANT: A LOOK CARRIES ITS PAGE, AND THE CONFIG PATH WAS THE ONE THAT MISSED IT.
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l1132-a-look-carries-its-page-and
            background: cfg.display?.background ?? cfg.bg
                ?? ((_rawPreset ?? _styleName.preset) === '3d' ? 'black' : 'white')
        },
        rendering: {
            style: _styleName.style,
            detail: cfg.rendering?.detail ?? cfg.detail ?? DEFAULT_CONFIG.rendering.detail,
            _detailExplicit: (cfg.rendering?.detail ?? cfg.detail) !== undefined
                && (cfg.rendering?.detail ?? cfg.detail) !== null,
            gpuDirect: cfg.rendering?.gpuDirect ?? cfg.gpuDirect ?? DEFAULT_CONFIG.rendering.gpuDirect,
            gpuDirectGroup: cfg.rendering?.gpuDirectGroup ?? cfg.gpuDirectGroup ?? null,
            gpuDirectMode: cfg.rendering?.gpuDirectMode ?? cfg.gpuDirectMode ?? 'auto',
            shadow: cfg.rendering?.shadow ?? cfg.shadow ?? DEFAULT_CONFIG.rendering.shadow,
            shadow_strength: cfg.rendering?.shadow_strength ?? cfg.shadow_strength ?? DEFAULT_CONFIG.rendering.shadow_strength,
            outline: cfg.rendering?.outline ?? cfg.outline ?? DEFAULT_CONFIG.rendering.outline,
            ortho: cfg.rendering?.ortho ?? cfg.ortho ?? DEFAULT_CONFIG.rendering.ortho,
            cyclic: cfg.rendering?.cyclic ?? cfg.cyclic ?? DEFAULT_CONFIG.rendering.cyclic,
            // INVARIANT: THE BACKEND, AND IT WAS MISSING FROM THIS LIST.
            // Full note: docs/INCIDENT_HISTORIES.md#mol-l1165-the-backend-and-it-was-miss
            gpu: cfg.rendering?.gpu ?? cfg.gpu ?? DEFAULT_CONFIG.rendering.gpu ?? false
        },
        color: {
            mode: colorMode || DEFAULT_CONFIG.color.mode,
            colorblind: cfg.color?.colorblind ?? cfg.colorblind ?? DEFAULT_CONFIG.color.colorblind,
            // named palette for the 'ss' colour mode; undefined = the
            // renderer's default palette (owned by cartoon/geom.js)
            ss_palette: cfg.color?.ss_palette ?? cfg.ss_palette
        },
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
        heatmap: {
            enabled: cfg.heatmap?.enabled ?? cfg.heatmap
                ?? cfg.pae?.enabled ?? cfg.pae ?? DEFAULT_CONFIG.heatmap.enabled,
            size: cfg.heatmap?.size || cfg.heatmap_size
                || cfg.pae?.size || cfg.pae_size || DEFAULT_CONFIG.heatmap.size
        },
        plddt: {
            enabled: cfg.plddt?.enabled ?? cfg.plddt ?? DEFAULT_CONFIG.plddt.enabled,
            size: cfg.plddt?.size || cfg.plddt_size || DEFAULT_CONFIG.plddt.size
        },
        scatter: {
            enabled: cfg.scatter?.enabled ?? cfg.scatter ?? DEFAULT_CONFIG.scatter.enabled,
            size: cfg.scatter?.size || cfg.scatter_size || DEFAULT_CONFIG.scatter.size
        },
        overlay: {
            enabled: cfg.overlay?.enabled ?? cfg.overlay ?? DEFAULT_CONFIG.overlay.enabled
        },
        selection: {
            enabled: cfg.selection?.enabled ?? cfg.selection
                ?? DEFAULT_CONFIG.selection.enabled
        }
    };

    // Style-preset keys are passed through ONLY when the caller actually set
    // one. Substituting a default here would make every value look explicit
    // to the renderer, which resolves the per-style presets (richardson wants
    // thickness 0.7, width 2.0, a tinted outline, no cel banding) for exactly
    // the keys that were left out - so defaulting them silently flattened
    // richardson into cartoon for any caller who set only `style`.
    // arrows/pencil/sheet_flat additionally used to be dropped outright:
    // they were absent from this object, so view(arrows=False) never reached
    // the renderer at all.
    const PRESET_KEYS = ["thickness", "smooth", "highlight", "outline_tint", "width",
                         "arrows", "pencil", "sheet_flat", "fade"];
    // base_plates has ONE global default (on), owned by the renderer -
    // same pass-through-only-when-set rule as the preset keys.
    // ...and `shade`, which core/mol.js reads at config.rendering?.shade and
    // which this loop is the only thing carrying: it was dropped exactly like
    // `gpu` was, so view(shade=...) never changed the cel quantisation.
    // ...the preset the style name implies, unless one was named outright.
    if (_rawPreset === undefined || _rawPreset === null) {
        if (_styleName.preset) normalized.rendering.preset = _styleName.preset;
    }
    for (const key of [...PRESET_KEYS, "base_plates", "preset", "shade"]) {
        const value = cfg.rendering?.[key] ?? cfg[key];
        if (value !== undefined && value !== null) {
            normalized.rendering[key] = value;
        }
    }
    const meshCacheMax = cfg.rendering?.gpuMeshCacheMax ?? cfg.gpuMeshCacheMax ?? cfg.meshCacheMax;
    if (meshCacheMax !== undefined && meshCacheMax !== null) {
        normalized.rendering.gpuMeshCacheMax = meshCacheMax;
    }
    const meshCacheMaxBytes = cfg.rendering?.gpuMeshCacheMaxBytes ?? cfg.gpuMeshCacheMaxBytes ?? cfg.meshCacheMaxBytes;
    if (meshCacheMaxBytes !== undefined && meshCacheMaxBytes !== null) {
        normalized.rendering.gpuMeshCacheMaxBytes = meshCacheMaxBytes;
    }
    const scratchMinH = cfg.rendering?.scratchMinH ?? cfg.scratchMinH;
    if (typeof scratchMinH === 'number' && Number.isFinite(scratchMinH)) {
        normalized.rendering.scratchMinH = scratchMinH;
    }
    const ligandsFlat = cfg.rendering?.ligandsFlat ?? cfg.ligandsFlat;
    if (typeof ligandsFlat === 'boolean') {
        normalized.rendering.ligandsFlat = ligandsFlat;
    }
    const ligandMinScale = cfg.rendering?.ligandMinScale ?? cfg.ligandMinScale;
    if (typeof ligandMinScale === 'number' && Number.isFinite(ligandMinScale) && ligandMinScale > 0) {
        normalized.rendering.ligandMinScale = ligandMinScale;
    }
    const autoDispose = cfg.autoDispose ?? cfg.auto_dispose;
    if (typeof autoDispose === 'boolean') {
        normalized.autoDispose = autoDispose;
    }
    const autoDisposeGraceMs = cfg.autoDisposeGraceMs ?? cfg.auto_dispose_grace_ms;
    if (typeof autoDisposeGraceMs === 'number'
        && Number.isFinite(autoDisposeGraceMs) && autoDisposeGraceMs >= 0) {
        normalized.autoDisposeGraceMs = autoDisposeGraceMs;
    }

    // Carry over any additional top-level keys not explicitly normalized
    const knownKeys = new Set(["viewer_id", "display", "rendering", "color", "heatmap", "pae", "plddt", "plddt_size", "scatter", "overlay", "selection", "size", "rotate", "autoplay", "controls", "box", "shadow", "outline", "ortho", "colorblind", "heatmap_size", "pae_size", "scatter_size", "cyclic", "style", "detail", "base_plates", "ss_palette", "preset", "gpu", "shade", "gpuMeshCacheMax", "gpuMeshCacheMaxBytes", "meshCacheMax", "meshCacheMaxBytes", "gpuDirect", "gpuDirectGroup", "gpuDirectMode", "scratchMinH", "ligandsFlat", "ligandMinScale", "autoDispose", "auto_dispose", "autoDisposeGraceMs", "auto_dispose_grace_ms", ...PRESET_KEYS]);
    for (const [key, value] of Object.entries(cfg)) {
        if (!knownKeys.has(key)) {
            normalized[key] = value;
        }
    }

    // ...and the panel's switch answers to its old name as well. THE SAME
    // OBJECT, not a copy: `config.pae.enabled` is what a host page, a saved
    // session and this tree's own older readers all say, and an alias that
    // can drift from what it aliases is worse than no alias. (`pae_size` is
    // already folded into `heatmap.size` above, so nothing is left to
    // preserve separately - the block that used to sit here wrote
    // `normalized.pae.size` and became a TypeError the moment `pae` stopped
    // being the normalised key.)
    normalized.pae = normalized.heatmap;

    return normalized;
}
