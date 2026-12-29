/* WebGL2 cartoon renderer - the same drawing as cartoon/geom.js, resident on
 * the GPU so that turning the model costs one draw call instead of one full
 * repaint.
 *
 * WHAT THIS IS NOT: a second cartoon renderer. It does not decide where a
 * ribbon goes, how wide it is, which way a helix faces or what colour anything
 * takes. It asks cartoon/geom.js for its primitives ONCE, lifts them back
 * into model space, and re-paints them from any angle. Every shading rule in
 * here is a port of a rule in that file, arrived at by measuring one against
 * the other - see docs/archive/GPU3D_NOTES.md for what each is and why. A second
 * implementation of any of them would drift silently.
 *
 * THE CONTRACT WITH THE 2D RENDERER is three opt-in hooks, all default off:
 *   _frameProbe   emit each station's frame in MODEL space. A projected
 *                 drawing gives a frame's direction but not its SIGN.
 *   _noViewCull   keep primitives outside the viewport. Dropping them is right
 *                 for painting a frame and wrong for harvesting geometry.
 *   _probeOnly    return once the prims exist; the rest is a frame nobody sees.
 *
 * PARAMETERS ARRIVE AS AN OBJECT, never read from a document. The measurement
 * harness in tests/ builds that object from its own controls; the app builds it
 * from the renderer's own properties. One producer each, and the module has no
 * opinion about where a page keeps its state.
 */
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
const len3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);

// ---- what the consumer tells us about itself -------------------------------
// A residue map (how many backbone positions, and which generic index each
// side-chain segment belongs to), the capture canvas size, where colours come
// from, and a fallback parameter producer. All of it used to be read off the
// harness's own globals; naming it here is the whole difference between a test
// page and a module.
let resMap = { nBase: 0, sidechainMap: null };
let capW = 600;
let capH = 600;
let paletteSource = null;
let orthoVal = 1;                       // 1 = orthographic, 0 = full perspective
// DEVICE PIXELS PER DISPLAY PIXEL. The 2D renderer works in DISPLAY pixels -
// the app scales its context by the ratio and hands it CSS sizes - so the
// captured geometry and `_viewScale` are both in that space, while the WebGL
// drawing buffer is the full device size. One number reconciles them, and
// getting it wrong draws the whole structure at 1/ratio in the middle of a
// retina canvas. The harness renders 1:1 and leaves it at 1.
let pixelRatio = 1;
function setPixelRatio(k) { pixelRatio = (typeof k === 'number' && k > 0) ? k : 1; }
function setOrtho(v) { orthoVal = Math.max(0, Math.min(1, v === undefined ? 1 : v)); }
let defaultParams = () => ({});
function setResidueMap(m) { resMap = m || { nBase: 0, sidechainMap: null }; }
function setSize(w, h) { capW = w; capH = h; }
function setPaletteSource(fn) { paletteSource = fn; }
function setDefaultParams(fn) { defaultParams = fn; }
function recolour() { if (paletteSource) setPalette(paletteSource()); }

// THE PAGE BEHIND THE CANVAS. The depth blend goes toward it and the base INK
// is its opposite - a black outline vanishes on a black page, so dark mode inks
// in white. Both are the renderer's, set per frame; the harness leaves them at
// the off-white it measured against.
let PAPER = [252, 252, 250];
let INK_BASE = 0;
function setPaper(rgb, inkBase) {
    if (rgb) PAPER = rgb;
    INK_BASE = inkBase || 0;
}
// CPU-reference painter and facesOf live in src/cartoon/paintgl_pack.js.
const { toneOf, residueOf, _foMean, facesOf, paintCPU } = window.py2dmolPaintGLPack.createPack({
    len3,
    getPaper: () => PAPER,
    getResMap: () => resMap,
    getDefaultParams: () => defaultParams(),
});

/* ------------------------------------------------------------------- GPU */

// Shader sources are defined in src/cartoon/paintgl_shaders.js.
const _S = (typeof window !== 'undefined' && window.py2dmolCartoonShaders) || {};
const {
    CLIP_GLSL, VS, VS3D, VS3D_STATIONS, VS3D_PACKED, VSINK, VSINK_PACKED,
    VSTUBE, VSQUAD, FBLUR, FSAO, FSTUBE, GRAIN_GLSL, FSCOPY,
    buildInkFS, FSINK, FSINK_CLEAN, FS_DISC_GLSL, buildCartoonFS, FS, FS_CLEAN,
} = _S;

let gl, prog, buf, locPos, locZ, locCol;
let prog3, prog3Clean = null, cleanProgsFailed = false, buf3, resident = null;   // { count, zMin, zMax, scale }
// THE LAST MESH, AND THE ONE BEFORE IT.
//
// A mesh is built for exactly what is on screen, so switching an object off
// and on again asks for two meshes in turn, over and over - and each rebuild
// runs the whole 2D pass and the outline pass again: 1.2 s on a ribosome with
// a peptide beside it, for a change of 68 residues out of 17,618. The
// arrays a build uploads are kept, so coming back to a mesh already built is
// two bufferData calls.
//
// ONE SPARE SLOT, because the thing people actually do is alternate. It is
// held only while the arrays are small enough to be worth holding - a
// ribosome's mesh is 45 MB of floats, and two of those is a real cost to a
// laptop, so past the cap the previous mesh is dropped and the rebuild is
// paid as before.
let lastFill = null;             // what the current build uploaded...
let lastEdges = null;            // ...and its outline, when there is one
// INVARIANT: ...AND THE SIZE CAP IS WHAT DECIDES IT, NOT THE OBJECT COUNT.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l113-and-the-size-cap-is-what
let keepArrays = false;
let meshCacheMaxEntries = 16;
let meshCacheUserCap = false;
let meshCacheMaxBytes = 512 * 1024 * 1024;
let meshCacheBytesTotal = 0;
let tubeCacheBytesTotal = 0;
let lastFillBytes = 0;
let lastEdgeBytes = 0;
let appOwner = null;
const GPU_RENDERER_FAIL_LIMIT = 3;
const rendererFailCount = new WeakMap();
let appPalSig = '';
let appResized = false;
const objIds = new WeakMap();
let nextObjId = 1;

function objIdOf(o) {
    if (o == null) return '0';
    if (typeof o !== 'object') return (typeof o)[0] + ':' + encodeURIComponent(String(o));
    let id = objIds.get(o);
    if (!id) objIds.set(o, id = nextObjId++);
    return 'o:' + id;
}

// Tracks both the base palette and per-object/frame color-override objects so
// swapping back to a cached viewer skips redundant palette texture uploads.
function palSigOf(renderer, colors) {
    const mode = renderer._getEffectiveColorMode
        ? renderer._getEffectiveColorMode() : (renderer.colorMode || '');
    const names = renderer.drawnObjects
        ? renderer.drawnObjects() : [renderer.currentObjectName];
    const fi = renderer.currentFrame >= 0 ? renderer.currentFrame : 0;
    let ovTag = '';
    for (let i = 0; i < names.length; i++) {
        const ob = renderer.objectsData && renderer.objectsData[names[i]];
        const fr = ob && ob.frames && ob.frames[fi];
        ovTag += ':' + objIdOf(ob && ob.color) + ':' + objIdOf(fr && fr.color);
    }
    return colourKeyOf(colors) + '|' + mode + '|' + (renderer.ssPalette || '') + ovTag;
}

function setAppState(sig, renderer, resized) {
    appSig = sig;
    appOwner = sig ? (renderer || null) : null;
    appResized = !!(sig && resized);
    if (!sig) activeCacheEntry = null;
    if (sig && renderer) renderer._lastGpuSig = sig;
}

const liveGLHandles = new Set();
const bufVaoMap = new Map();
const uLocCache = new WeakMap();
const aLocCache = new WeakMap();
const p3ALocCache = new WeakMap();
const pInkALocCache = new WeakMap();
const pDrawULocCache = new WeakMap();
// Packed row constants & octahedral helpers live in src/cartoon/paintgl_pack.js.
const {
    FILL_BYTES, FILL_WORDS, FILL_I16S,
    EDGE_BYTES, EDGE_WORDS, EDGE_I16S,
    _IS_LE, _octPack, _octPackInto, _octPackPosNeg, _octDecode,
    _q15, _u8, _unpackFillRows, _unpackEdgeRows,
} = (typeof window !== 'undefined' && window.py2dmolPaintGLPack) || {};
const P3_ATTR_NAMES = [
    'aC0', 'aC1', 'aC2', 'aC3',
    'aNOct', 'aTOct', 'aFOct', 'aDotsK',
    'aBaseIn', 'aBits', 'aIds',
];
const P3_ATTR_SIZES = new Int32Array([3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 2]);
const P3_ATTR_OFFS = new Int32Array([0, 12, 24, 36, 48, 56, 64, 72, 80, 84, 88]);
const PINK_ATTR_NAMES = ['aP0', 'aP1', 'aN0In', 'aN1In', 'aEdgeIds', 'aEdgeColFlags', 'aEdgeW'];
const rotMat3 = new Float32Array(9);
const commonULocCache = new WeakMap();

const cachedMeshRefs = {
    glFillBuf: new Map(),
    glEdgeBuf: new Map(),
    glPalTex: new Map(),
};
const cachedTubeRefs = {
    glTubeBuf: new Map(),
};

let voTickActive = false;
let liveOwnersCached = -1;
let liveOwnersVoSize = -1;

/**
 * ...AND THE SMALLER CAP, for anything held ACROSS builds rather than between
 * two pictures. The spare slot is one mesh, exchanged, and it goes the moment
 * a structure is edited; the ribbon half of a mesh is held while the page
 * lives and is re-examined on every rebuild. 16 MB is a 748-residue protein
 * five times over and a capsid not at all, which is the intent: 1OHF is
 * 1,199,700 faces whose fills alone are 230 MB of floats, its build already
 * peaks at 4,160 MB against a ~4.3 GB limit - 140 MB of headroom - and nobody
 * clicks side chains onto a capsid, they wait twenty seconds for it to draw.
 * The structure that can least afford a held array is the one that benefits
 * from it least. Past the cap the ribbon is rebuilt exactly as it was before
 * the split, which at that size is a rounding error against the capture.
 */
const MESH_KEEP_MAX_BYTES = 16 * 1024 * 1024;
let spareMesh = null;            // { sig, fill, edges, edgeCount, resident, pal }
let activeCacheEntry = null;
const meshCache = new Map();     // sig -> mesh, caches recent meshes across focus/selection changes
let progInk, progInkClean = null, bufInk, edgeCount = 0;
// whether the resident edge buffer holds any contacts - see below
let residentHasContacts = false;
let residentPluginKey = '';
let progTube, bufTube, tubeCount = 0;
let tubeRange = [-1, 1];        // the depth range the capsules are mapped through
let tubeSig = null;             // what the instance buffer was built from
// ...AND THE CENTRE THEY WERE BUILT ABOUT. The instance data is model space
// with this subtracted, and it is deliberately view-independent - so when the
// view centre MOVES, as Orient moves it onto a selection, the difference has
// to reach the shader as a uniform. Without it the tube went on being drawn
// about the coordinate mean: measured on 1UBQ, orienting on residue 9 moved
// the 2D drawing's ink centroid to (217, 434) and left the GPU's at (299,
// 278), which is the whole structure still sitting in the middle.
let tubeCentre = [0, 0, 0];
// THE INSTANCE DATA ITSELF, kept the way the cartoon keeps its mesh: what a
// build produced, so it can be put back without being produced again. See
// captureTube/activateTube.
/* A FRAME MADE OF TWO PAINTERS.
 *
 * Objects carry their own style, so a merge can hold a ribosome drawn as a
 * tube beside a peptide drawn as a ribbon. They are different geometry models
 * and stay different (see docs/GPU_LIFECYCLE.md) - but they draw into the SAME
 * framebuffer with the SAME depth buffer, so interleaving them correctly costs
 * nothing: whoever is nearer wins, per pixel, with no sorting anywhere.
 *
 * Two things have to be arranged for that to be true:
 *
 *   composeKeepFrame - only the FIRST painter of a frame clears; the second
 *     adds to what is there. (The last one blits, and the entries decide.)
 *   composeZ - both painters map view z into the depth buffer as
 *     1 - 2 * (z - zMin) / (zMax - zMin), each from ITS OWN model's range. Two
 *     different ranges are two different depth scales, and the picture would
 *     be sorted by which model a pixel came from. In a composed frame both are
 *     given the union.
 */
let composeKeepFrame = false;   // do not clear: something is already drawn
let composeZ = null;            // the shared depth range, in view space
let tubeLive = null;            // the value currently in bufTube
let spareTube = null;           // ...and the one an eye can come back to
let activeTubeEntry = null;
const tubeCache = new Map();    // cacheKey -> tube entry for multi-owner reuse
let tubeOwner = null;           // renderer currently owning bufTube
let tubeTouch = null;           // per-position count of drawn segments, reused
let tubeClaim = null;           // ...and which segment owns each joint's cap
let tubeData = null;            // the instance staging array, reused
// ---- GPU TIMING, off unless asked for ----------------------------------
// A WebGL draw call returns as soon as it is QUEUED, so wrapping render() in
// performance.now() times the submit and not the work: 17,000 instances came
// back as 0.28 ms that way. EXT_disjoint_timer_query_webgl2 is the only thing
// that reports what the card actually spent, and it is asynchronous - a
// query's result lands some frames after the pass, so the readback is polled
// and the number reported belongs to an earlier frame. That is fine for a
// steady-state drag, which is what this measures.
//
// One query may be active at a time, so the passes are timed in sequence and
// never nested. _DBG.gpuTimers turns it on; _DBG.gpuTimes holds the
// last complete set, in milliseconds.
// GPU timer queries moved to src/cartoon/paintgl_debug.js.
let progStations = null;        // VS3D fed by stations; see VS3D_STATIONS
let residentStations = null;    // { buf, stationTex, pieceTex, count, ... }
let residentEdges = null;       // { ed, edSrc } - the outline and its provenance
let edgeRichPreset = false;     // ...and whether it was built in the rich preset
let lastEdgeRefresh = null;     // what refreshEdgesFromStations last did
// The station table's buffers, grown once and written into every frame.
const stationScratch = {
    stations: new Float32Array(0), faceStation: new Float32Array(0),
    faceSurf: new Float32Array(0), facePiece: new Float32Array(0),
    pieces: new Float32Array(0),
};
// 🔴 A UNIQUE NAME, BECAUSE THE BUNDLE IS CONCATENATED. `lastFill` is
// already a top-level name in another file, and two of them are a parse
// error in the built artefact and nothing at all in dev.html.
let stationFillRows = null;     // the instance rows, while stationDraw is on
let stationFillFaces = null;    // ...and the faces they were built from
// HOW MANY FACES THIS FRAME'S STATION TABLE WILL COVER, known before the mesh
// is built because the table is made from the prims and the mesh is not. When
// it equals the ribbon part's face count the station path will draw every one
// of those faces from the station buffer, so their 48-float instance rows are
// built, uploaded and never issued - and can be left out entirely. -1 means
// "no table this frame", which is every frame the station path is off.
let stationCoverCount = -1;
// ...and the table itself, for the build to read its frames out of. Valid only
// within the frame it was made in - stationMeshOf hands back subarrays of a
// scratch it reuses - which is exactly as long as makeResident needs it.
let stationCoverMesh = null;
// -1 is "draw them all", which is every path but a probe's bisect.
let instanceLimit = -1;
const EMPTY_FILL = new Uint32Array(0);
// 🔴 MODULE SCOPE, because two functions need it. It was a const inside
// buildMeshPart's edge block and installParts reads it as well now - a
// ReferenceError thrown mid-rebuild, which surfaced as the station table
// failing to install with no reason given, four calls away.
const ED_FLOATS = 14;           // 14 x 32-bit words (56 bytes packed edge row)
// AN EDGE'S PROVENANCE, seven integers a row: the two endpoint corners, the
// two faces whose normals it holds, how many faces are incident, the crease
// cosine it is judged by in millionths, and whether the letter decides it.
const ED_SRC = 7;

