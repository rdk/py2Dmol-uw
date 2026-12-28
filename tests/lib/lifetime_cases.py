"""Browser lifetime test case scripts and assertion helpers.

Extracted from tests/lifetime_browser.py to keep the browser runner compact.
"""
import json


RETENTION = [r"""
// THE SECOND VIEWER, drawing on its own throughout: it shares the GL context,
// the scheduler and the caches with the viewers being disposed beside it.
L.big = __makeCIF(2400, 'big');
const vB = L.vB = py2Dmol.show(hostB, __makeCIF(140, 'b'), Object.assign({}, UW, { rotate: true }));
L.bDraws = 0;
const bDraw = vB._renderToContext.bind(vB);
vB._renderToContext = (...a) => { L.bDraws++; return bDraw(...a); };
// Count what disposed renderers are asked to do, on the class itself.
const v0 = py2Dmol.show(hostA, L.big, UW);
const proto = L.proto = Object.getPrototypeOf(v0);
L.renderCallsOnDisposed = 0; L.framesOnDisposed = 0;
const render0 = L.render0 = proto.render, frame0 = L.frame0 = proto._renderToContext;
proto.render = function (...a) { if (this._disposed) L.renderCallsOnDisposed++; return render0.apply(this, a); };
proto._renderToContext = function (...a) { if (this._disposed) L.framesOnDisposed++; return frame0.apply(this, a); };
destroyLikeUniWeave(v0, hostA);
return {};
""", r"""
const bDrewSince = async (n0) => { for (let i = 0; i < 60 && L.bDraws === n0; i++) await raf(); return L.bDraws > n0; };
const out = { heapBaselineMB: heapMB() };
const N = 20;
L.refs = [];
let last = null;
let bStalls = 0;
for (let i = 0; i < N; i++) {
    if (last) destroyLikeUniWeave(last, hostA);
    last = py2Dmol.show(hostA, L.big, UW);
    L.refs.push(new WeakRef(last));
    await raf();
    if (!(await bDrewSince(L.bDraws))) bStalls++;
}
out.shownLast = last.coords.length;
destroyLikeUniWeave(last, hostA);
last = null;
L.bStalls = bStalls;
return out;
""", r"""
const out = { afterChanges: { mounts: L.refs.length, disposedAlive: alive(L.refs), heapMB: heapMB() } };
// One resize of the long-lived host: a connected observer would draw every
// disposed renderer it still holds.
L.renderCallsOnDisposed = 0; L.framesOnDisposed = 0;
hostA.style.width = '460px'; hostA.style.height = '340px';
await sleep(300); await raf();
out.resize = { renderCallsOnDisposed: L.renderCallsOnDisposed, framesOnDisposed: L.framesOnDisposed };
return out;
""", r"""
const bDrewSince = async (n0) => { for (let i = 0; i < 60 && L.bDraws === n0; i++) await raf(); return L.bDraws > n0; };
const out = { afterResize: { disposedAlive: alive(L.refs), heapMB: heapMB() } };
// render() on a disposed renderer does nothing, whoever calls it.
const vD = py2Dmol.show(hostA, __makeCIF(60, 'd'), UW);
await raf();
destroyLikeUniWeave(vD, hostA);
L.framesOnDisposed = 0;
vD.render('called after dispose');
out.directRenderOnDisposed = { framesOnDisposed: L.framesOnDisposed };
const vB = L.vB;
out.second = {
    stalls: L.bStalls,
    drewAfterResize: await bDrewSince(L.bDraws),
    disposed: !!vB._disposed,
    registered: !!(window.py2dmol_viewers[vB.viewerId] && window.py2dmol_viewers[vB.viewerId].renderer === vB),
};
vB.render('final check');
out.second.gpuDrewLastFrame = !!vB.gpuDrewLastFrame;
const G = window.py2dmolCartoonGPU;
const gl = G && G._layersBridge && G._layersBridge.getGL ? G._layersBridge.getGL() : null;
out.glError = gl ? gl.getError() : null;
L.proto.render = L.render0; L.proto._renderToContext = L.frame0;
vB.dispose();
out.errors = errors();
return out;
"""]

# The same mounts with an instrumented page: every counted subscription returns
# to its count before the mount. Two steps, with a collection between them.
LISTENERS_DIFF = r"""
const P = __makeCIF(140, 'p');
const snap = window.__snapshot;
const diff = (a, b) => {
    const d = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const x = a[k] || 0, y = b[k] || 0;
        if (x !== y) d[k] = y - x;
    }
    return d;
};
"""
LISTENERS = [LISTENERS_DIFF + r"""
const out = { baseline: snap() };
L.baseline = out.baseline;
const refs = L.ctlRefs = [];

// ---- controls on: the notebook's shell, as py2Dmol.show builds it ----
{
    const o = { controls: true, width: 300, height: 240 };
    const base = snap();
    let v1 = py2Dmol.show(hostA, P, o);
    refs.push(new WeakRef(v1));
    await raf();
    out.controlsMountTakes = diff(base, snap());
    v1.dispose();
    out.controlsAfterDispose = diff(base, snap());
    let v2 = py2Dmol.show(hostA, P, o);
    refs.push(new WeakRef(v2));
    await raf();
    // one window mouseup: only the live viewer's slider flag may move
    v1.isSliderDragging = true; v2.isSliderDragging = true;
    window.dispatchEvent(new MouseEvent('mouseup'));
    out.mouseup = { disposedFlagCleared: v1.isSliderDragging === false, liveFlagCleared: v2.isSliderDragging === false };
    // One node added to the body and removed again: how many observer
    // callbacks see it.
    const mutationCallbacks = async () => {
        const c0 = window.__track.probeSeen;
        const probe = document.createElement('span');
        probe.__probe = true;
        document.body.appendChild(probe);
        await sleep(30);
        probe.remove();
        await sleep(30);
        return window.__track.probeSeen - c0;
    };
    out.callbacksPerMutationOneLive = await mutationCallbacks();
    let v = v2;
    for (let i = 0; i < 10; i++) { v.dispose(); v = py2Dmol.show(hostA, P, o); refs.push(new WeakRef(v)); }
    await raf();
    out.controls12Mounts = diff(base, snap());
    out.callbacksPerMutationAfter12 = await mutationCallbacks();
    v.dispose(); hostA.innerHTML = '';
    v = v1 = v2 = null;
    out.controlsAfterFinalDispose = diff(base, snap());
    out.callbacksPerMutationNoneLive = await mutationCallbacks();
}
return out;
""", LISTENERS_DIFF + r"""
const out = { controlsDisposedAlive: alive(L.ctlRefs) };

// ---- controls off: UniWeave's bare embed ----
{
    const base = snap();
    const v1 = py2Dmol.show(hostA, P, UW);
    await raf(); await raf();
    out.bareMountTakes = diff(base, snap());
    let renders = 0, resizes = 0;
    const r0 = v1.render.bind(v1); v1.render = (...a) => { renders++; return r0(...a); };
    const u0 = v1._updateCanvasDimensions.bind(v1); v1._updateCanvasDimensions = (...a) => { resizes++; return u0(...a); };
    destroyLikeUniWeave(v1, hostA);
    out.bareAfterDispose = diff(base, snap());
    const v2 = py2Dmol.show(hostA, P, UW);
    await raf(); await raf();
    hostA.style.width = '420px'; hostA.style.height = '320px';
    await sleep(150); await raf();
    out.bareResizeAfterDispose = { renders, resizes, liveCanvasWidth: v2.canvas.width };
    let v = v2;
    for (let i = 0; i < 10; i++) { destroyLikeUniWeave(v, hostA); v = py2Dmol.show(hostA, P, UW); }
    await raf();
    destroyLikeUniWeave(v, hostA);
    out.bareAfterFinalDispose = diff(base, snap());
}
{
    // ---- mountGridAsync failed parse and host removal with instrumentation ----
    const W = window.py2dmolWorkers, realParse = W.parseTextAsync;
    const gateTwo = () => {
        const gates = [];
        W.parseTextAsync = async function (text, o, fb) {
            const frames = await realParse.call(W, text, o, fb);
            await new Promise((res) => gates.push(res));
            return frames;
        };
        return { gates, restore: () => { W.parseTextAsync = realParse; } };
    };
    const base = snap();
    let failErr = null;
    try {
        await py2Dmol.mountGridAsync([
            { target: hostA, text: P },
            { target: hostB, text: 'invalid payload' },
        ], { controls: true, width: 300, height: 240 });
    } catch (e) { failErr = String((e && e.message) || e); }
    out.gridFailedParse = {
        rejected: !!failErr,
        canvasesA: hostA.querySelectorAll('canvas').length,
        canvasesB: hostB.querySelectorAll('canvas').length,
        leaked: diff(base, snap()),
    };
    const recov = await py2Dmol.mountGridAsync([
        { target: hostA, text: P },
        { target: hostB, text: P },
    ], UW);
    out.gridFailedParse.recovered = recov.map((r) => !!(r && !r._disposed && r.coords && r.coords.length === 140));
    recov.forEach((r, idx) => destroyLikeUniWeave(r, idx ? hostB : hostA));
    out.gridFailedParse.afterRecoverDispose = diff(base, snap());

    const g1 = gateTwo();
    const tempIdEl = document.createElement('div');
    tempIdEl.id = 'removedGridStringHost';
    tempIdEl.className = 'host';
    tempIdEl.setAttribute('data-track', '');
    document.body.appendChild(tempIdEl);
    let strErr = null;
    try {
        const pStr = py2Dmol.mountGridAsync([
            { target: 'removedGridStringHost', text: P },
            { target: hostB, text: P },
        ], { controls: true, width: 300, height: 240 }).catch((e) => { strErr = String((e && e.message) || e); });
        const t0 = performance.now();
        while (g1.gates.length < 2 && performance.now() - t0 < 10000) await sleep(10);
        tempIdEl.remove();
        g1.gates.forEach((fn) => fn());
        await pStr;
    } finally { g1.restore(); tempIdEl.remove(); }
    out.gridRemovedStringListeners = {
        error: strErr,
        canvasesB: hostB.querySelectorAll('canvas').length,
        leaked: diff(base, snap()),
    };

    const g2 = gateTwo();
    const detEl = document.createElement('div');
    detEl.className = 'host';
    detEl.setAttribute('data-track', '');
    document.body.appendChild(detEl);
    let detResult = null;
    try {
        const pDet = py2Dmol.mountGridAsync([
            { target: detEl, text: P },
            { target: hostB, text: P },
        ], UW);
        const t0 = performance.now();
        while (g2.gates.length < 2 && performance.now() - t0 < 10000) await sleep(10);
        detEl.remove();
        g2.gates.forEach((fn) => fn());
        const rs = await pDet;
        await raf();
        detResult = { resolved: rs.length, detachedConnected: detEl.isConnected, hostBLive: !!(rs[1] && !rs[1]._disposed) };
        rs.forEach((r, idx) => destroyLikeUniWeave(r, idx ? hostB : detEl));
    } finally { g2.restore(); detEl.remove(); }
    out.gridRemovedDetachedListeners = {
        result: detResult,
        leaked: diff(base, snap()),
    };
}
out.final = diff(L.baseline, snap());
out.errors = errors();
return out;
"""]


