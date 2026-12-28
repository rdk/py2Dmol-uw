// Node mock-WebGL2 tests for src/cartoon/paintgl.js and paintgl_layers*.js (TEST-5 + Wave 1 regressions).
// Drives real GPU render, tube render, owner isolation, DirectGroup, shader fallbacks, and context loss via tests/lib/mock_gl.js.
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

function lastPaletteHead(H) {
    for (let i = H.log.length - 1; i >= 0; i--) {
        const e = H.log[i];
        if (DRAW_OPS.has(e[0]) && e[1].tex1) {
            const gl = H.state.contexts[H.state.contexts.length - 1];
            const tex = [...gl.__st.live].find((o) => o.id === e[1].tex1);
            return tex && tex.last ? tex.last.head.slice(0, 12) : null;
        }
    }
    return null;
}

function mkTestCloud(id) {
    return {
        id,
        visible: true,
        count: 3,
        positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
        radii: new Float32Array([1, 1, 1]),
        normals: null,
        colors: null,
        channels: { v: { values: new Float32Array([0.1, 0.5, 0.9]), vmin: 0, vmax: 1 } },
        activeChannel: 'v',
        categories: {},
        activeCategory: null,
        filterChannel: null,
        filterRange: null,
        colormap: 'viridis',
        reverse: false,
        colorMode: 'scalar',
        shape: 'sphere',
        depthMode: 'scene',
        space: 'world',
        opacity: 1.0,
        sizeScale: 1.0,
        radius: 1.0,
        vmin: 0,
        vmax: 1,
        solidColor: [0.36, 0.72, 1.0],
        scalarOpacity: null,
        geomVersion: 1,
        metaVersion: 1,
        sortDirty: true,
    };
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

// 7. GL-2: syncColormapTex returns isolated rev flags for shared colormaps
{
    const H = loadMockGL({ layers: true });
    assert.strictEqual(H.G.prewarmGL({ minW: 64, minH: 64 }), true);
    const gl = H.state.contexts[0];
    const aux = H.win.py2dmolLayerAux;
    const cmapMap = new Map();
    const recRev = aux.syncColormapTex(gl, cmapMap, 'viridis', true);
    const recFwd = aux.syncColormapTex(gl, cmapMap, 'viridis', false);
    assert.strictEqual(recRev.rev, 1.0, 'GL-2: reversed handle must keep rev === 1.0');
    assert.strictEqual(recFwd.rev, 0.0, 'GL-2: forward handle must have rev === 0.0');
    assert.strictEqual(recRev.tex, recFwd.tex, 'GL-2: shared texture handle reused');
}

// 8. GL-3: viewSpanOf slow path does not poison fast-path cache
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 9);
    const A = H.mkRenderer(H.helix(10), segs, {
        objectsData: { obj: { maxExtent: 20, frames: [{}] } },
        viewerState: { extent: null, zoom: 1, ortho: 1, focalLength: 100, rotation: H.I3(), center: null },
    });
    const r1 = H.G._layersBridge.viewSpanOf(A, true);
    assert.strictEqual(r1.half.x, 20);
    A.shownObjects = new Set(['obj', 'other']);
    A.drawnStats = () => ({ maxExtent: 60 });
    const r2 = H.G._layersBridge.viewSpanOf(A, true);
    assert.strictEqual(r2.half.x, 60);
    A.shownObjects = null;
    const r3 = H.G._layersBridge.viewSpanOf(A, true);
    assert.strictEqual(r3.half.x, 20, 'GL-3: returning to single-object mode must not return stale slow-path span');
}

// 9. GL-4 + GL-8: conservative-depth link fallback on point clouds & _passesScratch cleared in finally
{
    let throwOnPointDraw = false;
    const H = loadMockGL({
        layers: true,
        ext: { EXT_conservative_depth: {} },
        linkFail: (prog, shaders) => shaders.some(
            (s) => /gl_FragDepth/.test(s.src || '') && /GL_EXT_conservative_depth/.test(s.src || '')
        ),
        onDraw: (entry) => {
            if (throwOnPointDraw && entry[0] === 'drawElementsInstanced') {
                throw new Error('simulated-point-draw-boom');
            }
        },
    });
    const segs = H.bbSegs(0, 9);
    const A = H.mkRenderer(H.helix(10), segs);
    A._pointLayers = new Map([['c1', mkTestCloud('c1')]]);
    const cols = segs.map(() => ({ r: 100, g: 120, b: 140 }));

    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, cols), true, 'GL-4: point cloud should retry without conservativeDepth');
    assert.strictEqual(H.win.py2dmolLayerPoints.passesScratchCount(), 0, 'GL-8: _passesScratch must be empty after draw');

    // Now force exception inside draw and verify _passesScratch is still cleared by finally
    H.G.releaseOwner(A);
    throwOnPointDraw = true;
    const okErr = H.G.render(A, A.ctx, 400, 300, cols);
    assert.strictEqual(okErr, false);
    assert.strictEqual(H.win.py2dmolLayerPoints.passesScratchCount(), 0, 'GL-8: _passesScratch must be empty after draw error');
}

// 10. GL-6: linkProgs LINK_STATUS enforcement + SwiftShader clean fallback + tube fallback
{
    const HFail = loadMockGL({ linkFail: true });
    const segsFail = HFail.bbSegs(0, 9);
    const AFail = HFail.mkRenderer(HFail.helix(10), segsFail);
    const colsFail = segsFail.map(() => ({ r: 100, g: 100, b: 100 }));
    HFail.log.length = 0;
    assert.strictEqual(HFail.G.render(AFail, AFail.ctx, 400, 300, colsFail), false, 'GL-6: link failure must fail cleanly');
    assert.strictEqual(drawsIn(HFail.log).length, 0, 'GL-6: unlinked program must never emit draw calls');

    // SwiftShader clean shader link failure falls back to full cartoon shader
    let cleanFailHits = 0;
    let tubeConsFailHits = 0;
    const HClean = loadMockGL({
        rendererName: 'Google SwiftShader',
        ext: { EXT_conservative_depth: {} },
        linkFail: (prog, shaders) => {
            let hitClean = false;
            let hitCons = false;
            for (const s of shaders) {
                const src = s.src || '';
                if (/in vec3 vCol;/.test(src) && !/clipped\(vZv, vFade\)/.test(src)) hitClean = true;
                if (/GL_EXT_conservative_depth/.test(src)) hitCons = true;
            }
            if (hitClean) cleanFailHits++;
            if (hitCons) tubeConsFailHits++;
            return hitClean || hitCons;
        },
    });
    const segsClean = HClean.bbSegs(0, 9);
    const AClean = HClean.mkRenderer(HClean.helix(10), segsClean, { outlineMode: 'none' });
    const colsClean = segsClean.map(() => ({ r: 120, g: 180, b: 90 }));
    // Trigger cold software-GL detection + clean link fallback
    assert.strictEqual(HClean.G.render(AClean, AClean.ctx, 400, 300, colsClean), true);
    assert.strictEqual(HClean.G.render(AClean, AClean.ctx, 400, 300, colsClean), true, 'GL-6: clean failure falls back to full cartoon shader');
    const S = {
        order: Int32Array.from(segsClean.map((_, i) => i)),
        count: segsClean.length,
        segments: segsClean,
        segData: null,
        colors: colsClean,
        outlineWidthPx: 0,
        compose: null,
        object: AClean.objectsData.obj,
    };
    assert.strictEqual(HClean.G.renderTube(AClean, AClean.ctx, 400, 300, S), true, 'GL-6: tube conservative-depth failure falls back to plain tube shader');
    assert(cleanFailHits >= 1, `GL-6: expected cleanFailHits >= 1, got ${cleanFailHits}`);
    assert(tubeConsFailHits >= 1, `GL-6: expected tubeConsFailHits >= 1, got ${tubeConsFailHits}`);
}

