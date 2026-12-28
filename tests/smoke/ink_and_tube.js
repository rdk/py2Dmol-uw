'use strict';
const {
    cartoon, mkCtx, helix, coil, strand, mkRenderer, bbSegs, COL, test,
    viewportScale, framingHalfSpan,
} = require('./harness.js');

module.exports = function run() {
// ---- the ink pass's occluder grid -----------------------------------------
// The grid is a pure accelerator: it decides which occluders a visibility
// query bothers to test, never what the answer is. The test below says exactly
// that and nothing about how the grid is built, so it holds for any
// implementation of it.

// One render of a dense fixture at a given cell pitch. Ribbon (quad
// occluders), a ligand in front of it (capsules and stick faces), and a chain
// break. Kept well inside the canvas, because an off-canvas query point is
// genuinely pitch-dependent - the grid covers ceil(W / CELL) * CELL pixels, so
// the strip past the right edge belongs to the grid at one pitch and not at
// another.
function inkTraceAt(cell) {
    const coords = helix(24).concat(coil(10, 26));
    const nP = coords.length;
    const segs = bbSegs([[0, 23], [24, 33]]);
    // a four-atom ligand across the front of the helix, at +z (toward the
    // eye), so it really does occlude something
    const lig = [[-6, 2, 14], [-2, 3, 14], [2, 2, 14], [6, 3, 14]];
    for (const [x, y, z] of lig) coords.push({ x, y, z });
    for (let i = 0; i + 1 < lig.length; i++) {
        segs.push({ type: 'L', idx1: nP + i, idx2: nP + i + 1 });
    }
    const types = new Array(coords.length).fill('P');
    for (let i = nP; i < coords.length; i++) types[i] = 'L';
    const r = mkRenderer(coords, segs, {
        overlayState: { enabled: false },
        outlineMode: 'full',
        positionTypes: types,
        _inkCell: cell,
        _inkTrace: [],
        _phase: {},
    });
    cartoon.render(r, mkCtx().ctx, 400, 400, segs.map(() => COL));
    return r;
}

test('the ink pass decides the same lines at every cell pitch', () => {
    // 3 and 24 are the ends of the adaptive pitch's own clamp, and 7 is a
    // pitch that divides neither dimension - so occluders span different
    // numbers of cells in all three, and every one of them has to reach every
    // query that could see it. A cell list left unsorted fails here too: the
    // query walks far-to-near and stops at the first occluder that is not
    // nearer than its own point, which skips real occluders the moment the
    // order is wrong, and changing the pitch changes which occluders share a
    // cell.
    const runs = [3, 7, 24].map((c) => inkTraceAt(c));
    const ref = runs[0]._inkTrace;
    if (!ref.length) throw new Error('no ink segments - the fixture drew nothing');
    if (!ref.some((b) => b === 0) || !ref.some((b) => b === 1)) {
        throw new Error('every ink segment came out the same way, so the '
            + 'occlusion test never actually fired on this fixture');
    }
    for (let k = 1; k < runs.length; k++) {
        const t = runs[k]._inkTrace;
        if (t.length !== ref.length) {
            throw new Error('pitch changed the number of ink segments: '
                + ref.length + ' vs ' + t.length);
        }
        for (let i = 0; i < ref.length; i++) {
            if (ref[i] !== t[i]) {
                throw new Error('ink segment ' + i + ' is '
                    + (ref[i] ? 'drawn' : 'hidden') + ' at pitch '
                    + runs[0]._phase.inkCell + ' and '
                    + (t[i] ? 'drawn' : 'hidden') + ' at pitch '
                    + runs[k]._phase.inkCell + ' - the grid changed an answer '
                    + 'instead of just how fast it was reached');
            }
        }
    }
});

// 35. SMOOTH OFF MUST TURN OFF EVERY SURFACE, not most of them.
//
// The rib painter has two surface routines - paintFace for the broad faces
// and paintSide for the thickness bands - and only paintFace had a `cel`
// early-return. So with smooth off the faces went flat and the side bands
// kept their per-station linear gradients: one surface of every loop still
// airbrushed inside an otherwise banded drawing. Reported from the screen,
// which is the only place it showed.
//
// What made it survive: the constant `sideLumAt` sitting right beside the
// gradient code, with a comment saying the sides are solid in practice. That
// was true when it was written and false afterwards - both call sites pass a
// non-zero `outward`, which takes the per-station branch every time.
//
// The assertion is on GRADIENT COUNT, not on colours. A gradient object is
// the renderer saying "this surface varies continuously", which is exactly
// what smooth-off is a request not to do, and it cannot be satisfied by
// accident the way a colour count can (few distinct colours would also be
// the answer for a structure that happens to face the light evenly).
test('smooth off leaves no gradient on ANY surface, sides included', () => {
    const coords = coil(30, 0);
    const segs = bbSegs([[0, 29]]);
    const gradsWith = (smooth) => {
        const { ctx } = mkCtx();
        const r = mkRenderer(coords, segs, { cartoonSmooth: smooth });
        cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
        return ctx.seen.grads;
    };
    // Control FIRST: if smooth-on emits no gradients either, this fixture
    // never exercised the smooth path and a zero below would mean nothing.
    const on = gradsWith(true);
    if (on === 0) {
        throw new Error('smooth ON drew no gradients at all - the fixture '
            + 'does not reach the smooth path, so this test cannot detect '
            + 'anything being left switched on');
    }
    const off = gradsWith(false);
    if (off !== 0) {
        throw new Error(off + ' gradients survived with cartoonSmooth off ('
            + on + ' with it on) - some surface is still shaded continuously. '
            + 'Every paint routine in the rib/tube/stick branches needs its '
            + 'own `cel` branch; paintSide was the one that had none');
    }
});

// 36. THE DRAWN POSITIONS ARE RIGID UNDER A VIEW ROTATION.
//
// The WebGL2 path (cartoon/paintgl.js) captures the drawn positions ONCE,
// lifts them into model space, and re-projects them every frame - that is what
// keeps click-picking, the sequence hover and the selection halo on the ribbon
// when the model turns. The whole mechanism rests on one assumption about THIS
// renderer: that `_posProbe` moves with the view and does not depend on it.
// Sheet flattening is solved in rotated space, so that is a real question and
// not an obvious one.
//
// Asserted as an identity: rendering at R2 must give the same drawn positions
// as rotating the R1 answer by R2 * R1^T.
test('drawn positions turn with the view and do not depend on it', () => {
    const mul = (A, B) => A.map((row) => [0, 1, 2].map(
        (j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
    const T = (m) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => m[j][i]));
    const ap = (m, v) => ({
        x: m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
        y: m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
        z: m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z });
    const rotY = (a) => [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0],
        [-Math.sin(a), 0, Math.cos(a)]];
    const rotX = (a) => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)],
        [0, Math.sin(a), Math.cos(a)]];
    // a strand pair, so sheet FLATTENING is actually exercised - it is the one
    // stage that solves in rotated space and so the one that could break this
    const coords = [];
    for (let i = 0; i < 12; i++) coords.push({ x: i * 3.3, y: 0, z: 0 });
    for (let i = 0; i < 12; i++) coords.push({ x: (11 - i) * 3.3, y: 4.8, z: 0.9 });
    const segs = bbSegs([[0, 11], [12, 23]]);
    const sec = new Array(24).fill('E');
    const at = (R) => {
        const r = mkRenderer(coords, segs, {
            rotatedCoords: coords.map((v) => ap(R, v)),
            cartoonSheetFlat: 1.0,
            _posProbe: null,
        });
        r.objectsData.obj.sse = sec;
        const { ctx } = mkCtx();
        cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
        if (!r._posProbe) throw new Error('_posProbe was not filled by a render');
        return r._posProbe;
    };
    const R1 = rotY(0.3);
    const R2 = mul(rotX(0.9), rotY(2.1));
    const P1 = at(R1);
    const P2 = at(R2);
    // CONTROL FIRST: the two views must actually differ, or an identity that
    // holds trivially would pass and mean nothing.
    let spread = 0;
    for (let i = 0; i < P1.length; i++) {
        if (!P1[i] || !P2[i]) continue;
        spread = Math.max(spread, Math.abs(P1[i].x - P2[i].x));
    }
    if (spread < 1.0) {
        throw new Error('the two views are barely different (' + spread.toFixed(3)
            + ' A) - this fixture cannot detect a view-dependent position');
    }
    const M = mul(R2, T(R1));
    let worst = 0;
    let worstAt = -1;
    for (let i = 0; i < P1.length; i++) {
        if (!P1[i] || !P2[i]) continue;
        const want = ap(M, P1[i]);
        const d = Math.hypot(want.x - P2[i].x, want.y - P2[i].y, want.z - P2[i].z);
        if (d > worst) { worst = d; worstAt = i; }
    }
    if (worst > 1e-6) {
        throw new Error('drawn position ' + worstAt + ' moved ' + worst.toFixed(4)
            + ' A relative to the view - the GPU path re-projects these from a '
            + 'single capture, so anything view-dependent here puts the '
            + 'selection halo and the sequence highlight off the ribbon');
    }
});

