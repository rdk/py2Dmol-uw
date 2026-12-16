// ============================================================================
// src/cartoon/paintgl_layers_surface.js
// --------------------------------------
// AI Context: WEBGL2 MOLECULAR SURFACE RENDERER (OPAQUE + 2-PASS DEPTH PEEL)
// - Publishes window.py2dmolLayerSurface consumed by cartoon/paintgl_layers.js.
// - Manages surface programs (main, fast Z-only, back-depth peel, planar cap),
//   per-mesh VAO/VBO LRU cache (lazy projection VBO), residue/surface palette
//   textures, surface classification, and wireframe / depth-peeled drawing.
// ============================================================================
(function () {
'use strict';

if (typeof window === 'undefined') return;

let progSurf = null;
let progSurfZ = null;
let progSurfPeel = null;
let progCap = null;
let progsFailed = false;
let surfLocs = null;
let surfZLocs = null;
let surfPeelLocs = null;
let capLocs = null;
let _projPackScratch = null;

let meshGlMap = new WeakMap();
const meshGlLru = [];
const MAX_MESH_GL_LRU = 64;
const MAX_MESH_GL_BYTES = 64 * 1024 * 1024;
const MAX_UNOWNED_MESH_GL_BYTES = 16 * 1024 * 1024;
const MAX_PROJ_ENTRIES_PER_MESH = 8;
let meshGlTotalBytes = 0;
let surfCycleId = 1;
const surfCycleRenderers = new Set();
const _surfNeedScratch = { main: true, z: false, peel: false, cap: false };

const resPalMap = new Map();
const surfPalMap = new Map();

function _shaders() {
    return window.py2dmolLayerShaders;
}

function _surfStyleIndex(name) {
    if (name === 'flat') return 1;
    if (name === 'fresnel' || name === 'glass' || name === 'mesh') return 2;
    if (name === 'silhouette') return 3;
    return 0;
}

function _surfColorModeIndex(name) {
    if (name === 'solid') return 1;
    if (name === 'scalar') return 2;
    return 0;
}

function _meshBaseBytes(mesh) {
    if (!mesh) return 0;
    return (mesh.positions ? mesh.positions.byteLength : 0)
        + (mesh.normalsOct ? mesh.normalsOct.byteLength : 0)
        + (mesh.enclosure ? mesh.enclosure.byteLength : 0)
        + (mesh.resIds ? mesh.resIds.byteLength : 0)
        + (mesh.indices ? mesh.indices.byteLength : 0);
}

function _touchSurfCycle(renderer) {
    if (!renderer) return;
    if (surfCycleRenderers.has(renderer)) {
        surfCycleId++;
        surfCycleRenderers.clear();
    }
    surfCycleRenderers.add(renderer);
}

function _deleteMeshRec(gl, rec) {
    if (!rec) return;
    meshGlTotalBytes = Math.max(0, meshGlTotalBytes - (rec.gpuBytes | 0));
    rec.gpuBytes = 0;
    if (!gl) {
        if (rec.projMap) rec.projMap.clear();
        return;
    }
    try {
        if (rec.vao) gl.deleteVertexArray(rec.vao);
        if (rec.vaoZ) gl.deleteVertexArray(rec.vaoZ);
        if (rec.vboPos) gl.deleteBuffer(rec.vboPos);
        if (rec.vboNorm) gl.deleteBuffer(rec.vboNorm);
        if (rec.vboEnc) gl.deleteBuffer(rec.vboEnc);
        if (rec.vboRes) gl.deleteBuffer(rec.vboRes);
        if (rec.vboProj) gl.deleteBuffer(rec.vboProj);
        if (rec.projMap) {
            for (const pe of rec.projMap.values()) {
                if (pe.vao) try { gl.deleteVertexArray(pe.vao); } catch (_) {}
                if (pe.vbo) try { gl.deleteBuffer(pe.vbo); } catch (_) {}
            }
            rec.projMap.clear();
        }
        if (rec.ibo) gl.deleteBuffer(rec.ibo);
        if (rec.wireIbo) gl.deleteBuffer(rec.wireIbo);
    } catch (_) {}
}

function _evictMeshLru(gl, canDel, keepRec) {
    const countUnownedBytes = () => {
        let b = 0;
        for (let i = 0; i < meshGlLru.length; i++) {
            const r = meshGlLru[i];
            if (r && (!r.owners || r.owners.size === 0)) b += (r.gpuBytes | 0);
        }
        return b;
    };
    const removeIdx = (i) => {
        const ev = meshGlLru[i];
        meshGlLru.splice(i, 1);
        if (!ev) return;
        meshGlMap.delete(ev.mesh);
        if (canDel) _deleteMeshRec(gl, ev);
        else {
            meshGlTotalBytes = Math.max(0, meshGlTotalBytes - (ev.gpuBytes | 0));
            ev.gpuBytes = 0;
            if (ev.projMap) ev.projMap.clear();
        }
    };

    // Pass 1: evict oldest unowned entries above unowned cap or global caps, skipping current cycle
    while (meshGlLru.length > 1) {
        const overUnowned = countUnownedBytes() > MAX_UNOWNED_MESH_GL_BYTES;
        const overTotal = meshGlLru.length > MAX_MESH_GL_LRU || meshGlTotalBytes > MAX_MESH_GL_BYTES;
        if (!overUnowned && !overTotal) break;
        let idx = -1;
        for (let i = 0; i < meshGlLru.length; i++) {
            const r = meshGlLru[i];
            if (r && r !== keepRec && (!r.owners || r.owners.size === 0) && (r.lastCycle | 0) < surfCycleId - 1) {
                idx = i;
                break;
            }
        }
        if (idx < 0 && overUnowned) {
            for (let i = 0; i < meshGlLru.length; i++) {
                const r = meshGlLru[i];
                if (r && r !== keepRec && (!r.owners || r.owners.size === 0)) { idx = i; break; }
            }
        }
        if (idx < 0) break;
        removeIdx(idx);
    }

    // Pass 2: evict oldest inactive-cycle entries if total caps still exceeded
    while ((meshGlLru.length > MAX_MESH_GL_LRU || meshGlTotalBytes > MAX_MESH_GL_BYTES) && meshGlLru.length > 1) {
        let idx = -1;
        for (let i = 0; i < meshGlLru.length; i++) {
            const r = meshGlLru[i];
            if (r && r !== keepRec && (r.lastCycle | 0) < surfCycleId - 1) {
                idx = i;
                break;
            }
        }
        if (idx < 0) break;
        removeIdx(idx);
    }
}

function ensurePrograms(B, gl, aux, need) {
    if (progsFailed || !B || !gl || !aux) return false;
    const S = _shaders();
    if (!S) { progsFailed = true; return false; }

    const wantMain = !need || need.main !== false;
    const wantZ = !!(need && need.z);
    const wantPeel = !!(need && need.peel);
    const wantCap = !!(need && need.cap && B.VSQUAD);

    const specs = [];
    const tags = [];
    if (wantMain && !progSurf) {
        specs.push(['layersSurf', S.SURF_VS, S.buildSurfFS(B.CLIP_GLSL)]);
        tags.push('surf');
    }
    if (wantZ && !progSurfZ) {
        specs.push(['layersSurfZ', S.SURF_Z_VS, S.SURF_Z_FS]);
        tags.push('z');
    }
    if (wantPeel && !progSurfPeel) {
        specs.push(['layersSurfPeel', S.SURF_PEEL_VS, S.buildSurfPeelFS(B.CLIP_GLSL)]);
        tags.push('peel');
    }
    if (wantCap && !progCap) {
        specs.push(['layersCap', B.VSQUAD, aux.buildCapFS(B.CLIP_GLSL)]);
        tags.push('cap');
    }

    if (specs.length > 0) {
        const res = B.linkProgs(specs, true);
        const linked = (res && Array.isArray(res.progs)) ? res.progs : [res ? res.prog : null];
        for (let i = 0; i < tags.length; i++) {
            const tag = tags[i];
            const p = linked[i] || null;
            if (tag === 'surf') {
                if (!p) {
                    progsFailed = true;
                    return false;
                }
                progSurf = p;
                surfLocs = aux.getCommonFrameLocs(gl, progSurf, [
                    'uShift', 'uWireZBias', 'uZOnly', 'uColorMode', 'uSurfStyle',
                    'uHasPeel', 'uUsePalAlpha', 'uCmapTex', 'uCmapRev', 'uOpacity',
                    'uValMin', 'uValMax', 'uSolidCol', 'uScalarAlphaOn', 'uAlphaRange',
                    'uAlphaBounds', 'uAlphaPow', 'uAlphaDiscard', 'uAlphaCutoff',
                    'uAlphaRev', 'uCapCol', 'uCapMode', 'uWireOnly', 'uResPalTex',
                    'uFrontDepthTex', 'uPeelDepthTex',
                ], ['aPos', 'aNormOct', 'aEnc', 'aResId', 'aProj']);
                gl.useProgram(progSurf);
                if (surfLocs.uCmapTex) gl.uniform1i(surfLocs.uCmapTex, 5);
                if (surfLocs.uResPalTex) gl.uniform1i(surfLocs.uResPalTex, 6);
                if (surfLocs.uFrontDepthTex) gl.uniform1i(surfLocs.uFrontDepthTex, 7);
                if (surfLocs.uPeelDepthTex) gl.uniform1i(surfLocs.uPeelDepthTex, 8);
            } else if (tag === 'z' && p) {
                progSurfZ = p;
                surfZLocs = {
                    uRot: gl.getUniformLocation(progSurfZ, 'uRot'),
                    uShift: gl.getUniformLocation(progSurfZ, 'uShift'),
                    uSize: gl.getUniformLocation(progSurfZ, 'uSize'),
                    uZRange: gl.getUniformLocation(progSurfZ, 'uZRange'),
                    uScale: gl.getUniformLocation(progSurfZ, 'uScale'),
                    uPersp: gl.getUniformLocation(progSurfZ, 'uPersp'),
                    uFL: gl.getUniformLocation(progSurfZ, 'uFL'),
                    aPos: gl.getAttribLocation(progSurfZ, 'aPos'),
                };
            } else if (tag === 'peel' && p) {
                progSurfPeel = p;
                surfPeelLocs = aux.getCommonFrameLocs(gl, progSurfPeel, [
                    'uShift', 'uHasClip', 'uFrontDepthTex',
                ], ['aPos']);
                gl.useProgram(progSurfPeel);
                if (surfPeelLocs.uFrontDepthTex) gl.uniform1i(surfPeelLocs.uFrontDepthTex, 7);
            } else if (tag === 'cap' && p) {
                progCap = p;
                capLocs = aux.getCommonFrameLocs(gl, progCap, [
                    'uCapMaskTex', 'uCapPlaneIdx', 'uCapColor',
                ], null);
                gl.useProgram(progCap);
                if (capLocs.uCapMaskTex) gl.uniform1i(capLocs.uCapMaskTex, 7);
            }
        }
    }
    return !!progSurf;
}

function _ensureVaoZ(gl, rec) {
    if (!rec) return null;
    if (rec.vaoZ) return rec.vaoZ;
    const vaoZ = gl.createVertexArray();
    gl.bindVertexArray(vaoZ);
    gl.bindBuffer(gl.ARRAY_BUFFER, rec.vboPos);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, rec.ibo);
    gl.bindVertexArray(null);
    rec.vaoZ = vaoZ;
    return vaoZ;
}

function _ensureMeshBuffers(gl, mesh, surfState, renderer, aux) {
    _touchSurfCycle(renderer);
    let rec = meshGlMap.get(mesh);
    if (!rec) {
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        const vboPos = aux.makeStaticVbo(gl, gl.ARRAY_BUFFER, mesh.positions, surfLocs.aPos, 3, gl.FLOAT, false);
        const vboNorm = aux.makeStaticVbo(gl, gl.ARRAY_BUFFER, mesh.normalsOct, surfLocs.aNormOct, 2, gl.SHORT, false);
        const vboEnc = aux.makeStaticVbo(gl, gl.ARRAY_BUFFER, mesh.enclosure, surfLocs.aEnc, 4, gl.UNSIGNED_BYTE, true);
        const vboRes = aux.makeStaticVbo(gl, gl.ARRAY_BUFFER, mesh.resIds, surfLocs.aResId, 1, gl.FLOAT, false);
        if (surfLocs.aProj >= 0) {
            gl.disableVertexAttribArray(surfLocs.aProj);
            gl.vertexAttrib2f(surfLocs.aProj, 0.0, 0.0);
        }
        const ibo = aux.makeStaticVbo(gl, gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
        gl.bindVertexArray(null);

        const baseBytes = _meshBaseBytes(mesh);
        const idxType = mesh.indexBits === 32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
        rec = {
            mesh, vao, vaoZ: null, vboPos, vboNorm, vboEnc, vboRes,
            vboProj: null,
            projMap: new Map(),
            activeVao: vao,
            ibo,
            wireIbo: null,
            wireCount: 0,
            wireIdxType: idxType,
            baseBytes,
            wireBytes: 0,
            projBytes: 0,
            gpuBytes: baseBytes,
            lastCycle: surfCycleId,
            idxType,
            idxCount: mesh.indices.length,
            owners: new Set(),
        };
        if (renderer) rec.owners.add(renderer);
        meshGlTotalBytes += baseBytes;
        meshGlMap.set(mesh, rec);
        meshGlLru.push(rec);
        _evictMeshLru(gl, true, rec);
    } else {
        rec.lastCycle = surfCycleId;
        if (renderer && rec.owners) rec.owners.add(renderer);
        if (meshGlLru[meshGlLru.length - 1] !== rec) {
            const idx = meshGlLru.indexOf(rec);
            if (idx >= 0 && idx < meshGlLru.length - 1) {
                meshGlLru.splice(idx, 1);
                meshGlLru.push(rec);
            }
        }
    }

    const proj = surfState.projection;
    const wantProj = !!(proj && proj.vals && proj.vals.length === mesh.vertexCount);
    if (wantProj) {
        let pe = rec.projMap.get(proj.vals);
        if (pe) {
            rec.projMap.delete(proj.vals);
            rec.projMap.set(proj.vals, pe);
        } else {
            const need = mesh.vertexCount * 2;
            if (!_projPackScratch || _projPackScratch.length < need) {
                _projPackScratch = new Float32Array(need);
            }
            const packed = _projPackScratch.subarray(0, need);
            const vals = proj.vals;
            for (let i = 0; i < mesh.vertexCount; i++) {
                const v = vals[i];
                if (Number.isFinite(v)) { packed[i * 2] = v; packed[i * 2 + 1] = 1.0; }
                else { packed[i * 2] = 0.0; packed[i * 2 + 1] = 0.0; }
            }
            const vaoP = gl.createVertexArray();
            const vboP = gl.createBuffer();
            gl.bindVertexArray(vaoP);
            if (surfLocs.aPos >= 0) {
                gl.bindBuffer(gl.ARRAY_BUFFER, rec.vboPos);
                gl.enableVertexAttribArray(surfLocs.aPos);
                gl.vertexAttribPointer(surfLocs.aPos, 3, gl.FLOAT, false, 0, 0);
            }
            if (surfLocs.aNormOct >= 0) {
                gl.bindBuffer(gl.ARRAY_BUFFER, rec.vboNorm);
                gl.enableVertexAttribArray(surfLocs.aNormOct);
                gl.vertexAttribPointer(surfLocs.aNormOct, 2, gl.SHORT, false, 0, 0);
            }
            if (surfLocs.aEnc >= 0) {
                gl.bindBuffer(gl.ARRAY_BUFFER, rec.vboEnc);
                gl.enableVertexAttribArray(surfLocs.aEnc);
                gl.vertexAttribPointer(surfLocs.aEnc, 4, gl.UNSIGNED_BYTE, true, 0, 0);
            }
            if (surfLocs.aResId >= 0) {
                gl.bindBuffer(gl.ARRAY_BUFFER, rec.vboRes);
                gl.enableVertexAttribArray(surfLocs.aResId);
                gl.vertexAttribPointer(surfLocs.aResId, 1, gl.FLOAT, false, 0, 0);
            }
            gl.bindBuffer(gl.ARRAY_BUFFER, vboP);
            gl.bufferData(gl.ARRAY_BUFFER, packed, gl.STATIC_DRAW);
            if (surfLocs.aProj >= 0) {
                gl.enableVertexAttribArray(surfLocs.aProj);
                gl.vertexAttribPointer(surfLocs.aProj, 2, gl.FLOAT, false, 0, 0);
            }
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, rec.ibo);
            gl.bindVertexArray(null);
            const pBytes = packed.byteLength;
            pe = { vao: vaoP, vbo: vboP, bytes: pBytes };
            rec.projMap.set(proj.vals, pe);
            rec.projBytes += pBytes;
            rec.gpuBytes += pBytes;
            meshGlTotalBytes += pBytes;
            while (rec.projMap.size > MAX_PROJ_ENTRIES_PER_MESH) {
                const oldKey = rec.projMap.keys().next().value;
                if (oldKey === proj.vals) break;
                const oldPe = rec.projMap.get(oldKey);
                rec.projMap.delete(oldKey);
                if (oldPe) {
                    try {
                        if (oldPe.vao) gl.deleteVertexArray(oldPe.vao);
                        if (oldPe.vbo) gl.deleteBuffer(oldPe.vbo);
                    } catch (_) {}
                    rec.projBytes = Math.max(0, rec.projBytes - oldPe.bytes);
                    rec.gpuBytes = Math.max(0, rec.gpuBytes - oldPe.bytes);
                    meshGlTotalBytes = Math.max(0, meshGlTotalBytes - oldPe.bytes);
                }
            }
            _evictMeshLru(gl, true, rec);
        }
        rec.activeVao = pe.vao;
    } else {
        rec.activeVao = rec.vao;
    }
    if ((surfState.style === 'wireframe' || surfState.style === 'mesh') && !rec.wireIbo && mesh.indices) {
        const wIdx = aux.buildQuadWireframeIndices(mesh.indices, mesh.vertexCount);
        rec.wireCount = wIdx.length;
        rec.wireIdxType = (wIdx instanceof Uint32Array) ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
        rec.wireIbo = aux.makeStaticVbo(gl, gl.ELEMENT_ARRAY_BUFFER, wIdx);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
        rec.wireBytes = wIdx.byteLength;
        rec.gpuBytes += rec.wireBytes;
        meshGlTotalBytes += rec.wireBytes;
    }
    return rec;
}

const _surfsCheckScratch = [];
const _clsCheckScratch = {
    useSurfPal: false, effectiveColorMode: 'solid', palSync: null,
    palTex: null, usePalAlpha: false, cm: null, fillOpacity: 1, translucent: false,
};

function hasAnySurface(renderer) {
    if (!renderer) return false;
    if (renderer._surfaceLayers && renderer._surfaceLayers.size > 0) {
        for (const st of renderer._surfaceLayers.values()) {
            if (st && st.enabled && st.mesh && st.mesh.triCount > 0) return true;
        }
        return false;
    }
    return !!(renderer._surfaceLayer && renderer._surfaceLayer.enabled
        && renderer._surfaceLayer.mesh && renderer._surfaceLayer.mesh.triCount > 0);
}

function collectSurfaces(renderer, out) {
    const list = out || [];
    if (out) list.length = 0;
    if (renderer && renderer._surfaceLayers && renderer._surfaceLayers.size > 0) {
        for (const st of renderer._surfaceLayers.values()) {
            if (st && st.enabled && st.mesh && st.mesh.triCount > 0) list.push(st);
        }
    } else if (renderer && renderer._surfaceLayer && renderer._surfaceLayer.enabled && renderer._surfaceLayer.mesh && renderer._surfaceLayer.mesh.triCount > 0) {
        list.push(renderer._surfaceLayer);
    }
    return list;
}

function classifySurface(gl, renderer, st, aux, shared, outCls) {
    const useSurfPal = st.colorMode === 'palette' || aux.surfPalHasAlpha(st);
    const effectiveColorMode = (st.colorMode === 'palette' && !st.palette) ? 'solid' : st.colorMode;
    const palSync = useSurfPal ? aux.syncSurfPaletteTex(gl, surfPalMap, renderer, st, aux.ownerKey) : null;
    const palTex = (effectiveColorMode === 'palette' || useSurfPal)
        ? (palSync ? palSync.tex : aux.syncSurfPaletteTex(gl, surfPalMap, renderer, st, aux.ownerKey).tex)
        : aux.syncResPaletteTex(gl, resPalMap, renderer);
    let hasCatState = false;
    if (st.categoryVisible) { for (const _ in st.categoryVisible) { hasCatState = true; break; } }
    if (!hasCatState && st.categoryOpacity) { for (const _ in st.categoryOpacity) { hasCatState = true; break; } }
    const usePalAlpha = !!palSync && (hasCatState || (effectiveColorMode === 'palette' && palSync.hasTranslucent));
    const cm = aux.syncColormapTex(gl, shared.cmapTexMap, st.colormap, !!st.reverse);
    const isWire = st.style === 'wireframe';
    const fillOpacity = st.style === 'mesh' ? Math.min(0.45, st.opacity * 0.45) : st.opacity;
    const translucent = !isWire && (
        fillOpacity < 0.995
        || st.style === 'fresnel' || st.style === 'glass' || st.style === 'silhouette' || st.style === 'mesh'
        || (effectiveColorMode === 'scalar' && !!st.scalarOpacity)
        || (effectiveColorMode === 'scalar' && cm.hasAlpha)
        || (!!palSync && palSync.hasTranslucent)
    );
    const res = outCls || {};
    res.useSurfPal = useSurfPal;
    res.effectiveColorMode = effectiveColorMode;
    res.palSync = palSync;
    res.palTex = palTex;
    res.usePalAlpha = usePalAlpha;
    res.cm = cm;
    res.fillOpacity = fillOpacity;
    res.translucent = translucent;
    return res;
}

function needsOffscreenTarget(gl, renderer, clipPlanes, aux, shared) {
    const surfs = collectSurfaces(renderer, _surfsCheckScratch);
    if (!surfs.length) return false;
    let hasPlanarClip = false;
    if (Array.isArray(clipPlanes)) {
        for (let i = 0; i < clipPlanes.length; i++) {
            if (clipPlanes[i] && clipPlanes[i].cap === 'planar') { hasPlanarClip = true; break; }
        }
    }
    let need = false;
    for (let i = 0; i < surfs.length; i++) {
        const st = surfs[i];
        if (st.style === 'wireframe') continue;
        if ((hasPlanarClip && st.clipCap === 'planar')
            || classifySurface(gl, renderer, st, aux, shared, _clsCheckScratch).translucent) {
            need = true;
            break;
        }
    }
    surfs.length = 0;
    _clsCheckScratch.palSync = null; _clsCheckScratch.palTex = null; _clsCheckScratch.cm = null;
    return need;
}

function _bindDepthProgFrameUniforms(gl, locs, mesh, params, aux, shared) {
    gl.uniformMatrix3fv(locs.uRot, false, aux.rotMat3ColMajor(params.rot, shared.rotBuf));
    gl.uniform3f(locs.uShift, mesh.centre[0] - params.centre[0], mesh.centre[1] - params.centre[1], mesh.centre[2] - params.centre[2]);
    gl.uniform2f(locs.uSize, params.w, params.h);
    gl.uniform2f(locs.uZRange, params.zRange[0], params.zRange[1]);
    gl.uniform1f(locs.uScale, params.scale);
    gl.uniform1f(locs.uPersp, params.persp ? 1 : 0);
    gl.uniform1f(locs.uFL, params.fl);
}

function _drawSurfaceWire(gl, rec, st, palTex, cm, shared) {
    if (!rec.wireIbo || !rec.wireCount) return;
    gl.bindVertexArray(rec.activeVao || rec.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, rec.wireIbo);
    try {
        gl.uniform1i(surfLocs.uWireOnly, 1);
        gl.uniform1f(surfLocs.uWireZBias, st.style === 'mesh' ? -0.0005 : 0.0);
        gl.uniform1i(surfLocs.uHasPeel, 0);
        gl.uniform1i(surfLocs.uZOnly, 0);
        const wireAlpha = st.wireframeAlpha !== null && st.wireframeAlpha !== undefined
            ? st.wireframeAlpha : (st.style === 'mesh' ? Math.max(0.45, st.opacity) : st.opacity);
        gl.uniform1f(surfLocs.uOpacity, wireAlpha);
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, cm.tex);
        gl.activeTexture(gl.TEXTURE6);
        gl.bindTexture(gl.TEXTURE_2D, palTex);
        shared.bindDummyDepthSamplers(gl, surfLocs);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        if (st.style === 'mesh' || wireAlpha < 0.995) {
            gl.depthMask(false);
            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        } else {
            gl.depthMask(true);
            gl.disable(gl.BLEND);
        }
        gl.drawElements(gl.LINES, rec.wireCount, rec.wireIdxType || rec.idxType, 0);
    } finally {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, rec.ibo);
        gl.uniform1f(surfLocs.uWireZBias, 0.0);
        gl.uniform1i(surfLocs.uWireOnly, 0);
        gl.bindVertexArray(null);
    }
}

