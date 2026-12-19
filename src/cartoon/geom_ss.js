// ============================================================================
// src/cartoon/geom_ss.js
// ----------------------
// Nucleic trace smoothing, backbone/base frame prediction, DSSP secondary
// structure assignment, and sheet frame construction extracted from geom.js.
// Loaded before src/cartoon/geom.js; registers window.py2dmolCartoonSS.
// ============================================================================
(function () {
'use strict';

function createCartoonSS(host) {
const { SS, _DBG, len3 } = host;

const SHEET_SMOOTH = 3;   // half-window for averaging strand side vectors
// ---- NUCLEIC BASE FRAME, PREDICTED FROM THE C4' TRACE -------------------
//
// The same trick as the protein backbone below, on the other polymer: bin
// the local internal coordinates of the C4' trace and look up where the
// base points. Per bin, the C4'->base-centroid direction and the base-plane
// normal, in the local frame of C4' i-1..i+2, one plane per nucleic type.
//
// It is WEAKER than the protein table, and the reason is physical rather
// than a matter of fitting. Fitted and scored by tests/na_table.py over 153
// chains / 16748 nucleotides, held out by chain: the direction lands 16.7
// deg median but with a 69 deg p90 tail, against 8.8 / 24 for the peptide. Even
// knowing the bin exactly, the true direction varies 21 deg around the bin
// mean, and clustering inside the best-populated bins finds a tight ~10 deg
// majority plus a 3-25% minority pointing 43-165 deg away. That minority is
// the glycosidic torsion: a base can sit anti or syn on an identical
// backbone, and the trace cannot tell which. Coverage explains the rest -
// residues whose bin was well sampled in training score 12.6 deg, the
// sparse ones 31-40.
//
// This is the ONLY source of base geometry - nothing per-nucleotide is
// parsed, stored or shipped. Coverage is 99.9% of nucleotides (the window is
// padded at chain ends and breaks, below). Measured against the frames the
// files themselves carry, before that path was removed: a B-DNA duplex
// pairs identically (1BNA, 12 pairs and all 12 rungs), a tRNA identically
// (1EHZ, 21 pairs), and tertiary RNA differs on a handful (2R8S, 42 against
// 44) in the loose non-helical regions - which is exactly where the trace
// stops determining the base. Three things downstream exist because of the
// tail: the widened pairing gate (NA_BASE_SEP_MAX), the partner sign check
// after pairing, and the per-residue twist cap (NA_TWIST_MAX).
const NA_NB13 = 8;          // r13 bins, 1.0 A from 4.5
const NA_NB14 = 10;         // signed r14 bins, 4.0 A from -20
const NA_STEP_MIN = 4.5;    // A, C4'-C4' along the backbone
const NA_STEP_MAX = 7.5;
// C4'->centroid length, measured: purine 5.19 +- 0.12 A, pyrimidine
// 4.62 +- 0.17. The plates and the pairing test need the centroid POSITION,
// not just the direction, and this is constant enough to assume.
const NA_CEN_PURINE = 5.19;
const NA_CEN_PYRIMIDINE = 4.62;
const NA_PURINES = { A: 1, G: 1, DA: 1, DG: 1, RA: 1, RG: 1, I: 1, DI: 1 };
const NA_BASE_TABLE = [
    2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135,
    4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36,
    1.111, -3.846, 0.907, -2.99, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612,
    5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612,
    5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 2.135, 4.36,
    1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111,
    -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846,
    0.907, -2.99, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325,
    4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325,
    4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 2.135, 4.36, 1.111, -3.846,
    0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907,
    -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99,
    3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413,
    3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413,
    3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135,
    4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36,
    1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 3.885, 8.612, 5.591,
    -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591,
    -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591,
    -7.325, 4.662, -6.413, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846,
    0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 2.135, 4.36, 1.111, -3.846, 0.907,
    -2.99, 2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413,
    3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413,
    3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413,
    2.135, 4.36, 1.111, -3.846, 0.907, -2.99, 0.429, 0.875, 0.223, -0.776, 0.183, -0.603, 0.429,
    0.875, 0.223, -0.776, 0.183, -0.603, 0.429, 0.875, 0.223, -0.776, 0.183, -0.603, 0.429,
    0.875, 0.223, -0.776, 0.183, -0.603, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 3.885,
    8.612, 5.591, -7.325, 4.662, -6.413, 3.885, 8.612, 5.591, -7.325, 4.662, -6.413, 0.354,
    0.784, 0.509, -0.679, 0.432, -0.594, 0.354, 0.784, 0.509, -0.679, 0.432, -0.594, 0.327,
    0.945, -0.019, -0.798, -0.036, -0.601, 0.322, 0.944, -0.073, 0.821, 0.051, 0.569, 0.322,
    0.944, -0.073, 0.821, 0.051, 0.569, 0.322, 0.944, -0.073, 0.821, 0.051, 0.569, 0.322, 0.944,
    -0.073, 0.821, 0.051, 0.569, 13.292, 47.661, 38.078, -42.671, 26.539, -44.72, 13.292,
    47.661, 38.078, -42.671, 26.539, -44.72, 13.292, 47.661, 38.078, -42.671, 26.539, -44.72,
    0.213, 0.763, 0.61, -0.634, 0.395, -0.665, 0.232, 0.828, 0.511, -0.625, 0.33, -0.707, 0.271,
    0.938, -0.217, -0.8, -0.165, -0.576, 0.322, 0.944, -0.073, 0.821, 0.051, 0.569, 0.322,
    0.944, -0.073, 0.821, 0.051, 0.569, 0.322, 0.944, -0.073, 0.821, 0.051, 0.569, 0.322, 0.944,
    -0.073, 0.821, 0.051, 0.569, 0.935, 5.757, 3.408, 4.645, -1.333, 4.906, 0.935, 5.757, 3.408,
    4.645, -1.333, 4.906, 0.935, 5.757, 3.408, 4.645, -1.333, 4.906, 0.138, 0.852, 0.504, 0.675,
    -0.194, 0.712, 0.277, 0.926, 0.256, -0.674, 0.153, -0.723, -22.669, -8.988, -37.39, -32.05,
    -4.693, 25.606, -22.669, -8.988, -37.39, -32.05, -4.693, 25.606, -0.508, -0.201, -0.838,
    -0.776, -0.114, 0.62, -0.508, -0.201, -0.838, -0.776, -0.114, 0.62, -0.508, -0.201, -0.838,
    -0.776, -0.114, 0.62, -2.102, -1.531, -3.547, 3.126, -2.775, 0.868, -0.478, -0.348, -0.806,
    0.732, -0.65, 0.203, -0.897, -0.257, -0.361, -0.351, -0.75, 0.561, -0.897, -0.257, -0.361,
    -0.351, -0.75, 0.561, -0.897, -0.257, -0.361, -0.351, -0.75, 0.561, -9.786, -4.155, -12.645,
    -9.907, -7.724, 2.764, -9.786, -4.155, -12.645, -9.907, -7.724, 2.764, -0.592, -0.252,
    -0.765, -0.77, -0.6, 0.215, -0.592, -0.252, -0.765, -0.77, -0.6, 0.215, -0.592, -0.252,
    -0.765, -0.77, -0.6, 0.215, -0.478, -0.348, -0.806, 0.732, -0.65, 0.203, -0.478, -0.348,
    -0.806, 0.732, -0.65, 0.203, -0.764, -0.215, -0.609, -0.716, 0.42, 0.558, -0.387, -0.336,
    -0.859, 0.946, 0.068, -0.317, -0.387, -0.336, -0.859, 0.946, 0.068, -0.317, -0.688, -2.894,
    -5.256, 3.46, 5.001, 3.39, -0.114, -0.479, -0.87, 0.497, 0.718, 0.487, -0.358, -0.376,
    -0.855, -0.74, 0.656, 0.145, -0.358, -0.376, -0.855, -0.74, 0.656, 0.145, -0.358, -0.376,
    -0.855, -0.74, 0.656, 0.145, -11.627, -6.153, -15.797, 4.423, -4.04, -18.817, -11.627,
    -6.153, -15.797, 4.423, -4.04, -18.817, -0.566, -0.299, -0.768, 0.224, -0.205, -0.953,
    -0.857, -0.283, -0.431, 0.294, 0.063, -0.954, -0.857, -0.283, -0.431, 0.294, 0.063, -0.954,
    -3.214, -4.963, -25.427, -28.662, -14.254, 2.556, -0.123, -0.19, -0.974, -0.893, -0.444,
    0.08, -0.254, -0.044, -0.966, -0.541, 0.591, 0.598, -0.254, -0.044, -0.966, -0.541, 0.591,
    0.598, -0.254, -0.044, -0.966, -0.541, 0.591, 0.598, -11.586, -2.017, -5.069, -2.866, 5.573,
    12.398, -0.905, -0.157, -0.396, -0.206, 0.401, 0.892, -0.265, -0.27, -0.926, 0.81, -0.12,
    0.574, -0.646, -0, -0.763, 0.7, -0.231, -0.676, -0.646, -0, -0.763, 0.7, -0.231, -0.676,
    -7.07, 8.879, -103.93, -96.446, -38.485, -17.831, -0.068, 0.085, -0.994, -0.915, -0.365,
    -0.169, 0.087, 0.05, -0.995, 0.022, 0.822, 0.569, -0.988, 0.137, -0.068, -0.876, -0.482,
    0.007, -0.988, 0.137, -0.068, -0.876, -0.482, 0.007, -22.851, -7.737, -1.026, 2.158,
    -16.756, -24.29, -0.946, -0.32, -0.042, 0.073, -0.566, -0.821, -0.028, -0.035, -0.999,
    -0.908, -0.249, -0.338, -0.302, 0.092, -0.949, -0.224, 0.821, 0.526, -0.302, 0.092, -0.949,
    -0.224, 0.821, 0.526, -0.149, -0.077, -0.986, -0.987, 0.097, 0.126, 0.242, 0.149, -0.959,
    0.126, 0.931, 0.343, -0.208, 0.224, -0.952, 0.957, -0.062, -0.285, -0.988, 0.137, -0.068,
    -0.876, -0.482, 0.007, -0.988, 0.137, -0.068, -0.876, -0.482, 0.007, -13.329, -7.335, 1.956,
    -3.134, -10.824, -14.892, -0.869, -0.478, 0.127, -0.168, -0.58, -0.797, -0.485, -0.444,
    -0.753, -0.118, 0.251, 0.961, 0.153, 0.593, -0.791, 0.898, -0.302, 0.321, -0.556, -0.719,
    0.418, 0.34, -0.48, -0.809, 0.379, 0.641, -0.667, 0.796, 0.017, 0.606, 0.303, 0.361, -0.882,
    0.871, 0.181, 0.456, -0.155, 0.367, -0.917, 0.959, -0.219, -0.178, -0.155, 0.367, -0.917,
    0.959, -0.219, -0.178, -0.155, 0.367, -0.917, 0.959, -0.219, -0.178, -4.788, -1.96, -1.032,
    -1.965, 2.941, 3.741, -0.908, -0.372, -0.196, -0.382, 0.571, 0.727, -0.618, -0.467, -0.632,
    -0.059, 0.216, 0.975, 0.383, 0.747, -0.543, -0.703, 0.084, -0.706, 0.422, 0.869, -0.258,
    0.738, -0.292, 0.608, 0.287, 0.654, -0.7, -0.758, -0.164, -0.632, 0.139, 0.409, -0.902,
    0.937, 0.129, 0.324, -0.114, 0.314, -0.943, 0.995, 0.096, -0.038, -0.114, 0.314, -0.943,
    0.995, 0.096, -0.038, -0.114, 0.314, -0.943, 0.995, 0.096, -0.038, -2.395, -3.987, 0.878,
    -0.784, 1.95, 3.843, -0.506, -0.842, 0.185, -0.179, 0.445, 0.877, -0.351, -0.366, -0.862,
    0.909, -0.091, -0.407, 0.264, 0.727, -0.634, 0.77, 0.05, 0.636, 0.324, 0.88, -0.348, -0.676,
    0.121, -0.727
];

/**
 * Base frames predicted from the C4' trace: 6 per residue, the same layout
 * the stored ones use (C4'->centroid vector, then the base-plane normal).
 *
 * @param at    index -> position
 * @param n     number of positions
 * @param want  (i) -> is this a nucleotide to predict for
 * @param isPur (i) -> is this a purine (sets the centroid distance)
 * @param isDna (i) -> DNA rather than RNA (selects the table plane)
 */
/**
 * CONTINUE THE SCREW one step past c: take the turn from a->b to b->c and
 * apply it once more, keeping the step length. This is how both nucleic
 * passes invent a neighbour they do not have - the base-frame window at a
 * chain end, and the smoothing pass at a run end.
 */
/**
 * ROTATE w BY THE TURN THAT TAKES v1 ONTO v2 (directions only; w keeps its
 * length). On a helix, consecutive chords are related by exactly this
 * rotation - about the helix axis, by the twist per residue - so it
 * transports anything defined in the local frame one step along: the next
 * chord (screwNext), or the displacement a filter would have applied
 * (the run-end case in smoothNucleicTrace).
 * Identity when either vector vanishes or the two are collinear.
 */
function turnLike(v1, v2, w) {
    const l1 = len3(v1[0], v1[1], v1[2]), l2 = len3(v2[0], v2[1], v2[2]);
    if (l1 < 1e-6 || l2 < 1e-6) return w;
    let kx = v1[1] * v2[2] - v1[2] * v2[1];
    let ky = v1[2] * v2[0] - v1[0] * v2[2];
    let kz = v1[0] * v2[1] - v1[1] * v2[0];
    const kl = len3(kx, ky, kz);
    if (kl < 1e-9) return w;
    kx /= kl; ky /= kl; kz /= kl;
    const cs = Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]) / (l1 * l2)));
    const sn = Math.sin(Math.acos(cs));
    const dt = kx * w[0] + ky * w[1] + kz * w[2];
    return [
        w[0] * cs + (ky * w[2] - kz * w[1]) * sn + kx * dt * (1 - cs),
        w[1] * cs + (kz * w[0] - kx * w[2]) * sn + ky * dt * (1 - cs),
        w[2] * cs + (kx * w[1] - ky * w[0]) * sn + kz * dt * (1 - cs),
    ];
}

/**
 * CONTINUE THE SCREW one step past c: take the turn from a->b to b->c and
 * apply it once more, keeping the step length. Adding the difference of
 * the two steps instead (c + 2*v2 - v1) overshoots by up to 40% on a helix,
 * and the padded point then failed the bond-length test in the caller - so
 * the residue it was invented for got no frame at all, which is worse than
 * no padding: a zero frame puts the base centroid on the C4' itself.
 */
function screwNext(a, b, c) {
    const v1 = [b.x - a.x, b.y - a.y, b.z - a.z];
    const v2 = [c.x - b.x, c.y - b.y, c.z - b.z];
    const r = turnLike(v1, v2, v2);
    return { x: c.x + r[0], y: c.y + r[1], z: c.z + r[2] };
}

// ---- NUCLEIC TRACE SMOOTHING ------------------------------------------
//
// A C4' trace is not a smooth curve. The atom sits one bond out from the
// base and the sugar pucker swings it about the glycosidic axis, so
// consecutive C4' positions alternate in and out - and everything the
// drawing infers from the LOCAL SCREW of that trace inherits the wobble.
// Measured on 1BNA and 355D, the angle between consecutive predicted base
// normals (~12 degrees on real stacked bases):
//
//     raw C4'              46.2 deg +/- 55.2      (the spread is the wave)
//     smoothed, 0.5 x2     11.5 deg +/-  3.4
//     C1' trace instead    28.4 deg +/- 16.7
//
// So the fix is not a different atom - a C1' trace is steadier here but
// takes 9.3 A steps in folded RNA, and a P trace is the worst of the three
// (2.0-2.7 A off an ideal helix against C4's 1.4-2.0) - it is to stop
// reading a jagged path as if it were a curve.
//
// ONE ARRAY FOR EVERYTHING NUCLEIC. The smoothed positions feed the ribbon
// path, the base frames, the rungs and the appended base atoms alike. The
// sheet-flattening pass below is protein-only precisely because it moves
// the trace and nothing else - plates read the rotated array directly and
// would be left behind - so this moves them together instead.
// TAUBIN, NOT A PLAIN AVERAGE. Averaging a curve shrinks it: two Laplacian
// passes pull a duplex in by 5-6% and move every point 1.18 A, which showed
// up as the ribbon losing a tenth of its ink and the sharp turns of a tRNA
// rounding off. Taubin alternates a positive pass with a slightly larger
// negative one, which removes the high-frequency wobble and puts the scale
// back. Measured on 1BNA, base-normal turn per step and what it cost:
//
//     raw                46.2 deg +/- 55.2   spread 100%   moved 0.00 A
//     laplacian 0.5 x2   11.5 deg +/-  3.4   spread  94%   moved 1.18 A
//     taubin  x2 (this)  12.0 deg +/-  5.5   spread 100%   moved 0.30 A
//
// 0.6/-0.62 was tried and is unstable - it blew one rail of 1BNA back out
// to 41 +/- 61 - so the pair is left at the textbook ratio.
const NA_SMOOTH_STEPS = [0.5, -0.53, 0.5, -0.53];

