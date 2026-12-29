// ============================================================================
// src/cartoon/geom_sticks.js
// --------------------------
// Ligand/sidechain stick geometry builder (mergeBondRuns + drawSticks)
// extracted from src/cartoon/geom.js.
// Loaded before src/cartoon/geom.js; registers window.py2dmolCartoonSticks.
// ============================================================================
(function () {
'use strict';

function createCartoonSticks(host) {
const {
    CONTACT_WIDTH, SC_FLUSH_EPS, STICK_FLAT_PX, STICK_HW, LIGHT, SS,
    len2, len3, loneAtomRadiusA, ringTables, effectiveStickScale,
    sectionIsFlat, stickHalfThickness,
} = host;

function isSidechainAtom(scMap, i) {
    return !!(scMap && scMap.has(i));
}
function bondTouchesSidechain(scMap, a, b) {
    return !!(scMap && (scMap.has(a) || scMap.has(b)));
}
function bondMeetsBackbone(scMap, a, b) {
    if (!scMap) return false;
    return scMap.has(a) !== scMap.has(b);
}

const CONTACT_SEG_A = 2.0;
const CONTACT_SEG_MAX = 24;
const CONTACT_TUBE_R = 0.5;

let SEG_SCRATCH = new Float64Array(16);
let SEG_SCRATCH_L = new Float64Array(16);
const MITRE_FWD = [1, 2];
const MITRE_BACK = [0, 3];
const SQ_U = [1, 1, -1, -1];
const SQ_V = [1, -1, -1, 1];
const STICK_FACES_FLAT = [{ q: [0, 1, 5, 4], ax: 0, sgn: 1, two: true }];
const STICK_EDGES_FLAT = [
    { a: 0, b: 1, f0: 0, f1: 0, end: 0 },
    { a: 4, b: 5, f0: 0, f1: 0, end: 1 },
    { a: 1, b: 5, f0: 0, f1: 0, end: -1 },
    { a: 0, b: 4, f0: 0, f1: 0, end: -1 },
];
const STICK_SURF_MAP = [7, 8, 9, 10, 4, 5];

function mergeBondRuns(S) {
    const { renderer, prims, rotated, project, persp, fl,
            bondList, deg, inc, at,
            stickBox, stickFrame, stickHT, stickHW, stickIsFlat, registerJoint,
            frameProbe } = S;

    const sameStyle = (p, q) => p.w === q.w && p.flat === q.flat
        && p.sel === q.sel && p.c.r === q.c.r && p.c.g === q.c.g
        && p.c.b === q.c.b;
    const used = new Set();
    // Extend from `bd` away from atom `from`, while the far atom has
    // exactly two bonds and the next one matches.
    const walk = (bd, from, pts, idxs) => {
        let cur = bd;
        let at2 = (cur.a === from) ? cur.b : cur.a;
        for (;;) {
            if ((deg.get(at2) || 0) !== 2) break;
            const next = (inc.get(at2) || []).find((o) => o !== cur
                && !used.has(o) && sameStyle(o, cur));
            if (!next) break;
            used.add(next);
            const far = (next.a === at2) ? next.b : next.a;
            pts.push((next.a === at2) ? next.B : next.A);
            idxs.push(far);
            cur = next;
            at2 = far;
        }
        return at2;
    };
    // --- MITRED JUNCTIONS ------------------------------------------
    // Two legs meeting at an atom share the corner where their facing
    // side faces cross, at d = h*cot(theta/2) along each of them. The
    // corners bound each leg's end - which is why a mitred end is a
    // trapezoid and not a square - and for three or more legs they also
    // bound the polygon left in the middle, which is filled above and
    // below to close the joint.
    //
    // This is exact for legs that SHARE A PLANE and undefined for legs
    // that do not: a tetrahedral centre has no plane, so there is no
    // above and below to fill. So it runs only there. Everywhere else
    // the boxes run to the atom and overlap, which needs no geometry
    // and cannot be wrong. tests/junction_math.py has the derivation.
    for (const bd of bondList) {
        if (!bd.flat) bd.fr = stickFrame(bd);
    }
    // which atoms the mitre actually solved: the run pass below may
    // carry a path THROUGH any junction it did not
    const mitredAtoms = new Set();
    const jTopoKey = typeof renderer._topologyKey === 'function'
        ? renderer._topologyKey() : null;
    if (!renderer._junctionTopo || renderer._junctionTopoKey !== jTopoKey) {
        renderer._junctionTopo = jTopoKey ? new Map() : null;
        renderer._junctionTopoKey = jTopoKey;
    }
    const jTopo = renderer._junctionTopo;
    for (const [atom, arr] of inc) {
        // A WALK, NOT A `filter`: this runs for every atom that carries a
        // bond, and the predicate is two property reads.
        let legs = [];
        for (let li = 0; li < arr.length; li++) {
            const b = arr[li];
            if (!b.flat && b.fr) legs.push(b);
        }
        // Three legs or more. An atom with exactly two is the interior
        // of a linear run and belongs to the sweep below, which joins it
        // without pinning its roll; mitring it here as well would put
        // the twist straight back in.
        if (legs.length < 3) continue;
        const pA = at(atom) || rotated[atom];
        if (!pA) continue;
        // each leg's direction AWAY from this atom
        const dirAll = legs.map((bd) => {
            const s = (bd.a === atom) ? 1 : -1;
            return [bd.fr.t[0] * s, bd.fr.t[1] * s, bd.fr.t[2] * s];
        });
        let dir = dirAll;
        // INVARIANT: A TETRAHEDRAL CENTRE IS THREE LEGS PLUS ONE.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l124-a-tetrahedral-centre-is-thre
        let collarBd = null;
        let collarDir = null;
        let forcedAx = null;
        // INVARIANT: ONLY WHERE THE MITRE CANNOT REACH. A PLANAR four-way - a
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l129-only-where-the-mitre-cannot-reach-a-planar-four-
        let hasPlane = false;
        const cachedJ = (legs.length === 4 && jTopo) ? jTopo.get(atom) : null;
        if (cachedJ) {
            if (cachedJ.mode === 'none') continue;
            if (cachedJ.mode === 'planar') {
                hasPlane = true;
            } else if (cachedJ.mode === 'collar') {
                let k = -1;
                for (let i2 = 0; i2 < 4; i2++) {
                    const far = (legs[i2].a === atom) ? legs[i2].b : legs[i2].a;
                    if (far === cachedJ.far) { k = i2; break; }
                }
                if (k >= 0) {
                    let sx = 0; let sy = 0; let sz = 0;
                    for (let i2 = 0; i2 < 4; i2++) {
                        if (i2 === k) continue;
                        sx += dirAll[i2][0]; sy += dirAll[i2][1]; sz += dirAll[i2][2];
                    }
                    const sl = len3(sx, sy, sz);
                    if (sl > 1e-6) {
                        collarBd = legs[k];
                        collarDir = dirAll[k];
                        legs = legs.filter((_, i2) => i2 !== k);
                        dir = dirAll.filter((_, i2) => i2 !== k);
                        forcedAx = [sx / sl, sy / sl, sz / sl];
                    }
                }
            }
        } else if (legs.length === 4) {
            let px = 0; let py = 0; let pz = 0;
            for (let i2 = 0; i2 < dirAll.length; i2++) {
                for (let j2 = i2 + 1; j2 < dirAll.length; j2++) {
                    let cx = dirAll[i2][1] * dirAll[j2][2] - dirAll[i2][2] * dirAll[j2][1];
                    let cy = dirAll[i2][2] * dirAll[j2][0] - dirAll[i2][0] * dirAll[j2][2];
                    let cz = dirAll[i2][0] * dirAll[j2][1] - dirAll[i2][1] * dirAll[j2][0];
                    if (px * cx + py * cy + pz * cz < 0) { cx = -cx; cy = -cy; cz = -cz; }
                    px += cx; py += cy; pz += cz;
                }
            }
            const pl = len3(px, py, pz);
            if (pl > 1e-6) {
                let tilt = 0;
                for (const d of dirAll) {
                    tilt = Math.max(tilt, Math.abs(
                        (d[0] * px + d[1] * py + d[2] * pz) / pl));
                }
                if (tilt < 0.50) hasPlane = true;
            }
        }
        if (legs.length === 4 && !hasPlane && !collarBd) {
            // INVARIANT: WHICH LEG TO LEAVE OUT IS A PROPERTY OF THE MOLECULE, and
            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l188-which-leg-to-leave-out-is-a-property-of-the-mole
            const cand = [];
            for (let k = 0; k < 4; k++) {
                let sx = 0; let sy = 0; let sz = 0;
                for (let i2 = 0; i2 < 4; i2++) {
                    if (i2 === k) continue;
                    sx += dirAll[i2][0]; sy += dirAll[i2][1]; sz += dirAll[i2][2];
                }
                const sl = len3(sx, sy, sz);
                if (sl < 1e-6) continue;
                const a3 = [sx / sl, sy / sl, sz / sl];
                // want the omitted leg to point back ALONG the axis
                const dt = -(dirAll[k][0] * a3[0] + dirAll[k][1] * a3[1]
                    + dirAll[k][2] * a3[2]);
                const far = (legs[k].a === atom) ? legs[k].b : legs[k].a;
                cand.push({ k, dt, a3, far });
            }
            let bestK = -1; let bestDot = -2; let bestAx = null; let bestFar = -1;
            if (cand.length) {
                let top = -2;
                for (const c of cand) if (c.dt > top) top = c.dt;
                let pick = null;
                for (const c of cand) {
                    if (c.dt < top - 1e-3) continue;
                    if (!pick || c.far < pick.far) pick = c;
                }
                bestK = pick.k; bestDot = top; bestAx = pick.a3; bestFar = pick.far;
            }
            // cos 40 deg: past that the leg is not leaving down the hole
            // and the collar would have to double back on itself
            if (bestK >= 0 && bestDot > 0.766) {
                collarBd = legs[bestK];
                collarDir = dirAll[bestK];
                legs = legs.filter((_, i2) => i2 !== bestK);
                dir = dirAll.filter((_, i2) => i2 !== bestK);
                forcedAx = bestAx;
                if (jTopo) jTopo.set(atom, { mode: 'collar', far: bestFar });
            } else if (jTopo) {
                jTopo.set(atom, { mode: 'none' });
            }
        } else if (legs.length === 4 && hasPlane && jTopo && !cachedJ) {
            jTopo.set(atom, { mode: 'planar' });
        }
        // INVARIANT: THE LEGS STOP WHERE THEY MEET, AND A POLYGON FILLS THE REST.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l254-the-legs-stop-where-they-mee
        let ax = forcedAx;
        if (!ax) {
            let nx3 = 0; let ny3 = 0; let nz3 = 0;
            for (let i2 = 0; i2 < dir.length; i2++) {
                for (let j2 = i2 + 1; j2 < dir.length; j2++) {
                    let cx = dir[i2][1] * dir[j2][2] - dir[i2][2] * dir[j2][1];
                    let cy = dir[i2][2] * dir[j2][0] - dir[i2][0] * dir[j2][2];
                    let cz = dir[i2][0] * dir[j2][1] - dir[i2][1] * dir[j2][0];
                    // a plane has a normal, not a signed one: agree with
                    // the running sum before adding, or a symmetric
                    // centre cancels itself to nothing
                    if (nx3 * cx + ny3 * cy + nz3 * cz < 0) {
                        cx = -cx; cy = -cy; cz = -cz;
                    }
                    nx3 += cx; ny3 += cy; nz3 += cz;
                }
            }
            const nl3 = len3(nx3, ny3, nz3);
            if (nl3 > 1e-6) {
                const n3 = [nx3 / nl3, ny3 / nl3, nz3 / nl3];
                let tilt = 0;
                for (const d of dir) {
                    tilt = Math.max(tilt, Math.abs(d[0] * n3[0]
                        + d[1] * n3[1] + d[2] * n3[2]));
                }
                if (hasPlane || tilt < 0.50) ax = n3; // they share a plane
            }
            if (!ax) {                            // no plane: the apex
                let sx = 0; let sy = 0; let sz = 0;
                for (const d of dir) { sx += d[0]; sy += d[1]; sz += d[2]; }
                const sl = len3(sx, sy, sz);
                if (sl > 0.2) ax = [sx / sl, sy / sl, sz / sl];
            }
            if (!ax) continue;                    // collinear
        }
        // four or more legs must stand around that axis for the ring
        // below to walk them in order; a tetrahedral centre does not
        if (!collarBd && legs.length > 3 && !hasPlane) {
            let tilt = 0;
            for (const d of dir) {
                tilt = Math.max(tilt, Math.abs(d[0] * ax[0] + d[1] * ax[1]
                    + d[2] * ax[2]));
            }
            if (tilt > 0.50) continue;
        }
        let e1a = null;
        for (let i2 = 0; i2 < dir.length && !e1a; i2++) {
            const cx = ax[1] * dir[i2][2] - ax[2] * dir[i2][1];
            const cy = ax[2] * dir[i2][0] - ax[0] * dir[i2][2];
            const cz = ax[0] * dir[i2][1] - ax[1] * dir[i2][0];
            const cl = len3(cx, cy, cz);
            if (cl > 1e-6) e1a = [cx / cl, cy / cl, cz / cl];
        }
        if (!e1a) continue;
        const e2a = [ax[1] * e1a[2] - ax[2] * e1a[1],
            ax[2] * e1a[0] - ax[0] * e1a[2],
            ax[0] * e1a[1] - ax[1] * e1a[0]];
        // where each corner ray of each leg meets the nearest bisector
        const corner = []; const uOf = []; const ang = [];
        let cutOk = true;
        for (let i2 = 0; i2 < legs.length && cutOk; i2++) {
            const d = dir[i2];
            const dax = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2];
            let u = [ax[0] - d[0] * dax, ax[1] - d[1] * dax, ax[2] - d[2] * dax];
            let ul = len3(u[0], u[1], u[2]);
            if (ul < 1e-6) {
                const r = (Math.abs(d[2]) < 0.9) ? [0, 0, 1] : [1, 0, 0];
                const rd = r[0] * d[0] + r[1] * d[1] + r[2] * d[2];
                u = [r[0] - d[0] * rd, r[1] - d[1] * rd, r[2] - d[2] * rd];
                ul = len3(u[0], u[1], u[2]);
                if (ul < 1e-6) { cutOk = false; break; }
            }
            u = [u[0] / ul, u[1] / ul, u[2] / ul];
            const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2],
                d[0] * u[1] - d[1] * u[0]];
            const q = (legs[i2].a === atom) ? legs[i2].vb : legs[i2].va;
            const len = len3(q.x - pA.x, q.y - pA.y, q.z - pA.z);
            const four = [];
            for (let sq = 0; sq < 4; sq++) {
                const su = SQ_U[sq]; const sv = SQ_V[sq];
                const off = [u[0] * su * stickHT + v[0] * sv * stickHW,
                    u[1] * su * stickHT + v[1] * sv * stickHW,
                    u[2] * su * stickHT + v[2] * sv * stickHW];
                let t = 0;
                for (let j2 = 0; j2 < dir.length; j2++) {
                    if (i2 === j2) continue;
                    const nx3 = d[0] - dir[j2][0];
                    const ny3 = d[1] - dir[j2][1];
                    const nz3 = d[2] - dir[j2][2];
                    const den = d[0] * nx3 + d[1] * ny3 + d[2] * nz3;
                    if (Math.abs(den) < 1e-9) continue;
                    const tj = -(off[0] * nx3 + off[1] * ny3 + off[2] * nz3) / den;
                    if (tj > t) t = tj;
                }
                // INVARIANT: CLAMPED, NOT ABANDONED, BECAUSE THIS DECIDES TOPOLOGY.
                // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l378-clamped-not-abandoned-beca
                if (t > 0.35 * len) t = 0.35 * len;
                four.push([pA.x + d[0] * t + off[0], pA.y + d[1] * t + off[1],
                    pA.z + d[2] * t + off[2]]);
            }
            if (!cutOk) break;
            corner.push(four);
            uOf.push(u);
            ang.push(Math.atan2(
                d[0] * e2a[0] + d[1] * e2a[1] + d[2] * e2a[2],
                d[0] * e1a[0] + d[1] * e1a[1] + d[2] * e1a[2]));
        }
        if (!cutOk) continue;
        const ord = legs.map((_, i2) => i2).sort((x, y) => ang[x] - ang[y]);
        const kk = ord.length;
        // INVARIANT: NEIGHBOURS ARE SNAPPED TOGETHER.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l409-neighbours-are-snapped-toget
        const shareTop = []; const shareBot = [];
        for (let a2 = 0; a2 < kk; a2++) {
            const i2 = ord[a2]; const j2 = ord[(a2 + 1) % kk];
            // TOP THEN BOTTOM, by index. This was a literal holding two
            // triples of arrays, rebuilt for every pair of legs at every
            // junction, to iterate two corner indices each.
            for (let tb = 0; tb < 2; tb++) {
                const store = tb === 0 ? shareTop : shareBot;
                const bi = tb === 0 ? MITRE_FWD[0] : MITRE_FWD[1];
                const bj = tb === 0 ? MITRE_BACK[0] : MITRE_BACK[1];
                const mid = [(corner[i2][bi][0] + corner[j2][bj][0]) / 2,
                    (corner[i2][bi][1] + corner[j2][bj][1]) / 2,
                    (corner[i2][bi][2] + corner[j2][bj][2]) / 2];
                corner[i2][bi] = mid; corner[j2][bj] = mid;
                store.push(mid);
            }
        }
        // hand each leg its cut, in ITS OWN corner cycle
        for (let i2 = 0; i2 < legs.length; i2++) {
            const bd = legs[i2];
            const C4 = corner[i2];
            const quad = (bd.a === atom) ? C4 : [C4[1], C4[0], C4[3], C4[2]];
            mitredAtoms.add(atom);
            if (bd.a === atom) { bd.cut0 = quad; bd.roll0 = uOf[i2]; }
            else { bd.cut1 = quad; bd.roll1 = uOf[i2]; }
        }
        // and the hole each end is left with: one polygon through the
        // points the legs now share
        const emitEnd = (pts, nrm) => {
            if (pts.length < 3) return;
            const poly = [];
            for (const w of pts) {
                const q2 = project(w[0], w[1], w[2]);
                if (!q2) return;
                poly.push(q2);
            }
            let zs = 0;
            for (const q2 of poly) zs += q2[2];
            let nx = nrm[0]; let ny = nrm[1]; let nz = nrm[2];
            // INVARIANT: A SHEET'S JOINT IS SEEN FROM BOTH SIDES. ax's sign comes
            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l391-a-sheet-s-joint-is-seen-from-both-sides-ax-s-sig
            if (stickIsFlat) {
                let jx = 0; let jy = 0; let jz = 0;
                for (const w of pts) { jx += w[0]; jy += w[1]; jz += w[2]; }
                jx /= pts.length; jy /= pts.length; jz /= pts.length;
                let gx = 0; let gy = 0; let gz = 1;
                if (persp) {
                    gx = -jx; gy = -jy; gz = fl - jz;
                    const gm = len3(gx, gy, gz) || 1;
                    gx /= gm; gy /= gm; gz /= gm;
                }
                if (nx * gx + ny * gy + nz * gz < 0) {
                    nx = -nx; ny = -ny; nz = -nz;
                }
            }
            // THE JUNCTION IS AT AN ATOM, so it takes THAT atom's
            // colour. It used to take the whole bond's - legs[0].c -
            // which under element colouring is the segment's base
            // colour, so the triangle filling a three-way nitrogen came
            // out in the residue's colour with three blue legs meeting
            // in it. Which half belongs here is the same question the
            // stick faces answer: end `a` or end `b`.
            const jbd = legs[0];
            const jHalf = (jbd.halfC && jbd.halfC.a && jbd.halfC.b)
                ? (jbd.a === atom ? jbd.halfC.a : jbd.halfC.b) : null;
            prims.push({
                kind: 'joint', q: poly, z: zs / poly.length,
                // ...and the junction belongs to whatever the sticks meeting
                // in it belong to - it is welded against their end caps.
                sc: isSidechainAtom(renderer.sidechainMap, atom),
                c: jHalf || jbd.c, gs0: atom,
                ci: jbd.ci,
                half: jHalf ? (jbd.a === atom ? 1 : 2) : 0,
                nl: nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2],
                // same as the flat stick face above: at zero thickness
                // the junction polygon is emitted ONCE and oriented at
                // the eye, so its facing is the view's and not the
                // geometry's
                two: stickIsFlat,
                face: Math.abs(nz),
                // INVARIANT: AND A JUNCTION IS STATIONED ONLY WITH THE STICKS IT
                // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l440-and-a-junction-is-stationed-only-with-the-sticks
                pts: (frameProbe && isSidechainAtom(renderer.sidechainMap, atom))
                    ? pts.map((p) => [p[0], p[1], p[2]]) : undefined,
            });
            // set renderer._jointProbe = [] to collect the junction
            // fills: which way each one ended up facing is not visible
            // on the finished canvas, only in how it is lit
            if (renderer._jointProbe) {
                renderer._jointProbe.push({ at: atom, n: [nx, ny, nz] });
            }
        };
        // INVARIANT: THE COLLAR. The fourth leg leaves down the axis, through the bottom triangle, so that triangle is not filled: it is the far...
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l546-the-collar-the-fourth-leg-l
        let collared = false;
        if (collarBd && !stickIsFlat) {
            const d4 = collarDir;
            const d4ax = d4[0] * ax[0] + d4[1] * ax[1] + d4[2] * ax[2];
            let u4 = [ax[0] - d4[0] * d4ax, ax[1] - d4[1] * d4ax,
                ax[2] - d4[2] * d4ax];
            let u4l = len3(u4[0], u4[1], u4[2]);
            if (u4l < 1e-6) {
                // INVARIANT: THE FOURTH LEG LIES ON THE AXIS - which is the whole
                // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l468-the-fourth-leg-lies-on-the-axis-which-is-the-who
                const r = dir[0];
                const rd = r[0] * d4[0] + r[1] * d4[1] + r[2] * d4[2];
                u4 = [r[0] - d4[0] * rd, r[1] - d4[1] * rd, r[2] - d4[2] * rd];
                u4l = len3(u4[0], u4[1], u4[2]);
            }
            if (u4l > 1e-6) {
                u4 = [u4[0] / u4l, u4[1] / u4l, u4[2] / u4l];
                const v4 = [d4[1] * u4[2] - d4[2] * u4[1],
                    d4[2] * u4[0] - d4[0] * u4[2],
                    d4[0] * u4[1] - d4[1] * u4[0]];
                // ONE setback for the whole section, not one per corner:
                // the collar's near rim has to be a flat quad or the band
                // twists. Clear of all three legs, and clear of the
                // triangle it runs from.
                let t4 = 0;
                const sig4 = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
                for (const [su, sv] of sig4) {
                    const off = [u4[0] * su * stickHT + v4[0] * sv * stickHW,
                        u4[1] * su * stickHT + v4[1] * sv * stickHW,
                        u4[2] * su * stickHT + v4[2] * sv * stickHW];
                    for (let j2 = 0; j2 < dir.length; j2++) {
                        const nx3 = d4[0] - dir[j2][0];
                        const ny3 = d4[1] - dir[j2][1];
                        const nz3 = d4[2] - dir[j2][2];
                        const den = d4[0] * nx3 + d4[1] * ny3 + d4[2] * nz3;
                        if (Math.abs(den) < 1e-9) continue;
                        const tj = -(off[0] * nx3 + off[1] * ny3
                            + off[2] * nz3) / den;
                        if (tj > t4) t4 = tj;
                    }
                }
                for (const w of shareBot) {
                    const pr = (w[0] - pA.x) * d4[0] + (w[1] - pA.y) * d4[1]
                        + (w[2] - pA.z) * d4[2];
                    if (pr + 0.001 > t4) t4 = pr + 0.001;
                }
                const q4 = (collarBd.a === atom) ? collarBd.vb : collarBd.va;
                const len4 = len3(q4.x - pA.x, q4.y - pA.y, q4.z - pA.z);
                if (t4 > 0.35 * len4) t4 = 0.35 * len4;
                {
                    const sec4 = sig4.map(([su, sv]) => [
                        pA.x + d4[0] * t4 + u4[0] * su * stickHT
                            + v4[0] * sv * stickHW,
                        pA.y + d4[1] * t4 + u4[1] * su * stickHT
                            + v4[1] * sv * stickHW,
                        pA.z + d4[2] * t4 + u4[2] * su * stickHT
                            + v4[2] * sv * stickHW]);
                    const qq = (collarBd.a === atom) ? sec4
                        : [sec4[1], sec4[0], sec4[3], sec4[2]];
                    if (collarBd.a === atom) {
                        collarBd.cut0 = qq; collarBd.roll0 = u4;
                    } else {
                        collarBd.cut1 = qq; collarBd.roll1 = u4;
                    }
                    // stitch the two rings by angle about the leg
                    const cen = (ring) => {
                        let x = 0; let y = 0; let z = 0;
                        for (const w of ring) { x += w[0]; y += w[1]; z += w[2]; }
                        return [x / ring.length, y / ring.length, z / ring.length];
                    };
                    const cB = cen(shareBot); const c4 = cen(sec4);
                    let f1 = [shareBot[0][0] - cB[0], shareBot[0][1] - cB[1],
                        shareBot[0][2] - cB[2]];
                    const f1d = f1[0] * d4[0] + f1[1] * d4[1] + f1[2] * d4[2];
                    f1 = [f1[0] - d4[0] * f1d, f1[1] - d4[1] * f1d,
                        f1[2] - d4[2] * f1d];
                    const f1l = len3(f1[0], f1[1], f1[2]);
                    if (f1l > 1e-9) {
                        f1 = [f1[0] / f1l, f1[1] / f1l, f1[2] / f1l];
                        const f2 = [d4[1] * f1[2] - d4[2] * f1[1],
                            d4[2] * f1[0] - d4[0] * f1[2],
                            d4[0] * f1[1] - d4[1] * f1[0]];
                        const angOf = (w, c) => {
                            const rx = w[0] - c[0]; const ry = w[1] - c[1];
                            const rz = w[2] - c[2];
                            return Math.atan2(rx * f2[0] + ry * f2[1] + rz * f2[2],
                                rx * f1[0] + ry * f1[1] + rz * f1[2]);
                        };
                        const aA = shareBot.map((w) => angOf(w, cB));
                        const aB = sec4.map((w) => angOf(w, c4));
                        const A4 = shareBot.map((_, i2) => i2)
                            .sort((x, y) => aA[x] - aA[y]);
                        const TAU = Math.PI * 2;
                        const a0 = aA[A4[0]];
                        const nrm2 = (x) => {
                            let y = (x - a0) % TAU;
                            if (y < 0) y += TAU;
                            return y;
                        };
                        const B4 = sec4.map((_, i2) => i2)
                            .sort((x, y) => nrm2(aB[x]) - nrm2(aB[y]));
                        const na = A4.length; const nb = B4.length;
                        let i3 = 0; let j3 = 0;
                        const tris = [];
                        while (i3 < na || j3 < nb) {
                            const ai = A4[i3 % na]; const bj = B4[j3 % nb];
                            const an = A4[(i3 + 1) % na];
                            const bn = B4[(j3 + 1) % nb];
                            const da = (i3 < na) ? nrm2(aA[an]) : Infinity;
                            const db = (j3 < nb) ? nrm2(aB[bn]) : Infinity;
                            if (i3 < na && (j3 >= nb || da <= db)) {
                                tris.push([shareBot[ai], sec4[bj], shareBot[an]]);
                                i3++;
                            } else {
                                tris.push([sec4[bj], sec4[bn], shareBot[ai]]);
                                j3++;
                            }
                        }
                        for (const tri of tris) {
                            const e1t = [tri[1][0] - tri[0][0], tri[1][1] - tri[0][1],
                                tri[1][2] - tri[0][2]];
                            const e2t = [tri[2][0] - tri[0][0], tri[2][1] - tri[0][1],
                                tri[2][2] - tri[0][2]];
                            let nx4 = e1t[1] * e2t[2] - e1t[2] * e2t[1];
                            let ny4 = e1t[2] * e2t[0] - e1t[0] * e2t[2];
                            let nz4 = e1t[0] * e2t[1] - e1t[1] * e2t[0];
                            const nl4 = len3(nx4, ny4, nz4);
                            if (nl4 < 1e-12) continue;
                            nx4 /= nl4; ny4 /= nl4; nz4 /= nl4;
                            // outward = away from the leg's own axis
                            const tc = cen(tri);
                            let rx = tc[0] - pA.x; let ry = tc[1] - pA.y;
                            let rz = tc[2] - pA.z;
                            const rd = rx * d4[0] + ry * d4[1] + rz * d4[2];
                            rx -= d4[0] * rd; ry -= d4[1] * rd; rz -= d4[2] * rd;
                            if (nx4 * rx + ny4 * ry + nz4 * rz < 0) {
                                nx4 = -nx4; ny4 = -ny4; nz4 = -nz4;
                            }
                            emitEnd(tri, [nx4, ny4, nz4]);
                        }
                        collared = true;
                    }
                }
            }
        }
        // at zero thickness the two share polygons are the same points
        emitEnd(shareTop, ax);
        if (!stickIsFlat && !collared) {
            emitEnd(shareBot.slice().reverse(), [-ax[0], -ax[1], -ax[2]]);
        }
    }

    // INVARIANT: A LINEAR RUN IS MERGED, THE WAY A LOOP IS.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l721-a-linear-run-is-merged-the
    {
        const legsOf = (a) => (inc.get(a) || []).filter(
            (b) => !b.flat && b.fr);
        // INVARIANT: THE PATH THROUGH A THREE-WAY ATOM IS A TOPOLOGICAL QUESTION, not a geometric one.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l741-the-path-through-a-three-way
        const throughPair = new Map();
        for (const [atom, arr] of inc) {
            const legs = [];
        for (let li = 0; li < arr.length; li++) {
            const b = arr[li];
            if (!b.flat && b.fr) legs.push(b);
        }
            if (legs.length < 3 || mitredAtoms.has(atom)) continue;
            const far = (bd) => (bd.a === atom ? bd.b : bd.a);
            // shortest path between two neighbours with `atom` removed
            const hop = (from, to) => {
                const seen = new Set([atom, from]);
                let front = [from];
                for (let d = 1; d <= 12 && front.length; d++) {
                    const next = [];
                    for (const v of front) {
                        for (const nb of legsOf(v)) {
                            const w = (nb.a === v) ? nb.b : nb.a;
                            if (w === to) return d;
                            if (seen.has(w)) continue;
                            seen.add(w); next.push(w);
                        }
                    }
                    front = next;
                }
                return Infinity;
            };
            let best = Infinity; let bestPair = null; let ties = 0;
            for (let i = 0; i < 3; i++) {
                for (let j = i + 1; j < 3; j++) {
                    const d = hop(far(legs[i]), far(legs[j]));
                    if (d < best) { best = d; bestPair = [legs[i], legs[j]]; ties = 1; }
                    else if (d === best) ties++;
                }
            }
            if (bestPair && best < Infinity && ties === 1) {
                throughPair.set(atom, bestPair);
                continue;
            }
            // INVARIANT: NO CYCLE HERE: THE PATH IS THE TWO LEGS CARRYING MOST.
            // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l804-no-cycle-here-the-path-is-t
            const reach = (bd) => {
                const start = (bd.a === atom) ? bd.b : bd.a;
                const seen = new Set([atom, start]);
                const st = [start];
                while (st.length) {
                    for (const nb of legsOf(st.pop())) {
                        const w = (nb.a === atom || nb.b === atom) ? null
                            : ((seen.has(nb.a)) ? nb.b : nb.a);
                        if (w === null || seen.has(w)) continue;
                        seen.add(w); st.push(w);
                    }
                }
                return seen.size - 1;            // not counting `atom`
            };
            const sized = legs.map((bd) => ({ bd, n: reach(bd),
                i: (bd.a === atom) ? bd.b : bd.a }))
                .sort((x, y) => (y.n - x.n) || (x.i - y.i));
            throughPair.set(atom, [sized[0].bd, sized[1].bd]);
        }
        const un = (v) => {
            const m = len3(v[0], v[1], v[2]);
            return m > 1e-9 ? [v[0] / m, v[1] / m, v[2] / m] : null;
        };
        const crs = (p, q) => [p[1] * q[2] - p[2] * q[1],
            p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
        const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
        const rej = (v, t) => {           // the part of v across t
            const d = dot(v, t);
            return un([v[0] - t[0] * d, v[1] - t[1] * d, v[2] - t[2] * d]);
        };
        // any unit vector across t - for a station whose carried frame lies
        // in its own cut plane, where there is no preferred roll to keep
        const anyPerp = (t) => rej(Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], t)
            || rej([0, 1, 0], t) || [1, 0, 0];
        // how far a cut plane carries its corners ALONG a bond: r * tan(phi),
        // phi being the angle between the plane's normal and the bond. Written
        // out here rather than in the station loop, where it would be a
        // closure per station.
        const rStick = Math.max(stickHW, stickHT);
        const slantReach = (nrm, d) => {
            const cd = Math.min(1, Math.abs(dot(nrm, d)));
            const sd = Math.sqrt(Math.max(0, 1 - cd * cd));
            return cd > 1e-6 ? rStick * (sd / cd) : Infinity;
        };
        const rot = (v, ax, ang) => {     // Rodrigues, about a unit axis
            const c = Math.cos(ang); const s = Math.sin(ang);
            const k = crs(ax, v); const d = dot(ax, v) * (1 - c);
            return [v[0] * c + k[0] * s + ax[0] * d,
                v[1] * c + k[1] * s + ax[1] * d,
                v[2] * c + k[2] * s + ax[2] * d];
        };
        const pos = (a) => at(a) || rotated[a];
        const runSeen = new Set();
        for (const seed of bondList) {
            if (seed.flat || !seed.fr || runSeen.has(seed)) continue;
            // grow the path both ways through two-stick atoms
            const bonds = [seed];
            const atoms = [seed.a, seed.b];
            runSeen.add(seed);
            let closed = false;
            for (let dirn = 1; dirn >= 0; dirn--) {
                for (;;) {
                    const end = dirn ? atoms[atoms.length - 1] : atoms[0];
                    const here = dirn ? bonds[bonds.length - 1] : bonds[0];
                    const L = legsOf(end);
                    // two legs: the only way on is the other one.
                    // three, with a ring path through them: carry on
                    // along the ring and leave the branch to overlap.
                    let nb = null;
                    if (L.length === 2) {
                        nb = (L[0] === here) ? L[1] : L[0];
                    } else {
                        const pair = throughPair.get(end);
                        if (!pair) break;
                        if (pair[0] === here) nb = pair[1];
                        else if (pair[1] === here) nb = pair[0];
                        else break;         // we arrived on the branch
                    }
                    if (!nb || nb.flat || !nb.fr) break;
                    const nxt = (nb.a === end) ? nb.b : nb.a;
                    if (runSeen.has(nb)) {
                        // came back round: a ring of two-stick atoms
                        if (nb === bonds[0] || nb === bonds[bonds.length - 1]) {
                            closed = true;
                        }
                        break;
                    }
                    runSeen.add(nb);
                    if (dirn) { bonds.push(nb); atoms.push(nxt); }
                    else { bonds.unshift(nb); atoms.unshift(nxt); }
                    if (nxt === (dirn ? atoms[0] : atoms[atoms.length - 1])) {
                        closed = true; break;
                    }
                }
            }
            if (bonds.length < 2) continue;   // no interior station
            // INVARIANT: COMING BACK TO THE START IS NOT THE SAME AS CLOSING ON IT.
            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l764-coming-back-to-the-start-is-not-the-same-as-clos
            if (closed && !(legsOf(atoms[0]).length === 2
                || throughPair.has(atoms[0]))) {
                closed = false;
            }
            const nB = bonds.length;
            const P = atoms.map(pos);
            if (P.some((p) => !p)) continue;
            const T = [];
            for (let i = 0; i < nB; i++) {
                const t = un([P[i + 1].x - P[i].x, P[i + 1].y - P[i].y,
                    P[i + 1].z - P[i].z]);
                if (!t) { T.length = 0; break; }
                T.push(t);
            }
            if (T.length !== nB) continue;
            // the roll this run starts from: whatever the junction at
            // its first atom already fixed, else the bond's own rule
            const endRoll = (bd, atom) => ((bd.a === atom)
                ? bd.roll0 : bd.roll1) || null;
            const u0 = rej(endRoll(bonds[0], atoms[0]) || bonds[0].fr.u, T[0]);
            if (!u0) continue;
            // carry it along by minimal rotation, station by station
            const U = [u0];
            for (let i = 1; i < nB; i++) {
                const ax = un(crs(T[i - 1], T[i]));
                let u = U[i - 1];
                if (ax) {
                    const c = Math.max(-1, Math.min(1, dot(T[i - 1], T[i])));
                    u = rot(u, ax, Math.acos(c));
                }
                const r = rej(u, T[i]);
                if (!r) { U.length = 0; break; }
                U.push(r);
            }
            if (U.length !== nB) continue;
            // ...and spread the far junction's demand over the whole run
            const uEndPin = closed ? null
                : endRoll(bonds[nB - 1], atoms[nB]);
            if (uEndPin) {
                const w = rej(uEndPin, T[nB - 1]);
                if (w) {
                    const vN = crs(T[nB - 1], U[nB - 1]);
                    let a = Math.atan2(dot(vN, w),
                        Math.max(-1, Math.min(1, dot(U[nB - 1], w))));
                    // INVARIANT: A QUARTER TURN IS NOT NOTHING. The square's
                    // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l818-a-quarter-turn-is-not-nothing-the-square-s
                    while (a > Math.PI / 2) a -= Math.PI;
                    while (a < -Math.PI / 2) a += Math.PI;
                    // INVARIANT: A FREE START IS NOT A CONSTRAINT, SO TURN THE WHOLE RUN.
                    // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l988-a-free-start-is-not-a-constr
                    if (!endRoll(bonds[0], atoms[0])) {
                        for (let i = 0; i < nB; i++) {
                            U[i] = rej(rot(U[i], T[i], a), T[i]) || U[i];
                        }
                    } else {
                        for (let i = 1; i < nB; i++) {
                            U[i] = rej(rot(U[i], T[i], a * i / nB), T[i])
                                || U[i];
                        }
                    }
                }
            }
            // A CLOSED RUN HAS TO CLOSE. Carrying the frame round a ring
            // and back lands it somewhere near - but not on - where it
            // started, and that leftover has to be spread around the
            // loop rather than dumped at the seam.
            if (closed) {
                const ax = un(crs(T[nB - 1], T[0]));
                let uBack = U[nB - 1];
                if (ax) {
                    const c = Math.max(-1, Math.min(1, dot(T[nB - 1], T[0])));
                    uBack = rot(uBack, ax, Math.acos(c));
                }
                const w = rej(uBack, T[0]);
                if (w) {
                    const vN = crs(T[0], U[0]);
                    let a = Math.atan2(dot(vN, w),
                        Math.max(-1, Math.min(1, dot(U[0], w))));
                    while (a > Math.PI / 2) a -= Math.PI;   // half turns only
                    while (a < -Math.PI / 2) a += Math.PI;
                    for (let i = 1; i < nB; i++) {
                        U[i] = rej(rot(U[i], T[i], a * i / nB), T[i]) || U[i];
                    }
                }
            }
            // One shared section per station, square in the plane that
            // bisects the two bonds meeting there. A closed run also
            // joins at the seam it was grown from - the walk leaves the
            // start atom at BOTH ends of the path, so stopping at nB - 1
            // leaves exactly one vertex of a ring unjoined, which shows
            // as a wedge of daylight at one corner of a benzene.
            const stations = [];
            for (let i = 1; i < nB; i++) {
                stations.push({ i, at: atoms[i], p: P[i],
                    tIn: T[i - 1], tOut: T[i], L: bonds[i - 1], R: bonds[i],
                    pPrev: P[i - 1], pNext: P[i + 1], u: U[i] });
            }
            if (closed) {
                stations.push({ i: 0, at: atoms[0], p: P[0],
                    tIn: T[nB - 1], tOut: T[0],
                    L: bonds[nB - 1], R: bonds[0],
                    pPrev: P[nB - 1], pNext: P[1], u: U[0] });
            }
            // INVARIANT: A STATION EXISTS BECAUSE THE BOND GRAPH SAYS TWO BONDS MEET HERE, so it emits its shared section on every frame.
            // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1067-a-station-exists-because-the
            for (const st of stations) {
                let b = un([st.tIn[0] + st.tOut[0], st.tIn[1] + st.tOut[1],
                    st.tIn[2] + st.tOut[2]]);
                if (!b) b = un(st.tOut) || un(st.tIn);
                if (!b) continue;   // both tangents are zero: no bond at all
                // INVARIANT: HOW FAR THE CUT REACHES ALONG EACH BOND, from the PLANE rather than from the bend.
                // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1102-how-far-the-cut-reaches-alon
                const reach = Math.max(slantReach(b, st.tIn),
                    slantReach(b, st.tOut));
                const lenL = len3(st.p.x - st.pPrev.x,
                    st.p.y - st.pPrev.y, st.p.z - st.pPrev.z);
                const lenR = len3(st.pNext.x - st.p.x,
                    st.pNext.y - st.p.y, st.pNext.z - st.p.z);
                const lim = 0.30 * Math.min(lenL, lenR);
                // INVARIANT: AND THE SECTION IS NOT NARROWED, BECAUSE THE PINCH IS THE THING A READER SEES.
                // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1125-and-the-section-is-not-narro
                const narrow = 1;
                const secHT = stickHT * narrow;
                const secHW = stickHW * narrow;
                let uS = rej(st.u, b);
                if (!uS) uS = anyPerp(b);
                // INVARIANT: ONE POLYGON, TRAVERSED TWO WAYS.
                // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1148-one-polygon-traversed-two-w
                const vS = un(crs(b, uS));
                if (!vS) continue;   // cannot happen: uS is across b
                const Q = new Array(4);
                for (let sq = 0; sq < 4; sq++) {
                    const su = SQ_U[sq]; const sv = SQ_V[sq];
                    Q[sq] = [
                        st.p.x + uS[0] * su * secHT + vS[0] * sv * secHW,
                        st.p.y + uS[1] * su * secHT + vS[1] * sv * secHW,
                        st.p.z + uS[2] * su * secHT + vS[2] * sv * secHW];
                }
                const QR = [Q[1], Q[0], Q[3], Q[2]];
                const L = st.L; const R = st.R;
                const qL = dot(L.fr.t, b) > 0 ? Q : QR;
                const qR = dot(R.fr.t, b) > 0 ? Q : QR;
                // flagged as a SEAM: both boxes hold this polygon, so it
                // is inside the solid and neither may paint it
                if (L.a === st.at) { L.cut0 = qL; L.roll0 = uS; L.seam0 = true; }
                else { L.cut1 = qL; L.roll1 = uS; L.seam1 = true; }
                if (R.a === st.at) { R.cut0 = qR; R.roll0 = uS; R.seam0 = true; }
                else { R.cut1 = qR; R.roll1 = uS; R.seam1 = true; }
            }
            // a free end keeps a square section on the carried frame
            if (!closed) {
                for (let e = 0; e < 2; e++) {
                    const bd = e === 0 ? bonds[0] : bonds[nB - 1];
                    const atom = e === 0 ? atoms[0] : atoms[nB];
                    const u = e === 0 ? U[0] : U[nB - 1];
                    if (endRoll(bd, atom)) continue;
                    if (bd.a === atom) bd.roll0 = u; else bd.roll1 = u;
                }
            }
        }
    }

    for (const bd of bondList) {
        if (used.has(bd)) continue;
        used.add(bd);
        // A real bond is a box. Contacts are not - they are an
        // annotation drawn over the structure, and they keep the flat
        // bright stroke the 'line' path gives them.
        if (!bd.flat && stickBox(bd)) continue;
        // INVARIANT: A CONTACT IS CUT INTO PIECES, for the same reason a base plate is: "as one quad a rung carries a single sort key across ~7 A,...
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1204-a-contact-is-cut-into-pieces
        if (bd.flat && bd.va && bd.vb) {
            const dxc = bd.vb.x - bd.va.x;
            const dyc = bd.vb.y - bd.va.y;
            const dzc = bd.vb.z - bd.va.z;
            const lenC = len3(dxc, dyc, dzc);
            const nC = Math.max(1, Math.min(CONTACT_SEG_MAX,
                Math.ceil(lenC / CONTACT_SEG_A)));
            if (nC > 1) {
                const proj = [];
                for (let k = 0; k <= nC; k++) {
                    const u = k / nC;
                    const q = project(bd.va.x + dxc * u, bd.va.y + dyc * u,
                        bd.va.z + dzc * u);
                    if (!q) { proj.length = 0; break; }
                    // the same near-surface bias the whole contact
                    // carries, in the same depth channel - see zBias
                    q[2] += bd.zBias || 0;
                    proj.push(q);
                }
                if (proj.length === nC + 1) {
                    for (let k = 0; k < nC; k++) {
                        const p1 = proj[k]; const p2 = proj[k + 1];
                        const piece = {
                            kind: 'line',
                            pts: [p1, p2],
                            x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1],
                            z: (p1[2] + p2[2]) / 2,
                            w: bd.w, wA: bd.wA, c: bd.c, flat: true,
                            // INVARIANT: THE DEPTH BIAS, so a consumer that reads
                            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l985-the-depth-bias-so-a-consumer-that-reads
                            zBias: bd.zBias || 0,
                            pA: p1, pB: p2,
                            sel: bd.sel,
                            // INVARIANT: POSITIONAL: the ink pass reads joints[0]
                            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l998-positional-the-ink-pass-reads-joints-0
                            joints: [
                                k === 0 ? `R${bd.a}` : null,
                                k === nC - 1 ? `R${bd.b}` : null,
                            ],
                            gs0: Math.min(bd.a, bd.b),
                        };
                        prims.push(piece);
                    }
                    continue;
                }
            }
        }
        // grow backwards from a, then forwards from b
        const back = [bd.A];
        const backIdx = [bd.a];
        const endA = walk(bd, bd.b, back, backIdx);
        const fwd = [bd.B];
        const fwdIdx = [bd.b];
        const endB = walk(bd, bd.a, fwd, fwdIdx);
        back.reverse(); backIdx.reverse();
        const pts = back.concat(fwd);
        const idxs = backIdx.concat(fwdIdx);
        let zSum = 0;
        for (const q of pts) zSum += q[2];
        const prim = {
            kind: 'line',
            pts,
            x1: pts[0][0], y1: pts[0][1],
            x2: pts[pts.length - 1][0], y2: pts[pts.length - 1][1],
            z: zSum / pts.length,
            w: bd.w, wA: bd.wA,
            // see the note on the other line emitter: a consumer that
            // reads position out of the depth channel needs this back
            zBias: bd.zBias || 0,
            c: bd.c,
            flat: bd.flat,
            pA: pts[0], pB: pts[pts.length - 1],
            sel: bd.sel,
            gs0: Math.min.apply(null, idxs),
        };
        registerJoint(`R${endA}`, prim);
        registerJoint(`R${endB}`, prim);
        prims.push(prim);
    }

}

