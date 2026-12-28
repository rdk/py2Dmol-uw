'use strict';
const {
    cartoon, mkCtx, helix, coil, strand, mkRenderer, bbSegs, COL, test,
    viewportScale, framingHalfSpan,
} = require('./harness.js');

module.exports = function run() {
// ---- SIDE CHAINS ------------------------------------------------------------
// By the time the cartoon sees them, side-chain atoms are ordinary 'L'
// positions with ordinary bonds - _materialiseSidechains (core/mol.js) put
// them there, against the FILE's backbone. What the cartoon owns is the one
// thing that cannot be done earlier: it moves the backbone after that point,
// so it has to move them with it. That is what these pin down.

// two extra 'L' positions hanging off residue `pos`, in that residue's frame
function withSidechain(coords, pos) {
    const n = coords.length;
    const fr = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    if (!cartoon.localFrame((i) => coords[i], n, pos, fr, null)) {
        throw new Error('no frame at ' + pos);
    }
    const o = coords[pos];
    const map = new Map();
    const out = coords.slice();
    // CB, then CG further out
    for (const c of [[0.6, 1.2, 0.5], [1.1, 2.3, 1.0]]) {
        map.set(out.length, { anchor: pos, cx: c[0], cy: c[1], cz: c[2], owner: pos });
        out.push({
            x: o.x + fr[0] * c[0] + fr[3] * c[1] + fr[6] * c[2],
            y: o.y + fr[1] * c[0] + fr[4] * c[1] + fr[7] * c[2],
            z: o.z + fr[2] * c[0] + fr[5] * c[1] + fr[8] * c[2],
        });
    }
    return { coords: out, map };
}


test('a coloured residue paints the ribbon around it, not after it', () => {
    // colors[segIdx] is getAtomColor(idx1) - a segment takes its FIRST
    // residue's colour - so colouring residue 10 used to paint 10 to 11 and
    // leave 9 to 10 alone: a band the right width but half a residue late,
    // sitting between residues instead of around the one that was picked.
    // The interval is cut at its midpoint now, so each half takes its own
    // end's colour.
    const N = 20; const TARGET = 10;
    const RED = { r: 255, g: 0, b: 0 };
    const coords = strand(N);
    const segs = [];
    for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
    const r = mkRenderer(coords, segs, {
        overlayState: { enabled: false },
        _forceSec: 'E'.repeat(N),
        cartoonSheetFlat: 0,
        // hasColorOverrides reads this, and without it the split never runs
        objectsData: { obj: { maxExtent: 30,
            color: { type: 'advanced', value: { position: { [TARGET]: '#ff0000' } } } } },
        currentObjectName: 'obj',
        getColorOverride: (k) => (k === TARGET ? RED : null),
        getAtomColor: (k) => (k === TARGET ? RED : COL),
        _primProbe: null,
    });
    const { ctx } = mkCtx();
    // colors[] as viewer-mol builds it: the segment takes idx1's colour
    cartoon.render(r, ctx, 400, 400, segs.map((g) => (g.origIndex === TARGET ? RED : COL)));
    const prims = r._primProbe || [];
    let lo = Infinity; let hi = -Infinity;
    for (const p of prims) {
        if (p.kind !== 'rib' || !p.c || p.gs0 === undefined) continue;
        if (p.c.r !== 255 || p.c.g !== 0) continue;
        const len = (p.Lp ? p.Lp.length : 1) - 1;
        lo = Math.min(lo, p.gs0);
        hi = Math.max(hi, p.gs0 + (p.gsStep || 0) * len);
    }
    if (!isFinite(lo)) throw new Error('the coloured residue painted nothing');
    const width = hi - lo;
    const centre = (lo + hi) / 2;
    if (Math.abs(width - 1) > 0.2) {
        throw new Error('coloured band is ' + width.toFixed(2)
            + ' residues wide, expected 1');
    }
    // the whole point: centred ON the residue. Stations are integers, so an
    // odd subdivision count has none exactly at the midpoint and the boundary
    // lands on the nearest - within half a station. Half a RESIDUE out is the
    // old behaviour and is what this rejects.
    if (Math.abs(centre - TARGET) > 0.25) {
        throw new Error('coloured band is centred at ' + centre.toFixed(2)
            + ', residue ' + TARGET + ' was the one picked');
    }
});







// HOW WIDE IS THE CONTACT ON SCREEN, in projected pixels, measured across its
// own direction. A contact used to be a flat stroke with a `w` to read off;
// it is a box now, so the width is asked of the drawing instead of the record
// - which is the more honest question anyway, and survives the next change of
// shape.
// The contact's own prims, and the centroid of each - enough to ask where its
// ends are and how its depth keys are spread, without knowing whether it was
// drawn as a stroke or as a box.
function contactParts(prims, col) {
    // col null = take every stick face, which is what the contact fixtures
    // want: they have no ligand or side chain, so the only box in the picture
    // IS the contact.
    const same = (c) => (!col) || (c && c.r === col.r && c.g === col.g && c.b === col.b);
    const out = [];
    for (const p of prims) {
        let pts = null;
        if (p.kind === 'stickFace' && p.q && same(p.c)) pts = p.q;
        else if (p.kind === 'line' && p.pts && same(p.c)) pts = p.pts;
        if (!pts || !pts.length) continue;
        let cx = 0; let cy = 0;
        for (const q of pts) { cx += q[0]; cy += q[1]; }
        out.push({ z: p.z, c: [cx / pts.length, cy / pts.length], pts,
            joints: p.joints });
    }
    return out;
}

function contactWidthPx(prims, contactCol) {
    const same = (c) => c && contactCol && c.r === contactCol.r
        && c.g === contactCol.g && c.b === contactCol.b;
    const pts = [];
    for (const p of prims) {
        if (p.kind === 'stickFace' && p.q && same(p.c)) {
            for (const q of p.q) pts.push([q[0], q[1]]);
        } else if (p.kind === 'line' && p.pts && same(p.c)) {
            // the flat stroke: its own recorded width IS the answer
            return p.w;
        }
    }
    if (pts.length < 4) return 0;
    // the long axis of the point cloud is the contact; measure across it
    let cx = 0; let cy = 0;
    for (const q of pts) { cx += q[0]; cy += q[1]; }
    cx /= pts.length; cy /= pts.length;
    let sxx = 0; let sxy = 0; let syy = 0;
    for (const q of pts) {
        const dx = q[0] - cx; const dy = q[1] - cy;
        sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const nx = -Math.sin(th); const ny = Math.cos(th);   // across the long axis
    let lo = Infinity; let hi = -Infinity;
    for (const q of pts) {
        const d = (q[0] - cx) * nx + (q[1] - cy) * ny;
        if (d < lo) lo = d;
        if (d > hi) hi = d;
    }
    return hi - lo;
}

test('the Line Width control does not reach contacts', () => {
    // It sets how heavy the BACKBONE is drawn. A contact is an annotation over
    // the structure rather than part of it, and one that grew and shrank with
    // the backbone stopped reading as a separate mark - the same reason a
    // ligand keeps its own width. What DOES size it is its own stored weight.
    const N = 12;
    const coords = strand(N);
    const segs = [];
    for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
    const contact = { type: 'C', idx1: 1, idx2: 9, origIndex: 1,
        contactIdx1: 1, contactIdx2: 9, contactWeight: 1.0, len: 26 };
    segs.push(contact);
    const widthOf = (lineWidth, weight) => {
        contact.contactWeight = weight;
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false },
            lineWidth,
            residueNumbers: coords.map((_, i) => i + 1),
            _primProbe: null,
        });
        const { ctx } = mkCtx();
        cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
        const w = contactWidthPx(r._primProbe || [], COL);
        if (!w) throw new Error('no contact was drawn');
        return w;
    };
    // ...AND IT IS IN ANGSTROM, so it grows and shrinks with the structure. The
    // widths here are all `something * scale`, scale being pixels per Angstrom;
    // substituting a bare constant for baseLineWidthPixels drops that
    // conversion, and the contact comes out a couple of RAW pixels wide at any
    // zoom - which is what "too thin even at maximum" looked like.
    const atZoom = (zoom) => {
        contact.contactWeight = 1.0;
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false },
            residueNumbers: coords.map((_, i) => i + 1),
            _primProbe: null,
        });
        r.viewerState.zoom = zoom;
        const { ctx } = mkCtx();
        cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
        const w2 = contactWidthPx(r._primProbe || [], COL);
        if (!w2) throw new Error('no contact at zoom ' + zoom);
        return w2;
    };
    const z1 = atZoom(1); const z2 = atZoom(2);
    if (!(z2 > z1 * 1.8)) {
        throw new Error('the contact is ' + z1.toFixed(1) + ' px at zoom 1 and '
            + z2.toFixed(1) + ' at zoom 2 - its width is not in Angstrom, so it'
            + ' stays a few raw pixels however far you zoom in');
    }

    const thin = widthOf(2.0, 1.0);
    const fat = widthOf(6.0, 1.0);
    if (Math.abs(thin - fat) > 1e-6) {
        throw new Error('the contact went from ' + thin.toFixed(2) + ' to '
            + fat.toFixed(2) + ' with the Line Width control - it should keep'
            + ' its own width');
    }
    // its own weight DOES size it, or there would be no per-contact control
    const heavy = widthOf(2.0, 2.0);
    if (!(heavy > thin * 1.5)) {
        throw new Error('doubling the contact\'s own weight took it from '
            + thin.toFixed(2) + ' to ' + heavy.toFixed(2));
    }
});

