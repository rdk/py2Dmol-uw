// Node test suite for src/io/worker_pool.js:
// 1. Self-contained _py2dmolWorkerMain executes inside an isolated vm sandbox (no page globals leaked)
// 2. Worker parseAndConvert + Transferable unpack matches main-thread parseCIF + convertParsedToFrameData
// 3. computeGeometryAsync handles Float32Array Transferables + verifies byteLength neutering
// 4. Synchronous CSP SecurityError and asynchronous worker onerror cleanly trip workerBlocked & fallback
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.dirname(__dirname);

// EVERY CHECK RUNS, OR THE RUN FAILS. The BinaryCIF parity check used to read
// its input from a sibling checkout of bcif-lite and was skipped without one,
// and the run still passed, printing "8/9 checks OK" - which is how CI and
// every fresh clone ran it. The input is committed now (tests/fixtures/bcif/,
// provenance in SOURCES.txt), a missing or altered file fails by name, and a
// count short of EXPECTED_CHECKS fails the run.
const EXPECTED_CHECKS = 16;
const BCIF_FIXTURES = path.join(__dirname, 'fixtures', 'bcif');

function readBcifFixture(name) {
    const rel = 'tests/fixtures/bcif/' + name + '.gz';
    const gz = path.join(BCIF_FIXTURES, name + '.gz');
    if (!fs.existsSync(gz)) throw new Error('missing fixture ' + rel + ' (see tests/fixtures/bcif/SOURCES.txt)');
    let want = null;
    for (const line of fs.readFileSync(path.join(BCIF_FIXTURES, 'SHA256SUMS'), 'utf8').split('\n')) {
        const m = line.match(/^([0-9a-f]{64})\s+(\S+)$/);
        if (m && m[2] === name) want = m[1];
    }
    if (!want) throw new Error('tests/fixtures/bcif/SHA256SUMS has no line for ' + name);
    const raw = zlib.gunzipSync(fs.readFileSync(gz));
    const got = crypto.createHash('sha256').update(raw).digest('hex');
    if (got !== want) throw new Error(rel + ' does not hold the file SHA256SUMS names (sha256 ' + got + ')');
    return raw;
}

function loadEnv(workerMode) {
    const ctxObj = {
        console,
        Math, Number, String, Array, Object, Boolean, RegExp, Error, TypeError, RangeError,
        Set, Map, Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
        Float32Array, Float64Array, ArrayBuffer, DataView, Promise, JSON, TextDecoder,
        AbortController, DOMException,
        setTimeout, clearTimeout,
        performance: { now: () => Date.now() },
        navigator: { hardwareConcurrency: 4 },
        document: { createElement: () => ({ getContext: () => null, width: 0, height: 0 }) },
        Blob: function Blob(parts, opts) { this.parts = parts; this.type = opts && opts.type; },
        URL: Object.assign(function URL() {}, {
            _n: 0,
            createObjectURL(blob) { this._last = blob; return 'blob:mock/' + (++this._n); },
            revokeObjectURL() {},
        }),
        Event: function Event() {},
        CustomEvent: function CustomEvent() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {},
    };
    ctxObj.window = ctxObj;
    ctxObj.self = ctxObj;

    // Minimal Worker harness backing onto an isolated vm context running _py2dmolWorkerMain
    ctxObj.Worker = function MockWorker(url) {
        if (workerMode === 'csp-sync') {
            const err = new Error('Refused to create a worker from "' + url + '"');
            err.name = 'SecurityError';
            throw err;
        }
        const wSelf = this;
        const blob = ctxObj.URL._last;
        const scriptSrc = (blob && blob.parts) ? blob.parts.join('') : '';
        wSelf.onmessage = null;
        wSelf.onerror = null;
        wSelf.terminate = () => { wSelf._dead = true; };

        if (workerMode === 'csp-async') {
            wSelf.postMessage = () => {};
            setTimeout(() => {
                if (!wSelf._dead && wSelf.onerror) wSelf.onerror(new Error('CSP blocked async'));
            }, 5);
            return;
        }

        // Spin up isolated VM realm for worker code so any accidental outer-scope capture fails loudly
        const wRealm = {
            Math, Number, String, Array, Object, Boolean, RegExp, Error, TypeError, RangeError,
            Set, Map, Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
            Float32Array, Float64Array, ArrayBuffer, DataView, JSON, TextDecoder,
            postMessage(msg, transferList) {
                if (wSelf._dead) return;
                const tfs = [];
                if (Array.isArray(transferList)) {
                    for (const ab of transferList) {
                        assert(ab instanceof ArrayBuffer, 'Worker Transferable must be an ArrayBuffer');
                        tfs.push(ab);
                    }
                }
                const delivered = structuredClone(msg, tfs.length ? { transfer: tfs } : undefined);
                if (wSelf.onmessage) wSelf.onmessage({ data: delivered });
            },
        };
        wRealm.self = wRealm;
        vm.runInNewContext(scriptSrc, wRealm, { filename: 'worker-blob.js' });

        wSelf.postMessage = (msg, transferList) => {
            if (wSelf._dead) return;
            const tfs = [];
            if (Array.isArray(transferList)) {
                for (const ab of transferList) {
                    assert(ab instanceof ArrayBuffer, 'Transferable must be an ArrayBuffer');
                    tfs.push(ab);
                }
            }
            const cloned = structuredClone(msg, tfs.length ? { transfer: tfs } : undefined);
            setTimeout(() => {
                if (!wSelf._dead && typeof wRealm.onmessage === 'function') {
                    wRealm.onmessage({ data: cloned });
                }
            }, 0);
        };
    };

    vm.createContext(ctxObj);
    for (const rel of ['src/io/math.js', 'src/io/sidechains.js', 'src/io/bonds.js', 'src/io/bcif.js', 'src/io/parse_pdb.js', 'src/io/parse_cif.js', 'src/io/biounit.js', 'src/io/parse.js', 'src/io/parse_bcif.js', 'src/surface/mesher.js', 'src/cartoon/geom_ss.js', 'src/cartoon/geom_nucleic.js', 'src/cartoon/geom_helpers.js', 'src/cartoon/geom_sticks.js', 'src/cartoon/geom_run.js', 'src/cartoon/geom_palette.js', 'src/cartoon/geom.js', 'src/io/worker_pool.js']) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctxObj, { filename: rel });
    }
    return ctxObj;
}

function buildTestCif() {
    // Two-chain protein + 2-residue short peptide + ligand + _struct_conn disulf + _chem_comp_bond
    const hdr = [
        'data_WORKER_TEST', '#',
        'loop_', '_entity_poly_seq.entity_id', '_entity_poly_seq.num', '_entity_poly_seq.mon_id',
        '1 1 ALA', '1 2 CYS', '1 3 GLU', '1 4 GLY', '1 5 VAL', '1 6 LEU',
        '2 1 ALA', '2 2 GLY', '#',
        'loop_',
        '_atom_site.group_PDB', '_atom_site.id', '_atom_site.type_symbol', '_atom_site.label_atom_id',
        '_atom_site.label_alt_id', '_atom_site.label_comp_id', '_atom_site.label_asym_id',
        '_atom_site.label_entity_id', '_atom_site.label_seq_id', '_atom_site.pdbx_PDB_ins_code',
        '_atom_site.Cartn_x', '_atom_site.Cartn_y', '_atom_site.Cartn_z',
        '_atom_site.occupancy', '_atom_site.B_iso_or_equiv', '_atom_site.auth_seq_id',
        '_atom_site.auth_comp_id', '_atom_site.auth_asym_id', '_atom_site.auth_atom_id',
        '_atom_site.pdbx_PDB_model_num',
    ];
    const rows = [];
    let serial = 1;
    const addAtom = (grp, el, nm, comp, ch, ent, seq, x, y, z, bf = 82.5) => {
        rows.push(`${grp} ${serial++} ${el} ${nm} . ${comp} ${ch} ${ent} ${seq} ? ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)} 1.00 ${bf.toFixed(2)} ${seq} ${comp} ${ch} ${nm} 1`);
    };
    const resList = ['ALA', 'CYS', 'GLU', 'GLY', 'VAL', 'LEU'];
    for (let i = 0; i < resList.length; i++) {
        const comp = resList[i], seq = i + 1, x = i * 3.8, y = (i % 2) * 1.4, z = (i % 3) * 0.8;
        addAtom('ATOM', 'N', 'N', comp, 'A', '1', seq, x - 1.2, y, z);
        addAtom('ATOM', 'C', 'CA', comp, 'A', '1', seq, x, y, z);
        addAtom('ATOM', 'C', 'C', comp, 'A', '1', seq, x + 1.2, y + 0.5, z);
        addAtom('ATOM', 'O', 'O', comp, 'A', '1', seq, x + 1.2, y + 1.7, z);
        if (comp === 'CYS') {
            addAtom('ATOM', 'C', 'CB', comp, 'A', '1', seq, x, y + 0.2, z + 1.5);
            addAtom('ATOM', 'S', 'SG', comp, 'A', '1', seq, x + 0.5, y + 0.4, z + 3.1);
        } else if (comp === 'ALA') {
            addAtom('ATOM', 'C', 'CB', comp, 'A', '1', seq, x, y + 0.1, z + 1.5);
        }
    }
    // 2-residue peptide kept in full atomic detail
    for (let i = 0; i < 2; i++) {
        const comp = i === 0 ? 'ALA' : 'GLY', seq = i + 1, x = 25 + i * 3.8;
        addAtom('ATOM', 'N', 'N', comp, 'B', '2', seq, x - 1.2, 0, 0);
        addAtom('ATOM', 'C', 'CA', comp, 'B', '2', seq, x, 0, 0);
        addAtom('ATOM', 'C', 'C', comp, 'B', '2', seq, x + 1.2, 0.5, 0);
        addAtom('ATOM', 'O', 'O', comp, 'B', '2', seq, x + 1.2, 1.7, 0);
    }
    // Ligand with bond definition
    addAtom('HETATM', 'C', 'C1', 'LIG', 'C', '3', '.', 10.0, 6.0, 2.0, 50.0);
    addAtom('HETATM', 'N', 'N1', 'LIG', 'C', '3', '.', 11.4, 6.0, 2.0, 50.0);

    hdr.push(...rows, '#',
        'loop_', '_struct_conn.id', '_struct_conn.conn_type_id',
        '_struct_conn.ptnr1_auth_asym_id', '_struct_conn.ptnr1_auth_seq_id', '_struct_conn.ptnr1_label_atom_id',
        '_struct_conn.ptnr2_auth_asym_id', '_struct_conn.ptnr2_auth_seq_id', '_struct_conn.ptnr2_label_atom_id',
        'cov1 covale A 2 SG C . N1', '#',
        'loop_', '_chem_comp_bond.comp_id', '_chem_comp_bond.atom_id_1', '_chem_comp_bond.atom_id_2', '_chem_comp_bond.value_order',
        'LIG C1 N1 SING', '#'
    );
    return hdr.join('\n') + '\n';
}

