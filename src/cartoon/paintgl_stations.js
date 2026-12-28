// ============================================================================
// src/cartoon/paintgl_stations.js
// -------------------------------
// AI Context: STATION MESH, EDGE REFRESH & STICK REFRESH
// Extracted from src/cartoon/paintgl.js via the _h host-bridge factory.
// ============================================================================
(function () {
'use strict';

window.py2dmolPaintGLStations = function (_h) {
const {
    CORNER_DK,
    CORNER_SG,
    CORNER_SURFS,
    CORNER_SW,
    ED_FLOATS,
    ED_SRC,
    FILL_STRIDE,
    RICH_CREASE_M,
    STATION_ROW,
    _DBG,
    captureFrom,
    dropGLBuf,
    dropGLTex,
    ensureStationProg,
    faceGroup,
    invalidateShadeRange,
    len3,
    modelCenterOf,
    shadowUniforms,
    stationScratch,
    viewSpanOf,
} = _h;
/**
 * THE MESH AS STATIONS AND INDICES, which is what the card would be handed.
 *
 * Two arrays instead of one:
 *
 *   stations  four RGBA texels each - (mid, halfW), (ub, halfT), (wa, -), (tv, -)
 *             in MODEL space. This is the only part that moves when a
 *             trajectory does, and it is what a frame would upload.
 *   faces     two floats each - the near station's GLOBAL index, and which of
 *             the four surfaces. Topology: it does not change while the fold
 *             does not - which is what a trajectory of one molecule is.
 *
 * 🔴 THE ORDER IS facesOf's ORDER, EXACTLY, and it has to be: the flags, the
 * colour and the palette slot stay in the instance row facesOf already builds,
 * so row i of that array and row i of this one must describe the same face. The
 * caps are emitted first for the same reason - facesOf pushes them before the
 * quad loop.
 *
 * 🔴 AND A PRIM WITHOUT A FRAME IS SKIPPED, NOT GUESSED. `ub`, `wa`, `tv` and
 * `half` arrive only when the renderer sets _frameProbe, and `mid` only with
 * _traceProbe. Without them a station cannot be described at all, so this
 * returns null rather than a table with holes in it - a hole would draw as a
 * face collapsed onto the origin, which is a spike through the middle of the
 * structure and reads as a geometry bug rather than a missing input.
 */
function stationMeshOf(prims, trace, rot, centre, rich, liveCentre) {
    // 🔴 WRITTEN INTO TYPED ARRAYS THAT SURVIVE THE FRAME, not pushed into JS
    // ones and copied. A 5,000-residue chain has 34,555 stations, so the plain
    // version pushed 553,000 numbers a frame, then allocated a Float32Array and
    // copied all of them - 12.4% of a step in stationMeshOf and a good part of
    // the 8.2% the garbage collector took beside it. The shape does not change
    // while the topology holds, which is the condition the whole path already
    // requires, so the buffers are grown once and reused.
    const scratch = stationScratch;
    let so = 0; let fo = 0; let po = 0;
    let missing = 0;
    // 🔴 AND WHY, NOT JUST HOW MANY. A prim without a station is a prim whose
    // faces land in the tail, and a tail inside the ribbon part declines the
    // fast path for the WHOLE structure - so "9 missing" is the start of a
    // question and these three counters are the answer to it. Static 1EHZ was
    // diagnosed with exactly this.
    const why = { noFrame: 0, noCentre: 0, badStation: 0 };
    const room = (need) => {
        if (scratch.stations.length < need) {
            const grown = new Float32Array(Math.max(need, scratch.stations.length * 2));
            grown.set(scratch.stations);
            scratch.stations = grown;
        }
    };
    const faceRoom = (need) => {
        if (scratch.faceStation.length < need) {
            const n2 = Math.max(need, scratch.faceStation.length * 2);
            for (const k of ['faceStation', 'faceSurf', 'facePiece']) {
                const grown = new Float32Array(n2);
                grown.set(scratch[k]);
                scratch[k] = grown;
            }
        }
    };
    const pieceRoom = (need) => {
        if (scratch.pieces.length < need) {
            const grown = new Float32Array(Math.max(need, scratch.pieces.length * 2));
            grown.set(scratch.pieces);
            scratch.pieces = grown;
        }
    };
    // 🔴 THE CAPTURE IS IN ROTATED SPACE AND THE MESH IS NOT. geom.js says so
    // where it builds the frame probe - "ROTATED space, like everything else
    // here; the consumer un-rotates" - and buildMeshPart duly un-rotates every
    // frame it reads. A station table that skipped that would bake the view the
    // capture happened at into the geometry: right until the model turns, and
    // then wrong in a way that reads as the lighting coming unstuck rather than
    // as a bad table. The rotation is orthonormal, so its inverse is its
    // transpose.
    // 🔴 THE TRANSPOSE, AND IT IS READ COLUMN-WISE. mol.js's _storeRibbonTrace
    // un-rotates the centre line with m[0][0]*p[0] + m[1][0]*p[1] + ... - the
    // COLUMNS - and the frames have to travel the same way or the table holds a
    // centre line in one space and a frame in another. Written row-wise first,
    // which is the rotation applied FORWARD: every face came out 0.9-3.3 A
    // adrift, evenly across all four surfaces and unfixable by any per-axis
    // scale, which is what a residual rotation looks like and what told us it
    // was one.
    // 🔴 AND THE VIEW CENTRE COMES BACK OFF. _storeRibbonTrace ADDS it when it
    // un-rotates - the trace is for the selection halo, which wants world
    // coordinates - while the mesh buildMeshPart uploads does not carry it. A
    // table built without this is the right geometry about the wrong origin,
    // 30 A out on this structure, and it is a CONSTANT, so it survives every
    // check that looks at shape and none that looks at position.
    const C = centre || { x: 0, y: 0, z: 0 };
    const Cx = C.x !== undefined ? C.x : (C[0] !== undefined ? C[0] : 0);
    const Cy = C.y !== undefined ? C.y : (C[1] !== undefined ? C[1] : 0);
    const Cz = C.z !== undefined ? C.z : (C[2] !== undefined ? C[2] : 0);
    const LC = liveCentre || C;
    const Lx = LC.x !== undefined ? LC.x : (LC[0] !== undefined ? LC[0] : Cx);
    const Ly = LC.y !== undefined ? LC.y : (LC[1] !== undefined ? LC[1] : Cy);
    const Lz = LC.z !== undefined ? LC.z : (LC[2] !== undefined ? LC[2] : Cz);
    const dCx = Lx - Cx;
    const dCy = Ly - Cy;
    const dCz = Lz - Cz;
    const R = rot || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const r00 = R[0][0]; const r10 = R[1][0]; const r20 = R[2][0];
    const r01 = R[0][1]; const r11 = R[1][1]; const r21 = R[2][1];
    const r02 = R[0][2]; const r12 = R[1][2]; const r22 = R[2][2];
    const unTo = (v, out, off) => {
        const vx = v[0]; const vy = v[1]; const vz = v[2];
        out[off] = r00 * vx + r10 * vy + r20 * vz;
        out[off + 1] = r01 * vx + r11 * vy + r21 * vz;
        out[off + 2] = r02 * vx + r12 * vy + r22 * vz;
    };
    const _j0 = [0, 0, 0];
    const _jk = [0, 0, 0];
    const _jk1 = [0, 0, 0];
    let lastSegId = -1;
    let segBaseStation = 0;
    let segPieceId = 0;
    let ribPrimsSeen = 0;
    // TWO PASSES, IN THE ORDER makeResident CONCATENATES THE PARTS: all `rib`
    // prims first (group 0: backbone and nucleic base plates, which geom.js
    // emits after drawSticks), then side-chain `stickFace` and `joint` prims
    // (group 2). Walking `prims` in a single pass interleaved the side chains
    // between the backbone and the base plates, shifting every face index in
    // `SM` by the base-plate face count (336 on 1EHZ, 56 whole 6-face stick
    // boxes) relative to `groups[0].concat(groups[2])`.
    for (let pass = 0; pass < 2; pass++) {
        // Never emit a side-chain-only table if ribbon prims were dropped
        // (e.g. missing _ribbonTrace); it would match face 0 of the ribbon span.
        if (pass === 1 && ribPrimsSeen > 0 && (missing > 0 || fo === 0)) {
            return null;
        }
        for (const p of prims) {
            if (!p) continue;
            if (pass === 1 && p.kind === 'stickFace' && p.stA && p.stB) {
                if (p.segId !== lastSegId) {
                    lastSegId = p.segId;
                    segBaseStation = so / 16;
                    segPieceId = po / 8;
                    room(so + 32);
                    pieceRoom(po + 8);
                    const S = scratch.stations;
                    const PP = scratch.pieces;
                    const soA = so;
                    unTo(p.stA.mid, S, soA);
                    S[soA] += dCx; S[soA + 1] += dCy; S[soA + 2] += dCz;
                    S[soA + 3] = p.stA.hw;
                    unTo(p.stA.ub, S, soA + 4);
                    S[soA + 7] = p.stA.ht;
                    unTo(p.stA.wa, S, soA + 8);
                    S[soA + 11] = 0;
                    unTo(p.stA.tv, S, soA + 12);
                    S[soA + 15] = 0;
                    so += 16;

                    const soB = so;
                    unTo(p.stB.mid, S, soB);
                    S[soB] += dCx; S[soB + 1] += dCy; S[soB + 2] += dCz;
                    S[soB + 3] = p.stB.hw;
                    unTo(p.stB.ub, S, soB + 4);
                    S[soB + 7] = p.stB.ht;
                    unTo(p.stB.wa, S, soB + 8);
                    S[soB + 11] = 0;
                    unTo(p.stB.tv, S, soB + 12);
                    S[soB + 15] = 0;
                    so += 16;

                    const nmx = (S[soA + 4] + S[soB + 4]) * 0.5;
                    const nmy = (S[soA + 5] + S[soB + 5]) * 0.5;
                    const nmz = (S[soA + 6] + S[soB + 6]) * 0.5;
                    const nl = len3(nmx, nmy, nmz) || 1;
                    const wmx = -(S[soA + 8] + S[soB + 8]) * 0.5;
                    const wmy = -(S[soA + 9] + S[soB + 9]) * 0.5;
                    const wmz = -(S[soA + 10] + S[soB + 10]) * 0.5;
                    const wl = len3(wmx, wmy, wmz) || 1;
                    PP[po] = nmx / nl; PP[po + 1] = nmy / nl; PP[po + 2] = nmz / nl;
                    PP[po + 3] = 0;
                    PP[po + 4] = wmx / wl; PP[po + 5] = wmy / wl; PP[po + 6] = wmz / wl;
                    PP[po + 7] = 0;
                    po += 8;
                }
                faceRoom(fo + 1);
                scratch.faceStation[fo] = (p.surf === 5) ? segBaseStation + 1 : segBaseStation;
                scratch.faceSurf[fo] = p.surf;
                scratch.facePiece[fo] = segPieceId;
                fo += 1;
                continue;
            }
            if (pass === 1 && p.kind === 'joint' && p.pts && p.pts.length >= 3) {
                const pts = p.pts;
                unTo(pts[0], _j0, 0);
                _j0[0] += dCx; _j0[1] += dCy; _j0[2] += dCz;
                for (let k = 1; k + 1 < pts.length; k++) {
                    unTo(pts[k], _jk, 0);
                    _jk[0] += dCx; _jk[1] += dCy; _jk[2] += dCz;
                    unTo(pts[k + 1], _jk1, 0);
                    _jk1[0] += dCx; _jk1[1] += dCy; _jk1[2] += dCz;

                    const jStation = so / 16;
                    const jPiece = po / 8;
                    room(so + 16);
                    pieceRoom(po + 8);
                    const S = scratch.stations;
                    const PP = scratch.pieces;

                    S[so] = _j0[0]; S[so + 1] = _j0[1]; S[so + 2] = _j0[2]; S[so + 3] = 0;
                    S[so + 4] = _jk[0]; S[so + 5] = _jk[1]; S[so + 6] = _jk[2]; S[so + 7] = 0;
                    S[so + 8] = _jk1[0]; S[so + 9] = _jk1[1]; S[so + 10] = _jk1[2]; S[so + 11] = 0;
                    S[so + 12] = _j0[0]; S[so + 13] = _j0[1]; S[so + 14] = _j0[2]; S[so + 15] = 0;
                    so += 16;

                    const v1x = _jk[0] - _j0[0]; const v1y = _jk[1] - _j0[1]; const v1z = _jk[2] - _j0[2];
                    const v2x = _jk1[0] - _j0[0]; const v2y = _jk1[1] - _j0[1]; const v2z = _jk1[2] - _j0[2];
                    const nx = v1y * v2z - v1z * v2y;
                    const ny = v1z * v2x - v1x * v2z;
                    const nz = v1x * v2y - v1y * v2x;
                    const nl = len3(nx, ny, nz) || 1;
                    PP[po] = nx / nl; PP[po + 1] = ny / nl; PP[po + 2] = nz / nl;
                    PP[po + 3] = 0;
                    PP[po + 4] = 0; PP[po + 5] = 0; PP[po + 6] = 0;
                    PP[po + 7] = 0;
                    po += 8;

                    faceRoom(fo + 1);
                    scratch.faceStation[fo] = jStation;
                    scratch.faceSurf[fo] = 6;
                    scratch.facePiece[fo] = jPiece;
                    fo += 1;
                }
                continue;
            }
            if (pass !== 0 || p.kind !== 'rib' || !p.Lp) continue;
            ribPrimsSeen += 1;
        if (!p.ub || !p.wa || !p.tv || !p.half) {
            missing += 1; why.noFrame += 1; continue;
        }
        const ns = p.Lp.length;
        // THE CENTRE LINE COMES FROM THE TRACE, indexed the way
        // tests/cartoon_station.js indexes it: a piece knows which interval it
        // is in and where inside it it starts.
        const nsub = Math.round(1 / p.gsStep);
        const iv = Math.floor(p.gs0 + 1e-9);
        const a0 = Math.round((p.gs0 - iv) * nsub);
        // 🔴 THE TRACE IS THE RENDERER'S _ribbonTrace, ALREADY MODEL SPACE AND
        // ALREADY FLAT. _storeRibbonTrace un-rotates it and adds the view centre
        // back; geom's raw _traceProbe is rotated, and after a render it is
        // empty, because that is the array _storeRibbonTrace consumes.
        // 🔴 ...OR THE PRIM'S OWN, WHEN IT HAS ONE. A base plate is a rib prim
        // but it is not on the backbone curve: its centre line is the straight
        // rung from the ribbon face to the pair centre, and there is no trace
        // entry for it. geom emits those midpoints on the prim instead, in the
        // same space as the frames beside them, so both take the same un().
        // Without this a plate is skipped, lands in the tail the fast path
        // draws from the build frame, and stands still while the backbone
        // animates.
        const ownMid = p.mid;
        const cs = ownMid || (trace && trace[iv]);
        if (!cs || !cs.length) { missing += 1; why.noCentre += 1; continue; }
        const base = so / 16;
        let ok = true;
        room(so + ns * 16);
        const S = scratch.stations;
        for (let k = 0; k < ns; k++) {
            const mi = (a0 + k) * 3;
            const ub = p.ub[k]; const wa = p.wa[k]; const tv = p.tv[k];
            const hf = p.half[k];
            const haveMid = ownMid ? !!ownMid[k] : (mi + 2 < cs.length);
            if (!haveMid || !ub || !wa || !tv || !hf) { ok = false; break; }
            // The trace is model space with the view centre added back, so
            // subtracting C leaves un(rotated) relative to C. A prim's own
            // midpoints are un(rotated) relative to the live view centre (Lx,Ly,Lz);
            // adding dC = L - C places them into (coords - C) space, exactly
            // agreeing with the backbone stations when L !== C.
            if (ownMid) {
                unTo(ownMid[k], S, so);
                S[so] += dCx; S[so + 1] += dCy; S[so + 2] += dCz;
            } else {
                S[so] = cs[mi] - Cx; S[so + 1] = cs[mi + 1] - Cy;
                S[so + 2] = cs[mi + 2] - Cz;
            }
            S[so + 3] = hf[0];
            unTo(ub, S, so + 4);
            S[so + 7] = hf[1];
            unTo(wa, S, so + 8);
            // 🔴 THE CONCAVITY, WHICH IS GEOMETRY AND WAS BEING FROZEN. oK is
            // ub . k - how far the +b face points into the local bend - and its
            // piece mean is what decides whether a Richardson helix face is the
            // pale INNER one. It rides in the instance row, so on this path it
            // was the install frame's while every normal beside it was this
            // frame's. Slot 11 was spare.
            S[so + 11] = (p.oK && p.oK[k] !== undefined) ? p.oK[k] : 0;
            unTo(tv, S, so + 12);
            S[so + 15] = 0;
            so += 16;
        }
        if (!ok) { so = base * 16; missing += 1; why.badStation += 1; continue; }
        // 🔴 A PIECE THAT DRAWS NOTHING MUST NOT BE IN THE TABLE. One station
        // and no cap yields no quad and no face - it is invisible in the mesh
        // and in every face count - but numbering it shifts every piece and
        // station after it, and then a table that describes the identical
        // picture has a different SHAPE and cannot be written into the textures
        // in place.
        //
        // Measured: on a 30-frame trajectory of 1TIM exactly one frame grows
        // such a piece, and it declined 3 of 33 steps while the face count
        // stayed at 6927 either way. A rule about what is drawn, not about what
        // was captured.
        const yields = (ns > 1) || p.capStart || p.capEnd;
        if (!yields) { so = base * 16; continue; }
        // 🔴 THE PIECE MEANS, WHICH ARE NOT PER STATION AND NOT STATIC. The
        // shader's flat normal is the piece mean of the station normals - the
        // reference quantises one value per piece per side, and feeding it a
        // per-quad value snaps the two into different bands at every station
        // boundary. So they move with the geometry and travel in their own
        // small table, one entry a piece.
        //
        // A PLAIN NORMALISED MEAN, deliberately. buildMeshPart sign-aligns the
        // frames before averaging, but only when the frame probe did NOT supply
        // them - "nothing to decide when the frame came from the renderer: its
        // sign is the one every captured dot product was taken against". This
        // path always has the probe, so that branch never runs.
        //
        // ...and w is MINUS wa: buildMeshPart stores the frame's w negated,
        // because R - L runs along -wa and the L side's outward direction is
        // minus that.
        const pid = po / 8;
        let nmx = 0; let nmy = 0; let nmz = 0;
        let wmx = 0; let wmy = 0; let wmz = 0;
        let kSum = 0;
        const S2 = scratch.stations;
        for (let k = 0; k < ns; k++) {
            const o = (base + k) * 16;
            nmx += S2[o + 4]; nmy += S2[o + 5]; nmz += S2[o + 6];
            wmx -= S2[o + 8]; wmy -= S2[o + 9]; wmz -= S2[o + 10];
            kSum += S2[o + 11];
        }
        const nl = Math.sqrt(nmx * nmx + nmy * nmy + nmz * nmz) || 1;
        const wl = Math.sqrt(wmx * wmx + wmy * wmy + wmz * wmz) || 1;
        pieceRoom(po + 8);
        const PP = scratch.pieces;
        PP[po] = nmx / nl; PP[po + 1] = nmy / nl; PP[po + 2] = nmz / nl;
        // 🔴 NO HYSTERESIS HERE, AND THAT IS A MEASURED DECISION. The sign of
        // this mean decides the pale inner face of a Richardson helix and it
        // passes through zero - 75 of 9,424 piece means cross it over 15 frames
        // of 9FOG - so holding a marginal crossing looked like the fix for the
        // reported flicker. It is not: with the crossings held, the oscillating
        // pixels went from 0.4182% to 0.4160%, which is nothing. See the note
        // in docs/archive/PERF_NOTES.md for where the flicker actually lives.
        PP[po + 3] = kSum / ns;
        PP[po + 4] = wmx / wl; PP[po + 5] = wmy / wl; PP[po + 6] = wmz / wl;
        // 🔴 AND THE SPARE SLOT CARRIES THE TWO-TONE CANDIDACY, FRESH. The
        // instance row bakes it as `colMode` 3 - facesOf writes
        // `twoCand = !isSide && rich && p.ss === 'H' && !p.co` - and that is a
        // SECONDARY STRUCTURE test, so a frame whose assignment has drifted
        // since the mesh was built draws the last assignment's helices.
        //
        // Invisible today because a change of letter also changes the station
        // count and forces a rebuild. The moment the sampling is made uniform
        // it stops doing that (tests/ss_axis.py) and this is what is left: the
        // measured 0.1376% of _traj_1tim.pdb's frame 2, thirty-two rows of
        // lane 15, which tests/station_unpinned.py catches.
        //
        // It goes here because the piece table is rewritten from the prims on
        // every frame, which is the same reason `aK` is read from slot 3
        // rather than from the row beside it.
        // 🔴 AND THE STRAND'S PALE SIDE FACES RIDE THE SAME SLOT, as bit 2.
        // `edgeWhite = isSide && rich && (p.ss === 'E' || p.naRung)` in facesOf
        // paints a Richardson strand's two side faces 244,246,240 and bakes
        // colMode 2 to say so - and that is a letter, exactly like the helix
        // test above. Once an arrowhead stopped forcing a rebuild, a residue
        // becoming a strand without one left those sides the loop's colour:
        // 0.7565% of _traj_unfold.pdb's frame at a worst channel of 172,
        // measured by tests/station_unpinned.py, against 0.0287% before.
        //
        // One float rather than two because a piece row is eight and both
        // texels are full: bit 1 is the two-tone candidate, bit 2 the pale
        // side, and the shader takes them apart.
        // ...and bit 4 is `fullOutline`: exactly `rich && ss === 'E'`, which is
        // NOT the same test as bit 2 - that one takes a nucleic rung too, and a
        // rung draws no creases. refreshEdgesFromStations reads this one to
        // decide whether a strip's cross edge is drawn this frame.
        PP[po + 7] = ((rich && p.ss === 'H' && !p.co) ? 1 : 0)
            + ((rich && (p.ss === 'E' || p.naRung)) ? 2 : 0)
            + ((rich && p.ss === 'E') ? 4 : 0);
        po += 8;
        // ...the caps first, exactly as facesOf pushes them. A cap is not a
        // swept quad - it is the cross-section itself - so it names its own
        // station and a surface of its own.
        faceRoom(fo + 2 + (ns - 1) * 4);
        const FS = scratch.faceStation; const FU = scratch.faceSurf;
        const FP = scratch.facePiece;
        if (p.capStart) { FS[fo] = base; FU[fo] = 4; FP[fo] = pid; fo += 1; }
        if (p.capEnd) { FS[fo] = base + ns - 1; FU[fo] = 5; FP[fo] = pid; fo += 1; }
        for (let k = 0; k + 1 < ns; k++) {
            for (let si = 0; si < 4; si++) {
                FS[fo] = base + k; FU[fo] = si; FP[fo] = pid; fo += 1;
            }
        }
        }
    }
    if (!fo) return null;
    // Subarrays, not copies: the caller reads them and either uploads or
    // compares, both before the next capture overwrites them.
    return {
        stations: scratch.stations.subarray(0, so),
        stationCount: so / 16,
        faceStation: scratch.faceStation.subarray(0, fo),
        faceSurf: scratch.faceSurf.subarray(0, fo),
        facePiece: scratch.facePiece.subarray(0, fo),
        pieces: scratch.pieces.subarray(0, po),
        pieceCount: po / 8,
        faceCount: fo,
        missing, missingWhy: why,
    };
}

function stationRowsFromFaces(faces, rows) {
    if (!faces || faces.length < rows) return null;
    const out = new Float32Array(rows * STATION_ROW);
    for (let f = 0; f < rows; f += 1) {
        const face = faces[f];
        if (!face) return null;
        const o = f * STATION_ROW;
        const c = face.c || { r: 0, g: 0, b: 0 };
        out[o + 3] = c.r; out[o + 4] = c.g; out[o + 5] = c.b;
        // flags0: k, top, iMul, stick
        out[o + 6] = face.kAvg || 0;
        out[o + 7] = face.top === undefined ? 1 : face.top;
        out[o + 8] = face.iMul === undefined ? 1 : face.iMul;
        out[o + 9] = face.stick ? 1 : 0;
        // flags1: side, cap, sheet, residue
        out[o + 10] = face.side ? 1 : 0;
        out[o + 11] = face.cap ? 1 : 0;
        out[o + 12] = face.sheetA ? 1 : 0;
        out[o + 13] = face.res || 0;
        // flags2: palette slot, colour mode, packed bits, sheet at the far end
        out[o + 14] = face.pal === undefined ? -1 : face.pal;
        out[o + 15] = face.colMode || 0;
        out[o + 16] = (face.two ? 1 : 0) + (face.unlit ? 2 : 0)
            + (face.plate ? 4 : 0) + (face.disc ? 8 : 0);
        out[o + 17] = face.sheetB ? 1 : 0;
    }
    return out;
}

// ONE WAY TO PUT A STATION TEXTURE ON THE CARD. A build allocates one from the
// capture and a restore allocates one from the cached copy, and two copies of
// the filter and wrap settings are two chances for a restored mesh to sample
// its table differently from the mesh it was built beside.
function stationTexture(padded, w, h) {
    const t = _h.gl.createTexture();
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, t);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MIN_FILTER, _h.gl.NEAREST);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MAG_FILTER, _h.gl.NEAREST);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_S, _h.gl.CLAMP_TO_EDGE);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_T, _h.gl.CLAMP_TO_EDGE);
    _h.gl.texImage2D(_h.gl.TEXTURE_2D, 0, _h.gl.RGBA32F, w, h, 0, _h.gl.RGBA, _h.gl.FLOAT, padded);
    return t;
}

