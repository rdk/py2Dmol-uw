// ============================================================================
// src/io/parse_pdb.js
// -------------------
// AI Context: PDB TEXT PARSER (linkAtomIsMetal, _parseHybrid36, parsePDB)
// Split out of src/io/parse.js; shares classic global scope.
// ============================================================================
// ============================================================================
// src/io/parse.js
// ------------
// AI Context: TEXT TO A FRAME (parsePDB, parseCIF, convertParsedToFrameData)
// - PDB and mmCIF parsing, the residue and bond tables, side-chain capture,
//   ligand grouping, PAE extraction, and biological-assembly expansion.
// - No DOM and no dependencies: this is the half an embedded viewer needs, and
//   it calls nothing in src/io/math.js.
// ============================================================================
// ============================================================================
// PDB/CIF PARSING UTILITIES
// ============================================================================

// Metal elements, for telling a LINK that is coordination from one that is a
// covalent bond. A PDB atom name says its element by ALIGNMENT: a two-letter
// element starts in column 13 (`CA  ` is calcium, `FE  ` iron), a one-letter
// one in column 14 (` CA ` is an alpha carbon). So the 4-character field is
// read as written, never trimmed.
const LINK_METALS_2 = new Set([
    'LI', 'NA', 'MG', 'AL', 'CA', 'SC', 'TI', 'CR', 'MN', 'FE', 'CO', 'NI',
    'CU', 'ZN', 'GA', 'RB', 'SR', 'MO', 'RU', 'RH', 'PD', 'AG', 'CD', 'IN',
    'CS', 'BA', 'LA', 'GD', 'TB', 'YB', 'LU', 'HF', 'RE', 'OS', 'IR', 'PT',
    'AU', 'HG', 'TL', 'PB', 'SB', 'BI', 'SM', 'EU', 'CE', 'PR', 'ND', 'HO', 'ER',
]);
const LINK_METALS_1 = new Set(['K', 'V', 'W', 'U', 'Y']);
function linkAtomIsMetal(field) {
    const f = String(field || '').toUpperCase().padEnd(4, ' ');
    if (f[0] !== ' ') {
        // Two-letter element at column 13, then a space or a cluster index
        // (`ZN  `, `FE1 `). A letter there is an organic name pushed left
        // (`CAB `), and `HG` + digits is a hydrogen (`HG21`), not mercury.
        return LINK_METALS_2.has(f.substring(0, 2)) && /[ 0-9]/.test(f[2])
            && !/^HG\d/.test(f);
    }
    return LINK_METALS_1.has(f[1]) && !/[A-Z]/.test(f[2]);
}

/**
 * Parse PDB file into models and MODRES records
 * @param {string} text - PDB file content
 * @returns {object} - {models: Array<Array<object>>, modresMap: Map<string, string>}
 */
// Decode PDB fixed-width decimal or hybrid-36 residue/atom identifiers.
function _parseHybrid36(raw, width) {
    if (!raw) return NaN;
    const s = String(raw).trim();
    if (!s) return NaN;
    if (/^[+-]?\d+$/.test(s)) return parseInt(s, 10);
    if (s.length !== width) return NaN;
    const c0 = s.charCodeAt(0);
    const isUpper = c0 >= 65 && c0 <= 90;
    const isLower = c0 >= 97 && c0 <= 122;
    if (!isUpper && !isLower) return NaN;
    const base10 = width === 5 ? 100000 : 10000;
    const pow36 = width === 5 ? 1679616 : 46656; // 36^(width-1)
    let v = 0;
    for (let i = 0; i < s.length; i++) {
        const ch = s.charCodeAt(i);
        let d = -1;
        if (ch >= 48 && ch <= 57) d = ch - 48;
        else if (isUpper && ch >= 65 && ch <= 90) d = 10 + (ch - 65);
        else if (isLower && ch >= 97 && ch <= 122) d = 10 + (ch - 97);
        if (d < 0) return NaN;
        v = v * 36 + d;
    }
    const base = isUpper ? base10 : (base10 + 26 * pow36);
    return (v - 10 * pow36) + base;
}