function drawSurface(gl, renderer, params, bucket, st, forceWireOnly, preCls, aux, shared) {
    if (!st || !st.enabled || !st.mesh || !st.mesh.triCount) return;
    const mesh = st.mesh;
    const cls = preCls || classifySurface(gl, renderer, st, aux, shared);
    const { effectiveColorMode, palTex, usePalAlpha, cm, fillOpacity } = cls;
    const isWireOnly = !!(forceWireOnly || st.style === 'wireframe');
    const translucent = isWireOnly ? false : cls.translucent;
    const styleIdx = _surfStyleIndex(st.style);
    const so = st.scalarOpacity;
    const hasSlabClip = !!(params.clip && params.clip.near > params.clip.far);
    const nCpHint = aux.syncClipPlanesBuf(params.clipPlanes, shared.clipBuf);
    const hasAnyClip = hasSlabClip || nCpHint > 0;
    const hasScalarAlpha = (effectiveColorMode === 'scalar' && (!!so || cm.hasAlpha));
    const hasAlphaDiscard = !!(usePalAlpha || hasScalarAlpha);
    const needCap = !isWireOnly && !translucent && !!bucket && nCpHint > 0 && st.clipCap === 'planar';
    const needZ = !isWireOnly && translucent && !!bucket && !hasAlphaDiscard && !hasAnyClip;
    const needPeel = !isWireOnly && translucent && !!bucket && (styleIdx === 2) && !hasAlphaDiscard;
    _surfNeedScratch.main = true;
    _surfNeedScratch.z = needZ;
    _surfNeedScratch.peel = needPeel;
    _surfNeedScratch.cap = needCap;
    if (!ensurePrograms(shared.bridge, gl, aux, _surfNeedScratch)) return;
    const rec = _ensureMeshBuffers(gl, mesh, st, renderer, aux);
    const drawVao = rec.activeVao || rec.vao;

    gl.useProgram(progSurf);
    const nCp = aux.bindCommonFrameUniforms(gl, surfLocs, params, shared.rotBuf, shared.clipBuf);
    gl.uniform3f(surfLocs.uShift, mesh.centre[0] - params.centre[0], mesh.centre[1] - params.centre[1], mesh.centre[2] - params.centre[2]);
    gl.uniform1f(surfLocs.uWireZBias, 0.0);
    gl.uniform1i(surfLocs.uColorMode, _surfColorModeIndex(effectiveColorMode));
    gl.uniform1i(surfLocs.uSurfStyle, styleIdx);
    gl.uniform1i(surfLocs.uUsePalAlpha, usePalAlpha ? 1 : 0);
    gl.uniform1f(surfLocs.uOpacity, fillOpacity);
    gl.uniform1f(surfLocs.uValMin, st.vmin);
    gl.uniform1f(surfLocs.uValMax, st.vmax);
    gl.uniform3f(surfLocs.uSolidCol, st.solidColor[0], st.solidColor[1], st.solidColor[2]);

    aux.bindScalarAlphaUniforms(gl, surfLocs, so, st.vmin, st.vmax);
    const cCol = st.clipCapColor || [-1, -1, -1];
    gl.uniform3f(surfLocs.uCapCol, cCol[0], cCol[1], cCol[2]);
    gl.uniform1i(surfLocs.uCapMode, st.clipCap === false ? 0 : 1);

    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, cm.tex);
    gl.uniform1f(surfLocs.uCmapRev, cm.rev);

    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, palTex);

    if (isWireOnly) {
        _drawSurfaceWire(gl, rec, st, palTex, cm, shared);
        return;
    }

    const canCullBack = !!(mesh.closed && !hasAnyClip && !usePalAlpha && !hasScalarAlpha);

    if (!translucent || !bucket) {
        gl.bindVertexArray(drawVao);
        shared.bindDummyDepthSamplers(gl, surfLocs);
        gl.uniform1i(surfLocs.uHasPeel, 0);
        gl.uniform1i(surfLocs.uWireOnly, 0);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.colorMask(true, true, true, true);
        gl.uniform1i(surfLocs.uZOnly, 0);
        if (canCullBack) {
            gl.enable(gl.CULL_FACE);
            gl.cullFace(gl.BACK);
        } else {
            gl.disable(gl.CULL_FACE);
        }
        gl.drawElements(gl.TRIANGLES, rec.idxCount, rec.idxType, 0);
        gl.disable(gl.CULL_FACE);
        gl.bindVertexArray(null);
        if (bucket && nCp > 0 && st.clipCap === 'planar') {
            aux.drawPlanarClipCaps(gl, {
                progCap,
                capLocs,
                progSurf,
                surfLocs,
                unitDummyDepthTex: shared.unitDummyDepthTex,
                params,
                bucket,
                rec,
                vao: drawVao,
                st,
                palTex,
                bindDummyDepthSamplers: (g, u) => shared.bindDummyDepthSamplers(g, u ? surfLocs : null),
                clipBuf: shared.clipBuf,
                invalidateFbo: shared.invalidateFbo,
                recordFboPeak: shared.recordFboPeak,
            });
        }
        return;
    }

    const needsPeelBack = (styleIdx === 2);
    shared.ensurePeelFbos(gl, bucket, needsPeelBack);

    // Pass 1: copy existing scene depth -> bucket.frontFbo (when opaque depth exists) and write frontmost surface depth
    if (params._hasOpaqueDepth !== false) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, bucket.fbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, bucket.frontFbo);
        gl.blitFramebuffer(0, 0, params.w, params.h, 0, 0, params.w, params.h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.frontFbo);
    } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.frontFbo);
        gl.clearDepth(1.0);
        gl.depthMask(true);
        if (bucket.w > params.w || bucket.h > params.h) {
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(0, 0, params.w, params.h);
            gl.clear(gl.DEPTH_BUFFER_BIT);
            gl.disable(gl.SCISSOR_TEST);
        } else {
            gl.clear(gl.DEPTH_BUFFER_BIT);
        }
    }
    gl.viewport(0, 0, params.w, params.h);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.colorMask(false, false, false, false);
    if (canCullBack) {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
    } else {
        gl.disable(gl.CULL_FACE);
    }

    if (progSurfZ && surfZLocs && !hasAlphaDiscard && !hasAnyClip && _ensureVaoZ(gl, rec)) {
        gl.useProgram(progSurfZ);
        gl.bindVertexArray(rec.vaoZ);
        _bindDepthProgFrameUniforms(gl, surfZLocs, mesh, params, aux, shared);
        gl.drawElements(gl.TRIANGLES, rec.idxCount, rec.idxType, 0);
    } else {
        gl.bindVertexArray(drawVao);
        shared.bindDummyDepthSamplers(gl, surfLocs);
        gl.uniform1i(surfLocs.uHasPeel, 1);
        gl.uniform1i(surfLocs.uWireOnly, 0);
        gl.uniform1i(surfLocs.uZOnly, 1);
        gl.drawElements(gl.TRIANGLES, rec.idxCount, rec.idxType, 0);
    }

    // Pass 2: peel second surface depth layer behind dFront for styles reading back thickness
    if (needsPeelBack) {
        gl.disable(gl.CULL_FACE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.peelFbo);
        gl.viewport(0, 0, params.w, params.h);
        gl.clearDepth(1.0);
        gl.depthMask(true);
        if (bucket.w > params.w || bucket.h > params.h) {
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(0, 0, params.w, params.h);
            gl.clear(gl.DEPTH_BUFFER_BIT);
            gl.disable(gl.SCISSOR_TEST);
        } else {
            gl.clear(gl.DEPTH_BUFFER_BIT);
        }
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        if (progSurfPeel && surfPeelLocs && !hasAlphaDiscard && _ensureVaoZ(gl, rec)) {
            gl.useProgram(progSurfPeel);
            gl.bindVertexArray(rec.vaoZ);
            if (hasAnyClip) {
                aux.bindCommonFrameUniforms(gl, surfPeelLocs, params, shared.rotBuf, shared.clipBuf);
                gl.uniform3f(surfPeelLocs.uShift, mesh.centre[0] - params.centre[0], mesh.centre[1] - params.centre[1], mesh.centre[2] - params.centre[2]);
            } else {
                _bindDepthProgFrameUniforms(gl, surfPeelLocs, mesh, params, aux, shared);
            }
            gl.uniform1i(surfPeelLocs.uHasClip, hasAnyClip ? 1 : 0);
            gl.activeTexture(gl.TEXTURE7);
            gl.bindTexture(gl.TEXTURE_2D, bucket.frontDepthTex);
            gl.activeTexture(gl.TEXTURE0);
            gl.drawElements(gl.TRIANGLES, rec.idxCount, rec.idxType, 0);
        } else {
            gl.useProgram(progSurf);
            gl.bindVertexArray(drawVao);
            gl.activeTexture(gl.TEXTURE7);
            gl.bindTexture(gl.TEXTURE_2D, bucket.frontDepthTex);
            gl.activeTexture(gl.TEXTURE8);
            gl.bindTexture(gl.TEXTURE_2D, shared.unitDummyDepthTex);
            gl.activeTexture(gl.TEXTURE0);
            gl.uniform1i(surfLocs.uHasPeel, 1);
            gl.uniform1i(surfLocs.uWireOnly, 0);
            gl.uniform1i(surfLocs.uZOnly, 2);
            gl.drawElements(gl.TRIANGLES, rec.idxCount, rec.idxType, 0);
        }
    }

    // Pass 3: shade front shell with Beer-Lambert thickness + Fresnel + enclosure AO
    gl.useProgram(progSurf);
    gl.bindVertexArray(drawVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.fbo);
    gl.viewport(0, 0, params.w, params.h);
    gl.colorMask(true, true, true, true);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (canCullBack) {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
    } else {
        gl.disable(gl.CULL_FACE);
    }
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, bucket.frontDepthTex);
    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, needsPeelBack ? bucket.peelDepthTex : shared.unitDummyDepthTex);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(surfLocs.uHasPeel, 1);
    gl.uniform1i(surfLocs.uWireOnly, 0);
    gl.uniform1i(surfLocs.uZOnly, 0);
    gl.drawElements(gl.TRIANGLES, rec.idxCount, rec.idxType, 0);
    gl.disable(gl.CULL_FACE);
    shared.bindDummyDepthSamplers(gl, null);
    gl.bindVertexArray(null);
    if (typeof shared.invalidateFbo === 'function') {
        if (bucket.frontFbo) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.frontFbo);
            shared.invalidateFbo(gl, gl.FRAMEBUFFER, bucket.frontDummyCol ? [gl.DEPTH_ATTACHMENT, gl.COLOR_ATTACHMENT0] : [gl.DEPTH_ATTACHMENT]);
        }
        if (needsPeelBack && bucket.peelFbo) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.peelFbo);
            shared.invalidateFbo(gl, gl.FRAMEBUFFER, bucket.peelDummyCol ? [gl.DEPTH_ATTACHMENT, gl.COLOR_ATTACHMENT0] : [gl.DEPTH_ATTACHMENT]);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, bucket.fbo);
    }
    if (st.style === 'mesh') {
        _drawSurfaceWire(gl, rec, st, palTex, cm, shared);
    }
    gl.depthMask(true);
}

