// ============================================================================
// src/io/parse_cif.js
// -------------------
// AI Context: mmCIF SCANNER & MAIN-THREAD PARSER (_py2dmolInitCifScanner, parseCIF)
// Split out of src/io/parse.js; shares classic global scope.
// ============================================================================
const CC_SPACE = 32;
const CC_TAB = 9;
const CC_LF = 10;
const CC_CR = 13;
const CC_HASH = 35;        // #
const CC_UNDERSCORE = 95;  // _
const CC_QUOTE = 39;      // '
const CC_DQUOTE = 34;     // "
const CC_DOT = 46;        // .
const CC_QMARK = 63;      // ?
const CC_SEMI = 59;       // ; - in column zero, a text field

// Shared zero-closure CIF token/atom/metadata scanner used by both
// main-thread src/io/parse.js and Blob Web Workers in src/io/worker_pool.js.
function _py2dmolInitCifScanner() {
    'use strict';
    const WATER_RESNAMES = new Set([
        'HOH', 'DOD', 'WAT', 'SOL', 'TIP', 'TIP3', 'TIP4', 'T3P', 'T4P', 'SPC', 'SPCE', 'H2O', 'OH2', 'D2O',
    ]);
    function isWaterResName(rn) {
        return !!rn && WATER_RESNAMES.has(rn);
    }
    const _CODE_PRO = (80 << 16) | (82 << 8) | 79;
    const _CODE_HOH = (72 << 16) | (79 << 8) | 72;
    const _WATER_3CODE = new Set(
        ['HOH', 'DOD', 'WAT', 'SOL', 'TIP', 'T3P', 'T4P', 'SPC', 'H2O', 'OH2', 'D2O']
            .map((s) => (s.charCodeAt(0) << 16) | (s.charCodeAt(1) << 8) | s.charCodeAt(2))
    );
    function _isWaterCode4(s, a) {
        const c0 = s.charCodeAt(a), c1 = s.charCodeAt(a + 1), c2 = s.charCodeAt(a + 2), c3 = s.charCodeAt(a + 3);
        // TIP3 / TIP4
        if (c0 === 84 && c1 === 73 && c2 === 80 && (c3 === 51 || c3 === 52)) return true;
        // SPCE
        if (c0 === 83 && c1 === 80 && c2 === 67 && c3 === 69) return true;
        return false;
    }
    const _STD_AA_3CODE = new Set([
        'ALA', 'ARG', 'ASN', 'ASP', 'CYS', 'GLU', 'GLN', 'GLY', 'HIS', 'ILE',
        'LEU', 'LYS', 'MET', 'PHE', 'PRO', 'SER', 'THR', 'TRP', 'TYR', 'VAL'
    ].map((s) => (s.charCodeAt(0) << 16) | (s.charCodeAt(1) << 8) | s.charCodeAt(2)));

    const _PRE_S = new Int32Array(32);
    const _PRE_E = new Int32Array(32);
    const _POW10 = [1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000, 1000000000];
    const _ASCII1 = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i));
    const _I2 = new Array(9216);
    const _I3_K = new Int32Array(4096);
    const _I3_V = new Array(4096);

    function _parseNumSpan(s, a, b) {
        let i = a;
        if (i >= b) return NaN;
        let c = s.charCodeAt(i);
        if (b - a === 1 && (c === 46 || c === 63)) return NaN;
        let neg = false;
        if (c === 45) { neg = true; i++; }
        else if (c === 43) { i++; }
        const d0 = i;
        let intPart = 0;
        while (i < b) {
            const ch = s.charCodeAt(i);
            if (ch >= 48 && ch <= 57) { intPart = intPart * 10 + (ch - 48); i++; }
            else { c = ch; break; }
        }
        if (i >= b) return i > d0 ? (neg ? -intPart : intPart) : (+s.slice(a, b));
        if (c !== 46) return +s.slice(a, b);
        i++;
        const f0 = i;
        const fracLen = b - f0;
        if (fracLen > 9) return +s.slice(a, b);
        let frac = 0;
        while (i < b) {
            const ch = s.charCodeAt(i);
            if (ch >= 48 && ch <= 57) { frac = frac * 10 + (ch - 48); i++; }
            else return +s.slice(a, b);
        }
        if (i === d0 + 1 && fracLen === 0) return NaN;
        const p = _POW10[fracLen];
        const val = (intPart * p + frac) / p;
        return neg ? -val : val;
    }

    function _readStrTok(s, a, b, isQuoted, col, idxRecord) {
        const len = b - a;
        if (len <= 0) return '';
        const c0 = s.charCodeAt(a);
        if (len === 1) {
            if (!isQuoted && (c0 === 46 || c0 === 63)) return '';
            return c0 < 128 ? _ASCII1[c0] : s.slice(a, b);
        }
        if (len === 2) {
            const c1 = s.charCodeAt(a + 1);
            if (c0 >= 32 && c0 < 128 && c1 >= 32 && c1 < 128) {
                const idx2 = (c0 - 32) * 96 + (c1 - 32);
                let st = _I2[idx2];
                if (st === undefined) {
                    st = s.slice(a, b);
                    _I2[idx2] = st;
                }
                return st;
            }
        } else if (len === 3) {
            const c1 = s.charCodeAt(a + 1), c2 = s.charCodeAt(a + 2);
            if (c0 < 128 && c1 < 128 && c2 < 128) {
                const k3 = (c0 << 16) | (c1 << 8) | c2;
                if (k3 > 0) {
                    const slot = Math.imul(k3, 2654435761) >>> 20;
                    if (_I3_K[slot] === k3) return _I3_V[slot];
                    const st = s.slice(a, b);
                    if (_I3_K[slot] === 0) {
                        _I3_K[slot] = k3;
                        _I3_V[slot] = st;
                    }
                    return st;
                }
            }
        } else if (col === idxRecord) {
            if (len === 4 && c0 === 65 && s.charCodeAt(a + 1) === 84 && s.charCodeAt(a + 2) === 79 && s.charCodeAt(a + 3) === 77) return 'ATOM';
            if (len === 6 && c0 === 72 && s.charCodeAt(a + 1) === 69 && s.charCodeAt(a + 2) === 84 && s.charCodeAt(a + 3) === 65 && s.charCodeAt(a + 4) === 84 && s.charCodeAt(a + 5) === 77) return 'HETATM';
        }
        return s.slice(a, b);
    }

    // Phase-split _atom_site row parser: Phase 1 filters water/backbone N/C/O up to dropAfter; Phase 2 extracts remaining wanted columns directly without deferSlices bookkeeping.
    function _readCIFAtomFast(
        s, from, n, wantMask, out, numOut,
        dropAfter, idxRecord, idxAtomName, idxResName, idxEntity, smallEntities, st
    ) {
        const maxCol = wantMask.length;
        const hasSmall = !!(smallEntities && smallEntities.size > 0);
        const dropLimit = (dropAfter >= 0 && dropAfter <= 32) ? (dropAfter < maxCol ? dropAfter : maxCol) : 0;
        let i = from;
        let col = 0;
        let dropMask = 0;
        let resCode3 = 0;
        if (st) { st._authA = 0; st._authB = 0; }

        while (i < n && col < dropLimit) {
            while (i < n && s.charCodeAt(i) <= 32) i++;
            if (i >= n) break;
            const c = s.charCodeAt(i);
            let tokS, tokE, nextI;
            if (c === 39 || c === 34) {
                tokS = ++i;
                while (i < n && s.charCodeAt(i) !== c) i++;
                tokE = -i - 1;
                nextI = i < n ? i + 1 : n;
            } else {
                tokS = i;
                while (i < n && s.charCodeAt(i) > 32) i++;
                tokE = i;
                nextI = i;
            }
            if (col === idxAtomName) {
                const al = i - tokS;
                if (al === 1) {
                    const ac = s.charCodeAt(tokS);
                    if (ac === 78) dropMask = 1;
                    else if (ac === 67 || ac === 79) dropMask = 2;
                } else if (al === 3 && s.charCodeAt(tokS) === 79 && s.charCodeAt(tokS + 1) === 88 && s.charCodeAt(tokS + 2) === 84) {
                    dropMask = 2;
                }
            } else if (col === idxResName) {
                const rl = i - tokS;
                if (rl === 3) {
                    resCode3 = (s.charCodeAt(tokS) << 16) | (s.charCodeAt(tokS + 1) << 8) | s.charCodeAt(tokS + 2);
                    if (_WATER_3CODE.has(resCode3)) return -1;
                } else if (rl === 4 && _isWaterCode4(s, tokS)) {
                    return -1;
                }
            }
            _PRE_S[col] = tokS;
            _PRE_E[col] = tokE;
            i = nextI;
            col++;
        }

        if (dropLimit > 0) {
            if (col === dropAfter) {
                if (resCode3 !== 0 && _WATER_3CODE.has(resCode3)) return -1;
                if (dropMask !== 0 && resCode3 !== 0 && _STD_AA_3CODE.has(resCode3) && !(dropMask === 1 && resCode3 === _CODE_PRO)) {
                    if (idxEntity < 0 || !hasSmall) return -1;
                    const eb = _PRE_E[idxEntity];
                    const q = eb < 0;
                    const ent = _readStrTok(s, _PRE_S[idxEntity], q ? (-eb - 1) : eb, q, idxEntity, idxRecord);
                    if (!smallEntities.has(ent)) return -1;
                }
            }
            for (let k = 0; k < col; k++) {
                const wm = wantMask[k];
                if (wm === 0) continue;
                const a = _PRE_S[k], eb = _PRE_E[k];
                const q = eb < 0;
                const b = q ? (-eb - 1) : eb;
                if (wm === 1) out[k] = _readStrTok(s, a, b, q, k, idxRecord);
                else if (wm === 2) numOut[k] = _parseNumSpan(s, a, b);
                else if (st) { st._authA = a; st._authB = b; }
            }
        }

        while (i < n && col < maxCol) {
            while (i < n && s.charCodeAt(i) <= 32) i++;
            if (i >= n) break;
            const c = s.charCodeAt(i);
            const wm = wantMask[col];
            let tokS, tokE, isQ = false;
            if (c === 39 || c === 34) {
                isQ = true;
                tokS = ++i;
                while (i < n && s.charCodeAt(i) !== c) i++;
                tokE = i;
                if (i < n) i++;
            } else {
                tokS = i;
                while (i < n && s.charCodeAt(i) > 32) i++;
                tokE = i;
            }
            if (wm !== 0) {
                if (wm === 2) numOut[col] = _parseNumSpan(s, tokS, tokE);
                else if (wm === 1) out[col] = _readStrTok(s, tokS, tokE, isQ, col, idxRecord);
                else if (st) { st._authA = tokS; st._authB = tokE; }
            }
            col++;
        }
        return col;
    }

    function _extractCifLoopMetadata(loops, structConn, chemCompBondMap, chemCompMap, smallEntities) {
        const getLoop = (name) => loops.find(([cols]) => cols.includes(name));

        const structConnL = loops.find(([cols]) => cols.length && cols[0].startsWith('_struct_conn.'));
        if (structConnL) {
            const scCols = structConnL[0], scRows = structConnL[1];
            const ccol_ptnr1_label_asym_id = scCols.indexOf('_struct_conn.ptnr1_label_asym_id');
            const ccol_ptnr1_auth_asym_id = scCols.indexOf('_struct_conn.ptnr1_auth_asym_id');
            const ccol_ptnr1_label_seq_id = scCols.indexOf('_struct_conn.ptnr1_label_seq_id');
            const ccol_ptnr1_auth_seq_id = scCols.indexOf('_struct_conn.ptnr1_auth_seq_id');
            const ccol_ptnr1_label_atom_id = scCols.indexOf('_struct_conn.ptnr1_label_atom_id');

            const ccol_ptnr2_label_asym_id = scCols.indexOf('_struct_conn.ptnr2_label_asym_id');
            const ccol_ptnr2_auth_asym_id = scCols.indexOf('_struct_conn.ptnr2_auth_asym_id');
            const ccol_ptnr2_label_seq_id = scCols.indexOf('_struct_conn.ptnr2_label_seq_id');
            const ccol_ptnr2_auth_seq_id = scCols.indexOf('_struct_conn.ptnr2_auth_seq_id');
            const ccol_ptnr2_label_atom_id = scCols.indexOf('_struct_conn.ptnr2_label_atom_id');

            const ccol_conn_type_id = scCols.indexOf('_struct_conn.conn_type_id');

            const getCol = (row, labelIdx, authIdx) => {
                if (labelIdx >= 0 && row[labelIdx] && row[labelIdx] !== '?' && row[labelIdx] !== '.') return row[labelIdx];
                if (authIdx >= 0 && row[authIdx] && row[authIdx] !== '?' && row[authIdx] !== '.') return row[authIdx];
                return null;
            };

            for (const row of scRows) {
                const type = ccol_conn_type_id >= 0 ? row[ccol_conn_type_id] : 'covale';
                if (type && (type === 'covale' || type === 'disulf')) {
                    const chain1 = getCol(row, ccol_ptnr1_label_asym_id, ccol_ptnr1_auth_asym_id);
                    const seq1 = getCol(row, ccol_ptnr1_label_seq_id, ccol_ptnr1_auth_seq_id);
                    const atom1 = row[ccol_ptnr1_label_atom_id];

                    const chain2 = getCol(row, ccol_ptnr2_label_asym_id, ccol_ptnr2_auth_asym_id);
                    const seq2 = getCol(row, ccol_ptnr2_label_seq_id, ccol_ptnr2_auth_seq_id);
                    const atom2 = row[ccol_ptnr2_label_atom_id];

                    if (chain1 && atom1 && chain2 && atom2) {
                        structConn.push({
                            chain1, seq1: parseInt(seq1), atom1,
                            chain2, seq2: parseInt(seq2), atom2,
                            type
                        });
                    }
                }
            }
        }

        const chemCompBondL = loops.find(([cols]) => cols.length && cols[0].startsWith('_chem_comp_bond.'));
        if (chemCompBondL) {
            const ccbCols = chemCompBondL[0], ccbRows = chemCompBondL[1];
            const ccol_comp_id = ccbCols.indexOf('_chem_comp_bond.comp_id');
            const ccol_atom_id_1 = ccbCols.indexOf('_chem_comp_bond.atom_id_1');
            const ccol_atom_id_2 = ccbCols.indexOf('_chem_comp_bond.atom_id_2');
            const ccol_value_order = ccbCols.indexOf('_chem_comp_bond.value_order');
            const ccol_pdbx_value_order = ccbCols.indexOf('_chem_comp_bond.pdbx_value_order');

            for (const row of ccbRows) {
                const compId = row[ccol_comp_id];
                const atom1 = row[ccol_atom_id_1];
                const atom2 = row[ccol_atom_id_2];

                const orderStr = (ccol_pdbx_value_order >= 0 && row[ccol_pdbx_value_order] && row[ccol_pdbx_value_order] !== '?')
                    ? row[ccol_pdbx_value_order]
                    : (ccol_value_order >= 0 ? row[ccol_value_order] : 'SING');

                if (compId && atom1 && atom2) {
                    if (!chemCompBondMap.has(compId)) {
                        chemCompBondMap.set(compId, []);
                    }
                    let order = 1;
                    const orderUpper = String(orderStr).toUpperCase();
                    if (orderUpper.includes('DOUB')) order = 2;
                    else if (orderUpper.includes('TRIP')) order = 3;
                    else if (orderUpper.includes('AROM')) order = 1;

                    chemCompBondMap.get(compId).push({
                        atom1,
                        atom2,
                        order
                    });
                }
            }
        }

        const chemCompL = loops.find(([cols]) => cols.length && cols[0].startsWith('_chem_comp.'));
        if (chemCompL) {
            const chemCompCols = chemCompL[0], chemCompRows = chemCompL[1];
            const ccol_id = chemCompCols.indexOf('_chem_comp.id');
            const ccol_type = chemCompCols.indexOf('_chem_comp.type');
            const ccol_mon_nstd = chemCompCols.indexOf('_chem_comp.mon_nstd_flag');

            if (ccol_id >= 0 && ccol_type >= 0) {
                for (const row of chemCompRows) {
                    const resName = row[ccol_id]?.trim();
                    const type = row[ccol_type]?.trim();
                    const mon_nstd = ccol_mon_nstd >= 0 ? row[ccol_mon_nstd]?.trim() : null;

                    if (resName && type) {
                        let mappedType = null;
                        if (type.includes('RNA linking')) {
                            mappedType = 'R';
                        } else if (type.includes('DNA linking')) {
                            mappedType = 'D';
                        } else if (type.includes('peptide linking') || type.includes('L-peptide linking')) {
                            mappedType = 'P';
                        }

                        const isModified = mon_nstd === 'n' || mon_nstd === 'y' || mon_nstd === 'Y';
                        chemCompMap.set(resName, { type: mappedType, isModified, originalType: type });
                    }
                }
            }
        }

        const SMALL_ENTITY_MONOMERS = 8;
        const epsL = loops.find(([cols]) => cols.length && cols[0].startsWith('_entity_poly_seq.'));
        if (epsL) {
            const c = epsL[0], rows = epsL[1];
            const ei = c.indexOf('_entity_poly_seq.entity_id');
            const per = new Map();
            if (ei >= 0) {
                for (const r of rows) {
                    const id = r[ei];
                    if (id !== undefined) per.set(id, (per.get(id) || 0) + 1);
                }
            }
            for (const [id, n] of per) if (n <= SMALL_ENTITY_MONOMERS) smallEntities.add(id);
        }
    }
    function tokenizeRange(s, from, n) {
        const toks = [];
        let i = from;
        while (i < n) {
            let c = 0;
            while (i < n && ((c = s.charCodeAt(i)) === 32 || c === 9 || c === 13 || c === 10)) i++;
            if (i >= n) break;
            if (c === 39 || c === 34) {
                let j = ++i;
                while (j < n && s.charCodeAt(j) !== c) j++;
                toks.push(s.slice(i, j));
                i = j < n ? j + 1 : n;
            } else {
                let j = i;
                while (j < n && (c = s.charCodeAt(j)) !== 32 && c !== 9 && c !== 13 && c !== 10) j++;
                const t = s.slice(i, j);
                toks.push((t === '.' || t === '?') ? '' : t);
                i = j;
            }
        }
        return toks;
    }

    function readItemBlock(text, hit, seenHdrs) {
        const n = text.length;
        let e0 = text.indexOf('\n', hit); if (e0 < 0) e0 = n;
        if (e0 > hit && text.charCodeAt(e0 - 1) === 13) e0--;
        let hf = hit;
        while (hf < e0 && (text.charCodeAt(hf) === 32 || text.charCodeAt(hf) === 9)) hf++;
        if (hf >= e0 || text.charCodeAt(hf) !== 95) return null;
        const dotPos = text.indexOf('.', hf);
        if (dotPos <= hf) return null;
        const catPfx = text.slice(hf, dotPos + 1);
        let catStart = hit;
        while (catStart > 0) {
            const prevEol = text.lastIndexOf('\n', catStart - 2);
            const above = prevEol < 0 ? 0 : prevEol + 1;
            let ae = text.indexOf('\n', above); if (ae < 0) ae = n;
            if (ae > above && text.charCodeAt(ae - 1) === 13) ae--;
            let q = above;
            while (q < ae && (text.charCodeAt(q) === 32 || text.charCodeAt(q) === 9)) q++;
            if (q >= ae || !text.startsWith(catPfx, q)) break;
            catStart = above;
        }
        if (seenHdrs.has(catStart)) return null;
        seenHdrs.add(catStart);
        const cols = [], row = [];
        let cur = catStart;
        while (cur < n) {
            let eol = text.indexOf('\n', cur); if (eol < 0) eol = n;
            const end = (eol > cur && text.charCodeAt(eol - 1) === 13) ? eol - 1 : eol;
            let q = cur;
            while (q < end && (text.charCodeAt(q) === 32 || text.charCodeAt(q) === 9)) q++;
            if (q === end) { cur = eol + 1; continue; }
            if (!text.startsWith(catPfx, q)) break;
            seenHdrs.add(cur);
            let te = q;
            while (te < end && text.charCodeAt(te) > 32) te++;
            const tag = text.slice(q, te);
            cur = eol + 1;
            let val = '';
            let rq = te;
            while (rq < end && (text.charCodeAt(rq) === 32 || text.charCodeAt(rq) === 9)) rq++;
            if (rq < end) {
                const toks = tokenizeRange(text, rq, end);
                if (toks.length) val = toks[0];
            } else {
                while (cur < n) {
                    let e2 = text.indexOf('\n', cur); if (e2 < 0) e2 = n;
                    const end2 = (e2 > cur && text.charCodeAt(e2 - 1) === 13) ? e2 - 1 : e2;
                    if (cur < end2 && text.charCodeAt(cur) === 59) {
                        const parts = [text.slice(cur + 1, end2)];
                        cur = e2 + 1;
                        while (cur < n) {
                            const l3 = cur;
                            let e3 = text.indexOf('\n', cur); if (e3 < 0) e3 = n;
                            const end3 = (e3 > l3 && text.charCodeAt(e3 - 1) === 13) ? e3 - 1 : e3;
                            cur = e3 + 1;
                            if (l3 < end3 && text.charCodeAt(l3) === 59) break;
                            parts.push(text.slice(l3, end3));
                        }
                        val = parts.join('\n').trim();
                        break;
                    }
                    let vq = cur;
                    while (vq < end2 && (text.charCodeAt(vq) === 32 || text.charCodeAt(vq) === 9)) vq++;
                    if (vq === end2) { cur = e2 + 1; continue; }
                    const vc = text.charCodeAt(vq);
                    if (vc === 35 || vc === 95 || text.startsWith('loop_', vq) || text.startsWith('data_', vq)) break;
                    const toks = tokenizeRange(text, vq, end2);
                    if (toks.length) val = toks[0];
                    cur = e2 + 1;
                    break;
                }
            }
            cols.push(tag);
            row.push(val);
        }
        return cols.length ? { loop: [cols, [row]], nextPos: cur } : null;
    }

    function parseLoopsLight(text, prefixes, maxScanPos) {
        const n = text.length;
        const limit = (maxScanPos !== undefined && maxScanPos < n) ? maxScanPos : n;
        const loops = [];
        const seenHdrs = new Set();
        for (const pref of prefixes) {
            let p = 0;
            while (p < limit) {
                let hit = text.indexOf(pref, p);
                if (hit < 0 || hit >= limit) break;
                if (hit > 0 && text.charCodeAt(hit - 1) !== 10) {
                    let k = hit - 1, ls = 0;
                    while (k >= 0) {
                        const c = text.charCodeAt(k);
                        if (c === 10) { ls = k + 1; break; }
                        if (c !== 32 && c !== 9) { ls = -1; break; }
                        k--;
                    }
                    if (ls < 0) {
                        const nl = text.indexOf('\n', hit);
                        p = nl < 0 ? limit : nl + 1;
                        continue;
                    }
                    hit = ls;
                }
                if (seenHdrs.has(hit)) {
                    const nl = text.indexOf('\n', hit);
                    p = nl < 0 ? limit : nl + 1;
                    continue;
                }
                let blkStart = hit;
                while (blkStart > 0) {
                    const prevEol = text.lastIndexOf('\n', blkStart - 2);
                    const ls = prevEol < 0 ? 0 : prevEol + 1;
                    let le = text.indexOf('\n', ls); if (le < 0) le = n;
                    let end = (le > ls && text.charCodeAt(le - 1) === 13) ? le - 1 : le;
                    let q = ls;
                    while (q < end && (text.charCodeAt(q) === 32 || text.charCodeAt(q) === 9)) q++;
                    if (q < end && text.charCodeAt(q) === 95) { blkStart = ls; continue; }
                    break;
                }
                let isLoop = false;
                if (blkStart > 0) {
                    const prevEol = text.lastIndexOf('\n', blkStart - 2);
                    const loopLs = prevEol < 0 ? 0 : prevEol + 1;
                    if (text.startsWith('loop_', loopLs) || /^\s*loop_\s*$/i.test(text.slice(loopLs, blkStart))) isLoop = true;
                }
                if (!isLoop) {
                    const itemRes = readItemBlock(text, hit, seenHdrs);
                    if (itemRes) {
                        if (prefixes.some((px) => itemRes.loop[0][0].startsWith(px))) loops.push(itemRes.loop);
                        p = itemRes.nextPos;
                    } else {
                        const nl = text.indexOf('\n', hit);
                        p = nl < 0 ? limit : nl + 1;
                    }
                    continue;
                }
                if (seenHdrs.has(blkStart)) {
                    const nl = text.indexOf('\n', hit);
                    p = nl < 0 ? limit : nl + 1;
                    continue;
                }
                seenHdrs.add(blkStart);
                const cols = [];
                let cur = blkStart;
                while (cur < n) {
                    let eol = text.indexOf('\n', cur); if (eol < 0) eol = n;
                    let end = (eol > cur && text.charCodeAt(eol - 1) === 13) ? eol - 1 : eol;
                    let q = cur;
                    while (q < end && (text.charCodeAt(q) === 32 || text.charCodeAt(q) === 9)) q++;
                    if (q < end && text.charCodeAt(q) === 95) {
                        while (end > q && text.charCodeAt(end - 1) <= 32) end--;
                        cols.push(text.slice(q, end));
                        cur = eol + 1;
                    } else break;
                }
                if (!cols.length || !prefixes.some((px) => cols[0].startsWith(px))) { p = cur; continue; }
                const rows = [];
                let row = [];
                while (cur < n) {
                    let eol = text.indexOf('\n', cur); if (eol < 0) eol = n;
                    let end = (eol > cur && text.charCodeAt(eol - 1) === 13) ? eol - 1 : eol;
                    const first = cur < end ? text.charCodeAt(cur) : 0;
                    if (first === 59) {
                        const parts = [text.slice(cur + 1, end)];
                        cur = eol + 1;
                        while (cur < n) {
                            let e2 = text.indexOf('\n', cur); if (e2 < 0) e2 = n;
                            const end2 = (e2 > cur && text.charCodeAt(e2 - 1) === 13) ? e2 - 1 : e2;
                            if (cur < end2 && text.charCodeAt(cur) === 59) { cur = e2 + 1; break; }
                            parts.push(text.slice(cur, end2));
                            cur = e2 + 1;
                        }
                        row.push(parts.join('\n').trim());
                        if (row.length >= cols.length) { rows.push(row); row = []; }
                        continue;
                    }
                    let q = cur;
                    while (q < end && (text.charCodeAt(q) === 32 || text.charCodeAt(q) === 9)) q++;
                    if (q === end) { cur = eol + 1; continue; }
                    const qc = text.charCodeAt(q);
                    if (qc === 35 || qc === 95 || text.startsWith('loop_', q) || text.startsWith('data_', q)) {
                        if (qc === 35) { cur = eol + 1; break; }
                        break;
                    }
                    const vals = tokenizeRange(text, q, end);
                    for (let k = 0; k < vals.length; k++) {
                        row.push(vals[k]);
                        if (row.length >= cols.length) { rows.push(row); row = []; }
                    }
                    cur = eol + 1;
                }
                if (row.length > 0 && row.length < cols.length) rows.push(row);
                loops.push([cols, rows]);
                p = cur;
            }
        }
        return loops;
    }
    return {
        isWaterCode4: _isWaterCode4,
        isWaterResName,
        parseNumSpan: _parseNumSpan,
        readStrTok: _readStrTok,
        readCIFAtomFast: _readCIFAtomFast,
        extractCifLoopMetadata: _extractCifLoopMetadata,
        tokenizeRange,
        readItemBlock,
        parseLoopsLight,
    };
}
const _cifScanner = _py2dmolInitCifScanner();
const _parseNumSpan = _cifScanner.parseNumSpan;
const _readStrTok = _cifScanner.readStrTok;
const _readCIFAtomFast = _cifScanner.readCIFAtomFast;
const _extractCifLoopMetadata = _cifScanner.extractCifLoopMetadata;

