// Node smoke test for the cartoon renderer: loads cartoon/geom.js with
// window shims and a mock 2D context, renders synthetic structures, and
// asserts the invariants fixed in Aug 2026: no crash without overlayState, no
// NaN paint styles under cel + shadow-off, sheet flattening confined to its
// own chain, the protein-only fast path, and DNA base pairing.
//
//   node tests/smoke.js                 # test the source
//   node tests/smoke.js py2Dmol/resources/bundles/py2Dmol.notebook.min.js
//
'use strict';
const fs = require('fs');
const path = require('path');

// ...and the view scale, which cartoon/geom.js asks the renderer for rather
// than computing itself (it used to keep a third copy of the formula, and that
// copy was the one that ignored extentAspect). LIFTED from the source, so this
// harness scores the shipped arithmetic instead of a paraphrase of it.
const L__ = require('../lift.js');
const viewportScale = new Function(
    'return function ' + L__.method('_viewportScale'))();
// ...and the sibling it asks for the framing through. Lifted for the same
// reason: one answer, and this harness must score the shipped one.
const framingHalfSpan = new Function(
    'return function ' + L__.method('_viewHalfSpan'))();
// ...and the module-scope helper BOTH of those reach for. Third time this
// harness has had to learn about a new callee: the shipped code is lifted, so
// anything it calls has to be lifted too, and reimplementing it here would be
// the second convention setViewSpan exists to prevent.
global.halfSpanOf = new Function(
    'return ' + L__.topFunction('halfSpanOf'))();

global.window = {
    dispatchEvent: () => {},
    py2dmol_customColors: {},
};
global.Event = function Event(name) { this.name = name; };
// no document: pencil path must stay off (it checks typeof document)

// Optional argv[2] points at an alternate build (e.g. the .min.js bundle).
const srcFile = process.argv[2]
    || path.resolve(__dirname, '../../src/cartoon/geom.js');
if (path.basename(srcFile) === 'geom.js') {
    for (const _gf of ['geom_ss.js', 'geom_nucleic.js', 'geom_helpers.js', 'geom_sticks.js', 'geom_run.js', 'geom_palette.js']) {
        const _gp = path.join(path.dirname(srcFile), _gf);
        if (fs.existsSync(_gp)) eval(fs.readFileSync(_gp, 'utf8'));
    }
}
const src = fs.readFileSync(srcFile, 'utf8');
eval(src);
// ...AND THE PAINTER, which is a separate file now. Loading only the geometry
// leaves render() with no painter: it says so on the console and draws nothing,
// and every assertion here that counts fills reads 0 of 0 - a failure with no
// visible cause. Paired with whichever build argv[2] chose, so the minified run
// scores the minified painter rather than mixing the two.
// A BUNDLE ALREADY CONTAINS ITS PAINTER; a bare source file does not. argv[2]
// names a built artefact, and those are concatenations of everything the target
// needs - loading a second copy of the painter over one would register it twice.
if (!process.argv[2]) {
    eval(fs.readFileSync(
        path.resolve(__dirname, '../../src/cartoon/paint2d.js'), 'utf8'));
}
const cartoon = global.window.py2dmolCartoon;
if (!cartoon || !cartoon.render) throw new Error('plugin failed to load');

// ---- mock 2D context that records bad style assignments ----
function mkCtx() {
    const bad = [];
    // `grads` counts gradient objects handed to fillStyle and `fills` the
    // distinct solid colours: together they are how "is this surface smooth
    // or banded" becomes a number instead of a squint at a screenshot.
    const seen = { grads: 0, fills: new Set() };
    const ctx = {
        canvas: { width: 400, height: 400 },
        lineWidth: 1, lineJoin: 'round', lineCap: 'butt', miterLimit: 10,
        globalAlpha: 1, globalCompositeOperation: 'source-over',
        ops: 0,
        beginPath() { this.ops++; }, moveTo() {}, lineTo() {}, closePath() {},
        stroke() {}, fill() {}, arc() {},
        createLinearGradient() {
            return { addColorStop(t, c) { checkStyle(c); } };
        },
    };
    ctx.seen = seen;
    let _fill = '#000'; let _stroke = '#000';
    const checkStyle = (v) => {
        if (typeof v === 'string' && /NaN|undefined/.test(v)) bad.push(v);
    };
    Object.defineProperty(ctx, 'fillStyle', {
        get: () => _fill,
        set: (v) => {
            checkStyle(v);
            if (v && typeof v === 'object') seen.grads++;
            else if (typeof v === 'string') seen.fills.add(v);
            _fill = v;
        },
    });
    Object.defineProperty(ctx, 'strokeStyle', {
        get: () => _stroke,
        set: (v) => { checkStyle(v); _stroke = v; },
    });
    return { ctx, bad };
}

// ---- synthetic structures ----
// ideal alpha helix, n residues
function helix(n) {
    const out = [];
    for (let i = 0; i < n; i++) {
        const th = i * 100 * Math.PI / 180;
        out.push({ x: 2.3 * Math.cos(th), y: 2.3 * Math.sin(th), z: 1.5 * i });
    }
    return out;
}
// straight-ish coil chain starting at x0
function coil(n, x0) {
    const out = [];
    for (let i = 0; i < n; i++) {
        out.push({ x: x0 + 3.8 * i, y: 2.0 * Math.sin(i * 1.7), z: 1.5 * Math.cos(i * 1.3) });
    }
    return out;
}

// pleated beta strand: the zig-zag is what cartoon_flat_sheets exists to
// smooth out, so this is a chain flattening demonstrably MOVES
function strand(n) {
    const out = [];
    for (let i = 0; i < n; i++) {
        out.push({ x: 3.3 * i, y: (i % 2 ? 1.0 : -1.0), z: 0.4 * Math.sin(i * 0.6) });
    }
    return out;
}

function mkRenderer(coords, segments, opts) {
    const n = coords.length;
    const r = {
        coords,
        rotatedCoords: coords.map((c) => (Array.isArray(c)
            ? { x: c[0], y: c[1], z: c[2] } : c)),
        segmentIndices: segments,
        positionTypes: new Array(n).fill('P'),
        positionNames: new Array(n).fill('ALA'),
        _viewportScale: viewportScale,
        _viewHalfSpan: framingHalfSpan,
        viewerState: { extent: 30, zoom: 1, ortho: 1, focalLength: 100 },
        objectsData: { obj: { maxExtent: 30 } },
        currentObjectName: 'obj',
        currentFrame: 0,
        lineWidth: 3.0,
        visibilityMask: null,
        outlineMode: 'on',
        relativeOutlineWidth: 3,
        shadowEnabled: true,
        cartoonShade: 1,
        colorMode: 'chain',
        screenFrameId: 0,
        screenX: new Float64Array(n),
        screenY: new Float64Array(n),
        screenRadius: new Float64Array(n),
        screenValid: new Uint8Array(n),
        _calculateSegmentWidthMultiplier: () => 1,
    };
    Object.assign(r, opts || {});
    return r;
}

function bbSegs(runs) { // runs: array of [lo, hi] inclusive residue ranges
    const segs = [];
    for (const [lo, hi] of runs) {
        for (let i = lo; i < hi; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1 });
    }
    return segs;
}

const COL = { r: 100, g: 140, b: 220 };

let failures = 0;
function test(name, fn) {
    try { fn(); console.log('PASS', name); }
    catch (e) { failures++; console.log('FAIL', name, '-', e.message); }
}


function getFailures() { return failures; }
module.exports = {
    cartoon, mkCtx, helix, coil, strand, mkRenderer, bbSegs, COL, test,
    viewportScale, framingHalfSpan, getFailures,
};
