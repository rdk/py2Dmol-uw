// Side-by-side CPU benchmark and strict geometric/AO/IDW parity suite:
// Pure JS vs. optional mesher.wasm (scalar) vs. mesher.wasm (SIMD128).
//
// Usage:
//   python3 tools/build_mesher_wasm.py
//   node tests/surface_wasm_bench.js [--iters 7] [--json]
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { performance } = require('perf_hooks');

const ROOT = path.dirname(__dirname);

function parseArgs(argv) {
    const out = { iters: 7, json: false };
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--iters' && i + 1 < argv.length) out.iters = Math.max(1, parseInt(argv[++i], 10) || 7);
        else if (a === '--json') out.json = true;
    }
    return out;
}

function loadMesher() {
    const src = fs.readFileSync(path.join(ROOT, 'src/surface/mesher.js'), 'utf8');
    const fakeWindow = {};
    const factory = new Function('window', `${src}\nreturn window.py2dmolSurfaceMesher;`);
    return factory(fakeWindow);
}

function load1FblHeavyAtoms() {
    const cifPath = path.join(ROOT, 'examples/data/p2rank-1fbl/1fbl.cif.gz');
    const cifText = zlib.gunzipSync(fs.readFileSync(cifPath)).toString('utf8');
    const lines = cifText.split('\n');
    const coords = [];
    const owners = [];
    const chains = [];
    let resIdx = -1;
    let lastKey = '';
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.startsWith('ATOM ')) continue;
        const p = line.trim().split(/\s+/);
        const x = parseFloat(p[10]);
        const y = parseFloat(p[11]);
        const z = parseFloat(p[12]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        const key = `${p[6]}:${p[8]}`;
        if (key !== lastKey) {
            lastKey = key;
            resIdx++;
        }
        coords.push(x, y, z);
        owners.push(resIdx);
        chains.push(0);
    }
    return {
        coords: new Float32Array(coords),
        owners: new Int32Array(owners),
        chains: new Uint16Array(chains),
        chainNames: ['A'],
        caOnly: false,
        nResidues: resIdx + 1,
    };
}

function makeComplexNx(mono, gridDim, multiChain) {
    const n1 = mono.owners.length;
    const copies = gridDim * gridDim;
    const coords = new Float32Array(n1 * 3 * copies);
    const owners = new Int32Array(n1 * copies);
    const chains = new Uint16Array(n1 * copies);
    const chainNames = [];
    let s = 0;
    for (let gy = 0; gy < gridDim; gy++) {
        for (let gx = 0; gx < gridDim; gx++) {
            const sx = gx * 36;
            const sy = gy * 36;
            const off = s * n1;
            const rOff = s * mono.nResidues;
            const chId = multiChain ? s : 0;
            if (multiChain) chainNames.push(`C${s}`);
            for (let i = 0; i < n1; i++) {
                coords[(off + i) * 3] = mono.coords[i * 3] + sx;
                coords[(off + i) * 3 + 1] = mono.coords[i * 3 + 1] + sy;
                coords[(off + i) * 3 + 2] = mono.coords[i * 3 + 2];
                owners[off + i] = mono.owners[i] + rOff;
                chains[off + i] = chId;
            }
            s++;
        }
    }
    return {
        coords,
        owners,
        chains,
        chainNames: multiChain ? chainNames : ['A'],
        caOnly: false,
        nResidues: mono.nResidues * copies,
    };
}

function load1FblSasPoints() {
    const csvPath = path.join(ROOT, 'examples/data/p2rank-1fbl/layers/core.csv.gz');
    const lines = zlib.gunzipSync(fs.readFileSync(csvPath)).toString('utf8').trim().split('\n');
    const n = lines.length - 1;
    const positions = new Float32Array(n * 3);
    const scores = new Float32Array(n);
    for (let i = 1; i < lines.length; i++) {
        const c = lines[i].split(',');
        const k = i - 1;
        positions[k * 3] = parseFloat(c[0]);
        positions[k * 3 + 1] = parseFloat(c[1]);
        positions[k * 3 + 2] = parseFloat(c[2]);
        scores[k] = parseFloat(c[3]);
    }
    return { positions, scores, count: n };
}