let _CIF_TOK_S = new Int32Array(64);
let _CIF_TOK_E = new Int32Array(64);
let _CIF_TOK_Q = new Uint8Array(64);

function _scanLineNthTokIsOtherConn(s, from, n, targetIdx) {
    let i = from;
    let count = 0;
    while (i < n) {
        let c = s.charCodeAt(i);
        while (i < n && (c === 32 || c === 9 || c === 13 || c === 10)) c = s.charCodeAt(++i);
        if (i >= n) break;
        let tokS, tokE, quoted = false;
        if (c === 39 || c === 34) {
            tokS = ++i;
            while (i < n && s.charCodeAt(i) !== c) i++;
            tokE = i;
            if (i < n) i++;
            quoted = true;
        } else {
            tokS = i;
            while (i < n) {
                const d = s.charCodeAt(i);
                if (d === 32 || d === 9 || d === 13 || d === 10) break;
                i++;
            }
            tokE = i;
        }
        if (count === targetIdx) {
            return !quoted && _tokIsCovaleOrDisulf(s, tokS, tokE) === 0;
        }
        count++;
    }
    return false;
}

function _scanLineTokSpans(s, from, n) {
    let i = from;
    let count = 0;
    while (i < n) {
        let c = s.charCodeAt(i);
        while (i < n && (c === 32 || c === 9 || c === 13 || c === 10)) c = s.charCodeAt(++i);
        if (i >= n) break;
        if (count >= _CIF_TOK_S.length) {
            const cap = _CIF_TOK_S.length * 2;
            const ns = new Int32Array(cap); ns.set(_CIF_TOK_S); _CIF_TOK_S = ns;
            const ne = new Int32Array(cap); ne.set(_CIF_TOK_E); _CIF_TOK_E = ne;
            const nq = new Uint8Array(cap); nq.set(_CIF_TOK_Q); _CIF_TOK_Q = nq;
        }
        if (c === 39 || c === 34) {
            let j = ++i;
            while (j < n && s.charCodeAt(j) !== c) j++;
            _CIF_TOK_S[count] = i;
            _CIF_TOK_E[count] = j;
            _CIF_TOK_Q[count] = 1;
            count++;
            i = j < n ? j + 1 : n;
        } else {
            let j = i;
            for (;;) {
                if (j >= n) break;
                const d = s.charCodeAt(j);
                if (d === 32 || d === 9 || d === 13 || d === 10) break;
                j++;
            }
            _CIF_TOK_S[count] = i;
            _CIF_TOK_E[count] = j;
            _CIF_TOK_Q[count] = 0;
            count++;
            i = j;
        }
    }
    return count;
}