// 37. A CONTACT'S POINTS CARRY ITS DEPTH BIAS, AND SAY SO.
//
// The bias is added to the projected z so the contact sorts on its near surface
// rather than its centre line. The 2D painter only SORTS on that channel, so
// moving it does not move the drawn line. A consumer that recovers POSITION
// from it - the WebGL2 path unprojects every prim back into model space - gets
// the contact planted half an Angstrom toward the eye, along whatever direction
// the capture was looking, and that offset then turns with the structure: the
// contact drifts off the two CAs it names as the view rotates.
//
// So the prim has to carry the bias, and the value has to be the one actually
// in the points. Asserted both ways round, because either alone passes while
// the drift is still there: a `zBias` field nobody sets reads 0 and matches
// nothing, and points with no bias match a zBias of 0 too.
test('a contact reports the depth bias that is in its own points', () => {
    const N = 14;
    const coords = strand(N);
    const segs = [];
    for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
    segs.push({ type: 'C', idx1: 2, idx2: 11, origIndex: 2,
        contactIdx1: 2, contactIdx2: 11, contactWeight: 1.0, len: 40 });
    const at = (thickness) => {
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false },
            residueNumbers: coords.map((_, i) => i + 1),
            cartoonThickness: thickness,
            viewerState: { extent: 30, zoom: 1, ortho: 1, focalLength: 1e6 },
            _primProbe: null, _posProbe: null,
        });
        const { ctx } = mkCtx();
        cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
        const L = (r._primProbe || []).filter((p) => p.kind === 'line');
        if (!L.length) throw new Error('no contact was drawn');
        // the contact runs between two residues of a flat strand, so the true
        // depth of every point on it is bracketed by theirs
        const pos = r._posProbe || coords;
        const zLo = Math.min(pos[2].z, pos[11].z);
        const zHi = Math.max(pos[2].z, pos[11].z);
        let worst = 0;
        for (const p of L) {
            for (const q of p.pts) {
                const trueZ = Math.min(zHi, Math.max(zLo, q[2] - (p.zBias || 0)));
                worst = Math.max(worst, Math.abs(q[2] - (p.zBias || 0) - trueZ));
            }
        }
        return { bias: L[0].zBias, offAxis: worst,
            rawOff: Math.abs(L[0].pts[0][2] - zLo) };
    };
    // 1. THE FIELD IS THERE AND IS NOT ZERO where the bias is not zero.
    const a = at(0);
    if (!(a.bias > 0.4)) {
        throw new Error('at thickness 0 the contact reports a bias of '
            + a.bias + ' - CONTACT_TUBE_R is 0.5 and nothing has eaten it, so'
            + ' a consumer unprojecting from z has nothing to take back off');
    }
    // 2. AND IT IS THE ONE IN THE POINTS. Removing it must land every point on
    //    the true depth of the strand it runs across.
    if (a.offAxis > 1e-6) {
        throw new Error('removing the reported bias leaves points '
            + a.offAxis.toFixed(3) + ' A off the strand they run between - the'
            + ' field and the points disagree about how much was added');
    }
    // 3. CONTROL: the points really were biased, or 1 and 2 both pass on a
    //    contact that never needed the field at all.
    if (!(a.rawOff > 0.4)) {
        throw new Error('the raw points are only ' + a.rawOff.toFixed(3)
            + ' A off the strand - this fixture never applied a bias, so it'
            + ' cannot tell whether the field reports one correctly');
    }
    // 4. AND IT TRACKS THE THICKNESS, which is what feeds it.
    const b = at(0.7);
    if (!(b.bias < a.bias - 0.2) || b.offAxis > 1e-6) {
        throw new Error('at thickness 0.7 the bias is ' + b.bias + ' against '
            + a.bias + ' at 0 - it is meant to be CONTACT_TUBE_R minus half the'
            + ' thickness, and the points must still agree with it');
    }
});

