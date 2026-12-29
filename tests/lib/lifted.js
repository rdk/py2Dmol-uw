// Shared lifted-source test harness for tests/interaction.js and suites.
'use strict';

const fs=require('fs');
const vm=require('node:vm');
// EVERY SCAN IN THIS FILE READS lift.js, and lift.js owns the file list. That is
// what lets the renderer split into siblings without 123 lifts failing at once;
// see its header for why the match is indent-agnostic.
const L=require('../lift.js');
// ...and a reader that knows the web app is five files. A loop over file NAMES
// cannot open 'the web app'; this maps that one name onto lift.js's
// concatenation and reads everything else from disk.
const readNamed = (f) => (f === 'the web app' ? L.app
    : require('fs').readFileSync(f, 'utf8'));
const readPaintGL = () => ['src/cartoon/paintgl_pack.js', 'src/cartoon/paintgl_mesh_rib.js', 'src/cartoon/paintgl_mesh.js',
    'src/cartoon/paintgl_direct.js', 'src/cartoon/paintgl_debug.js',
    'src/cartoon/paintgl_stations.js', 'src/cartoon/paintgl_tube.js',
    'src/cartoon/paintgl_progs.js', 'src/cartoon/paintgl_scene.js',
    'src/cartoon/paintgl_draw.js', 'src/cartoon/paintgl_cache.js',
    'src/cartoon/paintgl.js']
    .map((f) => fs.readFileSync(f, 'utf8')).join('\n');

const src=L.src;
// _materialiseSidechains rebuilds atoms through the cartoon plugin's own
// localFrame - the same function src/io/parse.js stored them with. Load the real
// plugin rather than stub it: two implementations of that frame is exactly how
// capture and reconstruction would drift apart.
global.window = { dispatchEvent(){}, addEventListener(){}, py2dmol_customColors:{} };
global.Event = function Event(){};
// both halves, in page order: the painter reads the geometry file's shading
// vocabulary at load time and throws if it arrives first
for (const rel of L.CARTOON) eval(fs.readFileSync(rel, 'utf8'));
// helpers the lifted methods close over in the real file
const molSrc = L.src;
// new Function bodies see globals only, so the lifted methods find it there.
// Brace-matched rather than read as one line: it happens to be written on one
// today and nothing should depend on it staying that way.
eval('global.' + L.topFunction('hexToRgb').replace('function hexToRgb', 'hexToRgb = function'));
// ...and the small predicates they call, for the same reason
eval('global.' + L.constExpr('isPerspective'));
// module-level constants the lifted methods close over, taken from the source
// so the test scores the shipped values rather than a copy of them
for (const name of ['SELECTION_HALO_CSS', 'SELECTION_HALO_GAIN',
    // ...and the outline's, which the same paint reads when `selectionMark`
    // asks for one. See docs/SELECTION_MARK.md.
    'SELECTION_MARKS',
    'SELECTION_OUTLINE_GAIN', 'SELECTION_OUTLINE_LIGHT', 'SELECTION_OUTLINE_DARK',
    'SELECTION_OUTLINE_ALPHA', 'SELECTION_OUTLINE_PX',
    // ...and the two the scratch layer reads, which a lifted paint only
    // reaches when the selection has more than one width group. See
    // docs/SELECTION_MARK.md: a design that always uses the layer needs the
    // ring constants here too.
    'SELECTION_HALO_SOLID_CSS', 'SELECTION_HALO_ALPHA',
    'SELECTION_HALO_MIN_PX', 'SELECTION_HALO_RADIUS_FRAC', 'SIDECHAIN_WIDTH', 'SIDECHAIN_REACH_A',
    'PICK_WIDTH_SCALE', 'CONTACT_WIDTH_A', 'HOVER_TEXT_LIGHT_CSS',
    'HOVER_TEXT_DARK_CSS', 'HOVER_TEXT_MARGIN']) {
    eval('global.' + L.constLine(name));
}
// ...and Vec3, which some of them construct (a view centre with no object is
// new Vec3(0, 0, 0)). Same reasoning as the constants: taken from the source
// so the test scores the shipped class.
eval('global.Vec3 = ' + L.klass('Vec3').replace('class Vec3', 'class'));
// ...and the module-level FUNCTIONS they call, for the same reason: a lifted
// method that reaches one of these gets a ReferenceError, which reads as ten
// unrelated halo tests breaking at once.
// ...the hydropathy table and its palette, and the selector - all module-scope
// in core/mol.js, all reached by the side-chain colour verb and by
// _colorForMode. Taken from the source for the usual reason: a copy of the
// Kyte-Doolittle numbers here would score the copy.
for (const nm of ['KYTE_DOOLITTLE', 'HYDROPHOBICITY_BANDS', 'namedColorsMap',
    'DEFAULT_GREY', 'SELECTOR_KEYS']) {
    eval('global.' + L.constExpr(nm));
}
// ...and the pLDDT ramp, so _calculatePlddtColors can be run rather than
// paraphrased. hsvToRgb and lightenColor are what the ramp is built from.
for (const nm of ['DEFAULT_CONTACT_COLOR', 'LIGHTEN_FACTOR']) {
    eval('global.' + L.constLine(nm));
}
eval('global.hsvToRgb = '
    + L.utils.match(/function hsvToRgb\([\s\S]*?\n\}/)[0]
        .replace('function hsvToRgb', 'function'));
