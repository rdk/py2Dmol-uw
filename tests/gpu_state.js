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

console.log('gpu_state: ALL PASSED');