// ====================================================================
// A CACHED MESH HOLDS ITS STATION TABLE AS DATA, NEVER AS GL OBJECTS
//
// A station table is CPU arrays - the mapping, the static rows, the padded
// geometry - plus three GL handles: the row buffer and the station and piece
// textures. The card owns ONE live set of those, and clearResidentStations
// deletes it whenever a new table is installed.
//
// 🔴 captureMesh kept the table with `Object.assign({}, residentStations)`,
// which copied the HANDLES along with the arrays. The very next build deleted
// the objects they named, so every mesh in the cache was holding a table whose
// buffer and textures no longer existed - and a restore handed that table back.
// Every check on the fast path reads the arrays, which were intact, so all of
// them agreed: mapping equal, counts equal, `stale` false. updateStations wrote
// into a deleted texture, which WebGL no-ops without a word, and the draw bound
// objects that were gone. Measured on 1YNE, Hide / Plate / Hide and
// Hide / Show / Hide: the third press takes the station path with
// `live: false`, and the hairpin comes back as two translucent spheres and a
// handful of stray lines. The 2D painter drew every one of those states
// correctly, and a forced invalidate() - which throws both halves away - always
// fixed it, which is how it read as a cache fault for three rounds before the
// handles were checked.
//
// So the cache holds a SNAPSHOT: every field but the handles. A restore makes
// the live set from it, the same way activateMesh already re-uploads the fill
// and the edges from the CPU arrays a mesh keeps - so the card's objects always
// belong to exactly one table, the live one, and there is nothing in the cache
// for a delete to leave dangling. The cost is paid on a mesh EXCHANGE - one
// buffer and two texture uploads of data already in hand - and not on a frame
// step, which never exchanges a mesh.
function stationsSnapshot(t) {
    if (!t) return null;
    const snap = Object.assign({}, t);
    snap.buf = null; snap.stationTex = null; snap.pieceTex = null;
    return snap;
}