/**
 * @param {Array} rotated - view-rotated positions, one per position
 * @param {number} n
 * @param {Array<string>} types - position types; 'D' and 'R' are smoothed
 * @param {Array<Array<number>>} runs - [lo, hi] backbone runs
 * @param {Map|null} scMap - side-chain map, so appended base atoms follow
 * @returns {Array} the same array when there is nothing to smooth
 */
function smoothNucleicTrace(rotated, n, types, runs, scMap) {
    if (!types) return rotated;
    let any = false;
    for (let i = 0; i < n; i++) {
        if (types[i] === 'D' || types[i] === 'R') { any = true; break; }
    }
    if (!any) return rotated;
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = rotated[i];
    const nuc = (i) => i >= 0 && i < n && (types[i] === 'D' || types[i] === 'R');
    for (const lam of NA_SMOOTH_STEPS) {
        const src = out.slice();
        for (const [lo, hi] of runs) {
            for (let i = lo + 1; i < hi; i++) {
                if (!nuc(i) || !nuc(i - 1) || !nuc(i + 1)) continue;
                const a = src[i - 1]; const c = src[i + 1];
                const b = src[i];
                out[i] = {
                    x: b.x + lam * ((a.x + c.x) / 2 - b.x),
                    y: b.y + lam * ((a.y + c.y) / 2 - b.y),
                    z: b.z + lam * ((a.z + c.z) / 2 - b.z),
                };
            }
            // ...AND THE TWO ENDS TAKE THE MOVE THEY WOULD HAVE HAD.
            //
            // Pinning them is the obvious thing and it is the same mistake
            // the centered tangent stencil makes at a run end (HT1_A, which
            // exists to solve exactly this for helices). It does not show
            // where you expect. Take an IDEAL B-DNA (r 9.0, rise 3.38,
            // twist 36 deg) and cut it: the filter moves every interior
            // point 0.071 A straight at the axis and nothing along it, so
            // the pinned terminal residue is only 0.071 A behind - but its
            // NEIGHBOUR, with one fixed point to average against, moves
            // 0.441 A, six times too far, and lands 0.382 A off the helix.
            // The end does not lag; it DRAGS, and the last turn of the
            // duplex is pulled off its own axis.
            //
            // The move the end should have had is exact and needs no
            // extrapolated position: a helix is homogeneous, so every point
            // gets the same displacement in its own local frame, and one
            // step along that frame is one turn about the helix axis - the
            // rotation that carries the next chord onto this one. Measured
            // on the ideal helix, transporting the neighbour's displacement
            // that way reproduces the true end displacement to 0.0000 A at
            // every residue, so a cut duplex smooths exactly as the uncut
            // one did. Over 153 real chains the path turn at the seam goes
            // 25.5 -> 30.0 deg median against an interior of 32.1: the
            // point is not that the corner gets gentler - pinning already
            // did that, by flattening it - but that the end now bends like
            // the rest of the helix. Terminal base direction against real
            // ring geometry is unchanged (19.6 -> 19.9 deg median).
            //
            // Reading a POSITION out of the raw trace instead - continue
            // the screw past the end and average against that - is also
            // exact on an ideal helix, but on a real one it is built from
            // the three raw terminal points, which is where the pucker
            // wobble is: it extrapolates the wobble, measured 31.8 deg at
            // the seam, and folded the terminal interval visibly.
            const endMove = (i, d) => {
                const j = i + d, k = i + 2 * d;
                if (!nuc(i) || !nuc(j) || !nuc(k)) return;
                const mv = [out[j].x - src[j].x, out[j].y - src[j].y,
                    out[j].z - src[j].z];
                if (len3(mv[0], mv[1], mv[2]) < 1e-9) return;
                // ONE STEP BACK ALONG THE SCREW. This must be the turn
                // about the HELIX AXIS, not the shortest turn carrying one
                // chord onto the next: both map chord to chord, but they
                // send everything else somewhere different, and the thing
                // being carried here is a radial displacement, not a chord.
                // Using the shortest turn leaves 0.137 A of the ideal-helix
                // error behind where the axial one leaves nothing.
                // Three chords give the axis for free - a rotation about it
                // cannot change a chord's axial component, so every chord
                // DIFFERENCE is perpendicular to it.
                const l = i + 3 * d;
                const ch = (u2, v2) => [src[v2].x - src[u2].x,
                    src[v2].y - src[u2].y, src[v2].z - src[u2].z];
                const A = ch(j, i), B = ch(k, j);
                let r = null;
                if (nuc(l)) {
                    const C = ch(l, k);
                    const d1 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
                    const d2 = [C[0] - B[0], C[1] - B[1], C[2] - B[2]];
                    let ux = d1[1] * d2[2] - d1[2] * d2[1];
                    let uy = d1[2] * d2[0] - d1[0] * d2[2];
                    let uz = d1[0] * d2[1] - d1[1] * d2[0];
                    const ul = len3(ux, uy, uz);
                    if (ul > 1e-9) {
                        ux /= ul; uy /= ul; uz /= ul;
                        // the turn from B to A, measured in the plane
                        // normal to the axis
                        const perp = (v2) => {
                            const t = v2[0] * ux + v2[1] * uy + v2[2] * uz;
                            return [v2[0] - t * ux, v2[1] - t * uy, v2[2] - t * uz];
                        };
                        const bp = perp(B), ap = perp(A);
                        const cx2 = bp[1] * ap[2] - bp[2] * ap[1];
                        const cy2 = bp[2] * ap[0] - bp[0] * ap[2];
                        const cz2 = bp[0] * ap[1] - bp[1] * ap[0];
                        const th = Math.atan2(cx2 * ux + cy2 * uy + cz2 * uz,
                            bp[0] * ap[0] + bp[1] * ap[1] + bp[2] * ap[2]);
                        const cs = Math.cos(th), sn = Math.sin(th);
                        const dt = ux * mv[0] + uy * mv[1] + uz * mv[2];
                        r = [
                            mv[0] * cs + (uy * mv[2] - uz * mv[1]) * sn + ux * dt * (1 - cs),
                            mv[1] * cs + (uz * mv[0] - ux * mv[2]) * sn + uy * dt * (1 - cs),
                            mv[2] * cs + (ux * mv[1] - uy * mv[0]) * sn + uz * dt * (1 - cs),
                        ];
                    }
                }
                // A run of three has no axis to find; the shortest turn is
                // the best available and is right to first order.
                if (!r) r = turnLike(B, A, mv);
                const b = src[i];
                out[i] = { x: b.x + r[0], y: b.y + r[1], z: b.z + r[2] };
            };
            endMove(lo, 1);
            endMove(hi, -1);
        }
    }
    // ...AND THE ATOMS RIDE ALONG. A base drawn as real atoms is appended
    // positions hanging off its trace atom; leaving them behind would
    // detach the sugar from the ribbon by the distance the trace moved,
    // about 1 A. Each one takes its owner's displacement.
    if (scMap && scMap.size) {
        for (const [idx, e] of scMap) {
            if (!e || idx >= n) continue;
            const o = e.owner;
            if (!nuc(o) || out[o] === rotated[o]) continue;
            const d = out[o]; const r = rotated[o]; const p = rotated[idx];
            if (!p) continue;
            out[idx] = { x: p.x + (d.x - r.x), y: p.y + (d.y - r.y),
                z: p.z + (d.z - r.z) };
        }
    }
    return out;
}

function predictBaseFrames(at, n, want, isPur, isDna, out) {
    const bf = out || new Float64Array(n * 6);
    const atFn = (typeof at === 'function') ? at : null;
    // The window needs i-1 .. i+2, so the two residues at each end of a
    // chain have none - and on a 12-mer duplex that is a quarter of the
    // structure, with bare ribbon where its terminal base pairs should be.
    // PULCHRA pads its trace for the same reason; this continues the local
    // screw motion, applying the turn between the last two steps once more.
    const ext = screwNext;
    // A CHAIN BREAK is an end too. The window runs i-1 .. i+2, so the last
    // residue of every chain has its forward neighbours in the NEXT chain,
    // 15 A away - and reading them gives nonsense while dropping the residue
    // gives it no base at all. Both ends are padded the same way: walk out
    // from i while the steps are real, then continue the screw for whatever
    // is missing.
    const realStep = (a, b) => {
        if (a < 0 || b < 0 || a >= n || b >= n) return false;
        const p = atFn ? atFn(a) : at[a], q = atFn ? atFn(b) : at[b];
        const dx = q.x - p.x, dy = q.y - p.y, dz = q.z - p.z;
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
        return l >= NA_STEP_MIN && l <= NA_STEP_MAX;
    };
    const win = [null, null, null, null];   // i-1, i, i+1, i+2
    const fillWindow = (i) => {
        win[1] = atFn ? atFn(i) : at[i];
        win[0] = realStep(i - 1, i) ? (atFn ? atFn(i - 1) : at[i - 1]) : null;
        win[2] = realStep(i, i + 1) ? (atFn ? atFn(i + 1) : at[i + 1]) : null;
        win[3] = (win[2] && realStep(i + 1, i + 2)) ? (atFn ? atFn(i + 2) : at[i + 2]) : null;
        // Every gap is filled by continuing the screw through three REAL
        // points. Chaining extrapolations instead - inventing a point and
        // then extrapolating from it - degenerates: two of the three inputs
        // coincide, the screw collapses to a straight line, and the window
        // comes out COPLANAR. Its handedness is then decided by the last
        // bits of the coordinates, which change every time the structure is
        // re-rotated, so the table lookup flipped bins and the base visibly
        // twitched as the view turned.
        if (!win[0]) {
            if (!win[2] || !win[3]) return false;
            win[0] = ext(win[3], win[2], win[1]);
        }
        if (!win[2]) {
            if (!realStep(i - 2, i - 1)) return false;
            win[2] = ext(atFn ? atFn(i - 2) : at[i - 2], win[0], win[1]);
        }
        if (!win[3]) win[3] = ext(win[0], win[1], win[2]);
        return true;
    };
    for (let i = 0; i < n; i++) {
        if (want && !want(i)) continue;
        if (!fillWindow(i)) continue;
        const p0 = win[0], p1 = win[1], p2 = win[2], p3 = win[3];
        let ux = p2.x - p1.x, uy = p2.y - p1.y, uz = p2.z - p1.z;
        const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
        if (ul < NA_STEP_MIN || ul > NA_STEP_MAX) continue;   // chain break
        ux /= ul; uy /= ul; uz /= ul;
        const bx = p0.x - p1.x, by = p0.y - p1.y, bz = p0.z - p1.z;
        let wx = uy * bz - uz * by;
        let wy = uz * bx - ux * bz;
        let wz = ux * by - uy * bx;
        const wl = Math.sqrt(wx * wx + wy * wy + wz * wz);
        if (wl < 1e-6) continue;
        wx /= wl; wy /= wl; wz /= wl;
        const vx = wy * uz - wz * uy;
        const vy = wz * ux - wx * uz;
        const vz = wx * uy - wy * ux;
        const dx13 = p2.x - p0.x, dy13 = p2.y - p0.y, dz13 = p2.z - p0.z;
        const r13 = Math.sqrt(dx13 * dx13 + dy13 * dy13 + dz13 * dz13);
        const ax = p1.x - p0.x, ay = p1.y - p0.y, az = p1.z - p0.z;
        const ex = p2.x - p1.x, ey = p2.y - p1.y, ez = p2.z - p1.z;
        const cx = p3.x - p2.x, cy = p3.y - p2.y, cz = p3.z - p2.z;
        const nx = ay * ez - az * ey;
        const ny = az * ex - ax * ez;
        const nz = ax * ey - ay * ex;
        const dx14 = p3.x - p0.x, dy14 = p3.y - p0.y, dz14 = p3.z - p0.z;
        const r14 = Math.sqrt(dx14 * dx14 + dy14 * dy14 + dz14 * dz14)
            * chiralSign(nx, ny, nz, cx, cy, cz);
        let b13 = (r13 - 4.5) | 0;
        b13 = b13 < 0 ? 0 : (b13 > NA_NB13 - 1 ? NA_NB13 - 1 : b13);
        let b14 = (r14 + 20) * 0.25 | 0;
        b14 = b14 < 0 ? 0 : (b14 > NA_NB14 - 1 ? NA_NB14 - 1 : b14);
        const t = (((isDna && isDna(i) ? 0 : 1) * NA_NB13 + b13) * NA_NB14 + b14) * 6;
        const mag = (isPur && isPur(i)) ? NA_CEN_PURINE : NA_CEN_PYRIMIDINE;
        const o = i * 6;
        for (let h = 0; h < 6; h += 3) {
            const lx = NA_BASE_TABLE[t + h], ly = NA_BASE_TABLE[t + h + 1], lz = NA_BASE_TABLE[t + h + 2];
            const qx = ux * lx + vx * ly + wx * lz;
            const qy = uy * lx + vy * ly + wy * lz;
            const qz = uz * lx + vz * ly + wz * lz;
            const ql = Math.sqrt(qx * qx + qy * qy + qz * qz);
            if (ql < 1e-9) continue;
            const scale = h === 0 ? mag / ql : 1 / ql;
            bf[o + h] = qx * scale; bf[o + h + 1] = qy * scale; bf[o + h + 2] = qz * scale;
        }
    }
    return bf;
}

