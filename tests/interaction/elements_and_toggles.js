// Interaction suite: elements_and_toggles
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, t, eq } = require('../lib/lifted.js');
const { cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer } = require('../lib/interaction_helpers.js');

module.exports = function run() {
// BASES ARE PER NUCLEOTIDE NOW, chosen from the selection like side chains
// rather than by one global checkbox.
//
// THE DEFAULT RUNS THE OPPOSITE WAY from side chains, and that asymmetry is the
// whole risk in this feature. Side chains: null means NONE, because they have
// always been off until asked for. Bases: null means ALL, because a duplex has
// always been drawn with its rungs and an object nobody has touched has to keep
// them. An EMPTY set is therefore meaningful - it says every plate was hidden -
// and is not the same as null.

t('the Bases row is offered only where there are nucleotides', () => {
    const v = baseViewer(['P', 'P', 'D', 'R', 'L']);
    if (v.hasBasesFor([0, 1])) throw new Error('offered for a protein selection');
    if (v.hasBasesFor([4])) throw new Error('offered for a ligand');
    if (!v.hasBasesFor([2])) throw new Error('not offered for DNA');
    if (!v.hasBasesFor([3])) throw new Error('not offered for RNA');
    if (!v.hasBasesFor([0, 3])) throw new Error('not offered for a mixed selection');
});

t('hiding a base starts from ALL of them, not from none', () => {
    const v = baseViewer(['D', 'D', 'D', 'P']);
    // untouched: no set at all, which the renderer reads as every base showing
    if (v.objectsData.obj.bases) throw new Error('a set existed before anything asked');
    if (!v.setBasesFor([1], false)) throw new Error('hiding one base changed nothing');
    const b = v.objectsData.obj.bases;
    if (!(b instanceof Set)) throw new Error('no set was materialised');
    // the point: hiding ONE leaves the other two showing. Materialising an
    // empty set instead would hide everything but the ones later added, which
    // is the reverse of what the button says.
    if (b.has(1)) throw new Error('the hidden base is still in the set');
    if (!b.has(0) || !b.has(2)) {
        throw new Error('hiding one base hid the others too - the set was'
            + ' materialised empty instead of full');
    }
    if (b.has(3)) throw new Error('a protein residue was added to the base set');
    // 🔴 AND IT SAID SO. A plate is a face, so the resident mesh that still
    // carries it is wrong the moment this returns - and the station fast path
    // will happily rewrite positions into it rather than rebuild, which is
    // exactly how 1YNE came back as two spheres and a handful of stray lines.
    if (!v.invalidated || !v.reloaded) {
        throw new Error('changing the bases did not invalidate the drawing:'
            + ` ${v.invalidated} invalidations, ${v.reloaded} reloads`);
    }
    // ...and a call that changes NOTHING must not pay for a rebuild
    const before = v.reloaded;
    v.setBasesFor([1], false);
    if (v.reloaded !== before) {
        throw new Error('hiding an already-hidden base rebuilt the drawing');
    }
});

t('hiding every base leaves an empty set, not a missing one', () => {
    const v = baseViewer(['D', 'R']);
    v.setBasesFor([0, 1], false);
    const b = v.objectsData.obj.bases;
    if (!(b instanceof Set) || b.size !== 0) {
        throw new Error('hiding everything did not leave an empty set - absent'
            + ' would read as "all showing", the opposite of what was asked');
    }
    // and showing one again brings back exactly one
    if (!v.setBasesFor([0], true)) throw new Error('showing a base changed nothing');
    if (v.objectsData.obj.bases.size !== 1) {
        throw new Error('showing one base after hiding all gave '
            + v.objectsData.obj.bases.size);
    }
});

t('setBasesFor reports whether anything actually changed', () => {
    const v = baseViewer(['D', 'D']);
    if (v.setBasesFor([0], true)) {
        throw new Error('showing an already-shown base reported a change, so'
            + ' every click would force a redraw');
    }
    if (v.setBasesFor([], false)) throw new Error('an empty selection reported a change');
    const w = baseViewer(['P']);
    if (w.setBasesFor([0], false)) {
        throw new Error('hiding the base of a protein residue reported a change');
    }
    // ...and SHOWING one must not add it either. Without the type filter this
    // is the case that slips through: hiding a non-base is a no-op anyway
    // (it was never in the set), so only the show direction proves the filter
    // is there.
    const x = baseViewer(['P', 'D']);
    x.setBasesFor([0], true);
    const xb = x.objectsData.obj.bases;
    if (xb && xb.has(0)) {
        throw new Error('a protein residue was added to the base set - the'
            + ' position-type filter is gone, so Show would claim to give a'
            + ' base plate to something that has no base');
    }
});

// The renderer must read the set, and must read ABSENT as all - otherwise every
// nucleic structure ever saved comes back with no rungs.
t('the renderer draws every base until a selection says otherwise', () => {
    // Behavioral check: render a paired synthetic DNA duplex with bases absent (all),
    // empty Set (none), and one strand only (half of each pair), counting fill calls.
    const makeDuplex = (bases) => {
        const nPairs = 8;
        const coords = [];
        const names = [];
        const types = [];
        const segs = [];
        for (let i = 0; i < nPairs; i++) {
            const ang = i * 36 * Math.PI / 180;
            const z = i * 3.4;
            coords.push({ x: 9.0 * Math.cos(ang), y: 9.0 * Math.sin(ang), z });
            names.push('DA'); types.push('D');
            if (i > 0) segs.push({ type: 'D', idx1: i - 1, idx2: i });
        }
        for (let i = 0; i < nPairs; i++) {
            const ang = (nPairs - 1 - i) * 36 * Math.PI / 180 + Math.PI;
            const z = (nPairs - 1 - i) * 3.4;
            coords.push({ x: 9.0 * Math.cos(ang), y: 9.0 * Math.sin(ang), z });
            names.push('DT'); types.push('D');
            if (i > 0) segs.push({ type: 'D', idx1: nPairs + i - 1, idx2: nPairs + i });
        }
        const pairs = {};
        for (let i = 0; i < nPairs; i++) {
            pairs[i] = 2 * nPairs - 1 - i;
            pairs[2 * nPairs - 1 - i] = i;
        }
        let fills = 0;
        const ctx = {
            canvas: { width: 400, height: 400 }, lineWidth: 1, lineJoin: 'round', lineCap: 'butt',
            miterLimit: 10, globalAlpha: 1, globalCompositeOperation: 'source-over',
            fillStyle: '#000', strokeStyle: '#000',
            beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {},
            fill() { fills++; }, stroke() {},
            createLinearGradient() { return { addColorStop() {} }; },
        };
        const obj = { maxExtent: 30, pairs };
        if (bases !== undefined) obj.bases = bases;
        const r = {
            coords, rotatedCoords: coords, segmentIndices: segs,
            positionTypes: types, positionNames: names,
            _viewportScale: () => 8, _viewHalfSpan: () => 30,
            viewerState: { extent: 30, zoom: 1, ortho: 1, focalLength: 100 },
            objectsData: { obj }, currentObjectName: 'obj', currentFrame: 0,
            lineWidth: 3.0, visibilityMask: null, outlineMode: 'on', relativeOutlineWidth: 3,
            shadowEnabled: false, cartoonShade: 0, cartoonBasePlates: true, colorMode: 'chain',
            screenFrameId: 0, screenX: new Float64Array(coords.length), screenY: new Float64Array(coords.length),
            screenRadius: new Float64Array(coords.length), screenValid: new Uint8Array(coords.length),
            _calculateSegmentWidthMultiplier: () => 1,
        };
        global.window.py2dmolCartoon.render(r, ctx, 400, 400, segs.map(() => ({ r: 100, g: 140, b: 220 })));
        return fills;
    };
    const allFills = makeDuplex(undefined);
    const noneFills = makeDuplex(new Set());
    const strandAFills = makeDuplex(new Set([0, 1, 2, 3, 4, 5, 6, 7]));
    if (!(allFills > strandAFills && strandAFills > noneFills)) {
        throw new Error(`expected all (${allFills}) > strandA (${strandAFills}) > none (${noneFills}) for base plates`);
    }
});

t('the global Bases checkbox is gone from the style panel', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    if (/id="basePlatesCheckbox"/.test(html)) {
        throw new Error('index.html still has the global Bases checkbox - it'
            + ' moved to the selection tools');
    }
    // ...and the plate is offered where it belongs: as one of the side-chain
    // modes on the selection panel, not as a row of its own
    // ...as one of the side-chain row's three buttons, rather than a row or a
    // modifier switch of its own
    if (!L.selectionItems().sidechainPlateButton) {
        throw new Error('the selection tools cannot draw a base plate');
    }
});


