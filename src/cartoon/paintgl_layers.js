// ============================================================================
// src/cartoon/paintgl_layers.js
// ----------------------------
// AI Context: WEBGL2 AUXILIARY LAYERS COORDINATOR (FBO POOL + 6-STAGE PIPELINE)
// - Coordinates Surface, PointCloud, and Shapes sub-renderers inside paintgl's
//   existing WebGL2 context via window.py2dmolCartoonGPU._layersBridge.
// - Owns the size+MSAA bucketed FBO pool, shared dummy/colormap textures,
//   6-stage back-to-front compositing, standalone offscreen rendering, and
//   resource/owner lifecycle. Zero GPU allocations when no layers are enabled.
// ============================================================================
(function () {
'use strict';

if (typeof window === 'undefined') return;

function _bridge() {
    const G = window.py2dmolCartoonGPU;
    return (G && G._layersBridge) ? G._layersBridge : null;
}

function _aux() { return window.py2dmolLayerAux; }
function _surf() { return window.py2dmolLayerSurface; }
function _pts() { return window.py2dmolLayerPoints; }
function _shapes() { return window.py2dmolLayerShapes; }

let stLastEpoch = -1;
let handlesGl = null;
let copyLocs = null;
let lastBeginUsedFbo = false;
let unitDummyCatTex = null;
let unitDummyDepthTex = null;
let resetHookRegistered = false;

const _rotBuf = new Float32Array(9);
const _clipPlanesUpload = new Float32Array(16);
const _surfsScratch = [];
const _opaqueSurfs = [];
const _wireSurfs = [];
const _transSurfs = [];
const _surfClsPool = [];
const _surfClsMap = new Map();
const _surfSort = (a, b) => ((a.order || 0) - (b.order || 0)) || ((a.mesh.radius || 0) - (b.mesh.radius || 0));
const _layerPlan = {
    active: false,
    renderer: null,
    glEpoch: -1,
    hasPlanarClip: false,
    needFbo: false,
    surfs: _surfsScratch,
    opaqueSurfs: _opaqueSurfs,
    wireSurfs: _wireSurfs,
    transSurfs: _transSurfs,
    clsMap: _surfClsMap,
};

function _resetLayerPlan() {
    _layerPlan.active = false;
    _layerPlan.renderer = null;
    _layerPlan.glEpoch = -1;
    _layerPlan.hasPlanarClip = false;
    _layerPlan.needFbo = false;
    _surfsScratch.length = 0;
    _opaqueSurfs.length = 0;
    _wireSurfs.length = 0;
    _transSurfs.length = 0;
    _surfClsMap.clear();
    for (let i = 0; i < _surfClsPool.length; i++) {
        const s = _surfClsPool[i];
        s.palSync = null; s.palTex = null; s.cm = null;
    }
}

function _buildSurfaceLayerPlan(gl, renderer, clipPlanes, aux, surf, shared) {
    _resetLayerPlan();
    let hasPlanarClip = false;
    if (Array.isArray(clipPlanes)) {
        for (let i = 0; i < clipPlanes.length; i++) {
            if (clipPlanes[i] && clipPlanes[i].cap === 'planar') { hasPlanarClip = true; break; }
        }
    }
    const surfs = surf.collectSurfaces(renderer, _surfsScratch);
    let needFbo = false;
    for (let i = 0; i < surfs.length; i++) {
        const st = surfs[i];
        let slot = _surfClsPool[i];
        if (!slot) {
            slot = {
                useSurfPal: false, effectiveColorMode: 'solid', palSync: null,
                palTex: null, usePalAlpha: false, cm: null, fillOpacity: 1, translucent: false,
            };
            _surfClsPool[i] = slot;
        }
        const cls = surf.classifySurface(gl, renderer, st, aux, shared, slot);
        _surfClsMap.set(st, cls);
        if (st.style === 'wireframe') {
            _wireSurfs.push(st);
        } else if (cls.translucent) {
            _transSurfs.push(st);
            needFbo = true;
        } else {
            _opaqueSurfs.push(st);
            if (hasPlanarClip && st.clipCap === 'planar') needFbo = true;
        }
    }
    if (_opaqueSurfs.length > 1) _opaqueSurfs.sort(_surfSort);
    if (_wireSurfs.length > 1) _wireSurfs.sort(_surfSort);
    if (_transSurfs.length > 1) _transSurfs.sort(_surfSort);
    _layerPlan.active = true;
    _layerPlan.renderer = renderer;
    _layerPlan.glEpoch = stLastEpoch;
    _layerPlan.hasPlanarClip = hasPlanarClip;
    _layerPlan.needFbo = needFbo;
    return _layerPlan;
}
const _layerStandaloneZ = [-30, 30];
const _layerPassScratch = {
    fbo: null, hasSceneDepth: undefined, w: 0, h: 0, vx: 0, vy: 0,
    displayWidth: 0, displayHeight: 0, rot: null, scale: 1, centre: null,
    persp: false, fl: 0, zRange: null, clearAlpha: 1, paper: null,
    clip: null, clipPlanes: null, _vpOrgX: 0, _vpOrgY: 0, _hasOpaqueDepth: false,
};

const MAX_FBO_BUCKETS = 4;
const HARD_MAX_FBO_BUCKETS = 8;
const MAX_FBO_POOL_BYTES = 128 * 1024 * 1024;
const HARD_MAX_FBO_POOL_BYTES = 256 * 1024 * 1024;
const FBO_REUSE_AREA_RATIO = 4;
const FBO_REUSE_MIN_PIXELS = 1280 * 1024;
const fboPool = new Map();
const fboByHandle = new WeakMap();
const fboCycleRenderers = new Set();
let fboCycleId = 1;
let lastBucketKey = null;
let peakFboBytes = 0;

function _fboBucketDim(n, B) {
    const req = Math.max(1, Math.round(n));
    const maxDim = (B && typeof B.maxBackingDim === 'function') ? B.maxBackingDim() : 4096;
    if (req >= maxDim) return maxDim;
    const step = req > 2048 ? 256 : (req > 512 ? 128 : 64);
    return Math.min(maxDim, Math.ceil(req / step) * step);
}

function _touchFboCycle(renderer) {
    if (!renderer) return;
    if (fboCycleRenderers.has(renderer)) {
        fboCycleId++;
        fboCycleRenderers.clear();
    }
    fboCycleRenderers.add(renderer);
}

function _bucketBytes(b) {
    if (!b) return 0;
    const px = (b.w | 0) * (b.h | 0);
    if (px <= 0) return 0;
    let bytes = px * 8;
    if (b.msaaFbo && b.samples > 0) bytes += px * 8 * b.samples;
    if (b.frontFbo) bytes += px * (4 + (b.frontDummyCol ? 4 : 0));
    if (b.peelFbo) bytes += px * (4 + (b.peelDummyCol ? 4 : 0));
    if (b.capMaskFbo) bytes += px * 4;
    return bytes;
}

function _estimateSceneFboBytes(w, h, wantMsaa) {
    const px = Math.max(1, w | 0) * Math.max(1, h | 0);
    return px * (wantMsaa ? 48 : 16);
}

function _currentFboBytes() {
    let total = 0;
    for (const b of fboPool.values()) total += _bucketBytes(b);
    return total;
}

function _evictBucketsExcept(gl, keepKey) {
    // Pass 1: evict only LRU buckets inactive for at least one full cycle
    while ((fboPool.size > MAX_FBO_BUCKETS || _currentFboBytes() > MAX_FBO_POOL_BYTES) && fboPool.size > 1) {
        let victimKey = null;
        let victimB = null;
        for (const [k, oldB] of fboPool.entries()) {
            if (k === keepKey) continue;
            if ((oldB.lastCycle | 0) < fboCycleId - 1) {
                victimKey = k;
                victimB = oldB;
                break;
            }
        }
        if (!victimKey) break;
        fboPool.delete(victimKey);
        _deleteFboBucket(gl, victimB);
    }
    // Pass 2: hard upper bound across extreme distinct bucket counts or active byte pressure
    while ((fboPool.size > HARD_MAX_FBO_BUCKETS || _currentFboBytes() > HARD_MAX_FBO_POOL_BYTES) && fboPool.size > 1) {
        let evicted = false;
        for (const [k, oldB] of fboPool.entries()) {
            if (k === keepKey) continue;
            fboPool.delete(k);
            _deleteFboBucket(gl, oldB);
            evicted = true;
            break;
        }
        if (!evicted) break;
    }
}

function _recordFboPeak(gl, keepKey) {
    if (gl && keepKey) _evictBucketsExcept(gl, keepKey);
    const cur = _currentFboBytes();
    if (cur > peakFboBytes) peakFboBytes = cur;
    return cur;
}

function _invalidateFbo(gl, target, attachments) {
    if (gl && typeof gl.invalidateFramebuffer === 'function' && attachments && attachments.length) {
        gl.invalidateFramebuffer(target, attachments);
    }
}

const cmapTexMap = new Map();
const activeOwners = new Set();

function _canDeleteGL(gl) {
    return !!(gl && handlesGl === gl && (typeof gl.isContextLost !== 'function' || !gl.isContextLost()));
}

function _deleteFboBucket(glNow, b) {
    if (!b) return;
    if (b.fbo) fboByHandle.delete(b.fbo);
    if (b.msaaFbo) fboByHandle.delete(b.msaaFbo);
    if (!glNow) return;
    try { if (b.msaaFbo) glNow.deleteFramebuffer(b.msaaFbo); } catch (_) {}
    try { if (b.msaaColRb) glNow.deleteRenderbuffer(b.msaaColRb); } catch (_) {}
    try { if (b.msaaDepthRb) glNow.deleteRenderbuffer(b.msaaDepthRb); } catch (_) {}
    try { if (b.fbo) glNow.deleteFramebuffer(b.fbo); } catch (_) {}
    try { if (b.colorTex) glNow.deleteTexture(b.colorTex); } catch (_) {}
    try { if (b.depthTex) glNow.deleteTexture(b.depthTex); } catch (_) {}
    try { if (b.frontFbo) glNow.deleteFramebuffer(b.frontFbo); } catch (_) {}
    try { if (b.frontDepthTex) glNow.deleteTexture(b.frontDepthTex); } catch (_) {}
    try { if (b.frontDummyCol) glNow.deleteRenderbuffer(b.frontDummyCol); } catch (_) {}
    try { if (b.peelFbo) glNow.deleteFramebuffer(b.peelFbo); } catch (_) {}
    try { if (b.peelDepthTex) glNow.deleteTexture(b.peelDepthTex); } catch (_) {}
    try { if (b.peelDummyCol) glNow.deleteRenderbuffer(b.peelDummyCol); } catch (_) {}
    try { if (b.capMaskFbo) glNow.deleteFramebuffer(b.capMaskFbo); } catch (_) {}
    try { if (b.capMaskTex) glNow.deleteTexture(b.capMaskTex); } catch (_) {}
}

function _deleteAllResources(glNow) {
    const canDel = _canDeleteGL(glNow);
    if (canDel) {
        if (unitDummyCatTex) try { glNow.deleteTexture(unitDummyCatTex); } catch (_) {}
        if (unitDummyDepthTex) try { glNow.deleteTexture(unitDummyDepthTex); } catch (_) {}
        for (const b of fboPool.values()) _deleteFboBucket(glNow, b);
        for (const c of cmapTexMap.values()) {
            if (c.tex) try { glNow.deleteTexture(c.tex); } catch (_) {}
        }
    }
    const surf = _surf();
    if (surf) surf.resetGL(glNow, canDel);
    const pts = _pts();
    if (pts) pts.resetGL(glNow, canDel);
    const shapes = _shapes();
    if (shapes && typeof shapes.resetGL === 'function') shapes.resetGL(glNow);

    handlesGl = null;
    copyLocs = null;
    lastBeginUsedFbo = false;
    unitDummyCatTex = null;
    unitDummyDepthTex = null;
    fboPool.clear();
    fboCycleRenderers.clear();
    fboCycleId = 1;
    lastBucketKey = null;
    peakFboBytes = 0;
    cmapTexMap.clear();
    activeOwners.clear();
    _resetLayerPlan();
    _sharedCtxScratch.bridge = null;
    _sharedCtxScratch.unitDummyCatTex = null;
    _sharedCtxScratch.unitDummyDepthTex = null;
}

function _syncEpoch(B) {
    if (!resetHookRegistered) {
        resetHookRegistered = true;
        B.onResetGL((glNow) => {
            _deleteAllResources(glNow);
            stLastEpoch = -1;
        });
    }
    const ep = B.getEpoch();
    if (ep !== stLastEpoch) {
        _deleteAllResources(B.getGL());
        stLastEpoch = ep;
    }
}

function _ensurePrograms(B, gl) {
    handlesGl = gl;
    const aux = _aux();
    const surf = _surf();
    const pts = _pts();
    if (!aux || !surf || !pts) return false;

    if (!unitDummyCatTex) {
        unitDummyCatTex = gl.createTexture();
        aux.uploadRgbaTex(gl, gl.TEXTURE6, unitDummyCatTex, 1, 1, new Uint8Array([255, 255, 255, 255]), false);
    }
    if (!unitDummyDepthTex) {
        gl.activeTexture(gl.TEXTURE7);
        unitDummyDepthTex = aux.makeNearestTex(gl, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, 1, 1);
        gl.activeTexture(gl.TEXTURE0);
    }
    return true;
}

function _ensureDepthFbo(gl, fbo, depthTex, dummyCol, w, h) {
    if (fbo) try { gl.deleteFramebuffer(fbo); } catch (_) {}
    if (depthTex) try { gl.deleteTexture(depthTex); } catch (_) {}
    if (dummyCol) try { gl.deleteRenderbuffer(dummyCol); } catch (_) {}
    const f = gl.createFramebuffer();
    const dt = _aux().makeNearestTex(gl, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, dt, 0);
    gl.drawBuffers([gl.NONE]);
    let colRb = null;
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        colRb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, colRb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colRb);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { f, dt, colRb };
}

function _attachMsaaToBucket(gl, b, B) {
    if (!gl || !b || b.msaaFbo) return;
    const isSw = !!(B && B.isSoftwareGL && B.isSoftwareGL());
    const ctxAttrs = (!isSw && typeof gl.getContextAttributes === 'function') ? gl.getContextAttributes() : null;
    const allowMsaa = !isSw && (!ctxAttrs || ctxAttrs.antialias !== false);
    const maxSamples = allowMsaa && typeof gl.renderbufferStorageMultisample === 'function'
        ? (gl.getParameter(gl.MAX_SAMPLES) | 0) : 0;
    const targetSamples = Math.min(4, maxSamples);
    if (targetSamples < 2) return;
    const msaaFbo = gl.createFramebuffer();
    const msaaColRb = gl.createRenderbuffer();
    const msaaDepthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, msaaColRb);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, targetSamples, gl.RGBA8, b.w, b.h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, msaaDepthRb);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, targetSamples, gl.DEPTH_COMPONENT24, b.w, b.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, msaaFbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, msaaColRb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, msaaDepthRb);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
        b.msaaFbo = msaaFbo;
        b.msaaColRb = msaaColRb;
        b.msaaDepthRb = msaaDepthRb;
        b.samples = targetSamples;
        fboByHandle.set(msaaFbo, b);
        _recordFboPeak(gl, b.key);
    } else {
        try { gl.deleteFramebuffer(msaaFbo); gl.deleteRenderbuffer(msaaColRb); gl.deleteRenderbuffer(msaaDepthRb); } catch (_) {}
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

function _fboCanServe(candW, candH, reqW, reqH) {
    if (candW < reqW || candH < reqH) return false;
    const candPx = candW * candH;
    const reqPx = reqW * reqH;
    return candPx <= Math.max(reqPx * FBO_REUSE_AREA_RATIO, FBO_REUSE_MIN_PIXELS);
}

function _ensureSceneFbo(gl, w, h, wantMsaa, B) {
    const maxDim = (B && typeof B.maxBackingDim === 'function') ? B.maxBackingDim() : 4096;
    const ew = Math.min(maxDim, Math.max(1, Math.round(w)));
    const eh = Math.min(maxDim, Math.max(1, Math.round(h)));
    const exactKey = `${ew}x${eh}`;
    let bw = ew, bh = eh, key = exactKey;
    let b = fboPool.get(exactKey) || null;
    if (!b) {
        let bestCand = null;
        let bestPx = Infinity;
        for (const cand of fboPool.values()) {
            if (!cand || !_fboCanServe(cand.w, cand.h, ew, eh)) continue;
            const px = cand.w * cand.h;
            if (px < bestPx) {
                bestPx = px;
                bestCand = cand;
            }
        }
        if (bestCand) {
            bw = bestCand.w; bh = bestCand.h; key = bestCand.key; b = bestCand;
        } else {
            const estBytes = _estimateSceneFboBytes(ew, eh, wantMsaa);
            const underPressure =
                fboPool.size >= MAX_FBO_BUCKETS ||
                (fboPool.size > 0 && (_currentFboBytes() + estBytes) > MAX_FBO_POOL_BYTES);
            if (underPressure) {
                const qw = _fboBucketDim(ew, B);
                const qh = _fboBucketDim(eh, B);
                const qKey = `${qw}x${qh}`;
                bw = qw; bh = qh; key = qKey;
                b = fboPool.get(qKey) || null;
            }
        }
    }
    if (b) {
        b.lastCycle = fboCycleId;
        if (key !== lastBucketKey) {
            fboPool.delete(key);
            fboPool.set(key, b);
        }
        if (wantMsaa && !b.msaaFbo) {
            _attachMsaaToBucket(gl, b, B);
        }
    } else {
        const aux = _aux();
        const fbo = gl.createFramebuffer();
        const colorTex = aux.makeNearestTex(gl, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bw, bh);
        const depthTex = aux.makeNearestTex(gl, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, bw, bh);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            try { gl.deleteFramebuffer(fbo); gl.deleteTexture(colorTex); gl.deleteTexture(depthTex); } catch (_) {}
            return null;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        b = {
            key, w: bw, h: bh, lastCycle: fboCycleId, fbo, colorTex, depthTex,
            msaaFbo: null, msaaColRb: null, msaaDepthRb: null, samples: 0,
            frontFbo: null, frontDepthTex: null, frontDummyCol: null,
            peelFbo: null, peelDepthTex: null, peelDummyCol: null,
            capMaskFbo: null, capMaskTex: null,
        };
        fboPool.set(key, b);
        fboByHandle.set(fbo, b);
        for (const [oldKey, oldB] of Array.from(fboPool.entries())) {
            if (oldB && oldB !== b && _fboCanServe(bw, bh, oldB.w, oldB.h)) {
                fboPool.delete(oldKey);
                _deleteFboBucket(gl, oldB);
            }
        }
        if (wantMsaa) _attachMsaaToBucket(gl, b, B);
        _recordFboPeak(gl, key);
    }
    lastBucketKey = key;
    return b;
}

function _ensurePeelFbos(gl, b, needPeel) {
    if (!b.frontFbo) {
        const s = _ensureDepthFbo(gl, null, null, null, b.w, b.h);
        b.frontFbo = s.f; b.frontDepthTex = s.dt; b.frontDummyCol = s.colRb;
        _recordFboPeak(gl, b.key);
    }
    if (needPeel && !b.peelFbo) {
        const p = _ensureDepthFbo(gl, null, null, null, b.w, b.h);
        b.peelFbo = p.f; b.peelDepthTex = p.dt; b.peelDummyCol = p.colRb;
        _recordFboPeak(gl, b.key);
    }
}

function _bindDummyDepthSamplers(gl, optLocs) {
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, unitDummyDepthTex);
    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, unitDummyDepthTex);
    if (optLocs) {
        if (optLocs.uFrontDepthTex) gl.uniform1i(optLocs.uFrontDepthTex, 7);
        if (optLocs.uPeelDepthTex) gl.uniform1i(optLocs.uPeelDepthTex, 8);
    }
    gl.activeTexture(gl.TEXTURE0);
}