# Two requests on one element, in every order they can finish in: the newest is
# what the element shows, and the older call rejects with an AbortError.
# Structures are told apart by their position counts: 393 is the older request,
# 142 the newer one, 2505 a structure big enough to be the slow parse.
MOUNTS = [r"""
const A = __makeCIF(393, 'older');
const B = __makeCIF(142, 'newer');
const big = __makeCIF(2505, 'big');
const host = hostA;
const reg = () => (window.py2dmol_viewers[host.id] || {}).renderer || null;
const nPos = (r) => (r && r.coords ? r.coords.length : null);
const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, name: e && e.name, message: e && e.message }));
const outcome = (s) => (s.ok ? 'resolved' : s.name);
const live = (r) => !!(r && !r._disposed && r.canvas && r.canvas.isConnected);
const clear = (el = host) => {
    const r = el._py2dmolRenderer || (el === host ? reg() : null);
    if (r && !r._disposed) r.dispose();
    el.innerHTML = '';
};
const gateParses = () => {
    // Holds each parse until released, keyed by its text: parse order is not
    // call order. Only the resolution is held; the parse itself is the real one.
    const W = window.py2dmolWorkers, real = W.parseTextAsync, gates = new Map();
    W.parseTextAsync = async function (text, o, fb) {
        const frames = await real.call(W, text, o, fb);
        await new Promise((res) => gates.set(text, res));
        return frames;
    };
    return { gates, restore: () => { W.parseTextAsync = real; } };
};
const out = {};

// THE NATURAL RACE ON A COLD POOL, first, so no parse has started a worker.
out.statsBefore = py2Dmol.workerStats();
{
    const order = [];
    const t0 = performance.now();
    const mark = (name) => (s) => { order.push([name, +(performance.now() - t0).toFixed(1)]); return s; };
    const pBig = settle(py2Dmol.showAsync(host, big, UW)).then(mark('big'));
    const pSmall = settle(py2Dmol.showAsync(host, B, UW)).then(mark('newer'));
    const [sBig, sSmall] = await Promise.all([pBig, pSmall]);
    await raf();
    out.naturalCold = { order, big: outcome(sBig), newer: outcome(sSmall), shown: nPos(reg()),
        newerLive: sSmall.ok && live(sSmall.v), workersBefore: out.statsBefore.workersCreated };
    clear();
}
// ...and warm, five times over.
{
    const runs = [];
    for (let i = 0; i < 5; i++) {
        const order = [];
        const p1 = settle(py2Dmol.showAsync(host, big, UW)).then((s) => { order.push('big'); return s; });
        const p2 = settle(py2Dmol.showAsync(host, B, UW)).then((s) => { order.push('newer'); return s; });
        const [s1, s2] = await Promise.all([p1, p2]);
        await raf();
        runs.push({ order: order.join('>'), big: outcome(s1), newer: outcome(s2), shown: nPos(reg()), newerLive: s2.ok && live(s2.v) });
        clear();
    }
    out.naturalWarm = runs;
}

// THE NEWER PARSE RESOLVING FIRST, held so it does.
{
    const g = gateParses();
    try {
        const pA = settle(py2Dmol.showAsync(host, A, UW));
        await until(() => g.gates.has(A));
        const pB = settle(py2Dmol.showAsync(host, B, UW));
        await until(() => g.gates.has(B));
        g.gates.get(B)();
        const sB = await pB;
        const afterNewer = nPos(reg());
        g.gates.get(A)();
        const sA = await pA;
        await raf();
        out.newerFirst = { newer: outcome(sB), older: outcome(sA), olderMessage: sA.message || null,
            shownAfterNewer: afterNewer, shown: nPos(reg()), newerLive: sB.ok && live(sB.v) };
    } finally { g.restore(); }
    clear();
}

// ...AND THE OLDER ONE FIRST: superseded already, so it mounts nothing, and
// the element does not flash the structure nobody wants any more.
{
    const g = gateParses();
    try {
        const pA = settle(py2Dmol.showAsync(host, A, UW));
        await until(() => g.gates.has(A));
        const pB = settle(py2Dmol.showAsync(host, B, UW));
        await until(() => g.gates.has(B));
        g.gates.get(A)();
        const sA = await pA;
        const afterOlder = nPos(reg());
        g.gates.get(B)();
        const sB = await pB;
        await raf();
        out.olderFirst = { newer: outcome(sB), older: outcome(sA), shownAfterOlder: afterOlder,
            shown: nPos(reg()), newerLive: sB.ok && live(sB.v) };
    } finally { g.restore(); }
    clear();
}

// AN ASYNCHRONOUS CALL, THEN A SYNCHRONOUS ONE on the same element.
{
    const g = gateParses();
    try {
        const pA = settle(py2Dmol.showAsync(host, A, UW));
        await until(() => g.gates.has(A));
        const rB = py2Dmol.show(host, B, UW);
        g.gates.get(A)();
        const sA = await pA;
        await raf();
        out.asyncThenSync = { older: outcome(sA), shown: nPos(reg()), newerLive: live(rB) };
    } finally { g.restore(); }
    clear();
}

// A GRID superseded on one of its elements while it parses mounts none of it...
{
    hostB.innerHTML = '';
    const pGrid = settle(py2Dmol.mountGridAsync([
        { target: hostA, text: big }, { target: hostB, text: A }], UW));
    const rB = py2Dmol.show(hostA, B, UW);
    const sGrid = await pGrid;
    await raf();
    out.gridSuperseded = { grid: outcome(sGrid), shownA: nPos(reg()), newerLive: live(rB),
        canvasesB: hostB.querySelectorAll('canvas').length };
    clear(); clear(hostB);
    // ...one nobody supersedes mounts as it did...
    const sPlain = await settle(py2Dmol.mountGridAsync([
        { target: hostA, text: B }, { target: hostB, text: A }], UW));
    out.gridPlain = { grid: outcome(sPlain), shown: sPlain.ok ? sPlain.v.map(nPos) : null,
        live: sPlain.ok ? sPlain.v.map(live) : null };
    clear(); clear(hostB);
    // ...and naming one element twice is not a newer request on itself.
    const sTwice = await settle(py2Dmol.mountGridAsync([
        { target: hostA, text: A }, { target: hostA, text: B }], UW));
    out.gridSameElementTwice = { grid: outcome(sTwice), shown: nPos(reg()) };
    clear();

    // ...failed parse in cell 2 (both invalid and blank) rejects before mounting
    // any cell, and a subsequent mount succeeds.
    const sFailInvalid = await settle(py2Dmol.mountGridAsync([
        { target: hostA, text: B }, { target: hostB, text: 'invalid structure payload' }], UW));
    const sFailBlank = await settle(py2Dmol.mountGridAsync([
        { target: hostA, text: B }, { target: hostB, text: '   \n  ' }], UW));
    const canvasesDuringFail = hostA.querySelectorAll('canvas').length + hostB.querySelectorAll('canvas').length;
    const sAfterFail = await settle(py2Dmol.mountGridAsync([
        { target: hostA, text: B }, { target: hostB, text: A }], UW));
    out.gridFailedParse = {
        invalid: outcome(sFailInvalid),
        blank: outcome(sFailBlank),
        canvasesDuringFail,
        afterFail: outcome(sAfterFail),
        afterShown: sAfterFail.ok ? sAfterFail.v.map(nPos) : null,
        afterLive: sAfterFail.ok ? sAfterFail.v.map(live) : null,
    };
    clear(); clear(hostB);

    // ...string-ID target removed from DOM while framesFromTextAsync is pending
    // rejects with "missing target", and a subsequent grid still works.
    {
        const g = gateParses();
        const tmpHost = document.createElement('div');
        tmpHost.id = 'tempGridRemoveHost';
        tmpHost.className = 'host';
        document.body.appendChild(tmpHost);
        try {
            const pGrid = settle(py2Dmol.mountGridAsync([
                { target: 'tempGridRemoveHost', text: A }, { target: hostB, text: B }], UW));
            await until(() => g.gates.size >= 2);
            tmpHost.remove();
            g.gates.get(A)();
            g.gates.get(B)();
            const sRemoved = await pGrid;
            g.restore();
            await raf();
            const canvasesBOnFail = hostB.querySelectorAll('canvas').length;
            const sAfterRemove = await settle(py2Dmol.mountGridAsync([
                { target: hostA, text: B }, { target: hostB, text: A }], UW));
            out.gridRemovedStringTarget = {
                grid: outcome(sRemoved),
                message: sRemoved.message || null,
                canvasesBOnFail,
                afterGrid: outcome(sAfterRemove),
                afterShown: sAfterRemove.ok ? sAfterRemove.v.map(nPos) : null,
            };
        } finally {
            g.restore();
            tmpHost.remove();
            clear(); clear(hostB);
        }
    }

    // ...detached Element reference removed from DOM while framesFromTextAsync
    // is pending behaves cleanly (no unhandled rejections) and cleans up on dispose.
    {
        const g = gateParses();
        const detachedHost = document.createElement('div');
        detachedHost.className = 'host';
        document.body.appendChild(detachedHost);
        try {
            const pGrid = settle(py2Dmol.mountGridAsync([
                { target: detachedHost, text: A }, { target: hostB, text: B }], UW));
            await until(() => g.gates.size >= 2);
            detachedHost.remove();
            g.gates.get(A)();
            g.gates.get(B)();
            const sDetached = await pGrid;
            await raf();
            const shown = sDetached.ok ? sDetached.v.map(nPos) : null;
            const liveFlags = sDetached.ok ? sDetached.v.map(live) : null;
            if (sDetached.ok) sDetached.v.forEach((r, idx) => destroyLikeUniWeave(r, idx ? hostB : detachedHost));
            out.gridRemovedDetachedTarget = {
                grid: outcome(sDetached),
                shown,
                liveFlags,
                detachedConnected: detachedHost.isConnected,
                disposedAll: sDetached.ok ? sDetached.v.every((r) => !!r._disposed) : false,
            };
        } finally {
            g.restore();
            detachedHost.remove();
            clear(); clear(hostB);
        }
    }
}

// UNIWEAVE'S MOUNT EFFECT, copied from uniweave-web b713d758
// (frontend/src/components/lab/Py2DmolStage.tsx, the effect at L261-L443 with its
// stale-resolve branch at L315-L320 and its catch at L412-L418): a big
// structure goes to showAsync, the reader picks another before it parses, and
// the next one is small enough for show().
{
    const stage = { viewerRef: null, events: [], libError: null };
    const effect = (structureText, useWorker) => {
        const st = { cancelled: false };
        st.done = Promise.resolve().then(async () => {
            if (st.cancelled) return;
            destroyLikeUniWeave(stage.viewerRef, host); stage.viewerRef = null;
            const viewer = useWorker ? await py2Dmol.showAsync(host, structureText, UW)
                                     : py2Dmol.show(host, structureText, UW);
            if (st.cancelled) { stage.events.push('stale mount resolved -> destroy'); destroyLikeUniWeave(viewer, host); return; }
            stage.viewerRef = viewer; stage.events.push('committed ' + nPos(viewer));
        }).catch((err) => {
            if (!st.cancelled) stage.libError = String(err && err.name);
            else stage.events.push('rejection ignored (cancelled): ' + (err && err.name));
        });
        st.cleanup = () => { st.cancelled = true; destroyLikeUniWeave(stage.viewerRef, host); stage.viewerRef = null; };
        return st;
    };
    const e1 = effect(big, true);
    await sleep(0);
    e1.cleanup();
    const e2 = effect(B, false);
    await e2.done; await e1.done; await sleep(50); await raf();
    out.uniweave = { events: stage.events, libError: stage.libError, shown: nPos(stage.viewerRef),
        viewerLive: live(stage.viewerRef), canvases: host.querySelectorAll('canvas').length };
    destroyLikeUniWeave(stage.viewerRef, host);
}
out.errors = errors();

// A HOST THAT DOES NOT CATCH, last: what it sees now is an unhandled rejection.
{
    const before = window.__testErrors.length;
    py2Dmol.showAsync(host, big, UW);
    const rB = py2Dmol.show(host, B, UW);
    await until(() => window.__testErrors.length > before || nPos(reg()) === 2505, 5000).catch(() => {});
    await sleep(100);
    out.fireAndForget = { pageErrors: window.__testErrors.slice(before), shown: nPos(reg()), newerLive: live(rB) };
    clear();
}

// ABORT SIGNAL: pre-aborted & mid-parse cancellation (including worker terminate+replace, PF18).
{
    const huge = __makeCIF(8000, 'huge');
    const ac0 = new AbortController();
    ac0.abort('pre-aborted');
    const sPre = await settle(py2Dmol.showAsync(host, B, Object.assign({}, UW, { signal: ac0.signal })));
    const preCanvases = host.querySelectorAll('canvas').length;

    // Wrap Worker.prototype.terminate briefly to observe real PF18 worker cancellation.
    const origTerm = Worker.prototype.terminate;
    let termCount = 0;
    Worker.prototype.terminate = function () { termCount++; return origTerm.apply(this, arguments); };
    let sMid = null, sNext = null, statsBefore = null, statsAfter = null, abortedMs = null;
    try {
        const ac1 = new AbortController();
        statsBefore = py2Dmol.workerStats();
        const pMid = settle(py2Dmol.showAsync(host, huge, Object.assign({}, UW, { signal: ac1.signal })));
        await until(() => py2Dmol.workerStats().activeWorkers >= 1);
        const tAbort = performance.now();
        ac1.abort('user cancelled');
        sMid = await pMid;
        abortedMs = +(performance.now() - tAbort).toFixed(1);
        statsAfter = py2Dmol.workerStats();
        sNext = await settle(py2Dmol.showAsync(host, B, UW));
        await raf();
        out.abortSignal = {
            pre: outcome(sPre),
            preCanvases,
            mid: outcome(sMid),
            abortedMs,
            termCount,
            workersBefore: statsBefore.workersCreated,
            workersAfter: statsAfter.workersCreated,
            next: outcome(sNext),
            nextShown: nPos(reg()),
            nextLive: sNext.ok && live(sNext.v),
        };
    } finally {
        Worker.prototype.terminate = origTerm;
    }
    clear();

    const acGrid0 = new AbortController();
    acGrid0.abort();
    const sGridPre = await settle(py2Dmol.mountGridAsync([
        { target: hostA, text: B }, { target: hostB, text: A }],
        Object.assign({}, UW, { signal: acGrid0.signal })));
    const acGrid1 = new AbortController();
    const pGridMid = settle(py2Dmol.mountGridAsync([
        { target: hostA, text: huge }, { target: hostB, text: huge }],
        Object.assign({}, UW, { signal: acGrid1.signal })));
    await until(() => py2Dmol.workerStats().activeWorkers >= 1);
    acGrid1.abort();
    const sGridMid = await pGridMid;
    await raf();
    out.abortGridSignal = {
        pre: outcome(sGridPre),
        mid: outcome(sGridMid),
        canvasesA: hostA.querySelectorAll('canvas').length,
        canvasesB: hostB.querySelectorAll('canvas').length,
    };
    clear(); clear(hostB);
}

// STALE DISPOSE: disposing a stale renderer must NOT delete its replacement under the same viewerId.
{
    const opts = { controls: true, play: false, box: false, rotate: false };
    const r1 = py2Dmol.show(host, A, opts);
    await raf();
    // Simulate a replacement registering under the same viewerId while stale r1 is not yet disposed.
    host._py2dmolRenderer = null;
    delete window.py2dmol_viewers[r1.viewerId];
    const r2 = py2Dmol.show(host, B, opts);
    await raf();
    const cfg2 = r2._registryConfig;
    r1.dispose();
    await raf();
    const regEntry = window.py2dmol_viewers[r2.viewerId];
    const cfgEntry = window.py2dmol_configs ? window.py2dmol_configs[r2.viewerId] : null;
    out.staleDispose = {
        r1Disposed: !!r1._disposed,
        r2Disposed: !!r2._disposed,
        regPreserved: !!(regEntry && regEntry.renderer === r2),
        cfgPreserved: !!(cfgEntry && cfgEntry === cfg2),
        elPreserved: host._py2dmolRenderer === r2,
        cssPreserved: !!document.getElementById('py2dmol-embed-css-' + r2.viewerId),
    };
    r2.dispose();
    host.innerHTML = '';
}
return out;
"""]

