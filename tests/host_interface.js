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
    const localBin = path.join(ROOT, 'node_modules', '.bin', 'tsc');
    if (fs.existsSync(localBin)) return localBin;

    if (process.env.TSC_BIN && fs.existsSync(process.env.TSC_BIN)) {
        return process.env.TSC_BIN;
    }

    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    try {
        const hit = execFileSync(whichCmd, ['tsc'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
            .split(/\r?\n/)[0].trim();
        if (hit && fs.existsSync(hit)) return hit;
    } catch (_) {}

    return null;
}

function stripTsComments(src) {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function extractInterfaceBody(text, ifaceName) {
    const clean = stripTsComments(text);
    const re = new RegExp(`export\\s+interface\\s+${ifaceName}\\b[^\\{]*\\{`, 'm');
    const m = re.exec(clean);
    assert(m, `missing export interface ${ifaceName} in types/py2dmol.embed.d.ts`);
    let i = m.index + m[0].length;
    let depth = 1;
    while (i < clean.length && depth > 0) {
        const ch = clean[i];
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        i++;
    }
    assert.strictEqual(depth, 0, `unbalanced braces in interface ${ifaceName}`);
    return clean.slice(m.index + m[0].length, i - 1);
}

function parseInterfaceMembers(body) {
    const members = new Map();
    let depth = 0;
    for (const rawLine of body.split('\n')) {
        const line = rawLine.trim();
        if (depth === 0 && line) {
            const m = line.match(/^(?:readonly\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*(\??)\s*([(<:])(.*)$/);
            if (m) {
                const isFnType = m[3] === '(' || m[3] === '<' || /^\s*\([^)]*\)\s*=>/.test(m[4]);
                members.set(m[1], {
                    optional: m[2] === '?',
                    kind: isFnType ? 'method' : 'prop',
                });
            }
        }
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '{' || ch === '(') depth++;
            else if (ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
        }
    }
    return members;
}

// 1. Verify package.json wires "types": "types/py2dmol.embed.d.ts" and interface bodies declare the public contract
const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
assert.strictEqual(pkg.types, 'types/py2dmol.embed.d.ts', 'package.json must declare "types": "types/py2dmol.embed.d.ts"');

const dtsPath = path.join(ROOT, pkg.types);
assert(fs.existsSync(dtsPath), `missing declaration file: ${pkg.types}`);
const dtsText = fs.readFileSync(dtsPath, 'utf8');
assert(!dtsText.includes('\u2014'), `${pkg.types} must not contain U+2014 em-dash`);

const globalMembers = parseInterfaceMembers(extractInterfaceBody(dtsText, 'Py2DmolGlobal'));
const viewerMembers = parseInterfaceMembers(extractInterfaceBody(dtsText, 'Py2DmolViewer'));
const gpuMembers = parseInterfaceMembers(extractInterfaceBody(dtsText, 'Py2DmolCartoonGPU'));
const showOptsMembers = parseInterfaceMembers(extractInterfaceBody(dtsText, 'Py2DmolShowOptions'));
const prewarmOptsMembers = parseInterfaceMembers(extractInterfaceBody(dtsText, 'Py2DmolPrewarmGLOptions'));

for (const name of ['show', 'showAsync', 'mountGridAsync', 'syncCameras']) {
    assert(globalMembers.has(name) && globalMembers.get(name).kind === 'method', `${pkg.types} Py2DmolGlobal missing method ${name}`);
}
for (const name of [
    'hasObject', 'getObjectNames', 'getActiveObjectName', 'setActiveObject',
    'removeObject', 'clearAllObjects', 'getObjectFrameCount', 'getObjectFrame',
    'getObjectExtent', 'getObjectCenter', 'getViewCenter', 'getObjectStyle',
    'setStyleForObject', 'clearObjectRotation', 'clearObjectColors', 'clearContacts',
    'setObjectOpacity', 'addObject', 'addFrame', 'replaceFrame', 'updateFrameInPlace',
    'setFrame', 'showObjects', 'setShownObjects', 'drawnObjects', 'batch', 'render',
    'noteMotion', 'setClipSlab', 'setClipFade', 'clipSlabOn', 'clipTo',
    'setClipPlane', 'setClipPlanes', 'clearClipPlanes', 'getClipPlanes', 'clipPlanesOn', 'clipPlanesAccept',
    'orientToPoints', 'orientToPocket',
    'setSurface', 'setIsosurface', 'updateSurfaceStyle', 'setSurfaceCategoryState',
    'removeSurface', 'clearSurface', 'getSurface', 'getSurfaces',
    'surfaceMeshCacheStats', 'configureSurfaceMeshCache',
    'setPointCloud', 'updatePointCloudStyle', 'setPointCloudCategoryState',
    'removePointCloud', 'getPointCloudSummary', 'projectPointCloudToSurface', 'pickPointCloud',
    'setShapes', 'setVectors', 'updateShapesStyle', 'removeShapes', 'clearShapes', 'getShapes',
    'setLabels', 'updateLabelsStyle', 'removeLabels', 'clearLabels', 'getLabels',
    'validCamera', 'getCamera', 'setCamera', 'exportCameraJSON', 'importCameraJSON',
    'onCameraChange', 'onFrame', 'onDispose', 'setLigandLodPolicy', 'setWheelZoomPolicy', 'dispose',
]) {
    assert(viewerMembers.has(name) && viewerMembers.get(name).kind === 'method', `${pkg.types} Py2DmolViewer missing method ${name}`);
}
for (const name of ['available', 'hasGL', 'prewarmGL', 'isConstrained', 'occStats', 'invalidateOwner']) {
    assert(gpuMembers.has(name) && gpuMembers.get(name).kind === 'method', `${pkg.types} Py2DmolCartoonGPU missing method ${name}`);
}
assert(showOptsMembers.has('signal'), `${pkg.types} Py2DmolShowOptions missing signal`);
assert(prewarmOptsMembers.has('prewarm'), `${pkg.types} Py2DmolPrewarmGLOptions missing prewarm`);
assert(
    /export\s+type\s+Py2DmolClipTuple\s*=\s*\[\s*number\s*\|\s*null\s*,\s*number\s*\|\s*null\s*,\s*number\s*\]\s*;/.test(stripTsComments(dtsText)),
    `${pkg.types} missing Py2DmolClipTuple declaration`
);

// 2. Compile downstream TS fixture strictly against types/py2dmol.embed.d.ts (mandatory, no silent skip)
const fixturePath = path.join(ROOT, 'tests', 'fixtures', 'host_interface_check.ts');
assert(fs.existsSync(fixturePath), 'missing tests/fixtures/host_interface_check.ts');

const tscBin = findTsc();
if (!tscBin) {
    throw new Error('tsc binary not found (run: npm ci)');
}
execFileSync(tscBin, [
    '--noEmit',
    '--strict',
    '--target', 'ES2022',
    '--module', 'ESNext',
    '--moduleResolution', 'bundler',
    '--lib', 'ES2022,DOM',
    fixturePath,
], { cwd: ROOT, stdio: 'inherit' });
console.log(`PASS tsc strict compile (${tscBin})`);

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
        attrs: Object.create(null),
        children: [],
        _py2dmolRenderer: null,
        appendChild(child) { this.children.push(child); return child; },
        setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        removeAttribute(k) { delete this.attrs[k]; },
        hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
        addEventListener() {},
        removeEventListener() {},
        querySelector(sel) {
            if (sel === '[data-py2dmol-canvas]') {
                return this.children.find((c) => c && c.hasAttribute && c.hasAttribute('data-py2dmol-canvas')) || null;
            }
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
const hostDup1 = mkSandboxEl('dupBox');
const hostDup2 = mkSandboxEl('dupBox');
const hostGridB = mkSandboxEl('gridB');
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
    AbortController: typeof AbortController === 'function' ? AbortController : undefined,
    document: {
        createElement: (tag) => {
            const ctx = tag === 'canvas' ? mkSandboxCtx() : null;
            const listeners = new Map();
            const attrs = Object.create(null);
            const node = {
                id: '',
                tagName: String(tag || '').toUpperCase(),
                style: {},
                attrs,
                _listeners: listeners,
                width: 300,
                height: 300,
                getContext: (kind) => {
                    if (kind !== '2d') return null;
                    ctx.canvas = node;
                    return ctx;
                },
                appendChild() {},
                setAttribute(k, v) { attrs[k] = String(v); if (k === 'id') this.id = String(v); },
                getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
                removeAttribute(k) { delete attrs[k]; },
                hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
                addEventListener(type, fn) {
                    if (!listeners.has(type)) listeners.set(type, new Set());
                    listeners.get(type).add(fn);
                },
                removeEventListener(type, fn) {
                    const s = listeners.get(type);
                    if (s) s.delete(fn);
                },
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
        getElementById: (id) => (id === 'hostA' ? hostElA : (id === 'gridB' ? hostGridB : null)),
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
const surfPart = parts.find((p) => p && p.name === 'surface');
const pcPart = parts.find((p) => p && p.name === 'pointcloud');
const shapesPart = parts.find((p) => p && p.name === 'shapes');
const labelsPart = parts.find((p) => p && p.name === 'labels');
assert(clipPart && clipPart.proto, 'clip part missing in staged embed bundle');
assert(camPart && camPart.proto, 'camera part missing in staged embed bundle');
assert(surfPart && surfPart.proto, 'surface part missing in staged embed bundle');
assert(pcPart && pcPart.proto, 'pointcloud part missing in staged embed bundle');
assert(shapesPart && shapesPart.proto, 'shapes part missing in staged embed bundle');
assert(labelsPart && labelsPart.proto, 'labels part missing in staged embed bundle');
for (const m of ['setClipSlab', 'setClipFade', 'clipSlabOn', 'setClipPlane', 'setClipPlanes', 'clearClipPlanes', 'getClipPlanes', 'clipPlanesOn', 'clipPlanesAccept']) {
    assert.strictEqual(typeof clipPart.proto[m], 'function', `clipPart.proto.${m} missing`);
}
for (const m of ['getCamera', 'setCamera', 'exportCameraJSON', 'importCameraJSON', 'validCamera', 'orientToPoints', 'orientToPocket']) {
    assert.strictEqual(typeof camPart.proto[m], 'function', `camPart.proto.${m} missing`);
}
for (const m of ['setSurface', 'setIsosurface', 'updateSurfaceStyle', 'setSurfaceCategoryState', 'removeSurface', 'clearSurface', 'getSurface', 'getSurfaces', 'surfaceMeshCacheStats', 'configureSurfaceMeshCache']) {
    assert.strictEqual(typeof surfPart.proto[m], 'function', `surfPart.proto.${m} missing`);
}
for (const m of ['setPointCloud', 'updatePointCloudStyle', 'setPointCloudCategoryState', 'removePointCloud', 'getPointCloudSummary', 'projectPointCloudToSurface', 'pickPointCloud']) {
    assert.strictEqual(typeof pcPart.proto[m], 'function', `pcPart.proto.${m} missing`);
}
for (const m of ['setShapes', 'setVectors', 'updateShapesStyle', 'removeShapes', 'clearShapes', 'getShapes']) {
    assert.strictEqual(typeof shapesPart.proto[m], 'function', `shapesPart.proto.${m} missing`);
}
for (const m of ['setLabels', 'updateLabelsStyle', 'removeLabels', 'clearLabels', 'getLabels']) {
    assert.strictEqual(typeof labelsPart.proto[m], 'function', `labelsPart.proto.${m} missing`);
}
assert(sb.window.py2dmolLayers && typeof sb.window.py2dmolLayers.stats === 'function', 'window.py2dmolLayers.stats missing');
assert(sb.window.py2dmolSurfaceCache && typeof sb.window.py2dmolSurfaceCache.meshCacheStats === 'function', 'window.py2dmolSurfaceCache.meshCacheStats missing');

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
assert.strictEqual(viewer.setStyleForObject('missing', 'tube'), false);
assert.strictEqual(viewer.setStyleForObject('structure', 'invalid-style'), false);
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
// Runtime member parity checks for ALL declared Py2DmolGlobal, Py2DmolViewer & Py2DmolCartoonGPU members (HOST-5 / TEST-3)
for (const [m, meta] of globalMembers) {
    if (meta.kind === 'method') {
        assert.strictEqual(typeof sb.window.py2Dmol[m], 'function', `py2Dmol.${m} missing at runtime`);
        assert.strictEqual(sb.window.py2DmolUW[m], sb.window.py2Dmol[m], `py2DmolUW.${m} mismatch`);
    } else if (!meta.optional) {
        assert.notStrictEqual(sb.window.py2Dmol[m], undefined, `py2Dmol.${m} property missing at runtime`);
    }
}
for (const [m, meta] of viewerMembers) {
    if (meta.kind === 'method') {
        assert.strictEqual(typeof viewer[m], 'function', `Py2DmolViewer.${m} missing at runtime`);
    } else if (!meta.optional) {
        assert.notStrictEqual(viewer[m], undefined, `Py2DmolViewer.${m} property missing at runtime`);
    }
}

// HOST-3: addObject(existingWithFrames) switches active object when inactive
const cifSingleB = cifA.replace('data_testA', 'data_testB');
viewer.setActiveObject('structure', { frame: 0, skipRender: true });
assert.strictEqual(viewer.getActiveObjectName(), 'structure');
viewer.addObject('partner');
assert.strictEqual(viewer.getActiveObjectName(), 'partner', 'HOST-3: addObject(existing) switches active object');

// HOST-4: test new public host methods replacing private properties
assert.strictEqual(sb.window.py2Dmol.getViewer(hostElA), viewer, 'getViewer returns mounted viewer');
const vmMetrics = viewer.getViewMetrics();
assert(vmMetrics && 'scale' in vmMetrics && 'center' in vmMetrics && 'wholeSceneSpan' in vmMetrics);
assert.strictEqual(viewer.setViewSpanState({ wholeSceneSpan: false, baseHalf: { x: 8, y: 9 } }), true);
const afterSpanMetrics = viewer.getViewMetrics();
assert.strictEqual(afterSpanMetrics.wholeSceneSpan, false);
assert.strictEqual(afterSpanMetrics.baseHalf.x, 8);
assert.strictEqual(afterSpanMetrics.baseHalf.y, 9);
const baseVpScale = viewer.getViewportScale(300, 300, 'partner');
assert(baseVpScale > 0);
viewer.setViewportScaleTransform((s) => s * 2);
assert(Math.abs(viewer.getViewportScale(300, 300, 'partner') - baseVpScale * 2) < 1e-6);
viewer.setViewportScaleTransform(null);
assert.strictEqual(viewer.isProbeMode(), false);
viewer.setProbeMode(true);
assert.strictEqual(viewer.isProbeMode(), true);
let extSyncHits = 0;
const unsubExtSync = viewer.onExternalCameraSync(() => { extSyncHits++; });
viewer.notifyExternalCameraSync();
assert.strictEqual(extSyncHits, 1);
unsubExtSync();
viewer.notifyExternalCameraSync();
assert.strictEqual(extSyncHits, 1);
let rotHits = 0;
const unsubRot = viewer.onAutoRotateChange((on) => { rotHits += on ? 1 : -1; });
viewer.setAutoRotate(true);
assert.strictEqual(viewer.isAutoRotating(), true);
assert.strictEqual(rotHits, 1);
viewer.setAutoRotate(false);
assert.strictEqual(viewer.isAutoRotating(), false);
assert.strictEqual(rotHits, 0);
unsubRot();
viewer.setGpuDirectMode('scratch');
assert.strictEqual(viewer.getGpuDirectMode(), 'scratch');
assert.throws(() => viewer.setGpuDirectMode('bogus'), /invalid mode/);
viewer.setCartoonDetail(4, { explicit: true });
assert.strictEqual(viewer.cartoonDetail, 4);
assert.strictEqual(viewer._cartoonDetailExplicit, true);
assert.strictEqual(viewer.isBatching(), false);
viewer.batch(() => {
    assert.strictEqual(viewer.isBatching(), true);
});
assert.strictEqual(viewer.isBatching(), false);
viewer.invalidateCaches({ geometry: true, shadows: true, gpuFast: true });
viewer.addObject('host4_tmp');
viewer.addFrame({
    coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 1, 0]],
    chains: ['C', 'C', 'C'],
    residue_numbers: [1, 2, 3],
    position_names: ['ALA', 'GLY', 'SER'],
    position_types: ['P', 'P', 'P'],
}, 'host4_tmp');
viewer.replaceFrame(
    { coords: [[0, 0, 0], [3.8, 0, 0]] },
    'host4_tmp',
    { resetObject: true, setFrame: false }
);
viewer.removeObject('host4_tmp', { skipRender: true });
viewer.setActiveObject('partner', { frame: 0, skipRender: true });
assert.strictEqual(cifSingleB.length > 0, true);
assert.strictEqual(viewer.setActiveObject('missing'), false);
assert.strictEqual(viewer.setActiveObject('structure', { frame: 0, skipRender: true }), true);
assert.strictEqual(viewer.getActiveObjectName(), 'structure');
assert.strictEqual(viewer.coords.length, 4);
assert.strictEqual(viewer.setActiveObject('partner', { frame: 0, skipRender: true }), true);
assert.strictEqual(viewer.getActiveObjectName(), 'partner');
assert.strictEqual(viewer.coords.length, 2);
assert.strictEqual(viewer.coords[0].x, 10);
assert.strictEqual(viewer.getObjectFrame('partner', 0), frameB, 'getObjectFrame must return exact frame reference for non-active object');

viewer.setShownObjects(['structure', 'partner'], true);
assert.strictEqual(viewer.setObjectOpacity({ '0': 0.25 }, 'partner'), true);
assert(viewer.drawnOpacity() && viewer.drawnOpacity().size === 1, 'drawnOpacity should reflect partner opacity');
viewer.setContacts([[0, 1, 1.0]], 'structure');
assert.strictEqual(viewer.clearContacts('structure', { skipRender: true }), true);
assert.strictEqual(viewer.objectsData.structure.contacts, null);

// Removing the active object while another remains must switch active object, reload coords, and update shownObjects
assert.strictEqual(viewer.removeObject('partner', { skipRender: true }), true);
assert.strictEqual(viewer.removeObject('partner'), false);
assert.strictEqual(viewer.hasObject('partner'), false);
assert.deepStrictEqual(Array.from(viewer.getObjectNames()), ['structure']);
assert.strictEqual(viewer.getActiveObjectName(), 'structure');
assert.strictEqual(viewer.coords.length, 4);
assert.deepStrictEqual(Array.from(viewer.drawnObjects()), ['structure']);
assert.strictEqual(viewer.drawnOpacity(), null, 'removing object must invalidate drawnOpacity cache');
assert.strictEqual(viewer.removeObject('structure'), true);
assert.deepStrictEqual(Array.from(viewer.getObjectNames()), []);
assert.strictEqual(viewer.getActiveObjectName(), null);

let gpuReleaseCalls = 0;
const origReleaseOwner = sb.window.py2dmolCartoonGPU.releaseOwner;
sb.window.py2dmolCartoonGPU.releaseOwner = function (owner) {
    if (owner === viewer) gpuReleaseCalls++;
    return origReleaseOwner.apply(this, arguments);
};
const canvasBeforeDispose = viewer.canvas;
assert(canvasBeforeDispose && canvasBeforeDispose.getAttribute('data-py2dmol-canvas') === '1', 'LIFE-6: embed canvas carries data-py2dmol-canvas');
assert.strictEqual(canvasBeforeDispose.id, '', 'LIFE-6: embed canvas must not set fixed id="canvas"');
assert((canvasBeforeDispose._listeners.get('mousedown') || new Set()).size >= 1, 'canvas listeners attached before dispose');
try {
    viewer.dispose();
} finally {
    sb.window.py2dmolCartoonGPU.releaseOwner = origReleaseOwner;
}
assert(gpuReleaseCalls >= 1, 'viewer.dispose() must call py2dmolCartoonGPU.releaseOwner(viewer)');
assert.strictEqual(sb.window.py2Dmol.getViewer(hostElA), null, 'getViewer returns null after dispose');
for (const [, set] of canvasBeforeDispose._listeners) {
    assert.strictEqual(set.size, 0, 'LIFE-6: all canvas listeners detached on dispose');
}
for (const [m, meta] of gpuMembers) {
    if (meta.kind === 'method') {
        assert.strictEqual(typeof sb.window.py2dmolCartoonGPU[m], 'function', `py2dmolCartoonGPU.${m} missing at runtime`);
    }
}
const occ = sb.window.py2dmolCartoonGPU.occStats();
assert.strictEqual(typeof occ.groupFrames, 'number', 'occStats must expose groupFrames');
assert.strictEqual(typeof occ.groupPanes, 'number', 'occStats must expose groupPanes');
assert.strictEqual(typeof occ.voPanes, 'number', 'occStats must expose voPanes');
assert.strictEqual(typeof sb.window.py2dmolCartoonGPU.__internals.bucketDim, 'function', 'bucketDim helper must be exposed on __internals');
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(256), 256);
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(512), 512);
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(600), 768);
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(1200), 1280);
assert.strictEqual(sb.window.py2dmolCartoonGPU.__internals.bucketDim(2200), 2560);

