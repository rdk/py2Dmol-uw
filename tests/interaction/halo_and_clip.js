// Interaction suite: halo_and_clip
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, t, eq } = require('../lib/lifted.js');
const { cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer } = require('../lib/interaction_helpers.js');

module.exports = function run() {
// ---- SELECTION HALO ---------------------------------------------------------
// Painted OVER the finished drawing rather than inked into the geometry, so a
// selected residue behind something is still visible - which is the whole
// reason it moved out of the depth sort.

// decode the recorded path into the index pairs it actually joined

t('the selection halo is translucent and composited in one stroke', () => {
    const v = haloViewer([2, 3, 4]);
    const ctx = haloCtx();
    v._paintSelectionHalo(ctx);
    const draws = ctx.ops.filter((o) => o[0] === 'stroke' || o[0] === 'fill');
    if (draws.length !== 1) {
        throw new Error('the halo took ' + draws.length + ' draw calls - a '
            + 'translucent colour composites per call, so anything drawn twice '
            + 'darkens where it overlaps and every joint shows as a blot');
    }
    if (!/rgba\(/.test(String(draws[0][2] || draws[0][1]))) {
        throw new Error('the halo is not translucent');
    }
    if (!ctx.ops.some((o) => o[0] === 'save') || !ctx.ops.some((o) => o[0] === 'restore')) {
        throw new Error('canvas state was not saved and restored around the halo');
    }
});

t('the halo joins only what is connected', () => {
    // two runs with a gap between them: nothing may join 3 to 6
    let v = haloViewer([2, 3, 6, 7]);
    let ctx = haloCtx();
    v._paintSelectionHalo(ctx);
    for (const [a, b] of haloEdges(ctx, v)) {
        if (a === b) continue;                       // a dot
        if (Math.abs(a - b) !== 1) {
            throw new Error('the halo joined ' + a + ' to ' + b
                + ', which are not adjacent - the band cut across the residues'
                + ' between two selected stretches');
        }
    }
    // contiguous indices but different chains must not join either
    const chains = ['A', 'A', 'A', 'A', 'B', 'B', 'B', 'B'];
    v = haloViewer([3, 4], 8, chains);
    ctx = haloCtx();
    v._paintSelectionHalo(ctx);
    for (const [a, b] of haloEdges(ctx, v)) {
        if (a !== b && chains[a] !== chains[b]) {
            throw new Error('the halo bridged a chain boundary');
        }
    }
});

t('side chains are joined along their BONDS, not by index order', () => {
    // A side chain is a TREE, and its atoms are appended positions whose index
    // order says nothing about which are bonded. Indices 4..7 are CB, CG, CD1,
    // CD2 of one residue: CG branches, so 6-7 is NOT a bond, and 7 is the last
    // atom of this residue - joining it to 8 by index would run a band into the
    // next residue's side chain through empty space.
    const v = haloViewer([3, 4, 5, 6, 7, 8], 10);
    v.sidechainMap = new Map([[4, { owner: 3 }], [5, { owner: 3 }],
        [6, { owner: 3 }], [7, { owner: 3 }], [8, { owner: 9 }]]);
    v.bonds = [[3, 4], [4, 5], [5, 6], [5, 7]];      // CA-CB-CG, CG branches
    const ctx = haloCtx();
    v._paintSelectionHalo(ctx);
    const got = haloEdges(ctx, v).filter(([a, b]) => a !== b)
        .map(([a, b]) => (a < b ? a + '-' + b : b + '-' + a)).sort();
    const want = ['3-4', '4-5', '5-6', '5-7'].sort();
    if (got.join(',') !== want.join(',')) {
        throw new Error('joined ' + JSON.stringify(got) + ', the bonds are '
            + JSON.stringify(want) + ' - index order is not connectivity');
    }
});

t('a ligand is banded along its bonds, not along the array', () => {
    // REPORTED ON 3PTB: a selected ligand showed bands between atoms that are
    // not bonded. A ligand atom is a position of the file's own, listed in the
    // order the file listed it, so index 223 is a calcium ion and 224 the first
    // carbon of a benzamidine 20 A away - neighbours in the array and joined by
    // nothing at all. Type 'L' is what says "this is an atom": these are not in
    // the side-chain map, which is what the rule used to test.
    const v = haloViewer([2, 3, 4, 5], 8);
    v.positionTypes = ['P', 'P', 'L', 'L', 'L', 'L', 'P', 'P'];
    v.sidechainMap = null;                            // no side chains anywhere
    v.bonds = [[3, 4], [4, 5]];                       // 2 is the lone ion
    const ctx = haloCtx();
    v._paintSelectionHalo(ctx);
    const got = haloEdges(ctx, v).filter(([a, b]) => a !== b && b >= 0)
        .map(([a, b]) => (a < b ? a + '-' + b : b + '-' + a)).sort();
    if (got.join(',') !== ['3-4', '4-5'].join(',')) {
        throw new Error('joined ' + JSON.stringify(got) + ', the bonds are '
            + '["3-4","4-5"] - consecutive ligand atoms are not connected');
    }
    // ...and the backbone either side of them still joins by index, which is
    // what a backbone IS
    const w = haloViewer([0, 1, 6, 7], 8);
    w.positionTypes = ['P', 'P', 'L', 'L', 'L', 'L', 'P', 'P'];
    w.sidechainMap = null; w.bonds = [];
    const ctx2 = haloCtx();
    w._paintSelectionHalo(ctx2);
    const back = haloEdges(ctx2, w).filter(([a, b]) => a !== b && b >= 0)
        .map(([a, b]) => (a < b ? a + '-' + b : b + '-' + a)).sort();
    if (back.join(',') !== ['0-1', '6-7'].join(',')) {
        throw new Error('the backbone stopped joining consecutive residues: '
            + JSON.stringify(back));
    }
});

t('a selected residue is marked with its side chain', () => {
    // Picking a residue selects ONE position; its atoms are appended positions
    // of their own, so the band stopped at the backbone and the side chain the
    // user was looking at was the one part of the residue left unmarked.
    const v = haloViewer([3], 10);          // only the residue is SELECTED
    v.sidechainMap = new Map([[4, { owner: 3 }], [5, { owner: 3 }],
        [8, { owner: 9 }]]);                 // ...and 8 belongs to someone else
    v.bonds = [[3, 4], [4, 5], [9, 8]];
    const ctx = haloCtx();
    // through the `set` argument, which is how _paintOverlays calls it: the
    // union of the selection and the hover, built from residueSelection and
    // NOT through selectionInk, so the expansion has to happen in the painter
    v._paintSelectionHalo(ctx, 1, new Set([3]));
    const got = haloEdges(ctx, v).filter(([a, b]) => a !== b)
        .map(([a, b]) => (a < b ? a + '-' + b : b + '-' + a)).sort();
    if (got.join(',') !== ['3-4', '4-5'].join(',')) {
        throw new Error('marked ' + JSON.stringify(got) + ', expected the residue '
            + 'and its own two atoms');
    }
    // ...and the SELECTION is untouched: Copy, Delete and the panel read that,
    // and they mean the residue
    if (v.residueSelection.size !== 1 || !v.residueSelection.has(3)) {
        throw new Error('marking the side chain changed the selection');
    }
});

t('a lone selected residue still gets a mark, and an unprojected one nothing', () => {
    let ctx = haloCtx();
    const v1 = haloViewer([4]);
    v1._paintSelectionHalo(ctx);
    // drawn as a zero-length segment: with a round cap that is the same circle,
    // but inside the one path and the one stroke
    const dots = haloEdges(ctx, v1).filter(([a, b]) => a === b || b === -1);
    if (!dots.length) throw new Error('a single selected residue drew nothing');
    // not projected this frame
    const v = haloViewer([4]);
    v.screenValid[4] = 0;
    ctx = haloCtx();
    v._paintSelectionHalo(ctx);
    if (ctx.ops.some((o) => o[0] === 'stroke' || o[0] === 'fill')) {
        throw new Error('drew a halo for a residue that was not projected');
    }
    // nothing selected draws nothing at all
    ctx = haloCtx();
    haloViewer([])._paintSelectionHalo(ctx);
    if (ctx.ops.length) throw new Error('drew something with an empty selection');
});

t('the halo is painted after the molecule, in both styles and in exports', () => {
    // it cannot be occluded only if it goes down last - and it has to be inside
    // the render, not on the sequence viewer's DOM overlay, or it would be
    // missing from saved images and skipped during drags
    const src = L.src;
    // `this.` prefixed, so the method DEFINITION is not counted as a call -
    // without that this passed with the cartoon branch's call deleted
    const calls = src.split('this._paintOverlays(ctx').length - 1;
    if (calls < 2) throw new Error('the overlays are painted in only ' + calls
        + ' of the two draw paths (cartoon and tube)');
    const cartoonAt = src.indexOf('py2dmolCartoon.render(this, ctx');
    const haloAt = src.indexOf('_paintOverlays(ctx', cartoonAt);
    if (!(haloAt > cartoonAt)) throw new Error('the overlays are painted before the cartoon');
    // ONE PASS FOR EVERYTHING ON TOP. The hover marks used to be a second
    // canvas the sequence viewer painted on its own schedule, which is how they
    // went out of step with the picture underneath. They go down here or not at
    // all: no overlay canvas anywhere, and nothing calling out to one.
    if (!/_paintHoverReadout/.test(src) || !/hoverSet\(\)/.test(src)) {
        throw new Error('the hover is not painted by the renderer');
    }
    for (const f of ['src/core/mol.js', 'src/panels/seq.js',
        'the web app']) {
        const t = readNamed(f);
        if (/highlightOverlay|drawHighlights/.test(t)) {
            throw new Error(f + ' still refers to the second highlight canvas');
        }
    }
    // and the old in-geometry ink must be gone from both
    if (/const selSet = this\.selectionInk\(\);/.test(src)) {
        throw new Error('tube still inks the selection into the depth-sorted geometry');
    }
    const cart = L.cartoon;
    if (/const selInk = renderer\.selectionInk/.test(cart)) {
        throw new Error('cartoon still inks the selection into the geometry');
    }
});


// ---- CLIP -----------------------------------------------------------------
//
// PyMOL's clip: a slab in CAMERA space that CUTS the drawing between a near and
// a far plane. Not a selection and not a visibility state - the geometry is cut,
// so a ribbon crossing a plane is drawn up to it and stops.


t('the default slab holds the structure from ANY angle', () => {
    // A slab set from the view's DEPTH EXTENT starts cutting the moment you
    // rotate - a molecule seen end-on is deeper than the same one side-on - and
    // that is what "resetting doesn't recover everything" was. The default is a
    // RADIUS, which is the same number from every angle.
    const pts = [[0, 0, -10], [30, 0, 4], [0, -18, 22]];
    const v = clipViewer(pts);
    const s = v.clipSlabDefault();
    // the worst case: whatever is furthest, turned to point straight at the eye
    let far = 0;
    for (const [x, y, z] of pts) far = Math.max(far, Math.hypot(x, y, z));
    if (s.near < far || s.far > -far) {
        throw new Error('the default slab (' + s.far.toFixed(1) + ' to '
            + s.near.toFixed(1) + ') is tighter than the structure\'s reach of '
            + far.toFixed(1) + ' - a rotation would cut it');
    }
    // ...and it clears the drawn surface, not just the atom centres
    if (s.near <= far) throw new Error('no room for the width the style draws');
});

t('the clip planes cannot cross', () => {
    const v = clipViewer([[0, 0, 0]]);
    v.setClipSlab(-100, 50);          // near behind far
    if (!(v.clipNear > v.clipFar)) {
        throw new Error('near ' + v.clipNear + ' is not in front of far ' + v.clipFar
            + ' - a slab of nothing draws nothing and reads as a bug');
    }
});

t('the slab is a depth test, and off is off', () => {
    const v = clipViewer([[0, 0, 0]]);
    if (!v.clipAccepts(1e6)) throw new Error('with no slab set, nothing is clipped');
    v.setClipSlab(10, -10);
    if (!v.clipAccepts(0)) throw new Error('a point inside the slab was clipped');
    if (v.clipAccepts(11)) throw new Error('a point in front of Near survived');
    if (v.clipAccepts(-11)) throw new Error('a point behind Far survived');
    if (!v.clipAccepts(10) || !v.clipAccepts(-10)) {
        throw new Error('a point exactly on a plane must be kept, as the shader keeps it');
    }
    v.setClipSlab(null, null);
    if (!v.clipAccepts(1e6)) throw new Error('switching the slab off left it clipping');
});

t('Within finds neighbours atom to atom, and keeps the seed', () => {
    // The same question PyMOL answers with byres (all within 5 of sele). It has
    // to be asked of ATOMS: a shell measured between trace points is a list of
    // residues whose CAs are close, and it misses the side chain reaching past
    // them, which is the whole reason anyone asks.
    const v = clipViewer([[0, 0, 0], [4, 0, 0], [9, 0, 0], [20, 0, 0]]);
    const near5 = v.residuesWithin(new Set([0]), 5);
    if (!near5.has(0)) throw new Error('the seed did not come back with the answer');
    if (!near5.has(1) || near5.has(2) || near5.has(3)) {
        throw new Error('the 5 A shell is ' + [...near5].join(',') + ', expected 0,1');
    }
    const near10 = v.residuesWithin(new Set([0]), 10);
    if (!near10.has(2) || near10.has(3)) {
        throw new Error('the 10 A shell is ' + [...near10].join(','));
    }
    // a seed of two takes the union of their shells
    const both = v.residuesWithin(new Set([0, 3]), 5);
    if (!(both.has(0) && both.has(1) && both.has(3)) || both.has(2)) {
        throw new Error('two seeds did not union: ' + [...both].join(','));
    }
    // nonsense in, the selection back out - not an empty one
    if (v.residuesWithin(new Set([0]), 0).size !== 1) throw new Error('zero cutoff grew the selection');
    if (v.residuesWithin(new Set(), 5).size !== 0) throw new Error('an empty seed found something');

    // THE ATOMS ARE REBUILT FOR THE TEST, drawn or not: a side chain is a table
    // of coefficients, and a neighbourhood must not change when someone turns
    // it on. Two passes, or a 300,000-residue assembly rebuilds every side
    // chain to answer a question about twelve of them.
    // Behavioral checks:
    // 1) A side-chain atom extending past its trace cutoff IS found via the widened coarse pass.
    const rv = clipViewer([[0, 0, 0], [8, 0, 0]]);
    rv.positionTypes = ['P', 'P'];
    rv.sidechains = { pos: Int32Array.from([1]), frameOf: Int32Array.from([-1]),
        coef: Float32Array.from([-4, 0, 0]) }; // atom sits at x=4, within 5 A of residue 0
    if (!rv.residuesWithin(new Set([0]), 5).has(1)) {
        throw new Error('coarse pass missed a side-chain atom extending past the trace cutoff');
    }
    // 2) Spatial grid cache is reused when coords reference & cell size match, rebuilt if replaced.
    const cachedGrid = rv._nearGrid;
    rv.residuesWithin(new Set([0]), 5);
    if (!cachedGrid || rv._nearGrid !== cachedGrid) {
        throw new Error('distance grid was rebuilt unnecessarily for identical coordinates');
    }
    rv.coords = rv.coords.slice();
    rv.residuesWithin(new Set([0]), 5);
    if (rv._nearGrid === cachedGrid) {
        throw new Error('distance grid was not invalidated when coords array changed');
    }
    // and there is a button for it, ON THE SELECTION PANEL: Select all /
    // Unselect / Invert make or clear a selection and take no setting, while
    // this one acts on the selection like every row of the panel - and what you
    // do with the answer is two rows up.
    if (!L.selectionItems().selectNearby) throw new Error('no Find control');
    if (!L.selectionRowIds().includes('nearbyRow')) {
        throw new Error('the Find row is not in the selection panel');
    }
    const html = fs.readFileSync('index.html', 'utf8');
    const toolsAt = html.indexOf('id="selectionGlobalTools"');
    if (toolsAt >= 0
        && html.slice(toolsAt, toolsAt + 900).includes('id="selectNearby"')) {
        throw new Error('Find is still beside Select all');
    }
    const app = L.app;
    if (!/renderer\.residuesWithin\(seed, cutoff, \{ sidechainsOnly \}\)/.test(app)) {
        throw new Error('the button does not ask the renderer');
    }
    if (!/Nothing else within/.test(app)) {
        throw new Error('a search that finds nothing says nothing, so the button reads as dead');
    }
});

t('side chain to side chain is the other question, and leaves the trace out', () => {
    // A backbone runs past everything it folds against, so an any-atom shell
    // around a binding-site residue is half main chain. This asks which
    // residues have their SIDE CHAINS near each other, with the trace atom -
    // the CA, or a nucleotide's C4' - left out of both ends.
    const v = clipViewer([[0, 0, 0], [4, 0, 0], [9, 0, 0]]);
    // no side-chain table: nothing to measure, so nothing is added
    const only = v.residuesWithin(new Set([0]), 5, { sidechainsOnly: true });
    if (only.size !== 1 || !only.has(0)) {
        throw new Error('a structure with no side chains still found neighbours: '
            + [...only].join(','));
    }
    // ...while the any-atom search still finds the trace point beside it
    if (!v.residuesWithin(new Set([0]), 5).has(1)) {
        throw new Error('the any-atom search stopped finding trace neighbours');
    }
    // Behavioral checks: trace atom excluded for sidechainsOnly on P, kept on L.
    const scv = clipViewer([[0, 0, 0], [3, 0, 0]]);
    scv.positionTypes = ['P', 'L'];
    scv.sidechains = { pos: Int32Array.from([0]), frameOf: Int32Array.from([-1]),
        coef: Float32Array.from([0, 20, 0]) }; // side-chain far from ligand, trace close
    if (scv.residuesWithin(new Set([0]), 5, { sidechainsOnly: true }).has(1)) {
        throw new Error('sidechainsOnly included a residue via its trace atom instead of side-chain atoms');
    }
    const ligOnly = clipViewer([[0, 0, 0], [3, 0, 0]]);
    ligOnly.positionTypes = ['L', 'L'];
    if (!ligOnly.residuesWithin(new Set([0]), 5, { sidechainsOnly: true }).has(1)) {
        throw new Error('sidechainsOnly dropped a single-atom ligand position');
    }

    // A LIGAND IS SELECTED WHOLE. Each heavy atom is a position, so a side
    // chain reaching one corner of a benzamidine would otherwise select that
    // corner - one atom out of the middle of a molecule nobody asked to take
    // apart. Measured on 3PTB: the seven residues that touch the ligand each
    // bring back all 9 of its atoms, and the four that touch the calcium bring
    // back the 1 that it is.
    const lv = clipViewer([[0, 0, 0], [4.5, 0, 0], [20, 0, 0], [30, 0, 0]]);
    lv.positionTypes = ['P', 'L', 'L', 'P'];
    // residue 0 has one side-chain atom, an Angstrom along x. Anchor -1 means
    // the coefficients are a plain offset from the owner, so this needs no
    // local frame - see _materialiseSidechains.
    lv.sidechains = { pos: Int32Array.from([0]), frameOf: Int32Array.from([-1]),
        coef: Float32Array.from([1, 0, 0]) };
    // ...and the two ligand atoms are ONE ligand, 15 A apart: only the near one
    // is in reach, and the far one has to come with it
    // ...the groups are DERIVED from the frame now (ligandGroupsForFrame), and
    // this fixture has no frame worth deriving from - it is testing what a
    // ligand group does to a neighbour search, not how one is found.
    lv.objectsData = { obj: {} };
    lv.ligandGroupsOf = () => new Map([['LIG', [1, 2]]]);
    lv.currentObjectName = 'obj';
    const hadExpand = global.expandLigandSelection;
    global.expandLigandSelection = (set, groups) => {
        const out = new Set(set);
        for (const [, members] of groups) {
            if (members.some((i) => out.has(i))) for (const i of members) out.add(i);
        }
        return out;
    };
    try {
        const near = lv.residuesWithin(new Set([0]), 5, { sidechainsOnly: true });
        if (!near.has(1) || !near.has(2)) {
            throw new Error('a ligand came back in pieces: ' + [...near].join(','));
        }
        if (near.has(3)) throw new Error('the search reached past its cutoff');
    } finally {
        if (hadExpand === undefined) delete global.expandLigandSelection;
        else global.expandLigandSelection = hadExpand;
    }
    // Seed with no side-chain atoms in sidechainsOnly returns just the seed set without throwing.
    const emptySeed = clipViewer([[0, 0, 0], [2, 0, 0]]);
    emptySeed.positionTypes = ['P', 'P'];
    const es = emptySeed.residuesWithin(new Set([0]), 5, { sidechainsOnly: true });
    if (es.size !== 1 || !es.has(0)) {
        throw new Error('seed with no side-chain atoms did not return seed unchanged');
    }
    // ONE BUTTON, NO SETTINGS. The distance nobody wanted to change and the
    // choice between "any atom" and "side chain" - whose any-atom half is
    // mostly backbone running past - are both gone: Find interactions is 5 A,
    // side chain to side chain.
    const row = L.selectionRows().find((r) => r.id === 'nearbyRow');
    if (!row || !row.items.some((i) => i.id === 'selectNearby')) {
        throw new Error('the row has no button');
    }
    if (row.items.length !== 1) {
        throw new Error('the Find row has settings again: '
            + row.items.map((i) => i.id).join(', '));
    }
    if (row.label !== 'Find' || row.items[0].label !== 'interactions') {
        throw new Error('the row does not read "Find: interactions"');
    }
    const app = L.app;
    if (!/const INTERACTION_CUTOFF_A = 5;/.test(app)) {
        throw new Error('the cutoff is not a named 5 Angstrom');
    }
    if (!/selectNearby\(INTERACTION_CUTOFF_A, true\)/.test(app)) {
        throw new Error('the button does not ask for the side-chain measure at that cutoff');
    }
});

t('the soft edge is a ramp, and half of it is the line picking draws', () => {
    // FADE, THE OTHER WAY TO END A CLIP. Instead of stopping at the plane the
    // drawing thins out over a band outside it, and the band is a FRACTION of
    // the slab's own thickness so the same setting reads the same on a peptide
    // and on a ribosome.
    const v = clipViewer([[0, 0, 0]]);
    v.setClipSlab(10, -10);                 // 20 Angstrom thick
    if (v.clipFadeWidth() !== 0) throw new Error('a new slab starts soft');
    if (v.clipCoverage(11) !== 0) throw new Error('fade 0 is not a hard cut');
    v.setClipFade(0.25);
    if (Math.abs(v.clipFadeWidth() - 5) > 1e-9) {
        throw new Error('a quarter of a 20 Angstrom slab is not ' + v.clipFadeWidth());
    }
    if (v.clipCoverage(0) !== 1 || v.clipCoverage(10) !== 1) {
        throw new Error('the fade ate into the slab itself');
    }
    for (const [z, want] of [[11.25, 0.75], [12.5, 0.5], [13.75, 0.25]]) {
        if (Math.abs(v.clipCoverage(z) - want) > 1e-9) {
            throw new Error('coverage at ' + z + ' is ' + v.clipCoverage(z)
                + ', not the straight ramp ' + want);
        }
    }
    if (v.clipCoverage(15.01) !== 0) throw new Error('the ghost runs past its band');
    if (Math.abs(v.clipCoverage(-12.5) - 0.5) > 1e-9) {
        throw new Error('the far plane got a different ramp from the near one');
    }
    // ...and a click cannot land on a ghost that is more gone than there
    if (!v.clipAccepts(12.4) || v.clipAccepts(12.6)) {
        throw new Error('picking does not cut at half coverage');
    }
    // the fraction is a fraction: out of range is clamped, not obeyed
    v.setClipFade(4);
    if (v.clipFade !== 1) throw new Error('a fade wider than the slab was allowed');
    v.setClipFade(-1);
    if (v.clipFade !== 0) throw new Error('a negative fade was allowed');
    // and with no slab there is nothing to be soft about
    v.setClipSlab(null, null);
    if (v.clipFadeWidth() !== 0) throw new Error('an unclipped view has a fade width');
});

t('the ghost is stippled, not blended, and the shader ramps as the renderer does', () => {
    // A blended fill needs back-to-front order this path does not keep, so a
    // ghost in front of the slab would paint over what should show through it.
    // Dropping pixels needs no order at all.
    const gpu = fs.readFileSync('src/cartoon/paintgl_shaders.js', 'utf8');
    const at = gpu.indexOf('const CLIP_GLSL');
    const glsl = gpu.slice(at, gpu.indexOf('`;', at));
    if (!/uClipFade/.test(glsl) || !/clipCover/.test(glsl)) {
        throw new Error('the shader has no soft edge');
    }
    if (!/BAYER\[bi\]/.test(glsl) || !/gl_FragCoord/.test(glsl)
        || !/c < \(BAYER\[bi\] \+ 0\.5\) \/ 16\.0/.test(glsl)) {
        throw new Error('partial coverage is not being dithered - a blended ghost '
            + 'paints over what is behind it');
    }
    // the same ramp on both sides of the wire: 1 + d / width
    if (!/1\.0 \+ d \/ uClipFade/.test(glsl)) {
        throw new Error('the shader ramp is not the renderer ramp');
    }
    const mol = L.src;
    if (!/1 \+ d \/ w/.test(mol)) throw new Error('the renderer ramp changed shape');
    const loadMockGL = require('../lib/mock_gl.js');
    const H = loadMockGL();
    const segs = H.bbSegs(0, 5);
    const r = H.mkRenderer(H.helix(6), segs, {
        clipSlabOn: () => true,
        clipNear: -2,
        clipFar: 6,
        clipFadeWidth: () => 3.5,
    });
    H.log.length = 0;
    if (!H.G.render(r, r.ctx, 320, 240, segs.map(() => ({ r: 90, g: 150, b: 220 })))) {
        throw new Error('faded clip render failed');
    }
    if (!H.log.some((e) => e[0] === 'uniform1f' && e[1] && e[1].name === 'uClipFade' && e[2] === 3.5)) {
        throw new Error('uClipFade=3.5 was not uploaded from renderer.clipFadeWidth()');
    }
    H.G.releaseOwner(r);
    // it rides with the object, like the planes
    if (!/clipFade: this\.clipFade/.test(mol) || !/saved\.clipFade/.test(mol)) {
        throw new Error('the fade does not travel with the object');
    }
    // ...and there is a control for it
    const html = fs.readFileSync('index.html', 'utf8');
    if (html.indexOf('id="clipFadeSlider"') < 0) throw new Error('no Fade control');
    const app = L.app;
    if (!/setClipFade\(parseFloat\(fadeEl\.value\) \/ 100\)/.test(app)) {
        throw new Error('the Fade control is not wired to the renderer');
    }
    // the control is a percentage, the renderer a fraction, and a tenth is
    // where it starts
    if (!/id="clipFadeSlider" min="0" max="100" value="10"/.test(html)) {
        throw new Error('the Fade control is not a percentage starting at 10');
    }
    if (!/const CLIP_FADE_DEFAULT = 0\.1;/.test(mol)) {
        throw new Error('the renderer default fade moved');
    }
    // A SOFT EDGE NEEDS AN EDGE. Clip opens with the planes parked at the rest
    // state, where nothing is outside the slab - drag Fade there and the
    // picture cannot change, which reads as a broken control. It is disabled
    // until a plane is actually cutting, and re-checked on every knob move.
    if (!/function clipCuts\(\)/.test(app) || !/function syncFadeEnabled\(\)/.test(app)) {
        throw new Error('Fade is offered even where it can do nothing');
    }
    const cuts = app.slice(app.indexOf('function clipCuts()'),
        app.indexOf('function syncFadeEnabled()'));
    if (!/clipNear < view\.near/.test(cuts) || !/clipFar > view\.far/.test(cuts)) {
        throw new Error('"is anything being cut" is not measured against the view');
    }
    const pushAt = app.indexOf('const push = () => {');
    const pushBody = app.slice(pushAt, app.indexOf('\n    };', pushAt));
    if (!/syncFadeEnabled\(\)/.test(pushBody)) {
        throw new Error('moving a knob does not re-check whether Fade can act');
    }
});

t('the clip is one range control, and nothing is drawn over the picture', () => {
    // The box round the planes is gone: it was one more thing to read in the
    // viewport, and the two handles already say where the slab is.
    const mol = L.src;
    if (/_paintClipSlab|CLIP_NEAR_CSS/.test(mol)) {
        throw new Error('the clip still paints a box over the drawing');
    }
    const html = fs.readFileSync('index.html', 'utf8');
    // ONE track, TWO handles, which the CSS has to put on top of each other -
    // two separate sliders is what was confusing.
    const panel = html.slice(html.indexOf('id="clipPanel"'),
        html.indexOf('id="styleAppearanceContainer"'));
    for (const id of ['clipFar', 'clipNear', 'clipAutoButton']) {
        if (!panel.includes('id="' + id + '"')) {
            throw new Error('the clip panel has no ' + id);
        }
    }
    if (!/#clipRange input\[type=range\][^}]*position: absolute/.test(html)) {
        throw new Error('the two handles are not on one track');
    }
});

t('Auto fits the slab to the selection, and uncuts without one', () => {
    // A CUT IS WANTED AROUND SOMETHING. You pick a site and you want the rest
    // of the structure out of the way; doing that by hand means dragging two
    // knobs against a picture that changes as you drag, when the answer is
    // already known - the selection has a depth range in this view.
    const v = new Cls();
    const pos = [[0, 0, -30], [0, 0, 3], [0, 0, 5], [0, 0, 30]];
    v.coords = pos.map(([x, y, z]) => ({ x, y, z }));
    v.rotatedCoords = pos.map(([x, y, z]) => ({ x, y, z }));
    v._rotPending = false;
    v.lineWidth = 3;
    v.clipNear = 40; v.clipFar = -40;
    v.render = () => {};                  // setClipSlab repaints
    // the auto slab re-projects its centre every frame, so it needs a view
    v.viewerState = { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], center: null };
    v.objectsData = {}; v.currentObjectName = 'o';
    v.residueSelection = new Set([1, 2]);
    const slab = v.clipSlabForSelection();
    // the pad is half the line width to clear the drawn radius, and the rest
    // is context - 3 A at the default width
    if (Math.abs(slab.near - 8) > 1e-6 || Math.abs(slab.far - 0) > 1e-6) {
        throw new Error(`the slab is ${slab.far}..${slab.near}, not the selection's`
            + ' 3..5 with room to breathe');
    }
    // the two positions at +/-30 are outside it, which is the point
    if (v.clipAccepts && (v.setClipSlab(slab.near, slab.far), v.clipAccepts(30))) {
        throw new Error('the far end of the structure survived the auto slab');
    }
    // ...AND WITH NOTHING SELECTED IT IS THE REST STATE, which is the answer
    // the Reset button used to give: no selection, no context, and the only
    // sensible context-free slab is all of it.
    v.residueSelection = null;
    const rest = v.clipSlabForSelection();
    const base = v.clipSlabDefault();
    if (!rest || !base || Math.abs(rest.near - base.near) > 1e-6
        || Math.abs(rest.far - base.far) > 1e-6) {
        throw new Error('Auto with no selection is not the rest state, so'
            + ' replacing Reset with it took away the only way to uncut');
    }
    // ...and it asks the MASK, the same as Orient does: a hidden atom is not
    // part of what the view is being cut around. Hide the one at z = 5 and the
    // slab closes onto the one at z = 3.
    v.residueSelection = new Set([1, 2]);
    v.visiblePositions = new Set([0, 1, 3]);
    const half = v.clipSlabForSelection();
    if (Math.abs(half.near - 6) > 1e-6 || Math.abs(half.far - 0) > 1e-6) {
        throw new Error(`hiding half the selection left the slab at ${half.far}`
            + `..${half.near}, not closed onto what is still drawn`);
    }
    // THE THICKNESS IS THE SELECTION'S RADIUS, NOT ITS DEPTH IN THIS VIEW,
    // because the user is going to rotate. A site lying flat in the screen
    // plane has almost no depth: cut to that and a quarter turn stands it on
    // end and slices it in half. These two are 20 A apart ACROSS the screen
    // and at the same depth, so a depth-range slab would be 6 A thick (the pad
    // alone) and this one is 26.
    const flat = new Cls();
    const across = [[-10, 0, 0], [10, 0, 0], [0, 0, 25]];
    flat.coords = across.map(([x, y, z]) => ({ x, y, z }));
    flat.rotatedCoords = across.map(([x, y, z]) => ({ x, y, z }));
    flat._rotPending = false;
    flat.lineWidth = 3;
    flat.clipNear = 40; flat.clipFar = -40;
    flat.render = () => {};
    flat.viewerState = { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], center: null };
    flat.objectsData = {}; flat.currentObjectName = 'o';
    flat.residueSelection = new Set([0, 1]);
    // THE SLAB IS A DEPTH AND IT RE-FITS AS THE MODEL TURNS.
    //
    // This used to require the WORST CASE: a selection 20 A wide and flat to
    // the screen got a 26 A slab - its bounding radius doubled - so that
    // turning it edge-on could not cut it in half. The price was that the cut
    // never went far enough at any angle: measured on a trypsin pocket, a 3D
    // radius of 8.2 A against an actual depth of 4.2, so a 22 A slab on a 40 A
    // protein left three quarters of the model standing.
    //
    // The thickness follows the view instead. Flat to the screen, this
    // selection is 0 A deep and gets the pad and nothing else.
    flat.autoClip(new Set([0, 1]));
    const pad = 1.5 + 0.5 * flat.lineWidth;            // 3
    const faceOn = flat.clipNear - flat.clipFar;
    if (Math.abs(faceOn - 2 * pad) > 1e-6) {
        throw new Error(`a selection flat to the screen has no depth, so its`
            + ` slab should be the pad twice over (${2 * pad} A) - got`
            + ` ${faceOn.toFixed(1)}`);
    }
    // ...and turned edge-on, the SAME selection is 20 A deep, so the slab
    // opens to hold it. This is the half the old worst-case bought, and it is
    // bought here by recomputing rather than by over-cutting everywhere else.
    flat.viewerState.rotation = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]];
    flat._refreshAutoClip();
    const edgeOn = flat.clipNear - flat.clipFar;
    if (Math.abs(edgeOn - (20 + 2 * pad)) > 1e-6) {
        throw new Error(`turned edge-on the selection is 20 A deep and the slab`
            + ` must open to ${20 + 2 * pad} A - got ${edgeOn.toFixed(1)}, so`
            + ' it is not re-fitting and the selection is cut in half');
    }
    // ...AND BACK, which is the case that tells the two designs apart. Turned
    // edge-on this fixture is 20 A deep and its 3D radius is 10, so both a
    // fitted depth and a remembered radius give 26 - the numbers coincide and
    // the assertion above passes either way. Face-on they do not: fitted is
    // the pad twice over, remembered is still 26.
    flat.viewerState.rotation = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    flat._refreshAutoClip();
    const backAgain = flat.clipNear - flat.clipFar;
    if (Math.abs(backAgain - 2 * pad) > 1e-6) {
        throw new Error(`turned back face-on the slab must close to`
            + ` ${2 * pad} A again - got ${backAgain.toFixed(1)}, so the`
            + ' thickness is being carried rather than recomputed and the cut'
            + ' is as generous as it ever was');
    }
    // ...and nothing it was fitted to falls outside it, which is the point
    flat.viewerState.rotation = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]];
    flat._refreshAutoClip();
    for (const i of [0, 1]) {
        const z = -flat.coords[i].x;                   // the rotation above
        if (z > flat.clipNear || z < flat.clipFar) {
            throw new Error(`position ${i} is outside the slab that was fitted`
                + ' to it');
        }
    }
    // AND IT STAYS ON THE SELECTION THROUGH A ROTATION. A slab is camera space
    // and the site it was cut around is not, so turning the model moved one
    // and not the other: the cut slid off, and pressing Auto again gave a
    // different pair of planes at every angle because the depth of the thing
    // had changed underneath it.
    const spin = new Cls();
    const pts = [[0, 0, 0], [12, 0, 0]];       // the second is off to the side
    spin.coords = pts.map(([x, y, z]) => ({ x, y, z }));
    spin.rotatedCoords = pts.map(([x, y, z]) => ({ x, y, z }));
    spin._rotPending = false;
    spin.lineWidth = 3;
    spin.render = () => {};
    spin.objectsData = {}; spin.currentObjectName = 'o';
    spin.viewerState = { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], center: null };
    spin.residueSelection = new Set([1]);
    const first = spin.autoClip();
    // face on, the selected point is at z = 0, so the slab straddles zero
    if (Math.abs((first.near + first.far) / 2) > 1e-6) {
        throw new Error('the slab is not centred on the selection');
    }
    // ...now turn a quarter turn about y: the point swings to z = -12
    spin.viewerState.rotation = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]];
    spin._refreshAutoClip();
    if (Math.abs((spin.clipNear + spin.clipFar) / 2 + 12) > 1e-6) {
        throw new Error('after a quarter turn the slab sits at '
            + ((spin.clipNear + spin.clipFar) / 2).toFixed(1) + ', not on the'
            + ' selection at -12 - the cut has slid off the thing it was for');
    }
    // ...and the thickness never changed, because a radius does not rotate
    if (Math.abs((spin.clipNear - spin.clipFar) - (first.near - first.far)) > 1e-6) {
        throw new Error('the slab changed thickness on a rotation');
    }
    // A KNOB DRAGGED WINS. Any explicit set drops the tracking, or the next
    // frame would overwrite the answer the user just gave.
    spin.setClipSlab(5, -5);
    spin.viewerState.rotation = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    spin._refreshAutoClip();
    if (spin.clipNear !== 5 || spin.clipFar !== -5) {
        throw new Error('a hand-set slab was overwritten by the auto tracking');
    }
    // ...though a selection that is ENTIRELY hidden frames on itself anyway -
    // framingPositions' own guard, shared with Orient, and the alternative is
    // an Auto that silently uncuts because of something you hid earlier.
    v.visiblePositions = new Set([0, 3]);
    const allHidden = v.clipSlabForSelection();
    if (Math.abs(allHidden.near - 8) > 1e-6) {
        throw new Error('a fully hidden selection no longer frames on itself');
    }
});