// 11. GL-9: visSlots counter stays accurate across renders, resizes, and releaseOwner
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 19);
    const cols = segs.map(() => ({ r: 80, g: 120, b: 200 }));
    const A = H.mkRenderer(H.helix(20), segs);
    const B = H.mkRenderer(H.helix(20, 0.5), segs);
    A._highlightState = { selected: new Set([1, 2]) };
    A._highlightStateVersion = 1;
    B._highlightState = { hovered: new Set([3, 4]) };
    B._highlightStateVersion = 1;

    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, cols), true);
    assert.strictEqual(H.G.render(B, B.ctx, 400, 300, cols), true);
    assert.strictEqual(H.G.occStats().visSlots, 2, 'GL-9: two highlighted owners hold 2 vis slots');

    H.G.releaseOwner(A);
    assert.strictEqual(H.G.occStats().visSlots, 1, 'GL-9: releaseOwner(A) decrements visSlots to 1');
    H.G.releaseOwner(B);
    assert.strictEqual(H.G.occStats().visSlots, 0, 'GL-9: releaseOwner(B) decrements visSlots to 0');
}

// 12. GL-11: identical structure viewers keep isolated palettes and buffers across releaseOwner
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 19);
    const RED = { r: 255, g: 0, b: 0 };
    const BLUE = { r: 0, g: 0, b: 255 };
    const A = H.mkRenderer(H.helix(20), segs, { colorMode: 'ss' });
    const B = H.mkRenderer(H.helix(20), segs, { colorMode: 'chain' });
    const colsA = segs.map(() => RED);
    const colsB = segs.map(() => BLUE);

    // Baseline for B alone
    assert.strictEqual(H.G.render(B, B.ctx, 400, 300, colsB), true);
    const palBExpected = lastPaletteHead(H);
    H.G.invalidate();

    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, colsA), true);
    const palAExpected = lastPaletteHead(H);
    assert.strictEqual(H.G.render(B, B.ctx, 400, 300, colsB), true);
    const palBAfterA = lastPaletteHead(H);
    assert.deepStrictEqual(palBAfterA, palBExpected, 'GL-11: viewer B must upload its own palette even with same geometry');

    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, colsA), true);
    assert.deepStrictEqual(lastPaletteHead(H), palAExpected, 'GL-11: viewer A must restore its own palette');

    // Alternating after warmup must not rebuild meshes and releaseOwner(A) must not break B
    const buildsWarm = H.win.__faceBuilds || 0;
    assert.strictEqual(H.G.render(B, B.ctx, 400, 300, colsB), true);
    assert.strictEqual(H.win.__faceBuilds || 0, buildsWarm, 'GL-11: cached B mesh reuses without rebuild');

    H.G.releaseOwner(A);
    H.log.length = 0;
    assert.strictEqual(H.G.render(B, B.ctx, 400, 300, colsB), true);
    assertNoDeletedTexDraws(H.log, 'GL-11 post-releaseOwner(A)');
    assert.deepStrictEqual(lastPaletteHead(H), palBExpected, 'GL-11: viewer B palette intact after releaseOwner(A)');
}

// 13. GL-12: tube viewer resMap never leaks into another viewer's cartoon frame
{
    const H = loadMockGL();
    const COL = { r: 100, g: 140, b: 220 };
    const segsA = H.bbSegs(0, 39);
    const segsB = H.bbSegs(0, 9);
    const A = H.mkRenderer(H.helix(40), segsA, { currentObjectName: 'obj' });
    A._highlightState = { selected: new Set([30, 31, 32, 33, 34, 35]) };
    A._highlightStateVersion = 1;
    const B = H.mkRenderer(H.helix(10, 1.0), segsB);
    const colsA = segsA.map(() => COL);
    const colsB = segsB.map(() => COL);

    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, colsA), true);
    const gl = H.state.contexts[H.state.contexts.length - 1];
    const S = {
        order: Int32Array.from(segsB.map((_, i) => i)),
        count: segsB.length,
        segments: segsB,
        segData: null,
        colors: colsB,
        outlineWidthPx: 0,
        compose: null,
        object: B.objectsData.obj,
    };
    assert.strictEqual(H.G.renderTube(B, B.ctx, 400, 300, S), true);

    H.log.length = 0;
    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, colsA), true);
    const drawA2 = drawsIn(H.log).find((e) => e[0] === 'drawElementsInstanced');
    assert(drawA2, 'expected cartoon draw on frame 2');
    const visTexObj = [...gl.__st.live].find((o) => o.id === drawA2[1].tex0);
    const progObj = [...gl.__st.live].find((o) => o.id === drawA2[1].prog);
    assert(visTexObj && visTexObj.w >= 40, `GL-12: expected vis texture width >= 40, got ${visTexObj && visTexObj.w}`);
    assert.strictEqual(progObj && progObj.uniforms && progObj.uniforms.uVisN, 40, 'GL-12: uVisN must equal 40 for viewer A');
}

// 14. GL-13: contactKeyOf hashes full strings and selector objects
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 19);
    const cols = segs.map(() => ({ r: 100, g: 140, b: 220 }));
    const A = H.mkRenderer(H.helix(20), segs);
    A.objectsData.obj.contacts = [[{ chain: 'AA', res: 1 }, { chain: 'AA', res: 2 }]];
    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, cols), true);
    const b1 = H.win.__faceBuilds || 0;

    A.objectsData.obj.contacts = [[{ chain: 'AB', res: 1 }, { chain: 'AB', res: 2 }]];
    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, cols), true);
    assert((H.win.__faceBuilds || 0) > b1, 'GL-13: changing selector contact from AA to AB must trigger mesh rebuild');
}

// 15. GL-14: frame exception keeps shared WebGL2 context and latches after 3 failures
{
    let throwThisDraw = false;
    let drawAttempts = 0;
    const H = loadMockGL({
        onDraw: (entry) => {
            if (entry[0] === 'drawElementsInstanced') {
                drawAttempts++;
                if (throwThisDraw) throw new Error('injected-frame-error');
            }
        },
    });
    const segs = H.bbSegs(0, 15);
    const cols = segs.map(() => ({ r: 90, g: 130, b: 210 }));
    const A = H.mkRenderer(H.helix(16), segs);
    const B = H.mkRenderer(H.helix(16, 0.7), segs);

    assert.strictEqual(H.G.render(B, B.ctx, 400, 300, cols), true);
    assert.strictEqual(H.state.contexts.length, 1);

    drawAttempts = 0;
    throwThisDraw = true;
    for (let i = 0; i < 10; i++) {
        assert.strictEqual(H.G.render(A, A.ctx, 400, 300, cols), false);
    }
    assert.strictEqual(H.state.contexts.length, 1, 'GL-14: frame exceptions must NOT recreate the shared WebGL2 context');
    assert.strictEqual(drawAttempts, 3, `GL-14: renderer must latch to 2D after 3 failures, got ${drawAttempts} draw attempts`);

    throwThisDraw = false;
    assert.strictEqual(H.G.render(B, B.ctx, 400, 300, cols), true, 'GL-14: healthy sibling viewer continues rendering on same context');
    assert.strictEqual(H.state.contexts.length, 1);
}

