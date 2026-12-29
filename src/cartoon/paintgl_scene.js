// ============================================================================
// src/cartoon/paintgl_scene.js
// -----------------------------
// AI Context: CAMERA, UNPROJECT, PAPER/VIS TEXTURES, PALETTE & CLIP HELPERS
// Extracted from src/cartoon/paintgl.js via the shared _h host-bridge factory.
// ============================================================================
(function () {
'use strict';

window.py2dmolPaintGLScene = function (_h) {

function unproject(p, scale) {
    // z survives projection untouched, so the perspective factor that scaled x
    // and y is recoverable from it and divides straight back out. Under ortho
    // pe is 1 and this is the old expression exactly.
    //
    // The centre is the CAPTURE viewport's, not the canvas's - the prims were
    // projected about the middle of the wide one.
    const z = p[2];
    const fl = _h.focalLength();
    const pe = _h.isPersp() ? fl / Math.max(0.1, fl - z) : 1;
    const k = scale * pe;
    return [(p[0] - _h.capW / 2) / k, (_h.capH / 2 - p[1]) / k, z];
}

function rotateView(dx, dy) {
    if (dy !== 0) _h.viewRot = _h.matMul(_h.glRotX(dy * 0.01), _h.viewRot);
    if (dx !== 0) _h.viewRot = _h.matMul(_h.glRotY(dx * 0.01), _h.viewRot);
}

function setViewYawPitch(yawDeg, pitchDeg2) { _h.viewRot = _h.rotYawPitch(yawDeg, pitchDeg2); }

function setFocalLength(v) {
    _h.flOverride = (typeof v === 'number' && isFinite(v) && v > 0) ? v : 0;
}

function focalLength() {
    if (_h.flOverride) return _h.flOverride;
    const o = Math.max(0, Math.min(1, _h.orthoAmount()));
    return _h.sceneStdDev * _h.STD_DEV_MULT
        * (_h.PERSPECTIVE_MIN_MULT + (_h.PERSPECTIVE_MAX_MULT - _h.PERSPECTIVE_MIN_MULT) * o);
}

function orthoAmount() { return _h.orthoVal; }

function viewVecAt(v) {
    if (!_h.isPersp()) return [0, 0, 1];
    const d = [-v[0], -v[1], _h.focalLength() - v[2]];
    const m = _h.len3(d[0], d[1], d[2]) || 1;
    return [d[0] / m, d[1] / m, d[2] / m];
}

function noteDragVelocity(dx, dy, dtMs) {
    if (!(dtMs > 0)) return;
    _h.spinX = _h.spinX * (1 - _h.SPIN_SMOOTH) + ((dx / dtMs) * 20) * _h.SPIN_SMOOTH;
    _h.spinY = _h.spinY * (1 - _h.SPIN_SMOOTH) + ((dy / dtMs) * 20) * _h.SPIN_SMOOTH;
}

function stopInertia() {
    _h.spinX = 0;
    _h.spinY = 0;
    if (_h.spinRAF) cancelAnimationFrame(_h.spinRAF);
    _h.spinRAF = 0;
}

function inertiaStep(draw) {
    let moved = false;
    if (Math.abs(_h.spinX) > _h.SPIN_STOP) {
        _h.viewRot = _h.matMul(_h.glRotY(_h.spinX * _h.SPIN_STEP), _h.viewRot);
        _h.spinX *= _h.SPIN_DAMP;
        moved = true;
    } else _h.spinX = 0;
    if (Math.abs(_h.spinY) > _h.SPIN_STOP) {
        _h.viewRot = _h.matMul(_h.glRotX(_h.spinY * _h.SPIN_STEP), _h.viewRot);
        _h.spinY *= _h.SPIN_DAMP;
        moved = true;
    } else _h.spinY = 0;
    if (!moved) return false;
    const cost = draw();
    // Bow out of a throw this machine cannot carry smoothly.
    if (typeof cost === 'number' && cost > _h.SPIN_BUDGET_MS) { _h.stopInertia(); return false; }
    return true;
}

function startInertia(draw) {
    if (_h.spinRAF) cancelAnimationFrame(_h.spinRAF);
    const step = () => {
        _h.spinRAF = 0;
        if (_h.inertiaStep(draw)) _h.spinRAF = requestAnimationFrame(step);
    };
    _h.spinRAF = requestAnimationFrame(step);
}

function ensurePaperTexture() {
    if (_h.paperTex) return _h.paperTex;
    _h.paperTex = _h.gl.createTexture();
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.paperTex);
    const C = window.py2dmolCartoon;
    const tile = (C && C.paperTile) ? C.paperTile(_h.paperCache) : null;
    _h.gl.pixelStorei(_h.gl.UNPACK_ALIGNMENT, 4);
    if (tile) {
        _h.gl.texImage2D(_h.gl.TEXTURE_2D, 0, _h.gl.RGBA, _h.gl.RGBA, _h.gl.UNSIGNED_BYTE, tile);
    } else {
        _h.gl.texImage2D(_h.gl.TEXTURE_2D, 0, _h.gl.RGBA, 1, 1, 0, _h.gl.RGBA,
            _h.gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    }
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_S, _h.gl.REPEAT);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_T, _h.gl.REPEAT);
    // GRAIN_SCALE is 0.4, so the tile is MINIFIED - 128 texels into 51 pixels.
    // Point sampling that is aliasing, and aliasing on a noise texture shimmers
    // under rotation, which is the one thing paper must not do. The 2D path
    // gets the same filtering free from the browser's pattern minification.
    // ...and NOT by mipmapping it. That was the first attempt and it deletes the
    // effect: the tooth is a ~3 px cluster on a 128 px tile, which GRAIN_SCALE
    // 0.4 lands at about 1.2 screen pixels, so the mip the GPU picks averages
    // exactly the octave the paper is made of. What survives is the tile's MEAN,
    // 232/255, applied uniformly - a flat 5% darkening over the whole drawing
    // and no grain at all, which is precisely how it looked.
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MIN_FILTER, _h.gl.LINEAR);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MAG_FILTER, _h.gl.LINEAR);
    return _h.paperTex;
}

