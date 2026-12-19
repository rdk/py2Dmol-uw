// ============================================================================
// src/cartoon/paintgl_mesh.js
// ---------------------------
// CPU cartoon mesh and edge builder (scratch arrays, unprojection, welding,
// crease/boundary/ghost edges, packed row emission, and ribbon hashing).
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

window.py2dmolPaintGLMesh = function createMeshBuilder(host) {
    const {
        EMPTY_FILL, ED_FLOATS, ED_SRC, LIT_L, LIT_LM,
        MESH_KEEP_MAX_BYTES, RICH_CREASE_COS, RICH_CREASE_DEG,
        dotv, len3, matT, negOf, stickFaceNormalInto, unproject, viewVecAt,
        apply, applyInto, isPersp, focalLength, setOrtho, currentRot,
    } = host;

    let _bmM = new Float64Array(0);
    let _bmHasM = new Uint8Array(0);
    let _bmH = new Uint32Array(0);
    let _bmHasH = new Uint8Array(0);
    let _bmNLen = new Float64Array(0);
    let _bmGHead = new Int32Array(0);
    let _bmGTail = new Int32Array(0);
    let _bmEF = new Float32Array(0);
    let _bmECol = new Uint32Array(0);
    let _bmEIn = new Int32Array(0);
    let _bmEHi = new Uint32Array(0);
    let _bmENext = new Int32Array(0);
    let _bmEmKey = new Uint32Array(0);
    let _bmEmVal = new Int32Array(0);
    let _bmFsKeyA = new Uint32Array(0);
    let _bmFsKeyB = new Uint32Array(0);
    let _bmFsVal = new Int32Array(0);
    let _bmGhLo = new Uint32Array(0);
    let _bmGhHi = new Uint32Array(0);
    let _bmGhFi = new Uint32Array(0);
    let _bmWeldCands = new Int32Array(0);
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
        if (_rc_retain && _rc_gCap <= 262144) { _bmGHead = h2; _bmGTail = t2; }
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
        if (_rc_retain && _rc_eCap <= 262144) { _bmEF = f2; _bmECol = c2; _bmEIn = i2; _bmEHi = h2; _bmENext = n2; }
    }
    function _rcGhGrow(need) {
        const n = _rc_ghN;
        const nc = Math.max(_rc_ghCap * 2, n + (need || 64));
        _rc_ghCap = nc;
        const l2 = new Uint32Array(nc); l2.set(_rc_ghLo.subarray(0, n)); _rc_ghLo = l2;
        const h2 = new Uint32Array(nc); h2.set(_rc_ghHi.subarray(0, n)); _rc_ghHi = h2;
        const f2 = new Uint32Array(nc); f2.set(_rc_ghFi.subarray(0, n)); _rc_ghFi = f2;
        const m2 = new Int32Array(nc); m2.set(_rc_ghMeta.subarray(0, n)); _rc_ghMeta = m2;
        if (_rc_retain) { _bmGhLo = l2; _bmGhHi = h2; _bmGhFi = f2; _rcGhMeta = m2; }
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
            fsKeyA = _bmFsKeyA.length >= fsCap ? _bmFsKeyA : new Uint32Array(fsCap);
            fsKeyB = _bmFsKeyB.length >= fsCap ? _bmFsKeyB : new Uint32Array(fsCap);
            fsVal = _bmFsVal.length >= fsCap ? _bmFsVal : new Int32Array(fsCap);
            if (retainScratch && fsCap <= 262144) {
                if (fsKeyA !== _bmFsKeyA) _bmFsKeyA = fsKeyA;
                if (fsKeyB !== _bmFsKeyB) _bmFsKeyB = fsKeyB;
                if (fsVal !== _bmFsVal) _bmFsVal = fsVal;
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
        const gHead = _bmGHead.length >= gCap ? _bmGHead : new Int32Array(gCap);
        const gTail = _bmGTail.length >= gCap ? _bmGTail : new Int32Array(gCap);
        if (gHead.length > gCap && gTail.length > gCap) gCap = Math.min(gHead.length, gTail.length);
        if (retainScratch) {
            if (gHead !== _bmGHead) _bmGHead = gHead;
            if (gTail !== _bmGTail) _bmGTail = gTail;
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
        const eF = _bmEF.length >= needEF ? _bmEF : new Float32Array(needEF);
        const eCol = _bmECol.length >= eCap ? _bmECol : new Uint32Array(eCap);
        const eIn = _bmEIn.length >= needEI ? _bmEIn : new Int32Array(needEI);
        const eHi = _bmEHi.length >= eCap ? _bmEHi : new Uint32Array(eCap);
        const eNext = _bmENext.length >= eCap ? _bmENext : new Int32Array(eCap);
        const minSharedE = Math.min(Math.floor(eF.length / _RC_E_F), eCol.length, Math.floor(eIn.length / _RC_E_I), eHi.length, eNext.length);
        if (minSharedE > eCap) eCap = minSharedE;
        if (retainScratch) {
            if (eF !== _bmEF) _bmEF = eF;
            if (eCol !== _bmECol) _bmECol = eCol;
            if (eIn !== _bmEIn) _bmEIn = eIn;
            if (eHi !== _bmEHi) _bmEHi = eHi;
            if (eNext !== _bmENext) _bmENext = eNext;
        }
        _rc_gCap = gCap; _rc_eCap = eCap;
        _rc_emCap = emCap; _rc_emMask = emCap2 - 2;
        _rc_gHead = gHead; _rc_gTail = gTail;
        _rc_emKV = emKV;
        _rc_eF = eF; _rc_eCol = eCol; _rc_eIn = eIn; _rc_eHi = eHi; _rc_eNext = eNext;

        if (nRibs > 0) {
            const ghCap = 64;
            const ghLo = _bmGhLo.length >= ghCap ? _bmGhLo : new Uint32Array(ghCap);
            const ghHi = _bmGhHi.length >= ghCap ? _bmGhHi : new Uint32Array(ghCap);
            const ghFi = _bmGhFi.length >= ghCap ? _bmGhFi : new Uint32Array(ghCap);
            const ghMeta = _rcGhMeta.length >= ghCap ? _rcGhMeta : new Int32Array(ghCap);
            if (retainScratch) {
                if (ghLo !== _bmGhLo) _bmGhLo = ghLo;
                if (ghHi !== _bmGhHi) _bmGhHi = ghHi;
                if (ghFi !== _bmGhFi) _bmGhFi = ghFi;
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

    // Module-level scratch state and stage helpers for buildMeshPart (avoids V8 mega-function OSR/deopts & per-call closures).
    const _BM_EMPTY_ARR = [];
    const _bmRN = [0, 0, 0];
    const _bmTS = [0, 0, 0];
    const _bmTV = [0, 0, 0];
    const _bmM0 = [0, 0, 0];
    const _bmVS = [0, 0, 0];
    const _bmTX = [1, 0, 0];
    const _bmOwnLo = new Uint32Array(4);
    const _bmOwnHi = new Uint32Array(4);
    const _bmEA = [0, 0, 0];
    const _bmEB = [0, 0, 0];

    const _BM_EB_TWO = 1;
    const _BM_EB_NOINK = 2;
    const _BM_EB_STICK = 4;
    const _BM_EB_FULL = 8;
    const _BM_EB_SEAM = 16;
    const _BM_EB_OUTER = 32;
    const _BM_EB_COL = 64;
    const _BM_EB_N0 = 128;
    const _BM_EB_N1 = 256;
    const _BM_EB_CROSS = 512;
    const _BM_EB_ALONG = 1024;
    const _BM_AB_GHOST = 2048;
    const _BM_AB_SC = 4096;

    const _BM_E_F = 12;
    let _bm_E_I = 6;
    let _bm_E_RES = 5;
    let _bm_gCap = 0;
    let _bm_gN = 0;
    let _bm_gHead = null;
    let _bm_gTail = null;
    let _bm_emCap = 0;
    let _bm_emMask = 0;
    let _bm_emKey = null;
    let _bm_emVal = null;
    let _bm_eCap = 0;
    let _bm_eN = 0;
    let _bm_eF = null;
    let _bm_eCol = null;
    let _bm_eIn = null;
    let _bm_eHi = null;
    let _bm_eNext = null;
    let _bm_eSc = null;
    let _bm_eOther = null;
    let _bm_retain = true;

    function _bmEmGrow() {
        const oldK = _bm_emKey; const oldV = _bm_emVal; const oldCap = _bm_emCap;
        const emCap = oldCap * 2;
        const emMask = emCap - 1;
        const nk = _bmEmKey.length >= emCap ? _bmEmKey : new Uint32Array(emCap);
        const nv = _bmEmVal.length >= emCap ? _bmEmVal : new Int32Array(emCap);
        if (_bm_retain && emCap <= 262144) { _bmEmKey = nk; _bmEmVal = nv; }
        nv.fill(-1, 0, emCap);
        for (let i = 0; i < oldCap; i++) {
            const v = oldV[i];
            if (v < 0) continue;
            const k = oldK[i];
            let s = (Math.imul(k, 2654435761) >>> 0) & emMask;
            while (nv[s] >= 0) s = (s + 1) & emMask;
            nk[s] = k; nv[s] = v;
        }
        _bm_emCap = emCap;
        _bm_emMask = emMask;
        _bm_emKey = nk;
        _bm_emVal = nv;
    }

    function _bmGGrow() {
        if (typeof window !== 'undefined') _DBG.gGrow = (_DBG.gGrow || 0) + 1;
        const oldN = _bm_gN > 0 ? _bm_gN - 1 : 0;
        let gCap = _bm_gCap;
        while (gCap < _bm_gN) gCap *= 2;
        _bm_gCap = gCap;
        if (_bm_gHead.length >= gCap && _bm_gTail.length >= gCap) return;
        const h2 = new Int32Array(gCap); h2.set(_bm_gHead.subarray(0, oldN)); _bm_gHead = h2;
        const t2 = new Int32Array(gCap); t2.set(_bm_gTail.subarray(0, oldN)); _bm_gTail = t2;
        if (_bm_retain && gCap <= 262144) { _bmGHead = h2; _bmGTail = t2; }
    }

    function _bmEGrow() {
        if (typeof window !== 'undefined') _DBG.eGrow = (_DBG.eGrow || 0) + 1;
        const oldN = _bm_eN > 0 ? _bm_eN - 1 : 0;
        let eCap = _bm_eCap;
        while (eCap < _bm_eN) eCap *= 2;
        _bm_eCap = eCap;
        const f2 = new Float32Array(eCap * _BM_E_F); f2.set(_bm_eF.subarray(0, oldN * _BM_E_F)); _bm_eF = f2;
        const c2 = new Uint32Array(eCap); c2.set(_bm_eCol.subarray(0, oldN)); _bm_eCol = c2;
        const i2 = new Int32Array(eCap * _bm_E_I); i2.set(_bm_eIn.subarray(0, oldN * _bm_E_I)); _bm_eIn = i2;
        const h2 = new Uint32Array(eCap); h2.set(_bm_eHi.subarray(0, oldN)); _bm_eHi = h2;
        const n2 = new Int32Array(eCap); n2.set(_bm_eNext.subarray(0, oldN)); _bm_eNext = n2;
        if (_bm_retain && eCap <= 262144) {
            _bmEF = f2; _bmECol = c2; _bmEIn = i2; _bmEHi = h2; _bmENext = n2;
        }
    }

    function _bmHashAt(M, o, hashQ) {
        return (
            Math.imul(Math.round(M[o] * hashQ) | 0, 73856093)
            ^ Math.imul(Math.round(M[o + 1] * hashQ) | 0, 19349663)
            ^ Math.imul(Math.round(M[o + 2] * hashQ) | 0, 83492791)
        ) >>> 0;
    }

    function _bmUnprojQuadScaleInto(M, hasM, fi, q, scale, invScale, persp0, fl0, w2, h2,
        i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz) {
        const b = fi * 12;
        const sfl0 = scale * fl0;
        for (let k = 0; k < 4; k++) {
            const p = q[k];
            const z = p[2];
            const invK = persp0 ? Math.max(0.1, fl0 - z) / sfl0 : invScale;
            const x = (p[0] - w2) * invK;
            const y = (h2 - p[1]) * invK;
            const o = b + k * 3;
            M[o] = i00 * x + i01 * y + i02 * z + dMx;
            M[o + 1] = i10 * x + i11 * y + i12 * z + dMy;
            M[o + 2] = i20 * x + i21 * y + i22 * z + dMz;
        }
        hasM[fi] = 1;
    }

    function _bmExtractContacts(lines, scale, invScale, persp0, fl0, w2, h2,
        i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz) {
        let lineRad2 = 0;
        const contactEdges = [];
        const sfl0 = scale * fl0;
        for (let li = 0; li < lines.length; li++) {
            const ln = lines[li];
            const zb = ln.zBias || 0;
            const pts = ln.pts;
            const mp = new Array(pts.length);
            const isPlugin = !!ln.plugin;
            for (let pi = 0; pi < pts.length; pi++) {
                const q2 = pts[pi];
                const z = q2[2] - zb;
                const invK = persp0 ? Math.max(0.1, fl0 - z) / sfl0 : invScale;
                const x = (q2[0] - w2) * invK;
                const y = (h2 - q2[1]) * invK;
                const px = i00 * x + i01 * y + i02 * z + dMx;
                const py = i10 * x + i11 * y + i12 * z + dMy;
                const pz = i20 * x + i21 * y + i22 * z + dMz;
                if (isPlugin) {
                    const d2 = px * px + py * py + pz * pz;
                    if (d2 > lineRad2) lineRad2 = d2;
                }
                mp[pi] = [px, py, pz];
            }
            const wA = ln.wA !== undefined ? ln.wA : (ln.w / Math.max(1e-6, scale));
            const cArr = [ln.c.r, ln.c.g, ln.c.b];
            const noInk = !!ln.noInk;
            for (let i2 = 0; i2 + 1 < mp.length; i2++) {
                contactEdges.push({ p0: mp[i2], p1: mp[i2 + 1], c: cArr, wA, noInk });
            }
        }
        return { contactEdges, lineRad2 };
    }

    function _bmUnNorm(v, sgn, i00, i01, i02, i10, i11, i12, i20, i21, i22) {
        const vx = v[0], vy = v[1], vz = v[2];
        const x = i00 * vx + i01 * vy + i02 * vz;
        const y = i10 * vx + i11 * vy + i12 * vz;
        const z = i20 * vx + i21 * vy + i22 * vz;
        const k = sgn / (Math.sqrt(x * x + y * y + z * z) || 1);
        return [x * k, y * k, z * k];
    }

    function _bmWSigned(fr, sgn) {
        if (!fr || !fr.w) return null;
        if (sgn < 0) return fr.wNeg || (fr.wNeg = [-fr.w[0], -fr.w[1], -fr.w[2]]);
        return fr.w;
    }

    function _bmCollectPieceFrames(faces, M, hasM, scale, invScale, persp0, fl0, w2, h2,
        i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz, SM, mark) {
        mark('unprojectFrames');
        const pieceFrame = new Map();
        if (SM) {
            mark('rails');
            return pieceFrame;
        }
        const pieceRails = new Map();
        for (let fi = 0; fi < faces.length; fi++) {
            const f = faces[fi];
            if (f.pieceId === undefined || f.surf !== 0) continue;
            _bmUnprojQuadScaleInto(M, hasM, fi, f.q, scale, invScale, persp0, fl0, w2, h2,
                i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz);
            let e = pieceRails.get(f.pieceId);
            if (!e) { e = { L: null, R: null, oB: f.oB, kAvg: f.kAvg, frames: null }; pieceRails.set(f.pieceId, e); }
            const st = f.st;
            if (f.ubA && f.waA && f.tvA) {
                if (!e.frames) e.frames = [];
                const frArr = e.frames;
                if (!frArr[st]) {
                    frArr[st] = {
                        n: _bmUnNorm(f.ubA, 1, i00, i01, i02, i10, i11, i12, i20, i21, i22),
                        t: _bmUnNorm(f.tvA, 1, i00, i01, i02, i10, i11, i12, i20, i21, i22),
                        w: _bmUnNorm(f.waA, -1, i00, i01, i02, i10, i11, i12, i20, i21, i22),
                    };
                }
                if (f.ubB && !frArr[st + 1]) {
                    frArr[st + 1] = {
                        n: _bmUnNorm(f.ubB, 1, i00, i01, i02, i10, i11, i12, i20, i21, i22),
                        t: _bmUnNorm(f.tvB, 1, i00, i01, i02, i10, i11, i12, i20, i21, i22),
                        w: _bmUnNorm(f.waB, -1, i00, i01, i02, i10, i11, i12, i20, i21, i22),
                    };
                }
            } else {
                if (!e.L) { e.L = []; e.R = []; }
                const s1 = st + 1;
                const b = fi * 12;
                const c0x = M[b], c0y = M[b + 1], c0z = M[b + 2];
                const c1x = M[b + 3], c1y = M[b + 4], c1z = M[b + 5];
                const c2x = M[b + 6], c2y = M[b + 7], c2z = M[b + 8];
                const c3x = M[b + 9], c3y = M[b + 10], c3z = M[b + 11];
                const l0 = e.L[st];
                if (l0) { l0[0] = c0x; l0[1] = c0y; l0[2] = c0z; } else e.L[st] = [c0x, c0y, c0z];
                const r0 = e.R[st];
                if (r0) { r0[0] = c1x; r0[1] = c1y; r0[2] = c1z; } else e.R[st] = [c1x, c1y, c1z];
                const l1 = e.L[s1];
                if (l1) { l1[0] = c3x; l1[1] = c3y; l1[2] = c3z; } else e.L[s1] = [c3x, c3y, c3z];
                const r1 = e.R[s1];
                if (r1) { r1[0] = c2x; r1[1] = c2y; r1[2] = c2z; } else e.R[s1] = [c2x, c2y, c2z];
            }
        }
        mark('rails');
        for (const [id, e] of pieceRails) {
            let frames = e.frames;
            if (!frames || e.L) {
                const eL = e.L || [];
                const eR = e.R || [];
                const ns2 = Math.max(eL.length, frames ? frames.length : 0);
                const cen = new Array(ns2);
                for (let k = 0; k < eL.length; k++) {
                    const lk = eL[k], rk = eR[k];
                    if (lk && rk) cen[k] = [(lk[0] + rk[0]) * 0.5, (lk[1] + rk[1]) * 0.5, (lk[2] + rk[2]) * 0.5];
                }
                const built = new Array(ns2);
                for (let k = 0; k < ns2; k++) {
                    const src = frames && frames[k];
                    if (src) { built[k] = src; continue; }
                    const lk = eL[k], rk = eR[k];
                    if (!lk || !rk) continue;
                    const prev = cen[k - 1] || cen[k];
                    const next = cen[k + 1] || cen[k];
                    let tx = next[0] - prev[0], ty = next[1] - prev[1], tz = next[2] - prev[2];
                    let tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
                    if (tl < 1e-9) { tx = 1; ty = 0; tz = 0; tl = 1; }
                    const wx = rk[0] - lk[0], wy = rk[1] - lk[1], wz = rk[2] - lk[2];
                    const nx = ty * wz - tz * wy, ny = tz * wx - tx * wz, nz = tx * wy - ty * wx;
                    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
                    const wl = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
                    built[k] = {
                        n: [nx / nl, ny / nl, nz / nl],
                        t: [tx / tl, ty / tl, tz / tl],
                        w: [wx / wl, wy / wl, wz / wl],
                    };
                }
                frames = built;
                if (!e.frames) {
                    let ref = null;
                    for (let k = 0; k < ns2; k++) if (frames[k]) { ref = frames[k].n; break; }
                    if (ref) {
                        for (let k = 0; k < ns2; k++) {
                            const fr = frames[k];
                            if (fr && dotv(fr.n, ref) < 0) fr.n = [-fr.n[0], -fr.n[1], -fr.n[2]];
                        }
                    }
                }
            }
            let wm0 = 0, wm1 = 0, wm2 = 0;
            let nm0 = 0, nm1 = 0, nm2 = 0;
            for (let k = 0; k < frames.length; k++) {
                const fr = frames[k];
                if (!fr) continue;
                const wv = fr.w; const nv = fr.n;
                wm0 += wv[0]; wm1 += wv[1]; wm2 += wv[2];
                nm0 += nv[0]; nm1 += nv[1]; nm2 += nv[2];
            }
            const wl = Math.sqrt(wm0 * wm0 + wm1 * wm1 + wm2 * wm2) || 1;
            const nl2 = Math.sqrt(nm0 * nm0 + nm1 * nm1 + nm2 * nm2) || 1;
            pieceFrame.set(id, {
                frames, oB: e.oB,
                wMean: [wm0 / wl, wm1 / wl, wm2 / wl],
                nMean: [nm0 / nl2, nm1 / nl2, nm2 / nl2],
            });
            e.L = null; e.R = null; e.frames = null;
        }
        return pieceFrame;
    }

    function _bmAssignFaceNormals(faces, M, hasM, nLenOf, pieceFrame, scale, VR, inv, invScale, persp0, fl0, w2, h2,
        i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz, SM, smOff, rowsUnused) {
        const scNormalCheckOn = typeof window !== 'undefined' && _DBG.stationNormalCheck === true;
        const scStatNormTrack = typeof window !== 'undefined';
        let prevPieceId = undefined;
        let prevPieceFrame = null;
        for (let fi = 0; fi < faces.length; fi++) {
            const f = faces[fi];
            const mb = fi * 12;
            let m = null;
            let nx = 0; let ny = 0; let nz = 0;
            let isQuad = true;
            if (!hasM[fi]) {
                if (f.q.length === 4) {
                    _bmUnprojQuadScaleInto(M, hasM, fi, f.q, scale, invScale, persp0, fl0, w2, h2,
                        i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz);
                } else {
                    isQuad = false;
                    m = f.q.map((p) => apply(inv, unproject(p, scale)));
                    for (let k = 0; k < m.length; k++) {
                        const c = m[k]; const o = mb + k * 3;
                        M[o] = c[0]; M[o + 1] = c[1]; M[o + 2] = c[2];
                    }
                    hasM[fi] = 1;
                }
            }
            const pidF = f.pieceId;
            let pf = null;
            if (pidF !== undefined) {
                if (pidF !== prevPieceId) {
                    prevPieceId = pidF;
                    prevPieceFrame = pieceFrame.get(pidF) || null;
                }
                pf = prevPieceFrame;
            }
            const frA = pf && pf.frames ? pf.frames[f.st] : null;
            const frB = pf && pf.frames ? pf.frames[f.st + 1] : null;
            const isRibFace = (f.surf === 0 || f.surf === 1);
            let nLen = 0;
            if (SM || !isQuad || !frA || !isRibFace) {
                if (isQuad) {
                    const x0 = M[mb], y0 = M[mb + 1], z0 = M[mb + 2];
                    const x1 = M[mb + 3], y1 = M[mb + 4], z1 = M[mb + 5];
                    const x2 = M[mb + 6], y2 = M[mb + 7], z2 = M[mb + 8];
                    const x3 = M[mb + 9], y3 = M[mb + 10], z3 = M[mb + 11];
                    nx = (y0 - y1) * (z0 + z1) + (y1 - y2) * (z1 + z2)
                       + (y2 - y3) * (z2 + z3) + (y3 - y0) * (z3 + z0);
                    ny = (z0 - z1) * (x0 + x1) + (z1 - z2) * (x1 + x2)
                       + (z2 - z3) * (x2 + x3) + (z3 - z0) * (x3 + x0);
                    nz = (x0 - x1) * (y0 + y1) + (x1 - x2) * (y1 + y2)
                       + (x2 - x3) * (y2 + y3) + (x3 - x0) * (y3 + y0);
                } else {
                    for (let i2 = 0; i2 < m.length; i2++) {
                        const a2 = m[i2];
                        const b2 = m[(i2 + 1) % m.length];
                        nx += (a2[1] - b2[1]) * (a2[2] + b2[2]);
                        ny += (a2[2] - b2[2]) * (a2[0] + b2[0]);
                        nz += (a2[0] - b2[0]) * (a2[1] + b2[1]);
                    }
                }
                nLen = len3(nx, ny, nz);
                nLenOf[fi] = nLen;
            }
            if (SM && f.surf !== undefined && f.surf <= 10) {
                const k4 = SM.faceStation[fi + smOff] * 16;
                const st4 = SM.stations;
                const on = [0, 0, 0];
                if (host.getStickAxisOff()[f.surf] >= 0) {
                    stickFaceNormalInto(SM, fi + smOff, f.surf, on);
                } else if (f.surf === 6) {
                    const v1x = st4[k4 + 4] - st4[k4];
                    const v1y = st4[k4 + 5] - st4[k4 + 1];
                    const v1z = st4[k4 + 6] - st4[k4 + 2];
                    const v2x = st4[k4 + 8] - st4[k4];
                    const v2y = st4[k4 + 9] - st4[k4 + 1];
                    const v2z = st4[k4 + 10] - st4[k4 + 2];
                    const snx = v1y * v2z - v1z * v2y;
                    const sny = v1z * v2x - v1x * v2z;
                    const snz = v1x * v2y - v1y * v2x;
                    const snl = Math.sqrt(snx * snx + sny * sny + snz * snz) || 1;
                    on[0] = snx / snl; on[1] = sny / snl; on[2] = snz / snl;
                } else {
                    const broad4 = f.surf < 2;
                    const sgn4 = (f.surf === 2) ? -1 : 1;
                    const top4 = f.top === undefined ? 1 : f.top;
                    const flip4 = (broad4 && top4 < 0.5) ? -1 : 1;
                    for (let a4 = 0; a4 < 3; a4 += 1) {
                        on[a4] = (broad4 ? st4[k4 + 4 + a4] : -st4[k4 + 8 + a4] * sgn4) * flip4;
                    }
                }
                f._outN = on;
                f._inkN = on;
                f._emitOK = 1;
                if (scStatNormTrack) _DBG.stationNormals = (_DBG.stationNormals || 0) + 1;
                continue;
            }
            const sideSign = f.surf === 2 ? -1 : 1;
            const isRibSide = !f.stick && (f.surf === 2 || f.surf === 3);
            const broadFace = !f.stick && isRibFace;
            const wFlat = (!rowsUnused && isRibSide && pf && pf.wMean)
                ? (sideSign < 0
                    ? (pf.wMeanNeg || (pf.wMeanNeg = [-pf.wMean[0], -pf.wMean[1], -pf.wMean[2]]))
                    : pf.wMean)
                : null;
            let nn;
            let nnOwn = false;
            let wsA = null;
            if (frA && isRibFace) {
                nn = frA.n;
            } else if (isRibSide && (wsA = _bmWSigned(frA, sideSign))) {
                nn = wsA;
            } else {
                const nl = nLen || 1;
                nn = [nx / nl, ny / nl, nz / nl];
                nnOwn = true;
                if ((f.stick || f.cap) && f.nl !== undefined) {
                    const rn = applyInto(_bmRN, VR, nn);
                    if (f.cap) {
                        _bmM0[0] = M[mb]; _bmM0[1] = M[mb + 1]; _bmM0[2] = M[mb + 2];
                        applyInto(_bmVS, VR, _bmM0);
                        const vdF = viewVecAt(_bmVS);
                        if ((dotv(rn, vdF) < 0) !== (f.nl < 0)) nn = negOf(nn, true);
                    } else {
                        const dot = (rn[0] * LIT_L[0] + rn[1] * LIT_L[1] + rn[2] * LIT_L[2]) / LIT_LM;
                        if ((dot < 0) !== (f.nl < 0)) nn = negOf(nn, true);
                    }
                } else if (f.oB !== undefined && f.oB !== 0) {
                    _bmM0[0] = M[mb]; _bmM0[1] = M[mb + 1]; _bmM0[2] = M[mb + 2];
                    applyInto(_bmVS, VR, _bmM0);
                    const zAtCapture = dotv(applyInto(_bmRN, VR, nn), viewVecAt(_bmVS));
                    if ((zAtCapture < 0) !== (f.oB < 0)) nn = negOf(nn, true);
                }
            }
            const topF = f.top === undefined ? 1 : f.top;
            if (broadFace && topF < 0.5) {
                f._outN = nnOwn
                    ? negOf(nn, true)
                    : (frA.nNeg || (frA.nNeg = [-nn[0], -nn[1], -nn[2]]));
            } else {
                f._outN = nn;
            }
            f._inkN = f._outN;
            if (scNormalCheckOn
                && host.getStationCoverMesh() && host.getStationCoverMesh().faceCount === faces.length
                && f.surf !== undefined && f.surf < 4) {
                const D = (_DBG.stationNormalDiff = _DBG.stationNormalDiff
                    || { faces: 0, worst: 0, at: null });
                const k9 = host.getStationCoverMesh().faceStation[fi] * 16;
                const s9 = host.getStationCoverMesh().stations;
                const br = f.surf < 2;
                const sg9 = (f.surf === 2) ? -1 : 1;
                const tp = f.top === undefined ? 1 : f.top;
                const fl = (br && tp < 0.5) ? -1 : 1;
                D.faces += 1;
                for (let a9 = 0; a9 < 3; a9 += 1) {
                    const v9 = (br ? s9[k9 + 4 + a9] : -s9[k9 + 8 + a9] * sg9) * fl;
                    const d9 = Math.abs(v9 - f._outN[a9]);
                    if (d9 > D.worst) {
                        D.worst = d9;
                        D.at = `face ${fi} surf ${f.surf} station ${k9 / 16}`;
                    }
                }
            }
            if (!rowsUnused) {
                let tt = null;
                if (!(frA && (broadFace || isRibSide))) {
                    let tv;
                    if (f.tan) {
                        _bmTS[0] = f.tan[0] / scale; _bmTS[1] = -f.tan[1] / scale; _bmTS[2] = f.tan[2];
                        tv = applyInto(_bmTV, inv, _bmTS);
                    } else {
                        tv = _bmTX;
                    }
                    const tl = len3(tv[0], tv[1], tv[2]) || 1;
                    tt = [tv[0] / tl, tv[1] / tl, tv[2] / tl];
                }
                const nA = isRibFace ? (frA ? frA.n : nn) : (isRibSide ? (wsA || _bmWSigned(frA, sideSign) || nn) : nn);
                const nB = isRibFace ? (frB ? frB.n : nA)
                    : (isRibSide ? (_bmWSigned(frB, sideSign) || nA) : nA);
                const nFlat = isRibFace ? ((pf && pf.nMean) || nA)
                    : (isRibSide ? (wFlat || wsA || _bmWSigned(frA, sideSign) || nn) : nn);
                const tA = (frA && (isRibFace || isRibSide)) ? frA.t : tt;
                const tB = (frB && (isRibFace || isRibSide)) ? frB.t : tA;
                f._nA = nA; f._nB = nB; f._nFlat = nFlat; f._tA = tA; f._tB = tB;
            }
            f._emitOK = 1;
        }
    }

    function _bmEmitFillRows(faces, M, rowsUnused, data) {
        if (rowsUnused) {
            for (let fi = 0; fi < faces.length; fi++) {
                const f = faces[fi];
                if (!f._emitOK) continue;
                f.q = null;
            }
            return 0;
        }
        const dbuf = data.buffer;
        const df32 = new Float32Array(dbuf);
        const di32 = new Int32Array(dbuf);
        const di16 = new Int16Array(dbuf);
        const du8 = new Uint8Array(dbuf);
        let foIdx = 0;
        for (let fi = 0; fi < faces.length; fi++) {
            const f = faces[fi];
            if (!f._emitOK) continue;
            const mb = fi * 12;
            const c = f.c;
            const nA = f._nA; const nB = f._nB;
            const tA = f._tA; const tB = f._tB;
            const fo = f._outN || nA;
            const nf = f._nFlat || nA;
            const fw = foIdx * FILL_WORDS, fh = foIdx * FILL_I16S, fb = foIdx * FILL_BYTES;
            df32[fw] = M[mb]; df32[fw + 1] = M[mb + 1]; df32[fw + 2] = M[mb + 2];
            df32[fw + 3] = M[mb + 3]; df32[fw + 4] = M[mb + 4]; df32[fw + 5] = M[mb + 5];
            df32[fw + 6] = M[mb + 6]; df32[fw + 7] = M[mb + 7]; df32[fw + 8] = M[mb + 8];
            df32[fw + 9] = M[mb + 9]; df32[fw + 10] = M[mb + 10]; df32[fw + 11] = M[mb + 11];
            di32[fw + 12] = _octPack(nA[0], nA[1], nA[2]);
            di32[fw + 13] = _octPack(nB[0], nB[1], nB[2]);
            di32[fw + 14] = _octPack(tA[0], tA[1], tA[2]);
            di32[fw + 15] = _octPack(tB[0], tB[1], tB[2]);
            di32[fw + 16] = _octPack(fo[0], fo[1], fo[2]);
            di32[fw + 17] = _octPack(nf[0], nf[1], nf[2]);
            di16[fh + 36] = _q15(f.oB);
            di16[fh + 37] = _q15(f.oLb);
            di16[fh + 38] = _q15(f.oT);
            di16[fh + 39] = _q15(f.kAvg);
            du8[fb + 80] = _u8(c.r); du8[fb + 81] = _u8(c.g); du8[fb + 82] = _u8(c.b);
            du8[fb + 83] = (f.colMode || 0) & 255;
            const fTop = f.top === undefined ? 1 : (f.top > 0.5 ? 1 : 0);
            du8[fb + 84] = fTop | (f.stick ? 2 : 0) | (f.side ? 4 : 0) | (f.cap ? 8 : 0)
                | (f.sheetA ? 16 : 0) | (f.sheetB ? 32 : 0);
            du8[fb + 85] = (f.two ? 1 : 0) + (f.unlit ? 2 : 0) + (f.plate ? 4 : 0) + (f.disc ? 8 : 0);
            du8[fb + 86] = _u8((f.iMul === undefined ? 1 : f.iMul) * 100);
            du8[fb + 87] = 0;
            df32[fw + 22] = f.res || 0;
            df32[fw + 23] = f.pal === undefined ? -1 : f.pal;
            foIdx++;
            f.q = null;
        }
        return foIdx;
    }

    function _bmWeldInterior(faces, M, hasM, nFaces, scProbeOn, wantOutline, hashQ, retainScratch, H, hasH) {
        let hasStepQuad = false;
        let nCaps = 0; let nRibs = 0;
        let nWeldCand = 0;
        const weldList = (!scProbeOn && wantOutline)
            ? (_bmWeldCands.length >= nFaces ? _bmWeldCands : (_bmWeldCands = new Int32Array(nFaces)))
            : null;
        for (let fi = 0; fi < faces.length; fi++) {
            const f = faces[fi];
            if (f.surf !== undefined) {
                if (f.surf >= 4) nCaps += 1; else nRibs += 1;
            }
            if (f.gA && f.gB) hasStepQuad = true;
            if (f.cap || f.stick || f.plate || f.surf === undefined) {
                if (weldList) weldList[nWeldCand] = fi;
                nWeldCand += 1;
            }
        }
        if (hasStepQuad) {
            const normDonor = new Map();
            for (let fi = 0; fi < faces.length; fi++) {
                const f = faces[fi];
                if (!(f.gA && f.gB) && f.pieceId !== undefined && f.surf !== undefined && f._inkN) {
                    const k2 = f.pieceId * 16 + f.surf;
                    if (!normDonor.has(k2)) normDonor.set(k2, f._inkN);
                }
            }
            for (let fi = 0; fi < faces.length; fi++) {
                const f = faces[fi];
                if (!(f.gA && f.gB)) continue;
                const d = normDonor.get(f.pieceId * 16 + f.surf);
                if (d) f._inkN = d;
            }
        }
        let nInterior = 0;
        if (wantOutline && (scProbeOn || nWeldCand > 0)) {
            const fsCap = _bmPow2(scProbeOn ? nFaces * 2 : nWeldCand * 2, scProbeOn ? 1024 : 64);
            const fsMask = fsCap - 1;
            const fsKeyA = _bmFsKeyA.length >= fsCap ? _bmFsKeyA : new Uint32Array(fsCap);
            const fsKeyB = _bmFsKeyB.length >= fsCap ? _bmFsKeyB : new Uint32Array(fsCap);
            const fsVal = _bmFsVal.length >= fsCap ? _bmFsVal : new Int32Array(fsCap);
            if (retainScratch && fsCap <= 262144) {
                if (fsKeyA !== _bmFsKeyA) _bmFsKeyA = fsKeyA;
                if (fsKeyB !== _bmFsKeyB) _bmFsKeyB = fsKeyB;
                if (fsVal !== _bmFsVal) _bmFsVal = fsVal;
            }
            fsVal.fill(-1, 0, fsCap);
            const loopLim = scProbeOn ? faces.length : nWeldCand;
            for (let wi = 0; wi < loopLim; wi++) {
                const fi = scProbeOn ? wi : weldList[wi];
                const f = faces[fi];
                if (!hasM[fi]) continue;
                if (f.sheetA && f.sheetB) continue;
                const base = fi * 12;
                const c0 = (Math.imul(Math.round(M[base] * hashQ) | 0, 73856093) ^ Math.imul(Math.round(M[base + 1] * hashQ) | 0, 19349663) ^ Math.imul(Math.round(M[base + 2] * hashQ) | 0, 83492791)) >>> 0;
                const c1 = (Math.imul(Math.round(M[base + 3] * hashQ) | 0, 73856093) ^ Math.imul(Math.round(M[base + 4] * hashQ) | 0, 19349663) ^ Math.imul(Math.round(M[base + 5] * hashQ) | 0, 83492791)) >>> 0;
                const c2 = (Math.imul(Math.round(M[base + 6] * hashQ) | 0, 73856093) ^ Math.imul(Math.round(M[base + 7] * hashQ) | 0, 19349663) ^ Math.imul(Math.round(M[base + 8] * hashQ) | 0, 83492791)) >>> 0;
                const c3 = (Math.imul(Math.round(M[base + 9] * hashQ) | 0, 73856093) ^ Math.imul(Math.round(M[base + 10] * hashQ) | 0, 19349663) ^ Math.imul(Math.round(M[base + 11] * hashQ) | 0, 83492791)) >>> 0;
                if (H) {
                    const hb = fi * 4;
                    H[hb] = c0; H[hb + 1] = c1; H[hb + 2] = c2; H[hb + 3] = c3;
                    hasH[fi] = 1;
                }
                const a = (c0 + c1 + c2 + c3) >>> 0;
                const b = (1 ^ c0 ^ c1 ^ c2 ^ c3) >>> 0;
                if (scProbeOn) f._fkey = a * 4294967296 + b;
                let idx = ((Math.imul(a, 2654435761) ^ b) >>> 0) & fsMask;
                let prev = fsVal[idx];
                while (prev >= 0 && (fsKeyA[idx] !== a || fsKeyB[idx] !== b)) {
                    idx = (idx + 1) & fsMask;
                    prev = fsVal[idx];
                }
                if (prev < 0) {
                    fsKeyA[idx] = a; fsKeyB[idx] = b; fsVal[idx] = fi;
                    continue;
                }
                const p = faces[prev];
                if (!p._interior) { p._interior = 1; nInterior++; }
                if (!f._interior) { f._interior = 1; nInterior++; }
            }
        }
        if (typeof window !== 'undefined' && _DBG.scProbe) {
            const kinds = new Map();
            for (const f of faces) {
                if (f._fkey === undefined || !f._fkey) continue;
                let e = kinds.get(f._fkey);
                if (!e) kinds.set(f._fkey, e = { a: 0, b: 0 });
                if (f.sc) e.a++; else e.b++;
            }
            let welds = 0; let mixed = 0;
            for (const e of kinds.values()) {
                if (e.a + e.b < 2) continue;
                welds++;
                if (e.a && e.b) mixed++;
            }
            const P = _DBG.scProbe;
            P.welds = (P.welds || 0) + welds;
            P.mixedWelds = (P.mixedWelds || 0) + mixed;
            P.scFaces = (P.scFaces || 0) + faces.filter((f) => f.sc).length;
            P.stickFaces = (P.stickFaces || 0) + faces.filter((f) => f.stick).length;
            P.faces = (P.faces || 0) + faces.length;
        }
        return { nInterior, nCaps, nRibs };
    }

    function _bmPrepEdgeState(nFaces, edgeFactor, retainScratch, scProbeOn) {
        let gCap = Math.max(1024, (nFaces * edgeFactor) | 0);
        _bm_retain = retainScratch;
        _bm_E_I = host.getStationDraw() ? 10 : 6;
        _bm_E_RES = host.getStationDraw() ? 9 : 5;
        let gHead = _bmGHead.length >= gCap ? _bmGHead : new Int32Array(gCap);
        let gTail = _bmGTail.length >= gCap ? _bmGTail : new Int32Array(gCap);
        if (gHead.length > gCap && gTail.length > gCap) {
            gCap = Math.min(gHead.length, gTail.length);
        }
        if (retainScratch) {
            if (gHead !== _bmGHead) _bmGHead = gHead;
            if (gTail !== _bmGTail) _bmGTail = gTail;
        }
        const emCap = _bmPow2(gCap * 2);
        const emKey = _bmEmKey.length >= emCap ? _bmEmKey : new Uint32Array(emCap);
        const emVal = _bmEmVal.length >= emCap ? _bmEmVal : new Int32Array(emCap);
        if (retainScratch && emCap <= 262144) {
            if (emKey !== _bmEmKey) _bmEmKey = emKey;
            if (emVal !== _bmEmVal) _bmEmVal = emVal;
        }
        emVal.fill(-1, 0, emCap);
        let eCap = gCap;
        const needEF = eCap * _BM_E_F;
        const needEI = eCap * _bm_E_I;
        const eF = _bmEF.length >= needEF ? _bmEF : new Float32Array(needEF);
        const eCol = _bmECol.length >= eCap ? _bmECol : new Uint32Array(eCap);
        const eIn = _bmEIn.length >= needEI ? _bmEIn : new Int32Array(needEI);
        const eHi = _bmEHi.length >= eCap ? _bmEHi : new Uint32Array(eCap);
        const eNext = _bmENext.length >= eCap ? _bmENext : new Int32Array(eCap);
        const minSharedE = Math.min(
            Math.floor(eF.length / _BM_E_F),
            eCol.length,
            Math.floor(eIn.length / _bm_E_I),
            eHi.length,
            eNext.length
        );
        if (minSharedE > eCap) eCap = minSharedE;
        if (retainScratch) {
            if (eF !== _bmEF) _bmEF = eF;
            if (eCol !== _bmECol) _bmECol = eCol;
            if (eIn !== _bmEIn) _bmEIn = eIn;
            if (eHi !== _bmEHi) _bmEHi = eHi;
            if (eNext !== _bmENext) _bmENext = eNext;
        }
        _bm_gCap = gCap; _bm_gN = 0; _bm_gHead = gHead; _bm_gTail = gTail;
        _bm_emCap = emCap; _bm_emMask = emCap - 1; _bm_emKey = emKey; _bm_emVal = emVal;
        _bm_eCap = eCap; _bm_eN = 0; _bm_eF = eF; _bm_eCol = eCol; _bm_eIn = eIn; _bm_eHi = eHi; _bm_eNext = eNext;
        _bm_eSc = scProbeOn ? {} : null;
        _bm_eOther = scProbeOn ? {} : null;
    }

    function _bmPushFaceEdge(M, lo, other, oa, ob, addBits, fInkN, fRes, fPal, fCol) {
        let slot = (Math.imul(lo, 2654435761) >>> 0) & _bm_emMask;
        let g = _bm_emVal[slot];
        while (g >= 0 && _bm_emKey[slot] !== lo) {
            slot = (slot + 1) & _bm_emMask;
            g = _bm_emVal[slot];
        }
        if (g < 0) {
            g = _bm_gN++;
            if (_bm_gN > _bm_gCap) _bmGGrow();
            _bm_gHead[g] = -1; _bm_gTail[g] = -1;
            _bm_emKey[slot] = lo; _bm_emVal[slot] = g;
            if (_bm_gN * 2 >= _bm_emCap) _bmEmGrow();
        }
        let e = -1;
        const eHi = _bm_eHi; const eNext = _bm_eNext;
        for (let x = _bm_gHead[g]; x >= 0; x = eNext[x]) {
            if (eHi[x] === other) { e = x; break; }
        }
        if (e < 0) {
            e = _bm_eN++;
            if (_bm_eN > _bm_eCap) _bmEGrow();
            const f0 = e * _BM_E_F;
            const eF0 = _bm_eF;
            eF0[f0] = M[oa]; eF0[f0 + 1] = M[oa + 1]; eF0[f0 + 2] = M[oa + 2];
            eF0[f0 + 3] = M[ob]; eF0[f0 + 4] = M[ob + 1]; eF0[f0 + 5] = M[ob + 2];
            const i0 = e * _bm_E_I;
            const eIn0 = _bm_eIn;
            eIn0[i0] = 0; eIn0[i0 + 1] = 0; eIn0[i0 + 2] = 0;
            eIn0[i0 + 3] = -1; eIn0[i0 + 4] = 0;
            eIn0[i0 + _bm_E_RES] = fRes;
            if (host.getStationDraw()) {
                eIn0[i0 + 5] = oa; eIn0[i0 + 6] = ob;
                eIn0[i0 + 7] = -1; eIn0[i0 + 8] = -1;
            }
            _bm_eHi[e] = other; _bm_eNext[e] = -1;
            if (_bm_gTail[g] < 0) _bm_gHead[g] = e; else _bm_eNext[_bm_gTail[g]] = e;
            _bm_gTail[g] = e;
        }
        const eb = e * _bm_E_I;
        const ef = e * _BM_E_F;
        const eIn = _bm_eIn;
        const eF = _bm_eF;
        const ghost = (addBits & _BM_AB_GHOST) !== 0;
        let bits = eIn[eb + 4];
        if (!ghost) eIn[eb]++;
        bits |= (addBits & 2047);
        if (_bm_eSc) { if (addBits & _BM_AB_SC) _bm_eSc[e] = 1; else _bm_eOther[e] = 1; }
        if (eIn[eb + 3] < 0 && fPal !== undefined && fPal >= 0) eIn[eb + 3] = fPal;
        if (!(bits & _BM_EB_COL) && fCol && !ghost) {
            bits |= _BM_EB_COL;
            _bm_eCol[e] = (_u8(fCol.r) | (_u8(fCol.g) << 8) | (_u8(fCol.b) << 16)) >>> 0;
        }
        eIn[eb + 1]++;
        const nc = eIn[eb + 2];
        if (nc === 0) {
            if (fInkN) {
                eF[ef + 6] = fInkN[0]; eF[ef + 7] = fInkN[1]; eF[ef + 8] = fInkN[2];
                bits |= _BM_EB_N0;
            }
            if (host.getStationDraw()) eIn[eb + 7] = (oa / 12) | 0;
            eIn[eb + 2] = 1;
        } else if (nc === 1) {
            if (fInkN) {
                eF[ef + 9] = fInkN[0]; eF[ef + 10] = fInkN[1]; eF[ef + 11] = fInkN[2];
                bits |= _BM_EB_N1;
            }
            if (host.getStationDraw()) eIn[eb + 8] = (oa / 12) | 0;
            eIn[eb + 2] = 2;
        }
        eIn[eb + 4] = bits;
    }

    function _bmCollectActiveEdges(faces, M, hasM, H, hasH, nLenOf, nRibs, richMode, hashQ, deferGhost, retainScratch) {
        let ghLo = null; let ghHi = null; let ghFi = null;
        let ghCap = 0; let ghN = 0;
        if (deferGhost && nRibs > 0) {
            ghCap = Math.max(64, nRibs * 2);
            ghLo = _bmGhLo.length >= ghCap ? _bmGhLo : new Uint32Array(ghCap);
            ghHi = _bmGhHi.length >= ghCap ? _bmGhHi : new Uint32Array(ghCap);
            ghFi = _bmGhFi.length >= ghCap ? _bmGhFi : new Uint32Array(ghCap);
            if (retainScratch) {
                if (ghLo !== _bmGhLo) _bmGhLo = ghLo;
                if (ghHi !== _bmGhHi) _bmGhHi = ghHi;
                if (ghFi !== _bmGhFi) _bmGhFi = ghFi;
            }
        }
        const ownLo = _bmOwnLo; const ownHi = _bmOwnHi;
        for (let fi = 0; fi < faces.length; fi++) {
            const f = faces[fi];
            if (!hasM[fi] || f._interior) continue;
            const stepQuad = !!(f.gA && f.gB);
            const mBase = fi * 12;
            if ((f.surf === undefined || f.surf >= 2) && nLenOf[fi] < 1e-6) continue;
            const alongOnly = !f.stick && f.surf !== undefined && f.surf < 4 && !f.fullOutline;
            const fInkN = f._inkN; const fStick = !!f.stick;
            const fPal = f.palInk === undefined ? f.pal : f.palInk;
            const fCol = f.c || null;
            const fRes = f.res || 0;
            const baseBits = (f.noInk ? _BM_EB_NOINK : 0)
                | (fStick ? _BM_EB_STICK : 0)
                | (f.sc ? _BM_AB_SC : 0);
            const realBits = baseBits
                | (f.two ? _BM_EB_TWO : 0)
                | (f.fullOutline ? _BM_EB_FULL : 0)
                | (f.outerOnly ? _BM_EB_OUTER : 0);
            const ribCross = !fStick && richMode && f.surf !== undefined && f.surf < 4;
            let h0, h1, h2, h3;
            if (hasH && hasH[fi]) {
                const hb = fi * 4;
                h0 = H[hb]; h1 = H[hb + 1]; h2 = H[hb + 2]; h3 = H[hb + 3];
            } else {
                h0 = _bmHashAt(M, mBase, hashQ); h1 = _bmHashAt(M, mBase + 3, hashQ);
                h2 = _bmHashAt(M, mBase + 6, hashQ); h3 = _bmHashAt(M, mBase + 9, hashQ);
            }
            const allDistinct = (h0 !== h1 && h1 !== h2 && h2 !== h3 && h3 !== h0
                && h0 !== h2 && h1 !== h3);
            let ownN = 0;
            for (let i2 = 0; i2 < 4; i2++) {
                if (stepQuad && (i2 === 0 || i2 === 2)) continue;
                const ka = i2 === 0 ? h0 : i2 === 1 ? h1 : i2 === 2 ? h2 : h3;
                const kb = i2 === 0 ? h1 : i2 === 1 ? h2 : i2 === 2 ? h3 : h0;
                if (ka === kb) continue;
                const lo = ka < kb ? ka : kb;
                const other = ka < kb ? kb : ka;
                if (!allDistinct) {
                    let dup = false;
                    for (let k2 = 0; k2 < ownN; k2++) {
                        if (ownLo[k2] === lo && ownHi[k2] === other) { dup = true; break; }
                    }
                    if (dup) continue;
                    if (ownN < 4) { ownLo[ownN] = lo; ownHi[ownN] = other; ownN++; }
                }
                const ghost = alongOnly && (i2 === 0 || i2 === 2);
                if (ghost && deferGhost) {
                    if (ghN >= ghCap) {
                        ghCap = Math.max(ghCap * 2, ghN + 64);
                        const l2 = new Uint32Array(ghCap); l2.set(ghLo.subarray(0, ghN)); ghLo = l2;
                        const h2b = new Uint32Array(ghCap); h2b.set(ghHi.subarray(0, ghN)); ghHi = h2b;
                        const f2b = new Uint32Array(ghCap); f2b.set(ghFi.subarray(0, ghN)); ghFi = f2b;
                        if (retainScratch) { _bmGhLo = ghLo; _bmGhHi = ghHi; _bmGhFi = ghFi; }
                    }
                    ghLo[ghN] = lo; ghHi[ghN] = other; ghFi[ghN] = (fi << 2) | i2; ghN++;
                    continue;
                }
                const oa = mBase + i2 * 3;
                const ob = mBase + ((i2 + 1) & 3) * 3;
                const seamCross = (i2 === 0 && f.gA) || (i2 === 2 && f.gB);
                const crossEdge = ribCross && (i2 === 0 || i2 === 2);
                const addBits = (ghost ? (baseBits | _BM_AB_GHOST) : realBits)
                    | (seamCross ? _BM_EB_SEAM : 0)
                    | (crossEdge ? _BM_EB_CROSS : _BM_EB_ALONG);
                _bmPushFaceEdge(M, lo, other, oa, ob, addBits, fInkN, fRes, fPal, fCol);
            }
        }
        return { ghLo, ghHi, ghFi, ghN };
    }

    function _bmResolveDeferredGhosts(faces, ghLo, ghHi, ghFi, ghN, richMode) {
        const emMask = _bm_emMask;
        const emKey = _bm_emKey;
        const emVal = _bm_emVal;
        const gHead = _bm_gHead;
        const eHi = _bm_eHi;
        const eNext = _bm_eNext;
        const eIn = _bm_eIn;
        const eF = _bm_eF;
        const E_I = _bm_E_I;
        const E_F = _BM_E_F;
        for (let gi = 0; gi < ghN; gi++) {
            const lo = ghLo[gi];
            let slot = (Math.imul(lo, 2654435761) >>> 0) & emMask;
            let g = emVal[slot];
            while (g >= 0 && emKey[slot] !== lo) {
                slot = (slot + 1) & emMask;
                g = emVal[slot];
            }
            if (g < 0) continue;
            const other = ghHi[gi];
            let e = -1;
            for (let x = gHead[g]; x >= 0; x = eNext[x]) {
                if (eHi[x] === other) { e = x; break; }
            }
            if (e < 0) continue;
            const pack = ghFi[gi];
            const f = faces[pack >>> 2];
            const i2 = pack & 3;
            const eb = e * E_I;
            const ef = e * E_F;
            let bits = eIn[eb + 4];
            if (f.noInk) bits |= _BM_EB_NOINK;
            if ((i2 === 0 && f.gA) || (i2 === 2 && f.gB)) bits |= _BM_EB_SEAM;
            if (richMode) bits |= _BM_EB_CROSS; else bits |= _BM_EB_ALONG;
            const fPal = f.palInk === undefined ? f.pal : f.palInk;
            if (eIn[eb + 3] < 0 && fPal !== undefined && fPal >= 0) eIn[eb + 3] = fPal;
            eIn[eb + 1]++;
            const nc = eIn[eb + 2];
            const fInkN = f._inkN;
            if (nc === 0) {
                if (fInkN) { eF[ef + 6] = fInkN[0]; eF[ef + 7] = fInkN[1]; eF[ef + 8] = fInkN[2]; bits |= _BM_EB_N0; }
                eIn[eb + 2] = 1;
            } else if (nc === 1) {
                if (fInkN) { eF[ef + 9] = fInkN[0]; eF[ef + 10] = fInkN[1]; eF[ef + 11] = fInkN[2]; bits |= _BM_EB_N1; }
                eIn[eb + 2] = 2;
            }
            eIn[eb + 4] = bits;
        }
    }

    function _bmPutContactEdge(c, always, col, w, ed, ef32, ei16, eu8, ei) {
        const ew = ei * EDGE_WORDS, eh = ei * EDGE_I16S, ebu = ei * EDGE_BYTES;
        ef32[ew] = c.p0[0]; ef32[ew + 1] = c.p0[1]; ef32[ew + 2] = c.p0[2];
        ef32[ew + 3] = c.p1[0]; ef32[ew + 4] = c.p1[1]; ef32[ew + 5] = c.p1[2];
        ei16[eh + 12] = 0; ei16[eh + 13] = 0; ei16[eh + 14] = 32767;
        ei16[eh + 16] = 0; ei16[eh + 17] = 0; ei16[eh + 18] = 32767;
        ef32[ew + 10] = -1;
        ef32[ew + 11] = -1;
        if (_IS_LE) {
            ed[ew + 12] = ((_u8(col[0]) | (_u8(col[1]) << 8) | (_u8(col[2]) << 16)) >>> 0)
                | (((always + 1) & 7) << 24);
        } else {
            eu8[ebu + 48] = _u8(col[0]); eu8[ebu + 49] = _u8(col[1]); eu8[ebu + 50] = _u8(col[2]);
            eu8[ebu + 51] = (always + 1) & 7;
        }
        ef32[ew + 13] = w;
        return ei + 1;
    }

    function _bmEmitEdgeRows(P0, wantOutline, contactEdges, nFaces, nInterior, nCaps, nRibs) {
        if (typeof window !== 'undefined' && _DBG.scProbe) {
            let both = 0;
            for (const k of Object.keys(_bm_eSc)) if (_bm_eOther[k]) both++;
            const P = _DBG.scProbe;
            P.edgesBothKinds = (P.edgesBothKinds || 0) + both;
            P.edges = (P.edges || 0) + _bm_eN;
        }
        const creaseDeg = P0.creaseDeg;
        const creaseCos = Math.cos(creaseDeg * Math.PI / 180);
        const richDeg = RICH_CREASE_DEG;
        const richCos = RICH_CREASE_COS;
        host.setEdgeRichPreset(!!P0.rich);
        const edgeTotal = _bm_eN;
        const edgeFlipFirst = typeof window !== 'undefined' && !!_DBG.edgeFlipFirst;
        const ed = new Uint32Array((edgeTotal + contactEdges.length * 2) * ED_FLOATS);
        const edBuf = ed.buffer;
        const ef32 = new Float32Array(edBuf);
        const ei16 = new Int16Array(edBuf);
        const eu8 = new Uint8Array(edBuf);
        const edgeSrc = host.getStationDraw()
            ? new Int32Array((edgeTotal + contactEdges.length * 2) * ED_SRC).fill(-1)
            : null;
        const eF = _bm_eF; const eCol = _bm_eCol; const eIn = _bm_eIn;
        const gHead = _bm_gHead; const eNext = _bm_eNext;
        const gN = _bm_gN; const E_I = _bm_E_I; const E_RES = _bm_E_RES; const E_F = _BM_E_F;
        const eA = _bmEA; const eB = _bmEB;
        const creaseCosM = creaseDeg < 180 ? Math.round(creaseCos * 1e6) : -1;
        let so = 0;
        let ei = 0;
        let nBoundary = 0;
        let nCrease = 0;
        let nNonManifold = 0;
        let nGhostOnly = 0;
        for (let g = 0; g < gN; g++) for (let e = gHead[g]; e >= 0; e = eNext[e]) {
            const eb = e * E_I;
            const ef = e * E_F;
            const bits = eIn[eb + 4];
            const byLetter = (bits & _BM_EB_CROSS) && !(bits & _BM_EB_ALONG);
            const revive = !eIn[eb] && byLetter && host.getStationDraw()
                && !(bits & _BM_EB_NOINK) && !(bits & _BM_EB_SEAM) && eIn[eb + 5] >= 0;
            if (!revive && (!eIn[eb] || (bits & _BM_EB_NOINK) || (bits & _BM_EB_SEAM))) {
                nGhostOnly++; continue;
            }
            if (bits & _BM_EB_N0) {
                eA[0] = eF[ef + 6]; eA[1] = eF[ef + 7]; eA[2] = eF[ef + 8];
            } else { eA[0] = 0; eA[1] = 0; eA[2] = 1; }
            if (bits & _BM_EB_N1) {
                eB[0] = eF[ef + 9]; eB[1] = eF[ef + 10]; eB[2] = eF[ef + 11];
            } else { eB[0] = eA[0]; eB[1] = eA[1]; eB[2] = eA[2]; }
            if (eIn[eb + 1] > 2) { nNonManifold++; continue; }
            if ((bits & _BM_EB_STICK) && (bits & _BM_EB_TWO) && eIn[eb] > 1) { continue; }
            let always = 0;
            if (eIn[eb + 2] < 2) { always = (bits & _BM_EB_TWO) ? 5 : 2; nBoundary++; }
            if (edgeFlipFirst && ei === 0) always = always === 2 ? 5 : 2;
            else {
                const d2 = Math.abs(eA[0] * eB[0] + eA[1] * eB[1] + eA[2] * eB[2]);
                const cDeg = (bits & _BM_EB_FULL) ? richDeg : creaseDeg;
                const cCos = (bits & _BM_EB_FULL) ? richCos : creaseCos;
                if (cDeg < 180 && d2 < cCos) { always = 2; nCrease++; }
            }
            if (revive) always = -1;
            if (edgeSrc) {
                edgeSrc[so++] = eIn[eb + 5]; edgeSrc[so++] = eIn[eb + 6];
                edgeSrc[so++] = eIn[eb + 7]; edgeSrc[so++] = eIn[eb + 8];
                edgeSrc[so++] = eIn[eb + 2];
                edgeSrc[so++] = creaseCosM;
                edgeSrc[so++] = byLetter ? 1 : 0;
            }
            const ew = ei * EDGE_WORDS, eh = ei * EDGE_I16S, ebu = ei * EDGE_BYTES;
            ef32[ew] = eF[ef]; ef32[ew + 1] = eF[ef + 1]; ef32[ew + 2] = eF[ef + 2];
            ef32[ew + 3] = eF[ef + 3]; ef32[ew + 4] = eF[ef + 4]; ef32[ew + 5] = eF[ef + 5];
            ei16[eh + 12] = _q15(eA[0]); ei16[eh + 13] = _q15(eA[1]); ei16[eh + 14] = _q15(eA[2]);
            ei16[eh + 16] = _q15(eB[0]); ei16[eh + 17] = _q15(eB[1]); ei16[eh + 18] = _q15(eB[2]);
            ef32[ew + 10] = eIn[eb + E_RES];
            ef32[ew + 11] = eIn[eb + 3];
            const hasCol = (bits & _BM_EB_COL) !== 0;
            const col24 = hasCol ? eCol[e] : 0;
            const fByte = ((always + 1) & 7) | ((bits & _BM_EB_STICK) ? 8 : 0) | ((bits & _BM_EB_OUTER) ? 16 : 0);
            if (_IS_LE) {
                ed[ew + 12] = (col24 | (fByte << 24)) >>> 0;
            } else {
                eu8[ebu + 48] = col24 & 255; eu8[ebu + 49] = (col24 >>> 8) & 255; eu8[ebu + 50] = (col24 >>> 16) & 255;
                eu8[ebu + 51] = fByte;
            }
            ef32[ew + 13] = 0;
            ei++;
        }
        if (wantOutline) {
            for (let ci = 0; ci < contactEdges.length; ci++) {
                const c = contactEdges[ci];
                if (!c.noInk) ei = _bmPutContactEdge(c, 4, c.c, c.wA, ed, ef32, ei16, eu8, ei);
            }
        }
        for (let ci = 0; ci < contactEdges.length; ci++) {
            const c = contactEdges[ci];
            ei = _bmPutContactEdge(c, 3, c.c, c.wA, ed, ef32, ei16, eu8, ei);
        }
        if (typeof window !== 'undefined') {
            _DBG.edgeStats = {
                edges: ei, boundary: nBoundary, crease: nCrease,
                faces: nFaces, interiorDropped: nInterior, nonManifoldDropped: nNonManifold,
                ghostOnly: nGhostOnly, tableEdges: edgeTotal, groups: gN, caps: nCaps, ribs: nRibs,
            };
        }
        return {
            edUp: ed.subarray(0, ei * ED_FLOATS),
            edSrcUp: edgeSrc ? edgeSrc.subarray(0, so) : null,
            partEdges: ei,
            hasContacts: contactEdges.length > 0,
        };
    }

    function _bmComputeRadAndCentroids(M, hasM, nFaces, lineRad2) {
        const cen = new Float32Array(nFaces * 3);
        let rad2 = 0;
        let ci2 = 0;
        for (let fi = 0; fi < nFaces; fi++) {
            if (!hasM[fi]) { ci2 += 3; continue; }
            const b = fi * 12;
            let ax = 0; let ay = 0; let az = 0;
            for (let k = 0; k < 4; k++) {
                const o = b + k * 3;
                const x = M[o], y = M[o + 1], z = M[o + 2];
                ax += x; ay += y; az += z;
                const d = x * x + y * y + z * z;
                if (d > rad2) rad2 = d;
            }
            cen[ci2++] = ax * 0.25; cen[ci2++] = ay * 0.25; cen[ci2++] = az * 0.25;
        }
        let rad = Math.sqrt(rad2);
        if (lineRad2 > 0) rad = Math.max(rad, Math.sqrt(lineRad2));
        return { rad, cen };
    }

    function buildMeshPart(faces, scale, prm, lines, rowsUnused, smOffset, computeKeepHdr) {
        const P0 = prm || host.getDefaultParams();
        if (P0.ortho !== undefined) setOrtho(P0.ortho);
        const MP = (typeof window !== 'undefined')
            ? (_DBG.mrPhase = { t0: performance.now(), faces: faces.length })
            : { t0: 0, faces: faces.length };
        const heapProbeOn = typeof window !== 'undefined' && !!_DBG.heapProbe;
        const mark = (k) => {
            MP[k] = +(performance.now() - MP.t0).toFixed(1);
            if (heapProbeOn) {
                if (window.gc) { window.gc(); window.gc(); }
                MP[k + 'MB'] = Math.round(((performance.memory || {}).usedJSHeapSize || 0) / 1e6);
            }
        };
        const nFaces = faces.length;
        if (nFaces === 0 && (!lines || !lines.length)) {
            const wantEdgesEmpty = !!P0.ink;
            if (typeof window !== 'undefined') {
                _DBG.edgeStats = { edges: 0, faces: 0, skipped: !wantEdgesEmpty };
            }
            mark('end');
            return {
                count: 0, rad: 0, scale, centroids: EMPTY_FILL,
                fill: EMPTY_FILL, edges: null, edgeSrc: null, edgeCount: 0,
                hasContacts: false, bytes: 0,
            };
        }
        const VR = currentRot();
        const inv = matT(VR);
        const fl0 = focalLength();
        const persp0 = isPersp();
        const w2 = host.getCapW() * 0.5;
        const h2 = host.getCapH() * 0.5;
        const invScale = 1 / scale;
        const i00 = inv[0][0]; const i01 = inv[0][1]; const i02 = inv[0][2];
        const i10 = inv[1][0]; const i11 = inv[1][1]; const i12 = inv[1][2];
        const i20 = inv[2][0]; const i21 = inv[2][1]; const i22 = inv[2][2];
        const dMx = host.getCurrentCapCentre()[0] - host.getCurrentModelCenter()[0];
        const dMy = host.getCurrentCapCentre()[1] - host.getCurrentModelCenter()[1];
        const dMz = host.getCurrentCapCentre()[2] - host.getCurrentModelCenter()[2];

        let contactEdges = _BM_EMPTY_ARR;
        let lineRad2 = 0;
        if (lines && lines.length > 0) {
            const cr = _bmExtractContacts(lines, scale, invScale, persp0, fl0, w2, h2,
                i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz);
            contactEdges = cr.contactEdges;
            lineRad2 = cr.lineRad2;
        }

        const data = rowsUnused ? EMPTY_FILL : new Uint32Array(nFaces * FILL_WORDS);
        const smOff = smOffset || 0;
        const SM = (rowsUnused && host.getStationCoverMesh()
            && host.getStationCoverMesh().faceCount >= smOff + nFaces
            && !(typeof window !== 'undefined' && _DBG.stationNormalCheck))
            ? host.getStationCoverMesh() : null;

        const needM = nFaces * 12;
        const M = _bmM.length >= needM ? _bmM : new Float64Array(needM);
        if (nFaces <= 65536 && M !== _bmM) _bmM = M;
        const hasM = _bmHasM.length >= nFaces ? _bmHasM : new Uint8Array(nFaces);
        if (nFaces <= 65536 && hasM !== _bmHasM) _bmHasM = hasM;
        hasM.fill(0, 0, nFaces);
        const nLenOf = _bmNLen.length >= nFaces ? _bmNLen : new Float64Array(nFaces);
        if (nFaces <= 65536 && nLenOf !== _bmNLen) _bmNLen = nLenOf;

        const pieceFrame = _bmCollectPieceFrames(faces, M, hasM, scale, invScale, persp0, fl0, w2, h2,
            i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz, SM, mark);

        mark('pieceFrames');
        _bmAssignFaceNormals(faces, M, hasM, nLenOf, pieceFrame, scale, VR, inv, invScale, persp0, fl0, w2, h2,
            i00, i01, i02, i10, i11, i12, i20, i21, i22, dMx, dMy, dMz, SM, smOff, rowsUnused);

        mark('normals');
        _bmEmitFillRows(faces, M, rowsUnused, data);
        mark('facesAndEmit');

        const wantOutline = !!P0.ink;
        const wantEdges = wantOutline || contactEdges.length > 0;
        let partEdges = 0;
        let edUp = null;
        let edSrcUp = null;
        let hasContacts = false;
        if (typeof window !== 'undefined') {
            _DBG.edgeStats = { edges: 0, faces: nFaces, skipped: !wantEdges };
        }
        if (wantEdges) {
            const hashQ = (typeof window !== 'undefined' && _DBG.edgeQuantum) || 1000;
            const retainScratch = nFaces <= 65536;
            const scProbeOn = typeof window !== 'undefined' && !!_DBG.scProbe;
            let H = null;
            let hasH = null;
            if (scProbeOn) {
                const needH = nFaces * 4;
                H = _bmH.length >= needH ? _bmH : new Uint32Array(needH);
                hasH = _bmHasH.length >= nFaces ? _bmHasH : new Uint8Array(nFaces);
                if (retainScratch) {
                    if (H !== _bmH) _bmH = H;
                    if (hasH !== _bmHasH) _bmHasH = hasH;
                }
                hasH.fill(0, 0, nFaces);
            }
            const deferGhost = !host.getStationDraw() && !scProbeOn && nFaces > 4096;
            const edgeFactor = deferGhost ? (nFaces > 4096 ? 1.65 : 2.5) : 2.5;
            _bmPrepEdgeState(nFaces, edgeFactor, retainScratch, scProbeOn);
            const wres = _bmWeldInterior(faces, M, hasM, nFaces, scProbeOn, wantOutline, hashQ, retainScratch, H, hasH);
            mark('weld');
            if (wantOutline) {
                const gr = _bmCollectActiveEdges(faces, M, hasM, H, hasH, nLenOf, wres.nRibs, !!P0.rich, hashQ, deferGhost, retainScratch);
                if (gr.ghN > 0) _bmResolveDeferredGhosts(faces, gr.ghLo, gr.ghHi, gr.ghFi, gr.ghN, !!P0.rich);
            }
            mark('table');
            const er = _bmEmitEdgeRows(P0, wantOutline, contactEdges, nFaces, wres.nInterior, wres.nCaps, wres.nRibs);
            partEdges = er.partEdges;
            edUp = er.edUp;
            edSrcUp = er.edSrcUp;
            hasContacts = er.hasContacts;
        }
        mark('edges');

        const rc = _bmComputeRadAndCentroids(M, hasM, nFaces, lineRad2);
        mark('buffers');
        const partBytes = data.byteLength + (edUp ? edUp.byteLength : 0);
        const _ribHash = (computeKeepHdr !== undefined && partBytes <= MESH_KEEP_MAX_BYTES)
            ? _ribbonHashFromM(M, faces, computeKeepHdr) : 0;
        mark('end');
        return {
            count: nFaces, rad: rc.rad, scale, centroids: rc.cen,
            fill: data, edges: edUp, edgeSrc: edSrcUp, edgeCount: partEdges,
            hasContacts, bytes: partBytes, _ribHash,
        };
    }

    return { buildMeshPart, _ribbonHashFromM, _ribHashFromCollector, buildRibbonMeshFromCollector, _gpuRibCap };
};
}());
