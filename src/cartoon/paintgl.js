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
// ...AND THE SIZE CAP IS WHAT DECIDES IT, NOT THE OBJECT COUNT.
//
// This used to read "buys nothing at all for a viewer with one object in it,
// which has no eye to switch", and was switched on only past two objects. The
// eye is not the only thing that comes back to a picture already built: side
// chains, the backbone, bases, contacts, arrows, detail - every one of those
// alternates, and every alternation is a signature this slot already holds.
// Measured on 1UBQ, one object, seven toggles:
//
//     as shipped   1 1 1 1 1 1 1     seven rebuilds
//     kept         1 0 0 0 1 0 0     two
//
// The memory argument was real and is handled by MESH_KEEP_MAX_BYTES on its
// own: `hold` below refuses anything over 16 MB, captureMesh returns null
// without lastFill, so a ribosome's 45-67 MB was never held whatever this flag
// said. The object count was a second gate on the same risk that also cost the
// commonest page there is - one structure in a notebook cell - a full rebuild
// on every toggle.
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
function getP3AttrLocs(p) {
    let locs = p3ALocCache.get(p);
    if (!locs) {
        locs = new Int32Array(P3_ATTR_NAMES.length);
        for (let i = 0; i < P3_ATTR_NAMES.length; i++) locs[i] = aLoc(p, P3_ATTR_NAMES[i]);
        p3ALocCache.set(p, locs);
    }
    return locs;
}
function bindPackedFillVAO(p, baseOffBytes) {
    const locs = getP3AttrLocs(p);
    for (let i = 0; i < 4; i++) {
        const l = locs[i];
        if (l < 0) continue;
        gl.enableVertexAttribArray(l);
        gl.vertexAttribPointer(l, 3, gl.FLOAT, false, FILL_BYTES, baseOffBytes + P3_ATTR_OFFS[i]);
        gl.vertexAttribDivisor(l, 1);
    }
    for (let i = 4; i < 8; i++) {
        const l = locs[i];
        if (l < 0) continue;
        gl.enableVertexAttribArray(l);
        gl.vertexAttribPointer(l, 4, gl.SHORT, true, FILL_BYTES, baseOffBytes + P3_ATTR_OFFS[i]);
        gl.vertexAttribDivisor(l, 1);
    }
    for (let i = 8; i < 10; i++) {
        const l = locs[i];
        if (l < 0) continue;
        gl.enableVertexAttribArray(l);
        gl.vertexAttribPointer(l, 4, gl.UNSIGNED_BYTE, false, FILL_BYTES, baseOffBytes + P3_ATTR_OFFS[i]);
        gl.vertexAttribDivisor(l, 1);
    }
    const lId = locs[10];
    if (lId >= 0) {
        gl.enableVertexAttribArray(lId);
        gl.vertexAttribPointer(lId, 2, gl.FLOAT, false, FILL_BYTES, baseOffBytes + 88);
        gl.vertexAttribDivisor(lId, 1);
    }
}
const PINK_ATTR_NAMES = ['aP0', 'aP1', 'aN0In', 'aN1In', 'aEdgeIds', 'aEdgeColFlags', 'aEdgeW'];
function getPInkAttrLocs(p) {
    let locs = pInkALocCache.get(p);
    if (!locs) {
        locs = new Int32Array(PINK_ATTR_NAMES.length);
        for (let i = 0; i < PINK_ATTR_NAMES.length; i++) locs[i] = aLoc(p, PINK_ATTR_NAMES[i]);
        pInkALocCache.set(p, locs);
    }
    return locs;
}
function bindPackedInkVAO(p) {
    const locs = getPInkAttrLocs(p);
    if (locs[0] >= 0) { gl.enableVertexAttribArray(locs[0]); gl.vertexAttribPointer(locs[0], 3, gl.FLOAT, false, EDGE_BYTES, 0); gl.vertexAttribDivisor(locs[0], 1); }
    if (locs[1] >= 0) { gl.enableVertexAttribArray(locs[1]); gl.vertexAttribPointer(locs[1], 3, gl.FLOAT, false, EDGE_BYTES, 12); gl.vertexAttribDivisor(locs[1], 1); }
    if (locs[2] >= 0) { gl.enableVertexAttribArray(locs[2]); gl.vertexAttribPointer(locs[2], 4, gl.SHORT, true, EDGE_BYTES, 24); gl.vertexAttribDivisor(locs[2], 1); }
    if (locs[3] >= 0) { gl.enableVertexAttribArray(locs[3]); gl.vertexAttribPointer(locs[3], 4, gl.SHORT, true, EDGE_BYTES, 32); gl.vertexAttribDivisor(locs[3], 1); }
    if (locs[4] >= 0) { gl.enableVertexAttribArray(locs[4]); gl.vertexAttribPointer(locs[4], 2, gl.FLOAT, false, EDGE_BYTES, 40); gl.vertexAttribDivisor(locs[4], 1); }
    if (locs[5] >= 0) { gl.enableVertexAttribArray(locs[5]); gl.vertexAttribPointer(locs[5], 4, gl.UNSIGNED_BYTE, false, EDGE_BYTES, 48); gl.vertexAttribDivisor(locs[5], 1); }
    if (locs[6] >= 0) { gl.enableVertexAttribArray(locs[6]); gl.vertexAttribPointer(locs[6], 1, gl.FLOAT, false, EDGE_BYTES, 52); gl.vertexAttribDivisor(locs[6], 1); }
}
function getPDrawULocs(p) {
    let ul = pDrawULocCache.get(p);
    if (!ul) {
        ul = {
            uStations: uLoc(p, 'uStations'),
            uStationW: uLoc(p, 'uStationW'),
            uPieces: uLoc(p, 'uPieces'),
            uPieceW: uLoc(p, 'uPieceW'),
            uRot: uLoc(p, 'uRot'),
            uSize: uLoc(p, 'uSize'),
            uViewportOrg: uLoc(p, 'uViewportOrg'),
            uZRange: uLoc(p, 'uZRange'),
            uShift: uLoc(p, 'uShift'),
            uShadeRange: uLoc(p, 'uShadeRange'),
            uScale: uLoc(p, 'uScale'),
            uPersp: uLoc(p, 'uPersp'),
            uFL: uLoc(p, 'uFL'),
            uShowRibbon: uLoc(p, 'uShowRibbon'),
            uShowSticks: uLoc(p, 'uShowSticks'),
            uDiscInk: uLoc(p, 'uDiscInk'),
            uVis: uLoc(p, 'uVis'),
            uVisW: uLoc(p, 'uVisW'),
            uVisN: uLoc(p, 'uVisN'),
            uPal: uLoc(p, 'uPal'),
            uPalW: uLoc(p, 'uPalW'),
            uFlatCull: uLoc(p, 'uFlatCull'),
            uPaper: uLoc(p, 'uPaper'),
            uShadeAmt: uLoc(p, 'uShadeAmt'),
            uInnerShade: uLoc(p, 'uInnerShade'),
            uTintK0: uLoc(p, 'uTintK0'),
            uTintK1: uLoc(p, 'uTintK1'),
            uHiGain: uLoc(p, 'uHiGain'),
            uKnee: uLoc(p, 'uKnee'),
            uStickKnee: uLoc(p, 'uStickKnee'),
            uDepthFloor: uLoc(p, 'uDepthFloor'),
            uCel: uLoc(p, 'uCel'),
            uExact: uLoc(p, 'uExact'),
            uZOnly: uLoc(p, 'uZOnly'),
            uAOTex: uLoc(p, 'uAOTex'),
            uSizeF: uLoc(p, 'uSizeF'),
            uAOTexel: uLoc(p, 'uAOTexel'),
            uAOUVMax: uLoc(p, 'uAOUVMax'),
            uUseAO: uLoc(p, 'uUseAO'),
            uAOAmt: uLoc(p, 'uAOAmt'),
        };
        pDrawULocCache.set(p, ul);
    }
    return ul;
}
function getPInkULocs(p) {
    let ul = pDrawULocCache.get(p);
    if (!ul) {
        ul = {
            uRot: uLoc(p, 'uRot'),
            uSize: uLoc(p, 'uSize'),
            uViewportOrg: uLoc(p, 'uViewportOrg'),
            uZRange: uLoc(p, 'uZRange'),
            uShift: uLoc(p, 'uShift'),
            uShadeRange: uLoc(p, 'uShadeRange'),
            uScale: uLoc(p, 'uScale'),
            uVis: uLoc(p, 'uVis'),
            uVisW: uLoc(p, 'uVisW'),
            uVisN: uLoc(p, 'uVisN'),
            uPersp: uLoc(p, 'uPersp'),
            uFL: uLoc(p, 'uFL'),
            uShowRibbon: uLoc(p, 'uShowRibbon'),
            uShowSticks: uLoc(p, 'uShowSticks'),
            uWidth: uLoc(p, 'uWidth'),
            uBias: uLoc(p, 'uBias'),
            uInkTint: uLoc(p, 'uInkTint'),
            uHandoff: uLoc(p, 'uHandoff'),
            uBiasMax: uLoc(p, 'uBiasMax'),
            uInkBase: uLoc(p, 'uInkBase'),
            uInkFloor: uLoc(p, 'uInkFloor'),
            uPaperInk: uLoc(p, 'uPaperInk'),
            uPal: uLoc(p, 'uPal'),
            uPalW: uLoc(p, 'uPalW'),
        };
        pDrawULocCache.set(p, ul);
    }
    return ul;
}
function getPTubeULocs(p) {
    let ul = pDrawULocCache.get(p);
    if (!ul) {
        ul = {
            uViewportOrg: uLoc(p, 'uViewportOrg'),
            uVis: uLoc(p, 'uVis'),
            uVisW: uLoc(p, 'uVisW'),
            uVisN: uLoc(p, 'uVisN'),
            uRot: uLoc(p, 'uRot'),
            uSize: uLoc(p, 'uSize'),
            uShift: uLoc(p, 'uShift'),
            uZRange: uLoc(p, 'uZRange'),
            uScale: uLoc(p, 'uScale'),
            uPersp: uLoc(p, 'uPersp'),
            uFL: uLoc(p, 'uFL'),
            uRatio: uLoc(p, 'uRatio'),
            uDepthCue: uLoc(p, 'uDepthCue'),
            uSizeF: uLoc(p, 'uSizeF'),
            uZOnly: uLoc(p, 'uZOnly'),
            uUseAO: uLoc(p, 'uUseAO'),
            uGrowPx: uLoc(p, 'uGrowPx'),
            uPushZ: uLoc(p, 'uPushZ'),
            uSkirtZ: uLoc(p, 'uSkirtZ'),
            uEndCaps: uLoc(p, 'uEndCaps'),
            uCapZ: uLoc(p, 'uCapZ'),
            uDarken: uLoc(p, 'uDarken'),
            uLit: uLoc(p, 'uLit'),
            uAOTex: uLoc(p, 'uAOTex'),
            uAOTexel: uLoc(p, 'uAOTexel'),
            uAOUVMax: uLoc(p, 'uAOUVMax'),
        };
        pDrawULocCache.set(p, ul);
    }
    return ul;
}
const rotMat3 = new Float32Array(9);
function setRotMat3(R) {
    rotMat3[0] = R[0][0]; rotMat3[1] = R[1][0]; rotMat3[2] = R[2][0];
    rotMat3[3] = R[0][1]; rotMat3[4] = R[1][1]; rotMat3[5] = R[2][1];
    rotMat3[6] = R[0][2]; rotMat3[7] = R[1][2]; rotMat3[8] = R[2][2];
    return rotMat3;
}
function uLoc(p, name) {
    let m = uLocCache.get(p);
    if (!m) uLocCache.set(p, m = Object.create(null));
    const v = m[name];
    return v !== undefined ? v : (m[name] = gl.getUniformLocation(p, name));
}
const commonULocCache = new WeakMap();
function getCommonULocs(p) {
    let cl = commonULocCache.get(p);
    if (!cl) {
        cl = {
            uClipNear: uLoc(p, 'uClipNear'),
            uClipFar: uLoc(p, 'uClipFar'),
            uClipFade: uLoc(p, 'uClipFade'),
            uClipPlaneCount: uLoc(p, 'uClipPlaneCount'),
            uClipPlanes: uLoc(p, 'uClipPlanes[0]'),
            uClipView: uLoc(p, 'uClipView'),
            uStateOn: uLoc(p, 'uStateOn'),
            uHoverTint: uLoc(p, 'uHoverTint'),
            uSelectTint: uLoc(p, 'uSelectTint'),
            uDimTint: uLoc(p, 'uDimTint'),
            uPaperTex: uLoc(p, 'uPaperTex'),
            uPaperSize: uLoc(p, 'uPaperSize'),
            uGrainK: uLoc(p, 'uGrainK'),
            uPencil: uLoc(p, 'uPencil'),
        };
        commonULocCache.set(p, cl);
    }
    return cl;
}
function uCacheOf(p) {
    let c = p._uc;
    if (!c) { c = new Float64Array(72); c.fill(NaN); p._uc = c; }
    return c;
}
function setU1f(p, slot, loc, v) {
    if (loc === null) return;
    const c = p._uc || uCacheOf(p);
    if (c[slot] !== v) { c[slot] = v; gl.uniform1f(loc, v); }
}
function setU1i(p, slot, loc, v) {
    if (loc === null) return;
    const c = p._uc || uCacheOf(p);
    if (c[slot] !== v) { c[slot] = v; gl.uniform1i(loc, v); }
}
function setU2f(p, slot, loc, a, b) {
    if (loc === null) return;
    const c = p._uc || uCacheOf(p);
    if (c[slot] !== a || c[slot + 1] !== b) { c[slot] = a; c[slot + 1] = b; gl.uniform2f(loc, a, b); }
}
function setU3f(p, slot, loc, a, b, d) {
    if (loc === null) return;
    const c = p._uc || uCacheOf(p);
    if (c[slot] !== a || c[slot + 1] !== b || c[slot + 2] !== d) {
        c[slot] = a; c[slot + 1] = b; c[slot + 2] = d;
        gl.uniform3f(loc, a, b, d);
    }
}
function setU4f(p, slot, loc, a, b, d, e) {
    if (loc === null) return;
    const c = p._uc || uCacheOf(p);
    if (c[slot] !== a || c[slot + 1] !== b || c[slot + 2] !== d || c[slot + 3] !== e) {
        c[slot] = a; c[slot + 1] = b; c[slot + 2] = d; c[slot + 3] = e;
        gl.uniform4f(loc, a, b, d, e);
    }
}
function aLoc(p, name) {
    let m = aLocCache.get(p);
    if (!m) aLocCache.set(p, m = Object.create(null));
    const v = m[name];
    return v !== undefined ? v : (m[name] = gl.getAttribLocation(p, name));
}
function getOrCreateVAO(key, vbo, setupFn) {
    let rec = bufVaoMap.get(vbo);
    if (!rec) bufVaoMap.set(vbo, rec = new Map());
    let vao = rec.get(key);
    if (!vao) {
        vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        setupFn();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIdx);
        rec.set(key, vao);
    } else {
        gl.bindVertexArray(vao);
    }
    return vao;
}
function trackGL(h) { if (h) liveGLHandles.add(h); return h; }
function dropGLBuf(b) {
    if (!b || !liveGLHandles.delete(b)) return;
    const rec = bufVaoMap.get(b);
    if (rec) {
        if (gl) {
            for (const vao of rec.values()) gl.deleteVertexArray(vao);
        }
        bufVaoMap.delete(b);
    }
    if (gl) gl.deleteBuffer(b);
}
function dropGLTex(t) {
    if (!t || !liveGLHandles.delete(t)) return;
    if (gl) gl.deleteTexture(t);
}
function isLiveGL(h) { return !!(gl && h && liveGLHandles.has(h)); }

const cachedMeshRefs = {
    glFillBuf: new Map(),
    glEdgeBuf: new Map(),
    glPalTex: new Map(),
};
const cachedTubeRefs = {
    glTubeBuf: new Map(),
};
function incRef(map, handle) {
    if (handle) map.set(handle, (map.get(handle) || 0) + 1);
}
function decRef(map, handle) {
    if (!handle) return;
    const n = map.get(handle) || 0;
    if (n <= 1) map.delete(handle);
    else map.set(handle, n - 1);
}
function adjustMeshEntryRefs(entry, delta) {
    if (!entry) return;
    const fn = delta > 0 ? incRef : decRef;
    fn(cachedMeshRefs.glFillBuf, entry.glFillBuf);
    fn(cachedMeshRefs.glEdgeBuf, entry.glEdgeBuf);
    fn(cachedMeshRefs.glPalTex, entry.glPalTex);
}
function adjustTubeEntryRefs(entry, delta) {
    if (!entry) return;
    const fn = delta > 0 ? incRef : decRef;
    fn(cachedTubeRefs.glTubeBuf, entry.glTubeBuf);
}

function isCachedHandle(field, handle) {
    if (!handle) return false;
    const m = cachedMeshRefs[field];
    return !!(m && m.has(handle));
}

function isCachedTubeHandle(field, handle) {
    if (!handle) return false;
    const m = cachedTubeRefs[field];
    return !!(m && m.has(handle));
}

function freeTubeGL(t) {
    if (!t) return;
    if (gl && t.glTubeBuf && t.glTubeBuf !== bufTube && !isCachedTubeHandle('glTubeBuf', t.glTubeBuf)) {
        dropGLBuf(t.glTubeBuf);
    }
    t.glTubeBuf = null;
}

function meshCacheSet(k, e) {
    if (meshCache.has(k)) {
        const old = meshCache.get(k);
        adjustMeshEntryRefs(old, -1);
        if (old) old._inMeshCache = false;
        meshCacheBytesTotal -= (old && old.bytes) || 0;
        meshCache.delete(k);
    }
    meshCache.set(k, e);
    adjustMeshEntryRefs(e, 1);
    if (e) e._inMeshCache = true;
    meshCacheBytesTotal += (e && e.bytes) || 0;
}

function meshCacheDelete(k) {
    const e = meshCache.get(k);
    if (!e && !meshCache.has(k)) return undefined;
    adjustMeshEntryRefs(e, -1);
    if (e) e._inMeshCache = false;
    meshCache.delete(k);
    meshCacheBytesTotal -= (e && e.bytes) || 0;
    if (meshCacheBytesTotal < 0) meshCacheBytesTotal = 0;
    return e;
}

function meshCacheClear() {
    for (const e of meshCache.values()) if (e) e._inMeshCache = false;
    cachedMeshRefs.glFillBuf.clear();
    cachedMeshRefs.glEdgeBuf.clear();
    cachedMeshRefs.glPalTex.clear();
    meshCache.clear();
    meshCacheBytesTotal = 0;
}

function tubeCacheSet(k, e) {
    if (tubeCache.has(k)) {
        const old = tubeCache.get(k);
        adjustTubeEntryRefs(old, -1);
        if (old) old._inTubeCache = false;
        tubeCacheBytesTotal -= (old && old.bytes) || 0;
        tubeCache.delete(k);
    }
    tubeCache.set(k, e);
    adjustTubeEntryRefs(e, 1);
    if (e) e._inTubeCache = true;
    tubeCacheBytesTotal += (e && e.bytes) || 0;
}

function tubeCacheDelete(k) {
    const e = tubeCache.get(k);
    if (!e && !tubeCache.has(k)) return undefined;
    adjustTubeEntryRefs(e, -1);
    if (e) e._inTubeCache = false;
    tubeCache.delete(k);
    tubeCacheBytesTotal -= (e && e.bytes) || 0;
    if (tubeCacheBytesTotal < 0) tubeCacheBytesTotal = 0;
    return e;
}

function tubeCacheClear() {
    for (const e of tubeCache.values()) if (e) e._inTubeCache = false;
    cachedTubeRefs.glTubeBuf.clear();
    tubeCache.clear();
    tubeCacheBytesTotal = 0;
}

function clearTubeCache() {
    const entries = Array.from(tubeCache.values());
    const sp = spareTube;
    spareTube = null;
    activeTubeEntry = null;
    tubeCacheClear();
    for (const entry of entries) freeTubeGL(entry);
    if (sp) freeTubeGL(sp);
    tubeLive = null;
    tubeSig = null;
    tubeOwner = null;
    tubeCount = 0;
    if (typeof window !== 'undefined' && _DBG.spareTube) _DBG.spareTube = null;
}

let voTickActive = false;
let liveOwnersCached = -1;
let liveOwnersVoSize = -1;

function countLiveOwnersFast() {
    if (typeof window === 'undefined' || !window.py2dmol_viewers) return 0;
    if (voTickActive && liveOwnersCached >= 0 && liveOwnersVoSize === _DIRECT.getVoViewers().size) {
        return liveOwnersCached;
    }
    const vs = window.py2dmol_viewers;
    let n = 0;
    for (const id in vs) {
        const v = vs[id];
        const r = v && v.renderer;
        if (r && (!r.canvas || r.canvas.isConnected !== false)) n++;
    }
    if (voTickActive) {
        liveOwnersCached = n;
        liveOwnersVoSize = _DIRECT.getVoViewers().size;
    }
    return n;
}

function effectiveMeshCacheMaxEntries() {
    if (meshCacheUserCap) return meshCacheMaxEntries;
    const nLive = countLiveOwnersFast();
    return nLive > 0 ? Math.max(meshCacheMaxEntries, nLive * 2) : meshCacheMaxEntries;
}

function freeMeshGL(m) {
    if (!m) return;
    if (gl) {
        if (m.glFillBuf && m.glFillBuf !== buf3 && !isCachedHandle('glFillBuf', m.glFillBuf)) dropGLBuf(m.glFillBuf);
        if (m.glEdgeBuf && m.glEdgeBuf !== bufInk && !isCachedHandle('glEdgeBuf', m.glEdgeBuf)) dropGLBuf(m.glEdgeBuf);
        if (m.glPalTex && m.glPalTex !== palTex && !isCachedHandle('glPalTex', m.glPalTex)) dropGLTex(m.glPalTex);
    }
    m.glFillBuf = null;
    m.glEdgeBuf = null;
    m.glPalTex = null;
    m.glPalW = 0;
    m.glPalH = 0;
    m.glPalSig = '';
}

function releaseUnsharedLiveGL(keepFill, keepEdge, keepPal) {
    if (!gl) return;
    if (buf3 && buf3 !== keepFill && !isCachedHandle('glFillBuf', buf3)) dropGLBuf(buf3);
    if (bufInk && bufInk !== keepEdge && !isCachedHandle('glEdgeBuf', bufInk)) dropGLBuf(bufInk);
    if (palTex && palTex !== keepPal && !isCachedHandle('glPalTex', palTex)) dropGLTex(palTex);
}

function clearCacheEntries() {
    const entries = Array.from(meshCache.values());
    const sp = spareMesh;
    spareMesh = null;
    activeCacheEntry = null;
    meshCacheClear();
    for (const entry of entries) freeMeshGL(entry);
    if (sp) freeMeshGL(sp);
    if (typeof window !== 'undefined' && _DBG.spareMesh) _DBG.spareMesh = null;
}

function clearMeshCache() {
    clearCacheEntries();
    lastFillBytes = 0;
    lastEdgeBytes = 0;
    appOwner = null;
}

function meshCacheStats() {
    let bytes = 0;
    let cpuBytes = 0;
    for (const entry of meshCache.values()) {
        if (!entry) continue;
        bytes += entry.bytes || 0;
        if (entry.fill) cpuBytes += entry.fill.byteLength;
        if (entry.edges) cpuBytes += entry.edges.byteLength;
    }
    let tubeBytes = 0;
    for (const entry of tubeCache.values()) {
        if (!entry) continue;
        tubeBytes += entry.bytes || 0;
        if (entry.data) cpuBytes += entry.data.byteLength;
    }
    return {
        entries: meshCache.size,
        tubeEntries: tubeCache.size,
        bytes,
        tubeBytes,
        cpuBytes,
        maxEntries: effectiveMeshCacheMaxEntries(),
        maxBytes: meshCacheMaxBytes,
    };
}

function setMeshCacheConfig(opts) {
    const parseCap = (v, floorInt) => {
        if (v === Infinity) return Infinity;
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return floorInt ? Math.floor(v) : v;
        return undefined;
    };
    if (opts === null || opts === 'auto') {
        meshCacheMaxEntries = 16;
        meshCacheUserCap = false;
    } else if (typeof opts === 'number') {
        const cap = parseCap(opts, true);
        if (cap !== undefined) { meshCacheMaxEntries = cap; meshCacheUserCap = true; }
    } else if (opts && typeof opts === 'object') {
        if (opts.maxEntries === null || opts.maxEntries === 'auto') {
            meshCacheMaxEntries = 16;
            meshCacheUserCap = false;
        } else {
            const cap = parseCap(opts.maxEntries, true);
            if (cap !== undefined) { meshCacheMaxEntries = cap; meshCacheUserCap = true; }
        }
        const maxB = parseCap(opts.maxBytes, false);
        if (maxB !== undefined) meshCacheMaxBytes = maxB;
    }
    evictMeshCache(appSig);
    evictTubeCache(tubeSig);
    return meshCacheStats();
}

function setKeepMeshArrays(on) {
    keepArrays = !!on;
    if (!on) { lastFill = null; lastEdges = null; clearMeshCache(); }
}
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
let timerExt = null, timerOn = false;
const timerPending = [];        // { pass, q }
function tmStart(pass) {
    if (!timerOn) return null;
    if (!timerExt) {
        timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        if (!timerExt) { timerOn = false; return null; }
    }
    const q = gl.createQuery();
    gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
    return { pass, q };
}
function tmEnd(h) {
    if (!h) return;
    gl.endQuery(timerExt.TIME_ELAPSED_EXT);
    timerPending.push(h);
}
function tmCollect() {
    if (!timerOn || !timerExt) return;
    const out = _DBG.gpuTimes || (_DBG.gpuTimes = {});
    for (let i = timerPending.length - 1; i >= 0; i--) {
        const h = timerPending[i];
        if (!gl.getQueryParameter(h.q, gl.QUERY_RESULT_AVAILABLE)) continue;
        const ns = gl.getQueryParameter(h.q, gl.QUERY_RESULT);
        gl.deleteQuery(h.q);
        timerPending.splice(i, 1);
        const ms = ns / 1e6;
        const acc = out[h.pass] || (out[h.pass] = { n: 0, sum: 0, last: 0 });
        acc.n++; acc.sum += ms; acc.last = ms;
        acc.mean = +(acc.sum / acc.n).toFixed(3);
    }
}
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
// 🔴 THE CAPTURE THE STATION PATH ALREADY PAID FOR, kept for the rebuild that
// may follow it.
//
// A step that tries the fast path and is declined captured the frame to find
// that out - stationMeshNow runs captureFrom to get the prims the mapping is
// compared from - and the rebuild below then captured the SAME frame again.
// Measured on _traj_1tim.pdb with the pin off: 59 captures over 29 steps,
// against 29 when the pin makes every step take the path.
//
// A capture is the most expensive thing in a step (7.88 ms of a 12.36 ms step
// unpinned, because without the pin it re-derives the segment list and the
// secondary structure inside), so paying for two is most of the difference
// between a declining step and a taken one.
//
// Held only between those two points and cleared at the top of every frame, so
// it can never describe a frame that is over. The prims are the largest thing
// a build allocates - 541 MB on a 135,780-position assembly - which is why the
// fast path drops this the moment it succeeds rather than holding it for the
// life of the frame.
let heldCapture = null;
// 🔴 AND THE AUTOMATIC TABLE GIVES UP WHERE IT NEVER PAYS.
//
// A trajectory gets the station table without asking, which is worth 1.3x-1.9x
// where the mapping sometimes holds. Where it never holds it is pure cost: the
// table is built on every rebuild and declined on every frame.
//
//     _traj_1tim.pdb   494 positions   14 of 29 steps take it   1.28x
//     _traj_unfold     128             23 of 29                 1.48x
//     _traj_1ehz        76              7 of 7                  1.91x
//     _traj_9fog.pdb  3348              0 of 14                 a wash
//     _traj_syn5000.pdb 5000            0 of 19                 152 ms -> 166
//
// The pattern is SIZE, and it is not a coincidence: the mapping holds only if
// NO residue changes its secondary structure that step, and the chance of that
// falls as the residue count rises. 1TIM changes 1.3 letters of 494 a step and
// often changes none; 9FOG and syn5000 change some every time.
//
// So the rule gives up on a structure the table has NEVER helped: twelve
// declines with not one step taken. Once a single step has been taken it never
// gives up again, whatever follows.
//
// 🔴 CONSECUTIVE DECLINES WAS THE FIRST RULE AND IT MISFIRED. Eight in a row
// looked safe - 1TIM's longest run is two - until tests/station_unpinned.py
// dropped from 23 of 29 steps to none: that file INVALIDATES between steps to
// build a reference frame, and every invalidated rebuild counted as a strike.
// Anything that invalidates does: a colour mode, a slider, a resize. A rule
// that a user's unrelated action can trip is the wrong rule, and "has this
// ever paid" cannot be tripped by anything except the answer being no.
//
// Only the AUTOMATIC table gives up - a slider that asked for it owns it,
// and a decline is not their answer to reverse.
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

function noteGroupFramePresented() {
    const tl = typeof document !== 'undefined' && document.timeline ? document.timeline.currentTime : null;
    if (typeof tl === 'number' && Number.isFinite(tl)) {
        if (tl !== lastGroupFrameToken) {
            lastGroupFrameToken = tl;
            groupFrames++;
        }
        return;
    }
    groupFrames++;
}
let maxBackingCache = 0;

function isMotionCoarse(renderer, ctx, compose) {
    if (compose || !renderer) return false;
    if (ctx && renderer.canvas && ctx !== renderer.ctx) return false;
    const mode = renderer._motionQuality;
    if (mode === 'full') return false;
    if (mode === 'coarse') return true;
    if (renderer.isDragging || renderer.isZooming || renderer.isOrientAnimating || renderer.isSpinning) return true;
    if ((renderer.autoRotate && !renderer._uiPaused)
        || Math.abs(renderer.spinVelocityX || 0) > 1e-4
        || Math.abs(renderer.spinVelocityY || 0) > 1e-4) return true;
    if (renderer._motionCoarseUntil && typeof performance !== 'undefined'
        && performance.now() < renderer._motionCoarseUntil) return true;
    return false;
}

function maxGLBackingDim() {
    if (maxBackingCache > 0) return maxBackingCache;
    if (!gl) return 4096;
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    const maxVp = vp ? Math.min(vp[0] || 4096, vp[1] || 4096) : 4096;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
    const maxRb = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 4096;
    maxBackingCache = Math.max(256, Math.min(4096, maxVp, maxTex, maxRb));
    return maxBackingCache;
}

const APP_SHRINK_FRAMES = 60;
let appShrinkFrames = 0, appShrinkMaxW = 0, appShrinkMaxH = 0;
let occShrinkFrames = 0, occShrinkMaxW = 0, occShrinkMaxH = 0;
let pendingExportRestore = null;

function bucketDim(n) {
    const req = Math.max(1, Math.round(n));
    const maxDim = maxGLBackingDim();
    if (req >= maxDim) return maxDim;
    const step = softwareGL
        ? (req > 512 ? 128 : 64)
        : (req > 2048 ? 512 : (req > 512 ? 256 : 64));
    return Math.min(maxDim, Math.ceil(req / step) * step);
}

function growCanvasBucket(cv, minW, minH) {
    const bw = bucketDim(minW);
    const bh = bucketDim(minH);
    if (!cv.width || !cv.height || cv.width < minW || cv.height < minH) {
        cv.width = Math.max(cv.width || 0, bw);
        cv.height = Math.max(cv.height || 0, bh);
        if (cv === appCv) {
            appResizes++;
            appShrinkFrames = 0; appShrinkMaxW = 0; appShrinkMaxH = 0;
        }
        return true;
    }
    if (cv === appCv) {
        appShrinkMaxW = Math.max(appShrinkMaxW, bw);
        appShrinkMaxH = Math.max(appShrinkMaxH, bh);
        appShrinkFrames++;
        if (appShrinkMaxW * appShrinkMaxH > cv.width * cv.height * 0.5) {
            appShrinkFrames = 0; appShrinkMaxW = 0; appShrinkMaxH = 0;
        } else if (appShrinkFrames >= APP_SHRINK_FRAMES && (appShrinkMaxW < cv.width || appShrinkMaxH < cv.height)) {
            cv.width = appShrinkMaxW;
            cv.height = appShrinkMaxH;
            appResizes++;
            appShrinkFrames = 0; appShrinkMaxW = 0; appShrinkMaxH = 0;
            return true;
        }
    }
    return false;
}

let activeClip = false, activeScX = 0, activeScY = 0, activeScW = 0, activeScH = 0;
function setActiveViewport(x, y, w, h, toScreen) {
    gl.viewport(x, y, w, h);
    gl.enable(gl.SCISSOR_TEST);
    if (toScreen && activeClip) {
        const x0 = Math.max(x, activeScX);
        const y0 = Math.max(y, activeScY);
        const x1 = Math.min(x + w, activeScX + activeScW);
        const y1 = Math.min(y + h, activeScY + activeScH);
        gl.scissor(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
    } else {
        gl.scissor(x, y, w, h);
    }
}
let aoFbo = null, aoTex = null;             // its shadow/tint answer
let aoFbo2 = null, aoTex2 = null;           // ...resolved
let occW = 0, occH = 0;
let occOk = false;              // false = no float render target; draw unshaded
// NO GPU-ONLY THICKNESS. Ribbon asks for thickness 0 and this renderer used to
// floor it at 0.3 A, because a zero-thickness piece has no outward direction and
// every awkward case lived there: normals whose sign means nothing, shared edges
// that are interior with nothing to test, coincident front and back faces.
//
// Those are fixed properly now - a double-sided boundary edge is drawn on its
// own flag, a degenerate face borrows its neighbour's normal - so the floor buys
// nothing and costs the one thing that matters here: the two renderers were
// drawing different geometry for the same setting. Kept as a knob for testing;
// 0 means the GPU builds exactly what the 2D pass builds.
// Where a fully-outlined surface counts a corner as a crease. A slab's broad
// face meets its side at 90 degrees; a ribbon bends a few degrees per station.
// how near zero a cross product counts as an extreme-corner handoff
// OFF, and the widening it controls is degenerate rather than merely too big.
//
// `c = cross_z(eDir, r)` is a normal's component across the edge, and for a
// rail both adjacent normals lie in the plane perpendicular to the chain. Seen
// broadside - the ordinary way to look at a base plate - the BROAD face points
// at the viewer, so its normal projects to nearly nothing on screen and
// min(|c0|,|c1|) is tiny at ALL FOUR corners. The test then reads every corner
// as a handoff and draws every rail, crease included. That is the inner line on
// a plate, and it is why only plates showed it: in richardson a ribbon uses the
// facing rule, so the plates are the only pieces this term reaches.
//
// The sweep is still worth recording, because it says the widening was never
// buying agreement anyway - it traded missing ink for extra ink almost 1:1 and
// the TOTAL disagreement barely moved: 10504 / 10200 / 10122 / 10222 / 10438 /
// 10393 px at 0 / .05 / .10 / .15 / .20 / .35. So switching it off costs some
// back-side outline and removes a line the reference never draws, which is the
// right side of that trade.
//
// A real handoff needs the corner projections at BOTH stations, which is what
// the 2D has and an edge-at-a-time test does not. Overridable as
// renderer.cartoonHandoff to try again.
const HANDOFF_TOL = 0.0;
const RICH_CREASE_DEG = 60;
const RICH_CREASE_COS = Math.cos(RICH_CREASE_DEG * Math.PI / 180);
// ...in the millionths the edge provenance is written in
const RICH_CREASE_M = Math.round(RICH_CREASE_COS * 1e6);
// 0.05 A, AND THE OUTLINE IS WHY. At exactly 0 a ribbon piece has no outward
// direction, so it is carried as one double-sided face - and the silhouette
// rule needs TWO faces to compare, so the edge table came out with no boundary
// edges and no creases at all: 3,422 edges against 6,988, and a drawing with
// almost no lines on it. Measured on 1TIM at the ribbon preset, dark pixels
// against the 2D pass's 14,789:
//
//   floor   dark    ink     mean abs difference from the 2D drawing
//   0       1,049   0.92x   8.60      <- the outline is simply gone
//   0.02    16,004  1.00x   2.98
//   0.05    15,987  1.01x   3.32
//   0.1     15,869  1.03x   4.43
//   0.3     14,621  1.10x   9.79      <- now visibly thicker than flat
//
// 0.02 matches marginally better and 0.05 is the safer of the two: the
// coincidence cull drops a piece to one face when its two surfaces land within
// 0.02 PROJECTED units, and the capture runs at the live zoom, so the thinner
// floor is the one that falls back through the cull first when zoomed out -
// and falling through it is exactly the no-outline case above.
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
// WHERE THE OUTLINE SKIRT SITS IN DEPTH, as a fraction of the tube radius
// toward the eye. It was a whole radius - as near as the tube ever gets, chosen
// so a rim would never lose to its own fill - and that is too near: a rim then
// punches through tubes that are in front of it, and along a shared boundary
// the contest with the neighbour's bulge alternates pixel by pixel, which is
// the rim "chopped into dashes" recorded in FSTUBE.
//
// A QUARTER, AND THE REASON IS THE CROSSES AT THE JOINTS.
//
// Two segments that meet SHARE a position, so their axes coincide there. A
// skirt sitting uSkirtZ radii toward the eye therefore beats its neighbour's
// fill wherever that neighbour's bulge is under uSkirtZ * r - a band just
// inside the neighbour's silhouette, which prints as a dash across the joint,
// and two of them meeting is the cross. The band closes as uSkirtZ goes to 0.
//
// Measured on 1TIM at zoom 4, interior ink the 2D pass does not draw against
// rim ink it does:
//
//     uSkirtZ    crosses    missing rim
//        0          209        3139
//        0.25       210        2880
//        0.5        270        2613
//        1.0        511        2419
//
// 0.25 is at the cross floor - indistinguishable from 0 - while keeping some of
// the rim that 0 gives up, so it dominates both ends. A blurred-ink comparison
// against the 2D pass prefers 0.5 by 1-5%, and is ignored here on purpose: it
// is dominated by the antialiasing fringe, which is not fixable at this price,
// and it barely sees a thin interior line, which the eye goes straight to.
//
// It costs nothing: one multiply in the fragment shader, no extra pass.
// cartoonSkirtZ overrides it.
const SKIRT_Z = 0.25;
// ...and where a JOINT cap sits, which is a different question. The disc is
// centred on a position two tubes share, so it has to lose to BOTH of their
// fills, and it has to lose to them everywhere except where the 2D pass's own
// disc survives - outside the elbow, against the background.
//
// At the joint's own axis (0) it still surfaces as a complete ring through
// tubes it should be behind. Sunk two radii it does not, and it costs almost
// nothing to sink it: measured against the 2D pass, extra ink against rim the
// 2D draws and this does not -
//
//                 caps off        capZ -2      capZ -1.4    capZ -1
//     1TIM      206 / 4089     219 / 1401    326 / 1323   407 / 1294
//     1UBQ       82 / 1819      93 /  806    124 /  754   176 /  754
//
// - so -2 buys back two thirds of the missing rim for thirteen pixels of ink.
// Going further only buries the rim again. cartoonCapZ overrides it, and
// cartoonJointCaps = false turns the whole thing off.
const CAP_Z = -2.0;
// ...and the user-facing multiplier on it, now that the density carries the
// calibration itself.
const AO_GAIN = 1.0;

let softwareGL = false;
let softwareGLChecked = false;
let swAaDropped = false;
const activeFences = [];

function pruneGpuFences() {
    if (!gl || !activeFences.length) {
        if (!gl) activeFences.length = 0;
        return 0;
    }
    while (activeFences.length > 0) {
        const f = activeFences[0];
        let st = gl.SIGNALED;
        try { st = gl.getSyncParameter(f, gl.SYNC_STATUS); } catch (_) { st = gl.SIGNALED; }
        if (st === gl.SIGNALED) {
            try { gl.deleteSync(f); } catch (_) {}
            activeFences.shift();
        } else {
            break;
        }
    }
    return activeFences.length;
}

function markGpuFrameEnd() {
    if (!gl || activeFences.length >= 4) return;
    try {
        const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (f) activeFences.push(f);
        if (softwareGL) gl.flush();
    } catch (_) {}
}

function clearGpuFences() {
    if (gl) {
        for (let i = 0; i < activeFences.length; i++) {
            try { gl.deleteSync(activeFences[i]); } catch (_) {}
        }
    }
    activeFences.length = 0;
}

function detectSoftwareGL(g) {
    if (softwareGLChecked || !g) return softwareGL;
    softwareGLChecked = true;
    try {
        let rName = String(g.getParameter(g.RENDERER) || '');
        const dbg = g.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
            const unmasked = g.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
            if (unmasked) rName = String(unmasked);
        }
        softwareGL = /SwiftShader|llvmpipe|softpipe|Software Rasterizer|Microsoft Basic Render/i.test(rName);
    } catch (_) { softwareGL = false; }
    return softwareGL;
}

let stationProgAttempted = false;
let occExtChecked = false;
let deferredProgChecks = [];

function linkProgs(specs, allowFail = false) {
    if (!gl || !specs.length) return allowFail ? { prog: null, progs: [], error: 'no gl' } : [];
    const pending = [];
    const shadersOf = new Map();
    for (let i = 0; i < specs.length; i++) {
        const [name, vsSrc, fsSrc] = specs[i];
        const p = gl.createProgram();
        const shs = [];
        const vs = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vs, vsSrc); gl.compileShader(vs);
        gl.attachShader(p, vs); shs.push(vs);
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(fs, fsSrc); gl.compileShader(fs);
        gl.attachShader(p, fs); shs.push(fs);
        gl.linkProgram(p);
        shadersOf.set(p, shs);
        pending.push([name, p]);
    }
    const progs = [];
    let firstErr = null;
    for (const [name, p] of pending) {
        let err = null;
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
            for (const sh of shadersOf.get(p) || []) {
                if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
                    err = name + ': ' + gl.getShaderInfoLog(sh);
                    break;
                }
            }
            if (!err) err = name + ': ' + (gl.getProgramInfoLog(p) || 'link failed with no log');
        }
        for (const sh of shadersOf.get(p) || []) {
            try { gl.detachShader(p, sh); gl.deleteShader(sh); } catch (_) {}
        }
        if (err) {
            try { gl.deleteProgram(p); } catch (_) {}
            if (!firstErr) firstErr = err;
            progs.push(null);
        } else {
            progs.push(p);
        }
    }
    if (allowFail) {
        return { prog: progs[0] || null, progs, error: firstErr };
    }
    if (firstErr) {
        for (const p of progs) {
            if (p) { try { gl.deleteProgram(p); } catch (_) {} }
        }
        throw new Error('WebGL program link failed: ' + firstErr);
    }
    return progs;
}

function clearDeferredProgRef(target, p) {
    if (target === 'prog3' && prog3 === p) prog3 = null;
    else if (target === 'progInk' && progInk === p) progInk = null;
    else if (target === 'prog3Clean' && prog3Clean === p) prog3Clean = null;
    else if (target === 'progInkClean' && progInkClean === p) progInkClean = null;
    else if (target === 'progTube' && progTube === p) progTube = null;
    else if (target === 'ao' && progAO === p) progAO = null;
    else if (target === 'blur' && progBlur === p) progBlur = null;
    else if (target === 'copy' && progCopy === p) progCopy = null;
}

function flushDeferredProgChecks() {
    if (!deferredProgChecks.length || !gl) return;
    const batch = deferredProgChecks;
    deferredProgChecks = [];
    let cleanFailed = false;
    for (let i = 0; i < batch.length; i++) {
        const item = batch[i];
        const p = item.prog;
        let err = null;
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
            for (const sh of item.shs) {
                if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
                    err = item.name + ': ' + gl.getShaderInfoLog(sh);
                    break;
                }
            }
            if (!err) err = item.name + ': ' + (gl.getProgramInfoLog(p) || 'link failed with no log');
        }
        for (const sh of item.shs) {
            try { gl.detachShader(p, sh); gl.deleteShader(sh); } catch (_) {}
        }
        if (err) {
            try { gl.deleteProgram(p); } catch (_) {}
            clearDeferredProgRef(item.target, p);
            if (item.isClean) cleanFailed = true;
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('prewarmed WebGL program link failed:', err);
            }
        }
    }
    if (cleanFailed) {
        cleanProgsFailed = true;
        if (prog3Clean) { try { gl.deleteProgram(prog3Clean); } catch (_) {} prog3Clean = null; }
        if (progInkClean) { try { gl.deleteProgram(progInkClean); } catch (_) {} progInkClean = null; }
    }
}

function ensureLegacyProg() {
    if (prog || !gl) return prog;
    [prog] = linkProgs([['prog', VS, FS]]);
    if (!buf) buf = gl.createBuffer();
    locPos = gl.getAttribLocation(prog, 'aPos');
    locZ = gl.getAttribLocation(prog, 'aZ');
    locCol = gl.getAttribLocation(prog, 'aCol');
    return prog;
}

function ensureCartoonProgs(needInk, clean) {
    if (!gl) return;
    flushDeferredProgChecks();
    const useClean = !!(clean && softwareGL && !cleanProgsFailed);
    const specs = [];
    const targets = [];
    if (useClean) {
        if (!prog3Clean) { specs.push(['prog3Clean', VS3D_PACKED, FS_CLEAN]); targets.push('prog3Clean'); }
        if (needInk && !progInkClean) { specs.push(['progInkClean', VSINK_PACKED, FSINK_CLEAN]); targets.push('progInkClean'); }
        if (specs.length) {
            const out = linkProgs(specs, true);
            if (out.error || out.progs.some((p) => !p)) {
                for (const p of out.progs) {
                    if (p) { try { gl.deleteProgram(p); } catch (_) {} }
                }
                if (typeof console !== 'undefined' && console.warn) {
                    console.warn('cartoon clean shader link failed, falling back to full shader:', out.error);
                }
                cleanProgsFailed = true;
                prog3Clean = null;
                progInkClean = null;
                ensureCartoonProgs(needInk, false);
                return;
            }
            for (let i = 0; i < targets.length; i++) {
                if (targets[i] === 'prog3Clean') prog3Clean = out.progs[i];
                else progInkClean = out.progs[i];
            }
        }
        return;
    }
    if (!prog3) { specs.push(['prog3', VS3D_PACKED, FS]); targets.push('prog3'); }
    if (needInk && !progInk) { specs.push(['progInk', VSINK_PACKED, FSINK]); targets.push('progInk'); }
    if (!specs.length) return;
    const res = linkProgs(specs);
    for (let i = 0; i < targets.length; i++) {
        if (targets[i] === 'prog3') prog3 = res[i];
        else progInk = res[i];
    }
}

function ensureStationProg() {
    if (progStations || stationProgAttempted || !gl) return progStations;
    shadowUniforms(gl);
    stationProgAttempted = true;
    const out = linkProgs([['stations', VS3D_STATIONS, FS]], true);
    progStations = out.prog;
    stationLinkError = out.error;
    return progStations;
}

function buildTubeFS(allowConsDepth = true) {
    const consDepth = allowConsDepth !== false && !!gl.getExtension('EXT_conservative_depth');
    return FSTUBE
        .replace('__CONSEXT__', consDepth
            ? '#extension GL_EXT_conservative_depth : enable' : '')
        .replace('__CONSDECL__', consDepth
            ? 'layout (depth_greater) out float gl_FragDepth;' : '');
}

function ensureTubeProg() {
    if (!gl) return progTube;
    flushDeferredProgChecks();
    if (progTube) return progTube;
    const consDepth = !!gl.getExtension('EXT_conservative_depth');
    if (consDepth) {
        const out = linkProgs([['progTube', VSTUBE, buildTubeFS(true)]], true);
        if (out && out.prog && !out.error) {
            progTube = out.prog;
            return progTube;
        }
        if (typeof console !== 'undefined' && console.warn) {
            console.warn('tube conservative-depth shader failed, retrying without extension:', out && out.error);
        }
    }
    [progTube] = linkProgs([['progTube', VSTUBE, buildTubeFS(false)]]);
    return progTube;
}

function ensureOccProgs(needCopy) {
    if (!gl) return;
    flushDeferredProgChecks();
    const specs = [];
    const targets = [];
    if (!progAO) { specs.push(['progAO', VSQUAD, FSAO]); targets.push('ao'); }
    if (!progBlur) { specs.push(['progBlur', VSQUAD, FBLUR]); targets.push('blur'); }
    if (needCopy && !progCopy) { specs.push(['progCopy', VSQUAD, FSCOPY]); targets.push('copy'); }
    if (!specs.length) return;
    const res = linkProgs(specs);
    for (let i = 0; i < targets.length; i++) {
        if (targets[i] === 'ao') progAO = res[i];
        else if (targets[i] === 'blur') progBlur = res[i];
        else progCopy = res[i];
    }
}

function ensureCopyProg() {
    if (!gl) return progCopy;
    flushDeferredProgChecks();
    if (progCopy) return progCopy;
    [progCopy] = linkProgs([['progCopy', VSQUAD, FSCOPY]]);
    return progCopy;
}

function prewarmAppProgs(opts) {
    if (!gl) return;
    const mode = (opts && opts.prewarm) || 'cartoon';
    if (mode === 'standalone') return;
    const wantAO = mode === 'tube'
        ? !(opts && opts.wantAO === false)
        : !!(opts && opts.wantAO === true);
    const wantInk = !(opts && opts.wantInk === false);
    const specs = [];
    const targets = [];
    let useClean = false;
    if (mode === 'tube') {
        if (!progTube) { specs.push(['progTube', VSTUBE, buildTubeFS(false)]); targets.push('progTube'); }
        if (wantAO) {
            if (!progAO) { specs.push(['progAO', VSQUAD, FSAO]); targets.push('ao'); }
            if (!progBlur) { specs.push(['progBlur', VSQUAD, FBLUR]); targets.push('blur'); }
            if (!progCopy) { specs.push(['progCopy', VSQUAD, FSCOPY]); targets.push('copy'); }
        }
    } else {
        useClean = !!(softwareGL && !cleanProgsFailed && opts && opts.clean && !wantAO);
        if (useClean) {
            if (!prog3Clean) { specs.push(['prog3Clean', VS3D_PACKED, FS_CLEAN]); targets.push('prog3Clean'); }
            if (wantInk && !progInkClean) { specs.push(['progInkClean', VSINK_PACKED, FSINK_CLEAN]); targets.push('progInkClean'); }
        } else {
            if (!prog3) { specs.push(['prog3', VS3D_PACKED, FS]); targets.push('prog3'); }
            if (wantInk && !progInk) { specs.push(['progInk', VSINK_PACKED, FSINK]); targets.push('progInk'); }
        }
        if (wantAO) {
            if (!progAO) { specs.push(['progAO', VSQUAD, FSAO]); targets.push('ao'); }
            if (!progBlur) { specs.push(['progBlur', VSQUAD, FBLUR]); targets.push('blur'); }
        }
    }
    if (!specs.length) return;
    for (let i = 0; i < specs.length; i++) {
        const [name, vsSrc, fsSrc] = specs[i];
        const p = gl.createProgram();
        const shs = [];
        const vs = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vs, vsSrc); gl.compileShader(vs);
        gl.attachShader(p, vs); shs.push(vs);
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(fs, fsSrc); gl.compileShader(fs);
        gl.attachShader(p, fs); shs.push(fs);
        gl.linkProgram(p);
        deferredProgChecks.push({ name, prog: p, shs, target: targets[i], isClean: useClean });
        const t = targets[i];
        if (t === 'prog3') prog3 = p;
        else if (t === 'progInk') progInk = p;
        else if (t === 'prog3Clean') prog3Clean = p;
        else if (t === 'progInkClean') progInkClean = p;
        else if (t === 'progTube') progTube = p;
        else if (t === 'ao') progAO = p;
        else if (t === 'blur') progBlur = p;
        else progCopy = p;
    }
    if (typeof gl.flush === 'function') gl.flush();
}

function initGL(cv, opts) {
    const wantAA = (opts && typeof opts.antialias === 'boolean')
        ? opts.antialias : !(softwareGL && cv === appCv);
    gl = cv.getContext('webgl2', { antialias: wantAA, preserveDrawingBuffer: true });
    // Defer UNMASKED_RENDERER_WEBGL probe until after frame 0 so cold ANGLE startup stays non-blocking.
    if (!gl) return false;
    availCache = true;
    liveGLHandles.clear();
    visSlotCount = 0;
    defaultSolidVisTex = null; defaultSolidVisData = null;
    standaloneVisTex = null; standaloneVisW = 0; standaloneVisH = 0; standaloneVisData = null;
    _deferVisAllocToApply = false;
    visTex = null; visW = 0; visH = 0; visData = null;
    bufVaoMap.clear();
    prog = null; buf = null; locPos = -1; locZ = -1; locCol = -1;
    prog3 = null; prog3Clean = null; cleanProgsFailed = false; progInk = null; progInkClean = null; progTube = null; progAO = null; aoLocs = null; progBlur = null; progCopy = null;
    deferredProgChecks = [];
    appShrinkFrames = 0; appShrinkMaxW = 0; appShrinkMaxH = 0;
    occShrinkFrames = 0; occShrinkMaxW = 0; occShrinkMaxH = 0;
    pendingExportRestore = null;
    progStations = null; stationLinkError = null; stationProgAttempted = false;
    occExtChecked = false; occOk = false;
    buf3 = trackGL(gl.createBuffer());
    // A NEW CONTEXT INVALIDATES EVERY OBJECT THE OLD ONE OWNED. The buffers
    // below are recreated here, but the textures are made lazily and their
    // creators both short-circuit when the handle is already set - so after a
    // renderer switch they were rebound from the dead context and silently did
    // nothing. Clearing the handles is what makes initGL safe to call twice.
    defaultSolidVisTex = null; defaultSolidVisData = null;
    standaloneVisTex = null; standaloneVisW = 0; standaloneVisH = 0; standaloneVisData = null;
    _deferVisAllocToApply = false;
    visTex = null; visW = 0; visH = 0; visData = null; visStamp = ''; visStateStamp = '';
    palTex = null; palW = 0; palH = 0;
    paperTex = null; boundPaperTex = null;
    spareMesh = null; activeCacheEntry = null; meshCacheClear(); lastFillBytes = 0; lastEdgeBytes = 0; appOwner = null; appPalSig = ''; appResized = false;
    spareTube = null; activeTubeEntry = null; tubeCacheClear(); tubeLive = null; tubeSig = null; tubeOwner = null;
    edgeCount = 0;
    residentHasContacts = false;
    residentPluginKey = '';
    bufTube = trackGL(gl.createBuffer());
    tubeCount = 0;
    zFbo = null; zTex = null; zRb = null; aoFbo = null; aoTex = null;
    aoFbo2 = null; aoTex2 = null; cTex = null; gFbo = null;
    residentStations = null;
    occW = 0; occH = 0;
    bufInk = trackGL(gl.createBuffer());
    // SIX VERTICES FROM FOUR CORNERS.
    //
    // Every instanced quad here is two triangles over four corners, and each
    // pass synthesised the six vertices from gl_VertexID - which means the
    // vertex shader runs SIX times per quad, because two of the six carry
    // distinct gl_VertexID values for the same corner and nothing can tell the
    // GPU they are the same point.
    //
    // Drawn through an index buffer, gl_VertexID is the index VALUE, so the two
    // repeats are the same vertex and the post-transform cache serves them. It
    // is four invocations per quad instead of six for one buffer of six bytes.
    // That is worth having because the cartoon draw is GEOMETRY-bound: measured
    // on 4UG0, shrinking the structure to a 144th of its screen area only takes
    // the surface pass from 11.07 ms to 8.15, so the floor is the million
    // vertex invocations and not the fragments.
    quadIdx = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIdx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,
        new Uint8Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);

    if (cv === appCv) prewarmAppProgs(opts);
    glEpoch++;
    return true;
}

function paintGPU(cv, faces, zMin, zMax, useDepth) {
    ensureLegacyProg();
    activeVX = 0; activeVY = 0; activeW = cv.width; activeH = cv.height;
    const data = new Float32Array(faces.length * 6 * 6);   // 2 triangles x 6 floats
    let o = 0;
    for (const f of faces) {
        const t = toneOf(f.q, f.c, zMin, zMax, f.real);
        const push = (p) => {
            data[o++] = p[0]; data[o++] = p[1]; data[o++] = p[2];
            data[o++] = t[0] / 255; data[o++] = t[1] / 255; data[o++] = t[2] / 255;
        };
        push(f.q[0]); push(f.q[1]); push(f.q[2]);
        push(f.q[0]); push(f.q[2]); push(f.q[3]);
    }
    setActiveViewport(0, 0, cv.width, cv.height);
    // THE CONTROL. Without the depth test WebGL draws in submission order -
    // the painter's algorithm, on the GPU. Diffing the 2D canvas against THAT
    // measures rasterisation alone (fill rules, antialiasing at every face
    // edge); diffing it against the depth-tested pass measures rasterisation
    // AND ordering. The difference between the two is the ordering.
    if (useDepth) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); }
    else gl.disable(gl.DEPTH_TEST);
    // ...and the frame is cleared to the paper, not to white. The GPU canvas is
    // blitted over whatever the app painted, so a white clear paints a white
    // square over a black page.
    clearToPaper();
    gl.clearDepth(1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    const stride = 6 * 4;
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(locZ);
    gl.vertexAttribPointer(locZ, 1, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(locCol);
    gl.vertexAttribPointer(locCol, 3, gl.FLOAT, false, stride, 12);
    gl.uniform2f(gl.getUniformLocation(prog, 'uSize'), cv.width, cv.height);
    gl.uniform2f(gl.getUniformLocation(prog, 'uZRange'), zMin, zMax);
    gl.drawArrays(gl.TRIANGLES, 0, faces.length * 6);
}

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
function unproject(p, scale) {
    // z survives projection untouched, so the perspective factor that scaled x
    // and y is recoverable from it and divides straight back out. Under ortho
    // pe is 1 and this is the old expression exactly.
    //
    // The centre is the CAPTURE viewport's, not the canvas's - the prims were
    // projected about the middle of the wide one.
    const z = p[2];
    const fl = focalLength();
    const pe = isPersp() ? fl / Math.max(0.1, fl - z) : 1;
    const k = scale * pe;
    return [(p[0] - capW / 2) / k, (capH / 2 - p[1]) / k, z];
}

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

// THE VIEW IS ONE ACCUMULATED MATRIX, not a pair of Euler angles - the same way
// core/mol.js keeps `viewerState.rotation`. Yaw-and-pitch was fine for
// stepping to a named angle in a measurement, and wrong the moment a person
// dragged it: once pitched, a horizontal drag turns the model about the WORLD y
// axis rather than about the screen's vertical, so the structure rolls under
// the cursor and gimbal-locks looking down the axis.
//
// glRotX and glRotY are byte for byte the app's rotationMatrixX and
// rotationMatrixY, and the accumulation below is its update, so a drag here
// feels like a drag there.
//
// THE COPY STAYS, and it is named differently on purpose. This file is loaded ON
// ITS OWN by four GPU tests, so it cannot reach into core/mol.js for two
// three-line helpers - and sharing the app's NAMES made it the one file in the
// tree whose wrapper was load-bearing for parsing: concatenated into a bundle,
// `rotationMatrixX` was declared twice and the whole thing was a SyntaxError.
// Six duplicated lines under their own names cost less than either fix.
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
function rotateView(dx, dy) {
    if (dy !== 0) viewRot = matMul(glRotX(dy * 0.01), viewRot);
    if (dx !== 0) viewRot = matMul(glRotY(dx * 0.01), viewRot);
}
// For a page that still wants to step to a named angle - the lab's yaw slider,
// and every measurement taken through it.
function setViewYawPitch(yawDeg, pitchDeg2) { viewRot = rotYawPitch(yawDeg, pitchDeg2); }

// ZOOM IS A VIEW PARAMETER, so it must not rebuild the mesh. Under an
// orthographic camera zooming scales x and y and leaves depth ordering
// untouched, which is exactly one multiplier on uScale in the shader - the
// resident buffer is unaffected and a zoom costs the same as a rotation.
//
// The MESH IS ALWAYS CAPTURED AT ZOOM 1 for that to hold: `capture` renders
// through the 2D renderer to get its prims, and its `_viewScale` would
// otherwise already carry the zoom, which the shader would then apply a second
// time. `capturing` is the flag that keeps the two apart.
// THE CAMERA. `ortho` is the app's 0..1 slider and the renderer's own test is
// `persp = ortho < 1`, so anything below 1 is a perspective view - and the app
// SHIPS at 0.5. The focal length is viewerState.focalLength.
//
// Perspective was assumed to be out of reach here because the resident mesh is
// recovered by inverting the projection. It is not: `project` returns
// [x, y, z, pe] and carries z through UNCHANGED, so pe = fl / (fl - z) is
// recoverable at every captured point and divides straight back out. What
// perspective really changes is the VIEW VECTOR - (0,0,1) everywhere under
// ortho, normalize(-x, -y, fl - z) per point otherwise - which is what oB, oT
// and oN are dotted against. oLb and oLn use the fixed light and do not move.
// FOCAL LENGTH IS WHERE THE ORTHO SLIDER'S CONTINUITY LIVES. The renderer's own
// test is just `persp = ortho < 1` - a boolean - so the slider does nothing on
// its own, and with a fixed focal length it reads as a two-position switch.
// The app maps it (src/app/main.js):
//
//   baseSize    = object.stdDev * 2.0            // stdDev is the RMS radius
//   multiplier  = 1.5 + (20.0 - 1.5) * ortho     // 1.5 near, 20 far
//   focalLength = baseSize * multiplier
//
// So it scales with the structure - a ribosome and a hexapeptide get the same
// apparent perspective at the same slider value - and approaches orthographic
// as it rises. Reproduced here rather than approximated, because the reference
// renderer is driven by the same number and any disagreement shows up as the
// two projecting differently.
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
function setFocalLength(v) {
    flOverride = (typeof v === 'number' && isFinite(v) && v > 0) ? v : 0;
}
function focalLength() {
    if (flOverride) return flOverride;
    const o = Math.max(0, Math.min(1, orthoAmount()));
    return sceneStdDev * STD_DEV_MULT
        * (PERSPECTIVE_MIN_MULT + (PERSPECTIVE_MAX_MULT - PERSPECTIVE_MIN_MULT) * o);
}
const isPersp = () => orthoAmount() < 1;
function orthoAmount() { return orthoVal; }
// The view vector at a point, in view space - the renderer's own expression.
function viewVecAt(v) {
    if (!isPersp()) return [0, 0, 1];
    const d = [-v[0], -v[1], focalLength() - v[2]];
    const m = len3(d[0], d[1], d[2]) || 1;
    return [d[0] / m, d[1] / m, d[2] / m];
}

// NOTHING IS CULLED WHILE CAPTURING. The 2D renderer drops what falls outside
// its viewport, which is right for painting a frame and wrong for harvesting
// geometry: the mesh would hold only what was on screen at the capture view,
// and turning it afterwards opens holes where side chains used to be - atoms
// winking in and out as it rotates.
//
// `renderer._noViewCull` (cartoon/geom.js) switches that off at the source,
// which beats capturing into an oversized viewport: no second set of
// dimensions to thread through unproject, and no scale arithmetic to keep in
// step.
// INERTIA, with the app's own numbers (core/mol.js): velocity smoothed at
// 0.5 while dragging, then applied per frame as rotationMatrix*(v * 0.005) and
// damped by 0.95 until it drops under 1e-4.
//
// Whether to run it at all is decided by MEASURED FRAME COST, not by the size
// of the structure - the same call cartoon/geom.js makes for its gesture ink
// degrade, and for the same reason it gives there: a segment count is a bad
// proxy, because it knows nothing about canvas size, detail or the machine. A
// throw that stutters is worse than no throw.
let spinX = 0;
let spinY = 0;
let spinRAF = 0;
const SPIN_SMOOTH = 0.5;
const SPIN_STEP = 0.005;
const SPIN_DAMP = 0.95;
const SPIN_STOP = 0.0001;
const SPIN_BUDGET_MS = 25;

function noteDragVelocity(dx, dy, dtMs) {
    if (!(dtMs > 0)) return;
    spinX = spinX * (1 - SPIN_SMOOTH) + ((dx / dtMs) * 20) * SPIN_SMOOTH;
    spinY = spinY * (1 - SPIN_SMOOTH) + ((dy / dtMs) * 20) * SPIN_SMOOTH;
}

function stopInertia() {
    spinX = 0;
    spinY = 0;
    if (spinRAF) cancelAnimationFrame(spinRAF);
    spinRAF = 0;
}

// ONE STEP, callable on its own. Split out from the loop so the physics can be
// exercised without requestAnimationFrame - which never fires in a backgrounded
// tab, so a test that drives it through the loop proves nothing about the
// damping and everything about whether the window had focus.
// Returns true while the throw is still alive.
function inertiaStep(draw) {
    let moved = false;
    if (Math.abs(spinX) > SPIN_STOP) {
        viewRot = matMul(glRotY(spinX * SPIN_STEP), viewRot);
        spinX *= SPIN_DAMP;
        moved = true;
    } else spinX = 0;
    if (Math.abs(spinY) > SPIN_STOP) {
        viewRot = matMul(glRotX(spinY * SPIN_STEP), viewRot);
        spinY *= SPIN_DAMP;
        moved = true;
    } else spinY = 0;
    if (!moved) return false;
    const cost = draw();
    // Bow out of a throw this machine cannot carry smoothly.
    if (typeof cost === 'number' && cost > SPIN_BUDGET_MS) { stopInertia(); return false; }
    return true;
}

// `draw` repaints and returns how long it took, in ms.
function startInertia(draw) {
    if (spinRAF) cancelAnimationFrame(spinRAF);
    const step = () => {
        spinRAF = 0;
        if (inertiaStep(draw)) spinRAF = requestAnimationFrame(step);
    };
    spinRAF = requestAnimationFrame(step);
}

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
function ensurePaperTexture() {
    if (paperTex) return paperTex;
    paperTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, paperTex);
    const C = window.py2dmolCartoon;
    const tile = (C && C.paperTile) ? C.paperTile(paperCache) : null;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (tile) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tile);
    } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA,
            gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    // GRAIN_SCALE is 0.4, so the tile is MINIFIED - 128 texels into 51 pixels.
    // Point sampling that is aliasing, and aliasing on a noise texture shimmers
    // under rotation, which is the one thing paper must not do. The 2D path
    // gets the same filtering free from the browser's pattern minification.
    // ...and NOT by mipmapping it. That was the first attempt and it deletes the
    // effect: the tooth is a ~3 px cluster on a 128 px tile, which GRAIN_SCALE
    // 0.4 lands at about 1.2 screen pixels, so the mip the GPU picks averages
    // exactly the octave the paper is made of. What survives is the tile's MEAN,
    // 232/255, applied uniformly - a flat 5% darkening over the whole drawing
    // and no grain at all, which is precisely how it looked.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return paperTex;
}
// Bind the paper and hand a program the three numbers that place it. `amount`
// is the style's 0..1 pencil; the shader wants it already multiplied by
// PENCIL_STRENGTH, the same 0.54 the canvas puts in globalAlpha.
function bindPaper(prg, cv, amount) {
    const C = window.py2dmolCartoon;
    const K = (C && C.PENCIL) || { STRENGTH: 0.54, GRAIN_SCALE: 0.4 };
    const cl = getCommonULocs(prg);
    const pAmt = Math.max(0, Math.min(1, amount || 0)) * K.STRENGTH;
    setU1f(prg, 20, cl.uPencil, pAmt);
    if (!paperTex || boundPaperTex !== paperTex) {
        gl.activeTexture(gl.TEXTURE2);
        const pt = ensurePaperTexture();
        boundPaperTex = pt;
        gl.bindTexture(gl.TEXTURE_2D, pt);
        gl.activeTexture(gl.TEXTURE0);
    }
    setU1i(prg, 16, cl.uPaperTex, 2);
    setU2f(prg, 17, cl.uPaperSize, activeW || cv.width, activeH || cv.height);
    setU1f(prg, 19, cl.uGrainK, K.GRAIN_SCALE);
}

function makeDefaultVisData(texels, cover = 255) {
    const out = new Uint8Array(texels * 2);
    for (let i = 0; i < texels; i++) out[i * 2] = cover;
    out._hasPartialFade = (cover > 0 && cover < 255);
    return out;
}

function visHasPartialFade() {
    return !!(visData && !visData._isDefaultSolid && visData._hasPartialFade);
}

function canUseCleanCartoon(wantAO) {
    return softwareGL && !wantAO && clipPlaneCount <= 0 && clipNear <= clipFar && !visHasPartialFade();
}

function initVisTexStorageFor(tex, w, h, data) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, w, h, 0, gl.RG, gl.UNSIGNED_BYTE, data);
}

function ensureDefaultSolidVisTex() {
    if (!gl) return null;
    if (defaultSolidVisTex && isLiveGL(defaultSolidVisTex) && defaultSolidVisData) {
        return defaultSolidVisTex;
    }
    defaultSolidVisData = new Uint8Array([255, 0]);
    defaultSolidVisData._isDefaultSolid = true;
    defaultSolidVisData._hasPartialFade = false;
    defaultSolidVisTex = trackGL(gl.createTexture());
    initVisTexStorageFor(defaultSolidVisTex, 1, 1, defaultSolidVisData);
    return defaultSolidVisTex;
}

function ensureVisTexture(n) {
    if (_deferVisAllocToApply || !gl) return;
    const w = Math.min(4096, Math.max(1, n));
    const h = Math.ceil(n / w) || 1;
    if (standaloneVisTex && isLiveGL(standaloneVisTex) && standaloneVisW === w && standaloneVisH === h && standaloneVisData) {
        visTex = standaloneVisTex; visW = w; visH = h; visData = standaloneVisData;
        return;
    }
    standaloneVisW = w; standaloneVisH = h;
    standaloneVisData = makeDefaultVisData(w * h, 255);
    standaloneVisData._isDefaultSolid = true;
    if (!standaloneVisTex || !isLiveGL(standaloneVisTex)) standaloneVisTex = trackGL(gl.createTexture());
    initVisTexStorageFor(standaloneVisTex, w, h, standaloneVisData);
    visTex = standaloneVisTex; visW = w; visH = h; visData = standaloneVisData;
    visStamp = ''; visStateStamp = '';
}

function ensureWritableStandaloneVis() {
    if (!gl) return false;
    if (standaloneVisTex && isLiveGL(standaloneVisTex) && standaloneVisData && visTex === standaloneVisTex) {
        return true;
    }
    const nRaw = (resMap && resMap.nBase) || (visW * visH) || 1;
    const w = Math.min(4096, Math.max(1, nRaw));
    const h = Math.ceil(nRaw / w) || 1;
    const prevData = visData;
    standaloneVisW = w; standaloneVisH = h;
    if (prevData && !prevData._isDefaultSolid && prevData.length === w * h * 2) {
        standaloneVisData = new Uint8Array(prevData);
        standaloneVisData._hasPartialFade = !!prevData._hasPartialFade;
    } else {
        standaloneVisData = makeDefaultVisData(w * h, 255);
    }
    standaloneVisData._isDefaultSolid = false;
    if (!standaloneVisTex || !isLiveGL(standaloneVisTex)) standaloneVisTex = trackGL(gl.createTexture());
    initVisTexStorageFor(standaloneVisTex, w, h, standaloneVisData);
    visTex = standaloneVisTex; visW = w; visH = h; visData = standaloneVisData;
    return true;
}

// THE EDIT. Show, hide, or GHOST one residue's geometry without touching the
// mesh. The texel is a coverage (R) + state bitmask (G): 0 hides, 255 draws
// solid, and everything between is dropped through ordered dither. See VS3D.
/**
 * Standalone visibility/opacity helpers for the shared standalone visibility texture.
 * Note: managed `MolRenderer` frames overwrite this texture on the next `applyResidueOpacity`
 * call; for managed viewers, use `renderer.setResidueOpacity(...)` instead.
 */
function setResidueVisible(idx, on) {
    setResidueCover(idx, on ? 255 : 0);
}
function setResidueOpacity(idx, alpha) {
    const a = Math.max(0, Math.min(1, +alpha));
    setResidueCover(idx, Math.round(a * 255));
}
function setResidueCover(idx, v) {
    if (!ensureWritableStandaloneVis()) return;
    const texels = visData ? (visData.length >> 1) : 0;
    if (!visData || idx < 0 || idx >= texels) return;
    if (visData[idx * 2] === v) return;
    visData._isDefaultSolid = false;
    visData[idx * 2] = v;
    if (v > 0 && v < 255) {
        visData._hasPartialFade = true;
    } else if (visData._hasPartialFade) {
        let partial = false;
        for (let i = 0; i < texels; i++) {
            const c = visData[i * 2];
            if (c > 0 && c < 255) { partial = true; break; }
        }
        visData._hasPartialFade = partial;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, visTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, idx % visW, Math.floor(idx / visW), 1, 1,
        gl.RG, gl.UNSIGNED_BYTE, visData.subarray(idx * 2, idx * 2 + 2));
}
function setAllResiduesVisible(on) {
    setAllResiduesCover(on ? 255 : 0);
}
function setAllResiduesOpacity(alpha) {
    setAllResiduesCover(Math.round(Math.max(0, Math.min(1, +alpha)) * 255));
}
function setAllResiduesCover(v) {
    if (!ensureWritableStandaloneVis() || !visData) return;
    visData._isDefaultSolid = false;
    visData._hasPartialFade = (v > 0 && v < 255);
    const texels = visData.length >> 1;
    for (let i = 0; i < texels; i++) visData[i * 2] = v;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, visTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, visW, visH, gl.RG, gl.UNSIGNED_BYTE, visData);
}

let visStamp = '';
let visStateStamp = '';
let visStateUploads = 0;

function getOrAllocRendererVisSlot(renderer, w, h) {
    let slot = rendererVisSlots.get(renderer);
    let created = false;
    if (!slot || !isLiveGL(slot.tex) || slot.w !== w || slot.h !== h) {
        if (slot && slot.tex && isLiveGL(slot.tex)) dropGLTex(slot.tex);
        const tex = trackGL(gl.createTexture());
        const data = makeDefaultVisData(w * h, 255);
        initVisTexStorageFor(tex, w, h, data);
        if (!slot) {
            slot = {
                tex, data, w, h, ver: -1, sVer: -1, mapSz: -1, obj: '', nRaw: 0,
                shownRef: null, shownSize: -1, layoutSig: '', countedEpoch: -1,
            };
            rendererVisSlots.set(renderer, slot);
        } else {
            if (visSlotRegistry) visSlotRegistry.unregister(slot);
            slot.tex = tex; slot.data = data; slot.w = w; slot.h = h;
            slot.ver = -1; slot.sVer = -1; slot.mapSz = -1; slot.obj = ''; slot.nRaw = 0;
            slot.shownRef = null; slot.shownSize = -1; slot.layoutSig = '';
        }
        if (slot.countedEpoch !== glEpoch) {
            visSlotCount++;
            slot.countedEpoch = glEpoch;
        }
        if (visSlotRegistry) visSlotRegistry.register(renderer, { tex, epoch: glEpoch }, slot);
        created = true;
    }
    return { slot, created };
}

function writeRendererVisSlot(slot, hs, map, useState) {
    const data = slot.data;
    const texels = data.length >> 1;
    const dimUnmarked = !!(useState && hs.dimUnmarked);
    const dimCover = (useState && typeof hs.dimCover === 'number')
        ? Math.round(Math.max(0, Math.min(1, hs.dimCover)) * 255)
        : 255;
    const baseCover = dimUnmarked ? dimCover : 255;
    const baseState = dimUnmarked ? 1 : 0;
    for (let i = 0; i < texels; i++) {
        data[i * 2] = baseCover;
        data[i * 2 + 1] = baseState;
    }
    if (map && map.size) {
        for (const [idx, a] of map) {
            if (idx >= 0 && idx < texels) {
                data[idx * 2] = Math.round(Math.max(0, Math.min(1, +a)) * 255);
            }
        }
    }
    if (useState) {
        if (hs.dimmed) {
            for (const idx of hs.dimmed) {
                if (idx >= 0 && idx < texels) {
                    data[idx * 2 + 1] |= 1;
                    if (typeof hs.dimCover === 'number' && (!map || !map.has(idx))) {
                        data[idx * 2] = dimCover;
                    }
                }
            }
        }
        if (hs.selected) {
            for (const idx of hs.selected) {
                if (idx >= 0 && idx < texels) {
                    data[idx * 2 + 1] = (data[idx * 2 + 1] & ~1) | 2;
                    if (!map || !map.has(idx)) data[idx * 2] = 255;
                }
            }
        }
        if (hs.hovered) {
            for (const idx of hs.hovered) {
                if (idx >= 0 && idx < texels) {
                    data[idx * 2 + 1] = (data[idx * 2 + 1] & ~1) | 4;
                    if (!map || !map.has(idx)) data[idx * 2] = 255;
                }
            }
        }
        visStateUploads++;
    }
    let partialFade = false;
    for (let i = 0; i < texels; i++) {
        const cvByte = data[i * 2];
        if (cvByte > 0 && cvByte < 255) { partialFade = true; break; }
    }
    data._isDefaultSolid = false;
    data._hasPartialFade = partialFade;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, slot.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, slot.w, slot.h, gl.RG, gl.UNSIGNED_BYTE, data);
}

function applyResidueOpacity(renderer, nBaseHint) {
    if (!gl) return;
    const ver = (renderer && renderer._opacityVersion) || 0;
    const sVer = (renderer && renderer._highlightStateVersion) || 0;
    const hs = (renderer && renderer._highlightState) || null;
    const map = (renderer && typeof renderer.drawnOpacity === 'function')
        ? renderer.drawnOpacity() : null;
    const mapSz = map ? map.size : 0;
    const useState = !!(hs && (hs.dimUnmarked || hs.dimmed || hs.selected || hs.hovered));
    if (!renderer) {
        if (visData && visData._isDefaultSolid && ver === 0 && mapSz === 0 && !useState) return;
        return;
    }
    if (mapSz === 0 && !useState) {
        const defTex = ensureDefaultSolidVisTex();
        visTex = defTex;
        visW = 1;
        visH = 1;
        visData = defaultSolidVisData;
        return;
    }
    const nRaw = nBaseHint || (resMap && resMap.nBase) || (renderer.coords ? renderer.coords.length : 1) || 1;
    const w = Math.min(4096, Math.max(1, nRaw));
    const h = Math.ceil(nRaw / w) || 1;
    const obj = renderer.currentObjectName || '';
    const shownRef = renderer.shownObjects || null;
    const shownSize = shownRef ? shownRef.size : -1;
    const ms = renderer.multiState;
    let layoutSig = '';
    if (ms && ms.enabled && Array.isArray(ms.sourceOffsets) && ms.sourceOffsets.length > 0) {
        const sn = ms.sourceNames;
        const so = ms.sourceOffsets;
        for (let i = 0; i < so.length; i++) {
            layoutSig += (i ? '|' : '') + (sn && sn[i] !== undefined ? sn[i] : '') + ':' + so[i];
        }
    }
    const { slot, created } = getOrAllocRendererVisSlot(renderer, w, h);
    if (created || slot.ver !== ver || slot.sVer !== sVer || slot.mapSz !== mapSz
        || slot.obj !== obj || slot.nRaw !== nRaw || slot.shownRef !== shownRef
        || slot.shownSize !== shownSize || slot.layoutSig !== layoutSig) {
        writeRendererVisSlot(slot, hs, map, useState);
        slot.ver = ver;
        slot.sVer = sVer;
        slot.mapSz = mapSz;
        slot.obj = obj;
        slot.nRaw = nRaw;
        slot.shownRef = shownRef;
        slot.shownSize = shownSize;
        slot.layoutSig = layoutSig;
        visStamp = 'v';
        visStateStamp = 's';
    }
    visTex = slot.tex;
    visW = slot.w;
    visH = slot.h;
    visData = slot.data;
}

function uploadStateUniforms(prg, renderer, norm255) {
    const cl = getCommonULocs(prg);
    const hs = renderer && renderer._highlightState;
    const on = !!(hs && (hs.dimUnmarked || hs.dimmed || hs.selected || hs.hovered));
    setU1f(prg, 3, cl.uStateOn, on ? 1 : 0);
    if (!on) return;
    const k = norm255 ? 1 / 255 : 1;
    const hv = hs.hoverColor || [245, 194, 66, 0.92];
    const sv = hs.selectColor || [96, 178, 255, 0.85];
    const dv = hs.dimColor || [120, 128, 142, 0.52];
    setU4f(prg, 4, cl.uHoverTint,
        hv[0] * k, hv[1] * k, hv[2] * k, typeof hv[3] === 'number' ? hv[3] : 0.92);
    setU4f(prg, 8, cl.uSelectTint,
        sv[0] * k, sv[1] * k, sv[2] * k, typeof sv[3] === 'number' ? sv[3] : 0.85);
    setU4f(prg, 12, cl.uDimTint,
        dv[0] * k, dv[1] * k, dv[2] * k, typeof dv[3] === 'number' ? dv[3] : 0.52);
}

// THE PALETTE, as a texture. Three texels per segment - its own colour and the
// two half-bond colours element colouring supplies - so repainting the whole
// structure is one upload of a few kilobytes against a mesh that never moves.
let palTex = null;
let palW = 0;
let palH = 0;
let palScratch = null;
function setPalette(cols) {
    if (!gl || !cols) return;
    activeCacheEntry = null;
    const n = cols.length;
    const need = n * 3;
    const w = Math.min(4096, Math.max(1, need));
    const h = Math.ceil(need / w) || 1;
    const byteLen = w * h * 4;
    if (!palScratch || palScratch.length < byteLen) {
        palScratch = new Uint8Array(byteLen);
    }
    const data = palScratch.subarray(0, byteLen);
    data.fill(0);
    const put = (i, c) => {
        if (!c) return;
        data[i * 4] = c.r; data[i * 4 + 1] = c.g; data[i * 4 + 2] = c.b; data[i * 4 + 3] = 255;
    };
    const halves = cols.halves || null;
    for (let i = 0; i < n; i++) {
        put(i * 3, cols[i]);
        const hv = halves && halves[i];
        // absent halves fall back to the segment's own colour, so a face that
        // asks for one always reads something sensible
        put(i * 3 + 1, (hv && hv.a) || cols[i]);
        put(i * 3 + 2, (hv && hv.b) || cols[i]);
    }
    // Copy-on-write: never overwrite a palette texture still referenced by a cached mesh.
    if (palTex && isCachedHandle('glPalTex', palTex)) {
        palTex = trackGL(gl.createTexture());
        palW = 0; palH = 0;
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, palTex || (palTex = trackGL(gl.createTexture())));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (palW !== w || palH !== h) {
        palW = w; palH = h;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    }
    gl.activeTexture(gl.TEXTURE0);
}

let showRibbon = true;
let showSticks = true;
function setVisible(o) {
    if (o.ribbon !== undefined) showRibbon = !!o.ribbon;
    if (o.sticks !== undefined) showSticks = !!o.sticks;
}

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
function modelCenterInto(renderer, out) {
    const o = (renderer && renderer.objectsData && renderer.objectsData[renderer.currentObjectName]);
    if (o && o.center && o.center.length >= 3) {
        out[0] = o.center[0]; out[1] = o.center[1]; out[2] = o.center[2];
        return out;
    }
    if (renderer && renderer._computeViewCentre) {
        const c = renderer._computeViewCentre(o);
        if (c) { out[0] = c.x; out[1] = c.y; out[2] = c.z; return out; }
    }
    out[0] = 0; out[1] = 0; out[2] = 0;
    return out;
}
function modelCenterOf(renderer) {
    const a = [0, 0, 0];
    return modelCenterInto(renderer, a);
}

const _viewShiftScratch = [0, 0, 0];
function setViewTransform(mul, shift) {
    viewScaleMul = (typeof mul === 'number' && isFinite(mul) && mul > 0) ? mul : 1;
    if (shift) {
        _viewShiftScratch[0] = shift[0];
        _viewShiftScratch[1] = shift[1];
        _viewShiftScratch[2] = shift[2];
    } else {
        _viewShiftScratch[0] = 0; _viewShiftScratch[1] = 0; _viewShiftScratch[2] = 0;
    }
    viewShift = _viewShiftScratch;
}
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
function setClipSlab(near, far, fade) {
    clipNear = (typeof near === 'number' && isFinite(near)) ? near : 0;
    clipFar = (typeof far === 'number' && isFinite(far)) ? far : 0;
    clipFade = (typeof fade === 'number' && isFinite(fade) && fade > 0) ? fade : 0;
}
function setClipPlanes(planesView) {
    if (!Array.isArray(planesView) || !planesView.length) {
        clipPlaneCount = 0;
        clipPlanesMeta.length = 0;
        return;
    }
    const n = Math.min(4, planesView.length);
    clipPlaneCount = n;
    clipPlanesArr.fill(0);
    for (let i = 0; i < n; i++) {
        const p = planesView[i];
        const v = (p && p.v) ? p.v : p;
        const a0 = Number(v[0]) || 0;
        const a1 = Number(v[1]) || 0;
        const a2 = Number(v[2]) || 0;
        const a3 = Number(v[3]) || 0;
        clipPlanesArr[i * 4] = a0;
        clipPlanesArr[i * 4 + 1] = a1;
        clipPlanesArr[i * 4 + 2] = a2;
        clipPlanesArr[i * 4 + 3] = a3;
        const slot = _clipPlaneMetaPool[i];
        slot.v[0] = a0; slot.v[1] = a1; slot.v[2] = a2; slot.v[3] = a3;
        slot.cap = p && p.cap !== undefined ? p.cap : 'planar';
        slot.capColor = p && p.capColor !== undefined ? p.capColor : null;
        clipPlanesMeta[i] = slot;
    }
    clipPlanesMeta.length = n;
}
// ...and onto whichever program is about to draw.
function uploadClip(prog, clipScale) {
    const cl = getCommonULocs(prog);
    setU1f(prog, 0, cl.uClipNear, clipNear);
    setU1f(prog, 1, cl.uClipFar, clipFar);
    setU1f(prog, 2, cl.uClipFade, clipFade);
    if (cl.uClipPlaneCount !== null) setU1i(prog, 64, cl.uClipPlaneCount, clipPlaneCount);
    if (clipPlaneCount > 0) {
        if (cl.uClipPlanes !== null) gl.uniform4fv(cl.uClipPlanes, clipPlanesArr);
        if (cl.uClipView !== null) {
            const sc = (typeof clipScale === 'number' && clipScale > 0) ? clipScale : drawScale();
            setU4f(prog, 65, cl.uClipView, activeW, activeH, sc, isPersp() ? focalLength() : 0);
        }
    }
}

let viewZoom = 1;
let capturing = false;
const currentZoom = () => (capturing ? 1 : viewZoom);
function setZoom(z) { viewZoom = Math.max(0.15, Math.min(12, z)); }
// The lab's slider has a range; the app's zoom does not, and clamping it would
// silently disagree with the 2D path at either end.
function setZoomExact(z) { viewZoom = (typeof z === 'number' && z > 0) ? z : 1; }
function zoomBy(f) { setZoom(viewZoom * f); }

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
    dotv, len3, matT, negOf, stickFaceNormalInto, unproject, viewVecAt,
    apply, applyInto, isPersp, focalLength, setOrtho, currentRot,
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
function _ribbonHdrHash(nF, prm) {
    let h = 2166136261 >>> 0;
    const mix = (v) => {
        const q = Math.round(v * 1000) | 0;
        h ^= q & 255; h = Math.imul(h, 16777619) >>> 0;
        h ^= (q >>> 8) & 255; h = Math.imul(h, 16777619) >>> 0;
        h ^= (q >>> 16) & 255; h = Math.imul(h, 16777619) >>> 0;
    };
    mix(nF);
    if (prm) {
        if (typeof prm.ortho === 'number') mix(prm.ortho);
        mix(prm.rich ? 1 : 0);
        mix(prm.ink ? 1 : 0);
        if (typeof prm.creaseDeg === 'number') mix(prm.creaseDeg);
        if (prm.frame === 'welded') mix(1); else mix(2);
    }
    return h >>> 0;
}

function ribbonHashOf(faces, scale, prm) {
    const nF = faces ? faces.length : 0;
    let h = _ribbonHdrHash(nF, prm);
    if (!nF) return h >>> 0;
    const VR = currentRot();
    const inv = matT(VR);
    const i00 = inv[0][0]; const i01 = inv[0][1]; const i02 = inv[0][2];
    const i10 = inv[1][0]; const i11 = inv[1][1]; const i12 = inv[1][2];
    const i20 = inv[2][0]; const i21 = inv[2][1]; const i22 = inv[2][2];
    const dMx = currentCapCentre[0] - currentModelCenter[0];
    const dMy = currentCapCentre[1] - currentModelCenter[1];
    const dMz = currentCapCentre[2] - currentModelCenter[2];
    const fl = focalLength();
    const persp = isPersp();
    const w2 = capW * 0.5;
    const h2 = capH * 0.5;
    const invScale = 1 / scale;
    const invSFl = 1 / (scale * fl);
    // ...the inner loop, written out: no closure call, multiply only.
    for (let i = 0; i < nF; i++) {
        const f = faces[i];
        const q = f.q;
        const p0 = q[0];
        const p2 = q[2] || p0;

        const z0 = p0[2];
        const invK0 = persp ? Math.max(0.1, fl - z0) * invSFl : invScale;
        const x0 = (p0[0] - w2) * invK0;
        const y0 = (h2 - p0[1]) * invK0;
        const m0x = i00 * x0 + i01 * y0 + i02 * z0 + dMx;
        const m0y = i10 * x0 + i11 * y0 + i12 * z0 + dMy;
        const m0z = i20 * x0 + i21 * y0 + i22 * z0 + dMz;

        const z2 = p2[2];
        const invK2 = persp ? Math.max(0.1, fl - z2) * invSFl : invScale;
        const x2 = (p2[0] - w2) * invK2;
        const y2 = (h2 - p2[1]) * invK2;
        const m2x = i00 * x2 + i01 * y2 + i02 * z2 + dMx;
        const m2y = i10 * x2 + i11 * y2 + i12 * z2 + dMy;

        h = (Math.imul(h, 31) + ((m0x * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + ((m0y * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + ((m0z * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + ((m2x * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + ((m2y * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + (f.c ? (f.c.r | 0) : 0)) | 0;
        h = (Math.imul(h, 31) + ((f.res || 0) | 0)) | 0;
        h = (Math.imul(h, 31) + (f.two ? 1 : 0)) | 0;
    }
    return h >>> 0;
}

/**
 * THE MESH AS STATIONS AND INDICES, which is what the card would be handed.
 *
 * Two arrays instead of one:
 *
 *   stations  four RGBA texels each - (mid, halfW), (ub, halfT), (wa, -), (tv, -)
 *             in MODEL space. This is the only part that moves when a
 *             trajectory does, and it is what a frame would upload.
 *   faces     two floats each - the near station's GLOBAL index, and which of
 *             the four surfaces. Topology: it does not change while the fold
 *             does not - which is what a trajectory of one molecule is.
 *
 * 🔴 THE ORDER IS facesOf's ORDER, EXACTLY, and it has to be: the flags, the
 * colour and the palette slot stay in the instance row facesOf already builds,
 * so row i of that array and row i of this one must describe the same face. The
 * caps are emitted first for the same reason - facesOf pushes them before the
 * quad loop.
 *
 * 🔴 AND A PRIM WITHOUT A FRAME IS SKIPPED, NOT GUESSED. `ub`, `wa`, `tv` and
 * `half` arrive only when the renderer sets _frameProbe, and `mid` only with
 * _traceProbe. Without them a station cannot be described at all, so this
 * returns null rather than a table with holes in it - a hole would draw as a
 * face collapsed onto the origin, which is a spike through the middle of the
 * structure and reads as a geometry bug rather than a missing input.
 */
function stationMeshOf(prims, trace, rot, centre, rich, liveCentre) {
    // 🔴 WRITTEN INTO TYPED ARRAYS THAT SURVIVE THE FRAME, not pushed into JS
    // ones and copied. A 5,000-residue chain has 34,555 stations, so the plain
    // version pushed 553,000 numbers a frame, then allocated a Float32Array and
    // copied all of them - 12.4% of a step in stationMeshOf and a good part of
    // the 8.2% the garbage collector took beside it. The shape does not change
    // while the topology holds, which is the condition the whole path already
    // requires, so the buffers are grown once and reused.
    const scratch = stationScratch;
    let so = 0; let fo = 0; let po = 0;
    let missing = 0;
    // 🔴 AND WHY, NOT JUST HOW MANY. A prim without a station is a prim whose
    // faces land in the tail, and a tail inside the ribbon part declines the
    // fast path for the WHOLE structure - so "9 missing" is the start of a
    // question and these three counters are the answer to it. Static 1EHZ was
    // diagnosed with exactly this.
    const why = { noFrame: 0, noCentre: 0, badStation: 0 };
    const room = (need) => {
        if (scratch.stations.length < need) {
            const grown = new Float32Array(Math.max(need, scratch.stations.length * 2));
            grown.set(scratch.stations);
            scratch.stations = grown;
        }
    };
    const faceRoom = (need) => {
        if (scratch.faceStation.length < need) {
            const n2 = Math.max(need, scratch.faceStation.length * 2);
            for (const k of ['faceStation', 'faceSurf', 'facePiece']) {
                const grown = new Float32Array(n2);
                grown.set(scratch[k]);
                scratch[k] = grown;
            }
        }
    };
    const pieceRoom = (need) => {
        if (scratch.pieces.length < need) {
            const grown = new Float32Array(Math.max(need, scratch.pieces.length * 2));
            grown.set(scratch.pieces);
            scratch.pieces = grown;
        }
    };
    // 🔴 THE CAPTURE IS IN ROTATED SPACE AND THE MESH IS NOT. geom.js says so
    // where it builds the frame probe - "ROTATED space, like everything else
    // here; the consumer un-rotates" - and buildMeshPart duly un-rotates every
    // frame it reads. A station table that skipped that would bake the view the
    // capture happened at into the geometry: right until the model turns, and
    // then wrong in a way that reads as the lighting coming unstuck rather than
    // as a bad table. The rotation is orthonormal, so its inverse is its
    // transpose.
    // 🔴 THE TRANSPOSE, AND IT IS READ COLUMN-WISE. mol.js's _storeRibbonTrace
    // un-rotates the centre line with m[0][0]*p[0] + m[1][0]*p[1] + ... - the
    // COLUMNS - and the frames have to travel the same way or the table holds a
    // centre line in one space and a frame in another. Written row-wise first,
    // which is the rotation applied FORWARD: every face came out 0.9-3.3 A
    // adrift, evenly across all four surfaces and unfixable by any per-axis
    // scale, which is what a residual rotation looks like and what told us it
    // was one.
    // 🔴 AND THE VIEW CENTRE COMES BACK OFF. _storeRibbonTrace ADDS it when it
    // un-rotates - the trace is for the selection halo, which wants world
    // coordinates - while the mesh buildMeshPart uploads does not carry it. A
    // table built without this is the right geometry about the wrong origin,
    // 30 A out on this structure, and it is a CONSTANT, so it survives every
    // check that looks at shape and none that looks at position.
    const C = centre || { x: 0, y: 0, z: 0 };
    const Cx = C.x !== undefined ? C.x : (C[0] !== undefined ? C[0] : 0);
    const Cy = C.y !== undefined ? C.y : (C[1] !== undefined ? C[1] : 0);
    const Cz = C.z !== undefined ? C.z : (C[2] !== undefined ? C[2] : 0);
    const LC = liveCentre || C;
    const Lx = LC.x !== undefined ? LC.x : (LC[0] !== undefined ? LC[0] : Cx);
    const Ly = LC.y !== undefined ? LC.y : (LC[1] !== undefined ? LC[1] : Cy);
    const Lz = LC.z !== undefined ? LC.z : (LC[2] !== undefined ? LC[2] : Cz);
    const dCx = Lx - Cx;
    const dCy = Ly - Cy;
    const dCz = Lz - Cz;
    const R = rot || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const r00 = R[0][0]; const r10 = R[1][0]; const r20 = R[2][0];
    const r01 = R[0][1]; const r11 = R[1][1]; const r21 = R[2][1];
    const r02 = R[0][2]; const r12 = R[1][2]; const r22 = R[2][2];
    const unTo = (v, out, off) => {
        const vx = v[0]; const vy = v[1]; const vz = v[2];
        out[off] = r00 * vx + r10 * vy + r20 * vz;
        out[off + 1] = r01 * vx + r11 * vy + r21 * vz;
        out[off + 2] = r02 * vx + r12 * vy + r22 * vz;
    };
    const _j0 = [0, 0, 0];
    const _jk = [0, 0, 0];
    const _jk1 = [0, 0, 0];
    let lastSegId = -1;
    let segBaseStation = 0;
    let segPieceId = 0;
    let ribPrimsSeen = 0;
    // TWO PASSES, IN THE ORDER makeResident CONCATENATES THE PARTS: all `rib`
    // prims first (group 0: backbone and nucleic base plates, which geom.js
    // emits after drawSticks), then side-chain `stickFace` and `joint` prims
    // (group 2). Walking `prims` in a single pass interleaved the side chains
    // between the backbone and the base plates, shifting every face index in
    // `SM` by the base-plate face count (336 on 1EHZ, 56 whole 6-face stick
    // boxes) relative to `groups[0].concat(groups[2])`.
    for (let pass = 0; pass < 2; pass++) {
        // Never emit a side-chain-only table if ribbon prims were dropped
        // (e.g. missing _ribbonTrace); it would match face 0 of the ribbon span.
        if (pass === 1 && ribPrimsSeen > 0 && (missing > 0 || fo === 0)) {
            return null;
        }
        for (const p of prims) {
            if (!p) continue;
            if (pass === 1 && p.kind === 'stickFace' && p.stA && p.stB) {
                if (p.segId !== lastSegId) {
                    lastSegId = p.segId;
                    segBaseStation = so / 16;
                    segPieceId = po / 8;
                    room(so + 32);
                    pieceRoom(po + 8);
                    const S = scratch.stations;
                    const PP = scratch.pieces;
                    const soA = so;
                    unTo(p.stA.mid, S, soA);
                    S[soA] += dCx; S[soA + 1] += dCy; S[soA + 2] += dCz;
                    S[soA + 3] = p.stA.hw;
                    unTo(p.stA.ub, S, soA + 4);
                    S[soA + 7] = p.stA.ht;
                    unTo(p.stA.wa, S, soA + 8);
                    S[soA + 11] = 0;
                    unTo(p.stA.tv, S, soA + 12);
                    S[soA + 15] = 0;
                    so += 16;

                    const soB = so;
                    unTo(p.stB.mid, S, soB);
                    S[soB] += dCx; S[soB + 1] += dCy; S[soB + 2] += dCz;
                    S[soB + 3] = p.stB.hw;
                    unTo(p.stB.ub, S, soB + 4);
                    S[soB + 7] = p.stB.ht;
                    unTo(p.stB.wa, S, soB + 8);
                    S[soB + 11] = 0;
                    unTo(p.stB.tv, S, soB + 12);
                    S[soB + 15] = 0;
                    so += 16;

                    const nmx = (S[soA + 4] + S[soB + 4]) * 0.5;
                    const nmy = (S[soA + 5] + S[soB + 5]) * 0.5;
                    const nmz = (S[soA + 6] + S[soB + 6]) * 0.5;
                    const nl = len3(nmx, nmy, nmz) || 1;
                    const wmx = -(S[soA + 8] + S[soB + 8]) * 0.5;
                    const wmy = -(S[soA + 9] + S[soB + 9]) * 0.5;
                    const wmz = -(S[soA + 10] + S[soB + 10]) * 0.5;
                    const wl = len3(wmx, wmy, wmz) || 1;
                    PP[po] = nmx / nl; PP[po + 1] = nmy / nl; PP[po + 2] = nmz / nl;
                    PP[po + 3] = 0;
                    PP[po + 4] = wmx / wl; PP[po + 5] = wmy / wl; PP[po + 6] = wmz / wl;
                    PP[po + 7] = 0;
                    po += 8;
                }
                faceRoom(fo + 1);
                scratch.faceStation[fo] = (p.surf === 5) ? segBaseStation + 1 : segBaseStation;
                scratch.faceSurf[fo] = p.surf;
                scratch.facePiece[fo] = segPieceId;
                fo += 1;
                continue;
            }
            if (pass === 1 && p.kind === 'joint' && p.pts && p.pts.length >= 3) {
                const pts = p.pts;
                unTo(pts[0], _j0, 0);
                _j0[0] += dCx; _j0[1] += dCy; _j0[2] += dCz;
                for (let k = 1; k + 1 < pts.length; k++) {
                    unTo(pts[k], _jk, 0);
                    _jk[0] += dCx; _jk[1] += dCy; _jk[2] += dCz;
                    unTo(pts[k + 1], _jk1, 0);
                    _jk1[0] += dCx; _jk1[1] += dCy; _jk1[2] += dCz;

                    const jStation = so / 16;
                    const jPiece = po / 8;
                    room(so + 16);
                    pieceRoom(po + 8);
                    const S = scratch.stations;
                    const PP = scratch.pieces;

                    S[so] = _j0[0]; S[so + 1] = _j0[1]; S[so + 2] = _j0[2]; S[so + 3] = 0;
                    S[so + 4] = _jk[0]; S[so + 5] = _jk[1]; S[so + 6] = _jk[2]; S[so + 7] = 0;
                    S[so + 8] = _jk1[0]; S[so + 9] = _jk1[1]; S[so + 10] = _jk1[2]; S[so + 11] = 0;
                    S[so + 12] = _j0[0]; S[so + 13] = _j0[1]; S[so + 14] = _j0[2]; S[so + 15] = 0;
                    so += 16;

                    const v1x = _jk[0] - _j0[0]; const v1y = _jk[1] - _j0[1]; const v1z = _jk[2] - _j0[2];
                    const v2x = _jk1[0] - _j0[0]; const v2y = _jk1[1] - _j0[1]; const v2z = _jk1[2] - _j0[2];
                    const nx = v1y * v2z - v1z * v2y;
                    const ny = v1z * v2x - v1x * v2z;
                    const nz = v1x * v2y - v1y * v2x;
                    const nl = len3(nx, ny, nz) || 1;
                    PP[po] = nx / nl; PP[po + 1] = ny / nl; PP[po + 2] = nz / nl;
                    PP[po + 3] = 0;
                    PP[po + 4] = 0; PP[po + 5] = 0; PP[po + 6] = 0;
                    PP[po + 7] = 0;
                    po += 8;

                    faceRoom(fo + 1);
                    scratch.faceStation[fo] = jStation;
                    scratch.faceSurf[fo] = 6;
                    scratch.facePiece[fo] = jPiece;
                    fo += 1;
                }
                continue;
            }
            if (pass !== 0 || p.kind !== 'rib' || !p.Lp) continue;
            ribPrimsSeen += 1;
        if (!p.ub || !p.wa || !p.tv || !p.half) {
            missing += 1; why.noFrame += 1; continue;
        }
        const ns = p.Lp.length;
        // THE CENTRE LINE COMES FROM THE TRACE, indexed the way
        // tests/cartoon_station.js indexes it: a piece knows which interval it
        // is in and where inside it it starts.
        const nsub = Math.round(1 / p.gsStep);
        const iv = Math.floor(p.gs0 + 1e-9);
        const a0 = Math.round((p.gs0 - iv) * nsub);
        // 🔴 THE TRACE IS THE RENDERER'S _ribbonTrace, ALREADY MODEL SPACE AND
        // ALREADY FLAT. _storeRibbonTrace un-rotates it and adds the view centre
        // back; geom's raw _traceProbe is rotated, and after a render it is
        // empty, because that is the array _storeRibbonTrace consumes.
        // 🔴 ...OR THE PRIM'S OWN, WHEN IT HAS ONE. A base plate is a rib prim
        // but it is not on the backbone curve: its centre line is the straight
        // rung from the ribbon face to the pair centre, and there is no trace
        // entry for it. geom emits those midpoints on the prim instead, in the
        // same space as the frames beside them, so both take the same un().
        // Without this a plate is skipped, lands in the tail the fast path
        // draws from the build frame, and stands still while the backbone
        // animates.
        const ownMid = p.mid;
        const cs = ownMid || (trace && trace[iv]);
        if (!cs || !cs.length) { missing += 1; why.noCentre += 1; continue; }
        const base = so / 16;
        let ok = true;
        room(so + ns * 16);
        const S = scratch.stations;
        for (let k = 0; k < ns; k++) {
            const mi = (a0 + k) * 3;
            const ub = p.ub[k]; const wa = p.wa[k]; const tv = p.tv[k];
            const hf = p.half[k];
            const haveMid = ownMid ? !!ownMid[k] : (mi + 2 < cs.length);
            if (!haveMid || !ub || !wa || !tv || !hf) { ok = false; break; }
            // The trace is model space with the view centre added back, so
            // subtracting C leaves un(rotated) relative to C. A prim's own
            // midpoints are un(rotated) relative to the live view centre (Lx,Ly,Lz);
            // adding dC = L - C places them into (coords - C) space, exactly
            // agreeing with the backbone stations when L !== C.
            if (ownMid) {
                unTo(ownMid[k], S, so);
                S[so] += dCx; S[so + 1] += dCy; S[so + 2] += dCz;
            } else {
                S[so] = cs[mi] - Cx; S[so + 1] = cs[mi + 1] - Cy;
                S[so + 2] = cs[mi + 2] - Cz;
            }
            S[so + 3] = hf[0];
            unTo(ub, S, so + 4);
            S[so + 7] = hf[1];
            unTo(wa, S, so + 8);
            // 🔴 THE CONCAVITY, WHICH IS GEOMETRY AND WAS BEING FROZEN. oK is
            // ub . k - how far the +b face points into the local bend - and its
            // piece mean is what decides whether a Richardson helix face is the
            // pale INNER one. It rides in the instance row, so on this path it
            // was the install frame's while every normal beside it was this
            // frame's. Slot 11 was spare.
            S[so + 11] = (p.oK && p.oK[k] !== undefined) ? p.oK[k] : 0;
            unTo(tv, S, so + 12);
            S[so + 15] = 0;
            so += 16;
        }
        if (!ok) { so = base * 16; missing += 1; why.badStation += 1; continue; }
        // 🔴 A PIECE THAT DRAWS NOTHING MUST NOT BE IN THE TABLE. One station
        // and no cap yields no quad and no face - it is invisible in the mesh
        // and in every face count - but numbering it shifts every piece and
        // station after it, and then a table that describes the identical
        // picture has a different SHAPE and cannot be written into the textures
        // in place.
        //
        // Measured: on a 30-frame trajectory of 1TIM exactly one frame grows
        // such a piece, and it declined 3 of 33 steps while the face count
        // stayed at 6927 either way. A rule about what is drawn, not about what
        // was captured.
        const yields = (ns > 1) || p.capStart || p.capEnd;
        if (!yields) { so = base * 16; continue; }
        // 🔴 THE PIECE MEANS, WHICH ARE NOT PER STATION AND NOT STATIC. The
        // shader's flat normal is the piece mean of the station normals - the
        // reference quantises one value per piece per side, and feeding it a
        // per-quad value snaps the two into different bands at every station
        // boundary. So they move with the geometry and travel in their own
        // small table, one entry a piece.
        //
        // A PLAIN NORMALISED MEAN, deliberately. buildMeshPart sign-aligns the
        // frames before averaging, but only when the frame probe did NOT supply
        // them - "nothing to decide when the frame came from the renderer: its
        // sign is the one every captured dot product was taken against". This
        // path always has the probe, so that branch never runs.
        //
        // ...and w is MINUS wa: buildMeshPart stores the frame's w negated,
        // because R - L runs along -wa and the L side's outward direction is
        // minus that.
        const pid = po / 8;
        let nmx = 0; let nmy = 0; let nmz = 0;
        let wmx = 0; let wmy = 0; let wmz = 0;
        let kSum = 0;
        const S2 = scratch.stations;
        for (let k = 0; k < ns; k++) {
            const o = (base + k) * 16;
            nmx += S2[o + 4]; nmy += S2[o + 5]; nmz += S2[o + 6];
            wmx -= S2[o + 8]; wmy -= S2[o + 9]; wmz -= S2[o + 10];
            kSum += S2[o + 11];
        }
        const nl = Math.sqrt(nmx * nmx + nmy * nmy + nmz * nmz) || 1;
        const wl = Math.sqrt(wmx * wmx + wmy * wmy + wmz * wmz) || 1;
        pieceRoom(po + 8);
        const PP = scratch.pieces;
        PP[po] = nmx / nl; PP[po + 1] = nmy / nl; PP[po + 2] = nmz / nl;
        // 🔴 NO HYSTERESIS HERE, AND THAT IS A MEASURED DECISION. The sign of
        // this mean decides the pale inner face of a Richardson helix and it
        // passes through zero - 75 of 9,424 piece means cross it over 15 frames
        // of 9FOG - so holding a marginal crossing looked like the fix for the
        // reported flicker. It is not: with the crossings held, the oscillating
        // pixels went from 0.4182% to 0.4160%, which is nothing. See the note
        // in docs/archive/PERF_NOTES.md for where the flicker actually lives.
        PP[po + 3] = kSum / ns;
        PP[po + 4] = wmx / wl; PP[po + 5] = wmy / wl; PP[po + 6] = wmz / wl;
        // 🔴 AND THE SPARE SLOT CARRIES THE TWO-TONE CANDIDACY, FRESH. The
        // instance row bakes it as `colMode` 3 - facesOf writes
        // `twoCand = !isSide && rich && p.ss === 'H' && !p.co` - and that is a
        // SECONDARY STRUCTURE test, so a frame whose assignment has drifted
        // since the mesh was built draws the last assignment's helices.
        //
        // Invisible today because a change of letter also changes the station
        // count and forces a rebuild. The moment the sampling is made uniform
        // it stops doing that (tests/ss_axis.py) and this is what is left: the
        // measured 0.1376% of _traj_1tim.pdb's frame 2, thirty-two rows of
        // lane 15, which tests/station_unpinned.py catches.
        //
        // It goes here because the piece table is rewritten from the prims on
        // every frame, which is the same reason `aK` is read from slot 3
        // rather than from the row beside it.
        // 🔴 AND THE STRAND'S PALE SIDE FACES RIDE THE SAME SLOT, as bit 2.
        // `edgeWhite = isSide && rich && (p.ss === 'E' || p.naRung)` in facesOf
        // paints a Richardson strand's two side faces 244,246,240 and bakes
        // colMode 2 to say so - and that is a letter, exactly like the helix
        // test above. Once an arrowhead stopped forcing a rebuild, a residue
        // becoming a strand without one left those sides the loop's colour:
        // 0.7565% of _traj_unfold.pdb's frame at a worst channel of 172,
        // measured by tests/station_unpinned.py, against 0.0287% before.
        //
        // One float rather than two because a piece row is eight and both
        // texels are full: bit 1 is the two-tone candidate, bit 2 the pale
        // side, and the shader takes them apart.
        // ...and bit 4 is `fullOutline`: exactly `rich && ss === 'E'`, which is
        // NOT the same test as bit 2 - that one takes a nucleic rung too, and a
        // rung draws no creases. refreshEdgesFromStations reads this one to
        // decide whether a strip's cross edge is drawn this frame.
        PP[po + 7] = ((rich && p.ss === 'H' && !p.co) ? 1 : 0)
            + ((rich && (p.ss === 'E' || p.naRung)) ? 2 : 0)
            + ((rich && p.ss === 'E') ? 4 : 0);
        po += 8;
        // ...the caps first, exactly as facesOf pushes them. A cap is not a
        // swept quad - it is the cross-section itself - so it names its own
        // station and a surface of its own.
        faceRoom(fo + 2 + (ns - 1) * 4);
        const FS = scratch.faceStation; const FU = scratch.faceSurf;
        const FP = scratch.facePiece;
        if (p.capStart) { FS[fo] = base; FU[fo] = 4; FP[fo] = pid; fo += 1; }
        if (p.capEnd) { FS[fo] = base + ns - 1; FU[fo] = 5; FP[fo] = pid; fo += 1; }
        for (let k = 0; k + 1 < ns; k++) {
            for (let si = 0; si < 4; si++) {
                FS[fo] = base + k; FU[fo] = si; FP[fo] = pid; fo += 1;
            }
        }
        }
    }
    if (!fo) return null;
    // Subarrays, not copies: the caller reads them and either uploads or
    // compares, both before the next capture overwrites them.
    return {
        stations: scratch.stations.subarray(0, so),
        stationCount: so / 16,
        faceStation: scratch.faceStation.subarray(0, fo),
        faceSurf: scratch.faceSurf.subarray(0, fo),
        facePiece: scratch.facePiece.subarray(0, fo),
        pieces: scratch.pieces.subarray(0, po),
        pieceCount: po / 8,
        faceCount: fo,
        missing, missingWhy: why,
    };
}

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
function linesKeyOf(lines) {
    if (!lines || !lines.length) return 0;
    let h = 2166136261 >>> 0;
    const mix = (v) => {
        const q = Math.round((typeof v === 'number' ? v : 0) * 100) | 0;
        h = Math.imul(h ^ (q & 255), 16777619) >>> 0;
        h = Math.imul(h ^ ((q >>> 8) & 255), 16777619) >>> 0;
        h = Math.imul(h ^ ((q >>> 16) & 255), 16777619) >>> 0;
    };
    mix(lines.length);
    for (const ln of lines) {
        if (!ln) { mix(-1); continue; }
        mix(ln.w); mix(ln.wA); mix(ln.zBias);
        // ...AND WHAT KIND OF STROKE IT IS. A plugin's stroke with and without its
        // border is the same geometry and a different mesh part; without these the
        // group-1 part cached under this hash is handed back across an `ink`
        // toggle with the old rim in it. Mixed only when set, so a contact's key
        // is what it always was.
        if (ln.noInk) mix(1);
        if (ln.plugin) mix(2);
        if (ln.c) { mix(ln.c.r); mix(ln.c.g); mix(ln.c.b); }
        const pts = ln.pts || [];
        mix(pts.length);
        for (const p of pts) { if (p) { mix(p[0]); mix(p[1]); mix(p[2]); } }
    }
    return h >>> 0;
}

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
function faceGroup(f) {
    if (f.disc) return 1;
    if (f.stick) return f.sc ? 2 : 1;
    return 0;
}

function makeResident(faces, scale, prm, lines, ribCap) {
    const P0 = prm || defaultParams();
    // THREE GROUPS, AND EACH ONE CHANGES FOR ITS OWN REASONS.
    //
    //   ribbon   the backbone. Unchanged by anything a click does.
    //   other    ligands, base plates, contacts. A heme is 2,000 faces on
    //            4HHB and is exactly as unchanged by a side-chain click as
    //            the ribbon is - it was being rebuilt because it happened to
    //            be made of sticks.
    //   side     the side chains, which are what the click changed.
    //
    // The cut between the last two is `sc`, and it comes from cartoon/geom.js
    // rather than being worked out here: the CA-CB bond has one end on the
    // backbone and one in the side-chain map, and classifying by the position
    // index reads it as backbone while the CB-CG bond beside it reads as side
    // chain. Those two share a welded face. Measured with geom's own flag:
    // 0 mixed welds and 0 shared edges on 4HHB, 3PTB and 1EHZ.
    // 🔴 AND A LONE ATOM IS NOT THE RIBBON, however unlike a stick it is.
    //
    // The grouping asked one question - is it a stick? - so a disc, which is
    // neither, fell into the ribbon group. Group 0 is the part the station
    // table describes, and the table is built by walking `rib` prims, which a
    // disc is not: so part 0 held nine more faces than the table did, and
    // refreshSticksFrom declines on exactly that mismatch ("the tail is not
    // just sticks"). Nine magnesium and manganese ions took the whole
    // trajectory fast path away from 1EHZ - every control, every frame - and
    // the decline named the count without naming the cause, which is what
    // stationDecline() was added to fix.
    //
    // A disc belongs with the ligands and the base plates: it is not on the
    // backbone curve, it has no stations, and it IS rebuilt per frame - its
    // quad is emitted in projected space and unprojected, so it has to be.
    // Group 1 is refreshed by refreshSticksFrom, which is where it wanted to be
    // all along.
    let g0 = null, g1 = null, g2 = null;
    const nF = faces.length;
    for (let fi = 0; fi < nF; fi++) {
        const f = faces[fi];
        const g = f.disc ? 1 : (f.stick ? (f.sc ? 2 : 1) : 0);
        if (g === 0) {
            if (g0 !== null) g0.push(f);
        } else {
            if (g0 === null) g0 = faces.slice(0, fi);
            if (g === 1) (g1 || (g1 = [])).push(f);
            else (g2 || (g2 = [])).push(f);
        }
    }
    const groups = [g0 || faces, g1 || [], g2 || []];
    // 🔴 WHETHER THE SIDE CHAINS ARE STATIONED IS NEEDED BEFORE THE LOOP, NOT
    // AFTER IT. It used to be read where the parts are concatenated, which is
    // past the point where each part is BUILT - and the build has to know,
    // because a stationed face's outward normal comes from its station's frame
    // rather than from the winding. See the SM offset below.
    const stationedSide = (groups[2].length > 0 && !!groups[2][0].stationed);
    const RB = _DBG.rebuild || {};
    const t0 = performance.now();

    // ...and the same question for the side chains, asked once: the table has
    // to cover the ribbon AND them, since it describes them in that order.
    // 🔴 EXACTLY THE FACES THE TABLE WILL BE ACCEPTED FOR, and not "at least".
    // installStations takes a table only when it describes no more faces than
    // the rows it is handed (the ribbon's, and the stationed side group's after
    // them); a table can describe MORE - a ligand's sticks carry stations and are
    // counted by it, yet build into the `other` group, which is not a prefix of
    // the mesh - and then it is refused. Skipping the rows on "at least" left
    // that frame with a refused table and no rows to draw the ribbon from:
    // hemoglobin loaded after another structure came up as outlines and nothing
    // else, for good. The skip and the install now ask the same question.
    const sideRowsUnused = stationedSide && stationDraw
        && stationCoverCount === groups[0].length + groups[2].length
        && !(typeof window !== 'undefined' && _DBG.stationRowCheck);
    // ...the two that are worth keeping, each against a hash of its own faces
    const parts = [];
    for (let g = 0; g < 3; g++) {
        const face = groups[g];
        // CONTACTS RIDE WITH `other`: they are strokes rather than faces, and
        // they change when the contacts change, which is not when a side chain
        // does.
        const ln = (g === 1) ? lines : null;
        if (g === 2 && !face.length) {
            parts.push({
                count: 0, rad: 0, scale, centroids: EMPTY_FILL,
                fill: EMPTY_FILL, edges: null, edgeSrc: null, edgeCount: 0,
                hasContacts: false, bytes: 0,
            });
            continue;
        }
        if (g === 2) {                      // always rebuilt: it is the change
            parts.push(buildMeshPart(face, scale, P0, ln,
                sideRowsUnused, sideRowsUnused ? groups[0].length : 0));
            continue;
        }
        if (g === 1 && !face.length && (!ln || !ln.length)) {
            RB.otherReused = !otherPart;
            otherPart = null;
            parts.push({
                count: 0, rad: 0, scale, centroids: EMPTY_FILL,
                fill: EMPTY_FILL, edges: null, edgeSrc: null, edgeCount: 0,
                hasContacts: false, bytes: 0,
            });
            continue;
        }
        const slot = g === 0 ? ribbonPart : otherPart;
        // 🔴 THE RIBBON'S INSTANCE ROWS ARE NOT DRAWN WHEN THE TABLE COVERS IT.
        // drawResident issues part 0 from the station buffer, so the 48 floats
        // a face contributes here are built, uploaded and never read. The test
        // is exact rather than hopeful: the table was made from this frame's
        // prims and says how many faces it describes, and it has to be every
        // one of them - a table covering a prefix leaves the rest to be drawn
        // from these rows.
        // 🔴 AND THE ROW CHECK FORCES THEM TO BE BUILT, or it compares a thing
        // with itself. With the rows skipped, makeResidentStations takes the
        // face-derived path - and the check's "other" derivation is that same
        // path, so it would agree perfectly while proving nothing. The flag is
        // tests/station_rows.py's alone.
        const rowsUnused = (g === 0) && stationDraw
            && stationCoverCount === face.length + (stationedSide ? groups[2].length : 0) && face.length > 0   // exactly what installStations will accept: see sideRowsUnused
            && !(typeof window !== 'undefined' && _DBG.stationRowCheck);
        // ...and the cache is keyed on it, because a part built without its
        // rows must never be handed to a frame that will draw them.
        if (g === 0 && typeof window !== 'undefined') {
            _DBG.ribbonRowsSkipped = (_DBG.ribbonRowsSkipped || 0)
                + (rowsUnused ? 1 : 0);
            _DBG.ribbonRowsBuilt = (_DBG.ribbonRowsBuilt || 0)
                + (rowsUnused ? 0 : 1);
        }
        const hasRibCap = (g === 0 && ribCap && ribCap.pieceCount > 0 && !rowsUnused);
        const totalFaceN = hasRibCap ? (ribCap.faceCount + face.length) : face.length;
        const canKeep = rowsUnused || (totalFaceN * FILL_BYTES <= MESH_KEEP_MAX_BYTES && !(hasRibCap && face.length > 0));
        const lKey = (g === 1) ? linesKeyOf(ln) : 0;
        const extraKey = lKey ^ (rowsUnused ? 0x5bf03635 : 0);
        const hdrHash = canKeep ? _ribbonHdrHash(totalFaceN, P0) : 0;
        const mayHitSlot = !!(slot && canKeep && slot.nF === totalFaceN && slot.scale === scale
            && slot.hdrHash === hdrHash && slot.extraKey === extraKey);
        const hash = mayHitSlot
            ? (((hasRibCap ? _ribHashFromCollector(ribCap, scale, hdrHash) : ribbonHashOf(face, scale, P0)) ^ extraKey) >>> 0)
            : 0;
        let part = (mayHitSlot && slot.hash === hash) ? slot.part : null;
        const cameFromCache = !!part;
        if (g === 0) {
            RB.ribbonReused = cameFromCache;
            if (typeof window !== 'undefined') {
                if (cameFromCache) _DBG.sidechainBuilds = (_DBG.sidechainBuilds || 0) + 1;
                else _DBG.ribbonBuilds = (_DBG.ribbonBuilds || 0) + 1;
            }
        }
        if (g === 1) RB.otherReused = cameFromCache;
        if (!part) {
            if (hasRibCap) {
                const ribPart0 = buildRibbonMeshFromCollector(ribCap, scale, P0, (canKeep && face.length === 0) ? hdrHash : undefined);
                if (face.length > 0) {
                    const arrowPart = buildMeshPart(face, scale, P0, ln, false, 0, undefined);
                    part = {
                        subparts: [ribPart0, arrowPart],
                        count: ribPart0.count + arrowPart.count,
                        rad: Math.max(ribPart0.rad, arrowPart.rad),
                        scale: ribPart0.scale,
                        centroids: EMPTY_FILL,
                        fill: EMPTY_FILL,
                        edges: null,
                        edgeSrc: null,
                        edgeCount: ribPart0.edgeCount + arrowPart.edgeCount,
                        hasContacts: !!(ribPart0.hasContacts || arrowPart.hasContacts),
                        bytes: ribPart0.bytes + arrowPart.bytes,
                        _ribHash: 0,
                    };
                } else {
                    part = ribPart0;
                }
            } else {
                part = buildMeshPart(face, scale, P0, ln, rowsUnused, 0, canKeep ? hdrHash : undefined);
            }
            if (g === 0) {
                _DBG.mrRibbon = Object.assign({}, _DBG.mrPhase);
                _DBG.edgeStatsRibbon = Object.assign({}, _DBG.edgeStats);
            }
            const finalHash = canKeep ? ((part._ribHash ^ extraKey) >>> 0) : 0;
            const keep = (canKeep && part.bytes <= MESH_KEEP_MAX_BYTES)
                ? { hash: finalHash, part, nF: totalFaceN, scale, hdrHash, extraKey }
                : null;
            if (g === 0) ribbonPart = keep; else otherPart = keep;
        } else {
            if (face.length > 0) patchPalette(part, face, RB);
        }
        parts.push(part);
    }
    // ...and the ribbon's own faces, for the station rows. The fifteen static
    // floats a station row carries are all facesOf's - the colour and the three
    // flag words - so they can be read off the face instead of lifted out of a
    // 48-float instance row that the station path never draws. Kept only while
    // that path is on, for the same reason stationFillRows is.
    stationFillFaces = stationDraw ? (stationedSide ? groups[0].concat(groups[2]) : groups[0]) : null;
    RB.nRibbon = groups[0].length;
    RB.nOther = groups[1].length;
    RB.nSide = groups[2].length;
    RB.stickMs = +(performance.now() - t0).toFixed(1);
    const orderedParts = stationedSide ? [parts[0], parts[2], parts[1]] : parts;
    // 🔴 WHICH SPAN IS WHICH DEPENDS ON THIS, AND ONE READER DID NOT KNOW.
    // The mesh is ribbon, SIDE CHAINS, other when the table covers the side
    // chains too, and ribbon, other, side chains when it does not - so a span
    // index means two different parts. refreshSticksFrom read span 0 as "what
    // the stations cover" and spans 1 and 2 as "the sticks to rebuild", which
    // is only the second layout. See the note there.
    residentStationedSide = stationedSide;
    return installParts(orderedParts, scale);
}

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
function patchPalette(part, face, RB) {
    if (!part.fill || !part.fill.length) return;
    const ff32 = new Float32Array(part.fill.buffer, part.fill.byteOffset, part.fill.length);
    let patched = 0;
    for (let i = 0; i < face.length; i++) {
        const want = face[i].pal === undefined ? -1 : face[i].pal;
        const at = i * FILL_STRIDE + FILL_PAL_AT;
        if (ff32[at] !== want) { ff32[at] = want; patched++; }
    }
    if (RB) RB.palPatched = (RB.palPatched || 0) + patched;
}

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
function _appendPartEdgeSrc(src, edSrc, so, faceBase) {
    for (let i = 0; i < src.length; i += ED_SRC) {
        const oa = src[i]; const ob = src[i + 1];
        const fa = src[i + 2]; const fb = src[i + 3];
        edSrc[so++] = oa < 0 ? -1 : oa + faceBase * 12;
        edSrc[so++] = ob < 0 ? -1 : ob + faceBase * 12;
        edSrc[so++] = fa < 0 ? -1 : fa + faceBase;
        edSrc[so++] = fb < 0 ? -1 : fb + faceBase;
        edSrc[so++] = src[i + 4];
        edSrc[so++] = src[i + 5];
        edSrc[so++] = src[i + 6];
    }
    return so;
}

function installParts(parts, scale) {
    let nFill = 0; let nEdge = 0; let nCen = 0; let count = 0;
    let rad = 0; let hasContacts = false; let edges = 0;
    let tailRadius = 0;
    let fillParts = 0; let onlyFillPart = null;
    let cenParts = 0; let onlyCenPart = null;
    for (let gi = 0; gi < parts.length; gi += 1) {
        const p = parts[gi];
        count += p.count;
        edges += p.edgeCount;
        if (p.rad > rad) rad = p.rad;
        if (gi > 0 && p.rad > tailRadius) tailRadius = p.rad;
        if (p.hasContacts) hasContacts = true;
        const sp = p.subparts;
        if (sp) {
            for (let si = 0; si < sp.length; si += 1) {
                const q = sp[si];
                if (q.fill.length > 0) { fillParts++; onlyFillPart = q; nFill += q.fill.length; }
                if (q.centroids.length > 0) { cenParts++; onlyCenPart = q; nCen += q.centroids.length; }
                if (q.edges && q.edges.length > 0) nEdge += q.edges.length;
            }
        } else {
            if (p.fill.length > 0) { fillParts++; onlyFillPart = p; nFill += p.fill.length; }
            if (p.centroids.length > 0) { cenParts++; onlyCenPart = p; nCen += p.centroids.length; }
            if (p.edges && p.edges.length > 0) nEdge += p.edges.length;
        }
    }
    // Allocate fresh GL handles whenever the previous live buffers are retained in meshCache.
    activeCacheEntry = null;
    if (!buf3 || isCachedHandle('glFillBuf', buf3)) buf3 = trackGL(gl.createBuffer());
    if (!nEdge && isCachedHandle('glEdgeBuf', bufInk)) bufInk = null;
    if (palTex && isCachedHandle('glPalTex', palTex)) {
        palTex = null; palW = 0; palH = 0; appPalSig = '';
    }
    const singleFill = (fillParts === 1);
    const singleCen = (cenParts === 1 && !stationDraw);
    const glFillReady = isLiveGL(buf3);
    const useSubFill = !singleFill && glFillReady && nFill > 65536
        && typeof gl.bufferSubData === 'function'
        && !stationDraw && !_DBG.gpuDiag && !_DBG.meshDigest;
    const fill = (singleFill || useSubFill) ? (singleFill ? onlyFillPart.fill : null) : new Uint32Array(nFill);
    const cen = singleCen ? onlyCenPart.centroids : new Float32Array(nCen);
    if (useSubFill) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf3);
        gl.bufferData(gl.ARRAY_BUFFER, nFill * 4, gl.STATIC_DRAW);
    }
    let fo = 0; let co = 0;
    residentPartSpans = [];
    let eSpan = 0; let fBase = 0;
    for (let gi = 0; gi < parts.length; gi++) {
        const p = parts[gi];
        const fo0 = fo; const co0 = co; const eo0 = eSpan;
        const sp = p.subparts;
        if (sp) {
            for (let si = 0; si < sp.length; si += 1) {
                const q = sp[si];
                if (q.fill.length) {
                    if (useSubFill) gl.bufferSubData(gl.ARRAY_BUFFER, fo * 4, q.fill);
                    else if (!singleFill) fill.set(q.fill, fo);
                    fo += q.fill.length;
                }
                if (!singleCen && q.centroids.length) cen.set(q.centroids, co);
                co += q.centroids.length;
                eSpan += q.edges ? q.edges.length : 0;
            }
        } else {
            if (p.fill.length) {
                if (useSubFill) gl.bufferSubData(gl.ARRAY_BUFFER, fo * 4, p.fill);
                else if (!singleFill) fill.set(p.fill, fo);
                fo += p.fill.length;
            }
            if (!singleCen && p.centroids.length) cen.set(p.centroids, co);
            co += p.centroids.length;
            eSpan += p.edges ? p.edges.length : 0;
        }
        residentPartSpans.push({
            fillAt: fo0, fillLen: fo - fo0,
            cenAt: co0, cenLen: co - co0,
            edgeAt: eo0, edgeLen: eSpan - eo0,
            count: p.count, faceBase: fBase,
        });
        fBase += p.count;
    }
    if (!useSubFill) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf3);
        gl.bufferData(gl.ARRAY_BUFFER, fill, gl.STATIC_DRAW);
    }
    // THE INSTANCE ROWS, FOR A CONSUMER THAT WANTS TO CHECK THEM. Behind the
    // same flag as __faces, because it is the whole mesh - 1.3 MB on a
    // mid-sized protein - and pinning that for the life of the page is what
    // the note on __gpuDiag above is about.
    //
    // 🔴 docs/archive/PERF_NOTES.md SAYS __fillHash AND __edgeHash WERE KEPT. They
    // were not: nothing in src/ has defined either for some time, and two
    // comments in this file were written against them on the strength of that
    // sentence. What is here is the array itself, which is strictly more than
    // a hash and is what a tolerance comparison needs.
    if (_DBG.gpuDiag) _DBG.fill = _unpackFillRows(fill);
    // ...and kept for the station path, which needs the row it lifts its flags
    // and colours out of. Only while that path is switched on: it is the whole
    // mesh, 1.3 MB on a mid-sized protein, and pinning it for everyone to hold
    // a copy nobody reads is what the note on __gpuDiag above is about.
    // 🔴 THE RIBBON PART'S OWN ROWS, NOT THE CONCATENATION. This was the
    // combined fill, which worked only because the ribbon is the first part in
    // it - and stops working the moment the ribbon contributes NO rows, which
    // is what happens when the station table covers it. The combined array is
    // then the TAIL's rows, and reading the table's fifteen floats out of them
    // gave a ligand's colour to a ribbon face: 18.2% of the frame on a
    // structure with side chains, and the table refusing on anything with a
    // tail at all. An empty array here now means exactly what it should - the
    // ribbon's rows were never built.
    stationFillRows = stationDraw ? (parts[0] ? (parts[0].subparts ? fill.subarray(0, residentPartSpans[0].fillLen) : parts[0].fill) : fill) : null;

    let ed = null;
    let edSrc = null;
    let glEdgeReady = !nEdge;
    if (nEdge) {
        if (!bufInk || isCachedHandle('glEdgeBuf', bufInk)) bufInk = trackGL(gl.createBuffer());
        glEdgeReady = isLiveGL(bufInk);
        let edgeParts = 0; let onlyEdgePart = null; let anyEdgeSrc = false;
        for (let gi = 0; gi < parts.length; gi++) {
            const p = parts[gi];
            if (!p) continue;
            const sp = p.subparts;
            if (sp) {
                for (let si = 0; si < sp.length; si += 1) {
                    const q = sp[si];
                    if (q && q.edges && q.edges.length) { edgeParts++; onlyEdgePart = q; }
                    if (q && q.edgeSrc) anyEdgeSrc = true;
                }
            } else {
                if (p.edges && p.edges.length) { edgeParts++; onlyEdgePart = p; }
                if (p.edgeSrc) anyEdgeSrc = true;
            }
        }
        const useSubEdge = edgeParts > 1 && !anyEdgeSrc && glEdgeReady && nEdge > 65536
            && typeof gl.bufferSubData === 'function'
            && !_DBG.gpuDiag && !_DBG.meshDigest && !_DBG.edgeCapture;
        if (edgeParts === 1 && !anyEdgeSrc) {
            ed = onlyEdgePart.edges;
            gl.bindBuffer(gl.ARRAY_BUFFER, bufInk);
            gl.bufferData(gl.ARRAY_BUFFER, ed, gl.STATIC_DRAW);
        } else {
            if (useSubEdge) {
                gl.bindBuffer(gl.ARRAY_BUFFER, bufInk);
                gl.bufferData(gl.ARRAY_BUFFER, nEdge * 4, gl.STATIC_DRAW);
            } else {
                ed = new Uint32Array(nEdge);
                edSrc = anyEdgeSrc ? new Int32Array(nEdge / ED_FLOATS * ED_SRC).fill(-1) : null;
            }
            let eo = 0;
            let so = 0;
            let faceBase = 0;
            for (let gi = 0; gi < parts.length; gi++) {
                const p = parts[gi];
                const sp = p.subparts;
                if (sp) {
                    for (let si = 0; si < sp.length; si += 1) {
                        const q = sp[si];
                        if (q.edges) {
                            if (useSubEdge) { if (q.edges.length) gl.bufferSubData(gl.ARRAY_BUFFER, eo * 4, q.edges); }
                            else ed.set(q.edges, eo);
                            eo += q.edges.length;
                            if (edSrc && q.edgeSrc) so = _appendPartEdgeSrc(q.edgeSrc, edSrc, so, faceBase);
                            else if (edSrc) so += (q.edges.length / ED_FLOATS) * ED_SRC;
                        }
                        faceBase += q.count;
                    }
                } else {
                    if (p.edges) {
                        if (useSubEdge) { if (p.edges.length) gl.bufferSubData(gl.ARRAY_BUFFER, eo * 4, p.edges); }
                        else ed.set(p.edges, eo);
                        eo += p.edges.length;
                        if (edSrc && p.edgeSrc) so = _appendPartEdgeSrc(p.edgeSrc, edSrc, so, faceBase);
                        else if (edSrc) so += (p.edges.length / ED_FLOATS) * ED_SRC;
                    }
                    faceBase += p.count;
                }
            }
            if (!useSubEdge) {
                gl.bindBuffer(gl.ARRAY_BUFFER, bufInk);
                gl.bufferData(gl.ARRAY_BUFFER, ed, gl.STATIC_DRAW);
            }
        }
    }
    // ...kept, so the station path can rewrite the outline without rebuilding
    // the adjacency. Nothing else reads them.
    residentEdges = ed && edSrc ? { ed, edSrc } : null;
    // ...and a COPY of them for the harness, which needs two builds side by
    // side in one process and cannot use these: `residentEdges` is replaced by
    // the next build and `ed` is the very buffer the refresh writes through.
    // Only while the flag is set - it is the whole outline, megabytes on a
    // large structure. See tests/station_edges.py.
    if (_DBG.edgeCapture) {
        _DBG.edgeCaptured = ed && edSrc
            ? { ed: _unpackEdgeRows(ed), edSrc: Int32Array.from(edSrc) }
            : null;
    }
    // ASKED OF THE WHOLE MESH, not of each part. They are kept and dropped
    // together - a mesh restored with its fills and without its outline is not
    // a mesh - so a fill just under the cap and an outline just over it must
    // not leave one of them pinned for a restore that can never happen.
    // Release duplicate CPU float arrays once uploaded into resident GL VBOs;
    // keep `ed` only when `edSrc` is present for station-table edge updates.
    const fillByteLen = nFill * 4;
    const edgeByteLen = nEdge * 4;
    const meshBytes = fillByteLen + edgeByteLen;
    const hold = keepArrays && meshBytes <= MESH_KEEP_MAX_BYTES;
    lastFillBytes = (hold || glFillReady) ? fillByteLen : 0;
    lastEdgeBytes = (hold || (nEdge && glEdgeReady)) ? edgeByteLen : 0;
    lastFill = (hold && !glFillReady) ? fill : null;
    lastEdges = (hold && (!glEdgeReady || edSrc)) ? ed : null;
    edgeCount = edges;
    residentHasContacts = hasContacts;

    if (_DBG.meshDigest) {
        const rowHash = (arr, stride) => {
            let acc = 0;
            for (let i = 0; i + stride <= arr.length; i += stride) {
                let h = 2166136261 >>> 0;
                for (let k = 0; k < stride; k++) {
                    const q = Math.round(arr[i + k] * 100) | 0;
                    h ^= q & 255; h = Math.imul(h, 16777619) >>> 0;
                    h ^= (q >>> 8) & 255; h = Math.imul(h, 16777619) >>> 0;
                    h ^= (q >>> 16) & 255; h = Math.imul(h, 16777619) >>> 0;
                }
                acc = (acc + h) >>> 0;
            }
            return acc;
        };
        const uFill = _unpackFillRows(fill);
        const uEd = ed ? _unpackEdgeRows(ed) : null;
        _DBG.meshDigest = { fill: rowHash(uFill, 48), fillN: uFill.length / 48,
            edges: uEd ? rowHash(uEd, 19) : 0, edgeN: uEd ? uEd.length / 19 : 0 };
    }

    // one texel per residue, sized to the structure (deferred to applyResidueOpacity in renderApp)
    if (!_deferVisAllocToApply) ensureVisTexture(resMap && resMap.nBase ? resMap.nBase : 1);
    // WHERE THE COLOURS COME FROM is the consumer's business: the harness has a
    // colour-scheme dropdown, the app has a five-level hierarchy it has already
    // resolved. Both hand over a function, and recolour() calls the same one -
    // which is what makes a colour change a texture upload and not a rebuild.
    if (paletteSource) setPalette(paletteSource());
    srCache = null; srKey = '';
    resident = { count, zMin: -rad, zMax: rad, scale, centroids: cen };
    // ...and what of that radius is NOT the ribbon, kept for the correction
    // that follows installStations. The station table describes the ribbon
    // alone, and the depth range still has to hold a side chain that reaches
    // further out than the backbone.
    resident.tailRad = tailRadius;
    return resident;
}

// THE SPAN OF PRIM DEPTHS AT THIS VIEW, which is what the renderer normalises
// its `near` over - min and max of the face centroids' view z. Recomputed every
// frame, because it turns with the model: a loop over three floats per face,
// which is about ten microseconds on 3000 faces and three hundred on 100000.
// Cached on the rotation so a redraw that has not turned pays nothing.
let srCache = null;
let srKey = '';
let hullBuildBudget = 2;
let hullBudgetResetMs = -1;

function canBuildCentroidHull() {
    const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
    if (now - hullBudgetResetMs >= 8) {
        hullBudgetResetMs = now;
        hullBuildBudget = 2;
    }
    if (hullBuildBudget <= 0) return false;
    hullBuildBudget--;
    return true;
}

function invalidateShadeRange(animated) {
    activeCacheEntry = null;
    srCache = null;
    srKey = '';
    if (resident) {
        resident._srCache = null;
        resident.hull = undefined;
        if (animated) resident.hullAnimated = true;
    }
}

// Exact 3D Quickhull over face centroids: min/max along any view vector <n, p>
// is strictly attained on the convex hull vertices, shrinking 10k-50k-point
// scans to ~100-320 points with zero shading difference.
function buildCentroidHull(cen) {
    const nFloats = cen ? cen.length : 0;
    const nPts = (nFloats / 3) | 0;
    if (nPts <= 384) return null;

    const idxMin = new Int32Array(13);
    const idxMax = new Int32Array(13);
    const valMin = new Float64Array(13).fill(Infinity);
    const valMax = new Float64Array(13).fill(-Infinity);
    for (let i = 0, p = 0; i < nPts; i++, p += 3) {
        const x = cen[p], y = cen[p + 1], z = cen[p + 2];
        if (!(x === x && y === y && z === z)) continue;
        const xpy = x + y, xmy = x - y;
        const xzp = x + z, xzm = x - z, yzp = y + z, yzm = y - z;
        const d9 = xpy + z, d10 = xpy - z, d11 = xmy + z, d12 = xmy - z;
        if (x < valMin[0]) { valMin[0] = x; idxMin[0] = i; } if (x > valMax[0]) { valMax[0] = x; idxMax[0] = i; }
        if (y < valMin[1]) { valMin[1] = y; idxMin[1] = i; } if (y > valMax[1]) { valMax[1] = y; idxMax[1] = i; }
        if (z < valMin[2]) { valMin[2] = z; idxMin[2] = i; } if (z > valMax[2]) { valMax[2] = z; idxMax[2] = i; }
        if (xpy < valMin[3]) { valMin[3] = xpy; idxMin[3] = i; } if (xpy > valMax[3]) { valMax[3] = xpy; idxMax[3] = i; }
        if (xmy < valMin[4]) { valMin[4] = xmy; idxMin[4] = i; } if (xmy > valMax[4]) { valMax[4] = xmy; idxMax[4] = i; }
        if (xzp < valMin[5]) { valMin[5] = xzp; idxMin[5] = i; } if (xzp > valMax[5]) { valMax[5] = xzp; idxMax[5] = i; }
        if (xzm < valMin[6]) { valMin[6] = xzm; idxMin[6] = i; } if (xzm > valMax[6]) { valMax[6] = xzm; idxMax[6] = i; }
        if (yzp < valMin[7]) { valMin[7] = yzp; idxMin[7] = i; } if (yzp > valMax[7]) { valMax[7] = yzp; idxMax[7] = i; }
        if (yzm < valMin[8]) { valMin[8] = yzm; idxMin[8] = i; } if (yzm > valMax[8]) { valMax[8] = yzm; idxMax[8] = i; }
        if (d9 < valMin[9]) { valMin[9] = d9; idxMin[9] = i; } if (d9 > valMax[9]) { valMax[9] = d9; idxMax[9] = i; }
        if (d10 < valMin[10]) { valMin[10] = d10; idxMin[10] = i; } if (d10 > valMax[10]) { valMax[10] = d10; idxMax[10] = i; }
        if (d11 < valMin[11]) { valMin[11] = d11; idxMin[11] = i; } if (d11 > valMax[11]) { valMax[11] = d11; idxMax[11] = i; }
        if (d12 < valMin[12]) { valMin[12] = d12; idxMin[12] = i; } if (d12 > valMax[12]) { valMax[12] = d12; idxMax[12] = i; }
    }
    const dx = valMax[0] - valMin[0], dy = valMax[1] - valMin[1], dz = valMax[2] - valMin[2];
    const diag = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!(diag > 1e-9)) return null;
    const eps = 1e-6 * diag;

    const seeds = [];
    for (let k = 0; k < 13; k++) {
        const a = idxMin[k], b = idxMax[k];
        if (seeds.indexOf(a) < 0) seeds.push(a);
        if (seeds.indexOf(b) < 0) seeds.push(b);
    }
    if (seeds.length < 4) return null;

    const p6 = [idxMin[0], idxMax[0], idxMin[1], idxMax[1], idxMin[2], idxMax[2]];
    let i0 = p6[0], i1 = p6[1], bestD2 = -1;
    for (let a = 0; a < 6; a++) {
        const ia = p6[a], ax = cen[ia * 3], ay = cen[ia * 3 + 1], az = cen[ia * 3 + 2];
        for (let b = a + 1; b < 6; b++) {
            const ib = p6[b];
            const ddx = cen[ib * 3] - ax, ddy = cen[ib * 3 + 1] - ay, ddz = cen[ib * 3 + 2] - az;
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 > bestD2) { bestD2 = d2; i0 = ia; i1 = ib; }
        }
    }
    if (!(bestD2 > eps * eps)) return null;
    const p0x = cen[i0 * 3], p0y = cen[i0 * 3 + 1], p0z = cen[i0 * 3 + 2];
    const abx = cen[i1 * 3] - p0x, aby = cen[i1 * 3 + 1] - p0y, abz = cen[i1 * 3 + 2] - p0z;
    const ab2 = abx * abx + aby * aby + abz * abz;
    let i2 = -1, bestLineD2 = -1;
    for (let si = 0; si < seeds.length; si++) {
        const ic = seeds[si];
        if (ic === i0 || ic === i1) continue;
        const vx = cen[ic * 3] - p0x, vy = cen[ic * 3 + 1] - p0y, vz = cen[ic * 3 + 2] - p0z;
        const cx = aby * vz - abz * vy, cy = abz * vx - abx * vz, cz = abx * vy - aby * vx;
        const ld2 = (cx * cx + cy * cy + cz * cz) / ab2;
        if (ld2 > bestLineD2) { bestLineD2 = ld2; i2 = ic; }
    }
    if (i2 < 0 || !(bestLineD2 > eps * eps)) return null;
    const acx = cen[i2 * 3] - p0x, acy = cen[i2 * 3 + 1] - p0y, acz = cen[i2 * 3 + 2] - p0z;
    let nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!(nLen > 1e-12 * diag * diag)) return null;
    nx /= nLen; ny /= nLen; nz /= nLen;
    const pd = nx * p0x + ny * p0y + nz * p0z;
    let i3 = -1, bestAbsDist = -1, bestSigned = 0;
    for (let si = 0; si < seeds.length; si++) {
        const id = seeds[si];
        if (id === i0 || id === i1 || id === i2) continue;
        const dist = nx * cen[id * 3] + ny * cen[id * 3 + 1] + nz * cen[id * 3 + 2] - pd;
        const ad = Math.abs(dist);
        if (ad > bestAbsDist) { bestAbsDist = ad; i3 = id; bestSigned = dist; }
    }
    if (i3 < 0 || !(bestAbsDist > eps)) {
        for (let id = 0; id < nPts; id++) {
            if (id === i0 || id === i1 || id === i2) continue;
            const dist = nx * cen[id * 3] + ny * cen[id * 3 + 1] + nz * cen[id * 3 + 2] - pd;
            const ad = Math.abs(dist);
            if (ad > bestAbsDist) { bestAbsDist = ad; i3 = id; bestSigned = dist; }
        }
        if (i3 < 0 || !(bestAbsDist > eps)) return null;
    }
    if (bestSigned > 0) { const t = i1; i1 = i2; i2 = t; }

    const faces = [];
    function makeFace(a, b, c) {
        const ax = cen[a * 3], ay = cen[a * 3 + 1], az = cen[a * 3 + 2];
        const ux = cen[b * 3] - ax, uy = cen[b * 3 + 1] - ay, uz = cen[b * 3 + 2] - az;
        const vx = cen[c * 3] - ax, vy = cen[c * 3 + 1] - ay, vz = cen[c * 3 + 2] - az;
        let fnx = uy * vz - uz * vy, fny = uz * vx - ux * vz, fnz = ux * vy - uy * vx;
        const fl = Math.sqrt(fnx * fnx + fny * fny + fnz * fnz);
        if (!(fl > 1e-18)) return null;
        fnx /= fl; fny /= fl; fnz /= fl;
        return { a, b, c, nx: fnx, ny: fny, nz: fnz, d: fnx * ax + fny * ay + fnz * az, dead: false, pts: null };
    }
    const f0 = makeFace(i0, i1, i2), f1 = makeFace(i0, i3, i1);
    const f2 = makeFace(i1, i3, i2), f3 = makeFace(i2, i3, i0);
    if (!f0 || !f1 || !f2 || !f3) return null;
    faces.push(f0, f1, f2, f3);

    const live = [0, 1, 2, 3];
    const visIdx = [];
    const visEdges = new Set();
    const horizon = [];
    const orphaned = [];

    function stepApex(pIdx, epsVis, reassign) {
        const px = cen[pIdx * 3], py = cen[pIdx * 3 + 1], pz = cen[pIdx * 3 + 2];
        visIdx.length = 0;
        for (let li = 0; li < live.length; li++) {
            const f = faces[live[li]];
            if (f.nx * px + f.ny * py + f.nz * pz - f.d > epsVis) visIdx.push(li);
        }
        if (!visIdx.length) return true;
        visEdges.clear();
        horizon.length = 0;
        orphaned.length = 0;
        for (let k = 0; k < visIdx.length; k++) {
            const f = faces[live[visIdx[k]]];
            visEdges.add(f.a * 4294967296 + f.b);
            visEdges.add(f.b * 4294967296 + f.c);
            visEdges.add(f.c * 4294967296 + f.a);
        }
        for (let k = 0; k < visIdx.length; k++) {
            const f = faces[live[visIdx[k]]];
            if (!visEdges.has(f.b * 4294967296 + f.a)) horizon.push(f.a, f.b);
            if (!visEdges.has(f.c * 4294967296 + f.b)) horizon.push(f.b, f.c);
            if (!visEdges.has(f.a * 4294967296 + f.c)) horizon.push(f.c, f.a);
            f.dead = true;
            if (f.pts) {
                for (let m = 0; m < f.pts.length; m++) orphaned.push(f.pts[m]);
                f.pts = null;
            }
        }
        if (horizon.length < 6) {
            for (let k = 0; k < visIdx.length; k++) faces[live[visIdx[k]]].dead = false;
            return true;
        }
        for (let k = visIdx.length - 1; k >= 0; k--) {
            const li = visIdx[k];
            const last = live.pop();
            if (li < live.length) live[li] = last;
        }
        const newStart = faces.length;
        for (let hi = 0; hi < horizon.length; hi += 2) {
            const nf = makeFace(horizon[hi], horizon[hi + 1], pIdx);
            if (!nf) return false;
            const nfi = faces.length;
            faces.push(nf);
            live.push(nfi);
        }
        if (reassign && orphaned.length) {
            const nEnd = faces.length;
            for (let m = 0; m < orphaned.length; m++) {
                const op = orphaned[m];
                if (op === pIdx) continue;
                const ox = cen[op * 3], oy = cen[op * 3 + 1], oz = cen[op * 3 + 2];
                let bf = -1, bd = eps;
                for (let fi = newStart; fi < nEnd; fi++) {
                    const nf = faces[fi];
                    const dist = nf.nx * ox + nf.ny * oy + nf.nz * oz - nf.d;
                    if (dist > bd) { bd = dist; bf = fi; }
                }
                if (bf >= 0) {
                    if (!faces[bf].pts) faces[bf].pts = [];
                    faces[bf].pts.push(op);
                }
            }
        }
        return true;
    }

    for (let si = 0; si < seeds.length; si++) {
        const s = seeds[si];
        if (s === i0 || s === i1 || s === i2 || s === i3) continue;
        if (!stepApex(s, eps, false)) return null;
    }

    const fCountInit = live.length;
    const fnx = new Float64Array(fCountInit), fny = new Float64Array(fCountInit);
    const fnz = new Float64Array(fCountInit), fd = new Float64Array(fCountInit);
    for (let li = 0; li < fCountInit; li++) {
        const f = faces[live[li]];
        fnx[li] = f.nx; fny[li] = f.ny; fnz[li] = f.nz; fd[li] = f.d + eps;
    }
    const cx = (cen[i0 * 3] + cen[i1 * 3] + cen[i2 * 3] + cen[i3 * 3]) * 0.25;
    const cy = (cen[i0 * 3 + 1] + cen[i1 * 3 + 1] + cen[i2 * 3 + 1] + cen[i3 * 3 + 1]) * 0.25;
    const cz = (cen[i0 * 3 + 2] + cen[i1 * 3 + 2] + cen[i2 * 3 + 2] + cen[i3 * 3 + 2]) * 0.25;
    let rIn = Infinity;
    for (let li = 0; li < fCountInit; li++) {
        const dIn = -(fnx[li] * cx + fny[li] * cy + fnz[li] * cz - fd[li]);
        if (dIn < rIn) rIn = dIn;
    }
    const rIn2 = rIn > 0 ? (rIn * 0.999) * (rIn * 0.999) : 0;

    for (let i = 0, p = 0; i < nPts; i++, p += 3) {
        const x = cen[p], y = cen[p + 1], z = cen[p + 2];
        const rx = x - cx, ry = y - cy, rz = z - cz;
        if (rx * rx + ry * ry + rz * rz <= rIn2) continue;
        let bf = -1, bd = 0;
        for (let li = 0; li < fCountInit; li++) {
            const dist = fnx[li] * x + fny[li] * y + fnz[li] * z - fd[li];
            if (dist > bd) { bd = dist; bf = live[li]; }
        }
        if (bf >= 0) {
            if (!faces[bf].pts) faces[bf].pts = [];
            faces[bf].pts.push(i);
        }
    }

    const work = [];
    for (let li = 0; li < live.length; li++) {
        const fi = live[li];
        if (faces[fi].pts && faces[fi].pts.length) work.push(fi);
    }
    let wi = 0, steps = 0;
    while (wi < work.length) {
        const fi = work[wi++];
        const f = faces[fi];
        if (f.dead || !f.pts || !f.pts.length) continue;
        if (++steps > 4096) return null;
        const pts = f.pts;
        let apex = -1, bestD = eps;
        for (let k = 0; k < pts.length; k++) {
            const idx = pts[k];
            const dist = f.nx * cen[idx * 3] + f.ny * cen[idx * 3 + 1] + f.nz * cen[idx * 3 + 2] - f.d;
            if (dist > bestD) { bestD = dist; apex = idx; }
        }
        if (apex < 0) { f.pts = null; continue; }
        const newStart = faces.length;
        if (!stepApex(apex, eps * 0.25, true)) return null;
        for (let j = newStart; j < faces.length; j++) {
            if (faces[j].pts && faces[j].pts.length) work.push(j);
        }
    }

    const hullSet = new Set();
    for (let li = 0; li < live.length; li++) {
        const f = faces[live[li]];
        hullSet.add(f.a); hullSet.add(f.b); hullSet.add(f.c);
    }
    if (hullSet.size < 4 || hullSet.size * 1.1 >= nPts) return null;
    const out = new Float32Array(hullSet.size * 3);
    let oi = 0;
    for (const idx of hullSet) {
        out[oi++] = cen[idx * 3];
        out[oi++] = cen[idx * 3 + 1];
        out[oi++] = cen[idx * 3 + 2];
    }
    return out;
}

function shadeRange() {
    if (!resident || !resident.centroids) return [resident ? resident.zMin : -1,
        resident ? resident.zMax : 1];
    const R = viewRot;
    const a = R[2][0]; const b = R[2][1]; const d = R[2][2];
    const rc = resident.count;
    if (resident._srCache && resident._srA === a && resident._srB === b
        && resident._srD === d && resident._srCount === rc) {
        return resident._srCache;
    }
    let pts = resident.hull;
    if (pts === undefined) {
        if (resident._srSeen && !resident.hullAnimated
            && resident.centroids.length > 384 * 3 && canBuildCentroidHull()) {
            pts = buildCentroidHull(resident.centroids);
            resident.hull = pts;
        } else {
            resident._srSeen = true;
            pts = null;
        }
    }
    const c = pts || resident.centroids;
    let lo = Infinity; let hi = -Infinity;
    for (let i = 0; i < c.length; i += 3) {
        const z = a * c[i] + b * c[i + 1] + d * c[i + 2];
        if (z < lo) lo = z;
        if (z > hi) hi = z;
    }
    if (!(hi > lo)) { lo = resident.zMin; hi = resident.zMax; }
    const res = resident._srCache || [lo, hi];
    res[0] = lo; res[1] = hi;
    resident._srCache = res;
    resident._srA = a;
    resident._srB = b;
    resident._srD = d;
    resident._srCount = rc;
    srCache = res;
    srKey = 'v';
    return res;
}

// THE OCCLUSION ITSELF: a depth field in, a shadow/tint pair out, and a resolve
// that matches the interleaved rotation the sampling uses. Nothing here knows
// what drew the depth - FSAO reads a texture of view depths - which is why the
// tube and the cartoon can share it and differ only in what they hand in.
//
//   scale     device pixels per Angstrom at pe = 1
//   density   the kernel's areal weight, in segments per square Angstrom
//   selfBias  how much nearer a sample must be to count as something ELSE
//   strength  the Shadow control; intensity the per-unit darkening
function invalidateFbo(target, attachments) {
    if (gl && typeof gl.invalidateFramebuffer === 'function' && attachments && attachments.length) {
        gl.invalidateFramebuffer(target, attachments);
    }
}
function runOcclusion(cv, o) {
    // UNITS 4 AND 5, NOT 0 AND 1. The callers leave their own textures bound
    // on the low units - the cartoon reads its visibility map on 0 and its
    // palette on 1 - and this pass ran between those binds and the draw that
    // uses them. On 0 and 1 it left the depth field where the visibility map
    // should be and the raw occlusion where the palette should be: half the
    // drawing turned white and the density knob did nothing, because the damage
    // was in the palette rather than in the shadow.
        gl.bindFramebuffer(gl.FRAMEBUFFER, aoFbo);
        setActiveViewport(0, 0, activeW, activeH);
        gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
        ensureOccProgs(false);
        gl.useProgram(progAO);
        if (!aoLocs || aoLocs.prog !== progAO) {
            aoLocs = {
                prog: progAO,
                uZTex: uLoc(progAO, 'uZTex'),
                uTexel: uLoc(progAO, 'uTexel'),
                uUVMax: uLoc(progAO, 'uUVMax'),
                uScale: uLoc(progAO, 'uScale'),
                uPersp: uLoc(progAO, 'uPersp'),
                uFL: uLoc(progAO, 'uFL'),
                uShadowCut: uLoc(progAO, 'uShadowCut'),
                uShadowMax: uLoc(progAO, 'uShadowMax'),
                uTintCut: uLoc(progAO, 'uTintCut'),
                uTintMax: uLoc(progAO, 'uTintMax'),
                uStrength: uLoc(progAO, 'uStrength'),
                uIntensity: uLoc(progAO, 'uIntensity'),
                uDensity: uLoc(progAO, 'uDensity'),
                uSelfBias: uLoc(progAO, 'uSelfBias'),
                uBlurAOTex: null,
                uBlurZTex: null,
                uBlurTexel: null,
                uBlurUVMax: null,
                blurProg: null,
            };
        }
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, zTex);
        gl.uniform1i(aoLocs.uZTex, 4);
        gl.uniform2f(aoLocs.uTexel, 1 / occTexW, 1 / occTexH);
        gl.uniform2f(aoLocs.uUVMax,
            (activeW - 0.5) / occTexW, (activeH - 0.5) / occTexH);
        gl.uniform1f(aoLocs.uScale, o.scale);
        gl.uniform1f(aoLocs.uPersp, isPersp() ? 1 : 0);
        gl.uniform1f(aoLocs.uFL, focalLength());
        // The 2D renderer's own numbers: cutoff 2.0 x the reference bond and an
        // offset 2.5 x it for the shadow, 0.5 x / 2.5 x for the tint.
        const refLen = 3.8;
        gl.uniform1f(aoLocs.uShadowCut, refLen * 2.0);
        gl.uniform1f(aoLocs.uShadowMax, refLen * 2.0 + refLen * 2.5);
        gl.uniform1f(aoLocs.uTintCut, refLen * 0.5);
        gl.uniform1f(aoLocs.uTintMax, refLen * 0.5 + refLen * 2.5);
        gl.uniform1f(aoLocs.uStrength, o.strength);
        gl.uniform1f(aoLocs.uIntensity, o.intensity);
        // The areal density the kernel is scaled by: a calibrated constant now
        // rather than a measurement - see buildTube for the six-structure sweep
        // that says the measurement was the thing making structures disagree -
        // with tubeAOGain as the knob on top of it.
        gl.uniform1f(aoLocs.uDensity, o.density);
        // A sample less than about a tube's radius nearer is the SAME tube's
        // own bulge, not something in front of it. Without this every capsule
        // shades its own rim and the flat segments come out looking moulded.
        gl.uniform1f(aoLocs.uSelfBias, o.selfBias);
        const tmA = tmStart('2-ao');
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        tmEnd(tmA);

        // RESOLVE: the 4x4 box that matches the interleaved rotation.
        gl.bindFramebuffer(gl.FRAMEBUFFER, aoFbo2);
        setActiveViewport(0, 0, activeW, activeH);
        gl.useProgram(progBlur);
        if (aoLocs.blurProg !== progBlur) {
            aoLocs.blurProg = progBlur;
            aoLocs.uBlurAOTex = uLoc(progBlur, 'uAOTex');
            aoLocs.uBlurZTex = uLoc(progBlur, 'uZTex');
            aoLocs.uBlurTexel = uLoc(progBlur, 'uTexel');
            aoLocs.uBlurUVMax = uLoc(progBlur, 'uUVMax');
        }
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, aoTex);
        gl.uniform1i(aoLocs.uBlurAOTex, 5);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, zTex);
        gl.uniform1i(aoLocs.uBlurZTex, 4);
        gl.uniform2f(aoLocs.uBlurTexel, 1 / occTexW, 1 / occTexH);
        gl.uniform2f(aoLocs.uBlurUVMax,
            (activeW - 0.5) / occTexW, (activeH - 0.5) / occTexH);
        const tmB = tmStart('3-blur');
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        tmEnd(tmB);
        gl.bindFramebuffer(gl.FRAMEBUFFER, aoFbo);
        invalidateFbo(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, zFbo);
        invalidateFbo(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
}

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
function stationRowsFromFaces(faces, rows) {
    if (!faces || faces.length < rows) return null;
    const out = new Float32Array(rows * STATION_ROW);
    for (let f = 0; f < rows; f += 1) {
        const face = faces[f];
        if (!face) return null;
        const o = f * STATION_ROW;
        const c = face.c || { r: 0, g: 0, b: 0 };
        out[o + 3] = c.r; out[o + 4] = c.g; out[o + 5] = c.b;
        // flags0: k, top, iMul, stick
        out[o + 6] = face.kAvg || 0;
        out[o + 7] = face.top === undefined ? 1 : face.top;
        out[o + 8] = face.iMul === undefined ? 1 : face.iMul;
        out[o + 9] = face.stick ? 1 : 0;
        // flags1: side, cap, sheet, residue
        out[o + 10] = face.side ? 1 : 0;
        out[o + 11] = face.cap ? 1 : 0;
        out[o + 12] = face.sheetA ? 1 : 0;
        out[o + 13] = face.res || 0;
        // flags2: palette slot, colour mode, packed bits, sheet at the far end
        out[o + 14] = face.pal === undefined ? -1 : face.pal;
        out[o + 15] = face.colMode || 0;
        out[o + 16] = (face.two ? 1 : 0) + (face.unlit ? 2 : 0)
            + (face.plate ? 4 : 0) + (face.disc ? 8 : 0);
        out[o + 17] = face.sheetB ? 1 : 0;
    }
    return out;
}

// ONE WAY TO PUT A STATION TEXTURE ON THE CARD. A build allocates one from the
// capture and a restore allocates one from the cached copy, and two copies of
// the filter and wrap settings are two chances for a restored mesh to sample
// its table differently from the mesh it was built beside.
function stationTexture(padded, w, h) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, padded);
    return t;
}

// ====================================================================
// A CACHED MESH HOLDS ITS STATION TABLE AS DATA, NEVER AS GL OBJECTS
//
// A station table is CPU arrays - the mapping, the static rows, the padded
// geometry - plus three GL handles: the row buffer and the station and piece
// textures. The card owns ONE live set of those, and clearResidentStations
// deletes it whenever a new table is installed.
//
// 🔴 captureMesh kept the table with `Object.assign({}, residentStations)`,
// which copied the HANDLES along with the arrays. The very next build deleted
// the objects they named, so every mesh in the cache was holding a table whose
// buffer and textures no longer existed - and a restore handed that table back.
// Every check on the fast path reads the arrays, which were intact, so all of
// them agreed: mapping equal, counts equal, `stale` false. updateStations wrote
// into a deleted texture, which WebGL no-ops without a word, and the draw bound
// objects that were gone. Measured on 1YNE, Hide / Plate / Hide and
// Hide / Show / Hide: the third press takes the station path with
// `live: false`, and the hairpin comes back as two translucent spheres and a
// handful of stray lines. The 2D painter drew every one of those states
// correctly, and a forced invalidate() - which throws both halves away - always
// fixed it, which is how it read as a cache fault for three rounds before the
// handles were checked.
//
// So the cache holds a SNAPSHOT: every field but the handles. A restore makes
// the live set from it, the same way activateMesh already re-uploads the fill
// and the edges from the CPU arrays a mesh keeps - so the card's objects always
// belong to exactly one table, the live one, and there is nothing in the cache
// for a delete to leave dangling. The cost is paid on a mesh EXCHANGE - one
// buffer and two texture uploads of data already in hand - and not on a frame
// step, which never exchanges a mesh.
function stationsSnapshot(t) {
    if (!t) return null;
    const snap = Object.assign({}, t);
    snap.buf = null; snap.stationTex = null; snap.pieceTex = null;
    return snap;
}

// ...and the live set made from one. The pads are COPIED: updateStations writes
// into the live table's pads in place, and the snapshot stays in the cache
// after a restore, so sharing them would let a later frame rewrite a cached
// mesh from under itself.
function activateStations(snap) {
    activeCacheEntry = null;
    clearResidentStations();
    if (!gl || !snap || !snap.rows || !snap.stationPad || !snap.piecePad
        || !(snap.stationW > 0) || !(snap.pieceW > 0)) return;
    const live = Object.assign({}, snap);
    live.stationPad = new Float32Array(snap.stationPad);
    live.piecePad = new Float32Array(snap.piecePad);
    live.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, live.buf);
    gl.bufferData(gl.ARRAY_BUFFER, live.rows, gl.STATIC_DRAW);
    live.stationTex = stationTexture(live.stationPad, snap.stationW,
        live.stationPad.length / (snap.stationW * 4));
    live.pieceTex = stationTexture(live.piecePad, snap.pieceW,
        live.piecePad.length / (snap.pieceW * 4));
    residentStations = live;
}

function makeResidentStations(mesh, fill) {
    if (!gl || !mesh || !fill) return null;
    // 🔴 TWO SOURCES FOR FIFTEEN FLOATS, AND THE FILL IS THE OPTIONAL ONE NOW.
    // Where the ribbon's instance rows are not drawn they are not built either,
    // and the fill comes back empty; the same numbers are read off the face.
    // tests/station_rows.py holds the two derivations to zero differing floats
    // over 47,533 rows, which is what makes the choice a matter of route.
    const fromFill = fill.length > 0;
    const rows = fromFill
        ? Math.min(mesh.faceCount, Math.floor(fill.byteLength / FILL_BYTES))
        : mesh.faceCount;
    const data = fromFill ? new Float32Array(rows * STATION_ROW)
        : stationRowsFromFaces(stationFillFaces, rows);
    if (!data) return null;
    const fBuf = fromFill ? fill.buffer : null;
    const fOff = fromFill ? fill.byteOffset : 0;
    const fi16 = fromFill ? new Int16Array(fBuf, fOff, rows * FILL_I16S) : null;
    const fu8 = fromFill ? new Uint8Array(fBuf, fOff, rows * FILL_BYTES) : null;
    const ff32 = fromFill ? new Float32Array(fBuf, fOff, rows * FILL_WORDS) : null;
    for (let f = 0; f < rows; f++) {
        const o = f * STATION_ROW;
        data[o] = mesh.faceStation[f];
        data[o + 1] = mesh.faceSurf[f];
        data[o + 2] = mesh.facePiece[f];
        if (!fromFill) continue;
        const fw = f * FILL_WORDS, fh = f * FILL_I16S, fb = f * FILL_BYTES;
        data[o + 3] = fu8[fb + 80]; data[o + 4] = fu8[fb + 81]; data[o + 5] = fu8[fb + 82];
        data[o + 6] = fi16[fh + 39] / 32767;
        const fl = fu8[fb + 84];
        data[o + 7] = (fl & 1) ? 1 : 0;
        data[o + 8] = fu8[fb + 86] * 0.01;
        data[o + 9] = (fl & 2) ? 1 : 0;
        data[o + 10] = (fl & 4) ? 1 : 0;
        data[o + 11] = (fl & 8) ? 1 : 0;
        data[o + 12] = (fl & 16) ? 1 : 0;
        data[o + 13] = ff32[fw + 22];
        data[o + 14] = ff32[fw + 23];
        data[o + 15] = fu8[fb + 83];
        data[o + 16] = fu8[fb + 85];
        data[o + 17] = (fl & 32) ? 1 : 0;
    }
    // 🔴 THE SAME FIFTEEN FLOATS, DERIVED THE OTHER WAY, AND COMPARED. The row
    // above is lifted out of the instance row on the argument that facesOf
    // computed those numbers and they are the same either way. This is that
    // argument as a measurement: stationRowsFromFaces reads them off the face,
    // and every float has to agree. Off unless asked for - it builds a second
    // table - and tests/station_rows.py is what asks.
    if (typeof window !== 'undefined' && _DBG.stationRowCheck) {
        const alt = stationRowsFromFaces(stationFillFaces, rows);
        const d = { rows, faces: stationFillFaces ? stationFillFaces.length : -1,
            built: !!alt, diffs: 0, first: null };
        if (alt) {
            for (let f = 0; f < rows && d.diffs < 4096; f += 1) {
                for (let k = 3; k < STATION_ROW; k += 1) {
                    const i = f * STATION_ROW + k;
                    if (data[i] !== alt[i]) {
                        d.diffs += 1;
                        if (!d.first) {
                            d.first = `row ${f} column ${k}: ${data[i]} against ${alt[i]}`;
                        }
                    }
                }
            }
        }
        _DBG.stationRowDiff = d;
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);

    const maxW = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
    const mkTex = (floats, texels) => {
        const w = Math.min(maxW, Math.max(1, texels));
        const h = Math.ceil(texels / w);
        const padded = new Float32Array(w * h * 4);
        padded.set(floats.subarray(0, Math.min(floats.length, w * h * 4)));
        const t = stationTexture(padded, w, h);
        // ...and KEEP the padded copy. updateStations allocates exactly this
        // array on the first fast frame and holds it from then on, so nothing
        // is added at the peak - what changes is that the two paths leave the
        // same thing behind. Dropped here, `stationPad` was empty on any mesh
        // that had never taken the fast path, which is every mesh a probe
        // builds and reads in one step: tests/ss_axis.py read zero floats of
        // geometry across a letter change and could not tell that from a
        // change that did nothing.
        return { tex: t, w, h, pad: padded };
    };
    const st = mkTex(mesh.stations, mesh.stationCount * 4);
    const pc = mkTex(mesh.pieces, Math.max(1, mesh.pieceCount * 2));
    return {
        buf, count: rows,
        // 🔴 COPIES, NOT THE VIEWS HANDED IN. stationMeshOf writes into buffers
        // it reuses every frame, so keeping its subarrays here would mean the
        // "installed" mapping was overwritten by the next capture - and
        // updateStations would then compare the new mapping against itself and
        // agree with everything, which is the one thing it exists not to do.
        faceStation: new Float32Array(mesh.faceStation),
        facePiece: new Float32Array(mesh.facePiece),
        // ...and the SURFACE, which stationsMatch does not need - a face that
        // kept its station and its piece kept its surface too - but a splice
        // does: it is what says a face at the end of the new list is the same
        // face as the one at the end of the old, rather than a different
        // surface of the same station. See stationSplicePlan.
        faceSurf: new Float32Array(mesh.faceSurf),
        // ...and the static row itself, because the OUTWARD normal an edge
        // carries flips with the face's `top` flag and that flag lives here.
        rows: data,
        stations: new Float32Array(mesh.stations),
        stationTex: st.tex, stationW: st.w, stationPad: st.pad,
        pieceTex: pc.tex, pieceW: pc.w, piecePad: pc.pad,
        stationCount: mesh.stationCount, pieceCount: mesh.pieceCount,
        bytes: data.byteLength + mesh.stations.byteLength + mesh.pieces.byteLength,
    };
}

/**
 * THE STATION TABLE FOR THIS FRAME, captured the way the mesh is.
 *
 * 🔴 THE CAPTURE HAS TO BE captureFrom AND NOT A HAND-ROLLED ONE. It does more
 * than set the probes: it turns off view culling and the clip slab, and it
 * gives flat pieces a real thickness (cartoonGpuRibbonThick, and a richardson
 * helix its own floor) because a zero-thickness solid has no outward direction.
 * A table captured without those describes a slightly different ribbon, and
 * installing one convention while updating in the other drew 8.6% of the pixels
 * differently at worst 224 - a whole silhouette's width of outline, from two
 * captures that both looked correct on their own.
 *
 * So there is one way to build a station table, and this is it.
 */
function stationMeshNow(renderer, w, h, colors) {
    currentModelCenter = modelCenterOf(renderer);
    currentCapCentre = viewSpanOf(renderer).centre;
    // 🔴 THE ROTATED COORDINATES FIRST, AND THIS IS NOT OPTIONAL. The renderer
    // skips its rotation loop whenever it expects the GPU to take the frame, so
    // on a steady frame rotatedCoords belongs to whenever it was last needed -
    // and captureFrom runs the whole 2D renderer, which is built on it. The
    // rebuild path settles this debt before capturing and says so in a comment;
    // the fast path did not, and captured the PREVIOUS frame's geometry. It
    // drew a perfectly good ribbon one step behind: 8.6% of pixels, worst 224,
    // stable to four digits across runs because it was not noise at all.
    if (typeof renderer._ensureRotated === 'function') renderer._ensureRotated();
    // 🔴 THE MESH'S OWN COLOURS BY DEFAULT. captureFrom reads one per position
    // and dereferences it without asking, so a caller with nothing to say about
    // colour has to be given the array the resident mesh was built with rather
    // than null - which crashes inside drawRun, four frames from the call.
    const cap = captureFrom(renderer, w, h, colors || appColors);
    if (!cap || !cap.prims) {
        stationRefusal = 'the capture returned no prims';
        return null;
    }
    // ...kept for the rebuild that may follow this one. See heldCapture.
    // 🔴 AND A PROBE CAN DROP IT, so tests/capture_once.py can watch itself
    // fail: without the held capture the rebuild takes its own, which is the
    // second 2D pass that gate exists to forbid. Off in every build but the
    // probe's.
    heldCapture = _DBG.noHeldCapture ? null : cap;
    // ...and the centre line lands where every other consumer reads it, so the
    // selection halo follows this frame rather than the last one.
    if (typeof renderer._storeRibbonTrace === 'function') {
        renderer._storeRibbonTrace(cap.trace);
    }
    return stationMeshFrom(renderer, cap);
}

/**
 * THE STATION MESH FROM A CAPTURE SOMEONE ELSE ALREADY PAID FOR.
 *
 * Split out of stationMeshNow so the rebuild path can use it: on the frame that
 * INSTALLS the table there is no fast-path mesh to inherit, and capturing again
 * to build one is the third capture of the same frame. The rebuild has the
 * prims in its hand - this turns them into a table without touching the 2D pass.
 *
 * 🔴 IT DOES NOT STORE THE TRACE. Both callers do that themselves, and doing it
 * here as well would store it twice on the rebuild path.
 */
function stationMeshFrom(renderer, cap, optCentre) {
    const liveC = (typeof renderer._computeViewCentre === 'function'
        ? renderer._computeViewCentre(renderer.objectsData[renderer.currentObjectName])
        : null) || viewSpanOf(renderer).centre;
    const centre = optCentre || (resident && resident.capCentre) || modelCenterOf(renderer);
    const mesh = stationMeshOf(cap.prims, renderer._ribbonTrace || [],
        renderer.viewerState.rotation, centre,
        renderer.cartoonRichardson === true, liveC);
    // ...and THIS FRAME'S drawn positions travel with it. The capture already
    // produced them; without carrying them over, the overlay - halo, picking,
    // Orient - keeps projecting the frame the mesh was built at.
    if (mesh) mesh.pos = cap.pos;
    // ...and the prims themselves, for the parts the station table does NOT
    // describe. stationMeshOf only reads the rib ones and does not consume the
    // array, so the sticks are still in it and refreshSticksFrom rebuilds them
    // from here rather than running a second capture.
    if (mesh) mesh.prims = cap.prims;
    // ...and THE SCALE THEY WERE PROJECTED AT, which is this frame's and not
    // the mesh's. Everything refreshSticksFrom does with a scale is unproject
    // these prims back to model Angstrom, so it has to be the one the capture
    // used - see the call.
    if (mesh) mesh.capScale = cap.scale;
    // 🔴 WHY, WHEN IT IS NOTHING. Returning null and leaving the reason unset
    // meant a silent fall-back: the path simply never engaged and the only
    // symptom was that it was not faster. The three ways to get nothing are all
    // different problems.
    if (!mesh) {
        const ribs = cap.prims.filter((q) => q && q.kind === 'rib' && q.Lp).length;
        const trace = renderer._ribbonTrace;
        stationRefusal = `no station table: ${cap.prims.length} prims,`
            + ` ${ribs} of them ribbon, trace ${trace ? trace.length : 'absent'}`
            + ` (coords ${renderer.coords ? renderer.coords.length : 0};`
            + ' the trace is capped at 20000 by _wantRibbonTrace)';
    }
    return mesh;
}

/**
 * Build the station resources and hand them to the draw path.
 *
 * Separate from makeResidentStations so a caller can build a table without
 * installing it - which is what tests/station_corners.py does, and what any
 * comparison of the two paths needs.
 */
function installStations(mesh, fill) {
    clearResidentStations();
    stationRefusal = null;
    // 🔴 THE TABLE HAS TO COVER EVERY FACE THE MESH HOLDS, and on a nucleosome
    // it does not. stationMeshOf walks `rib` prims; base plates, ligands and
    // contacts are the OTHER group and arrive as faces with no station behind
    // them. Drawing 15,216 instances where the mesh holds 17,558 loses the
    // plates - measured on 1AOI as 14.5% of the frame inked against 13.6% - and
    // a path that quietly drops a whole class of geometry is worse than one
    // that declines.
    //
    // Declining is right for now and not forever: makeResident already keeps
    // the three groups apart, so the ribbon can be drawn from stations and the
    // rest from its rows in a second pass. Until that exists, this says no and
    // says why.
    // 🔴 THE TABLE COVERS A PREFIX, NOT NECESSARILY THE WHOLE MESH, and that is
    // the difference between working on real structures and not. stationMeshOf
    // walks `rib` prims; base plates, ligands, contacts and lone atoms are the
    // OTHER groups, and makeResident concatenates them AFTER the ribbon. So the
    // ribbon is instances [0, count) and the rest is [count, resident.count),
    // and drawResident issues one draw for each.
    //
    // Refusing on any mismatch was the first cut, and on a 10,000-residue chain
    // it cost the whole path for ONE face: 139,622 described against 139,623
    // held. A stray lone atom should not decide whether a trajectory animates.
    // ...counted from whichever source the rows will come from. An empty fill
    // means the ribbon's rows were never built (see makeResident), and the face
    // list is then what has to cover the table.
    const rows = (fill && fill.length) ? Math.floor(fill.length / FILL_STRIDE)
        : (stationFillFaces ? stationFillFaces.length : 0);
    if (!mesh || !mesh.faceCount || mesh.faceCount > rows) {
        stationRefusal = `the station table describes ${mesh ? mesh.faceCount : 0}`
            + ` faces and the mesh holds ${rows} - it cannot cover more than the`
            + ' mesh, so this is a table for a different structure';
        return false;
    }
    residentStations = makeResidentStations(mesh, fill);
    if (residentStations) residentStations.stale = false;
    // WHICH PRIMS THE TABLE COULD NOT DESCRIBE, kept for the same reason
    // stationDecline is: a prefix that stops short blocks the fast path for the
    // whole structure, and "9 rows in the tail" is not an answer until it says
    // which of the three ways a prim can fail to yield stations it was.
    lastMeshMissing = mesh.missingWhy
        ? Object.assign({ total: mesh.missing }, mesh.missingWhy) : null;
    return !!residentStations;
}

/**
 * THE OUTLINE, MOVED WITH THE STATIONS.
 *
 * The ink pass draws each edge as an instance carrying its two endpoints and
 * its two adjacent faces' normals, all in model space. Every one of those
 * twelve floats is geometry, so on a trajectory they belong to whatever frame
 * the mesh was built for - which is why the fast path used to decline whenever
 * outlines were on: the ribbon moved and its outline stayed, 5.4% of the pixels
 * at a worst channel of 224.
 *
 * The edge pass records where each row came from (see E_I): the two endpoint
 * corners as fi*12 + corner*3, and the two faces whose normals it holds. That
 * is enough to rewrite the twelve floats from a station table without running
 * the hash, the adjacency or the crease test again.
 *
 * 🔴 WHAT IS NOT REDONE IS THE CLASSIFICATION. Whether an edge is a boundary or
 * a crease was decided at build time from the angle between its two faces, and
 * that angle moves a little with the geometry. Recomputing it would let edges
 * appear and disappear between frames, which is a change of topology and
 * exactly what this path exists to avoid; keeping it is the same approximation
 * as keeping the piece cuts. It holds while the fold does - which is the
 * condition the whole path already asks for.
 *
 * 🔴 AND A CONTACT HAS NO SOURCE. Contacts ride through the same instance
 * buffer as annotations with their own endpoints and no face behind them; their
 * provenance is -1 and they are left exactly as they were.
 */
// IS THE PIECE THIS FACE BELONGS TO A RICHARDSON STRAND, THIS FRAME? The piece
// row's spare slot carries the letter-dependent flags, rewritten from the prims
// every frame: bit 1 the two-tone candidate, bit 2 the pale side, bit 4 exactly
// `rich && ss === 'E'`, which is what fullOutline asks.
function pieceIsStrand(mesh, face) {
    if (!mesh || !mesh.facePiece || !mesh.pieces) return false;
    if (!(face >= 0) || face >= mesh.facePiece.length) return false;
    const pid = mesh.facePiece[face];
    if (!(pid >= 0)) return false;
    const at = pid * 8 + 7;
    return at < mesh.pieces.length && (Math.round(mesh.pieces[at]) & 4) !== 0;
}

/**
 * ONE CORNER OF ONE FACE, FROM THIS FRAME'S STATIONS. The four corner curves,
 * as signs on the width and thickness axes, in the order facesOf pushes them:
 * q = [A[k], B[k], B[k+1], A[k+1]]. Shared by the edge refresh, which moves the
 * outline with the surfaces, and by stationsMatch, which asks whether a weld the
 * build made still holds - one rule, so the two cannot disagree about where a
 * corner is.
 */
function stationCornerInto(mesh, face, idx, out) {
    const st = mesh.stations;
    const surf = mesh.faceSurf[face];
    if (surf === 6) {
        const o = mesh.faceStation[face] * 16 + idx * 4;
        out[0] = st[o];
        out[1] = st[o + 1];
        out[2] = st[o + 2];
        return;
    }
    // ...the signs and which station, straight out of CORNER_SW/SG/DK
    const t = surf * 4 + idx;
    const sw = CORNER_SW[t]; const sg = CORNER_SG[t];
    const o = (mesh.faceStation[face] + CORNER_DK[t]) * 16;
    const hw = st[o + 3]; const ht = st[o + 7];
    out[0] = st[o] + st[o + 8] * hw * sw + st[o + 4] * ht * sg;
    out[1] = st[o + 1] + st[o + 9] * hw * sw + st[o + 5] * ht * sg;
    out[2] = st[o + 2] + st[o + 10] * hw * sw + st[o + 6] * ht * sg;
}

// WHICH FRAME VECTOR POINTS OUT OF EACH STICK SURFACE: the offset of the
// vector in the station's sixteen floats, and its sign. 4 and 5 are the two
// caps (-tv, +tv), 7..10 the four sides (+ub, -wa, -ub, +wa); every other
// surface is the ribbon's and reads -1, which is also the test for "is this a
// stick's". Typed, and indexed by surf, because the edge refresh walks every
// face of the mesh on every frame of a playback.
const STICK_AXIS_OFF = new Int8Array(CORNER_SURFS).fill(-1);
const STICK_AXIS_SGN = new Int8Array(CORNER_SURFS);
for (const [sf, off, sgn] of [[4, 12, -1], [5, 12, 1], [7, 4, 1],
    [8, 8, -1], [9, 4, -1], [10, 8, 1]]) {
    STICK_AXIS_OFF[sf] = off; STICK_AXIS_SGN[sf] = sgn;
}

/**
 * A STICK FACE'S OUTWARD NORMAL, FROM ITS OWN FOUR CORNERS.
 *
 * 🔴 AND NOT FROM THE SECTION'S AXIS, WHICH IS WHAT IT USED TO BE. A ribbon
 * section is perpendicular to the chain, so for surfaces 0..3 the frame vector
 * IS the face normal. A stick's is not: a mitred junction and the flush cut
 * where a side chain meets the backbone both slide the four corners along the
 * bond, which tilts `ub` and `wa` out of the faces they are meant to stand on
 * while the faces themselves stay where they are.
 *
 * buildMeshPart derives a stick face's normal from the Newell sum over its own
 * corners (`f.stick` takes the winding, oriented against the prim's own `nl`).
 * This is that sum over the corners the station rule reconstructs, so the two
 * derivations answer with one number - the remedy stationBoundsInto already
 * has, and the same class of fault the outline had before the station rule was
 * shared. The axis chooses only the SIGN, which is all it was ever right about.
 *
 * VS3D_STATIONS carries the GLSL twin of this (`stickFaceN`); the shader cannot
 * call a JS function, and that one duplication is the same one every line of
 * that shader already lives with.
 */
let _stationCornersScratch = new Float32Array(0);
let _stationCornersCount = 0;
let _stationCornersMesh = null;
let _edgeFaceStrandScratch = new Uint8Array(0);

function stickFaceNormalInto(mesh, face, surf, out) {
    const aoff = (surf >= 0 && surf < CORNER_SURFS) ? STICK_AXIS_OFF[surf] : -1;
    if (aoff < 0) return false;
    const sgn = STICK_AXIS_SGN[surf];
    const st = mesh.stations;
    const o = mesh.faceStation[face] * 16 + aoff;
    const axx = st[o] * sgn; const axy = st[o + 1] * sgn; const axz = st[o + 2] * sgn;
    let nx = 0; let ny = 0; let nz = 0;
    if (mesh === _stationCornersMesh && face >= 0 && face < _stationCornersCount) {
        const cb = face * 12;
        const c0x = _stationCornersScratch[cb];
        const c0y = _stationCornersScratch[cb + 1];
        const c0z = _stationCornersScratch[cb + 2];
        const c1x = _stationCornersScratch[cb + 3];
        const c1y = _stationCornersScratch[cb + 4];
        const c1z = _stationCornersScratch[cb + 5];
        const c2x = _stationCornersScratch[cb + 6];
        const c2y = _stationCornersScratch[cb + 7];
        const c2z = _stationCornersScratch[cb + 8];
        const c3x = _stationCornersScratch[cb + 9];
        const c3y = _stationCornersScratch[cb + 10];
        const c3z = _stationCornersScratch[cb + 11];
        nx = (c0y - c1y) * (c0z + c1z)
            + (c1y - c2y) * (c1z + c2z)
            + (c2y - c3y) * (c2z + c3z)
            + (c3y - c0y) * (c3z + c0z);
        ny = (c0z - c1z) * (c0x + c1x)
            + (c1z - c2z) * (c1x + c2x)
            + (c2z - c3z) * (c2x + c3x)
            + (c3z - c0z) * (c3x + c0x);
        nz = (c0x - c1x) * (c0y + c1y)
            + (c1x - c2x) * (c1y + c2y)
            + (c2x - c3x) * (c2y + c3y)
            + (c3x - c0x) * (c3y + c0y);
    } else {
        for (let i = 0; i < 4; i += 1) {
            stationCornerInto(mesh, face, i, i === 0 ? STK_A : STK_B);
            if (i === 0) { STK_C[0] = STK_A[0]; STK_C[1] = STK_A[1]; STK_C[2] = STK_A[2]; continue; }
            nx += (STK_A[1] - STK_B[1]) * (STK_A[2] + STK_B[2]);
            ny += (STK_A[2] - STK_B[2]) * (STK_A[0] + STK_B[0]);
            nz += (STK_A[0] - STK_B[0]) * (STK_A[1] + STK_B[1]);
            STK_A[0] = STK_B[0]; STK_A[1] = STK_B[1]; STK_A[2] = STK_B[2];
        }
        nx += (STK_A[1] - STK_C[1]) * (STK_A[2] + STK_C[2]);
        ny += (STK_A[2] - STK_C[2]) * (STK_A[0] + STK_C[0]);
        nz += (STK_A[0] - STK_C[0]) * (STK_A[1] + STK_C[1]);
    }
    let nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    // A DEGENERATE QUAD KEEPS THE AXIS, rather than normalising to NaN - which
    // would make the face's silhouette verdict meaningless at every angle
    // instead of at one.
    if (!(nl > 1e-10)) {
        const al = Math.sqrt(axx * axx + axy * axy + axz * axz) || 1;
        out[0] = axx / al; out[1] = axy / al; out[2] = axz / al;
        return true;
    }
    if (nx * axx + ny * axy + nz * axz < 0) nl = -nl;
    out[0] = nx / nl; out[1] = ny / nl; out[2] = nz / nl;
    return true;
}
const STK_A = [0, 0, 0]; const STK_B = [0, 0, 0]; const STK_C = [0, 0, 0];
const STK_OUT = [0, 0, 0];

/**
 * 🔴 A WELD BETWEEN OPPOSITE SIDES OF THE RIBBON IS ONLY A WELD WHILE THE RIBBON
 * IS COLLAPSED THERE. The edge table is keyed by corner POSITION, so where a
 * station has no thickness - a flat point, the first copy of a duplicated
 * station - the top face's corner and the bottom face's land on each other and
 * the build files them as ONE edge with two faces. The station path keeps the
 * edge table for good, so when a later frame gives that station its thickness
 * back the row still names both faces: its endpoints come from one of them,
 * its normals are roughly perpendicular, and the silhouette test draws it - a
 * stroke across the strand, at the place the sheet was broken when the mesh
 * was built. Reported as a line at the E|EE interface during an animation that
 * a rebuild, or a reloaded session, does not show.
 *
 * 🔴 SO THE ROW IS SWITCHED OFF FOR THE FRAME, NOT THE MESH REBUILT. Two faces
 * that no longer meet have no edge between them, and a row that draws nothing
 * is what the fresh build of this frame has there. Declining the step was
 * written first and measured (3 rebuilds over 24 steps of the fold that
 * showed it); the fast path exists so that a letter moving costs no build,
 * and this one would have. The row is asked again every frame - the refresh
 * rewrites every two-face row's verdict first - so it comes back by itself
 * the frame the station collapses again.
 *
 * Only the rows that weld OPPOSITE surfaces are asked (top/bottom, the two
 * sides, and the stick equivalents), collected once per edge table: a handful
 * of rows where there are thousands.
 */
let oppWeldFor = null;
let oppWeldRows = null;
const _weldA = [0, 0, 0];
const _weldB = [0, 0, 0];
const _weldC = [0, 0, 0];
const OPPOSITE_SURF = (a, b) => (a === 0 && b === 1) || (a === 1 && b === 0)
    || (a === 2 && b === 3) || (a === 3 && b === 2)
    || (a === 7 && b === 9) || (a === 9 && b === 7)
    || (a === 8 && b === 10) || (a === 10 && b === 8);
/** Clip every opposite-surface row whose weld this frame opens; how many. */
function clipOpenWelds(mesh, ed) {
    if (!residentEdges || !residentEdges.edSrc) return 0;
    const { edSrc } = residentEdges;
    const faceCount = Math.min(mesh.faceSurf.length, mesh.faceStation.length);
    if (oppWeldFor !== residentEdges) {
        const rows = [];
        const n = (edSrc.length / ED_SRC) | 0;
        for (let r = 0; r < n; r += 1) {
            const oa = edSrc[r * ED_SRC];
            if (oa < 0) continue;
            const fa = edSrc[r * ED_SRC + 2];
            const fb = edSrc[r * ED_SRC + 3];
            if (edSrc[r * ED_SRC + 4] < 2 || fa < 0 || fb < 0) continue;
            if (fa >= faceCount || fb >= faceCount) continue;
            if (OPPOSITE_SURF(mesh.faceSurf[fa], mesh.faceSurf[fb])) rows.push(r);
        }
        oppWeldRows = Int32Array.from(rows);
        oppWeldFor = residentEdges;
    }
    const TOL = 0.02;
    const near = (p, face) => {
        for (let k = 0; k < 4; k += 1) {
            stationCornerInto(mesh, face, k, _weldC);
            if (Math.abs(_weldC[0] - p[0]) < TOL && Math.abs(_weldC[1] - p[1]) < TOL
                && Math.abs(_weldC[2] - p[2]) < TOL) return true;
        }
        return false;
    };
    const eu8 = new Uint8Array(ed.buffer, ed.byteOffset, ed.byteLength);
    let clipped = 0;
    for (let x = 0; x < oppWeldRows.length; x += 1) {
        const r = oppWeldRows[x];
        const oa = edSrc[r * ED_SRC];
        const ob = edSrc[r * ED_SRC + 1];
        const faceA = (oa / 12) | 0;
        const faceB = (ob / 12) | 0;
        const fb = edSrc[r * ED_SRC + 3];
        const other = fb === faceA ? edSrc[r * ED_SRC + 2] : fb;
        if (faceA >= faceCount || faceB >= faceCount || other >= faceCount) continue;
        stationCornerInto(mesh, faceA, ((oa % 12) / 3) | 0, _weldA);
        stationCornerInto(mesh, faceB, ((ob % 12) / 3) | 0, _weldB);
        if (!near(_weldA, other) || !near(_weldB, other)) {
            eu8[r * EDGE_BYTES + 51] &= ~7;
            clipped += 1;
        }
    }
    return clipped;
}

function refreshEdgesFromStations(mesh) {
    // ...and what it cost, because this pass is a per-frame walk of every edge
    // row and a profile of a step puts a fifth of itself in here. Two clock
    // reads a frame; `lastEdgeRefresh.ms` is where a probe finds it.
    const __t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
    lastEdgeRefresh = {why: null, rows: 0, touched: 0, ms: 0};
    if (!gl || !residentEdges || !residentStations || !mesh) {
        lastEdgeRefresh.why = !residentEdges ? 'no residentEdges'
            : !residentStations ? 'no residentStations' : 'no gl or mesh';
        return false;
    }
    const { ed, edSrc } = residentEdges;
    if (!ed || !edSrc) { lastEdgeRefresh.why = 'no ed or edSrc'; return false; }
    const st = mesh.stations;
    const rows = ed.length / ED_FLOATS;
    const edBuf = ed.buffer, edOff = ed.byteOffset;
    const ef32 = new Float32Array(edBuf, edOff, rows * EDGE_WORDS);
    const ei16 = new Int16Array(edBuf, edOff, rows * EDGE_I16S);
    const eu8 = new Uint8Array(edBuf, edOff, rows * EDGE_BYTES);
    const inv15 = 1 / 32767;
    lastEdgeRefresh.rows = rows;
    if (edSrc.length < rows * ED_SRC) {
        lastEdgeRefresh.why = `edSrc holds ${edSrc.length} for ${rows} rows`;
        return false;
    }
    // The four corner curves, as signs on the width and thickness axes, in the
    // order facesOf pushes them: q = [A[k], B[k], B[k+1], A[k+1]].
    const faceCount = Math.min(residentStations.count,
        mesh.faceSurf.length, mesh.faceStation.length);
    const stationN = residentStations.stationCount || 0;
    const haveCachedCorners = mesh === _stationCornersMesh && _stationCornersCount >= faceCount;
    const cornerOf = haveCachedCorners
        ? (face, idx, out) => {
            const cb = face * 12 + idx * 3;
            out[0] = _stationCornersScratch[cb];
            out[1] = _stationCornersScratch[cb + 1];
            out[2] = _stationCornersScratch[cb + 2];
        }
        : (face, idx, out) => stationCornerInto(mesh, face, idx, out);
    if (!edgeNormals || edgeNormalOk.length < faceCount) {
        edgeNormals = new Float32Array(faceCount * 3);
        edgeNormalOk = new Uint8Array(faceCount);
    }
    const hasPieces = !!(mesh && mesh.facePiece && mesh.pieces);
    const facePieceArr = hasPieces ? mesh.facePiece : null;
    const piecesArr = hasPieces ? mesh.pieces : null;
    const piecesLen = piecesArr ? piecesArr.length : 0;
    const facePieceLen = facePieceArr ? facePieceArr.length : 0;
    let edgeFaceStrand = _edgeFaceStrandScratch;
    if (edgeFaceStrand.length < faceCount) {
        edgeFaceStrand = new Uint8Array(faceCount);
        _edgeFaceStrandScratch = edgeFaceStrand;
    }
    {
        const srows = residentStations.rows;
        for (let f = 0; f < faceCount; f += 1) {
            if (f < facePieceLen) {
                const pid = facePieceArr[f];
                const at = pid * 8 + 7;
                edgeFaceStrand[f] = (pid >= 0 && at < piecesLen && (Math.round(piecesArr[at]) & 4) !== 0) ? 1 : 0;
            } else {
                edgeFaceStrand[f] = 0;
            }
            const surf = mesh.faceSurf[f];
            const o = mesh.faceStation[f] * 16;
            const b = f * 3;
            // The two caps and the four sides are a stick's, and a stick's
            // normal is its own quad's - see stickFaceNormalInto.
            if (surf === 4 || surf === 5) {
                stickFaceNormalInto(mesh, f, surf, STK_OUT);
                edgeNormals[b] = STK_OUT[0];
                edgeNormals[b + 1] = STK_OUT[1];
                edgeNormals[b + 2] = STK_OUT[2];
                edgeNormalOk[f] = 1;
                continue;
            }
            if (surf === 6) {
                const v1x = st[o + 4] - st[o];
                const v1y = st[o + 5] - st[o + 1];
                const v1z = st[o + 6] - st[o + 2];
                const v2x = st[o + 8] - st[o];
                const v2y = st[o + 9] - st[o + 1];
                const v2z = st[o + 10] - st[o + 2];
                const nx = v1y * v2z - v1z * v2y;
                const ny = v1z * v2x - v1x * v2z;
                const nz = v1x * v2y - v1y * v2x;
                const nl = len3(nx, ny, nz) || 1;
                edgeNormals[b] = nx / nl;
                edgeNormals[b + 1] = ny / nl;
                edgeNormals[b + 2] = nz / nl;
                edgeNormalOk[f] = 1;
                continue;
            }
            if (surf >= 7 && surf <= 10) {
                stickFaceNormalInto(mesh, f, surf, STK_OUT);
                edgeNormals[b] = STK_OUT[0];
                edgeNormals[b + 1] = STK_OUT[1];
                edgeNormals[b + 2] = STK_OUT[2];
                edgeNormalOk[f] = 1;
                continue;
            }
            if (surf > 10) { edgeNormalOk[f] = 0; continue; }
            const broad = surf < 2;
            const sideSign = (surf === 2) ? -1 : 1;
            const top = srows ? srows[f * STATION_ROW + 7] : 1;
            const flip = (broad && top < 0.5) ? -1 : 1;
            for (let a = 0; a < 3; a += 1) {
                edgeNormals[b + a] = (broad ? st[o + 4 + a] : -st[o + 8 + a] * sideSign) * flip;
            }
            edgeNormalOk[f] = 1;
        }
    }
    const pa = [0, 0, 0]; const pb = [0, 0, 0];
    // WHICH ROWS ARE A STRIP'S CROSS EDGE WITH ONLY ONE FACE BEHIND THEM.
    // Collected here and settled in a second pass, because the question they
    // ask is about the OTHER rows and those are not all written yet.
    if (!oneSided || oneSided.length < rows) {
        oneSided = new Int32Array(rows);
        oneSidedAt = new Int32Array(rows);
        allRowNext = new Int32Array(rows);
    }
    if (!allRowHead || allRowHead.length < stationN + 2) {
        allRowHead = new Int32Array(stationN + 2);
    }
    allRowHead.fill(-1, 0, stationN + 2);
    let oneSidedN = 0;
    let touched = 0;
    let worstMoved = 0;
    let alwaysMoved = 0;
    const selfCheck = (typeof window !== 'undefined') && !!_DBG.edgeSelfCheck;
    for (let r = 0; r < rows; r += 1) {
        const srcBase = r * ED_SRC;
        const oa = edSrc[srcBase];
        if (oa < 0) continue;                       // a contact, not a surface edge
        const ob = edSrc[srcBase + 1];
        const fa = edSrc[srcBase + 2];
        const fb = edSrc[srcBase + 3];
        const nCount = edSrc[srcBase + 4];
        const cCosM = edSrc[srcBase + 5];
        const byLetter = edSrc[srcBase + 6] > 0;
        const faceA = (oa / 12) | 0;
        const faceB = (ob / 12) | 0;
        if (faceA >= faceCount || faceB >= faceCount) continue;
        let pax, pay, paz, pbx, pby, pbz;
        if (haveCachedCorners) {
            pax = _stationCornersScratch[oa];
            pay = _stationCornersScratch[oa + 1];
            paz = _stationCornersScratch[oa + 2];
            pbx = _stationCornersScratch[ob];
            pby = _stationCornersScratch[ob + 1];
            pbz = _stationCornersScratch[ob + 2];
        } else {
            cornerOf(faceA, ((oa % 12) / 3) | 0, pa);
            cornerOf(faceB, ((ob % 12) / 3) | 0, pb);
            pax = pa[0]; pay = pa[1]; paz = pa[2];
            pbx = pb[0]; pby = pb[1]; pbz = pb[2];
        }
        const ew = r * EDGE_WORDS, eh = r * EDGE_I16S, ebu = r * EDGE_BYTES;
        if (selfCheck) {
            pa[0] = pax; pa[1] = pay; pa[2] = paz;
            pb[0] = pbx; pb[1] = pby; pb[2] = pbz;
            for (let a = 0; a < 3; a += 1) {
                const d0 = Math.abs(ef32[ew + a] - pa[a]);
                const d1 = Math.abs(ef32[ew + 3 + a] - pb[a]);
                if (d0 > worstMoved) worstMoved = d0;
                if (d1 > worstMoved) worstMoved = d1;
            }
        }
        ef32[ew] = pax; ef32[ew + 1] = pay; ef32[ew + 2] = paz;
        ef32[ew + 3] = pbx; ef32[ew + 4] = pby; ef32[ew + 5] = pbz;
        if (fa >= 0 && fa < faceCount && edgeNormalOk[fa]) {
            const b = fa * 3;
            if (selfCheck) {
                for (let a = 0; a < 3; a += 1) {
                    const d = Math.abs(ei16[eh + 12 + a] * inv15 - edgeNormals[b + a]);
                    if (d > worstMoved) worstMoved = d;
                }
            }
            ei16[eh + 12] = _q15(edgeNormals[b]);
            ei16[eh + 13] = _q15(edgeNormals[b + 1]);
            ei16[eh + 14] = _q15(edgeNormals[b + 2]);
        }
        if (fb >= 0 && fb < faceCount && edgeNormalOk[fb]) {
            const b = fb * 3;
            if (selfCheck) {
                for (let a = 0; a < 3; a += 1) {
                    const d = Math.abs(ei16[eh + 16 + a] * inv15 - edgeNormals[b + a]);
                    if (d > worstMoved) worstMoved = d;
                }
            }
            ei16[eh + 16] = _q15(edgeNormals[b]);
            ei16[eh + 17] = _q15(edgeNormals[b + 1]);
            ei16[eh + 18] = _q15(edgeNormals[b + 2]);
        }
        const isStrandEdge = (fa >= 0 && fa < faceCount && edgeFaceStrand[fa] !== 0)
            || (fb >= 0 && fb < faceCount && edgeFaceStrand[fb] !== 0);
        const richNow = edgeRichPreset && isStrandEdge;
        const cM = richNow ? RICH_CREASE_M : cCosM;
        if (nCount >= 2) {
            const was = (eu8[ebu + 51] & 7) - 1;
            let now = 0;
            if (cM >= 0) {
                const d2 = Math.abs(
                    (ei16[eh + 12] * ei16[eh + 16]
                        + ei16[eh + 13] * ei16[eh + 17]
                        + ei16[eh + 14] * ei16[eh + 18]) * (inv15 * inv15));
                now = (d2 < cM / 1e6) ? 2 : 0;
            }
            if (was !== now) alwaysMoved += 1;
            eu8[ebu + 51] = (eu8[ebu + 51] & ~7) | ((now + 1) & 7);
        }
        if (byLetter) {
            const was2 = (eu8[ebu + 51] & 7) - 1;
            const now2 = isStrandEdge ? (was2 < 0 ? 2 : was2) : -1;
            if (was2 !== now2) alwaysMoved += 1;
            eu8[ebu + 51] = (eu8[ebu + 51] & ~7) | ((now2 + 1) & 7);
            if (nCount < 2) {
                const ia = ((oa % 12) / 3) | 0;
                oneSidedAt[oneSidedN] = mesh.faceStation[faceA]
                    + CORNER_DK[mesh.faceSurf[faceA] * 4 + ia];
                oneSided[oneSidedN++] = r;
            }
        }
        {
            const st0 = mesh.faceStation[faceA];
            if (st0 >= 0 && st0 < stationN) {
                allRowNext[r] = allRowHead[st0]; allRowHead[st0] = r;
            } else { allRowNext[r] = -1; }
        }
        touched += 1;
    }
    if (oneSidedN > 0) {
        const TOL = 0.02;
        for (let x = 0; x < oneSidedN; x += 1) {
            const rx = oneSided[x]; const bx = rx * EDGE_WORDS;
            if ((eu8[rx * EDGE_BYTES + 51] & 7) === 0) continue;
            const at = oneSidedAt[x];
            let found = false;
            for (let dz = -2; dz <= 2 && !found; dz += 1) {
                const cell = at + dz;
                if (cell < 0 || cell >= stationN) continue;
                for (let ry = allRowHead[cell]; ry >= 0; ry = allRowNext[ry]) {
                if (ry === rx) continue;
                const by = ry * EDGE_WORDS;
                const s0 = Math.max(
                    Math.abs(ef32[bx] - ef32[by]), Math.abs(ef32[bx + 1] - ef32[by + 1]),
                    Math.abs(ef32[bx + 2] - ef32[by + 2]), Math.abs(ef32[bx + 3] - ef32[by + 3]),
                    Math.abs(ef32[bx + 4] - ef32[by + 4]), Math.abs(ef32[bx + 5] - ef32[by + 5]));
                const s1 = Math.max(
                    Math.abs(ef32[bx] - ef32[by + 3]), Math.abs(ef32[bx + 1] - ef32[by + 4]),
                    Math.abs(ef32[bx + 2] - ef32[by + 5]), Math.abs(ef32[bx + 3] - ef32[by]),
                    Math.abs(ef32[bx + 4] - ef32[by + 1]), Math.abs(ef32[bx + 5] - ef32[by + 2]));
                if (s0 < TOL || s1 < TOL) {
                    eu8[rx * EDGE_BYTES + 51] &= ~7; alwaysMoved += 1;
                    found = true; break;
                }
                }
            }
        }
    }
    // ...and a weld the build made across a collapsed station, which this
    // frame may have opened. See clipOpenWelds.
    lastEdgeRefresh.openWelds = clipOpenWelds(mesh, ed);
    lastEdgeRefresh.oneSided = oneSidedN;
    lastEdgeRefresh.touched = touched;
    // 🔴 AND HOW FAR IT MOVED WHAT WAS THERE. Refreshed against the very mesh
    // it was built from, this must be zero: the rule reproduces the numbers the
    // edge pass wrote, or it is not the same rule. Any other frame it is
    // whatever the geometry moved, so the check is only meaningful at install -
    // which is exactly where a probe can make it.
    lastEdgeRefresh.worst = worstMoved;
    lastEdgeRefresh.ms = (typeof performance !== 'undefined')
        ? performance.now() - __t0 : 0;
    // ...and how many edges changed class, which at install must be none.
    lastEdgeRefresh.reclassified = alwaysMoved;
    if (!touched) { lastEdgeRefresh.why = 'no row named a source'; return false; }
    gl.bindBuffer(gl.ARRAY_BUFFER, bufInk);
    gl.bufferData(gl.ARRAY_BUFFER, ed, gl.STATIC_DRAW);
    return true;
}

/**
 * NEW GEOMETRY INTO THE SAME TEXTURES, which is the whole point of the exercise.
 *
 * A trajectory step changes where the atoms are and nothing else: the face
 * list, the flags, the colours and the palette are the same, so the instance
 * buffer is untouched and only the two geometry textures are written. That is
 * 35 KB against a 191 KB rebuild on 1UBQ, and no facesOf, no buildMeshPart and
 * no edge table.
 *
 * 🔴 THE SHAPE HAS TO MATCH OR IT IS A DIFFERENT MESH. Same station count, same
 * piece count, same face count - anything else means the topology moved, which
 * is exactly the case a folding trajectory presents, and the
 * caller has to rebuild instead. texSubImage2D into a texture sized for a
 * different structure would draw whatever was left of the old one.
 */
/**
 * DOES THE TABLE STILL DESCRIBE THIS MESH? The comparison half of
 * updateStations, split out because it is PURE and the update is not.
 *
 * 🔴 THE ORDER MATTERS AND IT IS NOT OBVIOUS. refreshSticksFrom runs facesOf
 * and buildMeshPart over every stick in the structure - real work, thousands of
 * rows - and updateStations can refuse afterwards, in which case that work is
 * thrown away and the frame rebuilds anyway. Asking the cheap question first
 * means a structure whose mapping does not hold pays nothing for a path it was
 * never going to take.
 */
/**
 * CAN THIS FRAME'S TABLE BE SPLICED INTO THE LAST ONE'S, AS ONE WINDOW?
 *
 * 🔴 MEASURED, AND THE ANSWER IS USUALLY NO - WHICH IS WHY THIS IS STILL A
 * DIAGNOSTIC AND NOT A PATH. See tests/splice_window.py for the numbers. A
 * step changes several SS runs at once, scattered along the chain, so the
 * first and last changed face are far apart and everything between them falls
 * into one window: on _traj_9fog.pdb the windows are 74-96% of the face list,
 * and on _traj_1tim.pdb they range from 0 faces to 82%. A partial rebuild
 * needs a PIECEWISE decomposition - one window per changed run - which is a
 * different and larger thing, and this is what says so with a number.
 *
 * When the secondary-structure assignment moves a few runs, almost every face
 * keeps its station and its piece and only the ones in those runs change - so
 * the new face list is the old one with a WINDOW replaced and every index after
 * it shifted by a constant. Measured on _traj_9fog.pdb, a step changes a median
 * 22 of 3,348 letters and touches 16 of ~579 runs; on _traj_1tim.pdb a spliced
 * frame was head 6686, window 9, tail 249 of 6944 rows.
 *
 * This decides whether that decomposition exists, and answers null the moment
 * it does not. It compares nothing but the MAPPING - station, surface and piece
 * per face - because that is exactly what stationsMatch refuses on and exactly
 * what the instance buffer holds.
 *
 * @returns {{head:number, prevTo:number, nextTo:number, dStation:number,
 *            dPiece:number}|null} the head is the first face that differs,
 *   prevTo/nextTo the first face of the unchanged tail in each list, and the
 *   two deltas what every tail index shifts by.
 */
let lastSplicePlan = null;

function stationSplicePlan(mesh) {
    if (!residentStations || !mesh) return null;
    const pS = residentStations.faceStation; const nS = mesh.faceStation;
    const pF = residentStations.faceSurf; const nF = mesh.faceSurf;
    const pP = residentStations.facePiece; const nP = mesh.facePiece;
    if (!pS || !nS || !pF || !nF || !pP || !nP) return null;
    const pN = residentStations.count;
    const nN = mesh.faceCount;
    if (!(pN > 0) || !(nN > 0)) return null;

    let head = 0;
    const lim = Math.min(pN, nN);
    while (head < lim && pS[head] === nS[head] && pF[head] === nF[head]
        && pP[head] === nP[head]) head += 1;
    if (head === lim && pN === nN) return null;   // identical: stationsMatch's job

    // 🔴 THE TAIL IS A CONSTANT SHIFT OR IT IS NOT A TAIL. A face after the
    // window keeps its geometry and its surface; what moves is WHICH station
    // and WHICH piece it points at, and that moves by however many stations and
    // pieces the window gained or lost. A tail whose faces shift by different
    // amounts is not a window at all - it is a reordering, and there is nothing
    // to splice.
    let dStation = 0; let dPiece = 0; let tail = 0;
    const room = lim - head;
    while (tail < room) {
        const a = pN - 1 - tail; const b = nN - 1 - tail;
        if (pF[a] !== nF[b]) break;
        const ds = nS[b] - pS[a]; const dp = nP[b] - pP[a];
        if (tail === 0) { dStation = ds; dPiece = dp; }
        else if (ds !== dStation || dp !== dPiece) break;
        tail += 1;
    }
    const plan = { head, prevTo: pN - tail, nextTo: nN - tail, dStation, dPiece,
        prevCount: pN, nextCount: nN };

    // 🔴 THE DECOMPOSITION IS CHECKED, NOT ASSERTED. A plan is only worth
    // anything if replaying it over the OLD mapping reproduces the NEW one
    // exactly - head verbatim, window from the new list, tail shifted by the
    // two deltas - and that is three lines to verify against the arrays both
    // already in hand. A wrong plan is a ribbon made of the wrong slices, which
    // is the fault stationsMatch exists to catch, so it is not left to an
    // argument about how the diff was computed.
    for (let i = 0; i < head; i += 1) {
        if (pS[i] !== nS[i] || pF[i] !== nF[i] || pP[i] !== nP[i]) return null;
    }
    for (let j = 0; j < pN - plan.prevTo; j += 1) {
        const a = pN - 1 - j; const b = nN - 1 - j;
        if (pF[a] !== nF[b] || nS[b] - pS[a] !== dStation
            || nP[b] - pP[a] !== dPiece) return null;
    }
    return plan;
}

function stationsMatch(mesh) {
    lastStationUpdate = null;
    if (!gl || !residentStations || !mesh) { lastStationUpdate = 'no table'; return false; }
    if (mesh.stationCount !== residentStations.stationCount
        || mesh.pieceCount !== residentStations.pieceCount) {
        lastStationUpdate = `${mesh.stationCount}/${mesh.pieceCount} stations and`
            + ` pieces against ${residentStations.stationCount}/`
            + `${residentStations.pieceCount}`;
        return false;
    }
    // 🔴 THE COUNTS AGREEING IS NOT THE MAPPING AGREEING, and that distinction
    // cost two rounds of a probe reporting a fast frame with the wrong picture.
    // geom.js cuts a piece at every ORIENTATION FOLD - where the face or width
    // normal crosses zero - and those follow the geometry, so a cut can MOVE
    // from one station to another while the number of pieces and stations stays
    // exactly the same. The instance buffer still says face f reads station k;
    // it now reads the wrong one, and the frame draws a plausible ribbon made
    // of the wrong slices.
    //
    // Measured on a 30-frame trajectory of 1TIM: frames 4 and 5 matched on
    // every count and drew 7.5% of the pixels differently.
    const a = residentStations.faceStation;
    const b = mesh.faceStation;
    if (!a || !b || a.length !== b.length) {
        lastStationUpdate = `faceStation ${a ? a.length : 'null'} against`
            + ` ${b ? b.length : 'null'}`;
        return false;
    }
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) {
            lastStationUpdate = `face ${i} of ${a.length} moved from station`
                + ` ${a[i]} to ${b[i]}`;
            return false;
        }
    }
    const pa = residentStations.facePiece;
    const pb = mesh.facePiece;
    for (let i = 0; i < pa.length; i += 1) {
        if (pa[i] !== pb[i]) {
            lastStationUpdate = `face ${i} of ${pa.length} moved from piece`
                + ` ${pa[i]} to ${pb[i]}`;
            return false;
        }
    }
    return true;
}

function updateStations(mesh) {
    if (!stationsMatch(mesh)) return false;
    // 🔴 THE PADDING BUFFER IS KEPT, NOT MADE. A texture row has to be whole, so
    // the data is copied into a w*h*4 array before upload - and allocating that
    // every frame put 8.7% of a step in this one function, plus its share of the
    // collector. It is the same size every frame while the topology holds.
    const put = (tex, w, floats, texels, slot) => {
        const h = Math.ceil(texels / w);
        const need = w * h * 4;
        let padded = residentStations[slot];
        if (!padded || padded.length !== need) {
            padded = new Float32Array(need);
            residentStations[slot] = padded;
        }
        padded.set(floats.subarray(0, Math.min(floats.length, need)));
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, padded);
    };
    put(residentStations.stationTex, residentStations.stationW,
        mesh.stations, mesh.stationCount * 4, 'stationPad');
    put(residentStations.pieceTex, residentStations.pieceW,
        mesh.pieces, Math.max(1, mesh.pieceCount * 2), 'piecePad');
    // ...and, for a probe only, a COPY of what went up. The arrays are
    // subarrays of a scratch buffer that the next capture overwrites, so a
    // reference kept here would compare the next frame with itself - which is
    // the trap residentStations' own comment describes about faceStation.
    if (_DBG.stationFloatProbe) {
        _DBG.lastStations = Float32Array.from(mesh.stations);
        _DBG.lastPieces = Float32Array.from(mesh.pieces);
    }
    // 🔴 A PROBE'S LEVER, AND THE ANSWER IT GAVE. Lane 6 of a station row is
    // `kAvg`, the one float in the row that is geometry rather than topology,
    // and it is written once per BUILD. The station vertex shader is supposed
    // to ignore it - `aK` is substituted for `aKFresh`, read from the piece
    // texture, which IS rewritten every frame. Refreshing lane 6 as well
    // changes nothing, which is what says the substitution reaches every face
    // that reads it; tests/outline_sync.py sets the flag and compares. Kept
    // because the question comes back whenever a lane moves between the row and
    // the piece texture, and it costs one property read a frame while off.
    if (_DBG.freshKAvg && residentStations.rows && mesh.pieces) {
        const rw = residentStations.rows;
        const pcs = mesh.pieces;
        let moved = 0;
        for (let f = 0; f < residentStations.count; f += 1) {
            const pid = residentStations.facePiece[f];
            const k = pcs[pid * 8 + 3];
            const at = f * STATION_ROW + 6;
            if (rw[at] !== k) { rw[at] = k; moved += 1; }
        }
        if (moved) {
            gl.bindBuffer(gl.ARRAY_BUFFER, residentStations.buf);
            gl.bufferData(gl.ARRAY_BUFFER, rw, gl.DYNAMIC_DRAW);
        }
    }
    // 🔴 AND THE MESH'S BOUNDS MOVE WITH IT. `resident` still holds frame 0's
    // centroids and depth range, and both are read every draw: shadeRange maps
    // depth to shading from the centroids, uZRange from zMin/zMax. Left behind,
    // the whole structure shades as though it were still where it started -
    // 5.4% of the pixels, at a worst channel of 224, from geometry that is
    // otherwise exactly right.
    //
    // The centroids are the four corners averaged, which is the same arithmetic
    // the shader does, on the CPU once a face. srKey is cleared because
    // shadeRange caches on the rotation and the face count, neither of which
    // changes when a trajectory steps.
    // 🔴 >=, NOT ===. This was an equality, so the whole centroid and radius
    // pass was skipped the moment the mesh held anything the table does not
    // describe - which is every structure with a side chain or a ligand
    // showing. The shade range and the depth range then stayed at the build
    // frame, which is the 5.4%-of-pixels fault this comment warns about,
    // reintroduced by the guard meant to protect it. Only the first
    // residentStations.count entries are written here; refreshSticksFrom fills
    // its own spans and reports its own radius, and the two are combined below.
    if (resident && resident.centroids
        && resident.centroids.length >= residentStations.count * 3) {
        // ...and the sticks' own radius, which is computed over geometry this
        // loop never sees. Taking only the ribbon's would shrink the depth
        // range whenever a side chain reaches further out than the backbone.
        const stickRad = (lastStickRefresh && lastStickRefresh.rad) || 0;
        const radius = Math.max(
            stationBoundsInto(mesh, resident.centroids, residentStations.count),
            stickRad);
        resident.zMin = -radius;
        resident.zMax = radius;
        resident.rad = radius;
        invalidateShadeRange(true);
    }
    // ...and the outline moves with the surfaces, or the ribbon steps out of
    // its own edges. See refreshEdgesFromStations for what it can and cannot
    // redo.
    refreshEdgesFromStations(mesh);
    _stationCornersCount = 0;
    _stationCornersMesh = null;
    if (residentStations.stations && residentStations.stations.length === mesh.stations.length) {
        residentStations.stations.set(mesh.stations);
    } else {
        residentStations.stations = new Float32Array(mesh.stations);
    }
    if (_DBG.edgeTopology) _DBG.edgeTopologyResult = edgeTopology(mesh);
    residentStations.stale = false;
    return true;
}

/**
 * THE RIBBON'S CENTROIDS AND RADIUS, FROM THE STATION TABLE.
 *
 * 🔴 AND IT IS SHARED WITH THE BUILD FOR A REASON THAT COST AN INVESTIGATION.
 * A build took this from the faces' own corners and a station update took it
 * from the table, and the two agree to about 2.5e-7 - the same 3.7e-06 A the
 * station rule reproduces a corner to. That difference is invisible until you
 * remember what it feeds: uZRange, which maps EVERY vertex's depth. Where two
 * surfaces are coincident - and the two sides of a zero-thickness Richardson
 * helix are exactly that - the depth test picks a different winner, and the
 * reader sees the other side of the slab: the same hue at a different
 * lightness, on a handful of antialiased pixels, on the frames that did not
 * rebuild. tests/outline_sync.py found 8 frames in 20 that way, with every
 * other byte on the card identical.
 *
 * So both paths ask this function, and the answer is the same number.
 */
function stationBoundsInto(mesh, cen, count) {
    {
        const st = mesh.stations;
        let rad = 0;
        const needCorners = count * 12;
        if (_stationCornersScratch.length < needCorners) {
            _stationCornersScratch = new Float32Array(Math.max(needCorners, _stationCornersScratch.length * 2));
        }
        const sc = _stationCornersScratch;
        _stationCornersCount = count;
        _stationCornersMesh = mesh;
        for (let f = 0; f < count; f += 1) {
            const k = mesh.faceStation[f];
            const surf = mesh.faceSurf[f];
            const o0 = k * 16;
            const cb = f * 12;
            const ci = f * 3;
            if (surf === 6) {
                const c0x = st[o0]; const c0y = st[o0 + 1]; const c0z = st[o0 + 2];
                const c1x = st[o0 + 4]; const c1y = st[o0 + 5]; const c1z = st[o0 + 6];
                const c2x = st[o0 + 8]; const c2y = st[o0 + 9]; const c2z = st[o0 + 10];
                const c3x = st[o0 + 12]; const c3y = st[o0 + 13]; const c3z = st[o0 + 14];
                sc[cb] = c0x; sc[cb + 1] = c0y; sc[cb + 2] = c0z;
                sc[cb + 3] = c1x; sc[cb + 4] = c1y; sc[cb + 5] = c1z;
                sc[cb + 6] = c2x; sc[cb + 7] = c2y; sc[cb + 8] = c2z;
                sc[cb + 9] = c3x; sc[cb + 10] = c3y; sc[cb + 11] = c3z;
                cen[ci] = (c0x + c1x + c2x + c3x) * 0.25;
                cen[ci + 1] = (c0y + c1y + c2y + c3y) * 0.25;
                cen[ci + 2] = (c0z + c1z + c2z + c3z) * 0.25;
                const d0 = c0x * c0x + c0y * c0y + c0z * c0z;
                const d1 = c1x * c1x + c1y * c1y + c1z * c1z;
                const d2 = c2x * c2x + c2y * c2y + c2z * c2z;
                const d3 = c3x * c3x + c3y * c3y + c3z * c3z;
                if (d0 > rad) rad = d0;
                if (d1 > rad) rad = d1;
                if (d2 > rad) rad = d2;
                if (d3 > rad) rad = d3;
                continue;
            }
            const cap = surf === 4 || surf === 5;
            const o1 = cap ? o0 : (k + 1) * 16;
            let sA0; let sA1; let sB0; let sB1;
            if (cap)              { sA0 = 1; sA1 = 1; sB0 = -1; sB1 = -1; }
            else if (surf === 0)  { sA0 = 1; sA1 = 1; sB0 = -1; sB1 = 1; }
            else if (surf === 1)  { sA0 = 1; sA1 = -1; sB0 = -1; sB1 = -1; }
            else if (surf === 2)  { sA0 = 1; sA1 = 1; sB0 = 1; sB1 = -1; }
            else if (surf === 3)  { sA0 = -1; sA1 = 1; sB0 = -1; sB1 = -1; }
            else if (surf === 7)  { sA0 = 1; sA1 = 1; sB0 = -1; sB1 = 1; }
            else if (surf === 8)  { sA0 = -1; sA1 = 1; sB0 = -1; sB1 = -1; }
            else if (surf === 9)  { sA0 = -1; sA1 = -1; sB0 = 1; sB1 = -1; }
            else if (surf === 10) { sA0 = 1; sA1 = -1; sB0 = 1; sB1 = 1; }
            else                  { sA0 = 0; sA1 = 0; sB0 = 0; sB1 = 0; }
            // 🔴 THE RADIUS IS THE FARTHEST CORNER, NOT THE FARTHEST CENTROID
            // COMPONENT. buildMeshPart takes max sqrt(x^2+y^2+z^2) over the
            // corners; a max of |component| over the centroids is a different
            // and smaller number, and it feeds the focal length and the depth
            // range, so the whole frame shades and outlines to a slightly wrong
            // scale. Worth 0.06% of the pixels with outlines on.
            const hwA = st[o0 + 3]; const htA = st[o0 + 7];
            const hwB = st[o1 + 3]; const htB = st[o1 + 7];
            const hwAsA0 = hwA * sA0; const htAsA1 = htA * sA1;
            const hwAsB0 = hwA * sB0; const htAsB1 = htA * sB1;
            const hwBsB0 = hwB * sB0; const htBsB1 = htB * sB1;
            const hwBsA0 = hwB * sA0; const htBsA1 = htB * sA1;

            const mAx = st[o0]; const uAx = st[o0 + 4]; const wAx = st[o0 + 8];
            const mBx = st[o1]; const uBx = st[o1 + 4]; const wBx = st[o1 + 8];
            const c0x = mAx + wAx * hwAsA0 + uAx * htAsA1;
            const c1x = mAx + wAx * hwAsB0 + uAx * htAsB1;
            const c2x = mBx + wBx * hwBsB0 + uBx * htBsB1;
            const c3x = mBx + wBx * hwBsA0 + uBx * htBsA1;

            const mAy = st[o0 + 1]; const uAy = st[o0 + 5]; const wAy = st[o0 + 9];
            const mBy = st[o1 + 1]; const uBy = st[o1 + 5]; const wBy = st[o1 + 9];
            const c0y = mAy + wAy * hwAsA0 + uAy * htAsA1;
            const c1y = mAy + wAy * hwAsB0 + uAy * htAsB1;
            const c2y = mBy + wBy * hwBsB0 + uBy * htBsB1;
            const c3y = mBy + wBy * hwBsA0 + uBy * htBsA1;

            const mAz = st[o0 + 2]; const uAz = st[o0 + 6]; const wAz = st[o0 + 10];
            const mBz = st[o1 + 2]; const uBz = st[o1 + 6]; const wBz = st[o1 + 10];
            const c0z = mAz + wAz * hwAsA0 + uAz * htAsA1;
            const c1z = mAz + wAz * hwAsB0 + uAz * htAsB1;
            const c2z = mBz + wBz * hwBsB0 + uBz * htBsB1;
            const c3z = mBz + wBz * hwBsA0 + uBz * htBsA1;

            sc[cb] = c0x; sc[cb + 1] = c0y; sc[cb + 2] = c0z;
            if (cap) {
                const pmx = mAx + wAx * hwA - uAx * htA;
                const pmy = mAy + wAy * hwA - uAy * htA;
                const pmz = mAz + wAz * hwA - uAz * htA;
                const mpx = mAx - wAx * hwA + uAx * htA;
                const mpy = mAy - wAy * hwA + uAy * htA;
                const mpz = mAz - wAz * hwA + uAz * htA;
                if (surf === 4) {
                    sc[cb + 3] = pmx; sc[cb + 4] = pmy; sc[cb + 5] = pmz;
                    sc[cb + 9] = mpx; sc[cb + 10] = mpy; sc[cb + 11] = mpz;
                } else {
                    sc[cb + 3] = mpx; sc[cb + 4] = mpy; sc[cb + 5] = mpz;
                    sc[cb + 9] = pmx; sc[cb + 10] = pmy; sc[cb + 11] = pmz;
                }
                sc[cb + 6] = c1x; sc[cb + 7] = c1y; sc[cb + 8] = c1z;
            } else {
                sc[cb + 3] = c1x; sc[cb + 4] = c1y; sc[cb + 5] = c1z;
                sc[cb + 6] = c2x; sc[cb + 7] = c2y; sc[cb + 8] = c2z;
                sc[cb + 9] = c3x; sc[cb + 10] = c3y; sc[cb + 11] = c3z;
            }

            cen[ci] = (c0x + c1x + c2x + c3x) * 0.25;
            cen[ci + 1] = (c0y + c1y + c2y + c3y) * 0.25;
            cen[ci + 2] = (c0z + c1z + c2z + c3z) * 0.25;

            const d0 = c0x * c0x + c0y * c0y + c0z * c0z;
            const d1 = c1x * c1x + c1y * c1y + c1z * c1z;
            const d2 = c2x * c2x + c2y * c2y + c2z * c2z;
            const d3 = c3x * c3x + c3y * c3y + c3z * c3z;
            if (d0 > rad) rad = d0;
            if (d1 > rad) rad = d1;
            if (d2 > rad) rad = d2;
            if (d3 > rad) rad = d3;
        }
        return Math.sqrt(rad);
    }
}

/**
 * THE TWO MEASUREMENTS STAGE 2 OF THE EDGE PLAN RESTS ON.
 *
 * The plan replaces the edge table's key - a hash of a corner POSITION - with
 * `station * 4 + variant`, the corner's identity in the station table. Two
 * things have to be true for that to be the same key:
 *
 *   1. NO TWO DISTINCT CORNER IDENTITIES MAY SHARE A POSITION. Where they do,
 *      the position hash welds two faces the integer key would leave apart -
 *      so the integer key would need canonicalising, and that is machinery
 *      worth pricing before it is written. Piece boundaries are the suspect:
 *      a fold cut splits one run into two pieces whose facing stations sit at
 *      the same place.
 *   2. HOW MUCH OF THE ADJACENCY IS STRIP-INTERNAL - an edge shared by two
 *      faces of one piece a station apart, which the topology gives directly -
 *      against found by coincidence. That is what says whether stage 4 can
 *      drop the table or only shrink it.
 *
 * Both are read off the SHIPPED arrays: the station table for the corners, and
 * `edSrc` for the edges, which is the provenance the refresh already draws
 * from. Nothing here is a second implementation of anything - the corner rule
 * is `cornerOf`'s, copied deliberately so that a divergence between them shows
 * up as a coincidence count rather than hiding.
 */
function edgeTopology(mesh) {
    if (!mesh || !residentEdges || !residentStations) return null;
    const st = mesh.stations;
    const FS = mesh.faceStation; const FU = mesh.faceSurf;
    const FP = mesh.facePiece;
    const nF = mesh.faceCount;
    // the corner rule, station and variant - cornerOf's, with the position
    const cornerAt = (face, idx, out) => {
        const k = FS[face]; const surf = FU[face];
        if (surf === 6) {
            const o = k * 16 + idx * 4;
            out[0] = st[o]; out[1] = st[o + 1]; out[2] = st[o + 2];
            return k * 4 + idx;
        }
        const t = surf * 4 + idx;
        const sw = CORNER_SW[t]; const sg = CORNER_SG[t];
        const at = k + CORNER_DK[t];
        const o = at * 16;
        const hw = st[o + 3]; const ht = st[o + 7];
        out[0] = st[o] + st[o + 8] * hw * sw + st[o + 4] * ht * sg;
        out[1] = st[o + 1] + st[o + 9] * hw * sw + st[o + 5] * ht * sg;
        out[2] = st[o + 2] + st[o + 10] * hw * sw + st[o + 6] * ht * sg;
        // the identity: four variants a station, the two signs
        return at * 4 + (sw > 0 ? 0 : 2) + (sg > 0 ? 0 : 1);
    };
    // ...hashed exactly as hashAt does, so this asks the question the edge
    // table actually asks and not a tidier one.
    const p = [0, 0, 0];
    const classes = new Map();       // position hash -> first corner key seen
    const multi = new Map();         // ...and the classes that hold more
    let corners = 0;
    for (let f = 0; f < nF; f += 1) {
        for (let idx = 0; idx < 4; idx += 1) {
            const key = cornerAt(f, idx, p);
            const h = (Math.round(p[0] * 1000) * 73856093
                ^ Math.round(p[1] * 1000) * 19349663
                ^ Math.round(p[2] * 1000) * 83492791) >>> 0;
            corners += 1;
            const had = classes.get(h);
            if (had === undefined) { classes.set(h, key); continue; }
            if (had === key) continue;
            let sset = multi.get(h);
            if (!sset) { sset = new Set([had]); multi.set(h, sset); }
            sset.add(key);
        }
    }
    // ...and WHICH piece each station belongs to, so a coincidence can be told
    // apart from a fold-back inside one piece. A rib face at station k spans k
    // and k+1 and names its own piece, so the faces are the mapping.
    const stationPiece = new Map();
    for (let f = 0; f < nF; f += 1) {
        stationPiece.set(FS[f], FP[f]);
        if (FU[f] < 4) stationPiece.set(FS[f] + 1, FP[f]);
    }
    let crossStation = 0; let crossVariant = 0;
    let crossPiece = 0; let withinPiece = 0;
    for (const sset of multi.values()) {
        const stations = new Set();
        const pieces = new Set();
        for (const key of sset) {
            const k = (key / 4) | 0;
            stations.add(k); pieces.add(stationPiece.get(k));
        }
        if (stations.size > 1) {
            crossStation += 1;
            if (pieces.size > 1) crossPiece += 1; else withinPiece += 1;
        } else crossVariant += 1;
    }

    // ---- and what the edges are made of -------------------------------
    const { edSrc } = residentEdges;
    const rows = residentEdges.ed.length / ED_FLOATS;
    let internal = 0; let boundaryEdge = 0; let other = 0; let contacts = 0;
    for (let r = 0; r < rows; r += 1) {
        const oa = edSrc[r * 6];
        if (oa < 0) { contacts += 1; continue; }
        const fa = edSrc[r * 6 + 2];
        const fb = edSrc[r * 6 + 3];
        if (fa < 0 || fb < 0) { boundaryEdge += 1; continue; }
        // ...and an edge whose faces are past the table is a TAIL edge - a
        // side chain, a ligand, a lone atom. The table covers the ribbon part
        // only, and those faces have no station at all, so they are neither
        // internal nor a failure of the topology.
        if (fa >= nF || fb >= nF) { other += 1; continue; }
        const sameP = FP[fa] === FP[fb];
        const dk = Math.abs(FS[fa] - FS[fb]);
        const rib = FU[fa] < 4 && FU[fb] < 4;
        if (sameP && rib && dk <= 1) internal += 1; else other += 1;
    }
    return {
        faces: nF, corners, classes: classes.size,
        coincident: multi.size, crossStation, crossVariant,
        crossPiece, withinPiece, pieces: mesh.pieceCount,
        stations: mesh.stationCount,
        rows, internal, boundaryEdge, other, contacts,
    };
}

/**
 * THE STICKS, REBUILT AND WRITTEN BACK OVER THEIR OWN SPANS.
 *
 * A station table describes rib prims. Everything else is a stick - side
 * chains, ligands, contacts, lone atoms - and a stick has no station: it is two
 * endpoints and a radius, not a swept slab, so there is nothing for the station
 * shader to interpolate. Those rows used to be issued from the buffer exactly
 * as they were built, which drew them at the frame the mesh was built for:
 * 1.53% of the frame on 1TIM with 74 side chains showing, standing still while
 * the backbone moved.
 *
 * So they are rebuilt, and only they. makeResident keeps three parts - ribbon,
 * other sticks, side chains - and installParts now records where each landed.
 * This runs facesOf and buildMeshPart over the NON-RIB prims alone and writes
 * the two stick parts back over their spans, skipping everything a rebuild
 * would also redo: the ribbon's faces and mesh, the ribbon hash, the edge
 * adjacency and crease pass, and the reallocation of every buffer.
 *
 * 🔴 IT IS ALL-OR-NOTHING, AND IT VALIDATES BEFORE IT WRITES. A span is only
 * usable while the part's size is unchanged; a side chain appearing would move
 * every offset after it. Both parts are built and checked before either is
 * uploaded, so a refusal leaves the buffers exactly as they were and the caller
 * can fall back to a full rebuild with nothing half-written.
 *
 * 🔴 AND THE TABLE MUST COVER EXACTLY THE FIRST PART. The tail is assumed to be
 * the two stick parts and nothing else; if the station table covers fewer faces
 * than part 0 holds - a piece that yielded nothing, a prim with no frame - then
 * leftover ribbon faces are in the tail too, the spans no longer describe what
 * is there, and this declines rather than writing over the wrong rows.
 */
function refreshSticksFrom(prims, scale, prm) {
    lastStickRefresh = { why: null, rows: 0, edges: 0 };
    if (!gl || !resident || !residentPartSpans || residentPartSpans.length < 3) {
        lastStickRefresh.why = 'no part spans';
        return false;
    }
    // 🔴 THE TABLE COVERS THE RIBBON, AND THE SIDE CHAINS WITH IT WHENEVER
    // THEY ARE STATIONED - so what it must equal is the whole station-covered
    // PREFIX, which is one part or two depending on the layout above. Written
    // as part 0 alone, a structure showing side chains AND carrying a ligand
    // refused here on every frame: measured on an AlphaFold 3 fold, the table
    // covering 2,702 faces against a 930-face ribbon, 25 of 25 steps rebuilt -
    // and after twelve of them `stationTries` gave the object up altogether,
    // so the path switched itself off and the whole trajectory ran on rebuilds.
    const covered = residentStationedSide
        ? residentPartSpans[0].count + residentPartSpans[1].count
        : residentPartSpans[0].count;
    if (!residentStations || residentStations.count !== covered) {
        lastStickRefresh.why = `stations cover ${residentStations
            ? residentStations.count : 0} faces and the stationed parts hold`
            + ` ${covered} - the tail is not just sticks`;
        return false;
    }
    const P0 = prm || defaultParams();
    const rest = [];
    for (const q of prims) {
        if (q && !(q.kind === 'rib' && q.Lp) && !(q.kind === 'stickFace' && q.stA) && !(q.kind === 'joint' && q.pts)) rest.push(q);
    }
    // consume:false - the caller's prim list is still the station table's
    const built = facesOf(rest, P0, false);
    const groups = [[], [], []];
    for (const f of built.faces) groups[faceGroup(f)].push(f);
    // A face from a non-rib prim that still claims part 0 would belong to the
    // one part this cannot rewrite. faceGroup sends a lone atom's disc to part
    // 1, which is what used to land here, so this is now a guard against a new
    // prim kind rather than an expected outcome - and it still declines rather
    // than writing over the wrong rows.
    if (groups[0].length) {
        lastStickRefresh.why = `${groups[0].length} non-stick faces came from`
            + ' prims the station table does not cover';
        return false;
    }
    // ...and the side chains are the station table's when they are stationed:
    // their prims carry stations, so the filter above already dropped them and
    // `groups[2]` is empty. Rebuilding that part would write zero rows over a
    // span that holds none and refuse on the length. What is left to rebuild
    // is the `other` group, and the span it landed in is the LAST one in that
    // layout rather than the middle one.
    if (residentStationedSide && groups[2].length) {
        lastStickRefresh.why = `${groups[2].length} side-chain faces came from`
            + ' prims the station table was supposed to cover';
        return false;
    }
    const made = [];
    const rebuild = residentStationedSide ? [[1, 2]] : [[1, 1], [2, 2]];
    for (const [g, si] of rebuild) {
        const span = residentPartSpans[si];
        const part = buildMeshPart(groups[g], scale, P0, g === 1 ? built.lines : null);
        const eLen = part.edges ? part.edges.length : 0;
        if (part.fill.length !== span.fillLen || eLen !== span.edgeLen
            || part.centroids.length !== span.cenLen) {
            lastStickRefresh.why = `part ${si} rebuilt to ${part.fill.length / FILL_STRIDE}`
                + ` rows and ${eLen / ED_FLOATS} edges, against`
                + ` ${span.fillLen / FILL_STRIDE} and ${span.edgeLen / ED_FLOATS}`;
            return false;
        }
        made.push({ span, part });
    }
    // ...nothing above has written anything. From here it all lands.
    let rad = 0;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf3);
    for (const { span, part } of made) {
        gl.bufferSubData(gl.ARRAY_BUFFER, span.fillAt * 4, part.fill);
        // the shade range is measured off these, so they move with the geometry
        if (resident.centroids && resident.centroids.length >= span.cenAt + span.cenLen) {
            resident.centroids.set(part.centroids, span.cenAt);
            invalidateShadeRange(false);
        }
        if (part.rad > rad) rad = part.rad;
        lastStickRefresh.rows += part.fill.length / FILL_STRIDE;
        // 🔴 THE OUTLINE GOES INTO THE KEPT ARRAY AS WELL AS THE BUFFER.
        // refreshEdgesFromStations rewrites the ribbon's edges in residentEdges.ed
        // and then uploads the WHOLE array - so a stick edge written only to the
        // card is overwritten by the stale copy a moment later, and the side
        // chains keep their old outline while their fills move.
        if (part.edges && part.edges.length) {
            if (residentEdges && residentEdges.ed
                && residentEdges.ed.length >= span.edgeAt + span.edgeLen) {
                residentEdges.ed.set(part.edges, span.edgeAt);
            }
            if (bufInk) {
                gl.bindBuffer(gl.ARRAY_BUFFER, bufInk);
                gl.bufferSubData(gl.ARRAY_BUFFER, span.edgeAt * 4, part.edges);
                gl.bindBuffer(gl.ARRAY_BUFFER, buf3);
            }
            lastStickRefresh.edges += part.edges.length / ED_FLOATS;
        }
    }
    residentHasContacts = made.some(({ part }) => part.hasContacts);
    lastStickRefresh.rad = rad;
    return true;
}

/** Drop what the card holds for the station path. */
function clearResidentStations() {
    if (!gl || !residentStations) { residentStations = null; return; }
    if (residentStations.buf) dropGLBuf(residentStations.buf);
    if (residentStations.stationTex) dropGLTex(residentStations.stationTex);
    if (residentStations.pieceTex) dropGLTex(residentStations.pieceTex);
    residentStations = null;
}

/**
 * Turn the station path on or off for the next draw.
 *
 * 🔴 IT IS NOT A PICTURE SETTING AND MUST NOT BECOME ONE. Two paths drawing the
 * same frame is a state for developing and measuring in, not for shipping: the
 * moment a reader can reach it, "which one drew this" becomes a question every
 * bug report has to answer first.
 */
function setStationDraw(on) {
    stationDraw = !!on;
    if (stationDraw && gl) {
        shadowUniforms(gl);
        ensureStationProg();
    }
}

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
function shadowUniforms(g) {
    if (g.__py2dmolShadow) return;
    g.__py2dmolShadow = true;
    const owner = new WeakMap();
    const getLoc = g.getUniformLocation.bind(g);
    g.getUniformLocation = (p, name) => {
        const loc = getLoc(p, name);
        if (loc) owner.set(loc, [p, String(name).replace(/\[0\]$/, '')]);
        return loc;
    };
    for (const k of UNIFORM_SETTERS) {
        const f = g[k];
        if (typeof f !== 'function') continue;
        g[k] = function (loc) {
            f.apply(g, arguments);
            if (!stationDraw || !progStations) return;
            const o = loc && owner.get(loc);
            if (!o || o[0] !== progStations) return;
            let m = uniformShadow.get(o[0]);
            if (!m) uniformShadow.set(o[0], m = new Map());
            const args = Array.prototype.slice.call(arguments, 1);
            if (args.length >= 2 && args[1] && typeof args[1].slice === 'function' && ArrayBuffer.isView(args[1])) {
                args[1] = args[1].slice();
            }
            m.set(o[1], [f, args]);
        };
    }
}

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
function mirrorUniforms(src, dst) {
    if (dst && dst._uc) dst._uc.fill(NaN);
    const n = gl.getProgramParameter(src, gl.ACTIVE_UNIFORMS);
    const shadow = (typeof window !== 'undefined' && _DBG.mirrorReadback)
        ? null : uniformShadow.get(src);
    gl.useProgram(dst);
    for (let i = 0; i < n; i += 1) {
        const info = gl.getActiveUniform(src, i);
        if (!info) continue;
        const name = info.name.replace(/\[0\]$/, '');
        const to = uLoc(dst, name);
        if (!to) continue;                   // dst may not use it; that is fine
        let v;
        if (shadow) {
            const rec = shadow.get(name);
            if (rec) { rec[0].call(gl, to, ...rec[1]); continue; }
            v = UNIFORM_ZERO[info.type];
            if (v === undefined) continue;
        } else {
            const from = uLoc(src, name);
            if (!from) continue;
            v = gl.getUniform(src, from);
        }
        switch (info.type) {
        case gl.FLOAT: gl.uniform1f(to, v); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(to, v); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(to, v); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(to, v); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(to, false, v); break;
        case gl.FLOAT_MAT4: gl.uniformMatrix4fv(to, false, v); break;
        case gl.INT:
        case gl.BOOL:
        case gl.SAMPLER_2D:
        case gl.SAMPLER_CUBE: gl.uniform1i(to, v); break;
        default: break;
        }
    }
}

const capInstances = (n) => (instanceLimit >= 0 ? Math.min(n, instanceLimit) : n);

function drawResident(cv, prm, prmAO) {
    const P0 = prm || defaultParams();
    if (P0.ortho !== undefined) setOrtho(P0.ortho);
    if (!resident) return;              // nothing built yet; the caller builds
    const wantAO = !!prmAO && ensureOcc(activeW, activeH);
    if (stationDraw && residentStations && !residentStations.stale) ensureStationProg();
    // 🔴 ONE DRAW PATH, TWO WAYS OF FEEDING IT. The station program is the same
    // shader reading its geometry from a texture instead of from the instance
    // row (see VS3D_STATIONS), so everything below - the AO prepass, the ink,
    // the forty-odd uniforms - is identical and must not be forked. Only the
    // program handle and the attribute binding differ.
    // 🔴 AND ONLY WHILE THE TABLE IS CURRENT. A rebuild replaces the mesh and
    // leaves the stations describing the frame before it; drawing from them
    // then puts a correct picture's flags and colours on the previous frame's
    // geometry. Measured at 18.8% of pixels the first time a rebuild followed a
    // decline. The rebuild marks them stale and the draw falls back until a
    // caller installs again.
    const useStations = !!(stationDraw && progStations && residentStations
        && !residentStations.stale);
    const useClean = !useStations && canUseCleanCartoon(wantAO);
    ensureCartoonProgs(!!(P0.ink || residentHasContacts), useClean);
    const activeClean = useClean && !cleanProgsFailed && !!prog3Clean;
    const P = useStations ? progStations : (activeClean ? prog3Clean : prog3);
    // WHICH OF THE TWO PROGRAMS DREW, for a probe. They are different shaders
    // over different buffers, and a frame that falls back to the fill program
    // draws the ribbon from rows the station path does not build.
    if (typeof window !== 'undefined') {
        _DBG.drawProgram = useStations ? 'stations' : 'fill';
        _DBG.drawStale = residentStations ? !!residentStations.stale : null;
    }
    gl.useProgram(P);
    const dstFbo = layerTargetFbo || null;
    const dstVX = dstFbo ? 0 : activeVX;
    const dstVY = dstFbo ? 0 : activeVY;
    const dstToScreen = !dstFbo;
    if (dstFbo) gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    setActiveViewport(dstVX, dstVY, activeW, activeH, dstToScreen);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    if (!composeKeepFrame) {
        clearToPaper();
        gl.clearDepth(1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    const stride = (useStations ? STATION_ROW : FILL_STRIDE) * 4;
    const ul = getPDrawULocs(P);
    const activeVbo = useStations ? residentStations.buf : buf3;
    let activeVao = null;
    if (useStations) {
        activeVao = getOrCreateVAO(P, activeVbo, () => {
            const bindVaoAttr = (name, size, off) => {
                const l = aLoc(P, name);
                if (l < 0) return;
                gl.enableVertexAttribArray(l);
                gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, off);
                gl.vertexAttribDivisor(l, 1);
            };
            bindVaoAttr('aStation', 1, 0); bindVaoAttr('aSurf', 1, 4); bindVaoAttr('aPiece', 1, 8);
            bindVaoAttr('aBase', 3, 12);
            bindVaoAttr('aFlags0', 4, 24); bindVaoAttr('aFlags1', 4, 40); bindVaoAttr('aFlags2', 4, 56);
        });
    } else {
        activeVao = getOrCreateVAO(P, activeVbo, () => bindPackedFillVAO(P, 0));
    }
    if (useStations) {
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, residentStations.stationTex);
        gl.uniform1i(ul.uStations, 4);
        gl.uniform1f(ul.uStationW, residentStations.stationW);
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, residentStations.pieceTex);
        gl.uniform1i(ul.uPieces, 5);
        gl.uniform1f(ul.uPieceW, residentStations.pieceW);
        gl.activeTexture(gl.TEXTURE0);
    }
    const R = currentRot();
    gl.uniformMatrix3fv(ul.uRot, false, setRotMat3(R));
    setU2f(P, 56, ul.uSize, activeW, activeH);
    setU2f(P, 58, ul.uViewportOrg, dstVX, dstVY);
    const dzprog3 = shiftZ();
    let zr3 = composeZ || [resident.zMin + dzprog3, resident.zMax + dzprog3];
    if (!composeZ && P0.layerZPad) zr3 = P0.layerZPad(zr3);
    activeZRange = zr3;
    gl.uniform2f(ul.uZRange, zr3[0], zr3[1]);
    gl.uniform3f(ul.uShift,
        viewShift[0], viewShift[1], viewShift[2]);
    if (P0.depthFloor < 1) {
        const sr = shadeRange();
        setU2f(P, 62, ul.uShadeRange, sr[0] + dzprog3, sr[1] + dzprog3);
    } else {
        setU2f(P, 62, ul.uShadeRange, 0, 1);
    }
    setU1f(P, 60, ul.uScale, drawScale());
    uploadClip(P, drawScale());
    setU1f(P, 21, ul.uPersp, isPersp() ? 1 : 0);
    setU1f(P, 22, ul.uFL, focalLength());
    setU1f(P, 23, ul.uShowRibbon, showRibbon ? 1 : 0);
    setU1f(P, 24, ul.uShowSticks, showSticks ? 1 : 0);
    setU1f(P, 45, ul.uDiscInk, P0.ink ? P0.inkWidth * pixelRatio : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, visTex);
    setU1i(P, 25, ul.uVis, 0);
    setU1f(P, 53, ul.uVisW, (visTex && visData && !visData._isDefaultSolid) ? visW : 0);
    setU1f(P, 54, ul.uVisN, (resMap && resMap.nBase) ? resMap.nBase : 1);
    uploadStateUniforms(P, (prm && prm.renderer) || appOwner, false);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, palTex);
    setU1i(P, 26, ul.uPal, 1);
    setU1f(P, 55, ul.uPalW, palTex ? palW : 0);
    gl.activeTexture(gl.TEXTURE0);
    setU1f(P, 28, ul.uFlatCull, P0.flatCull ? 1 : 0);
    setU3f(P, 29, ul.uPaper, PAPER[0], PAPER[1], PAPER[2]);
    const sp = P0;
    bindPaper(P, cv, sp.pencil);
    setU1f(P, 32, ul.uShadeAmt, sp.shadeAmt);
    setU1f(P, 33, ul.uInnerShade, sp.innerShade);
    setU1f(P, 34, ul.uTintK0, sp.tintK0);
    setU1f(P, 35, ul.uTintK1, sp.tintK1);
    setU1f(P, 36, ul.uHiGain, sp.hiGain);
    setU1f(P, 37, ul.uKnee, sp.knee);
    setU1f(P, 38, ul.uStickKnee, sp.stickKnee);
    setU1f(P, 39, ul.uDepthFloor, sp.depthFloor);
    setU1f(P, 40, ul.uCel, sp.cel);
    setU1f(P, 41, ul.uExact, sp.exact ? 1 : 0);
    timerOn = (typeof window !== 'undefined' && _DBG.gpuTimers === true);
    if (!activeVao) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIdx);

    if (wantAO) {
        const tmZ = tmStart('c0-prepass');
        gl.bindFramebuffer(gl.FRAMEBUFFER, zFbo);
        setActiveViewport(0, 0, activeW, activeH);
        setU2f(P, 58, ul.uViewportOrg, 0, 0);
        gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
        gl.clearColor(-1e9, 0, 0, 1);       // -1e9 is "no surface here"
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        setU1f(P, 42, ul.uZOnly, 1);
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0,
            capInstances(useStations ? residentStations.count : resident.count));
        setU1f(P, 42, ul.uZOnly, 0);
        tmEnd(tmZ);
        if (activeVao) gl.bindVertexArray(null);
        invalidateFbo(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
        runOcclusion(cv, prmAO);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, visTex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, palTex);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
        setActiveViewport(dstVX, dstVY, activeW, activeH, dstToScreen);
        setU2f(P, 58, ul.uViewportOrg, dstVX, dstVY);
        gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
        gl.useProgram(P);
        if (activeVao) gl.bindVertexArray(activeVao);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, aoTex2);
        setU1i(P, 27, ul.uAOTex, 3);
        gl.uniform2f(ul.uSizeF, activeW, activeH);
        gl.uniform2f(ul.uAOTexel, 1 / occTexW, 1 / occTexH);
        gl.uniform2f(ul.uAOUVMax,
            (activeW - 0.5) / occTexW, (activeH - 0.5) / occTexH);
    } else {
        setU1f(P, 42, ul.uZOnly, 0);
    }
    setU1f(P, 43, ul.uUseAO, wantAO ? 1 : 0);
    setU1f(P, 44, ul.uAOAmt, wantAO && prmAO ? (typeof prmAO.amount === 'number' ? prmAO.amount : 0.8) : 0);

    const tmS = tmStart('c1-surfaces');
    gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0,
        capInstances(useStations ? residentStations.count : resident.count));
    tmEnd(tmS);
    if (useStations && residentStations.count < resident.count) {
        const tailSpan = residentPartSpans && residentPartSpans[residentStationedSide ? 2 : 1];
        const restAt = (tailSpan ? tailSpan.fillAt : residentStations.count * FILL_STRIDE) * 4;
        if (!prog3) ensureCartoonProgs(false, false);
        gl.useProgram(prog3);
        getOrCreateVAO('rest:' + restAt, buf3, () => bindPackedFillVAO(prog3, restAt));
        mirrorUniforms(P, prog3);
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0,
            resident.count - residentStations.count);
        if (restAt !== residentStations.count * FILL_BYTES) {
            _DBG.tailSpanDiffered = (_DBG.tailSpanDiffered || 0) + 1;
        }
        gl.bindVertexArray(null);
        gl.useProgram(P);
    } else if (activeVao) {
        gl.bindVertexArray(null);
    }
    if (sp.ink || residentHasContacts) drawInk(cv, sp);
    if (wantAO) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, aoFbo2);
        invalidateFbo(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    }
    if (prog) gl.useProgram(prog);
}

// The outline, over the depth buffer the fills just wrote. Nothing is uploaded
// here - the edge buffer is resident and the view is a uniform, which is the
// structural difference from the analytic pass: that one rebuilds its occluder
// grid every frame (122 ms of 356 on 4UG0) because the grid is in SCREEN space
// and every rotation invalidates it.
function drawInk(cv, prm) {
    const spI = prm || defaultParams();
    if (!edgeCount) return;
    const useClean = canUseCleanCartoon(false);
    ensureCartoonProgs(true, useClean);
    const PI = (useClean && !cleanProgsFailed && progInkClean) ? progInkClean : progInk;
    gl.useProgram(PI);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(false);            // ink must not occlude ink
    getOrCreateVAO(PI, bufInk, () => bindPackedInkVAO(PI));
    const R = currentRot();
    const ulI = getPInkULocs(PI);
    gl.uniformMatrix3fv(ulI.uRot, false, setRotMat3(R));
    setU2f(PI, 56, ulI.uSize, activeW, activeH);
    const inkVX = layerTargetFbo ? 0 : activeVX;
    const inkVY = layerTargetFbo ? 0 : activeVY;
    setU2f(PI, 58, ulI.uViewportOrg, inkVX, inkVY);
    const dzprogInk = shiftZ();
    const zrInk = composeZ || (spI.layerZPad ? activeZRange : [resident.zMin + dzprogInk, resident.zMax + dzprogInk]);
    gl.uniform2f(ulI.uZRange, zrInk[0], zrInk[1]);
    gl.uniform3f(ulI.uShift,
        viewShift[0], viewShift[1], viewShift[2]);
    const inkFloorVal = 1 - (1 - (spI.depthFloor === undefined ? 1 : spI.depthFloor)) * 0.35;
    if (inkFloorVal < 1) {
        const srI = shadeRange();
        setU2f(PI, 62, ulI.uShadeRange, srI[0] + dzprogInk, srI[1] + dzprogInk);
    } else {
        setU2f(PI, 62, ulI.uShadeRange, 0, 1);
    }
    setU1f(PI, 60, ulI.uScale, drawScale());
    uploadClip(PI, drawScale());
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, visTex);
    setU1i(PI, 25, ulI.uVis, 0);
    setU1f(PI, 53, ulI.uVisW, (visTex && visData && !visData._isDefaultSolid) ? visW : 0);
    setU1f(PI, 54, ulI.uVisN, (resMap && resMap.nBase) ? resMap.nBase : 1);
    setU1f(PI, 21, ulI.uPersp, isPersp() ? 1 : 0);
    setU1f(PI, 22, ulI.uFL, focalLength());
    setU1f(PI, 23, ulI.uShowRibbon, showRibbon ? 1 : 0);
    setU1f(PI, 24, ulI.uShowSticks, showSticks ? 1 : 0);
    setU1f(PI, 46, ulI.uWidth, spI.inkWidth * pixelRatio);
    setU1f(PI, 47, ulI.uBias, spI.inkBias);
    setU1f(PI, 48, ulI.uInkTint, spI.outlineTint || 0);
    setU1f(PI, 49, ulI.uHandoff, spI.handoff);
    setU1f(PI, 50, ulI.uBiasMax, spI.biasMax);
    setU1f(PI, 51, ulI.uInkBase, INK_BASE);
    setU1f(PI, 52, ulI.uInkFloor, inkFloorVal);
    setU3f(PI, 29, ulI.uPaperInk, PAPER[0], PAPER[1], PAPER[2]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, palTex);
    setU1i(PI, 26, ulI.uPal, 1);
    setU1f(PI, 55, ulI.uPalW, palTex ? palW : 0);
    gl.activeTexture(gl.TEXTURE0);
    bindPaper(PI, cv, spI.pencil);
    const tmI = tmStart('c2-ink');
    gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0,
        capInstances(edgeCount));
    tmEnd(tmI);
    tmCollect();
    gl.bindVertexArray(null);
    gl.depthMask(true);
}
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
// 🔴 A CONTENT DIGEST, WHICH IT SAID IT WAS AND WAS NOT. This held idOf(colors)
// - a serial number handed out per ARRAY OBJECT - so it answered "is this the
// same array?" and never "are these the same colours?". Both clauses of the
// test below were then the same test, and any recolour that allocates a fresh
// array took the expensive branch whatever was in it.
//
// Where the palette is complete that cost a wasted texture upload, which is
// nothing. Where it is NOT - ss mode, or an object carrying explicit colour
// overrides - the else branch is a full rebuild, so re-selecting the mode you
// are already in, or anything else that recomputes colours without changing
// them, rebuilt the entire mesh. Measured on 1UBQ: switching to ss while
// already in ss, one rebuild, with the signature unmoved.
//
// colourKeyOf is the digest the TUBE path has always used for exactly this
// reason, and its own comment says so: "BY CONTENT, so coming back to a picture
// already built is an upload, not a build." The cartoon now asks the same
// question. It is cached per array, so a new array costs one walk and a
// repeated one costs a lookup.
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
function ref() {
    return (window.py2dmolCartoon && window.py2dmolCartoon.SHADING) || {};
}

function _numOr(v, d) {
    return (typeof v === 'number' && isFinite(v)) ? v : d;
}
function fillParamsInto(r, out) {
    const rich = r.cartoonRichardson === true;
    const C = ref();
    const fade = Math.max(0, Math.min(1, _numOr(Number(r.cartoonFade), 0)));
    const outlineW = _numOr(r.relativeOutlineWidth, 0);
    const inkOn = outlineW > 0 && r.outlineMode !== 'none';
    const zoomW = Math.max(0.35, Math.min(1.5,
        (r.viewerState && r.viewerState.zoom) || 1));
    out.rich = rich;
    out.frame = 'welded';
    out.ink = inkOn;
    out.creaseDeg = 180;
    out.flatCull = (typeof window !== 'undefined' && _DBG.flatCull === true);
    out.exact = false;
    out.cel = r.cartoonSmooth === true ? 0.0 : 1.0;
    out.shadeAmt = _numOr(r.cartoonShade, 1);
    out.hiGain = _numOr(r.cartoonHighlight, 1);
    out.innerShade = 0.22;
    out.tintK0 = _numOr(C.RICH_TINT_K0, 0.15);
    out.tintK1 = _numOr(C.RICH_TINT_K1, 0.6);
    out.knee = rich ? _numOr(C.RICH_HI_KNEE, 0.25) : _numOr(C.HI_KNEE, 0.55);
    out.stickKnee = _numOr(C.HI_KNEE, 0.55);
    out.depthFloor = 1 - fade;
    out.ortho = r.viewerState && r.viewerState.ortho !== undefined
        ? r.viewerState.ortho : 1;
    out.pencil = r.cartoonPencil !== undefined ? r.cartoonPencil : (rich ? 1 : 0);
    out.inkWidth = Math.max(_numOr(C.INK_W_MIN, 0.35),
        outlineW * zoomW * _numOr(C.INK_W_MUL, 0.55))
        * (r._exportPxScale || 1);
    out.handoff = _numOr(r.cartoonHandoff, HANDOFF_TOL);
    out.inkBias = 0.002;
    out.biasMax = 0.004;
    out.outlineTint = _numOr(r.cartoonOutlineTint, 0);
    return out;
}

function paramsFromRenderer(r) {
    return fillParamsInto(r, {});
}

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
function _mixContact(h, code) {
    return Math.imul(h ^ (code & 0xffff), 16777619) >>> 0;
}

function _mixContactStr(h, s) {
    h = _mixContact(h, s.length);
    for (let i = 0; i < s.length; i++) {
        h = _mixContact(h, s.charCodeAt(i));
    }
    return _mixContact(h, 0xff);
}

function _hashContactVal(h, v, depth) {
    if (v === undefined) return _mixContact(h, 0);
    if (v === null) return _mixContact(h, 1);
    const t = typeof v;
    if (t === 'number') {
        h = _mixContact(h, 3);
        const q = Number.isFinite(v) ? (Math.round(v * 1000) | 0) : 0x7fffffff;
        h = _mixContact(h, q & 0xffff);
        return _mixContact(h, (q >>> 16) & 0xffff);
    }
    if (t === 'boolean') return _mixContact(h, v ? 5 : 6);
    if (t === 'string') return _mixContactStr(_mixContact(h, 4), v);
    if (Array.isArray(v)) {
        h = _mixContact(h, 7);
        h = _mixContact(h, v.length);
        if (depth >= 4) return h;
        for (let i = 0; i < v.length; i++) {
            h = _hashContactVal(h, v[i], depth + 1);
        }
        return h;
    }
    if (t === 'object') {
        h = _mixContact(h, 8);
        if (depth >= 4) return h;
        const keys = Object.keys(v).sort();
        h = _mixContact(h, keys.length);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            h = _mixContactStr(h, k);
            h = _hashContactVal(h, v[k], depth + 1);
        }
        return h;
    }
    return _mixContactStr(_mixContact(h, 9), String(v));
}

function contactKeyOf(renderer) {
    const names = (renderer && renderer.drawnObjects) ? renderer.drawnObjects()
        : (renderer && renderer.currentObjectName ? [renderer.currentObjectName] : []);
    let h = 2166136261 >>> 0;
    let n = 0;
    for (const nm of names) {
        const o = (renderer.objectsData || {})[nm];
        if (!o || !Array.isArray(o.contacts) || !o.contacts.length) continue;
        n += o.contacts.length;
        h = _mixContactStr(h, String(nm));
        for (const c of o.contacts) {
            h = _hashContactVal(h, c, 0);
        }
    }
    return n ? (n + ':' + h.toString(36)) : 'none';
}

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
function pluginKeyOf(r) {
    return (typeof window !== 'undefined' && window.py2dmolPlugins
        && window.py2dmolPlugins.key) ? window.py2dmolPlugins.key(r) : '';
}

function sharedGeometryKey(r, topological) {
    const o = (r.objectsData || {})[r.currentObjectName];
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet()
        : ((o && o.hiddenBackbone) || null);
    return [
        r.currentObjectName,
        // WHAT THE COORDINATE ARRAY HOLDS AND WHAT IS IN IT, in the
        // renderer's own words (core/mol.js:_coordsKey): every drawn object
        // with the frame it is showing, the appended side-chain atoms, and
        // three samples of the coordinates themselves.
        //
        // Not the array's IDENTITY - the merge is rebuilt from scratch
        // whenever the drawn set changes, so switching an object off and back
        // on yields the same picture in a new array, and identity rebuilt the
        // mesh for nothing (measured: 70-80 ms on every eye toggle). Not its
        // LENGTH alone either, which is what the cartoon's key used to keep
        // and cannot see an alignment move the coordinates inside a frame.
        //
        // The same statement the secondary-structure cache asks for, which is
        // the point: three hand-written versions of this list disagreed.
        // (The fallback is for the test harnesses, which build a renderer by
        // hand and have no objects behind it.)
        // 🔴 WITHOUT THE COORDINATES, WHEN ASKED. The trajectory fast path needs
        // to know whether ANYTHING BUT the atoms moved - a colour, an eye, a
        // side chain, the canvas size - because the instance row carries all of
        // those and only the textures are being rewritten. Same key, one term
        // swapped: see parts/multi.js for the pair.
        topological && r._topologyKey ? r._topologyKey()
            : r._coordsKey ? r._coordsKey()
            : (r.currentFrame + '|' + ((r.multiState && r.multiState.enabled
                && r.multiState.sourceNames) ? r.multiState.sourceNames.join(',') : '')
               + '|' + coordsProbe(r.coords, r._coordsVersion || 0)),
        r.segmentIndices && r.segmentIndices.length,
        // THE MASK BY WHAT IS IN IT. It is rebuilt from the objects' own
        // records whenever the drawn set changes, so an identical picture
        // arrives as a different Set - and by identity that rebuilt everything
        // for nothing on every eye toggle.
        setKeyOf(r.visiblePositions),
        // 🔴 LINE WIDTH IS NOT TOPOLOGY EITHER. widthScale = lineWidth / 3 is
        // the RIBBON's own half-width, not just the sticks' - which is why it
        // is in this key at all - and a half-width is slot 3 of a station. It
        // leaves the piece, station and face counts alone at every value:
        // 196/449/1019 on 1UBQ at 1.5, 3, 4.5 and 6, and 234/543/1238 on 1EHZ.
        // See tests/topology_survey.py, which asks the renderer rather than
        // remembering the answer.
        //
        // OUT OF THE TOPOLOGICAL KEY ONLY. It stays in the full signature,
        // because the mesh a repaint would reuse really is different geometry,
        // and it stays in both for the TUBE path - line 7554 calls this
        // function with no topological argument, so that key is unaffected.
        ...(topological ? [] : [r.lineWidth]),
        // per-residue side chains change the segment list
        r.sidechainMap ? r.sidechainMap.size : 0,
        // 🔴 BY CONTENT, LIKE THE MASK ABOVE, AND IT USED TO BE BY IDENTITY.
        // The argument is the mask's, word for word: the app rebuilds its
        // per-object sets whenever the drawn set changes, so an identical
        // picture arrives as a Set with a new identity and the spare mesh is
        // thrown away for a picture it has already built. Measured on two
        // objects, hiding one and showing it again: 0 rebuilds bare, 1 with a
        // hidden backbone in play. tests/rebuild_returns.py.
        (bb && bb.size) ? 'nobb' + setKeyOf(bb) : 'bb',
        // CONTACTS ARE GEOMETRY. Their endpoints, weight and colour are all
        // baked in when the mesh is built - a contact's width is CONTACT_WIDTH
        // times its own stored weight, in Angstrom - so the width slider and
        // the colour swatch both need a rebuild to be seen.
        contactKeyOf(r),
        // A PLUGIN'S GEOMETRY IS GEOMETRY OF THE MESH: its strokes and faces are
        // built into it, so the registry states a KEY that moves whenever what
        // its plugins would emit moves. Without this term a plugin that
        // registers, changes an option or is handed a new payload never
        // appears - the signature is the only thing that asks for a rebuild.
        // Excluded from the topological key so per-frame plugins and live
        // plugin updates can rewrite the `other` span via refreshSticksFrom
        // on the station fast path without forcing a full mesh rebuild.
        ...(topological ? [] : [pluginKeyOf(r)]),
        // 🔴 THE STRAND SET IS NOT IN HERE, and it was for an hour. The
        // outline's edge set is baked per strand face, so a residue that stops
        // being a strand keeps its creases until something rebuilds - and
        // hashing the strand set here forces that rebuild. It was added to stop
        // a reported flicker and it cannot: the same trajectory flickers
        // identically with EVERY FRAME REBUILT, because what moves is the
        // assignment underneath (docs/archive/PERF_NOTES.md has the measurement -
        // 1 to 6 letters a frame on _traj_3ptb.pdb). So the term bought
        // rebuilds and nothing else: 4 of 5 steps on a beta protein, 9.00 ms a
        // step against 6.30.
        //
        // What it bought was exactness between a fast frame and a rebuild of
        // the same frame, and that is not free either: a strand that GROWS
        // keeps the crease at its old boundary, which is a line across the
        // middle of a sheet. That is what the cross edges below are for - the
        // row exists whatever the letter is, and which frames draw it is
        // decided per frame.
    ];
}



// THREE SAMPLES OF A COORDINATE ARRAY. Enough to notice that the geometry
// moved - an alignment moves everything - and cheap enough to ask every frame.
function coordsProbe(co, ver = 0) {
    if (!co || !co.length) return '0';
    const n = co.length;
    let s = '';
    for (const i of [0, n >> 1, n - 1]) {
        const p = co[i];
        if (p) s += (((p.x + p.y * 3 + p.z * 7) * 1000) | 0) + ',';
    }
    return n + ':' + s + (ver ? '|v' + ver : '');
}

// WHAT FORCES A REBUILD. Deliberately generous: a signature that misses
// something shows up as a stale picture, which is far worse than a rebuild that
// was not strictly needed. Colour is the one thing kept OUT of it, because the
// palette is a texture and repainting is an upload against a mesh that never
// moves.
function signatureOf(r, w, h, colors, topological) {
    const o = r.objectsData && r.objectsData[r.currentObjectName];
    return sharedGeometryKey(r, topological).concat([
        // the extent of what is DRAWN - the merge has its own, and the camera
        // scale is built from it.
        //
        // 🔴 NOT WHEN THE VIEW SPAN IS SET. With viewerState.extent set - by
        // the app, or by the orient flight and focus mode through setViewSpan -
        // the scale is built from THAT (_viewHalfSpan: `extent || maxExtent`)
        // and maxExtent reaches nothing that is drawn, so it is not topology and
        // stays out of the topological key. Measured on protein_fighter, which
        // pins its camera and steps two chains with replaceFrame: the held
        // extent grows a quarter at a time as the fight spreads, and each
        // grow step was one full rebuild - the first jump of a round (the apex
        // is the highest point yet reached) and the fighters walking apart
        // each landed one, 50-95 ms a hitch on the jump itself. With the term
        // out those frames take the station path like every other.
        (topological && r.viewerState && r.viewerState.extent > 0) ? 'pinned'
            : ((r.drawnStats && r.drawnStats()) || o || {}).maxExtent,
        ...(topological ? [] : [w, h]),
        // 🔴 THICKNESS AND FLATNESS ARE NOT TOPOLOGY, so they are left out of
        // the topological key - the one the station fast path compares.
        //
        // Both move coordinates and the two per-station scalars and nothing
        // else: measured on 1UBQ, 201 ribbon prims, 454 stations and 1019 mesh
        // faces at sheetFlat 0, 0.5 and 1, and the same three numbers at
        // thickness 0, 0.5 and 1.5. A station already carries halfW and halfT -
        // slots 3 and 7 - so this is exactly the update the table exists to do,
        // the same one every trajectory step makes.
        //
        // They stay in the FULL signature, because the mesh a repaint would
        // reuse really is different geometry; what changes is that the station
        // path is now allowed to answer instead of the rebuild.
        //
        // DETAIL IS DIFFERENT and stays in both: it is the subdivision count,
        // so it changes the stations themselves - 325 at detail 2, 454 at 4,
        // 809 at 8 - and no table can be updated across that.
        ...(topological ? [] : [r.cartoonThickness, r.cartoonSheetFlat]),
        // 🔴 AND ANY NEW PER-STATION KNOB BELONGS ON THAT LINE, NOT OUTSIDE
        // THE SIGNATURE ALTOGETHER. A quantity that moves the half-width or
        // half-thickness and nothing else - not the station count, not the
        // piece cuts, not the face list - goes in the full signature and out of
        // the topological one, and the station path then answers it with two
        // texture writes instead of a rebuild. Left out of BOTH, renderApp
        // takes the `sig === appSig` early-out and draws the resident mesh
        // unchanged: measured at 0.000% of pixels across the whole range of the
        // knob, which is what "zero rebuilds" looks like when it means "zero
        // effect". The SS morph was built and removed here; that is the lesson
        // it left. See the SS axis sections in docs/archive/PERF_NOTES.md.
        r.cartoonDetail,
        // 🔴 THE STICK LEVEL OF DETAIL, AND IT IS THE ANSWER IN HERE, NOT THE
        // ZOOM. cartoon/geom.js draws a stick thinner than two pixels as one
        // double-sided quad instead of a six-face box, and that decision is
        // baked into the resident mesh - while the zoom that moves it is a
        // REDRAW and rebuilds nothing (the capture is taken at the live zoom
        // and the draw divides it out again). Left out, a nucleosome built
        // while small stayed flat all the way in, which is the fault the
        // sampling rule in geom.js already refuses by name. A boolean, so a
        // crossing costs exactly one rebuild and zooming inside a regime
        // costs nothing.
        (window.py2dmolCartoon && window.py2dmolCartoon.stickLodFlat
            && typeof r._viewportScale === 'function')
            ? window.py2dmolCartoon.stickLodFlat(r, r._viewportScale(w, h, o))
            : false,
        r.cartoonArrows,
        // 🔴 RICHARDSON STAYS, AND IT IS THE COUNTEREXAMPLE TO THE WHOLE RULE
        // ABOVE. It leaves the piece, station and face counts alone on both a
        // protein and a nucleic chain - 196/449/1019 on 1UBQ, 234/543/1238 on
        // 1EHZ - so it looks exactly like thickness and line width, and
        // tests/topology_survey.py names it on the counts alone.
        //
        // Taking it out was measured and reverted. The station path then drew
        // 1.4975% of the frame differently at a worst channel of 171, against
        // a control effect of 8.7303% and a same-build floor of 0 - it
        // reproduces 17% of its own change wrongly. Richardson is not only a
        // profile: it moves the shading knee, the pale inner face of a helix
        // and the arrow tips, and those are baked per FACE, not per station.
        //
        // Equal counts are necessary and NOT sufficient. That is what
        // tests/station_controls.py is for, and this is the line that proves
        // the file earns its runtime.
        r.cartoonRichardson,
        r.cartoonStyle,
        // NOT colorMode. Colour is a texture: three texels per segment against
        // a mesh that never moves, and putting the mode in here made every
        // scheme change a full rebuild - 45 to 95 ms where the upload is under
        // one. What DOES belong is the half-bond table, because element colour
        // is not a colour at all as far as the geometry is concerned: the
        // RENDERER cuts a bond at its midpoint when the palette carries
        // `halves`, and that happens at capture.
        colors && colors.halves ? 'halves:' + colors.halves.length : 'nohalves',
        // ...and the thing that makes a colour change GEOMETRY. Where an
        // interval's two ends disagree the renderer CUTS it at its midpoint and
        // gives each half its own end's colour, so a single coloured residue
        // runs from the midpoint before it to the midpoint after it. Repainting
        // the old cut structure with new colours would put every transition
        // half a residue late - the loop after a strand coming out
        // strand-coloured - so what causes those cuts is in the signature.
        //
        // 🔴 ONLY AN OVERRIDE DOES. `colorMode === 'ss'` stood here too and
        // does not belong: ss resolves ONE colour per interval, both ends
        // taking ssPal[ssCls], so col === colFar and no cut is added anywhere -
        // 1019 mesh faces and 201 ribbon prims in chain, rainbow and ss alike.
        // What kept it here was that the ss colours were computed INSIDE the
        // draw pass, so a repaint had nothing to upload; resolveSegmentColors
        // answers that without a build and the term goes.
        //
        // An override is per RESIDUE, so ovI and ovN differ across an interval
        // and the cut is real. That one stays.
        (function () {
            // ANY DRAWN OBJECT'S per-position colours, not the current one's:
            // the mesh is captured for the whole picture, and a second
            // object's overrides cut its bonds just as the first one's do.
            const names = r.drawnObjects ? r.drawnObjects() : [r.currentObjectName];
            for (const nm of names) {
                const c = ((r.objectsData || {})[nm] || {}).color;
                if (c && c.type === 'advanced' && c.value
                    && (c.value.position || c.value.chain)) return true;
            }
            return false;
        }()),
        // 🔴 THE OUTLINE IS 91% OF A BUILD AND IS SKIPPED WHEN IT IS OFF, so
        // switching it ON is a rebuild by construction and deliberately so -
        // see wantEdges in buildMeshPart: the edge pass is not paid on every
        // structure for a box nobody ticked.
        //
        // Switching it OFF is not. The edges are already in the buffer and the
        // draw pass already gates on sp.ink, so the whole cost of turning them
        // off is not issuing a draw call - and this term flipping threw the
        // mesh away, so turning them back on paid the 91% a second time. A
        // toggle cost two full rebuilds where it owes at most one.
        //
        // ONE TERM, THEN: does this frame need edges the resident mesh does
        // not have? Off with edges present keeps the key it already had.
        //
        // ...and the MODE is not in here at all any more. 'partial' against
        // 'full' is uEndCaps, a uniform the draw pass sets (see uEndCaps), and
        // the width is another - neither has ever been a reason to rebuild.
        // Only 'none' is, and only in the direction that needs building.
        (((r.relativeOutlineWidth || 0) > 0 && r.outlineMode !== 'none')
            || !!(residentEdges && residentEdges.ed && residentEdges.ed.length)),
        // FORCED SECONDARY STRUCTURE IS GEOMETRY. objectsData[name].sse maps a
        // position to 'H', 'E' or 'C' and wins over the assignment, so editing
        // it turns a loop into a strand - a different ribbon, not a different
        // colour. The 2D pass folds the same digest into its own secKey.
        (window.py2dmolCartoon && window.py2dmolCartoon.sseKey
            ? window.py2dmolCartoon.sseKey(r) : ''),
        // FORCED BASE PAIRING IS GEOMETRY. objectsData[name].pairs maps
        // paired nucleotide indices, which places the rungs and flips the normals.
        (window.py2dmolCartoon && window.py2dmolCartoon.pairsKey
            ? window.py2dmolCartoon.pairsKey(r) : ''),
        // A BASE PLATE IS GEOMETRY, and which residues have one is a per-object
        // set the 2D pass reads while it builds them (baseShown). Nothing else
        // here moves when it changes - a plate is drawn from the ribbon frame,
        // not from a position - so hiding a base rebuilt nothing and the GPU
        // went on drawing the plate from the cached mesh. BY CONTENT: this said
        // "by identity, like the visibility mask", and the mask had already been
        // moved off identity for the reason above - a comment naming a fix that
        // had been superseded, holding the bug it was copied from.
        (() => { const b = r.mergedObjectSet ? r.mergedObjectSet('bases')
            : (o && o.bases); return b ? 'b' + setKeyOf(b) : 'ball'; })(),
        // ELEMENT COLOURS ARE GEOMETRY, for the reason the halves term above
        // gives: a bond whose ends differ is CUT at its midpoint when the mesh
        // is captured. Switching elements off uncuts it, and the halves term
        // cannot see that - it is a length, and the array keeps its length
        // whatever is in it. BY CONTENT, for the reason the backbone term
        // gives: setElementsFor assigns a new Set every time, and so does
        // mergedObjectSet on any change to which objects are drawn.
        (() => { const e = r.mergedObjectSet ? r.mergedObjectSet('elements')
            : (o && o.elements); return e ? 'e' + setKeyOf(e) : 'eall'; })(),
        // THE NUCLEIC TRACE SMOOTHING IS GEOMETRY: it moves the rails, the
        // plates and the rungs together (see smoothNucleicTrace), so switching
        // it rebuilds rather than repaints.
        // 🔴 NA SMOOTH MOVES THE TRACE, NOT THE MAPPING. It leaves the piece,
        // station and face counts alone on a nucleic chain - 234/543/1238 on
        // 1EHZ at both values - which is the same shape of answer thickness
        // and line width give, and a moved trace is exactly what a station's
        // `mid` carries. tests/topology_survey.py names it; the line stands or
        // falls on tests/station_controls.py, because richardson looks
        // identical on the counts and is not carried.
        ...(topological ? [] : [r.naSmooth === false ? 'naraw' : 'nasmooth']),
        r.cartoonBasePlates === false ? 'noplates' : 'plates',
    ]).join('|');
}

// ONE 2D RENDER WITH THE PAINTER SWITCHED OFF. The three hooks are set and
// cleared around it so a renderer that is also being drawn normally is never
// left in probe mode.
function captureFrom(renderer, w, h, colors) {
    // ONE 2D GEOMETRY PASS PER FRAME IS THE CLAIM heldCapture MAKES. Counted,
    // because it is the most expensive thing a fast frame does - the whole
    // ribbon pipeline, assignment and all - and a second one would double it
    // without changing a pixel. tests/capture_once.py divides by frames.
    if (typeof window !== 'undefined') {
        _DBG.captures2D = (_DBG.captures2D || 0) + 1;
    }
    const keep = {
        noViewCull: renderer._noViewCull, frameProbe: renderer._frameProbe,
        probeOnly: renderer._probeOnly, primProbe: renderer._primProbe,
        posProbe: renderer._posProbe, traceProbe: renderer._traceProbe,
        pencil: renderer.cartoonPencil, zoom: renderer.viewerState.zoom,
        noFoldCuts: renderer._noFoldCuts,
        thick: renderer.cartoonThickness, hxRel: renderer.cartoonHelixThRel,
        clipNear: renderer.clipNear, clipFar: renderer.clipFar,
    };
    // NOTHING IS CLIPPED WHILE CAPTURING, for the same reason nothing is
    // view-culled: this is harvesting GEOMETRY, not painting a frame. The 2D
    // pass drops whole primitives outside the slab - it cannot cut one - so a
    // mesh built while a clip was on would be missing every piece that straddles
    // a plane, and the shader would then cut what was left. Measured: a mesh
    // rebuilt under a slab drew 40,617 ink pixels where the same slab over a
    // complete mesh drew 41,520, and the missing 2% were exactly the boundary
    // pieces. The shader does the cutting; the mesh holds everything.
    // HOW MANY TIMES THE 2D PASS HAS BEEN RUN TO HARVEST GEOMETRY. This is the
    // expensive half of both a rebuild and a station frame, so "once per frame"
    // is a claim worth being able to check rather than assume.
    if (typeof window !== 'undefined') {
        _DBG.captures = (_DBG.captures || 0) + 1;
    }
    renderer.clipNear = null;
    renderer.clipFar = null;
    // GIVE THE FLAT PIECES A REAL THICKNESS, on this path only.
    //
    // Ribbon asks for thickness 0 and a richardson helix for exactly 0, and in
    // the 2D pass that is free: it paints polygons and a zero-thickness slab is
    // simply one polygon. This renderer rebuilds a SURFACE, and a piece with no
    // thickness has no outward direction - so it is carried as double-sided and
    // oriented at the eye every frame, which is where the awkward cases live:
    // normals whose sign means nothing, shared edges that are interior with
    // nothing to test, and a front face and a back face at identical depth.
    //
    // A fraction of an Angstrom makes each piece an ordinary closed solid and
    // all of that goes away by construction rather than by special case. Both
    // are floors, so raising Thick past them still does what it says, and both
    // are tunable: cartoonGpuRibbonThick / cartoonGpuHelixTh, either set to 0
    // to get the old geometry back.
    const rich = renderer.cartoonRichardson === true;
    const ribThick = typeof renderer.cartoonGpuRibbonThick === 'number'
        ? renderer.cartoonGpuRibbonThick : GPU_RIBBON_THICK;
    const hxTh = typeof renderer.cartoonGpuHelixTh === 'number'
        ? renderer.cartoonGpuHelixTh : GPU_RICH_HELIX_TH;
    if (rich) {
        if (hxTh > 0) renderer.cartoonHelixThRel = hxTh;
    } else if (ribThick > 0) {
        // 🔴 WHAT THE READER ASKED FOR SURVIVES THE FLOOR, because geom.js's
        // stick rule reads INTENT off this number - see _thickAsAsked there.
        renderer._thickAsAsked = renderer.cartoonThickness;
        renderer.cartoonThickness = Math.max(renderer.cartoonThickness || 0, ribThick);
    }
    // 🔴 AND NO ORIENTATION-FOLD CUTS, ON THIS PATH, ALWAYS.
    //
    // geom.js cuts a ribbon piece wherever the face or width normal crosses
    // zero. That cut is for a PAINTER THAT SORTS: a piece spanning a fold
    // carries its near half's depth key, and the painter then hoists the whole
    // footprint, folded-away part included, over lines plainly in front of it.
    // A depth buffer resolves that per fragment and needs none of it - so on
    // this path the cuts buy nothing, and they cost twice.
    //
    // They cost PRIMS: 201 pieces against 196 on 1UBQ, 1478 against 1454 on
    // 1TIM. And they cost REBUILDS, which is the expensive half: oB and oN
    // follow the geometry, so a cut MOVES when the structure does and the
    // face-to-station mapping moves with it. That is why a flatness drag still
    // rebuilt 2 or 3 times in 8 - at 0.7 the piece count went 201 -> 202 and
    // the station comparison correctly stood down.
    //
    // Measured with the outline ON, which is the case the caveat was about,
    // because a cut is also a piece boundary and piece boundaries are where the
    // outline is drawn: ink 8.77% either way on 1UBQ and 19.27% on 1TIM, and
    // 0.0000% of pixels moved, worst 1 level of 255. See
    // tests/station_foldcuts.py.
    //
    // 🔴 HERE AND NOT ON A BUTTON, which is where it used to be set.
    // This is a renderer flag geom.js reads on BOTH paths, so pinning it there
    // also took the cuts away from the 2D painter - which does sort, and does
    // need them. Set inside the capture and put back in the finally, it reaches
    // the mesh and nothing else.
    //
    // 🔴 AND AN ESCAPE HATCH THAT IS ALSO THE GATE. `_keepFoldCuts` puts them
    // back on this path, and tests/station_foldcuts.py is the reason it exists:
    // without it that probe sets _noFoldCuts, this line overrules it in both
    // arms, and the file compares a picture with itself and reports 0.0000% of
    // pixels moved - a perfect score from measuring nothing, which is the
    // failure mode this repository keeps paying for. With it the comparison is
    // real, and anyone who finds a structure where the cuts matter has a switch
    // rather than a patch.
    renderer._noFoldCuts = renderer._keepFoldCuts !== true;
    renderer._noViewCull = true;
    renderer._frameProbe = true;
    renderer._probeOnly = true;
    renderer._primProbe = null;
    renderer._posProbe = null;        // ...and the DRAWN position of each residue
    // ...AND THE CENTRE LINE BETWEEN THEM, which the selection mark traces so
    // it follows the ribbon's curve rather than chording it.
    //
    // 🔴 ASKED FOR ON EVERY BUILD, NOT ONLY WHEN SOMETHING IS SELECTED. This
    // path captures on a mesh REBUILD and selecting does not rebuild - that is
    // the whole point of the mesh cache - so a probe gated on the selection is
    // asked for at exactly the moments the answer is not wanted, and never at
    // the moment it is. It is recorded whenever the cartoon builds and kept in
    // the pre-rotation space, which is what makes it outlive the rebuild.
    //
    // Capped by size, and the renderer owns the cap: the 2D painter asks the
    // same question on its own path, and one number in two files is the drift
    // this codebase keeps paying for.
    renderer._traceProbe = (renderer._wantRibbonTrace
        && renderer._wantRibbonTrace()) ? null : undefined;
    // CAPTURED AT THE LIVE ZOOM, not at 1. The unprojection divides the view
    // scale back out, and it divides by whatever scale the renderer used - so
    // any zoom works, and everything zoom-INDEPENDENT comes back identical
    // either way.
    //
    // What is not zoom-independent is the ribbon's drawn THICKNESS: it fades
    // with projected size, so a ribbon small on screen really is drawn thinner
    // than the control says. The contact crop reads that thickness, and so does
    // the side-chain attachment. Capturing at zoom 1 while the 2D pass drew at
    // the live zoom therefore had the two renderers disagreeing about where a
    // contact ends - measured 0.24 A at zoom 0.5 on 1UBQ, and nothing at all at
    // zoom 1 and above, where the fade has saturated. Capturing at the zoom
    // being looked at makes the mesh agree with the 2D pass exactly, and the
    // draw divides that zoom out again so turning and zooming stay redraws.
    // ...and never with the grain: it is composited over the finished frame,
    // and there is no finished frame here.
    const useRibCap = !stationDraw && !_DBG.gpuDiag && !_DBG.stationFaceProbes && renderer._keepFoldCuts !== true;
    if (useRibCap) {
        const segN = renderer.segmentIndices ? renderer.segmentIndices.length : 0;
        _gpuRibCap.reset(segN > 1024 ? Math.min(262144, segN * 4) : 0);
        renderer._gpuRibCollector = _gpuRibCap;
    } else {
        renderer._gpuRibCollector = null;
    }
    renderer.cartoonPencil = 0;
    setCapturing(true);
    try {
        window.py2dmolCartoon.render(renderer, nullCtx(w, h), w, h, colors);
        // READ THE PROBES HERE, inside the try. A return expression is
        // evaluated before `finally` runs, and `finally` puts every hook back
        // where it found it - so a caller reading renderer._posProbe afterwards
        // gets the value from BEFORE the capture, which is undefined. The drawn
        // positions were silently never collected, appPos stayed null, and the
        // per-frame re-projection returned immediately: the selection halo and
        // the sequence highlight kept whatever screen coordinates the last 2D
        // render had left, and drifted the moment the model turned.
        // ...and no capZoom: the zoom is inside the half-span the view span
        // multiplier is built from, so recording it here and dividing it out
        // at draw time would apply it twice.
        return { prims: renderer._primProbe || [], ribCap: useRibCap ? _gpuRibCap : null, scale: renderer._viewScale,
            pos: renderer._posProbe, trace: renderer._traceProbe };
    } finally {
        renderer._gpuRibCollector = null;
        setCapturing(false);
        renderer._noFoldCuts = keep.noFoldCuts;
        renderer._noViewCull = keep.noViewCull;
        renderer._frameProbe = keep.frameProbe;
        renderer._probeOnly = keep.probeOnly;
        renderer._primProbe = keep.primProbe;
        renderer._traceProbe = keep.traceProbe;
        renderer._posProbe = keep.posProbe;
        renderer.cartoonPencil = keep.pencil;
        renderer.viewerState.zoom = keep.zoom;
        renderer.cartoonThickness = keep.thick;
        renderer._thickAsAsked = undefined;
        renderer.cartoonHelixThRel = keep.hxRel;
        renderer.clipNear = keep.clipNear;
        renderer.clipFar = keep.clipFar;
    }
}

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
function captureMesh(sig) {
    if (!sig || !resident) return null;
    const hasFill = !!(lastFill || (gl && buf3 && lastFillBytes > 0));
    const stationsOnly = !hasFill && !!(residentStations && residentStations.count >= resident.count && resident.count > 0);
    if (!hasFill && !stationsOnly) return null;
    const hasEdges = edgeCount > 0 && !!(lastEdges || (gl && bufInk && lastEdgeBytes > 0));
    const stationSnap = stationsSnapshot(residentStations);
    return {
        sig,
        fill: lastFill,
        edges: lastEdges,
        hasEdges,
        stationsOnly,
        fillBytes: lastFillBytes,
        edgeBytes: lastEdgeBytes,
        owner: appOwner,
        edgeCount,
        resident,
        pal: appPalComplete,
        pos: appPos,
        stdDev: sceneStdDev,
        nBase: (resMap && resMap.nBase) || 0,
        scMap: (resMap && resMap.sidechainMap) || null,
        // 🔴 AND THE OUTLINE'S PROVENANCE AND LAYOUT, which are as much part of
        // a mesh as its buffers. `edSrc` is what refreshEdgesFromStations
        // rebuilds every edge row from, and the part spans are where each
        // group's rows landed in them. Neither was kept, so a restored mesh got
        // its own edge BUFFER back and then had it rewritten from the PREVIOUS
        // mesh's provenance - measured on _traj_3ptb.pdb by playing forward and
        // scrolling back to frame 0: the outline came back with 7,684 grey
        // pixels where the same frame drawn forward has 9,442, a fifth of it
        // simply missing.
        edSrc: residentEdges ? residentEdges.edSrc : null,
        edgeRich: edgeRichPreset,
        spans: residentPartSpans,
        // ...and WHICH ORDER those spans are in, which is as much part of a
        // mesh as the spans themselves: ribbon, side chains, other when the
        // table covers the side chains, and ribbon, other, side chains when it
        // does not. Left behind, a restored mesh is read with the LAST built
        // mesh's layout - the same shape of fault as the `edSrc` note above -
        // and refreshSticksFrom then measures the station coverage against the
        // wrong parts and refuses, which is a rebuild on every step.
        stationedSide: residentStationedSide,
        // a SNAPSHOT: the arrays without the GL handles - see stationsSnapshot
        residentStations: stationSnap,
        hasContacts: residentHasContacts,
        pluginKey: residentPluginKey,
        glFillBuf: (gl && buf3 && hasFill) ? buf3 : null,
        glEdgeBuf: (gl && bufInk && hasEdges) ? bufInk : null,
        glPalTex: (gl && palTex) ? palTex : null,
        glPalW: palW,
        glPalH: palH,
        glPalSig: appPalSig,
        srCache,
        srKey,
        bytes: lastFillBytes + lastEdgeBytes + (stationsOnly && stationSnap ? (stationSnap.bytes || 0) : 0),
    };
}

function restoreMeshGL(m, hasEdges, skipUnsharedRelease) {
    if (m.stationsOnly && !m.residentStations) return false;
    const reuseFill = m.stationsOnly || isLiveGL(m.glFillBuf);
    const reuseEdge = !hasEdges || isLiveGL(m.glEdgeBuf);
    if (reuseFill && reuseEdge) {
        const keepFill = m.stationsOnly ? null : m.glFillBuf;
        const keepPal = isLiveGL(m.glPalTex) ? m.glPalTex : null;
        if (!skipUnsharedRelease) {
            releaseUnsharedLiveGL(keepFill, hasEdges ? m.glEdgeBuf : null, keepPal);
        }
        buf3 = keepFill;
        bufInk = hasEdges ? m.glEdgeBuf : null;
        palTex = keepPal;
        palW = keepPal ? m.glPalW : 0;
        palH = keepPal ? m.glPalH : 0;
        appPalSig = keepPal ? (m.glPalSig || '') : '';
        return true;
    }
    if ((!m.stationsOnly && !m.fill) || (hasEdges && !m.edges)) return false;
    if (!m.stationsOnly && (!buf3 || isCachedHandle('glFillBuf', buf3))) buf3 = trackGL(gl.createBuffer());
    if (hasEdges && (!bufInk || isCachedHandle('glEdgeBuf', bufInk))) bufInk = trackGL(gl.createBuffer());
    if (palTex && isCachedHandle('glPalTex', palTex)) palTex = null;
    palW = 0; palH = 0; appPalSig = '';
    if (!m.stationsOnly) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf3);
        gl.bufferData(gl.ARRAY_BUFFER, m.fill, gl.STATIC_DRAW);
    } else if (!skipUnsharedRelease && buf3 && !isCachedHandle('glFillBuf', buf3)) {
        dropGLBuf(buf3);
        buf3 = null;
    } else if (m.stationsOnly) {
        buf3 = null;
    }
    if (hasEdges && bufInk) {
        gl.bindBuffer(gl.ARRAY_BUFFER, bufInk);
        gl.bufferData(gl.ARRAY_BUFFER, m.edges, gl.STATIC_DRAW);
    }
    if (m._inMeshCache) adjustMeshEntryRefs(m, -1);
    m.glFillBuf = m.stationsOnly ? null : buf3;
    m.glEdgeBuf = hasEdges ? bufInk : null;
    m.glPalTex = null; m.glPalW = 0; m.glPalH = 0; m.glPalSig = '';
    if (m._inMeshCache) adjustMeshEntryRefs(m, 1);
    return true;
}

function activateMesh(m, skipUnsharedRelease) {
    if (!m || !gl) return false;
    const hasEdges = !!(m.hasEdges || m.edges);
    if (!restoreMeshGL(m, hasEdges, skipUnsharedRelease)) return false;
    edgeCount = hasEdges ? m.edgeCount : 0;
    // ...and the two things the edge refresh reads, which travel with the mesh
    // they describe. See the note in captureMesh.
    residentEdges = (hasEdges && m.edges && m.edSrc) ? { ed: m.edges, edSrc: m.edSrc } : null;
    edgeRichPreset = !!m.edgeRich;
    residentPartSpans = m.spans || [];
    residentStationedSide = !!m.stationedSide;
    // 🔴 ALWAYS, AND FROM DATA. This assigned the cached table only when there
    // was one - so a mesh cached without a table left the OUTGOING table in
    // place beside it - and assigned it by reference, handles and all.
    if (residentStations || m.residentStations) activateStations(m.residentStations);
    residentHasContacts = !!m.hasContacts;
    residentPluginKey = m.pluginKey || '';
    resident = m.resident;
    appPalComplete = m.pal;
    appPos = m.pos;
    setStdDev(m.stdDev);
    const rm = m._resMap || (m._resMap = { nBase: m.nBase, sidechainMap: m.scMap });
    setResidueMap(rm);
    if (!_deferVisAllocToApply && !visTex) ensureVisTexture(m.nBase || 1);
    lastFill = m.fill;
    lastEdges = m.edges;
    lastFillBytes = m.fillBytes || (m.fill ? m.fill.byteLength : 0);
    lastEdgeBytes = m.edgeBytes || (m.edges ? m.edges.byteLength : 0);
    srCache = m.srCache || null;
    srKey = m.srKey || '';
    return true;
}

function collectLiveOwners() {
    const owners = new Set();
    if (typeof window === 'undefined' || !window.py2dmol_viewers) return owners;
    for (const v of Object.values(window.py2dmol_viewers)) {
        const r = v && v.renderer;
        if (r && (!r.canvas || r.canvas.isConnected !== false)) owners.add(r);
    }
    return owners;
}

function evictMeshCache(protectedSig) {
    if (meshCacheMaxEntries <= 0 || meshCacheMaxBytes <= 0) {
        clearCacheEntries();
        return;
    }
    if (meshCache.size <= meshCacheMaxEntries && meshCacheBytesTotal <= meshCacheMaxBytes) return;
    const capEntries = effectiveMeshCacheMaxEntries();
    if (meshCache.size <= capEntries && meshCacheBytesTotal <= meshCacheMaxBytes) return;
    let liveOwners = null;
    const dropEntry = (k, e) => {
        meshCacheDelete(k);
        if (spareMesh === e) spareMesh = null;
        freeMeshGL(e);
    };
    // Pass 1: evict detached or superseded entries before touching active viewers' live meshes.
    for (const [k, e] of meshCache.entries()) {
        if (meshCache.size <= capEntries && meshCacheBytesTotal <= meshCacheMaxBytes) break;
        if (k === protectedSig || k === appSig) continue;
        if (!liveOwners) liveOwners = collectLiveOwners();
        const owner = e && e.owner;
        if (!(owner && liveOwners.has(owner) && owner._lastGpuSig === k)) dropEntry(k, e);
    }
    // Pass 2: enforce budget strictly by oldest LRU if active owners alone exceed caps.
    for (const [k, e] of meshCache.entries()) {
        if (meshCache.size <= capEntries && meshCacheBytesTotal <= meshCacheMaxBytes) break;
        if (k === protectedSig || k === appSig) continue;
        dropEntry(k, e);
    }
}

/**
 * THE SPARE SLOT: one mesh, exchanged rather than read.
 *
 * Alternating between two pictures is what an eye is for, so the mesh coming
 * out swaps places with the one going in - a slot that is only ever read
 * leaves every second toggle rebuilding.
 */
function keepMesh(sig, protectedSig) {
    if (appResized || meshCacheMaxEntries <= 0 || meshCacheMaxBytes <= 0) {
        spareMesh = null;
        return;
    }
    if (activeCacheEntry && activeCacheEntry.sig === sig && activeCacheEntry._inMeshCache
        && (activeCacheEntry.stationsOnly ? !buf3 : activeCacheEntry.glFillBuf === buf3)
        && activeCacheEntry.glEdgeBuf === bufInk
        && activeCacheEntry.glPalTex === palTex) {
        spareMesh = activeCacheEntry;
        if (typeof window !== 'undefined') {
            _DBG.spareMesh = activeCacheEntry._spareMeta
                || (activeCacheEntry._spareMeta = { sig: activeCacheEntry.sig, bytes: activeCacheEntry.bytes });
        }
        return;
    }
    const m = captureMesh(sig);
    if (!m || m.bytes > meshCacheMaxBytes) {
        spareMesh = null;
        return;
    }
    if (meshCache.has(sig)) {
        const prev = meshCache.get(sig);
        if (prev !== m) freeMeshGL(prev);
        meshCacheDelete(sig);
    }
    spareMesh = m;
    meshCacheSet(sig, m);
    evictMeshCache(protectedSig);
    if (typeof window !== 'undefined') {
        _DBG.spareMesh = spareMesh
            ? (spareMesh._spareMeta || (spareMesh._spareMeta = { sig: spareMesh.sig, bytes: spareMesh.bytes }))
            : null;
    }
}

function restoreMesh(sig) {
    let m = (spareMesh && spareMesh.sig === sig) ? spareMesh : null;
    if (!m && meshCache.has(sig)) {
        m = meshCache.get(sig);
    }
    if (!m) return false;
    // 🔴 A MESH CACHED BEFORE THE TABLE EXISTED IS NOT A RESTORE - IT IS THE
    // TABLE THROWN AWAY. activateStations(null) clears the live one and puts
    // nothing back, so returning to a value whose mesh was cached while the
    // station path was off leaves the next change with no table at all, and
    // that change rebuilds. A slider's OWN DEFAULT is always such a value: the
    // page built its mesh at load, long before anything asked for a table, so
    // sliding back to where the handle started threw the table away and the
    // next move paid a full rebuild.
    //
    // Refusing the restore costs one rebuild, which is what was being paid
    // anyway, and it is the last one: the build that follows installs a table
    // and the mesh kept under that signature carries it, so the second visit
    // to the same value is free. Only when there IS a live table to lose -
    // with none, a restore takes nothing away and the ordinary decline
    // handles it.
    if (m.stationsOnly && (!stationDraw || !m.residentStations)) return false;
    if (stationDraw && residentStations && !m.residentStations) return false;
    const capEntries = effectiveMeshCacheMaxEntries();
    const canKeepInPlace = !!(!appResized && meshCache.has(sig)
        && meshCache.size < capEntries && meshCacheBytesTotal <= meshCacheMaxBytes);
    if (canKeepInPlace) {
        const outReady = !!(activeCacheEntry && activeCacheEntry._inMeshCache
            && (activeCacheEntry.stationsOnly ? !buf3 : activeCacheEntry.glFillBuf === buf3)
            && activeCacheEntry.glEdgeBuf === bufInk
            && activeCacheEntry.glPalTex === palTex);
        if (!outReady && appSig && appSig !== sig) keepMesh(appSig, sig);
        spareMesh = m;
        const ok = activateMesh(m, outReady);
        activeCacheEntry = (ok && m._inMeshCache) ? m : null;
        if (!ok) spareMesh = null;
        return ok;
    }
    // Remove `sig` before `keepMesh(appSig, sig)` so the newly active resident
    // mesh does not occupy a cache slot during cyclic K+1 viewer switching.
    if (meshCache.has(sig)) meshCacheDelete(sig);
    // 🔴 AND IT DOES NOT CARRY THE STATION TABLE. The slot holds a mesh -
    // fills, edges, centroids, the residue map - and on the station path the
    // ribbon's GEOMETRY is not in any of those: it is in the station textures,
    // which describe whatever frame was drawn last. So a restore is only half
    // the picture, and the caller must not let it claim the signature until
    // the other half has been written. See the note at the call site.
    keepMesh(appSig, sig);         // the exchange
    const ok = activateMesh(m, false);
    activeCacheEntry = null;
    spareMesh = ok ? m : null;
    return ok;
}

function releaseOwner(renderer) {
    liveOwnersCached = -1;
    if (!renderer) return;
    rendererFailCount.delete(renderer);
    if (appOwner === renderer || (activeCacheEntry && activeCacheEntry.owner === renderer)) {
        activeCacheEntry = null;
    }
    if (tubeOwner === renderer || (activeTubeEntry && activeTubeEntry.owner === renderer)) {
        activeTubeEntry = null;
    }
    for (const [k, e] of [...meshCache.entries()]) {
        if (e && e.owner === renderer) {
            meshCacheDelete(k);
            if (spareMesh === e) spareMesh = null;
            freeMeshGL(e);
        }
    }
    if (spareMesh && spareMesh.owner === renderer) {
        freeMeshGL(spareMesh);
        spareMesh = null;
    }
    for (const [k, e] of [...tubeCache.entries()]) {
        if (e && e.owner === renderer) {
            tubeCacheDelete(k);
            if (spareTube === e) spareTube = null;
            freeTubeGL(e);
        }
    }
    if (spareTube && spareTube.owner === renderer) {
        freeTubeGL(spareTube);
        spareTube = null;
    }
    if (tubeOwner === renderer) {
        if (bufTube && !isCachedTubeHandle('glTubeBuf', bufTube)) dropGLBuf(bufTube);
        bufTube = gl ? trackGL(gl.createBuffer()) : null;
        tubeOwner = null;
        tubeSig = null;
        tubeLive = null;
        tubeCount = 0;
    }
    const ownedVisSlot = rendererVisSlots.get(renderer);
    if (ownedVisSlot) {
        if (visSlotRegistry) visSlotRegistry.unregister(ownedVisSlot);
        if (ownedVisSlot.countedEpoch === glEpoch) {
            visSlotCount = Math.max(0, visSlotCount - 1);
            ownedVisSlot.countedEpoch = -1;
        }
        if (ownedVisSlot.tex && gl && isLiveGL(ownedVisSlot.tex)) dropGLTex(ownedVisSlot.tex);
        if (visTex === ownedVisSlot.tex) {
            visTex = null; visW = 0; visH = 0; visData = null; visStamp = ''; visStateStamp = '';
        }
        rendererVisSlots.delete(renderer);
    }
    if (appOwner === renderer) {
        releaseUnsharedLiveGL(null, null, null);
        buf3 = null; bufInk = null;
        palTex = null; palW = 0; palH = 0; appPalSig = '';
        edgeCount = 0;
        clearResident();
        setAppState(null);
        lastFill = null; lastEdges = null;
        lastFillBytes = 0; lastEdgeBytes = 0;
    }
    if (_DIRECT.getLastRenderOwner() === renderer) _DIRECT.setLastRenderOwner(null);
    if (_DIRECT.getDirectOwner() === renderer) releaseDirect();
    leaveViewportOverlay(renderer);
    leaveDirectGroup(renderer);
}

function invalidateOwner(renderer) {
    if (!renderer) return;
    if (appOwner === renderer || (activeCacheEntry && activeCacheEntry.owner === renderer)) {
        activeCacheEntry = null;
    }
    if (tubeOwner === renderer || (activeTubeEntry && activeTubeEntry.owner === renderer)) {
        activeTubeEntry = null;
    }
    for (const [k, e] of [...meshCache.entries()]) {
        if (e && e.owner === renderer) {
            meshCacheDelete(k);
            if (spareMesh === e) spareMesh = null;
            freeMeshGL(e);
        }
    }
    if (spareMesh && spareMesh.owner === renderer) {
        freeMeshGL(spareMesh);
        spareMesh = null;
        if (typeof window !== 'undefined' && _DBG.spareMesh) _DBG.spareMesh = null;
    }
    for (const [k, e] of [...tubeCache.entries()]) {
        if (e && e.owner === renderer) {
            tubeCacheDelete(k);
            if (spareTube === e) spareTube = null;
            freeTubeGL(e);
        }
    }
    if (spareTube && spareTube.owner === renderer) {
        freeTubeGL(spareTube);
        spareTube = null;
    }
    if (appOwner === renderer) {
        setAppState(null);
        appColourKey = ''; appPalComplete = true; appPalSig = '';
        lastFill = null; lastEdges = null;
        lastFillBytes = 0; lastEdgeBytes = 0;
        ribbonPart = null; otherPart = null;
        clearResident();
        appOwner = null;
    }
    if (tubeOwner === renderer) {
        tubeOwner = null;
        tubeSig = null;
        tubeTriKey = null;
        tubeLive = null;
        tubeCount = 0;
    }
}

function invalidate() {
    setAppState(null); appColourKey = ''; appPalComplete = true; appPalSig = '';
    tubeSig = null; tubeTriKey = null;
    clearMeshCache();
    clearTubeCache();
    lastFill = null; lastEdges = null;
    ribbonPart = null;
    otherPart = null;
    clearResident();
}

// THE TWO NUMBERS THAT FRAME THE VIEW, read the way the 2D renderer reads
// them (core/mol.js: the scale block, and _computeViewCentre). Orient writes
// both; a pan writes the centre. The fallbacks are the renderer's own.
const _viewSpanSlowScratch = { centre: [0, 0, 0], half: null };

function viewSpanOf(renderer, canFast) {
    const fs = renderer._gpuFastSpan;
    const useFastCache = !!(canFast && !renderer.shownObjects && !(renderer.overlayState && renderer.overlayState.enabled));
    if (useFastCache && fs) {
        const o = renderer.objectsData && renderer.objectsData[renderer.currentObjectName];
        const vs = renderer.viewerState;
        const c = vs && vs.center;
        if (fs.o === o && fs.vsCenter === c && fs.maxExtent === (o && o.maxExtent)
            && fs.zoom === (vs && vs.zoom) && fs.ortho === (vs && vs.ortho)
            && fs.extent === (vs && vs.extent) && fs.extAsp === (vs && vs.extentAspect)
            && (!c || (fs.cx === c.x && fs.cy === c.y && fs.cz === c.z))) {
            return fs.res;
        }
    }
    const o = (renderer.drawnStats && renderer.drawnStats())
        || (renderer.objectsData && renderer.objectsData[renderer.currentObjectName]);
    let c = renderer.viewerState.center;
    if (!c && renderer._computeViewCentre) c = renderer._computeViewCentre(o);
    const fallbackExtent = (renderer.viewerState && renderer.viewerState.extent > 0)
        ? renderer.viewerState.extent
        : ((o && o.maxExtent > 0) ? o.maxExtent : 30.0);
    const half = renderer._viewHalfSpan
        ? renderer._viewHalfSpan(o)
        : { x: fallbackExtent, y: fallbackExtent };
    if (!useFastCache) {
        _viewSpanSlowScratch.centre[0] = c ? c.x : 0;
        _viewSpanSlowScratch.centre[1] = c ? c.y : 0;
        _viewSpanSlowScratch.centre[2] = c ? c.z : 0;
        _viewSpanSlowScratch.half = half;
        return _viewSpanSlowScratch;
    }
    let res = fs ? fs.res : null;
    if (!res) res = { centre: [0, 0, 0], half };
    res.centre[0] = c ? c.x : 0;
    res.centre[1] = c ? c.y : 0;
    res.centre[2] = c ? c.z : 0;
    res.half = half;
    const rawO = renderer.objectsData && renderer.objectsData[renderer.currentObjectName];
    const vs = renderer.viewerState;
    const vc = vs && vs.center;
    const rec = fs || (renderer._gpuFastSpan = {
        o: null, vsCenter: null, cx: 0, cy: 0, cz: 0,
        maxExtent: undefined, zoom: undefined, ortho: undefined,
        extent: undefined, extAsp: undefined, res,
    });
    rec.o = rawO;
    rec.vsCenter = vc;
    rec.cx = vc ? vc.x : 0; rec.cy = vc ? vc.y : 0; rec.cz = vc ? vc.z : 0;
    rec.maxExtent = rawO && rawO.maxExtent;
    rec.zoom = vs && vs.zoom; rec.ortho = vs && vs.ortho;
    rec.extent = vs && vs.extent; rec.extAsp = vs && vs.extentAspect;
    rec.res = res;
    return res;
}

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
function _layerZPadFn(zr) {
    return _layerZPadLayers.expandZRange(_layerZPadRenderer, zr, _layerZPadCentre);
}
function _fillLayerPassInput(fbo, w, h, vx, vy, displayWidth, displayHeight, rot, scale, centre, persp, fl, zRange, ca, paper, cNear, cFar, cFade, cPlanes) {
    _layerClipScratch.near = cNear;
    _layerClipScratch.far = cFar;
    _layerClipScratch.fade = cFade;
    const p = _layerPassInput;
    p.fbo = fbo; p.w = w; p.h = h; p.vx = vx; p.vy = vy;
    p.displayWidth = displayWidth; p.displayHeight = displayHeight;
    p.rot = rot; p.scale = scale; p.centre = centre;
    p.persp = persp; p.fl = fl; p.zRange = zRange;
    p.clearAlpha = ca; p.paper = paper;
    p.clip = _layerClipScratch; p.clipPlanes = cPlanes;
    return p;
}

/**
 * What a view span fits to, up to the padding: `min(w / 2hx, h / 2hy)`.
 *
 * A ratio of two of these IS the ratio of the scales they ask for, so the
 * view-span multiplier below is one division. It used to be the extents' ratio
 * times a separate term for the shape times a third for the zoom - three ways
 * for a cached mesh to be drawn at the wrong size, and two of them were.
 */
function spanFit(displayWidth, displayHeight, half) {
    const hx = (half && half.x > 0) ? half.x : 1;
    const hy = (half && half.y > 0) ? half.y : 1;
    return Math.min(displayWidth / (hx * 2), displayHeight / (hy * 2));
}

// THE SAME PROJECTION THE 2D TAIL DOES, from the captured model-space drawn
// positions. Display pixels, because that is the space every consumer of
// screenX/screenY works in.
function captureAppProjection(renderer, dw, dh) {
    if (!appPos || !appPos.length) return null;
    const R = currentRot();
    let buf = renderer._appPickBuf;
    if (!buf) {
        buf = {
            appPos,
            rot: [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
            viewShift: [0, 0, 0],
            persp: false,
            fl: 0,
            sc: 1,
            dw: 0,
            dh: 0,
        };
        renderer._appPickBuf = buf;
    }
    buf.appPos = appPos;
    const br = buf.rot;
    const b0 = br[0], b1 = br[1], b2 = br[2];
    const r0 = R[0], r1 = R[1], r2 = R[2];
    b0[0] = r0[0]; b0[1] = r0[1]; b0[2] = r0[2];
    b1[0] = r1[0]; b1[1] = r1[1]; b1[2] = r1[2];
    b2[0] = r2[0]; b2[1] = r2[1]; b2[2] = r2[2];
    buf.viewShift[0] = viewShift[0];
    buf.viewShift[1] = viewShift[1];
    buf.viewShift[2] = viewShift[2];
    buf.persp = isPersp();
    buf.fl = focalLength();
    buf.sc = drawScale() / pixelRatio;
    buf.dw = dw;
    buf.dh = dh;
    return buf;
}

function projectPositions(renderer, dw, dh, snap, onlySet) {
    const n = renderer.coords ? renderer.coords.length : 0;
    const src = snap ? snap.appPos : appPos;
    if (!src || !renderer.screenX || renderer.screenX.length < n) return false;
    const R = snap ? snap.rot : currentRot();
    const persp = snap ? snap.persp : isPersp();
    const fl = snap ? snap.fl : focalLength();
    // EXACTLY WHAT THE FILLS ARE DRAWN AT, in display pixels: the mesh's scale
    // carries the zoom and the view span it was captured under, and drawScale
    // divides both out and applies the live ones. A halo that used a different
    // scale from the picture it sits on is a halo in the wrong place.
    const sc = snap ? snap.sc : (drawScale() / pixelRatio);
    const outW = snap ? snap.dw : dw;
    const outH = snap ? snap.dh : dh;
    const vs = snap ? snap.viewShift : viewShift;
    const cx = outW / 2;
    const cy = outH / 2;
    renderer.screenFrameId++;
    const fid = renderer.screenFrameId;
    const mask = renderer.visiblePositions;
    const marked = renderer.selectionInk ? renderer.selectionInk() : renderer.residueSelection;
    const shown = (i) => !mask || (mask.has ? mask.has(i) : !!mask[i])
        || !!(marked && marked.has(i));
    const lw = (renderer.lineWidth || 3.0) * sc;
    const projectOne = (i) => {
        const o = i * 3;
        if (o + 2 >= src.length || !(src[o] === src[o])) {
            renderer.screenValid[i] = 0;
            return;
        }
        if (!shown(i)) { renderer.screenValid[i] = 0; return; }
        const x = src[o] + vs[0];
        const y = src[o + 1] + vs[1];
        const z = src[o + 2] + vs[2];
        const vx = R[0][0] * x + R[0][1] * y + R[0][2] * z;
        const vy = R[1][0] * x + R[1][1] * y + R[1][2] * z;
        const vz = R[2][0] * x + R[2][1] * y + R[2][2] * z;
        let pe = 1;
        if (persp) {
            const dz = fl - vz;
            if (dz <= 0.1) { renderer.screenValid[i] = 0; return; }
            pe = fl / dz;
        }
        renderer.screenX[i] = cx + vx * sc * pe;
        renderer.screenY[i] = cy - vy * sc * pe;
        const rr = renderer._positionRadiiPx
            ? renderer._positionRadiiPx(i, lw, 0.5, pe, sc) : null;
        renderer.screenRadius[i] = rr ? rr.pick : Math.max(2, lw * 0.25 * pe);
        if (rr && renderer.screenDrawRadius) renderer.screenDrawRadius[i] = rr.drawn;
        renderer.screenValid[i] = fid;
    };
    if (onlySet && onlySet.size) {
        projectMarkCalls++;
        for (const i of onlySet) {
            if (i >= 0 && i < n) projectOne(i);
        }
        return true;
    }
    projectCalls++;
    for (let i = 0; i < n; i++) projectOne(i);
    renderer._pickIdx = null;
    if (renderer._appPickPending === snap) renderer._appPickPending = null;
    return true;
}

function projectPending(renderer, snap, onlySet) {
    if (!renderer || !snap) return false;
    return projectPositions(renderer, snap.dw, snap.dh, snap, onlySet);
}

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
function bufferFits(w, h) {
    if (!gl) return true;                 // nothing made yet; the caller inits
    return gl.drawingBufferWidth >= w && gl.drawingBufferHeight >= h;
}

function wakeTrackedViewers(reason, extraViewers) {
    const toWake = new Set(extraViewers || []);
    if (_DIRECT.getDirectOwner()) toWake.add(_DIRECT.getDirectOwner());
    if (_DIRECT.getLastRenderOwner()) toWake.add(_DIRECT.getLastRenderOwner());
    for (const g of _DIRECT.getDirectGroups().values()) {
        for (const v of g.viewers) toWake.add(v);
    }
    for (const v of _DIRECT.getVoViewers()) toWake.add(v);
    for (const v of _DIRECT.getVoKnownViewers()) toWake.add(v);
    if (typeof window !== 'undefined' && window.py2dmol_viewers) {
        for (const entry of Object.values(window.py2dmol_viewers)) {
            if (entry && entry.renderer) toWake.add(entry.renderer);
        }
    }
    const sched = (typeof window !== 'undefined') ? window.py2dmolScheduler : null;
    for (const v of toWake) {
        if (!v || v._disposed || (v.canvas && v.canvas.isConnected === false)) continue;
        if (sched && typeof sched.markDirty === 'function') sched.markDirty(v, reason);
        else if (typeof v.renderSoon === 'function') v.renderSoon(reason);
    }
}

function createAppCanvas(w, h, compose, forceVO, renderer, ctx) {
    const cv = document.createElement('canvas');
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        let useVO = !!(_DIRECT.getViewportOverlayOn() || forceVO);
        if (!useVO && !compose && _DIRECT.getDirectWant() && _DIRECT.getDirectHolds() <= 0 && _DIRECT.getDirectGroups().size === 0
            && window.py2dmol_viewers) {
            let gpuCount = 0;
            for (const k in window.py2dmol_viewers) {
                const r = window.py2dmol_viewers[k] && window.py2dmol_viewers[k].renderer;
                if (r && r.useGPU !== false && !r._disposed
                    && r._gpuDirectMode !== 'blit' && r._gpuDirectMode !== 'scratch') {
                    if (++gpuCount >= 2) { useVO = true; break; }
                }
            }
        }
        if (useVO) {
            const de = (!forceVO && document.documentElement) ? document.documentElement : null;
            const vwCss = Math.max(1, (de && de.clientWidth) || window.innerWidth || 1);
            const vhCss = Math.max(1, (de && de.clientHeight) || window.innerHeight || 1);
            const dpr = window.devicePixelRatio || 1;
            const scaleMul = softwareGL ? Math.min(1, 1.0 / Math.max(1, dpr)) : 1;
            cv.width = Math.max(1, Math.round(vwCss * dpr * scaleMul));
            cv.height = Math.max(1, Math.round(vhCss * dpr * scaleMul));
        } else if (w > 0 && h > 0) {
            // Single direct-present viewer uses exact canvas size w x h immediately so ANGLE doesn't resize the GL swapchain on frame 0.
            if (renderer && ctx && canPresent(renderer, ctx, compose)) {
                cv.width = w;
                cv.height = h;
            } else {
                cv.width = bucketDim(w);
                cv.height = bucketDim(h);
            }
        }
    }
    cv.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        if (cv !== appCv) return;
        const tracked = [];
        if (_DIRECT.getDirectOwner()) tracked.push(_DIRECT.getDirectOwner());
        for (const g of _DIRECT.getDirectGroups().values()) {
            for (const v of g.viewers) tracked.push(v);
        }
        for (const v of _DIRECT.getVoViewers()) tracked.push(v);
        for (const v of _DIRECT.getVoKnownViewers()) tracked.push(v);
        releaseViewportOverlay();
        releaseDirect();
        for (const g of _DIRECT.getDirectGroups().values()) {
            if (appCv && g.layerWrap && appCv.parentNode === g.layerWrap) {
                g.layerWrap.removeChild(appCv);
            }
            if (g.layerWrap) g.layerWrap.style.display = 'none';
            g.needsClear = true;
            g.geomDirty = true;
            g._lastAppCss = '';
            g._lastAppW = 0; g._lastAppH = 0; g._lastDprX = 0; g._lastDprY = 0;
        }
        _DIRECT.setDirectGroupShown(false);
        _DIRECT.setActiveDirectGroup(null);
        _DIRECT.getDirectGroupDrew().clear();
        if (appCv && appCv.parentNode) appCv.parentNode.removeChild(appCv);
        _DIRECT.setDirectShown(false); _DIRECT.setDirectGeom('');
        appCv = null; setAppState(null); tubeSig = null; clearResident(); clearGL();
        wakeTrackedViewers('webglcontextlost', tracked);
    });
    return cv;
}

function prewarmVO() {
    if (gl || !available() || !_DIRECT.getDirectWant() || _DIRECT.getDirectHolds() > 0 || _DIRECT.getDirectGroups().size > 0) return false;
    if (!appCv) appCv = createAppCanvas(0, 0, null, true);
    return initGL(appCv);
}

function prewarmGL(opts) {
    if (!available()) return false;
    const cfg = (opts && typeof opts === 'object') ? opts : {};
    const mode = cfg.prewarm || 'cartoon';
    const prewarmOpts = {
        prewarm: mode,
        wantAO: cfg.wantAO === true,
        wantInk: cfg.wantInk !== false,
        clean: cfg.clean === true,
    };
    if (typeof cfg.antialias === 'boolean') prewarmOpts.antialias = cfg.antialias;
    const maxCap = Math.min(2048, maxGLBackingDim());
    const rawW = (typeof cfg.minW === 'number' && Number.isFinite(cfg.minW) && cfg.minW > 0)
        ? Math.min(maxCap, Math.round(cfg.minW)) : 0;
    const rawH = (typeof cfg.minH === 'number' && Number.isFinite(cfg.minH) && cfg.minH > 0)
        ? Math.min(maxCap, Math.round(cfg.minH)) : 0;
    const targetW = rawW > 0 ? bucketDim(rawW) : 0;
    const targetH = rawH > 0 ? bucketDim(rawH) : 0;
    if (!appCv) {
        appCv = createAppCanvas(0, 0, null, false);
        if (targetW > 0 && targetH > 0) {
            appCv.width = targetW;
            appCv.height = targetH;
        }
    } else if (targetW > 0 && targetH > 0
        && !appOwner && !_DIRECT.getDirectShown() && !_DIRECT.getDirectGroupShown() && !_DIRECT.getViewportOverlayShown()) {
        if (appCv.width < targetW) appCv.width = targetW;
        if (appCv.height < targetH) appCv.height = targetH;
    }
    if (!gl) return initGL(appCv, prewarmOpts);
    prewarmAppProgs(prewarmOpts);
    return true;
}

function _appPrewarmOpts(renderer, prewarmMode) {
    const mode = prewarmMode || 'cartoon';
    const wantAO = mode === 'tube'
        ? (!renderer || renderer.shadowEnabled !== false)
        : !!(renderer && renderer.cartoonAO === true && renderer.shadowEnabled !== false);
    const wantInk = !renderer || (renderer.outlineMode !== 'none' && (renderer.relativeOutlineWidth || 0) > 0);
    const hasClip = !!(renderer && ((renderer.clipSlabOn && renderer.clipSlabOn())
        || (renderer.clipPlanes && renderer.clipPlanes.length > 0)));
    const hasOp = !!(renderer && ((typeof renderer.drawnOpacity === 'function'
        && renderer.drawnOpacity() && renderer.drawnOpacity().size > 0)
        || (renderer._highlightState && renderer._highlightState.dimUnmarked)));
    return {
        prewarm: mode,
        wantAO,
        wantInk,
        clean: mode === 'cartoon' && !wantAO && !hasClip && !hasOp,
    };
}

function ensureAppCanvasAndGL(renderer, ctx, w, h, compose, prewarmMode) {
    if (!appCv) appCv = createAppCanvas(w, h, compose, false, renderer, ctx);
    if (gl) return true;
    if (!initGL(appCv, _appPrewarmOpts(renderer, prewarmMode))) return false;
    return true;
}

function checkDeferredSoftwareGL(renderer, ctx, w, h, compose, prewarmMode) {
    if (softwareGLChecked || !gl || !renderer || !renderer._glColdRendered) return null;
    detectSoftwareGL(gl);
    if (softwareGL && !swAaDropped) {
        swAaDropped = true;
        try {
            const ext = gl.getExtension('WEBGL_lose_context');
            if (ext) ext.loseContext();
        } catch (_) {}
        if (appCv && appCv.parentNode) appCv.parentNode.removeChild(appCv);
        clearGL();
        appCv = createAppCanvas(w, h, compose, false, renderer, ctx);
        const nextInfo = prepareRenderTarget(renderer, ctx, w, h, compose);
        if (!nextInfo) return false;
        if (!initGL(appCv, { antialias: false, ..._appPrewarmOpts(renderer, prewarmMode) })) {
            availCache = false;
            return false;
        }
        if (typeof window !== 'undefined' && window.py2dmol_viewers) {
            for (const entry of Object.values(window.py2dmol_viewers)) {
                const other = entry && entry.renderer;
                if (other && other !== renderer && !other._disposed && other._glColdRendered && typeof other.renderSoon === 'function') {
                    other.renderSoon('sw-gl-reset');
                }
            }
        }
        return nextInfo;
    }
    return null;
}

function makePalSourceFn(renderer) {
    if (renderer._gpuPalFn) return renderer._gpuPalFn;
    const fn = () => {
        const C = window.py2dmolCartoon;
        const live = (C && C.resolveSegmentColors)
            ? C.resolveSegmentColors(renderer, appColors) : null;
        return live || appColors;
    };
    renderer._gpuPalFn = fn;
    return fn;
}

function hasActivePlugin(r) {
    if (typeof window === 'undefined') return false;
    const P = window.py2dmolPlugins;
    if (!P) return false;
    if (P.list) return P.list.length > 0;
    return !!(P.key && P.key(r));
}

function fastMatchGpuSnap(r, w, h, colors) {
    const s = r._gpuFastSnap;
    if (!s || stationDraw) return null;
    if (hasActivePlugin(r)) return null;
    if (r.shownObjects != null || (r.overlayState && r.overlayState.enabled)
        || (r.multiState && r.multiState.enabled)) return null;
    if (s.w !== w || s.h !== h || s.objName !== r.currentObjectName) return null;
    const objs = r.objectsData;
    const o = objs && objs[r.currentObjectName];
    if (s.o !== o || s.frame !== r.currentFrame) return null;
    if (o && (o.color || o.sse || o.pairs || (o.contacts && o.contacts.length > 0))) return null;
    const fi = r.currentFrame >= 0 ? r.currentFrame : 0;
    const fr = o && o.frames && o.frames[fi];
    if (s.frObj !== fr || (fr && fr.color)) return null;
    const co = r.coords;
    const coLen = co ? co.length : 0;
    if (s.coords !== co || s.coordsLen !== coLen || s.coordsVer !== (r._coordsVersion || 0)) return null;
    if (coLen > 0) {
        const p0 = co[0];
        const pm = co[coLen >> 1];
        const pe = co[coLen - 1];
        if (s.p0 !== p0 || s.pm !== pm || s.pe !== pe) return null;
        if (p0 && (p0.x !== s.p0x || p0.y !== s.p0y || p0.z !== s.p0z)) return null;
        if (pm && (pm.x !== s.pmx || pm.y !== s.pmy || pm.z !== s.pmz)) return null;
        if (pe && (pe.x !== s.pex || pe.y !== s.pey || pe.z !== s.pez)) return null;
    }
    const segLen = r.segmentIndices ? r.segmentIndices.length : -1;
    if (s.segLen !== segLen) return null;
    const vp = r.visiblePositions;
    if (s.visPos !== vp || s.visPosSize !== (vp ? vp.size : -1)) return null;
    const scSize = r.sidechainMap ? r.sidechainMap.size : 0;
    if (s.scMap !== r.sidechainMap || s.scSize !== scSize) return null;
    const shownSc = r.shownSidechainSet ? r.shownSidechainSet() : null;
    if (s.shownSc !== shownSc || s.shownScSize !== (shownSc ? shownSc.size : -1)) return null;
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet() : (o && o.hiddenBackbone);
    if (s.bb !== bb || s.bbSize !== (bb ? bb.size : -1)) return null;
    const vs = r.viewerState;
    if (s.zoom !== (vs && vs.zoom) || s.ortho !== (vs && vs.ortho)
        || s.vsExtent !== (vs && vs.extent) || s.extAsp !== (vs && vs.extentAspect)
        || s.maxExtent !== (o && o.maxExtent)) return null;
    if (s.lineWidth !== r.lineWidth || s.thick !== r.cartoonThickness
        || s.flat !== r.cartoonSheetFlat || s.detail !== r.cartoonDetail
        || s.arrows !== r.cartoonArrows || s.rich !== r.cartoonRichardson
        || s.cstyle !== r.cartoonStyle || s.row !== r.relativeOutlineWidth
        || s.omode !== r.outlineMode || s.naSmooth !== r.naSmooth
        || s.plates !== r.cartoonBasePlates || s.showSticks !== r.showSticks
        || s.contactWidth !== r.contactWidth || s.exportPx !== r._exportPxScale) return null;
    const wantInk = (r.relativeOutlineWidth || 0) > 0 && r.outlineMode !== 'none';
    const hasResEd = !!(residentEdges && residentEdges.ed && residentEdges.ed.length);
    if (s.wantInk !== wantInk || (!wantInk && s.sigHasEdge !== hasResEd)) return null;
    if (s.oBases !== (o && o.bases) || s.oBasesSize !== (o && o.bases ? o.bases.size : -1)) return null;
    if (s.oElems !== (o && o.elements) || s.oElemsSize !== (o && o.elements ? o.elements.size : -1)) return null;
    if (s.colors !== colors || s.halvesLen !== (colors && colors.halves ? colors.halves.length : 0)) return null;
    if (s.colorMode !== r.colorMode || s.ssPalette !== r.ssPalette) return null;
    const effMode = r._getEffectiveColorMode ? r._getEffectiveColorMode() : (r.colorMode || '');
    if (s.effMode !== effMode) return null;
    return s;
}

function recordGpuSnap(r, w, h, colors, sigBody, sig, palSig, colourKey, modelCenter) {
    if (stationDraw) return;
    if (hasActivePlugin(r)) return;
    if (r.shownObjects != null || (r.overlayState && r.overlayState.enabled)
        || (r.multiState && r.multiState.enabled)) return;
    const o = r.objectsData && r.objectsData[r.currentObjectName];
    if (o && (o.color || o.sse || o.pairs || (o.contacts && o.contacts.length > 0))) return;
    const fi = r.currentFrame >= 0 ? r.currentFrame : 0;
    const fr = o && o.frames && o.frames[fi];
    if (fr && fr.color) return;
    const co = r.coords;
    const coLen = co ? co.length : 0;
    const p0 = coLen > 0 ? co[0] : null;
    const pm = coLen > 0 ? co[coLen >> 1] : null;
    const pe = coLen > 0 ? co[coLen - 1] : null;
    const vp = r.visiblePositions;
    const shownSc = r.shownSidechainSet ? r.shownSidechainSet() : null;
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet() : (o && o.hiddenBackbone);
    const vs = r.viewerState;
    const wantInk = (r.relativeOutlineWidth || 0) > 0 && r.outlineMode !== 'none';
    const hasResEd = !!(residentEdges && residentEdges.ed && residentEdges.ed.length);
    const mc = [modelCenter[0], modelCenter[1], modelCenter[2]];
    let resMapObj = r._gpuResMap;
    if (!resMapObj) resMapObj = (r._gpuResMap = { nBase: coLen, sidechainMap: r.sidechainMap || null });
    else { resMapObj.nBase = coLen; resMapObj.sidechainMap = r.sidechainMap || null; }
    r._gpuFastSnap = {
        w, h,
        objName: r.currentObjectName, o,
        frame: r.currentFrame, frObj: fr,
        coords: co, coordsLen: coLen, coordsVer: r._coordsVersion || 0,
        p0, pm, pe,
        p0x: p0 ? p0.x : 0, p0y: p0 ? p0.y : 0, p0z: p0 ? p0.z : 0,
        pmx: pm ? pm.x : 0, pmy: pm ? pm.y : 0, pmz: pm ? pm.z : 0,
        pex: pe ? pe.x : 0, pey: pe ? pe.y : 0, pez: pe ? pe.z : 0,
        segLen: r.segmentIndices ? r.segmentIndices.length : -1,
        visPos: vp, visPosSize: vp ? vp.size : -1,
        scMap: r.sidechainMap, scSize: r.sidechainMap ? r.sidechainMap.size : 0,
        shownSc, shownScSize: shownSc ? shownSc.size : -1,
        bb, bbSize: bb ? bb.size : -1,
        zoom: vs && vs.zoom, ortho: vs && vs.ortho,
        vsExtent: vs && vs.extent, extAsp: vs && vs.extentAspect,
        maxExtent: o && o.maxExtent,
        lineWidth: r.lineWidth, thick: r.cartoonThickness,
        flat: r.cartoonSheetFlat, detail: r.cartoonDetail,
        arrows: r.cartoonArrows, rich: r.cartoonRichardson,
        cstyle: r.cartoonStyle, row: r.relativeOutlineWidth,
        omode: r.outlineMode, naSmooth: r.naSmooth,
        plates: r.cartoonBasePlates, showSticks: r.showSticks,
        contactWidth: r.contactWidth, exportPx: r._exportPxScale,
        wantInk, sigHasEdge: wantInk || hasResEd,
        oBases: o && o.bases, oBasesSize: o && o.bases ? o.bases.size : -1,
        oElems: o && o.elements, oElemsSize: o && o.elements ? o.elements.size : -1,
        colors, halvesLen: colors && colors.halves ? colors.halves.length : 0,
        colorMode: r.colorMode, ssPalette: r.ssPalette,
        effMode: r._getEffectiveColorMode ? r._getEffectiveColorMode() : (r.colorMode || ''),
        sigBody, sig, palSig, colourKey,
        modelCenter: mc, resMap: resMapObj,
        palSourceFn: makePalSourceFn(r),
    };
}

function syncActiveOwnerBindings(renderer, fastSnap, displayWidth, displayHeight, prmGetter, sig) {
    let rm = fastSnap ? fastSnap.resMap : renderer._gpuResMap;
    if (!rm) rm = (renderer._gpuResMap = { nBase: renderer.coords.length, sidechainMap: renderer.sidechainMap || null });
    else if (!fastSnap) { rm.nBase = renderer.coords.length; rm.sidechainMap = renderer.sidechainMap || null; }
    if (resMap !== rm) setResidueMap(rm);
    setPaletteSource(fastSnap ? fastSnap.palSourceFn : makePalSourceFn(renderer));
    setDefaultParams(prmGetter);
    setSize(displayWidth, displayHeight);
    if (sig && (appOwner !== renderer || appSig !== sig)) {
        appOwner = renderer || null;
        renderer._lastGpuSig = sig;
    }
}

function renderApp(renderer, ctx, displayWidth, displayHeight, colors, compose) {
    if (!window.py2dmolCartoon || typeof document === 'undefined') return false;
    if (renderer && (rendererFailCount.get(renderer) || 0) >= GPU_RENDERER_FAIL_LIMIT) return false;
    // ONE PAINTER OF A COMPOSED FRAME, when the caller says so: do not clear
    // what the other one drew, share its depth range, and leave the blit to
    // whoever goes last. See composeKeepFrame.
    composeKeepFrame = !!(compose && compose.keep);
    composeZ = (compose && compose.z) || null;
    // ANY 2D CANVAS, AT ITS OWN SIZE - the screen's, or the one saveImage makes
    // for an export. An SVG context is still the 2D path's: there is no vector
    // to hand back from a raster. See appSizeFor for the rest of the argument.
    if (!ctx || !ctx.canvas || !ctx.drawImage || ctx.getSerializedSvg) return false;
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    if (!(w > 0 && h > 0)) return false;
    // 🔴 DO NOT BUILD A MESH FOR A SIZE NOBODY CHOSE.
    //
    // parts/viewport.js sets this while the container measures nothing - the
    // state index.html is in until a structure arrives, because the viewer
    // lives inside a `display: none` parent until then. The canvas size is
    // config.display.size, everything built at it is thrown away when the
    // viewer is shown, and on a large structure that is a whole mesh nobody
    // ever saw.
    //
    // DECLINING, NOT SKIPPING THE FRAME. false is the answer this path gives
    // whenever it cannot help, and the 2D renderer draws instead - so a hidden
    // container still produces pixels, which tests/render_page.py,
    // tests/embed.py and tests/colab.py depend on. What is saved is facesOf,
    // buildMeshPart and the uploads.
    //
    // An embed has no #canvasContainer to measure and is never provisional; an
    // export composes and is exempt.
    if (ctx.canvas.__viewportProvisional && !compose) return false;
    try {
        let hadGl = !!gl;
        if (gl && (w > maxGLBackingDim() || h > maxGLBackingDim())) return false;
        if (!ensureAppCanvasAndGL(renderer, ctx, w, h, compose, 'cartoon')) { availCache = false; return false; }
        if (w > maxGLBackingDim() || h > maxGLBackingDim()) return false;
        let targetInfo = prepareRenderTarget(renderer, ctx, w, h, compose);
        if (!targetInfo) return false;
        const swTarget = checkDeferredSoftwareGL(renderer, ctx, w, h, compose, 'cartoon');
        if (swTarget === false) return false;
        if (swTarget) { targetInfo = swTarget; hadGl = false; }
        syncDirectGroupSurface(renderer, targetInfo);
        if (!hadGl) setAppState(null);
        // ...and the SPARE IS DROPPED, because it holds a mesh captured on the
        // old canvas and the slot is found by SIGNATURE. Come back to a
        // signature that was current before the resize - clear a contact, hide
        // an object and show it again - and the restore hands back that mesh,
        // and the frame drawn from it is not this canvas's frame. Measured
        // through tests/embed.py, which does exactly that: setContacts([]) left
        // a picture that did not match the one before the contacts, every run,
        // and dropping the slot here makes it match every run.
        //
        // 🔴 THE RESIDENT MESH IS KEPT AND THE SPARE IS NOT, which looks
        // inconsistent and is not: the resident one carries capW/capH and the
        // draw's ratio corrects for them (that is what makes a resize a redraw
        // at all), while the spare is a SECOND answer to a question the
        // signature no longer distinguishes. One mesh in the slot cannot be
        // right for two canvases.
        // `sig` below now appends `|wh${w}x${h}`, so distinct canvas sizes own separate
        // cache keys cleanly and we no longer clear `meshCache` when concurrent viewers differ in size.

        if (!bufferFits(activeW, activeH)) { restoreExportTarget(renderer, targetInfo); return false; }
        setRot(renderer.viewerState.rotation);
        setOrtho(renderer.viewerState && renderer.viewerState.ortho);
        setZoomExact((renderer.viewerState && renderer.viewerState.zoom) || 1);
        setPixelRatio(displayWidth > 0 ? activeW / displayWidth : 1);
        setClearAlpha(renderer.isTransparent ? 0 : 1);
        setFocalLength(renderer.viewerState && renderer.viewerState.focalLength);
        // the clip slab, in the same view space the geometry is drawn in
        setClipSlab(renderer.clipSlabOn && renderer.clipSlabOn() ? renderer.clipNear : 0,
            renderer.clipSlabOn && renderer.clipSlabOn() ? renderer.clipFar : 0,
            renderer.clipFadeWidth ? renderer.clipFadeWidth() : 0);
        // dark mode is the renderer's background, exactly as the 2D pass reads it
        const dark = renderer.backgroundColor === '#000000';
        setPaper(dark ? [0, 0, 0] : [255, 255, 255], dark ? 255 : 0);
        const prm = fillParamsInto(renderer, renderer._gpuPrm || (renderer._gpuPrm = {}));
        const prmGetter = renderer._gpuPrmFn || (renderer._gpuPrmFn = () => prm);

        // 🔴 THE CANVAS IS THE LAST TERM AND IT IS SEPARABLE, so a frame that
        // differs ONLY by the size of the box can be told apart from one that
        // differs by anything else. Everything else in the key describes the
        // mesh; the size describes the camera.
        const fastSnap = fastMatchGpuSnap(renderer, w, h, colors);
        const sigBody = fastSnap ? fastSnap.sigBody : signatureOf(renderer, 0, 0, colors);
        const ownerTag = objIdOf(renderer);
        const ownerSigBody = ownerTag + '|' + sigBody;
        const sig = fastSnap ? fastSnap.sig : (ownerSigBody + '|wh' + w + 'x' + h);
        // ...and if that is all that moved, the mesh already in hand IS this
        // frame's mesh. Adopt the key and fall through to the draw - no
        // rebuild, no station update, nothing to go stale, because nothing
        // about the geometry has changed. tests/resize_reuse.py measures the
        // picture this produces against the same frame rebuilt.
        if (sig !== appSig && resident && appSig && appOwner === renderer
            && String(appSig).slice(0, String(appSig).lastIndexOf('|wh')) === ownerSigBody) {
            setAppState(sig, renderer, true);
        }
        // ...and the topology-only key only when something could use it. It is a
        // second full key built from a dozen terms, every frame, and with the
        // station path off nothing ever compares it.
        let topoSig = stationDraw ? (ownerTag + '|' + signatureOf(renderer, w, h, colors, true)) : null;
        // ...AND IS IT THE ONE WE PUT DOWN A MOMENT AGO? Switching an object
        // off and on again alternates between two meshes, and rebuilding each
        // time runs the whole 2D pass and the outline pass for geometry that
        // has not changed. Coming back to a mesh already built is two uploads.
        // WORTH KEEPING A MESH AT ALL? Only where an eye can switch one off
        // and on again, which means more than one object on the page.
        // ...on always: MESH_KEEP_MAX_BYTES is the cap that matters, and a
        // single-object page alternates as much as a multi-object one.
        setKeepMeshArrays(true);
        // 🔴 A TRAJECTORY GETS THE STATION TABLE WITHOUT BEING ASKED, and it
        // is a claim about nothing: where the face-to-station mapping happens
        // to hold, the frame is updated in place; where it does not,
        // stationsMatch says so and the frame rebuilds exactly as it would
        // have.
        //
        // 🔴 AND "THE PICTURE IS THE SAME EITHER WAY" IS NOT ESTABLISHED. This
        // used to say so and cite tests/station_integrated.py - which only ever
        // ran the table BESIDE the removed Keep SSE pin, so the unpinned case
        // it was being credited with was never compared. Run unpinned on
        // _traj_unfold.pdb it reports 0.083% of pixels differing from a rebuild
        // of the same frame, worst channel 223, and the same numbers appear on
        // the commit before Keep SSE was removed. So the auto-enable ships a
        // configuration whose correctness nothing checks. OPEN, and the first
        // thing docs/FRAME_STABILITY.md says to fix.
        //
        // The table is worth having on any trajectory:
        // Interleaved medians of four, both orders:
        //
        //     _traj_1tim.pdb    17.26 ms a step -> 13.45   (14 of 29 steps)
        //     _traj_unfold.pdb   3.88 ms        ->  2.63   (23 of 29)
        //     _traj_1ehz.pdb     5.63 ms        ->  2.94   (7 of 7)
        //
        // A nucleic trajectory never moves its assignment at all, so the
        // mapping holds for every step of it.
        //
        // ONLY EVER SWITCHED ON HERE. Turning it off automatically would undo
        // the slider latch (see wantStationTable in parts/ui.js) and the
        // button; both of those own the off switch, and a single structure
        // still pays nothing until something asks.
        //
        // `renderer._autoStationTable = false` turns this off, and three gates
        // need it: they measure the station path AGAINST a trajectory with no
        // table, and that baseline stops existing the moment this is automatic.
        // A switch is better than each of them reaching for setStationDraw and
        // having it undone on the next frame.
        // ...and a different structure is a fresh question
        const stationOwnerKey = ownerTag + ':' + (renderer.currentObjectName || '');
        if (stationGaveUpFor !== null
            && stationGaveUpFor !== stationOwnerKey) {
            stationGaveUpFor = null;
        }
        if (!stationDraw && renderer._autoStationTable !== false
            && stationGaveUpFor !== stationOwnerKey) {
            const ob = (renderer.objectsData || {})[renderer.currentObjectName];
            if (ob && ((ob.frames && ob.frames.length > 1) || ob._stationEligible)) {
                setStationDraw(true);
                stationAuto = true;
                stationTries = 0;
                stationEverFast = false;
                // 🔴 AND THE TOPOLOGICAL KEY WITH IT, OR THE FIRST FRAME OF A
                // TRAJECTORY COSTS TWO REBUILDS. It is computed above, where
                // stationDraw was still false, so it was null - and the build
                // that follows records a null key. The next frame then finds
                // "there was no previous topological key to compare against"
                // and rebuilds a second time to record one. Two builds at the
                // start of every playback, which is how it was reported:
                // "video still rebuilding at times when first played".
                topoSig = ownerTag + '|' + signatureOf(renderer, w, h, colors, true);
            }
        }
        // 🔴 A RESTORED MESH DOES NOT CLAIM THE SIGNATURE WHILE THE STATION
        // TABLE STILL DESCRIBES ANOTHER FRAME. The slot holds the fills, the
        // edges and the centroids; on the station path the ribbon's geometry is
        // in neither - it is in the station textures, and those still hold
        // whatever was drawn last. Claiming the signature here told the station
        // branch below that nothing had changed, so it never wrote them: this
        // frame's rows and flags on the last frame's stations, 10.27% of the
        // picture at a worst channel of 214 on the first wrap of a playback of
        // _traj_1bna.pdb, and once per wrap for as long as the slot was filled.
        //
        // 🔴 AND THE RESTORE ITSELF IS KEPT, which the first version of this
        // fix threw away by declining outright - and tests/rebuild_actions.py
        // caught it: toggling side chains off returns to the picture from two
        // steps ago, and the slot is exactly what makes that a swap rather than
        // a rebuild. Leaving `appSig` alone costs one station update, which is
        // two texture writes, and is what that branch does anyway.
        const prevDeferVis = _deferVisAllocToApply;
        _deferVisAllocToApply = true;
        let restored = false;
        try {
            restored = sig !== appSig && restoreMesh(sig);
        } finally {
            _deferVisAllocToApply = prevDeferVis;
        }
        // ...and the probe's escape hatch, so the gate can put the fault back
        // and watch itself fail. tests/outline_sync.py --stale-restore.
        const stationsOwe = restored && stationDraw && !!residentStations
            && !_DBG.allowStaleRestore;
        if (restored) {
            if (!stationsOwe) setAppState(sig, renderer);
            else {
                appOwner = renderer || null;
                appResized = false;
                if (renderer) renderer._lastGpuSig = sig;
            }
            appTopoSig = topoSig;
            appColors = colors;
            appColourKey = fastSnap ? fastSnap.colourKey : colourKeyOf(colors);
            setPaletteSource(fastSnap ? fastSnap.palSourceFn : makePalSourceFn(renderer));
            setDefaultParams(prmGetter);
            let rm = fastSnap ? fastSnap.resMap : renderer._gpuResMap;
            if (!rm) rm = (renderer._gpuResMap = { nBase: renderer.coords.length, sidechainMap: renderer.sidechainMap || null });
            else if (!fastSnap) { rm.nBase = renderer.coords.length; rm.sidechainMap = renderer.sidechainMap || null; }
            setResidueMap(rm);
            setSize(displayWidth, displayHeight);
            const wantPalSig = fastSnap ? fastSnap.palSig : palSigOf(renderer, colors);
            if (!palTex || appPalSig !== wantPalSig) {
                recolour();
                appPalSig = wantPalSig;
            }
        }
        currentModelCenter = fastSnap ? fastSnap.modelCenter : modelCenterInto(renderer, _modelCenterScratch);
        currentCapCentre = viewSpanOf(renderer, !stationDraw).centre;
        let stationFast = false;
        stationDecline = null;
        // ...and the cover count with it: it describes THIS frame's table and
        // a stale one would let a build skip rows that will be drawn.
        stationCoverCount = -1;
        stationCoverMesh = null;
        // never across a frame boundary - see heldCapture
        heldCapture = null;
        // 🔴 AND THE STATION MESH THE FAST PATH BUILT, for the rebuild that may
        // follow. A declining step used to capture the frame THREE times: once
        // for the mapping comparison, once for the rebuild, and once more to
        // reinstall the table afterwards. The third is this one, and the mesh
        // it needs has already been computed - from the same prims, by the same
        // function - a few hundred lines above.
        let stationMeshThisFrame = null;
        // 🔴 THE TRAJECTORY FAST PATH, AND IT ARMS ITSELF.
        // A frame change moves the atoms and nothing else: the face list, the
        // flags, the colours and the palette are all still right, so the mesh
        // does not have to be rebuilt - only the two geometry textures written.
        //
        // 🔴 THIS USED TO SAY "DEAD CODE UNLESS ASKED FOR" AND IT IS NOT TRUE
        // ANY MORE. The auto-switch a hundred lines above turns stationDraw on
        // for any object with more than one frame, so a trajectory takes this
        // path without anyone pressing anything. What is still true is the half
        // that matters: a SINGLE structure never steps, never arms the switch,
        // and pays nothing for any of it.
        // Measured on a 30-frame trajectory of 1TIM: 12.0 ms a step against
        // 4.0, with the picture the same to 0.0002% of pixels
        // (tests/station_frames.py).
        //
        // Three things have to hold, and each of them is a way this would
        // otherwise be wrong:
        //
        //   stationDraw       the table is on - because the object has frames
        //                     and the switch armed itself, or because the
        //                     slider latch or the button asked. Only ever
        //                     turned ON automatically; the off switch belongs
        //                     to the two callers that own it.
        //   topology unchanged  everything but the coordinates is the same. If
        //                     a colour or an eye or the canvas moved, the
        //                     instance row is stale and only a rebuild fixes it.
        //   updateStations    the face-to-station MAPPING survived. geom.js
        //                     cuts at orientation folds, which follow the
        //                     geometry, so a cut can move and the row then
        //                     points at the wrong slice. It compares, and says
        //                     no when it must - and this falls straight through
        //                     to the rebuild below.
        // 🔴 THE OUTLINE MOVES TOO, NOW. It used to be the reason this declined
        // whenever outlines were on - drawInk's instance buffer is edge
        // endpoints and face normals in model space, and nothing updated it, so
        // the ribbon moved and its outline did not: 5.4% of pixels at worst
        // 224. updateStations rewrites those twelve floats a row from the same
        // stations, using the provenance the edge pass records.
        // ...and when it does not match, WHICH TERM moved. A topology key that
        // shifts on a frame change is a rebuild nobody asked for, and the key is
        // a dozen terms joined by a bar - so this names the index rather than
        // leaving a reader to diff two long strings. It found the one that
        // mattered: the segment COUNT, 3336 to 3337 and back, twice a cycle,
        // because one CA-CA pair sat on the connectivity threshold and the
        // trajectory pushed it across.
        if (!stationDraw) {
            stationDecline = 'the station path is off (setStationDraw)';
        } else if (!appTopoSig) {
            stationDecline = 'there was no previous topological key to compare'
                + ' against - the last frame did not leave one';
        }
        if (stationDraw && topoSig !== appTopoSig && appTopoSig) {
            const a = String(appTopoSig).split('|');
            const b = String(topoSig).split('|');
            const at = [];
            for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
                if (a[i] !== b[i]) at.push(`${i}: ${a[i]} -> ${b[i]}`);
            }
            _DBG.topoMoved = at;
            stationDecline = 'the topological key moved at ' + at.join('; ');
        }
        // 🔴 AND THE TABLE MUST COVER THE WHOLE MESH, NOT A PREFIX OF IT.
        //
        // The table describes rib prims - the backbone and, since base plates
        // were given a frame, the base plates. Everything else is a STICK: side
        // chains, ligands, contacts, lone atoms. Those rows sit after the
        // ribbon in the concatenation and drawResident issues them from the
        // buffer exactly as they were built, which is right on the frame they
        // were built for and wrong on every frame after it. Measured on
        // _traj_1tim.pdb with 74 side chains shown: the steps that took this
        // path drew them 1.53% of the frame out of place, at a worst channel of
        // 224, standing still while the backbone moved.
        //
        // installStations already argued this and then it was not done: "a path
        // that quietly drops a whole class of geometry is worse than one that
        // declines". A stale row is the same fault as a dropped one.
        //
        // Declining costs nothing on the structures this path exists for - a
        // protein or a nucleic trajectory with no side chains showing has a
        // tail of exactly zero rows (6927 of 6927 on 1TIM, 1238 of 1238 on a
        // tRNA, 1795 of 1795 on the unfolding one). It costs the speedup when
        // side chains or ligands are on screen, which is the correct trade
        // until those get a table of their own.
        const tail = resident ? resident.count - (residentStations
            ? residentStations.count : 0) : 0;
        // 🔴 A CONTACT OR A PLUGIN LINE IS ALL EDGES AND NO FILL, so on a
        // structure with no ligand `tail` is 0 and the tail was never rebuilt:
        // every contact and plugin line stayed where the mesh was built while
        // the ribbon moved on (tests/station_tail.py, 1,890 and 4,316 px).
        // A plugin whose key moved needs no term of its own here - anything it
        // drew is already fill or edges, and one that starts drawing changes
        // the prim count, which fails the station mapping and rebuilds.
        const tailEdges = (residentPartSpans && residentPartSpans.length >= 3)
            ? (residentStationedSide
                ? residentPartSpans[2].edgeLen
                : residentPartSpans[1].edgeLen + residentPartSpans[2].edgeLen)
            : 0;
        const pluginNow = pluginKeyOf(renderer);
        const pluginMoved = pluginNow !== residentPluginKey;
        const hasTail = tail > 0 || tailEdges > 0;
        // 🔴 EVERY WAY PAST THIS BRANCH HAS TO HAVE A NAME. The four conditions
        // below are each a decline, and two of them - no resident mesh, no
        // station table - were not named by anything above: a frame that
        // rebuilt for one of those reported "no reason recorded", which is the
        // fault stationDecline was added to fix, one layer further in.
        if (sig !== appSig && !stationDecline) {
            if (!resident) {
                stationDecline = 'there is no resident mesh to update';
            } else if (!residentStations) {
                stationDecline = 'there is no station table: '
                    + (stationRefusal || 'installStations did not run');
            }
        }
        // 🔴 WHY THIS GATE SAID NO, named. A frame that takes neither the
        // station path nor a rebuild draws the PREVIOUS frame's geometry under
        // this frame's coordinates, and the counters for the two paths both
        // read zero - so the reason has to be recorded where the decision is
        // made. See tests/outline_sync.py --play, the first wrap after Play.
        if (typeof window !== 'undefined' && _DBG.gateProbe) {
            _DBG.gateWhy = {
                // the two strings themselves, because "they are equal" is not
                // the same fact as "they should have been"
                sigNow: String(sig), sigWas: String(appSig),
                sigSame: sig === appSig,
                noResident: !resident,
                noStations: !residentStations,
                notDrawing: !stationDraw,
                topoMoved: topoSig !== appTopoSig,
            };
        }
        // 🔴 A RESIZE IS A REDRAW FOR THE RIBBON AND NOT YET FOR THE TAIL. The
        // ribbon's stations are model space and the draw's scale carries the
        // canvas the mesh was captured on, so a resized frame reuses them
        // exactly - 0.0000% against the same frame rebuilt on 1UBQ.
        //
        // The tail is rebuilt by refreshSticksFrom, which UNPROJECTS the
        // capture's quads with the scale it is handed - so that scale has to be
        // the one the capture was projected at. `resident.scale` is the mesh's,
        // which is right until the canvas moves. Two other numbers were tried
        // and neither is it: the capture's own `scale` field, which on a GPU
        // frame is the PREVIOUS frame's drawScale (the 2D block that would set
        // it does not run), and the live span fit, which is what the frame is
        // DRAWN at rather than what it was projected at. On 1EHZ's nine ions
        // those read 1.41% and 1.20% of the frame at a worst channel of 255,
        // against 1.92% doing nothing - closer, and not right.
        //
        // So while there is a tail, a canvas change declines and rebuilds. What
        // it needs is the scale the 2D pass actually projected the capture at,
        // recorded by captureFrom rather than inferred here.
        const canvasMoved = !!resident && resident.capW !== undefined
            && (resident.capW !== displayWidth || resident.capH !== displayHeight);
        if (stationDraw && canvasMoved && hasTail && !stationDecline) {
            stationDecline = `the canvas moved to ${displayWidth}x${displayHeight}`
                + ` and ${tail} rows (${tailEdges / ED_FLOATS} edges) are a tail, which is rebuilt by unprojecting`
                + " this frame's capture at the MESH's scale and cannot follow";
        }
        if (sig !== appSig && resident && residentStations && stationDraw
            && topoSig === appTopoSig && !(canvasMoved && hasTail)) {
            const mesh = stationMeshNow(renderer, displayWidth, displayHeight, colors);
            stationMeshThisFrame = mesh;
            // 🔴 AND THE TAIL IS REBUILT BEFORE THE RIBBON IS TOUCHED. The
            // station table describes rib prims; side chains, ligands and
            // contacts have no stations and were being issued from the frame
            // the mesh was built at - 1.53% of the frame on 1TIM with 74 side
            // chains out. refreshSticksFrom rewrites just those two parts.
            //
            // FIRST, because it is the one that can refuse: it validates every
            // span before it writes, so a refusal leaves the buffers untouched
            // and this falls back to a full rebuild with nothing half-applied.
            // updateStations, by contrast, has already rewritten the textures
            // by the time it can tell you it worked.
            lastStickRefresh = null;
            // ...and the cheap question first: if the ribbon's own mapping has
            // moved this frame rebuilds regardless, and rebuilding the sticks
            // on the way to finding that out is pure waste.
            const matched = !!mesh && stationsMatch(mesh);
            // ...and when it did not match, what a splice would have been.
            // Recorded whether or not anything acts on it, so the shape of the
            // decline can be sized before it is relied on.
            lastSplicePlan = matched ? null : stationSplicePlan(mesh);
            if (!mesh) {
                stationDecline = 'the capture produced no mesh: '
                    + (stationRefusal || 'stationMeshOf returned nothing');
            } else if (!matched) {
                stationDecline = 'the station mapping moved: '
                    + (lastStationUpdate || 'no reason recorded');
            }
            // 🔴 AT THE SCALE THE CAPTURE WAS TAKEN AT, NOT THE MESH'S. The
            // tail - ligands, base plates, contacts - is rebuilt by
            // unprojecting THIS frame's prims, and `unproject` divides by the
            // scale that projected them. Handed `resident.scale` it divided
            // by the scale of the BUILD, so every tail coordinate came out
            // multiplied by live/built: at zoom 1 the two are equal and
            // nothing shows, and at any other zoom the ligand is thrown that
            // many times further from the centre. Reported as distortion
            // after zooming in, playing, and zooming out - which is exactly
            // the sequence that plays frames at a zoom the mesh was not built
            // at. Measured on an AlphaFold 3 fold: 11,218 of 498,436 pixels
            // against a rebuild of the same frame at zoom 3, 14,111 at 3.5,
            // 51 at zoom 1. The model space the rows land in is the same
            // either way; only the number that gets them there was wrong.
            const tailOk = !matched || !hasTail
                || refreshSticksFrom(mesh.prims, mesh.capScale || resident.scale, prm);
            if (!tailOk) {
                stationRefusal = `${tail} of ${resident.count} rows (${tailEdges / ED_FLOATS} edges) are not`
                    + ' described by stations, and rebuilding them failed: '
                    + (lastStickRefresh ? lastStickRefresh.why : 'no mesh');
                stationDecline = stationRefusal;
            }
            if (mesh && matched && tailOk && updateStations(mesh)) {
                // 🔴 AND THE OVERLAY MOVES WITH THE PICTURE. Committed only on
                // the branch that actually took the step: on the other one the
                // frame is rebuilt below and fills these itself.
                const np = modelPositions(mesh.pos);
                if (np) { appPos = np; _DBG.gpuPosCount = mesh.pos.length; }
                setAppState(sig, renderer);
                residentPluginKey = pluginNow;
                appColors = colors;
                // 🔴 AND THE COLOURS ARE UPLOADED, NOT MERELY RECORDED. This
                // assigned `appColourKey = colourKeyOf(colors)` and stopped,
                // which tells the branch below - the one that turns a colour
                // change into three texels per segment - that these colours
                // are already on the card. They are not: `updateStations`
                // rewrites POSITIONS. So a frame whose colours changed while
                // the mesh held still kept the colours of the last real BUILD,
                // and the key said so from then on, permanently.
                //
                // Reported through LocalFold as an AlphaFold 3 fold's pLDDT
                // not reaching the structure. Its sampler frames are written
                // with a ZERO B-factor on purpose and the finished one carries
                // the confidence head's answer, so stepping to the last frame
                // is a colour change over a resident mesh - exactly this. It
                // was invisible during a live fold, where every frame is added
                // and therefore rebuilt, and appeared after a session restore,
                // where the mesh is resident and the station path takes every
                // step. Measured: frame 14 (pLDDT 0) drew the finished frame's
                // green, and only `invalidate()` put the red back.
                const stationKey = colourKeyOf(colors);
                if (stationKey !== appColourKey) {
                    appColourKey = stationKey;
                    appColors = colors;
                    if (appPalComplete) {
                        recolour();
                        appPalSig = palSigOf(renderer, colors);
                    } else {
                        // Baked colours: the mesh carries them per instance, so
                        // there is no texture to repaint and this frame has to
                        // be built. Same answer the colour-only branch gives.
                        setAppState(null);
                        appPalSig = '';
                        heldCapture = null;
                        return renderApp(renderer, ctx, displayWidth,
                                         displayHeight, colors);
                    }
                }
                stationFast = true;
                stationEverFast = true;   // it paid once; it stays for good
                // ...and the capture goes with it: nothing below will rebuild,
                // and the prims are the largest thing a frame holds.
                heldCapture = null;
                _DBG.stationFastPath = (_DBG.stationFastPath || 0) + 1;
            } else {
                _DBG.stationSlowPath = (_DBG.stationSlowPath || 0) + 1;
                if (!stationDecline) {
                    stationDecline = 'updateStations refused after the mapping'
                        + ' matched: ' + (lastStationUpdate || 'no reason'
                            + ' recorded');
                }
            }
        }
        // 🔴 A DECLINE ON A STRUCTURE THE TABLE HAS NEVER HELPED. Twelve of
        // those and it stops being offered for this object - see stationTries.
        // Counted here rather than inside the branch above because a frame can
        // decline before it gets that far (no previous key, a mapping that
        // moved), and every one of those is the same answer.
        //
        // 🔴 AND A MOVED KEY IS NOT ONE OF THOSE. A decline because the
        // topological key moved is new geometry - a bond across the threshold,
        // a letter changing - and says nothing about whether the table can
        // follow this structure once it holds still; only a decline with the
        // key MATCHED (the mapping moved, or updateStations refused) does. A
        // diffusion trajectory opens with dozens of frames of noise, every one
        // a moved key, and the twelfth switched the path off for the object:
        // measured on 60 added frames, the first 40 noisy, and the 20 settled
        // ones after them all rebuilt (__stationGaveUp 1). So a moved key
        // starts the count over - the structure it is being asked about is a
        // different one - and a key mismatch costs only the signature, since
        // the capture is behind the match above.
        //
        // 🔴 AND A MAPPING THAT MOVED WAS BRIEFLY RESET HERE TOO, WHICH IS THE
        // OPPOSITE OF WHAT THE PARAGRAPH ABOVE SAYS. It was written while a
        // ligand with side chains was refusing every frame and giving the
        // object up twelve frames later - a symptom of the part-order fault in
        // refreshSticksFrom, not of the counter. With that fixed the same fold
        // declines TWICE in twenty-four steps, and removing the reset changes
        // nothing there (2 of 24 either way, measured). A decline with the key
        // MATCHED is the one piece of evidence this counter has; resetting on
        // it would leave the path being offered forever to a structure it
        // cannot follow.
        if (stationAuto && renderer._autoStationTable !== false
            && stationDraw && !stationFast && !stationEverFast
            && sig !== appSig) {
            if (topoSig !== appTopoSig || pluginMoved) stationTries = 0;
            else stationTries += 1;
            if (stationTries >= STATION_TRY_LIMIT) {
                stationGaveUpFor = stationOwnerKey;
                stationAuto = false;
                stationTries = 0;
                setStationDraw(false);
                clearResidentStations();
                if (typeof window !== 'undefined') {
                    _DBG.stationGaveUp = (_DBG.stationGaveUp || 0) + 1;
                }
            }
        }
        // 🔴 IT FALLS THROUGH TO THE ORDINARY ENDING, and does not draw for
        // itself. drawResident and the blit are forty lines below with the AO
        // options and the compose rules beside them; a fast path that returned
        // early would be a second copy of all of that, drifting from the first
        // the moment either is touched. All it does is skip the rebuild.
        let syncedOwner = false;
        if (!stationFast && (sig !== appSig || !resident)) {
            // ...and whatever the station path was holding describes the mesh
            // about to be replaced. See useStations in drawResident.
            if (residentStations) residentStations.stale = true;
            // the mesh about to be replaced goes in the spare slot, so the way
            // back is an upload rather than a build
            keepMesh(appSig);
            // THE ONE THING ON THIS PATH THAT DOES NEED rotatedCoords. The
            // renderer skips its rotation loop when it expects the GPU to take
            // the frame (see _renderToContext), and a steady frame here never
            // touches the array - but a REBUILD does, twice: the scene radius
            // below is measured from it, and captureFrom runs the whole 2D
            // renderer, which is built on it. Settle the debt before either.
            if (typeof renderer._ensureRotated === 'function') renderer._ensureRotated();
            // THE RESIDUE MAP, so a side-chain face knows which residue owns it.
            // The app numbers side-chain positions above the backbone and keeps
            // the mapping on the renderer, which is the same shape the harness
            // builds for itself.
            let rm = renderer._gpuResMap;
            if (!rm) rm = (renderer._gpuResMap = { nBase: renderer.coords.length, sidechainMap: renderer.sidechainMap || null });
            else { rm.nBase = renderer.coords.length; rm.sidechainMap = renderer.sidechainMap || null; }
            setResidueMap(rm);
            setSize(displayWidth, displayHeight);
            setPaletteSource(makePalSourceFn(renderer));
            setDefaultParams(prmGetter);
            appColors = colors;
            appColourKey = colourKeyOf(colors);
            // THE SCENE'S RADIUS, which is what sets the focal length and so the
            // whole perspective. RMS about the centroid, the renderer's own
            // measure - see focalLength().
            const co = renderer.rotatedCoords;
            let cx = 0; let cy = 0; let cz = 0;
            const n = renderer.coords.length;
            for (let i = 0; i < n; i++) { cx += co[i].x; cy += co[i].y; cz += co[i].z; }
            if (n > 0) { cx /= n; cy /= n; cz /= n; }
            let sq = 0;
            for (let i = 0; i < n; i++) {
                const dx = co[i].x - cx; const dy = co[i].y - cy; const dz = co[i].z - cz;
                sq += dx * dx + dy * dy + dz * dz;
            }
            setStdDev(n > 0 ? Math.sqrt(sq / n) : 30);

            // DISPLAY PIXELS, not device. The capture is a real call into the
            // 2D renderer, and it sizes its projection from the width it is
            // handed: given the device size it centred at 448 instead of 299
            // and computed a scale 1.5x too large, so the unprojection came
            // back with model coordinates that were both offset and oversized -
            // the structure drawn half again too big and off to one side. The
            // ratio is applied ONCE, at the draw, and nowhere else.
            const RB = (_DBG.rebuild = { t0: performance.now() });
            // LIVE BYTES AT EACH STAGE, and nothing at all when nobody is
            // asking: this is the hot path, and a closure and an object per
            // build to hold numbers no one reads is exactly the kind of cost
            // a diagnostic must not have. `window.gc` needs
            // --js-flags=--expose-gc or the reading is garbage, not retention.
            const hm = _DBG.heapProbe ? (() => {
                const HS = (_DBG.heapStages = {});
                return (k, extra) => {
                    if (window.gc) { window.gc(); window.gc(); }
                    HS[k] = Math.round(
                        ((performance.memory || {}).usedJSHeapSize || 0) / 1e6);
                    if (extra !== undefined) HS[k + 'N'] = extra;
                };
            })() : () => {};
            hm('start');
            // 🔴 THE STATION PATH'S CAPTURE, WHERE IT MADE ONE AND WAS THEN
            // DECLINED. Same renderer, same size, same colours, same frame -
            // it is this frame's capture, and capturing again is paying twice
            // for one answer. See heldCapture.
            const reuse = heldCapture;
            heldCapture = null;
            const { prims, ribCap, scale, pos, trace } = reuse || captureFrom(renderer,
                displayWidth, displayHeight, colors);
            // WHERE THE RIBBON RAN, handed straight to the renderer: the
            // capture puts `_traceProbe` back the way it found it, so without
            // this the samples exist for a moment and are dropped. Stored in
            // the pre-rotation space by _storeRibbonTrace, because THIS is the
            // path where the mesh outlives the rotation it was captured at.
            if (trace && renderer._storeRibbonTrace) {
                renderer._storeRibbonTrace(trace);
            }
            hm('afterCapture', prims.length + (ribCap ? ribCap.pieceCount : 0));
            RB.capture = +(performance.now() - RB.t0).toFixed(1);
            if (!prims.length && !(ribCap && ribCap.pieceCount)) return false;
            // 🔴 THE STATION TABLE'S MESH, FROM THESE PRIMS, BEFORE facesOf
            // EATS THEM. facesOf(consume) nulls each prim as it reads it and
            // the array is emptied straight after, so this is the last moment
            // the prims exist. Building it here rather than at the install
            // below is what stops a frame with no fast-path mesh - the one that
            // INSTALLS the table - capturing the same frame a second time.
            if (stationDraw && !stationMeshThisFrame) {
                stationMeshThisFrame = stationMeshFrom(renderer, { prims, pos }, currentModelCenter);
            }
            // ...and how many faces it covers, for makeResident to decide with.
            stationCoverCount = (stationDraw && stationMeshThisFrame)
                ? stationMeshThisFrame.faceCount : -1;
            stationCoverMesh = (stationCoverCount >= 0) ? stationMeshThisFrame : null;
            if (_DBG.stationFloatProbe && stationCoverMesh) {
                _DBG.lastStations = Float32Array.from(stationCoverMesh.stations);
                _DBG.lastPieces = Float32Array.from(stationCoverMesh.pieces);
            }
            const { faces, lines, paletteComplete } = facesOf(prims, prm, true);
            // 🔴 THE REBUILD COUNTER, AND THIS IS THE LINE THAT DEFINES ONE.
            // Not "renderApp ran" and not "the signature changed" - a rebuild
            // is the capture turned into faces and a mesh, which is the work
            // the station path exists to skip. dev.html's rebuild light reads
            // this, and tests/station_* divide by it: __labelsHeld and friends
            // accumulate PER BUILD, so a probe dividing by frames instead
            // reports a multiple of the truth, which one of mine did.
            _DBG.faceBuilds = (_DBG.faceBuilds || 0) + 1;
            hm('afterFaces', faces.length);
            // DROPPED AS SOON AS THE FACES EXIST. The capture's primitive list
            // is the single largest thing this build allocates - 288,611 prims
            // and 541 MB on a 135,780-position assembly - and nothing reads it
            // again. It stayed reachable through the whole of makeResident
            // simply because the binding was still in scope, so its cost was
            // part of the peak rather than part of a stage. Emptying the array
            // releases every prim the faces did not keep a reference to.
            prims.length = 0;
            hm('primsDropped');
            RB.facesOf = +(performance.now() - RB.t0).toFixed(1);
            const prevDeferVis = _deferVisAllocToApply;
            _deferVisAllocToApply = true;
            try {
                makeResident(faces, scale, prm, lines, ribCap);
            } finally {
                _deferVisAllocToApply = prevDeferVis;
            }
            hm('afterMesh');
            // ...and the stage-1 measurement, when a probe asks. Here as well
            // as after a station update, because a structure that never moves
            // never takes that path and would report nothing.
            if (_DBG.edgeTopology && stationCoverMesh) {
                _DBG.edgeTopologyResult = edgeTopology(stationCoverMesh);
            }
            RB.total = +(performance.now() - RB.t0).toFixed(1);
            // the mesh's scale already carries the zoom it was captured at, so
            // the draw multiplies by the RATIO rather than by the zoom itself
            if (resident) {
                const capFr = viewSpanOf(renderer);
                resident.capCentre = [currentModelCenter[0], currentModelCenter[1], currentModelCenter[2]];
                resident.capHalf = { x: capFr.half.x, y: capFr.half.y };
                resident.capW = displayWidth;
                resident.capH = displayHeight;
            }
            // THE DRAWN POSITIONS, in model space. Everything on top of the
            // canvas - the selection halo, the sequence hover, click-picking -
            // reads renderer.screenX/screenY, and the 2D pass fills them at the
            // END of a render that the GPU path no longer runs every frame. So
            // the positions are captured once and re-projected per frame, which
            // is exactly what that tail does.
            // a diagnostic, and the one that matters: zero here means the
            // overlay has nothing to project and will silently go stale
            _DBG.gpuPosCount = pos ? pos.length : 0;
            appPos = modelPositions(pos);
            setAppState(sig, renderer);
            residentPluginKey = pluginNow;
            // ...and what the mesh's TOPOLOGY was, which is what the trajectory
            // fast path above compares against. Recorded here and nowhere else:
            // this is the only place a mesh is actually built.
            appTopoSig = topoSig;
            // CAN THIS MESH BE REPAINTED AT ALL? Only if every face knows which
            // slot of `colors` it took. A prim whose colour did NOT come from
            // the palette - an ss-mode colour, or any per-residue override,
            // which is what a SELECTION is - reports ciPalette false and
            // carries a baked colour instead. Recolouring such a mesh changes
            // nothing, which is exactly how selecting a residue stopped
            // showing: the ribbon kept the colour it was captured with. Where
            // the palette is incomplete a colour change rebuilds instead.
            // 🔴 AND THE STATION TABLE IS REBUILT WITH THE MESH. Without this
            // the path can only ever be installed by hand: a rebuild marks the
            // table stale and nothing puts it back, so the first frame that
            // needs one falls back for good. Costs a second capture, on the
            // path that was already the slow one - and there are none of those
            // in a trajectory once the topology holds.
            if (stationDraw && stationFillRows) {
                // ...from the mesh this frame already built where there is one.
                // It came from the same prims the rebuild above just used - the
                // capture is shared through heldCapture - so it describes this
                // frame's faces, which is exactly what the table has to
                // describe. Only a frame that never tried the fast path
                // captures here.
                const sm = stationMeshThisFrame
                    || stationMeshNow(renderer, displayWidth, displayHeight, colors);
                if (sm) installStations(sm, stationFillRows);
                // 🔴 AND THE RIBBON'S SHARE OF THE DEPTH RANGE IS RETAKEN FROM
                // THE TABLE, because that is where every LATER frame takes it
                // from. The build had it from the faces' own corners and a
                // station update has it from the table; the two agree to the
                // eighth digit, which sounds like nothing until you remember
                // it feeds uZRange and uZRange maps every vertex's depth. Two
                // coincident surfaces - the two sides of a zero-thickness
                // Richardson slab - then resolve differently, and the reader
                // sees the other side of the slab on the frames that did not
                // rebuild. Measured at 8 frames in 20 with every other byte on
                // the card identical: tests/outline_sync.py.
                //
                // 🔴 IT HAS TO BE HERE AND NOT IN makeResident. installStations
                // runs after it, so `residentStations` there is still the
                // PREVIOUS mesh's table and the correction silently used the
                // wrong face count - which is the version of this that changed
                // nothing at all.
                if (sm && resident && residentStations && residentStations.count > 0
                    && resident.centroids
                    && resident.centroids.length >= residentStations.count * 3) {
                    const sr = stationBoundsInto(sm, resident.centroids,
                        residentStations.count);
                    if (sr > 0) {
                        const radius = Math.max(sr, resident.tailRad || 0);
                        resident.zMin = -radius;
                        resident.zMax = radius;
                        resident.rad = radius;
                        invalidateShadeRange(false);
                    }
                }
            }
            appPalComplete = paletteComplete !== false;
            appPalSig = palSigOf(renderer, colors);
            // ...reported, because it decides whether a colour change is an
            // upload or a rebuild, and one baked face out of a hundred
            // thousand is the difference. tests/gpu_recolour.py reads it.
            if (typeof window !== 'undefined') {
                _DBG.palComplete = appPalComplete;
                // ...and the signature itself, so a probe can say WHICH term
                // moved rather than that something did. Same trick __topoMoved
                // plays for the topology key.
                _DBG.lastSig = sig;
            }
        } else {
            // Ensure current owner's palette source, residue map, params, and size are always active on same-sig or station hits.
            syncActiveOwnerBindings(renderer, fastSnap, displayWidth, displayHeight, prmGetter, sig);
            syncedOwner = true;
            // A COLOUR CHANGE IS AN UPLOAD, not a rebuild - three texels per
            // segment against a mesh that never moves.
            const key = fastSnap ? fastSnap.colourKey : colourKeyOf(colors);
            const wantPalSig = fastSnap ? fastSnap.palSig : palSigOf(renderer, colors);
            if (key !== appColourKey || wantPalSig !== appPalSig) {
                appColors = colors;
                appColourKey = key;
                if (appPalComplete) {
                    recolour();
                    appPalSig = wantPalSig;
                } else {
                    setAppState(null);
                    appPalSig = '';
                    return renderApp(renderer, ctx, displayWidth, displayHeight, colors, compose);
                }
            } else if (colors !== appColors) {
                appColors = colors;
            }
        }
        if (!resident) return false;
        if (!syncedOwner) {
            syncActiveOwnerBindings(renderer, fastSnap, displayWidth, displayHeight, prmGetter, sig);
        }
        if (!fastSnap) {
            recordGpuSnap(renderer, w, h, colors, sigBody, sig, appPalSig, appColourKey, currentModelCenter);
        }
        const fr = viewSpanOf(renderer, !stationDraw);
        const capC = resident.capCentre || currentModelCenter;
        const ignoreCapCanvas = (typeof window !== 'undefined' && _DBG.ignoreCapCanvas);
        const capCanvasW = ignoreCapCanvas ? displayWidth : (resident.capW || displayWidth);
        const capCanvasH = ignoreCapCanvas ? displayHeight : (resident.capH || displayHeight);
        _viewShiftScratch[0] = capC[0] - fr.centre[0];
        _viewShiftScratch[1] = capC[1] - fr.centre[1];
        _viewShiftScratch[2] = capC[2] - fr.centre[2];
        setViewTransform(spanFit(displayWidth, displayHeight, fr.half)
            / spanFit(capCanvasW, capCanvasH, resident.capHalf || fr.half),
            _viewShiftScratch);
        // ...and tell the renderer what the picture is actually drawn at. A pan
        // converts its drag from pixels to Angstrom with this, and on a GPU
        // frame the 2D block that normally sets it never runs - so without this
        // a pan after an Orient moves by the wrong amount. The tube GPU path
        // sets it for the same reason (core/mol.js).
        renderer._viewScale = drawScale() / pixelRatio;
        // THE CARTOON'S OWN OCCLUSION, when it is asked for. GPU only, and off
        // OFF UNTIL ASKED FOR, renderer.cartoonAO === true. It works and it is
        // calibrated (see CARTOON_AO_DENSITY), but it is a look being invented
        // rather than a pass being ported: the 2D cartoon has no occlusion, so
        // with it on by default the GPU switch would change the drawing.
        //
        // Its two constants are not the tube's. Density is the areal weight of
        // the kernel and a ribbon covers far more Angstrom per drawn thing than
        // a tube does; the self-bias is what stops a surface shading itself, so
        // for a slab it is about half the thickness rather than a tube radius -
        // with a floor, because the ribbon preset's thickness is 0.
        const rawWantAO = renderer.cartoonAO === true
            && renderer.shadowEnabled !== false
            // ...and never in a composed frame: see the tube's copy of this
            && !(compose && compose.z);
        const coarseAO = rawWantAO && isMotionCoarse(renderer, ctx, compose);
        const wantAO = rawWantAO && !coarseAO;
        if (coarseAO) {
            aoSkipsMotion++;
            renderer._needsAOSettle = true;
            if (typeof renderer._scheduleAOSettle === 'function') renderer._scheduleAOSettle();
        } else if (wantAO) {
            aoPasses++;
            renderer._needsAOSettle = false;
        }
        let aoOpts = null;
        if (wantAO) {
            aoOpts = _aoOptsScratch;
            aoOpts.scale = drawScale();
            aoOpts.strength = typeof renderer.shadowStrength === 'number' ? renderer.shadowStrength : 0.5;
            aoOpts.intensity = typeof renderer.shadowIntensity === 'number' ? renderer.shadowIntensity : 0.95;
            aoOpts.density = typeof renderer.cartoonAODensity === 'number' ? renderer.cartoonAODensity : CARTOON_AO_DENSITY;
            aoOpts.selfBias = typeof renderer.cartoonAOSelfBias === 'number'
                ? renderer.cartoonAOSelfBias
                : Math.max(0.8, (renderer.cartoonThickness || 0) * 0.5 + 0.5);
            aoOpts.amount = typeof renderer.cartoonAOAmount === 'number' ? renderer.cartoonAOAmount : CARTOON_AO_AMOUNT;
        }
        // GHOSTED RESIDUES, WRITTEN INTO THE TEXTURE THE MESH IS ALREADY
        // TESTED AGAINST. Here rather than where the opacity is SET, because
        // the texture belongs to the mesh: ensureVisTexture fills it solid
        // whenever the structure's size changes, so a fade set before a
        // rebuild would be quietly undone. Applying it on the frame, against a
        // stamp, costs one comparison when nothing has moved.
        applyResidueOpacity(renderer);
        prm.renderer = renderer;
        const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
        const layersActive = !!(layers && typeof layers.hasActiveLayers === 'function' && layers.hasActiveLayers(renderer));
        const voVisible = !(targetInfo.mode === 'viewport-overlay' && !targetInfo.visible);
        if (voVisible) {
            const frCur = viewSpanOf(renderer, !stationDraw);
            setClipPlanes(renderer._viewSpaceClipPlanes ? renderer._viewSpaceClipPlanes(frCur.centre, currentRot()) : null);
            layerTargetFbo = layersActive ? layers.beginSceneTarget(activeW, activeH, renderer, compose, clipPlanesMeta) : null;
            if (layersActive) {
                _layerZPadLayers = layers; _layerZPadRenderer = renderer; _layerZPadCentre = frCur.centre;
                prm.layerZPad = _layerZPadFn;
            } else {
                prm.layerZPad = null;
            }
            try {
                drawResident(appCv, prm, aoOpts);
                if (layersActive && !(compose && compose.deferPresent)) {
                    layers.compositeAndPresent(renderer, _fillLayerPassInput(
                        layerTargetFbo, activeW, activeH, activeVX, activeVY,
                        displayWidth, displayHeight, currentRot(), drawScale(), frCur.centre,
                        isPersp(), focalLength(), activeZRange, clearAlpha, PAPER,
                        clipNear, clipFar, clipFade, clipPlanesMeta
                    ));
                }
            } finally {
                layerTargetFbo = null;
                prm.layerZPad = null;
                _layerZPadLayers = null; _layerZPadRenderer = null; _layerZPadCentre = null;
                _layerPassInput.rot = null; _layerPassInput.centre = null; _layerPassInput.zRange = null; _layerPassInput.clipPlanes = null;
            }
        }
        if (!compose) renderer._pickPending = null;
        renderer._appPickPending = voVisible ? captureAppProjection(renderer, displayWidth, displayHeight) : null;
        // ...and onto the canvas the app owns, under whatever transform it is
        // holding, which is why this saves and restores it - or, presenting
        // directly, the layer is placed under that canvas and nothing is copied.
        finishRenderTarget(renderer, ctx, compose, targetInfo);
        if (renderer && rendererFailCount.has(renderer)) rendererFailCount.delete(renderer);
        return true;
    } catch (err) {
        // A FAILURE HERE FALLS BACK, it does not break the viewer. The 2D path
        // is still complete and still correct; the GPU is an accelerator.
        if (window.console) window.console.warn('cartoon GPU path unavailable:', err);
        _DBG.gpuLastError = String((err && err.message) || err);
        const contextLost = !gl || (typeof gl.isContextLost === 'function' && gl.isContextLost());
        if (contextLost) {
            releaseViewportOverlay();
            releaseDirect();
            setAppState(null);
            clearResident();
            clearGL();
            if (appCv && appCv.parentNode) appCv.parentNode.removeChild(appCv);
            appCv = null;
        } else {
            if (renderer) rendererFailCount.set(renderer, (rendererFailCount.get(renderer) || 0) + 1);
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.disable(gl.SCISSOR_TEST);
            } catch (_) {}
            activeClip = false;
            layerTargetFbo = null;
        }
        return false;
    }
}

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
function setKeyOf(set) {
    if (!set) return 'all';
    let d = visDigests.get(set);
    if (d === undefined) {
        let a = set.size >>> 0;
        let b = 2166136261 >>> 0;
        for (const i of set) {
            a = (a + Math.imul(i | 0, 2654435761)) >>> 0;
            b = (b ^ (i | 0)) >>> 0;
        }
        d = 'v' + set.size + ':' + a.toString(36) + ':' + b.toString(36);
        visDigests.set(set, d);
    }
    return d;
}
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
function colourKeyOf(colors, renderer) {
    if (!colors || !colors.length) return 'nocol';
    const ends = (renderer && typeof renderer._tubeEndpointColors === 'function')
        ? renderer._tubeEndpointColors(colors) : null;
    const digestKey = ends || colors;
    let d = colourDigests.get(digestKey);
    if (d === undefined) {
        const halves = ends ? null : (colors.halves || null);
        let a = colors.length >>> 0;
        const mixC = (c) => {
            if (!c) { a = (a * 31 + 7) >>> 0; return; }
            a = (Math.imul(a, 16777619) ^ (((c.r | 0) << 16) | ((c.g | 0) << 8) | (c.b | 0))) >>> 0;
        };
        for (let i = 0; i < colors.length; i++) {
            const c = colors[i];
            mixC(c);
            if (ends) {
                mixC(ends.near[i]);
                mixC(ends.far[i]);
            } else if (halves && halves[i]) {
                mixC(halves[i].a);
                mixC(halves[i].b);
            }
        }
        d = 'c' + colors.length + ':' + a.toString(36);
        colourDigests.set(digestKey, d);
    }
    return d;
}
let tubeShadowTick = 0;
// the key of the last tube whose plugins emitted triangles - see renderTubeApp
let tubeTriKey = null;
function tubeKeyOf(renderer, S) {
    if (S.renderShadows) return 'shaded:' + (++tubeShadowTick);
    return sharedGeometryKey(renderer).concat([
        // COLOUR IS GEOMETRY HERE, unlike the cartoon: an instance carries its
        // own colour, so a recolour is a rebuilt buffer either way and there is
        // no palette texture to repaint instead. By CONTENT (see colourKeyOf),
        // so coming back to a picture already built is an upload, not a build.
        colourKeyOf(S.colors, renderer),
        // how many of the ordered segments are actually drawn
        S.count,
        // ...and whether this tube draws the plugins: alone it does, as one
        // painter of a composed frame it does not - the cartoon half has them
        S.compose ? 'composed' : '',
    ]).join('|');
}

/* A TUBE IS A VALUE TOO.
 *
 * The cartoon mesh learned this the hard way - a restore that put back the
 * buffers and forgot the visibility texture drew half a structure - and the
 * tube kept the same shape of state loose: an instance buffer, a count, a
 * centre and a density, four module variables set by one function and read by
 * another. There is less of it and it costs less to rebuild, so this is not
 * about speed; it is that "everything a build decides" should be one thing
 * that one function installs, in both paths, so neither can grow a second
 * writer.
 *
 * The scratch array is REUSED between builds, so a captured value has to own a
 * copy - which is also what makes the spare slot honest.
 */
function tubeCacheKeyOf(renderer, sig) {
    return (renderer ? objIdOf(renderer) : '0') + '|' + sig;
}

function captureTube(sig) {
    if (!tubeLive || !sig) return null;
    const ck = tubeCacheKeyOf(tubeOwner, sig);
    return Object.assign({}, tubeLive, {
        sig,
        cacheKey: ck,
        owner: tubeOwner,
        glTubeBuf: isLiveGL(bufTube) ? bufTube : null,
    });
}

function evictTubeCache(protectedKey) {
    if (meshCacheMaxEntries <= 0 || meshCacheMaxBytes <= 0) {
        const entries = Array.from(tubeCache.values());
        const sp = spareTube;
        spareTube = null;
        tubeCacheClear();
        for (const entry of entries) freeTubeGL(entry);
        if (sp) freeTubeGL(sp);
        return;
    }
    if (tubeCache.size <= meshCacheMaxEntries && tubeCacheBytesTotal <= meshCacheMaxBytes) return;
    const capEntries = effectiveMeshCacheMaxEntries();
    if (tubeCache.size <= capEntries && tubeCacheBytesTotal <= meshCacheMaxBytes) return;
    let liveOwners = null;
    const dropEntry = (k, e) => {
        tubeCacheDelete(k);
        if (spareTube === e) spareTube = null;
        freeTubeGL(e);
    };
    for (const [k, e] of tubeCache.entries()) {
        if (tubeCache.size <= capEntries && tubeCacheBytesTotal <= meshCacheMaxBytes) break;
        if (k === protectedKey) continue;
        if (!liveOwners) liveOwners = collectLiveOwners();
        const owner = e && e.owner;
        if (!(owner && liveOwners.has(owner) && owner._lastTubeCacheKey === k)) dropEntry(k, e);
    }
    for (const [k, e] of tubeCache.entries()) {
        if (tubeCache.size <= capEntries && tubeCacheBytesTotal <= meshCacheMaxBytes) break;
        if (k === protectedKey) continue;
        dropEntry(k, e);
    }
}

function activateTube(m, skipUnsharedRelease) {
    activeTubeEntry = null;
    activeCacheEntry = null;
    if (!m || !gl) return false;
    const reuseBuf = isLiveGL(m.glTubeBuf);
    if (reuseBuf) {
        if (!skipUnsharedRelease && bufTube && bufTube !== m.glTubeBuf && !isCachedTubeHandle('glTubeBuf', bufTube)) {
            dropGLBuf(bufTube);
        }
        bufTube = m.glTubeBuf;
    } else if (m.data) {
        if (!bufTube || isCachedTubeHandle('glTubeBuf', bufTube)) {
            bufTube = trackGL(gl.createBuffer());
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, bufTube);
        gl.bufferData(gl.ARRAY_BUFFER, m.data, gl.STATIC_DRAW);
        if (m._inTubeCache) {
            decRef(cachedTubeRefs.glTubeBuf, m.glTubeBuf);
            incRef(cachedTubeRefs.glTubeBuf, bufTube);
        }
        m.glTubeBuf = bufTube;
    } else {
        return false;
    }
    tubeLive = m;
    tubeCount = m.count;
    tubeCentre = m.centre;
    tubeRange = m.range;
    tubeDensity = m.density;
    return m.count > 0;
}

function keepTube(sig, protectedKey) {
    if (meshCacheMaxEntries <= 0 || meshCacheMaxBytes <= 0) {
        spareTube = null;
        return;
    }
    if (activeTubeEntry && activeTubeEntry.sig === sig && activeTubeEntry._inTubeCache
        && activeTubeEntry === tubeLive && activeTubeEntry.glTubeBuf === bufTube) {
        spareTube = activeTubeEntry;
        if (typeof window !== 'undefined') {
            _DBG.spareTube = activeTubeEntry._spareMeta
                || (activeTubeEntry._spareMeta = { sig: activeTubeEntry.sig, bytes: activeTubeEntry.bytes });
        }
        return;
    }
    const m = captureTube(sig);
    if (!m || m.bytes > meshCacheMaxBytes) {
        spareTube = null;
        return;
    }
    const ck = m.cacheKey;
    if (tubeCache.has(ck)) {
        const prev = tubeCache.get(ck);
        if (prev !== m) freeTubeGL(prev);
        tubeCacheDelete(ck);
    }
    spareTube = m;
    tubeCacheSet(ck, m);
    evictTubeCache(protectedKey);
    if (typeof window !== 'undefined') {
        _DBG.spareTube = spareTube
            ? (spareTube._spareMeta || (spareTube._spareMeta = { sig: spareTube.sig, bytes: spareTube.bytes }))
            : null;
    }
}

function restoreTube(sig, renderer) {
    const ck = tubeCacheKeyOf(renderer, sig);
    let m = (spareTube && spareTube.cacheKey === ck) ? spareTube : null;
    if (!m && tubeCache.has(ck)) m = tubeCache.get(ck);
    if (!m) return false;
    const capEntries = effectiveMeshCacheMaxEntries();
    const canKeepInPlace = !!(tubeCache.has(ck) && tubeCache.size < capEntries
        && tubeCacheBytesTotal <= meshCacheMaxBytes);
    if (canKeepInPlace) {
        const outReady = !!(activeTubeEntry && activeTubeEntry._inTubeCache
            && activeTubeEntry === tubeLive && activeTubeEntry.glTubeBuf === bufTube);
        if (!outReady && tubeSig) keepTube(tubeSig, ck);
        spareTube = m;
        const ok = activateTube(m, outReady);
        activeTubeEntry = (ok && m._inTubeCache) ? m : null;
        if (!ok) spareTube = null;
        return ok;
    }
    if (tubeCache.has(ck)) tubeCacheDelete(ck);
    keepTube(tubeSig, ck);
    const ok = activateTube(m, false);
    activeTubeEntry = null;
    spareTube = ok ? m : null;
    return ok;
}

// ...the two before the residues are the ends' ball colours, and the two after
// them are the POSITIONS the segment runs between - carried so the tube can be
// ghosted the way the cartoon is. See uVis in VSTUBE.
const TUBE_FLOATS = 18;
function buildTube(renderer, S, plug) {
    if (!gl) return false;
    const co = renderer.coords || [];
    const n = co.length;
    const order = S.order || [];
    const cnt = Math.min(S.count === undefined ? order.length : S.count, order.length);
    if (!cnt || !n) { tubeCount = 0; tubeLive = null; return false; }
    // the centre the app subtracts before rotating, so this is the same model
    // space the cartoon mesh lives in
    let cx = 0; let cy = 0; let cz = 0;
    for (let i = 0; i < n; i++) { cx += co[i].x; cy += co[i].y; cz += co[i].z; }
    cx /= n; cy /= n; cz /= n;
    const lw = renderer.lineWidth || 3.0;
    // HOW MANY DRAWN SEGMENTS TOUCH EACH POSITION. An end shared with the next
    // segment is not an end of anything - the chain runs straight through it -
    // and a round outline cap there draws a rim between every pair of residues,
    // which is what makes a backbone read as a string of sausages rather than a
    // tube. The 2D pass has the same rule (shouldRoundEndpoint): the outline is
    // butt-capped along the chain and rounded only where the chain stops.
    // A COUNTER PER POSITION, in a typed array kept between rebuilds rather
    // than a fresh Map. The Map was 2n insertions of boxed integer keys and
    // measured 5.4 ms on 4UG0 against 0.3 for this; the array is cleared by
    // rewriting only the entries this pass touches, so clearing is free too.
    if (!tubeTouch || tubeTouch.length < n) tubeTouch = new Int32Array(n);
    const touch = tubeTouch;
    if (!tubeClaim || tubeClaim.length < n) tubeClaim = new Int32Array(n);
    const claim = tubeClaim;
    const jointCaps = renderer.cartoonJointCaps !== false;
    for (let k = 0; k < cnt; k++) {
        const sg2 = S.segments[order[k]];
        if (!sg2 || sg2.idx1 === undefined) continue;
        touch[sg2.idx1] = 0; touch[sg2.idx2] = 0;
        claim[sg2.idx1] = 0; claim[sg2.idx2] = 0;
    }
    for (let k = 0; k < cnt; k++) {
        const sg2 = S.segments[order[k]];
        // contacts are annotation laid ACROSS the chain, not links in it: they
        // must not turn a real chain terminus into an interior joint, and they
        // keep their own round ends
        if (!sg2 || sg2.idx1 === undefined || sg2.type === 'C') continue;
        touch[sg2.idx1]++;
        touch[sg2.idx2]++;
    }
    // WHICH SEGMENT OWNS EACH JOINT'S BALL: the one that STARTS there.
    //
    // The 2D pass paints along the chain and the LATER segment's cap covers
    // the earlier one, so what shows at a joint is the OUTGOING segment's ball.
    // Claiming on first come gave it to the incoming one instead - the same
    // picture with the two colours the other way round, which is what did not
    // match. Claimed here rather than in the emit below because the incoming
    // segment reaches the position first there and would take it.
    //
    // claim holds the owner's slot as k + 1, so 0 still means unclaimed.
    for (let k = 0; k < cnt; k++) {
        const sg2 = S.segments[order[k]];
        if (!sg2 || sg2.idx1 === undefined || sg2.type === 'C') continue;
        if (touch[sg2.idx1] > 1 && claim[sg2.idx1] === 0) claim[sg2.idx1] = k + 1;
    }
    // ...and a joint where NOTHING starts - two chains meeting head to head -
    // still needs an owner, or both sides give up the ball and the tie is back.
    for (let k = 0; k < cnt; k++) {
        const sg2 = S.segments[order[k]];
        if (!sg2 || sg2.idx1 === undefined || sg2.type === 'C') continue;
        if (touch[sg2.idx2] > 1 && claim[sg2.idx2] === 0) claim[sg2.idx2] = k + 1;
    }
    // EACH SEGMENT'S FINAL COLOUR AND WHERE ITS INSTANCE LANDED, so a joint can
    // be given one colour after the fact. Both are per k, and the emit skips
    // some segments, so the slot is not the loop index.
    const colOf = new Float64Array(cnt);
    const colBOf = new Float64Array(cnt);
    const slotOf = new Int32Array(cnt).fill(-1);
    const ends = (renderer && typeof renderer._tubeEndpointColors === 'function')
        ? renderer._tubeEndpointColors(S.colors) : null;
    const halves = ends ? null : (S.colors && S.colors.halves) || null;
    // REUSED. At 30,000 segments this is a 1.5 MB allocation, and it was being
    // made every frame to hold bytes that had not changed.
    const nPlug = plug ? plug.lines.length + plug.dots.length : 0;
    const need = (cnt + nPlug) * TUBE_FLOATS;
    if (!tubeData || tubeData.length < need) tubeData = new Float32Array(need);
    const data = tubeData;
    let o = 0;
    let count = 0;
    let rad = 0;
    for (let k = 0; k < cnt; k++) {
        const idx = order[k];
        const sg = S.segments[idx];
        if (!sg) continue;
        const i1 = sg.idx1;
        const i2 = sg.idx2;
        if (i1 === undefined || i2 === undefined || i1 >= n || i2 >= n) continue;
        const base = S.colors && S.colors[idx];
        if (!base) continue;
        const hv = halves && halves[idx];
        const baseA = (ends && ends.near[idx]) || (hv && hv.a) || base;
        const baseB = (ends && ends.far[idx]) || (hv && hv.b) || baseA;
        // THE LOOP'S OWN COLOUR, arrived at the same way: a contact stays bright
        // and flat, everything else is tinted toward white by the occlusion it
        // sits under and then multiplied down by it.
        let rA = baseA.r / 255;
        let gA = baseA.g / 255;
        let bA = baseA.b / 255;
        let rB = baseB.r / 255;
        let gB = baseB.g / 255;
        let bB = baseB.b / 255;
        if (sg.type !== 'C' && S.renderShadows) {
            const tf = (0.50 * S.tints[idx]) / 3;
            const sf = 0.20 + 0.80 * S.shadows[idx];
            rA = (rA + (1 - rA) * tf) * sf;
            gA = (gA + (1 - gA) * tf) * sf;
            bA = (bA + (1 - bA) * tf) * sf;
            rB = (rB + (1 - rB) * tf) * sf;
            gB = (gB + (1 - gB) * tf) * sf;
            bB = (bB + (1 - bB) * tf) * sf;
        }
        const wm = renderer._calculateSegmentWidthMultiplier
            ? renderer._calculateSegmentWidthMultiplier(S.segData && S.segData[idx], sg) : 1;
        const a = co[i1];
        const c2 = co[i2];
        data[o++] = a.x - cx; data[o++] = a.y - cy; data[o++] = a.z - cz;
        data[o++] = c2.x - cx; data[o++] = c2.y - cy; data[o++] = c2.z - cz;
        data[o++] = Math.max(0.02, lw * wm * 0.5);      // radius, Angstrom
        data[o++] = rA * 255; data[o++] = gA * 255; data[o++] = bA * 255;
        // a free end gets a cap. Written out rather than through a closure
        // built per segment, which is what it was.
        // WHO CARRIES THE CAP AT A JOINT.
        //
        // The 2D pass lays a filled outline disc at every interior joint - for
        // whichever segment is drawn FIRST there - and the neighbours' fills
        // cover all but the outside of the elbow. That rim around every bend is
        // the biggest single difference between the two outlines: 490 of 1TIM's
        // 984 segment ends, 17,353 of 4UG0's 34,896.
        //
        // Letting BOTH segments round at a joint does not reproduce it - they
        // fight, and print the arc across the joint that the butt cut exists to
        // stop (measured: six times the interior marks). Only ONE may carry it.
        //
        // Which one does not matter, and that is what makes this portable. The
        // two share the position, so they would draw the SAME disc - same
        // centre, same radius, same depth - where the 2D pass has to pick the
        // back-most because it paints in order. So the owner is simply the
        // first segment to reach the position here: deterministic, independent
        // of the view, and therefore no reason to rebuild when the model turns.
        //
        // 2 marks a joint cap, 1 a free end. They differ in depth - see uCapZ.
        // ...AND THE CLAIM IS MADE WHETHER OR NOT THE OUTLINE WANTS IT. The
        // owner's round FILL is what closes the elbow now that the other side
        // is cut square there, so a joint always needs an owner; 3 is that
        // owner with no outline arc, which is what cartoonJointCaps = false
        // asks for. Gating the claim itself on the flag left both sides butt-
        // cut and opened a notch at every bend.
        const isC = sg.type === 'C';
        const jointOwn = jointCaps ? 2 : 3;
        let cA = 0, cB = 0;
        if (isC || touch[i1] <= 1) cA = 1;
        else if (claim[i1] === k + 1) cA = jointOwn;
        if (isC || touch[i2] <= 1) cB = 1;
        else if (claim[i2] === k + 1) cB = jointOwn;
        data[o++] = cA;
        data[o++] = cB;
        data[o++] = isC ? 1 : 0;                        // annotation: no shading
        // THE BALL COLOUR AT EACH END, its own for now. A joint's two segments
        // are patched to share the owner's below, once every segment's colour
        // has been worked out - the owner may be a segment this loop has not
        // reached yet, and its colour is not simply its palette entry: the
        // occlusion tint above is per segment.
        const packedA = (Math.round(rA * 255) * 65536) + (Math.round(gA * 255) * 256)
            + Math.round(bA * 255);
        const packedB = (Math.round(rB * 255) * 65536) + (Math.round(gB * 255) * 256)
            + Math.round(bB * 255);
        colOf[k] = packedA;
        colBOf[k] = packedB;
        slotOf[k] = count;
        data[o++] = packedA;
        data[o++] = packedB;
        // WHICH TWO RESIDUES THIS SEGMENT RUNS BETWEEN. Both, not one: a
        // segment spanning a ghosted residue and a solid one is half of each,
        // and taking a single end would snap it to whichever end was written.
        data[o++] = i1;
        data[o++] = i2;
        data[o++] = packedB;
        count++;
        const dax = a.x - cx; const day = a.y - cy; const daz = a.z - cz;
        const da = dax * dax + day * day + daz * daz;
        if (da > rad) rad = da;
        const dbx = c2.x - cx; const dby = c2.y - cy; const dbz = c2.z - cz;
        const db = dbx * dbx + dby * dby + dbz * dbz;
        if (db > rad) rad = db;
    }
    // ...AND NOW GIVE EACH JOINT ONE COLOUR. Both segments meeting at an atom
    // paint the ball there in the owner's colour, so the depth buffer's choice
    // between their two surfaces stops being visible: there is no colour
    // boundary inside the lens for it to place. See the fragment shader.
    for (let k = 0; k < cnt; k++) {
        const slot = slotOf[k];
        if (slot < 0) continue;
        const sg2 = S.segments[order[k]];
        if (!sg2 || sg2.type === 'C') continue;
        const at = slot * TUBE_FLOATS;
        const ownA = claim[sg2.idx1] - 1;
        const ownB = claim[sg2.idx2] - 1;
        if (ownA >= 0 && slotOf[ownA] >= 0) {
            data[at + 13] = colOf[ownA];
            const ownSgA = S.segments[order[ownA]];
            if (ownSgA && ownSgA.idx1 !== sg2.idx1) data[at + 13] = colBOf[ownA];
        }
        if (ownB >= 0 && slotOf[ownB] >= 0) {
            data[at + 14] = colOf[ownB];
            const ownSgB = S.segments[order[ownB]];
            if (ownSgB && ownSgB.idx1 !== sg2.idx2) data[at + 14] = colBOf[ownB];
        }
    }
    // A PLUGIN'S LINES AND BALLS ARE CAPSULES TOO (parts/plugins.js
    // collectModel): model-space endpoints - a ball's two coincide - a radius
    // in Angstrom and a colour, which is every byte an instance holds. Free
    // round ends; residue -1, owned by no residue; and 1 in the annotation
    // slot, flat and unshaded like a contact - or 2 where the plugin asked for
    // no ink, which VSTUBE reads as "no rim".
    // THEIR REACH DOES NOT JOIN THE DEPTH RANGE, unlike the cartoon's
    // (buildMeshPart). The tube writes gl_FragDepth CLAMPED into the range, so
    // a piece beyond the structure's depth sorts to the front or the back of
    // it - which is the right order against the structure - and is never cut
    // off; stretching the range would only spend the structure's own depth
    // precision. Measured: a cube 2.9x the structure's radius draws the same
    // with and without the fold.
    if (plug) {
        const put = (pa, pb, rr, cc, ink) => {
            data[o++] = pa[0] - cx; data[o++] = pa[1] - cy; data[o++] = pa[2] - cz;
            data[o++] = pb[0] - cx; data[o++] = pb[1] - cy; data[o++] = pb[2] - cz;
            data[o++] = Math.max(0.02, rr);
            data[o++] = cc.r; data[o++] = cc.g; data[o++] = cc.b;
            data[o++] = 1; data[o++] = 1;
            data[o++] = ink ? 1 : 2;
            const packed = (cc.r * 65536) + (cc.g * 256) + cc.b;
            data[o++] = packed; data[o++] = packed;
            data[o++] = -1; data[o++] = -1;
            data[o++] = packed;
            count++;
        };
        for (const ln of plug.lines) put(ln.a, ln.b, ln.rad, ln.c, ln.ink);
        for (const dt of plug.dots) put(dt.p, dt.p, dt.rad, dt.c, dt.ink);
    }
    rad = Math.sqrt(rad) + 2;    // room for the capsule's own bulge
    // HOW MANY SEGMENTS PER SQUARE ANGSTROM the occlusion pass should assume.
    // Each of its taps stands for a patch of the sampling disc, and what the
    // CPU sums over that patch is SEGMENTS - so the two only agree if the pass
    // is told the areal density.
    //
    // MEASURED, THIS WAS THE THING MAKING STRUCTURES DISAGREE. It used to be
    // count / (pi * rad^2) with rad the distance to the FARTHEST atom - an
    // extreme, so one long loop set it for the whole structure and the density,
    // which goes as 1/r^2, collapsed for the bulk nowhere near it. On Q5VSL9
    // the farthest CA is 77.9 A out against an RMS radius of 35.7.
    //
    // Replacing the extreme with the RMS radius fixes that much, and measuring
    // what the shader actually NEEDS says to go further. Sweeping the gain
    // against the 2D pass on six structures from 75 to 311,880 segments, the
    // product the shader consumes - density x gain - comes out essentially
    // constant, while the measured density does not:
    //
    //     1UBQ      75 seg   required product 0.173
    //     3CHY     127                        0.160
    //     1TIM     492                        0.181
    //     Q5VSL9   836                        0.187
    //     4UG0  17,448                        0.127
    //     3J3Q 311,880                        0.162
    //
    // 1.5x across the set, against 4.3x for the RMS density and 5.3x for the
    // old one. So the measurement was contributing the variance rather than
    // removing it, and the honest value is a constant. The occlusion estimate
    // already responds to crowding on its own - a tap in a crowded structure
    // hits something nearer - which is presumably why scaling it by crowding
    // a second time overshot.
    //
    // tubeAOGain still multiplies this, so it stays the knob it was.
    // HOW MANY TIMES THE INSTANCE DATA HAS BEEN BUILT, for the probes: a
    // restore that quietly rebuilt would otherwise look identical.
    if (typeof window !== 'undefined') {
        _DBG.tubeBuilds = (_DBG.tubeBuilds || 0) + 1;
    }
    // ...and everything this build decided goes in as ONE value. `data` is the
    // scratch array and is written over by the next build, so the value takes
    // a copy of exactly the bytes it uses.
    const bytes = data.slice(0, o);
    if (!bufTube || isCachedTubeHandle('glTubeBuf', bufTube)) {
        bufTube = trackGL(gl.createBuffer());
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, bufTube);
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
    const cpuKeep = (bytes.byteLength <= MESH_KEEP_MAX_BYTES) ? bytes : null;
    return activateTube({
        data: cpuKeep, count, centre: [cx, cy, cz],
        range: [-rad, rad],
        density: TUBE_AO_DENSITY, bytes: bytes.byteLength,
        glTubeBuf: bufTube,
        owner: renderer,
    });
}

/* Two passes, outline then fill, exactly the order the 2D pass strokes them in
 * per segment - only here the depth buffer does the sorting, so all the
 * outlines can go down first and every tube is still outlined against whatever
 * is behind it. The outline is pushed away from the eye so a segment's own fill
 * wins where the two coincide.
 */
function drawTube(cv, renderer, prm) {
    if (!gl || !tubeCount) return false;
    timerOn = (typeof window !== 'undefined' && _DBG.gpuTimers === true);
    // DEVICE PIXELS PER DISPLAY PIXEL, measured against the display size THIS
    // frame is for. renderer.displayWidth is the screen's, and an export is a
    // different size entirely: read from it, a 300 dpi export scaled the tube
    // by the ratio between the two and drew the structure three times too
    // large. The caller passes the size it is drawing at.
    const dw = (prm && prm.displayWidth > 0 ? prm.displayWidth : 0)
        || renderer.displayWidth || activeW;
    const ratio = dw > 0 ? activeW / dw : 1;
    ensureTubeProg();
    gl.useProgram(progTube);
    const ulT = getPTubeULocs(progTube);
    const outW = (renderer.outlineMode !== 'none')
        ? Math.max(0, prm.outlineWidthPx || 0) : 0;
    const dstFbo = layerTargetFbo || null;
    const dstVX = dstFbo ? 0 : activeVX;
    const dstVY = dstFbo ? 0 : activeVY;
    const dstToScreen = !dstFbo;
    const rawWantAO = renderer.shadowEnabled !== false;
    const coarseAO = rawWantAO && !!(prm && prm.motionCoarse);
    const wantAO = rawWantAO && !coarseAO && ensureOcc(activeW, activeH);
    if (!wantAO) {
        if (dstFbo) gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
        setActiveViewport(dstVX, dstVY, activeW, activeH, dstToScreen);
        gl.uniform2f(ulT.uViewportOrg, dstVX, dstVY);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        if (!composeKeepFrame) {
            clearToPaper();
            gl.clearDepth(1.0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        }
    }
    const stride = TUBE_FLOATS * 4;
    const tubeVao = getOrCreateVAO(progTube, bufTube, () => {
        const bind = (name, size, off) => {
            const l = aLoc(progTube, name);
            if (l < 0) return;
            gl.enableVertexAttribArray(l);
            gl.vertexAttribPointer(l, size, gl.FLOAT, false, stride, off);
            gl.vertexAttribDivisor(l, 1);
        };
        bind('aP0', 3, 0); bind('aP1', 3, 12); bind('aRad', 1, 24); bind('aTCol', 3, 28);
        bind('aCapA', 1, 40); bind('aCapB', 1, 44); bind('aNoAO', 1, 48);
        bind('aJCol', 2, 52);
        bind('aResA', 1, 60); bind('aResB', 1, 64);
        bind('aTColB', 1, 68);
    });
    const R = currentRot();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, visTex);
    gl.uniform1i(ulT.uVis, 0);
    gl.uniform1f(ulT.uVisW, (visTex && visData && !visData._isDefaultSolid) ? visW : 0);
    gl.uniform1f(ulT.uVisN, (resMap && resMap.nBase) ? resMap.nBase : 1);
    uploadStateUniforms(progTube, renderer, true);
    gl.uniformMatrix3fv(ulT.uRot, false, setRotMat3(R));
    gl.uniform2f(ulT.uSize, activeW, activeH);
    const fr = viewSpanOf(renderer, true);
    const sx = tubeCentre[0] - fr.centre[0];
    const sy = tubeCentre[1] - fr.centre[1];
    const sz = tubeCentre[2] - fr.centre[2];
    gl.uniform3f(ulT.uShift, sx, sy, sz);
    const dzTube = R[2][0] * sx + R[2][1] * sy + R[2][2] * sz;
    let zrTube = composeZ || [tubeRange[0] + dzTube, tubeRange[1] + dzTube];
    if (!composeZ && prm && prm.layerZPad) zrTube = prm.layerZPad(zrTube);
    activeZRange = zrTube;
    gl.uniform2f(ulT.uZRange, zrTube[0], zrTube[1]);
    gl.uniform1f(ulT.uScale, (renderer._viewScale || 1) * ratio);
    uploadClip(progTube, (renderer._viewScale || 1) * ratio);
    gl.uniform1f(ulT.uPersp, isPersp() ? 1 : 0);
    gl.uniform1f(ulT.uFL, focalLength());
    gl.uniform1f(ulT.uRatio, ratio);
    gl.uniform1f(ulT.uDepthCue, 0);
    gl.uniform2f(ulT.uSizeF, activeW, activeH);

    if (coarseAO) {
        aoSkipsMotion++;
        renderer._needsAOSettle = true;
        if (typeof renderer._scheduleAOSettle === 'function') renderer._scheduleAOSettle();
    } else if (wantAO) {
        aoPasses++;
        renderer._needsAOSettle = false;
    }
    const useG = !dstFbo && !!gFbo && !composeZ && !(prm && prm.layerZPad);
    if (wantAO) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, zFbo);
        setActiveViewport(0, 0, activeW, activeH);
        gl.uniform2f(ulT.uViewportOrg, 0, 0);
        gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
        gl.clearColor(-1e9, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform1f(ulT.uZOnly, 1);
        gl.uniform1f(ulT.uUseAO, 0);
        gl.uniform1f(ulT.uGrowPx, 0);
        gl.uniform1f(ulT.uPushZ, 0);
        gl.uniform1f(ulT.uSkirtZ, 0);
        gl.uniform1f(ulT.uEndCaps, 1);
        gl.uniform1f(ulT.uCapZ, 0);
        gl.uniform1f(ulT.uDarken, 1.0);
        gl.uniform1f(ulT.uLit, 0);
        const tmZ = tmStart('1-prepass');
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0, tubeCount);
        tmEnd(tmZ);
        gl.bindVertexArray(null);

        runOcclusion(cv, {
            scale: (renderer._viewScale || 1) * ratio,
            strength: typeof renderer.shadowStrength === 'number' ? renderer.shadowStrength : 0.5,
            intensity: typeof renderer.shadowIntensity === 'number' ? renderer.shadowIntensity : 0.95,
            density: tubeDensity
                * (typeof renderer.tubeAOGain === 'number' ? renderer.tubeAOGain : AO_GAIN),
            selfBias: Math.max(0.6, (renderer.lineWidth || 3) * 0.5 * 1.1),
        });

        gl.useProgram(progTube);
        gl.bindVertexArray(tubeVao);
        const destX = useG ? 0 : dstVX;
        const destY = useG ? 0 : dstVY;
        gl.bindFramebuffer(gl.FRAMEBUFFER, useG ? gFbo : dstFbo);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, aoTex2);
        gl.uniform1i(ulT.uAOTex, 1);
        setActiveViewport(destX, destY, activeW, activeH, !useG && dstToScreen);
        gl.uniform2f(ulT.uViewportOrg, destX, destY);
        gl.uniform2f(ulT.uAOTexel, 1 / occTexW, 1 / occTexH);
        gl.uniform2f(ulT.uAOUVMax,
            (activeW - 0.5) / occTexW, (activeH - 0.5) / occTexH);
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(true);
        if (useG) gl.depthFunc(gl.LEQUAL);
        if (!composeKeepFrame) {
            clearToPaper();
            gl.clear(gl.COLOR_BUFFER_BIT | (useG ? 0 : gl.DEPTH_BUFFER_BIT));
        }
    }
    gl.uniform1f(ulT.uZOnly, 0);
    gl.uniform1f(ulT.uUseAO, wantAO ? 1 : 0);
    gl.uniform1f(ulT.uDepthCue, renderer.cartoonTubeDepthCue === true && !wantAO ? 1 : 0);
    gl.uniform1f(ulT.uGrowPx, outW * 0.5);
    gl.uniform1f(ulT.uPushZ, 0.0008);
    gl.uniform1f(ulT.uSkirtZ, typeof renderer.cartoonSkirtZ === 'number'
        ? renderer.cartoonSkirtZ : SKIRT_Z);
    gl.uniform1f(ulT.uEndCaps, renderer.outlineMode === 'partial' ? 0 : 1);
    gl.uniform1f(ulT.uCapZ, typeof renderer.cartoonCapZ === 'number' ? renderer.cartoonCapZ : CAP_Z);
    gl.uniform1f(ulT.uDarken, 0.7);
    gl.uniform1f(ulT.uLit,
        renderer.cartoonTubeLit === true ? 1 : 0);
    const tmF = tmStart('4-draw');
    gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0, tubeCount);
    tmEnd(tmF);
    gl.bindVertexArray(null);
    if (wantAO && useG) {
        const tmC = tmStart('5-copy');
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        setActiveViewport(activeVX, activeVY, activeW, activeH, true);
        gl.disable(gl.DEPTH_TEST);
        ensureOccProgs(true);
        gl.useProgram(progCopy);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, cTex);
        gl.uniform1i(uLoc(progCopy, 'uSrc'), 0);
        gl.uniform2f(uLoc(progCopy, 'uViewportOrg'), activeVX, activeVY);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.enable(gl.DEPTH_TEST);
        tmEnd(tmC);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
    }
    if (wantAO) {
        if (useG) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, gFbo);
            invalidateFbo(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
        } else {
            gl.bindFramebuffer(gl.FRAMEBUFFER, zFbo);
            invalidateFbo(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, aoFbo2);
        invalidateFbo(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, useG ? null : dstFbo);
    }
    tmCollect();
    return true;
}
// The two offscreen targets, at the drawing buffer's own size. Recreated only
// when that size changes.
//
// IT BORROWS THE ACTIVE TEXTURE UNIT AND MUST GIVE IT BACK. Every texture it
// makes is bound to whatever unit is current, and the unit that is current here
// is the fills program's uVis - so on the frame that allocates these, the
// visibility map became a depth texture, every residue read as hidden, and the
// cartoon's depth prepass came out EMPTY: no depth field, therefore no shadow,
// at any density. It resized on the first AO frame and again on every canvas
// resize, which is exactly the frame anyone looks at.
function ensureOcc(w, h) {
    if (!occExtChecked) {
        occExtChecked = true;
        occOk = !!gl.getExtension('EXT_color_buffer_float');
    }
    if (!occOk) return false;
    occW = w; occH = h;
    const maxDim = maxGLBackingDim();
    if (w > maxDim || h > maxDim) return false;
    const bwReq = bucketDim(w);
    const bhReq = bucketDim(h);
    let targetW = bwReq;
    let targetH = bhReq;
    if (zFbo && occTexW >= w && occTexH >= h) {
        occShrinkMaxW = Math.max(occShrinkMaxW, bwReq);
        occShrinkMaxH = Math.max(occShrinkMaxH, bhReq);
        occShrinkFrames++;
        if (occShrinkMaxW * occShrinkMaxH > occTexW * occTexH * 0.5) {
            occShrinkFrames = 0; occShrinkMaxW = 0; occShrinkMaxH = 0;
            return true;
        }
        if (occShrinkFrames < APP_SHRINK_FRAMES || (occShrinkMaxW >= occTexW && occShrinkMaxH >= occTexH)) {
            return true;
        }
        targetW = occShrinkMaxW;
        targetH = occShrinkMaxH;
    }
    occShrinkFrames = 0; occShrinkMaxW = 0; occShrinkMaxH = 0;
    const bw = (zFbo && occTexW >= w && occTexH >= h) ? targetW : Math.max(occTexW || 0, bwReq);
    const bh = (zFbo && occTexW >= w && occTexH >= h) ? targetH : Math.max(occTexH || 0, bhReq);
    const hadBound = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const tex = (fmt, type, internal) => {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, bw, bh, 0, fmt, type, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
    };
    if (cTex) gl.deleteTexture(cTex);
    if (gFbo) gl.deleteFramebuffer(gFbo);
    cTex = null; gFbo = null;
    if (zTex) gl.deleteTexture(zTex);
    if (aoTex) gl.deleteTexture(aoTex);
    if (aoTex2) gl.deleteTexture(aoTex2);
    if (aoFbo2) gl.deleteFramebuffer(aoFbo2);
    if (zRb) gl.deleteRenderbuffer(zRb);
    if (zFbo) gl.deleteFramebuffer(zFbo);
    if (aoFbo) gl.deleteFramebuffer(aoFbo);
    zTex = tex(gl.RED, gl.FLOAT, gl.R32F);
    aoTex = tex(gl.RG, gl.UNSIGNED_BYTE, gl.RG8);
    aoTex2 = tex(gl.RG, gl.UNSIGNED_BYTE, gl.RG8);
    // A REAL DEPTH BUFFER FOR THE PREPASS. The capsules resolve their own
    // overlaps with gl_FragDepth; without somewhere to write it the nearest
    // surface is whichever segment happened to be drawn last.
    zRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, zRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, bw, bh);
    zFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, zFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, zTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, zRb);
    const okZ = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    aoFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, aoFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, aoTex, 0);
    const okA = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    aoFbo2 = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, aoFbo2);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, aoTex2, 0);
    const okB = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    // THE PICTURE, WITH THE PREPASS'S DEPTH BUFFER ALREADY IN IT.
    //
    // A renderbuffer can be attached to more than one framebuffer, and that one
    // fact is the optimisation: the prepass leaves zRb holding the depth of
    // every visible surface, so the draw that follows can test against a
    // COMPLETE depth buffer instead of building one as it goes. With the
    // conservative-depth quad in front of it, the hardware then rejects a
    // hidden capsule before its fragment shader runs - all of them, not just
    // the ones that happen to be drawn after their occluder.
    //
    // The cost is that the picture lands in a texture and has to be blitted to
    // the canvas, which is one full-screen copy the GPU does in its sleep.
    cTex = tex(gl.RGBA, gl.UNSIGNED_BYTE, gl.RGBA8);
    gFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, gFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, cTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, zRb);
    const okG = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    occTexW = bw; occTexH = bh; occAllocs++;
    gl.bindTexture(gl.TEXTURE_2D, hadBound);
    if (!okZ || !okA || !okB) { occOk = false; occTexW = 0; occTexH = 0; return false; }
    if (!okG) { gFbo = null; }      // the draw then goes straight to the canvas
    return true;
}

function drawTubeInstances() {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIdx);
    gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0, tubeCount);
}

/* The tube style's app entry. Same contract as renderApp: draws into the
 * offscreen WebGL canvas and blits, returns false for anything it cannot do so
 * the 2D path takes the frame instead.
 *
 * The instance buffer is rebuilt when the geometry or the COLOURS change - and
 * for this style the colours are most of it, because they carry the screen-space
 * occlusion core/mol.js computes and caches. That cache is rebuilt when a
 * gesture settles, so during a drag the digest is unchanged and the frame is one
 * uniform and two draw calls.
 */
function fastMatchTubeSnap(r, S) {
    const s = r._tubeFastSnap;
    if (!s || !S || S.renderShadows) return null;
    if (hasActivePlugin(r)) return null;
    if (r.shownObjects != null || (r.overlayState && r.overlayState.enabled)
        || (r.multiState && r.multiState.enabled)) return null;
    const o = r.objectsData && r.objectsData[r.currentObjectName];
    if (s.objName !== r.currentObjectName || s.o !== o || s.frame !== r.currentFrame) return null;
    if (o && (o.color || o.sse || o.pairs || (o.contacts && o.contacts.length > 0))) return null;
    const co = r.coords;
    const coLen = co ? co.length : 0;
    if (s.coords !== co || s.coordsLen !== coLen || s.coordsVer !== (r._coordsVersion || 0)) return null;
    if (coLen > 0) {
        const p0 = co[0], pm = co[coLen >> 1], pe = co[coLen - 1];
        if (s.p0 !== p0 || s.pm !== pm || s.pe !== pe) return null;
        if (p0 && (p0.x !== s.p0x || p0.y !== s.p0y || p0.z !== s.p0z)) return null;
        if (pm && (pm.x !== s.pmx || pm.y !== s.pmy || pm.z !== s.pmz)) return null;
        if (pe && (pe.x !== s.pex || pe.y !== s.pey || pe.z !== s.pez)) return null;
    }
    const segLen = r.segmentIndices ? r.segmentIndices.length : -1;
    if (s.segLen !== segLen) return null;
    const vp = r.visiblePositions;
    if (s.visPos !== vp || s.visPosSize !== (vp ? vp.size : -1)) return null;
    if (s.scMap !== r.sidechainMap || s.scSize !== (r.sidechainMap ? r.sidechainMap.size : 0)) return null;
    const shownSc = r.shownSidechainSet ? r.shownSidechainSet() : null;
    if (s.shownSc !== shownSc || s.shownScSize !== (shownSc ? shownSc.size : -1)) return null;
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet() : (o && o.hiddenBackbone);
    if (s.bb !== bb || s.bbSize !== (bb ? bb.size : -1)) return null;
    if (s.lineWidth !== r.lineWidth || s.contactWidth !== r.contactWidth) return null;
    if (s.colors !== S.colors || s.count !== S.count || s.compose !== !!S.compose) return null;
    return s;
}

function recordTubeSnap(r, S, key, ck) {
    if (!S || S.renderShadows || hasActivePlugin(r)) return;
    if (r.shownObjects != null || (r.overlayState && r.overlayState.enabled)
        || (r.multiState && r.multiState.enabled)) return;
    const o = r.objectsData && r.objectsData[r.currentObjectName];
    if (o && (o.color || o.sse || o.pairs || (o.contacts && o.contacts.length > 0))) return;
    const co = r.coords;
    const coLen = co ? co.length : 0;
    const p0 = coLen > 0 ? co[0] : null;
    const pm = coLen > 0 ? co[coLen >> 1] : null;
    const pe = coLen > 0 ? co[coLen - 1] : null;
    const vp = r.visiblePositions;
    const shownSc = r.shownSidechainSet ? r.shownSidechainSet() : null;
    const bb = r.backboneHiddenSet ? r.backboneHiddenSet() : (o && o.hiddenBackbone);
    let rm = r._gpuResMap;
    if (!rm) rm = (r._gpuResMap = { nBase: coLen, sidechainMap: r.sidechainMap || null });
    else { rm.nBase = coLen; rm.sidechainMap = r.sidechainMap || null; }
    r._tubeFastSnap = {
        objName: r.currentObjectName, o, frame: r.currentFrame,
        coords: co, coordsLen: coLen, coordsVer: r._coordsVersion || 0, p0, pm, pe,
        p0x: p0 ? p0.x : 0, p0y: p0 ? p0.y : 0, p0z: p0 ? p0.z : 0,
        pmx: pm ? pm.x : 0, pmy: pm ? pm.y : 0, pmz: pm ? pm.z : 0,
        pex: pe ? pe.x : 0, pey: pe ? pe.y : 0, pez: pe ? pe.z : 0,
        segLen: r.segmentIndices ? r.segmentIndices.length : -1,
        visPos: vp, visPosSize: vp ? vp.size : -1,
        scMap: r.sidechainMap, scSize: r.sidechainMap ? r.sidechainMap.size : 0,
        shownSc, shownScSize: shownSc ? shownSc.size : -1,
        bb, bbSize: bb ? bb.size : -1,
        lineWidth: r.lineWidth, contactWidth: r.contactWidth,
        colors: S.colors, count: S.count, compose: !!S.compose,
        key, ck, resMap: rm,
    };
}

function renderTubeApp(renderer, ctx, displayWidth, displayHeight, S) {
    if (typeof document === 'undefined') return false;
    if (renderer && (rendererFailCount.get(renderer) || 0) >= GPU_RENDERER_FAIL_LIMIT) return false;
    const compose = S && S.compose;
    composeKeepFrame = !!(compose && compose.keep);
    composeZ = (compose && compose.z) || null;
    if (!ctx || !ctx.canvas || !ctx.drawImage || ctx.getSerializedSvg) return false;
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    if (!(w > 0 && h > 0)) return false;
    try {
        let hadGl = !!gl;
        if (gl && (w > maxGLBackingDim() || h > maxGLBackingDim())) return false;
        if (!ensureAppCanvasAndGL(renderer, ctx, w, h, compose, 'tube')) { availCache = false; return false; }
        if (w > maxGLBackingDim() || h > maxGLBackingDim()) return false;
        let targetInfo = prepareRenderTarget(renderer, ctx, w, h, compose);
        if (!targetInfo) return false;
        const swTarget = checkDeferredSoftwareGL(renderer, ctx, w, h, compose, 'tube');
        if (swTarget === false) return false;
        if (swTarget) { targetInfo = swTarget; hadGl = false; }
        if (!hadGl) tubeSig = null;
        syncDirectGroupSurface(renderer, targetInfo);

        if (!bufferFits(activeW, activeH)) { restoreExportTarget(renderer, targetInfo); return false; }
        setRot(renderer.viewerState.rotation);
        setOrtho(renderer.viewerState && renderer.viewerState.ortho);
        setPixelRatio(displayWidth > 0 ? activeW / displayWidth : 1);
        setFocalLength(renderer.viewerState && renderer.viewerState.focalLength);
        setClearAlpha(renderer.isTransparent ? 0 : 1);
        // the clip slab, in the same view space the geometry is drawn in
        setClipSlab(renderer.clipSlabOn && renderer.clipSlabOn() ? renderer.clipNear : 0,
            renderer.clipSlabOn && renderer.clipSlabOn() ? renderer.clipFar : 0,
            renderer.clipFadeWidth ? renderer.clipFadeWidth() : 0);
        const dark = renderer.backgroundColor === '#000000';
        setPaper(dark ? [0, 0, 0] : [255, 255, 255], dark ? 255 : 0);

        // REBUILT EVERY FRAME, and that is not a compromise. The visible list,
        // the depth order and the occlusion shading are all decided upstream per
        // frame, so there is no view for which last frame's instances are still
        // right. It is one Float32Array of twelve floats per drawn segment - 480 KB
        // at ten thousand segments - against the thousands of arc and stroke
        // calls it replaces.
        // REBUILT WHEN IT CHANGES, NOT EVERY FRAME.
        //
        // It used to be rebuilt every frame, on the reasoning that the visible
        // list, the depth order and the occlusion shading are decided per frame
        // upstream. Two of those three are no longer true and the third never
        // was: the GPU sorts with a depth buffer, it computes its own occlusion
        // from a depth prepass, and the instance data - two model-space
        // endpoints, a radius in Angstrom, a colour and two cap flags - has
        // never contained a single view-dependent number. Turning the model
        // does not change one byte of it.
        //
        // Measured on 4UG0: 18 ms of a 26 ms frame, every frame, to arrive at
        // the buffer that was already there.
        const tubeFast = fastMatchTubeSnap(renderer, S);
        const key = tubeFast ? tubeFast.key : tubeKeyOf(renderer, S);
        if (key === tubeTriKey) return false;
        let ck = tubeFast ? tubeFast.ck : '';
        if (key !== tubeSig || tubeOwner !== renderer || !tubeCount) {
            if (!ck) ck = tubeCacheKeyOf(renderer, key);
            if (!restoreTube(key, renderer)) {
                keepTube(tubeSig, ck);
                const PL = (typeof window !== 'undefined') ? window.py2dmolPlugins : null;
                const plug = (!compose && PL && PL.collectModel)
                    ? PL.collectModel(renderer, S.object || null) : null;
                if (plug && plug.tris) { tubeTriKey = key; tubeSig = null; tubeOwner = null; return false; }
                if (!buildTube(renderer, S, plug)) { tubeSig = null; tubeOwner = null; return false; }
            }
            tubeSig = key;
            tubeOwner = renderer;
            if (tubeLive) {
                tubeLive.sig = key;
                tubeLive.cacheKey = ck;
                tubeLive.owner = renderer;
            }
            if (renderer) renderer._lastTubeCacheKey = ck;
        }
        if (!tubeCount) return false;
        if (!tubeFast) {
            if (!ck) ck = tubeCacheKeyOf(renderer, key);
            recordTubeSnap(renderer, S, key, ck);
        }
        let rmT = tubeFast ? tubeFast.resMap : renderer._gpuResMap;
        if (!rmT) rmT = (renderer._gpuResMap = { nBase: renderer.coords ? renderer.coords.length : 0, sidechainMap: renderer.sidechainMap || null });
        else if (!tubeFast) { rmT.nBase = renderer.coords ? renderer.coords.length : 0; rmT.sidechainMap = renderer.sidechainMap || null; }
        setResidueMap(rmT);
        applyResidueOpacity(renderer, rmT.nBase || 1);
        const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
        const layersActive = !!(layers && typeof layers.hasActiveLayers === 'function' && layers.hasActiveLayers(renderer));
        if (!(targetInfo.mode === 'viewport-overlay' && !targetInfo.visible)) {
            const motionCoarse = isMotionCoarse(renderer, ctx, compose);
            const frT = viewSpanOf(renderer, true);
            setClipPlanes(renderer._viewSpaceClipPlanes ? renderer._viewSpaceClipPlanes(frT.centre, currentRot()) : null);
            layerTargetFbo = layersActive ? layers.beginSceneTarget(activeW, activeH, renderer, compose, clipPlanesMeta) : null;
            if (layersActive) {
                _layerZPadLayers = layers; _layerZPadRenderer = renderer; _layerZPadCentre = frT.centre;
                _drawTubeOptsScratch.layerZPad = _layerZPadFn;
            } else {
                _drawTubeOptsScratch.layerZPad = null;
            }
            _drawTubeOptsScratch.outlineWidthPx = S.outlineWidthPx || 0;
            _drawTubeOptsScratch.hasOcclusion = !!S.renderShadows;
            _drawTubeOptsScratch.displayWidth = displayWidth;
            _drawTubeOptsScratch.motionCoarse = motionCoarse;
            try {
                if (!drawTube(appCv, renderer, _drawTubeOptsScratch)) return false;
                if (layersActive && !(compose && compose.deferPresent)) {
                    const ratioT = displayWidth > 0 ? activeW / displayWidth : 1;
                    layers.compositeAndPresent(renderer, _fillLayerPassInput(
                        layerTargetFbo, activeW, activeH, activeVX, activeVY,
                        displayWidth, displayHeight, currentRot(), (renderer._viewScale || 1) * ratioT, frT.centre,
                        isPersp(), focalLength(), activeZRange, clearAlpha, PAPER,
                        clipNear, clipFar, clipFade, clipPlanesMeta
                    ));
                }
            } finally {
                layerTargetFbo = null;
                _drawTubeOptsScratch.layerZPad = null;
                _layerZPadLayers = null; _layerZPadRenderer = null; _layerZPadCentre = null;
                _layerPassInput.rot = null; _layerPassInput.centre = null; _layerPassInput.zRange = null; _layerPassInput.clipPlanes = null;
            }
        }
        finishRenderTarget(renderer, ctx, compose, targetInfo);
        if (renderer && rendererFailCount.has(renderer)) rendererFailCount.delete(renderer);
        return true;
    } catch (err) {
        if (window.console) window.console.warn('tube GPU path unavailable:', err);
        _DBG.gpuLastError = String((err && err.message) || err);
        const contextLost = !gl || (typeof gl.isContextLost === 'function' && gl.isContextLost());
        if (contextLost) {
            releaseViewportOverlay();
            releaseDirect();
            tubeSig = null;
            clearGL();
            if (appCv && appCv.parentNode) appCv.parentNode.removeChild(appCv);
            appCv = null;
        } else {
            if (renderer) rendererFailCount.set(renderer, (rendererFailCount.get(renderer) || 0) + 1);
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.disable(gl.SCISSOR_TEST);
            } catch (_) {}
            activeClip = false;
            layerTargetFbo = null;
        }
        return false;
    }
}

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
    stationSplice: () => lastSplicePlan,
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
    stationTexels: () => {
        if (!gl || (!residentStations && !resident)) return null;
        const read = (tex, w, texels) => {
            const h = Math.ceil(texels / w);
            const fb = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
                gl.TEXTURE_2D, tex, 0);
            const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
                === gl.FRAMEBUFFER_COMPLETE;
            let out = null;
            if (ok) {
                out = new Float32Array(w * h * 4);
                gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.deleteFramebuffer(fb);
            return ok ? Array.from(out) : null;
        };
        // ...and the instance BUFFERS, which is the half nothing has compared.
        // `residentStations.rows` is a CPU copy written once at install; the
        // buffer on the card is what the draw reads, and anything that patches
        // it without writing the copy back - a palette patch, a halo, a stick
        // span - is invisible to every comparison made from the copy.
        const readBuf = (b, floats) => {
            if (!b || !(floats > 0)) return null;
            const out = new Float32Array(floats);
            gl.bindBuffer(gl.ARRAY_BUFFER, b);
            gl.getBufferSubData(gl.ARRAY_BUFFER, 0, out);
            return Array.from(out);
        };
        // ...and the two textures the DRAW samples that nothing above compares:
        // the per-residue visibility map and the PALETTE. The palette is
        // resolved by makeResident on every rebuild - setPalette(paletteSource())
        // - and never by a station update, so its content is whatever the last
        // build worked out. recolour() re-applies the same SOURCE and so cannot
        // show a difference; only reading the texture can.
        const readByte = (tex, w, h) => {
            if (!tex || !(w > 0) || !(h > 0)) return null;
            const fb = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
                gl.TEXTURE_2D, tex, 0);
            const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
                === gl.FRAMEBUFFER_COMPLETE;
            let out = null;
            if (ok) {
                out = new Uint8Array(w * h * 4);
                gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.deleteFramebuffer(fb);
            return ok ? Array.from(out) : null;
        };
        const readPackedU32 = (b, words) => {
            if (!b || !(words > 0)) return null;
            const out = new Uint32Array(words);
            gl.bindBuffer(gl.ARRAY_BUFFER, b);
            gl.getBufferSubData(gl.ARRAY_BUFFER, 0, out);
            return out;
        };
        const rawFill = readPackedU32(buf3, resident ? resident.count * FILL_WORDS : 0);
        const rawEdge = readPackedU32(bufInk, edgeCount * EDGE_WORDS);
        return {
            palette: readByte(palTex, palW, palH),
            vis: readByte(visTex, visW, visH),
            stations: residentStations ? read(residentStations.stationTex, residentStations.stationW,
                residentStations.stationCount * 4) : null,
            pieces: residentStations ? read(residentStations.pieceTex, residentStations.pieceW,
                Math.max(1, residentStations.pieceCount * 2)) : null,
            rowBuf: residentStations ? readBuf(residentStations.buf,
                residentStations.count * STATION_ROW) : null,
            fillBuf: rawFill ? Array.from(_unpackFillRows(rawFill)) : null,
            // 🔴 AND THE OUTLINE BUFFER, which nothing compared for two
            // sessions. The ink pass draws whether or not the outline is
            // switched on - a contact is not an outline - so a probe that set
            // outlineMode off and concluded "it is not the outline" was
            // comparing pictures that both still had one.
            inkBuf: rawEdge ? Array.from(_unpackEdgeRows(rawEdge)) : null,
            edgeFloats: 20,
            edSrc: residentEdges && residentEdges.edSrc ? Array.from(residentEdges.edSrc) : null,
        };
    },
    // A PROBE'S SCALPEL: write one lane of the station rows and re-upload.
    // tests/outline_sync.py uses it to settle whether the one field that
    // differs between a fast frame and a rebuilt one - lane 6, kAvg - is what
    // the picture is differing over. An earlier attempt wrote the PIECE's k
    // instead of the rebuild's own row values and left a third of the lane
    // still differing, so it proved nothing either way.
    patchStationLane: (lane, values) => {
        if (!gl || !residentStations || !residentStations.rows) return 0;
        const rw = residentStations.rows;
        const n = Math.min(residentStations.count, values.length);
        let moved = 0;
        for (let f = 0; f < n; f += 1) {
            const at = f * STATION_ROW + lane;
            if (rw[at] !== values[f]) { rw[at] = values[f]; moved += 1; }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, residentStations.buf);
        gl.bufferData(gl.ARRAY_BUFFER, rw, gl.DYNAMIC_DRAW);
        return moved;
    },
    // ONE INSTANCE, WHOLE: its eighteen-float row and the sixteen floats of
    // the station it names. A bisect that says "instance 0 is drawn in one arm
    // and not the other" wants exactly this printed side by side.
    instanceDump: (i) => {
        if (!residentStations || !residentStations.rows) return null;
        const rw = residentStations.rows;
        const row = [];
        for (let k = 0; k < STATION_ROW; k += 1) row.push(rw[i * STATION_ROW + k]);
        const pad = residentStations.stationPad;
        const st = [];
        const at = Math.round(row[0]) * 16;
        if (pad) for (let k = 0; k < 16; k += 1) st.push(pad[at + k]);
        return {row, station: st, at: row[0], surf: row[1], piece: row[2]};
    },
    stationLane: (lane) => {
        if (!residentStations || !residentStations.rows) return null;
        const rw = residentStations.rows;
        const out = new Array(residentStations.count);
        for (let f = 0; f < residentStations.count; f += 1) {
            out[f] = rw[f * STATION_ROW + lane];
        }
        return out;
    },
    // THE GL CANVAS ITSELF. Everything drawn by this file lands here and is
    // then BLITTED onto the canvas the app owns, which afterwards carries
    // whatever the 2D painter puts on top - halos, contacts, labels,
    // selection. A probe comparing the app's canvas is comparing both, and a
    // difference in the second looks exactly like a difference in the first.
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
    stationDump: () => (residentStations ? {
        // ...and the scale the draw actually uses. A rebuilt mesh carries this
        // frame's own scale with a ratio of one; a mesh kept from an earlier
        // frame carries THAT frame's scale and a ratio to correct it. The two
        // are equal in arithmetic and not in floating point, and every vertex
        // is multiplied by the result.
        drawScale: resident ? resident.scale * viewScaleMul : -1,
        // ...and the depth range, which maps every vertex's z. Two coincident
        // faces - the two sides of a zero-thickness slab, which is what a
        // Richardson helix is - are decided by the depth test, so a difference
        // in the last bits here changes WHICH of them the reader sees. Same
        // hue, different lightness, at a handful of pixels.
        // ...and how much of the mesh the table does NOT describe. Everything
        // past it - side chains, ligands, lone atoms, contacts - is refreshed
        // by refreshSticksFrom on a different route from the ribbon, so a
        // difference that lands in a compact blob wants to be told apart from
        // one on the backbone.
        residentCount: resident ? resident.count : -1,
        // ...and how many centroids stand behind the station count, because
        // the depth-range correction reads one against the other.
        centroidLen: (resident && resident.centroids) ? resident.centroids.length : -1,
        tail: resident ? resident.count - residentStations.count : -1,
        zMin: resident ? resident.zMin : -1,
        zMax: resident ? resident.zMax : -1,
        rad: resident ? resident.rad : -1,
        buildScale: resident ? resident.scale : -1,
        scaleMul: viewScaleMul,
        count: residentStations.count,
        stations: residentStations.stationCount,
        pieces: residentStations.pieceCount,
        rows: Array.from(residentStations.rows || []),
        stationPad: Array.from(residentStations.stationPad || []),
        piecePad: Array.from(residentStations.piecePad || []),
        stationsData: residentStations.stations,
        faceStation: Array.from(residentStations.faceStation || []),
        faceSurf: Array.from(residentStations.faceSurf || []),
        facePiece: Array.from(residentStations.facePiece || []),
    } : null),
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