// ---- BACKBONE, PREDICTED FROM THE C-ALPHA TRACE -------------------------
//
// py2Dmol holds C-alphas and nothing else, but two things the cartoon needs
// are properties of the full backbone:
//
//   secondary structure  DSSP reads backbone hydrogen bonds. Without them
//                        the assignment has to be guessed from C-alpha
//                        geometry (TM-align's make_sec, still here as
//                        makeSec), which costs mostly strands: Q3 85% with
//                        strand recall 73%.
//   which way a strand faces  a strand's carbonyls point at the strand it
//                        pairs with, so they give both the ladder pairing
//                        and the plane the ribbon lies in. C-alpha
//                        curvature does not - see SHEET_FRAME_RELAX.
//
// So the backbone is rebuilt, PULCHRA-style (Rotkiewicz & Skolnick 2008):
// bin the local internal coordinates, look up the peptide geometry. PULCHRA
// stores a fragment per bin and superimposes it; only C and N are needed
// here, so this is one table read and one frame per residue - no fragment
// library, no superposition.
//
// The table holds, per bin, the offsets of C(i) and N(i+1) from CA(i) in the
// local frame of C-alphas i-1..i+2. O is not stored: the carbonyl carbon is
// sp2, so O sits in the CA-C-N plane opposite the bisector, 1.231 A out.
//
// Fitted by `python tests/sheet_bench.py --fit` over half of
// tests/natives.zip and scored on the other half: C to 0.21 A rms, N to
// 0.17 A, the C=O direction to 8.8 deg median. Running DSSP on the result
// reproduces DSSP on the real backbone at Q3 90.0%, strand recall 94.0%
// (tests/ss_bench.js), against 85.3% / 72.4% for the C-alpha-only make_sec.
const PEP_NB13 = 8;        // r13 bins, 0.4 A from 4.6
const PEP_NB14 = 25;       // signed r14 bins, 0.9 A from -11
const PEP_CO_LENGTH = 1.231;   // A, Engh & Huber
const CO_BOND_MIN = 3.0;   // A, CA-CA across a peptide bond (cis included)
const CO_BOND_MAX = 4.2;
const PEPTIDE_TABLE = [
    1.425, -0.292, -0.093, 2.393, 0.143, 0.047, 1.425, -0.292, -0.093, 2.393, 0.143, 0.047,
    1.425, -0.292, -0.093, 2.393, 0.143, 0.047, 1.425, -0.409, 0.121, 2.395, 0.283, -0.123,
    1.421, -0.499, 0.123, 2.391, 0.307, -0.199, 1.421, -0.499, 0.123, 2.391, 0.307, -0.199,
    1.425, -0.346, -0.387, 2.393, 0.303, 0.211, 1.425, -0.346, -0.387, 2.393, 0.303, 0.211,
    1.425, -0.346, -0.387, 2.393, 0.303, 0.211, 1.425, -0.346, -0.387, 2.393, 0.303, 0.211,
    1.425, -0.346, -0.387, 2.393, 0.303, 0.211, 1.426, -0.431, 0.28, 2.394, 0.273, -0.197,
    1.426, -0.431, 0.28, 2.394, 0.273, -0.197, 1.426, -0.431, 0.28, 2.394, 0.273, -0.197, 1.426,
    -0.431, 0.28, 2.394, 0.273, -0.197, 1.426, -0.431, 0.28, 2.394, 0.273, -0.197, 1.426,
    -0.431, 0.28, 2.394, 0.273, -0.197, 1.426, -0.431, 0.28, 2.394, 0.273, -0.197, 1.426,
    -0.431, 0.28, 2.394, 0.273, -0.197, 1.426, -0.431, 0.28, 2.394, 0.273, -0.197, 1.426,
    -0.431, 0.28, 2.394, 0.273, -0.197, 1.423, -0.432, -0.196, 2.392, 0.281, 0.145, 1.421,
    -0.333, -0.363, 2.388, 0.235, 0.253, 1.421, -0.333, -0.363, 2.388, 0.235, 0.253, 1.421,
    -0.333, -0.363, 2.388, 0.235, 0.253, 1.425, -0.292, -0.093, 2.393, 0.143, 0.047, 1.425,
    -0.292, -0.093, 2.393, 0.143, 0.047, 1.425, -0.292, -0.093, 2.393, 0.143, 0.047, 1.425,
    -0.409, 0.121, 2.395, 0.283, -0.123, 1.421, -0.499, 0.123, 2.391, 0.307, -0.199, 1.421,
    -0.499, 0.123, 2.391, 0.307, -0.199, 1.425, -0.346, -0.387, 2.393, 0.303, 0.211, 1.425,
    -0.346, -0.387, 2.393, 0.303, 0.211, 1.425, -0.346, -0.387, 2.393, 0.303, 0.211, 1.425,
    -0.346, -0.387, 2.393, 0.303, 0.211, 1.425, -0.346, -0.387, 2.393, 0.303, 0.211, 1.425,
    -0.346, -0.387, 2.393, 0.303, 0.211, 1.429, -0.354, 0.388, 2.396, 0.226, -0.303, 1.429,
    -0.354, 0.388, 2.396, 0.226, -0.303, 1.429, -0.354, 0.388, 2.396, 0.226, -0.303, 1.429,
    -0.354, 0.388, 2.396, 0.226, -0.303, 1.429, -0.354, 0.388, 2.396, 0.226, -0.303, 1.429,
    -0.354, 0.388, 2.396, 0.226, -0.303, 1.428, -0.397, 0.333, 2.396, 0.293, -0.235, 1.424,
    -0.454, 0.217, 2.393, 0.262, -0.204, 1.424, -0.486, 0.048, 2.394, 0.342, -0.029, 1.423,
    -0.432, -0.196, 2.392, 0.281, 0.145, 1.421, -0.333, -0.363, 2.388, 0.235, 0.253, 1.421,
    -0.333, -0.363, 2.388, 0.235, 0.253, 1.421, -0.333, -0.363, 2.388, 0.235, 0.253, 1.421,
    -0.335, -0.184, 2.39, 0.186, 0.039, 1.421, -0.335, -0.184, 2.39, 0.186, 0.039, 1.423,
    -0.299, -0.207, 2.392, 0.137, 0.138, 1.427, -0.471, 0.17, 2.397, 0.336, -0.154, 1.424,
    -0.447, 0.115, 2.392, 0.311, -0.11, 1.422, -0.272, -0.166, 2.396, 0.274, 0.12, 1.421,
    -0.253, -0.253, 2.393, 0.277, 0.144, 1.421, -0.253, -0.253, 2.393, 0.277, 0.144, 1.421,
    -0.253, -0.253, 2.393, 0.277, 0.144, 1.421, -0.253, -0.253, 2.393, 0.277, 0.144, 1.421,
    -0.253, -0.253, 2.393, 0.277, 0.144, 1.421, -0.253, -0.253, 2.393, 0.277, 0.144, 1.43,
    -0.309, 0.422, 2.398, 0.215, -0.32, 1.43, -0.309, 0.422, 2.398, 0.215, -0.32, 1.43, -0.309,
    0.422, 2.398, 0.215, -0.32, 1.43, -0.309, 0.422, 2.398, 0.215, -0.32, 1.43, -0.309, 0.422,
    2.398, 0.215, -0.32, 1.43, -0.309, 0.422, 2.398, 0.215, -0.32, 1.429, -0.33, 0.396, 2.397,
    0.273, -0.264, 1.424, -0.435, 0.234, 2.395, 0.324, -0.116, 1.426, -0.463, 0.149, 2.396,
    0.344, -0.088, 1.427, -0.461, -0.063, 2.397, 0.337, 0.043, 1.427, -0.426, -0.226, 2.396,
    0.32, 0.146, 1.427, -0.426, -0.226, 2.396, 0.32, 0.146, 1.427, -0.426, -0.226, 2.396, 0.32,
    0.146, 1.424, -0.033, -0.473, 2.391, -0.054, 0.333, 1.424, -0.033, -0.473, 2.391, -0.054,
    0.333, 1.426, -0.037, -0.399, 2.395, -0.062, 0.279, 1.424, -0.243, -0.047, 2.391, 0.134,
    -0.019, 1.421, -0.348, -0.335, 2.392, 0.177, 0.132, 1.421, -0.348, -0.335, 2.392, 0.177,
    0.132, 1.424, 0.082, 0.063, 2.391, -0.053, -0.044, 1.424, 0.082, 0.063, 2.391, -0.053,
    -0.044, 1.424, 0.082, 0.063, 2.391, -0.053, -0.044, 1.424, 0.082, 0.063, 2.391, -0.053,
    -0.044, 1.424, 0.082, 0.063, 2.391, -0.053, -0.044, 1.424, 0.082, 0.063, 2.391, -0.053,
    -0.044, 1.424, 0.082, 0.063, 2.391, -0.053, -0.044, 1.426, -0.15, 0.275, 2.395, 0.194,
    -0.14, 1.426, -0.15, 0.275, 2.395, 0.194, -0.14, 1.426, -0.15, 0.275, 2.395, 0.194, -0.14,
    1.426, -0.15, 0.275, 2.395, 0.194, -0.14, 1.426, -0.15, 0.275, 2.395, 0.194, -0.14, 1.426,
    -0.15, 0.275, 2.395, 0.194, -0.14, 1.419, -0.356, 0.373, 2.391, 0.328, -0.158, 1.426,
    -0.413, 0.262, 2.396, 0.347, -0.12, 1.427, -0.429, 0.11, 2.398, 0.343, -0.028, 1.425,
    -0.229, -0.405, 2.395, 0.095, 0.3, 1.426, -0.015, -0.514, 2.393, -0.094, 0.353, 1.426,
    -0.015, -0.514, 2.393, -0.094, 0.353, 1.425, 0.196, -0.475, 2.392, -0.167, 0.328, 1.425,
    0.129, -0.495, 2.392, -0.083, 0.355, 1.426, 0.211, -0.453, 2.394, -0.153, 0.331, 1.425,
    0.342, -0.321, 2.391, -0.247, 0.225, 1.421, 0.215, -0.169, 2.389, -0.25, 0.049, 1.423,
    0.134, -0.166, 2.392, -0.042, 0.12, 1.422, 0.188, -0.226, 2.395, -0.057, 0.153, 1.422,
    0.188, -0.226, 2.395, -0.057, 0.153, 1.422, 0.188, -0.226, 2.395, -0.057, 0.153, 1.422,
    0.188, -0.226, 2.395, -0.057, 0.153, 1.422, 0.188, -0.226, 2.395, -0.057, 0.153, 1.422,
    0.188, -0.226, 2.395, -0.057, 0.153, 1.422, 0.188, -0.226, 2.395, -0.057, 0.153, 1.422,
    0.235, -0.387, 2.391, -0.091, 0.304, 1.422, 0.235, -0.387, 2.391, -0.091, 0.304, 1.422,
    0.235, -0.387, 2.391, -0.091, 0.304, 1.422, 0.235, -0.387, 2.391, -0.091, 0.304, 1.422,
    0.235, -0.387, 2.391, -0.091, 0.304, 1.422, 0.235, -0.387, 2.391, -0.091, 0.304, 1.426,
    0.016, 0.106, 2.398, 0.131, 0.006, 1.416, -0.238, 0.377, 2.387, 0.271, -0.101, 1.42, -0.206,
    0.165, 2.391, 0.243, -0.05, 1.425, 0.069, -0.46, 2.393, -0.048, 0.342, 1.424, 0.101, -0.497,
    2.391, -0.084, 0.351, 1.424, 0.101, -0.497, 2.391, -0.084, 0.351, 1.422, 0.254, -0.458,
    2.39, -0.136, 0.335, 1.422, 0.257, -0.442, 2.39, -0.089, 0.35, 1.424, 0.328, -0.367, 2.392,
    -0.207, 0.275, 1.426, 0.439, -0.244, 2.394, -0.304, 0.16, 1.419, 0.322, -0.059, 2.382,
    -0.151, -0.009, 1.426, 0.102, -0.453, 2.398, -0.082, 0.324, 1.426, 0.102, -0.453, 2.398,
    -0.082, 0.324, 1.426, 0.102, -0.453, 2.398, -0.082, 0.324, 1.426, 0.102, -0.453, 2.398,
    -0.082, 0.324, 1.426, 0.102, -0.453, 2.398, -0.082, 0.324, 1.426, 0.102, -0.453, 2.398,
    -0.082, 0.324, 1.426, 0.102, -0.453, 2.398, -0.082, 0.324, 1.426, 0.102, -0.453, 2.398,
    -0.082, 0.324, 1.423, 0.317, -0.337, 2.395, -0.17, 0.255, 1.423, 0.317, -0.337, 2.395,
    -0.17, 0.255, 1.423, 0.317, -0.337, 2.395, -0.17, 0.255, 1.423, 0.317, -0.337, 2.395, -0.17,
    0.255, 1.423, 0.317, -0.337, 2.395, -0.17, 0.255, 1.423, 0.317, -0.337, 2.395, -0.17, 0.255,
    1.423, 0.317, -0.337, 2.395, -0.17, 0.255, 1.423, 0.317, -0.337, 2.395, -0.17, 0.255, 1.418,
    0.227, -0.436, 2.385, -0.086, 0.331, 1.418, 0.227, -0.436, 2.385, -0.086, 0.331, 1.424,
    0.206, -0.485, 2.391, -0.098, 0.354, 1.43, 0.263, -0.444, 2.398, -0.202, 0.317, 1.419,
    0.419, -0.306, 2.387, -0.208, 0.266, 1.418, 0.429, -0.279, 2.386, -0.201, 0.267, 1.424,
    0.44, -0.227, 2.391, -0.273, 0.205, 1.423, 0.478, -0.132, 2.394, -0.32, 0.02, 1.419, 0.394,
    0.086, 2.389, -0.174, -0.125, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.419, 0.394,
    0.086, 2.389, -0.174, -0.125, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.419, 0.394,
    0.086, 2.389, -0.174, -0.125, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.419, 0.394,
    0.086, 2.389, -0.174, -0.125, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.419, 0.394,
    0.086, 2.389, -0.174, -0.125, 1.422, 0.436, -0.303, 2.393, -0.24, 0.268, 1.422, 0.436,
    -0.303, 2.393, -0.24, 0.268, 1.422, 0.436, -0.303, 2.393, -0.24, 0.268, 1.422, 0.436,
    -0.303, 2.393, -0.24, 0.268, 1.422, 0.436, -0.303, 2.393, -0.24, 0.268, 1.422, 0.436,
    -0.303, 2.393, -0.24, 0.268, 1.422, 0.436, -0.303, 2.393, -0.24, 0.268, 1.422, 0.436,
    -0.303, 2.393, -0.24, 0.268, 1.421, 0.451, -0.113, 2.388, -0.305, 0.085, 1.423, 0.38, -0.29,
    2.385, -0.226, 0.227, 1.418, 0.366, -0.362, 2.386, -0.11, 0.299, 1.42, 0.38, -0.364, 2.386,
    -0.191, 0.313, 1.419, 0.419, -0.306, 2.387, -0.208, 0.266, 1.418, 0.429, -0.279, 2.386,
    -0.201, 0.267, 1.424, 0.44, -0.227, 2.391, -0.273, 0.205, 1.423, 0.478, -0.132, 2.394,
    -0.32, 0.02, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.419, 0.394, 0.086, 2.389, -0.174,
    -0.125, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.419, 0.394, 0.086, 2.389, -0.174,
    -0.125, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.419, 0.394, 0.086, 2.389, -0.174,
    -0.125, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.419, 0.394, 0.086, 2.389, -0.174,
    -0.125, 1.419, 0.394, 0.086, 2.389, -0.174, -0.125, 1.422, 0.436, -0.303, 2.393, -0.24,
    0.268, 1.422, 0.436, -0.303, 2.393, -0.24, 0.268, 1.422, 0.436, -0.303, 2.393, -0.24, 0.268,
    1.422, 0.436, -0.303, 2.393, -0.24, 0.268, 1.422, 0.436, -0.303, 2.393, -0.24, 0.268, 1.422,
    0.436, -0.303, 2.393, -0.24, 0.268, 1.422, 0.436, -0.303, 2.393, -0.24, 0.268, 1.422, 0.436,
    -0.303, 2.393, -0.24, 0.268, 1.421, 0.451, -0.113, 2.388, -0.305, 0.085, 1.423, 0.38, -0.29,
    2.385, -0.226, 0.227, 1.418, 0.366, -0.362, 2.386, -0.11, 0.299, 1.42, 0.38, -0.364, 2.386,
    -0.191, 0.313
];

/**
 * Unit C=O direction per residue, predicted from the C-alpha trace.
 *
 * For residue i the peptide runs to i+1, so the frame is built on that
 * bond: u along CA(i)->CA(i+1), w normal to the CA(i-1),CA(i),CA(i+1)
 * plane, v = w x u. The table is read with the two internal coordinates
 * PULCHRA keys on - r13 = |CA(i+1) - CA(i-1)|, and r14 = |CA(i+2) -
 * CA(i-1)| signed by the chirality of the four - and the stored vector is
 * mapped back out of the frame.
 *
 * Writes into a flat Float64Array (3 per residue) and only for the residues
 * `want` accepts. Two callers, and the filter is the difference: the
 * secondary-structure pass asks for EVERY protein residue, because the
 * phi/psi gate and the hydrogen-bond search both read these atoms, while
 * the sheet-frame pass asks only for strands. Both matter at ribosome scale: over 10000 residues, returning one
 * small array per residue and computing every one of them costs 9.6 ms per
 * call; a typed array brings that to 5.2 ms, and skipping everything that
 * is not a strand to 1.4 ms. This runs once per render.
 *
 * Left as zeros for the first and last residues (the frame needs i-1 and
 * i+2) and across a chain break, where CA-CA is not a peptide bond.
 *
 * @param at    index -> position (Vec3-like: .x .y .z)
 * @param n     number of positions
 * @param want  optional (i) -> boolean filter
 * @param out   optional Float64Array(n * 3) to fill
 */
