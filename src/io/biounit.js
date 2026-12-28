// ============================================================================
// src/io/biounit.js
// -----------------
// AI Context: PDB & mmCIF biological assembly (biounit) extraction and
// coordinate transformation helpers split out of src/io/parse.js.
// Kept as column-zero globals because src/io/worker_pool.js serializes
// _py2dmolInitBiounitOps.toString() into worker blobs.
// ============================================================================

function _py2dmolInitBiounitOps(parseMinimalCifFn) {
function expandOperExpr_light(expr) {
    if (!expr) return [];
    expr = expr.replace(/\s+/g, '');

    function splitTop(s, sep) {
        const out = [];
        let depth = 0;
        let last = 0;
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (c === '(') depth++;
            else if (c === ')') depth--;
            else if (depth === 0 && c === sep) {
                out.push(s.slice(last, i));
                last = i + 1;
            }
        }
        out.push(s.slice(last));
        return out.filter(Boolean);
    }

    // ADJACENT SETS, WRITTEN WITH NO SEPARATOR AT ALL.
    //
    // "(1-60)(61-88)" is a product of two operator sets - 1,680 operators -
    // and it is how large icosahedral assemblies are written; "(X0)(1-60)" is
    // the other common shape. Splitting a part on the letter x, as this did,
    // finds no separator in either, so the whole expression came back as one
    // operator id of "1-60)(61-88", which matches nothing in oper_list. The
    // assembly then silently collapses to the asymmetric unit: 1M4X loaded
    // 1,239 positions of its 2.08 million and said nothing.
    //
    // So groups are taken by bracket structure. A lone x or * between two of
    // them is still accepted, since some writers use one.
    const splitProduct = (p) => {
        const groups = [];
        let k = 0;
        while (k < p.length) {
            if (p[k] === '(') {
                const s = k;
                let depth = 0;
                for (; k < p.length; k++) {
                    if (p[k] === '(') depth++;
                    else if (p[k] === ')') { depth--; if (depth === 0) { k++; break; } }
                }
                groups.push(p.slice(s, k));
            } else {
                const s = k;
                while (k < p.length && p[k] !== '(') k++;
                let term = p.slice(s, k);
                if (term === 'x' || term === '*') continue;
                // a separator hanging off the end of a bare term, as in 1x(2-3)
                if ((term.endsWith('x') || term.endsWith('*')) && k < p.length) {
                    term = term.slice(0, -1);
                }
                if (term) groups.push(term);
            }
        }
        return groups;
    };

    const parts = splitTop(expr, ',');
    const seqs = [];

    for (const p of parts) {
        const groups = splitProduct(p);
        let expanded = groups.map(term => {
            if (term.startsWith('(') && term.endsWith(')')) {
                term = term.slice(1, -1);
            }
            const m = term.match(/^(\d+)-(\d+)$/);
            if (/^\d+$/.test(term)) return [term];
            if (m) {
                const a = +m[1], b = +m[2];
                const out = [];
                const step = a <= b ? 1 : -1;
                for (let k = a; step > 0 ? k <= b : k >= b; k += step) {
                    out.push(String(k));
                }
                return out;
            }
            return term.split(',').filter(Boolean);
        });

        let acc = expanded[0].map(x => [x]);
        for (let i = 1; i < expanded.length; i++) {
            const next = [];
            for (const a of acc) {
                for (const x of expanded[i]) {
                    next.push(a.concat([x]));
                }
            }
            acc = next;
        }
        for (const seq of acc) seqs.push(seq);
    }
    return seqs;
}

/**
 * Parse first biological assembly from PDB/CIF text
 * @param {string} text - Structure file content
 * @returns {object} - {atoms, meta}
 */
// ============================================================================
// UNIFIED BIOUNIT OPERATION EXTRACTION
// ============================================================================