# Twenty-five notebook viewers on one page: ONE singleton MutationObserver
# callback per DOM mutation, mailbox routing by ID, and auto-dispose on DOM removal (PF17).
NOTEBOOK_25 = [r"""
const snap = window.__snapshot;
const diff = (a, b) => {
    const d = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const x = a[k] || 0, y = b[k] || 0;
        if (x !== y) d[k] = y - x;
    }
    return d;
};
const makeNotebookShell = (id) => `
  <div id="${id}" style="position:relative;display:inline-block;width:120px;height:120px;">
    <div id="mainContainer">
      <div id="viewerWrapper">
        <div id="canvasContainer" style="width:100px;height:100px;">
          <canvas id="canvas"></canvas>
        </div>
        <div id="controlsContainer" style="display:none;">
          <button id="playButton"></button><input type="range" id="frameSlider"><span id="frameCounter"></span>
          <button id="speedButton"></button><button id="overlayButton"></button>
        </div>
      </div>
      <div id="heatmapContainer" style="display:none;"><canvas id="heatmapCanvas" width="100" height="100"></canvas></div>
      <div id="plddtContainer" style="display:none;"></div>
      <div id="scatterContainer" style="display:none;"><canvas id="scatterCanvas" width="100" height="100"></canvas></div>
      <div id="rightPanelContainer" style="display:none;">
        <button id="orientButton"></button><button id="focusButton"></button>
        <input type="checkbox" id="rotationCheckbox"><select id="objectSelect"></select>
        <button id="styleToggle"></button><button id="clipButton"></button><button id="saveImageButton"></button>
        <div id="stylePanelMount"></div><div id="selectionPanelMount"></div>
      </div>
    </div>
    <script type="application/json" id="py2dmol_live_${id}" data-seq="-1"></script>
  </div>`;
const staticFrame = () => ({
    coords: [[0,0,0],[3.8,0,0],[7.6,1.2,0],[11.4,0,0]],
    chains: ['A','A','A','A'],
    position_types: ['P','P','P','P'],
    plddts: [90,85,88,92],
    bonds: [],
});
const mountNotebook = (parent, id, gpu, extraCfg) => {
    parent.insertAdjacentHTML('beforeend', makeNotebookShell(id));
    window.py2dmol_configs = window.py2dmol_configs || {};
    window.py2dmol_staticData = window.py2dmol_staticData || {};
    window.py2dmol_configs[id] = Object.assign(
        { viewer_id: id, display: { size: [100, 100], controls: false }, rendering: { gpu } },
        extraCfg || {}
    );
    window.py2dmol_staticData[id] = [{ name: '0', frames: [staticFrame()] }];
    const container = document.getElementById(id);
    window.initializePy2DmolViewer(container, id);
    return (window.py2dmol_viewers[id] || {}).renderer || null;
};
const root = document.createElement('div');
root.id = 'nbRoot';
document.body.appendChild(root);
L.nbBase = snap();
const N = 25;
L.nbViewers = [];
L.nbCells = [];
for (let i = 0; i < N; i++) {
    const cell = document.createElement('div');
    cell.className = 'cell-output';
    cell.id = 'nb_cell_' + i;
    root.appendChild(cell);
    L.nbViewers.push(mountNotebook(cell, 'nb_v_' + i, false, { autoDisposeGraceMs: 20 }));
    L.nbCells.push(cell);
}
await raf(); await raf();
const sMounted = snap();
const probeOnce = async () => {
    const c0 = window.__track.probeSeen;
    const p = document.createElement('span');
    p.__probe = true;
    document.body.appendChild(p);
    await sleep(30);
    const c1 = window.__track.probeSeen;
    p.remove();
    await sleep(30);
    const c2 = window.__track.probeSeen;
    return { add: c1 - c0, remove: c2 - c1, total: c2 - c0 };
};
const probe25 = await probeOnce();
// Mailbox update targeted at viewer #7 only
const mb7 = document.getElementById('py2dmol_live_nb_v_7');
mb7.setAttribute('data-seq', '1');
mb7.textContent = JSON.stringify({ seq: 1, frames: { '0': [staticFrame()] }, meta: {} });
await sleep(40);
const mailboxRouted = (L.nbViewers[7] && L.nbViewers[7].objectsData['0'].frames.length === 2)
    && (L.nbViewers[0] && L.nbViewers[0].objectsData['0'].frames.length === 1);

// Moving a connected viewer container in a single appendChild must NOT auto-dispose it
const moveEl = document.getElementById('nb_v_4');
root.appendChild(moveEl);
await sleep(40); await raf();
const movedStillAlive = !!(L.nbViewers[4] && !L.nbViewers[4]._disposed);

// Removing an ancestor output cell MUST auto-dispose the viewer inside it
L.nbCells[3].remove();
await sleep(50); await raf();
const removedCellDisposed = !!(L.nbViewers[3] && L.nbViewers[3]._disposed);
const removedRegGone = !window.py2dmol_viewers['nb_v_3'];
const remainingAlive = L.nbViewers.filter((v, idx) => idx !== 3 && v && !v._disposed).length;

// LIFE-1: detach + re-append in a later task stays alive; { autoDispose: false } survives removal
const cReattach = L.nbCells[5];
cReattach.remove();
await sleep(5);
root.appendChild(cReattach);
await sleep(50); await raf();
const reattachedAlive = !!(L.nbViewers[5] && !L.nbViewers[5]._disposed);

const keepCell = document.createElement('div');
root.appendChild(keepCell);
const vKeep = mountNotebook(keepCell, 'nb_v_keep', false, { autoDispose: false });
keepCell.remove();
await sleep(50); await raf();
const optOutAlive = !!(vKeep && !vKeep._disposed);
if (vKeep && !vKeep._disposed) vKeep.dispose();

// LIFE-1: default grace (1000 ms) keeps a viewer alive across an 80 ms detach (> 2 frames)
const defCell = document.createElement('div');
root.appendChild(defCell);
const vDef = mountNotebook(defCell, 'nb_v_def_grace', false);
defCell.remove();
await sleep(80);
root.appendChild(defCell);
await sleep(50); await raf();
const defaultGraceReattachedAlive = !!(vDef && !vDef._disposed);
if (vDef && !vDef._disposed) vDef.dispose();
defCell.remove();

// N1: one bad BroadcastChannel replay update must not drop subsequent updates in the 800 ms window
const errSnapReplay = window.__testErrors.length;
const replayCell = document.createElement('div');
root.appendChild(replayCell);
const vReplay = mountNotebook(replayCell, 'nb_v_replay', false, { autoDisposeGraceMs: 20 });
const replaySender = new BroadcastChannel('py2dmol_nb_v_replay');
replaySender.postMessage({ operation: 'incrementalStateUpdate', args: [{ one: [staticFrame()] }, {}, null], sourceInstanceId: 'sender', seq: 1 });
replaySender.postMessage({ operation: 'incrementalStateUpdate', args: [{ two: [null] }, {}, null], sourceInstanceId: 'sender', seq: 2 });
replaySender.postMessage({ operation: 'incrementalStateUpdate', args: [{ three: [staticFrame()] }, {}, null], sourceInstanceId: 'sender', seq: 3 });
await sleep(900);
const replayNames = vReplay ? Object.keys(vReplay.objectsData || {}) : [];
const replayIsolated = replayNames.includes('one') && replayNames.includes('three');
replaySender.close();
window.__testErrors.length = errSnapReplay;
replayCell.remove();
await sleep(50); await raf();

// LIFE-2: throwing mailbox on one viewer must not block sibling update or removal disposal
const errSnapLen = window.__testErrors.length;
const throwCell = document.createElement('div');
root.appendChild(throwCell);
const vThrow = mountNotebook(throwCell, 'nb_v_throw', false, { autoDisposeGraceMs: 20 });
window.py2dmol_viewers['nb_v_throw'].handleIncrementalStateUpdate = () => { throw new Error('boom-mailbox'); };
const mbThrow = document.getElementById('py2dmol_live_nb_v_throw');
mbThrow.setAttribute('data-seq', '1');
mbThrow.textContent = JSON.stringify({ seq: 1, frames: { '0': [staticFrame()] }, meta: {} });
const mbSib = document.getElementById('py2dmol_live_nb_v_8');
mbSib.setAttribute('data-seq', '1');
mbSib.textContent = JSON.stringify({ seq: 1, frames: { '0': [staticFrame()] }, meta: {} });
L.nbCells[9].remove();
await sleep(50); await raf();
const siblingUpdatedAfterThrow = !!(L.nbViewers[8] && L.nbViewers[8].objectsData['0'].frames.length === 2);
const removedAfterThrowDisposed = !!(L.nbViewers[9] && L.nbViewers[9]._disposed);
window.__testErrors.length = errSnapLen;
throwCell.remove();
await sleep(50); await raf();

// Remove the other CPU viewers cleanly, then verify 1 GPU cell removal auto-disposes too
L.nbCells.forEach((c, idx) => { if (idx !== 3 && idx !== 5 && idx !== 9) c.remove(); });
cReattach.remove();
moveEl.remove();
await sleep(50); await raf();
const allCpuDisposed = L.nbViewers.every((v) => v && v._disposed);
const gpuCell = document.createElement('div');
root.appendChild(gpuCell);
const vGpu = mountNotebook(gpuCell, 'nb_v_gpu', true, { autoDisposeGraceMs: 20 });
await raf(); await raf();
gpuCell.remove();
await sleep(50); await raf();
L.nbGpuDisposed = !!(vGpu && vGpu._disposed);
root.remove();
return {
    count: L.nbViewers.length,
    mutationObserversAt25: sMounted['observers:mutation'] || 0,
    bodyMutationObserversAt25: sMounted['observers:mutation on body'] || 0,
    probeCallbacksAt25: probe25,
    mailboxRouted,
    movedStillAlive,
    reattachedAlive,
    optOutAlive,
    defaultGraceReattachedAlive,
    replayIsolated,
    siblingUpdatedAfterThrow,
    removedAfterThrowDisposed,
    removedCellDisposed,
    removedRegGone,
    remainingAlive,
    allCpuDisposed,
    gpuCellRemovedDisposed: L.nbGpuDisposed,
};
""", r"""
const snap = window.__snapshot;
const diff = (a, b) => {
    const d = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const x = a[k] || 0, y = b[k] || 0;
        if (x !== y) d[k] = y - x;
    }
    return d;
};
const c0 = window.__track.probeSeen;
const p = document.createElement('span');
p.__probe = true;
document.body.appendChild(p);
await sleep(30);
p.remove();
await sleep(30);
return {
    finalLeaks: diff(L.nbBase, snap()),
    probeCallbacksAtZero: window.__track.probeSeen - c0,
    errors: errors(),
};
"""]

