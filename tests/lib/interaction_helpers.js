// Shared domain fixture helpers used across multiple tests/interaction/*.js suites.
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, eq } = require('./lifted.js');

const cost=(v,ms)=>{v._lastInkedMs=ms; v._inkedMs=(ms===undefined)?[]:[ms,ms,ms];};

function scFixture() {
    // A pleated trace at a REAL CA-CA spacing: localFrame refuses a step that
    // is not one (it is how it detects a chain break), so a fixture with the
    // wrong stride silently produces no frame and no atoms.
    const coords = [];
    for (let i = 0; i < 6; i++) coords.push([3.3 * i, i % 2 ? 1 : -1, 0]);
    return {
        coords,
        position_types: ['P', 'P', 'P', 'P', 'P', 'P'],
        chains: ['A', 'A', 'A', 'A', 'A', 'A'],
        position_names: ['ALA', 'ALA', 'LEU', 'ALA', 'ALA', 'ALA'],
        residue_numbers: [1, 2, 3, 4, 5, 6],
        sidechains: {
            pos: new Int32Array([2, 2]),
            frameOf: new Int32Array([2, 2]),
            coef: new Float32Array([0.6, 1.2, 0.5, 1.1, 2.3, 1.0]),
            bonds: new Int32Array([0, 1]),          // CB-CG
            toBackbone: new Int32Array([0]),        // CB joins the backbone CA
            names: ['CB', 'CG'],
            elements: ['C', 'C'],
        },
    };
}

function scViewer(show) {
    const v = new Cls();
    v.currentObjectName = 'obj';
    v.objectsData = { obj: show ? { sidechains: new Set(show) } : {} };
    return v;
}

const appSrc = L.app;

const panelBody = (() => {
    // AT EITHER INDENT. It was nested inside setupEventListeners at four
    // spaces; the selection panel is its own file now and it sits at column
    // zero. Its sibling lift() below already tried both, and this did not.
    let a = appSrc.indexOf('\nfunction updateSelectionToolsState() {');
    if (a < 0) a = appSrc.indexOf('    function updateSelectionToolsState() {');
    if (a < 0) throw new Error('updateSelectionToolsState not found in the web app');
    let b = appSrc.indexOf('{', a), d = 0, k = b;
    for (; k < appSrc.length; k++) {
        if (appSrc[k] === '{') d++;
        else if (appSrc[k] === '}') { d--; if (!d) break; }
    }
    // ...and syncSelectionToggles with it: the panel calls it, so lifting one
    // without the other leaves the panel throwing on an undefined function.
    const lift = (name) => {
        // nested (four spaces) or top level - the panel calls both kinds
        let i = appSrc.indexOf('    function ' + name + '(');
        if (i < 0) i = appSrc.indexOf('\nfunction ' + name + '(');
        if (i < 0) throw new Error(name + ' not found in src/app/');
        let j = appSrc.indexOf('{', i), dd = 0, kk = j;
        for (; kk < appSrc.length; kk++) {
            if (appSrc[kk] === '{') dd++;
            else if (appSrc[kk] === '}') { dd--; if (!dd) break; }
        }
        return appSrc.slice(i, kk + 1);
    };
    // 🔴 AND THE CONSTANT setSelectionPair READS, which is not a function and
    // so is not lifted by shape. The side-chain row is three buttons now and
    // SIDECHAIN_MODE_BUTTONS is the one place that says which is which - the
    // sync that lights a button and the handler that presses one both read it,
    // which is what stops them disagreeing about `plate`. Left out, every
    // panel test throws `SIDECHAIN_MODE_BUTTONS is not defined` at the first
    // sync, which is a harness fault wearing a product fault's clothes.
    const constLine = (name) => {
        const i = appSrc.indexOf('const ' + name + ' = ');
        if (i < 0) throw new Error(name + ' not found in src/app/');
        return appSrc.slice(i, appSrc.indexOf(';', i) + 1);
    };
    return constLine('SIDECHAIN_MODE_BUTTONS') + '\n'
        + appSrc.slice(a, k + 1) + '\n' + lift('syncSelectionToggles')
        + '\n' + lift('setSelectionPair')
        // ...and the two the toggles read: which of them is a ligand row, and
        // how much of it is drawn
        + '\n' + lift('ligandRowPositions') + '\n' + lift('visibleState')
        + '\n' + lift('syncSseSelect')
        // ...and the Align row, which the panel now syncs alongside Contact
        + '\n' + lift('syncAlignRow');
})();

