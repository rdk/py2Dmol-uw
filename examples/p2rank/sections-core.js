'use strict';
// P2Rank showcase: Sections 1-6 and small DOM helpers.
// =========================================================================
// SECTION 1: 7-POCKET VISUALIZATION GALLERY
// =========================================================================
let vPockets = null;
let currentPockRecipe = 'classic';
const pockVisible = new Map();

function getContextColorOverrides(showHta, showMetals, palette) {
  const htaHex = (palette && palette.hta) || '#b8326a';
  const metalsHex = (palette && palette.metals) || '#2b7a78';
  const extras = [];
  if (showHta && state.htaPositions.length) {
    extras.push({ positions: state.htaPositions, color: htaHex });
  }
  if (showMetals && state.metalPositions.length) {
    extras.push({ positions: state.metalPositions, color: metalsHex });
  }
  return extras;
}

function updatePockCodeSnippet() {
  const showHta = document.getElementById('pockShowHta').checked;
  const showMetals = document.getElementById('pockShowMetals').checked;
  const showSc = document.getElementById('pockShowSc').checked;
  const slabP1 = document.getElementById('pockSlabP1').checked;
  const hiddenPockets = state.predictions.filter((p) => pockVisible.get(p.id) === false).map((p) => p.id);
  const solidGlassHex = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
  const rimHex = isDarkTheme ? '#94a3b8' : '#7b8aa1';

  let cfg = null;
  if (POCKET_RECIPES[currentPockRecipe]) {
    const resolved = resolvePocketRecipe(currentPockRecipe, {
      dark: isDarkTheme,
      target: 'snippet',
      showHta,
      showMetals,
      sidechains: showSc ? 'all-pockets' : 'none',
      clipPocket: slabP1 ? 1 : 0,
      hiddenPockets,
    });
    cfg = {
      title: resolved.def.snippetTitle,
      loads: Object.assign({}, resolved.def.loads),
      style: resolved.def.style,
      biounit: resolved.def.asset.biounit,
      keepHeavyAtoms: resolved.def.asset.keepHeavyAtoms,
      palette: resolved.palette,
      colorMode: resolved.def.colorMode,
      showHta: resolved.context.showHta,
      hideHta: !resolved.context.showHta,
      showMetals: resolved.context.showMetals,
      hideMetals: !resolved.context.showMetals,
      hiddenPockets: resolved.hiddenPockets,
      sidechains: resolved.context.sidechains,
      clipPocket: resolved.clipPocket,
      surface: resolved.surface,
      clouds: [Object.assign({}, resolved.pointCloud, { preserveCategorySlots: true })],
      camera: resolved.camera.state,
    };
  } else if (currentPockRecipe === 'classic') {
    cfg = {
      title: 'PyMOL / ChimeraX Pocket Surface + Bound HTA',
      loads: { pred: true },
      colorMode: 'pocket-res',
      showHta,
      hideHta: !showHta,
      showMetals,
      hideMetals: !showMetals,
      hiddenPockets,
      sidechains: showSc ? 'all-pockets' : 'none',
      clipPocket: slabP1 ? 1 : 0,
      surface: { style: 'shaded', opacity: 1.0, preset: 'standard', colorMode: 'residue', hideCartoon: false, excludeLigands: true },
    };
  } else if (currentPockRecipe === 'projected') {
    cfg = {
      title: 'Porcelain Ligandability Surface (IDW reds)',
      loads: { points: true },
      colorMode: 'none',
      showHta: false,
      showMetals: false,
      sidechains: 'none',
      clipPocket: slabP1 ? 1 : 0,
      surface: { style: 'shaded', opacity: 1.0, preset: 'standard', hideCartoon: true, excludeLigands: true },
      clouds: [{ kind: 'sas-hidden-proj', id: 'pockets', activeChannel: 'score', visible: false }],
      project: { cloud: 'pockets', channel: 'score', colormap: 'reds', vmin: 0.02, vmax: 0.26 },
    };
  } else if (currentPockRecipe === 'cutaway') {
    cfg = {
      title: 'Pocket 1 + HTA Active-Site Cutaway',
      loads: { pred: true, points: true },
      colorMode: 'pocket-res',
      pocketResId: 1,
      showHta,
      hideHta: !showHta,
      showMetals,
      hideMetals: !showMetals,
      sidechains: showSc ? 1 : 'none',
      clipPocket: slabP1 ? 1 : 0,
      surface: { style: 'fresnel', opacity: 0.36, preset: 'standard', colorMode: 'solid', solidColor: solidGlassHex, hideCartoon: false, excludeLigands: true },
      orient: { cloud: 'pockets', pocket: 1, padding: 1.32 },
      clouds: [{ kind: 'sas-hidden-proj', id: 'pockets', activeChannel: 'score', visible: false }],
    };
  } else if (currentPockRecipe === 'res-prob') {
    cfg = {
      title: 'Residue Probability Cartoon (residues.csv LUT)',
      loads: { pred: true, res: true },
      colorMode: 'res-prob',
      showHta,
      hideHta: !showHta,
      showMetals,
      hideMetals: !showMetals,
      sidechains: showSc ? 'all-pockets' : 'none',
      clipPocket: slabP1 ? 1 : 0,
      surface: { clear: true },
    };
  } else {
    cfg = {
      title: 'Architectural Silhouette Rim + Cavity Spheres',
      loads: { pred: true, points: true },
      colorMode: 'none',
      showHta: false,
      showMetals: false,
      hiddenPockets,
      sidechains: showSc ? 'all-pockets' : 'none',
      clipPocket: slabP1 ? 1 : 0,
      surface: { style: 'silhouette', opacity: 0.68, preset: 'standard', colorMode: 'solid', solidColor: rimHex, hideCartoon: true, excludeLigands: true },
      clouds: [{ kind: 'sas-pockets', id: 'pockets', shape: 'sphere', radius: 0.46, opacity: 0.96, colorMode: 'category' }],
    };
  }
  if (currentPockRecipe !== 'cutaway' && !cfg.orient) cfg.heroView = true;
  renderHighlightedCode(document.getElementById('code-pockets'), buildSelfContainedCode(cfg));
}

function applyPockVisibilityAndContext() {
  if (!vPockets) return;
  const showHta = document.getElementById('pockShowHta').checked;
  const showMetals = document.getElementById('pockShowMetals').checked;
  const showSc = document.getElementById('pockShowSc').checked;
  const slabP1 = document.getElementById('pockSlabP1').checked;

  const polyPos = [];
  for (let i = 0; i < state.baseFrame.coords.length; i++) {
    if (state.baseFrame.position_types[i] === 'P') polyPos.push(i);
  }
  if (polyPos.length) vPockets.show({ positions: polyPos });
  const resolved = POCKET_RECIPES[currentPockRecipe]
    ? resolvePocketRecipe(currentPockRecipe, { dark: isDarkTheme, target: 'live' })
    : null;
  const recipePal = resolved ? resolved.palette : null;

  if (currentPockRecipe === 'classic') {
    const pal = pocketPalette();
    const baseHex = proteinBaseHex();
    const neutralRes = {};
    for (const i of polyPos) neutralRes[i] = baseHex;
    for (const p of state.predictions) {
      if (pockVisible.get(p.id) === false) continue;
      for (const pi of (state.pocketResiduePositions.get(p.id) || [])) neutralRes[pi] = pal[p.id];
    }
    applyPositionColorsFast(vPockets, 'steel', neutralRes, getContextColorOverrides(showHta, showMetals));
  } else {
    const ov = getContextColorOverrides(showHta, showMetals, recipePal);
    if (ov.length) {
      vPockets.batch(() => {
        for (const { positions, color } of ov) {
          if (positions.length) vPockets.setColor(color, { positions });
        }
      });
    }
  }
  if (showHta) vPockets.show({ positions: state.htaPositions });
  else vPockets.hide({ positions: state.htaPositions });
  if (showMetals) vPockets.show({ positions: state.metalPositions });
  else vPockets.hide({ positions: state.metalPositions });

  vPockets.hideSidechains();
  const scSet = [];
  const onlyP1 = currentPockRecipe === 'cutaway';
  for (const p of state.predictions) {
    if (onlyP1 && p.id !== 1) continue;
    if (pockVisible.get(p.id) !== false) {
      const resPos = state.pocketResiduePositions.get(p.id) || [];
      if (showSc) for (const pi of resPos) scSet.push(pi);
    }
  }
  if (showSc && scSet.length) vPockets.showSidechains({ positions: scSet });

  // Only keep SAS spheres/glows visible on recipes designed to show cavity glyphs
  const wantVisibleCloud = resolved
    ? !!resolved.pointCloud.visible
    : (currentPockRecipe === 'silhouette');
  const pcId = resolved ? resolved.pointCloud.id : 'pockets';
  const vis = { 0: resolved ? !!resolved.pointCloud.backgroundVisible : false };
  for (const p of state.predictions) vis[p.id] = wantVisibleCloud && (pockVisible.get(p.id) !== false);
  vPockets.setPointCloudCategoryState(pcId, { visible: vis });

  if (slabP1) {
    const p1Pos = Array.from(state.pocketResiduePositions.get(1) || []).concat(state.htaPositions);
    if (p1Pos.length) vPockets.clip({ positions: p1Pos });
  } else {
    vPockets.clip();
  }
  updatePockCodeSnippet();
}