// GL-18: scheduler must skip prewarmVO when registered viewers have useGPU: false
{
    const prevPrewarmVO = sb.window.py2dmolCartoonGPU.prewarmVO;
    let prewarmCalls = 0;
    sb.window.py2dmolCartoonGPU.prewarmVO = () => { prewarmCalls++; return false; };
    const fakeOffA = {
        useGPU: false, _gpuDirectMode: 'auto', canvas: null,
        autoRotate: false, isSpinning: false, isOrientAnimating: false,
        _orientAnim: null, _cameraMotion: null, _pendingReason: null,
    };
    const fakeOffB = Object.assign({}, fakeOffA);
    const fakeOnA = Object.assign({}, fakeOffA, { useGPU: true });
    try {
        sb.window.py2dmolScheduler.register(fakeOffA);
        sb.window.py2dmolScheduler.register(fakeOffB);
        assert.strictEqual(prewarmCalls, 0, 'GL-18: useGPU=false viewers must not trigger prewarmVO');
        sb.window.py2dmolScheduler.register(fakeOnA);
        assert.strictEqual(prewarmCalls, 1, 'GL-18 control: useGPU=true multi-viewer triggers prewarmVO');
    } finally {
        sb.window.py2dmolScheduler.unregister(fakeOffA);
        sb.window.py2dmolScheduler.unregister(fakeOffB);
        sb.window.py2dmolScheduler.unregister(fakeOnA);
        sb.window.py2dmolCartoonGPU.prewarmVO = prevPrewarmVO;
    }
}