function extentForSurfaces(renderer, cx, cy, cz) {
    let maxR = 0;
    const surfs = collectSurfaces(renderer, _surfsCheckScratch);
    for (let i = 0; i < surfs.length; i++) {
        const st = surfs[i];
        const mc = st.mesh.centre;
        if (mc && Number.isFinite(mc[0]) && Number.isFinite(mc[1]) && Number.isFinite(mc[2])) {
            const mr = Number.isFinite(st.mesh.radius) ? st.mesh.radius : 0;
            const d = Math.hypot(mc[0] - cx, mc[1] - cy, mc[2] - cz) + mr;
            if (Number.isFinite(d) && d > maxR) maxR = d;
        }
    }
    surfs.length = 0;
    return maxR;
}

function releaseSurface(gl, canDel, renderer, id, aux) {
    const relId = id || 'default';
    const pk = aux.ownerKey(renderer, relId);
    const sp = surfPalMap.get(pk);
    if (sp) {
        if (canDel && sp.tex) try { gl.deleteTexture(sp.tex); } catch (_) {}
        surfPalMap.delete(pk);
    }
    const keepMeshes = new Set();
    if (renderer) {
        if (renderer._surfaceLayers) {
            for (const [lid, st] of renderer._surfaceLayers.entries()) {
                if (lid !== relId && st && st.mesh) keepMeshes.add(st.mesh);
            }
        }
        if (relId !== 'default' && renderer._surfaceLayer && renderer._surfaceLayer.mesh) {
            keepMeshes.add(renderer._surfaceLayer.mesh);
        }
    }
    for (let i = meshGlLru.length - 1; i >= 0; i--) {
        const rec = meshGlLru[i];
        if (rec && rec.owners && rec.owners.has(renderer) && !keepMeshes.has(rec.mesh)) {
            rec.owners.delete(renderer);
            if (rec.owners.size === 0) {
                meshGlMap.delete(rec.mesh);
                if (canDel) _deleteMeshRec(gl, rec);
                else {
                    meshGlTotalBytes = Math.max(0, meshGlTotalBytes - (rec.gpuBytes | 0));
                    rec.gpuBytes = 0;
                    if (rec.projMap) rec.projMap.clear();
                }
                meshGlLru.splice(i, 1);
            }
        }
    }
}