async function applyPockRecipe(recipe, opts = {}) {
  const prevRecipe = currentPockRecipe;
  const preserveView = !!opts.preserveView;
  currentPockRecipe = recipe;
  document.querySelectorAll('#pockRecipes button').forEach((b) => b.classList.toggle('active', b.dataset.recipe === recipe));
  const sub = getPocketSubsetData();
  const pal = pocketPalette();
  const showHta = document.getElementById('pockShowHta').checked;
  const showMetals = document.getElementById('pockShowMetals').checked;
  if (!preserveView) {
    document.getElementById('pockSlabP1').checked = recipe === 'cutaway';
    document.getElementById('pockShowSc').checked = recipe === 'cutaway';
  }

  const tagMap = {
    'classic': 'PyMOL / ChimeraX Classic (Opaque Steel + Pocket Surface + HTA)',
    'fresnel-glow': POCKET_RECIPES['fresnel-glow'].tag,
    'projected': 'Porcelain Ligandability Heat (Standalone AO + reds IDW)',
    'cutaway': 'Pocket 1 + HTA Cutaway (Slab Clip + Sidechains + Catalytic ZN)',
    'res-prob': 'Residue Probability Ribbon (Clean Richardson Backbone LUT)',
    'silhouette': 'Architectural Rim + Cavities (Silhouette Outline + Pocket Spheres)',
  };
  document.getElementById('tag-pockets').textContent = `Recipe: ${tagMap[recipe] || recipe}`;

  const resolvedRecipe = POCKET_RECIPES[recipe]
    ? resolvePocketRecipe(recipe, { dark: isDarkTheme, target: 'live', showHta, showMetals })
    : null;

  resetObjectColors(vPockets);
  vPockets.setStyle(resolvedRecipe ? resolvedRecipe.def.style : 'richardson');
  applyViewerTheme(vPockets, isDarkTheme, resolvedRecipe ? resolvedRecipe.palette.bgHex : null);

  const pockCat = {
    ids: sub.pocketIds,
    colors: Object.assign({}, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] }))),
    labels: Object.assign({}, ...state.predictions.map((p) => ({ [p.id]: p.name }))),
    visible: { 0: false },
  };
  const pockGallery = recipeGalleries.get('pockets');
  if (pockGallery) pockGallery.setActive(recipe);

  if (recipe === 'classic') {
    vPockets.setPointCloud('pockets', {
      positions: sub.positions,
      normals: sub.normals,
      channels: { score: sub.score },
      categories: { pocket: pockCat },
      activeChannel: 'score',
      activeCategory: 'pocket',
      colorMode: 'category',
      shape: 'sphere',
      radius: 0.45,
      opacity: 0.96,
    });
    await vPockets.setSurface({ style: 'shaded', opacity: 1.0, preset: 'standard', colorMode: 'residue', hideCartoon: false, excludeLigands: true });
    applyPockVisibilityAndContext();
    if (!preserveView) {
      if (prevRecipe === 'cutaway') vPockets.orient({ animate: false });
      applyHeroView(vPockets);
    }
  } else if (resolvedRecipe) {
    const pc = resolvedRecipe.pointCloud;
    applyPositionColorsFast(
      vPockets,
      resolvedRecipe.def.colorMode,
      null,
      getContextColorOverrides(showHta, showMetals, resolvedRecipe.palette),
      resolvedRecipe.palette.steel
    );
    vPockets.setPointCloud(pc.id, {
      positions: sub.positions,
      normals: sub.normals,
      channels: { score: sub.score },
      categories: { pocket: pockCat },
      activeChannel: pc.activeChannel,
      activeCategory: pc.activeCategory,
      colorMode: pc.colorMode,
      shape: pc.shape,
      radius: pc.radius,
      opacity: pc.opacity,
    });
    await vPockets.setSurface(resolvedRecipe.surface);
    applyPockVisibilityAndContext();
    if (!preserveView) {
      if (prevRecipe === 'cutaway') vPockets.orient({ animate: false });
      vPockets.setCamera(resolvedRecipe.camera.state, { animate: resolvedRecipe.camera.animate });
    }
  } else if (recipe === 'projected') {
    applyPositionColorsFast(vPockets, 'steel', null, getContextColorOverrides(showHta, showMetals));
    vPockets.setPointCloud('pockets', {
      positions: state.positions,
      normals: state.normals,
      channels: { score: state.channels.score },
      categories: { pocket: buildPocketCategorySpec(state.pocketIds) },
      activeChannel: 'score',
      activeCategory: 'pocket',
      colorMode: 'scalar',
      shape: 'sphere',
      radius: 0.35,
      visible: false,
    });
    await vPockets.setSurface({ style: 'shaded', opacity: 1.0, preset: 'standard', hideCartoon: true, excludeLigands: true });
    await vPockets.projectPointCloudToSurface('pockets', 'score', { colormap: 'reds', vmin: 0.02, vmax: 0.26 });
    applyPockVisibilityAndContext();
    if (!preserveView) {
      if (prevRecipe === 'cutaway') vPockets.orient({ animate: false });
      applyHeroView(vPockets);
    }
  } else if (recipe === 'cutaway') {
    const p1Map = {};
    for (const pi of (state.pocketResiduePositions.get(1) || [])) p1Map[pi] = pal[1];
    applyPositionColorsFast(vPockets, 'steel', p1Map, getContextColorOverrides(showHta, showMetals));
    vPockets.setPointCloud('pockets', {
      positions: sub.positions,
      normals: sub.normals,
      channels: { score: sub.score },
      categories: { pocket: pockCat },
      activeChannel: 'score',
      activeCategory: 'pocket',
      visible: false,
    });
    await vPockets.setSurface({ style: 'fresnel', opacity: 0.36, preset: 'standard', colorMode: 'solid', solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0', hideCartoon: false, excludeLigands: true });
    applyPockVisibilityAndContext();
    if (!preserveView) {
      vPockets.orientToPocket('pockets', 1, { animate: true, durationMs: 320, padding: 1.32 });
    }
  } else if (recipe === 'res-prob') {
    vPockets.clearSurface();
    const resMap = buildResidueProbColorMap(false);
    applyPositionColorsFast(vPockets, 'steel', resMap, getContextColorOverrides(showHta, showMetals));
    vPockets.setPointCloud('pockets', {
      positions: sub.positions,
      normals: sub.normals,
      channels: { score: sub.score },
      categories: { pocket: pockCat },
      activeCategory: 'pocket',
      visible: false,
    });
    applyPockVisibilityAndContext();
    if (!preserveView) {
      if (prevRecipe === 'cutaway') vPockets.orient({ animate: false });
      applyHeroView(vPockets);
    }
  } else if (recipe === 'silhouette') {
    applyPositionColorsFast(vPockets, 'steel', null, getContextColorOverrides(showHta, showMetals));
    vPockets.setPointCloud('pockets', {
      positions: sub.positions,
      normals: sub.normals,
      channels: { score: sub.score },
      categories: { pocket: pockCat },
      activeChannel: 'score',
      activeCategory: 'pocket',
      colorMode: 'category',
      shape: 'sphere',
      radius: 0.46,
      opacity: 0.96,
    });
    await vPockets.setSurface({ style: 'silhouette', opacity: 0.68, preset: 'standard', colorMode: 'solid', solidColor: isDarkTheme ? '#94a3b8' : '#7b8aa1', hideCartoon: true, excludeLigands: true });
    applyPockVisibilityAndContext();
    if (!preserveView) {
      if (prevRecipe === 'cutaway') vPockets.orient({ animate: false });
      applyHeroView(vPockets);
    }
  }

  const s = vPockets.getSurface();
  document.getElementById('s-pockets').textContent =
    `1FBL (${state.baseFrame.coords.length} res/het, ${state.predictions.length} pockets) | Recipe=${recipe} | Surface=${s ? `${s.style} (${s.vertexCount} verts)` : 'off'} | HTA ligand dist to P1=5.7 A, ZN dist=1.5 A`;
}

function renderPocketTable() {
  const pal = pocketPalette();
  const tbody = document.getElementById('pockTableBody');
  tbody.innerHTML = '';
  for (const p of state.predictions) {
    if (!pockVisible.has(p.id)) pockVisible.set(p.id, true);
    const desc = state.pocketDescriptorById.get(p.id);
    const volText = desc ? desc.volume.toFixed(1) : '-';
    const chgText = desc ? (desc.netCharge >= 0 ? `+${desc.netCharge.toFixed(2)}` : desc.netCharge.toFixed(2)) : '-';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input type="checkbox" class="pock-vis-chk" data-pid="${p.id}" ${pockVisible.get(p.id) ? 'checked' : ''} aria-label="Show ${escapeHtml(p.name)}"></td>
      <td><span class="swatch" style="background:${pal[p.id]}"></span> <strong>${escapeHtml(p.name)}</strong></td>
      <td class="num">${p.score.toFixed(2)}</td>
      <td class="num">${p.probability.toFixed(3)}</td>
      <td class="num">${p.sasPoints}</td>
      <td class="num">${p.residueIds.length}</td>
      <td class="num">${volText}</td>
      <td class="num">${chgText}</td>
      <td><button type="button" class="btn small pock-fly-btn" data-pid="${p.id}">Fly</button></td>
    `;
    tbody.appendChild(tr);
  }
}

// =========================================================================
// SECTION 2: SAS POINT CLOUD LAB (ALL 19,959 POINTS)
// =========================================================================
let vSas = null;
let currentSasPreset = 'dual';

function setSasPresetUiValues(radius, opacity, minScore, colorMode, shape, depth) {
  document.getElementById('sasRadius').value = String(radius);
  document.getElementById('sasRadiusVal').textContent = `${radius.toFixed(2)} A`;
  document.getElementById('sasOpacity').value = String(opacity);
  document.getElementById('sasOpacityVal').textContent = opacity.toFixed(2);
  document.getElementById('sasMinScore').value = String(minScore);
  document.getElementById('sasMinScoreVal').textContent = minScore.toFixed(2);
  document.getElementById('sasColorMode').value = colorMode;
  setSegActive('sasShapeSeg', shape);
  setSegActive('sasDepthSeg', depth);
}

function updateSasCodeSnippet() {
  const shape = getSegVal('sasShapeSeg') || 'sphere';
  const depth = getSegVal('sasDepthSeg') || 'scene';
  const colorMode = document.getElementById('sasColorMode').value;
  const colormap = document.getElementById('sasCmap').value;
  const backdrop = document.getElementById('sasBackdrop').value;
  const minScore = parseFloat(document.getElementById('sasMinScore').value) || 0;
  const radius = parseFloat(document.getElementById('sasRadius').value) || 0.45;
  const opacity = parseFloat(document.getElementById('sasOpacity').value) || 0.95;
  const showBg = document.getElementById('sasShowBg').checked;
  const solidGlassHex = isDarkTheme ? '#7c8ba1' : '#b2bdd0';

  let surface = null;
  if (backdrop === 'fresnel') {
    surface = { style: 'fresnel', opacity: 0.30, preset: 'standard', colorMode: 'solid', solidColor: solidGlassHex, hideCartoon: false, excludeLigands: true };
  } else if (backdrop === 'opaque') {
    surface = { style: 'shaded', opacity: 0.92, preset: 'standard', colorMode: 'solid', solidColor: solidGlassHex, hideCartoon: true, excludeLigands: true };
  }

  let clouds = [];
  if (currentSasPreset === 'dual') {
    clouds = [];
    if (showBg) clouds.push({ kind: 'sas-bg', needsNormals: true, radius: 0.24, opacity: 0.22 });
    clouds.push({
      kind: 'sas-pockets',
      id: 'sas-pockets',
      needsNormals: shape === 'surfel',
      shape,
      depthMode: depth,
      radius,
      opacity,
      colorMode: colorMode === 'colors' ? 'category' : colorMode,
      colormap,
      filterChannel: minScore > 0 ? 'score' : null,
      filterRange: minScore > 0 ? [minScore, 1.0] : null,
    });
  } else if (currentSasPreset === 'lime-red') {
    clouds = [{ kind: 'sas-pearl-crimson', shape, depthMode: depth, radius, opacity, showBg, minScore }];
  } else if (currentSasPreset === 'beacons') {
    clouds = [{ kind: 'sas-centroids', radius, opacity, depthMode: depth }];
    if (surface && backdrop === 'fresnel') surface.hideCartoon = true;
  } else if (currentSasPreset === 'pdb-gz') {
    const vmin = colorMode === 'scalar' ? (minScore >= 0.4 ? 0.45 : (shape === 'glow' ? 0.12 : 0.02)) : undefined;
    const vmax = colorMode === 'scalar' ? (minScore >= 0.4 ? 0.92 : (shape === 'glow' ? 0.55 : 0.36)) : undefined;
    clouds = [{
      kind: 'sas-pdb',
      shape,
      depthMode: depth,
      radius,
      opacity,
      colorMode,
      colormap,
      vmin,
      vmax,
      filterChannel: minScore > 0 ? 'score' : null,
      filterRange: minScore > 0 ? [minScore, 1.0] : null,
      showBg,
    }];
  } else {
    clouds = [{
      kind: 'sas-all',
      id: 'sas',
      needsNormals: shape === 'surfel',
      shape,
      depthMode: depth,
      radius,
      opacity,
      colorMode,
      activeChannel: 'score',
      colormap,
      vmin: currentSasPreset === 'high-core' ? 0.45 : (currentSasPreset === 'glow' ? 0.12 : 0.02),
      vmax: currentSasPreset === 'high-core' ? 0.92 : (currentSasPreset === 'glow' ? 0.55 : (shape === 'surfel' ? 0.30 : 0.36)),
      filterChannel: minScore > 0 ? 'score' : null,
      filterRange: minScore > 0 ? [minScore, 1.0] : null,
      showBg,
    }];
  }

  renderHighlightedCode(document.getElementById('code-sas'), buildSelfContainedCode({
    title: `SAS Cloud: ${currentSasPreset}`,
    loads: currentSasPreset === 'pdb-gz' ? { pred: true, pointsPdb: true } : { pred: true, points: true },
    colorMode: backdrop === 'none' || (surface && surface.hideCartoon) ? 'none' : 'steel',
    showHta: backdrop !== 'none',
    showMetals: backdrop !== 'none',
    hideStructure: backdrop === 'none',
    surface,
    clouds,
    heroView: currentSasPreset !== 'high-core',
    orient: currentSasPreset === 'high-core' ? { cloud: 'sas', pocket: 1, padding: 1.35 } : null,
  }));
}

async function applySasPreset(preset) {
  currentSasPreset = preset;
  document.querySelectorAll('#sasPresets button').forEach((b) => b.classList.toggle('active', b.dataset.preset === preset));
  const pal = pocketPalette();

  vSas.removePointCloud('sas');
  vSas.removePointCloud('sas-bg');
  vSas.removePointCloud('sas-pockets');

  const tagEl = document.getElementById('tag-sas');

  if (preset === 'dual') {
    tagEl.textContent = 'Preset: Dual Shell (Delicate Bg Surfels + Crisp Pocket Spheres)';
    document.getElementById('sasShowBg').checked = true;
    document.getElementById('sasCmap').value = 'reds';
    setSasPresetUiValues(0.44, 0.96, 0.00, 'category', 'sphere', 'scene');
    const bgPos = [], bgNorm = [], bgScore = [], bgCat = [];
    const pkPos = [], pkNorm = [], pkScore = [], pkCat = [];
    for (let i = 0; i < state.nSas; i++) {
      const pid = state.pocketIds[i];
      const x = state.positions[i * 3], y = state.positions[i * 3 + 1], z = state.positions[i * 3 + 2];
      const nx = state.normals[i * 3], ny = state.normals[i * 3 + 1], nz = state.normals[i * 3 + 2];
      const sc = state.channels.score[i];
      if (pid === 0) {
        bgPos.push(x, y, z); bgNorm.push(nx, ny, nz); bgScore.push(sc); bgCat.push(0);
      } else {
        pkPos.push(x, y, z); pkNorm.push(nx, ny, nz); pkScore.push(sc); pkCat.push(pid);
      }
    }
    vSas.setPointCloud('sas-bg', {
      positions: new Float32Array(bgPos),
      normals: new Float32Array(bgNorm),
      channels: { score: new Float32Array(bgScore) },
      categories: { pocket: { ids: bgCat, colors: { 0: pal[0] }, labels: { 0: 'Background SAS' } } },
      shape: 'surfel',
      radius: 0.24,
      opacity: 0.22,
      colorMode: 'category',
      visible: true,
    });
    vSas.setPointCloud('sas-pockets', {
      positions: new Float32Array(pkPos),
      normals: new Float32Array(pkNorm),
      channels: { score: new Float32Array(pkScore) },
      categories: { pocket: { ids: pkCat, colors: pal, labels: state.categories.pocket.labels } },
      shape: 'sphere',
      radius: 0.44,
      opacity: 0.96,
      colorMode: 'category',
    });
    document.getElementById('sasBackdrop').value = 'cartoon';
    await applySasBackdrop('cartoon');
    vSas.orient({ animate: false });
    applyHeroView(vSas);
  } else if (preset === 'lime-red') {
    tagEl.textContent = 'Preset: Pearl-to-Crimson Score Spheres (per-point radii + RGBA)';
    document.getElementById('sasShowBg').checked = false;
    setSasPresetUiValues(0.45, 0.96, 0.00, 'colors', 'sphere', 'scene');
    const radii = new Float32Array(state.nSas);
    const colors = new Uint8Array(state.nSas * 4);
    const stops = [[214, 222, 234], [230, 146, 68], [196, 36, 56]];
    for (let i = 0; i < state.nSas; i++) {
      const s = state.channels.score[i];
      const t = Math.max(0, Math.min(1, s / 0.7));
      radii[i] = 0.18 + t * 0.40;
      const idxF = t * 2;
      const i0 = Math.min(1, Math.floor(idxF));
      const f = idxF - i0;
      const c0 = stops[i0], c1 = stops[i0 + 1];
      colors[i * 4] = Math.round(c0[0] + (c1[0] - c0[0]) * f);
      colors[i * 4 + 1] = Math.round(c0[1] + (c1[1] - c0[1]) * f);
      colors[i * 4 + 2] = Math.round(c0[2] + (c1[2] - c0[2]) * f);
      colors[i * 4 + 3] = Math.round((state.pocketIds[i] > 0 ? 245 : 140));
    }
    const spec = makeCloudSpec({
      radii,
      colors,
      colorMode: 'colors',
      shape: 'sphere',
      radius: 0.45,
      opacity: 0.96,
    });
    spec.categories.pocket.visible = { 0: false };
    vSas.setPointCloud('sas', spec);
    document.getElementById('sasBackdrop').value = 'cartoon';
    await applySasBackdrop('cartoon');
    applyHeroView(vSas);
  } else if (preset === 'glow') {
    tagEl.textContent = 'Preset: Crimson Volumetric Halo (score >= 0.22)';
    document.getElementById('sasShowBg').checked = true;
    document.getElementById('sasCmap').value = 'reds';
    setSasPresetUiValues(0.92, 0.72, 0.22, 'scalar', 'glow', 'scene');
    const spec = makeCloudSpec({
      shape: 'glow',
      radius: 0.92,
      opacity: 0.72,
      colorMode: 'scalar',
      activeChannel: 'score',
      colormap: 'reds',
      vmin: 0.12,
      vmax: 0.55,
      filterChannel: 'score',
      filterRange: [0.22, 1.0],
    });
    spec.categories.pocket.visible = { 0: true };
    vSas.setPointCloud('sas', spec);
    document.getElementById('sasBackdrop').value = 'fresnel';
    await applySasBackdrop('fresnel');
    applyHeroView(vSas);
  } else if (preset === 'surfel') {
    tagEl.textContent = 'Preset: Ceramic Outward-Normal Surfel Skin (19,959)';
    document.getElementById('sasShowBg').checked = true;
    document.getElementById('sasCmap').value = 'reds';
    setSasPresetUiValues(0.66, 0.98, 0.00, 'scalar', 'surfel', 'scene');
    const spec = makeCloudSpec({
      shape: 'surfel',
      radius: 0.66,
      opacity: 0.98,
      colorMode: 'scalar',
      activeChannel: 'score',
      colormap: 'reds',
      vmin: 0.02,
      vmax: 0.30,
    });
    spec.categories.pocket.visible = { 0: true };
    vSas.setPointCloud('sas', spec);
    document.getElementById('sasBackdrop').value = 'none';
    await applySasBackdrop('none');
    applyHeroView(vSas);
  } else if (preset === 'beacons') {
    tagEl.textContent = 'Preset: X-Ray Pocket Centroid Beacons (depthMode: front)';
    document.getElementById('sasShowBg').checked = false;
    setSasPresetUiValues(1.00, 0.86, 0.00, 'category', 'sphere', 'front');
    const cPos = [], cRad = [], cIds = [], cScores = [];
    for (const p of state.predictions) {
      cPos.push(p.center[0], p.center[1], p.center[2]);
      cRad.push(1.2 + p.probability * 1.5);
      cIds.push(p.id);
      cScores.push(p.probability);
    }
    vSas.setPointCloud('sas', {
      positions: cPos,
      radii: cRad,
      channels: { prob: cScores },
      categories: { pocket: { ids: cIds, colors: pal, labels: state.categories.pocket.labels } },
      shape: 'sphere',
      depthMode: 'front',
      colorMode: 'category',
      opacity: 0.86,
    });
    document.getElementById('sasBackdrop').value = 'fresnel';
    await vSas.setSurface({ style: 'fresnel', opacity: 0.34, preset: 'standard', colorMode: 'solid', solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0', hideCartoon: true, excludeLigands: true });
    applyHeroView(vSas);
  } else if (preset === 'high-core') {
    tagEl.textContent = 'Preset: Catalytic Pocket 1 Core (score >= 0.50)';
    document.getElementById('sasShowBg').checked = false;
    document.getElementById('sasCmap').value = 'reds';
    setSasPresetUiValues(0.54, 0.98, 0.50, 'scalar', 'sphere', 'scene');
    const spec = makeCloudSpec({
      shape: 'sphere',
      radius: 0.54,
      opacity: 0.98,
      colorMode: 'scalar',
      activeChannel: 'score',
      colormap: 'reds',
      vmin: 0.45,
      vmax: 0.92,
      filterChannel: 'score',
      filterRange: [0.50, 1.0],
    });
    spec.categories.pocket.visible = { 0: false };
    vSas.setPointCloud('sas', spec);
    document.getElementById('sasBackdrop').value = 'cartoon';
    await applySasBackdrop('cartoon');
    vSas.orientToPocket('sas', 1, { animate: true, padding: 1.35, category: 'pocket' });
  } else if (preset === 'pdb-gz') {
    tagEl.textContent = 'Preset: Parsed Live from 1fbl.cif_points.pdb.gz';
    document.getElementById('sasShowBg').checked = true;
    document.getElementById('sasCmap').value = 'reds';
    setSasPresetUiValues(0.45, 0.95, 0.00, 'scalar', 'sphere', 'scene');
    const t0 = performance.now();
    const { text, bytes } = await fetchGzipText(DATA_BASE + '1fbl.cif_points.pdb.gz');
    const pdb = parsePointsPdb(text);
    const ms = (performance.now() - t0).toFixed(1);
    const spec = {
      positions: pdb.positions,
      normals: state.normals,
      channels: { score: pdb.score },
      categories: { pocket: { ids: pdb.pocket, colors: pal, labels: state.categories.pocket.labels, visible: { 0: true } } },
      activeChannel: 'score',
      activeCategory: 'pocket',
      shape: 'sphere',
      radius: 0.45,
      opacity: 0.95,
      colorMode: 'scalar',
      colormap: 'reds',
      vmin: 0.02,
      vmax: 0.36,
    };
    vSas.setPointCloud('sas', spec);
    document.getElementById('sasBackdrop').value = 'cartoon';
    await applySasBackdrop('cartoon');
    document.getElementById('s-sas').textContent =
      `Fetched & parsed raw ${DATA_BASE}1fbl.cif_points.pdb.gz (${(bytes / 1024).toFixed(1)} KB) -> ${pdb.count} HETATM STP points in ${ms} ms.`;
  }

  const sasGallery = recipeGalleries.get('sas');
  if (sasGallery) sasGallery.setActive(preset);
  syncSasStyleControls();
}

function syncSasStyleControls() {
  if (!vSas) return;
  const sum = vSas.getPointCloudSummary();
  if (!sum || (!sum.sas && !sum['sas-pockets'])) return;
  const shape = getSegVal('sasShapeSeg');
  const depth = getSegVal('sasDepthSeg');
  const colorMode = document.getElementById('sasColorMode').value;
  const colormap = document.getElementById('sasCmap').value;
  const minScore = parseFloat(document.getElementById('sasMinScore').value);
  const radius = parseFloat(document.getElementById('sasRadius').value);
  const opacity = parseFloat(document.getElementById('sasOpacity').value);
  const showBg = document.getElementById('sasShowBg').checked;

  if (sum.sas) {
    vSas.updatePointCloudStyle('sas', {
      shape,
      depthMode: depth,
      colorMode,
      colormap,
      radius,
      opacity,
      vmin: colorMode === 'scalar' ? (minScore >= 0.4 ? 0.45 : (shape === 'glow' ? 0.12 : 0.02)) : undefined,
      vmax: colorMode === 'scalar' ? (minScore >= 0.4 ? 0.92 : (shape === 'glow' ? 0.55 : 0.36)) : undefined,
      filterChannel: minScore > 0 ? 'score' : null,
      filterRange: minScore > 0 ? [minScore, 1.0] : null,
    });
    vSas.setPointCloudCategoryState('sas', { visible: { 0: showBg } });
  } else if (sum['sas-pockets']) {
    vSas.updatePointCloudStyle('sas-pockets', {
      shape,
      depthMode: depth,
      colorMode: colorMode === 'colors' ? 'category' : colorMode,
      colormap,
      radius,
      opacity,
      vmin: colorMode === 'scalar' ? 0.02 : undefined,
      vmax: colorMode === 'scalar' ? 0.36 : undefined,
      filterChannel: minScore > 0 ? 'score' : null,
      filterRange: minScore > 0 ? [minScore, 1.0] : null,
    });
    vSas.updatePointCloudStyle('sas-bg', {
      visible: showBg,
      filterChannel: minScore > 0 ? 'score' : null,
      filterRange: minScore > 0 ? [minScore, 1.0] : null,
    });
  }
  updateSasCodeSnippet();
}

async function applySasBackdrop(mode) {
  if (!vSas) return;
  const solidSteel = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
  if (mode === 'cartoon') {
    vSas.clearSurface();
    applyPositionColorsFast(vSas, 'steel', null, getContextColorOverrides(true, true));
  } else if (mode === 'fresnel') {
    applyPositionColorsFast(vSas, 'steel', null, getContextColorOverrides(true, true));
    await vSas.setSurface({ style: 'fresnel', opacity: currentSasPreset === 'glow' ? 0.16 : 0.30, preset: 'standard', colorMode: 'solid', solidColor: solidSteel, hideCartoon: currentSasPreset === 'beacons', excludeLigands: true });
  } else if (mode === 'opaque') {
    await vSas.setSurface({ style: 'shaded', opacity: 0.92, preset: 'standard', colorMode: 'solid', solidColor: solidSteel, hideCartoon: true, excludeLigands: true });
  } else if (mode === 'none') {
    vSas.clearSurface();
    setStructureGhostOpacity(vSas, 0);
    updateSasCodeSnippet();
    return;
  }
  setStructureGhostOpacity(vSas, 1);
  updateSasCodeSnippet();
}

// =========================================================================
// SECTION 3: DYNAMIC FEATURE LAYER LOADER & ON-THE-FLY SWITCHER
// =========================================================================
let vFeatures = null;
let activeFeatureKey = 'score';
let featureCloudSeqSynced = 0;
let featLastTarget = null;

function renderPackUi() {
  const grid = document.getElementById('packGrid');
  grid.innerHTML = '';
  for (const p of FEATURE_PACKS) {
    const st = state.packState.get(p.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pack-btn' + (st && st.loaded ? ' loaded' : '');
    btn.dataset.pack = p.id;
    const badgeText = st && st.loaded ? `Loaded (${Math.round(st.totalMs)} ms)` : `Fetch (${p.sizeKb} KB)`;
    btn.innerHTML = `
      <span class="pk-top"><span>${p.label}</span><span class="pk-state">${badgeText}</span></span>
      <span class="pk-meta">${p.cols} cols · ${p.desc}</span>
    `;
    btn.addEventListener('click', () => { void handleLoadPackClick(p.id); });
    grid.appendChild(btn);
  }

  // Update quick chip dots & active states
  document.querySelectorAll('#featChips button').forEach((ch) => {
    const key = ch.dataset.key;
    const meta = FEATURE_META[key];
    const loaded = !meta || meta.pack === 'custom' ? !!state.channels[key] : !!(state.packState.get(meta.pack)?.loaded);
    ch.classList.toggle('loaded', loaded);
    ch.classList.toggle('active', key === activeFeatureKey);
  });

  // Update <select id="featFilterCh"> with only loaded numeric channels
  const fSel = document.getElementById('featFilterCh');
  const prevFilter = fSel.value;
  fSel.innerHTML = '<option value="">No Cross-Filter</option>';
  for (const key of Object.keys(state.channels)) {
    const meta = FEATURE_META[key];
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = meta ? `${meta.label} (${key})` : key;
    fSel.appendChild(opt);
  }
  if (prevFilter && state.channels[prevFilter]) fSel.value = prevFilter;
}

function buildFeatureDropdown() {
  const sel = document.getElementById('featSelect');
  sel.innerHTML = '';
  const groups = new Map();
  for (const [key, meta] of Object.entries(FEATURE_META)) {
    if (meta.pack === 'custom' && !state.channels[key]) continue;
    if (!groups.has(meta.pack)) groups.set(meta.pack, []);
    groups.get(meta.pack).push([key, meta]);
  }
  for (const [pack, items] of groups) {
    const og = document.createElement('optgroup');
    og.label = `Pack: ${pack}`;
    for (const [key, meta] of items) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = `${meta.label} [${key}]`;
      og.appendChild(opt);
    }
    sel.appendChild(og);
  }
  sel.value = activeFeatureKey;
}

function buildQuickChips() {
  const wrap = document.getElementById('featChips');
  wrap.innerHTML = '';
  for (const qc of QUICK_CHIPS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.dataset.key = qc.key;
    btn.innerHTML = `<span class="dot"></span>${qc.label}`;
    btn.addEventListener('click', () => { void switchFeatureLayer(qc.key); });
    wrap.appendChild(btn);
  }
}

async function handleLoadPackClick(packId) {
  const t0 = performance.now();
  await ensurePackLoaded(packId);
  syncFeatureCloudChannels();
  await updateFeatureDisplay();
  document.getElementById('s-features').textContent =
    `Loaded pack "${packId}" in ${(performance.now() - t0).toFixed(1)} ms (${Object.keys(state.channels).length} channels registered). Switch features on the fly above.`;
}

function syncFeatureCloudChannels() {
  if (!vFeatures) return;
  if (featureCloudSeqSynced === state.channelVersion) return;
  const prevSum = vFeatures.getPointCloudSummary('feat');
  const prevFilterCh = prevSum ? prevSum.filterChannel : null;
  const prevFilterRange = prevSum ? prevSum.filterRange : null;
  vFeatures.setPointCloud('feat', makeCloudSpec({
    activeChannel: activeFeatureKey,
    shape: 'surfel',
    radius: 0.42,
    opacity: 0.94,
    colorMode: FEATURE_META[activeFeatureKey]?.isCategorical ? 'category' : 'scalar',
    activeCategory: activeFeatureKey === 'derived.dominantPharmacophore' ? 'pharmacophore' : 'pocket',
    filterChannel: prevFilterCh,
    filterRange: prevFilterRange,
  }));
  featureCloudSeqSynced = state.channelVersion;
}

async function switchFeatureLayer(key) {
  const meta = FEATURE_META[key] || { label: key, pack: 'custom', cmap: 'reds', range: 'p2p98', desc: '' };
  if (meta.pack && meta.pack !== 'custom' && !(state.packState.get(meta.pack)?.loaded)) {
    document.getElementById('tag-features').textContent = `Fetching ${meta.pack} pack...`;
    await ensurePackLoaded(meta.pack);
  }
  if (key === 'custom.druggability' && !state.channels['custom.druggability']) {
    await computeCustomCompositeLayer();
    return;
  }
  activeFeatureKey = key;
  document.getElementById('featSelect').value = key;
  renderPackUi();
  syncFeatureCloudChannels();
  await updateFeatureDisplay();
}

async function computeCustomCompositeLayer() {
  await ensurePackLoaded('hydrophobicity');
  await ensurePackLoaded('geometry');
  const score = state.channels.score;
  const prot = state.channels['protrusion.protrusion'];
  const hyd = state.channels['chem.hydrophobic'];
  const stS = state.channelStats.get('score');
  const stP = state.channelStats.get('protrusion.protrusion');
  const stH = state.channelStats.get('chem.hydrophobic');
  const comp = new Float32Array(state.nSas);
  const sSpan = Math.max(1e-6, stS.p98 - stS.p2);
  const pSpan = Math.max(1e-6, stP.p98 - stP.p2);
  const hSpan = Math.max(1e-6, stH.p98 - stH.p2);
  for (let i = 0; i < state.nSas; i++) {
    const a = Math.max(0, Math.min(1, (score[i] - stS.p2) / sSpan));
    const b = Math.max(0, Math.min(1, (prot[i] - stP.p2) / pSpan));
    const c = Math.max(0, Math.min(1, (hyd[i] - stH.p2) / hSpan));
    comp[i] = Math.pow(a * b * c, 1 / 3);
  }
  state.channels['custom.druggability'] = comp;
  state.channelStats.set('custom.druggability', computeChannelStats(comp, state.pocketIds));
  state.channelVersion++;
  buildFeatureDropdown();
  activeFeatureKey = 'custom.druggability';
  document.getElementById('featSelect').value = activeFeatureKey;
  renderPackUi();
  syncFeatureCloudChannels();
  await updateFeatureDisplay();
}

let pharmDiscreteRegistered = false;
function ensurePharmDiscreteColormap() {
  if (pharmDiscreteRegistered) return;
  if (typeof py2Dmol !== 'undefined' && typeof py2Dmol.registerColormap === 'function') {
    const lut = new Uint8Array(256 * 4);
    const stops = [0, 1, 2, 3, 4, 5, 6].map((k) => PHARM_COLORS[k]);
    for (let i = 0; i < 256; i++) {
      const cls = Math.min(stops.length - 1, Math.round((i / 255) * (stops.length - 1)));
      const h = stops[cls].slice(1);
      lut[i * 4] = parseInt(h.slice(0, 2), 16);
      lut[i * 4 + 1] = parseInt(h.slice(2, 4), 16);
      lut[i * 4 + 2] = parseInt(h.slice(4, 6), 16);
      lut[i * 4 + 3] = 255;
    }
    py2Dmol.registerColormap('pharmDiscrete', lut);
    pharmDiscreteRegistered = true;
  }
}

async function updateFeatureDisplay() {
  if (!vFeatures) return;
  ensurePharmDiscreteColormap();
  const key = activeFeatureKey;
  const meta = FEATURE_META[key] || { label: key, cmap: 'reds', range: 'p2p98', desc: '' };
  const isPharm = key === 'derived.dominantPharmacophore';
  const target = getSegVal('featTargetSeg');
  const cmapSel = document.getElementById('featCmap').value;
  const cmap = cmapSel === 'auto' ? (meta.cmap || 'reds') : cmapSel;
  const rangeSel = document.getElementById('featRangeMode').value;
  const { vmin, vmax } = computeRangeForFeature(key, rangeSel);
  const stats = state.channelStats.get(key);

  // Filter state
  const fCh = document.getElementById('featFilterCh').value || null;
  const fSlider = parseFloat(document.getElementById('featFilterMin').value);
  let filterRange = null;
  if (fCh && fSlider > 0 && state.channelStats.has(fCh)) {
    const fst = state.channelStats.get(fCh);
    const thresh = fst.min + fSlider * (fst.p98 - fst.min);
    filterRange = [thresh, fst.max + 1];
    document.getElementById('featFilterMinVal').textContent = `${thresh.toFixed(2)}+`;
  } else {
    document.getElementById('featFilterMinVal').textContent = 'off';
  }

  const isCat = !!meta.isCategorical && target === 'surfels';
  const sub = getPocketSubsetData();
  const pal = pocketPalette();

  // Sync cross-filter and channel on the feature cloud
  vFeatures.updatePointCloudStyle('feat', {
    activeChannel: key,
    activeCategory: isPharm ? 'pharmacophore' : 'pocket',
    colorMode: isCat ? 'category' : 'scalar',
    colormap: cmap,
    vmin,
    vmax,
    filterChannel: filterRange ? fCh : null,
    filterRange,
  });

  const tProj0 = performance.now();
  if (target === 'surfels') {
    vFeatures.clearSurface();
    featLastTarget = 'surfels';
    setStructureGhostOpacity(vFeatures, 0);
    vFeatures.removePointCloud('feat-pockets-overlay');
    vFeatures.updatePointCloudStyle('feat', { visible: true, shape: 'surfel', radius: 0.44, opacity: 0.95 });
    document.getElementById('pillProj').textContent = 'IDW project: n/a (surfels)';
  } else {
    if (featLastTarget !== target) setStructureGhostOpacity(vFeatures, 1);
    const hideCart = target !== 'fresnel';
    const nextSurfStyle = target === 'fresnel' ? 'fresnel' : 'shaded';
    const nextSurfOp = target === 'fresnel' ? 0.70 : 1.0;
    if (!vFeatures.getSurface() || featLastTarget === 'surfels' || featLastTarget === null) {
      await vFeatures.setSurface({
        style: nextSurfStyle,
        opacity: nextSurfOp,
        preset: 'standard',
        hideCartoon: hideCart,
      });
    } else if (featLastTarget !== target) {
      vFeatures.updateSurfaceStyle({
        style: nextSurfStyle,
        opacity: nextSurfOp,
        hideCartoon: hideCart,
      });
    }
    featLastTarget = target;
    if (target === 'surf-pockets') {
      vFeatures.updatePointCloudStyle('feat', { visible: false });
      vFeatures.setPointCloud('feat-pockets-overlay', {
        positions: sub.positions,
        normals: sub.normals,
        channels: { score: sub.score },
        categories: { pocket: { ids: sub.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
        activeCategory: 'pocket',
        colorMode: 'category',
        shape: 'sphere',
        radius: 0.34,
        opacity: 0.90,
      });
    } else {
      vFeatures.removePointCloud('feat-pockets-overlay');
      vFeatures.updatePointCloudStyle('feat', { visible: false });
    }
    const projOpts = isPharm
      ? { colormap: 'pharmDiscrete', vmin: 0, vmax: 6, maxNeighbors: 1 }
      : { colormap: cmap, vmin, vmax };
    const proj = await vFeatures.projectPointCloudToSurface('feat', key, projOpts);
    const projMs = performance.now() - tProj0;
    document.getElementById('pillProj').textContent = `IDW project: ${projMs.toFixed(1)} ms (${proj ? proj.values.length : 0} verts)`;
  }

  document.getElementById('pillFetch').textContent = `fetch: ${state.lastFetchMs} ms`;
  document.getElementById('pillParse').textContent = `parse: ${state.lastParseMs} ms`;
  document.getElementById('tag-features').textContent = `${meta.label} (${isPharm ? 'pharmacophore' : cmap})`;
  document.getElementById('featLegendTitle').textContent = `${meta.label} (${key})`;
  document.getElementById('featDesc').textContent = meta.desc || '';
  document.getElementById('featPocketContrast').textContent = stats
    ? `Pocket 1 mean: ${stats.p1Mean.toFixed(3)} | Surface mean: ${stats.bgMean.toFixed(3)}`
    : '';

  const catLegendEl = document.getElementById('featCatLegend');
  if (meta.isCategorical && isPharm) {
    document.getElementById('featLegendBar').style.display = 'none';
    document.getElementById('featLegendTicks').style.display = 'none';
    catLegendEl.style.display = 'flex';
    catLegendEl.innerHTML = Object.entries(PHARM_LABELS).map(([id, lbl]) =>
      `<span><span class="swatch" style="background:${PHARM_COLORS[id]}"></span> ${lbl}</span>`
    ).join('');
  } else {
    catLegendEl.style.display = 'none';
    document.getElementById('featLegendBar').style.display = 'block';
    document.getElementById('featLegendTicks').style.display = 'flex';
    document.getElementById('featLegendBar').style.background = cmapCssGradient(cmap);
    document.getElementById('featTickMin').textContent = vmin.toFixed(2);
    document.getElementById('featTickMid').textContent = ((vmin + vmax) * 0.5).toFixed(2);
    document.getElementById('featTickMax').textContent = vmax.toFixed(2);
  }

  const loadedList = FEATURE_PACKS.filter((p) => state.packState.get(p.id)?.loaded).map((p) => p.id);
  const featPackFile = meta.pack && meta.pack !== 'core' && meta.pack !== 'custom'
    ? `layers/${meta.pack}.csv.gz`
    : null;
  const featLoads = key === 'custom.druggability'
    ? { pred: target === 'surf-pockets', points: true, packUrls: ['layers/hydrophobicity.csv.gz', 'layers/geometry.csv.gz'] }
    : { pred: target === 'surf-pockets', points: true, packUrl: featPackFile };
  let featClouds = [];
  if (target === 'surfels') {
    featClouds = [{
      kind: 'sas-all',
      id: 'feat',
      needsNormals: true,
      shape: 'surfel',
      radius: 0.44,
      opacity: 0.95,
      colorMode: isCat ? 'category' : 'scalar',
      activeChannel: key,
      colormap: cmap,
      vmin,
      vmax,
      filterChannel: filterRange ? fCh : null,
      filterRange,
      showBg: true,
    }];
  } else {
    featClouds = [{ kind: 'sas-hidden-proj', id: 'feat', activeChannel: key, visible: false }];
    if (target === 'surf-pockets') {
      featClouds.push({ kind: 'sas-pockets', id: 'feat-pockets-overlay', shape: 'sphere', radius: 0.34, opacity: 0.90, colorMode: 'category' });
    }
  }
  const projSpec = target === 'surfels'
    ? null
    : (isPharm
      ? { cloud: 'feat', channel: key, colormap: 'pharmDiscrete', vmin: 0, vmax: 6, maxNeighbors: 1 }
      : { cloud: 'feat', channel: key, colormap: cmap, vmin, vmax });
  renderHighlightedCode(document.getElementById('code-features'), buildSelfContainedCode({
    title: `Feature Layer: ${meta.label} (${isPharm ? 'pharmacophore' : cmap})`,
    loads: featLoads,
    customColormap: isPharm && target !== 'surfels'
      ? { name: 'pharmDiscrete', lutDiscrete: true, stops: [0, 1, 2, 3, 4, 5, 6].map((k) => PHARM_COLORS[k]) }
      : null,
    colorMode: target === 'fresnel' ? 'steel' : 'none',
    showHta: target !== 'surfels' && target !== 'surf-only',
    showMetals: target !== 'surfels' && target !== 'surf-only',
    hideStructure: target === 'surfels',
    surface: target === 'surfels'
      ? { clear: true }
      : {
        style: target === 'fresnel' ? 'fresnel' : 'shaded',
        opacity: target === 'fresnel' ? 0.70 : 1.0,
        preset: 'standard',
        hideCartoon: target !== 'fresnel',
        excludeLigands: true,
      },
    clouds: featClouds,
    heroView: true,
    project: projSpec,
  }));

  const featGallery = recipeGalleries.get('features');
  if (featGallery) {
    const featMap = {
      'score': 'score',
      'chem.hydrophatyIndex': 'hydropathy',
      'derived.netCharge': 'net-charge',
      'protrusion.protrusion': 'protrusion',
    };
    featGallery.setActive(featMap[key] || '');
  }

  document.getElementById('s-features').textContent =
    `Active: ${key} | range=[${vmin.toFixed(2)}, ${vmax.toFixed(2)}] | cmap=${cmap} | loadedPacks=${loadedList.length}/6 (${Object.keys(state.channels).length} channels)`;
}

async function applyFeatureRecipe(recipeId) {
  const map = {
    score: { key: 'score', target: 'surf-only', cmap: 'reds', range: 'p2p98' },
    hydropathy: { key: 'chem.hydrophatyIndex', target: 'surf-only', cmap: 'coolwarm', range: 'symmetric' },
    'net-charge': { key: 'derived.netCharge', target: 'surf-only', cmap: 'rwb', range: 'symmetric' },
    protrusion: { key: 'protrusion.protrusion', target: 'surf-only', cmap: 'coolwarm', range: 'auto' },
  };
  const cfg = map[recipeId];
  if (!cfg) return;
  setSegActive('featTargetSeg', cfg.target);
  document.getElementById('featCmap').value = cfg.cmap;
  document.getElementById('featRangeMode').value = cfg.range;
  document.getElementById('featFilterMin').value = '0';
  await switchFeatureLayer(cfg.key);
}

// =========================================================================
// SECTION 4: GAUSSIAN SURFACE STYLING & IDW PROJECTION TUNING
// =========================================================================
let vSurfLab = null;
let slabAtomMode = 'B';
let slabColorSrc = 'idw-score';
let slabCloudVer = 0;
let slabOrientP1 = false;
let slabLastProjSig = '';
let slabLastValidPct = 100;
let slabLastProjRange = { vmin: 0.02, vmax: 0.26 };

async function mountSurfLabViewer(remountAtomMode) {
  const wrap = document.getElementById('v-surf-lab');
  const keepHeavy = slabAtomMode === 'B';
  if (remountAtomMode || !vSurfLab) {
    if (vSurfLab && vSurfLab.dispose) {
      const idx = allViewers.indexOf(vSurfLab);
      if (idx >= 0) allViewers.splice(idx, 1);
      vSurfLab.dispose();
    }
    wrap.innerHTML = '';
    const frameInput = (keepHeavy ? state.baseFrames : state.baseFramesLite) || state.cifText;
    vSurfLab = py2Dmol.show(wrap, frameInput, showOpts(wrap, { keepHeavyAtoms: keepHeavy }));
    allViewers.push(vSurfLab);
    ensureCartoonGpuStyle(vSurfLab);
    applyPositionColorsFast(vSurfLab, 'steel', null, getContextColorOverrides(true, true));
    applyHeroView(vSurfLab);
    vSurfLab.setPointCloud('slab-cloud', makeCloudSpec({ visible: false, reproject: false }));
    slabCloudVer = state.channelVersion;
    slabLastProjSig = '';
  }
  await updateSurfLab(true);
}

function updateSurfLabStyleOnly() {
  if (!vSurfLab || !vSurfLab.getSurface()) {
    void updateSurfLab(false);
    return;
  }
  const style = getSegVal('slabStyleSeg');
  const opacity = parseFloat(document.getElementById('slabOpacity').value);
  const hideCartoon = document.getElementById('slabHideCartoon').checked;
  const preset = document.getElementById('slabPreset').value;
  const solidSteelHex = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
  vSurfLab.updateSurfaceStyle({
    style,
    opacity,
    hideCartoon,
    colorMode: slabColorSrc.startsWith('idw') ? 'scalar' : (slabColorSrc === 'solid-ao' ? 'solid' : 'residue'),
    solidColor: solidSteelHex,
  });
  document.getElementById('tag-surf-lab').textContent = `Style: ${style} | Mode ${slabAtomMode} | ${preset}`;
}

async function updateSurfLab(remesh) {
  if (!vSurfLab) return;
  const style = getSegVal('slabStyleSeg');
  const opacity = parseFloat(document.getElementById('slabOpacity').value);
  const hideCartoon = document.getElementById('slabHideCartoon').checked;
  const preset = document.getElementById('slabPreset').value;
  const excludeLigands = document.getElementById('slabExcludeLig').checked;
  const cutoff = parseFloat(document.getElementById('slabCutoff').value);
  const power = parseFloat(document.getElementById('slabPower').value);
  const maxNeighbors = parseInt(document.getElementById('slabMaxK').value, 10);

  if (slabColorSrc === 'idw-prot' && !(state.packState.get('geometry')?.loaded)) {
    await ensurePackLoaded('geometry');
  }
  if (slabCloudVer !== state.channelVersion) {
    vSurfLab.setPointCloud('slab-cloud', makeCloudSpec({ visible: false, reproject: false }));
    slabCloudVer = state.channelVersion;
    slabLastProjSig = '';
  }

  const solidSteelHex = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
  const tBuild = performance.now();
  if (remesh || !vSurfLab.getSurface()) {
    slabLastProjSig = '';
    await vSurfLab.setSurface({
      style,
      opacity,
      hideCartoon,
      preset,
      softProbe: preset === 'sas',
      excludeLigands,
      colorMode: slabColorSrc.startsWith('idw') ? 'scalar' : (slabColorSrc === 'solid-ao' ? 'solid' : 'residue'),
      solidColor: solidSteelHex,
    });
  } else {
    vSurfLab.updateSurfaceStyle({
      style,
      opacity,
      hideCartoon,
      colorMode: slabColorSrc.startsWith('idw') ? 'scalar' : (slabColorSrc === 'solid-ao' ? 'solid' : 'residue'),
      solidColor: solidSteelHex,
    });
  }
  const buildMs = performance.now() - tBuild;

  let projMs = 0;
  let validPct = 100;
  let projRange = { vmin: 0.02, vmax: 0.26 };
  const idwCmap = slabColorSrc === 'idw-prot' ? 'coolwarm' : 'reds';
  const idwChannel = slabColorSrc === 'idw-prot' ? 'protrusion.protrusion' : 'score';
  const sCur = vSurfLab.getSurface();
  const meshSig = sCur ? `${sCur.vertexCount}:${sCur.triCount}:${slabAtomMode}:${preset}:${excludeLigands}` : '';
  const projSig = `${meshSig}|${slabColorSrc}|${cutoff}|${power}|${maxNeighbors}|${slabCloudVer}`;
  if (slabColorSrc === 'idw-score' || slabColorSrc === 'idw-prot') {
    if (remesh || projSig !== slabLastProjSig) {
      applyPositionColorsFast(vSurfLab, 'steel', null, getContextColorOverrides(true, true));
      projRange = computeRangeForFeature(idwChannel, 'auto');
      const tP = performance.now();
      const res = await vSurfLab.projectPointCloudToSurface('slab-cloud', idwChannel, {
        sync: true,
        colormap: idwCmap,
        vmin: projRange.vmin,
        vmax: projRange.vmax,
        cutoff,
        power,
        maxNeighbors,
      });
      projMs = performance.now() - tP;
      if (res && res.valid) {
        let vc = 0;
        for (let i = 0; i < res.valid.length; i++) if (res.valid[i] > 0) vc++;
        validPct = (vc / Math.max(1, res.valid.length)) * 100;
      }
      slabLastProjSig = projSig;
      slabLastValidPct = validPct;
      slabLastProjRange = projRange;
    } else {
      validPct = slabLastValidPct;
      projRange = slabLastProjRange;
    }
  } else if (slabColorSrc === 'res-pocket') {
    slabLastProjSig = '';
    applyPositionColorsFast(vSurfLab, 'steel', buildResidueProbColorMap(true), getContextColorOverrides(true, true));
  } else if (slabColorSrc === 'res-prob') {
    slabLastProjSig = '';
    applyPositionColorsFast(vSurfLab, 'steel', buildResidueProbColorMap(false), getContextColorOverrides(true, true));
  } else {
    slabLastProjSig = '';
    applyPositionColorsFast(vSurfLab, 'steel', null, getContextColorOverrides(true, true));
  }

  const s = vSurfLab.getSurface();
  const occ = window.py2dmolCartoonGPU && window.py2dmolCartoonGPU.occStats ? window.py2dmolCartoonGPU.occStats() : {};
  document.getElementById('tag-surf-lab').textContent = `Style: ${style} | Mode ${slabAtomMode} | ${preset}`;
  document.getElementById('s-surf-lab').textContent = [
    `Mesh: ${s ? `${s.vertexCount} verts, ${s.triCount} tris` : 'off'} | Mode=${slabAtomMode} (${slabAtomMode === 'B' ? '2999 heavy atoms' : 'Mode A CA'}) | exclLig=${excludeLigands}`,
    `Timing: build/update=${buildMs.toFixed(1)} ms | IDW proj=${projMs.toFixed(1)} ms | coverage=${validPct.toFixed(1)}% (cut=${cutoff}A, pow=${power}, maxK=${maxNeighbors}) | occAllocs=${occ.occAllocs ?? 0}`,
  ].join('\n');

  const needSlabCloud = slabColorSrc.startsWith('idw') || slabOrientP1;
  renderHighlightedCode(document.getElementById('code-surf-lab'), buildSelfContainedCode({
    title: `Gaussian Surface & IDW Tuning (Mode ${slabAtomMode})`,
    keepHeavyAtoms: slabAtomMode === 'B',
    loads: {
      pred: slabColorSrc === 'res-pocket',
      res: slabColorSrc === 'res-prob',
      points: needSlabCloud,
      packUrl: slabColorSrc === 'idw-prot' ? 'layers/geometry.csv.gz' : null,
    },
    colorMode: slabColorSrc === 'res-pocket' ? 'pocket-res' : (slabColorSrc === 'res-prob' ? 'res-prob' : 'steel'),
    showHta: !hideCartoon,
    showMetals: !hideCartoon,
    heroView: !slabOrientP1,
    orient: slabOrientP1 ? { cloud: 'slab-cloud', pocket: 1, padding: 1.4 } : null,
    surface: {
      style,
      opacity,
      preset,
      softProbe: preset === 'sas',
      colorMode: slabColorSrc.startsWith('idw') ? 'scalar' : (slabColorSrc === 'solid-ao' ? 'solid' : 'residue'),
      solidColor: solidSteelHex,
      hideCartoon,
      excludeLigands,
    },
    clouds: needSlabCloud
      ? [{ kind: 'sas-hidden-proj', id: 'slab-cloud', activeChannel: idwChannel, visible: false }]
      : [],
    project: slabColorSrc.startsWith('idw')
      ? { cloud: 'slab-cloud', channel: idwChannel, colormap: idwCmap, vmin: projRange.vmin, vmax: projRange.vmax, cutoff, power, maxNeighbors }
      : null,
  }));
}

async function applySurfLabRecipe(recipeId) {
  const map = {
    'modeb-idw': { style: 'shaded', opacity: 1.0, hideCartoon: true, preset: 'standard', mode: 'B', excludeLig: true, colorSrc: 'idw-score', cutoff: 5.5, power: 2.5, maxK: 12 },
    'fresnel-hta': { style: 'fresnel', opacity: 0.44, hideCartoon: false, preset: 'standard', mode: 'B', excludeLig: false, colorSrc: 'res-pocket', cutoff: 6.5, power: 2.0, maxK: 12, orientP1: true },
    'sas-buried': { style: 'shaded', opacity: 1.0, hideCartoon: true, preset: 'sas', mode: 'B', excludeLig: true, colorSrc: 'idw-prot', cutoff: 6.5, power: 2.0, maxK: 14 },
    'silhouette-prob': { style: 'silhouette', opacity: 0.72, hideCartoon: false, preset: 'standard', mode: 'B', excludeLig: true, colorSrc: 'res-prob', cutoff: 6.5, power: 2.0, maxK: 12 },
  };
  const cfg = map[recipeId];
  if (!cfg) return;
  slabOrientP1 = !!cfg.orientP1;
  const modeChanged = slabAtomMode !== cfg.mode;
  slabAtomMode = cfg.mode;
  slabColorSrc = cfg.colorSrc;
  setSegActive('slabStyleSeg', cfg.style);
  document.getElementById('slabOpacity').value = String(cfg.opacity);
  document.getElementById('slabOpacityVal').textContent = cfg.opacity.toFixed(2);
  document.getElementById('slabHideCartoon').checked = cfg.hideCartoon;
  document.getElementById('slabPreset').value = cfg.preset;
  document.getElementById('slabExcludeLig').checked = cfg.excludeLig;
  setSegActive('slabAtomModeSeg', slabAtomMode);
  setSegActive('slabColorSrcSeg', slabColorSrc);
  document.getElementById('slabCutoff').value = String(cfg.cutoff);
  document.getElementById('slabCutoffVal').textContent = `${cfg.cutoff.toFixed(1)} A`;
  document.getElementById('slabPower').value = String(cfg.power);
  document.getElementById('slabPowerVal').textContent = cfg.power.toFixed(1);
  document.getElementById('slabMaxK').value = String(cfg.maxK);
  document.getElementById('slabMaxKVal').textContent = String(cfg.maxK);

  const g = recipeGalleries.get('surfLab');
  if (g) g.setActive(recipeId);
  if (modeChanged) await mountSurfLabViewer(true);
  else await updateSurfLab(true);
  if (cfg.orientP1 && vSurfLab) {
    vSurfLab.orientToPocket('slab-cloud', 1, { animate: true, padding: 1.4, category: 'pocket' });
  }
}

// =========================================================================
// SECTION 5: SYNCHRONIZED 3-UP MULTI-VIEW COMPARISON
// =========================================================================
let vCmpA = null, vCmpB = null, vCmpC = null;
let cmpSyncHandle = null;
let cmpAutoUpgraded = false;

const CMP_FEATURES = [
  { key: 'score', label: 'Ligandability Score (core)' },
  { key: 'chem.hydrophatyIndex', label: 'Hydropathy Index (hydrophobicity)' },
  { key: 'protrusion.protrusion', label: 'Cavity Buriedness (geometry)' },
  { key: 'atom_table.apRawValids', label: 'Ligand-Binding Propensity (propensity)' },
  { key: 'derived.apValidRatio', label: 'Binding Propensity Ratio (propensity)' },
  { key: 'derived.netCharge', label: 'Net Charge Pos-Neg (electrostatics)' },
  { key: 'volsite.vsHydrophobic', label: 'VolSite Hydrophobic (volsite)' },
  { key: 'volsite.vsAromatic', label: 'VolSite Aromatic (volsite)' },
  { key: 'bfactor.bfactor', label: 'B-Factor Mobility (geometry)' },
  { key: 'derived.dominantPharmacophore', label: 'VolSite Pharmacophore Surfels (volsite)' },
];

function populateCmpSelects() {
  for (const id of ['cmpSelectB', 'cmpSelectC']) {
    const sel = document.getElementById(id);
    sel.innerHTML = '';
    for (const item of CMP_FEATURES) {
      const opt = document.createElement('option');
      opt.value = item.key;
      opt.textContent = item.label;
      sel.appendChild(opt);
    }
  }
  // Default Pane B & C to Hydropathy Index & Cavity Buriedness
  document.getElementById('cmpSelectB').value = 'chem.hydrophatyIndex';
  document.getElementById('cmpSelectC').value = 'protrusion.protrusion';
}

async function renderCmpPane(viewer, featureKey) {
  if (!viewer) return;
  const meta = FEATURE_META[featureKey] || { pack: 'core', cmap: 'reds', range: 'p2p98' };
  const packId = meta.pack || 'core';
  const isLoaded = !!(state.packState.get(packId)?.loaded);
  const activeKey = isLoaded ? featureKey : 'score';
  const activeMeta = FEATURE_META[activeKey] || FEATURE_META.score;
  const { vmin, vmax } = computeRangeForFeature(activeKey, 'auto');

  if (activeMeta.isCategorical) {
    viewer.clearSurface();
    setStructureGhostOpacity(viewer, 0);
    viewer.setPointCloud('cmp-cloud', makeCloudSpec({
      shape: 'surfel',
      radius: 0.42,
      opacity: 0.94,
      colorMode: 'category',
      activeCategory: 'pharmacophore',
      visible: true,
      reproject: false,
    }));
    viewer._cmpMode = 'cat';
    viewer._cmpCloudVer = state.channelVersion;
  } else {
    const modeChanged = viewer._cmpMode !== 'scalar';
    if (modeChanged) setStructureGhostOpacity(viewer, 1);
    if (modeChanged || viewer._cmpCloudVer !== state.channelVersion || !viewer._pointLayers?.has('cmp-cloud')) {
      viewer.setPointCloud('cmp-cloud', makeCloudSpec({ visible: false, reproject: false }));
      viewer._cmpCloudVer = state.channelVersion;
    }
    if (modeChanged || !viewer.getSurface()) {
      await viewer.setSurface({ style: 'shaded', opacity: 1.0, preset: 'standard', hideCartoon: true });
    }
    viewer._cmpMode = 'scalar';
    await viewer.projectPointCloudToSurface('cmp-cloud', activeKey, {
      colormap: activeMeta.cmap || 'reds',
      vmin,
      vmax,
    });
  }
}

function updateCompareCodeSnippet() {
  const codeEl = document.getElementById('code-compare');
  if (!codeEl) return;
  const bg = isDarkTheme ? 'black' : 'white';
  const steelHex = proteinBaseHex();
  const pal = pocketPalette();
  const bKey = document.getElementById('cmpSelectB')?.value || 'chem.hydrophatyIndex';
  const cKey = document.getElementById('cmpSelectC')?.value || 'protrusion.protrusion';
  const bMeta = FEATURE_META[bKey] || { pack: 'core', cmap: 'reds' };
  const cMeta = FEATURE_META[cKey] || { pack: 'core', cmap: 'reds' };
  const bPack = bMeta.pack || 'core';
  const cPack = cMeta.pack || 'core';
  const packFiles = new Map([['core', 'layers/core.csv.gz']]);
  for (const pk of FEATURE_PACKS) packFiles.set(pk.id, pk.url);
  const extraPacks = [];
  if (bPack !== 'core' && packFiles.has(bPack)) extraPacks.push(packFiles.get(bPack));
  if (cPack !== 'core' && cPack !== bPack && packFiles.has(cPack)) extraPacks.push(packFiles.get(cPack));
  const bRange = computeRangeForFeature(bKey, 'auto');
  const cRange = computeRangeForFeature(cKey, 'auto');
  const needPharm = bKey === 'derived.dominantPharmacophore' || cKey === 'derived.dominantPharmacophore';
  const needNet = bKey === 'derived.netCharge' || cKey === 'derived.netCharge';
  const needRatio = bKey === 'derived.apValidRatio' || cKey === 'derived.apValidRatio';

  const lines = [
    `// Self-sufficient py2Dmol script: 3-Up Synchronized P2Rank Comparison`,
    `const BASE = 'data/p2rank-1fbl/';`,
    `const loadText = async (u) => {`,
    `  const r = await fetch(u);`,
    `  if (!u.endsWith('.gz')) return await r.text();`,
    `  const b = new Uint8Array(await r.arrayBuffer());`,
    `  if (!(b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b)) return new TextDecoder().decode(b);`,
    `  return await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).text();`,
    `};`,
    `const parseCsv = (t) => {`,
    `  const rows = t.trim().split(/\\r?\\n/), h = rows[0].split(',').map((s) => s.trim());`,
    `  return rows.slice(1).filter(Boolean).map((ln) => {`,
    `    const c = ln.split(','); return Object.fromEntries(h.map((k, i) => [k, (c[i] || '').trim()]));`,
    `  });`,
    `};`,
    ``,
    `const [cifText, predCsv, coreCsv${extraPacks.map((_, i) => `, packCsv${i}`).join('')}] = await Promise.all([`,
    `  loadText(BASE + '1fbl.cif.gz'),`,
    `  loadText(BASE + '1fbl.cif_predictions.csv'),`,
    `  loadText(BASE + 'layers/core.csv.gz'),`,
    ...extraPacks.map((u) => `  loadText(BASE + '${u}'),`),
    `]);`,
    ``,
    `// Share one WebGL2 scratch context across all three viewers in .tri-viewers`,
    `const triEl = document.querySelector('.tri-viewers');`,
    `const sharedOpts = {`,
    `  width: 380,`,
    `  height: 420,`,
    `  bg: '${bg}',`,
    `  style: 'richardson',`,
    `  biounit: false,`,
    `  keepHeavyAtoms: true,`,
    `  rendering: {`,
    `    gpuDirectGroup: triEl,`,
    `    gpuDirectMode: 'auto',`,
    `  },`,
    `};`,
    `const vCmpA = py2Dmol.show(document.getElementById('v-cmp-a'), cifText, sharedOpts);`,
    `const vCmpB = py2Dmol.show(document.getElementById('v-cmp-b'), cifText, sharedOpts);`,
    `const vCmpC = py2Dmol.show(document.getElementById('v-cmp-c'), cifText, sharedOpts);`,
    ``,
    `const objA = vCmpA.objectsData[vCmpA.currentObjectName];`,
    `const frA = objA.frames[0];`,
    `const protPos = [], htaPos = [], metalPos = [];`,
    `frA.position_types.forEach((t, i) => { if (t === 'P') protPos.push(i); });`,
    `frA.position_names.forEach((n, i) => {`,
    `  if (n === 'HTA') htaPos.push(i);`,
    `  else if (n === 'ZN' || n === 'CA') metalPos.push(i);`,
    `});`,
    `const paintContext = (viewer, byColor) => {`,
    `  viewer.batch(() => {`,
    `    viewer.setColor('chain');`,
    `    if (protPos.length) viewer.setColor('${steelHex}', { positions: protPos });`,
    `    for (const [hex, positions] of Object.entries(byColor || {})) {`,
    `      if (positions.length) viewer.setColor(hex, { positions });`,
    `    }`,
    `    if (htaPos.length) viewer.setColor('#b8326a', { positions: htaPos });`,
    `    if (metalPos.length) viewer.setColor('#2b7a78', { positions: metalPos });`,
    `  });`,
    `};`,
    ``,
    `const pockets = parseCsv(predCsv).map((r, i) => ({`,
    `  id: Number(r.rank) || i + 1,`,
    `  residueIds: String(r.residue_ids || '').split(/\\s+/).filter(Boolean),`,
    `}));`,
    `const POCKET_COLORS = ${JSON.stringify(pal)};`,
    `const labelResToIdx = new Map();`,
    `frA.chains.forEach((ch, i) => { if (frA.position_types[i] === 'P') labelResToIdx.set(ch + ':' + frA.residue_numbers[i], i); });`,
    `const resKeyToIdx = new Map();`,
    `const cifLines = cifText.split(/\\r?\\n/), cifCols = [];`,
    `let cifAtomStart = -1, inSite = false;`,
    `for (let i = 0; i < cifLines.length; i++) {`,
    `  const t = cifLines[i].trim();`,
    `  if (t.startsWith('_atom_site.')) { inSite = true; cifCols.push(t); }`,
    `  else if (inSite && (t.startsWith('ATOM ') || t.startsWith('HETATM '))) { cifAtomStart = i; break; }`,
    `  else if (inSite && t.startsWith('#')) { inSite = false; }`,
    `}`,
    `if (cifAtomStart >= 0) {`,
    `  const colOf = (k) => cifCols.indexOf('_atom_site.' + k);`,
    `  const iGrp = colOf('group_PDB'), iAlt = colOf('label_alt_id'), iComp = colOf('label_comp_id');`,
    `  const iLA = colOf('label_asym_id'), iLS = colOf('label_seq_id'), iAA = colOf('auth_asym_id'), iAS = colOf('auth_seq_id');`,
    `  for (let i = cifAtomStart; i < cifLines.length; i++) {`,
    `    const t = cifLines[i].trim();`,
    `    if (!t || t.startsWith('#') || t.startsWith('loop_') || t.startsWith('_')) { if (t.startsWith('_') && !t.startsWith('_atom_site.')) break; continue; }`,
    `    const p = t.split(/\\s+/); if (p.length < cifCols.length || p[iGrp] !== 'ATOM' || p[iComp] === 'HOH') continue;`,
    `    const alt = iAlt >= 0 ? p[iAlt] : '.'; if (alt !== '.' && alt !== '?' && alt !== 'A') continue;`,
    `    const fIdx = labelResToIdx.get(p[iLA] + ':' + p[iLS]);`,
    `    const authKey = (iAA >= 0 ? p[iAA] : p[iLA]) + '_' + (iAS >= 0 ? p[iAS] : p[iLS]);`,
    `    if (fIdx !== undefined && !resKeyToIdx.has(authKey)) resKeyToIdx.set(authKey, fIdx);`,
    `  }`,
    `} else {`,
    `  frA.chains.forEach((ch, i) => resKeyToIdx.set(ch + '_' + frA.residue_numbers[i], i));`,
    `}`,
    ``,
    `const sasRows = parseCsv(coreCsv);`,
    ...(extraPacks.length
      ? [`[${extraPacks.map((_, i) => `parseCsv(packCsv${i})`).join(', ')}].forEach((rows) => sasRows.forEach((r, i) => Object.assign(r, rows[i])));`]
      : []),
    `const sasPos = new Float32Array(sasRows.flatMap((r) => [Number(r.x), Number(r.y), Number(r.z)]));`,
    `const sasPockets = new Int32Array(sasRows.map((r) => Number(r.pocket)));`,
  ];
  if (needPharm) {
    lines.push(`const refPts = frA.heavyAtoms?.coords || frA.coords;`);
    lines.push(`const refScalar = Array.isArray(refPts[0]);`);
    lines.push(`const refCount = refScalar ? refPts.length : Math.floor(refPts.length / 3);`);
    lines.push(`const sasNormals = new Float32Array(sasRows.length * 3);`);
    lines.push(`for (let i = 0; i < sasRows.length; i++) {`);
    lines.push(`  const x = sasPos[i * 3], y = sasPos[i * 3 + 1], z = sasPos[i * 3 + 2];`);
    lines.push(`  let bestD = 1e9, nx = 0, ny = 0, nz = 1;`);
    lines.push(`  for (let a = 0; a < refCount; a++) {`);
    lines.push(`    const rx = refScalar ? refPts[a][0] : refPts[a * 3], ry = refScalar ? refPts[a][1] : refPts[a * 3 + 1], rz = refScalar ? refPts[a][2] : refPts[a * 3 + 2];`);
    lines.push(`    const dx = x - rx, dy = y - ry, dz = z - rz, d = dx * dx + dy * dy + dz * dz;`);
    lines.push(`    if (d < bestD) { bestD = d; nx = dx; ny = dy; nz = dz; }`);
    lines.push(`  }`);
    lines.push(`  const len = Math.hypot(nx, ny, nz) || 1;`);
    lines.push(`  sasNormals[i * 3] = nx / len; sasNormals[i * 3 + 1] = ny / len; sasNormals[i * 3 + 2] = nz / len;`);
    lines.push(`}`);
    lines.push(`const PHARM_CH = ['volsite.vsHydrophobic', 'volsite.vsAromatic', 'volsite.vsDonor', 'volsite.vsAcceptor', 'volsite.vsCation', 'volsite.vsAnion'];`);
    lines.push(`const PHARM_NORMS = [2.6, 0.9, 0.9, 1.0, 0.35, 0.70];`);
    lines.push(`const pharmIds = new Int32Array(sasRows.map((r) => {`);
    lines.push(`  let best = 0, bestV = 0.35;`);
    lines.push(`  PHARM_CH.forEach((k, idx) => { const v = (Number(r[k]) || 0) / PHARM_NORMS[idx]; if (v > bestV) { bestV = v; best = idx + 1; } });`);
    lines.push(`  return best;`);
    lines.push(`}));`);
    lines.push(`const PHARM_COLORS = ${JSON.stringify(PHARM_COLORS)};`);
  }
  if (needNet) {
    lines.push(`const netCharge = new Float32Array(sasRows.map((r) => Number(r['chem.posCharge']) - Number(r['chem.negCharge'])));`);
  }
  if (needRatio) {
    lines.push(`const apValidRatio = new Float32Array(sasRows.map((r) => {`);
    lines.push(`  const v = Number(r['atom_table.apRawValids']) || 0, iv = Number(r['atom_table.apRawInvalids']) || 0;`);
    lines.push(`  return (v + iv) > 1e-6 ? v / (v + iv) : 0;`);
    lines.push(`}));`);
  }
  lines.push(
    ``,
    `// Pane A: Pocket residue colors + sidechains + pocket SAS spheres + Fresnel shell`,
    `const byPockHex = {}, pocketResPos = [];`,
    `pockets.forEach((p) => p.residueIds.forEach((k) => {`,
    `  const pi = resKeyToIdx.get(k); if (pi === undefined) return;`,
    `  pocketResPos.push(pi);`,
    `  const hex = POCKET_COLORS[p.id];`,
    `  if (hex) (byPockHex[hex] = byPockHex[hex] || []).push(pi);`,
    `}));`,
    `paintContext(vCmpA, byPockHex);`,
    `vCmpA.showSidechains({ positions: pocketResPos });`,
    `const pkIdx = sasRows.map((r, i) => Number(r.pocket) > 0 ? i : -1).filter((i) => i >= 0);`,
    `vCmpA.setPointCloud('cmp-pockets', {`,
    `  positions: new Float32Array(pkIdx.flatMap((i) => [sasPos[i * 3], sasPos[i * 3 + 1], sasPos[i * 3 + 2]])),`,
    `  categories: { pocket: { ids: new Int32Array(pkIdx.map((i) => sasPockets[i])), colors: POCKET_COLORS } },`,
    `  activeCategory: 'pocket',`,
    `  colorMode: 'category',`,
    `  shape: 'sphere',`,
    `  radius: 0.40,`,
    `  opacity: 0.90,`,
    `});`,
    `await vCmpA.setSurface({ style: 'fresnel', opacity: 0.48, preset: 'standard', colorMode: 'residue' });`,
    ``,
    `const channelVals = (key) => {`,
    ...(needPharm ? [`  if (key === 'derived.dominantPharmacophore') return new Float32Array(pharmIds);`] : []),
    ...(needNet ? [`  if (key === 'derived.netCharge') return netCharge;`] : []),
    ...(needRatio ? [`  if (key === 'derived.apValidRatio') return apValidRatio;`] : []),
    `  return new Float32Array(sasRows.map((r) => Number(r[key]) || 0));`,
    `};`,
    `const mountFeaturePane = async (viewer, key, cmap, vmin, vmax) => {`,
    `  paintContext(viewer, null);`,
    ...(needPharm
      ? [
          `  if (key === 'derived.dominantPharmacophore') {`,
          `    viewer.clearSurface();`,
          `    viewer.setOpacity({ range: [0, viewer.coords.length] }, 0);`,
          `    viewer.render('hide-structure');`,
          `    viewer.setPointCloud('cmp-cloud', {`,
          `      positions: sasPos, normals: sasNormals,`,
          `      categories: { pharmacophore: { ids: pharmIds, colors: PHARM_COLORS } },`,
          `      activeCategory: 'pharmacophore', colorMode: 'category', shape: 'surfel', radius: 0.42, opacity: 0.94,`,
          `    });`,
          `    return;`,
          `  }`,
        ]
      : []),
    `  viewer.setPointCloud('cmp-cloud', {`,
    `    positions: sasPos,`,
    `    channels: { [key]: channelVals(key) },`,
    `    categories: { pocket: { ids: sasPockets } },`,
    `    activeChannel: key,`,
    `    visible: false,`,
    `  });`,
    `  await viewer.setSurface({ style: 'shaded', opacity: 1.0, preset: 'standard', hideCartoon: true });`,
    `  await viewer.projectPointCloudToSurface('cmp-cloud', key, { colormap: cmap, vmin, vmax });`,
    `};`,
    `await mountFeaturePane(vCmpB, '${bKey}', '${bMeta.cmap || 'reds'}', ${Number(bRange.vmin).toFixed(2)}, ${Number(bRange.vmax).toFixed(2)});`,
    `await mountFeaturePane(vCmpC, '${cKey}', '${cMeta.cmap || 'reds'}', ${Number(cRange.vmin).toFixed(2)}, ${Number(cRange.vmax).toFixed(2)});`,
    ``,
    `// Sync camera pose and live drag/zoom across all three viewers`,
    `vCmpA.setCamera({ v: 1, rotation: [[0.337773, 0.746473, 0.573313], [-0.119379, -0.570217, 0.812774], [0.933626, -0.342975, -0.103491]], zoom: 1.18 }, { animate: false });`,
    `const cam0 = vCmpA.getCamera();`,
    `if (cam0) {`,
    `  vCmpB.setCamera(cam0, { animate: false, silent: true, syncReason: 'camera-sync' });`,
    `  vCmpC.setCamera(cam0, { animate: false, silent: true, syncReason: 'camera-sync' });`,
    `}`,
    `const stopSync = py2Dmol.syncCameras([vCmpA, vCmpB, vCmpC], { motionMs: 160 });`,
  );
  renderHighlightedCode(codeEl, lines.join('\n'));
}

async function upgradeComparePanesOnDemand(forceResetPair = false) {
  if (!forceResetPair && cmpAutoUpgraded) return;
  cmpAutoUpgraded = true;
  const selB = document.getElementById('cmpSelectB');
  const selC = document.getElementById('cmpSelectC');
  if (forceResetPair) {
    selB.value = 'chem.hydrophatyIndex';
    selC.value = 'protrusion.protrusion';
  }
  const bKey = selB.value;
  const cKey = selC.value;
  const bPack = (FEATURE_META[bKey] || {}).pack || 'core';
  const cPack = (FEATURE_META[cKey] || {}).pack || 'core';
  await ensurePackLoaded(bPack);
  await ensurePackLoaded(cPack);
  await renderCmpPane(vCmpB, bKey);
  await renderCmpPane(vCmpC, cKey);
  refreshCompareStatus();
  updateCompareCodeSnippet();
}

function refreshCompareStatus() {
  if (!vCmpA) return;
  const cam = vCmpA.getCamera();
  const bKey = document.getElementById('cmpSelectB').value;
  const cKey = document.getElementById('cmpSelectC').value;
  const bPack = (FEATURE_META[bKey] || {}).pack || 'core';
  const cPack = (FEATURE_META[cKey] || {}).pack || 'core';
  const bShown = state.packState.get(bPack)?.loaded ? bKey : 'score (pending pack)';
  const cShown = state.packState.get(cPack)?.loaded ? cKey : 'score (pending pack)';
  document.getElementById('s-compare').textContent =
    `Synced=${document.getElementById('cmpSyncChk').checked} | Pane B=${bShown} | Pane C=${cShown} | zoom=${cam ? cam.zoom.toFixed(2) : '?'} | validCamera=${cam ? vCmpA.validCamera(cam) : false}`;
}

async function mountCompareViewers() {
  const triEl = document.querySelector('#sec-compare .tri-viewers');
  const cmpScratchMinH = Math.ceil(480 * Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
  const cmpOpts = (w) => showOpts(w, {
    rendering: {
      gpuDirectGroup: triEl,
      gpuDirectMode: 'auto',
      scratchMinH: cmpScratchMinH,
    },
  });
  const wA = document.getElementById('v-cmp-a');
  const wB = document.getElementById('v-cmp-b');
  const wC = document.getElementById('v-cmp-c');
  const cmpInput = state.baseFrames || state.cifText;
  vCmpA = py2Dmol.show(wA, cmpInput, cmpOpts(wA));
  vCmpB = py2Dmol.show(wB, cmpInput, cmpOpts(wB));
  vCmpC = py2Dmol.show(wC, cmpInput, cmpOpts(wC));
  allViewers.push(vCmpA, vCmpB, vCmpC);
  ensureCartoonGpuStyle(vCmpA);
  ensureCartoonGpuStyle(vCmpB);
  ensureCartoonGpuStyle(vCmpC);

  const sub = getPocketSubsetData();
  const pal = pocketPalette();
  applyPositionColorsFast(vCmpA, 'steel', buildResidueProbColorMap(true), getContextColorOverrides(true, true));
  applyPositionColorsFast(vCmpB, 'steel', null, getContextColorOverrides(true, true));
  applyPositionColorsFast(vCmpC, 'steel', null, getContextColorOverrides(true, true));
  vCmpA.showSidechains({ positions: Array.from(state.allPocketResidueSet) });
  vCmpA.setPointCloud('cmp-pockets', {
    positions: sub.positions,
    normals: sub.normals,
    categories: { pocket: { ids: sub.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
    activeCategory: 'pocket',
    colorMode: 'category',
    shape: 'sphere',
    radius: 0.40,
    opacity: 0.90,
  });
  const selBKey = document.getElementById('cmpSelectB').value;
  const selCKey = document.getElementById('cmpSelectC').value;
  await Promise.all([
    vCmpA.setSurface({ style: 'fresnel', opacity: 0.48, preset: 'standard', colorMode: 'residue' }),
    renderCmpPane(vCmpB, selBKey),
    renderCmpPane(vCmpC, selCKey),
  ]);

  applyHeroView(vCmpA);
  const cam0 = vCmpA.getCamera();
  if (cam0) {
    vCmpB.setCamera(cam0, { animate: false, silent: true, syncReason: 'camera-sync' });
    vCmpC.setCamera(cam0, { animate: false, silent: true, syncReason: 'camera-sync' });
  }

  if (cmpSyncHandle) { cmpSyncHandle(); cmpSyncHandle = null; }
  cmpSyncHandle = py2Dmol.syncCameras([vCmpA, vCmpB, vCmpC], {
    isEnabled: () => document.getElementById('cmpSyncChk').checked,
    motionMs: 160,
    statusThrottleMs: 120,
    onSync: () => { refreshCompareStatus(); },
  });
  refreshCompareStatus();
  updateCompareCodeSnippet();

  const bPackReady = !!(state.packState.get((FEATURE_META[selBKey] || {}).pack || 'core')?.loaded);
  const cPackReady = !!(state.packState.get((FEATURE_META[selCKey] || {}).pack || 'core')?.loaded);
  if (bPackReady && cPackReady) {
    cmpAutoUpgraded = true;
  } else if (typeof IntersectionObserver === 'function') {
    const obs = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          obs.disconnect();
          void upgradeComparePanesOnDemand();
        }
      }
    }, { threshold: 0.15 });
    obs.observe(document.getElementById('sec-compare'));
  }
}

