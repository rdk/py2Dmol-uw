// Verify package.json types, downstream TS compilation against types/py2dmol.embed.d.ts, and staged embed exports.
//
//   node tests/host_interface.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.dirname(__dirname);
const REAL_ROOT = process.env.PY2DMOL_STAGE_OF || ROOT;

function findTsc() {
    if (process.env.TSC_BIN && fs.existsSync(process.env.TSC_BIN)) {
        return process.env.TSC_BIN;
    }
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    try {
        const hit = execFileSync(whichCmd, ['tsc'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
            .split(/\r?\n/)[0].trim();
        if (hit && fs.existsSync(hit)) return hit;
    } catch (_) {}

    const localBin = path.join(ROOT, 'node_modules', '.bin', 'tsc');
    if (fs.existsSync(localBin)) return localBin;

    let cur = path.resolve(REAL_ROOT);
    for (let i = 0; i < 6; i++) {
        const sib = path.join(cur, 'uniweave-web', 'frontend', 'node_modules', '.bin', 'tsc');
        if (fs.existsSync(sib)) return sib;
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
    }
    return null;
}

// 1. Verify package.json wires "types": "types/py2dmol.embed.d.ts" and file exists
const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
assert.strictEqual(pkg.types, 'types/py2dmol.embed.d.ts', 'package.json must declare "types": "types/py2dmol.embed.d.ts"');

const dtsPath = path.join(ROOT, pkg.types);
assert(fs.existsSync(dtsPath), `missing declaration file: ${pkg.types}`);
const dtsText = fs.readFileSync(dtsPath, 'utf8');
for (const sym of [
    'show', 'showAsync', 'mountGridAsync', 'syncCameras',
    'setClipSlab', 'setClipFade', 'getCamera', 'setCamera',
    'exportCameraJSON', 'importCameraJSON', 'batch', 'dispose',
    'hasObject', 'getObjectNames', 'getActiveObjectName', 'setActiveObject',
    'removeObject', 'clearAllObjects', 'getObjectFrameCount', 'getObjectFrame',
    'getObjectExtent', 'getObjectCenter', 'getViewCenter', 'getObjectStyle',
    'setStyleForObject', 'clearObjectRotation', 'clearObjectColors', 'updateFrameInPlace',
    'clearContacts', 'setObjectOpacity', 'prewarmGL', 'Py2DmolPrewarmGLOptions',
    'signal?: AbortSignal', '[number | null, number | null, number]',
]) {
    assert(dtsText.includes(sym), `${pkg.types} missing required declaration: ${sym}`);
}
assert(!dtsText.includes('\u2014'), `${pkg.types} must not contain U+2014 em-dash`);

// 2. Compile downstream TS fixture strictly against types/py2dmol.embed.d.ts
const fixturePath = path.join(ROOT, 'tests', 'fixtures', 'host_interface_check.ts');
assert(fs.existsSync(fixturePath), 'missing tests/fixtures/host_interface_check.ts');

const tscBin = findTsc();
if (tscBin) {
    execFileSync(tscBin, [
        '--noEmit',
        '--strict',
        '--target', 'ES2022',
        '--module', 'ESNext',
        '--moduleResolution', 'bundler',
        '--lib', 'ES2022,DOM',
        '--skipLibCheck',
        fixturePath,
    ], { cwd: ROOT, stdio: 'inherit' });
    console.log(`PASS tsc strict compile (${tscBin})`);
} else {
    if (process.env.PY2DMOL_REQUIRE_TSC === '1') {
        throw new Error('tsc binary not found (set TSC_BIN or install typescript)');
    }
    console.log('SKIP tsc compile: tsc binary not installed in this environment');
}

// 3. Verify staged embed bundle exposes the declared global & prototype host APIs
const bundlePath = path.join(ROOT, 'py2Dmol', 'resources', 'bundles', 'py2Dmol.embed.min.js');
assert(fs.existsSync(bundlePath), `missing staged bundle: ${bundlePath}`);

function mkSandboxEl(id) {
    const el = {
        id: id || '',
        _innerHTML: '',
        get innerHTML() { return this._innerHTML; },
        set innerHTML(v) { this._innerHTML = v; if (!v) this.children = []; },
        clientWidth: 300,
        clientHeight: 300,
        style: {},
        children: [],
        _py2dmolRenderer: null,
        appendChild(child) { this.children.push(child); return child; },
        setAttribute() {},
        hasAttribute() { return false; },
        addEventListener() {},
        removeEventListener() {},
        querySelector(sel) {
            if (sel === '#canvas') {
                return this.children.find((c) => c && c.id === 'canvas') || null;
            }
            return null;
        },
        querySelectorAll() { return []; },
        closest() { return null; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 300 }; },
    };
    return el;
}

function mkSandboxCtx() {
    return {
        canvas: null,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        scale() {},
        clearRect() {},
        fillRect() {},
        save() {},
        restore() {},
        setTransform() {},
        drawImage() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fill() {},
        arc() {},
        closePath() {},
        rect() {},
        clip() {},
    };
}

const hostElA = mkSandboxEl('hostA');
const sb = {
    addEventListener() {},
    dispatchEvent() {},
    removeEventListener() {},
    console: { log() {}, warn() {}, error(...a) { console.error('[sb]', ...a); } },
    performance: { now: () => 0 },
    navigator: {},
    Event: function (name) { this.name = name || ''; },
    CustomEvent: function (name, init) { this.name = name || ''; this.detail = init && init.detail; },
    TextDecoder,
    document: {
        createElement: (tag) => {
            const ctx = tag === 'canvas' ? mkSandboxCtx() : null;
            const node = {
                id: '',
                tagName: String(tag || '').toUpperCase(),
                style: {},
                width: 300,
                height: 300,
                getContext: (kind) => {
                    if (kind !== '2d') return null;
                    ctx.canvas = node;
                    return ctx;
                },
                appendChild() {},
                setAttribute() {},
                hasAttribute() { return false; },
                addEventListener() {},
                removeEventListener() {},
                closest() { return null; },
                getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 300 }; },
            };
            return node;
        },
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: (id) => (id === 'hostA' ? hostElA : null),
        body: { appendChild() {} },
        head: { appendChild() {} },
        currentScript: { src: '' },
    },
};
sb.window = sb;
sb.self = sb;
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(fs.readFileSync(bundlePath, 'utf8'), sb, { filename: 'py2Dmol.embed.min.js' });