# Full mount with all panels (slots, heatmap, plddt, scatter, seq, msa, selection, controls) ->
# dispose returns listener/observer/scheduler/panel counts to baseline while vB keeps drawing.
ALL_PANELS = [r"""
const snap = window.__snapshot;
const diff = (a, b) => {
    const d = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const x = a[k] || 0, y = b[k] || 0;
        if (x !== y) d[k] = y - x;
    }
    return d;
};
const vB = L.vB = py2Dmol.show(hostB, __makeCIF(140, 'vb'), Object.assign({}, UW, { rotate: true }));
L.bDraws = 0;
const bDraw = vB._renderToContext.bind(vB);
vB._renderToContext = (...a) => { L.bDraws++; return bDraw(...a); };
await raf(); await raf();
L.base = snap();
L.baseScopedStyles = document.querySelectorAll('style[id^="py2dmol-selection-css-"], style[id^="py2dmol-embed-css-"]').length;
L.baseSched = window.py2dmolScheduler.stats();

const stageRoot = document.createElement('div');
stageRoot.innerHTML = `
  <div id="panelHost" data-track style="width:900px;">
    <div id="mainContainer" style="display:flex;gap:12px;">
      <div id="viewerWrapper">
        <div id="canvasContainer" style="width:260px;height:220px;"><canvas id="canvas"></canvas></div>
        <div id="controlsContainer">
          <button id="playButton"></button><input type="range" id="frameSlider" min="0" max="2" value="0">
          <span id="frameCounter"></span><button id="speedButton"></button><button id="overlayButton"></button>
        </div>
      </div>
      <div id="heatmapContainer"><canvas id="heatmapCanvas" width="220" height="220"></canvas></div>
      <div id="plddtContainer"></div>
      <div id="scatterContainer"><canvas id="scatterCanvas" width="220" height="220"></canvas></div>
      <div id="rightPanelContainer">
        <button id="orientButton"></button><button id="focusButton"></button>
        <input type="checkbox" id="rotationCheckbox"><select id="objectSelect"></select>
        <button id="styleToggle"></button><button id="clipButton"></button><button id="saveImageButton"></button>
        <div id="stylePanelMount"></div><div id="selectionPanelMount"></div>
      </div>
    </div>
  </div>
  <div id="sequence-viewer-container"><div class="sequence-actions"></div><div id="sequenceView"></div></div>
  <div id="msa-viewer-container"><div id="msa-buttons">
    <select id="msaModeSelect"><option value="msa">MSA</option><option value="pssm">PSSM</option></select>
    <input id="coverageSlider" type="range" min="0" max="100" value="75"><span id="coverageValue">75%</span>
    <input id="identitySlider" type="range" min="0" max="100" value="15"><span id="identityValue">15%</span>
    <span id="msaSequenceCount"></span><select id="msaChainSelect"></select>
  </div><div id="msaView"></div></div>`;
document.body.appendChild(stageRoot);

const NRES = 20;
const mat = (val) => Array.from({ length: NRES }, (_, i) => Array.from({ length: NRES }, (_, j) => +(val + Math.abs(i - j) * 0.2).toFixed(2)));
const coords = Array.from({ length: NRES }, (_, i) => [i * 3.8, Math.sin(i) * 2, Math.cos(i) * 2]);
const chains = Array.from({ length: NRES }, () => 'A');
const ptypes = Array.from({ length: NRES }, () => 'P');
const plddts = Array.from({ length: NRES }, (_, i) => 60 + (i % 35));
const rnums = Array.from({ length: NRES }, (_, i) => i + 1);
const pae = mat(1.0);
const disto = mat(2.0);
const frames = [0, 1, 2].map((fi) => ({
    coords: coords.map(([x, y, z]) => [x + fi * 0.1, y, z]),
    chains, position_types: ptypes, plddts, pae, pae_n: NRES,
    maps: { pae: { matrix: pae, label: 'PAE' }, distogram: { matrix: disto, label: 'Distogram' } },
    scatter: [fi + 1, (fi + 1) * 2.5],
    residue_numbers: rnums,
    position_names: Array.from({ length: NRES }, () => 'ALA'),
    bonds: [],
}));
window.py2dmol_configs = window.py2dmol_configs || {};
window.py2dmol_staticData = window.py2dmol_staticData || {};
const vId = 'panelHost';
window.py2dmol_configs[vId] = {
    viewer_id: vId,
    display: { size: [260, 220], controls: true },
    playback: { play: true },
    selection: { enabled: true },
    heatmap: { enabled: true },
    pae: { enabled: true },
    plddt: { enabled: true },
    scatter: { enabled: true },
    slots: ['pae', 'plddt', 'scatter'],
    rendering: { gpu: true, autoRotate: true },
};
window.py2dmol_staticData[vId] = [{ name: 'obj0', scatter_config: { xlabel: 'X', ylabel: 'Y' }, frames }];
const panelHost = document.getElementById('panelHost');
window.initializePy2DmolViewer(panelHost, vId);
const vA = L.vA = (window.py2dmol_viewers[vId] || {}).renderer || null;
await raf(); await raf(); await sleep(40);

// Activate SEQ and MSA panels against vA and exercise interactions (PSSM hover + canvas drags)
if (window.SEQ) {
    window.SEQ.setCallbacks({
        getRenderer: () => (L.vA && !L.vA._disposed ? L.vA : null),
        getObjectSelect: () => document.querySelector('#panelHost #objectSelect'),
        applySelection: () => {},
    });
    window.SEQ.buildView();
    window.SEQ.setHoveredResidue({ position: 0, chain: 'A', residueNumber: 1, resName: 'ALA' });
}
if (window.MSA) {
    window.MSA.setCallbacks({
        getRenderer: () => (L.vA && !L.vA._disposed ? L.vA : null),
        onFilterChange: () => {},
        updateStructure: () => {},
    });
    const msaData = window.MSA.parseFasta('>query\n' + 'A'.repeat(NRES) + '\n>hit1\n' + 'AT'.repeat(NRES / 2) + '\n');
    window.MSA.setMSAData(msaData, 'A');
    window.MSA.setMSAMode('pssm');
    await raf();
    const pssmCv = document.querySelector('#msa-viewer-container canvas');
    if (pssmCv) pssmCv.dispatchEvent(new MouseEvent('mousemove', { clientX: 40, clientY: 40, bubbles: true }));
    window.MSA.setMSAMode('msa');
    await raf();
    const msaCv = document.querySelector('#msa-viewer-container canvas');
    if (msaCv) msaCv.dispatchEvent(new MouseEvent('mousedown', { clientX: 40, clientY: 20, bubbles: true }));
}
if (vA && vA.heatmapRenderer && vA.heatmapRenderer.canvas) {
    vA.heatmapRenderer.canvas.dispatchEvent(new MouseEvent('mousedown', { clientX: 50, clientY: 50, bubbles: true }));
}
if (vA && vA.canvas) {
    vA.canvas.dispatchEvent(new MouseEvent('mousedown', { clientX: 50, clientY: 50, bubbles: true }));
}
await raf();
const duringTakes = diff(L.base, snap());
const liveSummary = {
    hasHeatmap: !!(vA && vA.heatmapRenderer),
    hasPlddt: !!(vA && vA.plddtRenderer),
    hasScatter: !!(vA && vA.scatterRenderer),
    hasSlots: !!(vA && vA._slots),
    hasSeqCanvas: !!document.querySelector('#sequenceView canvas'),
    hasMsaCanvas: !!document.querySelector('#msa-viewer-container canvas'),
    tookSubscriptions: Object.keys(duringTakes).length > 0,
};

L.vARef = new WeakRef(vA);
vA.dispose();
L.vA = null;
L.afterDisposeRefs = {
    heatmapNull: vA.heatmapRenderer === null,
    scatterNull: vA.scatterRenderer === null,
    plddtNull: vA.plddtRenderer === null,
    slotsNull: vA._slots === null,
    heatmapPoolEmpty: !vA._heatmapPool || vA._heatmapPool.length === 0,
};
panelHost.innerHTML = '';
stageRoot.remove();
L.bDrawsMid = L.bDraws;
await raf(); await raf(); await sleep(40);
return { liveSummary, afterDisposeRefs: L.afterDisposeRefs };
""", r"""
const snap = window.__snapshot;
const diff = (a, b) => {
    const d = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const x = a[k] || 0, y = b[k] || 0;
        if (x !== y) d[k] = y - x;
    }
    return d;
};
const vB = L.vB;
for (let i = 0; i < 6; i++) await raf();
const bDrawsEnd = L.bDraws;
vB.render('final check');
const sched = window.py2dmolScheduler.stats();
const res = {
    leaked: diff(L.base, snap()),
    scopedStylesDelta: document.querySelectorAll('style[id^="py2dmol-selection-css-"], style[id^="py2dmol-embed-css-"]').length - L.baseScopedStyles,
    disposedAlive: L.vARef.deref() ? 1 : 0,
    sched: {
        registeredDelta: sched.registered - L.baseSched.registered,
        urgentCount: sched.urgentCount,
        bgSpinCount: sched.bgSpinCount,
    },
    secondViewer: {
        drawsAdvanced: bDrawsEnd > L.bDrawsMid,
        disposed: !!vB._disposed,
        useGPU: !!vB.useGPU,
        style: vB.style,
        gpuDrewLastFrame: !!vB.gpuDrewLastFrame,
    },
    errors: errors(),
};
vB.dispose();
return res;
"""]



