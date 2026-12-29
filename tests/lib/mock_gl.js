// Shared fake-DOM + recording WebGL2 harness for Node GPU tests.
// Supports both loadMockGL(opts) and loadMockGL(treePath, opts).
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DEFAULT_TREE = path.dirname(path.dirname(__dirname));

module.exports = function loadMockGL(treeOrOpts, maybeOpts) {
    const tree = typeof treeOrOpts === 'string' ? treeOrOpts : DEFAULT_TREE;
    const opts = typeof treeOrOpts === 'string' ? (maybeOpts || {}) : (treeOrOpts || {});
    const log = [];
    const state = {
        contexts: [],
        canvases: [],
        nextId: 1,
        now: 0,
        resizeObservers: [],
        mutationObservers: [],
    };
    const constCache = new Map();
    let constNext = 0x9000;

    function mkGL(canvas) {
        const st = {
            unit: 0,
            tex: {},
            buf: {},
            prog: null,
            fbo: null,
            lost: false,
            live: new Set(),
            deleted: [],
        };
        const KNOWN = {
            FRAMEBUFFER_COMPLETE: 0x8CD5,
            SIGNALED: 0x9119,
            NONE: 0,
            TEXTURE0: 0x84C0,
            LINK_STATUS: 0x8B82,
            COMPILE_STATUS: 0x8B81,
            VALIDATE_STATUS: 0x8B83,
            FRAMEBUFFER: 0x8D40,
            READ_FRAMEBUFFER: 0x8CA8,
            DRAW_FRAMEBUFFER: 0x8CA9,
            COLOR_ATTACHMENT0: 0x8CE0,
            DEPTH_ATTACHMENT: 0x8D00,
        };
        const snap = (v) => {
            if (v && v.buffer instanceof ArrayBuffer && v.length !== undefined) {
                const u8 = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
                let hh = 2166136261;
                for (let i = 0; i < u8.length; i++) {
                    hh ^= u8[i];
                    hh = Math.imul(hh, 16777619);
                }
                return {
                    ta: v.constructor.name,
                    len: v.length,
                    hash: hh >>> 0,
                    head: Array.from(v.subarray(0, Math.min(64, v.length))),
                };
            }
            return v;
        };
        const t = {};
        const mk = (kind) => () => {
            const o = { kind, id: state.nextId++, ctx: gl };
            if (kind === 'Program') {
                o.shaders = [];
                o.uniforms = Object.create(null);
            } else if (kind === 'Shader') {
                o.src = '';
            }
            st.live.add(o);
            log.push(['create' + kind, o.id]);
            return o;
        };
        const del = (kind) => (o) => {
            if (o) {
                st.live.delete(o);
                st.deleted.push(o);
                o.deleted = true;
            }
            log.push(['delete' + kind, o && o.id]);
        };
        for (const kind of [
            'Texture', 'Buffer', 'Framebuffer', 'Renderbuffer',
            'VertexArray', 'Program', 'Shader', 'Query', 'Sampler',
        ]) {
            t['create' + kind] = mk(kind);
            t['delete' + kind] = del(kind);
            t['is' + kind] = (o) => !!(o && st.live.has(o));
        }
        t.getParameter = (p) => {
            const hit = [...constCache.entries()].find(([, v]) => v === p);
            const knownHit = Object.entries(KNOWN).find(([, v]) => v === p);
            const n = hit ? hit[0] : (knownHit ? knownHit[0] : '');
            if (n === 'MAX_VIEWPORT_DIMS') return [opts.maxDim || 16384, opts.maxDim || 16384];
            if (/^MAX_SAMPLES/.test(n)) return 4;
            if (/^MAX_/.test(n)) return opts.maxDim || 16384;
            if (n === 'RENDERER') return opts.rendererName || 'FakeGL';
            if (n === 'TEXTURE_BINDING_2D') return st.tex[st.unit] || null;
            return 0;
        };
        t.getExtension = (n) => (opts.ext && opts.ext[n]) || null;
        t.getContextAttributes = () => ({ antialias: true });
        t.shaderSource = (sh, src) => {
            if (sh) sh.src = String(src || '');
            log.push(['shaderSource', sh && sh.id, sh ? sh.src.length : 0]);
        };
        t.attachShader = (prog, sh) => {
            if (prog && prog.shaders && sh) prog.shaders.push(sh);
            log.push(['attachShader', prog && prog.id, sh && sh.id]);
        };
        t.getProgramParameter = (prog, pname) => {
            log.push(['getProgramParameter', prog && prog.id, pname]);
            if (pname === KNOWN.LINK_STATUS && opts.linkFail) {
                if (typeof opts.linkFail === 'function') return !opts.linkFail(prog, (prog && prog.shaders) || []);
                return false;
            }
            return true;
        };
        t.getShaderParameter = (shader, pname) => {
            if (pname === KNOWN.COMPILE_STATUS && opts.compileFail) {
                if (typeof opts.compileFail === 'function') return !opts.compileFail(shader);
                return false;
            }
            return true;
        };
        t.getShaderInfoLog = () => (opts.compileFail ? 'mock compile error' : '');
        t.getProgramInfoLog = () => (opts.linkFail ? 'mock link error' : '');
        t.getUniformLocation = (p, name) => {
            log.push(['getUniformLocation', p && p.id, name]);
            return { p, name };
        };
        t.uniform1f = (loc, v) => {
            if (loc && loc.p && loc.p.uniforms) loc.p.uniforms[loc.name] = v;
            log.push(['uniform1f', loc, v]);
        };
        let attr = 0;
        t.getAttribLocation = (p, name) => {
            log.push(['getAttribLocation', p && p.id, name]);
            return (attr++) % 16;
        };
        t.checkFramebufferStatus = () => KNOWN.FRAMEBUFFER_COMPLETE;
        t.getError = () => {
            log.push(['getError']);
            return 0;
        };
        t.isContextLost = () => st.lost;
        t.fenceSync = () => ({ sync: 1 });
        t.getSyncParameter = () => KNOWN.SIGNALED;
        t.deleteSync = () => {};
        t.activeTexture = (u) => {
            st.unit = u - 0x84C0;
            log.push(['activeTexture', st.unit]);
        };
        t.bindTexture = (tg, o) => {
            st.tex[st.unit] = o;
            log.push(['bindTexture', st.unit, o && o.id]);
        };
        t.useProgram = (p) => {
            st.prog = p;
            log.push(['useProgram', p && p.id]);
        };
        t.bindFramebuffer = (tg, f) => {
            st.fbo = f;
            log.push(['bindFramebuffer', f && f.id]);
        };
        t.bindBuffer = (tg, b) => {
            st.buf[tg] = b;
            log.push(['bindBuffer', tg, b && b.id]);
        };
        t.texImage2D = (...a) => {
            const o = st.tex[st.unit];
            log.push(['texImage2D', o && o.id, st.unit, ...a.map(snap)]);
            if (o) {
                o.uploads = (o.uploads || 0) + 1;
                o.last = snap(a[a.length - 1]);
                o.w = a[3];
                o.h = a[4];
            }
        };
        t.texSubImage2D = (...a) => {
            const o = st.tex[st.unit];
            log.push(['texSubImage2D', o && o.id, st.unit, ...a.map(snap)]);
            if (o) {
                o.uploads = (o.uploads || 0) + 1;
                o.last = snap(a[a.length - 1]);
            }
        };
        const draw = (name) => (...a) => {
            const entry = [name, {
                prog: st.prog && st.prog.id,
                tex0: st.tex[0] && st.tex[0].id,
                tex1: st.tex[1] && st.tex[1].id,
                tex0del: !!(st.tex[0] && st.tex[0].deleted),
                tex1del: !!(st.tex[1] && st.tex[1].deleted),
                fbo: st.fbo && st.fbo.id,
            }, ...a];
            log.push(entry);
            if (typeof opts.onDraw === 'function') opts.onDraw(entry, st);
        };
        for (const d of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
            t[d] = draw(d);
        }
        t.readPixels = (...a) => {
            log.push(['readPixels', ...a.slice(0, 4)]);
        };

        const h = {
            get(target, k) {
                if (k === '__st') return st;
                if (k === 'canvas') return canvas;
                if (k === 'drawingBufferWidth') return canvas.width;
                if (k === 'drawingBufferHeight') return canvas.height;
                if (typeof k !== 'string') return undefined;
                if (/^[A-Z][A-Z0-9_]*$/.test(k)) {
                    if (k in KNOWN) return KNOWN[k];
                    const m = /^TEXTURE(\d+)$/.exec(k);
                    if (m) return 0x84C0 + (+m[1]);
                    if (!constCache.has(k)) constCache.set(k, constNext++);
                    return constCache.get(k);
                }
                if (target[k]) return target[k];
                return (target[k] = (...a) => {
                    log.push([k, ...a.map(snap)]);
                    return undefined;
                });
            },
        };
        const gl = new Proxy(t, h);
        state.contexts.push(gl);
        return gl;
    }

    function mk2d(canvas) {
        const ops = [];
        return new Proxy({ ops, canvas }, {
            get(t, k) {
                if (k in t) return t[k];
                if (k === 'getSerializedSvg') return undefined;
                if (k === 'measureText') return () => ({ width: 10 });
                if (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern') {
                    return () => ({ addColorStop() {} });
                }
                if (k === 'getImageData' || k === 'createImageData') {
                    return (x, y, w, h) => {
                        if (k === 'createImageData') { h = y; w = x; }
                        return { data: new Uint8ClampedArray(4 * Math.max(1, w) * Math.max(1, h)), width: w, height: h };
                    };
                }
                if (k === 'drawImage') {
                    return (...a) => { ops.push(['drawImage', ...a]); };
                }
                if (typeof k === 'symbol') return undefined;
                return (...a) => { ops.push([k, ...a]); };
            },
            set(t, k, v) {
                t[k] = v;
                return true;
            },
        });
    }

    function mkEl(tag) {
        const el = {
            tagName: String(tag || 'div').toUpperCase(),
            style: { cssText: '' },
            children: [],
            parentNode: null,
            attrs: {},
            listeners: {},
            isConnected: false,
            width: 0,
            height: 0,
            clientWidth: 0,
            clientHeight: 0,
            clientLeft: 0,
            clientTop: 0,
            offsetLeft: 0,
            offsetTop: 0,
            setAttribute(k, v) { this.attrs[k] = v; },
            removeAttribute(k) { delete this.attrs[k]; },
            getAttribute(k) { return this.attrs[k]; },
            addEventListener(n, fn) { (this.listeners[n] = this.listeners[n] || []).push(fn); },
            removeEventListener(n, fn) {
                const L = this.listeners[n] || [];
                const i = L.indexOf(fn);
                if (i >= 0) L.splice(i, 1);
            },
            dispatch(n, ev) {
                for (const fn of (this.listeners[n] || []).slice()) fn(ev || { preventDefault() {} });
            },
            appendChild(c) {
                if (c.parentNode) c.parentNode.removeChild(c);
                this.children.push(c);
                c.parentNode = this;
                c.isConnected = this.isConnected;
                return c;
            },
            insertBefore(c, ref) {
                if (c.parentNode) c.parentNode.removeChild(c);
                const i = ref ? this.children.indexOf(ref) : -1;
                if (i < 0) this.children.push(c);
                else this.children.splice(i, 0, c);
                c.parentNode = this;
                c.isConnected = this.isConnected;
                return c;
            },
            removeChild(c) {
                const i = this.children.indexOf(c);
                if (i >= 0) this.children.splice(i, 1);
                c.parentNode = null;
                c.isConnected = false;
                return c;
            },
            get firstChild() { return this.children[0] || null; },
            get nextSibling() {
                const p = this.parentNode;
                if (!p) return null;
                return p.children[p.children.indexOf(this) + 1] || null;
            },
            getBoundingClientRect() {
                return this.rect || { left: 0, top: 0, width: this.clientWidth || this.width, height: this.clientHeight || this.height };
            },
        };
        if (el.tagName === 'CANVAS') {
            el.getContext = function (type, attrs) {
                if (type === 'webgl2') {
                    if (opts.noGL) return null;
                    if (!this._gl) {
                        this._gl = mkGL(this);
                        this._glAttrs = attrs;
                        log.push(['getContext', 'webgl2']);
                    }
                    return this._gl;
                }
                return this._2d || (this._2d = mk2d(this));
            };
            el.toDataURL = () => 'data:image/png;base64,AAAA';
            el.toBlob = (cb) => cb({ size: 10, type: 'image/png' });
            state.canvases.push(el);
        }
        return el;
    }

    function ResizeObserver(cb) {
        this.cb = cb;
        this.observed = [];
        this.disconnected = false;
        state.resizeObservers.push(this);
    }
    ResizeObserver.prototype.observe = function (el) { this.observed.push(el); };
    ResizeObserver.prototype.unobserve = function (el) {
        const i = this.observed.indexOf(el);
        if (i >= 0) this.observed.splice(i, 1);
    };
    ResizeObserver.prototype.disconnect = function () {
        this.observed.length = 0;
        this.disconnected = true;
    };

    function MutationObserver(cb) {
        this.cb = cb;
        this.observed = [];
        this.disconnected = false;
        state.mutationObservers.push(this);
    }
    MutationObserver.prototype.observe = function (el, cfg) { this.observed.push({ el, cfg }); };
    MutationObserver.prototype.disconnect = function () {
        this.observed.length = 0;
        this.disconnected = true;
    };

    const body = mkEl('body');
    body.isConnected = true;
    const docEl = mkEl('html');
    docEl.isConnected = true;
    docEl.clientWidth = 1280;
    docEl.clientHeight = 800;
    const rafQ = [];
    const win = {
        dispatchEvent() {},
        addEventListener() {},
        removeEventListener() {},
        py2dmol_customColors: {},
        devicePixelRatio: opts.dpr || 1,
        innerWidth: 1280,
        innerHeight: 800,
        WebGL2RenderingContext: function () {},
        ResizeObserver,
        MutationObserver,
        console,
    };
    const doc = {
        createElement: mkEl,
        body,
        documentElement: docEl,
        addEventListener() {},
        removeEventListener() {},
    };
    const sandbox = {
        window: win,
        document: doc,
        console,
        performance: { now: () => state.now || 0 },
        requestAnimationFrame: (fn) => { rafQ.push(fn); return rafQ.length; },
        cancelAnimationFrame() {},
        getComputedStyle: (el) => ({ position: (el.style && el.style.position) || 'static', borderRadius: '0' }),
        ResizeObserver,
        MutationObserver,
        setTimeout,
        clearTimeout,
        Event: function (n) { this.name = n; },
        Float32Array, Float64Array, Uint8Array, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array,
        Uint8ClampedArray, ArrayBuffer, DataView, Map, Set, WeakMap, WeakSet, Math, Number, String, Array, Object,
        JSON, Proxy, Symbol, Error, TypeError, Date, Promise, isNaN, isFinite, parseFloat, parseInt, Infinity, NaN,
    };
    win.window = win;
    win.document = doc;
    win.performance = sandbox.performance;
    win.requestAnimationFrame = sandbox.requestAnimationFrame;
    win.getComputedStyle = sandbox.getComputedStyle;
    sandbox.globalThis = sandbox;
    sandbox.self = win;
    vm.createContext(sandbox);

    const L = require(path.join(tree, 'tests/lift.js'));
    const run = (rel) => vm.runInContext(fs.readFileSync(path.join(tree, rel), 'utf8'), sandbox, { filename: rel });
    sandbox.halfSpanOf = vm.runInContext('(' + L.topFunction('halfSpanOf') + ')', sandbox);
    run('src/core/debug.js');
    run('src/cartoon/geom_ss.js');
    run('src/cartoon/geom_nucleic.js');
    run('src/cartoon/geom_helpers.js');
    run('src/cartoon/geom_sticks.js');
    run('src/cartoon/geom_run.js');
    run('src/cartoon/geom_palette.js');
    run('src/cartoon/geom.js');
    run('src/cartoon/paint2d.js');
    run('src/cartoon/paintgl_shaders.js');
    run('src/cartoon/paintgl_pack.js');
    run('src/cartoon/paintgl_mesh_rib.js');
    run('src/cartoon/paintgl_mesh.js');
    run('src/cartoon/paintgl_direct.js');
    run('src/cartoon/paintgl_debug.js');
    run('src/cartoon/paintgl_stations.js');
    run('src/cartoon/paintgl_tube.js');
    run('src/cartoon/paintgl_progs.js');
    run('src/cartoon/paintgl_scene.js');
    run('src/cartoon/paintgl_draw.js');
    run('src/cartoon/paintgl_cache.js');
    run('src/cartoon/paintgl.js');
    if (opts.layers) {
        for (const f of [
            'paintgl_layers_shaders.js',
            'paintgl_layers_aux.js',
            'paintgl_shapes.js',
            'paintgl_layers_surface.js',
            'paintgl_layers_points.js',
            'paintgl_layers.js',
        ]) {
            run('src/cartoon/' + f);
        }
    }
    const viewportScale = vm.runInContext('(function ' + L.method('_viewportScale') + ')', sandbox);
    const viewHalfSpan = vm.runInContext('(function ' + L.method('_viewHalfSpan') + ')', sandbox);

    function helix(n, phase) {
        const out = [];
        for (let i = 0; i < n; i++) {
            const th = i * 100 * Math.PI / 180 + (phase || 0);
            out.push({ x: 2.3 * Math.cos(th), y: 2.3 * Math.sin(th), z: 1.5 * i });
        }
        return out;
    }

    function bbSegs(lo, hi) {
        const s = [];
        for (let i = lo; i < hi; i++) s.push({ type: 'P', idx1: i, idx2: i + 1 });
        return s;
    }

    const I3 = () => [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

    function mkRenderer(coords, segs, o) {
        const n = coords.length;
        const canvas = mkEl('canvas');
        canvas.width = 400;
        canvas.height = 300;
        canvas.clientWidth = 400;
        canvas.clientHeight = 300;
        const holder = mkEl('div');
        body.appendChild(holder);
        holder.appendChild(canvas);
        const r = {
            coords,
            rotatedCoords: coords.map((c) => ({ x: c.x, y: c.y, z: c.z })),
            segmentIndices: segs,
            positionTypes: new Array(n).fill('P'),
            positionNames: new Array(n).fill('ALA'),
            _viewportScale: viewportScale,
            _viewHalfSpan: viewHalfSpan,
            viewerState: { extent: 30, zoom: 1, ortho: 1, focalLength: 100, rotation: I3(), center: null },
            objectsData: { obj: { maxExtent: 30, frames: [{}] } },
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
            backgroundColor: '#ffffff',
            isTransparent: false,
            canvas,
            _gpuDirectMode: 'blit',
            useGPU: true,
        };
        r.ctx = canvas.getContext('2d');
        Object.assign(r, o || {});
        return r;
    }

    return {
        G: win.py2dmolCartoonGPU,
        C: win.py2dmolCartoon,
        Layers: win.py2dmolLayers,
        win,
        doc,
        body,
        sandbox,
        log,
        state,
        mkEl,
        mkRenderer,
        helix,
        bbSegs,
        rafQ,
        I3,
    };
};