// LIFE-4, LIFE-5 & LIFE-6: signal stripped, duplicate DOM IDs preserved, and mountGridAsync pre-validation + partial rollback
(async () => {
    if (typeof AbortController === 'function') {
        const ac = new AbortController();
        const vSig = await sb.window.py2Dmol.showAsync(hostElA, cifA, {
            width: 240, height: 240, controls: false, play: false, orient: false, signal: ac.signal,
        });
        assert.strictEqual('signal' in (vSig._registryConfig || {}), false, 'LIFE-4: signal removed from _registryConfig');
        assert.strictEqual('signal' in (sb.window.py2dmol_configs[vSig.viewerId] || {}), false, 'LIFE-4: signal removed from py2dmol_configs');
        vSig.dispose();
    }

    const vDup1 = sb.window.py2Dmol.show(hostDup1, cifA, { width: 200, height: 200, orient: false });
    const vDup2 = sb.window.py2Dmol.show(hostDup2, cifA, { width: 200, height: 200, orient: false });
    assert.strictEqual(vDup1._disposed, undefined, 'LIFE-6: duplicate element ID must not dispose first viewer');
    assert.strictEqual(vDup2._disposed, undefined, 'LIFE-6: second duplicate element ID stays live');
    assert.notStrictEqual(vDup1.viewerId, vDup2.viewerId, 'LIFE-6: distinct internal viewerIds allocated for colliding DOM IDs');
    assert.strictEqual(sb.window.py2Dmol.getViewer(hostDup1), vDup1);
    assert.strictEqual(sb.window.py2Dmol.getViewer(hostDup2), vDup2);
    vDup1.dispose();
    vDup2.dispose();

    // LIFE-5: up-front validation & cleanup on mountGridAsync rejection
    await assert.rejects(
        () => sb.window.py2Dmol.mountGridAsync([null], { controls: false }),
        /invalid item at index 0/
    );
    await assert.rejects(
        () => sb.window.py2Dmol.mountGridAsync([{ target: hostElA }], { controls: false }),
        /invalid or empty structure input at index 0/
    );
    await assert.rejects(
        () => sb.window.py2Dmol.mountGridAsync([{ target: 'noSuchTarget', text: cifA }], { controls: false }),
        /missing target at index 0/
    );

    const gridShared = await sb.window.py2Dmol.mountGridAsync(
        [{ target: hostElA, text: cifA }, { target: hostElA, text: cifSingleB }],
        { controls: false, play: false, orient: false }
    );
    assert.strictEqual(gridShared.length, 2);
    assert.strictEqual(gridShared[0], gridShared[1], 'LIFE-5: duplicate grid slots reference live winning viewer');
    assert(!gridShared[1]._disposed);
    gridShared[1].dispose();

    // Per-item AbortSignal aborted after parse settles must still block mounting that item
    {
        const workers = sb.window.py2dmolWorkers || (sb.window.py2dmolWorkers = {});
        const origParseTextAsync = workers.parseTextAsync;
        const itemCtrlA = new sb.AbortController();
        let releaseItemB = null;
        let callIdx = 0;
        workers.parseTextAsync = (payload, opts, fallback) => {
            const cur = callIdx++;
            if (cur === 0) {
                return Promise.resolve().then(() => fallback(payload, opts));
            }
            return new Promise((resolve) => {
                releaseItemB = () => resolve(fallback(payload, opts));
            });
        };
        try {
            const pGridAbort = sb.window.py2Dmol.mountGridAsync(
                [
                    { target: hostElA, text: cifA, options: { signal: itemCtrlA.signal } },
                    { target: hostGridB, text: cifSingleB },
                ],
                { controls: false, play: false, orient: false }
            );
            await new Promise((r) => setTimeout(r, 10));
            itemCtrlA.abort('item-A cancelled post-parse');
            assert.strictEqual(typeof releaseItemB, 'function', 'item B parser started cleanly');
            releaseItemB();
            await assert.rejects(
                () => pGridAbort,
                (err) => err && err.name === 'AbortError'
            );
            assert.strictEqual(sb.window.py2Dmol.getViewer(hostElA), null,
                'aborted grid item A must not remain mounted');
            assert.strictEqual(sb.window.py2Dmol.getViewer(hostGridB), null,
                'aborted grid must not leave item B mounted');
        } finally {
            workers.parseTextAsync = origParseTextAsync;
        }
    }

    // v3.3.0 host seam options propagation & onFrame check
    {
        const vHost = sb.window.py2Dmol.show(hostElA, cifA, {
            controls: false,
            play: false,
            orient: false,
            rendering: { ligandMinScale: 4.5, ligandsFlat: false },
            wheelZoom: { mode: 'exp', step: 0.0015 },
        });
        let frameEvents = 0;
        const unsubFrame = vHost.onFrame((ev) => {
            if (ev && ev.reason === 'host-check' && ev.frameSeq >= 1) frameEvents++;
        });
        assert.strictEqual(vHost.cartoonLigandMinScale, 4.5);
        assert.strictEqual(vHost.cartoonLigandsFlat, false);
        vHost.render('host-check');
        assert.strictEqual(frameEvents, 1, 'onFrame fires synchronously on render with metadata');
        unsubFrame();
        vHost.dispose();
    }

    // v3.3.2 pre-parsed frame(s) mount support & public clearObjectColors()
    {
        const singleFrame = sb.window.py2Dmol.frameFromText(cifA);
        const origCoords = singleFrame.coords;
        const vSingle = sb.window.py2Dmol.show(hostElA, singleFrame, {
            controls: false,
            play: false,
            orient: false,
        });
        assert(vSingle && vSingle.hasObject('structure'), 'py2Dmol.show accepts single pre-parsed frame');
        assert.strictEqual(singleFrame.coords, origCoords, 'single pre-parsed frame input is not mutated');

        vSingle.setColor('#ff0000', { positions: [0] });
        assert(vSingle.objectsData[vSingle.currentObjectName].color, 'setColor writes object color overrides');
        assert.strictEqual(vSingle.clearObjectColors(), true, 'clearObjectColors removes explicit overrides');
        assert.strictEqual(vSingle.objectsData[vSingle.currentObjectName].color, undefined);
        vSingle.dispose();

        const multiFrames = sb.window.py2Dmol.framesFromText(cifA);
        const vMulti = sb.window.py2Dmol.show(hostElA, multiFrames, {
            controls: false,
            play: false,
            orient: false,
        });
        assert(vMulti && vMulti.hasObject('structure'), 'py2Dmol.show accepts array of pre-parsed frames');
        vMulti.dispose();
    }

    // WORKER-6: mountGridAsync skips prewarm for PDB-only grids and counts only worker-eligible items
    {
        const workers = sb.window.py2dmolWorkers || (sb.window.py2dmolWorkers = {});
        const origPrewarm = workers.prewarm;
        const prewarmCounts = [];
        workers.prewarm = (n) => { prewarmCounts.push(n); return 0; };
        const pdbTiny = 'ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 90.00           C\nEND\n';
        try {
            const gPdb = await sb.window.py2Dmol.mountGridAsync(
                [{ target: hostElA, text: pdbTiny }, { target: hostGridB, text: pdbTiny }],
                { controls: false, play: false, orient: false }
            );
            assert.strictEqual(prewarmCounts.length, 0, 'WORKER-6: PDB-only grid must not call prewarm');
            gPdb.forEach((v) => v.dispose());

            const gMixed = await sb.window.py2Dmol.mountGridAsync(
                [{ target: hostElA, text: pdbTiny }, { target: hostGridB, text: cifA }],
                { controls: false, play: false, orient: false }
            );
            assert.deepStrictEqual(prewarmCounts, [1], 'WORKER-6: mixed grid prewarms only worker-eligible CIF/BCIF count');
            gMixed.forEach((v) => v.dispose());
        } finally {
            workers.prewarm = origPrewarm;
        }
    }

    // R4: embed.cpu bundle satisfies full declared Py2DmolGlobal & Py2DmolViewer contract via safe no-op stubs
    {
        const cpuBundlePath = path.join(ROOT, 'py2Dmol', 'resources', 'bundles', 'py2Dmol.embed.cpu.min.js');
        assert(fs.existsSync(cpuBundlePath), `missing staged CPU bundle: ${cpuBundlePath}`);
        const cpuEl = mkSandboxEl('cpuHost');
        const cpuSb = {
            addEventListener() {},
            dispatchEvent() {},
            removeEventListener() {},
            console: { log() {}, warn() {}, error(...a) { console.error('[cpu-sb]', ...a); } },
            performance: { now: () => 0 },
            navigator: {},
            Event: function (name) { this.name = name || ''; },
            CustomEvent: function (name, init) { this.name = name || ''; this.detail = init && init.detail; },
            TextDecoder,
            document: {
                createElement: sb.document.createElement,
                getElementById: (id) => (id === 'cpuHost' ? cpuEl : null),
                querySelector: () => null,
                querySelectorAll: () => [],
                addEventListener() {},
                removeEventListener() {},
                dispatchEvent() {},
                head: { appendChild() {} },
                body: { appendChild() {} },
                documentElement: { style: {} },
            },
            requestAnimationFrame: () => 0,
            cancelAnimationFrame() {},
            setTimeout,
            clearTimeout,
            devicePixelRatio: 1,
            getComputedStyle: () => ({ position: 'static', borderRadius: '0px', getPropertyValue: () => '' }),
        };
        cpuSb.window = cpuSb;
        cpuSb.self = cpuSb;
        cpuSb.globalThis = cpuSb;
        vm.createContext(cpuSb);
        vm.runInContext(fs.readFileSync(cpuBundlePath, 'utf8'), cpuSb, { filename: 'py2Dmol.embed.cpu.min.js' });
        const cpuViewer = cpuSb.window.py2Dmol.show(cpuEl, cifA, { controls: false, play: false, orient: false });
        for (const [m, meta] of globalMembers) {
            if (meta.kind === 'method') {
                assert.strictEqual(typeof cpuSb.window.py2Dmol[m], 'function', `embed.cpu py2Dmol.${m} missing`);
            } else if (!meta.optional) {
                assert.notStrictEqual(cpuSb.window.py2Dmol[m], undefined, `embed.cpu py2Dmol.${m} prop missing`);
            }
        }
        for (const [m, meta] of viewerMembers) {
            if (meta.kind === 'method') {
                assert.strictEqual(typeof cpuViewer[m], 'function', `embed.cpu Py2DmolViewer.${m} missing`);
            } else if (!meta.optional) {
                assert.notStrictEqual(cpuViewer[m], undefined, `embed.cpu Py2DmolViewer.${m} prop missing`);
            }
        }
        assert.strictEqual(await cpuViewer.setSurface({}), null);
        assert.strictEqual(cpuViewer.updateSurfaceStyle({ opacity: 0.5 }), false);
        assert.deepStrictEqual(Object.assign({}, cpuViewer.getSurfaces()), {});
        assert.deepStrictEqual(Object.assign({}, cpuViewer.getShapes()), {});
        assert.strictEqual(cpuViewer.getShapes('x'), null);
        assert.strictEqual(cpuViewer.surfaceMeshCacheStats().entries, 0);
        cpuViewer.dispose();
    }

    console.log('host_interface: ok');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