def check_retention(res):
    a, r = res["afterChanges"], res["resize"]
    print(f"   retention: {a['mounts']} structure changes, {a['disposedAlive']} disposed renderers alive,"
          f" heap {a['heapMB']} MB against {res['heapBaselineMB']} MB at the start;"
          f" resize: {r['renderCallsOnDisposed']} render calls on disposed renderers")
    assert res["shownLast"] == 2400, f"the last mount did not show the structure it was given: {res['shownLast']}"
    # At most one: the host keeps a reference to the viewer mounted last
    # (el._py2dmolRenderer), until the next mount replaces it.
    assert a["disposedAlive"] <= 1, f"R3: disposed renderers are still alive after {a['mounts']} changes: {a}"
    assert res["afterResize"]["disposedAlive"] <= 1, f"R3: disposed renderers alive after a resize: {res['afterResize']}"
    grew = a["heapMB"] - res["heapBaselineMB"]
    assert grew < 8, f"R3: the heap grew {grew:.1f} MB over {a['mounts']} structure changes: {res}"
    assert r["renderCallsOnDisposed"] == 0 and r["framesOnDisposed"] == 0, (
        f"R3: a resize ran renders on disposed renderers: {r}")
    assert res["directRenderOnDisposed"]["framesOnDisposed"] == 0, (
        f"render() on a disposed renderer still drew: {res['directRenderOnDisposed']}")
    s = res["second"]
    assert s["stalls"] == 0 and s["drewAfterResize"], f"the second viewer stopped drawing: {s}"
    assert not s["disposed"] and s["registered"] and s["gpuDrewLastFrame"], f"the second viewer was disturbed: {s}"
    assert res["glError"] in (0, None), f"WebGL error after the churn: {res['glError']}"
    assert not res["errors"], f"page errors: {res['errors']}"


def check_listeners(res):
    took = res["controlsMountTakes"]
    print("   controls mount takes:", json.dumps(took, sort_keys=True))
    print("   after dispose:", json.dumps(res["controlsAfterDispose"]),
          "| after 12 mounts and the last dispose:", json.dumps(res["controlsAfterFinalDispose"]),
          f"| {res['controlsDisposedAlive']} of 12 disposed renderers alive")
    # What the probe of R4 counted, and three it did not: the five capture
    # listeners the selection panel puts on the host and the slider readout's
    # document listener held a disposed renderer each as well. If a mount
    # stops taking one of these, the checks below pass for the wrong reason.
    for k in ("window:mouseup", "document:fullscreenchange", "document:click",
              "document:py2dmol-residue-selection-change", "document:pointerup",
              "#hostA:click:capture", "observers:mutation on body", "observers:resize", "channels:open"):
        assert took.get(k, 0) >= 1, f"a controls mount no longer takes {k}; update this check: {took}"
    assert not res["controlsAfterDispose"], (
        f"R4: dispose() left subscriptions behind: {res['controlsAfterDispose']}")
    assert res["controls12Mounts"] == took, (
        f"R4: subscriptions grow with remounts: {res['controls12Mounts']} against one mount's {took}")
    assert not res["controlsAfterFinalDispose"], (
        f"R4: twelve mounts left subscriptions behind: {res['controlsAfterFinalDispose']}")
    # One may stay: the host keeps the viewer mounted last (el._py2dmolRenderer).
    assert res["controlsDisposedAlive"] <= 1, (
        f"R4: {res['controlsDisposedAlive']} of 12 disposed controls renderers are still alive")
    m = res["mouseup"]
    assert m["liveFlagCleared"] and not m["disposedFlagCleared"], f"R4: a window mouseup reached a disposed renderer: {m}"
    assert res["callbacksPerMutationOneLive"] >= 1, "the body observers saw nothing; the probe node is not reaching them"
    assert res["callbacksPerMutationAfter12"] == res["callbacksPerMutationOneLive"], (
        f"R4: one DOM change runs more observer callbacks after remounts: "
        f"{res['callbacksPerMutationOneLive']} -> {res['callbacksPerMutationAfter12']}")
    assert res["callbacksPerMutationNoneLive"] == 0, (
        f"R4: observers of disposed viewers still run: {res['callbacksPerMutationNoneLive']} callbacks")
    print("   bare mount takes:", json.dumps(res["bareMountTakes"], sort_keys=True),
          "| after dispose:", json.dumps(res["bareAfterDispose"]))
    assert res["bareMountTakes"].get("observers:resize", 0) >= 1, f"a bare mount no longer observes its host: {res['bareMountTakes']}"
    assert not res["bareAfterDispose"] and not res["bareAfterFinalDispose"], (
        f"R3: a bare mount left subscriptions behind: {res['bareAfterDispose']} / {res['bareAfterFinalDispose']}")
    b = res["bareResizeAfterDispose"]
    assert b["renders"] == 0 and b["resizes"] == 0, f"R3: a resize reached a disposed bare renderer: {b}"
    assert not res["final"], f"subscriptions left on the page: {res['final']}"
    gf = res["gridFailedParse"]
    assert gf["rejected"] and gf["canvasesA"] == 0 and gf["canvasesB"] == 0, f"failed grid mounted partial cells: {gf}"
    assert not gf["leaked"], f"failed grid leaked listeners/observers: {gf}"
    assert gf["recovered"] == [True, True] and not gf["afterRecoverDispose"], f"subsequent grid failed/leaked: {gf}"
    gs = res["gridRemovedStringListeners"]
    assert gs["error"] and "missing target" in gs["error"] and gs["canvasesB"] == 0 and not gs["leaked"], (
        f"removed string target grid leaked or did not fail with missing target: {gs}"
    )
    gd = res["gridRemovedDetachedListeners"]
    assert gd["result"] and gd["result"]["resolved"] == 2 and gd["result"]["detachedConnected"] is False, (
        f"detached element target grid behaved unexpectedly: {gd}"
    )
    assert not gd["leaked"], f"detached element target grid leaked listeners/observers after dispose: {gd}"
    assert not res["errors"], f"page errors: {res['errors']}"