function releaseOwner(gl, canDel, renderer) {
    const pr = resPalMap.get(renderer);
    if (pr) {
        if (canDel && pr.tex) try { gl.deleteTexture(pr.tex); } catch (_) {}
        resPalMap.delete(renderer);
    }
    for (const [k, sp] of Array.from(surfPalMap.entries())) {
        if (sp && sp.owner === renderer) {
            if (canDel && sp.tex) try { gl.deleteTexture(sp.tex); } catch (_) {}
            surfPalMap.delete(k);
        }
    }
    for (let i = meshGlLru.length - 1; i >= 0; i--) {
        const rec = meshGlLru[i];
        if (rec && rec.owners && rec.owners.has(renderer)) {
            rec.owners.delete(renderer);
            if (rec.owners.size === 0) {
                meshGlMap.delete(rec.mesh);
                if (canDel) _deleteMeshRec(gl, rec);
                else {
                    meshGlTotalBytes = Math.max(0, meshGlTotalBytes - (rec.gpuBytes | 0));
                    rec.gpuBytes = 0;
                    if (rec.projMap) rec.projMap.clear();
                }
                meshGlLru.splice(i, 1);
            }
        }
    }
}

function releaseUnusedMeshes(gl, canDel, renderer) {
    if (!renderer) return;
    const keepMeshes = new Set();
    if (renderer._surfaceLayers) {
        for (const st of renderer._surfaceLayers.values()) {
            if (st && st.mesh) keepMeshes.add(st.mesh);
        }
    }
    if (renderer._surfaceLayer && renderer._surfaceLayer.mesh) {
        keepMeshes.add(renderer._surfaceLayer.mesh);
    }
    for (let i = meshGlLru.length - 1; i >= 0; i--) {
        const rec = meshGlLru[i];
        if (rec && rec.owners && rec.owners.has(renderer) && !keepMeshes.has(rec.mesh)) {
            rec.owners.delete(renderer);
        }
    }
    _evictMeshLru(gl, canDel, null);
}