function _tokSpanStr(s, idx) {
    const a = _CIF_TOK_S[idx], b = _CIF_TOK_E[idx];
    if (_CIF_TOK_Q[idx] === 0 && b - a === 1) {
        const c0 = s.charCodeAt(a);
        if (c0 === 46 || c0 === 63) return '';
    }
    return _readStrTok(s, a, b, _CIF_TOK_Q[idx] !== 0, 0, -1);
}

function _tokIsCovaleOrDisulf(s, a, b) {
    if (b - a !== 6) return 0;
    const c0 = s.charCodeAt(a);
    if (c0 === 99 && s.charCodeAt(a + 1) === 111 && s.charCodeAt(a + 2) === 118
        && s.charCodeAt(a + 3) === 97 && s.charCodeAt(a + 4) === 108 && s.charCodeAt(a + 5) === 101) return 1;
    if (c0 === 100 && s.charCodeAt(a + 1) === 105 && s.charCodeAt(a + 2) === 115
        && s.charCodeAt(a + 3) === 117 && s.charCodeAt(a + 4) === 108 && s.charCodeAt(a + 5) === 102) return 2;
    return 0;
}

function _tokSpanVal(s, idx) {
    if (idx < 0) return null;
    const v = _tokSpanStr(s, idx);
    return v || null;
}

function _scanMetaHeader(text, hit, startPos) {
    const n = text.length;
    let he = text.indexOf('\n', hit);
    if (he < 0) he = n;
    if (he > hit && text.charCodeAt(he - 1) === CC_CR) he--;
    let hf = hit;
    while (hf < he && (text.charCodeAt(hf) === CC_SPACE || text.charCodeAt(hf) === CC_TAB)) hf++;
    // Stop at category boundaries so directly abutting kv categories without '#' or blank lines stay separate (PARSE-8).
    let catPfx = null;
    if (hf < he && text.charCodeAt(hf) === CC_UNDERSCORE) {
        const dot = text.indexOf('.', hf);
        if (dot > hf && dot < he) catPfx = text.slice(hf, dot + 1);
    }
    let bs = hit;
    for (;;) {
        if (bs <= startPos) break;
        const nl = text.lastIndexOf('\n', bs - 2);
        const above = nl < 0 ? 0 : nl + 1;
        if (above < startPos) break;
        let e = text.indexOf('\n', above);
        if (e < 0) e = n;
        if (e > above && text.charCodeAt(e - 1) === CC_CR) e--;
        let p = above;
        while (p < e && (text.charCodeAt(p) === CC_SPACE || text.charCodeAt(p) === CC_TAB)) p++;
        if (p >= e || (catPfx ? !text.startsWith(catPfx, p) : text.charCodeAt(p) !== CC_UNDERSCORE)) break;
        bs = above;
    }
    return bs;
}