// =========================================================================
// SECTION 6: POCKET CAVITY MOLD & MICRO-ANATOMY INSPECTOR
// =========================================================================
let vMicro = null;
let currentMicroPocket = 1;
let currentMicroMode = 'mold';
let microCloudVer = -1;

function getExplicitSpecForPocket(key, posList, ownerArr, chainList) {
  const cacheKey = `${key}:${state.channelVersion}`;
  if (state.explicitSpecs.has(cacheKey)) return state.explicitSpecs.get(cacheKey);
  const n = (posList.length / 3) | 0;
  const chDict = [];
  const chMap = new Map();
  const chArr = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const nm = chainList ? String(chainList[i] || 'A') : 'A';
    let cid = chMap.get(nm);
    if (cid === undefined) { cid = chDict.length; chDict.push(nm); chMap.set(nm, cid); }
    chArr[i] = cid;
  }
  const spec = {
    coords: posList instanceof Float32Array ? posList : new Float32Array(posList),
    owners: ownerArr ? Int32Array.from(ownerArr) : new Int32Array(n).fill(-1),
    chains: chArr,
    chainNames: chDict.length ? chDict : ['A'],
    caOnly: false,
    nResidues: n,
  };
  state.explicitSpecs.set(cacheKey, spec);
  return spec;
}