function decodeOct(ox, oy) {
    let nx = ox / 32767;
    let ny = oy / 32767;
    let nz = 1 - Math.abs(nx) - Math.abs(ny);
    if (nz < 0) {
        const ax = nx, ay = ny;
        nx = (1 - Math.abs(ay)) * (ax >= 0 ? 1 : -1);
        ny = (1 - Math.abs(ax)) * (ay >= 0 ? 1 : -1);
    }
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
}

function summarizeMesh(mesh) {
    const vc = mesh.vertexCount;
    const tc = mesh.triCount;
    const pos = mesh.positions;
    const enc = mesh.enclosure;
    const rid = mesh.resIds;
    const idx = mesh.indices;
    const nOct = mesh.normalsOct;

    let sumR = 0, sumG = 0, sumB = 0;
    let validRes = 0;
    for (let i = 0; i < vc; i++) {
        const e4 = i * 4;
        sumR += enc[e4]; sumG += enc[e4 + 1]; sumB += enc[e4 + 2];
        if (rid[i] >= 0) validRes++;
    }
    const mul = vc + 1;
    const halfEdges = new Set();
    let ccwOk = 0;
    let vol6 = 0;
    for (let t = 0; t < tc; t++) {
        const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
        halfEdges.add(a * mul + b);
        halfEdges.add(b * mul + c);
        halfEdges.add(c * mul + a);
        const a3 = a * 3, b3 = b * 3, c3 = c * 3;
        const ax = pos[a3], ay = pos[a3 + 1], az = pos[a3 + 2];
        const bx = pos[b3], by = pos[b3 + 1], bz = pos[b3 + 2];
        const cx = pos[c3], cy = pos[c3 + 1], cz = pos[c3 + 2];
        vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
        const na = decodeOct(nOct[a * 2], nOct[a * 2 + 1]);
        const nb = decodeOct(nOct[b * 2], nOct[b * 2 + 1]);
        const nc = decodeOct(nOct[c * 2], nOct[c * 2 + 1]);
        const nx = na[0] + nb[0] + nc[0], ny = na[1] + nb[1] + nc[1], nz = na[2] + nb[2] + nc[2];
        if (fx * nx + fy * ny + fz * nz >= -1e-5) ccwOk++;
    }
    let openEdges = 0;
    for (let t = 0; t < tc; t++) {
        const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
        if (!halfEdges.has(b * mul + a)) openEdges++;
        if (!halfEdges.has(c * mul + b)) openEdges++;
        if (!halfEdges.has(a * mul + c)) openEdges++;
    }
    return {
        vertexCount: vc,
        triCount: tc,
        centre: mesh.centre,
        radius: mesh.radius,
        aoMean: [sumR / vc, sumG / vc, sumB / vc],
        validResPct: (100 * validRes) / vc,
        openEdges,
        signedVolume: vol6 / 6,
        ccwPct: (100 * ccwOk) / tc,
    };
}

function measureMeshSurfaceDistance(curMesh, refMesh) {
    const refPos = refMesh.positions;
    const refN = refMesh.vertexCount;
    const cell = 2.0;
    const inv = 1 / cell;
    const grid = new Map();
    const rcx = refMesh.centre[0], rcy = refMesh.centre[1], rcz = refMesh.centre[2];
    const kOf = (ix, iy, iz) => ((ix + 4096) * 8192 + (iy + 4096)) * 8192 + (iz + 4096);
    for (let i = 0; i < refN; i++) {
        const o = i * 3;
        const x = refPos[o] + rcx, y = refPos[o + 1] + rcy, z = refPos[o + 2] + rcz;
        const k = kOf(Math.floor(x * inv), Math.floor(y * inv), Math.floor(z * inv));
        let a = grid.get(k);
        if (!a) { a = []; grid.set(k, a); }
        a.push(i);
    }
    const curPos = curMesh.positions;
    const vc = curMesh.vertexCount;
    const ccx = curMesh.centre[0], ccy = curMesh.centre[1], ccz = curMesh.centre[2];
    const step = Math.max(1, Math.floor(vc / 1500));
    let sumD = 0, maxD = 0, cnt = 0;
    for (let i = 0; i < vc; i += step) {
        const o = i * 3;
        const x = curPos[o] + ccx, y = curPos[o + 1] + ccy, z = curPos[o + 2] + ccz;
        const ci = Math.floor(x * inv), cj = Math.floor(y * inv), ck = Math.floor(z * inv);
        let best2 = Infinity;
        for (let dz = -1; dz <= 1; dz++) {
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const arr = grid.get(kOf(ci + dx, cj + dy, ck + dz));
                    if (!arr) continue;
                    for (let m = 0; m < arr.length; m++) {
                        const r3 = arr[m] * 3;
                        const px = refPos[r3] + rcx - x;
                        const py = refPos[r3 + 1] + rcy - y;
                        const pz = refPos[r3 + 2] + rcz - z;
                        const d2 = px * px + py * py + pz * pz;
                        if (d2 < best2) best2 = d2;
                    }
                }
            }
        }
        const d = Math.sqrt(best2);
        sumD += d;
        if (d > maxD) maxD = d;
        cnt++;
    }
    return { meanDistA: cnt ? sumD / cnt : 0, maxDistA: maxD };
}