// ...and the live set made from one. The pads are COPIED: updateStations writes
// into the live table's pads in place, and the snapshot stays in the cache
// after a restore, so sharing them would let a later frame rewrite a cached
// mesh from under itself.
function activateStations(snap) {
    _h.activeCacheEntry = null;
    clearResidentStations();
    if (!_h.gl || !snap || !snap.rows || !snap.stationPad || !snap.piecePad
        || !(snap.stationW > 0) || !(snap.pieceW > 0)) return;
    const live = Object.assign({}, snap);
    live.stationPad = new Float32Array(snap.stationPad);
    live.piecePad = new Float32Array(snap.piecePad);
    live.buf = _h.gl.createBuffer();
    _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, live.buf);
    _h.gl.bufferData(_h.gl.ARRAY_BUFFER, live.rows, _h.gl.STATIC_DRAW);
    live.stationTex = stationTexture(live.stationPad, snap.stationW,
        live.stationPad.length / (snap.stationW * 4));
    live.pieceTex = stationTexture(live.piecePad, snap.pieceW,
        live.piecePad.length / (snap.pieceW * 4));
    _h.residentStations = live;
}

function makeResidentStations(mesh, fill) {
    if (!_h.gl || !mesh || !fill) return null;
    // 🔴 TWO SOURCES FOR FIFTEEN FLOATS, AND THE FILL IS THE OPTIONAL ONE NOW.
    // Where the ribbon's instance rows are not drawn they are not built either,
    // and the fill comes back empty; the same numbers are read off the face.
    // tests/station_rows.py holds the two derivations to zero differing floats
    // over 47,533 rows, which is what makes the choice a matter of route.
    const fromFill = fill.length > 0;
    const rows = fromFill
        ? Math.min(mesh.faceCount, Math.floor(fill.byteLength / FILL_BYTES))
        : mesh.faceCount;
    const data = fromFill ? new Float32Array(rows * STATION_ROW)
        : stationRowsFromFaces(_h.stationFillFaces, rows);
    if (!data) return null;
    const fBuf = fromFill ? fill.buffer : null;
    const fOff = fromFill ? fill.byteOffset : 0;
    const fi16 = fromFill ? new Int16Array(fBuf, fOff, rows * FILL_I16S) : null;
    const fu8 = fromFill ? new Uint8Array(fBuf, fOff, rows * FILL_BYTES) : null;
    const ff32 = fromFill ? new Float32Array(fBuf, fOff, rows * FILL_WORDS) : null;
    for (let f = 0; f < rows; f++) {
        const o = f * STATION_ROW;
        data[o] = mesh.faceStation[f];
        data[o + 1] = mesh.faceSurf[f];
        data[o + 2] = mesh.facePiece[f];
        if (!fromFill) continue;
        const fw = f * FILL_WORDS, fh = f * FILL_I16S, fb = f * FILL_BYTES;
        data[o + 3] = fu8[fb + 80]; data[o + 4] = fu8[fb + 81]; data[o + 5] = fu8[fb + 82];
        data[o + 6] = fi16[fh + 39] / 32767;
        const fl = fu8[fb + 84];
        data[o + 7] = (fl & 1) ? 1 : 0;
        data[o + 8] = fu8[fb + 86] * 0.01;
        data[o + 9] = (fl & 2) ? 1 : 0;
        data[o + 10] = (fl & 4) ? 1 : 0;
        data[o + 11] = (fl & 8) ? 1 : 0;
        data[o + 12] = (fl & 16) ? 1 : 0;
        data[o + 13] = ff32[fw + 22];
        data[o + 14] = ff32[fw + 23];
        data[o + 15] = fu8[fb + 83];
        data[o + 16] = fu8[fb + 85];
        data[o + 17] = (fl & 32) ? 1 : 0;
    }
    // 🔴 THE SAME FIFTEEN FLOATS, DERIVED THE OTHER WAY, AND COMPARED. The row
    // above is lifted out of the instance row on the argument that facesOf
    // computed those numbers and they are the same either way. This is that
    // argument as a measurement: stationRowsFromFaces reads them off the face,
    // and every float has to agree. Off unless asked for - it builds a second
    // table - and tests/station_rows.py is what asks.
    if (typeof window !== 'undefined' && _DBG.stationRowCheck) {
        const alt = stationRowsFromFaces(_h.stationFillFaces, rows);
        const d = { rows, faces: _h.stationFillFaces ? _h.stationFillFaces.length : -1,
            built: !!alt, diffs: 0, first: null };
        if (alt) {
            for (let f = 0; f < rows && d.diffs < 4096; f += 1) {
                for (let k = 3; k < STATION_ROW; k += 1) {
                    const i = f * STATION_ROW + k;
                    if (data[i] !== alt[i]) {
                        d.diffs += 1;
                        if (!d.first) {
                            d.first = `row ${f} column ${k}: ${data[i]} against ${alt[i]}`;
                        }
                    }
                }
            }
        }
        _DBG.stationRowDiff = d;
    }
    const buf = _h.gl.createBuffer();
    _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, buf);
    _h.gl.bufferData(_h.gl.ARRAY_BUFFER, data, _h.gl.STATIC_DRAW);

    const maxW = _h.gl.getParameter(_h.gl.MAX_TEXTURE_SIZE) || 2048;
    const mkTex = (floats, texels) => {
        const w = Math.min(maxW, Math.max(1, texels));
        const h = Math.ceil(texels / w);
        const padded = new Float32Array(w * h * 4);
        padded.set(floats.subarray(0, Math.min(floats.length, w * h * 4)));
        const t = stationTexture(padded, w, h);
        // ...and KEEP the padded copy. updateStations allocates exactly this
        // array on the first fast frame and holds it from then on, so nothing
        // is added at the peak - what changes is that the two paths leave the
        // same thing behind. Dropped here, `stationPad` was empty on any mesh
        // that had never taken the fast path, which is every mesh a probe
        // builds and reads in one step: tests/ss_axis.py read zero floats of
        // geometry across a letter change and could not tell that from a
        // change that did nothing.
        return { tex: t, w, h, pad: padded };
    };
    const st = mkTex(mesh.stations, mesh.stationCount * 4);
    const pc = mkTex(mesh.pieces, Math.max(1, mesh.pieceCount * 2));
    return {
        buf, count: rows,
        // 🔴 COPIES, NOT THE VIEWS HANDED IN. stationMeshOf writes into buffers
        // it reuses every frame, so keeping its subarrays here would mean the
        // "installed" mapping was overwritten by the next capture - and
        // updateStations would then compare the new mapping against itself and
        // agree with everything, which is the one thing it exists not to do.
        faceStation: new Float32Array(mesh.faceStation),
        facePiece: new Float32Array(mesh.facePiece),
        // ...and the SURFACE, which stationsMatch does not need - a face that
        // kept its station and its piece kept its surface too - but a splice
        // does: it is what says a face at the end of the new list is the same
        // face as the one at the end of the old, rather than a different
        // surface of the same station. See stationSplicePlan.
        faceSurf: new Float32Array(mesh.faceSurf),
        // ...and the static row itself, because the OUTWARD normal an edge
        // carries flips with the face's `top` flag and that flag lives here.
        rows: data,
        stations: new Float32Array(mesh.stations),
        stationTex: st.tex, stationW: st.w, stationPad: st.pad,
        pieceTex: pc.tex, pieceW: pc.w, piecePad: pc.pad,
        stationCount: mesh.stationCount, pieceCount: mesh.pieceCount,
        bytes: data.byteLength + mesh.stations.byteLength + mesh.pieces.byteLength,
    };
}

/**
 * THE STATION TABLE FOR THIS FRAME, captured the way the mesh is.
 *
 * 🔴 THE CAPTURE HAS TO BE captureFrom AND NOT A HAND-ROLLED ONE. It does more
 * than set the probes: it turns off view culling and the clip slab, and it
 * gives flat pieces a real thickness (cartoonGpuRibbonThick, and a richardson
 * helix its own floor) because a zero-thickness solid has no outward direction.
 * A table captured without those describes a slightly different ribbon, and
 * installing one convention while updating in the other drew 8.6% of the pixels
 * differently at worst 224 - a whole silhouette's width of outline, from two
 * captures that both looked correct on their own.
 *
 * So there is one way to build a station table, and this is it.
 */
function stationMeshNow(renderer, w, h, colors) {
    _h.currentModelCenter = modelCenterOf(renderer);
    _h.currentCapCentre = viewSpanOf(renderer).centre;
    // 🔴 THE ROTATED COORDINATES FIRST, AND THIS IS NOT OPTIONAL. The renderer
    // skips its rotation loop whenever it expects the GPU to take the frame, so
    // on a steady frame rotatedCoords belongs to whenever it was last needed -
    // and captureFrom runs the whole 2D renderer, which is built on it. The
    // rebuild path settles this debt before capturing and says so in a comment;
    // the fast path did not, and captured the PREVIOUS frame's geometry. It
    // drew a perfectly good ribbon one step behind: 8.6% of pixels, worst 224,
    // stable to four digits across runs because it was not noise at all.
    if (typeof renderer._ensureRotated === 'function') renderer._ensureRotated();
    // 🔴 THE MESH'S OWN COLOURS BY DEFAULT. captureFrom reads one per position
    // and dereferences it without asking, so a caller with nothing to say about
    // colour has to be given the array the resident mesh was built with rather
    // than null - which crashes inside drawRun, four frames from the call.
    const cap = captureFrom(renderer, w, h, colors || _h.appColors);
    if (!cap || !cap.prims) {
        _h.stationRefusal = 'the capture returned no prims';
        return null;
    }
    // ...kept for the rebuild that may follow this one. See heldCapture.
    // 🔴 AND A PROBE CAN DROP IT, so tests/capture_once.py can watch itself
    // fail: without the held capture the rebuild takes its own, which is the
    // second 2D pass that gate exists to forbid. Off in every build but the
    // probe's.
    _h.heldCapture = _DBG.noHeldCapture ? null : cap;
    // ...and the centre line lands where every other consumer reads it, so the
    // selection halo follows this frame rather than the last one.
    if (typeof renderer._storeRibbonTrace === 'function') {
        renderer._storeRibbonTrace(cap.trace);
    }
    return stationMeshFrom(renderer, cap);
}

/**
 * THE STATION MESH FROM A CAPTURE SOMEONE ELSE ALREADY PAID FOR.
 *
 * Split out of stationMeshNow so the rebuild path can use it: on the frame that
 * INSTALLS the table there is no fast-path mesh to inherit, and capturing again
 * to build one is the third capture of the same frame. The rebuild has the
 * prims in its hand - this turns them into a table without touching the 2D pass.
 *
 * 🔴 IT DOES NOT STORE THE TRACE. Both callers do that themselves, and doing it
 * here as well would store it twice on the rebuild path.
 */
function stationMeshFrom(renderer, cap, optCentre) {
    const liveC = (typeof renderer._computeViewCentre === 'function'
        ? renderer._computeViewCentre(renderer.objectsData[renderer.currentObjectName])
        : null) || viewSpanOf(renderer).centre;
    const centre = optCentre || (_h.resident && _h.resident.capCentre) || modelCenterOf(renderer);
    const mesh = stationMeshOf(cap.prims, renderer._ribbonTrace || [],
        renderer.viewerState.rotation, centre,
        renderer.cartoonRichardson === true, liveC);
    // ...and THIS FRAME'S drawn positions travel with it. The capture already
    // produced them; without carrying them over, the overlay - halo, picking,
    // Orient - keeps projecting the frame the mesh was built at.
    if (mesh) mesh.pos = cap.pos;
    // ...and the prims themselves, for the parts the station table does NOT
    // describe. stationMeshOf only reads the rib ones and does not consume the
    // array, so the sticks are still in it and refreshSticksFrom rebuilds them
    // from here rather than running a second capture.
    if (mesh) mesh.prims = cap.prims;
    // ...and THE SCALE THEY WERE PROJECTED AT, which is this frame's and not
    // the mesh's. Everything refreshSticksFrom does with a scale is unproject
    // these prims back to model Angstrom, so it has to be the one the capture
    // used - see the call.
    if (mesh) mesh.capScale = cap.scale;
    // 🔴 WHY, WHEN IT IS NOTHING. Returning null and leaving the reason unset
    // meant a silent fall-back: the path simply never engaged and the only
    // symptom was that it was not faster. The three ways to get nothing are all
    // different problems.
    if (!mesh) {
        const ribs = cap.prims.filter((q) => q && q.kind === 'rib' && q.Lp).length;
        const trace = renderer._ribbonTrace;
        _h.stationRefusal = `no station table: ${cap.prims.length} prims,`
            + ` ${ribs} of them ribbon, trace ${trace ? trace.length : 'absent'}`
            + ` (coords ${renderer.coords ? renderer.coords.length : 0};`
            + ' the trace is capped at 20000 by _wantRibbonTrace)';
    }
    return mesh;
}

/**
 * Build the station resources and hand them to the draw path.
 *
 * Separate from makeResidentStations so a caller can build a table without
 * installing it - which is what tests/station_corners.py does, and what any
 * comparison of the two paths needs.
 */