function _coalesceBiounitOps(ops) {
    if (!ops || ops.length <= 1) return ops || [];
    const byKey = new Map();
    const out = [];
    for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        const key = op.id
            + '|' + op.R.map((v) => (Number.isFinite(v) ? v.toFixed(6) : 'nan')).join(',')
            + '|' + op.t.map((v) => (Number.isFinite(v) ? v.toFixed(6) : 'nan')).join(',');
        const prev = byKey.get(key);
        if (!prev) {
            const copy = { id: op.id, R: op.R, t: op.t, chains: Array.isArray(op.chains) ? op.chains.slice() : [] };
            byKey.set(key, copy);
            out.push(copy);
        } else if (prev.chains.length > 0) {
            if (!op.chains || op.chains.length === 0) {
                prev.chains = [];
            } else {
                for (let ci = 0; ci < op.chains.length; ci++) {
                    if (!prev.chains.includes(op.chains[ci])) prev.chains.push(op.chains[ci]);
                }
            }
        }
    }
    return out;
}

/**
 * Multiply two rotation matrices: Rb * Ra
 * @param {Array<number>} Rb - 9-element rotation matrix
 * @param {Array<number>} Ra - 9-element rotation matrix
 * @returns {Array<number>} - 9-element rotation matrix
 */
function multiplyRotationMatrices(Rb, Ra) {
    return [
        Rb[0] * Ra[0] + Rb[1] * Ra[3] + Rb[2] * Ra[6],
        Rb[0] * Ra[1] + Rb[1] * Ra[4] + Rb[2] * Ra[7],
        Rb[0] * Ra[2] + Rb[1] * Ra[5] + Rb[2] * Ra[8],
        Rb[3] * Ra[0] + Rb[4] * Ra[3] + Rb[5] * Ra[6],
        Rb[3] * Ra[1] + Rb[4] * Ra[4] + Rb[5] * Ra[7],
        Rb[3] * Ra[2] + Rb[4] * Ra[5] + Rb[5] * Ra[8],
        Rb[6] * Ra[0] + Rb[7] * Ra[3] + Rb[8] * Ra[6],
        Rb[6] * Ra[1] + Rb[7] * Ra[4] + Rb[8] * Ra[7],
        Rb[6] * Ra[2] + Rb[7] * Ra[5] + Rb[8] * Ra[8],
    ];
}

/**
 * Multiply rotation matrix by translation vector: R * t
 * @param {Array<number>} R - 9-element rotation matrix
 * @param {Array<number>} t - 3-element translation vector
 * @returns {Array<number>} - 3-element translation vector
 */
function multiplyRotationByTranslation(R, t) {
    return [
        R[0] * t[0] + R[1] * t[1] + R[2] * t[2],
        R[3] * t[0] + R[4] * t[1] + R[5] * t[2],
        R[6] * t[0] + R[7] * t[1] + R[8] * t[2],
    ];
}

/**
 * Compose a sequence of biounit operations
 * @param {Array<string>} seq - Sequence of operator IDs
 * @param {Map} opMap - Map of operator ID to {R, t}
 * @returns {object} - Composed {R, t}
 */
function composeBiounitOperations(seq, opMap) {
    // Apply rightmost operator first: (2)(3) means op 3 first, then op 2.
    let R = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    let t = [0, 0, 0];
    for (let s = seq.length - 1; s >= 0; s--) {
        const op = opMap.get(seq[s]);
        if (!op) return null;
        const Rb = op.R, tb = op.t;
        // new = Rb * (R*x + t) + tb = (Rb*R) x + (Rb*t + tb)
        const R_new = multiplyRotationMatrices(Rb, R);
        const Rt = multiplyRotationByTranslation(Rb, t);
        const t_new = [Rt[0] + tb[0], Rt[1] + tb[1], Rt[2] + tb[2]];
        R = R_new;
        t = t_new;
    }
    return { R, t };
}

/**
 * Extract biounit operations from CIF file
 * @param {string} text - CIF file text
 * @returns {Array<object>|null} - Array of {id, R, t, chains} operations or null
 */