function bindPaper(prg, cv, amount) {
    const C = window.py2dmolCartoon;
    const K = (C && C.PENCIL) || { STRENGTH: 0.54, GRAIN_SCALE: 0.4 };
    const cl = _h.getCommonULocs(prg);
    const pAmt = Math.max(0, Math.min(1, amount || 0)) * K.STRENGTH;
    _h.setU1f(prg, 20, cl.uPencil, pAmt);
    if (!_h.paperTex || _h.boundPaperTex !== _h.paperTex) {
        _h.gl.activeTexture(_h.gl.TEXTURE2);
        const pt = _h.ensurePaperTexture();
        _h.boundPaperTex = pt;
        _h.gl.bindTexture(_h.gl.TEXTURE_2D, pt);
        _h.gl.activeTexture(_h.gl.TEXTURE0);
    }
    _h.setU1i(prg, 16, cl.uPaperTex, 2);
    _h.setU2f(prg, 17, cl.uPaperSize, _h.activeW || cv.width, _h.activeH || cv.height);
    _h.setU1f(prg, 19, cl.uGrainK, K.GRAIN_SCALE);
}

function makeDefaultVisData(texels, cover = 255) {
    const out = new Uint8Array(texels * 2);
    for (let i = 0; i < texels; i++) out[i * 2] = cover;
    out._hasPartialFade = (cover > 0 && cover < 255);
    return out;
}

function visHasPartialFade() {
    return !!(_h.visData && !_h.visData._isDefaultSolid && _h.visData._hasPartialFade);
}

function canUseCleanCartoon(wantAO) {
    return _h.softwareGL && !wantAO && _h.clipPlaneCount <= 0 && _h.clipNear <= _h.clipFar && !_h.visHasPartialFade();
}

function initVisTexStorageFor(tex, w, h, data) {
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, tex);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MIN_FILTER, _h.gl.NEAREST);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MAG_FILTER, _h.gl.NEAREST);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_S, _h.gl.CLAMP_TO_EDGE);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_T, _h.gl.CLAMP_TO_EDGE);
    _h.gl.pixelStorei(_h.gl.UNPACK_ALIGNMENT, 1);
    _h.gl.texImage2D(_h.gl.TEXTURE_2D, 0, _h.gl.RG8, w, h, 0, _h.gl.RG, _h.gl.UNSIGNED_BYTE, data);
}

function ensureDefaultSolidVisTex() {
    if (!_h.gl) return null;
    if (_h.defaultSolidVisTex && _h.isLiveGL(_h.defaultSolidVisTex) && _h.defaultSolidVisData) {
        return _h.defaultSolidVisTex;
    }
    _h.defaultSolidVisData = new Uint8Array([255, 0]);
    _h.defaultSolidVisData._isDefaultSolid = true;
    _h.defaultSolidVisData._hasPartialFade = false;
    _h.defaultSolidVisTex = _h.trackGL(_h.gl.createTexture());
    _h.initVisTexStorageFor(_h.defaultSolidVisTex, 1, 1, _h.defaultSolidVisData);
    return _h.defaultSolidVisTex;
}

