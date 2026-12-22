// Interaction suite: cost_and_merge
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, t, eq } = require('../lib/lifted.js');
const { cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer } = require('../lib/interaction_helpers.js');

module.exports = function run() {
// ---------------------------------------------------------------------------
// WHAT A FRAME COSTS, which is the whole of the gesture decision. Lifted out of
// the cartoon plugin as source text, for the usual reason: a paraphrase of a
// cost estimator agrees with itself forever.
// Anchored STRUCTURALLY - the costKey line and the `if (!cacheRebuilt)` block,
// brace-matched - rather than on the text of any expression inside it. An
// earlier version ended the slice on the ratio expression, so editing that
// expression did not fail a test, it stopped the suite from loading at all.
// Built lazily for the same reason: a missing anchor must FAIL, not crash.
let _costRecorder;
const costRecorder = (...args) => {
    if (!_costRecorder) {
        const cSrc = L.cartoon;
        const key = cSrc.indexOf('const costKey = `${renderer.currentObjectName}');
        if (key < 0) throw new Error('the costKey line moved - nothing here scores it');
        const a = cSrc.lastIndexOf('{', key);          // the block it opens
        const rec = cSrc.indexOf('if (!cacheRebuilt) {', a);
        if (rec < 0) throw new Error('the cost-recording block moved');
        let d = 0, k = cSrc.indexOf('{', rec);
        for (; k < cSrc.length; k++) {
            if (cSrc[k] === '{') d++;
            else if (cSrc[k] === '}' && !--d) break;
        }
        _costRecorder = new Function('renderer', 'n', '_t0', 'cacheRebuilt',
            'performance', cSrc.slice(a, k + 1));
    }
    return _costRecorder(...args);
};

// one frame: `ms` is what it cost, `inked` whether the outline was drawn
const frame = (r, ms, inked, opts = {}) => {
    r._inkRan = inked;
    costRecorder(r, opts.n === undefined ? 100 : opts.n, 0,
        !!opts.cacheRebuilt, { now: () => ms });
};
const mkCostRenderer = () => ({ currentObjectName: 'obj',
    displayWidth: 900, displayHeight: 900 });

// EVERY SOURCE OF NOISE IN A FRAME TIME IS ONE-SIDED. JIT, a cold cache, a GC
// pause, another process taking the CPU - all of them only make a frame slower.
// So the cheapest of the last five is the frame's real cost and the dearer ones
// are that cost plus an accident, which is why the estimate is the minimum. The
// median let a RUN of consecutive cold frames - exactly how warm-up arrives -
// carry the whole window: measured on 1UBQ, 27.7 ms on the first drag against
// 6.1 on the second, with nothing about the structure changed.
t('the frame-cost estimate is the cheapest of the last five, not the median', () => {
    const r = mkCostRenderer();
    // a warm-up run followed by steady frames, which is what a drag looks like
    for (const ms of [40, 40, 40, 8, 9]) frame(r, ms, true);
    if (r._lastInkedMs !== 8) {
        throw new Error('estimate is ' + r._lastInkedMs + ' ms, want 8 - the median'
            + ' of this window is 40, which is three cold frames deciding a drag');
    }
    // and it must still be a WINDOW: the cheap frames age out, so a structure
    // that gets dearer - a zoom in, a style change - is not held to a price it
    // no longer costs
    for (const ms of [30, 31, 32, 33, 34]) frame(r, ms, true);
    if (r._lastInkedMs !== 30) {
        throw new Error('a sample outside the last five still counts: got ' + r._lastInkedMs);
    }
});

// THE SAME STRUCTURE MUST NOT DECIDE DIFFERENTLY DRAG TO DRAG. This is the
// reported symptom - "similar sized objects, I jump between slow and fast" -
// and it is reproduced here as the sequence a real gesture produces: a few cold
// frames, then steady ones, repeated. The estimate must land on the steady cost
// each time rather than on whichever population happens to fill the window.
t('repeated drags on one structure reach the same verdict', () => {
    const BUDGET = 25;
    const verdicts = [];
    const r = mkCostRenderer();
    for (let drag = 0; drag < 4; drag++) {
        // warm-up frames arrive CONSECUTIVELY, then the drag settles
        for (const ms of [38, 36, 34]) frame(r, ms, true);
        for (const ms of [9, 10, 9, 11]) frame(r, ms, true);
        verdicts.push(r._lastInkedMs > BUDGET);
    }
    if (verdicts.some((v) => v !== verdicts[0])) {
        throw new Error('the same structure was judged ' + JSON.stringify(verdicts)
            + ' over four identical drags');
    }
    if (verdicts[0]) throw new Error('a 9 ms structure was called unaffordable');
});

// COST IS PER PIXEL AS MUCH AS PER STRUCTURE. Keyed on the object alone, samples
// taken at 900px stayed in place to decide frames at 1400px - 2.4x the work.
t('the cost history is thrown away when the canvas changes size', () => {
    const r = mkCostRenderer();
    for (const ms of [4, 4, 4]) frame(r, ms, true);
    if (r._lastInkedMs !== 4) throw new Error('history did not fill');
    r.displayWidth = 1400; r.displayHeight = 1400;
    frame(r, 40, true);
    if (r._lastInkedMs !== 40) {
        throw new Error('a 900px sample survived the resize and is deciding 1400px'
            + ' frames: estimate ' + r._lastInkedMs);
    }
    // ...but not for a nudge of a few pixels, or a resize drag clears it every frame
    r.displayWidth = 1402;
    frame(r, 41, true);
    if (r._lastInkedMs !== 40) {
        throw new Error('a 2px change wiped the history - a resize drag would leave'
            + ' it permanently empty');
    }
});

// A FRAME THAT ALSO DRAWS THE INK CANNOT BE CHEAPER THAN THE SAME FRAME WITHOUT
// IT. The two sides of this ratio are taken from different moments, so the raw
// quotient went as low as 0.77 in measurement - and below 1 it makes the
// degraded estimate cheaper than the bare frame it is built from, which brings
// the outline back onto a frame that cannot afford it.
t('the ink-cost ratio can never say ink is free', () => {
    const r = mkCostRenderer();
    for (const ms of [20, 21, 22]) frame(r, ms, false);   // bare frames
    for (const ms of [10, 11, 12]) frame(r, ms, true);    // inked, and CHEAPER
    if (!(r._inkRatio >= 1)) {
        throw new Error('ratio is ' + r._inkRatio + ' - the estimate while degraded'
            + ' is now cheaper than the bare frame it multiplies');
    }
});



// SEVERAL OBJECTS AS ONE COORDINATE ARRAY (_mergeObjects).
//
// The overlay merges the frames of one object; this merges the current frame
// of several, and the whole point is that downstream cannot tell them apart -
// one array, one bond list, one map back to where each position came from.
// What can go wrong is entirely arithmetic: an unoffset bond index joins two
// structures that never touched, and a field that arrives short slides every
// position after it onto the wrong residue.

t('a merge concatenates the objects and maps each position back to its source', () => {
    const v = mergeViewer();
    const m = v._mergeObjects(['A', 'B']);
    eq(m.coords.length, 5, 'merged positions');
    eq(m.sourceNames.join(','), 'A,B', 'sources');
    eq(m.sourceIdMap.join(''), '00011', 'source of each position');
    eq(m.sourceOffsets.join(','), '0,3', 'where each source starts');
    // B is parked on frame 1, so its SECOND frame is the one merged
    eq(m.coords[3][0], 5, 'B contributed the frame it is parked on');
});

// AN ALIGNMENT IS A RIGID MOTION HELD ON THE OBJECT, applied on the way to the
// screen. The coordinates on disk are never rewritten, which is what makes
// aligning twice safe, undoing free, and a re-fetch not a silent revert.
//
// It goes in _resolvedFrame and not in the merge because that is the one place
// BOTH the merge and the single-object load pass through. An aligned object
// shown by itself, drawn where its file put it, is the same picture as "the
// alignment was forgotten" - and nothing on screen would say which.
function alignedViewer() {
    const v = mergeViewer();
    v._invalidateSegmentCache = () => {};
    v._loadFrameData = () => {};
    v.render = () => {};
    v.multiState = { enabled: false };
    return v;
}
// a quarter turn about z, then 10 along x: every component moves, and no
// component moves the same way twice
const QUARTER = { t: [10, 0, 0], u: [0, -1, 0, 1, 0, 0, 0, 0, 1] };

t('the frame an object is parked on is one answer, for the merge and the aligner', () => {
    const v = alignedViewer();
    // 🔴 EVERY DRAWN OBJECT FOLLOWS THE ONE TIMELINE. This used to read each
    // non-edited object's SAVED frame, which never advances - so playing a
    // long trajectory beside a short one left the short one frozen on frame 0
    // for the whole run. The position is the viewer's; what each object makes
    // of it is its policy's, and A here has one frame and holds it.
    eq(v.currentFrame, 1, 'the timeline is on position 1');
    eq(v._parkedFrameIndex('A'), 0, 'a one-frame object holds its only frame');
    eq(v._parkedFrameIndex('B'), 1, '...and a longer one is at that position');
    eq(v._parkedFrameIndex('nope'), -1, 'an object that is not there has no frame');
});

// A SHORT OBJECT AND A LONG ONE SHARE THE TIMELINE, and the policy is the
// whole of what the short one does past its own end. Asked of the funnel the
// merge and the aligner both use, so the drawn frame and the fitted frame
// cannot come apart.
t('a timeline position past an object\'s end is its policy\'s answer, not an error', () => {
    const v = alignedViewer();
    const frames = (n) => Array.from({length: n}, () => ({coords: [{x: 0, y: 0, z: 0}]}));
    v.objectsData.A.frames = frames(10);
    v.objectsData.B.frames = frames(4);
    const at = (t) => { v.currentFrame = t; return [v._parkedFrameIndex('A'), v._parkedFrameIndex('B')]; };

    eq(v._timelineLength(), 10, 'the timeline is as long as the longest drawn object');

    // HOLD, the default: the short one stops on its last frame and says
    // nothing more. Nothing is invented.
    eq(at(3).join(), '3,3', 'inside both, a position is that frame of each');
    eq(at(7).join(), '7,3', 'past the short one it holds its last frame');
    eq(at(9).join(), '9,3', 'and goes no further');

    // LOOP: says the short one is periodic.
    v.objectsData.B.framePolicy = 'loop';
    eq(at(3).join(), '3,3', 'inside its own length loop is the identity');
    eq(at(4).join(), '4,0', 'and past it, round again');
    eq(at(9).join(), '9,1', '');

    // STRETCH: says the two are the same process sampled differently, so the
    // ends must meet - first frame to first, last to last.
    v.objectsData.B.framePolicy = 'stretch';
    eq(at(0).join(), '0,0', 'stretch starts both at their first frame');
    eq(at(9).join(), '9,3', '...and ends both at their last');
    eq(at(3)[1], 1, 'and spreads the short one evenly in between');

    // A ONE-FRAME OBJECT IS ONE FRAME UNDER EVERY POLICY - a static reference
    // structure beside a trajectory, which is the commonest case there is.
    for (const p of ['hold', 'loop', 'stretch']) {
        v.objectsData.B.framePolicy = p;
        v.objectsData.B.frames = frames(1);
        eq(at(7).join(), '7,0', 'one frame is held by ' + p);
        v.objectsData.B.frames = frames(4);
    }
});

t('an aligned object is drawn moved, and its file is not touched', () => {
    const v = alignedViewer();
    v.setAlignTransform('B', QUARTER);
    const m = v._mergeObjects(['A', 'B']);
    // B's frame 1 starts at [5,0,0]: a quarter turn about z sends it to [0,5,0],
    // then +10 in x
    eq(m.coords[3][0], 10, 'B moved in x');
    eq(m.coords[3][1], 5, 'B turned into y');
    eq(m.coords[0][0], 0, 'A did not move - only the object carrying a transform does');
    eq(v.objectsData.B.frames[1].coords[0][0], 5,
        'the alignment rewrote the coordinates on disk');
});

t('the single-object path is moved too, not just the merge', () => {
    const v = alignedViewer();
    v.setAlignTransform('B', QUARTER);
    // _loadFrameData reads _resolvedFrame, which is where the transform lives
    const f = v._resolvedFrame(v.objectsData.B, 1);
    eq(f.coords[0][0], 10, 'an object shown by itself is drawn where it was aligned');
    eq(f.coords[0][1], 5, 'and turned with it');
});

t('aligning again replaces, and undoing is free', () => {
    const v = alignedViewer();
    v.setAlignTransform('B', QUARTER);
    v.setAlignTransform('B', QUARTER);
    // a SECOND quarter turn would put B at [10,-5,0] via [0,5,0] -> [-5,0,0]+10
    eq(v._mergeObjects(['A', 'B']).coords[3][1], 5,
        'two runs compounded - the transform is applied to already-moved coordinates');
    eq(v.anyAlignment(), true, 'something is off its file coordinates');
    eq(v.clearAlignments(), 1, 'one object was put back');
    eq(v.anyAlignment(), false, 'and nothing is aligned any more');
    eq(v._mergeObjects(['A', 'B']).coords[3][0], 5, 'B is back where its file put it');
    eq(v.clearAlignments(), 0, 'undoing twice is not an event');
});

t('a side chain with no frame of its own is turned by hand', () => {
    const v = alignedViewer();
    // A side-chain row stores an offset in a LOCAL frame built from the
    // backbone, so a rigid motion of the backbone carries it - except rows
    // marked frameOf -1, whose offset is in WORLD axes because the copy they
    // came from was too short to be framed. Those have to be rotated here or
    // the atom keeps its old orientation while its residue turns.
    v.objectsData.B.frames[1].sidechains = {
        pos: [0, 1], frameOf: [0, -1],
        coef: new Float32Array([1, 0, 0, 1, 0, 0]),
        names: ['CB', 'CB'], elements: ['C', 'C'],
        bonds: [], toBackbone: []
    };
    v.setAlignTransform('B', QUARTER);
    const f = v._resolvedFrame(v.objectsData.B, 1);
    eq(Math.round(f.sidechains.coef[0]), 1, 'a FRAMED row is carried by its frame, untouched');
    eq(Math.round(f.sidechains.coef[1]), 0, '...in both components');
    eq(Math.round(f.sidechains.coef[3]), 0, 'a LOOSE row was rotated');
    eq(Math.round(f.sidechains.coef[4]), 1, '...into y, with the residue it hangs off');
    eq(v.objectsData.B.frames[1].sidechains.coef[3], 1,
        'the stored table was rewritten in place');
});

t('a merged bond can never join two objects', () => {
    const v = mergeViewer();
    const m = v._mergeObjects(['A', 'B']);
    eq(m.bonds.length, 2, 'bond count');
    eq(m.bonds[0].join('-'), '1-2', "A's bond is unmoved");
    eq(m.bonds[1].join('-'), '3-4', "B's bond is offset onto B's positions");
    for (const b of m.bonds) {
        if (m.sourceIdMap[b[0]] !== m.sourceIdMap[b[1]]) {
            throw new Error('a bond spans two objects: ' + b.join('-'));
        }
    }
});

t('a field missing from one object cannot shift the ones after it', () => {
    const v = mergeViewer();
    const m = v._mergeObjects(['A', 'B']);
    // B has no names, types or residue numbers at all, and a plddts array
    // one short of its coordinates
    for (const k of ['plddts', 'chains', 'position_types', 'position_names',
        'position_elements', 'residue_numbers']) {
        eq(m[k].length, 5, k + ' length');
    }
    // ...and A's own values are still against A's positions
    eq(m.position_names.slice(0, 3).join(','), 'ALA,GLY,HEM', 'A names');
    eq(m.residue_numbers[2], 900, "A's ligand residue number");
    eq(m.plddts.slice(0, 3).join(','), '10,20,30', 'A plddts');
    eq(m.chains.join(''), 'AAABB', 'chains');
});

t('PAE is dropped across objects and kept for one', () => {
    const v = mergeViewer();
    v.objectsData.A.frames[0].pae = [[0, 1], [1, 0]];
    eq(v._mergeObjects(['A']).pae !== null, true, 'one object keeps its PAE');
    eq(v._mergeObjects(['A']).autoColor, 'plddt', 'and colours by it');
    eq(v._mergeObjects(['A', 'B']).pae, null, 'two objects have no shared PAE');
});

t('merging one object is the same data as loading it alone', () => {
    const v = mergeViewer();
    const m = v._mergeObjects(['A']);
    eq(m.coords.length, 3, 'positions');
    eq(m.sourceIdMap.every((s) => s === 0), true, 'one source');
    eq(m.bonds[0].join('-'), '1-2', 'bonds unmoved');
    eq(m.autoColor, 'rainbow', 'single chain');
});

t('an empty or deleted object is skipped, not merged as a hole', () => {
    const v = mergeViewer();
    // one with no frames at all, and one with a frame holding no positions
    v.objectsData.C = { frames: [] };
    v.objectsData.D = { frames: [{ coords: [] }] };
    const m = v._mergeObjects(['A', 'gone', 'C', 'D', 'B']);
    eq(m.sourceNames.join(','), 'A,B', 'only the objects with positions');
    eq(m.sourceOffsets.join(','), '0,3', 'and no empty source in between');
    eq(m.coords.length, 5, 'positions');
    eq(v._mergeObjects(['gone']), null, 'nothing to merge');
});

// THE SIDE TABLES CARRY TWO DIFFERENT KINDS OF INDEX, and both have to move.
// `pos`/`frameOf` point at POSITIONS, `bonds`/`toBackbone` at ROWS of the table
// itself. Offset one and not the other and the second object grows its side
// chains on the first object's residues.
t('merged side tables offset positions and rows separately', () => {
    const v = mergeViewer();
    const table = (n) => ({
        pos: new Int32Array([0, 0]),
        frameOf: new Int32Array([0, 0]),
        coef: new Float32Array([1, 2, 3, 4, 5, 6]),
        bonds: new Int32Array([0, 1]),
        toBackbone: new Int32Array([0]),
        names: ['CB' + n, 'CG' + n],
        elements: ['C', 'C'],
        onBackbone: new Uint8Array([0, 0])
    });
    v.objectsData.A.frames[0].sidechains = table('a');
    v.objectsData.B.frames[1].sidechains = table('b');
    const sc = v._mergeObjects(['A', 'B']).sidechains;
    eq(sc.pos.length, 4, 'rows');
    eq(Array.from(sc.pos).join(','), '0,0,3,3', "B's rows point at B's positions");
    eq(Array.from(sc.frameOf).join(','), '0,0,3,3', 'frames likewise');
    eq(Array.from(sc.bonds).join(','), '0,1,2,3', "B's bond is between B's rows");
    eq(Array.from(sc.toBackbone).join(','), '0,2', 'to-backbone rows');
    eq(sc.names.join(','), 'CBa,CGa,CBb,CGb', 'names in order');
    eq(sc.coef.length, 12, 'coefficients');
    // one object at offset zero is handed through untouched
    delete v.objectsData.B.frames[1].sidechains;
    eq(v._mergeObjects(['A']).sidechains, v.objectsData.A.frames[0].sidechains,
        'a lone table is not rebuilt');
});


// WHICH POSITIONS MAY BE PART OF THE SAME THING (sourceGroups).
//
// One coordinate array can hold several structures - every frame of a
// trajectory, or several objects - and the rules that must not cross a source
// boundary (bonding, chain counting, shadowing) all read this one array. The
// case that bites is that SIDE CHAINS ARE APPENDED AFTER the merge: read raw,
// the map is short and every appended atom comes back undefined, which
// compares equal to every other undefined - so they become one phantom source,
// and each is severed from the residue it grows out of.
function grpViewer(n) {
    const v = new Cls();
    v.coords = new Array(n).fill(0);
    v.overlayState = { enabled: false, frameIdMap: null };
    v.multiState = { enabled: false, sourceIdMap: null };
    return v;
}

t('no merge means every position may reach any other', () => {
    eq(grpViewer(4).sourceGroups(), null, 'no groups');
});

t('the overlay and the object merge answer through one array', () => {
    const a = grpViewer(4);
    a.overlayState = { enabled: true, frameIdMap: [0, 0, 1, 1] };
    eq(a.sourceGroups().join(''), '0011', 'frames');
    const b = grpViewer(4);
    b.multiState = { enabled: true, sourceIdMap: [0, 1, 1, 1] };
    eq(b.sourceGroups().join(''), '0111', 'objects');
    // both set: the frames of ONE object, which is the merge that is loaded
    b.overlayState = { enabled: true, frameIdMap: [0, 0, 1, 1] };
    eq(b.sourceGroups().join(''), '0011', 'the overlay is the loaded merge');
});

t('an appended side-chain atom belongs to the source of its residue', () => {
    const v = grpViewer(6);
    v.multiState = { enabled: true, sourceIdMap: [0, 0, 1, 1] };
    // two atoms appended, one grown from position 1 and one from position 3
    v.sidechainMap = new Map([[4, { owner: 1 }], [5, { owner: 3 }]]);
    const g = v.sourceGroups();
    eq(g.length, 6, 'one id per position');
    eq(g.join(','), '0,0,1,1,0,1', 'each atom took its residue\'s source');
    // ...and the same array is handed back rather than rebuilt per read
    eq(v.sourceGroups(), g, 'cached');
    // a rebuilt map is not the cached one
    v.multiState = { enabled: true, sourceIdMap: [0, 0, 0, 1] };
    eq(v.sourceGroups().join(','), '0,0,0,1,0,1', 'rebuilt for a new merge');
});

t('an appended atom with no owner is its own source, never somebody else\'s', () => {
    const v = grpViewer(5);
    v.multiState = { enabled: true, sourceIdMap: [0, 0, 1, 1] };
    v.sidechainMap = null;
    const g = v.sourceGroups();
    if (g[4] === 0 || g[4] === 1) {
        throw new Error('an unowned position was folded into a real source');
    }
});

t('a map longer than the array is refused', () => {
    const v = grpViewer(2);
    v.multiState = { enabled: true, sourceIdMap: [0, 0, 1, 1] };
    eq(v.sourceGroups(), null, 'stale map');
});

// ...and the gates actually read it. Each of these used to test
// overlayState.frameIdMap directly, which is how the overlay came to sever
// side chains from their backbone and shade them as a source of their own.
t('nothing gates connectivity or shadows on the frame map directly', () => {
    const src2 = L.src;
    if (src2.indexOf('\n        sourceGroups()') < 0) throw new Error('sourceGroups is gone');
    // the segment builder: where bonds and chain breaks are decided
    const at = src2.indexOf('// Generate Segment Definitions ONCE');
    const to = src2.indexOf('this.cachedSegmentIndices = this.segmentIndices.map', at);
    if (at < 0 || to < 0) throw new Error('cannot find the segment builder');
    if (/frameIdMap/.test(src2.slice(at, to))) {
        throw new Error('the segment builder reads frameIdMap instead of sourceGroups()');
    }
    const shadow = src2.slice(src2.indexOf('renderShadows && !skipShadowCalc'), 
        src2.indexOf('renderShadows && !skipShadowCalc') + 2600);
    if (/frameIdMap/.test(shadow)) {
        throw new Error('the shadow pass reads frameIdMap instead of sourceGroups()');
    }
    // ...and it does still ask. A merged view that shades every source
    // together is the mud the per-frame pass was written to avoid, and it is
    // also "do not cast shadow between objects" broken.
    if (!/const shadowGroups = this\.sourceGroups\(\);/.test(shadow)) {
        throw new Error('the shadow pass no longer groups by source');
    }
});

// SHOWING SEVERAL OBJECTS: what setShownObjects actually does.
//
// The single-object case must not go through the merge at all - it is the case
// that runs a thousand times a session, and a merge path it does not need is a
// merge path that can slow it down or quietly change it.

/** ...and the same, with both objects showing. */

t('a second object does not put itself on screen', () => {
    const v = shownViewer();
    eq(v.drawnObjects().join(','), 'A', 'only the object being edited');
    eq(v.multiState.enabled, false, 'nothing merged');
    // ...and asking for what is already drawn changes nothing
    eq(v.setShownObjects(['A']), false, 'A was already the drawn object');
    eq(v.loaded.length, 0, 'nothing reloaded');
});

t('going back to one object leaves the merge', () => {
    const v = mergedViewer();
    eq(v.setShownObjects(['A']), true, 'the picture changed');
    eq(v.multiState.enabled, false, 'no merge for one object');
    eq(v.loaded.length, 1, 'reloaded');
    eq(v.loaded[0].single, 0, 'as a plain frame');
});

t('showing two objects merges them and records where each starts', () => {
    const v = shownViewer();
    eq(v.setShownObjects(['A', 'B']), true, 'the picture changed');
    eq(v.multiState.enabled, true, 'merged');
    eq(v.multiState.sourceNames.join(','), 'A,B', 'sources');
    eq(v.multiState.sourceOffsets.join(','), '0,3', 'offsets');
    eq(v.loaded.length, 1, 'loaded once');
    eq(v.loaded[0].coords.length, 5, 'as one array');
    // EVERY OBJECT'S OWN VISIBILITY, expanded. Nobody has hidden anything, so
    // all five positions are visible - left as the current object's mask, the
    // second object is hidden entirely because the mask never mentions it.
    eq(v.mask.positions.size, 5, 'both objects are visible');
    eq(v.mask.visibilityMode, 'default', 'nothing is hidden, so nothing is explicit');
    // ...and the selection is CARRIED, not cleared: a residue keeps its place
    // whichever array it lands in - see _selectionAsOwners.
    eq(!!v.selectionCleared, false, 'the selection was thrown away');
    eq(v.segCleared && v.shadowCleared, true, 'the caches for both were dropped');
    // THE CAMERA HAS TO FRAME THE LOT. Left on the current object, the second
    // one is simply out of shot - measured in the browser as two structures
    // correctly merged, mapped and coloured, with LESS ink than one alone.
    if (!v.viewerState.center) throw new Error('the view was not re-centred');
    if (!(v.viewerState.extent > 0)) throw new Error('the view extent still fits one object');
    const st = v.drawnStats();
    // 🔴 OVER EVERY FRAME, NOT THE ONE SHOWING - which is what
    // _recomputeObjectStats has always meant for ONE object, so the merge now
    // means the same. A has 3 positions in its single frame and B has 1 and 2
    // in its two, so the walk sees 6. Measured from the merged array it was 5,
    // the current frame's, and that number MOVED on every frame step: the
    // camera breathed, and the extent is in the mesh's topological signature,
    // so the station fast path was refused and the whole mesh rebuilt every
    // step (measured 42-59 ms against 21-25 on a nucleosome beside a 20-frame
    // ensemble, rebuilding 20,406 ribbon faces that had not moved).
    if (!st || !(st.maxExtent > 0) || st.totalPositions !== 6) {
        throw new Error('drawnStats does not describe the merge over all its'
            + ' frames: ' + JSON.stringify(st && st.totalPositions));
    }
    // ...AND A FRAME STEP DOES NOT MOVE IT. The whole point, and it needs no
    // browser: the same objects at a different position must measure the same.
    const was = JSON.stringify([st.center, st.maxExtent, st.stdDev]);
    // ...NOR PAY FOR IT AGAIN. The walk is over every frame of every drawn
    // object, and _applyShownObjects runs on every step - so the answer is
    // cached against what it was measured from. Recomputing gives the same
    // numbers, so only a call count can see this.
    let walks = 0;
    const walk = v._mergedStatsOfFrames;
    v._mergedStatsOfFrames = function (...a) { walks++; return walk.apply(this, a); };
    // ...TO A DIFFERENT FRAME THAN THE FIXTURE IS ON, which is 1. The first
    // version of this stepped to 1 and measured nothing at all: the key was
    // unchanged because the frame was unchanged, so both mutations of the
    // cache walked straight through it.
    v.currentFrame = 0;
    v._applyShownObjects(true);
    const now = v.drawnStats();
    if (JSON.stringify([now.center, now.maxExtent, now.stdDev]) !== was) {
        throw new Error('stepping a frame moved the drawn stats: ' + was
            + ' -> ' + JSON.stringify([now.center, now.maxExtent, now.stdDev]));
    }
    if (walks !== 0) {
        throw new Error('a frame step measured every frame of every drawn'
            + ' object again for the same answer');
    }
    // ...BUT AN EDIT DOES. The cache key names what the points are - the frame
    // counts, the positions, each object's own extent - and an edit moves all
    // three. Keyed on the names alone, a Cut would leave the camera framing a
    // structure that is no longer there.
    // ...AND IT IS A CUT, NOT AN ADDED FRAME: the same number of frames with
    // different points in them, which is what an edit leaves behind. Adding a
    // frame is caught by the frame COUNT in the key, so it says nothing about
    // the other two terms - the first version of this leg pushed a frame and
    // both of those mutations walked through it.
    v.objectsData.B.frames[1] = {coords: [[90, 0, 0], [91, 0, 0]], chains: ['B', 'B']};
    v.objectsData.B.totalPositions = 3;
    v.objectsData.B.maxExtent = 45;
    v._applyShownObjects(true);
    if (walks !== 1) {
        throw new Error('an edit did not re-measure the drawn stats - the cache'
            + ' key does not name what it was measured from');
    }
    if (JSON.stringify(v.drawnStats().maxExtent) === JSON.stringify(st.maxExtent)) {
        throw new Error('a frame added 90 A away left the drawn extent where it'
            + ' was');
    }
    // ...AND SO DOES AN ALIGNMENT, which nothing else in this key can stand in
    // for: the transform is applied on the way OUT (see _transformedFrame), so
    // an object's own frames, positions and maxExtent are all untouched by it
    // while every point it contributes to the merge has moved.
    const movedTo = v.drawnStats().center.slice();
    v.objectsData.B.alignTransform = {t: [500, 0, 0], u: [1, 0, 0, 0, 1, 0, 0, 0, 1]};
    v._applyShownObjects(true);
    if (walks !== 2) {
        throw new Error('an alignment did not re-measure the drawn stats - the'
            + ' key does not name where the alignment put each object');
    }
    if (v.drawnStats().center[0] === movedTo[0]) {
        throw new Error('moving an object 500 A left the drawn centre where it'
            + ' was');
    }
    v._mergedStatsOfFrames = walk;
});

t('an object that has something hidden keeps it hidden in the merge', () => {
    const v = shownViewer();
    // B has one of its two positions hidden; A has nothing hidden at all
    v.objectsData.B.visibilityState = { positions: new Set([1]), chains: new Set(),
        heatmapBoxes: [], visibilityMode: 'explicit' };
    v.setShownObjects(['A', 'B']);
    eq(Array.from(v.mask.positions).sort((x, y) => x - y).join(','), '0,1,2,4',
        "A whole, and B's second position only");
    eq(v.mask.visibilityMode, 'explicit', 'something is hidden');
});

t('dropping back to one object leaves the merge behind', () => {
    const v = mergedViewer();
    eq(v.setShownObjects(['A']), true, 'changed');
    eq(v.multiState.enabled, false, 'merge off');
    eq(v.multiState.sourceIdMap, null, 'and its map with it');
    eq(v.loaded.length, 1, 'reloaded');
    eq(v.loaded[0].single, 0, 'as a plain frame, not a merge');
});

t('a merge of objects and a merge of frames are never both on', () => {
    const v = shownViewer();
    v.overlayState = { enabled: true, frameIdMap: [0, 0, 0] };
    v.setShownObjects(['A', 'B']);
    eq(v.exitedOverlay, true, 'the overlay was left first');
    eq(v.multiState.enabled, true, 'and the object merge is on');
});

t('a name that is not loaded is ignored, never drawn as nothing', () => {
    const v = shownViewer();
    // ...a set naming nothing that exists is stale, not "show nothing"
    eq(v.setShownObjects(['nope']), false, 'no change');
    eq(v.drawnObjects().join(','), 'A', 'still the object being edited');
    // ...and it is not REMEMBERED either. Kept, it would lie in wait: load an
    // object under that name later and it appears on screen unasked, because
    // a list the user never edited already had it ticked.
    eq(!v.shownObjects || !v.shownObjects.has('nope'), true,
        'the stale name was not kept');
});

t("each object's side chains are read at its own offset", () => {
    const v = shownViewer();
    v.objectsData.A.sidechains = new Set([1]);
    v.objectsData.B.sidechains = new Set([0]);
    eq(Array.from(v.shownSidechainSet()).join(','), '1', 'one object, no offset');
    v.setShownObjects(['A', 'B']);
    eq(Array.from(v.shownSidechainSet()).sort().join(','), '1,3',
        "B's residue 0 is merged position 3");
    eq(v.sourceOffsetOf('B'), 3, 'the offset itself');
    eq(v.sourceOffsetOf('A'), 0, 'the first object is not moved');
});

// ...and the colour. Two structures put side by side to compare come out
// identical under every other scheme - by chain both start at chain A, by
// rainbow both run blue to red - so a merged view colours by OBJECT.
t('a merged view gives each object a colour of its own', () => {
    // getAtomColor reaches a good deal of the module - the palette, the colour
    // hierarchy, the pLDDT ramps - so it is lifted with those supplied rather
    // than dragged in whole. The palette here is a stand-in on purpose: what
    // is being scored is which colour each position is sent to, not which
    // colours the palette holds.
    const src3 = L.src;
    const grab3 = (n) => {
        const i2 = src3.indexOf('\n        ' + n + '(');
        if (i2 < 0) throw new Error('cannot lift ' + n);
        let j = src3.indexOf('{', i2); let d = 0; let k = j;
        for (; k < src3.length; k++) {
            if (src3[k] === '{') d++; else if (src3[k] === '}' && !--d) break;
        }
        return src3.slice(i2, k + 1);
    };
    const C3 = new Function('resolveColorHierarchy', 'chainColors',
        'chainColorsColorblind', 'DEFAULT_GREY', 'getPlddtColor', 'getPlddtAFColor',
        // ...and _colorForMode, which the mode chain moved into so a side
        // chain following a MODE could reach it without going through the
        // literal hierarchy. getAtomColor ends in a call to it now.
        'return class {' + grab3('getAtomColor') + grab3('_colorForMode')
        + grab3('sourceGroups')
        + grab3('ownerOf') + grab3('sourceGroups')
        + ' _getEffectiveColorMode(){ return "object"; }'
        + ' _sidechainColorOf(){ return null; }'
        + ' _colorPositionFor(i){ return i; }'
        + ' getColorOverride(){ return null; }'
        + '}')(() => ({ resolvedMode: null, resolvedLiteralColor: null }),
            ['#ff0000', '#00ff00', '#0000ff'], ['#ff0000', '#00ff00', '#0000ff'],
            { r: 160, g: 160, b: 160 }, () => ({ r: 0, g: 0, b: 0 }),
            () => ({ r: 0, g: 0, b: 0 }));
    const v = new C3();
    v.coords = new Array(4).fill(0);
    v.chainKeyAt = (i) => 'A';
    v.objectsData = { A: {}, B: {} };
    v.currentObjectName = 'A';
    v.overlayState = { enabled: false, frameIdMap: null };
    v.multiState = { enabled: true, sourceIdMap: [0, 0, 1, 1],
        sourceNames: ['A', 'B'], sourceOffsets: [0, 2] };
    v.positionTypes = ['P', 'P', 'P', 'P'];
    v.chains = ['A', 'A', 'A', 'A'];
    v.plddts = [50, 50, 50, 50];
    const a = v.getAtomColor(0, 'object');
    const b = v.getAtomColor(3, 'object');
    if (a.r === b.r && a.g === b.g && a.b === b.b) {
        throw new Error('both objects came out the same colour');
    }
    eq(JSON.stringify(v.getAtomColor(1, 'object')), JSON.stringify(a),
        'one object is one colour');
    // a ligand is grey in every other mode; here it says which object it is on
    v.positionTypes = ['L', 'P', 'P', 'L'];
    if (JSON.stringify(v.getAtomColor(0, 'object')) === JSON.stringify(v.getAtomColor(3, 'object'))) {
        throw new Error('ligands were greyed and stopped saying which object');
    }
});

};

if (require.main === module) {
    module.exports();
    const { pass, fail } = require('../lib/lifted.js').getCounts();
    console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
    process.exit(fail ? 1 : 0);
}
