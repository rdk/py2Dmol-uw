// ============================================================================
// src/cartoon/paintgl_progs.js
// -----------------------------
// AI Context: SHADER PROGRAM LINKING, LOC CACHES, VAOS, CACHE CONFIG & INITGL
// Extracted from src/cartoon/paintgl.js via the shared _h host-bridge factory.
// ============================================================================
(function () {
'use strict';

window.py2dmolPaintGLProgs = function (_h) {

function getP3AttrLocs(p) {
    let locs = _h.p3ALocCache.get(p);
    if (!locs) {
        locs = new Int32Array(_h.P3_ATTR_NAMES.length);
        for (let i = 0; i < _h.P3_ATTR_NAMES.length; i++) locs[i] = _h.aLoc(p, _h.P3_ATTR_NAMES[i]);
        _h.p3ALocCache.set(p, locs);
    }
    return locs;
}

function bindPackedFillVAO(p, baseOffBytes) {
    const locs = _h.getP3AttrLocs(p);
    for (let i = 0; i < 4; i++) {
        const l = locs[i];
        if (l < 0) continue;
        _h.gl.enableVertexAttribArray(l);
        _h.gl.vertexAttribPointer(l, 3, _h.gl.FLOAT, false, _h.FILL_BYTES, baseOffBytes + _h.P3_ATTR_OFFS[i]);
        _h.gl.vertexAttribDivisor(l, 1);
    }
    for (let i = 4; i < 8; i++) {
        const l = locs[i];
        if (l < 0) continue;
        _h.gl.enableVertexAttribArray(l);
        _h.gl.vertexAttribPointer(l, 4, _h.gl.SHORT, true, _h.FILL_BYTES, baseOffBytes + _h.P3_ATTR_OFFS[i]);
        _h.gl.vertexAttribDivisor(l, 1);
    }
    for (let i = 8; i < 10; i++) {
        const l = locs[i];
        if (l < 0) continue;
        _h.gl.enableVertexAttribArray(l);
        _h.gl.vertexAttribPointer(l, 4, _h.gl.UNSIGNED_BYTE, false, _h.FILL_BYTES, baseOffBytes + _h.P3_ATTR_OFFS[i]);
        _h.gl.vertexAttribDivisor(l, 1);
    }
    const lId = locs[10];
    if (lId >= 0) {
        _h.gl.enableVertexAttribArray(lId);
        _h.gl.vertexAttribPointer(lId, 2, _h.gl.FLOAT, false, _h.FILL_BYTES, baseOffBytes + 88);
        _h.gl.vertexAttribDivisor(lId, 1);
    }
}

function getPInkAttrLocs(p) {
    let locs = _h.pInkALocCache.get(p);
    if (!locs) {
        locs = new Int32Array(_h.PINK_ATTR_NAMES.length);
        for (let i = 0; i < _h.PINK_ATTR_NAMES.length; i++) locs[i] = _h.aLoc(p, _h.PINK_ATTR_NAMES[i]);
        _h.pInkALocCache.set(p, locs);
    }
    return locs;
}

function bindPackedInkVAO(p) {
    const locs = _h.getPInkAttrLocs(p);
    if (locs[0] >= 0) { _h.gl.enableVertexAttribArray(locs[0]); _h.gl.vertexAttribPointer(locs[0], 3, _h.gl.FLOAT, false, _h.EDGE_BYTES, 0); _h.gl.vertexAttribDivisor(locs[0], 1); }
    if (locs[1] >= 0) { _h.gl.enableVertexAttribArray(locs[1]); _h.gl.vertexAttribPointer(locs[1], 3, _h.gl.FLOAT, false, _h.EDGE_BYTES, 12); _h.gl.vertexAttribDivisor(locs[1], 1); }
    if (locs[2] >= 0) { _h.gl.enableVertexAttribArray(locs[2]); _h.gl.vertexAttribPointer(locs[2], 4, _h.gl.SHORT, true, _h.EDGE_BYTES, 24); _h.gl.vertexAttribDivisor(locs[2], 1); }
    if (locs[3] >= 0) { _h.gl.enableVertexAttribArray(locs[3]); _h.gl.vertexAttribPointer(locs[3], 4, _h.gl.SHORT, true, _h.EDGE_BYTES, 32); _h.gl.vertexAttribDivisor(locs[3], 1); }
    if (locs[4] >= 0) { _h.gl.enableVertexAttribArray(locs[4]); _h.gl.vertexAttribPointer(locs[4], 2, _h.gl.FLOAT, false, _h.EDGE_BYTES, 40); _h.gl.vertexAttribDivisor(locs[4], 1); }
    if (locs[5] >= 0) { _h.gl.enableVertexAttribArray(locs[5]); _h.gl.vertexAttribPointer(locs[5], 4, _h.gl.UNSIGNED_BYTE, false, _h.EDGE_BYTES, 48); _h.gl.vertexAttribDivisor(locs[5], 1); }
    if (locs[6] >= 0) { _h.gl.enableVertexAttribArray(locs[6]); _h.gl.vertexAttribPointer(locs[6], 1, _h.gl.FLOAT, false, _h.EDGE_BYTES, 52); _h.gl.vertexAttribDivisor(locs[6], 1); }
}

function getPDrawULocs(p) {
    let ul = _h.pDrawULocCache.get(p);
    if (!ul) {
        ul = {
            uStations: _h.uLoc(p, 'uStations'),
            uStationW: _h.uLoc(p, 'uStationW'),
            uPieces: _h.uLoc(p, 'uPieces'),
            uPieceW: _h.uLoc(p, 'uPieceW'),
            uRot: _h.uLoc(p, 'uRot'),
            uSize: _h.uLoc(p, 'uSize'),
            uViewportOrg: _h.uLoc(p, 'uViewportOrg'),
            uZRange: _h.uLoc(p, 'uZRange'),
            uShift: _h.uLoc(p, 'uShift'),
            uShadeRange: _h.uLoc(p, 'uShadeRange'),
            uScale: _h.uLoc(p, 'uScale'),
            uPersp: _h.uLoc(p, 'uPersp'),
            uFL: _h.uLoc(p, 'uFL'),
            uShowRibbon: _h.uLoc(p, 'uShowRibbon'),
            uShowSticks: _h.uLoc(p, 'uShowSticks'),
            uDiscInk: _h.uLoc(p, 'uDiscInk'),
            uVis: _h.uLoc(p, 'uVis'),
            uVisW: _h.uLoc(p, 'uVisW'),
            uVisN: _h.uLoc(p, 'uVisN'),
            uPal: _h.uLoc(p, 'uPal'),
            uPalW: _h.uLoc(p, 'uPalW'),
            uFlatCull: _h.uLoc(p, 'uFlatCull'),
            uPaper: _h.uLoc(p, 'uPaper'),
            uShadeAmt: _h.uLoc(p, 'uShadeAmt'),
            uInnerShade: _h.uLoc(p, 'uInnerShade'),
            uTintK0: _h.uLoc(p, 'uTintK0'),
            uTintK1: _h.uLoc(p, 'uTintK1'),
            uHiGain: _h.uLoc(p, 'uHiGain'),
            uKnee: _h.uLoc(p, 'uKnee'),
            uStickKnee: _h.uLoc(p, 'uStickKnee'),
            uDepthFloor: _h.uLoc(p, 'uDepthFloor'),
            uCel: _h.uLoc(p, 'uCel'),
            uExact: _h.uLoc(p, 'uExact'),
            uZOnly: _h.uLoc(p, 'uZOnly'),
            uAOTex: _h.uLoc(p, 'uAOTex'),
            uSizeF: _h.uLoc(p, 'uSizeF'),
            uAOTexel: _h.uLoc(p, 'uAOTexel'),
            uAOUVMax: _h.uLoc(p, 'uAOUVMax'),
            uUseAO: _h.uLoc(p, 'uUseAO'),
            uAOAmt: _h.uLoc(p, 'uAOAmt'),
        };
        _h.pDrawULocCache.set(p, ul);
    }
    return ul;
}

function getPInkULocs(p) {
    let ul = _h.pDrawULocCache.get(p);
    if (!ul) {
        ul = {
            uRot: _h.uLoc(p, 'uRot'),
            uSize: _h.uLoc(p, 'uSize'),
            uViewportOrg: _h.uLoc(p, 'uViewportOrg'),
            uZRange: _h.uLoc(p, 'uZRange'),
            uShift: _h.uLoc(p, 'uShift'),
            uShadeRange: _h.uLoc(p, 'uShadeRange'),
            uScale: _h.uLoc(p, 'uScale'),
            uVis: _h.uLoc(p, 'uVis'),
            uVisW: _h.uLoc(p, 'uVisW'),
            uVisN: _h.uLoc(p, 'uVisN'),
            uPersp: _h.uLoc(p, 'uPersp'),
            uFL: _h.uLoc(p, 'uFL'),
            uShowRibbon: _h.uLoc(p, 'uShowRibbon'),
            uShowSticks: _h.uLoc(p, 'uShowSticks'),
            uWidth: _h.uLoc(p, 'uWidth'),
            uBias: _h.uLoc(p, 'uBias'),
            uInkTint: _h.uLoc(p, 'uInkTint'),
            uHandoff: _h.uLoc(p, 'uHandoff'),
            uBiasMax: _h.uLoc(p, 'uBiasMax'),
            uInkBase: _h.uLoc(p, 'uInkBase'),
            uInkFloor: _h.uLoc(p, 'uInkFloor'),
            uPaperInk: _h.uLoc(p, 'uPaperInk'),
            uPal: _h.uLoc(p, 'uPal'),
            uPalW: _h.uLoc(p, 'uPalW'),
        };
        _h.pDrawULocCache.set(p, ul);
    }
    return ul;
}

function getPTubeULocs(p) {
    let ul = _h.pDrawULocCache.get(p);
    if (!ul) {
        ul = {
            uViewportOrg: _h.uLoc(p, 'uViewportOrg'),
            uVis: _h.uLoc(p, 'uVis'),
            uVisW: _h.uLoc(p, 'uVisW'),
            uVisN: _h.uLoc(p, 'uVisN'),
            uRot: _h.uLoc(p, 'uRot'),
            uSize: _h.uLoc(p, 'uSize'),
            uShift: _h.uLoc(p, 'uShift'),
            uZRange: _h.uLoc(p, 'uZRange'),
            uScale: _h.uLoc(p, 'uScale'),
            uPersp: _h.uLoc(p, 'uPersp'),
            uFL: _h.uLoc(p, 'uFL'),
            uRatio: _h.uLoc(p, 'uRatio'),
            uDepthCue: _h.uLoc(p, 'uDepthCue'),
            uSizeF: _h.uLoc(p, 'uSizeF'),
            uZOnly: _h.uLoc(p, 'uZOnly'),
            uUseAO: _h.uLoc(p, 'uUseAO'),
            uGrowPx: _h.uLoc(p, 'uGrowPx'),
            uPushZ: _h.uLoc(p, 'uPushZ'),
            uSkirtZ: _h.uLoc(p, 'uSkirtZ'),
            uEndCaps: _h.uLoc(p, 'uEndCaps'),
            uCapZ: _h.uLoc(p, 'uCapZ'),
            uDarken: _h.uLoc(p, 'uDarken'),
            uLit: _h.uLoc(p, 'uLit'),
            uAOTex: _h.uLoc(p, 'uAOTex'),
            uAOTexel: _h.uLoc(p, 'uAOTexel'),
            uAOUVMax: _h.uLoc(p, 'uAOUVMax'),
        };
        _h.pDrawULocCache.set(p, ul);
    }
    return ul;
}

function setRotMat3(R) {
    _h.rotMat3[0] = R[0][0]; _h.rotMat3[1] = R[1][0]; _h.rotMat3[2] = R[2][0];
    _h.rotMat3[3] = R[0][1]; _h.rotMat3[4] = R[1][1]; _h.rotMat3[5] = R[2][1];
    _h.rotMat3[6] = R[0][2]; _h.rotMat3[7] = R[1][2]; _h.rotMat3[8] = R[2][2];
    return _h.rotMat3;
}

function uLoc(p, name) {
    let m = _h.uLocCache.get(p);
    if (!m) _h.uLocCache.set(p, m = Object.create(null));
    const v = m[name];
    return v !== undefined ? v : (m[name] = _h.gl.getUniformLocation(p, name));
}

function getCommonULocs(p) {
    let cl = _h.commonULocCache.get(p);
    if (!cl) {
        cl = {
            uClipNear: _h.uLoc(p, 'uClipNear'),
            uClipFar: _h.uLoc(p, 'uClipFar'),
            uClipFade: _h.uLoc(p, 'uClipFade'),
            uClipPlaneCount: _h.uLoc(p, 'uClipPlaneCount'),
            uClipPlanes: _h.uLoc(p, 'uClipPlanes[0]'),
            uClipView: _h.uLoc(p, 'uClipView'),
            uStateOn: _h.uLoc(p, 'uStateOn'),
            uHoverTint: _h.uLoc(p, 'uHoverTint'),
            uSelectTint: _h.uLoc(p, 'uSelectTint'),
            uDimTint: _h.uLoc(p, 'uDimTint'),
            uPaperTex: _h.uLoc(p, 'uPaperTex'),
            uPaperSize: _h.uLoc(p, 'uPaperSize'),
            uGrainK: _h.uLoc(p, 'uGrainK'),
            uPencil: _h.uLoc(p, 'uPencil'),
        };
        _h.commonULocCache.set(p, cl);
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
    const c = p._uc || _h.uCacheOf(p);
    if (c[slot] !== v) { c[slot] = v; _h.gl.uniform1f(loc, v); }
}

function setU1i(p, slot, loc, v) {
    if (loc === null) return;
    const c = p._uc || _h.uCacheOf(p);
    if (c[slot] !== v) { c[slot] = v; _h.gl.uniform1i(loc, v); }
}

function setU2f(p, slot, loc, a, b) {
    if (loc === null) return;
    const c = p._uc || _h.uCacheOf(p);
    if (c[slot] !== a || c[slot + 1] !== b) { c[slot] = a; c[slot + 1] = b; _h.gl.uniform2f(loc, a, b); }
}

function setU3f(p, slot, loc, a, b, d) {
    if (loc === null) return;
    const c = p._uc || _h.uCacheOf(p);
    if (c[slot] !== a || c[slot + 1] !== b || c[slot + 2] !== d) {
        c[slot] = a; c[slot + 1] = b; c[slot + 2] = d;
        _h.gl.uniform3f(loc, a, b, d);
    }
}

function setU4f(p, slot, loc, a, b, d, e) {
    if (loc === null) return;
    const c = p._uc || _h.uCacheOf(p);
    if (c[slot] !== a || c[slot + 1] !== b || c[slot + 2] !== d || c[slot + 3] !== e) {
        c[slot] = a; c[slot + 1] = b; c[slot + 2] = d; c[slot + 3] = e;
        _h.gl.uniform4f(loc, a, b, d, e);
    }
}

function aLoc(p, name) {
    let m = _h.aLocCache.get(p);
    if (!m) _h.aLocCache.set(p, m = Object.create(null));
    const v = m[name];
    return v !== undefined ? v : (m[name] = _h.gl.getAttribLocation(p, name));
}

function getOrCreateVAO(key, vbo, setupFn) {
    let rec = _h.bufVaoMap.get(vbo);
    if (!rec) _h.bufVaoMap.set(vbo, rec = new Map());
    let vao = rec.get(key);
    if (!vao) {
        vao = _h.gl.createVertexArray();
        _h.gl.bindVertexArray(vao);
        _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, vbo);
        setupFn();
        _h.gl.bindBuffer(_h.gl.ELEMENT_ARRAY_BUFFER, _h.quadIdx);
        rec.set(key, vao);
    } else {
        _h.gl.bindVertexArray(vao);
    }
    return vao;
}

function trackGL(h) { if (h) _h.liveGLHandles.add(h); return h; }

function dropGLBuf(b) {
    if (!b || !_h.liveGLHandles.delete(b)) return;
    const rec = _h.bufVaoMap.get(b);
    if (rec) {
        if (_h.gl) {
            for (const vao of rec.values()) _h.gl.deleteVertexArray(vao);
        }
        _h.bufVaoMap.delete(b);
    }
    if (_h.gl) _h.gl.deleteBuffer(b);
}

function dropGLTex(t) {
    if (!t || !_h.liveGLHandles.delete(t)) return;
    if (_h.gl) _h.gl.deleteTexture(t);
}

function isLiveGL(h) { return !!(_h.gl && h && _h.liveGLHandles.has(h)); }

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
    const fn = delta > 0 ? _h.incRef : _h.decRef;
    fn(_h.cachedMeshRefs.glFillBuf, entry.glFillBuf);
    fn(_h.cachedMeshRefs.glEdgeBuf, entry.glEdgeBuf);
    fn(_h.cachedMeshRefs.glPalTex, entry.glPalTex);
}

function adjustTubeEntryRefs(entry, delta) {
    if (!entry) return;
    const fn = delta > 0 ? _h.incRef : _h.decRef;
    fn(_h.cachedTubeRefs.glTubeBuf, entry.glTubeBuf);
}

function isCachedHandle(field, handle) {
    if (!handle) return false;
    const m = _h.cachedMeshRefs[field];
    return !!(m && m.has(handle));
}

function isCachedTubeHandle(field, handle) {
    if (!handle) return false;
    const m = _h.cachedTubeRefs[field];
    return !!(m && m.has(handle));
}

function freeTubeGL(t) {
    if (!t) return;
    if (_h.gl && t.glTubeBuf && t.glTubeBuf !== _h.bufTube && !_h.isCachedTubeHandle('glTubeBuf', t.glTubeBuf)) {
        _h.dropGLBuf(t.glTubeBuf);
    }
    t.glTubeBuf = null;
}

function meshCacheSet(k, e) {
    if (_h.meshCache.has(k)) {
        const old = _h.meshCache.get(k);
        _h.adjustMeshEntryRefs(old, -1);
        if (old) old._inMeshCache = false;
        _h.meshCacheBytesTotal -= (old && old.bytes) || 0;
        _h.meshCache.delete(k);
    }
    _h.meshCache.set(k, e);
    _h.adjustMeshEntryRefs(e, 1);
    if (e) e._inMeshCache = true;
    _h.meshCacheBytesTotal += (e && e.bytes) || 0;
}

function meshCacheDelete(k) {
    const e = _h.meshCache.get(k);
    if (!e && !_h.meshCache.has(k)) return undefined;
    _h.adjustMeshEntryRefs(e, -1);
    if (e) e._inMeshCache = false;
    _h.meshCache.delete(k);
    _h.meshCacheBytesTotal -= (e && e.bytes) || 0;
    if (_h.meshCacheBytesTotal < 0) _h.meshCacheBytesTotal = 0;
    return e;
}

function meshCacheClear() {
    for (const e of _h.meshCache.values()) if (e) e._inMeshCache = false;
    _h.cachedMeshRefs.glFillBuf.clear();
    _h.cachedMeshRefs.glEdgeBuf.clear();
    _h.cachedMeshRefs.glPalTex.clear();
    _h.meshCache.clear();
    _h.meshCacheBytesTotal = 0;
}

function tubeCacheSet(k, e) {
    if (_h.tubeCache.has(k)) {
        const old = _h.tubeCache.get(k);
        _h.adjustTubeEntryRefs(old, -1);
        if (old) old._inTubeCache = false;
        _h.tubeCacheBytesTotal -= (old && old.bytes) || 0;
        _h.tubeCache.delete(k);
    }
    _h.tubeCache.set(k, e);
    _h.adjustTubeEntryRefs(e, 1);
    if (e) e._inTubeCache = true;
    _h.tubeCacheBytesTotal += (e && e.bytes) || 0;
}

function tubeCacheDelete(k) {
    const e = _h.tubeCache.get(k);
    if (!e && !_h.tubeCache.has(k)) return undefined;
    _h.adjustTubeEntryRefs(e, -1);
    if (e) e._inTubeCache = false;
    _h.tubeCache.delete(k);
    _h.tubeCacheBytesTotal -= (e && e.bytes) || 0;
    if (_h.tubeCacheBytesTotal < 0) _h.tubeCacheBytesTotal = 0;
    return e;
}

function tubeCacheClear() {
    for (const e of _h.tubeCache.values()) if (e) e._inTubeCache = false;
    _h.cachedTubeRefs.glTubeBuf.clear();
    _h.tubeCache.clear();
    _h.tubeCacheBytesTotal = 0;
}

function clearTubeCache() {
    const entries = Array.from(_h.tubeCache.values());
    const sp = _h.spareTube;
    _h.spareTube = null;
    _h.activeTubeEntry = null;
    _h.tubeCacheClear();
    for (const entry of entries) _h.freeTubeGL(entry);
    if (sp) _h.freeTubeGL(sp);
    _h.tubeLive = null;
    _h.tubeSig = null;
    _h.tubeOwner = null;
    _h.tubeCount = 0;
    if (typeof window !== 'undefined' && _h._DBG.spareTube) _h._DBG.spareTube = null;
}

function countLiveOwnersFast() {
    if (typeof window === 'undefined' || !window.py2dmol_viewers) return 0;
    if (_h.voTickActive && _h.liveOwnersCached >= 0 && _h.liveOwnersVoSize === _h._DIRECT.getVoViewers().size) {
        return _h.liveOwnersCached;
    }
    const vs = window.py2dmol_viewers;
    let n = 0;
    for (const id in vs) {
        const v = vs[id];
        const r = v && v.renderer;
        if (r && (!r.canvas || r.canvas.isConnected !== false)) n++;
    }
    if (_h.voTickActive) {
        _h.liveOwnersCached = n;
        _h.liveOwnersVoSize = _h._DIRECT.getVoViewers().size;
    }
    return n;
}

function effectiveMeshCacheMaxEntries() {
    if (_h.meshCacheUserCap) return _h.meshCacheMaxEntries;
    const nLive = _h.countLiveOwnersFast();
    return nLive > 0 ? Math.max(_h.meshCacheMaxEntries, nLive * 2) : _h.meshCacheMaxEntries;
}

function freeMeshGL(m) {
    if (!m) return;
    if (_h.gl) {
        if (m.glFillBuf && m.glFillBuf !== _h.buf3 && !_h.isCachedHandle('glFillBuf', m.glFillBuf)) _h.dropGLBuf(m.glFillBuf);
        if (m.glEdgeBuf && m.glEdgeBuf !== _h.bufInk && !_h.isCachedHandle('glEdgeBuf', m.glEdgeBuf)) _h.dropGLBuf(m.glEdgeBuf);
        if (m.glPalTex && m.glPalTex !== _h.palTex && !_h.isCachedHandle('glPalTex', m.glPalTex)) _h.dropGLTex(m.glPalTex);
    }
    m.glFillBuf = null;
    m.glEdgeBuf = null;
    m.glPalTex = null;
    m.glPalW = 0;
    m.glPalH = 0;
    m.glPalSig = '';
}

function releaseUnsharedLiveGL(keepFill, keepEdge, keepPal) {
    if (!_h.gl) return;
    if (_h.buf3 && _h.buf3 !== keepFill && !_h.isCachedHandle('glFillBuf', _h.buf3)) _h.dropGLBuf(_h.buf3);
    if (_h.bufInk && _h.bufInk !== keepEdge && !_h.isCachedHandle('glEdgeBuf', _h.bufInk)) _h.dropGLBuf(_h.bufInk);
    if (_h.palTex && _h.palTex !== keepPal && !_h.isCachedHandle('glPalTex', _h.palTex)) _h.dropGLTex(_h.palTex);
}

function clearCacheEntries() {
    const entries = Array.from(_h.meshCache.values());
    const sp = _h.spareMesh;
    _h.spareMesh = null;
    _h.activeCacheEntry = null;
    _h.meshCacheClear();
    for (const entry of entries) _h.freeMeshGL(entry);
    if (sp) _h.freeMeshGL(sp);
    if (typeof window !== 'undefined' && _h._DBG.spareMesh) _h._DBG.spareMesh = null;
}

function clearMeshCache() {
    _h.clearCacheEntries();
    _h.lastFillBytes = 0;
    _h.lastEdgeBytes = 0;
    _h.appOwner = null;
}

function meshCacheStats() {
    let bytes = 0;
    let cpuBytes = 0;
    for (const entry of _h.meshCache.values()) {
        if (!entry) continue;
        bytes += entry.bytes || 0;
        if (entry.fill) cpuBytes += entry.fill.byteLength;
        if (entry.edges) cpuBytes += entry.edges.byteLength;
    }
    let tubeBytes = 0;
    for (const entry of _h.tubeCache.values()) {
        if (!entry) continue;
        tubeBytes += entry.bytes || 0;
        if (entry.data) cpuBytes += entry.data.byteLength;
    }
    return {
        entries: _h.meshCache.size,
        tubeEntries: _h.tubeCache.size,
        bytes,
        tubeBytes,
        cpuBytes,
        maxEntries: _h.effectiveMeshCacheMaxEntries(),
        maxBytes: _h.meshCacheMaxBytes,
    };
}

function setMeshCacheConfig(opts) {
    const parseCap = (v, floorInt) => {
        if (v === Infinity) return Infinity;
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return floorInt ? Math.floor(v) : v;
        return undefined;
    };
    if (opts === null || opts === 'auto') {
        _h.meshCacheMaxEntries = 16;
        _h.meshCacheUserCap = false;
    } else if (typeof opts === 'number') {
        const cap = parseCap(opts, true);
        if (cap !== undefined) { _h.meshCacheMaxEntries = cap; _h.meshCacheUserCap = true; }
    } else if (opts && typeof opts === 'object') {
        if (opts.maxEntries === null || opts.maxEntries === 'auto') {
            _h.meshCacheMaxEntries = 16;
            _h.meshCacheUserCap = false;
        } else {
            const cap = parseCap(opts.maxEntries, true);
            if (cap !== undefined) { _h.meshCacheMaxEntries = cap; _h.meshCacheUserCap = true; }
        }
        const maxB = parseCap(opts.maxBytes, false);
        if (maxB !== undefined) _h.meshCacheMaxBytes = maxB;
    }
    _h.evictMeshCache(_h.appSig);
    _h.evictTubeCache(_h.tubeSig);
    return _h.meshCacheStats();
}

function setKeepMeshArrays(on) {
    _h.keepArrays = !!on;
    if (!on) { _h.lastFill = null; _h.lastEdges = null; _h.clearMeshCache(); }
}

function noteGroupFramePresented() {
    const tl = typeof document !== 'undefined' && document.timeline ? document.timeline.currentTime : null;
    if (typeof tl === 'number' && Number.isFinite(tl)) {
        if (tl !== _h.lastGroupFrameToken) {
            _h.lastGroupFrameToken = tl;
            _h.groupFrames++;
        }
        return;
    }
    _h.groupFrames++;
}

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
    if (_h.maxBackingCache > 0) return _h.maxBackingCache;
    if (!_h.gl) return 4096;
    const vp = _h.gl.getParameter(_h.gl.MAX_VIEWPORT_DIMS);
    const maxVp = vp ? Math.min(vp[0] || 4096, vp[1] || 4096) : 4096;
    const maxTex = _h.gl.getParameter(_h.gl.MAX_TEXTURE_SIZE) || 4096;
    const maxRb = _h.gl.getParameter(_h.gl.MAX_RENDERBUFFER_SIZE) || 4096;
    _h.maxBackingCache = Math.max(256, Math.min(4096, maxVp, maxTex, maxRb));
    return _h.maxBackingCache;
}

function bucketDim(n) {
    const req = Math.max(1, Math.round(n));
    const maxDim = _h.maxGLBackingDim();
    if (req >= maxDim) return maxDim;
    const step = _h.softwareGL
        ? (req > 512 ? 128 : 64)
        : (req > 2048 ? 512 : (req > 512 ? 256 : 64));
    return Math.min(maxDim, Math.ceil(req / step) * step);
}

function growCanvasBucket(cv, minW, minH) {
    const bw = _h.bucketDim(minW);
    const bh = _h.bucketDim(minH);
    if (!cv.width || !cv.height || cv.width < minW || cv.height < minH) {
        cv.width = Math.max(cv.width || 0, bw);
        cv.height = Math.max(cv.height || 0, bh);
        if (cv === _h.appCv) {
            _h.appResizes++;
            _h.appShrinkFrames = 0; _h.appShrinkMaxW = 0; _h.appShrinkMaxH = 0;
        }
        return true;
    }
    if (cv === _h.appCv) {
        _h.appShrinkMaxW = Math.max(_h.appShrinkMaxW, bw);
        _h.appShrinkMaxH = Math.max(_h.appShrinkMaxH, bh);
        _h.appShrinkFrames++;
        if (_h.appShrinkMaxW * _h.appShrinkMaxH > cv.width * cv.height * 0.5) {
            _h.appShrinkFrames = 0; _h.appShrinkMaxW = 0; _h.appShrinkMaxH = 0;
        } else if (_h.appShrinkFrames >= _h.APP_SHRINK_FRAMES && (_h.appShrinkMaxW < cv.width || _h.appShrinkMaxH < cv.height)) {
            cv.width = _h.appShrinkMaxW;
            cv.height = _h.appShrinkMaxH;
            _h.appResizes++;
            _h.appShrinkFrames = 0; _h.appShrinkMaxW = 0; _h.appShrinkMaxH = 0;
            return true;
        }
    }
    return false;
}

function setActiveViewport(x, y, w, h, toScreen) {
    _h.gl.viewport(x, y, w, h);
    _h.gl.enable(_h.gl.SCISSOR_TEST);
    if (toScreen && _h.activeClip) {
        const x0 = Math.max(x, _h.activeScX);
        const y0 = Math.max(y, _h.activeScY);
        const x1 = Math.min(x + w, _h.activeScX + _h.activeScW);
        const y1 = Math.min(y + h, _h.activeScY + _h.activeScH);
        _h.gl.scissor(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
    } else {
        _h.gl.scissor(x, y, w, h);
    }
}

function pruneGpuFences() {
    if (!_h.gl || !_h.activeFences.length) {
        if (!_h.gl) _h.activeFences.length = 0;
        return 0;
    }
    while (_h.activeFences.length > 0) {
        const f = _h.activeFences[0];
        let st = _h.gl.SIGNALED;
        try { st = _h.gl.getSyncParameter(f, _h.gl.SYNC_STATUS); } catch (_) { st = _h.gl.SIGNALED; }
        if (st === _h.gl.SIGNALED) {
            try { _h.gl.deleteSync(f); } catch (_) {}
            _h.activeFences.shift();
        } else {
            break;
        }
    }
    return _h.activeFences.length;
}

function markGpuFrameEnd() {
    if (!_h.gl || _h.activeFences.length >= 4) return;
    try {
        const f = _h.gl.fenceSync(_h.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (f) _h.activeFences.push(f);
        if (_h.softwareGL) _h.gl.flush();
    } catch (_) {}
}

function clearGpuFences() {
    if (_h.gl) {
        for (let i = 0; i < _h.activeFences.length; i++) {
            try { _h.gl.deleteSync(_h.activeFences[i]); } catch (_) {}
        }
    }
    _h.activeFences.length = 0;
}

function detectSoftwareGL(g) {
    if (_h.softwareGLChecked || !g) return _h.softwareGL;
    _h.softwareGLChecked = true;
    try {
        let rName = String(g.getParameter(g.RENDERER) || '');
        const dbg = g.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
            const unmasked = g.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
            if (unmasked) rName = String(unmasked);
        }
        _h.softwareGL = /SwiftShader|llvmpipe|softpipe|Software Rasterizer|Microsoft Basic Render/i.test(rName);
    } catch (_) { _h.softwareGL = false; }
    return _h.softwareGL;
}

function linkProgs(specs, allowFail = false) {
    if (!_h.gl || !specs.length) return allowFail ? { prog: null, progs: [], error: 'no gl' } : [];
    const pending = [];
    const shadersOf = new Map();
    for (let i = 0; i < specs.length; i++) {
        const [name, vsSrc, fsSrc] = specs[i];
        const p = _h.gl.createProgram();
        const shs = [];
        const vs = _h.gl.createShader(_h.gl.VERTEX_SHADER);
        _h.gl.shaderSource(vs, vsSrc); _h.gl.compileShader(vs);
        _h.gl.attachShader(p, vs); shs.push(vs);
        const fs = _h.gl.createShader(_h.gl.FRAGMENT_SHADER);
        _h.gl.shaderSource(fs, fsSrc); _h.gl.compileShader(fs);
        _h.gl.attachShader(p, fs); shs.push(fs);
        _h.gl.linkProgram(p);
        shadersOf.set(p, shs);
        pending.push([name, p]);
    }
    const progs = [];
    let firstErr = null;
    for (const [name, p] of pending) {
        let err = null;
        if (!_h.gl.getProgramParameter(p, _h.gl.LINK_STATUS)) {
            for (const sh of shadersOf.get(p) || []) {
                if (!_h.gl.getShaderParameter(sh, _h.gl.COMPILE_STATUS)) {
                    err = name + ': ' + _h.gl.getShaderInfoLog(sh);
                    break;
                }
            }
            if (!err) err = name + ': ' + (_h.gl.getProgramInfoLog(p) || 'link failed with no log');
        }
        for (const sh of shadersOf.get(p) || []) {
            try { _h.gl.detachShader(p, sh); _h.gl.deleteShader(sh); } catch (_) {}
        }
        if (err) {
            try { _h.gl.deleteProgram(p); } catch (_) {}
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
            if (p) { try { _h.gl.deleteProgram(p); } catch (_) {} }
        }
        throw new Error('WebGL program link failed: ' + firstErr);
    }
    return progs;
}

function clearDeferredProgRef(target, p) {
    if (target === 'prog3' && _h.prog3 === p) _h.prog3 = null;
    else if (target === 'progInk' && _h.progInk === p) _h.progInk = null;
    else if (target === 'prog3Clean' && _h.prog3Clean === p) _h.prog3Clean = null;
    else if (target === 'progInkClean' && _h.progInkClean === p) _h.progInkClean = null;
    else if (target === 'progTube' && _h.progTube === p) _h.progTube = null;
    else if (target === 'ao' && _h.progAO === p) _h.progAO = null;
    else if (target === 'blur' && _h.progBlur === p) _h.progBlur = null;
    else if (target === 'copy' && _h.progCopy === p) _h.progCopy = null;
}

function flushDeferredProgChecks() {
    if (!_h.deferredProgChecks.length || !_h.gl) return;
    const batch = _h.deferredProgChecks;
    _h.deferredProgChecks = [];
    let cleanFailed = false;
    for (let i = 0; i < batch.length; i++) {
        const item = batch[i];
        const p = item.prog;
        let err = null;
        if (!_h.gl.getProgramParameter(p, _h.gl.LINK_STATUS)) {
            for (const sh of item.shs) {
                if (!_h.gl.getShaderParameter(sh, _h.gl.COMPILE_STATUS)) {
                    err = item.name + ': ' + _h.gl.getShaderInfoLog(sh);
                    break;
                }
            }
            if (!err) err = item.name + ': ' + (_h.gl.getProgramInfoLog(p) || 'link failed with no log');
        }
        for (const sh of item.shs) {
            try { _h.gl.detachShader(p, sh); _h.gl.deleteShader(sh); } catch (_) {}
        }
        if (err) {
            try { _h.gl.deleteProgram(p); } catch (_) {}
            _h.clearDeferredProgRef(item.target, p);
            if (item.isClean) cleanFailed = true;
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('prewarmed WebGL program link failed:', err);
            }
        }
    }
    if (cleanFailed) {
        _h.cleanProgsFailed = true;
        if (_h.prog3Clean) { try { _h.gl.deleteProgram(_h.prog3Clean); } catch (_) {} _h.prog3Clean = null; }
        if (_h.progInkClean) { try { _h.gl.deleteProgram(_h.progInkClean); } catch (_) {} _h.progInkClean = null; }
    }
}

function ensureLegacyProg() {
    if (_h.prog || !_h.gl) return _h.prog;
    [_h.prog] = _h.linkProgs([['prog', _h.VS, _h.FS]]);
    if (!_h.buf) _h.buf = _h.gl.createBuffer();
    _h.locPos = _h.gl.getAttribLocation(_h.prog, 'aPos');
    _h.locZ = _h.gl.getAttribLocation(_h.prog, 'aZ');
    _h.locCol = _h.gl.getAttribLocation(_h.prog, 'aCol');
    return _h.prog;
}

function ensureCartoonProgs(needInk, clean) {
    if (!_h.gl) return;
    _h.flushDeferredProgChecks();
    const useClean = !!(clean && _h.softwareGL && !_h.cleanProgsFailed);
    const specs = [];
    const targets = [];
    if (useClean) {
        if (!_h.prog3Clean) { specs.push(['prog3Clean', _h.VS3D_PACKED, _h.FS_CLEAN]); targets.push('prog3Clean'); }
        if (needInk && !_h.progInkClean) { specs.push(['progInkClean', _h.VSINK_PACKED, _h.FSINK_CLEAN]); targets.push('progInkClean'); }
        if (specs.length) {
            const out = _h.linkProgs(specs, true);
            if (out.error || out.progs.some((p) => !p)) {
                for (const p of out.progs) {
                    if (p) { try { _h.gl.deleteProgram(p); } catch (_) {} }
                }
                if (typeof console !== 'undefined' && console.warn) {
                    console.warn('cartoon clean shader link failed, falling back to full shader:', out.error);
                }
                _h.cleanProgsFailed = true;
                _h.prog3Clean = null;
                _h.progInkClean = null;
                _h.ensureCartoonProgs(needInk, false);
                return;
            }
            for (let i = 0; i < targets.length; i++) {
                if (targets[i] === 'prog3Clean') _h.prog3Clean = out.progs[i];
                else _h.progInkClean = out.progs[i];
            }
        }
        return;
    }
    if (!_h.prog3) { specs.push(['prog3', _h.VS3D_PACKED, _h.FS]); targets.push('prog3'); }
    if (needInk && !_h.progInk) { specs.push(['progInk', _h.VSINK_PACKED, _h.FSINK]); targets.push('progInk'); }
    if (!specs.length) return;
    const res = _h.linkProgs(specs);
    for (let i = 0; i < targets.length; i++) {
        if (targets[i] === 'prog3') _h.prog3 = res[i];
        else _h.progInk = res[i];
    }
}

function ensureStationProg() {
    if (_h.progStations || _h.stationProgAttempted || !_h.gl) return _h.progStations;
    _h.shadowUniforms(_h.gl);
    _h.stationProgAttempted = true;
    const out = _h.linkProgs([['stations', _h.VS3D_STATIONS, _h.FS]], true);
    _h.progStations = out.prog;
    _h.stationLinkError = out.error;
    return _h.progStations;
}

function buildTubeFS(allowConsDepth = true) {
    const consDepth = allowConsDepth !== false && !!_h.gl.getExtension('EXT_conservative_depth');
    return _h.FSTUBE
        .replace('__CONSEXT__', consDepth
            ? '#extension GL_EXT_conservative_depth : enable' : '')
        .replace('__CONSDECL__', consDepth
            ? 'layout (depth_greater) out float gl_FragDepth;' : '');
}

function ensureTubeProg() {
    if (!_h.gl) return _h.progTube;
    _h.flushDeferredProgChecks();
    if (_h.progTube) return _h.progTube;
    const consDepth = !!_h.gl.getExtension('EXT_conservative_depth');
    if (consDepth) {
        const out = _h.linkProgs([['progTube', _h.VSTUBE, _h.buildTubeFS(true)]], true);
        if (out && out.prog && !out.error) {
            _h.progTube = out.prog;
            return _h.progTube;
        }
        if (typeof console !== 'undefined' && console.warn) {
            console.warn('tube conservative-depth shader failed, retrying without extension:', out && out.error);
        }
    }
    [_h.progTube] = _h.linkProgs([['progTube', _h.VSTUBE, _h.buildTubeFS(false)]]);
    return _h.progTube;
}

function ensureOccProgs(needCopy) {
    if (!_h.gl) return;
    _h.flushDeferredProgChecks();
    const specs = [];
    const targets = [];
    if (!_h.progAO) { specs.push(['progAO', _h.VSQUAD, _h.FSAO]); targets.push('ao'); }
    if (!_h.progBlur) { specs.push(['progBlur', _h.VSQUAD, _h.FBLUR]); targets.push('blur'); }
    if (needCopy && !_h.progCopy) { specs.push(['progCopy', _h.VSQUAD, _h.FSCOPY]); targets.push('copy'); }
    if (!specs.length) return;
    const res = _h.linkProgs(specs);
    for (let i = 0; i < targets.length; i++) {
        if (targets[i] === 'ao') _h.progAO = res[i];
        else if (targets[i] === 'blur') _h.progBlur = res[i];
        else _h.progCopy = res[i];
    }
}

function ensureCopyProg() {
    if (!_h.gl) return _h.progCopy;
    _h.flushDeferredProgChecks();
    if (_h.progCopy) return _h.progCopy;
    [_h.progCopy] = _h.linkProgs([['progCopy', _h.VSQUAD, _h.FSCOPY]]);
    return _h.progCopy;
}

function prewarmAppProgs(opts) {
    if (!_h.gl) return;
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
        if (!_h.progTube) { specs.push(['progTube', _h.VSTUBE, _h.buildTubeFS(false)]); targets.push('progTube'); }
        if (wantAO) {
            if (!_h.progAO) { specs.push(['progAO', _h.VSQUAD, _h.FSAO]); targets.push('ao'); }
            if (!_h.progBlur) { specs.push(['progBlur', _h.VSQUAD, _h.FBLUR]); targets.push('blur'); }
            if (!_h.progCopy) { specs.push(['progCopy', _h.VSQUAD, _h.FSCOPY]); targets.push('copy'); }
        }
    } else {
        useClean = !!(_h.softwareGL && !_h.cleanProgsFailed && opts && opts.clean && !wantAO);
        if (useClean) {
            if (!_h.prog3Clean) { specs.push(['prog3Clean', _h.VS3D_PACKED, _h.FS_CLEAN]); targets.push('prog3Clean'); }
            if (wantInk && !_h.progInkClean) { specs.push(['progInkClean', _h.VSINK_PACKED, _h.FSINK_CLEAN]); targets.push('progInkClean'); }
        } else {
            if (!_h.prog3) { specs.push(['prog3', _h.VS3D_PACKED, _h.FS]); targets.push('prog3'); }
            if (wantInk && !_h.progInk) { specs.push(['progInk', _h.VSINK_PACKED, _h.FSINK]); targets.push('progInk'); }
        }
        if (wantAO) {
            if (!_h.progAO) { specs.push(['progAO', _h.VSQUAD, _h.FSAO]); targets.push('ao'); }
            if (!_h.progBlur) { specs.push(['progBlur', _h.VSQUAD, _h.FBLUR]); targets.push('blur'); }
        }
    }
    if (!specs.length) return;
    for (let i = 0; i < specs.length; i++) {
        const [name, vsSrc, fsSrc] = specs[i];
        const p = _h.gl.createProgram();
        const shs = [];
        const vs = _h.gl.createShader(_h.gl.VERTEX_SHADER);
        _h.gl.shaderSource(vs, vsSrc); _h.gl.compileShader(vs);
        _h.gl.attachShader(p, vs); shs.push(vs);
        const fs = _h.gl.createShader(_h.gl.FRAGMENT_SHADER);
        _h.gl.shaderSource(fs, fsSrc); _h.gl.compileShader(fs);
        _h.gl.attachShader(p, fs); shs.push(fs);
        _h.gl.linkProgram(p);
        _h.deferredProgChecks.push({ name, prog: p, shs, target: targets[i], isClean: useClean });
        const t = targets[i];
        if (t === 'prog3') _h.prog3 = p;
        else if (t === 'progInk') _h.progInk = p;
        else if (t === 'prog3Clean') _h.prog3Clean = p;
        else if (t === 'progInkClean') _h.progInkClean = p;
        else if (t === 'progTube') _h.progTube = p;
        else if (t === 'ao') _h.progAO = p;
        else if (t === 'blur') _h.progBlur = p;
        else _h.progCopy = p;
    }
    if (typeof _h.gl.flush === 'function') _h.gl.flush();
}