test('legacy round-tube splits colour boundaries at residue midpoints', () => {
    const N = 6;
    const coords = strand(N);
    const segs = [];
    for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
    const BASE = { r: 80, g: 120, b: 220 };
    const HIT = { r: 230, g: 40, b: 40 };
    const cols = segs.map((_, i) => (i === 2 ? HIT : BASE));
    const r = mkRenderer(coords, segs, {
        overlayState: { enabled: false },
        residueNumbers: coords.map((_, i) => i + 1),
        _loopStyle: 'tube',
        viewerState: { extent: 30, zoom: 1, ortho: 1, focalLength: 1e6 },
        _primProbe: null,
    });
    const { ctx } = mkCtx();
    cartoon.render(r, ctx, 400, 400, cols);
    const tubes = (r._primProbe || []).filter((p) => p.kind === 'tube');
    const hitRun = tubes.find((p) => p.c && p.c.r === HIT.r && p.c.g === HIT.g && p.c.b === HIT.b);
    if (!hitRun) throw new Error('missing highlighted tube run');
    if (Math.abs(hitRun.gs0 - 1.5) > 1e-6) {
        throw new Error(`expected highlighted run to start at midpoint 1.5, got ${hitRun.gs0}`);
    }
    if (!Array.isArray(hitRun.joints) || hitRun.joints[0] !== 'M1' || hitRun.joints[1] !== 'M2') {
        throw new Error(`expected midpoint joints [M1, M2], got ${JSON.stringify(hitRun.joints)}`);
    }
    const prevRun = tubes.find((p) => p !== hitRun && p.joints && p.joints[1] === 'M1');
    const nextRun = tubes.find((p) => p !== hitRun && p.joints && p.joints[0] === 'M2');
    if (!prevRun || !nextRun) {
        throw new Error(`neighbouring runs must share midpoint joints M1/M2: ${JSON.stringify(tubes.map((p) => p.joints))}`);
    }
    if (prevRun.c.r !== BASE.r || nextRun.c.r !== BASE.r) {
        throw new Error('neighbouring runs must carry the base colour');
    }
});

};