const SEL_HOST = 'const selectionHost = { renderer: () => viewerApi && viewerApi.renderer,'
    + ' setStatus: (m) => { if (typeof setStatus === "function") setStatus(m); },'
    + ' root: null };\n'
    // ...AND THE PANEL IS FOUND THROUGH ITS VIEWER'S ROOT NOW, not through the
    // document. `byId` falls back to the document when no root was named, which
    // is what these fixtures are: one panel, in a fake document of their own.
    + 'const byId = (id) => document.getElementById(id);\n';

function pairNode(n = 2) {
    const mk = () => {
        const b = { on: false, hidden: null, attrs: {} };
        b.classList = { toggle: (c, v) => { if (c === 'is-on') b.on = !!v; } };
        b.setAttribute = (k, v) => { b.attrs[k] = v; };
        return b;
    };
    const btns = []; for (let k = 0; k < n; k++) btns.push(mk());
    const node = { hidden: null, buttons: btns,
        querySelectorAll: () => btns, addEventListener() {} };
    Object.defineProperty(node, 'checked', { get: () => btns[0].on });
    Object.defineProperty(node, 'indeterminate',
        { get: () => !btns.some((b) => b.on) });
    Object.defineProperty(node, 'mode', { get: () => btns.findIndex((b) => b.on) });
    // the pair hides itself, where the switch hid the label around it
    node.label = node;
    return node;
}

