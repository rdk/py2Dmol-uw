// ============================================================================
// src/cartoon/geom_helpers.js
// ---------------------------
// Paper grain tile, sheet flattening/projection, animation pacing, slab ink,
// and nucleic one-sided side-vector helpers extracted from src/cartoon/geom.js.
// Loaded before src/cartoon/geom.js; registers window.py2dmolCartoonHelpers.
// ============================================================================
(function () {
'use strict';

function createCartoonHelpers(host) {
const {
    PENCIL_GRIT, PENCIL_MOTTLE, PENCIL_TOOTH,
    HK1_A, HK1_B, HK1_C, HT1_A, HT1_B, HT1_C,
    PACE_BREAK_A, PACE_CURVE, PACE_FLOOR, PACE_SMOOTH,
    SHEET_FLAT_CYCLES, len3, localFrame,
} = host;

// PAPER. One 128px tile of two-octave value noise, cached on the renderer
// and multiplied over the finished frame by the coloured-pencil grain pass.
function paperTile(renderer) {
    if (renderer._pencilTile !== undefined) return renderer._pencilTile;
    if (typeof document === 'undefined') {
        renderer._pencilTile = null;
        return null;
    }
    const TS = 128;
    const tile = document.createElement('canvas');
    tile.width = TS; tile.height = TS;
    const tc = tile.getContext('2d');
    if (tc) {
        // TWO OCTAVES. Paper has a fine tooth AND a coarser
        // unevenness, and a single per-pixel noise gives only the
        // first - it reads as film grain, which stays flat and
        // uniform however strong it is pushed. The low-frequency
        // layer is what makes it look like a sheet of paper: broad
        // patches take slightly more pigment than their neighbours.
        // Wrapped sampling keeps the tile seamless when repeated.
        // Value noise on a wrapping grid, so the tile repeats
        // seamlessly. Grain is built from OCTAVES rather than
        // per-pixel randomness: independent noise at every pixel is
        // film static - it has no scale, so pushing it harder just
        // makes it louder, never more paper-like. Tooth is a
        // clustered thing, a couple of pixels across.
        const lerp = (a, b, t) => a + (b - a) * t;
        const smooth = (t) => t * t * (3 - 2 * t);
        // Seeded locally so the tile stays identical regardless of mount order
        // or external calls to Math.random().
        let rngState = 0x12345678;
        const nextRand = () => {
            rngState = (Math.imul(1664525, rngState) + 1013904223) >>> 0;
            return rngState / 4294967296;
        };
        const mkOctave = (G) => {
            const g = new Float32Array(G * G);
            for (let i = 0; i < G * G; i++) g[i] = nextRand();
            return (x, y) => {
                const gx = (x / TS) * G;
                const gy = (y / TS) * G;
                const x0 = Math.floor(gx);
                const y0 = Math.floor(gy);
                const fx = smooth(gx - x0);
                const fy = smooth(gy - y0);
                const ix = (a, b2) => g[((b2 % G) + G) % G * G
                    + ((a % G) + G) % G];
                return lerp(lerp(ix(x0, y0), ix(x0 + 1, y0), fx),
                    lerp(ix(x0, y0 + 1), ix(x0 + 1, y0 + 1), fx), fy);
            };
        };
        const mottleAt = mkOctave(8);    // broad paper unevenness
        const toothAt = mkOctave(44);    // ~3 px clusters: the tooth
        const gritAt = mkOctave(96);     // just enough bite on top
        const im = tc.createImageData(TS, TS);
        for (let y = 0; y < TS; y++) {
            for (let x = 0; x < TS; x++) {
                const i = y * TS + x;
                const tooth = toothAt(x, y) - 0.5;
                const grit = gritAt(x, y) - 0.5;
                const mott = mottleAt(x, y) - 0.5;
                let v = 232 + tooth * PENCIL_TOOTH
                    + grit * PENCIL_GRIT + mott * PENCIL_MOTTLE;
                v = v < 120 ? 120 : (v > 255 ? 255 : v);
                im.data[i * 4] = v;
                im.data[i * 4 + 1] = v;
                im.data[i * 4 + 2] = v - 3;   // faintly warm
                im.data[i * 4 + 3] = 255;
            }
        }
        tc.putImageData(im, 0, 0);
        renderer._pencilTile = tile;
    } else {
        // cache the failure too, or every frame retries the build
        renderer._pencilTile = null;
    }
    return renderer._pencilTile;
}

function _rdMapSheetSides(sheetLocal, rotated, n, sec, ringWrap) {
    if (!sheetLocal) return null;
    const sheetSides = new Array(n).fill(null);
    const fr = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const atRot = (k) => rotated[k];
    for (let i = 0; i < n; i++) {
        const o = i * 3;
        const lx = sheetLocal[o], ly = sheetLocal[o + 1], lz = sheetLocal[o + 2];
        if (!lx && !ly && !lz) continue;
        if (!localFrame(atRot, n, i, fr, ringWrap ? ringWrap[i] : null)) continue;
        const x = fr[0] * lx + fr[3] * ly + fr[6] * lz;
        const y = fr[1] * lx + fr[4] * ly + fr[7] * lz;
        const z = fr[2] * lx + fr[5] * ly + fr[8] * lz;
        const l = len3(x, y, z);
        if (l > 1e-9) sheetSides[i] = [x / l, y / l, z / l];
    }
    for (let i = 0; i < n; i++) {
        if (sheetSides[i] || sec[i] !== 'E') continue;
        const wf = ringWrap ? ringWrap[i] : null;
        let src = null;
        for (let dirPass = 0; dirPass < 2 && !src; dirPass++) {
            const dir = dirPass === 0 ? -1 : 1;
            let j = i;
            for (let d = 0; d < 6 && !src; d++) {
                const k = wf ? wf(j + dir) : j + dir;
                if (k < 0 || k >= n || sec[k] !== 'E') break;
                j = k;
                if (sheetSides[j]) src = sheetSides[j];
            }
        }
        if (!src) continue;
        const a = rotated[wf ? wf(i - 1) : (i > 0 ? i - 1 : 0)];
        const b = rotated[wf ? wf(i + 1) : (i + 1 < n ? i + 1 : n - 1)];
        let tx = b.x - a.x, ty = b.y - a.y, tz = b.z - a.z;
        const tl = len3(tx, ty, tz);
        if (tl < 1e-9) continue;
        tx /= tl; ty /= tl; tz /= tl;
        const dp = src[0] * tx + src[1] * ty + src[2] * tz;
        const ox = src[0] - dp * tx, oy = src[1] - dp * ty, oz = src[2] - dp * tz;
        const ol = len3(ox, oy, oz);
        if (ol > 1e-9) sheetSides[i] = [ox / ol, oy / ol, oz / ol];
    }
    return sheetSides;
}

function _rdProjectSheets(sheet, sheetProject, basePos, rotated, n, ringWrap) {
    if (!sheet || !(sheetProject > 0.001)) return basePos;
    const out = new Array(n);
    const fr3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const atRot = (k) => rotated[k];
    for (let i = 0; i < n; i++) {
        const p = rotated[i];
        if (!sheet.onSheet[i] || !localFrame(atRot, n, i, fr3, ringWrap ? ringWrap[i] : null)) {
            out[i] = p;
            continue;
        }
        const o = i * 3;
        const lx = sheet.flatLocal[o] * sheetProject;
        const ly = sheet.flatLocal[o + 1] * sheetProject;
        const lz = sheet.flatLocal[o + 2] * sheetProject;
        out[i] = {
            x: p.x + fr3[0] * lx + fr3[3] * ly + fr3[6] * lz,
            y: p.y + fr3[1] * lx + fr3[4] * ly + fr3[7] * lz,
            z: p.z + fr3[2] * lx + fr3[5] * ly + fr3[8] * lz,
        };
    }
    return out;
}

function _rdFlattenSheets(sheetFlat, sec, basePos, rotated, n, positionTypes, runs, runClose) {
    if (!(sheetFlat > 0.001) || !sec) return basePos;
    let hasE = false;
    for (let i = 0; i < n; i++) {
        if (sec[i] === 'E' && (!positionTypes || positionTypes[i] === 'P')) { hasE = true; break; }
    }
    if (!hasE) return basePos;
    const runHi = new Int32Array(n).fill(-1);
    for (let r = 0; r < runs.length; r++) {
        const rp = runs[r];
        for (let i = rp[0]; i <= rp[1] && i < n; i++) runHi[i] = rp[1];
    }
    const posArr = basePos.slice();
    const onRing = new Int32Array(n).fill(-1);
    for (let r = 0; r < runs.length; r++) {
        if (runClose[r] < 0) continue;
        for (let i = runs[r][0]; i <= runs[r][1] && i < n; i++) onRing[i] = r;
    }
    const doneE = new Uint8Array(n);
    const idxs = [];
    for (let a = 0; a < n; a++) {
        if (doneE[a] || (positionTypes && positionTypes[a] !== 'P') || sec[a] !== 'E') continue;
        let st = a;
        for (;;) {
            const rr = onRing[st];
            const q = (rr >= 0 && st === runs[rr][0]) ? runs[rr][1] : st - 1;
            if (q < 0 || q === a) break;
            if ((positionTypes && positionTypes[q] !== 'P') || sec[q] !== 'E' || runHi[q] !== runHi[st]) break;
            st = q;
        }
        idxs.length = 0;
        idxs.push(st);
        doneE[st] = 1;
        for (;;) {
            const prev = idxs[idxs.length - 1];
            const rr = onRing[prev];
            const q = (rr >= 0 && prev === runs[rr][1]) ? runs[rr][0] : (prev + 1 < n ? prev + 1 : -1);
            if (q < 0 || q === st) break;
            if ((positionTypes && positionTypes[q] !== 'P') || sec[q] !== 'E' || runHi[q] !== runHi[st]) break;
            idxs.push(q);
            doneE[q] = 1;
        }
        const b = idxs[idxs.length - 1];
        if (idxs.length >= 3) {
            const len = idxs.length;
            const pvE = new Float64Array(len * 3);
            for (let q = 0; q < len; q++) {
                const j = idxs[q], k = q * 3, rv = rotated[j];
                pvE[k] = rv.x; pvE[k + 1] = rv.y; pvE[k + 2] = rv.z;
            }
            const tmpE = new Float64Array(len * 3);
            for (let c2 = 0; c2 < SHEET_FLAT_CYCLES; c2++) {
                for (let q = 1; q + 1 < len; q++) {
                    const k = q * 3;
                    tmpE[k] = (pvE[k - 3] + pvE[k] + pvE[k + 3]) / 3;
                    tmpE[k + 1] = (pvE[k - 2] + pvE[k + 1] + pvE[k + 4]) / 3;
                    tmpE[k + 2] = (pvE[k - 1] + pvE[k + 2] + pvE[k + 5]) / 3;
                }
                for (let q = 1; q + 1 < len; q++) {
                    const k = q * 3;
                    pvE[k] = tmpE[k]; pvE[k + 1] = tmpE[k + 1]; pvE[k + 2] = tmpE[k + 2];
                }
            }
            const w = Math.min(1, sheetFlat);
            for (let q = 1; q < len - 1; q++) {
                const j = idxs[q], k = q * 3;
                const v = rotated[j], p = posArr[j];
                posArr[j] = {
                    x: p.x + (pvE[k] - v.x) * w,
                    y: p.y + (pvE[k + 1] - v.y) * w,
                    z: p.z + (pvE[k + 2] - v.z) * w,
                };
            }
        }
        if (b > a) a = b;
    }
    return posArr;
}

// ------------------------------------------------------------------------
// Main entry, called by Pseudo3DRenderer._renderToContext when
// style === 'cartoon'. `colors` is the per-segment color array the main
// pipeline already computed (respects the full 5-level color hierarchy).
// ------------------------------------------------------------------------
function _rdPaceAnim(anim, rotated, n) {
    const sm = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
        let sx = 0, sy = 0, sz = 0, cnt = 0;
        for (let j = i - PACE_SMOOTH; j <= i + PACE_SMOOTH; j++) {
            const q = rotated[j < 0 ? 0 : (j >= n ? n - 1 : j)];
            if (!q) continue;
            sx += q.x; sy += q.y; sz += q.z; cnt++;
        }
        if (!cnt) cnt = 1;
        sm[i * 3] = sx / cnt; sm[i * 3 + 1] = sy / cnt; sm[i * 3 + 2] = sz / cnt;
    }
    const cum = new Float64Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
        let ang = 0;
        if (i > 0 && i + 1 < n) {
            const ux = sm[i * 3] - sm[(i - 1) * 3];
            const uy = sm[i * 3 + 1] - sm[(i - 1) * 3 + 1];
            const uz = sm[i * 3 + 2] - sm[(i - 1) * 3 + 2];
            const vx = sm[(i + 1) * 3] - sm[i * 3];
            const vy = sm[(i + 1) * 3 + 1] - sm[i * 3 + 1];
            const vz = sm[(i + 1) * 3 + 2] - sm[i * 3 + 2];
            const lu = Math.sqrt(ux * ux + uy * uy + uz * uz);
            const lv = Math.sqrt(vx * vx + vy * vy + vz * vz);
            if (lu > 0.05 && lv > 0.05 && lu < PACE_BREAK_A && lv < PACE_BREAK_A) {
                const d = (ux * vx + uy * vy + uz * vz) / (lu * lv);
                ang = Math.acos(Math.max(-1, Math.min(1, d)));
            }
        }
        acc += PACE_FLOOR + PACE_CURVE * (ang / Math.PI);
        cum[i] = acc;
    }
    const paceU = (f) => {
        if (!(f > 0)) return 0;
        if (f >= 1 || acc <= 0 || n < 2) return 1;
        const want = f * acc;
        let lo = 0, hi = n - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (cum[mid] < want) lo = mid + 1; else hi = mid;
        }
        const prev = lo > 0 ? cum[lo - 1] : 0;
        const frac = cum[lo] > prev ? (want - prev) / (cum[lo] - prev) : 0;
        return Math.min(1, (lo + frac) / (n - 1));
    };
    return { sketch: paceU(anim.sketch), wash: paceU(anim.wash) };
}

