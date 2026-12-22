// ============================================================================
// src/io/parse.js
// ---------------
// AI Context: SHARED STRUCTURE STAGES, RESIDUE CLASSIFICATION & BIOUNITS
// PDB lives in src/io/parse_pdb.js; mmCIF scanner/parser in src/io/parse_cif.js.
// ============================================================================
/**
 * Shared post-tokeniser structure stages: residue classification,
 * frame construction, connectivity, disulfide/covalent links, sidechains.
 */
function _py2dmolInitStructureStages(sidechainsApi, biounitApi) {
const WATER_RESNAMES = new Set([
    'HOH', 'DOD', 'WAT', 'SOL', 'TIP', 'TIP3', 'TIP4', 'T3P', 'T4P', 'SPC', 'SPCE', 'H2O', 'OH2', 'D2O',
]);
function isWaterResName(rn) {
    return !!rn && WATER_RESNAMES.has(rn);
}
const STANDARD_AMINO_ACIDS = new Set([
    "ALA", "ARG", "ASN", "ASP", "CYS", "GLU", "GLN", "GLY", "HIS", "ILE",
    "LEU", "LYS", "MET", "PHE", "PRO", "SER", "THR", "TRP", "TYR", "VAL"
]);

/**
 * Standard nucleic acid codes
 * Includes standard RNA (A, C, G, U) and DNA (DA, DC, DG, DT, T) codes
 * Also includes alternative notation (RA, RC, RG, RU for RNA)
 */
const STANDARD_NUCLEIC_ACIDS = new Set([
    // RNA codes
    "A", "C", "G", "U",
    "RA", "RC", "RG", "RU",  // Alternative RNA notation
    // DNA codes
    "DA", "DC", "DG", "DT", "T",  // T is DNA-specific (thymine)
    // Additional common codes
    "I",   // Inosine (can be RNA or DNA, but more common in RNA)
    "DI",  // Deoxyinosine (DNA)
    // 🔴 THE DICTIONARY'S UNKNOWN NUCLEOTIDES: DN (any DNA nucleotide) and N (any). AlphaFold 3
    // writes an unknown base this way, and a sketch of a strand still to be designed is nothing
    // else - one C4' a residue, with no ring for the structural fallback below to find. Unnamed
    // here, such a strand was not a polymer at all. DN votes DNA by its D; a bare N asks the sugar.
    "DN", "N"
]);

// NUCLEOTIDE_LIGANDS set removed - no longer needed with simplified classification
// Ligands are now identified by not being connected to chains, not by name exclusion

/**
 * Check if a residue is connected to neighboring residues in the same chain
 * Uses the same distance cutoffs as core/mol.js for consistency
 * @param {object} residue - Residue object with resName, record, atoms, chain, resSeq
 * @param {Array} allResidues - Array of all residue objects (for finding neighbors)
 * @param {string} type - 'P' for protein, 'D' for DNA, 'R' for RNA
 * @returns {boolean} - True if residue is connected to at least one neighbor
 */
// WHERE THE NEIGHBOURS ARE, so nobody has to look through everything to find
// four of them.
//
// isResidueConnected wants the residues in the same chain whose number is
// within two of its own - at most four candidates - and used to find them by
// walking the whole residue list. That is fine when a handful of residues ask.
// 7Y7A asks 8,830 times of a list 309,602 long, twice over, which is billions
// of comparisons and a browser that never comes back. 3J3Q never showed it
// because a capsid is standard residues nearly all the way down, and standard
// residues answer without asking.
//
// The index is cached on the array itself. Both callers build the list, sort
// it and then only read it, so it cannot go stale underneath us; the length
// check catches the case where someone starts.
// ====================================================================
// RESIDUES GROUPED BY CHAIN, THE CHAINS IN THE ORDER THE FILE GIVES THEM
//
// 🔴 THIS LIST IS THE FRAME'S POSITION ORDER, NOT ONLY A NEIGHBOUR LIST. It
// used to sort chains by `localeCompare`, for the neighbour checks - and the
// loop that builds the frame walks the same array, so a file written B then A
// was drawn A then B. A page that counts positions in its own file's order and
// colours by them then lands on the wrong chain. The neighbour checks need
// nothing from the order (residuesByChainSeq looks neighbours up by chain and
// number), so the chains keep the file's order: each at its first appearance.
// Within a chain residues stay sorted by number, as they always were.
function _dedupeAltResidues(allResidues) {
    if (!allResidues || allResidues.length < 2) return allResidues;
    const seen = new Set();
    let hasDup = false;
    for (let i = 0; i < allResidues.length; i++) {
        const r = allResidues[i];
        const k = r.chain + '\u0000' + r.resSeq + '\u0000' + (r.insCode || '') + '\u0000' + (r.seg || 0);
        if (seen.has(k)) { hasDup = true; break; }
        seen.add(k);
    }
    if (!hasDup) return allResidues;

    const bestAltByPos = new Map();
    for (let i = 0; i < allResidues.length; i++) {
        const r = allResidues[i];
        const alt = _residuePrimaryAlt(r.atoms);
        if (alt === null) continue;
        const k = r.chain + '\u0000' + r.resSeq + '\u0000' + (r.insCode || '') + '\u0000' + (r.seg || 0);
        const cur = bestAltByPos.get(k);
        if (cur === undefined || alt < cur) bestAltByPos.set(k, alt);
    }
    if (bestAltByPos.size === 0) return allResidues;

    const out = [];
    for (let i = 0; i < allResidues.length; i++) {
        const r = allResidues[i];
        const k = r.chain + '\u0000' + r.resSeq + '\u0000' + (r.insCode || '') + '\u0000' + (r.seg || 0);
        const bestAlt = bestAltByPos.get(k);
        if (bestAlt !== undefined) {
            const alt = _residuePrimaryAlt(r.atoms);
            if (alt !== null && alt !== bestAlt) continue;
        }
        out.push(r);
    }
    return out;
}

function inFileChainOrder(residues) {
    const first = new Map();
    residues.forEach((r, at) => { if (!first.has(r.chain)) first.set(r.chain, at); });
    return residues.sort((a, b) => {
        if (a.chain !== b.chain) return first.get(a.chain) - first.get(b.chain);
        const sa = a.seg || 0, sb = b.seg || 0;
        if (sa !== sb) return sa - sb;
        return a.resSeq - b.resSeq;
    });
}

function residuesByChainSeq(allResidues) {
    const cached = allResidues.__neighborIndex;
    if (cached && cached.n === allResidues.length) return cached.map;
    const map = new Map();
    for (const r of allResidues) {
        if (!r) continue;
        const key = r.chain + '\u0000' + r.resSeq;
        const at = map.get(key);
        if (at) at.push(r); else map.set(key, [r]);
    }
    try {
        Object.defineProperty(allResidues, '__neighborIndex',
            { value: { n: allResidues.length, map }, configurable: true, writable: true });
    } catch (e) { /* frozen array: just pay for the rebuild */ }
    return map;
}

function isResidueConnected(residue, allResidues, type) {
    if (!residue || !residue.atoms || !allResidues) {
        return false;
    }

    // Distance cutoffs (from core/mol.js)
    const PROTEIN_CHAINBREAK = 5.0;  // CA-CA distance
    const NUCLEIC_CHAINBREAK = 7.5;  // C4'-C4' distance
    const cutoff = (type === 'P') ? PROTEIN_CHAINBREAK : NUCLEIC_CHAINBREAK;
    const cutoffSq = cutoff * cutoff;

    // Get backbone atom for distance calculation
    let backboneAtom = null;
    if (type === 'P') {
        backboneAtom = residue.atoms.find(a => a.atomName === 'CA');
    } else {
        backboneAtom = residue.atoms.find(a => a.atomName === "C4'" || a.atomName === "C4*");
    }

    if (!backboneAtom) {
        return false;  // No backbone atom found
    }

    const backbonePos = [backboneAtom.x, backboneAtom.y, backboneAtom.z];
    const residueNum = residue.resSeq;  // Use residue number directly
    const chain = residue.chain;

    // Neighbours in the same chain within +/-2 of this residue's number. Looked
    // up rather than searched for - see residuesByChainSeq. A number that is
    // not a whole one cannot be reached by stepping, so that case keeps the
    // original walk and the original answer.
    let candidates;
    if (Number.isInteger(residueNum)) {
        const index = residuesByChainSeq(allResidues);
        candidates = [];
        for (const d of [-2, -1, 1, 2]) {
            const at = index.get(chain + '\u0000' + (residueNum + d));
            if (at) for (const r of at) candidates.push(r);
        }
    } else {
        candidates = allResidues;
    }

    for (const neighbor of candidates) {
        if (!neighbor || neighbor.chain !== chain) continue;
        if ((neighbor.seg || 0) !== (residue.seg || 0)) continue;

        // Check if neighbor is within +/-2 residue numbers (or distinct insCode at same resSeq)
        const resSeqDiff = Math.abs(neighbor.resSeq - residueNum);
        const diffIns = (neighbor.insCode || '') !== (residue.insCode || '');
        if (resSeqDiff > 2 || (resSeqDiff === 0 && (!diffIns || neighbor === residue))) continue;

        // Get neighbor's backbone atom
        let neighborBackboneAtom = null;
        if (type === 'P') {
            neighborBackboneAtom = neighbor.atoms.find(a => a.atomName === 'CA');
        } else {
            neighborBackboneAtom = neighbor.atoms.find(a => a.atomName === "C4'" || a.atomName === "C4*");
        }

        if (!neighborBackboneAtom) continue;

        // Calculate squared distance
        const dx = neighborBackboneAtom.x - backbonePos[0];
        const dy = neighborBackboneAtom.y - backbonePos[1];
        const dz = neighborBackboneAtom.z - backbonePos[2];
        const distSq = dx * dx + dy * dy + dz * dz;

        if (distSq < cutoffSq) {
            return true;  // Found a connected neighbor
        }
    }

    return false;  // No connected neighbors found
}

/**
 * Check if a residue is a real amino acid (standard or modified)
 * Simplified: only canonical amino acids + common modifications (MSE, etc.) + MODRES/CIF-defined if connected
 * @param {object} residue - Residue object with resName, record, atoms
 * @param {Map} modresMap - MODRES mapping (from PDB)
 * @param {Map} chemCompMap - Chemical component map (from CIF)
 * @param {Array} allResidues - Array of all residue objects (for connectivity check)
 * @returns {boolean} - True if residue is a real amino acid
 */
function isRealAminoAcid(residue, modresMap = null, chemCompMap = null, allResidues = null) {
    const resName = residue.resName;

    // 1. Check if it's a standard amino acid (always allowed, no connectivity check needed)
    if (STANDARD_AMINO_ACIDS.has(resName)) {
        return true;
    }

    // 2. Check common modifications dictionary (e.g., MSE->MET)
    const modifiedType = getModifiedResidueType(resName);
    if (modifiedType && modifiedType.type === 'P') {
        // Common modifications require connectivity check
        if (allResidues) {
            return isResidueConnected(residue, allResidues, 'P');
        }
        // If no allResidues provided, allow it (backward compatibility, but less strict)
        return true;
    }

    // 3. Check MODRES map (from PDB) - requires connectivity
    if (modresMap && modresMap.has(resName)) {
        const stdResName = modresMap.get(resName);
        if (STANDARD_AMINO_ACIDS.has(stdResName)) {
            // MODRES-defined modifications require connectivity check
            if (allResidues) {
                return isResidueConnected(residue, allResidues, 'P');
            }
            // If no allResidues provided, allow it (backward compatibility)
            return true;
        }
    }

    // 4. Check CIF chemical component map - requires connectivity
    if (chemCompMap && chemCompMap.has(resName)) {
        const compInfo = chemCompMap.get(resName);
        if (compInfo.type === 'P') {
            // Check if it maps to a standard amino acid
            const stdResName = compInfo.stdResName || compInfo.parent;
            if (stdResName && STANDARD_AMINO_ACIDS.has(stdResName)) {
                // CIF-defined modifications require connectivity check
                if (allResidues) {
                    return isResidueConnected(residue, allResidues, 'P');
                }
                // If no allResidues provided, allow it (backward compatibility)
                return true;
            }
        }
    }

    // 5. STRUCTURAL fallback: a residue carrying an N-CA-C backbone is an amino
    // acid whatever it is called, mirroring the ribose test in
    // isRealNucleicAcid. The dictionary above cannot list every non-standard
    // residue, and anything it misses does not merely render wrong - it is
    // dropped from the chain, so the backbone breaks and the gap reads as an
    // over-length bond rather than the missing residue it is. This also matches
    // the Python path, where gemmi's is_amino_acid() already accepts them.
    // Connectivity is still required, so free amino-acid ligands are not swept
    // in - it takes a CA within 5 A of an adjacent residue number in the chain.
    if (residue.atoms
        && residue.atoms.some(a => a.atomName === 'N')
        && residue.atoms.some(a => a.atomName === 'CA')
        && residue.atoms.some(a => a.atomName === 'C')) {
        if (allResidues) {
            return isResidueConnected(residue, allResidues, 'P');
        }
        return true;
    }

    // No other cases - return false (removed all "last resort" checks)
    return false;
}

// The 2' position, which is the only thing that tells DNA from RNA. Ribose
// carries a hydroxyl there (O2', plus its proton HO2'); deoxyribose carries a
// second hydrogen instead (H2''). Old files spell the prime as * and put the
// count first, so both conventions are listed.
const RIBOSE_2OH_ATOMS = new Set(["O2'", 'O2*', "HO2'", 'HO2*', "2HO'", '2HO*']);
const DEOXY_2H_ATOMS = new Set(["H2''", "H2'*", 'H2**', "2H2'", '2H2*']);

/**
 * DNA or RNA for one STANDARD nucleotide, or null when the file does not say.
 *
 * The base name alone cannot answer this. "A", "C", "G" and "I" are used for
 * both sugars - fibre models and older files write a whole B-DNA duplex as
 * "A C G T" - and taking the name at face value split one duplex into RNA
 * (A/C/G) plus DNA (T), so the renderer fed the A-form prediction to three
 * quarters of a B-form helix and the B-form one to its thymines.
 *
 * Only POSITIVE evidence counts. Concluding deoxy from a missing O2' looks
 * equivalent and is not: 1P79 models the 2'-hydroxyl's proton but omits the
 * oxygen itself, and that one absence turned a G in the middle of an RNA
 * chain into DNA. An unmodelled atom means the file is quiet, not that the
 * atom is absent - hence null, which the caller resolves per chain.
 *
 * T and U are decided by the base: thymine is DNA and uracil is RNA whatever
 * the sugar looks like, and a D or R prefix is the author saying so outright.
 */
function nucleicSugarVote(resName, residue) {
    if (resName === 'T' || resName === 'DI' || resName.startsWith('D')) return 'D';
    if (resName === 'U' || resName.startsWith('R')) return 'R';
    // bare A, C, G, I - ask the sugar
    const atoms = residue && residue.atoms;
    if (!atoms) return null;
    for (const a of atoms) {
        if (RIBOSE_2OH_ATOMS.has(a.atomName)) return 'R';
        if (DEOXY_2H_ATOMS.has(a.atomName)) return 'D';
    }
    return null;
}

/**
 * Same, but always answering. Used where there is no chain to consult; the
 * fallback is the historical one, so a bare name with no sugar reads as RNA.
 */
function standardNucleicType(resName, residue) {
    return nucleicSugarVote(resName, residue) || 'R';
}

/**
 * ONE SUGAR PER CHAIN. A duplex is one molecule and must get one answer: the
 * renderer picks its base-direction prediction and its helix geometry from
 * this letter, so a chain split between D and R is drawn as two different
 * kinds of helix interleaved. Residues that voted decide it for the residues
 * that could not.
 *
 * @param {Array<object>} allResidues - residues, each with .chain and .atoms
 * @returns {Map<string,string>} chain -> 'D' | 'R', only for chains that voted
 */
function resolveChainNucleicTypes(allResidues) {
    const tally = new Map();
    for (const residue of allResidues) {
        if (!STANDARD_NUCLEIC_ACIDS.has(residue.resName)) continue;
        const vote = nucleicSugarVote(residue.resName, residue);
        if (!vote) continue;
        let t = tally.get(residue.chain);
        if (!t) { t = { D: 0, R: 0 }; tally.set(residue.chain, t); }
        t[vote]++;
    }
    const out = new Map();
    for (const [chain, t] of tally) out.set(chain, t.D > t.R ? 'D' : 'R');
    return out;
}

/**
 * Check if a residue is a real nucleic acid (standard or modified)
 * Simplified: only canonical DNA/RNA + common modifications + MODRES/CIF-defined if connected
 * @param {object} residue - Residue object with resName, record, atoms
 * @param {Map} modresMap - MODRES mapping (from PDB)
 * @param {Map} chemCompMap - Chemical component map (from CIF)
 * @param {Array} allResidues - Array of all residue objects (for connectivity check)
 * @returns {string|null} - 'D' for DNA, 'R' for RNA, or null if not a real nucleic acid
 */
function isRealNucleicAcid(residue, modresMap = null, chemCompMap = null, allResidues = null) {
    const resName = residue.resName;

    // 1. Check if it's a standard nucleic acid (always allowed, no connectivity check needed)
    if (STANDARD_NUCLEIC_ACIDS.has(resName)) {
        return standardNucleicType(resName, residue);
    }

    // 2. Check common modifications dictionary - requires connectivity
    const modifiedType = getModifiedResidueType(resName);
    if (modifiedType && (modifiedType.type === 'D' || modifiedType.type === 'R')) {
        // Common modifications require connectivity check
        if (allResidues) {
            if (isResidueConnected(residue, allResidues, modifiedType.type)) {
                return modifiedType.type;
            }
            return null;  // Not connected
        }
        // If no allResidues provided, allow it (backward compatibility, but less strict)
        return modifiedType.type;
    }

    // 3. Check MODRES map (from PDB) - requires connectivity
    if (modresMap && modresMap.has(resName)) {
        const stdResName = modresMap.get(resName);
        if (STANDARD_NUCLEIC_ACIDS.has(stdResName)) {
            // the modified residue carries its own sugar, so read it there
            const nucleicType = standardNucleicType(stdResName, residue);
            // MODRES-defined modifications require connectivity check
            if (allResidues) {
                if (isResidueConnected(residue, allResidues, nucleicType)) {
                    return nucleicType;
                }
                return null;  // Not connected
            }
            // If no allResidues provided, allow it (backward compatibility)
            return nucleicType;
        }
    }

    // 4. Check CIF chemical component map - requires connectivity
    if (chemCompMap && chemCompMap.has(resName)) {
        const compInfo = chemCompMap.get(resName);
        if (compInfo.type === 'D' || compInfo.type === 'R') {
            // Check if it maps to a standard nucleic acid
            const stdResName = compInfo.stdResName || compInfo.parent;
            if (stdResName && STANDARD_NUCLEIC_ACIDS.has(stdResName)) {
                // CIF-defined modifications require connectivity check
                if (allResidues) {
                    if (isResidueConnected(residue, allResidues, compInfo.type)) {
                        return compInfo.type;
                    }
                    return null;  // Not connected
                }
                // If no allResidues provided, allow it (backward compatibility)
                return compInfo.type;
            }
        }
    }

    // 5. STRUCTURAL fallback: a residue carrying a ribose/deoxyribose ring is a
    // nucleotide whatever it is called. The dictionary above only lists PSU, so
    // tRNA modifications (YYG, 5MC, 1MA, 2MG, 7MG, OMC, OMG, 4SU, H2U ...) fell
    // through and were dropped from the chain - 1EHZ lost 3 residues and the
    // backbone broke at each one, which then looked like an over-length bond
    // rather than the missing residue it was. Mirrors the same fix in
    // viewer.py. Connectivity is still required, so free nucleotide ligands
    // (ATP, GTP) are not swept in.
    const atomNamed = (...names) => residue.atoms
        && residue.atoms.some(a => names.indexOf(a.atomName) !== -1);
    if (atomNamed("C4'", "C4*") && atomNamed("O4'", "O4*") && atomNamed("C1'", "C1*")) {
        // the 2'-OH is what separates ribose from deoxyribose, and it survives
        // any modification of the base itself
        const nucleicType = atomNamed("O2'", "O2*") ? 'R' : 'D';
        if (allResidues) {
            if (isResidueConnected(residue, allResidues, nucleicType)) {
                return nucleicType;
            }
            return null;
        }
        return nucleicType;
    }

    // No other cases - return null (removed all "last resort" checks and NUCLEOTIDE_LIGANDS exclusion)
    return null;
}

/**
 * Map modified residue codes to their parent types
 * Returns 'P' for protein, 'D' for DNA, 'R' for RNA, or null if not a modified standard residue
 */
const _MODIFIED_RESIDUE_MAP = {
    'MSE': { type: 'P', parent: 'MET' },
    'PTR': { type: 'P', parent: 'TYR' },
    'SEP': { type: 'P', parent: 'SER' },
    'TPO': { type: 'P', parent: 'THR' },
    'FME': { type: 'P', parent: 'MET' },
    'HYP': { type: 'P', parent: 'PRO' },
    'PCA': { type: 'P', parent: 'GLU' },
    'ALY': { type: 'P', parent: 'LYS' },
    'DAL': { type: 'P', parent: 'ALA' },
    'DAR': { type: 'P', parent: 'ARG' },
    'DSG': { type: 'P', parent: 'ASN' },
    'DAS': { type: 'P', parent: 'ASP' },
    'DCY': { type: 'P', parent: 'CYS' },
    'DGN': { type: 'P', parent: 'GLN' },
    'DGL': { type: 'P', parent: 'GLU' },
    'DHI': { type: 'P', parent: 'HIS' },
    'DIL': { type: 'P', parent: 'ILE' },
    'DLE': { type: 'P', parent: 'LEU' },
    'DLY': { type: 'P', parent: 'LYS' },
    'MED': { type: 'P', parent: 'MET' },
    'DPN': { type: 'P', parent: 'PHE' },
    'DPR': { type: 'P', parent: 'PRO' },
    'DSN': { type: 'P', parent: 'SER' },
    'DTH': { type: 'P', parent: 'THR' },
    'DTR': { type: 'P', parent: 'TRP' },
    'DTY': { type: 'P', parent: 'TYR' },
    'DVA': { type: 'P', parent: 'VAL' },
    '5MDA': { type: 'D', parent: 'DA' },
    '5MDC': { type: 'D', parent: 'DC' },
    '5MDG': { type: 'D', parent: 'DG' },
    'M6A': { type: 'R', parent: 'A' },
    'M5C': { type: 'R', parent: 'C' },
    'M7G': { type: 'R', parent: 'G' },
    'PSU': { type: 'R', parent: 'U' },
};

function getModifiedResidueType(resName) {
    return _MODIFIED_RESIDUE_MAP[resName] || null;
}

function normalizePlddt(value) {
    // If plddt is in 0-1 range, multiply by 100 to get 0-100 range
    if (typeof value === 'number' && !isNaN(value) && value >= 0 && value <= 1) {
        return value * 100;
    }
    return value;
}

/**
 * The element symbol for one parsed atom.
 *
 * THE COLUMN FIRST, ALWAYS. A PDB file names it in columns 77-78 and an mmCIF
 * in type_symbol, and that is the only place the two-letter elements can be
 * read reliably: a ligand atom called CL is chlorine in one file and a carbon
 * in another (haem names its four nitrogens NA, NB, NC, ND), and no rule over
 * names alone tells them apart.
 *
 * So when the column is silent - old PDB files leave it blank - this takes the
 * FIRST LETTER and stops. That reads chlorine as carbon, which is exactly what
 * the drawing did before any of this existed, and never invents a sodium out
 * of a nitrogen. The colour table only names N, O, S and SE, so a first-letter
 * guess is either right or uncoloured; a two-letter guess could be wrong AND
 * coloured.
 *
 * @param {object} atom - a parsed atom, with .element and .atomName
 * @returns {string} an uppercase symbol, or '' if there is nothing to go on
 */
function elementOfAtom(atom) {
    const col = (atom.element || '').trim().toUpperCase();
    if (col) return col;
    const m = /[A-Za-z]/.exec(atom.atomName || '');
    return m ? m[0].toUpperCase() : '';
}

// CONVERSION, ALSO IN SLICES. Same reason as parseCIFSteps: this is half a
// second on a capsid, made of five passes of 20-200 ms each, and run as one
// block it is half a second in which the browser produces no frames and the
// progress line is a still picture. Yielding a fraction between the passes -
// and inside the long one - is what lets it keep moving.
function _residueHasBackbone(residue) {
    let n = false, c = false;
    const atoms = residue.atoms;
    for (let i = 0; i < atoms.length; i++) {
        const nm = atoms[i].atomName;
        if (nm === 'N') n = true;
        else if (nm === 'C') c = true;
        if (n && c) return true;
    }
    return false;
}

function _cvStep1Group(atoms) {
    const residueMap = new Map();
    let runChain = null, runSeq = null, runIns = '', runSeg = 0, runName = null, runResidue = null;
    for (let ai = 0; ai < atoms.length; ai++) {
        const atom = atoms[ai];
        if (isWaterResName(atom.resName)) continue;
        const ins = atom.insCode || '';
        const seg = atom.seg || 0;
        let residue;
        if (runResidue !== null && atom.chain === runChain
            && atom.resSeq === runSeq && ins === runIns && seg === runSeg && atom.resName === runName) {
            residue = runResidue;
        } else {
            const resKey = atom.chain + ':' + atom.resSeq + ':' + ins + ':' + seg + ':' + atom.resName;
            residue = residueMap.get(resKey);
            if (!residue) {
                residue = {
                    atoms: [],
                    resName: atom.resName,
                    chain: atom.chain,
                    record: atom.record,
                    resSeq: atom.resSeq,
                    insCode: ins,
                    seg: seg,
                    caAtom: null,
                    c4Atom: null
                };
                if (atom.authChain !== undefined) residue.authChain = atom.authChain;
                if (atom.authSeq !== undefined) residue.authSeq = atom.authSeq;
                residueMap.set(resKey, residue);
            }
            runChain = atom.chain; runSeq = atom.resSeq; runIns = ins; runSeg = seg; runName = atom.resName;
            runResidue = residue;
        }
        residue.atoms.push(atom);
        if (!residue.caAtom && atom.atomName === 'CA') {
            residue.caAtom = atom;
        }
        if (!residue.c4Atom && (atom.atomName === "C4'" || atom.atomName === "C4*")) {
            residue.c4Atom = atom;
        }
    }
    return Array.from(residueMap.values());
}

function _isHeavySurfaceAtom(atom) {
    if (!atom) return false;
    const el = atom.element ? String(atom.element).trim().toUpperCase() : '';
    if (el) return el !== 'H' && el !== 'D';
    const nm = atom.atomName || '';
    return !(/^H\d*$|^H[A-Z0-9]+$/.test(nm) || /^[0-9]+[HD]/.test(nm));
}

function _residuePrimaryAlt(rAtoms) {
    let best = null;
    for (let i = 0; i < rAtoms.length; i++) {
        const alt = rAtoms[i].altLoc;
        if (alt && alt !== '.' && alt !== '?' && alt !== ' ') {
            if (best === null || alt < best) best = alt;
        }
    }
    return best;
}

function _appendSingleHeavyAtom(atom, ownerPos, fallbackChain, heavyOut, primaryAlt, opR = null, opT = null, useFallbackChain = false) {
    if (!_isHeavySurfaceAtom(atom)) return;
    const alt = atom.altLoc;
    if (alt && alt !== '.' && alt !== '?' && alt !== ' ' && primaryAlt && alt !== primaryAlt) return;
    let x = atom.x, y = atom.y, z = atom.z;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (opR && opT) {
        const nx = opR[0] * x + opR[1] * y + opR[2] * z + opT[0];
        const ny = opR[3] * x + opR[4] * y + opR[5] * z + opT[1];
        const nz = opR[6] * x + opR[7] * y + opR[8] * z + opT[2];
        x = nx; y = ny; z = nz;
    }
    const ch = (!useFallbackChain && atom.chain !== undefined && atom.chain !== '')
        ? String(atom.chain)
        : String(fallbackChain || 'A');
    let cid = heavyOut.chainMap.get(ch);
    if (cid === undefined) {
        cid = heavyOut.chainNames.length;
        heavyOut.chainNames.push(ch);
        heavyOut.chainMap.set(ch, cid);
    }
    heavyOut.coords.push(x, y, z);
    heavyOut.owners.push(ownerPos);
    heavyOut.chains.push(cid);
}

function _appendResidueHeavyAtoms(rAtoms, ownerPos, fallbackChain, heavyOut, opR = null, opT = null, useFallbackChain = false) {
    if (!heavyOut || !rAtoms || !rAtoms.length) return;
    const primaryAlt = _residuePrimaryAlt(rAtoms);
    for (let ai = 0; ai < rAtoms.length; ai++) {
        _appendSingleHeavyAtom(rAtoms[ai], ownerPos, fallbackChain, heavyOut, primaryAlt, opR, opT, useFallbackChain);
    }
}

function _cvStep2Init(allResidues, modresMap, chemCompMap, includeAllResidues, structConn, opts = null, packed = false) {
    const wantPolymerIds = !!(structConn && structConn.length > 0);
    const wantHeavy = !!(opts && (opts.keepHeavyAtoms || opts.keepBackbone));
    const wantAuthorIds = !!(opts && opts.keepAuthorIds);
    const chainNucleic = resolveChainNucleicTypes(allResidues);
    const SHORT_PEPTIDE_MAX = 2;
    const isProt = new Uint8Array(allResidues.length);
    const shortPeptideChains = new Set();
    const protPerChain = new Map();
    for (let idx = 0; idx < allResidues.length; idx++) {
        const r = allResidues[idx];
        const yes = includeAllResidues
            ? isRealAminoAcid(r, modresMap, chemCompMap, null, -1)
            : isRealAminoAcid(r, modresMap, chemCompMap, allResidues, idx);
        isProt[idx] = yes ? 1 : 0;
        const csk = r.chain + '\u0000' + (r.seg || 0);
        if (yes) protPerChain.set(csk, (protPerChain.get(csk) || 0) + 1);
    }
    if (!includeAllResidues) {
        for (const [csk, n] of protPerChain) {
            if (n <= SHORT_PEPTIDE_MAX) shortPeptideChains.add(csk);
        }
    }
    const coordsCap = packed ? Math.max(256, allResidues.length + 64) : 0;
    return {
        allResidues, chainNucleic, isProt, shortPeptideChains, wantPolymerIds, wantAuthorIds,
        packed: !!packed,
        posCount: 0,
        coordsCap,
        coordsFlat: packed ? new Float64Array(coordsCap * 3) : null,
        coords: packed ? null : [],
        plddts: [], position_chains: [], position_types: [],
        residues: [], residue_numbers: [], position_elements: [],
        auth_chains: wantAuthorIds ? [] : null,
        auth_residue_numbers: wantAuthorIds ? [] : null,
        atomSerialToIndex: new Map(), atomSerialByCopy: new Map(), atomIdToIndex: new Map(),
        multiAtomResidues: [], shortPeptideResidues: [], sidechainEntries: [],
        heavyOut: wantHeavy ? { coords: [], owners: [], chains: [], chainNames: [], chainMap: new Map() } : null,
        bonds: null, disulfideResidues: null, disulfUnresolved: 0, covalentLinks: null, result: null
    };
}

function _recordAtomSerial(atomSerialToIndex, atomSerialByCopy, copySfx, serial, idx) {
    if (serial === undefined || Number.isNaN(serial)) return;
    atomSerialToIndex.set(serial, idx);
    let m = atomSerialByCopy.get(copySfx);
    if (!m) { m = new Map(); atomSerialByCopy.set(copySfx, m); }
    m.set(serial, idx);
}

function _copySuffixOf(ch) {
    const bar = typeof ch === 'string' ? ch.indexOf('|') : -1;
    return bar >= 0 ? ch.slice(bar) : '';
}

function _cvPushCoord(st, x, y, z) {
    if (st.packed) {
        const idx = st.posCount++;
        if (idx >= st.coordsCap) {
            st.coordsCap *= 2;
            const next = new Float64Array(st.coordsCap * 3);
            next.set(st.coordsFlat);
            st.coordsFlat = next;
        }
        const o = idx * 3;
        st.coordsFlat[o] = x;
        st.coordsFlat[o + 1] = y;
        st.coordsFlat[o + 2] = z;
        return idx;
    }
    const idx = st.coords.length;
    st.coords.push([x, y, z]);
    return idx;
}

function _cvStep3EmitRange(st, startIdx, endIdx, modresMap, chemCompMap, includeAllResidues) {
    const { allResidues, chainNucleic, isProt, shortPeptideChains, wantPolymerIds, wantAuthorIds,
        plddts, position_chains, position_types, residues, residue_numbers,
        auth_chains, auth_residue_numbers, position_elements, atomSerialToIndex, atomSerialByCopy,
        atomIdToIndex, multiAtomResidues, shortPeptideResidues, sidechainEntries, heavyOut } = st;
    for (let idx = startIdx; idx < endIdx; idx++) {
        const residue = allResidues[idx];
        const is_protein = !!isProt[idx];
        const csk = residue.chain + '\u0000' + (residue.seg || 0);
        const shortPeptide = is_protein && shortPeptideChains.has(csk)
            && _residueHasBackbone(residue);
        let nucleicType = null;
        if (!is_protein) {
            nucleicType = includeAllResidues
                ? isRealNucleicAcid(residue, modresMap, chemCompMap, null, -1)
                : isRealNucleicAcid(residue, modresMap, chemCompMap, allResidues, idx);
        }
        if (nucleicType && !nucleicSugarVote(residue.resName, residue)
            && chainNucleic.has(residue.chain)) {
            nucleicType = chainNucleic.get(residue.chain);
        }

        if (is_protein && !shortPeptide) {
            const ca = residue.caAtom || residue.atoms.find(a => a.atomName === 'CA');
            if (ca) {
                const newIndex = _cvPushCoord(st, ca.x, ca.y, ca.z);
                const ch = ca.chain !== undefined ? ca.chain : residue.chain;
                const rseq = ca.resSeq !== undefined ? ca.resSeq : residue.resSeq;
                plddts.push(normalizePlddt(ca.b));
                position_chains.push(ch);
                position_types.push('P');
                residues.push(ca.res_name || ca.resName || residue.resName);
                residue_numbers.push(ca.res_seq !== undefined ? ca.res_seq : (ca.resSeq !== undefined ? ca.resSeq : residue.resSeq));
                if (wantAuthorIds) {
                    auth_chains.push(ca.authChain !== undefined ? ca.authChain : (residue.authChain !== undefined ? residue.authChain : ch));
                    auth_residue_numbers.push(ca.authSeq !== undefined ? ca.authSeq : (residue.authSeq !== undefined ? residue.authSeq : rseq));
                }
                sidechainEntries.push({ pos: newIndex, residue });
                if (heavyOut) _appendResidueHeavyAtoms(residue.atoms, newIndex, ch, heavyOut);
                _recordAtomSerial(atomSerialToIndex, atomSerialByCopy, _copySuffixOf(ch), ca.serial, newIndex);
                if (wantPolymerIds) {
                    atomIdToIndex.set(`${ch}:${rseq}:${ca.atomName}`, newIndex);
                }
            }
        } else if (nucleicType) {
            const c4_atom = residue.c4Atom || residue.atoms.find(a => a.atomName === "C4'" || a.atomName === "C4*");
            if (c4_atom) {
                const newIndex = _cvPushCoord(st, c4_atom.x, c4_atom.y, c4_atom.z);
                const ch = c4_atom.chain !== undefined ? c4_atom.chain : residue.chain;
                const rseq = c4_atom.resSeq !== undefined ? c4_atom.resSeq : residue.resSeq;
                plddts.push(normalizePlddt(c4_atom.b));
                position_chains.push(ch);
                position_types.push(nucleicType);
                residues.push(c4_atom.res_name || c4_atom.resName || residue.resName);
                residue_numbers.push(c4_atom.res_seq !== undefined ? c4_atom.res_seq : (c4_atom.resSeq !== undefined ? c4_atom.resSeq : residue.resSeq));
                if (wantAuthorIds) {
                    auth_chains.push(c4_atom.authChain !== undefined ? c4_atom.authChain : (residue.authChain !== undefined ? residue.authChain : ch));
                    auth_residue_numbers.push(c4_atom.authSeq !== undefined ? c4_atom.authSeq : (residue.authSeq !== undefined ? residue.authSeq : rseq));
                }
                sidechainEntries.push({ pos: newIndex, residue, nucleic: true });
                if (heavyOut) _appendResidueHeavyAtoms(residue.atoms, newIndex, ch, heavyOut);
                _recordAtomSerial(atomSerialToIndex, atomSerialByCopy, _copySuffixOf(ch), c4_atom.serial, newIndex);
                if (wantPolymerIds) {
                    atomIdToIndex.set(`${ch}:${rseq}:${c4_atom.atomName}`, newIndex);
                }
            }
        } else {
            multiAtomResidues.push(residue);
            const rAtoms = residue.atoms;
            const ligAlt = heavyOut ? _residuePrimaryAlt(rAtoms) : null;
            let spChain = residue.chain, spIdxN = -1, spIdxC = -1;
            for (let ai = 0; ai < rAtoms.length; ai++) {
                const atom = rAtoms[ai];
                if (atom.element !== 'H' && atom.element !== 'D') {
                    const newIndex = _cvPushCoord(st, atom.x, atom.y, atom.z);
                    const ch = atom.chain !== undefined ? atom.chain : residue.chain;
                    const rseq = atom.resSeq !== undefined ? atom.resSeq : residue.resSeq;
                    spChain = ch;
                    if (atom.atomName === 'N' && spIdxN < 0) spIdxN = newIndex;
                    else if (atom.atomName === 'C' && spIdxC < 0) spIdxC = newIndex;
                    plddts.push(normalizePlddt(atom.b));
                    position_chains.push(ch);
                    position_types.push('L');
                    position_elements[newIndex] = elementOfAtom(atom);
                    residues.push(atom.res_name || atom.resName || residue.resName);
                    residue_numbers.push(atom.res_seq !== undefined ? atom.res_seq : (atom.resSeq !== undefined ? atom.resSeq : residue.resSeq));
                    if (wantAuthorIds) {
                        auth_chains.push(atom.authChain !== undefined ? atom.authChain : (residue.authChain !== undefined ? residue.authChain : ch));
                        auth_residue_numbers.push(atom.authSeq !== undefined ? atom.authSeq : (residue.authSeq !== undefined ? residue.authSeq : rseq));
                    }
                    if (heavyOut) _appendSingleHeavyAtom(atom, newIndex, ch, heavyOut, ligAlt);
                    _recordAtomSerial(atomSerialToIndex, atomSerialByCopy, _copySuffixOf(ch), atom.serial, newIndex);
                    const idKey = `${ch}:${rseq}:${atom.atomName}`;
                    atomIdToIndex.set(idKey, newIndex);
                }
            }
            if (shortPeptide && (spIdxN >= 0 || spIdxC >= 0)) {
                shortPeptideResidues.push({ chain: spChain, seg: residue.seg || 0, idxN: spIdxN, idxC: spIdxC });
            }
        }
    }
}

function _cvStep4ResolveBonds(st, conectMap, structConn, chemCompBondMap) {
    const { plddts, position_chains, position_types, residues, residue_numbers,
        position_elements, atomSerialToIndex, atomSerialByCopy, atomIdToIndex,
        multiAtomResidues, shortPeptideResidues } = st;
    const posLen = st.packed ? st.posCount : st.coords.length;
    if (st.packed && st.coordsFlat.length !== posLen * 3) {
        st.coordsFlat = st.coordsFlat.slice(0, posLen * 3);
    }
    const coords = st.packed ? st.coordsFlat : st.coords;

    const bonds = [];
    const processedBonds = new Set();
    const addBond = (i, j) => {
        const a = i < j ? i : j;
        const b = i < j ? j : i;
        const bondKey = `${a}-${b}`;
        if (!processedBonds.has(bondKey)) {
            processedBonds.add(bondKey);
            bonds.push([a, b]);
        }
    };

    // 1. Process PDB CONECT records per assembly copy
    if (conectMap && conectMap.size > 0) {
        const maps = (atomSerialByCopy && atomSerialByCopy.size > 0)
            ? atomSerialByCopy.values() : [atomSerialToIndex];
        for (const serialMap of maps) {
            for (const [serial1, bondedSerials] of conectMap.entries()) {
                const idx1 = serialMap.get(serial1);
                if (idx1 === undefined) continue;
                for (const serial2 of bondedSerials) {
                    const idx2 = serialMap.get(serial2);
                    if (idx2 === undefined) continue;
                    addBond(idx1, idx2);
                }
            }
        }
    }

    // 2. Process CIF _struct_conn records across all drawn assembly copies
    const disulfideResidues = [];
    let disulfUnresolved = 0;
    const covalentLinks = [];
    if (structConn && structConn.length > 0) {
        const allCopySuffixes = [];
        const seenSuffix = new Set();
        const drawnChains = new Set();
        for (let i = 0; i < position_chains.length; i++) {
            const ch = position_chains[i];
            drawnChains.add(ch);
            const sfx = _copySuffixOf(ch);
            if (!seenSuffix.has(sfx)) {
                seenSuffix.add(sfx);
                allCopySuffixes.push(sfx);
            }
        }
        const seenDisulf = new Set();
        const seenCovalent = new Set();
        const endOf = (chain, seq, atom, idx) => {
            if (idx !== undefined) return [idx, ''];
            const ca = atomIdToIndex.get(`${chain}:${seq}:CA`);
            return ca === undefined ? null : [ca, atom];
        };

        for (const sfx of allCopySuffixes) {
            for (const conn of structConn) {
                const c1 = conn.chain1 + sfx;
                const c2 = conn.chain2 + sfx;
                if (!drawnChains.has(c1) || !drawnChains.has(c2)) continue;

                const key1 = `${c1}:${conn.seq1}:${conn.atom1}`;
                const key2 = `${c2}:${conn.seq2}:${conn.atom2}`;

                if (conn.type === 'disulf') {
                    const r1 = atomIdToIndex.get(`${c1}:${conn.seq1}:CA`);
                    const r2 = atomIdToIndex.get(`${c2}:${conn.seq2}:CA`);
                    if (r1 !== undefined && r2 !== undefined && r1 !== r2
                        && residues[r1] === 'CYS' && residues[r2] === 'CYS') {
                        const a = r1 < r2 ? r1 : r2;
                        const b = r1 < r2 ? r2 : r1;
                        const dk = `${a}-${b}`;
                        if (!seenDisulf.has(dk)) {
                            seenDisulf.add(dk);
                            disulfideResidues.push([a, b]);
                        }
                    } else {
                        disulfUnresolved += 1;
                    }
                }

                const idx1 = atomIdToIndex.get(key1);
                const idx2 = atomIdToIndex.get(key2);

                if (idx1 !== undefined && idx2 !== undefined) {
                    addBond(idx1, idx2);
                    continue;
                }

                if (conn.type !== 'covale') continue;
                const e1 = endOf(c1, conn.seq1, conn.atom1, idx1);
                const e2 = endOf(c2, conn.seq2, conn.atom2, idx2);
                if (e1 && e2 && e1[0] !== e2[0]) {
                    const lkKey = `${e1[0]}:${e2[0]}:${e1[1]}:${e2[1]}`;
                    if (!seenCovalent.has(lkKey)) {
                        seenCovalent.add(lkKey);
                        covalentLinks.push([e1[0], e2[0], e1[1], e2[1]]);
                    }
                }
            }
        }
    }

    // 3. Process explicit bonds from _chem_comp_bond (CIF component bonds)
    if (chemCompBondMap && chemCompBondMap.size > 0) {
        for (const residue of multiAtomResidues) {
            const resName = residue.resName;
            if (chemCompBondMap.has(resName)) {
                const bondsInComp = chemCompBondMap.get(resName);
                for (const bondDef of bondsInComp) {
                    const idx1 = atomIdToIndex.get(`${residue.chain}:${residue.resSeq}:${bondDef.atom1}`);
                    const idx2 = atomIdToIndex.get(`${residue.chain}:${residue.resSeq}:${bondDef.atom2}`);
                    if (idx1 !== undefined && idx2 !== undefined) {
                        addBond(idx1, idx2);
                    }
                }
            }
        }
    }

    // 4. Connect consecutive peptide C->N bonds in short-peptide chains
    if (shortPeptideResidues && shortPeptideResidues.length > 1) {
        for (let k = 0; k + 1 < shortPeptideResidues.length; k++) {
            const a = shortPeptideResidues[k];
            const b = shortPeptideResidues[k + 1];
            if (a.chain !== b.chain || a.seg !== b.seg || a.idxC < 0 || b.idxN < 0 || a.idxC === b.idxN) continue;
            let dx, dy, dz;
            if (st.packed) {
                const o1 = a.idxC * 3, o2 = b.idxN * 3;
                dx = coords[o1] - coords[o2];
                dy = coords[o1 + 1] - coords[o2 + 1];
                dz = coords[o1 + 2] - coords[o2 + 2];
            } else {
                const p1 = coords[a.idxC], p2 = coords[b.idxN];
                dx = p1[0] - p2[0];
                dy = p1[1] - p2[1];
                dz = p1[2] - p2[2];
            }
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > 0.81 && d2 < 3.61) addBond(a.idxC, b.idxN);
        }
    }

    let anyElements = false;
    for (let i = 0; i < posLen; i++) {
        if (position_elements[i]) anyElements = true; else position_elements[i] = '';
    }

    const result = { coords, atomIdToIndex };
    if (anyElements) {
        result.position_elements = position_elements;
    }

    if (bonds.length > 0) {
        result.bonds = bonds;
    }
    if (disulfideResidues.length > 0 && disulfUnresolved === 0) {
        result.disulfideResidues = disulfideResidues;
    }

    if (position_types.length > 0) {
        result.position_types = position_types;
    }
    let anyPlddt = false;
    for (let i = 0; i < plddts.length; i++) {
        if (!Number.isNaN(plddts[i])) { anyPlddt = true; break; }
    }
    if (anyPlddt) {
        result.plddts = plddts;
    } else if (!st.packed && plddts.length > 0) {
        console.warn('All pLDDT values are NaN - B-factor column may be empty in PDB file');
    }

    if (position_chains.length > 0) {
        result.chains = position_chains;
    }
    let anyResName = false;
    for (let i = 0; i < residues.length; i++) {
        const r = residues[i];
        if (r && r.trim()) { anyResName = true; break; }
    }
    if (anyResName) {
        result.position_names = residues;
    }
    let anyResNum = false;
    for (let i = 0; i < residue_numbers.length; i++) {
        if (!Number.isNaN(residue_numbers[i])) { anyResNum = true; break; }
    }
    if (anyResNum) {
        result.residue_numbers = residue_numbers;
    }
    if (st.wantAuthorIds) {
        result.auth_chains = st.auth_chains;
        result.auth_residue_numbers = st.auth_residue_numbers;
    }
    st.covalentLinks = covalentLinks;
    st.result = result;
}