function extractCIFBiounitOperations(text, cachedLoops = null, assemblyId = null) {
    const has = text
        ? (re) => re.test(text)
        : (re) => !!cachedLoops && cachedLoops.some(([cols]) => cols.some((c) => re.test(c)));
    if (!has(/_pdbx_struct_assembly_gen\./) || !has(/_pdbx_struct_oper_list\./)) {
        return null;
    }

    let loops;
    if (cachedLoops) {
        loops = cachedLoops;
    } else {
        loops = parseMinimalCifFn
            ? parseMinimalCifFn(text, ['_pdbx_struct_assembly_gen.', '_pdbx_struct_oper_list.'])
            : [];
    }

    const getLoop = (prefix) => loops.find(([cols]) => cols && cols.length > 0 && cols[0].startsWith(prefix));

    const asmL = getLoop('_pdbx_struct_assembly_gen.');
    const operL = getLoop('_pdbx_struct_oper_list.');
    if (!asmL) return null;

    const asmCols = asmL[0];
    const asmRows = asmL[1];

    const opMap = new Map();
    if (operL) {
        const opCols = operL[0];
        const opRows = operL[1];
        const o = (n) => opCols.indexOf(n);
        const idCol = o('_pdbx_struct_oper_list.id');
        for (const r of opRows) {
            const id = idCol >= 0 ? (r[idCol] || '').toString() : '1';
            const R = [
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[1][1]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[1][2]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[1][3]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[2][1]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[2][2]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[2][3]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[3][1]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[3][2]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.matrix[3][3]')])
            ];
            const t = [
                parseFloat(r[o('_pdbx_struct_oper_list.vector[1]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.vector[2]')]),
                parseFloat(r[o('_pdbx_struct_oper_list.vector[3]')])
            ];
            if (Number.isFinite(R[0])) opMap.set(id, { R, t });
        }
    }
    if (!operL && opMap.size === 0) {
        opMap.set('1', { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] });
    }

    const a = (n) => asmCols.indexOf(n);
    const colAsmId = a('_pdbx_struct_assembly_gen.assembly_id');
    const getAsmId = (r) => (colAsmId >= 0 ? String(r[colAsmId] || '').trim() : '1') || '1';
    let candidates;
    if (assemblyId !== null) {
        const wantId = String(assemblyId).trim();
        candidates = asmRows.filter((r) => getAsmId(r) === wantId);
    } else {
        candidates = asmRows.filter((r) => getAsmId(r) === '1');
        if (candidates.length === 0 && asmRows.length > 0) {
            const firstId = getAsmId(asmRows[0]);
            candidates = asmRows.filter((r) => getAsmId(r) === firstId);
        }
    }
    if (candidates.length === 0) return null;

    const operations = [];

    for (const r of candidates) {
        const asymList = (r[a('_pdbx_struct_assembly_gen.asym_id_list')] ||
            r[a('_pdbx_struct_assembly_gen.oper_asym_id_list')] || '').toString();
        const asymIds = asymList.replace(/\s+/g, '').split(',').filter(Boolean);

        const operExpr = (r[a('_pdbx_struct_assembly_gen.oper_expression')] || '').toString();
        const seqs = operExpr ? expandOperExpr_light(operExpr) : [['1']];

        // Deduplicate identical matrices within one generator row only (L8).
        const seenRT = new Set();
        for (const seq of seqs) {
            const composed = composeBiounitOperations(seq, opMap);
            if (!composed) continue;
            const { R, t } = composed;
            const key = R.map(v => Number.isFinite(v) ? v.toFixed(6) : 'nan').join(',') + '|' +
                t.map(v => Number.isFinite(v) ? v.toFixed(6) : 'nan').join(',');
            if (!seenRT.has(key)) {
                seenRT.add(key);
                operations.push({ id: seq.join('*') || '1', R, t, chains: asymIds });
            }
        }
    }

    const coalesced = _coalesceBiounitOps(operations);
    return coalesced.length > 0 ? coalesced : null;
}

function assemblyCopySuffixes(chains) {
    const seen = new Set();
    const out = [];
    let last = null;
    for (const c of chains) {
        if (c === last) continue;
        last = c;
        const k = typeof c === 'string' ? c.indexOf('|') : -1;
        if (k < 0) continue;
        const sfx = c.slice(k);
        if (!seen.has(sfx)) { seen.add(sfx); out.push(sfx); }
    }
    return out;
}

