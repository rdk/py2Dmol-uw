// ============================================================================
// src/cartoon/geom_nucleic.js
// ---------------------------
// Nucleic base-plate generation, base-pair prediction, and nucleic ribbon
// frame helpers extracted from src/cartoon/geom.js.
// Loaded before src/cartoon/geom.js; registers window.py2dmolCartoonNucleic.
// ============================================================================
(function () {
'use strict';

function createCartoonNucleic(host) {
const {
    LIGHT, NA_AXIS_WIN, NA_JOINT_CLEAR, NA_PLATE_SEG, len3, subFloor,
    NA_AXIS_OFF, NA_BASE_SEP_MAX, NA_COPLANAR_MIN, NA_GROW_ROUNDS,
    NA_PAIR_IDEAL, NA_PAIR_MAX, NA_PAIR_MIN, NA_PAIR_SEQ_GAP, NA_PURINES,
    NA_RISE_MAX, NA_RISE_MIN, NA_RUN_W, NA_WOBBLE_RUN_W, cellKey,
    predictBaseFrames, NA_BASE_DIR_D, NA_BASE_DIR_R, NA_LOCAL_DIR_D,
    NA_LOCAL_DIR_R, NA_TRACK_DEFAULT, NA_TWIST_MAX,
    _drNaAxisAt, _drNaTanAt, _drOrtho, _drWrapIdx,
} = host;

/**
 * The rungs of a duplex: one plate per base, cut where it meets the rail.
 *
 * FIVE HUNDRED AND EIGHTY-EIGHT LINES OUT OF render(), which was 6,890 and is
 * the largest single thing in this repo. Base plates are a self-contained
 * question - given the nucleic frames and the smoothed rails, which residues
 * show a plate and what shape is it - and they touch nothing after them:
 * everything they produce goes into `prims` and `renderer._naPick`.
 *
 * It takes a state object rather than twenty-two arguments, the same shape
 * core/mol.js hands _paintTubeSegments. The other five names the range reads -
 * LIGHT, NA_AXIS_WIN, NA_JOINT_CLEAR, NA_PLATE_SEG and subFloor - are declared
 * at this file's own scope and need no passing; free_vars lists them because
 * they are outside the RANGE, not because they are out of reach.
 *
 * @param {object} S - what render() worked out before it got here
 */
function buildBasePlates(S) {
    const { renderer, prims, colors, n, vis,
            project, persp, fl, naPos, naFrames, rbfP,
            pairOf, bbSeg, frameProbe, naHalfT, naSlabHalfT, naWidthA,
            naPlateWA, widthScale, inkKept, selInk, emitSlabInk,
            hasColorOverrides } = S;

// WHICH RESIDUES SHOW A BASE. `cartoonBasePlates` is still the master
// switch (the Python `base_plates` option); on top of it, a selection
// can name the nucleotides whose plates are drawn, the way it names the
// residues whose side chains are.
//
// NULL MEANS ALL, which is the opposite of how side chains read it and
// is deliberate: a duplex has always been drawn with its rungs, so an
// object nobody has touched has to keep them. An EMPTY set means none -
// that is what selecting everything and hiding it gives you, and it has
// to be distinguishable from "never asked".
// ...and per OBJECT: several can be on screen at once, each with its
// own set in its own numbering (see mergedObjectSet in core/mol.js).
const baseSet = renderer.mergedObjectSet
    ? renderer.mergedObjectSet('bases')
    : (renderer.currentObjectName
        && (renderer.objectsData || {})[renderer.currentObjectName]
        && (renderer.objectsData[renderer.currentObjectName].bases instanceof Set)
        ? renderer.objectsData[renderer.currentObjectName].bases : null);
const baseShown = (res) => !baseSet || baseSet.has(res);
if (renderer.cartoonBasePlates !== false) {
    const mid = (i) => {
        // bounds first: pairOf[-1] is undefined, and `undefined < 0` is
        // false, so an unguarded index walks off the ends of rotated[]
        if (i < 0 || i >= n) return null;
        const j = pairOf[i];
        if (j < 0 || j >= n) return null;
        // the SMOOTHED rails, like everything else the plate is built
        // from: this midpoint is what the whole helix axis is fitted
        // through, and an axis fitted to the raw trace tilts every
        // plate on a ribbon drawn through the smoothed one
        const a = naPos[i], b = naPos[j];
        return [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2];
    };
    // ---- ONE AXIS PER PAIR, THEN SMOOTHED ALONG THE STEM ----------
    // The axis is what the whole plate hangs off: the pair plane is
    // normal to it, so an axis that is d degrees wrong tilts the plate
    // by d degrees. It is computed for every pair first and smoothed
    // afterwards, because a pair on its own has only local evidence and
    // that evidence is weakest exactly where it matters most - at the
    // END of a helix, where the fitting window runs off the stem into a
    // loop and the predicted base normals stop being helical. Measured
    // against base planes fitted to the real ring atoms of 3A3A:
    // helix-interior pairs 10.0 deg median, helix-end pairs 18.5 deg,
    // and all three worst plates in the structure were end pairs.
    const rawAxis = (i, j) => {
        // local axis from the neighbouring pairs' midpoints
        // HELIX AXIS by least squares through a window of pair
        // midpoints. Two adjacent midpoints are not enough: a pair's
        // midpoint does NOT lie on the axis (the two C4' atoms sit at
        // different heights and angles, so the midpoint traces a small
        // helix around it), and measured on real duplexes the 2-point
        // direction swings 20-29 deg between neighbouring pairs. Fitting
        // a line averages that orbit out. Against the true base-pair
        // plane from the ring atoms: 2-point ~87 deg wrong, fitted ~20.
        const pts = [];
        for (let d = -NA_AXIS_WIN; d <= NA_AXIS_WIN; d++) {
            const mm = mid(i + d);
            if (mm) pts.push(mm);
        }
        if (pts.length < 2) return null;
        let cx0 = 0, cy0 = 0, cz0 = 0;
        for (const q of pts) { cx0 += q[0]; cy0 += q[1]; cz0 += q[2]; }
        cx0 /= pts.length; cy0 /= pts.length; cz0 /= pts.length;
        // dominant direction by power iteration on the covariance -
        // cheaper than a full SVD and this matrix is 3x3
        let ax = 0, ay = 0, az = 0;
        {
            const seed = mid(i + 1) || mid(i - 1) || pts[pts.length - 1];
            let vx = seed[0] - cx0, vy = seed[1] - cy0, vz = seed[2] - cz0;
            if (len3(vx, vy, vz) < 1e-9) { vx = 1; vy = 0; vz = 0; }
            for (let it = 0; it < 8; it++) {
                let nx2 = 0, ny2 = 0, nz2 = 0;
                for (const q of pts) {
                    const dx2 = q[0] - cx0, dy2 = q[1] - cy0, dz2 = q[2] - cz0;
                    const w2 = dx2 * vx + dy2 * vy + dz2 * vz;
                    nx2 += dx2 * w2; ny2 += dy2 * w2; nz2 += dz2 * w2;
                }
                const nl2 = len3(nx2, ny2, nz2);
                if (nl2 < 1e-12) break;
                vx = nx2 / nl2; vy = ny2 / nl2; vz = nz2 / nl2;
            }
            ax = vx; ay = vy; az = vz;
        }
        if (!Number.isFinite(ax) || len3(ax, ay, az) < 1e-9) return null;
        // Prefer the base-plane normals where the prediction gave us
        // some: the rung then lies in the plane the bases occupy rather
        // than one inferred from a fitted helix axis (~20 deg off).
        if (rbfP) {
            const oi = i * 6, oj = j * 6;
            let px2 = rbfP[oi + 3], py2 = rbfP[oi + 4], pz2 = rbfP[oi + 5];
            const qx = rbfP[oj + 3], qy = rbfP[oj + 4], qz = rbfP[oj + 5];
            if (len3(px2, py2, pz2) > 0.1 && len3(qx, qy, qz) > 0.1) {
                // the two normals are ~antiparallel across a pair; align
                // before averaging or they cancel
                const s2 = (px2 * qx + py2 * qy + pz2 * qz) < 0 ? -1 : 1;
                px2 += s2 * qx; py2 += s2 * qy; pz2 += s2 * qz;
                const pl2 = len3(px2, py2, pz2);
                if (pl2 > 1e-6) { ax = px2 / pl2; ay = py2 / pl2; az = pz2 / pl2; }
            }
        }
        return [ax, ay, az];
    };
    const axRaw = new Map();          // pair leader (lower index) -> axis
    for (let i = 0; i < n; i++) {
        const j = pairOf[i];
        if (j < 0 || j < i) continue;
        if (!vis(i) || !vis(j)) continue;
        const a = rawAxis(i, j);
        if (a) axRaw.set(i, a);
    }
    // Plain average with whichever register neighbours exist - the pair
    // one step along each strand in opposite directions, which is the
    // next pair UP THE SAME STEM. A terminal pair has one neighbour and
    // is pulled halfway toward it; an interior pair has two and barely
    // moves, which is what we want since it was already the reliable
    // case. Weighting the neighbours below 1 recovers less and a second
    // round recovers almost nothing more, so this stays a flat mean over
    // at most three pairs.
    //
    // tests/na_axis.js scores this against the real ring-atom base
    // planes, 98 chains / 4697 pairs:
    //                    median    p90    mean   >30deg
    //   stem ends     18.8->15.6  56->49  25->23  25.8->20.5%
    //   stem interior 12.0->11.3  20->19  13->13   1.3-> 1.7%
    //   all pairs     14.2->13.0  36->32  19->18  13.1->10.8%
    // The ends are where it pays, which is the point. Interior pairs
    // barely move and a few get marginally worse, pulled toward a bad
    // neighbour - worth it for a fifth off the end-pair failures.
    // 3A3A's worst plate, the anticodon stem's closing pair U28-A46,
    // goes 43.9 -> 24.9 deg.
    const axSm = new Map();
    for (const [i, a] of axRaw) {
        const j = pairOf[i];
        let sx = a[0], sy = a[1], sz = a[2];
        for (const d of [-1, 1]) {
            const c = i + d, e = j - d;
            if (c < 0 || c >= n || e < 0 || e >= n) continue;
            if (pairOf[c] !== e) continue;      // not the same stem
            const b = axRaw.get(c < e ? c : e);
            if (!b) continue;
            // an axis has no sign; align before averaging or they cancel
            const sg = (b[0] * a[0] + b[1] * a[1] + b[2] * a[2]) < 0 ? -1 : 1;
            sx += sg * b[0]; sy += sg * b[1]; sz += sg * b[2];
        }
        const sl = len3(sx, sy, sz);
        if (sl > 1e-9) axSm.set(i, [sx / sl, sy / sl, sz / sl]);
    }
    for (let i = 0; i < n; i++) {
        const j = pairOf[i];
        if (j < 0 || j < i) continue;          // emit each pair once
        if (!vis(i) || !vis(j)) continue;
        // A RUNG STARTS AT ITS OWN RAIL. These are the two ends of
        // the pair and everything about the rung is built from them -
        // where it leaves the ribbon, the pair midpoint it runs to,
        // the axis it sits normal to - so reading the RAW trace here
        // while the rails are drawn through the smoothed one starts
        // each rung up to an Angstrom off its ribbon: it begins inside
        // the band and stabs out of the far side, which is what the
        // plates looked like the moment the trace was smoothed.
        const pi = naPos[i], pj = naPos[j];
        let lx = pj.x - pi.x, ly = pj.y - pi.y, lz = pj.z - pi.z;
        const ll = len3(lx, ly, lz);
        if (ll < 1e-3) continue;
        lx /= ll; ly /= ll; lz /= ll;
        const aSm = axSm.get(i);
        if (!aSm) continue;
        let ax = aSm[0], ay = aSm[1], az = aSm[2];
        // perpendicular component only: the pair plane is normal to the axis
        const ad = ax * lx + ay * ly + az * lz;
        ax -= lx * ad; ay -= ly * ad; az -= lz * ad;
        const al = len3(ax, ay, az);
        if (al < 1e-4) continue;
        ax /= al; ay /= al; az /= al;
        if (renderer._naDebug) {
            (renderer._naAxis || (renderer._naAxis = []))
                .push({ i, j, a: [ax, ay, az] });
        }
        // in-plane width axis
        const wx = ay * lz - az * ly;
        const wy = az * lx - ax * lz;
        const wz = ax * ly - ay * lx;
        const hw = (naPlateWA / 2) * widthScale;
        // Bases are ALWAYS a plane. Thickness here was only ever a
        // stroke dilating from the quad's centre-plane, not real
        // geometry, so the join style became the corner shape and it
        // could not shade a face differently from a rim - it rounded off
        // when round-joined and spiked when mitred. A flat plate has
        // none of that. The Thick control still drives the backbone; the
        // rung just has to clear the slab it leaves, hence ribHalfT.
        // (Plain Angstroms, matching halfT(): halfW() is the one scaled
        // by widthScale, and mixing the two is what broke the clearance
        // before.)
        // the rail this rung leaves, so the two match by construction
        const ribHalfT = (naSlabHalfT !== null) ? naSlabHalfT : naHalfT;
        // HALF THE BACKBONE'S THICKNESS. A base is a thinner thing
        // than the strand it hangs off, but it is not a sheet: drawn
        // perfectly flat it vanished to a hairline whenever the duplex
        // turned edge-on and the rungs read as sticks. Following the
        // backbone means the Thick control drives both, and a preset
        // that asks for a flat ribbon still gets flat rungs.
        //
        // Carried in ANGSTROM and dilated at paint time rather than
        // built as a box: stroking the piece's own outline widens it by
        // exactly this much in every direction, which is what thickness
        // looks like edge-on, and six real faces would cost 6x the fills
        // for a difference only visible at grazing.
        const th = ribHalfT / 2;
        const half = ll / 2;
        // SUBDIVIDED along its length. A pair rung is ~14.6 A end to
        // end, so a half-rung spans a good fraction of the duplex; as a
        // single quad with one mean depth it cannot sort correctly
        // against a backbone ribbon that crosses it, and the plate
        // showed through the ribbon. Splitting it lets each piece sort
        // at its own depth - the same reason the ribbon itself is built
        // from per-station strips. Cross edges are inked only at the
        // real ends (capA/capB) so the cuts leave no internal lines.
        // A base plate is a plain RECTANGLE: constant width from the
        // backbone to the centre of the pair. It used to taper into the
        // backbone, which was meant to hide the joint but read as a
        // hexagon rather than a base. Thickness comes from the same
        // Thick control as the ribbon, so plates and backbone are one
        // material rather than two independently-sized things.
        // Built in the BACKBONE's frame, not the pair's. The plate
        // leaves along the ribbon's face normal and is as wide as the
        // ribbon's own side vector, so its base edge lies exactly on a
        // ribbon face - two boxes sharing a face, with no pitch-angle
        // wedge to bury or taper away. Only valid because the face normal
        // is solved to point at the partner; aimed the old way it would
        // have sent rungs out sideways. Which of the slab's two faces
        // that is depends on the sign the run settled on, so mk picks it
        // geometrically rather than assuming t x s - see faceSign.
        // ---- one half-rung, ONE primitive -------------------------
        // Rewritten. Every artifact this went through - dashed edges,
        // outlines going missing, ink drawn over the backbone - traced
        // back to the rung being SPLIT: either into depth-sorted
        // segments (whose strokes overwrite each other's ink, because
        // they paint in depth order rather than in sequence) or into a
        // fill plus a separate outline prim (which anything drawn
        // between them could erase). One primitive has no seam to show
        // and nothing can be inserted inside it, so ink, thickness and
        // fill are guaranteed to stay together.
        //
        // Splitting was only ever there for depth sorting, and it is not
        // needed: a rung runs from its own ribbon's FACE to the centre of
        // the pair, so it never crosses either backbone it connects.
        //
        // Shape is a trapezoid: at the joint it matches the ribbon's own
        // half-width and side vector, so the two line up exactly; by the
        // centre it has become the plate width on the shared pair axis,
        // so the two halves meet. The ~16 deg the helix pitch puts
        // between those frames is spread along the rung instead of
        // landing at either end.
        // `res` is WHOSE HALF THIS IS. Both halves of a pair are built
        // inside the same i/j loop, so using `i` for both made the two
        // indistinguishable downstream: selecting one residue lit the
        // whole rung, right across to its partner's backbone.
        // `slot` is WHICH COLOUR THIS RUNG TOOK - the same index into
        // `colors` its backbone residue took. Without it the GPU port
        // has to bake the colour into the mesh, and a mesh with one
        // baked face in it cannot be repainted from a new palette at
        // all: every colour change on any structure with a base pair
        // in it rebuilt the whole thing. Measured on 4UG0, 21,744 of
        // 167,824 faces were rungs, and a colour change cost 950 ms
        // against 30 ms for the upload it should have been.
        const mk = (base, fr, col, res, slot) => {
            const n0x = fr.t[1] * fr.s[2] - fr.t[2] * fr.s[1];
            const n0y = fr.t[2] * fr.s[0] - fr.t[0] * fr.s[2];
            const n0z = fr.t[0] * fr.s[1] - fr.t[1] * fr.s[0];
            const n0l = len3(n0x, n0y, n0z) || 1;
            // The face sign is not a property of the strand order.
            // Choose the slab face geometrically: a rung must leave
            // through the face that points toward the pair midpoint.
            // A fixed t x s sign selects the outer face on one strand
            // whenever the two antiparallel frames have opposite roll.
            const towardX = midP.x - base.x;
            const towardY = midP.y - base.y;
            const towardZ = midP.z - base.z;
            const faceSign = (n0x * towardX + n0y * towardY + n0z * towardZ) >= 0 ? 1 : -1;
            const faceX = faceSign * n0x / n0l;
            const faceY = faceSign * n0y / n0l;
            const faceZ = faceSign * n0z / n0l;
            // near edge: clear of the ribbon's face. Normally that is
            // just the slab's half-thickness, but at thickness 0 the slab
            // IS a plane and the rung would start exactly on it -
            // coplanar, so which of the two wins at the joint is
            // arbitrary and the rung's ink bled through the backbone.
            // A floor of NA_JOINT_CLEAR keeps them separable in depth.
            const off = Math.max(ribHalfT, NA_JOINT_CLEAR);
            const ncx = base.x + faceX * off;
            const ncy = base.y + faceY * off;
            const ncz = base.z + faceZ * off;
            const nearHW = naWidthA * widthScale;
            // far edge: the SHARED pair axis, taken with the same sign
            // for both halves. Flipping it per half - to agree with that
            // half's own side vector - let the two halves end up with
            // opposite far edges, so their corners crossed and the quads
            // did not line up at the centre. The near edge is symmetric
            // about the rung, so flipping THAT instead costs nothing.
            const vx2 = wx, vy2 = wy, vz2 = wz;
            let ux = fr.s[0], uy = fr.s[1], uz = fr.s[2];
            if (ux * vx2 + uy * vy2 + uz * vz2 < 0) { ux = -ux; uy = -uy; uz = -uz; }
            if (renderer._naDebug) {
                // the rung's TWIST is exactly the angle its width axis
                // turns through, joint to centre
                const c = Math.max(-1, Math.min(1,
                    ux * vx2 + uy * vy2 + uz * vz2));
                (renderer._naTwist || (renderer._naTwist = []))
                    .push(Math.acos(c) * 180 / Math.PI);
            }
            // SUBDIVIDED, for DEPTH. As one quad a rung carries a single
            // sort key across ~7 A, so it cannot order correctly against
            // everything it overlaps and rungs crossed each other wrongly.
            // Pieces sort individually. (It also tracks the ~50 deg twist
            // instead of flattening it.)
            // The seams this used to leave are handled where the pieces
            // are drawn - see the hairline stroke in the plate branch.
            // A RUNG IS A SLAB, SO IT IS BUILT AS ONE. It used to be a
            // flat quad with its thickness faked at paint time by
            // dilating the outline, which cannot be right in principle:
            // a stroke grows a shape in every direction, and a slab has
            // thickness in exactly one. That showed as the rung spilling
            // past the backbone at its joint and as its long edge
            // breaking into dashes where the pieces met.
            //
            // Now it produces the same four corner curves the ribbon
            // does and goes through the same painter and the same
            // silhouette (emitSlabInk), which is what the ligand boxes
            // taught: build the solid and let the existing machinery
            // draw it, rather than faking the look of one.
            //
            // Its geometry is SIMPLER than a ribbon interval's - the
            // centre line is straight, so there is no curve to evaluate
            // and the concavity term oK is 0 throughout.
            const nseg = subFloor(NA_PLATE_SEG);
            const Lp = []; const Lm = []; const Rp = []; const Rm = [];
            const oN = []; const oB = []; const oT = []; const oK = [];
            const oLb = []; const oLn = []; const oLt = [];
            // 🔴 THE RUNG'S OWN FRAME, so a base plate can live in a station
            // table like any other slab. It could not before: this emitter is
            // not evalSlab - a rung's centre line is straight, so it never went
            // through the Hermite path that carries the frame probe - and
            // paintgl's stationMeshOf skips a rib prim with no ub/wa/tv/half.
            // On a tRNA that is 84 of 237 prims, all of them plates, and they
            // fall into the tail the fast path draws from the BUILD frame. So
            // the backbone animated and the base pairs stood still.
            //
            // ...AND ITS OWN CENTRE LINE WITH IT. A backbone piece finds its
            // midpoints in the renderer's _ribbonTrace, indexed by gs0; a rung
            // is not on that curve and has no entry there, so it carries its
            // own. Same space as the frames below - stationMeshOf un-rotates
            // both, which is exactly what _storeRibbonTrace does to the trace.
            const mUb = []; const mWa = []; const mTv = [];
            const mHalf = []; const mMid = [];
            // the rung runs straight from the backbone face to the pair
            // centre, so its tangent is constant
            let ttx = midP.x - ncx; let tty = midP.y - ncy;
            let ttz = midP.z - ncz;
            const ttm = len3(ttx, tty, ttz) || 1;
            ttx /= ttm; tty /= ttm; ttz /= ttm;
            let zSum = 0; let okRung = true;
            for (let k = 0; k <= nseg && okRung; k++) {
                const u = k / nseg;
                const cx2 = ncx + (midP.x - ncx) * u;
                const cy2 = ncy + (midP.y - ncy) * u;
                const cz2 = ncz + (midP.z - ncz) * u;
                // Width axis turns from the backbone's own side vector
                // to the shared pair axis. BOTH ENDS ARE FIXED: the side
                // vector is what makes the base edge line up with the
                // ribbon's own cross-section rather than merely lie in
                // its plane (projecting the pair axis into that plane
                // keeps it flush but turns it WITHIN the face, which
                // misaligns the joint), and the pair axis is what makes
                // the two halves meet.
                //
                // What is free is the RATE. The two strands' side
                // vectors genuinely differ - the rails wind at ~59 deg
                // to the helix axis, so neither their tangents nor
                // their sides are antiparallel - and the turn each half
                // makes on its way in is 46 deg at the median. Blending
                // linearly is still most of the way through that
                // halfway along, so the two halves of a pair meet the
                // eye visibly rotated against each other. Easing puts
                // the turn where the rung is buried against the
                // backbone and leaves the visible plate flat, with
                // u = 0 and u = 1 both untouched.
                //
                // SLERP, not lerp: a straight blend of two unit vectors
                // is not a rotation, it slows in the middle and dips
                // toward the origin, which the renormalise then turns
                // into an uneven turn rate along the rung. ux is
                // sign-matched to vx2 just above, so the arc is always
                // the short one and never approaches the 180 deg
                // degenerate case.
                const fB = 1 - (1 - u) * (1 - u) * (1 - u);
                let cd = Math.max(-1, Math.min(1,
                    ux * vx2 + uy * vy2 + uz * vz2));
                const ca = Math.acos(cd);
                const cs = Math.sin(ca);
                let cw0 = 1 - fB; let cw1 = fB;
                if (cs > 1e-6) {
                    cw0 = Math.sin((1 - fB) * ca) / cs;
                    cw1 = Math.sin(fB * ca) / cs;
                }
                let wax = cw0 * ux + cw1 * vx2;
                let way = cw0 * uy + cw1 * vy2;
                let waz = cw0 * uz + cw1 * vz2;
                const wam = len3(wax, way, waz) || 1;
                wax /= wam; way /= wam; waz /= wam;
                // face normal: across both the length and the width
                let fnx = tty * waz - ttz * way;
                let fny = ttz * wax - ttx * waz;
                let fnz = ttx * way - tty * wax;
                const fnm = len3(fnx, fny, fnz) || 1;
                fnx /= fnm; fny /= fnm; fnz /= fnm;
                const hwU = nearHW + (hw - nearHW) * u;
                // THE END THAT MEETS THE BACKBONE IS CUT IN ITS FACE.
                // A rung leaves the ribbon at an angle - measured, its
                // own thickness axis sits ~62 deg from the ribbon's face
                // normal - so a square end cut carries one corner DOWN
                // into the slab and lifts the opposite one OUT of it. At
                // thickness 0 the end is a line lying in the face and
                // the joint is exact, which is why it only shows once
                // the rung is given depth: the error is the thickness
                // offset's component along the face normal.
                //
                // So at the joint the thickness offset is taken IN THE
                // FACE PLANE - the same oblique cut a mitred ligand
                // junction uses, for the same reason. Only the first
                // station: everywhere else the section stays square to
                // the rung.
                let ofx = fnx; let ofy = fny; let ofz = fnz;
                if (k === 0) {
                    const fd2 = ofx * (n0x / n0l) + ofy * (n0y / n0l)
                        + ofz * (n0z / n0l);
                    ofx -= (n0x / n0l) * fd2;
                    ofy -= (n0y / n0l) * fd2;
                    ofz -= (n0z / n0l) * fd2;
                }
                const P = (sw, sf) => project(
                    cx2 + wax * hwU * sw + ofx * th * sf,
                    cy2 + way * hwU * sw + ofy * th * sf,
                    cz2 + waz * hwU * sw + ofz * th * sf);
                const lp = P(1, 1); const lm = P(1, -1);
                const rp = P(-1, 1); const rm = P(-1, -1);
                if (!lp || !lm || !rp || !rm) { okRung = false; break; }
                Lp.push(lp); Lm.push(lm); Rp.push(rp); Rm.push(rm);
                // facing terms, in the same order evalSlab returns them
                let vx3 = 0; let vy3 = 0; let vz3 = 1;
                if (persp) {
                    vx3 = -cx2; vy3 = -cy2; vz3 = fl - cz2;
                    const vm = len3(vx3, vy3, vz3) || 1;
                    vx3 /= vm; vy3 /= vm; vz3 /= vm;
                }
                oN.push(wax * vx3 + way * vy3 + waz * vz3);
                oB.push(fnx * vx3 + fny * vy3 + fnz * vz3);
                oT.push(ttx * vx3 + tty * vy3 + ttz * vz3);
                oK.push(0);          // a straight rung has no concavity
                oLb.push(fnx * LIGHT[0] + fny * LIGHT[1] + fnz * LIGHT[2]);
                oLn.push(wax * LIGHT[0] + way * LIGHT[1] + waz * LIGHT[2]);
                oLt.push(ttx * LIGHT[0] + tty * LIGHT[1] + ttz * LIGHT[2]);
                if (frameProbe) {
                    // 🔴 THE OFFSET DIRECTION, NOT THE FACE NORMAL, and its
                    // length folded into the half-thickness. A station is
                    //     corner = mid +- wa * halfW +- ub * halfT
                    // with ub a UNIT vector, and the corners above are built
                    // from `of` - which is fn everywhere except the first
                    // station, where the joint with the backbone takes the
                    // thickness offset in the face plane and `of` comes out
                    // SHORTER than unit. Emitting fn there would square up an
                    // end that is deliberately oblique; normalising `of` and
                    // scaling halfT by what was removed reproduces `of * th`
                    // exactly, at every station.
                    const ofm = len3(ofx, ofy, ofz);
                    const ok2 = ofm > 1e-9;
                    mUb.push(ok2 ? [ofx / ofm, ofy / ofm, ofz / ofm]
                        : [fnx, fny, fnz]);
                    mHalf.push([hwU, th * (ok2 ? ofm : 1), 0]);
                    mWa.push([wax, way, waz]);
                    mTv.push([ttx, tty, ttz]);
                    mMid.push([cx2, cy2, cz2]);
                }
                zSum += (lp[2] + lm[2] + rp[2] + rm[2]) / 4;
            }
            if (!okRung || Lp.length < 2) return;
            // FILL IN PIECES, INK IN ONE RUN - the ribbon's own split.
            // A rung spans ~7 A, so a single prim carries one sort key
            // across the whole of it and cannot order against everything
            // it crosses; that is why this was subdivided in the first
            // place. But the OUTLINE must not be cut with it: an ink run
            // per piece is what left the long edge dashed, each piece's
            // fill painting over the previous piece's edge. So the fills
            // are sliced per station and the silhouette is emitted once,
            // over every station at once.
            for (let s = 0; s + 1 < Lp.length; s++) {
                const zPiece = (Lp[s][2] + Lm[s][2] + Rp[s][2] + Rm[s][2]
                    + Lp[s + 1][2] + Lm[s + 1][2] + Rp[s + 1][2]
                    + Rm[s + 1][2]) / 8;
                prims.push({
                    kind: 'rib',
                    ss: 'C',

                    // it IS a rib, and is drawn as one; the flag is only
                    // so a rung can be told from a backbone downstream
                    naRung: true,
                    // colour is the base's own, already chosen
                    co: true,
                    arrow: false,
                    Lp: Lp.slice(s, s + 2), Lm: Lm.slice(s, s + 2),
                    Rp: Rp.slice(s, s + 2), Rm: Rm.slice(s, s + 2),
                    oN: oN.slice(s, s + 2), oB: oB.slice(s, s + 2),
                    oT: oT.slice(s, s + 2), oK: oK.slice(s, s + 2),
                    oLb: oLb.slice(s, s + 2), oLn: oLn.slice(s, s + 2),
                    oLt: oLt.slice(s, s + 2),
                    // the frame, when it was asked for - the four arrays a
                    // station table needs, plus this rung's own midpoints
                    ub: frameProbe ? mUb.slice(s, s + 2) : undefined,
                    wa: frameProbe ? mWa.slice(s, s + 2) : undefined,
                    tv: frameProbe ? mTv.slice(s, s + 2) : undefined,
                    half: frameProbe ? mHalf.slice(s, s + 2) : undefined,
                    mid: frameProbe ? mMid.slice(s, s + 2) : undefined,
                    z: zPiece,
                    zShade: zPiece,
                    c: col,
                    // the near end is buried in the backbone slab and the
                    // far end meets its partner's rung exactly, so
                    // neither is a boundary wanting a cross-section
                    capStart: false,
                    capEnd: false,
                    // THE RESIDUE THIS RUNG BELONGS TO, stated rather
                    // than inferred. gs0 carries a sub-station offset so
                    // the pencil can vary along the rung, and a consumer
                    // that rounds it to get a residue lands on the NEXT
                    // one for every slice past the midpoint.
                    resId: res,
                    // ...and the palette slot, on the same terms the
                    // backbone states it (see the rib prim): only when
                    // the colour really did come from the palette, or a
                    // lookup would repaint it with something else. A
                    // rung is never protein, so the ss-mode half of
                    // that test cannot apply to it.
                    ci: frameProbe ? slot : undefined,
                    ciPalette: frameProbe ? !hasColorOverrides : undefined,
                    gs0: res + s / Math.max(1, nseg),
                    gsStep: 1 / Math.max(1, nseg),
                });
            }
            // the boundary of the top face, at EVERY station rather than
            // just the four extreme corners. A rung that twists on its
            // way out - which is most of them in a folded RNA - projects
            // to a shape the corner quad gets wrong, and where the twist
            // passes edge-on the corner quad self-intersects into a
            // bowtie, so the point-in-polygon test reports the middle of
            // the plate as outside it. Walking the rails costs a handful
            // of points and is exact for what is painted.
            const pickPoly = [];
            for (let s = 0; s < Lp.length; s++) {
                pickPoly.push([Lp[s][0], Lp[s][1]]);
            }
            for (let s = Rp.length - 1; s >= 0; s--) {
                pickPoly.push([Rp[s][0], Rp[s][1]]);
            }
            renderer._naPick.push({
                res,
                z: zSum / Lp.length,
                poly: pickPoly,
            });
            if (inkKept) {
                // THE LOOP RULE, so the rung carries no INNER line.
                // The hull test finds every silhouette corner, and on a
                // section with real depth the interior crease - where
                // the broad face turns into the thin edge - runs a hair
                // inside that silhouette and is picked up with it, which
                // draws as a second line down the rung rather than as
                // structure. Keeping only the corners extreme ACROSS the
                // rung leaves the outline exact and lets shading carry
                // the crease, which is what loops and strands already do
                // (see the same flag at the ribbon's own call).
                emitSlabInk(Lp, Lm, Rp, Rm, oN, oB, oK, col,
                    !!(selInk && selInk.has(res)), res, true, false);
            }
        };
        const fi = naFrames[i], fj = naFrames[j];
        if (!fi || !fj) continue;
        const reach = (fr, from2, to2) => {
            // how far the midpoint lies along this residue's face normal
            const n0 = [fr.t[1] * fr.s[2] - fr.t[2] * fr.s[1],
                fr.t[2] * fr.s[0] - fr.t[0] * fr.s[2],
                fr.t[0] * fr.s[1] - fr.t[1] * fr.s[0]];
            const l0 = len3(n0[0], n0[1], n0[2]) || 1;
            return ((to2.x - from2.x) * n0[0] + (to2.y - from2.y) * n0[1]
                + (to2.z - from2.z) * n0[2]) / l0;
        };
        const midP = { x: (pi.x + pj.x) / 2, y: (pi.y + pj.y) / 2,
            z: (pi.z + pj.z) / 2 };
        const ci = colors[bbSeg[i] >= 0 ? bbSeg[i] : bbSeg[i - 1]];
        const cj = colors[bbSeg[j] >= 0 ? bbSeg[j] : bbSeg[j - 1]];
        // each half spans its own backbone to the centre of the pair,
        // so the two colours meet in the middle of one continuous rung
        // start at the ribbon SURFACE (half its thickness out along the
        // face normal), run to the centre of the pair
        // Both halves on the SHARED pair axis, so they are collinear by
        // construction. Building each in its own backbone frame instead
        // gave a perfect joint but left the two halves 16 deg apart at
        // the middle - measured - and a rung that does not meet its
        // partner stops reading as a base pair.
        // each half is gated on ITS OWN residue: hiding one base of a
        // pair leaves the other's half rung standing, which is what
        // "show the bases I selected" has to mean when a selection
        // covers one strand of a duplex
        const si = bbSeg[i] >= 0 ? bbSeg[i] : bbSeg[i - 1];
        const sj = bbSeg[j] >= 0 ? bbSeg[j] : bbSeg[j - 1];
        if (ci && baseShown(i)) mk(pi, fi, ci, i, si);
        if (cj && baseShown(j)) mk(pj, fj, cj, j, sj);
    }
}

// ---- OFFSCREEN REDIRECT FOR THE PENCIL PASS ------------------------
// Grain has to apply to the structure and not the paper, and the only
// thing that distinguishes them is COVERAGE. On the real canvas there
// is none to read: viewer-mol fills it opaque white, so every pixel has
// full alpha. The first version recovered coverage by comparing pixels
// against the background colour, which meant a getImageData +
// putImageData round trip every frame - measured 26 ms on a 518 px
// canvas, about half the frame, and bounding the region did not help
// because the structure fills most of the view.
//
// Drawing into a TRANSPARENT offscreen canvas instead gives coverage
// for free as alpha, and the whole effect becomes GPU compositing:
//   grain tile -> masked by the structure's alpha (destination-in)
//              -> multiplied onto the structure (multiply)
//              -> blitted onto the real canvas
// Multiply with a transparent source leaves the destination untouched,
}

const _NA_BASE_CODE_FAST = {
    A: 1, DA: 1, RA: 1,
    U: 2, T: 2, DU: 2, DT: 2, RU: 2, RT: 2,
    G: 3, DG: 3, RG: 3,
    C: 4, DC: 4, RC: 4,
    PSU: 2, H2U: 2, '4SU': 2, '5MU': 2, UR3: 2, '2MU': 2, OMU: 2,
    '5MC': 4, OMC: 4, '4OC': 4, '5IC': 4, '5MB': 4,
    '1MA': 1, '2MA': 1, '6MA': 1, MIA: 1,
    '2MG': 3, M2G: 3, '7MG': 3, OMG: 3, '1MG': 3, YYG: 3, YG: 3,
};

function _rdBaseCode(nm) {
    if (!nm) return 0;
    const fc = _NA_BASE_CODE_FAST[nm];
    if (fc !== undefined) return fc;
    const s = String(nm).trim().toUpperCase();
    const fc2 = _NA_BASE_CODE_FAST[s];
    if (fc2 !== undefined) return fc2;
    if (s.length === 1) return 0;
    if (s.length === 2 && (s[0] === 'D' || s[0] === 'R')) {
        return _NA_BASE_CODE_FAST[s[1]] || 0;
    }
    return 0;
}

function _rdIsPurine(naNames, i) {
    const nm = naNames[i];
    if (!nm) return false;
    if (NA_PURINES[nm] === 1) return true;
    const c = _NA_BASE_CODE_FAST[nm];
    if (c === 2 || c === 4) return false;
    return NA_PURINES[String(nm).trim().toUpperCase()] === 1;
}

function _rdPredictPairs(coords, n, positionTypes, naNames, runs, hasNA, forcedPairs, pairOf, isNucleotide, isPurine, isDna) {
    if (forcedPairs) {
        for (const k of Object.keys(forcedPairs)) {
            const i = Number(k);
            const j = Number(forcedPairs[k]);
            if (i >= 0 && i < n && j >= 0 && j < n && i !== j) {
                pairOf[i] = j;
                pairOf[j] = i;
            }
        }
        return;
    }
    if (!hasNA) return;
    const bf = predictBaseFrames(coords, n, isNucleotide, isPurine, isDna);
    const runOf = new Int32Array(n).fill(-1);
    const idx = [];
    for (let r = 0; r < runs.length; r++) {
        const rp = runs[r];
        const lo = rp[0], hi = rp[1];
        if (positionTypes[lo] === 'P') continue;
        for (let i = lo; i <= hi; i++) { runOf[i] = r; idx.push(i); }
    }
    const idxLen = idx.length;
    if (idxLen <= 1) return;

    const baseArr = new Uint8Array(n);
    let mnx = Infinity, mny = Infinity, mnz = Infinity;
    let mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
    for (let k = 0; k < idxLen; k++) {
        const i = idx[k];
        baseArr[i] = _rdBaseCode(naNames[i]);
        const c = coords[i];
        if (c.x < mnx) mnx = c.x; if (c.x > mxx) mxx = c.x;
        if (c.y < mny) mny = c.y; if (c.y > mxy) mxy = c.y;
        if (c.z < mnz) mnz = c.z; if (c.z > mxz) mxz = c.z;
    }

    const CELLA = NA_PAIR_MAX;
    const invC = 1 / CELLA;
    const nx = Math.max(1, Math.floor((mxx - mnx) * invC) + 1);
    const ny = Math.max(1, Math.floor((mxy - mny) * invC) + 1);
    const nz = Math.max(1, Math.floor((mxz - mnz) * invC) + 1);
    const nCell = nx * ny * nz;
    const useFlat = nCell <= 262144;
    let counts = null, items = null, bins = null;
    let bxArr = null, byArr = null, bzArr = null;
    const bxOff = Math.floor(mnx * invC), byOff = Math.floor(mny * invC), bzOff = Math.floor(mnz * invC);
    if (useFlat) {
        counts = new Int32Array(nCell + 1);
        bxArr = new Int32Array(idxLen);
        byArr = new Int32Array(idxLen);
        bzArr = new Int32Array(idxLen);
        const nx1 = nx - 1, ny1 = ny - 1, nz1 = nz - 1;
        for (let k = 0; k < idxLen; k++) {
            const c = coords[idx[k]];
            let ix = Math.floor(c.x * invC) - bxOff; if (ix < 0) ix = 0; else if (ix > nx1) ix = nx1;
            let iy = Math.floor(c.y * invC) - byOff; if (iy < 0) iy = 0; else if (iy > ny1) iy = ny1;
            let iz = Math.floor(c.z * invC) - bzOff; if (iz < 0) iz = 0; else if (iz > nz1) iz = nz1;
            bxArr[k] = ix; byArr[k] = iy; bzArr[k] = iz;
            counts[ix + nx * (iy + ny * iz) + 1]++;
        }
        for (let c = 0; c < nCell; c++) counts[c + 1] += counts[c];
        const fill = counts.slice(0, nCell);
        items = new Int32Array(idxLen);
        for (let k = 0; k < idxLen; k++) {
            const i = idx[k];
            const cid = bxArr[k] + nx * (byArr[k] + ny * bzArr[k]);
            items[fill[cid]++] = i;
        }
    } else {
        bins = new Map();
        for (let k = 0; k < idxLen; k++) {
            const i = idx[k];
            const c = coords[i];
            const key = cellKey(Math.floor(c.x * invC), Math.floor(c.y * invC), Math.floor(c.z * invC));
            let arr = bins.get(key);
            if (!arr) { arr = []; bins.set(key, arr); }
            arr.push(i);
        }
    }

    const minD2 = NA_PAIR_MIN * NA_PAIR_MIN;
    const maxD2 = NA_PAIR_MAX * NA_PAIR_MAX;
    const maxSep2 = NA_BASE_SEP_MAX * NA_BASE_SEP_MAX;
    const cand = new Map();
    const wob = new Set();
    for (let k = 0; k < idxLen; k++) {
        const i = idx[k];
        const bi = baseArr[i];
        if (!bi) continue;
        const ci = coords[i];
        const cix = ci.x, ciy = ci.y, ciz = ci.z;
        const bx = useFlat ? bxArr[k] : Math.floor(cix * invC);
        const by = useFlat ? byArr[k] : Math.floor(ciy * invC);
        const bz = useFlat ? bzArr[k] : Math.floor(ciz * invC);
        const oi = i * 6;
        const haveI = bf && (bf[oi] || bf[oi + 1] || bf[oi + 2]);
        const bfxI = cix + (bf ? bf[oi] : 0), bfyI = ciy + (bf ? bf[oi + 1] : 0), bfzI = ciz + (bf ? bf[oi + 2] : 0);
        for (let dx = -1; dx <= 1; dx++) {
            const cx = bx + dx;
            if (useFlat && (cx < 0 || cx >= nx)) continue;
            for (let dy = -1; dy <= 1; dy++) {
                const cy = by + dy;
                if (useFlat && (cy < 0 || cy >= ny)) continue;
                for (let dz = -1; dz <= 1; dz++) {
                    const cz = bz + dz;
                    if (useFlat && (cz < 0 || cz >= nz)) continue;
                    let from = 0, to = 0, arr = null;
                    if (useFlat) {
                        const cid = cx + nx * (cy + ny * cz);
                        from = counts[cid];
                        to = counts[cid + 1];
                        if (from >= to) continue;
                    } else {
                        arr = bins.get(cellKey(cx, cy, cz));
                        if (!arr) continue;
                        to = arr.length;
                    }
                    for (let q = from; q < to; q++) {
                        const j = useFlat ? items[q] : arr[q];
                        if (j <= i) continue;
                        if (runOf[i] === runOf[j] && j - i <= NA_PAIR_SEQ_GAP) continue;
                        const bj = baseArr[j];
                        if (!bj) continue;
                        const isComp = (bi === 1 && bj === 2) || (bi === 2 && bj === 1)
                            || (bi === 3 && bj === 4) || (bi === 4 && bj === 3);
                        const isWob = !isComp && ((bi === 3 && bj === 2) || (bi === 2 && bj === 3));
                        if (!isComp && !isWob) continue;
                        const cj = coords[j];
                        const cjx = cj.x, cjy = cj.y, cjz = cj.z;
                        const ddx = cjx - cix, ddy = cjy - ciy, ddz = cjz - ciz;
                        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
                        if (d2 < minD2 || d2 > maxD2) continue;
                        const d = Math.sqrt(d2);
                        const score = Math.abs(d - NA_PAIR_IDEAL);
                        const oj = j * 6;
                        const haveJ = bf && (bf[oj] || bf[oj + 1] || bf[oj + 2]);
                        if (haveI && haveJ) {
                            const sx = bfxI - (cjx + bf[oj]);
                            const sy = bfyI - (cjy + bf[oj + 1]);
                            const sz = bfzI - (cjz + bf[oj + 2]);
                            const sep2 = sx * sx + sy * sy + sz * sz;
                            if (sep2 > 1e-12) {
                                const cop = Math.abs(bf[oi + 3] * bf[oj + 3] + bf[oi + 4] * bf[oj + 4] + bf[oi + 5] * bf[oj + 5]);
                                if (sep2 > maxSep2 || cop < NA_COPLANAR_MIN) continue;
                            }
                        }
                        const key = i * n + j;
                        cand.set(key, score);
                        if (isWob) wob.add(key);
                    }
                }
            }
        }
    }

    const candN = cand.size;
    const scVal = new Float64Array(candN);
    const scI = new Int32Array(candN);
    const scJ = new Int32Array(candN);
    const scOrd = new Int32Array(candN);
    let scN = 0;
    for (const [k, s] of cand) {
        const i = Math.floor(k / n);
        const j = k % n;
        let runLen = 1;
        let a2 = i + 1, b2 = j - 1;
        while (a2 >= 0 && b2 >= 0 && a2 < n && b2 < n) {
            const pk = a2 < b2 ? a2 * n + b2 : b2 * n + a2;
            if (!cand.has(pk)) break;
            runLen += wob.has(pk) ? NA_WOBBLE_RUN_W : 1;
            a2++; b2--;
        }
        a2 = i - 1; b2 = j + 1;
        while (a2 >= 0 && b2 >= 0 && a2 < n && b2 < n) {
            const pk = a2 < b2 ? a2 * n + b2 : b2 * n + a2;
            if (!cand.has(pk)) break;
            runLen += wob.has(pk) ? NA_WOBBLE_RUN_W : 1;
            a2--; b2++;
        }
        if (runLen < 2 || wob.has(k)) continue;
        scVal[scN] = s - NA_RUN_W * runLen;
        scI[scN] = i;
        scJ[scN] = j;
        scOrd[scN] = scN;
        scN++;
    }
    const subOrd = scOrd.subarray(0, scN);
    subOrd.sort((a, b) => scVal[a] - scVal[b]);
    for (let si = 0; si < scN; si++) {
        const oi = subOrd[si];
        const i = scI[oi], j = scJ[oi];
        if (pairOf[i] >= 0 || pairOf[j] >= 0) continue;
        pairOf[i] = j; pairOf[j] = i;
    }

    const addC = [];
    const addD = [];
    for (let round = 0; round < NA_GROW_ROUNDS; round++) {
        addC.length = 0;
        addD.length = 0;
        for (let a = 0; a < n; a++) {
            const b = pairOf[a];
            if (b < 0 || b < a) continue;
            const xa = coords[a], yb = coords[b];
            const m0x = (xa.x + yb.x) * 0.5, m0y = (xa.y + yb.y) * 0.5, m0z = (xa.z + yb.z) * 0.5;
            for (let dir = 0; dir < 2; dir++) {
                const da = dir === 0 ? 1 : -1;
                const db = -da;
                const c = a + da, d = b + db;
                if (c < 0 || d < 0 || c >= n || d >= n) continue;
                if (pairOf[c] >= 0 || pairOf[d] >= 0) continue;
                if (runOf[c] < 0 || runOf[d] < 0) continue;
                if (runOf[c] === runOf[d] && Math.abs(d - c) <= NA_PAIR_SEQ_GAP) continue;
                const bc = baseArr[c], bd = baseArr[d];
                if (!bc || !bd) continue;
                const okPair = (bc === 1 && bd === 2) || (bc === 2 && bd === 1)
                    || (bc === 3 && bd === 4) || (bc === 4 && bd === 3)
                    || (bc === 3 && bd === 2) || (bc === 2 && bd === 3);
                if (!okPair) continue;
                const cc = coords[c], cd = coords[d];
                const dist = len3(cd.x - cc.x, cd.y - cc.y, cd.z - cc.z);
                if (dist < NA_PAIR_MIN || dist > NA_PAIR_MAX) continue;
                const m1x = (cc.x + cd.x) * 0.5, m1y = (cc.y + cd.y) * 0.5, m1z = (cc.z + cd.z) * 0.5;
                const vx = m1x - m0x, vy = m1y - m0y, vz = m1z - m0z;
                const step = len3(vx, vy, vz);
                if (step < NA_RISE_MIN || step > NA_RISE_MAX) continue;
                const pPrev = pairOf[a - da];
                if (pPrev >= 0) {
                    const xp = coords[a - da], yp = coords[pPrev];
                    const mpx = (xp.x + yp.x) * 0.5, mpy = (xp.y + yp.y) * 0.5, mpz = (xp.z + yp.z) * 0.5;
                    let ax = m0x - mpx, ay = m0y - mpy, az = m0z - mpz;
                    const al = len3(ax, ay, az);
                    if (al > 1e-6) {
                        ax /= al; ay /= al; az /= al;
                        const dot = vx * ax + vy * ay + vz * az;
                        const off = len3(vx - ax * dot, vy - ay * dot, vz - az * dot);
                        if (off > NA_AXIS_OFF) continue;
                    }
                }
                addC.push(c); addD.push(d);
            }
        }
        if (!addC.length) break;
        for (let k = 0; k < addC.length; k++) {
            const c = addC[k], d = addD[k];
            if (pairOf[c] >= 0 || pairOf[d] >= 0) continue;
            pairOf[c] = d; pairOf[d] = c;
        }
    }
}

function _drBaseDirAt(i, tv, n, lo, hi, span, cyclic, pairOf, naPos, baseFramesRot, positionTypes) {
    if (baseFramesRot) {
        const o = i * 6;
        const x = baseFramesRot[o], y = baseFramesRot[o + 1], z = baseFramesRot[o + 2];
        const l = Math.sqrt(x * x + y * y + z * z);
        if (l > 1e-6) return [x / l, y / l, z / l];
    }
    const j = pairOf[i];
    const ax = j >= 0 && j < n ? _drNaAxisAt(i, n, pairOf, naPos) : null;
    if (ax) {
        const q = naPos[j], pI = naPos[i];
        let rx = (pI.x + q.x) / 2 - pI.x;
        let ry = (pI.y + q.y) / 2 - pI.y;
        let rz = (pI.z + q.z) / 2 - pI.z;
        const ad = rx * ax[0] + ry * ax[1] + rz * ax[2];
        rx -= ax[0] * ad; ry -= ax[1] * ad; rz -= ax[2] * ad;
        const rt = rx * tv[0] + ry * tv[1] + rz * tv[2];
        rx -= tv[0] * rt; ry -= tv[1] * rt; rz -= tv[2] * rt;
        const rl = len3(rx, ry, rz);
        if (rl > 1e-6) {
            rx /= rl; ry /= rl; rz /= rl;
            const bx2 = tv[1] * rz - tv[2] * ry;
            const by2 = tv[2] * rx - tv[0] * rz;
            const bz2 = tv[0] * ry - tv[1] * rx;
            const co = positionTypes[i] === 'D' ? NA_BASE_DIR_D : NA_BASE_DIR_R;
            const dx = tv[0] * co[0] + rx * co[1] + bx2 * co[2];
            const dy = tv[1] * co[0] + ry * co[1] + by2 * co[2];
            const dz = tv[2] * co[0] + rz * co[1] + bz2 * co[2];
            const dl = len3(dx, dy, dz);
            if (dl > 1e-6) return [dx / dl, dy / dl, dz / dl];
        }
    }
    const a = _drWrapIdx(i - 1, lo, hi, span, cyclic);
    const b = _drWrapIdx(i + 1, lo, hi, span, cyclic);
    if (a === b) return null;
    const pA = naPos[a], pB = naPos[i], pC = naPos[b];
    let cx = pA.x - 2 * pB.x + pC.x;
    let cy = pA.y - 2 * pB.y + pC.y;
    let cz = pA.z - 2 * pB.z + pC.z;
    const cd = cx * tv[0] + cy * tv[1] + cz * tv[2];
    cx -= tv[0] * cd; cy -= tv[1] * cd; cz -= tv[2] * cd;
    const cl = len3(cx, cy, cz);
    if (cl < 1e-6) return null;
    cx /= cl; cy /= cl; cz /= cl;
    const bx = tv[1] * cz - tv[2] * cy;
    const by = tv[2] * cx - tv[0] * cz;
    const bz = tv[0] * cy - tv[1] * cx;
    const co = positionTypes[i] === 'D' ? NA_LOCAL_DIR_D : NA_LOCAL_DIR_R;
    const dx = tv[0] * co[0] + cx * co[1] + bx * co[2];
    const dy = tv[1] * co[0] + cy * co[1] + by * co[2];
    const dz = tv[2] * co[0] + cz * co[1] + bz * co[2];
    const dl = len3(dx, dy, dz);
    return dl > 1e-6 ? [dx / dl, dy / dl, dz / dl] : null;
}

function _drBuildNASides(sides, lo, hi, span, cyclic, n, rotated, pairOf, naPos, baseFramesRot, positionTypes, naFrames, renderer) {
    const ntRaw = Number(renderer.cartoonNaTrack);
    const naTrack = Number.isFinite(ntRaw) ? Math.min(1, Math.max(0, ntRaw)) : NA_TRACK_DEFAULT;
    let prevT = null;
    let s = null;
    for (let k = 0; k < sides.length; k++) {
        const tv = _drNaTanAt(rotated, lo + k, lo, hi, span, cyclic);
        if (!tv) continue;
        const pairIdx = pairOf[lo + k];
        let pairSide = null;
        if (pairIdx >= 0 && pairIdx < n) {
            const aPair = rotated[lo + k], bPair = rotated[pairIdx];
            const towardPair = _drOrtho(bPair.x - aPair.x, bPair.y - aPair.y, bPair.z - aPair.z, tv);
            if (towardPair) {
                pairSide = [
                    towardPair[1] * tv[2] - towardPair[2] * tv[1],
                    towardPair[2] * tv[0] - towardPair[0] * tv[2],
                    towardPair[0] * tv[1] - towardPair[1] * tv[0],
                ];
            }
        }
        const hasPairFrame = !!pairSide;
        if (pairSide) s = pairSide;
        if (!s) {
            if (pairIdx >= 0 && pairIdx < n) {
                const a = rotated[lo + k], b = rotated[pairIdx];
                const pv = _drOrtho(b.x - a.x, b.y - a.y, b.z - a.z, tv);
                if (pv) {
                    s = [
                        pv[1] * tv[2] - pv[2] * tv[1],
                        pv[2] * tv[0] - pv[0] * tv[2],
                        pv[0] * tv[1] - pv[1] * tv[0],
                    ];
                }
            }
            if (!s) {
                const sv0 = sides[k];
                s = _drOrtho(sv0[0], sv0[1], sv0[2], tv);
            }
            if (!s) { prevT = tv; continue; }
        } else if (prevT && !hasPairFrame) {
            const ax = prevT[1] * tv[2] - prevT[2] * tv[1];
            const ay = prevT[2] * tv[0] - prevT[0] * tv[2];
            const az = prevT[0] * tv[1] - prevT[1] * tv[0];
            const sn = len3(ax, ay, az);
            if (sn > 1e-9) {
                const ux = ax / sn, uy = ay / sn, uz = az / sn;
                const ang = Math.atan2(sn, prevT[0] * tv[0] + prevT[1] * tv[1] + prevT[2] * tv[2]);
                const ca = Math.cos(ang), sa = Math.sin(ang);
                const dt = ux * s[0] + uy * s[1] + uz * s[2];
                const cx = uy * s[2] - uz * s[1];
                const cy = uz * s[0] - ux * s[2];
                const cz = ux * s[1] - uy * s[0];
                s = [
                    s[0] * ca + cx * sa + ux * dt * (1 - ca),
                    s[1] * ca + cy * sa + uy * dt * (1 - ca),
                    s[2] * ca + cz * sa + uz * dt * (1 - ca),
                ];
            }
            const o = _drOrtho(s[0], s[1], s[2], tv);
            if (o) s = o;
        }
        if (naTrack > 0 && !hasPairFrame) {
            const j2 = pairOf[lo + k];
            if (j2 >= 0 && j2 < n) {
                const a2 = rotated[lo + k], b2 = rotated[j2];
                const tgt = _drBaseDirAt(lo + k, tv, n, lo, hi, span, cyclic, pairOf, naPos, baseFramesRot, positionTypes);
                const pv2 = tgt
                    ? _drOrtho(tgt[0], tgt[1], tgt[2], tv)
                    : _drOrtho(b2.x - a2.x, b2.y - a2.y, b2.z - a2.z, tv);
                if (pv2) {
                    let gx = pv2[1] * tv[2] - pv2[2] * tv[1];
                    let gy = pv2[2] * tv[0] - pv2[0] * tv[2];
                    let gz = pv2[0] * tv[1] - pv2[1] * tv[0];
                    const gl = Math.sqrt(gx * gx + gy * gy + gz * gz);
                    if (gl > 1e-6) {
                        gx /= gl; gy /= gl; gz /= gl;
                        const cosA = Math.max(-1, Math.min(1, s[0] * gx + s[1] * gy + s[2] * gz));
                        const crx = s[1] * gz - s[2] * gy;
                        const cry = s[2] * gx - s[0] * gz;
                        const crz = s[0] * gy - s[1] * gx;
                        const sinA = crx * tv[0] + cry * tv[1] + crz * tv[2];
                        const ang = Math.atan2(sinA, cosA) * naTrack;
                        const ca2 = Math.cos(ang), sa2 = Math.sin(ang);
                        const dt2 = tv[0] * s[0] + tv[1] * s[1] + tv[2] * s[2];
                        const kx = tv[1] * s[2] - tv[2] * s[1];
                        const ky = tv[2] * s[0] - tv[0] * s[2];
                        const kz = tv[0] * s[1] - tv[1] * s[0];
                        const o2 = _drOrtho(
                            s[0] * ca2 + kx * sa2 + tv[0] * dt2 * (1 - ca2),
                            s[1] * ca2 + ky * sa2 + tv[1] * dt2 * (1 - ca2),
                            s[2] * ca2 + kz * sa2 + tv[2] * dt2 * (1 - ca2),
                            tv,
                        );
                        if (o2) s = o2;
                    }
                }
            }
        }
        if (k > 0 && sides[k - 1] && !hasPairFrame) {
            const pS = sides[k - 1];
            const cs = Math.max(-1, Math.min(1, pS[0] * s[0] + pS[1] * s[1] + pS[2] * s[2]));
            const turn = Math.acos(cs);
            if (turn > NA_TWIST_MAX) {
                const sgn = (tv[0] * (pS[1] * s[2] - pS[2] * s[1])
                    + tv[1] * (pS[2] * s[0] - pS[0] * s[2])
                    + tv[2] * (pS[0] * s[1] - pS[1] * s[0])) < 0 ? -1 : 1;
                const a2 = sgn * NA_TWIST_MAX;
                const ca3 = Math.cos(a2), sa3 = Math.sin(a2);
                const dt3 = tv[0] * pS[0] + tv[1] * pS[1] + tv[2] * pS[2];
                const kx3 = tv[1] * pS[2] - tv[2] * pS[1];
                const ky3 = tv[2] * pS[0] - tv[0] * pS[2];
                const kz3 = tv[0] * pS[1] - tv[1] * pS[0];
                const capped = _drOrtho(
                    pS[0] * ca3 + kx3 * sa3 + tv[0] * dt3 * (1 - ca3),
                    pS[1] * ca3 + ky3 * sa3 + tv[1] * dt3 * (1 - ca3),
                    pS[2] * ca3 + kz3 * sa3 + tv[2] * dt3 * (1 - ca3),
                    tv,
                );
                if (capped) s = capped;
            }
        }
        sides[k] = s;
        naFrames[lo + k] = { s: [s[0], s[1], s[2]], t: [tv[0], tv[1], tv[2]] };
        prevT = tv;
    }
    let finalSide = null;
    for (let k = 0; k < sides.length; k++) {
        let sv = sides[k];
        if (!sv) continue;
        if (finalSide && (sv[0] * finalSide[0] + sv[1] * finalSide[1] + sv[2] * finalSide[2]) < 0) {
            sv = [-sv[0], -sv[1], -sv[2]];
            sides[k] = sv;
        }
        finalSide = sv;
        const f = naFrames[lo + k];
        if (f) f.s = [sv[0], sv[1], sv[2]];
        if (renderer._naDebug && f) {
            (renderer._naFrame || (renderer._naFrame = {}))[lo + k] = {
                s: [sv[0], sv[1], sv[2]],
                t: [f.t[0], f.t[1], f.t[2]],
                p: [rotated[lo + k].x, rotated[lo + k].y, rotated[lo + k].z],
                j: pairOf[lo + k],
            };
        }
    }
}

function _drElRunsAlign(sides, lo, hi, span, cyclic, sec, sheetSides) {
    const seen = new Uint8Array(span);
    const elems = [];
    for (let i = lo; i <= hi; i++) {
        if (!(sec[i] === 'H' || (sec[i] === 'E' && sheetSides && sheetSides[i])) || seen[i - lo]) continue;
        let s0 = i;
        if (cyclic) {
            let g = 0;
            while (g++ < span) {
                const pw = _drWrapIdx(s0 - 1, lo, hi, span, true);
                if (!(sec[pw] === 'H' || (sec[pw] === 'E' && sheetSides && sheetSides[pw]))) break;
                s0 = pw;
            }
        } else {
            while (s0 > lo) {
                const pw = s0 - 1;
                if (!(sec[pw] === 'H' || (sec[pw] === 'E' && sheetSides && sheetSides[pw]))) break;
                s0 = pw;
            }
        }
        const list = [];
        let j = s0;
        let g = 0;
        while ((sec[j] === 'H' || (sec[j] === 'E' && sheetSides && sheetSides[j])) && !seen[j - lo] && g++ <= span) {
            seen[j - lo] = 1;
            list.push(j);
            if (!cyclic && j >= hi) break;
            j = cyclic ? _drWrapIdx(j + 1, lo, hi, span, true) : j + 1;
        }
        if (list.length) elems.push(list);
    }
    for (let ei = 0; ei < elems.length; ei++) {
        const el = elems[ei];
        for (let k = 1; k < el.length; k++) {
            const a = sides[el[k - 1] - lo];
            const b = sides[el[k] - lo];
            if (!a || !b) continue;
            if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0) {
                sides[el[k] - lo] = [-b[0], -b[1], -b[2]];
            }
        }
    }
}

return {
    buildBasePlates,
    _rdBaseCode,
    _rdIsPurine,
    _rdPredictPairs,
    _drBaseDirAt,
    _drBuildNASides,
    _drElRunsAlign,
};
}

window.py2dmolCartoonNucleic = createCartoonNucleic;
})();
