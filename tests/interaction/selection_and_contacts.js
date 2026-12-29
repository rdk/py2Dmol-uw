// Interaction suite: selection_and_contacts
'use strict';

const { fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls, mkCtx, mkCanvas, mk, t, eq } = require('../lib/lifted.js');
const loadMockGL = require('../lib/mock_gl.js');
const { cost, scFixture, scViewer, appSrc, panelBody, SEL_HOST, pairNode, panelRun, nearly, haloCtx, haloViewer, haloEdges, clipViewer, contactBody, contactApi, baseViewer, mergeViewer, shownViewer, mergedViewer } = require('../lib/interaction_helpers.js');

module.exports = function run() {
// PARTS OF THE CLASS THAT LIVE IN SIBLING FILES.
//
// A coherent block of methods - the shadow pass, and more to come - is its own
// file, pushed onto window.py2dmolMolParts and installed on the prototype by
// installMolParts. The class cannot simply be split in two, because it is
// declared inside initializePy2DmolViewer and a sibling file at module scope
// cannot reach into a closure.
//
// Both failure modes here are silent ones, which is why they are tested rather
// than commented: a method that never arrives reads as "undefined is not a
// function" somewhere deep in a frame, and a duplicate reads as one of two
// implementations mysteriously not running.
{
    const installMolParts = new Function(
        L.topFunction('installMolParts') + '; return installMolParts;')();

    t('a part installs its methods onto the class', () => {
        const saved = global.window.py2dmolMolParts;
        try {
            class C {}
            global.window.py2dmolMolParts = [{ name: 'p', proto: { alpha() { return 1; } } }];
            installMolParts(C);
            eq(typeof C.prototype.alpha, 'function', 'the method arrived');
            eq(new C().alpha(), 1, '...and it is the one that was pushed');
        } finally { global.window.py2dmolMolParts = saved; }
    });

    t('a static keeps being a getter, rather than being read once', () => {
        // Object.assign would INVOKE the getter and copy its value, turning
        // `static get ELEMENT_COLORS()` from a fresh table per access into one
        // shared mutable object. Nothing mutates it today, which is exactly
        // why the change would go unnoticed.
        const saved = global.window.py2dmolMolParts;
        try {
            class C {}
            global.window.py2dmolMolParts = [{ name: 'p',
                statics: { get TABLE() { return { a: 1 }; } } }];
            installMolParts(C);
            eq(C.TABLE.a, 1, 'the static reads');
            eq(C.TABLE === C.TABLE, false, 'a fresh object per access, not one shared table');
        } finally { global.window.py2dmolMolParts = saved; }
    });

    t('two parts defining the same method is an error, not last-one-wins', () => {
        const saved = global.window.py2dmolMolParts;
        try {
            class C {}
            global.window.py2dmolMolParts = [
                { name: 'first', proto: { same() { return 1; } } },
                { name: 'second', proto: { same() { return 2; } } }];
            let threw = '';
            try { installMolParts(C); } catch (e) { threw = e.message; }
            eq(/first/.test(threw) && /second/.test(threw), true,
                'the clash names both parts: ' + (threw || '(it did not throw)'));
        } finally { global.window.py2dmolMolParts = saved; }
    });

    t('a part arriving after the first viewer is refused, loudly', () => {
        // The notebook PREPENDS its scripts, so its document order is the
        // reverse of the order viewer.py reads them - the easiest way to get a
        // part loading too late, and the least visible.
        const saved = global.window.py2dmolMolParts;
        try {
            class C {}
            const parts = [];
            global.window.py2dmolMolParts = parts;
            installMolParts(C);
            let threw = '';
            try { parts.push({ name: 'late' }); } catch (e) { threw = e.message; }
            eq(/late/.test(threw), true,
                'a late part was accepted and would never be installed: '
                + (threw || '(it did not throw)'));
        } finally { global.window.py2dmolMolParts = saved; }
    });

    t('the shadow part is a real part, and the renderer no longer holds it', () => {
        const shadow = fs.readFileSync(
            'src/parts/shadow.js', 'utf8');
        eq(/py2dmolMolParts/.test(shadow), true, 'the shadow file registers itself');
        for (const m of ['_shadowPairExcluded', '_calculateShadowTint',
            '_calculateFrameShadows', '_calculateShadowsExhaustive',
            '_calculateShadowsWithGrid']) {
            eq(shadow.includes('\n        ' + m + '('), true, m + ' is in the part');
        }
        const mol = fs.readFileSync('src/core/mol.js', 'utf8');
        eq(/\n        _calculateShadowsWithGrid\(/.test(mol), false,
            'the shadow methods are in BOTH files - the move left a copy behind');
    });
}

t('a metal has a colour and a size of its own', () => {
    // A LONE ION USED TO TAKE WHATEVER THE LIGAND PALETTE HANDED IT - a zinc
    // came out orange in one chain and green in the next - and was drawn at
    // 0.6 A whatever it was, the 'L' segment baseline, thinner than the bonds
    // around it. Both are element facts and both now come from a table.
    // ...lifted rather than found with indexOf. A bare search matched the
    // PHRASE "static get ELEMENT_COLORS()" written in a comment above the
    // class, then sliced forward to the next eight-space brace and scored a
    // stretch of code with no zinc in it.
    const tbl = L.staticGet('ELEMENT_COLORS');
    // PyMOL's own values (layer1/Color.cpp, floats x 255), so the drawing
    // agrees with the viewer everyone reads structures in
    for (const [el, rgb] of [['ZN', [125, 128, 176]], ['FE', [224, 102, 51]],
        ['MG', [138, 255, 0]], ['CA', [61, 255, 0]], ['NA', [171, 92, 242]],
        ['MN', [156, 122, 199]], ['CU', [200, 128, 51]]]) {
        const m = new RegExp(el + ':\\s*\\{\\s*r:\\s*(\\d+),\\s*g:\\s*(\\d+),\\s*b:\\s*(\\d+)').exec(tbl);
        if (!m) throw new Error(`${el} has no colour, so it falls back to whatever`
            + ' colour its position had - which says nothing about what it is');
        const got = [+m[1], +m[2], +m[3]];
        if (got.join() !== rgb.join()) {
            throw new Error(`${el} is ${got} and PyMOL's is ${rgb}`);
        }
    }
    // CARBON MUST STAY OUT: a null sends the atom to its residue's colour, so a
    // coloured side chain keeps its colour with only heteroatoms standing out.
    if (/\n\s*C:\s*\{/.test(tbl)) {
        throw new Error('carbon has an element colour, so every ligand is now grey');
    }
    // ...and the size, shared with core/mol.js so the click target and the
    // selection band are the circle that is actually drawn
    const sandbox = {
        window: { addEventListener() {}, dispatchEvent() {} },
        document: { createElement: () => ({ getContext: () => null }) },
        console, performance: { now: () => Date.now() }, Event: function () {},
    };
    sandbox.window.window = sandbox.window;
    require('vm').createContext(sandbox);
    require('vm').runInContext(
        L.cartoon,
        sandbox, { filename: 'cartoon' });
    const rad = sandbox.window.py2dmolCartoon.loneAtomRadiusA;
    if (!rad) throw new Error('loneAtomRadiusA is not exported, so core/mol.js'
        + ' cannot size a click target from the same number that drew the ball');
    // ZINC IS SMALLER THAN CARBON. It reads as wrong and it is right; anyone
    // "fixing" it should fail here. True of both radii this ever used - vdW
    // 1.39 against 1.70, ionic 0.74 against 1.70 - because it is a fact about
    // the elements rather than about the table.
    if (!(rad('ZN') < rad('C'))) throw new Error('a zinc is drawn bigger than a carbon');
    if (!(rad('K') > rad('NA') && rad('NA') > rad('ZN'))) {
        throw new Error('the element order is wrong: K > Na > Zn');
    }

    // ...AND THE NUMBERS ARE PYMOL'S, from its ElementTable. Not a principle -
    // a reference. The published vdW sets disagree above argon and the choice
    // between them is arbitrary, so the one that matters is the one people have
    // on screen beside this. Two rounds of "the calcium is the wrong size" were
    // both the distance from this column: Alvarez's 2.31 too big, an ionic 1.00
    // too small.
    const PYMOL_VDW = {
        H: 1.20, C: 1.70, N: 1.55, O: 1.52, F: 1.47, NA: 2.27, MG: 1.73,
        AL: 2.00, P: 1.80, S: 1.80, CL: 1.75, K: 2.75, CA: 1.80, MN: 1.73,
        FE: 1.80, CU: 1.40, ZN: 1.39, SE: 1.90, BR: 1.85, SR: 1.80, I: 1.98,
        AU: 1.66, HG: 1.55, PB: 2.02,
    };
    for (const [el, want] of Object.entries(PYMOL_VDW)) {
        if (Math.abs(rad(el) - want) > 1e-9) {
            throw new Error(`${el} is drawn at ${rad(el)} A and PyMOL uses`
                + ` ${want} - these are meant to be the same table`);
        }
    }
    // ...INCLUDING ITS DEFAULT, which is 1.80 and not carbon's: an element the
    // table does not reach is far more likely to be a heavy atom than a light
    // one, and 1.70 made every one of them a carbon.
    if (rad('XX') !== 1.80) {
        throw new Error(`an unknown element is drawn at ${rad('XX')} A, and`
            + " PyMOL's default is 1.80");
    }
    if (!L.src.includes('loneAtomRadiusA')) {
        throw new Error('core/mol.js sizes lone atoms from something else again');
    }
});

t('the tube follows the view centre, so Orient goes where it says', () => {
    // ORIENT MOVES THE VIEW CENTRE onto the selection. The tube's instance data
    // is model space with the COORDINATE MEAN subtracted and is deliberately
    // view-independent - turning the model does not change a byte of it - so a
    // centre that moves has to reach the shader as a uniform. It did not: the
    // faces and the ink programs both had uShift and the tube program had no
    // such thing, so it went on drawing about the mean. Measured on 1UBQ,
    // orienting on residue 9 put the 2D drawing's ink centroid at (217, 434)
    // and left the GPU's at (299, 278) - the whole structure still sitting in
    // the middle of the canvas, which is what "Orient moves it somewhere else"
    // looks like from the outside.
    const gpu = fs.readFileSync('src/cartoon/paintgl_shaders.js', 'utf8');
    const at = gpu.indexOf('const VSTUBE');
    const vs = gpu.slice(at, gpu.indexOf('`;', at));
    if (!/uniform vec3 uShift/.test(vs)) {
        throw new Error('the tube shader takes no view shift, so Orient cannot move it');
    }
    // BOTH ENDS. One of the two carrying it would shear every segment.
    if (!/uRot \* \(aP0 \+ uShift\)/.test(vs) || !/uRot \* \(aP1 \+ uShift\)/.test(vs)) {
        throw new Error('the shift is not applied to both ends of the capsule');
    }
    // ...and a live mock-GL tube draw shifts uShift and uZRange when viewerState.center moves (TEST-5).
    const H = loadMockGL();
    const segs = H.bbSegs(0, 5);
    const r = H.mkRenderer(H.helix(6), segs);
    const S = {
        order: Int32Array.from(segs.map((_, i) => i)),
        count: segs.length,
        segments: segs,
        segData: null,
        colors: segs.map(() => ({ r: 90, g: 150, b: 220 })),
        outlineWidthPx: 0,
        compose: null,
        object: r.objectsData.obj,
    };
    H.log.length = 0;
    if (!H.G.renderTube(r, r.ctx, 400, 300, S)) throw new Error('tube render failed');
    const lastU = (op, name) => {
        for (let i = H.log.length - 1; i >= 0; i--) {
            const e = H.log[i];
            if (e[0] === op && e[1] && e[1].name === name) return e.slice(2);
        }
        return null;
    };
    const sh0 = lastU('uniform3f', 'uShift');
    const zr0 = lastU('uniform2f', 'uZRange');
    if (!sh0 || !zr0) throw new Error('uShift or uZRange was not uploaded on tube draw');
    r.viewerState.center = { x: 10, y: -5, z: 3 };
    H.log.length = 0;
    if (!H.G.renderTube(r, r.ctx, 400, 300, S)) throw new Error('shifted tube render failed');
    const sh1 = lastU('uniform3f', 'uShift');
    const zr1 = lastU('uniform2f', 'uZRange');
    if (!sh1 || Math.abs((sh1[0] - sh0[0]) + 10) > 1e-4
        || Math.abs((sh1[1] - sh0[1]) - 5) > 1e-4
        || Math.abs((sh1[2] - sh0[2]) + 3) > 1e-4) {
        throw new Error('uShift did not follow moved viewerState.center: ' + JSON.stringify([sh0, sh1]));
    }
    if (!zr1 || Math.abs((zr1[0] - zr0[0]) - (sh1[2] - sh0[2])) > 1e-4) {
        throw new Error('uZRange did not follow tube shift: ' + JSON.stringify([zr0, zr1]));
    }
    H.G.releaseOwner(r);
});

t('one segment owns the ball at a joint, and both paint it', () => {
    // TWO TUBES MEETING AT AN ATOM overlap in a lens, and a depth buffer picks
    // between their surfaces per pixel. The surfaces cross right there, so the
    // pick flips inside the lens and the seam between two differently coloured
    // segments is a hard diagonal - on a three-atom chain, two bonds that
    // appear to cross in the middle.
    //
    // ARBITRATING IT BY DEPTH DOES NOT WORK, and this test exists because it
    // was tried twice. Cutting the unowned side out exposed the joint cap's
    // rim, which is hidden precisely BY both fills being there (see uCapZ);
    // pushing the unowned side back needs to know which end's ball a fragment
    // is in, and a segment pointing at the camera projects both of its ends
    // into the same disc, so the diagonal came back at those angles.
    //
    // Nothing needs to win: both segments paint the ball in the OWNER's
    // colour, decided on the CPU, so the depth buffer's choice stops being
    // visible. The geometry is untouched.
    const gpu = fs.readFileSync('src/cartoon/paintgl_shaders.js', 'utf8');
    const at = gpu.indexOf('const FSTUBE');
    const fsrc = gpu.slice(at, gpu.indexOf('`;', at));
    if (!/col = vJColA/.test(fsrc) || !/col = vJColB/.test(fsrc)) {
        throw new Error('the ball at a joint no longer takes the owner colour');
    }
    // THE FILL MUST NOT TOUCH DEPTH. Every depth trick tried here broke
    // something else; the whole point of the colour is that it does not.
    const fill = fsrc.slice(fsrc.indexOf('bool skirt ='));
    const zTweak = /zSurf\s*[-+]=/.exec(fill);
    if (zTweak) {
        throw new Error('the joint is being settled by depth again (' + zTweak[0]
            + ') - that is what exposed the cap rim and failed end-on');
    }
    // ...and a live mock-GL draw packs the owner's colour into both touching segments' aJCol slots (TEST-5).
    const H = loadMockGL();
    const coords = [{ x: 0, y: 0, z: 0 }, { x: 3.8, y: 0, z: 0 }, { x: 7.6, y: 0, z: 0 }];
    const segs = [{ type: 'P', idx1: 0, idx2: 1 }, { type: 'P', idx1: 1, idx2: 2 }];
    const r = H.mkRenderer(coords, segs);
    const S = {
        order: Int32Array.from([0, 1]),
        count: 2,
        segments: segs,
        segData: null,
        colors: [{ r: 220, g: 30, b: 30 }, { r: 30, g: 30, b: 220 }],
        outlineWidthPx: 0,
        compose: null,
        object: r.objectsData.obj,
    };
    H.log.length = 0;
    if (!H.G.renderTube(r, r.ctx, 320, 240, S)) throw new Error('joint tube render failed');
    const instUpload = H.log.find((e) => e[0] === 'bufferData' && e[2] && e[2].ta === 'Float32Array' && e[2].len >= 36);
    if (!instUpload) throw new Error('tube instance buffer upload not captured');
    const d = instUpload[2].head;
    if (!(d[14] > 0 && d[18 + 13] > 0) || Math.abs(d[14] - d[18 + 13]) > 1e-6) {
        throw new Error('touching segments did not share owner joint colour at atom 1: ' + JSON.stringify([d[14], d[18 + 13]]));
    }
    H.G.releaseOwner(r);
});

t('a lone atom reaches the GPU, as a disc', () => {
    // METALS WENT MISSING IN GPU MODE. A lone atom - an ion, most often - is a
    // zero-length segment, drawn by the 2D pass as a shaded circle. The GPU
    // translator had no branch for it, so it fell through to the skip list and
    // every ion in the structure was absent from the frame: measured on 1EHZ,
    // {dot: 9}, six magnesiums and three manganeses; on 1TF6, all six zincs.
    const sandbox = {
        window: { addEventListener() {}, dispatchEvent() {} },
        document: { createElement: () => ({ getContext: () => null }) },
        console, performance: { now: () => Date.now() }, Event: function () {},
    };
    sandbox.window.window = sandbox.window;
    require('vm').createContext(sandbox);
    require('vm').runInContext(
        fs.readFileSync('src/cartoon/paintgl_shaders.js', 'utf8'),
        sandbox, { filename: 'gpu_shaders' });
    require('vm').runInContext(
        fs.readFileSync('src/cartoon/paintgl_pack.js', 'utf8'),
        sandbox, { filename: 'gpu_pack' });
    require('vm').runInContext(
        fs.readFileSync('src/cartoon/paintgl_mesh_rib.js', 'utf8'),
        sandbox, { filename: 'gpu_mesh_rib' });
    require('vm').runInContext(
        fs.readFileSync('src/cartoon/paintgl_mesh.js', 'utf8'),
        sandbox, { filename: 'gpu_mesh' });
    require('vm').runInContext(
        fs.readFileSync('src/cartoon/paintgl_direct.js', 'utf8'),
        sandbox, { filename: 'gpu_direct' });
    require('vm').runInContext(
        fs.readFileSync('src/cartoon/paintgl_debug.js', 'utf8'),
        sandbox, { filename: 'gpu_debug' });
    require('vm').runInContext(
        fs.readFileSync('src/cartoon/paintgl_stations.js', 'utf8'),
        sandbox, { filename: 'gpu_stations' });
    require('vm').runInContext(
        fs.readFileSync('src/cartoon/paintgl_tube.js', 'utf8'),
        sandbox, { filename: 'gpu_tube' });
    require('vm').runInContext(
        readPaintGL(),
        sandbox, { filename: 'gpu' });
    const G = sandbox.window.py2dmolCartoonGPU;
    if (!G || !G.facesOf) throw new Error('the GPU module did not load');
    const R = 12;
    const out = G.facesOf([{ kind: 'dot', pA: [100, 120, 5, 1], x1: 100, y1: 120,
        z: 5, r: R, rA: 1.39, c: { r: 1, g: 2, b: 3 }, ci: 4, gs0: 7 }], undefined);
    if (out.skipped) throw new Error('the GPU still skips a lone atom');
    if (out.faces.length !== 1) {
        throw new Error(`a lone atom should be ONE quad, got ${out.faces.length}`
            + ' - a tessellated ball is the wrong drawing and ~50x the faces');
    }
    const f = out.faces[0];
    // the shader billboards it and solves the circle, so it must be told to do
    // both: shade it as a ball (unlit = do not shade it as a quad), and keep
    // the square's own edges out of the outline
    for (const k of ['disc', 'unlit', 'noInk']) {
        if (!f[k]) throw new Error(`the disc face is missing ${k}`);
    }
    // THE SQUARE CARRIES THE RADIUS AS ITS HALF-DIAGONAL, which is the only
    // thing the vertex shader reads off it. Getting this wrong scales every
    // ion in the picture and nothing says so.
    const ctr = [0, 1, 2].map((j) => f.q.reduce((a, q) => a + q[j], 0) / 4);
    const half = Math.hypot(f.q[0][0] - ctr[0], f.q[0][1] - ctr[1]) * Math.SQRT1_2;
    if (Math.abs(half - R) > 1e-6) {
        throw new Error(`the disc quad's half-diagonal is ${half}, not the radius ${R}`);
    }
});

t('every varying the shared fragment shader reads is written by BOTH vertex shaders', () => {
    // ONE FRAGMENT SHADER, TWO PROGRAMS. FS is linked against the flat VS and
    // against VS3D, and a varying it reads that one of them does not write is
    // not a warning - it fails the LINK. Both programs are built inside one try
    // block, so the whole GPU path then falls back to the 2D one with a single
    // console line, and the picture still looks almost right: it took a run
    // where GPU and 2D came back pixel-identical to notice.
    const src = fs.readFileSync('src/cartoon/paintgl_shaders.js', 'utf8');
    const lit = (name) => {
        const at = src.indexOf('const ' + name + ' = `');
        if (at < 0) throw new Error('no shader called ' + name);
        const from = src.indexOf('`', at) + 1;
        return src.slice(from, src.indexOf('`;', from));
    };
    const sb = { window: {} };
    sb.window.window = sb.window;
    vm.createContext(sb);
    vm.runInContext(src, sb, { filename: 'paintgl_shaders.js' });
    const fsSrc = sb.window.py2dmolCartoonShaders.FS;
    const vs = lit('VS'); const vs3d = lit('VS3D');
    const want = [...fsSrc.matchAll(/\bin\s+(float|vec2|vec3|vec4)\s+(v\w+)/g)];
    if (want.length < 3) throw new Error('found no varyings to check - regex stale');
    for (const [, type, name] of want) {
        for (const [tag, body] of [['VS', vs], ['VS3D', vs3d]]) {
            if (!new RegExp('\\bout\\s+' + type + '\\s+' + name + '\\b').test(body)) {
                throw new Error(`FS reads ${type} ${name} and ${tag} never declares it`
                    + ' - the program will not link and the GPU path dies silently');
            }
        }
    }
});

t('a cut duplex is smoothed exactly as the uncut one was', () => {
    // THE ENDS. Build an ideal B-DNA C4' helix, smooth it, then CUT it in the
    // middle and smooth the piece: every surviving residue must move where it
    // moved before. It is the one case with a known answer, and it catches the
    // failure that pinning the ends looks innocent enough to hide.
    //
    // Pinning does not strand the terminal residue - on this helix the whole
    // displacement is 0.071 A - it DRAGS THE NEIGHBOUR, which has one fixed
    // point to average against and travels 0.441 A, six times too far, landing
    // 0.382 A off the helix. So the last turn of every duplex was pulled off
    // its own axis, which is what "the ends are not smoothed like the middle"
    // looks like from the outside.
    const src = L.cartoon;
    const sandbox = {
        window: { addEventListener() {}, dispatchEvent() {} },
        document: { createElement: () => ({ getContext: () => null }) },
        console, performance: { now: () => Date.now() }, Event: function () {},
    };
    sandbox.window.window = sandbox.window;
    require('vm').createContext(sandbox);
    require('vm').runInContext(src, sandbox, { filename: 'cartoon' });
    const api = sandbox.window.py2dmolCartoon;
    if (!api || !api.smoothNucleicTrace) {
        throw new Error('smoothNucleicTrace is not exported, so nothing can test it');
    }
    const R = 9.0; const RISE = 3.38; const TW = 36 * Math.PI / 180;   // B-DNA
    const N = 24; const CUT = 12;
    const ideal = [];
    for (let i = 0; i < N; i++) {
        ideal.push({ x: R * Math.cos(i * TW), y: R * Math.sin(i * TW), z: i * RISE });
    }
    const run = (pts) => api.smoothNucleicTrace(pts, pts.length,
        new Array(pts.length).fill('D'), [[0, pts.length - 1]], null);
    const whole = run(ideal);
    const piece = run(ideal.slice(0, CUT));
    // the filter must actually be doing something, or this passes vacuously
    const moved = Math.hypot(whole[6].x - ideal[6].x, whole[6].y - ideal[6].y,
        whole[6].z - ideal[6].z);
    if (!(moved > 1e-3)) throw new Error('the smoothing moved nothing at all');
    for (let i = 0; i < CUT; i++) {
        const d = Math.hypot(piece[i].x - whole[i].x, piece[i].y - whole[i].y,
            piece[i].z - whole[i].z);
        // 0.01 A is a twentieth of what pinning costs the neighbour and well
        // above the arithmetic
        if (d > 0.01) {
            throw new Error(`cutting the helix moved residue ${i} by ${d.toFixed(3)} A`
                + ' - the run ends are not getting the displacement they would'
                + ' have had (pinning them costs the NEIGHBOUR 0.382 A)');
        }
    }
});

t('hiding a base rebuilds the GPU mesh, because a plate is geometry', () => {
    // A base plate is built from the ribbon frame, not from a position, so
    // hiding one moves NOTHING else the signature was watching - not the
    // coordinate count, not the segment list, not the visibility mask. The
    // mesh was reused and the GPU went on drawing the plate: measured on 1BNA,
    // 64,454 drawn pixels with the bases hidden and 64,454 with them shown,
    // against the 2D pass's 50,030.
    const gpu = readPaintGL();
    const at = gpu.indexOf('function signatureOf(');
    const sig = gpu.slice(at, gpu.indexOf('\n}', at));
    // ...named through mergedObjectSet, because several objects can be on
    // screen and each carries its own set in its own numbering
    // (what an absent set means is the field's own business now - see
    // OBJECT_STATE - so the caller names the field and nothing else)
    if (!/mergedObjectSet\('bases'\)/.test(sig) || !/setKeyOf\(b\)/.test(sig)) {
        throw new Error('the mesh signature does not name the base set');
    }
    if (!/cartoonBasePlates === false \? 'noplates'/.test(sig)) {
        throw new Error('the plates switch is not in the signature either');
    }
    // ...and the 2D pass is what it has to agree with
    const cart = L.cartoon;
    if (!/const baseShown = \(res\) => !baseSet \|\| baseSet\.has\(res\)/.test(cart)) {
        throw new Error('the 2D pass no longer decides plates per residue');
    }
    // SWITCHING ELEMENTS OFF IS GEOMETRY TOO, for the reason the halves term
    // in the same signature gives: a bond whose ends differ is CUT at its
    // midpoint when the mesh is captured. The halves term is a LENGTH, and the
    // array keeps its length whatever is in it, so it cannot see the uncut.
    if (!/mergedObjectSet\('elements'\)/.test(sig) || !/setKeyOf\(e\)/.test(sig)) {
        throw new Error('the mesh signature does not name the element set, so'
            + ' switching element colours off leaves the cut mesh on screen');
    }
    // 🔴 BY CONTENT, AND NOT BY IDENTITY EVER AGAIN. These two and the hidden
    // backbone were keyed on idOf(), a stable integer per object, which answers
    // "is this the same Set" - and the app builds a NEW Set with the same
    // members whenever the drawn set changes, so an identical picture read as a
    // different one and threw the spare mesh away. Measured on two objects,
    // hiding one and showing it again: 0 rebuilds bare, 1 with a hidden
    // backbone in play (tests/rebuild_returns.py). idOf is gone; this is what
    // stops it coming back, here rather than in a comment, because the comment
    // on the element term said "by identity, like the visibility mask" for a
    // long time after the mask had been moved off identity for this reason.
    if (/idOf\(/.test(sig)) {
        throw new Error('the mesh signature is keying a set by IDENTITY again -'
            + ' use setKeyOf, which asks what is in it');
    }
});

t('the backbone hides per selection, and the side chains keep their CA', () => {
    // Hiding a RESIDUE takes its side chain with it. This is the other cut:
    // the fold goes and the side chains stay, which is how you look at a
    // binding site without the backbone in front of it. Per residue and per
    // object, beside `sidechains` and `bases` - a global switch was the first
    // shape of this and it is not what anyone wants to reach for.
    const v = clipViewer([[0, 0, 0], [3, 0, 0], [6, 0, 0]]);
    v.objectsData = { obj: {} };
    v.currentObjectName = 'obj';
    if (v.backboneHiddenSet()) throw new Error('something starts hidden');
    if (!v.setBackboneHiddenFor([1], true)) throw new Error('hiding changed nothing');
    if (!v.backboneHiddenAt(1) || v.backboneHiddenAt(0)) {
        throw new Error('the wrong residues are hidden');
    }
    if (v.setBackboneHiddenFor([1], true)) {
        throw new Error('hiding what is already hidden asks for a redraw');
    }
    // 🔴 A NEW SET EACH TIME, AND THE REASON CHANGED WITHOUT THE REQUIREMENT.
    // It used to be that the signature compared these by identity, so editing
    // one in place was invisible. The signature asks what is IN the set now -
    // but setKeyOf caches its digest against the Set object in a WeakMap, so a
    // set mutated in place hands back the digest it had before. Same rule, and
    // it matters just as much: assign, never edit.
    const first = v.objectsData.obj.hiddenBackbone;
    v.setBackboneHiddenFor([2], true);
    if (v.objectsData.obj.hiddenBackbone === first) {
        throw new Error('the set is edited in place, so the GPU will not rebuild');
    }
    v.setBackboneHiddenFor([1, 2], false);
    if (v.backboneHiddenSet()) throw new Error('showing again left the set behind');

    // WHAT COUNTS AS SIDE CHAIN. One endpoint in the map is enough - that is
    // what keeps the CA-CB bond, whose CA is a base position - and a contact
    // is an annotation, not backbone.
    v.sidechainMap = new Map([[7, { owner: 1 }], [8, { owner: 1 }]]);
    if (!v._isSidechainSegment({ idx1: 1, idx2: 7 })) {
        throw new Error('the CA-CB bond reads as backbone, so a hidden backbone '
            + 'cuts the side chain off the residue it belongs to');
    }
    if (!v._isSidechainSegment({ idx1: 7, idx2: 8 })) throw new Error('an atom-atom bond is not side chain');
    if (v._isSidechainSegment({ idx1: 0, idx2: 1 })) throw new Error('a backbone segment counts as side chain');
    if (!v._isSidechainSegment({ type: 'C', idx1: 0, idx2: 2 })) {
        throw new Error('a contact is being treated as backbone');
    }

    // every draw path asks it, on BOTH endpoints - so the cut lands at the
    // edge of the selection rather than a residue short of it
    const mol = L.src;
    const gpu = readPaintGL();
    const cart = L.cartoon;
    if (!/bbHidden\.has\(segInfo\.idx1\) && bbHidden\.has\(segInfo\.idx2\)/.test(mol)) {
        throw new Error('the 2D tube path draws the backbone regardless');
    }
    if (!/noBB\.has\(s\.idx1\) && noBB\.has\(s\.idx2\)/.test(mol)) {
        throw new Error('the GPU tube path ignores the switch');
    }
    if (!/const bbHide = renderer\.backboneHiddenSet/.test(cart)
        || !/isBackbonePrim\(g\.kind\) && bbHide\.has\(resOf\(g\)\)/.test(cart)) {
        throw new Error('the 2D cartoon draws the backbone regardless');
    }
    // Behavioral check: hiding the entire backbone suppresses both fills and 2D outline ink.
    const renderBBCounts = (hideSet) => {
        const coords = [];
        for (let i = 0; i < 12; i++) {
            const th = i * 100 * Math.PI / 180;
            coords.push({ x: 2.3 * Math.cos(th), y: 2.3 * Math.sin(th), z: 1.5 * i });
        }
        const segs = [];
        for (let i = 0; i < 11; i++) segs.push({ type: 'P', idx1: i, idx2: i + 1 });
        let fills = 0, strokes = 0;
        const ctx = {
            canvas: { width: 400, height: 400 }, lineWidth: 1, lineJoin: 'round', lineCap: 'butt',
            miterLimit: 10, globalAlpha: 1, globalCompositeOperation: 'source-over',
            fillStyle: '#000', strokeStyle: '#000',
            beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {},
            fill() { fills++; }, stroke() { strokes++; },
            createLinearGradient() { return { addColorStop() {} }; },
        };
        const r = {
            coords, rotatedCoords: coords, segmentIndices: segs,
            positionTypes: new Array(12).fill('P'), positionNames: new Array(12).fill('ALA'),
            _viewportScale: () => 8, _viewHalfSpan: () => 30,
            viewerState: { extent: 30, zoom: 1, ortho: 1, focalLength: 100 },
            objectsData: { obj: { maxExtent: 30 } }, currentObjectName: 'obj', currentFrame: 0,
            lineWidth: 3.0, visibilityMask: null, outlineMode: 'on', relativeOutlineWidth: 3,
            shadowEnabled: false, cartoonShade: 0, colorMode: 'chain',
            screenFrameId: 0, screenX: new Float64Array(12), screenY: new Float64Array(12),
            screenRadius: new Float64Array(12), screenValid: new Uint8Array(12),
            _calculateSegmentWidthMultiplier: () => 1,
            backboneHiddenSet: () => hideSet,
        };
        global.window.py2dmolCartoon.render(r, ctx, 400, 400, segs.map(() => ({ r: 100, g: 140, b: 220 })));
        return { fills, strokes };
    };
    const bbShown = renderBBCounts(null);
    const bbHidden = renderBBCounts(new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
    if (!(bbShown.fills > 0 && bbShown.strokes > 0)) {
        throw new Error('baseline helix rendered no fills or outline ink');
    }
    if (bbHidden.fills !== 0 || bbHidden.strokes !== 0) {
        throw new Error(`hiding backbone left fills=${bbHidden.fills}, strokes=${bbHidden.strokes}`);
    }
    // the GPU cartoon needs no shader for it - the capture takes what the 2D
    // pass builds - but the signature has to notice
    // ...and it says so ONCE, in the half of the key both paths share: the
    // cartoon's own copy read `hiddenBackbone` off the CURRENT object and would
    // not have noticed a second merged object's backbone being hidden.
    if (!/backboneHiddenSet \? r\.backboneHiddenSet\(\)/.test(gpu)
        || !/\(bb && bb\.size\) \? 'nobb'/.test(gpu)) {
        throw new Error('the shared geometry key does not name the hidden set');
    }
    for (const fn of ['function signatureOf', 'function tubeKeyOf']) {
        const body = gpu.slice(gpu.indexOf(fn), gpu.indexOf('\n}', gpu.indexOf(fn)));
        // ...and an ARGUMENT is allowed, because the point is that it
        // delegates and not that it delegates with an empty hand. signatureOf
        // takes a `topological` flag now - the same key without the coordinate
        // term, for the trajectory fast path - and passes it straight through.
        // What this still refuses is a second hand-written copy of the list.
        if (!/sharedGeometryKey\(r(enderer)?(, *\w+)?\)\.concat\(/.test(body)) {
            throw new Error(fn + ' lists the shared terms by hand again');
        }
    }
    // and it lives on the selection panel, travels with a Copy, and is saved
    const html = fs.readFileSync('index.html', 'utf8');
    const app = L.app;
    // MAIN CHAIN'S "Show" IS THE BACKBONE. It used to hide the whole residue,
    // with a second toggle beside it for the chain alone - two controls where
    // one says "draw this part", which is what Show means on every other row.
    if (!L.selectionItems().mainchainPair) throw new Error('no Show toggle');
    if (html.indexOf('id="backboneCheckbox"') >= 0) {
        throw new Error('the global Backbone button is back');
    }
    if (!/setSelectionBackbone\(p2, v\)/.test(app)) throw new Error('the toggle is not wired');
    // ...AND IT MEANS "IS THE MAIN CHAIN DRAWN", which two separate things can
    // answer no to: this row's own switch, and the visibility mask (a PAE box,
    // a hidden chain, Hide pressed on a selection). Reading only the switch,
    // a residue inside a PAE box's shadow sat there saying Show with nothing
    // of it on screen - reported exactly that way.
    if (!/const mcDrawn = \(i\) => \(!hidBB \|\| !hidBB\.has\(i\)\) && \(!vis \|\| vis\.has\(i\)\)/
        .test(app)) {
        throw new Error('the Main chain state ignores the visibility mask, so'
            + ' it can say Show about a residue that is not drawn');
    }
    // ...and Show clears BOTH, or the button does nothing you can see
    // ...found by the HANDLER, not by the first mention: setSelectionPair
    // ends in "onPair('mainchainPair'" too, and the slice started there.
    const mcAt = app.indexOf("\n        onPair('mainchainPair'");
    const mcPress = app.slice(mcAt, mcAt + 900);
    // ...MATCHED WITHOUT ITS ARITY. This required the literal
    // `setSelectionVisible(p2, true, false)`, so dropping a dead third
    // argument that every call site passed the same way failed it - reported
    // as "Show switches the backbone on but leaves the residue out of the
    // mask", which was not true and sent me looking at the wrong file. What
    // this cares about is that Show puts the residue back in the mask.
    if (!/if \(v\) setSelectionVisible\(p2, true[,)]/.test(mcPress)) {
        throw new Error('Show switches the backbone on but leaves the residue'
            + ' out of the mask, so nothing appears');
    }
    // ...and a residue with no part drawn drops out of the visibility mask, so
    // Orient, the clip and picking still agree with the picture
    if (!/function syncSelectionVisibility/.test(app)
        || !/const drawsSomething = \(i\) =>/.test(app)) {
        throw new Error('nothing composes visibility from the parts');
    }
    // ...and it is carried by a Copy, which now means: it is in the field
    // list every lifecycle operation walks (see OBJECT_STATE)
    if (!/key: 'hiddenBackbone'[\s\S]{0,120}remap: remapPositionSet/.test(mol)) {
        throw new Error('a Copy loses which backbones were hidden');
    }
    if (!/key: 'hiddenBackbone'[\s\S]{0,120}json: 'hidden_backbone'/.test(mol)) {
        throw new Error('the session does not carry the hidden backbone');
    }
});

t('framing a residue uses its atoms, not its trace point', () => {
    // A residue is ONE position here, so orienting on one framed a single
    // point: the camera pointed at a CA with the side chain hanging off it.
    // Its atoms are positions whenever the side chain is drawn.
    const v = clipViewer([[0, 0, 0], [3, 0, 0], [6, 0, 0], [3, 1.5, 0], [3, 3, 0]]);
    v.objectsData = { obj: {} };
    v.currentObjectName = 'obj';
    v.sidechainMap = new Map([[3, { owner: 1 }], [4, { owner: 1 }]]);
    const framed = v.framingPositions(new Set([1]));
    if (framed.size !== 3 || !framed.has(3) || !framed.has(4)) {
        throw new Error('the side-chain atoms are not framed with their residue: '
            + [...framed].join(','));
    }
    // ...and the selection itself is untouched - Copy, Delete and the panel
    // all read that, and they mean the residue
    const sel = new Set([1]);
    v.framingPositions(sel);
    if (sel.size !== 1) throw new Error('framing edited the selection');
    // nothing hidden is framed
    v.visiblePositions = new Set([1, 3]);
    const vis = v.framingPositions(new Set([1]));
    if (vis.has(4)) throw new Error('a hidden atom was framed');
    // an unrelated residue picks up nothing
    v.visiblePositions = null;
    if (v.framingPositions(new Set([2])).size !== 1) {
        throw new Error('framing added atoms that belong to another residue');
    }
    // the orient path asks for it, and reads the LIVE coordinates - the
    // appended atoms sit past the end of the stored frame's array
    const app = L.orient;
    if (!/renderer\.framingPositions\(selectedPositionIndices\)/.test(app)) {
        throw new Error('Orient still frames on one point per residue');
    }
    if (!/const liveCoords = \(renderer\.coords/.test(app)) {
        throw new Error('Orient reads the stored frame, which has no side-chain '
            + 'atoms in it, so the expansion does nothing');
    }
});

t('the clip cuts the drawing, it does not touch visibility', () => {
    // The whole reason this moved out of the mask: clipping is a camera state,
    // and writing it into visibility made it a per-object edit that had to be
    // committed, frozen against a view, and undone.
    const v = clipViewer([[0, 0, 0], [0, 0, 100]]);
    let touched = false;
    v.setVisibility = () => { touched = true; };
    v.setClipSlab(10, -10);
    if (touched) throw new Error('setClipSlab wrote to the visibility mask');
    if (v.visiblePositions) throw new Error('the clip hid a position');
});

t('no clip code path touches visibility', () => {
    // The clip used to commit itself into the visibility mask, and a mask
    // outlives the control that wrote it: residues stayed hidden after the slab
    // was reset, and only Show all brought them back. Clipping is a camera
    // state - it may not write to the thing that hides residues.
    const both = L.src
        + L.app;
    // every line mentioning clip, and none of them may also mention the mask
    for (const line of both.split('\n')) {
        if (!/\bclip/i.test(line)) continue;
        if (/setVisibility|visiblePositions|visibilityMode/.test(line)) {
            throw new Error('a clip line writes visibility: ' + line.trim());
        }
    }
    // ...and the two functions that own the slab must not reach it either
    const m = src.match(/\n        setClipSlab\(near, far\) \{[\s\S]*?\n        \}/);
    if (!m) throw new Error('setClipSlab is gone');
    if (/setVisibility|visiblePositions/.test(m[0])) {
        throw new Error('setClipSlab writes visibility');
    }
});

t('the clip track measures the view, the rest state measures the object', () => {
    // Two different numbers, deliberately. The TRACK is the structure's depth
    // in this view, so moving a knob cuts something straight away - padded, it
    // spent the first 6 Angstrom of a 36 Angstrom structure doing nothing. The
    // REST STATE is a radius, so parking a knob at the end cuts nothing however
    // the structure is then turned. The ends mean off; src/app/ stores the rest
    // state for a knob within one step of its limit.
    const v = clipViewer([[0, 0, -10], [30, 0, 4], [0, -18, 22]]);
    v.lineWidth = 3;
    const view = v.clipViewExtent();
    const rest = v.clipSlabDefault();
    if (view.near !== 22 || view.far !== -10) {
        throw new Error('the track is not the view depth: ' + JSON.stringify(view));
    }
    if (!(rest.near > view.near)) {
        throw new Error('the rest state does not reach past the view - a knob '
            + 'parked at the end would cut as soon as the structure turned');
    }
    const app = L.app;
    const at = app.indexOf('WITHIN ONE STEP OF THE END IS AT THE END');
    if (at < 0) throw new Error('the end-of-track rule is gone');
    const block = app.slice(at, at + 700);
    if (!/rest\.near/.test(block) || !/rest\.far/.test(block)) {
        throw new Error('a knob at the end no longer stores the rest state');
    }
    // ...and a new object has to re-range the panel: loading one does not go
    // through the object dropdown
    if (!/syncClipPanelToObject/.test(app.slice(app.indexOf('dropToTubeIfCartoonWontFit(r);'),
        app.indexOf('dropToTubeIfCartoonWontFit(r);') + 300))) {
        throw new Error('loading an object does not refresh the clip panel');
    }
});

t('the clip is per object, and the capture ignores it', () => {
    // A slab is Angstrom along the camera's depth and objects differ in size by
    // orders of magnitude, so it rides with the per-object view state rather
    // than staying on screen when you switch.
    const mol = L.src;
    const at = mol.indexOf('_switchToObject(newObjectName, opts) {');
    const body = mol.slice(at, mol.indexOf('\n        _exitOverlayMode', at));
    if (!/clipNear: this\.clipNear/.test(body) || !/this\.clipNear = \(typeof saved\.clipNear/.test(body)) {
        throw new Error('the clip no longer travels with the object - switching '
            + 'would leave one structure wearing another\'s slab');
    }
    // ...AND THE MESH IS CAPTURED WITHOUT IT. The 2D pass cannot cut a
    // primitive, only drop it, so a mesh harvested under a slab is missing
    // every piece that straddles a plane - measured 40,617 ink pixels against
    // 41,520 for the same slab over a complete mesh.
    const gpu = readPaintGL();
    const cap = gpu.slice(gpu.indexOf('const keep = {'), gpu.indexOf('const keep = {') + 2500);
    if (!/renderer\.clipNear = null/.test(cap)) {
        throw new Error('captureFrom harvests the mesh through the clip');
    }
    if (!/renderer\.clipNear = keep\.clipNear/.test(gpu)) {
        throw new Error('captureFrom does not put the clip back');
    }
});

t('every draw path asks the same clip test', () => {
    // Four paths draw: 2D tube, 2D cartoon, and both GPU programs. The two
    // canvas paths cull whole primitives by depth (a canvas cannot cut one);
    // the GPU cuts per fragment. They must at least be reading the same slab.
    const gpu = readPaintGL();
    const gpuShaders = fs.readFileSync('src/cartoon/paintgl_shaders.js', 'utf8');
    const cart = L.cartoon;
    // 🔴 THE FADE RIDES THROUGH THE SAME CALL, so the second argument is
    // allowed: clipped(z) and clipped(z, fade) are one test - see CLIP_GLSL,
    // where the two coverages compose as min() and go through one dither. This
    // read `clipped\(vZv\)` exactly and failed the day the ghosting reached
    // the outlines, on a change that gave the clip MORE to do rather than less.
    if (!/clipped\(vZv[,)]/.test(gpuShaders) || !/clipped\(zSurf[,)]/.test(gpuShaders)) {
        throw new Error('a GPU program draws without the clip test - the ribbon '
            + 'and the tube must both be cut');
    }
    // ...and all THREE of them: the fills, the outlines and the tube. Naming
    // two was enough while the ink shared the fills' test; it does not now.
    const clipCalls = (gpuShaders.match(/if \(clipped\(/g) || []).length;
    if (clipCalls < 3) {
        throw new Error('only ' + clipCalls + ' GPU draw path(s) ask the clip '
            + 'test - the fills, the outlines and the tube each have their own');
    }
    const H = loadMockGL();
    const segs = H.bbSegs(0, 7);
    const r = H.mkRenderer(H.helix(8), segs, {
        clipSlabOn: () => true,
        clipNear: -4,
        clipFar: 9,
        clipFadeWidth: () => 2,
    });
    H.log.length = 0;
    if (!H.G.render(r, r.ctx, 320, 240, segs.map(() => ({ r: 90, g: 150, b: 220 })))) {
        throw new Error('clipped cartoon render failed');
    }
    const clipState = H.G._layersBridge.getClip();
    if (clipState.near !== -4 || clipState.far !== 9 || clipState.fade !== 2) {
        throw new Error('GPU did not read clip slab from renderer: ' + JSON.stringify(clipState));
    }
    const hasU = (name, val) => H.log.some((e) => e[0] === 'uniform1f' && e[1] && e[1].name === name && e[2] === val);
    if (!hasU('uClipNear', -4) || !hasU('uClipFar', 9)) {
        throw new Error('uClipNear / uClipFar were not uploaded during clipped cartoon render');
    }
    H.G.releaseOwner(r);
    if (!/renderer\.clipAccepts/.test(cart)) {
        throw new Error('the 2D cartoon path ignores the slab');
    }
    if (!/clipCull && !this\.clipAccepts\(zValues\[idx\]\)/.test(src)) {
        throw new Error('the 2D tube path ignores the slab');
    }
    // ...and it culls at the PAINT, not in the order it projects from: a
    // position with no screen coordinates carries no selection band, and the
    // band has to show where the selection is even where the slab cut it away.
    if (/visibleOrder = visibleOrder\.filter/.test(src)) {
        throw new Error('the clip is culling the projection order again - the '
            + 'selection band vanishes with the geometry');
    }
});

// YIELDING IS NOT FREE. A setTimeout is clamped to about 4 ms whatever you ask
// for, so handing the browser a turn only pays where the work between turns is
// longer than that. Yielded per STEP, a 275-model simulation - 0.1 ms of work a
// model - spent 30 ms of clamped timers per model and took 8.3 seconds to load
// 39 positions. Yielded on TIME, the same file takes 164 ms.
t('a load yields on time, not on steps', () => {
    const u = L.utils;
    if (!/function yieldIfBusy/.test(u)) {
        throw new Error('yieldIfBusy is gone - loads are yielding per step again');
    }
    const body = u.slice(u.indexOf('function yieldIfBusy'), u.indexOf('function yieldIfBusy') + 700);
    if (!/YIELD_EVERY_MS/.test(body)) throw new Error('the yield has no time budget');
    // the drainers and the loader loop must all use it: any one left on the
    // unconditional yield is a per-step timer again
    for (const [file, want] of [['the parser', 2], ['the web app', 2]]) {
        const src2 = file === 'the parser' ? L.utils : readNamed(file);
        const n = (src2.match(/await yieldIfBusy\(\)/g) || []).length;
        if (n < want) {
            throw new Error(file + ' has ' + n + ' time-budgeted yields, expected '
                + want + ' - a step-yield is back in the load path');
        }
    }
    // ...and the per-model loop must not hold an unconditional one
    const app = L.app;
    const loop = app.slice(app.indexOf('for (let i = 0; i < models.length'),
        app.indexOf('rawFrames.push(frameObj)'));
    if (/await yieldToBrowser\(\)/.test(loop)) {
        throw new Error('the per-model loop yields unconditionally - that is 4 ms '
            + 'a model, and a simulation is thousands of models');
    }
});

// A RIBBON AT THICKNESS 0 STILL HAS AN OUTLINE.
//
// With no thickness a piece has no outward direction, so the GPU carries it as
// one double-sided face - and the silhouette rule needs two faces to compare,
// so the edge table came out with no boundary edges and no creases: 3,422 edges
// against 6,988, and a drawing with almost no lines on it. A twentieth of an
// Angstrom makes each piece a closed solid and the rule works by construction.
t('the ribbon keeps its outline at zero thickness', () => {
    const gpu = readPaintGL();
    const m = gpu.match(/const GPU_RIBBON_THICK = ([0-9.]+);/);
    if (!m) throw new Error('GPU_RIBBON_THICK is gone');
    const v = parseFloat(m[1]);
    if (!(v > 0)) {
        throw new Error('the ribbon thickness floor is ' + v + ' - at 0 the GPU '
            + 'draws the ribbon preset with no outline at all (1,049 dark pixels '
            + 'against the 2D pass\'s 14,789)');
    }
    if (v > 0.2) {
        throw new Error('the floor is ' + v + ' - past about 0.2 the ribbon stops '
            + 'reading as flat: 1.07x the 2D pass\'s ink and climbing');
    }
    // ...and it is applied at CAPTURE, where the mesh is built, not at draw
    const capAt = gpu.indexOf('GIVE THE FLAT PIECES A REAL THICKNESS');
    const cap = gpu.slice(capAt, capAt + 2200);
    if (!/renderer\.cartoonThickness = Math\.max\(renderer\.cartoonThickness \|\| 0, ribThick\)/.test(cap)) {
        throw new Error('the floor is no longer applied to the capture');
    }
});

// A SELECTION IS MARKED WHETHER OR NOT IT IS DRAWN.
//
// The band is a UI indicator - the reason it is not depth-sorted is that it has
// to say where the selection IS. Hiding those residues, or clipping them away,
// takes the geometry and must leave the mark, over nothing if that is what is
// there. All four projections have to agree about it: the two 2D paths, the
// picking projection, and the GPU's.
t('a hidden or clipped selection is still marked', () => {
    const mol = L.src;
    const cart = L.cartoon;
    const gpu = readPaintGL();
    // picking projection
    if (!/const wanted = \(i\) => !mask \|\| mask\.has\(i\) \|\| \(marked && marked\.has\(i\)\)/.test(mol)) {
        throw new Error('_projectForPicking drops hidden positions, band and all');
    }
    // the 2D tube path
    if (!/for \(const i of markedSel\)/.test(mol)) {
        throw new Error('the 2D tube path does not project a hidden selection');
    }
    // the 2D cartoon path
    if (!/if \(!vis\(i\) && !\(marked && marked\.has\(i\)\)\)/.test(cart)) {
        throw new Error('the 2D cartoon path does not project a hidden selection');
    }
    // and the GPU's
    if (!/\|\| !!\(marked && marked\.has\(i\)\)/.test(gpu)) {
        throw new Error('the GPU path does not project a hidden selection');
    }
});

// DRAW IS A 2D EFFECT AND HAS TO GET A 2D FRAME.
//
// The build-up is three layers in an illustrator's order, revealed along the
// chain by a pen whose pace follows the local curvature, and every bit of it is
// canvas compositing in cartoon/geom.js. The GPU knows nothing about it: with
// the GPU on it drew the finished picture while the animation ran invisibly -
// measured 33% of the way through, the canvas held 99.5% of the finished ink
// against 31% on the 2D path. The GPU is the default on this page, so that was
// most people's Draw.
t('Capture draws on the GPU too, at the size it is exporting', () => {
    // CAPTURE USED TO BE THE 2D DRAWING, ALWAYS. saveImage renders into a
    // canvas of its own, and both GPU entries refused any canvas that was not
    // the screen's - so the picture you exported was made by a different
    // renderer from the one you were looking at.
    const v = clipViewer([[0, 0, 0]]);
    v.useGPU = true;
    v.drawMode = false;
    // the class closed over global.window when it was built, so the stubs have
    // to be PUT ON that object and taken off again - swapping the object does
    // nothing, and leaving them on tells every later test the GPU is present
    const had = { g: window.py2dmolCartoonGPU, c: window.py2dmolCartoon };
    window.py2dmolCartoonGPU = { render: () => true, renderTube: () => true };
    window.py2dmolCartoon = {};
    if (!v.canvas) v.canvas = mkCanvas(600, 600);
    try {
        const canvasCtx = (cv) => ({ canvas: cv, drawImage: () => {} });
        const screen = canvasCtx(v.canvas);
        const exportCv = canvasCtx({ width: 1869, height: 1869 });
        if (!v._gpuWillTake(screen)) throw new Error('the GPU stopped taking the screen');
        if (!v._gpuWillTake(exportCv)) {
            throw new Error('an export canvas is still refused - Capture is back on the 2D path');
        }
        // an SVG context is a different matter: there is no vector in a raster
        const svg = { canvas: {width: 10, height: 10}, drawImage: () => {},
            getSerializedSvg: () => '' };
        if (v._gpuWillTake(svg)) throw new Error('the GPU offered to draw an SVG export');
        v.drawMode = true;
        if (v._gpuWillTake(exportCv)) throw new Error('Draw stopped taking the 2D path');
    } finally {
        if (had.g === undefined) delete window.py2dmolCartoonGPU;
        else window.py2dmolCartoonGPU = had.g;
        if (had.c === undefined) delete window.py2dmolCartoon;
        else window.py2dmolCartoon = had.c;
    }

    // Behavioral mock-GL checks for offscreen export canvas, transparency, and backing limit (TEST-5).
    const H = loadMockGL({ maxDim: 4096 });
    const segs = H.bbSegs(0, 7);
    const r = H.mkRenderer(H.helix(8), segs, { isTransparent: true });
    const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    const exportCv = H.doc.createElement('canvas');
    exportCv.width = 480; exportCv.height = 360;
    const exportCtx = exportCv.getContext('2d');
    H.log.length = 0;
    if (!H.G.render(r, exportCtx, 480, 360, cols)) {
        throw new Error('GPU cartoon export onto offscreen canvas returned false');
    }
    if (!H.log.some((e) => e[0] === 'clearColor' && e[4] === 0)) {
        throw new Error('transparent GPU cartoon export did not clear alpha to 0');
    }
    const S = {
        order: Int32Array.from(segs.map((_, i) => i)),
        count: segs.length,
        segments: segs,
        segData: null,
        colors: cols,
        outlineWidthPx: 0,
        compose: null,
        object: r.objectsData.obj,
    };
    H.log.length = 0;
    if (!H.G.renderTube(r, exportCtx, 480, 360, S)) {
        throw new Error('GPU tube export onto offscreen canvas returned false');
    }
    if (!H.log.some((e) => e[0] === 'clearColor' && e[4] === 0)) {
        throw new Error('transparent GPU tube export did not clear alpha to 0');
    }
    const before = H.G.occStats();
    const bigCtx = { canvas: { width: 6000, height: 3375 }, drawImage() {}, clearRect() {} };
    if (H.G.render(r, bigCtx, 6000, 3375, cols) !== false) {
        throw new Error('oversized cartoon export was not handed back to 2D path');
    }
    if (H.G.renderTube(r, bigCtx, 6000, 3375, S) !== false) {
        throw new Error('oversized tube export was not handed back to 2D path');
    }
    const after = H.G.occStats();
    if (after.appW !== before.appW || after.appH !== before.appH) {
        throw new Error('rejected oversized export grew appCv: ' + JSON.stringify([before, after]));
    }
    H.G.releaseOwner(r);
    const gpu = readPaintGL();
    const mol = L.src;
    if (/ctx\.canvas !== this\.canvas/.test(mol)) {
        throw new Error('a 2D draw path still insists on the screen canvas');
    }
    if (/setPixelRatio\([^;]*_exportPxScale/.test(gpu)) {
        throw new Error('the cartoon counts the export scale twice');
    }
    const dt = gpu.slice(gpu.indexOf('function drawTube(cv, renderer, prm) {'),
        gpu.indexOf('const ratio = dw > 0'));
    if (!/prm\.displayWidth/.test(dt)) {
        throw new Error('the tube scales an export against the screen size');
    }
    if (!/\* \(r\._exportPxScale \|\| 1\)/.test(gpu)) {
        throw new Error('the cartoon outline does not follow the export scale');
    }
});

t('Draw takes the 2D path, whatever the GPU setting says', () => {
    const src2 = L.src;
    const at = src2.indexOf('const gpuOk = this.useGPU === true');
    if (at < 0) throw new Error('the cartoon GPU gate moved');
    const gate = src2.slice(at, at + 260);
    if (!/!this\.drawMode/.test(gate)) {
        throw new Error('the cartoon GPU gate ignores Draw, so the build-up runs '
            + 'invisibly under a finished picture');
    }
    // ...and the decision the rest of the frame makes about which path will
    // draw has to agree, or inertia and the segment floor are answered for the
    // wrong renderer
    // BY SHAPE, NOT BY SIGNATURE. This sliced from indexOf('_gpuWillDraw() {'),
    // so adding the parameter it needed - the CONTEXT, without which an SVG
    // export skipped the occlusion pass - made indexOf return -1, the slice
    // start at 0, and the test fail on a change that fixed a bug. L.method
    // finds a method whatever its arguments are.
    const willDraw = L.method('_gpuWillDraw');
    if (!/this\.drawMode/.test(willDraw)) {
        throw new Error('_gpuWillDraw does not know about Draw');
    }
});

// ONE OCCLUSION PASS, TWO STYLES. FSAO reads a field of view depths and knows
// nothing about what drew it, so the cartoon needs no shader of its own - only
// its own constants. What it does need is for the pass to keep its hands off
// the texture units its caller is using: run on units 0 and 1 it left the depth
// field where the fill program's visibility map should be and the raw occlusion
// where its palette should be, and half the drawing came out white.
t('a zero-thickness ribbon picks its side per PIECE, as the reference does', () => {
    // Both faces of a flat helix sit at the same depth, so one of them has to
    // be culled or they fight. WHICH one is the question this settles: the 2D
    // pass paints both back to front keyed on the piece mean, so a fold comes
    // out as a clean edge, and the GPU used the per-station normal instead -
    // which flips sides part-way through a piece and puts the pale inner face
    // through the outer one as a wedge (6MRR).
    const gpu = readPaintGL();
    const gpuShaders = fs.readFileSync('src/cartoon/paintgl_shaders.js', 'utf8');
    const at = gpuShaders.indexOf('if (aSheet > 0.5) {');
    if (at < 0) throw new Error('the zero-thickness side test is gone');
    const branch = gpuShaders.slice(at, at + 300);
    if (!/oBcull = dot\(normalize\(uRot \* aFlatShade\), vd\)/.test(branch)) {
        throw new Error('the side test no longer reads the piece mean');
    }
    if (/oBcull = dot\(ubTrue/.test(branch)) {
        throw new Error('the side test is back on the interpolated normal');
    }
    // aFlatShade IS the piece mean for a broad face, and this branch only sees
    // broad faces - a side band is never marked thin
    if (!/const nFlat = isRibFace \? \(\(pf && pf\.nMean\)/.test(gpu)) {
        throw new Error('aFlatShade is no longer the piece mean');
    }
    if (!/sheetA: isSide \? 0 : thA/.test(gpu)) {
        throw new Error('a side band can now be marked thin, and the piece mean '
            + 'is the wrong vector for one');
    }
});

t('the occlusion pass is shared, and stays off the low texture units', () => {
    const H = loadMockGL({ ext: { EXT_color_buffer_float: {} } });
    const segs = H.bbSegs(0, 9);
    const r = H.mkRenderer(H.helix(10), segs, { cartoonAO: true, shadowEnabled: true });
    const cols = segs.map(() => ({ r: 90, g: 150, b: 220 }));
    H.log.length = 0;
    if (!H.G.render(r, r.ctx, 320, 240, cols)) {
        throw new Error('cartoon render with AO failed');
    }
    const occ = H.G.occStats();
    if (!(occ.occAllocs > 0)) {
        throw new Error('ensureOcc did not allocate occlusion targets when EXT_color_buffer_float is available');
    }
    // Confirm the cartoon path stays off AO when cartoonAO is false.
    const H2 = loadMockGL({ ext: { EXT_color_buffer_float: {} } });
    const rOff = H2.mkRenderer(H2.helix(10), segs, { cartoonAO: false, shadowEnabled: true });
    if (!H2.G.render(rOff, rOff.ctx, 320, 240, cols)) {
        throw new Error('cartoon render without AO failed');
    }
    if (H2.G.occStats().occAllocs > 0) {
        throw new Error('occlusion allocated even with cartoonAO=false');
    }
    // Confirm activeTexture never selects TEXTURE0/TEXTURE1 while the AO program is bound.
    const gl = H.state.contexts[H.state.contexts.length - 1];
    const aoProgIds = new Set();
    for (const obj of gl.__st.live) {
        if (obj.kind === 'Program' && obj.shaders && obj.shaders.some((s) => s.src && s.src.includes('uShadowCut'))) {
            aoProgIds.add(obj.id);
        }
    }
    let inAO = false;
    for (const e of H.log) {
        if (e[0] === 'useProgram') inAO = aoProgIds.has(e[1]);
        else if (inAO && e[0] === 'activeTexture' && (e[1] === 0 || e[1] === 1)) {
            throw new Error('runOcclusion bound texture unit ' + e[1] + ' while progAO was active');
        }
    }
    // Confirm ensureOcc reads TEXTURE_BINDING_2D and restores the prior binding on exit.
    const gpu = readPaintGL();
    const oc = gpu.indexOf('function ensureOcc(w, h) {');
    const ocBody = gpu.slice(oc, gpu.indexOf('\nfunction ', oc + 10));
    if (!/getParameter\((?:_h\.)?gl\.TEXTURE_BINDING_2D\)/.test(ocBody)
        || !/bindTexture\((?:_h\.)?gl\.TEXTURE_2D, hadBound\)/.test(ocBody)) {
        throw new Error('ensureOcc does not put back the texture binding it borrows');
    }
    H.G.releaseOwner(r);
    H2.G.releaseOwner(rOff);
});

// A HOVER MARK IS NOT PART OF THE PICTURE. The selection is something the user
// asked to have marked and belongs in a saved image; where the pointer happens
// to be does not - and an export renders from a different context entirely, so
// there is nobody to move the pointer off first.
t('the selection band is a proportion of what it marks, not a fixed width', () => {
    // A flat 7 px is a band at one zoom and a stripe with a ribbon inside it at
    // every other: zoomed out on 1TIM the drawn radius is 2 px and the band was
    // 18 px - four and a half times the thing it marks - and on a structure big
    // enough to pin the radius at its floor it was 18 px at every zoom.
    const widthAt = (radius) => {
        const v = haloViewer([1, 2], 8);
        v.displayWidth = 100; v.displayHeight = 80;
        v._ensurePickProjection = () => {};
        for (let i = 0; i < v.screenRadius.length; i++) v.screenRadius[i] = radius;
        const ops = [];
        const c = { ops, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {},
            stroke() { ops.push(this.lineWidth); },
            lineJoin: '', lineCap: '', lineWidth: 0, strokeStyle: '', fillStyle: '' };
        v._paintSelectionHalo(c, 1, new Set([1, 2]));
        return ops[0];
    };
    const zoomedOut = widthAt(2);
    const normal = widthAt(5.42);      // 1TIM at the default view
    const zoomedIn = widthAt(34.6);    // 1UBQ at zoom 4
    if (!(zoomedOut < normal && normal < zoomedIn)) {
        throw new Error('the band does not follow the zoom: '
            + [zoomedOut, normal, zoomedIn].join(' / '));
    }
    // ...AND IT IS MEASURED OFF THE DRAWN WIDTH, NOT THE CLICK TARGET.
    // screenRadius is a residue-sized picking radius - the same for a CA and
    // for the atom hanging off it - so a band taken from it at face value is
    // heavier than the thing it marks. At the default view that is 12.5 px
    // around a ribbon whose radius reads as 5.42, where it used to be 24.9.
    // 12.5 px was this number at a gain of 1.3; it scales with the gain, for
    // the same reason as the ratio above.
    const wantPx = 12.5 * (1 + SELECTION_HALO_GAIN) / 2.3;
    if (Math.abs(normal - wantPx) > 1) {
        throw new Error('the default view band is ' + normal
            + ', expected ~' + wantPx.toFixed(1));
    }
    // never much more than the geometry itself, once the floor stops binding.
    // At radius 2 the 2.5 px floor is what sets the width - a hairline still
    // has to be markable - and it is 7 px there, against 18 before any of this.
    for (const [band, r] of [[normal, 5.42], [zoomedIn, 34.6]]) {
        if (band / (2 * r) > 1.2) {
            throw new Error('the band is ' + (band / (2 * r)).toFixed(1)
                + ' times the geometry at radius ' + r);
        }
    }
    if (zoomedOut > 8) throw new Error('the floor is too heavy: ' + zoomedOut);
    // The ceiling keeps a zoomed-in band an annotation rather than a slab -
    // but PROPORTIONALLY. It used to be a flat 14 px, and that is the size at
    // which the band stops following what it marks: a ribbon never reaches it,
    // so the rule looked right, while anything big on screen - a metal at zoom
    // 4 is 27 px against a helix's 7 - had its margin held while it kept
    // growing. Reported as the highlight not tracking the zoom. The bound is
    // therefore the gain itself: 1 + 1.3 as a radius, and never more.
    const reach = zoomedIn / 2 / (34.6 * 0.5);
    if (reach > 1 + SELECTION_HALO_GAIN + 0.02) {
        throw new Error('the reach is uncapped: ' + reach.toFixed(2) + 'x');
    }
});

t('hover is marked in the selection\'s own style, and left out of exports', () => {
    // ONE BAND FOR BOTH. Hovering must not introduce a second visual language,
    // and where the two overlap it must not stain: the colour is translucent,
    // so a union is drawn rather than one band over the other.
    const v = haloViewer([2, 3], 8);
    v.highlightedAtoms = new Set([3, 4]);
    v.hoverInfo = { text: 'A GLY 39' };
    v.displayWidth = 100; v.displayHeight = 80;
    v._ensurePickProjection = () => {};
    const stub = (c) => {
        c.measureText = () => ({ width: 40 });
        c.setTransform = () => {}; c.scale = () => {}; c.rect = () => {};
        c.fillText = (t) => { c.ops.push(['text', t]); };
        return c;
    };

    const on = stub(haloCtx());
    v._paintOverlays(on, 1);
    if (on.ops.some((o) => o[0] === 'arc')) {
        throw new Error('hover drew a mark of its own - it must use the selection band');
    }
    if (on.ops.filter((o) => o[0] === 'stroke').length !== 1) {
        throw new Error('the band was stroked more than once - overlapping'
            + ' translucent strokes darken where selection and hover meet');
    }
    // 2,3 selected and 3,4 hovered: the band must span 2..4
    const joined = haloEdges(on, v).flat();
    for (const i of [2, 3, 4]) {
        if (!joined.includes(i)) throw new Error('position ' + i + ' is not in the band');
    }
    // ...and the readout is one line, no plate behind it
    const text = on.ops.filter((o) => o[0] === 'text');
    if (text.length !== 1 || text[0][1] !== 'A GLY 39') {
        throw new Error('the readout is not one line reading "A GLY 39": '
            + JSON.stringify(text));
    }
    if (on.ops.some((o) => o[0] === 'fill')) {
        throw new Error('the readout drew a background box');
    }

    const off = stub(haloCtx());
    v._exportPxScale = 2;
    v._paintOverlays(off, 2);
    if (off.ops.some((o) => o[0] === 'text')) {
        throw new Error('the hover readout reached an export');
    }
    const exported = haloEdges(off, v).flat();
    if (exported.includes(4)) {
        throw new Error('a hovered position was marked in an export');
    }
});

t('a drag previews live without re-rendering the molecule', () => {
    // Committing on every mousemove would be a full re-render per pointer
    // event - fine on a peptide, hopeless on a ribosome. The molecule does not
    // change during a sequence drag, so the frame is snapshotted once and each
    // update is a blit plus one halo pass.
    const v = haloViewer([1]);
    let renders = 0;
    v.render = () => { renders++; };
    const ctx = haloCtx();
    ctx.setTransform = () => {}; ctx.clearRect = () => {};
    const blits = [];
    ctx.drawImage = () => { blits.push(1); };
    v.ctx = ctx;
    v.canvas = { width: 100, height: 80, getContext: () => ctx };
    ctx.canvas = v.canvas;      // the snapshot refuses any other target - an export
    v.displayWidth = 100; v.displayHeight = 80;
    // a snapshot canvas, as document.createElement would give
    const snapCtx = { setTransform() {}, clearRect() {}, drawImage() {} };
    global.document = { createElement: () => ({ width: 0, height: 0, getContext: () => snapCtx }) };

    // the snapshot is taken BY A RENDER, at the one moment the canvas holds the
    // molecule and no overlays - so stand in for that frame here
    v._snapshotCleanFrame(ctx);
    if (!v._previewLive) throw new Error('the frame was not snapshotted');
    v.updateSelectionPreview(new Set([4, 5]));
    if (renders !== 0) throw new Error('a preview update re-rendered the molecule');
    if (!blits.length) throw new Error('the snapshot was not blitted back');
    // and it must draw the PREVIEW, not the committed selection
    const drew = ctx.ops.filter((o) => o[0] === 'stroke' || o[0] === 'fill');
    if (drew.length !== 1) throw new Error('preview drew ' + drew.length + ' runs, expected 1');
    const moves = ctx.ops.filter((o) => o[0] === 'move' || o[0] === 'line');
    if (!moves.some((o) => o[1] === 40) || !moves.some((o) => o[1] === 50)) {
        throw new Error('the band is not on residues 4 and 5 - it drew the '
            + 'committed selection instead of the preview');
    }
});

t('a real frame supersedes the snapshot, and ending the preview restores', () => {
    const v = haloViewer([1]);
    v._previewLive = true;
    v._invalidateSelectionPreview();
    if (v._previewLive) {
        throw new Error('a real render left a stale snapshot behind - a rotation '
            + 'or frame step during a preview would keep painting the old frame');
    }
    v._previewLive = true;
    v._selectionPreview = new Set([9]);
    v.endSelectionPreview();
    if (v._selectionPreview) throw new Error('the preview outlived the drag');
    // with no preview the halo falls back to the committed selection
    const ctx = haloCtx();
    v._paintSelectionHalo(ctx);
    const marks = ctx.ops.filter((o) => o[0] === 'move');
    if (!marks.length || Math.abs(marks[0][1] - 10) > 0.05) {
        throw new Error('after the drag the halo is not on the committed selection');
    }
});


t('a side chain is drawn heavier than a ligand in tube mode', () => {
    // Side chains ride the LIGAND path so the ligand machinery can build them,
    // and TYPE_BASELINES gives 'L' a deliberately thin 0.4 - a ligand is a
    // guest and should not out-weigh the chain it sits in. A side chain is part
    // of its residue, and at 0.4 it came out as a hairline hanging off a
    // full-width backbone: drawn all along, just far too faint to read.
    const v = new Cls();
    v.typeWidthMultipliers = { L: 0.4, P: 1.0, C: 0.5 };
    v.sidechainMap = new Map([[7, { owner: 3 }], [8, { owner: 3 }]]);
    const ligand = v._calculateSegmentWidthMultiplier(null, { type: 'L', idx1: 1, idx2: 2 });
    const sidechain = v._calculateSegmentWidthMultiplier(null, { type: 'L', idx1: 7, idx2: 8 });
    const backbone = v._calculateSegmentWidthMultiplier(null, { type: 'P', idx1: 1, idx2: 2 });
    if (!(sidechain > ligand)) {
        throw new Error('a side chain is drawn no heavier than a ligand ('
            + sidechain + ' vs ' + ligand + ')');
    }
    if (!(sidechain < backbone)) {
        throw new Error('a side chain is as heavy as the backbone it hangs off ('
            + sidechain + ' vs ' + backbone + ') - the backbone should stay the '
            + 'main line');
    }
    // a real ligand must be untouched by this
    if (ligand !== 0.4) throw new Error('the ligand width moved: ' + ligand);
    // stated absolutely, on the same scale as TYPE_BASELINES, so retuning the
    // LIGAND width cannot drag side chains along with it
    v.typeWidthMultipliers = { L: 0.9, P: 1.0, C: 0.5 };
    if (v._calculateSegmentWidthMultiplier(null, { type: 'L', idx1: 7, idx2: 8 }) !== sidechain) {
        throw new Error('the side-chain width followed the ligand width');
    }
    v.typeWidthMultipliers = { L: 0.4, P: 1.0, C: 0.5 };
    // and with no side chains materialised, nothing changes at all
    v.sidechainMap = null;
    if (v._calculateSegmentWidthMultiplier(null, { type: 'L', idx1: 7, idx2: 8 }) !== 0.4) {
        throw new Error('ligand width changed when no side chains are shown');
    }
});


t('the side-chain row is offered only when there is something to show', () => {
    // Glycine has no side chain, nor does a nucleotide, nor any residue in a
    // backbone-only model. A control that cannot do anything is worse than no
    // control.
    const v = new Cls();
    v.sidechains = { pos: new Int32Array([4, 4, 5, 5]) };   // only 4 and 5 have any
    if (!v.hasSidechainsFor([5, 6])) throw new Error('a residue with atoms was not offered');
    if (v.hasSidechainsFor([6, 7])) throw new Error('offered for residues with no atoms');
    if (v.hasSidechainsFor([])) throw new Error('offered for an empty selection');
    // a structure with no side-chain data at all
    v.sidechains = null;
    if (v.hasSidechainsFor([4])) throw new Error('offered with no table at all');
    v.sidechains = { pos: new Int32Array([]) };
    if (v.hasSidechainsFor([4])) throw new Error('offered with an empty table');
    // the owner set is cached against the TABLE, so a new table is picked up
    v.sidechains = { pos: new Int32Array([9]) };
    if (!v.hasSidechainsFor([9])) throw new Error('a replaced table was not picked up');
    const first = v.sidechainOwners();
    if (v.sidechainOwners() !== first) throw new Error('the owner set is rebuilt every call');
});


t('the panel hides the side-chain row when the selection has none', () => {
    // through the real updateSelectionToolsState, not just the predicate
    const none = panelRun([4, 5], new Set());
    if (none.sidechainRow.hidden !== true) {
        throw new Error('the side-chain row is shown for a selection with no '
            + 'side chains - every control in it is a no-op there');
    }
    const some = panelRun([4, 5], new Set([5]));
    if (some.sidechainRow.hidden !== false) {
        throw new Error('the side-chain row is hidden although residue 5 has one');
    }
    // and with nothing selected the whole panel goes, row included
    if (panelRun(null).sidechainRow.hidden !== true) {
        throw new Error('the row survived an empty selection');
    }
});


t('a ligand row is Colour, Show, and Elements while it is shown', () => {
    // THE SAME SHAPE AS THE SIDE-CHAIN ROW, because it is the same question:
    // colour the thing, draw the thing, colour its atoms by element once it is
    // drawn. What differs is what each control reaches - see ligandRowPositions.
    const types = { 4: 'L', 5: 'L' };
    const lig = panelRun([4, 5], new Set(), false, types, null, new Set([4, 5]));
    if (lig.sidechainRow.hidden !== false) {
        throw new Error('the row is hidden for a ligand, so its colour, its Show'
            + ' and its elements cannot be reached at all');
    }
    if (lig.sidechainRow.label.textContent !== 'Ligand') {
        throw new Error('the row still calls itself Side chains over a ligand');
    }
    if (lig.sidechainRow.swatch.hidden !== false) {
        throw new Error('the ligand row has no colour swatch');
    }
    if (lig.sidechainPair.label.hidden !== false) {
        throw new Error('the ligand row has no Show switch');
    }
    if (lig.sidechainPair.checked !== true) {
        throw new Error('a ligand nobody has hidden reads as not shown');
    }
    if (lig.sidechainPlateButton.hidden !== true) {
        throw new Error('the Plate switch is on a ligand row - a ligand has no'
            + ' plate to draw');
    }
    if (lig.elementsShowToggle.label.hidden !== false) {
        throw new Error('Elements is hidden for a ligand that is drawn');
    }
    // MAIN CHAIN IS NOT A LIGAND'S ROW: its Show switches a backbone that is
    // not there, and its swatch sets the very colour the row above now sets.
    if (lig.mainchainRow.hidden !== true) {
        throw new Error('the Main chain row is offered for a ligand');
    }
    // ...and with the ligand hidden there is nothing to colour by element
    const off = panelRun([4, 5], new Set(), false, types, null, new Set([4, 5]),
        new Set());
    if (off.sidechainPair.checked !== false) {
        throw new Error('a hidden ligand still reads as shown');
    }
    if (off.elementsShowToggle.label.hidden !== true) {
        throw new Error('Elements is offered for a ligand that is not drawn');
    }
    // ...and a protein selection is untouched by any of that
    const prot = panelRun([4, 5], new Set([4, 5]), false, { 4: 'P', 5: 'P' },
        new Set([4, 5]));
    if (prot.sidechainRow.label.textContent !== 'Side chains') {
        throw new Error('a protein row was renamed');
    }
    if (prot.mainchainRow.hidden !== false) {
        throw new Error('a protein lost its Main chain row');
    }
    if (prot.sidechainPair.label.hidden !== false) {
        throw new Error('a protein lost its Show switch');
    }
    // A MIXED SELECTION IS A SIDE-CHAIN ROW. One ligand atom joining a dozen
    // residues must not take the side-chain controls away from the residues
    // that have them.
    const mixed = panelRun([4, 5], new Set([4]), false, { 4: 'P', 5: 'L' },
        new Set([4]), new Set([5]));
    if (mixed.sidechainRow.label.textContent !== 'Side chains') {
        throw new Error('a selection with one ligand atom in it was renamed');
    }
    if (mixed.mainchainRow.hidden !== false) {
        throw new Error('a mixed selection lost its Main chain row');
    }
});


t('side chains cast no shadow on the backbone, but still receive one', () => {
    // A side chain is a thin stick at a fifth of the backbone's weight sitting
    // right against it, so every one would print a hard little shadow on the
    // chain it grows out of - and that reads as the backbone being dented, not
    // as the side chain being in front.
    const v = new Cls();
    v.sidechainMap = new Map([[7, { owner: 3 }], [8, { owner: 3 }]]);
    const bb = { type: 'P', idx1: 3, idx2: 4 };
    const sc = { type: 'L', idx1: 7, idx2: 8 };
    const caCb = { type: 'L', idx1: 3, idx2: 7 };   // the bond to the backbone
    const lig = { type: 'L', idx1: 20, idx2: 21 };  // a real ligand
    if (!v._shadowPairExcluded(bb, sc)) {
        throw new Error('a side chain casts on the backbone');
    }
    if (!v._shadowPairExcluded(bb, caCb)) {
        throw new Error('the CA-CB bond casts on the backbone - one end of it is'
            + ' a backbone position, so testing only idx1 would miss it');
    }
    // the other direction is kept: that is the one that carries depth
    if (v._shadowPairExcluded(sc, bb)) {
        throw new Error('the backbone no longer shades side chains');
    }
    // a real ligand is untouched by this
    if (v._shadowPairExcluded(bb, lig)) {
        throw new Error('a ligand stopped casting on the backbone');
    }
    // and with no side chains shown, nothing changes
    v.sidechainMap = null;
    if (v._shadowPairExcluded(bb, sc)) {
        throw new Error('excluded with no side chains materialised');
    }
});

t('contacts still exchange no shadow with the structure', () => {
    // the rule this was factored out of - one copy now, so the two cannot drift
    const v = new Cls();
    v.sidechainMap = null;
    const bb = { type: 'P', idx1: 1, idx2: 2 };
    const contact = { type: 'C', idx1: 5, idx2: 9 };
    if (!v._shadowPairExcluded(bb, contact)) throw new Error('a contact casts on the structure');
    if (!v._shadowPairExcluded(contact, bb)) throw new Error('the structure casts on a contact');
    for (const t2 of ['D', 'R']) {
        if (!v._shadowPairExcluded({ type: t2, idx1: 1, idx2: 2 }, contact)) {
            throw new Error('a contact casts on ' + t2);
        }
    }
});


// ---- CONTACTS ---------------------------------------------------------------
// Stored on the object as `contacts`, which already existed and is already
// saved and restored; the renderer turns each entry into a segment of type 'C'.
// The GUI writes the CHAIN + RESIDUE form, not position indices: indices belong
// to the current frame's arrays and a copied sub-structure renumbers them,
// while a chain and residue number name the same pair whatever happens.

t('a contact is added between the two selected residues, once', () => {
    const objectsData = { obj: {} };
    const api = contactApi(objectsData);
    api.addSelectionContact([0, 3]);
    if (!objectsData.obj.contacts || objectsData.obj.contacts.length !== 1) {
        throw new Error('no contact was added');
    }
    // chain + residue, not indices
    const c = objectsData.obj.contacts[0];
    if (c[0] !== 'A' || c[1] !== 10 || c[2] !== 'B' || c[3] !== 20) {
        throw new Error('stored as ' + JSON.stringify(c) + ' - expected the'
            + ' chain and residue of each end');
    }
    // adding the same pair again must not duplicate it, in either order
    api.addSelectionContact([0, 3]);
    api.addSelectionContact([3, 0]);
    if (objectsData.obj.contacts.length !== 1) {
        throw new Error('the same contact was added ' + objectsData.obj.contacts.length
            + ' times - a contact has no direction, so the reversed pair is the'
            + ' same contact');
    }
    // and the segment cache must go, since contacts become segments
    if (!api.renderer._inv) throw new Error('the segment cache was not invalidated');
});

t('a contact is found and removed whichever way round it is selected', () => {
    const objectsData = { obj: {} };
    const api = contactApi(objectsData);
    api.addSelectionContact([0, 3]);
    if (!api.findContact([3, 0])) throw new Error('not found with the pair reversed');
    if (api.findContact([0, 4])) throw new Error('found for a pair that has none');
    api.removeSelectionContact([3, 0]);
    if (objectsData.obj.contacts) throw new Error('the contact survived removal');
});

t('a contact colour is stored as rgb, and clearing it leaves the contact', () => {
    const objectsData = { obj: {} };
    const api = contactApi(objectsData);
    api.addSelectionContact([0, 3]);
    api.setSelectionContactColor([0, 3], '#ff8800');
    let c = objectsData.obj.contacts[0];
    if (typeof c[4] !== 'number') throw new Error('the weight slot was lost');
    if (!c[5] || c[5].r !== 255 || c[5].g !== 136 || c[5].b !== 0) {
        throw new Error('colour stored as ' + JSON.stringify(c[5]) + ' - the'
            + ' segment builder reads an {r,g,b} object');
    }
    api.setSelectionContactColor([0, 3], null);
    c = objectsData.obj.contacts[0];
    if (c.length !== 5) throw new Error('clearing the colour left ' + c.length
        + ' fields - it should drop back to the default yellow, not remove the'
        + ' contact');
    if (!objectsData.obj.contacts.length) throw new Error('the contact was removed');
});

t('the contact row is offered for exactly two residues', () => {
    if (panelRun([4, 5]).contactRow.hidden !== false) {
        throw new Error('hidden for a pair, which is the only case it works for');
    }
    for (const sel of [[4], [4, 5, 6], null]) {
        if (panelRun(sel).contactRow.hidden !== true) {
            throw new Error('offered for ' + JSON.stringify(sel)
                + ' - a contact is a line between a PAIR');
        }
    }
});


t('what the GUI writes, the renderer resolves', () => {
    // The two halves were tested apart: that addSelectionContact stores chain +
    // residue, and separately that the renderer turns contacts into segments.
    // Nothing checked that the FORMAT one writes is the one the other reads,
    // which is the only way a contact can be stored correctly and still not
    // appear.
    const objectsData = { obj: {} };
    const api = contactApi(objectsData);
    api.addSelectionContact([0, 3]);
    const stored = objectsData.obj.contacts[0];

    const v = new Cls();
    v.chains = ['A', 'A', 'A', 'B', 'B'];
    v.residueNumbers = [10, 11, 12, 20, 21];
    const got = v._resolveContactToIndices(stored, 5);
    if (!got) throw new Error('the renderer could not resolve ' + JSON.stringify(stored));
    if (got.idx1 !== 0 || got.idx2 !== 3) {
        throw new Error('resolved to ' + got.idx1 + ',' + got.idx2
            + ' - expected the two residues it was made from');
    }
    if (typeof got.weight !== 'number') throw new Error('no weight resolved');
    // ...and with a colour on it
    api.setSelectionContactColor([0, 3], '#ff8800');
    const got2 = v._resolveContactToIndices(objectsData.obj.contacts[0], 5);
    if (!got2 || got2.idx1 !== 0 || got2.idx2 !== 3) {
        throw new Error('a coloured contact stopped resolving');
    }
    if (!got2.color || got2.color.r !== 255) {
        throw new Error('the colour did not survive: ' + JSON.stringify(got2.color));
    }
});


t('committing a contact RELOADS the frame, not just repaints', () => {
    // The segment list - contact block included - is built inside setCoords,
    // not inside render. Invalidating the cache and repainting therefore
    // changes nothing at all: the contact is stored correctly, resolves
    // correctly, and never appears. That is exactly what happened.
    const objectsData = { obj: {} };
    const api = contactApi(objectsData);
    api.addSelectionContact([0, 3]);
    if (!api.renderer._loaded) {
        throw new Error('adding a contact did not reload the frame - segments'
            + ' are built in setCoords, so a repaint alone leaves it invisible');
    }
    const after = api.renderer._loaded;
    api.removeSelectionContact([0, 3]);
    if (api.renderer._loaded <= after) {
        throw new Error('removing a contact did not reload the frame');
    }
});

t('the contact row offers Add, then the contact\'s own controls', () => {
    // ONE CONTROL PER STATE. It was an Add button and a Remove button shown in
    // turn, then a single switch carrying the state, and now: Add while there
    // is nothing, and once there is a contact its colour, its width and a bin -
    // with no Add, which by then would be a button that does nothing.
    const without = panelRun([4, 5], new Set(), false);
    if (without.contactAddButton.hidden !== false) {
        throw new Error('there is no Add on a pair with no contact');
    }
    if (without.contactDeleteButton.hidden !== true) {
        throw new Error('a bin is offered with no contact to delete');
    }
    if (without.contactColorButton.parentElement.hidden !== true) {
        throw new Error('a colour is offered with no contact to colour');
    }
    if (without.contactWidthSlider.hidden !== true) {
        throw new Error('a width is offered with no contact to size');
    }
    const withOne = panelRun([4, 5], new Set(), true);
    if (withOne.contactAddButton.hidden !== true) {
        throw new Error('Add is still there once the contact exists');
    }
    if (withOne.contactDeleteButton.hidden !== false) {
        throw new Error('no way to remove an existing contact');
    }
    if (withOne.contactColorButton.parentElement.hidden !== false) {
        throw new Error('no colour control for an existing contact');
    }
});



t('clicking a contact selects the two residues it joins', () => {
    // pickResidueAt already tests contact segments - it has to, or the line
    // would not be clickable - but it attributes the hit to the nearer END, so
    // clicking a contact selected one of its two residues and the fact that it
    // was a contact was thrown away.
    const v = new Cls();
    v.positionTypes = ['P', 'P', 'P', 'P', 'P'];
    v.segmentIndices = [];
    v.sidechainMap = null;
    v.currentObjectName = 'obj';
    v.objectsData = { obj: {} };

    // a contact between 1 and 4 was what the click landed on
    v._pickedContact = [1, 4];
    for (const end of [1, 4]) {
        const pick = v.pickGroupAt(end);
        if (pick.length !== 2 || !pick.includes(1) || !pick.includes(4)) {
            throw new Error('clicking the contact at end ' + end + ' picked '
                + JSON.stringify(pick) + ' - it should name the pair it joins');
        }
    }
    // a residue that is NOT an end of it is unaffected
    if (JSON.stringify(v.pickGroupAt(2)) !== '[2]') {
        throw new Error('an unrelated residue was widened to the contact');
    }
    // and with no contact hit, an endpoint is just a residue: a click ON a
    // residue that happens to end a contact is a click on the residue
    v._pickedContact = null;
    if (JSON.stringify(v.pickGroupAt(1)) !== '[1]') {
        throw new Error('a residue pick was widened although no contact was hit');
    }
});


t('a contact pick does not outlive the click that made it', () => {
    // _pickedContact is set by pickResidueAt and read by pickGroupAt. Left
    // standing after a click that hit something else, the NEXT residue pick
    // would be widened to a contact the user is no longer pointing at.
    const v = new Cls();
    v.canvas = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };
    v.screenX = new Float64Array([0, 100, 200, 300]);
    v.screenY = new Float64Array([0, 0, 0, 100]);
    v.screenRadius = new Float64Array([6, 6, 6, 6]);
    v.screenValid = new Uint8Array([3, 3, 3, 3]);
    v.screenFrameId = 3;
    v.rotatedCoords = [{ z: 0 }, { z: 0 }, { z: 0 }, { z: 0 }];
    v.positionTypes = ['P', 'P', 'P', 'P'];
    v.sidechainMap = null;
    v._naPick = null;
    v.segmentIndices = [
        // a contact spanning 0..2 along y = 0
        { type: 'C', idx1: 0, idx2: 2, contactIdx1: 0, contactIdx2: 2 },
        // an ordinary residue off on its own
        { type: 'P', idx1: 3, idx2: 3 },
    ];
    // click the middle of the contact: both ends
    let pick = v.pickGroupAt(v.pickResidueAt(100, 0));
    if (pick.length !== 2 || !pick.includes(0) || !pick.includes(2)) {
        throw new Error('clicking the contact line picked ' + JSON.stringify(pick));
    }
    // now click the lone residue: just that one
    pick = v.pickGroupAt(v.pickResidueAt(300, 100));
    if (JSON.stringify(pick) !== '[3]') {
        throw new Error('after clicking elsewhere the pick was still widened to'
            + ' the contact: ' + JSON.stringify(pick));
    }
    // THE CASE THAT ACTUALLY BITES. A stale value only matters when the next
    // pick lands on an END of the old contact, and clicking near an end
    // normally hits the contact line too - so the contact is taken out of the
    // frame first (its far end no longer projected, as when it scrolls off or
    // is removed) and residue 0 clicked on its own. Cleared, that is one
    // residue; left standing, it widens to a contact that is no longer there.
    pick = v.pickGroupAt(v.pickResidueAt(100, 0));
    if (pick.length !== 2) throw new Error('the contact stopped being pickable');
    v.screenValid[2] = 0;
    pick = v.pickGroupAt(v.pickResidueAt(0, 0));
    if (JSON.stringify(pick) !== '[0]') {
        throw new Error('picked ' + JSON.stringify(pick) + ' for a lone residue'
            + ' - _pickedContact outlived the click that made it, so an endpoint'
            + ' is still being widened to a contact that is no longer drawn');
    }
});


t('each contact carries its own width, and the panel follows it', () => {
    // The Line Width control sets how heavy the BACKBONE is drawn; a contact is
    // an annotation over the structure, not part of it, so it keeps its own -
    // and its own is PER CONTACT, held in the entry's existing weight slot,
    // which the renderer already scales the stroke by.
    const objectsData = { obj: {} };
    const api = contactApi(objectsData);
    api.addSelectionContact([0, 3]);
    if (objectsData.obj.contacts[0][4] !== 1.0) {
        throw new Error('a new contact does not start at weight 1');
    }
    api.setSelectionContactWidth([0, 3], 2.4);
    if (objectsData.obj.contacts[0][4] !== 2.4) {
        throw new Error('the width did not reach the weight slot');
    }
    // ...and must not disturb the colour, which lives in the slot after it
    api.setSelectionContactColor([0, 3], '#00ff00');
    api.setSelectionContactWidth([0, 3], 0.5);
    const c = objectsData.obj.contacts[0];
    if (c[4] !== 0.5) throw new Error('the width was lost');
    if (!c[5] || c[5].g !== 255) throw new Error('changing the width dropped the colour');
    // the slider is offered only with a contact to size, and loads its value
    const withOne = panelRun([4, 5], new Set(), true);
    if (withOne.contactWidthSlider.hidden !== false) throw new Error('no width control for a contact');
    if (withOne.contactWidthSlider.value !== 1.5) {
        throw new Error('the slider shows ' + withOne.contactWidthSlider.value
            + ' rather than the contact\'s stored width - it would snap the'
            + ' contact to whatever the slider happened to be left at');
    }
    const without = panelRun([4, 5], new Set(), false);
    if (without.contactWidthSlider.hidden !== true) {
        throw new Error('a width control is offered with no contact to size');
    }
});


t('the contact row reads colour, Add, width, bin', () => {
    const cRow = L.selectionRows().find((r) => r.id === 'contactRow');
    if (!cRow) throw new Error('missing the contact row');
    // the colour item expands into three ids at build time; the ROW's order is
    // the item order, which is what this is about
    const got = cRow.items.map((i) => (i.kind === 'color' ? i.id + 'Button' : i.id));
    const want = ['contactColorButton', 'contactAddButton',
        'contactWidthSlider', 'contactDeleteButton'];
    for (const id of want) {
        if (!got.includes(id)) throw new Error('missing control: ' + id);
    }
    if (got.join(',') !== want.join(',')) {
        throw new Error('the contact row is out of order - colour, Add,'
            + ' the width, and the bin last: ' + got.join(', '));
    }
    const slider = cRow.items.find((i) => i.id === 'contactWidthSlider');
    // FULL WIDTH IS THE MAXIMUM: the slider takes a contact DOWN from the width
    // it is drawn at rather than letting it grow past it, so an annotation
    // cannot outweigh the structure it annotates.
    const max = [null, String(slider.max)];
    const min = [null, String(slider.min)];
    if (!max[1] || +max[1] !== 1) {
        throw new Error('the width slider maxes at ' + (max && max[1])
            + ' - full width is the maximum, and 1 is full width');
    }
    if (!min || !(+min[1] > 0) || !(+min[1] < 1)) {
        throw new Error('the width slider has no usable range below full width');
    }
});


t('a contact loaded from a contacts file is the same contact to the GUI', () => {
    // parseContactsFile writes the SAME entries the panel does - it has two
    // forms, "A 10 B 50 0.5" and the bare-index "10 50 0.5". The panel only
    // understood the first, so a file written in indices was invisible to it:
    // clicking the pair offered Add and made a duplicate, and Remove, colour
    // and width all failed to find it.
    const objectsData = { obj: {} };
    const api = contactApi(objectsData);
    // as the file loader produces it: positions 0 and 3, weight 0.5
    objectsData.obj.contacts = [[0, 3, 0.5]];
    if (!api.findContact([0, 3])) {
        throw new Error('a file-loaded contact in INDEX form is invisible to the'
            + ' panel - Add would duplicate it and Remove would miss it');
    }
    if (!api.findContact([3, 0])) throw new Error('not found with the pair reversed');
    if (api.findContact([0, 4])) throw new Error('matched a pair it does not join');
    // and Add must not duplicate one that came from a file
    api.addSelectionContact([0, 3]);
    if (objectsData.obj.contacts.length !== 1) {
        throw new Error('Add duplicated a contact that came from a file');
    }
    // removing and colouring reach it too
    api.setSelectionContactColor([0, 3], '#00ff00');
    const c = objectsData.obj.contacts[0];
    if (!c || !c[3] || c[3].g !== 255) {
        throw new Error('colour did not reach a file-loaded contact: '
            + JSON.stringify(c));
    }
    api.removeSelectionContact([0, 3]);
    if (objectsData.obj.contacts) throw new Error('a file-loaded contact could not be removed');
});


t('everything the selection panel sets is written to a saved session', () => {
    // Each of these is stored somewhere different, and the save path used to
    // name its fields ONE BY ONE - anything not listed was dropped in silence,
    // which happened three times in this codebase. There is one list now
    // (OBJECT_STATE in core/mol.js) and the save and the restore are each a
    // loop over it, so this checks the list and the two loops.
    const app = appSrc;
    const mol = L.src;
    const saved = app.slice(app.indexOf('const objToSave = {'),
        app.indexOf('const stateData', app.indexOf('const objToSave = {')));
    if (!/objectStateToJSON\(objectData\)/.test(saved)) {
        throw new Error('the save no longer walks the per-object field list');
    }
    if (!/objectStateFromJSON\(/.test(app)) {
        throw new Error('the restore no longer walks it');
    }
    for (const [what, field] of [
        ['contacts (with their colour and width inside)', 'contacts'],
        ['which residues show a side chain', 'sidechains'],
        ['per-residue side-chain colour', 'sidechain_color'],
        ['per-residue colour', 'color'],
        ['secondary-structure overrides', 'sse'],
        ['which nucleotides show a plate', 'bases'],
        ['which residues show element colours', 'elements'],
    ]) {
        if (!new RegExp("json: '" + field + "'").test(mol)) {
            throw new Error(what + ' is not in the field list, so a saved'
                + ' session drops it (json: ' + field + ')');
        }
    }
    // ...AND THE RULE THAT DIFFERS PER FIELD: a set whose absence means ALL
    // has to be written even when EMPTY - empty means "none of them" and
    // absent means "all of them", so dropping it inverts the feature.
    const rule = mol.slice(mol.indexOf('function objectStateToJSON('),
        mol.indexOf('function objectStateFromJSON('));
    if (!/f\.absent === 'none' && !v\.size/.test(rule)) {
        throw new Error('the save writes every empty set, or none of them -'
            + ' the two kinds need opposite treatment');
    }
    // the per-frame side-chain table rides on the frame, not the object
    if (!/frameData\.sidechains/.test(app) || !/reviveSidechainTable/.test(app)) {
        throw new Error('the side-chain atom table is not carried through a save');
    }
});


t('a contact is the same width in both styles, and neither follows Line Width', () => {
    // The two styles draw contacts through different code, so the width has to
    // be the same NUMBER in both or a contact changes weight when you switch -
    // which is the one thing this is for. The value is what tube used to draw
    // at its widest: the Line Width slider tops out at 4.7 and TYPE_BASELINES
    // gives a contact half of it.
    const cartoonSrc = L.cartoon;
    const line = cartoonSrc.split('\n').find((l) => l.trim().startsWith('const CONTACT_WIDTH ='));
    if (!line) throw new Error('CONTACT_WIDTH not found in cartoon/geom.js');
    const cartoonW = parseFloat(line.split('=')[1]);
    if (Math.abs(cartoonW - CONTACT_WIDTH_A) > 1e-9) {
        throw new Error('the cartoon draws contacts at ' + cartoonW + ' and tube at '
            + CONTACT_WIDTH_A + ' - a contact would change width when the style'
            + ' is switched');
    }
    // and it is HALF what tube used to draw at its widest: the Line Width
    // slider's maximum, times the 0.5 contact baseline, halved again
    // ...from the panel's own table, not from a page's markup: the panel is
    // built by parts/panel.js now and neither page carries it.
    const lwMax = Number(L.panelItems().lineWidthSlider.max);
    const want = lwMax * 0.5 / 2;
    if (Math.abs(CONTACT_WIDTH_A - want) > 1e-9) {
        throw new Error('a full-weight contact is ' + CONTACT_WIDTH_A + ', not '
            + want + ' (Line Width max ' + lwMax + ' x the 0.5 contact baseline,'
            + ' halved)');
    }
    // TUBE must not follow the control either: the multiplier divides it back
    // out, so the drawn width is constant
    const v = new Cls();
    v.typeWidthMultipliers = { C: 0.5, P: 1.0 };
    const drawn = (lw, weight) => {
        v.lineWidth = lw;
        return lw * v._calculateSegmentWidthMultiplier(null,
            { type: 'C', idx1: 0, idx2: 1, contactWeight: weight });
    };
    if (Math.abs(drawn(2.0, 1) - drawn(4.7, 1)) > 1e-9) {
        throw new Error('tube draws a contact at ' + drawn(2.0, 1) + ' and '
            + drawn(4.7, 1) + ' at the two ends of the Line Width control');
    }
    if (Math.abs(drawn(3.0, 1) - CONTACT_WIDTH_A) > 1e-9) {
        throw new Error('tube draws a full-weight contact at ' + drawn(3.0, 1)
            + ', not ' + CONTACT_WIDTH_A);
    }
    // its own weight still scales it, in both
    if (Math.abs(drawn(3.0, 0.5) - CONTACT_WIDTH_A / 2) > 1e-9) {
        throw new Error('the per-contact weight no longer scales the tube width');
    }
});


};

if (require.main === module) {
    module.exports();
    const { pass, fail } = require('../lib/lifted.js').getCounts();
    console.log(fail ? ('FAILURES ' + fail) : 'all ' + pass + ' checks passed');
    process.exit(fail ? 1 : 0);
}