test('a contact is cut into pieces so it sorts along its length', () => {
    // A contact joins two residues anywhere in the structure, so as ONE prim it
    // carries a single depth key across the whole span and sorts as though it
    // were all at its midpoint - passing in front of what it should go behind
    // and behind what it should cross in front of. Same reason a base plate is
    // cut: "as one quad a rung carries a single sort key across ~7 A".
    //
    // The fixture runs the contact THROUGH the backbone in depth, one end well
    // in front and the other well behind, which is the case a single key cannot
    // represent at all.
    const N = 20;
    const coords = strand(N);
    coords[2] = { x: coords[2].x, y: coords[2].y, z: 14 };
    coords[17] = { x: coords[17].x, y: coords[17].y, z: -14 };
    const segs = [];
    for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
    segs.push({ type: 'C', idx1: 2, idx2: 17, origIndex: 2,
        contactIdx1: 2, contactIdx2: 17, contactWeight: 1.0,
        contactColor: { r: 255, g: 255, b: 0 }, len: 50 });
    const r = mkRenderer(coords, segs, {
        overlayState: { enabled: false },
        residueNumbers: coords.map((_, i) => i + 1),
        _primProbe: null, _posProbe: null,
    });
    const { ctx, bad } = mkCtx();
    // this also covers the ink pass over a contact at all - no fixture here had
    // one before, and the first version of the cut crashed it
    cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
    if (bad.length) throw new Error('bad styles: ' + bad[0]);
    // ...and the same fixture as a flat stroke, for the parts of this that are
    // the stroke's own: the depth bias, and the cap slots.
    const rFlat = mkRenderer(coords, segs, {
        overlayState: { enabled: false },
        residueNumbers: coords.map((_, i) => i + 1),
        cartoonContactBoxes: false,
        _primProbe: null, _posProbe: null,
    });
    const { ctx: ctxF } = mkCtx();
    cartoon.render(rFlat, ctxF, 400, 400, segs.map(() => COL));
    // WHATEVER SHAPE IT IS DRAWN AS. A contact is a box now, so this asks the
    // question of the drawing rather than of one prim kind: does the contact
    // occupy more than one depth key, and do those keys span its real depth?
    const flats = contactParts(r._primProbe || [], null);
    if (flats.length < 2) {
        throw new Error('the contact was drawn as ' + flats.length + ' prim(s) -'
            + ' one key for its whole span, so it sorts as if it were all at its'
            + ' midpoint');
    }
    // the pieces must sort where they really are: their keys have to span the
    // contact's actual depth range, not sit together at the middle
    const zs = flats.map((p) => p.z);
    const span = zs.length ? Math.max(...zs) - Math.min(...zs) : 0;
    if (span < 20) {
        throw new Error('the pieces span only ' + span.toFixed(1) + ' in depth,'
            + ' but the contact runs from +14 to -14 - they are not sorting'
            + ' along its length');
    }
    // A contact is drawn as a line but stands for something with thickness, so
    // its NEAR SURFACE sorts rather than its centre line. Joining two parts at
    // the same depth - two strands of a flat sheet above all - the centre lines
    // coincide and the order would be a coin toss.
    //
    // MEASURED AGAINST THE RESIDUE'S OWN DRAWN DEPTH, not against the piece's
    // own points. The bias lives IN the depth channel of those points, because
    // that channel is what the painter sorts on AND what the ink pass registers
    // as an occluder - biasing only the sort key left the two modelling
    // different solids. So differencing the key against its own pts now reads
    // zero by construction and would test nothing.
    // MEASURED ON A LIGAND-TO-LIGAND CONTACT. A contact between two RESIDUES is
    // also anchored onto their ribbon surfaces, and that displacement has a
    // depth component of its own which would be counted as bias. A ligand has
    // no ribbon, so its end stays exactly on its position and the only
    // difference left is the bias itself.
    const biasAt = (th) => {
        const cs = strand(6);
        cs.push({ x: 0, y: 8, z: 4 });          // two loose atoms, well apart
        cs.push({ x: 12, y: 8, z: -4 });
        const ty = new Array(6).fill('P'); ty.push('L'); ty.push('L');
        const sg = [];
        for (let i = 0; i + 1 < 6; i++) sg.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
        sg.push({ type: 'C', idx1: 6, idx2: 7, origIndex: 6,
            contactIdx1: 6, contactIdx2: 7, contactWeight: 1.0, len: 50 });
        const rr = mkRenderer(cs, sg, {
            overlayState: { enabled: false }, positionTypes: ty,
            residueNumbers: cs.map((_, i) => i + 1),
            cartoonThickness: th, _primProbe: null, _posProbe: null,
            // THE BIAS BELONGS TO THE FLAT STROKE. It exists because a stroke
            // "stands for something with thickness" and so has no near surface
            // of its own to sort on. A box has one, and biasing that as well
            // would push it in front of things it genuinely sits behind - so
            // the renderer drops the bias for boxes, and this asks the question
            // where the answer still means something.
            cartoonContactBoxes: false,
        });
        const mm = mkCtx();
        cartoon.render(rr, mm.ctx, 400, 400, sg.map(() => COL));
        const ff = (rr._primProbe || []).filter((q) => q.kind === 'line' && q.flat);
        if (!ff.length) throw new Error('no ligand-ligand contact at ' + th);
        const hd = ff.find((q) => q.joints && q.joints[0]) || ff[0];
        return hd.pts[0][2] - (rr._posProbe[6] || cs[6]).z;
    };
    const b0 = biasAt(0.9);
    if (!(b0 > 0)) {
        throw new Error('the contact is keyed at its centre line (' + b0.toFixed(3)
            + ' from the residue it starts at) - joining two parts at the same'
            + ' depth it is then a coin toss whether it is drawn over them');
    }
    // ...by the SAME amount all along it, or the pieces reorder against each
    // other. Compared piece to piece against their own interpolated depth.
    // AGAINST ALL of the piece's own points, not its first two. A flat stroke
    // piece has exactly two, so the old form was the mean; a box face has four
    // corners and averaging half of them is not its depth.
    const step = flats.map((p) => {
        let zt = 0;
        for (const q of p.pts) zt += q[2];
        return p.z - zt / p.pts.length;
    });
    for (const q of step) {
        if (Math.abs(q) > 1e-6) {
            throw new Error('a piece is keyed ' + q.toFixed(3) + ' off its own'
                + ' geometry - the bias belongs in the shared depth channel, not'
                + ' on individual keys, or the ink pass sees a different solid');
        }
    }
    // ...AND THE RIBBON WINS WHEN IT IS THICKER. A slab has a near surface too;
    // once it stands proud of the contact's, it genuinely is in front and
    // should cover it, which is what a thickness control is for.
    const thin = biasAt(0.4); const fat = biasAt(2.0);
    if (!(thin > 0)) throw new Error('a thin ribbon does not let the contact through');
    // exactly zero, not merely non-positive: a NEGATIVE bias would push the
    // contact behind where it actually is, which is worse than not biasing it
    if (Math.abs(fat) > 1e-9) {
        throw new Error('a ribbon thicker than the contact tube gives a bias of '
            + fat.toFixed(3) + ' - it should be exactly 0 there: positive lets'
            + ' the contact sort in front of a surface that is genuinely nearer,'
            + ' negative pushes it behind where it actually is');
    }
    if (!(thin > fat)) throw new Error('thickness does not reduce the bias');
    // ONLY THE TWO REAL ENDS CAP. A cap fills the gap an angled joint leaves,
    // and a contact is a straight line - a cap at an internal cut is a dark
    // tick across it. The slots are POSITIONAL, [0] the start point and [1] the
    // end, so a piece that caps one end has to say which; getting that wrong
    // capped the last piece at its start, which is an internal cut.
    // THE CAP SLOTS ARE THE FLAT STROKE'S. They tell the ink pass which end of
    // a piece is a real end of the run and which is an internal cut, so it caps
    // one and not the other. A box has no such thing: its ink is the silhouette
    // of the solid, and an internal cut contributes no boundary edge because
    // the two pieces share that face. Asked of the stroke, where it exists.
    const strokePieces = contactParts(rFlat._primProbe || [], null)
        .filter((p) => p.joints);
    if (!strokePieces.length) throw new Error('the flat stroke drew no pieces');
    let capKeys = 0;
    for (const p of strokePieces) {
        if (!p.joints || p.joints.length !== 2) {
            throw new Error('a contact piece carries ' + (p.joints || []).length
                + ' joint slots - the ink pass reads both by position');
        }
        for (const k of p.joints) if (k) capKeys++;
    }
    if (capKeys !== 2) {
        throw new Error(capKeys + ' of the contact\'s ends ask for a cap -'
            + ' exactly the two real ends should, and the internal cuts none');
    }
    const withStart = strokePieces.filter((p) => p.joints[0]);
    const withEnd = strokePieces.filter((p) => p.joints[1]);
    if (withStart.length !== 1 || withEnd.length !== 1) {
        throw new Error('the cap is on ' + withStart.length + ' start(s) and '
            + withEnd.length + ' end(s) - it belongs on one of each');
    }
    // NOT ASSERTED: that no stray cap is drawn. `joints` slots are left EMPTY
    // at internal cuts and the registration loop skips them, because an empty
    // slot must not become a Map key - `undefined` and `null` are perfectly
    // good ones, so every prim's empty slots would collide on a single key and
    // whichever landed lowest would draw a cap. That guard is right, but at
    // most one stray cap could result and no fixture here reproduces it, so
    // nothing below would fail if it were removed. Said rather than dressed up
    // as coverage.
});