return {
    expandOperExpr_light,
    _coalesceBiounitOps,
    multiplyRotationMatrices,
    multiplyRotationByTranslation,
    composeBiounitOperations,
    extractCIFBiounitOperations,
    assemblyCopySuffixes,
};
}

function extractPDBBiounitOperations(text, assemblyId = null) {
    if (!/REMARK 350/.test(text)) return null;
    const lines = text.split(/\r?\n/);

    const bioMap = new Map();
    let curBioId = null;
    let curGroup = null;
    const ensureGroup = (startNew) => {
        if (!curBioId) curBioId = '1';
        let groups = bioMap.get(curBioId);
        if (!groups) {
            groups = [];
            bioMap.set(curBioId, groups);
        }
        if (startNew || !curGroup) {
            curGroup = { chains: [], chainSet: new Set(), opRows: new Map(), opOrder: [] };
            groups.push(curGroup);
        }
        return curGroup;
    };

    for (const L of lines) {
        if (!L.startsWith('REMARK 350')) continue;
        const bm = /REMARK 350\s+BIOMOLECULE:\s*(\S+)/.exec(L);
        if (bm) {
            curBioId = bm[1];
            if (!bioMap.has(curBioId)) bioMap.set(curBioId, []);
            curGroup = null;
            continue;
        }
        if (!curBioId) continue;
        if (/:/.test(L) && /APPLY THE FOLLOWING TO\s+CHAIN[S]?:/i.test(L)) {
            const grp = ensureGroup(true);
            const after = L.split(':')[1] || '';
            for (const c of after.split(/[, ]+/).map((s) => s.replace(/[^A-Za-z0-9]/g, '').trim()).filter(Boolean)) {
                if (!grp.chainSet.has(c)) { grp.chainSet.add(c); grp.chains.push(c); }
            }
            continue;
        }
        if (/:/.test(L) && /(AND|ALSO)\s+CHAIN[S]?:/i.test(L)) {
            const grp = ensureGroup(false);
            const after = L.split(':')[1] || '';
            for (const c of after.split(/[, ]+/).map((s) => s.replace(/[^A-Za-z0-9]/g, '').trim()).filter(Boolean)) {
                if (!grp.chainSet.has(c)) { grp.chainSet.add(c); grp.chains.push(c); }
            }
            continue;
        }
        if (/REMARK 350\s+BIOMT[123]/.test(L)) {
            const rowChar = L.substring(18, 19);
            const rowNum = parseInt(rowChar, 10);
            const opIdx = parseInt(L.substring(19, 24), 10);
            if (!(rowNum >= 1 && rowNum <= 3) || isNaN(opIdx)) continue;
            const a1 = parseFloat(L.substring(23, 33));
            const a2 = parseFloat(L.substring(33, 43));
            const a3 = parseFloat(L.substring(43, 53));
            const t = parseFloat(L.substring(53, 68));
            if ([a1, a2, a3, t].some((v) => Number.isNaN(v))) continue;
            const grp = ensureGroup(false);
            if (!grp.opRows.has(opIdx)) {
                grp.opRows.set(opIdx, [null, null, null]);
                grp.opOrder.push(opIdx);
            }
            grp.opRows.get(opIdx)[rowNum - 1] = [a1, a2, a3, t];
        }
    }

    if (!bioMap.size) return null;
    const targetId = assemblyId !== null
        ? String(assemblyId).trim()
        : (bioMap.has('1') ? '1' : bioMap.keys().next().value);
    const groups = bioMap.get(targetId);
    if (!groups || !groups.length) return null;

    const ops = [];
    const usedChainOp = new Map();
    for (let gi = 0; gi < groups.length; gi++) {
        const grp = groups[gi];
        for (const k of grp.opOrder) {
            const r = grp.opRows.get(k);
            if (!r || !r[0] || !r[1] || !r[2]) continue;
            const R = [
                r[0][0], r[0][1], r[0][2],
                r[1][0], r[1][1], r[1][2],
                r[2][0], r[2][1], r[2][2],
            ];
            const t = [r[0][3], r[1][3], r[2][3]];
            let opId = String(k);
            const chList = grp.chains.length ? grp.chains : ['*'];
            const collides = chList.some((c) => {
                const s = usedChainOp.get(c);
                return s && s.has(opId);
            });
            if (collides) opId = `${opId}_g${gi + 1}`;
            for (const c of chList) {
                let s = usedChainOp.get(c);
                if (!s) { s = new Set(); usedChainOp.set(c, s); }
                s.add(opId);
            }
            ops.push({ id: opId, R, t, chains: grp.chains.slice() });
        }
    }

    const coalesced = _py2dmolBiounitApi._coalesceBiounitOps(ops);
    return coalesced.length > 0 ? coalesced : null;
}