function parsePDB(text, opts = null) {
    const models = [];
    let currentModelAtoms = [];
    const lines = text.split('\n');

    // Parse MODRES records: MODRES resName chainID resSeq stdResName comment
    // Columns: 12-15 (resName), 17 (chainID), 19-22 (resSeq), 25-27 (stdResName)
    const modresMap = new Map(); // resName -> stdResName

    // Parse CONECT records for explicit bonds
    const conectMap = new Map(); // atom serial -> [bonded atom serials]

    // 🔴 SSBOND, WHICH IS THE PDB'S _struct_conn disulf. Shaped exactly like a
    // CIF struct_conn row so both formats reach convertParsedToFrameData by one
    // path and resolve by one rule - see the disulf branch there.
    //
    // A PDB has no label/auth split: its residue number IS what atomIdToIndex
    // is keyed by, so these need no id gymnastics. That is the whole reason
    // this is worth having beyond parity - a multi-model PDB is what every
    // trajectory in tests/ is, and without SSBOND none of them can declare a
    // disulfide at all, so the renderer falls back to a 2.5 A distance and the
    // count moves frame to frame. Measured on _traj_3ptb.pdb before this: four
    // distinct values in six frames.
    //
    // Columns are the format's, 1-based and inclusive: chainID1 16, seqNum1
    // 18-21, chainID2 30, seqNum2 32-35.
    const structConn = [];

    let atomCount = 0;
    let modresCount = 0;
    let pdbSeg = 0;
    let lastChain = null;
    let lastResSeq = null;
    let sawTer = false;
    let seqFallbackMap = new Map();
    let nextFallbackSeq = 1;
    const resetModelTracking = () => {
        pdbSeg = 0;
        lastChain = null;
        lastResSeq = null;
        sawTer = false;
        seqFallbackMap = new Map();
        nextFallbackSeq = 1;
    };

    for (const line of lines) {
        if (line.startsWith('MODRES')) {
            // MODRES format: columns 12-15 (resName), 17 (chainID), 19-22 (resSeq), 25-27 (stdResName)
            const resName = line.substring(11, 15).trim();
            const stdResName = line.substring(24, 27).trim();
            if (resName && stdResName) {
                // Store mapping: modified residue name -> standard residue name
                modresMap.set(resName, stdResName);
                modresCount++;
            }
        }

        if (line.startsWith('SSBOND')) {
            const chain1 = line.substring(15, 16).trim();
            const seq1 = _parseHybrid36(line.substring(17, 21), 4);
            const chain2 = line.substring(29, 30).trim();
            const seq2 = _parseHybrid36(line.substring(31, 35), 4);
            if (chain1 && chain2 && Number.isFinite(seq1) && Number.isFinite(seq2)) {
                structConn.push({
                    chain1, seq1, atom1: 'SG',
                    chain2, seq2, atom2: 'SG',
                    type: 'disulf',
                });
            }
        }

        // ...and LINK, which is the PDB's _struct_conn covale: a covalent bond
        // between two residues - a crosslinker to the lysines it joined, a
        // covalent inhibitor to its cysteine. CONECT cannot say it, because a
        // protein residue's side chain is not a position until it is shown;
        // this reaches the same covale branch the CIF rows do, which keeps it
        // by residue and atom name. Columns: name1 13-16, chainID1 22, seqNum1
        // 23-26, name2 43-46, chainID2 52, seqNum2 53-56.
        // A LINK naming a METAL is skipped: the record covers coordination
        // as well as covalent bonds (`ZN ZN A 301 NE2 HIS`, a heme FE to its
        // histidine), and coordination is mmCIF's `metalc`, which is left out
        // for the reason CLAUDE.md gives - drawn as sticks it closes rings
        // that are not there.
        if (line.startsWith('LINK  ')
            && !linkAtomIsMetal(line.substring(12, 16))
            && !linkAtomIsMetal(line.substring(42, 46))) {
            const atom1 = line.substring(12, 16).trim();
            const chain1 = line.substring(21, 22).trim();
            const seq1 = _parseHybrid36(line.substring(22, 26), 4);
            const atom2 = line.substring(42, 46).trim();
            const chain2 = line.substring(51, 52).trim();
            const seq2 = _parseHybrid36(line.substring(52, 56), 4);
            if (atom1 && atom2 && chain1 && chain2
                && Number.isFinite(seq1) && Number.isFinite(seq2)) {
                structConn.push({ chain1, seq1, atom1, chain2, seq2, atom2, type: 'covale' });
            }
        }

        if (line.startsWith('CONECT')) {
            // CONECT is fixed-width: the record name in columns 1-6, this
            // atom's serial in 7-11, and up to FOUR partners in 12-16, 17-21,
            // 22-26 and 27-31. Zero-based that is 6..11, then 11..16 and every
            // five after it.
            //
            // 🔴 THE PARTNERS STARTED AT 12, ONE COLUMN LATE, and `trim()` hid
            // it for nine thousand nine hundred and ninety-nine atoms. A field
            // is RIGHT-justified, so a serial of four digits or fewer sits at
            // 12..16 with a space in front and reading 12..17 gives the same
            // number with a space after it. At five digits there is no padding
            // left: `12346` written at 11..16 is read as `23461` - the leading
            // digit of the serial dropped and the first digit of the NEXT
            // partner picked up. What comes back is a bond to an atom that is
            // usually not there (dropped in silence) and occasionally is
            // (drawn between the wrong two atoms). Every structure past 9,999
            // atoms, which is most of the ones that carry CONECT at all.
            const serial = _parseHybrid36(line.substring(6, 11), 5);
            if (!isNaN(serial)) {
                const bonded = [];
                for (let i = 0; i < 4; i++) {
                    const startCol = 11 + (i * 5);
                    const bondedSerial = _parseHybrid36(line.substring(startCol, startCol + 5), 5);
                    if (!isNaN(bondedSerial)) {
                        bonded.push(bondedSerial);
                    }
                }
                if (bonded.length > 0) {
                    if (!conectMap.has(serial)) {
                        conectMap.set(serial, []);
                    }
                    conectMap.get(serial).push(...bonded);
                }
            }
        }

        if (line.startsWith('TER')) {
            pdbSeg++;
            sawTer = true;
            lastResSeq = null;
        }

        if (line.startsWith('MODEL')) {
            if (currentModelAtoms.length > 0) {
                models.push(currentModelAtoms);
            }
            currentModelAtoms = [];
            resetModelTracking();
        }

        if (line.startsWith('ATOM') || line.startsWith('HETATM')) {
            const serial = _parseHybrid36(line.substring(6, 11), 5);
            const chain = line.substring(21, 22).trim();
            const rawSeqStr = line.substring(22, 26);
            const insCode = line.length > 26 ? line.substring(26, 27).trim() : '';
            const parsedSeq = _parseHybrid36(rawSeqStr, 4);
            const rawValid = Number.isFinite(parsedSeq);
            if (!sawTer && lastChain !== null && chain === lastChain && rawValid && lastResSeq !== null && parsedSeq < lastResSeq) {
                pdbSeg++;
            }
            sawTer = false;
            lastChain = chain;
            if (rawValid) lastResSeq = parsedSeq;
            let resSeq = parsedSeq;
            if (!rawValid) {
                const fKey = `${chain}\u0000${pdbSeg}\u0000${rawSeqStr.trim()}\u0000${insCode}`;
                if (seqFallbackMap.has(fKey)) {
                    resSeq = seqFallbackMap.get(fKey);
                } else {
                    resSeq = nextFallbackSeq++;
                    seqFallbackMap.set(fKey, resSeq);
                }
            }
            const resName = line.substring(17, 20).trim();
            const atomObj = {
                record: line.substring(0, 6).trim(),
                serial: serial,
                atomName: line.substring(12, 16).trim(),
                resName: resName,
                chain: chain,
                resSeq: resSeq,
                seg: pdbSeg,
                x: parseFloat(line.substring(30, 38)),
                y: parseFloat(line.substring(38, 46)),
                z: parseFloat(line.substring(46, 54)),
                b: parseFloat(line.substring(60, 66)),
                element: line.substring(76, 78).trim(),
                res_name: resName,
                res_seq: resSeq,
                authChain: chain,
                authSeq: resSeq,
            };
            if (insCode) atomObj.insCode = insCode;
            if (line.length > 16) {
                const alt = line[16];
                if (alt && alt !== ' ') atomObj.altLoc = alt;
            }
            currentModelAtoms.push(atomObj);
            atomCount++;
        }

        if (line.startsWith('ENDMDL')) {
            if (currentModelAtoms.length > 0) {
                models.push(currentModelAtoms);
                currentModelAtoms = [];
            }
            resetModelTracking();
        }
    }

    if (currentModelAtoms.length > 0) {
        models.push(currentModelAtoms);
    }

    if (models.length === 0 && currentModelAtoms.length > 0) {
        models.push(currentModelAtoms);
    }

    return { models, modresMap, conectMap, structConn };
}

