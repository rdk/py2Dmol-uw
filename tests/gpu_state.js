// Node mock-WebGL2 baseline tests for src/cartoon/paintgl.js and paintgl_layers.js (TEST-5).
// Drives real GPU render, tube render, owner release, and fallback paths via tests/lib/mock_gl.js.
'use strict';

const assert = require('assert');
const loadMockGL = require('./lib/mock_gl.js');

const DRAW_OPS = new Set(['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']);

function drawsIn(log) {
    return log.filter((e) => DRAW_OPS.has(e[0]));
}

function assertNoDeletedTexDraws(log, label) {
    for (const d of drawsIn(log)) {
        assert(!d[1].tex0del, `${label}: draw ${d[0]} bound deleted texture on unit 0`);
        assert(!d[1].tex1del, `${label}: draw ${d[0]} bound deleted texture on unit 1`);
    }
}

// 1. Context init & prewarmGL
{
    const H = loadMockGL();
    assert.strictEqual(H.G.available(), true, 'GPU painter should report available with WebGL2 mock');
    assert.strictEqual(
        H.G.prewarmGL({ minW: 512, minH: 512, prewarm: 'cartoon' }),
        true,
        'prewarmGL should succeed with mock WebGL2'
    );
    assert.strictEqual(H.G.hasGL(), true, 'hasGL should be true after prewarm');
    assert.strictEqual(H.state.contexts.length, 1, 'should allocate exactly one shared WebGL2 context');
}

// 2. Cartoon draw path
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 19);
    const A = H.mkRenderer(H.helix(20), segs);
    const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    H.log.length = 0;
    const ok = H.G.render(A, A.ctx, 400, 300, cols);
    assert.strictEqual(ok, true, 'cartoon render must return true');
    const draws = drawsIn(H.log);
    assert(draws.length > 0, 'cartoon render must emit WebGL2 draw calls');
    assertNoDeletedTexDraws(H.log, 'cartoon');
    const occ = H.G.occStats();
    assert(occ.appW >= 400 && occ.appH >= 300, `expected app backing >= 400x300, got ${occ.appW}x${occ.appH}`);
}

// 3. Tube draw path
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 11);
    const B = H.mkRenderer(H.helix(12, 0.5), segs);
    const cols = segs.map(() => ({ r: 220, g: 110, b: 70 }));
    const S = {
        order: Int32Array.from(segs.map((_, i) => i)),
        count: segs.length,
        segments: segs,
        segData: null,
        colors: cols,
        outlineWidthPx: 0,
        compose: null,
        object: B.objectsData.obj,
    };
    H.log.length = 0;
    const ok = H.G.renderTube(B, B.ctx, 400, 300, S);
    assert.strictEqual(ok, true, 'tube render must return true');
    const draws = drawsIn(H.log);
    assert(draws.length > 0, 'tube render must emit WebGL2 draw calls');
    assertNoDeletedTexDraws(H.log, 'tube');
}

// 4. releaseOwner cleanup and subsequent owner draw
{
    const H = loadMockGL();
    const segsA = H.bbSegs(0, 15);
    const segsC = H.bbSegs(0, 11);
    const A = H.mkRenderer(H.helix(16), segsA);
    const C = H.mkRenderer(H.helix(12, 1.2), segsC);
    const colsA = segsA.map(() => ({ r: 40, g: 180, b: 120 }));
    const colsC = segsC.map(() => ({ r: 180, g: 80, b: 190 }));

    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, colsA), true);
    H.G.releaseOwner(A);
    H.log.length = 0;
    assert.strictEqual(H.G.render(C, C.ctx, 400, 300, colsC), true);
    assert(drawsIn(H.log).length > 0, 'second owner render after releaseOwner must emit draws');
    assertNoDeletedTexDraws(H.log, 'post-releaseOwner');
}

// 5. noGL: true graceful fallback without throwing
{
    const H = loadMockGL({ noGL: true });
    const segs = H.bbSegs(0, 9);
    const A = H.mkRenderer(H.helix(10), segs);
    const cols = segs.map(() => ({ r: 100, g: 100, b: 100 }));
    assert.strictEqual(H.G.hasGL(), false, 'noGL should report hasGL() === false');
    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, cols), false, 'noGL render should return false cleanly');
    assert.strictEqual(H.G.available(), false, 'after getContext(webgl2) fails, available() must cache false');
    assert.strictEqual(H.G.hasGL(), false, 'noGL should still report hasGL() === false');
    assert.strictEqual(H.state.contexts.length, 0, 'noGL must not create any WebGL2 context');
}

// 6. Layers load cleanly and expose expected API + stats
{
    const H = loadMockGL({ layers: true });
    assert(H.Layers, 'window.py2dmolLayers must exist when layer modules are loaded');
    for (const method of [
        'hasActiveLayers',
        'expandRadius',
        'expandZRange',
        'beginSceneTarget',
        'compositeAndPresent',
        'compositeDeferred',
        'renderStandalone',
        'releaseSurface',
        'releaseShape',
        'releaseCloud',
        'releaseOwner',
        'releaseOwnerIfEmpty',
        'stats',
    ]) {
        assert.strictEqual(typeof H.Layers[method], 'function', `py2dmolLayers.${method} missing`);
    }
    const segs = H.bbSegs(0, 9);
    const A = H.mkRenderer(H.helix(10), segs);
    assert.strictEqual(H.Layers.hasActiveLayers(A), false);
    const st = H.Layers.stats();
    assert.strictEqual(typeof st.ownerCount, 'number');
    assert.strictEqual(typeof st.fboCount, 'number');
}

console.log('gpu_state: ALL PASSED');
