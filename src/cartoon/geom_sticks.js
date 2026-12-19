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
        // A TETRAHEDRAL CENTRE IS THREE LEGS PLUS ONE. The mitre below
        // walks the legs in angular order about an axis, which is a
        // two-dimensional idea: an sp3 centre has no such order, and
        // forcing one puts the two corners that are meant to be a single
        // point 0.36 A apart - most of a stick's width - which snapping
        // then paints over. So it used to give up here and let the boxes
        // overlap.
        //
        // But four sp3 directions SUM TO ZERO, so the sum of any three
        // is exactly minus the fourth. The mitre's axis for a triple is
        // that sum, therefore the leg left out points exactly back down
        // the axis - straight through the middle of the bottom triangle
        // the mitre already leaves behind. Nothing has to be invented:
        // mitre three (exact, unchanged), and run a COLLAR from that
        // triangle to the fourth leg's section instead of filling it.
        // Measured in tests/junction_sp3.py: the leg leaves 0.00 deg off
        // axis on an ideal centre and 1.1 / 10.6 deg on GDP's two real
        // phosphates, and the mitre's residual goes 0.36 A -> 0.010 A.
        let collarBd = null;
        let collarDir = null;
        let forcedAx = null;
        // ONLY WHERE THE MITRE CANNOT REACH. A PLANAR four-way - a
        // haem's iron, a square-planar metal - stands around its own
        // plane normal and mitres exactly, and must be left alone. It
        // also passes the collar's own test with full marks, because in
        // a planar cross the three remaining legs sum to the opposite of
        // the one left out, so the omitted leg reads as leaving straight
        // down the axis. Gating on "four legs" alone therefore stole
        // every planar centre and distorted the iron. The collar is for
        // centres with NO plane.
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
            // WHICH LEG TO LEAVE OUT IS A PROPERTY OF THE MOLECULE, and
            // has to be decided like one. An IDEAL tetrahedron ties all
            // four triples at exactly 1, and this runs on ROTATED
            // coordinates, so picking the numerical maximum let rounding
            // choose - a different triple per view, and the section
            // visibly rolled 38 deg as the structure turned. So near-ties
            // are broken by the bonded atom's own index, which no camera
            // can change.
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
        // THE LEGS STOP WHERE THEY MEET, AND A POLYGON FILLS THE REST.
        // Each leg is cut by the BISECTOR plane it shares with every
        // neighbour - the same rule a two-way bend already uses - so the
        // boxes cut EACH OTHER rather than being set back from the atom.
        // Where two legs meet, their top faces meet along a ridge; the
        // ridges meet three at a time, and the corners collapse to one
        // point per pair. What is left open is a single polygon at each
        // end - a triangle for three legs, a quadrilateral for four.
        //
        // Checked in tests/junction_math.py: every edge of the finished
        // solid is used exactly twice, for a planar centre, a shallow
        // pyramid and a full sp3 one alike. Nothing is widened, narrowed
        // or sheared: each leg keeps its own square section, and its
        // cut is where the neighbour actually is.
        //
        // THE AXIS the sections are rolled onto is the PLANE'S NORMAL
        // wherever the legs have a plane, and only otherwise the way the
        // tripod points.
        //
        // Deciding that by whether the legs sum to zero is wrong, and
        // wrong in the worst way: a real planar centre is not perfectly
        // symmetric - a haem's ring carbons come out at 127/124/106 -
        // so its legs sum to something appreciable, lying IN the plane.
        // Rolling the sections onto that stands every one of them on
        // edge, and a flat porphyrin comes out twisted.
        //
        // So the plane is looked for first: fit a normal, and if every
        // leg lies near it, that is the axis. A tripod that genuinely
        // has no plane - an sp3 centre, 50 degrees out - falls through
        // to the sum, which is what points along its apex.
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
                // 🔴 CLAMPED, NOT ABANDONED, BECAUSE THIS DECIDES TOPOLOGY.
                // A mitred junction emits two shared end polygons and an
                // abandoned one emits none, so "is this cut too deep" moved the
                // station and face counts - and it is measured from THIS
                // frame's geometry, so a side chain swinging a little flipped
                // it and the station fast path rebuilt the step. Measured on a
                // 25-frame fold with every side chain shown: the stations were
                // exactly 904 plus the number of mitred junctions, which swung
                // between 38 and 56 frame to frame.
                //
                // What the test protects against is a leg cut back so far that
                // the mitre eats it, and clamping gives exactly that protection
                // without changing what is DRAWN: the cut stops at 0.35 of the
                // leg either way. The difference is that the junction keeps its
                // polygons, so the mesh a trajectory steps through has the
                // topology of the BOND GRAPH - which no frame can move - rather
                // than of whichever frame happened to be drawn first.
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
        // NEIGHBOURS ARE SNAPPED TOGETHER. Two legs' cuts land on the
        // same point only where they are mirror images about their
        // bisector; a real side chain is not that even, and the pair
        // came out about 0.03 A apart - a hairline at the ridge. Each
        // shared corner is moved to the midpoint of the two, which costs
        // nothing visible and makes the faces meet exactly.
        //
        // 🔴 WHICH CORNER FACES WHICH NEIGHBOUR IS THE FRAME'S HANDEDNESS,
        // NOT A DISTANCE. This was a nearest-of-four search over the two top
        // corners of each leg and then the two bottom ones - and a search
        // between two points 0.03 A apart is a coin toss that the molecule
        // tosses again on every frame. Measured on an AlphaFold 3 fold with a
        // 43-atom ligand: 70 junctions and 140 pairings on EVERY frame, the
        // same legs in the same order, and the chosen index pair flipping on
        // about eight of them a step. A flip is not harmless - the two
        // neighbours of one leg can land on the SAME corner, which welds three
        // cuts into one point instead of two pairs - so the ligand's 444 faces
        // came out as anything from 568 to 692 outline edges, `refreshSticksFrom`
        // refused the part, and every step rebuilt the whole mesh, protein
        // included.
        //
        // There is nothing to search for. `u` is the AX-WARD vector of the
        // leg's plane, so `v = d x u` is proportional to `d x ax` for every
        // leg alike - which is minus the tangential direction of INCREASING
        // angle about `ax`, the coordinate `ord` sorts on. So a leg's `v`
        // negative corner always faces the NEXT leg round and its `v` positive
        // corner always faces the PREVIOUS one, at every junction and on every
        // frame. With SQ_V = [+1, -1, -1, +1] that is corner 1 and corner 2
        // forward, corner 0 and corner 3 back - and because forward and back
        // are different corners by construction, each leg gives exactly two
        // away and the count cannot move.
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
            // A SHEET'S JOINT IS SEEN FROM BOTH SIDES. ax's sign comes
            // from sign-aligned cross products of the legs, so which way
            // it points is a property of the leg ORDER, not of the view.
            // A solid gets away with that because it emits the polygon
            // twice and the wrong-facing copy is inside the solid; the
            // sheet emits it once, and then that arbitrary sign decides
            // whether the junction is lit or sits at bare ambient.
            // Measured on a flat haem: 10 of 23 joints came out dark -
            // the triangles and squares visible at the junctions. So
            // orient it at the eye, the same rule the flat faces use.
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
                // 🔴 AND A JUNCTION IS STATIONED ONLY WITH THE STICKS IT
                // WELDS TO - the side chains'. `pts` is what makes the WebGL
                // port station this plate, and a ligand's junction carries
                // its faces into the `other` part, which the station table
                // cannot cover: the table then described more faces than the
                // prefix held and was refused, taking the trajectory fast
                // path away from every structure with a ligand in it. Same
                // rule as the stick faces above, asked of the same flag.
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
        // THE COLLAR. The fourth leg leaves down the axis, through the
        // bottom triangle, so that triangle is not filled: it is the far
        // rim of a band running to the fourth leg's own section. Three
        // points to four, stitched by angle about the leg - seven
        // triangles, and every edge of the finished solid still used
        // exactly twice (tests/junction_sp3.py, stage 8).
        // ...but only where there is a solid to collar. At zero
        // thickness the fourth leg's section is a LINE, not a square,
        // and a band stitched from a triangle to a line is degenerate.
        // The three mitred legs still join perfectly well, so the leg is
        // simply left to overlap - what must NOT happen is losing the
        // whole junction, which is what gating the TRIPLE on flatness
        // did: collarBd stayed null, the four-way then hit the tilt
        // bail, and a joined phosphate came apart the moment the
        // Thickness control reached 0.
        let collared = false;
        if (collarBd && !stickIsFlat) {
            const d4 = collarDir;
            const d4ax = d4[0] * ax[0] + d4[1] * ax[1] + d4[2] * ax[2];
            let u4 = [ax[0] - d4[0] * d4ax, ax[1] - d4[1] * d4ax,
                ax[2] - d4[2] * d4ax];
            let u4l = len3(u4[0], u4[1], u4[2]);
            if (u4l < 1e-6) {
                // THE FOURTH LEG LIES ON THE AXIS - which is the whole
                // point of choosing it, and exactly so on an ideal sp3
                // centre, so this branch is the NORMAL case and not an
                // edge one. There is no "ax across the leg" left to roll
                // onto, so the roll has to come from somewhere else -
                // and it must be the MOLECULE. A screen axis here keyed
                // the section to the camera and it rolled 38 deg as the
                // structure turned (smoke test 13). Take it from a
                // sibling leg instead: about 109 deg away, so never
                // parallel, and it turns with the structure.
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

    // A LINEAR RUN IS MERGED, THE WAY A LOOP IS. A chain of atoms each
    // carrying exactly two sticks - a propionate, a vinyl - is one path,
    // and mitring it bond by bond is what wrings it. An exact mitre of
    // SQUARE sections only closes when a section axis is perpendicular
    // to both legs, so each bend pins the roll to its own local plane;
    // along a zig-zag those planes swing, and the box twists to follow.
    // Measured on a heme: 5 bonds twisting 25 to 66 degrees, every one
    // of them touching a two-stick atom.
    //
    // So the run stops being mitred and starts being SWEPT. One section
    // is built per station, perpendicular to the bisector of the two
    // bonds there, and the SAME polygon is handed to both of them: they
    // share a face by construction, which needs no alignment at all and
    // frees the roll. The roll is then carried along by minimal
    // rotation, and whatever residual the far end's junction demands is
    // spread evenly over the run rather than dumped into one bond.
    // Worst twist per bond drops from 40 degrees to 12.
    {
        const legsOf = (a) => (inc.get(a) || []).filter(
            (b) => !b.flat && b.fr);
        // THE PATH THROUGH A THREE-WAY ATOM IS A TOPOLOGICAL QUESTION,
        // not a geometric one. A ring carbon carrying a substituent is
        // trigonal: its three angles come out around 127/124/106, a
        // spread of twenty degrees, so there is no "straight through"
        // pair to pick out by angle - measured on a haem, the widest
        // pair at C2A is a ring bond paired with the PROPIONATE arm,
        // and at NA it is a ring bond paired with the bond to the IRON.
        // Both read as the branch being smoothed into the ring.
        //
        // What distinguishes the ring path is that its two legs lie on
        // a common cycle, and on the SMALLEST one: at NA every pair
        // lies on some cycle, because the macrocycle joins everything,
        // and only ring size separates the five-membered pyrrole from
        // the way round through the iron. So for each pair of legs,
        // measure the shortest way back from one neighbour to the other
        // WITHOUT passing through this atom - that plus one is the
        // smallest ring through both - and take the pair with the
        // smallest, when it is a strict winner.
        //
        // Only where the mitre did not already solve the junction: a
        // mitred one is exact and its legs already share their corners,
        // so there is nothing to gain. And only for exactly three legs
        // - with four the choice is genuinely ambiguous (an iron has
        // two trans pairs, and no run can fork to take both).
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
            // NO CYCLE HERE: THE PATH IS THE TWO LEGS CARRYING MOST.
            // An acyclic branch point has no ring to appeal to, but it
            // is still a chain with something hanging off it, and what
            // separates them is how much structure each leg leads to.
            // Rank every leg by the size of what lies beyond it and take
            // the two largest: on a phosphate that picks the two oxygens
            // continuing the backbone over the two loose ones, and on an
            // ILE it picks CG1 - which carries CD1 - over the bare CG2.
            //
            // EVERY leg is ranked, not only the ones leading onward. A
            // terminal methyl is still a bond that should flow out of
            // the chain rather than sit against it, and on a trimmed
            // side chain there may be only one leg leading anywhere at
            // all: ILE, LEU, VAL and THR all have sp3 branch points with
            // one onward leg or none, and asking for two left them as
            // loose boxes. Ties are broken by the lower atom index -
            // a symmetric centre has no better answer, and any answer
            // beats none as long as it is the same one every frame.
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
            // COMING BACK TO THE START IS NOT THE SAME AS CLOSING ON IT.
            // A ring hanging off a junction - an imidazole on its CG, a
            // phenyl on its CG - is walked out of that atom, round, and
            // back to it, so the walk returns to where it began. But the
            // atom is a JUNCTION, already solved by the mitre, and
            // treating the run as closed makes the sweep join there too:
            // it overwrote the mitre's cut on the two ring legs and left
            // the third carrying the mitre's, so one junction was built
            // by two constructions that disagree. It is only closed if
            // the atom it closes on is a station the sweep may own.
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
                    // A QUARTER TURN IS NOT NOTHING. The square's
                    // OUTLINE repeats every 90 degrees, but its four
                    // faces do not - they carry different normals, so a
                    // section turned a quarter of the way round is lit
                    // differently all along the bond, and reads as a
                    // twist however little the silhouette moved.
                    // Folding the residual to 45 degrees therefore
                    // threw away up to a quarter turn per run and left
                    // it in the geometry: across 53 real ligands the
                    // worst bond twisted 94 degrees, every one of the
                    // worst ten running from a merged seam to a mitred
                    // junction. Only the HALF turn is free, because a
                    // mitred end needs its section on the junction's
                    // plane and either way round satisfies that.
                    while (a > Math.PI / 2) a -= Math.PI;
                    while (a < -Math.PI / 2) a += Math.PI;
                    // A FREE START IS NOT A CONSTRAINT, SO TURN THE
                    // WHOLE RUN. Only a junction pins a roll; at an open
                    // end the section may sit any way round, and the
                    // value the roll rule produced there is arbitrary.
                    // So when a run starts free there is nothing to
                    // spread the residual BETWEEN - rotating every
                    // station by the same amount lands the far end on
                    // its pin and leaves no twist anywhere. Relative
                    // twist is untouched, since each station turns by
                    // the same angle about its own tangent.
                    //
                    // This is what a side chain is: HIS runs CA-CB-CG,
                    // free at CA and pinned at the imidazole, and
                    // sharing the residual out gave 39 degrees on one
                    // bond and 51 on the other where none was needed.
                    //
                    // SPREAD OVER THE BONDS when BOTH ends are pinned
                    // and the residual has to go somewhere. There are
                    // nB bonds and nB - 1 interior stations, and it is
                    // the BONDS that carry it: station i takes i/nB, so
                    // every bond turns the same a/nB, the last one
                    // included. Dividing by nB - 1 instead brought the
                    // last station all the way onto the pin, leaving
                    // the final bond flat and cramming the residual into
                    // the ones before it - on a two-bond run, all of it
                    // into the first. The closed-run case divides by nB.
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
            // 🔴 A STATION EXISTS BECAUSE THE BOND GRAPH SAYS TWO BONDS
            // MEET HERE, so it emits its shared section on every frame. Three
            // geometric exits used to skip one - an unusable bisector, a cut
            // too oblique to fit the bonds, a frame parallel to the plane -
            // and each of them is the SAME fault as the mitre's abandoned cut
            // two hundred lines above: a shared section is one polygon that
            // both boxes end on, and skipping it gives each its own square
            // end. That is a different mesh. Measured on an AlphaFold 3 fold
            // whose ligand is still diffusing, where the bond angles are
            // nonsense early and settle later: of ten stations that reach this
            // test, between 0 and 10 fired per frame - the ratio swinging from
            // 0.75 to 34 - so the ligand's outline moved by forty edges a step,
            // `refreshSticksFrom` refused the part, and the whole mesh rebuilt.
            //
            // So the topology is fixed and the GEOMETRY degrades instead:
            //   - no bisector (the run doubles back on itself) means a plane
            //     square across the outgoing bond, which for antiparallel
            //     tangents is square across the incoming one too. 🔴 NEVER
            //     OBSERVED: 3,343 stations on _traj_3ptb, 3,512 on _traj_1ehz
            //     and 261 over every frame of the diffusing ligand this was
            //     written for, and not one of them had `tIn + tOut` round to
            //     zero. It is here so the rule has no exception - the
            //     alternative at that station is the `continue` this replaced,
            //     which is a topology that depends on the frame - and not
            //     because it was seen. The same goes for the floor under the
            //     narrowing below;
            //   - too oblique means the section is NARROWED until its reach
            //     fits, which is the mitre's clamp by the other handle - there
            //     the cut stops short, here the polygon it cuts with does;
            //   - a frame parallel to the plane takes any perpendicular.
            for (const st of stations) {
                let b = un([st.tIn[0] + st.tOut[0], st.tIn[1] + st.tOut[1],
                    st.tIn[2] + st.tOut[2]]);
                if (!b) b = un(st.tOut) || un(st.tIn);
                if (!b) continue;   // both tangents are zero: no bond at all
                // HOW FAR THE CUT REACHES ALONG EACH BOND, from the PLANE
                // rather than from the bend. A plane whose normal makes an
                // angle phi with a bond carries its corners r*tan(phi) along
                // that bond, and the bisector makes the same angle - half the
                // bend - with both, which is the `r * tan(theta / 2)` this
                // used to say.
                //
                // 🔴 IT HAS TO BE THE PLANE'S because the plane is not always
                // the bisector any more: where a run doubles back there is no
                // bisector to normalise and the section is cut square across
                // the outgoing bond instead. Asked of the BEND, that case
                // reports tan(90 degrees) - so the narrowing below took the
                // section to a POINT at exactly the station the fallback
                // exists to serve. Asked of the plane it reports ~0, which is
                // what a square cut costs. Identical for a bisector, which is
                // every other station.
                const reach = Math.max(slantReach(b, st.tIn),
                    slantReach(b, st.tOut));
                const lenL = len3(st.p.x - st.pPrev.x,
                    st.p.y - st.pPrev.y, st.p.z - st.pPrev.z);
                const lenR = len3(st.pNext.x - st.p.x,
                    st.pNext.y - st.p.y, st.pNext.z - st.p.z);
                const lim = 0.30 * Math.min(lenL, lenR);
                // 🔴 AND THE SECTION IS NOT NARROWED, BECAUSE THE PINCH IS
                // THE THING A READER SEES. This shrank the shared section to
                // `lim / reach` - as far as a twentieth of the width - so that
                // its corners would not reach more than 0.30 of the shorter
                // neighbour along the bond. What that costs is a NOTCH at
                // every sharp elbow: reported as lost faces in the side chains
                // while rotating, and visible on a lysine's zigzag at the
                // reader's own saved view, where each bend showed a step.
                //
                // What the reach costs, on the other hand, is OVERLAP - the
                // section's corners slide along a bond that is already solid
                // and already that colour - and overlap inside an opaque solid
                // cannot be seen. The pre-e915167 code made the same trade by
                // SKIPPING the section at such a station, which left each box
                // its own square end; those ends interpenetrate near the
                // corner and read as closed. Sharing the polygon keeps the
                // topology frame-independent, which is what the station fast
                // path needs, so the polygon stays shared and full width.
                const narrow = 1;
                const secHT = stickHT * narrow;
                const secHW = stickHW * narrow;
                let uS = rej(st.u, b);
                if (!uS) uS = anyPerp(b);
                // ONE POLYGON, TRAVERSED TWO WAYS. The section is built
                // once, in the plane bisecting the two bonds, so both
                // boxes end on the very same four points and the seam
                // is a shared face rather than two faces that have to
                // agree. Taking v from each bond's own tangent instead
                // would rotate one quad against the other by the bend
                // angle - measured 0.32 A of daylight at the join.
                //
                // What does differ per bond is the ORDER. A bond is
                // stored with whatever endpoints it came with, so its
                // tangent may run into this station rather than out of
                // it, which reverses the corner cycle; walking it the
                // wrong way turns the box inside out and culls every
                // face. Reversing v maps the cycle (+u+v, +u-v, -u-v,
                // -u+v) onto indices 1, 0, 3, 2 of the forward one.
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
        // A CONTACT IS CUT INTO PIECES, for the same reason a base
        // plate is: "as one quad a rung carries a single sort key
        // across ~7 A, so it cannot order correctly against everything
        // it overlaps". A contact reaches further than any rung - it
        // joins two residues anywhere in the structure - and as one
        // prim it sorts as though it were all at its midpoint, so it
        // passes in front of what it should go behind and behind what
        // it should cross in front of, along its whole length.
        //
        // Stations are interpolated in 3D and projected one by one, not
        // interpolated on screen: under perspective those are different
        // curves, and it is the DEPTH of each piece that this is for.
        //
        // Cartoon only - this file is the cartoon. The tube path draws
        // its contacts as one stroke and stays that way.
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
                            // THE DEPTH BIAS, so a consumer that reads
                            // POSITION out of the depth channel can take
                            // it back off - see the note where it is
                            // applied. The 2D pass only sorts on that
                            // channel, so moving it does not move the
                            // drawn line; the WebGL2 path unprojects
                            // from it, and a biased z plants the whole
                            // contact half an Angstrom toward the eye in
                            // MODEL space, where it then swings around
                            // with the structure as the view turns.
                            zBias: bd.zBias || 0,
                            pA: p1, pB: p2,
                            sel: bd.sel,
                            // POSITIONAL: the ink pass reads joints[0]
                            // for the START point and joints[1] for the
                            // END. Registering only the outer ends left
                            // the last piece with its outer key in slot
                            // 0, so it capped at its START - an internal
                            // cut, showing as a dark tick across the
                            // contact at some angles.
                            //
                            // The two real ends cap; the internal cuts
                            // get NOTHING. A cap fills the gap an angled
                            // joint leaves, and a contact is a straight
                            // line - there is no gap to fill, so a cap
                            // there is only something extra to see.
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

        // WHICH SURFACE DOES IT LEAVE THROUGH? A ray/slab exit: run out
        // from the CA along the bond and take whichever surface it reaches
        // FIRST, the face at halfT/|d.n| or the side at halfW/|d.s|.
        //
        // Cutting every stick against the FACE, as this used to, assumes
        // they all leave that way - very nearly true wherever the ribbon
        // has a real frame, not true at all where it does not:
        //
        //   |bond . face normal|, 21,274 CA-CB bonds over the whole corpus
        //     helix   0 of 7,607 below 0.17     strand  2 of 4,581
        //     coil    9.5% below 0.17, min 0.0004
        //
        // A helix and a strand FIX the ribbon's roll, so their side chains
        // genuinely come out of the faces. A loop's roll is a free choice
        // made for smoothness, so the side chain points wherever it likes
        // relative to it, and ~10% of the time that is edge-on. Edge-on the
        // cut runs away: each corner slides (offset)/(d.n) along the bond,
        // measured at 0.37/|d.n| Angstrom, which at the observed minimum is
        // 1009 A. THAT is the "random long lines". The exit test takes the
        // worst corner travel over the corpus to 1.0 A.
        //
        // TWO WRONG ANSWERS, both measured, because both look plausible:
        //
        //  - Take the better-CONDITIONED plane, the one the bond meets most
        //    squarely. Fixes the runaway and breaks helices: a helix ribbon
        //    is ~3x wider than thick and its side chains leave at a median
        //    50 deg to the face normal, so |d.s| routinely beats |d.n| on a
        //    bond that plainly exits the FACE. That put the joint out at
        //    the ribbon's edge and the flush contact was gone. The exit
        //    test weighs the angle against how far each surface actually
        //    is, which is the difference.
        //  - Turn the ribbon to face the side chain. The CB axis swings a
        //    median 57 deg between consecutive loop residues against 18 deg
        //    for the frame in use, so the ribbon would tumble through every
        //    loop. Its job is to be smooth; reading the right surface off
        //    it costs it nothing.
        const dx = tip.x - o.x, dy = tip.y - o.y, dz = tip.z - o.z;
        const dl = len3(dx, dy, dz) || 1;
        const onFace = Math.abs((dx * nx + dy * ny + dz * nz) / dl);
        const onSide = Math.abs((dx * ux + dy * uy + dz * uz) / dl);

        // EVERY SURFACE IS AVAILABLE, on every element.
        //
        // A helix was briefly restricted to its two faces, to stop the
        // ATTACHMENT POINT jumping between surfaces when contacts anchored
        // on them. That restriction does not survive the move to cropping,
        // and cannot: a line that genuinely leaves through the EDGE has no
        // face to be cropped at, so halfT/|d.n| runs away with it. Measured
        // on a helix slab, faces-only against the true exit:
        //
        //     90 deg off the face normal   >50 A   against  1.30 A
        //     80 deg                        2.59 A          1.32 A
        //     70 deg                        1.32 A          1.32 A
        //
        // and past 80 degrees the crop guard clamps, taking most of the
        // contact with it.
        //
        // compared as 1/t, so a surface the bond runs parallel to is one it
        // never reaches rather than a division to guard. Both cannot be
        // zero: d is a unit vector, and the two axes span everything but
        // its component along the chain.
        const useSide = (onSide / slab.hW) > (onFace / slab.hT);
        if (useSide) { nx = ux; ny = uy; nz = uz; }
        const sgn = (dx * nx + dy * ny + dz * nz) >= 0 ? 1 : -1;
        // HOW FAR OUT THAT SURFACE IS, and no further: the stick's AXIS
        // lands on it so its box straddles it and the two solids merge with
        // no seam. Clearing the stick's own half-width as well would set
        // them apart and leave a visible joint - and the overlap costs
        // nothing, for the reason the ligand junctions already rely on:
        // where two boxes interpenetrate the hidden-line pass removes
        // whatever is inside. What mattered was starting at the SURFACE
        // rather than at the centre, which is what stopped a side chain
        // sitting half inside the ribbon with no correct paint order.
        //
        // A face sits at the half-THICKNESS, a side at the half-WIDTH -
        // which on a strand is three times further out, so reading the
        // wrong one would plant the cutting plane inside the ribbon or well
        // outside it.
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

    // THE STICK SECTION'S THICKNESS, resolved here because two passes need
    // it: the box builder far below, and the side-chain cut in the loop
    // that follows, which has to know how far its corners will travel
    // before it agrees to make the cut. See the long note at the box
    // builder for why a stick stops thickening before the ribbon does.
    // ...AS THE READER ASKED. This rule asks whether the value is EXACTLY
    // zero - plain cartoon saying "flat is the look" - and the GPU's floor
    // made that false, giving every side chain the ligand's own 0.5: fat 3D
    // side chains in flat ribbons. One helper, so the two stick rules cannot
    // read different numbers.
    // ...and the half-width beside it. Both come from module scope, where
    // cartoon/paintgl.js can ask the same question: it has to know when the
    // flat decision below changes under a zoom.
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
    // A CONTACT IS A FLAT BRIGHT STROKE. That is the default and it is a
    // deliberate one: a contact is annotation OVER the picture, not part of
    // it, and anything with a lit surface and an outline reads as part of
    // it however carefully it is attached.
    //
    // Drawing it as a solid was tried - a box, then a cylinder, both
    // attached the way a side chain is, with each end's section cut into
    // the ribbon's own plane so it lies in the surface. The attachment is
    // the good part of that and the machinery for it is still here, behind
    // this flag, because it is the section that was wrong rather than the
    // join. Set cartoonContactBoxes = true for the solid, and
    // cartoonContactSides for its section: 4 is a square rod, 10 a
    // cylinder. Both are painted unlit, one flat colour.
    const contactBoxes = renderer.cartoonContactBoxes === true;
    // ROUND, not square. A contact is a tie between two residues rather than
    // a piece of chemistry, and a square rod reads as the latter - the flat
    // faces catch the light in bands and the corners give it an orientation
    // it has no business having. A tube has neither: it is the same solid
    // from every side, which is what an annotation that happens to be three
    // dimensional should be. It attaches exactly as the square did - the
    // ring rolls onto the ribbon's face and its section is cut into that
    // plane, so the end lies in the surface as an ELLIPSE instead of a
    // square, which is the same connection and a quieter join.
    //
    // 10 facets: at a contact's width on screen the silhouette is smooth
    // by 8, and the outline pass puts ink on exactly the two rails that
    // are the silhouette, so the facet count costs geometry and nothing
    // else. Set cartoonContactSides to 4 for the square.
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
        // PROLINE'S RING CLOSES ON A BACKBONE ATOM, and the backbone here is
        // a solid. Its N sits 1.46 A from the CA - inside the ribbon at any
        // normal width - so the arm that closes the ring ran into the slab
        // and vanished, and the pentagon read as a loop diving through the
        // tube.
        //
        // THE WHOLE RING MOVES, as one. Lifting the buried atom alone bends
        // the pentagon: that vertex ends up on the face while the other
        // three stay where they were, and a ring with one corner pulled in
        // is a worse drawing than one sitting a third of an Angstrom out.
        // The shift is what it takes to bring the buried atom to the nearer
        // FACE of the slab, along that face's normal, and every atom of the
        // residue takes it - so the ring keeps its shape and rests on the
        // ribbon instead of cutting through it. The two bonds back to the
        // CA stretch by the same amount and stay anchored, and the existing
        // cut at the surface takes care of where they meet it.
        //
        // Only what is DRAWN moves. The atoms keep their measured positions
        // for everything else - element colour, picking, the distance
        // search - which is the same split a base plate makes when it runs
        // from its ribbon's face rather than from the trace inside it.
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
        // A SIDE CHAIN LEAVES THROUGH THE RIBBON'S FACE, not out of its
        // middle. Its CA end is a backbone position, which is the CENTRE of
        // the slab - so the first stick began inside the ribbon, the two
        // solids interpenetrated, and no paint order was correct for both:
        // seen along a sheet the side chains printed over the backbone.
        //
        // This is what a base plate already does, and for the same reason -
        // "a rung runs from its own ribbon's FACE to the centre of the
        // pair, so it never crosses either backbone it connects". Moving
        // the start out to the surface separates the two solids, and then
        // ordinary depth sorting is enough.
        //
        // Only the CA END moves. The side-chain atoms stay exactly where
        // they were measured - their direction is real geometry (see the
        // flattening note in the posArr pass) and this must not rotate it.
        // It also closes the gap flattening leaves: the stick now starts on
        // the ribbon you can see rather than beside it.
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
                    // THE BOND KEEPS ITS OWN AXIS. It used to have this end
                    // MOVED out to the ribbon's surface, which is a shift
                    // along the face normal - sideways to the bond - so the
                    // stick stopped being collinear with the CA-CB bond it
                    // represents and leant off it by the slab's
                    // half-thickness. What actually happens physically is
                    // that the bond runs all the way to the CA and the
                    // BACKBONE CUTS IT: the stick is whole, and the slab's
                    // surface takes a slice off the end. Where that slice
                    // falls along the bond then depends on the thickness,
                    // which is right - a thicker ribbon swallows more of it.
                    //
                    // So only the cutting plane is recorded here; the end
                    // point stays where the atom is. (Recorded just below,
                    // once the end index is known.)
                    // ROLL THE SECTION ONTO THE RIBBON. A stick's square is
                    // otherwise rolled by its neighbours, so it meets the
                    // surface at whatever angle that happened to give and
                    // the joint shows a corner. Taking the ribbon's face
                    // normal as the section's thickness axis lays the box's
                    // flat faces parallel to the ribbon's own and its width
                    // across the surface - which is what a base plate does
                    // at its joint, "matches the ribbon's own half-width and
                    // side vector, so the two line up exactly".
                    // which END of this bond is the ribbon one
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
                    // THE CORNERS MUST NOT TRAVEL PAST THE BOND. Each one
                    // slides along the bond by (its distance from the
                    // plane)/dn, so the section stretches by 1/dn - and a
                    // cut that carries a corner beyond the far atom is no
                    // longer a slice of THIS bond at all. Choosing the
                    // right surface above already bounds dn well away from
                    // zero (worst 0.101 over the corpus, against 0.0004
                    // when the face was assumed); this is the backstop for
                    // the residual, and it is expressed in the quantity
                    // that actually breaks rather than as an angle.
                    //
                    // The plane sits `off` out from the CA and the section
                    // reaches half its own thickness either side of that,
                    // so the furthest corner is (off + halfThick)/dn.
                    const off = len3(face.x - (a1 ? v2.x : v1.x),
                        face.y - (a1 ? v2.y : v1.y),
                        face.z - (a1 ? v2.z : v1.z));
                    scRollFlush[scEndIdx] = dn >= SC_FLUSH_EPS
                        && (off + stickHT) <= dn * dl;
                }
            }
        }
        // A CONTACT RUNS CA TO CA AND THE RIBBON CROPS IT - the same
        // thing the backbone does to a side chain, and for the same reason.
        //
        // It used to be drawn from CA to CA with nothing removed, and a CA
        // is the CENTRE of the slab, so both ends began buried inside the
        // ribbon they point at: line and slab interpenetrate, no paint
        // order is right for both, and the contact reads as passing THROUGH
        // the backbone. So the line keeps its full CA-to-CA axis and each
        // end is cut back to where it leaves the slab - a crop along its
        // own direction, which cannot tilt it off the two residues it
        // names.
        //
        // WHERE THE CROP FALLS DEPENDS ON THICKNESS AND WIDTH, because the
        // slab it is leaving has both: the exit is the nearer of
        // halfT/|d.n| and halfW/|d.s|, bounded by the residue's own
        // half-step along the chain. A thicker or wider ribbon swallows
        // more of the contact, which is what those controls are for.
        //
        // Anchoring each end at the surface point straight out from the CA
        // was tried instead. It puts every joint at the same spot, but the
        // line then no longer points at the partner - each end is displaced
        // by up to the ribbon's half-extent, about 23 degrees of bearing
        // over a 6 A contact - and a contact's whole job is to say WHICH
        // TWO residues are in contact.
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
            // ...AND THEN IT ATTACHES THE WAY A SIDE CHAIN DOES. The crop
            // above puts each end ON the surface, which stops the two
            // solids interpenetrating; what it cannot do is make the end
            // look like it belongs there, because a perpendicular cut
            // across a bond that meets the ribbon obliquely is a square
            // standing on a slope. The same surfaces the crop just found
            // are handed on as roll planes, so each end's section is rolled
            // onto the ribbon's own face and sliced into its plane - the
            // side chain's "square that lies on the backbone", at both ends
            // instead of one.
            //
            // A contact is the only bond that can need this at BOTH ends,
            // which is why the roll data is a pair.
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
                    // ...AND THE SECTION'S CENTRE MUST BARELY MOVE. The end
                    // has already been cropped ONTO this surface, so the
                    // slice should only tilt the square, not slide it: the
                    // centre travels ((plane - end).n)/dn, and where that is
                    // more than the crop itself the two disagree about where
                    // the surface is and the cut is not a slice of this bond
                    // any more. Measured at 150 degrees off the face normal,
                    // where it reached -1.29 A of "crop" on a slab 1.1 A
                    // thick - backwards, and further than the slab is deep.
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
        // A CONTACT SORTS ON ITS NEAR SURFACE. It is drawn as a flat stroke
        // but stands for something with thickness, so what should sort is
        // the surface facing the viewer, not the centre line. The case that
        // matters is a contact joining two parts at the same depth - two
        // strands of a flat sheet above all - where the centre lines
        // coincide and the order is a coin toss.
        //
        // ...UNLESS THE RIBBON IS THICKER, in which case it genuinely is in
        // front and should cover the contact. So the bias is the difference
        // of the two radii and never negative.
        //
        // IT GOES IN THE DEPTH CHANNEL, not on the sort key. project()
        // returns [x, y, z, pe] with z the world depth in Angstrom, and
        // that third slot is what the painter sorts on AND what the ink
        // pass registers as an occluder. Biasing only the sort key - as
        // this used to - left the two modelling different solids: the
        // painter drew the contact over a ribbon while the ink pass still
        // believed the ribbon was in front, so the ribbon's outline showed
        // through the contact. Biasing the channel keeps them agreed, and
        // costs nothing: x and y are already fixed, so the drawn line does
        // not move.
        // ...AND A BOX DOES NOT NEED IT. The bias exists because a flat
        // stroke "stands for something with thickness" and has no near
        // surface of its own to sort on. A box has one, so biasing it as
        // well would push it in front of things it genuinely sits behind.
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
        // pA/pB keep the FULL projected points ([x, y, z, pe]) alongside the
        // flattened screen coords, because the ink pass needs the
        // perspective attribute to occlusion-test against these - see the
        // 'line'/'dot' occluder branches.
        // Selected? Generic prims (ligand atoms and their bonds, contacts,
        // explicit bonds, lone dots) are not ribbon pieces, so they carry no
        // ink curves - without this a selected ligand showed no outline at
        // all while the backbone around it did.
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
                // WHERE THE TWO ENDS ARE DIFFERENT ELEMENTS, what each half
                // should be. The box is cut at its middle and painted from
                // this - see the K loop in stickBox.
                //
                // OFF THE COLOUR ARRAY THIS RENDER WAS GIVEN, never off the
                // renderer: colour arrays are cached, and a half-colour list
                // held separately gets served beside a DIFFERENT segment
                // list - the halves then land on whatever bond now sits at
                // that index, and carbon bonds come out red.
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

    // BONDS JOIN UP INTO RUNS before they are drawn, the same way the
    // backbone's intervals do. One primitive per bond meant one round cap
    // per bond END: at every junction the later-painted bond laid its
    // full-width shadow band over its neighbour's narrow highlight, so each
    // bond read as a separate capsule and a ligand came out as a string of
    // sausages. A run is a single polyline, stroked once per band, so the
    // joints inside it are lineJoin's problem and simply disappear.
    //
    // A run stops where the chain branches (an atom with three bonds is a
    // fork, and there is no single polyline through it), and wherever
    // colour, width or kind changes - a run has one of each.
    // How many bonds each atom carries, and which they are. Needed by the
    // sticks (a cap ring is drawn only where an atom has ONE bond, and the
    // section's roll is read off the neighbours) and by the run merging
    // below, so both read one copy.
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
    // --- LIGAND STICKS ---------------------------------------------------
    // One box per bond, running atom to atom. Boxes at a shared atom simply
    // OVERLAP: the union of two opaque solids is a solid, and every part of
    // one that lies inside the other is behind its surface, so the ink
    // pass removes it. There is no junction geometry, so there is nothing
    // at a junction to get wrong.
    //
    // The section's ROLL comes from the local plane normal - the sum of
    // t x (q - mid) over the bonded neighbours of both atoms. Each term is
    // perpendicular to the bond and to the plane through it and that
    // neighbour, so bonds sharing a plane come out sharing their face
    // planes exactly (measured: 0.0 degrees around an aromatic ring).
    // It is built from the molecule, so it turns with it.
    // WHAT THE SECTION IS: v spans the width, u the thickness - u being the
    // axis a mitre rolls onto its junction plane, which is what makes it the
    // thickness direction everywhere below. The numbers, the preset rule and
    // the flat test are all `stickHalfThickness` / `sectionIsFlat` at module
    // scope, because cartoon/paintgl.js has to ask the same question; the
    // pair is destructured at the top of this function, ABOVE the generic
    // segment loop, since the side-chain cut needs the half-thickness to know
    // how far its corners will travel.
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
        // Each neighbour gives t x (q - mid), which is perpendicular to
        // the bond and to the plane through it and that neighbour. They are
        // summed to average out of a noisy environment - but the sign of
        // each term depends on WHICH SIDE the neighbour is on, so a
        // symmetrically substituted centre (the commonest kind: a trigonal
        // carbon with two neighbours either side) cancels to nothing and
        // the rule falls through to its fallback, leaving the section
        // rolled arbitrarily. So each term is flipped to agree with the
        // first before adding: a plane has a normal, not a signed normal.
        // Each neighbour gives t x (q - mid), which names a PLANE through
        // the bond - a direction with no sign to it. Averaging such things
        // by flipping each term to agree with the running total works until
        // a term lands square across that total: the sign is then decided
        // by whichever way the rounding fell, and at a tetrahedral centre,
        // where the remaining neighbours sit symmetrically about the bond,
        // that is exactly what happens. The inputs are ROTATED coordinates,
        // so it fell differently at different viewing angles and the roll
        // jumped between two answers 60 degrees apart - the boxes spun and
        // flickered as the structure turned.
        //
        // Undirected directions are averaged by DOUBLING THE ANGLE, where
        // a direction and its opposite land on the same place and there is
        // no sign to get wrong. The basis it is measured in cancels out of
        // the answer, so any perpendicular pair will do.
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
        // ...and if there are no neighbours to read - an isolated bond -
        // there is nothing in the neighbourhood to read a roll from. A
        // section still has to be rolled SOMEHOW, and the one thing that
        // must not decide it is the view: a square has only four-fold
        // symmetry, so a roll taken off a screen axis stays put while the
        // structure turns under it, and the rod visibly refuses to rotate.
        // Measured on a lone centred bond: 34 degrees of drift across 16
        // viewing angles.
        //
        // So the choice is made in MODEL space, where the molecule sits
        // still, and carried into view space by the same rotation that put
        // the coordinates there. Any fixed axis will do as the seed - what
        // matters is only that it is fixed in the MOLECULE.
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
        // Each fallback is a direction the MOLECULE supplies, so it turns
        // with the structure: a neighbour first, then the line back to the
        // centre of the view volume. The axis triple at the end is fixed in
        // VIEW space and so does not - but by then the bond has no
        // neighbours and no offset from the centre, and a lone rod on the
        // axis looks the same whichever way its square is rolled.
        // Either end's surface will do as the SEED: it only sets which way
        // the square is rolled along the whole bond, and each end is then
        // cut into its own plane on top of that. End 0 first so a side
        // chain, which only ever has one, is unchanged.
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
        // The four corners at each end: the mitred quad where a junction
        // solved one, otherwise the plain square section.
        // ONE SECTION FRAME PER END, not one per bond. A mitred end is
        // rolled onto its own junction's plane, and a bond running between
        // two junctions in different planes has to TWIST from one to the
        // other along its length - the ruled side faces do exactly that.
        // The half turn is a symmetry of a square, so the far end's sign is
        // flipped where that turns it the shorter way, keeping the twist
        // under 90 degrees; past that a square prism starts to pinch. That
        // flip relabels the corners by two places, so a mitred quad already
        // written in the other sign is rotated to match rather than being
        // rebuilt.
        // AN UNPINNED END TAKES THE OTHER END'S ROLL. Only a junction or a
        // sweep fixes a section; an end with neither is free to sit any way
        // round, and the value the roll rule produced there is arbitrary.
        // Keeping it anyway is twist for nothing: the bond turns from that
        // arbitrary roll to whatever the pinned end needs. A terminal bond
        // off a junction is the common case - measured on an ILE with its
        // sp3 centre mitred, CA-CB turned 28 degrees and CB-CG2 24, both
        // with a free far end that could simply have matched.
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
        // segC: the colour for THIS sub-segment. A box is already cut into
        // K pieces that SHARE their sections - that is how twist is handled
        // - so giving the pieces different colours cuts a bond in two
        // without cutting the solid: no second box, no abutting caps, no
        // seam to ink, and nothing added to any graph. It is the machinery
        // that was already here.
        // THE SECTION TABLES ARE THE BOND'S, not the segment's - bSides
        // does not change between a bond's pieces - so they are looked up
        // once here rather than once per emitSeg call.
        const RT = ringTables(bSides);
        const SF = bFlat ? STICK_FACES_FLAT : RT.faces;
        const emitSeg = (secA, secB, firstSeg, lastSeg, segC) => {
        let stA; let stB; let segId;
        // ASKED OF THE BOND, ONCE, and asked HERE because the stations below
        // need it too - it used to be computed further down, for the face loop
        // alone.
        const bondSc = bondTouchesSidechain(scMap, bd.a, bd.b);
        // 🔴 ONLY A SIDE CHAIN'S STICKS CARRY STATIONS, BECAUSE ONLY THEY ARE
        // IN A PART THE TABLE CAN COVER. The mesh is ribbon, then side chains,
        // then `other` - ligands, base plates, contacts - and the station
        // table describes a PREFIX of it. A ligand's sticks are four-sided
        // like a side chain's, so they were stationed and counted by the
        // table, which then described more faces than the prefix holds and
        // was REFUSED outright: `the station table describes 4298 faces and
        // the mesh holds 4150`.
        //
        // What that cost is the whole trajectory fast path for any structure
        // with a ligand in it - measured as every frame rebuilding on 3PTB,
        // 4HHB and a 41-model diffusion trajectory with a bound peptide. The
        // limitation was known and written down here; this is the fix.
        //
        // The ligand's sticks are rebuilt by refreshSticksFrom like the rest
        // of `other`, which is where they were being drawn from anyway.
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
        // Orientation against the EYE RAY, taken once at the bond's middle
        // - the same quantity the ribbon uses, for the same reason: under
        // perspective the rays diverge, so a face near the edge of the
        // canvas can look at the eye while its normal's raw z is negative.
        //
        // IN VIEW SPACE, WHERE THE NORMALS LIVE. The camera sits at
        // (0, 0, fl) in Angstroms, so the ray from a point to the eye is
        // simply (-x, -y, fl - z) there. Feeding the PROJECTED point in
        // instead mixes spaces: screen x and y carry the canvas-centre
        // offset and the pixel scale while z stays in Angstroms, so the
        // centre offset dominates and the "eye ray" points off sideways.
        // Faces that plainly face the viewer then test as back-facing and
        // are culled - whole sides of a stick go missing, but only under
        // perspective, because ortho never evaluates this branch.
        // ONE SUM, TWO DIVISORS. This mean and the solid's centre below
        // walked the same corners in two passes - and they are NOT the same
        // point: one divides by a literal 8 and the other by W.length, which
        // part company the moment a bond is a TUBE rather than a box. So the
        // sum is shared and the two divisions are not.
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
        // ONE NORMAL PER FACE, taken from the face's own corners rather
        // than from the box's axes. A mitred end is an OBLIQUE cut, so its
        // outward normal is the mitre plane's, not the bond axis: culling
        // and lighting it as though it faced along the bond drops it at the
        // wrong angles, which shows as a hole where the junction should be.
        // The cross product of the diagonals also copes with a face that is
        // slightly non-planar, which a twisted box has.
        // the mean of all eight, which is inside any convex solid; the
        // midpoint of two opposite corners is not, once an end is cut
        // obliquely, and a centre outside the box flips some of its
        // normals inward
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
            // NEWELL, over however many corners the face has. A tube's
            // caps are n-gons, and the two-diagonal cross product is only
            // the quad's special case of this - it reads f.q[3] and there
            // may not be one. Newell is also the right answer for a
            // non-planar face, which a twisted side facet is.
            // THE FACE'S CORNERS ARE INDICES INTO W, so they are read
            // through f.q rather than gathered into an array of their own:
            // `f.q.map((vi) => W[vi])` built a closure and a four-slot array
            // for every face of every segment, and the three loops below are
            // the only readers. (`p0`/`p1` stood here, declared and never
            // used.)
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
            // A TWISTED BOX HAS NON-PLANAR SIDES. Once an end is rolled onto
            // its junction's plane the bond turns along its length, and a
            // side face is then a ruled surface, not a flat quad: it can
            // face the eye down one half and away down the other. Culling
            // it on the averaged normal alone throws the whole face away
            // and takes the visible half with it. So the face is kept if
            // EITHER of its triangles faces the eye, while the averaged
            // normal - which is what the surface does on the whole - still
            // decides how the face is lit and how squarely it reads.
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
        // ONE PRIMITIVE PER FACE, not per box. Prims carry a single depth
        // key and are painted in that order, and a whole box is far too big
        // to have one: where two boxes overlap at an atom their ends
        // interleave, so sorting by box paints a surface that is behind
        // over one in front. Measured on a real heme, 3.3% of the pixels
        // where sticks overlap had a farther face painted last - which is
        // seen as a chunk of the stick missing. A face is small and flat,
        // so its own centroid depth is an honest key.
        //
        // Every face is emitted, including the ones turned away. They are
        // not painted, but they belong in the occluder sets: the cap faces
        // at a shared atom are what hides the neighbouring box's buried
        // edges.
        for (let fi = 0; fi < SF.length; fi++) {
            const f = SF[fi];
            // A CAP IS INTERIOR EXACTLY WHEN ITS END WAS CUT. An interior
            // face has material on both sides, and painting one is a fault
            // no depth sort can repair: it is front-facing for exactly one
            // of the two solids that share it, and that one paints it over
            // its neighbour. From behind a bend it read as a panel laid
            // across the joint.
            //
            // An end is cut in exactly two situations, and both put solid
            // on the far side:
            //   MERGED SEAM  - the neighbouring box holds the identical
            //                  polygon, so the two are face to face;
            //   MITRED JOINT - the cut quad is the side wall of the little
            //                  prism in the middle, which is solid and is
            //                  filled top and bottom.
            // Checked rather than assumed: with the cut quads dropped, the
            // remaining faces use every edge exactly twice - a closed
            // surface - for 3-way and 4-way junctions alike, so nothing can
            // show through. See tests/junction_math.py.
            //
            // An end that is FREE, or that merely OVERLAPS its neighbours
            // (a tetrahedral centre, where there is no shared plane and so
            // no prism), is never cut, and its cap is boundary. Suppressing
            // those by degree alone opened real holes - 2.7% of a three-way
            // planar centre's area, 3.1% of a heme's.
            // A SIDE CHAIN'S CA END KEEPS ITS CAP ONLY IF THAT CAP LIES IN
            // THE RIBBON. Cut into the surface plane it IS the square lying
            // on the backbone, and drawing it is what closes the box - drop
            // it and you see in through the end. Where the cut declined -
            // the bond running too nearly along the surface to solve - the
            // cap is back to being perpendicular to the stick, a lid at the
            // wrong angle over the join, and is buried instead, exactly
            // like the internal joints the same flag already covers.
            // WHICH END this cap belongs to: ax 2 is the pair of end
            // sections, and its sign says which.
            // ...AND ONLY ON THE RUN'S OWN OUTER ENDS. A long bond is cut
            // into pieces, and every piece reads the same bond record - so
            // each of them thought its end sections were the ones meeting
            // the ribbon. The interior ones are buried and never painted,
            // so it did not show as a wrong face, but it did suppress their
            // ink and mark them as bases. A contact makes it easy to hit:
            // it is the one bond long enough to be cut routinely.
            const capEnd = f.ax === 2
                ? (f.sgn < 0 ? (firstSeg ? 0 : -1) : (lastSeg ? 1 : -1))
                : -1;
            const capRolled = capEnd >= 0 && !!(bd.rollN && bd.rollN[capEnd]);
            const capFlush = capEnd >= 0 && !!(bd.rollFlush && bd.rollFlush[capEnd]);
            const scEnd = capRolled && !capFlush;
            // THE BASE: the square that lies flat on the backbone, at the
            // end of the side chain that was cut into the ribbon's own
            // plane. It is a real face and is painted; what it does not get
            // is a RING OF INK around it. A side chain is part of the
            // residue, not an object standing on it, and an inked ring says
            // the opposite - it draws the join as a seam. Dropping it also
            // makes the one thing that can go wrong there far less visible:
            // where the box pokes a little through the ribbon surface, an
            // untraced edge reads as nothing much and an inked one reads as
            // a mistake.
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
                // 🔴 IS THIS BOND PART OF A SIDE CHAIN? Asked of BOTH ends,
                // which is the whole subtlety: the CA-CB bond has one end in
                // the side-chain map and one on the backbone, and a consumer
                // classifying by `gs0` - which is min(a, b), the CA - reads it
                // as backbone while the CB-CG bond beside it reads as side
                // chain. Those two share a welded face, and splitting the mesh
                // on that classification broke 50 of 702 welds on 4HHB: the
                // doubled lines the weld exists to remove, at every
                // attachment. Only the drawing knows which bonds it drew for a
                // side chain, so it says so here.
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
                // DOUBLE-SIDED, and a consumer has to be told. At zero
                // thickness the box collapses to ONE quad with nothing
                // behind it (STICK_FACES_FLAT), and the rule above is
                // `orient it at the eye` - which is a per-VIEW decision.
                // A consumer that keeps the geometry and re-lights it from
                // a new angle (the WebGL2 port) must redo that, or it
                // lights the face from wherever the camera was when the
                // prims were taken and back-face culls it the moment the
                // model turns - every side chain vanishing as it goes
                // round. Absent on a solid stick, where each face has a
                // real outward direction.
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

        // INK: THE SILHOUETTE, AND NOTHING ELSE. An edge is drawn only
        // where one of the two faces meeting along it faces the viewer and
        // the other does not. An interior crease - both faces visible, the
        // edge you see running along a stick - fails that test by
        // construction, so no line can ever cross a face. There is no
        // fallback branch here for foreshortened bonds: when a bond points
        // at the viewer the test simply yields fewer edges, which is right,
        // because there is less outline to draw.
        //
        // Cap rings are dropped at any atom that carries another bond:
        // there the ring is inside the neighbouring box, and inking it is
        // exactly the line ruled across the stick that this whole rewrite
        // is about.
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
            // A SILHOUETTE EDGE LIES ON THE OUTLINE. That is what the word
            // means, and for a convex box with flat faces the front/back
            // test below delivers it. A junction solved out of plane does
            // not give a box like that: its section is rolled onto the
            // junction's plane at one end and carried at the other, so the
            // side faces are RULED and the test can pass for an edge that
            // sits well inside the shape. Drawn, it is a line ruled across
            // the face - the exact fault this whole construction exists to
            // avoid. Measured on a 3-legged centre lifted out of plane, it
            // reached 12 px inside at 25 degrees of pyramidalisation.
            //
            // So the rule is checked against the outline itself: the hull
            // of the box's own eight projected corners. An edge both of
            // whose ends lie clearly inside it is not a silhouette, whatever
            // the face test says.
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

        // BREAK THE BOND UP TO GIVE THE TWIST SOMEWHERE TO GO. The two ends
        // of a bond can be pinned by different things - a junction's plane
        // at one, a sweep's carried frame at the other - and where those
        // disagree the section has to turn on the way across. Over a single
        // box that turn happens all at once, and the stick reads as wrung.
        // Split into enough pieces and the same total turn is shared out:
        // each piece carries the SAME shape, only less of the rotation, and
        // consecutive pieces hold the identical section polygon between
        // them so no seam can open.
        //
        // The count comes from the turn itself, so a straight bond stays a
        // single box and pays nothing. Only the interior sections are new
        // geometry; the two ends are exactly what they were, mitre or
        // sweep or square.
        // THE SECTION. Four corners is a square box; more is a tube, and
        // the ring is the SAME shape the square is - u is the thickness
        // axis and v the width, so a tube with unequal half-sizes is an
        // ellipse, and it rolls onto the ribbon and cuts into its plane
        // through exactly the code the square does. The 4-point case keeps
        // its own corner list so a ligand stick is unchanged: a generated
        // ring of 4 would be the same square rotated 45 degrees.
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
        // A SQUARE THAT LIES ON THE BACKBONE.
        //
        // A stick's end section is perpendicular to the STICK. Where it
        // meets the ribbon that is the wrong plane: unless the side chain
        // happens to leave exactly along the face normal, a perpendicular
        // cap cuts down through the surface on one side and lifts off it on
        // the other, and no amount of placing or rolling the box makes that
        // edge sit flat. What lies flat on the ribbon is a section in the
        // RIBBON's plane, so the four corners are slid along the bond until
        // they reach it - an oblique cut, the same thing a mitred junction
        // does to a leg, and the answer to "how would you draw a square
        // that lays on the backbone".
        //
        // Declines only when the bond runs exactly ALONG the surface, where
        // it never meets the plane and the slide is unbounded. There is no
        // angle cutoff above that - see SC_FLUSH_EPS.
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
        // THE TURN IS READ OFF THE SECTIONS, NOT OFF THE ROLLS. Where an end
        // is cut by a junction its corners come from the corner solve, and
        // the roll is only the axis that solve was built on - at an oblique
        // cut the two are not the same, and the roll angle can read as
        // nothing while the corners are most of a quarter turn apart. Since
        // it is the CORNERS that the side faces connect, and the corners the
        // eye sees, the section is asked directly: corners 0 and 1 are the
        // +u pair, so their midpoint marks that face, and the angle between
        // those marks across the bond is the turn to be shared out.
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
        // 🔴 HOW MANY PIECES ONE BOND IS CUT INTO IS A QUESTION ABOUT THE
        // BOND GRAPH, NOT ABOUT THIS FRAME. It used to be cut until no piece
        // twisted more than MAX_SEG_TWIST - and the twist is the rotation of
        // the section frame between the two ends, which every frame of a
        // trajectory moves. So a side chain turning a little further asked for
        // another piece, that piece is stations and faces, and the station fast
        // path refused the step: 20 of 24 steps of a 25-frame fold rebuilt with
        // "the station mapping moved", with the ribbon itself rock steady.
        //
        // Both halves of the old rule are still here where they are constant:
        // a CONTACT raises K by its own pitch over its length, and a
        // two-coloured bond takes an even K so a piece boundary lands at the
        // middle. What has gone is the term measured from the drawn frame.
        //
        // 🔴 WHAT IT COSTS is the case that rule was written for: a bond
        // carrying real twist now spans it in one ruled piece, whose two
        // triangles fold. That was measured before it was accepted - at 4
        // degrees per segment against the shipped 18, over a full rotation of
        // this fold with every side chain shown, 16 of 18 angles are pixel
        // IDENTICAL and the two that differ do so by 227 and 51 pixels. The
        // twist rule was paying for itself on 15 bonds of 791 (its own note),
        // and it was costing every trajectory its fast path.
        //
        // What that rule knew, kept because it is still true of the geometry:
        // twist is the rotation of the section frame between a bond's two ends,
        // so a SHORT bond can carry all of it and a length gate (`bl > 3.0`)
        // refused all fifteen of 3PTB's twisted bonds, the worst 2.72 A turning
        // 59 degrees. And a CONTACT twists not at all while crossing the whole
        // structure, so its pitch (`bd.segA`) raises K by LENGTH - which is why
        // that term survives here and the twist one does not.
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