test('a side chain\'s end square lies flat on the backbone', () => {
    // A stick's end section is perpendicular to the STICK, which where it meets
    // the ribbon is the wrong plane: unless the side chain leaves exactly along
    // the face normal, that cap cuts down through the surface on one side and
    // lifts off it on the other. No amount of placing or rolling the box makes
    // that edge sit flat - what lies flat is a section in the RIBBON's plane,
    // so the corners are slid along the bond until they reach it.
    //
    // TWO PASSES. The first exists only to read the ribbon's frame, because a
    // side chain aimed at a guessed normal is the whole trap here: aimed wrong
    // it leaves nearly ALONG the surface, the cut declines as unsolvable (the
    // corners would travel arbitrarily far), and the test passes having
    // measured nothing. Real side chains leave at |axis.normal| ~ 0.6; only
    // about a tenth fall below the 0.35 floor.
    const N = 14; const OWNER = 6;
    const base = strand(N);
    const build = (extra) => {
        const coords = base.concat(extra);
        const n = coords.length;
        const segs = [];
        for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
        const types = new Array(n).fill('P');
        const map = new Map();
        // one segment per atom handed in: ONE makes a lone bond, two or more
        // make a run, and a run shares one section across the whole path
        for (let k = 0; k < extra.length; k++) {
            segs.push({ type: 'L', idx1: k === 0 ? OWNER : N + k - 1,
                idx2: N + k, origIndex: k === 0 ? OWNER : N + k - 1 });
            types[N + k] = 'L';
            map.set(N + k, { owner: OWNER });
        }
        return mkRenderer(coords, segs, {
            overlayState: { enabled: false },
            positionTypes: types,
            _forceSec: 'E'.repeat(N) + 'C'.repeat(extra.length),
            cartoonThickness: 0.9,
            sidechainMap: extra.length ? map : null,
            _sideProbe: null, _posProbe: null, _stickProbe: [],
        });
    };
    const draw = (r) => {
        const { ctx, bad } = mkCtx();
        cartoon.render(r, ctx, 400, 400, r.segmentIndices.map(() => COL));
        if (bad.length) throw new Error('bad styles: ' + bad[0]);
        return r;
    };
    const p1 = draw(build([]));
    const side = p1._sideProbe[OWNER]; const pos = p1._posProbe;
    if (!side || !pos) throw new Error('no frame recorded for the owning residue');
    const pA = pos[OWNER - 1]; const pB = pos[OWNER + 1];
    let t = [pB.x - pA.x, pB.y - pA.y, pB.z - pA.z];
    const tl = Math.hypot(t[0], t[1], t[2]);
    t = [t[0] / tl, t[1] / tl, t[2] / tl];
    let nr = [t[1] * side[2] - t[2] * side[1], t[2] * side[0] - t[0] * side[2],
        t[0] * side[1] - t[1] * side[0]];
    const nl = Math.hypot(nr[0], nr[1], nr[2]);
    nr = [nr[0] / nl, nr[1] / nl, nr[2] / nl];
    const o = pos[OWNER];
    const atom = (k) => ({
        x: o.x + nr[0] * 1.5 * k + t[0] * 1.2 * k,
        y: o.y + nr[1] * 1.5 * k + t[1] * 1.2 * k,
        z: o.z + nr[2] * 1.5 * k + t[2] * 1.2 * k,
    });
    // THE BOND KEEPS ITS OWN AXIS AND THE BACKBONE CUTS IT. The stick runs all
    // the way to the CA; the slab's surface takes a slice off the end. So the
    // cut has to do two things: land in the ribbon's plane, and land FURTHER
    // ALONG THE BOND as the ribbon thickens - a thicker ribbon swallows more of
    // it. Moving the end point out to the surface instead, as an earlier
    // version did, is a shift along the face normal - sideways to the bond - so
    // the stick leans off the axis it is supposed to represent.
    let lastAlong = -Infinity;
    for (const th of [0.3, 0.6, 0.9, 1.2]) {
        const r2 = build([atom(1), atom(2)]);
        r2.cartoonThickness = th;
        draw(r2);
        const bx = (r2._stickProbe || []).find((b) => b);
        if (!bx) throw new Error('no stick box was built at thickness ' + th);
        // in the ribbon's plane: the four corners must not spread along its normal
        const d = bx.W.slice(0, 4).map((c) => c[0] * nr[0] + c[1] * nr[1] + c[2] * nr[2]);
        const spread = Math.max(...d) - Math.min(...d);
        if (spread > 1e-6) {
            throw new Error('at thickness ' + th + ' the end square departs from'
                + ' the ribbon surface by ' + spread.toFixed(3) + ' A - it is cut'
                + ' perpendicular to the stick instead of into the ribbon plane,'
                + ' so one edge digs in and the opposite one lifts off');
        }
        // ...and further along the bond each time
        const ca = pos[OWNER]; const cb = atom(1);
        let ax = [cb.x - ca.x, cb.y - ca.y, cb.z - ca.z];
        const al = Math.hypot(ax[0], ax[1], ax[2]);
        ax = [ax[0] / al, ax[1] / al, ax[2] / al];
        const ctr = [0, 1, 2].map((k) => bx.W.slice(0, 4)
            .reduce((acc, c) => acc + c[k], 0) / 4);
        const along = (ctr[0] - ca.x) * ax[0] + (ctr[1] - ca.y) * ax[1]
            + (ctr[2] - ca.z) * ax[2];
        if (!(along > lastAlong)) {
            throw new Error('at thickness ' + th + ' the cut fell '
                + along.toFixed(3) + ' A along the bond, no further than the'
                + ' thinner ribbon before it - the backbone is not cutting the'
                + ' stick, the stick is being moved');
        }
        lastAlong = along;
    }
});