// 16. GL-15 + GL-20: multi-host DirectGroup, dynamic RO, freeze snapshot, and paper transparency reset
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 15);
    const cols = segs.map(() => ({ r: 100, g: 140, b: 220 }));
    const mkHost = () => {
        const el = H.mkEl('div');
        H.body.appendChild(el);
        el.rect = { left: 0, top: 0, width: 900, height: 320 };
        el.clientWidth = 900;
        el.clientHeight = 320;
        return el;
    };
    const mkGroupViewer = (hostEl, left) => {
        const r = H.mkRenderer(H.helix(16), segs, { _gpuDirectMode: 'auto' });
        hostEl.appendChild(r.canvas.parentNode);
        r.canvas.rect = { left, top: 10, width: 400, height: 300 };
        return r;
    };

    const host1 = mkHost();
    const host2 = mkHost();
    const a = mkGroupViewer(host1, 10);
    const b = mkGroupViewer(host1, 420);
    const c = mkGroupViewer(host2, 10);
    const d = mkGroupViewer(host1, 830);

    H.G.joinDirectGroup(host1, a);
    H.G.joinDirectGroup(host1, b);
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    assert.strictEqual(H.G.render(b, b.ctx, 400, 300, cols), true);
    const pBefore = H.G.occStats().groupPresents;

    // Joining host2 must NOT dissolve host1
    H.G.joinDirectGroup(host2, c);
    assert(
        host1.children.some((ch) => ch.attrs && ch.attrs['data-py2dmol-group-layer'] !== undefined),
        'GL-15: host1 group layer must remain mounted after host2 joins'
    );
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    assert.strictEqual(H.G.render(b, b.ctx, 400, 300, cols), true);
    assert.strictEqual(H.G.occStats().groupPresents, pBefore + 2, 'GL-15: host1 keeps presenting after host2 joins');

    // Rendering host2 freezes host1 panes via destination-over drawImage and presents host2
    const opsBefore = a.ctx.ops.filter((op) => op[0] === 'drawImage').length;
    assert.strictEqual(H.G.render(c, c.ctx, 400, 300, cols), true);
    const opsAfter = a.ctx.ops.filter((op) => op[0] === 'drawImage').length;
    assert(opsAfter > opsBefore, 'GL-15: switching to host2 freezes active host1 frames onto viewer 2D canvas');
    assert(
        host2.children.some((ch) => ch.attrs && ch.attrs['data-py2dmol-group-layer'] !== undefined),
        'GL-15: host2 mounts its own group layer wrap'
    );

    // GL-20: changing canvas background after initial present resets back to transparent & preserves paper for exit
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    a.canvas.style.background = '#000000';
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    assert.strictEqual(a.canvas.style.background, 'transparent', 'GL-20: opaque canvas background must be reset on present');

    // Dynamic ResizeObserver observes late-joined d and unobserves removed b
    H.G.joinDirectGroup(host1, d);
    const host1Ro = H.state.resizeObservers.find((ro) => ro.observed.includes(host1));
    assert(host1Ro && host1Ro.observed.includes(d.canvas), 'GL-15: ResizeObserver must dynamically observe late-joined canvas');
    H.G.leaveDirectGroup(b);
    assert(!host1Ro.observed.includes(b.canvas), 'GL-15: ResizeObserver must unobserve removed viewer canvas');

    H.G.leaveDirectGroup(a);
    assert.strictEqual(a.canvas.style.background, '#000000', 'GL-20: leaving directGroup restores latest opaque paper');
    H.G.releaseDirectGroup();
}

// 17. GL-16: webglcontextlost wakes all tracked viewers so directly presented panes redraw
{
    const H = loadMockGL();
    const woke = [];
    H.win.py2dmolScheduler = { markDirty(v, reason) { woke.push({ v, reason }); } };
    const segs = H.bbSegs(0, 11);
    const cols = segs.map(() => ({ r: 100, g: 140, b: 220 }));
    const a = H.mkRenderer(H.helix(12), segs, { _gpuDirectMode: 'auto' });
    a.canvas.rect = { left: 0, top: 0, width: 400, height: 300 };

    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    const gl = H.state.contexts[0];
    const appCanvas = gl.canvas;
    appCanvas.dispatch('webglcontextlost', { preventDefault() {} });
    assert.strictEqual(H.G.hasGL(), false, 'webglcontextlost must clear active GL state');
    assert(
        woke.some((w) => w.v === a && w.reason === 'webglcontextlost'),
        'GL-16: webglcontextlost must schedule redraw for tracked direct viewer'
    );
}

function mkTestMesh(vertCount) {
    const vc = Math.max(4, vertCount | 0);
    const positions = new Float32Array(vc * 3);
    const normalsOct = new Int16Array(vc * 2);
    const enclosure = new Uint8Array(vc * 4);
    const resIds = new Float32Array(vc);
    for (let i = 0; i < vc; i++) {
        positions[i * 3] = (i % 2) * 2;
        positions[i * 3 + 1] = ((i >> 1) % 2) * 2;
        positions[i * 3 + 2] = 0;
        normalsOct[i * 2] = 0;
        normalsOct[i * 2 + 1] = 32767;
        enclosure[i * 4 + 3] = 255;
        resIds[i] = i % 8;
    }
    const use32 = vc > 65535;
    const indices = use32 ? new Uint32Array([0, 1, 2, 1, 3, 2]) : new Uint16Array([0, 1, 2, 1, 3, 2]);
    return Object.freeze({
        positions,
        normalsOct,
        enclosure,
        resIds,
        indices,
        indexBits: use32 ? 32 : 16,
        vertexCount: vc,
        triCount: 2,
        centre: [1, 1, 0],
        radius: 2,
    });
}

