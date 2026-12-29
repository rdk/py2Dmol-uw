// Interaction suite: capture_and_state
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, t, eq } = require('../lib/lifted.js');
const { cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer } = require('../lib/interaction_helpers.js');

module.exports = function run() {
// ---- SAVED STATE ------------------------------------------------------------
// Two writers, one format. Both sides wrote `"version": "2.0"` while disagreeing
// about what was in it, so a file saved by one opened in the other with its
// settings quietly reset.
const stateKeys = (src, open2, close2) => {
    const a = src.indexOf(open2);
    if (a < 0) throw new Error('state envelope not found: ' + open2);
    let d = 0; let k = src.indexOf('{', a);
    const start = k;
    for (; k < src.length; k++) {
        if (src[k] === '{') d++;
        else if (src[k] === '}') { d--; if (!d) break; }
    }
    const body = src.slice(start, k);
    return new Set([...body.matchAll(/(?:^|\n)\s*"?([a-z_]+)"?\s*:/g)].map((m) => m[1]));
};

t('the web and Python state files have the same envelope', () => {
    const py = fs.readFileSync('py2Dmol/_scene_snapshot.py', 'utf8');
    const w = stateKeys(appSrc, 'const stateData = {');
    const p = stateKeys(py, 'state_data: Dict[str, Any] = {');
    for (const k of p) {
        if (!w.has(k)) throw new Error('Python writes "' + k + '" and the web does not');
    }
    // selections_by_object is web-only by design: Python has no selection model
    for (const k of w) {
        if (k === 'selections_by_object') continue;
        if (!p.has(k)) throw new Error('the web writes "' + k + '" and Python does not');
    }
    // both must name the object the same way Python reads it
    if (!w.has('current_object') || !p.has('current_object')) {
        throw new Error('current_object is what Python reads to pick the object');
    }
    if (!w.has('viewer_state') || !p.has('viewer_state')) {
        throw new Error('viewer_state is what the web reads to restore its settings');
    }
});

t('the saved config agrees with the live state rather than the starting one', () => {
    // window.viewerConfig holds the values the viewer STARTED with. Saving it
    // as-is put a stale copy of every render setting beside the live one - a
    // session showing a cartoon recorded `config.rendering.style: "tube"` next
    // to `viewer_state.style: "cartoon"`, which reads as a bug in the file.
    // It cannot just be dropped: py2Dmol/viewer.py does
    // `self.config = state_data["config"]` when it loads a state.
    const i = appSrc.indexOf('savedConfig.rendering = {');
    if (i < 0) throw new Error('the saved config is not brought up to date before writing');
    const body = appSrc.slice(i, appSrc.indexOf('};', i));
    for (const k of ['style', 'preset', 'thickness', 'outline', 'width', 'shade']) {
        if (!new RegExp('\\b' + k + ':\\s*viewerState\\.').test(body)) {
            throw new Error('config.rendering.' + k + ' is not taken from the live'
                + ' state, so it is written stale');
        }
    }
    if (/config: window\.viewerConfig\b/.test(appSrc)) {
        throw new Error('the starting config is still written verbatim');
    }
    // ...and Python prefers viewer_state where it says anything
    const py = fs.readFileSync('py2Dmol/_scene_snapshot.py', 'utf8');
    if (!/state_data\.get\("viewer_state"\)/.test(py)) {
        throw new Error('Python ignores viewer_state, so a web-saved session'
            + ' loads on whatever config happened to carry');
    }
});


t('click-selection is off unless something turns it on', () => {
    // A click that changes a selection with no way to see it, act on it or
    // clear it except by clicking the background again is worse than no click,
    // so it is OFF by default and something has to ask.
    //
    // WHAT ASKS IS `selection.enabled`, ONE KEY FOR TWO THINGS. It used to be
    // an assignment in src/app/main.js, because the panel was markup in
    // index.html and no other shell could ever answer yes; parts/panel.js
    // builds the panel for all three now, and parts/ui.js mounts it on this
    // same flag - so the gesture and the control that shows its result cannot
    // arrive one without the other.
    const src = L.src;
    if (!/this\.selectionEnabled = !!\(this\.config\?\.selection\?\.enabled\);/
        .test(src)) {
        throw new Error('click-selection no longer follows config.selection.enabled');
    }
    if (!/selection:\s*\{\s*enabled:\s*false\s*\}/.test(src)) {
        throw new Error('DEFAULT_CONFIG does not default it to off');
    }
    // ...and normalizeConfig has to CARRY it. That function rebuilds its
    // sections field by field, so a key it does not name is a key it throws
    // away - which is how `gpu`, `shade` and `align` each shipped dead.
    if (!/enabled: cfg\.selection\?\.enabled \?\? cfg\.selection/.test(src)) {
        throw new Error('normalizeConfig drops selection.enabled');
    }
    if (!/"selection"/.test(src)) {
        throw new Error('selection is not in normalizeConfig\'s knownKeys');
    }
    // ...and parts/ui.js mounts the panel on the SAME flag, not on its own
    // question. Two flags is how a panel comes to be shown with the click that
    // fills it switched off.
    const ui = L.read('src/parts/ui.js');
    const mount = ui.slice(ui.indexOf('#selectionPanelMount') - 900,
        ui.indexOf('#selectionPanelMount'));
    if (!/renderer\.selectionEnabled/.test(mount)) {
        throw new Error('the selection panel is mounted without asking whether'
            + ' a click can fill it');
    }
    // BOTH click entry points must be gated. Anchored on the code that
    // actually mutates the selection, not on the listener registration: there
    // is more than one mouseup listener, so indexOf found the wrong one and the
    // check passed with the real handler ungated.
    const gated = (mutation, back) => {
        const at = src.indexOf(mutation);
        if (at < 0) throw new Error('selection mutation not found: ' + mutation);
        if (!/selectionEnabled/.test(src.slice(Math.max(0, at - back), at))) {
            throw new Error('`' + mutation.trim() + '` runs on a click without'
                + ' checking selectionEnabled first');
        }
    };
    // the dblclick chain-select, and the mouseup pick and background-clear
    gated('for (let k = 0; k < this.chains.length; k++) {', 900);
    gated('applySelectionClick(this, e);', 300);
    // and the web app is what turns it on - through its config now, which is
    // also what mounts its panel
    if (!/selection: \{ enabled: true \}/.test(appSrc)) {
        throw new Error('src/app/ never asks for click-selection, so the panel'
            + ' can only ever be reached from the sequence strip');
    }
    // the PYTHON page must not: it loads neither src/app/ nor the strip
    const py = fs.readFileSync('py2Dmol/viewer.py', 'utf8');
    if (/selectionEnabled\s*=\s*true/i.test(py)) {
        throw new Error('the Python path turns click-selection on, but has no'
            + ' selection UI to show the result');
    }
});

// DETECT CYCLIC is off in the web app and on in Python, and that difference is
// deliberate - so it is the kind of thing that gets "fixed" back to matching.
// Both halves are pinned, along with the wiring between the toggle and the
// renderer, which runs through a config key name shared across three files and
// nothing but the name.
t('detect cyclic is off by default in the web app, and on in Python', () => {
    const cyclic = L.panelItems().cyclicCheckbox;
    if (!cyclic) throw new Error('no Detect Cyclic toggle in the panel table');
    if (cyclic.checked) {
        throw new Error('the Detect Cyclic toggle ships checked; it is opt-in'
            + ' because the test is a distance one and a folded linear chain'
            + ' passes it');
    }
    // ...and the config behind it agrees, or the toggle shows one thing on
    // load while the renderer does another
    if (!/cyclic:\s*false/.test(appSrc)) {
        throw new Error('src/app/ does not default cyclic to false,'
            + ' so the unchecked toggle disagrees with what is drawn');
    }
    const py = fs.readFileSync('py2Dmol/viewer.py', 'utf8');
    if (!/"cyclic":\s*True/.test(py)) {
        throw new Error('the Python default is no longer True - it is scripted'
            + ' by someone who knows what they loaded, and the asymmetry with'
            + ' the web app is the point');
    }

    // THE KEY NAME IS THE WHOLE WIRING. src/app/ writes it onto
    // window.viewerConfig.rendering, which the renderer normalises in place and
    // keeps as its own this.config; nothing else connects the two, so a rename
    // on either side leaves a toggle that changes a field no one reads.
    if (!/rendering\?\.cyclic/.test(src)) {
        throw new Error('core/mol.js no longer reads'
            + ' config.rendering.cyclic, so the toggle is orphaned');
    }

    // AND IT HAS TO RELOAD THE FRAME. The ring is closed in setCoords, not in
    // render, so a handler that only repaints changes nothing on screen - the
    // exact trap the side-chain and contact toggles both hit.
    const a = appSrc.indexOf("cyclicEl.addEventListener('change'");
    if (a < 0) throw new Error('the Detect Cyclic toggle is never wired up');
    const handler = appSrc.slice(a, appSrc.indexOf('\n    }', a));
    // ...through reloadDrawn, which reloads the frame OR rebuilds the merge -
    // reloading the frame while several objects are on screen throws the rest
    // of them off it.
    if (!/reloadDrawn/.test(handler)) {
        throw new Error('the Detect Cyclic handler repaints without reloading'
            + ' the frame, and segments - the closing bond among them - are'
            + ' built in setCoords, not in render');
    }
});


// COLOURING A SIDE CHAIN MUST INCLUDE ITS CA-CB BOND.
//
// The root bond is emitted as [owner, CB] - its idx1 is the BACKBONE alpha
// carbon - and both colour paths resolve a segment through `segInfo.origIndex`,
// which for that bond is the owner. So every bond of a side chain took the new
// colour except the first, which kept the backbone's: reported as "when I click
// on side chain, select color, it does not include ca-cb bond in the color".
// ...AND BOTH COLOUR PATHS MUST ACTUALLY ASK. The test above proves the helper
// is right; it cannot tell whether the code calls it. There are two paths -
// _calculateSegmentColors and the pLDDT one, which is used INSTEAD of it in
// plddt/deepmind/auto-for-AlphaFold modes - and fixing one and not the other is
// the obvious way for this bug to come back on half the colour modes. Checked
// against the source text, the way the frame builders are.
t('both segment colour paths resolve through _colorSegmentPosition', () => {
    // Behavioral check: both _calculateSegmentColors and _calculatePlddtColors
    // invoke _colorSegmentPosition and colour a root side-chain bond from its returned index.
    const mkColorProbe = (mode) => {
        const v = new Cls();
        const calls = [];
        v.segmentIndices = [{ idx1: 0, idx2: 1, origIndex: 0, type: 'L' }];
        v.coords = [[0, 0, 0], [1, 0, 0]];
        v.positionTypes = ['P', 'L'];
        v.chains = ['A', 'A'];
        v.plddts = [95, 20];
        v.colorMode = mode;
        v.currentObjectName = 'obj';
        v.currentFrame = 0;
        v.objectsData = { obj: { sidechainColor: { 1: '#ff0000' } } };
        v.overlayState = { enabled: false };
        v._colorSegmentPosition = (seg) => { calls.push(seg); return seg.idx2; };
        v.getAtomColor = (i) => (i === 1 ? { r: 255, g: 0, b: 0 } : { r: 0, g: 0, b: 255 });
        v.getColorOverride = () => null;
        v._getEffectiveColorMode = () => mode;
        v._calculateSegmentColors();
        const segOut = v._calculateSegmentColors();
        const plddtOut = v._calculatePlddtColors(v.plddts, mode);
        return { calls, segOut, plddtOut };
    };
    const std = mkColorProbe('chain');
    if (std.calls.length < 2 || !std.segOut[0] || std.segOut[0].r !== 255 || std.segOut[0].b !== 0) {
        throw new Error('_calculateSegmentColors did not colour from _colorSegmentPosition: ' + JSON.stringify(std.segOut[0]));
    }
    const plddtCalls = [];
    const vp = new Cls();
    vp.segmentIndices = [{ idx1: 0, idx2: 1, origIndex: 0, type: 'L' }];
    vp.coords = [[0, 0, 0], [1, 0, 0]];
    vp.positionTypes = ['P', 'L'];
    vp.chains = ['A', 'A'];
    vp.plddts = [95, 20];
    vp.colorMode = 'plddt';
    vp.currentObjectName = 'obj';
    vp.currentFrame = 0;
    vp.objectsData = { obj: {} };
    vp.overlayState = { enabled: false };
    vp._colorSegmentPosition = (seg) => { plddtCalls.push(seg); return seg.idx2; };
    vp.getColorOverride = () => null;
    vp._getEffectiveColorMode = () => 'plddt';
    const pColors = vp._calculatePlddtColors(vp.plddts, 'plddt');
    if (plddtCalls.length !== 1) {
        throw new Error('_calculatePlddtColors did not call _colorSegmentPosition');
    }
    // Position 1 has pLDDT 20 (very low/orange-red), position 0 has 95 (very high/blue).
    if (!pColors[0] || pColors[0].r <= pColors[0].b) {
        throw new Error('_calculatePlddtColors used origIndex 0 (pLDDT 95) instead of _colorSegmentPosition (1, pLDDT 20): ' + JSON.stringify(pColors[0]));
    }
});

t('a side chain colour reaches its CA-CB bond', () => {
    const d = scFixture();
    const v = scViewer([2]);
    const out = v._materialiseSidechains(d);
    v.coords = out.coords;
    v.objectsData.obj.sidechainColor = { 2: '#ff0000' };
    // getAtomColor consults these on its way to the colour hierarchy
    v.overlayState = { enabled: false };
    v.chains = out.chains || new Array(out.coords.length).fill('A');
    v.currentFrame = 0;
    v.colorMode = 'chain';

    // the bonds materialisation produced, as the segment builder sees them
    const bonds = out.bonds || [];
    if (!bonds.length) throw new Error('no side-chain bonds were produced');
    const root = bonds.find((b) => b[0] === 2 || b[1] === 2);
    if (!root) throw new Error('no bond joins the side chain to its CA');
    const inner = bonds.find((b) => b !== root);

    // segments are built with origIndex = idx1, which for the root bond is the
    // BACKBONE alpha carbon
    const seg = { idx1: root[0], idx2: root[1], origIndex: root[0], type: 'L' };
    const pos = v._colorSegmentPosition(seg);
    const col = v._sidechainColorOf(pos);
    if (!col || col.r !== 255 || col.g !== 0 || col.b !== 0) {
        throw new Error('the CA-CB bond resolves its colour from position ' + pos
            + ', which carries ' + (col ? `${col.r},${col.g},${col.b}` : 'no side-chain colour')
            + ' - a bond with one end on a side-chain atom is part of that side'
            + ' chain and has to be coloured with it');
    }
    // ...and the rule must not reach past the side chain: a backbone segment
    // still resolves through its own origIndex
    const bb = { idx1: 1, idx2: 2, origIndex: 1, type: 'P' };
    if (v._colorSegmentPosition(bb) !== 1) {
        throw new Error('a backbone segment no longer resolves through its own'
            + ' origIndex - the rule has reached past the side chain');
    }
    if (inner) {
        const segIn = { idx1: inner[0], idx2: inner[1], origIndex: inner[0], type: 'L' };
        if (!v._sidechainColorOf(v._colorSegmentPosition(segIn))) {
            throw new Error('an inner side-chain bond lost its colour');
        }
    }
});


// CAPTURE IS ONE CONTROL WITH ONE NAME.
//
// It used to relabel itself "Save Video" whenever Rotate or Draw was on and
// swap its icon, so the same button in the same place meant different things
// depending on state - next to a separate record button that meant a third
// thing (recording the frames playing through). Reported as confusing. What
// gets made is now chosen INSIDE the panel, where the options are visible.
//
// The name is "Capture", not "Save": the toolbar's other Save writes the
// session file, and two buttons reading Save a few centimetres apart is a coin
// toss over which one keeps your work.
// THE NUMBER IS SECONDS, so the field has to say seconds. The row is already
// called Turn - it names what gets made - and the field beside it said Turn
// again, which reads as a count of turns and is not one: the recording is
// exactly one revolution, and this is how long that revolution takes.
t('the capture panel calls its seconds field Sec, and says so once', () => {
    // The row is called Video and the field is Sec. It used to be a row called
    // Turn with a field called Turn beside it, which reads as a count of
    // revolutions and is not one: the recording is exactly one revolution, and
    // the number is how long that takes.
    const body = capturePanelBody();
    if (!/num\('saveSecondsInput', 'Sec'/.test(body)) {
        throw new Error('the seconds field is not labelled Sec');
    }
    if (!/'Length in seconds'/.test(body)) {
        throw new Error('nothing says what the seconds are');
    }
    // ...AND NO TOOLTIP IS A PARAGRAPH. A hover caption is read in the second
    // before the pointer moves on; the reasoning behind a default belongs in
    // the source, where it is, not in a box over the control.
    for (const m of body.matchAll(/(?:title|tip)\s*[:=]\s*'([^']+)'/g)) {
        if (m[1].length > 34) {
            throw new Error('a tooltip is a sentence again: "' + m[1] + '"');
        }
    }
    // ONE set of video settings, not one per output. Two rows each carrying
    // their own frame rate is how the same number came to be two controls.
    for (const id of ['saveSecondsInput', 'saveFpsInput', 'saveMbpsInput']) {
        const n = body.split(id).length - 1;
        if (n !== 1) throw new Error(id + ' appears ' + n + ' times - the video'
            + ' settings must exist once, not once per output');
    }
    // ...and the turn is a whole number of revolutions over the whole
    // recording, which is what makes "seconds" mean the length of the file
    if (!/const step = \(2 \* Math\.PI \* turns\) \/ N;/.test(src)) {
        throw new Error('the turn is not a whole number of revolutions');
    }
});

t('the Capture button does not change identity with the animation state', () => {
    const btn = {
        title: '',
        _icon: { classes: new Set(['fa-camera']),
            classList: { add(c) { btn._icon.classes.add(c); },
                remove(c) { btn._icon.classes.delete(c); },
                toggle(c, on) { if (on) btn._icon.classes.add(c); else btn._icon.classes.delete(c); } } },
        _text: { nodeType: 3, textContent: 'Capture' },
        querySelector(sel) { return sel === 'i' ? btn._icon : btn._span; },
        setAttribute() {},
    };
    btn._span = { childNodes: [btn._text], appendChild() {},
        querySelector() { return null } };
    btn._span.childNodes.forEach = Array.prototype.forEach.bind(btn._span.childNodes);

    const v = new Cls();
    v.saveImageButton = btn;
    v._savePanel = null;
    const seen = new Set();
    for (const [rot, draw] of [[false, false], [true, false], [false, true], [true, true]]) {
        v.autoRotate = rot; v.drawMode = draw;
        v._syncSaveButtonMode();
        seen.add(btn._text.textContent);
        if (!btn._icon.classes.has('fa-camera') || btn._icon.classes.has('fa-video')) {
            throw new Error('the Capture button swapped its icon with rotate=' + rot
                + ' draw=' + draw + ' - one control, one face');
        }
    }
    if (seen.size !== 1 || !seen.has('Capture')) {
        throw new Error('the Capture button called itself ' + [...seen].join(' / ')
            + ' depending on state; it must always read Capture');
    }
});

// ...AND RECORDING STILL HAS A HOME. Deleting the record button without moving
// what it did would silently drop trajectory recording, which is a DIFFERENT
// video from the rotation and drawing ones the panel already offered: it plays
// the frames through. The panel builds a row for it whenever the object has
// frames to play, and that row calls toggleRecording.
// A helper both panel tests use: the METHOD BODY, brace-matched. Slicing to
// the first "\n        }" reads somebody else's body the moment the method
// grows a nested block, which is how one of these first reported a feature
// missing while it was there.
// ONE METHOD'S BODY, brace-matched. Slicing to the first "\n        }" reads
// past the end the moment the method has a nested block - which is how a check
// on _deliverVideo went on passing with the line it checks for deleted.
function methodBody(name) { return L.method(name); }

function capturePanelBody() {
    // the BUILDER, which is where the controls are; _toggleSaveImagePanel is
    // now just open-or-close around it
    return L.method('_buildSavePanel');
}

// EVERY FORMAT'S SINK IS BUILT AND DRIVEN, here, in Node.
//
// The panel tests read source text and the recorders are DOM-and-MediaRecorder
// deep, so nothing in this file used to run _makeVideoSink at all - and a
// one-word slip in it (a `const zip` that never landed) threw ReferenceError on
// the FIRST frame of every recording, in every format. Worse, the throw
// happened after the panel had marked itself busy, so every button in it went
// dead and stayed dead: reported as "Capture, Rotate, Turn does not record" and
// "the GIF path is broken", which are the same bug. This builds a sink for each
// format against stubs and pushes frames through it.
t('a GIF is cut out unless asked otherwise, and says so once', () => {
    const body = capturePanelBody();
    const src2 = src;
    // 🔴 TRANSPARENT IS THE DEFAULT AND THE PAPER IS THE OPTION. It was always
    // the cut-out, on the argument that a choice which is always the same
    // answer is not a choice - and it is not always the same answer: a player
    // that renders transparency as BLACK turns a light drawing into a
    // silhouette, and there is no way back from inside the file. So the menu
    // is on the row again, defaulting to clear, and shown for GIF alone.
    if (!/const clear = gif && \(o\.transparent !== false\);/.test(src2)) {
        throw new Error('a GIF no longer defaults to transparent');
    }
    if (!/transparent: true/.test(src2)) {
        throw new Error('CAPTURE_DEFAULTS does not carry the default');
    }
    if (!/menu\('saveGifBg'/.test(body)) {
        throw new Error('the background menu is gone from the panel');
    }
    if (!/show\(bgBox, gif\)/.test(body)) {
        throw new Error('the background menu is offered for a non-GIF format');
    }
    // ...and the limits are not spelled out beside the format: they are
    // applied to the controls themselves (fps max, sizes greyed out), which is
    // where a limit belongs.
    if (/fps max, \$\{LIM\.maxPx\}px max/.test(body)) {
        throw new Error('the static limits note is back');
    }
    if (!/fpsIn\.max = gif \? LIM\.maxFps : 60/.test(body)) {
        throw new Error('the fps cap no longer reaches the control');
    }
    // THE PALETTE MENU IS NAMED LIKE THE REST OF THE ROW. Sec, FPS, Mbps and
    // Size all say what they are in front of the value; the colour menu used
    // to repeat its unit inside every option instead - "256 col", four times.
    if (/label: '\d+ col'/.test(body)) {
        throw new Error('the colour options spell out their unit again');
    }
    if (!/pair\('Color', 'saveGifColors'/.test(body)) {
        throw new Error('the colour menu has no caption');
    }
    // A LABEL AND ITS FIELD ARE ONE THING. The row wraps, and a bare label
    // followed by a bare input is two wrappable items - so a break landed
    // between them and left "FPS" at the end of one line with its box at the
    // start of the next. Each pair is a nowrap group, which also means one
    // thing to hide rather than two that can disagree.
    if (!/show\(colorsBox, gif\)/.test(body)) {
        throw new Error('the colour pair does not hide as one');
    }
    // ...AND SHOWING ONE PUTS ITS GRID BACK. `style.display = ''` removes the
    // inline declaration, which is where display:grid lives - so a pair hidden
    // and shown again became a plain block, its field kept width:100%, and it
    // hung its own label's width out of the panel.
    if (!/node\.style\.display = on \? 'grid' : 'none'/.test(body)) {
        throw new Error('showing a pair no longer restores its grid');
    }
    if (/\w+(Box|L)\.style\.display = [^;]*\?\s*''/.test(body)) {
        throw new Error("a pair is shown with display = '' again");
    }
});

t('a recording is exactly the frames it was handed', () => {
    const sink = methodBody('_makeVideoSink');
    // captureStream(fps) samples the canvas on its OWN clock as well as
    // accepting requestFrame, so every rendered frame went in twice over: a
    // 6-frame trajectory came out a 12-frame video, twice the length the panel
    // promised. 0 means "only what you hand me".
    if (!/captureStream\(0\)/.test(sink)) {
        throw new Error('the stream samples on its own clock again');
    }
    if (!/catch \(e\) \{ stream = target\.captureStream\(fps\); \}/.test(sink)) {
        throw new Error('no fallback for a browser that refuses a manual stream');
    }
    // ...and the trajectory is paced by the frame rate that was asked for. A
    // file is timestamped by the wall clock, so how long a frame is held IS
    // the frame rate - and this used to hold each one for the viewer's
    // animation speed, which has nothing to do with the FPS box.
    const seq = methodBody('recordFrameSequence');
    if (!/const captureDelay = Math\.max\(1000 \/ 60, 1000 \/ fps2\)/.test(seq)) {
        throw new Error('the trajectory is not paced by the chosen frame rate');
    }
    if (/this\.animationSpeed/.test(seq)) {
        throw new Error('the trajectory is paced by the animation speed again');
    }
});

t('every capture format builds a sink and finishes a file', () => {
    const realMR = global.MediaRecorder;
    const realZip = global.JSZip; const realGif = global.window.py2dmolGif;
    const realTimeout = global.setTimeout;
    global.MediaRecorder = function (stream, opts) {
        this.opts = opts; this.state = 'recording';
        this.start = () => {};
        this.stop = () => { if (this.ondataavailable) this.ondataavailable({ data: { size: 5 } });
            if (this.onstop) this.onstop(); };
    };
    global.MediaRecorder.isTypeSupported = (m) => /webm|mp4/.test(m);
    global.JSZip = function () {
        this.file = () => {};
        this.generateAsync = () => ({ then: (f) => { f({ size: 99, type: 'application/zip' }); return { catch() {} }; } });
    };
    global.window.py2dmolGif = () => ({ size: 77, type: 'image/gif' });
    global.setTimeout = (fn) => { fn(); return 0; };   // drive the async tails
    global.Blob = global.Blob || function (parts, o) { this.size = 1; this.type = o && o.type; };
    try {
        const v = new Cls();
        v.canvas = mkCanvas(600, 400);
        v.ctx = v.canvas.getContext('2d');
        v.displayWidth = 600; v.displayHeight = 400;
        v.backgroundColor = '#fff'; v.isTransparent = false;
        v.currentObjectName = 'obj';
        v._renderToContext = () => { v._rendered = (v._rendered || 0) + 1; };
        v._captureStatus = () => {};
        v.render = () => { v._screen = (v._screen || 0) + 1; };
        const ids = v.videoFormats().map((f) => f.id);
        if (ids.join() !== 'webm,mp4,gif,zip') {
            throw new Error('formats under stubs: ' + ids.join());
        }
        for (const id of ids) {
            for (const scale of [1, 2]) {
                const sink = v._makeVideoSink({ container: id, fps: 10, seconds: 1,
                    mbps: 5, scale, dpi: 96, colors: 64 });
                if (!sink) throw new Error(id + ' built no sink at ' + scale + 'x');
                sink.frame(); sink.frame();
                let got = null;
                sink.finish((blob, ext) => { got = { blob, ext }; });
                if (!got) throw new Error(id + ' never finished at ' + scale + 'x');
                if (!got.blob) throw new Error(id + ' finished with no file at ' + scale + 'x');
                if (!(sink.width > 0 && sink.height > 0)) {
                    throw new Error(id + ' has no size: ' + sink.width + 'x' + sink.height);
                }
                // ...and one render per frame, never two
                if (sink.rendersItself && !v._rendered) {
                    throw new Error(id + ' says it renders and then does not');
                }
            }
        }
        // the Images format takes its size from the dpi, not from the scale
        const a = v._makeVideoSink({ container: 'zip', dpi: 96, scale: 3, fps: 10 });
        const b = v._makeVideoSink({ container: 'zip', dpi: 192, scale: 1, fps: 10 });
        if (a.width !== 600 || b.width !== 1200) {
            throw new Error('Images ignored the dpi: ' + a.width + ' then ' + b.width);
        }
        // ...and a GIF is clamped, whatever it is asked for
        const g = v._makeVideoSink({ container: 'gif', fps: 60, scale: 3, colors: 64 });
        if (g.fps !== Cls.GIF_LIMITS.maxFps) throw new Error('GIF fps not clamped: ' + g.fps);
        if (Math.max(g.width, g.height) > Cls.GIF_LIMITS.maxPx) {
            throw new Error('GIF size not clamped: ' + g.width + 'x' + g.height);
        }
    } finally {
        global.MediaRecorder = realMR;
        global.JSZip = realZip; global.window.py2dmolGif = realGif;
        global.setTimeout = realTimeout;
    }
});

t('one capture model: defaults, formats and sizes', () => {
    const v = new Cls();
    const d = Cls.CAPTURE_DEFAULTS;
    if (d.dpi !== 200) throw new Error('the image default is ' + d.dpi + ' dpi, not 200');
    // A CEILING, NOT A TARGET: measured, the encoder spends about half of what
    // it is allowed on flat cartoon colour (asked 5, spent 2.6; asked 20, spent
    // 9.8), so headroom is nearly free and thin bitrates only show at 2x and 3x
    // where 5 Mbps is 0.12 bits a pixel.
    if (d.mbps !== 12) throw new Error('the video default is ' + d.mbps + ' Mbps, not 12');
    // the panel writes back into ONE object, and everything reads it through
    // captureOpts - the old pair of them defaulted 300 dpi in two places
    v._captureOpts = { dpi: 600 };
    if (v.captureOpts().dpi !== 600) throw new Error('a written option was lost');
    if (v.captureOpts().fps !== d.fps) throw new Error('the untouched defaults were dropped');
    // ...AND A CONTROL THAT IS NOT ON THE ROW LEAVES ITS SETTING ALONE. The
    // fallbacks in readVideo used to be literals, so opening the panel with
    // nothing recordable - no video row at all - wrote them over the settings:
    // the bitrate came back 5 where the default is 12, because 5 was the
    // number written in that function.
    const panel = L.src;
    const rv = panel.slice(panel.indexOf('const readVideo = () => {'),
        panel.indexOf('const closePanel') > 0 ? panel.indexOf('const closePanel')
            : panel.indexOf('const recRow'));
    if (/\|\| \d+ :/.test(rv) || /: \d+,/.test(rv)) {
        throw new Error('readVideo has literal fallbacks again, so an absent'
            + ' control overwrites a setting');
    }

    // FORMATS ARE ASKED, NEVER ASSUMED. A format that cannot be written must
    // not be in the menu: a recording that fails afterwards has cost the take.
    const withMR = (types, gif) => {
        const oldMR = global.MediaRecorder;
        const oldGif = global.window.py2dmolGif;
        global.MediaRecorder = { isTypeSupported: (m) => types.some((t) => m.startsWith(t)) };
        global.window.py2dmolGif = gif ? (() => {}) : undefined;
        try { return v.videoFormats().map((f) => f.id); }
        finally { global.MediaRecorder = oldMR; global.window.py2dmolGif = oldGif; }
    };
    if (withMR(['video/webm'], false).join() !== 'webm') {
        throw new Error('a webm-only browser was offered something else');
    }
    if (withMR(['video/webm', 'video/mp4'], false).join() !== 'webm,mp4') {
        throw new Error('MP4 is not offered where MediaRecorder can write it');
    }
    if (withMR(['video/webm'], true).join() !== 'webm,gif') {
        throw new Error('GIF is not offered where the encoder is loaded');
    }
    // ...and NOT where it is missing, which is the notebook: viewer.html loads
    // py2Dmol's own resources and nothing else, so src/io/parse.js is not there.
    if (withMR(['video/webm'], false).includes('gif')) {
        throw new Error('GIF is offered without an encoder to write it');
    }

    // SIZES COME FROM THE CANVAS, in real pixels, and are even - H.264 refuses
    // an odd dimension outright.
    v.canvas = { width: 1001, height: 777 };
    const sizes = v.videoSizes();
    if (!sizes.length) throw new Error('no sizes at all');
    for (const z of sizes) {
        if (z.w % 2 || z.h % 2) throw new Error('an odd dimension: ' + z.label);
    }
    const one = sizes.find((z) => z.scale === 1);
    if (!one || (one.w !== 1002 && one.w !== 1000)) {
        throw new Error('1x is not the canvas size: ' + (one && one.w));
    }
    if (!sizes.some((z) => z.scale === 2)) throw new Error('no 2x option');
    // SMALLER TOO. A half-size recording is a quarter of the pixels, which is
    // what a GIF or a slide wants; the only size on offer used to be whatever
    // the canvas happened to be.
    if (!sizes.some((z) => z.scale < 1)) throw new Error('no smaller-than-screen option');
    if (sizes.some((z) => z.w < 64 || z.h < 64)) throw new Error('a thumbnail-sized option');
    // ...and the MENU says the multiplier, because the line under the row
    // already says what the file will be. Two places for one number, and the
    // menu was the widest control in a 160px panel because of it.
    const want = { 0.25: '1/4', 0.5: '1/2', 1: '1', 2: '2', 4: '4' };
    for (const z of sizes) {
        if (z.label !== want[z.scale]) {
            throw new Error('the size menu reads '
                + JSON.stringify(sizes.map((y) => y.label))
                + ' - fractions are fractions, and the x repeats the label');
        }
    }
    v.canvas = { width: 3000, height: 3000 };
    if (v.videoSizes().some((z) => z.w > 4096)) {
        throw new Error('a size past the 4096 encoder limit was offered');
    }
});

t('the GIF encoder writes a GIF, and only the web app has one', () => {
    // Written here rather than loaded, and gated by WHERE it is loaded: the
    // notebook viewer pulls in py2Dmol's own resources and nothing else.
    const u = L.utils;
    if (!/window\.py2dmolGif = py2dmolGif/.test(u)) {
        throw new Error('the encoder is not exposed for the panel to find');
    }
    const vh = fs.readFileSync('py2Dmol/resources/viewer.html', 'utf8');
    if (/utils\.js|py2dmolGif|cdn/i.test(vh)) {
        throw new Error('the notebook viewer picked up an external dependency');
    }
    // and it really encodes: header, frame count, and pixels that come back
    const sandbox = { window: {}, console, TextDecoder, TextEncoder, Blob: class { constructor(p, o) { this.parts = p; this.type = o && o.type; } } };
    sandbox.window.window = sandbox.window;
    require('vm').createContext(sandbox);
    require('vm').runInContext(u, sandbox, { filename: 'utils' });
    const W = 32; const H = 24;
    const frames = [0, 1].map((f) => {
        const a = new Uint8ClampedArray(W * H * 4);
        for (let i = 0; i < a.length; i += 4) {
            a[i] = f ? 200 : 20; a[i + 1] = 40; a[i + 2] = 90; a[i + 3] = 255;
        }
        return a;
    });
    const blob = sandbox.window.py2dmolGif(frames, { width: W, height: H, delayCs: 5 });
    if (blob.type !== 'image/gif') throw new Error('not a GIF blob');
    const bytes = Buffer.from(blob.parts[0]);
    if (bytes.slice(0, 6).toString() !== 'GIF89a') throw new Error('bad header');
    // two image descriptors, one per frame
    let images = 0;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0x2C) images++;
    if (images < 2) throw new Error('only ' + images + ' frames were written');
    if (!bytes.includes(Buffer.from('NETSCAPE2.0'))) {
        throw new Error('no loop block - the GIF plays once and stops');
    }
});

t('the capture panel says everything in one line, inside itself', () => {
    const body = capturePanelBody();
    const src2 = src;
    // ONE BOX. The panel used to talk through the page's status line - from a
    // panel that had closed itself when the job started, so the feedback for an
    // action appeared somewhere the user was no longer looking, under whatever
    // the loader said last. The embedded viewer has no status line at all.
    if (!/dataset\.info = '1'/.test(body)) {
        throw new Error('the panel has no info line');
    }
    // ...BEHIND ITS OWN RULE. Flush under the Video row it reads as one more
    // of that row's readouts - a size for the recording - when it describes
    // the image above as well and reports whatever was last written.
    if (!/rule\(\);\s*\n\s*const info = el\('div'/.test(body)) {
        throw new Error('the info line is not separated from the video row');
    }
    if (!/_captureStatus\(/.test(body)) throw new Error('the panel never writes to it');
    // ...and no capture path may go around it
    const stray = [];
    for (const m of src2.matchAll(/setStatus\(`?([A-Za-z][^`',]{0,40})/g)) {
        if (/export|Recording|Encoding|Zipping|Rendering frame|Saved|video data/i.test(m[1])) {
            stray.push(m[1]);
        }
    }
    if (stray.length) {
        throw new Error('capture feedback still goes to the page status line: '
            + JSON.stringify(stray));
    }
    // THE PANEL STAYS UP while it records, or the line it writes to is gone
    if (/closePanel\(\)/.test(body)) {
        throw new Error('a record button still closes the panel');
    }
    if (!/this\._captureBusy = true;/.test(body)) {
        throw new Error('nothing marks the panel busy, so a second job can start'
            + ' on top of the first');
    }
    if (!/_syncCaptureButtons\(\)/.test(body)) {
        throw new Error('the buttons are not disabled while a job runs');
    }
    // ...and the description follows the settings
    if (!/_describeCapture\(\)/.test(body)) {
        throw new Error('nothing describes what the settings will produce');
    }
    // THE VIEW STAYS STILL WHEN A RECORDING ENDS. The record button lifts the
    // panel's pause so the recorder can drive its own frames, and the
    // recorders hand auto-rotate back when they finish - so the structure
    // started spinning again the moment a take ended, under a panel whose job
    // is to hold it still while the next one is set up.
    const deliver = methodBody('_deliverVideo');
    if (!/if \(this\._savePanel\) this\._pauseForSavePanel\(\);/.test(deliver)) {
        throw new Error('the spin restarts under an open capture panel');
    }
});

t('the capture panel follows the window size', () => {
    // EVERY PIXEL FIGURE IN IT IS DERIVED FROM THE CANVAS - the image size, the
    // recording sizes, the whole Video menu - and all of them were computed
    // when the panel was built, so dragging the window wider left the panel
    // promising the old numbers.
    const body = L.method('_updateCanvasDimensions');
    if (!/_rebuildSavePanel\(true\)/.test(body)) {
        throw new Error('a resize does not refresh the capture panel, or does'
            + ' not clear a line describing the size it used to be');
    }
    if (!/!this\._captureBusy/.test(body)) {
        throw new Error('the panel would be rebuilt out from under a running job');
    }
    // the rebuild is safe only because the values live on the renderer
    const panel = capturePanelBody();
    if (!/const commit = \(\)/.test(panel) || !/addEventListener\('change', commit\)/.test(panel)) {
        throw new Error('the controls do not write back on change, so a rebuild'
            + ' would lose what was typed');
    }
});

t('a recorded frame is rendered once, at the size it is recorded', () => {
    // THE COST OF GETTING THIS WRONG, measured: the recorders rendered to the
    // screen and then again into the offscreen canvas, so every frame was
    // drawn twice at two different sizes. On the 2D path that is double the
    // work (4HHB, 2x: 73 ms a frame against 36). On the GPU path it is far
    // worse - the mesh cache is keyed on output size, so 598 px and 1196 px
    // alternating REBUILT THE MESH TWICE A FRAME: 91 ms a frame against about
    // nothing once the rebuild stops.
    const sink = (() => {
        const at = src.indexOf('        _makeVideoSink(opts) {');
        if (at < 0) throw new Error('_makeVideoSink is gone');
        let d = 0; let k = src.indexOf('{', src.indexOf(')', at));
        const start = k;
        for (; k < src.length; k++) {
            if (src[k] === '{') d++; else if (src[k] === '}' && !--d) break;
        }
        return src.slice(start, k + 1);
    })();
    if (!/const blit = \(\) =>/.test(sink)) {
        throw new Error('the offscreen frame is not shown on screen - either the'
            + ' picture freezes while recording, or somebody put the second'
            + ' render back');
    }
    if (!/if \(octx\) \{ paint\(\); blit\(\); \}/.test(sink)) {
        throw new Error('frame() no longer renders at the recording size');
    }
    if (!/rendersItself/.test(sink)) {
        throw new Error('the sink does not say whether it renders, so the'
            + ' trajectory recorder cannot know to stop rendering too');
    }
    // ...and no recorder renders beside it
    for (const name of ['saveRotationVideo', 'saveDrawingVideo']) {
        const at = src.indexOf('        ' + name + '(opts) {');
        let d = 0; let k = src.indexOf('{', src.indexOf(')', at));
        const start = k;
        for (; k < src.length; k++) {
            if (src[k] === '{') d++; else if (src[k] === '}' && !--d) break;
        }
        const body = src.slice(start, k + 1);
        const drives = body.match(/this\.render\([^)]*\);\s*\n\s*sink\.frame\(\)/);
        if (drives) throw new Error(name + ' renders and then records - two'
            + ' renders a frame, at two sizes');
    }
    const traj = src.slice(src.indexOf('        recordFrameSequence() {'));
    if (!/!this\._recSink \|\| !this\._recSink\.rendersItself/.test(traj)) {
        throw new Error('the trajectory recorder renders unconditionally');
    }
});

t('the save panel can still record a trajectory', () => {
    const body = capturePanelBody();
    // FOUR WAYS TO PUT A TRAJECTORY AND A TURN IN ONE FILE, named for what
    // they are and differing in WHO SETS THE LENGTH:
    //   F  frames once, no turning        (the trajectory sets it)
    //   FR frames once, rotation fitted   (the trajectory sets it)
    //   RF a timed turn, frames fitted    (you set it)
    //   R  a timed turn                   (you set it)
    for (const id of ["'F'", "'FR'", "'RF'", "'R'"]) {
        if (!new RegExp("id: " + id + ",").test(body)) {
            throw new Error('no source ' + id);
        }
    }
    if (!/timed: false/.test(body) || !/timed: true/.test(body)) {
        throw new Error('the sources no longer say who sets the length, so the'
            + ' panel cannot know whether Sec means anything');
    }
    // The Record row lists one button per SOURCE, and Frames is the one that
    // came from a separate record button in the controls bar. It has to be
    // gated on there being frames to play: the old button did not gate itself
    // and silently did nothing on a single-frame structure, which is the
    // confusion the panel exists to end.
    if (!/frames\.length > 1/.test(body)) {
        throw new Error('the Frames source is not gated on there being frames'
            + ' to play');
    }
    if (!/sources\.push\(\{ id: 'F',/.test(body)) {
        throw new Error('the panel has no frames source - recording the frames'
            + ' playing through was lost');
    }
    if (!/this\.toggleRecording\(vo\)/.test(body)) {
        throw new Error('the Frames source does not reach toggleRecording()');
    }
    // ...and the other two, each gated on the mode that makes it possible
    if (!/if \(spin\) \{\s*\n\s*sources\.push/.test(body)
        || !/if \(this\.drawMode\) \{/.test(body)) {
        throw new Error('Rotate and Draw are no longer gated on their modes');
    }
    // A TRAJECTORY CAN PLAY WHILE THE VIEW TURNS, and a drawing can build up
    // while it turns. Both recorders could always do it; with one button per
    // source there was no way to ASK for it - whether you got it depended on
    // whether Rotate happened to be on.
    // ...and the combination is what record MEANS when both are on: switching
    // Rotate on with a trajectory loaded is a request to see it turning.
    if (!/const preferred = sources\.find\(\(x\) => x\.id === 'FR'\)/.test(body)) {
        throw new Error('the combination is not the default when both are on');
    }
    // THE COUNT IS FOR A TURN OR A DRAWING. A trajectory has frames of its
    // own, so "Frames: 36" beside a Frames recording said something that is
    // not true of it - it is read off the PICKED source now, not off the list.
    if (!/const pickedId = srcSel \? srcSel\.value/.test(body)
        || !/pickedId === 'R' \|\| pickedId === 'D'/.test(body)) {
        throw new Error('the image count does not follow the picked source');
    }
    // SEC FOLLOWS THE SOURCE TOO. On F and FR the trajectory sets the length -
    // N frames at the chosen rate - and a seconds box there is a number that
    // either does nothing or silently drops frames.
    if (!/const timed = !!src\.timed;/.test(body)) {
        throw new Error('Sec is not gated on who sets the length');
    }
    if (!/show\(rotL, turns\)/.test(body)) {
        throw new Error('the rotation count is not gated on something rotating');
    }
    // ...and every pair is built by the one helper, or one of them splits again
    if (!/const pair = \(labelText, forId, control, tip\)/.test(body)) {
        throw new Error('there is no label-and-field group');
    }
    if (/vRow\.appendChild\(\w+L\); vRow\.appendChild/.test(body)) {
        throw new Error('a label and its field are appended separately again');
    }
    // ...and picking a source must WRITE it, or the description goes on
    // describing whichever source was last recorded - picking F still read
    // "1 turn" off the FR before it.
    if (!/srcSel\.addEventListener\('change', \(\) => \{ syncVideo\(\); commit\(\); \}\)/.test(body)) {
        throw new Error('the picked source is not committed');
    }
    // THE LINE WORKS THE LENGTH OUT rather than repeating the boxes: on F and
    // FR the trajectory sets it and the seconds are derived; on R and RF the
    // seconds set it and the frame count is derived.
    const desc = methodBody('_describeCapture');
    if (!/const led = \(src === 'F' \|\| src === 'FR'\) && nTraj > 1;/.test(desc)) {
        throw new Error('the description does not know who sets the length');
    }
    if (!/model frames fitted/.test(desc)) {
        throw new Error('RF does not say that the trajectory is fitted into it');
    }
    if (/num\('saveFrameCount', 'Frames'/.test(body)) {
        throw new Error('the count is called Frames again, beside a source of'
            + ' the same name that means something else');
    }
    // ONE BUTTON. A row of buttons reading Rotate, Frames, Draw+Rotate is a row
    // of sentences; the choice belongs in a menu beside the other menus.
    if (!/const recBtn = button\('\\u25CF'/.test(body)) {
        throw new Error('the record button is not a single dot');
    }
    // NOTHING THAT MATTERS MOVES. The panel is a grid - name, settings,
    // action - so both buttons live in a column of their own at the right and
    // hold their place whatever is showing between; and the source menu sits
    // beside the format, the two controls that decide which of the others are
    // there at all. Built in the order they were written, the source menu sat
    // AFTER the controls it governs and each button wherever its row's
    // settings left it: picking a source moved the menu you had just used, and
    // the button you were aiming at slid or wrapped.
    if (!/recRow\.insertBefore\(srcBox, vFmtBox \? vFmtBox\.nextSibling : null\)/.test(body)) {
        throw new Error('the source menu is not beside the format');
    }
    // EVERY CONTROL SAYS WHAT IT IS, and every one is the same shape - a
    // caption and a field - which is what makes the columns line up. A bare
    // menu reading "PNG" is only obvious while you already know what the row
    // does.
    for (const cap of ["pair\\('Type', 'saveFormatSelect'", "pair\\('DPI', 'saveDpiInput'",
        "pair\\('Type', 'saveVideoFormat'", "pair\\('Rec', 'saveVideoSource'"]) {
        if (!new RegExp(cap).test(body)) throw new Error('uncaptioned control: ' + cap);
    }
    if (!/recRow\.action\.appendChild\(recBtn\)/.test(body)
        || !/imgRow\.action\.appendChild\(okBtn\)/.test(body)) {
        throw new Error('the buttons are not in the action column');
    }
    if (!/grid-template-columns:auto minmax\(0,1fr\) auto/.test(body)) {
        throw new Error('the panel is not a grid, so the two rows line up only'
            + ' by accident');
    }
    if (!/saveVideoSource/.test(body)) {
        throw new Error('there is no menu for what to record');
    }
    if (!/saveRotationVideo\(Object\.assign/.test(body)
        || !/saveDrawingVideo\(vo\)/.test(body)) {
        throw new Error('a source no longer reaches its recorder');
    }
    // RF IS THE TURN WITH THE FRAMES FITTED IN: the rotation recorder already
    // drives its own frames on a clock, which is what "fit the trajectory into
    // this many seconds" needs, so it plays them rather than a second driver
    // being written.
    if (!/playFrames: src\.id === 'RF'/.test(body)) {
        throw new Error('RF does not play the frames');
    }
    if (!/const nFrames = \(o\.playFrames/.test(src)) {
        throw new Error('the rotation recorder cannot play a trajectory');
    }
    // with nothing recordable the row SAYS so rather than offering a dead button
    // NO ROW WHERE THERE IS NOTHING TO RECORD. A Vid row whose only content
    // is "you cannot" spends a rule, a name and a sentence on an absence; the
    // panel is rebuilt when Rotate or Draw goes on or a trajectory arrives, so
    // the row appears the moment it can do something.
    if (!/const recRow = videoRow \|\| \(!formats\.length/.test(body)) {
        throw new Error('a video row is still built with nothing to record');
    }
    if (/Needs Rotate, Draw or frames/.test(body)) {
        throw new Error('the empty-row sentence is back');
    }
    // ...except where the BROWSER has no recorder, which no amount of clicking
    // will fix and is worth saying
    if (!/No video recorder in this browser/.test(body)) {
        throw new Error('a browser with no recorder is not told so');
    }
    // ...and the buttons live ON the video row, not on one of their own: a row
    // called Record under a row called Video is a second name for one subject,
    // and a line break nobody asked for.
    if (/row\('Record'\)/.test(body)) {
        throw new Error('the record buttons are back on a row of their own');
    }
    if (!/const recRow = videoRow/.test(body)) {
        throw new Error('the record buttons do not join the Video row');
    }
});

// EVERY CONTROL IN THE PANEL IS THE SAME HEIGHT. The numbers were 46x24 at
// 12px, too small to read and - worse - a different weight from the row beside
// them, so with a video row and the still row both up it was not obvious which
// field belonged to which output. Reported directly.
t('the save panel sizes its controls consistently', () => {
    const body = capturePanelBody();
    // ONE HEIGHT, AND IT IS MEASURED RATHER THAN COPIED.
    //
    // This used to be `const H = 28;` under a note saying both pages' buttons
    // were 28 too - true when it was written, and false the moment the
    // notebook's went to 24. A number copied from somewhere else goes stale in
    // silence: the Capture panel's selects stood 4px taller than the Style
    // panel's in a 180px column, which reads as two kinds of control.
    //
    // It is taken off the ANCHOR - the Capture button the panel opens from,
    // visible by definition. Querying for the skin class instead finds
    // #playButton first, and that is display:none whenever there is one frame.
    if (!/const H = \(\(\) => \{/.test(body)) {
        throw new Error('the save panel hardcodes its control height again -'
            + ' it has to measure the page, or it goes stale the next time the'
            + ' buttons beside it change size');
    }
    if (!/anchorEl\s*\?\s*Math\.round\(anchorEl\.getBoundingClientRect\(\)\.height\)/
        .test(body)) {
        throw new Error('the height is not measured off the anchor');
    }
    // ...with a guard, because a hidden element measures zero and a zero-high
    // field is worse than a stale one
    if (!/h >= 16 && h <= 48/.test(body)) {
        throw new Error('the measured height has no sane-range guard');
    }
    // fields built from it, and the buttons too where the page has no skin of
    // its own to lend them
    for (const name of ['FIELD', 'BTN']) {
        const re = new RegExp('const ' + name + ' = `[^`]*height:\\$\\{H\\}px');
        if (!re.test(body)) throw new Error(name + ' is not derived from H');
    }
    // A BUTTON HERE LOOKS LIKE THE BUTTONS BESIDE IT. Save and Turn were the
    // only controls in the viewer with a hand-rolled skin, which is exactly
    // what a button should not have: the class is looked up from the page -
    // .btn.btn-grey.btn-small on index.html, .controlButton in the notebook -
    // and the inline style is the fallback for a page with neither.
    if (!/const button = \(text, title\)/.test(body)) {
        throw new Error('the panel builds its buttons by hand again');
    }
    if (!/'btn btn-grey btn-small', 'controlButton'/.test(body)) {
        throw new Error('the panel no longer borrows the page\'s button skin');
    }
    if (!/if \(skin\) b\.className = skin;/.test(body)) {
        throw new Error('the skin is looked up and then not put on the button');
    }
    for (const label of ["button\\('Save'", "button\\('\\\\u25CF'"]) {
        if (!new RegExp(label).test(body)) {
            throw new Error('a button skipped the shared builder: ' + label);
        }
    }
    if (!/const NUM = FIELD/.test(body)) {
        throw new Error('the number fields are not the same control as the menus');
    }
    if (/const CAP = 'font-size:11px/.test(body)) {
        throw new Error('the panel still has the old cramped field sizing');
    }
});

// No page ships a record button any more; the Save panel is the one way in.
t('no page offers a separate record button', () => {
    for (const f of ['index.html', 'py2Dmol/resources/viewer.html']) {
        const html = readNamed(f);
        if (/id="recordButton"/.test(html)) {
            throw new Error(f + ' still has a record button - two entry points'
                + ' for "make a video" is what made this confusing');
        }
    }
});


};

if (require.main === module) {
    module.exports();
    const { pass, fail } = require('../lib/lifted.js').getCounts();
    console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
    process.exit(fail ? 1 : 0);
}