function initGL(cv, opts) {
    const wantAA = (opts && typeof opts.antialias === 'boolean')
        ? opts.antialias : !(_h.softwareGL && cv === _h.appCv);
    _h.gl = cv.getContext('webgl2', { antialias: wantAA, preserveDrawingBuffer: true });
    // Defer UNMASKED_RENDERER_WEBGL probe until after frame 0 so cold ANGLE startup stays non-blocking.
    if (!_h.gl) return false;
    _h.availCache = true;
    _h.liveGLHandles.clear();
    _h.visSlotCount = 0;
    _h.defaultSolidVisTex = null; _h.defaultSolidVisData = null;
    _h.standaloneVisTex = null; _h.standaloneVisW = 0; _h.standaloneVisH = 0; _h.standaloneVisData = null;
    _h._deferVisAllocToApply = false;
    _h.visTex = null; _h.visW = 0; _h.visH = 0; _h.visData = null;
    _h.bufVaoMap.clear();
    _h.prog = null; _h.buf = null; _h.locPos = -1; _h.locZ = -1; _h.locCol = -1;
    _h.prog3 = null; _h.prog3Clean = null; _h.cleanProgsFailed = false; _h.progInk = null; _h.progInkClean = null; _h.progTube = null; _h.progAO = null; _h.aoLocs = null; _h.progBlur = null; _h.progCopy = null;
    _h.deferredProgChecks = [];
    _h.appShrinkFrames = 0; _h.appShrinkMaxW = 0; _h.appShrinkMaxH = 0;
    _h.occShrinkFrames = 0; _h.occShrinkMaxW = 0; _h.occShrinkMaxH = 0;
    _h.pendingExportRestore = null;
    _h.progStations = null; _h.stationLinkError = null; _h.stationProgAttempted = false;
    _h.occExtChecked = false; _h.occOk = false;
    _h.buf3 = _h.trackGL(_h.gl.createBuffer());
    // A NEW CONTEXT INVALIDATES EVERY OBJECT THE OLD ONE OWNED. The buffers
    // below are recreated here, but the textures are made lazily and their
    // creators both short-circuit when the handle is already set - so after a
    // renderer switch they were rebound from the dead context and silently did
    // nothing. Clearing the handles is what makes initGL safe to call twice.
    _h.defaultSolidVisTex = null; _h.defaultSolidVisData = null;
    _h.standaloneVisTex = null; _h.standaloneVisW = 0; _h.standaloneVisH = 0; _h.standaloneVisData = null;
    _h._deferVisAllocToApply = false;
    _h.visTex = null; _h.visW = 0; _h.visH = 0; _h.visData = null; _h.visStamp = ''; _h.visStateStamp = '';
    _h.palTex = null; _h.palW = 0; _h.palH = 0;
    _h.paperTex = null; _h.boundPaperTex = null;
    _h.spareMesh = null; _h.activeCacheEntry = null; _h.meshCacheClear(); _h.lastFillBytes = 0; _h.lastEdgeBytes = 0; _h.appOwner = null; _h.appPalSig = ''; _h.appResized = false;
    _h.spareTube = null; _h.activeTubeEntry = null; _h.tubeCacheClear(); _h.tubeLive = null; _h.tubeSig = null; _h.tubeOwner = null;
    _h.edgeCount = 0;
    _h.residentHasContacts = false;
    _h.residentPluginKey = '';
    _h.bufTube = _h.trackGL(_h.gl.createBuffer());
    _h.tubeCount = 0;
    _h.zFbo = null; _h.zTex = null; _h.zRb = null; _h.aoFbo = null; _h.aoTex = null;
    _h.aoFbo2 = null; _h.aoTex2 = null; _h.cTex = null; _h.gFbo = null;
    _h.residentStations = null;
    _h.occW = 0; _h.occH = 0;
    _h.bufInk = _h.trackGL(_h.gl.createBuffer());
    // INVARIANT: SIX VERTICES FROM FOUR CORNERS.
    // Full note: docs/INCIDENT_HISTORIES.md#paintgl-l1658-six-vertices-from-four-corne
    _h.quadIdx = _h.gl.createBuffer();
    _h.gl.bindBuffer(_h.gl.ELEMENT_ARRAY_BUFFER, _h.quadIdx);
    _h.gl.bufferData(_h.gl.ELEMENT_ARRAY_BUFFER,
        new Uint8Array([0, 1, 2, 0, 2, 3]), _h.gl.STATIC_DRAW);

    if (cv === _h.appCv) _h.prewarmAppProgs(opts);
    _h.glEpoch++;
    return true;
}