const _hx = new Float64Array(8);
const _hy = new Float64Array(8);
const _idx8 = [0, 1, 2, 3, 4, 5, 6, 7];
const _hull = [];
const _v0 = new Float64Array(4);
const _v1 = new Float64Array(4);

function _rdEmitSlabInk(inkCurves, pxScale, Lp, Lm, Rp, Rm, oN, oB, oK, col, selFlag, gs0In, outerOnly, isBackbone) {
    const nsF = Lp.length;
    const nSeg = Math.max(0, nsF - 1);
    const curves = [Lp, Lm, Rp, Rm];
    const v0Arr = new Array(nSeg);
    const v1Arr = new Array(nSeg);
    const v2Arr = new Array(nSeg);
    const v3Arr = new Array(nSeg);
    const visC = [v0Arr, v1Arr, v2Arr, v3Arr];
    const hx = _hx, hy = _hy;
    const TOL2 = (1.5 * pxScale) * (1.5 * pxScale);
    const CE = 0.25;
    let any0 = false, any1 = false, any2 = false, any3 = false;
    for (let s = 0; s < nSeg; s++) {
        const nMid = (oN[s] + oN[s + 1]) / 2;
        const bMid2 = (oB[s] + oB[s + 1]) / 2;
        const kMid = (oK[s] + oK[s + 1]) / 2;
        const topOuter = bMid2 > CE && kMid <= 0.15;
        const botOuter = bMid2 < -CE && kMid >= -0.15;
        let vis0 = nMid > CE || topOuter;
        let vis1 = nMid > CE || botOuter;
        let vis2 = nMid < -CE || topOuter;
        let vis3 = nMid < -CE || botOuter;
        const p0x = Lp[s][0], p0y = Lp[s][1], p1x = Lp[s + 1][0], p1y = Lp[s + 1][1];
        const p2x = Lm[s][0], p2y = Lm[s][1], p3x = Lm[s + 1][0], p3y = Lm[s + 1][1];
        const p4x = Rp[s][0], p4y = Rp[s][1], p5x = Rp[s + 1][0], p5y = Rp[s + 1][1];
        const p6x = Rm[s][0], p6y = Rm[s][1], p7x = Rm[s + 1][0], p7y = Rm[s + 1][1];
        let allow0 = true, allow1 = true, allow2 = true, allow3 = true;
        if (outerOnly) {
            const perpX = ((p0y + p2y + p4y + p6y) - (p1y + p3y + p5y + p7y)) / 4;
            const perpY = ((p1x + p3x + p5x + p7x) - (p0x + p2x + p4x + p6x)) / 4;
            if (perpX * perpX + perpY * perpY > 1e-4) {
                const a0 = p0x * perpX + p0y * perpY, b0 = p1x * perpX + p1y * perpY;
                const a1 = p2x * perpX + p2y * perpY, b1 = p3x * perpX + p3y * perpY;
                const a2 = p4x * perpX + p4y * perpY, b2 = p5x * perpX + p5y * perpY;
                const a3 = p6x * perpX + p6y * perpY, b3 = p7x * perpX + p7y * perpY;
                let hi0 = a0, lo0 = a0;
                if (a1 > hi0) hi0 = a1; if (a1 < lo0) lo0 = a1;
                if (a2 > hi0) hi0 = a2; if (a2 < lo0) lo0 = a2;
                if (a3 > hi0) hi0 = a3; if (a3 < lo0) lo0 = a3;
                let hi1 = b0, lo1 = b0;
                if (b1 > hi1) hi1 = b1; if (b1 < lo1) lo1 = b1;
                if (b2 > hi1) hi1 = b2; if (b2 < lo1) lo1 = b2;
                if (b3 > hi1) hi1 = b3; if (b3 < lo1) lo1 = b3;
                allow0 = (a0 >= hi0 || b0 >= hi1 || a0 <= lo0 || b0 <= lo1);
                allow1 = (a1 >= hi0 || b1 >= hi1 || a1 <= lo0 || b1 <= lo1);
                allow2 = (a2 >= hi0 || b2 >= hi1 || a2 <= lo0 || b2 <= lo1);
                allow3 = (a3 >= hi0 || b3 >= hi1 || a3 <= lo0 || b3 <= lo1);
                if (!allow0) vis0 = false;
                if (!allow1) vis1 = false;
                if (!allow2) vis2 = false;
                if (!allow3) vis3 = false;
            }
        }
        const needHull = (allow0 && !vis0) || (allow1 && !vis1) || (allow2 && !vis2) || (allow3 && !vis3);
        if (needHull) {
            hx[0] = p0x; hy[0] = p0y; hx[1] = p1x; hy[1] = p1y;
            hx[2] = p2x; hy[2] = p2y; hx[3] = p3x; hy[3] = p3y;
            hx[4] = p4x; hy[4] = p4y; hx[5] = p5x; hy[5] = p5y;
            hx[6] = p6x; hy[6] = p6y; hx[7] = p7x; hy[7] = p7y;
            const idx = _idx8;
            for (let i = 1; i < 8; i++) {
                const key = idx[i], kx = hx[key], ky = hy[key];
                let j = i - 1;
                while (j >= 0) {
                    const ik = idx[j], dx = hx[ik] - kx;
                    if (dx > 0 || (dx === 0 && hy[ik] > ky)) { idx[j + 1] = ik; j--; }
                    else break;
                }
                idx[j + 1] = key;
            }
            const hull = _hull;
            hull.length = 0;
            for (let ii = 0; ii < 8; ii++) {
                const iP = idx[ii];
                while (hull.length >= 2) {
                    const a = hull[hull.length - 2], b = hull[hull.length - 1];
                    if ((hx[b] - hx[a]) * (hy[iP] - hy[a]) - (hy[b] - hy[a]) * (hx[iP] - hx[a]) <= 0) hull.pop();
                    else break;
                }
                hull.push(iP);
            }
            const lower = hull.length + 1;
            for (let k = 6; k >= 0; k--) {
                const iP = idx[k];
                while (hull.length >= lower) {
                    const a = hull[hull.length - 2], b = hull[hull.length - 1];
                    if ((hx[b] - hx[a]) * (hy[iP] - hy[a]) - (hy[b] - hy[a]) * (hx[iP] - hx[a]) <= 0) hull.pop();
                    else break;
                }
                hull.push(iP);
            }
            hull.pop();
            const hLen = hull.length;
            for (let c8 = 0; c8 < 8; c8++) {
                const ci = c8 >> 1;
                if (ci === 0 ? (!allow0 || vis0) : (ci === 1 ? (!allow1 || vis1) : (ci === 2 ? (!allow2 || vis2) : (!allow3 || vis3)))) {
                    continue;
                }
                const px = hx[c8], py = hy[c8];
                let on = false;
                for (let h = 0; h < hLen && !on; h++) {
                    const a = hull[h];
                    if (a === c8) { on = true; break; }
                    const b = hull[(h + 1) % hLen];
                    const abx = hx[b] - hx[a], aby = hy[b] - hy[a];
                    const L2 = abx * abx + aby * aby;
                    let t = L2 > 1e-9 ? ((px - hx[a]) * abx + (py - hy[a]) * aby) / L2 : 0;
                    if (t < 0) t = 0; else if (t > 1) t = 1;
                    const ex = hx[a] + t * abx - px, ey = hy[a] + t * aby - py;
                    if (ex * ex + ey * ey <= TOL2) on = true;
                }
                if (on) {
                    if (ci === 0) vis0 = true;
                    else if (ci === 1) vis1 = true;
                    else if (ci === 2) vis2 = true;
                    else vis3 = true;
                }
            }
        }
        v0Arr[s] = vis0; if (vis0) any0 = true;
        v1Arr[s] = vis1; if (vis1) any1 = true;
        v2Arr[s] = vis2; if (vis2) any2 = true;
        v3Arr[s] = vis3; if (vis3) any3 = true;
    }
    const anyFlags = [any0, any1, any2, any3];
    const gsStep = 1 / Math.max(1, nsF - 1);
    for (let c = 0; c < 4; c++) {
        if (anyFlags[c]) {
            inkCurves.push({
                id: inkCurves.length,
                pts: curves[c],
                vis: visC[c],
                sel: selFlag,
                gs0: gs0In,
                gsStep,
                bb: isBackbone ? 1 : 0,
                c: col,
            });
        }
    }
}

