// ============================================================================
// src/cartoon/paintgl_layers_points.js
// -------------------------------------
// AI Context: WEBGL2 INSTANCED 3D POINT CLOUD RENDERER (SPHERE/DISC/SURFEL/GLOW)
// - Publishes window.py2dmolLayerPoints consumed by cartoon/paintgl_layers.js.
// - Uploads packed Float32/RGBA8 data textures per cloud with lazy category
//   palette textures and reusable scratch buffers, classifies into opaque,
//   translucent-sorted, glow, and front passes, and runs radix back-to-front sort.
// ============================================================================
(function () {
'use strict';

if (typeof window === 'undefined') return;

let progPointsNoDepth = null;
let progPointsDepth = null;
let progsFailed = false;
let depthProgFailed = false;
let noDepthProgFailed = false;
let locsNoDepth = null;
let locsDepth = null;
let consDepthChecked = false;
let hasConsDepth = false;
let quadCornerVbo = null;
let quadIbo = null;
let pointVao = null;
let sharedOrderVbo = null;
let sharedOrderCap = 0;
let lastOrderUploadOwner = null;
let lastOrderUploadKey = 0;
let lastOrderUploadLen = 0;
let _sortVersionSeq = 0;

let _frameB = null;
let _frameAux = null;
let _frameParams = null;
let _frameShared = null;
let _frameStamp = 0;
let _noDepthFrameStamp = -1;
let _depthFrameStamp = -1;
let _noDepthUseOrder = -1;
let _noDepthOpaquePass = -1;
let _depthUseOrder = -1;
let _depthOpaquePass = -1;
let _activeProg = null;

const cloudGlMap = new Map();
let sortCache = new WeakMap();
const _sortF32 = new Float32Array(1);
const _sortU32 = new Uint32Array(_sortF32.buffer);
const _sortHist = new Uint32Array(256);
let _sortCap = 0;
let _sortKeys = null;
let _sortCloudIdx = null;
let _sortPointIdx = null;
let _sortPermA = null;
let _sortPermB = null;
let _sortVals = null;

let _uploadF32 = null;
let _uploadU8 = null;

function _shaders() {
    return window.py2dmolLayerShaders;
}

function _ensureF32(len) {
    if (!_uploadF32 || _uploadF32.length < len) _uploadF32 = new Float32Array(len);
    return _uploadF32.subarray(0, len);
}

function _ensureU8(len) {
    if (!_uploadU8 || _uploadU8.length < len) _uploadU8 = new Uint8Array(len);
    return _uploadU8.subarray(0, len);
}

function _makeDataTex(gl) {
    gl.activeTexture(gl.TEXTURE9);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    return tex;
}

function _deleteCloudRec(gl, c) {
    if (!c || !gl) return;
    try {
        if (c.posRadTex) gl.deleteTexture(c.posRadTex);
        if (c.normValTex) gl.deleteTexture(c.normValTex);
        if (c.metaTex) gl.deleteTexture(c.metaTex);
        if (c.colTex) gl.deleteTexture(c.colTex);
        if (c.catTex) gl.deleteTexture(c.catTex);
    } catch (_) {}
}

const POINT_EXTRA_UNIFORMS = [
    'uShift', 'uPxScale', 'uSizeScale', 'uDefaultRad', 'uSpace', 'uColorMode',
    'uUseOrder', 'uFrontCapZ', 'uTexMask', 'uTexShift', 'uHasColTex', 'uFilterOn',
    'uFilterMin', 'uFilterMax', 'uShape', 'uCmapTex', 'uCmapRev',
    'uOpaquePass', 'uValMin', 'uValMax', 'uOpacity',
    'uScalarAlphaOn', 'uAlphaRange', 'uAlphaBounds', 'uAlphaPow',
    'uAlphaDiscard', 'uAlphaCutoff', 'uAlphaRev', 'uSolidCol',
    'uCatPalTex', 'uPosRadTex', 'uNormValTex', 'uMetaTex', 'uColTex',
];

function _bindPointSamplerLocs(gl, prog, locs, frontCapZ) {
    gl.useProgram(prog);
    if (locs.uCmapTex) gl.uniform1i(locs.uCmapTex, 5);
    if (locs.uCatPalTex) gl.uniform1i(locs.uCatPalTex, 6);
    if (locs.uPosRadTex) gl.uniform1i(locs.uPosRadTex, 9);
    if (locs.uNormValTex) gl.uniform1i(locs.uNormValTex, 10);
    if (locs.uMetaTex) gl.uniform1i(locs.uMetaTex, 11);
    if (locs.uColTex) gl.uniform1i(locs.uColTex, 12);
    if (locs.uFrontCapZ) gl.uniform1i(locs.uFrontCapZ, frontCapZ ? 1 : 0);
}

function _ensurePointBuffers(gl, aux) {
    if (pointVao && quadCornerVbo && quadIbo && sharedOrderVbo) return true;
    if (!quadCornerVbo) {
        quadCornerVbo = aux.makeStaticVbo(gl, gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]));
    }
    if (!sharedOrderVbo) {
        sharedOrderVbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, sharedOrderVbo);
        gl.bufferData(gl.ARRAY_BUFFER, 16, gl.DYNAMIC_DRAW);
        sharedOrderCap = 16;
    }
    if (!pointVao) {
        pointVao = gl.createVertexArray();
        gl.bindVertexArray(pointVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, quadCornerVbo);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, sharedOrderVbo);
        gl.disableVertexAttribArray(1);
        gl.vertexAttribDivisor(1, 1);
        gl.vertexAttrib1f(1, 0.0);
        if (!quadIbo) {
            quadIbo = aux.makeStaticVbo(gl, gl.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2, 0, 2, 3]));
        } else {
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIbo);
        }
        gl.bindVertexArray(null);
    }
    return !!(pointVao && quadCornerVbo && quadIbo && sharedOrderVbo);
}

