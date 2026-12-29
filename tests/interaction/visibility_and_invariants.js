// Interaction suite: visibility_and_invariants
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, t, eq } = require('../lib/lifted.js');
const { cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer } = require('../lib/interaction_helpers.js');

module.exports = function run() {
// READING AND WRITING A PER-OBJECT SET WHEN SEVERAL OBJECTS ARE MERGED.
//
// Everything an object remembers about its residues is keyed by position
// index, written against its own array: which show base plates, which show
// element colours, which are hidden, which were given a colour. Merged, only
// the first object still numbers from zero - so every one of those sets, read
// raw, lands on the first object's residues.
function xlateViewer() {
    const v = new Cls();
    // ...and what setBasesFor calls when it changes something - see baseViewer
    v.invalidated = 0; v.reloaded = 0;
    v._invalidateSegmentCache = function () { this.invalidated++; };
    v.reloadDrawn = function () { this.reloaded++; };
    v.coords = new Array(5).fill(0);
    v.positionTypes = ['D', 'D', 'D', 'P', 'P'];
    v.objectsData = { A: {}, B: {} };
    v.currentObjectName = 'A';
    v.overlayState = { enabled: false, frameIdMap: null };
    v.multiState = { enabled: true, sourceNames: ['A', 'B'],
        sourceOffsets: [0, 3], sourceFrames: [0, 2], sourceIdMap: [0, 0, 0, 1, 1] };
    return v;
}

t('a merged position knows which object it came from', () => {
    const v = xlateViewer();
    eq(v.ownerOf(0).name, 'A', 'first object');
    eq(v.ownerOf(4).name, 'B', 'second object');
    eq(v.ownerOf(4).local, 1, 'in its own numbering');
    eq(v.ownerOf(4).frame, 2, "and its own frame, not the viewer's");
    // a side-chain atom answers for the residue it grows out of: its own index
    // is past every source's range and means nothing to any object
    v.coords = new Array(6).fill(0);
    v.sidechainMap = new Map([[5, { owner: 4 }]]);
    v.multiState.sourceIdMap = [0, 0, 0, 1, 1];
    eq(v.ownerOf(5).name, 'B', 'the atom belongs to its residue');
    eq(v.ownerOf(5).local, 1, 'at the residue');
    // and with nothing merged there is nothing to translate
    v.multiState.enabled = false;
    eq(v.ownerOf(0), null, 'a lone object numbers from zero already');
});

t('a per-object set is read at that object\'s offset', () => {
    const v = xlateViewer();
    // B hides its second residue: local 1, merged 4
    v.objectsData.B.hiddenBackbone = new Set([1]);
    const hid = v.mergedObjectSet('hiddenBackbone', 'none');
    eq(Array.from(hid).join(','), '4', "B's own numbering, translated");
    // null means NONE for this one, so A contributes nothing
    if (hid.has(0) || hid.has(1)) throw new Error('A was hidden too');
});

t('null means all, and only when every object is untouched', () => {
    const v = xlateViewer();
    eq(v.mergedObjectSet('bases', 'all'), null, 'nobody has asked');
    // B hides one of its plates; A has never been touched, so A keeps ALL of
    // its own - if it contributed nothing, switching a plate off in one object
    // would hide every plate in the other.
    v.objectsData.B.bases = new Set([0]);
    const on = v.mergedObjectSet('bases', 'all');
    eq(Array.from(on).sort((a, b) => a - b).join(','), '0,1,2,3',
        'A entire, and the one B kept');
});

t('the merged set is cached until one of the sets behind it changes', () => {
    const v = xlateViewer();
    v.objectsData.A.bases = new Set([0]);
    const first = v.mergedObjectSet('bases', 'all');
    eq(v.mergedObjectSet('bases', 'all'), first, 'same answer, same object');
    // the GPU mesh signature compares this BY IDENTITY, so a new set every
    // read would rebuild the mesh every frame, and a stale one would never
    v.objectsData.A.bases = new Set([0, 1]);
    if (v.mergedObjectSet('bases', 'all') === first) {
        throw new Error('the cache outlived the set it was built from');
    }
});

t('a write lands on the object that owns the residue', () => {
    const v = xlateViewer();
    // merged 0 is A's residue 0; merged 4 is B's residue 1
    const groups = v.writeGroups([0, 4]);
    eq(groups.length, 2, 'two objects touched');
    const byName = {};
    for (const g of groups) byName[g.name] = g.positions.join(',');
    eq(byName.A, '0', "A's own index");
    eq(byName.B, '1', "B's own index");
});

t('hiding a base in the second object does not touch the first', () => {
    const v = xlateViewer();
    // merged 3 and 4 are B's residues, but only D/R positions take part
    v.positionTypes = ['D', 'D', 'D', 'D', 'D'];
    eq(v.setBasesFor([4], false), true, 'something changed');
    eq(v.objectsData.A.bases, undefined, 'A was not touched at all');
    const b = v.objectsData.B.bases;
    if (!(b instanceof Set)) throw new Error('B has no set');
    // B's set is materialised from B'S OWN nucleotides - two of them, 0 and 1 -
    // not from every nucleotide on screen
    eq(Array.from(b).sort().join(','), '0', 'B kept its first and lost its second');
});

t('a contact is resolved among its own object\'s positions', () => {
    const v = xlateViewer();
    v.chains = ['A', 'A', 'A', 'A', 'A'];
    v.residueNumbers = [1, 2, 3, 1, 2];
    // BOTH objects have a chain A with residues 1 and 2. Unwindowed, this
    // contact would resolve to the first object's residues whichever object
    // stored it.
    const c = ['A', 1, 'A', 2, 1.0];
    const inA = v._resolveContactToIndices(c, 5, v.localRangeOf('A'));
    const inB = v._resolveContactToIndices(c, 5, v.localRangeOf('B'));
    eq(inA.idx1 + ',' + inA.idx2, '0,1', 'A\'s own residues');
    eq(inB.idx1 + ',' + inB.idx2, '3,4', 'B\'s own residues');
    // ...and an index-pair contact is in its object's numbering too
    const d = v._resolveContactToIndices([0, 1, 1.0], 5, v.localRangeOf('B'));
    eq(d.idx1 + ',' + d.idx2, '3,4', 'offset onto B');
});

t('nothing writes a bond list back onto an object', () => {
    // setCoords used to persist the bonds it was handed onto the current
    // object, which made object.bonds a cache pretending to be data. Two
    // faults came out of it: a MERGED list, whose indices are offsets into an
    // array of several objects, could be stored on one of them and outlive the
    // merge; and an edit that left the list in the old numbering was quietly
    // healed on the next load, until a path turned up where no frame carried
    // bonds of its own and the stale list was all there was.
    //
    // The object's list is DECLARED now - addFrame writes it, an edit
    // renumbers it, _resolvedFrame reads it as the fallback for a frame with
    // none of its own - and nothing writes it from the draw path.
    const src4 = L.src;
    const at = src4.indexOf('        setCoords(');
    const body = src4.slice(at, at + 2500);
    if (/objectsData\[this\.currentObjectName\]\.bonds = bonds/.test(body)) {
        throw new Error('setCoords is writing bonds back onto the object again');
    }
    // ...and it still READS them, which is what a frame without its own needs
    if (!/objectsData\[this\.currentObjectName\]\.bonds\b/.test(body)) {
        throw new Error('a frame with no bonds of its own no longer falls back'
            + " to the object's list");
    }
    // the two places that legitimately set it
    if (!/object\.bonds = data\.bonds/.test(src4)) {
        throw new Error('addFrame no longer records the bonds a frame declares');
    }
    if (!/key: 'bonds'[\s\S]{0,300}remap: remapIndexPairs/.test(src4)) {
        throw new Error("an edit no longer renumbers the object's bond list,"
            + ' which nothing else will now heal');
    }
});

// EACH OBJECT KEEPS ITS OWN COLOUR SCHEME.
//
// A flat colour per object reads well for two copies of one protein and badly
// for everything else: a dimer beside a monomer should look like a dimer and a
// monomer, which is what each looks like on its own. So 'auto' is resolved per
// SOURCE, from that source's own chains and its own PAE.
t('a merge resolves auto colour per object, from that object\'s own data', () => {
    const v = mergeViewer();
    // A has one chain, B has two
    v.objectsData.B.frames[1].chains = ['B', 'C'];
    const m = v._mergeObjects(['A', 'B']);
    eq(m.sourceAutoColors.join(','), 'rainbow,chain',
        'a monomer rainbows, a two-chain object colours by chain');
    // ...and a predicted model by confidence, whichever object it is
    v.objectsData.B.frames[1].pae = [[0, 1], [1, 0]];
    eq(v._mergeObjects(['A', 'B']).sourceAutoColors.join(','), 'rainbow,plddt',
        'PAE wins for the object that has it');
});

t('a position resolves auto to its own object\'s answer', () => {
    const v = new Cls();
    v.coords = new Array(5).fill(0);
    v.overlayState = { enabled: false, frameIdMap: null };
    v.multiState = { enabled: true, sourceIdMap: [0, 0, 0, 1, 1],
        sourceNames: ['A', 'B'], sourceOffsets: [0, 3],
        sourceAutoColors: ['rainbow', 'chain'] };
    v.resolvedAutoColor = 'object';
    eq(v._autoColorFor(0), 'rainbow', "the first object's answer");
    eq(v._autoColorFor(4), 'chain', "the second object's answer");
    // without a position there is no per-object answer to give
    eq(v._autoColorFor(undefined), 'object', 'the merge as a whole');
});

// ...and the chain scheme has to stay legible across the join. Chain ids are
// unique inside a file and nowhere else: both structures have a chain A.
t('the same chain id in two objects is not the same colour', () => {
    const v = new Cls();
    v.coords = new Array(4).fill(0);
    v.chains = ['A', 'A', 'A', 'A'];
    v.objectsData = { one: {}, two: {} };
    v.currentObjectName = 'one';
    v.overlayState = { enabled: false, frameIdMap: null };
    v.multiState = { enabled: true, sourceIdMap: [0, 0, 1, 1],
        sourceNames: ['one', 'two'], sourceOffsets: [0, 2] };
    v._chainColorKeys = ['one|A', 'one|A', 'two|A', 'two|A'];
    if (v.chainKeyAt(0) === v.chainKeyAt(3)) {
        throw new Error('both objects\' chain A share a colour key');
    }
    // BY NAME, not by position in the merge: an object is source 0 alone and
    // source 1 beside another, and keying on that moved its colours every time
    // something else was switched on or off.
    eq(v.chainKeyFor('A', 'two'), 'two|A', 'keyed by the object it belongs to');
    eq(v.chainKeyFor('A', 'two'), v.chainKeyAt(2),
        'and the same key a position gives');
    // with only one object loaded the key IS the chain id, so every
    // single-structure session keeps the colours it has always had
    v.objectsData = { one: {} };
    v._chainColorKeys = null;
    eq(v.chainKeyAt(0), 'A', 'a lone object keys by chain alone');
    eq(v.chainKeyFor('A', 'one'), 'A', 'and so does the lookup');
});

// ...AND THE SLOTS COVER EVERY LOADED OBJECT, drawn or not: an object's
// colours must not move when its neighbour is switched off, and the sequence
// strip asks for the colours of the object it is showing, which may be hidden.
//
// EACH OBJECT NUMBERS ITS OWN CHAINS FROM ZERO. They used to run in one
// sequence across every loaded object, so an object's colours depended on what
// was loaded BEFORE it - a ribosome opened in one set of chain colours alone
// and another set with a peptide loaded first. The running sequence was there
// to keep two merged objects from sharing a chain colour; stability won (see
// tests/multi_object.py, which records what that costs).
t('a chain keeps its colour whatever else is loaded', () => {
    const v = new Cls();
    v.objectsData = {
        one: { frames: [{ chains: ['A', 'A', 'B'] }] },
        two: { frames: [{ chains: ['A'] }] },
    };
    v.currentObjectName = 'one';
    v.chains = [];
    v._chainColorKeys = null;
    v._buildChainIndexMap();
    const before = new Map(v.chainIndexMap);
    eq(before.get('one|A'), 0, "the first object's chains come first");
    eq(before.get('one|B'), 1, 'in order');
    eq(before.get('two|A'), 0, 'and the next object starts from zero as well');
    // ...whatever is on screen
    v.multiState = { enabled: true, sourceNames: ['two'], sourceOffsets: [0],
        sourceIdMap: [0] };
    v._buildChainIndexMap();
    eq(v.chainIndexMap.get('two|A'), 0,
        'the second object kept its slot with the first one hidden');
    // ...AND WHATEVER ORDER THEY LOADED IN. This is the report: the same object
    // put last in the loaded order keeps the colours it had when it was first.
    v.objectsData = {
        two: { frames: [{ chains: ['A'] }] },
        one: { frames: [{ chains: ['A', 'A', 'B'] }] },
    };
    v.multiState = null;
    v._buildChainIndexMap();
    eq(v.chainIndexMap.get('one|A'), 0, 'loaded second, the same first colour');
    eq(v.chainIndexMap.get('one|B'), 1, 'and the same second');
});

// STRUCTURAL EDITS RUN ON ONE OBJECT. Copy, Cut and Delete rewrite an object's
// frames and renumber everything keyed to them, all of it written against that
// object's own array - so the merge is put down for the duration.
t('an edit sees its object alone, with the selection in that object\'s numbering', () => {
    const v = shownViewer();
    v.setShownObjects(['A', 'B']);
    // a selection spanning both objects: A's residue 1, B's residue 1
    v.residueSelection = new Set([1, 4]);
    v.visibilityModel = { positions: new Set([0, 1, 2, 3, 4]), chains: new Set() };
    v.currentObjectName = 'B';
    let sawMerge = null;
    let sawSel = null;
    const out = v._editOneObject(() => {
        sawMerge = v.multiState.enabled;
        sawSel = Array.from(v.residueSelection).join(',');
        return 'done';
    });
    eq(out, 'done', 'the edit ran');
    eq(sawMerge, false, 'with the merge down');
    eq(sawSel, '1', "and only B's own residue, in B's numbering");
    eq(v.multiState.enabled, true, 'and the merge is picked back up');
    eq(v.multiState.sourceNames.join(','), 'A,B', 'with the same objects');
});

t('an object made by an edit ends up on screen', () => {
    const v = shownViewer();
    v.setShownObjects(['A', 'B']);
    v.residueSelection = new Set([0]);
    v.visibilityModel = { positions: new Set(), chains: new Set() };
    v._editOneObject(() => {
        // what Copy does: makes an object and switches to it
        v.objectsData.C = { frames: [{ coords: [[0, 0, 0]], chains: ['A'] }] };
        v.currentObjectName = 'C';
    });
    // a copy that lands off screen looks like a copy that never happened
    eq(v.drawnObjects().join(','), 'A,B,C', 'the new object is drawn too');
});

t('the selection of one object is not the selection of another', () => {
    const v = shownViewer();
    v.setShownObjects(['A', 'B']);
    v.residueSelection = new Set([0, 1, 3]);
    eq(Array.from(v.selectionForObject('A')).join(','), '0,1', "A's share");
    eq(Array.from(v.selectionForObject('B')).join(','), '0', "B's share, renumbered");
    v.residueSelection = new Set([0]);
    eq(v.selectionForObject('B'), null, 'nothing of B was selected');
});

// THE PANEL RELOADS WHAT IS DRAWN, NEVER "THE FRAME".
//
// Side chains, bases, contacts and the cyclic toggle all change the coordinate
// array rather than its colours, so each reloads after writing. Reloading the
// FRAME rebuilds the current object alone - which with several objects merged
// throws the rest of them off the screen, and reads as the toggle deleting
// them.
t('nothing in the app reloads a single frame behind the merge\'s back', () => {
    const app = L.app;
    const hits = app.split('\n')
        .map((l, k) => [k + 1, l])
        .filter(([, l]) => /_loadFrameData\s*\(/.test(l) && !/reloadDrawn/.test(l));
    if (hits.length) {
        throw new Error('src/app/ calls _loadFrameData directly at line(s) '
            + hits.map(([k]) => k).join(', ')
            + ' - use reloadDrawn, which keeps a multi-object view together');
    }
    // ...and reloadDrawn actually knows about the merge
    const mol = L.src;
    const body = L.method('reloadDrawn');
    if (!/multiState[\s\S]*_applyShownObjects/.test(body)) {
        throw new Error('reloadDrawn no longer rebuilds the merge');
    }
});

// ...AND THE OVERLAY IS NOT AN OBJECT MERGE. It puts every frame of ONE object
// in the array, so chain A is the same chain A in all of them; keyed per source
// the same chain would come out a different colour in every frame, which is not
// what the overlay has ever looked like.
t('the overlay does not get one chain colour per frame', () => {
    const src5 = L.src;
    const at = src5.indexOf('this._chainColorKeys = (loaded.length > 1)');
    if (at < 0) throw new Error('the chain colour keys are gone');
    const around = src5.slice(at - 700, at + 200);
    // the name comes from the MERGE's sources, and the overlay is not one of
    // them - its frames all belong to the same object, and keying per frame
    // would colour one chain differently in every frame
    if (!/ms && ms\.enabled\) \? this\.sourceGroups\(\) : null/.test(around)) {
        throw new Error('the chain colour key is built for any merge, so the'
            + ' overlay would colour one chain differently in every frame');
    }
});

// THE OVERLAY BUTTON SAYS WHETHER OVERLAY IS ON, whoever turned it off.
// Showing several objects puts the overlay down on its way in, and the button
// used to be styled only by the toggle that could no longer be the only way
// the state moved - leaving it lit over a view that was not overlaid, so the
// next press would turn overlay ON while reading as off.
t('the overlay button follows the state, not just the button', () => {
    const src6 = L.src;
    if (!/_syncOverlayButton\(\) \{/.test(src6)) {
        throw new Error('the overlay button styling is not shared');
    }
    for (const fn of ['_enterOverlayMode', '_exitOverlayMode']) {
        const body = L.method(fn);
        if (!/_syncOverlayButton\(\)/.test(body)) {
            throw new Error(fn + ' changes the overlay state without telling the button');
        }
    }
});

// A MERGE IS REBUILT FOR REASONS THAT ARE NOT A CHANGE OF OBJECTS - a frame
// step, a side chain, a contact - and those must not undo what the user did.
t('rebuilding the merge keeps what was hidden and what was selected', () => {
    const v = shownViewer();
    v.setShownObjects(['A', 'B']);
    // B becomes the current object, on the frame it was parked on
    v.currentObjectName = 'B';
    v.currentFrame = 1;
    // hide the last position and select another, both in merged indices
    v.visibilityModel = { positions: new Set([0, 1, 2, 3]), chains: new Set(),
        heatmapBoxes: [], visibilityMode: 'explicit' };
    v._saveVisibilityToObjects();
    v.residueSelection = new Set([4]);
    v.setVisibility = function (patch) { this.mask = patch; };

    // the same objects again: what a frame step does
    // ...and a pan the user made since the merge began
    v.viewerState.center = { x: 7, y: 8, z: 9 };
    v.viewerState.extent = 42;
    v._applyShownObjects();
    eq(Array.from(v.mask.positions).sort((a, b) => a - b).join(','), '0,1,2,3',
        'the hidden position stayed hidden');
    eq(v.viewerState.center.x, 7, 'the view was not re-framed under the user');
    eq(v.viewerState.extent, 42, 'nor re-zoomed');
    eq(v.residueSelection ? Array.from(v.residueSelection).join(',') : 'null', '4',
        'and the selection survived a rebuild that changed no objects');

    // ...and switching an object OFF keeps what belongs to the one still on
    // screen. Position 4 is B's, so it goes; nothing of A was selected.
    v.residueSelection = new Set([1, 4]);
    v.setShownObjects(['A']);
    eq(v.residueSelection ? Array.from(v.residueSelection).join(',') : 'null', '1',
        "A's residue stayed selected and B's went with B");
});

t('a hidden residue of the second object is not read as the first object\'s', () => {
    const v = shownViewer();
    v.setShownObjects(['A', 'B']);
    v.currentObjectName = 'B';
    v.currentFrame = 1;
    // B is positions 3 and 4; hide 4, so the live mask is {0,1,2,3}
    v.visibilityModel = { positions: new Set([0, 1, 2, 3]), chains: new Set(),
        heatmapBoxes: [], visibilityMode: 'explicit' };
    v._saveVisibilityToObjects();
    v._applyShownObjects();
    // Read as B's OWN numbering, the live mask {0,1,2,3} says B's residues 0
    // and 1 are both visible - so the position the user hid comes back.
    if (!v.mask.positions.has(3)) {
        throw new Error("B's visible position was hidden");
    }
    if (v.mask.positions.has(4)) {
        throw new Error('the hidden position came back - the live mask was read'
            + " as if it were in B's own numbering");
    }
    // ...and A, which nobody touched, is whole
    for (const i of [0, 1, 2]) {
        if (!v.mask.positions.has(i)) throw new Error('A lost position ' + i);
    }
});

t('an object loaded while several are shown joins them', () => {
    const v = shownViewer();
    v.setShownObjects(['A', 'B']);
    v.objectsData.C = { frames: [] };
    v.addObject = Cls.prototype.addObject;
    // just the first lines of addObject matter here: the rest wants a DOM
    try { v.addObject('C'); } catch (e) { /* the UI half is not lifted */ }
    if (!v.shownObjects.has('C')) {
        throw new Error('a newly loaded object is invisible while others are shown');
    }
    // ...but a session that never touched the list keeps its default, which is
    // what makes "just the one being edited" the resting state
    const w = shownViewer();
    try { w.addObject = Cls.prototype.addObject; w.addObject('C'); } catch (e) { /* as above */ }
    eq(w.shownObjects, null, 'nothing was written down for an untouched list');
});

// PLAYBACK MUST NOT DROP THE OTHER OBJECTS.
//
// Five paths move to a frame outside setFrame - the animation timer, the loop
// back to frame 0, the recorder, the render loop's catch-up and the capture
// sweep - and every one of them tested the OVERLAY alone before loading. With
// several objects merged, loading "the frame" rebuilds the current object by
// itself, so pressing play dropped the other structures on the first tick.
t('every playback path loads through the one rule', () => {
    const mol = L.src;
    const body = L.method('_loadFrameForPlayback');
    if (!/overlayState[\s\S]*multiState[\s\S]*_applyShownObjects/.test(body)) {
        throw new Error('the playback rule no longer covers both merges');
    }
    // ...and nothing near an animation still tests the overlay on its own
    const suspects = mol.split('\n').map((l, k) => [k + 1, l])
        .filter(([, l]) => /_loadFrameData\(/.test(l));
    for (const [line, text] of suspects) {
        const around = mol.split('\n').slice(Math.max(0, line - 6), line).join(' ');
        // ...the rule's own body excepted, which is where that test belongs
        if (/overlayState\.enabled/.test(around)
            && !/_loadFrameForPlayback\(/.test(around)
            && !/multiState[\s\S]*_applyShownObjects/.test(around)) {
            throw new Error('line ' + line + ' guards a frame load on the overlay'
                + ' alone - a multi-object view would lose everything but the'
                + ' current object');
        }
    }
});

// A MERGE OF BIG STRUCTURES MUST NOT BLOW THE STACK.
//
// `out.push(...src)` passes every element as an argument: measured here, a
// hundred thousand is fine and a hundred and twenty-five thousand throws. Both
// merges concatenate whole per-position arrays, and both are reachable with
// structures that size - a capsid overlaid on itself, or two of them shown at
// once - where the failure is a RangeError in the middle of a load.
t('the merges do not spread whole arrays into push', () => {
    const cap = 200000;
    const big = new Array(cap).fill(1);
    let spreadThrows = false;
    try { const o = []; o.push(...big); } catch (e) { spreadThrows = true; }
    if (!spreadThrows) throw new Error('this engine spreads ' + cap
        + ' arguments - pick a bigger array for this test');

    const mol = L.src;
    for (const fn of ['_mergeFrameRange', '_mergeObjects']) {
        const at = mol.indexOf('        ' + fn + '(');
        if (at < 0) throw new Error(fn + ' is gone');
        // ...code only: the comment above each fix names the pattern it
        // replaced, and a grep that cannot tell the two apart would fail on
        // the explanation for why it passes.
        const body = mol.slice(at, mol.indexOf('\n        }\n', at))
            .split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
        const bad = body.match(/push\(\.\.\.[a-zA-Z]/g);
        if (bad) throw new Error(fn + ' spreads an array into push (' + bad.length
            + ' place(s)) - a structure over about 100k positions throws');
    }
});

t('Hide all survives a rebuild - an empty mask is an answer', () => {
    const v = shownViewer();
    v.setShownObjects(['A', 'B']);
    v.currentFrame = 1;
    // what Hide all leaves: a mask that names nothing, in explicit mode
    v.visibilityModel = { positions: new Set(), chains: new Set(),
        heatmapBoxes: [], visibilityMode: 'explicit' };
    v._saveVisibilityToObjects();
    v._applyShownObjects();
    eq(v.mask.positions.size, 0,
        'everything came back on screen - an empty mask was read as "nobody has'
        + ' said anything" rather than as "nothing is visible"');
    eq(v.mask.visibilityMode, 'explicit', 'and it is explicit, not default');
});

// PICKING WHICH OBJECT TO EDIT DOES NOT CHANGE THE PICTURE.
//
// A switch restores the new object's camera, clip, style and visibility mask -
// right for one object at a time, and wrong the moment two are on screen: both
// structures are in front of you, framed together, and swinging to one
// object's saved pose throws the other off the screen. Same complaint as
// clicking a name hiding the other, in a different disguise.
t('switching the edited object leaves a merged picture alone', () => {
    const src7 = L.src;
    const at = src7.indexOf('_switchToObject(newObjectName, opts) {');
    if (at < 0) throw new Error('_switchToObject is gone');
    const body = src7.slice(at, src7.indexOf('\n        setFrame(', at));

    // the four things a switch restores, each gated on the merge
    const gate = /merged/;
    for (const [what, probe] of [
        ['the camera', /this\.viewerState = merged \?/],
        ['the clip', /if \(!merged\) \{[\s\S]*?this\.clipNear =/],
        ['the style', /if \(!merged && saved\.style/],
        ['the visibility mask', /if \(mergedMask\) \{[\s\S]*?heatmapBoxes/],
    ]) {
        if (!probe.test(body)) {
            throw new Error(what + ' is restored from the new object even when'
                + ' several are on screen');
        }
    }
    if (!gate.test(body)) throw new Error('nothing asks whether a merge is up');

    // ...and the mask is not FILED under one object either: it covers
    // everything drawn, so saving it whole would write another object's hidden
    // residues into this one's record
    if (/visibilityState = \{[\s\S]{0,200}new Set\(this\.visibilityModel\.positions\)/.test(body)) {
        throw new Error('the whole merged mask is saved onto the object being'
            + ' switched away from');
    }
    if (!/_saveVisibilityToObjects\(\)/.test(body)) {
        throw new Error('the switch no longer files the mask per object');
    }
});

// THE MASK IS FILED UNDER THE OBJECT IT DESCRIBES, and with several merged it
// describes all of them. Saved whole under whichever object happens to be
// current, it writes another object's hidden residues into this one's record -
// and on a plain load of two structures the SECOND one came up invisible with
// its eye showing open, because the first object's mask had been filed under
// it and read back as its own.
t('each object is filed with its own share of the mask', () => {
    const v = mergedViewer();
    v.currentObjectName = 'B';
    v.currentFrame = 1;
    // everything visible except B's second position
    v.visibilityModel = { positions: new Set([0, 1, 2, 3]), chains: new Set(),
        heatmapBoxes: [], visibilityMode: 'explicit' };
    v._saveVisibilityToObjects();
    eq(Array.from(v.objectsData.A.visibilityState.positions).join(','), '0,1,2',
        "A's three positions, in A's numbering");
    eq(Array.from(v.objectsData.B.visibilityState.positions).join(','), '0',
        "B's first only, in B's numbering - not the merged 3");
});

t('an object nobody has touched is drawn whole, an emptied one is not', () => {
    const v = mergedViewer();
    // A: no record at all. B: a record that names nothing, explicitly.
    delete v.objectsData.A.visibilityState;
    v.objectsData.B.visibilityState = { positions: new Set(), chains: new Set(),
        heatmapBoxes: [], visibilityMode: 'explicit' };
    v.currentFrame = 1;
    v._applyShownObjects();
    eq(Array.from(v.mask.positions).sort((a, b) => a - b).join(','), '0,1,2',
        'A entire and nothing of B');
});

// EVERY OBJECT CAN BE SWITCHED OFF, and an empty canvas is a picture you are
// allowed to ask for. The shown set therefore has three states, not two: null
// is the default (the object being edited, alone), a non-empty set is those
// objects, and an EMPTY set is nothing at all.
// ...AND AN EMPTY CANVAS ANSWERS NO CLICKS. The screen positions are written
// once per DRAWN frame and stamped with screenFrameId; a frame that draws
// nothing never runs the projection loop, so the stamps from the last real
// frame stayed valid and the picker went on answering out of them. With every
// object switched off, a click on blank canvas selected a residue and a double
// click selected a whole chain of a molecule that was not on screen.
// tests/pick_empty.py is the same fault, clicked in a browser.
t('an empty canvas retires the screen positions it no longer has', () => {
    const src = L.src;

    // Behavioral check: _invalidateScreenProjection increments screenFrameId
    // and clears any pending GPU projection so retired coordinates cannot answer picks.
    const v = mk();
    v.screenFrameId = 5;
    v._pickPending = { coords: [] };
    v._invalidateScreenProjection = new Function(
        'return function ' + L.method('_invalidateScreenProjection'))();
    v._invalidateScreenProjection();
    eq(v.screenFrameId, 6, '_invalidateScreenProjection must bump screenFrameId');
    eq(v._pickPending, null, '_invalidateScreenProjection must clear _pickPending');

    // every place the coordinate array is emptied says so
    for (const [what, at] of [
        ['switching every object off', src.indexOf('if (!names.length) {')],
        ['no object at all', src.indexOf('if (!this.currentObjectName) {\n' +
            '                this.currentFrame = -1;')],
    ]) {
        if (at < 0) throw new Error('the branch for ' + what + ' has moved');
        if (!/_invalidateScreenProjection\(\)/.test(src.slice(at, at + 400))) {
            throw new Error(what + ' empties the coordinates and leaves the'
                + ' screen positions of the last frame clickable');
        }
    }

    // THE BASE PLATES are screen-space outlines of their own, filled only by
    // the CPU cartoon pass - so the tube style and the GPU path inherited the
    // last cartoon frame's, at the rotation it was drawn at.
    const pick = src.indexOf('pickResidueAt(clientX, clientY) {');
    const pickBody = src.slice(pick, src.indexOf('\n        }', src.indexOf('_pickedContact', pick)));
    if (!/_naPickId === fid/.test(pickBody)) {
        throw new Error('the nucleic base plates are picked without asking'
            + ' which frame drew them');
    }
    const cart = L.cartoon;
    if (!/renderer\._naPickId = fid;/.test(cart)) {
        throw new Error('nothing stamps the base plates, so they can never be'
            + ' picked at all');
    }
});

t('everything can be switched off, and the objects survive it', () => {
    const v = shownViewer();
    eq(v.drawnObjects().join(','), 'A', 'the resting state');
    eq(v.setShownObjects([]), true, 'switching everything off is a change');
    eq(v.drawnObjects().length, 0, 'nothing is drawn');
    eq(v.coords.length, 0, 'and nothing is loaded to draw');
    eq(Object.keys(v.objectsData).length, 2, 'both objects are still there');
    eq(v.multiState.enabled, false, 'and no merge is left behind');
    // ...and back
    eq(v.setShownObjects(['B']), true, 'switching one back on is a change');
    eq(v.drawnObjects().join(','), 'B', 'that object alone');
    if (!v.coords.length) throw new Error('nothing was loaded for it');
});

// ONE FIELD LIST, WALKED BY EVERY LIFECYCLE OPERATION. Each per-object field
// keyed by position has to survive six things - a merge reading it up, a write
// coming down, an edit renumbering it, a session saving and restoring it - and
// each of those was written out field by field, so each was a place to forget
// one. They were forgotten repeatedly: a Copy that carried no colours, a
// Delete that left the ligand bonds pointing at whatever had moved into their
// slots.
t('the per-object fields are declared once and walked, not listed per operation', () => {
    const mol = L.src;
    const app = L.app;

    // the renumbering is a loop over the list, not a paragraph per field
    const remap = mol.slice(mol.indexOf('_renumberObjectState(src, dst, map, selected) {'),
        mol.indexOf('_remapSidechains(')).replace(/\s+/g, ' ');
    if (!/for \(const field of OBJECT_STATE\)/.test(remap)) {
        throw new Error('the renumbering no longer walks the field list');
    }
    for (const gone of ['sidechainColor', 'hiddenBackbone', 'contacts']) {
        if (new RegExp("'" + gone + "'").test(remap)) {
            throw new Error(gone + ' is named in the renumbering again - that'
                + ' is the field-by-field version coming back');
        }
    }
    // an entry with no renumbering says so explicitly, rather than by absence
    if (!/remap: null/.test(mol)) {
        throw new Error('a field with no renumbering is left out of the list'
            + ' rather than named with remap: null');
    }
    // the save and the restore walk it too
    if (!/objectStateToJSON\(objectData\)/.test(app)
        || !/objectStateFromJSON\(/.test(app)) {
        throw new Error('the session save and restore are back to naming'
            + ' fields one by one');
    }
    // ...and what an absent value means is the field's business, not the
    // caller's: passing 'all' where the field says 'none' inverts it
    const callers = (mol + app
        + L.cartoon
        + readPaintGL())
        .match(/mergedObjectSet\('[a-zA-Z]+', *'(all|none)'\)/g) || [];
    if (callers.length) {
        throw new Error('callers are still deciding what an absent set means: '
            + callers.join(', '));
    }
});

// A LOAD IS MATERIALISED AGAINST ITS OWN FRAME, not against the array it is
// replacing. this.positionTypes still describes the OLD array while a new one
// is being built - setCoords has not run yet - so on any load that changes the
// array's shape it answers about a different structure. A nucleotide's side
// chain is rebuilt through a longer local frame than a peptide's, and the
// choice is made from those types: leaving Multi with an RNA on screen read
// its bases as protein residues of the object beside it, every frame failed,
// and all 347 atoms were dropped in silence.
t('side chains are rebuilt from the frame being loaded, not the last one', () => {
    // Behavioral check: posTypes selects protein CA-CA vs nucleic C4'-C4' step range
    // in _materialiseSidechains (src/parts/coords.js), and must read data.position_types
    // rather than stale renderer.positionTypes.
    // Case A: protein ~3.3 A spacing with stale nucleic types on renderer.
    const d = scFixture();
    const v = scViewer([2]);
    v.positionTypes = ['D', 'D', 'D', 'D', 'D', 'D'];
    const out = v._materialiseSidechains(d);
    if (out.coords.length <= d.coords.length) {
        throw new Error('_materialiseSidechains used stale renderer nucleic types on a protein frame');
    }
    // Case B: nucleic ~6.0 A spacing with stale protein types on renderer.
    const dNuc = scFixture();
    dNuc.coords = [];
    for (let i = 0; i < 6; i++) dNuc.coords.push([6.0 * i, i % 2 ? 1.5 : -1.5, 0]);
    dNuc.position_types = ['D', 'D', 'D', 'D', 'D', 'D'];
    const v2 = scViewer([2]);
    v2.positionTypes = ['P', 'P', 'P', 'P', 'P', 'P'];
    const outNuc = v2._materialiseSidechains(dNuc);
    if (outNuc.coords.length <= dNuc.coords.length) {
        throw new Error('_materialiseSidechains used stale renderer protein types on a nucleic frame');
    }
});

// ...AND THE FRAME IS PAINTED ONCE THE STATE IS WHOLE. Leaving Multi loaded
// the object with a render of its own, before the selection had been carried
// across and before the mask had been composed - so the selection's highlight
// vanished until something else happened to redraw. Measured: 8,946 yellow
// pixels missing, and they stayed missing.
t('leaving the merge paints after the state is put back, not during', () => {
    const src = L.src;
    const at = src.indexOf('const carriedOut = this._selectionAsOwners();');
    if (at < 0) throw new Error('the merged-to-single branch has moved');
    const body = src.slice(at, src.indexOf('THE TWO MERGES ARE EXCLUSIVE', at));
    if (!/_loadFrameData\(this\.currentFrame, true\)/.test(body)) {
        throw new Error('the load paints its own frame, before the selection'
            + ' and the mask are put back');
    }
    const order = ['_loadFrameData', '_restoreSelectionFromOwners',
        '_applyRecordVisibility', "this.render('one object again')"];
    let last = -1;
    for (const step of order) {
        const k = body.indexOf(step);
        if (k < 0) throw new Error(step + ' is missing from the branch');
        if (k < last) throw new Error(step + ' runs out of order - the frame'
            + ' has to be painted last');
        last = k;
    }
});

// ORIENT LOOKS AT WHAT IS DRAWN. It read the coordinates off the renderer's
// array only when that array was at least as long as the object the PICKER
// names - which is false the moment a big object's eye is closed and a small
// one is left on, and Orient then swung the view onto a structure that was not
// on screen. The array holds exactly what is drawn; the picker's stored frame
// is the fallback for when nothing is loaded at all.
t('Orient measures the drawn array, not the picker\'s object', () => {
    // ...in parts/orient.js, where the function is orientToBestView. The app
    // keeps a four-line wrapper of the same old name that supplies the renderer
    // and the picker's object; the arithmetic this checks came with the move.
    const app = L.orient;
    const at = app.indexOf('function orientToBestView(');
    if (at < 0) throw new Error('orientToBestView is gone from parts/orient.js');
    const body = app.slice(at, app.indexOf('\nfunction ', at + 10));
    if (/renderer\.coords\.length >= frame\.coords\.length/.test(body)) {
        throw new Error('Orient takes the array only when it is longer than the'
            + " picker's object - so it ignores the array whenever a smaller"
            + ' object is the one on screen');
    }
    if (!/renderer\.coords && renderer\.coords\.length\)\s*\n?\s*\? renderer\.coords/
        .test(body.replace(/\s+/g, ' ').replace(/ \? /g, '\n? '))
        && !/const liveCoords = \(renderer\.coords && renderer\.coords\.length\)/.test(body)) {
        throw new Error('Orient no longer prefers the live array');
    }
    // ...and nothing falls back to the picker's frame for the whole structure
    if (/coordsForBestView = frame\.coords/.test(body)) {
        throw new Error("Orient still falls back to the picker's own frame,"
            + ' which is a different structure once its eye is closed');
    }
});

// THE LIVE MASK AND THE OBJECTS' RECORDS NEVER DISAGREE. The mask is merged
// indices; each object's record is its own numbering. Two directions, and both
// have been wrong: the whole merged mask was once filed under whichever object
// happened to be current (so the other one vanished with its eye open), and
// the composition back up left out the side-chain atoms (so every side chain
// went out whenever an eye was clicked). They live next to each other now, and
// nothing may write the live mask without filing it down.
t('every write to the mask is filed under the objects it describes', () => {
    const src = L.src;
    // the writers, and what each is allowed to be
    const allowed = [
        ['setVisibility', /_saveVisibilityToObjects\(\)/],          // files it
        ['resetVisibility', /_saveVisibilityToObjects\(\)/],        // files it
        ['_switchToObject', /savedState/],                          // record -> live
        ['_editOneObject', /_maskForObject\(editing\)/],            // one object, scoped
        ['_resetPositionKeyedState', /object\.visibilityState = \{/], // resets record + live together
        ['replaceFrame', /object\.visibilityState = prevVisState/], // mid-flight rollback restores live + object mask
        ['clearAllObjects', /this\.objectsData = (?:Object\.create\(null\)|\{\})/], // clears all objects + live mask
    ];
    for (const [name, probe] of allowed) {
        const body = L.method(name);
        if (!probe.test(body)) {
            throw new Error(name + ' writes the live mask without filing it'
                + " under the objects it describes");
        }
    }
    // ...and nobody else writes it at all
    const writers = [];
    const re = /\n(\s*)(?:this|renderer|r)\.visibilityModel(?:\.positions|\.chains|) = /g;
    const NOT_OWNER = new Set(['if', 'for', 'while', 'switch', 'catch', 'else', 'do', 'try', 'with', 'function']);
    let m;
    while ((m = re.exec(src))) {
        // Indent-agnostic owner lookup across mol.js and extracted src/parts/*.js.
        const before = src.slice(0, m.index);
        const ownerRe = /(?:^|\n)[ \t]+(?:async\s+)?([A-Za-z_]\w*)\s*\([^)]*\)\s*\{/g;
        let owner = '?';
        let om;
        while ((om = ownerRe.exec(before))) {
            if (!NOT_OWNER.has(om[1])) owner = om[1];
        }
        writers.push(owner);
    }
    const names = new Set(writers);
    for (const n of names) {
        if (!allowed.some(([a]) => a === n) && n !== 'constructor') {
            throw new Error(n + ' writes the live mask directly - it has to go'
                + ' through setVisibility, or file the records itself');
        }
    }

    // ONE RULE FOR THE ATOMS, three callers
    const rule = src.indexOf('withSidechainAtoms(set, inPlace = false) {');
    if (rule < 0) throw new Error('the side-chain atom rule has no home');
    const app = L.app;
    if (/for \(const \[idx, e\] of scMap\) if \(e && set\.has\(e\.owner\)\) set\.add\(idx\)/
        .test(app)) {
        throw new Error('src/app/ has its own copy of the atom rule again');
    }
    if (!/withSidechainAtoms/.test(app)) {
        throw new Error('the panel no longer takes the atoms along at all');
    }
});

// WHAT IS ON SCREEN DECIDES THE STYLE, not the last thing loaded. Past a
// couple of thousand residues the ribbon is a tangle at any zoom that fits it,
// and it costs several times a tube to draw - so the viewer starts big
// structures in tube. The rule read the object being LOADED, which in Multi is
// the wrong structure to ask about: load a ribosome (tube), load a peptide
// beside it (cartoon, correctly for the peptide), then show both, and 17,618
// positions are drawn as a ribbon because the last file was small. An eye
// toggle there cost 1.2 s on the GPU path; in tube the same toggle is 60 ms.
t('the style follows what is drawn, not the last file loaded', () => {
    const app = L.app;
    const at = app.indexOf('function tubeByDefaultForDrawn(');
    if (at < 0) throw new Error('nothing applies the rule to the drawn set');
    const body = app.slice(at, app.indexOf('\nfunction ', at + 10));
    // ...counted off the LIVE array, which is the merge by then
    if (!/const t = r\.positionTypes/.test(body)) {
        throw new Error('the drawn-set rule counts something other than what is'
            + ' loaded - the merge is the thing that will be drawn');
    }
    if (!/BIG_STRUCTURE_RESIDUES/.test(body)) {
        throw new Error('the two rules disagree on what counts as big');
    }
    // A HAND-PICKED STYLE IS STILL STICKY - now PER OBJECT, because the style
    // is per object: picking Cartoon for a peptide must not stop the rule
    // choosing tube for the ribosome beside it.
    if (!/o\.styleChosen \|\| r\.styleChosen/.test(body)) {
        throw new Error('the drawn-set rule overrides a style the user picked');
    }
    if (!/r\.setStyleForObject\(nm, want\)/.test(body)) {
        throw new Error('the size rule sets one global style for the picture'
            + ' rather than each object\'s own');
    }
    // ...and it runs when the drawn set changes
    const after = app.slice(app.indexOf('function afterShownObjectsChange()'),
        app.indexOf('function toggleObjectShown('));
    if (!/tubeByDefaultForDrawn\(/.test(after)) {
        throw new Error('nothing re-asks the question when an eye is clicked');
    }
});

// THE DETAIL DEFAULT IS A SUBDIVISION COUNT, not the fractional sampling
// density it used to be. DEFAULT_CONFIG still said 0.5, and the constructor
// rounds and clamps to 2..8 - so any caller that went through normalizeConfig
// without naming a detail got 2, the lowest setting, while the slider's own
// default and Python's both say 4.
t('the default detail is the one the slider and Python agree on', () => {
    const src = L.src;
    const block = src.slice(src.indexOf('rendering: {'), src.indexOf('shadow_strength'));
    const m = /detail: ([0-9.]+)/.exec(block);
    if (!m) throw new Error('no default detail in DEFAULT_CONFIG');
    const d = Number(m[1]);
    if (!Number.isInteger(d) || d < 2 || d > 8) {
        throw new Error('the default detail is ' + m[1] + ', which the'
            + ' constructor clamps to ' + Math.min(8, Math.max(2, Math.round(d))));
    }
    const html = fs.readFileSync('index.html', 'utf8');
    const sl = /id="detailSlider"[^>]*value="(\d+)"/.exec(html);
    if (sl && Number(sl[1]) !== d) {
        throw new Error('the slider opens at ' + sl[1] + ' and the config says ' + d);
    }
    const py = fs.readFileSync('py2Dmol/viewer.py', 'utf8');
    const pd = /"detail": (\d+)/.exec(py);
    if (pd && Number(pd[1]) !== d) {
        throw new Error('Python defaults detail to ' + pd[1] + ', the web to ' + d);
    }
});

// ONE STATEMENT OF WHAT THE COORDINATES ARE, asked by every cache built on
// them. There were three hand-written versions - the GPU mesh key, the tube's
// key and the secondary-structure cache's - and all three disagreed: one kept
// the array's length, one its identity (a different array for the same
// picture, so every eye toggle rebuilt a mesh it already had), and none could
// see the coordinates MOVE inside a frame, which is what an alignment and a
// live-mode replace() both do.
t('what the coordinate array is, said once', () => {
    const src = L.src;
    const lift = (name) => {
        const at = src.indexOf('        ' + name + '() {');
        if (at < 0) throw new Error(name + ' not found in core/mol.js');
        let d = 0; let k = src.indexOf('{', src.indexOf(')', at));
        for (; k < src.length; k++) {
            if (src[k] === '{') d++;
            else if (src[k] === '}' && !--d) break;
        }
        return src.slice(at, k + 1);
    };
    // ...AND THE TRANSLATION THE KEY ASKS, lifted rather than restated: a
    // fixture with its own copy of the policy rule is exactly the second
    // convention the one funnel exists to remove.
    const obj = new Function('return {' + lift('_arrayKey') + ',\n'
        + lift('_coordsKey') + ',\n'
        + L.method('_timelineLength') + ',\n'
        + L.method('_frameForObject') + '};')();
    const mk = (n, dx) => Array.from({length: n},
        (_, i) => ({x: i + (dx || 0), y: 0, z: 0}));
    const r = Object.assign(obj, {
        coords: mk(20), currentObjectName: 'A', currentFrame: 0,
        objectsData: {
            A: {frames: [{}, {}, {}, {}]},
            // SHORTER THAN THE TIMELINE, which is the case the policy is for
            B: {frames: [{}, {}, {}]},
        },
        drawnObjects: () => ['A', 'B'],
        shownSidechainSet: () => null,
        overlayState: null,
    });
    const before = r._coordsKey();
    // THE SAME PICTURE IN A NEW ARRAY is the same key: the merge is rebuilt
    // from scratch whenever an eye is clicked, and keying on the array itself
    // made coming back to a picture already drawn count as a change.
    r.coords = mk(20);
    if (r._coordsKey() !== before) {
        throw new Error('an identical array rebuilt reads as a change, so every'
            + ' eye toggle rebuilds the geometry it already had');
    }
    // ...and a coordinate that MOVES is a change, with nothing else to show it
    r.coords = mk(20, 0); r.coords[10] = {x: 99, y: 4, z: 7};
    if (r._coordsKey() === before) {
        throw new Error('moving the coordinates inside a frame reads as no'
            + ' change, so an alignment leaves the old geometry on screen');
    }
    // a different position on the timeline, which is a different frame of
    // every object long enough to have one
    r.coords = mk(20); r.currentFrame = 1;
    if (r._coordsKey() === before) throw new Error('the frame is not in the key');
    // ...AND SO IS AN OBJECT'S POLICY, because it decides which frame that
    // position resolves to. Position 3 holds B's last frame; looping, the same
    // position is a different frame of B and the array is a different array.
    r.currentFrame = 3;
    const held = r._coordsKey();
    r.objectsData.B.framePolicy = 'loop';
    if (r._coordsKey() === held) {
        throw new Error("a drawn object's frame policy is not in the key, so"
            + ' changing it leaves the frame the old policy chose on screen');
    }
    r.objectsData.B.framePolicy = null;
    // ...and every cache built on the coordinates asks for it rather than
    // writing its own list
    const gpu = readPaintGL();
    const cart = L.cartoon;
    if (!/r\._coordsKey \? r\._coordsKey\(\)/.test(gpu)) {
        throw new Error('the mesh keys do not ask what the coordinates are');
    }
    if (!/renderer\._coordsKey \? renderer\._coordsKey\(\)/.test(cart)) {
        throw new Error('the secondary-structure cache still writes its own'
            + ' list, which cannot see a coordinate swap');
    }
});

// A CACHE IS KEYED ON WHAT IT WAS BUILT FROM, wherever that is something the
// code can compare. The segment cache was keyed on the frame index and the
// object name - neither of which changes when a merge is built or a side chain
// is appended, both of which replace the coordinate array. It worked because
// every one of those paths also called _invalidateSegmentCache by hand, which
// is a rule the next path has to know. The array's own identity is the honest
// key, and the explicit invalidations stay for the other direction: the array
// unchanged and the segments not (a contact added, the backbone hidden).
t('the segment cache is keyed on the array it was built from', () => {
    const src = L.src;
    if (!/cachedSegmentIndicesCoords === this\.coords/.test(src)) {
        throw new Error('the segment cache does not compare the array it was'
            + ' built from, so a new array with the same frame and object'
            + ' number reuses the old segments');
    }
    if (!/this\.cachedSegmentIndicesCoords = this\.coords/.test(src)) {
        throw new Error('nothing records which array the segments came from');
    }
    // ...and it is still dropped by hand for the changes the array cannot show
    if ((src.match(/cachedSegmentIndicesCoords = null/g) || []).length < 2) {
        throw new Error('invalidating the segment cache leaves the array'
            + ' pointer behind, so the next build looks cached');
    }
});

// WHICH ATOMS MAKE UP ONE LIGAND IS A FUNCTION OF A FRAME, not a fact about an
// object. Stored on the object it had to be maintained, and Delete did not
// maintain it: after cutting a chain out, the ligands that were left pointed
// at whatever had moved into their slots. Keyed on the frame instead, an edit
// - which builds new frame objects - gets a new answer for free, and there is
// no invalidation for the next feature to forget.
t('ligand groups follow the frames rather than being stored and refreshed', () => {
    const src = L.src;
    if (!/const LIGAND_GROUPS_BY_FRAME = new WeakMap\(\)/.test(src)) {
        throw new Error('the groups are not cached against the frame');
    }
    if (/\.ligandGroups = groupLigandAtoms\(/.test(src)) {
        throw new Error('something is storing ligand groups on an object again');
    }
    if (/ligandGroups: new Map\(\)/.test(src)) {
        throw new Error('a new object still carries a ligandGroups field for'
            + ' somebody to forget to update');
    }
    // ...and every reader goes through the accessor
    for (const [file, src2] of [
        ['core/mol.js', src],
        ['panels/seq.js', fs.readFileSync('src/panels/seq.js', 'utf8')],
        ['panels/heatmap.js', fs.readFileSync('src/panels/heatmap.js', 'utf8')],
    ]) {
        // ...the OBJECT's field. `section.ligandGroups` is the strip's own
        // per-section copy, already offset into merged indices, and has
        // nothing to do with this.
        const reads = (src2.match(/\w+\.ligandGroups\b/g) || [])
            .filter((r) => /^(object|obj|o|objectsData\w*)\./.test(r));
        // viewer-seq keeps one as the fallback for a renderer too old to have
        // the accessor; nothing else may read the field
        if (reads.length > (file === 'panels/seq.js' ? 1 : 0)) {
            throw new Error(file + ' reads object.ligandGroups directly: '
                + reads.join(', '));
        }
    }
    // the derivation is guarded for a page without src/io/parse.js
    const fn = src.slice(src.indexOf('function ligandGroupsForFrame('),
        src.indexOf('function initializePy2DmolViewer('));
    if (!/typeof groupLigandAtoms !== 'function'/.test(fn)) {
        throw new Error('the derivation assumes src/io/parse.js is loaded');
    }
});

// WHAT THE ARRAY HOLDS IS RECORDED, NOT REASONED ABOUT. The fast path used to
// argue from which branch it was on - "one object, and it is the one being
// edited, so the ordinary path must already have loaded it" - which was true
// from every direction but the one where the array had just been emptied on
// purpose. A recorded key cannot be wrong that way; it can only be incomplete,
// so it names everything that decides the CONTENTS of the array.
t('the array says what it holds rather than being deduced', () => {
    const src = L.src;
    const key = src.slice(src.indexOf('_arrayKey() {'),
        src.indexOf('_noteArrayLoaded() {')).replace(/\s+/g, ' ');
    if (!key) throw new Error('_arrayKey is gone');
    for (const [what, probe] of [
        ['which objects are drawn', /this\.drawnObjects\(\)/],
        // ...THROUGH THE ONE TRANSLATION. It used to read each non-edited
        // object's own saved frame, which is a different answer from the one
        // the merge loads the moment two objects differ in length - and a key
        // that disagrees with the merge is a picture that never rebuilds.
        ['which frame each is on', /_frameForObject\(n, this\.currentFrame\)/],
        ['whether the overlay merge is up', /overlayState && this\.overlayState\.enabled/],
        ['how many side chains are materialised', /shownSidechainSet/],
    ]) {
        if (!probe.test(key)) {
            throw new Error('the key ignores ' + what + ', so a change to it'
                + ' would be skipped as "already loaded"');
        }
    }
    // ...and every builder records it, every emptier clears it
    const mol = src.replace(/\s+/g, ' ');
    const builders = (mol.match(/_noteArrayLoaded\(\)/g) || []).length;
    if (builders < 4) {
        throw new Error('only ' + builders + ' places record what they loaded'
            + ' - the merge, the frame load, the empty canvas and the record'
            + ' itself are four');
    }
    if ((mol.match(/this\._loadedKey = null/g) || []).length < 2) {
        throw new Error('emptying the array does not clear the record, so the'
            + ' next load is skipped as unnecessary');
    }
    const apply = src.slice(src.indexOf('_applyShownObjects(skipRender = false'),
        src.indexOf('drawnStats() {'));
    if (/this\.coords && this\.coords\.length\) return/.test(apply)) {
        throw new Error('the fast path is guessing from the array length again');
    }
    if (!/this\._loadedKey === this\._arrayKey\(\)/.test(apply)) {
        throw new Error('the fast path does not compare the record');
    }
});

// COMING BACK FROM NOTHING, for the object being EDITED. That is the one case
// the ordinary single-object path claims: it returns without loading anything,
// on the grounds that the array already holds this object. True from every
// direction but this one - the array was emptied on purpose - so lighting the
// eye again drew nothing at all, for good. The sequence strip builds from the
// object's own frames rather than the array, so it came back as a full row of
// grey cells describing a structure the renderer no longer had.
// tests/hidden_reload.py is the same fault, clicked in a browser.
t('the object being edited comes back from an empty canvas', () => {
    const v = shownViewer();
    v.setShownObjects([]);
    eq(v.coords.length, 0, 'nothing on screen');
    v.loaded = [];
    eq(v.setShownObjects(['A']), true, 'the edited object, switched back on');
    eq(v.drawnObjects().join(','), 'A', 'it is drawn');
    if (!v.loaded.length) throw new Error('its frame was never loaded');
    if (!v.coords.length) throw new Error('the coordinate array is still empty');
    eq(v.multiState.enabled, false, 'and one object is not a merge');

    // ...and the ordinary path is still not re-entered for nothing: with the
    // object already loaded, switching the set to the same thing loads again
    // is waste, and reloading on every side-chain toggle was measurable.
    v.loaded = [];
    v.setShownObjects(null);
    eq(v.loaded.length, 0, 'an object already on screen is not reloaded');
});

// ONE OBJECT AT A TIME IS THE ORDINARY MODE, and Multi is the other one. The
// picker beside the button chooses the object - on screen and being edited,
// the same object - and Multi greys it out, opens the list and hands the
// question to the eyes. There is no All row: the eyes are the whole control.
t('Multi is a mode, and the picker is what it replaces', () => {
    const app = L.app;
    const html = fs.readFileSync('index.html', 'utf8');

    // THE MODE IS THE RENDERER'S SHOWN SET and nothing else, so it cannot
    // disagree with the picture or be lost on a restore.
    if (!/shownObjects instanceof Set/.test(app)) {
        throw new Error('the app keeps its own idea of whether Multi is on');
    }
    const at = app.indexOf('function toggleObjectMulti(');
    if (at < 0) throw new Error('the Multi button toggles nothing');
    const body = app.slice(at, app.indexOf('\n}', at)).replace(/\s+/g, ' ');
    // ON opens on exactly what was already there; OFF keeps what is on screen
    if (!/setShownObjects\(cur \? \[cur\] : \[\]\)/.test(body)) {
        throw new Error('Multi does not open on the object already on screen');
    }
    if (!/leaveMultiObject\(\)/.test(body)) {
        throw new Error('leaving Multi does not go through leaveMultiObject,'
            + ' so it keeps the EDITED object rather than the one you were'
            + ' looking at');
    }
    const molSrc2 = L.src;
    const leave = molSrc2.slice(molSrc2.indexOf('leaveMultiObject() {'),
        molSrc2.indexOf('Load whatever drawnObjects() now says'));
    if (!/drawn\.indexOf\(this\.currentObjectName\) >= 0/.test(leave)
        || !/: drawn\[0\]/.test(leave)) {
        throw new Error('leaving Multi does not keep the object on screen when'
            + ' the edited one is not among them');
    }
    if (!/this\.shownObjects = null/.test(leave)) {
        throw new Error('leaving Multi trims the set instead of dropping it -'
            + ' null is the resting state, and an object loaded later has to'
            + ' become the one on screen');
    }
    if (!/_dropMergeState\(\)/.test(leave)) {
        throw new Error('the merge is still up when the switch runs, so'
            + " _switchToObject freezes the object's camera, clip and style");
    }

    // the list is Multi's, and the picker is the other mode's
    const sync = app.slice(app.indexOf('function syncObjectListButton('),
        app.indexOf('function renderObjectList(')).replace(/\s+/g, ' ');
    if (!/list\.hidden = !on/.test(sync)) {
        throw new Error('the object list is not tied to the mode');
    }
    // THE PICKER IS LIVE IN BOTH MODES. It used to grey out in Multi - with
    // several objects on screen the eyes say what is DRAWN, so it looked like
    // the picker had no job. It has one, and it grew: the style, the clip and
    // every panel below the row act on ONE object, and the picker is how you
    // say which. In Multi it changes what you are EDITING and nothing about
    // the picture.
    if (!/select\.disabled = false/.test(sync)) {
        throw new Error('the picker is greyed somewhere - it names what the'
            + ' panels act on, in both modes');
    }
    const listRows = app.slice(app.indexOf('function renderObjectList('),
        app.indexOf('function selectObjectForEditing(')).replace(/\s+/g, ' ');
    if (!/label\.addEventListener\('click'/.test(listRows)
        || !/selectObjectForEditing\(name\)/.test(listRows)) {
        throw new Error('a row in the object list cannot be selected, so in'
            + ' Multi there is no way to say which object the panels edit');
    }
    if (!/eye\.addEventListener\('click'/.test(listRows)
        || !/toggleObjectShown\(name\)/.test(listRows)) {
        throw new Error('the eye no longer switches the object on and off');
    }
    // ...and no All row, in the code or the styles
    if (/object-list-all/.test(app) || /'All'/.test(app.slice(
        app.indexOf('function renderObjectList('),
        app.indexOf('function afterShownObjectsChange(')))) {
        throw new Error('the All row is back');
    }
    // A ROW HAS TWO HALVES AND NO THIRD. The eye is whether the object is
    // drawn, the name is whether the controls act on it; the ROW itself is
    // neither, because a row that switched anywhere along its length was one
    // stray click from taking a structure off the screen.
    const rowSrc = app.slice(app.indexOf('function renderObjectList('),
        app.indexOf('function afterShownObjectsChange(')).replace(/\s+/g, ' ');
    if (/row\.addEventListener\('click'/.test(rowSrc)) {
        throw new Error('the whole row is a switch again');
    }
    // ...AND THE OBJECT BEING EDITED IS MARKED, or the list gives no clue
    // which object every panel below it is acting on
    if (!/is-editing/.test(rowSrc)) {
        throw new Error('nothing in the list says which object is being edited');
    }
    // the picker sits beside the button, not in the sequence header
    const rowAt = html.indexOf('id="objectRow"');
    const rowEnd = html.indexOf('</div>', html.indexOf('id="objectSelect"'));
    if (!(html.indexOf('id="objectSelect"') > rowAt
        && html.indexOf('id="objectSelect"') < rowEnd)) {
        throw new Error('the picker is not in the Objects row');
    }
    if (/<select id="objectSelect" hidden/.test(html)) {
        throw new Error('the picker is hidden again');
    }
    // ...AND IT SITS ABOVE WHAT IT ACTS ON: under the toolbar buttons, over
    // the Style and Clip panels. Everything in those panels belongs to the
    // object the row names, which is not guessable when the row is buried
    // under them.
    const tool = html.indexOf('id="navigationControls"');
    const style = html.indexOf('id="styleAppearanceContainer"');
    const clip = html.indexOf('id="clipPanel"');
    if (!(tool < rowAt && rowAt < clip && rowAt < style)) {
        throw new Error('the object row is not between the buttons and the'
            + ` panels they act on (toolbar ${tool}, row ${rowAt},`
            + ` clip ${clip}, style ${style})`);
    }
    // ...and it is there whatever is loaded: it used to appear only with a
    // second object, which hid Multi from the one object that was open
    const mol = L.src;
    if (/row\.style\.display = \(objectCount <= 1\)/.test(mol)) {
        throw new Error('the object row disappears with one object loaded');
    }
});

// THE TWO PAGES DRAW THE SAME CONTROLS AND HAVE TO AGREE ON THE ORDER.
//
// index.html reads Orient/Focus/Rotate, then Style/Clip/Capture, then the
// object picker, then the panels those buttons open. viewer.html shipped
// Style/Capture first, the picker in the middle, and Orient/Rotate underneath -
// the same
// failure as the style panel that was written out in both files under a note
// saying to edit both, which had already been missed in both directions by the
// time anyone looked.
//
// BOTH pages are checked, not just the one that drifted. Pinning viewer.html
// against index.html and leaving index.html free only moves which file is
// allowed to wander off.
//
// Order, not identity. The pages differ in ways that do not matter to a reader
// moving between them: Clip is a panel on the website and a press-again toggle
// in the other two, index.html wraps its buttons in .toolbar-row where the
// viewer uses .btn-row,
// and Orient is a <label> there against a <button> here - which is why the id
// is per page below. Where the controls sit relative to each other is the part
// that does matter.
t('all three shells order their controls the same way', () => {
    // ORDER, NOT IDENTITY. The three differ in ways that do not matter to a
    // reader moving between them - index.html draws Orient as a <label> and the
    // other two as a <button>, and the embed has no object picker at all - so
    // each names its own sequence and the shared shape is what is compared.
    // THE ORDER IS: the camera moves a click makes, then the one that runs by
    // itself, then the three that open or cut something.
    //   Orient  Focus  Rotate
    //   Style   Clip   Capture
    // Focus is in the list now. It is in all three shells and in the same
    // place, which is the only thing this test asks of anything.
    const PAGES = {
        'index.html': ['orientToggle', 'focusButton', 'rotationCheckbox',
            'styleToggle', 'clipToggle', 'saveImageButton', 'objectSelect',
            'stylePanelMount'],
        'py2Dmol/resources/viewer.html': ['orientButton', 'focusButton',
            'rotationCheckbox', 'styleToggle', 'clipButton', 'saveImageButton',
            'objectSelect', 'stylePanelMount'],
        // the embed's shell is markup inside a JS file, and had drifted
        // furthest: Style and Capture came FIRST, and Clip sat between Orient
        // and Rotate on both it and viewer.html while index.html put it last.
        'src/parts/embed.js': ['orientButton', 'focusButton',
            'rotationCheckbox', 'styleToggle', 'clipButton', 'saveImageButton',
            'stylePanelMount'],
    };
    for (const [file, seq] of Object.entries(PAGES)) {
        const html = fs.readFileSync(file, 'utf8');
        const at = (id) => {
            const i = html.indexOf(`id="${id}"`);
            if (i < 0) throw new Error(`${file} has no #${id}`);
            return i;
        };
        for (let k = 1; k < seq.length; k++) {
            if (!(at(seq[k - 1]) < at(seq[k]))) {
                throw new Error(`${file}: #${seq[k - 1]} should come before`
                    + ` #${seq[k]}`);
            }
        }
        // The picker between the buttons and the panel is the load-bearing
        // half: everything in those panels acts on the object named there.
        if (seq.includes('objectSelect')
            && !(at('saveImageButton') < at('objectSelect')
                && at('objectSelect') < at('stylePanelMount'))) {
            throw new Error(`${file}: the picker is not between the buttons`
                + ' and the style panel');
        }
    }
});

// AN SVG THE CARTOON CANNOT PRODUCE MUST NOT BE OFFERED, OR ACCEPTED.
//
// The cartoon's vector path IS the 2D painter: geom.js builds the primitive
// list and paintgl hands back a raster, so on a GPU-only build there is nothing
// to draw into an export context and C2S serialises 359 bytes of nothing. The
// tube is different - it is stroked by _drawFrame in the core - which is why
// SVG is offered for the tube on every build and for the cartoon only where the
// painter is.
//
// The Save panel is built fresh on OPEN, so it used to keep offering whatever
// the style could do when it was opened: open in tube, switch to cartoon, and
// SVG was still on the menu. Two guards now - the panel is rebuilt when the
// style changes, and saveImage refuses outright, which is what catches
// saveAsSvg() called from code.
t('SVG is refused where the cartoon has no painter to make one', () => {
    const cap = fs.readFileSync('src/parts/capture.js', 'utf8');
    if (!/py2dmolCartoonPaint[\s\S]{0,120}throw new Error\('SVG export/.test(cap)) {
        throw new Error('src/parts/capture.js does not refuse an SVG cartoon on a'
            + ' build with no 2D painter - the file comes out empty instead');
    }
    const mol = L.src;
    const n = (mol.match(/_rebuildSavePanel\(\)/g) || []).length;
    if (n < 3) {
        throw new Error(`only ${n} style exits rebuild the save panel - a panel`
            + ' opened in one style goes on offering that style\'s formats');
    }
});

// A STATUS LINE IS A RECEIPT, NOT A MANUAL.
//
// It read: "Successfully fetched and loaded 1 object(s) (1 total frame).
// 313,236 residues - showing tube; pick Cartoon in Style for the ribbon."
// Four sentences - three about the machinery, one naming a menu.
t('what a finished load says fits on one line', () => {
    // ...the CODE, not the comments: loadSummary's own docstring quotes the
    // line it replaced, which is the clearest way to say what it is for.
    const app = L.app
        .split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
    for (const gone of ['Successfully fetched and loaded', 'Successfully loaded',
        'pick Cartoon in Style', 'total frame$']) {
        if (app.indexOf(gone) >= 0) {
            throw new Error(`the status line still says "${gone}"`);
        }
    }
    if (!/function loadSummary\(extra\)/.test(app)) {
        throw new Error('there is no one place that builds the load line');
    }
    // ...and it is one clause list, not sentences
    const body = app.slice(app.indexOf('function loadSummary(extra)'),
        app.indexOf('function setStatus('));
    if (!/bits\.join\(', '\)/.test(body)) {
        throw new Error('the load line is not built as one line');
    }
    // ...and the note that rides along with it is not a lesson either
    if (!/styleFallbackNote = 'showing tube'/.test(app)) {
        throw new Error('the style note is back to explaining the menus');
    }
});

// A REFUSED STYLE SAYS SO. The cartoon build is refused before it can kill the
// tab, and the renderer warned to the CONSOLE and put the dropdown back -
// which from the outside is a menu that flicks back to Tube on its own.
t('refusing the cartoon style is not silent', () => {
    const mol = L.src;
    const app = L.app;
    if (!/if \(this\.onStyleRefused\) this\.onStyleRefused\(fit\)/.test(mol)) {
        throw new Error('the renderer no longer reports a refused style');
    }
    if (!/renderer\.onStyleRefused = \(fit\) => \{/.test(app)) {
        throw new Error('nothing listens for a refused style, so it is silent');
    }
    const hook = app.slice(app.indexOf('onStyleRefused = (fit)'),
        app.indexOf('onStyleRefused = (fit)') + 400);
    if (!/setStatus\(/.test(hook) || !/staying in tube/.test(hook)) {
        throw new Error('the refusal does not reach the status line');
    }
});

// A STYLE KEEPS ITS OWN SETTINGS. They are single fields on the renderer and
// every style switch re-asserted all of them from LOOK_DEFAULTS, so tube's
// numbers landed on cartoon's and back. Invisible while one object was on
// screen and one style with it; with the style per object it reads as objects
// interfering with each other - select a tube object and the cartoon beside it
// is suddenly drawn with tube's thickness.
t('each style remembers its own settings', () => {
    const src = L.src;
    const list = L.staticGet('STYLE_SETTINGS');
    if (!list) throw new Error('there is no list of what a style owns');
    for (const k of ['cartoonThickness', 'cartoonDetail', 'relativeOutlineWidth',
        'lineWidth', 'cartoonArrows', 'stylePreset']) {
        if (list.indexOf(k) < 0) {
            throw new Error(k + ' is not named as style-owned, so it leaks'
                + ' between styles');
        }
    }
    const set = L.method('setStyle');
    if (!/this\._keepStyleSettings\(this\.style\)/.test(set)) {
        throw new Error('the style being left does not keep its settings');
    }
    if (!/if \(this\._recallStyleSettings\(style\)\)/.test(set)) {
        throw new Error('a style you have been in before comes back on its'
            + ' defaults rather than as you left it');
    }
    // ...and each half of a mixed frame draws with its own style's settings
    // ...to the next METHOD, not to the next mention: _mixedGPUFrame calls
    // _tubeGPUFrame, so slicing at the name cut the block in half and the
    // restore below it read as missing.
    const mixed = src.slice(src.indexOf('        _mixedGPUFrame(ctx, displayWidth'),
        src.indexOf('        _tubeGPUFrame(ctx, displayWidth'));
    if (!/_installStyleProfile\('cartoon'\)/.test(mixed)
        || !/_installStyleProfile\('tube'\)/.test(mixed)) {
        throw new Error('a mixed frame paints both halves with whichever'
            + " style's settings happen to be installed");
    }
    if (!/_restoreStyleProfile\(prev\)/.test(mixed)) {
        throw new Error('a mixed frame leaves the settings where its last pass'
            + ' left them, so the panel then describes the wrong style');
    }
});

// THE CAMERA MOVES FOR SOMETHING NEW AND HOLDS STILL FOR AN EYE. Re-framing on
// every change to the drawn set meant the picture jumped and rescaled each
// time an object was switched off and on - "I want to see things appear and
// disappear", not zoom.
t('an eye does not move the camera; an object that just arrived does', () => {
    const src = L.src;
    const at = src.indexOf('_applyShownObjects(skipRender = false');
    const body = src.slice(at, src.indexOf('\n        }\n', at) + 1);
    if (/if \(ms\.stats && !sameSources\)/.test(body)) {
        throw new Error('the camera re-frames whenever the drawn set changes');
    }
    // BOTH branches hold still: dropping to one object takes the single-object
    // path, not the merge, and that is where the picture went on jumping after
    // the merge had been taught not to.
    if (!/const fresh = names\.filter\(\(nm\) => !this\._framedObjects\.has\(nm\)\)/
        .test(body) || !/if \(ms\.stats && \(reframe \|\| fresh\.length\)\)/.test(body)) {
        throw new Error('the merge re-frames without asking whether anything'
            + ' is new to the camera');
    }
    if (!/reframe \|\| !this\._framedObjects\.has\(one\)/.test(body)) {
        throw new Error('switching every eye off but one still re-frames on it');
    }
    // ...EXCEPT FROM AN EMPTY CANVAS, which has no camera worth holding: the
    // first eye lit was drawn into whatever framing the last thing happened to
    // use, and a ribosome brought back at a peptide's scale lands off the side
    // of the canvas - a blank window with the object reported as drawn.
    if (!/const wasEmpty = !\(this\.coords && this\.coords\.length\)/.test(body)
        || !/const reframe = !!opts\.reframe \|\| wasEmpty/.test(body)) {
        throw new Error('an eye lit from an empty canvas keeps the camera it'
            + ' found, so what it draws can be nowhere in shot');
    }
    // ...and what the camera has seen is everything that has been in the
    // array, recorded where the array is recorded
    const note = src.slice(src.indexOf('_noteArrayLoaded() {'),
        src.indexOf('_noteArrayLoaded() {') + 900);
    if (!/for \(const n of this\.drawnObjects\(\)\) this\._framedObjects\.add\(n\)/
        .test(note)) {
        throw new Error('objects are never recorded as framed, so the first'
            + ' time an eye shows one the picture rescales');
    }
    // ...and a newly loaded object counts as new, even under an old name
    const add = src.slice(src.indexOf('addObject(name) {'),
        src.indexOf('addObject(name) {') + 1600);
    if (!/_framedObjects\.delete\(name\)/.test(add)) {
        throw new Error('a file loaded into an existing name never widens the'
            + ' view, however far away the new structure is');
    }
});

// AN OBJECT KEEPS THE COORDINATES ITS FILE GAVE IT, AND SO DOES EVERY FRAME.
// Frames used to be moved so their first chain's centroid sat on the reference
// frame's - which only ever ran with Align Frames OFF, the one state that asks
// for nothing to be moved. Reported as "when I disable this, frames are still
// being centred to match the first frame". The whole of the placing is STEP 2's
// Kabsch now, which runs only when the switch is on.
t('an unaligned frame is not translated onto the first one', () => {
    const app = L.app;
    const at = app.indexOf('STEP 3');
    if (at < 0) throw new Error('the frame pipeline lost its STEP 3 marker');
    const body = app.slice(at, app.indexOf('STEP 4', at));
    if (/referenceCentre|centeringChainId|sharedOffset|alignedTogether/.test(body)) {
        throw new Error('the drift centring is back: with Align Frames off the'
            + " frames are moved onto the reference frame's centre anyway");
    }
    if (/coord\[0\] -=/.test(body)) {
        throw new Error('frames are still translated after parsing');
    }
    // ...and the placing that IS wanted is behind the switch
    if (!/if \(isTrajectory && shouldAlign\) \{/.test(app)) {
        throw new Error('the Kabsch step no longer asks whether Align Frames is on');
    }
});

// BONDS ARE POSITION INDICES, and there are two lists of them: the frame's own
// and the object's. _resolvedFrame asked the OBJECT and nothing else, so the
// frame's list - the one _subsetFrames renumbers when a Cut or a Delete
// rewrites the positions - was never read at all. After cutting a chain out,
// the ligands that were left drew as loose atoms with their sticks gone.
// The object's list stays as the fallback for frames carrying none of their
// own, and an edit renumbers it (tests/cut_ligands.py covers that half; this
// covers the precedence, which no fixture in the repo has per-frame bonds to
// show).
t('a frame with its own bonds is not overruled by the object', () => {
    const src = L.src;
    const at = src.indexOf('_resolvedFrame(object, frameIndex) {');
    if (at < 0) throw new Error('_resolvedFrame is gone');
    const body = src.slice(at, src.indexOf('\n        }', at)).replace(/\s+/g, ' ');
    if (/bonds: object\.bonds \|\| null/.test(body)) {
        throw new Error("the frame's own bonds are ignored in favour of the"
            + " object's, which an edit leaves in the old numbering");
    }
    if (!/bonds: \(data\.bonds && data\.bonds\.length\) \? data\.bonds/.test(body)) {
        throw new Error('the frame is no longer asked for its bonds first');
    }
    if (!/object\.bonds \|\| null/.test(body)) {
        throw new Error('the object is no longer the fallback, so a frame'
            + ' without bonds of its own has none at all');
    }
});

// LOADING A FILE WITH EVERYTHING SWITCHED OFF is a request to see that file.
// The new object joined the shown set only when the set had something in it
// already, so a load from the empty state stayed invisible - and the strip,
// which follows the drawn set, said there was nothing on screen while the
// panels described the object that had just arrived.
t('a file loaded while everything is off is the thing you see', () => {
    const src = L.src;
    const at = src.indexOf('addObject(name) {');
    if (at < 0) throw new Error('addObject is gone');
    const head = src.slice(at, at + 1600);
    if (/shownObjects instanceof Set && this\.shownObjects\.size/.test(head)) {
        throw new Error('a load from the empty state leaves the shown set'
            + ' empty, so the file that was just loaded is invisible');
    }
    if (!/shownObjects instanceof Set\)\s*\{\s*this\.shownObjects\.add\(name\)/
            .test(head.replace(/\s+/g, ' '))) {
        throw new Error('a new object does not join the shown set at all');
    }
});

t('a single object that is not the edited one is still drawn', () => {
    const v = shownViewer();
    // A is being edited; show B and only B
    v.setShownObjects(['B']);
    eq(v.drawnObjects().join(','), 'B', 'B is what is on screen');
    eq(v.currentObjectName, 'A', 'A is still what the panels act on');
    // it goes through the merge machinery, because the plain path loads the
    // CURRENT object and would draw A instead
    eq(v.multiState.enabled, true, 'drawn through the merge');
    eq(v.multiState.sourceNames.join(','), 'B', 'with one source');
    eq(v.coords.length, 2, "B's positions, not A's");
});

t('asking for nothing and asking with a stale name are different', () => {
    const v = shownViewer();
    v.setShownObjects([]);
    eq(v.drawnObjects().length, 0, 'an empty list means nothing');
    // a list that names only objects which are gone is stale - a restored
    // session, a deleted object - and falls back to the default rather than
    // blanking the screen
    v.setShownObjects(['gone', 'also-gone']);
    eq(v.drawnObjects().join(','), 'A', 'a stale list means the default');
    eq(v.shownObjects, null, 'and is not kept');
});

// CHAIN IDENTITY IS (OBJECT, CHAIN) EVERYWHERE, not just in the palette.
//
// Reported: "when I select chain A in one object, chain A of the other object
// enabled to selected". A bare chain id means chain A of EVERY object once two
// files are on screen - so the mask admitted both, the strip lit both labels,
// and the PAE map counted both.
t('chain identity carries the object through every path that compares it', () => {
    const mol = L.src;
    const seq = ['src/panels/seq_render.js', 'src/panels/seq_interact.js', 'src/panels/seq.js']
        .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const pae = fs.readFileSync('src/panels/heatmap.js', 'utf8');
    const app = L.app;

    // THE MASK, and there is one place in it that compares a chain now: the
    // per-object composer. It used to be three - a merged branch, an overlay
    // branch and a plain one - and the bug was one of them reading a bare id.
    const mask = L.method('_visibleForObject');
    if (!/st\.chains\.has\(this\.chainKeyAt\(/.test(mask)) {
        throw new Error('the mask no longer filters by chain, or does it with'
            + ' a bare id');
    }
    const strayChain = mask.split('\n')
        .filter((l) => /this\.chains\[/.test(l) && !/chainKeyAt/.test(l));
    if (strayChain.length) {
        throw new Error('the mask reads a bare chain id: ' + strayChain[0].trim());
    }
    // ...the chain set it is compared against
    if (!/allChains\.add\(this\.chainKeyAt\(i\)\)/.test(mol)) {
        throw new Error('Show all writes bare chain ids into the chain set');
    }
    // ...what the panel writes when it hides something
    if (!/renderer\.chainKeyAt \? renderer\.chainKeyAt\(i\)/.test(app)) {
        throw new Error('src/app/ derives the chain set from bare ids');
    }
    // ...the strip's chain buttons
    if (!/chainSelection\?\.has\(chainKey\)/.test(seq)) {
        throw new Error('the strip lights a chain button from a bare id');
    }
    // ...and the PAE map
    if (!/renderer\.chainKeyAt\(r \+ off\)/.test(pae)) {
        throw new Error('the PAE map reads a bare chain id');
    }
});

t('two objects with the same chain id are two different chains', () => {
    const v = new Cls();
    v.objectsData = { one: {}, two: {} };
    v.currentObjectName = 'one';
    v.chains = ['A', 'A', 'A', 'A'];
    v._chainColorKeys = ['one|A', 'one|A', 'two|A', 'two|A'];
    // the mask's question, asked the way the mask asks it
    const allowed = new Set([v.chainKeyFor('A', 'one')]);
    eq(allowed.has(v.chainKeyAt(0)), true, "one's chain A is in the set");
    eq(allowed.has(v.chainKeyAt(2)), false, "two's chain A is not");
});

// ...AND THE STRIP'S OWN CHAIN PATHS, which are where the report came from:
// clicking chain A selected chain A of every object on screen. Three routes
// reach a whole chain - the click, the toggle-off, and a shift range across
// labels - and all three have to carry the object.
t('every route to a whole chain names the object it belongs to', () => {
    const seq = ['src/panels/seq_render.js', 'src/panels/seq_interact.js', 'src/panels/seq.js']
        .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    if (!/const positionsOfChain = \(chainId, objectName\)/.test(seq)) {
        throw new Error('positionsOfChain does not take an object');
    }
    const calls = seq.match(/positionsOfChain\([^)]*\)/g) || [];
    if (calls.length < 3) throw new Error('the chain routes have moved');
    for (const c of calls) {
        if (/positionsOfChain\((?!chainId, objectName)[^,)]*\)$/.test(c)) {
            throw new Error('a whole-chain selection is made without an object: ' + c);
        }
    }
    // ...and the range across labels walks (object, chain) pairs
    if (!/chainOrder = \(\) => \(layout\.chainLabelPositions \|\| \[\]\)\s*\n\s*\.map\(\(c\) => \(\{ chain: c\.chainId, object: c\.object \}\)\)/.test(seq)) {
        throw new Error('the chain range walks bare ids, so it sweeps up the'
            + " other object's chain on the way");
    }
});

// THE STRIP HAS ONE LOOKUP FOR "THAT CHAIN OF THAT OBJECT", and everything
// chain-wide goes through it. Each of these was its own clash:
//
//   * the hit tester found a chain's BOX by id, which is another object's row
//     once two are on screen - so every chain A but the first was untestable
//     and a click on it selected nothing at all;
//   * hovering a chain label lit up the first object's chain of that name;
//   * the label's override colour walked the current object's frame with raw
//     indices, so a second object's label asked about the first one's residues;
//   * a drag across chain labels tracked "the chain we are over" by id, so
//     moving from one object's chain A to another's looked like standing still.
t('the strip looks a chain up by object and chain, never by chain alone', () => {
    const seq = ['src/panels/seq_render.js', 'src/panels/seq_interact.js', 'src/panels/seq.js']
        .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    if (!/function cellsOfChain\(layout, chainId, objectName\)/.test(seq)) {
        throw new Error('the shared (object, chain) lookup is gone');
    }
    // the hit tester
    if (/chainLabelPositions\?\.find\(p => p\.chainId === item\.chainId\)/.test(seq)) {
        throw new Error("the hit tester finds a chain's box by id alone, so"
            + ' every chain A but the first matches nothing');
    }
    if ((seq.match(/chainBoxOf\(layout, item\)/g) || []).length < 2) {
        throw new Error('a hit-test branch no longer asks chainBoxOf');
    }
    // the hover and the label colour
    const hover = seq.slice(seq.indexOf('} else if (chainLabelPos) {'));
    if (!/cellsOfChain\(layout, chainLabelPos\.chainId,\s*\n?\s*chainLabelPos\.object\)/.test(hover.slice(0, 700))) {
        throw new Error('hovering a chain label does not name the object');
    }
    if (!/cellsOfChain\(layout, chainId, chainPos\.object\)/.test(seq)) {
        throw new Error("the chain label's override colour does not name the object");
    }
    // the drag
    if (!/const overKey = \(over\.object \|\| ''\)/.test(seq)) {
        throw new Error('a drag across chain labels tracks bare chain ids');
    }
    // ...and nothing keeps ONE section's rows around to answer with
    if (/sequenceCanvasData = \{[\s\S]{0,240}chainBoundaries/.test(seq)) {
        throw new Error("one section's chain boundaries are stored on the canvas"
            + ' data, where anything can answer the wrong object with them');
    }
});

// A SELECTION FOLLOWS ITS RESIDUES when what is on screen changes. It is a set
// of indices into the array being replaced, so it is carried across as
// (object, local index) pairs - hiding one object used to throw away a
// selection made on the one still showing.
t('the selection survives objects coming and going', () => {
    const v = mergedViewer();
    // A is current on frame 0; B is parked on its own frame. A's residues are
    // 0..2 of the merged array, B's are 3..4.

    v.residueSelection = new Set([1, 2, 4]);
    // ...B goes
    v.setShownObjects(['A']);
    eq(Array.from(v.residueSelection).sort().join(','), '1,2',
        "A's residues kept their places, B's went with B");
    // ...and comes back, where the same residues are at the same indices
    v.setShownObjects(['A', 'B']);
    eq(Array.from(v.residueSelection).sort().join(','), '1,2',
        'and nothing was invented on the way back');

    // A SELECTION ENTIRELY INSIDE THE OBJECT THAT GOES leaves nothing behind -
    // and must not land on whatever now occupies those indices, which is the
    // failure a same-length neighbour would hide.
    v.residueSelection = new Set([4]);          // B's second residue
    v.setShownObjects(['A']);
    eq(v.residueSelection, null,
        "B's residue came back as somebody else's when B left the screen");
});

t('a residue keeps its place when the array grows in front of it', () => {
    const v = shownViewer();
    // A alone: its residue 1 is index 1
    v.residueSelection = new Set([1]);
    // B joins in FRONT of nothing - A is first - so A's index does not move
    v.setShownObjects(['A', 'B']);
    eq(Array.from(v.residueSelection).join(','), '1', 'A stayed put');
    // ...now select B's first residue and drop A: B moves to the front
    v.currentFrame = 1;
    v.residueSelection = new Set([3]);
    v.currentObjectName = 'B';
    v.setShownObjects(['B']);
    eq(Array.from(v.residueSelection).join(','), '0',
        "B's residue followed B to the front of the array");
});

// COPY, CUT AND DELETE ACT ON THE WHOLE SELECTION, however many objects it
// reaches. Each of them rewrites ONE object's frames, so each runs once per
// object - silently taking the edited object's share was the alternative, and
// a Cut that leaves half the selection behind is worse than one that refuses.
t('an edit runs once for every object the selection reaches', () => {
    const v = mergedViewer();
    // A's residues 0..2, B's 3..4 - one from each
    v.residueSelection = new Set([1, 4]);
    eq(v.objectsInSelection().join(','), 'A,B', 'the selection reaches both');

    const seen = [];
    v._perObjectEdit(() => {
        seen.push([v.currentObjectName,
            v.residueSelection ? Array.from(v.residueSelection).join(',') : '']);
        return v.currentObjectName;
    });
    eq(seen.length, 2, 'the edit ran once per object');
    eq(seen[0].join(':'), 'A:1', "A saw its own residue, in A's numbering");
    eq(seen[1].join(':'), 'B:1', "B saw its own residue, in B's numbering");
});

t('the second object is not handed what the first one finished with', () => {
    const v = mergedViewer();
    v.residueSelection = new Set([1, 4]);
    const seen = [];
    v._perObjectEdit(() => {
        seen.push(v.residueSelection ? Array.from(v.residueSelection).join(',') : 'null');
        // what Copy does: leaves its own selection behind
        v.residueSelection = new Set([0]);
        return true;
    });
    eq(seen[1], '1', "B still got its own share, not the first edit's leavings");
});

t('a selection inside one object edits only that object', () => {
    const v = mergedViewer();
    v.residueSelection = new Set([1, 2]);
    eq(v.objectsInSelection().join(','), 'A', 'only A');
    const seen = [];
    v._perObjectEdit(() => { seen.push(v.currentObjectName); return true; });
    eq(seen.join(','), 'A', 'and only A was edited');
});

// THE LAST THREE PLACES THAT GROUPED BY BARE CHAIN ID, all inside setCoords
// where two objects' positions sit in one array:
//
//   * chainPolymerBounds - the first and last polymer of "chain A", which is
//     what decides whether a chain closes head to tail. By bare id that ran
//     from one object's first residue to another object's last, and the ring
//     it tested for spanned two structures.
//   * ligandIndicesByChain - the fallback that bonds ligand atoms of a chain
//     to each other by distance, which would have reached across the join.
//   * the hover readout, which said "A GLY 39" for two different residues.
t('nothing in the segment builder groups by a bare chain id', () => {
    const mol = L.src;
    const at = mol.indexOf('// Generate Segment Definitions ONCE');
    const to = mol.indexOf('this.cachedSegmentIndices = this.segmentIndices.map', at);
    const body = mol.slice(at, to);

    for (const [what, probe] of [
        ['the polymer bounds', /chainPolymerBounds\.get\(chainId\)/],
        ['the ligand grouping', /ligandIndicesByChain\.get\(chainId\)/],
    ]) {
        if (!probe.test(body)) throw new Error(what + ' has moved');
    }
    // both take their chainId from the key, not from the array
    const decls = body.split('\n').filter((l) => /const chainId = /.test(l));
    const bare = decls.filter((l) => /this\.chains\[/.test(l));
    // the ones that are ALLOWED to be bare are the segment records, which are
    // only ever compared between segments sharing a position - same object by
    // construction. The two that GROUP must not be.
    const grouping = body.slice(0, body.indexOf('// === Generate ligand bonds ==='));
    for (const line of grouping.split('\n')) {
        if (/const chainId = this\.chains\[/.test(line)
            && !/chainId: this\.chains\[/.test(line)) {
            const after = grouping.slice(grouping.indexOf(line), grouping.indexOf(line) + 400);
            if (/chainPolymerBounds|ligandIndicesByChain/.test(after)) {
                throw new Error('a bare chain id is used to group positions: '
                    + line.trim());
            }
        }
    }
    if (bare.length && !decls.some((l) => /chainKeyAt|segCKeys/.test(l))) {
        throw new Error('nothing in the segment builder asks for the chain key');
    }
    // ...and a cyclic chain is recorded and read in the same terms
    if (!/this\.cyclicChains\.add\(chainId\)/.test(body)) {
        throw new Error('cyclic chains are no longer recorded here');
    }
    const rainbow = mol.slice(mol.indexOf("} else { // rainbow"));
    if (!/const chainId = this\.chainKeyAt\(atomIndex\)/.test(rainbow.slice(0, 900))) {
        throw new Error('the rainbow reads a bare chain id, so it cannot match'
            + ' the cyclic set, which is keyed by object and chain');
    }
});

t('the 3D hover readout says which object', () => {
    const mol = L.src;
    const at = mol.indexOf('window.SEQ.setHoveredResidue({');
    if (at < 0) throw new Error('the 3D hover no longer reports a residue');
    const call = mol.slice(at, at + 400);
    if (!/object: own \? own\.name/.test(call)) {
        throw new Error('the 3D hover does not name the object, so "A GLY 39"'
            + ' is two different residues with two structures up');
    }
});

// ENTROPY IS PER OBJECT, and the colour array is over everything drawn. One
// object's alignment laid over a merged array colours the second structure by
// the first one's conservation, so every path that fills renderer.entropy goes
// through entropyForDrawn.
t('nothing fills the entropy vector from a single object', () => {
    const mol = L.src;
    const app = L.app;
    const offenders = [];
    for (const [file, src] of [['core/mol.js', mol], ['the web app', app]]) {
        src.split('\n').forEach((line, k) => {
            // the RENDERER's vector, not an MSA's own entropy array
            if (!/(renderer|this)\.entropy = /.test(line)) return;
            if (/entropyForDrawn/.test(line)) return;
            if (/entropy = undefined|entropy = null/.test(line)) return;
            offenders.push(file + ':' + (k + 1) + ' ' + line.trim().slice(0, 70));
        });
    }
    if (offenders.length) {
        throw new Error('the entropy vector is filled from one object at '
            + offenders.join(' | '));
    }
    // ...and the one path concatenates per source
    const at = mol.indexOf('entropyForDrawn() {');
    const body = mol.slice(at, mol.indexOf('\n        }', at));
    if (!/sourceNames[\s\S]*sourceOffsets/.test(body)) {
        throw new Error('entropyForDrawn no longer walks the sources');
    }
});

// A PAE MATRIX BELONGS TO ONE OBJECT, and its rows are that object's residues.
// The mask speaks merged indices, so a box drawn on the second object's matrix
// hid the FIRST object's residues, and the chain set it wrote was bare ids.
t('a PAE box lands on the object whose matrix it was drawn on', () => {
    const pae = fs.readFileSync('src/panels/heatmap.js', 'utf8');
    // in - and the offset is the PANEL'S object, which is not the object
    // being edited once several are on screen (see heatmapObjectName)
    if (!/sourceOffsetOf\(Heatmap\.heatmapObject\(this\.mainRenderer\)\)/.test(pae)) {
        throw new Error('a PAE box is turned into positions without the'
            + " offset of the object whose matrix it was drawn on");
    }
    // BOTH loops - a box has an i range and a j range, and offsetting one of
    // them puts half the selection on the wrong object
    if ((pae.match(/newPositions\.add\(r \+ srcOff\)/g) || []).length !== 2) {
        throw new Error('a box row is turned into a position without the'
            + " object's offset");
    }
    // out
    const at = pae.indexOf('getSequenceSelectedPositions()');
    const back = pae.slice(at, at + 2200).replace(/\s+/g, ' ');
    if (!/chainKeyAt\(r \+ off\)/.test(back) || !/positions\.has\(r \+ off\)/.test(back)) {
        throw new Error('the reverse mapping reads the mask at raw PAE rows');
    }
    if (!/sourceOffsetOf\(Heatmap\.heatmapObject\(renderer\)\)/.test(back)) {
        throw new Error('the reverse mapping offsets by the edited object'
            + " rather than the one the matrix belongs to");
    }
    // ...and the ligand expansion it runs on the way
    if (!/const groups = this\.mainRenderer\.mergedLigandGroups\s*\n?\s*\? this\.mainRenderer\.mergedLigandGroups\(\)/
        .test(pae.replace(/\s+/g, ' ').replace(/ \? /g, '\n? '))
        && !/groups = this\.mainRenderer\.mergedLigandGroups \? this\.mainRenderer\.mergedLigandGroups\(\)/
            .test(pae.replace(/\s+/g, ' '))) {
        throw new Error("the PAE expands ligands with one object's groups,"
            + ' which are in that object\'s own numbering');
    }
    // ...and the chain set it writes is keyed
    if (/newChains\.add\(this\.mainRenderer\.chains\[pos\]\)/.test(pae)) {
        throw new Error('the PAE writes bare chain ids into the mask');
    }
});

// THE MESH CACHE KEYS WATCH EVERY DRAWN OBJECT, not the current one. The mesh
// is captured for the whole picture, so a second object's contacts, and its
// per-position colours, have to be able to force a rebuild - taken from the
// current object alone, editing a contact in the other one changed nothing on
// screen.
t('the GPU cache keys cover every drawn object', () => {
    const gpu = readPaintGL();
    const at = gpu.indexOf('function contactKeyOf(');
    if (at < 0) throw new Error('the contact key is gone');
    const body = gpu.slice(at, gpu.indexOf('\n}', at));
    // ...ASKED, not merely mentioned: the guard has to be live, and a
    // `false ? drawnObjects() : ...` still contains the words.
    if (!/renderer\.drawnObjects\) \? renderer\.drawnObjects\(\)/.test(body)) {
        throw new Error('the contact key reads one object');
    }
    if (!/for \(const nm of names\)/.test(body)) {
        throw new Error('the contact key does not walk the drawn objects');
    }
    // ...and the per-position colour flag in the mesh signature
    const sig = gpu.slice(gpu.indexOf('function signatureOf('),
        gpu.indexOf('function contactKeyOf(') > gpu.indexOf('function signatureOf(')
            ? gpu.indexOf('function contactKeyOf(') : gpu.length);
    const advanced = gpu.slice(gpu.indexOf("c.value.position || c.value.chain") - 700,
        gpu.indexOf("c.value.position || c.value.chain") + 100);
    if (!/drawnObjects/.test(advanced)) {
        throw new Error("the mesh signature reads only the current object's"
            + ' per-position colours, so a second object could recolour'
            + ' without the mesh being cut for it');
    }
});

// A CONTACT JOINS TWO RESIDUES OF ONE STRUCTURE. It is stored on an object as
// a pair of chain+residue references and resolved among THAT object's
// positions, so a pair with one end in each of two structures has nowhere to
// live: stored on either one, the other end resolves to nothing and the line
// never appears. And the pair must be stored on the object that OWNS it, not
// on whichever happens to be current.
t('a contact belongs to the object that owns both its ends', () => {
    const objectsData = { one: {}, two: {} };
    const api = contactApi(objectsData);
    const r = api.renderer;
    r.objectsData = objectsData;
    r.currentObjectName = 'one';
    // positions 0..2 belong to `one`, 3..4 to `two`
    r.ownerOf = (i) => (i < 3 ? { name: 'one', local: i } : { name: 'two', local: i - 3 });

    eq(api.contactOwnerOf([0, 1]), 'one', 'both ends in the first object');
    eq(api.contactOwnerOf([3, 4]), 'two', 'both ends in the second');
    eq(api.contactOwnerOf([0, 4]), null, 'a pair that spans two objects');

    // ...and it is filed on the owner, even when another object is current
    api.addSelectionContact([3, 4]);
    if (objectsData.one.contacts) {
        throw new Error('the contact was filed on the current object instead of'
            + ' the one whose residues it joins');
    }
    if (!objectsData.two.contacts || objectsData.two.contacts.length !== 1) {
        throw new Error('the contact was not filed on the object that owns it');
    }
    // ...and found again from the same pair
    if (!api.findContact([3, 4])) throw new Error('the contact cannot be found again');

    // ...AND THE INDEX FORM, which a contacts file can be written in: the
    // stored numbers are that object's own, and comparing them against merged
    // positions finds nothing (or somebody else's pair).
    objectsData.two.contacts = [[0, 1, 1.0]];     // two's residues 0 and 1
    if (!api.findContact([3, 4])) {
        throw new Error('an index-form contact of the second object was not'
            + " found - its numbers are that object's, not the merged array's");
    }
    delete objectsData.two.contacts;
    api.addSelectionContact([3, 4]);

    // A PAIR SPANNING TWO OBJECTS GOES ON THE VIEWER'S LIST, and touches
    // neither object. This USED to be refused - "there is nowhere to store it"
    // - and that was true while both ends of a contact were resolved inside
    // one object's slice of the merged array. The viewer's list holds ends
    // written as ADDRESSES, which name their object and so need no slice.
    const before = JSON.stringify(objectsData);
    api.addSelectionContact([0, 4]);
    eq(JSON.stringify(objectsData), before,
        'a cross-object pair must not be filed on either object');
    if (!r.crossContacts || r.crossContacts.length !== 1) {
        throw new Error('a cross-object contact was not stored on the viewer'
            + " list: " + JSON.stringify(r.crossContacts));
    }
    const [e1, e2] = r.crossContacts[0];
    eq(e1.object, 'one', 'the first end names its object');
    eq(e2.object, 'two', 'the second end names the OTHER object');
    eq(e1.residues[0], 10, 'the first end carries its author residue number');
    eq(e2.residues[0], 21, 'the second end carries its author residue number');
    // ...and not twice, in either order
    api.addSelectionContact([4, 0]);
    eq(r.crossContacts.length, 1,
        'the same cross-object pair was stored twice - a contact has no'
        + ' direction, so the reversed pair is the same contact');
});

// THE STRIP ASKS THE OWNING OBJECT, never the edited one, for anything about a
// position. Two places still did: the chain of a clicked item, read out of the
// current object's frame at an index that means nothing there; and the guard
// on whether there is anything to select in, which refused a selection in
// another object's section whenever the edited object had no frames - a state
// a Copy passes through.
t('the strip reads a position from the object that owns it', () => {
    const seq = ['src/panels/seq_render.js', 'src/panels/seq_interact.js', 'src/panels/seq.js']
        .map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const at = seq.indexOf('const chainIdOfItem = ');
    if (at < 0) throw new Error('chainIdOfItem is gone');
    const body = seq.slice(at, seq.indexOf('\n        };', at));
    if (!/renderer\.ownerOf\(first\)/.test(body)) {
        throw new Error("a clicked item's chain is read from the edited object's"
            + ' frame, not from the object that owns the position');
    }
    const app = seq.indexOf('const applyResidueSelection = ');
    const guard = seq.slice(app, app + 500);
    if (/objectsData\[objectName\]/.test(guard)) {
        throw new Error('a selection is refused on the edited object having no'
            + ' frames, which says nothing about the section clicked in');
    }
    if (!/renderer\.coords \|\| !renderer\.coords\.length/.test(guard)) {
        throw new Error('nothing checks that there is anything loaded to select');
    }
});

// COPY ENDS ON THE OBJECT IT MADE, however many objects it made. A
// single-object Copy has always switched to the copy; under a merge the edit
// runs once per object and each turn puts the edited object back, so the
// switch happens once, after they have all had their turn.
t('a multi-object copy ends on what it made', () => {
    const v = mergedViewer();
    v.residueSelection = new Set([1, 4]);
    v._showObject = function (name) { this.currentObjectName = name; this._shown = name; };
    let made = 0;
    v._perObjectEdit(() => {
        // what Copy does: makes an object and switches to it
        const name = 'copy' + (++made);
        v.objectsData[name] = { frames: [{ coords: [[0, 0, 0]], chains: ['A'] }] };
        v.currentObjectName = name;
        return name;
    });
    eq(made, 2, 'one copy per object the selection reached');
    eq(v._shown, 'copy2', 'and it ends on the last one it made');
});

// ...AND A PAGE CAN HOLD SEVERAL VIEWERS. The picker lives outside the viewer's
// own container, so the renderer falls back to the document - which on a grid
// would hand this renderer another viewer's picker, and both would drive it.
t('the picker is only taken from the document when there is one of them', () => {
    const mol = L.src;
    const at = mol.indexOf("const objectSelect = containerElement.querySelector('#objectSelect')");
    if (at < 0) throw new Error('the picker lookup is gone');
    const call = mol.slice(at, at + 500);
    if (/getElementById\('objectSelect'\)/.test(call)) {
        throw new Error('the fallback takes the first match in the document,'
            + " which on a page with several viewers is another viewer's");
    }
    if (!/all\.length === 1 \? all\[0\] : null/.test(call)) {
        throw new Error('the fallback does not check that there is exactly one');
    }
});

// ---------------------------------------------------------------------------
// 🔴 CONECT IS FIXED-WIDTH, AND THE PARTNER FIELDS STARTED ONE COLUMN LATE.
//
// The record is `CONECT` in 1-6, this atom's serial in 7-11, and up to four
// partners in 12-16, 17-21, 22-26, 27-31. The reader took the partners from
// column 13 onward, and `trim()` covered for it up to 9,999 atoms: a field is
// RIGHT-justified, so a four-digit serial sits at 12..16 with a space in front
// and reading 12..17 returns the same number with a space after.
//
// At five digits there is no padding left to lose. `12346` written at 11..16
// reads as `23461` - the leading digit gone and the first digit of the next
// partner picked up. That is not a silent drop: on the fixture below, serial
// 10000's partner comes back as 1, an atom that in a real structure EXISTS and
// is somewhere else entirely, so a stick is drawn straight across the picture.
//
// Every structure past 9,999 atoms, which is most of the ones large enough to
// carry CONECT records at all.
t('CONECT partners are read from the columns the format puts them in', () => {
    const ctx = vm.createContext({ console, TextDecoder, TextEncoder });
    ctx.window = ctx; ctx.self = ctx;
    vm.runInContext(L.utils, ctx, { filename: 'utils' });
    const parsePDB = vm.runInContext('parsePDB', ctx);
    const conect = (a, b) => 'CONECT' + String(a).padStart(5) + String(b).padStart(5);

    // FOUR DIGITS AND FIVE. The four-digit case is what made this survive, so
    // it is in here as the control: a fix that broke it would be no better.
    for (const base of [1, 10000]) {
        const map = parsePDB([conect(base, base + 1),
                              conect(base + 1, base + 2), 'END'].join('\n')).conectMap;
        const got = [...map].map(([k, v]) => k + '->' + v.join(',')).join(' ');
        const want = `${base}->${base + 1} ${base + 1}->${base + 2}`;
        if (got !== want) {
            throw new Error(`serials from ${base} read as "${got}", expected "${want}"`);
        }
    }
    // ...and all FOUR partner fields, on one line, which is what an atom with
    // four bonds writes. A reader off by one column loses the fourth entirely,
    // because its field would end past column 31.
    const four = 'CONECT' + [500, 501, 502, 503, 504].map(
        (n) => String(n).padStart(5)).join('');
    const partners = parsePDB(four + '\nEND').conectMap.get(500) || [];
    if (partners.join(',') !== '501,502,503,504') {
        throw new Error('a four-partner CONECT read as ' + partners.join(','));
    }
});

// 🔴 A CIF TEXT FIELD IS ONE VALUE, FROM A `;` IN COLUMN ZERO TO THE NEXT.
// The metadata loop reader tokenised it as words, so 4YBB's assembly 1 began
// with chain ";A" - which matched nothing, and the 16S rRNA was dropped from
// the biological assembly - while the closing `;` fell into the NEXT row and
// read assembly 2's id as ";". Both rows are checked: the second is what a
// fix that only stripped a leading `;` would still get wrong.
t('a CIF text field in an assembly loop is one value', () => {
    const ctx = vm.createContext({ console, TextDecoder, TextEncoder });
    ctx.window = ctx; ctx.self = ctx;
    vm.runInContext(L.utils, ctx, { filename: 'utils' });
    const read = vm.runInContext('parseMinimalCIF_light', ctx);
    const ops = vm.runInContext('extractCIFBiounitOperations', ctx);
    const cif = [
        'data_TEST', '#', 'loop_',
        '_pdbx_struct_assembly_gen.assembly_id',
        '_pdbx_struct_assembly_gen.oper_expression',
        '_pdbx_struct_assembly_gen.asym_id_list',
        '1 1 ', ';A,B,', 'C', ';',
        '2 1 ', ';V,W', ';',
        '# ',
        '_pdbx_struct_oper_list.id                   1 ',
        '_pdbx_struct_oper_list.matrix[1][1]         1.0 ',
        '#', ''].join('\n');
    const [, rows] = read(cif, ['_pdbx_struct_assembly_gen.'])[0];
    const got = rows.map((r) => r.join('|').replace(/\n/g, '/')).join(' ; ');
    if (got !== '1|1|A,B,/C ; 2|1|V,W') {
        throw new Error('assembly rows read as "' + got + '"');
    }
    const chains = (ops(cif) || [{ chains: [] }])[0].chains.join(',');
    if (chains !== 'A,B,C') throw new Error('assembly 1 chains read as ' + chains);
});

t('processMailbox forwards viewer block and routes single-frame replace payloads', () => {
    const ui = L.read('src/parts/ui_sync.js');
    const at = ui.indexOf('const processMailbox = () => {');
    if (at < 0) throw new Error('processMailbox not found in parts/ui_sync.js');
    const body = ui.slice(at, ui.indexOf('\n    };', at) + 7);
    if (!/handleIncrementalStateUpdate\(frames,\s*meta,\s*seq,\s*payload\.viewer\s*\|\|\s*null\)/.test(body)) {
        throw new Error('processMailbox drops payload.viewer when calling handleIncrementalStateUpdate');
    }
    if (!/handleReplaceFrame\(payload\.frame/.test(body)) {
        throw new Error('processMailbox does not route replace payloads to handleReplaceFrame');
    }
});

t('pLDDT selection signature changes when non-first selected residues change', () => {
    const plddt = L.read('src/panels/plddt.js');
    const at = plddt.indexOf('function selKey(');
    if (at < 0) throw new Error('selKey not found in panels/plddt.js');
    const selKey = new Function('return ' + plddt.slice(at, plddt.indexOf('\n}\n', at) + 2))();
    const k1 = selKey(new Set([10, 20]));
    const k2 = selKey(new Set([10, 30]));
    if (k1 === k2) {
        throw new Error('selKey([10, 20]) === selKey([10, 30]): ' + k1);
    }
});

t('stationMeshOf orders rib prims before side-chain stickFace and joint prims', () => {
    const gpu = L.read('src/cartoon/paintgl_stations.js');
    const at = gpu.indexOf('function stationMeshOf(');
    if (at < 0) throw new Error('stationMeshOf not found in cartoon/paintgl_stations.js');
    const body = gpu.slice(at, gpu.indexOf('\nfunction ', at + 1));
    if (!/for\s*\(\s*let\s+pass\s*=\s*0;\s*pass\s*<\s*2;\s*pass\+\+\s*\)/.test(body)
        || !/if\s*\(\s*pass\s*!==\s*0\s*\|\|\s*p\.kind\s*!==\s*'rib'/.test(body)) {
        throw new Error('stationMeshOf must emit all rib prims in pass 0 before stickFace/joint prims in pass 1');
    }
});

t('4-leg ligand junctions cache topology per _topologyKey and clamp collar setback t4', () => {
    const geom = L.read('src/cartoon/geom_sticks.js');
    if (!/renderer\._junctionTopo/.test(geom) || !/renderer\._junctionTopoKey/.test(geom)) {
        throw new Error('geom.js must cache 4-leg junction topology on renderer._junctionTopo');
    }
    if (!/if\s*\(\s*t4\s*>\s*0\.35\s*\*\s*len4\s*\)\s*t4\s*=\s*0\.35\s*\*\s*len4/.test(geom)) {
        throw new Error('geom.js must clamp collar setback t4 to 0.35 * len4 instead of abandoning the collar');
    }
});

t('secForColor populates shared SS cache so renderCartoon builds once', () => {
    const vm = require('vm');
    const sb = {
        window: { addEventListener() {}, dispatchEvent() {} },
        document: { createElement: () => ({ getContext: () => null }) },
        console, performance: { now: () => 0 }, Event: function Event() {},
    };
    sb.window.window = sb.window;
    vm.createContext(sb);
    for (const f of ['geom_ss.js', 'geom_nucleic.js', 'geom_helpers.js', 'geom_sticks.js', 'geom_run.js', 'geom_palette.js', 'geom.js', 'paint2d.js']) {
        vm.runInContext(L.read('src/cartoon/' + f), sb, { filename: f });
    }
    const C = sb.window.py2dmolCartoon;
    const coords = [];
    const types = [];
    const names = [];
    const segs = [];
    for (let i = 0; i < 12; i++) {
        const t = i * 1.7453;
        coords.push({ x: 2.3 * Math.cos(t), y: 2.3 * Math.sin(t), z: i * 1.5 });
        types.push('P');
        names.push('ALA');
        if (i > 0) segs.push({ idx1: i - 1, idx2: i, type: 'P' });
    }
    const ctx = new Proxy(
        { canvas: { width: 320, height: 240 } },
        { get: (t, k) => (k in t ? t[k] : k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : k === 'measureText' ? () => ({ width: 5 }) : () => {}) }
    );
    const r = {
        coords,
        rotatedCoords: coords,
        positionTypes: types,
        positionNames: names,
        segmentIndices: segs,
        objectsData: { helix: { maxExtent: 30, frames: [{ coords }] } },
        currentObjectName: 'helix',
        currentFrame: 0,
        style: 'cartoon',
        viewerState: { extent: 30, zoom: 1, ortho: 1, focalLength: 100 },
        lineWidth: 3.0,
        visibilityMask: null,
        outlineMode: 'on',
        relativeOutlineWidth: 3,
        shadowEnabled: true,
        cartoonShade: 1,
        colorMode: 'chain',
        screenFrameId: 0,
        screenX: new Float64Array(12),
        screenY: new Float64Array(12),
        screenRadius: new Float64Array(12),
        screenValid: new Uint8Array(12),
        _viewportScale: () => 10,
        _calculateSegmentWidthMultiplier: () => 1,
        _coordsKey: () => 'helix|0|12',
    };
    const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    sb.window.__py2dmolDebug.ssBuilds = 0;
    const secC = C.secForColor(r);
    if (sb.window.__py2dmolDebug.ssBuilds !== 1) throw new Error('expected 1 ssBuild after secForColor, got ' + sb.window.__py2dmolDebug.ssBuilds);
    C.render(r, ctx, 320, 240, cols);
    if (sb.window.__py2dmolDebug.ssBuilds !== 1) throw new Error('renderCartoon rebuilt SS after secForColor: ' + sb.window.__py2dmolDebug.ssBuilds);
    if (r._cartoonSec !== secC) throw new Error('renderCartoon did not adopt _ssColorSec');
    if (r._cartoonLadder !== r._ssColorLadders) throw new Error('renderCartoon did not adopt _ssColorLadders');
});
};

if (require.main === module) {
    module.exports();
    const { pass, fail } = require('../lib/lifted.js').getCounts();
    console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
    process.exit(fail ? 1 : 0);
}