for (const fnName of ['show', 'showAsync', 'mountGridAsync', 'syncCameras']) {
    assert.strictEqual(typeof sb.window.py2Dmol[fnName], 'function', `py2Dmol.${fnName} missing in embed bundle`);
    assert.strictEqual(sb.window.py2DmolUW[fnName], sb.window.py2Dmol[fnName], `py2DmolUW.${fnName} mismatch`);
}

const parts = sb.window.py2dmolMolParts || [];
const clipPart = parts.find((p) => p && p.name === 'clip');
const camPart = parts.find((p) => p && p.name === 'camera');
assert(clipPart && clipPart.proto, 'clip part missing in staged embed bundle');
assert(camPart && camPart.proto, 'camera part missing in staged embed bundle');
for (const m of ['setClipSlab', 'setClipFade', 'clipSlabOn']) {
    assert.strictEqual(typeof clipPart.proto[m], 'function', `clipPart.proto.${m} missing`);
}
for (const m of ['getCamera', 'setCamera', 'exportCameraJSON', 'importCameraJSON', 'validCamera']) {
    assert.strictEqual(typeof camPart.proto[m], 'function', `camPart.proto.${m} missing`);
}

// Verify runtime camera clip tuple [near, far, fade] | null and object-form rejection on staged bundle
const fakeRenderer = {
    viewerState: {
        rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        zoom: 1.0,
        ortho: 0.5,
        focalLength: 200.0,
        center: null,
        extent: null,
        extentAspect: null,
    },
    clipNear: null,
    clipFar: null,
    clipFade: 0.1,
    clipAuto: null,
    objectsData: { s: { maxExtent: 25, stdDev: 14, center: [0, 0, 0], viewerState: {} } },
    currentObjectName: 's',
    renders: [],
    _batchDepth: 0,
    _batchPendingReason: null,
    batch(fn) {
        this._batchDepth++;
        try { return fn(this); } finally {
            this._batchDepth--;
            if (this._batchDepth === 0 && this._batchPendingReason != null) {
                const p = this._batchPendingReason;
                this._batchPendingReason = null;
                this.render(p);
            }
        }
    },
    render(reason) {
        if (this._batchDepth > 0) { this._batchPendingReason = reason; return; }
        this.renders.push(reason);
    },
};
Object.defineProperties(fakeRenderer, Object.getOwnPropertyDescriptors(clipPart.proto));
Object.defineProperties(fakeRenderer, Object.getOwnPropertyDescriptors(camPart.proto));

assert.strictEqual(
    fakeRenderer.setCamera({ v: 1, rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], zoom: 1.5, ortho: 0.5, clip: [12, -12, 0.3] }),
    true
);
const exported = fakeRenderer.exportCameraJSON(false);
assert.deepStrictEqual(JSON.parse(exported).clip, [12, -12, 0.3]);
fakeRenderer.setClipSlab(null, null);
assert.strictEqual(fakeRenderer.getCamera().clip, null);
assert.strictEqual(fakeRenderer.importCameraJSON(exported), true);
assert.deepStrictEqual(Array.from(fakeRenderer.getCamera().clip), [12, -12, 0.3]);
assert.strictEqual(
    fakeRenderer.setCamera({ v: 1, rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], zoom: 2.0, clip: { near: 10, far: -10, fade: 0.1 } }),
    false,
    'object-form clip must be rejected'
);