function ensureVisTexture(n) {
    if (_h._deferVisAllocToApply || !_h.gl) return;
    const w = Math.min(4096, Math.max(1, n));
    const h = Math.ceil(n / w) || 1;
    if (_h.standaloneVisTex && _h.isLiveGL(_h.standaloneVisTex) && _h.standaloneVisW === w && _h.standaloneVisH === h && _h.standaloneVisData) {
        _h.visTex = _h.standaloneVisTex; _h.visW = w; _h.visH = h; _h.visData = _h.standaloneVisData;
        return;
    }
    _h.standaloneVisW = w; _h.standaloneVisH = h;
    _h.standaloneVisData = _h.makeDefaultVisData(w * h, 255);
    _h.standaloneVisData._isDefaultSolid = true;
    if (!_h.standaloneVisTex || !_h.isLiveGL(_h.standaloneVisTex)) _h.standaloneVisTex = _h.trackGL(_h.gl.createTexture());
    _h.initVisTexStorageFor(_h.standaloneVisTex, w, h, _h.standaloneVisData);
    _h.visTex = _h.standaloneVisTex; _h.visW = w; _h.visH = h; _h.visData = _h.standaloneVisData;
    _h.visStamp = ''; _h.visStateStamp = '';
}

function ensureWritableStandaloneVis() {
    if (!_h.gl) return false;
    if (_h.standaloneVisTex && _h.isLiveGL(_h.standaloneVisTex) && _h.standaloneVisData && _h.visTex === _h.standaloneVisTex) {
        return true;
    }
    const nRaw = (_h.resMap && _h.resMap.nBase) || (_h.visW * _h.visH) || 1;
    const w = Math.min(4096, Math.max(1, nRaw));
    const h = Math.ceil(nRaw / w) || 1;
    const prevData = _h.visData;
    _h.standaloneVisW = w; _h.standaloneVisH = h;
    if (prevData && !prevData._isDefaultSolid && prevData.length === w * h * 2) {
        _h.standaloneVisData = new Uint8Array(prevData);
        _h.standaloneVisData._hasPartialFade = !!prevData._hasPartialFade;
    } else {
        _h.standaloneVisData = _h.makeDefaultVisData(w * h, 255);
    }
    _h.standaloneVisData._isDefaultSolid = false;
    if (!_h.standaloneVisTex || !_h.isLiveGL(_h.standaloneVisTex)) _h.standaloneVisTex = _h.trackGL(_h.gl.createTexture());
    _h.initVisTexStorageFor(_h.standaloneVisTex, w, h, _h.standaloneVisData);
    _h.visTex = _h.standaloneVisTex; _h.visW = w; _h.visH = h; _h.visData = _h.standaloneVisData;
    return true;
}

function setResidueVisible(idx, on) {
    _h.setResidueCover(idx, on ? 255 : 0);
}

function setResidueOpacity(idx, alpha) {
    const a = Math.max(0, Math.min(1, +alpha));
    _h.setResidueCover(idx, Math.round(a * 255));
}

function setResidueCover(idx, v) {
    if (!_h.ensureWritableStandaloneVis()) return;
    const texels = _h.visData ? (_h.visData.length >> 1) : 0;
    if (!_h.visData || idx < 0 || idx >= texels) return;
    if (_h.visData[idx * 2] === v) return;
    _h.visData._isDefaultSolid = false;
    _h.visData[idx * 2] = v;
    if (v > 0 && v < 255) {
        _h.visData._hasPartialFade = true;
    } else if (_h.visData._hasPartialFade) {
        let partial = false;
        for (let i = 0; i < texels; i++) {
            const c = _h.visData[i * 2];
            if (c > 0 && c < 255) { partial = true; break; }
        }
        _h.visData._hasPartialFade = partial;
    }
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.visTex);
    _h.gl.pixelStorei(_h.gl.UNPACK_ALIGNMENT, 1);
    _h.gl.texSubImage2D(_h.gl.TEXTURE_2D, 0, idx % _h.visW, Math.floor(idx / _h.visW), 1, 1,
        _h.gl.RG, _h.gl.UNSIGNED_BYTE, _h.visData.subarray(idx * 2, idx * 2 + 2));
}

function setAllResiduesVisible(on) {
    _h.setAllResiduesCover(on ? 255 : 0);
}