function _ensurePointVariant(gl, needDepth) {
    if (progsFailed) return null;
    const S = _shaders();
    if (!S || !_frameB || !_frameAux) { progsFailed = true; return null; }
    if (!_ensurePointBuffers(gl, _frameAux)) { progsFailed = true; return null; }

    if (needDepth) {
        if (depthProgFailed) return null;
        if (!progPointsDepth) {
            if (!consDepthChecked) {
                hasConsDepth = !!gl.getExtension('EXT_conservative_depth');
                consDepthChecked = true;
            }
            let res = _frameB.linkProgs([[
                'layersPointsDepth',
                S.POINT_VS,
                S.buildPointFS(_frameB.CLIP_GLSL, { writeDepth: true, conservativeDepth: hasConsDepth }),
            ]], true);
            if ((!res || !res.prog) && hasConsDepth) {
                if (typeof console !== 'undefined' && console.warn) {
                    console.warn('point cloud conservative-depth shader failed, retrying without extension:', res && res.error);
                }
                hasConsDepth = false;
                res = _frameB.linkProgs([[
                    'layersPointsDepth',
                    S.POINT_VS,
                    S.buildPointFS(_frameB.CLIP_GLSL, { writeDepth: true, conservativeDepth: false }),
                ]], true);
            }
            if (!res || !res.prog) {
                if (typeof console !== 'undefined' && console.warn) {
                    console.warn('point cloud depth shader link failed:', res && res.error);
                }
                depthProgFailed = true;
                return null;
            }
            progPointsDepth = res.prog;
            locsDepth = _frameAux.getCommonFrameLocs(gl, progPointsDepth, POINT_EXTRA_UNIFORMS, ['aCorner', 'aPointIdx']);
            _bindPointSamplerLocs(gl, progPointsDepth, locsDepth, hasConsDepth);
            _depthFrameStamp = -1;
            _depthUseOrder = -1;
            _depthOpaquePass = -1;
            _activeProg = progPointsDepth;
        }
        return { prog: progPointsDepth, locs: locsDepth };
    }

    if (noDepthProgFailed) return null;
    if (!progPointsNoDepth) {
        const res = _frameB.linkProgs([[
            'layersPointsNoDepth',
            S.POINT_VS,
            S.buildPointFS(_frameB.CLIP_GLSL, { writeDepth: false }),
        ]], true);
        if (!res || !res.prog) {
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('point cloud no-depth shader link failed:', res && res.error);
            }
            noDepthProgFailed = true;
            return null;
        }
        progPointsNoDepth = res.prog;
        locsNoDepth = _frameAux.getCommonFrameLocs(gl, progPointsNoDepth, POINT_EXTRA_UNIFORMS, ['aCorner', 'aPointIdx']);
        _bindPointSamplerLocs(gl, progPointsNoDepth, locsNoDepth, false);
        _noDepthFrameStamp = -1;
        _noDepthUseOrder = -1;
        _noDepthOpaquePass = -1;
        _activeProg = progPointsNoDepth;
    }
    return { prog: progPointsNoDepth, locs: locsNoDepth };
}

function ensurePrograms(B, gl, aux) {
    if (progsFailed) return false;
    const S = _shaders();
    if (!S) { progsFailed = true; return false; }
    _frameB = B;
    _frameAux = aux;
    return true;
}

