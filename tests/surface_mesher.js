// Unit tests for Mode A / Mode B heavy atoms, Gaussian surface mesher,
// sparse IDW surface projection, surface part cache/style, and point-cloud picking.
//
//   node tests/surface_mesher.js
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.dirname(__dirname);

const sandbox = {
    console,
    Math, Number, String, Boolean, Array, Object, Set, Map, WeakSet, WeakMap,
    JSON, RegExp, Error, TypeError, RangeError, Promise, Event: function Event() {},
    Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, ArrayBuffer, DataView,
    TextDecoder,
    performance: { now: () => Date.now() },
    setTimeout, clearTimeout,
    window: null,
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
    document: {
        createElement: () => ({ getContext: () => null, style: {}, appendChild() {}, setAttribute() {} }),
        addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
        querySelector: () => null, getElementById: () => null, body: { appendChild() {} },
    },
    SELECTOR_KEYS: ['object', 'chain', 'residues', 'range', 'type'],
    positionsFor: () => [],
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

for (const rel of [
    'src/io/math.js',
    'src/cartoon/geom_ss.js',
    'src/cartoon/geom_nucleic.js',
    'src/cartoon/geom_helpers.js',
    'src/cartoon/geom_sticks.js', 'src/cartoon/geom_run.js', 'src/cartoon/geom_palette.js',
    'src/cartoon/geom.js',
    'src/io/bcif.js',
    'src/core/debug.js',
    'src/io/sidechains.js',
    'src/io/parse_pdb.js',
    'src/io/parse_cif.js',
    'src/io/biounit.js',
    'src/io/parse.js',
    'src/io/parse_bcif.js',
    'src/surface/mesher.js',
    'src/parts/colormaps.js',
    'src/parts/clip.js',
    'src/parts/camera.js',
    'src/surface/cache.js',
    'src/parts/surface.js',
    'src/parts/pointcloud.js',
    'src/parts/shapes.js',
    'src/parts/labels.js',
    'src/parts/align.js',
]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sandbox, { filename: rel });
}

const mesher = sandbox.window.py2dmolSurfaceMesher;
assert(mesher && typeof mesher.collectModeAAtoms === 'function', 'mesher loaded');

function makeRenderer(frames) {
    class Renderer {
        constructor() {
            this.objectsData = {
                obj1: {
                    frames,
                    center: [0, 0, 0],
                    maxExtent: 30,
                },
            };
            this.currentObjectName = 'obj1';
            this.currentFrame = 0;
            this.viewerState = {
                rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                zoom: 1,
                center: { x: 0, y: 0, z: 0 },
                extent: 30,
                extentAspect: { x: 1, y: 1 },
                ortho: 1,
                focalLength: 200,
            };
            this.width = 600;
            this.height = 600;
            this.canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 600 }) };
            this.clipNear = null;
            this.clipFar = null;
            this.clipFade = 0.1;
            this.useGPU = true;
            this.drawMode = false;
            this.renders = [];
            this._disposed = false;
            this._cleanups = [];
        }
        _onDispose(fn) {
            if (this._disposed) { try { fn(); } catch (_) {} return; }
            this._cleanups.push(fn);
        }
        dispose() {
            this._disposed = true;
            for (const fn of this._cleanups.splice(0)) { try { fn(); } catch (_) {} }
            this._surfaceLayer = null;
            if (this._surfaceLayers) this._surfaceLayers.clear();
            this._surfaceLayers = null;
            this._surfMergedFrame = null;
            this._surfMergedCoords = null;
        }
        clipSlabOn() { return this.clipNear !== null && this.clipFar !== null && this.clipNear > this.clipFar; }
        render(reason) { this.renders.push(reason); }
        _parkedFrameIndex() { return this.currentFrame; }
        _resolvedFrame(o, idx) { return o.frames[idx]; }
        _computeViewCentre(o) {
            const c = (o && o.center) || [0, 0, 0];
            return { x: c[0], y: c[1], z: c[2] };
        }
        _viewHalfSpan(o) {
            const ext = this.viewerState.extent || (o && o.maxExtent) || 30;
            const z = (this.viewerState.zoom > 0) ? this.viewerState.zoom : 1;
            return { x: ext / z, y: ext / z };
        }
        _viewportScale(dw, dh, o) {
            const h = this._viewHalfSpan(o);
            return Math.min((dw * 0.85) / (h.x * 2), (dh * 0.85) / (h.y * 2));
        }
    }
    for (const part of sandbox.window.py2dmolMolParts || []) {
        Object.assign(Renderer.prototype, part.proto);
    }
    return new Renderer();
}

// 1. Mode A collectModeAAtoms: PRO N dedupe, cis-Pro, D-AA, breaks, nucleic, ligands, caOnly
{
    const frame = {
        coords: [
            [0, 0, 0], [3.8, 0.2, 0.1], [6.65, 0.3, 0.2], [10.45, 0.1, 0.0], // chain A (including 2.85 A cis-Pro step)
            [20, 0, 0], [23.8, 0, 0],                                        // chain break + D-AA end
            [0, 12, 0], [5.8, 12.2, 0.1],                                    // nucleic D
            [2, 2, 2], [4, 4, 4],                                            // ligand vs short peptide
        ],
        chains: ['A', 'A', 'A', 'A', 'A', 'A', 'B', 'B', 'L', 'P2'],
        position_types: ['P', 'P', 'P', 'P', 'P', 'P', 'D', 'D', 'L', 'L'],
        position_names: ['ALA', 'ARG', 'PRO', 'TYR', 'DAL', 'SER', 'DA', 'DT', 'ATP', 'ALA'],
        sidechains: {
            pos: new Int32Array([1, 2, 2, 3]),
            frameOf: new Int32Array([1, 2, 2, -1]),
            coef: new Float32Array([1.2, 0.5, 0.1,  1.1, 0.4, 0.2,  -1.1, -0.3, 0.2,  1.0, 0.0, 0.5]),
            onBackbone: new Uint8Array([0, 0, 1, 0]),
            names: ['CB', 'CB', 'N', 'CB'],
        },
    };
    const atomsExcl = mesher.collectModeAAtoms(frame, { excludeLigands: true });
    assert(atomsExcl.owners.length > 10, 'Mode A generates heavy atoms');
    assert.strictEqual(atomsExcl.caOnly, false, 'Sidechain coverage avoids global caOnly');
    // Ensure PRO N (onBackbone=1, name='N') at pos 2 is NOT duplicated by analytical peptide synthesis
    let proNOwner2 = 0;
    for (let i = 0; i < atomsExcl.owners.length; i++) {
        if (atomsExcl.owners[i] === 2) proNOwner2++;
    }
    // Owner 2 gets: CA + CB (sidechain) + N (sidechain) + C(2) + O(2) = 5 atoms (no duplicate N from step 1->2)
    assert.strictEqual(proNOwner2, 5, 'PRO onBackbone N deduplicated');

    const atomsIncl = mesher.collectModeAAtoms(frame, { excludeLigands: false });
    assert(atomsIncl.owners.includes(8) && atomsIncl.owners.includes(9), 'include all ligands when excludeLigands=false');

    const atomsPepOnly = mesher.collectModeAAtoms(frame, { excludeLigands: true, includeShortPeptides: true });
    assert(!atomsPepOnly.owners.includes(8) && atomsPepOnly.owners.includes(9), 'short peptide ALA included while ATP excluded');

    const caFrame = {
        coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 0, 0], [11.4, 0, 0]],
        chains: ['A', 'A', 'A', 'A'],
        position_types: ['P', 'P', 'P', 'P'],
        position_names: ['ALA', 'ARG', 'PHE', 'LEU'],
        sidechains: null,
    };
    const caOut = mesher.collectModeAAtoms(caFrame);
    assert.strictEqual(caOut.caOnly, true, 'Missing sidechains sets global caOnly=true');
}

// 2. Mode B keepHeavyAtoms: PDB, CIF (direct & fallback), BCIF, transform & subset/merge
{
    const pdb = [
        'ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 90.00           N',
        'ATOM      2  CA  ALA A   1       1.458   0.000   0.000  1.00 90.00           C',
        'ATOM      3  CA BALA A   1       9.999   9.999   9.999  0.50 90.00           C',
        'ATOM      4  C   ALA A   1       2.009   1.420   0.000  1.00 90.00           C',
        'ATOM      5  O   ALA A   1       1.251   2.390   0.000  1.00 90.00           O',
        'ATOM      6  CB AALA A   1       1.988  -0.770  -1.199  0.50 90.00           C',
        'ATOM      7  CB BALA A   1       9.888  -0.770  -1.199  0.50 90.00           C',
        'ATOM      8  HA  ALA A   1       1.800   0.000   1.000  1.00 90.00           H',
        'HETATM    9  O   HOH A  99      12.000  12.000  12.000  1.00 90.00           O',
        'ATOM     10  N   GLY A   2       3.320   1.520   0.000  1.00 90.00           N',
        'ATOM     11  CA  GLY A   2       4.000   2.800   0.000  1.00 90.00           C',
        'ATOM     12  C   GLY A   2       5.500   2.700   0.000  1.00 90.00           C',
        'END',
    ].join('\n');

    const pDefault = sandbox.parsePDB(pdb);
    const fDefault = sandbox.convertParsedToFrameData(pDefault.models[0], pDefault.modresMap);
    assert.strictEqual(fDefault.heavyAtoms, undefined, 'Default PDB conversion emits 0 heavyAtoms burden');

    const pHeavy = sandbox.parsePDB(pdb, { keepHeavyAtoms: true });
    const fHeavy = sandbox.convertParsedToFrameData(pHeavy.models[0], pHeavy.modresMap, null, false, pHeavy.conectMap, pHeavy.structConn, null, { keepHeavyAtoms: true });
    assert(fHeavy.heavyAtoms && fHeavy.heavyAtoms.owners.length === 8, `Expected 8 heavy atoms (HOH, H, alt B filtered), got ${fHeavy.heavyAtoms && fHeavy.heavyAtoms.owners.length}`);
    for (let i = 0; i < fHeavy.heavyAtoms.coords.length; i += 3) {
        assert(Math.abs(fHeavy.heavyAtoms.coords[i] - 9.999) > 0.2 && Math.abs(fHeavy.heavyAtoms.coords[i] - 9.888) > 0.2, 'AltLoc B filtered');
        assert(Math.abs(fHeavy.heavyAtoms.coords[i] - 12.0) > 0.5, 'HOH filtered');
    }

    // Align transform on heavyAtoms
    const alignPart = (sandbox.window.py2dmolMolParts || []).find((p) => p.name === 'align');
    const xf = { u: [0, -1, 0, 1, 0, 0, 0, 0, 1], t: [5, 0, 0] };
    const fTrans = alignPart.proto._transformedFrame(fHeavy, xf);
    assert(Math.abs(fTrans.heavyAtoms.coords[0] - 5.0) < 1e-5, 'heavyAtoms transformed cleanly');

    // CIF and BCIF from the fixtures tests/bcif.js reads (tests/fixtures/bcif/,
    // provenance in SOURCES.txt). These two read ../bcif-lite and were skipped,
    // silently, wherever that sibling checkout was missing: in CI, and in the
    // staged copy the gate runs in.
    const zlib = require('zlib');
    const fixture = (name) => {
        const gz = path.join(ROOT, 'tests', 'fixtures', 'bcif', name + '.gz');
        if (!fs.existsSync(gz)) throw new Error('missing fixture tests/fixtures/bcif/' + name + '.gz (see tests/fixtures/bcif/SOURCES.txt)');
        return zlib.gunzipSync(fs.readFileSync(gz));
    };

    // CIF both paths (direct & parseCIF)
    {
        const cifText = fixture('1cbs_updated.cif').toString('utf8');
        const cDef = sandbox.parseCIFFramesDirect(cifText, true);
        assert.strictEqual(cDef[0].heavyAtoms, undefined, 'Default CIF direct emits 0 heavyAtoms burden');
        const cHeavy = sandbox.parseCIFFramesDirect(cifText, true, { keepHeavyAtoms: true });
        assert(cHeavy[0].heavyAtoms && cHeavy[0].heavyAtoms.owners.length > cHeavy[0].coords.length * 4, 'Mode B CIF keeps backbone+sidechain heavy atoms');
        const cParse = sandbox.parseCIF(cifText, { keepHeavyAtoms: true });
        const cConv = sandbox.convertParsedToFrameData(cParse.models[0], null, cParse.chemCompMap, false, cParse.conectMap, cParse.structConn, cParse.chemCompBondMap, { keepHeavyAtoms: true });
        assert.strictEqual(cConv.heavyAtoms.owners.length, cHeavy[0].heavyAtoms.owners.length, 'parseCIF vs direct CIF heavy atom count parity');
    }

    // BCIF direct path
    {
        const bcifBytes = fixture('1cbs_full.bcif');
        const bDef = sandbox.parseBcifFramesDirect(bcifBytes, true);
        assert.strictEqual(bDef[0].heavyAtoms, undefined, 'Default BCIF emits 0 heavyAtoms burden');
        const bHeavy = sandbox.parseBcifFramesDirect(bcifBytes, true, { keepHeavyAtoms: true });
        assert(bHeavy[0].heavyAtoms && bHeavy[0].heavyAtoms.owners.length > bHeavy[0].coords.length * 4, 'Mode B BCIF keeps full heavy atoms');
    }
}

// 3. Gaussian Surface Nets mesher invariants: EXP_LUT boundary, max weight owner, Uint16/32 split, CCW winding, AO, large-chain guard
{
    const coords = [];
    const owners = [];
    const chains = [];
    for (let i = 0; i < 14; i++) {
        const a = i * 0.45;
        coords.push(Math.cos(a) * 4.5, Math.sin(a) * 4.5, (i - 7) * 0.8);
        owners.push(i);
        chains.push(0);
    }
    const mesh = mesher.buildGaussianSurface({
        coords: new Float32Array(coords),
        owners: new Int32Array(owners),
        chains: new Uint16Array(chains),
        chainNames: ['A'],
        nResidues: 14,
    }, { sigma: 1.9, iso: 0.9, spacing: 1.1 });
    assert(mesh && mesh.vertexCount > 50 && mesh.triCount > 80, 'Valid Gaussian surface generated');
    assert.strictEqual(mesh.indexBits, 16, 'Uint16Array used below 65535 vertices');
    assert(mesh.indices instanceof Uint16Array);
    // Verify valid owner IDs and normalized octahedral normals + outward CCW triangle orientation
    let validOwners = 0;
    for (let i = 0; i < mesh.vertexCount; i++) {
        if (mesh.resIds[i] >= 0) validOwners++;
        assert(mesh.enclosure[i * 4] >= 0 && mesh.enclosure[i * 4] <= 255);
    }
    assert.strictEqual(validOwners, mesh.vertexCount, 'Every surface vertex attributed to an owning residue via W[corner]');
    // Decode octahedral normal for first triangle and check CCW orientation
    let ccwCount = 0;
    const decodeOct = (ox, oy) => {
        let nx = ox / 32767, ny = oy / 32767, nz = 1 - Math.abs(nx) - Math.abs(ny);
        if (nz < 0) {
            const ax = nx, ay = ny;
            nx = (1 - Math.abs(ay)) * (ax >= 0 ? 1 : -1);
            ny = (1 - Math.abs(ax)) * (ay >= 0 ? 1 : -1);
        }
        const l = Math.hypot(nx, ny, nz) || 1;
        return [nx / l, ny / l, nz / l];
    };
    const triSamples = Math.min(mesh.triCount, 120);
    for (let t = 0; t < triSamples; t++) {
        const a = mesh.indices[t * 3], b = mesh.indices[t * 3 + 1], c = mesh.indices[t * 3 + 2];
        const ux = mesh.positions[b * 3] - mesh.positions[a * 3];
        const uy = mesh.positions[b * 3 + 1] - mesh.positions[a * 3 + 1];
        const uz = mesh.positions[b * 3 + 2] - mesh.positions[a * 3 + 2];
        const vx = mesh.positions[c * 3] - mesh.positions[a * 3];
        const vy = mesh.positions[c * 3 + 1] - mesh.positions[a * 3 + 1];
        const vz = mesh.positions[c * 3 + 2] - mesh.positions[a * 3 + 2];
        const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
        const na = decodeOct(mesh.normalsOct[a * 2], mesh.normalsOct[a * 2 + 1]);
        if (fx * na[0] + fy * na[1] + fz * na[2] >= -1e-5) ccwCount++;
    }
    assert.strictEqual(ccwCount, triSamples, 'All triangles maintain outward CCW winding');

    // Large-chain inflation guard test (huge bounding box with tight maxPoints)
    const huge = mesher.buildGaussianSurface({
        coords: new Float32Array([
            0, 0, 0, 1.5, 0, 0, 0, 1.5, 0, 1.5, 1.5, 0,
            240, 0, 0, 241.5, 0, 0, 0, 240, 0, 0, 0, 240,
        ]),
        owners: new Int32Array([0, 0, 0, 0, 1, 2, 3, 4]),
        chains: new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0]),
        chainNames: ['A'],
        nResidues: 1000,
    }, { sigma: 1.9, spacing: 1.1, maxPoints: 30000 });
    assert(huge && huge.vertexCount > 0, 'Large-chain h/sigma inflation still closes islands without holes');
}

// 4. Cached softened IDW projection invariant across NaN channels
{
    const surfPos = new Float32Array([0, 0, 0, 3, 0, 0]);
    const surfCtr = [0, 0, 0];
    const cloudPos = new Float32Array([0.1, 0, 0, 1.0, 0, 0, 3.1, 0, 0]);
    const chanA = new Float32Array([NaN, 10.0, 20.0]);
    const chanB = new Float32Array([50.0, 10.0, 20.0]);
    const rA = mesher.projectPointsToSurface(surfPos, surfCtr, cloudPos, chanA, { returnWeights: true, cutoff: 2.0 });
    assert(Number.isFinite(rA.values[0]) && Math.abs(rA.values[0] - 10.0) < 1e-4, `Channel A ignores NaN point without NaN bleed (got ${rA.values[0]})`);
    const rB = mesher.projectPointsToSurface(surfPos, surfCtr, null, chanB, { weights: rA.weights });
    // Nearest neighbor point 0 (0.1 A away) has finite value 50 in chanB, must dominate over point 1 (1.0 A away)
    assert(rB.values[0] > 42.0, `Cached geometric weights still preserve point 0 for channel B (${rB.values[0]})`);
}