function _scanLineFirstCh(text, ls, le) {
    let p = ls;
    while (p < le) {
        const c = text.charCodeAt(p);
        if (c !== CC_SPACE && c !== CC_TAB) return p;
        p++;
    }
    return -1;
}

function _startsWordCIS(text, p, le, word) {
    if (p < 0 || p + word.length > le) return false;
    for (let k = 0; k < word.length; k++) {
        if ((text.charCodeAt(p + k) | 32) !== (word.charCodeAt(k) | 32)) return false;
    }
    return true;
}

// Fast non-ATOM loop termination check: 0 = continue, 1 = '#' line, 2 = new loop_/data_/non-_atom_site tag.
function _isAtomLoopEnd(text, lineStart, end) {
    if (lineStart >= end) return 0;
    const c0 = text.charCodeAt(lineStart);
    // Reject standard ATOM/HETATM/comments quickly before scanning indentation.
    if (c0 === 65 || c0 === 72 || c0 === 59) return 0;
    const r = _scanLineFirstCh(text, lineStart, end);
    if (r < 0) return 0;
    const ch = text.charCodeAt(r), lch = ch | 32;
    if (ch === CC_HASH) return 1;
    if ((ch === CC_UNDERSCORE && !text.startsWith('_atom_site.', r))
        || (lch === 108 && _startsWordCIS(text, r, end, 'loop_'))
        || (lch === 100 && _startsWordCIS(text, r, end, 'data_'))) {
        return 2;
    }
    return 0;
}

// Read a CIF key-value item category around `hit` into a 1-row [cols, [row]] entry.
function _readCifItemBlock(text, hit, minPos, doneSet) {
    const n = text.length;
    const hf = _scanLineFirstCh(text, hit, (() => {
        const e = text.indexOf('\n', hit);
        return e < 0 ? n : e;
    })());
    if (hf < 0 || text.charCodeAt(hf) !== CC_UNDERSCORE) return null;
    const dotPos = text.indexOf('.', hf);
    if (dotPos <= hf) return null;
    const catPfx = text.slice(hf, dotPos + 1);
    const sameCat = (ls, le) => {
        const f = _scanLineFirstCh(text, ls, le);
        return f >= 0 && text.startsWith(catPfx, f) ? f : -1;
    };

    // Walk up across contiguous items of the same category to find the block start.
    let catStart = hit;
    for (;;) {
        if (catStart <= minPos) break;
        const nl = text.lastIndexOf('\n', catStart - 2);
        const above = nl < 0 ? 0 : nl + 1;
        if (above < minPos) break;
        let ae = text.indexOf('\n', above);
        if (ae < 0) ae = n;
        if (ae > above && text.charCodeAt(ae - 1) === CC_CR) ae--;
        if (sameCat(above, ae) < 0) break;
        catStart = above;
    }
    if (doneSet && doneSet.has(catStart)) return null;
    if (doneSet) doneSet.add(catStart);

    const cols = [];
    const row = [];
    let i = catStart;
    while (i < n) {
        const ls = i;
        let le = text.indexOf('\n', i);
        if (le < 0) le = n;
        const next = le + 1;
        if (le > ls && text.charCodeAt(le - 1) === CC_CR) le--;
        const f = _scanLineFirstCh(text, ls, le);
        if (f < 0) { i = next; continue; }
        if (!text.startsWith(catPfx, f)) break;
        if (doneSet) doneSet.add(ls);

        // Read tag name token.
        let te = f;
        while (te < le && text.charCodeAt(te) > 32) te++;
        const tag = text.slice(f, te);
        i = next;

        // Read single value from remainder of tag line, or from the following line(s).
        let val = '';
        let remF = _scanLineFirstCh(text, te, le);
        if (remF >= 0) {
            const toks = _tokenizeCIFRange(text, remF, le);
            val = toks.length > 0 ? toks[0] : '';
        } else if (i < n) {
            while (i < n) {
                const vLs = i;
                let vLe = text.indexOf('\n', i);
                if (vLe < 0) vLe = n;
                const vNext = vLe + 1;
                if (vLe > vLs && text.charCodeAt(vLe - 1) === CC_CR) vLe--;
                if (vLe > vLs && text.charCodeAt(vLs) === CC_SEMI) {
                    const parts = [text.slice(vLs + 1, vLe)];
                    i = vNext;
                    while (i < n) {
                        const mLs = i;
                        let mLe = text.indexOf('\n', i);
                        if (mLe < 0) mLe = n;
                        const mNext = mLe + 1;
                        if (mLe > mLs && text.charCodeAt(mLe - 1) === CC_CR) mLe--;
                        i = mNext;
                        if (mLe > mLs && text.charCodeAt(mLs) === CC_SEMI) break;
                        parts.push(text.slice(mLs, mLe));
                    }
                    val = parts.join('\n').trim();
                    break;
                }
                const vf = _scanLineFirstCh(text, vLs, vLe);
                if (vf < 0) { i = vNext; continue; }
                const vc = text.charCodeAt(vf);
                const vlc = vc | 32;
                if (vc === CC_HASH || vc === CC_UNDERSCORE
                    || (vlc === 108 && _startsWordCIS(text, vf, vLe, 'loop_'))
                    || (vlc === 100 && _startsWordCIS(text, vf, vLe, 'data_'))) {
                    break;
                }
                const toks = _tokenizeCIFRange(text, vf, vLe);
                val = toks.length > 0 ? toks[0] : '';
                i = vNext;
                break;
            }
        }
        cols.push(tag);
        row.push(val);
    }
    return cols.length ? [cols, [row]] : null;
}

function _readMetaMultiRow(text, n, nCols, i, ls, le, next) {
    const readChunk = () => {
        if (le > ls && text.charCodeAt(ls) === CC_SEMI) {
            const parts = [text.slice(ls + 1, le)];
            i = next;
            while (i < n) {
                const cLs = i;
                let e = text.indexOf('\n', i);
                if (e < 0) e = n;
                next = e + 1;
                if (e > cLs && text.charCodeAt(e - 1) === CC_CR) e--;
                ls = cLs; le = e;
                i = next;
                if (le > ls && text.charCodeAt(ls) === CC_SEMI) break;
                parts.push(text.slice(ls, le));
            }
            return [parts.join('\n').trim()];
        }
        i = next;
        return _tokenizeCIFRange(text, ls, le);
    };
    let vals = readChunk();
    while (vals.length < nCols && i < n) {
        ls = i;
        let e = text.indexOf('\n', i);
        if (e < 0) e = n;
        next = e + 1;
        if (e > ls && text.charCodeAt(e - 1) === CC_CR) e--;
        le = e;
        vals = vals.concat(readChunk());
    }
    return { vals, nextPos: i };
}

function _emitStructConnRow(row, structConn, c_ct, c_p1la, c_p1aa, c_p1ls, c_p1as, c_p1at, c_p2la, c_p2aa, c_p2ls, c_p2as, c_p2at) {
    const type = c_ct >= 0 ? row[c_ct] : 'covale';
    if (type !== 'covale' && type !== 'disulf') return;
    const ch1 = (c_p1la >= 0 && row[c_p1la] && row[c_p1la] !== '?' && row[c_p1la] !== '.') ? row[c_p1la]
        : ((c_p1aa >= 0 && row[c_p1aa] && row[c_p1aa] !== '?' && row[c_p1aa] !== '.') ? row[c_p1aa] : null);
    const at1 = row[c_p1at];
    const ch2 = (c_p2la >= 0 && row[c_p2la] && row[c_p2la] !== '?' && row[c_p2la] !== '.') ? row[c_p2la]
        : ((c_p2aa >= 0 && row[c_p2aa] && row[c_p2aa] !== '?' && row[c_p2aa] !== '.') ? row[c_p2aa] : null);
    const at2 = row[c_p2at];
    if (!ch1 || !at1 || !ch2 || !at2) return;
    const sq1 = (c_p1ls >= 0 && row[c_p1ls] && row[c_p1ls] !== '?' && row[c_p1ls] !== '.') ? row[c_p1ls]
        : ((c_p1as >= 0 && row[c_p1as] && row[c_p1as] !== '?' && row[c_p1as] !== '.') ? row[c_p1as] : null);
    const sq2 = (c_p2ls >= 0 && row[c_p2ls] && row[c_p2ls] !== '?' && row[c_p2ls] !== '.') ? row[c_p2ls]
        : ((c_p2as >= 0 && row[c_p2as] && row[c_p2as] !== '?' && row[c_p2as] !== '.') ? row[c_p2as] : null);
    structConn.push({ chain1: ch1, seq1: parseInt(sq1), atom1: at1, chain2: ch2, seq2: parseInt(sq2), atom2: at2, type });
}