// Verify public object-management and zero-copy read APIs on a live staged embed viewer
const cifA = [
    'data_testA',
    'loop_',
    '_atom_site.group_PDB', '_atom_site.id', '_atom_site.type_symbol',
    '_atom_site.label_atom_id', '_atom_site.label_comp_id', '_atom_site.label_asym_id',
    '_atom_site.label_seq_id', '_atom_site.Cartn_x', '_atom_site.Cartn_y', '_atom_site.Cartn_z',
    '_atom_site.B_iso_or_equiv',
    'ATOM 1 C CA ALA A 1 0.0 0.0 0.0 90.0',
    'ATOM 2 C CA GLY A 2 3.8 0.0 0.0 88.0',
    'ATOM 3 C CA SER A 3 7.6 1.0 0.0 85.0',
].join('\n') + '\n';
const viewer = sb.window.py2Dmol.show(hostElA, cifA, { width: 300, height: 300, controls: false, play: false, orient: false });
assert.strictEqual(viewer.hasObject('structure'), true);
assert.strictEqual(viewer.hasObject('missing'), false);
assert.strictEqual(viewer.hasObject('toString'), false);
assert.deepStrictEqual(Array.from(viewer.getObjectNames()), ['structure']);
assert.strictEqual(viewer.getActiveObjectName(), 'structure');
assert.strictEqual(viewer.getObjectFrameCount('structure'), 1);
assert.strictEqual(viewer.getObjectFrameCount('missing'), 0);

// Zero-copy read identity checks
const frameA0 = viewer.getObjectFrame('structure', 0);
const frameADefault = viewer.getObjectFrame();
assert(frameA0 && frameA0.coords.length === 3, 'expected 3 residues on frame 0');
assert.strictEqual(frameA0, frameADefault, 'getObjectFrame() must return exact reference without cloning');
assert.strictEqual(viewer.getObjectFrame('structure', 99), null);
const extentA = viewer.getObjectExtent('structure');
assert(typeof extentA === 'number' && extentA > 0, 'getObjectExtent must return positive extent');
assert.strictEqual(viewer.getObjectExtent('missing'), null);
const centerA1 = viewer.getObjectCenter('structure');
const centerA2 = viewer.getObjectCenter();
assert(Array.isArray(centerA1) && centerA1.length === 3 && centerA1 === centerA2, 'getObjectCenter must return exact array reference');
const vc = viewer.getViewCenter('structure');
assert(vc && typeof vc.x === 'number' && typeof vc.y === 'number' && typeof vc.z === 'number');

// Style, rotation, color, contact, and opacity helpers
assert.strictEqual(viewer.getObjectStyle('structure'), null);
assert.strictEqual(viewer.setStyleForObject('structure', 'tube'), true);
assert.strictEqual(viewer.getObjectStyle('structure'), 'tube');
assert.strictEqual(viewer.setStyleForObject('structure', 'tube'), false);
viewer.objectsData.structure.rotation_matrix = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
assert.strictEqual(viewer.clearObjectRotation('structure'), true);
assert.strictEqual(viewer.clearObjectRotation('structure'), false);
viewer.setColor('red', { object: 'structure', chain: 'A' });
assert.strictEqual(viewer.clearObjectColors('structure'), true);
assert.strictEqual(viewer.clearObjectColors('structure'), false);
assert.strictEqual(viewer.colorsNeedUpdate, true);
assert.strictEqual(viewer.plddtColorsNeedUpdate, true);

// In-place frame update keeps single object, preserves camera & updates coordinates cleanly
viewer.viewerState.zoom = 1.75;
viewer.viewerState.rotation = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];
viewer.viewerState.center = { x: 4, y: 5, z: 6 };
viewer.viewerState.extent = 42;
viewer.viewerState.extentAspect = { x: 0.9, y: 0.8 };
const prevVer = viewer._coordsVersion || 0;
viewer.updateFrameInPlace(
    { coords: [[1, 2, 3], [4.8, 2, 3], [8.6, 3, 3]], plddts: [80, 82, 84] },
    { keepTopology: true, preserveCamera: true, skipRender: true, sse: { 0: 'H', 1: 'H', 2: 'C' } }
);
assert.deepStrictEqual(Array.from(viewer.getObjectNames()), ['structure']);
assert.strictEqual(viewer.getObjectFrameCount('structure'), 1);
assert.strictEqual(viewer.shownObjects, null);
assert.strictEqual(viewer.viewerState.zoom, 1.75);
assert.deepStrictEqual(viewer.viewerState.rotation, [[0, -1, 0], [1, 0, 0], [0, 0, 1]]);
assert.deepStrictEqual(viewer.viewerState.center, { x: 4, y: 5, z: 6 });
assert.strictEqual(viewer.viewerState.extent, 42);
assert.deepStrictEqual(viewer.viewerState.extentAspect, { x: 0.9, y: 0.8 });
assert.strictEqual(viewer.coords[0].x, 1);
assert.strictEqual(viewer.coords[1].y, 2);
assert.strictEqual(viewer.objectsData.structure.sse[0], 'H');
assert((viewer._coordsVersion || 0) > prevVer, 'updateFrameInPlace fast path must bump _coordsVersion');