// 18. GL-1: Multi-size FBO bucket pool avoids thrash over 10 alternating frames and MSAA blits params.w x params.h
{
    const H = loadMockGL({ layers: true });
    const segs = H.bbSegs(0, 9);
    const cols = segs.map(() => ({ r: 100, g: 160, b: 220 }));
    const mesh = mkTestMesh(4);
    const sizes = [[300, 200], [420, 320], [600, 400]];
    const viewers = sizes.map(([w, h], idx) => {
        const v = H.mkRenderer(H.helix(10, idx * 0.3), segs, {
            _surfaceLayers: new Map([[
                's0',
                {
                    id: 's0',
                    enabled: true,
                    opacity: 0.5,
                    style: 'solid',
                    colorMode: 'solid',
                    solidColor: [0.6, 0.7, 0.8],
                    mesh,
                },
            ]]),
        });
        v.canvas.width = w;
        v.canvas.height = h;
        v.canvas.clientWidth = w;
        v.canvas.clientHeight = h;
        return v;
    });
    for (const v of viewers) {
        assert.strictEqual(H.G.render(v, v.ctx, v.canvas.width, v.canvas.height, cols), true);
    }
    const multiStats = H.Layers.stats();
    assert.strictEqual(multiStats.fboCount, 1, `GL-1: 3 ascending pane sizes must coalesce into high-water FBO bucket, got ${multiStats.fboCount}`);
    assert.strictEqual(multiStats.fboW, 600, `GL-1: expected high-water fboW=600, got ${multiStats.fboW}`);
    assert.strictEqual(multiStats.fboH, 400, `GL-1: expected high-water fboH=400, got ${multiStats.fboH}`);
    H.log.length = 0;
    for (let f = 0; f < 10; f++) {
        for (const v of viewers) {
            assert.strictEqual(H.G.render(v, v.ctx, v.canvas.width, v.canvas.height, cols), true);
        }
    }
    const fboCreates = H.log.filter((e) => e[0] === 'createFramebuffer').length;
    assert.strictEqual(fboCreates, 0, `GL-1: expected 0 createFramebuffer calls across 10 multi-size frames, got ${fboCreates}`);
    H.log.length = 0;
    assert.strictEqual(H.G.render(viewers[0], viewers[0].ctx, 300, 200, cols), true);
    const blits = H.log.filter((e) => e[0] === 'blitFramebuffer');
    assert(blits.length > 0, 'GL-1: MSAA resolve must emit blitFramebuffer');
    for (const b of blits) {
        assert.strictEqual(b[3], 300, `GL-1: MSAA blit sx1 must equal params.w (300), got ${b[3]}`);
        assert.strictEqual(b[4], 200, `GL-1: MSAA blit sy1 must equal params.h (200), got ${b[4]}`);
        assert.strictEqual(b[7], 300, `GL-1: MSAA blit dx1 must equal params.w (300), got ${b[7]}`);
        assert.strictEqual(b[8], 200, `GL-1: MSAA blit dy1 must equal params.h (200), got ${b[8]}`);
    }
    // Standalone surface at smaller viewport reuses the same unified bucket without creating a :0 duplicate
    viewers[0]._surfaceLayers.get('s0').hideCartoon = true;
    H.log.length = 0;
    assert.strictEqual(H.Layers.renderStandalone(viewers[0], viewers[0].ctx, 300, 200), true);
    assert.strictEqual(H.log.filter((e) => e[0] === 'createFramebuffer').length, 0, 'GL-1: standalone reuses MSAA bucket');
    assert.strictEqual(H.Layers.stats().fboCount, 1, 'GL-1: standalone keeps fboCount === 1');

    // Exact-first FBO sizing under low pool pressure (600x520 stays 600x520, not 640x640)
    const HExact = loadMockGL({ layers: true });
    const vExact = HExact.mkRenderer(HExact.helix(10, 0.2), segs, {
        _surfaceLayers: new Map([[
            's0',
            {
                id: 's0',
                enabled: true,
                opacity: 0.5,
                style: 'solid',
                colorMode: 'solid',
                solidColor: [0.6, 0.7, 0.8],
                mesh,
            },
        ]]),
    });
    vExact.canvas.width = 600;
    vExact.canvas.height = 520;
    vExact.canvas.clientWidth = 600;
    vExact.canvas.clientHeight = 520;
    assert.strictEqual(HExact.G.render(vExact, vExact.ctx, 600, 520, cols), true);
    const exStats = HExact.Layers.stats();
    assert.strictEqual(exStats.fboW, 600, `GL-1 exact-first: expected fboW=600, got ${exStats.fboW}`);
    assert.strictEqual(exStats.fboH, 520, `GL-1 exact-first: expected fboH=520, got ${exStats.fboH}`);

    // 10 distinct pane sizes transition to quantized fallback at MAX_FBO_BUCKETS without frame-to-frame FBO thrash
    const tenSizes = [
        [300, 200], [310, 200], [320, 200], [330, 200], [340, 200],
        [350, 200], [360, 200], [370, 200], [385, 200], [395, 200],
    ];
    const tenViewers = tenSizes.map(([w, h], idx) => {
        const v = HExact.mkRenderer(HExact.helix(10, idx * 0.2), segs, {
            _surfaceLayers: new Map([[
                's0',
                {
                    id: 's0',
                    enabled: true,
                    opacity: 0.5,
                    style: 'solid',
                    colorMode: 'solid',
                    solidColor: [0.6, 0.7, 0.8],
                    mesh,
                },
            ]]),
        });
        v.canvas.width = w; v.canvas.height = h;
        v.canvas.clientWidth = w; v.canvas.clientHeight = h;
        return v;
    });
    for (const v of tenViewers) {
        assert.strictEqual(HExact.G.render(v, v.ctx, v.canvas.width, v.canvas.height, cols), true);
    }
    HExact.log.length = 0;
    for (let f = 0; f < 3; f++) {
        for (const v of tenViewers) {
            assert.strictEqual(HExact.G.render(v, v.ctx, v.canvas.width, v.canvas.height, cols), true);
        }
    }
    const tenCreates = HExact.log.filter((e) => e[0] === 'createFramebuffer').length;
    assert.strictEqual(tenCreates, 0, `GL-1 exact-first: expected 0 createFramebuffer calls across 10 pane sizes after warmup, got ${tenCreates}`);
}

// 19. GL-21 + GL-17: Proportional bucketDim, maxBackingDim clamp, export restore, and 60-frame shrink hysteresis
{
    const fs = require('fs');
    const path = require('path');
    const vm = require('vm');
    const HMax = loadMockGL({ maxDim: 2048 });
    HMax.G.prewarmGL({ minW: 256, minH: 256, prewarm: 'cartoon' });
    assert.strictEqual(HMax.G.maxBackingDim(), 2048, 'GL-17: maxBackingDim reports context limit below 4096');
    const HCap = loadMockGL({ maxDim: 16384 });
    HCap.G.prewarmGL({ minW: 256, minH: 256, prewarm: 'cartoon' });
    assert.strictEqual(HCap.G.maxBackingDim(), 4096, 'GL-17: maxBackingDim caps safely at 4096');

    // Verify _renderImage GPU PNG export clamp to maxBackingDim (2048)
    HMax.win.py2dmolMolParts = [];
    vm.runInContext(
        fs.readFileSync(path.join(path.dirname(__dirname), 'src', 'parts', 'capture.js'), 'utf8'),
        HMax.sandbox,
        { filename: 'src/parts/capture.js' }
    );
    const capPart = HMax.win.py2dmolMolParts.find((p) => p && p.name === 'capture');
    assert(capPart && capPart.proto && typeof capPart.proto._renderImage === 'function', 'capture part loaded');
    const origCreateEl = HMax.sandbox.document.createElement;
    HMax.sandbox.document.createElement = (tag) => {
        const el = origCreateEl(tag);
        if (String(tag).toLowerCase() === 'canvas') {
            el.toBlob = (cb) => cb({ size: 1 });
        }
        return el;
    };
    let capRes = null;
    try {
        const capStub = {
            useGPU: true,
            drawMode: false,
            displayWidth: 1000,
            displayHeight: 800,
            isTransparent: false,
            canvas: { style: { width: '1000px', height: '800px' }, width: 1000, height: 800 },
            currentObjectName: 'obj1',
            constructor: { CAPTURE_DEFAULTS: { dpi: 200 } },
            _renderToContext() {},
            _captureStatus() {},
            render() {},
        };
        capPart.proto._renderImage.call(capStub, { format: 'png', dpi: 1200 }, (res, err) => {
            if (err) throw err;
            capRes = res;
        });
    } finally {
        HMax.sandbox.document.createElement = origCreateEl;
    }
    assert(capRes && capRes.width === 2048 && capRes.clamped === true,
        `GL-17: expected GPU PNG export clamped to 2048 with clamped=true, got ${JSON.stringify(capRes)}`);

    let maxAppWDuringDraw = 0;
    const H = loadMockGL({
        layers: true,
        onDraw: () => {
            const w = H.G.occStats().appW;
            if (w > maxAppWDuringDraw) maxAppWDuringDraw = w;
        },
    });
    assert.strictEqual(H.G.__internals.bucketDim(256), 256);
    assert.strictEqual(H.G.__internals.bucketDim(512), 512);
    assert.strictEqual(H.G.__internals.bucketDim(600), 768);
    assert.strictEqual(H.G.__internals.bucketDim(1200), 1280);
    assert.strictEqual(H.G.__internals.bucketDim(2200), 2560);

    assert.strictEqual(H.G.prewarmGL({ minW: 1200, minH: 900, prewarm: 'cartoon' }), true);
    assert.strictEqual(H.G.occStats().appW, 1280);
    assert.strictEqual(H.G.occStats().appH, 1024);

    const segs = H.bbSegs(0, 9);
    const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    const a = H.mkRenderer(H.helix(10), segs);
    a.canvas.width = 400;
    a.canvas.height = 300;
    const expCv = H.mkEl('canvas');
    expCv.width = 2000;
    expCv.height = 1600;
    maxAppWDuringDraw = 0;
    assert.strictEqual(H.G.render(a, expCv.getContext('2d'), 2000, 1600, cols), true);
    assert(maxAppWDuringDraw >= 2000, `GL-17: expected export draw appW >= 2000, got ${maxAppWDuringDraw}`);
    assert.strictEqual(H.G.occStats().appW, 1280, 'GL-17: finishRenderTarget restores prior appW immediately');
    assert.strictEqual(H.G.occStats().appH, 1024, 'GL-17: finishRenderTarget restores prior appH immediately');

    for (let i = 0; i < 59; i++) {
        assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    }
    assert.strictEqual(H.G.occStats().appW, 1280, 'GL-21: hysteresis holds appW for first 59 small frames');
    for (let i = 59; i < 65; i++) {
        assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    }
    assert(H.G.occStats().appW < 1280 && H.G.occStats().appH < 1024,
        `GL-21: expected appCv to shrink after >=60 small frames, got ${H.G.occStats().appW}x${H.G.occStats().appH}`);
}