function _recordFboPeakEntry(g, b) {
    _recordFboPeak(g, b && b.key);
}

const _sharedCtxScratch = {
    bridge: null,
    cmapTexMap,
    unitDummyCatTex: null,
    unitDummyDepthTex: null,
    rotBuf: _rotBuf,
    clipBuf: _clipPlanesUpload,
    ensurePeelFbos: _ensurePeelFbos,
    bindDummyDepthSamplers: _bindDummyDepthSamplers,
    invalidateFbo: _invalidateFbo,
    recordFboPeak: _recordFboPeakEntry,
};

function _sharedCtx() {
    _sharedCtxScratch.bridge = _bridge();
    _sharedCtxScratch.cmapTexMap = cmapTexMap;
    _sharedCtxScratch.unitDummyCatTex = unitDummyCatTex;
    _sharedCtxScratch.unitDummyDepthTex = unitDummyDepthTex;
    return _sharedCtxScratch;
}

function _presentSceneToBackbuffer(gl, B, bucket, vx, vy, w, h) {
    const progCopy = B.getCopyProg();
    if (!copyLocs || copyLocs.prog !== progCopy) {
        copyLocs = {
            prog: progCopy,
            uSrc: gl.getUniformLocation(progCopy, 'uSrc'),
            uViewportOrg: gl.getUniformLocation(progCopy, 'uViewportOrg'),
        };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    B.setActiveViewport(vx, vy, w, h, true);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.useProgram(progCopy);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, bucket.colorTex);
    gl.uniform1i(copyLocs.uSrc, 0);
    gl.uniform2f(copyLocs.uViewportOrg, vx, vy);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function _restoreGLState(gl) {
    if (!gl) return;
    gl.disable(gl.CULL_FACE);
    if (unitDummyDepthTex) _bindDummyDepthSamplers(gl, null);
    else gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.colorMask(true, true, true, true);
}

function _layerExtentAt(renderer, centre) {
    const cx = centre && Number.isFinite(centre[0]) ? centre[0] : 0;
    const cy = centre && Number.isFinite(centre[1]) ? centre[1] : 0;
    const cz = centre && Number.isFinite(centre[2]) ? centre[2] : 0;
    const surf = _surf();
    let maxR = surf ? surf.extentForSurfaces(renderer, cx, cy, cz) : 0;
    if (renderer && renderer._shapeLayers) {
        for (const rec of renderer._shapeLayers.values()) {
            if (!rec || !rec.visible || !rec.bounds || !Number.isFinite(rec.bounds.minX)) continue;
            const b = rec.bounds;
            const rx = Math.max(Math.abs(b.minX - cx), Math.abs(b.maxX - cx));
            const ry = Math.max(Math.abs(b.minY - cy), Math.abs(b.maxY - cy));
            const rz = Math.max(Math.abs(b.minZ - cz), Math.abs(b.maxZ - cz));
            const r = Math.hypot(rx, ry, rz) + (Number.isFinite(b.maxRad) ? b.maxRad : 0) + 2;
            if (Number.isFinite(r) && r > maxR) maxR = r;
        }
    }
    const pts = _pts();
    if (pts) maxR = pts.extentForClouds(renderer, cx, cy, cz, maxR);
    return maxR;
}

function _computeLayerScale(renderer, displayWidth, displayHeight, B, fr) {
    const vp = B.getViewport();
    const ratio = displayWidth > 0 ? vp.w / displayWidth : 1;
    if (renderer && typeof renderer._viewportScale === 'function') {
        const obj = (renderer.drawnStats && renderer.drawnStats())
            || (renderer.objectsData && renderer.objectsData[renderer.currentObjectName])
            || null;
        return renderer._viewportScale(displayWidth, displayHeight, obj) * ratio;
    }
    return B.spanFit(displayWidth, displayHeight, fr.half) * 0.85 * ratio;
}

function _cleanupEmptyFboPool(gl, canDel) {
    const surf = _surf();
    const pts = _pts();
    if (activeOwners.size === 0 && (!surf || surf.isEmpty()) && (!pts || pts.isEmpty())) {
        if (canDel) {
            for (const b of fboPool.values()) _deleteFboBucket(gl, b);
        }
        fboPool.clear();
        fboCycleRenderers.clear();
        fboCycleId = 1;
        lastBucketKey = null;
    }
}

window.py2dmolLayers = {
    hasActiveLayers(renderer) {
        if (!renderer) return false;
        const surf = _surf();
        if (surf && (surf.hasAnySurface ? surf.hasAnySurface(renderer) : surf.collectSurfaces(renderer, _surfsScratch).length > 0)) return true;
        const pts = _pts();
        if (pts && pts.hasAnyVisible(renderer)) return true;
        if (renderer._shapeLayers && renderer._shapeLayers.size > 0) {
            for (const s of renderer._shapeLayers.values()) {
                if (s && s.visible && s.primitives && s.primitives.length > 0) return true;
            }
        }
        return false;
    },

    expandRadius(renderer, baseR, framed) {
        const safeBase = (Number.isFinite(baseR) && baseR > 0) ? baseR : 30;
        const c = (renderer && renderer.viewerState && renderer.viewerState.center)
            ? [renderer.viewerState.center.x, renderer.viewerState.center.y, renderer.viewerState.center.z]
            : ((framed && framed.center) || [0, 0, 0]);
        const lr = _layerExtentAt(renderer, c);
        if (!(Number.isFinite(lr) && lr > 0)) return safeBase;
        const cap = Math.max(safeBase * 12, 500);
        return Math.min(cap, Math.max(safeBase, lr + 4));
    },

    expandZRange(renderer, zr, centre) {
        const lr = _layerExtentAt(renderer, centre);
        if (!(Number.isFinite(lr) && lr > 0)) return zr;
        const baseZ = (zr && Number.isFinite(zr[1])) ? Math.abs(zr[1]) : 50;
        const cap = Math.max(baseZ * 12, 500);
        const pad = Math.min(cap, lr + 4);
        return [Math.min(zr[0], -pad), Math.max(zr[1], pad)];
    },

    beginSceneTarget(w, h, renderer, compose, clipPlanes) {
        const B = _bridge();
        if (!B) return null;
        _syncEpoch(B);
        const gl = B.getGL();
        if (!gl || !_ensurePrograms(B, gl)) return null;
        const surf = _surf();
        if (renderer && surf) {
            const plan = _buildSurfaceLayerPlan(gl, renderer, clipPlanes, _aux(), surf, _sharedCtx());
            if (!plan.needFbo) {
                lastBeginUsedFbo = false;
                return null;
            }
        }
        _touchFboCycle(renderer);
        const b = _ensureSceneFbo(gl, w, h, true, B);
        lastBeginUsedFbo = !!b;
        return b ? (b.msaaFbo || b.fbo) : null;
    },

    compositeAndPresent(renderer, params) {
        const B = _bridge();
        if (!B || !params) { _resetLayerPlan(); return false; }
        _syncEpoch(B);
        const gl = B.getGL();
        if (!gl || !_ensurePrograms(B, gl)) { _resetLayerPlan(); return false; }
        if (renderer) activeOwners.add(renderer);
        let bucket = null;
        if (params.fbo) {
            bucket = fboByHandle.get(params.fbo) || _ensureSceneFbo(gl, params.w, params.h, false, B);
            if (!bucket) { _resetLayerPlan(); return false; }
        }
        const pts = _pts();
        try {
            if (bucket) {
                if (bucket.msaaFbo && params.fbo === bucket.msaaFbo) {
                    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bucket.msaaFbo);
                    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, bucket.fbo);
                    gl.blitFramebuffer(0, 0, params.w, params.h, 0, 0, params.w, params.h, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
                    _invalidateFbo(gl, gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
                }
                gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.fbo);
                gl.viewport(0, 0, params.w, params.h);
                params._vpOrgX = 0;
                params._vpOrgY = 0;
            } else {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                B.setActiveViewport(params.vx, params.vy, params.w, params.h, true);
                params._vpOrgX = params.vx || 0;
                params._vpOrgY = params.vy || 0;
            }

            const aux = _aux();
            const surf = _surf();
            const shared = _sharedCtx();

            const reusePlan = !!(_layerPlan.active && _layerPlan.renderer === renderer && _layerPlan.glEpoch === stLastEpoch);
            const plan = reusePlan
                ? _layerPlan
                : _buildSurfaceLayerPlan(gl, renderer, params.clipPlanes, aux, surf, shared);
            const opaqueSurfs = plan.opaqueSurfs;
            const wireSurfs = plan.wireSurfs;
            const transSurfs = plan.transSurfs;
            const clsMap = plan.clsMap;

            const shapesApi = (renderer._shapeLayers && renderer._shapeLayers.size > 0) ? _shapes() : null;
            const rotMat3 = aux.rotMat3ColMajor(params.rot, _rotBuf);
            if (shapesApi) aux.syncClipPlanesBuf(params.clipPlanes, _clipPlanesUpload);
            const shapesReady = !!(shapesApi && typeof shapesApi.ensurePrograms === 'function' && shapesApi.ensurePrograms(B, gl));

            const passes = pts.collectPasses(gl, renderer, aux, shared);
            const darkPaper = !!(params.paper && params.paper[0] < 128 && params.clearAlpha > 0.5);
            const hasSceneClouds = passes.opaqueClouds.length || passes.transClouds.length || passes.glowClouds.length;
            let hasOpaqueDepth = (params.hasSceneDepth !== undefined) ? !!params.hasSceneDepth : !!params.fbo;
            if (passes.opaqueClouds.length > 0 || opaqueSurfs.length > 0 || wireSurfs.length > 0) {
                hasOpaqueDepth = true;
            }

            const hasPointClouds = !!(hasSceneClouds || passes.frontClouds.length);
            const ptsReady = hasPointClouds ? pts.ensurePrograms(B, gl, aux) : false;

            if (ptsReady && hasPointClouds) {
                pts.bindFrameUniforms(gl, B, params, aux, shared);
                // Stage 1: opaque 'scene' point clouds write depth before surface and translucent layers
                pts.drawUnsortedClouds(gl, passes.opaqueClouds, passes.opaqueSyncs, 'scene', true, darkPaper, aux, shared);
            }

            // Stage 2: opaque molecular surfaces (with optional planar clip caps), wireframes & opaque 3D shapes
            for (let i = 0; i < opaqueSurfs.length; i++) {
                const st = opaqueSurfs[i];
                surf.drawSurface(gl, renderer, params, bucket, st, false, clsMap.get(st), aux, shared);
            }
            for (let i = 0; i < wireSurfs.length; i++) {
                const st = wireSurfs[i];
                surf.drawSurface(gl, renderer, params, bucket, st, true, clsMap.get(st), aux, shared);
            }
            if (shapesReady) {
                if (shapesApi.drawShapes(gl, renderer, params, 'opaque', rotMat3, _clipPlanesUpload)) {
                    hasOpaqueDepth = true;
                }
            }
            params._hasOpaqueDepth = hasOpaqueDepth;

            if (ptsReady && (passes.transClouds.length || passes.glowClouds.length)) {
                pts.bindFrameUniforms(gl, B, params, aux, shared);
                // Stage 3: translucent 'scene' clouds interleaved and sorted strictly back-to-front
                pts.drawSortedPass(gl, renderer, 'scene-trans', passes.transClouds, passes.transSyncs, params, 'scene', darkPaper, aux, shared);
                // Stage 4: 'glow' clouds (unsorted additive on dark paper, back-to-front sorted on light)
                if (passes.glowClouds.length) {
                    if (darkPaper) pts.drawUnsortedClouds(gl, passes.glowClouds, passes.glowSyncs, 'scene', false, true, aux, shared);
                    else pts.drawSortedPass(gl, renderer, 'scene-glow', passes.glowClouds, passes.glowSyncs, params, 'scene', false, aux, shared);
                }
            }

            // Stage 5: translucent 3D shapes & depth-peeled translucent surfaces (sorted inner-to-outer)
            if (shapesReady) {
                shapesApi.drawShapes(gl, renderer, params, 'translucent', rotMat3, _clipPlanesUpload);
            }
            for (let i = 0; i < transSurfs.length; i++) {
                const st = transSurfs[i];
                surf.drawSurface(gl, renderer, params, bucket, st, false, clsMap.get(st), aux, shared);
            }

            // Stage 6: depth-disabled 'front' overlays sorted back-to-front
            if (ptsReady && passes.frontClouds.length) {
                pts.bindFrameUniforms(gl, B, params, aux, shared);
                pts.drawSortedPass(gl, renderer, 'front', passes.frontClouds, passes.frontSyncs, params, 'front', darkPaper, aux, shared);
            }
            if (shapesReady) {
                shapesApi.drawShapes(gl, renderer, params, 'front', rotMat3, _clipPlanesUpload);
            }

            if (bucket) {
                _presentSceneToBackbuffer(gl, B, bucket, params.vx, params.vy, params.w, params.h);
                gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.fbo);
                _invalidateFbo(gl, gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            }
            return true;
        } finally {
            if (pts && typeof pts.clearPassesScratch === 'function') pts.clearPassesScratch();
            _resetLayerPlan();
            _restoreGLState(gl);
        }
    },

    compositeDeferred(renderer, displayWidth, displayHeight, z) {
        const B = _bridge();
        if (!B) return false;
        const b = lastBeginUsedFbo && lastBucketKey ? fboPool.get(lastBucketKey) : null;
        if (lastBeginUsedFbo && !b) return false;
        const vp = B.getViewport();
        const fr = B.viewSpanOf(renderer, true);
        const p = _layerPassScratch;
        p.fbo = b ? (b.msaaFbo || b.fbo) : null;
        p.hasSceneDepth = undefined;
        p.w = vp.w; p.h = vp.h; p.vx = vp.x; p.vy = vp.y;
        p.displayWidth = displayWidth; p.displayHeight = displayHeight;
        p.rot = B.currentRot();
        p.scale = _computeLayerScale(renderer, displayWidth, displayHeight, B, fr);
        p.centre = fr.centre;
        p.persp = B.isPersp();
        p.fl = B.focalLength();
        p.zRange = z || B.getActiveZRange();
        p.clearAlpha = B.getClearAlpha();
        p.paper = B.getPaper();
        p.clip = B.getClip();
        p.clipPlanes = B.getClipPlanes ? B.getClipPlanes() : null;
        try {
            return this.compositeAndPresent(renderer, p);
        } finally {
            p.fbo = null; p.rot = null; p.centre = null; p.zRange = null; p.paper = null; p.clip = null; p.clipPlanes = null;
        }
    },

    renderStandalone(renderer, ctx, displayWidth, displayHeight) {
        const B = _bridge();
        if (!B || !this.hasActiveLayers(renderer)) return false;
        if (!ctx || !ctx.canvas || !ctx.drawImage || ctx.getSerializedSvg) return false;
        const w = ctx.canvas.width, h = ctx.canvas.height;
        if (!(w > 0 && h > 0)) return false;
        if (!B.ensureAppCanvasAndGL(renderer, ctx, w, h, null, 'standalone')) return false;
        let targetInfo = B.prepareRenderTarget(renderer, ctx, w, h, null);
        if (!targetInfo) return false;
        const sw = B.checkDeferredSoftwareGL(renderer, ctx, w, h, null, 'standalone');
        if (sw === false) return false;
        if (sw) targetInfo = sw;
        B.syncDirectGroupSurface(renderer, targetInfo);
        const vp = B.getViewport();
        if (!B.bufferFits(vp.w, vp.h)) return false;

        const vs = renderer.viewerState || {};
        B.setRot(vs.rotation);
        B.setOrtho(vs.ortho);
        B.setZoomExact(vs.zoom || 1);
        B.setPixelRatio(displayWidth > 0 ? vp.w / displayWidth : 1);
        B.setClearAlpha(renderer.isTransparent ? 0 : 1);
        B.setFocalLength(vs.focalLength);
        const clipOn = renderer.clipSlabOn && renderer.clipSlabOn();
        B.setClipSlab(clipOn ? renderer.clipNear : 0, clipOn ? renderer.clipFar : 0,
            renderer.clipFadeWidth ? renderer.clipFadeWidth() : 0);
        const fr = B.viewSpanOf(renderer, true);
        if (B.setClipPlanes) {
            B.setClipPlanes(renderer._viewSpaceClipPlanes ? renderer._viewSpaceClipPlanes(fr.centre, B.currentRot()) : null);
        }
        const bgRgba = _aux().parseCssRgba255(renderer.backgroundColor || '#ffffff', [255, 255, 255, 255]);
        const bgLuma = 0.2126 * bgRgba[0] + 0.7152 * bgRgba[1] + 0.0722 * bgRgba[2];
        B.setPaper([bgRgba[0], bgRgba[1], bgRgba[2]], bgLuma < 128 ? 255 : 0);

        _syncEpoch(B);
        const gl = B.getGL();
        if (!gl || !_ensurePrograms(B, gl)) return false;
        const clipPlanesNow = B.getClipPlanes ? B.getClipPlanes() : [];
        const plan = _buildSurfaceLayerPlan(gl, renderer, clipPlanesNow, _aux(), _surf(), _sharedCtx());
        const needFbo = plan.needFbo;
        if (needFbo) _touchFboCycle(renderer);
        const bucket = needFbo ? _ensureSceneFbo(gl, vp.w, vp.h, false, B) : null;
        if (needFbo && !bucket) { _resetLayerPlan(); return false; }
        const fbo = bucket ? bucket.fbo : null;
        const extR = _layerExtentAt(renderer, fr.centre);
        const zR = Math.max(30, Math.min(5000, (Number.isFinite(extR) ? extR : 30) + 4));
        const ratio = displayWidth > 0 ? vp.w / displayWidth : 1;
        const scale = _computeLayerScale(renderer, displayWidth, displayHeight, B, fr);

        try {
            if (fbo) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
                gl.viewport(0, 0, vp.w, vp.h);
            } else {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                B.setActiveViewport(vp.x, vp.y, vp.w, vp.h, true);
            }
            B.clearToPaper();
            gl.clearDepth(1.0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            _layerStandaloneZ[0] = -zR;
            _layerStandaloneZ[1] = zR;
            const p = _layerPassScratch;
            p.fbo = fbo;
            p.hasSceneDepth = false;
            p.w = vp.w; p.h = vp.h; p.vx = vp.x; p.vy = vp.y;
            p.displayWidth = displayWidth; p.displayHeight = displayHeight;
            p.rot = B.currentRot();
            p.scale = scale;
            p.centre = fr.centre;
            p.persp = B.isPersp();
            p.fl = B.focalLength();
            p.zRange = _layerStandaloneZ;
            p.clearAlpha = B.getClearAlpha();
            p.paper = B.getPaper();
            p.clip = B.getClip();
            p.clipPlanes = clipPlanesNow;
            this.compositeAndPresent(renderer, p);
            renderer._viewScale = scale / (ratio || 1);
            B.finishRenderTarget(renderer, ctx, null, targetInfo);
            return true;
        } finally {
            _layerPassScratch.fbo = null;
            _layerPassScratch.rot = null;
            _layerPassScratch.centre = null;
            _layerPassScratch.zRange = null;
            _layerPassScratch.paper = null;
            _layerPassScratch.clip = null;
            _layerPassScratch.clipPlanes = null;
            _restoreGLState(gl);
        }
    },

    releaseSurface(renderer, id) {
        const B = _bridge();
        const gl = B ? B.getGL() : null;
        const surf = _surf();
        if (surf) surf.releaseSurface(gl, _canDeleteGL(gl), renderer, id, _aux());
    },

    releaseUnusedSurfaceMeshes(renderer) {
        const B = _bridge();
        const gl = B ? B.getGL() : null;
        const surf = _surf();
        if (surf && typeof surf.releaseUnusedMeshes === 'function') {
            surf.releaseUnusedMeshes(gl, _canDeleteGL(gl), renderer);
        }
    },

    releaseShape(renderer, id) {
        const B = _bridge();
        const gl = B ? B.getGL() : null;
        const shapes = _shapes();
        if (shapes && typeof shapes.releaseShape === 'function') {
            shapes.releaseShape(_canDeleteGL(gl) ? gl : null, renderer, id || 'default');
        }
    },

    releaseCloud(renderer, id) {
        const B = _bridge();
        const gl = B ? B.getGL() : null;
        const pts = _pts();
        if (pts) pts.releaseCloud(gl, _canDeleteGL(gl), renderer, id, _aux());
    },

    releaseOwner(renderer) {
        const B = _bridge();
        const gl = B ? B.getGL() : null;
        const canDel = _canDeleteGL(gl);
        const surf = _surf();
        if (surf) surf.releaseOwner(gl, canDel, renderer);
        const shapes = _shapes();
        if (shapes && typeof shapes.releaseOwner === 'function') {
            shapes.releaseOwner(canDel ? gl : null, renderer);
        }
        const pts = _pts();
        if (pts) pts.releaseOwner(gl, canDel, renderer);
        activeOwners.delete(renderer);
        fboCycleRenderers.delete(renderer);
        if (_layerPlan.renderer === renderer) _resetLayerPlan();
        _cleanupEmptyFboPool(gl, canDel);
    },

    releaseOwnerIfEmpty(renderer) {
        if (!renderer) return;
        const hasSurf = !!(renderer._surfaceLayer || (renderer._surfaceLayers && renderer._surfaceLayers.size > 0));
        const hasPts = !!(renderer._pointLayers && renderer._pointLayers.size > 0);
        const hasShapes = !!(renderer._shapeLayers && renderer._shapeLayers.size > 0);
        if (!hasSurf && !hasPts && !hasShapes) {
            this.releaseOwner(renderer);
        }
    },

    stats() {
        let lastB = null;
        if (lastBucketKey && fboPool.has(lastBucketKey)) lastB = fboPool.get(lastBucketKey);
        else if (fboPool.size > 0) {
            for (const b of fboPool.values()) lastB = b;
        }
        const surfStats = _surf() ? _surf().stats() : { surfacePalCount: 0, meshLruCount: 0, meshGlBytes: 0 };
        const pts = _pts();
        const shapes = _shapes();
        return {
            hasFbo: fboPool.size > 0,
            fboCount: fboPool.size,
            fboBytes: _currentFboBytes(),
            peakFboBytes,
            fboPoolByteCap: MAX_FBO_POOL_BYTES,
            fboW: lastB ? lastB.w : 0,
            fboH: lastB ? lastB.h : 0,
            msaaSamples: lastB ? lastB.samples : 0,
            cloudCount: pts ? pts.count() : 0,
            surfacePalCount: surfStats.surfacePalCount,
            shapeCount: shapes && typeof shapes.count === 'function' ? shapes.count() : 0,
            cmapCount: cmapTexMap.size,
            meshLruCount: surfStats.meshLruCount,
            meshGlBytes: surfStats.meshGlBytes || 0,
            ownerCount: activeOwners.size,
            epoch: stLastEpoch,
        };
    },
};
})();