// Full in-place length swap preserves camera state and single structure object
viewer.updateFrameInPlace(
    {
        coords: [[10, 0, 0], [13.8, 0, 0], [17.6, 0, 0], [21.4, 0, 0]],
        chains: ['A', 'A', 'A', 'A'],
        residue_numbers: [1, 2, 3, 4],
        position_names: ['ALA', 'GLY', 'TYR', 'LEU'],
        position_types: ['P', 'P', 'P', 'P'],
        plddts: [91, 92, 93, 94],
    },
    { preserveCamera: true, skipRender: true, sse: null, sidechains: null }
);
assert.deepStrictEqual(Array.from(viewer.getObjectNames()), ['structure']);
assert.strictEqual(viewer.coords.length, 4);
assert.strictEqual(viewer.viewerState.zoom, 1.75);
assert.deepStrictEqual(viewer.viewerState.center, { x: 4, y: 5, z: 6 });
assert.strictEqual(viewer.objectsData.structure.sse, null);
assert.strictEqual(viewer.objectsData.structure.sidechains, null);

// Second object, active switching, opacity cache & removal cleanup
const frameB = {
    coords: [[10, 0, 0], [13.8, 0, 0]],
    chains: ['B', 'B'],
    residue_numbers: [1, 2],
    position_names: ['ALA', 'VAL'],
    position_types: ['P', 'P'],
    plddts: [92, 91],
};
viewer.addObject('partner');
viewer.addFrame(frameB, 'partner');
assert.deepStrictEqual(Array.from(viewer.getObjectNames()), ['structure', 'partner']);
assert.strictEqual(viewer.getActiveObjectName(), 'partner');
assert.strictEqual(viewer.setActiveObject('missing'), false);
assert.strictEqual(viewer.setActiveObject('structure', { frame: 0, skipRender: true }), true);
assert.strictEqual(viewer.getActiveObjectName(), 'structure');
assert.strictEqual(viewer.getObjectFrame('partner', 0), frameB, 'getObjectFrame must return exact frame reference for non-active object');

viewer.setShownObjects(['structure', 'partner'], true);
assert.strictEqual(viewer.setObjectOpacity({ '0': 0.25 }, 'partner'), true);
assert(viewer.drawnOpacity() && viewer.drawnOpacity().size === 1, 'drawnOpacity should reflect partner opacity');
viewer.setContacts([[0, 1, 1.0]], 'structure');
assert.strictEqual(viewer.clearContacts('structure', { skipRender: true }), true);
assert.strictEqual(viewer.objectsData.structure.contacts, null);

assert.strictEqual(viewer.removeObject('partner', { skipRender: true }), true);
assert.strictEqual(viewer.removeObject('partner'), false);
assert.strictEqual(viewer.hasObject('partner'), false);
assert.deepStrictEqual(Array.from(viewer.getObjectNames()), ['structure']);
assert.strictEqual(viewer.drawnOpacity(), null, 'removing object must invalidate drawnOpacity cache');
assert.strictEqual(viewer.removeObject('structure'), true);
assert.deepStrictEqual(Array.from(viewer.getObjectNames()), []);
assert.strictEqual(viewer.getActiveObjectName(), null);

viewer.dispose();
assert.strictEqual(typeof sb.window.py2dmolCartoonGPU.prewarmGL, 'function', 'py2dmolCartoonGPU must expose prewarmGL');
const occ = sb.window.py2dmolCartoonGPU.occStats();
assert.strictEqual(typeof occ.groupFrames, 'number', 'occStats must expose groupFrames');
assert.strictEqual(typeof occ.groupPanes, 'number', 'occStats must expose groupPanes');
assert.strictEqual(typeof occ.voPanes, 'number', 'occStats must expose voPanes');
assert.strictEqual(typeof sb.window.py2dmolCartoonGPU.__internals.bucketDim, 'function', 'bucketDim helper must be exposed on __internals');
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(256), 256);
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(512), 512);
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(600), 1024);
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(1200), 2048);
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(2200), 4096);
console.log('host_interface: ok');