function setAllResiduesOpacity(alpha) {
    _h.setAllResiduesCover(Math.round(Math.max(0, Math.min(1, +alpha)) * 255));
}

function setAllResiduesCover(v) {
    if (!_h.ensureWritableStandaloneVis() || !_h.visData) return;
    _h.visData._isDefaultSolid = false;
    _h.visData._hasPartialFade = (v > 0 && v < 255);
    const texels = _h.visData.length >> 1;
    for (let i = 0; i < texels; i++) _h.visData[i * 2] = v;
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.visTex);
    _h.gl.pixelStorei(_h.gl.UNPACK_ALIGNMENT, 1);
    _h.gl.texSubImage2D(_h.gl.TEXTURE_2D, 0, 0, 0, _h.visW, _h.visH, _h.gl.RG, _h.gl.UNSIGNED_BYTE, _h.visData);
}

function getOrAllocRendererVisSlot(renderer, w, h) {
    let slot = _h.rendererVisSlots.get(renderer);
    let created = false;
    if (!slot || !_h.isLiveGL(slot.tex) || slot.w !== w || slot.h !== h) {
        if (slot && slot.tex && _h.isLiveGL(slot.tex)) _h.dropGLTex(slot.tex);
        const tex = _h.trackGL(_h.gl.createTexture());
        const data = _h.makeDefaultVisData(w * h, 255);
        _h.initVisTexStorageFor(tex, w, h, data);
        if (!slot) {
            slot = {
                tex, data, w, h, ver: -1, sVer: -1, mapSz: -1, obj: '', nRaw: 0,
                shownRef: null, shownSize: -1, layoutSig: '', countedEpoch: -1,
            };
            _h.rendererVisSlots.set(renderer, slot);
        } else {
            if (_h.visSlotRegistry) _h.visSlotRegistry.unregister(slot);
            slot.tex = tex; slot.data = data; slot.w = w; slot.h = h;
            slot.ver = -1; slot.sVer = -1; slot.mapSz = -1; slot.obj = ''; slot.nRaw = 0;
            slot.shownRef = null; slot.shownSize = -1; slot.layoutSig = '';
        }
        if (slot.countedEpoch !== _h.glEpoch) {
            _h.visSlotCount++;
            slot.countedEpoch = _h.glEpoch;
        }
        if (_h.visSlotRegistry) _h.visSlotRegistry.register(renderer, { tex, epoch: _h.glEpoch }, slot);
        created = true;
    }
    return { slot, created };
}

function writeRendererVisSlot(slot, hs, map, useState) {
    const data = slot.data;
    const texels = data.length >> 1;
    const dimUnmarked = !!(useState && hs.dimUnmarked);
    const dimCover = (useState && typeof hs.dimCover === 'number')
        ? Math.round(Math.max(0, Math.min(1, hs.dimCover)) * 255)
        : 255;
    const baseCover = dimUnmarked ? dimCover : 255;
    const baseState = dimUnmarked ? 1 : 0;
    for (let i = 0; i < texels; i++) {
        data[i * 2] = baseCover;
        data[i * 2 + 1] = baseState;
    }
    if (map && map.size) {
        for (const [idx, a] of map) {
            if (idx >= 0 && idx < texels) {
                data[idx * 2] = Math.round(Math.max(0, Math.min(1, +a)) * 255);
            }
        }
    }
    if (useState) {
        if (hs.dimmed) {
            for (const idx of hs.dimmed) {
                if (idx >= 0 && idx < texels) {
                    data[idx * 2 + 1] |= 1;
                    if (typeof hs.dimCover === 'number' && (!map || !map.has(idx))) {
                        data[idx * 2] = dimCover;
                    }
                }
            }
        }
        if (hs.selected) {
            for (const idx of hs.selected) {
                if (idx >= 0 && idx < texels) {
                    data[idx * 2 + 1] = (data[idx * 2 + 1] & ~1) | 2;
                    if (!map || !map.has(idx)) data[idx * 2] = 255;
                }
            }
        }
        if (hs.hovered) {
            for (const idx of hs.hovered) {
                if (idx >= 0 && idx < texels) {
                    data[idx * 2 + 1] = (data[idx * 2 + 1] & ~1) | 4;
                    if (!map || !map.has(idx)) data[idx * 2] = 255;
                }
            }
        }
        _h.visStateUploads++;
    }
    let partialFade = false;
    for (let i = 0; i < texels; i++) {
        const cvByte = data[i * 2];
        if (cvByte > 0 && cvByte < 255) { partialFade = true; break; }
    }
    data._isDefaultSolid = false;
    data._hasPartialFade = partialFade;
    _h.gl.activeTexture(_h.gl.TEXTURE0);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, slot.tex);
    _h.gl.pixelStorei(_h.gl.UNPACK_ALIGNMENT, 1);
    _h.gl.texSubImage2D(_h.gl.TEXTURE_2D, 0, 0, 0, slot.w, slot.h, _h.gl.RG, _h.gl.UNSIGNED_BYTE, data);
}