for (const name of ['lightenRgb', 'lightenColor', 'getPlddtRainbowColor',
    'getPlddtColor', 'getPlddtAFColor']) {
    eval('global.' + name + ' = '
        + L.topFunction(name).replace('function ' + name, 'function'));
}
for (const name of ['getHydrophobicityColor', 'getAllValidColorModes',
    'positionsFor', 'selectorRange']) {
    eval('global.' + name + ' = '
        + L.topFunction(name).replace('function ' + name, 'function'));
}
// ...and the one writer of the camera's view span, which parts/multi.js calls
// when it changes what is drawn. Lifted rather than stubbed: a fixture that
// wrote the extent and the aspect itself would be a second convention, which
// is the thing setViewSpan exists to make impossible.
for (const name of ['selectionBandFor', 'ligandGroupsForFrame',
    'objectStateAbsent', 'setViewSpan', '_maxRasterDimOf']) {
    eval('global.' + name + ' = '
        + L.topFunction(name).replace('function ' + name, 'function'));
}
// ...and the two module-level constants ligandGroupsForFrame closes over.
global.LIGAND_GROUPS_BY_FRAME = new WeakMap();
global.NO_LIGAND_GROUPS = new Map();
// ...and the per-object field list, which several lifted methods walk
// ...between its markers, not "everything before the factory declaration". The
// newline matters: the region ends in a line comment and a return appended to
// it would be commented out, silently, leaving OBJECT_STATE undefined.
global.OBJECT_STATE = new Function(
    L.between('// >>> OBJECT_STATE BEGIN', '// <<< OBJECT_STATE END')
    + '\n; return OBJECT_STATE;')();

// orient's rotation solver, scored as shipped
eval('global.' + L.utils.match(
  /function bestViewTargetRotation_relaxed_AUTO[\s\S]*?\n\}\n/)[0]
  .replace('function bestViewTargetRotation_relaxed_AUTO', 'bestViewTargetRotation_relaxed_AUTO = function'));