test('the end square is drawn, at every angle it leaves at', () => {
    // The cap is the square lying on the backbone, so drawing it is what closes
    // the box - drop it and you see in through the end. But that is only true
    // once it has been cut INTO the ribbon's plane. Where the bond runs too
    // nearly along the surface to solve, the cap reverts to perpendicular - a
    // lid at the wrong angle over the join - and is suppressed instead.
    //
    // Both cases are built from the same fixture, aimed differently: along the
    // ribbon's own face normal (solvable) and along its surface (not). The
    // first pass exists only to read that frame.
    const N = 14; const OWNER = 6;
    const base = strand(N);
    const build = (extra) => {
        const coords = base.concat(extra);
        const n = coords.length;
        const segs = [];
        for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
        const types = new Array(n).fill('P');
        const map = new Map();
        if (extra.length) {
            segs.push({ type: 'L', idx1: OWNER, idx2: N, origIndex: OWNER });
            segs.push({ type: 'L', idx1: N, idx2: N + 1, origIndex: N });
            types[N] = 'L'; types[N + 1] = 'L';
            map.set(N, { owner: OWNER }); map.set(N + 1, { owner: OWNER });
        }
        return mkRenderer(coords, segs, {
            overlayState: { enabled: false },
            positionTypes: types,
            _forceSec: 'E'.repeat(N) + (extra.length ? 'CC' : ''),
            cartoonThickness: 0.9,
            sidechainMap: extra.length ? map : null,
            _sideProbe: null, _posProbe: null, _primProbe: null,
        });
    };
    const draw = (r) => {
        const { ctx, bad } = mkCtx();
        cartoon.render(r, ctx, 400, 400, r.segmentIndices.map(() => COL));
        if (bad.length) throw new Error('bad styles: ' + bad[0]);
        return r;
    };
    const p1 = draw(build([]));
    const side = p1._sideProbe[OWNER]; const pos = p1._posProbe;
    const pA = pos[OWNER - 1]; const pB = pos[OWNER + 1];
    let t = [pB.x - pA.x, pB.y - pA.y, pB.z - pA.z];
    const tl = Math.hypot(t[0], t[1], t[2]);
    t = [t[0] / tl, t[1] / tl, t[2] / tl];
    let nr = [t[1] * side[2] - t[2] * side[1], t[2] * side[0] - t[0] * side[2],
        t[0] * side[1] - t[1] * side[0]];
    const nl = Math.hypot(nr[0], nr[1], nr[2]);
    nr = [nr[0] / nl, nr[1] / nl, nr[2] / nl];
    const o = pos[OWNER];
    // `k` weights the face normal against the surface direction: 1.5 leaves
    // steeply (as a real side chain does), 0.05 almost flat.
    const caps = (steep) => {
        const atom = (m) => ({
            x: o.x + nr[0] * steep * m + t[0] * 1.2 * m,
            y: o.y + nr[1] * steep * m + t[1] * 1.2 * m,
            z: o.z + nr[2] * steep * m + t[2] * 1.2 * m,
        });
        const r = draw(build([atom(1), atom(2)]));
        const faces = (r._primProbe || []).filter((p) => p.kind === 'stickFace');
        if (!faces.length) throw new Error('no side-chain sticks were drawn');
        // the cap at the ribbon end: the face whose corners are all nearest the
        // backbone along the normal
        let capDrawn = null; let best = Infinity;
        for (const p of faces) {
            let d = 0;
            for (const q of p.q) d += q[0] * nr[0] + q[1] * nr[1] + q[2] * nr[2];
            d /= p.q.length;
            const off = d - (o.x * nr[0] + o.y * nr[1] + o.z * nr[2]);
            if (off < best) { best = off; capDrawn = p.draw; }
        }
        return capDrawn;
    };
    // BOTH ORIENTATIONS. A cap facing away from the viewer is backface-culled
    // whatever else is true, so testing one direction alone cannot tell culling
    // apart from suppression: what is asserted is that the cap is drawn from
    // the side it faces.
    //
    // At EVERY angle, steep or shallow. There is no longer a floor below which
    // the cut is skipped - a shallow side chain gets the same treatment as a
    // steep one, which is the point of removing it.
    for (const steep of [1.5, 0.35, 0.05]) {
        if (!(caps(steep) || caps(-steep))) {
            throw new Error('at ' + steep + ' the end square is drawn from'
                + ' neither side - the box is left open and you see in through'
                + ' the end');
        }
    }
    // AND IT MUST NOT RUN AWAY. With no angle floor left, a bond running very
    // nearly along the surface meets its plane only very far off, so the corner
    // slide is bounded. Unbounded, those corners go to infinity and take the
    // box, its silhouette and the depth sort with them - not a shallower joint
    // but a broken frame. 0.002 is far past anything real; the median side
    // chain leaves at 0.6.
    // Every angle a side chain could leave at, down to far past anything real:
    // the median is 0.6 and the shallowest tenth sit near 0.3.
    for (const SHALLOW of [0.3, 0.15, 0.05, 0.02, 0.002]) {
        const atom = (m) => ({
            x: o.x + nr[0] * SHALLOW * m + t[0] * 1.5 * m,
            y: o.y + nr[1] * SHALLOW * m + t[1] * 1.5 * m,
            z: o.z + nr[2] * SHALLOW * m + t[2] * 1.5 * m,
        });
        // WORLD space, from the stick probe. A prim's own corners are
        // PROJECTED - screen pixels - and comparing those to an Angstrom
        // position reads ~379 at every angle, normal ones included, which is
        // the canvas rather than the geometry. That mistake looked exactly like
        // a blow-up.
        const r = draw(build([atom(1), atom(2)]));
        let far = 0;
        for (const bx2 of (r._stickProbe || [])) {
            if (!bx2) continue;
            for (const c of bx2.W) {
                if (!isFinite(c[0]) || !isFinite(c[1]) || !isFinite(c[2])) {
                    throw new Error('a shallow side chain produced a non-finite'
                        + ' corner at ' + SHALLOW);
                }
                far = Math.max(far, Math.hypot(c[0] - o.x, c[1] - o.y, c[2] - o.z));
            }
        }
        // the side chain reaches ~3 A; anything far past that is the cut
        // stretching the section instead of ending it
        if (far > 8) {
            throw new Error('at ' + SHALLOW + ' a corner landed ' + far.toFixed(1)
                + ' A from the residue - the slide to the ribbon plane is'
                + ' running away');
        }
    }
});

// NO TEST FOR THE SECTION ROLL. There was one, and it stopped being able to
// fail: the roll hint (bd.rollN, taken as the section's thickness axis) is
// overridden by the SWEEP for any side chain of two bonds or more - "one
// section per station, shared by both bonds, frees the roll" - and for a lone
// bond it lands on the same answer as the fallback it replaces. Since the end
// square is now cut into the ribbon's plane, the joint is flush whatever the
// roll does, so the hint no longer carries the property it was added for. It is
// left in place because it costs nothing and may still help a lone bond, but
// nothing here verifies it, and a test that cannot fail is worse than none.

test('a side chain leaves through the ribbon face it is on', () => {
    // A side chain used to start at the CA, which is the CENTRE of the slab, so
    // the two solids interpenetrated and no paint order was right for both -
    // seen along a sheet the side chains printed over the backbone. It now
    // leaves from the ribbon's surface, the way a base plate does. Which of the
    // two faces is decided by where the side chain actually is: a fixed sign
    // would send half of them out through the back.
    const N = 14; const OWNER = 6;
    const run = (sign) => {
        const coords = strand(N);
        coords.push({ x: coords[OWNER].x, y: coords[OWNER].y, z: sign * 1.5 });
        coords.push({ x: coords[OWNER].x, y: coords[OWNER].y, z: sign * 3.0 });
        const n = coords.length;
        const segs = [];
        for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
        segs.push({ type: 'L', idx1: OWNER, idx2: N, origIndex: OWNER });
        segs.push({ type: 'L', idx1: N, idx2: N + 1, origIndex: N });
        const types = new Array(n).fill('P'); types[N] = 'L'; types[N + 1] = 'L';
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false },
            positionTypes: types,
            _forceSec: 'E'.repeat(N) + 'CC',
            // a REAL thickness: at 0 the ribbon is a plane, there is no surface
            // to start from, and this would pass without testing anything
            cartoonThickness: 0.9,
            sidechainMap: new Map([[N, { owner: OWNER }], [N + 1, { owner: OWNER }]]),
            _primProbe: null, _posProbe: null,
        });
        const { ctx, bad } = mkCtx();
        cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
        if (bad.length) throw new Error('bad styles: ' + bad[0]);
        const faces = (r._primProbe || []).filter((p) => p.kind === 'stickFace');
        if (!faces.length) throw new Error('no side-chain sticks were drawn');
        // HOW FAR THE STICK REACHES BACK PAST THE BACKBONE. Averaging over the
        // corners tells you nothing here - it is dominated by the atom
        // positions, which the fixture chose - so what is measured is the
        // extreme corner on the far side. A stick that starts at the ribbon's
        // SURFACE barely crosses the centre line; one that starts at the CA
        // reaches a whole half-width past it, which is the interpenetration
        // that had no correct paint order.
        const o = r._posProbe[OWNER];
        let lo2 = Infinity; let hi2 = -Infinity;
        for (const p of faces) {
            for (const q of p.q) {
                lo2 = Math.min(lo2, q[2] - o.z);
                hi2 = Math.max(hi2, q[2] - o.z);
            }
        }
        return { lo: lo2, hi: hi2 };
    };
    const up = run(1); const down = run(-1);
    // it must REACH its atoms, so the far extreme is well out
    if (!(up.hi > 1)) throw new Error('the +z side chain does not reach its atoms');
    if (!(down.lo < -1)) throw new Error('the -z side chain does not reach its atoms');
    // ...and stay on that side: a stick drawn from the +z face down to a -z
    // atom would span the whole slab
    if (!(up.lo > -1)) throw new Error('the +z side chain spans the backbone');
    if (!(down.hi < 1)) throw new Error('the -z side chain spans the backbone');
    // What is NOT asserted: how far back the box reaches. The stick starts on
    // the ribbon's surface and its box straddles that surface, deliberately -
    // overlapping the slab is what makes the joint look attached, and the
    // hidden-line pass removes whatever ends up inside. So the extreme corner
    // sits a hair either side of the centre line whether the offset is applied
    // or not (-0.064 against 0.000 on this fixture), and asserting on it would
    // be asserting on noise. The side the stick is on is the part that carries
    // meaning, and it is the part checked above.
});