def check_mounts(res):
    cold, warm = res["naturalCold"], res["naturalWarm"]
    print(f"   cold pool (workers before: {cold['workersBefore']}): settled {cold['order']}, big {cold['big']},"
          f" newer {cold['newer']}, shown {cold['shown']}")
    print("   warm pool:", "; ".join(f"{r['order']} -> {r['shown']}" for r in warm))
    for name in ("newerFirst", "olderFirst", "asyncThenSync", "gridSuperseded", "gridPlain",
                 "gridSameElementTwice", "gridFailedParse", "gridRemovedStringTarget",
                 "gridRemovedDetachedTarget", "uniweave", "fireAndForget"):
        print(f"   {name}:", json.dumps(res[name], sort_keys=True))
    assert cold["workersBefore"] == 0, f"the cold case ran on a warm pool: {res['statsBefore']}"
    for case in [cold] + warm:
        assert case["shown"] == 142 and case["newerLive"], f"R2: the newer request is not what the element shows: {case}"
        assert case["big"] == "AbortError" and case["newer"] == "resolved", f"R2: the superseded call did not reject with AbortError: {case}"
    n = res["newerFirst"]
    assert n["shownAfterNewer"] == 142 and n["shown"] == 142 and n["newerLive"], f"R2: the older parse resolving last replaced the newer viewer: {n}"
    assert n["newer"] == "resolved" and n["older"] == "AbortError", f"R2: the superseded call did not reject with AbortError: {n}"
    assert "superseded" in (n["olderMessage"] or ""), f"the AbortError does not say why: {n}"
    o = res["olderFirst"]
    assert o["shownAfterOlder"] is None and o["shown"] == 142 and o["newerLive"], (
        f"a superseded call that finished first still mounted: {o}")
    assert o["newer"] == "resolved" and o["older"] == "AbortError", f"the superseded call did not reject with AbortError: {o}"
    a = res["asyncThenSync"]
    assert a["shown"] == 142 and a["newerLive"] and a["older"] == "AbortError", f"R2: an async call replaced the sync one after it: {a}"
    g = res["gridSuperseded"]
    assert g["grid"] == "AbortError" and g["shownA"] == 142 and g["newerLive"] and g["canvasesB"] == 0, (
        f"R2: a superseded grid mounted: {g}")
    assert res["gridPlain"] == {"grid": "resolved", "shown": [142, 393], "live": [True, True]}, (
        f"a grid nobody superseded did not mount: {res['gridPlain']}")
    assert res["gridSameElementTwice"] == {"grid": "resolved", "shown": 142}, (
        f"a grid naming one element twice superseded itself: {res['gridSameElementTwice']}")
    gfp = res["gridFailedParse"]
    assert gfp["invalid"] == "Error" and gfp["blank"] == "Error" and gfp["canvasesDuringFail"] == 0, (
        f"failed grid parse did not reject cleanly: {gfp}")
    assert gfp["afterGrid" if "afterGrid" in gfp else "afterFail"] == "resolved", gfp
    assert gfp["afterShown"] == [142, 393] and gfp["afterLive"] == [True, True], (
        f"subsequent mount after failed grid failed: {gfp}")
    grs = res["gridRemovedStringTarget"]
    assert grs["grid"] == "Error" and "missing target" in (grs["message"] or "") and grs["canvasesBOnFail"] == 0, (
        f"removed string target did not reject cleanly with missing target: {grs}")
    assert grs["afterGrid"] == "resolved" and grs["afterShown"] == [142, 393], (
        f"subsequent mount after removed string target failed: {grs}")
    grd = res["gridRemovedDetachedTarget"]
    assert grd["grid"] == "resolved" and grd["shown"] == [393, 142] and grd["detachedConnected"] is False and grd["disposedAll"], (
        f"detached element reference during mountGridAsync behaved unexpectedly: {grd}")
    u = res["uniweave"]
    assert u["libError"] is None, f"UniWeave's mount effect would show an error: {u}"
    assert u["viewerLive"] and u["shown"] == 142 and u["canvases"] >= 1, f"UniWeave's mount effect lost the new viewer: {u}"
    assert u["events"] == ["committed 142", "rejection ignored (cancelled): AbortError"], f"unexpected mount effect events: {u}"
    f = res["fireAndForget"]
    assert f["shown"] == 142 and f["newerLive"], f"R2: an uncaught older call replaced the newer viewer: {f}"
    assert len(f["pageErrors"]) == 1 and f["pageErrors"][0].startswith("unhandledrejection: AbortError"), (
        f"a superseded call nobody catches should surface as one unhandled AbortError: {f}")
    ab = res["abortSignal"]
    print("   abortSignal:", json.dumps(ab, sort_keys=True))
    assert ab["pre"] == "AbortError" and ab["preCanvases"] == 0, f"pre-aborted showAsync did not reject cleanly: {ab}"
    assert ab["mid"] == "AbortError", f"mid-parse aborted showAsync did not reject with AbortError: {ab}"
    assert ab["termCount"] >= 1 and ab["workersAfter"] > ab["workersBefore"], (
        f"PF18: active worker was not terminated and replaced on AbortSignal: {ab}")
    assert ab["next"] == "resolved" and ab["nextShown"] == 142 and ab["nextLive"], (
        f"PF18: subsequent showAsync after AbortSignal did not resolve cleanly: {ab}")
    ag = res["abortGridSignal"]
    print("   abortGridSignal:", json.dumps(ag, sort_keys=True))
    assert ag["pre"] == "AbortError" and ag["mid"] == "AbortError", f"mountGridAsync AbortSignal did not reject: {ag}"
    assert ag["canvasesA"] == 0 and ag["canvasesB"] == 0, f"aborted mountGridAsync mounted canvases: {ag}"
    sd = res["staleDispose"]
    print("   staleDispose:", json.dumps(sd, sort_keys=True))
    assert sd["r1Disposed"] and not sd["r2Disposed"], f"staleDispose state invalid: {sd}"
    assert sd["regPreserved"] and sd["cfgPreserved"] and sd["elPreserved"] and sd["cssPreserved"], (
        f"A2: disposing stale renderer deleted replacement registry/DOM entries under the same viewerId: {sd}")
    assert not res["errors"], f"page errors: {res['errors']}"


def check_notebook_25(res):
    print("   notebook25:", json.dumps(res, sort_keys=True))
    assert res["count"] == 25, res
    assert res["bodyMutationObserversAt25"] == 1, (
        f"PF17: expected 1 singleton body MutationObserver for 25 notebook viewers: {res}")
    p25 = res["probeCallbacksAt25"]
    assert p25["add"] == 1 and p25["remove"] == 1, (
        f"PF17: expected 1 observer callback per DOM change with 25 notebook viewers: {p25}")
    assert res["mailboxRouted"], f"mailbox update did not route to target viewer only: {res}"
    assert res["movedStillAlive"], f"reparenting a viewer container should not auto-dispose it: {res}"
    assert res["reattachedAlive"], f"LIFE-1: detach + re-append in later task should stay alive: {res}"
    assert res["defaultGraceReattachedAlive"], f"LIFE-1: default 1000 ms grace should survive 80 ms detach: {res}"
    assert res["replayIsolated"], f"N1: bad BroadcastChannel replay update dropped later updates: {res}"
    assert res["optOutAlive"], f"LIFE-1: autoDispose=false should stay alive after removal: {res}"
    assert res["siblingUpdatedAfterThrow"] and res["removedAfterThrowDisposed"], (
        f"LIFE-2: throwing mailbox blocked sibling update or removal disposal: {res}")
    assert res["removedCellDisposed"] and res["removedRegGone"] and res["remainingAlive"] == 24, (
        f"removing a cell output did not auto-dispose only that viewer: {res}")
    assert res["allCpuDisposed"] and res["gpuCellRemovedDisposed"], f"cleanup did not dispose all viewers: {res}"
    assert not res["finalLeaks"], f"notebook25 left subscriptions behind: {res['finalLeaks']}"
    assert res["probeCallbacksAtZero"] == 0, f"page observer stayed active at 0 viewers: {res}"
    assert not res["errors"], f"page errors: {res['errors']}"


def check_all_panels(res):
    print("   allPanels:", json.dumps(res, sort_keys=True))
    ls = res["liveSummary"]
    assert ls["hasHeatmap"] and ls["hasPlddt"] and ls["hasScatter"] and ls["hasSlots"], ls
    assert ls["hasSeqCanvas"] and ls["hasMsaCanvas"] and ls["tookSubscriptions"], ls
    adr = res["afterDisposeRefs"]
    assert all(adr.values()), f"dispose() did not clear panel references: {adr}"
    assert not res["leaked"], f"allPanels leaked subscriptions on dispose(): {res['leaked']}"
    assert res["scopedStylesDelta"] == 0, f"allPanels leaked scoped style tags: {res['scopedStylesDelta']}"
    assert res["disposedAlive"] == 0, f"allPanels disposed renderer retained: {res}"
    sched = res["sched"]
    assert sched["registeredDelta"] == 0 and sched["urgentCount"] == 0 and sched["bgSpinCount"] == 0, (
        f"allPanels scheduler state did not return to baseline: {sched}")
    sec = res["secondViewer"]
    assert sec["drawsAdvanced"] and not sec["disposed"] and (not sec["useGPU"] or sec["gpuDrewLastFrame"]), (
        f"second viewer stopped drawing after allPanels dispose: {sec}")
    assert not res["errors"], f"page errors: {res['errors']}"


# Public object-management/read API and WebGL2 surface/opacity/cache teardown on removeObject
OBJECT_LIFECYCLE = [r"""
const cifA = __makeCIF(40, 'objA');
const r = L.vObj = py2Dmol.show(hostA, cifA, Object.assign({}, UW, { name: 'objA' }));
await raf(); await raf();
const frameB = py2Dmol.frameFromText(__makeCIF(24, 'objB'));
r.addObject('objB');
r.addFrame(frameB, 'objB');
r.showObjects(['objA', 'objB']);
await raf(); await raf();

const fA0 = r.getObjectFrame('objA', 0);
const fA0Again = r.getObjectFrame('objA', 0);
const fB0 = r.getObjectFrame('objB', 0);
const cA1 = r.getObjectCenter('objA');
const cA2 = r.getObjectCenter('objA');
const extentA = r.getObjectExtent('objA');
const vc = r.getViewCenter('objA');
const namesBefore = r.getObjectNames();
const switchedOk = r.setActiveObject('objA');
const activeAfterSwitch = r.getActiveObjectName();
const switchedBad = r.setActiveObject('nonexistent');

r.setStyleForObject('objB', 'tube');
const styleB = r.getObjectStyle('objB');
r.setObjectOpacity({ 0: 0.35, 1: 0.5 }, 'objB');
const drawnOpBefore = r.drawnOpacity() ? r.drawnOpacity().size : 0;

// Enable Gaussian surface and wait until built so a surface cache lease is active
await r.setSurface({ preset: 'coarse', sync: true });
await raf();
const surfBefore = r.getSurface('default');
const cacheBefore = window.py2dmolSurfaceCache ? window.py2dmolSurfaceCache.meshCacheStats() : null;

// Remove objB and verify caches, opacity, shownObjects, and drawn positions update cleanly
const removedB = r.removeObject('objB');
const surfImmediateAfterB = r.getSurface('default');
await raf(); await raf();
let surfAfterB = r.getSurface('default');
const surfWaitT0 = performance.now();
while (surfAfterB && surfAfterB.enabled && (surfAfterB.building || surfAfterB.vertexCount === 0)
    && (performance.now() - surfWaitT0) < 2500) {
    await raf();
    surfAfterB = r.getSurface('default');
}
const namesAfterB = r.getObjectNames();
const drawnAfterB = r.drawnObjects();
const drawnOpAfterB = r.drawnOpacity() ? r.drawnOpacity().size : 0;
const coordsLenAfterB = r.coords ? r.coords.length : 0;
const glErrMid = r.gl ? r.gl.getError() : 0;

// Remove final object objA -> delegates to clearAllObjects and releases all surface leases
const removedA = r.removeObject('objA');
await raf();
const namesAfterA = r.getObjectNames();
const activeAfterA = r.getActiveObjectName();
const surfAfterA = r.getSurface('default');
const cacheAfterA = window.py2dmolSurfaceCache ? window.py2dmolSurfaceCache.meshCacheStats() : null;
const glErrEnd = r.gl ? r.gl.getError() : 0;

// Re-mount on same viewer after clearing to prove no stale state persists
r.addObject('fresh');
r.addFrame(frameB, 'fresh');
await raf();
const namesAfterRemount = r.getObjectNames();
const coordsAfterRemount = r.coords ? r.coords.length : 0;
destroyLikeUniWeave(r, hostA);

return {
    namesBefore,
    hasA: fA0 !== null,
    zeroCopyFrame: fA0 === fA0Again && fB0 === frameB,
    zeroCopyCenter: Array.isArray(cA1) && cA1.length === 3 && cA1 === cA2,
    extentA,
    extentAAfterRemove: r.getObjectExtent('objA'),
    hasViewCenter: !!(vc && Number.isFinite(vc.x) && Number.isFinite(vc.y) && Number.isFinite(vc.z)),
    switchedOk,
    activeAfterSwitch,
    switchedBad,
    styleB,
    drawnOpBefore,
    surfBuilt: !!(surfBefore && surfBefore.enabled && surfBefore.vertexCount > 0),
    surfBeforeVerts: surfBefore ? surfBefore.vertexCount : 0,
    surfImmediateVertsAfterB: surfImmediateAfterB ? surfImmediateAfterB.vertexCount : -1,
    leasesBefore: cacheBefore ? cacheBefore.leases : -1,
    removedB,
    namesAfterB,
    drawnAfterB,
    drawnOpAfterB,
    coordsLenAfterB,
    surfAfterB: surfAfterB ? { enabled: surfAfterB.enabled, vertexCount: surfAfterB.vertexCount } : null,
    glErrMid,
    removedA,
    namesAfterA,
    activeAfterA,
    surfAfterA,
    leasesAfterA: cacheAfterA ? cacheAfterA.leases : -1,
    glErrEnd,
    namesAfterRemount,
    coordsAfterRemount,
    errors: errors(),
};
"""]