// 5. PointCloud + Surface part integration, signed/high categories, NaN filter & 3D-DDA picking
(async () => {
    const r = makeRenderer([{
        coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 0, 0], [11.4, 0, 0]],
        chains: ['A', 'A', 'A', 'A'],
        position_types: ['P', 'P', 'P', 'P'],
        position_names: ['ALA', 'ARG', 'PHE', 'LEU'],
    }]);

    // Default opacity check + negative/high category IDs
    const sSphere = r.setPointCloud('p2rank', {
        positions: [[0, 0, 5], [0, 0, -5], [6, 0, 0], [0, 0, 12]],
        channels: { prob: [0.9, 0.2, NaN, 0.95] },
        categories: { pocket: { ids: [-42, 1024, 5, 7], labels: { '-42': 'pocket-neg', 1024: 'pocket-high' } } },
        activeChannel: 'prob',
        activeCategory: 'pocket',
    });
    assert.strictEqual(sSphere.opacity, 1.0, 'Default sphere opacity is 1.0');
    const sGlow = r.setPointCloud('glow', { positions: [[1, 1, 1]], shape: 'glow' });
    assert.strictEqual(sGlow.opacity, 0.55, 'Default glow opacity is 0.55');
    r.removePointCloud('glow');

    // Ortho centered ray at (300, 300) hits frontmost z=+12 (index 3)
    const hit1 = r.pickPointCloud(300, 300, { cloudId: 'p2rank' });
    assert(hit1 && hit1.index === 3 && hit1.categories.pocket.id === 7, 'Frontmost point along Z axis picked');

    // Clip slab hides point index 3 (vz=12 > clipNear=8) -> picks index 0 (vz=5)
    r.clipNear = 8; r.clipFar = -2;
    const hit2 = r.pickPointCloud(300, 300, { cloudId: 'p2rank' });
    assert(hit2 && hit2.index === 0 && hit2.categories.pocket.id === -42, 'Clip slab respected and negative category ID mapped cleanly');

    // Category hide on -42 falls through to index 1 (pocket 1024, vz=-5) when clip widens
    r.clipFar = -10;
    r.setPointCloudCategoryState('p2rank', { visible: { '-42': false } });
    const hit3 = r.pickPointCloud(300, 300, { cloudId: 'p2rank' });
    assert(hit3 && hit3.index === 1 && hit3.categories.pocket.id === 1024, 'High category ID 1024 picked after hiding -42');

    // Scalar filter [0.5, 1.0] rejects index 1 (0.2) -> null
    r.updatePointCloudStyle('p2rank', { filterRange: [0.5, 1.0] });
    const hit4 = r.pickPointCloud(300, 300, { cloudId: 'p2rank' });
    assert.strictEqual(hit4, null, 'Scalar filter range hides filtered point in picking');

    // NaN at index 2 [6,0,0] must NEVER pass filter
    const scX = 300 + 6 * r._viewportScale(600, 600, r.objectsData.obj1);
    assert.strictEqual(r.pickPointCloud(scX, 300, { cloudId: 'p2rank' }), null, 'NaN scalar value rejected by range filter');

    // Sync surface build + updateSurfaceStyle cache reuse + point cloud projection
    const mesh = await r.setSurface({ preset: 'coarse', sync: true });
    assert(mesh && mesh.vertexCount > 0, 'setSurface built mesh synchronously');
    const prevRenders = r.renders.length;
    r.updateSurfaceStyle({ opacity: 0.45, colorMode: 'solid' });
    assert.strictEqual(r.getSurface().opacity, 0.45, 'updateSurfaceStyle updated opacity');
    assert.strictEqual(r.renders[r.renders.length - 1], 'surface-style', 'Paint-only change avoided rebuild');
    const proj = await r.projectPointCloudToSurface('p2rank', 'prob', { sync: true });
    assert(proj && proj.values.length === mesh.vertexCount, 'Point cloud projected onto surface vertices');
    r.clearSurface();
    assert.strictEqual(r.getSurface(), null, 'clearSurface removed active surface');

    // 6. M2 mesher guards (spacing<=0, maxPoints<=0, NaN/outlier coordinates)
    const sampleAtomData = {
        coords: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2]),
        owners: new Int32Array([0, 0, 1, 1]),
        chains: new Uint16Array([0, 0, 0, 0]),
        chainNames: ['A'],
        nResidues: 2,
    };
    assert.strictEqual(mesher.buildGaussianSurface(sampleAtomData, { maxPoints: 0 }), null, 'maxPoints: 0 returns null');
    assert.strictEqual(mesher.buildGaussianSurface(sampleAtomData, { maxPoints: -3 }), null, 'maxPoints: -3 returns null');
    const clampedMesh = mesher.buildGaussianSurface(sampleAtomData, { spacing: -1, sigma: 0, iso: -2 });
    assert(clampedMesh && clampedMesh.vertexCount > 0, 'Non-positive spacing/sigma/iso clamp safely');
    const outlierMesh = mesher.buildGaussianSurface({
        coords: new Float32Array([0, 0, 0, 1.5, 0, 0, 1e4, 0, 0, NaN, 0, 0]),
        owners: new Int32Array([0, 0, 1, 2]),
        chains: new Uint16Array([0, 0, 0, 0]),
        chainNames: ['A'],
        nResidues: 3,
    }, { spacing: 1.2, maxPoints: 4000 });
    assert(outlierMesh && Number.isFinite(outlierMesh.positions[0]), 'Outlier / NaN atoms terminate cleanly with finite vertices');

    // 7. M1 in-flight race & error latch clear + H6 explicit atom content stamp
    let resolveAsyncBuild;
    sandbox.window.py2dmolWorkers = {
        isSupported: () => true,
        buildSurfaceAsync: () => new Promise((resolve) => { resolveAsyncBuild = resolve; }),
        projectToSurfaceAsync: async () => null,
    };
    const pBuild = r.setSurface({ preset: 'standard', sync: false });
    assert.strictEqual(r.getSurface().building, true, 'Surface marked building while worker in-flight');
    r.updateSurfaceStyle({ opacity: 0.33 });
    resolveAsyncBuild(mesh);
    await pBuild;
    assert.strictEqual(r.getSurface().building, false, 'Building cleared after resolution');
    assert.strictEqual(r.getSurface().opacity, 0.33, 'In-flight updateSurfaceStyle preserved');

    sandbox.window.py2dmolWorkers = {
        isSupported: () => true,
        buildSurfaceAsync: async () => { throw new Error('boom-worker'); },
    };
    await assert.rejects(() => r.setSurface({ preset: 'detailed', sync: false }), /boom-worker/);
    assert.strictEqual(r.getSurface().building, false, 'Building latch cleared on worker error');
    delete sandbox.window.py2dmolWorkers;

    const expA = await r.setSurface({
        atoms: [[0, 0, 0], [3, 0, 0], [6, 0, 0], [0, 3, 0], [6, 0, 0]],
        atomChains: ['A', 'A', 'B', 'B', 'A'],
        sync: true,
    });
    const expB = await r.setSurface({
        atoms: [[0, 0, 0], [3, 4, 0], [6, -4, 0], [0, 3, 0], [6, 0, 0]],
        atomChains: ['A', 'A', 'B', 'B', 'A'],
        sync: true,
    });
    assert(expA && expB && Math.hypot(expA.positions[0] - expB.positions[0], expA.positions[1] - expB.positions[1], expA.positions[2] - expB.positions[2]) > 0.1,
        'H6: identical length/endpoints explicit atom arrays produce distinct surface meshes');

    // 8. M4 multi-object shownObjects merge
    const rMulti = makeRenderer([{
        coords: [[0, 0, 0], [3.8, 0, 0]],
        chains: ['A', 'A'],
        position_types: ['P', 'P'],
        position_names: ['ALA', 'GLY'],
    }]);
    rMulti.objectsData.obj2 = {
        frames: [{
            coords: [[0, 12, 0], [3.8, 12, 0]],
            chains: ['B', 'B'],
            position_types: ['P', 'P'],
            position_names: ['VAL', 'LEU'],
        }],
        center: [0, 6, 0],
        maxExtent: 30,
    };
    rMulti.shownObjects = new Set(['obj1', 'obj2']);
    rMulti._mergeObjects = (names) => {
        const coords = [], chains = [], position_types = [], position_names = [];
        for (const nm of names) {
            const f = rMulti.objectsData[nm].frames[0];
            coords.push(...f.coords);
            chains.push(...f.chains);
            position_types.push(...f.position_types);
            position_names.push(...f.position_names);
        }
        return { coords, chains, position_types, position_names, sidechains: null };
    };
    const multiMesh = await rMulti.setSurface({ preset: 'coarse', sync: true });
    let maxResId = -1;
    for (let i = 0; i < multiMesh.resIds.length; i++) if (multiMesh.resIds[i] > maxResId) maxResId = multiMesh.resIds[i];
    assert(maxResId >= 2, `M4: merged shownObjects surface includes residues from obj2 (maxResId=${maxResId})`);

    // 9. M9 non-GPU / drawMode warnings + M11 weight cache validation
    const rCpu = makeRenderer(r.objectsData.obj1.frames);
    rCpu.useGPU = false;
    assert.strictEqual(await rCpu.setSurface({ sync: true }), null, 'setSurface returns null when useGPU=false');
    assert.strictEqual(rCpu.setPointCloud('p', { positions: [[0, 0, 0]] }), null, 'setPointCloud returns null when useGPU=false');
    rCpu.useGPU = true;
    rCpu.drawMode = true;
    assert.strictEqual(await rCpu.setSurface({ sync: true }), null, 'setSurface returns null when drawMode=true');
    assert.strictEqual(rCpu.setPointCloud('p', { positions: [[0, 0, 0]] }), null, 'setPointCloud returns null when drawMode=true');

    const wSurf = new Float32Array([0, 0, 0]);
    const wCloud = new Float32Array([0.1, 0, 0, 3.0, 0, 0]);
    const wVals = new Float32Array([10.0, 50.0]);
    const wOut1 = mesher.projectPointsToSurface(wSurf, [0, 0, 0], wCloud, wVals, { returnWeights: true, cutoff: 1.0, maxK: 1 });
    assert(Math.abs(wOut1.values[0] - 10.0) < 1e-4);
    const wOut2 = mesher.projectPointsToSurface(wSurf, [0, 0, 0], wCloud, wVals, { weights: wOut1.weights, cutoff: 4.0, maxK: 2 });
    assert(wOut2.values[0] > 10.1, 'M11: incompatible cutoff/maxK ignores stale cached weights and recomputes');

    // 10. H3 off-centre zoom pick, L3 input validation, L4 tHit ordering, L5 filtered nResidues
    assert.throws(() => r.setPointCloud('nullch', { positions: [[0, 0, 0]], channels: { p: null } }), TypeError);
    assert.throws(() => r.setPointCloud('nancat', { positions: [[0, 0, 0]], categories: { c: { ids: [NaN] } } }), RangeError);
    assert.throws(() => r.setPointCloud('bigintcat', { positions: [[0, 0, 0]], categories: { c: { ids: [1e12] } } }), RangeError);
    const safeCloud = r.setPointCloud('safeProto', {
        positions: [[8, 4, 0]],
        radius: 0.7,
        channels: { __proto__: [1.5], constructor: [2.5] },
    });
    assert(safeCloud && safeCloud.count === 1, 'Reserved property names handled safely in channels');
    r.clipNear = null; r.clipFar = null;
    r.viewerState.zoom = 1.5;
    const zScale = r._viewportScale(600, 600, r.objectsData.obj1);
    const hitOff = r.pickPointCloud(300 + 8 * zScale, 300 - 4 * zScale, { cloudId: 'safeProto', minPickPx: 3 });
    assert(hitOff && hitOff.cloudId === 'safeProto' && hitOff.index === 0, 'H3: off-centre zoom pick hits using 0.85 padding');

    // L4 depth tie/tHit ordering + front vs scene precedence
    r.viewerState.zoom = 1.0;
    r.setPointCloud('orderTest', { positions: [[0, 0, 1], [0, 0, 3]], radius: 2.0, depthMode: 'scene' });
    const hitSceneClose = r.pickPointCloud(300, 300, { cloudId: 'orderTest' });
    assert.strictEqual(hitSceneClose.index, 1, 'L4: closer point (smallest tHit) wins within scene depthMode');
    r.setPointCloud('frontOverlay', { positions: [[0, 0, -5]], radius: 1.0, depthMode: 'front' });
    const hitFront = r.pickPointCloud(300, 300);
    assert.strictEqual(hitFront.cloudId, 'frontOverlay', 'L4: front depthMode overlays scene clouds');

    const modeAExcl = mesher.collectModeAAtoms({
        coords: [[0, 0, 0], [3.8, 0, 0], [10, 0, 0]],
        chains: ['A', 'A', 'L'],
        position_types: ['P', 'P', 'L'],
        position_names: ['ALA', 'GLY', 'ATP'],
        sidechains: null,
    }, { excludeLigands: true });
    assert.strictEqual(modeAExcl.nResidues, 2, 'L5: nResidues reflects retained residue count');

    // L4 exact sphere intersection strictly outranks tolerance-only nearer sphere
    r.viewerState.ortho = 1;
    r.viewerState.zoom = 1.0;
    r.viewerState.extent = 100;
    // Ray along -Z through (0, 0): sphere 0 at z=+10 has radius 0.1 (only tolerance hits), sphere 1 at z=-5 has radius 2.0 (exact core hit)
    r.setPointCloud('exactVsTol', {
        positions: [[1.5, 0, 10], [0.2, 0, -5]],
        radius: [0.1, 2.0],
        depthMode: 'scene',
    });
    const exactHit = r.pickPointCloud(300, 300, { cloudId: 'exactVsTol', pickRadiusScale: 1.0, minPickPx: 12 });
    assert(exactHit && exactHit.index === 1, `L4: exact sphere hit must outrank nearer tolerance-only hit (got ${exactHit && exactHit.index})`);

    // L4 wide-zoom / large-radius linear fallback completes reasonably fast (< 500 ms) on 20,000 points
    const nBig = 20000;
    const bigPts = new Float32Array(nBig * 3);
    for (let i = 0; i < nBig; i++) {
        bigPts[i * 3] = (i % 200) - 100;
        bigPts[i * 3 + 1] = Math.floor(i / 200) - 50;
        bigPts[i * 3 + 2] = (i % 5) * 0.2;
    }
    bigPts[0] = 0; bigPts[1] = 0; bigPts[2] = 5;
    r.viewerState.extent = 2000;
    r.viewerState.zoom = 0.25;
    r.setPointCloud('wideBig', { positions: bigPts, radius: 300.0 });
    const tPick0 = Date.now();
    const wideHit = r.pickPointCloud(300, 300, { cloudId: 'wideBig' });
    const pickElapsed = Date.now() - tPick0;
    assert(wideHit && wideHit.cloudId === 'wideBig', 'L4: wide-zoom linear fallback finds valid hit');
    assert(pickElapsed < 500, `L4: wide-zoom linear fallback took too long (${pickElapsed}ms)`);

    // L5: explicitAtoms.nResidues preserved through _filterHeavyAtoms
    r.viewerState.extent = 30;
    r.viewerState.zoom = 1.0;
    const expMeshRes = await r.setSurface({
        atoms: [[0, 0, 0], [1.5, 0, 0], [0, 1.5, 0], [0, 0, 1.5]],
        atomChains: ['A', 'A', 'A', 'A'],
        excludeLigands: false,
        sync: true,
    });
    assert(expMeshRes && expMeshRes.vertexCount > 0, 'L5: explicit atoms mesh builds cleanly');
    const explicitHeavyNRes = sandbox.window.py2dmolMolParts.find((p) => p.name === 'surface');
    assert(explicitHeavyNRes);
    {
        const rExp = makeRenderer([{
            coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 0, 0]],
            chains: ['A', 'A', 'A'],
            position_types: ['P', 'P', 'P'],
            position_names: ['ALA', 'GLY', 'VAL'],
            heavyAtoms: {
                coords: new Float32Array([0, 0, 0, 3, 0, 0, 0, 3, 0, 0, 0, 3]),
                owners: new Int32Array([0, 1, 2, 2]),
                chains: new Uint16Array([0, 0, 0, 0]),
                chainNames: ['A'],
                nResidues: 42,
            },
        }]);
        const origBuildSurface = mesher.buildGaussianSurface;
        let seenNResidues = -1;
        mesher.buildGaussianSurface = (atomData, opts) => {
            seenNResidues = atomData && atomData.nResidues;
            return origBuildSurface(atomData, opts);
        };
        try {
            const built = await rExp.setSurface({ excludeLigands: false, sync: true });
            assert(built && built.vertexCount > 0);
            assert.strictEqual(seenNResidues, 42, 'L5: explicit heavyAtoms.nResidues preserved instead of overwritten');
        } finally {
            mesher.buildGaussianSurface = origBuildSurface;
        }
    }

    // L5: sparse IDW coarse occupancy precheck matches dense brute-force IDW
    {
        const sPos = new Float32Array([0, 0, 0, 50, 0, 0, 100, 100, 100]);
        const cPos = new Float32Array([0.5, 0, 0, 49.5, 0, 0]);
        const cVal = new Float32Array([1.0, 9.0]);
        const out = mesher.projectPointsToSurface(sPos, null, cPos, cVal, { cutoff: 2.0, maxK: 4 });
        assert(Math.abs(out.values[0] - 1.0) < 1e-5, 'L5 sparse precheck: near cloud point 0');
        assert(Math.abs(out.values[1] - 9.0) < 1e-5, 'L5 sparse precheck: near cloud point 1');
        assert(Number.isNaN(out.values[2]), 'L5 sparse precheck: far surface vertex skipped cleanly');
    }

    // L5: mol.js _remapHeavyAtoms handles > 65535 chains via Uint32Array
    {
        const L = require('./lift.js');
        const body = L.method('_remapHeavyAtoms');
        assert(/Uint32Array/.test(body), 'L5: _remapHeavyAtoms selects Uint32Array when chain count > 65535');
        const obj = vm.runInContext(`({ ${body} })`, sandbox);
        const nCh = 65537;
        const coords = new Float32Array(nCh * 3);
        const owners = new Int32Array(nCh);
        const chains = new Uint32Array(nCh);
        const chainNames = new Array(nCh);
        const selected = new Array(nCh);
        for (let i = 0; i < nCh; i++) {
            owners[i] = i;
            chains[i] = i;
            chainNames[i] = 'C' + i;
            selected[i] = i;
        }
        const remapped = obj._remapHeavyAtoms({ coords, owners, chains, chainNames }, selected);
        assert(remapped && remapped.chains instanceof sandbox.Uint32Array, 'L5: > 65535 chains produces Uint32Array');
        assert.strictEqual(remapped.chains[nCh - 1], nCh - 1);
    }

    // P1: explicit palette coloring, multi-chain object normalization & adaptSmall tightness/blobbiness
    {
        const mkCluster = (cx) => {
            const pts = [];
            for (let dx of [-0.6, 0.6]) for (let dy of [-0.6, 0.6]) for (let dz of [-0.6, 0.6]) {
                pts.push(cx + dx, dy, dz);
            }
            return pts;
        };
        const twoCoords = new Float32Array(mkCluster(-12).concat(mkCluster(12)));
        const twoOwners = new Int32Array([1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2]);
        const twoChains = ['P1', 'P1', 'P1', 'P1', 'P1', 'P1', 'P1', 'P1', 'P2', 'P2', 'P2', 'P2', 'P2', 'P2', 'P2', 'P2'];

        const palMesh = await r.setSurface({
            atomSource: 'explicit',
            atoms: twoCoords,
            owners: twoOwners,
            chains: twoChains,
            palette: { 1: '#d96b27', 2: '#2b82b8' },
            sigma: 0.68,
            iso: 0.80,
            spacing: 0.38,
            adaptSmall: false,
            sync: true,
        });
        assert(palMesh && palMesh.vertexCount > 0, 'P1: explicit palette surface builds mesh');
        const stInfo = r.getSurface();
        assert.strictEqual(stInfo.colorMode, 'palette', 'P1: palette option defaults colorMode to palette');
        assert.strictEqual(stInfo.hasPalette, true, 'P1: getSurface reports hasPalette=true');
        assert.strictEqual(stInfo.adaptSmall, false, 'P1: getSurface reports adaptSmall=false');

        let seen1 = false, seen2 = false;
        for (let i = 0; i < palMesh.resIds.length; i++) {
            if (palMesh.resIds[i] === 1) seen1 = true;
            if (palMesh.resIds[i] === 2) seen2 = true;
        }
        assert(seen1 && seen2, 'P1: vertex resIds preserve both explicit pocket owners 1 and 2');

        const pv0 = r._surfaceLayer.paletteVersion;
        const okStyle = r.updateSurfaceStyle({ palette: { 1: '#cc2222', 2: '#2255cc' } });
        assert(okStyle, 'P1: updateSurfaceStyle with palette returns true');
        assert.strictEqual(r._surfaceLayer.mesh, palMesh, 'P1: palette recolor reuses existing mesh without rebuild');
        assert(r._surfaceLayer.paletteVersion > pv0, 'P1: paletteVersion incremented on style update');

        // Object form with Int32Array chains (no chainNames) keeps separate chains across X gap
        const objMesh = await r.setSurface({
            atomSource: 'explicit',
            atoms: {
                coords: twoCoords,
                owners: twoOwners,
                chains: new Int32Array([1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2]),
            },
            sigma: 0.85,
            iso: 0.85,
            spacing: 0.45,
            adaptSmall: false,
            sync: true,
        });
        assert(objMesh && objMesh.vertexCount > 0, 'P1: explicit object atoms with TypedArray chains builds');
        let minX = Infinity, maxX = -Infinity;
        for (let i = 0; i < objMesh.vertexCount; i++) {
            const x = objMesh.positions[i * 3] + objMesh.centre[0];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
        }
        assert(minX < -10 && maxX > 10, `P1: object-form explicit chains keeps both separated clusters (${minX}..${maxX})`);

        // Tight vs blobby with adaptSmall: false produces strictly larger blobby bounding span
        const oneCoords = new Float32Array(mkCluster(0));
        const oneOwners = new Int32Array(8).fill(1);
        const tightMesh = await r.setSurface({
            atomSource: 'explicit',
            atoms: oneCoords,
            owners: oneOwners,
            sigma: 0.62,
            iso: 0.80,
            spacing: 0.38,
            adaptSmall: false,
            sync: true,
        });
        const blobbyMesh = await r.setSurface({
            atomSource: 'explicit',
            atoms: oneCoords,
            owners: oneOwners,
            sigma: 2.1,
            iso: 0.55,
            spacing: 0.78,
            adaptSmall: false,
            sync: true,
        });
        const xSpan = (m) => {
            let lo = Infinity, hi = -Infinity;
            for (let i = 0; i < m.vertexCount; i++) {
                const x = m.positions[i * 3] + m.centre[0];
                if (x < lo) lo = x;
                if (x > hi) hi = x;
            }
            return hi - lo;
        };
        const tightSpan = xSpan(tightMesh);
        const blobbySpan = xSpan(blobbyMesh);
        assert(blobbySpan > tightSpan + 1.5, `P1: blobby surface spans further than tight (${tightSpan.toFixed(2)} -> ${blobbySpan.toFixed(2)})`);
        r.clearSurface();
    }

    // 7. Colormap registry, reversed LUTs, custom specs & multi-surface + category state (Items 1 & 3)
    {
        const cm = sandbox.window.py2dmolColormaps;
        assert(cm && cm.listColormaps().includes('rdbu') && cm.listColormaps().includes('viridis'), 'built-in colormaps loaded');
        const cNeg = cm.sampleColormapRgba('rdbu', 0, false);
        const cPos = cm.sampleColormapRgba('rdbu', 1, false);
        assert(cNeg[0] > cNeg[2] + 80, 'rdbu t=0 is red-negative by default');
        assert(cPos[2] > cPos[0] + 80, 'rdbu t=1 is blue-positive by default');
        const cRev = cm.sampleColormapRgba('rdbu_r', 0, false);
        assert(cRev[2] > cRev[0] + 80, 'rdbu_r reverses endpoints cleanly');

        cm.registerColormap('customPairs', [[0, '#ff000080'], [1, '#00ff00ff']]);
        const info = cm.resolveColormap('customPairs', false);
        assert.strictEqual(info.hasAlpha, true, 'custom colormap preserves stop alpha');
        assert.strictEqual(info.lut[3], 128, 'custom LUT t=0 preserves 0x80 alpha');
        cm.registerColormap('customFn', (t) => [Math.round(t * 255), 100, 200, 255]);
        assert.strictEqual(cm.sampleColormapRgba('customFn', 1.0)[0], 255);

        const mkAtoms = (cx) => {
            const out = [];
            for (const x of [-0.6, 0.6]) for (const y of [-0.6, 0.6]) for (const z of [-0.6, 0.6]) out.push(cx + x, y, z);
            return out;
        };
        const rM = makeRenderer([{ coords: [[0, 0, 0]], chains: ['A'], position_types: ['P'], position_names: ['ALA'] }]);
        const m1 = await rM.setSurface('skin', {
            atoms: new Float32Array(mkAtoms(0)), owners: new Int32Array(8).fill(0), chains: Array(8).fill('A'),
            style: 'fresnel', opacity: 0.28, order: 2, sigma: 0.9, iso: 0.8, spacing: 0.45, adaptSmall: false, sync: true,
        });
        const m2 = await rM.setSurface('pockets', {
            atoms: new Float32Array(mkAtoms(-8).concat(mkAtoms(8))),
            owners: new Int32Array([1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2]),
            chains: ['P1', 'P1', 'P1', 'P1', 'P1', 'P1', 'P1', 'P1', 'P2', 'P2', 'P2', 'P2', 'P2', 'P2', 'P2', 'P2'],
            palette: { 1: '#e11d48', 2: '#2563eb' },
            scalarOpacity: { min: 0.1, max: 1.0, discardBelow: 0.2 },
            reverse: true,
            order: 1, sigma: 0.75, iso: 0.8, spacing: 0.42, adaptSmall: false, sync: true,
        });
        assert(m1 && m2, 'multi-surface concurrent build succeeds');
        const allSurf = rM.getSurfaces();
        assert(allSurf.skin && allSurf.pockets, 'getSurfaces reports both named slots');
        assert.strictEqual(allSurf.pockets.reverse, true);
        assert(allSurf.pockets.scalarOpacity && allSurf.pockets.scalarOpacity.discardBelow === 0.2);

        const pvBefore = rM._surfaceLayers.get('pockets').paletteVersion;
        assert(rM.setSurfaceCategoryState('pockets', { visible: { 1: false }, opacity: { 2: 0.55 }, colors: { 2: '#10b981' } }));
        const pocketSt = rM._surfaceLayers.get('pockets');
        assert.strictEqual(pocketSt.mesh, m2, 'setSurfaceCategoryState mutates visibility/opacity/palette with zero remesh');
        assert(pocketSt.paletteVersion > pvBefore);
        assert.strictEqual(pocketSt.categoryVisible[1], false);
        assert(Math.abs(pocketSt.categoryOpacity[2] - 0.55) < 1e-6);

        assert.strictEqual(rM.removeSurface('skin'), true);
        assert(!rM.getSurface('skin') && rM.getSurface('pockets'), 'removeSurface removes only named slot');
        rM.clearSurface();
        assert.strictEqual(Object.keys(rM.getSurfaces()).length, 0);
    }

    // 8. Scalar-field isosurface mesher (Item 5): regular grid + scattered points + dual sign lobes
    {
        const gn = 18;
        const vals = new Float32Array(gn * gn * gn);
        for (let k = 0; k < gn; k++) {
            const z = k - 8.5;
            for (let j = 0; j < gn; j++) {
                const y = j - 8.5;
                for (let i = 0; i < gn; i++) {
                    const x = i - 8.5;
                    const rPos = Math.hypot(x - 3.0, y, z);
                    const rNeg = Math.hypot(x + 3.0, y, z);
                    vals[i + gn * (j + gn * k)] = Math.exp(-rPos * rPos / 6.0) - Math.exp(-rNeg * rNeg / 6.0);
                }
            }
        }
        const isoMesh = mesher.buildScalarFieldIsosurface({
            values: vals,
            dims: [gn, gn, gn],
            origin: [-8.5, -8.5, -8.5],
            spacing: 1.0,
            iso: 0.28,
            sign: 'both',
        });
        assert(isoMesh && isoMesh.isIsosurface && isoMesh.vertexCount > 60 && isoMesh.triCount > 60, 'dual-lobe grid isosurface builds');
        let hasPos = false, hasNeg = false;
        for (let i = 0; i < isoMesh.resIds.length; i++) {
            if (isoMesh.resIds[i] === 1) hasPos = true;
            if (isoMesh.resIds[i] === 2) hasNeg = true;
        }
        assert(hasPos && hasNeg, 'both sign mode labels positive (1) and negative (2) lobes cleanly');

        // Verify CCW triangle winding against outward normals
        let badWinding = 0;
        const pos = isoMesh.positions, oct = isoMesh.normalsOct, idx = isoMesh.indices;
        const decOct = (o2) => {
            const ox = oct[o2] / 32767, oy = oct[o2 + 1] / 32767;
            let nx = ox, ny = oy, nz = 1 - Math.abs(ox) - Math.abs(oy);
            if (nz < 0) {
                nx = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
                ny = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
            }
            const l = Math.hypot(nx, ny, nz) || 1;
            return [nx / l, ny / l, nz / l];
        };
        for (let t = 0; t < idx.length; t += 3) {
            const a = idx[t], b = idx[t + 1], c = idx[t + 2];
            const a3 = a * 3, b3 = b * 3, c3 = c * 3;
            const ux = pos[b3] - pos[a3], uy = pos[b3 + 1] - pos[a3 + 1], uz = pos[b3 + 2] - pos[a3 + 2];
            const vx = pos[c3] - pos[a3], vy = pos[c3 + 1] - pos[a3 + 1], vz = pos[c3 + 2] - pos[a3 + 2];
            const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
            const na = decOct(a * 2), nb = decOct(b * 2), nc = decOct(c * 2);
            if (fx * (na[0] + nb[0] + nc[0]) + fy * (na[1] + nb[1] + nc[1]) + fz * (na[2] + nb[2] + nc[2]) < -1e-6) badWinding++;
        }
        assert.strictEqual(badWinding, 0, 'isosurface triangles must all satisfy outward CCW winding');

        // Scattered lattice points via renderer setIsosurface
        const scPts = [];
        const scVals = [];
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++) {
            scPts.push(dx * 1.2 - 5, dy * 1.2, dz * 1.2); scVals.push(-0.6);
            scPts.push(dx * 1.2 + 5, dy * 1.2, dz * 1.2); scVals.push(+0.6);
        }
        const rIso = makeRenderer([{ coords: [[0, 0, 0]], chains: ['A'], position_types: ['P'], position_names: ['ALA'] }]);
        const builtSc = await rIso.setIsosurface('electro', {
            points: new Float32Array(scPts),
            values: new Float32Array(scVals),
            iso: 0.22,
            sign: 'both',
            style: 'wireframe',
            sync: true,
        });
        assert(builtSc && builtSc.vertexCount > 40, 'scattered point-lattice setIsosurface builds');
        const sumIso = rIso.getSurface('electro');
        assert(sumIso && sumIso.source === 'isosurface' && sumIso.hasPalette && sumIso.style === 'wireframe');
    }

    // 9. Model-space slicing planes & 3D shapes/vectors (Items 4 & 7)
    {
        const rS = makeRenderer([{ coords: [[0, 0, 0], [5, 0, 0]], chains: ['A', 'A'], position_types: ['P', 'P'], position_names: ['ALA', 'GLY'] }]);
        rS.setClipPlane({ normal: [1, 0, 0], point: [2, 0, 0], cap: 'planar' });
        assert.strictEqual(rS.clipPlanesOn(), true);
        assert.strictEqual(rS.clipPlanesAccept(2.1, 0, 0), true);
        assert.strictEqual(rS.clipPlanesAccept(1.9, 0, 0), false);
        const R90 = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]];
        const vp = rS._viewSpaceClipPlanes({ x: 1, y: 2, z: 3 }, R90);
        assert.strictEqual(vp.length, 1);
        // World point P = [4, 5, 6] => view v = R90 * (P - center): dot(P, n) + d must match dot(v, nv) + dv
        const P = [4, 5, 6];
        const v = [R90[0][0] * (P[0] - 1) + R90[0][1] * (P[1] - 2) + R90[0][2] * (P[2] - 3),
                   R90[1][0] * (P[0] - 1) + R90[1][1] * (P[1] - 2) + R90[1][2] * (P[2] - 3),
                   R90[2][0] * (P[0] - 1) + R90[2][1] * (P[1] - 2) + R90[2][2] * (P[2] - 3)];
        const dWorld = P[0] * 1 - 2;
        const dView = v[0] * vp[0].v[0] + v[1] * vp[0].v[1] + v[2] * vp[0].v[2] + vp[0].v[3];
        assert(Math.abs(dWorld - dView) < 1e-6, 'view-space clip plane transform preserves signed distance');
        rS.clearClipPlanes();
        assert.strictEqual(rS.clipPlanesOn(), false);

        const vsSum = rS.setVectors('dipoles', {
            origins: [[0, 0, 0], [3, 0, 0]],
            directions: [[0, 3, 0], [-1, 0, 2]],
            values: [-1, 1],
            colormap: 'rdbu',
            scale: 1.5,
        });
        assert(vsSum && vsSum.count === 2 && vsSum.bounds.maxY > 4, 'setVectors compiles arrow layer cleanly');
        const shSum = rS.setShapes('coord', {
            dashed: [{ start: [0, 0, 0], end: [5, 0, 0], color: '#f59e0b' }],
            ellipsoids: [{ center: [2, 2, 2], radii: [3, 1.5, 2], style: 'wireframe' }],
        });
        assert(shSum && shSum.count === 2 && rS.getShapes('dipoles'));
        assert.strictEqual(rS.removeShapes('dipoles'), true);
        assert(rS.getShapes('coord') && !rS.getShapes('dipoles'));
        rS.clearShapes();
        assert.strictEqual(Object.keys(rS.getShapes()).length, 0);
    }

    // 10. Mesher edge-case regressions: -X/-Y/-Z dims faces, manifold saddle, both-sign epsilon, TypedArrays & guards
    {
        // 4x4x4 positive block on dims grid must close all 6 faces with 192 triangles and 0 unpaired edges
        const cube4 = new Float32Array(64).fill(1.0);
        const cubeMesh = mesher.buildScalarFieldIsosurface({
            values: cube4,
            dims: [4, 4, 4],
            origin: [0, 0, 0],
            spacing: 1.0,
            iso: 0.5,
        });
        assert(cubeMesh && cubeMesh.closed === true, 'dims isosurface marks closed=true');
        assert.strictEqual(cubeMesh.triCount, 192, `4x4x4 block must emit all 6 faces (192 tris), got ${cubeMesh.triCount}`);
        const halfEdges = new Set();
        const cIdx = cubeMesh.indices;
        for (let t = 0; t < cIdx.length; t += 3) {
            const tri = [cIdx[t], cIdx[t + 1], cIdx[t + 2]];
            for (let e = 0; e < 3; e++) halfEdges.add(`${tri[e]}->${tri[(e + 1) % 3]}`);
        }
        let openEdges = 0;
        for (const key of halfEdges) {
            const [a, b] = key.split('->');
            if (!halfEdges.has(`${b}->${a}`)) openEdges++;
        }
        assert.strictEqual(openEdges, 0, `4x4x4 Surface Nets mesh must have 0 open edges, got ${openEdges}`);

        // 16x16x16 interior multi-lobe saddle scalar field manifold edge check
        const sn = 16;
        const saddleVals = new Float32Array(sn * sn * sn);
        for (let k = 0; k < sn; k++) {
            const z = (k - 7.5) * 0.5;
            for (let j = 0; j < sn; j++) {
                const y = (j - 7.5) * 0.5;
                for (let i = 0; i < sn; i++) {
                    const x = (i - 7.5) * 0.5;
                    const env = Math.exp(-(x * x + y * y + z * z) / 8.0);
                    saddleVals[i + sn * (j + sn * k)] = (Math.sin(x) * Math.cos(y) + 0.6 * Math.cos(z) + 0.5) * env;
                }
            }
        }
        const saddleMesh = mesher.buildScalarFieldIsosurface({
            values: saddleVals,
            dims: new Int32Array([sn, sn, sn]),
            origin: new Float32Array([-3.75, -3.75, -3.75]),
            spacing: new Float32Array([0.5, 0.5, 0.5]),
            iso: 0.18,
        });
        assert(saddleMesh && saddleMesh.vertexCount > 50 && saddleMesh.closed === true, 'TypedArray dims/origin saddle mesh builds');
        const sEdges = new Set();
        for (let t = 0; t < saddleMesh.indices.length; t += 3) {
            const tri = [saddleMesh.indices[t], saddleMesh.indices[t + 1], saddleMesh.indices[t + 2]];
            for (let e = 0; e < 3; e++) sEdges.add(`${tri[e]}->${tri[(e + 1) % 3]}`);
        }
        let saddleOpen = 0;
        for (const key of sEdges) {
            const [a, b] = key.split('->');
            if (!sEdges.has(`${b}->${a}`)) saddleOpen++;
        }
        assert.strictEqual(saddleOpen, 0, `16x16x16 saddle mesh must have 0 open edges, got ${saddleOpen}`);

        // sign: 'both' preserves small non-zero iso thresholds like 1e-6
        const epsVals = new Float32Array(6 * 6 * 6);
        for (let k = 0; k < 6; k++) for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
            epsVals[i + 6 * (j + 6 * k)] = i < 3 ? 0.01 : -0.01;
        }
        const epsMesh = mesher.buildScalarFieldIsosurface({ values: epsVals, dims: [6, 6, 6], iso: 1e-6, sign: 'both' });
        assert(epsMesh && epsMesh.resIds.includes(1) && epsMesh.resIds.includes(2), 'sign=both preserves iso=1e-6 threshold');

        // Overflow guard on dims * maxPoints must return null without allocating
        const bigNull = mesher.buildScalarFieldIsosurface({ values: new Float32Array(8), dims: [100, 100, 100], maxPoints: 4096 });
        assert.strictEqual(bigNull, null, 'dims exceeding maxPoints must return null safely');

        // Points array with null/undefined entries must skip safely
        const ptsNullSafe = mesher.buildScalarFieldIsosurface({
            points: [[0, 0, 0], null, [1.2, 0, 0], undefined, [0, 1.2, 0], [0, 0, 1.2], [1.2, 1.2, 0]],
            values: [1, 1, 1, 1, 1, 1, 1],
            iso: 0.4,
        });
        assert(ptsNullSafe && ptsNullSafe.vertexCount > 10, 'null/undefined entries in points array skipped safely');

        // collectModeAAtoms numeric chain 0 must remain '0', not coerce to 'A'
        const zeroChainAtoms = mesher.collectModeAAtoms({
            coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 0, 0]],
            chains: [0, 0, 1],
            position_types: ['P', 'P', 'P'],
            position_names: ['ALA', 'GLY', 'VAL'],
        });
        assert(zeroChainAtoms.chainNames.includes('0') && zeroChainAtoms.chainNames.includes('1'), 'numeric chain 0 preserved cleanly');

        // maxPoints <= 0 returns null cleanly in buildScalarFieldIsosurface
        assert.strictEqual(mesher.buildScalarFieldIsosurface({ values: new Float32Array(8), dims: [2, 2, 2], maxPoints: 0 }), null, 'maxPoints=0 returns null');
        assert.strictEqual(mesher.buildScalarFieldIsosurface({ values: new Float32Array(8), dims: [2, 2, 2], maxPoints: -5 }), null, 'maxPoints<0 returns null');

        // projectPointsToSurface honors o.maxK alias
        const pMaxK = mesher.projectPointsToSurface(
            new Float32Array([0, 0, 0]),
            [0, 0, 0],
            new Float32Array([0.1, 0, 0, 2.0, 0, 0]),
            new Float32Array([10.0, 100.0]),
            { maxK: 1, cutoff: 5.0 }
        );
        assert(pMaxK && Math.abs(pMaxK.values[0] - 10.0) < 1e-4, `o.maxK=1 must use nearest neighbor only (got ${pMaxK && pMaxK.values[0]})`);

        // buildGaussianSurface estimates nRes from unique owners when nResidues omitted (50 owners across 400 atoms)
        const nTestAtoms = 400;
        const aCoords = new Float32Array(nTestAtoms * 3);
        const aOwners = new Int32Array(nTestAtoms);
        for (let a = 0; a < nTestAtoms; a++) {
            const rIdx = (a / 8) | 0;
            aOwners[a] = rIdx;
            aCoords[a * 3] = (rIdx % 10) * 3.8 + (a % 8) * 0.35;
            aCoords[a * 3 + 1] = Math.floor(rIdx / 10) * 3.8 + ((a >> 1) % 2) * 0.35;
            aCoords[a * 3 + 2] = ((a >> 2) % 2) * 0.35;
        }
        const mEst = mesher.buildGaussianSurface({ coords: aCoords, owners: aOwners }, { adaptSmall: true, spacing: 1.5 });
        const mExplicit = mesher.buildGaussianSurface({ coords: aCoords, owners: aOwners, nResidues: 50 }, { adaptSmall: true, spacing: 1.5 });
        assert(mEst && mExplicit && mEst.vertexCount === mExplicit.vertexCount, 'unique-owner nRes estimate matches explicit nResidues=50');

        // colormaps named colors, parseVec3 & normCategoryMap
        const cm = sandbox.window.py2dmolColormaps;
        assert.deepStrictEqual(Array.from(cm.parseRgba255('navy')), [0, 0, 128, 255]);
        assert.deepStrictEqual(Array.from(cm.parseRgba255('transparent')), [0, 0, 0, 0]);
        assert.deepStrictEqual(Array.from(cm.parseVec3({ x: 1, y: 2, z: 3 })), [1, 2, 3]);
        assert.strictEqual(JSON.stringify(cm.normCategoryMap({ 1: false })), '{"1":false}');
    }

    // 11. H1: a mesh is reused only for the atoms it was built from.
    // The frame half of the shared-mesh key (_coordsStamp) hashed the rounded trace, the heavy
    // atoms when kept, and the first and last character of each residue type and chain. Mode A
    // (collectModeAAtoms) also rebuilds every side-chain atom from the side-chain table and reads
    // the residue names, so frames that differ only there shared one key: a second viewer was
    // handed the first viewer's mesh, and a trajectory step that moved only side chains kept the
    // old one. Each case compares the mesh the renderer serves with an independent build of the
    // same frame, after checking that the two frames' own builds differ, so that a reused mesh
    // cannot pass for a correct one. (renderer/p3_surface_collision.js in the dev notes.)
    const tick = () => new Promise((res) => setImmediate(res));
    const slotOf = (rr) => rr._surfaceLayers.get('default');
    {
        const zlib = require('zlib');
        const bytesOf = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
        const sameMesh = (a, b) => !!(a && b && a.vertexCount === b.vertexCount && a.triCount === b.triCount
            && bytesOf(a.positions).equals(bytesOf(b.positions))
            && bytesOf(a.indices).equals(bytesOf(b.indices))
            && bytesOf(a.resIds).equals(bytesOf(b.resIds))
            && bytesOf(a.normalsOct).equals(bytesOf(b.normalsOct))
            && bytesOf(a.enclosure).equals(bytesOf(b.enclosure)));
        // what setSurface's own synchronous branch builds, with no cache in the way
        const indep = (frame, st) => mesher.buildGaussianSurface(
            mesher.collectModeAAtoms(frame, { excludeLigands: st.excludeLigands, includeShortPeptides: st.includeShortPeptides, chains: st.chains }),
            { sigma: st.sigma, iso: st.iso, spacing: st.spacing, softProbe: st.softProbe, adaptSmall: st.adaptSmall, caOnly: st.caOnly, noWorker: true, cancelKey: null });

        // The first twelve residues of 1FBL (100 to 111, TRP 109 among them), written out as PDB so
        // that side chains can be edited atom by atom.
        const cif = zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'examples/data/p2rank-1fbl/1fbl.cif.gz'))).toString('utf8');
        const cols = [];
        const atoms = [];
        for (const line of cif.split('\n')) {
            if (line.startsWith('_atom_site.')) { cols.push(line.trim().slice('_atom_site.'.length)); continue; }
            if (!line.startsWith('ATOM ')) continue;
            const t = line.trim().split(/\s+/);
            const at = (k) => t[cols.indexOf(k)];
            const resi = +at('auth_seq_id');
            if (resi >= 112) break;
            atoms.push({ el: at('type_symbol'), name: at('label_atom_id'), resn: at('label_comp_id'),
                chain: at('auth_asym_id'), resi, x: +at('Cartn_x'), y: +at('Cartn_y'), z: +at('Cartn_z') });
        }
        assert.strictEqual(new Set(atoms.map((a) => a.resi)).size, 12, '1FBL fragment holds twelve residues');
        const pdbLines = (list) => list.map((a, i) => 'ATOM  ' + String(i + 1).padStart(5) + ' '
            + (a.name.length < 4 ? ' ' + a.name.padEnd(3) : a.name) + ' ' + a.resn.padStart(3) + ' ' + a.chain[0]
            + String(a.resi).padStart(4) + '    ' + a.x.toFixed(3).padStart(8) + a.y.toFixed(3).padStart(8)
            + a.z.toFixed(3).padStart(8) + '  1.00 50.00          ' + a.el.padStart(2)).join('\n');
        const framesOf = (text) => {
            const p = sandbox.parsePDB(text, {});
            return p.models.map((m) => sandbox.convertParsedToFrameData(m, p.modresMap, null, false, p.conectMap, p.structConn, null, {}));
        };
        const BB = new Set(['N', 'CA', 'C', 'O', 'OXT', 'CB']);
        // a chi1 rotamer change: every atom beyond CB turned 120 degrees about CA->CB
        const repack = (list) => {
            const byRes = new Map();
            for (const a of list) { if (!byRes.has(a.resi)) byRes.set(a.resi, {}); byRes.get(a.resi)[a.name] = a; }
            const c = Math.cos(2 * Math.PI / 3), s = Math.sin(2 * Math.PI / 3);
            return list.map((a) => {
                const r = byRes.get(a.resi);
                if (BB.has(a.name) || !r.CA || !r.CB) return a;
                let ux = r.CB.x - r.CA.x, uy = r.CB.y - r.CA.y, uz = r.CB.z - r.CA.z;
                const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
                const vx = a.x - r.CB.x, vy = a.y - r.CB.y, vz = a.z - r.CB.z, d = ux * vx + uy * vy + uz * vz;
                return Object.assign({}, a, {
                    x: r.CB.x + vx * c + (uy * vz - uz * vy) * s + ux * d * (1 - c),
                    y: r.CB.y + vy * c + (uz * vx - ux * vz) * s + uy * d * (1 - c),
                    z: r.CB.z + vz * c + (ux * vy - uy * vx) * s + uz * d * (1 - c),
                });
            });
        };
        const toAla = (list, resi) => list.filter((a) => a.resi !== resi || BB.has(a.name))
            .map((a) => (a.resi === resi ? Object.assign({}, a, { resn: 'ALA' }) : a));
        const [WT] = framesOf(pdbLines(atoms) + '\nEND\n');
        const [REP] = framesOf(pdbLines(repack(atoms)) + '\nEND\n');
        const [MUT] = framesOf(pdbLines(toAla(atoms, 109)) + '\nEND\n');
        const [CAO] = framesOf(pdbLines(atoms.filter((a) => a.name === 'CA')) + '\nEND\n');
        for (const [nm, f] of [['repack', REP], ['W109A', MUT], ['C-alpha', CAO]]) {
            assert.strictEqual(JSON.stringify(f.coords), JSON.stringify(WT.coords), `H1 ${nm}: same trace as the wild type`);
        }

        // A repacked chain and a point mutant, each in a second viewer beside the wild type.
        const rWT = makeRenderer([WT]);
        const mWT = await rWT.setSurface({});
        const ownWT = indep(WT, slotOf(rWT));
        assert(sameMesh(mWT, ownWT), 'H1 wild type: warm/cold positions, indices, and ownership match independent build');
        const cloneFrame = (f) => ({
            coords: f.coords.map((p) => p.slice()),
            chains: f.chains ? f.chains.slice() : null,
            position_types: f.position_types ? f.position_types.slice() : null,
            position_names: f.position_names ? f.position_names.slice() : null,
            sidechains: f.sidechains ? {
                pos: new Int32Array(f.sidechains.pos),
                frameOf: new Int32Array(f.sidechains.frameOf),
                coef: new Float32Array(f.sidechains.coef),
                bonds: f.sidechains.bonds ? new Int32Array(f.sidechains.bonds) : null,
                toBackbone: f.sidechains.toBackbone ? new Int32Array(f.sidechains.toBackbone) : null,
                names: f.sidechains.names ? f.sidechains.names.slice() : null,
                elements: f.sidechains.elements ? f.sidechains.elements.slice() : null,
                onBackbone: f.sidechains.onBackbone ? new Uint8Array(f.sidechains.onBackbone) : null,
            } : null,
        });
        const mWTWarm = await makeRenderer([cloneFrame(WT)]).setSurface({});
        assert(mWTWarm === mWT && sameMesh(mWTWarm, ownWT), 'A3 wild type warm hit matches cold independent positions, indices, and ownership');
        for (const [nm, f] of [['repacked chain', REP], ['point mutant W109A', MUT]]) {
            const own = indep(f, slotOf(rWT));
            assert(!sameMesh(own, mWT), `H1 ${nm}: its own build differs from the wild type's`);
            const m = await makeRenderer([f]).setSurface({});
            assert(m !== mWT && sameMesh(m, own),
                `H1 ${nm}: the second viewer serves ${m && m.vertexCount} vertices, its own build has ${own.vertexCount}`);
            const mWarm = await makeRenderer([cloneFrame(f)]).setSurface({});
            assert(mWarm === m && sameMesh(mWarm, own),
                `A3 ${nm}: warm third viewer with independent frame copy matches cold positions, indices, and ownership`);
        }

        // One viewer, a two-model file whose second model repacks the side chains: the step must
        // rebuild. Its own spacing keeps the cases above out of the cache.
        {
            const [f0, f1] = framesOf('MODEL        1\n' + pdbLines(atoms) + '\nENDMDL\nMODEL        2\n'
                + pdbLines(repack(atoms)) + '\nENDMDL\nEND\n');
            const rr = makeRenderer([f0, f1]);
            const m0 = await rr.setSurface({ spacing: 1.3 });
            const own1 = indep(f1, slotOf(rr));
            assert(!sameMesh(own1, m0), 'H1 trajectory step: the two models make different meshes');
            rr.currentFrame = 1;
            rr.coords = f1.coords;
            rr._syncSurfaceForCurrentFrame();
            await tick();
            const m1 = slotOf(rr).mesh;
            assert(sameMesh(m1, own1), `H1 trajectory step: frame 1 serves ${m1 && m1.vertexCount} vertices, its own build has ${own1.vertexCount}`);
        }

        // UniWeave's pinned card: a C-alpha payload gets a surface, then the full payload arrives.
        {
            const opts = { preset: 'standard', atomSource: 'auto', spacing: 1.2 };
            const mCa = await makeRenderer([CAO]).setSurface(opts);
            const rFull = makeRenderer([WT]);
            const mFull = await rFull.setSurface(opts);
            const own = indep(WT, slotOf(rFull));
            assert(!sameMesh(own, mCa), 'H1 C-alpha then full: the two payloads make different meshes');
            assert(mFull && !mFull.caOnly && sameMesh(mFull, own),
                `H1 C-alpha then full: the full payload serves ${mFull && mFull.vertexCount} vertices (caOnly ${mFull && mFull.caOnly}), its own build has ${own.vertexCount}`);
        }

        // The plan's synthetic case: four residues and one side-chain atom, 2 A or 5 A out.
        {
            const mk = (off) => ({
                coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 0, 0], [11.4, 0, 0]],
                chains: ['A', 'A', 'A', 'A'],
                position_types: ['P', 'P', 'P', 'P'],
                position_names: ['ALA', 'ALA', 'ALA', 'ALA'],
                sidechains: {
                    pos: new Int32Array([1]), frameOf: new Int32Array([-1]), coef: new Float32Array([0, off, 0]),
                    bonds: new Int32Array(0), toBackbone: new Int32Array(0), names: ['CB'], elements: ['C'], onBackbone: new Uint8Array([0]),
                },
            });
            const fA = mk(2);
            const mA = await makeRenderer([fA]).setSurface({});
            const mB = await makeRenderer([mk(5)]).setSurface({});
            assert.strictEqual(mA && mA.vertexCount, 356, 'H1 synthetic: the 2 A side chain builds 356 vertices');
            assert.strictEqual(mB && mB.vertexCount, 384, 'H1 synthetic: the 5 A side chain is served its own 384 vertices');
            // The memo is keyed by the coordinate array, so a frame that shares that array and not
            // the side-chain table must not be handed the other frame's stamp.
            const shared = Object.assign(mk(5), { coords: fA.coords });
            const mS = await makeRenderer([shared]).setSurface({});
            assert.strictEqual(mS && mS.vertexCount, 384, 'H1 synthetic: a frame sharing only the coordinate array gets its own stamp');
        }

        // Smaller differences the stamp must see, on four more residues: a residue name alone (a
        // D-residue mirrors its synthesized backbone), chain labels that differ only in a middle
        // character, two coefficients with their signs flipped (which a plain FNV word hash
        // cancels), and the name of an on-backbone side-chain atom (only an 'N' there stops Mode A
        // synthesizing that residue's N).
        {
            const base = (over) => Object.assign({
                coords: [[0, 30, 0], [3.8, 30, 0], [7.6, 30, 0], [11.4, 30, 0]],
                chains: ['A10', 'A10', 'A10', 'A10'],
                position_types: ['P', 'P', 'P', 'P'],
                position_names: ['ALA', 'ALA', 'ALA', 'ALA'],
                sidechains: null,
            }, over);
            const sc = (c, name = 'CB', onBackbone = 0, pos = 1) => ({ pos: new Int32Array([pos]), frameOf: new Int32Array([-1]),
                coef: new Float32Array(c), names: [name], onBackbone: new Uint8Array([onBackbone]) });
            const pairs = [
                ['a D-residue name', base({}), base({ position_names: ['ALA', 'DAL', 'ALA', 'ALA'] })],
                ['chain labels A10 and A20', base({}), base({ chains: ['A10', 'A10', 'A20', 'A20'] })],
                ['two coefficient signs', base({ sidechains: sc([0.5, 2, 1.5]) }), base({ sidechains: sc([0.5, -2, -1.5]) })],
                ['an on-backbone atom name', base({ sidechains: sc([-1.2, 0.8, 0], 'N', 1, 2) }),
                    base({ sidechains: sc([-1.2, 0.8, 0], 'CD', 1, 2) })],
            ];
            for (const [nm, f1, f2] of pairs) {
                const r1 = makeRenderer([f1]);
                const m1 = await r1.setSurface({ preset: 'coarse' });
                const own2 = indep(f2, slotOf(r1));
                assert(!sameMesh(own2, m1), `H1 ${nm}: the two frames make different meshes`);
                const m2 = await makeRenderer([f2]).setSurface({ preset: 'coarse' });
                assert(sameMesh(m2, own2), `H1 ${nm}: the second viewer serves ${m2 && m2.vertexCount} vertices, its own build has ${own2.vertexCount}`);
            }
        }
    }

    // 12. H1 + A3 (R7): one stamp per new trajectory step, none on a second pass or a camera render,
    // including aligned and merged multi-object trajectories, with zero aligned copy on camera renders.
    {
        const L = require('./lift.js');
        const lifted = vm.runInContext(`({
            ${L.method('_resolvedFrame')},
            ${L.method('_parkedFrameIndex')},
            ${L.method('_frameForObject')},
            ${L.method('_mergeObjects')},
            ${L.method('_mergeHeavyAtoms')},
            ${L.method('_mergeSidechainTables')}
        })`, sandbox);
        const stamps = () => sandbox.__surfaceStamps || 0;
        const model = (dx) => ({
            coords: [[dx, 0, 0], [3.8 + dx, 0, 0], [7.6 + dx, 0, 0], [11.4 + dx, 0, 0]],
            chains: ['A', 'A', 'A', 'A'],
            position_types: ['P', 'P', 'P', 'P'],
            position_names: ['ALA', 'SER', 'ALA', 'ALA'],
            sidechains: {
                pos: new Int32Array([1, 1]), frameOf: new Int32Array([-1, -1]), coef: new Float32Array([0, 1.5, 0, 0, 2.4, 0.8]),
                bonds: new Int32Array(0), toBackbone: new Int32Array(0),
                names: ['CB', 'OG'], elements: ['C', 'O'], onBackbone: new Uint8Array([0, 0]),
            },
        });
        const playthrough = async (frames, alignTransform, opts = {}) => {
            const rr = makeRenderer(frames);
            rr._resolvedFrame = lifted._resolvedFrame;
            rr._parkedFrameIndex = lifted._parkedFrameIndex;
            rr._frameForObject = lifted._frameForObject;
            rr._mergeObjects = lifted._mergeObjects;
            rr._mergeHeavyAtoms = lifted._mergeHeavyAtoms;
            rr._mergeSidechainTables = lifted._mergeSidechainTables;
            rr._resolvePlddtData = () => null;
            rr._timelineLength = () => frames.length;
            if (alignTransform) rr.objectsData.obj1.alignTransform = alignTransform;
            if (opts.extraObj) {
                rr.objectsData.obj2 = opts.extraObj;
                rr.shownObjects = new Set(['obj1', 'obj2']);
            }
            let transformedCalls = 0;
            let resolvedCalls = 0;
            let mergeCalls = 0;
            const origTransform = rr._transformedFrame.bind(rr);
            const origResolved = rr._resolvedFrame.bind(rr);
            const origMerge = rr._mergeObjects.bind(rr);
            rr._transformedFrame = function (fr, xf) { transformedCalls++; return origTransform(fr, xf); };
            rr._resolvedFrame = function (obj, idx) { resolvedCalls++; return origResolved(obj, idx); };
            rr._mergeObjects = function (names) { mergeCalls++; return origMerge(names); };
            const step = async (k) => {
                rr.currentFrame = k;
                rr.coords = rr.shownObjects
                    ? frames[k].coords.map((p) => p.slice()) // merged view builds a fresh coords array per step
                    : (alignTransform ? frames[k].coords.map((p) => p.slice()) : frames[k].coords);
                const s0 = stamps();
                rr._syncSurfaceForCurrentFrame();
                await tick();
                return stamps() - s0;
            };
            rr.coords = frames[0].coords;
            await rr.setSurface({});
            await step(0);
            const first = [];
            for (let k = 1; k < frames.length; k++) first.push(await step(k));
            const tBeforePass2 = transformedCalls;
            const mBeforePass2 = mergeCalls;
            const second = [];
            for (let k = 0; k < frames.length; k++) second.push(await step(k));
            const pass2TransformedCalls = transformedCalls - tBeforePass2;
            const pass2MergeCalls = mergeCalls - mBeforePass2;

            const s0 = stamps();
            const tBeforeCam = transformedCalls;
            const rBeforeCam = resolvedCalls;
            const mBeforeCam = mergeCalls;
            const mesh = slotOf(rr).mesh;
            const renders = rr.renders.length;
            for (let i = 0; i < 30; i++) rr._syncSurfaceForCurrentFrame();
            await tick();
            return {
                first,
                second,
                pass2TransformedCalls,
                pass2MergeCalls,
                camera: stamps() - s0,
                cameraTransformedCalls: transformedCalls - tBeforeCam,
                cameraResolvedCalls: resolvedCalls - rBeforeCam,
                cameraMergeCalls: mergeCalls - mBeforeCam,
                cameraKept: slotOf(rr).mesh === mesh && rr.renders.length === renders,
            };
        };
        const shifting = [0, 1, 2, 3, 4, 5].map((k) => model(20 + 0.3 * k));
        const identical = [0, 1, 2, 3, 4, 5].map(() => model(40));
        const sh = await playthrough(shifting);
        assert.deepStrictEqual(sh.first, [1, 1, 1, 1, 1], `H1 models 0.3 A apart: one stamp per new step (got ${sh.first})`);
        assert.deepStrictEqual(sh.second, [0, 0, 0, 0, 0, 0], `H1 models 0.3 A apart: no stamp in a second pass (got ${sh.second})`);
        assert(sh.camera === 0 && sh.cameraKept, `H1 camera renders compute no stamp and rebuild nothing (${sh.camera} stamps)`);
        const id = await playthrough(identical);
        assert.deepStrictEqual(id.first, [1, 1, 1, 1, 1], `H1 identical models: one stamp per new step (got ${id.first})`);
        assert.deepStrictEqual(id.second, [0, 0, 0, 0, 0, 0], `H1 identical models: no stamp in a second pass (got ${id.second})`);

        // A3 (R7): aligned single-object trajectory reuses stamps on pass 2 (0 new stamps)
        // and does zero _transformedFrame / _resolvedFrame coordinate rotations on camera renders.
        const al = await playthrough(shifting, { t: [1, -2, 0.5], u: [0, -1, 0, 1, 0, 0, 0, 0, 1] });
        assert.deepStrictEqual(al.first, [1, 1, 1, 1, 1], `A3 aligned object: one stamp per new step (got ${al.first})`);
        assert.deepStrictEqual(al.second, [0, 0, 0, 0, 0, 0], `A3 aligned object: 0 stamps in a second pass (got ${al.second})`);
        assert.strictEqual(al.pass2TransformedCalls, 0, `A3 aligned object: 0 _transformedFrame copies on pass 2 (got ${al.pass2TransformedCalls})`);
        assert.strictEqual(al.camera, 0, `A3 aligned object: 0 stamps on camera renders (got ${al.camera})`);
        assert(al.cameraKept, 'A3 aligned object: camera renders keep mesh without re-rendering');
        assert.strictEqual(al.cameraTransformedCalls, 0, `A3 aligned object: 0 _transformedFrame copies on camera renders (got ${al.cameraTransformedCalls})`);
        assert.strictEqual(al.cameraResolvedCalls, 0, `A3 aligned object: 0 _resolvedFrame calls on camera renders (got ${al.cameraResolvedCalls})`);

        // A3 (R7): merged multi-object trajectory (including alignment) reuses stamps on pass 2 (0 new stamps)
        // and performs zero _mergeObjects / _transformedFrame copies on pass 2 and camera renders.
        const shiftingM = [0, 1, 2, 3, 4, 5].map((k) => model(100 + 0.3 * k));
        const extraObj = {
            frames: [model(120)],
            alignTransform: { t: [-2, 1, 0], u: [1, 0, 0, 0, 0, -1, 0, 1, 0] },
            center: [0, 0, 0],
            maxExtent: 30,
        };
        const mg = await playthrough(shiftingM, { t: [2, 0, -1], u: [0, 1, 0, -1, 0, 0, 0, 0, 1] }, { extraObj });
        assert.deepStrictEqual(mg.first, [1, 1, 1, 1, 1], `A3 merged trajectory: one stamp per new step (got ${mg.first})`);
        assert.deepStrictEqual(mg.second, [0, 0, 0, 0, 0, 0], `A3 merged trajectory: 0 stamps in a second pass (got ${mg.second})`);
        assert.strictEqual(mg.pass2MergeCalls, 0, `A3 merged trajectory: 0 _mergeObjects calls on pass 2 (got ${mg.pass2MergeCalls})`);
        assert.strictEqual(mg.pass2TransformedCalls, 0, `A3 merged trajectory: 0 _transformedFrame calls on pass 2 (got ${mg.pass2TransformedCalls})`);
        assert.strictEqual(mg.camera, 0, `A3 merged trajectory: 0 stamps on camera renders (got ${mg.camera})`);
        assert(mg.cameraKept, 'A3 merged trajectory: camera renders keep mesh');
        assert.strictEqual(mg.cameraMergeCalls, 0, `A3 merged trajectory: 0 _mergeObjects calls on camera renders (got ${mg.cameraMergeCalls})`);
        assert.strictEqual(mg.cameraTransformedCalls, 0, `A3 merged trajectory: 0 _transformedFrame calls on camera renders (got ${mg.cameraTransformedCalls})`);
    }

    // 13. H1: no pending entry outlives its build, with Workers, without them, and with blob: workers
    // refused. The pending map (SHARED_INFLIGHT) is private to surface.js, so it is found the way the
    // browser reproduction found it: Map.prototype.set is watched for a promise stored under a surface
    // key (each holds '|'), and every map that received one is read once the builds have settled. Each
    // environment gets a fresh copy of the real worker pool: with a Worker that runs the pool's own
    // worker script in a context of its own, with no Worker at all, and with a Worker whose constructor
    // is refused the way a policy refuses a blob: URL (the pool latches itself off after that). The
    // sections above build without a pool, so the map also holds whatever they left: none of it may stay.
    {
        const CtxMap = vm.runInContext('Map', sandbox);
        const mapSet = CtxMap.prototype.set;
        const pendingMaps = new Set();
        CtxMap.prototype.set = function (k, v) {
            if (typeof k === 'string' && k.includes('|') && v && typeof v.then === 'function') pendingMaps.add(this);
            return mapSet.call(this, k, v);
        };
        const pendingCount = () => [...pendingMaps].reduce((n, m) => n + m.size, 0);
        const workerRealm = {
            console, Math, Number, String, Boolean, Array, Object, Set, Map, WeakMap, JSON, RegExp, Error, TypeError,
            RangeError, Promise, Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array,
            Float64Array, ArrayBuffer, DataView, TextDecoder, setTimeout, clearTimeout, performance: { now: () => Date.now() },
        };
        function RunningWorker() {
            const w = this;
            const realm = Object.assign({}, workerRealm, {
                postMessage: (data) => setImmediate(() => { if (!w.dead && w.onmessage) w.onmessage({ data }); }),
            });
            realm.self = realm;
            vm.runInNewContext(sandbox.URL.last.parts.join(''), realm, { filename: 'worker-blob.js' });
            w.postMessage = (data) => setImmediate(() => { if (!w.dead && realm.onmessage) realm.onmessage({ data }); });
            w.terminate = () => { w.dead = true; };
        }
        function RefusedWorker(url) {
            const err = new Error(`Refused to create a worker from '${url}'`);
            err.name = 'SecurityError';
            throw err;
        }
        const BUILDS = 120;
        const pools = [];
        try {
            Object.assign(sandbox, {
                navigator: { hardwareConcurrency: 2 },
                Blob: function Blob(parts, opts) { this.parts = parts; this.type = opts && opts.type; },
                URL: Object.assign(function URL() {}, { last: null, createObjectURL(b) { this.last = b; return 'blob:surface-test'; }, revokeObjectURL() {} }),
            });
            vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/io/worker_pool.js'), 'utf8'), sandbox, { filename: 'src/io/worker_pool.js' });
            const envs = [['Workers available', RunningWorker], ['Workers undefined', null], ['blob: workers refused', RefusedWorker]];
            for (let e = 0; e < envs.length; e++) {
                const [nm, WorkerCtor] = envs[e];
                if (WorkerCtor) sandbox.Worker = WorkerCtor; else delete sandbox.Worker;
                const pool = sandbox._createPy2dmolWorkerPool();
                pools.push(pool);
                sandbox.window.py2dmolWorkers = pool;
                let built = 0;
                for (let i = 0; i < BUILDS; i++) {
                    const f = { coords: [[e * 500 + i * 0.37, 60, 0]], chains: ['A'], position_types: ['P'], position_names: ['ALA'], sidechains: null };
                    const m = await makeRenderer([f]).setSurface({ preset: 'coarse' });
                    if (m && m.vertexCount > 0) built++;
                }
                const stats = pool.getStats();
                assert.strictEqual(built, BUILDS, `H1 ${nm}: every build made a mesh`);
                assert.strictEqual(sandbox.window.py2dmolSurfaceCache.meshCacheStats().pending, 0,
                    `A3 ${nm}: SurfaceMeshCache pending is 0 after ${BUILDS} builds`);
                if (pendingMaps.size > 0) {
                    assert.strictEqual(pendingCount(), 0, `H1 ${nm}: the pending map holds ${pendingCount()} entries after ${BUILDS} builds`);
                }
                if (nm === 'Workers available') assert(stats.completed >= BUILDS, `H1 ${nm}: the builds ran in workers (${stats.completed} completed)`);
                else assert.strictEqual(pool.isSupported(), false, `H1 ${nm}: the pool reports no workers`);
                if (nm === 'blob: workers refused') assert(stats.workerBlocked, `H1 ${nm}: the pool latched itself off`);
            }

            // Two viewers asking for one surface in the same tick still share one build.
            let calls = 0;
            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildSurfaceAsync: async (atomData, opts) => {
                    calls++;
                    await tick();
                    return mesher.buildGaussianSurface(atomData, Object.assign({}, opts, { noWorker: true }));
                },
            };
            const fTwin = { coords: [[2000, 60, 0]], chains: ['A'], position_types: ['P'], position_names: ['ALA'], sidechains: null };
            const [mT1, mT2] = await Promise.all([makeRenderer([fTwin]), makeRenderer([fTwin])].map((rr) => rr.setSurface({ preset: 'coarse' })));
            assert(calls === 1 && mT1 && mT1 === mT2, `H1 two viewers, one surface: ${calls} builds, shared ${mT1 === mT2}`);
            assert.strictEqual(sandbox.window.py2dmolSurfaceCache.meshCacheStats().pending, 0, 'A3 two viewers, one surface: no pending entry left');
            if (pendingMaps.size > 0) assert.strictEqual(pendingCount(), 0, 'H1 two viewers, one surface: no pending entry left');
        } finally {
            CtxMap.prototype.set = mapSet;
            for (const pool of pools) pool.terminate();
            delete sandbox.window.py2dmolWorkers;
            for (const g of ['Worker', 'Blob', 'URL', 'navigator']) delete sandbox[g];
        }
    }

    // 14. A3: Unified SurfaceMeshCache API, per-(viewer, slot) leases, byte caps,
    // isosurface origin/transform identity, mid-build viewer disposal, failure/retry & sync fallback.
    {
        const cache = sandbox.window.py2dmolSurfaceCache;
        assert(cache && typeof cache.meshCacheStats === 'function' && typeof cache.setConfig === 'function',
            'A3: window.py2dmolSurfaceCache exposes meshCacheStats and setConfig');
        const meshBytes = (m) => {
            if (!m) return 0;
            let b = 0;
            for (const k of Object.keys(m)) {
                const v = m[k];
                if (ArrayBuffer.isView(v)) b += v.byteLength;
            }
            return b;
        };

        // 14a. Default working-set sizing (>= 64 MiB for P2Rank + UniWeave gallery) & dead per-renderer cache removed
        cache.clear();
        const defStats = cache.meshCacheStats();
        assert(defStats.maxBytes >= 64 * 1024 * 1024, `A3: default maxBytes >= 64 MiB (got ${defStats.maxBytes})`);
        assert.strictEqual(defStats.pending, 0, 'A3: pending is 0 when idle');
        assert.strictEqual(JSON.stringify(r.surfaceMeshCacheStats()), JSON.stringify(defStats),
            'A3: renderer.surfaceMeshCacheStats matches window.py2dmolSurfaceCache.meshCacheStats');

        // Explicit atoms share across independent viewers with identical inputs, while differing inputs diverge
        {
            const pts1 = [[0, 0, 0], [3, 0, 0], [0, 3, 0], [0, 0, 3]];
            const pts2 = [[0, 0, 0], [3, 0, 0], [0, 3, 0], [0, 0, 3]];
            const ch = ['A', 'A', 'A', 'A'];
            const ow = [1, 1, 2, 2];
            const re1 = makeRenderer([{ coords: [[0, 0, 0]], chains: ['A'], position_types: ['P'], position_names: ['ALA'] }]);
            const re2 = makeRenderer([{ coords: [[0, 0, 0]], chains: ['A'], position_types: ['P'], position_names: ['ALA'] }]);
            const me1 = await re1.setSurface({ atomSource: 'explicit', atoms: pts1, owners: ow, chains: ch, preset: 'coarse', sync: true });
            const me2 = await re2.setSurface({ atomSource: 'explicit', atoms: pts2, owners: ow.slice(), chains: ch.slice(), preset: 'coarse', sync: true });
            assert(me1 && me2 === me1, 'A3 explicit: identical explicit atom specs share cached mesh');
            const me3 = await re2.setSurface({ atomSource: 'explicit', atoms: pts2, owners: [1, 1, 3, 3], chains: ch.slice(), preset: 'coarse', sync: true });
            assert(me3 && me3 !== me1, 'A3 explicit: changed owners rebuilds geometry');
            re1.dispose();
            re2.dispose();
            cache.clear();
        }
        {
            const L = require('./lift.js');
            const lifted = vm.runInContext(`({ ${L.method('_resolvedFrame')} })`, sandbox);
            const fSingle = {
                coords: [[10, 20, 30], [13.8, 20, 30], [17.6, 20, 30], [21.4, 20, 30]],
                chains: ['A', 'A', 'A', 'A'],
                position_types: ['P', 'P', 'P', 'P'],
                position_names: ['ALA', 'GLY', 'VAL', 'LEU'],
            };
            const rSingle = makeRenderer([fSingle]);
            rSingle._resolvedFrame = lifted._resolvedFrame;
            rSingle._resolvePlddtData = () => null;
            let dispatches = 0;
            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildSurfaceAsync: async (atomData, opts) => {
                    dispatches++;
                    await tick();
                    return mesher.buildGaussianSurface(atomData, Object.assign({}, opts, { noWorker: true }));
                },
            };
            try {
                const m1 = await rSingle.setSurface({ preset: 'coarse' });
                assert.strictEqual(rSingle._surfaceCache, undefined, 'A3: dead per-renderer _surfaceCache removed');
                assert.strictEqual(rSingle._surfaceLru, undefined, 'A3: dead per-renderer _surfaceLru removed');
                assert.strictEqual(dispatches, 1, 'A3: initial build dispatches once');
                // Switch spacing then revert on same single-object path (_resolvedFrame creates fresh copy each call)
                await rSingle.setSurface({ spacing: 1.65 });
                assert.strictEqual(dispatches, 2);
                const mBack = await rSingle.setSurface({ preset: 'coarse' });
                assert.strictEqual(mBack, m1, 'A3: unified cache hits on single-object revisit through _resolvedFrame');
                assert.strictEqual(dispatches, 2, 'A3: zero extra worker dispatches on single-object revisit');
                rSingle.dispose();
            } finally {
                delete sandbox.window.py2dmolWorkers;
            }
        }

        // 14b. Isosurface origin & transform rebuild geometry while style/opacity changes do not
        {
            cache.clear();
            const gn = 10;
            const vals = new Float32Array(gn * gn * gn);
            for (let k = 0; k < gn; k++) {
                const z = k - 4.5;
                for (let j = 0; j < gn; j++) {
                    const y = j - 4.5;
                    for (let i = 0; i < gn; i++) {
                        const x = i - 4.5;
                        vals[i + gn * (j + gn * k)] = Math.exp(-(x * x + y * y + z * z) / 5.0);
                    }
                }
            }
            let isoDispatches = 0;
            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildIsosurfaceAsync: async (fieldSpec, opts) => {
                    isoDispatches++;
                    await tick();
                    return mesher.buildScalarFieldIsosurface(fieldSpec, Object.assign({}, opts, { noWorker: true }));
                },
            };
            try {
                const rIso1 = makeRenderer([{ coords: [[0, 0, 0]], chains: ['A'], position_types: ['P'], position_names: ['ALA'] }]);
                const rIso2 = makeRenderer([{ coords: [[0, 0, 0]], chains: ['A'], position_types: ['P'], position_names: ['ALA'] }]);
                const m0 = await rIso1.setIsosurface('esp', {
                    values: vals, dims: [gn, gn, gn], origin: [0, 0, 0], spacing: 1.0, iso: 0.35, opacity: 0.7,
                });
                assert(m0 && m0.vertexCount > 20, 'A3 iso: initial isosurface builds');
                assert.strictEqual(isoDispatches, 1);

                // Style/opacity update via both updateSurfaceStyle and setIsosurface must NOT rebuild
                rIso1.updateSurfaceStyle('esp', { opacity: 0.4, style: 'fresnel' });
                assert.strictEqual(rIso1.getSurface('esp').mesh, m0, 'A3 iso: updateSurfaceStyle preserves mesh');
                const mStyle = await rIso1.setIsosurface('esp', { opacity: 0.55, style: 'shaded', colormap: 'plasma' });
                assert.strictEqual(mStyle, m0, 'A3 iso: style-only setIsosurface preserves mesh');
                assert.strictEqual(isoDispatches, 1, 'A3 iso: style-only changes trigger 0 rebuilds');

                // Independent viewer with identical grid + origin shares cached mesh
                const mShared = await rIso2.setIsosurface('esp', {
                    values: new Float32Array(vals), dims: [gn, gn, gn], origin: [0, 0, 0], spacing: 1.0, iso: 0.35, opacity: 0.9,
                });
                assert.strictEqual(mShared, m0, 'A3 iso: independent viewer shares mesh for identical field+origin');
                assert.strictEqual(isoDispatches, 1, 'A3 iso: zero dispatch on shared isosurface hit');

                // Changing origin MUST rebuild geometry and shift centre
                const mOrig = await rIso1.setIsosurface('esp', { origin: [5, -2, 3] });
                assert(mOrig && mOrig !== m0, 'A3 iso: changing origin rebuilds geometry');
                assert.strictEqual(isoDispatches, 2, 'A3 iso: origin change dispatches build');
                assert(Math.abs((mOrig.centre[0] - m0.centre[0]) - 5) < 1e-4
                    && Math.abs((mOrig.centre[1] - m0.centre[1]) + 2) < 1e-4
                    && Math.abs((mOrig.centre[2] - m0.centre[2]) - 3) < 1e-4,
                    `A3 iso: origin shift reflected in mesh centre (${m0.centre} -> ${mOrig.centre})`);

                // Changing transform MUST rebuild geometry; style change afterwards must NOT
                const xfIso = { t: [2, 3, -1], u: [0, -1, 0, 1, 0, 0, 0, 0, 1] };
                const mXf = await rIso1.setIsosurface('esp', { transform: xfIso });
                assert(mXf && mXf !== mOrig, 'A3 iso: changing transform rebuilds geometry');
                assert.strictEqual(isoDispatches, 3);
                const mXfStyle = await rIso1.setIsosurface('esp', { opacity: 0.25 });
                assert.strictEqual(mXfStyle, mXf, 'A3 iso: style update after transform change preserves mesh');
                assert.strictEqual(isoDispatches, 3);

                // Reflected transform (det < 0) rebuilds and keeps outward CCW winding
                const mRefl = await rIso1.setIsosurface('esp', { transform: { t: [0, 0, 0], u: [-1, 0, 0, 0, 1, 0, 0, 0, 1] } });
                assert(mRefl && mRefl !== mXf, 'A3 iso: negative-determinant transform rebuilds geometry');
                assert.strictEqual(isoDispatches, 4);
                const decOctIso = (o2) => {
                    const ox = mRefl.normalsOct[o2] / 32767, oy = mRefl.normalsOct[o2 + 1] / 32767;
                    let nx = ox, ny = oy, nz = 1 - Math.abs(ox) - Math.abs(oy);
                    if (nz < 0) { nx = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1); ny = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1); }
                    const l = Math.hypot(nx, ny, nz) || 1;
                    return [nx / l, ny / l, nz / l];
                };
                let reflBad = 0;
                for (let t = 0; t < mRefl.indices.length; t += 3) {
                    const a = mRefl.indices[t], b = mRefl.indices[t + 1], c = mRefl.indices[t + 2];
                    const a3 = a * 3, b3 = b * 3, c3 = c * 3;
                    const ux = mRefl.positions[b3] - mRefl.positions[a3], uy = mRefl.positions[b3 + 1] - mRefl.positions[a3 + 1], uz = mRefl.positions[b3 + 2] - mRefl.positions[a3 + 2];
                    const vx = mRefl.positions[c3] - mRefl.positions[a3], vy = mRefl.positions[c3 + 1] - mRefl.positions[a3 + 1], vz = mRefl.positions[c3 + 2] - mRefl.positions[a3 + 2];
                    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
                    const na = decOctIso(a * 2), nb = decOctIso(b * 2), nc = decOctIso(c * 2);
                    if (fx * (na[0] + nb[0] + nc[0]) + fy * (na[1] + nb[1] + nc[1]) + fz * (na[2] + nb[2] + nc[2]) < -1e-5) reflBad++;
                }
                assert.strictEqual(reflBad, 0, 'A3 iso: reflected transform keeps outward CCW triangle winding');
                rIso1.dispose();
                rIso2.dispose();
            } finally {
                delete sandbox.window.py2dmolWorkers;
            }
        }

        // 14c. Two viewers requesting one mesh where either disposes mid-build -> 1 dispatch & correct survivor
        {
            cache.clear();
            const fLease = { coords: [[300, 300, 300], [303.8, 300, 300], [307.6, 300, 300]], chains: ['A', 'A', 'A'], position_types: ['P', 'P', 'P'], position_names: ['ALA', 'GLY', 'VAL'] };
            for (const disposeWhich of ['first', 'second', 'removeSecond']) {
                cache.clear();
                let dispatches = 0;
                let resolvePending = null;
                let pendingArgs = null;
                sandbox.window.py2dmolWorkers = {
                    isSupported: () => true,
                    buildSurfaceAsync: (atomData, opts) => {
                        dispatches++;
                        pendingArgs = { atomData, opts };
                        return new Promise((res) => { resolvePending = res; });
                    },
                };
                try {
                    const rA = makeRenderer([fLease]);
                    const rB = makeRenderer([fLease]);
                    const pA = rA.setSurface({ preset: 'coarse' });
                    const pB = rB.setSurface({ preset: 'coarse' });
                    assert.strictEqual(dispatches, 1, `A3 lease (${disposeWhich}): exactly 1 worker dispatch`);
                    assert.strictEqual(cache.meshCacheStats().pending, 1, 'A3 lease: 1 pending build while in flight');
                    if (disposeWhich === 'first') rA.dispose();
                    else if (disposeWhich === 'second') rB.dispose();
                    else rB.removeSurface('default');
                    assert.strictEqual(cache.meshCacheStats().pending, 1,
                        `A3 lease (${disposeWhich}): pending entry stays alive for surviving waiter`);

                    const built = mesher.buildGaussianSurface(pendingArgs.atomData, Object.assign({}, pendingArgs.opts, { noWorker: true }));
                    resolvePending(built);
                    const [resA, resB] = await Promise.all([pA, pB]);
                    assert.strictEqual(cache.meshCacheStats().pending, 0, 'A3 lease: pending cleared once settled');
                    if (disposeWhich === 'first') {
                        assert.strictEqual(resA, null, 'A3 lease: disposed first viewer gets null');
                        assert(resB && resB === built && rB.getSurface().mesh === built, 'A3 lease: surviving second viewer gets built mesh');
                        rB.dispose();
                    } else {
                        assert(resA && resA === built && rA.getSurface().mesh === built, 'A3 lease: surviving first viewer gets built mesh');
                        assert.strictEqual(resB, null, `A3 lease (${disposeWhich}): cancelled second viewer gets null`);
                        rA.dispose();
                        rB.dispose();
                    }
                } finally {
                    delete sandbox.window.py2dmolWorkers;
                }
            }

            // Single viewer disposing mid-build clears pending entry immediately with 0 leaks / rejections
            cache.clear();
            let resolveLonely = null;
            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildSurfaceAsync: () => new Promise((res) => { resolveLonely = res; }),
            };
            try {
                const rLonely = makeRenderer([fLease]);
                const pLonely = rLonely.setSurface({ preset: 'coarse' });
                assert.strictEqual(cache.meshCacheStats().pending, 1);
                rLonely.dispose();
                assert.strictEqual(cache.meshCacheStats().pending, 0, 'A3 lease: disposing sole waiter immediately clears pending entry');
                resolveLonely(mesher.buildGaussianSurface(mesher.collectModeAAtoms(fLease, {}), { spacing: 1.45 }));
                assert.strictEqual(await pLonely, null, 'A3 lease: disposed sole waiter resolves cleanly to null');
                assert.strictEqual(cache.meshCacheStats().pending, 0);
            } finally {
                delete sandbox.window.py2dmolWorkers;
            }
        }

        // 14d. Worker failure + retry, and sync fallback past cache limits
        {
            const fRetry = { coords: [[400, 400, 400], [403.8, 400, 400], [407.6, 400, 400]], chains: ['A', 'A', 'A'], position_types: ['P', 'P', 'P'], position_names: ['ALA', 'ALA', 'ALA'] };
            const fSync = { coords: [[450, 400, 400], [453.8, 400, 400], [457.6, 400, 400]], chains: ['A', 'A', 'A'], position_types: ['P', 'P', 'P'], position_names: ['ALA', 'ALA', 'ALA'] };
            cache.clear();
            cache.setConfig({ maxBytes: 1024, maxEntries: 1 });
            let shouldFail = true;
            let attempts = 0;
            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildSurfaceAsync: async (atomData, opts) => {
                    attempts++;
                    await tick();
                    if (shouldFail) throw new Error('boom-worker-a3');
                    return mesher.buildGaussianSurface(atomData, Object.assign({}, opts, { noWorker: true }));
                },
            };
            try {
                const r1 = makeRenderer([fRetry]);
                const r2 = makeRenderer([fRetry]);
                const [e1, e2] = await Promise.allSettled([
                    r1.setSurface({ preset: 'coarse' }),
                    r2.setSurface({ preset: 'coarse' }),
                ]);
                assert.strictEqual(e1.status, 'rejected');
                assert.strictEqual(e2.status, 'rejected');
                assert.strictEqual(attempts, 1, 'A3 fail: shared failed build only dispatched once');
                assert.strictEqual(cache.meshCacheStats().pending, 0, 'A3 fail: pending empty after failure');
                assert.strictEqual(r1.getSurface().building, false);
                assert.strictEqual(r2.getSurface().building, false);

                // Retry succeeds even though mesh size exceeds tiny 1024-byte cap
                shouldFail = false;
                const mRetry = await r1.setSurface({ preset: 'coarse' });
                assert(mRetry && mRetry.vertexCount > 20, 'A3 retry: worker retry succeeds past cache byte limit');
                assert.strictEqual(cache.meshCacheStats().pending, 0);
                assert(cache.meshCacheStats().retainedBytes <= 1024, 'A3 retry: oversized mesh not retained past maxBytes');

                // Sync fallback past 0-byte / 1024-byte limit
                const mSync1 = await r2.setSurface({ preset: 'coarse', sync: true });
                assert(mSync1 && mSync1.vertexCount > 20, 'A3 sync fallback works past maxBytes=1024');
                cache.setConfig({ maxBytes: 0, maxEntries: 0 });
                const mSync0 = await makeRenderer([fSync]).setSurface({ preset: 'coarse', sync: true });
                assert(mSync0 && mSync0.vertexCount > 20, 'A3 sync fallback works when cache disabled (maxBytes=0)');
                assert.strictEqual(cache.meshCacheStats().retainedBytes, 0);
                assert.strictEqual(cache.meshCacheStats().pending, 0);
                r1.dispose();
                r2.dispose();
            } finally {
                delete sandbox.window.py2dmolWorkers;
                cache.setConfig(null);
            }
        }

        // 14e. Deterministic retainedBytes tracking & byte-capped eviction (leased preserved over unleased)
        {
            cache.clear();
            const mkFrame = (dx) => ({
                coords: [[dx, 500, 0], [dx + 3.8, 500, 0], [dx + 7.6, 500, 0], [dx + 11.4, 500, 0]],
                chains: ['A', 'A', 'A', 'A'],
                position_types: ['P', 'P', 'P', 'P'],
                position_names: ['ALA', 'ALA', 'ALA', 'ALA'],
            });
            const rKeep = makeRenderer([mkFrame(0)]);
            const mKeep = await rKeep.setSurface({ preset: 'coarse', sync: true });
            const oneMeshBytes = meshBytes(mKeep);
            const oneTotalBytes = cache.meshCacheStats().retainedBytes;
            assert(oneTotalBytes > oneMeshBytes,
                `A3 bytes: retainedBytes (${oneTotalBytes}) includes retained input snapshot bytes above mesh bytes (${oneMeshBytes})`);

            // Cap at 2.2x one entry (mesh + retained input): holds at most 2 entries
            cache.setConfig({ maxBytes: Math.floor(oneTotalBytes * 2.2), maxEntries: 64 });
            const rDisp = makeRenderer([mkFrame(50)]);
            const mDisp = await rDisp.setSurface({ preset: 'coarse', sync: true });
            rDisp.dispose(); // release lease so mDisp becomes evictable ahead of rKeep's leased mKeep

            const rNew = makeRenderer([mkFrame(100)]);
            const mNew = await rNew.setSurface({ preset: 'coarse', sync: true });
            const stNow = cache.meshCacheStats();
            assert(stNow.retainedBytes <= Math.floor(oneTotalBytes * 2.2),
                `A3 bytes: retainedBytes (${stNow.retainedBytes}) stays bounded under maxBytes (${stNow.maxBytes})`);
            assert.strictEqual(stNow.entries, 2, 'A3 bytes: evicted down to 2 entries under byte cap');
            // Re-requesting rKeep's frame hits cache (mKeep preserved ahead of unleased rDisp!)
            let checkDispatches = 0;
            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildSurfaceAsync: async (ad, opts) => { checkDispatches++; return mesher.buildGaussianSurface(ad, opts); },
            };
            try {
                const mKeepAgain = await makeRenderer([mkFrame(0)]).setSurface({ preset: 'coarse' });
                assert.strictEqual(mKeepAgain, mKeep, 'A3 eviction: leased mesh preserved ahead of disposed unleased mesh');
                assert.strictEqual(checkDispatches, 0);
            } finally {
                delete sandbox.window.py2dmolWorkers;
                rKeep.dispose();
                rNew.dispose();
                cache.setConfig(null);
                cache.clear();
            }
        }
        // 15. W6 multi-chain sharding + rawWorld merge bit-exact parity & eligibility guards
        {
            const mkCompactMultiChain = (counts) => {
                let total = 0;
                for (const c of counts) total += c;
                const coords = new Float32Array(total * 3);
                const owners = new Int32Array(total);
                const chains = new Uint16Array(total);
                const chainNames = counts.map((_, ci) => String.fromCharCode(65 + ci));
                let idx = 0;
                for (let ci = 0; ci < counts.length; ci++) {
                    const ox = (ci % 2) * 35;
                    const oy = ((ci / 2) | 0) * 35;
                    for (let j = 0; j < counts[ci]; j++) {
                        const x = ox + (j % 10) * 1.4;
                        const y = oy + (((j / 10) | 0) % 10) * 1.4;
                        const z = ((j / 100) | 0) * 1.4;
                        coords[idx * 3] = x;
                        coords[idx * 3 + 1] = y;
                        coords[idx * 3 + 2] = z;
                        owners[idx] = ci * 200 + ((j / 8) | 0);
                        chains[idx] = ci;
                        idx++;
                    }
                }
                return { coords, owners, chains, chainNames, caOnly: false };
            };

            const checkClosed = (indices) => {
                const edges = new Set();
                for (let i = 0; i < indices.length; i += 3) {
                    const tri = [indices[i], indices[i + 1], indices[i + 2]];
                    for (let e = 0; e < 3; e++) {
                        const a = tri[e], b = tri[(e + 1) % 3];
                        edges.add(`${a},${b}`);
                    }
                }
                let open = 0;
                for (const key of edges) {
                    const [a, b] = key.split(',');
                    if (!edges.has(`${b},${a}`)) open++;
                }
                return open;
            };

            const atomData4k = mkCompactMultiChain([1000, 1000, 1000, 1000]);
            const buildOpts = { spacing: 1.8 };
            const refMesh = mesher.buildGaussianSurface(atomData4k, buildOpts);
            assert(refMesh && refMesh.vertexCount > 100 && refMesh.closed === true, 'W6 ref mesh valid');

            // 4 chains into 4 shards matches single-pass buildGaussianSurface bit-for-bit
            const shards4 = mesher.shardGaussianInput(atomData4k, 4, 4000);
            assert(Array.isArray(shards4) && shards4.length === 4, 'W6 shards 4 balanced chains into 4 shards');
            const rawParts4 = shards4.map((sd) => mesher.buildGaussianSurface(sd, Object.assign({}, buildOpts, { _rawWorld: true })));
            assert(rawParts4.every((p) => p && p.rawWorld === true), 'W6 rawWorld flag preserved on shard outputs');
            const merged4 = mesher.mergeGaussianMeshes(rawParts4);
            assert(merged4, 'W6 mergeGaussianMeshes returns valid mesh');
            assert.strictEqual(merged4.vertexCount, refMesh.vertexCount);
            assert.strictEqual(merged4.triCount, refMesh.triCount);
            assert.strictEqual(merged4.indexBits, refMesh.indexBits);
            assert.strictEqual(merged4.closed, true);
            assert.deepStrictEqual(merged4.centre, refMesh.centre);
            assert.strictEqual(merged4.radius, refMesh.radius);
            assert.strictEqual(Buffer.compare(Buffer.from(merged4.positions.buffer), Buffer.from(refMesh.positions.buffer)), 0, 'W6 positions bit-exact');
            assert.strictEqual(Buffer.compare(Buffer.from(merged4.normalsOct.buffer), Buffer.from(refMesh.normalsOct.buffer)), 0, 'W6 normalsOct bit-exact');
            assert.strictEqual(Buffer.compare(Buffer.from(merged4.enclosure.buffer), Buffer.from(refMesh.enclosure.buffer)), 0, 'W6 enclosure bit-exact');
            assert.strictEqual(Buffer.compare(Buffer.from(merged4.resIds.buffer), Buffer.from(refMesh.resIds.buffer)), 0, 'W6 resIds bit-exact');
            assert.strictEqual(Buffer.compare(Buffer.from(merged4.indices.buffer), Buffer.from(refMesh.indices.buffer)), 0, 'W6 indices bit-exact');
            assert.strictEqual(checkClosed(merged4.indices), 0, 'W6 4-shard merged surface has zero open edges');

            // LPT packing (4 chains into 2 shards) preserves counts, bounds, and closed topology
            const shards2 = mesher.shardGaussianInput(atomData4k, 2, 4000);
            assert(Array.isArray(shards2) && shards2.length === 2, 'W6 LPT packs 4 chains into 2 shards');
            const merged2 = mesher.mergeGaussianMeshes(
                shards2.map((sd) => mesher.buildGaussianSurface(sd, Object.assign({}, buildOpts, { _rawWorld: true })))
            );
            assert.strictEqual(merged2.vertexCount, refMesh.vertexCount);
            assert.strictEqual(merged2.triCount, refMesh.triCount);
            assert.deepStrictEqual(merged2.centre, refMesh.centre);
            assert.strictEqual(merged2.radius, refMesh.radius);
            assert.strictEqual(merged2.closed, true);
            assert.strictEqual(checkClosed(merged2.indices), 0, 'W6 2-shard LPT merged surface has zero open edges');

            // Eligibility guards: <4000 atoms, single-chain, and >85% single-chain dominated inputs return null
            assert.strictEqual(mesher.shardGaussianInput(mkCompactMultiChain([500, 500]), 4, 4000), null, 'W6 skips <minAtoms');
            assert.strictEqual(mesher.shardGaussianInput(mkCompactMultiChain([4000]), 4, 4000), null, 'W6 skips single chain');
            assert.strictEqual(mesher.shardGaussianInput(mkCompactMultiChain([3600, 400]), 4, 4000), null, 'W6 skips >85% dominant chain');
        }
    }

    // 16. Wave 2 surface/mesher regressions (SURF-1..8, 10..12, 14, 16)
    {
        const cache = sandbox.window.py2dmolSurfaceCache;
        const mkSmallFrame = (dx, coordsVersion) => {
            const f = {
                coords: [[dx, 0, 0], [dx + 3.8, 0, 0], [dx + 7.6, 0, 0], [dx + 11.4, 0, 0]],
                chains: ['A', 'A', 'A', 'A'],
                position_types: ['P', 'P', 'P', 'P'],
                position_names: ['ALA', 'ALA', 'ALA', 'ALA'],
            };
            if (coordsVersion !== undefined) f._coordsVersion = coordsVersion;
            return f;
        };
        const prevStamps = sandbox.window.__surfaceStamps || 0;

        // 16a. SURF-1 + SURF-2: lease token guard & cancelByKey only on last pending waiter
        cache.clear();
        const rL1 = makeRenderer([mkSmallFrame(0)]);
        const rL2 = makeRenderer([mkSmallFrame(0)]);
        const pendingResolvers = [];
        const cancelCalls = [];
        sandbox.window.py2dmolWorkers = {
            isSupported: () => true,
            buildSurfaceAsync: () => new Promise((resolve) => pendingResolvers.push(resolve)),
            cancelByKey: (k) => cancelCalls.push(k),
        };
        try {
            const pA = rL1.setSurface({ preset: 'coarse' });
            const staleLease = cache._viewerLeases.get(rL1).get('default');
            assert(staleLease, 'SURF-1: initial pending lease recorded');

            // Second waiter attaches to same pending record
            const pB = rL2.setSurface({ preset: 'coarse' });
            assert.strictEqual(cancelCalls.length, 0);

            // Disposing rL1 must NOT cancel while rL2 still waits
            rL1.dispose();
            assert.strictEqual(cancelCalls.length, 0, 'SURF-2: cancelByKey must NOT fire while second waiter active');

            // Superseding lease on rL2 replaces old lease on same slot
            const oldLease2 = cache._viewerLeases.get(rL2).get('default');
            const rL3 = makeRenderer([mkSmallFrame(200)]);
            const pC = rL2.setSurface({ preset: 'detailed' });
            const newLease2 = cache._viewerLeases.get(rL2).get('default');
            assert.notStrictEqual(oldLease2, newLease2);
            assert.strictEqual(cache.releaseLease(rL2, 'default', oldLease2), false,
                'SURF-1: releasing superseded lease token must return false and preserve newer lease');

            // Dropping rL3? Wait: dropping rL2 drops last waiter on fine key -> triggers cancelByKey
            rL2.dispose();
            rL3.dispose();
            assert(cancelCalls.length >= 1, 'SURF-2: cancelByKey fires when last pending waiter drops');

            // Settle paused worker calls cleanly
            const dummyMesh = mesher.buildGaussianSurface(
                mesher.extractGaussianInput(mkSmallFrame(0), { preset: 'coarse' }).atomData,
                { preset: 'coarse' }
            );
            for (const res of pendingResolvers) res(dummyMesh);
            await Promise.allSettled([pA, pB, pC]);
        } finally {
            delete sandbox.window.py2dmolWorkers;
            cache.clear();
        }

        // 16b. SURF-3 + SURF-4: maxBytes=0 retains 0 bytes and drops strong input snapshot retention
        {
            cache.setConfig({ maxBytes: 0, maxEntries: 64 });
            let workerDispatches = 0;
            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildSurfaceAsync: async (ad, opts) => {
                    workerDispatches++;
                    return mesher.buildGaussianSurface(ad, opts);
                },
            };
            try {
                const r0a = makeRenderer([mkSmallFrame(0)]);
                const m0a = await r0a.setSurface({ preset: 'coarse' });
                assert(m0a && Object.isFrozen(m0a), 'SURF-16: cached/built mesh must be frozen');
                assert.strictEqual(cache.meshCacheStats().retainedBytes, 0,
                    'SURF-3: maxBytes=0 retains 0 bytes (including input snapshot)');
                const r0b = makeRenderer([mkSmallFrame(0)]);
                await r0b.setSurface({ preset: 'coarse' });
                assert.strictEqual(workerDispatches, 2, 'SURF-3/4: maxBytes=0 does not retain uncached entries');
                r0a.dispose();
                r0b.dispose();
            } finally {
                delete sandbox.window.py2dmolWorkers;
                cache.setConfig(null);
                cache.clear();
            }
        }

        // 16c. SURF-5: style-only setIsosurface hits ISO_INPUT_MEMO with 0 extra __surfaceStamps
        {
            const pts = [];
            const vals = [];
            for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) for (let z = -2; z <= 2; z++) {
                pts.push(x * 1.2, y * 1.2, z * 1.2);
                vals.push(Math.exp(-(x * x + y * y + z * z) * 0.25));
            }
            const rIso2 = makeRenderer([mkSmallFrame(0)]);
            const mIso1 = await rIso2.setIsosurface('iso_memo', {
                points: new Float32Array(pts),
                values: new Float32Array(vals),
                iso: 0.35,
                style: 'solid',
                opacity: 0.85,
                sync: true,
            });
            assert(mIso1 && mIso1.vertexCount > 10, 'SURF-5: initial isosurface built');
            sandbox.window.__surfaceStamps = 0;
            const mIso2 = await rIso2.setIsosurface('iso_memo', {
                opacity: 0.4,
                colormap: 'plasma',
                sync: true,
            });
            assert.strictEqual(sandbox.window.__surfaceStamps, 0,
                'SURF-5: style-only setIsosurface must reuse ISO_INPUT_MEMO with 0 identity restamps');
            assert.strictEqual(mIso2, mIso1, 'SURF-5: style-only setIsosurface preserves mesh instance');
            rIso2.dispose();
            cache.clear();
        }

        // 16d. SURF-7 + SURF-8: _coordsVersion bumps trigger rebuild; empty/rejected builds clear stale st.mesh
        {
            const fMut = mkSmallFrame(0, 1);
            const rMut = makeRenderer([fMut]);
            const m1 = await rMut.setSurface({ preset: 'coarse', sync: true });
            assert(m1, 'SURF-7: initial surface built');

            // In-place frame coordinate mutation + _coordsVersion bump triggers rebuild
            fMut.coords = [[0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0]];
            fMut._coordsVersion = 2;
            rMut.coords = fMut.coords;
            await rMut._syncSurfaceForCurrentFrame();
            const m2 = rMut._surfaceLayers.get('default').mesh;
            assert(m2 && m2 !== m1, 'SURF-7: bumped _coordsVersion forces rebuild instead of stale short-circuit');

            // SURF-8: empty frame (!resolved) clears stale st.mesh
            fMut.coords = [];
            fMut.chains = [];
            fMut.position_types = [];
            fMut.position_names = [];
            fMut._coordsVersion = 3;
            rMut.coords = [];
            await rMut._syncSurfaceForCurrentFrame();
            assert.strictEqual(rMut._surfaceLayers.get('default').mesh, null,
                'SURF-8: empty resolved input clears stale st.mesh');

            // SURF-8: rejected worker build clears stale st.mesh instead of keeping prior frame mesh
            fMut.coords = mkSmallFrame(5).coords;
            fMut.chains = ['A', 'A', 'A', 'A'];
            fMut.position_types = ['P', 'P', 'P', 'P'];
            fMut.position_names = ['ALA', 'ALA', 'ALA', 'ALA'];
            fMut._coordsVersion = 4;
            rMut.coords = fMut.coords;
            await rMut._syncSurfaceForCurrentFrame();
            assert(rMut._surfaceLayers.get('default').mesh, 'SURF-8 setup: restored valid mesh');

            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildSurfaceAsync: async () => { throw new Error('worker-boom'); },
            };
            try {
                fMut.coords = mkSmallFrame(40).coords;
                fMut._coordsVersion = 5;
                rMut.coords = fMut.coords;
                let threw = false;
                try {
                    await rMut.setSurface({ preset: 'coarse' });
                } catch (_) {
                    threw = true;
                }
                assert(threw, 'SURF-8: rejected worker build rejects setSurface');
                assert.strictEqual(rMut._surfaceLayers.get('default').mesh, null,
                    'SURF-8: worker rejection clears stale st.mesh');
            } finally {
                delete sandbox.window.py2dmolWorkers;
                rMut.dispose();
                cache.clear();
            }
        }

        // 16e. SURF-10 + SURF-11 + SURF-12 + SURF-14 + SURF-16
        {
            const fA = {
                coords: [[0, 0, 0], [3.8, 0, 0], [7.6, 0, 0], [11.4, 0, 0], [40, 0, 0], [43.8, 0, 0], [47.6, 0, 0], [51.4, 0, 0]],
                chains: ['A', 'A', 'A', 'A', 'B', 'B', 'B', 'B'],
                position_types: ['P', 'P', 'P', 'P', 'P', 'P', 'P', 'P'],
                position_names: ['ALA', 'ALA', 'ALA', 'ALA', 'ALA', 'ALA', 'ALA', 'ALA'],
            };
            const rOpt = makeRenderer([fA]);
            await rOpt.setSurface({ preset: 'coarse', chains: ['A'], style: 'wireframe', sync: true });
            assert.deepStrictEqual(rOpt._surfaceLayers.get('default').chains, ['A']);

            // SURF-10: same-key call preserves/applies updated preset & excludeLigands, then rebuilds on updated chains
            const mSameOptBefore = rOpt._surfaceLayers.get('default').mesh;
            await rOpt.setSurface({ sigma: 2.3, iso: 0.9, spacing: 1.45, chains: ['A'], preset: 'detailed', excludeLigands: true, sync: true });
            const stOpt = rOpt._surfaceLayers.get('default');
            assert.strictEqual(stOpt.mesh, mSameOptBefore, 'SURF-10: same-key setSurface preserves mesh');
            assert.strictEqual(stOpt.preset, 'detailed', 'SURF-10: same-key setSurface updates preset');
            assert.strictEqual(stOpt.excludeLigands, true, 'SURF-10: same-key setSurface applies updated excludeLigands');
            await rOpt.setSurface({ chains: ['B'], preset: 'detailed', sync: true });
            assert.deepStrictEqual(rOpt._surfaceLayers.get('default').chains, ['B'], 'SURF-10: updated chains applied cleanly');

            // SURF-16: setPointCloud tolerates null coordinate entries cleanly
            const pcSum = rOpt.setPointCloud('pc_null', {
                positions: [null, [40, 0, 0], undefined, [44, 0, 0]],
                channels: { s: [0.1, 0.25, 0.5, 0.9] },
                activeChannel: 's',
            });
            assert(pcSum && pcSum.count === 4, 'SURF-16: setPointCloud handles null coordinate entries safely');
            assert(Number.isNaN(rOpt._pointLayers.get('pc_null').positions[0]),
                'SURF-16: null entry packs as NaN without breaking channel index alignment');

            // SURF-11: unknown surfaceId returns null
            const badProj = await rOpt.projectPointCloudToSurface('pc_null', 's', { surfaceId: 'no_such_slot', sync: true });
            assert.strictEqual(badProj, null, 'SURF-11: unknown surfaceId must return null');

            // SURF-11: sticky projection survives non-destructive updates with colormap/range preserved, cleared on solid mode
            const pOk = await rOpt.projectPointCloudToSurface('pc_null', 's', {
                colormap: 'inferno', vmin: 0.1, vmax: 0.95, sync: true,
            });
            assert(pOk && rOpt._surfaceLayers.get('default').projection, 'SURF-11 setup: projection attached');
            await rOpt.setSurface({ colorMode: 'solid', sync: true });
            assert.strictEqual(rOpt._surfaceLayers.get('default').projection, null,
                'SURF-11: non-scalar colorMode clears sticky projection');

            // Re-project then update point cloud -> dependent projection refreshes preserving colormap/vmin/vmax
            await rOpt.projectPointCloudToSurface('pc_null', 's', { colormap: 'plasma', vmin: 0.05, vmax: 0.85, sync: true });
            const valsBefore = Float32Array.from(rOpt._surfaceLayers.get('default').projection.vals);
            rOpt.setPointCloud('pc_null', {
                positions: [[41, 1, 0], [45, 1, 0], [49, 1, 0]],
                channels: { s: [0.85, 0.85, 0.85] },
                activeChannel: 's',
                sync: true,
            });
            await new Promise((r) => setTimeout(r, 10));
            const stAfterPc = rOpt._surfaceLayers.get('default');
            assert(stAfterPc.projection && stAfterPc.colormap === 'plasma'
                && Math.abs(stAfterPc.vmin - 0.05) < 1e-6
                && Math.abs(stAfterPc.vmax - 0.85) < 1e-6,
                'SURF-11/SURF-16: replacing point cloud re-projects and preserves colormap/range');
            let changed = false;
            for (let i = 0; i < valsBefore.length; i++) {
                if (Math.abs(valsBefore[i] - stAfterPc.projection.vals[i]) > 1e-4) { changed = true; break; }
            }
            assert(changed, 'SURF-16: replacing point cloud recomputes projected vertex values');
            rOpt.dispose();

            // SURF-12: concurrent same-key setSurface calls on one viewer both resolve to the built mesh (not null)
            cache.clear();
            const rConc = makeRenderer([mkSmallFrame(90)]);
            let concDispatches = 0;
            sandbox.window.py2dmolWorkers = {
                isSupported: () => true,
                buildSurfaceAsync: async (ad, opts) => {
                    concDispatches++;
                    await new Promise((r) => setTimeout(r, 5));
                    return mesher.buildGaussianSurface(ad, opts);
                },
            };
            try {
                const [mc1, mc2] = await Promise.all([
                    rConc.setSurface({ preset: 'coarse' }),
                    rConc.setSurface({ preset: 'coarse' }),
                ]);
                assert(mc1 && mc2 && mc1 === mc2 && Object.isFrozen(mc1), 'SURF-12/SURF-16: concurrent same-key calls on one viewer both resolve to frozen mesh');
                assert.strictEqual(concDispatches, 1, 'SURF-12: coalesced concurrent same-key build runs once');
            } finally {
                delete sandbox.window.py2dmolWorkers;
                rConc.dispose();
                cache.clear();
            }

            // SURF-17: synchronous surface completion leaves _surfaceInFlightPromises empty,
            // and returning A -> B -> A invalidates an obsolete in-flight Frame B generation
            {
                cache.clear();
                const rSyncProm = makeRenderer([mkSmallFrame(120)]);
                const syncProm = rSyncProm.setSurface({ preset: 'coarse', sync: true });
                assert.strictEqual(
                    rSyncProm._surfaceInFlightPromises ? rSyncProm._surfaceInFlightPromises.size : 0,
                    0,
                    'SURF-17: synchronous setSurface completion must not leak resolved promise into _surfaceInFlightPromises'
                );
                await syncProm;
                rSyncProm.dispose();
                cache.clear();

                const frameA = mkSmallFrame(200);
                const frameB = mkSmallFrame(240, 2);
                const rRace = makeRenderer([frameA, frameB]);
                const meshA = await rRace.setSurface({ preset: 'coarse', sync: true });
                assert(meshA, 'SURF-17 setup: Frame A mesh built');
                const meshAKey = rRace._surfaceLayers.get('default').meshKey;

                let resolveDeferredB = null;
                let deferredStarted = false;
                sandbox.window.py2dmolWorkers = {
                    isSupported: () => true,
                    buildSurfaceAsync: () => {
                        deferredStarted = true;
                        return new Promise((resolve) => { resolveDeferredB = resolve; });
                    },
                };
                try {
                    rRace.currentFrame = 1;
                    rRace.coords = frameB.coords;
                    rRace._syncSurfaceForCurrentFrame();
                    assert.strictEqual(deferredStarted, true, 'SURF-17 setup: Frame B started async surface build');
                    const genB = rRace._surfaceBuildGens.get('default');

                    // Switch back to Frame A while B is still pending
                    rRace.currentFrame = 0;
                    rRace.coords = frameA.coords;
                    rRace._syncSurfaceForCurrentFrame();
                    const genAfterReturn = rRace._surfaceBuildGens.get('default');
                    assert(genAfterReturn > genB, 'SURF-17: returning to Frame A invalidates pending Frame B generation');
                    assert.strictEqual(rRace._surfaceLayers.get('default').building, false,
                        'SURF-17: returning to already-matching Frame A clears building flag');

                    // Deferred B completes later; must NOT overwrite Frame A mesh or re-enable building
                    const dummyB = mesher.buildGaussianSurface({
                        coords: Float32Array.from([10, 0, 0, 13.8, 0, 0, 10, 3.8, 0]),
                        owners: Int32Array.from([0, 1, 2]),
                        chains: Int32Array.from([0, 0, 0]),
                    }, { iso: 0.25, spacing: 1.5, sync: true });
                    resolveDeferredB(dummyB);
                    await new Promise((r) => setTimeout(r, 15));
                    assert.strictEqual(rRace._surfaceLayers.get('default').meshKey, meshAKey,
                        'SURF-17: obsolete Frame B completion must not replace Frame A mesh');
                    assert.strictEqual(rRace._surfaceLayers.get('default').building, false);
                } finally {
                    delete sandbox.window.py2dmolWorkers;
                    rRace.dispose();
                    cache.clear();
                }
            }

            // SURF-14: scattered points smoothPasses: null -> 1 pass (matches omitted); smoothPasses: 0 -> 0 passes
            const sPts = [];
            const sVals = [];
            for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) for (let z = -2; z <= 2; z++) {
                sPts.push(x * 1.4, y * 1.4, z * 1.4);
                sVals.push(Math.exp(-(x * x + y * y + z * z) * 0.22));
            }
            const isoBase = { points: new Float32Array(sPts), values: new Float32Array(sVals), iso: 0.25 };
            const mDef = mesher.buildScalarFieldIsosurface(isoBase);
            const mNull = mesher.buildScalarFieldIsosurface({ ...isoBase, smoothPasses: null });
            const mZero = mesher.buildScalarFieldIsosurface({ ...isoBase, smoothPasses: 0 });
            assert(mDef && mNull && mZero);
            assert.deepStrictEqual(mNull.positions, mDef.positions, 'SURF-14: smoothPasses: null defaults to 1 pass');
            let diffZero = false;
            for (let i = 0; i < mDef.positions.length; i++) {
                if (mDef.positions[i] !== mZero.positions[i]) { diffZero = true; break; }
            }
            assert(diffZero, 'SURF-14: smoothPasses: 0 skips smoothing vs default 1 pass');

            // SURF-18: setPointCloud preserves geomVersion on identical positions and skips auto-reproject with reproject: false
            {
                const rPc = makeRenderer([mkSmallFrame(130)]);
                await rPc.setSurface({ preset: 'coarse', sync: true });
                rPc.setPointCloud('pc_gv', {
                    positions: [[41, 1, 0], [45, 1, 0], [49, 1, 0]],
                    channels: { s: [0.2, 0.5, 0.8] },
                    activeChannel: 's',
                });
                const gv1 = rPc._pointLayers.get('pc_gv').geomVersion;
                await rPc.projectPointCloudToSurface('pc_gv', 's', { sync: true });
                const projBefore = Float32Array.from(rPc._surfaceLayers.get('default').projection.vals);
                rPc.setPointCloud('pc_gv', {
                    positions: [[41, 1, 0], [45, 1, 0], [49, 1, 0]],
                    channels: { s: [0.9, 0.9, 0.9] },
                    activeChannel: 's',
                    reproject: false,
                });
                const gv2 = rPc._pointLayers.get('pc_gv').geomVersion;
                assert.strictEqual(gv2, gv1, 'SURF-18: identical positions preserve geomVersion for KNN cache reuse');
                assert.deepStrictEqual(
                    Array.from(rPc._surfaceLayers.get('default').projection.vals),
                    Array.from(projBefore),
                    'SURF-18: reproject: false skips automatic background reprojection'
                );
                rPc.setPointCloud('pc_gv', {
                    positions: [[41, 1, 0], [46, 1, 0], [49, 1, 0]],
                    channels: { s: [0.9, 0.9, 0.9] },
                    activeChannel: 's',
                    reproject: false,
                });
                assert.notStrictEqual(rPc._pointLayers.get('pc_gv').geomVersion, gv1,
                    'SURF-18: changed positions bump geomVersion');
                rPc.dispose();
            }

            // SURF-2: step-back to already-meshed frame cancels superseded in-flight worker job and rebinds lease
            {
                cache.clear();
                const cancels = [];
                const jobs = [];
                const f0 = mkSmallFrame(140);
                const f1 = mkSmallFrame(145);
                const rStep = makeRenderer([f0, f1]);
                rStep.autoSync = true;
                sandbox.window.py2dmolWorkers = {
                    isSupported: () => true,
                    cancelByKey(k) { cancels.push(k); },
                    buildSurfaceAsync(ad, opts) {
                        return new Promise((res) => jobs.push({
                            finish() { res(mesher.buildGaussianSurface(ad, Object.assign({}, opts, { noWorker: true }))); },
                        }));
                    },
                };
                try {
                    const p0 = rStep.setSurface({ preset: 'coarse' });
                    await new Promise((r) => setTimeout(r, 0));
                    jobs[0].finish();
                    await p0;
                    await new Promise((r) => setTimeout(r, 0));
                    rStep.currentFrame = 1; rStep.coords = f1.coords; rStep._syncSurfaceForCurrentFrame();
                    await new Promise((r) => setTimeout(r, 0));
                    assert.strictEqual(cache.stats().pending, 1, 'SURF-2 setup: frame-1 build pending');
                    rStep.currentFrame = 0; rStep.coords = f0.coords; rStep._syncSurfaceForCurrentFrame();
                    await new Promise((r) => setTimeout(r, 0));
                    assert.strictEqual(cache.stats().pending, 0, 'SURF-2: step-back releases pending lease');
                    assert.strictEqual(cancels.length, 1, 'SURF-2: step-back calls cancelByKey once');
                    assert.strictEqual(cache.stats().leases, 1, 'SURF-2: step-back keeps finished lease for frame 0');
                    assert.strictEqual(rStep.getSurface().building, false, 'SURF-2: building cleared on step-back');
                    jobs.forEach((j) => j.finish());
                    await new Promise((r) => setTimeout(r, 0));
                    rStep.dispose();
                } finally {
                    delete sandbox.window.py2dmolWorkers;
                }
            }

            // R5 (SURF-11): switching channel without vmin/vmax must not inherit previous channel bounds on rebuild
            {
                const f0 = mkSmallFrame(160);
                const f1 = mkSmallFrame(165);
                const rCh = makeRenderer([f0, f1]);
                rCh.autoSync = true;
                await rCh.setSurface({ sync: true });
                const pts = [];
                const chA = [];
                const chB = [];
                for (let i = 0; i < 30; i++) {
                    pts.push([i * 1.0, 0, 0]);
                    chA.push(i / 30);
                    chB.push(10 + i);
                }
                rCh.setPointCloud('pc_r5', { positions: pts, channels: { a: chA, b: chB } });
                await rCh.projectPointCloudToSurface('pc_r5', 'a', { sync: true, vmin: 0.1, vmax: 0.9 });
                await rCh.projectPointCloudToSurface('pc_r5', 'b', { sync: true });
                const beforeProj = rCh.getSurface().projection;
                assert.strictEqual(beforeProj.channel, 'b');
                assert.strictEqual(beforeProj.vmin, 10);
                assert.strictEqual(beforeProj.vmax, 39);
                rCh.currentFrame = 1; rCh.coords = f1.coords; rCh._syncSurfaceForCurrentFrame();
                await new Promise((r) => setTimeout(r, 10));
                const afterProj = rCh.getSurface().projection;
                assert.strictEqual(afterProj.channel, 'b');
                assert.strictEqual(afterProj.vmin, 10, 'R5: channel b vmin must not inherit channel a vmin');
                assert.strictEqual(afterProj.vmax, 39, 'R5: channel b vmax must not inherit channel a vmax');
                rCh.dispose();
            }

            // SURF-16 (16a/16d), N8, N9, N11: deep-frozen metadata, ownerKey memo, paletteVersion, _pendingSync, cloud removal/rename
            {
                const f0 = mkSmallFrame(170);
                const r16 = makeRenderer([f0]);
                const xf = { t: [1, 2, 3], u: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
                r16.objectsData.obj1.alignTransform = xf;
                await r16.setSurface('s16', { sync: true, opacity: 0.8 });
                const s16 = r16.getSurface('s16');
                assert(Object.isFrozen(s16.mesh), 'SURF-16a: mesh frozen');
                if (Array.isArray(s16.mesh.centre)) assert(Object.isFrozen(s16.mesh.centre), 'SURF-16a: mesh.centre frozen');
                const mRef = s16.mesh;
                const st16 = r16._surfaceLayers.get('s16');
                const pv0 = st16.paletteVersion || 0;
                await r16.setSurface('s16', { sync: true, opacity: 0.55 });
                assert.strictEqual(r16.getSurface('s16').mesh, mRef, 'SURF-16a: mesh identity preserved');
                assert.strictEqual(st16.paletteVersion || 0, pv0, 'N8: style-only setSurface must not bump paletteVersion');

                // N11: removePointCloud & channel rename clear dependent isosurface and projection
                const pts = [];
                const chA = [];
                for (let i = 0; i < 20; i++) {
                    pts.push([i * 1.0, 0, 0]);
                    chA.push(i / 20);
                }
                r16.setPointCloud('pc16', { positions: pts, channels: { a: chA } });
                await r16.projectPointCloudToSurface('pc16', 'a', { surfaceId: 's16', sync: true });
                assert.strictEqual(r16.getSurface('s16').projection.channel, 'a');
                // Replace cloud renaming channel a -> b
                r16.setPointCloud('pc16', { positions: pts, channels: { b: chA } });
                assert.strictEqual(r16.getSurface('s16').projection, null, 'N11: renaming projected channel clears stale projection');
                // Re-project and remove via empty positions (setPointCloud -> removePointCloud)
                await r16.projectPointCloudToSurface('pc16', 'b', { surfaceId: 's16', sync: true });
                assert(r16.getSurface('s16').projection);
                const isoSlot = {
                    id: 'iso16', enabled: true, source: 'isosurface', atomSource: 'explicit',
                    isoSpec: { cloudId: 'pc16' }, mesh: mRef, meshKey: 'k', building: true,
                    pendingMeshKey: 'pk', _pendingSync: { obj: 'obj1', shownSig: '' }, version: 1,
                };
                r16._surfaceLayers.set('iso16', isoSlot);
                r16.setPointCloud('pc16', { positions: [] });
                assert.strictEqual(r16.getSurface('s16').projection, null, 'N11: empty positions clears dependent projection');
                assert.strictEqual(isoSlot.mesh, null, 'N11: empty positions clears dependent isosurface mesh');
                assert.strictEqual(isoSlot.building, false, 'N11: empty positions clears dependent isosurface building');
                r16.dispose();
            }
        }
        sandbox.window.__surfaceStamps = prevStamps;
    }

    console.log('PASS Mode A backbone, PRO dedupe, cis-Pro, D-AA, nucleic, ligands & caOnly');
    console.log('PASS Mode B PDB/CIF/BCIF keepHeavyAtoms, altLoc/HOH filtering & transforms');
    console.log('PASS Gaussian mesher EXP_LUT, owner weights, Uint16/32, CCW winding & large-chain guard');
    console.log('PASS Channel-independent cached IDW weights with NaN safety');
    console.log('PASS PointCloud signed/high categories, NaN filter, surface projection & 3D-DDA picking');
    console.log('PASS Colormaps, multi-surface slots, scalar-field isosurfaces, clip planes & 3D shapes');
    console.log('PASS Surface reuse matches independent builds; one stamp per new trajectory step');
    console.log('PASS No pending surface build outlives its build, with or without Workers');
    console.log('surface_mesher: ok');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