function applyResidueOpacity(renderer, nBaseHint) {
    if (!_h.gl) return;
    const ver = (renderer && renderer._opacityVersion) || 0;
    const sVer = (renderer && renderer._highlightStateVersion) || 0;
    const hs = (renderer && renderer._highlightState) || null;
    const map = (renderer && typeof renderer.drawnOpacity === 'function')
        ? renderer.drawnOpacity() : null;
    const mapSz = map ? map.size : 0;
    const useState = !!(hs && (hs.dimUnmarked || hs.dimmed || hs.selected || hs.hovered));
    if (!renderer) {
        if (_h.visData && _h.visData._isDefaultSolid && ver === 0 && mapSz === 0 && !useState) return;
        return;
    }
    if (mapSz === 0 && !useState) {
        const defTex = _h.ensureDefaultSolidVisTex();
        _h.visTex = defTex;
        _h.visW = 1;
        _h.visH = 1;
        _h.visData = _h.defaultSolidVisData;
        return;
    }
    const nRaw = nBaseHint || (_h.resMap && _h.resMap.nBase) || (renderer.coords ? renderer.coords.length : 1) || 1;
    const w = Math.min(4096, Math.max(1, nRaw));
    const h = Math.ceil(nRaw / w) || 1;
    const obj = renderer.currentObjectName || '';
    const shownRef = renderer.shownObjects || null;
    const shownSize = shownRef ? shownRef.size : -1;
    const ms = renderer.multiState;
    let layoutSig = '';
    if (ms && ms.enabled && Array.isArray(ms.sourceOffsets) && ms.sourceOffsets.length > 0) {
        const sn = ms.sourceNames;
        const so = ms.sourceOffsets;
        for (let i = 0; i < so.length; i++) {
            layoutSig += (i ? '|' : '') + (sn && sn[i] !== undefined ? sn[i] : '') + ':' + so[i];
        }
    }
    const { slot, created } = _h.getOrAllocRendererVisSlot(renderer, w, h);
    if (created || slot.ver !== ver || slot.sVer !== sVer || slot.mapSz !== mapSz
        || slot.obj !== obj || slot.nRaw !== nRaw || slot.shownRef !== shownRef
        || slot.shownSize !== shownSize || slot.layoutSig !== layoutSig) {
        _h.writeRendererVisSlot(slot, hs, map, useState);
        slot.ver = ver;
        slot.sVer = sVer;
        slot.mapSz = mapSz;
        slot.obj = obj;
        slot.nRaw = nRaw;
        slot.shownRef = shownRef;
        slot.shownSize = shownSize;
        slot.layoutSig = layoutSig;
        _h.visStamp = 'v';
        _h.visStateStamp = 's';
    }
    _h.visTex = slot.tex;
    _h.visW = slot.w;
    _h.visH = slot.h;
    _h.visData = slot.data;
}

function uploadStateUniforms(prg, renderer, norm255) {
    const cl = _h.getCommonULocs(prg);
    const hs = renderer && renderer._highlightState;
    const on = !!(hs && (hs.dimUnmarked || hs.dimmed || hs.selected || hs.hovered));
    _h.setU1f(prg, 3, cl.uStateOn, on ? 1 : 0);
    if (!on) return;
    const k = norm255 ? 1 / 255 : 1;
    const hv = hs.hoverColor || [245, 194, 66, 0.92];
    const sv = hs.selectColor || [96, 178, 255, 0.85];
    const dv = hs.dimColor || [120, 128, 142, 0.52];
    _h.setU4f(prg, 4, cl.uHoverTint,
        hv[0] * k, hv[1] * k, hv[2] * k, typeof hv[3] === 'number' ? hv[3] : 0.92);
    _h.setU4f(prg, 8, cl.uSelectTint,
        sv[0] * k, sv[1] * k, sv[2] * k, typeof sv[3] === 'number' ? sv[3] : 0.85);
    _h.setU4f(prg, 12, cl.uDimTint,
        dv[0] * k, dv[1] * k, dv[2] * k, typeof dv[3] === 'number' ? dv[3] : 0.52);
}