def check_object_lifecycle(res):
    print("   objectLifecycle:", json.dumps(res, sort_keys=True))
    assert res["namesBefore"] == ["objA", "objB"], res
    assert res["hasA"] and res["zeroCopyFrame"] and res["zeroCopyCenter"], res
    assert isinstance(res["extentA"], (int, float)) and res["extentA"] > 0, res
    assert res["extentAAfterRemove"] is None, res
    assert res["hasViewCenter"], res
    assert res["switchedOk"] and res["activeAfterSwitch"] == "objA" and not res["switchedBad"], res
    assert res["styleB"] == "tube", res
    assert res["drawnOpBefore"] == 2, res
    assert res["surfBuilt"] and res["leasesBefore"] >= 1, res
    assert res["removedB"] and res["namesAfterB"] == ["objA"] and res["drawnAfterB"] == ["objA"], res
    assert res["drawnOpAfterB"] == 0, f"opacity cache not invalidated on removeObject: {res}"
    assert res["coordsLenAfterB"] == 40, f"drawn coords not rebuilt to objA length: {res}"
    assert res["surfImmediateVertsAfterB"] == 0, f"stale merged surface not cleared immediately on removeObject (SURF-8): {res}"
    assert res["surfAfterB"] and res["surfAfterB"]["enabled"] and res["surfAfterB"]["vertexCount"] > 0 and res["surfAfterB"]["vertexCount"] < res["surfBeforeVerts"], res
    assert res["glErrMid"] in (0, None), res
    assert res["removedA"] and res["namesAfterA"] == [] and res["activeAfterA"] is None, res
    assert res["surfAfterA"] is None and res["leasesAfterA"] == 0, (
        f"final removeObject did not release surface slot/lease: {res}")
    assert res["glErrEnd"] in (0, None), res
    assert res["namesAfterRemount"] == ["fresh"] and res["coordsAfterRemount"] == 24, res
    assert not res["errors"], f"page errors: {res['errors']}"


# Multi-viewer highlight/opacity isolation across shared WebGL2 context (zero steady-state visStateUploads)
MULTI_VIEWER_HIGHLIGHT = [r"""
const GPU = window.py2dmolCartoonGPU;
const gridHost = document.createElement('div');
gridHost.style.cssText = 'position:fixed;left:10px;top:10px;display:flex;flex-wrap:wrap;gap:6px;';
document.body.appendChild(gridHost);

const viewers = [];
const hosts = [];
const NVIEW = 8;
for (let i = 0; i < NVIEW; i++) {
    const h = document.createElement('div');
    h.style.cssText = 'width:120px;height:120px;';
    gridHost.appendChild(h);
    hosts.push(h);
    const style = i < 6 ? 'cartoon' : 'tube';
    const v = py2Dmol.show(h, __makeCIF(40 + i * 6, 'mv_' + i), Object.assign({}, UW, { style }));
    v.setColor('plddt');
    v.setHighlightState({ selected: [0, 2, 4], dimmed: [6, 7], dimUnmarked: true }, true);
    viewers.push(v);
}
for (let i = 0; i < NVIEW; i++) viewers[i].render('init-highlight');
await raf(); await raf();

// Settle one-time deferred software-GL AA drop before measuring steady state.
for (let f = 0; f < 3; f++) {
    const ang = (f + 1) * 0.05;
    const c = Math.cos(ang), s = Math.sin(ang);
    const rot = [[c, 0, s], [0, 1, 0], [-s, 0, c]];
    for (let i = 0; i < NVIEW; i++) {
        viewers[i].setCamera({ rotation: rot }, { motion: true, silent: true });
    }
    await raf();
}

const visAfterWarmup = GPU ? GPU.occStats().visStateUploads : -1;
const slotsAtPeak = GPU ? GPU.occStats().visSlots : -1;

for (let frame = 0; frame < 32; frame++) {
    const ang = 0.2 + (frame + 1) * 0.08;
    const c = Math.cos(ang), s = Math.sin(ang);
    const rot = [[c, 0, s], [0, 1, 0], [-s, 0, c]];
    for (let i = 0; i < NVIEW; i++) {
        viewers[i].setCamera({ rotation: rot }, { motion: true, silent: true });
    }
    await raf();
}

const visAfterRotate = GPU ? GPU.occStats().visStateUploads : -1;
const cacheAtPeak = GPU ? GPU.meshCacheStats() : null;
const glErrRotate = (viewers[0] && viewers[0].gl) ? viewers[0].gl.getError() : 0;

for (let i = 0; i < NVIEW; i++) {
    viewers[i].setHighlightState(null, false);
}
await raf();
const visAfterClear = GPU ? GPU.occStats().visStateUploads : -1;
const glErrClear = (viewers[0] && viewers[0].gl) ? viewers[0].gl.getError() : 0;

for (let i = 0; i < NVIEW; i++) {
    destroyLikeUniWeave(viewers[i], hosts[i]);
}
gridHost.remove();
await raf();
const slotsAfterDestroy = GPU ? GPU.occStats().visSlots : -1;

return {
    visAfterWarmup,
    visAfterRotate,
    visDeltaRotate: visAfterRotate - visAfterWarmup,
    visDeltaClear: visAfterClear - visAfterRotate,
    slotsAtPeak,
    slotsAfterDestroy,
    cacheEntries: cacheAtPeak ? cacheAtPeak.entries : -1,
    tubeEntries: cacheAtPeak ? cacheAtPeak.tubeEntries : -1,
    glErrRotate,
    glErrClear,
    errors: errors(),
};
"""]


def check_multi_viewer_highlight(res):
    print("   multiViewerHighlight:", json.dumps(res, sort_keys=True))
    assert res["visAfterWarmup"] >= 8, f"expected initial per-viewer highlight uploads: {res}"
    assert res["visDeltaRotate"] == 0, f"steady-state multi-viewer rotation caused visStateUploads churn: {res}"
    assert res["visDeltaClear"] == 0, f"clearing highlights caused extra visStateUploads: {res}"
    assert res["slotsAtPeak"] == 8, f"expected 8 live per-renderer visibility slots: {res}"
    assert res["slotsAfterDestroy"] == 0, f"disposing viewers leaked visibility slots: {res}"
    assert res["cacheEntries"] >= 5, f"meshCache evicted shared cartoon structures unexpectedly: {res}"
    assert res["tubeEntries"] >= 1, f"tubeCache evicted shared tube structures unexpectedly: {res}"
    assert res["glErrRotate"] in (0, None) and res["glErrClear"] in (0, None), res
    assert not res["errors"], f"page errors: {res['errors']}"


# Public prewarmGL() & geometric bucketDim() without DOM churn or appResizes
PREWARM_AND_BUCKET = [r"""
const GPU = window.py2dmolCartoonGPU;
const bodyKidsBefore = document.body.children.length;
const hasGlBefore = GPU ? GPU.hasGL() : false;
const bucketBefore = GPU && GPU.__internals && GPU.__internals.bucketDim
    ? [GPU.__internals.bucketDim(256), GPU.__internals.bucketDim(512), GPU.__internals.bucketDim(600), GPU.__internals.bucketDim(1200)]
    : null;

const prewarmOk1 = GPU && GPU.prewarmGL ? GPU.prewarmGL({ minW: 1200, minH: 700, prewarm: 'cartoon', wantAO: false, wantInk: true }) : false;
const hasGlAfter1 = GPU ? GPU.hasGL() : false;
const statsAfter1 = GPU ? GPU.occStats() : null;
const bodyKidsAfter1 = document.body.children.length;
const prewarmOk2 = GPU && GPU.prewarmGL ? GPU.prewarmGL({ minW: 800, minH: 600, prewarm: 'cartoon', wantAO: false, wantInk: true }) : false;
const statsAfter2 = GPU ? GPU.occStats() : null;

const groupHost = document.createElement('div');
groupHost.style.cssText = 'position:fixed;left:20px;top:20px;width:900px;height:600px;pointer-events:none;';
document.body.appendChild(groupHost);
const cardHost = document.createElement('div');
cardHost.style.cssText = 'position:fixed;left:24px;top:24px;width:256px;height:240px;';
document.body.appendChild(cardHost);

const v = py2Dmol.show(cardHost, __makeCIF(32, 'pw'), Object.assign({}, UW, {
    width: 256,
    height: 240,
    rendering: { gpuDirectGroup: groupHost },
}));
GPU.joinDirectGroup(groupHost, v);
v.render('after-prewarm');
await raf(); await raf();

const statsAfterRender = GPU ? GPU.occStats() : null;
const isSwAfterRender = GPU ? GPU.isConstrained() : null;
const bucketAfterRender = GPU && GPU.__internals && GPU.__internals.bucketDim
    ? [GPU.__internals.bucketDim(256), GPU.__internals.bucketDim(600), GPU.__internals.bucketDim(1200)]
    : null;
const glErr = v.gl ? v.gl.getError() : 0;

cardHost.style.width = '480px';
cardHost.style.height = '420px';
v.render('after-resize');
await raf(); await raf();
const statsAfterResize = GPU ? GPU.occStats() : null;

destroyLikeUniWeave(v, cardHost);
groupHost.remove();
await raf();

return {
    hasGlBefore,
    bucketBefore,
    prewarmOk1,
    hasGlAfter1,
    bodyKidsSame: bodyKidsBefore === bodyKidsAfter1,
    statsAfter1,
    prewarmOk2,
    statsAfter2,
    statsAfterRender,
    statsAfterResize,
    isSwAfterRender,
    bucketAfterRender,
    glErr,
    errors: errors(),
};
"""]