// THE TOGGLE BUTTONS ARE ONE BLOCK, in two rows of three:
//
//     Smooth   Arrows   Cyclic
//     Colorblind  Dark  Draw
//
// Smooth and Arrows used to sit up among the sliders and Cyclic was in the
// FETCH panel, where it read as something that had to be decided before the
// file arrived - it is not: it is a question about the structure that can be
// asked at any time. Three cells per row is also what makes the two line up.
t('the style toggles are one flow, and each style reads as whole lines', () => {
    // ONE ROW OF THE TABLE IS ONE WRAPPING FLOW. The panel is data now, so
    // "are these in the same container" is a question about the table rather
    // than about how many <div>s a page happened to write.
    const rows = L.panelRows();
    const rowOf = (id) => rows.findIndex((r) => r.some((i) => i.id === id));
    const at = (id) => {
        const r = rowOf(id);
        return r < 0 ? -1 : r * 100 + rows[r].findIndex((i) => i.id === id);
    };
    // THE ORDER IS THE LAYOUT. The toggles are one wrapping container of
    // third-width cells, so a cell belonging to the other style collapses and
    // the rest pack themselves - which only reads as whole lines if the
    // cartoon-only three come first: cartoon gets Smooth/Arrows/Draw then
    // Colorblind/Dark/Cyclic, and tube - which hides those three - gets
    // Colorblind/Dark/Cyclic on one line. Hand-made rows left tube with Cyclic
    // alone on one line and Colorblind/Dark on the next.
    const ids = ['smoothCheckbox', 'arrowsCheckbox', 'drawCheckbox',
        'colorblindCheckbox', 'darkCheckbox', 'cyclicCheckbox'];
    const pos = ids.map(at);
    ids.forEach((id, k) => {
        if (pos[k] < 0) throw new Error(id + ' is gone from the panel table');
    });
    for (let k = 1; k < pos.length; k++) {
        if (pos[k] < pos[k - 1]) {
            throw new Error('the toggles are out of order at ' + ids[k]
                + ': expected ' + ids.join(', '));
        }
    }
    // ...ONE row, not two: every one of them in the same flow
    if (new Set(ids.map(rowOf)).size !== 1) {
        throw new Error('the toggles are split across rows again, so hiding a'
            + ' cartoon-only one leaves a gap instead of closing up');
    }
    // ...and the sliders are one flow too, which is what puts Shadow beside
    // Ortho in tube
    const sliders = ['pencilSlider', 'shadowSlider', 'outlineTintSlider',
        'detailSlider', 'orthoSlider'].map(at);
    if (new Set(['pencilSlider', 'shadowSlider', 'outlineTintSlider',
        'detailSlider', 'orthoSlider'].map(rowOf)).size !== 1) {
        throw new Error('Shadow and Ortho are in different rows, so tube shows'
            + ' each of them alone on a line');
    }
});

// BOTH DEFAULT TO THE GPU. The Python viewer held out while the GPU only drove
// the cartoon; it drives the tube too now, so the conservative default was
// costing a notebook the same 1,813 ms -> 455 on a capsid's first render, and
// 840 ms -> 26 on every frame after it, that the page already had.
//
// Safe in both because it is only ever a REQUEST: the control removes itself
// when WebGL2 is absent, the renderer falls back to the 2D path for anything
// the GPU declines, and PNG/SVG export goes through 2D whatever it says.
t('the CA-CB bond is as thick as the rest of the side chain', () => {
    // The bond joining a side chain to its backbone runs [owner, CB]. The
    // owner is a protein position, the segment builder takes the most
    // restrictive of the two types, so that link is type 'P' - and the width
    // rule asked for type 'L' before calling something a side chain. One bond
    // at the BACKBONE's full width with the rest of the side chain at half it,
    // worst in tube mode where the backbone is thickest.
    const v = new Cls();
    v.sidechainMap = new Map([[42, { owner: 7, el: 'C' }], [43, { owner: 7, el: 'C' }]]);
    v.typeWidthMultipliers = { P: 1.0, L: 0.4, C: 0.5 };
    v.lineWidth = 3;
    // CB to CG: both appended atoms, so type 'L' - this always worked
    const inner = v._calculateSegmentWidthMultiplier(null, { type: 'L', idx1: 42, idx2: 43 });
    // CA to CB: the owner is protein, so the segment is type 'P'
    const link = v._calculateSegmentWidthMultiplier(null, { type: 'P', idx1: 7, idx2: 42 });
    if (link !== inner) {
        throw new Error(`the CA-CB bond is ${link} wide against the side chain's`
            + ` ${inner} - one bond at a different weight from the rest of the`
            + ' thing it belongs to');
    }
    if (link !== SIDECHAIN_WIDTH) {
        throw new Error('the side chain is not at SIDECHAIN_WIDTH');
    }
    // ...and a real backbone segment is untouched: both ends are the chain
    const bb = v._calculateSegmentWidthMultiplier(null, { type: 'P', idx1: 7, idx2: 8 });
    if (bb !== 1.0) {
        throw new Error('the backbone was thinned to a side chain, ' + bb);
    }
});

t('the drawn objects are asked for in one place, and default to the edited one', () => {
    // ONE question, one answer: which objects does this frame draw. Everything
    // that used to read currentObjectName for that reads this instead, so the
    // day it returns several names the callers need no changing - and it does
    // return several, by default.
    // Behavioral contract: drawnObjects resolves shownObjects against objectsData
    // in load order, ignoring deleted entries and falling back to currentObjectName.
    const v = new Cls();
    v.objectsData = { A: {}, B: {}, C: {} };
    v.currentObjectName = 'B';
    v.shownObjects = null;
    eq(v.drawnObjects().join(','), 'B', 'just the object being edited');
    // ...and an EMPTY set is every object switched off, which is a picture too
    v.shownObjects = new Set();
    eq(v.drawnObjects().length, 0, 'nothing on screen');
    v.shownObjects = new Set(['C', 'A']);
    eq(v.drawnObjects().join(','), 'A,C', 'in load order, whatever order it was set in');
    v.shownObjects = new Set(['gone']);
    eq(v.drawnObjects().join(','), 'B', 'a set naming nothing that exists is no set');
});

