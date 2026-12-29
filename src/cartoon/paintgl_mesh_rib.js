// ============================================================================
// src/cartoon/paintgl_mesh_rib.js
// -------------------------------
// Ribbon-collector mesh builder (_gpuRibCap, _rc* edge/ghost/cap pipeline,
// buildRibbonMeshFromCollector, _mergeMeshParts, ribbon hashes) extracted
// from src/cartoon/paintgl_mesh.js. Registers window.py2dmolPaintGLMeshRib.
// ============================================================================
(function () {
'use strict';

const _PK = (typeof window !== 'undefined' && window.py2dmolPaintGLPack) || {};
const {
    FILL_BYTES, FILL_WORDS, FILL_I16S,
    EDGE_BYTES, EDGE_WORDS, EDGE_I16S,
    _IS_LE, _octPack, _octPackPosNeg, _q15, _u8,
} = _PK;
const _DBG = (typeof window !== 'undefined') ? (window.__py2dmolDebug || (window.__py2dmolDebug = {})) : {};

window.py2dmolPaintGLMeshRib = function createRibbonMeshBuilder(host) {
    const {
        EMPTY_FILL, ED_FLOATS, ED_SRC, LIT_L, LIT_LM,
        MESH_KEEP_MAX_BYTES, RICH_CREASE_COS, RICH_CREASE_DEG,
        dotv, len3, matT, negOf, stickFaceNormalInto, unproject, viewVecAt,
        apply, applyInto, isPersp, focalLength, setOrtho, currentRot,
        _scratch,
    } = host;
    let _rcM = new Float64Array(0);
    let _rcH = new Uint32Array(0);
    let _rcN = new Float64Array(0);
    let _rcT = new Float64Array(0);
    let _rcW = new Float64Array(0);
    let _rcGhMeta = new Int32Array(0);
    let _rcNOct = new Int32Array(0);
    let _rcNNOct = new Int32Array(0);
    let _rcWPOct = new Int32Array(0);
    let _rcWNOct = new Int32Array(0);
    let _rcTOct = new Int32Array(0);
    let _rcCapInterior = new Uint8Array(0);
    let _rcCapNrm = new Float64Array(0);

    const _gpuRibCap = {
        stCount: 0,
        stCap: 4096,
        stRot: new Float64Array(4096 * 12),
        stFr: new Float64Array(4096 * 9),
        stDots: new Float64Array(4096 * 6),
        stThin: new Uint8Array(4096),
        pieceCount: 0,
        pieceCap: 2048,
        pI: new Int32Array(2048 * 8),
        pC: new Float32Array(2048 * 9),
        faceCount: 0,
        capCount: 0,
        stepQuadCount: 0,
        reset(est) {
            this.stCount = 0;
            this.pieceCount = 0;
            this.faceCount = 0;
            this.capCount = 0;
            this.stepQuadCount = 0;
            if (est > this.stCap) this.reserve(est);
        },
        reserve(need) {
            if (need <= this.stCap) return;
            let cap = this.stCap;
            while (cap < need) cap *= 2;
            const base = this.stCount;
            const r2 = new Float64Array(cap * 12); if (base) r2.set(this.stRot.subarray(0, base * 12)); this.stRot = r2;
            const f2 = new Float64Array(cap * 9); if (base) f2.set(this.stFr.subarray(0, base * 9)); this.stFr = f2;
            const d2 = new Float64Array(cap * 6); if (base) d2.set(this.stDots.subarray(0, base * 6)); this.stDots = d2;
            const t2 = new Uint8Array(cap); if (base) t2.set(this.stThin.subarray(0, base)); this.stThin = t2;
            this.stCap = cap;
        },
        pushStations(rot, fr, dots, thin, n) {
            const base = this.stCount;
            const need = base + n;
            if (need > this.stCap) this.reserve(need);
            this.stRot.set(rot.subarray(0, n * 12), base * 12);
            this.stFr.set(fr.subarray(0, n * 9), base * 9);
            this.stDots.set(dots.subarray(0, n * 6), base * 6);
            this.stThin.set(thin.subarray(0, n), base);
            this.stCount = need;
            return base;
        },
        pushPiece(stAbs0, ns, res, palSlot, palInk, seamAbs, a0, flags, r, g, b, kAvg, oB, oLb, oT, oN, oLn) {
            const p = this.pieceCount;
            if (p >= this.pieceCap) {
                const cap = this.pieceCap * 2;
                const pi2 = new Int32Array(cap * 8); pi2.set(this.pI.subarray(0, p * 8)); this.pI = pi2;
                const pc2 = new Float32Array(cap * 9); pc2.set(this.pC.subarray(0, p * 9)); this.pC = pc2;
                this.pieceCap = cap;
            }
            const ib = p * 8;
            this.pI[ib] = stAbs0; this.pI[ib + 1] = ns; this.pI[ib + 2] = res;
            this.pI[ib + 3] = palSlot; this.pI[ib + 4] = palInk; this.pI[ib + 5] = seamAbs;
            this.pI[ib + 6] = a0; this.pI[ib + 7] = flags;
            const cb = p * 9;
            this.pC[cb] = r; this.pC[cb + 1] = g; this.pC[cb + 2] = b;
            this.pC[cb + 3] = kAvg; this.pC[cb + 4] = oB; this.pC[cb + 5] = oLb;
            this.pC[cb + 6] = oT; this.pC[cb + 7] = oN; this.pC[cb + 8] = oLn;
            this.pieceCount = p + 1;
            this.faceCount += (flags & 1) + ((flags >> 1) & 1) + (ns - 1) * 4;
            this.capCount += (flags & 1) + ((flags >> 1) & 1);
            if (seamAbs >= 0) this.stepQuadCount++;
        }
    };

    function _bmPow2(n, minPow) {
        let p = minPow || 1024;
        while (p < n) p <<= 1;
        return p;
    }

    function _ribbonHashFromM(M, faces, hdrHash) {
        let kh = hdrHash >>> 0;
        for (let fi = 0; fi < faces.length; fi++) {
            const f = faces[fi];
            const mb = fi * 12;
            kh = (Math.imul(kh, 31) + ((M[mb] * 64) | 0)) | 0;
            kh = (Math.imul(kh, 31) + ((M[mb + 1] * 64) | 0)) | 0;
            kh = (Math.imul(kh, 31) + ((M[mb + 2] * 64) | 0)) | 0;
            kh = (Math.imul(kh, 31) + ((M[mb + 6] * 64) | 0)) | 0;
            kh = (Math.imul(kh, 31) + ((M[mb + 7] * 64) | 0)) | 0;
            kh = (Math.imul(kh, 31) + (f.c ? (f.c.r | 0) : 0)) | 0;
            kh = (Math.imul(kh, 31) + ((f.res || 0) | 0)) | 0;
            kh = (Math.imul(kh, 31) + (f.two ? 1 : 0)) | 0;
        }
        return kh >>> 0;
    }

    function _ribHashFromCollector(col, scale, hdrHash) {
        const nF = col.faceCount;
        if (!nF) return hdrHash >>> 0;
        const VR = currentRot();
        const inv = matT(VR);
        const i00 = inv[0][0], i01 = inv[0][1], i02 = inv[0][2];
        const i10 = inv[1][0], i11 = inv[1][1], i12 = inv[1][2];
        const i20 = inv[2][0], i21 = inv[2][1], i22 = inv[2][2];
        const dMx = host.getCurrentCapCentre()[0] - host.getCurrentModelCenter()[0];
        const dMy = host.getCurrentCapCentre()[1] - host.getCurrentModelCenter()[1];
        const dMz = host.getCurrentCapCentre()[2] - host.getCurrentModelCenter()[2];
        const stCount = col.stCount;
        const stRot = col.stRot;
        if (_rcM.length < stCount * 12) _rcM = new Float64Array(stCount * 12);
        const M = _rcM;
        for (let s = 0; s < stCount; s++) {
            const rb = s * 12;
            for (let c = 0; c < 4; c++) {
                const o = rb + c * 3;
                const x = stRot[o], y = stRot[o + 1], z = stRot[o + 2];
                M[o] = i00 * x + i01 * y + i02 * z + dMx;
                M[o + 1] = i10 * x + i11 * y + i12 * z + dMy;
                M[o + 2] = i20 * x + i21 * y + i22 * z + dMz;
            }
        }
        const rich = !!(host.getDefaultParams && host.getDefaultParams().rich);
        let h = hdrHash >>> 0;
        const pI = col.pI, pC = col.pC, nP = col.pieceCount;
        const mixPts = (o0, o2, r, res) => {
            h = (Math.imul(h, 31) + ((M[o0] * 64) | 0)) | 0;
            h = (Math.imul(h, 31) + ((M[o0 + 1] * 64) | 0)) | 0;
            h = (Math.imul(h, 31) + ((M[o0 + 2] * 64) | 0)) | 0;
            h = (Math.imul(h, 31) + ((M[o2] * 64) | 0)) | 0;
            h = (Math.imul(h, 31) + ((M[o2 + 1] * 64) | 0)) | 0;
            h = (Math.imul(h, 31) + (r | 0)) | 0;
            h = (Math.imul(h, 31) + (res | 0)) | 0;
            h = (Math.imul(h, 31) + 0) | 0;
        };
        for (let p = 0; p < nP; p++) {
            const ib = p * 8, cb = p * 9;
            const st0 = pI[ib], ns = pI[ib + 1], res = pI[ib + 2], flags = pI[ib + 7];
            const r = pC[cb];
            const pSS = (flags >> 6) & 3;
            const capR = (rich && pSS === 2) ? 244 : r;
            if (flags & 1) mixPts(st0 * 12, st0 * 12 + 9, capR, res);
            if (flags & 2) { const se = (st0 + ns - 1) * 12; mixPts(se, se + 9, capR, res); }
            const sideR = (rich && pSS === 2) ? 244 : r;
            for (let k = 0; k + 1 < ns; k++) {
                const sA = (st0 + k) * 12, sB = sA + 12;
                mixPts(sA, sB + 6, r, res);
                mixPts(sA + 3, sB + 9, r, res);
                mixPts(sA, sB + 3, sideR, res);
                mixPts(sA + 6, sB + 9, sideR, res);
            }
        }
        return h >>> 0;
    }

    const _RC_E_F = 12, _RC_E_I = 6, _RC_E_RES = 5;
    const _RC_EB_NOINK = 2, _RC_EB_FULL = 8, _RC_EB_SEAM = 16, _RC_EB_OUTER = 32;
    const _RC_EB_COL = 64, _RC_EB_N0 = 128, _RC_EB_N1 = 256, _RC_EB_CROSS = 512, _RC_EB_ALONG = 1024;
    let _bmRcEmKV = new Int32Array(0);
    let _rc_retain = false;
    let _rc_gCap = 0, _rc_gN = 0, _rc_eCap = 0, _rc_eN = 0, _rc_emCap = 0, _rc_emMask = 0;
    let _rc_pRes = 0, _rc_pPal = -1;
    let _rc_gHead = null, _rc_gTail = null, _rc_emKV = null;
    let _rc_eF = null, _rc_eCol = null, _rc_eIn = null, _rc_eHi = null, _rc_eNext = null;
    let _rc_ghCap = 0, _rc_ghN = 0, _rc_ghLo = null, _rc_ghHi = null, _rc_ghFi = null, _rc_ghMeta = null;

    function _rcEmGrow() {
        const oldKV = _rc_emKV, oldCap2 = _rc_emCap * 2;
        const nCap = _rc_emCap * 2;
        const nCap2 = nCap * 2;
        const mask2 = nCap2 - 2;
        _rc_emCap = nCap;
        _rc_emMask = mask2;
        const nkv = _bmRcEmKV.length >= nCap2 ? _bmRcEmKV : new Int32Array(nCap2);
        if (_rc_retain && nCap <= 262144) _bmRcEmKV = nkv;
        nkv.fill(-1, 0, nCap2);
        for (let i = 0; i < oldCap2; i += 2) {
            const v = oldKV[i + 1];
            if (v < 0) continue;
            const k = oldKV[i];
            let s = (Math.imul(k >>> 0, 2654435761) << 1) & mask2;
            while (nkv[s + 1] >= 0) s = (s + 2) & mask2;
            nkv[s] = k; nkv[s + 1] = v;
        }
        _rc_emKV = nkv;
    }
    function _rcGGrow() {
        if (typeof window !== 'undefined') _DBG.gGrow = (_DBG.gGrow || 0) + 1;
        const oldN = _rc_gN > 0 ? _rc_gN - 1 : 0;
        while (_rc_gCap < _rc_gN) _rc_gCap *= 2;
        if (_rc_gHead.length >= _rc_gCap && _rc_gTail.length >= _rc_gCap) return;
        const h2 = new Int32Array(_rc_gCap); h2.set(_rc_gHead.subarray(0, oldN)); _rc_gHead = h2;
        const t2 = new Int32Array(_rc_gCap); t2.set(_rc_gTail.subarray(0, oldN)); _rc_gTail = t2;
        if (_rc_retain && _rc_gCap <= 262144) { _scratch._bmGHead = h2; _scratch._bmGTail = t2; }
    }
    function _rcEGrow() {
        if (typeof window !== 'undefined') _DBG.eGrow = (_DBG.eGrow || 0) + 1;
        const oldN = _rc_eN > 0 ? _rc_eN - 1 : 0;
        while (_rc_eCap < _rc_eN) _rc_eCap *= 2;
        const f2 = new Float32Array(_rc_eCap * _RC_E_F); f2.set(_rc_eF.subarray(0, oldN * _RC_E_F)); _rc_eF = f2;
        const c2 = new Uint32Array(_rc_eCap); c2.set(_rc_eCol.subarray(0, oldN)); _rc_eCol = c2;
        const i2 = new Int32Array(_rc_eCap * _RC_E_I); i2.set(_rc_eIn.subarray(0, oldN * _RC_E_I)); _rc_eIn = i2;
        const h2 = new Uint32Array(_rc_eCap); h2.set(_rc_eHi.subarray(0, oldN)); _rc_eHi = h2;
        const n2 = new Int32Array(_rc_eCap); n2.set(_rc_eNext.subarray(0, oldN)); _rc_eNext = n2;
        if (_rc_retain && _rc_eCap <= 262144) { _scratch._bmEF = f2; _scratch._bmECol = c2; _scratch._bmEIn = i2; _scratch._bmEHi = h2; _scratch._bmENext = n2; }
    }
    function _rcGhGrow(need) {
        const n = _rc_ghN;
        const nc = Math.max(_rc_ghCap * 2, n + (need || 64));
        _rc_ghCap = nc;
        const l2 = new Uint32Array(nc); l2.set(_rc_ghLo.subarray(0, n)); _rc_ghLo = l2;
        const h2 = new Uint32Array(nc); h2.set(_rc_ghHi.subarray(0, n)); _rc_ghHi = h2;
        const f2 = new Uint32Array(nc); f2.set(_rc_ghFi.subarray(0, n)); _rc_ghFi = f2;
        const m2 = new Int32Array(nc); m2.set(_rc_ghMeta.subarray(0, n)); _rc_ghMeta = m2;
        if (_rc_retain) { _scratch._bmGhLo = l2; _scratch._bmGhHi = h2; _scratch._bmGhFi = f2; _rcGhMeta = m2; }
    }
    function _rcPushGhost(lo, other, p, meta) {
        const n = _rc_ghN;
        if (n >= _rc_ghCap) _rcGhGrow(64);
        _rc_ghLo[n] = lo;
        _rc_ghHi[n] = other;
        _rc_ghFi[n] = p;
        _rc_ghMeta[n] = meta;
        _rc_ghN = n + 1;
    }
    function _rcPushGhostInline(lo, other, ax, ay, az, bx, by, bz, inx, iny, inz, addBits) {
        const emKV = _rc_emKV, mask2 = _rc_emMask;
        const loI32 = lo | 0;
        let slot = (Math.imul(lo, 2654435761) << 1) & mask2;
        let g = emKV[slot + 1];
        while (g >= 0 && emKV[slot] !== loI32) {
            slot = (slot + 2) & mask2;
            g = emKV[slot + 1];
        }
        if (g < 0) {
            g = _rc_gN++;
            if (_rc_gN > _rc_gCap) _rcGGrow();
            _rc_gHead[g] = -1; _rc_gTail[g] = -1;
            emKV[slot] = loI32; emKV[slot + 1] = g;
            if (_rc_gN * 2 >= _rc_emCap) _rcEmGrow();
        }
        const gHead = _rc_gHead, eHi = _rc_eHi, eNext = _rc_eNext;
        let e = -1;
        for (let x = gHead[g]; x >= 0; x = eNext[x]) {
            if (eHi[x] === other) { e = x; break; }
        }
        if (e < 0) {
            e = _rc_eN++;
            if (_rc_eN > _rc_eCap) _rcEGrow();
            const f0 = e * _RC_E_F, i0 = e * _RC_E_I;
            const eF = _rc_eF, eIn = _rc_eIn;
            eF[f0] = ax; eF[f0 + 1] = ay; eF[f0 + 2] = az;
            eF[f0 + 3] = bx; eF[f0 + 4] = by; eF[f0 + 5] = bz;
            eF[f0 + 6] = inx; eF[f0 + 7] = iny; eF[f0 + 8] = inz;
            eIn[i0] = 0; eIn[i0 + 1] = 1; eIn[i0 + 2] = 1;
            eIn[i0 + 3] = _rc_pPal >= 0 ? _rc_pPal : -1;
            eIn[i0 + 4] = addBits | _RC_EB_N0;
            eIn[i0 + _RC_E_RES] = _rc_pRes;
            _rc_eHi[e] = other; _rc_eNext[e] = -1;
            const tail = _rc_gTail[g];
            if (tail < 0) _rc_gHead[g] = e; else _rc_eNext[tail] = e;
            _rc_gTail[g] = e;
            return e;
        }
        const eb = e * _RC_E_I, ef = e * _RC_E_F;
        const eIn = _rc_eIn, eF = _rc_eF;
        let bits = eIn[eb + 4] | addBits;
        if (eIn[eb + 3] < 0 && _rc_pPal >= 0) eIn[eb + 3] = _rc_pPal;
        eIn[eb + 1]++;
        const nc = eIn[eb + 2];
        if (nc === 0) {
            eF[ef + 6] = inx; eF[ef + 7] = iny; eF[ef + 8] = inz;
            bits |= _RC_EB_N0; eIn[eb + 2] = 1;
        } else if (nc === 1) {
            eF[ef + 9] = inx; eF[ef + 10] = iny; eF[ef + 11] = inz;
            bits |= _RC_EB_N1; eIn[eb + 2] = 2;
        }
        eIn[eb + 4] = bits;
        return e;
    }
    function _rcPushEdge(lo, other, ax, ay, az, bx, by, bz, inx, iny, inz, addBits, colW) {
        const emKV = _rc_emKV, mask2 = _rc_emMask;
        const loI32 = lo | 0;
        let slot = (Math.imul(lo, 2654435761) << 1) & mask2;
        let g = emKV[slot + 1];
        while (g >= 0 && emKV[slot] !== loI32) {
            slot = (slot + 2) & mask2;
            g = emKV[slot + 1];
        }
        if (g < 0) {
            g = _rc_gN++;
            if (_rc_gN > _rc_gCap) _rcGGrow();
            _rc_gHead[g] = -1; _rc_gTail[g] = -1;
            emKV[slot] = loI32; emKV[slot + 1] = g;
            if (_rc_gN * 2 >= _rc_emCap) _rcEmGrow();
        }
        const gHead = _rc_gHead, eHi = _rc_eHi, eNext = _rc_eNext;
        let e = -1;
        for (let x = gHead[g]; x >= 0; x = eNext[x]) {
            if (eHi[x] === other) { e = x; break; }
        }
        if (e < 0) {
            e = _rc_eN++;
            if (_rc_eN > _rc_eCap) _rcEGrow();
            const f0 = e * _RC_E_F, i0 = e * _RC_E_I;
            const eF = _rc_eF, eIn = _rc_eIn;
            eF[f0] = ax; eF[f0 + 1] = ay; eF[f0 + 2] = az;
            eF[f0 + 3] = bx; eF[f0 + 4] = by; eF[f0 + 5] = bz;
            eF[f0 + 6] = inx; eF[f0 + 7] = iny; eF[f0 + 8] = inz;
            eIn[i0] = 1; eIn[i0 + 1] = 1; eIn[i0 + 2] = 1;
            eIn[i0 + 3] = _rc_pPal >= 0 ? _rc_pPal : -1;
            eIn[i0 + 4] = addBits | _RC_EB_COL | _RC_EB_N0;
            eIn[i0 + _RC_E_RES] = _rc_pRes;
            _rc_eCol[e] = colW;
            _rc_eHi[e] = other; _rc_eNext[e] = -1;
            const tail = _rc_gTail[g];
            if (tail < 0) _rc_gHead[g] = e; else _rc_eNext[tail] = e;
            _rc_gTail[g] = e;
            return e;
        }
        const eb = e * _RC_E_I, ef = e * _RC_E_F;
        const eIn = _rc_eIn, eF = _rc_eF;
        let bits = eIn[eb + 4] | addBits;
        eIn[eb]++;
        if (eIn[eb + 3] < 0 && _rc_pPal >= 0) eIn[eb + 3] = _rc_pPal;
        if (!(bits & _RC_EB_COL)) {
            bits |= _RC_EB_COL;
            _rc_eCol[e] = colW;
        }
        eIn[eb + 1]++;
        const nc = eIn[eb + 2];
        if (nc === 0) {
            eF[ef + 6] = inx; eF[ef + 7] = iny; eF[ef + 8] = inz;
            bits |= _RC_EB_N0;
            eIn[eb + 2] = 1;
        } else if (nc === 1) {
            eF[ef + 9] = inx; eF[ef + 10] = iny; eF[ef + 11] = inz;
            bits |= _RC_EB_N1;
            eIn[eb + 2] = 2;
        }
        eIn[eb + 4] = bits;
        return e;
    }
    function _rcPushEdgePair(lo, other, ax, ay, az, bx, by, bz, n0x, n0y, n0z, n1x, n1y, n1z, addBits, colW) {
        const emKV = _rc_emKV, mask2 = _rc_emMask;
        const loI32 = lo | 0;
        let slot = (Math.imul(lo, 2654435761) << 1) & mask2;
        let g = emKV[slot + 1];
        while (g >= 0 && emKV[slot] !== loI32) {
            slot = (slot + 2) & mask2;
            g = emKV[slot + 1];
        }
        if (g < 0) {
            g = _rc_gN++;
            if (_rc_gN > _rc_gCap) _rcGGrow();
            _rc_gHead[g] = -1; _rc_gTail[g] = -1;
            emKV[slot] = loI32; emKV[slot + 1] = g;
            if (_rc_gN * 2 >= _rc_emCap) _rcEmGrow();
        }
        const gHead = _rc_gHead, eHi = _rc_eHi, eNext = _rc_eNext;
        let e = -1;
        for (let x = gHead[g]; x >= 0; x = eNext[x]) {
            if (eHi[x] === other) { e = x; break; }
        }
        if (e < 0) {
            e = _rc_eN++;
            if (_rc_eN > _rc_eCap) _rcEGrow();
            const f0 = e * _RC_E_F, i0 = e * _RC_E_I;
            const eF = _rc_eF, eIn = _rc_eIn;
            eF[f0] = ax; eF[f0 + 1] = ay; eF[f0 + 2] = az;
            eF[f0 + 3] = bx; eF[f0 + 4] = by; eF[f0 + 5] = bz;
            eF[f0 + 6] = n0x; eF[f0 + 7] = n0y; eF[f0 + 8] = n0z;
            eF[f0 + 9] = n1x; eF[f0 + 10] = n1y; eF[f0 + 11] = n1z;
            eIn[i0] = 2; eIn[i0 + 1] = 2; eIn[i0 + 2] = 2;
            eIn[i0 + 3] = _rc_pPal >= 0 ? _rc_pPal : -1;
            eIn[i0 + 4] = addBits | _RC_EB_COL | _RC_EB_N0 | _RC_EB_N1;
            eIn[i0 + _RC_E_RES] = _rc_pRes;
            _rc_eCol[e] = colW;
            _rc_eHi[e] = other; _rc_eNext[e] = -1;
            const tail = _rc_gTail[g];
            if (tail < 0) _rc_gHead[g] = e; else _rc_eNext[tail] = e;
            _rc_gTail[g] = e;
            return e;
        }
        const eb = e * _RC_E_I, ef = e * _RC_E_F;
        const eIn = _rc_eIn, eF = _rc_eF;
        let bits = eIn[eb + 4] | addBits;
        eIn[eb] += 2;
        if (eIn[eb + 3] < 0 && _rc_pPal >= 0) eIn[eb + 3] = _rc_pPal;
        if (!(bits & _RC_EB_COL)) {
            bits |= _RC_EB_COL;
            _rc_eCol[e] = colW;
        }
        eIn[eb + 1] += 2;
        const nc = eIn[eb + 2];
        if (nc === 0) {
            eF[ef + 6] = n0x; eF[ef + 7] = n0y; eF[ef + 8] = n0z;
            eF[ef + 9] = n1x; eF[ef + 10] = n1y; eF[ef + 11] = n1z;
            bits |= _RC_EB_N0 | _RC_EB_N1;
            eIn[eb + 2] = 2;
        } else if (nc === 1) {
            eF[ef + 9] = n0x; eF[ef + 10] = n0y; eF[ef + 11] = n0z;
            bits |= _RC_EB_N1;
            eIn[eb + 2] = 2;
        }
        eIn[eb + 4] = bits;
        return e;
    }

    function _rcUnprojectStations(col, i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz, wantOutline, hashQ) {
        const stCount = col.stCount;
        if (_rcM.length < stCount * 12) _rcM = new Float64Array(stCount * 12);
        if (_rcN.length < stCount * 3) _rcN = new Float64Array(stCount * 3);
        if (_rcT.length < stCount * 3) _rcT = new Float64Array(stCount * 3);
        if (_rcW.length < stCount * 3) _rcW = new Float64Array(stCount * 3);
        if (_rcNOct.length < stCount) {
            _rcNOct = new Int32Array(stCount);
            _rcNNOct = new Int32Array(stCount);
            _rcWPOct = new Int32Array(stCount);
            _rcWNOct = new Int32Array(stCount);
            _rcTOct = new Int32Array(stCount);
        }
        if (wantOutline && _rcH.length < stCount * 4) _rcH = new Uint32Array(stCount * 4);
        const stM = _rcM, stN = _rcN, stT = _rcT, stW = _rcW, stH = _rcH;
        const stNOct = _rcNOct, stNNOct = _rcNNOct, stWPOct = _rcWPOct, stWNOct = _rcWNOct, stTOct = _rcTOct;
        const stRot = col.stRot, stFr = col.stFr;

        let rad2 = 0;
        for (let s = 0; s < stCount; s++) {
            const rb = s * 12, hb = s * 4;
            let rx = stRot[rb], ry = stRot[rb + 1], rz = stRot[rb + 2];
            let mx = i00 * rx + i01 * ry + i02 * rz + dMx;
            let my = i10 * rx + i11 * ry + i12 * rz + dMy;
            let mz = i20 * rx + i21 * ry + i22 * rz + dMz;
            stM[rb] = mx; stM[rb + 1] = my; stM[rb + 2] = mz;
            let d = mx * mx + my * my + mz * mz;
            if (d > rad2) rad2 = d;
            if (wantOutline) stH[hb] = (Math.imul(Math.round(mx * hashQ), 73856093) ^ Math.imul(Math.round(my * hashQ), 19349663) ^ Math.imul(Math.round(mz * hashQ), 83492791)) >>> 0;

            rx = stRot[rb + 3]; ry = stRot[rb + 4]; rz = stRot[rb + 5];
            mx = i00 * rx + i01 * ry + i02 * rz + dMx;
            my = i10 * rx + i11 * ry + i12 * rz + dMy;
            mz = i20 * rx + i21 * ry + i22 * rz + dMz;
            stM[rb + 3] = mx; stM[rb + 4] = my; stM[rb + 5] = mz;
            d = mx * mx + my * my + mz * mz;
            if (d > rad2) rad2 = d;
            if (wantOutline) stH[hb + 1] = (Math.imul(Math.round(mx * hashQ), 73856093) ^ Math.imul(Math.round(my * hashQ), 19349663) ^ Math.imul(Math.round(mz * hashQ), 83492791)) >>> 0;

            rx = stRot[rb + 6]; ry = stRot[rb + 7]; rz = stRot[rb + 8];
            mx = i00 * rx + i01 * ry + i02 * rz + dMx;
            my = i10 * rx + i11 * ry + i12 * rz + dMy;
            mz = i20 * rx + i21 * ry + i22 * rz + dMz;
            stM[rb + 6] = mx; stM[rb + 7] = my; stM[rb + 8] = mz;
            d = mx * mx + my * my + mz * mz;
            if (d > rad2) rad2 = d;
            if (wantOutline) stH[hb + 2] = (Math.imul(Math.round(mx * hashQ), 73856093) ^ Math.imul(Math.round(my * hashQ), 19349663) ^ Math.imul(Math.round(mz * hashQ), 83492791)) >>> 0;

            rx = stRot[rb + 9]; ry = stRot[rb + 10]; rz = stRot[rb + 11];
            mx = i00 * rx + i01 * ry + i02 * rz + dMx;
            my = i10 * rx + i11 * ry + i12 * rz + dMy;
            mz = i20 * rx + i21 * ry + i22 * rz + dMz;
            stM[rb + 9] = mx; stM[rb + 10] = my; stM[rb + 11] = mz;
            d = mx * mx + my * my + mz * mz;
            if (d > rad2) rad2 = d;
            if (wantOutline) stH[hb + 3] = (Math.imul(Math.round(mx * hashQ), 73856093) ^ Math.imul(Math.round(my * hashQ), 19349663) ^ Math.imul(Math.round(mz * hashQ), 83492791)) >>> 0;

            const fb = s * 9, ob = s * 3;
            const ubx = stFr[fb], uby = stFr[fb + 1], ubz = stFr[fb + 2];
            const nx0 = i00 * ubx + i01 * uby + i02 * ubz;
            const ny0 = i10 * ubx + i11 * uby + i12 * ubz;
            const nz0 = i20 * ubx + i21 * uby + i22 * ubz;
            const nl0 = 1 / (Math.sqrt(nx0 * nx0 + ny0 * ny0 + nz0 * nz0) || 1);
            const snx = nx0 * nl0, sny = ny0 * nl0, snz = nz0 * nl0;
            stN[ob] = snx; stN[ob + 1] = sny; stN[ob + 2] = snz;
            _octPackPosNeg(snx, sny, snz, stNOct, stNNOct, s);

            const tvx = stFr[fb + 6], tvy = stFr[fb + 7], tvz = stFr[fb + 8];
            const tx0 = i00 * tvx + i01 * tvy + i02 * tvz;
            const ty0 = i10 * tvx + i11 * tvy + i12 * tvz;
            const tz0 = i20 * tvx + i21 * tvy + i22 * tvz;
            const tl0 = 1 / (Math.sqrt(tx0 * tx0 + ty0 * ty0 + tz0 * tz0) || 1);
            const stx = tx0 * tl0, sty = ty0 * tl0, stz = tz0 * tl0;
            stT[ob] = stx; stT[ob + 1] = sty; stT[ob + 2] = stz;
            stTOct[s] = _octPack(stx, sty, stz);

            const wax = stFr[fb + 3], way = stFr[fb + 4], waz = stFr[fb + 5];
            const wx0 = i00 * wax + i01 * way + i02 * waz;
            const wy0 = i10 * wax + i11 * way + i12 * waz;
            const wz0 = i20 * wax + i21 * way + i22 * waz;
            const wl0 = -1 / (Math.sqrt(wx0 * wx0 + wy0 * wy0 + wz0 * wz0) || 1);
            const swx = wx0 * wl0, swy = wy0 * wl0, swz = wz0 * wl0;
            stW[ob] = swx; stW[ob + 1] = swy; stW[ob + 2] = swz;
            _octPackPosNeg(swx, swy, swz, stWPOct, stWNOct, s);
        }
        return Math.sqrt(rad2);
    }

    function _rcPrecomputeCaps(col, vr00, vr01, vr02, vr10, vr11, vr12, vr20, vr21, vr22, persp0, fl0, retainScratch) {
        const nCaps = col.capCount;
        if (nCaps > _rcCapInterior.length) {
            _rcCapInterior = new Uint8Array(Math.max(64, nCaps));
            _rcCapNrm = new Float64Array(Math.max(64, nCaps) * 4);
        }
        const capInt = _rcCapInterior;
        const capNrm = _rcCapNrm;
        capInt.fill(0, 0, nCaps);
        let fsVal = null, fsKeyA = null, fsKeyB = null, fsMask = 0;
        if (nCaps > 1) {
            const fsCap = _bmPow2(nCaps * 2, 64);
            fsMask = fsCap - 1;
            fsKeyA = _scratch._bmFsKeyA.length >= fsCap ? _scratch._bmFsKeyA : new Uint32Array(fsCap);
            fsKeyB = _scratch._bmFsKeyB.length >= fsCap ? _scratch._bmFsKeyB : new Uint32Array(fsCap);
            fsVal = _scratch._bmFsVal.length >= fsCap ? _scratch._bmFsVal : new Int32Array(fsCap);
            if (retainScratch && fsCap <= 262144) {
                if (fsKeyA !== _scratch._bmFsKeyA) _scratch._bmFsKeyA = fsKeyA;
                if (fsKeyB !== _scratch._bmFsKeyB) _scratch._bmFsKeyB = fsKeyB;
                if (fsVal !== _scratch._bmFsVal) _scratch._bmFsVal = fsVal;
            }
            fsVal.fill(-1, 0, fsCap);
        }
        const nPieces = col.pieceCount, pI = col.pI;
        const stM = _rcM, stH = _rcH, stDots = col.stDots;
        let cIdx = 0;
        for (let p = 0; p < nPieces; p++) {
            const ib = p * 8, flags = pI[ib + 7];
            if (!(flags & 3)) continue;
            const st0 = pI[ib], ns = pI[ib + 1];
            for (let which = 0; which < 2; which++) {
                if (!(flags & (1 << which))) continue;
                const sc = (which === 0 ? st0 : (st0 + ns - 1));
                const mb = sc * 12;
                const x0 = stM[mb], y0 = stM[mb + 1], z0 = stM[mb + 2];
                const x1 = stM[mb + 3], y1 = stM[mb + 4], z1 = stM[mb + 5];
                const x2 = stM[mb + 9], y2 = stM[mb + 10], z2 = stM[mb + 11];
                const x3 = stM[mb + 6], y3 = stM[mb + 7], z3 = stM[mb + 8];
                let cnx = (y0 - y1) * (z0 + z1) + (y1 - y2) * (z1 + z2) + (y2 - y3) * (z2 + z3) + (y3 - y0) * (z3 + z0);
                let cny = (z0 - z1) * (x0 + x1) + (z1 - z2) * (x1 + x2) + (z2 - z3) * (x2 + x3) + (z3 - z0) * (x3 + x0);
                let cnz = (x0 - x1) * (y0 + y1) + (x1 - x2) * (y1 + y2) + (x2 - x3) * (y2 + y3) + (x3 - x0) * (y3 + y0);
                const nl = Math.sqrt(cnx * cnx + cny * cny + cnz * cnz);
                const nlInv = 1 / (nl || 1);
                cnx *= nlInv; cny *= nlInv; cnz *= nlInv;
                const vx0 = vr00 * x0 + vr01 * y0 + vr02 * z0;
                const vy0 = vr10 * x0 + vr11 * y0 + vr12 * z0;
                const vz0 = vr20 * x0 + vr21 * y0 + vr22 * z0;
                const rnx = vr00 * cnx + vr01 * cny + vr02 * cnz;
                const rny = vr10 * cnx + vr11 * cny + vr12 * cnz;
                const rnz = vr20 * cnx + vr21 * cny + vr22 * cnz;
                let vdx = 0, vdy = 0, vdz = 1;
                if (persp0) {
                    const dvx = -vx0, dvy = -vy0, dvz = fl0 - vz0;
                    const vm = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz) || 1;
                    vdx = dvx / vm; vdy = dvy / vm; vdz = dvz / vm;
                }
                const nlDot = which === 0 ? -stDots[sc * 6 + 2] : stDots[sc * 6 + 2];
                if ((rnx * vdx + rny * vdy + rnz * vdz < 0) !== (nlDot < 0)) {
                    cnx = -cnx; cny = -cny; cnz = -cnz;
                }
                const cnB = cIdx * 4;
                capNrm[cnB] = cnx; capNrm[cnB + 1] = cny; capNrm[cnB + 2] = cnz; capNrm[cnB + 3] = nl;
                if (fsVal) {
                    const hb = sc * 4;
                    const k0 = stH[hb], k1 = stH[hb + 1], k2 = stH[hb + 3], k3 = stH[hb + 2];
                    const a = (k0 + k1 + k2 + k3) >>> 0;
                    const b = (1 ^ k0 ^ k1 ^ k2 ^ k3) >>> 0;
                    let idx = ((Math.imul(a, 2654435761) ^ b) >>> 0) & fsMask;
                    let prev = fsVal[idx];
                    while (prev >= 0 && (fsKeyA[idx] !== a || fsKeyB[idx] !== b)) {
                        idx = (idx + 1) & fsMask;
                        prev = fsVal[idx];
                    }
                    if (prev < 0) {
                        fsKeyA[idx] = a; fsKeyB[idx] = b; fsVal[idx] = cIdx;
                    } else {
                        capInt[prev] = 1; capInt[cIdx] = 1;
                    }
                }
                cIdx++;
            }
        }
    }

    function _rcPrepEdgeState(wantOutline, nFaces, nRibs, retainScratch) {
        _rc_retain = retainScratch;
        _rc_gN = 0; _rc_eN = 0; _rc_ghN = 0;
        if (!wantOutline) {
            _rc_gCap = 0; _rc_eCap = 0; _rc_emCap = 0; _rc_emMask = 0; _rc_ghCap = 0;
            return;
        }
        let gCap = Math.max(1024, (nFaces * (nFaces > 16384 ? 1.08 : (nFaces > 4096 ? 1.55 : 2.2))) | 0);
        const gHead = _scratch._bmGHead.length >= gCap ? _scratch._bmGHead : new Int32Array(gCap);
        const gTail = _scratch._bmGTail.length >= gCap ? _scratch._bmGTail : new Int32Array(gCap);
        if (gHead.length > gCap && gTail.length > gCap) gCap = Math.min(gHead.length, gTail.length);
        if (retainScratch) {
            if (gHead !== _scratch._bmGHead) _scratch._bmGHead = gHead;
            if (gTail !== _scratch._bmGTail) _scratch._bmGTail = gTail;
        }
        const emCap = (nFaces > 16384) ? _bmPow2(Math.max(1024, (nFaces * 2.0) | 0)) : _bmPow2(gCap * 2);
        const emCap2 = emCap * 2;
        const emKV = _bmRcEmKV.length >= emCap2 ? _bmRcEmKV : new Int32Array(emCap2);
        if (retainScratch && emCap <= 262144) {
            if (emKV !== _bmRcEmKV) _bmRcEmKV = emKV;
        }
        emKV.fill(-1, 0, emCap2);
        let eCap = gCap;
        const needEF = eCap * _RC_E_F, needEI = eCap * _RC_E_I;
        const eF = _scratch._bmEF.length >= needEF ? _scratch._bmEF : new Float32Array(needEF);
        const eCol = _scratch._bmECol.length >= eCap ? _scratch._bmECol : new Uint32Array(eCap);
        const eIn = _scratch._bmEIn.length >= needEI ? _scratch._bmEIn : new Int32Array(needEI);
        const eHi = _scratch._bmEHi.length >= eCap ? _scratch._bmEHi : new Uint32Array(eCap);
        const eNext = _scratch._bmENext.length >= eCap ? _scratch._bmENext : new Int32Array(eCap);
        const minSharedE = Math.min(Math.floor(eF.length / _RC_E_F), eCol.length, Math.floor(eIn.length / _RC_E_I), eHi.length, eNext.length);
        if (minSharedE > eCap) eCap = minSharedE;
        if (retainScratch) {
            if (eF !== _scratch._bmEF) _scratch._bmEF = eF;
            if (eCol !== _scratch._bmECol) _scratch._bmECol = eCol;
            if (eIn !== _scratch._bmEIn) _scratch._bmEIn = eIn;
            if (eHi !== _scratch._bmEHi) _scratch._bmEHi = eHi;
            if (eNext !== _scratch._bmENext) _scratch._bmENext = eNext;
        }
        _rc_gCap = gCap; _rc_eCap = eCap;
        _rc_emCap = emCap; _rc_emMask = emCap2 - 2;
        _rc_gHead = gHead; _rc_gTail = gTail;
        _rc_emKV = emKV;
        _rc_eF = eF; _rc_eCol = eCol; _rc_eIn = eIn; _rc_eHi = eHi; _rc_eNext = eNext;

        if (nRibs > 0) {
            const ghCap = 64;
            const ghLo = _scratch._bmGhLo.length >= ghCap ? _scratch._bmGhLo : new Uint32Array(ghCap);
            const ghHi = _scratch._bmGhHi.length >= ghCap ? _scratch._bmGhHi : new Uint32Array(ghCap);
            const ghFi = _scratch._bmGhFi.length >= ghCap ? _scratch._bmGhFi : new Uint32Array(ghCap);
            const ghMeta = _rcGhMeta.length >= ghCap ? _rcGhMeta : new Int32Array(ghCap);
            if (retainScratch) {
                if (ghLo !== _scratch._bmGhLo) _scratch._bmGhLo = ghLo;
                if (ghHi !== _scratch._bmGhHi) _scratch._bmGhHi = ghHi;
                if (ghFi !== _scratch._bmGhFi) _scratch._bmGhFi = ghFi;
                if (ghMeta !== _rcGhMeta) _rcGhMeta = ghMeta;
            }
            _rc_ghCap = ghCap;
            _rc_ghLo = ghLo; _rc_ghHi = ghHi; _rc_ghFi = ghFi; _rc_ghMeta = ghMeta;
        } else {
            _rc_ghCap = 0; _rc_ghLo = null; _rc_ghHi = null; _rc_ghFi = null; _rc_ghMeta = null;
        }
    }

    function _rcPushDegenerateQuadEdges(
        h0, h1, h2, h3, x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3,
        inkX, inkY, inkZ, stepQuad, fullOut, gA, gB, p, k, si,
        railBits, crossBits, seamCrossBits, rgbW, ownLo, ownHi
    ) {
        let ownN = 0;
        for (let i2 = 0; i2 < 4; i2++) {
            if (stepQuad && (i2 === 0 || i2 === 2)) continue;
            const ka = i2 === 0 ? h0 : i2 === 1 ? h1 : i2 === 2 ? h2 : h3;
            const kb = i2 === 0 ? h1 : i2 === 1 ? h2 : i2 === 2 ? h3 : h0;
            if (ka === kb) continue;
            const lo = ka < kb ? ka : kb, other = ka < kb ? kb : ka;
            let dup = false;
            for (let k2 = 0; k2 < ownN; k2++) if (ownLo[k2] === lo && ownHi[k2] === other) { dup = true; break; }
            if (dup) continue;
            if (ownN < 4) { ownLo[ownN] = lo; ownHi[ownN] = other; ownN++; }
            if (!fullOut && (i2 === 0 || i2 === 2)) {
                _rcPushGhost(lo, other, p, (k << 4) | (si << 2) | i2);
                continue;
            }
            const ax = i2 === 0 ? x0 : i2 === 1 ? x1 : i2 === 2 ? x2 : x3;
            const ay = i2 === 0 ? y0 : i2 === 1 ? y1 : i2 === 2 ? y2 : y3;
            const az = i2 === 0 ? z0 : i2 === 1 ? z1 : i2 === 2 ? z2 : z3;
            const bx = i2 === 0 ? x1 : i2 === 1 ? x2 : i2 === 2 ? x3 : x0;
            const by = i2 === 0 ? y1 : i2 === 1 ? y2 : i2 === 2 ? y3 : y0;
            const bz = i2 === 0 ? z1 : i2 === 1 ? z2 : i2 === 2 ? z3 : z0;
            const addBits = (i2 === 1 || i2 === 3) ? railBits : (((i2 === 0 && gA) || (i2 === 2 && gB)) ? seamCrossBits : crossBits);
            _rcPushEdge(lo, other, ax, ay, az, bx, by, bz, inkX, inkY, inkZ, addBits, rgbW);
        }
    }

    function _rcFillAndCollectEdges(col, vr00, vr01, vr02, vr10, vr11, vr12, vr20, vr21, vr22, persp0, fl0, wantOutline, richMode, nFaces, data, df32, di32, di16, du8, cen, computeKeepHdr) {
        const nPieces = col.pieceCount;
        const pI = col.pI, pC = col.pC, stDots = col.stDots, stThin = col.stThin;
        const stM = _rcM, stN = _rcN, stW = _rcW, stH = _rcH;
        const stNOct = _rcNOct, stNNOct = _rcNNOct, stWPOct = _rcWPOct, stWNOct = _rcWNOct, stTOct = _rcTOct;
        const capInt = _rcCapInterior, capNrm = _rcCapNrm;
        const ownLo = new Uint32Array(4), ownHi = new Uint32Array(4);
        const TX_OCT = _octPack(1, 0, 0);
        let ci2 = 0, capIdx = 0, foIdx = 0;
        let kh = computeKeepHdr !== undefined ? (computeKeepHdr >>> 0) : 0;
        const doHash = computeKeepHdr !== undefined && (nFaces * FILL_BYTES <= MESH_KEEP_MAX_BYTES);
        const isLE = _IS_LE;

        for (let p = 0; p < nPieces; p++) {
            const ib = p * 8, cb = p * 9;
            const st0 = pI[ib], ns = pI[ib + 1], res = pI[ib + 2];
            const palSlot = pI[ib + 3], palInk = pI[ib + 4], seamAbs = pI[ib + 5];
            const a0 = pI[ib + 6], flags = pI[ib + 7];
            _rc_pRes = res;
            _rc_pPal = palInk;
            const pSS = (flags >> 6) & 3;
            const co = (flags & 16) !== 0;
            const sqLoop = (flags & 32) !== 0;
            const r = _u8(pC[cb]), g2 = _u8(pC[cb + 1]), b = _u8(pC[cb + 2]);
            const kAvg = pC[cb + 3], oB = pC[cb + 4], oLb = pC[cb + 5];
            const oT = pC[cb + 6], oN = pC[cb + 7], oLn = pC[cb + 8];
            const sideWhite = richMode && pSS === 2;
            const fullOut = sideWhite ? 1 : 0;
            const outOnly = (sqLoop || !richMode) ? 1 : 0;
            const bColMode = (richMode && pSS === 1 && !co) ? 3 : 0;
            const sColMode = palSlot < 0 ? 0 : (sideWhite ? 2 : 0);
            const sr = sideWhite ? 244 : r, sg = sideWhite ? 246 : g2, sb2 = sideWhite ? 240 : b;
            const capMode = palInk < 0 ? 0 : (sideWhite ? 2 : 0);
            const railBits = (fullOut ? _RC_EB_FULL : 0) | (outOnly ? _RC_EB_OUTER : 0) | _RC_EB_ALONG;
            const crossBits = (fullOut ? _RC_EB_FULL : 0) | (outOnly ? _RC_EB_OUTER : 0) | (richMode ? _RC_EB_CROSS : _RC_EB_ALONG);
            const seamCrossBits = crossBits | _RC_EB_SEAM;
            const rgbBaseW = (r | (g2 << 8) | (b << 16)) >>> 0;
            const rgbSideW = (sr | (sg << 8) | (sb2 << 16)) >>> 0;

            let wmx = 0, wmy = 0, wmz = 0, nmx = 0, nmy = 0, nmz = 0;
            for (let sk = 0; sk < ns; sk++) {
                const ob = (st0 + sk) * 3;
                wmx += stW[ob]; wmy += stW[ob + 1]; wmz += stW[ob + 2];
                nmx += stN[ob]; nmy += stN[ob + 1]; nmz += stN[ob + 2];
            }
            const wl = 1 / (Math.sqrt(wmx * wmx + wmy * wmy + wmz * wmz) || 1);
            const nl2 = 1 / (Math.sqrt(nmx * nmx + nmy * nmy + nmz * nmz) || 1);
            wmx *= wl; wmy *= wl; wmz *= wl;
            nmx *= nl2; nmy *= nl2; nmz *= nl2;
            const nmOct = _octPack(nmx, nmy, nmz);
            const wmPosOct = _octPack(wmx, wmy, wmz);
            const wmNegOct = _octPack(-wmx, -wmy, -wmz);
            const kAvgQ = _q15(kAvg);
            const oBQ = _q15(oB), oLbQ = _q15(oLb), oTQ = _q15(oT);
            const oNQ = _q15(oN), oNNegQ = _q15(-oN), oLnQ = _q15(oLn), oLnNegQ = _q15(-oLn);
            const pQ1 = (oTQ & 0xFFFF) | (kAvgQ << 16);
            const pBotQ0 = (oBQ & 0xFFFF) | (oLbQ << 16);
            const pSideQ0Pos = (oNQ & 0xFFFF) | (oLnQ << 16);
            const pSideQ0Neg = (oNNegQ & 0xFFFF) | (oLnNegQ << 16);
            const pBaseColW = rgbBaseW | (bColMode << 24);
            const pSideColW = rgbSideW | (sColMode << 24);
            const pCapColW = rgbSideW | (capMode << 24);

            if (flags & 3) {
                for (let which = 0; which < 2; which++) {
                    if (!(flags & (1 << which))) continue;
                    const sc = which === 0 ? st0 : (st0 + ns - 1);
                    const mb = sc * 12;
                    let cnx, cny, cnz, cnl = 1;
                    if (wantOutline) {
                        const cnB = capIdx * 4;
                        cnx = capNrm[cnB]; cny = capNrm[cnB + 1]; cnz = capNrm[cnB + 2]; cnl = capNrm[cnB + 3];
                    } else {
                        const x0 = stM[mb], y0 = stM[mb + 1], z0 = stM[mb + 2];
                        const x1 = stM[mb + 3], y1 = stM[mb + 4], z1 = stM[mb + 5];
                        const x2 = stM[mb + 9], y2 = stM[mb + 10], z2 = stM[mb + 11];
                        const x3 = stM[mb + 6], y3 = stM[mb + 7], z3 = stM[mb + 8];
                        cnx = (y0 - y1) * (z0 + z1) + (y1 - y2) * (z1 + z2) + (y2 - y3) * (z2 + z3) + (y3 - y0) * (z3 + z0);
                        cny = (z0 - z1) * (x0 + x1) + (z1 - z2) * (x1 + x2) + (z2 - z3) * (x2 + x3) + (z3 - z0) * (x3 + x0);
                        cnz = (x0 - x1) * (y0 + y1) + (x1 - x2) * (y1 + y2) + (x2 - x3) * (y2 + y3) + (x3 - x0) * (y3 + y0);
                        const nlInv = 1 / (Math.sqrt(cnx * cnx + cny * cny + cnz * cnz) || 1);
                        cnx *= nlInv; cny *= nlInv; cnz *= nlInv;
                        const vx0 = vr00 * x0 + vr01 * y0 + vr02 * z0;
                        const vy0 = vr10 * x0 + vr11 * y0 + vr12 * z0;
                        const vz0 = vr20 * x0 + vr21 * y0 + vr22 * z0;
                        const rnx = vr00 * cnx + vr01 * cny + vr02 * cnz;
                        const rny = vr10 * cnx + vr11 * cny + vr12 * cnz;
                        const rnz = vr20 * cnx + vr21 * cny + vr22 * cnz;
                        let vdx = 0, vdy = 0, vdz = 1;
                        if (persp0) {
                            const dvx = -vx0, dvy = -vy0, dvz = fl0 - vz0;
                            const vm = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz) || 1;
                            vdx = dvx / vm; vdy = dvy / vm; vdz = dvz / vm;
                        }
                        const nlDot = which === 0 ? -stDots[sc * 6 + 2] : stDots[sc * 6 + 2];
                        if ((rnx * vdx + rny * vdy + rnz * vdz < 0) !== (nlDot < 0)) {
                            cnx = -cnx; cny = -cny; cnz = -cnz;
                        }
                    }
                    const c0 = mb, c1 = mb + 3, c2 = mb + 9, c3 = mb + 6;
                    const fw = foIdx * 24;
                    df32[fw] = stM[c0]; df32[fw + 1] = stM[c0 + 1]; df32[fw + 2] = stM[c0 + 2];
                    df32[fw + 3] = stM[c1]; df32[fw + 4] = stM[c1 + 1]; df32[fw + 5] = stM[c1 + 2];
                    df32[fw + 6] = stM[c2]; df32[fw + 7] = stM[c2 + 1]; df32[fw + 8] = stM[c2 + 2];
                    df32[fw + 9] = stM[c3]; df32[fw + 10] = stM[c3 + 1]; df32[fw + 11] = stM[c3 + 2];
                    const capOct = _octPack(cnx, cny, cnz);
                    di32[fw + 12] = capOct; di32[fw + 13] = capOct;
                    di32[fw + 14] = TX_OCT; di32[fw + 15] = TX_OCT;
                    di32[fw + 16] = capOct; di32[fw + 17] = capOct;
                    if (isLE) {
                        di32[fw + 18] = 0; di32[fw + 19] = 0;
                        data[fw + 20] = pCapColW;
                        data[fw + 21] = 9 | (100 << 16);
                    } else {
                        const fh = foIdx * 48, fb = foIdx * 96;
                        di16[fh + 36] = 0; di16[fh + 37] = 0; di16[fh + 38] = 0; di16[fh + 39] = 0;
                        du8[fb + 80] = sr; du8[fb + 81] = sg; du8[fb + 82] = sb2; du8[fb + 83] = capMode;
                        du8[fb + 84] = 9; du8[fb + 85] = 0; du8[fb + 86] = 100; du8[fb + 87] = 0;
                    }
                    df32[fw + 22] = res; df32[fw + 23] = palInk;
                    cen[ci2++] = (stM[c0] + stM[c1] + stM[c2] + stM[c3]) * 0.25;
                    cen[ci2++] = (stM[c0 + 1] + stM[c1 + 1] + stM[c2 + 1] + stM[c3 + 1]) * 0.25;
                    cen[ci2++] = (stM[c0 + 2] + stM[c1 + 2] + stM[c2 + 2] + stM[c3 + 2]) * 0.25;
                    if (doHash) {
                        kh = (Math.imul(kh, 31) + ((stM[c0] * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((stM[c0 + 1] * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((stM[c0 + 2] * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((stM[c2] * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((stM[c2 + 1] * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + (sr | 0)) | 0;
                        kh = (Math.imul(kh, 31) + (res | 0)) | 0;
                        kh = (Math.imul(kh, 31) + 0) | 0;
                    }
                    if (wantOutline && !capInt[capIdx] && cnl >= 1e-6) {
                        const hb = sc * 4;
                        const h0 = stH[hb], h1 = stH[hb + 1], h2 = stH[hb + 3], h3 = stH[hb + 2];
                        const allDistinct = (h0 !== h1 && h1 !== h2 && h2 !== h3 && h3 !== h0 && h0 !== h2 && h1 !== h3);
                        let ownN = 0;
                        const cNoInk = which === 0 ? ((flags & 4) ? _RC_EB_NOINK : 0) : ((flags & 8) ? _RC_EB_NOINK : 0);
                        const capAddBits = _RC_EB_ALONG | cNoInk;
                        for (let i2 = 0; i2 < 4; i2++) {
                            const ka = i2 === 0 ? h0 : i2 === 1 ? h1 : i2 === 2 ? h2 : h3;
                            const kb = i2 === 0 ? h1 : i2 === 1 ? h2 : i2 === 2 ? h3 : h0;
                            if (ka === kb) continue;
                            const lo = ka < kb ? ka : kb, other = ka < kb ? kb : ka;
                            if (!allDistinct) {
                                let dup = false;
                                for (let k2 = 0; k2 < ownN; k2++) if (ownLo[k2] === lo && ownHi[k2] === other) { dup = true; break; }
                                if (dup) continue;
                                if (ownN < 4) { ownLo[ownN] = lo; ownHi[ownN] = other; ownN++; }
                            }
                            const ca = i2 === 0 ? c0 : i2 === 1 ? c1 : i2 === 2 ? c2 : c3;
                            const cb2 = i2 === 0 ? c1 : i2 === 1 ? c2 : i2 === 2 ? c3 : c0;
                            _rcPushEdge(lo, other, stM[ca], stM[ca + 1], stM[ca + 2], stM[cb2], stM[cb2 + 1], stM[cb2 + 2],
                                cnx, cny, cnz, capAddBits, rgbSideW);
                        }
                    }
                    capIdx++;
                    foIdx++;
                }
            }

            for (let k = 0; k + 1 < ns; k++) {
                const sA = st0 + k, sB = sA + 1;
                const gA = (seamAbs >= 0 && (a0 + k === seamAbs || a0 + k === seamAbs + 1)) ? 1 : 0;
                const gB = (seamAbs >= 0 && (a0 + k + 1 === seamAbs || a0 + k + 1 === seamAbs + 1)) ? 1 : 0;
                const stepQuad = !!(gA && gB);
                const thA = stThin[sA], thB = stThin[sB];
                const thinBits = (thA ? 16 : 0) | (thB ? 32 : 0);
                const mA = sA * 12, mB = sB * 12;
                const nOctA = stNOct[sA], nOctB = stNOct[sB], nnOctA = stNNOct[sA];
                const wpOctA = stWPOct[sA], wpOctB = stWPOct[sB], wnOctA = stWNOct[sA], wnOctB = stWNOct[sB];
                const tOctA = stTOct[sA], tOctB = stTOct[sB];
                if (wantOutline && !fullOut && !stepQuad && isLE) {
                    const ax0 = stM[mA], ay0 = stM[mA + 1], az0 = stM[mA + 2];
                    const ax1 = stM[mA + 3], ay1 = stM[mA + 4], az1 = stM[mA + 5];
                    const ax2 = stM[mA + 6], ay2 = stM[mA + 7], az2 = stM[mA + 8];
                    const ax3 = stM[mA + 9], ay3 = stM[mA + 10], az3 = stM[mA + 11];
                    const bx0 = stM[mB], by0 = stM[mB + 1], bz0 = stM[mB + 2];
                    const bx1 = stM[mB + 3], by1 = stM[mB + 4], bz1 = stM[mB + 5];
                    const bx2 = stM[mB + 6], by2 = stM[mB + 7], bz2 = stM[mB + 8];
                    const bx3 = stM[mB + 9], by3 = stM[mB + 10], bz3 = stM[mB + 11];
                    const q2x = (ay0 - ay1) * (az0 + az1) + (ay1 - by1) * (az1 + bz1) + (by1 - by0) * (bz1 + bz0) + (by0 - ay0) * (bz0 + az0);
                    const q2y = (az0 - az1) * (ax0 + ax1) + (az1 - bz1) * (ax1 + bx1) + (bz1 - bz0) * (bx1 + bx0) + (bz0 - az0) * (bx0 + ax0);
                    const q2z = (ax0 - ax1) * (ay0 + ay1) + (ax1 - bx1) * (ay1 + by1) + (bx1 - bx0) * (by1 + by0) + (bx0 - ax0) * (by0 + ay0);
                    const q3x = (ay2 - ay3) * (az2 + az3) + (ay3 - by3) * (az3 + bz3) + (by3 - by2) * (bz3 + bz2) + (by2 - ay2) * (bz2 + az2);
                    const q3y = (az2 - az3) * (ax2 + ax3) + (az3 - bz3) * (ax3 + bx3) + (bz3 - bz2) * (bx3 + bx2) + (bz2 - az2) * (bx2 + ax2);
                    const q3z = (ax2 - ax3) * (ay2 + ay3) + (ax3 - bx3) * (ay3 + by3) + (bx3 - bx2) * (by3 + by2) + (bx2 - ax2) * (by2 + ay2);
                    const hA = sA * 4, hB = sB * 4;
                    const hA0 = stH[hA], hA1 = stH[hA + 1], hA2 = stH[hA + 2], hA3 = stH[hA + 3];
                    const hB0 = stH[hB], hB1 = stH[hB + 1], hB2 = stH[hB + 2], hB3 = stH[hB + 3];
                    if (q2x * q2x + q2y * q2y + q2z * q2z >= 1e-12 && q3x * q3x + q3y * q3y + q3z * q3z >= 1e-12
                        && hA0 !== hA2 && hA2 !== hB2 && hB2 !== hB0 && hB0 !== hA0 && hA0 !== hB2 && hA2 !== hB0
                        && hA1 !== hA3 && hA3 !== hB3 && hB3 !== hB1 && hB1 !== hA1 && hA1 !== hB3 && hA3 !== hB1
                        && hA0 !== hA1 && hA1 !== hB1 && hB1 !== hB0 && hB0 !== hA0 && hA0 !== hB1 && hA1 !== hB0
                        && hA2 !== hA3 && hA3 !== hB3 && hB3 !== hB2 && hB2 !== hA2 && hA2 !== hB3 && hA3 !== hB2) {
                        const topMetaW = (1 | thinBits) | (100 << 16);
                        const botMetaW = thinBits | (100 << 16);
                        const sTopW = (1 | 4) | (100 << 16);
                        const sBotW = 4 | (100 << 16);

                        // si=0 (top): 0,2 -> b2,b0
                        let fw = foIdx * 24;
                        df32[fw] = ax0; df32[fw + 1] = ay0; df32[fw + 2] = az0;
                        df32[fw + 3] = ax2; df32[fw + 4] = ay2; df32[fw + 5] = az2;
                        df32[fw + 6] = bx2; df32[fw + 7] = by2; df32[fw + 8] = bz2;
                        df32[fw + 9] = bx0; df32[fw + 10] = by0; df32[fw + 11] = bz0;
                        di32[fw + 12] = nOctA; di32[fw + 13] = nOctB;
                        di32[fw + 14] = tOctA; di32[fw + 15] = tOctB;
                        di32[fw + 16] = nOctA; di32[fw + 17] = nmOct;
                        di32[fw + 18] = pBotQ0; di32[fw + 19] = pQ1;
                        data[fw + 20] = pBaseColW; data[fw + 21] = topMetaW;
                        df32[fw + 22] = res; df32[fw + 23] = palSlot;
                        cen[ci2++] = (ax0 + ax2 + bx2 + bx0) * 0.25;
                        cen[ci2++] = (ay0 + ay2 + by2 + by0) * 0.25;
                        cen[ci2++] = (az0 + az2 + bz2 + bz0) * 0.25;
                        if (doHash) {
                            kh = (Math.imul(kh, 31) + ((ax0 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((ay0 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((az0 * 64) | 0)) | 0;
                            kh = (Math.imul(kh, 31) + ((bx2 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((by2 * 64) | 0)) | 0;
                            kh = (Math.imul(kh, 31) + (r | 0)) | 0; kh = (Math.imul(kh, 31) + (res | 0)) | 0; kh = Math.imul(kh, 31) | 0;
                        }

                        // si=1 (bot): 1,3 -> b3,b1
                        fw += 24;
                        df32[fw] = ax1; df32[fw + 1] = ay1; df32[fw + 2] = az1;
                        df32[fw + 3] = ax3; df32[fw + 4] = ay3; df32[fw + 5] = az3;
                        df32[fw + 6] = bx3; df32[fw + 7] = by3; df32[fw + 8] = bz3;
                        df32[fw + 9] = bx1; df32[fw + 10] = by1; df32[fw + 11] = bz1;
                        di32[fw + 12] = nOctA; di32[fw + 13] = nOctB;
                        di32[fw + 14] = tOctA; di32[fw + 15] = tOctB;
                        di32[fw + 16] = nnOctA; di32[fw + 17] = nmOct;
                        di32[fw + 18] = pBotQ0; di32[fw + 19] = pQ1;
                        data[fw + 20] = pBaseColW; data[fw + 21] = botMetaW;
                        df32[fw + 22] = res; df32[fw + 23] = palSlot;
                        cen[ci2++] = (ax1 + ax3 + bx3 + bx1) * 0.25;
                        cen[ci2++] = (ay1 + ay3 + by3 + by1) * 0.25;
                        cen[ci2++] = (az1 + az3 + bz3 + bz1) * 0.25;
                        if (doHash) {
                            kh = (Math.imul(kh, 31) + ((ax1 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((ay1 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((az1 * 64) | 0)) | 0;
                            kh = (Math.imul(kh, 31) + ((bx3 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((by3 * 64) | 0)) | 0;
                            kh = (Math.imul(kh, 31) + (r | 0)) | 0; kh = (Math.imul(kh, 31) + (res | 0)) | 0; kh = Math.imul(kh, 31) | 0;
                        }

                        // si=2 (sideL): 0,1 -> b1,b0
                        fw += 24;
                        df32[fw] = ax0; df32[fw + 1] = ay0; df32[fw + 2] = az0;
                        df32[fw + 3] = ax1; df32[fw + 4] = ay1; df32[fw + 5] = az1;
                        df32[fw + 6] = bx1; df32[fw + 7] = by1; df32[fw + 8] = bz1;
                        df32[fw + 9] = bx0; df32[fw + 10] = by0; df32[fw + 11] = bz0;
                        di32[fw + 12] = wnOctA; di32[fw + 13] = wnOctB;
                        di32[fw + 14] = tOctA; di32[fw + 15] = tOctB;
                        di32[fw + 16] = wnOctA; di32[fw + 17] = wmNegOct;
                        di32[fw + 18] = pSideQ0Pos; di32[fw + 19] = pQ1;
                        data[fw + 20] = pSideColW; data[fw + 21] = sTopW;
                        df32[fw + 22] = res; df32[fw + 23] = palSlot;
                        cen[ci2++] = (ax0 + ax1 + bx1 + bx0) * 0.25;
                        cen[ci2++] = (ay0 + ay1 + by1 + by0) * 0.25;
                        cen[ci2++] = (az0 + az1 + bz1 + bz0) * 0.25;
                        if (doHash) {
                            kh = (Math.imul(kh, 31) + ((ax0 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((ay0 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((az0 * 64) | 0)) | 0;
                            kh = (Math.imul(kh, 31) + ((bx1 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((by1 * 64) | 0)) | 0;
                            kh = (Math.imul(kh, 31) + (sr | 0)) | 0; kh = (Math.imul(kh, 31) + (res | 0)) | 0; kh = Math.imul(kh, 31) | 0;
                        }

                        // si=3 (sideR): 2,3 -> b3,b2
                        fw += 24;
                        df32[fw] = ax2; df32[fw + 1] = ay2; df32[fw + 2] = az2;
                        df32[fw + 3] = ax3; df32[fw + 4] = ay3; df32[fw + 5] = az3;
                        df32[fw + 6] = bx3; df32[fw + 7] = by3; df32[fw + 8] = bz3;
                        df32[fw + 9] = bx2; df32[fw + 10] = by2; df32[fw + 11] = bz2;
                        di32[fw + 12] = wpOctA; di32[fw + 13] = wpOctB;
                        di32[fw + 14] = tOctA; di32[fw + 15] = tOctB;
                        di32[fw + 16] = wpOctA; di32[fw + 17] = wmPosOct;
                        di32[fw + 18] = pSideQ0Neg; di32[fw + 19] = pQ1;
                        data[fw + 20] = pSideColW; data[fw + 21] = sBotW;
                        df32[fw + 22] = res; df32[fw + 23] = palSlot;
                        cen[ci2++] = (ax2 + ax3 + bx3 + bx2) * 0.25;
                        cen[ci2++] = (ay2 + ay3 + by3 + by2) * 0.25;
                        cen[ci2++] = (az2 + az3 + bz3 + bz2) * 0.25;
                        if (doHash) {
                            kh = (Math.imul(kh, 31) + ((ax2 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((ay2 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((az2 * 64) | 0)) | 0;
                            kh = (Math.imul(kh, 31) + ((bx3 * 64) | 0)) | 0; kh = (Math.imul(kh, 31) + ((by3 * 64) | 0)) | 0;
                            kh = (Math.imul(kh, 31) + (sr | 0)) | 0; kh = (Math.imul(kh, 31) + (res | 0)) | 0; kh = Math.imul(kh, 31) | 0;
                        }
                        foIdx += 4;

                        const aB3 = sA * 3;
                        const nAx = stN[aB3], nAy = stN[aB3 + 1], nAz = stN[aB3 + 2];
                        const wAx = stW[aB3], wAy = stW[aB3 + 1], wAz = stW[aB3 + 2];
                        const r2lo = hA2 < hB2 ? hA2 : hB2, r2hi = hA2 < hB2 ? hB2 : hA2;
                        const r0lo = hB0 < hA0 ? hB0 : hA0, r0hi = hB0 < hA0 ? hA0 : hB0;
                        const r3lo = hA3 < hB3 ? hA3 : hB3, r3hi = hA3 < hB3 ? hB3 : hA3;
                        const r1lo = hB1 < hA1 ? hB1 : hA1, r1hi = hB1 < hA1 ? hA1 : hB1;
                        if (k === 0 || k + 2 === ns) {
                            const ghCrossBits = richMode ? _RC_EB_CROSS : _RC_EB_ALONG;
                            const gb0 = gA ? (ghCrossBits | _RC_EB_SEAM) : ghCrossBits;
                            const gb2 = gB ? (ghCrossBits | _RC_EB_SEAM) : ghCrossBits;
                            // si=0: c0, r2, c2, r0
                            if (k === 0) _rcPushGhostInline(hA0 < hA2 ? hA0 : hA2, hA0 < hA2 ? hA2 : hA0, ax0, ay0, az0, ax2, ay2, az2, nAx, nAy, nAz, gb0);
                            _rcPushEdge(r2lo, r2hi, ax2, ay2, az2, bx2, by2, bz2, nAx, nAy, nAz, railBits, rgbBaseW);
                            if (k + 2 === ns) _rcPushGhostInline(hB2 < hB0 ? hB2 : hB0, hB2 < hB0 ? hB0 : hB2, bx2, by2, bz2, bx0, by0, bz0, nAx, nAy, nAz, gb2);
                            _rcPushEdge(r0lo, r0hi, bx0, by0, bz0, ax0, ay0, az0, nAx, nAy, nAz, railBits, rgbBaseW);
                            // si=1: c0, r3, c2, r1
                            if (k === 0) _rcPushGhostInline(hA1 < hA3 ? hA1 : hA3, hA1 < hA3 ? hA3 : hA1, ax1, ay1, az1, ax3, ay3, az3, -nAx, -nAy, -nAz, gb0);
                            _rcPushEdge(r3lo, r3hi, ax3, ay3, az3, bx3, by3, bz3, -nAx, -nAy, -nAz, railBits, rgbBaseW);
                            if (k + 2 === ns) _rcPushGhostInline(hB3 < hB1 ? hB3 : hB1, hB3 < hB1 ? hB1 : hB3, bx3, by3, bz3, bx1, by1, bz1, -nAx, -nAy, -nAz, gb2);
                            _rcPushEdge(r1lo, r1hi, bx1, by1, bz1, ax1, ay1, az1, -nAx, -nAy, -nAz, railBits, rgbBaseW);
                            // si=2: c0, r1, c2, r0
                            if (k === 0) _rcPushGhostInline(hA0 < hA1 ? hA0 : hA1, hA0 < hA1 ? hA1 : hA0, ax0, ay0, az0, ax1, ay1, az1, -wAx, -wAy, -wAz, gb0);
                            _rcPushEdge(r1lo, r1hi, ax1, ay1, az1, bx1, by1, bz1, -wAx, -wAy, -wAz, railBits, rgbSideW);
                            if (k + 2 === ns) _rcPushGhostInline(hB1 < hB0 ? hB1 : hB0, hB1 < hB0 ? hB0 : hB1, bx1, by1, bz1, bx0, by0, bz0, -wAx, -wAy, -wAz, gb2);
                            _rcPushEdge(r0lo, r0hi, bx0, by0, bz0, ax0, ay0, az0, -wAx, -wAy, -wAz, railBits, rgbSideW);
                            // si=3: c0, r3, c2, r2
                            if (k === 0) _rcPushGhostInline(hA2 < hA3 ? hA2 : hA3, hA2 < hA3 ? hA3 : hA2, ax2, ay2, az2, ax3, ay3, az3, wAx, wAy, wAz, gb0);
                            _rcPushEdge(r3lo, r3hi, ax3, ay3, az3, bx3, by3, bz3, wAx, wAy, wAz, railBits, rgbSideW);
                            if (k + 2 === ns) _rcPushGhostInline(hB3 < hB2 ? hB3 : hB2, hB3 < hB2 ? hB2 : hB3, bx3, by3, bz3, bx2, by2, bz2, wAx, wAy, wAz, gb2);
                            _rcPushEdge(r2lo, r2hi, bx2, by2, bz2, ax2, ay2, az2, wAx, wAy, wAz, railBits, rgbSideW);
                        } else {
                            _rcPushEdgePair(r2lo, r2hi, ax2, ay2, az2, bx2, by2, bz2, nAx, nAy, nAz, wAx, wAy, wAz, railBits, rgbBaseW);
                            _rcPushEdgePair(r0lo, r0hi, bx0, by0, bz0, ax0, ay0, az0, nAx, nAy, nAz, -wAx, -wAy, -wAz, railBits, rgbBaseW);
                            _rcPushEdgePair(r3lo, r3hi, ax3, ay3, az3, bx3, by3, bz3, -nAx, -nAy, -nAz, wAx, wAy, wAz, railBits, rgbBaseW);
                            _rcPushEdgePair(r1lo, r1hi, bx1, by1, bz1, ax1, ay1, az1, -nAx, -nAy, -nAz, -wAx, -wAy, -wAz, railBits, rgbBaseW);
                        }
                        continue;
                    }
                }
                let nAx = 0, nAy = 0, nAz = 0, wAx = 0, wAy = 0, wAz = 0, hA = 0, hB = 0;
                if (wantOutline) {
                    const aB3 = sA * 3;
                    nAx = stN[aB3]; nAy = stN[aB3 + 1]; nAz = stN[aB3 + 2];
                    wAx = stW[aB3]; wAy = stW[aB3 + 1]; wAz = stW[aB3 + 2];
                    hA = sA * 4; hB = sB * 4;
                }
                for (let si = 0; si < 4; si++) {
                    const isSide = si >= 2;
                    const top = (si === 0 || si === 2) ? 1 : 0;
                    const c0 = mA + (si === 0 ? 0 : si === 1 ? 3 : si === 2 ? 0 : 6);
                    const c1 = mA + (si === 0 ? 6 : si === 1 ? 9 : si === 2 ? 3 : 9);
                    const c2 = mB + (si === 0 ? 6 : si === 1 ? 9 : si === 2 ? 3 : 9);
                    const c3 = mB + (si === 0 ? 0 : si === 1 ? 3 : si === 2 ? 0 : 6);
                    const sgn = isSide ? (si === 2 ? -1 : 1) : 0;
                    const x0 = stM[c0], y0 = stM[c0 + 1], z0 = stM[c0 + 2];
                    const x1 = stM[c1], y1 = stM[c1 + 1], z1 = stM[c1 + 2];
                    const x2 = stM[c2], y2 = stM[c2 + 1], z2 = stM[c2 + 2];
                    const x3 = stM[c3], y3 = stM[c3 + 1], z3 = stM[c3 + 2];
                    const fw = foIdx * 24;
                    df32[fw] = x0; df32[fw + 1] = y0; df32[fw + 2] = z0;
                    df32[fw + 3] = x1; df32[fw + 4] = y1; df32[fw + 5] = z1;
                    df32[fw + 6] = x2; df32[fw + 7] = y2; df32[fw + 8] = z2;
                    df32[fw + 9] = x3; df32[fw + 10] = y3; df32[fw + 11] = z3;
                    const naOct = isSide ? (sgn < 0 ? wnOctA : wpOctA) : nOctA;
                    const nbOct = isSide ? (sgn < 0 ? wnOctB : wpOctB) : nOctB;
                    di32[fw + 12] = naOct;
                    di32[fw + 13] = nbOct;
                    di32[fw + 14] = tOctA;
                    di32[fw + 15] = tOctB;
                    di32[fw + 16] = isSide ? naOct : (top ? nOctA : nnOctA);
                    di32[fw + 17] = isSide ? (sgn < 0 ? wmNegOct : wmPosOct) : nmOct;
                    if (isLE) {
                        di32[fw + 18] = isSide ? (si === 2 ? pSideQ0Pos : pSideQ0Neg) : pBotQ0;
                        di32[fw + 19] = pQ1;
                        data[fw + 20] = isSide ? pSideColW : pBaseColW;
                        data[fw + 21] = (isSide ? (top | 4) : (top | thinBits)) | (100 << 16);
                    } else {
                        const fh = foIdx * 48, fb = foIdx * 96;
                        di16[fh + 36] = isSide ? (si === 2 ? oNQ : oNNegQ) : oBQ;
                        di16[fh + 37] = isSide ? (si === 2 ? oLnQ : oLnNegQ) : oLbQ;
                        di16[fh + 38] = oTQ;
                        di16[fh + 39] = kAvgQ;
                        du8[fb + 80] = isSide ? sr : r; du8[fb + 81] = isSide ? sg : g2; du8[fb + 82] = isSide ? sb2 : b;
                        du8[fb + 83] = isSide ? sColMode : bColMode;
                        du8[fb + 84] = top | (isSide ? 4 : thinBits);
                        du8[fb + 85] = 0; du8[fb + 86] = 100; du8[fb + 87] = 0;
                    }
                    df32[fw + 22] = res;
                    df32[fw + 23] = palSlot;
                    cen[ci2++] = (x0 + x1 + x2 + x3) * 0.25;
                    cen[ci2++] = (y0 + y1 + y2 + y3) * 0.25;
                    cen[ci2++] = (z0 + z1 + z2 + z3) * 0.25;
                    if (doHash) {
                        kh = (Math.imul(kh, 31) + ((x0 * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((y0 * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((z0 * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((x2 * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((y2 * 64) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + ((isSide ? sr : r) | 0)) | 0;
                        kh = (Math.imul(kh, 31) + (res | 0)) | 0;
                        kh = (Math.imul(kh, 31) + 0) | 0;
                    }
                    if (wantOutline) {
                        let skipFace = false;
                        if (isSide) {
                            const qnx = (y0 - y1) * (z0 + z1) + (y1 - y2) * (z1 + z2) + (y2 - y3) * (z2 + z3) + (y3 - y0) * (z3 + z0);
                            const qny = (z0 - z1) * (x0 + x1) + (z1 - z2) * (x1 + x2) + (z2 - z3) * (x2 + x3) + (z3 - z0) * (x3 + x0);
                            const qnz = (x0 - x1) * (y0 + y1) + (x1 - x2) * (y1 + y2) + (x2 - x3) * (y2 + y3) + (x3 - x0) * (y3 + y0);
                            if (qnx * qnx + qny * qny + qnz * qnz < 1e-12) skipFace = true;
                        }
                        if (!skipFace) {
                            let inkX = isSide ? wAx * sgn : (top ? nAx : -nAx);
                            let inkY = isSide ? wAy * sgn : (top ? nAy : -nAy);
                            let inkZ = isSide ? wAz * sgn : (top ? nAz : -nAz);
                            if (stepQuad && k > 0) {
                                const dfB = st0 * 3;
                                inkX = isSide ? stW[dfB] * sgn : (top ? stN[dfB] : -stN[dfB]);
                                inkY = isSide ? stW[dfB + 1] * sgn : (top ? stN[dfB + 1] : -stN[dfB + 1]);
                                inkZ = isSide ? stW[dfB + 2] * sgn : (top ? stN[dfB + 2] : -stN[dfB + 2]);
                            }
                            const h0 = stH[hA + (si === 0 ? 0 : si === 1 ? 1 : si === 2 ? 0 : 2)];
                            const h1 = stH[hA + (si === 0 ? 2 : si === 1 ? 3 : si === 2 ? 1 : 3)];
                            const h2 = stH[hB + (si === 0 ? 2 : si === 1 ? 3 : si === 2 ? 1 : 3)];
                            const h3 = stH[hB + (si === 0 ? 0 : si === 1 ? 1 : si === 2 ? 0 : 2)];
                            const rgbW = isSide ? rgbSideW : rgbBaseW;
                            if (h0 !== h1 && h1 !== h2 && h2 !== h3 && h3 !== h0 && h0 !== h2 && h1 !== h3) {
                                if (!stepQuad) {
                                    const lo0 = h0 < h1 ? h0 : h1, hi0 = h0 < h1 ? h1 : h0;
                                    if (!fullOut) { if (k === 0) _rcPushGhostInline(lo0, hi0, x0, y0, z0, x1, y1, z1, inkX, inkY, inkZ, gA ? seamCrossBits : crossBits); }
                                    else _rcPushEdge(lo0, hi0, x0, y0, z0, x1, y1, z1, inkX, inkY, inkZ, gA ? seamCrossBits : crossBits, rgbW);
                                }
                                const lo1 = h1 < h2 ? h1 : h2, hi1 = h1 < h2 ? h2 : h1;
                                _rcPushEdge(lo1, hi1, x1, y1, z1, x2, y2, z2, inkX, inkY, inkZ, railBits, rgbW);
                                if (!stepQuad) {
                                    const lo2 = h2 < h3 ? h2 : h3, hi2 = h2 < h3 ? h3 : h2;
                                    if (!fullOut) { if (k + 2 === ns) _rcPushGhostInline(lo2, hi2, x2, y2, z2, x3, y3, z3, inkX, inkY, inkZ, gB ? seamCrossBits : crossBits); }
                                    else _rcPushEdge(lo2, hi2, x2, y2, z2, x3, y3, z3, inkX, inkY, inkZ, gB ? seamCrossBits : crossBits, rgbW);
                                }
                                const lo3 = h3 < h0 ? h3 : h0, hi3 = h3 < h0 ? h0 : h3;
                                _rcPushEdge(lo3, hi3, x3, y3, z3, x0, y0, z0, inkX, inkY, inkZ, railBits, rgbW);
                            } else {
                                _rcPushDegenerateQuadEdges(
                                    h0, h1, h2, h3, x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3,
                                    inkX, inkY, inkZ, stepQuad, fullOut, gA, gB, p, k, si,
                                    railBits, crossBits, seamCrossBits, rgbW, ownLo, ownHi
                                );
                            }
                        }
                    }
                    foIdx++;
                }
            }
        }
        return doHash ? (kh >>> 0) : 0;
    }

    function _rcResolveGhosts(col, richMode) {
        const ghN = _rc_ghN, mask2 = _rc_emMask;
        const emKV = _rc_emKV;
        const gHead = _rc_gHead, eHi = _rc_eHi, eNext = _rc_eNext;
        const eF = _rc_eF, eIn = _rc_eIn;
        const pI = col.pI, stW = _rcW, stN = _rcN;
        const ghLo = _rc_ghLo, ghHi = _rc_ghHi, ghFi = _rc_ghFi, ghMeta = _rc_ghMeta;
        for (let gi = 0; gi < ghN; gi++) {
            const lo = ghLo[gi];
            const loI32 = lo | 0;
            let slot = (Math.imul(lo, 2654435761) << 1) & mask2;
            let g = emKV[slot + 1];
            while (g >= 0 && emKV[slot] !== loI32) {
                slot = (slot + 2) & mask2;
                g = emKV[slot + 1];
            }
            if (g < 0) continue;
            const other = ghHi[gi];
            let e = -1;
            for (let x = gHead[g]; x >= 0; x = eNext[x]) {
                if (eHi[x] === other) { e = x; break; }
            }
            if (e < 0) continue;
            const p = ghFi[gi], meta = ghMeta[gi];
            const k = meta >> 4, si = (meta >> 2) & 3, i2 = meta & 3;
            const ib = p * 8;
            const st0 = pI[ib], palInk = pI[ib + 4], seamAbs = pI[ib + 5], a0 = pI[ib + 6];
            const sA = st0 + k;
            const gA = (seamAbs >= 0 && (a0 + k === seamAbs || a0 + k === seamAbs + 1)) ? 1 : 0;
            const gB = (seamAbs >= 0 && (a0 + k + 1 === seamAbs || a0 + k + 1 === seamAbs + 1)) ? 1 : 0;
            const isSide = si >= 2, top = (si === 0 || si === 2) ? 1 : 0;
            const sgn = isSide ? (si === 2 ? -1 : 1) : 0;
            const stUse = (gA && gB && k > 0) ? st0 : sA;
            const b3 = stUse * 3;
            const inkX = isSide ? stW[b3] * sgn : (top ? stN[b3] : -stN[b3]);
            const inkY = isSide ? stW[b3 + 1] * sgn : (top ? stN[b3 + 1] : -stN[b3 + 1]);
            const inkZ = isSide ? stW[b3 + 2] * sgn : (top ? stN[b3 + 2] : -stN[b3 + 2]);
            const eb = e * _RC_E_I, ef = e * _RC_E_F;
            let bits = eIn[eb + 4];
            if ((i2 === 0 && gA) || (i2 === 2 && gB)) bits |= _RC_EB_SEAM;
            if (richMode) bits |= _RC_EB_CROSS; else bits |= _RC_EB_ALONG;
            if (eIn[eb + 3] < 0 && palInk >= 0) eIn[eb + 3] = palInk;
            eIn[eb + 1]++;
            const nc = eIn[eb + 2];
            if (nc === 0) {
                eF[ef + 6] = inkX; eF[ef + 7] = inkY; eF[ef + 8] = inkZ;
                bits |= _RC_EB_N0;
                eIn[eb + 2] = 1;
            } else if (nc === 1) {
                eF[ef + 9] = inkX; eF[ef + 10] = inkY; eF[ef + 11] = inkZ;
                bits |= _RC_EB_N1;
                eIn[eb + 2] = 2;
            }
            eIn[eb + 4] = bits;
        }
    }

    function _rcEmitEdges(col, P0, wantOutline, richMode, nFaces, nRibs) {
        if (!wantOutline) {
            _DBG.edgeStats = { edges: 0, faces: nFaces, skipped: true };
            return { edges: null, edgeCount: 0 };
        }
        if (_rc_ghN > 0) _rcResolveGhosts(col, richMode);
        const eF = _rc_eF, eCol = _rc_eCol, eIn = _rc_eIn;

        const edgeTotal = _rc_eN, gN = _rc_gN;
        const creaseDeg = P0.creaseDeg, creaseCos = Math.cos(creaseDeg * Math.PI / 180);
        const richDeg = RICH_CREASE_DEG, richCos = RICH_CREASE_COS;
        host.setEdgeRichPreset(!!P0.rich);
        const ed = new Uint32Array(edgeTotal * ED_FLOATS);
        const edBuf = ed.buffer;
        const ef32 = new Float32Array(edBuf);
        const ei32 = new Int32Array(edBuf);
        const ei16 = new Int16Array(edBuf), eu8 = new Uint8Array(edBuf);
        const isLE = _IS_LE;
        let ei = 0, nBoundary = 0, nCrease = 0, nNonManifold = 0, nGhostOnly = 0;
        const edgeFlipFirst = !!(typeof window !== 'undefined' && _DBG.edgeFlipFirst);
        const gHead = _rc_gHead, eNext = _rc_eNext;
        for (let g = 0; g < gN; g++) for (let e = gHead[g]; e >= 0; e = eNext[e]) {
            const eb = e * _RC_E_I, ef = e * _RC_E_F, bits = eIn[eb + 4];
            if (!eIn[eb] || (bits & _RC_EB_NOINK) || (bits & _RC_EB_SEAM)) { nGhostOnly++; continue; }
            if (eIn[eb + 1] > 2) { nNonManifold++; continue; }
            const hasN0 = bits & _RC_EB_N0;
            const hasN1 = bits & _RC_EB_N1;
            const a0x = hasN0 ? eF[ef + 6] : 0;
            const a0y = hasN0 ? eF[ef + 7] : 0;
            const a0z = hasN0 ? eF[ef + 8] : 1;
            const b0x = hasN1 ? eF[ef + 9] : a0x;
            const b0y = hasN1 ? eF[ef + 10] : a0y;
            const b0z = hasN1 ? eF[ef + 11] : a0z;
            let always = 0;
            if (eIn[eb + 2] < 2) { always = 2; nBoundary++; }
            if (edgeFlipFirst && ei === 0) always = always === 2 ? 5 : 2;
            else if (hasN1) {
                const d2 = Math.abs(a0x * b0x + a0y * b0y + a0z * b0z);
                const cCos = (bits & _RC_EB_FULL) ? richCos : creaseCos;
                const cDeg = (bits & _RC_EB_FULL) ? richDeg : creaseDeg;
                if (cDeg < 180 && d2 < cCos) { always = 2; nCrease++; }
            }
            const ew = ei * EDGE_WORDS;
            ef32[ew] = eF[ef]; ef32[ew + 1] = eF[ef + 1]; ef32[ew + 2] = eF[ef + 2];
            ef32[ew + 3] = eF[ef + 3]; ef32[ew + 4] = eF[ef + 4]; ef32[ew + 5] = eF[ef + 5];
            let qa0x = 0, qa0y = 0, qa0z = 32767;
            if (hasN0) {
                qa0x = Math.round(a0x * 32767); if (qa0x > 32767) qa0x = 32767; else if (qa0x < -32767) qa0x = -32767;
                qa0y = Math.round(a0y * 32767); if (qa0y > 32767) qa0y = 32767; else if (qa0y < -32767) qa0y = -32767;
                qa0z = Math.round(a0z * 32767); if (qa0z > 32767) qa0z = 32767; else if (qa0z < -32767) qa0z = -32767;
            }
            let qb0x, qb0y, qb0z;
            if (hasN1) {
                qb0x = Math.round(b0x * 32767); if (qb0x > 32767) qb0x = 32767; else if (qb0x < -32767) qb0x = -32767;
                qb0y = Math.round(b0y * 32767); if (qb0y > 32767) qb0y = 32767; else if (qb0y < -32767) qb0y = -32767;
                qb0z = Math.round(b0z * 32767); if (qb0z > 32767) qb0z = 32767; else if (qb0z < -32767) qb0z = -32767;
            } else {
                qb0x = qa0x; qb0y = qa0y; qb0z = qa0z;
            }
            const flagByte = ((always + 1) & 7) | ((bits & _RC_EB_OUTER) ? 16 : 0);
            if (isLE) {
                ei32[ew + 6] = (qa0x & 0xFFFF) | (qa0y << 16);
                ei32[ew + 7] = qa0z & 0xFFFF;
                ei32[ew + 8] = (qb0x & 0xFFFF) | (qb0y << 16);
                ei32[ew + 9] = qb0z & 0xFFFF;
                ed[ew + 12] = ((bits & _RC_EB_COL) ? eCol[e] : 0) | (flagByte << 24);
            } else {
                const eh = ei * EDGE_I16S, ebu = ei * EDGE_BYTES;
                ei16[eh + 12] = qa0x; ei16[eh + 13] = qa0y; ei16[eh + 14] = qa0z;
                ei16[eh + 16] = qb0x; ei16[eh + 17] = qb0y; ei16[eh + 18] = qb0z;
                const cW = (bits & _RC_EB_COL) ? eCol[e] : 0;
                eu8[ebu + 48] = cW & 255; eu8[ebu + 49] = (cW >> 8) & 255; eu8[ebu + 50] = (cW >> 16) & 255;
                eu8[ebu + 51] = flagByte;
            }
            ef32[ew + 10] = eIn[eb + _RC_E_RES];
            ef32[ew + 11] = eIn[eb + 3];
            ei++;
        }
        const edUp = ed.subarray(0, ei * ED_FLOATS);
        _DBG.edgeStats = { edges: ei, boundary: nBoundary, crease: nCrease, faces: nFaces,
            interiorDropped: 0, nonManifoldDropped: nNonManifold, ghostOnly: nGhostOnly,
            tableEdges: edgeTotal, groups: gN, caps: 0, ribs: nRibs };
        if (!_rc_retain) {
            _rc_gHead = null; _rc_gTail = null; _rc_emKV = null;
            _rc_eF = null; _rc_eCol = null; _rc_eIn = null; _rc_eHi = null; _rc_eNext = null;
            _rc_ghLo = null; _rc_ghHi = null; _rc_ghFi = null; _rc_ghMeta = null;
        }
        return { edges: edUp, edgeCount: ei };
    }

    // Fast direct mesh builder for ribbon pieces captured into _gpuRibCap without intermediate JS face/corner objects.
    function buildRibbonMeshFromCollector(col, scale, prm, computeKeepHdr) {
        const P0 = prm || host.getDefaultParams();
        if (P0.ortho !== undefined) setOrtho(P0.ortho);
        const nFaces = col.faceCount;
        const MP = (_DBG.mrPhase = { t0: performance.now(), faces: nFaces });
        const mark = (k) => { MP[k] = +(performance.now() - MP.t0).toFixed(1); };
        if (!nFaces) {
            const wantEdgesEmpty = !!P0.ink;
            _DBG.edgeStats = { edges: 0, faces: 0, skipped: !wantEdgesEmpty };
            mark('end');
            return { count: 0, rad: 0, scale, centroids: EMPTY_FILL, fill: EMPTY_FILL, edges: null, edgeSrc: null, edgeCount: 0, hasContacts: false, bytes: 0, _ribHash: 0 };
        }
        const VR = currentRot();
        const inv = matT(VR);
        const vr00 = VR[0][0], vr01 = VR[0][1], vr02 = VR[0][2];
        const vr10 = VR[1][0], vr11 = VR[1][1], vr12 = VR[1][2];
        const vr20 = VR[2][0], vr21 = VR[2][1], vr22 = VR[2][2];
        const i00 = inv[0][0], i01 = inv[0][1], i02 = inv[0][2];
        const i10 = inv[1][0], i11 = inv[1][1], i12 = inv[1][2];
        const i20 = inv[2][0], i21 = inv[2][1], i22 = inv[2][2];
        const dMx = host.getCurrentCapCentre()[0] - host.getCurrentModelCenter()[0];
        const dMy = host.getCurrentCapCentre()[1] - host.getCurrentModelCenter()[1];
        const dMz = host.getCurrentCapCentre()[2] - host.getCurrentModelCenter()[2];
        const fl0 = focalLength();
        const persp0 = isPersp();
        const wantOutline = !!P0.ink;
        const hashQ = _DBG.edgeQuantum || 1000;
        const retainScratch = nFaces <= 65536;

        mark('unprojectFrames');
        const rad = _rcUnprojectStations(col, i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz, wantOutline, hashQ);
        mark('rails');
        mark('pieceFrames');
        mark('normals');

        const data = new Uint32Array(nFaces * FILL_WORDS);
        const fillBuf = data.buffer;
        const df32 = new Float32Array(fillBuf);
        const di32 = new Int32Array(fillBuf);
        const di16 = new Int16Array(fillBuf);
        const du8 = new Uint8Array(fillBuf);
        const cen = new Float32Array(nFaces * 3);

        const richMode = !!P0.rich;
        const nCaps = col.capCount;
        const nRibs = nFaces - nCaps;
        if (wantOutline && nCaps > 0) {
            _rcPrecomputeCaps(col, vr00, vr01, vr02, vr10, vr11, vr12, vr20, vr21, vr22, persp0, fl0, retainScratch);
        }
        _rcPrepEdgeState(wantOutline, nFaces, nRibs, retainScratch);
        const ribHash = _rcFillAndCollectEdges(col, vr00, vr01, vr02, vr10, vr11, vr12, vr20, vr21, vr22, persp0, fl0, wantOutline, richMode, nFaces, data, df32, di32, di16, du8, cen, computeKeepHdr);
        mark('facesAndEmit');
        mark('weld');
        mark('table');

        const { edges: edUp, edgeCount: partEdges } = _rcEmitEdges(col, P0, wantOutline, richMode, nFaces, nRibs);
        mark('edges');
        mark('buffers');
        mark('end');
        const partBytes = data.byteLength + (edUp ? edUp.byteLength : 0);
        return { count: nFaces, rad, scale, centroids: cen, fill: data, edges: edUp, edgeSrc: null,
            edgeCount: partEdges, hasContacts: false, bytes: partBytes, _ribHash: ribHash };
    }

    function _mergeMeshParts(a, b) {
        if (!a || !a.count) return b;
        if (!b || !b.count) return a;
        const count = a.count + b.count;
        const fill = new Uint32Array(a.fill.length + b.fill.length);
        fill.set(a.fill, 0);
        fill.set(b.fill, a.fill.length);
        const centroids = new Float32Array(a.centroids.length + b.centroids.length);
        centroids.set(a.centroids, 0);
        centroids.set(b.centroids, a.centroids.length);
        const edgeCount = a.edgeCount + b.edgeCount;
        let edges = null;
        if (edgeCount > 0) {
            edges = new Uint32Array(edgeCount * ED_FLOATS);
            let eoff = 0;
            if (a.edges && a.edges.length) { edges.set(a.edges, 0); eoff = a.edges.length; }
            if (b.edges && b.edges.length) edges.set(b.edges, eoff);
        }
        return {
            count,
            rad: Math.max(a.rad, b.rad),
            scale: a.scale,
            centroids,
            fill,
            edges,
            edgeSrc: null,
            edgeCount,
            hasContacts: !!(a.hasContacts || b.hasContacts),
            bytes: fill.byteLength + (edges ? edges.byteLength : 0),
            _ribHash: 0,
        };
    }

    return {
        _gpuRibCap, _ribbonHashFromM, _ribHashFromCollector,
        buildRibbonMeshFromCollector, _mergeMeshParts, _bmPow2,
    };
};
}());