// THE FOUR CORNER CURVES AS SIGNS, WORKED OUT ONCE. A corner is a sign on the
// width axis, a sign on the thickness axis, and whether it sits at the near
// station or the far one - and all three are decided by the SURFACE and the
// corner index alone, which is twenty combinations. The per-frame edge refresh
// was deriving them with a chain of branches twice per edge row, 31,376 times
// a frame on 1TIM. Indexed `surf * 4 + idx`; surfaces 4 and up are the caps,
// which sit at the near station whichever corner they are.
const CORNER_SURFS = 16;                   // wider than any surface index in use
const CORNER_SW = new Int8Array(CORNER_SURFS * 4);
const CORNER_SG = new Int8Array(CORNER_SURFS * 4);
const CORNER_DK = new Uint8Array(CORNER_SURFS * 4);  // 1 where the corner is the far station
for (let surf = 0; surf < CORNER_SURFS; surf += 1) {
    for (let idx = 0; idx < 4; idx += 1) {
        let sw = 0; let sg = 0; let dk = 0;
        if (surf === 4) {
            sw = (idx <= 1) ? 1 : -1;
            sg = (idx === 0 || idx === 3) ? 1 : -1;
            dk = 0;
        } else if (surf === 5) {
            sw = (idx === 0 || idx === 3) ? 1 : -1;
            sg = (idx <= 1) ? 1 : -1;
            dk = 0;
        } else if (surf === 6) {
            sw = 0; sg = 0; dk = 0;
        } else if (surf === 7) { // stick +u: [0, 1, 5, 4]
            sw = (idx === 0 || idx === 3) ? 1 : -1;
            sg = 1;
            dk = (idx <= 1) ? 0 : 1;
        } else if (surf === 8) { // stick -v: [1, 2, 6, 5]
            sw = -1;
            sg = (idx === 0 || idx === 3) ? 1 : -1;
            dk = (idx <= 1) ? 0 : 1;
        } else if (surf === 9) { // stick -u: [2, 3, 7, 6]
            sw = (idx === 1 || idx === 2) ? 1 : -1;
            sg = -1;
            dk = (idx <= 1) ? 0 : 1;
        } else if (surf === 10) { // stick +v: [3, 0, 4, 7]
            sw = 1;
            sg = (idx === 1 || idx === 2) ? 1 : -1;
            dk = (idx <= 1) ? 0 : 1;
        } else if (surf === 0) {
            const isA = (idx === 0 || idx === 3);
            sw = isA ? 1 : -1; sg = 1;
            dk = (idx <= 1) ? 0 : 1;
        } else if (surf === 1) {
            const isA = (idx === 0 || idx === 3);
            sw = isA ? 1 : -1; sg = -1;
            dk = (idx <= 1) ? 0 : 1;
        } else if (surf === 2) {
            const isA = (idx === 0 || idx === 3);
            sw = 1; sg = isA ? 1 : -1;
            dk = (idx <= 1) ? 0 : 1;
        } else if (surf === 3) {
            const isA = (idx === 0 || idx === 3);
            sw = -1; sg = isA ? 1 : -1;
            dk = (idx <= 1) ? 0 : 1;
        }
        const at = surf * 4 + idx;
        CORNER_SW[at] = sw; CORNER_SG[at] = sg;
        CORNER_DK[at] = dk;
    }
}

// A FACE'S OUTWARD NORMAL IS A PROPERTY OF THE FACE, not of the edge rows that
// meet there. Two rows an edge and roughly two rows a face meant the same
// normal was derived about four times a frame; it is derived once here and
// read back by index. Kept at module scope and resized, not allocated per
// frame - this runs on every step of a playback.
let edgeNormals = null;         // Float32Array(faces * 3)
let edgeNormalOk = null;        // Uint8Array(faces), 0 for a cap
let oneSided = null;            // Int32Array: rows that are a lone cross edge
let oneSidedAt = null;          // ...and the station each one's cross-section is at
let allRowHead = null;          // station -> first row whose face sits there
let allRowNext = null;
let stationDraw = false;        // off until a caller asks; see setStationDraw
let stationRefusal = null;      // why installStations said no
// 🔴 WHY THIS FRAME DID NOT TAKE THE STATION PATH, and it survives the rebuild
// that follows. stationRefusal and lastStationUpdate are both written and then
// CLEARED by the very rebuild they explain - installStations sets
// stationRefusal = null on the way through - so a probe reading them after the
// frame sees null and concludes nothing happened. That cost a long session on a
// nucleic structure, where every reason came back empty and the answer turned
// out to be a mesh that was never built. This is set once per decline and
// cleared once per frame, at the top, by the only writer that may.
let stationDecline = null;
let lastMeshMissing = null;     // which prims yielded no stations, and why
// INVARIANT: THE CAPTURE THE STATION PATH ALREADY PAID FOR, kept for the rebuild that may follow it.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l950-the-capture-the-station-path
let heldCapture = null;
// INVARIANT: AND THE AUTOMATIC TABLE GIVES UP WHERE IT NEVER PAYS.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l970-and-the-automatic-table-give
let stationAuto = false;        // the table came from the trajectory rule
let stationTries = 0;           // declines since it did
let stationEverFast = false;    // ...and whether one step has ever been taken
let stationGaveUpFor = null;    // ownerTag:object it gave up on
const STATION_TRY_LIMIT = 12;
let residentPartSpans = null;   // where each part sits in the buffers
let residentStationedSide = false;  // ...and in which of the two orders
let lastStickRefresh = null;    // why refreshSticksFrom last said no
let lastStationUpdate = null;   // why updateStations last said no
const STATION_ROW = 18;         // aStation, aSurf, aPiece, aBase, three flag vec4s
let stationLinkError = null;    // why it is null, when it is
let quadIdx = null;             // [0,1,2,0,2,3], shared by every quad pass
let progCopy = null;            // the offscreen picture onto the canvas
let progAO = null;              // screen-space occlusion
let aoLocs = null;
let progBlur = null;            // ...and its 4x4 depth-aware resolve
let zFbo = null, zTex = null, zRb = null;   // the view-depth prepass target
// THE PICTURE'S OWN TARGET, sharing the prepass's DEPTH renderbuffer - which is
// the whole point of it (see drawTube).
let gFbo = null, cTex = null;
let occTexW = 0, occTexH = 0;     // grow-only bucketed physical dimensions
let occAllocs = 0, appResizes = 0, aoPasses = 0, aoSkipsMotion = 0;
let projectCalls = 0, projectMarkCalls = 0;
let groupPresents = 0, groupFrames = 0, lastGroupFrameToken = -1;
let scratchBlits = 0, singlePresents = 0, plainBlits = 0;
let activeVX = 0, activeVY = 0, activeW = 0, activeH = 0;

let maxBackingCache = 0;

const APP_SHRINK_FRAMES = 60;
let appShrinkFrames = 0, appShrinkMaxW = 0, appShrinkMaxH = 0;
let occShrinkFrames = 0, occShrinkMaxW = 0, occShrinkMaxH = 0;
let pendingExportRestore = null;

let activeClip = false, activeScX = 0, activeScY = 0, activeScW = 0, activeScH = 0;
let aoFbo = null, aoTex = null;             // its shadow/tint answer
let aoFbo2 = null, aoTex2 = null;           // ...resolved
let occW = 0, occH = 0;
let occOk = false;              // false = no float render target; draw unshaded
// INVARIANT: NO GPU-ONLY THICKNESS. Ribbon asks for thickness 0 and this renderer used to floor it at 0.3 A, because a zero-thickness piece...
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l1129-no-gpu-only-thickness-ribbo
const HANDOFF_TOL = 0.0;
const RICH_CREASE_DEG = 60;
const RICH_CREASE_COS = Math.cos(RICH_CREASE_DEG * Math.PI / 180);
// ...in the millionths the edge provenance is written in
const RICH_CREASE_M = Math.round(RICH_CREASE_COS * 1e6);
// INVARIANT: 0.05 A, AND THE OUTLINE IS WHY.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l1168-0-05-a-and-the-outline-is-w
const GPU_RIBBON_THICK = 0.05;
// 0, AND THE EXPERIMENT IS WHY. Giving a richardson helix a hair of real
// thickness was tried against the pale-patch bleed and does not help, because
// the pale patches in that view are not a bleed at all - the 2D reference draws
// them identically, and they are the two-tone underside a richardson helix is
// supposed to have.
//
// Worse, 0.1 is the one value to avoid. The coincidence cull fires when the two
// surfaces are within 0.02 (projected), so a helix at 0 is culled to one face
// and cannot fight itself; at 0.8 the faces are far enough apart for the depth
// buffer to separate them. 0.1 is above the cull and below the precision - both
// faces emitted, a fraction of a pixel apart - which is the z-fight the cull
// exists to prevent. Off by default; the knob stays for trying it again.
const GPU_RICH_HELIX_TH = 0;
let tubeDensity = 0.1;          // visible segments per square Angstrom
// Calibrated against the 2D render of 1TIM, matching the mean and spread of
// the drawn pixels: CPU 175.7 +/- 19.9, this 175.3 +/- 21.0. Overridable per
// renderer as tubeAOGain.
// The occlusion's areal density, in segments per square Angstrom: a constant,
// calibrated against the 2D pass across six structures spanning four orders of
// magnitude in size. See buildTube for the measurements and why it is not
// measured per structure any more.
const TUBE_AO_DENSITY = 0.164;
// The cartoon's own areal weight for the same kernel, and how much of a
// colour the shadow may take where a pixel is fully buried.
//
// Chosen by looking, over a sweep on 1TIM measured against the same view with
// the shadow off. 0.05 is real but barely legible (mean 3.4 levels darker,
// crowded places 1.6 more than bare); 0.4 reads as a shadow but starts to mud
// the colours; the tube's own density lands in between at 10.5 levels, with
// the crowded fifth of the drawing 4 levels darker than the bare fifth. Every
// inked pixel darkens or stays put - the cartoon has no exposure term, so
// nothing here can lighten the drawing.
const CARTOON_AO_DENSITY = 0.164;
const CARTOON_AO_AMOUNT = 0.8;
// INVARIANT: WHERE THE OUTLINE SKIRT SITS IN DEPTH, as a fraction of the tube radius toward the eye.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l1222-where-the-outline-skirt-sits
const SKIRT_Z = 0.25;
// INVARIANT: ...and where a JOINT cap sits, which is a different question.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l1255-and-where-a-joint-cap-sit
const CAP_Z = -2.0;
// ...and the user-facing multiplier on it, now that the density carries the
// calibration itself.
const AO_GAIN = 1.0;

let softwareGL = false;
let softwareGLChecked = false;
let swAaDropped = false;
const activeFences = [];

let stationProgAttempted = false;
let occExtChecked = false;
let deferredProgChecks = [];

/* -------------------------------------------------- resident model geometry */

// The primitives come back in SCREEN space. Under an orthographic camera that
// is an affine map and therefore invertible:
//
//     sx = W/2 + x·scale        x = (sx − W/2) / scale
//     sy = H/2 − y·scale   ->   y = (H/2 − sy) / scale
//     sz = z                    z = sz
//
// so the rotated 3D positions can be recovered exactly, and undoing the known
// capture rotation gives model space. That is what lets the mesh live on the
// card while the camera becomes a uniform. It works ONLY under ortho - with
// perspective the divide has thrown information away, and the capture would
// have to move upstream into the geometry builder, which is step two proper.