test('side chains keep the original CA through sheet flattening', () => {
    // Flattening takes the pleat out of a strand so the ribbon reads cleanly.
    // The pleat is real chemistry - it decides which FACE of the sheet each
    // side chain points at, and consecutive residues alternate - so rebuilding
    // a side chain in the flattened frame turns it away from where the molecule
    // puts it. Measured on 1TIM that error runs to a median of 73 deg and a
    // maximum of 154: side chains on the wrong face of the sheet. The atoms
    // stay put instead, and the ribbon is the thing that has been idealised.
    const base = strand(14);
    const { coords, map } = withSidechain(base, 6);
    const segs = bbSegs([[0, 13]]);
    segs.push({ type: 'L', idx1: 6, idx2: 14 });
    segs.push({ type: 'L', idx1: 14, idx2: 15 });
    const types = new Array(coords.length).fill('P');
    types[14] = 'L'; types[15] = 'L';
    const r = mkRenderer(coords, segs, {
        overlayState: { enabled: false },
        positionTypes: types,
        sidechainMap: map,
        cartoonSheetFlat: 1.0,
        _forceSec: 'E'.repeat(14) + 'CC',
        _posProbe: null,
    });
    const { ctx, bad } = mkCtx();
    cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
    if (bad.length) throw new Error('bad styles: ' + bad[0]);
    const pos = r._posProbe;
    if (!pos) throw new Error('no posProbe');
    const moved = Math.hypot(pos[6].x - base[6].x, pos[6].y - base[6].y,
        pos[6].z - base[6].z);
    if (moved < 0.05) {
        throw new Error('flattening did not move the residue, so this proves'
            + ' nothing (moved ' + moved.toFixed(3) + ' A)');
    }
    // the side-chain atoms must be exactly where they were placed
    for (const idx of [14, 15]) {
        const d = Math.hypot(pos[idx].x - coords[idx].x,
            pos[idx].y - coords[idx].y, pos[idx].z - coords[idx].z);
        if (d > 1e-9) {
            throw new Error('side-chain atom ' + idx + ' was moved ' + d.toFixed(3)
                + ' A by flattening - its direction is measured geometry, not'
                + ' something the ribbon gets to idealise');
        }
    }
    // ...which necessarily means it no longer sits on the drawn ribbon, by
    // exactly the flattening distance. That offset is the deliberate cost.
    const offset = Math.hypot(pos[14].x - pos[6].x, pos[14].y - pos[6].y,
        pos[14].z - pos[6].z);
    const trueBond = Math.hypot(coords[14].x - base[6].x,
        coords[14].y - base[6].y, coords[14].z - base[6].z);
    if (Math.abs(offset - trueBond) > moved + 1e-6) {
        throw new Error('offset from the drawn CA is larger than the flattening'
            + ' distance can explain');
    }
});

test('side chains cost nothing when no residue asks for them', () => {
    // no sidechainMap: the pass must not run, and posArr must not be copied
    const coords = strand(14);
    const segs = bbSegs([[0, 13]]);
    const r = mkRenderer(coords, segs, {
        overlayState: { enabled: false },
        _forceSec: 'E'.repeat(14),
        _posProbe: null,
    });
    const { ctx, bad } = mkCtx();
    cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
    if (bad.length) throw new Error('bad styles: ' + bad[0]);
    if (!r._posProbe) throw new Error('no posProbe');
});

