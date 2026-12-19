// ============================================================================
// src/cartoon/paintgl_pack.js
// ---------------------------
// Packed GPU fill/edge row layout constants, octahedral normal coding,
// CPU-reference painter, and primitive-to-face conversion (`facesOf`).
// ============================================================================
(function () {
'use strict';

const FILL_BYTES = 96;
const FILL_WORDS = 24;
const FILL_I16S = 48;
const EDGE_BYTES = 56;
const EDGE_WORDS = 14;
const EDGE_I16S = 28;
const _IS_LE = (new Uint8Array(new Uint16Array([1]).buffer))[0] === 1;
const _octTmpBuf = new ArrayBuffer(4);
const _octTmpI16 = new Int16Array(_octTmpBuf);
const _octTmpI32 = new Int32Array(_octTmpBuf);
function _octPack(x, y, z) {
    const ax = x < 0 ? -x : x, ay = y < 0 ? -y : y, az = z < 0 ? -z : z;
    const s = ax + ay + az;
    if (!(s > 1e-12)) return 0;
    const inv = 1 / s;
    let ox = x * inv, oy = y * inv;
    if (z < 0) {
        const tx = ox;
        ox = (1 - (oy < 0 ? -oy : oy)) * (tx >= 0 ? 1 : -1);
        oy = (1 - (tx < 0 ? -tx : tx)) * (oy >= 0 ? 1 : -1);
    }
    const q0 = Math.round(ox * 32767);
    const q1 = Math.round(oy * 32767);
    if (_IS_LE) return (q0 & 0xFFFF) | (q1 << 16);
    _octTmpI16[0] = q0; _octTmpI16[1] = q1;
    return _octTmpI32[0];
}
function _octPackInto(i16, idx, x, y, z) {
    const ax = x < 0 ? -x : x, ay = y < 0 ? -y : y, az = z < 0 ? -z : z;
    const s = ax + ay + az;
    if (!(s > 1e-12)) { i16[idx] = 0; i16[idx + 1] = 0; return; }
    const inv = 1 / s;
    let ox = x * inv, oy = y * inv;
    if (z < 0) {
        const tx = ox;
        ox = (1 - (oy < 0 ? -oy : oy)) * (tx >= 0 ? 1 : -1);
        oy = (1 - (tx < 0 ? -tx : tx)) * (oy >= 0 ? 1 : -1);
    }
    i16[idx] = Math.round(ox * 32767);
    i16[idx + 1] = Math.round(oy * 32767);
}
function _octPackPosNeg(x, y, z, posOut, negOut, idx) {
    const ax = x < 0 ? -x : x, ay = y < 0 ? -y : y, az = z < 0 ? -z : z;
    const s = ax + ay + az;
    if (!(s > 1e-12)) { posOut[idx] = 0; negOut[idx] = 0; return; }
    const inv = 1 / s;
    const bx = x * inv, by = y * inv;
    let ox = bx, oy = by, nox = -bx, noy = -by;
    if (z < 0) {
        ox = (1 - (by < 0 ? -by : by)) * (bx >= 0 ? 1 : -1);
        oy = (1 - (bx < 0 ? -bx : bx)) * (by >= 0 ? 1 : -1);
    } else if (z > 0) {
        const nx = nox, ny = noy;
        nox = (1 - (ny < 0 ? -ny : ny)) * (nx >= 0 ? 1 : -1);
        noy = (1 - (nx < 0 ? -nx : nx)) * (ny >= 0 ? 1 : -1);
    }
    const q0 = Math.round(ox * 32767), q1 = Math.round(oy * 32767);
    const nq0 = Math.round(nox * 32767), nq1 = Math.round(noy * 32767);
    if (_IS_LE) {
        posOut[idx] = (q0 & 0xFFFF) | (q1 << 16);
        negOut[idx] = (nq0 & 0xFFFF) | (nq1 << 16);
    } else {
        _octTmpI16[0] = q0; _octTmpI16[1] = q1;
        posOut[idx] = _octTmpI32[0];
        _octTmpI16[0] = nq0; _octTmpI16[1] = nq1;
        negOut[idx] = _octTmpI32[0];
    }
}
function _octDecode(i16, idx, out) {
    const x = i16[idx] * (1 / 32767), y = i16[idx + 1] * (1 / 32767);
    const nz = 1 - (x < 0 ? -x : x) - (y < 0 ? -y : y);
    let nx = x, ny = y;
    if (nz < 0) {
        const t = -nz;
        nx += nx >= 0 ? -t : t;
        ny += ny >= 0 ? -t : t;
    }
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    out[0] = nx / l; out[1] = ny / l; out[2] = nz / l;
}
function _q15(v) {
    const q = Math.round((v || 0) * 32767) | 0;
    return q > 32767 ? 32767 : (q < -32767 ? -32767 : q);
}
function _u8(v) {
    const q = Math.round(v || 0);
    return q > 255 ? 255 : (q < 0 ? 0 : q);
}
function _unpackFillRows(packedWords) {
    if (!packedWords || !packedWords.length) return new Float32Array(0);
    const n = (packedWords.byteLength / FILL_BYTES) | 0;
    const out = new Float32Array(n * 48);
    const buf = packedWords.buffer, off = packedWords.byteOffset;
    const f32 = new Float32Array(buf, off, n * FILL_WORDS);
    const i16 = new Int16Array(buf, off, n * FILL_I16S);
    const u8 = new Uint8Array(buf, off, n * FILL_BYTES);
    const inv15 = 1 / 32767;
    const tmp = [0, 0, 0];
    for (let f = 0; f < n; f++) {
        const w = f * FILL_WORDS, h = f * FILL_I16S, b = f * FILL_BYTES, o = f * 48;
        for (let i = 0; i < 12; i++) out[o + i] = f32[w + i];
        _octDecode(i16, h + 24, tmp); out[o + 12] = tmp[0]; out[o + 13] = tmp[1]; out[o + 14] = tmp[2];
        _octDecode(i16, h + 26, tmp); out[o + 15] = tmp[0]; out[o + 16] = tmp[1]; out[o + 17] = tmp[2];
        _octDecode(i16, h + 28, tmp); out[o + 18] = tmp[0]; out[o + 19] = tmp[1]; out[o + 20] = tmp[2];
        _octDecode(i16, h + 30, tmp); out[o + 21] = tmp[0]; out[o + 22] = tmp[1]; out[o + 23] = tmp[2];
        _octDecode(i16, h + 32, tmp); out[o + 24] = tmp[0]; out[o + 25] = tmp[1]; out[o + 26] = tmp[2];
        _octDecode(i16, h + 34, tmp); out[o + 27] = tmp[0]; out[o + 28] = tmp[1]; out[o + 29] = tmp[2];
        out[o + 30] = i16[h + 36] * inv15; out[o + 31] = i16[h + 37] * inv15; out[o + 32] = i16[h + 38] * inv15;
        out[o + 33] = u8[b + 80]; out[o + 34] = u8[b + 81]; out[o + 35] = u8[b + 82];
        const fl = u8[b + 84];
        out[o + 36] = i16[h + 39] * inv15;
        out[o + 37] = (fl & 1) ? 1 : 0;
        out[o + 38] = u8[b + 86] * 0.01;
        out[o + 39] = (fl & 2) ? 1 : 0;
        out[o + 40] = (fl & 4) ? 1 : 0;
        out[o + 41] = (fl & 8) ? 1 : 0;
        out[o + 42] = (fl & 16) ? 1 : 0;
        out[o + 43] = f32[w + 22];
        out[o + 44] = f32[w + 23];
        out[o + 45] = u8[b + 83];
        out[o + 46] = u8[b + 85];
        out[o + 47] = (fl & 32) ? 1 : 0;
    }
    return out;
}
function _unpackEdgeRows(packedWords) {
    if (!packedWords || !packedWords.length) return new Float32Array(0);
    const n = (packedWords.byteLength / EDGE_BYTES) | 0;
    const out = new Float32Array(n * 20);
    const buf = packedWords.buffer, off = packedWords.byteOffset;
    const f32 = new Float32Array(buf, off, n * EDGE_WORDS);
    const i16 = new Int16Array(buf, off, n * EDGE_I16S);
    const u8 = new Uint8Array(buf, off, n * EDGE_BYTES);
    const inv15 = 1 / 32767;
    for (let e = 0; e < n; e++) {
        const w = e * EDGE_WORDS, h = e * EDGE_I16S, b = e * EDGE_BYTES, o = e * 20;
        for (let i = 0; i < 6; i++) out[o + i] = f32[w + i];
        out[o + 6] = i16[h + 12] * inv15; out[o + 7] = i16[h + 13] * inv15; out[o + 8] = i16[h + 14] * inv15;
        out[o + 9] = i16[h + 16] * inv15; out[o + 10] = i16[h + 17] * inv15; out[o + 11] = i16[h + 18] * inv15;
        const ef = u8[b + 51];
        out[o + 12] = (ef & 7) - 1;
        out[o + 13] = (ef >> 3) & 3;
        out[o + 14] = f32[w + 11];
        out[o + 15] = u8[b + 48];
        out[o + 16] = u8[b + 49];
        out[o + 17] = u8[b + 50];
        out[o + 18] = f32[w + 13];
        out[o + 19] = f32[w + 10];
    }
    return out;
}

function createPack(host) {
    const _DBG = (typeof window !== 'undefined') ? (window.__py2dmolDebug || (window.__py2dmolDebug = {})) : {};
    const len3 = host.len3;
    function toneOf(q, c, zMin, zMax, real) {
        if (real) return [real.r, real.g, real.b];   // the renderer's own answer
        // face normal in screen space; z grows toward the eye
        const ux = q[1][0] - q[0][0], uy = q[1][1] - q[0][1], uz = q[1][2] - q[0][2];
        const vx = q[3][0] - q[0][0], vy = q[3][1] - q[0][1], vz = q[3][2] - q[0][2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nl = len3(nx, ny, nz) || 1;
        nz = Math.abs(nz / nl);                       // 1 = facing the eye
        const lum = 0.72 + 0.28 * nz;
        const zc = (q[0][2] + q[1][2] + q[2][2] + q[3][2]) / 4;
        const near = zMax > zMin ? (zc - zMin) / (zMax - zMin) : 1;
        const fade = 0.55 + 0.45 * near;              // far things sink toward paper
        return [0, 1, 2].map((i) => {
            const base = [c.r, c.g, c.b][i] * lum;
            return Math.round(base * fade + host.getPaper()[i] * (1 - fade));
        });
    }

    // Every filled face the cartoon emits as a quad, with its own corner depths.
    // Which residue a primitive belongs to. `gs0` is an ATOM index on a stick and a
    // backbone position on a ribbon, so a side-chain atom has to be mapped back to
    // the residue that owns it - which is exactly what sidechainMap records.
    function residueOf(p) {
        // AN EXPLICIT RESIDUE WINS. gs0 is a position with a sub-station offset on
        // top - `res + s / nseg` for a base plate - and rounding that lands on the
        // NEXT residue for every slice past the midpoint. On the last residue it
        // lands one past the end, and the visibility lookup below is a texelFetch:
        // out of range returns 0 in WebGL2, which reads as "hidden", so half of the
        // terminal base pair was culled in every nucleic structure. The 2D pass has
        // no visibility texture, which is why it was GPU-only.
        if (p.resId !== undefined) return p.resId;
        const g = p.gs0;
        if (g === undefined) return 0;
        if (!host.getResMap() || g < host.getResMap().nBase) return Math.round(g);
        const sc = host.getResMap().sidechainMap && host.getResMap().sidechainMap.get(Math.round(g));
        return sc ? sc.owner : Math.round(g);
    }

    /**
     * @param consume  drop each prim as it is read. The prim list is the largest
     *   thing the capture allocates - 37,637 prims and 89 MB on 4UG0, 288,611 and
     *   541 MB on a capsid - and it is alive through the whole of this function on
     *   top of the faces it is being turned into. Emptying the array afterwards,
     *   which is what the caller used to do, frees it one pass too late to matter.
     *   OPT-IN, because emptying a caller's array is a surprising thing for a
     *   function to do and the lab harnesses read their prims back.
     */
    let _foThinAt = new Uint8Array(64);
    function _foMean(a) {
        let t = 0;
        for (let i = 0; i < a.length; i++) t += a[i];
        return t / a.length;
    }

    function facesOf(prims, prm, consume) {
        const P0 = prm || host.getDefaultParams();
        const skipKinds = {};
        const lines = [];
        let palComplete = true;
        const faces = [];
        let skipped = 0;
        let pieces = 0;
        const WHITE_EDGE_COL = { r: 244, g: 246, b: 240 };
        const DEF_RIB_COL = { r: 140, g: 160, b: 200 };
        const rich = P0.rich;
        for (let pi = 0; pi < prims.length; pi++) {
            const p = prims[pi];
            if (consume) prims[pi] = null;
            if (p.kind === 'rib' && p.Lp) {
                const ns = p.Lp.length;
                let kAvg = 0;
                if (p.oK) { for (let i = 0; i < p.oK.length; i++) kAvg += p.oK[i]; kAvg /= p.oK.length; }
                const bAvg = p.oB ? _foMean(p.oB) : 0;
                const lbAvg = p.oLb ? _foMean(p.oLb) : 0;
                const tAvg = p.oT ? _foMean(p.oT) : 0;
                const nAvg = p.oN ? _foMean(p.oN) : 0;
                const lnAvg = p.oLn ? _foMean(p.oLn) : nAvg;
                if (_foThinAt.length < ns) _foThinAt = new Uint8Array(ns * 2);
                const thinAt = _foThinAt;
                const pLp = p.Lp, pLm = p.Lm, pRp = p.Rp, pRm = p.Rm;
                for (let k = 0; k < ns; k++) {
                    const a = pLp[k], b = pLm[k];
                    const dx = a[0] - b[0];
                    const dy = a[1] - b[1];
                    const dz = a[2] - b[2];
                    thinAt[k] = (dx * dx + dy * dy + dz * dz <= 0.0004) ? 1 : 0;
                }
                const pRes = residueOf(p);
                const pSS = p.ss;
                const capC = (rich && (pSS === 'E' || p.naRung))
                    ? WHITE_EDGE_COL : (p.c || DEF_RIB_COL);
                const capSlot = p.ci !== undefined && p.ciPalette ? p.ci * 3 : -1;
                const capMode = capSlot < 0 ? 0
                    : ((rich && (pSS === 'E' || p.naRung)) ? 2 : 0);
                if (p.capStart) {
                    faces.push({ res: pRes, q: [pLp[0], pLm[0], pRm[0], pRp[0]], c: capC, cap: 1,
                        pal: capSlot,
                        colMode: capMode,
                        noInk: p.seam0 ? 1 : 0,
                        top: 1, kAvg: 0, iMul: 1, nl: -(p.oT ? p.oT[0] : 0) });
                }
                if (p.capEnd) {
                    const e = ns - 1;
                    faces.push({ res: pRes, q: [pLp[e], pLm[e], pRm[e], pRp[e]], c: capC, cap: 1,
                        pal: capSlot,
                        colMode: capMode,
                        noInk: p.seam1 ? 1 : 0,
                        top: 1, kAvg: 0, iMul: 1, nl: (p.oT ? p.oT[e] : 0) });
                }
                const pieceId = pieces++;
                const seamAbs = p.seamA === undefined ? -1 : p.seamA;
                const stBase = p.st0 || 0;
                const base = p.c || DEF_RIB_COL;
                const hasPalSlot = (p.ci !== undefined && p.ciPalette);
                const slot = hasPalSlot ? p.ci * 3 + (p.ciHalf || 0) : -1;
                const palInk = hasPalSlot ? p.ci * 3 : -1;
                const twoCand = rich && pSS === 'H' && !p.co;
                const sideEdgeWhite = !!(rich && (pSS === 'E' || p.naRung));
                const fullOut = (rich && pSS === 'E') ? 1 : 0;
                const outOnly = (p.squareLoop || !rich || p.naRung) ? 1 : 0;
                const isPlate = p.naRung ? 1 : 0;
                const bColMode = twoCand ? 3 : 0;
                const sColMode = slot < 0 ? 0 : (sideEdgeWhite ? 2 : 0);
                const sCol = sideEdgeWhite ? WHITE_EDGE_COL : base;
                const pUb = p.ub, pWa = p.wa, pTv = p.tv;
                if (!hasPalSlot && ns > 1) palComplete = false;
                for (let k = 0; k + 1 < ns; k++) {
                    const gA = (seamAbs >= 0 && (stBase + k === seamAbs || stBase + k === seamAbs + 1)) ? 1 : 0;
                    const gB = (seamAbs >= 0 && (stBase + k + 1 === seamAbs || stBase + k + 1 === seamAbs + 1)) ? 1 : 0;
                    const thA = thinAt[k] ? 1 : 0;
                    const thB = thinAt[k + 1] ? 1 : 0;
                    const ubA = pUb && pUb[k], ubB = pUb && pUb[k + 1];
                    const waA = pWa && pWa[k], waB = pWa && pWa[k + 1];
                    const tvA = pTv && pTv[k], tvB = pTv && pTv[k + 1];
                    for (let si = 0; si < 4; si++) {
                        const A = (si === 0 || si === 2) ? pLp : (si === 1 ? pLm : pRp);
                        const B = (si === 0) ? pRp : (si === 1 ? pRm : (si === 2 ? pLm : pRm));
                        const top = (si === 0 || si === 2) ? 1 : 0;
                        const isSide = si >= 2;
                        const qA0 = A[k], qB0 = B[k], qB1 = B[k + 1], qA1 = A[k + 1];
                        faces.push({ res: pRes,
                            q: [qA0, qB0, qB1, qA1],
                            c: isSide ? sCol : base,
                            sheetA: isSide ? 0 : thA,
                            sheetB: isSide ? 0 : thB,
                            iMul: 1,
                            side: isSide ? 1 : 0,
                            plate: isPlate,
                            fullOutline: fullOut,
                            outerOnly: outOnly,
                            gA, gB,
                            top, kAvg, oT: tAvg, pieceId, surf: si, st: k,
                            pal: slot,
                            palInk,
                            colMode: isSide ? sColMode : bColMode,
                            ubA, ubB, waA, waB, tvA, tvB,
                            oB: isSide ? (si === 2 ? nAvg : -nAvg) : bAvg,
                            oLb: isSide ? (si === 2 ? lnAvg : -lnAvg) : lbAvg,
                            tan: [
                                (qA1[0] + qB1[0] - qA0[0] - qB0[0]) / 2,
                                (qA1[1] + qB1[1] - qA0[1] - qB0[1]) / 2,
                                (qA1[2] + qB1[2] - qA0[2] - qB0[2]) / 2,
                            ],
                        });
                    }
                }
            } else if (p.kind === 'stickFace' && p.q) {
                // KEEP THE FACES THE RENDERER CULLED. `draw` is false for a face
                // that pointed away AT THE CAPTURE VIEW, and dropping those bakes
                // one camera into the mesh: rotate the resident model and the back
                // of every stick is missing, because it was never uploaded. A
                // resident mesh has to carry the whole solid and cull per frame,
                // which is what the shader does below.
                //
                // Buried faces come along too and cost nothing: they are inside a
                // closed box, so the depth buffer hides them without being asked.
                // THE PRIM'S OWN nl (face normal . LIGHT) IS CARRIED so the
                // normal can be oriented. A quad's winding does not say which way
                // its face points, and for a stick that is fatal rather than
                // cosmetic: the wrong sign makes max(0, n.L) clamp to zero, the
                // knee is never crossed, and the side chain gets no highlight at
                // all - which is exactly how they looked.
                faces.push({ res: residueOf(p), sc: p.sc ? 1 : 0,
                    q: p.q, c: p.c || { r: 200, g: 140, b: 60 },
                    top: (p.surf === 1) ? 0 : 1,
                    kAvg: 0,
                    stick: 1,
                    stationed: (p.stA && p.stB) ? 1 : 0,
                    surf: p.surf,
                    // A FLAT STICK IS ONE DOUBLE-SIDED QUAD. At zero thickness -
                    // which plain cartoon asks for, because flatness IS its look -
                    // the box collapses to a single face with nothing behind it,
                    // and the renderer's rule for it is `orient it at the eye`.
                    // That is a per-view decision, so it cannot be baked: carried
                    // as a flag, the shader redoes it every frame. Without it the
                    // stick cull deleted every side chain the moment the model
                    // turned past the capture view.
                    two: p.two ? 1 : 0, iMul: 1, nl: p.nl,
                    // ONE FLAT COLOUR, no light. A contact is drawn as a solid so
                    // it can attach to the ribbon and be occluded properly, but it
                    // is an annotation and not made of anything - see `unlit` in
                    // cartoon/geom.js. Shading it here while the 2D pass leaves
                    // it flat is the two renderers disagreeing about what the thing
                    // IS, which is the one disagreement that matters.
                    unlit: p.unlit ? 1 : 0,
                    // THE SQUARE THAT LIES ON THE BACKBONE. Painted like any other
                    // face and never outlined: a side chain is part of its residue,
                    // not an object standing on it, and a ring of ink around the
                    // join draws it as a seam. See scBase in cartoon/geom.js.
                    noInk: p.base ? 1 : 0,
                    pal: p.ci !== undefined ? p.ci * 3 + (p.half || 0) : -1, colMode: 0,
                    tan: [p.q[1][0] - p.q[0][0], p.q[1][1] - p.q[0][1], p.q[1][2] - p.q[0][2]] });
            } else if (p.kind === 'joint' && p.q && p.q.length >= 3) {
                for (let k = 1; k + 1 < p.q.length; k++) {
                    faces.push({ res: residueOf(p), sc: p.sc ? 1 : 0,
                        q: [p.q[0], p.q[k], p.q[k + 1], p.q[0]],
                        c: p.c || { r: 200, g: 140, b: 60 }, top: 1, kAvg: 0, stick: 1,
                        stationed: p.pts ? 1 : 0,
                        surf: 6,
                        // A JUNCTION PLATE IS NEVER INKED, because it is not inked
                        // in the 2D pass either - and there the reason is explicit
                        // twice over: a joint prim carries no ink curves at all,
                        // and a leg's end cut is only stroked at a FREE end
                        // (`if (e.end === 0 && !prim.free0) continue`), which a
                        // junction is not. So nothing is drawn where three bonds
                        // meet, and the legs' own sides carry the outline.
                        //
                        // This pass derives its edges from geometry and has no idea
                        // what a free end is, so the plate's boundary - which lies
                        // exactly along the legs' end cuts - came out as strokes
                        // down the sides of the junction. At zero thickness the
                        // plate is double-sided, so those edges are drawn whatever
                        // way the model is turned. Hence lines at every three-way
                        // side-chain branch. noInk vetoes the whole edge, including
                        // where a leg claims the same one.
                        noInk: 1,
                        // the junction plate goes the same way as the legs it
                        // bridges: emitted once and eye-oriented at zero thickness
                        two: p.two ? 1 : 0, iMul: 1,
                        // WITHOUT THIS THE JUNCTION DOES NOT REPAINT. A three-way
                        // side-chain junction is a plate bridging its legs, and a
                        // face with no palette slot keeps whatever colour was baked
                        // when the mesh was built - so recolouring left the plates
                        // behind as wrong-coloured triangles while the legs around
                        // them changed. It takes the slot of the leg it bridges.
                        pal: p.ci !== undefined ? p.ci * 3 + (p.half || 0) : -1,
                        colMode: 0,
                        nl: p.nl,
                        tan: [p.q[k][0] - p.q[0][0], p.q[k][1] - p.q[0][1], p.q[k][2] - p.q[0][2]] });
                }
            } else if (p.kind === 'dot' && p.pA && p.rA > 0) {
                // A LONE ATOM - a metal ion, most often - IS A BALL, and the GPU
                // had no way to draw one: `dot` fell through to the skip list, so
                // every ion was simply absent from the GPU frame while the 2D pass
                // drew it. Measured on 1EHZ, {dot: 9} skipped - six magnesiums and
                // three manganeses, gone; on the 1TF6 zinc fingers, all six zincs.
                //
                // ONE QUAD, TURNED TO FACE THE EYE IN THE VERTEX SHADER, with the
                // circle and its two tones solved in the fragment. A real sphere of
                // facets was tried first and is the wrong drawing: this renderer
                // draws a lone atom as a flat disc with concentric bands (see
                // fillRound), and a lit, smoothly-shaded ball put a piece of a
                // different picture into the frame. It also cost ~50 faces an atom
                // against this one, which is 240 of them on a capsid.
                //
                // The quad is emitted as a SQUARE of the ball's diameter about the
                // centre, in projected space like every other prim, so it
                // unprojects to a square in model space and the mesh's own
                // machinery - bounds, depth range, visibility - all still work on
                // it. The shader keeps only its centre and half-diagonal.
                const R = p.r;                       // pixels, at the capture depth
                const cx = p.pA[0], cy = p.pA[1], cz = p.pA[2];
                faces.push({ res: residueOf(p),
                    q: [[cx - R, cy - R, cz], [cx + R, cy - R, cz],
                        [cx + R, cy + R, cz], [cx - R, cy + R, cz]],
                    c: p.c || { r: 200, g: 140, b: 60 }, top: 1, kAvg: 0, iMul: 1,
                    // the shader shades it as a ball, so the mesh must not shade it
                    // as a quad: unlit passes the base colour through untouched
                    unlit: 1, disc: 1,
                    // ...and the square's own four edges are not an outline. The
                    // disc's rim is drawn by the fragment shader, which is the only
                    // thing that knows where the circle actually is.
                    noInk: 1,
                    // A PLUGIN'S BALL HAS NO PALETTE SLOT AND MUST NOT NEED ONE: its
                    // colour is its own and is baked, so recolouring the structure
                    // leaves it alone - and it must not flip palComplete, which would
                    // turn every recolour of the STRUCTURE into a rebuild.
                    pal: p.ci !== undefined ? p.ci * 3 : (p.plugin ? -1 : (palComplete = false, -1)),
                    colMode: 0, tan: [1, 0, 0] });
            } else if (p.kind === 'line' && p.pts && p.pts.length > 1) {
                // A FLAT STROKE - a contact, or a bond with no box. It is not a
                // surface and never was: the renderer draws it as a bright line of
                // its own width, from either side, and that is annotation rather
                // than structure. Carried whole and turned into ink instances once
                // the geometry is in model space.
                // ...WITH THE DEPTH BIAS AND THE ANGSTROM WIDTH, both of which
                // this dropped. A contact's projected z carries a near-surface
                // bias (geom.js: zBias) and the unprojection below takes it back
                // off - except it never arrived, so `zb` was always 0 and the
                // correction was dead code. The bias then unprojects into MODEL
                // space as half an Angstrom toward the eye, along whichever way
                // the view happened to be pointing when the mesh was built, and
                // turns with the structure from then on: the contact sits right
                // until you rotate, and snaps back the next time anything rebuilds
                // the mesh. Which is what "the old contact moves when I add
                // another one" is.
                //
                // wA went the same way, leaving the width to fall back to pixels
                // over the capture's scale - wrong under zoom.
                // ...A PLUGIN'S STROKE is told apart: it carries no dark border when
                // the plugin said noInk, and its extent counts towards the depth
                // range (see buildMeshPart) - a contact's never did and must not.
                lines.push({ pts: p.pts, c: p.c || { r: 90, g: 90, b: 90 },
                    w: p.w || 1, wA: p.wA, zBias: p.zBias || 0, sel: !!p.sel,
                    noInk: !!p.noInk, plugin: !!p.plugin });
            } else {
                skipped++;                            // tubes, dots, ribStrokes
                skipKinds[p.kind] = (skipKinds[p.kind] || 0) + 1;
            }
        }
        // Whether every face could be repainted from the palette. A prim
        // whose colour did NOT come from `colors` - an ss-mode colour, or any
        // per-residue override, which is what a selection is - reports ciPalette
        // false and carries a baked colour instead. The mesh can still draw it; it
        // just cannot RECOLOUR it, so a colour change has to rebuild.
        _DBG.gpuPaletteComplete = palComplete;
        return { faces, skipped, lines, paletteComplete: palComplete };
    }

    /* ------------------------------------------------------------------- CPU */

    function paintCPU(cv, faces, zMin, zMax) {
        const g = cv.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.fillStyle = '#fff';
        g.fillRect(0, 0, cv.width, cv.height);
        // painter's algorithm: the faces in the order the renderer sorted them
        for (const f of faces) {
            const t = toneOf(f.q, f.c, zMin, zMax, f.real);
            g.fillStyle = `rgb(${t[0]},${t[1]},${t[2]})`;
            g.beginPath();
            g.moveTo(f.q[0][0], f.q[0][1]);
            for (let i = 1; i < f.q.length; i++) g.lineTo(f.q[i][0], f.q[i][1]);
            g.closePath();
            g.fill();
        }
    }

    return { toneOf, residueOf, _foMean, facesOf, paintCPU };
}

window.py2dmolPaintGLPack = {
    FILL_BYTES, FILL_WORDS, FILL_I16S,
    EDGE_BYTES, EDGE_WORDS, EDGE_I16S,
    _IS_LE, _octPack, _octPackInto, _octPackPosNeg, _octDecode,
    _q15, _u8, _unpackFillRows, _unpackEdgeRows,
    createPack,
};
}());
