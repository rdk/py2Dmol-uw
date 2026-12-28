// ============================================================================
// src/cartoon/paintgl_debug.js
// ----------------------------
// AI Context: GPU TIMER QUERIES & STATION/BUFFER DEBUG READBACK HELPERS
// Extracted from src/cartoon/paintgl.js via the _h host-bridge factory.
// ============================================================================
(function () {
'use strict';

window.py2dmolPaintGLDebug = function (_h) {
const { EDGE_WORDS, FILL_WORDS, STATION_ROW, _unpackEdgeRows, _unpackFillRows } = _h;

let timerExt = null, timerOn = false;
const timerPending = [];        // { pass, q }
function setTimerOn(on) { timerOn = !!on; }
function tmStart(pass) {
    if (!timerOn) return null;
    const gl = _h.gl;
    if (!timerExt) {
        timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        if (!timerExt) { timerOn = false; return null; }
    }
    const q = gl.createQuery();
    gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
    return { pass, q };
}
function tmEnd(h) {
    if (!h) return;
    _h.gl.endQuery(timerExt.TIME_ELAPSED_EXT);
    timerPending.push(h);
}
function tmCollect() {
    if (!timerOn || !timerExt) return;
    const gl = _h.gl;
    const _DBG = _h._DBG;
    const out = _DBG.gpuTimes || (_DBG.gpuTimes = {});
    for (let i = timerPending.length - 1; i >= 0; i--) {
        const h = timerPending[i];
        if (!gl.getQueryParameter(h.q, gl.QUERY_RESULT_AVAILABLE)) continue;
        const ns = gl.getQueryParameter(h.q, gl.QUERY_RESULT);
        gl.deleteQuery(h.q);
        timerPending.splice(i, 1);
        const ms = ns / 1e6;
        const acc = out[h.pass] || (out[h.pass] = { n: 0, sum: 0, last: 0 });
        acc.n++; acc.sum += ms; acc.last = ms;
        acc.mean = +(acc.sum / acc.n).toFixed(3);
    }
}

function stationTexels() {
    const gl = _h.gl;
    const residentStations = _h.residentStations;
    const resident = _h.resident;
    const residentEdges = _h.residentEdges;
    const buf3 = _h.buf3;
    const bufInk = _h.bufInk;
    const edgeCount = _h.edgeCount;
    if (!gl || (!residentStations && !resident)) return null;
    const read = (tex, w, texels) => {
        const h = Math.ceil(texels / w);
        const fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        let out = null;
        if (ok) {
            out = new Float32Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return ok ? Array.from(out) : null;
    };
    const readBuf = (b, floats) => {
        if (!b || !(floats > 0)) return null;
        const out = new Float32Array(floats);
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.getBufferSubData(gl.ARRAY_BUFFER, 0, out);
        return Array.from(out);
    };
    const readByte = (tex, w, h) => {
        if (!tex || !(w > 0) || !(h > 0)) return null;
        const fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        let out = null;
        if (ok) {
            out = new Uint8Array(w * h * 4);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return ok ? Array.from(out) : null;
    };
    const readPackedU32 = (b, words) => {
        if (!b || !(words > 0)) return null;
        const out = new Uint32Array(words);
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.getBufferSubData(gl.ARRAY_BUFFER, 0, out);
        return out;
    };
    const rawFill = readPackedU32(buf3, resident ? resident.count * FILL_WORDS : 0);
    const rawEdge = readPackedU32(bufInk, edgeCount * EDGE_WORDS);
    return {
        palette: readByte(_h.palTex, _h.palW, _h.palH),
        vis: readByte(_h.visTex, _h.visW, _h.visH),
        stations: residentStations ? read(residentStations.stationTex, residentStations.stationW, residentStations.stationCount * 4) : null,
        pieces: residentStations ? read(residentStations.pieceTex, residentStations.pieceW, Math.max(1, residentStations.pieceCount * 2)) : null,
        rowBuf: residentStations ? readBuf(residentStations.buf, residentStations.count * STATION_ROW) : null,
        fillBuf: rawFill ? Array.from(_unpackFillRows(rawFill)) : null,
        inkBuf: rawEdge ? Array.from(_unpackEdgeRows(rawEdge)) : null,
        edgeFloats: 20,
        edSrc: residentEdges && residentEdges.edSrc ? Array.from(residentEdges.edSrc) : null,
    };
}

function patchStationLane(lane, values) {
    const gl = _h.gl;
    const residentStations = _h.residentStations;
    if (!gl || !residentStations || !residentStations.rows) return 0;
    const rw = residentStations.rows;
    const n = Math.min(residentStations.count, values.length);
    let moved = 0;
    for (let f = 0; f < n; f += 1) {
        const at = f * STATION_ROW + lane;
        if (rw[at] !== values[f]) { rw[at] = values[f]; moved += 1; }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, residentStations.buf);
    gl.bufferData(gl.ARRAY_BUFFER, rw, gl.DYNAMIC_DRAW);
    return moved;
}

function instanceDump(i) {
    const residentStations = _h.residentStations;
    if (!residentStations || !residentStations.rows) return null;
    const rw = residentStations.rows;
    const row = [];
    for (let k = 0; k < STATION_ROW; k += 1) row.push(rw[i * STATION_ROW + k]);
    const pad = residentStations.stationPad;
    const st = [];
    const at = Math.round(row[0]) * 16;
    if (pad) for (let k = 0; k < 16; k += 1) st.push(pad[at + k]);
    return { row, station: st, at: row[0], surf: row[1], piece: row[2] };
}

function stationLane(lane) {
    const residentStations = _h.residentStations;
    if (!residentStations || !residentStations.rows) return null;
    const rw = residentStations.rows;
    const out = new Array(residentStations.count);
    for (let f = 0; f < residentStations.count; f += 1) {
        out[f] = rw[f * STATION_ROW + lane];
    }
    return out;
}

function stationDump() {
    const residentStations = _h.residentStations;
    const resident = _h.resident;
    const viewScaleMul = _h.viewScaleMul;
    if (!residentStations) return null;
    return {
        drawScale: resident ? resident.scale * viewScaleMul : -1,
        residentCount: resident ? resident.count : -1,
        centroidLen: (resident && resident.centroids) ? resident.centroids.length : -1,
        tail: resident ? resident.count - residentStations.count : -1,
        zMin: resident ? resident.zMin : -1,
        zMax: resident ? resident.zMax : -1,
        rad: resident ? resident.rad : -1,
        buildScale: resident ? resident.scale : -1,
        scaleMul: viewScaleMul,
        count: residentStations.count,
        stations: residentStations.stationCount,
        pieces: residentStations.pieceCount,
        rows: Array.from(residentStations.rows || []),
        stationPad: Array.from(residentStations.stationPad || []),
        piecePad: Array.from(residentStations.piecePad || []),
        stationsData: residentStations.stations,
        faceStation: Array.from(residentStations.faceStation || []),
        faceSurf: Array.from(residentStations.faceSurf || []),
        facePiece: Array.from(residentStations.facePiece || []),
    };
}

return {
    get timerOn() { return timerOn; }, set timerOn(v) { timerOn = !!v; },
    setTimerOn, tmStart, tmEnd, tmCollect,
    stationTexels, patchStationLane, instanceDump, stationLane, stationDump,
};
};
}());