// 20. GL-5: Point shader early Z-range clip and view-space cloud bounds
{
    const H = loadMockGL({ layers: true });
    const segs = H.bbSegs(0, 7);
    const cloud = mkTestCloud('c_view');
    cloud.space = 'view';
    cloud.positions = new Float32Array([10, 0, 0, 10, 0, 0, 10, 0, 0]);
    const a = H.mkRenderer(H.helix(8), segs, {
        _pointLayers: new Map([['c_view', cloud]]),
    });
    const cols = segs.map(() => ({ r: 100, g: 160, b: 220 }));
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    const gl = H.state.contexts[0];
    const hasPointClip = [...gl.__st.live, ...gl.__st.deleted].some(
        (o) => o.kind === 'Shader' && typeof o.src === 'string' && o.src.includes('v.z + rEffA < uZRange.x || v.z - rEffA > uZRange.y')
    );
    assert(hasPointClip, 'GL-5: POINT_VS must early-clip spheres outside uZRange');
    const r = H.Layers.expandRadius(a, 5, { center: [1000, 0, 0] });
    assert(r < 50, `GL-5: view-space cloud extent must be measured relative to (0,0,0), got radius ${r}`);
}

// 21. SURF-9 + SURF-13 + SURF-15 + SURF-16: Palette sync, multi-proj VBO/VAO sharing, byte-capped eviction & release
{
    const H = loadMockGL({ layers: true });
    const segs = H.bbSegs(0, 7);
    const colsA = segs.map((_, i) => ({ r: 40 + i * 5, g: 120, b: 210 }));
    const sharedMesh = mkTestMesh(4);
    const surf0 = {
        id: 's0',
        enabled: true,
        opacity: 1,
        style: 'solid',
        colorMode: 'residue',
        solidColor: [0.7, 0.8, 0.9],
        colormap: 'viridis',
        reverse: false,
        vmin: 0,
        vmax: 1,
        mesh: sharedMesh,
        projection: null,
    };
    const a = H.mkRenderer(H.helix(8), segs, {
        colorMode: 'auto',
        _getEffectiveColorMode: () => 'plddt',
        plddtColors: colsA,
        _colorVersion: 1,
        getAtomColor(i) {
            const c = (this.plddtColors && this.plddtColors[i]) || { r: 100, g: 100, b: 100 };
            return `rgb(${c.r},${c.g},${c.b})`;
        },
        _surfaceLayers: new Map([['s0', surf0]]),
    });
    const countResPaletteUploads = () => H.log.filter((e) => {
        if (e[0] !== 'texImage2D') return false;
        const unit = e[2];
        const w = e[6];
        const h = e[7];
        return unit === 6 && w === 256 && h === 1;
    }).length;

    H.log.length = 0;
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, colsA), true);
    const uploadsFrame0 = countResPaletteUploads();
    assert(uploadsFrame0 >= 1, `SURF-9: initial frame with colorMode=auto/plddt uploads residue palette (got ${uploadsFrame0})`);

    // Trajectory frame step with unchanged colors/_colorVersion must NOT re-upload residue palette texture
    a.currentFrame = 1;
    H.log.length = 0;
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, colsA), true);
    assert.strictEqual(countResPaletteUploads(), 0, 'SURF-9: unchanged _colorVersion across trajectory frame skips palette upload');

    // In-place mutated color entry + bumped _colorVersion triggers palette re-upload
    colsA[0] = { r: 230, g: 30, b: 30 };
    a._colorVersion = 2;
    H.log.length = 0;
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, colsA), true);
    assert(countResPaletteUploads() >= 1, 'SURF-9/SURF-16: _colorVersion bump triggers palette re-upload');

    // Two surfaces sharing one frozen mesh with different projections share GPU geometry VBOs & cache per-projection VAOs
    const p1 = { vals: new Float32Array([0.1, 0.3, 0.7, 0.9]), vmin: 0, vmax: 1, colormap: 'viridis' };
    const p2 = { vals: new Float32Array([0.9, 0.7, 0.3, 0.1]), vmin: 0, vmax: 1, colormap: 'viridis' };
    a._surfaceLayers = new Map([
        ['s1', { ...surf0, id: 's1', projection: p1 }],
        ['s2', { ...surf0, id: 's2', projection: p2 }],
    ]);
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, colsA), true);
    assert(H.Layers.stats().meshGlBytes > 0, 'SURF-13: stats reports tracked meshGlBytes');
    H.log.length = 0;
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, colsA), true);
    const bufsFrame2 = H.log.filter((e) => e[0] === 'createBuffer').length;
    assert.strictEqual(bufsFrame2, 0, `SURF-15: steady-state dual projections must create 0 new buffers, got ${bufsFrame2}`);

    // Immediate owner cleanup drops single-owner meshes before swapping in large unowned meshes
    a._surfaceLayers.clear();
    H.Layers.releaseOwner(a);
    assert.strictEqual(H.Layers.stats().meshLruCount, 0, 'SURF-13: releaseOwner drops owned meshes cleanly');
    assert.strictEqual(H.Layers.stats().meshGlBytes, 0, 'SURF-13: meshGlBytes returns to 0 after releaseOwner');

    // Byte-capped unowned eviction caps GPU bytes across large unused meshes
    for (let i = 0; i < 5; i++) {
        const bigMesh = mkTestMesh(300000);
        a._surfaceLayers = new Map([['big', { ...surf0, id: 'big', mesh: bigMesh }]]);
        assert.strictEqual(H.G.render(a, a.ctx, 400, 300, colsA), true);
        H.Layers.releaseUnusedSurfaceMeshes(a);
    }
    assert(H.Layers.stats().meshGlBytes <= 24 * 1024 * 1024,
        `SURF-13: unowned mesh eviction must bound meshGlBytes <= 24 MiB, got ${H.Layers.stats().meshGlBytes}`);

    a._surfaceLayers.clear();
    H.Layers.releaseOwner(a);
    assert(H.Layers.stats().meshGlBytes <= 16 * 1024 * 1024,
        `SURF-13: releaseOwner + unowned pool must remain <= 16 MiB, got ${H.Layers.stats().meshGlBytes}`);
}

// 22. Translucent point-cloud rotation re-uploads sorted orderBuf instead of reusing stale upload key
{
    const H = loadMockGL({ layers: true });
    const segs = H.bbSegs(0, 5);
    const cols = segs.map(() => ({ r: 100, g: 160, b: 220 }));
    const zCloud = {
        id: 'z_rot',
        visible: true,
        count: 2,
        seq: 1,
        geomVersion: 1,
        styleVersion: 1,
        positions: new Float32Array([0, 0, 4, 0, 0, -4]),
        radii: null,
        normals: null,
        colors: null,
        channels: {},
        activeChannel: null,
        categories: {},
        activeCategory: null,
        filterChannel: null,
        filterRange: null,
        colormap: 'viridis',
        reverse: false,
        colorMode: 'solid',
        shape: 'sphere',
        depthMode: 'scene',
        space: 'world',
        opacity: 0.9,
        sizeScale: 1.0,
        radius: 3.0,
        vmin: 0,
        vmax: 1,
        solidColor: [1, 0, 0],
        scalarOpacity: null,
        sortDirty: true,
    };
    const a = H.mkRenderer(H.helix(6), segs, {
        _pointLayers: new Map([['z_rot', zCloud]]),
    });
    a.viewerState.center = { x: 0, y: 0, z: 0 };

    H.log.length = 0;
    a.viewerState.rotation = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    const subFront = H.log.filter((e) => e[0] === 'bufferSubData' && e[3] && e[3].ta === 'Float32Array' && e[3].len === 2);
    assert(subFront.length >= 1, 'identity frame uploads initial sorted orderBuf');
    const orderFront = subFront[subFront.length - 1][3].head;

    H.log.length = 0;
    a.viewerState.rotation = [[-1, 0, 0], [0, 1, 0], [0, 0, -1]];
    assert.strictEqual(H.G.render(a, a.ctx, 400, 300, cols), true);
    const subBack = H.log.filter((e) => e[0] === 'bufferSubData' && e[3] && e[3].ta === 'Float32Array' && e[3].len === 2);
    assert(subBack.length >= 1, '180-deg rotation must re-upload re-sorted orderBuf');
    const orderBack = subBack[subBack.length - 1][3].head;
    assert.notDeepStrictEqual(orderBack, orderFront,
        `180-deg rotation must reverse draw order (front=${JSON.stringify(orderFront)}, back=${JSON.stringify(orderBack)})`);
    assert.deepStrictEqual(orderFront, [1, 0], 'identity draws z=-4 (idx 1) before z=+4 (idx 0)');
    assert.deepStrictEqual(orderBack, [0, 1], '180-deg draws z=+4 (now rear, idx 0) before z=-4 (idx 1)');
}