/**
 * Local right-handed frame at residue i, built on the peptide bond to i+1:
 * u along CA(i)->CA(i+1), w normal to the CA(i-1),CA(i),CA(i+1) plane,
 * v = w x u. Written into `out` as u,v,w (9 numbers). False if the residue
 * has no usable frame - the chain ends, a break, or three collinear
 * C-alphas.
 *
 * This is the frame the carbonyl table is written in, and the one the
 * cached sheet coefficients are expressed in, so the two cannot drift.
 */
// HOW FAR APART TWO TRACE POINTS MAY BE. The default pair is the peptide's:
// CA to CA is 3.8 A and anything outside 3.0-4.2 is a chain break. A
// NUCLEIC trace is C4' to C4', which is 5.5-6.5 A in both A and B form, so
// the same test called every nucleotide a break - and a position with no
// frame has no side chain, which is why bases could not be drawn as atoms
// at all. Passed in rather than widened: a range that admits both would
// stop catching a break in either.
const NUCLEIC_STEP_MIN = 4.5;
const NUCLEIC_STEP_MAX = 7.5;

function localFrame(at, n, i, out, wrap, stepMin, stepMax) {
    // `wrap` makes the frame available at the ends of a CYCLIC run, where
    // i-1 or i+1 falls outside [0, n) but the chain genuinely continues.
    // Without it the last residues of a ring have no frame, which is not a
    // missing nicety: anything expressed in this frame - the cached sheet
    // coefficients above all - silently falls back to another source there,
    // and mixing two side-vector sources mid-strand is a visible twist.
    if (!wrap && (i < 1 || i > n - 3)) return false;
    const iP = wrap ? wrap(i - 1) : i - 1;
    const iN = wrap ? wrap(i + 1) : i + 1;
    const p0 = at(iP), p1 = at(i), p2 = at(iN);
    let ux = p2.x - p1.x, uy = p2.y - p1.y, uz = p2.z - p1.z;
    const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
    const loStep = stepMin || CO_BOND_MIN;
    const hiStep = stepMax || CO_BOND_MAX;
    if (ul < loStep || ul > hiStep) return false;             // chain break
    ux /= ul; uy /= ul; uz /= ul;
    const bx = p0.x - p1.x, by = p0.y - p1.y, bz = p0.z - p1.z;
    let wx = uy * bz - uz * by;
    let wy = uz * bx - ux * bz;
    let wz = ux * by - uy * bx;
    const wl = Math.sqrt(wx * wx + wy * wy + wz * wz);
    if (wl < 1e-6) return false;                              // collinear
    wx /= wl; wy /= wl; wz /= wl;
    out[0] = ux; out[1] = uy; out[2] = uz;
    out[3] = wy * uz - wz * uy; out[4] = wz * ux - wx * uz; out[5] = wx * uy - wy * ux;
    out[6] = wx; out[7] = wy; out[8] = wz;
    return true;
}

const _frameTmp = [0, 0, 0, 0, 0, 0, 0, 0, 0];

/**
 * Handedness of a four-point window, as the sign of the triple product -
 * with a DEADZONE, because the table lookups bin on it.
 *
 * Where the four points are nearly coplanar the triple product sits at
 * zero and its sign is decided by the last bits, which differ every time
 * the coordinates are re-rotated: the bin then flipped between renders and
 * the frame visibly twitched as the structure turned. Near-planar windows
 * are common at chain ends (where the trace is padded by continuing the
 * screw, which is planar when the chain runs straight) and in extended
 * strands. Resolving them one fixed way costs a bin at worst; letting
 * floating-point noise choose costs a stable picture.
 */
function chiralSign(nx, ny, nz, cx, cy, cz) {
    const trip = nx * cx + ny * cy + nz * cz;
    const scale = Math.sqrt((nx * nx + ny * ny + nz * nz) * (cx * cx + cy * cy + cz * cz));
    return trip < -1e-6 * scale ? -1 : 1;
}

/**
 * Normal of the least-squares plane through a set of points: the
 * eigenvector of their covariance for the smallest eigenvalue.
 *
 * Symmetric 3x3, so the eigenvalues are closed form (Smith 1961) and the
 * vector follows from a cross product of two rows of (C - lambda I). Falls
 * back through all three row pairs because any one pair can be degenerate.
 * Returns null if the points are collinear or too few.
 */
function planeNormal(pts, count) {
    if (count < 3) return null;
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < count; k++) {
        const p = pts[k];
        cx += p[0]; cy += p[1]; cz += p[2];
    }
    cx /= count; cy /= count; cz /= count;
    let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
    for (let k = 0; k < count; k++) {
        const p = pts[k];
        const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
        xx += dx * dx; xy += dx * dy; xz += dx * dz;
        yy += dy * dy; yz += dy * dz; zz += dz * dz;
    }
    xx /= count; xy /= count; xz /= count; yy /= count; yz /= count; zz /= count;
    // smallest eigenvalue of the symmetric covariance
    const q = (xx + yy + zz) / 3;
    const axx = xx - q, ayy = yy - q, azz = zz - q;
    const p2 = axx * axx + ayy * ayy + azz * azz + 2 * (xy * xy + xz * xz + yz * yz);
    const pp = Math.sqrt(p2 / 6);
    let lambda;
    if (pp < 1e-12) {
        lambda = q;                       // isotropic: no plane to speak of
    } else {
        const bxx = axx / pp, byy = ayy / pp, bzz = azz / pp;
        const bxy = xy / pp, bxz = xz / pp, byz = yz / pp;
        let det = bxx * (byy * bzz - byz * byz)
            - bxy * (bxy * bzz - byz * bxz)
            + bxz * (bxy * byz - byy * bxz);
        det /= 2;
        const phi = Math.acos(Math.min(1, Math.max(-1, det))) / 3;
        // eig1 >= eig2 >= eig3; we want the smallest
        lambda = q + 2 * pp * Math.cos(phi + (2 * Math.PI / 3));
    }
    const m = [xx - lambda, xy, xz, xy, yy - lambda, yz, xz, yz, zz - lambda];
    const rows = [[m[0], m[1], m[2]], [m[3], m[4], m[5]], [m[6], m[7], m[8]]];
    let best = null, bestLen = 0;
    for (let a = 0; a < 3; a++) {
        const b = (a + 1) % 3;
        const r1 = rows[a], r2 = rows[b];
        const vx = r1[1] * r2[2] - r1[2] * r2[1];
        const vy = r1[2] * r2[0] - r1[0] * r2[2];
        const vz = r1[0] * r2[1] - r1[1] * r2[0];
        const l = len3(vx, vy, vz);
        if (l > bestLen) { bestLen = l; best = [vx / l, vy / l, vz / l]; }
    }
    return bestLen > 1e-9 ? best : null;
}

/**
 * Rebuild C, O and N from the C-alpha trace.
 *
 * The peptide at residue i (running to i+1) supplies C(i), O(i) and N(i+1),
 * so a residue's N comes from the unit before it. Everything is written
 * into one flat Float64Array, 9 per residue: C, O, N.
 *
 * `want` limits the work to the residues that matter to the caller (the
 * strands, when only the faces are wanted). It gates the PEPTIDE UNIT, so
 * asking for residue i also fills N(i+1).
 *
 * Rows stay zero where the frame is undefined: the first and last residues,
 * and across a chain break, where CA-CA is not a peptide bond.
 */
// D-AMINO ACIDS, by PDB code. The backbone predictor and the phi/psi gate
// below are both built from L-protein statistics, so a D residue has to be
// mirrored into that frame before either can be applied to it. GLY is
// achiral and has no D form.
const D_AMINO_ACIDS = new Set([
    'DAL', 'DAR', 'DSG', 'DAS', 'DCY', 'DGN', 'DGL', 'DHI', 'DIL', 'DLE',
    'DLY', 'MED', 'DPN', 'DPR', 'DSN', 'DTH', 'DTR', 'DTY', 'DVA',
]);
// names -> (i) => is this residue a D-amino acid. Null when no names were
// supplied, which is every all-L path and the benchmarks.
const mirroredOf = (names) => (names
    ? (i) => D_AMINO_ACIDS.has(names[i])
    : null);

function predictBackbone(at, n, want, out, mirrored) {
    const bb = out || new Float64Array(n * 9);
    const fr = _frameTmp;
    for (let i = 1; i < n - 2; i++) {
        if (want && !want(i)) continue;
        if (!localFrame(at, n, i, fr)) continue;
        const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
        const ux = fr[0], uy = fr[1], uz = fr[2];
        const vx = fr[3], vy = fr[4], vz = fr[5];
        const wx = fr[6], wy = fr[7], wz = fr[8];
        const dx13 = p2.x - p0.x, dy13 = p2.y - p0.y, dz13 = p2.z - p0.z;
        const r13 = Math.sqrt(dx13 * dx13 + dy13 * dy13 + dz13 * dz13);
        // chirality of the four C-alphas, the sign PULCHRA gives r14
        const ax = p1.x - p0.x, ay = p1.y - p0.y, az = p1.z - p0.z;
        const ex = p2.x - p1.x, ey = p2.y - p1.y, ez = p2.z - p1.z;
        const cx = p3.x - p2.x, cy = p3.y - p2.y, cz = p3.z - p2.z;
        const nx = ay * ez - az * ey;
        const ny = az * ex - ax * ez;
        const nz = ax * ey - ay * ex;
        const dx14 = p3.x - p0.x, dy14 = p3.y - p0.y, dz14 = p3.z - p0.z;
        // MIRROR FOR D RESIDUES. PULCHRA's table is L-protein statistics,
        // and a mirrored conformation does NOT map to the mirrored table
        // entry - the negative-r14 bins hold what an L residue does when it
        // happens to be locally left-handed, which is a different
        // conformation, not the reflection of this one. So reflect into the
        // table's frame instead: r14 carries the chirality, and the local
        // frame's w = u x b is a cross product, so under reflection u and v
        // map across unchanged while w flips. Negating both the r14 sign and
        // the w coefficient below is therefore exactly equivalent to
        // reflecting the four C-alphas, reading the table, and reflecting
        // the answer back - without touching any coordinates. O is placed
        // off C, N and CA afterwards, so it follows for free.
        const m = (mirrored && mirrored(i)) ? -1 : 1;
        const r14 = Math.sqrt(dx14 * dx14 + dy14 * dy14 + dz14 * dz14)
            * chiralSign(nx, ny, nz, cx, cy, cz) * m;
        let b13 = (r13 - 4.6) * (1 / 0.4) | 0;
        b13 = b13 < 0 ? 0 : (b13 > PEP_NB13 - 1 ? PEP_NB13 - 1 : b13);
        let b14 = (r14 + 11) * (1 / 0.9) | 0;
        b14 = b14 < 0 ? 0 : (b14 > PEP_NB14 - 1 ? PEP_NB14 - 1 : b14);
        const t = (b13 * PEP_NB14 + b14) * 6;
        // C(i) and N(i+1), out of the local frame and back into space
        const cw = m * PEPTIDE_TABLE[t + 2];
        const nw = m * PEPTIDE_TABLE[t + 5];
        const ccx = p1.x + ux * PEPTIDE_TABLE[t] + vx * PEPTIDE_TABLE[t + 1] + wx * cw;
        const ccy = p1.y + uy * PEPTIDE_TABLE[t] + vy * PEPTIDE_TABLE[t + 1] + wy * cw;
        const ccz = p1.z + uz * PEPTIDE_TABLE[t] + vz * PEPTIDE_TABLE[t + 1] + wz * cw;
        const nnx = p1.x + ux * PEPTIDE_TABLE[t + 3] + vx * PEPTIDE_TABLE[t + 4] + wx * nw;
        const nny = p1.y + uy * PEPTIDE_TABLE[t + 3] + vy * PEPTIDE_TABLE[t + 4] + wy * nw;
        const nnz = p1.z + uz * PEPTIDE_TABLE[t + 3] + vz * PEPTIDE_TABLE[t + 4] + wz * nw;
        // O opposite the CA-C / N-C bisector, in their plane (sp2 carbon)
        let a1x = p1.x - ccx, a1y = p1.y - ccy, a1z = p1.z - ccz;
        let a2x = nnx - ccx, a2y = nny - ccy, a2z = nnz - ccz;
        const l1 = Math.sqrt(a1x * a1x + a1y * a1y + a1z * a1z);
        const l2 = Math.sqrt(a2x * a2x + a2y * a2y + a2z * a2z);
        if (l1 < 1e-6 || l2 < 1e-6) continue;
        let bx = a1x / l1 + a2x / l2, by = a1y / l1 + a2y / l2, bz = a1z / l1 + a2z / l2;
        const bl = Math.sqrt(bx * bx + by * by + bz * bz);
        if (bl < 1e-6) continue;
        bx /= bl; by /= bl; bz /= bl;
        const o = i * 9;
        bb[o] = ccx; bb[o + 1] = ccy; bb[o + 2] = ccz;
        bb[o + 3] = ccx - bx * PEP_CO_LENGTH;
        bb[o + 4] = ccy - by * PEP_CO_LENGTH;
        bb[o + 5] = ccz - bz * PEP_CO_LENGTH;
        const q = (i + 1) * 9;
        bb[q + 6] = nnx; bb[q + 7] = nny; bb[q + 8] = nnz;
    }
    return bb;
}

// ---- SECONDARY STRUCTURE FROM THE REBUILT BACKBONE ----------------------
//
// Real DSSP rules (Kabsch & Sander) on the predicted backbone, following
// pydssp's formulation:
//
//   H-bond   E = 0.084 * 332 * (1/r_ON + 1/r_CH - 1/r_OH - 1/r_CN) kcal/mol,
//            bonded below -0.5, with |i - j| > 2. The amide H sits 1.01 A
//            from N along the bisector of N->C(prev) and N->CA.
//   helix    two consecutive n-turns, n = 4 first (alpha), then 3 and 5
//            wherever the alpha helix has not already claimed the residue.
//   strand   a residue in any bridge, parallel or antiparallel.
//
// The bridge pairs fall out of the same pass and ARE the sheet ladders, so
// the strand frames downstream are built on real hydrogen bonding rather
// than on a distance-and-angle guess.
//
// Scored against pydssp on the true backbones of tests/natives.zip: Q3 90.0%
// with 94.0% strand recall, against 85.3% / 72.4% for the C-alpha-only
// makeSec it replaces. See tests/ss_bench.js, which also prints what each
// choice here costs.
// DSSP's own cutoff is -0.5 kcal/mol. This backbone is PREDICTED, so the
// energies carry the table's error (C to 0.21 A rms), which scatters
// marginal bonds either side of the line - and a lost bond can cost a whole
// strand: 1TIM chain B dropped the eighth barrel strand that chain A kept.
// Measured over the natives, -0.4 recovers strand recall at no cost in Q3;
// looser than that trades precision for recall and Q3 starts falling.
// tests/ss_bench.js prints the comparison against DSSP's own -0.5.
const HB_ENERGY_CUTOFF = -0.4;
const HB_COUPLING = 0.084 * 332;
const HB_NH_LENGTH = 1.01;
// 🔴 AND IT IS NOT THE BOND'S LENGTH, WHICH IS THE TEMPTING SHRINK. The energy
// test is on O...N at 5.5 A, so a 5.5 A cell looks sufficient and is not: the
// grid is built on C-ALPHAS, and the O and the N stand off their own alphas, so
// a bonded pair's alphas are further apart than the bond. Measured over the 151
// chains of tests/out/ss_truth.json, the longest C-alpha separation of an
// ACCEPTED bond is 8.502 A - a cell smaller than that no longer guarantees the
// pair is among the 27 neighbours, and 9.0 is that bound with a margin.
//
// Tried anyway, because the candidate count scales with the cell's VOLUME: at
// 7.0 the assignment is identical over all 16,899 residues and at 6.5 it is
// not. The identical one is luck rather than a guarantee - a pair 8.5 A apart
// falls in adjacent 7 A cells only when it straddles the boundaries kindly - and
// a search that is right on the fixtures and wrong on a structure nobody has
// tried is worse than a slow one. `_DBG.hbSpan = {max: 0}` before an
// assignment measures the bound again on anything else.
const HB_SEARCH = 9.0;      // A between C-alphas; an H-bond cannot be longer
// Rungs to walk past the end of a detected ladder. DSSP's strand boundaries
// are conservative and this backbone is predicted, so ladders end early and
// a strand can be drawn as a loop - which is a far more visible error in a
// cartoon than a strand one residue too long. Measured over the natives:
// one step of extension takes strand recall 86.9 -> 94.0% for 1.3 points of
// Q3 (91.3 -> 90.0), and it only steps onto residues whose dihedrals allow a
// strand (see LADDER_EXTEND_GATE) - gated on C-alpha distance alone instead,
// it swallows the flanking loops and strand precision falls to 69%.
const LADDER_EXTEND_DEFAULT = 1;   // rungs to walk past the end of a ladder
// 'allow' is PyMOL's own gate semantics - the dihedrals must not EXCLUDE
// the class - and is what the helix and bridge tests above use too.
// Measured: 'allow' gives strand recall 94.0% at Q3 90.0, 'support'
// (dihedrals must actively back the class) 87.6% at Q3 90.9, no extension
// at all 86.9% at Q3 91.3. The looser gate is the right trade for a
// cartoon: 1TIM chain B's eighth barrel strand only survives under it.
const LADDER_EXTEND_GATE = 'allow';
const LADDER_CA_MIN = 4.0;  // A, C-alpha separation across a plausible rung
const LADDER_CA_MAX = 6.2;
// PHI/PSI BANDS, PyMOL's ss_helix_* / ss_strand_* defaults. PyMOL's `dss`
// uses the dihedrals as a GATE on hydrogen-bond evidence rather than as
// evidence themselves - a residue is excluded from a class when its
// dihedrals are far from that class's target, and counts as supporting the
// class when they are close - which is exactly the test wanted at the end of
// a ladder, where the bonds run out before the conformation does. We can ask
// it because the rebuilt backbone has N, CA and C.
const SS_PHI_PSI = {
    H: { psi: -48, psiIn: 55, psiOut: 85, phi: -57, phiIn: 55, phiOut: 85 },
    E: { psi: 124, psiIn: 40, psiOut: 90, phi: -129, phiIn: 40, phiOut: 100 },
};