function _syncCloudGl(gl, renderer, cloud, aux, shared) {
    const k = aux.ownerKey(renderer, cloud.id);
    let rec = cloudGlMap.get(k);
    if (!rec) {
        rec = {
            key: k,
            owner: renderer,
            geomVersion: -1,
            normValSig: '',
            metaSig: '',
            palVersion: -1,
            texW: 256,
            texH: 1,
            texMask: 255,
            texShift: 8,
            posRadTex: _makeDataTex(gl),
            normValTex: _makeDataTex(gl),
            metaTex: _makeDataTex(gl),
            colTex: null,
            hasColTex: false,
            hasTranslucentColors: false,
            hasTranslucentCat: false,
            catTex: null,
        };
        cloudGlMap.set(k, rec);
    }

    const n = cloud.count;
    const tw = n > 262144 ? 1024 : 256;
    const th = Math.max(1, Math.ceil(n / tw));
    rec.texW = tw;
    rec.texH = th;
    rec.texMask = tw - 1;
    rec.texShift = tw === 1024 ? 10 : 8;

    const chVal = cloud.activeChannel && cloud.channels[cloud.activeChannel] ? cloud.channels[cloud.activeChannel].values : null;
    const chFlt = cloud.filterChannel && cloud.channels[cloud.filterChannel] ? cloud.channels[cloud.filterChannel].values : null;
    const cat = cloud.activeCategory && cloud.categories[cloud.activeCategory] ? cloud.categories[cloud.activeCategory] : null;
    const texels = tw * th;

    if (rec.geomVersion !== cloud.geomVersion) {
        const pr = _ensureF32(texels * 4);
        const pos = cloud.positions;
        const rads = cloud.radii;
        for (let i = 0; i < n; i++) {
            const p3 = i * 3, o = i * 4;
            pr[o] = pos[p3];
            pr[o + 1] = pos[p3 + 1];
            pr[o + 2] = pos[p3 + 2];
            pr[o + 3] = rads ? rads[i] : 1.0;
        }
        if (n < texels) pr.fill(0, n * 4, texels * 4);
        gl.activeTexture(gl.TEXTURE9);
        gl.bindTexture(gl.TEXTURE_2D, rec.posRadTex);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, tw, th, 0, gl.RGBA, gl.FLOAT, pr);

        if (cloud.colors) {
            if (!rec.colTex) rec.colTex = _makeDataTex(gl);
            const cb = _ensureU8(texels * 4);
            const src = cloud.colors;
            const copyLen = Math.min(n * 4, src.length);
            cb.set(src.subarray(0, copyLen), 0);
            if (copyLen < texels * 4) cb.fill(0, copyLen, texels * 4);
            let transCol = false;
            for (let i = 0; i < n; i++) {
                const a = cb[i * 4 + 3];
                if (a > 1 && a < 252) { transCol = true; break; }
            }
            rec.hasTranslucentColors = transCol;
            rec.hasColTex = true;
            aux.uploadRgbaTex(gl, gl.TEXTURE12, rec.colTex, tw, th, cb, false);
        } else {
            if (rec.colTex) {
                try { gl.deleteTexture(rec.colTex); } catch (_) {}
                rec.colTex = null;
            }
            rec.hasColTex = false;
            rec.hasTranslucentColors = false;
        }
        gl.activeTexture(gl.TEXTURE0);
        rec.geomVersion = cloud.geomVersion;
        rec.normValSig = '';
        rec.metaSig = '';
    }

    const normSig = `${cloud.geomVersion}:${cloud.activeChannel || ''}`;
    if (rec.normValSig !== normSig) {
        const nv = _ensureF32(texels * 4);
        const nms = cloud.normals;
        for (let i = 0; i < n; i++) {
            const o = i * 4;
            if (nms) {
                const p3 = i * 3;
                nv[o] = nms[p3];
                nv[o + 1] = nms[p3 + 1];
                nv[o + 2] = nms[p3 + 2];
            } else {
                nv[o] = 0.0;
                nv[o + 1] = 0.0;
                nv[o + 2] = 1.0;
            }
            nv[o + 3] = chVal ? chVal[i] : 0.0;
        }
        if (n < texels) nv.fill(0, n * 4, texels * 4);
        gl.activeTexture(gl.TEXTURE10);
        gl.bindTexture(gl.TEXTURE_2D, rec.normValTex);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, tw, th, 0, gl.RGBA, gl.FLOAT, nv);
        gl.activeTexture(gl.TEXTURE0);
        rec.normValSig = normSig;
    }

    const metaSig = `${cloud.geomVersion}:${cloud.filterChannel || ''}:${cloud.activeCategory || ''}`;
    if (rec.metaSig !== metaSig) {
        const mt = _ensureF32(texels * 4);
        const slots = cat ? cat.pointSlots : null;
        for (let i = 0; i < n; i++) {
            const o = i * 4;
            mt[o] = chFlt ? chFlt[i] : 0.0;
            mt[o + 1] = slots ? slots[i] : -1.0;
            mt[o + 2] = 0.0;
            mt[o + 3] = 0.0;
        }
        if (n < texels) mt.fill(0, n * 4, texels * 4);
        gl.activeTexture(gl.TEXTURE11);
        gl.bindTexture(gl.TEXTURE_2D, rec.metaTex);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, tw, th, 0, gl.RGBA, gl.FLOAT, mt);
        gl.activeTexture(gl.TEXTURE0);
        rec.metaSig = metaSig;
        rec.palVersion = -1;
    }

    if (cat && rec.palVersion !== cat.palVersion) {
        if (!rec.catTex) rec.catTex = gl.createTexture();
        const kCount = Math.max(1, cat.idBySlot.length);
        const pw = 256;
        const ph = Math.max(1, Math.ceil(kCount / pw));
        const buf = _ensureU8(pw * ph * 4);
        let transCat = false;
        for (let s = 0; s < kCount; s++) {
            const vis = cat.visible[s];
            const srcA = cat.paletteRGBA[s * 4 + 3];
            buf[s * 4] = cat.paletteRGBA[s * 4];
            buf[s * 4 + 1] = cat.paletteRGBA[s * 4 + 1];
            buf[s * 4 + 2] = cat.paletteRGBA[s * 4 + 2];
            buf[s * 4 + 3] = vis ? Math.max(2, srcA) : 0;
            if (vis && srcA > 1 && srcA < 252) transCat = true;
        }
        if (kCount < pw * ph) buf.fill(0, kCount * 4, pw * ph * 4);
        rec.hasTranslucentCat = transCat;
        aux.uploadRgbaTex(gl, gl.TEXTURE6, rec.catTex, pw, ph, buf, false);
        rec.palVersion = cat.palVersion;
    } else if (!cat) {
        if (rec.catTex) {
            try { gl.deleteTexture(rec.catTex); } catch (_) {}
            rec.catTex = null;
        }
        rec.hasTranslucentCat = false;
    }
    return { rec, catTex: cat ? rec.catTex : shared.unitDummyCatTex, n };
}

