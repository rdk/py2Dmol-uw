// ============================================================================
// src/core/debug.js
// -----------------
// Single structured debug/probe namespace (`window.__py2dmolDebug`) plus a
// centralized compatibility alias bridge for legacy `window.__*` probe keys
// read by tests/ and py2Dmol_bench/.
// ============================================================================
(function () {
'use strict';

if (typeof window === 'undefined') return;

const DBG = window.__py2dmolDebug = window.__py2dmolDebug || {};

const LEGACY_DEBUG_KEYS = [
    'alignResult',
    'allowStaleRestore',
    'captures',
    'captures2D',
    'colourBuilds',
    'colourKept',
    'drawProfile',
    'drawProgram',
    'drawStale',
    'eGrow',
    'edgeCapture',
    'edgeCaptured',
    'edgeFlipFirst',
    'edgeQuantum',
    'edgeSelfCheck',
    'edgeStats',
    'edgeStatsRibbon',
    'edgeTopology',
    'edgeTopologyResult',
    'faceBuilds',
    'fill',
    'flatCull',
    'foldCutScans',
    'foldCutsFound',
    'freshKAvg',
    'gGrow',
    'gateProbe',
    'gateWhy',
    'gpuDiag',
    'gpuLastError',
    'gpuPaletteComplete',
    'gpuPosCount',
    'gpuTimers',
    'gpuTimes',
    'haloPath',
    'hbSpan',
    'heapProbe',
    'heapStages',
    'ignoreCapCanvas',
    'lastPieces',
    'lastSig',
    'lastStations',
    'markProjections',
    'meshDigest',
    'mirrorReadback',
    'mixedFrame',
    'mrPhase',
    'mrRibbon',
    'noHeldCapture',
    'palComplete',
    'pickIndexBuilds',
    'projections',
    'rebuild',
    'ribbonBuilds',
    'ribbonRowsBuilt',
    'ribbonRowsSkipped',
    'rotations',
    'scProbe',
    'segmentBuilds',
    'seqBuildFrom',
    'seqBuilds',
    'seqEntries',
    'seqMs',
    'seqRebuilds',
    'seqTrace',
    'sidechainBuilds',
    'spareMesh',
    'spareTube',
    'ssBuilds',
    'ssMs',
    'ssTrace',
    'stationFaceProbes',
    'stationFastPath',
    'stationFloatProbe',
    'stationGaveUp',
    'stationNormalCheck',
    'stationNormalDiff',
    'stationNormals',
    'stationRowCheck',
    'stationRowDiff',
    'stationSlowPath',
    'surfaceStamps',
    'tailSpanDiffered',
    'topoMoved',
    'tubeBuilds',
];

for (let i = 0; i < LEGACY_DEBUG_KEYS.length; i++) {
    const key = LEGACY_DEBUG_KEYS[i];
    const legacy = '__' + key;
    const desc = Object.getOwnPropertyDescriptor(window, legacy);
    if (desc && desc.get && desc.get._py2dmolDbgAlias) continue;
    if (Object.prototype.hasOwnProperty.call(window, legacy) && DBG[key] === undefined) {
        DBG[key] = window[legacy];
    }
    const getter = function () { return DBG[key]; };
    getter._py2dmolDbgAlias = true;
    try {
        Object.defineProperty(window, legacy, {
            configurable: true,
            enumerable: false,
            get: getter,
            set: function (v) { DBG[key] = v; },
        });
    } catch (_) {}
}
}());