def check_prewarm_and_bucket(res):
    print("   prewarmAndBucket:", json.dumps(res, sort_keys=True))
    assert res["hasGlBefore"] is False, res
    assert res["bucketBefore"] == [256, 512, 768, 1280], res
    assert res["prewarmOk1"] is True and res["hasGlAfter1"] is True, res
    assert res["bodyKidsSame"] is True, f"prewarmGL attached DOM nodes unexpectedly: {res}"
    assert res["statsAfter1"]["appResizes"] == 0, res
    assert res["statsAfter1"]["appW"] == 1280 and res["statsAfter1"]["appH"] == 768, res
    assert res["prewarmOk2"] is True and res["statsAfter2"]["appResizes"] == 0, res
    expected_after_render = 1 if res["isSwAfterRender"] else 0
    assert res["statsAfterRender"]["appResizes"] == expected_after_render, res
    assert res["statsAfterResize"]["appResizes"] == expected_after_render, res
    assert res["statsAfterResize"]["plainBlits"] == 0, res
    assert res["statsAfterResize"]["groupPresents"] > res["statsAfterRender"]["groupPresents"], res
    if res["isSwAfterRender"]:
        assert res["bucketAfterRender"] == [256, 640, 1280], res
    else:
        assert res["bucketAfterRender"] == [256, 768, 1280], res
    assert res["glErr"] in (0, None), res
    assert not res["errors"], f"page errors: {res['errors']}"


# DirectGroup steady-state style/clear optimization and frame-level telemetry
DIRECT_GROUP_HOT_PATH = [r"""
const GPU = window.py2dmolCartoonGPU;
const groupHost = document.createElement('div');
groupHost.style.cssText = 'position:fixed;left:20px;top:20px;width:700px;height:400px;pointer-events:none;';
document.body.appendChild(groupHost);

const host1 = document.createElement('div');
host1.style.cssText = 'position:fixed;left:24px;top:24px;width:280px;height:280px;';
document.body.appendChild(host1);
const host2 = document.createElement('div');
host2.style.cssText = 'position:fixed;left:340px;top:24px;width:280px;height:280px;';
document.body.appendChild(host2);

const cif = __makeCIF(36, 'dg');
const v1 = py2Dmol.show(host1, cif, Object.assign({}, UW, {
    width: 280, height: 280, rendering: { gpuDirectGroup: groupHost },
}));
const v2 = py2Dmol.show(host2, cif, Object.assign({}, UW, {
    width: 280, height: 280, rendering: { gpuDirectGroup: groupHost },
}));
GPU.joinDirectGroup(groupHost, v1);
GPU.joinDirectGroup(groupHost, v2);
v1.render('warmup-1');
v2.render('warmup-2');
await raf(); await raf();

const appCanvas = groupHost.querySelector('canvas');
let gcsCalls = 0;
let clearRectCalls = 0;
let cssTextSets = 0;
const origGcs = window.getComputedStyle;
const origClear1 = v1.ctx.clearRect.bind(v1.ctx);
const origClear2 = v2.ctx.clearRect.bind(v2.ctx);
window.getComputedStyle = function () { gcsCalls++; return origGcs.apply(window, arguments); };
v1.ctx.clearRect = function () { clearRectCalls++; return origClear1.apply(v1.ctx, arguments); };
v2.ctx.clearRect = function () { clearRectCalls++; return origClear2.apply(v2.ctx, arguments); };
const cssProto = CSSStyleDeclaration.prototype;
const cssDesc = Object.getOwnPropertyDescriptor(cssProto, 'cssText');
if (appCanvas && cssDesc && cssDesc.set && cssDesc.get) {
    Object.defineProperty(appCanvas.style, 'cssText', {
        configurable: true,
        get() { return cssDesc.get.call(this); },
        set(val) { cssTextSets++; return cssDesc.set.call(this, val); },
    });
}

const before = GPU.occStats();
for (let i = 0; i < 5; i++) {
    await raf();
    v1.render('spin-1');
    v2.render('spin-2');
}
await raf();
const afterSteady = GPU.occStats();
const steadyGcs = gcsCalls;
const steadyClear = clearRectCalls;
const steadyCss = cssTextSets;

// Dirtying 2D overlay on v1 must trigger exactly one clearRect on its next present.
v1._overlay2dDirty = true;
await raf();
v1.render('dirty-clear');
await raf();
const dirtyClearCount = clearRectCalls - steadyClear;
const dirtyReset = v1._overlay2dDirty;

// Real hover readout dirties 2D overlay; clearing hover must clearRect once on the next GPU frame.
v1.setHover(null, { text: 'A GLY 1' });
v1.render('hover-on');
await raf();
const hoverOnDirty = v1._overlay2dDirty;
v1.setHover(null, null);
v1.render('hover-off');
await raf();
const hoverClearCount = clearRectCalls - steadyClear - dirtyClearCount;
const hoverOffDirty = v1._overlay2dDirty;

window.getComputedStyle = origGcs;
if (appCanvas && cssDesc) delete appCanvas.style.cssText;

GPU.leaveDirectGroup(v2);
const statsAfterLeave = GPU.occStats();
destroyLikeUniWeave(v1, host1);
destroyLikeUniWeave(v2, host2);
groupHost.remove();
await raf();
const statsAfterDestroy = GPU.occStats();

return {
    before,
    afterSteady,
    steadyGcs,
    steadyClear,
    steadyCss,
    dirtyClearCount,
    dirtyReset,
    hoverOnDirty,
    hoverClearCount,
    hoverOffDirty,
    statsAfterLeave,
    statsAfterDestroy,
    errors: errors(),
};
"""]


def check_direct_group_hot_path(res):
    print("   directGroupHotPath:", json.dumps(res, sort_keys=True))
    b = res["before"]
    a = res["afterSteady"]
    assert res["steadyGcs"] == 0, f"expected 0 getComputedStyle calls on steady DirectGroup frames: {res}"
    assert res["steadyClear"] == 0, f"expected 0 clearRect calls on steady DirectGroup frames: {res}"
    assert res["steadyCss"] == 0, f"expected 0 appCanvas.style.cssText writes on steady DirectGroup frames: {res}"
    assert (a["groupPresents"] - b["groupPresents"]) == 10, res
    assert (a["groupFrames"] - b["groupFrames"]) == 5, res
    assert a["groupPanes"] == 2, res
    assert res["dirtyClearCount"] == 1 and res["dirtyReset"] is False, res
    assert res["hoverOnDirty"] is True and res["hoverClearCount"] >= 1 and res["hoverOffDirty"] is False, res
    assert res["statsAfterLeave"]["groupPanes"] == 1, res
    assert res["statsAfterDestroy"]["groupPanes"] == 0, res
    assert not res["errors"], f"page errors: {res['errors']}"


UPDATE_FRAME_IN_PLACE = [r"""
const host = document.createElement('div');
host.style.cssText = 'position:fixed;left:24px;top:24px;width:280px;height:280px;';
document.body.appendChild(host);

const cif = __makeCIF(36, 'ip');
const v = py2Dmol.show(host, cif, Object.assign({}, UW, { width: 280, height: 280, style: 'richardson' }));
v.render('initial');
await raf(); await raf();

const rot = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];
v.viewerState.zoom = 1.65;
v.viewerState.rotation = rot.map((r) => r.slice());
v.viewerState.center = { x: 1, y: 2, z: 3 };
v.viewerState.extent = 45;
v.viewerState.extentAspect = { x: 0.9, y: 0.8 };

const makeCoords = (n, offsetY) => {
    const out = [];
    for (let i = 0; i < n; i++) {
        out.push([i * 3.8, Math.sin(i * 0.4) * 1.4 + offsetY, Math.cos(i * 0.4) * 1.4]);
    }
    return out;
};

// 1. In-place morph slot swap (different residue count, zero object switching, camera preserved)
v.updateFrameInPlace({
    coords: makeCoords(42, 0),
    chains: Array(42).fill('A'),
    residue_numbers: Array.from({ length: 42 }, (_, i) => i + 1),
    position_names: Array(42).fill('ALA'),
    position_types: Array(42).fill('P'),
    plddts: Array(42).fill(92),
}, { preserveCamera: true, skipRender: false, sidechains: null, sse: null });
await raf();

window.__faceBuilds = 0;
window.__stationFastPath = 0;
// 2. Fast keepTopology steps route via WebGL2 station updates without mesh rebuilds
for (let s = 1; s <= 6; s++) {
    v.updateFrameInPlace(
        { coords: makeCoords(42, s * 0.08), plddts: Array(42).fill(92) },
        { keepTopology: true, preserveCamera: true, skipRender: false }
    );
    await raf();
}
const midFast = window.__stationFastPath || 0;
const midBuilds = window.__faceBuilds || 0;

// 3. Settled in-place swap back to target length preserves manual zoom/rotation/extent
v.updateFrameInPlace({
    coords: makeCoords(36, 0.5),
    chains: Array(36).fill('A'),
    residue_numbers: Array.from({ length: 36 }, (_, i) => i + 1),
    position_names: Array(36).fill('GLY'),
    position_types: Array(36).fill('P'),
    plddts: Array(36).fill(94),
}, { preserveCamera: true, skipRender: false, sidechains: null, sse: null });
await raf();

const vs = v.viewerState;
const G = window.py2dmolCartoonGPU;
const gl = G && G._layersBridge && G._layersBridge.getGL ? G._layersBridge.getGL() : null;
const glError = gl ? gl.getError() : null;
const out = {
    objectNames: Array.from(v.getObjectNames()),
    shownObjects: v.shownObjects,
    zoom: vs.zoom,
    rotation: vs.rotation,
    center: vs.center,
    extent: vs.extent,
    extentAspect: vs.extentAspect,
    coordsLen: v.coords ? v.coords.length : 0,
    midFast,
    midBuilds,
    gpuDrewLastFrame: !!v.gpuDrewLastFrame,
    glError,
    errors: errors(),
};
destroyLikeUniWeave(v, host);
host.remove();
await raf();
return out;
"""]


def check_update_frame_in_place(res):
    print("   updateFrameInPlace:", json.dumps(res, sort_keys=True))
    assert res["objectNames"] == ["structure"], res
    assert res["shownObjects"] is None, res
    assert abs(res["zoom"] - 1.65) < 1e-6, res
    assert res["rotation"] == [[0, -1, 0], [1, 0, 0], [0, 0, 1]], res
    assert res["center"] == {"x": 1, "y": 2, "z": 3}, res
    assert res["extent"] == 45, res
    assert res["extentAspect"] == {"x": 0.9, "y": 0.8}, res
    assert res["coordsLen"] == 36, res
    assert res["midFast"] >= 5, f"expected WebGL2 station fast path during keepTopology steps: {res}"
    assert res["midBuilds"] == 0, f"expected zero mesh rebuilds during keepTopology steps: {res}"
    assert res["gpuDrewLastFrame"] is True, res
    assert res["glError"] in (0, None), res
    assert not res["errors"], f"page errors: {res['errors']}"