function resetGL(gl, canDel) {
    if (canDel) {
        if (progSurf) try { gl.deleteProgram(progSurf); } catch (_) {}
        if (progSurfZ) try { gl.deleteProgram(progSurfZ); } catch (_) {}
        if (progSurfPeel) try { gl.deleteProgram(progSurfPeel); } catch (_) {}
        if (progCap) try { gl.deleteProgram(progCap); } catch (_) {}
        for (const rec of meshGlLru) _deleteMeshRec(gl, rec);
        for (const p of resPalMap.values()) { if (p.tex) try { gl.deleteTexture(p.tex); } catch (_) {} }
        for (const p of surfPalMap.values()) { if (p.tex) try { gl.deleteTexture(p.tex); } catch (_) {} }
    }
    progSurf = null; progSurfZ = null; progSurfPeel = null; progCap = null; progsFailed = false;
    surfLocs = null; surfZLocs = null; surfPeelLocs = null; capLocs = null;
    _projPackScratch = null;
    meshGlMap = new WeakMap();
    meshGlLru.length = 0;
    meshGlTotalBytes = 0;
    surfCycleId = 1;
    surfCycleRenderers.clear();
    resPalMap.clear();
    surfPalMap.clear();
}

function isEmpty() {
    return resPalMap.size === 0 && surfPalMap.size === 0 && meshGlLru.length === 0;
}

function stats() {
    return {
        surfacePalCount: surfPalMap.size,
        meshLruCount: meshGlLru.length,
        meshGlBytes: meshGlTotalBytes,
    };
}

window.py2dmolLayerSurface = {
    ensurePrograms,
    hasAnySurface,
    collectSurfaces,
    classifySurface,
    needsOffscreenTarget,
    drawSurface,
    extentForSurfaces,
    releaseSurface,
    releaseUnusedMeshes,
    releaseOwner,
    resetGL,
    isEmpty,
    stats,
};
})();