function installStations(mesh, fill) {
    clearResidentStations();
    _h.stationRefusal = null;
    // 🔴 THE TABLE HAS TO COVER EVERY FACE THE MESH HOLDS, and on a nucleosome
    // it does not. stationMeshOf walks `rib` prims; base plates, ligands and
    // contacts are the OTHER group and arrive as faces with no station behind
    // them. Drawing 15,216 instances where the mesh holds 17,558 loses the
    // plates - measured on 1AOI as 14.5% of the frame inked against 13.6% - and
    // a path that quietly drops a whole class of geometry is worse than one
    // that declines.
    //
    // Declining is right for now and not forever: makeResident already keeps
    // the three groups apart, so the ribbon can be drawn from stations and the
    // rest from its rows in a second pass. Until that exists, this says no and
    // says why.
    // 🔴 THE TABLE COVERS A PREFIX, NOT NECESSARILY THE WHOLE MESH, and that is
    // the difference between working on real structures and not. stationMeshOf
    // walks `rib` prims; base plates, ligands, contacts and lone atoms are the
    // OTHER groups, and makeResident concatenates them AFTER the ribbon. So the
    // ribbon is instances [0, count) and the rest is [count, resident.count),
    // and drawResident issues one draw for each.
    //
    // Refusing on any mismatch was the first cut, and on a 10,000-residue chain
    // it cost the whole path for ONE face: 139,622 described against 139,623
    // held. A stray lone atom should not decide whether a trajectory animates.
    // ...counted from whichever source the rows will come from. An empty fill
    // means the ribbon's rows were never built (see makeResident), and the face
    // list is then what has to cover the table.
    const rows = (fill && fill.length) ? Math.floor(fill.length / FILL_STRIDE)
        : (_h.stationFillFaces ? _h.stationFillFaces.length : 0);
    if (!mesh || !mesh.faceCount || mesh.faceCount > rows) {
        _h.stationRefusal = `the station table describes ${mesh ? mesh.faceCount : 0}`
            + ` faces and the mesh holds ${rows} - it cannot cover more than the`
            + ' mesh, so this is a table for a different structure';
        return false;
    }
    _h.residentStations = makeResidentStations(mesh, fill);
    if (_h.residentStations) _h.residentStations.stale = false;
    // WHICH PRIMS THE TABLE COULD NOT DESCRIBE, kept for the same reason
    // stationDecline is: a prefix that stops short blocks the fast path for the
    // whole structure, and "9 rows in the tail" is not an answer until it says
    // which of the three ways a prim can fail to yield stations it was.
    _h.lastMeshMissing = mesh.missingWhy
        ? Object.assign({ total: mesh.missing }, mesh.missingWhy) : null;
    return !!_h.residentStations;
}

/**
 * THE OUTLINE, MOVED WITH THE STATIONS.
 *
 * The ink pass draws each edge as an instance carrying its two endpoints and
 * its two adjacent faces' normals, all in model space. Every one of those
 * twelve floats is geometry, so on a trajectory they belong to whatever frame
 * the mesh was built for - which is why the fast path used to decline whenever
 * outlines were on: the ribbon moved and its outline stayed, 5.4% of the pixels
 * at a worst channel of 224.
 *
 * The edge pass records where each row came from (see E_I): the two endpoint
 * corners as fi*12 + corner*3, and the two faces whose normals it holds. That
 * is enough to rewrite the twelve floats from a station table without running
 * the hash, the adjacency or the crease test again.
 *
 * 🔴 WHAT IS NOT REDONE IS THE CLASSIFICATION. Whether an edge is a boundary or
 * a crease was decided at build time from the angle between its two faces, and
 * that angle moves a little with the geometry. Recomputing it would let edges
 * appear and disappear between frames, which is a change of topology and
 * exactly what this path exists to avoid; keeping it is the same approximation
 * as keeping the piece cuts. It holds while the fold does - which is the
 * condition the whole path already asks for.
 *
 * 🔴 AND A CONTACT HAS NO SOURCE. Contacts ride through the same instance
 * buffer as annotations with their own endpoints and no face behind them; their
 * provenance is -1 and they are left exactly as they were.
 */
// IS THE PIECE THIS FACE BELONGS TO A RICHARDSON STRAND, THIS FRAME? The piece
// row's spare slot carries the letter-dependent flags, rewritten from the prims
// every frame: bit 1 the two-tone candidate, bit 2 the pale side, bit 4 exactly
// `rich && ss === 'E'`, which is what fullOutline asks.
function pieceIsStrand(mesh, face) {
    if (!mesh || !mesh.facePiece || !mesh.pieces) return false;
    if (!(face >= 0) || face >= mesh.facePiece.length) return false;
    const pid = mesh.facePiece[face];
    if (!(pid >= 0)) return false;
    const at = pid * 8 + 7;
    return at < mesh.pieces.length && (Math.round(mesh.pieces[at]) & 4) !== 0;
}

/**
 * ONE CORNER OF ONE FACE, FROM THIS FRAME'S STATIONS. The four corner curves,
 * as signs on the width and thickness axes, in the order facesOf pushes them:
 * q = [A[k], B[k], B[k+1], A[k+1]]. Shared by the edge refresh, which moves the
 * outline with the surfaces, and by stationsMatch, which asks whether a weld the
 * build made still holds - one rule, so the two cannot disagree about where a
 * corner is.
 */
function stationCornerInto(mesh, face, idx, out) {
    const st = mesh.stations;
    const surf = mesh.faceSurf[face];
    if (surf === 6) {
        const o = mesh.faceStation[face] * 16 + idx * 4;
        out[0] = st[o];
        out[1] = st[o + 1];
        out[2] = st[o + 2];
        return;
    }
    // ...the signs and which station, straight out of CORNER_SW/SG/DK
    const t = surf * 4 + idx;
    const sw = CORNER_SW[t]; const sg = CORNER_SG[t];
    const o = (mesh.faceStation[face] + CORNER_DK[t]) * 16;
    const hw = st[o + 3]; const ht = st[o + 7];
    out[0] = st[o] + st[o + 8] * hw * sw + st[o + 4] * ht * sg;
    out[1] = st[o + 1] + st[o + 9] * hw * sw + st[o + 5] * ht * sg;
    out[2] = st[o + 2] + st[o + 10] * hw * sw + st[o + 6] * ht * sg;
}

// WHICH FRAME VECTOR POINTS OUT OF EACH STICK SURFACE: the offset of the
// vector in the station's sixteen floats, and its sign. 4 and 5 are the two
// caps (-tv, +tv), 7..10 the four sides (+ub, -wa, -ub, +wa); every other
// surface is the ribbon's and reads -1, which is also the test for "is this a
// stick's". Typed, and indexed by surf, because the edge refresh walks every
// face of the mesh on every frame of a playback.
const STICK_AXIS_OFF = new Int8Array(CORNER_SURFS).fill(-1);
const STICK_AXIS_SGN = new Int8Array(CORNER_SURFS);
for (const [sf, off, sgn] of [[4, 12, -1], [5, 12, 1], [7, 4, 1],
    [8, 8, -1], [9, 4, -1], [10, 8, 1]]) {
    STICK_AXIS_OFF[sf] = off; STICK_AXIS_SGN[sf] = sgn;
}

/**
 * A STICK FACE'S OUTWARD NORMAL, FROM ITS OWN FOUR CORNERS.
 *
 * 🔴 AND NOT FROM THE SECTION'S AXIS, WHICH IS WHAT IT USED TO BE. A ribbon
 * section is perpendicular to the chain, so for surfaces 0..3 the frame vector
 * IS the face normal. A stick's is not: a mitred junction and the flush cut
 * where a side chain meets the backbone both slide the four corners along the
 * bond, which tilts `ub` and `wa` out of the faces they are meant to stand on
 * while the faces themselves stay where they are.
 *
 * buildMeshPart derives a stick face's normal from the Newell sum over its own
 * corners (`f.stick` takes the winding, oriented against the prim's own `nl`).
 * This is that sum over the corners the station rule reconstructs, so the two
 * derivations answer with one number - the remedy stationBoundsInto already
 * has, and the same class of fault the outline had before the station rule was
 * shared. The axis chooses only the SIGN, which is all it was ever right about.
 *
 * VS3D_STATIONS carries the GLSL twin of this (`stickFaceN`); the shader cannot
 * call a JS function, and that one duplication is the same one every line of
 * that shader already lives with.
 */
let _stationCornersScratch = new Float32Array(0);
let _stationCornersCount = 0;
let _stationCornersMesh = null;
let _edgeFaceStrandScratch = new Uint8Array(0);

function stickFaceNormalInto(mesh, face, surf, out) {
    const aoff = (surf >= 0 && surf < CORNER_SURFS) ? STICK_AXIS_OFF[surf] : -1;
    if (aoff < 0) return false;
    const sgn = STICK_AXIS_SGN[surf];
    const st = mesh.stations;
    const o = mesh.faceStation[face] * 16 + aoff;
    const axx = st[o] * sgn; const axy = st[o + 1] * sgn; const axz = st[o + 2] * sgn;
    let nx = 0; let ny = 0; let nz = 0;
    if (mesh === _stationCornersMesh && face >= 0 && face < _stationCornersCount) {
        const cb = face * 12;
        const c0x = _stationCornersScratch[cb];
        const c0y = _stationCornersScratch[cb + 1];
        const c0z = _stationCornersScratch[cb + 2];
        const c1x = _stationCornersScratch[cb + 3];
        const c1y = _stationCornersScratch[cb + 4];
        const c1z = _stationCornersScratch[cb + 5];
        const c2x = _stationCornersScratch[cb + 6];
        const c2y = _stationCornersScratch[cb + 7];
        const c2z = _stationCornersScratch[cb + 8];
        const c3x = _stationCornersScratch[cb + 9];
        const c3y = _stationCornersScratch[cb + 10];
        const c3z = _stationCornersScratch[cb + 11];
        nx = (c0y - c1y) * (c0z + c1z)
            + (c1y - c2y) * (c1z + c2z)
            + (c2y - c3y) * (c2z + c3z)
            + (c3y - c0y) * (c3z + c0z);
        ny = (c0z - c1z) * (c0x + c1x)
            + (c1z - c2z) * (c1x + c2x)
            + (c2z - c3z) * (c2x + c3x)
            + (c3z - c0z) * (c3x + c0x);
        nz = (c0x - c1x) * (c0y + c1y)
            + (c1x - c2x) * (c1y + c2y)
            + (c2x - c3x) * (c2y + c3y)
            + (c3x - c0x) * (c3y + c0y);
    } else {
        for (let i = 0; i < 4; i += 1) {
            stationCornerInto(mesh, face, i, i === 0 ? STK_A : STK_B);
            if (i === 0) { STK_C[0] = STK_A[0]; STK_C[1] = STK_A[1]; STK_C[2] = STK_A[2]; continue; }
            nx += (STK_A[1] - STK_B[1]) * (STK_A[2] + STK_B[2]);
            ny += (STK_A[2] - STK_B[2]) * (STK_A[0] + STK_B[0]);
            nz += (STK_A[0] - STK_B[0]) * (STK_A[1] + STK_B[1]);
            STK_A[0] = STK_B[0]; STK_A[1] = STK_B[1]; STK_A[2] = STK_B[2];
        }
        nx += (STK_A[1] - STK_C[1]) * (STK_A[2] + STK_C[2]);
        ny += (STK_A[2] - STK_C[2]) * (STK_A[0] + STK_C[0]);
        nz += (STK_A[0] - STK_C[0]) * (STK_A[1] + STK_C[1]);
    }
    let nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    // A DEGENERATE QUAD KEEPS THE AXIS, rather than normalising to NaN - which
    // would make the face's silhouette verdict meaningless at every angle
    // instead of at one.
    if (!(nl > 1e-10)) {
        const al = Math.sqrt(axx * axx + axy * axy + axz * axz) || 1;
        out[0] = axx / al; out[1] = axy / al; out[2] = axz / al;
        return true;
    }
    if (nx * axx + ny * axy + nz * axz < 0) nl = -nl;
    out[0] = nx / nl; out[1] = ny / nl; out[2] = nz / nl;
    return true;
}
const STK_A = [0, 0, 0]; const STK_B = [0, 0, 0]; const STK_C = [0, 0, 0];
const STK_OUT = [0, 0, 0];

/**
 * 🔴 A WELD BETWEEN OPPOSITE SIDES OF THE RIBBON IS ONLY A WELD WHILE THE RIBBON
 * IS COLLAPSED THERE. The edge table is keyed by corner POSITION, so where a
 * station has no thickness - a flat point, the first copy of a duplicated
 * station - the top face's corner and the bottom face's land on each other and
 * the build files them as ONE edge with two faces. The station path keeps the
 * edge table for good, so when a later frame gives that station its thickness
 * back the row still names both faces: its endpoints come from one of them,
 * its normals are roughly perpendicular, and the silhouette test draws it - a
 * stroke across the strand, at the place the sheet was broken when the mesh
 * was built. Reported as a line at the E|EE interface during an animation that
 * a rebuild, or a reloaded session, does not show.
 *
 * 🔴 SO THE ROW IS SWITCHED OFF FOR THE FRAME, NOT THE MESH REBUILT. Two faces
 * that no longer meet have no edge between them, and a row that draws nothing
 * is what the fresh build of this frame has there. Declining the step was
 * written first and measured (3 rebuilds over 24 steps of the fold that
 * showed it); the fast path exists so that a letter moving costs no build,
 * and this one would have. The row is asked again every frame - the refresh
 * rewrites every two-face row's verdict first - so it comes back by itself
 * the frame the station collapses again.
 *
 * Only the rows that weld OPPOSITE surfaces are asked (top/bottom, the two
 * sides, and the stick equivalents), collected once per edge table: a handful
 * of rows where there are thousands.
 */
let oppWeldFor = null;
let oppWeldRows = null;
const _weldA = [0, 0, 0];
const _weldB = [0, 0, 0];
const _weldC = [0, 0, 0];
const OPPOSITE_SURF = (a, b) => (a === 0 && b === 1) || (a === 1 && b === 0)
    || (a === 2 && b === 3) || (a === 3 && b === 2)
    || (a === 7 && b === 9) || (a === 9 && b === 7)
    || (a === 8 && b === 10) || (a === 10 && b === 8);
