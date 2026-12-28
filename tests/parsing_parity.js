/* PARSING PARITY SUITE (PARSE-1..12)
 *
 *     node tests/parsing_parity.js
 *
 * Verifies main-thread and worker parsing parity across PDB, mmCIF, and
 * BinaryCIF for all Wave 4A fixes (PARSE-1..12).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { performance } = require('perf_hooks');

const ROOT = path.dirname(__dirname);
const BUNDLE = path.join(ROOT, 'py2Dmol', 'resources', 'bundles', 'py2Dmol.embed.min.js');

const SOURCES = [
    'src/io/math.js',
    'src/io/sidechains.js',
    'src/io/bonds.js',
    'src/io/bcif.js',
    'src/io/parse_pdb.js',
    'src/io/parse_cif.js',
    'src/io/biounit.js',
    'src/io/parse.js',
    'src/io/parse_bcif.js',
    'src/io/worker_pool.js',
];

function createBundleRealm() {
    let lastBlobSrc = null;
    const ctx = {
        console: { log() {}, info() {}, debug() {}, warn() {}, error() {} },
        Math, Number, String, Array, Object, Boolean, RegExp, Error, TypeError, RangeError,
        Set, Map, WeakMap, WeakSet, Symbol, Date,
        Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
        Float32Array, Float64Array, Uint8ClampedArray, ArrayBuffer, DataView, Promise, JSON,
        TextDecoder, TextEncoder,
        setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
        performance,
        navigator: { hardwareConcurrency: 4, userAgent: 'node' },
        document: {
            createElement: () => ({
                getContext: () => null, style: {}, appendChild() {}, setAttribute() {},
                width: 0, height: 0,
            }),
            addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
            querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
            body: { appendChild() {} }, head: { appendChild() {} },
            currentScript: { src: '' },
        },
        Blob: function Blob(parts, opts) { this.parts = parts; this.type = opts && opts.type; },
        URL: Object.assign(function URL() {}, {
            _n: 0,
            createObjectURL(blob) {
                this._last = blob;
                if (blob && blob.parts) lastBlobSrc = blob.parts.join('');
                return 'blob:mock/' + (++this._n);
            },
            revokeObjectURL() {},
        }),
        Event: function Event() {},
        CustomEvent: function CustomEvent() {},
        addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
        requestAnimationFrame: (f) => setTimeout(f, 0),
    };
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    ctx.Worker = function MockWorker() {
        const wSelf = this;
        const blob = ctx.URL._last;
        const src = (blob && blob.parts) ? blob.parts.join('') : '';
        lastBlobSrc = src;
        wSelf.onmessage = null;
        wSelf.onerror = null;
        wSelf.terminate = () => { wSelf._dead = true; };
        const realm = {
            Math, Number, String, Array, Object, Boolean, RegExp, Error, TypeError, RangeError,
            Set, Map, Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
            Float32Array, Float64Array, ArrayBuffer, DataView, JSON, TextDecoder,
            postMessage(msg, transferList) {
                if (wSelf._dead) return;
                if (Array.isArray(transferList)) {
                    for (const ab of transferList) {
                        if (ab && typeof ab.byteLength === 'number') {
                            try { Object.defineProperty(ab, 'byteLength', { value: 0 }); } catch (_) {}
                        }
                    }
                }
                if (wSelf.onmessage) wSelf.onmessage({ data: msg });
            },
        };
        realm.self = realm;
        vm.runInNewContext(src, realm, { filename: 'worker-blob.js' });
        wSelf.postMessage = (msg, transferList) => {
            if (wSelf._dead) return;
            const transferred = Array.isArray(transferList) ? transferList.slice() : [];
            const clone = (v) => {
                if (ArrayBuffer.isView(v)) {
                    const copy = new v.constructor(v.length);
                    copy.set(v);
                    if (transferred.includes(v.buffer)) {
                        try { Object.defineProperty(v.buffer, 'byteLength', { value: 0 }); } catch (_) {}
                    }
                    return copy;
                }
                if (v && typeof v === 'object' && !Array.isArray(v)) {
                    const o = {};
                    for (const k of Object.keys(v)) o[k] = clone(v[k]);
                    return o;
                }
                return v;
            };
            const data = clone(msg);
            setTimeout(() => {
                if (!wSelf._dead && typeof realm.onmessage === 'function') realm.onmessage({ data });
            }, 0);
        };
    };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(BUNDLE, 'utf8'), ctx, { filename: 'py2Dmol.embed.min.js' });
    return { ctx, getBlobSrc: () => lastBlobSrc };
}

function createSourceRealm() {
    const ctx = {
        console: { log() {}, info() {}, debug() {}, warn() {}, error() {} },
        Math, Number, String, Array, Object, Boolean, RegExp, Error, TypeError, RangeError,
        Set, Map, WeakMap, WeakSet, Symbol, Date,
        Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
        Float32Array, Float64Array, ArrayBuffer, DataView, Promise, JSON,
        TextDecoder, TextEncoder, performance,
        navigator: { hardwareConcurrency: 4 },
        document: { createElement: () => ({ getContext: () => null, style: {} }), addEventListener() {}, removeEventListener() {} },
        addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    };
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    for (const rel of SOURCES) {
        vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
    }
    return ctx;
}

// MsgPack / BinaryCIF minimal builder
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
            else if (b.length < 256) out.push(0xd9, b.length);
            else { out.push(0xda); pushU16(b.length); }
            for (let i = 0; i < b.length; i++) out.push(b[i]);
            return;
        }
        if (v instanceof Uint8Array) {
            if (v.length < 256) out.push(0xc4, v.length);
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
    return {
        name,
        data: {
            data: new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength),
            encoding: [{ kind: 'ByteArray', type: IntDataType.Int32 }],
        },
    };
}

function bcifFloatCol(name, vals, factor, bcifLite) {
    const scaled = new Int32Array(vals.map((v) => Math.round(v * factor)));
    return {
        name,
        data: {
            data: new Uint8Array(scaled.buffer, scaled.byteOffset, scaled.byteLength),
            encoding: [
                { kind: 'FixedPoint', factor, srcType: bcifLite.FloatDataType.Float32 },
                { kind: 'ByteArray', type: bcifLite.IntDataType.Int32 },
            ],
        },
    };
}

function bcifStrCol(name, strs, IntDataType) {
    const uniq = [];
    const idxMap = new Map();
    const indices = new Int32Array(strs.length);
    for (let i = 0; i < strs.length; i++) {
        const s = strs[i];
        if (s === '.' || s === '?' || s === '') { indices[i] = -1; continue; }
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
            data: new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength),
            encoding: [{
                kind: 'StringArray',
                dataEncoding: [{ kind: 'ByteArray', type: IntDataType.Int32 }],
                stringData: uniq.join(''),
                offsetEncoding: [{ kind: 'ByteArray', type: IntDataType.Int32 }],
                offsets: new Uint8Array(offsets.buffer, offsets.byteOffset, offsets.byteLength),
            }],
        },
    };
}

function pdbLine({
    record = 'ATOM  ', serial = 1, atom = ' CA ', alt = ' ', res = 'ALA',
    chain = 'A', seq = '   1', ins = ' ', x = 0, y = 0, z = 0, occ = 1, b = 50, el = ' C',
}) {
    const rec = record.padEnd(6, ' ').slice(0, 6);
    const serStr = String(serial).padStart(5, ' ').slice(-5);
    const atmStr = atom.padEnd(4, ' ').slice(0, 4);
    const altCh = (alt || ' ').slice(0, 1);
    const resStr = res.padStart(3, ' ').slice(-3);
    const chCh = (chain || ' ').slice(0, 1);
    const seqStr = String(seq).padStart(4, ' ').slice(-4);
    const insCh = (ins || ' ').slice(0, 1);
    const xs = x.toFixed(3).padStart(8, ' ');
    const ys = y.toFixed(3).padStart(8, ' ');
    const zs = z.toFixed(3).padStart(8, ' ');
    const oc = occ.toFixed(2).padStart(6, ' ');
    const bf = b.toFixed(2).padStart(6, ' ');
    const elStr = el.padStart(2, ' ').slice(-2);
    return `${rec}${serStr} ${atmStr}${altCh}${resStr} ${chCh}${seqStr}${insCh}   ${xs}${ys}${zs}${oc}${bf}          ${elStr}  `;
}

function posCount(f) {
    if (f.coordsFlat && f.coordsFlat.length) return (f.coordsFlat.length / 3) | 0;
    return f.coords ? f.coords.length : 0;
}

function coordAt(f, i) {
    if (f.coordsFlat && f.coordsFlat.length) {
        return [f.coordsFlat[3 * i], f.coordsFlat[3 * i + 1], f.coordsFlat[3 * i + 2]];
    }
    return f.coords[i];
}

function makeProteinRows(chain, seqStart, nRes, x0, serialStart = 1, authChain = null, authSeqOff = 0) {
    const out = [];
    let ser = serialStart;
    const ac = authChain || chain;
    for (let i = 0; i < nRes; i++) {
        const seq = seqStart + i;
        const aSeq = seq + authSeqOff;
        const x = x0 + i * 3.8;
        const comp = (i % 2 === 0) ? 'ALA' : 'GLY';
        const pts = [
            ['N', 'N', x - 1.2, 0.0, 0.0],
            ['C', 'CA', x, 0.0, 0.0],
            ['C', 'C', x + 1.2, 0.6, 0.0],
            ['O', 'O', x + 1.2, 1.8, 0.0],
        ];
        if (comp === 'ALA') pts.push(['C', 'CB', x, -1.4, 0.3]);
        for (const [el, an, px, py, pz] of pts) {
            out.push(`ATOM ${ser++} ${el} ${an} . ${comp} ${chain} 1 ${seq} ? ${px.toFixed(3)} ${py.toFixed(3)} ${pz.toFixed(3)} 1.00 80.00 ? ${aSeq} ${comp} ${ac} ${an} 1`);
        }
    }
    return { rows: out, nextSerial: ser };
}

const OPER_HDR = [
    'loop_',
    '_pdbx_struct_oper_list.id',
    '_pdbx_struct_oper_list.type',
    '_pdbx_struct_oper_list.name',
    '_pdbx_struct_oper_list.matrix[1][1]', '_pdbx_struct_oper_list.matrix[1][2]', '_pdbx_struct_oper_list.matrix[1][3]', '_pdbx_struct_oper_list.vector[1]',
    '_pdbx_struct_oper_list.matrix[2][1]', '_pdbx_struct_oper_list.matrix[2][2]', '_pdbx_struct_oper_list.matrix[2][3]', '_pdbx_struct_oper_list.vector[2]',
    '_pdbx_struct_oper_list.matrix[3][1]', '_pdbx_struct_oper_list.matrix[3][2]', '_pdbx_struct_oper_list.matrix[3][3]', '_pdbx_struct_oper_list.vector[3]',
];

const CIF_HDR = [
    'loop_',
    '_atom_site.group_PDB',
    '_atom_site.id',
    '_atom_site.type_symbol',
    '_atom_site.label_atom_id',
    '_atom_site.label_alt_id',
    '_atom_site.label_comp_id',
    '_atom_site.label_asym_id',
    '_atom_site.label_entity_id',
    '_atom_site.label_seq_id',
    '_atom_site.pdbx_PDB_ins_code',
    '_atom_site.Cartn_x',
    '_atom_site.Cartn_y',
    '_atom_site.Cartn_z',
    '_atom_site.occupancy',
    '_atom_site.B_iso_or_equiv',
    '_atom_site.pdbx_formal_charge',
    '_atom_site.auth_seq_id',
    '_atom_site.auth_comp_id',
    '_atom_site.auth_asym_id',
    '_atom_site.auth_atom_id',
    '_atom_site.pdbx_PDB_model_num',
];

async function runTests() {
    const { ctx, getBlobSrc } = createBundleRealm();
    const srcCtx = createSourceRealm();
    const api = ctx.py2Dmol;
    const workers = ctx.py2dmolWorkers;
    assert(api && workers, 'bundle exposes py2Dmol and py2dmolWorkers');

    async function bothCif(text, opts) {
        const bBefore = workers.getStats().completed;
        const fMain = api.framesFromText(text, opts);
        const fWork = await api.framesFromTextAsync(text, opts);
        const st = workers.getStats();
        assert(st.completed > bBefore, 'worker executed task');
        assert.strictEqual(st.fallbackCount, 0, 'zero worker fallbacks expected');
        return [fMain, fWork];
    }

    async function bothBcif(bytes, opts) {
        const bBefore = workers.getStats().completed;
        const fMain = api.framesFromText(new ctx.Uint8Array(bytes), opts);
        const fWork = await api.framesFromTextAsync(new ctx.Uint8Array(bytes), opts);
        const st = workers.getStats();
        assert(st.completed > bBefore, 'worker executed bcif task');
        assert.strictEqual(st.fallbackCount, 0, 'zero worker fallbacks expected');
        return [fMain, fWork];
    }

    let passed = 0;
    const check = async (name, fn) => {
        await fn();
        passed++;
        console.log('PASS ' + name);
    };

    // PARSE-1: >256 KB mmCIF split oper_list (before _atom_site) & assembly_gen (after _atom_site)
    await check('PARSE-1 split >256KB oper_list pre + assembly_gen post', async () => {
        const atoms = [];
        let ser = 1;
        // >300 KB of protein residues (>262144 bytes)
        for (let r = 1; r <= 900; r++) {
            const p = makeProteinRows('A', r, 1, r * 3.8, ser);
            atoms.push(...p.rows);
            ser = p.nextSerial;
        }
        const cif = [
            'data_SPLIT',
            '#',
            ...OPER_HDR,
            '1 identity . 1 0 0 0 0 1 0 0 0 0 1 0',
            '2 translation . 1 0 0 100 0 1 0 0 0 0 1 0',
            '#',
            ...CIF_HDR,
            ...atoms,
            '#',
            'loop_',
            '_pdbx_struct_assembly_gen.assembly_id',
            '_pdbx_struct_assembly_gen.oper_expression',
            '_pdbx_struct_assembly_gen.asym_id_list',
            '1 1,2 A',
            '#',
        ].join('\n') + '\n';
        assert(cif.length > 262144, 'fixture exceeds 256 KB');
        const [fMain, fWork] = await bothCif(cif, {});
        assert.strictEqual(posCount(fMain[0]), 1800);
        assert.strictEqual(posCount(fWork[0]), 1800);
        assert(Array.from(fMain[0].chains).includes('A|2'), 'main built copy A|2');
        assert(Array.from(fWork[0].chains).includes('A|2'), 'worker built copy A|2');
    });

    // PARSE-2: water names, PDB ATOM non-polymer ligand, alternate residue dedupe, short-peptide C-N bond
    await check('PARSE-2 waters, PDB ATOM ligand, dual-conformer dedupe, short peptide bond', async () => {
        const prot = makeProteinRows('A', 2, 4, 3.8, 5);
        // Dual conformer at A:1 (A=ALA, B=SER) + alternate waters
        const cif = [
            'data_P2',
            '#',
            ...CIF_HDR,
            'ATOM 1 N N A ALA A 1 1 ? -1.200 0.000 0.000 0.50 80.00 ? 1 ALA A N 1',
            'ATOM 2 C CA A ALA A 1 1 ? 0.000 0.000 0.000 0.50 80.00 ? 1 ALA A CA 1',
            'ATOM 3 N N B SER A 1 1 ? -1.100 0.100 0.000 0.50 80.00 ? 1 SER A N 1',
            'ATOM 4 C CA B SER A 1 1 ? 0.100 0.100 0.000 0.50 80.00 ? 1 SER A CA 1',
            ...prot.rows,
            // Non-HOH waters on chain W
            `HETATM ${prot.nextSerial} O O . WAT W 2 1 ? 50.0 0.0 0.0 1.00 30.00 ? 1 WAT W O 1`,
            `HETATM ${prot.nextSerial + 1} O OW . SOL W 2 2 ? 54.0 0.0 0.0 1.00 30.00 ? 2 SOL W OW 1`,
            `HETATM ${prot.nextSerial + 2} O OH2 . TIP3 W 2 3 ? 58.0 0.0 0.0 1.00 30.00 ? 3 TIP3 W OH2 1`,
            `HETATM ${prot.nextSerial + 3} O O . DOD W 2 4 ? 62.0 0.0 0.0 1.00 30.00 ? 4 DOD W O 1`,
            `HETATM ${prot.nextSerial + 4} O O . SPCE W 2 5 ? 66.0 0.0 0.0 1.00 30.00 ? 5 SPCE W O 1`,
            `HETATM ${prot.nextSerial + 5} O O . T3P W 2 6 ? 70.0 0.0 0.0 1.00 30.00 ? 6 T3P W O 1`,
            '#',
        ].join('\n') + '\n';
        const [fMain, fWork] = await bothCif(cif, {});
        assert.strictEqual(posCount(fMain[0]), 5, 'waters removed & dual-conformer collapsed');
        assert.strictEqual(posCount(fWork[0]), 5, 'worker matches water removal & dedupe');
        assert.strictEqual(fMain[0].position_names[0], 'ALA');
        assert.strictEqual(fWork[0].position_names[0], 'ALA');

        // PDB: same waters + dual conformer + ATOM-tagged HEM ligand
        const pdb = [
            pdbLine({ serial: 1, atom: ' N  ', alt: 'A', res: 'ALA', chain: 'A', seq: 1, x: -1.2, el: 'N' }),
            pdbLine({ serial: 2, atom: ' CA ', alt: 'A', res: 'ALA', chain: 'A', seq: 1, x: 0.0, el: 'C' }),
            pdbLine({ serial: 3, atom: ' N  ', alt: 'B', res: 'SER', chain: 'A', seq: 1, x: -1.1, el: 'N' }),
            pdbLine({ serial: 4, atom: ' CA ', alt: 'B', res: 'SER', chain: 'A', seq: 1, x: 0.1, el: 'C' }),
            pdbLine({ serial: 5, atom: ' CA ', res: 'GLY', chain: 'A', seq: 2, x: 3.8, el: 'C' }),
            pdbLine({ serial: 6, atom: ' CA ', res: 'VAL', chain: 'A', seq: 3, x: 7.6, el: 'C' }),
            pdbLine({ serial: 7, atom: ' CA ', res: 'LEU', chain: 'A', seq: 4, x: 11.4, el: 'C' }),
            pdbLine({ record: 'ATOM  ', serial: 8, atom: ' FE ', res: 'HEM', chain: 'B', seq: 1, x: 20.0, el: 'FE' }),
            pdbLine({ record: 'ATOM  ', serial: 9, atom: ' C1 ', res: 'HEM', chain: 'B', seq: 1, x: 21.5, el: 'C' }),
            pdbLine({ record: 'HETATM', serial: 10, atom: ' O  ', res: 'WAT', chain: 'C', seq: 1, x: 30.0, el: 'O' }),
            pdbLine({ record: 'HETATM', serial: 11, atom: ' O  ', res: 'SOL', chain: 'C', seq: 2, x: 34.0, el: 'O' }),
            pdbLine({ record: 'HETATM', serial: 12, atom: ' O  ', res: 'T3P', chain: 'C', seq: 3, x: 38.0, el: 'O' }),
            'END',
        ].join('\n') + '\n';
        const fp = api.framesFromText(pdb, {});
        assert.strictEqual(posCount(fp[0]), 6, '4 protein res + 2 HEM atoms, waters filtered');
        assert(Array.from(fp[0].position_names).includes('HEM'), 'ATOM-tagged HEM ligand preserved');

        // Short peptide (2 residues -> drawn all-atom with peptide C-N bond)
        const pepCif = [
            'data_PEP',
            '#',
            ...CIF_HDR,
            'ATOM 1 N N . ALA P 1 1 ? -1.200 0.000 0.000 1.00 80.00 ? 1 ALA P N 1',
            'ATOM 2 C CA . ALA P 1 1 ? 0.000 0.000 0.000 1.00 80.00 ? 1 ALA P CA 1',
            'ATOM 3 C C . ALA P 1 1 ? 1.500 0.000 0.000 1.00 80.00 ? 1 ALA P C 1',
            'ATOM 4 O O . ALA P 1 1 ? 2.100 1.100 0.000 1.00 80.00 ? 1 ALA P O 1',
            'ATOM 5 N N . GLY P 1 2 ? 2.830 0.000 0.000 1.00 80.00 ? 2 GLY P N 1',
            'ATOM 6 C CA . GLY P 1 2 ? 4.000 0.000 0.000 1.00 80.00 ? 2 GLY P CA 1',
            'ATOM 7 C C . GLY P 1 2 ? 5.500 0.000 0.000 1.00 80.00 ? 2 GLY P C 1',
            'ATOM 8 O O . GLY P 1 2 ? 6.100 1.100 0.000 1.00 80.00 ? 2 GLY P O 1',
            '#',
            'loop_',
            '_entity_poly_seq.entity_id',
            '_entity_poly_seq.num',
            '_entity_poly_seq.mon_id',
            '1 1 ALA',
            '1 2 GLY',
            '#',
        ].join('\n') + '\n';
        const [pm, pw] = await bothCif(pepCif, {});
        const hasCNBond = (f) => (f.bonds || []).some(([a, b]) => (a === 2 && b === 4) || (a === 4 && b === 2));
        assert(hasCNBond(pm[0]), 'main keeps short peptide C-N bond');
        assert(hasCNBond(pw[0]), 'worker keeps short peptide C-N bond');
    });

    // PARSE-3: Multi-row assembly coalescing on identical operator IDs
    await check('PARSE-3 multi-row op coalescing without duplicates', async () => {
        const aRows = makeProteinRows('A', 1, 4, 0, 1);
        const bRows = makeProteinRows('B', 1, 4, 20, aRows.nextSerial);
        const cif = [
            'data_COALESCE',
            '#',
            ...CIF_HDR,
            ...aRows.rows,
            ...bRows.rows,
            '#',
            'loop_',
            '_pdbx_struct_assembly_gen.assembly_id',
            '_pdbx_struct_assembly_gen.oper_expression',
            '_pdbx_struct_assembly_gen.asym_id_list',
            '1 1 A',
            '1 1 B',
            '#',
            ...OPER_HDR,
            '1 identity . 1 0 0 0 0 1 0 0 0 0 1 0',
            '#',
        ].join('\n') + '\n';
        const [fm, fw] = await bothCif(cif, {});
        assert.strictEqual(posCount(fm[0]), 8);
        assert.strictEqual(posCount(fw[0]), 8);
        assert.deepStrictEqual([...new Set(fm[0].chains)], ['A', 'B']);
        assert.deepStrictEqual([...new Set(fw[0].chains)], ['A', 'B']);
    });

    // PARSE-4: Worker blob excludes main-thread-only helpers
    await check('PARSE-4 worker blob excludes main-only PDB/gzip helpers', async () => {
        const blobSrc = getBlobSrc();
        assert(blobSrc && blobSrc.length > 1000, 'worker blob captured');
        assert(!blobSrc.includes('extractPDBBiounitOperations'), 'PDB biounit parser excluded from worker');
        assert(!blobSrc.includes('decompressGzipBinaryAsync'), 'gzip binary helper excluded from worker');
    });

    // PARSE-5: parseCIFFramesDirect / parseBcifFramesDirect packed 4th argument
    await check('PARSE-5 packed 4th argument in direct CIF and BCIF', async () => {
        const pRows = makeProteinRows('A', 1, 4, 0, 1);
        const cif = ['data_PACKED', '#', ...CIF_HDR, ...pRows.rows, '#'].join('\n') + '\n';
        const packedF = srcCtx.parseCIFFramesDirect(cif, true, null, true);
        const unpackedF = srcCtx.parseCIFFramesDirect(cif, true, null, false);
        assert.strictEqual(Object.prototype.toString.call(packedF[0].coordsFlat), '[object Float64Array]', 'packed CIF yields Float64Array coordsFlat');
        assert(Array.isArray(unpackedF[0].coords) && Array.isArray(unpackedF[0].coords[0]), 'unpacked CIF yields nested coords');
        const b = srcCtx.bcifLite;
        const I = b.IntDataType;
        const bBytes = encodeMsgPack({
            encoder: 'test',
            version: '0.3',
            dataBlocks: [{
                header: 'P5',
                categories: [{
                    name: '_atom_site',
                    rowCount: 4,
                    columns: [
                        bcifStrCol('group_PDB', ['ATOM', 'ATOM', 'ATOM', 'ATOM'], I),
                        bcifIntCol('id', [1, 2, 3, 4], I),
                        bcifStrCol('type_symbol', ['C', 'C', 'C', 'C'], I),
                        bcifStrCol('label_atom_id', ['CA', 'CA', 'CA', 'CA'], I),
                        bcifStrCol('label_comp_id', ['ALA', 'GLY', 'ALA', 'GLY'], I),
                        bcifStrCol('label_asym_id', ['A', 'A', 'A', 'A'], I),
                        bcifIntCol('label_seq_id', [1, 2, 3, 4], I),
                        bcifFloatCol('Cartn_x', [0, 3.8, 7.6, 11.4], 1000, b),
                        bcifFloatCol('Cartn_y', [0, 0, 0, 0], 1000, b),
                        bcifFloatCol('Cartn_z', [0, 0, 0, 0], 1000, b),
                        bcifFloatCol('B_iso_or_equiv', [80, 80, 80, 80], 100, b),
                        bcifIntCol('pdbx_PDB_model_num', [1, 1, 1, 1], I),
                    ],
                }],
            }],
        });
        const bp = srcCtx.parseBcifFramesDirect(bBytes, true, null, true);
        const bu = srcCtx.parseBcifFramesDirect(bBytes, true, null, false);
        assert.strictEqual(Object.prototype.toString.call(bp[0].coordsFlat), '[object Float64Array]', 'packed BCIF yields Float64Array coordsFlat');
        assert(Array.isArray(bu[0].coords) && Array.isArray(bu[0].coords[0]), 'unpacked BCIF yields nested coords');
    });

    // PARSE-6: PDB hybrid-36, insCode, TER restarted numbering, non-numeric resSeq fallback
    await check('PARSE-6 PDB hybrid-36, insCode, TER segment, non-numeric resSeq', async () => {
        const pdb = [
            pdbLine({ serial: 'A0000', atom: ' C1 ', res: 'LIG', chain: 'L', seq: 'A000', x: 0.0, el: 'C' }),
            pdbLine({ serial: 'A0001', atom: ' C2 ', res: 'LIG', chain: 'L', seq: 'A000', x: 1.5, el: 'C' }),
            pdbLine({ serial: 1, atom: ' CA ', res: 'ALA', chain: 'A', seq: 1, x: 10.0, el: 'C' }),
            pdbLine({ serial: 2, atom: ' CA ', res: 'GLY', chain: 'A', seq: 2, x: 13.8, el: 'C' }),
            pdbLine({ serial: 3, atom: ' CA ', res: 'SER', chain: 'A', seq: 3, x: 17.6, el: 'C' }),
            pdbLine({ serial: 4, atom: ' CA ', res: 'VAL', chain: 'A', seq: 10, ins: 'A', x: 21.4, el: 'C' }),
            pdbLine({ serial: 5, atom: ' CA ', res: 'LEU', chain: 'A', seq: 10, ins: 'B', x: 25.2, el: 'C' }),
            'TER',
            pdbLine({ serial: 6, atom: ' CA ', res: 'ILE', chain: 'A', seq: 1, x: 35.0, el: 'C' }),
            pdbLine({ serial: 7, atom: ' CA ', res: 'ASP', chain: 'A', seq: 2, x: 38.8, el: 'C' }),
            pdbLine({ serial: 8, atom: ' CA ', res: 'LYS', chain: 'A', seq: 3, x: 42.6, el: 'C' }),
            pdbLine({ serial: 9, atom: ' CA ', res: 'PHE', chain: 'A', seq: '????', x: 46.4, el: 'C' }),
            'CONECTA0000A0001',
            'END',
        ].join('\n') + '\n';
        const fp = api.framesFromText(pdb, {});
        // 2 ligand atoms + 5 res pre-TER (incl 10A, 10B) + 4 res post-TER = 11 positions
        assert.strictEqual(posCount(fp[0]), 11, 'hybrid-36 + insCode + TER restarted seg + non-numeric seq kept distinct');
        assert(fp[0].bonds && fp[0].bonds.some(([a, b]) => (a === 0 && b === 1) || (a === 1 && b === 0)), 'hybrid-36 CONECT bond resolved');
        for (const r of fp[0].residue_numbers) assert(Number.isFinite(r), 'no NaN in residue_numbers');
    });

    // PARSE-7: PDB REMARK 350 multi-group + BIOMOLECULE 2 + multi-copy CONECT
    await check('PARSE-7 PDB REMARK 350 groups, assembly 2, multi-copy CONECT', async () => {
        const biomt = (row, op, tx) =>
            `REMARK 350   BIOMT${row}   ${op}  ${row === 1 ? '1.000000  0.000000  0.000000' : row === 2 ? '0.000000  1.000000  0.000000' : '0.000000  0.000000  1.000000'}        ${row === 1 ? tx.toFixed(5) : '0.00000'}`;
        const pdb = [
            'REMARK 350 BIOMOLECULE: 1',
            'REMARK 350 APPLY THE FOLLOWING TO CHAINS: A',
            biomt(1, 1, 0), biomt(2, 1, 0), biomt(3, 1, 0),
            biomt(1, 2, 100), biomt(2, 2, 0), biomt(3, 2, 0),
            'REMARK 350 APPLY THE FOLLOWING TO CHAINS: B',
            biomt(1, 3, 200), biomt(2, 3, 0), biomt(3, 3, 0),
            'REMARK 350 BIOMOLECULE: 2',
            'REMARK 350 APPLY THE FOLLOWING TO CHAINS: A',
            biomt(1, 1, 300), biomt(2, 1, 0), biomt(3, 1, 0),
            pdbLine({ serial: 1, atom: ' CA ', res: 'ALA', chain: 'A', seq: 1, x: 1.0, el: 'C' }),
            pdbLine({ serial: 2, atom: ' CA ', res: 'GLY', chain: 'A', seq: 2, x: 4.8, el: 'C' }),
            pdbLine({ serial: 3, atom: ' CA ', res: 'SER', chain: 'A', seq: 3, x: 8.6, el: 'C' }),
            pdbLine({ serial: 4, atom: ' CA ', res: 'VAL', chain: 'A', seq: 4, x: 12.4, el: 'C' }),
            pdbLine({ record: 'HETATM', serial: 5, atom: ' C1 ', res: 'LIG', chain: 'A', seq: 100, x: 2.0, el: 'C' }),
            pdbLine({ record: 'HETATM', serial: 6, atom: ' C2 ', res: 'LIG', chain: 'A', seq: 100, x: 3.5, el: 'C' }),
            pdbLine({ serial: 7, atom: ' CA ', res: 'ALA', chain: 'B', seq: 1, x: 1.0, el: 'C' }),
            pdbLine({ serial: 8, atom: ' CA ', res: 'GLY', chain: 'B', seq: 2, x: 4.8, el: 'C' }),
            pdbLine({ serial: 9, atom: ' CA ', res: 'SER', chain: 'B', seq: 3, x: 8.6, el: 'C' }),
            pdbLine({ serial: 10, atom: ' CA ', res: 'VAL', chain: 'B', seq: 4, x: 12.4, el: 'C' }),
            'CONECT    5    6',
            'END',
        ].join('\n') + '\n';

        const f1 = api.framesFromText(pdb, {});
        assert.strictEqual(posCount(f1[0]), 16, 'BIOMOLECULE 1: A*(1,2)=12 + B*(3)=4');
        assert(f1[0].bonds && f1[0].bonds.length === 2, 'CONECT replicated in both A copies');
        const f2 = api.framesFromText(pdb, { assembly: '2' });
        assert.strictEqual(posCount(f2[0]), 6, 'BIOMOLECULE 2 selects A only');
        assert(Math.abs(coordAt(f2[0], 0)[0] - 301.0) < 1e-2, 'BIOMOLECULE 2 applies +300 X translation');
    });

    // PARSE-8: Key-value CIF biounit (multiline ';' asym_id_list, non-identity single op, non-'1' op id)
    await check('PARSE-8 key-value CIF multiline asym_id_list, non-id op, non-1 op id', async () => {
        const aRows = makeProteinRows('A', 1, 4, 0, 1);
        const bRows = makeProteinRows('B', 1, 4, 20, aRows.nextSerial);
        const cif = [
            'data_KV',
            '#',
            ...CIF_HDR,
            ...aRows.rows,
            ...bRows.rows,
            '#',
            '_pdbx_struct_assembly_gen.assembly_id 1',
            '_pdbx_struct_assembly_gen.oper_expression P',
            '_pdbx_struct_assembly_gen.asym_id_list',
            ';A,',
            'B',
            ';',
            '#',
            '_pdbx_struct_oper_list.id P',
            '_pdbx_struct_oper_list.type translation',
            '_pdbx_struct_oper_list.matrix[1][1] 1',
            '_pdbx_struct_oper_list.matrix[1][2] 0',
            '_pdbx_struct_oper_list.matrix[1][3] 0',
            '_pdbx_struct_oper_list.vector[1] 100',
            '_pdbx_struct_oper_list.matrix[2][1] 0',
            '_pdbx_struct_oper_list.matrix[2][2] 1',
            '_pdbx_struct_oper_list.matrix[2][3] 0',
            '_pdbx_struct_oper_list.vector[2] 0',
            '_pdbx_struct_oper_list.matrix[3][1] 0',
            '_pdbx_struct_oper_list.matrix[3][2] 0',
            '_pdbx_struct_oper_list.matrix[3][3] 1',
            '_pdbx_struct_oper_list.vector[3] 0',
            '#',
        ].join('\n') + '\n';
        const [fm, fw] = await bothCif(cif, {});
        assert.strictEqual(posCount(fm[0]), 8);
        assert.strictEqual(posCount(fw[0]), 8);
        assert(Math.abs(coordAt(fm[0], 0)[0] - 100) < 1e-3, 'main applies kv op P (+100 X)');
        assert(Math.abs(coordAt(fw[0], 0)[0] - 100) < 1e-3, 'worker applies kv op P (+100 X)');
    });

    // PARSE-9: options.assembly (false / id string) + multi-row non-'1' first assembly + BCIF
    await check('PARSE-9 assembly option (false/id) and multi-row non-1 assembly', async () => {
        const aRows = makeProteinRows('A', 1, 4, 0, 1);
        const bRows = makeProteinRows('B', 1, 4, 20, aRows.nextSerial);
        const cif = [
            'data_ASM',
            '#',
            ...CIF_HDR,
            ...aRows.rows,
            ...bRows.rows,
            '#',
            'loop_',
            '_pdbx_struct_assembly_gen.assembly_id',
            '_pdbx_struct_assembly_gen.oper_expression',
            '_pdbx_struct_assembly_gen.asym_id_list',
            'A1 1 A',
            'A1 2 B',
            '2 2 A',
            '#',
            ...OPER_HDR,
            '1 identity . 1 0 0 0 0 1 0 0 0 0 1 0',
            '2 translation . 1 0 0 50 0 1 0 0 0 0 1 0',
            '#',
        ].join('\n') + '\n';
        // Default selects first id 'A1' with BOTH generator rows (A and B|2)
        const [dm, dw] = await bothCif(cif, {});
        assert.strictEqual(posCount(dm[0]), 8);
        assert.strictEqual(posCount(dw[0]), 8);
        assert(Math.abs(coordAt(dm[0], 4)[0] - 70) < 1e-3, 'main kept 2nd row of A1 (+50 X on B at x=20 -> 70)');
        assert(Math.abs(coordAt(dw[0], 4)[0] - 70) < 1e-3, 'worker kept 2nd row of A1');

        // assembly: false skips biounit (B stays at 20)
        const [fmOff, fwOff] = await bothCif(cif, { assembly: false });
        assert(Math.abs(coordAt(fmOff[0], 4)[0] - 20) < 1e-3, 'assembly:false main skips biounit');
        assert(Math.abs(coordAt(fwOff[0], 4)[0] - 20) < 1e-3, 'assembly:false worker skips biounit');

        // assembly: '2' loads only chain A translated +50 X
        const [fm2, fw2] = await bothCif(cif, { assembly: '2' });
        assert.strictEqual(posCount(fm2[0]), 4);
        assert.strictEqual(posCount(fw2[0]), 4);
        assert(Math.abs(coordAt(fm2[0], 0)[0] - 50) < 1e-3, 'assembly:"2" main');
        assert(Math.abs(coordAt(fw2[0], 0)[0] - 50) < 1e-3, 'assembly:"2" worker');
    });

    // PARSE-10: Replicated covale links across copies + disulfides with non-'1' op only
    await check('PARSE-10 replicated covale links & disulfides under op 2 only', async () => {
        const cif = [
            'data_P10',
            '#',
            ...CIF_HDR,
            'ATOM 1 N N . CYS A 1 1 ? -1.200 0.000 0.000 1.00 80.00 ? 1 CYS A N 1',
            'ATOM 2 C CA . CYS A 1 1 ? 0.000 0.000 0.000 1.00 80.00 ? 1 CYS A CA 1',
            'ATOM 3 C C . CYS A 1 1 ? 1.500 0.200 0.000 1.00 80.00 ? 1 CYS A C 1',
            'ATOM 4 O O . CYS A 1 1 ? 2.000 1.300 0.000 1.00 80.00 ? 1 CYS A O 1',
            'ATOM 5 N N . ALA A 1 2 ? 2.600 1.400 0.000 1.00 80.00 ? 2 ALA A N 1',
            'ATOM 6 C CA . ALA A 1 2 ? 3.800 1.400 0.000 1.00 80.00 ? 2 ALA A CA 1',
            'ATOM 7 C C . ALA A 1 2 ? 5.300 1.600 0.000 1.00 80.00 ? 2 ALA A C 1',
            'ATOM 8 O O . ALA A 1 2 ? 5.800 2.700 0.000 1.00 80.00 ? 2 ALA A O 1',
            'ATOM 9 N N . ASN A 1 3 ? 6.400 0.000 0.000 1.00 80.00 ? 3 ASN A N 1',
            'ATOM 10 C CA . ASN A 1 3 ? 7.600 0.000 0.000 1.00 80.00 ? 3 ASN A CA 1',
            'ATOM 11 C C . ASN A 1 3 ? 9.100 0.200 0.000 1.00 80.00 ? 3 ASN A C 1',
            'ATOM 12 O O . ASN A 1 3 ? 9.600 1.300 0.000 1.00 80.00 ? 3 ASN A O 1',
            'ATOM 13 C CB . ASN A 1 3 ? 7.600 1.500 0.000 1.00 80.00 ? 3 ASN A CB 1',
            'ATOM 14 C CG . ASN A 1 3 ? 7.600 2.200 1.200 1.00 80.00 ? 3 ASN A CG 1',
            'ATOM 15 O OD1 . ASN A 1 3 ? 8.600 2.600 1.800 1.00 80.00 ? 3 ASN A OD1 1',
            'ATOM 16 N ND2 . ASN A 1 3 ? 6.500 2.600 1.700 1.00 80.00 ? 3 ASN A ND2 1',
            'ATOM 17 N N . CYS A 1 4 ? 10.200 1.400 0.000 1.00 80.00 ? 4 CYS A N 1',
            'ATOM 18 C CA . CYS A 1 4 ? 11.400 1.400 0.000 1.00 80.00 ? 4 CYS A CA 1',
            'ATOM 19 C C . CYS A 1 4 ? 12.900 1.600 0.000 1.00 80.00 ? 4 CYS A C 1',
            'ATOM 20 O O . CYS A 1 4 ? 13.400 2.700 0.000 1.00 80.00 ? 4 CYS A O 1',
            'HETATM 21 C C1 . NAG B 2 . ? 7.600 3.000 0.000 1.00 40.00 ? 1 NAG B C1 1',
            'HETATM 22 C C2 . NAG B 2 . ? 9.100 3.000 0.000 1.00 40.00 ? 1 NAG B C2 1',
            '#',
            'loop_',
            '_struct_conn.id',
            '_struct_conn.conn_type_id',
            '_struct_conn.ptnr1_label_asym_id',
            '_struct_conn.ptnr1_label_seq_id',
            '_struct_conn.ptnr1_label_atom_id',
            '_struct_conn.ptnr1_auth_seq_id',
            '_struct_conn.ptnr2_label_asym_id',
            '_struct_conn.ptnr2_label_seq_id',
            '_struct_conn.ptnr2_label_atom_id',
            '_struct_conn.ptnr2_auth_seq_id',
            'dis1 disulf A 1 SG 1 A 4 SG 4',
            'cov1 covale A 3 ND2 3 B . C1 1',
            '#',
            'loop_',
            '_pdbx_struct_assembly_gen.assembly_id',
            '_pdbx_struct_assembly_gen.oper_expression',
            '_pdbx_struct_assembly_gen.asym_id_list',
            '1 1,2 A,B',
            '2 2 A',
            '#',
            ...OPER_HDR,
            '1 identity . 1 0 0 0 0 1 0 0 0 0 1 0',
            '2 translation . 1 0 0 50 0 1 0 0 0 0 1 0',
            '#',
        ].join('\n') + '\n';
        const [fm, fw] = await bothCif(cif, {});
        assert.strictEqual(fm[0].covalentLinks.length, 2, 'main emits covalentLinks in both copies');
        assert.strictEqual(fw[0].covalentLinks.length, 2, 'worker emits covalentLinks in both copies');
        assert.strictEqual(fm[0].disulfideResidues.length, 2, 'main disulfides in both copies');
        assert.strictEqual(fw[0].disulfideResidues.length, 2, 'worker disulfides in both copies');

        // Assembly 2 has ONLY op 2 (A|2), no op 1
        const [m2, w2] = await bothCif(cif, { assembly: '2' });
        assert.strictEqual(m2[0].disulfideResidues.length, 1, 'main resolves disulf on single non-1 op');
        assert.strictEqual(w2[0].disulfideResidues.length, 1, 'worker resolves disulf on single non-1 op');
    });

    // PARSE-11: >256 KB mmCIF without '#' separators + trailing loop directly after _atom_site
    await check('PARSE-11 >256KB mmCIF without # separators before trailing categories', async () => {
        const atoms = [];
        let ser = 1;
        for (let r = 1; r <= 900; r++) {
            const p = makeProteinRows('A', r, 1, r * 3.8, ser);
            atoms.push(...p.rows);
            ser = p.nextSerial;
        }
        const cif = [
            'data_NOHASH',
            ...CIF_HDR,
            ...atoms,
            'loop_',
            '_pdbx_struct_assembly_gen.assembly_id',
            '_pdbx_struct_assembly_gen.oper_expression',
            '_pdbx_struct_assembly_gen.asym_id_list',
            '1 1,2 A',
            ...OPER_HDR,
            '1 identity . 1 0 0 0 0 1 0 0 0 0 1 0',
            '2 translation . 1 0 0 80 0 1 0 0 0 0 1 0',
        ].join('\n') + '\n';
        assert(cif.length > 262144, 'no-hash fixture exceeds 256 KB');
        assert(!cif.includes('#'), 'no # separators present');
        const [fm, fw] = await bothCif(cif, {});
        assert.strictEqual(fm.length, 1, 'no phantom extra models from trailing loops');
        assert.strictEqual(fw.length, 1, 'worker no phantom extra models');
        assert.strictEqual(posCount(fm[0]), 1800);
        assert.strictEqual(posCount(fw[0]), 1800);
    });

    // PARSE-12: keepAuthorIds across mmCIF, BinaryCIF, and PDB (default omits)
    await check('PARSE-12 keepAuthorIds on mmCIF, BinaryCIF, and PDB', async () => {
        const prot = makeProteinRows('A', 1, 4, 0, 1, 'X', 15);
        const cif = ['data_AUTH', '#', ...CIF_HDR, ...prot.rows, '#'].join('\n') + '\n';

        const [dm, dw] = await bothCif(cif, {});
        assert.strictEqual(dm[0].auth_chains, undefined, 'default omits auth_chains on main');
        assert.strictEqual(dw[0].auth_chains, undefined, 'default omits auth_chains on worker');
        assert.strictEqual(dm[0].auth_residue_numbers, undefined, 'default omits auth_residue_numbers');

        const [am, aw] = await bothCif(cif, { keepAuthorIds: true });
        assert.deepStrictEqual(Array.from(am[0].chains), ['A', 'A', 'A', 'A']);
        assert.deepStrictEqual(Array.from(am[0].residue_numbers), [1, 2, 3, 4]);
        assert.deepStrictEqual(Array.from(am[0].auth_chains), ['X', 'X', 'X', 'X']);
        assert.deepStrictEqual(Array.from(am[0].auth_residue_numbers), [16, 17, 18, 19]);
        assert.deepStrictEqual(Array.from(aw[0].auth_chains), ['X', 'X', 'X', 'X']);
        assert.deepStrictEqual(Array.from(aw[0].auth_residue_numbers), [16, 17, 18, 19]);

        // BinaryCIF parity for keepAuthorIds & assembly options (PARSE-9 + PARSE-12)
        const b = srcCtx.bcifLite;
        const I = b.IntDataType;
        const bcifMsg = {
            encoder: 'test',
            version: '0.3',
            dataBlocks: [{
                header: 'AUTH_BCIF',
                categories: [{
                    name: '_atom_site',
                    rowCount: 4,
                    columns: [
                        bcifStrCol('group_PDB', ['ATOM', 'ATOM', 'ATOM', 'ATOM'], I),
                        bcifIntCol('id', [1, 2, 3, 4], I),
                        bcifStrCol('type_symbol', ['C', 'C', 'C', 'C'], I),
                        bcifStrCol('label_atom_id', ['CA', 'CA', 'CA', 'CA'], I),
                        bcifStrCol('label_comp_id', ['ALA', 'GLY', 'ALA', 'GLY'], I),
                        bcifStrCol('label_asym_id', ['A', 'A', 'A', 'A'], I),
                        bcifIntCol('label_seq_id', [1, 2, 3, 4], I),
                        bcifStrCol('auth_asym_id', ['X', 'X', 'X', 'X'], I),
                        bcifIntCol('auth_seq_id', [16, 17, 18, 19], I),
                        bcifFloatCol('Cartn_x', [0, 3.8, 7.6, 11.4], 1000, b),
                        bcifFloatCol('Cartn_y', [0, 0, 0, 0], 1000, b),
                        bcifFloatCol('Cartn_z', [0, 0, 0, 0], 1000, b),
                        bcifFloatCol('B_iso_or_equiv', [80, 80, 80, 80], 100, b),
                        bcifIntCol('pdbx_PDB_model_num', [1, 1, 1, 1], I),
                    ],
                }],
            }],
        };
        const bcifBytes = encodeMsgPack(bcifMsg);
        const [bmDef, bwDef] = await bothBcif(bcifBytes, {});
        assert.strictEqual(bmDef[0].auth_chains, undefined);
        assert.strictEqual(bwDef[0].auth_chains, undefined);
        const [bmAuth, bwAuth] = await bothBcif(bcifBytes, { keepAuthorIds: true });
        assert.deepStrictEqual(Array.from(bmAuth[0].auth_chains), ['X', 'X', 'X', 'X']);
        assert.deepStrictEqual(Array.from(bmAuth[0].auth_residue_numbers), [16, 17, 18, 19]);
        assert.deepStrictEqual(Array.from(bwAuth[0].auth_chains), ['X', 'X', 'X', 'X']);
        assert.deepStrictEqual(Array.from(bwAuth[0].auth_residue_numbers), [16, 17, 18, 19]);

        // PDB keepAuthorIds
        const pdb = [
            pdbLine({ serial: 1, atom: ' CA ', res: 'ALA', chain: 'Y', seq: 21, x: 0.0, el: 'C' }),
            pdbLine({ serial: 2, atom: ' CA ', res: 'GLY', chain: 'Y', seq: 22, x: 3.8, el: 'C' }),
            'END',
        ].join('\n') + '\n';
        const fpAuth = api.framesFromText(pdb, { keepAuthorIds: true });
        assert.deepStrictEqual(Array.from(fpAuth[0].auth_chains), ['Y', 'Y']);
        assert.deepStrictEqual(Array.from(fpAuth[0].auth_residue_numbers), [21, 22]);

        // PARSE-12 / N5: multi-op PDB REMARK 350 and CIF fallback apply |op.id suffix to auth_chains
        const pdbMultiOp = [
            'REMARK 350 BIOMOLECULE: 1',
            'REMARK 350 APPLY THE FOLLOWING TO CHAINS: A',
            'REMARK 350   BIOMT1   1  1.000000  0.000000  0.000000        0.00000',
            'REMARK 350   BIOMT2   1  0.000000  1.000000  0.000000        0.00000',
            'REMARK 350   BIOMT3   1  0.000000  0.000000  1.000000        0.00000',
            'REMARK 350   BIOMT1   2  1.000000  0.000000  0.000000       20.00000',
            'REMARK 350   BIOMT2   2  0.000000  1.000000  0.000000        0.00000',
            'REMARK 350   BIOMT3   2  0.000000  0.000000  1.000000        0.00000',
            pdbLine({ serial: 1, atom: ' CA ', res: 'ALA', chain: 'A', seq: 10, x: 0.0, el: 'C' }),
            pdbLine({ serial: 2, atom: ' CA ', res: 'GLY', chain: 'A', seq: 11, x: 3.8, el: 'C' }),
            'END',
        ].join('\n') + '\n';
        const fpMultiAuth = api.framesFromText(pdbMultiOp, { keepAuthorIds: true });
        assert.deepStrictEqual(Array.from(fpMultiAuth[0].chains), ['A', 'A', 'A|2', 'A|2']);
        assert.deepStrictEqual(Array.from(fpMultiAuth[0].auth_chains), ['A', 'A', 'A|2', 'A|2']);

        const pCifFallback = srcCtx.parseCIF(cif, { keepAuthorIds: true });
        const cifOps = srcCtx.extractBiounitOperations(
            [
                'data_FB',
                'loop_',
                '_pdbx_struct_oper_list.id',
                '_pdbx_struct_oper_list.type',
                '_pdbx_struct_oper_list.name',
                '_pdbx_struct_oper_list.matrix[1][1]', '_pdbx_struct_oper_list.matrix[1][2]', '_pdbx_struct_oper_list.matrix[1][3]', '_pdbx_struct_oper_list.vector[1]',
                '_pdbx_struct_oper_list.matrix[2][1]', '_pdbx_struct_oper_list.matrix[2][2]', '_pdbx_struct_oper_list.matrix[2][3]', '_pdbx_struct_oper_list.vector[2]',
                '_pdbx_struct_oper_list.matrix[3][1]', '_pdbx_struct_oper_list.matrix[3][2]', '_pdbx_struct_oper_list.matrix[3][3]', '_pdbx_struct_oper_list.vector[3]',
                '1 identity . 1 0 0 0 0 1 0 0 0 0 1 0',
                '2 translation . 1 0 0 20 0 1 0 0 0 0 1 0',
                'loop_',
                '_pdbx_struct_assembly_gen.assembly_id',
                '_pdbx_struct_assembly_gen.oper_expression',
                '_pdbx_struct_assembly_gen.asym_id_list',
                '1 1,2 A',
            ].join('\n'),
            true,
            null,
            null
        );
        const fbAtoms = srcCtx.applyBiounitOperationsToAtoms(pCifFallback.models[0], cifOps);
        const fbFrame = srcCtx.convertParsedToFrameData(fbAtoms, pCifFallback.modresMap, pCifFallback.chemCompMap, false, pCifFallback.conectMap, null, null, { keepAuthorIds: true });
        assert.deepStrictEqual(Array.from(fbFrame.auth_chains), ['X', 'X', 'X', 'X', 'X|2', 'X|2', 'X|2', 'X|2']);

        // TEST-2: keepHeavyAtoms parity on both mmCIF and BinaryCIF (main vs worker)
        const normVal = (v) => {
            if (ArrayBuffer.isView(v)) return Array.from(v);
            if (Array.isArray(v)) return v.map(normVal);
            if (v && typeof v === 'object') {
                const out = {};
                for (const k of Object.keys(v).sort()) out[k] = normVal(v[k]);
                return out;
            }
            return v;
        };
        const checkHeavyParity = (mFrames, wFrames, label) => {
            assert.strictEqual(mFrames.length, wFrames.length, `${label}: frame count`);
            for (let fi = 0; fi < mFrames.length; fi++) {
                const m = mFrames[fi];
                const w = wFrames[fi];
                const n = posCount(m);
                assert.strictEqual(posCount(w), n, `${label}[${fi}]: posCount`);
                for (let i = 0; i < n; i++) {
                    assert.strictEqual(JSON.stringify(coordAt(m, i)), JSON.stringify(coordAt(w, i)), `${label}[${fi}]: coord[${i}]`);
                }
                for (const key of ['chains', 'position_names', 'position_types', 'heavyAtoms', 'sidechains']) {
                    if (key === 'sidechains' && m[key] == null && w[key] == null) continue;
                    assert.strictEqual(JSON.stringify(normVal(m[key])), JSON.stringify(normVal(w[key])), `${label}[${fi}]: ${key}`);
                }
            }
        };
        const [hmCif, hwCif] = await bothCif(cif, { keepHeavyAtoms: true });
        checkHeavyParity(hmCif, hwCif, 'keepHeavyAtoms mmCIF');
        const [hmBcif, hwBcif] = await bothBcif(bcifBytes, { keepHeavyAtoms: true });
        checkHeavyParity(hmBcif, hwBcif, 'keepHeavyAtoms BinaryCIF');

        // PARSE-8: abutting key-value assembly_gen + oper_list without '#' or blank lines (<256 KB and >256 KB)
        const abutAsm = [
            '_pdbx_struct_assembly_gen.assembly_id 1',
            '_pdbx_struct_assembly_gen.oper_expression 1',
            '_pdbx_struct_assembly_gen.asym_id_list A',
        ].join('\n') + '\n';
        const abutOper = [
            '_pdbx_struct_oper_list.id 1',
            '_pdbx_struct_oper_list.type identity',
            '_pdbx_struct_oper_list.name 1_555',
            '_pdbx_struct_oper_list.matrix[1][1] 1', '_pdbx_struct_oper_list.matrix[1][2] 0', '_pdbx_struct_oper_list.matrix[1][3] 0', '_pdbx_struct_oper_list.vector[1] 0',
            '_pdbx_struct_oper_list.matrix[2][1] 0', '_pdbx_struct_oper_list.matrix[2][2] 1', '_pdbx_struct_oper_list.matrix[2][3] 0', '_pdbx_struct_oper_list.vector[2] 0',
            '_pdbx_struct_oper_list.matrix[3][1] 0', '_pdbx_struct_oper_list.matrix[3][2] 0', '_pdbx_struct_oper_list.matrix[3][3] 1', '_pdbx_struct_oper_list.vector[3] 100',
        ].join('\n') + '\n';
        const abutAtoms = [
            'loop_',
            '_atom_site.group_PDB', '_atom_site.id', '_atom_site.type_symbol', '_atom_site.label_atom_id',
            '_atom_site.label_comp_id', '_atom_site.label_asym_id', '_atom_site.label_seq_id', '_atom_site.auth_seq_id',
            '_atom_site.Cartn_x', '_atom_site.Cartn_y', '_atom_site.Cartn_z', '_atom_site.B_iso_or_equiv', '_atom_site.pdbx_PDB_model_num',
            'ATOM 1 C CA ALA A 1 1 0 0 0 50 1',
            'ATOM 2 C CA ALA A 2 2 3.8 0 0 50 1',
            'ATOM 3 C CA ALA B 1 1 0 10 0 50 1',
            'ATOM 4 C CA ALA B 2 2 3.8 10 0 50 1',
        ].join('\n') + '\n';
        const smallAbutCif = 'data_ABUT\n' + abutAsm + abutOper + abutAtoms;
        const padLine = '# ' + 'x'.repeat(76) + '\n';
        const largeAbutCif = 'data_ABUT\n' + padLine.repeat(Math.ceil(270000 / padLine.length)) + abutAtoms + abutAsm + abutOper;
        for (const [label, text] of [['PARSE-8 <256KB abutting kv', smallAbutCif], ['PARSE-8 >256KB abutting kv', largeAbutCif]]) {
            const [am, aw] = await bothCif(text);
            assert.strictEqual(am[0].chains.join(','), 'A,A', `${label}: main chains`);
            assert.strictEqual(aw[0].chains.join(','), 'A,A', `${label}: worker chains`);
            assert.strictEqual(coordAt(am[0], 0)[2], 100, `${label}: main applies oper vector[3]=100`);
            assert.strictEqual(coordAt(aw[0], 0)[2], 100, `${label}: worker applies oper vector[3]=100`);
        }
    });

    console.log(`parsing_parity.js: ${passed}/${passed} checks OK`);
}

runTests().catch((err) => {
    console.error(err);
    process.exit(1);
});