// 23. Scratch/blit multi-viewers must not trigger full-viewport VO sizing in createAppCanvas
{
    for (const mode of ['scratch', 'blit']) {
        const H = loadMockGL();
        H.win.innerWidth = 1440;
        H.win.innerHeight = 900;
        H.win.devicePixelRatio = 1;
        const segs = H.bbSegs(0, 7);
        const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
        const r0 = H.mkRenderer(H.helix(8), segs, { _gpuDirectMode: mode });
        const r1 = H.mkRenderer(H.helix(8), segs, { _gpuDirectMode: mode });
        r0.canvas.width = 280;
        r0.canvas.height = 280;
        r1.canvas.width = 240;
        r1.canvas.height = 210;
        H.win.py2dmol_viewers = { v0: { renderer: r0 }, v1: { renderer: r1 } };

        assert.strictEqual(H.G.render(r0, r0.ctx, 280, 280, cols), true);
        const st0 = H.G.occStats();
        assert.strictEqual(st0.appW, 320, `${mode}: expected bucketed appW=320, got ${st0.appW}`);
        assert.strictEqual(st0.appH, 320, `${mode}: expected bucketed appH=320, got ${st0.appH}`);

        const baseResizes = st0.appResizes;
        const sizes = [[280, 280], [320, 260], [240, 210]];
        for (let i = 0; i < 80; i++) {
            const [w, h] = sizes[i % sizes.length];
            const viewer = (i & 1) ? r1 : r0;
            viewer.canvas.width = w;
            viewer.canvas.height = h;
            assert.strictEqual(H.G.render(viewer, viewer.ctx, w, h, cols), true);
        }
        const st1 = H.G.occStats();
        assert.strictEqual(st1.appResizes - baseResizes, 0,
            `${mode}: expected 0 appResizes over 80 alternating draws, got ${st1.appResizes - baseResizes}`);
        assert.strictEqual(st1.appW, 320);
        assert.strictEqual(st1.appH, 320);
    }
}

// 24. Prewarm defers LINK_STATUS check until first draw and emits one batch gl.flush()
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 9);
    const cols = segs.map(() => ({ r: 100, g: 160, b: 220 }));
    const A = H.mkRenderer(H.helix(10), segs);

    H.log.length = 0;
    assert.strictEqual(H.G.prewarmGL({ minW: 512, minH: 512, prewarm: 'cartoon' }), true);
    const preLinkCalls = H.log.filter((e) => e[0] === 'linkProgram');
    const preFlushCalls = H.log.filter((e) => e[0] === 'flush');
    const preParamCalls = H.log.filter((e) => e[0] === 'getProgramParameter');
    assert.strictEqual(preLinkCalls.length, 2, 'prewarm should link prog3 and progInk');
    assert.strictEqual(preFlushCalls.length, 1, 'prewarm should emit one batch gl.flush()');
    assert.strictEqual(preParamCalls.length, 0, 'prewarm must defer getProgramParameter(LINK_STATUS)');

    H.log.length = 0;
    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, cols), true);
    const firstCheckIdx = H.log.findIndex((e) => e[0] === 'getProgramParameter');
    const firstUseIdx = H.log.findIndex((e) => e[0] === 'useProgram');
    const firstDrawIdx = H.log.findIndex((e) => e[0] === 'drawElementsInstanced');
    const firstCheckCount = H.log.filter((e) => e[0] === 'getProgramParameter').length;
    const detachCount = H.log.filter((e) => e[0] === 'detachShader').length;
    const delShaderCount = H.log.filter((e) => e[0] === 'deleteShader').length;
    assert(firstCheckIdx >= 0 && firstUseIdx > firstCheckIdx && firstDrawIdx > firstUseIdx,
        'first render must flush deferred LINK_STATUS checks before useProgram/draw');
    assert.strictEqual(firstCheckCount, 2, 'first render should check both deferred programs');
    assert.strictEqual(detachCount, 4, 'first render should detach all 4 prewarmed shaders');
    assert.strictEqual(delShaderCount, 4, 'first render should delete all 4 prewarmed shaders');

    H.log.length = 0;
    assert.strictEqual(H.G.render(A, A.ctx, 400, 300, cols), true);
    assert.strictEqual(H.log.filter((e) => e[0] === 'getProgramParameter').length, 0,
        'second render must emit zero getProgramParameter calls');

    // Deferred prewarm failure still obeys GL-6 (zero draws on unlinked program)
    const HFail = loadMockGL({ linkFail: true });
    const segsFail = HFail.bbSegs(0, 9);
    const AFail = HFail.mkRenderer(HFail.helix(10), segsFail);
    const colsFail = segsFail.map(() => ({ r: 100, g: 100, b: 100 }));
    assert.strictEqual(HFail.G.prewarmGL({ minW: 512, minH: 512, prewarm: 'cartoon' }), true);
    HFail.log.length = 0;
    assert.strictEqual(HFail.G.render(AFail, AFail.ctx, 400, 300, colsFail), false,
        'GL-6: deferred prewarm link failure must fail cleanly on first render');
    assert.strictEqual(drawsIn(HFail.log).length, 0,
        'GL-6: deferred prewarm link failure must emit zero draw calls');

    // Deferred SwiftShader clean prewarm failure falls back to full cartoon shader
    let cleanFailHits = 0;
    const HClean = loadMockGL({
        rendererName: 'Google SwiftShader',
        linkFail: (_prog, shaders) => {
            for (const s of shaders) {
                const src = s.src || '';
                if (/in vec3 vCol;/.test(src) && !/clipped\(vZv, vFade\)/.test(src)) {
                    cleanFailHits++;
                    return true;
                }
            }
            return false;
        },
    });
    const segsClean = HClean.bbSegs(0, 9);
    const AClean = HClean.mkRenderer(HClean.helix(10), segsClean, { outlineMode: 'none' });
    const colsClean = segsClean.map(() => ({ r: 120, g: 180, b: 90 }));
    // Frame 0 triggers deferred detectSoftwareGL(gl) -> softwareGL = true
    assert.strictEqual(HClean.G.render(AClean, AClean.ctx, 400, 300, colsClean), true);
    HClean.log.length = 0;
    assert.strictEqual(HClean.G.prewarmGL({ minW: 512, minH: 512, prewarm: 'cartoon', clean: true }), true);
    assert.strictEqual(HClean.log.filter((e) => e[0] === 'getProgramParameter').length, 0,
        'SwiftShader clean prewarm must defer LINK_STATUS check');
    HClean.log.length = 0;
    assert.strictEqual(HClean.G.render(AClean, AClean.ctx, 400, 300, colsClean), true,
        'SwiftShader clean prewarm failure must fall back to full cartoon shader cleanly');
    assert(cleanFailHits >= 1, `expected cleanFailHits >= 1, got ${cleanFailHits}`);
    assert(HClean.log.filter((e) => e[0] === 'getProgramParameter').length >= 1,
        'render after clean prewarm must flush deferred LINK_STATUS check');
    assert(drawsIn(HClean.log).length >= 1, 'fallback draw after failed clean prewarm must succeed');
}