/** Clip every opposite-surface row whose weld this frame opens; how many. */
function clipOpenWelds(mesh, ed) {
    if (!_h.residentEdges || !_h.residentEdges.edSrc) return 0;
    const { edSrc } = _h.residentEdges;
    const faceCount = Math.min(mesh.faceSurf.length, mesh.faceStation.length);
    if (oppWeldFor !== _h.residentEdges) {
        const rows = [];
        const n = (edSrc.length / ED_SRC) | 0;
        for (let r = 0; r < n; r += 1) {
            const oa = edSrc[r * ED_SRC];
            if (oa < 0) continue;
            const fa = edSrc[r * ED_SRC + 2];
            const fb = edSrc[r * ED_SRC + 3];
            if (edSrc[r * ED_SRC + 4] < 2 || fa < 0 || fb < 0) continue;
            if (fa >= faceCount || fb >= faceCount) continue;
            if (OPPOSITE_SURF(mesh.faceSurf[fa], mesh.faceSurf[fb])) rows.push(r);
        }
        oppWeldRows = Int32Array.from(rows);
        oppWeldFor = _h.residentEdges;
    }
    const TOL = 0.02;
    const near = (p, face) => {
        for (let k = 0; k < 4; k += 1) {
            stationCornerInto(mesh, face, k, _weldC);
            if (Math.abs(_weldC[0] - p[0]) < TOL && Math.abs(_weldC[1] - p[1]) < TOL
                && Math.abs(_weldC[2] - p[2]) < TOL) return true;
        }
        return false;
    };
    const eu8 = new Uint8Array(ed.buffer, ed.byteOffset, ed.byteLength);
    let clipped = 0;
    for (let x = 0; x < oppWeldRows.length; x += 1) {
        const r = oppWeldRows[x];
        const oa = edSrc[r * ED_SRC];
        const ob = edSrc[r * ED_SRC + 1];
        const faceA = (oa / 12) | 0;
        const faceB = (ob / 12) | 0;
        const fb = edSrc[r * ED_SRC + 3];
        const other = fb === faceA ? edSrc[r * ED_SRC + 2] : fb;
        if (faceA >= faceCount || faceB >= faceCount || other >= faceCount) continue;
        stationCornerInto(mesh, faceA, ((oa % 12) / 3) | 0, _weldA);
        stationCornerInto(mesh, faceB, ((ob % 12) / 3) | 0, _weldB);
        if (!near(_weldA, other) || !near(_weldB, other)) {
            eu8[r * EDGE_BYTES + 51] &= ~7;
            clipped += 1;
        }
    }
    return clipped;
}

function refreshEdgesFromStations(mesh) {
    // ...and what it cost, because this pass is a per-frame walk of every edge
    // row and a profile of a step puts a fifth of itself in here. Two clock
    // reads a frame; `lastEdgeRefresh.ms` is where a probe finds it.
    const __t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
    _h.lastEdgeRefresh = {why: null, rows: 0, touched: 0, ms: 0};
    if (!_h.gl || !_h.residentEdges || !_h.residentStations || !mesh) {
        _h.lastEdgeRefresh.why = !_h.residentEdges ? 'no residentEdges'
            : !_h.residentStations ? 'no residentStations' : 'no gl or mesh';
        return false;
    }
    const { ed, edSrc } = _h.residentEdges;
    if (!ed || !edSrc) { _h.lastEdgeRefresh.why = 'no ed or edSrc'; return false; }
    const st = mesh.stations;
    const rows = ed.length / ED_FLOATS;
    const edBuf = ed.buffer, edOff = ed.byteOffset;
    const ef32 = new Float32Array(edBuf, edOff, rows * EDGE_WORDS);
    const ei16 = new Int16Array(edBuf, edOff, rows * EDGE_I16S);
    const eu8 = new Uint8Array(edBuf, edOff, rows * EDGE_BYTES);
    const inv15 = 1 / 32767;
    _h.lastEdgeRefresh.rows = rows;
    if (edSrc.length < rows * ED_SRC) {
        _h.lastEdgeRefresh.why = `edSrc holds ${edSrc.length} for ${rows} rows`;
        return false;
    }
    // The four corner curves, as signs on the width and thickness axes, in the
    // order facesOf pushes them: q = [A[k], B[k], B[k+1], A[k+1]].
    const faceCount = Math.min(_h.residentStations.count,
        mesh.faceSurf.length, mesh.faceStation.length);
    const stationN = _h.residentStations.stationCount || 0;
    const haveCachedCorners = mesh === _stationCornersMesh && _stationCornersCount >= faceCount;
    const cornerOf = haveCachedCorners
        ? (face, idx, out) => {
            const cb = face * 12 + idx * 3;
            out[0] = _stationCornersScratch[cb];
            out[1] = _stationCornersScratch[cb + 1];
            out[2] = _stationCornersScratch[cb + 2];
        }
        : (face, idx, out) => stationCornerInto(mesh, face, idx, out);
    if (!_h.edgeNormals || _h.edgeNormalOk.length < faceCount) {
        _h.edgeNormals = new Float32Array(faceCount * 3);
        _h.edgeNormalOk = new Uint8Array(faceCount);
    }
    const hasPieces = !!(mesh && mesh.facePiece && mesh.pieces);
    const facePieceArr = hasPieces ? mesh.facePiece : null;
    const piecesArr = hasPieces ? mesh.pieces : null;
    const piecesLen = piecesArr ? piecesArr.length : 0;
    const facePieceLen = facePieceArr ? facePieceArr.length : 0;
    let edgeFaceStrand = _edgeFaceStrandScratch;
    if (edgeFaceStrand.length < faceCount) {
        edgeFaceStrand = new Uint8Array(faceCount);
        _edgeFaceStrandScratch = edgeFaceStrand;
    }
    {
        const srows = _h.residentStations.rows;
        for (let f = 0; f < faceCount; f += 1) {
            if (f < facePieceLen) {
                const pid = facePieceArr[f];
                const at = pid * 8 + 7;
                edgeFaceStrand[f] = (pid >= 0 && at < piecesLen && (Math.round(piecesArr[at]) & 4) !== 0) ? 1 : 0;
            } else {
                edgeFaceStrand[f] = 0;
            }
            const surf = mesh.faceSurf[f];
            const o = mesh.faceStation[f] * 16;
            const b = f * 3;
            // The two caps and the four sides are a stick's, and a stick's
            // normal is its own quad's - see stickFaceNormalInto.
            if (surf === 4 || surf === 5) {
                stickFaceNormalInto(mesh, f, surf, STK_OUT);
                _h.edgeNormals[b] = STK_OUT[0];
                _h.edgeNormals[b + 1] = STK_OUT[1];
                _h.edgeNormals[b + 2] = STK_OUT[2];
                _h.edgeNormalOk[f] = 1;
                continue;
            }
            if (surf === 6) {
                const v1x = st[o + 4] - st[o];
                const v1y = st[o + 5] - st[o + 1];
                const v1z = st[o + 6] - st[o + 2];
                const v2x = st[o + 8] - st[o];
                const v2y = st[o + 9] - st[o + 1];
                const v2z = st[o + 10] - st[o + 2];
                const nx = v1y * v2z - v1z * v2y;
                const ny = v1z * v2x - v1x * v2z;
                const nz = v1x * v2y - v1y * v2x;
                const nl = len3(nx, ny, nz) || 1;
                _h.edgeNormals[b] = nx / nl;
                _h.edgeNormals[b + 1] = ny / nl;
                _h.edgeNormals[b + 2] = nz / nl;
                _h.edgeNormalOk[f] = 1;
                continue;
            }
            if (surf >= 7 && surf <= 10) {
                stickFaceNormalInto(mesh, f, surf, STK_OUT);
                _h.edgeNormals[b] = STK_OUT[0];
                _h.edgeNormals[b + 1] = STK_OUT[1];
                _h.edgeNormals[b + 2] = STK_OUT[2];
                _h.edgeNormalOk[f] = 1;
                continue;
            }
            if (surf > 10) { _h.edgeNormalOk[f] = 0; continue; }
            const broad = surf < 2;
            const sideSign = (surf === 2) ? -1 : 1;
            const top = srows ? srows[f * STATION_ROW + 7] : 1;
            const flip = (broad && top < 0.5) ? -1 : 1;
            for (let a = 0; a < 3; a += 1) {
                _h.edgeNormals[b + a] = (broad ? st[o + 4 + a] : -st[o + 8 + a] * sideSign) * flip;
            }
            _h.edgeNormalOk[f] = 1;
        }
    }
    const pa = [0, 0, 0]; const pb = [0, 0, 0];
    // WHICH ROWS ARE A STRIP'S CROSS EDGE WITH ONLY ONE FACE BEHIND THEM.
    // Collected here and settled in a second pass, because the question they
    // ask is about the OTHER rows and those are not all written yet.
    if (!_h.oneSided || _h.oneSided.length < rows) {
        _h.oneSided = new Int32Array(rows);
        _h.oneSidedAt = new Int32Array(rows);
        _h.allRowNext = new Int32Array(rows);
    }
    if (!_h.allRowHead || _h.allRowHead.length < stationN + 2) {
        _h.allRowHead = new Int32Array(stationN + 2);
    }
    _h.allRowHead.fill(-1, 0, stationN + 2);
    let oneSidedN = 0;
    let touched = 0;
    let worstMoved = 0;
    let alwaysMoved = 0;
    const selfCheck = (typeof window !== 'undefined') && !!_DBG.edgeSelfCheck;
    for (let r = 0; r < rows; r += 1) {
        const srcBase = r * ED_SRC;
        const oa = edSrc[srcBase];
        if (oa < 0) continue;                       // a contact, not a surface edge
        const ob = edSrc[srcBase + 1];
        const fa = edSrc[srcBase + 2];
        const fb = edSrc[srcBase + 3];
        const nCount = edSrc[srcBase + 4];
        const cCosM = edSrc[srcBase + 5];
        const byLetter = edSrc[srcBase + 6] > 0;
        const faceA = (oa / 12) | 0;
        const faceB = (ob / 12) | 0;
        if (faceA >= faceCount || faceB >= faceCount) continue;
        let pax, pay, paz, pbx, pby, pbz;
        if (haveCachedCorners) {
            pax = _stationCornersScratch[oa];
            pay = _stationCornersScratch[oa + 1];
            paz = _stationCornersScratch[oa + 2];
            pbx = _stationCornersScratch[ob];
            pby = _stationCornersScratch[ob + 1];
            pbz = _stationCornersScratch[ob + 2];
        } else {
            cornerOf(faceA, ((oa % 12) / 3) | 0, pa);
            cornerOf(faceB, ((ob % 12) / 3) | 0, pb);
            pax = pa[0]; pay = pa[1]; paz = pa[2];
            pbx = pb[0]; pby = pb[1]; pbz = pb[2];
        }
        const ew = r * EDGE_WORDS, eh = r * EDGE_I16S, ebu = r * EDGE_BYTES;
        if (selfCheck) {
            pa[0] = pax; pa[1] = pay; pa[2] = paz;
            pb[0] = pbx; pb[1] = pby; pb[2] = pbz;
            for (let a = 0; a < 3; a += 1) {
                const d0 = Math.abs(ef32[ew + a] - pa[a]);
                const d1 = Math.abs(ef32[ew + 3 + a] - pb[a]);
                if (d0 > worstMoved) worstMoved = d0;
                if (d1 > worstMoved) worstMoved = d1;
            }
        }
        ef32[ew] = pax; ef32[ew + 1] = pay; ef32[ew + 2] = paz;
        ef32[ew + 3] = pbx; ef32[ew + 4] = pby; ef32[ew + 5] = pbz;
        if (fa >= 0 && fa < faceCount && _h.edgeNormalOk[fa]) {
            const b = fa * 3;
            if (selfCheck) {
                for (let a = 0; a < 3; a += 1) {
                    const d = Math.abs(ei16[eh + 12 + a] * inv15 - _h.edgeNormals[b + a]);
                    if (d > worstMoved) worstMoved = d;
                }
            }
            ei16[eh + 12] = _q15(_h.edgeNormals[b]);
            ei16[eh + 13] = _q15(_h.edgeNormals[b + 1]);
            ei16[eh + 14] = _q15(_h.edgeNormals[b + 2]);
        }
        if (fb >= 0 && fb < faceCount && _h.edgeNormalOk[fb]) {
            const b = fb * 3;
            if (selfCheck) {
                for (let a = 0; a < 3; a += 1) {
                    const d = Math.abs(ei16[eh + 16 + a] * inv15 - _h.edgeNormals[b + a]);
                    if (d > worstMoved) worstMoved = d;
                }
            }
            ei16[eh + 16] = _q15(_h.edgeNormals[b]);
            ei16[eh + 17] = _q15(_h.edgeNormals[b + 1]);
            ei16[eh + 18] = _q15(_h.edgeNormals[b + 2]);
        }
        const isStrandEdge = (fa >= 0 && fa < faceCount && edgeFaceStrand[fa] !== 0)
            || (fb >= 0 && fb < faceCount && edgeFaceStrand[fb] !== 0);
        const richNow = _h.edgeRichPreset && isStrandEdge;
        const cM = richNow ? RICH_CREASE_M : cCosM;
        if (nCount >= 2) {
            const was = (eu8[ebu + 51] & 7) - 1;
            let now = 0;
            if (cM >= 0) {
                const d2 = Math.abs(
                    (ei16[eh + 12] * ei16[eh + 16]
                        + ei16[eh + 13] * ei16[eh + 17]
                        + ei16[eh + 14] * ei16[eh + 18]) * (inv15 * inv15));
                now = (d2 < cM / 1e6) ? 2 : 0;
            }
            if (was !== now) alwaysMoved += 1;
            eu8[ebu + 51] = (eu8[ebu + 51] & ~7) | ((now + 1) & 7);
        }
        if (byLetter) {
            const was2 = (eu8[ebu + 51] & 7) - 1;
            const now2 = isStrandEdge ? (was2 < 0 ? 2 : was2) : -1;
            if (was2 !== now2) alwaysMoved += 1;
            eu8[ebu + 51] = (eu8[ebu + 51] & ~7) | ((now2 + 1) & 7);
            if (nCount < 2) {
                const ia = ((oa % 12) / 3) | 0;
                _h.oneSidedAt[oneSidedN] = mesh.faceStation[faceA]
                    + CORNER_DK[mesh.faceSurf[faceA] * 4 + ia];
                _h.oneSided[oneSidedN++] = r;
            }
        }
        {
            const st0 = mesh.faceStation[faceA];
            if (st0 >= 0 && st0 < stationN) {
                _h.allRowNext[r] = _h.allRowHead[st0]; _h.allRowHead[st0] = r;
            } else { _h.allRowNext[r] = -1; }
        }
        touched += 1;
    }
    if (oneSidedN > 0) {
        const TOL = 0.02;
        for (let x = 0; x < oneSidedN; x += 1) {
            const rx = _h.oneSided[x]; const bx = rx * EDGE_WORDS;
            if ((eu8[rx * EDGE_BYTES + 51] & 7) === 0) continue;
            const at = _h.oneSidedAt[x];
            let found = false;
            for (let dz = -2; dz <= 2 && !found; dz += 1) {
                const cell = at + dz;
                if (cell < 0 || cell >= stationN) continue;
                for (let ry = _h.allRowHead[cell]; ry >= 0; ry = _h.allRowNext[ry]) {
                if (ry === rx) continue;
                const by = ry * EDGE_WORDS;
                const s0 = Math.max(
                    Math.abs(ef32[bx] - ef32[by]), Math.abs(ef32[bx + 1] - ef32[by + 1]),
                    Math.abs(ef32[bx + 2] - ef32[by + 2]), Math.abs(ef32[bx + 3] - ef32[by + 3]),
                    Math.abs(ef32[bx + 4] - ef32[by + 4]), Math.abs(ef32[bx + 5] - ef32[by + 5]));
                const s1 = Math.max(
                    Math.abs(ef32[bx] - ef32[by + 3]), Math.abs(ef32[bx + 1] - ef32[by + 4]),
                    Math.abs(ef32[bx + 2] - ef32[by + 5]), Math.abs(ef32[bx + 3] - ef32[by]),
                    Math.abs(ef32[bx + 4] - ef32[by + 1]), Math.abs(ef32[bx + 5] - ef32[by + 2]));
                if (s0 < TOL || s1 < TOL) {
                    eu8[rx * EDGE_BYTES + 51] &= ~7; alwaysMoved += 1;
                    found = true; break;
                }
                }
            }
        }
    }
    // ...and a weld the build made across a collapsed station, which this
    // frame may have opened. See clipOpenWelds.
    _h.lastEdgeRefresh.openWelds = clipOpenWelds(mesh, ed);
    _h.lastEdgeRefresh.oneSided = oneSidedN;
    _h.lastEdgeRefresh.touched = touched;
    // 🔴 AND HOW FAR IT MOVED WHAT WAS THERE. Refreshed against the very mesh
    // it was built from, this must be zero: the rule reproduces the numbers the
    // edge pass wrote, or it is not the same rule. Any other frame it is
    // whatever the geometry moved, so the check is only meaningful at install -
    // which is exactly where a probe can make it.
    _h.lastEdgeRefresh.worst = worstMoved;
    _h.lastEdgeRefresh.ms = (typeof performance !== 'undefined')
        ? performance.now() - __t0 : 0;
    // ...and how many edges changed class, which at install must be none.
    _h.lastEdgeRefresh.reclassified = alwaysMoved;
    if (!touched) { _h.lastEdgeRefresh.why = 'no row named a source'; return false; }
    _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.bufInk);
    _h.gl.bufferData(_h.gl.ARRAY_BUFFER, ed, _h.gl.STATIC_DRAW);
    return true;
}