const names=['_inertiaAllowed','_frameOverBudget','smoothAnimationOk','_scheduleSettle','_materialiseSidechains','pickGroupAt','selectionInk','_remapSidechains','_colorPositionFor','_sidechainColorOf','_colorSegmentPosition','_colorForMode','setSidechainColor','_calculatePlddtColors','_segmentElementColor','_calculateSegmentColors','_syncSaveButtonMode','hasBasesFor','setBasesFor','captureOpts','videoFormats','videoFormatOf','videoSizes','_makeVideoSink','hasElementsFor','setElementsFor','forcedSseFor','assignedSseFor','sidechainOwners','elementOwners','elementAt','_elementOwnerOf','_segmentElementHalves','_paintSelectionHalo','_paintOverlays','_paintHoverReadout','hoverSet','_snapshotCleanFrame','clipSlabDefault','clipViewExtent','setClipSlab','clipSlabOn','clipAccepts','clipCoverage','clipFadeWidth','setClipFade','_clipReach','clipSlabForSelection','_applyLookDefaults','autoClip','_autoClipDepth','_autoClipHalf','_refreshAutoClip','residuesWithin','_atomsOfResidues','_isSidechainSegment','backboneHiddenSet','backboneHiddenAt','setBackboneHiddenFor','framingPositions','showAll','resetVisibility','_repaintOverlays','setHover','_calculateSegmentWidthMultiplier','hasSidechainsFor','_shadowPairExcluded','_resolveContactToIndices','pickResidueAt','_pickable','beginSelectionPreview','updateSelectionPreview','endSelectionPreview','_invalidateSelectionPreview','_ensurePickProjection','_projectForPicking','_rotateCoords','_computeViewCentre','_gpuWillDraw','_tubeGPUWillTake','_gpuWillTake','_ensureRotated','drawnObjects','_timelineLength','_frameForObject','_drawnStatsKey','_mergedStatsOfFrames','_resolvePlddtData','_resolvedFrame','_transformedFrame','_parkedFrameIndex','setAlignTransform','clearAlignments','anyAlignment','_reapplyAfterAlign','_mergeObjects','_mergeSidechainTables','_hasPlddtData','sourceGroups','shownSidechainSet','sourceOffsetOf','setShownObjects','_applyShownObjects','drawnStats','_mergedStats','_applyMergedVisibility','_applyRecordVisibility','_composeAndApplyMask','_visibleForObject','_syncModelToMask','withSidechainAtoms','_baseCount','ownerOf','mergedObjectSet','writeGroups','localRangeOf','addressesObject','objectPositions','_writeTargets','_positionCount','mergedLigandGroups','ligandGroupsOf','_autoColorFor','chainKeyAt','chainKeyFor','_buildChainIndexMap','selectionForObject','_maskForObject','_saveVisibilityToObjects','_dropMergeState','_selectionAsOwners','_restoreSelectionFromOwners','objectsInSelection','_perObjectEdit','_editOneObject','addObject',];
const body={};
for(const nm of names) body[nm]=L.method(nm);
// ...and the STATICS the lifted methods reach through this.constructor. Only
// the named methods are lifted, so a static one of them depends on is simply
// absent and the method throws on a property of undefined.
const statics=['ELEMENT_COLORS','CAPTURE_DEFAULTS','GIF_LIMITS']
 .map((nm)=>L.staticGet(nm)).join('\n');
const Cls=new Function('document','window','return class V {'+names.map(n=>body[n]).join('\n')+statics+'}')
 ({createElement:()=>mkCanvas(0,0),dispatchEvent(){}}, global.window);
function mkCtx(canvas){const ops=[];return {ops,canvas,fillStyle:'',
 setTransform(){ops.push(['setTransform']);},save(){},restore(){},
 clearRect(){ops.push(['clearRect']);},fillRect(){ops.push(['fillRect']);},
 drawImage(img,x,y,w,h){ops.push(['drawImage',x,y,w,h]);},
 // ...the two a capture sink reads back through
 getImageData(x,y,w,h){return {data:new Uint8ClampedArray(4*Math.max(1,w)*Math.max(1,h))};}};}
function mkCanvas(w,h){const c={width:w,height:h,style:{}};
 c.getContext=()=>c._c||(c._c=mkCtx(c));
 // A CANVAS A RECORDING CAN BE MADE FROM. The sink captures a stream from it
 // and, for the Images format, asks it for a PNG - neither of which a bare
 // {width,height} does, which is why nothing in this file could build a sink.
 c.toBlob=(cb)=>cb({size:10,type:'image/png'});
 c.captureStream=()=>({getVideoTracks:()=>[{requestFrame(){}}],
  getTracks:()=>[{stop(){}}]});
 return c;}
global.mkCanvas=mkCanvas;

function mk(){
 const v=new Cls();
 v.canvas=mkCanvas(1600,1600); v.ctx=mkCtx(v.canvas);
 v.viewerState={zoom:1}; v.backgroundColor='#fff'; v.isTransparent=false;
 v.segmentIndices=new Array(500); v.LARGE_MOLECULE_CUTOFF=1000;
 v.render=function(){this.rendered=(this.rendered||0)+1;};
 return v;
}

let pass = 0;
let fail = 0;
const t = (nm, fn) => {
    try {
        fn();
        console.log('PASS', nm);
        pass++;
    } catch (e) {
        console.log('FAIL', nm, '-', e.message);
        fail++;
    }
};
const eq = (a, b, m) => {
    if (a !== b) throw new Error(m + ' got ' + a + ' want ' + b);
};

module.exports = {
    fs, vm, L, readNamed, readPaintGL, src, molSrc, Cls,
    mkCtx, mkCanvas, mk, t, eq,
    getCounts: () => ({ pass, fail }),
    resetCounts: () => { pass = 0; fail = 0; },
};
