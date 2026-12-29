// ============================================================================
// src/cartoon/geom_run.js
// -----------------------
// AI Context: CARTOON RUN FRAME/STATION EVALUATOR & DRAWRUN EMITTER
// Extracted from src/cartoon/geom.js; registers window.py2dmolCartoonRun.
// ============================================================================
(function () {
'use strict';

function createCartoonRun(host) {
const {
    ARROW_LEN_A, FLAT_SHEETS, HELIX_SUB, HT1_A, HT1_B, HT1_C, HTAN_A, HTAN_B, LIGHT, LOOP_TUBE_A, NA_AXIS_WIN, NA_SUB, NA_TUBE_A, RIBBON_TH_A, RICH_ARROW_TIP, RICH_ARROW_W, RICH_HALF_A, RICH_TH_REL, SHEET_SMOOTH, SS_HALF_A, SUB, _DBG, _drBuildNASides, _drElRunsAlign, catmullV, hermiteV, len3, subFloor
} = host;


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

return { drawRun, _drNaAxisAt, _drNaTanAt, _drOrtho, _drWrapIdx };
}

window.py2dmolCartoonRun = { createCartoonRun };
})();