function applyBiounitOperationsToAtoms(atoms, operations) {
    if (!operations || operations.length === 0) return atoms;
        if (operations.length === 1) {
            const op0 = operations[0];
            const R0 = op0.R, t0v = op0.t;
            if (op0.id === '1'
                && R0[0] === 1 && R0[1] === 0 && R0[2] === 0
                && R0[3] === 0 && R0[4] === 1 && R0[5] === 0
                && R0[6] === 0 && R0[7] === 0 && R0[8] === 1
                && t0v[0] === 0 && t0v[1] === 0 && t0v[2] === 0) {
                if (op0.chains && op0.chains.length > 0) {
                    const want = new Set(op0.chains);
                    const taken = atoms.filter((a) => want.has(a.chain));
                    return taken.length > 0 ? taken : atoms;
                }
                return atoms;
            }
        }

        const out = [];
        for (const op of operations) {
            const R = op.R, t = op.t;
            const r0 = R[0], r1 = R[1], r2 = R[2];
            const r3 = R[3], r4 = R[4], r5 = R[5];
            const r6 = R[6], r7 = R[7], r8 = R[8];
            const t0 = t[0], t1 = t[1], t2 = t[2];
            const opSet = (op.chains && op.chains.length > 0) ? new Set(op.chains) : null;
            const plain = op.id === '1';
            const named = new Map();
            const namedAuth = new Map();
            let lastChain = null;
            let lastTake = true;
            for (let ai = 0; ai < atoms.length; ai++) {
                const atom = atoms[ai];
                const c0 = atom.chain;
                if (opSet !== null) {
                    if (c0 !== lastChain) {
                        lastChain = c0;
                        lastTake = opSet.has(c0);
                    }
                    if (!lastTake) continue;
                }
                let chain = named.get(c0);
                if (chain === undefined) {
                    const base = String(c0 || '');
                    chain = plain ? base : (base + '|' + op.id);
                    named.set(c0, chain);
                }
                const x = atom.x, y = atom.y, z = atom.z;
                const copy = {
                    record: atom.record,
                    atomName: atom.atomName,
                    resName: atom.resName,
                    chain,
                    resSeq: atom.resSeq,
                    x: r0 * x + r1 * y + r2 * z + t0,
                    y: r3 * x + r4 * y + r5 * z + t1,
                    z: r6 * x + r7 * y + r8 * z + t2,
                    b: atom.b,
                    element: atom.element,
                    res_name: atom.res_name,
                    res_seq: atom.res_seq,
                };
                if (atom.altLoc) copy.altLoc = atom.altLoc;
                if (atom.serial !== undefined) copy.serial = atom.serial;
                if (atom.insCode) copy.insCode = atom.insCode;
                if (atom.seg !== undefined) copy.seg = atom.seg;
                if (atom.authChain !== undefined) {
                    let ach = namedAuth.get(atom.authChain);
                    if (ach === undefined) {
                        const baseAch = String(atom.authChain || '');
                        ach = plain ? atom.authChain : (baseAch + '|' + op.id);
                        namedAuth.set(atom.authChain, ach);
                    }
                    copy.authChain = ach;
                }
                if (atom.authSeq !== undefined) copy.authSeq = atom.authSeq;
                out.push(copy);
            }
        }

        return out.length > 0 ? out : atoms;
}