t('an object switch draws once, and after the frames are in', () => {
    // A switch is followed by half a dozen things that each ask for a render -
    // the visibility mask, the scatter, the sequence view, and src/app/
    // re-running the Ortho slider - and every one of them fires while
    // this.coords still holds the PREVIOUS object, because the frames are
    // loaded by the caller afterwards. That was cheap while every object was
    // drawn the same way. Once the style travels with the object it is not:
    // switching to a small cartoon built a full cartoon of the ribosome still
    // in memory and threw it away. Measured on 4UG0 -> 6MRR, one
    // render('orthoSlider') of 1,146 ms with 17,550 positions loaded, to draw
    // a picture of 68 - and 38 ms for the whole switch once held.
    const mol = L.src;
    const sw = mol.slice(mol.indexOf('_switchToObject(newObjectName, opts) {'));
    // 🔴 WIDE ENOUGH FOR THE COMMENTS, which is why this is 3600 and not the
    // 1800 it was: the settle carries the argument for why there is ONE of it
    // per batch, and a window sized to the code as it stood fails on the next
    // person who explains themselves.
    const head = sw.slice(0, 3600);
    if (!/this\._switchQuiet = !skipRender/.test(head)) {
        throw new Error('nothing holds the renders back over a switch');
    }
    // ...RELEASED ON THE NEXT FRAME, by which time the caller has loaded the
    // frames - and then drawn once. Without the release the viewer would stop
    // drawing altogether, which is the failure this flag risks.
    if (!/requestAnimationFrame\(\(\) => \{[\s\S]{0,200}_switchQuiet = false/.test(head)) {
        throw new Error('the hold is never released on a frame');
    }
    if (!/_switchQuiet = false;[\s\S]{0,120}this\.render\(/.test(head)) {
        throw new Error('the hold is released without drawing, so the switch'
            + ' leaves the previous object on screen');
    }
    if (!/typeof requestAnimationFrame === 'function'/.test(head)
        || !/\} else \{[\s\S]{0,80}_switchQuiet = false/.test(head)) {
        throw new Error('with no requestAnimationFrame - a headless or export'
            + ' context - the flag is never cleared and nothing draws again');
    }
    if (!/if \(this\._quietStyle \|\| this\._switchQuiet\) return;/.test(mol)) {
        throw new Error('render does not honour the hold');
    }
    // ...AND ONE SETTLE PER BATCH, not one per switch. Loading a single file
    // switches twice - addObject's switch and applyPendingObjects' - so an
    // unguarded queue fires two frame callbacks in the same animation frame
    // and the first draws a picture the second overwrites. On a provisional
    // 100x100 canvas that is two full 2D paints of the whole structure: 122
    // and 79 ms of a 520 ms load on 1AOI. tests/load_work.py counts them.
    if (!/if \(!this\._switchSettlePending\)/.test(head)
        || !/_switchSettlePending = true/.test(head)) {
        throw new Error('every switch queues its own settle, so a load that'
            + ' switches twice draws the whole structure twice into the same'
            + ' animation frame');
    }
    // ...and the LAST switch is the one whose focus recall runs, which is what
    // makes dropping the earlier callbacks safe.
    if (!/_switchSettleTail = \(\) => \{/.test(head)
        || !/const tail = this\._switchSettleTail/.test(head)) {
        throw new Error('the settle does not carry a tail, so the focus recall'
            + ' either runs for the wrong switch or not at all');
    }
});

t('the polymer atom-id keys are only built when struct_conn will read them', () => {
    // Three things read atomIdToIndex: struct_conn, which needs a POLYMER
    // residue's CA or C4'; the chem_comp bond pass, which walks
    // multiAtomResidues and so only asks about LIGAND atoms; and
    // extractLigandBondsFromAtoms, which drops every hit whose position is not
    // of type 'L'. CONECT does not read it at all - it goes through
    // atomSerialToIndex.
    //
    // So on a file with no struct_conn the polymer entries are written and
    // never read: measured on 1M4X, 2,081,520 sets and ZERO gets, which is two
    // million template literals and two million Map inserts in a load whose
    // garbage collector share is 11.6%.
    //
    // 🔴 THE LIGAND BRANCH MUST NOT BE GUARDED, because it is the branch the
    // other two readers need. tests/parse_ligand.py and tests/cut_ligands.py
    // are what say so from the outside; this says it from the source, where
    // the difference between the three branches is visible at all.
    const src = fs.readFileSync('src/io/parse.js', 'utf8');
    if (!/const wantPolymerIds = !!\(structConn && structConn\.length > 0\);/.test(src)) {
        throw new Error('wantPolymerIds is gone, or no longer derived from'
            + ' structConn - the polymer keys are either always built (slow on'
            + ' every large structure) or never (disulfides stop resolving)');
    }
    const fn = src.slice(src.indexOf('function _cvStep3EmitRange('),
        src.indexOf('function _cvStep4ResolveBonds('));
    const fnFast = src.slice(src.indexOf('function convertModelResiduesToFrame('),
        src.indexOf('async function convertParsedToFrameDataAsync('));
    const sets = (fn.match(/atomIdToIndex\.set\(/g) || []).length
        + (fnFast.match(/atomIdToIndex\.set\(/g) || []).length;
    if (sets !== 5) {
        throw new Error('expected five atomIdToIndex.set sites (3 standard + 2 fast path) - found '
            + sets);
    }
    // ...the polymer ones guarded, the ligand ones not.
    if (!/if \(wantPolymerIds\) \{[\s\S]{0,120}\$\{ch\}:\$\{rseq\}:\$\{ca\.atomName\}/.test(fn)) {
        throw new Error('the CA branch writes its id key unguarded');
    }
    if (!/if \(wantPolymerIds\) \{[\s\S]{0,160}\$\{ch\}:\$\{rseq\}:\$\{c4_atom\.atomName\}/.test(fn)) {
        throw new Error("the C4' branch writes its id key unguarded");
    }
    if (/if \(wantPolymerIds\) \{[\s\S]{0,160}\$\{ch\}:\$\{rseq\}:\$\{atom\.atomName\}/.test(fn)) {
        throw new Error('the LIGAND branch is guarded by wantPolymerIds - it'
            + ' must not be: the chem_comp bond pass and'
            + ' extractLigandBondsFromAtoms both read exactly those entries');
    }
});

t('nothing writes into a frame\'s metadata arrays', () => {
    // addFrame SHARES chains, names, residue numbers, types, elements and
    // plddts between the frames of a trajectory whenever their contents are
    // equal - fifteen copies of five identical arrays down to one on
    // _traj_9fog.pdb, and identity becomes an O(1) test for "the same
    // metadata" everywhere downstream. That is only sound while these arrays
    // are read and never written, and there are exactly two places that grow
    // them. Both must copy first.
    //
    // 🔴 THIS CANNOT BE CHECKED FROM INSIDE THE PAGE, which is why it is here.
    // Three runtime versions were written and all three passed with a
    // deliberate in-place write in the source: a snapshot taken after the load
    // has already been written to, a second object parsed from the same text is
    // corrupted identically and so agrees, and comparing the frames with each
    // other is trivially true once they share an array. "Nobody writes to
    // these" is a property of the source.
    const mol = L.src;
    const at = mol.indexOf('_materialiseSidechains(data) {');
    if (at < 0) throw new Error('cannot find _materialiseSidechains');
    const ms = mol.slice(at, mol.indexOf('\n        }', at));
    for (const [name, field] of [['types', 'position_types'],
        ['chains', 'chains'], ['names', 'position_names'],
        ['numbers', 'residue_numbers'], ['atomEls', 'position_elements']]) {
        const re = new RegExp('const ' + name
            + ' = \\(data\\.' + field + ' \\|\\| \\[\\]\\)\\.slice\\(\\)');
        if (!re.test(ms)) {
            throw new Error('_materialiseSidechains appends to ' + field
                + ' without slicing it first - it would be writing into the'
                + ' frame\'s own array, and addFrame shares that array with'
                + ' every other frame of the trajectory');
        }
    }
    // ...and the length padding in the segment build, which used to push
    // straight into whatever _setDataField had assigned.
    const pad = mol.slice(mol.indexOf('// Make sure all data arrays are the same length'),
        mol.indexOf('// Cache the calculated segment indices for this frame'));
    if (!pad) throw new Error('cannot find the length padding');
    if (!/const out = arr\.slice\(\);/.test(pad)) {
        throw new Error('the length padding does not copy before it grows');
    }
    for (const f of ['plddts', 'chains', 'positionTypes', 'positionNames',
        'residueNumbers', 'perChainIndices']) {
        if (new RegExp('this\\.' + f + '\\.push\\(').test(pad)) {
            throw new Error('the length padding pushes into this.' + f
                + ' - that array is the FRAME\'S, and it is now shared with'
                + ' every other frame of the trajectory');
        }
    }
});

t('a saved session carries each object\'s clip and style', () => {
    // _switchToObject moves the clip and the style on and off the renderer as
    // objects change, but the SAVE copied only the fields that live in
    // viewerState the whole time - so a session came back unclipped, and every
    // object came back in whatever style the session as a whole was saved in.
    const app = L.app;
    const save = app.slice(app.indexOf('const isCurrent = objectName'),
        app.indexOf('objects.push(objToSave)'));
    for (const k of ['clipNear', 'clipFar', 'clipFade', 'style', 'styleChosen']) {
        if (!save.includes(k)) throw new Error('the save drops ' + k);
    }
    // ...taken off the RENDERER for the current object, because that is where
    // they live while an object is on screen
    if (!/const held = isCurrent \? renderer : sourceState/.test(save)) {
        throw new Error("the current object's clip and style are read from its"
            + ' stored state, which is only written when switching AWAY from it');
    }
    const load = app.slice(app.indexOf('renderer.objectsData[objData.name].viewerState = {'));
    const body = load.slice(0, load.indexOf('};'));
    for (const k of ['clipNear', 'clipFar', 'clipFade', 'style', 'styleChosen']) {
        if (!body.includes(k)) throw new Error('the load drops ' + k);
    }
    // an older session has none of these, and absent must read as "never set"
    if (!/style: vs\.style \|\| null/.test(body)) {
        throw new Error('a session saved before this will restore undefined as a style');
    }
});

t('the colour modes are ordered by how often they are reached for', () => {
    const opts = L.panelItems().colorSelect.options;
    const order = opts.map((o) => o[0]);
    // Auto first because it is the answer most of the time, then the ones
    // that apply to any structure, then the two that only mean anything on a
    // prediction. Entropy is last and hidden until an MSA is loaded, and
    // Object sits with the general schemes but is hidden until there is more
    // than one object on screen - with one it colours everything the same.
    // Hydropathy is a fact about the residues and so is a general scheme: it
    // answers for a crystal structure exactly as well as for a prediction,
    // which is what puts it above pLDDT rather than beside it.
    const want = ['auto', 'rainbow', 'chain', 'object', 'ss', 'hydrophobicity',
        'plddt', 'deepmind', 'entropy'];
    const hiddenUntilUseful = opts.filter((o) => o[2] && o[2].hidden).map((o) => o[0]);
    for (const nm of ['object', 'entropy']) {
        if (!hiddenUntilUseful.includes(nm)) {
            throw new Error(nm + ' is offered before it means anything');
        }
    }
    if (order.join() !== want.join()) {
        throw new Error('the colour modes read ' + order.join(', ')
            + ' rather than ' + want.join(', '));
    }
});

t('a style belongs to its object, and a width to its style', () => {
    // OPEN A RIBOSOME AND THEN A PEPTIDE and the peptide arrived as a tube,
    // because the style was one setting for the whole viewer. It belongs to
    // the object: what is right for a ribosome is not right for the peptide
    // beside it, and switching between the two should not mean setting the
    // style again each time.
    const mol = L.src;
    const sw = mol.slice(mol.indexOf('_switchToObject(newObjectName, opts) {'));
    const save = sw.slice(0, sw.indexOf('// Restore viewer state'));
    if (!/style: this\.style/.test(save) || !/styleChosen: !!this\.styleChosen/.test(save)) {
        throw new Error('the style does not travel with the object it was set on');
    }
    // ...QUIETLY: the frames are not in yet, so a draw here is built from the
    // previous object's coordinates (see the switch-draws-once test).
    if (!/this\.setStyle\(saved\.style, true\)/.test(sw)) {
        throw new Error('a switched-to object does not get its style back,'
            + ' or gets it loudly enough to draw the wrong structure');
    }
    // ...AND THE SIZE QUESTION IS ASKED ABOUT THE INCOMING OBJECT. The frames
    // are loaded by the caller, AFTER the switch, so this.coords is still the
    // previous object's here - a small structure following a huge one had its
    // cartoon refused on the huge one's size and came back as a tube.
    if (!/_cartoonWouldFit\(nPos\)/.test(sw)) {
        throw new Error('the cartoon fit is judged on whatever is still loaded,'
            + ' not on the object being switched to');
    }
    if (!/_cartoonWouldFit\(nPositions\)/.test(mol)) {
        throw new Error('the fit check cannot be asked about another object');
    }

    // A WIDTH BELONGS TO ITS STYLE. The slider is one control and not one
    // quantity: in tube it is the radius of the tube, in cartoon it scales the
    // ribbon. Dragged in tube it used to follow the switch and arrive as a
    // ribbon several times too wide - which is what "tube settings copied into
    // cartoon" was, once opening an object started switching style by itself.
    const v = new Cls();
    global.window = global.window || {};
    // KEYED BY LOOK: the tube style and the cartoon style's three presets.
    // The plain-cartoon entry is 'ribbon' under its own name - it used to be
    // keyed 'cartoon', which reads as the cartoon STYLE and is not one.
    const DEF = { ribbon: { width: 3, thickness: 0, outlineTint: 0, highlight: 1.8,
        sheetFlat: 0, pencil: 0 }, tube: { width: 3, thickness: 0, outlineTint: 0,
        highlight: 1.8, sheetFlat: 0, pencil: 0 } };
    const had = global.window.py2dmolCartoon;
    global.window.py2dmolCartoon = { LOOK_DEFAULTS: DEF };
    try {
        v._widthByStyle = { tube: 4.5 };
        v.style = 'cartoon';
        v._applyLookDefaults('ribbon');
        if (v.lineWidth !== 3) {
            throw new Error(`cartoon opened at width ${v.lineWidth} - the tube's`
                + ' 4.5 followed it across');
        }
        v.style = 'tube';
        v._applyLookDefaults('tube');
        if (v.lineWidth !== 4.5) {
            throw new Error('tube did not get its own width back');
        }
        // ...AND NOT THROUGH ONE FLAG FOR BOTH STYLES, which is what this
        // replaced: a single "the user has taken the width over" latch stopped
        // the width following ANY switch once it was set, which is how a tube
        // radius arrived in cartoon as a ribbon width.
        const molSrc = fs.readFileSync('src/core/mol.js', 'utf8');
        if (/_lineWidthUserSet/.test(molSrc)) {
            throw new Error('the single-latch width is back');
        }
        // ...AND THICKNESS CARRIES NO STATE AT ALL. It had a single latch
        // (`_thicknessUserSet`), which put solid side chains into flat ribbons
        // after a drag in any other preset, and then a per-look memory of
        // dragged values, which fixed that and needed a recorder, an isTrusted
        // rule and a session key. cartoon/geom.js compares the value with the
        // look's own default instead - a switch replaces the value, so nothing
        // can go stale. Named in a comment is fine; assigned is state coming
        // back.
        if (/\bthis\._thicknessUserSet\s*=/.test(molSrc)
            || /\bthis\._thicknessByLook\s*=/.test(molSrc)) {
            throw new Error('thickness has grown state again - see'
                + ' thicknessIsChosen in cartoon/geom.js');
        }
        const geomSrc = L.cartoon;
        if (!/function thicknessIsChosen/.test(geomSrc)) {
            throw new Error('thicknessIsChosen is gone; something else is'
                + ' deciding whether a side chain follows the thickness');
        }
    } finally {
        if (had === undefined) delete global.window.py2dmolCartoon;
        else global.window.py2dmolCartoon = had;
    }
});

t('one translation per selector verb, not one per surface', () => {
    // THREE SHELLS AND ONE RENDERER. The website, the notebook and the embed
    // all turn a selector into an action, and the action is the renderer's -
    // so the translation belongs to the renderer too, once. Both of these had
    // grown a second copy and the copies had already drifted:
    //
    //   clip    - parts/embed.js resolved the selector and set the slab, and
    //             parts/ui.js did the same four lines for what Python asks
    //             for. Only ui.js re-synced the Clip button, so a notebook's
    //             button and its slab could disagree about whether clipping
    //             was on. renderer.clipTo(sel) is the one route now.
    //   orient  - parts/embed.js split selector keys from options so that
    //             {type: 'L', animate: false} reads as one thought; the
    //             notebook's later copy handled `object` and nothing else.
    //             py2dmolOrient.orientTo(renderer, request) is the one route.
    //
    // The test is that positionsFor - the project's ONE way of naming
    // residues - is called from the files that own a translation and nowhere
    // else. A new caller is a new copy, and the failure is silent: the copy
    // works, and then one of them gains a step the other does not.
    //   focus   - parts/focus.js, the composition of the two above plus
    //             residuesWithin and the side-chain set. A renderer method,
    //             so all three shells get it from one place.
    //   sidechains - parts/sidechains.js. The FOURTH to arrive this way: it
    //             was written out in parts/embed.js, so the embed's JS API
    //             could draw a side chain and a notebook could not ask at all,
    //             with view(sidechains=True) carrying the atoms for nothing.
    //             view.show_sidechains() is the door that needed it.
    const OWNERS = ['src/core/mol_config.js', 'src/core/mol.js', 'src/parts/colors.js', 'src/parts/picking.js',
                    'src/parts/embed.js', 'src/parts/clip.js', 'src/parts/orient.js',
                    'src/parts/focus.js', 'src/parts/sidechains.js'];
    const listed = require('child_process')
        .execSync('python3 tools/bundle.py show', {encoding: 'utf8'});
    const files = [...listed.matchAll(/(src\/[\w./-]+\.js)/g)]
        .map((m) => m[1]);
    const uniq = [...new Set(files)];
    if (uniq.length < 20) {
        throw new Error(`only ${uniq.length} sources came back from`
            + ' bundle.py show - this check would pass by reading nothing');
    }
    const strays = uniq.filter((f) => !OWNERS.includes(f)
        && /positionsFor\s*\(/.test(fs.readFileSync(f, 'utf8')));
    if (strays.length) {
        throw new Error(`${strays.join(', ')} resolves a selector directly.`
            + ' The renderer owns the translation: clipTo, orientTo, or a new'
            + ' method beside them - not a fourth copy in a shell.');
    }
});

t('the colour picker is organised the way PyMOL organises colours', () => {
    // ONE ROW PER FAMILY, each running its own shades - reds, greens, blues,
    // yellows, magentas, cyans, oranges, tints, grays - which is the structure
    // of PyMOL's colour menu (all_colors_list in modules/pymol/menu.py) and
    // its values (reg_named_color in layer1/Color.cpp).
    //
    // 🔴 IT USED TO BE THE CHAIN CYCLE: the 40 colours PyMOL hands to chains,
    // in the order it hands them, which is deliberately unlike itself from one
    // entry to the next so neighbours contrast. Right for chains, unusable as
    // a grid to choose from - finding a darker red meant reading all 43.
    //
    // src/app/main.js draws one <div> per row, so the rows ARE the layout.
    const mol = L.src;
    const at = mol.indexOf('const PYMOL_COLOR_FAMILIES');
    if (at < 0) throw new Error('PYMOL_COLOR_FAMILIES is gone');
    // ...to the ']' and not past the ';', or the eval below is `(...];)`
    const table = mol.slice(at, mol.indexOf('];', at) + 1);
    const rows = eval(table.replace('const PYMOL_COLOR_FAMILIES =', '(') + ')');
    if (rows.length < 8) {
        throw new Error('only ' + rows.length + ' colour families - the picker'
            + ' is meant to be one row per family');
    }
    for (const row of rows) {
        if (row.length < 5) {
            throw new Error('a family has only ' + row.length + ' shades; the'
                + ' point of the rows is that each colour has levels');
        }
        for (const hex of row) {
            if (!/^#[0-9a-f]{6}$/.test(hex)) {
                throw new Error('not a hex colour: ' + hex);
            }
        }
    }
    // ...and the FIRST of each row is that family's own colour, which is what
    // makes the left column readable as red/green/blue/...
    const firsts = rows.map((r) => r[0]);
    for (const want of ['#ff0000', '#00ff00', '#0000ff', '#ffff00',
        '#ff00ff', '#00ffff', '#ff8000']) {
        if (!firsts.includes(want)) {
            throw new Error(want + ' does not start any row - PyMOL\'s families'
                + ' begin with their own primary');
        }
    }
});

t('one verb for the side chains, not one per shell', () => {
    // 🔴 THE FOURTH COPY WAS IN src/parts/selectpanel.js. Same writeGroups walk,
    // same _invalidateSegmentCache, same reloadDrawn - written out there
    // because the website had the feature first, and left behind when the verb
    // became the renderer's (parts/sidechains.js) for the notebook and Python
    // to reach. Four spellings of one action is how they drift: the embed's
    // copy and this one had already diverged in what they did when the
    // structure carries no side-chain atoms.
    //
    // The shells may DECIDE (the panel says it in the status bar, the verb
    // throws) but they may not write the set.
    const sel = fs.readFileSync('src/parts/selectpanel.js', 'utf8');
    if (!/_setSidechains\(/.test(sel)) {
        throw new Error('src/parts/selectpanel.js does not call the renderer\'s'
            + ' _setSidechains - it has grown its own copy again');
    }
    if (/\bobj\.sidechains\s*=/.test(sel)) {
        throw new Error('src/parts/selectpanel.js writes obj.sidechains directly;'
            + ' the set belongs to parts/sidechains.js');
    }
    // ...and the renderer's verb is the one place that writes it, plus focus,
    // which borrows and gives back (see CLAUDE.md's focus entry).
    const owners = ['src/parts/sidechains.js', 'src/parts/focus.js'];
    for (const f of ['src/parts/embed.js', 'src/app/main.js', 'src/app/objects.js']) {
        const src2 = fs.readFileSync(f, 'utf8');
        if (/\bobj(ect)?\.sidechains\s*=/.test(src2)) {
            throw new Error(f + ' writes an object\'s side-chain set; only '
                + owners.join(' and ') + ' may');
        }
    }

    // ...AND THE SAME AGAIN ONE LAYER ALONG, for what colour they are.
    // obj.sidechainColor was written here and nowhere else could reach it, so
    // the embed and the notebook had the storage and no door to it - the
    // shape of fault this file already carries four instances of.
    if (!/setSidechainColor\(/.test(sel)) {
        throw new Error('src/parts/selectpanel.js does not call the renderer\'s'
            + ' setSidechainColor - the colour walk is back in the shell');
    }
    for (const f of ['src/parts/selectpanel.js', 'src/parts/embed.js',
        'src/app/main.js', 'src/app/objects.js']) {
        const src3 = fs.readFileSync(f, 'utf8');
        if (/\bobj(ect)?\.sidechainColor\s*=/.test(src3)) {
            throw new Error(f + ' writes an object\'s side-chain COLOUR map;'
                + ' that belongs to src/parts/sidechains.js');
        }
    }
});

t('one funnel for the selection, so anything can hang off it', () => {
    // 🔴 THE SEQUENCE STRIP WROTE renderer.residueSelection DIRECTLY, and
    // dispatched the change event itself - the same two lines as
    // setResidueSelection, in a second place. Focus wraps the setter, so a
    // click in the strip went straight past it and the strip alone stayed
    // dead while the canvas transported you. app/main.js's Select all did the
    // same. Writing the field is how a feature that hangs off a selection
    // comes to work in one place and not another.
    const fs2 = require('fs');
    for (const f of ['src/panels/seq.js', 'src/app/main.js']) {
        const src2 = fs2.readFileSync(f, 'utf8');
        const writes = (src2.match(/renderer\??\.residueSelection\s*=[^=]/g) || []);
        if (writes.length) {
            throw new Error(f + ' writes renderer.residueSelection directly ('
                + writes.length + 'x) - setResidueSelection and'
                + ' clearResidueSelection are the funnel, and a write goes past'
                + ' everything that hangs off one');
        }
    }
});

t('_gpuWillDraw refuses a context the GPU would refuse', () => {
    // The CPU occlusion pass is skipped when the GPU is going to draw, because
    // the GPU computes its own. That question was asked of the renderer's
    // STATE, so an SVG export - which _gpuWillTake refuses on the context -
    // took the 2D path with a pass that had been skipped on its behalf, and
    // gpu + tube + svg came out flat. The two have to agree about a context.
    const willDraw = L.method('_gpuWillDraw');
    if (!/getSerializedSvg/.test(willDraw)) {
        throw new Error('_gpuWillDraw does not look at the context, so an SVG'
            + ' export loses the shadow while _gpuWillTake correctly refuses');
    }
    if (!/_gpuWillDraw\(ctx\)/.test(L.src)) {
        throw new Error('the shadow gate calls _gpuWillDraw() with no context,'
            + ' so the test above is answered for the screen either way');
    }
});

t('a large structure opens as tube, and a chosen style is left alone', () => {
    // NOT the memory rule below it: this is about what is worth looking at.
    // Past a couple of thousand residues the ribbon is a tangle at any zoom
    // that fits it on screen, and the first thing to do with it is turn it
    // down.
    const app = L.app;
    // ...AND WHERE THAT LINE IS DRAWN IS A DECISION, so it is written down
    // here too. The rule below is exercised with its own number, which would
    // go on passing whatever the shipped one drifted to.
    const cut = /const BIG_STRUCTURE_RESIDUES = (\d+);/.exec(app);
    if (!cut || +cut[1] !== 2000) {
        throw new Error('the tube cutoff is ' + (cut && cut[1])
            + ', not the 2000 it was set to - a thousand took the cartoon away'
            + ' from structures that still read perfectly well as one');
    }
    const at = app.indexOf('function tubeByDefaultIfBig(');
    if (at < 0) throw new Error('the size rule is gone from src/app/');
    let d = 0; let k = app.indexOf('{', at);
    const start = k;
    for (; k < app.length; k++) {
        if (app[k] === '{') d++; else if (app[k] === '}' && !--d) break;
    }
    const body = app.slice(start, k + 1);
    // eslint-disable-next-line no-new-func
    const fn = new Function('r', 'objectName', 'BIG_STRUCTURE_RESIDUES', 'setStatus',
        'styleFallbackNote',
        body.slice(1, -1).replace(/styleFallbackNote = /g, 'void ') + '; return r;');
    // ...off the FRAME, which is where the count has to come from: the
    // renderer's own arrays are still the previous object's while this runs
    const viewer = (n, extra) => Object.assign({
        style: 'cartoon',
        objectsData: { o: { frames: [{ coords: new Array(n),
            position_types: Array.from({ length: n }, () => 'P') }] } },
        setStyle(v) { this.style = v; },
    }, extra || {});
    const big = viewer(1001);
    fn(big, 'o', 1000, () => {});
    if (big.style !== 'tube') throw new Error('1001 residues still opened on cartoon');
    const small = viewer(1000);
    fn(small, 'o', 1000, () => {});
    if (small.style !== 'cartoon') {
        throw new Error('1000 residues was pushed to tube - the rule is PAST a thousand');
    }
    // ...AND IT ANSWERS BOTH WAYS. The rule used to return unless the renderer
    // was already on cartoon, so the first big structure switched it to tube
    // and everything after it stayed there however small: load a ribosome,
    // fetch a peptide, get a tube. The decision is about the structure being
    // loaded, so it has to be able to come back.
    const afterBig = viewer(300, { style: 'tube' });
    fn(afterBig, 'o', 1000, () => {});
    if (afterBig.style !== 'cartoon') {
        throw new Error('a 300-residue structure loaded into tube because the'
            + ' one before it was a ribosome');
    }
    // ...and a style someone picked is theirs: loading a second structure must
    // not undo it
    const chosen = viewer(5000, { styleChosen: true });
    fn(chosen, 'o', 1000, () => {});
    if (chosen.style !== 'cartoon') {
        throw new Error('a hand-picked cartoon was overridden by the size rule');
    }
    // ...both ways round: a hand-picked TUBE survives a small structure too,
    // which is the case the "both ways" change above could have broken.
    const chosenTube = viewer(300, { style: 'tube', styleChosen: true });
    fn(chosenTube, 'o', 1000, () => {});
    if (chosenTube.style !== 'tube') {
        throw new Error('a hand-picked tube was undone by loading a small structure');
    }
    // A LIGAND IS NOT A RESIDUE. Counting coordinates would put a small
    // structure with a big ligand, or one showing its side chains, over the
    // line - both append positions of type 'L'.
    const ligandy = viewer(400);
    const lt = ligandy.objectsData.o.frames[0].position_types;
    for (let i = 0; i < 2000; i++) lt.push('L');
    ligandy.objectsData.o.frames[0].coords = new Array(lt.length);
    fn(ligandy, 'o', 1000, () => {});
    if (ligandy.style !== 'cartoon') {
        throw new Error('ligand atoms were counted as residues');
    }
    // THE FRAME, NOT THE RENDERER: reading renderer.positionTypes is what made
    // this fire for nothing, since it still holds the previous object's while
    // the switch is happening.
    const stale = viewer(1001);
    stale.positionTypes = [];
    fn(stale, 'o', 1000, () => {});
    if (stale.style !== 'tube') {
        throw new Error('the count came off the renderer, which is empty here -'
            + ' the rule then never fires on a first load');
    }
    // the two places that mark a style as chosen: the dropdown and a saved view
    const mol = L.src;
    if (!/renderer\.styleChosen = true;/.test(mol)) {
        throw new Error('picking a style in the Style panel no longer records it,'
            + ' so the next load would choose again over the top of it');
    }
    if (!/renderer\.styleChosen = true;\s*\/\/ a saved view/.test(app)) {
        throw new Error('a restored session does not count as a chosen style');
    }
});

t('the JR palettes are gone, everywhere they were named', () => {
    // Purged rather than hidden: a palette left in the table but out of the
    // menu is still reachable from Python and from a saved session, and then
    // the two surfaces disagree about what exists.
    for (const f of ['src/cartoon/geom.js',
        'src/core/mol.js', 'py2Dmol/viewer.py',
        'the web app', 'index.html', 'README.md']) {
        const src = readNamed(f);
        const hit = /\bjr[12]\b|\bJR[12]\b/.exec(src);
        if (hit) throw new Error(f + ' still names ' + hit[0]);
    }
    // ...and the palette table is down to the two that are left
    const cart = L.cartoon;
    // ...brace-matched, and the keys found at whatever indent the table sits
    // at. This sliced to the first `\n    };` and read keys at eight spaces,
    // which stopped being true the moment the file's IIFE body was dedented:
    // the slice ran past the end and the nested entries counted as keys.
    const at = cart.indexOf('const SS_PALETTES = {');
    const table = cart.slice(at, L.matchBrace(cart, at) + 1);
    const inner = /^(\s+)\w+: \{/m.exec(table);
    const keys = (table.match(
        new RegExp('^' + (inner ? inner[1] : '    ') + '(\\w+): \\{', 'gm')) || [])
        .map((m) => m.trim());
    if (keys.join(' ') !== 'pymol: { jmol: {') {
        throw new Error('the palette table holds ' + JSON.stringify(keys));
    }
    // the inner-colour branch only that palette fed goes with it
    if (/ssPal\.back/.test(cart)) {
        throw new Error('the per-class back colour is still read, and nothing'
            + ' supplies one any more');
    }
});

t('ligands are loaded by default, in the page and in the Python viewer', () => {
    // A LIGAND IS USUALLY WHY THE STRUCTURE IS OPEN. Left off, the viewer says
    // nothing about it and the file reads as not having one - and the two
    // controls have to agree, or the switch shows a state the loader is not in.
    const html = fs.readFileSync('index.html', 'utf8');
    const m = html.match(/<input[^>]*id="loadLigandsCheckbox"[^>]*>/);
    if (!m) throw new Error('the Load Ligands checkbox is gone from index.html');
    if (!/\bchecked\b/.test(m[0])) {
        throw new Error('the Load Ligands switch no longer starts on');
    }
    const app = L.app;
    if (!/loadLigands:\s*true/.test(app)) {
        throw new Error('the config still starts with ligands off, so the switch'
            + ' shows on and the loader drops them');
    }
    const py = fs.readFileSync('py2Dmol/viewer.py', 'utf8');
    if (!/load_ligands=True/.test(py)) {
        throw new Error('the Python loader no longer defaults to loading ligands');
    }
});

t('the GPU is on by default, on the page and in the Python viewer', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    const m = html.match(/<input[^>]*id="useGpuCheckbox"[^>]*>/);
    if (!m) throw new Error('the Use GPU checkbox is gone from index.html');
    if (!/\bchecked\b/.test(m[0])) {
        throw new Error('the web app no longer defaults to the GPU: '
            + 'a capsid then draws its first frame on the 2D path, 1.8 s '
            + 'against 0.3, and every frame after it 840 ms against 26');
    }
    // ...AND THE PYTHON SIDE CHOOSES THE SAME THING AT RUNTIME. This assertion
    // has now been written three ways, which is worth recording once.
    //
    // First `gpu` was a flag normalizeConfig dropped, so it could only lie.
    // Then it picked a FILE: one painter per bundle, because the library is
    // inlined into the .ipynb once per show() cell and a second painter was
    // 26 KB paid for every viewer. Sharing pays it once for the document
    // instead, so the notebook ships ONE bundle with both painters and the
    // renderer decides - which is what the website has always done.
    const py = fs.readFileSync('py2Dmol/viewer.py', 'utf8');
    if (!/\bgpu(?:\s*:\s*bool)?\s*=\s*True\b/.test(py)) {
        throw new Error('viewer.py lost its gpu setting - it is how a notebook'
            + ' without WebGL2 asks for the painter it can actually use');
    }
    if (/notebook\.(cpu|tube)\.min\.js/.test(py)) {
        throw new Error('viewer.py names a per-painter notebook bundle again -'
            + ' there is one bundle now and gpu chooses a painter inside it');
    }
    // ...and the flag is not called cartoon anything any more: it drives both
    // styles, and the name said otherwise for as long as it only drove one.
    for (const f of ['src/core/mol.js', 'the web app', 'py2Dmol/viewer.py']) {
        if (/cartoonGPU|cartoon_gpu\b/.test(readNamed(f))) {
            throw new Error(f + ' still calls the backend flag a cartoon one');
        }
    }
    // ...AND IT IS A GLOBAL SETTING, so it sits with Save and Clear All rather
    // than among the fetch options, where it read as something about the file
    // being loaded.
    const top = html.indexOf('id="saveStateButton"');
    const gpu = html.indexOf('id="useGpuRow"');
    if (!(gpu >= 0 && gpu < top)) {
        throw new Error('Use GPU is no longer beside Save/Clear All - it is a '
            + 'global setting, not a property of the file being fetched');
    }
});

// ALIGN ON A NAMED CHAIN. The alignment used to take the first chain in the
// reference frame and say nothing about it; blank still means exactly that.
t('the alignment chain can be named, and a wrong name is reported', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    if (!/id="alignChainInput"/.test(html)) {
        throw new Error('the Align chain field is gone from index.html');
    }
    const app = L.app;
    const i = app.indexOf("const wanted = ");
    if (i < 0) throw new Error('the alignment never reads the field');
    const block = app.slice(i, i + 1600);
    if (!/toUpperCase\(\) === wanted\.toUpperCase\(\)/.test(block)) {
        throw new Error('a chain typed in the other case is not matched');
    }
    if (!/No chain/.test(block)) {
        throw new Error('a name the structure does not have is silently ignored -'
            + ' asking for B and getting A is only noticed later, in a figure');
    }
    // ...and blank must still fall through to the first chain
    if (!/Find first non-empty chain ID/.test(block)) {
        throw new Error('the blank case no longer falls back to the first chain');
    }
});

// Cyclic is NOT cartoon-only, so the tag that hides Smooth and Arrows in tube
// style must sit on those two cells and not on the row - otherwise switching to
// tube takes Cyclic off the screen with them.
t('Cyclic survives a switch to tube style', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    const i = html.indexOf('id="smoothCheckbox"');
    const rowStart = html.lastIndexOf('<div class="toggle-item', i);
    const rowEnd = html.indexOf('</div>', html.indexOf('id="cyclicCheckbox"'));
    const row = html.slice(rowStart, rowEnd);
    const openTag = row.slice(0, row.indexOf('>') + 1);
    if (/data-style/.test(openTag)) {
        throw new Error('the Smooth/Arrows/Cyclic row is tagged data-style, so'
            + ' tube style hides Cyclic too - the tag belongs on the two'
            + ' cartoon-only cells');
    }
    const cyclicCell = row.slice(row.indexOf('id="cyclicCheckbox"') - 400,
        row.indexOf('id="cyclicCheckbox"'));
    if (/data-style="cartoon"/.test(cyclicCell.slice(cyclicCell.lastIndexOf('<label')))) {
        throw new Error('the Cyclic cell itself is tagged cartoon-only');
    }
});

// ...and it is no longer in the fetch panel.
t('Cyclic left the fetch panel', () => {
    const html = fs.readFileSync('index.html', 'utf8');
    const up = html.indexOf('upload-toggle-item');
    const uploadBlock = html.slice(0, html.indexOf('id="viewerColumn"'));
    if (/upload-toggle-label[^>]*>Detect Cyclic/.test(uploadBlock)) {
        throw new Error('Detect Cyclic is still in the fetch panel');
    }
    void up;
});




// THE HALF-COLOURS RIDE ON THE COLOUR ARRAY THEY WERE COMPUTED WITH.
//
// Colour arrays are CACHED - recomputed only when one is missing, changes
// length, or is explicitly invalidated - and there are two of them, the plain
// one and the pLDDT one. Held in a field of its own, the half-colour list is
// written only by whichever function last ran, so a cached array gets served
// beside halves belonging to a DIFFERENT segment list, or to the other colour
// mode. The halves then land on whatever bond now sits at that index, and
// carbon bonds come out red - reported exactly that way.
t('half-colours cannot be served beside the wrong segments', () => {
    const src2 = L.src;
    if (/this\.segmentHalfColors/.test(src2)) {
        throw new Error('the half-colours are back in a field of their own, so a'
            + ' cached colour array can be paired with another segment list');
    }
    const grab = (n) => {
        return L.method(n);
    };
    const st = L.staticGet('ELEMENT_COLORS');
    if (!st) throw new Error('ELEMENT_COLORS is gone');
    const C = new Function('DEFAULT_CONTACT_COLOR', 'return class {'
        + grab('_calculateSegmentColors') + grab('_segmentElementHalves')
        + grab('_segmentElementColor') + grab('_colorSegmentPosition')
        + grab('elementAt') + grab('_elementOwnerOf') + grab('sourceGroups')
        + grab('mergedObjectSet') + st
        + ' _getEffectiveColorMode(){return "chain";}'
        + ' getAtomColor(){ return {r:9,g:9,b:9}; }'
        + '}')({ r: 255, g: 255, b: 0 });
    const v = new C();
    v.overlayState = { enabled: false };
    v.multiState = { enabled: false };
    v.sidechainMap = new Map([[0, { owner: 0, el: 'C' }], [1, { owner: 0, el: 'O' }],
        [2, { owner: 0, el: 'C' }], [3, { owner: 0, el: 'C' }]]);

    v.segmentIndices = [{ type: 'L', idx1: 0, idx2: 1, origIndex: 0 }];
    const mixed = v._calculateSegmentColors();
    if (!mixed.halves || !mixed.halves[0]) {
        throw new Error('a two-element bond produced no half-colours');
    }
    if (mixed.halves[0].a.r === mixed.halves[0].b.r) {
        throw new Error('both halves of a carbon-oxygen bond are the same colour');
    }
    // the SAME LENGTH list of all-carbon bonds - the case a length check misses
    v.segmentIndices = [{ type: 'L', idx1: 2, idx2: 3, origIndex: 2 }];
    const plain = v._calculateSegmentColors();
    if (plain.halves[0] !== null) {
        throw new Error('an all-carbon bond was given half-colours');
    }
    // ...and the first array still carries its own, so a cached one is never
    // paired with somebody else's segments
    if (!mixed.halves[0]) {
        throw new Error('the earlier colour array lost its half-colours');
    }
});


// ELEMENT COLOURS CAN BE SWITCHED OFF PER RESIDUE, and are ON by default - so
// the buttons hide rather than reveal. Same asymmetry as Bases and the opposite
// of Side chains: absent means ALL, an empty set means none, and the two must
// stay distinguishable.
function elViewer(owners) {
    const v = new Cls();
    v.currentObjectName = 'obj';
    v.objectsData = { obj: {} };
    v.sidechainOwners = () => new Set(owners);
    v.hasSidechainsFor = (ps) => ps.some((i) => owners.includes(i));
    // elementOwners is the real one, and builds from the table - so this is
    // the table, rather than one more stub that could disagree with it
    v.sidechains = { pos: owners.slice() };
    return v;
}

t('element colours are on until a selection turns them off', () => {
    const v = elViewer([1, 2, 3]);
    if (v.objectsData.obj.elements) throw new Error('a set existed before anything asked');
    if (!v.setElementsFor([2], false)) throw new Error('hiding one changed nothing');
    const e = v.objectsData.obj.elements;
    if (!(e instanceof Set)) throw new Error('no set was materialised');
    if (e.has(2)) throw new Error('the hidden residue is still in the set');
    if (!e.has(1) || !e.has(3)) {
        throw new Error('hiding one residue hid the others - the set was'
            + ' materialised empty instead of full');
    }
    // ...and only residues that HAVE side chains take part. Hiding a residue
    // without one is a no-op either way, so only the SHOW direction proves the
    // filter is there - the same blind spot the Bases test had.
    const w = elViewer([1]);
    w.setElementsFor([7], true);
    if (w.objectsData.obj.elements && w.objectsData.obj.elements.has(7)) {
        throw new Error('a residue with no side chain was added to the element'
            + ' set - there is nothing there to colour');
    }
});

t('turning element colours off actually stops the colouring', () => {
    // the switch has to reach _segmentElementHalves, or the buttons do nothing
    const v = elViewer([0]);
    v.sidechainMap = new Map([[10, { owner: 0, el: 'C' }], [11, { owner: 0, el: 'O' }]]);
    const seg = { idx1: 10, idx2: 11 };
    const before = v._segmentElementHalves(seg);
    if (!before || !before.b) throw new Error('a carbon-oxygen bond has no element colours');
    v.setElementsFor([0], false);
    const after = v._segmentElementHalves(seg);
    if (after) {
        throw new Error('the bond still takes element colours after they were'
            + ' switched off for its residue');
    }
    // ...and back on again
    v.setElementsFor([0], true);
    if (!v._segmentElementHalves(seg)) throw new Error('switching back on did nothing');
});

// A LIGAND ATOM IS AN ATOM. It is a position of the file's own rather than a
// row of the side-chain table, so none of the side-chain machinery knows it -
// which is why colour-by-element skipped ligands entirely until its element was
// captured alongside its name.
t('a ligand atom carries its own name and element out of the file', () => {
    const u = L.utils;
    const m = u.match(/function elementOfAtom\(atom\)[\s\S]*?\n\}/);
    if (!m) throw new Error('elementOfAtom is gone from src/io/parse.js');
    // eslint-disable-next-line no-new-func
    const el = new Function(m[0] + '; return elementOfAtom;')();
    if (el({ element: 'Cl', atomName: 'CL1' }) !== 'CL') {
        throw new Error('the element column was not used - a two-letter element'
            + ' can only be read there');
    }
    if (el({ element: '', atomName: 'N1' }) !== 'N') {
        throw new Error('a blank column left the atom with no element at all');
    }
    // ...and NEVER a two-letter guess off the name: haem names four nitrogens
    // NA, NB, NC, ND, and a guess turns one of them into sodium
    if (el({ element: '', atomName: 'NA' }) !== 'N') {
        throw new Error('a name was read as a two-letter element - that is a'
            + " haem nitrogen in every file that has no element column");
    }
    if (el({ element: '', atomName: '' }) !== '') {
        throw new Error('an element was invented out of nothing');
    }
});

t('a ligand bond takes its colours from the elements it joins', () => {
    // no side chains anywhere: this is the path that did not exist before, and
    // the one a ligand selection is entirely made of
    const v = new Cls();
    v.currentObjectName = 'obj';
    v.objectsData = { obj: {} };
    v.positionTypes = ['L', 'L', 'L'];
    v.positionElements = ['C', 'N', 'C'];
    v.sidechainMap = null;
    v.sidechains = null;
    const h = v._segmentElementHalves({ idx1: 0, idx2: 1, origIndex: 0 });
    if (!h) throw new Error('a carbon-nitrogen ligand bond took no element colours');
    if (h.a) throw new Error('the carbon half was coloured - carbon follows the residue');
    if (!h.b || h.b.b < 200) throw new Error('the nitrogen half is not the nitrogen blue');
    if (v._segmentElementHalves({ idx1: 0, idx2: 2, origIndex: 0 })) {
        throw new Error('an all-carbon ligand bond was given element colours');
    }
    // ...and the switch reaches it, atom by atom: a ligand atom owns itself
    if (!v.hasElementsFor([1])) throw new Error('the row is not offered for a ligand atom');
    if (v.hasElementsFor([9])) throw new Error('offered for a position that has no element');
    if (!v.setElementsFor([1], false)) throw new Error('switching a ligand atom off did nothing');
    if (v._segmentElementHalves({ idx1: 0, idx2: 1, origIndex: 0 })) {
        throw new Error('the bond still takes element colours after the atom was'
            + ' switched off');
    }
    v.setElementsFor([1], true);
    if (!v._segmentElementHalves({ idx1: 0, idx2: 1, origIndex: 0 })) {
        throw new Error('switching the ligand atom back on did nothing');
    }
});

t('an appended side-chain atom is not its own element owner', () => {
    // Appended atoms are type 'L' too and now carry an element in the array as
    // well as in the map. They belong to their residue, so the switch has to
    // stay per residue - one owner, not one per atom.
    const v = new Cls();
    v.positionTypes = ['P', 'L', 'L'];
    v.positionElements = ['', 'C', 'O'];
    v.sidechains = { pos: [0] };
    v.sidechainMap = new Map([[1, { owner: 0, el: 'C' }], [2, { owner: 0, el: 'O' }]]);
    const owners = v.elementOwners();
    if (!owners.has(0)) throw new Error('the owning residue is not an element owner');
    if (owners.has(1) || owners.has(2)) {
        throw new Error('a side-chain atom became its own element owner - its'
            + ' residue and its atoms would then switch separately');
    }
    if (v.elementOwners() !== owners) throw new Error('the owner set is rebuilt every call');
});

t('the Elements row is offered where side chains are', () => {
    const v = elViewer([4]);
    if (!v.hasElementsFor([4])) throw new Error('not offered for a residue with a side chain');
    if (v.hasElementsFor([9])) throw new Error('offered where there is no side chain');
    const sc = L.selectionRows().find((r) => r.id === 'sidechainRow');
    if (!sc || !sc.items.some((i) => i.id === 'elementsShowToggle')) {
        throw new Error('the side-chain row has no Elements toggle');
    }
});


// A TOGGLE SHOWS THE SELECTION'S STATE, AND A MIXED SELECTION IS ITS OWN STATE.
//
// This is the whole reason the +/- pairs went: a pair shows nothing about what
// is currently drawn, so a selection already showing its side chains looked
// exactly like one that was not. A set can be all, none, or SOME - and "some"
// is neither, so it reads indeterminate rather than picking a side. Clicking an
// indeterminate box checks it, which resolves the mixture by turning everything
// on: what "show what I picked" means when half of it already is.
t('the selection toggles show all, none and mixed', () => {
    const nodes = {
        selectionTools: { classList: { toggle() {} }, querySelectorAll: () => [] },
        selectionPanel: { hidden: null }, selectionPanelCount: { textContent: null, title: null },
        contactRow: { hidden: null }, clearAllResidues: { disabled: null },
        contactColorButton: { hidden: null, parentElement: { hidden: null } },
        contactWidthSlider: { hidden: null, value: null },
        sidechainRow: { hidden: null,
            querySelector: (sel) => (sel.indexOf('label') >= 0
                ? { textContent: '' } : { hidden: null }) },
        ...(() => { const p3 = pairNode(3);
            return { sidechainPair: p3, sidechainPlateButton: p3.buttons[2] }; })(),
        elementsShowToggle: (() => {
            const label = { hidden: null };
            return { checked: false, indeterminate: false, hidden: null,
                closest: () => label, label };
        })(),
        mainchainPair: pairNode(),
        contactAddButton: { hidden: null },
        contactDeleteButton: { hidden: null },
    };
    const owners = new Set([1, 2, 3]);
    const run = (picked, shown) => {
        const f = new Function('document', 'getActiveSelection', 'viewerApi',
            'findContact', 'contactSlots',
            SEL_HOST + panelBody + '; return updateSelectionToolsState;')(
            { getElementById: (id) => nodes[id] || null },
            () => picked,
            { renderer: {
                hasSidechainsFor: (p2) => p2.some((i) => owners.has(i)),
                hasElementsFor: (p2) => p2.some((i) => owners.has(i)),
                hasBasesFor: () => false,
                sidechainOwners: () => owners,
                positionTypes: [], visiblePositions: null,
                currentObjectName: 'obj',
                objectsData: { obj: { sidechains: shown } },
            } },
            () => null, () => ({ w: 4, col: 5 }));
        f();
        return nodes;
    };
    // A PROTEIN HAS ONE WAY OF BEING DRAWN, so Show is the whole question and
    // the style menu is not on the row at all - drawn or not.
    let n2 = run([1, 2], new Set([1, 2]));
    if (n2.sidechainPlateButton.hidden !== true || n2.sidechainPair.mode !== 0) {
        throw new Error('a protein with its side chains drawn reads wrong');
    }
    n2 = run([1, 2], new Set());
    if (n2.sidechainPlateButton.hidden !== true || n2.sidechainPair.mode !== 1) {
        throw new Error('a protein with nothing drawn reads wrong');
    }
    // A MIXED selection - one drawn, one not - is neither, so the SWITCH reads
    // indeterminate rather than picking a side and lying about half of it.
    n2 = run([1, 2], new Set([1]));
    if (n2.sidechainPair.indeterminate !== true
        || n2.sidechainPair.checked !== false) {
        throw new Error('a mixed selection did not read as mixed');
    }
    // ...and with nothing selected the controls read blank rather than stale
    n2 = run([], new Set([1, 2]));
    if (n2.sidechainPair.mode !== -1) {
        throw new Error('an empty selection left a stale state');
    }
});

// Elements default ON, so their toggle must read on for an untouched object -
// the opposite of side chains, and the asymmetry is easy to lose.
t('the Elements toggle reads on until it is switched off', () => {
    const nodes = {
        selectionTools: { classList: { toggle() {} }, querySelectorAll: () => [] },
        selectionPanel: { hidden: null }, selectionPanelCount: { textContent: null, title: null },
        contactRow: { hidden: null }, clearAllResidues: { disabled: null },
        contactColorButton: { hidden: null, parentElement: { hidden: null } },
        contactWidthSlider: { hidden: null, value: null },
        sidechainRow: { hidden: null, basesRow: null,
            querySelector: (sel) => (sel.indexOf('label') >= 0
                ? { textContent: '' } : { hidden: null }) },
        basesRow: { hidden: null },
        elementsShowToggle: (() => {
            const label = { hidden: null };
            return { checked: false, indeterminate: false, hidden: null,
                closest: () => label, label };
        })(),
        basesShowToggle: { checked: false, indeterminate: false },
        mainchainPair: pairNode(),
        contactAddButton: { hidden: null },
        contactDeleteButton: { hidden: null },
    };
    const owners = new Set([1, 2]);
    const run = (objData) => {
        new Function('document', 'getActiveSelection', 'viewerApi', 'findContact',
            'contactSlots', SEL_HOST + panelBody + '; return updateSelectionToolsState;')(
            { getElementById: (id) => nodes[id] || null }, () => [1, 2],
            { renderer: {
                hasSidechainsFor: () => true, hasElementsFor: () => true,
                hasBasesFor: () => false, sidechainOwners: () => owners,
                positionTypes: [], visiblePositions: null,
                currentObjectName: 'obj', objectsData: { obj: objData },
            } }, () => null, () => ({ w: 4, col: 5 }))();
        return nodes.elementsShowToggle;
    };
    if (!run({}).checked) {
        throw new Error('an untouched object reads element colours as OFF - absent'
            + ' means all, so it must read on');
    }
    if (run({ elements: new Set() }).checked) {
        throw new Error('an EMPTY set reads as on - empty means none, and it has to'
            + ' stay distinguishable from absent');
    }
    if (!run({ elements: new Set([1]) }).indeterminate) {
        throw new Error('half switched off did not read as mixed');
    }
});

// The same stale index, from the panel's side: the renderer prunes it, and this
// is the second lock on the same door. An index past the end of the coordinate
// array is not a hidden position - it is not a position at all - so it must not
// be tallied at all rather than tallied as "not visible".
t('the toggles ignore a selected position that no longer exists', () => {
    const nodes = {
        selectionTools: { classList: { toggle() {} }, querySelectorAll: () => [] },
        selectionPanel: { hidden: null }, selectionPanelCount: { textContent: null, title: null },
        contactRow: { hidden: null }, clearAllResidues: { disabled: null },
        contactColorButton: { hidden: null, parentElement: { hidden: null } },
        contactWidthSlider: { hidden: null, value: null },
        sidechainRow: { hidden: null, basesRow: null,
            querySelector: (sel) => (sel.indexOf('label') >= 0
                ? { textContent: '' } : { hidden: null }) },
        basesRow: { hidden: null },
        elementsShowToggle: (() => {
            const label = { hidden: null };
            return { checked: false, indeterminate: false, hidden: null,
                closest: () => label, label };
        })(),
        basesShowToggle: { checked: false, indeterminate: false },
        mainchainPair: pairNode(),
        contactAddButton: { hidden: null },
        contactDeleteButton: { hidden: null },
    };
    const run = (picked) => {
        new Function('document', 'getActiveSelection', 'viewerApi', 'findContact',
            'contactSlots', SEL_HOST + panelBody + '; return updateSelectionToolsState;')(
            { getElementById: (id) => nodes[id] || null }, () => picked,
            { renderer: {
                hasSidechainsFor: () => true, hasElementsFor: () => true,
                hasBasesFor: () => false, sidechainOwners: () => new Set([1, 2]),
                positionTypes: [], coords: new Array(6),
                visiblePositions: new Set([0, 1, 2, 3, 4, 5]),
                currentObjectName: 'obj', objectsData: { obj: {} },
            } }, () => null, () => ({ w: 4, col: 5 }))();
        return nodes.mainchainPair;
    };
    if (!run([1, 2]).checked) throw new Error('a fully visible selection did not read as on');
    const t2 = run([1, 2, 99]);
    if (t2.indeterminate || !t2.checked) {
        throw new Error('index 99 - past the end of a 6-position structure - was'
            + ' counted as hidden, so the main chain read as half hidden');
    }
});

// A SELECTOR THAT NAMES ELEMENT TYPES ROTS WHEN THE ELEMENTS CHANGE TYPE. The
// panel disabled `button, select` so its controls leave the tab order with no
// selection - and the +/- buttons then became checkboxes, which that selector
// does not match. Nothing failed: the toggles simply stayed live.
t('the show toggles are disabled along with the rest of the panel', () => {
    const toggles = [{ tag: 'INPUT', disabled: false }, { tag: 'INPUT', disabled: false }];
    const buttons = [{ tag: 'BUTTON', disabled: false }];
    const nodes = {
        selectionTools: {
            classList: { toggle() {} },
            // the real DOM answers by SELECTOR, so the stub must too
            querySelectorAll: (sel) => [
                ...(/button/i.test(sel) ? buttons : []),
                ...(/input/i.test(sel) ? toggles : []),
            ],
        },
        selectionPanel: { hidden: null }, selectionPanelCount: { textContent: null, title: null },
        contactRow: { hidden: null }, clearAllResidues: { disabled: null },
        contactColorButton: { hidden: null, parentElement: { hidden: null } },
        contactWidthSlider: { hidden: null, value: null },
        sidechainRow: { hidden: null, basesRow: null,
            querySelector: (sel) => (sel.indexOf('label') >= 0
                ? { textContent: '' } : { hidden: null }) },
        basesRow: { hidden: null },
        elementsShowToggle: (() => {
            const label = { hidden: null };
            return { checked: false, indeterminate: false, hidden: null,
                closest: () => label, label };
        })(),
        basesShowToggle: { checked: false, indeterminate: false },
        mainchainPair: pairNode(),
        contactAddButton: { hidden: null },
        contactDeleteButton: { hidden: null },
    };
    const run = (picked) => new Function('document', 'getActiveSelection', 'viewerApi',
        'findContact', 'contactSlots', SEL_HOST + panelBody + '; return updateSelectionToolsState;')(
        { getElementById: (id) => nodes[id] || null }, () => picked,
        { renderer: {
            hasSidechainsFor: () => true, hasElementsFor: () => true,
            hasBasesFor: () => false, sidechainOwners: () => new Set([1]),
            positionTypes: [], coords: new Array(6), visiblePositions: null,
            currentObjectName: 'obj', objectsData: { obj: {} },
        } }, () => null, () => ({ w: 4, col: 5 }))();
    run(null);
    if (!toggles.every((e) => e.disabled)) {
        throw new Error('a checkbox stayed enabled with nothing selected - it is'
            + ' still tabbable and still clickable');
    }
    if (!buttons.every((e) => e.disabled)) throw new Error('the buttons stayed enabled');
    run([1]);
    if (toggles.some((e) => e.disabled) || buttons.some((e) => e.disabled)) {
        throw new Error('the panel stayed disabled WITH a selection, so the check'
            + ' above only proves everything is dead');
    }
});

// THREE OF THESE READ "Show". A sighted user tells them apart by the row label
// beside them; a screen reader announces the control on its own, so without a
// name of its own each is just "Show, checkbox" three times over. The +/- pair
// carried aria-labels for the same reason and they went with the buttons.
t('every selection toggle has a name of its own', () => {
    const items = L.selectionItems();
    const seen = new Set();
    // THE PAIRS, whose two buttons say only "Show" and "Hide" - three times
    // over on this panel - so the GROUP is what has to carry the name.
    // ...and the switches, which say one word each and repeat it in the same
    // way. Every one of them is announced by its aria, so every one must have
    // one and no two may share it.
    for (const id of ['sidechainPair', 'mainchainPair', 'elementsShowToggle']) {
        if (!items[id]) throw new Error('no ' + id);
        const label = items[id].aria;
        if (!label) throw new Error(id + ' has no aria-label: it is announced by'
            + ' its visible text, and those repeat across the panel');
        if (seen.has(label)) {
            throw new Error('two controls share the name "' + label + '"');
        }
        seen.add(label);
    }
    // A LIST OF STYLES WITH "NOT DRAWN" IN IT is what this row stopped being:
    // Show says whether, Plate says which.
    if (items.sidechainModeSelect) throw new Error('the three-way menu is back');
});

};

if (require.main === module) {
    module.exports();
    const { pass, fail } = require('../lib/lifted.js').getCounts();
    console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
    process.exit(fail ? 1 : 0);
}