function findZnCoordinationBonds() {
  if (!state.atomSerialToInfo || !state.atomSerialToInfo.size) return { znPos: null, bonds: [] };
  const p1 = state.pocketDescriptorById.get(1) || state.predictions[0];
  const ref = p1 ? p1.center : [0, 0, 0];
  let bestZn = null;
  let bestD = Infinity;
  for (const a of state.atomSerialToInfo.values()) {
    if (a.comp !== 'ZN') continue;
    const d = Math.hypot(a.x - ref[0], a.y - ref[1], a.z - ref[2]);
    if (d < bestD) { bestD = d; bestZn = a; }
  }
  if (!bestZn) return { znPos: null, bonds: [] };
  const bonds = [];
  for (const a of state.atomSerialToInfo.values()) {
    if (a.id === bestZn.id || a.comp === 'ZN' || a.comp === 'CA') continue;
    const nm = String(a.atomName || '');
    if (!/^[NOS]/.test(nm)) continue;
    const d = Math.hypot(a.x - bestZn.x, a.y - bestZn.y, a.z - bestZn.z);
    if (d > 0.5 && d <= 2.65) {
      bonds.push({
        start: [bestZn.x, bestZn.y, bestZn.z],
        end: [a.x, a.y, a.z],
        dist: d,
        label: `${a.comp}:${nm}`,
      });
    }
  }
  bonds.sort((u, v) => u.dist - v.dist);
  return { znPos: [bestZn.x, bestZn.y, bestZn.z], bonds };
}