t('a clip cuts the ink with the fills, and double-click still takes the chain', () => {
    // Behavioral check: render a 2D helix with and without a tight clip slab and
    // verify the slab actually drops stroke/fill ink calls (not just fills).
    const renderInkCount = (clipFn) => {
        const coords = [];
        for (let i = 0; i < 20; i++) {
            const th = i * 100 * Math.PI / 180;
            coords.push({ x: 2.3 * Math.cos(th), y: 2.3 * Math.sin(th), z: 1.5 * i });
        }
        const segs = [];
        for (let i = 0; i < 19; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1 });
        let strokes = 0;
        const ctx = {
            canvas: { width: 400, height: 400 }, lineWidth: 1, lineJoin: 'round', lineCap: 'butt',
            miterLimit: 10, globalAlpha: 1, globalCompositeOperation: 'source-over',
            fillStyle: '#000', strokeStyle: '#000',
            beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, fill() {},
            stroke() { strokes++; },
            createLinearGradient() { return { addColorStop() {} }; },
        };
        const r = {
            coords, rotatedCoords: coords, segmentIndices: segs,
            positionTypes: new Array(20).fill('P'), positionNames: new Array(20).fill('ALA'),
            _viewportScale: () => 8, _viewHalfSpan: () => 30,
            viewerState: { extent: 30, zoom: 1, ortho: 1, focalLength: 100 },
            objectsData: { obj: { maxExtent: 30 } }, currentObjectName: 'obj', currentFrame: 0,
            lineWidth: 3.0, visibilityMask: null, outlineMode: 'on', relativeOutlineWidth: 3,
            shadowEnabled: false, cartoonShade: 0, colorMode: 'chain',
            screenFrameId: 0, screenX: new Float64Array(20), screenY: new Float64Array(20),
            screenRadius: new Float64Array(20), screenValid: new Uint8Array(20),
            _calculateSegmentWidthMultiplier: () => 1,
            clipSlabOn: () => !!clipFn,
            clipAccepts: clipFn || (() => true),
            clipCoverage: clipFn ? ((z) => (clipFn(z) ? 1 : 0)) : (() => 1),
        };
        global.window.py2dmolCartoon.render(r, ctx, 400, 400, segs.map(() => ({ r: 100, g: 140, b: 220 })));
        return strokes;
    };
    const fullStrokes = renderInkCount(null);
    const clippedStrokes = renderInkCount((z) => z < 10);
    if (!(fullStrokes > 0 && clippedStrokes < fullStrokes)) {
        throw new Error(`2D ink pass ignored clip slab (full=${fullStrokes}, clipped=${clippedStrokes})`);
    }
    // A DOUBLE CLICK IS A BULK OPERATION ON A NAME. The pick that precedes it
    // still has to land on something visible; the chain it widens to does not
    // stop at the near plane.
    const mol = L.src;
    const at = mol.indexOf('for (let k = 0; k < this.chains.length; k++) {');
    if (at < 0) throw new Error('the dblclick chain union moved');
    const body = mol.slice(at, mol.indexOf('}', mol.indexOf('next.add(k)', at)));
    if (/_pickable/.test(body)) {
        throw new Error('double-click drops the clipped part of the chain');
    }
    // ...while the single click still refuses what the slab cut
    if (!/_pickable\(i\)|return !c \|\| this\.clipAccepts\(c\.z\)/.test(mol)) {
        throw new Error('_pickable is gone, so a click can land on a cut residue');
    }
});