function encodeMsgPack(val) {
    const out = [];
    const te = new TextEncoder();
    const pushU16 = (v) => { out.push((v >> 8) & 255, v & 255); };
    const pushU32 = (v) => { out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); };
    const write = (v) => {
        if (v === null || v === undefined) { out.push(0xc0); return; }
        if (typeof v === 'boolean') { out.push(v ? 0xc3 : 0xc2); return; }
        if (typeof v === 'number') {
            if (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) {
                if (v >= 0 && v <= 127) out.push(v);
                else if (v >= -32 && v < 0) out.push(v & 255);
                else { out.push(0xd2); pushU32(v >>> 0); }
            } else {
                const buf = new ArrayBuffer(8);
                new DataView(buf).setFloat64(0, v, false);
                out.push(0xcb);
                const bytes = new Uint8Array(buf);
                for (let i = 0; i < 8; i++) out.push(bytes[i]);
            }
            return;
        }
        if (typeof v === 'string') {
            const b = te.encode(v);
            if (b.length < 32) out.push(0xa0 | b.length);
            else if (b.length < 256) { out.push(0xd9, b.length); }
            else { out.push(0xda); pushU16(b.length); }
            for (let i = 0; i < b.length; i++) out.push(b[i]);
            return;
        }
        if (v instanceof Uint8Array) {
            if (v.length < 256) { out.push(0xc4, v.length); }
            else { out.push(0xc5); pushU16(v.length); }
            for (let i = 0; i < v.length; i++) out.push(v[i]);
            return;
        }
        if (Array.isArray(v)) {
            if (v.length < 16) out.push(0x90 | v.length);
            else { out.push(0xdc); pushU16(v.length); }
            for (let i = 0; i < v.length; i++) write(v[i]);
            return;
        }
        const keys = Object.keys(v);
        if (keys.length < 16) out.push(0x80 | keys.length);
        else { out.push(0xde); pushU16(keys.length); }
        for (const k of keys) { write(k); write(v[k]); }
    };
    write(val);
    return new Uint8Array(out);
}

function bcifIntCol(name, vals, IntDataType) {
    const arr = new Int32Array(vals);
    return { name, data: { data: new Uint8Array(arr.buffer), encoding: [{ kind: 'ByteArray', type: IntDataType.Int32 }] } };
}

function bcifFixedCol(name, vals, factor, bcifLite, maskArr) {
    const scaled = new Int32Array(vals.map((v) => Number.isFinite(v) ? Math.round(v * factor) : 0));
    const col = {
        name,
        data: {
            data: new Uint8Array(scaled.buffer),
            encoding: [
                { kind: 'FixedPoint', factor, srcType: bcifLite.FloatDataType.Float32 },
                { kind: 'ByteArray', type: bcifLite.IntDataType.Int32 },
            ],
        },
    };
    if (maskArr) col.mask = { data: new Uint8Array(maskArr), encoding: [{ kind: 'ByteArray', type: bcifLite.IntDataType.Uint8 }] };
    return col;
}

function bcifStrCol(name, strs, IntDataType, literalQuestionMark) {
    const uniq = [], idxMap = new Map(), indices = new Int32Array(strs.length);
    for (let i = 0; i < strs.length; i++) {
        const s = strs[i];
        if (!literalQuestionMark && (s === '.' || s === '?' || s === '')) { indices[i] = -1; continue; }
        let ui = idxMap.get(s);
        if (ui === undefined) { ui = uniq.length; uniq.push(s); idxMap.set(s, ui); }
        indices[i] = ui;
    }
    const offsets = new Int32Array(uniq.length + 1);
    let pos = 0;
    for (let i = 0; i < uniq.length; i++) { offsets[i] = pos; pos += uniq[i].length; }
    offsets[uniq.length] = pos;
    return {
        name,
        data: {
            data: new Uint8Array(indices.buffer),
            encoding: [{
                kind: 'StringArray',
                dataEncoding: [{ kind: 'ByteArray', type: IntDataType.Int32 }],
                stringData: uniq.join(''),
                offsetEncoding: [{ kind: 'ByteArray', type: IntDataType.Int32 }],
                offsets: new Uint8Array(offsets.buffer),
            }],
        },
    };
}