function _cloudHasTranslucentColor(cloud, rec, cm) {
    if (cloud.colorMode === 'colors' && rec.hasTranslucentColors) return true;
    if (cloud.colorMode === 'category' && rec.hasTranslucentCat) return true;
    if (cloud.colorMode === 'scalar' && (!!cloud.scalarOpacity || (cm && cm.hasAlpha))) return true;
    return false;
}

function _ensureSortScratch(need) {
    if (_sortCap >= need) return;
    let cap = _sortCap || 256;
    while (cap < need) cap *= 2;
    _sortKeys = new Uint32Array(cap);
    _sortCloudIdx = new Uint16Array(cap);
    _sortPointIdx = new Int32Array(cap);
    _sortPermA = new Int32Array(cap);
    _sortPermB = new Int32Array(cap);
    _sortVals = new Float32Array(cap);
    _sortCap = cap;
}

function _matchesSortPass(cached, r20, r21, r22, cx, cy, cz, clouds) {
    if (!cached || cached.r20 !== r20 || cached.r21 !== r21 || cached.r22 !== r22
        || cached.cx !== cx || cached.cy !== cy || cached.cz !== cz) {
        return false;
    }
    const cs = cached.cloudStates;
    if (!cs || cs.length !== clouds.length) return false;
    for (let ci = 0; ci < clouds.length; ci++) {
        const c = clouds[ci];
        const s = cs[ci];
        const cat = c.activeCategory && c.categories[c.activeCategory] ? c.categories[c.activeCategory] : null;
        const catVer = cat ? cat.palVersion : 0;
        const fMin = Array.isArray(c.filterRange) && c.filterRange.length >= 2 ? c.filterRange[0] : undefined;
        const fMax = Array.isArray(c.filterRange) && c.filterRange.length >= 2 ? c.filterRange[1] : undefined;
        const soCut = (c.colorMode === 'scalar' && c.scalarOpacity && c.scalarOpacity.discardBelow != null)
            ? c.scalarOpacity.discardBelow : undefined;
        if (s.id !== c.id || s.seq !== c.seq || s.geomVersion !== c.geomVersion
            || s.styleVersion !== c.styleVersion || s.catVer !== catVer
            || s.shape !== c.shape || s.colorMode !== c.colorMode
            || s.opacity !== c.opacity || s.space !== c.space
            || s.filterChannel !== (c.filterChannel || '')
            || s.fMin !== fMin || s.fMax !== fMax || s.soCut !== soCut) {
            return false;
        }
    }
    return true;
}