function paintGPU(cv, faces, zMin, zMax, useDepth) {
    _h.ensureLegacyProg();
    _h.activeVX = 0; _h.activeVY = 0; _h.activeW = cv.width; _h.activeH = cv.height;
    const data = new Float32Array(faces.length * 6 * 6);   // 2 triangles x 6 floats
    let o = 0;
    for (const f of faces) {
        const t = _h.toneOf(f.q, f.c, zMin, zMax, f.real);
        const push = (p) => {
            data[o++] = p[0]; data[o++] = p[1]; data[o++] = p[2];
            data[o++] = t[0] / 255; data[o++] = t[1] / 255; data[o++] = t[2] / 255;
        };
        push(f.q[0]); push(f.q[1]); push(f.q[2]);
        push(f.q[0]); push(f.q[2]); push(f.q[3]);
    }
    _h.setActiveViewport(0, 0, cv.width, cv.height);
    // THE CONTROL. Without the depth test WebGL draws in submission order -
    // the painter's algorithm, on the GPU. Diffing the 2D canvas against THAT
    // measures rasterisation alone (fill rules, antialiasing at every face
    // edge); diffing it against the depth-tested pass measures rasterisation
    // AND ordering. The difference between the two is the ordering.
    if (useDepth) { _h.gl.enable(_h.gl.DEPTH_TEST); _h.gl.depthFunc(_h.gl.LESS); }
    else _h.gl.disable(_h.gl.DEPTH_TEST);
    // ...and the frame is cleared to the paper, not to white. The GPU canvas is
    // blitted over whatever the app painted, so a white clear paints a white
    // square over a black page.
    _h.clearToPaper();
    _h.gl.clearDepth(1.0);
    _h.gl.clear(_h.gl.COLOR_BUFFER_BIT | _h.gl.DEPTH_BUFFER_BIT);
    _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.buf);
    _h.gl.bufferData(_h.gl.ARRAY_BUFFER, data, _h.gl.DYNAMIC_DRAW);
    const stride = 6 * 4;
    _h.gl.enableVertexAttribArray(_h.locPos);
    _h.gl.vertexAttribPointer(_h.locPos, 2, _h.gl.FLOAT, false, stride, 0);
    _h.gl.enableVertexAttribArray(_h.locZ);
    _h.gl.vertexAttribPointer(_h.locZ, 1, _h.gl.FLOAT, false, stride, 8);
    _h.gl.enableVertexAttribArray(_h.locCol);
    _h.gl.vertexAttribPointer(_h.locCol, 3, _h.gl.FLOAT, false, stride, 12);
    _h.gl.uniform2f(_h.gl.getUniformLocation(_h.prog, 'uSize'), cv.width, cv.height);
    _h.gl.uniform2f(_h.gl.getUniformLocation(_h.prog, 'uZRange'), zMin, zMax);
    _h.gl.drawArrays(_h.gl.TRIANGLES, 0, faces.length * 6);
}

return {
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
};
};
})();