function computePocketDipoleVector(d) {
  const g = state.pocketGrid;
  const pot = g && g.channels ? g.channels['electrostatics.potential'] : null;
  let vx = 0, vy = 0, vz = 0;
  if (g && pot) {
    for (let i = 0; i < g.count; i++) {
      if (g.pocketIds[i] !== d.id) continue;
      const q = pot[i];
      vx += q * (g.positions[i * 3] - d.center[0]);
      vy += q * (g.positions[i * 3 + 1] - d.center[1]);
      vz += q * (g.positions[i * 3 + 2] - d.center[2]);
    }
  }
  let norm = Math.hypot(vx, vy, vz);
  if (norm < 1e-4) {
    const evecs = state.gridAxesById.get(d.id) || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    vx = evecs[0][0]; vy = evecs[0][1]; vz = evecs[0][2];
    norm = Math.hypot(vx, vy, vz) || 1;
  }
  return [vx / norm, vy / norm, vz / norm];
}

function renderMicroProfileCard(pocketObj) {
  const pal = pocketPalette();
  document.getElementById('microProfileTitle').innerHTML =
    `<span class="swatch" style="background:${pal[pocketObj.id]}"></span> ${escapeHtml(pocketObj.name)} Micro-Anatomy Profile`;

  // Distance to HTA and ZN
  let htaDist = Infinity;
  for (const p of state.htaPositions) {
    const c = state.baseFrame.coords[p];
    const d = Math.hypot(c[0] - pocketObj.center[0], c[1] - pocketObj.center[1], c[2] - pocketObj.center[2]);
    if (d < htaDist) htaDist = d;
  }
  let znDist = Infinity;
  for (const p of state.metalPositions) {
    if (!state.baseFrame.position_names || state.baseFrame.position_names[p] !== 'ZN') continue;
    const c = state.baseFrame.coords[p];
    const d = Math.hypot(c[0] - pocketObj.center[0], c[1] - pocketObj.center[1], c[2] - pocketObj.center[2]);
    if (d < znDist) znDist = d;
  }

  const desc = state.pocketDescriptorById.get(pocketObj.id);
  const pills = document.getElementById('microStatsPills');
  pills.innerHTML = [
    `<span class="stat-pill">rank #${pocketObj.rank}</span>`,
    `<span class="stat-pill">score ${pocketObj.score.toFixed(2)}</span>`,
    `<span class="stat-pill">prob ${pocketObj.probability.toFixed(3)}</span>`,
    `<span class="stat-pill">${pocketObj.sasPoints} SAS / ${pocketObj.surfAtoms} atoms</span>`,
    desc ? `<span class="stat-pill">vol ${desc.volume.toFixed(1)} A^3</span>` : '',
    desc ? `<span class="stat-pill">spher ${desc.sphericity.toFixed(3)}</span>` : '',
    desc ? `<span class="stat-pill">Rg ${desc.radiusOfGyration.toFixed(2)} A</span>` : '',
    desc ? `<span class="stat-pill">netQ ${desc.netCharge >= 0 ? '+' : ''}${desc.netCharge.toFixed(2)}</span>` : '',
    desc ? `<span class="stat-pill">dipole ${desc.dipoleMagnitude.toFixed(1)} D</span>` : '',
    htaDist < 15 ? `<span class="stat-pill">HTA ligand ${htaDist.toFixed(1)} A</span>` : '',
    znDist < 15 ? `<span class="stat-pill">catalytic ZN ${znDist.toFixed(1)} A</span>` : '',
  ].filter(Boolean).join('');

  const chips = document.getElementById('microResChips');
  chips.innerHTML = pocketObj.residueIds.map((rid) => {
    const pos = state.authResToPos.get(rid);
    const info = pos !== undefined ? state.posToResidueInfo[pos] : null;
    return `<span class="res-chip">${info ? `${info.comp}${info.authSeq}` : rid}</span>`;
  }).join('');

  // Physicochemical fingerprint bars for this pocket
  const metrics = [
    { key: 'score', label: 'Ligandability' },
    { key: 'protrusion.protrusion', label: 'Buriedness' },
    { key: 'chem.hydrophobic', label: 'Hydrophobic' },
    { key: 'volsite.vsAromatic', label: 'VS Aromatic' },
    { key: 'chem.hBondDonor', label: 'H-Bond Donor' },
    { key: 'chem.hBondAcceptor', label: 'H-Bond Acceptor' },
    { key: 'atom_table.apRawValids', label: 'Bind Propensity' },
  ];
  const barsEl = document.getElementById('microBars');
  const rows = [];
  for (const m of metrics) {
    const ch = state.channels[m.key];
    const st = state.channelStats.get(m.key);
    if (!ch || !st) {
      rows.push(`<div class="pbar-row"><span>${m.label}</span><span style="color:var(--muted); font-size:10.5px;">pack unloaded</span><span class="num">-</span></div>`);
      continue;
    }
    let sum = 0, cnt = 0;
    for (let i = 0; i < state.nSas; i++) {
      if (state.pocketIds[i] === pocketObj.id) { sum += ch[i]; cnt++; }
    }
    const mean = cnt ? sum / cnt : 0;
    const span = Math.max(1e-6, st.p98 - st.p2);
    const pct = Math.max(4, Math.min(100, ((mean - st.p2) / span) * 100));
    rows.push(`
      <div class="pbar-row">
        <span>${m.label}</span>
        <div class="pbar-track"><div class="pbar-fill" style="width:${pct.toFixed(1)}%"></div></div>
        <span class="num">${mean.toFixed(2)}</span>
      </div>
    `);
  }
  barsEl.innerHTML = rows.join('');
}