/**
 * Parse CIF (mmCIF) file into models
 * @param {string} text - CIF file content
 * @returns {Array<Array<object>>} - Array of models, each containing atoms
 */
// The only loops any consumer of parseCIF's `loops` looks at. Adding a reader
// for another one means naming it here; the symptom of forgetting is that loop
// arriving with no rows rather than absent, which is what `skipped` marks.
const CIF_LOOPS_READ = [
    '_struct_conn.',
    '_chem_comp.',
    '_chem_comp_bond.',
    // ONE ROW PER MONOMER OF EACH POLYMER ENTITY, which is the cheapest exact
    // count of how long a polymer is - and the atom scanner needs that BEFORE
    // it reads a row, to know whether it may throw the row away. See
    // smallEntities below.
    '_entity_poly_seq.',
    '_pdbx_struct_assembly_gen.',
    '_pdbx_struct_oper_list.',
];

// PARSING, IN SLICES YOU CAN STOP BETWEEN.
//
// The body below is a generator so the same code can be drained two ways: all
// at once by parseCIF, which is what the tests and any synchronous caller
// want, or a slice at a time by parseCIFAsync, which hands control back to the
// browser between slices so the tab stays alive and the progress line can move
// on something real - the cursor's position in the file, not a timer.
//
// It yields a number in [0,1]: how much of the text the atom walk has passed.
// A slice is a fixed number of BYTES rather than of rows, since that is what
// the fraction is measured in and what makes each slice take about the same
// time.
// HOW OFTEN THE BAR CAN MOVE, which is the same question as how much the
// smoothness costs. Every yield lets the browser produce a frame, and a frame
// on this page is not free. Measured end to end on a 242 MB capsid through the
// real fetch button, counting the DISTINCT values the bar actually showed at
// frame time:
//
//   3 MB slices, timer yield    47 steps   3,650 ms
//   12 MB slices, timer yield   34 steps   3,225 ms
//   8 MB slices, scheduler.yield 17 steps  3,125 ms
//
// 12 MB is a step roughly every 90 ms - plainly moving - for about 100 ms over
// the cheapest option that still yields at all.
const PARSE_SLICE_BYTES = 12 << 20;
