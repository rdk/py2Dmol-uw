// Comprehensive tests for Viewer state, Object API, updateFrameInPlace, session camera reset,
// and TEST-1 mutation guards against the staged embed bundle and src/app/session.js.
//
//   node tests/viewer_state.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.dirname(__dirname);
const BUNDLE_PATH = path.join(ROOT, 'py2Dmol', 'resources', 'bundles', 'py2Dmol.embed.min.js');
assert(fs.existsSync(BUNDLE_PATH), `missing staged bundle: ${BUNDLE_PATH}`);

function mkCif(nResidues, chain = 'A', offsetX = 0) {
    const lines = [
        'data_TEST',
        '#',
        'loop_',
        '_entity_poly_seq.entity_id',
        '_entity_poly_seq.num',
        '_entity_poly_seq.mon_id',
    ];
    for (let i = 1; i <= nResidues; i++) {
        lines.push(`1 ${i} LYS`);
    }
    lines.push('#', 'loop_');
    lines.push(
        '_atom_site.group_PDB', '_atom_site.id', '_atom_site.type_symbol', '_atom_site.label_atom_id',
        '_atom_site.label_alt_id', '_atom_site.label_comp_id', '_atom_site.label_asym_id',
        '_atom_site.label_entity_id', '_atom_site.label_seq_id', '_atom_site.pdbx_PDB_ins_code',
        '_atom_site.Cartn_x', '_atom_site.Cartn_y', '_atom_site.Cartn_z',
        '_atom_site.occupancy', '_atom_site.B_iso_or_equiv', '_atom_site.auth_seq_id',
        '_atom_site.auth_comp_id', '_atom_site.auth_asym_id', '_atom_site.auth_atom_id',
        '_atom_site.pdbx_PDB_model_num'
    );
    let serial = 1;
    for (let i = 0; i < nResidues; i++) {
        const seq = i + 1;
        const x = offsetX + i * 3.8;
        const y = (i % 2) * 1.2;
        const z = (i % 3) * 0.7;
        const add = (el, nm, ax, ay, az) => {
            lines.push(`ATOM ${serial++} ${el} ${nm} . LYS ${chain} 1 ${seq} ? ${ax.toFixed(3)} ${ay.toFixed(3)} ${az.toFixed(3)} 1.00 85.00 ${seq} LYS ${chain} ${nm} 1`);
        };
        add('N', 'N', x - 1.2, y, z);
        add('C', 'CA', x, y, z);
        add('C', 'C', x + 1.2, y + 0.5, z);
        add('O', 'O', x + 1.2, y + 1.6, z);
        add('C', 'CB', x, y + 1.4, z + 0.4);
    }
    lines.push('#');
    return lines.join('\n');
}

function mkFrame(nResidues, chain = 'A', offsetX = 0) {
    const coords = [];
    const chains = [];
    const residue_numbers = [];
    const position_names = [];
    const position_types = [];
    const plddts = [];
    for (let i = 0; i < nResidues; i++) {
        coords.push([offsetX + i * 3.8, (i % 2) * 1.2, 0]);
        chains.push(chain);
        residue_numbers.push(i + 1);
        position_names.push('LYS');
        position_types.push('P');
        plddts.push(80 + (i % 15));
    }
    return { coords, chains, residue_numbers, position_names, position_types, plddts };
}

function createSandbox() {
    let nowMs = 1000;
    const rafQueue = [];
    let rafIdSeq = 0;
    const elementsById = new Map();
    const winListeners = new Map();

    const addListenerTo = (map, ev, fn) => {
        if (!map.has(ev)) map.set(ev, new Set());
        map.get(ev).add(fn);
    };
    const removeListenerFrom = (map, ev, fn) => {
        if (map.has(ev)) map.get(ev).delete(fn);
    };
    const emitTo = (map, ev, payload) => {
        const set = map.get(ev);
        if (!set) return;
        for (const fn of Array.from(set)) fn(payload);
    };

    const mkCtx = (canvas) => ({
        canvas,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        scale() {}, clearRect() {}, fillRect() {}, save() {}, restore() {},
        setTransform() {}, drawImage() {}, beginPath() {}, moveTo() {}, lineTo() {},
        stroke() {}, fill() {}, arc() {}, closePath() {}, rect() {}, clip() {},
        arcTo() {}, fillText() {}, measureText: () => ({ width: 10 }),
    });

    const mkNode = (tag, id) => {
        const ls = new Map();
        const node = {
            id: id || '',
            tagName: String(tag || 'DIV').toUpperCase(),
            clientWidth: 400,
            clientHeight: 300,
            width: 400,
            height: 300,
            style: {},
            children: [],
            isConnected: true,
            _innerHTML: '',
            get innerHTML() { return this._innerHTML; },
            set innerHTML(v) { this._innerHTML = v; if (!v) this.children = []; },
            _ctx: null,
            getContext(kind) {
                if (kind !== '2d') return null;
                if (!this._ctx) this._ctx = mkCtx(this);
                return this._ctx;
            },
            appendChild(c) { this.children.push(c); if (c) c.parentElement = this; return c; },
            removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) this.children.splice(idx, 1); },
            attrs: Object.create(null),
            setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
            removeAttribute(k) { delete this.attrs[k]; },
            hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
            addEventListener(ev, fn) { addListenerTo(ls, ev, fn); },
            removeEventListener(ev, fn) { removeListenerFrom(ls, ev, fn); },
            dispatch(ev, payload) { emitTo(ls, ev, payload); },
            querySelector(sel) {
                if (sel === '[data-py2dmol-canvas]') return this.children.find((c) => c && c.hasAttribute && c.hasAttribute('data-py2dmol-canvas')) || null;
                if (sel === '#canvas') return this.children.find((c) => c && c.id === 'canvas') || null;
                return null;
            },
            querySelectorAll() { return []; },
            closest() { return null; },
            getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; },
        };
        return node;
    };

    const sb = {
        Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
        Float32Array, Float64Array, ArrayBuffer, DataView,
        Map, Set, WeakMap, WeakSet, WeakRef: typeof WeakRef === 'function' ? WeakRef : undefined,
        Math, Number, String, Boolean, Array, Object, Promise, Error, TypeError, RangeError, RegExp, JSON,
        TextDecoder, setTimeout, clearTimeout,
        console: { log() {}, warn() {}, error(...a) { console.error('[sb]', ...a); } },
        performance: { now: () => nowMs },
        navigator: {},
        Event: function (name) { this.type = name || ''; this.name = name || ''; },
        CustomEvent: function (name, init) { this.type = name || ''; this.detail = init && init.detail; },
        requestAnimationFrame(fn) {
            const id = ++rafIdSeq;
            rafQueue.push({ id, fn });
            return id;
        },
        cancelAnimationFrame(id) {
            const idx = rafQueue.findIndex((r) => r.id === id);
            if (idx >= 0) rafQueue.splice(idx, 1);
        },
        addEventListener(ev, fn) { addListenerTo(winListeners, ev, fn); },
        removeEventListener(ev, fn) { removeListenerFrom(winListeners, ev, fn); },
        dispatchEvent(ev) { emitTo(winListeners, ev && (ev.type || ev.name), ev); },
        emitWindowEvent(evName, payload) { emitTo(winListeners, evName, payload); },
        document: {
            createElement: (tag) => mkNode(tag),
            addEventListener() {},
            removeEventListener() {},
            dispatchEvent() {},
            querySelector: () => null,
            querySelectorAll: () => [],
            getElementById: (id) => elementsById.get(id) || null,
            body: mkNode('body'),
            head: mkNode('head'),
            currentScript: { src: '' },
        },
        registerEl(id) {
            const el = mkNode('div', id);
            elementsById.set(id, el);
            return el;
        },
        setNow(ms) { nowMs = ms; },
        rafCount: () => rafQueue.length,
        flushRaf() {
            for (let pass = 0; pass < 16 && rafQueue.length > 0; pass++) {
                const copy = rafQueue.splice(0);
                for (const item of copy) item.fn(nowMs);
            }
        },
    };
    sb.window = sb;
    sb.self = sb;
    sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(BUNDLE_PATH, 'utf8'), sb, { filename: 'py2Dmol.embed.min.js' });
    return sb;
}

const sb = createSandbox();
const py2Dmol = sb.window.py2Dmol;