async function updateMicroViewer(flyToPocket) {
  if (!vMicro) return;
  const pocketObj = state.predictions.find((p) => p.id === currentMicroPocket) || state.predictions[0];
  const pal = pocketPalette();
  const surfStyle = getSegVal('microSurfStyleSeg');
  const overlayMode = getSegVal('microOverlaySeg');
  const colorSel = document.getElementById('microColorMode').value;

  if ((colorSel === 'chem.hydrophatyIndex') && !(state.packState.get('hydrophobicity')?.loaded)) {
    await ensurePackLoaded('hydrophobicity');
  }
  if ((colorSel === 'volsite.vsHydrophobic' || overlayMode === 'volsite') && !(state.packState.get('volsite')?.loaded)) {
    await ensurePackLoaded('volsite');
  }

  renderMicroProfileCard(pocketObj);

  const resPositions = state.pocketResiduePositions.get(pocketObj.id) || [];
  const contextResMap = {};
  if (colorSel === 'solid' && overlayMode !== 'volsite') {
    for (const pi of resPositions) contextResMap[pi] = pal[pocketObj.id];
  }
  applyPositionColorsFast(vMicro, 'chain', contextResMap, getContextColorOverrides(true, true));
  vMicro.hideSidechains();
  if (resPositions.length) vMicro.showSidechains({ positions: resPositions });

  // Extract selected pocket SAS subset
  const pPts = [], pNorms = [], pScores = [], pIds = [], pIndices = [];
  for (let i = 0; i < state.nSas; i++) {
    if (state.pocketIds[i] === pocketObj.id) {
      pPts.push(state.positions[i * 3], state.positions[i * 3 + 1], state.positions[i * 3 + 2]);
      pNorms.push(state.normals[i * 3], state.normals[i * 3 + 1], state.normals[i * 3 + 2]);
      pScores.push(state.channels.score[i]);
      pIds.push(pocketObj.id);
      pIndices.push(i);
    }
  }

  // Keep micro-sas with activeCategory='pocket' for IDW projection and orientToPocket
  const visMap = { 0: false };
  for (const p of state.predictions) visMap[p.id] = currentMicroMode === 'all-molds' ? true : (p.id === pocketObj.id);
  if (microCloudVer === state.channelVersion && vMicro._pointLayers && vMicro._pointLayers.has('micro-sas')) {
    vMicro.updatePointCloudStyle('micro-sas', { visible: overlayMode === 'spheres' });
    vMicro.setPointCloudCategoryState('micro-sas', { visible: visMap, colors: pal });
  } else {
    const microCloudSpec = makeCloudSpec({
      shape: 'sphere',
      radius: 0.38,
      opacity: 0.90,
      visible: overlayMode === 'spheres',
      colorMode: 'category',
      activeCategory: 'pocket',
      reproject: false,
    });
    microCloudSpec.categories.pocket.visible = visMap;
    vMicro.setPointCloud('micro-sas', microCloudSpec);
    microCloudVer = state.channelVersion;
  }

  if (overlayMode === 'volsite' && state.channels['derived.dominantPharmacophore']) {
    const phAll = state.channels['derived.dominantPharmacophore'];
    const pPharmIds = new Int32Array(pIndices.length);
    for (let k = 0; k < pIndices.length; k++) pPharmIds[k] = Math.trunc(phAll[pIndices[k]]);
    vMicro.setPointCloud('micro-volsite', {
      positions: new Float32Array(pPts),
      normals: new Float32Array(pNorms),
      categories: { pharmacophore: { ids: pPharmIds, colors: PHARM_COLORS, labels: PHARM_LABELS } },
      activeCategory: 'pharmacophore',
      colorMode: 'category',
      shape: 'surfel',
      radius: 0.36,
      opacity: 0.92,
    });
  } else {
    vMicro.removePointCloud('micro-volsite');
  }

  const gSubMicro = state.pocketGrid ? getGridSubset(currentMicroMode === 'all-molds' ? 'all' : String(pocketObj.id)) : null;
  if (gSubMicro && gSubMicro.count > 0 && gSubMicro.channels['electrostatics.potential']) {
    const gRg = computeGridRange('electrostatics.potential', 'symmetric');
    vMicro.setPointCloud('micro-grid-electro', {
      positions: gSubMicro.positions,
      channels: { 'electrostatics.potential': gSubMicro.channels['electrostatics.potential'] },
      activeChannel: 'electrostatics.potential',
      colorMode: 'scalar',
      colormap: 'rwb',
      vmin: gRg.vmin,
      vmax: gRg.vmax,
      shape: 'sphere',
      radius: 0.44,
      opacity: 0.90,
      visible: overlayMode === 'grid-electro',
    });
  } else {
    vMicro.removePointCloud('micro-grid-electro');
  }

  // IMPORTANT: clearSurface() before switching explicit/auto atom sets!
  vMicro.clearSurface();
  vMicro.clip();

  const tMesh = performance.now();
  if (currentMicroMode === 'mold') {
    const explicitAtoms = getExplicitSpecForPocket(`mold-p${pocketObj.id}`, pPts);
    await vMicro.setSurface({
      atomSource: 'explicit',
      atoms: explicitAtoms,
      style: surfStyle,
      opacity: 0.62,
      sigma: 1.35,
      iso: 0.90,
      spacing: 0.65,
      colorMode: colorSel === 'solid' ? 'solid' : 'scalar',
      solidColor: pal[pocketObj.id],
    });
  } else if (currentMicroMode === 'grid-mold') {
    const gPtsUse = (gSubMicro && gSubMicro.count > 0) ? gSubMicro.positions : pPts;
    const gKey = (gSubMicro && gSubMicro.count > 0) ? `gridmold-p${pocketObj.id}` : `mold-p${pocketObj.id}`;
    const explicitAtoms = getExplicitSpecForPocket(gKey, gPtsUse);
    await vMicro.setSurface({
      atomSource: 'explicit',
      atoms: explicitAtoms,
      style: surfStyle,
      opacity: colorSel === 'grid:electrostatics.potential' ? 0.88 : 0.72,
      sigma: 1.15,
      iso: 0.85,
      spacing: 0.55,
      colorMode: colorSel === 'solid' ? 'solid' : 'scalar',
      solidColor: pal[pocketObj.id],
    });
  } else if (currentMicroMode === 'all-molds') {
    const sub = getPocketSubsetData();
    const explicitAtoms = getExplicitSpecForPocket('mold-all', sub.positions);
    await vMicro.setSurface({
      atomSource: 'explicit',
      atoms: explicitAtoms,
      style: surfStyle,
      opacity: 0.62,
      sigma: 1.35,
      iso: 0.90,
      spacing: 0.72,
      colorMode: colorSel === 'solid' ? 'solid' : 'scalar',
      solidColor: pal[pocketObj.id],
    });
  } else if (currentMicroMode === 'wall-patch') {
    const coords = [];
    const owners = [];
    const chains = [];
    for (const sid of pocketObj.surfAtomIds) {
      const info = state.atomSerialToInfo.get(sid);
      if (!info) continue;
      coords.push(info.x, info.y, info.z);
      owners.push(info.ownerPos);
      chains.push(info.chain);
    }
    const explicitAtoms = getExplicitSpecForPocket(`patch-p${pocketObj.id}`, coords, owners, chains);
    const wallNeutral = overlayMode === 'volsite';
    await vMicro.setSurface({
      atomSource: 'explicit',
      atoms: explicitAtoms,
      style: surfStyle,
      opacity: wallNeutral ? 0.45 : 0.80,
      preset: 'standard',
      colorMode: colorSel === 'solid' ? (wallNeutral ? 'solid' : 'residue') : 'scalar',
      solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0',
    });
  } else if (currentMicroMode === 'slab') {
    await vMicro.setSurface({
      style: surfStyle,
      opacity: 0.62,
      preset: 'standard',
      colorMode: colorSel === 'solid' ? 'residue' : 'scalar',
      excludeLigands: false,
    });
    const clipList = Array.from(resPositions);
    if (pocketObj.id === 1) clipList.push(...state.htaPositions);
    if (clipList.length) vMicro.clip({ positions: clipList });
  }
  const meshMs = performance.now() - tMesh;

  if (colorSel === 'grid:electrostatics.potential' && gSubMicro && gSubMicro.count > 0 && gSubMicro.channels['electrostatics.potential']) {
    const gRg = { vmin: -0.38, vmax: 0.38 };
    await vMicro.projectPointCloudToSurface('micro-grid-electro', 'electrostatics.potential', {
      colormap: 'rwb',
      vmin: gRg.vmin,
      vmax: gRg.vmax,
      cutoff: 4.5,
    });
  } else if (colorSel !== 'solid') {
    const fallbackKey = colorSel === 'grid:electrostatics.potential' ? 'score' : colorSel;
    const meta = FEATURE_META[fallbackKey] || FEATURE_META.score;
    const { vmin, vmax } = computeRangeForFeature(fallbackKey, meta.range || 'p2p98');
    await vMicro.projectPointCloudToSurface('micro-sas', fallbackKey, { colormap: meta.cmap, vmin, vmax });
  }

  if (flyToPocket) {
    const animateFly = flyToPocket !== 'instant';
    if (currentMicroMode === 'all-molds') {
      vMicro.orient({ animate: false });
      applyHeroView(vMicro);
    } else {
      vMicro.orientToPocket('micro-sas', pocketObj.id, { animate: animateFly, durationMs: 320, padding: 1.45, category: 'pocket' });
    }
  }

  const s = vMicro.getSurface();
  document.getElementById('tag-micro').textContent = `${pocketObj.name} | ${currentMicroMode} (${surfStyle})`;
  document.getElementById('s-micro').textContent =
    `Pocket ${pocketObj.id}: explicit/patch mesh=${s ? `${s.vertexCount} verts, ${s.triCount} tris` : 'off'} in ${meshMs.toFixed(1)} ms | ${pocketObj.surfAtoms} surface atoms, ${pocketObj.sasPoints} SAS points.`;

  const microPack = colorSel === 'chem.hydrophatyIndex'
    ? 'layers/hydrophobicity.csv.gz'
    : ((colorSel === 'volsite.vsHydrophobic' || overlayMode === 'volsite') ? 'layers/volsite.csv.gz' : null);
  const microClouds = [];
  if (overlayMode === 'spheres') {
    microClouds.push({ kind: 'sas-pockets', id: 'micro-sas', pocketFilter: currentMicroMode === 'all-molds' ? 0 : pocketObj.id, shape: 'sphere', radius: 0.38, opacity: 0.90, colorMode: 'category' });
  } else if (overlayMode === 'volsite') {
    microClouds.push({ kind: 'sas-all', id: 'micro-volsite', needsNormals: true, shape: 'surfel', radius: 0.36, opacity: 0.92, colorMode: 'category', activeChannel: 'derived.dominantPharmacophore', showBg: false });
  } else if (overlayMode === 'grid-electro' && gSubMicro && gSubMicro.count > 0) {
    const gRg = computeGridRange('electrostatics.potential', 'symmetric');
    microClouds.push({ kind: 'grid-scalar', id: 'micro-grid-electro', channel: 'electrostatics.potential', shape: 'sphere', radius: 0.44, opacity: 0.90, colormap: 'rwb', vmin: gRg.vmin, vmax: gRg.vmax });
  } else if (colorSel !== 'solid' && colorSel !== 'grid:electrostatics.potential') {
    microClouds.push({ kind: 'sas-hidden-proj', id: 'micro-sas', activeChannel: colorSel, visible: false });
  }

  let microProject = null;
  if (colorSel === 'grid:electrostatics.potential' && gSubMicro && gSubMicro.count > 0) {
    const gRg = { vmin: -0.38, vmax: 0.38 };
    microProject = { cloud: 'micro-grid-electro', channel: 'electrostatics.potential', colormap: 'rwb', vmin: gRg.vmin, vmax: gRg.vmax, cutoff: 4.5 };
    if (!microClouds.some((c) => c.id === 'micro-grid-electro')) {
      microClouds.push({ kind: 'grid-scalar', id: 'micro-grid-electro', channel: 'electrostatics.potential', colormap: 'rwb', vmin: gRg.vmin, vmax: gRg.vmax, visible: false });
    }
  } else if (colorSel !== 'solid') {
    const fk = colorSel === 'grid:electrostatics.potential' ? 'score' : colorSel;
    const fm = FEATURE_META[fk] || FEATURE_META.score;
    const { vmin, vmax } = computeRangeForFeature(fk, fm.range || 'p2p98');
    if (!microClouds.some((c) => c.id === 'micro-sas')) {
      microClouds.push({ kind: 'sas-hidden-proj', id: 'micro-sas', activeChannel: fk, visible: false });
    }
    microProject = { cloud: 'micro-sas', channel: fk, colormap: fm.cmap, vmin, vmax };
  }
  if (currentMicroMode !== 'all-molds' && !microClouds.some((c) => c.id === 'micro-sas')) {
    microClouds.push({ kind: 'sas-hidden-proj', id: 'micro-sas', activeChannel: 'score', visible: false });
  }

  const solidSteelMicro = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
  let microSurface = null;
  if (currentMicroMode === 'slab') {
    microSurface = {
      style: surfStyle,
      opacity: 0.62,
      preset: 'standard',
      colorMode: colorSel === 'solid' ? 'residue' : 'scalar',
      excludeLigands: false,
    };
  } else {
    const expType = currentMicroMode === 'mold'
      ? 'pocket-sas'
      : (currentMicroMode === 'grid-mold' ? 'pocket-grid' : (currentMicroMode === 'all-molds' ? 'all-sas' : 'wall-patch'));
    const wallNeutral = currentMicroMode === 'wall-patch' && overlayMode === 'volsite';
    microSurface = {
      explicit: expType,
      explicitPocket: pocketObj.id,
      style: surfStyle,
      opacity: currentMicroMode === 'wall-patch' ? (wallNeutral ? 0.45 : 0.80) : (currentMicroMode === 'grid-mold' ? (colorSel === 'grid:electrostatics.potential' ? 0.88 : 0.72) : 0.62),
      explicitOpt: currentMicroMode === 'wall-patch' ? {} : (currentMicroMode === 'grid-mold' ? { sigma: 1.15, iso: 0.85, spacing: 0.55 } : { sigma: 1.35, iso: 0.90, spacing: currentMicroMode === 'all-molds' ? 0.72 : 0.65 }),
      preset: currentMicroMode === 'wall-patch' ? 'standard' : undefined,
      colorMode: colorSel === 'solid' ? (currentMicroMode === 'wall-patch' && !wallNeutral ? 'residue' : 'solid') : 'scalar',
      solidColor: wallNeutral ? solidSteelMicro : pal[pocketObj.id],
    };
  }

  const needMicroGrid = currentMicroMode === 'grid-mold' || overlayMode === 'grid-electro' || colorSel === 'grid:electrostatics.potential';
  renderHighlightedCode(document.getElementById('code-micro'), buildSelfContainedCode({
    title: `${pocketObj.name} · ${currentMicroMode}`,
    loads: {
      pred: true,
      points: true,
      packUrl: microPack,
      grid: needMicroGrid,
    },
    gridPocketFilter: currentMicroMode === 'all-molds' ? 0 : (needMicroGrid ? pocketObj.id : 0),
    colorMode: colorSel === 'solid' && overlayMode !== 'volsite' ? 'pocket-res' : 'steel',
    pocketResId: pocketObj.id,
    showHta: true,
    showMetals: true,
    sidechains: pocketObj.id,
    clipPocket: currentMicroMode === 'slab' ? pocketObj.id : 0,
    surface: microSurface,
    clouds: microClouds,
    project: microProject,
    heroView: currentMicroMode === 'all-molds',
    orient: currentMicroMode === 'all-molds' ? null : { cloud: 'micro-sas', pocket: pocketObj.id, padding: 1.45 },
  }));
}