/**
 * -> { sec, ladders } from C-alphas alone.
 *
 * `sec` is one of 'H' | 'E' | 'C' per position ('C' for anything that is not
 * protein), `ladders` the bridge pairs as [i, j].
 */
/**
 * [lo, hi] runs that close head to tail, from the same segment list the
 * geometry uses - so the SS pass and the ribbon cannot disagree about which
 * runs are rings.
 */
/**
 * WHICH RESIDUES ARE ONE POLYMER, from the segments the file gave us rather
 * than guessed from distance - the same answer the draw stage computes from its
 * own runs and hands to assignSecondary as `links`.
 *
 * 🔴 IT EXISTS BECAUSE secForColor WAS NOT MAKING THE SAME CALL, whatever its
 * comment said. The draw stage passes `groups` and `links`; the colour path
 * passed neither, so the assignment behind the COLOURS could bond across a
 * chain break that the assignment behind the GEOMETRY knew about - which is
 * exactly the "last residue of every helix tinted as coil while the ribbon drew
 * it as helix" failure that comment was written about.
 */
function linksOf(segments, n) {
    const bb = new Int8Array(n);
    for (const seg of (segments || [])) {
        const poly = (seg.type === 'P' || seg.type === 'D' || seg.type === 'R')
            && seg.contactIdx1 === undefined;
        if (poly && seg.idx2 === seg.idx1 + 1) bb[seg.idx1] = 1;
    }
    const out = new Int32Array(n).fill(-1);
    let run = -1;
    for (let i = 0; i < n; i++) {
        if (run < 0) run += 1;                 // first residue opens run 0
        out[i] = run;
        if (!bb[i]) run += 1;                  // i does not reach i+1: new run
    }
    return out;
}

function ringsOf(segments, n) {
    const bb = new Int8Array(n);
    const cand = [];
    for (const seg of (segments || [])) {
        const poly = (seg.type === 'P' || seg.type === 'D' || seg.type === 'R')
            && seg.contactIdx1 === undefined;
        if (!poly) continue;
        if (seg.idx2 === seg.idx1 + 1) bb[seg.idx1] = 1;
        else if (seg.idx2 > seg.idx1 + 1) cand.push(seg);
    }
    if (!cand.length) return [];
    const runs = [];
    let st = -1;
    for (let i = 0; i < n; i++) {
        if (bb[i]) { if (st < 0) st = i; } else if (st >= 0) { runs.push([st, i]); st = -1; }
    }
    const rings = [];
    for (const seg of cand) {
        for (const r of runs) {
            if (seg.idx1 === r[0] && seg.idx2 === r[1]) { rings.push(r); break; }
        }
    }
    return rings;
}

/**
 * Secondary structure, RING AWARE.
 *
 * assignSecondaryOpen walks the chain by index at every level - the
 * backbone frame needs i-1..i+2, DSSP's turn patterns step i to i+n, and
 * bridge partners compare index separation - so a head-to-tail closure is
 * invisible to it and any element spanning the seam is cut in two.
 *
 * Rather than wrap every one of those index expressions, and risk the far
 * more common linear path while doing it, a ring is assigned TWICE under
 * different rotations of its residue order and the two merged. Rotating a
 * ring gives a different but equally valid linear chain - no coordinate
 * moves, only where the artificial break falls - so every residue is
 * assigned once near a break and once far from one, and the far one wins.
 * DSSP is local, so a residue well inside its rotation gets the assignment
 * it would have had on a true ring. This is the same construction the
 * benchmark uses to build its reference (tests/cyclic_bench.py).
 *
 * opts.rings: array of [lo, hi] inclusive ranges that close head to tail.
 */
function assignSecondary(coords, n, positionTypes, opts) {
    const rings = (opts && opts.rings) || null;
    if (!rings || !rings.length) {
        return assignSecondaryOpen(coords, n, positionTypes, opts);
    }
    const names = (opts && opts.names) || null;
    const base = assignSecondaryOpen(coords, n, positionTypes, opts);
    const sec = Array.isArray(base.sec) ? base.sec.slice() : [...base.sec];
    const ladders = (base.ladders || []).map((p) => [p[0], p[1]]);
    const seenLad = new Set(ladders.map((p) => (p[0] < p[1]
        ? p[0] * n + p[1] : p[1] * n + p[0])));

    // ONLY THE SEAM IS WRONG, so only the seam is recomputed. The first
    // pass above is the ordinary global assignment - every residue more
    // than a DSSP neighbourhood from a closure already has its final answer
    // there, with the full structure for context. The extra passes exist to
    // give the residues AT the closure a view in which the break is
    // somewhere else, and they run on the ring alone: a ring is a closed
    // sub-chain, so rotating it needs none of the rest of the file. An
    // earlier version rotated and re-assigned the whole structure per pass,
    // which cost 7x on a 2000-residue complex holding one 30-residue ring.
    //
    // The trade is that a ring-local pass cannot see a bridge to another
    // chain. That only reaches residues near the closure, where its result
    // is used at all - and when the ring IS the structure, which is the
    // usual case for a cyclic peptide, there is nothing to lose.
    for (const [lo, hi] of rings) {
        const span = hi - lo + 1;
        if (span < 5) continue;
        // Does this ring's own pass see everything pass 0 saw? Only then is
        // a coil it reports evidence rather than an absence of evidence.
        const ringIsWhole = (span === n);
        // Enough rotations that every residue gets one where the break is a
        // full neighbourhood away. Cost is passes * span, independent of
        // how big the rest of the structure is, so this can be generous.
        const passes = Math.max(2, Math.min(8, span));
        // margin from pass 0's break, which sits between hi and lo
        const margin = new Int32Array(span);
        for (let q = 0; q < span; q++) margin[q] = Math.min(q, span - 1 - q);
        const sub = Object.assign({}, opts || {});
        delete sub.rings;
        for (let pass = 1; pass < passes; pass++) {
            const shift = Math.round((pass * span) / passes) % span;
            if (!shift) continue;
            const pc = new Array(span);
            const pt = positionTypes ? new Array(span) : null;
            const pn = names ? new Array(span) : null;
            const back = new Int32Array(span);      // local -> global
            for (let q = 0; q < span; q++) {
                const g = lo + ((q + shift) % span);
                back[q] = g;
                pc[q] = coords[g];
                if (pt) pt[q] = positionTypes[g];
                if (pn) pn[q] = names[g];
            }
            if (pn) sub.names = pn; else delete sub.names;
            const res = assignSecondaryOpen(pc, span, pt, sub);
            for (let q = 0; q < span; q++) {
                const m = Math.min(q, span - 1 - q);
                const g = back[q];
                if (m <= margin[g - lo]) continue;
                // 🔴 A ROTATION MAY ADD STRUCTURE, NEVER TAKE IT AWAY.
                //
                // An artificial break DESTROYS evidence - it cuts the i to
                // i+4 bonds of a helix and the continuity a ladder is read
                // along - so a rotation that finds MORE has found what the
                // old seam hid, and that is the whole point of rotating.
                // A rotation that finds LESS has not disproved anything: it
                // ran on the ring's residues ALONE, so it cannot see a bond
                // to any other chain, and pass 0 could.
                //
                // That asymmetry was the bug. `ladders` was already a union
                // across passes; `sec` was an overwrite, so a context-free
                // pass beat a fully-informed one wherever its margin was
                // larger - which on a SHORT ring is nearly everywhere.
                // Measured on a 14-residue cyclic peptide bound to GABARAP:
                // two clean five-residue strands, CEEEEECCEEEEEC, came back
                // as CEECEECCEECCEC the moment the ring was closed. The
                // strands are to the PARTNER, which the ring pass cannot
                // see. Reported as the SS getting worse when Cyclic is
                // ticked.
                //
                // The margin is left alone on a refusal, so a later pass
                // that does find structure there can still take it.
                //
                // ...AND THE REFUSAL IS ONLY RIGHT WHEN THE PASS IS LESS
                // INFORMED. When the ring IS the whole structure - which is
                // the ordinary case for a cyclic peptide on its own - the
                // rotated pass sees exactly what pass 0 saw, so a coil it
                // reports is a real finding and refusing it throws away the
                // correction the rotation exists to make. Measured on
                // tests/cyclic_bench.js: refusing unconditionally costs
                // 1.1 points of seam Q3 across 24 isolated rings, and
                // allowing it there keeps 87.0% while the GABARAP peptide
                // above stays whole.
                if (!ringIsWhole && sec[g] !== 'C' && res.sec[q] === 'C') continue;
                margin[g - lo] = m;
                sec[g] = res.sec[q];
            }
            for (const pair of (res.ladders || [])) {
                const a = back[pair[0]];
                const b = back[pair[1]];
                const key = a < b ? a * n + b : b * n + a;
                if (!seenLad.has(key)) { seenLad.add(key); ladders.push([a, b]); }
            }
        }
    }
    return { sec, ladders };
}

/**
 * A SPATIAL-GRID CELL AS ONE NUMBER, NOT AS A STRING.
 *
 * Both neighbour searches here - the hydrogen bonds in assignSecondaryOpen and
 * the base pairing in the nucleic pass - bin residues into cells and then read
 * the twenty-seven cells around each one. Keyed by a template literal, that is
 * twenty-seven string allocations and twenty-seven string hashes PER RESIDUE,
 * every frame. Measured on _traj_1tim.pdb, 494 residues: the hydrogen-bond
 * pass was 2.0-2.6 ms of a 2.3-3.0 ms assignment, and the assignment is 2.4 ms
 * of an 11.5 ms unpinned step.
 *
 * 🔴 A BIJECTION, NOT A HASH. Seventeen bits an axis is 131,072 cells, and a
 * cell is several Angstrom across, so that is hundreds of thousands of Angstrom
 * in each direction; the offset carries negative coordinates. The largest key
 * is about 2.25e15, inside the 2^53 a double holds exactly - so two different
 * cells cannot share a key and there are no collisions to reason about.
 *
 * ONE FUNCTION FOR BOTH SEARCHES. They had a `bkey` each, identical but for the
 * cell size, and this file has paid for hand-copied pairs often enough.
 */
const CELL_KEY_OFF = 65536;
const CELL_KEY_SPAN = 131072;
const cellKey = (bx, by, bz) => ((((bx + CELL_KEY_OFF) * CELL_KEY_SPAN)
    + (by + CELL_KEY_OFF)) * CELL_KEY_SPAN) + (bz + CELL_KEY_OFF);

let _ssCap = 0;
let _ssBb = null;
let _ssH = null;
let _ssHasH = null;
let _ssPhiH = null;
let _ssPhiE = null;
let _ssHelix = null;
let _ssStrand = null;
let _ssCellOf = null;
let _ssCandStamp = null;
let _ssCandList = null;
let _ssHbHead = null;
let _ssHbInHead = null;
let _ssItems = null;
let _ssGridCap = 0;
let _ssCounts = null;
let _ssFill = null;
let _ssEdgeCap = 8192;
let _ssHbTo = new Int32Array(8192);
let _ssHbNext = new Int32Array(8192);
let _ssHbInTo = new Int32Array(8192);
let _ssHbInNext = new Int32Array(8192);

function _ssEnsureN(n) {
    if (n <= _ssCap) return;
    const cap = Math.max(256, n);
    _ssCap = cap;
    _ssBb = new Float64Array(cap * 9);
    _ssH = new Float64Array(cap * 3);
    _ssHasH = new Uint8Array(cap);
    _ssPhiH = new Int8Array(cap);
    _ssPhiE = new Int8Array(cap);
    _ssHelix = new Uint8Array(cap);
    _ssStrand = new Uint8Array(cap);
    _ssCellOf = new Int32Array(cap);
    _ssCandStamp = new Int32Array(cap);
    _ssCandList = new Int32Array(cap);
    _ssHbHead = new Int32Array(cap);
    _ssHbInHead = new Int32Array(cap);
    _ssItems = new Int32Array(cap);
}

function _ssEnsureGrid(need) {
    if (need <= _ssGridCap) return;
    const cap = Math.max(1024, need);
    _ssGridCap = cap;
    _ssCounts = new Int32Array(cap);
    _ssFill = new Int32Array(cap);
}

function _ssGrowEdges() {
    const nc = _ssEdgeCap * 2;
    const a = new Int32Array(nc); a.set(_ssHbTo); _ssHbTo = a;
    const b = new Int32Array(nc); b.set(_ssHbNext); _ssHbNext = b;
    const c = new Int32Array(nc); c.set(_ssHbInTo); _ssHbInTo = c;
    const d = new Int32Array(nc); d.set(_ssHbInNext); _ssHbInNext = d;
    _ssEdgeCap = nc;
}

function _ssHasBb(bb, i, k) {
    const o = i * 9 + k;
    return bb[o] !== 0 || bb[o + 1] !== 0 || bb[o + 2] !== 0;
}

function _ssDihedral(
    p0x, p0y, p0z, p1x, p1y, p1z,
    p2x, p2y, p2z, p3x, p3y, p3z
) {
    const b0x = p1x - p0x, b0y = p1y - p0y, b0z = p1z - p0z;
    const b1x = p2x - p1x, b1y = p2y - p1y, b1z = p2z - p1z;
    const b2x = p3x - p2x, b2y = p3y - p2y, b2z = p3z - p2z;
    let n1x = b0y * b1z - b0z * b1y;
    let n1y = b0z * b1x - b0x * b1z;
    let n1z = b0x * b1y - b0y * b1x;
    let n2x = b1y * b2z - b1z * b2y;
    let n2y = b1z * b2x - b1x * b2z;
    let n2z = b1x * b2y - b1y * b2x;
    const l1 = Math.sqrt(n1x * n1x + n1y * n1y + n1z * n1z);
    const l2 = Math.sqrt(n2x * n2x + n2y * n2y + n2z * n2z);
    if (l1 < 1e-9 || l2 < 1e-9) return NaN;
    n1x /= l1; n1y /= l1; n1z /= l1;
    n2x /= l2; n2y /= l2; n2z /= l2;
    const bl = Math.sqrt(b1x * b1x + b1y * b1y + b1z * b1z);
    if (bl < 1e-9) return NaN;
    const invBl = 1 / bl;
    const ubz = b1z * invBl, uby = b1y * invBl, ubx = b1x * invBl;
    const mx = n1y * ubz - n1z * uby;
    const my = n1z * ubx - n1x * ubz;
    const mz = n1x * uby - n1y * ubx;
    return -Math.atan2(mx * n2x + my * n2y + mz * n2z, n1x * n2x + n1y * n2y + n1z * n2z) * 180 / Math.PI;
}