function panelRun(selection, sidechained = new Set(), hasContact = false, types = null,
    shown = null, ligEls = new Set(), visible = null, sse = null, basesOff = null,
    scMap = null, style = 'cartoon', colorMode = 'auto', align = null) {
    const nodes = {
        selectionTools: { classList: { toggle(c, on) { this._on = on; } } },
        selectionPanel: { hidden: null },
        selectionPanelCount: { textContent: null, title: null },
        contactRow: { hidden: null },
        // ALIGN: a row, and a dropdown whose options come and go with what is
        // possible - "all to this" needs a second object, "undo" needs
        // something already moved
        alignRow: { hidden: null },
        alignSelect: { options: [{ value: '', hidden: true }, { value: 'all', hidden: null },
            { value: 'visible', hidden: null }, { value: 'none', hidden: null }],
        opt(v) { return this.options.find((o) => o.value === v); } },
        clearAllResidues: { disabled: null },
        elementsShowToggle: (() => {
            const label = { hidden: null };
            return { checked: false, indeterminate: false, hidden: null,
                closest: () => label, label };
        })(),
        mainchainPair: pairNode(),
        // the three-way row, and its Plate button under the id the panel hides
        // it by - the same object, so a hide is observable from either side
        ...(() => { const p3 = pairNode(3);
            return { sidechainPair: p3, sidechainPlateButton: p3.buttons[2] }; })(),
        contactAddButton: { hidden: null },
        contactDeleteButton: { hidden: null },
        contactColorButton: { hidden: null, parentElement: { hidden: null } },
        contactWidthSlider: { hidden: null, value: null },
        // the row carries a name and a swatch as well as its controls, and
        // both change when the only thing left on it is a ligand's elements
        mainchainRow: { hidden: null },
        selActionDivider: { hidden: null },
        sidechainRow: (() => {
            const label = { textContent: 'Side chains' };
            const swatch = { hidden: null };
            return { hidden: null, label, swatch,
                querySelector: (sel) => (sel.indexOf('label') >= 0 ? label
                    : (sel.indexOf('color-wrap') >= 0 ? swatch : null)) };
        })(),
        selSsSelect: (() => {
            const opts = { dssp: { textContent: 'DSSP' } };
            // ...and the class that says a state was FORCED rather than
            // assigned, which is the only difference left on the face
            const cls = new Set();
            return { hidden: null, disabled: null, value: '', title: '', opts,
                cls,
                classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) },
                querySelector: (q) => {
                    const m = /option\[value="([^"]+)"\]/.exec(q);
                    return m ? opts[m[1]] || null : null;
                } };
        })(),
    };
    const doc = { getElementById: (id) => nodes[id] || null };
    // eslint-disable-next-line no-new-func
    // the two label refreshers it calls at the end are covered by their own
    // tests; here they only need to exist
    // findContact is defined next to the panel function in src/app/; the panel
    // asks it whether the pair already has a contact, to choose Add or Remove
    const f = new Function('document', 'getActiveSelection', 'viewerApi',
        'findContact', 'contactSlots',
        SEL_HOST + panelBody + '; return updateSelectionToolsState;')(
        doc, () => selection,
        { renderer: {
            hasSidechainsFor: (p2) => p2.some((i) => sidechained.has(i)),
            // a ligand atom owns its own element, with no side chain anywhere
            hasElementsFor: (p2) => p2.some((i) => sidechained.has(i) || ligEls.has(i)),
            elementOwners: () => new Set([...sidechained, ...ligEls]),
            hasBasesFor: (p2) => !!types && p2.some((i) => types[i] === 'D' || types[i] === 'R'),
            hasSseFor: (p2) => (types ? p2.some((i) => types[i] === 'P') : true),
            // the SSE control is offered where something is DRAWN from the
            // assignment: the cartoon's ribbon, or the SS colour mode
            style,
            colorMode,
            // 'none' = nothing forced, which is what a structure nobody has
            // touched reads; '' = the selection disagrees
            forcedSseFor: () => (sse ? sse.forced : 'none'),
            assignedSseFor: () => (sse ? (sse.assigned || '') : ''),
            sidechainOwners: () => sidechained,
            // the appended atoms, keyed to the residue each hangs off - the
            // renderer builds this when side chains are materialised
            sidechainMap: scMap,
            positionTypes: types || [],
            // null = everything is drawn, which is what the Show switch on a
            // ligand row reads
            visiblePositions: visible,
            currentObjectName: 'obj',
            // `shown` is what the OBJECT has switched on - obj.sidechains -
            // while `sidechained` is what the structure HAS. The panel reads
            // both, and the side-chain mode is the first of the two.
            // `basesOff` is an empty base set - the object saying "no plates
            // here", which is how a nucleotide with nothing drawn is expressed
            objectsData: Object.assign(
                { obj: Object.assign({}, shown ? { sidechains: shown } : {},
                    basesOff ? { bases: new Set() } : {}) },
                // a SECOND object, when the test is about the Align row: with
                // one structure loaded there is nothing to align it to
                (align && align.objects > 1) ? { other: { frames: [{}] } } : {}),
            anyAlignment: () => !!(align && align.aligned),
        } },
        // a usable shape, not a bare {}: the panel reads the contact's stored
        // weight to load the width slider
        () => (hasContact ? { obj: { contacts: [['A', 1, 'B', 2, 1.5]] }, i: 0 } : null),
        // the chain form keeps its weight at 4 and colour at 5; the bare-index
        // form at 2 and 3 - see contactSlots in src/app/
        (c) => ((typeof c[0] === 'number' && typeof c[1] === 'number')
            ? { w: 2, col: 3 } : { w: 4, col: 5 }));
    // querySelectorAll on the tools group: the enable/disable sweep
    nodes.selectionTools.querySelectorAll = () => [];
    global.window = global.window || {};
    global.window.refreshSelectionSwatches = () => {};
    // THE ALIGNER IS A SEPARATE SCRIPT and the notebook build does not carry
    // it. The row is offered only where it is loaded, so the mock says so.
    if (align && align.loaded !== false) global.window.Align = { MIN_CHAIN: 15 };
    else delete global.window.Align;
    f();
    return nodes;
}

const nearly = (a, b) => Math.abs(a - b) < 1e-6;

function haloCtx() {
    const ops = [];
    const c = {
        ops, save() { ops.push(['save']); }, restore() { ops.push(['restore']); },
        beginPath() { ops.push(['begin']); },
        moveTo(x, y) { ops.push(['move', x, y]); },
        lineTo(x, y) { ops.push(['line', x, y]); },
        arc(x, y, r) { ops.push(['arc', x, y, r]); },
        stroke() { ops.push(['stroke', c.lineWidth, c.strokeStyle]); },
        fill() { ops.push(['fill', c.fillStyle]); },
        lineJoin: '', lineCap: '', lineWidth: 0, strokeStyle: '', fillStyle: '',
    };
    return c;
}

function haloViewer(sel, n = 8, chains = null) {
    const v = new Cls();
    v.screenFrameId = 7;
    v.screenX = new Float64Array(n); v.screenY = new Float64Array(n);
    v.screenRadius = new Float64Array(n); v.screenValid = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        v.screenX[i] = 10 * i; v.screenY[i] = 5; v.screenRadius[i] = 3;
        v.screenValid[i] = 7;
    }
    v.chains = chains || new Array(n).fill('A');
    v.residueSelection = new Set(sel);
    v.sidechainMap = null;
    return v;
}