function _buildSortedPass(renderer, passKey, clouds, params) {
    const r20 = params.rot[2][0], r21 = params.rot[2][1], r22 = params.rot[2][2];
    const cx = params.centre[0], cy = params.centre[1], cz = params.centre[2];

    let rCache = sortCache.get(renderer);
    if (!rCache) {
        rCache = new Map();
        sortCache.set(renderer, rCache);
    }
    const cached = rCache.get(passKey);
    if (_matchesSortPass(cached, r20, r21, r22, cx, cy, cz, clouds)) {
        return cached;
    }

    let maxTotal = 0;
    const cloudStates = new Array(clouds.length);
    for (let ci = 0; ci < clouds.length; ci++) {
        const c = clouds[ci];
        maxTotal += c.count;
        const cat = c.activeCategory && c.categories[c.activeCategory] ? c.categories[c.activeCategory] : null;
        cloudStates[ci] = {
            id: c.id,
            seq: c.seq,
            geomVersion: c.geomVersion,
            styleVersion: c.styleVersion,
            catVer: cat ? cat.palVersion : 0,
            shape: c.shape,
            colorMode: c.colorMode,
            opacity: c.opacity,
            space: c.space,
            filterChannel: c.filterChannel || '',
            fMin: Array.isArray(c.filterRange) && c.filterRange.length >= 2 ? c.filterRange[0] : undefined,
            fMax: Array.isArray(c.filterRange) && c.filterRange.length >= 2 ? c.filterRange[1] : undefined,
            soCut: (c.colorMode === 'scalar' && c.scalarOpacity && c.scalarOpacity.discardBelow != null)
                ? c.scalarOpacity.discardBelow : undefined,
        };
    }

    _ensureSortScratch(maxTotal);
    let m = 0;
    for (let ci = 0; ci < clouds.length; ci++) {
        const c = clouds[ci];
        const pos = c.positions;
        const isView = c.space === 'view';
        const fltCh = c.filterChannel ? c.channels[c.filterChannel] : null;
        const fltVals = fltCh ? fltCh.values : null;
        const hasFlt = !!(fltVals && Array.isArray(c.filterRange) && c.filterRange.length >= 2);
        const fMin = hasFlt && c.filterRange[0] != null ? Number(c.filterRange[0]) : -1e30;
        const fMax = hasFlt && c.filterRange[1] != null ? Number(c.filterRange[1]) : 1e30;
        const soCut = (c.colorMode === 'scalar' && c.scalarOpacity && c.scalarOpacity.discardBelow != null)
            ? Number(c.scalarOpacity.discardBelow) : null;
        const valCh = (soCut !== null && c.activeChannel && c.channels[c.activeChannel]) ? c.channels[c.activeChannel].values : null;
        const cat = c.activeCategory && c.categories[c.activeCategory] ? c.categories[c.activeCategory] : null;
        const catSlots = cat ? cat.pointSlots : null;
        const catVis = cat ? cat.visible : null;
        const skipPtCol = c.colorMode === 'colors' && c.colors ? c.colors : null;
        const n = c.count;
        for (let i = 0; i < n; i++) {
            if (hasFlt) {
                const fv = fltVals[i];
                if (!(fv >= fMin && fv <= fMax)) continue;
            }
            if (soCut !== null) {
                const sv = valCh ? valCh[i] : 0;
                if (!Number.isFinite(sv) || sv < soCut) continue;
            }
            if (cat && !catVis[catSlots[i] | 0]) continue;
            if (skipPtCol && skipPtCol[i * 4 + 3] <= 1) continue;
            const p3 = i * 3;
            const x = pos[p3], y = pos[p3 + 1], z = pos[p3 + 2];
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
            let vz = isView ? z : (r20 * (x - cx) + r21 * (y - cy) + r22 * (z - cz));
            if (vz === 0) vz = 0;
            _sortVals[m] = vz;
            _sortCloudIdx[m] = ci;
            _sortPointIdx[m] = i;
            _sortPermA[m] = m;
            m++;
        }
    }

    let orderBuf = (cached && cached.orderBuf) ? cached.orderBuf : null;
    if (m === 0) {
        const empty = { r20, r21, r22, cx, cy, cz, cloudStates, orderBuf, orderView: null, runs: [], total: 0, version: ++_sortVersionSeq };
        rCache.set(passKey, empty);
        return empty;
    }

    if (m <= 64) {
        for (let i = 1; i < m; i++) {
            const p = _sortPermA[i];
            const zv = _sortVals[p];
            let j = i - 1;
            while (j >= 0 && _sortVals[_sortPermA[j]] > zv) {
                _sortPermA[j + 1] = _sortPermA[j];
                j--;
            }
            _sortPermA[j + 1] = p;
        }
    } else {
        for (let i = 0; i < m; i++) {
            _sortF32[0] = _sortVals[i];
            const u = _sortU32[0];
            _sortKeys[i] = ((u & 0x80000000) ? (u ^ 0xffffffff) : (u ^ 0x80000000)) >>> 0;
        }
        let src = _sortPermA;
        let dst = _sortPermB;
        for (let shift = 0; shift < 32; shift += 8) {
            _sortHist.fill(0);
            for (let i = 0; i < m; i++) _sortHist[(_sortKeys[src[i]] >>> shift) & 255]++;
            let acc = 0;
            for (let b = 0; b < 256; b++) {
                const cnt = _sortHist[b];
                _sortHist[b] = acc;
                acc += cnt;
            }
            for (let i = 0; i < m; i++) {
                const p = src[i];
                const d = (_sortKeys[p] >>> shift) & 255;
                dst[_sortHist[d]++] = p;
            }
            const tmp = src; src = dst; dst = tmp;
        }
    }

    if (!orderBuf || orderBuf.length < m) {
        let cap = orderBuf ? orderBuf.length : 64;
        while (cap < m) cap *= 2;
        orderBuf = new Float32Array(cap);
    }
    const runs = [];
    let curCi = -1;
    let curStart = 0;
    for (let i = 0; i < m; i++) {
        const p = _sortPermA[i];
        const ci = _sortCloudIdx[p];
        orderBuf[i] = _sortPointIdx[p];
        if (ci !== curCi) {
            if (curCi >= 0) runs.push({ ci: curCi, start: curStart, count: i - curStart });
            curCi = ci;
            curStart = i;
        }
    }
    if (curCi >= 0) runs.push({ ci: curCi, start: curStart, count: m - curStart });

    const out = { r20, r21, r22, cx, cy, cz, cloudStates, orderBuf, orderView: orderBuf.subarray(0, m), runs, total: m, version: ++_sortVersionSeq };
    rCache.set(passKey, out);
    return out;
}

function bindFrameUniforms(gl, B, params, aux, shared) {
    _frameB = B;
    _frameAux = aux;
    _frameParams = params;
    _frameShared = shared;
    _frameStamp++;
    _activeProg = null;
}

function _usePointProgram(gl, needDepth, useOrder, opaquePass) {
    const v = _ensurePointVariant(gl, needDepth);
    if (!v) return null;
    const { prog, locs } = v;
    if (_activeProg !== prog) {
        gl.useProgram(prog);
        _activeProg = prog;
    }
    const stamp = needDepth ? _depthFrameStamp : _noDepthFrameStamp;
    if (stamp !== _frameStamp && _frameParams && _frameAux && _frameShared && _frameB) {
        _frameAux.bindCommonFrameUniforms(gl, locs, _frameParams, _frameShared.rotBuf, _frameShared.clipBuf);
        gl.uniform3f(locs.uShift, -_frameParams.centre[0], -_frameParams.centre[1], -_frameParams.centre[2]);
        gl.uniform1f(locs.uPxScale, _frameB.getPixelRatio());
        if (needDepth) _depthFrameStamp = _frameStamp;
        else _noDepthFrameStamp = _frameStamp;
    }
    if (needDepth) {
        if (_depthUseOrder !== useOrder) {
            gl.uniform1i(locs.uUseOrder, useOrder);
            _depthUseOrder = useOrder;
        }
        if (_depthOpaquePass !== opaquePass) {
            gl.uniform1i(locs.uOpaquePass, opaquePass);
            _depthOpaquePass = opaquePass;
        }
    } else {
        if (_noDepthUseOrder !== useOrder) {
            gl.uniform1i(locs.uUseOrder, useOrder);
            _noDepthUseOrder = useOrder;
        }
        if (_noDepthOpaquePass !== opaquePass) {
            gl.uniform1i(locs.uOpaquePass, opaquePass);
            _noDepthOpaquePass = opaquePass;
        }
    }
    return locs;
}