// Fast direct metadata scanner for framesFromText: zero per-loop closures and zero row arrays for _entity_poly_seq or skipped _struct_conn rows.
function _scanCifMetaRange(text, startPos, endPos, prefixes, metaOut) {
    const n = text.length;
    const scanLimit = endPos < n ? endPos : n;
    const { structConn, chemCompBondMap, chemCompMap, smallEntities, checkBio, bioLoops } = metaOut;
    const searchSlice = (startPos === 0 && scanLimit < n) ? text.slice(0, scanLimit) : text;
    const hits = [];
    for (let pi = 0; pi < prefixes.length; pi++) {
        const pfx = prefixes[pi];
        let q = searchSlice.indexOf(pfx, startPos);
        if (q >= 0 && checkBio && (pfx === '_pdbx_struct_assembly_gen.' || pfx === '_pdbx_struct_oper_list.')) {
            metaOut.sawBioTag = true;
        }
        while (q >= 0 && q + pfx.length <= scanLimit) {
            let k = q - 1;
            let ls = 0;
            while (k >= 0) {
                const c = text.charCodeAt(k);
                if (c === CC_LF) { ls = k + 1; break; }
                if (c !== CC_SPACE && c !== CC_TAB) { ls = -1; break; }
                k--;
            }
            if (ls >= startPos) hits.push(ls);
            q = searchSlice.indexOf(pfx, q + 1);
        }
    }
    hits.sort((a, b) => a - b);

    const applySingleCategory = (cols, rowList) => {
        if (!cols || !cols.length || !rowList || !rowList.length) return;
        const c0tag = cols[0];
        if (!prefixes.some((p) => c0tag && c0tag.startsWith(p))) return;
        if (checkBio && (c0tag.startsWith('_pdbx_struct_assembly_gen.') || c0tag.startsWith('_pdbx_struct_oper_list.'))) {
            metaOut.sawBioTag = true;
            if (bioLoops) bioLoops.push([cols, rowList]);
            return;
        }
        const fakeLoop = [[cols, rowList]];
        if (c0tag.startsWith('_entity_poly_seq.')) metaOut.hasEntityPolySeq = true;
        _extractCifLoopMetadata(fakeLoop, structConn, chemCompBondMap, chemCompMap, smallEntities);
    };

    const done = new Set();
    for (let hi = 0; hi < hits.length; hi++) {
        const hitLine = hits[hi];
        if (done.has(hitLine)) continue;
        const bs = _scanMetaHeader(text, hitLine, startPos);
        if (done.has(bs)) continue;

        let isLoop = false;
        if (bs > startPos) {
            const lnl = text.lastIndexOf('\n', bs - 2);
            const lp = lnl < 0 ? 0 : lnl + 1;
            if (lp >= startPos) {
                let lpe = text.indexOf('\n', lp);
                if (lpe < 0) lpe = n;
                if (lpe > lp && text.charCodeAt(lpe - 1) === CC_CR) lpe--;
                const lf = _scanLineFirstCh(text, lp, lpe);
                if (lf >= 0 && _startsWordCIS(text, lf, lpe, 'loop_')) isLoop = true;
            }
        }
        if (!isLoop) {
            const itemBlk = _readCifItemBlock(text, hitLine, startPos, done);
            if (itemBlk) applySingleCategory(itemBlk[0], itemBlk[1]);
            continue;
        }
        done.add(bs);

        let i = bs;
        const cols = [];
        while (i < n) {
            const ls = i;
            let e = text.indexOf('\n', i);
            if (e < 0) e = n;
            const next = e + 1;
            if (e > ls && text.charCodeAt(e - 1) === CC_CR) e--;
            const h = _scanLineFirstCh(text, ls, e);
            if (h < 0 || text.charCodeAt(h) !== CC_UNDERSCORE) break;
            cols.push(text.slice(h, e).trim());
            i = next;
        }
        const c0tag = cols[0];
        if (!prefixes.some((p) => c0tag && c0tag.startsWith(p))) continue;

        if (checkBio && (c0tag.startsWith('_pdbx_struct_assembly_gen.') || c0tag.startsWith('_pdbx_struct_oper_list.'))) {
            const bioRows = [];
            while (i < n) {
                const ls = i;
                let e = text.indexOf('\n', i);
                if (e < 0) e = n;
                const next = e + 1;
                if (e > ls && text.charCodeAt(e - 1) === CC_CR) e--;
                const r = _scanLineFirstCh(text, ls, e);
                if (r < 0) break;
                const c0 = text.charCodeAt(r), lc0 = c0 | 32;
                if (c0 === CC_HASH || c0 === CC_UNDERSCORE
                        || (lc0 === 108 && _startsWordCIS(text, r, e, 'loop_'))
                        || (lc0 === 100 && _startsWordCIS(text, r, e, 'data_'))) break;
                const mr = _readMetaMultiRow(text, n, cols.length, i, ls, e, next);
                i = mr.nextPos;
                if (mr.vals.length === cols.length) bioRows.push(mr.vals);
                else if (mr.vals.length > cols.length) bioRows.push(mr.vals.slice(0, cols.length));
            }
            if (bioLoops) bioLoops.push([cols, bioRows]);
            continue;
        }

        const nCols = cols.length;
        let cat = 0;
        if (c0tag.startsWith('_entity_poly_seq.')) cat = 4;
        else if (c0tag.startsWith('_struct_conn.')) cat = 1;
        else if (c0tag.startsWith('_chem_comp_bond.')) cat = 2;
        else if (c0tag.startsWith('_chem_comp.')) cat = 3;
        if (cat === 0) continue;

        let ei = -1, per = null;
        let c_p1la = -1, c_p1aa = -1, c_p1ls = -1, c_p1as = -1, c_p1at = -1;
        let c_p2la = -1, c_p2aa = -1, c_p2ls = -1, c_p2as = -1, c_p2at = -1, c_ct = -1;
        let c_bcomp = -1, c_ba1 = -1, c_ba2 = -1, c_bvo = -1, c_bpvo = -1;
        let c_ccid = -1, c_cctype = -1, c_ccmon = -1;
        if (cat === 4) {
            ei = cols.indexOf('_entity_poly_seq.entity_id');
            if (ei < 0) continue;
            metaOut.hasEntityPolySeq = true;
            per = new Map();
        } else if (cat === 1) {
            c_p1la = cols.indexOf('_struct_conn.ptnr1_label_asym_id');
            c_p1aa = cols.indexOf('_struct_conn.ptnr1_auth_asym_id');
            c_p1ls = cols.indexOf('_struct_conn.ptnr1_label_seq_id');
            c_p1as = cols.indexOf('_struct_conn.ptnr1_auth_seq_id');
            c_p1at = cols.indexOf('_struct_conn.ptnr1_label_atom_id');
            c_p2la = cols.indexOf('_struct_conn.ptnr2_label_asym_id');
            c_p2aa = cols.indexOf('_struct_conn.ptnr2_auth_asym_id');
            c_p2ls = cols.indexOf('_struct_conn.ptnr2_label_seq_id');
            c_p2as = cols.indexOf('_struct_conn.ptnr2_auth_seq_id');
            c_p2at = cols.indexOf('_struct_conn.ptnr2_label_atom_id');
            c_ct = cols.indexOf('_struct_conn.conn_type_id');
        } else if (cat === 2) {
            c_bcomp = cols.indexOf('_chem_comp_bond.comp_id');
            c_ba1 = cols.indexOf('_chem_comp_bond.atom_id_1');
            c_ba2 = cols.indexOf('_chem_comp_bond.atom_id_2');
            c_bvo = cols.indexOf('_chem_comp_bond.value_order');
            c_bpvo = cols.indexOf('_chem_comp_bond.pdbx_value_order');
        } else if (cat === 3) {
            c_ccid = cols.indexOf('_chem_comp.id');
            c_cctype = cols.indexOf('_chem_comp.type');
            c_ccmon = cols.indexOf('_chem_comp.mon_nstd_flag');
            if (c_ccid < 0 || c_cctype < 0) continue;
        }

        while (i < n) {
            const ls = i;
            let le = text.indexOf('\n', i);
            if (le < 0) le = n;
            const next = le + 1;
            if (le > ls && text.charCodeAt(le - 1) === CC_CR) le--;
            const r = _scanLineFirstCh(text, ls, le);
            if (r < 0) break;
            const c0 = text.charCodeAt(r), lc0 = c0 | 32;
            if (c0 === CC_HASH || c0 === CC_UNDERSCORE
                    || (lc0 === 108 && _startsWordCIS(text, r, le, 'loop_'))
                    || (lc0 === 100 && _startsWordCIS(text, r, le, 'data_'))) break;

            if (!(le > ls && text.charCodeAt(ls) === CC_SEMI)) {
                if (cat === 1 && c_ct >= 0 && _scanLineNthTokIsOtherConn(text, r, le, c_ct)) {
                    i = next;
                    continue;
                }
                if (cat === 4 && ei === 0) {
                    const qc = text.charCodeAt(r);
                    if (qc !== 39 && qc !== 34) {
                        let e0 = r;
                        while (e0 < le && text.charCodeAt(e0) > 32) e0++;
                        if (e0 > r) {
                            const id = (e0 - r === 1 && (qc === 46 || qc === 63)) ? '' : _readStrTok(text, r, e0, false, 0, -1);
                            if (id !== undefined) per.set(id, (per.get(id) || 0) + 1);
                            i = next;
                            continue;
                        }
                    }
                }
                const tokN = _scanLineTokSpans(text, r, le);
                if (tokN >= nCols) {
                    i = next;
                    if (cat === 4) {
                        const id = _tokSpanStr(text, ei);
                        if (id !== undefined) per.set(id, (per.get(id) || 0) + 1);
                    } else if (cat === 1) {
                        let type = null;
                        if (c_ct >= 0) {
                            const kind = _CIF_TOK_Q[c_ct] === 0 ? _tokIsCovaleOrDisulf(text, _CIF_TOK_S[c_ct], _CIF_TOK_E[c_ct]) : 0;
                            if (kind === 1) type = 'covale';
                            else if (kind === 2) type = 'disulf';
                            else if (_CIF_TOK_Q[c_ct] !== 0) {
                                const ts = _tokSpanStr(text, c_ct);
                                if (ts === 'covale' || ts === 'disulf') type = ts;
                            }
                        } else {
                            type = 'covale';
                        }
                        if (type) {
                            const ch1 = _tokSpanVal(text, c_p1la) || _tokSpanVal(text, c_p1aa);
                            const at1 = c_p1at >= 0 ? _tokSpanStr(text, c_p1at) : undefined;
                            const ch2 = _tokSpanVal(text, c_p2la) || _tokSpanVal(text, c_p2aa);
                            const at2 = c_p2at >= 0 ? _tokSpanStr(text, c_p2at) : undefined;
                            if (ch1 && at1 && ch2 && at2) {
                                const sq1 = _tokSpanVal(text, c_p1ls) || _tokSpanVal(text, c_p1as);
                                const sq2 = _tokSpanVal(text, c_p2ls) || _tokSpanVal(text, c_p2as);
                                structConn.push({ chain1: ch1, seq1: parseInt(sq1), atom1: at1, chain2: ch2, seq2: parseInt(sq2), atom2: at2, type });
                            }
                        }
                    } else if (cat === 2) {
                        const compId = c_bcomp >= 0 ? _tokSpanStr(text, c_bcomp) : undefined;
                        const atom1 = c_ba1 >= 0 ? _tokSpanStr(text, c_ba1) : undefined;
                        const atom2 = c_ba2 >= 0 ? _tokSpanStr(text, c_ba2) : undefined;
                        if (compId && atom1 && atom2) {
                            let orderStr = 'SING';
                            if (c_bpvo >= 0) {
                                const v = _tokSpanStr(text, c_bpvo);
                                if (v) orderStr = v;
                                else if (c_bvo >= 0) orderStr = _tokSpanStr(text, c_bvo);
                            } else if (c_bvo >= 0) {
                                orderStr = _tokSpanStr(text, c_bvo);
                            }
                            let list = chemCompBondMap.get(compId);
                            if (!list) { list = []; chemCompBondMap.set(compId, list); }
                            let order = 1;
                            const ou = String(orderStr).toUpperCase();
                            if (ou.includes('DOUB')) order = 2;
                            else if (ou.includes('TRIP')) order = 3;
                            list.push({ atom1, atom2, order });
                        }
                    } else if (cat === 3) {
                        const resName = _tokSpanStr(text, c_ccid)?.trim();
                        const type = _tokSpanStr(text, c_cctype)?.trim();
                        if (resName && type) {
                            const mon = c_ccmon >= 0 ? _tokSpanStr(text, c_ccmon)?.trim() : null;
                            let mt = null;
                            if (type.includes('RNA linking')) mt = 'R';
                            else if (type.includes('DNA linking')) mt = 'D';
                            else if (type.includes('peptide linking') || type.includes('L-peptide linking')) mt = 'P';
                            chemCompMap.set(resName, { type: mt, isModified: mon === 'n' || mon === 'y' || mon === 'Y', originalType: type });
                        }
                    }
                    continue;
                }
            }

            const mr = _readMetaMultiRow(text, n, nCols, i, ls, le, next);
            i = mr.nextPos;
            const row = mr.vals;
            if (row.length < nCols) continue;
            if (cat === 4) {
                const id = row[ei];
                if (id !== undefined) per.set(id, (per.get(id) || 0) + 1);
            } else if (cat === 1) {
                _emitStructConnRow(row, structConn, c_ct, c_p1la, c_p1aa, c_p1ls, c_p1as, c_p1at, c_p2la, c_p2aa, c_p2ls, c_p2as, c_p2at);
            } else if (cat === 2) {
                const compId = row[c_bcomp], atom1 = row[c_ba1], atom2 = row[c_ba2];
                const orderStr = (c_bpvo >= 0 && row[c_bpvo] && row[c_bpvo] !== '?') ? row[c_bpvo] : (c_bvo >= 0 ? row[c_bvo] : 'SING');
                if (compId && atom1 && atom2) {
                    let list = chemCompBondMap.get(compId);
                    if (!list) { list = []; chemCompBondMap.set(compId, list); }
                    let order = 1;
                    const ou = String(orderStr).toUpperCase();
                    if (ou.includes('DOUB')) order = 2;
                    else if (ou.includes('TRIP')) order = 3;
                    list.push({ atom1, atom2, order });
                }
            } else if (cat === 3) {
                const resName = row[c_ccid]?.trim();
                const type = row[c_cctype]?.trim();
                const mon = c_ccmon >= 0 ? row[c_ccmon]?.trim() : null;
                if (resName && type) {
                    let mt = null;
                    if (type.includes('RNA linking')) mt = 'R';
                    else if (type.includes('DNA linking')) mt = 'D';
                    else if (type.includes('peptide linking') || type.includes('L-peptide linking')) mt = 'P';
                    chemCompMap.set(resName, { type: mt, isModified: mon === 'n' || mon === 'y' || mon === 'Y', originalType: type });
                }
            }
        }

        if (per) {
            for (const [id, cnt] of per) if (cnt <= 8) smallEntities.add(id);
        }
    }
    return false;
}