function _ssPredictBackbone(coords, n, positionTypes, links, loP, hiP, bb, mirrored) {
    bb.fill(0, 0, n * 9);
    const start = loP > 1 ? loP : 1;
    const end = hiP < n - 3 ? hiP : n - 3;
    for (let i = start; i <= end; i++) {
        if (positionTypes && positionTypes[i] !== 'P') continue;
        if (links) {
            const lk = links[i];
            if (lk === undefined || links[i - 1] !== lk || links[i + 1] !== lk || links[i + 2] !== lk) continue;
        }
        const p0 = coords[i - 1], p1 = coords[i], p2 = coords[i + 1], p3 = coords[i + 2];
        const ex = p2.x - p1.x, ey = p2.y - p1.y, ez = p2.z - p1.z;
        const ul = Math.sqrt(ex * ex + ey * ey + ez * ez);
        if (ul < CO_BOND_MIN || ul > CO_BOND_MAX) continue;
        const ux = ex / ul, uy = ey / ul, uz = ez / ul;
        const bx0 = p0.x - p1.x, by0 = p0.y - p1.y, bz0 = p0.z - p1.z;
        let wx = uy * bz0 - uz * by0;
        let wy = uz * bx0 - ux * bz0;
        let wz = ux * by0 - uy * bx0;
        const wl = Math.sqrt(wx * wx + wy * wy + wz * wz);
        if (wl < 1e-6) continue;
        wx /= wl; wy /= wl; wz /= wl;
        const vx = wy * uz - wz * uy;
        const vy = wz * ux - wx * uz;
        const vz = wx * uy - wy * ux;

        const dx13 = p2.x - p0.x, dy13 = p2.y - p0.y, dz13 = p2.z - p0.z;
        const r13 = Math.sqrt(dx13 * dx13 + dy13 * dy13 + dz13 * dz13);
        const ax = -bx0, ay = -by0, az = -bz0;
        const cx = p3.x - p2.x, cy = p3.y - p2.y, cz = p3.z - p2.z;
        const nx = ay * ez - az * ey;
        const ny = az * ex - ax * ez;
        const nz = ax * ey - ay * ex;
        const dx14 = p3.x - p0.x, dy14 = p3.y - p0.y, dz14 = p3.z - p0.z;
        const m = (mirrored && mirrored(i)) ? -1 : 1;
        const r14 = Math.sqrt(dx14 * dx14 + dy14 * dy14 + dz14 * dz14)
            * chiralSign(nx, ny, nz, cx, cy, cz) * m;
        let b13 = (r13 - 4.6) * (1 / 0.4) | 0;
        b13 = b13 < 0 ? 0 : (b13 > PEP_NB13 - 1 ? PEP_NB13 - 1 : b13);
        let b14 = (r14 + 11) * (1 / 0.9) | 0;
        b14 = b14 < 0 ? 0 : (b14 > PEP_NB14 - 1 ? PEP_NB14 - 1 : b14);
        const t = (b13 * PEP_NB14 + b14) * 6;
        const cw = m * PEPTIDE_TABLE[t + 2];
        const nw = m * PEPTIDE_TABLE[t + 5];
        const ccx = p1.x + ux * PEPTIDE_TABLE[t] + vx * PEPTIDE_TABLE[t + 1] + wx * cw;
        const ccy = p1.y + uy * PEPTIDE_TABLE[t] + vy * PEPTIDE_TABLE[t + 1] + wy * cw;
        const ccz = p1.z + uz * PEPTIDE_TABLE[t] + vz * PEPTIDE_TABLE[t + 1] + wz * cw;
        const nnx = p1.x + ux * PEPTIDE_TABLE[t + 3] + vx * PEPTIDE_TABLE[t + 4] + wx * nw;
        const nny = p1.y + uy * PEPTIDE_TABLE[t + 3] + vy * PEPTIDE_TABLE[t + 4] + wy * nw;
        const nnz = p1.z + uz * PEPTIDE_TABLE[t + 3] + vz * PEPTIDE_TABLE[t + 4] + wz * nw;
        const a1x = p1.x - ccx, a1y = p1.y - ccy, a1z = p1.z - ccz;
        const a2x = nnx - ccx, a2y = nny - ccy, a2z = nnz - ccz;
        const l1 = Math.sqrt(a1x * a1x + a1y * a1y + a1z * a1z);
        const l2 = Math.sqrt(a2x * a2x + a2y * a2y + a2z * a2z);
        if (l1 < 1e-6 || l2 < 1e-6) continue;
        let bx = a1x / l1 + a2x / l2, by = a1y / l1 + a2y / l2, bz = a1z / l1 + a2z / l2;
        const bl = Math.sqrt(bx * bx + by * by + bz * bz);
        if (bl < 1e-6) continue;
        bx /= bl; by /= bl; bz /= bl;
        const o = i * 9;
        bb[o] = ccx; bb[o + 1] = ccy; bb[o + 2] = ccz;
        bb[o + 3] = ccx - bx * PEP_CO_LENGTH;
        bb[o + 4] = ccy - by * PEP_CO_LENGTH;
        bb[o + 5] = ccz - bz * PEP_CO_LENGTH;
        const q = (i + 1) * 9;
        bb[q + 6] = nnx; bb[q + 7] = nny; bb[q + 8] = nnz;
    }
}

function _ssComputeHAndPhiPsi(coords, n, positionTypes, links, bb, mirrored, loP, hiP, H, hasH, phiH, phiE) {
    hasH.fill(0, 0, n);
    phiH.fill(0, 0, n);
    phiE.fill(0, 0, n);
    const startH = loP > 1 ? loP : 1;
    for (let i = startH; i <= hiP; i++) {
        if (positionTypes && positionTypes[i] !== 'P') continue;
        if (!_ssHasBb(bb, i, 6) || !_ssHasBb(bb, i - 1, 0)) continue;
        if (links && (links[i] === undefined || links[i] !== links[i - 1])) continue;
        const o = i * 9, pc = (i - 1) * 9;
        const ax = bb[o + 6] - bb[pc], ay = bb[o + 7] - bb[pc + 1], az = bb[o + 8] - bb[pc + 2];
        const p = coords[i];
        const cx = bb[o + 6] - p.x, cy = bb[o + 7] - p.y, cz = bb[o + 8] - p.z;
        const la = Math.sqrt(ax * ax + ay * ay + az * az);
        const lc = Math.sqrt(cx * cx + cy * cy + cz * cz);
        if (la < 1e-6 || lc < 1e-6) continue;
        const hx = ax / la + cx / lc, hy = ay / la + cy / lc, hz = az / la + cz / lc;
        const lh = Math.sqrt(hx * hx + hy * hy + hz * hz);
        if (lh < 1e-6) continue;
        const q = i * 3;
        H[q] = bb[o + 6] + hx / lh * HB_NH_LENGTH;
        H[q + 1] = bb[o + 7] + hy / lh * HB_NH_LENGTH;
        H[q + 2] = bb[o + 8] + hz / lh * HB_NH_LENGTH;
        hasH[i] = 1;
    }
    const hB = SS_PHI_PSI.H, eB = SS_PHI_PSI.E;
    const endPhi = hiP < n - 2 ? hiP : n - 2;
    for (let i = startH; i <= endPhi; i++) {
        if (positionTypes && positionTypes[i] !== 'P') continue;
        const o = i * 9, prev = (i - 1) * 9, next = (i + 1) * 9;
        if (!_ssHasBb(bb, i - 1, 0) || !_ssHasBb(bb, i, 6) || !_ssHasBb(bb, i, 0) || !_ssHasBb(bb, i + 1, 6)) continue;
        if (links) {
            const lk = links[i];
            if (lk === undefined || links[i - 1] !== lk || links[i + 1] !== lk) continue;
        }
        const ca = coords[i];
        const phi = _ssDihedral(
            bb[prev], bb[prev + 1], bb[prev + 2],
            bb[o + 6], bb[o + 7], bb[o + 8],
            ca.x, ca.y, ca.z,
            bb[o], bb[o + 1], bb[o + 2]
        );
        const psi = _ssDihedral(
            bb[o + 6], bb[o + 7], bb[o + 8],
            ca.x, ca.y, ca.z,
            bb[o], bb[o + 1], bb[o + 2],
            bb[next + 6], bb[next + 7], bb[next + 8]
        );
        if (Number.isNaN(phi) || Number.isNaN(psi)) continue;
        const ms = (mirrored && mirrored(i)) ? -1 : 1;
        const mpsi = ms * psi, mphi = ms * phi;
        let dpsi = Math.abs(mpsi - hB.psi); if (dpsi > 180) dpsi = 360 - dpsi;
        let dphi = Math.abs(mphi - hB.phi); if (dphi > 180) dphi = 360 - dphi;
        if (dpsi > hB.psiOut || dphi > hB.phiOut) phiH[i] = -1;
        else if (dpsi < hB.psiIn && dphi < hB.phiIn) phiH[i] = 1;
        dpsi = Math.abs(mpsi - eB.psi); if (dpsi > 180) dpsi = 360 - dpsi;
        dphi = Math.abs(mphi - eB.phi); if (dphi > 180) dphi = 360 - dphi;
        if (dpsi > eB.psiOut || dphi > eB.phiOut) phiE[i] = -1;
        else if (dpsi < eB.psiIn && dphi < eB.phiIn) phiE[i] = 1;
    }
}

function _ssFindHBonds(
    coords, n, positionTypes, groups, bb, H, hasH, cutoff,
    loP, hiP, mnx, mny, mnz, mxx, mxy, mxz, nProt
) {
    _ssHbHead.fill(-1, 0, n);
    _ssHbInHead.fill(-1, 0, n);
    let edgeCount = 0;
    const inv = 1 / HB_SEARCH;
    const nx = Math.max(1, Math.floor((mxx - mnx) * inv) + 1);
    const ny = Math.max(1, Math.floor((mxy - mny) * inv) + 1);
    const nz = Math.max(1, Math.floor((mxz - mnz) * inv) + 1);
    const nCell = nx * ny * nz;
    _ssEnsureGrid(nCell + 1);
    const cellOf = _ssCellOf;
    cellOf.fill(-1, 0, n);
    const counts = _ssCounts;
    counts.fill(0, 0, nCell + 1);
    for (let i = loP; i <= hiP; i++) {
        if (positionTypes && positionTypes[i] !== 'P') continue;
        const p = coords[i];
        const ix = Math.min(nx - 1, (p.x - mnx) * inv | 0);
        const iy = Math.min(ny - 1, (p.y - mny) * inv | 0);
        const iz = Math.min(nz - 1, (p.z - mnz) * inv | 0);
        const c = ix + nx * (iy + ny * iz);
        cellOf[i] = c;
        counts[c + 1] += 1;
    }
    for (let c = 0; c < nCell; c++) counts[c + 1] += counts[c];
    const fill = _ssFill;
    fill.set(counts.subarray(0, nCell));
    const items = _ssItems;
    for (let i = loP; i <= hiP; i++) {
        const c = cellOf[i];
        if (c >= 0) { items[fill[c]] = i; fill[c] += 1; }
    }
    const spanHb = (typeof window !== 'undefined') ? _DBG.hbSpan : null;
    const nxy = nx * ny;
    for (let i = loP; i <= hiP; i++) {
        const c = cellOf[i];
        if (c < 0 || !_ssHasBb(bb, i, 0) || !_ssHasBb(bb, i, 3)) continue;
        const bz = (c / nxy) | 0;
        const rem = c - bz * nxy;
        const by = (rem / nx) | 0;
        const bx = rem - by * nx;
        const p = spanHb ? coords[i] : null;
        const o = i * 9;
        const ocx = bb[o], ocy = bb[o + 1], ocz = bb[o + 2];
        const oox = bb[o + 3], ooy = bb[o + 4], ooz = bb[o + 5];
        const z0 = bz > 0 ? bz - 1 : 0;
        const z1 = bz + 1 < nz ? bz + 1 : nz - 1;
        const y0 = by > 0 ? by - 1 : 0;
        const y1 = by + 1 < ny ? by + 1 : ny - 1;
        const x0 = bx > 0 ? bx - 1 : 0;
        const x1 = bx + 1 < nx ? bx + 1 : nx - 1;
        for (let cz = z0; cz <= z1; cz++) {
            for (let cy = y0; cy <= y1; cy++) {
                const rowBase = nx * (cy + ny * cz);
                const from = counts[rowBase + x0];
                const to = counts[rowBase + x1 + 1];
                for (let q = from; q < to; q++) {
                    const j = items[q];
                    const d = i - j;
                    if (d < 3 && d > -3) continue;
                    if (!hasH[j]) continue;
                    if (groups && groups[i] !== groups[j]) continue;
                    const jo = j * 9;
                    const jnx = bb[jo + 6], jny = bb[jo + 7], jnz = bb[jo + 8];
                    const ox = oox - jnx, oy = ooy - jny, oz = ooz - jnz;
                    const dON2 = ox * ox + oy * oy + oz * oz;
                    if (dON2 > 30.25) continue;
                    const dON = Math.sqrt(dON2);
                    const hq = j * 3;
                    const hjx = H[hq], hjy = H[hq + 1], hjz = H[hq + 2];
                    const dx1 = ocx - hjx, dy1 = ocy - hjy, dz1 = ocz - hjz;
                    const dCH = Math.sqrt(dx1 * dx1 + dy1 * dy1 + dz1 * dz1);
                    const dx2 = oox - hjx, dy2 = ooy - hjy, dz2 = ooz - hjz;
                    const dOH = Math.sqrt(dx2 * dx2 + dy2 * dy2 + dz2 * dz2);
                    const dx3 = ocx - jnx, dy3 = ocy - jny, dz3 = ocz - jnz;
                    const dCN = Math.sqrt(dx3 * dx3 + dy3 * dy3 + dz3 * dz3);
                    if (dON < 0.5 || dCH < 0.5 || dOH < 0.5 || dCN < 0.5) continue;
                    const e = HB_COUPLING * (1 / dON + 1 / dCH - 1 / dOH - 1 / dCN);
                    if (e < cutoff) {
                        if (edgeCount >= _ssEdgeCap) _ssGrowEdges();
                        const eid = edgeCount++;
                        _ssHbTo[eid] = j;
                        _ssHbNext[eid] = _ssHbHead[i];
                        _ssHbHead[i] = eid;
                        _ssHbInTo[eid] = i;
                        _ssHbInNext[eid] = _ssHbInHead[j];
                        _ssHbInHead[j] = eid;
                        if (spanHb) {
                            const pj = coords[j];
                            const dpx = p.x - pj.x, dpy = p.y - pj.y, dpz = p.z - pj.z;
                            const dd = Math.sqrt(dpx * dpx + dpy * dpy + dpz * dpz);
                            if (dd > spanHb.max) spanHb.max = dd;
                        }
                    }
                }
            }
        }
    }
    return edgeCount;
}

function _ssBonded(i, j, n) {
    if (i < 0 || j < 0 || i >= n || j >= n) return false;
    for (let e = _ssHbHead[i]; e >= 0; e = _ssHbNext[e]) {
        if (_ssHbTo[e] === j) return true;
    }
    return false;
}

function _ssAssignHelices(n, loP, hiP, phiH, helix) {
    helix.fill(0, 0, n);
    const startI = loP > 1 ? loP : 1;
    for (let ti = 0; ti < 3; ti++) {
        const turn = ti === 0 ? 4 : (ti === 1 ? 3 : 5);
        const endI = hiP < n - 1 - turn ? hiP : n - 1 - turn;
        for (let i = startI; i <= endI; i++) {
            if (phiH[i] === -1 || _ssHbHead[i - 1] < 0 || _ssHbHead[i] < 0) continue;
            if (!_ssBonded(i - 1, i - 1 + turn, n) || !_ssBonded(i, i + turn, n)) continue;
            if (turn !== 4) {
                let clash = false;
                const lim = i + turn < n ? i + turn : n;
                for (let k = i; k < lim; k++) {
                    if (helix[k] === 1) { clash = true; break; }
                }
                if (clash) continue;
            }
            const lim = i + turn < n ? i + turn : n;
            for (let k = i; k < lim; k++) helix[k] = 1;
        }
    }
}