function _shapeIndex(cloud) {
    return cloud.shape === 'disc' ? 1 : (cloud.shape === 'surfel' ? 2 : (cloud.shape === 'glow' ? 3 : 0));
}

function _bindPointCloudUniforms(gl, locs, cloud, sync, shapeIdx, aux, shared) {
    const rec = sync.rec;
    const modeIdx = cloud.colorMode === 'scalar' ? 1 : (cloud.colorMode === 'category' ? 2 : (cloud.colorMode === 'colors' ? 3 : 0));
    const fltCh = cloud.filterChannel ? cloud.channels[cloud.filterChannel] : null;
    const hasFlt = !!(fltCh && Array.isArray(cloud.filterRange) && cloud.filterRange.length >= 2);
    const fMin = hasFlt && cloud.filterRange[0] != null ? Number(cloud.filterRange[0]) : -1e30;
    const fMax = hasFlt && cloud.filterRange[1] != null ? Number(cloud.filterRange[1]) : 1e30;
    const cm = sync.cm || aux.syncColormapTex(gl, shared.cmapTexMap, cloud.colormap, !!cloud.reverse);

    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, cm.tex);
    gl.uniform1f(locs.uCmapRev, cm.rev);

    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, sync.catTex);

    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D, rec.posRadTex);

    gl.activeTexture(gl.TEXTURE10);
    gl.bindTexture(gl.TEXTURE_2D, rec.normValTex);

    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(gl.TEXTURE_2D, rec.metaTex);

    gl.activeTexture(gl.TEXTURE12);
    gl.bindTexture(gl.TEXTURE_2D, rec.hasColTex ? rec.colTex : shared.unitDummyCatTex);

    gl.uniform1i(locs.uShape, shapeIdx);
    gl.uniform1i(locs.uColorMode, modeIdx);
    gl.uniform1f(locs.uSizeScale, cloud.sizeScale);
    gl.uniform1f(locs.uDefaultRad, cloud.radii ? 1.0 : cloud.radius);
    gl.uniform1i(locs.uSpace, cloud.space === 'view' ? 1 : 0);
    gl.uniform1i(locs.uTexMask, rec.texMask);
    gl.uniform1i(locs.uTexShift, rec.texShift);
    gl.uniform1i(locs.uHasColTex, rec.hasColTex ? 1 : 0);
    gl.uniform1f(locs.uFilterOn, hasFlt ? 1.0 : 0.0);
    gl.uniform1f(locs.uFilterMin, fMin);
    gl.uniform1f(locs.uFilterMax, fMax);
    gl.uniform1f(locs.uValMin, cloud.vmin);
    gl.uniform1f(locs.uValMax, cloud.vmax);
    gl.uniform1f(locs.uOpacity, cloud.opacity);
    aux.bindScalarAlphaUniforms(gl, locs, cloud.scalarOpacity, cloud.vmin, cloud.vmax);
    gl.uniform3f(locs.uSolidCol, cloud.solidColor[0], cloud.solidColor[1], cloud.solidColor[2]);
}

function drawUnsortedClouds(gl, clouds, syncs, targetDepthMode, isOpaque, darkPaper, aux, shared) {
    if (!clouds.length) return;
    if (!_ensurePointBuffers(gl, aux)) return;
    gl.bindVertexArray(pointVao);
    gl.disableVertexAttribArray(1);
    gl.vertexAttrib1f(1, 0.0);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    if (isOpaque) {
        gl.depthMask(true);
        gl.disable(gl.BLEND);
    } else {
        gl.depthMask(false);
        gl.enable(gl.BLEND);
    }

    const opaqueVal = isOpaque ? 1 : 0;
    const allowDepth = targetDepthMode !== 'front';
    for (let i = 0; i < clouds.length; i++) {
        const shapeIdx = _shapeIndex(clouds[i]);
        const needDepth = allowDepth && shapeIdx === 0;
        const locs = _usePointProgram(gl, needDepth, 0, opaqueVal);
        if (!locs) break;
        _bindPointCloudUniforms(gl, locs, clouds[i], syncs[i], shapeIdx, aux, shared);
        if (!isOpaque) {
            if (shapeIdx === 3 && darkPaper) gl.blendFunc(gl.ONE, gl.ONE);
            else gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0, syncs[i].n);
    }
    _activeProg = null;
    gl.bindVertexArray(null);
}