// 25. Translucent surfaces without opaque depth keep depthMask=true during DEPTH_BUFFER_BIT clear, and responsive panes cap FBO memory
{
    const HMask = loadMockGL({ layers: true });
    const mesh2 = mkTestMesh(4);
    const vTrans = HMask.mkRenderer(HMask.helix(8), [], {
        _surfaceLayers: new Map([
            ['s0', { id: 's0', enabled: true, opacity: 0.5, style: 'solid', colorMode: 'solid', solidColor: [0.6, 0.7, 0.8], mesh: mesh2 }],
            ['s1', { id: 's1', enabled: true, opacity: 0.4, style: 'fresnel', colorMode: 'solid', solidColor: [0.8, 0.5, 0.5], mesh: mesh2 }],
        ]),
    });
    vTrans.canvas.width = 320;
    vTrans.canvas.height = 240;
    HMask.log.length = 0;
    assert.strictEqual(HMask.Layers.renderStandalone(vTrans, vTrans.ctx, 320, 240), true,
        'standalone multi-translucent surface render succeeds');
    const maskGl = HMask.state.contexts[0];
    let curDepthMask = true;
    const clearMasks = [];
    for (const ev of HMask.log) {
        if (ev[0] === 'depthMask') curDepthMask = !!ev[1];
        if (ev[0] === 'clear' && ((ev[1] | 0) & maskGl.DEPTH_BUFFER_BIT)) {
            clearMasks.push(curDepthMask);
        }
    }
    assert(clearMasks.length >= 2, `expected >= 2 depth clears across two translucent surfaces, got ${clearMasks.length}`);
    assert(clearMasks.every((m) => m === true), `depthMask must be true on every DEPTH_BUFFER_BIT clear, got ${JSON.stringify(clearMasks)}`);
    HMask.G.releaseOwner(vTrans);
    HMask.Layers.releaseOwner(vTrans);

    // 8 responsive 4x MSAA panes (2001..2008 x 1500) must reuse quantized/compatible FBOs under byte pressure
    const HResp = loadMockGL({ layers: true });
    const segsR = HResp.bbSegs(0, 9);
    const colsR = segsR.map(() => ({ r: 100, g: 160, b: 220 }));
    const meshR = mkTestMesh(4);
    const respViewers = [];
    for (let i = 0; i < 8; i++) {
        const vw = 2001 + i;
        const vh = 1500;
        const v = HResp.mkRenderer(HResp.helix(10, i * 0.1), segsR, {
            _surfaceLayers: new Map([
                ['s0', { id: 's0', enabled: true, opacity: 0.5, style: 'solid', colorMode: 'solid', solidColor: [0.6, 0.7, 0.8], mesh: meshR }],
            ]),
        });
        v.canvas.width = vw;
        v.canvas.height = vh;
        v.canvas.clientWidth = vw;
        v.canvas.clientHeight = vh;
        respViewers.push(v);
    }
    for (let c = 0; c < 2; c++) {
        for (const v of respViewers) {
            assert.strictEqual(HResp.G.render(v, v.ctx, v.canvas.width, v.canvas.height, colsR), true);
        }
    }
    const respStats = HResp.Layers.stats();
    assert(respStats.fboCount <= 3, `responsive 2001..2008 panes must coalesce FBO buckets, got fboCount=${respStats.fboCount}`);
    assert(respStats.fboBytes <= 384 * 1024 * 1024, `expected fboBytes <= 384 MiB, got ${respStats.fboBytes}`);
    assert(respStats.peakFboBytes <= 384 * 1024 * 1024, `expected peakFboBytes <= 384 MiB, got ${respStats.peakFboBytes}`);
}

// 26. v3.3.0: Owner-scoped invalidateOwner() and single-pass surface layer classification
{
    const HOwn = loadMockGL();
    const segA = HOwn.bbSegs(0, 6);
    const segB = HOwn.bbSegs(0, 8);
    const segC = HOwn.bbSegs(0, 10);
    const colA = segA.map(() => ({ r: 100, g: 150, b: 220 }));
    const colB = segB.map(() => ({ r: 220, g: 120, b: 100 }));
    const colC = segC.map(() => ({ r: 120, g: 210, b: 140 }));
    const vA = HOwn.mkRenderer(HOwn.helix(7, 0.0), segA);
    const vB = HOwn.mkRenderer(HOwn.helix(9, 0.5), segB);
    const vC = HOwn.mkRenderer(HOwn.helix(11, 1.0), segC);
    assert.strictEqual(HOwn.G.render(vA, vA.ctx, 200, 200, colA), true);
    assert.strictEqual(HOwn.G.render(vB, vB.ctx, 200, 200, colB), true);
    assert.strictEqual(HOwn.G.render(vC, vC.ctx, 200, 200, colC), true);
    const before = HOwn.G.meshCacheStats();
    assert(before.entries >= 2, `expected >= 2 cached owner meshes before invalidateOwner, got ${before.entries}`);
    HOwn.G.invalidateOwner(vB);
    const afterB = HOwn.G.meshCacheStats();
    assert.strictEqual(afterB.entries, before.entries - 1,
        `invalidateOwner(vB) must evict only vB while preserving vA (before=${before.entries}, after=${afterB.entries})`);
    HOwn.log.length = 0;
    const beforeHitCalls = afterB.entries;
    assert.strictEqual(HOwn.G.render(vA, vA.ctx, 200, 200, colA), true);
    assert(HOwn.G.meshCacheStats().entries >= beforeHitCalls, 'vA mesh cache remains usable after invalidateOwner(vB)');

    // Single-pass surface classification across standalone render and beginSceneTarget -> compositeDeferred
    const HLay = loadMockGL({ layers: true });
    const meshP = mkTestMesh(4);
    const vPlan = HLay.mkRenderer(HLay.helix(8), [], {
        _surfaceLayers: new Map([
            ['s0', { id: 's0', enabled: true, opacity: 1.0, style: 'solid', colorMode: 'solid', solidColor: [0.6, 0.7, 0.8], mesh: meshP }],
            ['s1', { id: 's1', enabled: true, opacity: 0.45, style: 'fresnel', colorMode: 'solid', solidColor: [0.8, 0.5, 0.5], mesh: meshP }],
        ]),
    });
    vPlan.canvas.width = 240;
    vPlan.canvas.height = 180;
    const surfApi = HLay.win.py2dmolLayerSurface;
    const origCollect = surfApi.collectSurfaces;
    const origClassify = surfApi.classifySurface;
    let collectCalls = 0;
    let classifyCalls = 0;
    surfApi.collectSurfaces = function (...a) {
        collectCalls++;
        return origCollect.apply(this, a);
    };
    surfApi.classifySurface = function (...a) {
        classifyCalls++;
        return origClassify.apply(this, a);
    };
    try {
        assert.strictEqual(HLay.Layers.renderStandalone(vPlan, vPlan.ctx, 240, 180), true);
        assert.strictEqual(collectCalls, 1, `standalone render must collect surfaces once per frame, got ${collectCalls}`);
        assert.strictEqual(classifyCalls, 2, `standalone render must classify 2 surfaces once each (2 total), got ${classifyCalls}`);

        collectCalls = 0;
        classifyCalls = 0;
        const fbo = HLay.Layers.beginSceneTarget(240, 180, vPlan, false, []);
        assert(fbo, 'beginSceneTarget allocates scene FBO when translucent surface is present');
        assert.strictEqual(HLay.Layers.compositeDeferred(vPlan, 240, 180, [-30, 30]), true);
        assert.strictEqual(collectCalls, 1, `beginSceneTarget + compositeDeferred must collect surfaces once, got ${collectCalls}`);
        assert.strictEqual(classifyCalls, 2, `beginSceneTarget + compositeDeferred must classify 2 surfaces once each (2 total), got ${classifyCalls}`);
    } finally {
        surfApi.collectSurfaces = origCollect;
        surfApi.classifySurface = origClassify;
        HLay.G.releaseOwner(vPlan);
        HLay.Layers.releaseOwner(vPlan);
    }

    // GL-5: point fragment shader discards fragments outside uZRange before writing gl_FragDepth
    for (const cons of [true, false]) {
        const fs = HLay.win.py2dmolLayerShaders.buildPointFS('', { conservativeDepth: cons });
        const discardIdx = fs.indexOf('if (zFrag < uZRange.x || zFrag > uZRange.y) discard;');
        const depthIdx = fs.indexOf('gl_FragDepth =');
        assert(discardIdx >= 0, `GL-5: expected uZRange discard guard for conservativeDepth=${cons}`);
        assert(depthIdx > discardIdx, `GL-5: uZRange discard must precede gl_FragDepth for conservativeDepth=${cons}`);
    }
}