function compareIdw(curValues, refValues) {
    const n = Math.min(curValues.length, refValues.length);
    let maxDiff = 0, sumDiff = 0, compared = 0, nanMismatch = 0;
    for (let i = 0; i < n; i++) {
        const a = curValues[i], b = refValues[i];
        const af = Number.isFinite(a), bf = Number.isFinite(b);
        if (af !== bf) { nanMismatch++; continue; }
        if (!af) continue;
        const d = Math.abs(a - b);
        if (d > maxDiff) maxDiff = d;
        sumDiff += d;
        compared++;
    }
    return {
        lenDiff: Math.abs(curValues.length - refValues.length),
        nanMismatch,
        maxDiff,
        meanDiff: compared ? sumDiff / compared : 0,
    };
}

function benchCase(fn, iters) {
    fn(); // warmup
    const times = [];
    let lastRes = null;
    for (let i = 0; i < iters; i++) {
        const t0 = performance.now();
        lastRes = fn();
        times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const med = times[Math.floor(times.length / 2)];
    return { medianMs: +med.toFixed(2), minMs: +times[0].toFixed(2), result: lastRes };
}

function runSuiteForMode(mesher, fixtures, iters, refResults) {
    const { mono, large1, large4, complex48, sas } = fixtures;
    const out = {};
    const failures = [];
    const workloads = [
        ['1fbl_coarse', () => mesher.buildGaussianSurface(mono, { sigma: 2.3, iso: 0.9, spacing: 1.45 })],
        ['1fbl_standard', () => mesher.buildGaussianSurface(mono, { sigma: 1.9, iso: 1.0, spacing: 1.1 })],
        ['1fbl_detailed', () => mesher.buildGaussianSurface(mono, { sigma: 1.55, iso: 1.05, spacing: 0.85 })],
        ['1fbl_sas_softprobe', () => mesher.buildGaussianSurface(mono, { sigma: 2.05, iso: 0.72, spacing: 1.0, softProbe: true })],
        ['large12k_1chain_std', () => mesher.buildGaussianSurface(large1, { sigma: 1.9, iso: 1.0, spacing: 1.1 })],
        ['large12k_4chain_std', () => mesher.buildGaussianSurface(large4, { sigma: 1.9, iso: 1.0, spacing: 1.1 })],
        ['complex48k_16chain_std', () => mesher.buildGaussianSurface(complex48, { sigma: 1.9, iso: 1.0, spacing: 1.1 })],
        ['isosurface_1fbl_sas', () => mesher.buildScalarFieldIsosurface({ points: sas.positions, values: sas.scores, iso: 0.25, spacing: 1.1 })],
    ];

    let stdMesh = null;
    for (const [name, fn] of workloads) {
        const nIt = (name.startsWith('large') || name.startsWith('complex')) ? Math.max(3, Math.min(iters, 5)) : iters;
        const b = benchCase(fn, nIt);
        const mesh = b.result;
        if (name === '1fbl_standard') stdMesh = mesh;
        const sum = summarizeMesh(mesh);
        if (sum.openEdges > 0) failures.push(`${name}: openEdges=${sum.openEdges}`);
        if (!(sum.signedVolume > 0)) failures.push(`${name}: signedVolume=${sum.signedVolume}`);
        if (sum.ccwPct < 99.5) failures.push(`${name}: ccwPct=${sum.ccwPct}`);

        const entry = {
            medianMs: b.medianMs,
            minMs: b.minMs,
            vertexCount: sum.vertexCount,
            triCount: sum.triCount,
            openEdges: sum.openEdges,
            ccwPct: +sum.ccwPct.toFixed(3),
            mesh,
            sum,
        };
        if (refResults && refResults[name]) {
            const refMesh = refResults[name].mesh;
            const refSum = refResults[name].sum;
            const dist = measureMeshSurfaceDistance(mesh, refMesh);
            const vDriftPct = (100 * Math.abs(sum.vertexCount - refSum.vertexCount)) / Math.max(1, refSum.vertexCount);
            const tDriftPct = (100 * Math.abs(sum.triCount - refSum.triCount)) / Math.max(1, refSum.triCount);
            const ctrDrift = Math.hypot(sum.centre[0] - refSum.centre[0], sum.centre[1] - refSum.centre[1], sum.centre[2] - refSum.centre[2]);
            const radDrift = Math.abs(sum.radius - refSum.radius);
            const aoDrift = Math.max(
                Math.abs(sum.aoMean[0] - refSum.aoMean[0]),
                Math.abs(sum.aoMean[1] - refSum.aoMean[1]),
                Math.abs(sum.aoMean[2] - refSum.aoMean[2])
            );
            entry.speedupX = +(refResults[name].medianMs / Math.max(0.01, b.medianMs)).toFixed(2);
            entry.parity = {
                vDriftPct: +vDriftPct.toFixed(4),
                tDriftPct: +tDriftPct.toFixed(4),
                centreDrift: +ctrDrift.toFixed(5),
                radiusDrift: +radDrift.toFixed(5),
                aoMeanMaxDrift: +aoDrift.toFixed(3),
                meanSurfDistA: +dist.meanDistA.toFixed(5),
            };
            if (vDriftPct > 0.5) failures.push(`${name}: vDriftPct=${vDriftPct.toFixed(4)} > 0.5`);
            if (tDriftPct > 0.5) failures.push(`${name}: tDriftPct=${tDriftPct.toFixed(4)} > 0.5`);
            if (ctrDrift > 2e-3) failures.push(`${name}: centreDrift=${ctrDrift} > 2e-3`);
            if (radDrift > 2e-3) failures.push(`${name}: radiusDrift=${radDrift} > 2e-3`);
            if (aoDrift > 1.0) failures.push(`${name}: aoMeanMaxDrift=${aoDrift} > 1.0`);
            if (dist.meanDistA > 2e-3) failures.push(`${name}: meanSurfDistA=${dist.meanDistA} > 2e-3`);
        }
        out[name] = entry;
    }

    const idwMesh = refResults ? refResults['1fbl_standard'].mesh : stdMesh;
    let coldProj = null;
    const bCold = benchCase(() => {
        coldProj = mesher.projectPointsToSurface(idwMesh.positions, idwMesh.centre, sas.positions, sas.scores, { returnWeights: true });
        return coldProj;
    }, iters);
    const cachedW = coldProj.weights;
    let warmProj = null;
    const bWarm = benchCase(() => {
        warmProj = mesher.projectPointsToSurface(idwMesh.positions, idwMesh.centre, null, sas.scores, { weights: cachedW });
        return warmProj;
    }, Math.max(iters, 10));

    out.idw_cold_1fbl = { medianMs: bCold.medianMs, minMs: bCold.minMs, values: coldProj.values };
    out.idw_warm_1fbl = { medianMs: bWarm.medianMs, minMs: bWarm.minMs, values: warmProj.values };

    if (refResults) {
        for (const k of ['idw_cold_1fbl', 'idw_warm_1fbl']) {
            const cmp = compareIdw(out[k].values, refResults[k].values);
            out[k].speedupX = +(refResults[k].medianMs / Math.max(0.01, out[k].medianMs)).toFixed(2);
            out[k].parity = cmp;
            if (cmp.lenDiff > 0 || cmp.nanMismatch > 0 || cmp.maxDiff > 1e-5 || cmp.meanDiff > 1e-6) {
                failures.push(`${k}: IDW parity failed ${JSON.stringify(cmp)}`);
            }
        }
    }

    return { cases: out, failures };
}

function main() {
    const args = parseArgs(process.argv);
    const scalarPath = path.join(ROOT, 'wasm/mesher/dist/mesher_scalar.wasm');
    const simdPath = path.join(ROOT, 'wasm/mesher/dist/mesher_simd.wasm');
    if (!fs.existsSync(scalarPath) || !fs.existsSync(simdPath)) {
        console.error('Missing built .wasm files. Run: python3 tools/build_mesher_wasm.py');
        process.exit(2);
    }

    const mesher = loadMesher();
    const mono = load1FblHeavyAtoms();
    const fixtures = {
        mono,
        large1: makeComplexNx(mono, 2, false),
        large4: makeComplexNx(mono, 2, true),
        complex48: makeComplexNx(mono, 4, true),
        sas: load1FblSasPoints(),
    };

    const jsRes = runSuiteForMode(mesher, fixtures, args.iters, null);
    if (jsRes.failures.length) {
        console.error('JS baseline sanity failed:', jsRes.failures);
        process.exit(1);
    }

    const variants = [
        ['wasm_scalar', scalarPath],
        ['wasm_simd', simdPath],
    ];
    const meta = {};
    const results = { js: jsRes.cases };
    const allFailures = [];

    for (const [label, binPath] of variants) {
        const bytes = fs.readFileSync(binPath);
        const gzBytes = zlib.gzipSync(bytes, { level: 9 });
        const t0 = performance.now();
        const ok = mesher.installWasm(bytes);
        const compileMs = +(performance.now() - t0).toFixed(2);
        if (!ok || !mesher.hasWasm()) {
            console.error(`Failed to install ${label} from ${binPath}`);
            process.exit(1);
        }
        meta[label] = { rawBytes: bytes.length, gzipBytes: gzBytes.length, compileInitMs: compileMs };
        const run = runSuiteForMode(mesher, fixtures, args.iters, jsRes.cases);
        results[label] = run.cases;
        for (const f of run.failures) allFailures.push(`[${label}] ${f}`);
        mesher.clearWasm();
    }

    if (args.json) {
        const clean = (m) => Object.fromEntries(
            Object.entries(m).map(([k, v]) => {
                const copy = Object.assign({}, v);
                delete copy.mesh;
                delete copy.sum;
                delete copy.values;
                return [k, copy];
            })
        );
        console.log(JSON.stringify({
            host: { cpuModel: (os.cpus()[0] || {}).model, nodeVersion: process.version },
            meta,
            results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, clean(v)])),
            failures: allFailures,
        }, null, 2));
    } else {
        const cpu = (os.cpus()[0] || {}).model || os.arch();
        console.log(`Host: ${cpu} | Node ${process.version} | iters=${args.iters}`);
        console.log(`1FBL: ${mono.owners.length} heavy atoms (${mono.nResidues} res), complex48k: ${fixtures.complex48.owners.length} atoms (16 chains), SAS: ${fixtures.sas.count} pts`);
        for (const [k, m] of Object.entries(meta)) {
            console.log(`${k.padEnd(12)}: ${(m.rawBytes / 1024).toFixed(1)} KiB raw | ${(m.gzipBytes / 1024).toFixed(1)} KiB gzip | compile+init=${m.compileInitMs} ms`);
        }
        console.log('');
        console.log('Workload                 |  JS med | WASM Scalar (spd)  | WASM SIMD128 (spd) | Parity (SIMD vs JS)');
        console.log('-------------------------+---------+--------------------+--------------------+---------------------------------------------');
        for (const name of Object.keys(results.js)) {
            const j = results.js[name];
            const ws = results.wasm_scalar[name];
            const wv = results.wasm_simd[name];
            const sCol = `${ws.medianMs.toFixed(2).padStart(6)}ms (${ws.speedupX.toFixed(2)}x)`.padEnd(18);
            const vCol = `${wv.medianMs.toFixed(2).padStart(6)}ms (${wv.speedupX.toFixed(2)}x)`.padEnd(18);
            const pStr = wv.parity.vDriftPct !== undefined
                ? `vDrift=${wv.parity.vDriftPct}% ao=${wv.parity.aoMeanMaxDrift}/255 d=${wv.parity.meanSurfDistA}A`
                : `maxDiff=${wv.parity.maxDiff.toExponential(2)} nan=${wv.parity.nanMismatch}`;
            console.log(`${name.padEnd(24)} | ${j.medianMs.toFixed(2).padStart(6)}ms | ${sCol} | ${vCol} | ${pStr}`);
        }
        if (allFailures.length) {
            console.error('\nPARITY FAILED:\n  ' + allFailures.join('\n  '));
        } else {
            console.log('\nALL PARITY CHECKS PASSED.');
        }
    }

    if (allFailures.length) process.exit(1);
}

main();