/**
 * NEW GEOMETRY INTO THE SAME TEXTURES, which is the whole point of the exercise.
 *
 * A trajectory step changes where the atoms are and nothing else: the face
 * list, the flags, the colours and the palette are the same, so the instance
 * buffer is untouched and only the two geometry textures are written. That is
 * 35 KB against a 191 KB rebuild on 1UBQ, and no facesOf, no buildMeshPart and
 * no edge table.
 *
 * 🔴 THE SHAPE HAS TO MATCH OR IT IS A DIFFERENT MESH. Same station count, same
 * piece count, same face count - anything else means the topology moved, which
 * is exactly the case a folding trajectory presents, and the
 * caller has to rebuild instead. texSubImage2D into a texture sized for a
 * different structure would draw whatever was left of the old one.
 */
/**
 * DOES THE TABLE STILL DESCRIBE THIS MESH? The comparison half of
 * updateStations, split out because it is PURE and the update is not.
 *
 * 🔴 THE ORDER MATTERS AND IT IS NOT OBVIOUS. refreshSticksFrom runs facesOf
 * and buildMeshPart over every stick in the structure - real work, thousands of
 * rows - and updateStations can refuse afterwards, in which case that work is
 * thrown away and the frame rebuilds anyway. Asking the cheap question first
 * means a structure whose mapping does not hold pays nothing for a path it was
 * never going to take.
 */
/**
 * CAN THIS FRAME'S TABLE BE SPLICED INTO THE LAST ONE'S, AS ONE WINDOW?
 *
 * 🔴 MEASURED, AND THE ANSWER IS USUALLY NO - WHICH IS WHY THIS IS STILL A
 * DIAGNOSTIC AND NOT A PATH. See tests/splice_window.py for the numbers. A
 * step changes several SS runs at once, scattered along the chain, so the
 * first and last changed face are far apart and everything between them falls
 * into one window: on _traj_9fog.pdb the windows are 74-96% of the face list,
 * and on _traj_1tim.pdb they range from 0 faces to 82%. A partial rebuild
 * needs a PIECEWISE decomposition - one window per changed run - which is a
 * different and larger thing, and this is what says so with a number.
 *
 * When the secondary-structure assignment moves a few runs, almost every face
 * keeps its station and its piece and only the ones in those runs change - so
 * the new face list is the old one with a WINDOW replaced and every index after
 * it shifted by a constant. Measured on _traj_9fog.pdb, a step changes a median
 * 22 of 3,348 letters and touches 16 of ~579 runs; on _traj_1tim.pdb a spliced
 * frame was head 6686, window 9, tail 249 of 6944 rows.
 *
 * This decides whether that decomposition exists, and answers null the moment
 * it does not. It compares nothing but the MAPPING - station, surface and piece
 * per face - because that is exactly what stationsMatch refuses on and exactly
 * what the instance buffer holds.
 *
 * @returns {{head:number, prevTo:number, nextTo:number, dStation:number,
 *            dPiece:number}|null} the head is the first face that differs,
 *   prevTo/nextTo the first face of the unchanged tail in each list, and the
 *   two deltas what every tail index shifts by.
 */
let lastSplicePlan = null;

function stationSplicePlan(mesh) {
    if (!_h.residentStations || !mesh) return null;
    const pS = _h.residentStations.faceStation; const nS = mesh.faceStation;
    const pF = _h.residentStations.faceSurf; const nF = mesh.faceSurf;
    const pP = _h.residentStations.facePiece; const nP = mesh.facePiece;
    if (!pS || !nS || !pF || !nF || !pP || !nP) return null;
    const pN = _h.residentStations.count;
    const nN = mesh.faceCount;
    if (!(pN > 0) || !(nN > 0)) return null;

    let head = 0;
    const lim = Math.min(pN, nN);
    while (head < lim && pS[head] === nS[head] && pF[head] === nF[head]
        && pP[head] === nP[head]) head += 1;
    if (head === lim && pN === nN) return null;   // identical: stationsMatch's job

    // 🔴 THE TAIL IS A CONSTANT SHIFT OR IT IS NOT A TAIL. A face after the
    // window keeps its geometry and its surface; what moves is WHICH station
    // and WHICH piece it points at, and that moves by however many stations and
    // pieces the window gained or lost. A tail whose faces shift by different
    // amounts is not a window at all - it is a reordering, and there is nothing
    // to splice.
    let dStation = 0; let dPiece = 0; let tail = 0;
    const room = lim - head;
    while (tail < room) {
        const a = pN - 1 - tail; const b = nN - 1 - tail;
        if (pF[a] !== nF[b]) break;
        const ds = nS[b] - pS[a]; const dp = nP[b] - pP[a];
        if (tail === 0) { dStation = ds; dPiece = dp; }
        else if (ds !== dStation || dp !== dPiece) break;
        tail += 1;
    }
    const plan = { head, prevTo: pN - tail, nextTo: nN - tail, dStation, dPiece,
        prevCount: pN, nextCount: nN };

    // 🔴 THE DECOMPOSITION IS CHECKED, NOT ASSERTED. A plan is only worth
    // anything if replaying it over the OLD mapping reproduces the NEW one
    // exactly - head verbatim, window from the new list, tail shifted by the
    // two deltas - and that is three lines to verify against the arrays both
    // already in hand. A wrong plan is a ribbon made of the wrong slices, which
    // is the fault stationsMatch exists to catch, so it is not left to an
    // argument about how the diff was computed.
    for (let i = 0; i < head; i += 1) {
        if (pS[i] !== nS[i] || pF[i] !== nF[i] || pP[i] !== nP[i]) return null;
    }
    for (let j = 0; j < pN - plan.prevTo; j += 1) {
        const a = pN - 1 - j; const b = nN - 1 - j;
        if (pF[a] !== nF[b] || nS[b] - pS[a] !== dStation
            || nP[b] - pP[a] !== dPiece) return null;
    }
    return plan;
}

function stationsMatch(mesh) {
    _h.lastStationUpdate = null;
    if (!_h.gl || !_h.residentStations || !mesh) { _h.lastStationUpdate = 'no table'; return false; }
    if (mesh.stationCount !== _h.residentStations.stationCount
        || mesh.pieceCount !== _h.residentStations.pieceCount) {
        _h.lastStationUpdate = `${mesh.stationCount}/${mesh.pieceCount} stations and`
            + ` pieces against ${_h.residentStations.stationCount}/`
            + `${_h.residentStations.pieceCount}`;
        return false;
    }
    // 🔴 THE COUNTS AGREEING IS NOT THE MAPPING AGREEING, and that distinction
    // cost two rounds of a probe reporting a fast frame with the wrong picture.
    // geom.js cuts a piece at every ORIENTATION FOLD - where the face or width
    // normal crosses zero - and those follow the geometry, so a cut can MOVE
    // from one station to another while the number of pieces and stations stays
    // exactly the same. The instance buffer still says face f reads station k;
    // it now reads the wrong one, and the frame draws a plausible ribbon made
    // of the wrong slices.
    //
    // Measured on a 30-frame trajectory of 1TIM: frames 4 and 5 matched on
    // every count and drew 7.5% of the pixels differently.
    const a = _h.residentStations.faceStation;
    const b = mesh.faceStation;
    if (!a || !b || a.length !== b.length) {
        _h.lastStationUpdate = `faceStation ${a ? a.length : 'null'} against`
            + ` ${b ? b.length : 'null'}`;
        return false;
    }
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) {
            _h.lastStationUpdate = `face ${i} of ${a.length} moved from station`
                + ` ${a[i]} to ${b[i]}`;
            return false;
        }
    }
    const pa = _h.residentStations.facePiece;
    const pb = mesh.facePiece;
    for (let i = 0; i < pa.length; i += 1) {
        if (pa[i] !== pb[i]) {
            _h.lastStationUpdate = `face ${i} of ${pa.length} moved from piece`
                + ` ${pa[i]} to ${pb[i]}`;
            return false;
        }
    }
    return true;
}