function setPalette(cols) {
    if (!_h.gl || !cols) return;
    _h.activeCacheEntry = null;
    const n = cols.length;
    const need = n * 3;
    const w = Math.min(4096, Math.max(1, need));
    const h = Math.ceil(need / w) || 1;
    const byteLen = w * h * 4;
    if (!_h.palScratch || _h.palScratch.length < byteLen) {
        _h.palScratch = new Uint8Array(byteLen);
    }
    const data = _h.palScratch.subarray(0, byteLen);
    data.fill(0);
    const put = (i, c) => {
        if (!c) return;
        data[i * 4] = c.r; data[i * 4 + 1] = c.g; data[i * 4 + 2] = c.b; data[i * 4 + 3] = 255;
    };
    const halves = cols.halves || null;
    for (let i = 0; i < n; i++) {
        put(i * 3, cols[i]);
        const hv = halves && halves[i];
        // absent halves fall back to the segment's own colour, so a face that
        // asks for one always reads something sensible
        put(i * 3 + 1, (hv && hv.a) || cols[i]);
        put(i * 3 + 2, (hv && hv.b) || cols[i]);
    }
    // Copy-on-write: never overwrite a palette texture still referenced by a cached mesh.
    if (_h.palTex && _h.isCachedHandle('glPalTex', _h.palTex)) {
        _h.palTex = _h.trackGL(_h.gl.createTexture());
        _h.palW = 0; _h.palH = 0;
    }
    _h.gl.activeTexture(_h.gl.TEXTURE1);
    _h.gl.bindTexture(_h.gl.TEXTURE_2D, _h.palTex || (_h.palTex = _h.trackGL(_h.gl.createTexture())));
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MIN_FILTER, _h.gl.NEAREST);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_MAG_FILTER, _h.gl.NEAREST);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_S, _h.gl.CLAMP_TO_EDGE);
    _h.gl.texParameteri(_h.gl.TEXTURE_2D, _h.gl.TEXTURE_WRAP_T, _h.gl.CLAMP_TO_EDGE);
    _h.gl.pixelStorei(_h.gl.UNPACK_ALIGNMENT, 1);
    if (_h.palW !== w || _h.palH !== h) {
        _h.palW = w; _h.palH = h;
        _h.gl.texImage2D(_h.gl.TEXTURE_2D, 0, _h.gl.RGBA8, w, h, 0, _h.gl.RGBA, _h.gl.UNSIGNED_BYTE, data);
    } else {
        _h.gl.texSubImage2D(_h.gl.TEXTURE_2D, 0, 0, 0, w, h, _h.gl.RGBA, _h.gl.UNSIGNED_BYTE, data);
    }
    _h.gl.activeTexture(_h.gl.TEXTURE0);
}

function setVisible(o) {
    if (o.ribbon !== undefined) _h.showRibbon = !!o.ribbon;
    if (o.sticks !== undefined) _h.showSticks = !!o.sticks;
}

function modelCenterInto(renderer, out) {
    const o = (renderer && renderer.objectsData && renderer.objectsData[renderer.currentObjectName]);
    if (o && o.center && o.center.length >= 3) {
        out[0] = o.center[0]; out[1] = o.center[1]; out[2] = o.center[2];
        return out;
    }
    if (renderer && renderer._computeViewCentre) {
        const c = renderer._computeViewCentre(o);
        if (c) { out[0] = c.x; out[1] = c.y; out[2] = c.z; return out; }
    }
    out[0] = 0; out[1] = 0; out[2] = 0;
    return out;
}

function modelCenterOf(renderer) {
    const a = [0, 0, 0];
    return _h.modelCenterInto(renderer, a);
}

function setViewTransform(mul, shift) {
    _h.viewScaleMul = (typeof mul === 'number' && isFinite(mul) && mul > 0) ? mul : 1;
    if (shift) {
        _h._viewShiftScratch[0] = shift[0];
        _h._viewShiftScratch[1] = shift[1];
        _h._viewShiftScratch[2] = shift[2];
    } else {
        _h._viewShiftScratch[0] = 0; _h._viewShiftScratch[1] = 0; _h._viewShiftScratch[2] = 0;
    }
    _h.viewShift = _h._viewShiftScratch;
}

function setClipSlab(near, far, fade) {
    _h.clipNear = (typeof near === 'number' && isFinite(near)) ? near : 0;
    _h.clipFar = (typeof far === 'number' && isFinite(far)) ? far : 0;
    _h.clipFade = (typeof fade === 'number' && isFinite(fade) && fade > 0) ? fade : 0;
}