function haloEdges(ctx, v) {
    const at = (x, y) => {
        for (let i = 0; i < v.screenX.length; i++) {
            if (Math.abs(v.screenX[i] - x) < 0.05 && Math.abs(v.screenY[i] - y) < 0.05) return i;
        }
        return -1;
    };
    const out = []; let cur = null;
    for (const o of ctx.ops) {
        if (o[0] === 'move') cur = at(o[1], o[2]);
        else if (o[0] === 'line' && cur >= 0) out.push([cur, at(o[1], o[2])]);
    }
    return out;
}

function clipViewer(pts) {
    const v = new Cls();
    v.coords = pts.map(([x, y, z]) => ({ x, y, z }));
    v.rotatedCoords = pts.map(([x, y, z]) => ({ x, y, z }));
    v._rotPending = false;
    v.render = () => {};
    return v;
}

const contactBody = (() => {
    // ...at either indent, for the same reason as panelBody above: these moved
    // from inside setupEventListeners to the top of src/parts/selectpanel.js.
    const find = (four) => {
        const flat = '\n' + four.replace(/^ {4}/, '');
        const i = appSrc.indexOf(flat);
        return i >= 0 ? i + 1 : appSrc.indexOf(four);
    };
    const a = find('    const contactKeyOf = ');
    const b = find('    // SIDE CHAINS, per residue.');
    if (a < 0 || b < 0) throw new Error('contact helpers not found in the web app');
    return appSrc.slice(a, b);
})();

function contactApi(objectsData) {
    const renderer = {
        currentObjectName: 'obj', objectsData,
        chains: ['A', 'A', 'A', 'B', 'B'],
        residueNumbers: [10, 11, 12, 20, 21],
        _invalidateSegmentCache() { this._inv = true; },
        // the panel reloads through reloadDrawn now, which keeps a merge up
        reloadDrawn() { this._loaded = (this._loaded || 0) + 1; },
        currentFrame: 0,
        render() { this._rendered = (this._rendered || 0) + 1; },
    };
    // eslint-disable-next-line no-new-func
    const f = new Function('viewerApi', 'window', 'setStatus',
        SEL_HOST + contactBody + '; return { addSelectionContact, removeSelectionContact,'
        + ' setSelectionContactColor, setSelectionContactWidth, findContact,'
        + ' contactOwnerOf };'
    )({ renderer }, {}, (msg) => { renderer._status = msg; });
    return { ...f, renderer };
}

function baseViewer(types) {
    const v = new Cls();
    v.currentObjectName = 'obj';
    v.objectsData = { obj: {} };
    v.positionTypes = types;
    // 🔴 AND THE TWO THINGS setBasesFor CALLS WHEN IT CHANGES SOMETHING. A
    // plate is a FACE - a rung of the nucleic ribbon, built in the capture -
    // so turning the bases off has to drop the mesh that still has them, and
    // the verb says so itself rather than leaving it to whoever called it.
    // Counted rather than stubbed away: a change that stops invalidating is
    // the 1YNE fault back (hide, plate, hide, and the hairpin comes back as
    // two spheres and some stray lines), so the tests below assert it happened.
    v.invalidated = 0; v.reloaded = 0;
    v._invalidateSegmentCache = function () { this.invalidated++; };
    v.reloadDrawn = function () { this.reloaded++; };
    return v;
}

function mergeViewer() {
    const v = new Cls();
    v.objectsData = {
        A: {
            // bonds live on the OBJECT, which is where setCoords persists them
            // and where the frame load has always read them from
            bonds: [[1, 2]],
            frames: [{
                coords: [[0, 0, 0], [1, 0, 0], [2, 0, 0]],
                chains: ['A', 'A', 'A'],
                position_types: ['P', 'P', 'L'],
                position_names: ['ALA', 'GLY', 'HEM'],
                residue_numbers: [1, 2, 900],
                plddts: [10, 20, 30]
            }]
        },
        B: {
            // THE TIMELINE IS ON POSITION 1 (below), which is B's second frame
            // and A's only one - A has one frame and holds it. This used to be
            // spelled as a saved `viewerState.currentFrame` of B's own, and
            // that is no longer read: every drawn object resolves the ONE
            // position through its own policy. See _frameForObject.
            viewerState: {},
            bonds: [[0, 1]],
            frames: [
                { coords: [[9, 9, 9]], chains: ['Z'] },
                {
                    coords: [[5, 0, 0], [6, 0, 0]],
                    chains: ['B', 'B'],
                    // ONE SHORT - the case that shifts everything after it.
                    // A field that is simply absent is easy; a field that is
                    // present and the wrong length is the one that slides
                    // every later position onto the wrong residue.
                    plddts: [70]
                }
            ]
        }
    };
    v.currentObjectName = 'A';
    v.currentFrame = 1;
    return v;
}