function _setupCIFAtomState(text, wantRawLoops, wantBio, opts = null) {
    const wantHeavy = !!(opts && (opts.keepHeavyAtoms || opts.keepBackbone));
    const assemblyId = (opts && typeof opts.assembly === 'string' && opts.assembly.trim())
        ? opts.assembly.trim() : null;
    if (opts && opts.assembly === false) wantBio = false;
    const textLen = text.length;
    const headers = [];
    const headerMap = {};
    let modelIDKey = null;

    // Locate the first column-0 _atom_site. header block via cursor (no text.split('\n')).
    const firstAtomMatch = text.startsWith('_atom_site.') ? 0 : text.indexOf('\n_atom_site.');
    const atomHdrStart = firstAtomMatch >= 0 ? (firstAtomMatch === 0 ? 0 : firstAtomMatch + 1) : -1;
    let atomDataStart = 0;
    if (atomHdrStart >= 0) {
        let hp = atomHdrStart;
        while (hp < textLen) {
            let eol = text.indexOf('\n', hp);
            if (eol < 0) eol = textLen;
            let end = (eol > hp && text.charCodeAt(eol - 1) === 13) ? eol - 1 : eol;
            if (text.startsWith('_atom_site.', hp)) {
                while (end > hp && text.charCodeAt(end - 1) <= 32) end--;
                const header = text.slice(hp, end);
                headerMap[header] = headers.length;
                headers.push(header);
                if (header.includes('model_no') || header.includes('pdbx_PDB_model_num')) {
                    modelIDKey = header;
                }
                hp = eol + 1;
            } else {
                let p = hp;
                while (p < end && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++;
                if (p === end) {
                    hp = eol + 1;
                    continue;
                }
                break;
            }
        }
        atomDataStart = hp;
    }

    // Parse metadata loops before _atom_site. for large files to avoid scanning 20+ MB of ATOM rows 6 times.
    // Small files (<256 KB) or files lacking _atom_site. are scanned in full; large files also check any non-empty tail after _atom_site.
    const partialLoopScan = atomHdrStart >= 0 && textLen >= 262144;
    const structConn = [];
    const chemCompBondMap = new Map();
    const chemCompMap = new Map();
    const smallEntities = new Set();
    let loops = null;
    let hasBiounit = false;
    let allowedChains = null;
    let bioLoops = null;
    let sawBioTag = false;
    let biounitOps = null;

    if (wantRawLoops) {
        loops = partialLoopScan
            ? parseMinimalCIF_light(text, CIF_LOOPS_READ, atomHdrStart)
            : parseMinimalCIF_light(text, CIF_LOOPS_READ);
        if (partialLoopScan && !loops.some(([cols]) => cols.includes('_entity_poly_seq.entity_id'))) {
            const epsPos = text.indexOf('\n_entity_poly_seq.', atomDataStart);
            if (epsPos >= 0) {
                const lookBack = Math.max(atomDataStart, epsPos - 64);
                const extra = parseMinimalCIF_light(text.slice(lookBack), ['_entity_poly_seq.']);
                for (const lp of extra) loops.push(lp);
            }
        }
        _extractCifLoopMetadata(loops, structConn, chemCompBondMap, chemCompMap, smallEntities);
    } else {
        const prefixes = wantBio
            ? CIF_LOOPS_READ
            : ['_struct_conn.', '_chem_comp.', '_chem_comp_bond.', '_entity_poly_seq.'];
        bioLoops = wantBio ? [] : null;
        const metaOut = { structConn, chemCompBondMap, chemCompMap, smallEntities, checkBio: wantBio, bioLoops, sawBioTag: false, hasEntityPolySeq: false };
        _scanCifMetaRange(text, 0, partialLoopScan ? atomHdrStart : textLen, prefixes, metaOut);
        if (partialLoopScan && !metaOut.hasEntityPolySeq) {
            const epsPos = text.indexOf('\n_entity_poly_seq.', atomDataStart);
            if (epsPos >= 0) {
                const lookBack = Math.max(atomDataStart, epsPos - 64);
                _scanCifMetaRange(text, lookBack, textLen, ['_entity_poly_seq.'], metaOut);
            }
        }
        sawBioTag = metaOut.sawBioTag;
        if (wantBio && (bioLoops.length > 0 || sawBioTag)) {
            const hasOperPre = !partialLoopScan || bioLoops.some(([cols]) => cols[0] && cols[0].startsWith('_pdbx_struct_oper_list.'));
            const hasAsmPre = !partialLoopScan || bioLoops.some(([cols]) => cols[0] && cols[0].startsWith('_pdbx_struct_assembly_gen.'));
            if (hasOperPre && hasAsmPre) {
                const ops = extractCIFBiounitOperations(text, bioLoops, assemblyId);
                if (ops && ops.length > 0) {
                    biounitOps = ops;
                    if (ops.length === 1) {
                        const op0 = ops[0], R0 = op0.R, t0v = op0.t;
                        if (op0.id === '1'
                            && R0[0] === 1 && R0[1] === 0 && R0[2] === 0
                            && R0[3] === 0 && R0[4] === 1 && R0[5] === 0
                            && R0[6] === 0 && R0[7] === 0 && R0[8] === 1
                            && t0v[0] === 0 && t0v[1] === 0 && t0v[2] === 0) {
                            if (op0.chains && op0.chains.length > 0) {
                                allowedChains = new Set(op0.chains);
                            }
                        }
                    }
                }
            }
        }
    }

    const wantAuthorIds = !!(opts && opts.keepAuthorIds);
    const idxRecord = headerMap['_atom_site.group_PDB'];
    const idxAtomName = headerMap['_atom_site.label_atom_id'];
    const idxResName = headerMap['_atom_site.label_comp_id'];
    const idxChain = headerMap['_atom_site.label_asym_id'] >= 0
        ? headerMap['_atom_site.label_asym_id']
        : headerMap['_atom_site.auth_asym_id'];
    const idxAuthChain = (wantAuthorIds && headerMap['_atom_site.auth_asym_id'] !== undefined)
        ? headerMap['_atom_site.auth_asym_id'] : -1;
    const idxResSeq = (headerMap['_atom_site.label_seq_id'] >= 0)
        ? headerMap['_atom_site.label_seq_id']
        : headerMap['_atom_site.auth_seq_id'];
    const idxAuthSeq = headerMap['_atom_site.auth_seq_id'];
    const idxX = headerMap['_atom_site.Cartn_x'];
    const idxY = headerMap['_atom_site.Cartn_y'];
    const idxZ = headerMap['_atom_site.Cartn_z'];
    const idxB = headerMap['_atom_site.B_iso_or_equiv'];
    const idxElement = headerMap['_atom_site.type_symbol'];
    const idxModelID = modelIDKey ? headerMap[modelIDKey] : -1;
    const idxEntity = smallEntities.size
        ? (headerMap['_atom_site.label_entity_id'] !== undefined
            ? headerMap['_atom_site.label_entity_id'] : -1) : -1;
    const idxAltId = headerMap['_atom_site.label_alt_id'] !== undefined
        ? headerMap['_atom_site.label_alt_id'] : -1;

    const minReqLen = Math.max(idxX, idxY, idxZ, idxChain, idxResSeq, idxResName, idxAtomName) + 1;
    const lazyAuthIdx = (!wantAuthorIds && idxResSeq >= 0 && idxAuthSeq >= 0 && idxAuthSeq !== idxResSeq) ? idxAuthSeq : -1;
    const strIdx = [idxRecord, idxAtomName, idxResName, idxChain, idxElement, idxEntity];
    if (idxAltId >= 0) strIdx.push(idxAltId);
    if (idxAuthChain >= 0 && idxAuthChain !== idxChain) strIdx.push(idxAuthChain);
    const numIdx = [idxResSeq, lazyAuthIdx >= 0 ? -1 : idxAuthSeq, idxX, idxY, idxZ, idxB, idxModelID];
    let maxWanted = lazyAuthIdx;
    for (const w of strIdx) if (w >= 0 && w > maxWanted) maxWanted = w;
    for (const w of numIdx) if (w >= 0 && w > maxWanted) maxWanted = w;
    const canDrop = !wantHeavy && (idxAtomName >= 0 && idxResName >= 0);
    const dropAfter = canDrop ? (Math.max(idxAtomName, idxResName, idxEntity) + 1) : -1;
    const wantMask = new Uint8Array(maxWanted + 1);
    for (const w of strIdx) if (w >= 0) wantMask[w] = 1;
    for (const w of numIdx) if (w >= 0) wantMask[w] = 2;
    if (lazyAuthIdx >= 0) wantMask[lazyAuthIdx] = 3;

    return {
        text, textLen, loops, chemCompMap, structConn, chemCompBondMap, smallEntities,
        hasBiounit, allowedChains, bioLoops, biounitOps, assemblyId, wantAuthorIds,
        modelMap: new Map(), atomSiteLoop: false, modelID: 1, atomCount: 0,
        idxRecord: idxRecord >= 0 ? idxRecord : -1,
        idxAtomName: idxAtomName >= 0 ? idxAtomName : -1,
        idxResName: idxResName >= 0 ? idxResName : -1,
        idxChain: idxChain >= 0 ? idxChain : -1,
        idxAuthChain: idxAuthChain >= 0 ? idxAuthChain : -1,
        idxResSeq: idxResSeq >= 0 ? idxResSeq : -1,
        idxAuthSeq: idxAuthSeq >= 0 ? idxAuthSeq : -1,
        lazyAuthIdx, _authA: 0, _authB: 0,
        idxX: idxX >= 0 ? idxX : -1,
        idxY: idxY >= 0 ? idxY : -1,
        idxZ: idxZ >= 0 ? idxZ : -1,
        idxB: idxB >= 0 ? idxB : -1,
        idxElement: idxElement >= 0 ? idxElement : -1,
        idxAltId,
        idxModelID, idxEntity, minReqLen, dropAfter, wantMask,
        values: new Array(maxWanted + 1),
        numValues: new Float64Array(maxWanted + 1),
        currentModelArray: null,
        checkedTail: !partialLoopScan,
        pos: atomHdrStart >= 0 ? atomHdrStart : 0,
    };
}

function _initCIFParserState(text, opts = null) {
    return _setupCIFAtomState(text, true, false, opts);
}

function _stepCIFParser(st, limitPos) {
    const {
        text, textLen, loops, chemCompMap, structConn, chemCompBondMap, smallEntities,
        modelMap, idxRecord, idxAtomName, idxResName, idxChain, idxAuthChain, idxResSeq, idxAuthSeq, lazyAuthIdx,
        idxX, idxY, idxZ, idxB, idxElement, idxAltId, idxModelID, idxEntity,
        minReqLen, dropAfter, wantMask, values, numValues, wantAuthorIds,
    } = st;
    const hasRecord = idxRecord >= 0;
    const hasAtomName = idxAtomName >= 0;
    const hasResName = idxResName >= 0;
    const hasChain = idxChain >= 0;
    const hasAuthChain = idxAuthChain >= 0;
    const hasResSeq = idxResSeq >= 0;
    const hasAuthSeq = idxAuthSeq >= 0;
    const hasX = idxX >= 0;
    const hasY = idxY >= 0;
    const hasZ = idxZ >= 0;
    const hasB = idxB >= 0;
    const hasElement = idxElement >= 0;
    const hasAltId = idxAltId >= 0;
    const hasModelID = idxModelID >= 0;

    let { pos, atomSiteLoop, modelID, currentModelArray, checkedTail, atomCount } = st;
    const stop = limitPos < textLen ? limitPos : textLen;
    while (pos < stop) {
        let eol = text.indexOf('\n', pos);
        if (eol < 0) eol = textLen;
        const end = (eol > pos && text.charCodeAt(eol - 1) === 13) ? eol - 1 : eol;
        const lineLen = end - pos;
        const lineStart = pos;
        pos = eol + 1;

        if (lineLen >= 11 && text.charCodeAt(lineStart) === 95 && text.startsWith('_atom_site.', lineStart)) {
            atomSiteLoop = true;
            continue;
        }
        if (!atomSiteLoop) continue;
        const endKind = _isAtomLoopEnd(text, lineStart, end);
        if (endKind > 0) {
            atomSiteLoop = false;
            const tailStart = (endKind === 1) ? pos : lineStart;
            if (!checkedTail && textLen - tailStart > 16 && text.indexOf('\n_atom_site.', pos) < 0) {
                checkedTail = true;
                const tailLoops = parseMinimalCIF_light(text.slice(tailStart), CIF_LOOPS_READ);
                if (tailLoops.length) {
                    for (const lp of tailLoops) loops.push(lp);
                    _extractCifLoopMetadata(tailLoops, structConn, chemCompBondMap, chemCompMap, smallEntities);
                }
                break;
            }
            continue;
        }
        if (lineLen > 0 && text.charCodeAt(lineStart) === 59 /* ; */) continue;

        const nCols = _readCIFAtomFast(
            text, lineStart, end, wantMask, values, numValues,
            dropAfter, idxRecord, idxAtomName, idxResName, idxEntity, smallEntities, st
        );
        if (nCols === -1) continue;
        if (nCols < minReqLen) continue;

        if (hasModelID && idxModelID < nCols) {
            const mVal = numValues[idxModelID];
            const newModelID = (mVal === mVal && mVal) ? mVal : modelID;
            if (newModelID !== modelID) {
                modelID = newModelID;
                currentModelArray = modelMap.get(modelID);
                if (!currentModelArray) {
                    currentModelArray = [];
                    modelMap.set(modelID, currentModelArray);
                }
            }
        }
        if (!currentModelArray) {
            currentModelArray = modelMap.get(modelID);
            if (!currentModelArray) {
                currentModelArray = [];
                modelMap.set(modelID, currentModelArray);
            }
        }

        const resNameVal = (hasResName && idxResName < nCols) ? values[idxResName] : '';
        if (dropAfter < 0 && isWaterResName(resNameVal)) continue;
        let resSeqVal = 0;
        if (hasResSeq && idxResSeq < nCols) {
            const v = numValues[idxResSeq];
            if (v === v) {
                resSeqVal = v || 0;
            } else if (lazyAuthIdx >= 0 && lazyAuthIdx < nCols && st._authB > st._authA) {
                const va = _parseNumSpan(text, st._authA, st._authB);
                resSeqVal = (va === va) ? (va || 0) : 0;
            } else if (hasAuthSeq && idxAuthSeq < nCols && lazyAuthIdx < 0) {
                const va = numValues[idxAuthSeq];
                resSeqVal = (va === va) ? (va || 0) : 0;
            }
        }

        const chainVal = (hasChain && idxChain < nCols) ? values[idxChain] : '';
        const cifAtom = {
            record: (hasRecord && idxRecord < nCols) ? values[idxRecord] : 'ATOM',
            atomName: (hasAtomName && idxAtomName < nCols) ? values[idxAtomName] : '',
            resName: resNameVal,
            chain: chainVal,
            resSeq: resSeqVal,
            x: (hasX && idxX < nCols) ? (numValues[idxX] || 0) : 0,
            y: (hasY && idxY < nCols) ? (numValues[idxY] || 0) : 0,
            z: (hasZ && idxZ < nCols) ? (numValues[idxZ] || 0) : 0,
            b: (hasB && idxB < nCols) ? (numValues[idxB] || 0) : 0,
            element: (hasElement && idxElement < nCols) ? values[idxElement] : '',
            res_name: resNameVal,
            res_seq: resSeqVal
        };
        if (wantAuthorIds) {
            cifAtom.authChain = (hasAuthChain && idxAuthChain < nCols && values[idxAuthChain])
                ? values[idxAuthChain] : chainVal;
            const av = (hasAuthSeq && idxAuthSeq < nCols) ? numValues[idxAuthSeq] : NaN;
            cifAtom.authSeq = !Number.isNaN(av) ? (av || 0) : resSeqVal;
        }
        if (hasAltId && idxAltId < nCols) {
            const av = values[idxAltId];
            if (av && av !== '.' && av !== '?') cifAtom.altLoc = av;
        }
        currentModelArray.push(cifAtom);
        atomCount++;
    }
    st.pos = pos;
    st.atomSiteLoop = atomSiteLoop;
    st.modelID = modelID;
    st.currentModelArray = currentModelArray;
    st.checkedTail = checkedTail;
    st.atomCount = atomCount;
}

function _finishCIFParser(st) {
    const models = Array.from(st.modelMap.keys())
        .sort((a, b) => a - b)
        .map(id => st.modelMap.get(id));
    return { models, loops: st.loops, chemCompMap: st.chemCompMap, structConn: st.structConn, chemCompBondMap: st.chemCompBondMap };
}

function* parseCIFSteps(text, opts = null) {
    const st = _initCIFParserState(text, opts);
    const sliceBytes = PARSE_SLICE_BYTES;
    while (st.pos < st.textLen) {
        const nextLimit = Math.min(st.textLen, st.pos + sliceBytes);
        _stepCIFParser(st, nextLimit);
        if (st.pos < st.textLen) yield st.pos / st.textLen;
    }
    return _finishCIFParser(st);
}

// Synchronous non-generator entry for cold mount; zero generator frame overhead.
function parseCIF(text, opts = null) {
    const st = _initCIFParserState(text, opts);
    _stepCIFParser(st, st.textLen);
    return _finishCIFParser(st);
}

// Focused direct _atom_site walker kept compact for fast V8 Tier-up on both AFDB and mega-CIFs.
function _stepCIFParserDirect(st, wantBio, modelResMap) {
    const {
        text, textLen, chemCompMap, structConn, chemCompBondMap, smallEntities, allowedChains,
        idxRecord, idxAtomName, idxResName, idxChain, idxAuthChain, idxResSeq, idxAuthSeq, lazyAuthIdx,
        idxX, idxY, idxZ, idxB, idxElement, idxAltId, idxModelID, idxEntity,
        minReqLen, dropAfter, wantMask, values, numValues, wantAuthorIds,
    } = st;
    const hasRecord = idxRecord >= 0;
    const hasAtomName = idxAtomName >= 0;
    const hasResName = idxResName >= 0;
    const hasChain = idxChain >= 0;
    const hasAuthChain = idxAuthChain >= 0;
    const hasResSeq = idxResSeq >= 0;
    const hasAuthSeq = idxAuthSeq >= 0;
    const hasX = idxX >= 0;
    const hasY = idxY >= 0;
    const hasZ = idxZ >= 0;
    const hasB = idxB >= 0;
    const hasElement = idxElement >= 0;
    const hasAltId = idxAltId >= 0;
    const hasModelID = idxModelID >= 0;

    let curM = null;
    let curResidueMap = null;
    let curResidues = null;
    let runChain = null;
    let runSeq = null;
    let runName = null;
    let runResidue = null;
    let lastCheckChain = null;
    let lastChainAllowed = true;
    let pos = st.pos;
    let atomSiteLoop = false;
    let modelID = 1;
    let checkedTail = st.checkedTail;
    let atomCount = 0;
    let preFilterAtoms = 0;

    while (pos < textLen) {
        let eol = text.indexOf('\n', pos);
        if (eol < 0) eol = textLen;
        const end = (eol > pos && text.charCodeAt(eol - 1) === 13) ? eol - 1 : eol;
        const lineLen = end - pos;
        const lineStart = pos;
        pos = eol + 1;

        if (lineLen >= 11 && text.charCodeAt(lineStart) === 95 && text.startsWith('_atom_site.', lineStart)) {
            atomSiteLoop = true;
            continue;
        }
        if (!atomSiteLoop) continue;
        const endKind = _isAtomLoopEnd(text, lineStart, end);
        if (endKind > 0) {
            atomSiteLoop = false;
            const tailStart = (endKind === 1) ? pos : lineStart;
            if (!checkedTail && textLen - tailStart > 16 && text.indexOf('\n_atom_site.', pos) < 0) {
                checkedTail = true;
                const prefixes = wantBio
                    ? CIF_LOOPS_READ
                    : ['_struct_conn.', '_chem_comp.', '_chem_comp_bond.', '_entity_poly_seq.'];
                const tailBioLoops = wantBio ? [] : null;
                const metaOut = { structConn, chemCompBondMap, chemCompMap, smallEntities, checkBio: wantBio, bioLoops: tailBioLoops, sawBioTag: false, hasEntityPolySeq: true };
                _scanCifMetaRange(text, tailStart, textLen, prefixes, metaOut);
                if (wantBio && (!st.biounitOps || tailBioLoops.length > 0 || metaOut.sawBioTag || (st.bioLoops && st.bioLoops.length > 0))) {
                    const allBio = st.bioLoops ? st.bioLoops.concat(tailBioLoops) : tailBioLoops;
                    const ops = extractCIFBiounitOperations(text, allBio, st.assemblyId || null);
                    if (ops && ops.length > 0) {
                        if (allowedChains !== null && preFilterAtoms > atomCount) {
                            if (ops.length > 1 || ops[0].id !== '1') return -1;
                            const oc = ops[0].chains;
                            if (!oc || oc.length === 0 || oc.some((c) => !allowedChains.has(c))) return -1;
                        }
                        st.biounitOps = ops;
                    }
                }
                break;
            }
            continue;
        }
        if (lineLen > 0 && text.charCodeAt(lineStart) === 59 /* ; */) continue;

        const nCols = _readCIFAtomFast(
            text, lineStart, end, wantMask, values, numValues,
            dropAfter, idxRecord, idxAtomName, idxResName, idxEntity, smallEntities, st
        );
        if (nCols === -1 || nCols < minReqLen) continue;

        const chainVal = (hasChain && idxChain < nCols) ? values[idxChain] : '';
        if (allowedChains !== null) {
            preFilterAtoms++;
            if (chainVal !== lastCheckChain) {
                lastCheckChain = chainVal;
                lastChainAllowed = allowedChains.has(chainVal);
            }
            if (!lastChainAllowed) continue;
        }

        const resNameVal = (hasResName && idxResName < nCols) ? values[idxResName] : '';
        if (isWaterResName(resNameVal)) continue;

        if (hasModelID && idxModelID < nCols) {
            const mVal = numValues[idxModelID];
            const newModelID = (mVal === mVal && mVal) ? mVal : modelID;
            if (newModelID !== modelID || curM === null) {
                if (curM !== null) {
                    curM.runChain = runChain; curM.runSeq = runSeq;
                    curM.runName = runName; curM.runResidue = runResidue;
                }
                modelID = newModelID;
                curM = modelResMap.get(modelID);
                if (!curM) {
                    curM = { residueMap: new Map(), residues: [], runChain: null, runSeq: null, runName: null, runResidue: null };
                    modelResMap.set(modelID, curM);
                }
                curResidueMap = curM.residueMap;
                curResidues = curM.residues;
                runChain = curM.runChain; runSeq = curM.runSeq;
                runName = curM.runName; runResidue = curM.runResidue;
            }
        } else if (curM === null) {
            curM = modelResMap.get(modelID);
            if (!curM) {
                curM = { residueMap: new Map(), residues: [], runChain: null, runSeq: null, runName: null, runResidue: null };
                modelResMap.set(modelID, curM);
            }
            curResidueMap = curM.residueMap;
            curResidues = curM.residues;
            runChain = null; runSeq = null; runName = null; runResidue = null;
        }

        let resSeqVal = 0;
        if (hasResSeq && idxResSeq < nCols) {
            const v = numValues[idxResSeq];
            if (v === v) {
                resSeqVal = v || 0;
            } else if (lazyAuthIdx >= 0 && lazyAuthIdx < nCols && st._authB > st._authA) {
                const va = _parseNumSpan(text, st._authA, st._authB);
                resSeqVal = (va === va) ? (va || 0) : 0;
            } else if (hasAuthSeq && idxAuthSeq < nCols && lazyAuthIdx < 0) {
                const va = numValues[idxAuthSeq];
                resSeqVal = (va === va) ? (va || 0) : 0;
            }
        }

        let residue;
        if (runResidue !== null && chainVal === runChain
            && resSeqVal === runSeq && resNameVal === runName) {
            residue = runResidue;
        } else {
            const resKey = chainVal + ':' + resSeqVal + ':' + resNameVal;
            residue = curResidueMap.get(resKey);
            if (!residue) {
                residue = {
                    atoms: [],
                    resName: resNameVal,
                    chain: chainVal,
                    record: (hasRecord && idxRecord < nCols) ? values[idxRecord] : 'ATOM',
                    resSeq: resSeqVal,
                    caAtom: null,
                    c4Atom: null
                };
                if (wantAuthorIds) {
                    residue.authChain = (hasAuthChain && idxAuthChain < nCols && values[idxAuthChain])
                        ? values[idxAuthChain] : chainVal;
                    const av = (hasAuthSeq && idxAuthSeq < nCols) ? numValues[idxAuthSeq] : NaN;
                    residue.authSeq = !Number.isNaN(av) ? (av || 0) : resSeqVal;
                }
                curResidueMap.set(resKey, residue);
                curResidues.push(residue);
            }
            runChain = chainVal;
            runSeq = resSeqVal;
            runName = resNameVal;
            runResidue = residue;
        }

        const atomNameVal = (hasAtomName && idxAtomName < nCols) ? values[idxAtomName] : '';
        const atom = {
            atomName: atomNameVal,
            x: (hasX && idxX < nCols) ? (numValues[idxX] || 0) : 0,
            y: (hasY && idxY < nCols) ? (numValues[idxY] || 0) : 0,
            z: (hasZ && idxZ < nCols) ? (numValues[idxZ] || 0) : 0,
            b: (hasB && idxB < nCols) ? (numValues[idxB] || 0) : 0,
            element: (hasElement && idxElement < nCols) ? values[idxElement] : '',
        };
        if (wantAuthorIds) {
            atom.authChain = (hasAuthChain && idxAuthChain < nCols && values[idxAuthChain])
                ? values[idxAuthChain] : chainVal;
            const av = (hasAuthSeq && idxAuthSeq < nCols) ? numValues[idxAuthSeq] : NaN;
            atom.authSeq = !Number.isNaN(av) ? (av || 0) : resSeqVal;
        }
        if (hasAltId && idxAltId < nCols) {
            const av = values[idxAltId];
            if (av && av !== '.' && av !== '?') atom.altLoc = av;
        }
        residue.atoms.push(atom);
        if (!residue.caAtom && atomNameVal === 'CA') residue.caAtom = atom;
        else if (!residue.c4Atom && (atomNameVal === "C4'" || atomNameVal === 'C4*')) residue.c4Atom = atom;
        atomCount++;
    }
    if (allowedChains && atomCount === 0 && preFilterAtoms > 0) return -1;
    return atomCount;
}

// Fused CIF parse + residue grouping -> FrameData[] without allocating intermediate 12-field atom objects.
function parseCIFFramesDirect(text, wantBio = true, opts = null, packed = false) {
    if (opts && opts.assembly === false) wantBio = false;
    const st = _setupCIFAtomState(text, false, wantBio, opts);
    if (st.hasBiounit) return null;

    const modelResMap = new Map();
    const atomCount = _stepCIFParserDirect(st, wantBio, modelResMap);
    if (atomCount < 0) return null;
    if (atomCount === 0 || modelResMap.size === 0) return [];
    const { chemCompMap, structConn, chemCompBondMap } = st;
    const ops = wantBio ? (st.biounitOps || null) : null;
    const modelIds = Array.from(modelResMap.keys()).sort((a, b) => a - b);
    const frames = new Array(modelIds.length);
    for (let mi = 0; mi < modelIds.length; mi++) {
        const allResidues = modelResMap.get(modelIds[mi]).residues;
        frames[mi] = convertModelResiduesToFrame(allResidues, {
            chemCompMap, structConn, chemCompBondMap, ops, opts, packed: !!packed
        });
    }
    return frames;
}

// Hand the browser a turn, so the bar it was just told about can actually be
// painted before the next slice of work begins.
//
// A PLAIN TIMER, and the two cleverer options were both tried and rejected.
// Measured on a capsid, sampling the bar inside requestAnimationFrame - which
// is what the screen actually got, rather than what style.width was set to:
//
//   MessageChannel   the usual trick for dodging the ~4 ms timer clamp. A
//                    stream of postMessage tasks gets serviced ahead of both
//                    timers and rendering, so the load yields and the frame
//                    still never comes: the last 700 ms painted nothing and
//                    the bar's final visible value was 81%.
//   scheduler.yield  continues at high priority, which throttles rendering to
//                    about 18 fps however fine the slices are - 17 visible
//                    steps over the load.
//   setTimeout       36 fps, 37 visible steps. Costs the 4 ms clamp per yield,
//                    which is why the slices above are megabytes and not
//                    kilobytes: at 8 MB that is 30 yields, ~120 ms.
//
// The bar exists to be watched. The one that lets the browser draw wins.
function yieldToBrowser() {
    return new Promise((s) => setTimeout(s, 0));
}

// HOW OFTEN A LOAD LETS THE BROWSER IN. A yield is a setTimeout, which the
// browser clamps to about 4 ms whatever you ask for, so yielding is only free
// next to work that takes longer than that.
//
// It was yielded UNCONDITIONALLY: once per parse slice, once per convert slice,
// and twice per model in the loader. That is right for one huge structure,
// where a slice is 100 ms of work, and ruinous for a simulation, where a model
// is 0.1 ms: a 275-model trajectory paid about 30 ms of clamped timers PER
// MODEL and took 8.3 seconds to load 39 positions.
//
// So the rule is time, not steps: hand the frame back only when this load has
// been holding the thread for longer than a frame's worth. A capsid still
// yields on every slice; the trajectory yields a handful of times in total.
const YIELD_EVERY_MS = 25;
let _lastYieldAt = 0;
function yieldIfBusy() {
    const now = (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
    if (now - _lastYieldAt < YIELD_EVERY_MS) return Promise.resolve();
    _lastYieldAt = now;
    return yieldToBrowser().then(() => {
        // ...measured from when the browser gave the thread BACK, or the time
        // spent waiting counts as time spent working
        _lastYieldAt = (typeof performance !== 'undefined' && performance.now)
            ? performance.now() : Date.now();
    });
}

// Drained a slice at a time, giving the browser a turn in between - see
// yieldIfBusy for how often that actually is. The steps used to carry the
// fraction of the file they had reached, for a percentage that no longer
// exists; the loader names the STEP it is on instead, so nothing reads them.
async function parseCIFAsync(text) {
    const it = parseCIFSteps(text);
    for (;;) {
        const r = it.next();
        if (r.done) return r.value;
        await yieldIfBusy();
    }
}