// 1. VIEW-1 + VIEW-2 + VIEW-3 + VIEW-4 + TEST-1: multi-object opacity, clearContacts, setActiveObject, getViewCenter
{
    const el = sb.registerEl('host_main');
    const v = py2Dmol.show(el, mkCif(2), { controls: false });
    v.clearAllObjects();
    v.addObject('A');
    v.addFrame(mkFrame(4, 'A', 0), 'A');
    v.addObject('B');
    v.addFrame(mkFrame(4, 'B', 30), 'B');
    v.addFrame(mkFrame(4, 'B', 32), 'B');
    v.setShownObjects(['A', 'B'], true);
    v.setObjectOpacity({ '1': 0.3 }, 'B');

    // Initial offset of B is 4 -> B[1] is drawn at 5
    const op0 = v.drawnOpacity();
    assert(op0 && op0.get(5) === 0.3 && op0.size === 1, 'VIEW-1 setup: B[1] mapped to merged index 5');

    // Growing A from 4 -> 8 residues moves B's sourceOffset from 4 to 8 without bumping _opacityVersion
    v.updateFrameInPlace(mkFrame(8, 'A', 0), { objectName: 'A', frameIndex: 0, skipRender: true });
    const opShifted = v.drawnOpacity();
    assert(opShifted && opShifted.get(9) === 0.3 && !opShifted.has(5),
        `VIEW-1: drawnOpacity must invalidate on sourceOffsets/posCount shift (got keys ${opShifted ? [...opShifted.keys()] : []})`);

    // Shrinking A back to 4 returns B's opacity to index 5
    v.updateFrameInPlace(mkFrame(4, 'A', 0), { objectName: 'A', frameIndex: 0, skipRender: true });
    assert.strictEqual(v.drawnOpacity().get(5), 0.3, 'VIEW-1: shrinking A updates B offset back to 5');

    // VIEW-4: defensive copies on setObjectOpacity & setContacts
    const callerOp = { '0': 0.25 };
    v.setObjectOpacity(callerOp, 'A');
    callerOp['1'] = 0.1;
    assert.strictEqual(v.opacityOf(1), 1, 'VIEW-4: mutating caller opacity map must not leak into renderer');
    v.setObjectOpacity(null, 'A');

    const innerTuple = [0, 1, 1.0];
    const callerContacts = [innerTuple];
    v.setContacts(callerContacts, 'A');
    callerContacts.push([1, 2, 1.0]);
    innerTuple[2] = 0.25;
    assert.strictEqual(v.objectsData['A'].contacts.length, 1, 'VIEW-4: mutating caller contacts array must not leak');
    assert.strictEqual(v.objectsData['A'].contacts[0][2], 1.0, 'VIEW-4: mutating caller contact tuple must not leak');
    const crossEndA = { object: 'A', residues: [1] };
    const crossTuple = [crossEndA, { object: 'B', residues: [1] }, 0.8];
    v.setContacts([crossTuple]);
    crossTuple[2] = 0.1;
    crossEndA.residues.push(99);
    assert.strictEqual(v.crossContacts[0][2], 0.8, 'VIEW-4: mutating caller cross-contact tuple must not leak');
    assert.deepStrictEqual(v.crossContacts[0][0].residues, [1], 'VIEW-4: mutating caller cross-contact selector must not leak');
    v.clearContacts(undefined, { skipRender: true, keepObjects: true });

    // VIEW-2: clearContacts with skipRender still invalidates and reloads segments so removed contacts disappear
    v.setActiveObject('A', { frame: 0, skipRender: true });
    assert(v.segmentIndices.some((s) => s.type === 'C'), 'VIEW-2 setup: contact segment present');
    v.clearContacts('A', { skipRender: true });
    assert(!v.segmentIndices.some((s) => s.type === 'C'), 'VIEW-2: clearContacts(skipRender) must rebuild segments');

    // VIEW-3: setActiveObject({ frame, skipRender: true }) advances frame on same object and suppresses rAFs
    sb.flushRaf();
    assert.strictEqual(v.setActiveObject('B', { frame: 0, skipRender: true }), true);
    assert.strictEqual(sb.rafCount(), 0, 'VIEW-3: setActiveObject across objects with skipRender schedules 0 rAFs');
    assert.strictEqual(v.setActiveObject('B', { frame: 1, skipRender: true }), true);
    assert.strictEqual(v.currentFrame, 1, 'VIEW-3: setActiveObject on already-active object honors opts.frame');
    assert.strictEqual(sb.rafCount(), 0, 'VIEW-3: setActiveObject on same object with skipRender schedules 0 rAFs');

    // VIEW-4: getViewCenter returns fresh copies, honors named object, returns null for unknown
    v.viewerState.center = { x: 1, y: 2, z: 3 };
    const vcCopy = v.getViewCenter();
    vcCopy.x += 1000;
    assert.strictEqual(v.viewerState.center.x, 1, 'VIEW-4: mutating getViewCenter() result must not move camera');
    assert.strictEqual(v.getViewCenter('no-such-object'), null, 'VIEW-4: getViewCenter(missing) returns null');
    const vcB = v.getViewCenter('B');
    assert(vcB && vcB.x > 25, `VIEW-4: getViewCenter('B') returns B centroid regardless of viewerState.center, got ${JSON.stringify(vcB)}`);
    assert.strictEqual(v.viewerState.center.x, 1, 'VIEW-4: getViewCenter("B") does not touch viewerState.center');

    // TEST-1: removeObject on active object switches cleanly and honors skipRender
    v.setShownObjects(['A', 'B'], true);
    v.setObjectOpacity({ '0': 0.5 }, 'B');
    sb.flushRaf();
    assert.strictEqual(v.removeObject('B', { skipRender: true }), true);
    assert.strictEqual(sb.rafCount(), 0, 'VIEW-3/TEST-1: removeObject(active, { skipRender }) schedules 0 rAFs');
    assert.strictEqual(v.getActiveObjectName(), 'A', 'TEST-1: removing active object switches to remaining partner');
    assert.strictEqual(v.drawnOpacity(), null, 'TEST-1: removeObject drops removed object opacity');
    assert.strictEqual(v.setStyleForObject('missing', 'tube'), false, 'TEST-1: setStyleForObject rejects unknown object');

    v.dispose();
}

// 2. VIEW-5 + VIEW-6: Object.prototype keys isolated across viewers, chain __proto__, element ID __proto__, post-dispose safety
{
    const el1 = sb.registerEl('host_proto_1');
    const el2 = sb.registerEl('host_proto_2');
    const cif10 = mkCif(10, '__proto__', 0);
    const cif4 = mkCif(4, 'A', 50);

    const v1 = py2Dmol.show(el1, cif10, { name: 'constructor', controls: false });
    const v2 = py2Dmol.show(el2, cif4, { name: 'constructor', controls: false });

    assert.strictEqual(({}).frames, undefined, 'VIEW-5: Object.prototype.frames not polluted');
    assert.strictEqual(Object.frames, undefined, 'VIEW-5: Object.frames not polluted');
    assert.strictEqual(v1.coords.length, 10);
    assert.strictEqual(v2.coords.length, 4, 'VIEW-5: second viewer named "constructor" does not inherit first viewer structure');
    for (const protoKey of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
        v2.addObject(protoKey);
        v2.addFrame(mkFrame(2, 'A'), protoKey);
        assert.strictEqual(v2.hasObject(protoKey), true, `VIEW-5: hasObject(${protoKey})`);
        assert(v2.getObjectNames().includes(protoKey), `VIEW-5: getObjectNames includes ${protoKey}`);
        assert.strictEqual(v2.setStyleForObject(protoKey, 'tube'), true);
    }
    assert.strictEqual(({}).style, undefined, 'VIEW-5: setStyleForObject("__proto__") must not pollute Object.prototype');
    assert.strictEqual(v2.setStyleForObject('__proto__', 'invalid_style'), false);
    for (const protoKey of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
        assert.strictEqual(v2.removeObject(protoKey, { skipRender: true }), true);
        assert.strictEqual(v2.hasObject(protoKey), false);
    }

    // Chain named '__proto__' accepts color safely
    v1.setColor('#ff2211', { chain: '__proto__' });
    assert(v1.objectsData['constructor'].color.value.chain['__proto__'] === '#ff2211',
        'VIEW-5: chain named "__proto__" stored cleanly');
    assert.strictEqual(({}).color, undefined);

    // Element id '__proto__' must not alter Object.prototype of window.py2dmol_viewers
    const elProtoId = sb.registerEl('__proto__');
    const vp = py2Dmol.show(elProtoId, cif4, { controls: false });
    assert.strictEqual(Object.prototype.renderer, undefined, 'VIEW-5: element id __proto__ must not pollute Object.prototype');
    vp.dispose();

    // VIEW-6: clearObjectColors clears frame-level colors; dispose() releases structure data & guards post-dispose calls
    v1.addFrame(Object.assign(mkFrame(4, 'A'), { color: { type: 'literal', value: '#123456' } }), 'constructor');
    assert.strictEqual(v1.clearObjectColors('constructor'), true, 'VIEW-6: clearObjectColors clears frame-level color');
    assert.strictEqual(v1.objectsData['constructor'].frames[1].color, undefined);

    v1.dispose();
    assert.strictEqual(v1.hasObject('constructor'), false, 'VIEW-6: dispose() clears objectsData');
    assert.deepStrictEqual(v1.getObjectNames(), []);
    v1.addObject('after_dispose');
    assert.strictEqual(v1.hasObject('after_dispose'), false, 'VIEW-6: addObject after dispose is a no-op');
    v2.dispose();
}