function _packWorkerResult(result, st) {
    const n = st.posCount;
    const typeCodes = new Uint8Array(n);
    const pt = result.position_types || st.position_types;
    for (let i = 0; i < n; i++) {
        const c = pt[i];
        typeCodes[i] = c === 'P' ? 0 : (c === 'D' ? 1 : (c === 'R' ? 2 : 3));
    }
    const rnSrc = result.residue_numbers || st.residue_numbers;
    const resNums = new Int32Array(n);
    for (let i = 0; i < n; i++) resNums[i] = rnSrc[i];

    const packDict = (arr) => {
        const map = new Map();
        const dict = [];
        let idx = new Uint16Array(n);
        let wide = false;
        for (let i = 0; i < n; i++) {
            const s = arr[i] || '';
            let id = map.get(s);
            if (id === undefined) {
                id = dict.length;
                if (id === 65536 && !wide) {
                    const next = new Uint32Array(n);
                    next.set(idx);
                    idx = next;
                    wide = true;
                }
                dict.push(s);
                map.set(s, id);
            }
            idx[i] = id;
        }
        return { idx, dict };
    };

    const chP = packDict(result.chains || st.position_chains);
    const nmP = packDict(result.position_names || st.residues);
    const elArr = result.position_elements;
    const elP = elArr ? packDict(elArr) : { idx: null, dict: null };
    const plddts = result.plddts ? new Float32Array(result.plddts) : null;

    let bondsFlat = null;
    if (result.bonds && result.bonds.length > 0) {
        const b = result.bonds;
        bondsFlat = new Int32Array(b.length * 2);
        for (let i = 0; i < b.length; i++) {
            bondsFlat[i * 2] = b[i][0];
            bondsFlat[i * 2 + 1] = b[i][1];
        }
    }
    let disulfideFlat = null;
    if (result.disulfideResidues && result.disulfideResidues.length > 0) {
        const dr = result.disulfideResidues;
        disulfideFlat = new Int32Array(dr.length * 2);
        for (let i = 0; i < dr.length; i++) {
            disulfideFlat[i * 2] = dr[i][0];
            disulfideFlat[i * 2 + 1] = dr[i][1];
        }
    }

    const out = {
        n,
        coordsFlat: st.coordsFlat,
        resNums,
        typeCodes,
        plddts,
        chainIdx: chP.idx,
        chainDict: chP.dict,
        nameIdx: nmP.idx,
        nameDict: nmP.dict,
        elemIdx: elP.idx,
        elemDict: elP.dict,
        bondsFlat,
        sidechains: result.sidechains || null,
        heavyAtoms: result.heavyAtoms || null,
        covalentLinks: (result.covalentLinks && result.covalentLinks.length) ? result.covalentLinks : null,
    };
    if (disulfideFlat) out.disulfideFlat = disulfideFlat;
    if (result.auth_chains && result.auth_residue_numbers) {
        const achP = packDict(result.auth_chains);
        const arn = result.auth_residue_numbers;
        const authResNums = new Int32Array(n);
        for (let i = 0; i < n; i++) authResNums[i] = arn[i];
        out.authChainIdx = achP.idx;
        out.authChainDict = achP.dict;
        out.authResNums = authResNums;
    }
    return out;
}