function _rdOneSided(naPos, j, dir) {
    const p0 = naPos[j], pa = naPos[j + dir], pb = naPos[j + 2 * dir], pc = naPos[j + 3 * dir];
    const dpx0 = pa.x - p0.x, dpx1 = pb.x - p0.x, dpx2 = pc.x - p0.x;
    const dpy0 = pa.y - p0.y, dpy1 = pb.y - p0.y, dpy2 = pc.y - p0.y;
    const dpz0 = pa.z - p0.z, dpz1 = pb.z - p0.z, dpz2 = pc.z - p0.z;
    const tx = dir * (HT1_A * dpx0 + HT1_B * dpx1 + HT1_C * dpx2);
    const ty = dir * (HT1_A * dpy0 + HT1_B * dpy1 + HT1_C * dpy2);
    const tz = dir * (HT1_A * dpz0 + HT1_B * dpz1 + HT1_C * dpz2);
    const kx = HK1_A * dpx0 + HK1_B * dpx1 + HK1_C * dpx2;
    const ky = HK1_A * dpy0 + HK1_B * dpy1 + HK1_C * dpy2;
    const kz = HK1_A * dpz0 + HK1_B * dpz1 + HK1_C * dpz2;
    const sx = ty * kz - tz * ky;
    const sy = tz * kx - tx * kz;
    const sz = tx * ky - ty * kx;
    const m = Math.sqrt(sx * sx + sy * sy + sz * sz);
    if (m < 1e-9) return null;
    return [sx / m, sy / m, sz / m];
}