function _ssExtendLadder(
    coords, n, positionTypes, helix, strand, phiE, seen, ladders,
    extendGate, maxSteps, i0, j0, di, dj
) {
    let a = i0 + di, b = j0 + dj;
    for (let step = 0; step < maxSteps; step++) {
        if (a < 0 || a >= n || b < 0 || b >= n) return;
        if (positionTypes && (positionTypes[a] !== 'P' || positionTypes[b] !== 'P')) return;
        if (helix[a] || helix[b]) return;
        if (Math.abs(a - b) < 3) return;
        const pa = coords[a], pb = coords[b];
        const d = len3(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z);
        if (d < LADDER_CA_MIN || d > LADDER_CA_MAX) return;
        if (extendGate === 'support') {
            if (phiE[a] !== 1 || phiE[b] !== 1) return;
        } else if (phiE[a] === -1 || phiE[b] === -1) {
            return;
        }
        if (!strand[a] || !strand[b]) {
            strand[a] = 1; strand[b] = 1;
            const loK = a < b ? a : b, hiK = a < b ? b : a;
            const k = loK * n + hiK;
            if (!seen.has(k)) { seen.add(k); ladders.push([a, b]); }
        }
        a += di; b += dj;
    }
}

function _ssFindBridgesAndExtend(coords, n, positionTypes, phiE, helix, strand, ladders, extendSteps, extendGate, loP, hiP) {
    strand.fill(0, 0, n);
    const seen = new Set();
    const candStamp = _ssCandStamp;
    candStamp.fill(0, 0, n);
    const candList = _ssCandList;
    const startB = loP > 1 ? loP : 1;
    const endB = hiP < n - 2 ? hiP : n - 2;
    for (let i = startB; i <= endB; i++) {
        if (phiE[i] === -1) continue;
        if (positionTypes && positionTypes[i] !== 'P') continue;
        let candLen = 0;
        for (let d = -1; d <= 1; d++) {
            const u = i + d;
            if (u < 0 || u >= n) continue;
            for (let ed = _ssHbHead[u]; ed >= 0; ed = _ssHbNext[ed]) {
                const j = _ssHbTo[ed];
                for (let e = -1; e <= 1; e++) {
                    const je = j + e;
                    if (je > i + 2 && je < n - 1 && candStamp[je] !== i) {
                        candStamp[je] = i;
                        candList[candLen++] = je;
                    }
                }
            }
            for (let ed = _ssHbInHead[u]; ed >= 0; ed = _ssHbInNext[ed]) {
                const j = _ssHbInTo[ed];
                for (let e = -1; e <= 1; e++) {
                    const je = j + e;
                    if (je > i + 2 && je < n - 1 && candStamp[je] !== i) {
                        candStamp[je] = i;
                        candList[candLen++] = je;
                    }
                }
            }
        }
        for (let c = 0; c < candLen; c++) {
            const j = candList[c];
            if (phiE[j] === -1) continue;
            if (positionTypes && positionTypes[j] !== 'P') continue;
            const parallel = (_ssBonded(i - 1, j, n) && _ssBonded(j, i + 1, n))
                || (_ssBonded(j - 1, i, n) && _ssBonded(i, j + 1, n));
            const anti = (_ssBonded(i, j, n) && _ssBonded(j, i, n))
                || (_ssBonded(i - 1, j + 1, n) && _ssBonded(j - 1, i + 1, n));
            if (!parallel && !anti) continue;
            strand[i] = 1; strand[j] = 1;
            const k = i * n + j;
            if (!seen.has(k)) { seen.add(k); ladders.push([i, j]); }
        }
    }
    if (extendSteps > 0) {
        const nInit = ladders.length;
        for (let li = 0; li < nInit; li++) {
            const pair = ladders[li];
            const i = pair[0], j = pair[1];
            _ssExtendLadder(coords, n, positionTypes, helix, strand, phiE, seen, ladders, extendGate, extendSteps, i, j, 1, 1);
            _ssExtendLadder(coords, n, positionTypes, helix, strand, phiE, seen, ladders, extendGate, extendSteps, i, j, -1, -1);
            _ssExtendLadder(coords, n, positionTypes, helix, strand, phiE, seen, ladders, extendGate, extendSteps, i, j, 1, -1);
            _ssExtendLadder(coords, n, positionTypes, helix, strand, phiE, seen, ladders, extendGate, extendSteps, i, j, -1, 1);
        }
    }
}

function assignSecondaryOpen(coords, n, positionTypes, opts) {
    const cutoff = (opts && opts.hbCutoff !== undefined) ? opts.hbCutoff : HB_ENERGY_CUTOFF;
    const groups = (opts && opts.groups) || null;
    const links = (opts && opts.links) || groups || null;
    const LADDER_EXTEND = (opts && opts.extendLadder !== undefined) ? opts.extendLadder : LADDER_EXTEND_DEFAULT;
    const extendGate = (opts && opts.extendGate) || LADDER_EXTEND_GATE;
    const mirrored = mirroredOf(opts && opts.names);
    const sec = new Array(n).fill('C');
    const ladders = [];
    if (n < 5) return { sec, ladders };

    let mnx = Infinity, mny = Infinity, mnz = Infinity;
    let mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
    let nProt = 0;
    let loP = n, hiP = -1;
    if (!positionTypes) {
        nProt = n;
        loP = 0;
        hiP = n - 1;
        for (let i = 0; i < n; i++) {
            const p = coords[i];
            if (p.x < mnx) mnx = p.x; if (p.x > mxx) mxx = p.x;
            if (p.y < mny) mny = p.y; if (p.y > mxy) mxy = p.y;
            if (p.z < mnz) mnz = p.z; if (p.z > mxz) mxz = p.z;
        }
    } else {
        for (let i = 0; i < n; i++) {
            if (positionTypes[i] !== 'P') continue;
            const p = coords[i];
            if (p.x < mnx) mnx = p.x; if (p.x > mxx) mxx = p.x;
            if (p.y < mny) mny = p.y; if (p.y > mxy) mxy = p.y;
            if (p.z < mnz) mnz = p.z; if (p.z > mxz) mxz = p.z;
            if (i < loP) loP = i;
            hiP = i;
            nProt += 1;
        }
    }
    if (nProt === 0) return { sec, ladders };

    _ssEnsureN(n);
    const bb = _ssBb;
    const H = _ssH;
    const hasH = _ssHasH;
    const phiH = _ssPhiH;
    const phiE = _ssPhiE;
    const helix = _ssHelix;
    const strand = _ssStrand;

    _ssPredictBackbone(coords, n, positionTypes, links, loP, hiP, bb, mirrored);
    _ssComputeHAndPhiPsi(coords, n, positionTypes, links, bb, mirrored, loP, hiP, H, hasH, phiH, phiE);
    _ssFindHBonds(coords, n, positionTypes, groups, bb, H, hasH, cutoff, loP, hiP, mnx, mny, mnz, mxx, mxy, mxz, nProt);
    _ssAssignHelices(n, loP, hiP, phiH, helix);
    _ssFindBridgesAndExtend(coords, n, positionTypes, phiE, helix, strand, ladders, LADDER_EXTEND, extendGate, loP, hiP);
    for (let i = loP; i <= hiP; i++) {
        if (positionTypes && positionTypes[i] !== 'P') continue;
        sec[i] = strand[i] ? 'E' : (helix[i] ? 'H' : 'C');
    }
    dropShortStrands(sec);
    return { sec, ladders };
}

/**
 * AN ISOLATED BRIDGE IS NOT A STRAND. A single residue can satisfy the bridge
 * test on its own, and that came straight through as a one-residue 'E' - which
 * draws as a lone arrowhead stub sitting in the middle of a loop (1TIM had
 * three such runs). DSSP calls this a bridge rather than a strand and cartoons
 * render it as loop; the superseded C-alpha pipeline dropped them too, via this
 * same SS.minStrand, but that guard was never carried over here.
 *
 * Helices need no equivalent: the helix test already requires several
 * consecutive residues, and 1TIM's shortest H run is 3.
 *
 * Runs are taken over consecutive indices. A run that spanned a chain break
 * would only measure LONGER and so fail to be dropped - it cannot wrongly
 * delete a real strand.
 *
 * 🔴 AND IT IS ASKED OF EVERY ANSWER, NOT ONLY OF OUR OWN. `assignSecondary`
 * applied this to what it had just computed, and a letter that arrives
 * AFTERWARDS - set_sse, a session, a file's own SHEET records - reached the
 * cartoon without it. A strand is drawn over the INTERVALS between consecutive
 * 'E' residues, so a lone one has no interval to be drawn in; what it got was
 * the strand's WIDTH, which is keyed per residue, and the ribbon bulged to full
 * sheet width around a single point with the head sitting nowhere. `applySse`
 * is the funnel every one of those passes through, and it is the same funnel
 * the COLOURS read, so the two cannot disagree about it.
 *
 * ONE COPY, because SS.minStrand is a setting: written out twice, raising it
 * to 3 would drop two-residue strands from our own assignment and keep them
 * from an override.
 */
const dropShortStrands = (sec) => {
    for (let i = 0; i < sec.length; i++) {
        if (sec[i] !== 'E') continue;
        let hi = i;
        while (hi + 1 < sec.length && sec[hi + 1] === 'E') hi++;
        if (hi - i + 1 < SS.minStrand) {
            for (let k = i; k <= hi; k++) sec[k] = 'C';
        }
        i = hi;
    }
    return sec;
};

/**
 * Side vectors for every strand residue, as coefficients in that residue's
 * local frame.
 *
 * This is a port of PyMOL's cartoon frame construction (layer2/
 * RepCartoon.cpp), which is what a well-drawn sheet is built on. The four
 * steps, the first three PyMOL's:
 *
 *  1. ORIENTATION VECTOR. The peptide plane normal, cross(N-C, N-O), is the
 *     ribbon normal - measured against the local sheet plane over 40 native
 *     chains, 19 deg median. Consecutive residues in a strand have it
 *     pointing opposite ways (that alternation IS the pleat), so every other
 *     one is inverted: PyMOL's `parity`, toggled per sheet residue and reset
 *     at any non-sheet residue.
 *  2. FLATTEN SHEETS (cartoon_flat_sheets, cartoon_flat_cycles = 4). Per
 *     contiguous strand, four cycles of: 3-point average of the positions,
 *     3-point average of the normals, then re-orthogonalize each normal
 *     against the tangent of the SMOOTHED positions. Averaging both in
 *     lockstep is the part that matters - the normals end up describing the
 *     surface the flattened strand actually lies on. The smoothed positions
 *     stay local to this function; the renderer flattens its own drawing.
 *  3. REFINE NORMALS (cartoon_refine_normals). Walk each strand making the
 *     sign consistent with the predecessor, then soften kinks: where a
 *     normal disagrees with both neighbours (the two dot products,
 *     multiplied, below -0.10) blend it toward their sum.
 *  4. RELAX ACROSS THE LADDERS. The one addition. Paired residues step
 *     toward each other's normal, which is what pulls two strands onto a
 *     common plane rather than merely making each strand smooth. PyMOL has
 *     nothing like it because it never looks across a sheet.
 *
 * -> Float64Array(n * 3), zeros where the residue has no sheet frame.
 */
/**
 * Sheet frames, RING AWARE.
 *
 * buildSheetFramesOpen collects contiguous strand STRETCHES by index, so a
 * strand crossing a head-to-tail closure arrives as two - and a one-residue
 * remnant is dropped outright, leaving that residue with no sheet frame and
 * a face orientation taken from raw curvature instead. Both show at the
 * seam as a twist in the plate.
 *
 * The stretch loops are the tuned part of the sheet pipeline, so rather
 * than teach six of them to wrap, each ring is ROTATED so its break lands
 * on a residue that is not in a strand - then no strand is ever split and
 * the machinery runs unchanged. A cut needs only sec[cut] !== 'E': a strand
 * is split only when the residues either side of the break are both strand.
 * A ring that is strand end to end has no such point and keeps the old
 * behaviour, which is the best available.
 */
function buildSheetFrames(coords, n, sec, positionTypes, ladders, opts) {
    const rings = (opts && opts.rings) || null;
    if (!rings || !rings.length) {
        return buildSheetFramesOpen(coords, n, sec, positionTypes, ladders, opts);
    }
    const perm = new Int32Array(n);      // perm[newIdx] = oldIdx
    const inv = new Int32Array(n);       // inv[oldIdx] = newIdx
    for (let i = 0; i < n; i++) { perm[i] = i; inv[i] = i; }
    let rotated = false;
    for (const [lo, hi] of rings) {
        const span = hi - lo + 1;
        if (span < 3) continue;
        // WHERE TO CUT. Two conditions, and the second is the one that
        // bit: no strand may be SPLIT by the break, and no strand residue
        // may land at either END of the array. buildSheetFramesOpen builds
        // its orientation vectors from predictBackbone, which is linear -
        // it runs i = 1..n-3 and localFrame needs i-1..i+2 - so residues 0,
        // n-2 and n-1 never get a frame at all. Cutting merely off-strand
        // moved the seam strand to exactly those slots, and its residues
        // fell back to curvature-derived sides while their neighbours used
        // the sheet frame. Mixing the two sources mid-strand is a visible
        // twist (1YP8 model 11).
        //
        // So require the residues landing at 0, 1, n-2 and n-1 to be
        // non-strand, i.e. four in a row around the cut, and relax to three
        // then to any non-strand residue when a ring has no such run.
        const nonE = (q) => sec[lo + ((q % span) + span) % span] !== 'E';
        let cut = -1;
        for (const need of [4, 3, 1]) {
            for (let q = 0; q < span; q++) {
                let ok = true;
                // positions n-2, n-1 come from q-2, q-1; 0 and 1 from q, q+1
                for (let d = -2; d < need - 2 && ok; d++) if (!nonE(q + d)) ok = false;
                if (need === 1) ok = nonE(q) && nonE(q - 1) && nonE(q - 2);
                if (ok) { cut = q; break; }
            }
            if (cut >= 0) break;
        }
        if (cut < 0) continue;           // strand end to end: nothing better
        if (cut === 0) continue;         // already clean
        rotated = true;
        for (let q = 0; q < span; q++) {
            const old = lo + ((q + cut) % span);
            perm[lo + q] = old;
            inv[old] = lo + q;
        }
    }
    if (!rotated) {
        return buildSheetFramesOpen(coords, n, sec, positionTypes, ladders, opts);
    }
    const names = (opts && opts.names) || null;
    const pc = new Array(n);
    const ps = new Array(n);
    const pt = positionTypes ? new Array(n) : null;
    const pn = names ? new Array(n) : null;
    for (let k = 0; k < n; k++) {
        pc[k] = coords[perm[k]];
        ps[k] = sec[perm[k]];
        if (pt) pt[k] = positionTypes[perm[k]];
        if (pn) pn[k] = names[perm[k]];
    }
    const pl = (ladders || []).map((pair) => [inv[pair[0]], inv[pair[1]]]);
    const sub = Object.assign({}, opts || {});
    delete sub.rings;
    if (pn) sub.names = pn;
    const res = buildSheetFramesOpen(pc, n, ps, pt, pl, sub);
    // back to the caller's indexing. The coefficients are expressed in each
    // residue's own local frame, which is built from its neighbours - and
    // rotation preserves those, so they carry over unchanged.
    const local = new Float64Array(n * 3);
    const flatLocal = new Float64Array(n * 3);
    const onSheet = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
        const old = perm[k];
        for (let c = 0; c < 3; c++) {
            local[old * 3 + c] = res.local[k * 3 + c];
            flatLocal[old * 3 + c] = res.flatLocal[k * 3 + c];
        }
        onSheet[old] = res.onSheet[k];
    }
    return { local, flatLocal, onSheet };
}