function setClipPlanes(planesView) {
    if (!Array.isArray(planesView) || !planesView.length) {
        _h.clipPlaneCount = 0;
        _h.clipPlanesMeta.length = 0;
        return;
    }
    const n = Math.min(4, planesView.length);
    _h.clipPlaneCount = n;
    _h.clipPlanesArr.fill(0);
    for (let i = 0; i < n; i++) {
        const p = planesView[i];
        const v = (p && p.v) ? p.v : p;
        const a0 = Number(v[0]) || 0;
        const a1 = Number(v[1]) || 0;
        const a2 = Number(v[2]) || 0;
        const a3 = Number(v[3]) || 0;
        _h.clipPlanesArr[i * 4] = a0;
        _h.clipPlanesArr[i * 4 + 1] = a1;
        _h.clipPlanesArr[i * 4 + 2] = a2;
        _h.clipPlanesArr[i * 4 + 3] = a3;
        const slot = _h._clipPlaneMetaPool[i];
        slot.v[0] = a0; slot.v[1] = a1; slot.v[2] = a2; slot.v[3] = a3;
        slot.cap = p && p.cap !== undefined ? p.cap : 'planar';
        slot.capColor = p && p.capColor !== undefined ? p.capColor : null;
        _h.clipPlanesMeta[i] = slot;
    }
    _h.clipPlanesMeta.length = n;
}

function uploadClip(prog, clipScale) {
    const cl = _h.getCommonULocs(prog);
    _h.setU1f(prog, 0, cl.uClipNear, _h.clipNear);
    _h.setU1f(prog, 1, cl.uClipFar, _h.clipFar);
    _h.setU1f(prog, 2, cl.uClipFade, _h.clipFade);
    if (cl.uClipPlaneCount !== null) _h.setU1i(prog, 64, cl.uClipPlaneCount, _h.clipPlaneCount);
    if (_h.clipPlaneCount > 0) {
        if (cl.uClipPlanes !== null) _h.gl.uniform4fv(cl.uClipPlanes, _h.clipPlanesArr);
        if (cl.uClipView !== null) {
            const sc = (typeof clipScale === 'number' && clipScale > 0) ? clipScale : _h.drawScale();
            _h.setU4f(prog, 65, cl.uClipView, _h.activeW, _h.activeH, sc, _h.isPersp() ? _h.focalLength() : 0);
        }
    }
}

function setZoom(z) { _h.viewZoom = Math.max(0.15, Math.min(12, z)); }

function setZoomExact(z) { _h.viewZoom = (typeof z === 'number' && z > 0) ? z : 1; }

function zoomBy(f) { _h.setZoom(_h.viewZoom * f); }

function _ribbonHdrHash(nF, prm) {
    let h = 2166136261 >>> 0;
    const mix = (v) => {
        const q = Math.round(v * 1000) | 0;
        h ^= q & 255; h = Math.imul(h, 16777619) >>> 0;
        h ^= (q >>> 8) & 255; h = Math.imul(h, 16777619) >>> 0;
        h ^= (q >>> 16) & 255; h = Math.imul(h, 16777619) >>> 0;
    };
    mix(nF);
    if (prm) {
        if (typeof prm.ortho === 'number') mix(prm.ortho);
        mix(prm.rich ? 1 : 0);
        mix(prm.ink ? 1 : 0);
        if (typeof prm.creaseDeg === 'number') mix(prm.creaseDeg);
        if (prm.frame === 'welded') mix(1); else mix(2);
    }
    return h >>> 0;
}