test('the cut uses the surface the side chain leaves through', () => {
    // A slab has two FACES at the half-thickness and two SIDES at the
    // half-width, and a side chain leaves through whichever one it points at.
    //
    // Cutting every stick against the FACE is very nearly right - side chains
    // do come out of the faces wherever the ribbon's roll means something - and
    // wrong where it does not. Measured over 21,274 CA-CB bonds: no helix
    // residue and 2 strand residues leave edge-on, against 9.5% of LOOP
    // residues, whose roll is a free choice made for smoothness. Edge-on the
    // corner slide (offset)/(d.n) runs away - 0.37/|d.n| Angstrom, which at the
    // observed minimum of 0.0004 is 1009 A. Those were the long lines across
    // the screen.
    //
    // THE ASSERTION IS THE OFFSET, not the cut plane's direction. A square cut
    // into the side plane and a square the code DECLINED to cut both end up
    // with their normal along the bond, so a direction test cannot tell the fix
    // from the bug - a first draft of this test passed under every mutation
    // below for exactly that reason. Where the square sits separates all three:
    // at the half-thickness (face), at the half-width (side), or on the CA
    // itself (declined, and drawn perpendicular).
    const N = 14; const OWNER = 6; const TH = 0.9;
    // Read the ribbon's own frame first: a side chain aimed at a guessed normal
    // is the trap this area keeps falling into, since aimed wrong it lands
    // edge-on by accident and the test measures something else entirely.
    const F = (() => {
        const coords = strand(N);
        const segs = [];
        for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false },
            _forceSec: 'E'.repeat(N), cartoonThickness: TH,
            _sideProbe: null, _posProbe: null,
        });
        cartoon.render(r, mkCtx().ctx, 400, 400, segs.map(() => COL));
        const sv = r._sideProbe[OWNER]; const pos = r._posProbe;
        if (!sv || !pos) throw new Error('no ribbon frame recorded');
        const pA = pos[OWNER - 1]; const pB = pos[OWNER + 1];
        let t = [pB.x - pA.x, pB.y - pA.y, pB.z - pA.z];
        const tl = Math.hypot(t[0], t[1], t[2]); t = t.map((q) => q / tl);
        let nr = [t[1] * sv[2] - t[2] * sv[1], t[2] * sv[0] - t[0] * sv[2],
            t[0] * sv[1] - t[1] * sv[0]];
        const nl = Math.hypot(nr[0], nr[1], nr[2]); nr = nr.map((q) => q / nl);
        const svl = Math.hypot(sv[0], sv[1], sv[2]);
        return { t, n: nr, s: sv.map((q) => q / svl), o: pos[OWNER] };
    })();

    const L = 1.53;                              // a real CA-CB bond
    // one side chain, leaving at `deg` from the face normal toward the side
    // vector, plus an optional lean ALONG the chain
    const run = (deg, alongT) => {
        const th = deg * Math.PI / 180;
        const c = Math.cos(th); const s = Math.sin(th); const g = alongT || 0;
        let dir = [0, 1, 2].map((k) => F.n[k] * c + F.s[k] * s + F.t[k] * g);
        const dl = Math.hypot(dir[0], dir[1], dir[2]); dir = dir.map((q) => q / dl);
        const coords = strand(N);
        coords.push({ x: F.o.x + dir[0] * L, y: F.o.y + dir[1] * L, z: F.o.z + dir[2] * L });
        const n = coords.length;
        const segs = [];
        for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
        segs.push({ type: 'L', idx1: OWNER, idx2: N, origIndex: OWNER });
        const types = new Array(n).fill('P'); types[N] = 'L';
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false }, positionTypes: types,
            _forceSec: 'E'.repeat(N) + 'C', cartoonThickness: TH,
            sidechainMap: new Map([[N, { owner: OWNER }]]),
            _stickProbe: [], _posProbe: null,
        });
        const { ctx, bad } = mkCtx();
        cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
        if (bad.length) throw new Error('bad styles: ' + bad[0]);
        const bx = (r._stickProbe || [])[0];
        if (!bx) throw new Error('no stick box was built at ' + deg + ' deg');
        const ca = r._posProbe[OWNER]; const tip = coords[N];
        const q = bx.W.slice(0, 4);          // the CA-end square
        // ...and does any corner run away from the bond it is cutting?
        let travel = 0;
        for (const w of bx.W) {
            travel = Math.max(travel, Math.min(
                Math.hypot(w[0] - ca.x, w[1] - ca.y, w[2] - ca.z),
                Math.hypot(w[0] - tip.x, w[1] - tip.y, w[2] - tip.z)));
        }
        // the square's own plane, to say which surface it lies in
        const e1 = [q[1][0] - q[0][0], q[1][1] - q[0][1], q[1][2] - q[0][2]];
        const e2 = [q[2][0] - q[0][0], q[2][1] - q[0][1], q[2][2] - q[0][2]];
        let nq = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0]];
        const nql = Math.hypot(nq[0], nq[1], nq[2]);
        nq = nql > 1e-9 ? nq.map((x) => x / nql) : [0, 0, 0];
        const onFace = Math.abs(nq[0] * F.n[0] + nq[1] * F.n[1] + nq[2] * F.n[2]);
        // HOW FAR OUT THE SQUARE'S PLANE SITS, perpendicular - which is the
        // surface's own half-extent and nothing else. Not the mean distance to
        // its corners: an oblique cut stretches the square along the bond, so
        // that number grows with the angle and says nothing about which surface
        // was used.
        const off = Math.abs((q[0][0] - ca.x) * nq[0] + (q[0][1] - ca.y) * nq[1]
            + (q[0][2] - ca.z) * nq[2]);
        return { off, travel, onFace };
    };

    // The half-thickness comes from the test's OWN input, not from the code
    // under test: cartoonThickness is a total, so the face sits at half of it.
    const halfT = TH / 2;
    const isFaceCut = (x) => Math.abs(x.off - halfT) < 0.05 && x.onFace > 0.9;

    // 1. STRAIGHT OUT THROUGH THE FACE. The common case, and the one that has
    //    to stay flush.
    const face = run(0, 0);
    if (!isFaceCut(face)) {
        throw new Error('a side chain leaving straight through the face was not'
            + ' cut into the face plane (square sits ' + face.off.toFixed(2)
            + ' A from the CA, normal . face = ' + face.onFace.toFixed(2)
            + '; the face is at ' + halfT + ' A)');
    }

    // 2. A HELIX-LIKE 55 DEGREES, which is where the two candidate rules
    //    DISAGREE. This ribbon is 1.1 A half-wide and 0.45 A half-thick, so a
    //    bond at 55 deg leans more toward the side vector (|d.s| = 0.82 against
    //    |d.n| = 0.57) while still exiting through the FACE, which is 2.4x
    //    nearer. Picking the plane the bond meets most squarely - the obvious
    //    fix, and the one that shipped for an afternoon - cuts this against the
    //    side, moving the joint out to the ribbon's edge. Helix side chains
    //    leave at a median 50 deg, so that is most of a helix.
    const lean = run(55, 0);
    if (!isFaceCut(lean)) {
        throw new Error('a side chain at 55 deg was cut against the ribbon\'s'
            + ' SIDE (square sits ' + lean.off.toFixed(2) + ' A from the CA,'
            + ' normal . face = ' + lean.onFace.toFixed(2) + ') - it leans that'
            + ' way but exits through the face, which is far nearer. This is'
            + ' what stopped helix side chains sitting flush');
    }

    // 3. EDGE-ON. 88 rather than 90 degrees: at exactly 90 the face cut divides
    //    by ~0 and declines on its own, so the bug never fired.
    const edge = run(88, 0);
    if (!(edge.off > halfT + 0.4)) {
        throw new Error('a side chain leaving through the ribbon\'s EDGE was not'
            + ' cut into the side plane - its square sits ' + edge.off.toFixed(2)
            + ' A from the CA, which is the face at ' + halfT + ' A, or the CA'
            + ' itself if the cut was declined');
    }
    if (!(edge.travel <= L)) {
        throw new Error('an edge-on side chain slid a box corner '
            + edge.travel.toFixed(1) + ' A from its own atoms, past the ' + L
            + ' A bond it is cutting - the runaway that drew long lines');
    }

    // 4. ALONG THE CHAIN, where NEITHER surface is met squarely and no choice
    //    of plane helps. The cut has to be declined rather than made badly, and
    //    that is the travel guard's job - without it the corners slide 4.5 A.
    const skew = run(6, 8);
    if (!(skew.travel <= L)) {
        throw new Error('a side chain running along the chain slid a corner '
            + skew.travel.toFixed(1) + ' A from its atoms - it meets no surface'
            + ' squarely, so the cut must be declined, not made anyway');
    }
});