// 3. VIEW-7: fast pointer drag delta (<4ms) no longer under-reads inertia by 4x
{
    const el = sb.registerEl('host_drag');
    const v = py2Dmol.show(el, mkCif(6), { controls: false, rotate: false });
    v._inertiaAllowed = () => true;
    v.spinVelocityX = 0;
    v.spinVelocityY = 0;
    sb.setNow(1000);
    v.canvas.dispatch('mousedown', {
        button: 0, clientX: 100, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(1001); // 1ms frame step
    sb.emitWindowEvent('mousemove', { clientX: 102, clientY: 100, shiftKey: false, buttons: 1, target: v.canvas });
    sb.emitWindowEvent('mouseup', { clientX: 102, clientY: 100, target: v.canvas });
    // Old Math.max(4, 1) gave 0.5 * (2 / 4 * 20) = 5; fixed Math.max(0.5, 1) gives 0.5 * (2 / 1 * 20) = 20
    assert(v.spinVelocityX >= 15, `VIEW-7: expected 1ms drag spinVelocityX >= 15, got ${v.spinVelocityX}`);
    v.dispose();
}

// 3b. Canvas-target mouseup flushes pending drag render, removes window drag listeners, and resets isPanning
{
    const el = sb.registerEl('host_canvas_mouseup');
    const v = py2Dmol.show(el, mkCif(6), { controls: false, rotate: false });
    v._inertiaAllowed = () => false;
    v.selectionEnabled = true;
    v.residueSelection = new Set([1]);
    sb.flushRaf();

    let renderCount = 0;
    const origRender = v.render.bind(v);
    v.render = (...args) => {
        renderCount += 1;
        return origRender(...args);
    };

    sb.setNow(2000);
    v.canvas.dispatch('mousedown', {
        button: 0, clientX: 100, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas, preventDefault() {},
    });
    // First move triggers leading render + arms _dragRenderRaf
    sb.setNow(2008);
    sb.emitWindowEvent('mousemove', { clientX: 112, clientY: 100, shiftKey: false, buttons: 1, target: v.canvas });
    const rendersAfterFirstMove = renderCount;
    assert.strictEqual(rendersAfterFirstMove, 1, 'first move performs leading drag render');

    // Second move while _dragRenderRaf is pending queues trailing flush
    sb.setNow(2014);
    sb.emitWindowEvent('mousemove', { clientX: 128, clientY: 100, shiftKey: false, buttons: 1, target: v.canvas });
    assert.strictEqual(v._dragNeedsFlush, true, 'second move sets _dragNeedsFlush while RAF is armed');
    assert.strictEqual(renderCount, 1, 'second move stays coalesced before mouseup');

    // Dispatch target-phase canvas mouseup before any window bubble mouseup
    sb.setNow(2020);
    v.canvas.dispatch('mouseup', {
        button: 0, clientX: 128, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas,
    });
    assert.strictEqual(renderCount, 2, 'canvas mouseup flushes pending drag render immediately');
    assert.strictEqual(v._dragNeedsFlush, false, 'canvas mouseup clears _dragNeedsFlush');
    assert.strictEqual(v._activeDragCleanup, null, 'canvas mouseup runs _activeDragCleanup immediately');

    // Draining RAF afterward (plus window mouseup bubble) must not duplicate renders
    sb.emitWindowEvent('mouseup', { clientX: 128, clientY: 100, target: v.canvas });
    sb.flushRaf();
    assert.strictEqual(renderCount, 2, 'subsequent RAF/window mouseup produces 0 extra renders');

    // Window mousemove after canvas mouseup must be detached and inert
    const rotAfterRelease = v.viewerState.rotation.map((r) => r.slice());
    sb.setNow(2032);
    sb.emitWindowEvent('mousemove', { clientX: 190, clientY: 130, shiftKey: false, buttons: 0, target: v.canvas });
    assert.deepStrictEqual(v.viewerState.rotation, rotAfterRelease, 'window mousemove detached after canvas mouseup');
    assert.strictEqual(renderCount, 2, 'no render after mousemove post-release');

    // Middle-button pan released on canvas resets isPanning=false and does not alter residueSelection
    sb.setNow(2100);
    v.canvas.dispatch('mousedown', {
        button: 1, clientX: 100, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas, preventDefault() {},
    });
    assert.strictEqual(v.isPanning, true, 'middle button enters pan mode');
    sb.setNow(2110);
    sb.emitWindowEvent('mousemove', { clientX: 101, clientY: 100, shiftKey: false, buttons: 4, target: v.canvas });
    sb.setNow(2116);
    v.canvas.dispatch('mouseup', {
        button: 1, clientX: 101, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas,
    });
    assert.strictEqual(v.isPanning, false, 'canvas mouseup resets isPanning immediately');
    assert.deepStrictEqual(Array.from(v.residueSelection), [1], 'pan release on canvas does not treat gesture as selection click');

    v.dispose();
}

// 3c. Right-click ignore, control-crossing pan/cleanup reset, touchcancel cleanup, and _inkSettleTimer disposal
{
    const el = sb.registerEl('host_gesture_hardening');
    const v = py2Dmol.show(el, mkCif(6), { controls: false, rotate: false });
    v._inertiaAllowed = () => false;
    v.selectionEnabled = true;
    sb.flushRaf();

    // Right-click (button 2) must not enter drag state
    sb.setNow(2200);
    v.canvas.dispatch('mousedown', {
        button: 2, clientX: 100, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas, preventDefault() {},
    });
    assert.strictEqual(v.isDragging, false, 'right-click mousedown must not start drag');

    // Moving onto a DOM control clears isPanning and _activeDragCleanup
    sb.setNow(2210);
    v.canvas.dispatch('mousedown', {
        button: 1, clientX: 100, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas, preventDefault() {},
    });
    assert.strictEqual(v.isPanning, true, 'middle-click starts pan');
    sb.setNow(2220);
    sb.emitWindowEvent('mousemove', { clientX: 112, clientY: 100, buttons: 4, target: { tagName: 'INPUT' } });
    assert.strictEqual(v.isDragging, false, 'control crossing ends drag');
    assert.strictEqual(v.isPanning, false, 'control crossing resets isPanning');
    assert.strictEqual(v._activeDragCleanup, null, 'control crossing clears _activeDragCleanup');

    // touchcancel flushes coalesced drag render, clears dragging/panning, and zeros spin velocity
    sb.setNow(2230);
    v.canvas.dispatch('touchstart', {
        touches: [{ clientX: 50, clientY: 50 }],
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(2238);
    v.canvas.dispatch('touchmove', {
        touches: [{ clientX: 90, clientY: 50 }],
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(2242);
    v.canvas.dispatch('touchmove', {
        touches: [{ clientX: 120, clientY: 50 }],
        target: v.canvas, preventDefault() {},
    });
    v.spinVelocityX = 9;
    v.spinVelocityY = 4;
    v.canvas.dispatch('touchcancel', { touches: [], target: v.canvas });
    assert.strictEqual(v.isDragging, false, 'touchcancel resets isDragging');
    assert.strictEqual(v.isPanning, false, 'touchcancel resets isPanning');
    assert.strictEqual(v.spinVelocityX, 0, 'touchcancel zeros spinVelocityX');
    assert.strictEqual(v.spinVelocityY, 0, 'touchcancel zeros spinVelocityY');
    assert.strictEqual(v._dragNeedsFlush, false, 'touchcancel flushes pending drag render');
    sb.flushRaf();

    // _onDispose returns working unsubscribe handle, and dispose cancels _inkSettleTimer
    let extraCleanupCalls = 0;
    const unsubDisposeHook = v._onDispose(() => { extraCleanupCalls++; });
    assert.strictEqual(typeof unsubDisposeHook, 'function', '_onDispose returns unsubscribe function');
    unsubDisposeHook();
    v.isDragging = true;
    v._inkSkipped = true;
    v._scheduleSettle();
    assert(v._inkSettleTimer !== null, '_scheduleSettle arms _inkSettleTimer');
    v.dispose();
    assert.strictEqual(extraCleanupCalls, 0, 'unsubscribed _onDispose callback does not run on dispose');
    assert.strictEqual(v._inkSettleTimer, null, 'dispose cancels active _inkSettleTimer');
    v._scheduleSettle();
    assert.strictEqual(v._inkSettleTimer, null, '_scheduleSettle is a no-op after dispose');
}

// 3d. Unified gesture invariants: drag-return-to-origin, outside mouseup, zoom-pinch touchcancel, pinch-to-1-finger
{
    const el = sb.registerEl('host_unified_gestures');
    const v = py2Dmol.show(el, mkCif(6), { controls: false, rotate: false });
    v._inertiaAllowed = () => true;
    v.selectionEnabled = true;
    sb.flushRaf();

    // Right-click (button 2) must not enter drag or pan
    sb.setNow(3000);
    v.canvas.dispatch('mousedown', {
        button: 2, clientX: 100, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas, preventDefault() {},
    });
    assert.strictEqual(v.isDragging, false);
    assert.strictEqual(v.isPanning, false);

    // Drag > 4px then return to press origin: must NOT clear/change residueSelection
    v.setResidueSelection(new Set([0]));
    sb.setNow(3010);
    v.canvas.dispatch('mousedown', {
        button: 0, clientX: 100, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(3020);
    sb.emitWindowEvent('mousemove', { clientX: 120, clientY: 100, buttons: 1, target: v.canvas });
    sb.setNow(3030);
    sb.emitWindowEvent('mousemove', { clientX: 100, clientY: 100, buttons: 1, target: v.canvas });
    sb.setNow(3150);
    v.canvas.dispatch('mouseup', { clientX: 100, clientY: 100, target: v.canvas });
    assert.strictEqual(v.residueSelection.has(0), true, 'drag-return-to-origin must not act as click-clear');
    assert.strictEqual(v.residueSelection.size, 1);

    // Outside-canvas window mouseup invalidates shadows and schedules AO settle when stopped
    let aoSettleCount = 0;
    v._needsAOSettle = true;
    v._scheduleAOSettle = () => { aoSettleCount++; };
    v.lastShadowRotationMatrix = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    sb.setNow(3200);
    v.canvas.dispatch('mousedown', {
        button: 1, clientX: 100, clientY: 100,
        shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(3210);
    sb.emitWindowEvent('mousemove', { clientX: 130, clientY: 110, buttons: 4, target: {} });
    sb.setNow(3360);
    sb.emitWindowEvent('mouseup', { clientX: 130, clientY: 110, target: {} });
    assert.strictEqual(v.isDragging, false, 'outside window mouseup clears isDragging');
    assert.strictEqual(v.isPanning, false, 'outside window mouseup clears isPanning');
    assert.strictEqual(v.lastShadowRotationMatrix, null, 'outside window mouseup invalidates shadow matrix');
    assert.strictEqual(aoSettleCount, 1, 'outside window mouseup schedules AO settle');

    // touchcancel clears pinch/zoom state + timer and zeros spin velocity
    sb.setNow(3400);
    v.canvas.dispatch('touchstart', {
        touches: [{ clientX: 40, clientY: 50 }, { clientX: 90, clientY: 50 }],
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(3410);
    v.canvas.dispatch('touchmove', {
        touches: [{ clientX: 40, clientY: 50 }, { clientX: 140, clientY: 50 }],
        target: v.canvas, preventDefault() {},
    });
    assert.strictEqual(v.isZooming, true, '2-finger touchmove enters isZooming');
    assert(v.zoomTimeout !== null, '2-finger touchmove arms zoomTimeout');
    v.canvas.dispatch('touchstart', {
        touches: [{ clientX: 60, clientY: 60 }],
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(3415);
    v.canvas.dispatch('touchmove', {
        touches: [{ clientX: 90, clientY: 60 }],
        target: v.canvas, preventDefault() {},
    });
    v.spinVelocityX = 7;
    v.spinVelocityY = 3;
    v.canvas.dispatch('touchcancel', { touches: [], target: v.canvas });
    assert.strictEqual(v.isZooming, false, 'touchcancel clears isZooming');
    assert.strictEqual(v.initialPinchDistance, 0, 'touchcancel resets initialPinchDistance');
    assert.strictEqual(v.spinVelocityX, 0, 'touchcancel zeros spinVelocityX');
    assert.strictEqual(v.spinVelocityY, 0, 'touchcancel zeros spinVelocityY');
    assert.strictEqual(v._dragNeedsFlush, false, 'touchcancel clears _dragNeedsFlush');

    // Pinch-to-1-finger transition in touchend resumes 1-finger drag cleanly
    sb.setNow(3500);
    v.canvas.dispatch('touchstart', {
        touches: [{ clientX: 50, clientY: 50 }, { clientX: 100, clientY: 50 }],
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(3510);
    v.canvas.dispatch('touchmove', {
        touches: [{ clientX: 50, clientY: 50 }, { clientX: 130, clientY: 50 }],
        target: v.canvas, preventDefault() {},
    });
    sb.setNow(3520);
    v.canvas.dispatch('touchend', {
        touches: [{ clientX: 80, clientY: 60 }],
        target: v.canvas, preventDefault() {},
    });
    assert.strictEqual(v.initialPinchDistance, 0, 'touchend <2 touches clears initialPinchDistance');
    assert.strictEqual(v.isDragging, true, 'pinch-to-1-finger touchend enables 1-finger drag');
    assert.strictEqual(v.lastDragX, 80, 'pinch-to-1-finger re-anchors lastDragX');
    assert.strictEqual(v.lastDragY, 60, 'pinch-to-1-finger re-anchors lastDragY');
    const rotBeforeTouchResume = JSON.stringify(v.viewerState.rotation);
    sb.setNow(3532);
    v.canvas.dispatch('touchmove', {
        touches: [{ clientX: 115, clientY: 60 }],
        target: v.canvas, preventDefault() {},
    });
    assert.notStrictEqual(JSON.stringify(v.viewerState.rotation), rotBeforeTouchResume,
        'remaining finger after pinch rotates cleanly');
    sb.setNow(3650);
    v.canvas.dispatch('touchend', { touches: [], target: v.canvas });
    v.dispose();
}

// 4. VIEW-8 + VIEW-11: zero visibility/selection leak across clearAllObjects/removeObject/load; merged load preserves partner
{
    const el = sb.registerEl('host_clear');
    const v = py2Dmol.show(el, mkCif(2), { controls: false });
    v.clearAllObjects();
    v.addObject('first');
    v.addFrame(mkFrame(10, 'A'), 'first');
    v.setVisibility({ positions: new Set([2, 3, 4]), visibilityMode: 'explicit' }, true);
    v.residueSelection = new Set([7, 8, 9]);

    v.clearAllObjects();
    v.addObject('fresh');
    v.addFrame(mkFrame(6, 'A'), 'fresh');
    assert.strictEqual(v.getVisibility().positions.size, 6, 'VIEW-8: clearAllObjects must reset visibility for next load');
    assert(!v.residueSelection || v.residueSelection.size === 0, 'VIEW-8: clearAllObjects must clear selection');

    // load() over same name in merged view keeps object order, keeps B selection & hidden state, resets A
    v.clearAllObjects();
    v.load(mkCif(6, 'A', 0), 'A');
    v.load(mkCif(6, 'B', 30), 'B');
    v.setShownObjects(['A', 'B'], true);
    // Select residue 1 of B (global index 7) and hide residue 0 of A + residue 2 of B
    v.setVisibility({ positions: new Set([1, 2, 3, 4, 5, 6, 7, 9, 10, 11]), visibilityMode: 'explicit' }, true);
    v.residueSelection = new Set([7]);
    v.load(mkCif(6, 'A', 5), 'A');
    assert.deepStrictEqual(v.getObjectNames(), ['A', 'B'], 'VIEW-11: load over existing object keeps object order');
    assert.deepStrictEqual(v.drawnObjects(), ['A', 'B'], 'VIEW-11: load over existing object stays shown in merge');
    assert(v.residueSelection.has(7) && v.residueSelection.size === 1,
        `VIEW-11: load over A preserves partner B selection (got ${[...v.residueSelection]})`);
    const visAfter = v.getVisibility().positions;
    assert(visAfter.has(0) && !visAfter.has(8),
        `VIEW-8/11: A resets to visible while partner B keeps its hidden residue (got ${[...visAfter]})`);
    v.dispose();
}

// 5. VIEW-9 + TEST-1: removeObject filters array-form crossContacts & missing/undrawn end resolves to -1
{
    const el = sb.registerEl('host_cross');
    const v = py2Dmol.show(el, mkCif(2), { controls: false });
    v.clearAllObjects();
    v.addObject('A');
    v.addFrame(mkFrame(4, 'A', 0), 'A');
    v.addObject('B');
    v.addFrame(mkFrame(4, 'B', 30), 'B');
    v.setShownObjects(['A', 'B'], true);
    v.setContacts([[{ object: 'A', positions: [0] }, { object: 'B', positions: [1] }, 1.0]]);
    assert.strictEqual(v.crossContacts.length, 1);
    assert(v.segmentIndices.some((s) => s.type === 'C'), 'VIEW-9 setup: cross-contact segment created');

    v.removeObject('B', { skipRender: true });
    assert.strictEqual(v.crossContacts.length, 0, 'VIEW-9: removeObject must filter array-form crossContacts naming B');
    assert(!v.segmentIndices.some((s) => s.type === 'C'), 'VIEW-9: removed B crossContact no longer drawn in A');

    // Dangling cross-contact pointing at missing object must resolve to -1 (never fall back to A)
    v.crossContacts = [[{ object: 'A', positions: [0] }, { object: 'GHOST', positions: [1] }, 1.0]];
    v._invalidateSegmentCache();
    v.reloadDrawn(true);
    assert(!v.segmentIndices.some((s) => s.type === 'C'), 'VIEW-9: missing object in crossContact end resolves to -1');
    v.dispose();
}

// 6. VIEW-10 + UFP-1..4: atomic replaceFrame, position-keyed reset on resize, and updateFrameInPlace hardening
{
    const el = sb.registerEl('host_frames');
    const v = py2Dmol.show(el, mkCif(2), { controls: false });
    v.clearAllObjects();
    v.addObject('structure');
    v.addFrame(mkFrame(6, 'A', 0), 'structure');
    v.setObjectOpacity({ '2': 0.35 }, 'structure');
    v.setContacts([[0, 1, 1.0]], 'structure');
    v.setColor('#00aa55', { chain: 'A' });
    v.setColor('#ff0000', { positions: [1] });
    v.setVisibility({ positions: new Set([1, 2, 3, 4]), visibilityMode: 'explicit' }, true);

    // Invalid replaceFrame must not pop existing frame
    assert.throws(() => v.replaceFrame(null, 'structure'), /non-empty coords/i);
    assert.throws(() => v.replaceFrame({}, 'structure'), /non-empty coords/i);
    assert.strictEqual(v.getObjectFrameCount('structure'), 1);
    assert.strictEqual(v.getObjectFrame('structure', 0).coords.length, 6);

    // Residue count change 6 -> 3 -> 8 resets position-keyed state while keeping chain color
    v.replaceFrame(mkFrame(3, 'A', 0), 'structure');
    v.replaceFrame(mkFrame(8, 'A', 0), 'structure');
    assert.strictEqual(v.objectsData['structure'].opacity, null, 'VIEW-10: opacity cleared after residue count change');
    assert.strictEqual(v.objectsData['structure'].contacts, null, 'VIEW-10: numeric contacts cleared after count change');
    assert.strictEqual(v.objectsData['structure'].color.value.position, undefined, 'VIEW-10: position colors cleared');
    assert.strictEqual(v.objectsData['structure'].color.value.chain['A'], '#00aa55', 'VIEW-10: chain colors preserved');
    assert.strictEqual(v.getVisibility().positions.size, 8, 'VIEW-10: stale hidden mask does not carry over to new length');

    // UFP-1..4
    assert.throws(() => v.updateFrameInPlace(mkFrame(8), { frameIndex: 'abc' }), /invalid frame index/i);
    assert.throws(() => v.updateFrameInPlace({}, { frameIndex: 0 }), /no coordinates/i);
    assert.throws(() => v.updateFrameInPlace(mkFrame(8), { objectName: '__proto__' }), /no object/i);

    const extBefore = v.getObjectExtent('structure');
    const verBefore = v._coordsVersion || 0;
    const farFrame = mkFrame(8, 'A', 0);
    farFrame.coords[0] = [500, 0, 0]; // force expansion past extBefore
    v.updateFrameInPlace(farFrame, {
        keepTopology: true,
        skipRender: true,
        sse: { 0: 'H', 1: 'H' },
    });
    assert((v._coordsVersion || 0) > verBefore, 'UFP: fast path increments _coordsVersion');
    assert(v.getObjectExtent('structure') > extBefore * 1.1, 'UFP: fast path monotonically grows maxExtent when coords expand');

    // Fast path falls back to slow path cleanly when frame.color or length mismatch is passed
    v.updateFrameInPlace(mkFrame(4, 'A', 0), { keepTopology: true, skipRender: true });
    assert.strictEqual(v.coords.length, 4, 'UFP: length change falls back to slow path cleanly');
    v.dispose();
}

// 7. VIEW-11: clipTo empty selection no-op & plugin dispose hook on viewer.dispose()
{
    const el = sb.registerEl('host_clip_plug');
    const v = py2Dmol.show(el, mkCif(5, 'A'), { controls: false });
    v.setClipSlab(15, -15);
    v.clipAuto = { x: 0, y: 0, z: 0, half: 10, pts: [], pad: 2 };
    v.clipTo({ positions: [999] });
    assert.strictEqual(v.clipNear, 15, 'VIEW-11: empty clipTo selector leaves existing slab intact');
    assert(v.clipAuto !== null, 'VIEW-11: empty clipTo selector preserves clipAuto');

    let inited = 0;
    let disposed = 0;
    sb.window.py2dmolPlugins.register({
        name: 'test_plugin_dispose',
        apiVersion: 1,
        init() { inited++; return { tag: 1 }; },
        prims() {},
        dispose(ctx) { if (ctx && ctx.instance && ctx.instance.tag === 1) disposed++; },
    });
    sb.window.py2dmolPlugins.setPayload(v, 'test_plugin_dispose', { payloads: [{ x: 1 }] });
    assert.strictEqual(inited, 1);
    v.dispose();
    assert.strictEqual(disposed, 1, 'VIEW-11: viewer.dispose() invokes plugin dispose hook');
}

// 8. OPEN_WORK #10 + VIEW-9: loadViewerState camera reset across consecutive sessions & append cross_contacts rename
{
    const sessionCalls = { clearAll: 0 };
    const fakeRenderer = {
        currentObjectName: null,
        objectsData: Object.create(null),
        viewerState: {
            rotation: [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
            zoom: 2.5,
            ortho: 0.4,
            focalLength: 320,
            center: { x: 42, y: 12, z: -7 },
            extent: 140,
            extentAspect: { x: 1.5, y: 0.8 },
            _wholeSceneSpan: true,
            _baseHalf: { x: 140, y: 90 },
            currentFrame: 3,
        },
        _viewCenter: { x: 42, y: 12, z: -7 },
        clipNear: 12,
        clipFar: -12,
        clipAuto: { x: 1, y: 2, z: 3 },
        _framedObjects: new Set(['old']),
        crossContacts: [],
        _orthoSetting: () => 0.75,
        clearAllObjects() {
            sessionCalls.clearAll++;
            this.objectsData = Object.create(null);
            this.currentObjectName = null;
            this._framedObjects = new Set();
        },
        addObject(name) {
            this.objectsData[name] = { frames: [], viewerState: {} };
            this.currentObjectName = name;
        },
        addFrame(fr, name) {
            this.objectsData[name].frames.push(fr);
        },
        setFrame(i) { this.viewerState.currentFrame = i; this.currentFrame = i; },
        _switchToObject(name) { this.currentObjectName = name; },
        setVisibility() {},
        setShownObjects() {},
        setStyle() {},
        updateUIControls() {},
        render() {},
    };
    const sessErrors = [];
    const sessTimers = [];
    const sessSb = {
        console: {
            log() {},
            warn() {},
            error(...a) { sessErrors.push(a.map(String).join(' ')); },
        },
        Math, Number, String, Array, Object, Boolean, Set, Map, JSON, Promise,
        Date, RegExp, Error, TypeError,
        setTimeout(fn) { sessTimers.push(fn); return sessTimers.length; },
        clearTimeout() {},
        window: null,
        document: { getElementById: () => null, querySelector: () => null },
        viewerApi: { renderer: fakeRenderer },
        viewerConfig: {},
        setStatus() {},
        syncViewerConfig() {},
        updateObjectNavigationButtons() {},
        getAllValidColorModes: () => ['auto', 'chain', 'plddt'],
        setViewSpan(vs, span) { vs.extent = span && span.extent; vs.extentAspect = span && span.aspect; },
        halfSpanOf: (extent, aspect) => ({ extent, aspect: aspect || { x: 1, y: 1 } }),
        reviveSidechainTable: () => null,
        scatterViewer: null,
    };
    sessSb.window = sessSb;
    sessSb.self = sessSb;
    vm.createContext(sessSb);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'app', 'session.js'), 'utf8'), sessSb, { filename: 'src/app/session.js' });

    Promise.resolve().then(async () => {
        const s2 = {
            objects: [{
                name: 'S',
                frames: [{ coords: [[0, 0, 0], [3.8, 0, 0]], chains: ['A', 'A'], position_types: ['P', 'P'] }],
            }],
            viewer_state: { current_object_name: 'S' },
        };
        await sessSb.loadViewerState(s2, { append: false });
        while (sessTimers.length) sessTimers.shift()();
        assert.deepStrictEqual(sessErrors, [], `OPEN_WORK #10: unexpected session errors: ${sessErrors.join('; ')}`);
        assert.strictEqual(sessionCalls.clearAll, 1);
        assert.strictEqual(fakeRenderer.viewerState.zoom, 1.0, 'OPEN_WORK #10: session reload resets stale zoom');
        assert.strictEqual(fakeRenderer.viewerState.center, null, 'OPEN_WORK #10: session reload clears stale center');
        assert.strictEqual(fakeRenderer.viewerState.extent, null, 'OPEN_WORK #10: session reload clears stale extent');
        assert.strictEqual(fakeRenderer.viewerState._baseHalf, null, 'OPEN_WORK #10: session reload clears stale _baseHalf');
        assert.strictEqual(fakeRenderer.clipNear, null, 'OPEN_WORK #10: session reload clears stale clipNear');

        // Append session renaming collided object updates array-form cross_contacts
        const sAppend = {
            objects: [{
                name: 'S',
                frames: [{ coords: [[10, 0, 0]], chains: ['A'], position_types: ['P'] }],
            }],
            viewer_state: {
                current_object_name: 'S',
                cross_contacts: [[{ object: 'S', positions: [0] }, { object: 'S', positions: [0] }, 1.0]],
            },
        };
        await sessSb.loadViewerState(sAppend, { append: true });
        while (sessTimers.length) sessTimers.shift()();
        assert.deepStrictEqual(sessErrors, [], `VIEW-9/OPEN_WORK #10: unexpected append errors: ${sessErrors.join('; ')}`);
        assert.strictEqual(fakeRenderer.crossContacts[0][0].object, 'S_2',
            'VIEW-9/OPEN_WORK #10: array-form cross_contacts endpoint renamed cleanly on append');

        // 3d. v3.3.0 Host Seam: onFrame / onDispose order independence, native ligand LOD policy, and configurable wheelZoom
        {
            const elHost = sb.registerEl('host_seam_v33');
            let customZoomCalls = 0;
            const hostV = py2Dmol.show(elHost, mkCif(6), {
                controls: false,
                rotate: false,
                rendering: { ligandMinScale: 4.5, ligandsFlat: false },
                wheelZoom: {
                    mode: 'exp',
                    step: 0.002,
                    altStep: 0.0005,
                    minZoom: 0.25,
                    maxZoom: 4.0,
                    settleMs: 10,
                    onZoom: () => { customZoomCalls++; },
                },
            });
            sb.flushRaf();

            // onFrame order-independent unsubscribe + metadata
            const frameLogA = [];
            const frameLogB = [];
            const unsubFrameA = hostV.onFrame((ev) => frameLogA.push(ev));
            const unsubFrameB = hostV.onFrame((ev) => frameLogB.push(ev));
            hostV.render('host-test-1');
            assert.strictEqual(frameLogA.length, 1);
            assert.strictEqual(frameLogB.length, 1);
            assert.strictEqual(frameLogA[0].reason, 'host-test-1');
            assert(frameLogA[0].frameSeq >= 1 && Number.isFinite(frameLogA[0].durationMs));
            unsubFrameB();
            hostV.render('host-test-2');
            assert.strictEqual(frameLogA.length, 2);
            assert.strictEqual(frameLogB.length, 1, 'unsubscribed frame listener B must not fire');
            unsubFrameA();
            hostV.render('host-test-3');
            assert.strictEqual(frameLogA.length, 2, 'unsubscribed frame listener A must not fire');

            // Native ligand LOD policy checked via stickLodFlat without mutating _viewportScale
            hostV.setStyle('richardson');
            assert.strictEqual(hostV.cartoonLigandMinScale, 4.5);
            assert.strictEqual(hostV.cartoonLigandsFlat, false);
            assert.strictEqual(sb.window.py2dmolCartoon.stickLodFlat(hostV, 1.5), false,
                'ligandMinScale=4.5 keeps small viewport ligands 3D');
            hostV.setLigandLodPolicy({ flat: true, minScale: 4.5 }, { silent: true });
            assert.strictEqual(sb.window.py2dmolCartoon.stickLodFlat(hostV, 100), true,
                'ligandsFlat=true flattens sticks at any scale');
            hostV.setLigandLodPolicy({ flat: false, minScale: 0 }, { silent: true });
            assert.strictEqual(sb.window.py2dmolCartoon.stickLodFlat(hostV, 1.5), true,
                'minScale=0 reverts small scale to default flat LOD');

            // Wheel zoom policy ('exp', altStep, false) without stopImmediatePropagation
            hostV.viewerState.zoom = 1.0;
            let preventCalls = 0;
            let stopImmCalls = 0;
            hostV.canvas.dispatch('wheel', {
                deltaY: -100,
                altKey: false,
                target: hostV.canvas,
                preventDefault() { preventCalls++; },
                stopImmediatePropagation() { stopImmCalls++; },
            });
            assert.strictEqual(preventCalls, 1);
            assert.strictEqual(stopImmCalls, 0, 'native wheel listener must never call stopImmediatePropagation');
            assert.strictEqual(customZoomCalls, 1);
            const normalWheelZoom = hostV.viewerState.zoom;
            assert(Math.abs(normalWheelZoom - Math.exp(0.2)) < 1e-6);

            hostV.viewerState.zoom = 1.0;
            hostV.canvas.dispatch('wheel', {
                deltaY: -100,
                altKey: true,
                target: hostV.canvas,
                preventDefault() { preventCalls++; },
            });
            const altWheelZoom = hostV.viewerState.zoom;
            assert(Math.abs(altWheelZoom - Math.exp(0.05)) < 1e-6);

            hostV.setWheelZoomPolicy(false);
            hostV.viewerState.zoom = 1.25;
            hostV.canvas.dispatch('wheel', {
                deltaY: -100,
                altKey: false,
                target: hostV.canvas,
                preventDefault() { preventCalls++; },
            });
            assert.strictEqual(preventCalls, 2, 'wheelZoom=false leaves preventDefault uncalled');
            assert.strictEqual(hostV.viewerState.zoom, 1.25, 'wheelZoom=false leaves viewer zoom untouched');

            // Public onDispose unsubscribe
            let disposeFlagA = 0;
            let disposeFlagB = 0;
            const unsubDispA = hostV.onDispose(() => { disposeFlagA++; });
            hostV.onDispose(() => { disposeFlagB++; });
            unsubDispA();
            hostV.dispose();
            assert.strictEqual(disposeFlagA, 0);
            assert.strictEqual(disposeFlagB, 1);

            // R2 (VIEW-10): replaceFrame validates coords upfront and rolls back cleanly without corrupting state
            const vR2 = py2Dmol.show(sb.registerEl('r2'), mkCif(6, 'A', 0), { width: 300, height: 300, name: 'A', orient: false });
            vR2.setObjectOpacity({ 1: 0.4 }, 'A');
            vR2.hide({ positions: [2] });
            const origF0 = Array.from(vR2.getObjectFrame('A', 0).coords[0]);
            const visBefore = vR2.objectsData.A.visibilityState.positions.size;
            assert.throws(() => vR2.replaceFrame({ coords: [null] }, 'A'), /non-empty coords.*finite/i);
            assert.throws(() => vR2.replaceFrame({
                coords: [[0, 0, 0], [1, 1, 1], [2, 2, 2]],
                get chains() { throw new Error('mid-flight boom'); },
            }, 'A'), /mid-flight boom/);
            assert.strictEqual(vR2.getObjectFrameCount('A'), 1, 'R2: failed replaceFrame leaves frameCount unchanged');
            assert.deepStrictEqual(Array.from(vR2.getObjectFrame('A', 0).coords[0]), origF0, 'R2: original frame intact');
            assert.deepStrictEqual(Object.assign({}, vR2.objectsData.A.opacity), { '1': 0.4 }, 'R2: opacity preserved');
            assert.strictEqual(vR2.objectsData.A.visibilityState.positions.size, visBefore, 'R2: visibilityState preserved');
            vR2.dispose();
        }

        // 3e. VIEW-3/R8 & VIEW-6: skipRender suppresses selection wrapper renders, NaN frame ignored, post-dispose guards
        {
            const elV3 = sb.registerEl('host_view3');
            const v3 = py2Dmol.show(elV3, mkCif(6, 'A', 0), { width: 300, height: 300, name: 'A', orient: false, controls: false });
            v3.addObject('B');
            v3.addFrame(mkFrame(5, 'B', 10), 'B');
            v3.setActiveObject('A', { skipRender: true });
            const renders = [];
            const origR3 = v3.render.bind(v3);
            v3.render = (reason, ...rest) => { renders.push(reason); return origR3(reason, ...rest); };

            v3.setActiveObject('B', { skipRender: true });
            assert.deepStrictEqual(renders, [], 'VIEW-3: setActiveObject skipRender without selection triggers 0 renders');

            v3.setResidueSelection([1, 2], { skipRender: true });
            assert.deepStrictEqual(renders, [], 'VIEW-3: setResidueSelection skipRender triggers 0 renders');
            v3.setActiveObject('A', { skipRender: true });
            assert.strictEqual(v3.residueSelection, null, 'VIEW-3: setActiveObject clears residueSelection');
            assert.deepStrictEqual(renders, [], 'VIEW-3: setActiveObject skipRender with active selection triggers 0 renders');

            v3.setActiveObject('A', { frame: NaN, skipRender: true });
            assert.strictEqual(Number.isNaN(v3.currentFrame), false, 'VIEW-3: frame NaN does not corrupt currentFrame');

            // Normal clearResidueSelection without skipRender still repaints when selection exists
            v3.setResidueSelection([0]);
            assert.strictEqual(renders.length, 1, 'setResidueSelection renders normally without skipRender');
            v3.clearResidueSelection();
            assert.strictEqual(renders.length, 2, 'clearResidueSelection renders normally when selection existed');
            v3.clearResidueSelection();
            assert.strictEqual(renders.length, 2, 'clearResidueSelection skips redundant render when empty');

            // R8: removeObject on last object with skipRender:true triggers 0 renders
            renders.length = 0;
            v3.removeObject('B', { skipRender: true });
            assert.deepStrictEqual(renders, [], 'VIEW-3: removeObject(non-last, skipRender) triggers 0 renders');
            v3.setResidueSelection([0], { skipRender: true });
            v3.removeObject('A', { skipRender: true });
            assert.deepStrictEqual(renders, [], 'R8: removeObject(last, skipRender) triggers 0 renders');

            // VIEW-6: clearContacts / clearAllObjects after dispose are no-ops
            v3.dispose();
            renders.length = 0;
            assert.strictEqual(v3.clearContacts(), false, 'VIEW-6: clearContacts after dispose returns false');
            v3.clearAllObjects();
            assert.deepStrictEqual(renders, [], 'VIEW-6: post-dispose clearContacts/clearAllObjects trigger 0 renders');
        }

        // 3f. TEST-1 mutation killers (M1, M5, M7, M9, M10, M11)
        {
            // M1 + M5: removeObject invalidates opacity/ghost caches and updates shownObjects
            const vT1 = py2Dmol.show(sb.registerEl('host_t1'), mkCif(6, 'A', 0), { width: 300, height: 300, name: 'A', orient: false, controls: false });
            vT1.addObject('B');
            vT1.addFrame(mkFrame(5, 'B', 12), 'B');
            vT1.addObject('C');
            vT1.addFrame(mkFrame(4, 'C', 24), 'C');
            vT1.showObjects(['A', 'B']);
            vT1.setObjectOpacity({ 0: 0.35 }, 'A');
            vT1.setObjectOpacity({ 1: 0.45 }, 'B');
            const opBeforeM1 = vT1.drawnOpacity();
            assert(opBeforeM1 && opBeforeM1.size === 2);
            vT1._ghostMasks(opBeforeM1, null);
            const verBeforeM1 = vT1._opacityVersion || 0;
            vT1.removeObject('B', { skipRender: true });
            assert((vT1._opacityVersion || 0) > verBeforeM1, 'M1: removeObject bumps _opacityVersion');
            assert.strictEqual(vT1._ghostMaskCache, null, 'M1: removeObject clears _ghostMaskCache');
            assert(!vT1._drawnOpacityCache || vT1._drawnOpacityCache.valid === false, 'M1: removeObject invalidates _drawnOpacityCache');
            assert.deepStrictEqual(vT1.drawnObjects(), ['A'], 'M5: removeObject updates shownObjects');
            assert(!(vT1.shownObjects && vT1.shownObjects.has('B')), 'M5: removed object absent from shownObjects');

            // M5 solo-shown removal resets shownObjects to null
            vT1.showObjects(['C']);
            vT1.removeObject('C', { skipRender: true });
            assert.strictEqual(vT1.shownObjects, null, 'M5: removing sole shown object resets shownObjects to null');

            // M11: setStyleForObject repairs viewerState.style desync
            vT1.objectsData.A.style = 'tube';
            vT1.objectsData.A.viewerState = { style: 'cartoon' };
            assert.strictEqual(vT1.getObjectStyle('A'), null, 'M11: desynced style reports null');
            assert.strictEqual(vT1.setStyleForObject('A', 'tube'), true, 'M11: setStyleForObject repairs desynced viewerState.style');
            assert.strictEqual(vT1.objectsData.A.viewerState.style, 'tube', 'M11: viewerState.style updated');
            assert.strictEqual(vT1.getObjectStyle('A'), 'tube', 'M11: getObjectStyle agrees after repair');

            // M7: clearAllObjects resets opacity caches
            const opBeforeM7 = vT1.drawnOpacity();
            vT1._ghostMasks(opBeforeM7, null);
            const verBeforeM7 = vT1._opacityVersion || 0;
            vT1.clearAllObjects({ skipRender: true });
            assert((vT1._opacityVersion || 0) > verBeforeM7, 'M7: clearAllObjects bumps _opacityVersion');
            assert.strictEqual(vT1._ghostMaskCache, null, 'M7: clearAllObjects clears _ghostMaskCache');
            assert(!vT1._drawnOpacityCache || vT1._drawnOpacityCache.valid === false, 'M7: clearAllObjects invalidates _drawnOpacityCache');
            vT1.dispose();

            // M9 (non-last removeObject) + M10 (last removeObject -> _clearAuxLayers releaseOwner)
            const sc = sb.window.py2dmolSurfaceCache;
            const vSurf = py2Dmol.show(sb.registerEl('host_t1_surf'), mkCif(8, 'A', 0), { width: 300, height: 300, name: 'A', orient: false, controls: false });
            vSurf.addObject('B');
            vSurf.addFrame(mkFrame(6, 'B', 20), 'B');
            vSurf.setActiveObject('A', { skipRender: true });
            await vSurf.setSurface({ preset: 'coarse', sync: true });
            assert(sc.meshCacheStats().leases >= 1, 'M9 setup: active surface holds lease');
            vSurf.removeObject('A', { skipRender: true });
            const leasesAfterM9 = sc._viewerLeases ? sc._viewerLeases.get(vSurf) : null;
            assert.strictEqual(leasesAfterM9 ? leasesAfterM9.size : 0, 0, 'M9: _viewerLeases cleared for removed object before prune');
            assert.strictEqual(sc.meshCacheStats().leases, 0, 'M9: removeObject releases surface lease');

            vSurf.setActiveObject('B', { skipRender: true });
            await vSurf.setSurface({ preset: 'coarse', sync: true });
            assert(sc.meshCacheStats().leases >= 1, 'M10 setup: last object surface holds lease');
            vSurf.removeObject('B', { skipRender: true });
            const leasesAfterM10 = sc._viewerLeases ? sc._viewerLeases.get(vSurf) : null;
            assert.strictEqual(leasesAfterM10 ? leasesAfterM10.size : 0, 0, 'M10: _viewerLeases empty after last removeObject before prune');
            assert.strictEqual(sc.meshCacheStats().leases, 0, 'M10: clearAllObjects/_clearAuxLayers releases owner leases');
            vSurf.dispose();
        }

        // 3g. HOST-6: syncCameras survives container remount via show(sameEl, ...)
        {
            const elA = sb.registerEl('host_remount_a');
            const elB = sb.registerEl('host_remount_b');
            const cif6 = mkCif(6, 'A', 0);
            const cif8 = mkCif(8, 'B', 4);
            const A = py2Dmol.show(elA, cif6, { width: 300, height: 300, orient: false, controls: false });
            py2Dmol.show(elB, cif6, { width: 300, height: 300, orient: false, controls: false });
            const B = elB._py2dmolRenderer;
            const stopSync = py2Dmol.syncCameras([A, B], { motion: false });
            const B2 = py2Dmol.show(elB, cif8, { width: 300, height: 300, orient: false, controls: false });
            const R1 = [[0, 1, 0], [-1, 0, 0], [0, 0, 1]];
            const R2 = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]];
            A.setCamera({ rotation: R1, zoom: 1.8 }, { animate: false });
            sb.flushRaf();
            assert(Math.abs(B2.getCamera().zoom - 1.8) < 1e-6, 'HOST-6: remounted B2 receives camera from A');
            assert.strictEqual(JSON.stringify(B2.getCamera().rotation.map((r) => r.map((x) => Math.round(x) || 0))), JSON.stringify(R1));

            B2.setCamera({ rotation: R2, zoom: 2.2 }, { animate: false });
            sb.flushRaf();
            assert(Math.abs(A.getCamera().zoom - 2.2) < 1e-6, 'HOST-6: A receives camera from remounted B2');
            assert.strictEqual(JSON.stringify(A.getCamera().rotation.map((r) => r.map((x) => Math.round(x) || 0))), JSON.stringify(R2));

            stopSync();
            A.setCamera({ rotation: R1, zoom: 1.2 }, { animate: false });
            sb.flushRaf();
            assert(Math.abs(B2.getCamera().zoom - 2.2) < 1e-6, 'HOST-6: stopSync disconnects remounted B2');
            A.dispose();
            B2.dispose();
        }

        // 3h. GL-17: _maxRasterDim and _describeCapture clamp PNG and ZIP previews when GPU backing limit is lower
        {
            const prevGPU = sb.window.py2dmolCartoonGPU;
            sb.window.py2dmolCartoonGPU = { available: () => true, maxBackingDim: () => 2048 };
            const vCap = py2Dmol.show(sb.registerEl('host_cap'), mkCif(6, 'A', 0), { width: 1000, height: 500, orient: false, controls: false });
            vCap.useGPU = true;
            vCap.drawMode = false;
            vCap.displayWidth = 1000;
            vCap.displayHeight = 500;
            assert.deepStrictEqual(Object.assign({}, vCap._maxRasterDim()), { maxPx: 2048, gpuActive: true, glMax: 2048 });
            const infoBox = { textContent: '', style: {} };
            vCap._savePanel = {
                querySelector(sel) {
                    if (sel === '#saveVideoFormat') return {};
                    if (sel === '[data-info]') return infoBox;
                    return null;
                },
            };
            vCap.captureOpts = () => ({ format: 'png', dpi: 300, container: 'zip', scale: 1, fps: 30, frames: 12, source: 'R', seconds: 2, colors: 64, mbps: 8 });
            vCap.videoFormatOf = () => ({ id: 'zip', label: 'Images' });
            vCap.videoSizes = () => [{ scale: 1, w: 1000, h: 500 }];
            vCap._describeCapture();
            assert(infoBox.textContent.includes('PNG 2048x1024'), `GL-17: expected clamped PNG preview, got: ${infoBox.textContent}`);
            assert(infoBox.textContent.includes('Images 2048x1024'), `GL-17: expected clamped ZIP preview, got: ${infoBox.textContent}`);
            sb.window.py2dmolCartoonGPU = prevGPU;
            vCap.dispose();
        }

        // 3i. N9: removeObject cancels in-flight surface build matched only via _pendingSync
        {
            const vN9 = py2Dmol.show(sb.registerEl('host_n9'), mkCif(6, 'A', 0), { width: 300, height: 300, name: 'objN9', orient: false, controls: false });
            vN9.addObject('other');
            vN9.addFrame(mkFrame(4, 'A', 10), 'other');
            const pendingSlot = {
                id: 'pN9', enabled: true, source: 'atoms', atomSource: 'auto',
                _syncObj: 'other', _syncShownSig: '', _pendingSync: { obj: 'objN9', shownSig: '' },
                mesh: { _id: 909 }, meshKey: 'mk', building: true, pendingMeshKey: 'pk', version: 1,
            };
            vN9._surfaceLayers = new Map([['pN9', pendingSlot]]);
            vN9._surfaceBuildGens = new Map([['pN9', 1]]);
            vN9._surfaceInFlightGens = new Map([['pN9', 1]]);
            vN9.removeObject('objN9', { skipRender: true });
            assert.strictEqual(vN9._surfaceBuildGens.get('pN9'), 2, 'N9: removeObject bumps gen for _pendingSync target');
            assert.strictEqual(pendingSlot.building, false, 'N9: removeObject clears building for _pendingSync target');
            assert.strictEqual(pendingSlot._pendingSync, null, 'N9: removeObject clears _pendingSync');
            vN9.dispose();
        }

        // 3j. N14 & OPEN_WORK #7: Map.delete on _focusByObject and base plates snapshot/restore in focus mode
        {
            const vF7 = py2Dmol.show(sb.registerEl('host_f7'), mkCif(6, 'A', 0), { width: 300, height: 300, name: 'A', orient: false, controls: false });
            let syncCalls = 0;
            vF7._syncBasePlatesCheckbox = () => { syncCalls++; };
            vF7.cartoonBasePlates = true;
            vF7.objectsData.A.bases = new Set([0, 1]);
            vF7.addObject('B');
            vF7.addFrame(mkFrame(4, 'A', 20), 'B');
            // Direct focusOn outside focus mode leaves cartoonBasePlates untouched
            vF7.focusOn({ positions: [1] }, { animate: false });
            assert.strictEqual(vF7.cartoonBasePlates, true, 'OPEN_WORK #7: direct focusOn outside mode keeps base plates');
            vF7.clearFocus(false);
            // Enter focus mode hides base plates and remembers per-object bases
            assert.strictEqual(vF7.enterFocusMode(), true);
            assert.strictEqual(vF7.cartoonBasePlates, false, 'OPEN_WORK #7: enterFocusMode hides base plates');
            assert(syncCalls >= 1, 'OPEN_WORK #7: _syncBasePlatesCheckbox called on enter');
            vF7._focusByObject = new Map([['A', new Set([2])], ['B', new Set([1])]]);
            // N14: removing A deletes Map entry so re-adding A does not inherit old focused selection
            vF7.removeObject('A', { skipRender: true });
            assert.strictEqual(vF7._focusByObject.has('A'), false, 'N14: removeObject deletes key from _focusByObject Map');
            assert.strictEqual(vF7._focusByObject.has('B'), true, 'N14: sibling focus entry preserved');
            // Exit restores cartoonBasePlates
            assert.strictEqual(vF7.exitFocusMode(false), true);
            assert.strictEqual(vF7.cartoonBasePlates, true, 'OPEN_WORK #7: exitFocusMode restores base plates');
            // Manual re-enable inside focus mode survives exit
            vF7.enterFocusMode();
            vF7.cartoonBasePlates = true;
            vF7.exitFocusMode(false);
            assert.strictEqual(vF7.cartoonBasePlates, true, 'OPEN_WORK #7: manual base plates toggle survives exit');
            // _resetFocusState restores borrowed cartoonBasePlates
            vF7.enterFocusMode();
            assert.strictEqual(vF7.cartoonBasePlates, false);
            vF7._resetFocusState();
            assert.strictEqual(vF7.cartoonBasePlates, true, 'OPEN_WORK #7: _resetFocusState restores base plates');
            // Exit restores per-object bases Set
            vF7.addObject('C');
            vF7.addFrame(mkFrame(4, 'A', 40), 'C');
            vF7.objectsData.C.bases = new Set([1, 2]);
            vF7.enterFocusMode();
            vF7.objectsData.C.bases = new Set([0]);
            vF7.exitFocusMode(false);
            assert.deepStrictEqual(Array.from(vF7.objectsData.C.bases), [1, 2], 'OPEN_WORK #7: exitFocusMode restores per-object bases');
            vF7.dispose();
        }

        console.log('viewer_state: ALL PASSED');
    }).catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