// N13 (GL-17): rejected oversized G.render must not grow appCv past its prior size
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 9);
    const v = H.mkRenderer(H.helix(10), segs);
    const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    assert.strictEqual(H.G.render(v, v.ctx, 512, 512, cols), true);
    const before = H.G.occStats();
    const bigCtx = Object.assign({}, v.ctx, { canvas: { width: 6000, height: 3375 } });
    const okBig = H.G.render(v, bigCtx, 6000, 3375, cols);
    const after = H.G.occStats();
    assert.strictEqual(okBig, false, 'N13: 6000x3375 render exceeding maxGLBackingDim must return false');
    assert.strictEqual(after.appW, before.appW, `N13: appCv width must not grow on rejected render (${before.appW} -> ${after.appW})`);
    assert.strictEqual(after.appH, before.appH, `N13: appCv height must not grow on rejected render (${before.appH} -> ${after.appH})`);
    H.G.releaseOwner(v);
}

// OPEN_WORK #6: GPU tube two-half capsule layout (aTColB, 18 floats) and colourKeyOf invalidation
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 5);
    const B = H.mkRenderer(H.helix(6, 0.5), segs);
    let termCol = { r: 10, g: 20, b: 240 };
    const cols1 = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    const cols2 = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    const endsFor = (arr) => ({
        segs,
        segLen: segs.length,
        near: arr.slice(),
        far: arr.map((c, i) => (i === arr.length - 1 ? termCol : c)),
    });
    B._tubeEndpointColors = (arr) => {
        if (!B._ec) B._ec = new WeakMap();
        if (!B._ec.has(arr)) B._ec.set(arr, endsFor(arr));
        return B._ec.get(arr);
    };
    const S1 = {
        order: Int32Array.from(segs.map((_, i) => i)),
        count: segs.length,
        segments: segs,
        segData: null,
        colors: cols1,
        outlineWidthPx: 0,
        compose: null,
        object: B.objectsData.obj,
    };
    H.win.__tubeBuilds = 0;
    assert.strictEqual(H.G.renderTube(B, B.ctx, 400, 300, S1), true, '#6: two-half tube render must succeed');
    assert.strictEqual(H.win.__tubeBuilds, 1, '#6: initial two-half tube build expected');
    assert.strictEqual(B._lastTubeCacheKey ? true : false, true, '#6: tube cache key should be recorded');
    // Same colors + same termCol should reuse without rebuilding
    assert.strictEqual(H.G.renderTube(B, B.ctx, 400, 300, S1), true);
    assert.strictEqual(H.win.__tubeBuilds, 1, '#6: unchanged two-half tube must reuse buffer');
    // Changing ONLY the C-terminal far color must invalidate colourKeyOf and rebuild
    termCol = { r: 240, g: 30, b: 20 };
    const S2 = Object.assign({}, S1, { colors: cols2 });
    assert.strictEqual(H.G.renderTube(B, B.ctx, 400, 300, S2), true);
    assert.strictEqual(H.win.__tubeBuilds, 2, '#6: changing only C-terminal far colour must rebuild tube buffer');
    assert.strictEqual(H.G.lastError ? H.G.lastError() : null, null, '#6: no GPU error after two-half tube render');
    H.G.releaseOwner(B);
}

// GL-10: setClipPlanes reuses preallocated clipPlanesMeta slot objects and v arrays across frames
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 9);
    const v = H.mkRenderer(H.helix(10), segs);
    const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    let planes = [{ v: [1, 0, 0, 2], cap: 'planar', capColor: [1, 0, 0] }];
    v._viewSpaceClipPlanes = () => planes;
    assert.strictEqual(H.G.render(v, v.ctx, 320, 240, cols), true);
    const first = H.G._layersBridge.getClipPlanes();
    assert.strictEqual(first.length, 1);
    const slot0 = first[0];
    const v0 = first[0].v;
    assert.deepStrictEqual(Array.from(v0), [1, 0, 0, 2]);
    planes = [
        { v: [0, 1, 0, -3], cap: 'none', capColor: null },
        { v: [0, 0, 1, 5], cap: 'planar', capColor: [0, 1, 0] },
    ];
    assert.strictEqual(H.G.render(v, v.ctx, 320, 240, cols), true);
    const second = H.G._layersBridge.getClipPlanes();
    assert.strictEqual(second.length, 2);
    assert.strictEqual(second[0], slot0, 'GL-10: slot 0 object must be reused');
    assert.strictEqual(second[0].v, v0, 'GL-10: slot 0 v array must be reused');
    assert.deepStrictEqual(Array.from(second[0].v), [0, 1, 0, -3]);
    assert.strictEqual(second[0].cap, 'none');
    assert.deepStrictEqual(Array.from(second[1].v), [0, 0, 1, 5]);
    H.G.releaseOwner(v);
}

// GL-9: changing multiState.sourceOffsets/sourceNames invalidates visTex slot even when shownRef/ver/nRaw match
{
    const H = loadMockGL();
    const segs = H.bbSegs(0, 9);
    const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    const shownSet = new Set(['A', 'B']);
    const opa = new Map([[0, 0.4], [5, 0.9]]);
    const r = H.mkRenderer(H.helix(10), segs, {
        shownObjects: shownSet,
        multiState: { enabled: true, sourceNames: ['A', 'B'], sourceOffsets: [0, 5] },
        _opacityVersion: 1,
        drawnOpacity: () => opa,
    });
    assert.strictEqual(H.G.render(r, r.ctx, 320, 240, cols), true);
    const subs1 = H.log.filter((e) => e[0] === 'texSubImage2D').length;
    // Same shownSet ref, same size, same _opacityVersion, same nRaw -> no re-upload
    assert.strictEqual(H.G.render(r, r.ctx, 320, 240, cols), true);
    const subs2 = H.log.filter((e) => e[0] === 'texSubImage2D').length;
    assert.strictEqual(subs2, subs1, 'GL-9: unchanged layoutSig reuses visTex');
    // Reorder sourceNames/sourceOffsets -> must re-upload visTex
    r.multiState.sourceNames = ['B', 'A'];
    r.multiState.sourceOffsets = [0, 5];
    assert.strictEqual(H.G.render(r, r.ctx, 320, 240, cols), true);
    const subs3 = H.log.filter((e) => e[0] === 'texSubImage2D').length;
    assert(subs3 > subs2, `GL-9: sourceOffsets/sourceNames change must re-upload visTex (${subs2} -> ${subs3})`);
    H.G.releaseOwner(r);
}

console.log('gpu_state: ALL PASSED');