function _rdSideOf(naPos, i, lo, hi, cyc) {
    if (!cyc && i - 1 < lo && i + 3 <= hi) return _rdOneSided(naPos, i, 1);
    if (!cyc && i + 1 > hi && i - 3 >= lo) return _rdOneSided(naPos, i, -1);
    const a = naPos[i - 1 < lo ? (cyc ? hi : lo) : i - 1];
    const b = naPos[i];
    const c = naPos[i + 1 > hi ? (cyc ? lo : hi) : i + 1];
    const tx = c.x - a.x, ty = c.y - a.y, tz = c.z - a.z;
    const kx = a.x + c.x - 2 * b.x, ky = a.y + c.y - 2 * b.y, kz = a.z + c.z - 2 * b.z;
    const sx = ty * kz - tz * ky;
    const sy = tz * kx - tx * kz;
    const sz = tx * ky - ty * kx;
    const m = Math.sqrt(sx * sx + sy * sy + sz * sz);
    if (m < 1e-9) return null;
    return [sx / m, sy / m, sz / m];
}

return {
    paperTile,
    _rdMapSheetSides,
    _rdProjectSheets,
    _rdFlattenSheets,
    _rdPaceAnim,
    _rdEmitSlabInk,
    _rdOneSided,
    _rdSideOf,
};
}

window.py2dmolCartoonHelpers = createCartoonHelpers;
})();