function _cvStep5AttachSidechains(st, useTemplateCache = false) {
    const { sidechainEntries, covalentLinks, result, heavyOut } = st;
    const coordSrc = st.packed ? st.coordsFlat : st.coords;
    const sidechains = sidechainsApi && sidechainsApi.buildSidechainTable
        ? sidechainsApi.buildSidechainTable(coordSrc, sidechainEntries, useTemplateCache)
        : null;
    if (sidechains) {
        result.sidechains = sidechains;
    }
    if (heavyOut && heavyOut.owners.length > 0) {
        const ChainArr = heavyOut.chainNames && heavyOut.chainNames.length > 65535 ? Uint32Array : Uint16Array;
        result.heavyAtoms = {
            coords: new Float32Array(heavyOut.coords),
            owners: new Int32Array(heavyOut.owners),
            chains: new ChainArr(heavyOut.chains),
            chainNames: heavyOut.chainNames,
        };
    }
    if (covalentLinks.length > 0) {
        const qPos = new Set();
        for (let li = 0; li < covalentLinks.length; li++) {
            const lk = covalentLinks[li];
            if (lk[2]) qPos.add(lk[0]);
            if (lk[3]) qPos.add(lk[1]);
        }
        const known = new Set();
        if (sidechains && qPos.size > 0) {
            const scPos = sidechains.pos;
            const scNames = sidechains.names;
            for (let k = 0; k < scPos.length; k++) {
                const p = scPos[k];
                if (qPos.has(p)) known.add(p + ':' + scNames[k]);
            }
        }
        const kept = covalentLinks.filter(([a, b, na, nb]) =>
            (!na || known.has(a + ':' + na)) && (!nb || known.has(b + ':' + nb)));
        if (kept.length) result.covalentLinks = kept;
    }
    return st.packed ? _packWorkerResult(result, st) : result;
}

