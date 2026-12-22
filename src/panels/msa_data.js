// ============================================================================
// src/panels/msa_data.js
// ----------------------
// AI Context: PURE MSA PARSING, PAIRING, FILTERING, ENTROPY & SUBSET HELPERS
// Split out of src/panels/msa.js; shares internal classic-script binding
// _py2dmolMsaData without adding any window.* global.
// ============================================================================
const _py2dmolMsaData = (function () {
    'use strict';

    const DAYHOFF_GROUP_DEFINITIONS = [
        { name: 'group1', label: 'KR', aminoAcids: ['K', 'R'], color: { r: 212, g: 68, b: 43 } }, // #d4442b
        { name: 'group2', label: 'AFILMVW', aminoAcids: ['A', 'F', 'I', 'L', 'M', 'V', 'W'], color: { r: 61, g: 126, b: 223 } }, // #3d7edf
        { name: 'group3', label: 'NQST', aminoAcids: ['N', 'Q', 'S', 'T'], color: { r: 96, g: 201, b: 65 } }, // #60c941
        { name: 'group4', label: 'HY', aminoAcids: ['H', 'Y'], color: { r: 83, g: 177, b: 178 } }, // #53b1b2
        { name: 'group5', label: 'C', aminoAcids: ['C'], color: { r: 217, g: 133, b: 130 } }, // #d98582
        { name: 'group6', label: 'DE', aminoAcids: ['D', 'E'], color: { r: 189, g: 85, b: 198 } }, // #bd55c6
        { name: 'group7', label: 'P', aminoAcids: ['P'], color: { r: 204, g: 204, b: 65 } }, // #cccc41
        { name: 'group8', label: 'G', aminoAcids: ['G'], color: { r: 219, g: 157, b: 91 } } // #db9d5b
    ];

    const DAYHOFF_COLORS = {};

    const DAYHOFF_GROUPS = {};

    const AMINO_ACIDS_ORDERED = DAYHOFF_GROUP_DEFINITIONS.flatMap(group => group.aminoAcids);

    const DAYHOFF_GROUP_BOUNDARIES = [];

    function getDayhoffColor(aa) {
        if (!aa || aa === '-' || aa === 'X') return DAYHOFF_COLORS.gap;
        const group = DAYHOFF_GROUPS[aa.toUpperCase()];
        if (group) return DAYHOFF_COLORS[group];
        return DAYHOFF_COLORS.other;
    }

    const AMINO_ACID_BACKGROUND_FREQUENCIES = {
        'A': 0.082,  // Alanine
        'R': 0.057,  // Arginine
        'N': 0.044,  // Asparagine
        'D': 0.053,  // Aspartic acid
        'C': 0.017,  // Cysteine
        'Q': 0.040,  // Glutamine
        'E': 0.062,  // Glutamic acid
        'G': 0.072,  // Glycine
        'H': 0.022,  // Histidine
        'I': 0.052,  // Isoleucine
        'L': 0.090,  // Leucine
        'K': 0.057,  // Lysine
        'M': 0.024,  // Methionine
        'F': 0.039,  // Phenylalanine
        'P': 0.051,  // Proline
        'S': 0.069,  // Serine
        'T': 0.058,  // Threonine
        'W': 0.013,  // Tryptophan
        'Y': 0.032,  // Tyrosine
        'V': 0.066   // Valine
    };

    function getBackgroundFrequency(aa) {
        if (!aa || aa === '-' || aa === 'X') return 0;
        return AMINO_ACID_BACKGROUND_FREQUENCIES[aa.toUpperCase()] || (1 / 20);
    }

    function clamp01(value) {
        return Math.max(0, Math.min(1, value));
    }

    function isQuerySequence(seqName) {
        return seqName === '>query' || seqName.toLowerCase().includes('query');
    }

    function isGapResidue(residue) {
        return !residue || residue === '-' || residue === '.' || residue === ' ' || residue === 'X';
    }

    function computeSequenceCoverage(sequence, queryLength, selectionMask = null) {
        if (!sequence || queryLength === 0) return 0;
        let nonGapCount = 0;
        let effectiveLength = 0;

        for (let i = 0; i < sequence.length; i++) {
            // Only count positions that are selected (if selectionMask is provided)
            if (selectionMask && !selectionMask[i]) continue;

            effectiveLength++;
            if (!isGapResidue(sequence[i])) {
                nonGapCount++;
            }
        }

        return effectiveLength > 0 ? nonGapCount / effectiveLength : 0;
    }

    function computeSequenceIdentity(seq1, seq2, selectionMask = null) {
        if (!seq1 || !seq2 || seq1.length !== seq2.length) return 0;
        let matches = 0;
        let total = 0;

        for (let i = 0; i < seq1.length; i++) {
            // Only count positions that are selected (if selectionMask is provided)
            if (selectionMask && !selectionMask[i]) continue;

            const c1 = seq1[i].toUpperCase();
            const c2 = seq2[i].toUpperCase();
            total++;
            if (!isGapResidue(c1) && !isGapResidue(c2) && c1 === c2) {
                matches++;
            }
        }

        return total > 0 ? matches / total : 0;
    }

    function blockOccupancy(sequence, blocks) {
        const occupancy = [];
        for (const block of blocks) {
            let occupied = false;
            const end = Math.min(block.end, sequence.length);
            for (let i = block.start; i < end; i++) {
                if (!isGapResidue(sequence[i])) { occupied = true; break; }
            }
            occupancy.push(occupied);
        }
        return occupancy;
    }

    const occupancyMaskCache = new WeakMap();

    function occupancyMask(occupancy, blocks, queryLength) {
        let cache = occupancyMaskCache.get(blocks);
        if (!cache) { cache = new Map(); occupancyMaskCache.set(blocks, cache); }
        const key = occupancy.map(o => (o ? '1' : '0')).join('');
        let mask = cache.get(key);
        if (mask) return mask;
        mask = new Array(queryLength).fill(false);
        blocks.forEach((block, i) => {
            if (!occupancy[i]) return;
            for (let c = block.start; c < block.end && c < queryLength; c++) mask[c] = true;
        });
        cache.set(key, mask);
        return mask;
    }

    function scoringMaskFor(seq, blocks, queryLength, selectionMask = null) {
        if (!blocks || blocks.length < 2) return selectionMask;
        const occupancy = seq.blockOccupancy || blockOccupancy(seq.sequence || '', blocks);
        const mask = occupancyMask(occupancy, blocks, queryLength);
        if (!selectionMask) return mask;
        const combined = new Array(queryLength);
        for (let i = 0; i < queryLength; i++) combined[i] = mask[i] && !!selectionMask[i];
        return combined;
    }

    function annotateChainBlocks(msaData) {
        const blocks = msaData?.chainBlocks;
        if (!blocks || blocks.length < 2) return msaData;
        const queryLength = msaData.queryLength || msaData.querySequence?.length || 0;
        const query = msaData.querySequence || '';
        for (const list of [msaData.sequences, msaData.sequencesOriginal]) {
            if (!Array.isArray(list)) continue;
            for (const seq of list) {
                const sequence = seq.sequence || '';
                const occupancy = blockOccupancy(sequence, blocks);
                seq.blockOccupancy = occupancy;
                seq.pairedBlocks = occupancy.reduce((n, o) => n + (o ? 1 : 0), 0);
                seq.isPaired = seq.pairedBlocks > 1;
                const mask = scoringMaskFor(seq, blocks, queryLength);
                seq.coverage = computeSequenceCoverage(sequence, queryLength, mask);
                seq.identity = computeSequenceIdentity(sequence, query, mask);
            }
        }
        return msaData;
    }

    function chainsOfBlocks(msaData) {
        const blocks = msaData?.chainBlocks;
        return blocks && blocks.length > 1 ? blocks.map(b => b.chain) : null;
    }

    const UNIPROT_ENTRY_NAME = /(?:tr|sp)\|(?:[A-Z0-9]{6,10})(?:_\d+)?\|(?:[A-Z0-9]{1,10}_)([A-Z0-9]{1,5})/;

    function speciesOfRow(row) {
        const header = typeof row === 'string' ? row : (row?.description || row?.name);
        if (!header) return null;
        const entry = UNIPROT_ENTRY_NAME.exec(header);
        if (entry) return entry[1];
        const taxon = /(?:^|[\s|])OX=(\d+)/.exec(header) || /TaxID=(\d+)/.exec(header);
        return taxon ? taxon[1] : null;
    }

    function rowsBySpecies(rows) {
        const bySpecies = new Map();
        rows.forEach((row, rank) => {
            const species = speciesOfRow(row);
            if (species === null) return;
            if (!bySpecies.has(species)) bySpecies.set(species, []);
            bySpecies.get(species).push({ ...row, rank });
        });
        return bySpecies;
    }

    function rowsWithoutQuery(msaData) {
        if (!msaData) return [];
        const rows = msaData.sequencesOriginal || msaData.sequences || [];
        const queryIndex = msaData.queryIndex || 0;
        return rows.filter((row, i) => i !== queryIndex && !isQuerySequence(row.name));
    }

    function pairedRowsOnly(msaData) {
        const blocks = msaData?.chainBlocks;
        if (!blocks || blocks.length < 2) return msaData;
        const keep = (rows) => (rows || []).filter((row, i) =>
            i === (msaData.queryIndex || 0) || isQuerySequence(row.name) || row.pairedBlocks > 1);
        const out = {
            ...msaData,
            sequences: keep(msaData.sequences),
            sequencesOriginal: keep(msaData.sequencesOriginal || msaData.sequences)
        };
        // The properties were computed over every row; they are a different
        // number over these.
        out.frequencies = null;
        out.entropy = null;
        out.logOdds = null;
        return out;
    }

    function splitByChainBlocks(msaData) {
        const blocks = msaData?.chainBlocks;
        if (!blocks || blocks.length < 2) return [];
        const rows = msaData.sequencesOriginal || msaData.sequences || [];
        const queryIndex = msaData.queryIndex || 0;
        return blocks.map((block) => {
            const slice = (sequence) => (sequence || '').slice(block.start, block.end);
            const query = slice(msaData.querySequence);
            const sequences = [{ name: 'query', sequence: query }];
            const seen = new Set([query]);
            rows.forEach((row, i) => {
                if (i === queryIndex || isQuerySequence(row.name)) return;
                const sequence = slice(row.sequence);
                if (!/[^-]/.test(sequence) || seen.has(sequence)) return;
                seen.add(sequence);
                sequences.push({ name: row.name, sequence });
            });
            return {
                chain: block.chain,
                msaData: {
                    sequences,
                    sequencesOriginal: sequences,
                    querySequence: query,
                    queryLength: query.length,
                    queryIndex: 0
                }
            };
        });
    }

    function combinePairedAlignments(perChain) {
        if (!Array.isArray(perChain) || perChain.length < 2) return null;
        const parts = perChain.map((part) => ({
            ...part, any: part.paired || part.unpaired
        }));
        if (parts.some((part) => !part.any || !part.any.querySequence)) return null;

        const widths = parts.map((part) => part.any.queryLength || part.any.querySequence.length);
        const gaps = widths.map((width) => '-'.repeat(width));
        const querySequence = parts.map((part) => part.any.querySequence).join('');

        let start = 0;
        const chainBlocks = parts.map((part, i) => {
            const block = {
                chain: part.chain, start, end: start + widths[i],
                seqStart: start, length: widths[i]
            };
            start += widths[i];
            return block;
        });

        // ...one row per chain, in block order, with gaps for the chains this
        // row says nothing about.
        //
        // 🔴 EXCEPT THAT COPIES OF ONE CHAIN ARE NOT SEPARATE CHAINS. A
        // homo-oligomer is searched ONCE and every copy gets the same
        // alignment, so row r already IS one organism across all of them -
        // AlphaFold says the same thing by running _merge_homomers_dense_msa
        // before it block-diagonalises anything. Spreading such a row into one
        // block and gapping the others would claim the copies had different
        // homologs, and would leave a homodimer with no paired rows at all
        // (there is no pair search for a homomer - there is nothing to pair).
        // Parts that share an alignment OBJECT are copies, and their rows fill
        // every block of the group.
        const groupOf = parts.map((part, i) => {
            for (let j = 0; j < i; j++) {
                // Identity, and BOTH-ABSENT COUNTS AS THE SAME. A homomer has
                // no paired file - there is nothing to pair - so an equality
                // that required two objects said "different chains" for exactly
                // the case this rule exists for, and the copies came out block
                // diagonal AND drawn twice.
                if (part.unpaired === parts[j].unpaired && part.paired === parts[j].paired) return j;
            }
            return i;
        });
        const spread = (index, sequence) => parts
            .map((_, i) => (groupOf[i] === groupOf[index] && widths[i] === sequence.length
                ? sequence : gaps[i])).join('');

        const sequences = [{ name: 'query', sequence: querySequence }];

        // THE PAIRED BLOCK, built the way AlphaFold builds it
        // (`model/msa_pairing.py: create_paired_features`). Four rules, and
        // each of them changes the picture:
        //
        //  1. A species has to appear in AT LEAST TWO chains, not in all of
        //     them - on three chains a species in two of them still pairs, and
        //     the third gets a row of gaps.
        //  2. Within a species, rows pair IN FILE ORDER - the first hit of a
        //     species in one chain against the first in the other - and the
        //     block is cropped to the smallest number of hits any chain that
        //     HAS the species contributed, at most MAX_HITS_PER_SPECIES.
        //  3. Species appearing in more chains rank first.
        //  4. Inside that, rows rank by the PRODUCT of their positions in each
        //     chain's own file, ascending, so a pair that is near the top of
        //     both alignments comes before one that is near the top of one.
        //     A chain with no hit for the species contributes 1.
        const MAX_HITS_PER_SPECIES = 600;   // AlphaFold's own default
        const perChainSpecies = parts.map((part) => rowsBySpecies(rowsWithoutQuery(part.paired)));
        const pairedRows = new Set();
        const speciesChains = new Map();
        perChainSpecies.forEach((map, index) => {
            for (const species of map.keys()) {
                if (!speciesChains.has(species)) speciesChains.set(species, []);
                speciesChains.get(species).push(index);
            }
        });

        const pairable = [...speciesChains.entries()]
            .filter(([, chains]) => chains.length > 1)
            .map(([species, chains]) => {
                const lists = chains.map((index) => perChainSpecies[index].get(species));
                const depth = Math.min(MAX_HITS_PER_SPECIES,
                    ...lists.map((list) => list.length));
                // The best row this species has in each chain, as a rank
                // product - absent chains contribute 1, as AlphaFold's own
                // |prod| over its -1 padding does.
                const product = lists.reduce((n, list) => n * (list[0].rank + 1), 1);
                return { species, chains, lists, depth, product };
            });
        pairable.sort((a, b) => (b.chains.length - a.chains.length) || (a.product - b.product));

        for (const entry of pairable) {
            for (let k = 0; k < entry.depth; k++) {
                const cells = gaps.slice();
                let label = null;
                entry.chains.forEach((chainIndex, i) => {
                    const row = entry.lists[i][k];
                    cells[chainIndex] = row.sequence;
                    pairedRows.add(chainIndex + '|' + row.sequence);
                    if (label === null) label = row.name;
                });
                sequences.push({ name: label, sequence: cells.join('') });
            }
        }

        // THE UNPAIRED BLOCK, block diagonal, DEDUPLICATED AGAINST THE PAIRED
        // ONE - AlphaFold's `deduplicate_unpaired_sequences`, and the reason
        // it needs saying is that the two files are two searches and overlap.
        // A row of a PAIRED file whose species pairs with nothing is an
        // ordinary homolog and belongs here rather than nowhere: it was found
        // by a real search, and dropping what a file contains is worse than a
        // row appearing twice.
        parts.forEach((part, index) => {
            // A group's rows are emitted once, by the first copy: `spread` puts
            // them in every block of the group, so a second pass would draw the
            // same row again.
            if (groupOf[index] !== index) return;
            const seen = new Set();
            const rows = [...rowsWithoutQuery(part.unpaired), ...rowsWithoutQuery(part.paired)];
            for (const row of rows) {
                const sequence = row.sequence || '';
                if (sequence.length !== widths[index] || !/[^-]/.test(sequence)) continue;
                if (pairedRows.has(index + '|' + sequence)) continue;
                if (seen.has(sequence)) continue;
                seen.add(sequence);
                sequences.push({ name: row.name, sequence: spread(index, sequence) });
            }
        });

        const combined = {
            sequences,
            sequencesOriginal: sequences,
            querySequence,
            queryLength: querySequence.length,
            queryIndex: 0,
            chainBlocks
        };
        annotateChainBlocks(combined);
        return combined;
    }

    const COVERAGE_COLOR_STOPS = [
        { value: 0.0, color: [239, 68, 68] },   // red
        { value: 0.5, color: [252, 211, 77] },  // yellow
        { value: 0.75, color: [16, 185, 129] }, // green
        { value: 1.0, color: [37, 99, 235] }    // blue
    ];

    function interpolateColor(colorA, colorB, t) {
        return [
            Math.round(colorA[0] + (colorB[0] - colorA[0]) * t),
            Math.round(colorA[1] + (colorB[1] - colorA[1]) * t),
            Math.round(colorA[2] + (colorB[2] - colorA[2]) * t)
        ];
    }

    function getCoverageColor(identity) {
        const clamped = clamp01(identity || 0);
        for (let i = 0; i < COVERAGE_COLOR_STOPS.length - 1; i++) {
            const stopA = COVERAGE_COLOR_STOPS[i];
            const stopB = COVERAGE_COLOR_STOPS[i + 1];
            if (clamped >= stopA.value && clamped <= stopB.value) {
                const span = stopB.value - stopA.value || 1;
                const t = (clamped - stopA.value) / span;
                return interpolateColor(stopA.color, stopB.color, t);
            }
        }
        return COVERAGE_COLOR_STOPS[COVERAGE_COLOR_STOPS.length - 1].color;
    }

    function filterByCoverage(sequences, minCoverage = 0.5, selectionMask = null, blocks = null) {
        if (!sequences || sequences.length === 0) return [];
        const queryLength = sequences[0]?.sequence?.length || 0;
        return sequences.filter(seq => {
            // A CARRIED COVERAGE WINS, as a carried identity already did.
            //
            // Coverage is non-gap over LENGTH, and a subset is shorter - so
            // recomputing it on a copy or after a delete admits a different set
            // of sequences and moves the conservation of residues nobody
            // touched. The subset copies each sequence's coverage from the
            // alignment it came out of, so however often this runs, it keeps
            // the set the parent counted. A selection mask asks a different
            // question and is measured fresh.
            const coverage = (!selectionMask && typeof seq.coverage === 'number')
                ? seq.coverage
                : computeSequenceCoverage(seq.sequence, queryLength,
                    scoringMaskFor(seq, blocks, queryLength, selectionMask));
            return coverage >= minCoverage;
        });
    }

    function filterByIdentity(sequences, querySequence, minIdentity = 0.15, selectionMask = null, blocks = null) {
        if (!sequences || sequences.length === 0 || !querySequence) return sequences;
        const queryLength = querySequence.length;
        return sequences.filter(seq => {
            if (isQuerySequence(seq.name)) return true;
            // Use pre-calculated identity if available, otherwise calculate it
            if (seq.identity !== undefined) {
                return seq.identity >= minIdentity;
            }
            const identity = computeSequenceIdentity(seq.sequence, querySequence,
                scoringMaskFor(seq, blocks, queryLength, selectionMask));
            return identity >= minIdentity;
        });
    }

    function sortByIdentity(sequences, querySequence, queryLength, selectionMask = null, blocks = null) {
        if (!sequences || sequences.length === 0 || !querySequence) return sequences;

        const sequencesWithIdentity = sequences.map(seq => {
            const mask = scoringMaskFor(seq, blocks, queryLength, selectionMask);
            return {
                ...seq,
                identity: computeSequenceIdentity(seq.sequence, querySequence, mask),
                coverage: computeSequenceCoverage(seq.sequence, queryLength, mask)
            };
        });

        const paired = blocks && blocks.length > 1;
        sequencesWithIdentity.sort((a, b) => {
            if (isQuerySequence(a.name)) return -1;
            if (isQuerySequence(b.name)) return 1;
            if (paired) {
                const rank = (b.pairedBlocks || 0) - (a.pairedBlocks || 0);
                if (rank !== 0) return rank;
            }
            return b.identity - a.identity;
        });

        return sequencesWithIdentity;
    }

    function readFastaRecords(fileContent, clean) {
        const lines = fileContent.split('\n');
        const sequences = [];
        let currentHeader = null;
        let currentDescription = null;
        let currentSequence = '';
        const flush = () => {
            if (!currentHeader || !currentSequence) return;
            const record = {
                name: currentHeader,           // the identifier, cut at the first space
                sequence: clean(currentSequence),
            };
            // 🔴 AND THE REST OF THE HEADER, WHICH IS WHERE THE ORGANISM IS.
            // The name is cut at the first space - which is right for a label,
            // and threw away `OS=Helicobacter pylori ... OX=85962`, the only
            // thing that says which rows of two chains belong together. Pairing
            // per-chain alignments needs it (see combinePairedAlignments), and
            // it is kept only when there IS more than the identifier, so an
            // ordinary a3m carries not one extra byte.
            if (currentDescription !== currentHeader) record.description = currentDescription;
            sequences.push(record);
        };
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;
            if (line.startsWith('>')) {
                flush();
                currentDescription = line.substring(1);
                currentHeader = currentDescription.split(/[\s\t]/)[0];
                currentSequence = '';
            } else {
                currentSequence += line;
            }
        }
        flush();
        return sequences;
    }

    const A3M_CLEAN = (seq) => seq.replace(/[a-z]/g, '').toUpperCase();

    const FASTA_CLEAN = (seq) => seq.toUpperCase();

    function parseA3M(fileContent) {
        const sequences = readFastaRecords(fileContent, A3M_CLEAN);
        if (sequences.length === 0) return null;

        let queryIndex = sequences.findIndex(s => isQuerySequence(s.name));
        if (queryIndex === -1) queryIndex = 0;

        const querySequence = sequences[queryIndex].sequence;
        if (!querySequence || querySequence.length === 0) {
            return null; // Invalid: query sequence is empty
        }

        const queryLength = querySequence.length;
        const sorted = sortByIdentity(sequences, querySequence, queryLength);

        return {
            sequences: sorted,
            sequencesOriginal: sequences, // Store original order
            querySequence: querySequence,
            queryLength: queryLength,
            queryIndex: queryIndex
        };
    }

    function parseFasta(fileContent) {
        const sequences = readFastaRecords(fileContent, FASTA_CLEAN);

        if (sequences.length === 0) return null;

        // First sequence is the query
        const queryIndex = 0;
        const originalQuerySequence = sequences[queryIndex].sequence;

        // Identify positions in query that are gaps ("-")
        // Build array of indices to keep (non-gap positions in query)
        const positionsToKeep = [];
        for (let i = 0; i < originalQuerySequence.length; i++) {
            if (originalQuerySequence[i] !== '-') {
                positionsToKeep.push(i);
            }
        }

        // Remove gap positions from query sequence
        const querySequence = positionsToKeep.map(i => originalQuerySequence[i]).join('');
        const queryLength = querySequence.length;

        // Filter all sequences: remove positions where query has gaps
        // Also truncate sequences longer than query to query's original length first
        const originalQueryLength = originalQuerySequence.length;
        const filteredSequences = sequences.map(seq => {
            let sequence = seq.sequence;

            // First, truncate if longer than original query length
            if (sequence.length > originalQueryLength) {
                sequence = sequence.substring(0, originalQueryLength);
            }

            // Then, remove positions where query has gaps
            const filteredSequence = positionsToKeep.map(i => {
                // If sequence is shorter than original query, pad with gaps
                return (i < sequence.length) ? sequence[i] : '-';
            }).join('');

            return {
                ...seq,
                sequence: filteredSequence
            };
        });

        const sorted = sortByIdentity(filteredSequences, querySequence, queryLength);

        return {
            sequences: sorted,
            sequencesOriginal: filteredSequences, // Store original order
            querySequence: querySequence,
            queryLength: queryLength,
            queryIndex: queryIndex
        };
    }

    function parseSTO(fileContent) {
        const lines = fileContent.split('\n');
        const sequences = new Map(); // Use Map to handle multi-line sequences
        let inAlignment = false;

        // Parse STO format
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();

            // Skip empty lines and comments/annotations
            if (!line || line.startsWith('#') || line === '//') {
                if (line === '//') break; // End of alignment
                continue;
            }

            // Check for STOCKHOLM header (optional, but good to recognize)
            if (line.startsWith('# STOCKHOLM')) {
                inAlignment = true;
                continue;
            }

            // Parse sequence line: <name> <sequence>
            // Name and sequence are separated by whitespace
            const parts = line.split(/\s+/);
            if (parts.length < 2) continue;

            const name = parts[0];
            const sequencePart = parts.slice(1).join('').toUpperCase(); // Join in case of spaces in sequence

            if (sequences.has(name)) {
                // Append to existing sequence (multi-line sequences)
                sequences.set(name, sequences.get(name) + sequencePart);
            } else {
                sequences.set(name, sequencePart);
            }
        }

        if (sequences.size === 0) return null;

        // Convert Map to array, preserving insertion order
        const sequencesArray = Array.from(sequences.entries()).map(([name, sequence]) => ({
            name: name, // Preserve full name
            sequence: sequence
        }));

        // First sequence is the query
        const queryIndex = 0;
        const originalQuerySequence = sequencesArray[queryIndex].sequence;

        // Identify positions in query that are gaps ("-")
        // Build array of indices to keep (non-gap positions in query)
        const positionsToKeep = [];
        for (let i = 0; i < originalQuerySequence.length; i++) {
            if (originalQuerySequence[i] !== '-') {
                positionsToKeep.push(i);
            }
        }

        // Remove gap positions from query sequence
        const querySequence = positionsToKeep.map(i => originalQuerySequence[i]).join('');
        const queryLength = querySequence.length;

        // Filter all sequences: remove positions where query has gaps
        // Also truncate sequences longer than query to query's original length first
        const originalQueryLength = originalQuerySequence.length;
        const filteredSequences = sequencesArray.map(seq => {
            let sequence = seq.sequence;

            // First, truncate if longer than original query length
            if (sequence.length > originalQueryLength) {
                sequence = sequence.substring(0, originalQueryLength);
            }

            // Then, remove positions where query has gaps
            const filteredSequence = positionsToKeep.map(i => {
                // If sequence is shorter than original query, pad with gaps
                return (i < sequence.length) ? sequence[i] : '-';
            }).join('');

            return {
                ...seq,
                sequence: filteredSequence
            };
        });

        const sorted = sortByIdentity(filteredSequences, querySequence, queryLength);

        return {
            sequences: sorted,
            sequencesOriginal: filteredSequences, // Store original order
            querySequence: querySequence,
            queryLength: queryLength,
            queryIndex: queryIndex
        };
    }

    function computeColumnMap(msaData, frame) {
        const blocks = msaData?.chainBlocks;
        if (!blocks || blocks.length < 2 || !frame || !frame.chains) return null;
        const query = (msaData.querySequence || '').toUpperCase();
        const chainSequences = extractSequences(frame);
        const columns = new Array(query.length).fill(null);

        for (const block of blocks) {
            const chainSequence = chainSequences[block.chain];
            if (!chainSequence) continue;

            const chainPositions = [];
            for (let i = 0; i < frame.chains.length; i++) {
                if (frame.chains[i] === block.chain && frame.position_types
                    && frame.position_types[i] === 'P') chainPositions.push(i);
            }
            if (chainPositions.length === 0) continue;
            chainPositions.sort((a, b) => {
                const numA = frame.residue_numbers ? frame.residue_numbers[a] : a;
                const numB = frame.residue_numbers ? frame.residue_numbers[b] : b;
                return numA - numB;
            });

            const chainSeqUpper = chainSequence.toUpperCase();
            const count = Math.min(block.length, chainSeqUpper.length, chainPositions.length);
            for (let i = 0; i < count; i++) {
                const column = block.seqStart + i;
                if (column >= query.length) break;
                if (query[column] !== chainSeqUpper[i]) continue;
                const position = chainPositions[i];
                columns[column] = {
                    chain: block.chain,
                    position,
                    residueNumber: frame.residue_numbers ? frame.residue_numbers[position] : null
                };
            }
        }
        return columns;
    }

    function padOrTruncateSequence(sequence, targetLength) {
        let normalized = sequence || '';
        if (normalized.length > targetLength) {
            normalized = normalized.slice(0, targetLength);
        } else if (normalized.length < targetLength) {
            normalized = normalized.padEnd(targetLength, '-');
        }
        return normalized;
    }

    function getEntropyColor(entropy, colorblind = false) {
        // Clamp entropy to 0-1 range
        const normalized = Math.max(0, Math.min(1, entropy || 0));
        // Low entropy (conserved) -> blue (240), high entropy (variable) -> red (0) or yellow (60)
        // We want conserved (low normalized) to be blue, variable (high normalized) to be red/yellow

        // HSL Interpolation
        // 0.0 (conserved) -> 240 (blue)
        // 0.5 (mid) -> 120 (green)
        // 1.0 (variable) -> 0 (red) or 60 (yellow)

        let h;
        if (normalized < 0.5) {
            // 0.0 -> 240, 0.5 -> 120
            h = 240 - (normalized * 2 * 120);
        } else {
            // 0.5 -> 120, 1.0 -> 0
            h = 120 - ((normalized - 0.5) * 2 * 120);
        }

        // Colorblind adjustments
        if (colorblind) {
            // Use blue-orange/yellow scale
            if (normalized < 0.5) {
                // Blue range
                h = 220 + (normalized * 2 * 20); // 220-240
            } else {
                // Orange/Yellow range
                h = 40 - ((normalized - 0.5) * 2 * 40); // 40-0
            }
        }

        // Convert HSV to RGB
        const s = 1.0;
        const v = 1.0;
        const c = v * s;
        const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
        const m = v - c;

        let r, g, b;
        if (h < 60) { r = c; g = x; b = 0; }
        else if (h < 120) { r = x; g = c; b = 0; }
        else if (h < 180) { r = 0; g = c; b = x; }
        else if (h < 240) { r = 0; g = x; b = c; }
        else if (h < 300) { r = x; g = 0; b = c; }
        else { r = c; g = 0; b = x; }

        return {
            r: Math.round((r + m) * 255),
            g: Math.round((g + m) * 255),
            b: Math.round((b + m) * 255)
        };
    }

    function extractSequences(frame) {
        if (!frame || !frame.chains || !frame.position_names) {
            return {};
        }

        const chainSequences = {};
        const chainPositionData = {}; // chainId -> array of {positionName, residueNum}

        // Group positions by chain
        for (let i = 0; i < frame.chains.length; i++) {
            const chainId = frame.chains[i];
            const positionName = frame.position_names[i];
            const residueNum = frame.residue_numbers ? frame.residue_numbers[i] : i;
            const positionType = frame.position_types ? frame.position_types[i] : 'P';

            // Only process protein positions (skip ligands, nucleic acids for now)
            if (positionType !== 'P') continue;

            if (!chainPositionData[chainId]) {
                chainPositionData[chainId] = [];
            }
            chainPositionData[chainId].push({ positionName, residueNum });
        }

        // Convert position names to single-letter codes for each chain
        for (const chainId of Object.keys(chainPositionData)) {
            const positionData = chainPositionData[chainId];
            // Sort by residue number to maintain order
            positionData.sort((a, b) => a.residueNum - b.residueNum);

            // Convert to sequence string
            const sequence = positionData.map(p => {
                const positionName = (p.positionName || '').toString().trim().toUpperCase();
                // Handle modified positions - try to get standard name
                let standardPositionName = positionName;
                if (typeof getStandardResidueName === 'function') {
                    standardPositionName = getStandardResidueName(positionName).toUpperCase();
                }
                // Use global RESIDUE_TO_AA if available, otherwise X
                return (window.RESIDUE_TO_AA && window.RESIDUE_TO_AA[standardPositionName]) || 'X';
            }).join('');

            if (sequence.length > 0) {
                chainSequences[chainId] = sequence;
            }
        }

        return chainSequences;
    }

    function mapEntropyToStructure(objectData, frameIndex = 0) {
        if (!objectData || !objectData.msa || !objectData.msa.msasBySequence || !objectData.msa.chainToSequence) {
            return null;
        }

        const frame = objectData.frames[frameIndex];
        if (!frame || !frame.chains) {
            return null;
        }

        // Initialize entropy vector with -1 for all positions (full molecule length)
        const positionCount = frame.chains.length;
        const entropyVector = new Array(positionCount).fill(-1);

        // Extract chain sequences from structure using internal helper
        const chainSequences = extractSequences(frame);

        // For each chain, get its MSA and map entropy values
        for (const [chainId, querySeq] of Object.entries(objectData.msa.chainToSequence)) {
            const msaEntry = objectData.msa.msasBySequence[querySeq];
            if (!msaEntry || !msaEntry.msaData || !msaEntry.msaData.entropy) {
                continue; // No entropy data for this chain's MSA
            }

            const msaData = msaEntry.msaData;
            const msaEntropy = msaData.entropy; // Pre-computed entropy array

            const chainSequence = chainSequences[chainId];
            if (!chainSequence) {
                continue; // Chain not found in frame
            }

            // Find representative positions for this chain (position_types === 'P')
            const allChainPositions = []; // Array of all position indices for this chain

            for (let i = 0; i < positionCount; i++) {
                if (frame.chains[i] === chainId && frame.position_types && frame.position_types[i] === 'P') {
                    allChainPositions.push(i);
                }
            }

            if (allChainPositions.length === 0) {
                continue; // No representative positions found
            }

            // Sort positions by residue number to match sequence order
            allChainPositions.sort((a, b) => {
                const residueNumA = frame.residue_numbers ? frame.residue_numbers[a] : a;
                const residueNumB = frame.residue_numbers ? frame.residue_numbers[b] : b;
                return residueNumA - residueNumB;
            });

            // Direct 1:1 mapping: msaEntropy[i] -> allChainPositions[i]
            const mapLength = Math.min(msaEntropy.length, allChainPositions.length);
            for (let i = 0; i < mapLength; i++) {
                const positionIndex = allChainPositions[i];
                if (positionIndex < entropyVector.length) {
                    entropyVector[positionIndex] = msaEntropy[i];
                }
            }
        }

        return entropyVector;
    }

    function computeMSAProperties(msaData, selectionMask = null) {
        if (!msaData || !msaData.sequences || msaData.sequences.length === 0) return;

        const queryLength = msaData.queryLength;
        const numSequences = msaData.sequences.length;

        // Use selectionMask from msaData if not provided
        if (!selectionMask && msaData.selectionMask) {
            selectionMask = msaData.selectionMask;
        }
        const frequencies = msaData.frequencies || [];

        // Amino acid code mapping to array index (A=0, R=1, N=2, D=3, C=4, Q=5, E=6, G=7, H=8, I=9, L=10, K=11, M=12, F=13, P=14, S=15, T=16, W=17, Y=18, V=19)
        const aaCodeMap = {
            'A': 0, 'R': 1, 'N': 2, 'D': 3, 'C': 4, 'Q': 5, 'E': 6, 'G': 7, 'H': 8,
            'I': 9, 'L': 10, 'K': 11, 'M': 12, 'F': 13, 'P': 14, 'S': 15, 'T': 16,
            'W': 17, 'Y': 18, 'V': 19
        };
        // Reverse mapping: array index to amino acid code
        const aaCodes = ['A', 'R', 'N', 'D', 'C', 'Q', 'E', 'G', 'H', 'I', 'L', 'K', 'M', 'F', 'P', 'S', 'T', 'W', 'Y', 'V'];

        // Compute frequencies
        if (!msaData.frequencies) {
            // Pre-extract all sequence strings to avoid repeated property access
            const sequenceStrings = new Array(numSequences);
            const sequenceLengths = new Uint16Array(numSequences);
            for (let seqIdx = 0; seqIdx < numSequences; seqIdx++) {
                const seqStr = msaData.sequences[seqIdx].sequence;
                sequenceStrings[seqIdx] = seqStr;
                sequenceLengths[seqIdx] = seqStr.length;
            }

            // Pre-allocate arrays
            if (!msaData.frequencies) {
                for (let pos = 0; pos < queryLength; pos++) {
                    frequencies.push({});
                }
            }

            // Character code lookup table for fast AA code mapping (ASCII: A=65, Z=90, a=97, z=122)
            // Maps char codes directly to array indices, -1 for invalid
            const charCodeToAACode = new Int8Array(128);
            charCodeToAACode.fill(-1);
            charCodeToAACode[65] = 0;  // A
            charCodeToAACode[97] = 0;  // a
            charCodeToAACode[82] = 1;  // R
            charCodeToAACode[114] = 1; // r
            charCodeToAACode[78] = 2;  // N
            charCodeToAACode[110] = 2; // n
            charCodeToAACode[68] = 3;  // D
            charCodeToAACode[100] = 3; // d
            charCodeToAACode[67] = 4;  // C
            charCodeToAACode[99] = 4;  // c
            charCodeToAACode[81] = 5;  // Q
            charCodeToAACode[113] = 5; // q
            charCodeToAACode[69] = 6;  // E
            charCodeToAACode[101] = 6; // e
            charCodeToAACode[71] = 7;  // G
            charCodeToAACode[103] = 7; // g
            charCodeToAACode[72] = 8;  // H
            charCodeToAACode[104] = 8; // h
            charCodeToAACode[73] = 9;  // I
            charCodeToAACode[105] = 9; // i
            charCodeToAACode[76] = 10; // L
            charCodeToAACode[108] = 10; // l
            charCodeToAACode[75] = 11; // K
            charCodeToAACode[107] = 11; // k
            charCodeToAACode[77] = 12; // M
            charCodeToAACode[109] = 12; // m
            charCodeToAACode[70] = 13; // F
            charCodeToAACode[102] = 13; // f
            charCodeToAACode[80] = 14; // P
            charCodeToAACode[112] = 14; // p
            charCodeToAACode[83] = 15; // S
            charCodeToAACode[115] = 15; // s
            charCodeToAACode[84] = 16; // T
            charCodeToAACode[116] = 16; // t
            charCodeToAACode[87] = 17; // W
            charCodeToAACode[119] = 17; // w
            charCodeToAACode[89] = 18; // Y
            charCodeToAACode[121] = 18; // y
            charCodeToAACode[86] = 19; // V
            charCodeToAACode[118] = 19; // v

            // Compute frequencies for ALL positions (dimming happens during rendering, not computation)
            const resultFrequencies = [];

            for (let pos = 0; pos < queryLength; pos++) {
                // Use typed array for counts (faster than object)
                const counts = new Uint32Array(20);
                let total = 0;

                // Count amino acids at this position - optimized inner loop
                for (let seqIdx = 0; seqIdx < numSequences; seqIdx++) {
                    if (pos < sequenceLengths[seqIdx]) {
                        const charCode = sequenceStrings[seqIdx].charCodeAt(pos);
                        // Fast lookup: skip gaps (45='-') and X (88='X', 120='x')
                        if (charCode !== 45 && charCode !== 88 && charCode !== 120) {
                            const code = charCodeToAACode[charCode];
                            if (code >= 0) {
                                counts[code]++;
                                total++;
                            }
                        }
                    }
                }

                // Build frequency object
                const freq = {};
                const invTotal = total > 0 ? 1 / total : 0;

                for (let i = 0; i < 20; i++) {
                    if (counts[i] > 0) {
                        const p = counts[i] * invTotal;
                        freq[aaCodes[i]] = p;
                    }
                }

                resultFrequencies.push(freq);
            }

            msaData.frequencies = resultFrequencies;
        }

        // Compute entropy from frequencies (if frequencies exist and entropy not already computed)
        if (msaData.frequencies && !msaData.entropy) {
            const maxEntropy = Math.log2(20); // Maximum entropy for 20 amino acids
            const entropyValues = [];

            // Compute entropy for ALL positions (frequencies array contains all positions)
            for (let i = 0; i < msaData.frequencies.length; i++) {
                const freq = msaData.frequencies[i];
                if (!freq) {
                    entropyValues.push(0);
                    continue;
                }

                // Calculate Shannon entropy: H = -Σ(p_i * log2(p_i))
                let entropy = 0;
                for (const aa in freq) {
                    const p = freq[aa];
                    if (p > 0) {
                        entropy -= p * Math.log2(p);
                    }
                }

                // Normalize by max entropy (0 to 1 scale)
                const normalizedEntropy = entropy / maxEntropy;
                entropyValues.push(normalizedEntropy);
            }

            msaData.entropy = entropyValues;
        }
    }

    return {
        DAYHOFF_GROUP_DEFINITIONS,
        DAYHOFF_COLORS,
        DAYHOFF_GROUPS,
        AMINO_ACIDS_ORDERED,
        DAYHOFF_GROUP_BOUNDARIES,
        getDayhoffColor,
        AMINO_ACID_BACKGROUND_FREQUENCIES,
        getBackgroundFrequency,
        clamp01,
        isQuerySequence,
        isGapResidue,
        computeSequenceCoverage,
        computeSequenceIdentity,
        blockOccupancy,
        occupancyMaskCache,
        occupancyMask,
        scoringMaskFor,
        annotateChainBlocks,
        chainsOfBlocks,
        UNIPROT_ENTRY_NAME,
        speciesOfRow,
        rowsBySpecies,
        rowsWithoutQuery,
        pairedRowsOnly,
        splitByChainBlocks,
        combinePairedAlignments,
        COVERAGE_COLOR_STOPS,
        interpolateColor,
        getCoverageColor,
        filterByCoverage,
        filterByIdentity,
        sortByIdentity,
        readFastaRecords,
        A3M_CLEAN,
        FASTA_CLEAN,
        parseA3M,
        parseFasta,
        parseSTO,
        computeColumnMap,
        padOrTruncateSequence,
        getEntropyColor,
        extractSequences,
        mapEntropyToStructure,
        computeMSAProperties,
    };
})();