test('a contact runs CA to CA and the ribbon crops it', () => {
    // A contact was drawn CA to CA with nothing removed, and a CA is the CENTRE
    // of the slab, so both ends began buried in the ribbon they point at - line
    // and slab interpenetrate, no paint order is right for both, and the
    // contact reads as passing THROUGH the backbone.
    //
    // The line keeps its full CA-to-CA axis and each end is cut back to where
    // it leaves the slab, the same thing the backbone does to a side chain.
    // Cropping along its own direction cannot tilt it off the two residues it
    // names, which is the property an ANCHOR at the surface point would lose -
    // that was tried, and displaced each end by up to the ribbon's half-extent,
    // about 23 degrees of bearing over a 6 A contact.
    const N = 20; const OWN = 6; const LEN = 8;
    // TILTED OUT OF THE SCREEN PLANE. A flat strand's side vector points very
    // nearly along the view axis, so a sideways displacement of the end - which
    // is exactly what distinguishes an anchor from a crop - projects to under
    // a third of a pixel and hides inside any sane tolerance.
    const tilt = (q) => {
        const c = Math.cos(0.9); const sn = Math.sin(0.9);
        return { x: q.x, y: q.y * c - q.z * sn, z: q.y * sn + q.z * c };
    };
    const bent = () => strand(N).map(tilt);
    const F = (() => {
        const coords = bent();
        const segs = [];
        for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false }, _forceSec: 'E'.repeat(N),
            cartoonThickness: 0.9, _sideProbe: null, _posProbe: null,
        });
        cartoon.render(r, mkCtx().ctx, 400, 400, segs.map(() => COL));
        const sv = r._sideProbe[OWN]; const pos = r._posProbe;
        if (!sv || !pos) throw new Error('no ribbon frame recorded');
        let t = [pos[OWN + 1].x - pos[OWN - 1].x, pos[OWN + 1].y - pos[OWN - 1].y,
            pos[OWN + 1].z - pos[OWN - 1].z];
        const tl = Math.hypot(t[0], t[1], t[2]); t = t.map((q) => q / tl);
        let n = [t[1] * sv[2] - t[2] * sv[1], t[2] * sv[0] - t[0] * sv[2],
            t[0] * sv[1] - t[1] * sv[0]];
        const nl = Math.hypot(n[0], n[1], n[2]); n = n.map((q) => q / nl);
        const svl = Math.hypot(sv[0], sv[1], sv[2]);
        return { n, s: sv.map((q) => q / svl), o: pos[OWN] };
    })();

    // `deg` is measured off the face normal toward the side vector, so 0 leaves
    // through the FACE and 90 through the EDGE - and the crop has to come from
    // whichever of the two the line actually reaches.
    const aim = (deg, thickness, ss) => {
        const th = deg * Math.PI / 180;
        const dir = [0, 1, 2].map((k) => F.n[k] * Math.cos(th) + F.s[k] * Math.sin(th));
        const coords = bent();
        coords.push({ x: F.o.x + dir[0] * LEN, y: F.o.y + dir[1] * LEN,
            z: F.o.z + dir[2] * LEN });
        const types = new Array(N).fill('P'); types.push('L');
        const segs = [];
        for (let i = 0; i + 1 < N; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1, origIndex: i });
        segs.push({ type: 'C', idx1: OWN, idx2: N, origIndex: OWN,
            contactIdx1: OWN, contactIdx2: N, contactWeight: 1.0, len: 50 });
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false }, positionTypes: types,
            residueNumbers: coords.map((_, i) => i + 1),
            _forceSec: (ss || 'E').repeat(N) + 'C', cartoonThickness: thickness,
            // THE CROP, ON ITS OWN. A contact is drawn as a box by default and
            // the box adds a CUT on top of the crop - the section is sliced
            // into the ribbon's plane - which moves the end face and makes
            // "where does the drawn end sit" a question about two things at
            // once. The crop is what this test is for and it runs in both
            // modes, so it is asked where it is the only thing happening; the
            // cut has its own test below.
            cartoonContactBoxes: false,
            _primProbe: null,
        });
        const { ctx, bad } = mkCtx();
        cartoon.render(r, ctx, 400, 400, segs.map(() => COL));
        if (bad.length) throw new Error('bad styles: ' + bad[0]);
        // THE TWO ENDS OF THE DRAWN CONTACT, whatever it is drawn as. A box is
        // cut into pieces along its length, so its end faces are the pieces
        // whose CENTROIDS sit furthest along the contact's own axis - and a
        // centroid is the right point to ask about either way, because the
        // flush cut slides each corner a different distance ALONG the bond and
        // leaves the middle of the face exactly where the axis crosses the
        // ribbon's surface. Which is what "cropped along its own axis" means.
        const parts = contactParts(r._primProbe || [], null);
        if (parts.length < 2) throw new Error('the contact drew no end pieces');
        // Projected pixels throughout, compared only against projected pixels.
        const p0 = [r.screenX[OWN], r.screenY[OWN]];
        const p1 = [r.screenX[N], r.screenY[N]];
        const vx = p1[0] - p0[0]; const vy = p1[1] - p0[1];
        const vv = vx * vx + vy * vy;
        const proj = (q) => ((q[0] - p0[0]) * vx + (q[1] - p0[1]) * vy) / vv;
        // THE EXTREME POINTS, not the extreme centroids. A flat piece's centroid
        // is its MIDDLE, and the pieces are 2 A long, so measuring the crop
        // against one reads about a piece too far along - 1.39 A where the
        // half-thickness is 0.45.
        let st = parts[0].pts[0]; let en = parts[0].pts[0];
        for (const pt of parts) {
            for (const q of pt.pts) {
                if (proj(q) < proj(st)) st = q;
                if (proj(q) > proj(en)) en = q;
            }
        }
        // how far along the CA->partner line the drawn end sits, as a fraction,
        // and how far OFF that line it strays
        const along = (q) => ((q[0] - p0[0]) * vx + (q[1] - p0[1]) * vy) / vv;
        const off = (q) => Math.abs((q[0] - p0[0]) * vy - (q[1] - p0[1]) * vx)
            / Math.sqrt(vv);
        return { crop: along(st) * LEN, ligand: 1 - along(en),
            off: Math.max(off(st), off(en)) };
    };

    const face = aim(0, 0.9);
    // 1. THE END LEAVES THE CA.
    if (!(face.crop > 0.05)) {
        throw new Error('the contact still starts on the CA (' + face.crop.toFixed(2)
            + ' A along its length) - it begins at the centre of the slab');
    }
    // 2. AND STAYS ON THE CA-TO-CA LINE. This is what separates a crop from an
    //    anchor: an anchor moves the end sideways onto the surface point and
    //    the line stops pointing at the partner.
    //
    //    CHECKED OBLIQUELY, not just square on. Aimed straight at the face the
    //    anchor point lies ON the line already - the partner is in the normal's
    //    own direction - so the two designs coincide there and the check passes
    //    either way. It has to be asked where they differ.
    for (const deg of [0, 45, 60, 120]) {
        const q = aim(deg, 0.9);
        // TOLERANCE IN PIXELS, against a fault measured in tens of them. An
        // anchor moves the end sideways by up to the ribbon's half-extent -
        // "about 23 degrees of bearing over a 6 A contact" - which is the thing
        // this catches. Measured: 0.000 px at 0, 45 and 60 degrees, and 0.28 at
        // 120, where BOTH ends shift by the same amount: the contact is built
        // on the residue's raw CA while this compares against its DRAWN
        // position, and sheet flattening separates the two at that angle. A
        // whole-axis translation of a third of a pixel is not an anchor.
        if (!(q.off < 0.6)) {
            throw new Error('at ' + deg + ' deg the drawn end sits '
                + q.off.toFixed(2) + ' px off the line between its two residues'
                + ' - it was moved sideways onto the surface rather than'
                + ' cropped along its own axis');
        }
    }
    // 3. THICKNESS FEEDS THE CROP. Leaving square through the FACE, the crop
    //    is the half-thickness. Checked exactly at 0.9 and only there: below
    //    that the ribbon's thickness FADES with projected size (see thickZoom),
    //    so a thin ribbon really is drawn thinner than the control says and
    //    crop == thickness/2 stops holding. A first draft asserted it at 0.4
    //    too and failed on the fade, not on the crop.
    if (Math.abs(face.crop - 0.45) > 0.06) {
        throw new Error('leaving square through the face at thickness 0.9 the'
            + ' contact was cropped ' + face.crop.toFixed(2) + ' A, not the'
            + ' 0.45 A half-thickness');
    }
    //    ...and it has to keep tracking the control upward, where no fade
    //    applies.
    const thickCrop = aim(0, 1.6).crop;
    if (!(thickCrop > face.crop + 0.1)) {
        throw new Error('a ribbon at thickness 1.6 cropped the contact '
            + thickCrop.toFixed(2) + ' A against ' + face.crop.toFixed(2)
            + ' A at 0.9 - the crop is not coming from the slab');
    }
    // 4. ...AND SO DOES WIDTH. Leaving through the EDGE the crop is the
    //    half-WIDTH instead, which is a property of the secondary structure:
    //    a strand is 1.1 A half-wide against a loop's 0.42, so the same bearing
    //    on the two must not give the same crop.
    const edgeE = aim(88, 0.9, 'E').crop;
    const edgeC = aim(88, 0.9, 'C').crop;
    if (!(edgeE > edgeC * 1.8)) {
        throw new Error('a strand cropped the edge-on contact ' + edgeE.toFixed(2)
            + ' A and a loop ' + edgeC.toFixed(2) + ' A - nearly the same, so'
            + ' the crop is not reading the ribbon\'s WIDTH');
    }
    // 5. NOTHING RUNS AWAY. Every bearing right round the ribbon, including the
    //    grazing ones that made the old face-only rule diverge.
    for (const deg of [0, 30, 60, 80, 88, 90, 120, 150, 180]) {
        const q = aim(deg, 0.9);
        if (!(q.crop >= 0 && q.crop < 2.5)) {
            throw new Error('at ' + deg + ' deg off the face normal the contact'
                + ' was cropped ' + q.crop.toFixed(2) + ' A - the slab is at most'
                + ' 1.1 A across, so nothing here may reach that');
        }
    }
    // 6. AN END WITH NO RIBBON IS NOT CROPPED.
    if (!(Math.abs(face.ligand) < 0.01)) {
        throw new Error('the ligand end was cropped by ' + face.ligand.toFixed(3)
            + ' of the line, but a ligand has no ribbon to be cropped by');
    }
});