function _opIsIdentity(op) {
    const R = op.R, t = op.t;
    return R[0] === 1 && R[1] === 0 && R[2] === 0
        && R[3] === 0 && R[4] === 1 && R[5] === 0
        && R[6] === 0 && R[7] === 0 && R[8] === 1
        && t[0] === 0 && t[1] === 0 && t[2] === 0;
}

function _classifyDepositedModel(allResidues, depInit, modresMap, chemCompMap, includeAllResidues, wantHeavy) {
    const { chainNucleic, isProt, shortPeptideChains } = depInit;
    const chainRuns = [];
    let curChain = null;
    let curRun = null;
    let depPosTotal = 0;
    for (let idx = 0; idx < allResidues.length; idx++) {
        const residue = allResidues[idx];
        if (residue.chain !== curChain || !curRun) {
            curChain = residue.chain;
            curRun = { chain: curChain, items: [], posCount: 0 };
            chainRuns.push(curRun);
        }
        const is_protein = !!isProt[idx];
        const csk = residue.chain + '\u0000' + (residue.seg || 0);
        const shortPeptide = is_protein && shortPeptideChains.has(csk)
            && _residueHasBackbone(residue);
        let nucleicType = null;
        if (!is_protein) {
            nucleicType = includeAllResidues
                ? isRealNucleicAcid(residue, modresMap, chemCompMap, null, -1)
                : isRealNucleicAcid(residue, modresMap, chemCompMap, allResidues, idx);
        }
        if (nucleicType && !nucleicSugarVote(residue.resName, residue)
            && chainNucleic.has(residue.chain)) {
            nucleicType = chainNucleic.get(residue.chain);
        }
        if (is_protein && !shortPeptide) {
            const ca = residue.caAtom || residue.atoms.find(a => a.atomName === 'CA');
            if (ca) {
                curRun.items.push({ kind: 1, residue, atom: ca });
                curRun.posCount++;
                depPosTotal++;
            }
        } else if (nucleicType) {
            const c4 = residue.c4Atom || residue.atoms.find(a => a.atomName === "C4'" || a.atomName === "C4*");
            if (c4) {
                curRun.items.push({ kind: 2, residue, atom: c4, nucType: nucleicType });
                curRun.posCount++;
                depPosTotal++;
            }
        } else {
            const rAtoms = residue.atoms;
            const ligAtoms = [];
            for (let ai = 0; ai < rAtoms.length; ai++) {
                const atom = rAtoms[ai];
                if (atom.element !== 'H' && atom.element !== 'D') ligAtoms.push(atom);
            }
            if (ligAtoms.length > 0) {
                curRun.items.push({
                    kind: 3,
                    residue,
                    atoms: ligAtoms,
                    shortPeptide,
                    ligAlt: wantHeavy ? _residuePrimaryAlt(rAtoms) : null,
                });
                curRun.posCount += ligAtoms.length;
                depPosTotal += ligAtoms.length;
            }
        }
    }
    return { chainRuns, depPosTotal };
}