const matT = (m) => [[m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
const matMul = (a, b) => a.map((r, i) => [0, 1, 2].map((j) =>
    r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
// A NEGATED NORMAL, REUSING THE ARRAY WHERE THIS FACE IS THE ONLY THING
// HOLDING IT. `nn` in buildMeshPart starts as a fresh array built from the
// face's own Newell sum, and is REPLACED - not mutated - by `frA.n` or a
// `wSigned` result, both of which are SHARED by every face of the piece:
// negating one of those in place turns the whole strip inside out. `nnOwn`
// carries which of the two it is, so the allocation is paid only when the
// array is somebody else's.
const negOf = (v, own) => {
    if (own) { v[0] = -v[0]; v[1] = -v[1]; v[2] = -v[2]; return v; }
    return [-v[0], -v[1], -v[2]];
};
const dotv = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const apply = (m, v) => [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]];
// ...and the same into a caller's array. `apply` returns a fresh three-element
// array, which is right where the answer is kept and pure garbage where it is
// read once and dropped - and in a mesh build it is read once and dropped
// several times per face.
const applyInto = (out, m, v) => {
    const x = v[0]; const y = v[1]; const z = v[2];
    out[0] = m[0][0] * x + m[0][1] * y + m[0][2] * z;
    out[1] = m[1][0] * x + m[1][1] * y + m[1][2] * z;
    out[2] = m[2][0] * x + m[2][1] * y + m[2][2] * z;
    return out;
};
const rotYawPitch = (yawDeg, pitchDeg) => {
    const t = yawDeg * Math.PI / 180, p = pitchDeg * Math.PI / 180;
    const Ry = [[Math.cos(t), 0, -Math.sin(t)], [0, 1, 0], [Math.sin(t), 0, Math.cos(t)]];
    const Rp = [[1, 0, 0], [0, Math.cos(p), -Math.sin(p)], [0, Math.sin(p), Math.cos(p)]];
    return matMul(Rp, Ry);
};

// INVARIANT: THE VIEW IS ONE ACCUMULATED MATRIX, not a pair of Euler angles - the same way core/mol.js keeps `viewerState.rotation`.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l1791-the-view-is-one-accumulated
const glRotX = (a) => {
    const c = Math.cos(a), s2 = Math.sin(a);
    return [[1, 0, 0], [0, c, -s2], [0, s2, c]];
};
const glRotY = (a) => {
    const c = Math.cos(a), s2 = Math.sin(a);
    return [[c, 0, s2], [0, 1, 0], [-s2, 0, c]];
};
let viewRot = rotYawPitch(210, 20);
const currentRot = () => viewRot;
// Left-multiplied, which is what makes the increment happen in SCREEN space:
// the new rotation is applied after the accumulated one, so dragging right
// always spins the model about the screen's vertical whatever it has already
// been turned to. Right-multiplying gives the turntable that this replaces.
// For a page that still wants to step to a named angle - the lab's yaw slider,
// and every measurement taken through it.

// INVARIANT: ZOOM IS A VIEW PARAMETER, so it must not rebuild the mesh.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l1830-zoom-is-a-view-parameter-so
const STD_DEV_MULT = 2.0;
const PERSPECTIVE_MIN_MULT = 1.5;
const PERSPECTIVE_MAX_MULT = 20.0;
let sceneStdDev = 30;
// THE APP'S OWN NUMBER WINS. The focal length is not a free parameter: the
// capture projected through it, so the unprojection has to divide by exactly
// the same one or the model comes back the wrong size - and then the draw
// re-applies a different perspective on top. The app computes it once and
// keeps it on viewerState; the harness has no viewerState and derives it from
// the scene radius, which is where this formula comes from in the first place.
let flOverride = 0;
const isPersp = () => orthoAmount() < 1;
// The view vector at a point, in view space - the renderer's own expression.

// INVARIANT: NOTHING IS CULLED WHILE CAPTURING.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l1894-nothing-is-culled-while-capt
let spinX = 0;
let spinY = 0;
let spinRAF = 0;
const SPIN_SMOOTH = 0.5;
const SPIN_STEP = 0.005;
const SPIN_DAMP = 0.95;
const SPIN_STOP = 0.0001;
const SPIN_BUDGET_MS = 25;

// ONE STEP, callable on its own. Split out from the loop so the physics can be
// exercised without requestAnimationFrame - which never fires in a backgrounded
// tab, so a test that drives it through the loop proves nothing about the
// damping and everything about whether the window had focus.
// Returns true while the throw is still alive.

// `draw` repaints and returns how long it took, in ms.

// SHOW/HIDE, as view state rather than geometry. The mesh always carries both
// classes; these decide what is drawn. Toggling costs one draw.
// PER-RESIDUE VISIBILITY, as a texture the shader samples. One byte per
// residue: adding or removing a side chain is a single texel write against a
// mesh that already holds the geometry - no capture, no upload of vertices.
let visTex = null;
let visW = 0;
let visH = 0;
let visData = null;
// Per-renderer visibility/highlight state textures live independently of geometry caches
// so alternating highlighted viewers never evict or upload RG8 state across draw calls.
const rendererVisSlots = new WeakMap();
let visSlotCount = 0;
const visSlotRegistry = (typeof FinalizationRegistry === 'function')
    ? new FinalizationRegistry((held) => {
        if (held && held.epoch === glEpoch) {
            visSlotCount = Math.max(0, visSlotCount - 1);
            if (gl && held.tex && isLiveGL(held.tex)) dropGLTex(held.tex);
        }
    })
    : null;
let defaultSolidVisTex = null;
let defaultSolidVisData = null;
let standaloneVisTex = null;
let standaloneVisW = 0;
let standaloneVisH = 0;
let standaloneVisData = null;
let _deferVisAllocToApply = false;
// THE PAPER TILE, uploaded once. It comes from the renderer's own paperTile()
// rather than a second noise generator here: the tile is built from
// Math.random(), so an independent copy would give the 2D reference and the GPU
// DIFFERENT paper, and every diff between them would be dominated by noise
// that means nothing. `paperTile` caches on the object it is handed, so the
// 2D renderer and this share one sheet.
//
// A SAMPLER WITH NO TEXTURE BOUND INVALIDATES THE WHOLE DRAW CALL - not just
// the fetch - so this always produces something, white when the tile cannot be
// built, and unit 2 is always bound whether the pencil is on or not.
let paperTex = null;
let boundPaperTex = null;
const paperCache = {};
// Bind the paper and hand a program the three numbers that place it. `amount`
// is the style's 0..1 pencil; the shader wants it already multiplied by
// PENCIL_STRENGTH, the same 0.54 the canvas puts in globalAlpha.

// THE EDIT. Show, hide, or GHOST one residue's geometry without touching the
// mesh. The texel is a coverage (R) + state bitmask (G): 0 hides, 255 draws
// solid, and everything between is dropped through ordered dither. See VS3D.
/**
 * Standalone visibility/opacity helpers for the shared standalone visibility texture.
 * Note: managed `MolRenderer` frames overwrite this texture on the next `applyResidueOpacity`
 * call; for managed viewers, use `renderer.setResidueOpacity(...)` instead.
 */

let visStamp = '';
let visStateStamp = '';
let visStateUploads = 0;

// THE PALETTE, as a texture. Three texels per segment - its own colour and the
// two half-bond colours element colouring supplies - so repainting the whole
// structure is one upload of a few kilobytes against a mesh that never moves.
let palTex = null;
let palW = 0;
let palH = 0;
let palScratch = null;

let showRibbon = true;
let showSticks = true;

// THE VIEW SPAN, as it stands against the view span the mesh was captured under.
//
// The mesh is model-space Angstrom: the capture divided the renderer's view
// scale out and its centre off. Both of those move WITHOUT the geometry
// changing - Orient reframes on a selection by writing viewerState.center and
// viewerState.extent, and the fly-to writes them again every frame - so
// treating them as view parameters is not an optimisation, it is the only way
// the animation can run at all. A rebuild per frame is seconds on the
// structures this path exists for.
//
// viewScaleMul is the ratio of what the live view span fits to against what the
// captured one did - see spanFit - and viewShift is capCentre - liveCentre in
// model space. Both are 1 and zero for the lab, which has no renderer and
// never moves either.
let viewScaleMul = 1;
let viewShift = [0, 0, 0];
let currentModelCenter = [0, 0, 0];
let currentCapCentre = [0, 0, 0];

const _modelCenterScratch = [0, 0, 0];

const _viewShiftScratch = [0, 0, 0];
// device pixels per Angstrom, the one number both draw passes scale by
// ...and NOT a separate zoom term any more: `viewScaleMul` is a ratio of
// half-spans and those carry the zoom, so dividing it out here as well would
// apply it twice.
const drawScale = () => (resident ? resident.scale * viewScaleMul : 1)
    * pixelRatio;
// The depth range travels with the shift: it is measured around the capture's
// centre, and a shift moves every z by the same amount.
const shiftZ = () => {
    const R = currentRot();
    return R[2][0] * viewShift[0] + R[2][1] * viewShift[1] + R[2][2] * viewShift[2];
};

// The clip slab, in view space, straight from the renderer. off = near <= far.
let clipNear = 0, clipFar = 0, clipFade = 0;
let clipPlaneCount = 0;
const clipPlanesArr = new Float32Array(16);
const clipPlanesMeta = [];
// Reuse 4 preallocated plane metadata slots per draw call to avoid per-frame allocations (GL-10).
const _clipPlaneMetaPool = [
    { v: [0, 0, 0, 0], cap: 'planar', capColor: null },
    { v: [0, 0, 0, 0], cap: 'planar', capColor: null },
    { v: [0, 0, 0, 0], cap: 'planar', capColor: null },
    { v: [0, 0, 0, 0], cap: 'planar', capColor: null },
];
// ...and onto whichever program is about to draw.

let viewZoom = 1;
let capturing = false;
const currentZoom = () => (capturing ? 1 : viewZoom);
// The lab's slider has a range; the app's zoom does not, and clamping it would
// silently disagree with the 2D path at either end.

// THE KEY LIGHT, used to decide which way a stick's Newell normal should point.
// It was written out inside buildMeshPart's per-face loop, so the array and its
// length were built again for every face in the build.
const LIT_L = [-0.45, 0.6, 0.75];
const LIT_LM = len3(LIT_L[0], LIT_L[1], LIT_L[2]);

// Build the resident buffer once: model-space corners, a model-space face
// normal, and the face's base colour. Shading happens in the shader from then on.

/**
 * ONE HALF OF A MESH: faces in, the arrays a draw needs out. No GL, no
 * globals - which is what lets it be called twice and one of the two answers
 * kept. See makeResident below for why there are two halves at all.
 */
/**
 * @param {boolean} [rowsUnused] this part's 48-float instance rows will not be
 *   drawn - the station buffer supplies them - so the five shading vectors and
 *   the row emit are skipped and the fill comes back empty. See makeResident
 *   for the test that decides it and stationRowsFromFaces for what the station
 *   table reads instead.
 */
// CPU cartoon mesh and edge builder lives in src/cartoon/paintgl_mesh.js.
const { buildMeshPart, _ribbonHashFromM, _ribHashFromCollector, buildRibbonMeshFromCollector, _gpuRibCap } = window.py2dmolPaintGLMesh({
    EMPTY_FILL, ED_FLOATS, ED_SRC, LIT_L, LIT_LM,
    MESH_KEEP_MAX_BYTES, RICH_CREASE_COS, RICH_CREASE_DEG,
    dotv, len3, matT, negOf,
    stickFaceNormalInto: (...a) => stickFaceNormalInto(...a),
    unproject: (...a) => unproject(...a),
    viewVecAt: (...a) => viewVecAt(...a),
    apply, applyInto: (...a) => applyInto(...a),
    isPersp: (...a) => isPersp(...a),
    focalLength: (...a) => focalLength(...a),
    setOrtho: (...a) => setOrtho(...a),
    currentRot: (...a) => currentRot(...a),
    getCurrentCapCentre: () => currentCapCentre,
    getCurrentModelCenter: () => currentModelCenter,
    getCapH: () => capH,
    getCapW: () => capW,
    getDefaultParams: () => defaultParams(),
    getStationCoverMesh: () => stationCoverMesh,
    getStationDraw: () => stationDraw,
    getEdgeRichPreset: () => edgeRichPreset,
    getStickAxisOff: () => STICK_AXIS_OFF,
    setEdgeRichPreset: (v) => { edgeRichPreset = v; },
});

/**
 * TWO HALVES, AND ONLY ONE OF THEM IS EVER REBUILT FOR A SIDE CHAIN.
 *
 * Showing a few side chains APPENDS positions, so every term of the mesh
 * signature moves and the whole cartoon was rebuilt - 8,514 ribbon faces
 * recomputed to draw 182 new stick ones. What made that avoidable is three
 * measurements, all on 4HHB with 400 side chains out:
 *
 *   * the ribbon half does not change. Hashed over its faces' corners and
 *     colours it is byte-identical with the side chains on, off, and on again;
 *   * the weld that removes doubled lines never pairs a stick face with a
 *     ribbon one - 1,295 welds, none mixed;
 *   * and neither does the edge map - 30,119 edges, none claimed by both.
 *
 * So the two halves can be built separately and concatenated. What that COSTS
 * is the draw order: the halves arrive ribbon-then-stick rather than
 * interleaved by depth, and where a stick surface and the ribbon it grows out
 * of land on exactly the same depth, `depthFunc(LESS)` gives the pixel to
 * whichever was drawn first. That moves 260 pixels of 357,604, all of them on
 * seams, none on open ribbon - and the winner at a tie was already arbitrary,
 * being whichever face the depth sort happened to put first.
 *
 * The ribbon half is cached against a HASH OF ITS OWN FACES rather than
 * against the signature. A key assembled from renderer state is a list of
 * terms someone has to keep complete, and this file's history is largely the
 * story of a term going missing; a hash of the thing itself cannot forget one.
 * It costs about a millisecond and it fails safe - a miss rebuilds.
 */
let ribbonPart = null;           // { hash, part }
let otherPart = null;            // ...and the ligands, plates and contacts
/**
 * ...AND IT HAS TO BE CHEAP, or it eats what it saves. The first version
 * mixed every corner of every face through a closure with three multiplies
 * per number and cost 10 ms - as much as the build it was there to skip.
 *
 * This one samples: two of a quad's four corners, its colour's red channel
 * and its residue. Every face is still looked at, so a change anywhere in the
 * ribbon is still seen - what is given up is the ability to tell apart two
 * ribbons that agree on 8,514 faces' sampled fields and differ elsewhere,
 * which is not a thing geometry does. 0.6 ms against 10.
 */

// stationMeshOf moved to src/cartoon/paintgl_stations.js.

// WHERE THE SLOT SITS IN AN INSTANCE ROW. 48 floats: four corners, six frame
// vectors, the three occlusion dots, the colour, and three flag words - the
// slot is the first float of the third. Keep in step with the emit pass.
const FILL_STRIDE = 24;
const FILL_PAL_AT = 23;

/**
 * THE CONTACT STROKES, AS A KEY, for the part that carries them.
 *
 * A contact is drawn WITH the mesh rather than painted over it - parts/embed.js
 * says so where it reloads the frame instead of merely redrawing - so the part
 * it rides in has to notice when the list changes. Digested rather than
 * stringified because this runs on every build, and a contact is a handful of
 * numbers and a colour.
 */

/**
 * WHICH OF THE THREE PARTS A FACE BELONGS TO. 0 the ribbon, 1 everything else
 * that holds still under a click - ligands, base plates, contacts, lone atoms -
 * and 2 the side chains.
 *
 * 🔴 ONE RULE, IN ONE PLACE, BECAUSE THERE WERE TWO AND THEY DRIFTED. makeResident
 * grouped by `stick` alone and so did refreshSticksFrom, and a lone atom's disc
 * is neither a stick nor the ribbon: it fell into part 0, which the station
 * table is supposed to describe exactly. Nine ions on 1EHZ then took the fast
 * path away from the whole structure, and the second copy of the rule made the
 * first one's fix invisible - refreshSticksFrom went on declining with its own
 * message about the same nine faces.
 *
 * Part 0 must be exactly what stationMeshOf walks, which is `rib` prims. Every
 * face that is not one of those is part of the tail, and the tail is rebuilt.
 */

/**
 * THE SLOTS, PUT BACK. A kept part's fill carries each face's baked colour AND
 * the palette slot it came from, and only the slot moves when a side chain is
 * added - `ci` indexes the segment list and a side-chain bond IS a segment.
 * Rewriting one float per face is too small to measure, and it is what keeps a
 * later colour change (which repaints from the palette without rebuilding)
 * exact.
 *
 * The OUTLINE's slots are not patched: an edge takes its slot from whichever
 * face claimed it first and the build does not record which that was. That is
 * the one approximation here - an outline tint on a couple of faces after a
 * palette change, never a fill and never a shape.
 */

/**
 * THE PARTS, CONCATENATED AND UPLOADED, in the order they are given: ribbon,
 * then the other sticks, then the side chains.
 *
 * That order is not the depth order the prims were sorted into, and where two
 * surfaces land on exactly the same depth `depthFunc(LESS)` gives the pixel to
 * whichever was drawn first. It moves 260 pixels of 357,604 on 4HHB with 400
 * side chains out, every one on a seam, none on open ribbon - and the winner
 * at a tie was already arbitrary. See docs/SELECTION_MARK.md's neighbour, the
 * mesh notes in CLAUDE.md.
 */

// THE SPAN OF PRIM DEPTHS AT THIS VIEW, which is what the renderer normalises
// its `near` over - min and max of the face centroids' view z. Recomputed every
// frame, because it turns with the model: a loop over three floats per face,
// which is about ten microseconds on 3000 faces and three hundred on 100000.
// Cached on the rotation so a redraw that has not turned pays nothing.
let srCache = null;
let srKey = '';
let hullBuildBudget = 2;
let hullBudgetResetMs = -1;

// Exact 3D Quickhull over face centroids: min/max along any view vector <n, p>
// is strictly attained on the convex hull vertices, shrinking 10k-50k-point
// scans to ~100-320 points with zero shading difference.

// THE OCCLUSION ITSELF: a depth field in, a shadow/tint pair out, and a resolve
// that matches the interleaved rotation the sampling uses. Nothing here knows
// what drew the depth - FSAO reads a texture of view depths - which is why the
// tube and the cartoon can share it and differ only in what they hand in.
//
//   scale     device pixels per Angstrom at pe = 1
//   density   the kernel's areal weight, in segments per square Angstrom
//   selfBias  how much nearer a sample must be to count as something ELSE
//   strength  the Shadow control; intensity the per-unit darkening

/**
 * THE STATION MESH, ON THE CARD.
 *
 * Two RGBA32F textures and one instance buffer. The buffer is topology and
 * colour - 18 floats a face against the 48 the other path uploads - and it does
 * not move when the structure does; the textures are the geometry, and they are
 * all a new frame has to write.
 *
 * 🔴 THE STATIC ROW IS LIFTED OUT OF THE FILL, DELIBERATELY. Those fifteen
 * floats - the colour, the three flag words - are computed by facesOf and are
 * the same numbers either way, so taking them from the row that already exists
 * makes this a change of ROUTE and not of content: if the picture then differs,
 * it is the geometry path and nothing else. Building them independently would
 * put two suspects in the frame for every pixel that moved.
 *
 * 🔴 AND THE TEXTURE IS WIDER THAN IT IS TALL, WITHIN THE DRIVER'S LIMIT. A
 * station is four texels and a piece two; laid out in one row they would exceed
 * MAX_TEXTURE_SIZE on anything but a small structure, and the failure is a
 * silent black draw rather than an error.
 */
/**
 * THE FIFTEEN STATIC FLOATS OF A STATION ROW, READ OFF THE FACE.
 *
 * makeResidentStations lifts them out of the 48-float instance row, and its
 * comment says why: "they are computed by facesOf and are the same numbers
 * either way, so taking them from the row that already exists makes this a
 * change of ROUTE and not of content". That was the right call while there was
 * nothing to check it against. This is the independent derivation, and
 * tests/station_rows.py is what turns the claim into a gate.
 *
 * It exists because the station path does not draw the 48-float rows at all -
 * they are built, uploaded and never issued for the ribbon - so every geometry
 * pass feeding them is work that only the outline still needs. Deriving the
 * fifteen floats here is the first step of not building them.
 *
 * @param {Array} faces the ribbon part's faces, in the order they were emitted
 * @param {number} rows how many the table covers
 * @returns {Float32Array|null} rows * STATION_ROW floats, the first three
 *   slots left for the caller's station indices
 */
// Station rows, update, edge refresh, and stick refresh moved to src/cartoon/paintgl_stations.js.

// WHAT EACH PROGRAM'S UNIFORMS WERE LAST SET TO, kept on this side of the
// context: program -> Map(name -> [setter, args]). Filled by the wrappers
// shadowUniforms installs, read by mirrorUniforms.
//
// 🔴 gl.getUniform IS A ROUND TRIP TO THE GPU PROCESS IN CHROME, NOT A CHEAP
// QUERY. mirrorUniforms read forty uniforms back that way on EVERY frame of a
// trajectory whose mesh has anything beside the ribbon - a ligand, RNA base
// plates, a plugin's ball - and the repaint went from 0.06 ms to 2.1 ms, 76%
// of it in getUniform (_traj_3ptb, _traj_1ehz; a protein-only trajectory never
// took the path). Every value it read was one this file had just written, so
// the writes are recorded instead. getActiveUniform and getUniformLocation are
// answered from Chrome's client-side copy of the program and cost nothing.
const uniformShadow = new WeakMap();
const UNIFORM_SETTERS = ['uniform1f', 'uniform2f', 'uniform3f', 'uniform4f',
    'uniform1i', 'uniform2i', 'uniform3i', 'uniform4i',
    'uniform1ui', 'uniform2ui', 'uniform3ui', 'uniform4ui',
    'uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv',
    'uniform1iv', 'uniform2iv', 'uniform3iv', 'uniform4iv',
    'uniform1uiv', 'uniform2uiv', 'uniform3uiv', 'uniform4uiv',
    'uniformMatrix2fv', 'uniformMatrix3fv', 'uniformMatrix4fv',
    'uniformMatrix2x3fv', 'uniformMatrix2x4fv', 'uniformMatrix3x2fv',
    'uniformMatrix3x4fv', 'uniformMatrix4x2fv', 'uniformMatrix4x3fv'];

/**
 * EVERY UNIFORM OF ONE PROGRAM ONTO ANOTHER, BY ENUMERATION.
 *
 * The station path draws the ribbon and the ordinary path draws whatever the
 * station table does not cover - base plates, ligands, contacts, a lone atom -
 * and both need the same forty-odd uniforms: the rotation, the depth range, the
 * shade range, the palette and visibility samplers, the paper, the clip slab.
 *
 * 🔴 A HAND-WRITTEN LIST IS A LIST THAT DRIFTS. Two of them already did, in this
 * file: uploadClip and bindPaper kept naming prog3 after drawResident was
 * parameterised on its program, and the frame came out with correct geometry
 * and default clip and paper - 7% of pixels moved by 8-32 levels, spread over
 * every face. Asking the program what uniforms it has cannot miss one.
 *
 * The VALUES come from uniformShadow, never from gl.getUniform (see there). A
 * uniform this file never wrote on `src` - the AO trio while occlusion is off -
 * still holds what linking gave it, which is zero, so zero is what is copied.
 * _DBG.mirrorReadback = true puts the readback back, for comparing the two
 * within one page load.
 */
const UNIFORM_ZERO = {
    0x1406: 0, 0x8B50: new Float32Array(2), 0x8B51: new Float32Array(3),   // FLOAT, VEC2, VEC3
    0x8B52: new Float32Array(4), 0x8B5B: new Float32Array(9),                // VEC4, MAT3
    0x8B5C: new Float32Array(16), 0x1404: 0, 0x8B56: 0, 0x8B5E: 0, 0x8B60: 0, // MAT4, INT, BOOL, SAMPLER_2D/CUBE
};

const capInstances = (n) => (instanceLimit >= 0 ? Math.min(n, instanceLimit) : n);

// The outline, over the depth buffer the fills just wrote. Nothing is uploaded
// here - the edge buffer is resident and the view is a uniform, which is the
// structural difference from the analytic pass: that one rebuilds its occluder
// grid every frame (122 ms of 356 on 4UG0) because the grid is in SCREEN space
// and every rotation invalidates it.
/* ============================================================== THE APP ENTRY
 * Everything above is the port. This is the one function core/mol.js calls,
 * and its whole job is to answer three questions: what parameters does this
 * renderer imply, has anything changed that the resident mesh cannot absorb,
 * and where does the picture go.
 *
 * WHERE THE PICTURE GOES is an offscreen WebGL canvas, blitted onto the 2D
 * context the app already owns. That keeps the selection halo, the sequence
 * highlight overlay, picking and both exports on exactly the path they are on
 * today - the GPU replaces the DRAW, not the frame.
 *
 * WHAT CHANGED is a signature over everything the mesh is built from. Anything
 * not in it is a redraw: the rotation, the zoom, the ortho slider, shade,
 * highlight, fade, smooth, the pencil, the ink weight and the whole palette.
 * Anything in it rebuilds, which costs one 2D render with the painter switched
 * off - the same work the app was doing every frame before.
 */
// WHAT THE FRAME IS CLEARED TO. Paper on screen - the GPU canvas is blitted
// over whatever the app painted, so a white clear paints a white square over a
// black page - and NOTHING at all for an export asked to be transparent, which
// is what saveImage asks for. Premultiplied alpha, so transparent is (0,0,0,0)
// and not paper-with-zero-alpha.
let clearAlpha = 1;
let glEpoch = 0;
const resetCallbacks = [];
let activeZRange = [-50, 50];
let layerTargetFbo = null;
function setClearAlpha(a) { clearAlpha = (a === 0) ? 0 : 1; }
function clearToPaper() {
    if (clearAlpha === 0) gl.clearColor(0, 0, 0, 0);
    else gl.clearColor(PAPER[0] / 255, PAPER[1] / 255, PAPER[2] / 255, 1);
}
let appCv = null;                  // the offscreen drawing buffer
let appSig = null;                 // what the resident mesh was built from
let appTopoSig = null;             // ...and the same without the coordinates
let appColors = null;              // the palette the app last handed over
// INVARIANT: A CONTENT DIGEST, WHICH IT SAID IT WAS AND WAS NOT.
// Full note: docs/INCIDENT_HISTORIES.md#paintgl-l4197-a-content-digest-which-it-s
let appColourKey = '';             // colourKeyOf(colors) - by CONTENT
let appPalComplete = true;         // ...and whether recolouring it would do anything
let appPos = null;                 // the drawn positions, model space, xyz triples
/**
 * A capture's drawn positions, un-rotated into model space, in the layout
 * projectPositions reads.
 *
 * 🔴 A FUNCTION BECAUSE TWO PATHS FILL IT AND ONLY ONE USED TO. Everything
 * drawn ON TOP of the canvas - the selection halo, the sequence hover,
 * click-picking, and Orient's framing of a selection - reads
 * renderer.screenX/screenY, which projectPositions writes from this array. The
 * full rebuild filled it and the station fast path did not, so on a trajectory
 * the picture was this frame's and the overlay was the frame the mesh was built
 * at: measured on _traj_1tim.pdb, three steps in, the projections were up to
 * 6.4 px from the plain path's and the picker answered a different residue at 3
 * of 42 sampled points. Selecting and orienting are the two things that look
 * broken when this goes stale, and neither leaves a mark on the mesh, so no
 * gate that compares PICTURES could see it.
 */
function modelPositions(pos) {
    if (!pos || !pos.length) return null;
    const out = new Float64Array(pos.length * 3);
    const mT = matT(currentRot());
    const dMx = currentCapCentre[0] - currentModelCenter[0];
    const dMy = currentCapCentre[1] - currentModelCenter[1];
    const dMz = currentCapCentre[2] - currentModelCenter[2];
    for (let i = 0; i < pos.length; i++) {
        const v = pos[i];
        if (!v) { out[i * 3] = NaN; continue; }
        const mv = apply(mT, [v.x, v.y, v.z]);
        out[i * 3] = mv[0] + dMx; out[i * 3 + 1] = mv[1] + dMy; out[i * 3 + 2] = mv[2] + dMz;
    }
    return out;
}

// The renderer's own properties, in the shape the port reads. Same object the
// harness builds from its controls, so there is one consumer and two producers
// rather than two of each.
// THE REFERENCE'S OWN NUMBERS. Restating them here is what let the outline
// weight drift to 1.45x; anything the 2D module names, this reads rather than
// repeats. Fallbacks are the values it exports today, so an older
// cartoon/geom.js still renders.

// CONTACTS ARE GEOMETRY, and an EDIT to one is invisible in a count. Their
// endpoints, weight and colour are baked into the mesh when it is built, so the
// width slider and the colour swatch both need a rebuild to be seen. Shared by
// both signatures rather than written twice.
/**
 * The contacts of EVERY DRAWN OBJECT, as one key.
 *
 * Contacts are drawn as segments of the merged array, so a second object's
 * contact is on screen and has to be able to force a rebuild - taking the
 * current object's alone, editing a contact in the other one changed nothing.
 */

/* WHAT BOTH GEOMETRY KEYS HAVE TO SAY.
 *
 * The cartoon's mesh and the tube's instance buffer are different models built
 * by different code, but the question "is this still the same picture?" has one
 * answer for the part of it neither of them owns: which object, which frame,
 * which coordinate array, which segments, which of them are drawn, which are
 * masked off, how wide the line is, what side chains and contacts were added,
 * what backbone is hidden. Each path used to list those by hand, and the two
 * lists had already drifted - the tube kept the coordinate array by identity
 * while the cartoon kept only its LENGTH, and the cartoon kept the merged
 * source names while the tube kept none. Identity was the WRONG half of that
 * disagreement (see below); both were one edit away from a stale picture.
 *
 * So: one builder, the STRONGER of the two everywhere they disagreed, and each
 * path appends only what is genuinely its own (the cartoon's outline, ribbon
 * and Richardson settings; the tube's colours and instance count).
 *
 * The hidden backbone comes from `backboneHiddenSet()`, which merges every
 * drawn object's set - where the cartoon's own term read `hiddenBackbone` off
 * the CURRENT object alone and would not have noticed a second merged object's
 * backbone being hidden.
 */

// THREE SAMPLES OF A COORDINATE ARRAY. Enough to notice that the geometry
// moved - an alignment moves everything - and cheap enough to ask every frame.

// WHAT FORCES A REBUILD. Deliberately generous: a signature that misses
// something shows up as a stale picture, which is far worse than a rebuild that
// was not strictly needed. Colour is the one thing kept OUT of it, because the
// palette is a texture and repainting is an upload against a mesh that never
// moves.

// ONE 2D RENDER WITH THE PAINTER SWITCHED OFF. The three hooks are set and
// cleared around it so a renderer that is also being drawn normally is never
// left in probe mode.

// Force the next render to rebuild. The app calls this when something changed
// that the signature cannot see - a style object replaced wholesale, a new
// structure loaded under the same name.
/**
 * A MESH, AS A VALUE.
 *
 * What a build produces is not one thing: two buffers, the instance count and
 * the depth range, the outline's count, whether every face can be repainted
 * from the palette, the drawn positions everything on top of the canvas is
 * re-projected from, the scene's radius, and the SIZE of the visibility
 * texture - which is per structure, and shrinks. Holding a mesh so it can be
 * put back means holding all of that, and the first version of this held most
 * of it: the visibility texture was left at whatever size the last BUILD chose,
 * so restoring a bigger mesh had every residue past the smaller one's end read
 * as hidden. Its fills vanished and its outline stayed - which is exactly what
 * it looked like.
 *
 * So the mesh is a value now and there is one function that installs one.
 * Build and restore both go through it, and a piece that is not in `capture`
 * cannot be forgotten by one path and not the other: there is only one path.
 */

/**
 * THE SPARE SLOT: one mesh, exchanged rather than read.
 *
 * Alternating between two pictures is what an eye is for, so the mesh coming
 * out swaps places with the one going in - a slot that is only ever read
 * leaves every second toggle rebuilding.
 */

// THE TWO NUMBERS THAT FRAME THE VIEW, read the way the 2D renderer reads
// them (core/mol.js: the scale block, and _computeViewCentre). Orient writes
// both; a pan writes the centre. The fallbacks are the renderer's own.
const _viewSpanSlowScratch = { centre: [0, 0, 0], half: null };

const _aoOptsScratch = { scale: 1, strength: 0.5, intensity: 0.95, density: 0, selfBias: 0.8, amount: 0 };
const _drawTubeOptsScratch = { outlineWidthPx: 0, hasOcclusion: false, displayWidth: 0, motionCoarse: false, layerZPad: null };
const _layerClipScratch = { near: 0, far: 0, fade: 0 };
const _layerPassInput = {
    fbo: null, w: 0, h: 0, vx: 0, vy: 0,
    displayWidth: 0, displayHeight: 0,
    rot: null, scale: 1, centre: null,
    persp: false, fl: 0, zRange: null,
    clearAlpha: 1, paper: null,
    clip: _layerClipScratch, clipPlanes: null,
};
let _layerZPadLayers = null;
let _layerZPadRenderer = null;
let _layerZPadCentre = null;

/**
 * What a view span fits to, up to the padding: `min(w / 2hx, h / 2hy)`.
 *
 * A ratio of two of these IS the ratio of the scales they ask for, so the
 * view-span multiplier below is one division. It used to be the extents' ratio
 * times a separate term for the shape times a third for the zoom - three ways
 * for a cached mesh to be drawn at the wrong size, and two of them were.
 */

// THE SAME PROJECTION THE 2D TAIL DOES, from the captured model-space drawn
// positions. Display pixels, because that is the space every consumer of
// screenX/screenY works in.

/* The entry itself. Returns true if it drew, false if the caller should fall
 * back to the 2D path - which it must be able to do, because WebGL2 can be
 * absent, the context can be lost, and a shader can fail to link on a driver
 * nobody has tested.
 */
// WHETHER THE PALETTE CHANGED. This used to be a full digest - every colour
// hashed, every frame - on the reasoning that "the app keeps ONE colours array
// and recomputes it in place, so the reference never moves".
//
// That reasoning was wrong about core/mol.js. `this.colors` is only ever
// ASSIGNED, always a fresh array out of _calculateSegmentColors or
// _calculatePlddtColors, and there is no in-place colour edit anywhere in the
// file. So the pointer DOES move whenever the contents change, and identity
// answers the question exactly - which the line below already half-relied on,
// testing `colors !== appColors` beside the digest.
//
// Measured at 320,000 positions the digest was 10.3 ms of a ~20 ms frame,
// walking 300,000 colour objects to conclude that none of them had changed.
// See tubeKeyOf, which makes the same argument at greater length.

// HOW BIG THE DRAWING BUFFER MAY BE, and whether it came out that big.
//
// A canvas larger than the driver's limit does not fail: the drawing buffer is
// CLAMPED and canvas.width goes on reporting what was asked for, so the blit
// would silently scale a small picture up. A 1200 dpi export of a wide viewport
// asks for 16,000 px; a laptop's limit is often 8,192 or 16,384. Where it does
// not fit, this says so and the 2D path draws the export instead - which is
// what it did for every export before this.

/* ------------------------------------------------- the tube instance buffer
 * One instance per drawn segment: its two ends in MODEL space, its radius in
 * Angstrom, and the colour core/mol.js already shaded. Ten floats.
 *
 * NOTHING IS CAPTURED. The cartoon path has to run the 2D renderer to find out
 * where its ribbon goes; a tube segment runs between two positions and that is
 * all it is, so the geometry comes straight off `rotatedCoords` un-rotated -
 * which is just `coords` centred, the same space the ribbon mesh lives in.
 */
/* WHAT FORCES THE INSTANCE BUFFER TO BE REBUILT.
 *
 * IDENTITY, NOT A DIGEST. The first version of this asked signatureOf and
 * hashed the colours, which is what the cartoon path does - and on a large
 * structure that is the frame. Measured at 320,000 positions: colourDigest
 * alone was ~9 ms of a ~20 ms frame, walking 300,000 colour objects to
 * establish that not one of them had changed.
 *
 * It can be answered by pointer comparison instead, and exactly, because
 * core/mol.js never edits any of these in place:
 *
 *  - `colors` is ALWAYS a fresh array out of _calculateSegmentColors /
 *    _calculatePlddtColors; there is no in-place recolour anywhere in the file.
 *  - `visiblePositions` is only ever assigned - null, a new Set, or a freshly
 *    combined one. Never .add/.delete/.clear on the live mask.
 *  - `segmentIndices` is rebuilt into a new array whenever it changes.
 *
 * So a changed pointer means changed contents, and an unchanged pointer means
 * unchanged contents. (The cartoon path's own digest carries a comment saying
 * the app "recomputes it in place, so the reference never moves". That is not
 * true of core/mol.js, and the cartoon path is paying an O(n) hash per frame
 * for the same reason this one was. Left alone here: it feeds a palette upload
 * decision, not a mesh rebuild, and is not this change's business.)
 *
 * What is NOT in the key, deliberately: the canvas size and the view. Every
 * number in an instance is model space - two endpoints in Angstrom, a radius in
 * Angstrom, a colour - so resizing the window does not invalidate one.
 *
 * `renderShadows` is the honest exception: when a caller does ask for the CPU
 * occlusion to be baked in, those numbers change with the view and the buffer
 * has to be rebuilt every frame. Nothing asks for it on this path - the GPU
 * computes its own - but the key must not claim otherwise.
 */
// 🔴 idOf() WAS HERE, AND IT IS GONE ON PURPOSE. It gave each object a stable
// small integer, which is a correct answer to "is this the same object" and the
// wrong question for every caller it had: a signature wants to know whether the
// picture changed, and the app hands it a NEW Set with the same members
// whenever the drawn set changes. Its three remaining callers - the hidden
// backbone, the shown bases and the element colours - all use setKeyOf below
// now, and the last of them was still carrying a comment saying "by identity,
// like the visibility mask" long after the mask itself had been moved off
// identity for exactly this reason.
//
// Left as a note rather than a function so the next hand reaching for an
// identity key finds the argument instead of the tool.

/**
 * WHAT A SET OF POSITIONS CONTAINS, not which object it is.
 *
 * The mask is rebuilt from the objects' own records whenever what is drawn
 * changes, so switching an object off and on again produces a Set with exactly
 * the same members and a different identity. Keyed by identity, the mesh then
 * counts as out of date for a picture it has already built - which is what
 * made every eye toggle a full rebuild even with the mesh kept.
 *
 * Order-independent (a Set has no order worth relying on) and cached against
 * the Set, because this runs on every frame and the walk is O(n): 17,550
 * members is about half a millisecond, once.
 */
const visDigests = new WeakMap();
/* WHAT A COLOUR ARRAY CONTAINS, cached against the array.
 *
 * The tube's instances carry their own colours, so a recolour is a rebuild -
 * but so was coming BACK to a picture already built, because the app rebuilds
 * the colours from scratch whenever the drawn set changes and identity said
 * "different" about an identical list. Same argument as the visibility mask,
 * and the same answer: ask what is in it, once per array. The walk is O(n) and
 * happens only when a new array appears, not per frame - which is what made
 * hashing it per frame 9 ms of a 20 ms frame at 320,000 positions.
 */
const colourDigests = new WeakMap();
// GPU tube builder, cache, and render path moved to src/cartoon/paintgl_tube.js.

/* ------------------------------------------------------ direct presentation
 * THE GL CANVAS ON THE PAGE ITSELF, instead of copied into the app's canvas.
 *
 * The blit below is a full-canvas copy every frame: the card resolves the
 * multisampled frame, the browser copies it into the 2D canvas, and the
 * compositor draws that. On a 3x phone that was three passes over three
 * million pixels for every frame of an animation. With this on, the GL canvas
 * is inserted into the page as the sibling just AFTER the app's canvas, under
 * it at z-index -1, at the same place and size, the app's canvas is made transparent and cleared
 * where the 2D pass had painted the paper, and the overlays the 2D pass draws
 * after the GPU frame (the halo, the selection, the sequence) land on the
 * transparent canvas over it. The paper is the card's clear colour, which the
 * blit path already relied on.
 *
 * THE DEFAULT, and rendering.gpuDirect: false (or setDirectPresent(false))
 * puts the blit back for a page. What changes for a host is that the app's
 * canvas no longer holds the picture: the drawing is on the layer, the next
 * sibling (marked data-py2dmol-layer), and the canvas carries the overlays.
 * A host that reads pixels composes the two, layer first, or asks for the
 * blit; seventeen probes of this suite did one or the other when this became
 * the default. Recording takes a hold (holdDirect) and gets the blit back for
 * its duration. An export renders into its own canvas and goes through the
 * blit as before, so PNG and SVG are unaffected.
 *
 * ONE VIEWER OWNS IT. There is one GL canvas for the page, so the first
 * renderer to present keeps the layer; any other keeps the blit - and since
 * the blit draws into that same canvas, the owner's last frame is copied onto
 * its own canvas and the layer hidden before another viewer draws
 * (keepOwnerFrame), until the owner presents again. A screen
 * frame the GPU did not draw - it declined, or the GPU is off - hides the
 * layer, so the 2D pass's drawing is not sitting over a stale frame: see
 * screenFrame, which core/mol.js calls around every screen frame.
 */
// Direct presentation, directGroups, and Viewport Overlay live in src/cartoon/paintgl_direct.js.
const _H = {
    get APP_SHRINK_FRAMES() { return APP_SHRINK_FRAMES; },
    get CARTOON_AO_AMOUNT() { return CARTOON_AO_AMOUNT; },
    get CARTOON_AO_DENSITY() { return CARTOON_AO_DENSITY; },
    get EDGE_BYTES() { return EDGE_BYTES; },
    get ED_FLOATS() { return ED_FLOATS; },
    get ED_SRC() { return ED_SRC; },
    get EMPTY_FILL() { return EMPTY_FILL; },
    get FBLUR() { return FBLUR; },
    get FILL_BYTES() { return FILL_BYTES; },
    get FILL_PAL_AT() { return FILL_PAL_AT; },
    get FILL_STRIDE() { return FILL_STRIDE; },
    get FS() { return FS; },
    get FSAO() { return FSAO; },
    get FSCOPY() { return FSCOPY; },
    get FSINK() { return FSINK; },
    get FSINK_CLEAN() { return FSINK_CLEAN; },
    get FSTUBE() { return FSTUBE; },
    get FS_CLEAN() { return FS_CLEAN; },
    get GPU_RENDERER_FAIL_LIMIT() { return GPU_RENDERER_FAIL_LIMIT; },
    get GPU_RIBBON_THICK() { return GPU_RIBBON_THICK; },
    get GPU_RICH_HELIX_TH() { return GPU_RICH_HELIX_TH; },
    get HANDOFF_TOL() { return HANDOFF_TOL; },
    get INK_BASE() { return INK_BASE; },
    get MESH_KEEP_MAX_BYTES() { return MESH_KEEP_MAX_BYTES; },
    get P3_ATTR_NAMES() { return P3_ATTR_NAMES; },
    get P3_ATTR_OFFS() { return P3_ATTR_OFFS; },
    get PAPER() { return PAPER; },
    get PERSPECTIVE_MAX_MULT() { return PERSPECTIVE_MAX_MULT; },
    get PERSPECTIVE_MIN_MULT() { return PERSPECTIVE_MIN_MULT; },
    get PINK_ATTR_NAMES() { return PINK_ATTR_NAMES; },
    get SPIN_BUDGET_MS() { return SPIN_BUDGET_MS; },
    get SPIN_DAMP() { return SPIN_DAMP; },
    get SPIN_SMOOTH() { return SPIN_SMOOTH; },
    get SPIN_STEP() { return SPIN_STEP; },
    get SPIN_STOP() { return SPIN_STOP; },
    get STATION_ROW() { return STATION_ROW; },
    get STATION_TRY_LIMIT() { return STATION_TRY_LIMIT; },
    get STD_DEV_MULT() { return STD_DEV_MULT; },
    get UNIFORM_SETTERS() { return UNIFORM_SETTERS; },
    get UNIFORM_ZERO() { return UNIFORM_ZERO; },
    get VS() { return VS; },
    get VS3D_PACKED() { return VS3D_PACKED; },
    get VS3D_STATIONS() { return VS3D_STATIONS; },
    get VSINK_PACKED() { return VSINK_PACKED; },
    get VSQUAD() { return VSQUAD; },
    get VSTUBE() { return VSTUBE; },
    get _DBG() { return _DBG; },
    get _DIRECT() { return _DIRECT; },
    get _STATIONS() { return _STATIONS; },
    get _TUBE() { return _TUBE; },
    get _aoOptsScratch() { return _aoOptsScratch; },
    get _clipPlaneMetaPool() { return _clipPlaneMetaPool; },
    get _deferVisAllocToApply() { return _deferVisAllocToApply; }, set _deferVisAllocToApply(v) { _deferVisAllocToApply = v; },
    get _gpuRibCap() { return _gpuRibCap; },
    get _layerClipScratch() { return _layerClipScratch; },
    get _layerPassInput() { return _layerPassInput; },
    get _layerZPadCentre() { return _layerZPadCentre; }, set _layerZPadCentre(v) { _layerZPadCentre = v; },
    get _layerZPadLayers() { return _layerZPadLayers; }, set _layerZPadLayers(v) { _layerZPadLayers = v; },
    get _layerZPadRenderer() { return _layerZPadRenderer; }, set _layerZPadRenderer(v) { _layerZPadRenderer = v; },
    get _modelCenterScratch() { return _modelCenterScratch; },
    get _ribHashFromCollector() { return _ribHashFromCollector; },
    get _unpackEdgeRows() { return _unpackEdgeRows; },
    get _unpackFillRows() { return _unpackFillRows; },
    get _viewShiftScratch() { return _viewShiftScratch; },
    get _viewSpanSlowScratch() { return _viewSpanSlowScratch; },
    get aLocCache() { return aLocCache; },
    get activateStations() { return activateStations; },
    get activeCacheEntry() { return activeCacheEntry; }, set activeCacheEntry(v) { activeCacheEntry = v; },
    get activeClip() { return activeClip; }, set activeClip(v) { activeClip = v; },
    get activeFences() { return activeFences; },
    get activeH() { return activeH; }, set activeH(v) { activeH = v; },
    get activeScH() { return activeScH; },
    get activeScW() { return activeScW; },
    get activeScX() { return activeScX; },
    get activeScY() { return activeScY; },
    get activeTubeEntry() { return activeTubeEntry; }, set activeTubeEntry(v) { activeTubeEntry = v; },
    get activeVX() { return activeVX; }, set activeVX(v) { activeVX = v; },
    get activeVY() { return activeVY; }, set activeVY(v) { activeVY = v; },
    get activeW() { return activeW; }, set activeW(v) { activeW = v; },
    get activeZRange() { return activeZRange; }, set activeZRange(v) { activeZRange = v; },
    get aoFbo() { return aoFbo; }, set aoFbo(v) { aoFbo = v; },
    get aoFbo2() { return aoFbo2; }, set aoFbo2(v) { aoFbo2 = v; },
    get aoLocs() { return aoLocs; }, set aoLocs(v) { aoLocs = v; },
    get aoPasses() { return aoPasses; }, set aoPasses(v) { aoPasses = v; },
    get aoSkipsMotion() { return aoSkipsMotion; }, set aoSkipsMotion(v) { aoSkipsMotion = v; },
    get aoTex() { return aoTex; }, set aoTex(v) { aoTex = v; },
    get aoTex2() { return aoTex2; }, set aoTex2(v) { aoTex2 = v; },
    get appColors() { return appColors; }, set appColors(v) { appColors = v; },
    get appColourKey() { return appColourKey; }, set appColourKey(v) { appColourKey = v; },
    get appCv() { return appCv; }, set appCv(v) { appCv = v; },
    get appOwner() { return appOwner; }, set appOwner(v) { appOwner = v; },
    get appPalComplete() { return appPalComplete; }, set appPalComplete(v) { appPalComplete = v; },
    get appPalSig() { return appPalSig; }, set appPalSig(v) { appPalSig = v; },
    get appPos() { return appPos; }, set appPos(v) { appPos = v; },
    get appResized() { return appResized; }, set appResized(v) { appResized = v; },
    get appResizes() { return appResizes; }, set appResizes(v) { appResizes = v; },
    get appShrinkFrames() { return appShrinkFrames; }, set appShrinkFrames(v) { appShrinkFrames = v; },
    get appShrinkMaxH() { return appShrinkMaxH; }, set appShrinkMaxH(v) { appShrinkMaxH = v; },
    get appShrinkMaxW() { return appShrinkMaxW; }, set appShrinkMaxW(v) { appShrinkMaxW = v; },
    get appSig() { return appSig; },
    get appTopoSig() { return appTopoSig; }, set appTopoSig(v) { appTopoSig = v; },
    get availCache() { return availCache; }, set availCache(v) { availCache = v; },
    available,
    get boundPaperTex() { return boundPaperTex; }, set boundPaperTex(v) { boundPaperTex = v; },
    get buf() { return buf; }, set buf(v) { buf = v; },
    get buf3() { return buf3; }, set buf3(v) { buf3 = v; },
    get bufInk() { return bufInk; }, set bufInk(v) { bufInk = v; },
    get bufTube() { return bufTube; }, set bufTube(v) { bufTube = v; },
    get bufVaoMap() { return bufVaoMap; },
    get buildMeshPart() { return buildMeshPart; },
    get buildRibbonMeshFromCollector() { return buildRibbonMeshFromCollector; },
    get cTex() { return cTex; }, set cTex(v) { cTex = v; },
    get cachedMeshRefs() { return cachedMeshRefs; },
    get cachedTubeRefs() { return cachedTubeRefs; },
    get canPresent() { return canPresent; },
    get capH() { return capH; },
    get capInstances() { return capInstances; },
    get capW() { return capW; },
    get cleanProgsFailed() { return cleanProgsFailed; }, set cleanProgsFailed(v) { cleanProgsFailed = v; },
    get clearAlpha() { return clearAlpha; },
    clearGL,
    clearResident,
    get clearResidentStations() { return clearResidentStations; },
    clearToPaper,
    get clipFade() { return clipFade; }, set clipFade(v) { clipFade = v; },
    get clipFar() { return clipFar; }, set clipFar(v) { clipFar = v; },
    get clipNear() { return clipNear; }, set clipNear(v) { clipNear = v; },
    get clipPlaneCount() { return clipPlaneCount; }, set clipPlaneCount(v) { clipPlaneCount = v; },
    get clipPlanesArr() { return clipPlanesArr; },
    get clipPlanesMeta() { return clipPlanesMeta; },
    get colourDigests() { return colourDigests; },
    get commonULocCache() { return commonULocCache; },
    get composeKeepFrame() { return composeKeepFrame; }, set composeKeepFrame(v) { composeKeepFrame = v; },
    get composeZ() { return composeZ; }, set composeZ(v) { composeZ = v; },
    get currentCapCentre() { return currentCapCentre; }, set currentCapCentre(v) { currentCapCentre = v; },
    get currentModelCenter() { return currentModelCenter; }, set currentModelCenter(v) { currentModelCenter = v; },
    get currentRot() { return currentRot; },
    get defaultParams() { return defaultParams; },
    get defaultSolidVisData() { return defaultSolidVisData; }, set defaultSolidVisData(v) { defaultSolidVisData = v; },
    get defaultSolidVisTex() { return defaultSolidVisTex; }, set defaultSolidVisTex(v) { defaultSolidVisTex = v; },
    get deferredProgChecks() { return deferredProgChecks; }, set deferredProgChecks(v) { deferredProgChecks = v; },
    get drawScale() { return drawScale; },
    get edgeCount() { return edgeCount; }, set edgeCount(v) { edgeCount = v; },
    get edgeRichPreset() { return edgeRichPreset; }, set edgeRichPreset(v) { edgeRichPreset = v; },
    get edgeTopology() { return edgeTopology; },
    get ensureOcc() { return ensureOcc; },
    get evictTubeCache() { return evictTubeCache; },
    get facesOf() { return facesOf; },
    get finishRenderTarget() { return finishRenderTarget; },
    get flOverride() { return flOverride; }, set flOverride(v) { flOverride = v; },
    get gFbo() { return gFbo; }, set gFbo(v) { gFbo = v; },
    get gl() { return gl; }, set gl(v) { gl = v; },
    get glEpoch() { return glEpoch; }, set glEpoch(v) { glEpoch = v; },
    get glRotX() { return glRotX; },
    get glRotY() { return glRotY; },
    get groupFrames() { return groupFrames; }, set groupFrames(v) { groupFrames = v; },
    get heldCapture() { return heldCapture; }, set heldCapture(v) { heldCapture = v; },
    get hullBudgetResetMs() { return hullBudgetResetMs; }, set hullBudgetResetMs(v) { hullBudgetResetMs = v; },
    get hullBuildBudget() { return hullBuildBudget; }, set hullBuildBudget(v) { hullBuildBudget = v; },
    get installStations() { return installStations; },
    get isPersp() { return isPersp; },
    get keepArrays() { return keepArrays; }, set keepArrays(v) { keepArrays = v; },
    get lastEdgeBytes() { return lastEdgeBytes; }, set lastEdgeBytes(v) { lastEdgeBytes = v; },
    get lastEdges() { return lastEdges; }, set lastEdges(v) { lastEdges = v; },
    get lastFill() { return lastFill; }, set lastFill(v) { lastFill = v; },
    get lastFillBytes() { return lastFillBytes; }, set lastFillBytes(v) { lastFillBytes = v; },
    get lastGroupFrameToken() { return lastGroupFrameToken; }, set lastGroupFrameToken(v) { lastGroupFrameToken = v; },
    get lastStationUpdate() { return lastStationUpdate; },
    get lastStickRefresh() { return lastStickRefresh; }, set lastStickRefresh(v) { lastStickRefresh = v; },
    get layerTargetFbo() { return layerTargetFbo; }, set layerTargetFbo(v) { layerTargetFbo = v; },
    get leaveDirectGroup() { return leaveDirectGroup; },
    get leaveViewportOverlay() { return leaveViewportOverlay; },
    get len3() { return len3; },
    get liveGLHandles() { return liveGLHandles; },
    get liveOwnersCached() { return liveOwnersCached; }, set liveOwnersCached(v) { liveOwnersCached = v; },
    get liveOwnersVoSize() { return liveOwnersVoSize; }, set liveOwnersVoSize(v) { liveOwnersVoSize = v; },
    get locCol() { return locCol; }, set locCol(v) { locCol = v; },
    get locPos() { return locPos; }, set locPos(v) { locPos = v; },
    get locZ() { return locZ; }, set locZ(v) { locZ = v; },
    get matMul() { return matMul; },
    get matT() { return matT; },
    get maxBackingCache() { return maxBackingCache; }, set maxBackingCache(v) { maxBackingCache = v; },
    get meshCache() { return meshCache; },
    get meshCacheBytesTotal() { return meshCacheBytesTotal; }, set meshCacheBytesTotal(v) { meshCacheBytesTotal = v; },
    get meshCacheMaxBytes() { return meshCacheMaxBytes; }, set meshCacheMaxBytes(v) { meshCacheMaxBytes = v; },
    get meshCacheMaxEntries() { return meshCacheMaxEntries; }, set meshCacheMaxEntries(v) { meshCacheMaxEntries = v; },
    get meshCacheUserCap() { return meshCacheUserCap; }, set meshCacheUserCap(v) { meshCacheUserCap = v; },
    modelPositions,
    nullCtx,
    objIdOf,
    get occExtChecked() { return occExtChecked; }, set occExtChecked(v) { occExtChecked = v; },
    get occH() { return occH; }, set occH(v) { occH = v; },
    get occOk() { return occOk; }, set occOk(v) { occOk = v; },
    get occShrinkFrames() { return occShrinkFrames; }, set occShrinkFrames(v) { occShrinkFrames = v; },
    get occShrinkMaxH() { return occShrinkMaxH; }, set occShrinkMaxH(v) { occShrinkMaxH = v; },
    get occShrinkMaxW() { return occShrinkMaxW; }, set occShrinkMaxW(v) { occShrinkMaxW = v; },
    get occTexH() { return occTexH; },
    get occTexW() { return occTexW; },
    get occW() { return occW; }, set occW(v) { occW = v; },
    get orthoVal() { return orthoVal; },
    get otherPart() { return otherPart; }, set otherPart(v) { otherPart = v; },
    get p3ALocCache() { return p3ALocCache; },
    get pDrawULocCache() { return pDrawULocCache; },
    get pInkALocCache() { return pInkALocCache; },
    get palH() { return palH; }, set palH(v) { palH = v; },
    get palScratch() { return palScratch; }, set palScratch(v) { palScratch = v; },
    palSigOf,
    get palTex() { return palTex; }, set palTex(v) { palTex = v; },
    get palW() { return palW; }, set palW(v) { palW = v; },
    get paletteSource() { return paletteSource; },
    get paperCache() { return paperCache; },
    get paperTex() { return paperTex; }, set paperTex(v) { paperTex = v; },
    get pendingExportRestore() { return pendingExportRestore; }, set pendingExportRestore(v) { pendingExportRestore = v; },
    get pixelRatio() { return pixelRatio; },
    get prepareRenderTarget() { return prepareRenderTarget; },
    get prog() { return prog; }, set prog(v) { prog = v; },
    get prog3() { return prog3; }, set prog3(v) { prog3 = v; },
    get prog3Clean() { return prog3Clean; }, set prog3Clean(v) { prog3Clean = v; },
    get progAO() { return progAO; }, set progAO(v) { progAO = v; },
    get progBlur() { return progBlur; }, set progBlur(v) { progBlur = v; },
    get progCopy() { return progCopy; }, set progCopy(v) { progCopy = v; },
    get progInk() { return progInk; }, set progInk(v) { progInk = v; },
    get progInkClean() { return progInkClean; }, set progInkClean(v) { progInkClean = v; },
    get progStations() { return progStations; }, set progStations(v) { progStations = v; },
    get progTube() { return progTube; }, set progTube(v) { progTube = v; },
    get projectCalls() { return projectCalls; }, set projectCalls(v) { projectCalls = v; },
    get projectMarkCalls() { return projectMarkCalls; }, set projectMarkCalls(v) { projectMarkCalls = v; },
    get quadIdx() { return quadIdx; }, set quadIdx(v) { quadIdx = v; },
    recolour,
    get refreshSticksFrom() { return refreshSticksFrom; },
    get releaseDirect() { return releaseDirect; },
    get releaseViewportOverlay() { return releaseViewportOverlay; },
    get rendererFailCount() { return rendererFailCount; },
    get rendererVisSlots() { return rendererVisSlots; },
    get resMap() { return resMap; },
    get resident() { return resident; }, set resident(v) { resident = v; },
    get residentEdges() { return residentEdges; }, set residentEdges(v) { residentEdges = v; },
    get residentHasContacts() { return residentHasContacts; }, set residentHasContacts(v) { residentHasContacts = v; },
    get residentPartSpans() { return residentPartSpans; }, set residentPartSpans(v) { residentPartSpans = v; },
    get residentPluginKey() { return residentPluginKey; }, set residentPluginKey(v) { residentPluginKey = v; },
    get residentStationedSide() { return residentStationedSide; }, set residentStationedSide(v) { residentStationedSide = v; },
    get residentStations() { return residentStations; }, set residentStations(v) { residentStations = v; },
    get restoreExportTarget() { return restoreExportTarget; },
    get ribbonPart() { return ribbonPart; }, set ribbonPart(v) { ribbonPart = v; },
    get rotMat3() { return rotMat3; },
    get rotYawPitch() { return rotYawPitch; },
    get sceneStdDev() { return sceneStdDev; },
    setAppState,
    setCapturing,
    setClearAlpha,
    setDefaultParams,
    setOrtho,
    setPaletteSource,
    setPaper,
    setPixelRatio,
    setResidueMap,
    setRot,
    setSize,
    get setStationDraw() { return setStationDraw; },
    setStdDev,
    get setTimerOn() { return setTimerOn; },
    get shiftZ() { return shiftZ; },
    get showRibbon() { return showRibbon; }, set showRibbon(v) { showRibbon = v; },
    get showSticks() { return showSticks; }, set showSticks(v) { showSticks = v; },
    get softwareGL() { return softwareGL; }, set softwareGL(v) { softwareGL = v; },
    get softwareGLChecked() { return softwareGLChecked; }, set softwareGLChecked(v) { softwareGLChecked = v; },
    get spareMesh() { return spareMesh; }, set spareMesh(v) { spareMesh = v; },
    get spareTube() { return spareTube; }, set spareTube(v) { spareTube = v; },
    get spinRAF() { return spinRAF; }, set spinRAF(v) { spinRAF = v; },
    get spinX() { return spinX; }, set spinX(v) { spinX = v; },
    get spinY() { return spinY; }, set spinY(v) { spinY = v; },
    get srCache() { return srCache; }, set srCache(v) { srCache = v; },
    get srKey() { return srKey; }, set srKey(v) { srKey = v; },
    get standaloneVisData() { return standaloneVisData; }, set standaloneVisData(v) { standaloneVisData = v; },
    get standaloneVisH() { return standaloneVisH; }, set standaloneVisH(v) { standaloneVisH = v; },
    get standaloneVisTex() { return standaloneVisTex; }, set standaloneVisTex(v) { standaloneVisTex = v; },
    get standaloneVisW() { return standaloneVisW; }, set standaloneVisW(v) { standaloneVisW = v; },
    get stationAuto() { return stationAuto; }, set stationAuto(v) { stationAuto = v; },
    get stationBoundsInto() { return stationBoundsInto; },
    get stationCoverCount() { return stationCoverCount; }, set stationCoverCount(v) { stationCoverCount = v; },
    get stationCoverMesh() { return stationCoverMesh; }, set stationCoverMesh(v) { stationCoverMesh = v; },
    get stationDecline() { return stationDecline; }, set stationDecline(v) { stationDecline = v; },
    get stationDraw() { return stationDraw; },
    get stationEverFast() { return stationEverFast; }, set stationEverFast(v) { stationEverFast = v; },
    get stationFillFaces() { return stationFillFaces; }, set stationFillFaces(v) { stationFillFaces = v; },
    get stationFillRows() { return stationFillRows; }, set stationFillRows(v) { stationFillRows = v; },
    get stationGaveUpFor() { return stationGaveUpFor; }, set stationGaveUpFor(v) { stationGaveUpFor = v; },
    get stationLinkError() { return stationLinkError; }, set stationLinkError(v) { stationLinkError = v; },
    get stationMeshFrom() { return stationMeshFrom; },
    get stationMeshNow() { return stationMeshNow; },
    get stationProgAttempted() { return stationProgAttempted; }, set stationProgAttempted(v) { stationProgAttempted = v; },
    get stationRefusal() { return stationRefusal; }, set stationRefusal(v) { stationRefusal = v; },
    get stationSplicePlan() { return stationSplicePlan; },
    get stationTries() { return stationTries; }, set stationTries(v) { stationTries = v; },
    get stationsMatch() { return stationsMatch; },
    get stationsSnapshot() { return stationsSnapshot; },
    get swAaDropped() { return swAaDropped; }, set swAaDropped(v) { swAaDropped = v; },
    get syncDirectGroupSurface() { return syncDirectGroupSurface; },
    get tmCollect() { return tmCollect; },
    get tmEnd() { return tmEnd; },
    get tmStart() { return tmStart; },
    get toneOf() { return toneOf; },
    get tubeCache() { return tubeCache; },
    get tubeCacheBytesTotal() { return tubeCacheBytesTotal; }, set tubeCacheBytesTotal(v) { tubeCacheBytesTotal = v; },
    get tubeCount() { return tubeCount; }, set tubeCount(v) { tubeCount = v; },
    get tubeLive() { return tubeLive; }, set tubeLive(v) { tubeLive = v; },
    get tubeOwner() { return tubeOwner; }, set tubeOwner(v) { tubeOwner = v; },
    get tubeSig() { return tubeSig; }, set tubeSig(v) { tubeSig = v; },
    get uLocCache() { return uLocCache; },
    get uniformShadow() { return uniformShadow; },
    get updateStations() { return updateStations; },
    get viewRot() { return viewRot; }, set viewRot(v) { viewRot = v; },
    get viewScaleMul() { return viewScaleMul; }, set viewScaleMul(v) { viewScaleMul = v; },
    get viewShift() { return viewShift; }, set viewShift(v) { viewShift = v; },
    get viewZoom() { return viewZoom; }, set viewZoom(v) { viewZoom = v; },
    get visData() { return visData; }, set visData(v) { visData = v; },
    get visDigests() { return visDigests; },
    get visH() { return visH; }, set visH(v) { visH = v; },
    get visSlotCount() { return visSlotCount; }, set visSlotCount(v) { visSlotCount = v; },
    get visSlotRegistry() { return visSlotRegistry; },
    get visStamp() { return visStamp; }, set visStamp(v) { visStamp = v; },
    get visStateStamp() { return visStateStamp; }, set visStateStamp(v) { visStateStamp = v; },
    get visStateUploads() { return visStateUploads; }, set visStateUploads(v) { visStateUploads = v; },
    get visTex() { return visTex; }, set visTex(v) { visTex = v; },
    get visW() { return visW; }, set visW(v) { visW = v; },
    get voTickActive() { return voTickActive; },
    get zFbo() { return zFbo; }, set zFbo(v) { zFbo = v; },
    get zRb() { return zRb; }, set zRb(v) { zRb = v; },
    get zTex() { return zTex; }, set zTex(v) { zTex = v; },
};
const _PROGS = window.py2dmolPaintGLProgs(_H);
Object.assign(_H, _PROGS);
const {
    getP3AttrLocs,
    bindPackedFillVAO,
    getPInkAttrLocs,
    bindPackedInkVAO,
    getPDrawULocs,
    getPInkULocs,
    getPTubeULocs,
    setRotMat3,
    uLoc,
    getCommonULocs,
    uCacheOf,
    setU1f,
    setU1i,
    setU2f,
    setU3f,
    setU4f,
    aLoc,
    getOrCreateVAO,
    trackGL,
    dropGLBuf,
    dropGLTex,
    isLiveGL,
    incRef,
    decRef,
    adjustMeshEntryRefs,
    adjustTubeEntryRefs,
    isCachedHandle,
    isCachedTubeHandle,
    freeTubeGL,
    meshCacheSet,
    meshCacheDelete,
    meshCacheClear,
    tubeCacheSet,
    tubeCacheDelete,
    tubeCacheClear,
    clearTubeCache,
    countLiveOwnersFast,
    effectiveMeshCacheMaxEntries,
    freeMeshGL,
    releaseUnsharedLiveGL,
    clearCacheEntries,
    clearMeshCache,
    meshCacheStats,
    setMeshCacheConfig,
    setKeepMeshArrays,
    noteGroupFramePresented,
    isMotionCoarse,
    maxGLBackingDim,
    bucketDim,
    growCanvasBucket,
    setActiveViewport,
    pruneGpuFences,
    markGpuFrameEnd,
    clearGpuFences,
    detectSoftwareGL,
    linkProgs,
    clearDeferredProgRef,
    flushDeferredProgChecks,
    ensureLegacyProg,
    ensureCartoonProgs,
    ensureStationProg,
    buildTubeFS,
    ensureTubeProg,
    ensureOccProgs,
    ensureCopyProg,
    prewarmAppProgs,
    initGL,
    paintGPU,
} = _PROGS;
const _SCENE = window.py2dmolPaintGLScene(_H);
Object.assign(_H, _SCENE);
const {
    unproject,
    rotateView,
    setViewYawPitch,
    setFocalLength,
    focalLength,
    orthoAmount,
    viewVecAt,
    noteDragVelocity,
    stopInertia,
    inertiaStep,
    startInertia,
    ensurePaperTexture,
    bindPaper,
    makeDefaultVisData,
    visHasPartialFade,
    canUseCleanCartoon,
    initVisTexStorageFor,
    ensureDefaultSolidVisTex,
    ensureVisTexture,
    ensureWritableStandaloneVis,
    setResidueVisible,
    setResidueOpacity,
    setResidueCover,
    setAllResiduesVisible,
    setAllResiduesOpacity,
    setAllResiduesCover,
    getOrAllocRendererVisSlot,
    writeRendererVisSlot,
    applyResidueOpacity,
    uploadStateUniforms,
    setPalette,
    setVisible,
    modelCenterInto,
    modelCenterOf,
    setViewTransform,
    setClipSlab,
    setClipPlanes,
    uploadClip,
    setZoom,
    setZoomExact,
    zoomBy,
    _ribbonHdrHash,
    ribbonHashOf,
    linesKeyOf,
    faceGroup,
} = _SCENE;
const _DRAW = window.py2dmolPaintGLDraw(_H);
Object.assign(_H, _DRAW);
const {
    makeResident,
    patchPalette,
    _appendPartEdgeSrc,
    installParts,
    canBuildCentroidHull,
    invalidateShadeRange,
    buildCentroidHull,
    shadeRange,
    invalidateFbo,
    runOcclusion,
    shadowUniforms,
    mirrorUniforms,
    drawResident,
    drawInk,
} = _DRAW;
const _CACHE = window.py2dmolPaintGLCache(_H);
Object.assign(_H, _CACHE);
const {
    ref,
    _numOr,
    fillParamsInto,
    paramsFromRenderer,
    _mixContact,
    _mixContactStr,
    _hashContactVal,
    contactKeyOf,
    pluginKeyOf,
    sharedGeometryKey,
    coordsProbe,
    signatureOf,
    captureFrom,
    captureMesh,
    restoreMeshGL,
    activateMesh,
    collectLiveOwners,
    evictMeshCache,
    keepMesh,
    restoreMesh,
    releaseOwner,
    invalidateOwner,
    invalidate,
    viewSpanOf,
    _layerZPadFn,
    _fillLayerPassInput,
    spanFit,
    captureAppProjection,
    projectPositions,
    projectPending,
    bufferFits,
    wakeTrackedViewers,
    createAppCanvas,
    prewarmVO,
    prewarmGL,
    _appPrewarmOpts,
    ensureAppCanvasAndGL,
    checkDeferredSoftwareGL,
    makePalSourceFn,
    hasActivePlugin,
    fastMatchGpuSnap,
    recordGpuSnap,
    syncActiveOwnerBindings,
    renderApp,
    setKeyOf,
    colourKeyOf,
} = _CACHE;
const _DIRECT = window.py2dmolPaintGLDirect({
    setActiveViewport,
    growCanvasBucket,
    noteGroupFramePresented,
    APP_SHRINK_FRAMES,
    get gl() { return gl; }, set gl(v) { gl = v; },
    get appCv() { return appCv; }, set appCv(v) { appCv = v; },
    get softwareGL() { return softwareGL; }, set softwareGL(v) { softwareGL = v; },
    get activeW() { return activeW; }, set activeW(v) { activeW = v; },
    get activeH() { return activeH; }, set activeH(v) { activeH = v; },
    get activeVX() { return activeVX; }, set activeVX(v) { activeVX = v; },
    get activeVY() { return activeVY; }, set activeVY(v) { activeVY = v; },
    get activeScX() { return activeScX; }, set activeScX(v) { activeScX = v; },
    get activeScY() { return activeScY; }, set activeScY(v) { activeScY = v; },
    get activeScW() { return activeScW; }, set activeScW(v) { activeScW = v; },
    get activeScH() { return activeScH; }, set activeScH(v) { activeScH = v; },
    get activeClip() { return activeClip; }, set activeClip(v) { activeClip = v; },
    get pendingExportRestore() { return pendingExportRestore; }, set pendingExportRestore(v) { pendingExportRestore = v; },
    get appResizes() { return appResizes; }, set appResizes(v) { appResizes = v; },
    get appShrinkFrames() { return appShrinkFrames; }, set appShrinkFrames(v) { appShrinkFrames = v; },
    get appShrinkMaxW() { return appShrinkMaxW; }, set appShrinkMaxW(v) { appShrinkMaxW = v; },
    get appShrinkMaxH() { return appShrinkMaxH; }, set appShrinkMaxH(v) { appShrinkMaxH = v; },
    get plainBlits() { return plainBlits; }, set plainBlits(v) { plainBlits = v; },
    get singlePresents() { return singlePresents; }, set singlePresents(v) { singlePresents = v; },
    get scratchBlits() { return scratchBlits; }, set scratchBlits(v) { scratchBlits = v; },
    get groupPresents() { return groupPresents; }, set groupPresents(v) { groupPresents = v; },
    get voTickActive() { return voTickActive; }, set voTickActive(v) { voTickActive = v; },
    get liveOwnersCached() { return liveOwnersCached; }, set liveOwnersCached(v) { liveOwnersCached = v; },
    get liveOwnersVoSize() { return liveOwnersVoSize; }, set liveOwnersVoSize(v) { liveOwnersVoSize = v; },
});
const {
    scheduleDirectSync, detachDirectObservers, attachDirectObservers,
    releaseDirectGroup, setDirectGroup, joinDirectGroup, leaveDirectGroup,
    canUseDirectGroup, measureDirectGroup, syncDirectGroupCss,
    releaseViewportOverlay, leaveViewportOverlay, activateViewportOverlay,
    canUseViewportOverlay, measureViewportOverlay, prepareViewportOverlayTarget,
    prepareRenderTarget, syncDirectGroupSurface, presentViewportOverlay,
    presentDirectGroup, restoreExportTarget, finishRenderTarget, setDirectPresent, releaseDirect,
    noteDirectHandoff, trackRenderOwner, canPresent, presentApp, placeLayer,
    syncDirect, holdDirect, hideDirect, keepOwnerFrame, screenFrame,
    directPresent, blitApp,
} = _DIRECT;

/* ------------------------------------------------- a context that draws nothing
 * The capture runs the real renderer for its primitives, not for a picture, so
 * it is handed a sink. Every 2D call is a no-op and the few that must return
 * something return the least it will accept.
 */
function nullCtx(w, h) {
    const noop = () => {};
    return new Proxy({}, { get: (t, k) => {
        if (k === 'canvas') return { width: w, height: h };
        if (k === 'getSerializedSvg') return undefined;   // or it takes the SVG path
        if (k === 'measureText') return () => ({ width: 10 });
        if (k === 'createLinearGradient' || k === 'createRadialGradient') {
            return () => ({ addColorStop: noop });
        }
        if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        return noop;
    }, set: () => true });
}

/* ------------------------------------------------------------ module state
 * Everything the camera needs is module state with a setter rather than a
 * parameter on every call, because the port reads it in a dozen places and
 * threading it through each would have made the extraction from the harness a
 * rewrite instead of a move. The two consumers push their view in and the
 * module never asks where it came from.
 */
function setStdDev(v) { sceneStdDev = v; }
function setCapturing(on) { capturing = !!on; }
function getResident() { return resident; }
function clearResident() { resident = null; activeCacheEntry = null; }
function hasGL() { return !!gl; }
function clearGL() {
    for (let i = 0; i < resetCallbacks.length; i++) {
        try { resetCallbacks[i](gl); } catch (_) {}
    }
    glEpoch++;
    layerTargetFbo = null;
    liveGLHandles.clear();
    visSlotCount = 0;
    defaultSolidVisTex = null; defaultSolidVisData = null;
    standaloneVisTex = null; standaloneVisW = 0; standaloneVisH = 0; standaloneVisData = null;
    _deferVisAllocToApply = false;
    visTex = null; visW = 0; visH = 0; visData = null;
    bufVaoMap.clear();
    clearGpuFences();
    voTickActive = false; liveOwnersCached = -1;
    gl = null; paperTex = null; boundPaperTex = null; spareMesh = null; activeCacheEntry = null; meshCacheClear();
    zFbo = null; zTex = null; zRb = null; aoFbo = null; aoTex = null; aoFbo2 = null; aoTex2 = null; cTex = null; gFbo = null;
    residentStations = null;
    prog = null; prog3 = null; prog3Clean = null; cleanProgsFailed = false; progStations = null; progInk = null; progInkClean = null; progTube = null; progAO = null; aoLocs = null; progBlur = null; progCopy = null;
    deferredProgChecks = [];
    stationLinkError = null; stationProgAttempted = false; occExtChecked = false; occOk = false;
    spareTube = null; activeTubeEntry = null; tubeCacheClear(); tubeLive = null; tubeSig = null; tubeOwner = null; tubeCount = 0;
    lastFillBytes = 0; lastEdgeBytes = 0; appOwner = null; appPalSig = ''; appResized = false; visStamp = ''; visStateStamp = '';
    _DIRECT.setOwnerHandoffTimes([]); _DIRECT.setDirectSuppressUntil(0); _DIRECT.setLastRenderOwner(null); _DIRECT.setDirectRadius('');
    occTexW = 0; occTexH = 0; activeVX = 0; activeVY = 0; activeW = 0; activeH = 0; maxBackingCache = 0;
    appShrinkFrames = 0; appShrinkMaxW = 0; appShrinkMaxH = 0;
    occShrinkFrames = 0; occShrinkMaxW = 0; occShrinkMaxH = 0;
    pendingExportRestore = null;
    activeClip = false;
    _DIRECT.setActiveDirectGroup(null); _DIRECT.setDirectGroupShown(false); _DIRECT.getDirectGroupDrew().clear();
    for (const g of _DIRECT.getDirectGroups().values()) {
        g.geomDirty = true; g.needsClear = true; g._lastAppCss = '';
        g._lastAppW = 0; g._lastAppH = 0; g._lastDprX = 0; g._lastDprY = 0;
    }
    releaseDirect();
    releaseViewportOverlay();
    _DIRECT.getVoKnownViewers().clear();
}
function getShow() { return { ribbon: showRibbon, sticks: showSticks }; }
function isCapturing() { return capturing; }
function setRot(m) { viewRot = m; }
function getZoom() { return viewZoom; }
function getEdgeCount() { return edgeCount; }
// IS WEBGL2 THERE AT ALL? Asked once and remembered - and the probe context is
// handed back immediately. A browser keeps only a dozen or so live WebGL
// contexts and drops the oldest when it runs out, so a probe that leaks one per
// call eventually costs a real renderer its context: the symptom was the GPU
// checkbox quietly disappearing from the panel after a few reloads.
let availCache = null;
function available() {
    if (availCache !== null) return availCache;
    if (typeof document === 'undefined' || typeof window === 'undefined') {
        availCache = false; return false;
    }
    availCache = (typeof window.WebGL2RenderingContext === 'function');
    return availCache;
}

const _DEBUG = window.py2dmolPaintGLDebug({
    EDGE_WORDS, FILL_WORDS, STATION_ROW, _unpackEdgeRows, _unpackFillRows, _DBG,
    get gl() { return gl; },
    get residentStations() { return residentStations; },
    get resident() { return resident; },
    get residentEdges() { return residentEdges; },
    get buf3() { return buf3; },
    get bufInk() { return bufInk; },
    get edgeCount() { return edgeCount; },
    get palTex() { return palTex; }, get palW() { return palW; }, get palH() { return palH; },
    get visTex() { return visTex; }, get visW() { return visW; }, get visH() { return visH; },
    get viewScaleMul() { return viewScaleMul; },
});
const { setTimerOn, tmStart, tmEnd, tmCollect } = _DEBUG;
const _STATIONS = window.py2dmolPaintGLStations({
    FILL_BYTES, FILL_I16S, FILL_WORDS,
    EDGE_BYTES, EDGE_I16S, EDGE_WORDS, _q15,
    facesOf, buildMeshPart,
    CORNER_DK,
    CORNER_SG,
    CORNER_SURFS,
    CORNER_SW,
    ED_FLOATS,
    ED_SRC,
    FILL_STRIDE,
    RICH_CREASE_M,
    STATION_ROW,
    _DBG,
    captureFrom,
    dropGLBuf,
    dropGLTex,
    ensureStationProg,
    faceGroup,
    invalidateShadeRange,
    len3,
    modelCenterOf,
    shadowUniforms,
    stationScratch,
    viewSpanOf,
    get activeCacheEntry() { return activeCacheEntry; }, set activeCacheEntry(v) { activeCacheEntry = v; },
    get allRowHead() { return allRowHead; }, set allRowHead(v) { allRowHead = v; },
    get allRowNext() { return allRowNext; }, set allRowNext(v) { allRowNext = v; },
    get appColors() { return appColors; },
    get buf3() { return buf3; },
    get bufInk() { return bufInk; },
    get currentCapCentre() { return currentCapCentre; }, set currentCapCentre(v) { currentCapCentre = v; },
    get currentModelCenter() { return currentModelCenter; }, set currentModelCenter(v) { currentModelCenter = v; },
    get defaultParams() { return defaultParams; },
    get edgeNormalOk() { return edgeNormalOk; }, set edgeNormalOk(v) { edgeNormalOk = v; },
    get edgeNormals() { return edgeNormals; }, set edgeNormals(v) { edgeNormals = v; },
    get edgeRichPreset() { return edgeRichPreset; },
    get gl() { return gl; },
    get heldCapture() { return heldCapture; }, set heldCapture(v) { heldCapture = v; },
    get lastEdgeRefresh() { return lastEdgeRefresh; }, set lastEdgeRefresh(v) { lastEdgeRefresh = v; },
    get lastMeshMissing() { return lastMeshMissing; }, set lastMeshMissing(v) { lastMeshMissing = v; },
    get lastStationUpdate() { return lastStationUpdate; }, set lastStationUpdate(v) { lastStationUpdate = v; },
    get lastStickRefresh() { return lastStickRefresh; }, set lastStickRefresh(v) { lastStickRefresh = v; },
    get oneSided() { return oneSided; }, set oneSided(v) { oneSided = v; },
    get oneSidedAt() { return oneSidedAt; }, set oneSidedAt(v) { oneSidedAt = v; },
    get resident() { return resident; },
    get residentEdges() { return residentEdges; },
    get residentHasContacts() { return residentHasContacts; }, set residentHasContacts(v) { residentHasContacts = v; },
    get residentPartSpans() { return residentPartSpans; },
    get residentStationedSide() { return residentStationedSide; },
    get residentStations() { return residentStations; }, set residentStations(v) { residentStations = v; },
    get stationDraw() { return stationDraw; }, set stationDraw(v) { stationDraw = v; },
    get stationFillFaces() { return stationFillFaces; },
    get stationRefusal() { return stationRefusal; }, set stationRefusal(v) { stationRefusal = v; },
});
const {
    STICK_AXIS_OFF,
    activateStations,
    clearResidentStations,
    edgeTopology,
    installStations,
    makeResidentStations,
    refreshSticksFrom,
    setStationDraw,
    stationBoundsInto,
    stationMeshFrom,
    stationMeshNow,
    stationMeshOf,
    stationSplicePlan,
    stationsMatch,
    stationsSnapshot,
    stickFaceNormalInto,
    updateStations,
} = _STATIONS;
const _TUBE = window.py2dmolPaintGLTube({
    prepareRenderTarget, syncDirectGroupSurface, restoreExportTarget,
    finishRenderTarget, releaseViewportOverlay, releaseDirect,
    AO_GAIN,
    APP_SHRINK_FRAMES,
    CAP_Z,
    GPU_RENDERER_FAIL_LIMIT,
    MESH_KEEP_MAX_BYTES,
    SKIRT_Z,
    TUBE_AO_DENSITY,
    _DBG,
    _drawTubeOptsScratch,
    _fillLayerPassInput,
    _layerPassInput,
    _layerZPadFn,
    aLoc,
    applyResidueOpacity,
    bucketDim,
    bufferFits,
    cachedTubeRefs,
    checkDeferredSoftwareGL,
    clearGL,
    clearToPaper,
    clipPlanesMeta,
    collectLiveOwners,
    colourKeyOf,
    currentRot,
    decRef,
    dropGLBuf,
    effectiveMeshCacheMaxEntries,
    ensureAppCanvasAndGL,
    ensureOccProgs,
    ensureTubeProg,
    focalLength,
    freeTubeGL,
    getOrCreateVAO,
    getPTubeULocs,
    hasActivePlugin,
    incRef,
    invalidateFbo,
    isCachedTubeHandle,
    isLiveGL,
    isMotionCoarse,
    isPersp,
    maxGLBackingDim,
    objIdOf,
    rendererFailCount,
    runOcclusion,
    setActiveViewport,
    setClearAlpha,
    setClipPlanes,
    setClipSlab,
    setFocalLength,
    setOrtho,
    setPaper,
    setPixelRatio,
    setResidueMap,
    setRot,
    setRotMat3,
    sharedGeometryKey,
    tmCollect,
    tmEnd,
    tmStart,
    trackGL,
    tubeCache,
    tubeCacheClear,
    tubeCacheDelete,
    tubeCacheSet,
    uLoc,
    uploadClip,
    uploadStateUniforms,
    viewSpanOf,
    get PAPER() { return PAPER; },
    get _layerZPadCentre() { return _layerZPadCentre; }, set _layerZPadCentre(v) { _layerZPadCentre = v; },
    get _layerZPadLayers() { return _layerZPadLayers; }, set _layerZPadLayers(v) { _layerZPadLayers = v; },
    get _layerZPadRenderer() { return _layerZPadRenderer; }, set _layerZPadRenderer(v) { _layerZPadRenderer = v; },
    get activeCacheEntry() { return activeCacheEntry; }, set activeCacheEntry(v) { activeCacheEntry = v; },
    get activeClip() { return activeClip; }, set activeClip(v) { activeClip = v; },
    get activeH() { return activeH; },
    get activeTubeEntry() { return activeTubeEntry; }, set activeTubeEntry(v) { activeTubeEntry = v; },
    get activeVX() { return activeVX; },
    get activeVY() { return activeVY; },
    get activeW() { return activeW; },
    get activeZRange() { return activeZRange; }, set activeZRange(v) { activeZRange = v; },
    get aoFbo() { return aoFbo; }, set aoFbo(v) { aoFbo = v; },
    get aoFbo2() { return aoFbo2; }, set aoFbo2(v) { aoFbo2 = v; },
    get aoPasses() { return aoPasses; }, set aoPasses(v) { aoPasses = v; },
    get aoSkipsMotion() { return aoSkipsMotion; }, set aoSkipsMotion(v) { aoSkipsMotion = v; },
    get aoTex() { return aoTex; }, set aoTex(v) { aoTex = v; },
    get aoTex2() { return aoTex2; }, set aoTex2(v) { aoTex2 = v; },
    get appCv() { return appCv; }, set appCv(v) { appCv = v; },
    get availCache() { return availCache; }, set availCache(v) { availCache = v; },
    get bufTube() { return bufTube; }, set bufTube(v) { bufTube = v; },
    get cTex() { return cTex; }, set cTex(v) { cTex = v; },
    get clearAlpha() { return clearAlpha; },
    get clipFade() { return clipFade; },
    get clipFar() { return clipFar; },
    get clipNear() { return clipNear; },
    get composeKeepFrame() { return composeKeepFrame; }, set composeKeepFrame(v) { composeKeepFrame = v; },
    get composeZ() { return composeZ; }, set composeZ(v) { composeZ = v; },
    get gFbo() { return gFbo; }, set gFbo(v) { gFbo = v; },
    get gl() { return gl; },
    get layerTargetFbo() { return layerTargetFbo; }, set layerTargetFbo(v) { layerTargetFbo = v; },
    get meshCacheMaxBytes() { return meshCacheMaxBytes; },
    get meshCacheMaxEntries() { return meshCacheMaxEntries; },
    get occAllocs() { return occAllocs; }, set occAllocs(v) { occAllocs = v; },
    get occExtChecked() { return occExtChecked; }, set occExtChecked(v) { occExtChecked = v; },
    get occH() { return occH; }, set occH(v) { occH = v; },
    get occOk() { return occOk; }, set occOk(v) { occOk = v; },
    get occShrinkFrames() { return occShrinkFrames; }, set occShrinkFrames(v) { occShrinkFrames = v; },
    get occShrinkMaxH() { return occShrinkMaxH; }, set occShrinkMaxH(v) { occShrinkMaxH = v; },
    get occShrinkMaxW() { return occShrinkMaxW; }, set occShrinkMaxW(v) { occShrinkMaxW = v; },
    get occTexH() { return occTexH; }, set occTexH(v) { occTexH = v; },
    get occTexW() { return occTexW; }, set occTexW(v) { occTexW = v; },
    get occW() { return occW; }, set occW(v) { occW = v; },
    get progCopy() { return progCopy; },
    get progTube() { return progTube; },
    get quadIdx() { return quadIdx; },
    get resMap() { return resMap; },
    get spareTube() { return spareTube; }, set spareTube(v) { spareTube = v; },
    get timerOn() { return _DEBUG.timerOn; }, set timerOn(v) { _DEBUG.timerOn = v; },
    get tubeCacheBytesTotal() { return tubeCacheBytesTotal; },
    get tubeCentre() { return tubeCentre; }, set tubeCentre(v) { tubeCentre = v; },
    get tubeClaim() { return tubeClaim; }, set tubeClaim(v) { tubeClaim = v; },
    get tubeCount() { return tubeCount; }, set tubeCount(v) { tubeCount = v; },
    get tubeData() { return tubeData; }, set tubeData(v) { tubeData = v; },
    get tubeDensity() { return tubeDensity; }, set tubeDensity(v) { tubeDensity = v; },
    get tubeLive() { return tubeLive; }, set tubeLive(v) { tubeLive = v; },
    get tubeOwner() { return tubeOwner; }, set tubeOwner(v) { tubeOwner = v; },
    get tubeRange() { return tubeRange; }, set tubeRange(v) { tubeRange = v; },
    get tubeSig() { return tubeSig; }, set tubeSig(v) { tubeSig = v; },
    get tubeTouch() { return tubeTouch; }, set tubeTouch(v) { tubeTouch = v; },
    get visData() { return visData; },
    get visTex() { return visTex; },
    get visW() { return visW; },
    get zFbo() { return zFbo; }, set zFbo(v) { zFbo = v; },
    get zRb() { return zRb; }, set zRb(v) { zRb = v; },
    get zTex() { return zTex; }, set zTex(v) { zTex = v; },
});
const {
    ensureOcc,
    evictTubeCache,
    renderTubeApp,
} = _TUBE;

window.py2dmolCartoonGPU = {
    // the app's entry, and the two calls that go with it
    // a build marker, so "is the browser running what I just wrote" is one
    // question with one answer rather than a guess
    build: 'plate-plain-2',
    // WHETHER THE STATION SHADER IS USABLE ON THIS DRIVER, and why not when it
    // is not. Nothing draws with it yet; this is what the gate reads.
    stationProgram: () => { if (gl) ensureStationProg(); return { linked: !!progStations, error: stationLinkError }; },
    stationMeshOf, stationMeshNow, makeResidentStations,
    installStations, updateStations,
    clearResidentStations, setStationDraw,
    stationRefusal: () => stationRefusal,
    edgeRefresh: () => lastEdgeRefresh,
    stickRefresh: () => lastStickRefresh,
    stationUpdate: () => lastStationUpdate,
    // 🔴 WHETHER THERE IS A KEY TO COMPARE AGAINST AT ALL. The fast path needs
    // topoSig === appTopoSig, and a NULL appTopoSig fails that comparison
    // silently - it is not a mismatch, so the "which term moved" diagnostic
    // does not fire either, and a probe sees a rebuild with no reason attached.
    // That cost a session's worth of guessing on a nucleic structure.
    topoSignature: () => appTopoSig,
    // WHY THE LAST FRAME REBUILT, in one string, surviving that rebuild.
    stationDecline: () => stationDecline,
    meshMissing: () => lastMeshMissing,
    // HOW THE MESH IS DIVIDED, which is what decides whether the tail can be
    // refreshed: part 0 must be exactly what the station table describes.
    partSpans: () => (residentPartSpans || []).map((p) => p.count),
    // ...and what the MESH holds, which is the other half of the question: the
    // table covers a prefix, so count against residentCount is the size of the
    // tail that is NOT described by stations.
    residentCount: () => (resident ? resident.count : 0),
    // WHAT A SPLICE WOULD HAVE LOOKED LIKE ON THE LAST FRAME THAT DECLINED.
    // Null when the two tables were identical or could not be decomposed. The
    // mesh itself cannot be exported: stationMeshOf hands back SUBARRAYS of a
    // shared scratch, so it describes the next frame by the time anyone reads
    // it. The plan is a handful of numbers and does not move.
    stationSplice: () => _STATIONS.lastSplicePlan,
    stationsResident: () => (residentStations ? {
        count: residentStations.count,
        stations: residentStations.stationCount,
        pieces: residentStations.pieceCount,
        bytes: residentStations.bytes,
        // 🔴 WHETHER THE CARD STILL HAS THE OBJECTS THIS TABLE NAMES. A table is
        // CPU arrays plus three GL handles, and every comparison on the fast path
        // reads the arrays - so a table whose buffer or textures were deleted
        // agrees with everything and draws through objects that no longer exist.
        // WebGL does not throw on that; it no-ops the write and draws garbage.
        live: !!(gl && residentStations.buf && gl.isBuffer(residentStations.buf)
            && gl.isTexture(residentStations.stationTex)
            && gl.isTexture(residentStations.pieceTex)),
        stale: !!residentStations.stale,
    } : null),
    // WHAT THE CARD IS ACTUALLY HOLDING, for a probe that needs to know which
    // half of the fast path is stale. The station textures carry this frame's
    // GEOMETRY and are rewritten per frame; the rows carry the flags and the
    // colour and are written once per BUILD. A frame that draws differently
    // from a rebuild of itself is one or the other, and they want different
    // repairs - see tests/outline_sync.py. Copies, because both are reused.
    // WHAT THE CARD ACTUALLY HOLDS, read back rather than inferred. Every
    // comparison in tests/outline_sync.py so far has been of what was UPLOADED;
    // this is the texture itself, through a framebuffer. Only a probe calls it
    // - a readPixels is a full pipeline stall.
    stationTexels: () => _DEBUG.stationTexels(),
    patchStationLane: (lane, values) => _DEBUG.patchStationLane(lane, values),
    instanceDump: (i) => _DEBUG.instanceDump(i),
    stationLane: (lane) => _DEBUG.stationLane(lane),
    glCanvas: () => appCv,
    // THE TEXTURE HANDLES BY NAME, so a probe can say WHICH texture is bound
    // to a unit rather than that some object is. Two arms binding different
    // textures to one unit set the same sampler uniform, so a uniform diff
    // cannot see it - and the first version of the GL recorder filtered
    // bindTexture out of the comparison entirely.
    // ...and the BUFFER handles, for the same reason. A log that prints an
    // object id cannot tell "the station rows" from "a buffer left bound by
    // something else", and the two arms allocate different objects, so ids
    // alone always differ and always look like noise.
    // A CLAMP ON THE INSTANCE COUNT, for a probe that needs to find WHICH
    // instance draws a given patch of pixels. Bisecting on it turns "these
    // thirty pixels differ" into "instance 4,213 differs", which is a face,
    // a station and a row that can be printed side by side.
    setInstanceLimit: (n) => { instanceLimit = (typeof n === 'number') ? n : -1; },
    bufferIds: () => ({
        stationRows: residentStations ? residentStations.buf : null,
        fill: buf3, ink: bufInk,
    }),
    textureIds: () => ({
        station: residentStations ? residentStations.stationTex : null,
        piece: residentStations ? residentStations.pieceTex : null,
        palette: palTex, vis: visTex,
    }),
    stationDump: () => _DEBUG.stationDump(),
    render: renderApp, renderTube: renderTubeApp, blit: blitApp,
    // the GL canvas on the page under the app's, instead of copied into it
    setDirectPresent, directPresent, screenFrame, holdDirect, syncDirect,
    isConstrained: () => softwareGL,
    gpuInFlight: pruneGpuFences,
    markGpuFrameEnd,
    invalidate, invalidateOwner, setMeshCacheConfig, meshCacheStats, releaseOwner, paramsFromRenderer,
    occStats: () => {
        let groupPanes = 0;
        for (const g of _DIRECT.getDirectGroups().values()) groupPanes += g.viewers.size;
        return {
            occAllocs, appResizes, aoPasses, aoSkipsMotion, visStateUploads,
            visSlots: visSlotCount,
            projectCalls, projectMarkCalls,
            groupPresents, groupFrames, groupPanes,
            viewportOverlayPresents: _DIRECT.getViewportOverlayPresents(), voPanes: _DIRECT.getVoViewers().size, voSkippedOffscreen: _DIRECT.getVoSkippedOffscreen(), scratchBlits, singlePresents, plainBlits,
            occW, occH, occTexW, occTexH,
            appW: appCv ? appCv.width : 0, appH: appCv ? appCv.height : 0,
            groupShown: _DIRECT.getDirectGroupShown(), viewportOverlayShown: _DIRECT.getViewportOverlayShown(),
        };
    },
    setDirectGroup, joinDirectGroup, leaveDirectGroup, releaseDirectGroup,
    projectPositions, projectPending,
    available, prewarmVO, prewarmGL, initGL, hasGL, clearGL, maxBackingDim: maxGLBackingDim, setZoomExact,
    setResidueMap, setSize, setPaletteSource, setDefaultParams, setOrtho,
    setPixelRatio, setFocalLength, setPaper, recolour,
    facesOf, makeResident, drawResident, drawInk, nullCtx,
    getResident, clearResident, getEdgeCount,
    getResidentEdges: () => residentEdges,
    setPalette, setResidueVisible, setAllResiduesVisible,
    setResidueOpacity, setAllResiduesOpacity, setVisible, getShow,
    setStdDev, setCapturing, isCapturing, currentZoom, setZoom, zoomBy, getZoom,
    rotateView, setViewYawPitch, currentRot, setRot,
    focalLength, orthoAmount, isPersp, viewVecAt, unproject,
    noteDragVelocity, stopInertia, inertiaStep, startInertia,
    // The measurement harness reaches in for the pieces that only make sense
    // beside it - the CPU painter it compares against, the matrix helpers its
    // fixtures are built with. Not part of the contract with the app.
    _layersBridge: {
        getGL: () => gl,
        getCanvas: () => appCv,
        getViewport: () => ({ x: activeVX, y: activeVY, w: activeW, h: activeH }),
        getActiveZRange: () => activeZRange,
        getPixelRatio: () => pixelRatio,
        getEpoch: () => glEpoch,
        getPaper: () => PAPER,
        getClearAlpha: () => clearAlpha,
        getCopyProg: () => ensureCopyProg(),
        getClip: () => ({ near: clipNear, far: clipFar, fade: clipFade }),
        setClipPlanes,
        getClipPlanes: () => clipPlanesMeta,
        CLIP_GLSL,
        GRAIN_GLSL,
        VSQUAD,
        FSCOPY,
        uLoc,
        aLoc,
        trackGL,
        dropGLBuf,
        dropGLTex,
        setActiveViewport,
        linkProgs,
        uploadClip,
        captureAppProjection,
        bufferFits,
        maxBackingDim: maxGLBackingDim,
        viewSpanOf,
        spanFit,
        clearToPaper,
        ensureAppCanvasAndGL,
        prepareRenderTarget,
        checkDeferredSoftwareGL,
        syncDirectGroupSurface,
        finishRenderTarget,
        setRot,
        setOrtho,
        setZoomExact,
        setPixelRatio,
        setClearAlpha,
        setFocalLength,
        setClipSlab,
        setPaper,
        currentRot,
        isPersp,
        focalLength,
        isSoftwareGL: () => softwareGL,
        onResetGL: (fn) => { if (typeof fn === 'function') resetCallbacks.push(fn); },
    },
    __internals: {
        PAPER, toneOf, residueOf, paintCPU, paintGPU, bucketDim,
        matT, matMul, dotv, apply, rotYawPitch,
        rotationMatrixX: glRotX, rotationMatrixY: glRotY,
    },
};
})();