t('the nucleic trace is smoothed, and everything nucleic reads the same trace', () => {
    // A C4' TRACE IS NOT A CURVE. The atom sits one bond out from the base and
    // the sugar pucker swings it about the glycosidic axis, so everything the
    // drawing infers from the local screw inherits the wobble. Measured on
    // 1BNA, the angle between consecutive predicted base normals - about 12
    // degrees on real stacked bases:
    //
    //     raw C4'             46.2 +/- 55.2   (the spread IS the wave)
    //     smoothed (this)     12.0 +/-  5.5
    //     a C1' trace         28.4 +/- 16.7
    //     a P trace           worst of the three off an ideal helix
    const cart = L.cartoon;
    if (!/function smoothNucleicTrace\(/.test(cart)) {
        throw new Error('the nucleic trace is drawn raw again');
    }
    // TAUBIN, NOT A PLAIN AVERAGE: averaging shrinks a curve - two Laplacian
    // passes pulled a duplex in 6% and moved every point 1.18 A, which cost a
    // tenth of the ribbon's ink and rounded off a tRNA's turns.
    const steps = cart.match(/const NA_SMOOTH_STEPS = \[([^\]]+)\]/);
    if (!steps) throw new Error('no smoothing schedule');
    const seq = steps[1].split(',').map((x) => Number(x.trim()));
    if (!(seq.length >= 2 && seq.some((x) => x > 0) && seq.some((x) => x < 0))) {
        throw new Error('the schedule is not a shrink-then-unshrink pair: ' + steps[1]);
    }
    if (Math.abs(seq.reduce((a, b) => a + b, 0)) > 0.2) {
        throw new Error('the passes do not cancel, so the trace shrinks');
    }
    // ONE ARRAY FOR EVERYTHING NUCLEIC, or the plates are left behind by their
    // own rail - which is why the strand-flattening pass is protein-only.
    for (const use of ['const baseFramesRot = hasNA \\? predictBaseFrames\\(\\s*\\n\\s*naPos,',
        'const basePos = _rdProjectSheets\\(sheet, sheetProject, naPos,', 'const atRaw = \\(i\\) => naPos\\[i\\];',
        'const u = naPos\\[k\\], v = naPos\\[q\\];']) {
        if (!new RegExp(use).test(cart)) {
            throw new Error('something nucleic still reads the raw trace: ' + use);
        }
    }
    // ...and the base ATOMS ride along, or the sugar detaches from the ribbon
    // by the distance the trace moved
    if (!/out\[idx\] = \{ x: p\.x \+ \(d\.x - r\.x\)/.test(cart)) {
        throw new Error('appended base atoms do not follow their trace');
    }
    // ...and it is switchable, for the next person comparing
    if (!/renderer\.naSmooth !== false/.test(cart)) {
        throw new Error('there is no way to turn the smoothing off');
    }
    const gpu = readPaintGL();
    if (!/naSmooth === false \? 'naraw' : 'nasmooth'/.test(gpu)) {
        throw new Error('the GPU mesh signature ignores the smoothing, so'
            + ' switching it would repaint a mesh built the other way');
    }
});

t('the selection band holds its proportion at every size', () => {
    // THE BAND STOPPED TRACKING WHATEVER GOT BIG ON SCREEN. Its margin is
    // proportional - 1.3 x the drawn radius, which is what makes a highlight
    // look the same at every zoom - but the ceiling on it was a flat 14 px. A
    // ribbon is 2-7 px and never reached it, so the rule looked right; zoom in,
    // or mark a metal (27 px at zoom 4 against a helix's 7), and the margin is
    // held at 14 while the thing keeps growing, so the band tightens onto it.
    // Reported as the highlight not tracking the zoom. It was not the zoom, it
    // was the size on screen - which is exactly what a flat pixel clamp cannot
    // follow, at either end.
    // the shipped rule itself, lifted with the rest of the module (see the top)
    const bandFor = global.selectionBandFor;
    // ...the proportion it exists to hold, which is 1 + the gain as a radius.
    // TAKEN FROM THE SHIPPED CONSTANT, not written out: the gain is a matter
    // of taste and has been changed once already (1.3 for a translucent band,
    // 1.0 once the band became a ring, which reads at its inner edge). What is
    // not a matter of taste is that the band is a PROPORTION at every size,
    // and that is what this asks.
    const want = 1 + SELECTION_HALO_GAIN;
    for (const rad of [2, 3.5, 5.4, 7, 10, 13]) {
        const ratio = bandFor(rad, 1) / 2 / rad;
        if (Math.abs(ratio - want) > 0.02) {
            throw new Error(`a mark of ${rad} px gets a band ${ratio.toFixed(2)}x its`
                + ` radius, not the ${want}x the gain asks for`);
        }
    }
    // ...at EVERY size, including the big ones. There is no ceiling: a band
    // around a big thing is big, and a bound on it is the point where the
    // highlight stops following what it marks.
    for (const rad of [20, 27, 50, 200]) {
        const ratio = bandFor(rad, 1) / 2 / rad;
        if (Math.abs(ratio - want) > 0.02) {
            throw new Error(`a mark of ${rad} px gets ${ratio.toFixed(2)}x its radius`
                + ' - something is bounding the band again, and that is where it'
                + ' stops tracking');
        }
    }
    // ...AND WHERE THE THING HAS A SIZE OF ITS OWN, the margin comes from the
    // VIEW rather than from the thing. A zinc's ball is 6.89 px where an
    // ordinary residue measures 1.86, so a margin taken from the ball's own
    // radius put a ring around the metal three and a half times the ring
    // around the chain beside it - reported as the highlight starting out too
    // large and then not keeping pace. The ring is a pen: same width on
    // everything, and it follows the zoom because the residue radius does.
    for (const rad of [5, 10, 27]) {
        const margin = bandFor(rad, 1, 1.86) / 2 - rad;
        const wantMargin = SELECTION_HALO_GAIN * 1.86;
        if (Math.abs(margin - wantMargin) > 0.01) {
            throw new Error(`a mark of ${rad} px sticks out by ${margin.toFixed(2)} px,`
                + ` not the ${wantMargin.toFixed(2)} the view asks for - the margin`
                + ' is being taken from the mark again');
        }
    }
    // ...and a SMALL one is not given a band out of proportion either: the
    // floor is on the whole band, not added to the margin, so it binds only
    // where the mark is genuinely sub-pixel. A 1.7 px zinc used to get 4.2 px
    // (2.5x) and now gets its proportion, whatever the gain says that is.
    const small = bandFor(1.7, 1) / 2 / 1.7;
    if (Math.abs(small - want) > 0.02) {
        throw new Error(`a 1.7 px mark gets ${small.toFixed(2)}x its radius`);
    }
    // ...and the floor still marks a hairline
    if (bandFor(0.4, 1) / 2 < 2.5) throw new Error('a hairline gets no band at all');
});

t('every projection sizes a position through the same rule', () => {
    // FOUR PROJECTIONS fill screenRadius - the 2D pass at the end of its
    // render, the GPU's projectPositions, _projectForPicking, and the older
    // per-position projectPosition - and each used to size a position itself.
    // They agreed for as long as everything was a segment of something. A lone
    // atom is not: it is drawn as a ball of its element's van der Waals radius,
    // and the selection band over a zinc came out of the width of a BOND,
    // sitting inside the metal it was marking. Two of the four were fixed
    // before anyone noticed the other two were writing the same array.
    // ...across every file that draws. The cartoon list comes from lift.js
    // because it is two files now - the geometry and the 2D painter - and the
    // write this is counting moved into the second one.
    const files = [...L.SOURCES,
        ...L.CARTOON,
        'src/cartoon/paintgl_progs.js',
        'src/cartoon/paintgl_scene.js',
        'src/cartoon/paintgl_draw.js',
        'src/cartoon/paintgl_cache.js',
        'src/cartoon/paintgl.js'];
    let writes = 0;
    for (const f of files) {
        const lines = readNamed(f).split('\n');
        for (let i = 0; i < lines.length; i++) {
            if (!/screenRadius\[[^\]]+\]\s*=/.test(lines[i])) continue;
            writes++;
            const near = lines.slice(Math.max(0, i - 8), i + 3).join('\n');
            if (!near.includes('_positionRadiiPx')) {
                throw new Error(`${f}:${i + 1} sizes a position without the shared`
                    + ' rule - a fifth copy of it, and the one that will be wrong'
                    + ' about whatever is drawn at a size it does not know');
            }
        }
    }
    if (writes < 3) throw new Error('found only ' + writes + ' projections - regex stale');
    // ...and the rule itself: exact for a lone atom, the old estimate otherwise
    const mol = L.src;
    const at = mol.indexOf('_positionRadiiPx(i, base, wm, pe, scale) {');
    if (at < 0) throw new Error('no shared rule to share');
    const body = mol.slice(at, mol.indexOf('\n        }', at));
    if (!/loneAtomRadiusA/.test(body) || !/SELECTION_HALO_RADIUS_FRAC/.test(body)) {
        throw new Error('the rule no longer covers both kinds of position');
    }
    // the band measures off the DRAWN radius, and nothing else
    if (!/screenDrawRadius/.test(mol.slice(mol.indexOf('_paintSelectionHalo')))) {
        throw new Error('the selection band is back to guessing from the click target');
    }
});