function drawSortedPass(gl, renderer, passKey, clouds, syncs, params, targetDepthMode, darkPaper, aux, shared) {
    if (!clouds.length) return;
    const sorted = _buildSortedPass(renderer, passKey, clouds, params);
    if (!sorted || sorted.total <= 0) return;
    if (!_ensurePointBuffers(gl, aux)) return;

    gl.bindVertexArray(pointVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, sharedOrderVbo);
    const needUpload = lastOrderUploadOwner !== renderer
        || lastOrderUploadKey !== sorted.version
        || lastOrderUploadLen !== sorted.total;
    if (needUpload) {
        const view = sorted.orderView;
        const needBytes = view.byteLength;
        if (needBytes > sharedOrderCap) {
            let nextCap = Math.max(256, sharedOrderCap || 16);
            while (nextCap < needBytes) nextCap *= 2;
            gl.bufferData(gl.ARRAY_BUFFER, nextCap, gl.DYNAMIC_DRAW);
            sharedOrderCap = nextCap;
        }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, view);
        lastOrderUploadOwner = renderer;
        lastOrderUploadKey = sorted.version;
        lastOrderUploadLen = sorted.total;
    }
    gl.enableVertexAttribArray(1);

    if (targetDepthMode === 'front') {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
    } else {
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
    }
    gl.enable(gl.BLEND);

    let lastCi = -1;
    let lastShapeIdx = -1;
    const allowDepth = targetDepthMode !== 'front';
    for (let ri = 0; ri < sorted.runs.length; ri++) {
        const run = sorted.runs[ri];
        if (run.ci !== lastCi) {
            const c = clouds[run.ci];
            const shapeIdx = _shapeIndex(c);
            const needDepth = allowDepth && shapeIdx === 0;
            const locs = _usePointProgram(gl, needDepth, 1, 0);
            if (!locs) break;
            _bindPointCloudUniforms(gl, locs, c, syncs[run.ci], shapeIdx, aux, shared);
            lastShapeIdx = shapeIdx;
            lastCi = run.ci;
        }
        if (lastShapeIdx === 3 && darkPaper) gl.blendFunc(gl.ONE, gl.ONE);
        else gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindBuffer(gl.ARRAY_BUFFER, sharedOrderVbo);
        gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, run.start * 4);
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0, run.count);
    }
    gl.disableVertexAttribArray(1);
    gl.vertexAttrib1f(1, 0.0);
    _activeProg = null;
    gl.bindVertexArray(null);
}

const _passesScratch = {
    opaqueClouds: [], opaqueSyncs: [],
    transClouds: [], transSyncs: [],
    glowClouds: [], glowSyncs: [],
    frontClouds: [], frontSyncs: [],
};

function clearPassesScratch() {
    _passesScratch.opaqueClouds.length = 0;
    _passesScratch.opaqueSyncs.length = 0;
    _passesScratch.transClouds.length = 0;
    _passesScratch.transSyncs.length = 0;
    _passesScratch.glowClouds.length = 0;
    _passesScratch.glowSyncs.length = 0;
    _passesScratch.frontClouds.length = 0;
    _passesScratch.frontSyncs.length = 0;
}

function collectPasses(gl, renderer, aux, shared) {
    const out = _passesScratch;
    const opaqueClouds = out.opaqueClouds; opaqueClouds.length = 0;
    const opaqueSyncs = out.opaqueSyncs; opaqueSyncs.length = 0;
    const transClouds = out.transClouds; transClouds.length = 0;
    const transSyncs = out.transSyncs; transSyncs.length = 0;
    const glowClouds = out.glowClouds; glowClouds.length = 0;
    const glowSyncs = out.glowSyncs; glowSyncs.length = 0;
    const frontClouds = out.frontClouds; frontClouds.length = 0;
    const frontSyncs = out.frontSyncs; frontSyncs.length = 0;

    if (renderer._pointLayers && renderer._pointLayers.size > 0) {
        for (const cloud of renderer._pointLayers.values()) {
            if (!cloud || !cloud.visible || !cloud.count) continue;
            const sync = _syncCloudGl(gl, renderer, cloud, aux, shared);
            sync.cm = cloud.colorMode === 'scalar'
                ? aux.syncColormapTex(gl, shared.cmapTexMap, cloud.colormap, !!cloud.reverse)
                : null;
            if (cloud.depthMode === 'front') {
                frontClouds.push(cloud);
                frontSyncs.push(sync);
            } else if (cloud.shape === 'glow') {
                glowClouds.push(cloud);
                glowSyncs.push(sync);
            } else if (cloud.opacity >= 0.995 && !_cloudHasTranslucentColor(cloud, sync.rec, sync.cm)) {
                opaqueClouds.push(cloud);
                opaqueSyncs.push(sync);
            } else {
                transClouds.push(cloud);
                transSyncs.push(sync);
            }
        }
    }
    return out;
}

function hasAnyVisible(renderer) {
    if (renderer && renderer._pointLayers && renderer._pointLayers.size > 0) {
        for (const c of renderer._pointLayers.values()) {
            if (c && c.visible && c.count > 0) return true;
        }
    }
    return false;
}