function ribbonHashOf(faces, scale, prm) {
    const nF = faces ? faces.length : 0;
    let h = _h._ribbonHdrHash(nF, prm);
    if (!nF) return h >>> 0;
    const VR = _h.currentRot();
    const inv = _h.matT(VR);
    const i00 = inv[0][0]; const i01 = inv[0][1]; const i02 = inv[0][2];
    const i10 = inv[1][0]; const i11 = inv[1][1]; const i12 = inv[1][2];
    const i20 = inv[2][0]; const i21 = inv[2][1]; const i22 = inv[2][2];
    const dMx = _h.currentCapCentre[0] - _h.currentModelCenter[0];
    const dMy = _h.currentCapCentre[1] - _h.currentModelCenter[1];
    const dMz = _h.currentCapCentre[2] - _h.currentModelCenter[2];
    const fl = _h.focalLength();
    const persp = _h.isPersp();
    const w2 = _h.capW * 0.5;
    const h2 = _h.capH * 0.5;
    const invScale = 1 / scale;
    const invSFl = 1 / (scale * fl);
    // ...the inner loop, written out: no closure call, multiply only.
    for (let i = 0; i < nF; i++) {
        const f = faces[i];
        const q = f.q;
        const p0 = q[0];
        const p2 = q[2] || p0;

        const z0 = p0[2];
        const invK0 = persp ? Math.max(0.1, fl - z0) * invSFl : invScale;
        const x0 = (p0[0] - w2) * invK0;
        const y0 = (h2 - p0[1]) * invK0;
        const m0x = i00 * x0 + i01 * y0 + i02 * z0 + dMx;
        const m0y = i10 * x0 + i11 * y0 + i12 * z0 + dMy;
        const m0z = i20 * x0 + i21 * y0 + i22 * z0 + dMz;

        const z2 = p2[2];
        const invK2 = persp ? Math.max(0.1, fl - z2) * invSFl : invScale;
        const x2 = (p2[0] - w2) * invK2;
        const y2 = (h2 - p2[1]) * invK2;
        const m2x = i00 * x2 + i01 * y2 + i02 * z2 + dMx;
        const m2y = i10 * x2 + i11 * y2 + i12 * z2 + dMy;

        h = (Math.imul(h, 31) + ((m0x * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + ((m0y * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + ((m0z * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + ((m2x * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + ((m2y * 64) | 0)) | 0;
        h = (Math.imul(h, 31) + (f.c ? (f.c.r | 0) : 0)) | 0;
        h = (Math.imul(h, 31) + ((f.res || 0) | 0)) | 0;
        h = (Math.imul(h, 31) + (f.two ? 1 : 0)) | 0;
    }
    return h >>> 0;
}

function linesKeyOf(lines) {
    if (!lines || !lines.length) return 0;
    let h = 2166136261 >>> 0;
    const mix = (v) => {
        const q = Math.round((typeof v === 'number' ? v : 0) * 100) | 0;
        h = Math.imul(h ^ (q & 255), 16777619) >>> 0;
        h = Math.imul(h ^ ((q >>> 8) & 255), 16777619) >>> 0;
        h = Math.imul(h ^ ((q >>> 16) & 255), 16777619) >>> 0;
    };
    mix(lines.length);
    for (const ln of lines) {
        if (!ln) { mix(-1); continue; }
        mix(ln.w); mix(ln.wA); mix(ln.zBias);
        // ...AND WHAT KIND OF STROKE IT IS. A plugin's stroke with and without its
        // border is the same geometry and a different mesh part; without these the
        // group-1 part cached under this hash is handed back across an `ink`
        // toggle with the old rim in it. Mixed only when set, so a contact's key
        // is what it always was.
        if (ln.noInk) mix(1);
        if (ln.plugin) mix(2);
        if (ln.c) { mix(ln.c.r); mix(ln.c.g); mix(ln.c.b); }
        const pts = ln.pts || [];
        mix(pts.length);
        for (const p of pts) { if (p) { mix(p[0]); mix(p[1]); mix(p[2]); } }
    }
    return h >>> 0;
}

function faceGroup(f) {
    if (f.disc) return 1;
    if (f.stick) return f.sc ? 2 : 1;
    return 0;
}

return {
    unproject,
    rotateView,
    setViewYawPitch,
    setFocalLength,
    focalLength,
    orthoAmount,
    viewVecAt,
    noteDragVelocity,
    stopInertia,
    inertiaStep,
    startInertia,
    ensurePaperTexture,
    bindPaper,
    makeDefaultVisData,
    visHasPartialFade,
    canUseCleanCartoon,
    initVisTexStorageFor,
    ensureDefaultSolidVisTex,
    ensureVisTexture,
    ensureWritableStandaloneVis,
    setResidueVisible,
    setResidueOpacity,
    setResidueCover,
    setAllResiduesVisible,
    setAllResiduesOpacity,
    setAllResiduesCover,
    getOrAllocRendererVisSlot,
    writeRendererVisSlot,
    applyResidueOpacity,
    uploadStateUniforms,
    setPalette,
    setVisible,
    modelCenterInto,
    modelCenterOf,
    setViewTransform,
    setClipSlab,
    setClipPlanes,
    uploadClip,
    setZoom,
    setZoomExact,
    zoomBy,
    _ribbonHdrHash,
    ribbonHashOf,
    linesKeyOf,
    faceGroup,
};
};
})();