t('the header is the title alone, and the page buttons keep quiet', () => {
    // The title and a strapline were two stacked blocks with their own margins
    // - 73 px of page for a word and a sentence, above a panel that is three
    // lines itself. The line said "Upload a PDB/CIF file, or fetch by PDB or
    // UniProt ID", which describes the two controls directly beneath it: a box
    // whose placeholder is an ID, and a button that says Upload.
    const html = fs.readFileSync('index.html', 'utf8');
    const head = html.indexOf('class="page-head"');
    if (head < 0) throw new Error('the header block is gone');
    const block = html.slice(head, html.indexOf('id="upload-options-container"'));
    if (!/<h1>/.test(block)) throw new Error('the header lost its title');
    if (/<p>/.test(block)) {
        throw new Error('the strapline is back - it describes the two controls'
            + ' directly under it');
    }
    const css = fs.readFileSync('src/app/style.css', 'utf8');
    const rule = css.slice(css.indexOf('.page-head {'), css.indexOf('.page-head h1'));
    // SAVE, CLEAR ALL AND GPU ARE POSITIONED ABSOLUTELY against the same
    // container, so nothing pushes the header out of their way: a title long
    // enough would run underneath them. The padding is what reserves the
    // space, and it is the kind of thing a later tidy-up removes as unused.
    if (!/padding-right:\s*\d+px/.test(rule)) {
        throw new Error('the header reserves no room for the button cluster'
            + ' pinned to its top right');
    }
    // ...AND THOSE THREE ARE SMALLER AND QUIETER THAN THE PANEL'S. They stand
    // there for the whole session while Fetch and Upload are used once, so at
    // equal weight the standing three take the eye first - and the first thing
    // to do on this page is load something. Measured: 28 px at 12 px type and
    // 0.72 opacity, against 36 px at 14 px and full.
    if (!/class="page-actions"/.test(html)) {
        throw new Error('the page-level buttons are no longer marked as such');
    }
    const act = css.slice(css.indexOf('.page-actions .btn,'));
    const size = act.slice(0, 600);
    if (!/--btn-height-small/.test(size)) {
        throw new Error('the page buttons are full height again');
    }
    // OUTLINED, NOT FADED. Fading was the first attempt and it was the wrong
    // instrument: a faded red is a red that looks broken. White ground,
    // coloured letters, coloured border - a lighter weight rather than a
    // weaker version of the same thing.
    if (!/border:\s*1px solid currentColor/.test(size)
        || !/background:\s*#fff/.test(size)) {
        throw new Error('the page buttons are filled again rather than outlined');
    }
    if (/opacity:\s*0\.\d/.test(act.slice(0, 900))) {
        throw new Error('the page buttons are faded again - a faded red reads'
            + ' as a broken button, not as a quiet one');
    }
    // ONE RULE FOR ALL THREE, because their skins are different elements: two
    // buttons and a label wrapping a checkbox. Listed apart, they drift - the
    // label kept its own height and sat 4 px above its neighbours.
    if (!/\.page-actions \.btn-toggle-global \{[^}]*--btn-height-small/.test(css)) {
        throw new Error('the GPU label is not held to the same height as the'
            + ' two buttons beside it, so it will not sit on their line');
    }
    for (const id of ['#saveStateButton', '#clearAllButton']) {
        if (!new RegExp('\\.page-actions ' + id + ' \\{ color:').test(css)) {
            throw new Error(id + ' has no colour of its own, so the outline'
                + ' stops saying which button it is');
        }
    }
    // ...and the load button says what it does. "Files" named the things
    // rather than the action, beside a Fetch that names an action.
    if (!/id="upload-button"[\s\S]{0,200}<span>Upload<\/span>/.test(html)) {
        throw new Error('the upload button does not say Upload');
    }
});