(async () => {
    let passed = 0;
    const cifText = buildTestCif();

    // 1. Live worker execution + field-for-field parity + Transferable neutering check
    const envOk = loadEnv('ok');
    assert.strictEqual(envOk.py2dmolWorkers.isSupported(), true, 'Worker pool should report supported');
    envOk.py2dmolWorkers.prewarm(2);
    const wRes = await envOk.py2dmolWorkers.parseTextAsync(cifText, { biounit: false, verifyTransfer: true });
    assert(Array.isArray(wRes) && wRes.length === 1, 'Expected 1 unpacked worker frame');
    const parsedMain = envOk.parseCIF(cifText);
    const mArr = parsedMain.models || parsedMain.frames;
    const mRes = envOk.convertParsedToFrameData(mArr[0], null, parsedMain.chemCompMap, false, null, parsedMain.structConn, parsedMain.chemCompBondMap);

    const wf = wRes[0];
    assert.strictEqual(wf.coords.length, mRes.coords.length, 'Residue/position count mismatch');
    for (let i = 0; i < wf.coords.length; i++) {
        assert(Math.abs(wf.coords[i][0] - mRes.coords[i][0]) < 1e-9, 'coord x mismatch at ' + i);
        assert(Math.abs(wf.coords[i][1] - mRes.coords[i][1]) < 1e-9, 'coord y mismatch at ' + i);
        assert(Math.abs(wf.coords[i][2] - mRes.coords[i][2]) < 1e-9, 'coord z mismatch at ' + i);
        assert.strictEqual(wf.position_types[i], mRes.position_types[i], 'positionType mismatch at ' + i);
        assert.strictEqual(wf.chains[i], mRes.chains[i], 'chain mismatch at ' + i);
        assert.strictEqual(wf.residue_numbers[i], mRes.residue_numbers[i], 'resNum mismatch at ' + i);
        assert.strictEqual(wf.position_elements[i], mRes.position_elements[i], 'atom element mismatch at ' + i);
    }
    assert.deepStrictEqual(Array.from(wf.position_names || []), Array.from(mRes.position_names || []), 'position_names mismatch');
    assert.strictEqual(!!wf.plddts, !!mRes.plddts, 'plddts presence mismatch');
    if (wf.plddts && mRes.plddts) {
        assert.strictEqual(wf.plddts.length, mRes.plddts.length, 'plddts length mismatch');
        for (let i = 0; i < wf.plddts.length; i++) {
            assert(Math.abs(wf.plddts[i] - mRes.plddts[i]) < 1e-6, 'plddt mismatch at ' + i);
        }
    }
    const expectedPairs = new Set();
    for (const [a, b] of (mRes.bonds || [])) {
        expectedPairs.add(Math.min(a, b) + '-' + Math.max(a, b));
    }
    const gotPairs = new Set((wf.bonds || []).map(([a, b]) => Math.min(a, b) + '-' + Math.max(a, b)));
    assert.strictEqual(gotPairs.size, expectedPairs.size, 'bonds count mismatch');
    for (const key of expectedPairs) assert(gotPairs.has(key), 'missing bond ' + key);
    assert.deepStrictEqual(wf.covalentLinks || [], mRes.covalentLinks || [], 'covalentLinks mismatch');
    assert.strictEqual(!!wf.sidechains, !!mRes.sidechains, 'sidechains presence mismatch');
    if (wf.sidechains && mRes.sidechains) {
        assert.strictEqual(wf.sidechains.pos.length, mRes.sidechains.pos.length, 'sidechains pos count mismatch');
        for (let k = 0; k < wf.sidechains.coef.length; k++) {
            assert(Math.abs(wf.sidechains.coef[k] - mRes.sidechains.coef[k]) < 1e-6, 'sidechain coef mismatch');
        }
    }
    assert.strictEqual(envOk.py2dmolWorkers.getStats().lastZeroCopyVerified, true, 'Expected CIF worker Transferable handoff verified');

    // Multi-model CIF worker parity check
    const cif2Models = [
        'data_MULTI_MODEL', '#', 'loop_',
        '_atom_site.group_PDB', '_atom_site.id', '_atom_site.type_symbol', '_atom_site.label_atom_id',
        '_atom_site.label_comp_id', '_atom_site.label_asym_id', '_atom_site.label_seq_id',
        '_atom_site.Cartn_x', '_atom_site.Cartn_y', '_atom_site.Cartn_z', '_atom_site.B_iso_or_equiv',
        '_atom_site.pdbx_PDB_model_num',
        'ATOM 1 C CA ALA A 1 0.0 0.0 0.0 80.0 1',
        'ATOM 2 C CA GLY A 2 3.8 0.0 0.0 85.0 1',
        'ATOM 3 C CA SER A 3 7.6 1.0 0.0 90.0 1',
        'ATOM 4 C CA VAL A 4 11.4 0.0 0.0 92.0 1',
        'ATOM 5 C CA ALA A 1 0.0 5.0 0.0 75.0 2',
        'ATOM 6 C CA GLY A 2 3.8 5.0 0.0 78.0 2',
        'ATOM 7 C CA SER A 3 7.6 6.0 0.0 82.0 2',
        'ATOM 8 C CA VAL A 4 11.4 5.0 0.0 88.0 2',
    ].join('\n') + '\n';
    const wMulti2 = await envOk.py2dmolWorkers.parseTextAsync(cif2Models, { biounit: false });
    const parsedMulti2 = envOk.parseCIF(cif2Models);
    const mMulti2Arr = parsedMulti2.models || parsedMulti2.frames;
    assert.strictEqual(wMulti2.length, 2, 'Worker must preserve all models in multi-model CIF');
    for (let mi = 0; mi < 2; mi++) {
        const mRef = envOk.convertParsedToFrameData(mMulti2Arr[mi], null, parsedMulti2.chemCompMap, false, null, parsedMulti2.structConn, parsedMulti2.chemCompBondMap);
        assert.strictEqual(wMulti2[mi].coords.length, mRef.coords.length, `model ${mi} coord count mismatch`);
        assert(Math.abs(wMulti2[mi].coords[0][1] - mRef.coords[0][1]) < 1e-6, `model ${mi} y-offset mismatch`);
        assert.deepStrictEqual(Array.from(wMulti2[mi].position_names), Array.from(mRef.position_names));
    }
    console.log('PASS worker parseAndConvert parity matches main thread field-for-field');
    passed++;

    const statsAfterParse = envOk.py2dmolWorkers.getStats();
    assert(statsAfterParse.completed >= 1 && statsAfterParse.fallbackCount === 0, 'Expected completed worker task with zero fallbacks');
    assert(statsAfterParse.transferredBytes > 0, 'Expected positive transferredBytes');

    // 2. BinaryCIF live worker parseAndConvertBCIF parity check (including 1FBL assembly + disulfides)
    {
        const bcifRaw = new envOk.Uint8Array(readBcifFixture('1cbs_full.bcif'));
        const bcifLen = bcifRaw.byteLength;
        const bcifFirst = bcifRaw[0];
        const beforeFallbacks = envOk.py2dmolWorkers.getStats().fallbackCount;
        const wBcif = await envOk.py2dmolWorkers.parseTextAsync(bcifRaw, { biounit: true });
        const afterFallbacks = envOk.py2dmolWorkers.getStats().fallbackCount;
        assert.strictEqual(afterFallbacks, beforeFallbacks, 'Worker parseAndConvertBCIF should not fall back');
        const mainBcif = envOk.parseBcifFramesDirect(bcifRaw, true);
        assert.strictEqual(wBcif.length, 1);
        assert.strictEqual(wBcif[0].coords.length, mainBcif.length ? mainBcif[0].coords.length : 0);
        assert.deepStrictEqual(Array.from(wBcif[0].residue_numbers), Array.from(mainBcif[0].residue_numbers));
        assert.strictEqual(
            bcifRaw.byteLength === bcifLen && bcifRaw.buffer.byteLength === bcifLen && bcifRaw[0] === bcifFirst,
            true,
            'Caller BCIF buffer must not be detached'
        );

        // A1/PF11/L6: multi-op BinaryCIF assembly (1fbl.bcif.gz) runs on direct path + worker with disulfide parity
        const fblGz = path.join(__dirname, 'fixtures', 'loaders', '1fbl.bcif.gz');
        const fblRaw = new envOk.Uint8Array(zlib.gunzipSync(fs.readFileSync(fblGz)));
        const mainFbl = envOk.parseBcifFramesDirect(fblRaw, true);
        assert(Array.isArray(mainFbl) && mainFbl.length === 1, 'PF11: parseBcifFramesDirect handles 1FBL assembly directly without returning null');
        const beforeFblFb = envOk.py2dmolWorkers.getStats().fallbackCount;
        const wFbl = await envOk.py2dmolWorkers.parseTextAsync(fblRaw, { biounit: true, verifyTransfer: true });
        assert.strictEqual(envOk.py2dmolWorkers.getStats().fallbackCount, beforeFblFb, 'Worker parseAndConvertBCIF 1FBL must not fall back');
        assert.strictEqual(wFbl.length, 1);
        assert.strictEqual(mainFbl[0].coords.length, 800, '1FBL main BCIF positions');
        assert.strictEqual(wFbl[0].coordsFlat.length, 2400, '1FBL worker packed coordsFlat');
        assert(wFbl[0].coordsFlat instanceof envOk.Float64Array, 'Worker packed coordsFlat preserves Float64Array');
        assert.deepStrictEqual(Array.from(wFbl[0].chains), Array.from(mainFbl[0].chains), '1FBL chain copy names match');
        const normPairs = (xs) => Array.from(xs || [], (p) => [p[0], p[1]]);
        assert.deepStrictEqual(normPairs(wFbl[0].disulfideResidues), normPairs(mainFbl[0].disulfideResidues), 'L6/U5: 1FBL disulfideResidues match across copies');
        assert.deepStrictEqual(normPairs(wFbl[0].disulfideResidues), [[178, 366], [578, 766]], 'L6/U5: 1FBL declares both assembly copy disulfides');
        assert.strictEqual(envOk.py2dmolWorkers.getStats().lastZeroCopyVerified, true, 'Worker parseAndConvertBCIF Transferable handoff verified');

        console.log('PASS worker parseAndConvertBCIF matches main thread');
        passed++;
    }

    // 3. computeGeometryAsync Transferable check
    const geomIn = new envOk.Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const geomOut = await envOk.py2dmolWorkers.computeGeometryAsync(geomIn, 3, true);
    assert(geomOut && geomOut.ok && geomOut.frames && geomOut.frames.length === 27 && geomOut.summary && geomOut.summary[3] > 0, 'Expected valid computeGeometryAsync frames/summary');
    assert.strictEqual(geomOut.transferBytes, geomOut.frames.byteLength + geomOut.summary.byteLength, 'N7: computeGeometryBatch must not echo unused input buffer in transferBytes');
    assert.strictEqual(envOk.py2dmolWorkers.getStats().lastZeroCopyVerified, true, 'Expected Transferable output ArrayBuffer to become neutered (byteLength === 0)');
    console.log('PASS computeGeometryAsync Transferable zero-copy verification');
    passed++;
    envOk.py2dmolWorkers.terminate();

    // 4. CSP SecurityError synchronous block fallback
    const envSyncCsp = loadEnv('csp-sync');
    let syncFbCalled = 0;
    const syncFb = await envSyncCsp.py2dmolWorkers.parseTextAsync(cifText, {}, () => {
        syncFbCalled++;
        return [{ fromFallback: 'csp-sync' }];
    });
    assert(syncFbCalled === 1 && Array.isArray(syncFb) && syncFb[0].fromFallback === 'csp-sync', 'Blocked worker should invoke syncFallback cleanly');
    const sCsp = envSyncCsp.py2dmolWorkers.getStats();
    assert.strictEqual(sCsp.workerBlocked, true, 'CSP SecurityError should set workerBlocked=true');
    assert(sCsp.fallbackCount >= 1, 'CSP SecurityError should increment fallbackCount');
    console.log('PASS CSP synchronous SecurityError trips workerBlocked cleanly');
    passed++;

    // 5. CSP async worker.onerror fallback before any task completes
    const envAsyncCsp = loadEnv('csp-async');
    let asyncFbCalled = 0;
    const asyncFb = await envAsyncCsp.py2dmolWorkers.parseTextAsync(cifText, {}, () => {
        asyncFbCalled++;
        return [{ fromFallback: 'csp-async' }];
    });
    assert(asyncFbCalled === 1 && Array.isArray(asyncFb) && asyncFb[0].fromFallback === 'csp-async', 'Async worker error should fall back cleanly');
    const aCsp = envAsyncCsp.py2dmolWorkers.getStats();
    assert.strictEqual(aCsp.workerBlocked, true, 'Async onerror before first completion should set workerBlocked=true');
    assert(aCsp.fallbackCount >= 1, 'Async onerror should increment fallbackCount');
    console.log('PASS CSP asynchronous onerror fallback and cleanup');
    passed++;

    // 6. M5 lifecycle hardening: terminate() rejects pending, resetStats() keeps everCompleted, deterministic error rethrows, timeout evicts slot
    {
        const envHang = loadEnv('ok');
        const hangSlot = envHang.py2dmolWorkers.prewarm(1);
        assert.strictEqual(hangSlot, 1);
        // Replace worker postMessage after first ping completes so everCompleted = true
        await envHang.py2dmolWorkers.runTask('ping', {});
        envHang.py2dmolWorkers.resetStats();

        // Dispatch a task whose response never arrives, then terminate()
        const pend = envHang.py2dmolWorkers.runTask('ping', {}, [], 5000);
        // Make MockWorker drop responses by stubbing onmessage via evaluate in worker realm? Wait: test timeout cleanly using hang worker
        // First wait a tick? No: terminate() immediately while pend is still in flight
        envHang.py2dmolWorkers.terminate();
        await assert.rejects(() => pend, /worker-terminated/);

        // Spawn fresh worker on envHang after resetStats(), simulate crash via runTask + _triggerCrash
        let hung = false;
        let lastWorker = null;
        const origWorker = envHang.Worker;
        envHang.Worker = function HangingWorker(url) {
            const w = new origWorker(url);
            lastWorker = w;
            const origPost = w.postMessage;
            w.postMessage = (m, t) => {
                if (m && m.cmd === 'hangForever') {
                    return;
                }
                if (hung && m && m.cmd === 'buildSurface') {
                    // hang silently
                    return;
                }
                if (m && m.cmd === 'buildSurface') {
                    // Simulate deterministic error response
                    setTimeout(() => {
                        if (w.onmessage) w.onmessage({ data: { id: m.id, ok: false, error: 'deterministic-boom' } });
                    }, 0);
                    return;
                }
                origPost.call(w, m, t);
            };
            w._triggerCrash = () => {
                if (w.onerror) w.onerror({ message: 'later-crash' });
            };
            return w;
        };
        await assert.rejects(() => envHang.py2dmolWorkers.buildSurfaceAsync({
            coords: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
            owners: new Int32Array([0, 0, 0, 0]),
            chains: new Uint16Array([0, 0, 0, 0]),
            chainNames: ['A'],
        }, {}), /deterministic-boom/);
        assert.strictEqual(envHang.py2dmolWorkers.getStats().fallbackCount, 0, 'M5: deterministic error must NOT fall back to main thread');

        // Post-completion worker crash test: must reject task, evict slot, keep workerBlocked=false, and recover on next task
        const crashTask = envHang.py2dmolWorkers.runTask('hangForever', {}, [], 5000);
        await new Promise((r) => setTimeout(r, 5));
        assert(lastWorker, 'expected active worker before simulated crash');
        lastWorker._triggerCrash();
        await assert.rejects(() => crashTask, /worker-error|later-crash/);
        assert.strictEqual(lastWorker._dead, true, 'crashed worker slot must be evicted/terminated');
        assert.strictEqual(envHang.py2dmolWorkers.getStats().workerBlocked, false, 'post-completion crash must not trip workerBlocked');
        const recoveredPing = await envHang.py2dmolWorkers.runTask('ping', {});
        assert.strictEqual(recoveredPing && recoveredPing.ok, true, 'pool must recover with replacement worker after crash');

        // Timeout test
        hung = true;
        await assert.rejects(() => envHang.py2dmolWorkers.buildSurfaceAsync({
            coords: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
            owners: new Int32Array([0, 0, 0, 0]),
            chains: new Uint16Array([0, 0, 0, 0]),
            chainNames: ['A'],
        }, { workerTimeoutMs: 40 }), /worker-timeout/);
        assert.strictEqual(envHang.py2dmolWorkers.getStats().workerBlocked, false, 'M5: resetStats + post-completion crash/timeout preserves supported status');
        envHang.py2dmolWorkers.terminate();
        console.log('PASS M5 terminate rejection, resetStats/everCompleted guard, deterministic error, crash eviction & timeout');
        passed++;
    }

    // 7. M3 worker BCIF hardening, L5 >65535 chains Uint32Array, and M5 queue/eviction/cancelKey/timeout semantics
    {
        const envQ = loadEnv('ok');
        const bcifLite = envQ.bcifLite;
        const I = bcifLite.IntDataType;

        // 7a. Block 0 empty atom_site + block 1 atom_site with masked & '?' coord rows
        const workerBcifOk = encodeMsgPack({
            encoder: 'worker-m3',
            version: '0.3',
            dataBlocks: [
                {
                    header: 'EMPTY0',
                    categories: [{ name: '_atom_site', rowCount: 0, columns: [bcifIntCol('id', [], I)] }],
                },
                {
                    header: 'FULL1',
                    categories: [{
                        name: '_atom_site',
                        rowCount: 3,
                        columns: [
                            bcifStrCol('group_PDB', ['ATOM', 'ATOM', 'ATOM'], I),
                            bcifStrCol('type_symbol', ['C', 'C', 'C'], I),
                            bcifStrCol('label_atom_id', ['CA', 'CA', 'CA'], I),
                            bcifStrCol('label_comp_id', ['ALA', 'GLY', 'VAL'], I),
                            bcifStrCol('label_asym_id', ['A', 'A', 'A'], I),
                            bcifIntCol('label_seq_id', [1, 2, 3], I),
                            bcifStrCol('Cartn_x', ['?', '1.0', '5.5'], I, true),
                            bcifFixedCol('Cartn_y', [2.0, 2.0, 6.5], 1000, bcifLite, [0, 1, 0]),
                            bcifFixedCol('Cartn_z', [3.0, 3.0, 7.5], 1000, bcifLite),
                            bcifFixedCol('B_iso_or_equiv', [80.0, 80.0, 90.0], 100, bcifLite),
                            bcifIntCol('pdbx_PDB_model_num', [1, 1, 1], I),
                        ],
                    }],
                },
            ],
        });
        const wMultiFrames = await envQ.py2dmolWorkers.parseTextAsync(workerBcifOk, {});
        assert.strictEqual(wMultiFrames.length, 1);
        assert.strictEqual(wMultiFrames[0].coords.length, 1, 'Worker BCIF skips empty block 0, string ?, and masked rows');
        assert(Math.abs(wMultiFrames[0].coords[0][0] - 5.5) < 1e-4);
        assert.strictEqual(envQ.py2dmolWorkers.getStats().fallbackCount, 0);

        // 7b. Worker BCIF rejects short column and missing Cartn_z loudly (zero main-thread fallback)
        const workerShortCol = encodeMsgPack({
            encoder: 'w-short',
            version: '0.3',
            dataBlocks: [{
                header: 'SHORT',
                categories: [{
                    name: '_atom_site',
                    rowCount: 2,
                    columns: [
                        bcifFixedCol('Cartn_x', [1.0], 1000, bcifLite),
                        bcifFixedCol('Cartn_y', [2.0, 2.0], 1000, bcifLite),
                        bcifFixedCol('Cartn_z', [3.0, 3.0], 1000, bcifLite),
                    ],
                }],
            }],
        });
        const workerNoZ = encodeMsgPack({
            encoder: 'w-noz',
            version: '0.3',
            dataBlocks: [{
                header: 'NOZ',
                categories: [{
                    name: '_atom_site',
                    rowCount: 1,
                    columns: [bcifFixedCol('Cartn_x', [1.0], 1000, bcifLite), bcifFixedCol('Cartn_y', [2.0], 1000, bcifLite)],
                }],
            }],
        });
        let badFb = 0;
        await assert.rejects(() => envQ.py2dmolWorkers.parseTextAsync(workerShortCol, {}, () => { badFb++; }), /rowCount|length/);
        await assert.rejects(() => envQ.py2dmolWorkers.parseTextAsync(workerNoZ, {}, () => { badFb++; }), /missing required Cartn_x\/y\/z/);
        assert.strictEqual(badFb, 0, 'Worker deterministic BCIF errors must not fall back to main thread');

        // 7c. >65535 chains in worker parseTextAsync produces Uint32Array for heavyAtoms.chains
        {
            const nCh = 65540;
            const lines = [
                'data_BIGCH', '#', 'loop_',
                '_atom_site.group_PDB', '_atom_site.id', '_atom_site.type_symbol', '_atom_site.label_atom_id',
                '_atom_site.label_comp_id', '_atom_site.label_asym_id', '_atom_site.label_seq_id',
                '_atom_site.Cartn_x', '_atom_site.Cartn_y', '_atom_site.Cartn_z', '_atom_site.pdbx_PDB_model_num',
            ];
            for (let i = 0; i < nCh; i++) {
                lines.push(`ATOM ${i + 1} C CA ALA C${i} 1 ${(i % 50).toFixed(1)} 0.0 0.0 1`);
            }
            const bigCif = lines.join('\n') + '\n';
            const bigFrames = await envQ.py2dmolWorkers.parseTextAsync(bigCif, { keepHeavyAtoms: true });
            assert.strictEqual(bigFrames.length, 1);
            assert(bigFrames[0].heavyAtoms && bigFrames[0].heavyAtoms.chains.constructor.name === 'Uint32Array',
                'L5: worker _convertWorkerModels selects Uint32Array for >65535 chains');
            assert.strictEqual(bigFrames[0].heavyAtoms.chains[nCh - 1], nCh - 1);
        }
        envQ.py2dmolWorkers.terminate();

        // 7d. Queue watchdog starts on dispatchEntry, _evictSlot isolates failing slot, cancelKey drops superseded queued tasks, parseTextAsync rethrows timeout
        const envPool = loadEnv('ok');
        const OrigW = envPool.Worker;
        let slotCounter = 0;
        envPool.Worker = function TimedWorker(url) {
            const w = new OrigW(url);
            const sid = slotCounter++;
            const origPost = w.postMessage;
            w.postMessage = (m, t) => {
                if (m && m.cmd === 'buildSurface' && m.opts && m.opts._mode) {
                    const mode = m.opts._mode;
                    if (mode === 'hang') return;
                    const delay = mode === 'slow' ? 110 : 5;
                    setTimeout(() => {
                        if (!w._dead && w.onmessage) {
                            w.onmessage({
                                data: {
                                    id: m.id,
                                    ok: true,
                                    mesh: { mode, sid, positions: new Float32Array(0), normals: new Float32Array(0), resIds: new Int32Array(0), indices: new Uint32Array(0) },
                                },
                            });
                        }
                    }, delay);
                    return;
                }
                origPost.call(w, m, t);
            };
            return w;
        };
        envPool.py2dmolWorkers.prewarm(4);
        const dummyAtoms = {
            coords: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
            owners: new Int32Array([0, 0, 0, 0]),
            chains: new Uint16Array([0, 0, 0, 0]),
            chainNames: ['A'],
        };
        // Saturate all 4 slots with 110ms tasks, then queue fast task with 70ms timeout
        // If timeout started at enqueue time it would fail (< 110ms); starting at dispatch makes it pass.
        const slow4 = [0, 1, 2, 3].map(() => envPool.py2dmolWorkers.buildSurfaceAsync(dummyAtoms, { _mode: 'slow', workerTimeoutMs: 500 }));
        const queuedFast = envPool.py2dmolWorkers.buildSurfaceAsync(dummyAtoms, { _mode: 'fast', workerTimeoutMs: 70 });
        const [, queuedFastRes] = await Promise.all([Promise.all(slow4), queuedFast]);
        assert.strictEqual(queuedFastRes.mode, 'fast', 'M5: queued task watchdog starts on dispatch, not enqueue');

        // Saturate 1 hang slot (times out at 40ms -> evicted) + 3 slow slots (110ms), queue task A (superseded -> null) & B
        const hangP = envPool.py2dmolWorkers.buildSurfaceAsync(dummyAtoms, { _mode: 'hang', workerTimeoutMs: 40 });
        const busy3 = [0, 1, 2].map(() => envPool.py2dmolWorkers.buildSurfaceAsync(dummyAtoms, { _mode: 'slow', workerTimeoutMs: 500 }));
        const supA = envPool.py2dmolWorkers.buildSurfaceAsync(dummyAtoms, { _mode: 'fast', cancelKey: 'surf:v1', workerTimeoutMs: 500 });
        const supB = envPool.py2dmolWorkers.buildSurfaceAsync(dummyAtoms, { _mode: 'fast', cancelKey: 'surf:v1', workerTimeoutMs: 500 });
        await assert.rejects(() => hangP, /worker-timeout/);
        assert.strictEqual(await supA, null, 'M5: superseded buildSurfaceAsync resolves to null');
        const [, supBRes] = await Promise.all([Promise.all(busy3), supB]);
        assert.strictEqual(supBRes.mode, 'fast', 'M5: _evictSlot preserves queued tasks and cancelKey delivers latest task');

        // Also check raw runTask cancelKey rejection while pool is saturated
        const busy4Raw = [0, 1, 2, 3].map(() => envPool.py2dmolWorkers.buildSurfaceAsync(dummyAtoms, { _mode: 'slow', workerTimeoutMs: 500 }));
        const rawA = envPool.py2dmolWorkers.runTask('buildSurface', { opts: { _mode: 'fast' } }, [], 500, 'raw:v1');
        const rawB = envPool.py2dmolWorkers.runTask('buildSurface', { opts: { _mode: 'fast' } }, [], 500, 'raw:v1');
        await assert.rejects(() => rawA, /worker-task-superseded/);
        const [, rawBRes] = await Promise.all([Promise.all(busy4Raw), rawB]);
        assert.strictEqual(rawBRes.ok, true, 'M5: raw runTask cancelKey supersedes older queued entry');

        // parseTextAsync rethrows worker-timeout rather than invoking main-thread fallback
        envPool.py2dmolWorkers.terminate();
        const envPtTimeout = loadEnv('ok');
        const OrigW2 = envPtTimeout.Worker;
        envPtTimeout.Worker = function HangParseWorker(url) {
            const w = new OrigW2(url);
            const origPost = w.postMessage;
            w.postMessage = (m, t) => {
                if (m && m.cmd === 'parseAndConvert') return;
                origPost.call(w, m, t);
            };
            return w;
        };
        let ptFallbackCalled = 0;
        await assert.rejects(
            () => envPtTimeout.py2dmolWorkers.parseTextAsync(cifText, { workerTimeoutMs: 35 }, () => { ptFallbackCalled++; }),
            /worker-timeout/
        );
        assert.strictEqual(ptFallbackCalled, 0, 'M5: parseTextAsync rethrows timeout instead of silently rerunning on main thread');
        envPool.py2dmolWorkers.terminate();
        envPtTimeout.py2dmolWorkers.terminate();

        console.log('PASS M3/L5 worker checks and M5 queue/eviction/cancelKey/parseTextAsync timeout');
        passed++;
    }

    // 8. IDW projection cache-miss fallback on changed options & Int32Array >65535 chains in buildSurfaceAsync
    {
        const envP = loadEnv('ok');
        const surfPositions = new Float32Array([0, 0, 0, 10, 0, 0]);
        const cloudPositions = new Float32Array([0, 0, 0, 11, 0, 0]);
        const cloudValues = new Float32Array([0.2, 0.9]);
        // First projection warms worker cache for cacheKey='idw-k1' with cutoff=20
        const vWide = await envP.py2dmolWorkers.projectToSurfaceAsync({
            cacheKey: 'idw-k1',
            surfPositions,
            surfCentre: [0, 0, 0],
            cloudPositions,
            cloudValues,
        }, { cutoff: 20.0, power: 1.0, maxNeighbors: 4 });
        assert(vWide && vWide.length === 2 && vWide[0] > 0.21, `wide IDW incorporates far neighbor (got ${vWide && vWide[0]})`);

        // Second call changes IDW options AND omits surfPositions/cloudPositions -> must NOT return stale cached weights
        const vMissNoGeom = await envP.py2dmolWorkers.projectToSurfaceAsync({
            cacheKey: 'idw-k1',
            surfCentre: [0, 0, 0],
            cloudValues,
        }, { cutoff: 2.0, power: 2.0, maxNeighbors: 4 });
        assert.strictEqual(vMissNoGeom, null, 'changed IDW options without geometry returns null via cacheMiss instead of stale weights');

        // Calling again with full geometry & changed IDW options recomputes accurately
        const vTight = await envP.py2dmolWorkers.projectToSurfaceAsync({
            cacheKey: 'idw-k1',
            surfPositions,
            surfCentre: [0, 0, 0],
            cloudPositions,
            cloudValues,
        }, { cutoff: 2.0, power: 2.0, maxNeighbors: 4 });
        assert(vTight && vTight.length === 2 && Math.abs(vTight[0] - 0.2) < 1e-4,
            `changed IDW options with geometry recomputes tight cutoff accurately (got ${vTight && vTight[0]})`);

        // buildSurfaceAsync preserves >65535 Int32Array chain IDs in worker copy without 16-bit truncation
        const bigCoords = [];
        for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) bigCoords.push(x, y, z);
        const chains32 = new Int32Array([0, 70000, 70001, 70002, 0, 70000, 70001, 70002]);
        const chainNames = new Array(70003).fill('A');
        chainNames[70000] = 'BIG';
        const bigMesh = await envP.py2dmolWorkers.buildSurfaceAsync({
            coords: new Float32Array(bigCoords),
            owners: chains32,
            chains: chains32,
            chainNames,
        }, { sigma: 1.0, iso: 0.7, spacing: 0.55, adaptSmall: false });
        assert(bigMesh && bigMesh.vertexCount > 10, 'buildSurfaceAsync handles Int32Array chain IDs > 65535 cleanly');
        envP.py2dmolWorkers.terminate();
        console.log('PASS IDW cache-miss fallback on changed options & Int32Array >65535 chains');
        passed++;
    }

    // 9. Empty valid CIF rejects deterministically ('empty') without main fallback, and cacheMiss deletes knownProjectionKeys
    {
        const envEmpty = loadEnv('ok');
        const OrigWE = envEmpty.Worker;
        let cacheOnlyQueries = 0;
        envEmpty.Worker = function SpyWorker(url) {
            const w = new OrigWE(url);
            const origPost = w.postMessage;
            w.postMessage = (m, t) => {
                if (m && m.cmd === 'projectToSurface' && !m.surfPositions) {
                    cacheOnlyQueries++;
                }
                origPost.call(w, m, t);
            };
            return w;
        };
        let emptyFallbackCalled = 0;
        await assert.rejects(
            () => envEmpty.py2dmolWorkers.parseTextAsync('data_empty\n', { biounit: false }, () => { emptyFallbackCalled++; return ['fallback']; }),
            /no atom records/
        );
        assert.strictEqual(emptyFallbackCalled, 0, 'empty valid CIF deterministic error does not trigger main-thread fallback');

        const sp = new Float32Array([0, 0, 0]);
        const cp = new Float32Array([0, 0, 0, 5, 0, 0]);
        const cv = new Float32Array([0.1, 0.9]);
        await envEmpty.py2dmolWorkers.projectToSurfaceAsync({ cacheKey: 'k-miss', surfPositions: sp, surfCentre: [0, 0, 0], cloudPositions: cp, cloudValues: cv }, { cutoff: 10 });
        const miss1 = await envEmpty.py2dmolWorkers.projectToSurfaceAsync({ cacheKey: 'k-miss', surfCentre: [0, 0, 0], cloudValues: cv }, { cutoff: 2 });
        assert.strictEqual(miss1, null);
        const beforeSecondNoGeom = cacheOnlyQueries;
        const miss2 = await envEmpty.py2dmolWorkers.projectToSurfaceAsync({ cacheKey: 'k-miss', surfCentre: [0, 0, 0], cloudValues: cv }, { cutoff: 2 });
        assert.strictEqual(miss2, null);
        assert.strictEqual(cacheOnlyQueries, beforeSecondNoGeom, 'cacheMiss clears knownProjectionKeys so geometryless retry skips worker round-trip');
        envEmpty.py2dmolWorkers.terminate();
        console.log('PASS empty CIF deterministic error & cacheMiss knownProjectionKeys cleanup');
        passed++;
    }

    // 10. AbortSignal cancellation: pre-aborted, mid-parse worker terminate+replace (PF18), queued cancel, and listener cleanup
    {
        const envAbort = loadEnv('ok');
        envAbort.navigator.hardwareConcurrency = 2; // maxPoolSize() = 2
        const createdWorkers = [];
        const OrigWA = envAbort.Worker;
        envAbort.Worker = function TrackedAbortWorker(url) {
            const w = new OrigWA(url);
            createdWorkers.push(w);
            const origPost = w.postMessage;
            w.postMessage = (m, t) => {
                if (m && m.cmd === 'parseAndConvert' && typeof m.text === 'string' && m.text.includes('data_SLOW_PARSE')) {
                    // Simulate a slow CPU-bound worker parse (~800ms) unless terminated
                    w._slowTimer = setTimeout(() => {
                        if (!w._dead) origPost.call(w, m, t);
                    }, 800);
                    return;
                }
                origPost.call(w, m, t);
            };
            const origTerm = w.terminate;
            w.terminate = () => {
                if (w._slowTimer) { clearTimeout(w._slowTimer); w._slowTimer = null; }
                origTerm();
            };
            return w;
        };

        // Spy AbortSignal helper counting addEventListener/removeEventListener pairs
        function trackedSignal(controller) {
            const sig = controller.signal;
            let adds = 0, removes = 0;
            const origAdd = sig.addEventListener.bind(sig);
            const origRem = sig.removeEventListener.bind(sig);
            const wrapped = {
                get aborted() { return sig.aborted; },
                get reason() { return sig.reason; },
                addEventListener(type, fn, opts) { adds++; return origAdd(type, fn, opts); },
                removeEventListener(type, fn, opts) { removes++; return origRem(type, fn, opts); },
                counts: () => ({ adds, removes }),
            };
            return wrapped;
        }

        // 10a. Already-aborted signal rejects with AbortError before creating workers or invoking fallback
        const acPre = new AbortController();
        acPre.abort();
        let preFbCalled = 0;
        await assert.rejects(
            () => envAbort.py2dmolWorkers.parseTextAsync(cifText, { signal: acPre.signal }, () => { preFbCalled++; }),
            (e) => e && e.name === 'AbortError'
        );
        assert.strictEqual(preFbCalled, 0, 'Pre-aborted signal must not invoke main-thread fallback');
        assert.strictEqual(envAbort.py2dmolWorkers.getStats().workersCreated, 0, 'Pre-aborted signal must not spawn workers');
        assert.strictEqual(envAbort.py2dmolWorkers.getStats().dispatched, 0, 'Pre-aborted signal must not increment dispatched');

        // Also check pre-aborted signal when workerBlocked (CSP fallback path)
        const envBlockedPre = loadEnv('csp-sync');
        let blockedPreFb = 0;
        await assert.rejects(
            () => envBlockedPre.py2dmolWorkers.parseTextAsync(cifText, { signal: acPre.signal }, () => { blockedPreFb++; }),
            (e) => e && e.name === 'AbortError'
        );
        assert.strictEqual(blockedPreFb, 0, 'Pre-aborted signal must reject before CSP main-thread fallback');

        // 10b. Saturate all 2 workers with slow parses, cancel worker 1 mid-parse + queued task 3, verify immediate unblocked load
        const slowCif = cifText.replace('data_WORKER_TEST', 'data_SLOW_PARSE');
        const ac1 = new AbortController();
        const sig1 = trackedSignal(ac1);
        const ac2 = new AbortController();
        const sig2 = trackedSignal(ac2);
        const acQueued = new AbortController();
        const sigQueued = trackedSignal(acQueued);

        let fbOnAbort = 0;
        const pSlow1 = envAbort.py2dmolWorkers.parseTextAsync(slowCif, { signal: sig1 }, () => { fbOnAbort++; });
        const pSlow2 = envAbort.py2dmolWorkers.parseTextAsync(slowCif, { signal: sig2 }, () => { fbOnAbort++; });
        const pQueued = envAbort.py2dmolWorkers.parseTextAsync(cifText, { signal: sigQueued }, () => { fbOnAbort++; });

        // Wait one tick so pSlow1 & pSlow2 are dispatched on the 2 workers and pQueued is in taskQueue
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(envAbort.py2dmolWorkers.getStats().activeWorkers, 2);
        const workersBeforeAbort = createdWorkers.length;

        // Cancel queued task: must reject with AbortError without terminating running workers
        acQueued.abort();
        await assert.rejects(() => pQueued, (e) => e && e.name === 'AbortError');
        assert.strictEqual(createdWorkers.filter((w) => w._dead).length, 0, 'Cancelling queued task must not kill active workers');
        assert.strictEqual(sigQueued.counts().adds, 1);
        assert.strictEqual(sigQueued.counts().removes, 1);

        // Cancel active slow task 1: must terminate its worker, replace it, and allow an immediate fast parse (< 250ms, not 800ms)
        const tCancel0 = Date.now();
        ac1.abort();
        await assert.rejects(() => pSlow1, (e) => e && e.name === 'AbortError');
        assert.strictEqual(fbOnAbort, 0, 'Aborted worker parse must not fall back to main thread');
        assert.strictEqual(createdWorkers.filter((w) => w._dead).length, 1, 'Cancelling active worker parse must terminate only the busy worker (PF18)');
        assert.strictEqual(sig1.counts().adds, 1);
        assert.strictEqual(sig1.counts().removes, 1);

        // Immediately run a fast parse while pSlow2 is still hanging on worker 2
        const acFast = new AbortController();
        const sigFast = trackedSignal(acFast);
        const fastRes = await envAbort.py2dmolWorkers.parseTextAsync(cifText, { signal: sigFast });
        const fastElapsedMs = Date.now() - tCancel0;
        assert.strictEqual(envAbort.py2dmolWorkers.getStats().workersCreated, workersBeforeAbort + 1, 'Expected exactly one replacement worker for aborted slot');
        assert(Array.isArray(fastRes) && fastRes.length === 1, 'Subsequent fast parse succeeds while sibling slow worker is still busy');
        assert(fastElapsedMs < 350, `Subsequent load should not be blocked behind cancelled 800ms parse (took ${fastElapsedMs}ms)`);
        assert.strictEqual(sigFast.counts().adds, 1);
        assert.strictEqual(sigFast.counts().removes, 1);

        // Clean up pSlow2 via abort
        ac2.abort();
        await assert.rejects(() => pSlow2, (e) => e && e.name === 'AbortError');
        assert.strictEqual(envAbort.py2dmolWorkers.getStats().activeWorkers, 0);
        assert.strictEqual(sig2.counts().adds, 1);
        assert.strictEqual(sig2.counts().removes, 1);

        envAbort.py2dmolWorkers.terminate();
        console.log('PASS AbortSignal pre-abort, mid-parse worker cancel/replace (PF18), queued cancel, and listener cleanup');
        passed++;
    }

    // 11. W6 parallel per-chain surface sharding & single-chain / CSP fallback preservation
    {
        const mkSurfaceInput = (chainCounts) => {
            let total = 0;
            for (const c of chainCounts) total += c;
            const coords = new Float32Array(total * 3);
            const owners = new Int32Array(total);
            const chains = new Uint16Array(total);
            const chainNames = chainCounts.map((_, ci) => String.fromCharCode(65 + ci));
            let k = 0;
            for (let ci = 0; ci < chainCounts.length; ci++) {
                const ox = (ci % 2) * 35;
                const oy = ((ci / 2) | 0) * 35;
                for (let j = 0; j < chainCounts[ci]; j++) {
                    coords[k * 3] = ox + (j % 10) * 1.4;
                    coords[k * 3 + 1] = oy + (((j / 10) | 0) % 10) * 1.4;
                    coords[k * 3 + 2] = ((j / 100) | 0) * 1.4;
                    owners[k] = ci * 200 + ((j / 8) | 0);
                    chains[k] = ci;
                    k++;
                }
            }
            return { coords, owners, chains, chainNames, caOnly: false };
        };

        const envShard = loadEnv('ok');
        envShard.navigator.hardwareConcurrency = 4;
        const multi4k = mkSurfaceInput([1000, 1000, 1000, 1000]);
        const surfaceOpts = { spacing: 1.8, cancelKey: 'w6-shard' };
        const refSingle = envShard.py2dmolSurfaceMesher.buildGaussianSurface(multi4k, surfaceOpts);
        envShard.py2dmolWorkers.resetStats();
        const shardedMesh = await envShard.py2dmolWorkers.buildSurfaceAsync(multi4k, surfaceOpts);
        const stMulti = envShard.py2dmolWorkers.getStats();
        assert.strictEqual(stMulti.dispatched, 4, 'W6 dispatches 4 shards across workers');
        assert(stMulti.peakActiveWorkers >= 2, `W6 runs shards concurrently (peak=${stMulti.peakActiveWorkers})`);
        assert.strictEqual(stMulti.fallbackCount, 0, 'W6 sharded worker run uses zero fallbacks');
        assert.strictEqual(shardedMesh.vertexCount, refSingle.vertexCount);
        assert.strictEqual(shardedMesh.triCount, refSingle.triCount);
        assert.deepStrictEqual(shardedMesh.centre, refSingle.centre);
        assert.strictEqual(shardedMesh.closed, true);
        assert.strictEqual(Buffer.compare(Buffer.from(shardedMesh.positions.buffer), Buffer.from(refSingle.positions.buffer)), 0);
        assert.strictEqual(Buffer.compare(Buffer.from(shardedMesh.indices.buffer), Buffer.from(refSingle.indices.buffer)), 0);

        // Single-chain >=4000-atom structure still runs on a single worker
        const single4k = mkSurfaceInput([4000]);
        envShard.py2dmolWorkers.resetStats();
        const singleMesh = await envShard.py2dmolWorkers.buildSurfaceAsync(single4k, { spacing: 2.0 });
        const stOne = envShard.py2dmolWorkers.getStats();
        assert(singleMesh && singleMesh.vertexCount > 100);
        assert.strictEqual(stOne.dispatched, 1, 'W6 keeps single-chain complex on 1 worker');
        assert.strictEqual(stOne.peakActiveWorkers, 1);
        envShard.py2dmolWorkers.terminate();

        // Blocked workers (csp-async) fall back cleanly for sharded multi-chain build
        const envCsp = loadEnv('csp-async');
        envCsp.navigator.hardwareConcurrency = 4;
        const cspMesh = await envCsp.py2dmolWorkers.buildSurfaceAsync(multi4k, surfaceOpts);
        const stCsp = envCsp.py2dmolWorkers.getStats();
        assert.strictEqual(stCsp.fallbackCount, 1, 'W6 CSP-blocked shards fall back once to synchronous mesher');
        assert.strictEqual(cspMesh.vertexCount, refSingle.vertexCount);
        assert.strictEqual(cspMesh.triCount, refSingle.triCount);
        envCsp.py2dmolWorkers.terminate();
        console.log('PASS W6 parallel per-chain surface sharding & single-chain / CSP fallback');
        passed++;
    }

    // 12. WORKER-1 + WORKER-8: superseding sharded build with same cancelKey cancels active shards & completes newer build cleanly
    {
        const envSup = loadEnv('ok');
        envSup.navigator.hardwareConcurrency = 4;
        const OrigW = envSup.Worker;
        const spawned = [];
        envSup.Worker = function WrappedSupWorker(url) {
            const w = new OrigW(url);
            spawned.push(w);
            const origPost = w.postMessage.bind(w);
            w.postMessage = (msg, tf) => {
                if (msg && msg.id === '__init_ping__') return origPost(msg, tf);
                const isFirstBatch = spawned.length <= 4;
                setTimeout(() => {
                    if (!w._dead) origPost(msg, tf);
                }, isFirstBatch ? 40 : 0);
            };
            return w;
        };
        const mkMulti = (counts) => {
            let total = 0;
            for (const c of counts) total += c;
            const coords = new Float32Array(total * 3);
            const owners = new Int32Array(total);
            const chains = new Uint16Array(total);
            const chainNames = counts.map((_, ci) => String.fromCharCode(65 + ci));
            let k = 0;
            for (let ci = 0; ci < counts.length; ci++) {
                const ox = (ci % 2) * 35;
                const oy = ((ci / 2) | 0) * 35;
                for (let j = 0; j < counts[ci]; j++) {
                    coords[k * 3] = ox + (j % 10) * 1.4;
                    coords[k * 3 + 1] = oy + (((j / 10) | 0) % 10) * 1.4;
                    coords[k * 3 + 2] = ((j / 100) | 0) * 1.4;
                    owners[k] = ci * 200 + ((j / 8) | 0);
                    chains[k] = ci;
                    k++;
                }
            }
            return { coords, owners, chains, chainNames, caOnly: false };
        };
        const multi4k = mkMulti([1000, 1000, 1000, 1000]);
        const pOld = envSup.py2dmolWorkers.buildSurfaceAsync(multi4k, { spacing: 1.8, cancelKey: 'sup-k' });
        await new Promise((r) => setTimeout(r, 10));
        const activeBeforeSup = spawned.length;
        assert.strictEqual(activeBeforeSup, 4, 'WORKER-1 setup: 4 shard workers active');
        const pNew = envSup.py2dmolWorkers.buildSurfaceAsync(multi4k, { spacing: 2.0, cancelKey: 'sup-k' });
        const [oldRes, newRes] = await Promise.all([pOld, pNew]);
        assert.strictEqual(oldRes, null, 'WORKER-1/8: superseded sharded build returns null cleanly without fallback');
        assert(newRes && newRes.vertexCount > 100, 'WORKER-1/8: superseding sharded build resolves cleanly');
        assert(spawned.slice(0, 4).every((w) => w._dead === true), 'WORKER-1/8: old active shard workers terminated');
        assert.strictEqual(envSup.py2dmolWorkers.getStats().activeWorkers, 0, 'WORKER-1/8: no dangling activeWorkers');
        envSup.py2dmolWorkers.terminate();
        console.log('PASS WORKER-1/8 sharded build cancelByKey & clean replacement');
        passed++;
    }

    // 13. WORKER-2: shared AbortSignal abort across queued & active tasks spawns 0 replacements on empty queue
    {
        const envQ = loadEnv('ok');
        envQ.navigator.hardwareConcurrency = 2;
        const OrigW = envQ.Worker;
        const spawned = [];
        envQ.Worker = function WrappedQWorker(url) {
            const w = new OrigW(url);
            spawned.push(w);
            const origPost = w.postMessage.bind(w);
            w.postMessage = (msg, tf) => {
                if (msg && msg.id === '__init_ping__') return origPost(msg, tf);
                setTimeout(() => {
                    if (!w._dead) origPost(msg, tf);
                }, 400);
            };
            return w;
        };
        const cif = buildTestCif();
        const ac = new AbortController();
        require('events').setMaxListeners(20, ac.signal);
        const tasks = [];
        for (let i = 0; i < 12; i++) {
            tasks.push(envQ.py2dmolWorkers.parseTextAsync(cif, { signal: ac.signal }));
        }
        await new Promise((r) => setTimeout(r, 15));
        const workersBeforeAbort = spawned.length;
        assert.strictEqual(workersBeforeAbort, 2, 'WORKER-2 setup: capped at 2 workers');
        ac.abort();
        const settled = await Promise.allSettled(tasks);
        assert(settled.every((s) => s.status === 'rejected' && s.reason && s.reason.name === 'AbortError'),
            'WORKER-2: all 12 tasks reject with AbortError');
        assert.strictEqual(spawned.length, workersBeforeAbort,
            `WORKER-2: aborting empty queue must spawn 0 replacement workers (created ${spawned.length - workersBeforeAbort})`);
        assert.strictEqual(envQ.py2dmolWorkers.getStats().activeWorkers, 0);
        envQ.py2dmolWorkers.terminate();
        console.log('PASS WORKER-2 lazy abort queue pruning & zero eager replacement spawn');
        passed++;
    }

    // 14. WORKER-3 + WORKER-4: 6-chain >4-worker sharding parity & omitted owners default to -1
    {
        const env6 = loadEnv('ok');
        env6.navigator.hardwareConcurrency = 4;
        const chainCounts = [700, 700, 700, 700, 700, 700];
        const total = chainCounts.reduce((a, b) => a + b, 0);
        const coords = new Float32Array(total * 3);
        const owners = new Int32Array(total);
        const chains = new Uint16Array(total);
        const chainNames = chainCounts.map((_, ci) => String.fromCharCode(65 + ci));
        let k = 0;
        for (let ci = 0; ci < chainCounts.length; ci++) {
            const ox = (ci % 3) * 35;
            const oy = ((ci / 3) | 0) * 35;
            for (let j = 0; j < chainCounts[ci]; j++) {
                coords[k * 3] = ox + (j % 10) * 1.4;
                coords[k * 3 + 1] = oy + (((j / 10) | 0) % 10) * 1.4;
                coords[k * 3 + 2] = ((j / 100) | 0) * 1.4;
                owners[k] = ci * 200 + ((j / 8) | 0);
                chains[k] = ci;
                k++;
            }
        }
        const multi6 = { coords, owners, chains, chainNames, caOnly: false };
        const opts6 = { spacing: 1.8 };
        const ref6 = env6.py2dmolSurfaceMesher.buildGaussianSurface(multi6, opts6);
        env6.py2dmolWorkers.resetStats();
        const got6 = await env6.py2dmolWorkers.buildSurfaceAsync(multi6, opts6);
        assert.strictEqual(env6.py2dmolWorkers.getStats().dispatched, 4, 'WORKER-3: 6 chains packed into 4 shard tasks');
        assert.strictEqual(got6.vertexCount, ref6.vertexCount);
        assert.strictEqual(got6.triCount, ref6.triCount);
        assert.strictEqual(Buffer.compare(Buffer.from(got6.positions.buffer), Buffer.from(ref6.positions.buffer)), 0);
        assert.strictEqual(Buffer.compare(Buffer.from(got6.indices.buffer), Buffer.from(ref6.indices.buffer)), 0);
        assert.strictEqual(Buffer.compare(Buffer.from(got6.normalsOct.buffer), Buffer.from(ref6.normalsOct.buffer)), 0);
        assert.strictEqual(Buffer.compare(Buffer.from(got6.resIds.buffer), Buffer.from(ref6.resIds.buffer)), 0);

        // WORKER-4: omitted owners defaults to -1 (not 0)
        const noOwnInput = {
            coords: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 2, 0]),
            chains: new Uint16Array([0, 0, 0, 0]),
            chainNames: ['A'],
            caOnly: false,
        };
        const noOwnMesh = await env6.py2dmolWorkers.buildSurfaceAsync(noOwnInput, { spacing: 1.5 });
        assert(noOwnMesh && noOwnMesh.resIds && noOwnMesh.resIds.length > 0);
        assert(noOwnMesh.resIds.every((v) => v === -1), 'WORKER-4: omitted owners must default to -1');
        env6.py2dmolWorkers.terminate();
        console.log('PASS WORKER-3/4 6-chain sharding parity & -1 omitted owners');
        passed++;
    }

    // 15. WORKER-6 + WORKER-7 + WORKER-9: PDB worker skip, init-ping guard + onmessageerror eviction, prewarm(0) & empty CIF
    {
        const envMisc = loadEnv('ok');
        const cif = buildTestCif();
        const OrigW = envMisc.Worker;
        const spawned = [];
        let pingOk = true;
        envMisc.Worker = function WrappedMiscWorker(url) {
            const w = new OrigW(url);
            spawned.push(w);
            const origPost = w.postMessage.bind(w);
            w.postMessage = (msg, tf) => {
                if (msg && msg.id === '__init_ping__') {
                    if (pingOk) return origPost(msg, tf);
                    return;
                }
                if (w._injectOnErrorOnce) {
                    w._injectOnErrorOnce = false;
                    setTimeout(() => {
                        if (!w._dead && w.onerror) w.onerror(new Error('transient-worker-crash'));
                    }, 5);
                    return;
                }
                if (w._injectMsgErrOnce) {
                    w._injectMsgErrOnce = false;
                    setTimeout(() => {
                        if (!w._dead && w.onmessageerror) w.onmessageerror(new Error('deser-boom'));
                    }, 5);
                    return;
                }
                return origPost(msg, tf);
            };
            return w;
        };

        // WORKER-9: prewarm(0) spawns 0 workers
        envMisc.py2dmolWorkers.prewarm(0);
        assert.strictEqual(spawned.length, 0, 'WORKER-9: prewarm(0) must spawn 0 workers');

        // WORKER-6: PDB text skips worker dispatch entirely
        const pdbText = [
            'ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 80.00           N  ',
            'ATOM      2  CA  ALA A   1       1.458   0.000   0.000  1.00 80.00           C  ',
            'ATOM      3  C   ALA A   1       2.009   1.420   0.000  1.00 80.00           C  ',
            'END',
        ].join('\n');
        envMisc.py2dmolWorkers.resetStats();
        let pdbFallbackCalls = 0;
        const pdbFrames = await envMisc.py2dmolWorkers.parseTextAsync(pdbText, { format: 'auto' }, (t) => {
            pdbFallbackCalls++;
            const parsed = envMisc.parsePDB(t);
            const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.models) ? parsed.models : [parsed]);
            return list.map((m) => envMisc.convertParsedToFrameData(m));
        });
        assert.strictEqual(pdbFallbackCalls, 1, 'WORKER-6: PDB text routes to synchronous mainFallbackFn');
        assert(Array.isArray(pdbFrames) && pdbFrames.length === 1 && pdbFrames[0].coords.length >= 1, 'WORKER-6: PDB parsed cleanly');
        assert.strictEqual(envMisc.py2dmolWorkers.getStats().dispatched, 0, 'WORKER-6: PDB text skips worker dispatch');
        assert.strictEqual(spawned.length, 0, 'WORKER-6: PDB parse spawned 0 workers');

        // WORKER-7: __init_ping__ marks pool ready so subsequent onerror before first task completion does NOT trip workerBlocked
        envMisc.py2dmolWorkers.prewarm(1);
        await new Promise((r) => setTimeout(r, 15)); // allow __init_ping__ roundtrip
        const wFirst = spawned[0];
        assert(wFirst, 'WORKER-7 setup: 1 prewarmed worker');
        wFirst._injectOnErrorOnce = true;
        await assert.rejects(() => envMisc.py2dmolWorkers.parseTextAsync(cif, {}));
        assert.strictEqual(envMisc.py2dmolWorkers.getStats().workerBlocked, false,
            'WORKER-7: onerror after __init_ping__ must NOT permanently block workers');

        // Subsequent task succeeds on fresh worker
        const recovered = await envMisc.py2dmolWorkers.parseTextAsync(cif, {});
        assert(Array.isArray(recovered) && recovered.length === 1, 'WORKER-7: recovers cleanly after pre-completion crash');

        // WORKER-7: onmessageerror evicts worker slot cleanly and subsequent work still succeeds
        const wLive = spawned.find((w) => !w._dead);
        assert(wLive, 'WORKER-7 setup: live worker present');
        wLive._injectMsgErrOnce = true;
        await assert.rejects(() => envMisc.py2dmolWorkers.parseTextAsync(cif, {}));
        assert.strictEqual(wLive._dead, true, 'WORKER-7: onmessageerror evicts slot cleanly');
        const postMsgErr = await envMisc.py2dmolWorkers.parseTextAsync(cif, {});
        assert(Array.isArray(postMsgErr) && postMsgErr.length === 1, 'WORKER-7: pool recovers after onmessageerror');

        // WORKER-9: empty mmCIF and BinaryCIF align error messages exactly with synchronous loader
        await assert.rejects(
            () => envMisc.py2dmolWorkers.parseTextAsync('data_empty\n', {}),
            (e) => e && String(e.message || e) === 'py2Dmol: that mmCIF has no atom records'
        );
        const bcifErrPool = fs.readFileSync(path.join(ROOT, 'src', 'io', 'worker_pool.js'), 'utf8');
        assert(bcifErrPool.includes("py2Dmol: that BinaryCIF has no atom records"),
            'WORKER-9: worker BCIF empty error must say BinaryCIF, not mmCIF');
        assert(!bcifErrPool.includes('(empty)'),
            'WORKER-9: worker empty error must omit (empty) suffix');

        envMisc.py2dmolWorkers.terminate();
        console.log('PASS WORKER-6/7/9 PDB skip, init-ping & onmessageerror recovery, prewarm(0) & empty CIF');
        passed++;
    }

    // 16. WORKER-5: cold CSP async probe spawns 1 worker, default cold shard cap <= 4, explicit maxShards honored
    {
        const mkMulti = (chainCounts) => {
            let total = 0;
            for (const c of chainCounts) total += c;
            const coords = new Float32Array(total * 3);
            const owners = new Int32Array(total);
            const chains = new Uint16Array(total);
            const chainNames = chainCounts.map((_, ci) => String.fromCharCode(65 + ci));
            let k = 0;
            for (let ci = 0; ci < chainCounts.length; ci++) {
                const ox = (ci % 4) * 35;
                const oy = ((ci / 4) | 0) * 35;
                for (let j = 0; j < chainCounts[ci]; j++) {
                    coords[k * 3] = ox + (j % 10) * 1.4;
                    coords[k * 3 + 1] = oy + (((j / 10) | 0) % 10) * 1.4;
                    coords[k * 3 + 2] = ((j / 100) | 0) * 1.4;
                    owners[k] = ci * 200 + ((j / 8) | 0);
                    chains[k] = ci;
                    k++;
                }
            }
            return { coords, owners, chains, chainNames, caOnly: false };
        };

        const multi4k = mkMulti([1000, 1000, 1000, 1000]);
        const ref4 = loadEnv('ok').py2dmolSurfaceMesher.buildGaussianSurface(multi4k, { spacing: 1.8 });
        const envCspProbe = loadEnv('csp-async');
        envCspProbe.navigator.hardwareConcurrency = 8;
        const cspRes = await envCspProbe.py2dmolWorkers.buildSurfaceAsync(multi4k, { spacing: 1.8 });
        const stCsp = envCspProbe.py2dmolWorkers.getStats();
        assert.strictEqual(stCsp.workersCreated, 1, `WORKER-5: csp-async cold probe must spawn only 1 worker (got ${stCsp.workersCreated})`);
        assert.strictEqual(stCsp.fallbackCount, 1, 'WORKER-5: csp-async cold probe falls back once');
        assert.strictEqual(stCsp.activeWorkers, 0, 'WORKER-5: csp-async leaves zero active workers');
        assert.strictEqual(Buffer.compare(Buffer.from(cspRes.positions.buffer), Buffer.from(ref4.positions.buffer)), 0);
        assert.strictEqual(Buffer.compare(Buffer.from(cspRes.indices.buffer), Buffer.from(ref4.indices.buffer)), 0);
        envCspProbe.py2dmolWorkers.terminate();

        const multi8k = mkMulti([1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);
        const envCap = loadEnv('ok');
        envCap.navigator.hardwareConcurrency = 8;
        const ref8 = envCap.py2dmolSurfaceMesher.buildGaussianSurface(multi8k, { spacing: 1.8 });
        envCap.py2dmolWorkers.resetStats();
        const capped = await envCap.py2dmolWorkers.buildSurfaceAsync(multi8k, { spacing: 1.8 });
        const stCap = envCap.py2dmolWorkers.getStats();
        assert.strictEqual(stCap.dispatched, 4, `WORKER-5: default cold sharding caps at 4 (got ${stCap.dispatched})`);
        assert(stCap.workersCreated <= 4, `WORKER-5: default cold sharding creates <= 4 workers (got ${stCap.workersCreated})`);
        assert.strictEqual(Buffer.compare(Buffer.from(capped.positions.buffer), Buffer.from(ref8.positions.buffer)), 0);
        assert.strictEqual(Buffer.compare(Buffer.from(capped.indices.buffer), Buffer.from(ref8.indices.buffer)), 0);
        envCap.py2dmolWorkers.resetStats();
        const explicit6 = await envCap.py2dmolWorkers.buildSurfaceAsync(multi8k, { spacing: 1.8, maxShards: 6 });
        assert.strictEqual(envCap.py2dmolWorkers.getStats().dispatched, 6, 'WORKER-5: explicit maxShards=6 honored');
        assert.strictEqual(Buffer.compare(Buffer.from(explicit6.positions.buffer), Buffer.from(ref8.positions.buffer)), 0);
        assert.strictEqual(Buffer.compare(Buffer.from(explicit6.indices.buffer), Buffer.from(ref8.indices.buffer)), 0);
        envCap.py2dmolWorkers.terminate();
        console.log('PASS WORKER-5 cold CSP 1-worker probe, default shard cap 4 & maxShards override');
        passed++;
    }

    if (passed !== EXPECTED_CHECKS) {
        console.error(`worker_pool.js: FAIL: ${passed} checks ran, expected ${EXPECTED_CHECKS} - a pass must mean every check ran (update EXPECTED_CHECKS when adding one)`);
        process.exit(1);
    }
    console.log(`worker_pool.js: ${passed}/${EXPECTED_CHECKS} checks OK`);
})();
