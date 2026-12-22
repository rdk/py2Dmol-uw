// Interaction suite: sidechains_and_color
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, t, eq } = require('../lib/lifted.js');
const { cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer } = require('../lib/interaction_helpers.js');

module.exports = function run() {
// Where a table's atoms actually END UP, so a copy can be judged on the only
// thing that matters: the side chain has to sit where it sat.
function scAtomsOf(frameData, shown) {
    const v = scViewer(shown);
    const built = v._materialiseSidechains(frameData);
    return built.coords.slice(frameData.coords.length);
}

t('a copied sub-structure keeps its side chains, renumbered', () => {
    // The table is keyed by POSITION INDEX and a copy renumbers everything, so
    // it can neither be dropped (the copy has no side chains and asking for
    // them does nothing - the reported bug) nor carried across unchanged (its
    // indices would name whichever residues land on those numbers).
    const d = scFixture();
    const v = scViewer([2]);
    // copy residues 1..4, so residue 2 becomes index 1 and its anchor comes too
    const selected = [1, 2, 3, 4];
    const copiedCoords = selected.map((i) => d.coords[i]);
    const out = v._remapSidechains(d.sidechains, selected, d.coords, copiedCoords);
    if (!out) throw new Error('the copy got no side-chain table at all');
    if (out.pos.length !== d.sidechains.pos.length) {
        throw new Error('lost atoms: ' + out.pos.length + ' of ' + d.sidechains.pos.length);
    }
    for (let k = 0; k < out.pos.length; k++) {
        if (out.pos[k] !== 1) throw new Error('atom ' + k + ' points at position '
            + out.pos[k] + ', residue 2 of the original is index 1 of the copy');
        if (out.frameOf[k] !== 1) throw new Error('anchor was not renumbered');
        // The copy can build a frame here from the SAME three residues, so the
        // coefficients come back as they went in - to within the round trip
        // through world axes that the remap now does, which is not bit-exact.
        for (let c = 0; c < 3; c++) {
            if (!nearly(out.coef[k * 3 + c], d.sidechains.coef[k * 3 + c])) {
                throw new Error('coefficients were altered by the copy: '
                    + out.coef[k * 3 + c] + ' vs ' + d.sidechains.coef[k * 3 + c]);
            }
        }
    }
    if (out.bonds.length !== d.sidechains.bonds.length) {
        throw new Error('bonds lost in the copy');
    }
    // and it must actually materialise against the copied coordinates
    const copied = {
        coords: copiedCoords,
        position_types: selected.map(() => 'P'),
        chains: selected.map(() => 'A'),
        position_names: selected.map((i) => d.position_names[i]),
        residue_numbers: selected.map((i) => d.residue_numbers[i]),
        sidechains: out,
    };
    const v2 = scViewer([1]);              // residue 2 is index 1 in the copy
    const built = v2._materialiseSidechains(copied);
    if (built.coords.length !== copied.coords.length + 2) {
        throw new Error('the remapped table did not materialise: '
            + (built.coords.length - copied.coords.length) + ' atoms');
    }
    // and the copy must keep its link to the backbone
    if (!built.bonds.some(([a, b]) => a === 1 || b === 1)) {
        throw new Error('the copied side chain lost its bond to the backbone');
    }
});

t('a copy that leaves the anchor behind drops that side chain, not the table', () => {
    // Coefficients live in the ANCHOR's frame, so without that residue there is
    // no frame to rebuild them in. Dropping the row is honest; re-anchoring to
    // a frame they were never measured against would point the side chain
    // somewhere arbitrary.
    const d = scFixture();
    const v = scViewer([2]);
    const out = v._remapSidechains(d.sidechains, [4, 5],
        d.coords, [4, 5].map((i) => d.coords[i]));      // residue 2 not copied
    if (out !== null) throw new Error('kept rows whose residue was not copied');
    // a table with SOME rows surviving must keep those
    const wide = v._remapSidechains(d.sidechains, [0, 1, 2, 3, 4, 5], d.coords, d.coords);
    if (!wide || wide.pos.length !== d.sidechains.pos.length) {
        throw new Error('a full copy lost rows');
    }
});


t('a copy too short to have a frame still draws its side chain, in place', () => {
    // THE REPORTED BUG. Coefficients live in a LOCAL FRAME built from the
    // residue before and the two after (localFrame's 1 <= i <= n-3 guard), so
    // a copy of one residue can build no frame anywhere and every atom was
    // silently dropped at draw time - the table came across intact and nothing
    // appeared. Measured on 1TIM before the fix: one residue copied gave 3
    // table rows and 0 atoms, four residues gave 11 rows and 4 atoms.
    const d = scFixture();
    const v = scViewer([2]);
    const want = scAtomsOf(d, [2]);          // where they sit in the original
    if (want.length !== 2) throw new Error('fixture drew ' + want.length + ' atoms');

    for (const selected of [[2], [1, 2], [2, 3, 4], [1, 2, 3, 4]]) {
        const copiedCoords = selected.map((i) => d.coords[i]);
        const out = v._remapSidechains(d.sidechains, selected, d.coords, copiedCoords);
        if (!out) throw new Error('copy of ' + JSON.stringify(selected) + ': no table');
        const owner = selected.indexOf(2);
        const copied = {
            coords: copiedCoords,
            position_types: selected.map(() => 'P'),
            chains: selected.map(() => 'A'),
            position_names: selected.map((i) => d.position_names[i]),
            residue_numbers: selected.map((i) => d.residue_numbers[i]),
            sidechains: out,
        };
        const got = scAtomsOf(copied, [owner]);
        if (got.length !== want.length) {
            throw new Error('copy of ' + JSON.stringify(selected) + ' drew '
                + got.length + ' of ' + want.length + ' side-chain atoms');
        }
        for (let k = 0; k < want.length; k++) {
            for (let c = 0; c < 3; c++) {
                if (!nearly(got[k][c], want[k][c])) {
                    throw new Error('copy of ' + JSON.stringify(selected)
                        + ' moved atom ' + k + ': ' + JSON.stringify(got[k])
                        + ' want ' + JSON.stringify(want[k]));
                }
            }
        }
    }
});

t('a gap in the selection does not re-point a side chain at the wrong neighbour', () => {
    // A frame is built from the anchor's NEIGHBOURS. Copy a selection with a
    // hole in it and the residue next door in the copy is a different residue
    // from the one the coefficients were measured against, so carrying them
    // over unchanged would rotate the side chain by whatever the two frames
    // differ by - wrong, and wrong silently.
    const d = scFixture();
    const v = scViewer([2]);
    const want = scAtomsOf(d, [2]);
    const selected = [0, 2, 4];             // 1 and 3 left behind
    const copiedCoords = selected.map((i) => d.coords[i]);
    const out = v._remapSidechains(d.sidechains, selected, d.coords, copiedCoords);
    if (!out) throw new Error('no table');
    const copied = {
        coords: copiedCoords,
        position_types: selected.map(() => 'P'),
        chains: selected.map(() => 'A'),
        position_names: selected.map((i) => d.position_names[i]),
        residue_numbers: selected.map((i) => d.residue_numbers[i]),
        sidechains: out,
    };
    const got = scAtomsOf(copied, [1]);
    if (got.length !== want.length) {
        throw new Error('drew ' + got.length + ' of ' + want.length + ' atoms');
    }
    for (let k = 0; k < want.length; k++) {
        for (let c = 0; c < 3; c++) {
            if (!nearly(got[k][c], want[k][c])) {
                throw new Error('atom ' + k + ' moved to ' + JSON.stringify(got[k])
                    + ', want ' + JSON.stringify(want[k]));
            }
        }
    }
});

t('a side chain follows its residue\'s colour until given one of its own', () => {
    const d = scFixture();
    const v = scViewer([2]);
    const out = v._materialiseSidechains(d);
    const first = d.coords.length;              // first appended atom
    // unset: the atom resolves colour through its OWNER, so recolouring the
    // main chain carries its side chains along
    if (v._colorPositionFor(first) !== 2) {
        throw new Error('an unset side-chain atom does not resolve through its residue');
    }
    if (v._sidechainColorOf(first) !== null) {
        throw new Error('an unset side chain claimed a colour of its own');
    }
    // set: keyed by RESIDUE, because atom indices are reissued every time the
    // set changes and a colour stored against one would come back on another
    v.objectsData.obj.sidechainColor = { 2: '#00ff00' };
    const c = v._sidechainColorOf(first);
    if (!c || c.r !== 0 || c.g !== 255 || c.b !== 0) {
        throw new Error('explicit side-chain colour not resolved: ' + JSON.stringify(c));
    }
    // and it must not leak onto the residue itself
    if (v._sidechainColorOf(2) !== null) {
        throw new Error('the residue picked up its side chain\'s colour');
    }
    if (out.coords.length <= first) throw new Error('fixture did not materialise');
});


// ---- HYDROPATHY, AND A SIDE CHAIN THAT CARRIES ITS OWN QUESTION -------------
// A side chain can be coloured apart from the residue it grows out of, which is
// what lets a backbone say pLDDT while the side chains say hydrophobicity - two
// questions on one picture. The storage was here from the day the selection
// panel was written and src/parts/selectpanel.js was the only thing that could
// reach it; setSidechainColor is the verb every shell gets.

t('hydropathy is five buckets by residue name, and grey for what it cannot say', () => {
    const rgb = (hex) => hexToRgb(hex);
    // Kyte & Doolittle, one representative per band. The bands are read out of
    // the shipped table rather than written here, so a change of taste in the
    // colours is not a failure - what is pinned is which BAND each residue
    // lands in, which is the arithmetic.
    const band = (i) => rgb(HYDROPHOBICITY_BANDS[i].hex);
    const cases = [['ILE', 0], ['VAL', 0], ['LEU', 0],   // >= 3.0
        ['PHE', 1], ['CYS', 1], ['MET', 1], ['ALA', 1],  // >= 1.0
        ['GLY', 2], ['THR', 2], ['SER', 2], ['TRP', 2],  // >= -1.0
        ['TYR', 3], ['PRO', 3],                          // >= -3.0
        ['HIS', 4], ['GLU', 4], ['ASP', 4], ['LYS', 4], ['ARG', 4]];
    for (const [res, want] of cases) {
        const got = getHydrophobicityColor(res);
        const w = band(want);
        if (got.r !== w.r || got.g !== w.g || got.b !== w.b) {
            throw new Error(res + ' (' + KYTE_DOOLITTLE[res] + ') came out '
                + JSON.stringify(got) + ', want band ' + want + ' '
                + HYDROPHOBICITY_BANDS[want].label);
        }
    }
    // ...lower case too: a residue name is read off a file and files disagree
    if (getHydrophobicityColor('ile').r !== band(0).r) {
        throw new Error('a lower-case residue name is not recognised');
    }
    // SELENOMETHIONINE IS A METHIONINE. The connectivity table knows MSE, so a
    // structure phased that way draws its side chains - and without its row
    // they would be the one thing on screen coloured grey.
    if (getHydrophobicityColor('MSE').r !== getHydrophobicityColor('MET').r) {
        throw new Error('MSE does not read as the methionine it is');
    }
    // 🔴 AND WHAT THE SCALE DOES NOT NAME IS GREY, NOT NEUTRAL. A nucleotide,
    // a ligand and UNK have no hydropathy; the middle band would say "neither
    // hydrophobic nor hydrophilic", which is an answer, and there is not one.
    for (const nothing of ['UNK', 'HOH', 'HEM', 'DA', '', undefined]) {
        const got = getHydrophobicityColor(nothing);
        if (got.r !== DEFAULT_GREY.r || got.g !== DEFAULT_GREY.g
            || got.b !== DEFAULT_GREY.b) {
            throw new Error(JSON.stringify(nothing) + ' was given a hydropathy'
                + ' colour: ' + JSON.stringify(got));
        }
        if (got.r === band(2).r && got.g === band(2).g && got.b === band(2).b) {
            throw new Error(JSON.stringify(nothing) + ' came back as the'
                + ' NEUTRAL band - "no answer" is not "in the middle"');
        }
    }
});

t('hydrophobicity is a colour mode like any other', () => {
    if (!getAllValidColorModes().includes('hydrophobicity')) {
        throw new Error('hydrophobicity is not a valid colour mode, so'
            + ' setColor and py2Dmol.view(color=...) both reject it');
    }
    // ...and _colorForMode answers for it from the RESIDUE NAME, which is the
    // one thing about a position that does not change from frame to frame.
    const v = new Cls();
    v.positionNames = ['ILE', 'ARG', 'UNK'];
    v.positionTypes = ['P', 'P', 'L'];
    const ile = v._colorForMode(0, 'hydrophobicity');
    const arg = v._colorForMode(1, 'hydrophobicity');
    if (ile.r !== hexToRgb(HYDROPHOBICITY_BANDS[0].hex).r) {
        throw new Error('the mode does not read positionNames: ILE came out '
            + JSON.stringify(ile));
    }
    if (arg.b <= arg.r) {
        throw new Error('arginine did not come out on the hydrophilic end: '
            + JSON.stringify(arg));
    }
});

t('a side chain can follow a colour MODE, resolved when it is drawn', () => {
    // 🔴 THE MAP HOLDS A MODE NAME AS WELL AS A HEX, and resolving it at the
    // moment it was SET would freeze it. Harmless for hydropathy, which is a
    // fact about the residue's identity - and wrong for every other mode:
    // pLDDT is per frame, rainbow follows the chain scale. A mode stored as a
    // mode keeps answering.
    const d = scFixture();
    const v = scViewer([2]);
    v._materialiseSidechains(d);
    const first = d.coords.length;
    v.positionNames = ['ALA', 'ALA', 'ILE', 'ALA', 'ALA', 'ALA'];
    v.positionTypes = new Array(8).fill('P');

    v.objectsData.obj.sidechainColor = { 2: 'hydrophobicity' };
    const got = v._sidechainColorOf(first);
    const want = hexToRgb(HYDROPHOBICITY_BANDS[0].hex);   // ILE, very hydrophobic
    if (!got || got.r !== want.r || got.g !== want.g || got.b !== want.b) {
        throw new Error('a side chain set to a mode came out '
            + JSON.stringify(got) + ' rather than ' + JSON.stringify(want)
            + " - a mode name run through hexToRgb is NaN, which is what the"
            + ' hex-only version of this did');
    }
    // ...and the mode is read against the OWNER, not the appended atom, whose
    // index is reissued every time the set changes and whose name is blank
    if (v._sidechainColorOf(first).r !== want.r) {
        throw new Error('the mode resolved through the atom rather than its'
            + ' residue');
    }
    // A NAMED COLOUR STILL WORKS, and is not mistaken for a mode.
    v.objectsData.obj.sidechainColor = { 2: 'red' };
    const red = v._sidechainColorOf(first);
    if (!red || red.r !== 255 || red.g !== 0 || red.b !== 0) {
        throw new Error('a named side-chain colour came out '
            + JSON.stringify(red));
    }
});

t('an override keeps a mixed bond\'s element half, in EVERY colour mode', () => {
    // 🔴 THE OVERRIDE BRANCH OF _calculatePlddtColors `continue`d STRAIGHT PAST
    // THE HALVES. A bond between a carbon and a heteroatom is drawn as two
    // halves - the carbon end takes the residue's colour, the far end takes
    // its element's - and _calculateSegmentColors reaches that assignment by
    // FALLING THROUGH while the pLDDT copy reaches it by not jumping. It
    // jumped. So any explicit colour on a side chain flattened its mixed bonds
    // to one colour in plddt/deepmind mode and nowhere else: the oxygen lost
    // its red, the nitrogen its blue.
    //
    // Reported against setSidechainColor, which makes it reachable on every
    // side chain at once - but setColor on a residue does the same thing and
    // always did. The mode is the axis, not the verb.
    const v = new Cls();
    // one C-O bond, as the materialiser emits it: [owner CA, atom]
    v.coords = new Array(6).fill([0, 0, 0]);
    v.plddts = [80, 80, 80, 80, 80, 80];
    v.currentObjectName = 'obj';
    v.objectsData = { obj: {} };
    v.sidechainMap = new Map([[4, { owner: 1, el: 'C' }], [5, { owner: 1, el: 'O' }]]);
    v.segmentIndices = [{ idx1: 4, idx2: 5, origIndex: 4, type: 'L' }];
    v._getEffectiveColorMode = () => 'plddt';
    const RED = { r: 255, g: 0, b: 255 };

    // ...with nothing overridden, the halves are there
    v.getColorOverride = () => null;
    const plain = v._calculatePlddtColors();
    if (!plain.halves[0]) {
        throw new Error('the fixture produces no halves at all, so the check'
            + ' below would pass against anything');
    }
    // ...and with one, they must still be there
    v.getColorOverride = () => RED;
    const over = v._calculatePlddtColors();
    const h = over.halves[0];
    if (!h) {
        throw new Error('an override dropped the bond\'s halves - the'
            + ' heteroatom end loses its element colour, and only in'
            + ' plddt/deepmind mode');
    }
    const O = Cls.ELEMENT_COLORS.O;
    if (h.b.r !== O.r || h.b.g !== O.g || h.b.b !== O.b) {
        throw new Error('the oxygen half came out ' + JSON.stringify(h.b)
            + ' rather than the element table\'s ' + JSON.stringify(O));
    }
    // ...and the carbon half takes the override, which is the whole point of
    // an override: it is the colour of the atom with no element of its own.
    if (h.a.r !== RED.r || h.a.g !== RED.g || h.a.b !== RED.b) {
        throw new Error('the carbon half came out ' + JSON.stringify(h.a)
            + ' rather than the override');
    }
    // ...and the two paths AGREE. That is the actual rule: one of them
    // reaching its halves line by falling through and the other by jumping is
    // how they came to differ in the first place.
    v.getAtomColor = () => RED;
    v.colorMode = 'chain';
    const seg = v._calculateSegmentColors('chain');
    const hs = seg.halves && seg.halves[0];
    if (!hs || hs.b.r !== O.r || hs.b.g !== O.g || hs.b.b !== O.b) {
        throw new Error('the two colour paths disagree about a mixed bond: '
            + JSON.stringify(hs) + ' against ' + JSON.stringify(h));
    }
});

t('setSidechainColor is the verb, and it writes in the object\'s numbering', () => {
    const v = new Cls();
    v.coords = new Array(6).fill([0, 0, 0]);
    v.currentObjectName = 'obj';
    v.objectsData = { obj: {} };
    v.positionNames = ['ALA', 'ALA', 'ILE', 'ALA', 'ALA', 'ALA'];
    v.render = () => { v.rendered = (v.rendered || 0) + 1; };

    v.setSidechainColor('#ff0000', [2, 3]);
    if (JSON.stringify(v.objectsData.obj.sidechainColor)
        !== JSON.stringify({ 2: '#ff0000', 3: '#ff0000' })) {
        throw new Error('wrote ' + JSON.stringify(v.objectsData.obj.sidechainColor));
    }
    // A REPAINT is asked for - the colours are cached behind these two flags
    // and setting the field alone leaves the picture exactly as it was.
    if (!v.colorsNeedUpdate || !v.plddtColorsNeedUpdate || !v.rendered) {
        throw new Error('the colour caches were not invalidated, so the map'
            + ' changed and the drawing did not');
    }
    // A MODE IS STORED AS ITSELF, not resolved into hexes here.
    v.setSidechainColor('hydrophobicity');
    const all = v.objectsData.obj.sidechainColor;
    if (Object.keys(all).length !== 6 || all[2] !== 'hydrophobicity') {
        throw new Error('a bare mode did not reach every residue as a mode: '
            + JSON.stringify(all));
    }
    // NULL CLEARS, and clearing is not the same as any colour: unset means
    // follow the residue, which is the state this has to be able to get back to.
    v.setSidechainColor(null, [2]);
    if (v.objectsData.obj.sidechainColor[2] !== undefined) {
        throw new Error('null did not clear position 2');
    }
    v.setSidechainColor(null);
    if (v.objectsData.obj.sidechainColor !== null) {
        throw new Error('clearing everything left ' + JSON.stringify(
            v.objectsData.obj.sidechainColor) + ' rather than null - an empty'
            + ' map is not the same as no map to the code that reads it');
    }
    // ...AND A NAME IT DOES NOT KNOW THROWS. Storing it would draw the side
    // chain grey and leave the reader looking for the bug in their structure.
    let threw = false;
    try { v.setSidechainColor('hydrophobicty'); } catch (e) { threw = true; }
    if (!threw) throw new Error('a misspelled mode was accepted');
    let threw2 = false;
    try { v.setSidechainColor(42); } catch (e) { threw2 = true; }
    if (!threw2) throw new Error('a number was accepted as a colour');
});


};

if (require.main === module) {
    module.exports();
    const { pass, fail } = require('../lib/lifted.js').getCounts();
    console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
    process.exit(fail ? 1 : 0);
}