t('the fetch panel folds its options away, in groups', () => {
    // It was a two-column table: an ID box on the left, seven switches
    // standing open on the right, and the examples squeezed into half a column
    // where the fourth wrapped onto a second row. The options are DEFAULTS -
    // almost nobody changes them - so the layout was sized by its least used
    // part. Measured: the panel was 189 px tall and is 78 with the options
    // folded, and the four examples went from two rows to one.
    const html = fs.readFileSync('index.html', 'utf8');
    const at = html.indexOf('class="fetch-panel"');
    if (at < 0) throw new Error('the fetch panel is gone');
    const panel = html.slice(at, html.indexOf('id="status-message"'));
    // EVERY CONTROL SURVIVED THE MOVE. Losing one to a rewrite is silent: the
    // option simply stops being settable and the default stands for ever.
    for (const id of ['fetch-id', 'fetch-btn', 'upload-button', 'file-upload',
        'loadAsFramesCheckbox', 'alignFramesCheckbox', 'alignChainInput',
        'loadPAECheckbox', 'loadMSACheckbox', 'biounitCheckbox',
        'loadLigandsCheckbox', 'filterAdditivesCheckbox']) {
        if (!panel.includes('id="' + id + '"')) {
            throw new Error('the redesign dropped ' + id);
        }
    }
    // ...folded away, and the button says so to a screen reader as well as in
    // its caret
    const opts = panel.indexOf('id="fetchOptions"');
    if (opts < 0 || !/id="fetchOptions"[^>]*hidden/.test(panel)) {
        throw new Error('the options are not hidden to start with');
    }
    if (!/id="fetchOptionsButton"[\s\S]{0,200}aria-controls="fetchOptions"/.test(panel)) {
        throw new Error('the Options button does not name what it opens');
    }
    const css = fs.readFileSync('src/app/style.css', 'utf8');
    if (!/\.fetch-options\[hidden\]\s*\{\s*display:\s*none\s*!important/.test(css)) {
        throw new Error('[hidden] is a UA rule and display:flex outranks it -'
            + ' the options would stand open however the flag is set');
    }
    // THE EXAMPLES ARE A SET AND READ AS ONE ON ONE LINE, which is what giving
    // the row the whole width was for. nowrap keeps it that way when a fifth
    // is added - deliberately, so that becomes a decision about width.
    if (!/\.fetch-examples\s*\{[^}]*flex-wrap:\s*nowrap/.test(css)) {
        throw new Error('the examples row can wrap again');
    }
    // ...AND THE OPTIONS ARE GROUPED BY WHAT THEY ASK. Which question a switch
    // belongs to is not obvious from its name: Align chain is about frames,
    // Filter Additives is about what the file contains.
    const groups = (panel.match(/class="fetch-option-group"/g) || []).length;
    if (groups < 3) throw new Error('the options are one flat list again');
    for (const [title, first] of [['Frames', 'loadAsFramesCheckbox'],
        ['Structure', 'biounitCheckbox'], ['Alongside', 'loadPAECheckbox']]) {
        const g = panel.indexOf('>' + title + '<');
        if (g < 0) throw new Error('no ' + title + ' group');
        const next = panel.indexOf('class="fetch-option-group"', g);
        const body = panel.slice(g, next < 0 ? panel.length : next);
        if (!body.includes(first)) {
            throw new Error(`${first} is not in the ${title} group`);
        }
    }
});

t('what the crystal was grown in is filtered, and the two lists agree', () => {
    // A BUFFER SALT IS A REAL RESIDUE AND NOT PART OF THE MOLECULE. Dropped at
    // the atom list, before anything downstream sees it, so a sulfate does not
    // arrive with the same weight as the one ligand that matters.
    const sandbox = { window: {}, console, document: {}, TextDecoder, TextEncoder };
    sandbox.window.window = sandbox.window;
    require('vm').createContext(sandbox);
    require('vm').runInContext(L.utils, sandbox,
        { filename: 'utils' });
    const js = sandbox.window.CRYSTAL_ADDITIVES;
    if (!js || !js.size) throw new Error('src/io/parse.js exports no additive list');
    // the obvious ones go...
    for (const code of ['SO4', 'GOL', 'EDO', 'MPD', 'TRS', 'ACT', 'DMS', 'NA', 'CL']) {
        if (!js.has(code)) throw new Error(code + ' is not filtered');
    }
    // ...AND THE BORDERLINE ONES STAY, which is the part worth pinning. Each of
    // these is on somebody's additive list and each is sometimes the point:
    // phosphate is half of biochemistry, bicarbonate is a photosystem II
    // cofactor, spermine is real DNA chemistry, a detergent in a porin sits
    // where the membrane lipid would, and a metal is structural far more often
    // than not. Hiding a real cofactor is worse than showing a sulfate.
    for (const code of ['PO4', 'BCT', 'SPM', 'C8E', 'ZN', 'MG', 'MN', 'FE', 'CA',
        'HEM', 'HEC', 'NAG', 'ATP', 'ADP', 'GTP', 'NAD', 'FAD', 'SAM']) {
        if (js.has(code)) {
            throw new Error(code + ' is being filtered out as an additive - it is'
                + ' the kind of thing people open a structure to look at');
        }
    }
    // THE PYTHON COPY MUST MATCH. A structure opened in the notebook and the
    // same one dropped on the web page cannot disagree about what is in it.
    const py = fs.readFileSync('py2Dmol/viewer.py', 'utf8');
    const at = py.indexOf('CRYSTAL_ADDITIVES = {');
    if (at < 0) throw new Error('py2Dmol/viewer.py has no additive list');
    const block = py.slice(at, py.indexOf('\n}', at));
    const pyCodes = new Set((block.match(/'([A-Z0-9]{1,3})'/g) || [])
        .map((q) => q.slice(1, -1)));
    for (const code of js) {
        if (!pyCodes.has(code)) throw new Error('viewer.py is missing ' + code);
    }
    for (const code of pyCodes) {
        if (!js.has(code)) throw new Error('src/io/parse.js is missing ' + code);
    }
    // ...and the filter runs on the atom list, behind a switch
    const app = L.app;
    if (!/maybeFilterLigands\(maybeFilterAdditives\(/.test(app)) {
        throw new Error('the additive filter is not in the load path');
    }
    if (!/filterAdditives === false\) return atoms/.test(app)) {
        throw new Error('there is no way to switch the filter off, and a list of'
            + ' codes is a judgement that has to be escapable');
    }

    // A METAL IS JUDGED BY HOW MANY OF IT THERE ARE. One magnesium is an
    // active site and 4UG0's 239 are the mortar a ribosome is built with, so
    // the same code is kept in one structure and dropped in another. Run the
    // shipped function over both cases rather than reading it.
    const at2 = app.indexOf('function maybeFilterAdditives(');
    let d2 = 0; let k2 = app.indexOf('{', at2);
    for (; k2 < app.length; k2++) {
        if (app[k2] === '{') d2++; else if (app[k2] === '}' && !--d2) break;
    }
    // eslint-disable-next-line no-new-func
    const f2 = new Function('window',
        app.slice(at2, k2 + 1) + '; return maybeFilterAdditives;')(
        { viewerConfig: { ui: {} }, CRYSTAL_ADDITIVES: js,
            CROWD_ION_COUNT: sandbox.window.CROWD_ION_COUNT });
    const ion = (code, seq) => ({ record: 'HETATM', resName: code, chain: 'A',
        resSeq: seq, x: 0, y: 0, z: 0 });
    const ribosome = [];
    for (let i = 0; i < 239; i++) ribosome.push(ion('MG', i));
    for (let i = 0; i < 6; i++) ribosome.push(ion('ZN', 1000 + i));
    const left = f2(ribosome);
    if (left.some((a) => a.resName === 'MG')) {
        throw new Error('239 magnesiums came through - a ribosome opens as a'
            + ' cloud of ions with the structure somewhere behind them');
    }
    if (left.filter((a) => a.resName === 'ZN').length !== 6) {
        throw new Error('the six zincs went with them');
    }
    // ...while a handful of the SAME code stays: 9FOG's 4 magnesiums are sites
    const site = [ion('MG', 1), ion('MG', 2), ion('MG', 3), ion('MG', 4)];
    if (f2(site).length !== 4) {
        throw new Error('four magnesiums are an active site, not scenery');
    }
    // ...and a crowd of something with real atoms in it is the subject, not
    // scenery: a photosystem has 60 chlorophylls of 65 atoms each
    const chlorophylls = [];
    for (let i = 0; i < 60; i++) {
        for (let j = 0; j < 65; j++) {
            chlorophylls.push(Object.assign(ion('CLA', i), { atomName: 'C' + j }));
        }
    }
    if (f2(chlorophylls).length !== chlorophylls.length) {
        throw new Error('the chlorophylls were filtered as a crowd of ions');
    }
    // ...and the threshold is the same number on both sides
    const pyCrowd = /CROWD_ION_COUNT = (\d+)/.exec(py);
    if (!pyCrowd || +pyCrowd[1] !== sandbox.window.CROWD_ION_COUNT) {
        throw new Error('the crowd threshold differs between the two parsers');
    }
});

};

if (require.main === module) {
    module.exports();
    const { pass, fail } = require('../lib/lifted.js').getCounts();
    console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
    process.exit(fail ? 1 : 0);
}