function updateStations(mesh) {
    if (!stationsMatch(mesh)) return false;
    // 🔴 THE PADDING BUFFER IS KEPT, NOT MADE. A texture row has to be whole, so
    // the data is copied into a w*h*4 array before upload - and allocating that
    // every frame put 8.7% of a step in this one function, plus its share of the
    // collector. It is the same size every frame while the topology holds.
    const put = (tex, w, floats, texels, slot) => {
        const h = Math.ceil(texels / w);
        const need = w * h * 4;
        let padded = _h.residentStations[slot];
        if (!padded || padded.length !== need) {
            padded = new Float32Array(need);
            _h.residentStations[slot] = padded;
        }
        padded.set(floats.subarray(0, Math.min(floats.length, need)));
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, tex);
        _h.gl.texSubImage2D(_h.gl.TEXTURE_2D, 0, 0, 0, w, h, _h.gl.RGBA, _h.gl.FLOAT, padded);
    };
    put(_h.residentStations.stationTex, _h.residentStations.stationW,
        mesh.stations, mesh.stationCount * 4, 'stationPad');
    put(_h.residentStations.pieceTex, _h.residentStations.pieceW,
        mesh.pieces, Math.max(1, mesh.pieceCount * 2), 'piecePad');
    // ...and, for a probe only, a COPY of what went up. The arrays are
    // subarrays of a scratch buffer that the next capture overwrites, so a
    // reference kept here would compare the next frame with itself - which is
    // the trap residentStations' own comment describes about faceStation.
    if (_DBG.stationFloatProbe) {
        _DBG.lastStations = Float32Array.from(mesh.stations);
        _DBG.lastPieces = Float32Array.from(mesh.pieces);
    }
    // 🔴 A PROBE'S LEVER, AND THE ANSWER IT GAVE. Lane 6 of a station row is
    // `kAvg`, the one float in the row that is geometry rather than topology,
    // and it is written once per BUILD. The station vertex shader is supposed
    // to ignore it - `aK` is substituted for `aKFresh`, read from the piece
    // texture, which IS rewritten every frame. Refreshing lane 6 as well
    // changes nothing, which is what says the substitution reaches every face
    // that reads it; tests/outline_sync.py sets the flag and compares. Kept
    // because the question comes back whenever a lane moves between the row and
    // the piece texture, and it costs one property read a frame while off.
    if (_DBG.freshKAvg && _h.residentStations.rows && mesh.pieces) {
        const rw = _h.residentStations.rows;
        const pcs = mesh.pieces;
        let moved = 0;
        for (let f = 0; f < _h.residentStations.count; f += 1) {
            const pid = _h.residentStations.facePiece[f];
            const k = pcs[pid * 8 + 3];
            const at = f * STATION_ROW + 6;
            if (rw[at] !== k) { rw[at] = k; moved += 1; }
        }
        if (moved) {
            _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.residentStations.buf);
            _h.gl.bufferData(_h.gl.ARRAY_BUFFER, rw, _h.gl.DYNAMIC_DRAW);
        }
    }
    // 🔴 AND THE MESH'S BOUNDS MOVE WITH IT. `resident` still holds frame 0's
    // centroids and depth range, and both are read every draw: shadeRange maps
    // depth to shading from the centroids, uZRange from zMin/zMax. Left behind,
    // the whole structure shades as though it were still where it started -
    // 5.4% of the pixels, at a worst channel of 224, from geometry that is
    // otherwise exactly right.
    //
    // The centroids are the four corners averaged, which is the same arithmetic
    // the shader does, on the CPU once a face. srKey is cleared because
    // shadeRange caches on the rotation and the face count, neither of which
    // changes when a trajectory steps.
    // 🔴 >=, NOT ===. This was an equality, so the whole centroid and radius
    // pass was skipped the moment the mesh held anything the table does not
    // describe - which is every structure with a side chain or a ligand
    // showing. The shade range and the depth range then stayed at the build
    // frame, which is the 5.4%-of-pixels fault this comment warns about,
    // reintroduced by the guard meant to protect it. Only the first
    // residentStations.count entries are written here; refreshSticksFrom fills
    // its own spans and reports its own radius, and the two are combined below.
    if (_h.resident && _h.resident.centroids
        && _h.resident.centroids.length >= _h.residentStations.count * 3) {
        // ...and the sticks' own radius, which is computed over geometry this
        // loop never sees. Taking only the ribbon's would shrink the depth
        // range whenever a side chain reaches further out than the backbone.
        const stickRad = (_h.lastStickRefresh && _h.lastStickRefresh.rad) || 0;
        const radius = Math.max(
            stationBoundsInto(mesh, _h.resident.centroids, _h.residentStations.count),
            stickRad);
        _h.resident.zMin = -radius;
        _h.resident.zMax = radius;
        _h.resident.rad = radius;
        invalidateShadeRange(true);
    }
    // ...and the outline moves with the surfaces, or the ribbon steps out of
    // its own edges. See refreshEdgesFromStations for what it can and cannot
    // redo.
    refreshEdgesFromStations(mesh);
    _stationCornersCount = 0;
    _stationCornersMesh = null;
    if (_h.residentStations.stations && _h.residentStations.stations.length === mesh.stations.length) {
        _h.residentStations.stations.set(mesh.stations);
    } else {
        _h.residentStations.stations = new Float32Array(mesh.stations);
    }
    if (_DBG.edgeTopology) _DBG.edgeTopologyResult = edgeTopology(mesh);
    _h.residentStations.stale = false;
    return true;
}

/**
 * THE RIBBON'S CENTROIDS AND RADIUS, FROM THE STATION TABLE.
 *
 * 🔴 AND IT IS SHARED WITH THE BUILD FOR A REASON THAT COST AN INVESTIGATION.
 * A build took this from the faces' own corners and a station update took it
 * from the table, and the two agree to about 2.5e-7 - the same 3.7e-06 A the
 * station rule reproduces a corner to. That difference is invisible until you
 * remember what it feeds: uZRange, which maps EVERY vertex's depth. Where two
 * surfaces are coincident - and the two sides of a zero-thickness Richardson
 * helix are exactly that - the depth test picks a different winner, and the
 * reader sees the other side of the slab: the same hue at a different
 * lightness, on a handful of antialiased pixels, on the frames that did not
 * rebuild. tests/outline_sync.py found 8 frames in 20 that way, with every
 * other byte on the card identical.
 *
 * So both paths ask this function, and the answer is the same number.
 */
function stationBoundsInto(mesh, cen, count) {
    {
        const st = mesh.stations;
        let rad = 0;
        const needCorners = count * 12;
        if (_stationCornersScratch.length < needCorners) {
            _stationCornersScratch = new Float32Array(Math.max(needCorners, _stationCornersScratch.length * 2));
        }
        const sc = _stationCornersScratch;
        _stationCornersCount = count;
        _stationCornersMesh = mesh;
        for (let f = 0; f < count; f += 1) {
            const k = mesh.faceStation[f];
            const surf = mesh.faceSurf[f];
            const o0 = k * 16;
            const cb = f * 12;
            const ci = f * 3;
            if (surf === 6) {
                const c0x = st[o0]; const c0y = st[o0 + 1]; const c0z = st[o0 + 2];
                const c1x = st[o0 + 4]; const c1y = st[o0 + 5]; const c1z = st[o0 + 6];
                const c2x = st[o0 + 8]; const c2y = st[o0 + 9]; const c2z = st[o0 + 10];
                const c3x = st[o0 + 12]; const c3y = st[o0 + 13]; const c3z = st[o0 + 14];
                sc[cb] = c0x; sc[cb + 1] = c0y; sc[cb + 2] = c0z;
                sc[cb + 3] = c1x; sc[cb + 4] = c1y; sc[cb + 5] = c1z;
                sc[cb + 6] = c2x; sc[cb + 7] = c2y; sc[cb + 8] = c2z;
                sc[cb + 9] = c3x; sc[cb + 10] = c3y; sc[cb + 11] = c3z;
                cen[ci] = (c0x + c1x + c2x + c3x) * 0.25;
                cen[ci + 1] = (c0y + c1y + c2y + c3y) * 0.25;
                cen[ci + 2] = (c0z + c1z + c2z + c3z) * 0.25;
                const d0 = c0x * c0x + c0y * c0y + c0z * c0z;
                const d1 = c1x * c1x + c1y * c1y + c1z * c1z;
                const d2 = c2x * c2x + c2y * c2y + c2z * c2z;
                const d3 = c3x * c3x + c3y * c3y + c3z * c3z;
                if (d0 > rad) rad = d0;
                if (d1 > rad) rad = d1;
                if (d2 > rad) rad = d2;
                if (d3 > rad) rad = d3;
                continue;
            }
            const cap = surf === 4 || surf === 5;
            const o1 = cap ? o0 : (k + 1) * 16;
            let sA0; let sA1; let sB0; let sB1;
            if (cap)              { sA0 = 1; sA1 = 1; sB0 = -1; sB1 = -1; }
            else if (surf === 0)  { sA0 = 1; sA1 = 1; sB0 = -1; sB1 = 1; }
            else if (surf === 1)  { sA0 = 1; sA1 = -1; sB0 = -1; sB1 = -1; }
            else if (surf === 2)  { sA0 = 1; sA1 = 1; sB0 = 1; sB1 = -1; }
            else if (surf === 3)  { sA0 = -1; sA1 = 1; sB0 = -1; sB1 = -1; }
            else if (surf === 7)  { sA0 = 1; sA1 = 1; sB0 = -1; sB1 = 1; }
            else if (surf === 8)  { sA0 = -1; sA1 = 1; sB0 = -1; sB1 = -1; }
            else if (surf === 9)  { sA0 = -1; sA1 = -1; sB0 = 1; sB1 = -1; }
            else if (surf === 10) { sA0 = 1; sA1 = -1; sB0 = 1; sB1 = 1; }
            else                  { sA0 = 0; sA1 = 0; sB0 = 0; sB1 = 0; }
            // 🔴 THE RADIUS IS THE FARTHEST CORNER, NOT THE FARTHEST CENTROID
            // COMPONENT. buildMeshPart takes max sqrt(x^2+y^2+z^2) over the
            // corners; a max of |component| over the centroids is a different
            // and smaller number, and it feeds the focal length and the depth
            // range, so the whole frame shades and outlines to a slightly wrong
            // scale. Worth 0.06% of the pixels with outlines on.
            const hwA = st[o0 + 3]; const htA = st[o0 + 7];
            const hwB = st[o1 + 3]; const htB = st[o1 + 7];
            const hwAsA0 = hwA * sA0; const htAsA1 = htA * sA1;
            const hwAsB0 = hwA * sB0; const htAsB1 = htA * sB1;
            const hwBsB0 = hwB * sB0; const htBsB1 = htB * sB1;
            const hwBsA0 = hwB * sA0; const htBsA1 = htB * sA1;

            const mAx = st[o0]; const uAx = st[o0 + 4]; const wAx = st[o0 + 8];
            const mBx = st[o1]; const uBx = st[o1 + 4]; const wBx = st[o1 + 8];
            const c0x = mAx + wAx * hwAsA0 + uAx * htAsA1;
            const c1x = mAx + wAx * hwAsB0 + uAx * htAsB1;
            const c2x = mBx + wBx * hwBsB0 + uBx * htBsB1;
            const c3x = mBx + wBx * hwBsA0 + uBx * htBsA1;

            const mAy = st[o0 + 1]; const uAy = st[o0 + 5]; const wAy = st[o0 + 9];
            const mBy = st[o1 + 1]; const uBy = st[o1 + 5]; const wBy = st[o1 + 9];
            const c0y = mAy + wAy * hwAsA0 + uAy * htAsA1;
            const c1y = mAy + wAy * hwAsB0 + uAy * htAsB1;
            const c2y = mBy + wBy * hwBsB0 + uBy * htBsB1;
            const c3y = mBy + wBy * hwBsA0 + uBy * htBsA1;

            const mAz = st[o0 + 2]; const uAz = st[o0 + 6]; const wAz = st[o0 + 10];
            const mBz = st[o1 + 2]; const uBz = st[o1 + 6]; const wBz = st[o1 + 10];
            const c0z = mAz + wAz * hwAsA0 + uAz * htAsA1;
            const c1z = mAz + wAz * hwAsB0 + uAz * htAsB1;
            const c2z = mBz + wBz * hwBsB0 + uBz * htBsB1;
            const c3z = mBz + wBz * hwBsA0 + uBz * htBsA1;

            sc[cb] = c0x; sc[cb + 1] = c0y; sc[cb + 2] = c0z;
            if (cap) {
                const pmx = mAx + wAx * hwA - uAx * htA;
                const pmy = mAy + wAy * hwA - uAy * htA;
                const pmz = mAz + wAz * hwA - uAz * htA;
                const mpx = mAx - wAx * hwA + uAx * htA;
                const mpy = mAy - wAy * hwA + uAy * htA;
                const mpz = mAz - wAz * hwA + uAz * htA;
                if (surf === 4) {
                    sc[cb + 3] = pmx; sc[cb + 4] = pmy; sc[cb + 5] = pmz;
                    sc[cb + 9] = mpx; sc[cb + 10] = mpy; sc[cb + 11] = mpz;
                } else {
                    sc[cb + 3] = mpx; sc[cb + 4] = mpy; sc[cb + 5] = mpz;
                    sc[cb + 9] = pmx; sc[cb + 10] = pmy; sc[cb + 11] = pmz;
                }
                sc[cb + 6] = c1x; sc[cb + 7] = c1y; sc[cb + 8] = c1z;
            } else {
                sc[cb + 3] = c1x; sc[cb + 4] = c1y; sc[cb + 5] = c1z;
                sc[cb + 6] = c2x; sc[cb + 7] = c2y; sc[cb + 8] = c2z;
                sc[cb + 9] = c3x; sc[cb + 10] = c3y; sc[cb + 11] = c3z;
            }

            cen[ci] = (c0x + c1x + c2x + c3x) * 0.25;
            cen[ci + 1] = (c0y + c1y + c2y + c3y) * 0.25;
            cen[ci + 2] = (c0z + c1z + c2z + c3z) * 0.25;

            const d0 = c0x * c0x + c0y * c0y + c0z * c0z;
            const d1 = c1x * c1x + c1y * c1y + c1z * c1z;
            const d2 = c2x * c2x + c2y * c2y + c2z * c2z;
            const d3 = c3x * c3x + c3y * c3y + c3z * c3z;
            if (d0 > rad) rad = d0;
            if (d1 > rad) rad = d1;
            if (d2 > rad) rad = d2;
            if (d3 > rad) rad = d3;
        }
        return Math.sqrt(rad);
    }
}

/**
 * THE TWO MEASUREMENTS STAGE 2 OF THE EDGE PLAN RESTS ON.
 *
 * The plan replaces the edge table's key - a hash of a corner POSITION - with
 * `station * 4 + variant`, the corner's identity in the station table. Two
 * things have to be true for that to be the same key:
 *
 *   1. NO TWO DISTINCT CORNER IDENTITIES MAY SHARE A POSITION. Where they do,
 *      the position hash welds two faces the integer key would leave apart -
 *      so the integer key would need canonicalising, and that is machinery
 *      worth pricing before it is written. Piece boundaries are the suspect:
 *      a fold cut splits one run into two pieces whose facing stations sit at
 *      the same place.
 *   2. HOW MUCH OF THE ADJACENCY IS STRIP-INTERNAL - an edge shared by two
 *      faces of one piece a station apart, which the topology gives directly -
 *      against found by coincidence. That is what says whether stage 4 can
 *      drop the table or only shrink it.
 *
 * Both are read off the SHIPPED arrays: the station table for the corners, and
 * `edSrc` for the edges, which is the provenance the refresh already draws
 * from. Nothing here is a second implementation of anything - the corner rule
 * is `cornerOf`'s, copied deliberately so that a divergence between them shows
 * up as a coincidence count rather than hiding.
 */