function convertModelResiduesToFrame(allResidues, cfg = null) {
    const modresMap = (cfg && cfg.modresMap) || null;
    const chemCompMap = (cfg && cfg.chemCompMap) || null;
    const includeAllResidues = !!(cfg && cfg.includeAllResidues);
    const conectMap = (cfg && cfg.conectMap) || null;
    const structConn = (cfg && cfg.structConn) || null;
    const chemCompBondMap = (cfg && cfg.chemCompBondMap) || null;
    const ops = (cfg && cfg.ops) || null;
    const opts = (cfg && cfg.opts) || null;
    const packed = !!(cfg && cfg.packed);

    allResidues = _dedupeAltResidues(allResidues);
    inFileChainOrder(allResidues);

    let workResidues = allResidues;
    let expOps = null;
    if (ops && ops.length === 1 && ops[0].id === '1' && _opIsIdentity(ops[0])) {
        const ch = ops[0].chains;
        if (ch && ch.length > 0) {
            const allow = new Set(ch);
            const filtered = allResidues.filter((r) => allow.has(r.chain));
            if (filtered.length > 0) workResidues = filtered;
        }
    } else if (ops && ops.length > 0) {
        expOps = ops;
    }

    if (!expOps) {
        const st = _cvStep2Init(workResidues, modresMap, chemCompMap, includeAllResidues, structConn, opts, packed);
        _cvStep3EmitRange(st, 0, workResidues.length, modresMap, chemCompMap, includeAllResidues);
        _cvStep4ResolveBonds(st, conectMap, structConn, chemCompBondMap);
        return _cvStep5AttachSidechains(st, false);
    }

    const wantHeavy = !!(opts && (opts.keepHeavyAtoms || opts.keepBackbone));
    const wantAuthorIds = !!(opts && opts.keepAuthorIds);
    const depInit = _cvStep2Init(allResidues, modresMap, chemCompMap, includeAllResidues, structConn, opts, false);
    const { chainRuns, depPosTotal } = _classifyDepositedModel(
        allResidues, depInit, modresMap, chemCompMap, includeAllResidues, wantHeavy
    );

    const plan = [];
    let totalPos = 0;
    for (let oi = 0; oi < expOps.length; oi++) {
        const op = expOps[oi];
        const opChains = op.chains;
        if (opChains && opChains.length > 0) {
            const want = new Set(opChains);
            for (let ci = 0; ci < chainRuns.length; ci++) {
                const run = chainRuns[ci];
                if (want.has(run.chain)) {
                    plan.push({ op, run });
                    totalPos += run.posCount;
                }
            }
        } else {
            for (let ci = 0; ci < chainRuns.length; ci++) {
                const run = chainRuns[ci];
                plan.push({ op, run });
                totalPos += run.posCount;
            }
        }
    }

    if (totalPos === 0 && depPosTotal > 0) {
        const stFallback = _cvStep2Init(allResidues, modresMap, chemCompMap, includeAllResidues, structConn, opts, packed);
        _cvStep3EmitRange(stFallback, 0, allResidues.length, modresMap, chemCompMap, includeAllResidues);
        _cvStep4ResolveBonds(stFallback, conectMap, structConn, chemCompBondMap);
        return _cvStep5AttachSidechains(stFallback, false);
    }

    const coordsFlat = packed ? new Float64Array(totalPos * 3) : null;
    const coords = packed ? null : new Array(totalPos);
    const plddts = new Array(totalPos);
    const position_chains = new Array(totalPos);
    const position_types = new Array(totalPos);
    const residues = new Array(totalPos);
    const residue_numbers = new Array(totalPos);
    const auth_chains = wantAuthorIds ? new Array(totalPos) : null;
    const auth_residue_numbers = wantAuthorIds ? new Array(totalPos) : null;
    const position_elements = new Array(totalPos);
    const atomSerialToIndex = new Map();
    const atomSerialByCopy = new Map();
    const atomIdToIndex = new Map();
    const multiAtomResidues = [];
    const shortPeptideResidues = [];
    const sidechainEntries = [];
    const heavyOut = wantHeavy ? { coords: [], owners: [], chains: [], chainNames: [], chainMap: new Map() } : null;
    const wantPolymerIds = depInit.wantPolymerIds;

    let writePos = 0;
    const chainNameCache = new Map();
    for (let pi = 0; pi < plan.length; pi++) {
        const entry = plan[pi];
        const op = entry.op;
        const run = entry.run;
        const copySfx = op.id === '1' ? '' : ('|' + op.id);
        let ch;
        if (op.id === '1') {
            ch = run.chain;
        } else {
            const ck = run.chain + '\u0000' + op.id;
            ch = chainNameCache.get(ck);
            if (ch === undefined) {
                ch = String(run.chain || '') + '|' + op.id;
                chainNameCache.set(ck, ch);
            }
        }
        const isIdent = _opIsIdentity(op);
        const opR = isIdent ? null : op.R;
        const opT = isIdent ? null : op.t;
        const r0 = opR ? opR[0] : 1, r1 = opR ? opR[1] : 0, r2 = opR ? opR[2] : 0;
        const r3 = opR ? opR[3] : 0, r4 = opR ? opR[4] : 1, r5 = opR ? opR[5] : 0;
        const r6 = opR ? opR[6] : 0, r7 = opR ? opR[7] : 0, r8 = opR ? opR[8] : 1;
        const t0 = opT ? opT[0] : 0, t1 = opT ? opT[1] : 0, t2 = opT ? opT[2] : 0;

        const items = run.items;
        for (let ii = 0; ii < items.length; ii++) {
            const it = items[ii];
            const res = it.residue;
            if (it.kind === 1 || it.kind === 2) {
                const atom = it.atom;
                const rseq = atom.resSeq !== undefined ? atom.resSeq : res.resSeq;
                const ax = atom.x, ay = atom.y, az = atom.z;
                const wx = opR ? (r0 * ax + r1 * ay + r2 * az + t0) : ax;
                const wy = opR ? (r3 * ax + r4 * ay + r5 * az + t1) : ay;
                const wz = opR ? (r6 * ax + r7 * ay + r8 * az + t2) : az;
                const idx = writePos++;
                if (packed) {
                    const c0 = idx * 3;
                    coordsFlat[c0] = wx; coordsFlat[c0 + 1] = wy; coordsFlat[c0 + 2] = wz;
                } else {
                    coords[idx] = [wx, wy, wz];
                }
                plddts[idx] = normalizePlddt(atom.b);
                position_chains[idx] = ch;
                position_types[idx] = it.kind === 1 ? 'P' : it.nucType;
                residues[idx] = atom.res_name || atom.resName || res.resName;
                residue_numbers[idx] = atom.res_seq !== undefined ? atom.res_seq : (atom.resSeq !== undefined ? atom.resSeq : res.resSeq);
                if (wantAuthorIds) {
                    const baseAch = atom.authChain !== undefined ? atom.authChain : (res.authChain !== undefined ? res.authChain : run.chain);
                    auth_chains[idx] = copySfx ? (String(baseAch || '') + copySfx) : baseAch;
                    auth_residue_numbers[idx] = atom.authSeq !== undefined ? atom.authSeq : (res.authSeq !== undefined ? res.authSeq : rseq);
                }
                sidechainEntries.push({
                    pos: idx,
                    residue: res,
                    nucleic: it.kind === 2,
                    opR,
                    opT,
                });
                if (heavyOut) _appendResidueHeavyAtoms(res.atoms, idx, ch, heavyOut, opR, opT, true);
                _recordAtomSerial(atomSerialToIndex, atomSerialByCopy, copySfx, atom.serial, idx);
                if (wantPolymerIds) atomIdToIndex.set(`${ch}:${rseq}:${atom.atomName}`, idx);
            } else {
                multiAtomResidues.push({ resName: res.resName, chain: ch, resSeq: res.resSeq });
                const rAtoms = it.atoms;
                let spIdxN = -1, spIdxC = -1;
                for (let ai = 0; ai < rAtoms.length; ai++) {
                    const atom = rAtoms[ai];
                    const rseq = atom.resSeq !== undefined ? atom.resSeq : res.resSeq;
                    const ax = atom.x, ay = atom.y, az = atom.z;
                    const wx = opR ? (r0 * ax + r1 * ay + r2 * az + t0) : ax;
                    const wy = opR ? (r3 * ax + r4 * ay + r5 * az + t1) : ay;
                    const wz = opR ? (r6 * ax + r7 * ay + r8 * az + t2) : az;
                    const idx = writePos++;
                    if (atom.atomName === 'N' && spIdxN < 0) spIdxN = idx;
                    else if (atom.atomName === 'C' && spIdxC < 0) spIdxC = idx;
                    if (packed) {
                        const c0 = idx * 3;
                        coordsFlat[c0] = wx; coordsFlat[c0 + 1] = wy; coordsFlat[c0 + 2] = wz;
                    } else {
                        coords[idx] = [wx, wy, wz];
                    }
                    plddts[idx] = normalizePlddt(atom.b);
                    position_chains[idx] = ch;
                    position_types[idx] = 'L';
                    position_elements[idx] = elementOfAtom(atom);
                    residues[idx] = atom.res_name || atom.resName || res.resName;
                    residue_numbers[idx] = atom.res_seq !== undefined ? atom.res_seq : (atom.resSeq !== undefined ? atom.resSeq : res.resSeq);
                    if (wantAuthorIds) {
                        const baseAch = atom.authChain !== undefined ? atom.authChain : (res.authChain !== undefined ? res.authChain : run.chain);
                        auth_chains[idx] = copySfx ? (String(baseAch || '') + copySfx) : baseAch;
                        auth_residue_numbers[idx] = atom.authSeq !== undefined ? atom.authSeq : (res.authSeq !== undefined ? res.authSeq : rseq);
                    }
                    if (heavyOut) _appendSingleHeavyAtom(atom, idx, ch, heavyOut, it.ligAlt, opR, opT, true);
                    _recordAtomSerial(atomSerialToIndex, atomSerialByCopy, copySfx, atom.serial, idx);
                    atomIdToIndex.set(`${ch}:${rseq}:${atom.atomName}`, idx);
                }
                if (it.shortPeptide && (spIdxN >= 0 || spIdxC >= 0)) {
                    shortPeptideResidues.push({ chain: ch, seg: res.seg || 0, idxN: spIdxN, idxC: spIdxC });
                }
            }
        }
    }

    const stExp = {
        allResidues,
        wantPolymerIds,
        wantAuthorIds,
        packed,
        posCount: totalPos,
        coordsCap: totalPos,
        coordsFlat,
        coords,
        plddts,
        position_chains,
        position_types,
        residues,
        residue_numbers,
        auth_chains,
        auth_residue_numbers,
        position_elements,
        atomSerialToIndex,
        atomSerialByCopy,
        atomIdToIndex,
        multiAtomResidues,
        shortPeptideResidues,
        sidechainEntries,
        heavyOut,
        bonds: null,
        disulfideResidues: null,
        disulfUnresolved: 0,
        covalentLinks: null,
        result: null,
    };
    _cvStep4ResolveBonds(stExp, conectMap, structConn, chemCompBondMap);
    return _cvStep5AttachSidechains(stExp, expOps.length > 1);
}