function buildSheetFramesOpen(coords, n, sec, positionTypes, ladders, opts) {
    let hasStrand = false;
    for (let i = 0; i < n; i++) {
        if (sec[i] === 'E' && (!positionTypes || positionTypes[i] === 'P')) { hasStrand = true; break; }
    }
    if (!hasStrand) {
        return {
            local: new Float64Array(n * 3),
            flatLocal: new Float64Array(n * 3),
            onSheet: new Uint8Array(n),
        };
    }
    const flatCycles = (opts && opts.cycles !== undefined) ? opts.cycles : SHEET_FLAT_CYCLES;
    const relaxSweeps = (opts && opts.relax !== undefined) ? opts.relax : SHEET_FRAME_RELAX;
    const alongW = (opts && opts.along !== undefined) ? opts.along : SHEET_ALONG_W;
    const acrossW = (opts && opts.across !== undefined) ? opts.across : SHEET_ACROSS_W;
    const mirrored = mirroredOf(opts && opts.names);
    const at = (i) => coords[i];
    const isStrand = (i) => sec[i] === 'E' && (!positionTypes || positionTypes[i] === 'P');
    const bb = predictBackbone(at, n, isStrand, undefined, mirrored);

    // --- 1. orientation vectors, with PyMOL's parity flip ---
    const nrm = new Array(n).fill(null);
    let parity = 0;
    for (let i = 0; i < n; i++) {
        if (!isStrand(i)) { parity = 0; continue; }
        parity = parity ? 0 : 1;
        const o = i * 9;
        const cx = bb[o], cy = bb[o + 1], cz = bb[o + 2];
        const ox = bb[o + 3], oy = bb[o + 4], oz = bb[o + 5];
        const nx = bb[o + 6], ny = bb[o + 7], nz = bb[o + 8];
        if ((!cx && !cy && !cz) || (!nx && !ny && !nz)) continue;
        let ax = nx - cx, ay = ny - cy, az = nz - cz;      // N <- C
        let bx = nx - ox, by = ny - oy, bz = nz - oz;      // N <- O
        const la = len3(ax, ay, az), lb = len3(bx, by, bz);
        if (la < 1e-6 || lb < 1e-6) continue;
        ax /= la; ay /= la; az /= la;
        bx /= lb; by /= lb; bz /= lb;
        const vx = ay * bz - az * by;
        const vy = az * bx - ax * bz;
        const vz = ax * by - ay * bx;
        const lv = len3(vx, vy, vz);
        if (lv < 1e-6) continue;
        const sgn = parity ? -1 / lv : 1 / lv;
        nrm[i] = [vx * sgn, vy * sgn, vz * sgn];
    }

    // contiguous strand stretches, the unit PyMOL flattens over
    const stretches = [];
    for (let i = 0; i < n; i++) {
        if (!nrm[i]) continue;
        let j = i;
        while (j + 1 < n && nrm[j + 1]) j++;
        if (j > i) stretches.push([i, j]);
        i = j;
    }

    if (!stretches.length) {
        return {
            local: new Float64Array(n * 3),
            flatLocal: new Float64Array(n * 3),
            onSheet: new Uint8Array(n),
        };
    }

    const tanOf = (pv, i, lo, hi) => {
        const a = pv[Math.max(lo, i - 1)], b = pv[Math.min(hi, i + 1)];
        const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
        const l = Math.sqrt(x * x + y * y + z * z);
        return l > 1e-9 ? [x / l, y / l, z / l] : null;
    };
    const orthoNorm = (v, t) => {
        if (!v || !t) return v;
        const d = v[0] * t[0] + v[1] * t[1] + v[2] * t[2];
        const x = v[0] - t[0] * d, y = v[1] - t[1] * d, z = v[2] - t[2] * d;
        const l = Math.sqrt(x * x + y * y + z * z);
        return l > 1e-9 ? [x / l, y / l, z / l] : v;
    };

    // --- 2. flatten sheets: positions and normals together ---
    const pv = new Array(n);
    for (const [lo, hi] of stretches) {
        for (let i = lo; i <= hi; i++) { const p = coords[i]; pv[i] = [p.x, p.y, p.z]; }
        for (let c = 0; c < flatCycles; c++) {
            const tmpP = [], tmpN = [];
            for (let i = lo + 1; i <= hi - 1; i++) {
                tmpP.push([(pv[i - 1][0] + pv[i][0] + pv[i + 1][0]) / 3,
                    (pv[i - 1][1] + pv[i][1] + pv[i + 1][1]) / 3,
                    (pv[i - 1][2] + pv[i][2] + pv[i + 1][2]) / 3]);
                tmpN.push([(nrm[i - 1][0] + nrm[i][0] + nrm[i + 1][0]) / 3,
                    (nrm[i - 1][1] + nrm[i][1] + nrm[i + 1][1]) / 3,
                    (nrm[i - 1][2] + nrm[i][2] + nrm[i + 1][2]) / 3]);
            }
            for (let i = lo + 1; i <= hi - 1; i++) {
                pv[i] = tmpP[i - lo - 1];
                nrm[i] = tmpN[i - lo - 1];
            }
            for (let i = lo + 1; i <= hi - 1; i++) {
                nrm[i] = orthoNorm(nrm[i], tanOf(pv, i, lo, hi));
            }
        }
    }

    // --- 3. refine normals: consistent sign, then soften kinks ---
    for (const [lo, hi] of stretches) {
        for (let i = lo; i <= hi; i++) nrm[i] = orthoNorm(nrm[i], tanOf(pv, i, lo, hi));
        for (let i = lo + 1; i <= hi; i++) {
            const p = nrm[i - 1], v = nrm[i];
            if (p[0] * v[0] + p[1] * v[1] + p[2] * v[2] < 0) nrm[i] = [-v[0], -v[1], -v[2]];
        }
        for (let i = lo + 1; i <= hi - 1; i++) {
            const v = nrm[i], a = nrm[i - 1], b = nrm[i + 1];
            const dp = (v[0] * b[0] + v[1] * b[1] + v[2] * b[2])
                * (v[0] * a[0] + v[1] * a[1] + v[2] * a[2]);
            if (dp >= SHEET_KINK_LIMIT) continue;
            const cand = orthoNorm([a[0] + b[0] + v[0] * 0.001,
                a[1] + b[1] + v[1] * 0.001,
                a[2] + b[2] + v[2] * 0.001], tanOf(pv, i, lo, hi));
            if (!cand) continue;
            const sgn = (v[0] * cand[0] + v[1] * cand[1] + v[2] * cand[2]) < 0 ? -1 : 1;
            let mix = 2 * (SHEET_KINK_LIMIT - dp);
            if (mix > 1) mix = 1;
            const mx = v[0] + (cand[0] * sgn - v[0]) * mix;
            const my = v[1] + (cand[1] * sgn - v[1]) * mix;
            const mz = v[2] + (cand[2] * sgn - v[2]) * mix;
            const ml = len3(mx, my, mz);
            if (ml > 1e-9) nrm[i] = [mx / ml, my / ml, mz / ml];
        }
    }

    const partnerOf = new Map();
    for (const [i, j] of ladders) {
        if (!partnerOf.has(i)) partnerOf.set(i, []);
        partnerOf.get(i).push(j);
        if (!partnerOf.has(j)) partnerOf.set(j, []);
        partnerOf.get(j).push(i);
    }

    // --- 4. THE SHEET SURFACE ITSELF ---
    //
    // Steps 1-3 give each strand a smooth frame of its own, which is as far
    // as PyMOL goes, and it is not far enough: neighbouring strands still
    // sat 19 deg apart, which is what "the sheet is not flat" looks like.
    //
    // A sheet is a surface, so read the frame off the surface. For each
    // strand residue, fit a plane through its own neighbourhood AND the
    // neighbourhoods of the residues it hydrogen bonds to - a patch of the
    // sheet about two rungs wide - and take the normal. Paired residues then
    // agree because they are looking at nearly the same patch of it.
    // Measured over the natives: the fitted normals of two paired residues
    // agree to 4.7 deg, against 19.1 for per-residue peptide normals.
    //
    // Residues with too small a patch (an edge strand's tip, an isolated
    // bridge) keep the frame from steps 1-3.
    const patch = [];
    const fitted = new Array(n).fill(null);
    const flatLocal = new Float64Array(n * 3);
    const onSheet = new Uint8Array(n);
    const fr2 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const [lo, hi] of stretches) {
        for (let i = lo; i <= hi; i++) {
            let count = 0;
            const addWindow = (c) => {
                for (let k = c - SHEET_FIT_WIN; k <= c + SHEET_FIT_WIN; k++) {
                    if (k < 0 || k >= n || sec[k] !== 'E') continue;
                    const p = at(k);
                    if (!patch[count]) patch[count] = [0, 0, 0];
                    patch[count][0] = p.x; patch[count][1] = p.y; patch[count][2] = p.z;
                    count++;
                }
            };
            addWindow(i);
            // the residue's own partners, and those of its neighbours along
            // the strand: without the second the patch is one rung wide and
            // its normal wobbles residue to residue (28 deg between
            // consecutive residues, measured)
            for (let d = -1; d <= 1; d++) {
                const ps = partnerOf.get(i + d);
                if (!ps) continue;
                for (const j of ps) addWindow(j);
            }
            if (count < 4) continue;
            const nr = planeNormal(patch, count);
            if (!nr) continue;
            fitted[i] = nr;
            // ...and where that patch of the sheet actually is. A strand
            // PLEATS: successive C-alphas sit ~0.5 A either side of the
            // sheet. Dropping each residue onto its own patch removes that
            // and nothing else, which is the geometric version of what
            // every cartoon convention does by blurring the strand along
            // its length. Offered as SHEET_PROJECT rather than imposed,
            // since it moves the drawn backbone.
            let cx2 = 0, cy2 = 0, cz2 = 0;
            for (let k = 0; k < count; k++) {
                cx2 += patch[k][0]; cy2 += patch[k][1]; cz2 += patch[k][2];
            }
            cx2 /= count; cy2 /= count; cz2 /= count;
            const p = at(i);
            const d = (p.x - cx2) * nr[0] + (p.y - cy2) * nr[1] + (p.z - cz2) * nr[2];
            if (!localFrame(at, n, i, fr2)) continue;
            const dx = -nr[0] * d, dy = -nr[1] * d, dz = -nr[2] * d;
            const o = i * 3;
            flatLocal[o] = dx * fr2[0] + dy * fr2[1] + dz * fr2[2];
            flatLocal[o + 1] = dx * fr2[3] + dy * fr2[4] + dz * fr2[5];
            flatLocal[o + 2] = dx * fr2[6] + dy * fr2[7] + dz * fr2[8];
            onSheet[i] = 1;
        }
    }
    for (let i = 0; i < n; i++) if (fitted[i]) nrm[i] = fitted[i];
    // the fit has no sign convention of its own; carry one along each strand
    for (const [lo, hi] of stretches) {
        for (let i = lo + 1; i <= hi; i++) {
            const p = nrm[i - 1], v = nrm[i];
            if (!p || !v) continue;
            if (p[0] * v[0] + p[1] * v[1] + p[2] * v[2] < 0) nrm[i] = [-v[0], -v[1], -v[2]];
        }
    }

    // --- 5. joint relaxation: along the strand AND across the rungs ---
    //
    // One Laplacian over a graph whose edges are the backbone within a
    // strand and the hydrogen bonds across it, so smoothing a strand and
    // agreeing with its neighbours happen in the same sweep instead of
    // undoing each other. Signs are aligned per edge, because a normal and
    // its opposite describe the same ribbon.
    for (let sweep = 0; sweep < relaxSweeps; sweep++) {
        const src = nrm.slice();
        for (const [lo, hi] of stretches) {
            for (let i = lo; i <= hi; i++) {
                const v = src[i];
                if (!v) continue;
                let ax = v[0] * SHEET_SELF_W, ay = v[1] * SHEET_SELF_W, az = v[2] * SHEET_SELF_W;
                const add = (uv, w) => {
                    if (!uv) return;
                    const sgn = (v[0] * uv[0] + v[1] * uv[1] + v[2] * uv[2]) < 0 ? -w : w;
                    ax += uv[0] * sgn; ay += uv[1] * sgn; az += uv[2] * sgn;
                };
                if (i > lo) add(src[i - 1], alongW);
                if (i < hi) add(src[i + 1], alongW);
                const ps = partnerOf.get(i);
                if (ps) for (const j of ps) add(src[j], acrossW);
                // NOT orthogonalized against the tangent here: doing that
                // every sweep rotates each residue's normal by its own
                // tangent wobble, which undoes the agreement the sweep just
                // reached (measured: 21 deg partner faces instead of 5).
                // The projection happens once, at the hand-over below.
                const l = len3(ax, ay, az);
                if (l > 1e-9) nrm[i] = [ax / l, ay / l, az / l];
            }
        }
    }

    // The renderer wants the ribbon's WIDTH axis, which is the normal
    // crossed with the tangent; stored as coefficients in the local frame so
    // the draw stage only has to rebuild that frame from rotated coords.
    const local = new Float64Array(n * 3);
    const fr = _frameTmp;
    for (const [lo, hi] of stretches) {
        for (let i = lo; i <= hi; i++) {
            const v = nrm[i];
            // The smoothed tangent - the ribbon is laid along the strand,
            // and the pleat in the raw trace would tilt the frame by that
            // residue's own wobble.
            const t = tanOf(pv, i, lo, hi);
            if (!v || !t || !localFrame(at, n, i, fr)) continue;
            let sx = v[1] * t[2] - v[2] * t[1];
            let sy = v[2] * t[0] - v[0] * t[2];
            let sz = v[0] * t[1] - v[1] * t[0];
            const sl = len3(sx, sy, sz);
            if (sl < 1e-9) continue;
            sx /= sl; sy /= sl; sz /= sl;
            const o = i * 3;
            local[o] = sx * fr[0] + sy * fr[1] + sz * fr[2];
            local[o + 1] = sx * fr[3] + sy * fr[4] + sz * fr[5];
            local[o + 2] = sx * fr[6] + sy * fr[7] + sz * fr[8];
        }
    }
    return { local, flatLocal, onSheet };
}

// ---- STRAND FRAME CONSTRUCTION -----------------------------------------
const SHEET_FLAT_CYCLES = 4;     // PyMOL's cartoon_flat_cycles
const SHEET_KINK_LIMIT = -0.10;  // PyMOL's kink threshold in refine_normals
const SHEET_FIT_WIN = 1;         // residues each side in a sheet patch
// Moving strand residues onto their own sheet plane (the offsets computed
// in buildSheetFrames) is available but OFF: it makes the drawn side vector
// exactly perpendicular to the drawn tangent, but measured over the natives
// it left the ribbon slightly FURTHER from the sheet plane, not closer
// (13.9 -> 15.2 deg), because each residue is projected onto a slightly
// different local plane. renderer.cartoonSheetProject overrides it.
const SHEET_PROJECT = 0;         // how far strands are moved onto their sheet plane
// Joint relaxation over the sheet graph - a residue's own normal, its
// backbone neighbours' and its hydrogen-bonded partners'. Swept in
// tests/sheet_bench.js over 71 native chains: this takes the angle between
// the ribbon faces of two paired residues from 38.9 deg (C-alpha curvature
// frames) to 21.2, and the roll between consecutive residues in a strand
// from 19.6 to 10.4. The remaining 21 deg is not error - it is what the
// constraint "each ribbon's face is perpendicular to its own strand" costs
// in a twisted sheet, and the same measurement on the sheets themselves
// gives 20.0.
const SHEET_FRAME_RELAX = 4;     // sweeps
const SHEET_SELF_W = 1;
const SHEET_ALONG_W = 1;
const SHEET_ACROSS_W = 1;

return {
    CO_BOND_MAX, CO_BOND_MIN, NA_PURINES, NUCLEIC_STEP_MAX, NUCLEIC_STEP_MIN,
    SHEET_FLAT_CYCLES, SHEET_PROJECT, SHEET_SMOOTH,
    assignSecondary, assignSecondaryOpen, buildSheetFrames, cellKey,
    dropShortStrands, linksOf, localFrame, predictBackbone,
    predictBaseFrames, ringsOf, smoothNucleicTrace,
};
}

window.py2dmolCartoonSS = createCartoonSS;
})();