async function applyMicroRecipe(recipeId) {
  const map = {
    'p1-mold': { pocket: 1, mode: 'mold', color: 'solid', style: 'fresnel', overlay: 'none' },
    'p1-grid-electro': { pocket: 1, mode: 'grid-mold', color: 'grid:electrostatics.potential', style: 'shaded', overlay: 'none' },
    'all-molds': { pocket: 1, mode: 'all-molds', color: 'score', style: 'fresnel', overlay: 'none' },
    'p1-wall-pharm': { pocket: 1, mode: 'wall-patch', color: 'solid', style: 'fresnel', overlay: 'volsite' },
  };
  const cfg = map[recipeId];
  if (!cfg) return;
  currentMicroPocket = cfg.pocket;
  currentMicroMode = cfg.mode;
  setSegActive('microPocketSeg', String(cfg.pocket));
  document.querySelectorAll('#microModeWrap button').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === cfg.mode);
  });
  document.getElementById('microColorMode').value = cfg.color;
  setSegActive('microSurfStyleSeg', cfg.style);
  setSegActive('microOverlaySeg', cfg.overlay);
  const g = recipeGalleries.get('micro');
  if (g) g.setActive(recipeId);
  await updateMicroViewer(true);
}

// =========================================================================
// SMALL DOM HELPERS & SHARED DATA INGESTION
// =========================================================================
function setSegActive(segId, val) {
  document.querySelectorAll(`#${segId} button`).forEach((b) => {
    b.classList.toggle('active', b.dataset.val === val);
  });
}