// A BOND BETWEEN TWO ELEMENTS IS CUT AT ITS MIDPOINT, each half its own atom's
// colour - PyMOL's colour-by-element.
//
// IT REUSES THE CUT THAT WAS ALREADY THERE. A stick box is built as K pieces
// that SHARE their sections - that is how twist along a bond is handled - so
// colouring the pieces either side of the middle cuts the bond in two without
// cutting the solid: one box, no second record, no abutting caps, no seam to
// ink, and nothing added to any graph. K is forced even so a boundary lands
// exactly at the middle.
//
// Three earlier shapes are pinned here by what they broke:
//   * two bond records naming the SAME pair of atoms lied to the incidence map,
//     and bonds went missing;
//   * a real midpoint POSITION drew correctly but put a drawing artefact into
//     the data, where the distance-bonding rule webbed the midpoints together;
//   * a synthetic midpoint NODE worked, but carried its own junction, cap and
//     seam bookkeeping for something the box already knew how to do.
test('a two-element bond is cut into two coloured halves', () => {
    const GOLD = { r: 229, g: 198, b: 64 };
    const GREY = { r: 120, g: 140, b: 175 };
    const coords = [{ x: 0, y: 0, z: 0 }, { x: 1.8, y: 0, z: 0 }];
    const segs = [{ type: 'L', idx1: 0, idx2: 1, origIndex: 0 }];
    const run = (halves) => {
        const r = mkRenderer(coords, segs, {
            overlayState: { enabled: false }, positionTypes: ['L', 'L'],
            viewerState: { extent: 5, zoom: 1, ortho: 1, focalLength: 100 },
            objectsData: { obj: { maxExtent: 5 } },
            cartoonThickness: 0.5, style: 'cartoon', stylePreset: 'richardson',
            _primProbe: null, _stickProbe: [],
        });
        const { ctx, bad } = mkCtx();
        // the half-colours ride ON the colour array, so they cannot be served
        // beside a stale segment list
        const cols = [GREY]; cols.halves = halves;
        cartoon.render(r, ctx, 600, 500, cols);
        if (bad.length) throw new Error('bad styles: ' + bad[0]);
        return {
            faces: (r._primProbe || []).filter((p) => p.kind === 'stickFace'),
            boxes: (r._stickProbe || []).length,
            inked: (r._stickProbe || []).reduce((n, b) => n + ((b.edges || []).length), 0),
        };
    };
    const plain = run([null]);
    const split = run([{ a: GREY, b: GOLD }]);

    if (plain.boxes !== 1) throw new Error('the control bond is not one piece');
    if (split.boxes !== 2) {
        throw new Error('a two-element bond made ' + split.boxes + ' pieces, not'
            + ' two - K must be even so a boundary lands at the middle');
    }
    const cols = new Set(split.faces.map((f) => f.c.r + ',' + f.c.g + ',' + f.c.b));
    if (cols.size !== 2) throw new Error('the halves share one colour');

    // each half covers HALF the bond, or one is drawn over the other
    const span = (red) => {
        const xs = split.faces.filter((f) => f.c.r === red).flatMap((f) => f.q.map((p) => p[0]));
        return [Math.min(...xs), Math.max(...xs)];
    };
    const g = span(GOLD.r); const y = span(GREY.r);
    const whole = g[1] - y[0];
    if (!(g[1] - g[0] < whole * 0.65) || !(y[1] - y[0] < whole * 0.65)) {
        throw new Error('a half spans ' + (g[1] - g[0]).toFixed(0) + '/'
            + (y[1] - y[0]).toFixed(0) + ' px of a ' + whole.toFixed(0) + ' px bond');
    }
    if (Math.abs(g[0] - y[1]) > 2) {
        throw new Error('the halves do not meet: grey ends at ' + y[1].toFixed(0)
            + ', gold starts at ' + g[0].toFixed(0));
    }
    // ...AND BOTH HALVES KEEP THE SAME SECTION. The square section's roll is
    // seeded in MODEL space off the bond's own direction, and a half-bond's
    // graph endpoint is a midpoint with NO coordinate - so the seed is taken
    // from `seedA`/`seedB`, the real atoms, or the halves roll independently and
    // their corners do not line up at the seam.
    //
    // WHAT THIS DOES NOT COVER, honestly: deleting seedA/seedB does not fail
    // here. Both endpoints of a half are partly synthetic, so without the seed
    // both halves fall back TOGETHER - they stay aligned with each other while
    // drifting away from what the same bond drawn whole would do. Catching that
    // needs a measure of the section's ORIENTATION; y-extent is not one, since
    // for any bond not along x it is dominated by the bond's own travel. That
    // mistake passed here for a while precisely because this fixture's bond
    // runs along x.
    {
        const rot = [[0.8, -0.6, 0], [0.6, 0.8, 0], [0, 0, 1]];
        const r2 = mkRenderer(coords, segs, {
            overlayState: { enabled: false }, positionTypes: ['L', 'L'],
            viewerState: { extent: 5, zoom: 1, ortho: 1, focalLength: 100, rotation: rot },
            objectsData: { obj: { maxExtent: 5 } },
            cartoonThickness: 0.5, style: 'cartoon', stylePreset: 'richardson',
            _primProbe: null,
        });
        const c2 = [GREY]; c2.halves = [{ a: GREY, b: GOLD }];
        cartoon.render(r2, mkCtx().ctx, 600, 500, c2);
        const fs2 = (r2._primProbe || []).filter((p) => p.kind === 'stickFace');
        const spread = (red) => {
            const ys = fs2.filter((f) => f.c.r === red).flatMap((f) => f.q.map((p) => p[1]));
            return Math.max(...ys) - Math.min(...ys);
        };
        const a2 = spread(GOLD.r); const b2 = spread(GREY.r);
        if (!(a2 > 0) || !(b2 > 0) || Math.abs(a2 - b2) > 0.75) {
            throw new Error('the halves have sections ' + a2.toFixed(2) + ' and '
                + b2.toFixed(2) + ' px across - they were rolled independently,'
                + ' so their corners do not meet at the seam');
        }
    }

    // THE SEAM IS NOT A FREE END. A midpoint has two legs, so the junction rules
    // treat it as a straight joint - no cap, and no outline ruled across the
    // middle of the stick. Two halves ink one outer end each.
    if (split.inked !== plain.inked + 2) {
        throw new Error('the cut bond inks ' + split.inked + ' edges against '
            + plain.inked + ' whole; the extra two are the second box\'s long'
            + ' sides, and anything more is a seam drawn across it');
    }
});

// ── THE THICKNESS RULE ───────────────────────────────────────────────────────
// Whether a side-chain stick follows the Thickness control is a question about
// INTENT, and it used to be state: first one latch for all three presets (a
// drag in 3d put solid side chains into flat ribbons), then a per-look memory
// with a recorder, an isTrusted rule and a session key. It is a comparison
// now - the value against the look's own default - so every case is a call.
{
    const C = window.py2dmolCartoon;
    const chosen = C && C.thicknessIsChosen;
    if (typeof chosen !== 'function') {
        console.log('FAIL thickness rule: py2dmolCartoon.thicknessIsChosen is not'
            + ' exported, so nothing here is being tested');
        failures++;
    } else {
        const R = (o) => Object.assign({style: 'cartoon', stylePreset: 'ribbon'}, o);
        const cases = [
            // [renderer, expected, why]
            [R({cartoonThickness: 0}), false, "ribbon's own 0 is the look, not a choice"],
            [R({cartoonThickness: 0.4}), true, 'a number ribbon does not ask for'],
            [R({stylePreset: 'richardson', cartoonThickness: 0.7}), false,
                "richardson's own 0.7"],
            [R({stylePreset: 'richardson', cartoonThickness: 1.0}), true,
                'dragged past richardson\'s default'],
            [R({stylePreset: '3d', cartoonThickness: 1.0}), false, "3d's own 1.0"],
            [R({stylePreset: '3d', cartoonThickness: 0.5}), true,
                'half of 3d\'s slab is a number a person asked for'],
            // 🔴 THE GPU FLOOR: paintgl raises the value to 0.05 so a ribbon
            // piece is a closed solid, and records what was asked. Reading the
            // floored number made ribbon's flat look read as a choice, which
            // is how flat ribbons got solid side chains.
            [R({cartoonThickness: 0.05, _thickAsAsked: 0}), false,
                'the GPU floor is not a choice'],
            [R({cartoonThickness: 0.05}), true,
                'without _thickAsAsked, 0.05 is just a number ribbon did not ask for'],
            // ...and a look with no thickness of its own cannot be second-guessed
            [R({style: 'tube', cartoonThickness: 0.3}), true, 'tube has no default'],
            [R({cartoonThickness: undefined}), false, 'nothing asked for'],
        ];
        for (const [r, want, why] of cases) {
            const got = chosen(r);
            if (got !== want) {
                console.log(`FAIL thickness rule: ${JSON.stringify({
                    style: r.style, preset: r.stylePreset, th: r.cartoonThickness,
                    asked: r._thickAsAsked})} came out ${got}, wanted ${want} - ${why}`);
                failures++;
            }
        }
        // ...AND THE VALUE THE STICK IS BUILT FROM COMES THROUGH THE SAME
        // HELPER. Two rules read the thickness for a stick - is it the
        // reader's, and how thick - and a floor that reached one but not the
        // other is the fault this whole entry is about.
        const asked = C.thicknessAsked;
        if (typeof asked !== 'function') {
            console.log('FAIL thickness rule: thicknessAsked is not exported;'
                + ' the two stick rules can drift apart again');
            failures++;
        } else {
            const floored = {cartoonThickness: 0.05, _thickAsAsked: 0};
            if (asked(floored) !== 0) {
                console.log('FAIL thickness rule: the floored value came back as '
                    + asked(floored) + ', not the 0 that was asked for');
                failures++;
            }
            if (asked({cartoonThickness: 0.4}) !== 0.4) {
                console.log('FAIL thickness rule: an unfloored value is not itself');
                failures++;
            }
        }
        console.log(`PASS  thickness rule: ${cases.length} cases, including the`
            + ' GPU floor and a look switch');
    }
}

};