function drawSticks(ctx) {
    let stickSegCount = 0;
    const {
        at, baseInk, baseLineWidthPixels, colors, displayHeight,
        displayWidth, fl, frameProbe, genericSegs, inkCurves,
        inkKept, mask, noViewCull, outlineW, persp,
        prims, project, protHalfT, protHalfW, protSide,
        registerJoint, renderer, rotated, scale, segments,
        selInk, vs,
    } = ctx;
    // Where the ribbon's SURFACE is at residue `j`, on the side that `tip`
    // lies on. The slab's face normal is tangent x side; the tangent is
    // taken from the drawn neighbours so it follows the ribbon rather than
    // the raw trace, and the sign is chosen by which face the side chain is
    // actually on - a fixed sign would send half of them out through the
    // back.
    const scMap = renderer.sidechainMap;
    // THE RIBBON AS A BOX AT RESIDUE j: its centre, its three axes, and how
    // far it extends along each. Everything that has to meet the backbone
    // from outside reads it - side-chain sticks and contact lines alike -
    // so there is one construction of the frame rather than one per caller.
    //
    const ribbonSlabAt = (j) => {
        const sv = protSide[j];
        const o = at(j) || rotated[j];
        if (!sv || !o) return null;
        const pA = at(j - 1) || rotated[j - 1] || o;
        const pB = at(j + 1) || rotated[j + 1] || o;
        let tx = pB.x - pA.x, ty = pB.y - pA.y, tz = pB.z - pA.z;
        const tl = len3(tx, ty, tz);
        if (tl < 1e-6) return null;
        tx /= tl; ty /= tl; tz /= tl;
        let nx = ty * sv[2] - tz * sv[1];
        let ny = tz * sv[0] - tx * sv[2];
        let nz = tx * sv[1] - ty * sv[0];
        const nl = len3(nx, ny, nz);
        if (nl < 1e-6) return null;
        nx /= nl; ny /= nl; nz /= nl;
        const svl = len3(sv[0], sv[1], sv[2]);
        if (svl < 1e-6) return null;
        // HOW FAR THE SLAB REACHES ALONG THE CHAIN - half a CA-CA step,
        // this residue's own slice of ribbon. Taken from the NEARER
        // neighbour and capped at half the chain-break distance: the span
        // pB - pA is the obvious source and is wrong at a break, where one
        // "neighbour" is not one, the span reads tens of Angstrom, and a
        // contact leaving along the chain was cropped by up to 10.4 A.
        const step = Math.min(
            len3(o.x - pA.x, o.y - pA.y, o.z - pA.z) || Infinity,
            len3(pB.x - o.x, pB.y - o.y, pB.z - o.z) || Infinity);
        return {
            o,
            t: [tx, ty, tz],
            n: [nx, ny, nz],
            s: [sv[0] / svl, sv[1] / svl, sv[2] / svl],
            hT: Math.max(protHalfT[j] || 0, 0.05),
            hW: Math.max(protHalfW[j] || 0, 0.05),
            hL: Math.max(Math.min(step, SS.chainMax) / 2, 0.05),
        };
    };
    const ribbonSurfaceToward = (j, tip) => {
        const slab = ribbonSlabAt(j);
        if (!slab) return null;
        const o = slab.o;
        let [nx, ny, nz] = slab.n;
        const [ux, uy, uz] = slab.s;

        // INVARIANT: WHICH SURFACE DOES IT LEAVE THROUGH? A ray/slab exit: run out from the CA along the bond and take whichever surface it reaches...
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1386-which-surface-does-it-leave
        const dx = tip.x - o.x, dy = tip.y - o.y, dz = tip.z - o.z;
        const dl = len3(dx, dy, dz) || 1;
        const onFace = Math.abs((dx * nx + dy * ny + dz * nz) / dl);
        const onSide = Math.abs((dx * ux + dy * uy + dz * uz) / dl);

        // INVARIANT: EVERY SURFACE IS AVAILABLE, on every element.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1427-every-surface-is-available
        const useSide = (onSide / slab.hW) > (onFace / slab.hT);
        if (useSide) { nx = ux; ny = uy; nz = uz; }
        const sgn = (dx * nx + dy * ny + dz * nz) >= 0 ? 1 : -1;
        // INVARIANT: HOW FAR OUT THAT SURFACE IS, and no further: the stick's AXIS
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1136-how-far-out-that-surface-is-and-no-further-the-s
        const off = useSide ? slab.hW : slab.hT;
        // WHERE THE RAY LEAVES THE SLAB ALTOGETHER, which is the surface it
        // was cut against OR the end of this residue's slice, whichever
        // comes first. A side chain ignores this and uses the plane above;
        // a CONTACT crops itself here, and needs the third axis because a
        // contact between i and i+4 in a helix runs very nearly along the
        // chain and would otherwise meet no surface squarely at all.
        const onChain = Math.abs((dx * slab.t[0] + dy * slab.t[1]
            + dz * slab.t[2]) / dl);
        const cross = onFace > 1e-6 || onSide > 1e-6 || onChain > 1e-6;
        let exit = off / Math.max(useSide ? onSide : onFace, 1e-6);
        if (onChain > 1e-6) exit = Math.min(exit, slab.hL / onChain);
        return {
            exit: cross ? exit : 0,
            x: o.x + sgn * nx * off, y: o.y + sgn * ny * off,
            z: o.z + sgn * nz * off,
            // the outward normal of the surface it leaves through, for the
            // stick to roll its section onto - see rollN in stickFrame
            n: [sgn * nx, sgn * ny, sgn * nz],
        };
    };

    // WHICH RESIDUES HAVE A KEPT BACKBONE ATOM, and where the ring they
    // close has to move to clear the slab. One pass over the map rather
    // than a scan per bond, and the shift is worked out once per residue -
    // both arms of the ring and every bond inside it must take the SAME
    // one, or the ring comes apart.
    const bbAtomOf = new Map();
    const bbShift = new Map();
    if (scMap && scMap.size) {
        for (const [idx, e] of scMap) {
            if (e && e.bb && !bbAtomOf.has(e.owner)) bbAtomOf.set(e.owner, idx);
        }
    }

    // INVARIANT: THE STICK SECTION'S THICKNESS, resolved here because two passes need
    // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1185-the-stick-section-s-thickness-resolved-here-beca
    const stickHW = STICK_HW;
    const stickHT = stickHalfThickness(renderer);
    // THE CONTACT'S OWN SECTION. Its width is CONTACT_WIDTH, in Angstrom,
    // and that is the FULL width - the same number the flat stroke used, so
    // switching to a box does not change how heavy a contact reads. Its
    // thickness follows the ribbon's, because a contact tying two slabs
    // together should look like it is made of the same stuff; at thickness
    // zero it collapses to the flat double-sided face on its own, through
    // the same path a zero-thickness ligand stick takes.
    // A RADIUS, the same on both axes. The section builder spends u on the
    // thickness and v on the width, and giving those two different numbers
    // makes an ellipse - a tube that is fatter one way than the other, and
    // so still has an orientation, which is the thing a round section is
    // for getting rid of. A contact is a cylinder: same width, same depth,
    // and its radius is its own, not the ribbon's thickness control.
    const contactR = CONTACT_WIDTH / 2;
    const contactHT = contactR;
    // INVARIANT: A CONTACT IS A FLAT BRIGHT STROKE. That is the default and it is a
    // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1215-a-contact-is-a-flat-bright-stroke-that-is-the-de
    const contactBoxes = renderer.cartoonContactBoxes === true;
    // INVARIANT: ROUND, not square. A contact is a tie between two residues rather than
    // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1229-round-not-square-a-contact-is-a-tie-between-two-
    const contactSides = Math.max(3, Math.min(24,
        renderer.cartoonContactSides || 10));

    // --- generic segments: ligands, explicit bonds, cyclic closures,
    //     contacts, lone-position dots. Same widths as the ribbon style. ---
    const bondList = [];
    for (const s of genericSegs) {
        const seg = segments[s];
        if (mask) {
            if (seg.type === 'C' && seg.contactIdx1 !== undefined) {
                if (!mask.has(seg.contactIdx1) || !mask.has(seg.contactIdx2)) continue;
            } else if (!mask.has(seg.idx1) || !mask.has(seg.idx2)) {
                continue;
            }
        }
        // Endpoints follow the DRAWN backbone, so a contact or a ligand
        // bond meets the ribbon where the ribbon actually is - flattening
        // moves a strand up to ~2 A, which left contact lines ending in
        // space beside the strand they point at. at() returns the raw
        // position for anything the cartoon does not reposition (ligand
        // atoms, lone dots), so those are unaffected.
        let v1 = at(seg.idx1) || rotated[seg.idx1];
        let v2 = at(seg.idx2) || rotated[seg.idx2];
        // INVARIANT: PROLINE'S RING CLOSES ON A BACKBONE ATOM, and the backbone here is a solid.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1580-proline-s-ring-closes-on-a-b
        if (scMap && scMap.size) {
            const shiftOf = (owner) => {
                if (bbShift.has(owner)) return bbShift.get(owner);
                let out = null;
                const idx = bbAtomOf.get(owner);
                const slab = idx === undefined ? null : ribbonSlabAt(owner);
                if (slab) {
                    const p = at(idx) || rotated[idx];
                    const dx0 = p.x - slab.o.x, dy0 = p.y - slab.o.y,
                        dz0 = p.z - slab.o.z;
                    const d = dx0 * slab.n[0] + dy0 * slab.n[1] + dz0 * slab.n[2];
                    // outside already: nothing to lift, and pulling it IN
                    // would be the bug this exists to avoid
                    if (Math.abs(d) < slab.hT) {
                        const need = (d < 0 ? -slab.hT : slab.hT) - d;
                        out = [slab.n[0] * need, slab.n[1] * need, slab.n[2] * need];
                    }
                }
                bbShift.set(owner, out);
                return out;
            };
            const lift = (idx, v) => {
                const e = scMap.get(idx);
                if (!e) return v;
                const sft = shiftOf(e.owner);
                return sft
                    ? { x: v.x + sft[0], y: v.y + sft[1], z: v.z + sft[2] } : v;
            };
            v1 = lift(seg.idx1, v1);
            v2 = lift(seg.idx2, v2);
        }
        const scRollN = [null, null];
        const scRollP = [null, null];
        const scRollFlush = [false, false];
        // INVARIANT: A SIDE CHAIN LEAVES THROUGH THE RIBBON'S FACE, not out of its middle.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1635-a-side-chain-leaves-through
        if (scMap && scMap.size) {
            const a1 = scMap.has(seg.idx1);
            // EXACTLY ONE END, which is only ever the CA-CB bond - see
            // bondMeetsBackbone. The mesh split asks the OTHER question about
            // this same bond (either end), and the two must not be conflated.
            if (bondMeetsBackbone(scMap, seg.idx1, seg.idx2)) {
                const own = a1 ? seg.idx2 : seg.idx1;
                const tip = a1 ? v1 : v2;
                const face = ribbonSurfaceToward(own, tip);
                if (face) {
                    // INVARIANT: THE BOND KEEPS ITS OWN AXIS.
                    // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1662-the-bond-keeps-its-own-axis
                    const scEndIdx = a1 ? 1 : 0;
                    scRollN[scEndIdx] = face.n;
                    scRollP[scEndIdx] = face;
                    // ...and whether the end square can be cut into that
                    // surface's plane at all. Decided here, once, because
                    // two things downstream need the same answer: the cut
                    // itself, and whether to DRAW the resulting face. Split
                    // between them, a bond too shallow to cut still got a
                    // cap - a perpendicular lid at the wrong angle over the
                    // join.
                    const dx = v2.x - v1.x, dy = v2.y - v1.y, dz = v2.z - v1.z;
                    const dl = len3(dx, dy, dz) || 1;
                    const dn = Math.abs((dx * face.n[0] + dy * face.n[1]
                        + dz * face.n[2]) / dl);
                    // INVARIANT: THE CORNERS MUST NOT TRAVEL PAST THE BOND. Each one
                    // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1330-the-corners-must-not-travel-past-the-bond-each-o
                    const off = len3(face.x - (a1 ? v2.x : v1.x),
                        face.y - (a1 ? v2.y : v1.y),
                        face.z - (a1 ? v2.z : v1.z));
                    scRollFlush[scEndIdx] = dn >= SC_FLUSH_EPS
                        && (off + stickHT) <= dn * dl;
                }
            }
        }
        // INVARIANT: A CONTACT RUNS CA TO CA AND THE RIBBON CROPS IT - the same thing the backbone does to a side chain, and for the same reason.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1723-a-contact-runs-ca-to-ca-and
        if (seg.type === 'C' && v1 && v2) {
            const e1 = ribbonSurfaceToward(seg.idx1, v2);
            const e2 = ribbonSurfaceToward(seg.idx2, v1);
            const ta = e1 ? e1.exit : 0;
            const tb = e2 ? e2.exit : 0;
            const dxc = v2.x - v1.x, dyc = v2.y - v1.y, dzc = v2.z - v1.z;
            const len = len3(dxc, dyc, dzc);
            // NEVER CROP THE CONTACT AWAY. Two residues packed against each
            // other can sit closer than the two half-ribbons between them,
            // and the ends would cross over and draw the line backwards.
            // Both crops are scaled back together so the line keeps most of
            // its length and all of its direction.
            if (len > 1e-6 && ta + tb > 0) {
                const room = 0.8 * len;
                const k = (ta + tb) > room ? room / (ta + tb) : 1;
                const ux = dxc / len, uy = dyc / len, uz = dzc / len;
                v1 = { x: v1.x + ux * ta * k, y: v1.y + uy * ta * k,
                    z: v1.z + uz * ta * k };
                v2 = { x: v2.x - ux * tb * k, y: v2.y - uy * tb * k,
                    z: v2.z - uz * tb * k };
            }
            // INVARIANT: AND THEN IT ATTACHES THE WAY A SIDE CHAIN DOES. The crop
            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1375-and-then-it-attaches-the-way-a-side-chain-does-t
            if (contactBoxes) {
                const setRoll = (e, endIdx, p, other) => {
                    if (!e || !e.n) return;
                    const dxr = other.x - p.x, dyr = other.y - p.y,
                        dzr = other.z - p.z;
                    const dlr = len3(dxr, dyr, dzr) || 1;
                    const dnr = Math.abs((dxr * e.n[0] + dyr * e.n[1]
                        + dzr * e.n[2]) / dlr);
                    scRollN[endIdx] = e.n;
                    scRollP[endIdx] = e;
                    // the same backstop the side chain uses: a corner must
                    // not travel past the far end of the bond
                    const offr = len3(e.x - p.x, e.y - p.y, e.z - p.z);
                    // INVARIANT: AND THE SECTION'S CENTRE MUST BARELY MOVE. The end
                    // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1401-and-the-section-s-centre-must-barely-move-the-en
                    const slide = ((e.x - p.x) * e.n[0] + (e.y - p.y) * e.n[1]
                        + (e.z - p.z) * e.n[2]) / (dnr || 1);
                    scRollFlush[endIdx] = dnr >= SC_FLUSH_EPS
                        && (offr + contactHT) <= dnr * dlr
                        && Math.abs(slide) <= 2 * contactR;
                };
                setRoll(e1, 0, v1, v2);
                setRoll(e2, 1, v2, v1);
            }
        }
        const A = project(v1.x, v1.y, v1.z);
        const B = project(v2.x, v2.y, v2.z);
        // INVARIANT: A CONTACT SORTS ON ITS NEAR SURFACE.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1815-a-contact-sorts-on-its-near
        const zBias = (seg.type === 'C' && !contactBoxes)
            ? Math.max(0, CONTACT_TUBE_R - (renderer.cartoonThickness || 0) / 2)
            : 0;
        if (zBias && A) A[2] += zBias;
        if (zBias && B) B[2] += zBias;
        if (!A || !B) continue;
        const col = colors[s];
        const segCi = frameProbe ? s : undefined;   // its slot, for repainting
        if (!col) continue;
        const widthMult = renderer._calculateSegmentWidthMultiplier(null, seg);
        // A CONTACT KEEPS ITS OWN WIDTH, the way a ligand does. The Line
        // Width control sets how heavy the BACKBONE is drawn, and a contact
        // is not part of the structure - it is an annotation over it, and
        // one that grew and shrank with the backbone stopped reading as a
        // separate mark. Its own weight is per contact, carried in the
        // stored entry (contactWeight), so two contacts in one picture can
        // differ.
        // * scale, because CONTACT_WIDTH is in ANGSTROM like every other
        // width here - baseLineWidthPixels is lineWidth * scale, and
        // substituting a bare constant for it dropped the conversion, so
        // the contact came out a couple of raw pixels wide at any zoom.
        const wBase = seg.type === 'C' ? CONTACT_WIDTH * scale : baseLineWidthPixels;
        const wMult = seg.type === 'C'
            ? (seg.contactWeight !== undefined ? seg.contactWeight : 1)
            : widthMult;
        const wpx = Math.max(0.5, wBase * wMult * ((A[3] + B[3]) / 2));
        // THE SAME WIDTH IN ANGSTROM, for a consumer that keeps the
        // geometry. `wpx` has the view scale and the perspective factor
        // already multiplied in, so it is only true of the frame it was
        // computed for - and a consumer re-drawing at another zoom needs
        // the quantity this style actually owns, which is a distance in the
        // molecule and not a number of pixels.
        const wAng = (seg.type === 'C' ? CONTACT_WIDTH : (renderer.lineWidth || 3.0))
            * wMult;
        if (!noViewCull) {   // offscreen: same cull as backbone intervals
            const m2 = wpx / 2 + outlineW + 4;
            if ((A[0] < -m2 && B[0] < -m2)
                || (A[0] > displayWidth + m2 && B[0] > displayWidth + m2)
                || (A[1] < -m2 && B[1] < -m2)
                || (A[1] > displayHeight + m2 && B[1] > displayHeight + m2)) continue;
        }
        // INVARIANT: pA/pB keep the FULL projected points ([x, y, z, pe]) alongside the
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1465-pa-pb-keep-the-full-projected-points-x-y-z-pe-al
        const segSel = !!(selInk
            && (selInk.has(seg.idx1) || selInk.has(seg.idx2)));
        if (seg.idx1 === seg.idx2) {
            // A LONE ATOM IS SIZED BY ITS ELEMENT, not by the Line Width
            // control - the same rule the ligand sticks follow, and for the
            // same reason: this is a small thing sitting in a big one and
            // it should not grow with the backbone. Only a position that
            // knows its element gets this; a lone C-alpha (a one-residue
            // chain) is not an atom and keeps the segment width.
            const el = renderer.elementAt ? renderer.elementAt(seg.idx1) : '';
            const isAtom = !!el || seg.type === 'L';
            const rA = isAtom ? loneAtomRadiusA(el) : null;
            // pe is the perspective factor already in wpx; scale converts
            // Angstrom to pixels, exactly as baseLineWidthPixels does.
            const rpx = rA !== null ? rA * scale * A[3] : wpx / 2;
            prims.push({ kind: 'dot', x1: A[0], y1: A[1], z: A[2],
                // BOTH RADII. The GPU port builds a real sphere from this
                // and needs the Angstrom one; their ratio is also the only
                // way it can recover pixels-per-Angstrom at this depth.
                r: rpx, rA: rA !== null ? rA : rpx / Math.max(1e-6, scale * A[3]),
                c: col, ci: segCi, pA: A, sel: segSel, gs0: seg.idx1 });
        } else {
            bondList.push({
                a: seg.idx1, b: seg.idx2, A, B, w: wpx, wA: wAng, c: col,
                // INVARIANT: WHERE THE TWO ENDS ARE DIFFERENT ELEMENTS, what each half
                // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1497-where-the-two-ends-are-different-elements-what-e
                halfC: (colors && colors.halves && colors.halves[s]) || null,
                ci: segCi,
                // A CONTACT IS A BOX NOW, not a flat stroke - see the roll
                // note above. `flat` stays for the other thing that reaches
                // this list: a bond whose box could not be built.
                flat: (seg.type === 'C' && !contactBoxes), sel: segSel,
                // ...times its OWN stored weight, which is the per-contact
                // control and the only thing that sizes it. Dropping it
                // when the flat stroke became a box was caught by the test
                // that exists for exactly that.
                hw: seg.type === 'C' ? contactR * wMult : undefined,
                ht: seg.type === 'C' ? contactR * wMult : undefined,
                segA: seg.type === 'C' ? CONTACT_SEG_A : undefined,
                sides: seg.type === 'C' ? contactSides : undefined,
                unlit: seg.type === 'C',
                va: v1, vb: v2,      // 3D: the box is built in Angstroms
                // ROLL DATA PER END, because a bond can meet the ribbon at
                // BOTH. A side chain only ever does at its CA, so this used
                // to be three scalars plus `rollAt` naming the one end that
                // had them; a contact runs ribbon to ribbon and needs the
                // same treatment at each. Indexed [end0, end1], null where
                // the end meets nothing.
                rollN: scRollN,      // the surface's outward normal
                rollP: scRollP,      // ...a point on its plane
                rollFlush: scRollFlush,  // ...and whether the square lies in it
                zBias,               // contacts: sort on the near surface
            });
        }
    }

    // Side-chain atoms are ordinary 'L' positions by the time they reach
    // here (see _materialiseSidechains in core/mol.js), so the generic
    // segment loop above has already picked them up and nothing special is
    // drawn for them. What IS special is where they sit: they were placed
    // against the file's backbone, and this renderer has since moved it.
    // The posArr pass near the top of the draw puts them back on it.

    // INVARIANT: BONDS JOIN UP INTO RUNS before they are drawn, the same way the backbone's intervals do.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1959-bonds-join-up-into-runs-befo
    const deg = new Map();
    const inc = new Map();
    // ...and the same count over the bonds that actually become BOXES. A
    // contact is a flat annotation stroke, not a solid, so it covers
    // nothing: an end with only a contact leaving it is still an open end
    // and has to keep its cap and the ink round it.
    const boxDeg = new Map();
    for (const bd of bondList) {
        deg.set(bd.a, (deg.get(bd.a) || 0) + 1);
        deg.set(bd.b, (deg.get(bd.b) || 0) + 1);
        if (!bd.flat) {
            boxDeg.set(bd.a, (boxDeg.get(bd.a) || 0) + 1);
            boxDeg.set(bd.b, (boxDeg.get(bd.b) || 0) + 1);
        }
        if (!inc.has(bd.a)) inc.set(bd.a, []);
        if (!inc.has(bd.b)) inc.set(bd.b, []);
        inc.get(bd.a).push(bd);
        inc.get(bd.b).push(bd);
    }
    // INVARIANT: One box per bond, running atom to atom.
    // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l1993-one-box-per-bond-running-at
    const forceFlatSticks = !!(renderer && renderer.cartoonLigandsFlat === true);
    const stickScale = effectiveStickScale(renderer, scale);
    const stickIsFlat = forceFlatSticks || sectionIsFlat(stickHW, stickHT, stickScale);
    // ...and the same threshold as a half-thickness, for the per-bond test
    // below: that one runs once for every bond in the structure, so it reads
    // a number rather than calling anything.
    const flatBelowHT = forceFlatSticks ? Infinity : STICK_FLAT_PX / (2 * Math.max(1e-6, stickScale));
    // A face is kept while it still looks at the eye, plus a margin: a
    // projected quad undercovers its own outline at grazing, so culling
    // exactly at zero leaves a hairline of paper along the silhouette.
    const STICK_CULL = 0.02;
    // The section frame of one bond: axis, and the two section axes. Split
    // out of the box builder because the junctions below have to be solved
    // BEFORE any box is built - a mitred end is not a square.
    const stickFrame = (bd) => {
        const va = bd.va;
        const vb = bd.vb;
        let tx = vb.x - va.x;
        let ty = vb.y - va.y;
        let tz = vb.z - va.z;
        const tl = len3(tx, ty, tz);
        if (tl < 1e-6) return null;
        tx /= tl; ty /= tl; tz /= tl;
        const mx = (va.x + vb.x) / 2;
        const my = (va.y + vb.y) / 2;
        const mz = (va.z + vb.z) / 2;
        // INVARIANT: Each neighbour gives t x (q - mid), which is perpendicular to the bond and to the plane through it and that neighbour.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2040-each-neighbour-gives-t-x-q
        const perp = (x, y, z) => {
            const d = x * tx + y * ty + z * tz;
            const ax = x - tx * d;
            const ay = y - ty * d;
            const az = z - tz * d;
            const l = len3(ax, ay, az);
            return l > 1e-6 ? [ax / l, ay / l, az / l] : null;
        };
        const e1 = perp(1, 0, 0) || perp(0, 1, 0) || perp(0, 0, 1);
        if (!e1) return null;
        const e1x = e1[0]; const e1y = e1[1]; const e1z = e1[2];
        const e2x = ty * e1z - tz * e1y;
        const e2y = tz * e1x - tx * e1z;
        const e2z = tx * e1y - ty * e1x;
        let accX = 0; let accY = 0; let accW = 0;
        let pickIdx = Infinity;
        let pickX = 0; let pickY = 0; let pickZ = 0;
        // TWO ENDS, NAMED. `for (const [atom, other] of [[bd.a, bd.b],
        // [bd.b, bd.a]])` built three arrays, an iterator and two
        // destructurings for every BOND in the structure.
        for (let e = 0; e < 2; e++) {
            const atom = e === 0 ? bd.a : bd.b;
            const other = e === 0 ? bd.b : bd.a;
            for (const nb of (inc.get(atom) || [])) {
                const far = (nb.a === atom) ? nb.b : nb.a;
                if (far === other || nb === bd) continue;
                const q = at(far) || rotated[far];
                if (!q) continue;
                let qx = q.x - mx; let qy = q.y - my; let qz = q.z - mz;
                const ql = len3(qx, qy, qz) || 1;
                qx /= ql; qy /= ql; qz /= ql;
                // the lowest-numbered neighbour, kept as a fallback that is
                // a real direction in the MOLECULE rather than in the view
                if (far < pickIdx) {
                    pickIdx = far; pickX = qx; pickY = qy; pickZ = qz;
                }
                const cx = ty * qz - tz * qy;
                const cy = tz * qx - tx * qz;
                const cz = tx * qy - ty * qx;
                const w = len3(cx, cy, cz);
                if (w < 1e-9) continue;
                const th = Math.atan2(cx * e2x + cy * e2y + cz * e2z,
                    cx * e1x + cy * e1y + cz * e1z);
                accX += w * Math.cos(2 * th);
                accY += w * Math.sin(2 * th);
                accW += w;
            }
        }
        // A SET OF PLANES THAT CANCELS NAMES NO PLANE. Judged against what
        // went in, not against zero: a residue left by symmetry is small
        // but not tiny, and its direction is meaningless either way. The
        // tetrahedral centre lands here, and takes a neighbour instead.
        let sx = 0; let sy = 0; let sz = 0;
        if (accW > 0 && len2(accX, accY) > 0.05 * accW) {
            const half = Math.atan2(accY, accX) / 2;
            const ch = Math.cos(half); const sh = Math.sin(half);
            sx = e1x * ch + e2x * sh;
            sy = e1y * ch + e2y * sh;
            sz = e1z * ch + e2z * sh;
        }
        // INVARIANT: and if there are no neighbours to read - an isolated bond -
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1654-and-if-there-are-no-neighbours-to-read-an-isolat
        const R3 = vs && vs.rotation;
        let modelRoll = null;
        if (R3 && renderer.coords) {
            const A = renderer.coords[bd.a];
            const B = renderer.coords[bd.b];
            if (A && B) {
                let dxm = B.x - A.x; let dym = B.y - A.y; let dzm = B.z - A.z;
                const dl = len3(dxm, dym, dzm);
                if (dl > 1e-9) {
                    dxm /= dl; dym /= dl; dzm /= dl;
                    // the world axis least parallel to the bond, so the
                    // projection below never lands on nothing
                    const ax = (Math.abs(dxm) < 0.9) ? [1, 0, 0] : [0, 1, 0];
                    const d0 = ax[0] * dxm + ax[1] * dym + ax[2] * dzm;
                    const px = ax[0] - dxm * d0;
                    const py = ax[1] - dym * d0;
                    const pz = ax[2] - dzm * d0;
                    const pl = len3(px, py, pz);
                    if (pl > 1e-9) {
                        const mxr = px / pl; const myr = py / pl; const mzr = pz / pl;
                        modelRoll = [
                            R3[0][0] * mxr + R3[0][1] * myr + R3[0][2] * mzr,
                            R3[1][0] * mxr + R3[1][1] * myr + R3[1][2] * mzr,
                            R3[2][0] * mxr + R3[2][1] * myr + R3[2][2] * mzr];
                    }
                }
            }
        }
        // INVARIANT: Each fallback is a direction the MOLECULE supplies, so it turns
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1695-each-fallback-is-a-direction-the-molecule-suppli
        const rn = bd.rollN && (bd.rollN[0] || bd.rollN[1]);
        const u = (rn && perp(rn[0], rn[1], rn[2]))
            || perp(sx, sy, sz)
            || (pickIdx !== Infinity && perp(pickX, pickY, pickZ))
            || (modelRoll && perp(modelRoll[0], modelRoll[1], modelRoll[2]))
            || perp(-mx, -my, -mz)
            || perp(1, 0, 0) || perp(0, 1, 0) || perp(0, 0, 1);
        if (!u) return null;
        const vv = [ty * u[2] - tz * u[1], tz * u[0] - tx * u[2],
            tx * u[1] - ty * u[0]];
        return { t: [tx, ty, tz], u, v: vv, mid: [mx, my, mz] };
    };

    const stickBox = (bd) => {
        const fr = bd.fr;
        if (!fr) return false;
        // A BOND MAY CARRY ITS OWN SECTION. Ligand and side-chain sticks all
        // share one, which is what stickHW/stickHT are - but a CONTACT is a
        // bond too, and it has its own width in Angstrom (CONTACT_WIDTH,
        // "on the same scale the Line Width control works in"). So the
        // section is asked of the bond first and falls back to the stick's,
        // and the flatness test follows it rather than the global one: a
        // contact drawn as a solid box beside flat ligand sticks is right,
        // and the reverse is right too.
        const bHW = bd.hw !== undefined ? bd.hw : stickHW;
        const bHT = bd.ht !== undefined ? bd.ht : stickHT;
        const bSides = (bd.sides && bd.sides >= 3) ? (bd.sides | 0) : 4;
        // A ROUND SECTION IS EXCLUDED FROM THE LEVEL OF DETAIL, and that
        // is what `bSides === 4` is doing: `STICK_FACES_FLAT` names corners
        // 0, 1, 5 and 4, which are the BOX's, and on a contact's 24-sided
        // tube those four indices are an arbitrary quad through the middle
        // of it. The 1% test on the left never reached that case - a contact
        // sets hw === ht - and this one must not either.
        //
        // Written out rather than calling `sectionIsFlat`: this runs once
        // for every bond in the structure, and `flatBelowHT` is the same
        // threshold already divided out.
        const bFlat = bHT <= 0.5 * bHW * 0.02
            || (bSides === 4 && bHT < flatBelowHT);
        const va = bd.va;
        const vb = bd.vb;
        const tx = fr.t[0]; const ty = fr.t[1]; const tz = fr.t[2];
        const u = fr.u; const vv = fr.v;
        const mx = fr.mid[0]; const my = fr.mid[1]; const mz = fr.mid[2];
        // INVARIANT: The four corners at each end: the mitred quad where a junction solved one, otherwise the plain square section.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2219-the-four-corners-at-each-end
        const alongT = (v) => {
            const d = v[0] * tx + v[1] * ty + v[2] * tz;
            const ax = v[0] - tx * d;
            const ay = v[1] - ty * d;
            const az = v[2] - tz * d;
            const l = len3(ax, ay, az);
            return l > 1e-6 ? [ax / l, ay / l, az / l] : null;
        };
        let u0 = bd.roll0 || (bd.roll1 ? (alongT(bd.roll1) || u) : u);
        let u1 = bd.roll1 || (bd.roll0 ? (alongT(bd.roll0) || u) : u);
        let cut1 = bd.cut1;
        if (u1[0] * u0[0] + u1[1] * u0[1] + u1[2] * u0[2] < 0) {
            u1 = [-u1[0], -u1[1], -u1[2]];
            if (cut1) cut1 = [cut1[2], cut1[3], cut1[0], cut1[1]];
        }
        const vOf = (uu) => [ty * uu[2] - tz * uu[1], tz * uu[0] - tx * uu[2],
            tx * uu[1] - ty * uu[0]];
        const v0 = vOf(u0);           // vOf(fr.u) is fr.v, so an unmitred
        const v1 = vOf(u1);           // end reproduces the old frame exactly
        // INVARIANT: segC: the colour for THIS sub-segment. A box is already cut into
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1770-segc-the-colour-for-this-sub-segment-a-box-is-al
        const RT = ringTables(bSides);
        const SF = bFlat ? STICK_FACES_FLAT : RT.faces;
        const emitSeg = (secA, secB, firstSeg, lastSeg, segC) => {
        let stA; let stB; let segId;
        // ASKED OF THE BOND, ONCE, and asked HERE because the stations below
        // need it too - it used to be computed further down, for the face loop
        // alone.
        const bondSc = bondTouchesSidechain(scMap, bd.a, bd.b);
        // INVARIANT: ONLY A SIDE CHAIN'S STICKS CARRY STATIONS, BECAUSE ONLY THEY ARE IN A PART THE TABLE CAN COVER.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2275-only-a-side-chain-s-sticks-c
        if (frameProbe && bondSc && bSides === 4 && secA.length === 4 && secB.length === 4) {
            segId = ++stickSegCount;
            const stationOfSec = (sec) => {
                const mid = [(sec[0][0] + sec[2][0]) * 0.5, (sec[0][1] + sec[2][1]) * 0.5, (sec[0][2] + sec[2][2]) * 0.5];
                const wx = (sec[0][0] - sec[1][0]) * 0.5;
                const wy = (sec[0][1] - sec[1][1]) * 0.5;
                const wz = (sec[0][2] - sec[1][2]) * 0.5;
                const ux = (sec[0][0] - sec[3][0]) * 0.5;
                const uy = (sec[0][1] - sec[3][1]) * 0.5;
                const uz = (sec[0][2] - sec[3][2]) * 0.5;
                const hw = len3(wx, wy, wz);
                const ht = len3(ux, uy, uz);
                const wa = hw > 1e-6 ? [wx / hw, wy / hw, wz / hw] : [0, 1, 0];
                const ub = ht > 1e-6 ? [ux / ht, uy / ht, uz / ht] : [1, 0, 0];
                return { mid, hw, ht, wa, ub, tv: [tx, ty, tz] };
            };
            stA = stationOfSec(secA);
            stB = stationOfSec(secB);
        }
        const V = [];
        const W = [];                       // the same eight, in Angstroms
        // TWO NAMED SECTIONS, not an array of two. `for (const sec of
        // [secA, secB])` built a fresh pair and its iterator on every call,
        // and this is called once per SEGMENT of every bond in the build.
        for (let e2 = 0; e2 < 2; e2++) {
            const sec = e2 === 0 ? secA : secB;
            for (let k = 0; k < sec.length; k++) {
                const w = sec[k];
                const q = project(w[0], w[1], w[2]);
                if (!q) return false;
                W.push(w);
                V.push(q);
            }
        }
        // INVARIANT: Orientation against the EYE RAY, taken once at the bond's middle - the same quantity the ribbon uses, for the same reason:...
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2325-orientation-against-the-eye
        let swx = 0; let swy = 0; let swz = 0;
        for (let i2 = 0; i2 < W.length; i2++) {
            const w = W[i2]; swx += w[0]; swy += w[1]; swz += w[2];
        }
        let smx = swx; let smy = swy; let smz = swz;
        smx /= 8; smy /= 8; smz /= 8;
        if (!project(smx, smy, smz)) return false;  // behind the camera?
        let ex = 0; let ey = 0; let ez = 1;
        if (persp) {
            ex = -smx; ey = -smy; ez = fl - smz;
            const em = len3(ex, ey, ez) || 1;
            ex /= em; ey /= em; ez /= em;
        }
        // INVARIANT: ONE NORMAL PER FACE, taken from the face's own corners rather
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1838-one-normal-per-face-taken-from-the-face-s-own-co
        const cx3 = swx / W.length;
        const cy3 = swy / W.length;
        const cz3 = swz / W.length;
        // ...and the two per-face results, written by index rather than
        // pushed: the length is known before the loop starts.
        // SCRATCH, NOT A PAIR OF ALLOCATIONS PER SEGMENT. A typed array is
        // dearer to allocate than a plain one and this is called once per
        // segment of every bond in the structure, for six slots. Both are
        // fully written before they are read, and neither escapes emitSeg.
        if (SEG_SCRATCH.length < SF.length) {
            SEG_SCRATCH = new Float64Array(SF.length * 2);
            SEG_SCRATCH_L = new Float64Array(SF.length * 2);
        }
        const o = SEG_SCRATCH;
        const l = SEG_SCRATCH_L;
        for (let fj = 0; fj < SF.length; fj++) {
            const f = SF[fj];
            // INVARIANT: NEWELL, over however many corners the face has. A tube's
            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1866-newell-over-however-many-corners-the-face-has-a-
            const fq2 = f.q;
            const FL = fq2.length;
            let nx2 = 0; let ny2 = 0; let nz2 = 0;
            for (let i2 = 0; i2 < FL; i2++) {
                const a2 = W[fq2[i2]];
                const b2 = W[fq2[(i2 + 1) % FL]];
                nx2 += (a2[1] - b2[1]) * (a2[2] + b2[2]);
                ny2 += (a2[2] - b2[2]) * (a2[0] + b2[0]);
                nz2 += (a2[0] - b2[0]) * (a2[1] + b2[1]);
            }
            const nl2 = len3(nx2, ny2, nz2);
            if (nl2 < 1e-9) { o[fj] = 0; l[fj] = 0; continue; }
            nx2 /= nl2; ny2 /= nl2; nz2 /= nl2;
            // point it away from the box's middle - except on a sheet,
            // where the face centroid IS the middle and that difference is
            // zero, so the test would be deciding on rounding noise. A
            // double-sided face has no outward direction to find: orient it
            // at the eye, which both keeps it lit and makes it always drawn.
            if (f.two) {
                if (nx2 * ex + ny2 * ey + nz2 * ez < 0) {
                    nx2 = -nx2; ny2 = -ny2; nz2 = -nz2;
                }
            } else {
                let gx = 0; let gy = 0; let gz = 0;
                for (let i2 = 0; i2 < FL; i2++) {
                    const q = W[fq2[i2]]; gx += q[0]; gy += q[1]; gz += q[2];
                }
                gx = gx / FL - cx3;
                gy = gy / FL - cy3;
                gz = gz / FL - cz3;
                if (nx2 * gx + ny2 * gy + nz2 * gz < 0) {
                    nx2 = -nx2; ny2 = -ny2; nz2 = -nz2;
                }
            }
            // INVARIANT: A TWISTED BOX HAS NON-PLANAR SIDES. Once an end is rolled onto
            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1911-a-twisted-box-has-non-planar-sides-once-an-end-i
            let best = nx2 * ex + ny2 * ey + nz2 * ez;
            // THE FAN, WALKED RATHER THAN BUILT. This was a list of
            // three-corner arrays, destructured back apart one line later,
            // and two more arrays for the edge vectors - six allocations per
            // triangle, of which a quad has two, all dead by the end of the
            // iteration that made them.
            const A = W[fq2[0]];
            for (let i2 = 1; i2 + 1 < FL; i2++) {
                const B = W[fq2[i2]];
                const C = W[fq2[i2 + 1]];
                const e1x = B[0] - A[0]; const e1y = B[1] - A[1];
                const e1z = B[2] - A[2];
                const e2x = C[0] - A[0]; const e2y = C[1] - A[1];
                const e2z = C[2] - A[2];
                let X = e1y * e2z - e1z * e2y;
                let Y = e1z * e2x - e1x * e2z;
                let Z = e1x * e2y - e1y * e2x;
                const m = len3(X, Y, Z);
                if (m < 1e-9) continue;
                X /= m; Y /= m; Z /= m;
                if (X * nx2 + Y * ny2 + Z * nz2 < 0) { X = -X; Y = -Y; Z = -Z; }
                const ot = X * ex + Y * ey + Z * ez;
                if (ot > best) best = ot;
            }
            o[fj] = best;
            l[fj] = nx2 * LIGHT[0] + ny2 * LIGHT[1] + nz2 * LIGHT[2];
        }
        const prim = {
            // only the bond's OWN ends can be free; a cut made inside the
            // bond has the next segment on the other side of it
            free0: firstSeg && (boxDeg.get(bd.a) || 0) === 1,
            free1: lastSeg && (boxDeg.get(bd.b) || 0) === 1,
            gs0: Math.min(bd.a, bd.b),
        };
        // INVARIANT: ONE PRIMITIVE PER FACE, not per box. Prims carry a single depth
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1954-one-primitive-per-face-not-per-box-prims-carry-a
        for (let fi = 0; fi < SF.length; fi++) {
            const f = SF[fi];
            // INVARIANT: A CAP IS INTERIOR EXACTLY WHEN ITS END WAS CUT.
            // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2488-a-cap-is-interior-exactly-wh
            const capEnd = f.ax === 2
                ? (f.sgn < 0 ? (firstSeg ? 0 : -1) : (lastSeg ? 1 : -1))
                : -1;
            const capRolled = capEnd >= 0 && !!(bd.rollN && bd.rollN[capEnd]);
            const capFlush = capEnd >= 0 && !!(bd.rollFlush && bd.rollFlush[capEnd]);
            const scEnd = capRolled && !capFlush;
            // INVARIANT: THE BASE: the square that lies flat on the backbone, at the
            // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l1977-the-base-the-square-that-lies-flat-on-the-backbo
            const scBase = capFlush;
            const buried = scEnd || (f.ax === 2
                && (f.sgn < 0 ? (!firstSeg || !!bd.cut0)
                    : (!lastSeg || !!bd.cut1)));
            // GATHERED AND SUMMED IN ONE WALK. `.map` with a closure and
            // then a second pass for the depth is two traversals and a
            // closure per FACE; the array itself has to stay, because the
            // prim keeps it.
            const fqn = f.q.length;
            const fq = new Array(fqn);
            let zf = 0;
            for (let i2 = 0; i2 < fqn; i2++) {
                const p2 = V[f.q[i2]];
                fq[i2] = p2;
                zf += p2[2];
            }
            zf /= fqn;
            prims.push({
                kind: 'stickFace',
                q: fq,
                z: zf,
                // INVARIANT: IS THIS BOND PART OF A SIDE CHAIN? Asked of BOTH ends,
                // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l2008-is-this-bond-part-of-a-side-chain-asked-of-both-
                sc: bondSc,
                // painted as one flat colour - see rgbCss in the fill
                unlit: !!bd.unlit,
                c: segC || bd.c,
                // WHICH PALETTE SLOT THIS FACE TOOK. `ci` is the generic
                // segment index and `half` says whether it used the
                // segment's own colour (0) or one of the two half-bond
                // colours (1, 2) that element colouring supplies. Together
                // they let a consumer repaint the face from a new palette
                // without asking for the geometry again.
                ci: bd.ci,
                half: segC ? (segC === (bd.halfC && bd.halfC.a) ? 1 : 2) : 0,
                key: o[fi],
                nl: l[fi],
                // INVARIANT: DOUBLE-SIDED, and a consumer has to be told. At zero
                // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l2032-double-sided-and-a-consumer-has-to-be-told-at-ze
                two: !!f.two,
                // ...and a consumer that re-derives the outline needs to
                // know which face this is; see baseInk below
                base: scBase,
                draw: o[fi] > -STICK_CULL && !buried,
                gs0: prim.gs0,
                gsStep: 0,
                stA,
                stB,
                segId,
                surf: (stA && stB) ? (bFlat ? 0 : STICK_SURF_MAP[fi]) : undefined,
            });
        }

        // INVARIANT: INK: THE SILHOUETTE, AND NOTHING ELSE. An edge is drawn only
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l2057-ink-the-silhouette-and-nothing-else-an-edge-is-d
        if (inkKept) {
            const front = SF.map((f, fi) => o[fi] > 0);
            // Set renderer._stickProbe = [] before a render to collect each
            // box and the edges it inked. The property worth testing is
            // local to one box - that no edge of it lands inside its own
            // outline - and that cannot be seen from the finished canvas,
            // where a stick legitimately draws over whatever is behind it.
            const probe = renderer._stickProbe
                ? {
                    V: V.map((q) => [q[0], q[1]]),
                    // the same eight in Angstroms, and which atom each end
                    // belongs to: a merged run is tested by checking that
                    // consecutive boxes share their end face exactly
                    W: W.map((w) => [w[0], w[1], w[2]]),
                    a: firstSeg ? bd.a : -1,
                    b: lastSeg ? bd.b : -1,
                    // was either end cut by a MITRE? such a section is
                    // oblique by construction, and its corners sit turned
                    // from a perpendicular one without the bond twisting
                    mitre0: firstSeg && !!bd.cut0 && !bd.seam0,
                    mitre1: lastSeg && !!bd.cut1 && !bd.seam1,
                    edges: [],
                    // every face with the flag that decides whether it is
                    // painted, so a test can check that the painted ones
                    // still cover the box's whole outline
                    faces: SF.map((f, fi) => ({
                        q: f.q.map((vi) => [V[vi][0], V[vi][1]]),
                        drawn: o[fi] > -STICK_CULL,
                    })),
                } : null;
            if (probe) renderer._stickProbe.push(probe);
            // INVARIANT: A SILHOUETTE EDGE LIES ON THE OUTLINE.
            // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2659-a-silhouette-edge-lies-on-th
            const hullPts = (() => {
                const p = V.map((q) => [q[0], q[1]])
                    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
                const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1])
                    - (a[1] - o[1]) * (b[0] - o[0]);
                const lo = []; const hi = [];
                for (const q of p) {
                    while (hi.length > 1
                        && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop();
                    hi.push(q);
                }
                for (let i = p.length - 1; i >= 0; i--) {
                    const q = p[i];
                    while (lo.length > 1
                        && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
                    lo.push(q);
                }
                hi.pop(); lo.pop();
                return hi.concat(lo);
            })();
            const insideBy = (pt) => {
                let m = Infinity;
                for (let i = 0; i < hullPts.length; i++) {
                    const a = hullPts[i];
                    const b = hullPts[(i + 1) % hullPts.length];
                    const L = len2(b[0] - a[0], b[1] - a[1]) || 1;
                    m = Math.min(m, ((b[0] - a[0]) * (pt[1] - a[1])
                        - (b[1] - a[1]) * (pt[0] - a[0])) / L);
                }
                return m;
            };
            const ON_OUTLINE = 0.5;                  // px
            for (const e of (bFlat ? STICK_EDGES_FLAT : RT.edges)) {
                if (!bFlat && front[e.f0] === front[e.f1]) continue;
                if (e.end === 0 && !prim.free0) continue;
                if (e.end === 1 && !prim.free1) continue;
                // THE BASE RING IS NOT INKED - see scBase above. Set
                // renderer.cartoonBaseInk = true to draw it, which is what
                // every version before this did.
                if (!baseInk && e.end >= 0 && bd.rollFlush && bd.rollFlush[e.end]
                    && (e.end === 0 ? firstSeg : lastSeg)) continue;
                if (hullPts.length > 2
                    && insideBy(V[e.a]) > ON_OUTLINE
                    && insideBy(V[e.b]) > ON_OUTLINE) continue;
                if (probe) probe.edges.push([e.a, e.b]);
                inkCurves.push({
                    id: inkCurves.length,
                    pts: [V[e.a], V[e.b]],
                    vis: [true],
                    sel: !!bd.sel,
                    gs0: prim.gs0,
                    gsStep: 0,
                    c: bd.c,
                });
            }
        }
        return true;
        };

        // INVARIANT: BREAK THE BOND UP TO GIVE THE TWIST SOMEWHERE TO GO.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2733-break-the-bond-up-to-give-th
        const ring = RT.ring;
        const squareAt = (px, py, pz, uu) => {
            const vvv = vOf(uu);
            const out = new Array(ring.length);
            for (let i = 0; i < ring.length; i++) {
                const su = ring[i][0]; const sv = ring[i][1];
                out[i] = [
                    px + uu[0] * su * bHT + vvv[0] * sv * bHW,
                    py + uu[1] * su * bHT + vvv[1] * sv * bHW,
                    pz + uu[2] * su * bHT + vvv[2] * sv * bHW];
            }
            return out;
        };
        // INVARIANT: A SQUARE THAT LIES ON THE BACKBONE.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2767-a-square-that-lies-on-the-ba
        const flushCut = (end) => {
            const n = bd.rollN && bd.rollN[end];
            const pl = bd.rollP && bd.rollP[end];
            const t = bd.fr && bd.fr.t;
            if (!n || !pl || !t) return null;
            if (!(bd.rollFlush && bd.rollFlush[end])) return null;
            const dn = t[0] * n[0] + t[1] * n[1] + t[2] * n[2];
            if (Math.abs(dn) < SC_FLUSH_EPS) return null;
            // The square is built where the ATOM is, so the box is the whole
            // bond; each corner then slides along the bond to the ribbon's
            // surface, which is the slice the backbone takes out of it.
            const p0 = end === 0 ? va : vb;
            const sq = squareAt(p0.x, p0.y, p0.z, end === 0 ? u0 : u1);
            return sq.map((c) => {
                const sl = ((pl.x - c[0]) * n[0] + (pl.y - c[1]) * n[1]
                    + (pl.z - c[2]) * n[2]) / dn;
                return [c[0] + t[0] * sl, c[1] + t[1] * sl, c[2] + t[2] * sl];
            });
        };
        const secA = bd.cut0 || flushCut(0) || squareAt(va.x, va.y, va.z, u0);
        const secB = cut1 || flushCut(1) || squareAt(vb.x, vb.y, vb.z, u1);
        // INVARIANT: THE TURN IS READ OFF THE SECTIONS, NOT OFF THE ROLLS. Where an end
        // Full note: docs/INCIDENT_HISTORIES.md#geom_sticks-l2200-the-turn-is-read-off-the-sections-not-off-the-ro
        const faceMark = (sec) => {
            let cx3 = 0; let cy3 = 0; let cz3 = 0;
            for (const q of sec) { cx3 += q[0]; cy3 += q[1]; cz3 += q[2]; }
            const m = sec.length;
            return alongT([(sec[0][0] + sec[1][0]) / 2 - cx3 / m,
                (sec[0][1] + sec[1][1]) / 2 - cy3 / m,
                (sec[0][2] + sec[1][2]) / 2 - cz3 / m]);
        };
        const mA = faceMark(secA);
        const mB = faceMark(secB);
        let tw = 0;
        if (mA && mB) {
            const vA = vOf(mA);
            tw = Math.atan2(
                mB[0] * vA[0] + mB[1] * vA[1] + mB[2] * vA[2],
                Math.max(-1, Math.min(1,
                    mB[0] * mA[0] + mB[1] * mA[1] + mB[2] * mA[2])));
        }
        const bl = len3(vb.x - va.x, vb.y - va.y, vb.z - va.z);
        // INVARIANT: HOW MANY PIECES ONE BOND IS CUT INTO IS A QUESTION ABOUT THE BOND GRAPH, NOT ABOUT THIS FRAME.
        // Full note: docs/INCIDENT_HISTORIES.md#geom-sticks-l2832-how-many-pieces-one-bond-is
        let K = 1;
        if (bd.segA) {
            K = Math.max(K, Math.min(CONTACT_SEG_MAX,
                Math.ceil(bl / bd.segA)));
        }
        // ...AND AN EVEN K WHEN THE BOND IS TWO COLOURS, so a piece boundary
        // lands exactly at the middle and the two halves are whole numbers of
        // pieces. This is the rule that actually decides K on most bonds - 634
        // of 2,432 on 4HHB, 4,062 of 7,070 on 1AOI - so it outranks the rule
        // above and must stay last.
        if (bd.halfC && bd.halfC.a && bd.halfC.b) K = Math.max(2, K + (K % 2));
        const secs = [secA];
        for (let k = 1; k < K; k++) {
            const f = k / K;
            let sec;
            if (mA) {
                const ang = tw * f;
                const ca = Math.cos(ang); const sa = Math.sin(ang);
                const vA = vOf(mA);
                const uk = [mA[0] * ca + vA[0] * sa, mA[1] * ca + vA[1] * sa,
                    mA[2] * ca + vA[2] * sa];
                sec = squareAt(va.x + (vb.x - va.x) * f,
                    va.y + (vb.y - va.y) * f,
                    va.z + (vb.z - va.z) * f, uk);
            } else {
                // NO FACE MARK TO ROTATE. faceMark returns null on a
                // degenerate section - a flat stick, thickness 0 - and with
                // no mark there is no twist either (tw stays 0), so the
                // section does not turn along the bond and interpolating
                // its corners IS the section at f. Forcing this path to run
                // without the guard is what threw on a null mark the first
                // time a bond was cut in two.
                sec = secA.map((q, i2) => [
                    q[0] + (secB[i2][0] - q[0]) * f,
                    q[1] + (secB[i2][1] - q[1]) * f,
                    q[2] + (secB[i2][2] - q[2]) * f,
                ]);
            }
            secs.push(sec);
        }
        secs.push(secB);
        let any = false;
        for (let k = 0; k < K; k++) {
            // the near half takes the first end's colour, the far half the
            // second's; K is even whenever this is set, so the boundary is
            // the middle of the bond
            const segC = (bd.halfC && bd.halfC.a && bd.halfC.b)
                ? (k < K / 2 ? bd.halfC.a : bd.halfC.b) : null;
            if (emitSeg(secs[k], secs[k + 1], k === 0, k === K - 1, segC)) any = true;
        }
        return any;
    };

    // ...and the sticks joined into runs, with their joints closed.
    mergeBondRuns({
        renderer, prims, rotated, project, persp,
        fl, bondList, deg, inc, at,
        stickBox, stickFrame, stickHT, stickHW,
        stickIsFlat, registerJoint, frameProbe,
    });
}

return { mergeBondRuns, drawSticks };
}

window.py2dmolCartoonSticks = createCartoonSticks;
})();