function shownViewer() {
    const v = mergeViewer();
    v.multiState = { enabled: false, sourceIdMap: null, sourceNames: null,
        sourceOffsets: null, autoColor: null };
    v.shownObjects = null;
    v.loaded = [];
    // ...and the coordinate array with it, because everything that translates
    // an index checks its length against the source map
    v._loadDataIntoRenderer = function (d) {
        this.loaded.push(d);
        this.coords = new Array(d.coords.length).fill(0);
    };
    v._loadFrameData = function (f) {
        // ...RESOLVING THE POSITION IT IS HANDED, exactly as the shipped one
        // does: a caller passes a TIMELINE position and this object may be
        // shorter than the timeline. Through the prototype's own translation,
        // never a second copy of the rule.
        const at = this._frameForObject(this.currentObjectName, f);
        this.loaded.push({ single: at });
        const o = this.objectsData[this.currentObjectName];
        const fr = o && o.frames && o.frames[Math.max(0, at | 0)];
        this.coords = new Array((fr && fr.coords.length) || 0).fill(0);
    };
    v._invalidateSegmentCache = function () { this.segCleared = true; };
    v._framedObjects = new Set();
    v._loadedKey = null;
    v._arrayKey = function () {
        return this.drawnObjects().join(',') + '#' + this.currentFrame;
    };
    v._noteArrayLoaded = function () { this._loadedKey = this._arrayKey(); };
    v.screenFrameId = 0;
    v._invalidateScreenProjection = function () {
        this.screenFrameId++; this._pickPending = null;
    };
    // the PAE panel is asked again whenever the drawn set changes
    v._syncPaeToDrawn = function () { this.paeSynced = (this.paeSynced || 0) + 1; };
    v._invalidateShadowCache = function () { this.shadowCleared = true; };
    v._exitOverlayMode = function () { this.exitedOverlay = true;
        this.overlayState.enabled = false; };
    v.clearResidueSelection = function () {
        this.selectionCleared = true; this.residueSelection = null;
    };
    v.render = function () { this.rendered = (this.rendered || 0) + 1; };
    // EDITS WRITE, REBUILDS COMPOSE. setVisibility is the edit path: it takes
    // the patch, files it under the object(s) it describes, and the rebuild
    // composes the live mask back out of those records - it does NOT push a
    // patch of its own, which is what used to erase the PAE boxes.
    v.setVisibility = function (patch) {
        this.visibilityModel = {
            positions: new Set(patch.positions || []),
            chains: new Set(patch.chains || []),
            heatmapBoxes: (patch.heatmapBoxes || []).map((b) => ({ ...b })),
            visibilityMode: patch.visibilityMode || 'default'
        };
        this._saveVisibilityToObjects();
        this._composeAndApplyMask(true);
    };
    v.visibilityModel = { positions: new Set(), chains: new Set(), heatmapBoxes: [],
        visibilityMode: 'default' };
    // ...and what the tests read: the composed answer, with null spelled out
    // as "everything", which is what null means.
    Object.defineProperty(v, 'mask', {
        get() {
            const total = this.coords ? this.coords.length : 0;
            let pos = this.visiblePositions;
            if (!pos) { pos = new Set(); for (let i = 0; i < total; i++) pos.add(i); }
            return { positions: pos, chains: new Set(),
                heatmapBoxes: (this.visibilityModel || {}).heatmapBoxes || [],
                visibilityMode: this.visiblePositions ? 'explicit' : 'default' };
        },
        set() { /* the composed mask is derived; nothing writes it */ },
        configurable: true,
    });
    v.overlayState = { enabled: false, frameIdMap: null };
    v.viewerState = { zoom: 1, center: null, extent: null };
    // TWO OBJECTS ARE LOADED, and one of them is on screen - the resting
    // state. Tests that want the merge ask for it, the way the user does.
    return v;
}

function mergedViewer() {
    const v = shownViewer();
    v.setShownObjects(['A', 'B']);
    v.loaded = [];
    v.mask = null;
    return v;
}

module.exports = {
    cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer,
};