function extentForClouds(renderer, cx, cy, cz, maxR) {
    if (!renderer || !renderer._pointLayers) return maxR;
    for (const cloud of renderer._pointLayers.values()) {
        if (!cloud.visible) continue;
        const isView = cloud.space === 'view';
        const ox = isView ? 0 : cx;
        const oy = isView ? 0 : cy;
        const oz = isView ? 0 : cz;
        if (!cloud.bounds) {
            const pos = cloud.positions;
            let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
            let hasFinite = false;
            for (let i = 0; i + 2 < pos.length; i += 3) {
                const x = pos[i], y = pos[i + 1], z = pos[i + 2];
                if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
                hasFinite = true;
                if (x < lx) lx = x; if (x > hx) hx = x;
                if (y < ly) ly = y; if (y > hy) hy = y;
                if (z < lz) lz = z; if (z > hz) hz = z;
            }
            if (!hasFinite) continue;
            const bx = Math.max(Math.abs(lx - ox), Math.abs(hx - ox));
            const by = Math.max(Math.abs(ly - oy), Math.abs(hy - oy));
            const bz = Math.max(Math.abs(lz - oz), Math.abs(hz - oz));
            const pr = (Number.isFinite(cloud.radius) ? cloud.radius : 0.8) * (Number.isFinite(cloud.sizeScale) ? cloud.sizeScale : 1.0);
            const r = Math.hypot(bx, by, bz) + pr + 2;
            if (Number.isFinite(r) && r > maxR) maxR = r;
        } else {
            const b = cloud.bounds;
            if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX)
                || !Number.isFinite(b.minY) || !Number.isFinite(b.maxY)
                || !Number.isFinite(b.minZ) || !Number.isFinite(b.maxZ)) {
                continue;
            }
            const rx = Math.max(Math.abs(b.minX - ox), Math.abs(b.maxX - ox));
            const ry = Math.max(Math.abs(b.minY - oy), Math.abs(b.maxY - oy));
            const rz = Math.max(Math.abs(b.minZ - oz), Math.abs(b.maxZ - oz));
            const mr = Number.isFinite(b.maxRad) ? b.maxRad : 0;
            const r = Math.hypot(rx, ry, rz) + mr + 2;
            if (Number.isFinite(r) && r > maxR) maxR = r;
        }
    }
    return maxR;
}

function releaseCloud(gl, canDel, renderer, id, aux) {
    const k = aux.ownerKey(renderer, id);
    const rec = cloudGlMap.get(k);
    if (rec) {
        if (canDel) _deleteCloudRec(gl, rec);
        cloudGlMap.delete(k);
    }
    sortCache.delete(renderer);
    if (lastOrderUploadOwner === renderer) {
        lastOrderUploadOwner = null;
        lastOrderUploadKey = 0;
        lastOrderUploadLen = 0;
    }
}

function releaseOwner(gl, canDel, renderer) {
    sortCache.delete(renderer);
    if (lastOrderUploadOwner === renderer) {
        lastOrderUploadOwner = null;
        lastOrderUploadKey = 0;
        lastOrderUploadLen = 0;
    }
    for (const [k, c] of Array.from(cloudGlMap.entries())) {
        if (c.owner === renderer) {
            if (canDel) _deleteCloudRec(gl, c);
            cloudGlMap.delete(k);
        }
    }
}

function resetGL(gl, canDel) {
    if (canDel) {
        if (progPointsNoDepth) try { gl.deleteProgram(progPointsNoDepth); } catch (_) {}
        if (progPointsDepth) try { gl.deleteProgram(progPointsDepth); } catch (_) {}
        if (pointVao) try { gl.deleteVertexArray(pointVao); } catch (_) {}
        if (quadCornerVbo) try { gl.deleteBuffer(quadCornerVbo); } catch (_) {}
        if (quadIbo) try { gl.deleteBuffer(quadIbo); } catch (_) {}
        if (sharedOrderVbo) try { gl.deleteBuffer(sharedOrderVbo); } catch (_) {}
        for (const c of cloudGlMap.values()) _deleteCloudRec(gl, c);
    }
    progPointsNoDepth = null; progPointsDepth = null;
    progsFailed = false; depthProgFailed = false; noDepthProgFailed = false;
    locsNoDepth = null; locsDepth = null;
    clearPassesScratch();
    consDepthChecked = false; hasConsDepth = false;
    pointVao = null; quadCornerVbo = null; quadIbo = null; sharedOrderVbo = null; sharedOrderCap = 0;
    lastOrderUploadOwner = null; lastOrderUploadKey = 0; lastOrderUploadLen = 0;
    _frameB = null; _frameAux = null; _frameParams = null; _frameShared = null;
    _frameStamp = 0; _noDepthFrameStamp = -1; _depthFrameStamp = -1;
    _noDepthUseOrder = -1; _noDepthOpaquePass = -1;
    _depthUseOrder = -1; _depthOpaquePass = -1; _activeProg = null;
    sortCache = new WeakMap();
    cloudGlMap.clear();
}

function isEmpty() {
    return cloudGlMap.size === 0;
}

function count() {
    return cloudGlMap.size;
}

window.py2dmolLayerPoints = {
    ensurePrograms,
    collectPasses,
    clearPassesScratch,
    passesScratchCount: () => (
        _passesScratch.opaqueClouds.length + _passesScratch.transClouds.length
        + _passesScratch.glowClouds.length + _passesScratch.frontClouds.length
        + _passesScratch.opaqueSyncs.length + _passesScratch.transSyncs.length
        + _passesScratch.glowSyncs.length + _passesScratch.frontSyncs.length
    ),
    bindFrameUniforms,
    drawUnsortedClouds,
    drawSortedPass,
    hasAnyVisible,
    extentForClouds,
    releaseCloud,
    releaseOwner,
    resetGL,
    isEmpty,
    count,
};
})();