function getSegVal(segId) {
  const active = document.querySelector(`#${segId} button.active`);
  return active ? active.dataset.val : '';
}

async function ingestLoadedBundle(cifText, predictionsText, residuesText, coreText, extraPointsRows, descriptorsText, pocketGridText) {
  state.cifText = cifText;
  const frames = py2Dmol.framesFromText(cifText, { biounit: false, keepHeavyAtoms: true });
  state.baseFrames = frames;
  state.baseFramesLite = py2Dmol.framesFromText(cifText, { biounit: false, keepHeavyAtoms: false });
  state.baseFrame = frames[0];
  state.predictions = parsePredictionsCsv(predictionsText);
  state.residues = parseResiduesCsv(residuesText);
  state.pocketDescriptors = descriptorsText ? parsePocketDescriptorsCsv(descriptorsText) : [];
  state.pocketDescriptorById = new Map();
  for (const d of state.pocketDescriptors) state.pocketDescriptorById.set(d.id, d);

  const lookups = buildCifLookups(cifText, state.baseFrame);
  state.authResToPos = lookups.authResToPos;
  state.posToResidueInfo = lookups.posToResidueInfo;
  state.atomSerialToInfo = lookups.atomSerialToInfo;
  state.htaPositions = lookups.htaPositions;
  state.metalPositions = lookups.metalPositions;

  state.residueProbByPos = new Float32Array(state.baseFrame.coords.length);
  state.residuePocketByPos = new Int32Array(state.baseFrame.coords.length);
  for (const r of state.residues) {
    const pos = state.authResToPos.get(`${r.chain}_${r.residueLabel}`);
    if (pos !== undefined) {
      state.residueProbByPos[pos] = r.probability;
      state.residuePocketByPos[pos] = r.pocket;
    }
  }

  state.pocketResiduePositions = new Map();
  state.allPocketResidueSet = new Set();
  for (const p of state.predictions) {
    const arr = [];
    for (const rid of p.residueIds) {
      const pos = state.authResToPos.get(rid);
      if (pos !== undefined) {
        arr.push(pos);
        state.allPocketResidueSet.add(pos);
      }
    }
    state.pocketResiduePositions.set(p.id, arr);
  }

  state.channels = {};
  state.categories = {};
  state.packState = new Map();
  state.channelStats = new Map();
  state.explicitSpecs = new Map();
  state.pocketGrid = pocketGridText ? parsePocketGridCsv(pocketGridText) : null;
  state.gridChannelStats = new Map();
  state.gridAxesById = new Map();
  if (state.pocketGrid) {
    for (const [k, arr] of Object.entries(state.pocketGrid.channels)) {
      state.gridChannelStats.set(k, computeChannelStats(arr, state.pocketGrid.pocketIds));
    }
    const ptsByPocket = new Map();
    for (let i = 0; i < state.pocketGrid.count; i++) {
      const pid = state.pocketGrid.pocketIds[i];
      let arr = ptsByPocket.get(pid);
      if (!arr) { arr = []; ptsByPocket.set(pid, arr); }
      arr.push(
        state.pocketGrid.positions[i * 3],
        state.pocketGrid.positions[i * 3 + 1],
        state.pocketGrid.positions[i * 3 + 2]
      );
    }
    for (const [pid, arr] of ptsByPocket.entries()) {
      const d = state.pocketDescriptorById.get(pid);
      let cx = d ? d.center[0] : 0, cy = d ? d.center[1] : 0, cz = d ? d.center[2] : 0;
      if (!d && arr.length >= 3) {
        const cnt = arr.length / 3;
        for (let i = 0; i < cnt; i++) { cx += arr[i * 3]; cy += arr[i * 3 + 1]; cz += arr[i * 3 + 2]; }
        cx /= cnt; cy /= cnt; cz /= cnt;
      }
      state.gridAxesById.set(pid, computeCovarianceAxes3x3(arr, cx, cy, cz));
    }
  }

  if (coreText) {
    const parsed = parseCsvColumns(coreText);
    const n = parsed.rowCount;
    state.nSas = n;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = parsed.columns.x[i];
      pos[i * 3 + 1] = parsed.columns.y[i];
      pos[i * 3 + 2] = parsed.columns.z[i];
    }
    state.positions = pos;
    state.normals = computeOutwardSasNormals(pos, state.baseFrame);
    state.pocketIds = Int32Array.from(parsed.columns.pocket, (v) => Math.trunc(v));
    for (const h of parsed.headers) {
      if (h === 'x' || h === 'y' || h === 'z' || h === 'pocket') continue;
      state.channels[h] = parsed.columns[h];
      state.channelStats.set(h, computeChannelStats(parsed.columns[h], state.pocketIds));
    }
    state.categories.pocket = buildPocketCategorySpec(state.pocketIds);
    state.packState.set('core', { loaded: true, bytes: coreText.length, fetchMs: 0, decodeMs: 0, parseMs: 0, totalMs: 0 });
  } else if (extraPointsRows) {
    state.nSas = extraPointsRows.count;
    state.positions = extraPointsRows.positions;
    state.normals = computeOutwardSasNormals(extraPointsRows.positions, state.baseFrame);
    state.pocketIds = Int32Array.from(extraPointsRows.pocket, (v) => Math.trunc(v));
    state.channels.score = extraPointsRows.score;
    state.channelStats.set('score', computeChannelStats(extraPointsRows.score, state.pocketIds));
    state.categories.pocket = buildPocketCategorySpec(state.pocketIds);
    state.packState.set('core', { loaded: true, bytes: 0, fetchMs: 0, decodeMs: 0, parseMs: 0, totalMs: 0 });
  }
  state.channelVersion++;
}