return {
    WATER_RESNAMES,
    isWaterResName,
    STANDARD_AMINO_ACIDS,
    STANDARD_NUCLEIC_ACIDS,
    _dedupeAltResidues,
    inFileChainOrder,
    residuesByChainSeq,
    isResidueConnected,
    isRealAminoAcid,
    RIBOSE_2OH_ATOMS,
    DEOXY_2H_ATOMS,
    nucleicSugarVote,
    standardNucleicType,
    resolveChainNucleicTypes,
    isRealNucleicAcid,
    _MODIFIED_RESIDUE_MAP,
    getModifiedResidueType,
    normalizePlddt,
    elementOfAtom,
    _residueHasBackbone,
    _cvStep1Group,
    _cvStep2Init,
    _cvStep3EmitRange,
    _cvStep4ResolveBonds,
    _cvStep5AttachSidechains,
    convertModelResiduesToFrame,
};
}

// Drained a slice at a time, reporting how far through it is.
async function convertParsedToFrameDataAsync(...args) {
    const it = convertParsedToFrameDataSteps(...args);
    for (;;) {
        const r = it.next();
        if (r.done) return r.value;
        await yieldIfBusy();
    }
}

function trimSidechainTable(sc) {
    if (!sc || !sc.pos || !sc.pos.length) return null;
    const coef = new Array(sc.coef.length);
    for (let i = 0; i < sc.coef.length; i++) {
        coef[i] = Math.round(sc.coef[i] * 100) / 100;
    }
    return {
        pos: Array.from(sc.pos),
        frameOf: Array.from(sc.frameOf),
        coef,
        bonds: Array.from(sc.bonds),
        toBackbone: Array.from(sc.toBackbone || []),
        elements: Array.from(sc.elements || []).join(','),
        onBackbone: Array.from(sc.onBackbone || []),
    };
}

function reviveSidechainTable(raw) {
    if (!raw || !raw.pos || !raw.pos.length) return null;
    return {
        pos: new Int32Array(raw.pos),
        frameOf: new Int32Array(raw.frameOf),
        coef: new Float32Array(raw.coef),
        bonds: new Int32Array(raw.bonds || []),
        toBackbone: new Int32Array(raw.toBackbone || []),
        names: raw.names || [],
        elements: typeof raw.elements === 'string'
            ? (raw.elements.length ? raw.elements.split(',') : [])
            : (raw.elements || []),
        onBackbone: new Uint8Array(raw.onBackbone || []),
    };
}

function createLigandGroupKey(chain, resSeq, resName, atomIndex) {
    if (resName) {
        return `${chain}:${resSeq}:${resName}`;
    } else if (resSeq !== undefined && resSeq !== null) {
        return `${chain}:${resSeq}`;
    } else {
        return `${chain}:${atomIndex}`;
    }
}

function groupLigandAtoms(chains, positionTypes, residueNumbers, positionNames) {
    const ligandGroups = new Map();
    if (!chains || !positionTypes || chains.length !== positionTypes.length) {
        return ligandGroups;
    }
    const hasResidueNumbers = residueNumbers && residueNumbers.length === chains.length;
    const hasPositionNames = positionNames && positionNames.length === chains.length;
    let isDefaultSequential = false;
    if (hasResidueNumbers) {
        isDefaultSequential = residueNumbers.every((val, idx) => val === idx + 1);
    }
    const useFallbackGrouping = !hasResidueNumbers ||
        (isDefaultSequential && (!hasPositionNames || positionNames.every(r => !r || r === 'UNK')));
    if (useFallbackGrouping) {
        const chainLigandGroups = new Map();
        for (let i = 0; i < positionTypes.length; i++) {
            if (positionTypes[i] === 'L') {
                const chain = chains[i];
                if (!chainLigandGroups.has(chain)) {
                    chainLigandGroups.set(chain, []);
                }
                chainLigandGroups.get(chain).push(i);
            }
        }
        for (const [chain, positionIndices] of chainLigandGroups) {
            if (positionIndices.length > 0) {
                const groupKey = createLigandGroupKey(chain, null, null, positionIndices[0]);
                ligandGroups.set(groupKey, positionIndices);
            }
        }
    } else {
        for (let i = 0; i < positionTypes.length; i++) {
            if (positionTypes[i] === 'L') {
                const chain = chains[i];
                const residueNum = hasResidueNumbers ? residueNumbers[i] : null;
                const positionName = hasPositionNames ? positionNames[i] : null;
                let groupKey;
                if (positionName && positionName !== 'UNK') {
                    groupKey = createLigandGroupKey(chain, residueNum, positionName, i);
                } else if (residueNum !== undefined && residueNum !== null) {
                    groupKey = createLigandGroupKey(chain, residueNum, null, i);
                } else {
                    groupKey = createLigandGroupKey(chain, null, null, i);
                }
                if (!ligandGroups.has(groupKey)) {
                    ligandGroups.set(groupKey, []);
                }
                ligandGroups.get(groupKey).push(i);
            }
        }
    }
    return ligandGroups;
}

function expandLigandSelection(positionIndices, ligandGroups) {
    const expandedPositions = new Set(positionIndices);
    if (!ligandGroups || ligandGroups.size === 0) {
        return expandedPositions;
    }
    const positionToGroup = new Map();
    for (const [groupKey, positionIndicesInGroup] of ligandGroups) {
        for (const positionIdx of positionIndicesInGroup) {
            positionToGroup.set(positionIdx, groupKey);
        }
    }
    const selectedGroups = new Set();
    for (const positionIdx of positionIndices) {
        if (positionToGroup.has(positionIdx)) {
            selectedGroups.add(positionToGroup.get(positionIdx));
        }
    }
    for (const groupKey of selectedGroups) {
        const positionsInGroup = ligandGroups.get(groupKey);
        if (positionsInGroup) {
            for (const positionIdx of positionsInGroup) {
                expandedPositions.add(positionIdx);
            }
        }
    }
    return expandedPositions;
}

/**
 * Filter PAE matrix to remove ligand positions
 * @param {Array<Array<number>>} paeData - Original PAE matrix
 * @param {Array<boolean>} isLigandPosition - Boolean array indicating ligand positions
 * @returns {Array<Array<number>>} - Filtered PAE matrix
 */
function filterPAEForLigands(paeData, isLigandPosition) {
    if (!paeData || !isLigandPosition || isLigandPosition.length === 0) {
        // If TypedArray, return copy
        if (paeData && paeData.slice) return paeData.slice();
        return paeData ? paeData.map(row => [...row]) : null;
    }

    // Handle TypedArray (flat)
    if (paeData.buffer) {
        const n = Math.sqrt(paeData.length);
        // Calculate new size
        let newN = 0;
        for (let i = 0; i < isLigandPosition.length; i++) {
            if (!isLigandPosition[i]) newN++;
        }

        // If no ligands to filter, return copy
        if (newN === n) return paeData.slice();

        const filtered = new paeData.constructor(newN * newN);
        let r = 0;
        for (let i = 0; i < n; i++) {
            if (!isLigandPosition[i]) {
                let c = 0;
                for (let j = 0; j < n; j++) {
                    if (!isLigandPosition[j]) {
                        filtered[r * newN + c] = paeData[i * n + j];
                        c++;
                    }
                }
                r++;
            }
        }
        return filtered;
    }

    // Handle Array of Arrays (legacy)
    const filteredPae = [];
    for (let rowIdx = 0; rowIdx < paeData.length; rowIdx++) {
        if (!isLigandPosition[rowIdx]) {
            const filteredRow = [];
            for (let colIdx = 0; colIdx < paeData[rowIdx].length; colIdx++) {
                if (!isLigandPosition[colIdx]) {
                    filteredRow.push(paeData[rowIdx][colIdx]);
                }
            }
            filteredPae.push(filteredRow);
        }
    }
    return filteredPae;
}

/**
 * Fast extraction of PAE data from JSON text without full parsing.
 * Looks for "predicted_aligned_error": [[...]] pattern.
 * @param {string} text - JSON text
 * @returns {Uint8Array|null} - Flattened PAE matrix as Uint8Array or null
 */
