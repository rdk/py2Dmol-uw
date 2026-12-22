// Interaction suite: gesture_and_panel
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, t, eq } = require('../lib/lifted.js');
const { cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer } = require('../lib/interaction_helpers.js');

module.exports = function run() {

// a cost is only evidence once there are three samples behind it - a drag's
// first full-quality frame is its most expensive, so one sample is a warm-up
t('inertia follows the same budget',()=>{
 const v=mk(); cost(v,10); eq(v._inertiaAllowed(),true,'cheap');
 cost(v,60); eq(v._inertiaAllowed(),false,'expensive');
 cost(v,undefined); eq(v._inertiaAllowed(),true,'unknown cost');
 cost(v,10); v.segmentIndices=new Array(5000);
 eq(v._inertiaAllowed(),false,'segment floor');
});
t('one expensive sample is not enough to veto an animation',()=>{
 // the warm-up frame. Vetoing on it jumped orients that would have flown fine.
 const v=mk(); v._lastInkedMs=9999; v._inkedMs=[9999];
 eq(v._inertiaAllowed(),true,'single sample');
 v._inkedMs=[9999,9999];
 eq(v._inertiaAllowed(),true,'two samples');
 v._inkedMs=[9999,9999,9999];
 eq(v._inertiaAllowed(),false,'three samples');
});
t('the settle reschedules instead of giving up mid-gesture',()=>{
 const v=mk(); const timers=[];
 global.setTimeout=(fn)=>{timers.push(fn);return timers.length;};
 global.clearTimeout=()=>{};
 v._inkSkipped=true; v.isDragging=true;
 v._scheduleSettle();
 timers.shift()();                       // fires while the drag is still running
 if(!timers.length) throw new Error('settle was dropped mid-gesture - the outline'
   +' would never come back');
 v.isDragging=false;
 timers.shift()();                       // gesture over
 eq(v.rendered,1,'renders once the gesture ends');
 eq(v._inkSkipped,false,'clears the skipped flag');
});
t('orient jumps rather than flies when a frame is unaffordable',()=>{
 // the shipped decision, and the shipped wind-back, exercised together
 const v=mk();
 const anim={duration:1000,startTime:0,active:true};
 const start=(now)=>{                       // mirrors src/app/
  anim.startTime=now;
  if(v.smoothAnimationOk && !v.smoothAnimationOk())
   anim.startTime=now-(anim.duration||0);
  return anim.startTime;
 };
 // cheap structure: the clock is NOT wound back, so it really animates
 cost(v,10); v.segmentIndices=new Array(500);
 let now=10000; start(now);
 eq(now-anim.startTime,0,'cheap: elapsed at first frame');
 // expensive: elapsed already >= duration, so frame one takes the completion
 // path and every end-of-orient step runs exactly once
 cost(v,80); now=20000; start(now);
 if(now-anim.startTime < anim.duration)
  throw new Error('expensive orient still animates: elapsed '+(now-anim.startTime)
   +' < duration '+anim.duration);
 // and the segment floor triggers it too, with no cost ever reported
 cost(v,undefined); v.segmentIndices=new Array(5000);
 now=30000; start(now);
 if(now-anim.startTime < anim.duration)
  throw new Error('large-segment orient still animates');
});

// ---- SIDE CHAINS ------------------------------------------------------------
// A switched-on residue's atoms become ordinary 'L' positions APPENDED to the
// end. Appended, because every position index already in use - selections,
// colour and sse overrides, PAE rows, the sequence strip - has to keep meaning
// what it meant.

t('nothing is materialised until a residue asks', () => {
    const d = scFixture();
    const out = scViewer(null)._materialiseSidechains(d);
    if (out !== d) throw new Error('data was rebuilt for an empty selection');
});

t('a switched-on residue appends its atoms as ligand positions', () => {
    const d = scFixture();
    const v = scViewer([2]);
    const out = v._materialiseSidechains(d);
    if (out.coords.length !== 8) {
        throw new Error('expected 2 atoms appended, got ' + (out.coords.length - 6));
    }
    // existing indices untouched - the whole reason they are appended
    for (let i = 0; i < 6; i++) {
        if (out.coords[i] !== d.coords[i] || out.position_types[i] !== 'P') {
            throw new Error('position ' + i + ' was disturbed');
        }
    }
    for (let i = 6; i < 8; i++) {
        if (out.position_types[i] !== 'L') throw new Error('atom ' + i + ' is not a ligand position');
        if (out.chains[i] !== 'A') throw new Error('atom ' + i + ' lost its chain');
    }
    // bonds are given EXPLICITLY, so the ligand distance guess never runs
    if (!out.bonds || out.bonds.length !== 2) {
        throw new Error('expected 2 explicit bonds, got ' + (out.bonds || []).length);
    }
    if (!v.sidechainMap || v.sidechainMap.size !== 2) {
        throw new Error('no sidechainMap for the cartoon to re-place them with');
    }
});

// A SELECTION OUTLIVES THE COORDINATE ARRAY IT WAS MADE AGAINST. A click in the
// 3D view can land on a side-chain atom, which selects an APPENDED index; hide
// the side chains and that index points past the end of the array. Everything
// that reads the selection then asks about a position that no longer exists -
// the panel tallied it as not-visible, so the main chain read as HALF HIDDEN
// the moment side chains went off, with nothing about the main chain changed.
t('hiding side chains drops their atoms from the selection, not just visibility', () => {
    const d = scFixture();
    const v = scViewer([2]);
    const shown = v._materialiseSidechains(d);
    if (shown.coords.length !== 8) throw new Error('fixture did not materialise');
    // as if the user had clicked residue 2 and one of its atoms
    v.residueSelection = new Set([2, 7]);
    v.visiblePositions = new Set([0, 1, 2, 3, 4, 5, 6, 7]);
    v.visibilityModel = { positions: new Set([2, 7]) };
    // ...and now they switch side chains off
    v.objectsData.obj.sidechains = null;
    v._materialiseSidechains(d);
    if (v.residueSelection.has(7)) {
        throw new Error('the selection kept index 7, which no longer exists -'
            + ' every tally over the selection now asks about a dead position');
    }
    if (!v.residueSelection.has(2)) throw new Error('the real residue was pruned too');
    if (v.visiblePositions.has(7) || v.visibilityModel.positions.has(7)) {
        throw new Error('a visibility set kept the dead index');
    }
});

t('a residue that was never captured is simply not drawn', () => {
    const d = scFixture();
    // residue 4 has no atoms in the table; residue 2 does but is not asked for
    const out = scViewer([4])._materialiseSidechains(d);
    if (out !== d) throw new Error('rebuilt for a residue with no side-chain data');
    // and the guard is the SELECTION, not a broken frame - prove residue 2 works
    if (scViewer([2])._materialiseSidechains(d).coords.length !== 8) {
        throw new Error('the fixture cannot materialise at all, so the negative'
            + ' case above proves nothing');
    }
});


t('clicking a side chain selects its residue, not loose atoms', () => {
    const d = scFixture();
    const v = scViewer([2]);
    const out = v._materialiseSidechains(d);
    v.positionTypes = out.position_types;
    v.segmentIndices = out.bonds.map(([a, b]) => ({ type: 'L', idx1: a, idx2: b }));
    // every appended atom must resolve to residue 2
    for (let i = d.coords.length; i < out.coords.length; i++) {
        const pick = v.pickGroupAt(i);
        if (pick.length !== 1 || pick[0] !== 2) {
            throw new Error('atom ' + i + ' picked ' + JSON.stringify(pick)
                + ' instead of its residue - the sequence strip has no row for'
                + ' a ligand position, so the click would appear to do nothing');
        }
    }
    // and an ordinary residue is still itself
    if (JSON.stringify(v.pickGroupAt(3)) !== '[3]') {
        throw new Error('a plain residue stopped picking as itself');
    }
});

t('a selected residue is outlined together with its side chain', () => {
    const d = scFixture();
    const v = scViewer([2]);
    const out = v._materialiseSidechains(d);
    v.residueSelection = new Set([2]);
    const ink = v.selectionInk();
    for (let i = d.coords.length; i < out.coords.length; i++) {
        if (!ink.has(i)) throw new Error('atom ' + i + ' is not inked with its residue');
    }
    // residueSelection itself must stay residues only: the sequence strip maps
    // its entries to rows, and the side-chain toggle asks whether its own set
    // already contains them
    if (v.residueSelection.size !== 1 || !v.residueSelection.has(2)) {
        throw new Error('loose atoms leaked into residueSelection');
    }
    // an unselected residue's side chain is not inked
    v.residueSelection = new Set([3]);
    const ink2 = v.selectionInk();
    for (let i = d.coords.length; i < out.coords.length; i++) {
        if (ink2.has(i)) throw new Error('atom ' + i + ' inked for the wrong residue');
    }
});


t('show / hide / show does not corrupt the bonds', () => {
    // setCoords PERSISTS the bond list onto the object and _loadFrameData
    // reads it back, so a materialise that appends to whatever it is handed
    // appends to the PREVIOUS run's list. This walks the real cycle.
    const d = scFixture();
    const v = scViewer([2]);
    // stand in for setCoords' write-back: whatever comes out is what goes in
    const cycle = (show) => {
        v.objectsData.obj.sidechains = show ? new Set(show) : null;
        const out = v._materialiseSidechains(d);
        d.bonds = out.bonds;          // this is what setCoords persists
        return out;
    };
    const first = cycle([2]);
    const nOn = first.coords.length - 6;
    const nBonds = first.bonds.length;
    cycle(null);                       // hide
    const again = cycle([2]);          // show
    if (again.coords.length - 6 !== nOn) {
        throw new Error('second show appended ' + (again.coords.length - 6)
            + ' atoms, first appended ' + nOn);
    }
    if (again.bonds.length !== nBonds) {
        throw new Error('bonds grew across a show/hide/show cycle: '
            + nBonds + ' -> ' + again.bonds.length
            + ' - the extra ones point at atoms that have since been reused');
    }
    // every bond must reach a position that exists
    for (const [a, b] of again.bonds) {
        if (a >= again.coords.length || b >= again.coords.length) {
            throw new Error('bond ' + a + '-' + b + ' points past the end');
        }
    }
    // and hiding must leave nothing dangling behind either
    const off = cycle(null);
    for (const [a, b] of (off.bonds || [])) {
        if (a >= off.coords.length || b >= off.coords.length) {
            throw new Error('hiding left bond ' + a + '-' + b + ' behind');
        }
    }
});

t('a changed selection does not keep the old residue\'s atoms', () => {
    const d = scFixture();
    const v = scViewer([2]);
    const a = v._materialiseSidechains(d);
    d.bonds = a.bonds;
    // residue 3 has no atoms in the table, so switching to it must leave none
    v.objectsData.obj.sidechains = new Set([3]);
    const b = v._materialiseSidechains(d);
    if (b.coords.length !== 6) {
        throw new Error('switching to a residue with no atoms left '
            + (b.coords.length - 6) + ' behind');
    }
    if ((b.bonds || []).some(([x, y]) => x >= 6 || y >= 6)) {
        throw new Error('bonds to the old selection survived');
    }
});


// ---- ORIENT -----------------------------------------------------------------
// The centre/extent maths from orient, lifted as source text so this scores the
// shipped arithmetic rather than a paraphrase of it. It lived in src/app/main.js
// until it became parts/orient.js - a notebook and an embed want to face a
// structure at the reader too, and it was only in the app because it read the
// app's dropdown for a name.
const orientSrc = L.orient;
const orientBody = (() => {
    // MARKERS, NOT NEIGHBOURING PROSE. This sliced from one comment to
    // another, and the second one belonged to the stdDev block - which was
    // deleted when the perspective stopped being orient's to animate, taking
    // the end of this slice with it. The markers say out loud that the region
    // is lifted, so the next edit inside orient.js can see it.
    const a = orientSrc.indexOf('// >>> ORIENT EXTENT BEGIN');
    const b = orientSrc.indexOf('// <<< ORIENT EXTENT END');
    if (a < 0 || b < 0) {
        throw new Error('orient extent markers not found in parts/orient.js -'
            + ' see >>> ORIENT EXTENT BEGIN');
    }
    return orientSrc.slice(a, b);
})();
function orientExtent(coordsForBestView) {
    const sum = [0, 0, 0];
    for (const c of coordsForBestView) { sum[0]+=c[0]; sum[1]+=c[1]; sum[2]+=c[2]; }
    const visibleCenter = sum.map((x) => x / coordsForBestView.length);
    let visibleExtent = null, frameExtent = 0;
    // eslint-disable-next-line no-new-func
    const f = new Function('coordsForBestView', 'visibleCenter',
        'let visibleExtent=null, frameExtent=0;' + orientBody
        + 'return {visibleExtent, frameExtent};');
    return { visibleCenter, ...f(coordsForBestView, visibleCenter) };
}

t('orienting on ONE residue produces a usable centre and extent', () => {
    const { visibleCenter, visibleExtent } = orientExtent([[10, 20, 30]]);
    // this is the bug: the extent of a single point is 0, which is falsy, and
    // the branch that sets the target centre was guarded on truthiness
    if (!(visibleExtent > 0)) {
        throw new Error('a single residue still has zero extent, so orient will'
            + ' skip its target-centre branch and do nothing');
    }
    if (visibleCenter[0] !== 10 || visibleCenter[1] !== 20 || visibleCenter[2] !== 30) {
        throw new Error('centre is not the residue itself');
    }
});

t('two adjacent residues do not orient to an illegible zoom', () => {
    // 3.8 A apart: a real CA-CA step, 1.9 A of extent on its own
    const { visibleExtent } = orientExtent([[0, 0, 0], [3.8, 0, 0]]);
    if (visibleExtent < 4) {
        throw new Error('extent ' + visibleExtent.toFixed(2)
            + ' A would ask for a magnification nothing is legible at');
    }
});

t('a whole structure is not affected by the floor', () => {
    // a 60 A blob: its own extent must survive untouched
    const coords = [];
    for (let i = 0; i < 200; i++) {
        const th = i * 2.4;
        coords.push([30 * Math.cos(th), 30 * Math.sin(th), (i - 100) * 0.3]);
    }
    const { visibleCenter, visibleExtent } = orientExtent(coords);
    // the true answer, computed here rather than assumed
    let want = 0;
    for (const c of coords) {
        want = Math.max(want, Math.hypot(c[0] - visibleCenter[0],
            c[1] - visibleCenter[1], c[2] - visibleCenter[2]));
    }
    if (want < 10) throw new Error('fixture is too small to test the floor');
    if (Math.abs(visibleExtent - want) > 1e-9) {
        throw new Error('the floor changed a real extent: got '
            + visibleExtent.toFixed(2) + ', expected ' + want.toFixed(2));
    }
});

t('orient keeps the current rotation when there is nothing to orient', () => {
    // one point has no plane to face, so the rotation must not be invented
    const R = [[0, 1, 0], [0, 0, 1], [1, 0, 0]];
    const out = bestViewTargetRotation_relaxed_AUTO([[1, 2, 3]], R);
    if (out !== R) throw new Error('a single position changed the rotation');
    const same = bestViewTargetRotation_relaxed_AUTO([[1, 2, 3], [1, 2, 3]], R);
    if (same !== R) throw new Error('two identical positions changed the rotation');
});


t('every per-position array grows with the coordinates', () => {
    // setCoords feeds each of these through _setDataField, which SILENTLY
    // replaces an array whose length does not match the coordinate count with
    // a default. Missing plddts that way filled every position with 50 - the
    // low-confidence band - and an AlphaFold model turned entirely red the
    // moment a side chain was shown. No warning, no error, just the wrong
    // colour, so the only defence is checking the lengths agree.
    const d = scFixture();
    d.plddts = [95, 92, 88, 91, 70, 65];
    const out = scViewer([2])._materialiseSidechains(d);
    const n = out.coords.length;
    if (n <= d.coords.length) throw new Error('nothing was appended');
    // the five _setDataField reads, by the names the frame data uses
    for (const f of ['plddts', 'chains', 'position_types',
        'position_names', 'residue_numbers']) {
        if (!out[f]) throw new Error(f + ' went missing');
        if (out[f].length !== n) {
            throw new Error(f + ' is ' + out[f].length + ' long for ' + n
                + ' positions - setCoords will silently replace it with defaults');
        }
    }
    // pLDDT is per residue, so an atom carries its residue's own confidence;
    // anything else recolours the side chain against its own backbone
    for (let i = d.coords.length; i < n; i++) {
        if (out.plddts[i] !== d.plddts[2]) {
            throw new Error('atom ' + i + ' has pLDDT ' + out.plddts[i]
                + ', its residue has ' + d.plddts[2]);
        }
    }
    // and the residues' own values are untouched
    for (let i = 0; i < d.coords.length; i++) {
        if (out.plddts[i] !== d.plddts[i]) throw new Error('residue ' + i + ' lost its pLDDT');
    }
});

t('a structure with no pLDDT is not given one', () => {
    const d = scFixture();          // no plddts at all
    const out = scViewer([2])._materialiseSidechains(d);
    if (out.plddts) throw new Error('invented pLDDT data for a structure with none');
});


// ---- SELECTION PANEL --------------------------------------------------------
// The panel IS the state: it appears with a selection and goes away without
// one. Lifted from src/app/ and run against a stub DOM, because "a panel that
// never appears" and "a panel that never hides" both look like nothing at all
// until someone uses the app.
// THE VERBS REACH THE VIEWER THROUGH A HOST, not through the app's own handle.
// parts/selectpanel.js was src/app/'s and closed over `viewerApi`; shared, it
// asks `selectionHost.renderer()` instead, so a lifted blob needs one. The
// tests still inject a `viewerApi`-shaped object, and this is the adapter.

// A SHOW/HIDE PAIR, as much of one as the panel touches: two buttons, and the
// one that matches what is drawn carries the class. Read back the way a switch
// was - checked when the first is filled, Mixed when neither is - because that
// is exactly what the pair means, and every test that scored the switch is
// scoring the same three states.
// 🔴 AND IT TAKES A COUNT, because the side-chain row is THREE buttons now -
// Show, Hide and Plate, each naming what it gives you. `checked` and
// `indeterminate` still mean what they meant, so every test that scored this as
// a switch still scores the same states; `mode` is the index of the lit button,
// which is what a row with more than two of them has to be read by.

t('Align is offered only when there is a second object to align', () => {
    const one = panelRun([1, 2, 3], new Set(), false, null, null, new Set(), null,
        null, null, null, 'cartoon', 'auto', { objects: 1 });
    eq(one.alignRow.hidden, true, 'one structure has nothing to align to');
    const two = panelRun([1, 2, 3], new Set(), false, null, null, new Set(), null,
        null, null, null, 'cartoon', 'auto', { objects: 2 });
    eq(two.alignRow.hidden, false, 'a second object makes it possible');
    eq(two.alignSelect.opt('all').hidden, false, 'and both directions are offered');
    eq(two.alignSelect.opt('none').hidden, true,
        'undo is offered before anything has been aligned');
});

t('Undo appears once something is off its file coordinates', () => {
    const n = panelRun([1, 2, 3], new Set(), false, null, null, new Set(), null,
        null, null, null, 'cartoon', 'auto', { objects: 2, aligned: true });
    eq(n.alignSelect.opt('none').hidden, false, 'undo is offered');
    // ...and it survives being the ONLY thing on the row: an alignment can
    // outlive the second object being deleted, and the way back must not go
    // with it
    const gone = panelRun([1, 2, 3], new Set(), false, null, null, new Set(), null,
        null, null, null, 'cartoon', 'auto', { objects: 1, aligned: true });
    eq(gone.alignRow.hidden, false, 'the row stays while something is still moved');
    eq(gone.alignSelect.opt('none').hidden, false, 'and undo with it');
    eq(gone.alignSelect.opt('all').hidden, true, 'but there is nothing left to align');
});

t('the aligner is a separate script, and the row goes with it', () => {
    // viewer.py inlines its resources and does not carry align/align.js, so a
    // notebook page has no window.Align. The row is simply not offered there -
    // which is a menu that does nothing, avoided.
    const n = panelRun([1, 2, 3], new Set(), false, null, null, new Set(), null,
        null, null, null, 'cartoon', 'auto', { objects: 2, loaded: false });
    eq(n.alignRow.hidden, true, 'Align was offered on a page with no aligner');
});

t('a line separates what the selection IS from what to do with it', () => {
    // The rows above set properties of the picked residues - how they are
    // drawn, what colour, which structure. Find and Contact do something
    // instead: one changes the selection, the other adds an annotation. In one
    // undivided stack of labelled rows, Find read as another property with a
    // button beside it.
    // READ OFF THE TABLE, not off index.html. This panel is built by
    // parts/panel.js for every shell now, exactly as the Style panel is, so a
    // scan of the page finds a mount point and nothing else.
    const ids = L.selectionRowIds();
    const div = ids.indexOf('selActionDivider');
    if (div < 0) throw new Error('the selection panel has no divider');
    const mc = ids.indexOf('mainchainRow');
    const find = ids.indexOf('nearbyRow');
    if (!(mc < div && div < find)) {
        throw new Error('the divider is not between the property rows and Find:'
            + ' ' + ids.join(', '));
    }
    // ...and the skin travels with the rows, so it is read from there too
    const css = L.selectionCSS();
    if (!/\.selection-panel-divider\s*\{[^}]*background/.test(css)) {
        throw new Error('the divider has no line to draw');
    }
    if (!/\.selection-panel-divider\[hidden\]\s*\{\s*display:\s*none/.test(css)) {
        throw new Error('the divider cannot be hidden, and [hidden] is a UA rule'
            + ' that any display value outranks');
    }
    // ...AND IT GOES WHEN THERE IS NOTHING ABOVE IT. Both property rows can be
    // taken away at once - a ligand has no main chain row, and a selection
    // with no elements to colour loses the other - and a rule under nothing is
    // a line across the top of the panel.
    const shown = panelRun([4, 5], new Set([4, 5]), false, null, new Set([4, 5]));
    if (shown.selActionDivider.hidden) {
        throw new Error('the divider is hidden with rows above it');
    }
    const empty = panelRun(null);
    if (!empty.selActionDivider.hidden) {
        throw new Error('the divider is drawn with no selection at all');
    }
});

t('a selection full of side-chain atoms still reads as its residues', () => {
    // SHOWING SIDE CHAINS CHANGES WHAT SELECTING A CHAIN SELECTS. The atoms are
    // appended to the coordinate array as positions of their own and carry
    // their residue's chain, so the next click on that chain picks up both: on
    // 1YNE, 31 residues and 347 atoms. Every question this panel asks is about
    // a RESIDUE, and an atom answers for itself - it has no side chain of its
    // own - so the row came back Mixed immediately after the control that
    // created the atoms was used. Reported exactly that way: select chain,
    // turn on atoms, deselect, select again, Show is banded.
    const residues = [1, 2, 3];
    const atoms = [10, 11, 12, 13];
    const scMap = new Map(atoms.map((a, k) => [a, { owner: residues[k % 3] }]));
    const sel = residues.concat(atoms);
    const n = panelRun(sel, new Set(residues), false, null, new Set(residues),
        new Set(), null, null, null, scMap);
    if (n.sidechainPair.indeterminate) {
        throw new Error('the side-chain switch is Mixed over a selection whose'
            + ' residues all have their atoms shown - the atoms are answering'
            + ' for themselves');
    }
    if (n.sidechainPair.checked !== true) {
        throw new Error('the side chains are shown and the switch says otherwise');
    }
    // and the same for the backbone row, which reads a set atoms are never in
    if (n.mainchainPair.indeterminate) {
        throw new Error('the backbone switch is Mixed because of the atoms');
    }
    // ...while a genuine mixture is still Mixed: one residue on, two off
    const half = panelRun(sel, new Set(residues), false, null, new Set([1]),
        new Set(), null, null, null, scMap);
    if (!half.sidechainPair.indeterminate) {
        throw new Error('a real mixture no longer reads as one');
    }
});

t('the selection panel appears with a selection and hides without one', () => {
    const empty = panelRun(null);
    if (empty.selectionPanel.hidden !== true) {
        throw new Error('panel is showing with nothing selected - every control'
            + ' in it is a no-op there');
    }
    const picked = panelRun([4, 5, 6]);
    if (picked.selectionPanel.hidden !== false) {
        throw new Error('panel stayed hidden with 3 residues selected');
    }
});

t('the panel head says Selection and nothing about the selection', () => {
    // 🔴 THE COUNT WENT THE WAY OF THE RANGES. This asked for "1 residue" /
    // "3 residues" in the head, on the reasoning that the count changes what
    // pressing a button does, so it earns its place - where "A 11-13; B 5" did
    // not. The same argument finishes the job: the sequence strip below shows
    // WHAT is selected, in the place made for showing it, and a number over the
    // top of that is a second answer to a question nobody asked twice.
    //
    // The element stays - the head's flex layout uses it as the stretching
    // middle between the title and the three actions - and it stays EMPTY.
    for (const sel of [[4], [4, 5], [4, 5, 6], null]) {
        const got = panelRun(sel).selectionPanelCount.textContent;
        if (got !== '') {
            throw new Error(`the head says "${got}" for `
                + (sel ? sel.length + ' selected' : 'nothing selected'));
        }
    }
    if (panelRun([4, 5, 6]).selectionPanelCount.title) {
        throw new Error('it moved into the tooltip instead');
    }
    // ...and the ranges did not come back either
    const app = L.app;
    if (app.includes('describeSelectionRanges')) {
        throw new Error('describeSelectionRanges is back');
    }
});

t('the panel keeps two matching part rows, with SSE and Copy below them', () => {
    const items = L.selectionItems();
    const need = ['sidechainPlateButton', 'sidechainPair', 'elementsShowToggle',
        'mainchainPair', 'contactAddButton', 'contactDeleteButton',
        'scColorButton', 'selColorButton', 'selSsSelect'];
    for (const id of need) {
        if (!items[id]) throw new Error('missing control: ' + id);
    }
    // TWO BUTTONS PER PART, and the state on their faces. This test has now
    // said all three things in turn: a +/- pair (which showed nothing about
    // the current state), one switch (which said what it would do and left you
    // to work out what it had done), and now a pair where the button matching
    // what is DRAWN is filled. The third is the first two's answer: the action
    // is explicit AND the state is visible, including the mixed one, which a
    // switch could only show as a grey smear.
    for (const id of ['sidechainShowButton', 'sidechainHideButton',
        'mainchainShowButton', 'mainchainHideButton']) {
        if (!items[id]) {
            throw new Error(id + ' is missing - the parts are back to one switch');
        }
    }
    // ...and CONTACTS SAY ADD, because a contact does not exist until you make
    // one - and there is no Remove beside it, because the moment there is a
    // contact the Add goes and the bin at the end of the row takes over.
    if (items.contactAddButton.label !== 'Add') {
        throw new Error('the contact button does not read Add');
    }
    const rowIds = L.selectionRowIds();
    for (const gone of ['basesShowButton', 'basesHideButton',
        // ...and the two controls the mode select replaced, plus the row the
        // plate had to itself: three ways to say the same thing was the bug
        'basesShowToggle', 'basesRow', 'backboneShowToggle',
        'elementsShowButton', 'elementsHideButton', 'contactRemoveButton',
        'elementsRow']) {
        if (items[gone] || rowIds.includes(gone)) {
            throw new Error(gone + ' is still there');
        }
    }
    // Elements rides on the SIDE CHAIN row rather than a row of its own: it is
    // a property of the atoms that row draws.
    const scRow = L.selectionRows().find((r) => r.id === 'sidechainRow');
    if (!scRow || !scRow.items.some((i) => i.id === 'elementsShowToggle')) {
        throw new Error('Elements is not on the side-chain row');
    }
    // Each control must SAY what it is - the visible text is its accessible
    // name - and carry a title, since "Show" alone does not say show what.
    for (const id of ['elementsShowToggle', 'sidechainPlateButton']) {
        if (!items[id].label) {
            throw new Error(id + ' has no visible label, so it has no name');
        }
        if (!items[id].title) {
            throw new Error(id + ' has no title - a word alone does not say of what');
        }
    }
    // ...and each button of a pair the same way, plus a group name on the pair
    // itself: two buttons reading "Show" and "Hide" three times over need
    // something to say WHICH part they belong to.
    for (const id of ['sidechainShowButton', 'sidechainHideButton',
        'mainchainShowButton', 'mainchainHideButton', 'contactAddButton']) {
        if (!items[id].label) throw new Error(id + ' has no visible label');
        if (!items[id].title) {
            throw new Error(id + ' has no title - "Show" does not say show what');
        }
    }
    for (const id of ['sidechainPair', 'mainchainPair']) {
        if (!items[id].aria) {
            throw new Error(id + ' is not named as a group, so its two buttons'
                + ' read as a bare Show and Hide');
        }
    }
    // The colour buttons carry no text - the swatch is the label - so they
    // still need an explicit accessible name.
    for (const id of ['scColorButton', 'selColorButton', 'contactColorButton']) {
        if (!items[id].aria) throw new Error(id + ' has no accessible name');
    }
    // ...and that the BUILDER turns `kind: 'pair'` into role="group" and a
    // `color` into its three ids is measured on the real page, by
    // tests/selection_panel.py. Reading the table alone would pass against a
    // builder that dropped either.
    // SSE IS THE MAIN CHAIN'S, at the end of that row - not a row of its own
    // and not on the side-chain row, where it would be claiming a side chain
    // has a secondary structure.
    const mcRow = L.selectionRows().find((r) => r.id === 'mainchainRow');
    if (!mcRow || mcRow.items[mcRow.items.length - 1].id !== 'selSsSelect') {
        throw new Error('SSE is not the last control on the main-chain row');
    }
    if (scRow.items.some((i) => i.id === 'selSsSelect')) {
        throw new Error('SSE is inside the side-chain row');
    }
    // COPY AND DELETE LIVE IN THE HEAD, above everything else in the panel.
    // Copy used to be a full-width button at the bottom, under the pointer
    // after every other control, and was pressed by accident - which makes a
    // new object each time. They are the panel's ACTIONS, a separate list from
    // its rows, which is what puts them there by construction.
    const actions = L.selectionActionIds();
    if (actions[0] !== 'copySelectionButton'
        || !actions.includes('deleteSelectionButton')) {
        throw new Error('Copy and Delete are not the panel head\'s actions:'
            + ' ' + actions.join(', '));
    }
    for (const id of actions) {
        if (items[id]) throw new Error(id + ' is on a row as well as in the head');
    }
});

t('the SSE state is read off the structure, forced and assigned apart', () => {
    // The panel shows one letter either way, so these two are what tell the
    // states apart - and only one of them is a promise about what is drawn now.
    const v = new Cls();
    v.currentObjectName = 'obj';
    v.objectsData = { obj: {} };
    v.positionTypes = ['P', 'P', 'P', 'D'];
    v.coords = [0, 0, 0, 0];
    if (v.forcedSseFor([0, 1, 2]) !== 'none') {
        throw new Error('a structure nobody has touched reads as forced');
    }
    v.objectsData.obj.sse = { 0: 'H', 1: 'H' };
    if (v.forcedSseFor([0, 1]) !== 'H') throw new Error('two forced helices did not agree');
    if (v.forcedSseFor([0, 2]) !== '') {
        throw new Error('one forced and one not read as a single state - the menu'
            + ' would then show a letter that half the selection has not got');
    }
    v.objectsData.obj.sse = { 0: 'H', 1: 'E' };
    if (v.forcedSseFor([0, 1]) !== '') throw new Error('helix and sheet agreed');
    // A NUCLEOTIDE IS NOT PART OF THE ANSWER: it can never be forced, so
    // counting it would read every protein-plus-duplex selection as mixed.
    v.objectsData.obj.sse = { 0: 'H', 1: 'H' };
    if (v.forcedSseFor([0, 1, 3]) !== 'H') {
        throw new Error('a nucleotide in the selection made it read as mixed');
    }
    // ...and the assignment. With no cache AND no cartoon module to ask, there
    // is nothing to report - but in the app there always is a module, and the
    // caches are render-time things that _invalidateSegmentCache drops, so the
    // panel used to lose the answer whenever a contact or a side chain was
    // touched. See the fallback in assignedSseFor.
    {
        const realC = global.window.py2dmolCartoon;
        let asked = 0;
        global.window.py2dmolCartoon = {
            secondaryFor: () => { asked++; return ['H', 'H', 'E', 'C']; },
        };
        const got = v.assignedSseFor([0, 1]);
        global.window.py2dmolCartoon = realC;
        if (!asked) {
            throw new Error('the panel gives up when the caches are empty rather'
                + ' than asking for the assignment - which is most of the time,'
                + ' because a render fills those caches and any edit drops them');
        }
        if (got !== 'H') throw new Error('the computed assignment was not read');
    }
    // ...and with neither a cache nor a module there is nothing to say
    {
        const realC = global.window.py2dmolCartoon;
        global.window.py2dmolCartoon = null;
        const got = v.assignedSseFor([0, 1]);
        global.window.py2dmolCartoon = realC;
        if (got !== '') throw new Error('an assignment appeared out of nowhere');
    }
    v._cartoonSec = ['H', 'H', 'E', 'C'];
    if (v.assignedSseFor([0, 1]) !== 'H') throw new Error('the cached assignment was not read');
    if (v.assignedSseFor([0, 2]) !== '') throw new Error('helix and sheet agreed');
    // A CACHE FROM ANOTHER STRUCTURE IS NOT READ AS THIS ONE - it is shorter
    // than the coordinates, so it describes something else. The module is
    // asked instead, which is the whole point of having somewhere to ask.
    v._cartoonSec = ['H', 'H'];
    {
        const realC = global.window.py2dmolCartoon;
        global.window.py2dmolCartoon = { secondaryFor: () => ['E', 'E', 'E', 'C'] };
        const got = v.assignedSseFor([0, 1]);
        global.window.py2dmolCartoon = realC;
        if (got === 'H') throw new Error('a cache from another structure was read'
            + ' as this one');
        if (got !== 'E') throw new Error('the stale cache was rejected and nothing'
            + ' was asked in its place: ' + JSON.stringify(got));
    }
});

t('the SSE menu shows the state it is in, not the word SSE', () => {
    // IT READ "SSE" WHATEVER WAS SELECTED. The menu reset itself after every
    // pick, so a panel whose whole job is to say what the selection currently
    // is had one control that never did. Four states and Mixed, the same way
    // the side-chain menu reads back.
    const PROT = ['P', 'P', 'P', 'P'];
    const auto = panelRun([0, 1], new Set(), false, PROT, null, new Set(), null,
        { forced: 'none', assigned: 'H' });
    if (auto.selSsSelect.value !== 'dssp') {
        throw new Error('an unforced selection reads "' + auto.selSsSelect.value
            + '" - nothing is forced there, so DSSP is the state it is in');
    }
    // THE STRUCTURE, AND ONLY THAT. It read "DSSP" - where the answer came
    // from rather than what it was - and then "Helix (DSSP)", which says both
    // and does not fit the 84px the row can spare. A structure is a structure
    // whoever decided it; nothing on the face distinguishes forced from
    // assigned, because that distinction was three designs' worth of
    // complication for something the drawing does not care about either.
    if (auto.selSsSelect.opts.dssp.textContent !== 'Helix') {
        throw new Error('the DSSP option does not carry the assignment: '
            + auto.selSsSelect.opts.dssp.textContent);
    }
    const forced = panelRun([0, 1], new Set(), false, PROT, null, new Set(), null,
        { forced: 'E', assigned: 'H' });
    if (forced.selSsSelect.value !== 'E') {
        throw new Error('a selection forced to sheet reads "'
            + forced.selSsSelect.value + '"');
    }
    if (forced.selSsSelect.opts.dssp.textContent !== 'DSSP') {
        throw new Error('the DSSP option advertised an assignment that is being'
            + ' overridden - what is drawn there is the forced letter');
    }
    // ...and the tooltip says the structure, not its provenance
    if (!/Sheet/.test(forced.selSsSelect.title)) {
        throw new Error('the tooltip does not say what the structure is: '
            + forced.selSsSelect.title);
    }
    // NOTHING marks forced any more - not the text, not a class. It was one
    // more thing to read on a control whose job is one word.
    if (/is-forced/.test(L.app)
        || /is-forced/.test(fs.readFileSync('src/app/style.css', 'utf8'))) {
        throw new Error('the forced/assigned distinction is back on the face');
    }
    // ...and disagreement is a state of its own, shown and not picked
    const mixed = panelRun([0, 1], new Set(), false, PROT, null, new Set(), null,
        { forced: '', assigned: '' });
    if (mixed.selSsSelect.value !== '') {
        throw new Error('a selection with two structures in it picked one');
    }
    // the TABLE backs that: Mixed is a readout, and Auto is now DSSP
    const ss = L.selectionItems().selSsSelect;
    if (!ss) throw new Error('the SSE select is gone from the panel');
    const labels = ss.options.map(([, text]) => text);
    const values = ss.options.map(([value]) => value);
    if (labels.includes('SSE')) {
        throw new Error('the placeholder option is back - it is what made the'
            + ' menu say the same thing whatever was selected');
    }
    if (values.includes('auto')) throw new Error('Auto was not renamed');
    if (!values.includes('dssp')) throw new Error('there is no DSSP option');
    const blank = ss.options.find(([value]) => value === '');
    if (!blank || blank[1] !== 'Mixed' || !blank[2] || !blank[2].disabled
        || !blank[2].hidden) {
        throw new Error('Mixed is missing, or is pickable - there is nothing to'
            + ' DO with mixed');
    }
    // ...and DSSP is the option that takes the override OFF
    const app = L.app;
    if (!/v === 'dssp' \? null : v/.test(app)) {
        throw new Error('picking DSSP no longer clears the forced structure');
    }
});

t('SSE is offered for protein and withheld from nucleic acid', () => {
    // Secondary structure is a protein backbone property: the assignment never
    // gives a nucleotide a letter, so on a DNA or RNA selection this menu
    // offered four states and none of them could do anything.
    const PROT = ['P', 'P', 'P', 'P'];
    const NUC = ['D', 'D', 'D', 'D'];
    const MIX = ['P', 'P', 'D', 'D'];
    if (panelRun([0, 1], new Set(), false, PROT).selSsSelect.hidden !== false) {
        throw new Error('SSE is hidden on a protein selection');
    }
    if (panelRun([0, 1], new Set(), false, NUC).selSsSelect.hidden !== true) {
        throw new Error('SSE is still offered on a nucleic selection, where it does nothing');
    }
    // a mixed selection keeps it: some of what is picked can take a letter
    if (panelRun([0, 2], new Set(), false, MIX).selSsSelect.hidden !== false) {
        throw new Error('SSE went away on a selection that is partly protein');
    }
    if (panelRun(null, new Set(), false, PROT).selSsSelect.hidden !== true) {
        throw new Error('SSE is offered with nothing selected');
    }
    // ...AND WITHHELD FROM THE TUBE, which draws a tube whatever the structure
    // is - four states of something invisible. Unless the SS COLOUR mode is
    // on, where the letters are exactly what is painted, in any style.
    const tube = panelRun([0, 1], new Set(), false, PROT, null, new Set(), null,
        null, null, null, 'tube');
    if (tube.selSsSelect.hidden !== true) {
        throw new Error('SSE is offered in the tube style, which draws none of it');
    }
    const tubeSs = panelRun([0, 1], new Set(), false, PROT, null, new Set(), null,
        null, null, null, 'tube', 'ss');
    if (tubeSs.selSsSelect.hidden !== false) {
        throw new Error('SSE is withheld in the tube style with SS colours on,'
            + ' where the letters are what is painted');
    }
});

t('Elements is offered only where there are atoms to colour', () => {
    // A property of ATOMS: on None there is nothing to colour, and a plate is
    // one flat shape with no elements in it. The toggle sat there in both,
    // doing nothing a user could see.
    const PROT = ['P', 'P'];
    const NUC = ['D', 'D'];
    // side chains drawn as atoms - the panel reads Full
    const full = panelRun([0, 1], new Set([0, 1]), false, PROT, new Set([0, 1]));
    // 0 Show (atoms), 1 Hide, 2 Plate - and a protein has no Plate button
    if (full.sidechainPair.mode !== 0 || full.sidechainPlateButton.hidden !== true) {
        throw new Error('the harness did not reach Full on a protein');
    }
    if (full.elementsShowToggle.label.hidden !== false) {
        throw new Error('Elements is hidden while the side chains are drawn');
    }
    // nothing drawn - the switch is off, and there is no style menu to read
    const none = panelRun([0, 1], new Set([0, 1]), false, PROT);
    if (none.sidechainPair.checked !== false) {
        throw new Error('the harness did not reach "not drawn"');
    }
    if (none.elementsShowToggle.label.hidden !== true) {
        throw new Error('Elements is offered with no side chains to colour');
    }
    // a plate has no elements in it either
    const plate = panelRun([0, 1], new Set(), false, NUC);
    if (plate.sidechainPair.mode !== 2) {
        throw new Error('the harness did not reach Plate');
    }
    if (plate.elementsShowToggle.label.hidden !== true) {
        throw new Error('Elements is offered for a base plate');
    }
    // ...and it is the LABEL that hides, or the word stays on the row with no
    // control under it
    const app = L.app;
    if (!/const wrap = elTog\.closest \? elTog\.closest\('label'\) : null;/.test(app)) {
        throw new Error('the checkbox hides on its own, leaving its text behind');
    }
});

t('every button on the side-chain row names what it gives you', () => {
    // 🔴 THE ROW IS SHOW / HIDE / PLATE, AND NOTHING IS INFERRED. It was a
    // Show/Hide switch with a Plate modifier beside it, and Show then meant
    // "whichever way it was last drawn" - which on a nucleotide is the plate.
    // A plate is emitted per base PAIR, so on a tRNA 42 bases of 76 have one
    // and on single-stranded RNA none do: the reader pressed Show and nothing
    // appeared. github.com/sokrypton/py2Dmol#28.
    //
    // Show is the real atoms, which every residue has and which always draws.
    // Plate is the schematic, offered only where one can exist.
    const NUC = ['D', 'D'];
    const PROT = ['P', 'P'];
    const prot = panelRun([0, 1], new Set([0, 1]), false, PROT, new Set([0, 1]));
    if (prot.sidechainPair.label.hidden !== false) {
        throw new Error('a protein selection has no Show/Hide control');
    }
    if (prot.sidechainPlateButton.hidden !== true) {
        throw new Error('a protein is offered a Plate button, and it has no plate');
    }
    // A NUCLEOTIDE GETS THE THIRD BUTTON, and a plate reads as Plate rather
    // than as a switch that happens to be on
    const nuc = panelRun([0, 1], new Set(), false, NUC);
    if (nuc.sidechainPair.label.hidden !== false) {
        throw new Error('a nucleic selection lost its side-chain control');
    }
    if (nuc.sidechainPlateButton.hidden !== false) {
        throw new Error('a nucleotide is not offered the Plate button');
    }
    if (nuc.sidechainPair.mode !== 2) {
        throw new Error('a nucleotide drawn as a plate does not light Plate');
    }
    // ...and nothing drawn lights Hide, which is a button of its own rather
    // than the absence of one
    const off = panelRun([0, 1], new Set(), false, NUC, null, new Set(), null,
        null, new Set([0, 1]));
    if (off.sidechainPair.mode !== 1) {
        throw new Error('a hidden nucleotide does not light Hide');
    }
    // 🔴 AND THE PLATE BUTTON STAYS ON THE ROW WHILE NOTHING IS DRAWN. The
    // switch it replaces was hidden there, on the reasoning that a way of
    // drawing an undrawn thing is a control for nothing - true of a MODIFIER
    // and false of a button that does the drawing itself. Hidden here, Plate
    // would be unreachable from Hide: the only way back to a plate would be to
    // press Show, look at atoms you did not ask for, and then press Plate.
    if (off.sidechainPlateButton.hidden !== false) {
        throw new Error('Plate is taken off the row while nothing is drawn, so'
            + ' there is no way back to a plate from Hide');
    }
    // ONE ANSWER, worked out once from the object and read by the button that
    // lights and the button that is pressed.
    const app = L.app;
    if (!/const mode = modes\.size === 1 \? \[\.\.\.modes\]\[0\] : '';/.test(app)) {
        throw new Error('the row no longer works its state out in one place');
    }
    if (!/const SIDECHAIN_MODE_BUTTONS = \['full', 'none', 'plate'\];/.test(app)) {
        throw new Error('the button order is not stated in one place, so the'
            + ' button that lights and the button that acts can disagree');
    }
    if (!/setSelectionSidechainMode\(p2, SIDECHAIN_MODE_BUTTONS\[k\] \|\| 'none'\)/.test(app)) {
        throw new Error('the row does not drive the mode from the button pressed');
    }
    // ...AND NOTHING INFERS A STYLE ANY MORE, which is the whole fault
    if (/\? 'full' : 'plate'/.test(app)) {
        throw new Error("Show still picks a style on the reader's behalf - that is"
            + ' what drew a plate for someone who asked for atoms');
    }
});


t('a nucleotide is drawn as a plate or as its atoms, on one row', () => {
    // The plate had a row of its own, called "Side chain", next to the row
    // called "Side chains" that draws the real atoms - two controls for one
    // question, and no way to say "one or the other". Show answers whether;
    // Plate answers which, beside it, on the same row.
    if (L.selectionRowIds().includes('basesRow')) {
        throw new Error('the plate row is back');
    }
    if (!L.selectionItems().sidechainPlateButton) throw new Error('no Plate button');
    const app = L.app;
    // ...and it is one of the row's buttons, driven by the same index the
    // other two are - not a modifier with a handler of its own
    if (L.selectionItems().sidechainPlateButton.label !== 'Plate') {
        throw new Error('the Plate button is not labelled Plate');
    }
    const scRow2 = L.selectionRows().find((r) => r.id === 'sidechainRow');
    const pair2 = (scRow2.items || []).find((i) => i.id === 'sidechainPair');
    if (!pair2 || !(pair2.buttons || []).some((b) => b.id === 'sidechainPlateButton')) {
        throw new Error('Plate is not one of the side-chain row\'s own buttons -'
            + ' a modifier beside the control is what made Show mean two things');
    }
    // ...and it means what it says: plate on for the nucleotides, atoms off,
    // and the other way round for full.
    //
    // 🔴 AND `plate` REACHES THE NUCLEOTIDES ONLY. This asked for
    // `setSelectionSidechains(positions, mode === 'full')` - the whole
    // selection, one answer - which is right while a selection is all one kind
    // and silently destructive the moment it is not: a protein residue has one
    // way of being drawn, so `plate` over it resolves to "do not draw it".
    // github.com/sokrypton/py2Dmol#28 is that, on a selection of 8 nucleotides
    // and 40 protein residues where Show drew none of the 40. So the text this
    // looks for is the SPLIT, and `wantAtoms` is where the per-kind rule lives.
    const body = app.slice(app.indexOf('function setSelectionSidechainMode'),
        app.indexOf('function syncSelectionVisibility'));
    if (!/setBasesFor\(nuc, mode === 'plate'\)/.test(body)) {
        throw new Error('the three modes do not drive the plate store');
    }
    if (/setSelectionSidechains\(positions, mode === 'full'\)/.test(body)) {
        throw new Error("the atom store is still driven from the whole selection at"
            + " once - one nucleotide in it then hides every protein side chain");
    }
    if (!/mode === 'plate' && !\(t\[i\] === 'D' \|\| t\[i\] === 'R'\)/.test(body)) {
        throw new Error('nothing exempts a non-nucleotide from `plate`, which is an'
            + ' answer only a nucleotide has');
    }
    if (!/setSelectionSidechains\(on, true\)/.test(body)
        || !/setSelectionSidechains\(off, false\)/.test(body)) {
        throw new Error('the split does not reach both stores - `none` is an answer'
            + ' every residue has and must still clear all of them');
    }
    // the menu itself is offered only where the selection HAS nucleotides: a
    // protein side chain has one way of being drawn, so Show is the whole
    // question there
    const NUC = ['D', 'D'];
    const PROT = ['P', 'P'];
    if (panelRun([0, 1], new Set(), false, NUC).sidechainPlateButton.hidden !== false) {
        throw new Error('the Plate button is hidden on a nucleic selection');
    }
    if (panelRun([0, 1], new Set([0, 1]), false, PROT, new Set([0, 1]))
        .sidechainPlateButton.hidden !== true) {
        throw new Error('a Plate button is offered on a protein selection');
    }

    // A BASE IS A SIDE CHAIN, in the table as well as on the panel: the
    // capture takes the base ring plus the two sugar atoms that carry it, so
    // every stick drawn is a real bond - C4' - O4' - C1' - N9/N1 - ring.
    const utils = L.utils;
    if (!/sidechainEntries\.push\(\{ pos: newIndex, residue, nucleic: true \}\)/.test(utils)) {
        throw new Error('nucleotides are not offered to the side-chain table');
    }
    if (!/NUCLEIC_BACKBONE_ATOMS/.test(utils) || !/NUCLEIC_SIDECHAIN_BONDS/.test(utils)) {
        throw new Error('the nucleic backbone set or its bond table is gone');
    }
    const tbl = utils.slice(utils.indexOf('const NUCLEIC_SIDECHAIN_BONDS'),
        utils.indexOf('const NUCLEIC_ATOM_ALIASES'));
    for (const need of ["\\[\"C4'\", \"O4'\"\\]", "\\[\"O4'\", \"C1'\"\\]", "'N9', 'C8'", "'C6', 'N1'"]) {
        if (!new RegExp(need).test(tbl)) throw new Error('the base table is missing ' + need);
    }
    if (!/const known = isNucleic\s*\n?\s*\?\s*\(?\s*NUCLEIC_SIDECHAIN_BONDS/.test(utils)) {
        throw new Error('a base still falls to the distance rule');
    }
    // ...AND THE FRAME IT IS EXPRESSED IN. A nucleic trace steps 5.5-6.5 A and
    // localFrame's default range is the peptide's 3.0-4.2, so every nucleotide
    // read as a chain break and no base could be built at all.
    const cart = L.cartoon;
    if (!/NUCLEIC_STEP_MIN = 4\.5/.test(cart) || !/NUCLEIC_STEP_MAX = 7\.5/.test(cart)) {
        throw new Error('the nucleic step range is gone');
    }
    if (!/function localFrame\(at, n, i, out, wrap, stepMin, stepMax\)/.test(cart)) {
        throw new Error('localFrame takes no step range, so it cannot frame a base');
    }
    const mol = L.src;
    if (!/localFrame\(at, n, i, fr, null, nucLo, nucHi\)/.test(mol)) {
        throw new Error('_materialiseSidechains rebuilds a base through the peptide range');
    }
});

t('Unselect still follows the selection, and lives outside the panel', () => {
    // Select all / Unselect CREATE or clear a selection, so they cannot live in
    // a panel that only exists once there is one - they stay in the sequence
    // header. Unselect still needs a selection to do anything.
    if (panelRun(null).clearAllResidues.disabled !== true) {
        throw new Error('Unselect is enabled with nothing selected');
    }
    if (panelRun([1]).clearAllResidues.disabled !== false) {
        throw new Error('Unselect is disabled with a selection');
    }
    // ...and the two live in different places, which is the point of the test:
    // Select all / Unselect / Invert MAKE a selection and belong beside the
    // sequence; the panel acts ON one and belongs beside the structure. The
    // panel is built by parts/panel.js now, so the page carries only where it
    // goes - and `clearAllResidues` is deliberately NOT one of the panel's
    // rows, which is what a scan of the table can say that a scan of the page
    // could not.
    if (L.selectionItems().clearAllResidues) {
        throw new Error('Unselect moved onto the selection panel - it makes a'
            + ' selection rather than acting on one');
    }
    const html = fs.readFileSync('index.html', 'utf8');
    const panelAt = html.indexOf('id="selectionPanelMount"');
    const globalAt = html.indexOf('id="selectionGlobalTools"');
    const seqAt = html.indexOf('id="sequenceHeader"');
    if (panelAt < 0 || globalAt < 0 || seqAt < 0) throw new Error('markup not found');
    if (globalAt < seqAt) throw new Error('Select all / Unselect left the sequence header');
    if (panelAt > seqAt) throw new Error('the selection panel is not in the right column');
});


};

if (require.main === module) {
    module.exports();
    const { pass, fail } = require('../lib/lifted.js').getCounts();
    console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
    process.exit(fail ? 1 : 0);
}