function edgeTopology(mesh) {
    if (!mesh || !_h.residentEdges || !_h.residentStations) return null;
    const st = mesh.stations;
    const FS = mesh.faceStation; const FU = mesh.faceSurf;
    const FP = mesh.facePiece;
    const nF = mesh.faceCount;
    // the corner rule, station and variant - cornerOf's, with the position
    const cornerAt = (face, idx, out) => {
        const k = FS[face]; const surf = FU[face];
        if (surf === 6) {
            const o = k * 16 + idx * 4;
            out[0] = st[o]; out[1] = st[o + 1]; out[2] = st[o + 2];
            return k * 4 + idx;
        }
        const t = surf * 4 + idx;
        const sw = CORNER_SW[t]; const sg = CORNER_SG[t];
        const at = k + CORNER_DK[t];
        const o = at * 16;
        const hw = st[o + 3]; const ht = st[o + 7];
        out[0] = st[o] + st[o + 8] * hw * sw + st[o + 4] * ht * sg;
        out[1] = st[o + 1] + st[o + 9] * hw * sw + st[o + 5] * ht * sg;
        out[2] = st[o + 2] + st[o + 10] * hw * sw + st[o + 6] * ht * sg;
        // the identity: four variants a station, the two signs
        return at * 4 + (sw > 0 ? 0 : 2) + (sg > 0 ? 0 : 1);
    };
    // ...hashed exactly as hashAt does, so this asks the question the edge
    // table actually asks and not a tidier one.
    const p = [0, 0, 0];
    const classes = new Map();       // position hash -> first corner key seen
    const multi = new Map();         // ...and the classes that hold more
    let corners = 0;
    for (let f = 0; f < nF; f += 1) {
        for (let idx = 0; idx < 4; idx += 1) {
            const key = cornerAt(f, idx, p);
            const h = (Math.round(p[0] * 1000) * 73856093
                ^ Math.round(p[1] * 1000) * 19349663
                ^ Math.round(p[2] * 1000) * 83492791) >>> 0;
            corners += 1;
            const had = classes.get(h);
            if (had === undefined) { classes.set(h, key); continue; }
            if (had === key) continue;
            let sset = multi.get(h);
            if (!sset) { sset = new Set([had]); multi.set(h, sset); }
            sset.add(key);
        }
    }
    // ...and WHICH piece each station belongs to, so a coincidence can be told
    // apart from a fold-back inside one piece. A rib face at station k spans k
    // and k+1 and names its own piece, so the faces are the mapping.
    const stationPiece = new Map();
    for (let f = 0; f < nF; f += 1) {
        stationPiece.set(FS[f], FP[f]);
        if (FU[f] < 4) stationPiece.set(FS[f] + 1, FP[f]);
    }
    let crossStation = 0; let crossVariant = 0;
    let crossPiece = 0; let withinPiece = 0;
    for (const sset of multi.values()) {
        const stations = new Set();
        const pieces = new Set();
        for (const key of sset) {
            const k = (key / 4) | 0;
            stations.add(k); pieces.add(stationPiece.get(k));
        }
        if (stations.size > 1) {
            crossStation += 1;
            if (pieces.size > 1) crossPiece += 1; else withinPiece += 1;
        } else crossVariant += 1;
    }

    // ---- and what the edges are made of -------------------------------
    const { edSrc } = _h.residentEdges;
    const rows = _h.residentEdges.ed.length / ED_FLOATS;
    let internal = 0; let boundaryEdge = 0; let other = 0; let contacts = 0;
    for (let r = 0; r < rows; r += 1) {
        const oa = edSrc[r * 6];
        if (oa < 0) { contacts += 1; continue; }
        const fa = edSrc[r * 6 + 2];
        const fb = edSrc[r * 6 + 3];
        if (fa < 0 || fb < 0) { boundaryEdge += 1; continue; }
        // ...and an edge whose faces are past the table is a TAIL edge - a
        // side chain, a ligand, a lone atom. The table covers the ribbon part
        // only, and those faces have no station at all, so they are neither
        // internal nor a failure of the topology.
        if (fa >= nF || fb >= nF) { other += 1; continue; }
        const sameP = FP[fa] === FP[fb];
        const dk = Math.abs(FS[fa] - FS[fb]);
        const rib = FU[fa] < 4 && FU[fb] < 4;
        if (sameP && rib && dk <= 1) internal += 1; else other += 1;
    }
    return {
        faces: nF, corners, classes: classes.size,
        coincident: multi.size, crossStation, crossVariant,
        crossPiece, withinPiece, pieces: mesh.pieceCount,
        stations: mesh.stationCount,
        rows, internal, boundaryEdge, other, contacts,
    };
}

/**
 * THE STICKS, REBUILT AND WRITTEN BACK OVER THEIR OWN SPANS.
 *
 * A station table describes rib prims. Everything else is a stick - side
 * chains, ligands, contacts, lone atoms - and a stick has no station: it is two
 * endpoints and a radius, not a swept slab, so there is nothing for the station
 * shader to interpolate. Those rows used to be issued from the buffer exactly
 * as they were built, which drew them at the frame the mesh was built for:
 * 1.53% of the frame on 1TIM with 74 side chains showing, standing still while
 * the backbone moved.
 *
 * So they are rebuilt, and only they. makeResident keeps three parts - ribbon,
 * other sticks, side chains - and installParts now records where each landed.
 * This runs facesOf and buildMeshPart over the NON-RIB prims alone and writes
 * the two stick parts back over their spans, skipping everything a rebuild
 * would also redo: the ribbon's faces and mesh, the ribbon hash, the edge
 * adjacency and crease pass, and the reallocation of every buffer.
 *
 * 🔴 IT IS ALL-OR-NOTHING, AND IT VALIDATES BEFORE IT WRITES. A span is only
 * usable while the part's size is unchanged; a side chain appearing would move
 * every offset after it. Both parts are built and checked before either is
 * uploaded, so a refusal leaves the buffers exactly as they were and the caller
 * can fall back to a full rebuild with nothing half-written.
 *
 * 🔴 AND THE TABLE MUST COVER EXACTLY THE FIRST PART. The tail is assumed to be
 * the two stick parts and nothing else; if the station table covers fewer faces
 * than part 0 holds - a piece that yielded nothing, a prim with no frame - then
 * leftover ribbon faces are in the tail too, the spans no longer describe what
 * is there, and this declines rather than writing over the wrong rows.
 */
function refreshSticksFrom(prims, scale, prm) {
    _h.lastStickRefresh = { why: null, rows: 0, edges: 0 };
    if (!_h.gl || !_h.resident || !_h.residentPartSpans || _h.residentPartSpans.length < 3) {
        _h.lastStickRefresh.why = 'no part spans';
        return false;
    }
    // 🔴 THE TABLE COVERS THE RIBBON, AND THE SIDE CHAINS WITH IT WHENEVER
    // THEY ARE STATIONED - so what it must equal is the whole station-covered
    // PREFIX, which is one part or two depending on the layout above. Written
    // as part 0 alone, a structure showing side chains AND carrying a ligand
    // refused here on every frame: measured on an AlphaFold 3 fold, the table
    // covering 2,702 faces against a 930-face ribbon, 25 of 25 steps rebuilt -
    // and after twelve of them `stationTries` gave the object up altogether,
    // so the path switched itself off and the whole trajectory ran on rebuilds.
    const covered = _h.residentStationedSide
        ? _h.residentPartSpans[0].count + _h.residentPartSpans[1].count
        : _h.residentPartSpans[0].count;
    if (!_h.residentStations || _h.residentStations.count !== covered) {
        _h.lastStickRefresh.why = `stations cover ${_h.residentStations
            ? _h.residentStations.count : 0} faces and the stationed parts hold`
            + ` ${covered} - the tail is not just sticks`;
        return false;
    }
    const P0 = prm || _h.defaultParams();
    const rest = [];
    for (const q of prims) {
        if (q && !(q.kind === 'rib' && q.Lp) && !(q.kind === 'stickFace' && q.stA) && !(q.kind === 'joint' && q.pts)) rest.push(q);
    }
    // consume:false - the caller's prim list is still the station table's
    const built = facesOf(rest, P0, false);
    const groups = [[], [], []];
    for (const f of built.faces) groups[faceGroup(f)].push(f);
    // A face from a non-rib prim that still claims part 0 would belong to the
    // one part this cannot rewrite. faceGroup sends a lone atom's disc to part
    // 1, which is what used to land here, so this is now a guard against a new
    // prim kind rather than an expected outcome - and it still declines rather
    // than writing over the wrong rows.
    if (groups[0].length) {
        _h.lastStickRefresh.why = `${groups[0].length} non-stick faces came from`
            + ' prims the station table does not cover';
        return false;
    }
    // ...and the side chains are the station table's when they are stationed:
    // their prims carry stations, so the filter above already dropped them and
    // `groups[2]` is empty. Rebuilding that part would write zero rows over a
    // span that holds none and refuse on the length. What is left to rebuild
    // is the `other` group, and the span it landed in is the LAST one in that
    // layout rather than the middle one.
    if (_h.residentStationedSide && groups[2].length) {
        _h.lastStickRefresh.why = `${groups[2].length} side-chain faces came from`
            + ' prims the station table was supposed to cover';
        return false;
    }
    const made = [];
    const rebuild = _h.residentStationedSide ? [[1, 2]] : [[1, 1], [2, 2]];
    for (const [g, si] of rebuild) {
        const span = _h.residentPartSpans[si];
        const part = buildMeshPart(groups[g], scale, P0, g === 1 ? built.lines : null);
        const eLen = part.edges ? part.edges.length : 0;
        if (part.fill.length !== span.fillLen || eLen !== span.edgeLen
            || part.centroids.length !== span.cenLen) {
            _h.lastStickRefresh.why = `part ${si} rebuilt to ${part.fill.length / FILL_STRIDE}`
                + ` rows and ${eLen / ED_FLOATS} edges, against`
                + ` ${span.fillLen / FILL_STRIDE} and ${span.edgeLen / ED_FLOATS}`;
            return false;
        }
        made.push({ span, part });
    }
    // ...nothing above has written anything. From here it all lands.
    let rad = 0;
    _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.buf3);
    for (const { span, part } of made) {
        _h.gl.bufferSubData(_h.gl.ARRAY_BUFFER, span.fillAt * 4, part.fill);
        // the shade range is measured off these, so they move with the geometry
        if (_h.resident.centroids && _h.resident.centroids.length >= span.cenAt + span.cenLen) {
            _h.resident.centroids.set(part.centroids, span.cenAt);
            invalidateShadeRange(false);
        }
        if (part.rad > rad) rad = part.rad;
        _h.lastStickRefresh.rows += part.fill.length / FILL_STRIDE;
        // 🔴 THE OUTLINE GOES INTO THE KEPT ARRAY AS WELL AS THE BUFFER.
        // refreshEdgesFromStations rewrites the ribbon's edges in residentEdges.ed
        // and then uploads the WHOLE array - so a stick edge written only to the
        // card is overwritten by the stale copy a moment later, and the side
        // chains keep their old outline while their fills move.
        if (part.edges && part.edges.length) {
            if (_h.residentEdges && _h.residentEdges.ed
                && _h.residentEdges.ed.length >= span.edgeAt + span.edgeLen) {
                _h.residentEdges.ed.set(part.edges, span.edgeAt);
            }
            if (_h.bufInk) {
                _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.bufInk);
                _h.gl.bufferSubData(_h.gl.ARRAY_BUFFER, span.edgeAt * 4, part.edges);
                _h.gl.bindBuffer(_h.gl.ARRAY_BUFFER, _h.buf3);
            }
            _h.lastStickRefresh.edges += part.edges.length / ED_FLOATS;
        }
    }
    _h.residentHasContacts = made.some(({ part }) => part.hasContacts);
    _h.lastStickRefresh.rad = rad;
    return true;
}

/** Drop what the card holds for the station path. */
function clearResidentStations() {
    if (!_h.gl || !_h.residentStations) { _h.residentStations = null; return; }
    if (_h.residentStations.buf) dropGLBuf(_h.residentStations.buf);
    if (_h.residentStations.stationTex) dropGLTex(_h.residentStations.stationTex);
    if (_h.residentStations.pieceTex) dropGLTex(_h.residentStations.pieceTex);
    _h.residentStations = null;
}

/**
 * Turn the station path on or off for the next draw.
 *
 * 🔴 IT IS NOT A PICTURE SETTING AND MUST NOT BECOME ONE. Two paths drawing the
 * same frame is a state for developing and measuring in, not for shipping: the
 * moment a reader can reach it, "which one drew this" becomes a question every
 * bug report has to answer first.
 */
function setStationDraw(on) {
    _h.stationDraw = !!on;
    if (_h.stationDraw && _h.gl) {
        shadowUniforms(_h.gl);
        ensureStationProg();
    }
}

return {
    STICK_AXIS_OFF,
    activateStations,
    clearResidentStations,
    edgeTopology,
    installStations,
    makeResidentStations,
    refreshSticksFrom,
    setStationDraw,
    stationBoundsInto,
    stationMeshFrom,
    stationMeshNow,
    stationMeshOf,
    stationSplicePlan,
    stationsMatch,
    stationsSnapshot,
    stickFaceNormalInto,
    updateStations,
    get lastSplicePlan() { return lastSplicePlan; }, set lastSplicePlan(v) { lastSplicePlan = v; },
};
};
}());