function fastExtractPaeFromText(text) {
    if (!text) return null;

    // Find start of predicted_aligned_error
    // We look for "predicted_aligned_error" followed by optional whitespace and colon and [[
    const match = /"predicted_aligned_error"\s*:\s*\[\s*\[/.exec(text);
    if (!match) return null;

    const startIdx = match.index + match[0].length - 1; // Point to the first [ of [[

    // We need to parse the array of arrays.
    // Since we want to avoid full JSON parse, we can try to extract just this section.
    // However, counting brackets is safer.

    let bracketCount = 0;
    let endIdx = -1;
    let inString = false;
    let escape = false;

    for (let i = startIdx; i < text.length; i++) {
        const char = text[i];

        if (escape) {
            escape = false;
            continue;
        }

        if (char === '\\') {
            escape = true;
            continue;
        }

        if (char === '"') {
            inString = !inString;
            continue;
        }

        if (!inString) {
            if (char === '[') {
                bracketCount++;
            } else if (char === ']') {
                bracketCount--;
                if (bracketCount === 0) {
                    endIdx = i + 1;
                    break;
                }
            }
        }
    }

    if (endIdx === -1) return null;

    const paeJson = text.substring(startIdx, endIdx);

    try {
        // Parse just the matrix part
        const paeMatrix = JSON.parse(paeJson);
        return flattenPaeToArray(paeMatrix);
    } catch (e) {
        console.warn("Fast PAE parse failed, falling back", e);
        return null;
    }
}

/**
 * Helper to flatten and scale PAE matrix to Uint8Array
 */
function flattenPaeToArray(paeMatrix) {
    if (!Array.isArray(paeMatrix) || paeMatrix.length === 0) return null;

    const n = paeMatrix.length;
    const totalSize = n * n;
    const flattened = new Uint8Array(totalSize);

    for (let i = 0; i < n; i++) {
        const row = paeMatrix[i];
        if (!Array.isArray(row)) return null; // Should be square matrix

        const rowLen = row.length;
        const len = Math.min(n, rowLen);

        for (let j = 0; j < len; j++) {
            // Scale: val * 8 (max 31.75 * 8 = 254)
            // Clamp to 0-255
            let val = Math.round(row[j] * 8);
            if (val > 255) val = 255;
            if (val < 0) val = 0;
            flattened[i * n + j] = val;
        }
    }
    return flattened;
}

/**
 * Extract PAE matrix from JSON object and flatten it to Uint8Array
 * @param {object} json - PAE JSON data
 * @returns {Uint8Array|null} - Flattened PAE matrix or null
 */
function extractPaeFromJSON(json) {
    try {
        // 1. Check for pre-extracted format (our optimization)
        if (json.is_pae_extracted && json.data) {
            if (json.data instanceof Uint8Array) {
                return json.data;
            }
            return new Uint8Array(json.data);
        }

        let paeMatrix = null;

        // 2. Standard AlphaFold format: [{ "predicted_aligned_error": [[...]] }]
        if (Array.isArray(json) && json.length > 0 && json[0].predicted_aligned_error) {
            paeMatrix = json[0].predicted_aligned_error;
        }
        // 3. Object format: { "predicted_aligned_error": [[...]] }
        else if (json.predicted_aligned_error) {
            paeMatrix = json.predicted_aligned_error;
        }
        // 4. "pae" key format (some variations)
        else if (json.pae) {
            paeMatrix = json.pae;
        }

        if (!paeMatrix) {
            // It might be that 'json' IS the matrix (array of arrays)
            if (Array.isArray(json) && json.length > 0 && Array.isArray(json[0])) {
                // Heuristic: check if it looks like a square matrix of numbers
                if (json.length === json[0].length && typeof json[0][0] === 'number') {
                    paeMatrix = json;
                }
            }
        }

        if (!paeMatrix) {
            // console.warn("Could not find PAE matrix in JSON.");
            return null;
        }

        return flattenPaeToArray(paeMatrix);

    } catch (e) {
        console.error("Error extracting PAE matrix:", e);
        return null;
    }
}
/**
 * Clean object name by removing file extensions
 * @param {string} name - Original name
 * @returns {string} - Cleaned name
 */
function cleanObjectName(name) {
    return name.replace(/\.(cif|pdb|ent|zip)$/i, '');
}

/**
 * Extract ligand bonds using distance-based method
 * Uses atomic coordinates to determine which atoms are bonded
 * @param {Array<object>} atoms - Parsed atoms (filtered, matching frameData)
 * @param {object} frameData - Frame data with position_types, coords
 * @returns {Array<Array>} - Array of bonds [[idx1, idx2], ...]
 */
function extractLigandBondsFromAtoms(atoms, frameData) {
    const bonds = [];

    if (!frameData || !frameData.position_types || !frameData.coords || atoms.length === 0) {
        return bonds;
    }

    const { position_types, coords, atomIdToIndex } = frameData;

    // Build a map: residue -> list of (atom, posIndex) for atoms in that residue
    const residueMap = new Map();

    // If we don't have atomIdToIndex, we can't reliably map atoms to frame data
    if (!atomIdToIndex) {
        return bonds;
    }


    for (const atom of atoms) {
        if (isWaterResName(atom.resName)) continue;

        // Find the index of this atom in the frame data
        const idKey = `${atom.chain}:${atom.resSeq}:${atom.atomName}`;
        const posIndex = atomIdToIndex.get(idKey);

        if (posIndex === undefined) {
            // Atom was filtered out (e.g. protein sidechain atom not in CA-only model)
            continue;
        }


        const resKey = atom.chain + ':' + atom.resSeq + ':' + atom.resName;
        if (!residueMap.has(resKey)) {
            residueMap.set(resKey, []);
        }
        residueMap.get(resKey).push({ atom, posIndex: posIndex });
    }


    // Extract bonds for each residue using distance-based method
    const processedBonds = new Set(); // Prevent duplicates


    // ...AGAINST src/io/bonds.js, WHICH THE RENDERER READS TOO. This table
    // used to live here, which meant the notebook - where core/mol.js derives
    // the bonds instead, from one flat 2.0 A - answered the same question a
    // different way. See the banner in that file.
    const getBondDistanceThreshold = (elem1, elem2) =>
        bondMaxFor(elem1, elem2, 2.0);

    for (const [resKey, atomsInResidue] of residueMap) {
        // Only process ligand atoms
        const ligandAtoms = atomsInResidue.filter(a =>
            position_types[a.posIndex] === 'L' &&
            a.atom.element !== 'H' && a.atom.element !== 'D'
        );

        if (ligandAtoms.length > 1) {
            for (let i = 0; i < ligandAtoms.length; i++) {
                for (let j = i + 1; j < ligandAtoms.length; j++) {
                    const atom1 = ligandAtoms[i].atom;
                    const atom2 = ligandAtoms[j].atom;
                    const idx1 = ligandAtoms[i].posIndex;
                    const idx2 = ligandAtoms[j].posIndex;

                    // Calculate distance between atoms
                    const dx = atom1.x - atom2.x;
                    const dy = atom1.y - atom2.y;
                    const dz = atom1.z - atom2.z;
                    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

                    // Get element-specific bond distance threshold
                    const threshold = getBondDistanceThreshold(atom1.element, atom2.element);

                    // Check if distance is within bonding range (min 0.9 Å to avoid overlapping atoms)
                    if (0.9 < dist && dist < threshold) {
                        const minIdx = Math.min(idx1, idx2);
                        const maxIdx = Math.max(idx1, idx2);
                        const bondKey = minIdx + ',' + maxIdx;

                        if (!processedBonds.has(bondKey)) {
                            bonds.push([minIdx, maxIdx]);
                            processedBonds.add(bondKey);
                        }
                    }
                }
            }
        }
    }
    return bonds;
}

// ============================================================================
// BIOLOGICAL ASSEMBLY PARSING
// ============================================================================

// Lightweight CIF range tokenizer (zero intermediate line slice, native s.slice)
function _tokenizeCIFRange(s, from, n) {
    const out = [];
    let i = from;
    while (i < n) {
        let c = s.charCodeAt(i);
        while (i < n && (c === 32 || c === 9 || c === 13 || c === 10)) c = s.charCodeAt(++i);
        if (i >= n) break;
        if (c === 39 || c === 34) {
            let j = ++i;
            while (j < n && s.charCodeAt(j) !== c) j++;
            out.push(s.slice(i, j));
            i = j < n ? j + 1 : n;
        } else {
            let j = i;
            for (;;) {
                if (j >= n) break;
                const d = s.charCodeAt(j);
                if (d === 32 || d === 9 || d === 13 || d === 10) break;
                j++;
            }
            if (j - i === 1 && (s.charCodeAt(i) === 46 || s.charCodeAt(i) === 63)) {
                out.push('');
            } else {
                out.push(s.slice(i, j));
            }
            i = j;
        }
    }
    return out;
}

function tokenizeCIFLine_light(s) {
    return _tokenizeCIFRange(s, 0, s.length);
}

/* Every loop_ in the file, as [columns, rows].
 *
 * `keepPrefixes`, when given, names the only loops whose ROWS the caller will
 * read. Every other loop is still found, and still delimits correctly - only
 * its contents are not tokenised or kept.
 *
 * A PDB-issued mmCIF has around 40 loops and parseCIF reads five of them. The
 * rest are metadata nobody here asks for - and one of them, _atom_site, IS the
 * structure: on 4UG0 that is 218,776 rows of 21 columns, 4.6 million
 * substrings, each row copied again with slice(), all retained, and then
 * dropped, because parseCIF has its own atom reader a few lines later.
 *
 * Measured cold on 4UG0: walking every loop was 2,698 ms of a 5,342 ms parse.
 * Naming only the loops that are read takes it to a fraction of that.
 *
 * parseCIF is now the only caller, and it always names its loops. Omitting the
 * list still means "every loop", which is what the biounit reader that used to
 * call it that way needed.
 */
/* tokenizeCIFLine_light, but it only KEEPS the columns asked for.
 *
 * Same rules - single and double quotes (nucleic atom names arrive as "O5'"),
 * and an unquoted . or ? means absent. The difference is that an unwanted
 * column is walked past rather than sliced out, which is the whole point: the
 * atom table is the one loop where the unwanted columns outnumber the wanted
 * ones and there are hundreds of thousands of rows.
 *
 * Writes into `out` and returns HOW MANY columns the row had - the caller needs
 * that, not out.length, because ragged rows are legal and are relied on (see
 * minReqLen).
 */

function readCIFCols(s, from, n, wantMask, out, dropAfter, dropTest) {
    const maxCol = wantMask.length;
    let i = from;
    let col = 0;
    while (i < n) {
        // ABORT AS SOON AS THE ROW IS KNOWN TO BE UNWANTED.
        //
        // The atom loop drops a standard residue's N, C and O, and decides that
        // from two columns - the atom name and the residue name - that sit near
        // the front of the row. Deciding it after the scan means reading all 21
        // columns of _atom_site to throw the row away; deciding it here means
        // reading six. That is 38.6% of the rows in a capsid.
        //
        // -1 says "dropped", which no honest column count can be.
        if (col === dropAfter && dropTest(out)) return -1;
        // Char codes rather than s[i]. NOT because single-character strings
        // are expensive - V8 caches them, and measured on sliced line strings
        // the two were within 2% of each other. It is because this now scans a
        // RANGE of the parent text, where charCodeAt is the natural read and
        // s[i] would be comparing against a one-character string for every
        // character of a 24 MB file.
        let c = s.charCodeAt(i);
        while (i < n && (c === CC_SPACE || c === CC_TAB || c === CC_CR || c === CC_LF)) {
            c = s.charCodeAt(++i);
        }
        if (i >= n) break;
        const want = col < maxCol && wantMask[col] === 1;
        if (c === CC_QUOTE || c === CC_DQUOTE) {
            let j = ++i;
            while (j < n && s.charCodeAt(j) !== c) j++;
            if (want) out[col] = s.slice(i, j);
            i = j < n ? j + 1 : n;
        } else {
            let j = i;
            for (;;) {
                if (j >= n) break;
                const d = s.charCodeAt(j);
                if (d === CC_SPACE || d === CC_TAB || d === CC_CR || d === CC_LF) break;
                j++;
            }
            if (want) {
                // an unquoted single . or ? is CIF for "no value"
                out[col] = (j - i === 1 && (s.charCodeAt(i) === CC_DOT || s.charCodeAt(i) === CC_QMARK))
                    ? '' : s.slice(i, j);
            }
            i = j;
        }
        col++;
    }
    return col;
}


function parseMinimalCIF_light(text, keepPrefixes, maxScanPos = text.length) {
    // SOUGHT, NOT WALKED.
    //
    // This is the pre-scan that finds the small metadata loops - struct_conn,
    // chem_comp, chem_comp_bond, the assembly operators. It used to read the
    // file from front to back, and on a capsid essentially all of that was
    // spent on the one loop it does not want: 2.4 million _atom_site rows,
    // each one tokenised just to learn how many tokens it had, so the walk
    // would still be in step when the loop ended.
    //
    // It does not need to be in step with a loop it is not reading. The tags
    // it wants can be found directly, and String.indexOf over the flat text is
    // a different order of thing from a per-line walk: 242 MB in 30-70 ms per
    // tag. So each wanted category is sought, the header block around the hit
    // is recovered by walking BACKWARDS over the tag lines above it, and only
    // the rows of loops actually being read are ever tokenised. The 2.4 M rows
    // are not visited at all.
    //
    // Consequence worth stating: the returned list now holds ONLY the loops
    // asked for. It used to carry a header-only entry for every other loop in
    // the file too, and nothing ever read them - `skipped` marked those and
    // had no consumer either.
    const n = text.length;
    const loops = [];
    if (!keepPrefixes || !keepPrefixes.length) return loops;
    const unread = (col) => !keepPrefixes.some((p) => col && col.startsWith(p));

    let i = 0;                       // cursor, always at the start of a line
    // A line's extent, and where the next one starts. The \r of a CRLF pair is
    // excluded so a range behaves exactly as split(/\r?\n/) did.
    let ls = 0, le = 0, next = 0;
    const takeLine = () => {
        ls = i;
        let e = text.indexOf('\n', i);
        if (e < 0) e = n;
        next = e + 1;
        if (e > ls && text.charCodeAt(e - 1) === CC_CR) e--;
        le = e;
    };
    // the first non-blank character of the current line, or -1
    const firstCh = () => {
        let p = ls;
        while (p < le) {
            const c = text.charCodeAt(p);
            if (c !== CC_SPACE && c !== CC_TAB) return p;
            p++;
        }
        return -1;
    };
    const startsWordAt = (p, word) => {
        if (p < 0 || p + word.length > le) return false;
        for (let k = 0; k < word.length; k++) {
            // BOTH SIDES FOLDED. Folding only the text breaks on '_': 95 | 32
            // is 127, so "loop_" never matched and every loop in the file was
            // missed. Folding both leaves non-letters equal to each other,
            // which is all this needs.
            if ((text.charCodeAt(p + k) | 32) !== (word.charCodeAt(k) | 32)) return false;
        }
        return true;
    };
    // start of the line above the one beginning at `p`, or -1 if there is none
    const lineAbove = (p) => {
        if (p <= 0) return -1;
        const nl = text.lastIndexOf('\n', p - 2);
        return nl < 0 ? 0 : nl + 1;
    };

    // Every line that opens a wanted category, in file order. A category is
    // written once, but seeking each prefix separately and merging keeps this
    // independent of how many times it appears.
    // The old walk asked whether a line's first NON-BLANK character began the
    // tag, so seeking "\n_struct_conn." instead would quietly stop matching an
    // indented header. Seeking the bare tag and then checking backwards that
    // only spaces and tabs separate it from the line start is the same
    // predicate, and it also throws out the tag appearing mid-line inside a
    // value.
    const hits = [];
    const atLineStart = (p) => {
        let k = p - 1;
        while (k >= 0) {
            const c = text.charCodeAt(k);
            if (c === CC_LF) return k + 1;
            if (c !== CC_SPACE && c !== CC_TAB) return -1;
            k--;
        }
        return 0;
    };
    const scanLimit = maxScanPos < n ? maxScanPos : n;
    const searchText = scanLimit < n ? text.slice(0, scanLimit) : text;
    for (const pfx of keepPrefixes) {
        let q = searchText.indexOf(pfx);
        while (q >= 0) {
            const s = atLineStart(q);
            if (s >= 0) hits.push(s);
            q = searchText.indexOf(pfx, q + 1);
        }
    }
    hits.sort((a, b) => a - b);

    const done = new Set();
    for (const hit of hits) {
        if (done.has(hit)) continue;
        // Back up over the tag lines above the hit to the head of the block -
        // the wanted tag is rarely the first column of its own loop.
        let bs = hit;
        for (;;) {
            const above = lineAbove(bs);
            if (above < 0) break;
            i = above; takeLine();
            const f = firstCh();
            if (f < 0 || text.charCodeAt(f) !== CC_UNDERSCORE) break;
            bs = above;
        }
        if (done.has(bs)) continue;

        let isLoop = false;
        const lp = lineAbove(bs);
        if (lp >= 0) {
            i = lp; takeLine();
            const lf = firstCh();
            if (lf >= 0 && startsWordAt(lf, 'loop_')) isLoop = true;
        }
        if (!isLoop) {
            const itemBlk = _readCifItemBlock(text, hit, 0, done);
            if (itemBlk && !unread(itemBlk[0][0])) loops.push(itemBlk);
            continue;
        }
        done.add(bs);

        i = bs;
        const cols = [];
        while (i < n) {
            takeLine();
            const h = firstCh();
            if (h < 0 || text.charCodeAt(h) !== CC_UNDERSCORE) break;
            cols.push(text.slice(h, le).trim());
            i = next;
        }
        // the old rule, kept: a loop is read on the strength of its FIRST column
        if (unread(cols[0])) continue;

        // 🔴 A LINE STARTING WITH `;` IN COLUMN ZERO OPENS A TEXT FIELD, and
        // the field is ONE value running to the next line that starts with
        // `;`. Tokenised as words instead, the opening `;` stuck to the first
        // word and the closing `;` became a value of the next row. A long
        // _pdbx_struct_assembly_gen.asym_id_list is written exactly this way,
        // so the assembly's first chain came out as ";A" and matched nothing:
        // 4YBB's biological assembly lost chain A, the 16S rRNA - reported as
        // some of the ribosome's RNA missing.
        // Reads the current line (ls/le), leaves `i` at the line after it.
        const lineVals = () => {
            if (le > ls && text.charCodeAt(ls) === CC_SEMI) {
                const parts = [text.slice(ls + 1, le)];
                i = next;
                while (i < n) {
                    takeLine();
                    i = next;
                    if (le > ls && text.charCodeAt(ls) === CC_SEMI) break;
                    parts.push(text.slice(ls, le));
                }
                return [parts.join('\n').trim()];
            }
            i = next;
            return _tokenizeCIFRange(text, ls, le);
        };
        const rows = [];
        // i is already at the first row: takeLine above left ls/le on it
        for (;;) {
            if (i >= n) break;
            takeLine();
            const r = firstCh();
            if (r < 0) break;
            const c0 = text.charCodeAt(r);
            const lc0 = c0 | 32;
            if (c0 === CC_HASH || c0 === CC_UNDERSCORE
                    || (lc0 === 108 && startsWordAt(r, 'loop_'))
                    || (lc0 === 100 && startsWordAt(r, 'data_'))) break;

            let vals = lineVals();
            // a row shorter than its header continues onto the next line
            while (vals.length < cols.length && i < n) {
                takeLine();
                vals = vals.concat(lineVals());
            }

            if (vals.length === cols.length) {
                rows.push(vals);
            } else if (vals.length > cols.length) {
                rows.push(vals.slice(0, cols.length));
            }
        }
        loops.push([cols, rows]);
    }
    return loops;
}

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

const _py2dmolBiounitApi = _py2dmolInitBiounitOps(
    typeof parseMinimalCIF_light === 'function' ? parseMinimalCIF_light : null
);
const _py2dmolStructureStagesApi = _py2dmolInitStructureStages(
    typeof _py2dmolSidechainsApi !== 'undefined'
        ? _py2dmolSidechainsApi
        : {
            buildSidechainTable: typeof buildSidechainTable === 'function' ? buildSidechainTable : null,
            primed: typeof primed === 'function' ? primed : ((nm) => nm),
        },
    _py2dmolBiounitApi
);

const {
    WATER_RESNAMES,
    STANDARD_AMINO_ACIDS,
    STANDARD_NUCLEIC_ACIDS,
    RIBOSE_2OH_ATOMS,
    DEOXY_2H_ATOMS,
    _MODIFIED_RESIDUE_MAP,
} = _py2dmolStructureStagesApi;

function isWaterResName(rn) { return _py2dmolStructureStagesApi.isWaterResName(rn); }
function inFileChainOrder(residues) { return _py2dmolStructureStagesApi.inFileChainOrder(residues); }
function residuesByChainSeq(allResidues) { return _py2dmolStructureStagesApi.residuesByChainSeq(allResidues); }
function isResidueConnected(residue, allResidues, type) { return _py2dmolStructureStagesApi.isResidueConnected(residue, allResidues, type); }
function isRealAminoAcid(...args) { return _py2dmolStructureStagesApi.isRealAminoAcid(...args); }
function nucleicSugarVote(resName, residue) { return _py2dmolStructureStagesApi.nucleicSugarVote(resName, residue); }
function standardNucleicType(resName, residue) { return _py2dmolStructureStagesApi.standardNucleicType(resName, residue); }
function resolveChainNucleicTypes(allResidues) { return _py2dmolStructureStagesApi.resolveChainNucleicTypes(allResidues); }
function isRealNucleicAcid(...args) { return _py2dmolStructureStagesApi.isRealNucleicAcid(...args); }
function getModifiedResidueType(resName) { return _py2dmolStructureStagesApi.getModifiedResidueType(resName); }
function normalizePlddt(value) { return _py2dmolStructureStagesApi.normalizePlddt(value); }
function elementOfAtom(atom) { return _py2dmolStructureStagesApi.elementOfAtom(atom); }
function _residueHasBackbone(residue) { return _py2dmolStructureStagesApi._residueHasBackbone(residue); }
function _cvStep1Group(atoms) { return _py2dmolStructureStagesApi._cvStep1Group(atoms); }
function _cvStep2Init(...args) { return _py2dmolStructureStagesApi._cvStep2Init(...args); }
function _cvStep3EmitRange(...args) { return _py2dmolStructureStagesApi._cvStep3EmitRange(...args); }
function _cvStep4ResolveBonds(...args) { return _py2dmolStructureStagesApi._cvStep4ResolveBonds(...args); }
function _cvStep5AttachSidechains(...args) { return _py2dmolStructureStagesApi._cvStep5AttachSidechains(...args); }
function convertModelResiduesToFrame(allResidues, cfg) { return _py2dmolStructureStagesApi.convertModelResiduesToFrame(allResidues, cfg); }

function getStandardResidueName(resName) {
    if (!resName) return resName;
    if (STANDARD_AMINO_ACIDS.has(resName) || STANDARD_NUCLEIC_ACIDS.has(resName)) return resName;
    const modifiedType = getModifiedResidueType(resName);
    if (modifiedType && modifiedType.parent) return modifiedType.parent;
    if (typeof window !== 'undefined' && window._lastModresMap) {
        const modresMap = window._lastModresMap;
        if (modresMap.has(resName)) {
            const stdResName = modresMap.get(resName);
            if (STANDARD_AMINO_ACIDS.has(stdResName) || STANDARD_NUCLEIC_ACIDS.has(stdResName)) return stdResName;
        }
    }
    if (typeof window !== 'undefined' && window._lastChemCompMap) {
        const chemCompMap = window._lastChemCompMap;
        if (chemCompMap.has(resName)) {
            const compInfo = chemCompMap.get(resName);
            const stdResName = compInfo.stdResName || compInfo.parent;
            if (stdResName && (STANDARD_AMINO_ACIDS.has(stdResName) || STANDARD_NUCLEIC_ACIDS.has(stdResName))) return stdResName;
        }
    }
    return resName;
}

function convertParsedToFrameData(atoms, modresMap = null, chemCompMap = null, includeAllResidues = false, conectMap = null, structConn = null, chemCompBondMap = null, opts = null) {
    const allResidues = _cvStep1Group(atoms);
    return convertModelResiduesToFrame(allResidues, {
        modresMap,
        chemCompMap,
        includeAllResidues,
        conectMap,
        structConn,
        chemCompBondMap,
        opts,
    });
}

function* convertParsedToFrameDataSteps(atoms, modresMap = null, chemCompMap = null, includeAllResidues = false, conectMap = null, structConn = null, chemCompBondMap = null, opts = null) {
    let allResidues = _py2dmolStructureStagesApi._dedupeAltResidues(_cvStep1Group(atoms));
    yield 0.25;
    inFileChainOrder(allResidues);
    yield 0.4;
    const st = _cvStep2Init(allResidues, modresMap, chemCompMap, includeAllResidues, structConn, opts);
    yield 0.45;
    const CONVERT_SLICE_RESIDUES = 60000;
    for (let start = 0; start < allResidues.length; start += CONVERT_SLICE_RESIDUES) {
        if (start > 0) {
            yield 0.45 + 0.30 * (start / allResidues.length);
        }
        const end = start + CONVERT_SLICE_RESIDUES;
        _cvStep3EmitRange(st, start, end < allResidues.length ? end : allResidues.length, modresMap, chemCompMap, includeAllResidues);
    }
    _cvStep4ResolveBonds(st, conectMap, structConn, chemCompBondMap);
    yield 0.75;
    return _cvStep5AttachSidechains(st);
}

function expandOperExpr_light(expr) { return _py2dmolBiounitApi.expandOperExpr_light(expr); }
function multiplyRotationMatrices(Rb, Ra) { return _py2dmolBiounitApi.multiplyRotationMatrices(Rb, Ra); }
function multiplyRotationByTranslation(R, t) { return _py2dmolBiounitApi.multiplyRotationByTranslation(R, t); }
function composeBiounitOperations(seq, opMap) { return _py2dmolBiounitApi.composeBiounitOperations(seq, opMap); }
function extractCIFBiounitOperations(text, cachedLoops, assemblyId = null) { return _py2dmolBiounitApi.extractCIFBiounitOperations(text, cachedLoops, assemblyId); }
function assemblyCopySuffixes(chains) { return _py2dmolBiounitApi.assemblyCopySuffixes(chains); }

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

function extractBiounitOperations(text, isCIF, cachedLoops = null, assemblyId = null) {
    if (isCIF) {
        return extractCIFBiounitOperations(text, cachedLoops, assemblyId);
    }
    return extractPDBBiounitOperations(text, assemblyId);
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
// ============================================================================
// RESIDUE MAPPING UTILITIES
// ============================================================================

/**
 * Residue name to single-letter amino acid code mapping
 */
const RESIDUE_TO_AA = {
    ALA: 'A', ARG: 'R', ASN: 'N', ASP: 'D', CYS: 'C', GLU: 'E', GLN: 'Q', GLY: 'G',
    HIS: 'H', ILE: 'I', LEU: 'L', LYS: 'K', MET: 'M', PHE: 'F', PRO: 'P', SER: 'S',
    THR: 'T', TRP: 'W', TYR: 'Y', VAL: 'V', SEC: 'U', PYL: 'O',
    // common modified residues → canonical letters
    MSE: 'M', HSD: 'H', HSE: 'H', HID: 'H', HIE: 'H', HIP: 'H',
    // D-amino acids → the letter of their L counterpart, as PyMOL and gemmi do
    DAL: 'A', DAR: 'R', DSG: 'N', DAS: 'D', DCY: 'C', DGN: 'Q', DGL: 'E',
    DHI: 'H', DIL: 'I', DLE: 'L', DLY: 'K', MED: 'M', DPN: 'F', DPR: 'P',
    DSN: 'S', DTH: 'T', DTR: 'W', DTY: 'Y', DVA: 'V'
};

// CRYSTALLISATION ADDITIVES: what a structure carries because of how it was
// GROWN rather than because of what it does.
//
// Buffers, cryoprotectants, precipitants and the salts that come with them.
// They are real atoms in the file and they are not what anyone opened the
// structure to look at: a hen lysozyme comes with a dozen sulfates, and drawn
// beside the one inhibitor that matters they are noise with the same weight.
//
// A LIST OF CODES, WHICH IS A JUDGEMENT AND NOT A FACT. Everything here is
// something these files are grown in, but a few of them are occasionally the
// point - a sulfate IS the ligand in a sulfate transporter. So this is a
// default and not a rule: the Filter Additives switch turns it off and every
// atom comes back. What is DELIBERATELY ABSENT matters as much as what is
// here, and the borderline cases are left visible on purpose:
//
//   PO4  phosphate is a buffer AND half of biochemistry (4HHB carries one)
//   BCT  bicarbonate is a standard additive AND a photosystem II cofactor
//   SPM  spermine is a DNA crystallisation additive AND biologically real
//   C8E  a detergent, which in a porin sits where the membrane lipid would
//   metals - a zinc or a magnesium is structural far more often than not,
//         and they are drawn at their own size and colour precisely so they
//         can be read. Only the alkali/halide counter-ions below go.
//
// Hiding a real cofactor is a worse failure than showing a sulfate, so where
// it is a toss-up the atom stays.
const CRYSTAL_ADDITIVES = new Set([
    // precipitants and cryoprotectants
    'SO4', 'GOL', 'EDO', 'PEG', 'PG4', 'PGE', 'P6G', '1PE', '2PE', 'PE4',
    'MPD', 'MRD', 'BU3', 'IPA', 'DIO', 'DOD', 'TRT', 'P33', 'XPE',
    // buffers
    'TRS', 'MES', 'EPE', 'BTB', 'CIT', 'FLC', 'TLA', 'MLA', 'MLI', 'SIN',
    'CAC', 'BIS', 'PIN', 'HEZ', 'IMD', 'TAR', 'MOH',
    // small anions and organics from the drop
    'ACT', 'ACY', 'FMT', 'OXL', 'NO3', 'AZI', 'CN', 'SCN', 'THJ',
    'DMS', 'DMF', 'ACN', 'EOH', 'MEO', 'URE', 'GAI',
    // reducing agents and thiols
    'BME', 'DTT', 'DTU', 'TCE', 'MTN',
    // counter-ions: the alkali metals and halides that come with the buffer.
    // The transition metals are NOT here - see the note above.
    'NA', 'K', 'CS', 'RB', 'LI', 'CL', 'BR', 'IOD', 'F',
]);

// ...AND A METAL IS FILTERED BY HOW MANY OF IT THERE ARE, not by what it is.
//
// The list above keeps every transition metal, because one zinc in a zinc
// finger or one magnesium in an active site is the thing you came to see. A
// RIBOSOME IS NOT THAT: 4UG0 carries 239 magnesiums against 6 zincs, and they
// are structural in the sense that mortar is structural - real, load-bearing,
// and not what anyone is looking at. Two hundred of them are scenery.
//
// So the same code is kept or dropped depending on the structure, which is the
// honest answer: 9FOG's 4 magnesiums and 1AOI's 6 manganeses are sites and
// stay, 4UG0's 239 go. Counted per RESIDUE and only for single-atom ones - a
// photosystem's 60 chlorophylls are many and are the subject, and they have 65
// atoms each.
const CROWD_ION_COUNT = 20;

// Expose globally
if (typeof window !== 'undefined') {
    window.RESIDUE_TO_AA = RESIDUE_TO_AA;
    window.CRYSTAL_ADDITIVES = CRYSTAL_ADDITIVES;
    window.CROWD_ION_COUNT = CROWD_ION_COUNT;
}
