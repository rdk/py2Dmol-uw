'use strict';
// P2Rank showcase: Sections 7-10, event wiring, and bootstrap.
// =========================================================================
// SECTION 7: VOLUMETRIC POCKET GRID & ELECTROSTATICS
// =========================================================================
let vGrid = null;
let currentGridRecipe = 'electro-pot';
let currentGridPocket = 'all';
const gridPharmVisible = new Map(Object.keys(PHARM_LABELS).map((k) => [Number(k), true]));

function populateGridChannelSelect() {
  const sel = document.getElementById('gridChannelSel');
  sel.innerHTML = '';
  const keys = state.pocketGrid ? Object.keys(state.pocketGrid.channels) : [];
  for (const k of keys) {
    const opt = document.createElement('option');
    const m = GRID_CHANNEL_META[k];
    opt.value = k;
    opt.textContent = m ? `${m.label} (${k})` : k;
    sel.appendChild(opt);
  }
  if (sel.querySelector('option[value="electrostatics.potential"]')) {
    sel.value = 'electrostatics.potential';
  }
}

function renderGridPharmToggles() {
  const wrap = document.getElementById('gridPharmToggles');
  wrap.innerHTML = '';
  for (const [idStr, lbl] of Object.entries(PHARM_LABELS)) {
    const id = Number(idStr);
    const labelEl = document.createElement('label');
    labelEl.className = 'chk';
    labelEl.innerHTML = `<input type="checkbox" class="grid-pharm-chk" data-ph="${id}" ${gridPharmVisible.get(id) !== false ? 'checked' : ''}><span class="swatch" style="background:${PHARM_COLORS[id]}"></span> ${lbl}`;
    wrap.appendChild(labelEl);
  }
}

function syncGridUiControls(opts) {
  if (opts.channel && document.getElementById('gridChannelSel').querySelector(`option[value="${opts.channel}"]`)) {
    document.getElementById('gridChannelSel').value = opts.channel;
  }
  if (opts.shape) setSegActive('gridShapeSeg', opts.shape);
  if (opts.cmap) document.getElementById('gridCmap').value = opts.cmap;
  if (opts.rangeMode) document.getElementById('gridRangeMode').value = opts.rangeMode;
  if (typeof opts.radius === 'number') {
    document.getElementById('gridRadius').value = String(opts.radius);
    document.getElementById('gridRadiusVal').textContent = `${opts.radius.toFixed(2)} A`;
  }
  if (typeof opts.opacity === 'number') {
    document.getElementById('gridOpacity').value = String(opts.opacity);
    document.getElementById('gridOpacityVal').textContent = opts.opacity.toFixed(2);
  }
  if (typeof opts.filterNorm === 'number') {
    document.getElementById('gridMinVal').value = String(opts.filterNorm);
    document.getElementById('gridMinValReadout').textContent = opts.filterNorm > 0 ? opts.filterNorm.toFixed(2) : 'off';
  }
}

function refreshGridLegend(chKey, cmap, vmin, vmax) {
  const meta = GRID_CHANNEL_META[chKey] || { label: chKey, desc: 'Volumetric 1.2 A cavity lattice channel.' };
  const st = state.gridChannelStats.get(chKey);
  document.getElementById('gridLegendTitle').textContent = `${meta.label} (${chKey})`;
  document.getElementById('gridLegendDesc').textContent = meta.desc || '';
  document.getElementById('gridLegendMeta').textContent = st
    ? `P1 mean: ${st.p1Mean.toFixed(3)} | Global: [${st.min.toFixed(2)}, ${st.max.toFixed(2)}]`
    : 'Grid stats unavailable';

  const catEl = document.getElementById('gridCatLegend');
  if (currentGridRecipe === 'volsite-pharm' || chKey === 'derived.gridPharmacophore') {
    document.getElementById('gridLegendBar').style.display = 'none';
    document.getElementById('gridLegendTicks').style.display = 'none';
    catEl.style.display = 'flex';
    catEl.innerHTML = Object.entries(PHARM_LABELS).map(([id, lbl]) =>
      `<span><span class="swatch" style="background:${PHARM_COLORS[id]}"></span> ${lbl}</span>`
    ).join('');
  } else {
    catEl.style.display = 'none';
    document.getElementById('gridLegendBar').style.display = 'block';
    document.getElementById('gridLegendTicks').style.display = 'flex';
    document.getElementById('gridLegendBar').style.background = cmapCssGradient(cmap);
    document.getElementById('gridTickMin').textContent = vmin.toFixed(2);
    document.getElementById('gridTickMid').textContent = ((vmin + vmax) * 0.5).toFixed(2);
    document.getElementById('gridTickMax').textContent = vmax.toFixed(2);
  }
}

async function applyGridRecipe(recipe) {
  currentGridRecipe = recipe;
  document.querySelectorAll('#gridRecipes button').forEach((b) => b.classList.toggle('active', b.dataset.recipe === recipe));
  if (!state.pocketGrid) {
    document.getElementById('gridPharmToggleRow').style.display = 'none';
    document.getElementById('s-grid').textContent = 'No *_pocket_grid.csv.gz loaded.';
    return;
  }

  if (recipe === 'electro-pot') {
    currentGridPocket = 'all';
    setSegActive('gridPocketSeg', 'all');
    syncGridUiControls({ channel: 'electrostatics.potential', shape: 'sphere', cmap: 'rwb', rangeMode: 'symmetric', radius: 0.52, opacity: 0.92, filterNorm: 0 });
  } else if (recipe === 'field-glow') {
    currentGridPocket = '1';
    setSegActive('gridPocketSeg', '1');
    syncGridUiControls({ channel: 'electrostatics.field_magnitude', shape: 'glow', cmap: 'reds', rangeMode: 'p2p98', radius: 0.86, opacity: 0.78, filterNorm: 0 });
  } else if (recipe === 'volsite-pharm') {
    currentGridPocket = 'all';
    setSegActive('gridPocketSeg', 'all');
    syncGridUiControls({ channel: 'derived.gridPharmacophore', shape: 'sphere', cmap: 'reds', rangeMode: 'minmax', radius: 0.50, opacity: 0.94, filterNorm: 0 });
  } else if (recipe === 'volsite-hotspots') {
    currentGridPocket = '1';
    setSegActive('gridPocketSeg', '1');
    syncGridUiControls({ channel: 'derived.gridBinaryCount', shape: 'glow', cmap: 'reds', rangeMode: 'minmax', radius: 0.72, opacity: 0.86, filterNorm: 0.34 });
  } else if (recipe === 'grid-mold') {
    currentGridPocket = 'all';
    setSegActive('gridPocketSeg', 'all');
    syncGridUiControls({ channel: 'electrostatics.potential', shape: 'sphere', cmap: 'rwb', rangeMode: 'symmetric', radius: 0.40, opacity: 0.82, filterNorm: 0 });
  } else if (recipe === 'grid-vs-sas') {
    currentGridPocket = '1';
    setSegActive('gridPocketSeg', '1');
    syncGridUiControls({ channel: 'electrostatics.potential', shape: 'sphere', cmap: 'rwb', rangeMode: 'symmetric', radius: 0.48, opacity: 0.94, filterNorm: 0 });
  }
  await updateGridDisplay();
  if (vGrid) {
    if (currentGridPocket === 'all') {
      vGrid.orient({ animate: false });
      applyHeroView(vGrid);
    } else {
      vGrid.orientToPocket('grid-cloud', Number(currentGridPocket), { animate: true, durationMs: 320, padding: 1.45, category: 'pocket' });
    }
  }
}

async function updateGridDisplay() {
  if (!vGrid || !state.pocketGrid) return;
  const gSub = getGridSubset(currentGridPocket);
  if (!gSub || !gSub.count) return;

  const pal = pocketPalette();
  const chKey = document.getElementById('gridChannelSel').value || 'electrostatics.potential';
  const meta = GRID_CHANNEL_META[chKey] || { label: chKey, cmap: 'reds', range: 'p2p98' };
  const shape = getSegVal('gridShapeSeg') || 'sphere';
  const cmapSel = document.getElementById('gridCmap').value;
  const cmap = cmapSel === 'auto' ? (meta.cmap || 'reds') : cmapSel;
  const rangeSel = document.getElementById('gridRangeMode').value;
  const { vmin, vmax } = computeGridRange(chKey, rangeSel);
  const radius = parseFloat(document.getElementById('gridRadius').value) || 0.52;
  const opacity = parseFloat(document.getElementById('gridOpacity').value) || 0.92;
  const filterNorm = parseFloat(document.getElementById('gridMinVal').value) || 0;

  vGrid.removePointCloud('grid-cloud');
  vGrid.removePointCloud('grid-bg-lattice');
  vGrid.removePointCloud('grid-sas-shell');

  const pharmArr = gSub.channels['derived.gridPharmacophore'] || new Float32Array(gSub.count);
  const pharmIds = Int32Array.from(pharmArr, (v) => Math.trunc(v));
  const pharmVis = {};
  for (const [k, v] of gridPharmVisible.entries()) pharmVis[k] = v;

  let filterRange = null;
  if (filterNorm > 0) {
    const cutVal = vmin + (vmax - vmin) * filterNorm;
    filterRange = [cutVal, Infinity];
    document.getElementById('gridMinValReadout').textContent = cutVal.toFixed(3);
  } else {
    document.getElementById('gridMinValReadout').textContent = 'off';
  }

  const baseChannels = {};
  for (const [k, arr] of Object.entries(gSub.channels)) baseChannels[k] = arr;

  const pockCat = {
    ids: gSub.pocketIds,
    colors: Object.assign({ 0: pal[0] }, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] }))),
    labels: Object.assign({ 0: 'Unassigned' }, ...state.predictions.map((p) => ({ [p.id]: p.name }))),
  };

  const categories = {
    pocket: pockCat,
    pharmacophore: { ids: pharmIds, colors: PHARM_COLORS, labels: PHARM_LABELS, visible: pharmVis },
  };

  const solidSteel = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
  applyPositionColorsFast(vGrid, 'steel', null, getContextColorOverrides(true, true));
  setStructureGhostOpacity(vGrid, 1);

  const isPharmMode = chKey === 'derived.gridPharmacophore' && currentGridRecipe !== 'grid-mold';
  document.getElementById('gridPharmToggleRow').style.display = isPharmMode ? 'flex' : 'none';

  let gridSurface = null;
  let gridClouds = [];
  let gridProject = null;
  let legendCh = chKey;
  let legendVmin = vmin;
  let legendVmax = vmax;

  if (isPharmMode) {
    vGrid.clearSurface();
    vGrid.setPointCloud('grid-cloud', {
      positions: gSub.positions,
      channels: baseChannels,
      categories,
      activeChannel: 'electrostatics.potential',
      activeCategory: 'pharmacophore',
      colorMode: 'category',
      shape,
      radius,
      opacity,
    });
    document.getElementById('tag-grid').textContent = `VolSite Pharmacophores (${gSub.count} voxels)`;
    gridClouds = [{ kind: 'grid-pharm', shape, radius, opacity }];
  } else if (currentGridRecipe === 'field-glow') {
    vGrid.clearSurface();
    const chData = gSub.channels[chKey] || new Float32Array(gSub.count);
    const span = Math.max(1e-6, vmax - vmin);
    const radii = new Float32Array(gSub.count);
    for (let i = 0; i < gSub.count; i++) {
      const t = Math.max(0, Math.min(1, (chData[i] - vmin) / span));
      radii[i] = Math.max(0.24, radius * (0.42 + 1.18 * t));
    }
    vGrid.setPointCloud('grid-cloud', {
      positions: gSub.positions,
      channels: baseChannels,
      categories,
      activeChannel: chKey,
      colorMode: 'scalar',
      colormap: cmap,
      vmin,
      vmax,
      filterChannel: filterRange ? chKey : null,
      filterRange,
      shape,
      radii,
      radius,
      opacity,
    });
    document.getElementById('tag-grid').textContent = `E-Field Gradient Glow (${gSub.count} voxels)`;
    gridClouds = [{ kind: 'grid-scalar', channel: chKey, shape, radius, opacity, colormap: cmap, vmin, vmax, filterRange, scaleRadii: true }];
  } else if (currentGridRecipe === 'volsite-hotspots') {
    vGrid.clearSurface();
    vGrid.setPointCloud('grid-bg-lattice', {
      positions: gSub.positions,
      solidColor: solidSteel,
      colorMode: 'solid',
      shape: 'sphere',
      radius: 0.22,
      opacity: 0.28,
    });
    const activeRange = filterRange || [vmin + (vmax - vmin) * 0.34, Infinity];
    vGrid.setPointCloud('grid-cloud', {
      positions: gSub.positions,
      channels: baseChannels,
      categories,
      activeChannel: chKey,
      colorMode: 'scalar',
      colormap: cmap,
      vmin,
      vmax,
      filterChannel: chKey,
      filterRange: activeRange,
      shape,
      radius,
      opacity,
    });
    document.getElementById('tag-grid').textContent = `VolSite Hotspots + Lattice (${gSub.count} voxels)`;
    gridClouds = [
      { kind: 'grid-bg-lattice' },
      { kind: 'grid-scalar', channel: chKey, shape, radius, opacity, colormap: cmap, vmin, vmax, filterRange: activeRange },
    ];
  } else if (currentGridRecipe === 'grid-mold') {
    vGrid.clearSurface();
    const moldSpec = getExplicitSpecForPocket(`sec7-grid-${currentGridPocket}`, gSub.positions);
    await vGrid.setSurface({
      atomSource: 'explicit',
      atoms: moldSpec,
      style: 'shaded',
      opacity: 0.82,
      sigma: 1.15,
      iso: 0.85,
      spacing: 0.58,
      colorMode: 'scalar',
      hideCartoon: false,
    });
    const projCh = (chKey === 'derived.gridPharmacophore' && gSub.channels['volsite_smooth.vsHydrophobic'])
      ? 'volsite_smooth.vsHydrophobic'
      : chKey;
    const projRg = computeGridRange(projCh, rangeSel);
    vGrid.setPointCloud('grid-cloud', {
      positions: gSub.positions,
      channels: baseChannels,
      categories,
      activeChannel: projCh,
      colorMode: 'scalar',
      colormap: cmap,
      vmin: projRg.vmin,
      vmax: projRg.vmax,
      shape,
      radius: Math.min(radius, 0.35),
      opacity: 0.28,
      visible: false,
    });
    await vGrid.projectPointCloudToSurface('grid-cloud', projCh, { sync: true, colormap: cmap, vmin: projRg.vmin, vmax: projRg.vmax, cutoff: 4.5 });
    legendCh = projCh;
    legendVmin = projRg.vmin;
    legendVmax = projRg.vmax;
    document.getElementById('tag-grid').textContent = `Volumetric Grid Mold: ${projCh}`;
    gridSurface = { explicit: 'all-grid', style: 'shaded', opacity: 0.82, explicitOpt: { sigma: 1.15, iso: 0.85, spacing: 0.58 }, colorMode: 'scalar' };
    gridClouds = [{ kind: 'grid-scalar', channel: projCh, colormap: cmap, vmin: projRg.vmin, vmax: projRg.vmax, visible: false }];
    gridProject = { cloud: 'grid-cloud', channel: projCh, colormap: cmap, vmin: projRg.vmin, vmax: projRg.vmax, cutoff: 4.5 };
  } else if (currentGridRecipe === 'grid-vs-sas') {
    vGrid.clearSurface();
    const subSas = getPocketSubsetData();
    let sasPos = subSas.positions, sasNorm = subSas.normals, sasIds = subSas.pocketIds;
    if (currentGridPocket !== 'all') {
      const pid = Number(currentGridPocket);
      const pts = [], nms = [], ids = [];
      for (let k = 0; k < subSas.count; k++) {
        if (subSas.pocketIds[k] === pid) {
          pts.push(subSas.positions[k * 3], subSas.positions[k * 3 + 1], subSas.positions[k * 3 + 2]);
          nms.push(subSas.normals[k * 3], subSas.normals[k * 3 + 1], subSas.normals[k * 3 + 2]);
          ids.push(pid);
        }
      }
      sasPos = new Float32Array(pts);
      sasNorm = new Float32Array(nms);
      sasIds = new Int32Array(ids);
    }
    if (sasIds.length) {
      vGrid.setPointCloud('grid-sas-shell', {
        positions: sasPos,
        normals: sasNorm,
        categories: { pocket: { ids: sasIds, colors: pockCat.colors, labels: pockCat.labels } },
        activeCategory: 'pocket',
        colorMode: 'category',
        shape: 'surfel',
        radius: 0.34,
        opacity: 0.40,
      });
    }
    vGrid.setPointCloud('grid-cloud', {
      positions: gSub.positions,
      channels: baseChannels,
      categories,
      activeChannel: chKey,
      colorMode: 'scalar',
      colormap: cmap,
      vmin,
      vmax,
      filterChannel: filterRange ? chKey : null,
      filterRange,
      shape,
      radius,
      opacity,
    });
    document.getElementById('tag-grid').textContent = `Grid Interior vs SAS Shell (${gSub.count} grid / ${sasIds.length} SAS)`;
    gridClouds = [
      {
        kind: 'sas-pockets',
        id: 'grid-sas-shell',
        needsNormals: true,
        pocketFilter: currentGridPocket !== 'all' ? Number(currentGridPocket) : 0,
        shape: 'surfel',
        radius: 0.34,
        opacity: 0.40,
        colorMode: 'category',
      },
      { kind: 'grid-scalar', channel: chKey, shape, radius, opacity, colormap: cmap, vmin, vmax, filterRange },
    ];
  } else {
    // electro-pot default: razor-sharp voxels over steel backbone with zero foggy surface veil
    vGrid.clearSurface();
    vGrid.setPointCloud('grid-cloud', {
      positions: gSub.positions,
      channels: baseChannels,
      categories,
      activeChannel: chKey,
      colorMode: 'scalar',
      colormap: cmap,
      vmin,
      vmax,
      filterChannel: filterRange ? chKey : null,
      filterRange,
      shape,
      radius,
      opacity,
    });
    document.getElementById('tag-grid').textContent = `Volumetric Grid: ${meta.label} (${cmap})`;
    gridClouds = [{ kind: 'grid-scalar', channel: chKey, shape, radius, opacity, colormap: cmap, vmin, vmax, filterRange }];
  }

  refreshGridLegend(legendCh, cmap, legendVmin, legendVmax);
  const s = vGrid.getSurface();
  document.getElementById('s-grid').textContent =
    `Showing ${gSub.count} pocket_grid voxels (pocket=${currentGridPocket}) | channel=${legendCh} | range=[${legendVmin.toFixed(2)}, ${legendVmax.toFixed(2)}] | surface=${s ? `${s.vertexCount} verts` : 'off'}`;
  renderHighlightedCode(document.getElementById('code-grid'), buildSelfContainedCode({
    title: `Volumetric Pocket Grid: ${currentGridRecipe}`,
    loads: {
      pred: currentGridRecipe === 'grid-vs-sas',
      points: currentGridRecipe === 'grid-vs-sas',
      grid: true,
    },
    gridPocketFilter: currentGridPocket !== 'all' ? Number(currentGridPocket) : 0,
    colorMode: 'steel',
    showHta: true,
    showMetals: true,
    surface: gridSurface,
    clouds: gridClouds,
    project: gridProject,
    heroView: currentGridPocket === 'all',
    orient: currentGridPocket !== 'all' ? { cloud: 'grid-cloud', pocket: Number(currentGridPocket), padding: 1.45 } : null,
  }));
  const gridGallery = recipeGalleries.get('grid');
  if (gridGallery) gridGallery.setActive(currentGridRecipe);
}

async function mountGridViewer() {
  const wrap = document.getElementById('v-grid');
  vGrid = py2Dmol.show(wrap, state.baseFrames || state.cifText, showOpts(wrap));
  allViewers.push(vGrid);
  ensureCartoonGpuStyle(vGrid);
  populateGridChannelSelect();
  renderGridPharmToggles();
  await applyGridRecipe(currentGridRecipe);
}

// =========================================================================
// SECTION 8: POCKET DESCRIPTORS & SHAPE-ELECTROSTATICS ATLAS
// =========================================================================
let vDesc = null;
let currentDescMode = 'axes';
let activeDescPocketId = 1;

function renderDescTable() {
  const tbody = document.getElementById('descTableBody');
  tbody.innerHTML = '';
  const pal = pocketPalette();
  for (const d of state.pocketDescriptors) {
    const aspect = d.lambda3 > 1e-6 ? Math.sqrt(d.lambda1 / d.lambda3) : 1;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><span class="swatch" style="background:${pal[d.id]}"></span> <strong>${escapeHtml(d.name)}</strong></td>
      <td class="num">${d.volume.toFixed(1)}</td>
      <td class="num">${d.numGridPoints}</td>
      <td class="num">${d.sphericity.toFixed(3)}</td>
      <td class="num">${d.radiusOfGyration.toFixed(2)}</td>
      <td class="num">${aspect.toFixed(2)}</td>
      <td class="num">${d.netCharge >= 0 ? '+' : ''}${d.netCharge.toFixed(2)}</td>
      <td class="num">${d.polarityRatio.toFixed(2)}</td>
      <td class="num">${d.dipoleMagnitude.toFixed(1)}</td>
      <td><button type="button" class="btn small desc-fly-btn" data-pid="${d.id}">Fly</button></td>
    `;
    tbody.appendChild(tr);
  }
}

function renderDescScatter() {
  const svg = document.getElementById('descScatterSvg');
  if (!svg) return;
  const descs = state.pocketDescriptors;
  if (!descs.length) {
    svg.innerHTML = '<text x="230" y="110" text-anchor="middle" fill="var(--muted)" font-size="12">No pocket_descriptors.csv.gz loaded</text>';
    return;
  }
  const metric = document.getElementById('descScatterMetric').value;
  const pal = pocketPalette();
  let xLabel = 'Volume (A^3)', yLabel = 'Net Charge', xFn = (d) => d.volume, yFn = (d) => d.netCharge;
  if (metric === 'spher-dipole') {
    xLabel = 'Sphericity'; yLabel = 'Dipole Magnitude (D)';
    xFn = (d) => d.sphericity; yFn = (d) => d.dipoleMagnitude;
  } else if (metric === 'score-vol') {
    xLabel = 'P2Rank Score'; yLabel = 'Volume (A^3)';
    xFn = (d) => d.score; yFn = (d) => d.volume;
  } else if (metric === 'rg-pol') {
    xLabel = 'Radius of Gyration (A)'; yLabel = 'Polarity Ratio';
    xFn = (d) => d.radiusOfGyration; yFn = (d) => d.polarityRatio;
  }
  const xs = descs.map(xFn), ys = descs.map(yFn);
  let xMin = Math.min(...xs), xMax = Math.max(...xs);
  let yMin = Math.min(...ys), yMax = Math.max(...ys);
  const xPad = Math.max(1e-4, (xMax - xMin) * 0.14);
  const yPad = Math.max(1e-4, (yMax - yMin) * 0.16);
  xMin -= xPad; xMax += xPad; yMin -= yPad; yMax += yPad;

  const W = 460, H = 215, ML = 50, MR = 18, MT = 18, MB = 34;
  const PW = W - ML - MR, PH = H - MT - MB;
  const sx = (v) => ML + ((v - xMin) / Math.max(1e-9, xMax - xMin)) * PW;
  const sy = (v) => MT + PH - ((v - yMin) / Math.max(1e-9, yMax - yMin)) * PH;

  const parts = [];
  // Axes and optional zero line
  parts.push(`<rect x="${ML}" y="${MT}" width="${PW}" height="${PH}" fill="none" stroke="var(--border)" stroke-width="1"/>`);
  if (yMin < 0 && yMax > 0) {
    const zy = sy(0);
    parts.push(`<line x1="${ML}" y1="${zy.toFixed(1)}" x2="${ML + PW}" y2="${zy.toFixed(1)}" stroke="var(--muted)" stroke-dasharray="3,3" stroke-opacity="0.55"/>`);
  }
  parts.push(`<text x="${ML + PW / 2}" y="${H - 7}" text-anchor="middle" fill="var(--muted)" font-size="10.5">${xLabel}</text>`);
  parts.push(`<text x="14" y="${MT + PH / 2}" text-anchor="middle" fill="var(--muted)" font-size="10.5" transform="rotate(-90 14 ${MT + PH / 2})">${yLabel}</text>`);
  parts.push(`<text x="${ML}" y="${MT + PH + 13}" fill="var(--muted)" font-size="9.5">${xMin.toFixed(1)}</text>`);
  parts.push(`<text x="${ML + PW}" y="${MT + PH + 13}" text-anchor="end" fill="var(--muted)" font-size="9.5">${xMax.toFixed(1)}</text>`);
  parts.push(`<text x="${ML - 4}" y="${MT + 8}" text-anchor="end" fill="var(--muted)" font-size="9.5">${yMax.toFixed(1)}</text>`);
  parts.push(`<text x="${ML - 4}" y="${MT + PH}" text-anchor="end" fill="var(--muted)" font-size="9.5">${yMin.toFixed(1)}</text>`);

  for (const d of descs) {
    const cx = sx(xFn(d));
    const cy = sy(yFn(d));
    const r = 5 + 7 * Math.max(0, Math.min(1, d.probability));
    const isSel = d.id === activeDescPocketId;
    parts.push(
      `<g class="scatter-pt" data-pid="${d.id}">`
      + `<circle class="scatter-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${pal[d.id]}" fill-opacity="0.86" stroke="${isSel ? 'var(--ink)' : 'var(--panel)'}" stroke-width="${isSel ? 2.4 : 1.2}" data-pid="${d.id}"/>`
      + `<text x="${(cx + r + 3).toFixed(1)}" y="${(cy + 3).toFixed(1)}" fill="var(--ink)" font-size="10" font-weight="650">P${d.id}</text>`
      + `</g>`
    );
  }
  svg.innerHTML = parts.join('');
}

function flyDescToPocket(pid) {
  activeDescPocketId = pid;
  renderDescScatter();
  if (!vDesc) return;
  const sum = typeof vDesc.getPointCloudSummary === 'function' ? vDesc.getPointCloudSummary() : null;
  if (sum && sum['desc-cloud'] && typeof vDesc.orientToPocket === 'function') {
    const pad = currentDescMode === 'volume-bubbles' ? 2.1 : 1.5;
    try {
      vDesc.orientToPocket('desc-cloud', pid, { animate: true, padding: pad, category: 'pocket' });
      return;
    } catch (_) {}
  }
  const gSub = getGridSubset(String(pid));
  if (gSub && gSub.count && typeof vDesc.orientToPoints === 'function') {
    vDesc.orientToPoints(gSub.positions, { animate: true, padding: 1.6 });
    return;
  }
  const d = state.pocketDescriptorById.get(pid);
  if (d && typeof vDesc.getCamera === 'function' && typeof vDesc.setCamera === 'function') {
    const cur = vDesc.getCamera() || { v: 1, rotation: HERO_ROT, zoom: 1.1 };
    const rEq = Math.cbrt((3 * Math.max(1, d.volume)) / (4 * Math.PI));
    vDesc.setCamera(Object.assign({}, cur, { center: d.center, extent: Math.max(8, 2.6 * rEq), zoom: 1.1 }), { animate: true });
  } else if (vDesc.orient) {
    vDesc.orient({ animate: true });
  }
}

async function applyDescMode(mode) {
  currentDescMode = mode;
  document.querySelectorAll('#descModes button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  if (!vDesc || !state.pocketDescriptors.length) {
    document.getElementById('s-desc').textContent = 'No *_pocket_descriptors.csv.gz loaded.';
    return;
  }
  const pal = pocketPalette();
  vDesc.removePointCloud('desc-cloud');
  vDesc.removePointCloud('desc-axes');
  vDesc.removePointCloud('desc-beacons');
  if (vDesc.clearShapes) vDesc.clearShapes();
  if (vDesc.clearLabels) vDesc.clearLabels();
  vDesc.clearSurface();
  applyPositionColorsFast(vDesc, 'steel', null, getContextColorOverrides(true, true));
  const solidSteel = isDarkTheme ? '#7c8ba1' : '#b2bdd0';

  const legendBar = document.getElementById('descLegendBar');
  const legendTicks = document.getElementById('descLegendTicks');
  const legendTitle = document.getElementById('descLegendTitle');
  legendBar.style.display = 'none';
  legendTicks.style.display = 'none';

  const g = state.pocketGrid;
  const pockCatColors = Object.assign({}, ...state.pocketDescriptors.map((d) => ({ [d.id]: pal[d.id] })));
  const pockCatLabels = Object.assign({}, ...state.pocketDescriptors.map((d) => ({ [d.id]: d.name })));

  if (mode === 'axes') {
    if (g && g.count) {
      const subGridSpec = getExplicitSpecForPocket('desc-all-grid', g.positions);
      await vDesc.setSurface({
        atomSource: 'explicit',
        atoms: subGridSpec,
        style: 'fresnel',
        opacity: 0.28,
        sigma: 1.15,
        iso: 0.85,
        spacing: 0.65,
        colorMode: 'solid',
        solidColor: isDarkTheme ? '#60a5fa' : '#7a9ec7',
        hideCartoon: false,
      });
    }
    // Build real GPU 3D principal-moment cylinders + wireframe inertia ellipsoids + 3D labels
    const cyls = [], ells = [], lbls = [];
    const axHex = ['#d47624', '#2486a8', '#8454b2'];
    for (const d of state.pocketDescriptors) {
      const evecs = state.gridAxesById.get(d.id) || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      const rVec = [d.lambda1, d.lambda2, d.lambda3].map((lam) => Math.max(0.8, 1.8 * Math.sqrt(Math.max(0.1, lam))));
      for (let axis = 0; axis < 3; axis++) {
        const halfLen = rVec[axis];
        const dir = evecs[axis];
        cyls.push({
          start: [d.center[0] - dir[0] * halfLen, d.center[1] - dir[1] * halfLen, d.center[2] - dir[2] * halfLen],
          end: [d.center[0] + dir[0] * halfLen, d.center[1] + dir[1] * halfLen, d.center[2] + dir[2] * halfLen],
          radius: axis === 0 ? 0.26 : 0.19,
          color: axHex[axis],
        });
      }
      ells.push({
        center: d.center,
        radii: rVec,
        axes: evecs,
        style: 'wireframe',
        color: pal[d.id] || '#64748b',
      });
      lbls.push({
        position: d.center,
        text: `P${d.id}`,
        subtext: `S=${d.sphericity.toFixed(2)}`,
        color: pal[d.id] || '#2563eb',
      });
    }
    vDesc.setShapes('desc-axes', { cylinders: cyls, ellipsoids: ells, depthMode: 'front', opacity: 0.94 });
    vDesc.setLabels('desc-labels', lbls);
    legendTitle.textContent = '3D Principal Moment Cylinders (Amber=l1, Teal=l2, Violet=l3) & Wireframe Inertia Ellipsoids';
    document.getElementById('tag-desc').textContent = 'GPU 3D Principal Axes & Wireframe Ellipsoids';
    renderHighlightedCode(document.getElementById('code-desc'), buildSelfContainedCode({
      title: 'Pocket Principal Moment Axes (lambda1/2/3)',
      loads: { grid: true, desc: true },
      colorMode: 'steel',
      showHta: true,
      showMetals: true,
      heroView: true,
      surface: { explicit: 'all-grid', style: 'fresnel', opacity: 0.30, explicitOpt: { sigma: 1.15, iso: 0.85, spacing: 0.65 }, colorMode: 'solid', solidColor: isDarkTheme ? '#60a5fa' : '#7a9ec7' },
      clouds: [{ kind: 'desc-axes' }],
    }));
  } else if (mode === 'charge') {
    const chgVals = state.pocketDescriptors.map((d) => d.netCharge);
    const maxAbs = Math.max(1.0, ...chgVals.map((v) => Math.abs(v)));
    if (g && g.count) {
      const voxelCharge = new Float32Array(g.count);
      for (let i = 0; i < g.count; i++) {
        const d = state.pocketDescriptorById.get(g.pocketIds[i]);
        voxelCharge[i] = d ? d.netCharge : 0;
      }
      vDesc.setPointCloud('desc-cloud', {
        positions: g.positions,
        channels: { netCharge: voxelCharge },
        categories: { pocket: { ids: g.pocketIds, colors: pockCatColors, labels: pockCatLabels } },
        activeChannel: 'netCharge',
        colorMode: 'scalar',
        colormap: 'rwb',
        vmin: -maxAbs,
        vmax: maxAbs,
        shape: 'sphere',
        radius: 0.50,
        opacity: 0.92,
      });
    }
    legendTitle.textContent = 'Per-Pocket Net Charge (pocket_net_charge, rwb diverging)';
    legendBar.style.display = 'block';
    legendTicks.style.display = 'flex';
    legendBar.style.background = cmapCssGradient('rwb');
    document.getElementById('descTickMin').textContent = (-maxAbs).toFixed(2);
    document.getElementById('descTickMid').textContent = '0.00';
    document.getElementById('descTickMax').textContent = `+${maxAbs.toFixed(2)}`;
    document.getElementById('tag-desc').textContent = `Per-Pocket Net Charge (rwb, +/-${maxAbs.toFixed(1)})`;
    renderHighlightedCode(document.getElementById('code-desc'), buildSelfContainedCode({
      title: 'Per-Pocket Net Charge (rwb)',
      loads: { grid: true, desc: true },
      colorMode: 'steel',
      showHta: true,
      showMetals: true,
      heroView: true,
      clouds: [{ kind: 'desc-charge', colormap: 'rwb', vmin: -maxAbs, vmax: maxAbs }],
    }));
  } else if (mode === 'dipole') {
    await vDesc.setSurface({ style: 'fresnel', opacity: 0.24, preset: 'standard', colorMode: 'solid', solidColor: solidSteel, hideCartoon: true });
    const origins = [], directions = [], vecCols = [], lbls = [], dipVals = [];
    for (const d of state.pocketDescriptors) {
      const dir = computePocketDipoleVector(d);
      const len = 3.2 + d.dipoleMagnitude * 0.42;
      origins.push(d.center);
      directions.push([dir[0] * len, dir[1] * len, dir[2] * len]);
      vecCols.push(d.dipoleMagnitude > 8 ? '#dc2626' : (d.dipoleMagnitude > 4 ? '#ea580c' : '#2563eb'));
      lbls.push({
        position: d.center,
        text: `P${d.id}`,
        subtext: `${d.dipoleMagnitude.toFixed(1)} D`,
        color: d.dipoleMagnitude > 8 ? '#dc2626' : '#0284c7',
      });
      dipVals.push(d.dipoleMagnitude);
    }
    const maxDip = Math.max(1, ...dipVals);
    vDesc.setVectors('desc-dipole', {
      origins,
      directions,
      colors: vecCols,
      radius: 0.34,
      headRadius: 0.72,
      headLength: 1.45,
      depthMode: 'front',
      opacity: 0.96,
    });
    vDesc.setLabels('desc-labels', lbls);
    legendTitle.textContent = '3D Dipole Vectors (setVectors, Debye magnitude) & World Callout Labels';
    legendBar.style.display = 'block';
    legendTicks.style.display = 'flex';
    legendBar.style.background = 'linear-gradient(90deg, #2563eb, #ea580c, #dc2626)';
    document.getElementById('descTickMin').textContent = '<= 4.0 D';
    document.getElementById('descTickMid').textContent = '4.0 - 8.0 D';
    document.getElementById('descTickMax').textContent = `> 8.0 D (${maxDip.toFixed(1)} D)`;
    document.getElementById('tag-desc').textContent = '3D Dipole Moment Vectors (P1 = 16.1 D)';
    renderHighlightedCode(document.getElementById('code-desc'), buildSelfContainedCode({
      title: 'Pocket 3D Dipole Vectors (setVectors + setLabels)',
      loads: { grid: true, desc: true },
      colorMode: 'none',
      showHta: false,
      showMetals: false,
      heroView: true,
      surface: { style: 'fresnel', opacity: 0.24, preset: 'standard', colorMode: 'solid', solidColor: solidSteel, hideCartoon: true, excludeLigands: true },
      clouds: [{ kind: 'desc-dipole', maxDip }],
    }));
  } else if (mode === 'sphericity') {
    const spVals = state.pocketDescriptors.map((d) => d.sphericity);
    const spMin = Math.min(...spVals), spMax = Math.max(...spVals);
    const spHigh = spMax > spMin ? spMax : spMin + 0.1;
    if (g && g.count) {
      const voxelSp = new Float32Array(g.count);
      for (let i = 0; i < g.count; i++) {
        const d = state.pocketDescriptorById.get(g.pocketIds[i]);
        voxelSp[i] = d ? d.sphericity : spMin;
      }
      vDesc.setPointCloud('desc-cloud', {
        positions: g.positions,
        channels: { sphericity: voxelSp },
        categories: { pocket: { ids: g.pocketIds, colors: pockCatColors, labels: pockCatLabels } },
        activeChannel: 'sphericity',
        colorMode: 'scalar',
        colormap: 'coolwarm',
        vmin: spMin,
        vmax: spHigh,
        shape: 'sphere',
        radius: 0.50,
        opacity: 0.92,
      });
    }
    legendTitle.textContent = 'Pocket Sphericity (0.085 elongated clefts cobalt -> 0.221 compact globules crimson)';
    legendBar.style.display = 'block';
    legendTicks.style.display = 'flex';
    legendBar.style.background = cmapCssGradient('coolwarm');
    document.getElementById('descTickMin').textContent = spMin.toFixed(3);
    document.getElementById('descTickMid').textContent = ((spMin + spMax) * 0.5).toFixed(3);
    document.getElementById('descTickMax').textContent = spMax.toFixed(3);
    document.getElementById('tag-desc').textContent = `Sphericity Atlas (coolwarm, ${spMin.toFixed(3)}..${spMax.toFixed(3)})`;
    renderHighlightedCode(document.getElementById('code-desc'), buildSelfContainedCode({
      title: 'Pocket Sphericity & Elongation (coolwarm)',
      loads: { grid: true, desc: true },
      colorMode: 'steel',
      showHta: true,
      showMetals: true,
      heroView: true,
      clouds: [{ kind: 'desc-sphericity', colormap: 'coolwarm', vmin: spMin, vmax: spHigh }],
    }));
  } else if (mode === 'volume-bubbles') {
    const cPos = [], cIds = [], cVol = [], cRad = [];
    for (const d of state.pocketDescriptors) {
      cPos.push(d.center[0], d.center[1], d.center[2]);
      cIds.push(d.id);
      cVol.push(d.volume);
      const eqR = Math.cbrt((3 * Math.max(1, d.volume)) / (4 * Math.PI));
      cRad.push(eqR);
    }
    vDesc.setPointCloud('desc-cloud', {
      positions: new Float32Array(cPos),
      channels: { volume: new Float32Array(cVol) },
      categories: { pocket: { ids: new Int32Array(cIds), colors: pockCatColors, labels: pockCatLabels } },
      activeCategory: 'pocket',
      colorMode: 'category',
      radii: new Float32Array(cRad),
      shape: 'sphere',
      opacity: 0.68,
    });
    legendTitle.textContent = 'Equivalent-Volume Centroid Spheres: r = cbrt(3 * V / (4 * pi)), 3.37..5.17 A radius';
    document.getElementById('tag-desc').textContent = 'Volume-Equivalent Spheres (160.7..578.9 A^3)';
    renderHighlightedCode(document.getElementById('code-desc'), buildSelfContainedCode({
      title: 'Volume-Equivalent Pocket Spheres',
      loads: { pred: true, desc: true },
      colorMode: 'steel',
      showHta: true,
      showMetals: true,
      heroView: true,
      clouds: [{ kind: 'desc-bubbles' }],
    }));
  }

  const descGallery = recipeGalleries.get('desc');
  if (descGallery) descGallery.setActive(mode);

  const p1 = state.pocketDescriptorById.get(1);
  document.getElementById('s-desc').textContent = p1
    ? `Loaded ${state.pocketDescriptors.length} pocket descriptor rows | P1 volume=${p1.volume.toFixed(2)} A^3, sphericity=${p1.sphericity.toFixed(3)}, netCharge=${p1.netCharge.toFixed(2)}, dipole=${p1.dipoleMagnitude.toFixed(1)} D`
    : `Loaded ${state.pocketDescriptors.length} pocket descriptor rows`;
}

async function mountDescViewer() {
  const wrap = document.getElementById('v-desc');
  vDesc = py2Dmol.show(wrap, state.baseFrames || state.cifText, showOpts(wrap));
  allViewers.push(vDesc);
  ensureCartoonGpuStyle(vDesc);
  if (vDesc.clearShapes) vDesc.clearShapes();
  if (vDesc.clearLabels) vDesc.clearLabels();
  renderDescTable();
  renderDescScatter();
  await applyDescMode(currentDescMode);
  applyHeroView(vDesc);
}

// =========================================================================
// SECTION 9: MULTI-POCKET GRID BLOBS (TIGHTNESS & BLOBBINESS STUDIO)
// =========================================================================
let vBlobs = null;
let currentBlobPreset = 'organic-blobs';
let currentBlobFocus = 'all';
let blobRemeshTimer = null;

const BLOB_PRESETS = {
  'tight-voxel': {
    title: '1. Tight Voxel Hug',
    badge: 'sigma 0.62 · iso 0.78',
    desc: 'Small sigma hugs the 1.2 A voxel lattice tightly, revealing dimpled micro-subpockets.',
    sigma: 0.62,
    iso: 0.78,
    spacing: 0.38,
    style: 'shaded',
    opacity: 0.96,
    showGrid: false,
    hideCartoon: false,
    gridRadius: 0.28,
    gridOpacity: 0.88,
  },
  'fitted-mold': {
    title: '2. Fitted Cavity Molds',
    badge: 'sigma 0.90 · iso 0.95',
    desc: 'Balanced sigma and iso skin closely conform to each pocket mouth without over-inflating.',
    sigma: 0.90,
    iso: 0.95,
    spacing: 0.48,
    style: 'shaded',
    opacity: 0.92,
    showGrid: false,
    hideCartoon: false,
    gridRadius: 0.28,
    gridOpacity: 0.88,
  },
  'organic-blobs': {
    title: '3. Smooth Organic Blobs',
    badge: 'sigma 1.28 · iso 0.95',
    desc: 'Medium Gaussian smoothing rounds out lattice facets into sculptural organic cavity lobes.',
    sigma: 1.28,
    iso: 0.95,
    spacing: 0.58,
    style: 'shaded',
    opacity: 0.88,
    showGrid: false,
    hideCartoon: false,
    gridRadius: 0.26,
    gridOpacity: 0.85,
  },
  'plush-metaball': {
    title: '4. Plush Inflated Blobs',
    badge: 'sigma 1.95 · iso 0.72',
    desc: 'Wide sigma and low iso inflate each pocket into soft, pillowy metaball lobes.',
    sigma: 1.95,
    iso: 0.72,
    spacing: 0.74,
    style: 'shaded',
    opacity: 0.90,
    showGrid: false,
    hideCartoon: false,
    gridRadius: 0.26,
    gridOpacity: 0.82,
  },
  'glass-skin-blobs': {
    title: '5. Glass Skin + Pocket Blobs',
    badge: 'Multi-Surface + Labels',
    desc: 'Dual surface stack: outer protein Fresnel glass ("skin") framing inner pocket palette blobs ("blobs") + 3D labels.',
    sigma: 1.15,
    iso: 0.90,
    spacing: 0.52,
    style: 'shaded',
    opacity: 0.92,
    showGrid: false,
    hideCartoon: true,
    outerSkin: true,
    showLabels: true,
    gridRadius: 0.26,
    gridOpacity: 0.85,
  },
  'wireframe-cages': {
    title: '6. Wireframe Cavity Cages',
    badge: 'style: wireframe',
    desc: 'Crisp Surface Nets wireframe cages expose internal ligands and backbone inside each colored pocket volume.',
    sigma: 1.05,
    iso: 0.92,
    spacing: 0.56,
    style: 'wireframe',
    opacity: 0.94,
    showGrid: false,
    hideCartoon: false,
    gridRadius: 0.26,
    gridOpacity: 0.85,
  },
};

const blobVisible = new Map();

function ensureBlobVisibilityInit() {
  if (blobVisible.size === 0 && state.predictions.length) {
    blobVisible.set(0, false);
    for (const p of state.predictions) blobVisible.set(p.id, true);
  }
}

let blobOuterSkin = false;
let blobShowLabels = false;
let blobGridRadius = 0.26;
let blobGridOpacity = 0.85;

function getBlobVisibleObj() {
  ensureBlobVisibilityInit();
  const out = {};
  for (const [k, v] of blobVisible.entries()) out[k] = v;
  return out;
}

function syncBlobLabels() {
  if (!vBlobs) return;
  if (blobShowLabels && typeof vBlobs.setLabels === 'function') {
    const pal = pocketPalette();
    const items = state.predictions
      .filter((p) => blobVisible.get(p.id) !== false)
      .map((p) => ({
        position: p.center,
        text: `P${p.id}`,
        subtext: `${p.score.toFixed(1)}`,
        color: pal[p.id],
      }));
    vBlobs.setLabels('blob-labels', items);
  } else if (typeof vBlobs.clearLabels === 'function') {
    vBlobs.clearLabels('blob-labels');
  }
}

function getGridPocketBlobSpec() {
  const g = state.pocketGrid;
  if (!g || !g.count) return null;
  const chNames = Array.from(g.pocketIds, (id) => 'P' + id);
  return getExplicitSpecForPocket('all-grid-pockets', g.positions, g.pocketIds, chNames);
}

function renderBlobPocketLegend() {
  const el = document.getElementById('blobPocketLegend');
  if (!el) return;
  ensureBlobVisibilityInit();
  const pal = pocketPalette();
  el.innerHTML = state.predictions.map((p) => {
    const col = pal[p.id] || pal[0];
    const vis = blobVisible.get(p.id) !== false;
    return `<button type="button" class="pocket-toggle-chip${vis ? '' : ' muted'}" data-pocket-id="${p.id}" title="Toggle Pocket ${p.id} visibility (zero-remesh)"><span class="swatch" style="background:${col}"></span> P${p.id} (${p.score.toFixed(1)})</button>`;
  }).join('');
  el.querySelectorAll('button[data-pocket-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pid = Number(btn.dataset.pocketId);
      blobVisible.set(pid, blobVisible.get(pid) === false);
      renderBlobPocketLegend();
      if (vBlobs) {
        const visObj = getBlobVisibleObj();
        if (typeof vBlobs.setSurfaceCategoryState === 'function') {
          vBlobs.setSurfaceCategoryState('blobs', { visible: visObj });
        }
        if (typeof vBlobs.setPointCloudCategoryState === 'function') {
          vBlobs.setPointCloudCategoryState('blob-seeds', { visible: visObj });
        }
        syncBlobLabels();
        if (lastBlobSnippetCfg) {
          const blobsSf = (lastBlobSnippetCfg.surfaces || []).find((sf) => sf.id === 'blobs');
          const anyHidden = state.predictions.some((p) => blobVisible.get(p.id) === false);
          if (blobsSf) {
            if (anyHidden) blobsSf.categoryVisible = visObj;
            else delete blobsSf.categoryVisible;
          }
          const palNow = pocketPalette();
          lastBlobSnippetCfg.labels = blobShowLabels
            ? state.predictions.filter((p) => blobVisible.get(p.id) !== false).map((p) => ({ position: p.center, text: `P${p.id}`, subtext: `${p.score.toFixed(1)}`, color: palNow[p.id] }))
            : null;
          renderHighlightedCode(document.getElementById('code-blobs'), buildSelfContainedCode(lastBlobSnippetCfg));
        }
      }
    });
  });
}

function syncBlobUiFromSpec(spec) {
  document.getElementById('blobSigma').value = String(spec.sigma);
  document.getElementById('blobSigmaVal').textContent = `${spec.sigma.toFixed(2)} A`;
  document.getElementById('blobIso').value = String(spec.iso);
  document.getElementById('blobIsoVal').textContent = spec.iso.toFixed(2);
  document.getElementById('blobSpacing').value = String(spec.spacing);
  document.getElementById('blobSpacingVal').textContent = `${spec.spacing.toFixed(2)} A`;
  document.getElementById('blobOpacity').value = String(spec.opacity);
  document.getElementById('blobOpacityVal').textContent = spec.opacity.toFixed(2);
  setSegActive('blobStyleSeg', spec.style);
  document.getElementById('blobShowGrid').checked = !!spec.showGrid;
  document.getElementById('blobHideCartoon').checked = !!spec.hideCartoon;
}

async function applyBlobPreset(presetId) {
  const spec = BLOB_PRESETS[presetId];
  if (!spec) return;
  currentBlobPreset = presetId;
  blobOuterSkin = !!spec.outerSkin;
  blobShowLabels = !!spec.showLabels;
  blobGridRadius = spec.gridRadius || 0.26;
  blobGridOpacity = spec.gridOpacity || 0.85;
  blobVisible.clear();
  ensureBlobVisibilityInit();
  document.querySelectorAll('#blobPresets button').forEach((b) => {
    b.classList.toggle('active', b.dataset.preset === presetId);
  });
  syncBlobUiFromSpec(spec);
  const g = recipeGalleries.get('blobs');
  if (g) g.setActive(presetId);
  await updateBlobViewer(true);
}

let lastBlobSnippetCfg = null;

async function updateBlobViewer(remesh) {
  if (!vBlobs || !state.pocketGrid || !state.pocketGrid.count) return;
  const g = state.pocketGrid;
  const blobSpec = getGridPocketBlobSpec();
  if (!blobSpec) return;

  const pal = pocketPalette();
  const sigma = parseFloat(document.getElementById('blobSigma').value) || 1.28;
  const iso = parseFloat(document.getElementById('blobIso').value) || 0.95;
  const spacing = parseFloat(document.getElementById('blobSpacing').value) || 0.58;
  const opacity = parseFloat(document.getElementById('blobOpacity').value) || 0.88;
  const style = getSegVal('blobStyleSeg') || 'shaded';
  const showGrid = document.getElementById('blobShowGrid').checked;
  const hideCartoon = document.getElementById('blobHideCartoon').checked;
  const gridRadius = blobGridRadius;
  const gridOpacity = blobGridOpacity;
  const useOuterSkin = blobOuterSkin;
  const visObj = getBlobVisibleObj();

  applyPositionColorsFast(vBlobs, 'steel', null, getContextColorOverrides(true, true));
  renderBlobPocketLegend();

  const pockCols = Object.assign({ 0: pal[0] }, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] })));
  const pockLbls = Object.assign({ 0: 'Unassigned' }, ...state.predictions.map((p) => ({ [p.id]: p.name })));

  const t0 = performance.now();
  if (useOuterSkin) {
    await vBlobs.setSurface('skin', {
      style: 'fresnel',
      opacity: 0.28,
      preset: 'coarse',
      colorMode: 'solid',
      solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0',
      order: 2,
      hideCartoon,
    });
  } else if (vBlobs.removeSurface) {
    vBlobs.removeSurface('skin');
  }

  if (remesh || !vBlobs.getSurface('blobs')) {
    await vBlobs.setSurface('blobs', {
      atomSource: 'explicit',
      atoms: blobSpec,
      colorMode: 'palette',
      palette: pockCols,
      categoryVisible: visObj,
      style,
      opacity,
      sigma,
      iso,
      spacing,
      adaptSmall: false,
      order: 1,
      hideCartoon,
    });
  } else {
    vBlobs.updateSurfaceStyle('blobs', {
      colorMode: 'palette',
      palette: pockCols,
      categoryVisible: visObj,
      style,
      opacity,
      hideCartoon,
    });
  }
  const buildMs = performance.now() - t0;

  syncBlobLabels();

  vBlobs.setPointCloud('blob-seeds', {
    positions: g.positions,
    categories: { pocket: { ids: g.pocketIds, colors: pockCols, labels: pockLbls, visible: visObj } },
    activeCategory: 'pocket',
    colorMode: 'category',
    shape: 'sphere',
    radius: gridRadius,
    opacity: gridOpacity,
    visible: showGrid,
  });

  const sf = vBlobs.getSurface('blobs');
  const matchedPreset = BLOB_PRESETS[currentBlobPreset];
  const presetLabel = matchedPreset ? matchedPreset.title.replace(/^\d+\.\s*/, '') : 'Custom';
  document.getElementById('tag-blobs').textContent = `${presetLabel} | sigma=${sigma.toFixed(2)} iso=${iso.toFixed(2)} h=${spacing.toFixed(2)}`;
  document.getElementById('s-blobs').textContent =
    `All ${state.predictions.length} pockets (${g.count} grid pts) | sigma=${sigma.toFixed(2)} A, iso=${iso.toFixed(2)}, spacing=${spacing.toFixed(2)} A | style=${style} (opacity=${opacity.toFixed(2)}) | mesh=${sf ? `${sf.vertexCount} verts / ${sf.triCount} tris` : '0'} (${buildMs.toFixed(0)} ms)`;

  const blobClouds = showGrid ? [{ kind: 'grid-pockets-cat', id: 'grid-seeds', radius: gridRadius, opacity: gridOpacity }] : [];
  const needOrientCloud = currentBlobFocus !== 'all' && !showGrid;
  if (needOrientCloud) {
    blobClouds.push({ kind: 'grid-pockets-cat', id: 'grid-seeds', radius: gridRadius, opacity: gridOpacity, visible: false });
  }

  const blobSurfaces = [];
  if (useOuterSkin) {
    blobSurfaces.push({
      id: 'skin',
      style: 'fresnel',
      opacity: 0.28,
      preset: 'coarse',
      colorMode: 'solid',
      solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0',
      order: 2,
      hideCartoon,
    });
  }
  const anyBlobHidden = state.predictions.some((p) => blobVisible.get(p.id) === false);
  blobSurfaces.push({
    id: 'blobs',
    explicit: 'all-grid-pockets',
    style,
    opacity,
    colorMode: 'palette',
    order: 1,
    hideCartoon,
    ...(anyBlobHidden ? { categoryVisible: visObj } : {}),
    explicitOpt: { sigma: Number(sigma.toFixed(2)), iso: Number(iso.toFixed(2)), spacing: Number(spacing.toFixed(2)), adaptSmall: false },
  });

  lastBlobSnippetCfg = {
    title: `Multi-Pocket Grid Blobs (${presetLabel})`,
    loads: { grid: true },
    colorMode: 'steel',
    showHta: true,
    showMetals: true,
    surfaces: blobSurfaces,
    clouds: blobClouds,
    labels: blobShowLabels
      ? state.predictions.filter((p) => blobVisible.get(p.id) !== false).map((p) => ({ position: p.center, text: `P${p.id}`, subtext: `${p.score.toFixed(1)}`, color: pal[p.id] }))
      : null,
    heroView: currentBlobFocus === 'all',
    orient: currentBlobFocus !== 'all' ? { cloud: 'grid-seeds', pocket: Number(currentBlobFocus), padding: 1.45 } : null,
  };
  renderHighlightedCode(document.getElementById('code-blobs'), buildSelfContainedCode(lastBlobSnippetCfg));
}

async function mountBlobViewer() {
  const wrap = document.getElementById('v-blobs');
  if (!wrap || !state.pocketGrid || !state.pocketGrid.count) return;
  vBlobs = py2Dmol.show(wrap, state.baseFrames || state.cifText, showOpts(wrap));
  allViewers.push(vBlobs);
  ensureCartoonGpuStyle(vBlobs);
  await applyBlobPreset(currentBlobPreset);
  applyHeroView(vBlobs);
}

// =========================================================================
// SECTION 10: ADVANCED GPU LAYERS (ISOSURFACES, CUTAWAYS, CUSTOM LUTS)
// =========================================================================
let vAdv = null;
let currentAdvRecipe = 'planar-cutaway';
let advCustomCmapRegistered = false;
let advIsoTimer = null;
let advMountedRecipe = null;

function ensureAdvCustomColormap() {
  if (advCustomCmapRegistered) return;
  if (typeof py2Dmol !== 'undefined' && typeof py2Dmol.registerColormap === 'function') {
    py2Dmol.registerColormap('alabasterCrimson', ['#eef2f6', '#e07a5f', '#b91c1c']);
    advCustomCmapRegistered = true;
  }
}

const ADV_RECIPES = {
  'planar-cutaway': {
    title: '1. Planar Cutaway + P1 Blob',
    badge: 'setClipPlane + Planar Cap',
    desc: 'Sliced steel receptor shell with solid cutaway wall reveals nested Pocket 1 cavity blob, HTA and catalytic ZN.',
    clipOn: true,
    clipOffset: 0.0,
    capMode: 'planar',
    isoLevel: 0.22,
    cmap: 'alabasterCrimson',
    reverse: false,
    scalarFade: false,
    showLabels: true,
  },
  'electro-iso': {
    title: '2. Electrostatic Isosurface',
    badge: 'setIsosurface (mesh)',
    desc: 'Surface Nets bipolar mesh extracts positive (blue) and negative (crimson) electrostatic potential lobes inside P1.',
    clipOn: false,
    clipOffset: 0.0,
    capMode: 'planar',
    isoLevel: 0.22,
    cmap: 'rdbu',
    reverse: false,
    scalarFade: false,
    showLabels: true,
  },
  'glass-pocket-stack': {
    title: '3. Glass Skin + 7 Blobs',
    badge: 'Dual Named Surfaces',
    desc: 'Separate named outer protein Fresnel slot ("outer") layered cleanly over internal P1..P7 blobs and 3D labels.',
    clipOn: false,
    clipOffset: 0.0,
    capMode: 'planar',
    isoLevel: 0.22,
    cmap: 'teal',
    reverse: false,
    scalarFade: false,
    showLabels: true,
  },
  'scalar-opacity': {
    title: '4. Custom LUT + Opacity Fade',
    badge: 'scalarOpacity + reverse',
    desc: 'Registered custom colormap projected onto Fresnel glass with scalarOpacity discarding low-score regions.',
    clipOn: false,
    clipOffset: 0.0,
    capMode: 'planar',
    isoLevel: 0.22,
    cmap: 'alabasterCrimson',
    reverse: false,
    scalarFade: true,
    showLabels: false,
  },
  'wireframe-vectors': {
    title: '5. Wireframe + ZN Coordination',
    badge: 'setShapes + setVectors',
    desc: 'Wireframe Pocket 1 lattice encloses dashed Zn2+ tetrahedral coordination bonds, dipole vector, and 3D labels.',
    clipOn: false,
    clipOffset: 0.0,
    capMode: 'planar',
    isoLevel: 0.22,
    cmap: 'ylorrd',
    reverse: false,
    scalarFade: false,
    showLabels: true,
  },
};

function syncAdvUiFromRecipe(spec) {
  document.getElementById('advClipOn').checked = !!spec.clipOn;
  document.getElementById('advClipOffset').value = String(spec.clipOffset);
  document.getElementById('advClipOffsetVal').textContent = `${spec.clipOffset >= 0 ? '+' : ''}${spec.clipOffset.toFixed(1)} A`;
  setSegActive('advCapSeg', spec.capMode || 'planar');
  document.getElementById('advIsoLevel').value = String(spec.isoLevel);
  document.getElementById('advIsoLevelVal').textContent = spec.isoLevel.toFixed(2);
  document.getElementById('advCmap').value = spec.cmap || 'alabasterCrimson';
  document.getElementById('advCmapRev').checked = !!spec.reverse;
  document.getElementById('advScalarFade').checked = !!spec.scalarFade;
  document.getElementById('advShowLabels').checked = !!spec.showLabels;
}

async function applyAdvRecipe(recipeId) {
  const spec = ADV_RECIPES[recipeId];
  if (!spec) return;
  currentAdvRecipe = recipeId;
  document.querySelectorAll('#advRecipes button').forEach((b) => {
    b.classList.toggle('active', b.dataset.recipe === recipeId);
  });
  syncAdvUiFromRecipe(spec);
  const g = recipeGalleries.get('adv');
  if (g) g.setActive(recipeId);
  await updateAdvViewer(true);
}

async function renderAdvScene(mv, cfg) {
  ensureAdvCustomColormap();
  const pal = pocketPalette();
  const gAll = state.pocketGrid;
  const g1 = getGridSubset('1');
  const p1 = state.predictions[0];
  const p1Ctr = p1 ? p1.center : [0, 0, 0];
  const solidSteel = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
  const capCol = isDarkTheme ? '#3b4a62' : '#d8e0ec';

  mv.clearSurface();
  for (const cid of ['esp-orient', 'sas-proj', 'wire-orient']) mv.removePointCloud(cid);
  if (mv.clearShapes) mv.clearShapes();
  if (mv.clearLabels) mv.clearLabels();
  if (mv.clearClipPlanes) mv.clearClipPlanes();
  applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));

  // Normal along hero camera -Z_view so front hemisphere slices open and cutaway wall faces the viewer
  const sliceNormal = [-0.9336, 0.3430, 0.1035];
  const slicePoint = [
    p1Ctr[0] - sliceNormal[0] * (1.2 - cfg.clipOffset),
    p1Ctr[1] - sliceNormal[1] * (1.2 - cfg.clipOffset),
    p1Ctr[2] - sliceNormal[2] * (1.2 - cfg.clipOffset),
  ];

  if (cfg.recipe === 'planar-cutaway') {
    if (g1 && g1.count) {
      await mv.setSurface('p1-blob', {
        atomSource: 'explicit',
        atoms: getExplicitSpecForPocket('adv-p1-grid', g1.positions),
        style: 'shaded',
        opacity: 1.0,
        sigma: 0.96,
        iso: 0.88,
        spacing: 0.52,
        adaptSmall: false,
        colorMode: 'solid',
        solidColor: pal[1],
        clipCap: cfg.capMode === 'none' ? false : cfg.capMode,
        clipCapColor: pal[1],
        order: 0,
        hideCartoon: false,
      });
    }
    await mv.setSurface('prot', {
      style: 'shaded',
      opacity: 1.0,
      preset: 'coarse',
      colorMode: 'solid',
      solidColor: solidSteel,
      clipCap: cfg.capMode === 'none' ? false : cfg.capMode,
      clipCapColor: capCol,
      order: 1,
      hideCartoon: false,
      excludeLigands: true,
    });
    if (cfg.clipOn && mv.setClipPlane) {
      mv.setClipPlane({
        normal: sliceNormal,
        point: slicePoint,
        cap: cfg.capMode === 'none' ? false : cfg.capMode,
      });
    }
    if (cfg.showLabels && p1) {
      setCompactLabels(mv, 'adv-labels', [
        cfg.compact
          ? { position: p1.center, text: 'P1', offset: [0, 10], color: pal[1] }
          : { position: p1.center, text: 'Pocket 1', subtext: `${p1.score.toFixed(1)}`, color: pal[1] },
      ], !!cfg.compact);
    }
    applyHeroView(mv);
    return {
      legendTitle: 'Solid Planar Cutaway Cap + Nested Pocket 1 Cavity Wall',
      legendDesc: 'Clip plane slices the opaque steel skin across Pocket 1; HTA inhibitor and Zn2+ sit inside the exposed pocket.',
      grad: null,
      code: {
        title: 'Multi-Surface Planar Cutaway Cap Across Pocket 1',
        loads: { pred: true, grid: true },
        colorMode: 'steel',
        showHta: true,
        showMetals: true,
        gridPocketFilter: 1,
        surfaces: [
          { id: 'p1-blob', explicit: 'pocket-grid', style: 'shaded', opacity: 1.0, explicitOpt: { sigma: 0.96, iso: 0.88, spacing: 0.52, adaptSmall: false }, colorMode: 'solid', solidColor: pal[1], clipCap: cfg.capMode === 'none' ? false : cfg.capMode, clipCapColor: pal[1], order: 0 },
          { id: 'prot', style: 'shaded', opacity: 1.0, preset: 'coarse', colorMode: 'solid', solidColor: solidSteel, clipCap: cfg.capMode === 'none' ? false : cfg.capMode, clipCapColor: capCol, order: 1, hideCartoon: false, excludeLigands: true },
        ],
        clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: cfg.capMode === 'none' ? false : cfg.capMode } : null,
        labels: cfg.showLabels && p1 ? [{ position: p1.center, text: 'Pocket 1', subtext: `${p1.score.toFixed(1)}`, color: pal[1] }] : null,
        heroView: true,
      },
    };
  }

  if (cfg.recipe === 'electro-iso') {
    const posCol = cfg.reverse ? '#dc2626' : '#2563eb';
    const negCol = cfg.reverse ? '#2563eb' : '#dc2626';
    if (g1 && g1.count && g1.channels['electrostatics.potential']) {
      await mv.setIsosurface('esp-iso', {
        points: g1.positions,
        values: g1.channels['electrostatics.potential'],
        iso: cfg.isoLevel,
        sign: 'both',
        style: 'mesh',
        opacity: 0.82,
        colorMode: 'palette',
        palette: { 1: posCol, 2: negCol },
        hideCartoon: false,
      });
      mv.setPointCloud('esp-orient', {
        positions: g1.positions,
        categories: { pocket: { ids: g1.pocketIds, colors: { 1: pal[1] } } },
        activeCategory: 'pocket',
        visible: false,
      });
      if (cfg.clipOn && mv.setClipPlane) {
        mv.setClipPlane({ normal: sliceNormal, point: slicePoint, cap: false });
      }
      if (cfg.showLabels && p1) {
        setCompactLabels(mv, 'adv-labels', [
          cfg.compact
            ? { position: p1.center, text: 'ESP +/-', offset: [0, 10], color: posCol }
            : { position: p1.center, text: 'ESP +/-', subtext: `iso=${cfg.isoLevel.toFixed(2)}`, offset: [0, 14], color: posCol },
        ], !!cfg.compact);
      }
      mv.orientToPocket('esp-orient', 1, { animate: false, padding: 1.55, category: 'pocket' });
    }
    return {
      legendTitle: `Electrostatic Isosurface Contours (iso = +/-${cfg.isoLevel.toFixed(2)})`,
      legendDesc: `Surface Nets dual-sign mesh draws positive potential lobes (${cfg.reverse ? 'crimson' : 'blue'}) and negative acidic lobes (${cfg.reverse ? 'blue' : 'crimson'}).`,
      grad: cmapCssGradient('rdbu', cfg.reverse),
      ticks: [`-${cfg.isoLevel.toFixed(2)}`, '0.00', `+${cfg.isoLevel.toFixed(2)}`],
      code: {
        title: 'Surface Nets Electrostatic Potential Isosurface (mesh)',
        loads: { grid: true },
        colorMode: 'steel',
        showHta: true,
        showMetals: true,
        gridPocketFilter: 1,
        isosurface: { id: 'esp-iso', iso: cfg.isoLevel, sign: 'both', style: 'mesh', opacity: 0.82, posColor: posCol, negColor: negCol, hideCartoon: false },
        clouds: [{ kind: 'grid-pockets-cat', id: 'esp-orient', visible: false }],
        clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: false } : null,
        labels: cfg.showLabels && p1 ? [{ position: p1.center, text: 'ESP +/-', subtext: `iso=${cfg.isoLevel.toFixed(2)}`, color: posCol }] : null,
        orient: { cloud: 'esp-orient', pocket: 1, padding: 1.55 },
      },
    };
  }

  if (cfg.recipe === 'glass-pocket-stack') {
    const pockCols = Object.assign({ 0: pal[0] }, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] })));
    await mv.setSurface('outer', {
      style: 'fresnel',
      opacity: 0.28,
      preset: 'coarse',
      colorMode: 'solid',
      solidColor: solidSteel,
      order: 2,
      hideCartoon: false,
      excludeLigands: true,
    });
    if (gAll && gAll.count) {
      await mv.setSurface('pockets', {
        atomSource: 'explicit',
        atoms: getGridPocketBlobSpec(),
        style: 'shaded',
        opacity: 0.94,
        sigma: 1.12,
        iso: 0.90,
        spacing: 0.54,
        adaptSmall: false,
        colorMode: 'palette',
        palette: pockCols,
        order: 1,
        hideCartoon: false,
      });
    }
    if (cfg.clipOn && mv.setClipPlane) {
      mv.setClipPlane({ normal: sliceNormal, point: slicePoint, cap: cfg.capMode === 'none' ? false : cfg.capMode, capColor: capCol });
    }
    if (cfg.showLabels) {
      setCompactLabels(mv, 'adv-labels', state.predictions.map((p) => (
        cfg.compact
          ? { position: p.center, text: `P${p.id}`, color: pal[p.id] }
          : { position: p.center, text: `P${p.id}`, subtext: `${p.score.toFixed(1)}`, color: pal[p.id] }
      )), !!cfg.compact);
    }
    applyHeroView(mv);
    return {
      legendTitle: 'Named Multi-Surface Stack ("outer" Fresnel + "pockets" Palette)',
      legendDesc: 'Two independent named surface slots sorted cleanly with world-projected 3D pocket callout pills.',
      grad: null,
      code: {
        title: 'Multi-Surface Stack (Outer Glass + P1..P7 Blobs + 3D Labels)',
        loads: { grid: true },
        colorMode: 'steel',
        showHta: true,
        showMetals: true,
        surfaces: [
          { id: 'outer', style: 'fresnel', opacity: 0.28, preset: 'coarse', colorMode: 'solid', solidColor: solidSteel, order: 2, excludeLigands: true },
          { id: 'pockets', explicit: 'all-grid-pockets', style: 'shaded', opacity: 0.94, explicitOpt: { sigma: 1.12, iso: 0.90, spacing: 0.54, adaptSmall: false }, colorMode: 'palette', order: 1 },
        ],
        clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: cfg.capMode === 'none' ? false : cfg.capMode, capColor: capCol } : null,
        labels: cfg.showLabels ? state.predictions.map((p) => ({ position: p.center, text: `P${p.id}`, subtext: `${p.score.toFixed(1)}`, color: pal[p.id] })) : null,
        heroView: true,
      },
    };
  }

  if (cfg.recipe === 'scalar-opacity') {
    await mv.setSurface('prot', {
      style: 'fresnel',
      opacity: 0.96,
      preset: 'coarse',
      hideCartoon: false,
      excludeLigands: true,
    });
    mv.setPointCloud('sas-proj', {
      positions: state.positions,
      channels: { score: state.channels.score },
      activeChannel: 'score',
      visible: false,
    });
    await mv.projectPointCloudToSurface('sas-proj', 'score', {
      surfaceId: 'prot',
      colormap: cfg.cmap,
      reverse: cfg.reverse,
      vmin: 0.015,
      vmax: 0.42,
      cutoff: 9.0,
      power: 1.5,
    });
    if (cfg.scalarFade) {
      mv.updateSurfaceStyle('prot', {
        scalarOpacity: { min: 0.14, max: 0.96, vmin: 0.015, vmax: 0.42, discardBelow: 0.012, reverse: false },
      });
    }
    if (cfg.clipOn && mv.setClipPlane) {
      mv.setClipPlane({ normal: sliceNormal, point: slicePoint, cap: false });
    }
    if (cfg.showLabels && p1) {
      setCompactLabels(mv, 'adv-labels', [
        { position: p1.center, text: 'High Score', subtext: `cmap=${cfg.cmap}`, color: '#b91c1c' },
      ], !!cfg.compact);
    }
    applyHeroView(mv);
    return {
      legendTitle: `Custom LUT (${cfg.cmap}${cfg.reverse ? ' reversed' : ''}) + scalarOpacity Gate`,
      legendDesc: 'Registered multi-stop LUT with fragment alpha driven directly by projected ligandability score.',
      grad: cmapCssGradient(cfg.cmap, cfg.reverse),
      ticks: ['0.015 (fade)', '0.22', '0.42 (opaque)'],
      code: {
        title: `Custom Registered Colormap (${cfg.cmap}) + scalarOpacity Gate`,
        loads: { points: true },
        customColormap: cfg.cmap === 'alabasterCrimson' ? { name: 'alabasterCrimson', stops: ['#eef2f6', '#e07a5f', '#b91c1c'] } : null,
        colorMode: 'steel',
        showHta: true,
        showMetals: true,
        surface: { id: 'prot', style: 'fresnel', opacity: 0.96, preset: 'coarse', hideCartoon: false, excludeLigands: true },
        clouds: [{ kind: 'sas-all', id: 'sas-proj', activeChannel: 'score', visible: false }],
        project: {
          cloud: 'sas-proj',
          surfaceId: 'prot',
          channel: 'score',
          colormap: cfg.cmap,
          reverse: cfg.reverse,
          vmin: 0.015,
          vmax: 0.42,
          cutoff: 9.0,
          power: 1.5,
          scalarOpacity: cfg.scalarFade ? { min: 0.14, max: 0.96, vmin: 0.015, vmax: 0.42, discardBelow: 0.012 } : null,
        },
        clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: false } : null,
        labels: cfg.showLabels && p1 ? [{ position: p1.center, text: 'High Score', subtext: `cmap=${cfg.cmap}`, color: '#b91c1c' }] : null,
        heroView: true,
      },
    };
  }

  // 5. wireframe-vectors
  if (g1 && g1.count) {
    await mv.setSurface('p1-wire', {
      atomSource: 'explicit',
      atoms: getExplicitSpecForPocket('adv-p1-wire', g1.positions),
      style: 'wireframe',
      opacity: 0.92,
      sigma: 1.0,
      iso: 0.90,
      spacing: 0.56,
      adaptSmall: false,
      colorMode: 'solid',
      solidColor: pal[1],
      hideCartoon: false,
    });
  }
  const znCoord = findZnCoordinationBonds();
  if (znCoord.bonds.length && mv.setShapes) {
    mv.setShapes('zn-coord', {
      dashed: znCoord.bonds.slice(0, 6).map((b) => ({
        start: b.start,
        end: b.end,
        radius: 0.14,
        dashLength: 0.30,
        gapLength: 0.22,
        color: '#0d9488',
      })),
      depthMode: 'front',
      opacity: 0.96,
    });
  }
  const p1Desc = state.pocketDescriptorById.get(1);
  const dVec = p1Desc ? computePocketDipoleVector(p1Desc) : null;
  const dLen = p1Desc ? (4.2 + p1Desc.dipoleMagnitude * 0.36) : 0;
  if (p1Desc && mv.setVectors) {
    mv.setVectors('p1-dipole', {
      origins: [p1Desc.center],
      directions: [[dVec[0] * dLen, dVec[1] * dLen, dVec[2] * dLen]],
      colors: ['#dc2626'],
      radius: 0.30,
      headRadius: 0.68,
      headLength: 1.35,
      depthMode: 'front',
      opacity: 0.96,
    });
  }
  const wireLabels = [];
  if (cfg.showLabels && znCoord.znPos) wireLabels.push({ position: znCoord.znPos, text: 'Catalytic ZN', subtext: `${znCoord.bonds.length} bonds`, color: '#0d9488' });
  if (cfg.showLabels && p1Desc) wireLabels.push({ position: p1Desc.center, text: 'P1 Dipole', subtext: `${p1Desc.dipoleMagnitude.toFixed(1)} D`, color: '#dc2626' });
  if (cfg.clipOn && mv.setClipPlane) {
    mv.setClipPlane({ normal: sliceNormal, point: slicePoint, cap: false });
  }
  if (wireLabels.length) setCompactLabels(mv, 'adv-labels', wireLabels, !!cfg.compact);
  if (g1 && g1.count) {
    mv.setPointCloud('wire-orient', { positions: g1.positions, categories: { pocket: { ids: g1.pocketIds } }, activeCategory: 'pocket', visible: false });
    mv.orientToPocket('wire-orient', 1, { animate: false, padding: 1.55, category: 'pocket' });
  } else {
    applyHeroView(mv);
  }
  return {
    legendTitle: `Wireframe Pocket 1 + Catalytic ZN Coordination (${znCoord.bonds.length} bonds <= 2.65 A)`,
    legendDesc: 'Dashed coordination geometry around active-site Zn2+, Pocket 1 dipole arrow, and Surface Nets wireframe cage.',
    grad: null,
    code: {
      title: 'Wireframe Pocket Cage + ZN Coordination Bonds + 3D Labels',
      loads: { pred: true, grid: true, desc: true },
      colorMode: 'steel',
      showHta: true,
      showMetals: true,
      gridPocketFilter: 1,
      surface: { id: 'p1-wire', explicit: 'pocket-grid', style: 'wireframe', opacity: 0.92, explicitOpt: { sigma: 1.0, iso: 0.90, spacing: 0.56, adaptSmall: false }, colorMode: 'solid', solidColor: pal[1] },
      clouds: g1 && g1.count ? [{ kind: 'grid-pockets-cat', id: 'wire-orient', visible: false }] : [],
      znCoordination: znCoord.bonds.slice(0, 6).map((b) => ({ start: b.start, end: b.end, radius: 0.14, dashLength: 0.30, gapLength: 0.22, color: '#0d9488' })),
      vectors: p1Desc ? {
        id: 'p1-dipole',
        spec: {
          origins: [p1Desc.center],
          directions: [[dVec[0] * dLen, dVec[1] * dLen, dVec[2] * dLen]],
          colors: ['#dc2626'],
          radius: 0.30,
          headRadius: 0.68,
          headLength: 1.35,
          depthMode: 'front',
          opacity: 0.96,
        },
      } : null,
      clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: false } : null,
      labels: wireLabels.length ? wireLabels : null,
      heroView: !(g1 && g1.count),
      orient: g1 && g1.count ? { cloud: 'wire-orient', pocket: 1, padding: 1.55 } : null,
    },
  };
}

function _advSliceGeometry(cfg) {
  const p1 = state.predictions[0];
  const p1Ctr = p1 ? p1.center : [0, 0, 0];
  const sliceNormal = [-0.9336, 0.3430, 0.1035];
  const slicePoint = [
    p1Ctr[0] - sliceNormal[0] * (1.2 - cfg.clipOffset),
    p1Ctr[1] - sliceNormal[1] * (1.2 - cfg.clipOffset),
    p1Ctr[2] - sliceNormal[2] * (1.2 - cfg.clipOffset),
  ];
  return { p1, sliceNormal, slicePoint };
}

function _updateAdvLight(mv, cfg) {
  ensureAdvCustomColormap();
  const pal = pocketPalette();
  const tc = themeColors();
  const solidSteel = tc.glass;
  const capCol = tc.cap;
  const gAll = state.pocketGrid;
  const g1 = getGridSubset('1');
  const { p1, sliceNormal, slicePoint } = _advSliceGeometry(cfg);
  const capMode = cfg.capMode === 'none' ? false : cfg.capMode;

  applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
  if (cfg.clipOn && mv.setClipPlane) {
    const planeSpec = { normal: sliceNormal, point: slicePoint, cap: cfg.recipe === 'planar-cutaway' || cfg.recipe === 'glass-pocket-stack' ? capMode : false };
    if (cfg.recipe === 'glass-pocket-stack') planeSpec.capColor = capCol;
    mv.setClipPlane(planeSpec);
  } else if (mv.clearClipPlanes) {
    mv.clearClipPlanes();
  }

  if (mv.clearLabels) mv.clearLabels();

  if (cfg.recipe === 'planar-cutaway') {
    if (g1 && g1.count) mv.updateSurfaceStyle('p1-blob', { clipCap: capMode, clipCapColor: pal[1], solidColor: pal[1] });
    mv.updateSurfaceStyle('prot', { clipCap: capMode, clipCapColor: capCol, solidColor: solidSteel });
    if (cfg.showLabels && p1 && mv.setLabels) {
      mv.setLabels('adv-labels', [{ position: p1.center, text: 'Pocket 1', subtext: `${p1.score.toFixed(1)}`, color: pal[1] }]);
    }
    return {
      legendTitle: 'Solid Planar Cutaway Cap + Nested Pocket 1 Cavity Wall',
      legendDesc: 'Clip plane slices the opaque steel skin across Pocket 1; HTA inhibitor and Zn2+ sit inside the exposed pocket.',
      grad: null,
      code: {
        title: 'Multi-Surface Planar Cutaway Cap Across Pocket 1',
        loads: { pred: true, grid: true },
        colorMode: 'steel',
        showHta: true,
        showMetals: true,
        gridPocketFilter: 1,
        surfaces: [
          { id: 'p1-blob', explicit: 'pocket-grid', style: 'shaded', opacity: 1.0, explicitOpt: { sigma: 0.96, iso: 0.88, spacing: 0.52, adaptSmall: false }, colorMode: 'solid', solidColor: pal[1], clipCap: capMode, clipCapColor: pal[1], order: 0 },
          { id: 'prot', style: 'shaded', opacity: 1.0, preset: 'coarse', colorMode: 'solid', solidColor: solidSteel, clipCap: capMode, clipCapColor: capCol, order: 1, hideCartoon: false, excludeLigands: true },
        ],
        clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: capMode } : null,
        labels: cfg.showLabels && p1 ? [{ position: p1.center, text: 'Pocket 1', subtext: `${p1.score.toFixed(1)}`, color: pal[1] }] : null,
        heroView: true,
      },
    };
  }

  if (cfg.recipe === 'electro-iso') {
    const posCol = cfg.reverse ? '#dc2626' : '#2563eb';
    const negCol = cfg.reverse ? '#2563eb' : '#dc2626';
    mv.updateSurfaceStyle('esp-iso', { palette: { 1: posCol, 2: negCol } });
    if (cfg.showLabels && p1 && mv.setLabels) {
      mv.setLabels('adv-labels', [{ position: p1.center, text: 'ESP +/-', subtext: `iso=${cfg.isoLevel.toFixed(2)}`, offset: [0, 14], color: posCol }]);
    }
    return {
      legendTitle: `Electrostatic Isosurface Contours (iso = +/-${cfg.isoLevel.toFixed(2)})`,
      legendDesc: `Surface Nets dual-sign mesh draws positive potential lobes (${cfg.reverse ? 'crimson' : 'blue'}) and negative acidic lobes (${cfg.reverse ? 'blue' : 'crimson'}).`,
      grad: cmapCssGradient('rdbu', cfg.reverse),
      ticks: [`-${cfg.isoLevel.toFixed(2)}`, '0.00', `+${cfg.isoLevel.toFixed(2)}`],
      code: {
        title: 'Surface Nets Electrostatic Potential Isosurface (mesh)',
        loads: { grid: true },
        colorMode: 'steel',
        showHta: true,
        showMetals: true,
        gridPocketFilter: 1,
        isosurface: { id: 'esp-iso', iso: cfg.isoLevel, sign: 'both', style: 'mesh', opacity: 0.82, posColor: posCol, negColor: negCol, hideCartoon: false },
        clouds: [{ kind: 'grid-pockets-cat', id: 'esp-orient', visible: false }],
        clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: false } : null,
        labels: cfg.showLabels && p1 ? [{ position: p1.center, text: 'ESP +/-', subtext: `iso=${cfg.isoLevel.toFixed(2)}`, color: posCol }] : null,
        orient: { cloud: 'esp-orient', pocket: 1, padding: 1.55 },
      },
    };
  }

  if (cfg.recipe === 'glass-pocket-stack') {
    const pockCols = Object.assign({ 0: pal[0] }, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] })));
    mv.updateSurfaceStyle('outer', { solidColor: solidSteel });
    if (gAll && gAll.count) mv.updateSurfaceStyle('pockets', { palette: pockCols });
    if (cfg.showLabels && mv.setLabels) {
      mv.setLabels('adv-labels', state.predictions.map((p) => ({ position: p.center, text: `P${p.id}`, subtext: `${p.score.toFixed(1)}`, color: pal[p.id] })));
    }
    return {
      legendTitle: 'Named Multi-Surface Stack ("outer" Fresnel + "pockets" Palette)',
      legendDesc: 'Two independent named surface slots sorted cleanly with world-projected 3D pocket callout pills.',
      grad: null,
      code: {
        title: 'Multi-Surface Stack (Outer Glass + P1..P7 Blobs + 3D Labels)',
        loads: { grid: true },
        colorMode: 'steel',
        showHta: true,
        showMetals: true,
        surfaces: [
          { id: 'outer', style: 'fresnel', opacity: 0.28, preset: 'coarse', colorMode: 'solid', solidColor: solidSteel, order: 2, excludeLigands: true },
          { id: 'pockets', explicit: 'all-grid-pockets', style: 'shaded', opacity: 0.94, explicitOpt: { sigma: 1.12, iso: 0.90, spacing: 0.54, adaptSmall: false }, colorMode: 'palette', order: 1 },
        ],
        clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: cfg.capMode === 'none' ? false : cfg.capMode, capColor: capCol } : null,
        labels: cfg.showLabels ? state.predictions.map((p) => ({ position: p.center, text: `P${p.id}`, subtext: `${p.score.toFixed(1)}`, color: pal[p.id] })) : null,
        heroView: true,
      },
    };
  }

  if (cfg.recipe === 'scalar-opacity') {
    mv.updateSurfaceStyle('prot', {
      colormap: cfg.cmap,
      reverse: cfg.reverse,
      scalarOpacity: cfg.scalarFade ? { min: 0.14, max: 0.96, vmin: 0.015, vmax: 0.42, discardBelow: 0.012, reverse: false } : false,
    });
    if (cfg.showLabels && p1 && mv.setLabels) {
      mv.setLabels('adv-labels', [{ position: p1.center, text: 'High Score', subtext: `cmap=${cfg.cmap}`, color: '#b91c1c' }]);
    }
    return {
      legendTitle: `Custom LUT (${cfg.cmap}${cfg.reverse ? ' reversed' : ''}) + scalarOpacity Gate`,
      legendDesc: 'Registered multi-stop LUT with fragment alpha driven directly by projected ligandability score.',
      grad: cmapCssGradient(cfg.cmap, cfg.reverse),
      ticks: ['0.015 (fade)', '0.22', '0.42 (opaque)'],
      code: {
        title: `Custom Registered Colormap (${cfg.cmap}) + scalarOpacity Gate`,
        loads: { points: true },
        customColormap: cfg.cmap === 'alabasterCrimson' ? { name: 'alabasterCrimson', stops: ['#eef2f6', '#e07a5f', '#b91c1c'] } : null,
        colorMode: 'steel',
        showHta: true,
        showMetals: true,
        surface: { id: 'prot', style: 'fresnel', opacity: 0.96, preset: 'coarse', hideCartoon: false, excludeLigands: true },
        clouds: [{ kind: 'sas-all', id: 'sas-proj', activeChannel: 'score', visible: false }],
        project: {
          cloud: 'sas-proj',
          surfaceId: 'prot',
          channel: 'score',
          colormap: cfg.cmap,
          reverse: cfg.reverse,
          vmin: 0.015,
          vmax: 0.42,
          cutoff: 9.0,
          power: 1.5,
          scalarOpacity: cfg.scalarFade ? { min: 0.14, max: 0.96, vmin: 0.015, vmax: 0.42, discardBelow: 0.012 } : null,
        },
        clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: false } : null,
        labels: cfg.showLabels && p1 ? [{ position: p1.center, text: 'High Score', subtext: `cmap=${cfg.cmap}`, color: '#b91c1c' }] : null,
        heroView: true,
      },
    };
  }

  const znCoord = findZnCoordinationBonds();
  const p1Desc = state.pocketDescriptorById.get(1);
  const dVec = p1Desc ? computePocketDipoleVector(p1Desc) : null;
  const dLen = p1Desc ? (4.2 + p1Desc.dipoleMagnitude * 0.36) : 0;
  const wireLabels = [];
  if (cfg.showLabels && znCoord.znPos) wireLabels.push({ position: znCoord.znPos, text: 'Catalytic ZN', subtext: `${znCoord.bonds.length} bonds`, color: '#0d9488' });
  if (cfg.showLabels && p1Desc) wireLabels.push({ position: p1Desc.center, text: 'P1 Dipole', subtext: `${p1Desc.dipoleMagnitude.toFixed(1)} D`, color: '#dc2626' });
  if (g1 && g1.count) mv.updateSurfaceStyle('p1-wire', { solidColor: pal[1] });
  if (wireLabels.length && mv.setLabels) mv.setLabels('adv-labels', wireLabels);
  return {
    legendTitle: `Wireframe Pocket 1 + Catalytic ZN Coordination (${znCoord.bonds.length} bonds <= 2.65 A)`,
    legendDesc: 'Dashed coordination geometry around active-site Zn2+, Pocket 1 dipole arrow, and Surface Nets wireframe cage.',
    grad: null,
    code: {
      title: 'Wireframe Pocket Cage + ZN Coordination Bonds + 3D Labels',
      loads: { pred: true, grid: true, desc: true },
      colorMode: 'steel',
      showHta: true,
      showMetals: true,
      gridPocketFilter: 1,
      surface: { id: 'p1-wire', explicit: 'pocket-grid', style: 'wireframe', opacity: 0.92, explicitOpt: { sigma: 1.0, iso: 0.90, spacing: 0.56, adaptSmall: false }, colorMode: 'solid', solidColor: pal[1] },
      clouds: g1 && g1.count ? [{ kind: 'grid-pockets-cat', id: 'wire-orient', visible: false }] : [],
      znCoordination: znCoord.bonds.slice(0, 6).map((b) => ({ start: b.start, end: b.end, radius: 0.14, dashLength: 0.30, gapLength: 0.22, color: '#0d9488' })),
      vectors: p1Desc ? {
        id: 'p1-dipole',
        spec: {
          origins: [p1Desc.center],
          directions: [[dVec[0] * dLen, dVec[1] * dLen, dVec[2] * dLen]],
          colors: ['#dc2626'],
          radius: 0.30,
          headRadius: 0.68,
          headLength: 1.35,
          depthMode: 'front',
          opacity: 0.96,
        },
      } : null,
      clipPlane: cfg.clipOn ? { normal: sliceNormal, point: slicePoint, cap: false } : null,
      labels: wireLabels.length ? wireLabels : null,
      heroView: !(g1 && g1.count),
      orient: g1 && g1.count ? { cloud: 'wire-orient', pocket: 1, padding: 1.55 } : null,
    },
  };
}

async function updateAdvViewer(remesh) {
  if (!vAdv) return;
  const cfg = {
    recipe: currentAdvRecipe,
    clipOn: document.getElementById('advClipOn').checked,
    clipOffset: parseFloat(document.getElementById('advClipOffset').value) || 0,
    capMode: getSegVal('advCapSeg') || 'planar',
    isoLevel: parseFloat(document.getElementById('advIsoLevel').value) || 0.22,
    cmap: document.getElementById('advCmap').value || 'alabasterCrimson',
    reverse: document.getElementById('advCmapRev').checked,
    scalarFade: document.getElementById('advScalarFade').checked,
    showLabels: document.getElementById('advShowLabels').checked,
  };
  const needFull = !!remesh || advMountedRecipe !== cfg.recipe;
  const meta = needFull ? await renderAdvScene(vAdv, cfg) : vAdv.batch(() => _updateAdvLight(vAdv, cfg));
  advMountedRecipe = cfg.recipe;
  const bar = document.getElementById('advLegendBar');
  const ticks = document.getElementById('advLegendTicks');
  document.getElementById('advLegendTitle').textContent = meta.legendTitle;
  document.getElementById('advLegendDesc').textContent = meta.legendDesc;
  if (meta.grad) {
    bar.style.display = 'block';
    bar.style.background = meta.grad;
    ticks.style.display = 'flex';
    document.getElementById('advTickMin').textContent = meta.ticks[0];
    document.getElementById('advTickMid').textContent = meta.ticks[1];
    document.getElementById('advTickMax').textContent = meta.ticks[2];
  } else {
    bar.style.display = 'none';
    ticks.style.display = 'none';
  }
  const rSpec = ADV_RECIPES[currentAdvRecipe];
  document.getElementById('tag-adv').textContent = rSpec ? rSpec.title.replace(/^\d+\.\s*/, '') : currentAdvRecipe;
  const surfs = vAdv.getSurfaces ? Object.keys(vAdv.getSurfaces()) : [];
  const shapes = vAdv.getShapes ? Object.keys(vAdv.getShapes()) : [];
  const lbls = vAdv.getLabels ? Object.keys(vAdv.getLabels()) : [];
  document.getElementById('s-adv').textContent =
    `Recipe=${currentAdvRecipe} | surfaces=[${surfs.join(', ')}] | shapes=[${shapes.join(', ')}] | labels=[${lbls.join(', ')}] | remesh=${!!remesh}`;
  renderHighlightedCode(document.getElementById('code-adv'), buildSelfContainedCode(meta.code));
}

async function mountAdvViewer() {
  const wrap = document.getElementById('v-adv');
  if (!wrap) return;
  vAdv = py2Dmol.show(wrap, state.baseFrames || state.cifText, showOpts(wrap));
  allViewers.push(vAdv);
  ensureCartoonGpuStyle(vAdv);
  await applyAdvRecipe(currentAdvRecipe);
}

function resetAllViewersDOM() {
  disposeRecipeGalleries();
  if (cmpSyncHandle) {
    cmpSyncHandle();
    cmpSyncHandle = null;
  }
  if (blobRemeshTimer) {
    clearTimeout(blobRemeshTimer);
    blobRemeshTimer = null;
  }
  if (advIsoTimer) {
    clearTimeout(advIsoTimer);
    advIsoTimer = null;
  }
  for (const v of allViewers) {
    try { if (v && v.dispose) v.dispose(); } catch (_) {}
  }
  allViewers.length = 0;
  vPockets = null;
  vSas = null;
  vFeatures = null;
  vSurfLab = null;
  vCmpA = null; vCmpB = null; vCmpC = null;
  vMicro = null;
  vGrid = null;
  vDesc = null;
  advMountedRecipe = null;
  vBlobs = null;
  vAdv = null;
  featureCloudSeqSynced = 0;
  featLastTarget = null;
  slabLastProjSig = '';
  microCloudVer = -1;
  cmpAutoUpgraded = false;
}

function initAllRecipeGalleries() {
  const getVisMap = () => {
    const vis = { 0: false };
    for (const p of state.predictions) vis[p.id] = true;
    return vis;
  };

  const getSinglePocketSas = (pid) => {
    const pts = [], nms = [], scores = [], idxs = [], pIds = [];
    for (let i = 0; i < state.nSas; i++) {
      if (state.pocketIds[i] === pid) {
        idxs.push(i);
        pts.push(state.positions[i * 3], state.positions[i * 3 + 1], state.positions[i * 3 + 2]);
        nms.push(state.normals[i * 3], state.normals[i * 3 + 1], state.normals[i * 3 + 2]);
        scores.push(state.channels.score[i]);
        pIds.push(pid);
      }
    }
    return {
      count: idxs.length,
      indices: idxs,
      positions: new Float32Array(pts),
      normals: new Float32Array(nms),
      score: new Float32Array(scores),
      pocketIds: new Int32Array(pIds),
    };
  };

  // Section 1: 6 live 7-Pocket Visualization Recipes
  const pockGallery = createRecipeGallery({
    key: 'pockets',
    trayId: 'tray-pockets',
    viewerBoxId: 'v-pockets',
    initialActiveId: currentPockRecipe,
    onSelect: (id) => { void applyPockRecipe(id); },
    recipes: [
      {
        id: 'classic',
        title: 'PyMOL / ChimeraX Classic',
        badge: 'Surface + HTA/ZN',
        desc: 'Clean pocket-tinted Connolly skin over steel backbone so ligand and zinc binding stay clear.',
        setup: async (mv) => {
          const pal = pocketPalette();
          const neutralRes = {};
          const baseHex = proteinBaseHex();
          for (let i = 0; i < state.baseFrame.coords.length; i++) {
            if (state.baseFrame.position_types[i] === 'P') neutralRes[i] = baseHex;
          }
          for (const p of state.predictions) {
            for (const pi of (state.pocketResiduePositions.get(p.id) || [])) neutralRes[pi] = pal[p.id];
          }
          applyPositionColorsFast(mv, 'steel', neutralRes, getContextColorOverrides(true, true));
          await mv.setSurface({ style: 'shaded', opacity: 1.0, preset: 'coarse', colorMode: 'residue', hideCartoon: false, excludeLigands: true });
          applyHeroView(mv);
        },
        onTheme: (mv) => {
          const pal = pocketPalette();
          const res = {};
          for (const p of state.predictions) for (const pi of (state.pocketResiduePositions.get(p.id) || [])) res[pi] = pal[p.id];
          applyPositionColorsFast(mv, 'steel', res, getContextColorOverrides(true, true));
        },
      },
      (() => {
        const rDef = POCKET_RECIPES['fresnel-glow'];
        const applyPreview = async (mv, fullMount) => {
          const resolved = resolvePocketRecipe('fresnel-glow', { dark: isDarkTheme, target: 'preview' });
          const pal = pocketPalette();
          const sub = getPocketSubsetData();
          mv.backgroundColor = resolved.palette.bgHex;
          applyPositionColorsFast(
            mv,
            resolved.def.colorMode,
            null,
            getContextColorOverrides(resolved.context.showHta, resolved.context.showMetals, resolved.palette),
            resolved.palette.steel
          );
          if (fullMount) {
            const pc = resolved.pointCloud;
            mv.setStyle(resolved.def.style);
            mv.setPointCloud(pc.id, {
              positions: sub.positions,
              normals: sub.normals,
              channels: { score: sub.score },
              categories: {
                pocket: {
                  ids: sub.pocketIds,
                  colors: pal,
                  labels: state.categories.pocket.labels,
                  visible: pc.visibleMap,
                },
              },
              activeChannel: pc.activeChannel,
              activeCategory: pc.activeCategory,
              colorMode: pc.colorMode,
              shape: pc.shape,
              radius: pc.radius,
              opacity: pc.opacity,
            });
            await mv.setSurface(resolved.surface);
            mv.setCamera(resolved.camera.state, { animate: resolved.camera.animate });
          } else {
            mv.batch(() => {
              mv.backgroundColor = resolved.palette.bgHex || (isDarkTheme ? '#000000' : '#ffffff');
              mv.updateSurfaceStyle({ solidColor: resolved.surface.solidColor });
              mv.setPointCloudCategoryState(resolved.pointCloud.id, { categoryName: 'pocket', colors: pal });
            });
          }
        };
        return {
          id: rDef.id,
          title: rDef.title,
          badge: rDef.badge,
          desc: rDef.desc,
          keepHeavyAtoms: rDef.asset.keepHeavyAtoms,
          setup: (mv) => applyPreview(mv, true),
          onTheme: (mv) => applyPreview(mv, false),
        };
      })(),
      {
        id: 'projected',
        title: 'Projected Score Surface',
        badge: 'IDW Standalone',
        desc: 'Soft ivory surface where hot crimson clefts immediately pinpoint top druggable sites.',
        setup: async (mv) => {
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.setPointCloud('pockets', {
            positions: state.positions,
            normals: state.normals,
            channels: { score: state.channels.score },
            categories: { pocket: buildPocketCategorySpec(state.pocketIds) },
            activeChannel: 'score',
            visible: false,
          });
          await mv.setSurface({ style: 'shaded', opacity: 1.0, preset: 'coarse', hideCartoon: true, excludeLigands: true });
          await mv.projectPointCloudToSurface('pockets', 'score', { colormap: 'reds', vmin: 0.02, vmax: 0.26 });
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
      {
        id: 'cutaway',
        title: 'Pocket 1 + HTA Cutaway',
        badge: 'Active Site Clip',
        desc: 'Slab-clipped Pocket 1 focuses strictly on the HTA hydroxamate inhibitor and catalytic zinc.',
        setup: async (mv) => {
          const pal = pocketPalette();
          const sub = getPocketSubsetData();
          const p1ResMap = {};
          for (const pi of (state.pocketResiduePositions.get(1) || [])) p1ResMap[pi] = pal[1];
          applyPositionColorsFast(mv, 'steel', p1ResMap, getContextColorOverrides(true, true));
          const scPos = new Set(state.pocketResiduePositions.get(1) || []);
          for (const hi of state.htaPositions) scPos.add(hi);
          for (const mi of state.metalPositions) scPos.add(mi);
          const posList = Array.from(scPos);
          mv.showSidechains({ positions: posList });
          mv.setPointCloud('pockets', {
            positions: sub.positions,
            categories: { pocket: { ids: sub.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
            visible: false,
          });
          await mv.setSurface({ style: 'fresnel', opacity: 0.36, preset: 'coarse', colorMode: 'solid', solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0', hideCartoon: false, excludeLigands: true });
          mv.clip({ positions: posList });
          mv.orientToPocket('pockets', 1, { animate: false, padding: 1.32, category: 'pocket' });
        },
        onTheme: (mv) => {
          const pal = pocketPalette();
          const p1ResMap = {};
          for (const pi of (state.pocketResiduePositions.get(1) || [])) p1ResMap[pi] = pal[1];
          applyPositionColorsFast(mv, 'steel', p1ResMap, getContextColorOverrides(true, true));
          mv.updateSurfaceStyle({ solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
        },
      },
      {
        id: 'res-prob',
        title: 'Residue Prob Cartoon',
        badge: 'Probability LUT',
        desc: 'Pure residue-probability ribbons with zero overlay noise so pocket borders read directly.',
        setup: async (mv) => {
          applyPositionColorsFast(mv, 'steel', buildResidueProbColorMap(false), getContextColorOverrides(true, true));
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', buildResidueProbColorMap(false), getContextColorOverrides(true, true)),
      },
      {
        id: 'silhouette',
        title: 'Silhouette Rim + Cavities',
        badge: 'Contour Rim',
        desc: 'Minimalist monochrome outline frames internal pocket SAS spheres like an X-ray blueprint.',
        setup: async (mv) => {
          const pal = pocketPalette();
          const sub = getPocketSubsetData();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.setPointCloud('pockets', {
            positions: sub.positions,
            normals: sub.normals,
            categories: { pocket: { ids: sub.pocketIds, colors: pal, labels: state.categories.pocket.labels, visible: getVisMap() } },
            activeCategory: 'pocket',
            colorMode: 'category',
            shape: 'sphere',
            radius: 0.44,
            opacity: 0.96,
          });
          await mv.setSurface({ style: 'silhouette', opacity: 0.68, preset: 'coarse', colorMode: 'solid', solidColor: isDarkTheme ? '#94a3b8' : '#7b8aa1', hideCartoon: true, excludeLigands: true });
          applyHeroView(mv);
        },
        onTheme: (mv) => {
          const pal = pocketPalette();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.updateSurfaceStyle({ solidColor: isDarkTheme ? '#94a3b8' : '#7b8aa1' });
          mv.setPointCloudCategoryState('pockets', { categoryName: 'pocket', colors: pal });
        },
      },
    ],
  });

  // Section 2: 6 live SAS Point Cloud Recipes
  createRecipeGallery({
    key: 'sas',
    trayId: 'tray-sas',
    viewerBoxId: 'v-sas',
    initialActiveId: currentSasPreset,
    onSelect: (id) => { void applySasPreset(id); },
    recipes: [
      {
        id: 'dual',
        title: 'Dual Shell',
        badge: 'Surfels + Spheres',
        desc: 'Whisper-soft solvent surfels define outer protein shape around vivid pocket spheres.',
        setup: async (mv) => {
          const pal = pocketPalette();
          const sub = getPocketSubsetData();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          const visBg = { 0: true };
          for (const p of state.predictions) visBg[p.id] = false;
          const bgSpec = makeCloudSpec({
            shape: 'surfel',
            radius: 0.24,
            opacity: 0.22,
            colorMode: 'solid',
            solidColor: isDarkTheme ? '#64748b' : '#cbd5e1',
          });
          bgSpec.categories.pocket.visible = visBg;
          mv.setPointCloud('sas-bg', bgSpec);
          mv.setPointCloud('sas-pockets', {
            positions: sub.positions,
            normals: sub.normals,
            categories: { pocket: { ids: sub.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
            activeCategory: 'pocket',
            colorMode: 'category',
            shape: 'sphere',
            radius: 0.45,
            opacity: 0.96,
          });
          applyHeroView(mv);
        },
        onTheme: (mv) => {
          const pal = pocketPalette();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.updatePointCloudStyle('sas-bg', { solidColor: isDarkTheme ? '#64748b' : '#cbd5e1' });
          mv.setPointCloudCategoryState('sas-pockets', { categoryName: 'pocket', colors: pal });
        },
      },
      {
        id: 'lime-red',
        title: 'Score-Scaled Pearl-Crimson',
        badge: 'Per-Point RGBA',
        desc: 'Radii and pearl-amber-crimson RGBA ramp scale visually with SAS ligandability.',
        setup: async (mv) => {
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          const radii = new Float32Array(state.nSas);
          const colors = new Uint8Array(state.nSas * 4);
          const lrStops = [[214, 222, 234], [230, 146, 68], [196, 36, 56]];
          for (let i = 0; i < state.nSas; i++) {
            const t = Math.max(0, Math.min(1, state.channels.score[i] / 0.7));
            radii[i] = 0.22 + t * 0.42;
            const idxF = t * 2;
            const i0 = Math.min(1, Math.floor(idxF));
            const f = idxF - i0;
            const c0 = lrStops[i0], c1 = lrStops[i0 + 1];
            colors[i * 4] = Math.round(c0[0] + (c1[0] - c0[0]) * f);
            colors[i * 4 + 1] = Math.round(c0[1] + (c1[1] - c0[1]) * f);
            colors[i * 4 + 2] = Math.round(c0[2] + (c1[2] - c0[2]) * f);
            colors[i * 4 + 3] = state.pocketIds[i] > 0 ? 245 : 0;
          }
          const spec = makeCloudSpec({ radii, colors, colorMode: 'colors', shape: 'sphere', opacity: 0.96 });
          spec.categories.pocket.visible = { 0: false };
          mv.setPointCloud('sas', spec);
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
      {
        id: 'glow',
        title: 'Crimson Volumetric Halo',
        badge: 'Additive Glow',
        desc: 'Additive red glow halos isolate druggable hotzones inside frosted glass.',
        setup: async (mv) => {
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          await mv.setSurface({ style: 'fresnel', opacity: 0.16, preset: 'coarse', colorMode: 'solid', solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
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
          mv.setPointCloud('sas', spec);
          applyHeroView(mv);
        },
        onTheme: (mv) => {
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.updateSurfaceStyle({ solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
        },
      },
      {
        id: 'surfel',
        title: 'Ceramic Surfel Skin',
        badge: '19.9k Surfels',
        desc: 'Standalone outward-normal porcelain surfels blushing crimson along active pockets.',
        setup: async (mv) => {
          setStructureGhostOpacity(mv, 0);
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
          mv.setPointCloud('sas', spec);
          applyHeroView(mv);
        },
        onTheme: () => {},
      },
      {
        id: 'beacons',
        title: 'X-Ray Centroid Beacons',
        badge: 'depthMode: front',
        desc: 'Always-on-top pocket beacons locate binding sites through clean translucent glass.',
        setup: async (mv) => {
          const pal = pocketPalette();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          await mv.setSurface({ style: 'fresnel', opacity: 0.34, preset: 'coarse', colorMode: 'solid', solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0', hideCartoon: true, excludeLigands: true });
          const cPos = [], cRad = [], cIds = [];
          for (const p of state.predictions) {
            cPos.push(p.center[0], p.center[1], p.center[2]);
            cRad.push(1.2 + p.probability * 1.5);
            cIds.push(p.id);
          }
          mv.setPointCloud('sas', {
            positions: cPos,
            radii: cRad,
            categories: { pocket: { ids: cIds, colors: pal, labels: state.categories.pocket.labels } },
            activeCategory: 'pocket',
            shape: 'sphere',
            depthMode: 'front',
            colorMode: 'category',
            opacity: 0.86,
          });
          applyHeroView(mv);
        },
        onTheme: (mv) => {
          const pal = pocketPalette();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.updateSurfaceStyle({ solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
          mv.setPointCloudCategoryState('sas', { categoryName: 'pocket', colors: pal });
        },
      },
      {
        id: 'high-core',
        title: 'Catalytic Pocket 1 Core',
        badge: 'score >= 0.50',
        desc: 'GPU threshold strips all clutter to highlight only top-confidence Pocket 1 spheres.',
        setup: async (mv) => {
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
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
          mv.setPointCloud('sas', spec);
          mv.orientToPocket('sas', 1, { animate: false, padding: 1.35, category: 'pocket' });
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
    ],
  });

  // Section 3: 4 live Feature Pack Projection Recipes
  createRecipeGallery({
    key: 'features',
    trayId: 'tray-features',
    viewerBoxId: 'v-features',
    initialActiveId: 'score',
    onSelect: (id) => { void applyFeatureRecipe(id); },
    recipes: [
      {
        id: 'score',
        title: 'Ligandability Score',
        badge: 'core.csv.gz · reds',
        desc: 'Porcelain AO shell with crimson hotzones pinpointing ligandability without visual mud.',
        setup: async (mv) => {
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.setPointCloud('feat', makeCloudSpec({ activeChannel: 'score', visible: false }));
          await mv.setSurface({ style: 'shaded', opacity: 1.0, preset: 'coarse', hideCartoon: true });
          await mv.projectPointCloudToSurface('feat', 'score', { colormap: 'reds', vmin: 0.02, vmax: 0.26 });
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
      {
        id: 'hydropathy',
        title: 'Hydropathy Index',
        badge: 'hydrophobicity · coolwarm',
        desc: 'Cool hydrophilic ridges against warm hydrophobic pocket interiors on opaque AO.',
        setup: async (mv) => {
          await ensurePackLoaded('hydrophobicity');
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.setPointCloud('feat', makeCloudSpec({ activeChannel: 'chem.hydrophatyIndex', visible: false }));
          await mv.setSurface({ style: 'shaded', opacity: 1.0, preset: 'coarse', hideCartoon: true });
          const { vmin, vmax } = computeRangeForFeature('chem.hydrophatyIndex', 'symmetric');
          await mv.projectPointCloudToSurface('feat', 'chem.hydrophatyIndex', { colormap: 'coolwarm', vmin, vmax });
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
      {
        id: 'net-charge',
        title: 'Net Electrostatic Charge',
        badge: 'electrostatics · rwb',
        desc: 'Symmetric blue-to-red diverging scale balances positive and negative surface patches.',
        setup: async (mv) => {
          await ensurePackLoaded('electrostatics');
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.setPointCloud('feat', makeCloudSpec({ activeChannel: 'derived.netCharge', visible: false }));
          await mv.setSurface({ style: 'shaded', opacity: 1.0, preset: 'coarse', hideCartoon: true });
          const { vmin, vmax } = computeRangeForFeature('derived.netCharge', 'symmetric');
          await mv.projectPointCloudToSurface('feat', 'derived.netCharge', { colormap: 'rwb', vmin, vmax });
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
      {
        id: 'protrusion',
        title: 'Cavity Buriedness',
        badge: 'geometry · coolwarm',
        desc: 'Warm crimson buried pockets versus cool slate exposed ridges make concave binding sites pop effortlessly.',
        setup: async (mv) => {
          await ensurePackLoaded('geometry');
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.setPointCloud('feat', makeCloudSpec({ activeChannel: 'protrusion.protrusion', visible: false }));
          await mv.setSurface({ style: 'shaded', opacity: 1.0, preset: 'coarse', hideCartoon: true });
          const { vmin, vmax } = computeRangeForFeature('protrusion.protrusion', 'auto');
          await mv.projectPointCloudToSurface('feat', 'protrusion.protrusion', { colormap: 'coolwarm', vmin, vmax });
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
    ],
  });

  // Section 4: 4 live Gaussian Surface & IDW Tuning Recipes
  createRecipeGallery({
    key: 'surfLab',
    trayId: 'tray-surf-lab',
    viewerBoxId: 'v-surf-lab',
    initialActiveId: 'modeb-idw',
    onSelect: (id) => { void applySurfLabRecipe(id); },
    recipes: [
      {
        id: 'modeb-idw',
        title: 'Mode B Shaded IDW',
        badge: '2,999 Heavy Atoms',
        desc: 'Tight 5.5 A IDW blend isolates crisp crimson hotzones over soft porcelain AO.',
        setup: async (mv) => {
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(false, false));
          mv.setPointCloud('slab', makeCloudSpec({ visible: false }));
          await mv.setSurface({ style: 'shaded', opacity: 1.0, preset: 'coarse', hideCartoon: true, excludeLigands: true });
          await mv.projectPointCloudToSurface('slab', 'score', { colormap: 'reds', vmin: 0.02, vmax: 0.26, cutoff: 5.5, power: 2.5, maxNeighbors: 12 });
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(false, false)),
      },
      {
        id: 'fresnel-hta',
        title: 'Fresnel Glass + HTA',
        badge: 'Ligand Included',
        desc: 'Steel Fresnel glass includes HTA + ZN atoms directly in the active pocket mesh.',
        setup: async (mv) => {
          const pal = pocketPalette();
          const resMap = {};
          for (const p of state.predictions) {
            for (const pi of (state.pocketResiduePositions.get(p.id) || [])) resMap[pi] = pal[p.id];
          }
          applyPositionColorsFast(mv, 'steel', resMap, getContextColorOverrides(true, true));
          mv.setPointCloud('slab', makeCloudSpec({ visible: false }));
          await mv.setSurface({ style: 'fresnel', opacity: 0.44, preset: 'coarse', colorMode: 'residue', hideCartoon: false, excludeLigands: false });
          mv.orientToPocket('slab', 1, { animate: false, padding: 1.4, category: 'pocket' });
        },
        onTheme: (mv) => {
          const pal = pocketPalette();
          const resMap = {};
          for (const p of state.predictions) {
            for (const pi of (state.pocketResiduePositions.get(p.id) || [])) resMap[pi] = pal[p.id];
          }
          applyPositionColorsFast(mv, 'steel', resMap, getContextColorOverrides(true, true));
          mv.updateSurfaceStyle({ colorMode: 'residue', opacity: 0.44 });
        },
      },
      {
        id: 'sas-buried',
        title: 'SAS Soft-Probe Shell',
        badge: 'softProbe · Protrusion',
        desc: 'Expanded SAS probe envelope smooths protrusion into macro concavity basins.',
        setup: async (mv) => {
          await ensurePackLoaded('geometry');
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(false, false));
          mv.setPointCloud('slab', makeCloudSpec({ visible: false }));
          await mv.setSurface({ style: 'shaded', opacity: 1.0, preset: 'sas', softProbe: true, hideCartoon: true, excludeLigands: true });
          const { vmin, vmax } = computeRangeForFeature('protrusion.protrusion', 'auto');
          await mv.projectPointCloudToSurface('slab', 'protrusion.protrusion', { colormap: 'coolwarm', vmin, vmax, cutoff: 6.5, power: 2.0, maxNeighbors: 14 });
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(false, false)),
      },
      {
        id: 'silhouette-prob',
        title: 'Architectural Silhouette',
        badge: 'Rim + Cartoon',
        desc: 'Edge-only Fresnel contour outlines fold geometry over probability-colored ribbons.',
        setup: async (mv) => {
          applyPositionColorsFast(mv, 'steel', buildResidueProbColorMap(false), getContextColorOverrides(true, true));
          await mv.setSurface({ style: 'silhouette', opacity: 0.78, preset: 'coarse', colorMode: 'solid', solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0', hideCartoon: false, excludeLigands: true });
          applyHeroView(mv);
        },
        onTheme: (mv) => {
          applyPositionColorsFast(mv, 'steel', buildResidueProbColorMap(false), getContextColorOverrides(true, true));
          mv.updateSurfaceStyle({ solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
        },
      },
    ],
  });

  // Section 6: 4 live Pocket Cavity Mold Recipes
  createRecipeGallery({
    key: 'micro',
    trayId: 'tray-micro',
    viewerBoxId: 'v-micro',
    initialActiveId: 'p1-mold',
    onSelect: (id) => { void applyMicroRecipe(id); },
    recipes: [
      {
        id: 'p1-mold',
        title: 'P1 SAS Cavity Mold',
        badge: 'Explicit SAS Mold',
        desc: 'Pure Fresnel mold encloses empty pocket volume directly around docked HTA and ZN.',
        setup: async (mv) => {
          const pObj = state.predictions[0];
          if (!pObj) return;
          const pal = pocketPalette();
          const resPositions = state.pocketResiduePositions.get(pObj.id) || [];
          const resMap = {};
          for (const pi of resPositions) resMap[pi] = pal[pObj.id];
          applyPositionColorsFast(mv, 'steel', resMap, getContextColorOverrides(true, true));
          mv.showSidechains({ positions: [...resPositions, ...state.htaPositions, ...state.metalPositions] });
          const sasSub = getSinglePocketSas(pObj.id);
          mv.setPointCloud('micro-sas', {
            positions: sasSub.positions,
            categories: { pocket: { ids: sasSub.pocketIds, colors: { [pObj.id]: pal[pObj.id] }, labels: { [pObj.id]: pObj.name } } },
            visible: false,
          });
          await mv.setSurface({
            atomSource: 'explicit',
            atoms: getExplicitSpecForPocket(`rv-mold-p${pObj.id}`, sasSub.positions),
            style: 'fresnel',
            opacity: 0.62,
            sigma: 1.35,
            iso: 0.90,
            spacing: 0.65,
            colorMode: 'solid',
            solidColor: pal[pObj.id],
          });
          mv.orientToPocket('micro-sas', pObj.id, { animate: false, padding: 1.45, category: 'pocket' });
        },
        onTheme: (mv) => {
          const pObj = state.predictions[0];
          if (!pObj) return;
          const pal = pocketPalette();
          const resMap = {};
          for (const pi of (state.pocketResiduePositions.get(pObj.id) || [])) resMap[pi] = pal[pObj.id];
          applyPositionColorsFast(mv, 'steel', resMap, getContextColorOverrides(true, true));
          mv.updateSurfaceStyle({ solidColor: pal[pObj.id] });
        },
      },
      {
        id: 'p1-grid-electro',
        title: 'P1 Grid Electrostatics',
        badge: '1.2 A Lattice Mold',
        desc: 'Smooth lattice mold projects interior electrostatics without crowding sidechains.',
        setup: async (mv) => {
          const pObj = state.predictions[0];
          if (!pObj) return;
          const pal = pocketPalette();
          const gSub = getGridSubset(pObj.id);
          const sasSub = getSinglePocketSas(pObj.id);
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.showSidechains({ positions: [...(state.pocketResiduePositions.get(pObj.id) || []), ...state.htaPositions, ...state.metalPositions] });
          const pts = gSub && gSub.count ? gSub.positions : sasSub.positions;
          const electro = gSub && gSub.channels && gSub.channels['electrostatics.potential'];
          mv.setPointCloud('micro-grid', {
            positions: pts,
            channels: electro ? { 'electrostatics.potential': electro } : { score: sasSub.score },
            categories: { pocket: { ids: gSub && gSub.count ? gSub.pocketIds : sasSub.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
            activeChannel: electro ? 'electrostatics.potential' : 'score',
            visible: false,
          });
          await mv.setSurface({
            atomSource: 'explicit',
            atoms: getExplicitSpecForPocket(`rv-gmold-p${pObj.id}`, pts),
            style: 'shaded',
            opacity: 0.88,
            sigma: 1.15,
            iso: 0.85,
            spacing: 0.55,
            colorMode: 'scalar',
          });
          if (electro) {
            await mv.projectPointCloudToSurface('micro-grid', 'electrostatics.potential', { colormap: 'rwb', vmin: -0.38, vmax: 0.38, cutoff: 4.5 });
          }
          mv.orientToPocket('micro-grid', pObj.id, { animate: false, padding: 1.45, category: 'pocket' });
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
      {
        id: 'all-molds',
        title: 'All 7 Pocket Molds',
        badge: 'Global Cavities',
        desc: 'All seven translucent pocket molds blaze in crimson Reds against neutral steel ribbons.',
        setup: async (mv) => {
          const sub = getPocketSubsetData();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.setPointCloud('micro-all', {
            positions: sub.positions,
            channels: { score: sub.score },
            activeChannel: 'score',
            visible: false,
          });
          await mv.setSurface({
            atomSource: 'explicit',
            atoms: getExplicitSpecForPocket('rv-mold-all', sub.positions),
            style: 'fresnel',
            opacity: 0.62,
            sigma: 1.35,
            iso: 0.90,
            spacing: 0.85,
            colorMode: 'scalar',
          });
          await mv.projectPointCloudToSurface('micro-all', 'score', { colormap: 'reds', vmin: 0.02, vmax: 0.38 });
          applyHeroView(mv);
        },
        onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
      },
      {
        id: 'p1-wall-pharm',
        title: 'P1 Wall Patch + VolSite',
        badge: 'surf_atom_ids',
        desc: 'Neutral steel wall glass lets multi-class VolSite pharmacophore surfels stay unmistakable.',
        setup: async (mv) => {
          await ensurePackLoaded('volsite');
          const pObj = state.predictions[0];
          if (!pObj) return;
          const pal = pocketPalette();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.showSidechains({ positions: [...(state.pocketResiduePositions.get(pObj.id) || []), ...state.htaPositions, ...state.metalPositions] });
          const coords = [], owners = [], chains = [];
          for (const sid of pObj.surfAtomIds) {
            const info = state.atomSerialToInfo.get(sid);
            if (!info) continue;
            coords.push(info.x, info.y, info.z);
            owners.push(info.ownerPos);
            chains.push(info.chain);
          }
          const sasSub = getSinglePocketSas(pObj.id);
          const phAll = state.channels['derived.dominantPharmacophore'];
          const phIds = new Int32Array(sasSub.count);
          if (phAll) {
            for (let k = 0; k < sasSub.count; k++) phIds[k] = Math.trunc(phAll[sasSub.indices[k]]);
          }
          mv.setPointCloud('micro-volsite', {
            positions: sasSub.positions,
            normals: sasSub.normals,
            categories: {
              pocket: { ids: sasSub.pocketIds, colors: pal, labels: state.categories.pocket.labels },
              pharmacophore: { ids: phIds, colors: PHARM_COLORS, labels: PHARM_LABELS },
            },
            activeCategory: 'pharmacophore',
            colorMode: 'category',
            shape: 'surfel',
            radius: 0.36,
            opacity: 0.92,
          });
          await mv.setSurface({
            atomSource: 'explicit',
            atoms: getExplicitSpecForPocket(`rv-patch-p${pObj.id}`, coords, owners, chains),
            style: 'fresnel',
            opacity: 0.45,
            preset: 'coarse',
            colorMode: 'solid',
            solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0',
          });
          mv.orientToPocket('micro-volsite', pObj.id, { animate: false, padding: 1.45, category: 'pocket' });
        },
        onTheme: (mv) => {
          const pal = pocketPalette();
          applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
          mv.updateSurfaceStyle({ solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
          mv.setPointCloudCategoryState('micro-volsite', { categoryName: 'pocket', colors: pal });
        },
      },
    ],
  });

  // Section 7: 6 live Volumetric Pocket Grid Recipes
  if (state.pocketGrid && state.pocketGrid.count) {
    createRecipeGallery({
      key: 'grid',
      trayId: 'tray-grid',
      viewerBoxId: 'v-grid',
      initialActiveId: currentGridRecipe,
      onSelect: (id) => { void applyGridRecipe(id); },
      recipes: [
        {
          id: 'electro-pot',
          title: 'Electrostatic Potential (rwb)',
          badge: '1,271 Voxels',
          desc: 'Symmetric red-white-blue voxels reveal negative and positive subpockets at a glance.',
          setup: async (mv) => {
            const gSub = getGridSubset('all');
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            const rg = computeGridRange('electrostatics.potential', 'symmetric');
            mv.setPointCloud('grid', {
              positions: gSub.positions,
              channels: { 'electrostatics.potential': gSub.channels['electrostatics.potential'] },
              activeChannel: 'electrostatics.potential',
              colorMode: 'scalar',
              colormap: 'rwb',
              vmin: rg.vmin,
              vmax: rg.vmax,
              shape: 'sphere',
              radius: 0.52,
              opacity: 0.92,
            });
            applyHeroView(mv);
          },
          onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
        },
        {
          id: 'field-glow',
          title: 'E-Field Gradient Glow',
          badge: 'Glow · P1',
          desc: 'Luminous crimson field halos mark steep electrostatic gradients inside Pocket 1.',
          setup: async (mv) => {
            const gSub = getGridSubset(1);
            const pal = pocketPalette();
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            const rg = computeGridRange('electrostatics.field_magnitude', 'p2p98');
            const ch = gSub.channels['electrostatics.field_magnitude'];
            const span = Math.max(1e-6, rg.vmax - rg.vmin);
            const radii = new Float32Array(gSub.count);
            for (let i = 0; i < gSub.count; i++) radii[i] = 0.35 + 0.9 * Math.max(0, Math.min(1, (ch[i] - rg.vmin) / span));
            mv.setPointCloud('grid', {
              positions: gSub.positions,
              channels: { 'electrostatics.field_magnitude': ch },
              categories: { pocket: { ids: gSub.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
              activeChannel: 'electrostatics.field_magnitude',
              colorMode: 'scalar',
              colormap: 'reds',
              vmin: rg.vmin,
              vmax: rg.vmax,
              radii,
              shape: 'glow',
              opacity: 0.76,
            });
            mv.orientToPocket('grid', 1, { animate: false, padding: 1.45, category: 'pocket' });
          },
          onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
        },
        {
          id: 'volsite-pharm',
          title: '3D VolSite Pharmacophores',
          badge: '6 Classes',
          desc: 'Categorized donor, acceptor, aromatic, and hydrophobic voxels without surface glare.',
          setup: async (mv) => {
            const gSub = getGridSubset('all');
            const pharmIds = Int32Array.from(gSub.channels['derived.gridPharmacophore'], (v) => Math.trunc(v));
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            mv.setPointCloud('grid', {
              positions: gSub.positions,
              categories: { pharmacophore: { ids: pharmIds, colors: PHARM_COLORS, labels: PHARM_LABELS } },
              activeCategory: 'pharmacophore',
              colorMode: 'category',
              shape: 'sphere',
              radius: 0.50,
              opacity: 0.94,
            });
            applyHeroView(mv);
          },
          onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
        },
        {
          id: 'volsite-hotspots',
          title: 'Binary VolSite Hotspots',
          badge: 'Thresholded Lattice',
          desc: 'Filtered multi-feature hotspots emerge sharply inside Pocket 1 without surface veil.',
          setup: async (mv) => {
            const gSub = getGridSubset(1);
            const pal = pocketPalette();
            const solidSteel = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            const rg = computeGridRange('derived.gridBinaryCount', 'minmax');
            mv.setPointCloud('grid-bg', { positions: gSub.positions, solidColor: solidSteel, colorMode: 'solid', shape: 'sphere', radius: 0.22, opacity: 0.28 });
            mv.setPointCloud('grid', {
              positions: gSub.positions,
              channels: { 'derived.gridBinaryCount': gSub.channels['derived.gridBinaryCount'] },
              categories: { pocket: { ids: gSub.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
              activeChannel: 'derived.gridBinaryCount',
              colorMode: 'scalar',
              colormap: 'reds',
              vmin: rg.vmin,
              vmax: rg.vmax,
              filterChannel: 'derived.gridBinaryCount',
              filterRange: [rg.vmin + (rg.vmax - rg.vmin) * 0.34, Infinity],
              shape: 'glow',
              radius: 0.72,
              opacity: 0.85,
            });
            mv.orientToPocket('grid', 1, { animate: false, padding: 1.45, category: 'pocket' });
          },
          onTheme: (mv) => {
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            mv.updatePointCloudStyle('grid-bg', { solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
          },
        },
        {
          id: 'grid-mold',
          title: 'Volumetric Grid Cavity Mold',
          badge: 'Explicit Lattice Mesh',
          desc: 'Continuous 1.2 A Gaussian mold turns discrete potential voxels into a smooth pocket skin.',
          setup: async (mv) => {
            const gSub = getGridSubset('all');
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            mv.setPointCloud('grid', {
              positions: gSub.positions,
              channels: { 'electrostatics.potential': gSub.channels['electrostatics.potential'] },
              activeChannel: 'electrostatics.potential',
              visible: false,
            });
            await mv.setSurface({
              atomSource: 'explicit',
              atoms: getExplicitSpecForPocket('rv-sec7-grid-all', gSub.positions),
              style: 'shaded',
              opacity: 0.82,
              sigma: 1.15,
              iso: 0.85,
              spacing: 0.78,
              colorMode: 'scalar',
            });
            const rg = computeGridRange('electrostatics.potential', 'symmetric');
            await mv.projectPointCloudToSurface('grid', 'electrostatics.potential', { colormap: 'rwb', vmin: rg.vmin, vmax: rg.vmax, cutoff: 4.5 });
            applyHeroView(mv);
          },
          onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
        },
        {
          id: 'grid-vs-sas',
          title: 'Interior Grid vs Outer SAS',
          badge: 'Dual Registration',
          desc: 'Outer SAS surfels and inner rwb grid spheres expose depth registration in Pocket 1.',
          setup: async (mv) => {
            const gSub = getGridSubset(1);
            const subSas = getSinglePocketSas(1);
            const pal = pocketPalette();
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            mv.setPointCloud('grid-sas', {
              positions: subSas.positions,
              normals: subSas.normals,
              categories: { pocket: { ids: subSas.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
              activeCategory: 'pocket',
              colorMode: 'category',
              shape: 'surfel',
              radius: 0.34,
              opacity: 0.42,
            });
            const rg = computeGridRange('electrostatics.potential', 'symmetric');
            mv.setPointCloud('grid', {
              positions: gSub.positions,
              channels: { 'electrostatics.potential': gSub.channels['electrostatics.potential'] },
              categories: { pocket: { ids: gSub.pocketIds, colors: pal, labels: state.categories.pocket.labels } },
              activeChannel: 'electrostatics.potential',
              colorMode: 'scalar',
              colormap: 'rwb',
              vmin: rg.vmin,
              vmax: rg.vmax,
              shape: 'sphere',
              radius: 0.48,
              opacity: 0.94,
            });
            mv.orientToPocket('grid', 1, { animate: false, padding: 1.45, category: 'pocket' });
          },
          onTheme: (mv) => {
            const pal = pocketPalette();
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            mv.setPointCloudCategoryState('grid-sas', { categoryName: 'pocket', colors: pal });
            mv.setPointCloudCategoryState('grid', { categoryName: 'pocket', colors: pal });
          },
        },
      ],
    });
  }

  // Section 8: 5 live Pocket Descriptors & Anisotropy Recipes
  if (state.pocketDescriptors.length) {
    createRecipeGallery({
      key: 'desc',
      trayId: 'tray-desc',
      viewerBoxId: 'v-desc',
      initialActiveId: currentDescMode,
      onSelect: (id) => { void applyDescMode(id); },
      recipes: [
        {
          id: 'axes',
          title: '3D Moment Axes & Ellipsoids',
          badge: 'setShapes + setLabels',
          desc: 'GPU 3D eigenvector cylinders and wireframe inertia ellipsoids replace dot clouds inside soft glass envelopes.',
          setup: async (mv) => {
            const g = state.pocketGrid;
            const pal = pocketPalette();
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            if (g && g.count) {
              await mv.setSurface({
                atomSource: 'explicit',
                atoms: getExplicitSpecForPocket('rv-desc-grid', g.positions),
                style: 'fresnel',
                opacity: 0.28,
                sigma: 1.15,
                iso: 0.85,
                spacing: 0.85,
                colorMode: 'solid',
                solidColor: isDarkTheme ? '#60a5fa' : '#7a9ec7',
              });
            }
            const cyls = [], ells = [], lbls = [];
            const axHex = ['#d47624', '#2486a8', '#8454b2'];
            for (const d of state.pocketDescriptors) {
              const evecs = state.gridAxesById.get(d.id) || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
              const rVec = [d.lambda1, d.lambda2, d.lambda3].map((lam) => Math.max(0.8, 1.8 * Math.sqrt(Math.max(0.1, lam))));
              for (let axis = 0; axis < 3; axis++) {
                const h = rVec[axis];
                const dir = evecs[axis];
                cyls.push({
                  start: [d.center[0] - dir[0] * h, d.center[1] - dir[1] * h, d.center[2] - dir[2] * h],
                  end: [d.center[0] + dir[0] * h, d.center[1] + dir[1] * h, d.center[2] + dir[2] * h],
                  radius: axis === 0 ? 0.26 : 0.19,
                  color: axHex[axis],
                });
              }
              ells.push({ center: d.center, radii: rVec, axes: evecs, style: 'wireframe', color: pal[d.id] || '#64748b' });
              lbls.push({ position: d.center, text: `P${d.id}`, color: pal[d.id] || '#2563eb' });
            }
            mv.setShapes('desc-axes', { cylinders: cyls, ellipsoids: ells, depthMode: 'front', opacity: 0.94 });
            setCompactLabels(mv, 'desc-labels', lbls, true);
            applyHeroView(mv);
          },
          onTheme: (mv) => {
            const pal = pocketPalette();
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            mv.updateSurfaceStyle({ solidColor: isDarkTheme ? '#60a5fa' : '#7a9ec7' });
            const cyls = [], ells = [], lbls = [];
            const axHex = ['#d47624', '#2486a8', '#8454b2'];
            for (const d of state.pocketDescriptors) {
              const evecs = state.gridAxesById.get(d.id) || [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
              const rVec = [d.lambda1, d.lambda2, d.lambda3].map((lam) => Math.max(0.8, 1.8 * Math.sqrt(Math.max(0.1, lam))));
              for (let axis = 0; axis < 3; axis++) {
                const h = rVec[axis];
                const dir = evecs[axis];
                cyls.push({
                  start: [d.center[0] - dir[0] * h, d.center[1] - dir[1] * h, d.center[2] - dir[2] * h],
                  end: [d.center[0] + dir[0] * h, d.center[1] + dir[1] * h, d.center[2] + dir[2] * h],
                  radius: axis === 0 ? 0.26 : 0.19,
                  color: axHex[axis],
                });
              }
              ells.push({ center: d.center, radii: rVec, axes: evecs, style: 'wireframe', color: pal[d.id] || '#64748b' });
              lbls.push({ position: d.center, text: `P${d.id}`, color: pal[d.id] || '#2563eb' });
            }
            mv.setShapes('desc-axes', { cylinders: cyls, ellipsoids: ells, depthMode: 'front', opacity: 0.94 });
            setCompactLabels(mv, 'desc-labels', lbls, true);
          },
        },
        {
          id: 'charge',
          title: 'Net Charge Map',
          badge: 'rwb Diverging',
          desc: 'Symmetric rwb voxels compare overall acidic versus basic pocket character across sites.',
          setup: async (mv) => {
            const g = state.pocketGrid;
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            const maxAbs = Math.max(1.0, ...state.pocketDescriptors.map((d) => Math.abs(d.netCharge)));
            if (g && g.count) {
              const vc = new Float32Array(g.count);
              for (let i = 0; i < g.count; i++) {
                const d = state.pocketDescriptorById.get(g.pocketIds[i]);
                vc[i] = d ? d.netCharge : 0;
              }
              mv.setPointCloud('desc-c', { positions: g.positions, channels: { netCharge: vc }, activeChannel: 'netCharge', colorMode: 'scalar', colormap: 'rwb', vmin: -maxAbs, vmax: maxAbs, shape: 'sphere', radius: 0.50, opacity: 0.92 });
            }
            applyHeroView(mv);
          },
          onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
        },
        {
          id: 'dipole',
          title: '3D Dipole Vectors',
          badge: 'setVectors + Debye',
          desc: 'Oriented 3D dipole arrows scaled by Debye magnitude highlight asymmetric electrostatics.',
          setup: async (mv) => {
            const solidSteel = isDarkTheme ? '#7c8ba1' : '#b2bdd0';
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            await mv.setSurface({ style: 'fresnel', opacity: 0.24, preset: 'coarse', colorMode: 'solid', solidColor: solidSteel, hideCartoon: true });
            const origins = [], directions = [], vecCols = [], lbls = [];
            for (const d of state.pocketDescriptors) {
              const dir = computePocketDipoleVector(d);
              const len = 3.2 + d.dipoleMagnitude * 0.42;
              origins.push(d.center);
              directions.push([dir[0] * len, dir[1] * len, dir[2] * len]);
              vecCols.push(d.dipoleMagnitude > 8 ? '#dc2626' : (d.dipoleMagnitude > 4 ? '#ea580c' : '#2563eb'));
              lbls.push({ position: d.center, text: `P${d.id}`, color: d.dipoleMagnitude > 8 ? '#dc2626' : '#0284c7' });
            }
            mv.setVectors('desc-dipole', { origins, directions, colors: vecCols, radius: 0.34, headRadius: 0.72, headLength: 1.45, depthMode: 'front', opacity: 0.96 });
            setCompactLabels(mv, 'desc-labels', lbls, true);
            applyHeroView(mv);
          },
          onTheme: (mv) => {
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            mv.updateSurfaceStyle({ solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
          },
        },
        {
          id: 'sphericity',
          title: 'Sphericity & Elongation',
          badge: 'coolwarm',
          desc: 'Cool-to-warm voxels contrast compact spherical cavities against elongated clefts.',
          setup: async (mv) => {
            const g = state.pocketGrid;
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            const spVals = state.pocketDescriptors.map((d) => d.sphericity);
            const spMin = Math.min(...spVals), spMax = Math.max(...spVals);
            if (g && g.count) {
              const vs = new Float32Array(g.count);
              for (let i = 0; i < g.count; i++) {
                const d = state.pocketDescriptorById.get(g.pocketIds[i]);
                vs[i] = d ? d.sphericity : spMin;
              }
              mv.setPointCloud('desc-s', { positions: g.positions, channels: { sphericity: vs }, activeChannel: 'sphericity', colorMode: 'scalar', colormap: 'coolwarm', vmin: spMin, vmax: spMax > spMin ? spMax : spMin + 0.1, shape: 'sphere', radius: 0.50, opacity: 0.92 });
            }
            applyHeroView(mv);
          },
          onTheme: (mv) => applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true)),
        },
        {
          id: 'volume-bubbles',
          title: 'Volume-Eq Bubbles',
          badge: 'cbrt(3V/4pi)',
          desc: 'Translucent volume-equivalent spheres communicate absolute cavity size differences immediately.',
          setup: async (mv) => {
            const pal = pocketPalette();
            const pockCols = Object.assign({}, ...state.pocketDescriptors.map((d) => ({ [d.id]: pal[d.id] })));
            const pockLbls = Object.assign({}, ...state.pocketDescriptors.map((d) => ({ [d.id]: d.name })));
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            const cPos = [], cIds = [], cRad = [];
            for (const d of state.pocketDescriptors) {
              cPos.push(d.center[0], d.center[1], d.center[2]);
              cIds.push(d.id);
              cRad.push(Math.cbrt((3 * Math.max(1, d.volume)) / (4 * Math.PI)));
            }
            mv.setPointCloud('desc-v', {
              positions: new Float32Array(cPos),
              categories: { pocket: { ids: new Int32Array(cIds), colors: pockCols, labels: pockLbls } },
              activeCategory: 'pocket',
              colorMode: 'category',
              radii: new Float32Array(cRad),
              shape: 'sphere',
              opacity: 0.68,
            });
            applyHeroView(mv);
          },
          onTheme: (mv) => {
            const pal = pocketPalette();
            const pockCols = Object.assign({}, ...state.pocketDescriptors.map((d) => ({ [d.id]: pal[d.id] })));
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            mv.setPointCloudCategoryState('desc-v', { categoryName: 'pocket', colors: pockCols });
          },
        },
      ],
    });
  }

  // Section 9: 6 live Multi-Pocket Grid Blobs Tightness & Blobbiness Recipes
  if (state.pocketGrid && state.pocketGrid.count) {
    const blobOrder = ['tight-voxel', 'fitted-mold', 'organic-blobs', 'plush-metaball', 'glass-skin-blobs', 'wireframe-cages'];
    createRecipeGallery({
      key: 'blobs',
      trayId: 'tray-blobs',
      viewerBoxId: 'v-blobs',
      initialActiveId: currentBlobPreset,
      onSelect: (id) => { void applyBlobPreset(id); },
      recipes: blobOrder.map((rid) => {
        const spec = BLOB_PRESETS[rid];
        return {
          id: rid,
          title: spec.title.replace(/^\d+\.\s*/, ''),
          badge: spec.badge,
          desc: spec.desc,
          setup: async (mv) => {
            const g = state.pocketGrid;
            const pal = pocketPalette();
            const pockCols = Object.assign({ 0: pal[0] }, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] })));
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            if (spec.outerSkin) {
              await mv.setSurface('skin', {
                style: 'fresnel',
                opacity: 0.28,
                preset: 'coarse',
                colorMode: 'solid',
                solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0',
                order: 2,
                hideCartoon: !!spec.hideCartoon,
              });
            }
            await mv.setSurface('blobs', {
              atomSource: 'explicit',
              atoms: getGridPocketBlobSpec(),
              colorMode: 'palette',
              palette: pockCols,
              style: spec.style,
              opacity: spec.opacity,
              sigma: spec.sigma,
              iso: spec.iso,
              spacing: spec.spacing,
              adaptSmall: false,
              order: 1,
              hideCartoon: !!spec.hideCartoon,
            });
            if (spec.showLabels) {
              setCompactLabels(mv, 'blob-labels', state.predictions.map((p) => ({
                position: p.center,
                text: `P${p.id}`,
                color: pal[p.id],
              })), true);
            }
            if (spec.showGrid) {
              mv.setPointCloud('blob-seeds', {
                positions: g.positions,
                categories: { pocket: { ids: g.pocketIds, colors: pockCols } },
                activeCategory: 'pocket',
                colorMode: 'category',
                shape: 'sphere',
                radius: spec.gridRadius || 0.26,
                opacity: spec.gridOpacity || 0.85,
              });
            }
            applyHeroView(mv);
          },
          onTheme: (mv) => {
            const pal = pocketPalette();
            const pockCols = Object.assign({ 0: pal[0] }, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] })));
            applyPositionColorsFast(mv, 'steel', null, getContextColorOverrides(true, true));
            if (spec.outerSkin) {
              mv.updateSurfaceStyle('skin', { solidColor: isDarkTheme ? '#7c8ba1' : '#b2bdd0' });
            }
            mv.updateSurfaceStyle('blobs', { colorMode: 'palette', palette: pockCols });
            if (spec.showLabels) {
              setCompactLabels(mv, 'blob-labels', state.predictions.map((p) => ({
                position: p.center,
                text: `P${p.id}`,
                color: pal[p.id],
              })), true);
            }
            if (spec.showGrid) {
              mv.setPointCloudCategoryState('blob-seeds', { categoryName: 'pocket', colors: pockCols });
            }
          },
        };
      }),
    });
  }

  // Section 10: 5 live Advanced GPU Layers, Isosurfaces & Planar Cutaway Recipes
  const advOrder = ['planar-cutaway', 'electro-iso', 'glass-pocket-stack', 'scalar-opacity', 'wireframe-vectors'];
  createRecipeGallery({
    key: 'adv',
    trayId: 'tray-adv',
    viewerBoxId: 'v-adv',
    initialActiveId: currentAdvRecipe,
    onSelect: (id) => { void applyAdvRecipe(id); },
    recipes: advOrder.map((rid) => {
      const spec = ADV_RECIPES[rid];
      return {
        id: rid,
        title: spec.title.replace(/^\d+\.\s*/, ''),
        badge: spec.badge,
        desc: spec.desc,
        setup: async (mv) => {
          await renderAdvScene(mv, Object.assign({ recipe: rid, compact: true }, spec));
        },
        onTheme: (mv) => {
          mv.batch(() => {
            void _updateAdvLight(mv, Object.assign({ recipe: rid, compact: true }, spec));
          });
        },
      };
    }),
  });

  // Eagerly mount Section 1 live recipe tray; Sections 2..10 mount lazily when scrolled near
  void pockGallery.mountNow();
}

async function mountAllViewers() {
  resetAllViewersDOM();
  renderPocketTable();
  buildQuickChips();
  buildFeatureDropdown();
  renderPackUi();
  populateCmpSelects();

  const mainInput = state.baseFrames || state.cifText;

  // 1. Section 1 viewer
  const wPock = document.getElementById('v-pockets');
  vPockets = py2Dmol.show(wPock, mainInput, showOpts(wPock));
  allViewers.push(vPockets);

  // 2. Section 2 viewer
  const wSas = document.getElementById('v-sas');
  vSas = py2Dmol.show(wSas, mainInput, showOpts(wSas));
  allViewers.push(vSas);
  ensureCartoonGpuStyle(vSas);
  applyPositionColorsFast(vSas, 'steel', null, getContextColorOverrides(true, true));

  // 3. Section 3 viewer
  const wFeat = document.getElementById('v-features');
  vFeatures = py2Dmol.show(wFeat, mainInput, showOpts(wFeat));
  allViewers.push(vFeatures);
  ensureCartoonGpuStyle(vFeatures);
  applyPositionColorsFast(vFeatures, 'steel', null, getContextColorOverrides(true, true));
  featLastTarget = null;
  syncFeatureCloudChannels();

  // 6. Section 6 pocket cavity mold viewer
  const wMicro = document.getElementById('v-micro');
  vMicro = py2Dmol.show(wMicro, mainInput, showOpts(wMicro));
  allViewers.push(vMicro);
  microCloudVer = -1;
  ensureCartoonGpuStyle(vMicro);

  // Parallelize independent viewer setups and surface worker builds
  await Promise.all([
    applyPockRecipe(currentPockRecipe),
    applySasPreset('dual'),
    updateFeatureDisplay().then(() => applyHeroView(vFeatures)),
    mountSurfLabViewer(true),
    mountCompareViewers(),
    updateMicroViewer('instant'),
    mountGridViewer(),
    mountDescViewer(),
    mountBlobViewer(),
    mountAdvViewer(),
  ]);

  // Initialize live pre-made recipe trays beneath all complex panels
  initAllRecipeGalleries();
}

async function bootBundledDemo() {
  state.isBundled1fbl = true;
  const [cifRes, predRes, resRes, descRes, gridRes, ...packResList] = await Promise.all([
    fetchGzipText(DATA_BASE + '1fbl.cif.gz'),
    fetchText(DATA_BASE + '1fbl.cif_predictions.csv'),
    fetchText(DATA_BASE + '1fbl.cif_residues.csv'),
    fetchGzipText(DATA_BASE + '1fbl.cif_pocket_descriptors.csv.gz').catch(() => null),
    fetchGzipText(DATA_BASE + '1fbl.cif_pocket_grid.csv.gz').catch(() => null),
    ...FEATURE_PACKS.map((p) => fetchGzipText(DATA_BASE + p.url).then((res) => ({ id: p.id, res }))),
  ]);
  await ingestLoadedBundle(
    cifRes.text,
    predRes.text,
    resRes.text,
    null,
    null,
    descRes ? descRes.text : null,
    gridRes ? gridRes.text : null
  );
  const coreEntry = packResList.find((x) => x.id === 'core');
  if (coreEntry) await ensurePackLoaded('core', coreEntry.res);
  for (const entry of packResList) {
    if (entry.id !== 'core') await ensurePackLoaded(entry.id, entry.res);
  }
  await mountAllViewers();
}

// =========================================================================
// UI EVENT WIRING
// =========================================================================
function wireEvents() {
  // Theme toggle (visible-first + time-sliced off-screen queue to avoid frame stalls)
  function isNearViewport(el, margin = 120) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom >= -margin && r.top <= (window.innerHeight || 900) + margin;
  }

  function rethemePockets(darkNow) {
    if (!vPockets) return;
    if (POCKET_RECIPES[currentPockRecipe]) {
      const showHta = document.getElementById('pockShowHta').checked;
      const showMetals = document.getElementById('pockShowMetals').checked;
      const resolved = resolvePocketRecipe(currentPockRecipe, { dark: darkNow, target: 'live', showHta, showMetals });
      vPockets.batch(() => {
        applyViewerTheme(vPockets, darkNow, resolved.palette.bgHex);
        vPockets.updateSurfaceStyle(resolved.surface);
        applyPositionColorsFast(vPockets, resolved.def.colorMode, null, getContextColorOverrides(showHta, showMetals, resolved.palette), resolved.palette.steel);
        applyPockVisibilityAndContext();
      });
      return;
    }
    const showHta = document.getElementById('pockShowHta').checked;
    const showMetals = document.getElementById('pockShowMetals').checked;
    vPockets.batch(() => {
      applyViewerTheme(vPockets, darkNow);
      if (currentPockRecipe === 'classic' || currentPockRecipe === 'silhouette') {
        if (currentPockRecipe === 'silhouette') vPockets.updateSurfaceStyle({ solidColor: darkNow ? '#94a3b8' : '#7b8aa1' });
        applyPockVisibilityAndContext();
      } else if (currentPockRecipe === 'projected') {
        applyPositionColorsFast(vPockets, 'steel', null, getContextColorOverrides(showHta, showMetals));
        updatePockCodeSnippet();
      } else if (currentPockRecipe === 'cutaway') {
        const pal = pocketPalette();
        const p1Map = {};
        for (const pi of (state.pocketResiduePositions.get(1) || [])) p1Map[pi] = pal[1];
        applyPositionColorsFast(vPockets, 'steel', p1Map, getContextColorOverrides(showHta, showMetals));
        vPockets.updateSurfaceStyle({ solidColor: darkNow ? '#7c8ba1' : '#b2bdd0' });
        updatePockCodeSnippet();
      } else if (currentPockRecipe === 'res-prob') {
        applyPositionColorsFast(vPockets, 'steel', buildResidueProbColorMap(false), getContextColorOverrides(showHta, showMetals));
        updatePockCodeSnippet();
      }
    });
  }

  function rethemeSas(darkNow) {
    if (!vSas) return;
    const mode = document.getElementById('sasBackdrop').value;
    vSas.batch(() => {
      applyViewerTheme(vSas, darkNow);
      if (mode === 'cartoon') {
        applyPositionColorsFast(vSas, 'steel', null, getContextColorOverrides(true, true));
      } else if (mode === 'fresnel' || mode === 'opaque') {
        if (mode === 'fresnel') applyPositionColorsFast(vSas, 'steel', null, getContextColorOverrides(true, true));
        vSas.updateSurfaceStyle({ solidColor: darkNow ? '#7c8ba1' : '#b2bdd0' });
      }
      updateSasCodeSnippet();
    });
  }

  function rethemeFeatures(darkNow) {
    if (!vFeatures) return;
    vFeatures.batch(() => {
      applyViewerTheme(vFeatures, darkNow);
      applyPositionColorsFast(vFeatures, 'steel', null, getContextColorOverrides(true, true));
    });
  }

  function rethemeSurfLab(darkNow) {
    if (!vSurfLab) return;
    const style = getSegVal('slabStyleSeg');
    const opacity = parseFloat(document.getElementById('slabOpacity').value);
    const hideCartoon = document.getElementById('slabHideCartoon').checked;
    const solidSteelHex = darkNow ? '#7c8ba1' : '#b2bdd0';
    vSurfLab.batch(() => {
      applyViewerTheme(vSurfLab, darkNow);
      vSurfLab.updateSurfaceStyle({
        style,
        opacity,
        hideCartoon,
        colorMode: slabColorSrc.startsWith('idw') ? 'scalar' : (slabColorSrc === 'solid-ao' ? 'solid' : 'residue'),
        solidColor: solidSteelHex,
      });
      if (slabColorSrc === 'res-pocket') {
        applyPositionColorsFast(vSurfLab, 'steel', buildResidueProbColorMap(true), getContextColorOverrides(true, true));
      } else if (slabColorSrc === 'res-prob') {
        applyPositionColorsFast(vSurfLab, 'steel', buildResidueProbColorMap(false), getContextColorOverrides(true, true));
      } else {
        applyPositionColorsFast(vSurfLab, 'steel', null, getContextColorOverrides(true, true));
      }
    });
  }

  function rethemeCompare(darkNow) {
    const ctxExtras = getContextColorOverrides(true, true);
    if (vCmpA) {
      vCmpA.batch(() => {
        applyViewerTheme(vCmpA, darkNow);
        applyPositionColorsFast(vCmpA, 'steel', buildResidueProbColorMap(true), ctxExtras);
      });
    }
    if (vCmpB) {
      vCmpB.batch(() => {
        applyViewerTheme(vCmpB, darkNow);
        applyPositionColorsFast(vCmpB, 'steel', null, ctxExtras);
      });
    }
    if (vCmpC) {
      vCmpC.batch(() => {
        applyViewerTheme(vCmpC, darkNow);
        applyPositionColorsFast(vCmpC, 'steel', null, ctxExtras);
      });
    }
    updateCompareCodeSnippet();
  }

  function rethemeMicro(darkNow) {
    if (!vMicro) return;
    const overlayMode = getSegVal('microOverlaySeg');
    const colorSel = document.getElementById('microColorMode').value;
    vMicro.batch(() => {
      applyViewerTheme(vMicro, darkNow);
      if (currentMicroMode === 'wall-patch' && colorSel === 'solid' && overlayMode === 'volsite') {
        vMicro.updateSurfaceStyle({ solidColor: darkNow ? '#7c8ba1' : '#b2bdd0' });
      }
    });
  }

  function rethemeGrid(darkNow) {
    if (!vGrid) return;
    vGrid.batch(() => {
      applyViewerTheme(vGrid, darkNow);
      if (!state.pocketGrid) return;
      applyPositionColorsFast(vGrid, 'steel', null, getContextColorOverrides(true, true));
      if (currentGridRecipe === 'grid-mold' || currentGridRecipe === 'grid-vs-sas') {
        vGrid.updateSurfaceStyle({ solidColor: darkNow ? '#7c8ba1' : '#b2bdd0' });
      }
    });
  }

  function rethemeDesc(darkNow) {
    renderDescScatter();
    if (!vDesc) return;
    vDesc.batch(() => {
      applyViewerTheme(vDesc, darkNow);
      if (!state.pocketDescriptors.length) return;
      applyPositionColorsFast(vDesc, 'steel', null, getContextColorOverrides(true, true));
      if (currentDescMode === 'axes') {
        vDesc.updateSurfaceStyle({ solidColor: darkNow ? '#60a5fa' : '#7a9ec7' });
      } else if (currentDescMode === 'dipole') {
        vDesc.updateSurfaceStyle({ solidColor: darkNow ? '#7c8ba1' : '#b2bdd0' });
      }
    });
  }

  function rethemeBlobs(darkNow) {
    if (!vBlobs) return;
    vBlobs.batch(() => {
      applyViewerTheme(vBlobs, darkNow);
      if (!state.pocketGrid || !state.pocketGrid.count) return;
      applyPositionColorsFast(vBlobs, 'steel', null, getContextColorOverrides(true, true));
      if (vBlobs.getSurface && vBlobs.getSurface('skin')) {
        vBlobs.updateSurfaceStyle('skin', { solidColor: darkNow ? '#7c8ba1' : '#b2bdd0' });
      }
    });
    renderBlobPocketLegend();
  }

  function rethemeAdv(darkNow) {
    if (!vAdv) return;
    vAdv.batch(() => {
      applyViewerTheme(vAdv, darkNow);
      void _updateAdvLight(vAdv, {
        recipe: currentAdvRecipe,
        clipOn: document.getElementById('advClipOn').checked,
        clipOffset: parseFloat(document.getElementById('advClipOffset').value) || 0,
        capMode: getSegVal('advCapSeg') || 'planar',
        isoLevel: parseFloat(document.getElementById('advIsoLevel').value) || 0.22,
        cmap: document.getElementById('advCmap').value || 'alabasterCrimson',
        reverse: document.getElementById('advCmapRev').checked,
        scalarFade: document.getElementById('advScalarFade').checked,
        showLabels: document.getElementById('advShowLabels').checked,
      });
    });
  }

  let themeToggleGen = 0;
  document.getElementById('btnThemeToggle').addEventListener('click', async () => {
    const myGen = ++themeToggleGen;
    isDarkTheme = !isDarkTheme;
    const darkNow = isDarkTheme;
    document.body.classList.toggle('light', !darkNow);
    document.getElementById('btnThemeToggle').textContent = darkNow ? 'Switch to Light Theme' : 'Switch to Dark Theme';

    const jobs = [
      { el: document.getElementById('v-pockets'), run: () => rethemePockets(darkNow) },
      { el: document.getElementById('v-sas'), run: () => rethemeSas(darkNow) },
      { el: document.getElementById('v-features'), run: () => rethemeFeatures(darkNow) },
      { el: document.getElementById('v-surf-lab'), run: () => rethemeSurfLab(darkNow) },
      { el: document.getElementById('v-cmp-a'), run: () => rethemeCompare(darkNow) },
      { el: document.getElementById('v-micro'), run: () => rethemeMicro(darkNow) },
      { el: document.getElementById('v-grid'), run: () => rethemeGrid(darkNow) },
      { el: document.getElementById('v-desc'), run: () => rethemeDesc(darkNow) },
      { el: document.getElementById('v-blobs'), run: () => rethemeBlobs(darkNow) },
      { el: document.getElementById('v-adv'), run: () => rethemeAdv(darkNow) },
    ];
    for (const rv of mountedRecipeViewers) {
      jobs.push({
        el: rv.viewer && rv.viewer.canvas,
        run: () => {
          if (!rv.viewer || rv.viewer._disposed) return;
          rv.viewer.batch(() => {
            applyViewerTheme(rv.viewer, darkNow);
            void rv.onTheme();
          });
        },
      });
    }

    const deferred = [];
    for (const job of jobs) {
      if (isNearViewport(job.el, 120)) job.run();
      else deferred.push(job);
    }
    if (!deferred.length) return;

    await new Promise((r) => window.requestAnimationFrame(r));
    let idx = 0;
    while (idx < deferred.length) {
      if (myGen !== themeToggleGen) return;
      const frameStart = performance.now();
      do {
        deferred[idx++].run();
      } while (idx < deferred.length && (performance.now() - frameStart) < 8.0);
      if (idx < deferred.length) {
        await new Promise((r) => window.requestAnimationFrame(r));
      }
    }
  });

  // Local P2Rank files loader
  document.getElementById('btnApplyLocalFiles').addEventListener('click', async () => {
    const files = Array.from(document.getElementById('localFilesInput').files || []);
    if (!files.length) return;
    const readMaybeGz = async (f) => {
      const buf = await f.arrayBuffer();
      if (f.name.endsWith('.gz')) return await gunzipArrayBuffer(buf);
      return new TextDecoder().decode(buf);
    };
    const findFile = (re) => files.find((f) => re.test(f.name));
    const fCif = findFile(/\.(cif|pdb)(\.gz)?$/i);
    const fPred = findFile(/predictions\.csv$/i);
    const fRes = findFile(/residues\.csv$/i);
    const fPtsCsv = findFile(/points\.csv(\.gz)?$/i);
    const fPtsPdb = findFile(/points\.pdb(\.gz)?$/i);
    const fDesc = findFile(/pocket_descriptors\.csv(\.gz)?$/i);
    const fGrid = findFile(/pocket_grid\.csv(\.gz)?$/i);
    if (!fCif || !fPred || !fRes || (!fPtsCsv && !fPtsPdb)) {
      document.getElementById('s-local').textContent =
        'Need structure (.cif/.pdb), *_predictions.csv, *_residues.csv, and *_points.csv.gz or *_points.pdb.gz.';
      return;
    }
    try {
      const [cifTxt, predTxt, resTxt, descTxt, gridTxt] = await Promise.all([
        readMaybeGz(fCif),
        readMaybeGz(fPred),
        readMaybeGz(fRes),
        fDesc ? readMaybeGz(fDesc) : Promise.resolve(null),
        fGrid ? readMaybeGz(fGrid) : Promise.resolve(null),
      ]);
      if (fPtsCsv) {
        const csvTxt = await readMaybeGz(fPtsCsv);
        await ingestLoadedBundle(cifTxt, predTxt, resTxt, csvTxt, null, descTxt, gridTxt);
      } else {
        const pdbTxt = await readMaybeGz(fPtsPdb);
        await ingestLoadedBundle(cifTxt, predTxt, resTxt, null, parsePointsPdb(pdbTxt), descTxt, gridTxt);
      }
      state.isBundled1fbl = false;
      await mountAllViewers();
      const extraNote = [
        state.pocketDescriptors.length ? `${state.pocketDescriptors.length} descriptors` : null,
        state.pocketGrid ? `${state.pocketGrid.count} grid voxels` : null,
      ].filter(Boolean).join(', ');
      document.getElementById('s-local').textContent =
        `Loaded local files: ${fCif.name} (${state.baseFrame.coords.length} res, ${state.predictions.length} pockets, ${state.nSas} SAS points${extraNote ? ', ' + extraNote : ''}).`;
    } catch (err) {
      document.getElementById('s-local').textContent = `Local load error: ${err && err.message ? err.message : err}`;
    }
  });
  document.getElementById('btnResetDemoData').addEventListener('click', () => { void bootBundledDemo(); });

  // Section 1 events
  document.getElementById('pockRecipes').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-recipe]');
    if (btn) void applyPockRecipe(btn.dataset.recipe);
  });
  const applyActivePalette = (nextKey) => {
    activePaletteKey = nextKey;
    setSegActive('pockPaletteSeg', activePaletteKey);
    setSegActive('blobPaletteSeg', activePaletteKey);
    const pal = pocketPalette();
    const pockCols = Object.assign({ 0: pal[0] }, ...state.predictions.map((p) => ({ [p.id]: pal[p.id] })));
    renderPocketTable();
    renderDescTable();
    renderDescScatter();
    void applyPockRecipe(currentPockRecipe, { preserveView: true });
    if (vSas) {
      const sSum = vSas.getPointCloudSummary();
      if (sSum && sSum['sas-pockets']) vSas.setPointCloudCategoryState('sas-pockets', { categoryName: 'pocket', colors: pockCols });
      if (sSum && sSum.sas && (currentSasPreset === 'beacons' || document.getElementById('sasColorMode').value === 'category')) {
        vSas.setPointCloudCategoryState('sas', { categoryName: 'pocket', colors: pockCols });
      }
    }
    if (vFeatures) {
      const fSum = vFeatures.getPointCloudSummary();
      if (fSum && fSum['feat-pockets-overlay']) {
        vFeatures.setPointCloudCategoryState('feat-pockets-overlay', { categoryName: 'pocket', colors: pockCols });
      }
    }
    if (vMicro) {
      const mSum = vMicro.getPointCloudSummary();
      if (mSum && mSum['micro-sas']) vMicro.setPointCloudCategoryState('micro-sas', { categoryName: 'pocket', colors: pockCols });
      if (document.getElementById('microColorMode').value === 'solid') void updateMicroViewer(false);
    }
    if (vGrid) {
      const gSum = vGrid.getPointCloudSummary();
      if (gSum && gSum['grid-sas-shell']) vGrid.setPointCloudCategoryState('grid-sas-shell', { categoryName: 'pocket', colors: pockCols });
    }
    if (vDesc) {
      if (currentDescMode === 'axes' || currentDescMode === 'volume-bubbles') void applyDescMode(currentDescMode);
    }
    void updateBlobViewer(false);
    if (vAdv) void updateAdvViewer(false);
    updateCompareCodeSnippet();
    for (const rv of mountedRecipeViewers) void rv.onTheme();
  };
  document.getElementById('pockPaletteSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (btn) applyActivePalette(btn.dataset.val);
  });
  for (const id of ['pockShowHta', 'pockShowMetals', 'pockShowSc', 'pockSlabP1']) {
    document.getElementById(id).addEventListener('change', applyPockVisibilityAndContext);
  }
  document.getElementById('pockTableBody').addEventListener('change', (e) => {
    const chk = e.target.closest('.pock-vis-chk');
    if (!chk) return;
    pockVisible.set(Number(chk.dataset.pid), chk.checked);
    applyPockVisibilityAndContext();
  });
  document.getElementById('pockTableBody').addEventListener('click', (e) => {
    const btn = e.target.closest('.pock-fly-btn');
    if (!btn || !vPockets) return;
    vPockets.orientToPocket('pockets', Number(btn.dataset.pid), { animate: true, padding: 1.32 });
  });

  // Section 2 events
  document.getElementById('sasPresets').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-preset]');
    if (btn) void applySasPreset(btn.dataset.preset);
  });
  document.getElementById('sasShapeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('sasShapeSeg', btn.dataset.val);
    syncSasStyleControls();
  });
  document.getElementById('sasDepthSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('sasDepthSeg', btn.dataset.val);
    syncSasStyleControls();
  });
  for (const id of ['sasColorMode', 'sasCmap', 'sasShowBg']) {
    document.getElementById(id).addEventListener('change', syncSasStyleControls);
  }
  document.getElementById('sasBackdrop').addEventListener('change', (e) => {
    void applySasBackdrop(e.target.value);
  });
  document.getElementById('sasMinScore').addEventListener('input', (e) => {
    document.getElementById('sasMinScoreVal').textContent = parseFloat(e.target.value).toFixed(2);
    syncSasStyleControls();
  });
  document.getElementById('sasRadius').addEventListener('input', (e) => {
    document.getElementById('sasRadiusVal').textContent = `${parseFloat(e.target.value).toFixed(2)} A`;
    syncSasStyleControls();
  });
  document.getElementById('sasOpacity').addEventListener('input', (e) => {
    document.getElementById('sasOpacityVal').textContent = parseFloat(e.target.value).toFixed(2);
    syncSasStyleControls();
  });

  // Section 3 events
  document.getElementById('btnLoadAllPacks').addEventListener('click', async () => {
    await Promise.all(FEATURE_PACKS.map((p) => ensurePackLoaded(p.id)));
    syncFeatureCloudChannels();
    await updateFeatureDisplay();
  });
  document.getElementById('btnComputeComposite').addEventListener('click', () => {
    void computeCustomCompositeLayer();
  });
  document.getElementById('featSelect').addEventListener('change', (e) => {
    void switchFeatureLayer(e.target.value);
  });
  document.getElementById('featTargetSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('featTargetSeg', btn.dataset.val);
    void updateFeatureDisplay();
  });
  for (const id of ['featCmap', 'featRangeMode', 'featFilterCh']) {
    document.getElementById(id).addEventListener('change', () => { void updateFeatureDisplay(); });
  }
  document.getElementById('featFilterMin').addEventListener('input', () => { void updateFeatureDisplay(); });

  // Section 4 events
  document.getElementById('slabStyleSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('slabStyleSeg', btn.dataset.val);
    void updateSurfLab(false);
  });
  document.getElementById('slabOpacity').addEventListener('input', (e) => {
    document.getElementById('slabOpacityVal').textContent = parseFloat(e.target.value).toFixed(2);
    updateSurfLabStyleOnly();
  });
  document.getElementById('slabOpacity').addEventListener('change', () => {
    void updateSurfLab(false);
  });
  document.getElementById('slabHideCartoon').addEventListener('change', () => { void updateSurfLab(false); });
  document.getElementById('slabPreset').addEventListener('change', () => { void updateSurfLab(true); });
  document.getElementById('slabExcludeLig').addEventListener('change', () => { void updateSurfLab(true); });
  document.getElementById('slabAtomModeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn || btn.dataset.val === slabAtomMode) return;
    slabAtomMode = btn.dataset.val;
    setSegActive('slabAtomModeSeg', slabAtomMode);
    void mountSurfLabViewer(true);
  });
  document.getElementById('slabColorSrcSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    slabColorSrc = btn.dataset.val;
    setSegActive('slabColorSrcSeg', slabColorSrc);
    void updateSurfLab(false);
  });
  document.getElementById('slabCutoff').addEventListener('input', (e) => {
    document.getElementById('slabCutoffVal').textContent = `${parseFloat(e.target.value).toFixed(1)} A`;
    void updateSurfLab(false);
  });
  document.getElementById('slabPower').addEventListener('input', (e) => {
    document.getElementById('slabPowerVal').textContent = parseFloat(e.target.value).toFixed(1);
    void updateSurfLab(false);
  });
  document.getElementById('slabMaxK').addEventListener('input', (e) => {
    document.getElementById('slabMaxKVal').textContent = e.target.value;
    void updateSurfLab(false);
  });

  // Section 5 events
  document.getElementById('cmpSelectB').addEventListener('change', async (e) => {
    const key = e.target.value;
    const meta = FEATURE_META[key] || { pack: 'core' };
    await ensurePackLoaded(meta.pack || 'core');
    await renderCmpPane(vCmpB, key);
    refreshCompareStatus();
    updateCompareCodeSnippet();
  });
  document.getElementById('cmpSelectC').addEventListener('change', async (e) => {
    const key = e.target.value;
    const meta = FEATURE_META[key] || { pack: 'core' };
    await ensurePackLoaded(meta.pack || 'core');
    await renderCmpPane(vCmpC, key);
    refreshCompareStatus();
    updateCompareCodeSnippet();
  });
  document.getElementById('btnCmpLoadPair').addEventListener('click', () => {
    void upgradeComparePanesOnDemand(true);
  });
  document.querySelectorAll('[data-cmp-fly]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!vCmpA) return;
      const val = btn.dataset.cmpFly;
      if (val === 'overview') {
        if (state.isBundled1fbl) {
          vCmpA.setCamera(HERO_CAMERA, { animate: true, durationMs: 360 });
        } else {
          vCmpA.orient({ animate: true, durationMs: 360 });
        }
      } else {
        vCmpA.orientToPocket('cmp-pockets', Number(val), { animate: true, durationMs: 360, padding: 1.32 });
      }
      refreshCompareStatus();
    });
  });
  document.getElementById('btnCmpCopyJson').addEventListener('click', () => {
    if (!vCmpA) return;
    const txt = vCmpA.exportCameraJSON(false);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).catch(() => {});
    }
    document.getElementById('s-compare').textContent = `Copied Camera JSON: ${txt}`;
  });

  // Section 6 events
  document.getElementById('microPocketSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    currentMicroPocket = Number(btn.dataset.val);
    setSegActive('microPocketSeg', btn.dataset.val);
    void updateMicroViewer(true);
  });
  document.getElementById('microModeWrap').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    currentMicroMode = btn.dataset.mode;
    document.querySelectorAll('#microModeWrap button').forEach((b) => b.classList.toggle('active', b === btn));
    void updateMicroViewer(true);
  });
  document.getElementById('microSurfStyleSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('microSurfStyleSeg', btn.dataset.val);
    void updateMicroViewer(false);
  });
  document.getElementById('microOverlaySeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('microOverlaySeg', btn.dataset.val);
    void updateMicroViewer(false);
  });
  document.getElementById('microColorMode').addEventListener('change', () => {
    void updateMicroViewer(false);
  });
  document.getElementById('btnMicroLoadFull').addEventListener('click', async () => {
    await Promise.all(FEATURE_PACKS.map((p) => ensurePackLoaded(p.id)));
    const pObj = state.predictions.find((p) => p.id === currentMicroPocket) || state.predictions[0];
    renderMicroProfileCard(pObj);
  });

  // Section 7 events (Volumetric Pocket Grid)
  document.getElementById('gridRecipes').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-recipe]');
    if (btn) void applyGridRecipe(btn.dataset.recipe);
  });
  document.getElementById('gridPocketSeg').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    currentGridPocket = btn.dataset.val;
    setSegActive('gridPocketSeg', currentGridPocket);
    await updateGridDisplay();
    if (vGrid) {
      if (currentGridPocket === 'all') vGrid.orient({ animate: true });
      else vGrid.orientToPocket('grid-cloud', Number(currentGridPocket), { animate: true, padding: 1.45, category: 'pocket' });
    }
  });
  document.getElementById('gridPharmToggles').addEventListener('change', (e) => {
    const chk = e.target.closest('.grid-pharm-chk');
    if (!chk) return;
    gridPharmVisible.set(Number(chk.dataset.ph), chk.checked);
    void updateGridDisplay();
  });
  for (const id of ['gridChannelSel', 'gridCmap', 'gridRangeMode']) {
    document.getElementById(id).addEventListener('change', () => { void updateGridDisplay(); });
  }
  document.getElementById('gridShapeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('gridShapeSeg', btn.dataset.val);
    void updateGridDisplay();
  });
  document.getElementById('gridMinVal').addEventListener('input', () => { void updateGridDisplay(); });
  document.getElementById('gridRadius').addEventListener('input', (e) => {
    document.getElementById('gridRadiusVal').textContent = `${parseFloat(e.target.value).toFixed(2)} A`;
    void updateGridDisplay();
  });
  document.getElementById('gridOpacity').addEventListener('input', (e) => {
    document.getElementById('gridOpacityVal').textContent = parseFloat(e.target.value).toFixed(2);
    void updateGridDisplay();
  });

  // Section 8 events (Pocket Descriptors & Shape-Electrostatics Atlas)
  document.getElementById('descModes').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (btn) void applyDescMode(btn.dataset.mode);
  });
  document.getElementById('descScatterMetric').addEventListener('change', () => { renderDescScatter(); });
  document.getElementById('descScatterSvg').addEventListener('click', (e) => {
    const pt = e.target.closest('[data-pid]');
    if (!pt) return;
    flyDescToPocket(Number(pt.dataset.pid));
  });
  document.getElementById('descScatterSvg').addEventListener('mousemove', (e) => {
    const pt = e.target.closest('[data-pid]');
    if (!pt) return;
    const d = state.pocketDescriptorById.get(Number(pt.dataset.pid));
    if (!d) return;
    document.getElementById('descScatterInfo').textContent =
      `${d.name}: vol=${d.volume.toFixed(1)} A^3, spher=${d.sphericity.toFixed(3)}, netQ=${d.netCharge.toFixed(2)}, dipole=${d.dipoleMagnitude.toFixed(1)} D`;
  });
  document.getElementById('descTableBody').addEventListener('click', (e) => {
    const btn = e.target.closest('.desc-fly-btn');
    if (btn) flyDescToPocket(Number(btn.dataset.pid));
  });

  // Section 9 events (Multi-Pocket Grid Blobs Tightness & Blobbiness Studio)
  const scheduleBlobRemesh = () => {
    currentBlobPreset = 'custom';
    document.querySelectorAll('#blobPresets button').forEach((b) => b.classList.remove('active'));
    const g = recipeGalleries.get('blobs');
    if (g) g.setActive('');
    if (blobRemeshTimer) clearTimeout(blobRemeshTimer);
    blobRemeshTimer = setTimeout(() => { void updateBlobViewer(true); }, 90);
  };
  document.getElementById('blobPresets').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-preset]');
    if (btn) void applyBlobPreset(btn.dataset.preset);
  });
  document.getElementById('blobSigma').addEventListener('input', (e) => {
    const sig = parseFloat(e.target.value);
    document.getElementById('blobSigmaVal').textContent = `${sig.toFixed(2)} A`;
    const spEl = document.getElementById('blobSpacing');
    const curSp = parseFloat(spEl.value);
    if (curSp > sig * 0.88) {
      const clampedSp = Math.max(0.34, +(sig * 0.82).toFixed(2));
      spEl.value = String(clampedSp);
      document.getElementById('blobSpacingVal').textContent = `${clampedSp.toFixed(2)} A`;
    }
    scheduleBlobRemesh();
  });
  document.getElementById('blobIso').addEventListener('input', (e) => {
    document.getElementById('blobIsoVal').textContent = parseFloat(e.target.value).toFixed(2);
    scheduleBlobRemesh();
  });
  document.getElementById('blobSpacing').addEventListener('input', (e) => {
    document.getElementById('blobSpacingVal').textContent = `${parseFloat(e.target.value).toFixed(2)} A`;
    scheduleBlobRemesh();
  });
  document.getElementById('blobOpacity').addEventListener('input', (e) => {
    document.getElementById('blobOpacityVal').textContent = parseFloat(e.target.value).toFixed(2);
    void updateBlobViewer(false);
  });
  document.getElementById('blobStyleSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('blobStyleSeg', btn.dataset.val);
    void updateBlobViewer(false);
  });
  document.getElementById('blobPaletteSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (btn) applyActivePalette(btn.dataset.val);
  });
  document.getElementById('blobFocusSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn || !vBlobs) return;
    currentBlobFocus = btn.dataset.val;
    setSegActive('blobFocusSeg', currentBlobFocus);
    void updateBlobViewer(false);
    if (currentBlobFocus === 'all') {
      vBlobs.orient({ animate: false });
      applyHeroView(vBlobs);
    } else {
      vBlobs.orientToPocket('blob-seeds', Number(currentBlobFocus), { animate: true, padding: 1.5, category: 'pocket' });
    }
  });
  for (const id of ['blobShowGrid', 'blobHideCartoon']) {
    document.getElementById(id).addEventListener('change', () => { void updateBlobViewer(false); });
  }

  // Section 10: Advanced GPU layers, isosurfaces, cutaways & colormaps
  document.getElementById('advRecipes').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-recipe]');
    if (btn) void applyAdvRecipe(btn.dataset.recipe);
  });
  document.getElementById('advClipOn').addEventListener('change', () => { void updateAdvViewer(false); });
  document.getElementById('advClipOffset').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value) || 0;
    document.getElementById('advClipOffsetVal').textContent = `${val >= 0 ? '+' : ''}${val.toFixed(1)} A`;
    void updateAdvViewer(false);
  });
  document.getElementById('advCapSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    setSegActive('advCapSeg', btn.dataset.val);
    void updateAdvViewer(false);
  });
  document.getElementById('advIsoLevel').addEventListener('input', (e) => {
    document.getElementById('advIsoLevelVal').textContent = (parseFloat(e.target.value) || 0.22).toFixed(2);
    if (advIsoTimer) clearTimeout(advIsoTimer);
    advIsoTimer = setTimeout(() => { void updateAdvViewer(true); }, 90);
  });
  for (const id of ['advCmap', 'advCmapRev', 'advScalarFade', 'advShowLabels']) {
    document.getElementById(id).addEventListener('change', () => {
      void updateAdvViewer(false);
    });
  }

  // One-time pointer pick listeners for SAS, feature, and grid viewers (avoid stacking on reload)
  const wSas = document.getElementById('v-sas');
  if (wSas) {
    const handleSasPick = (ev) => {
      if (!vSas || !vSas.pickPointCloud) return;
      const rect = wSas.getBoundingClientRect();
      const hit = vSas.pickPointCloud(ev.clientX - rect.left, ev.clientY - rect.top, { minPickPx: 14 });
      if (!hit) return;
      const cat = hit.categories && hit.categories.pocket ? hit.categories.pocket : null;
      document.getElementById('s-sas').textContent = [
        `Picked SAS point #${hit.index} from cloud "${hit.cloudId}" (${cat ? cat.label : 'n/a'})`,
        `coord=[${hit.point.map((x) => x.toFixed(2)).join(', ')}] | score=${hit.values.score !== undefined ? hit.values.score.toFixed(3) : '-'} | dist=${hit.distance.toFixed(2)}`,
      ].join('\n');
    };
    wSas.addEventListener('mousemove', handleSasPick);
    wSas.addEventListener('click', handleSasPick);
  }

  const wFeat = document.getElementById('v-features');
  if (wFeat) {
    wFeat.addEventListener('mousemove', (ev) => {
      if (!vFeatures || !vFeatures.pickPointCloud) return;
      const sum = vFeatures.getPointCloudSummary();
      const targetId = sum && sum['feat-pockets-overlay'] ? 'feat-pockets-overlay' : (sum && sum.feat && sum.feat.visible ? 'feat' : null);
      if (!targetId) return;
      const rect = wFeat.getBoundingClientRect();
      const hit = vFeatures.pickPointCloud(ev.clientX - rect.left, ev.clientY - rect.top, { cloudId: targetId, minPickPx: 14 });
      if (!hit) return;
      const val = hit.values[activeFeatureKey];
      const pCat = hit.categories && hit.categories.pocket ? hit.categories.pocket.id : 0;
      const extras = ['score', 'chem.hydrophatyIndex', 'derived.netCharge', 'protrusion.protrusion', 'volsite.vsAromatic']
        .filter((k) => hit.values[k] !== undefined && k !== activeFeatureKey)
        .slice(0, 3)
        .map((k) => `${k.split('.').pop()}=${hit.values[k].toFixed(2)}`);
      document.getElementById('s-features').textContent =
        `Hover SAS #${hit.index} (pocket ${pCat}): ${activeFeatureKey}=${val !== undefined ? val.toFixed(3) : '-'} ${extras.length ? '| ' + extras.join(' | ') : ''}`;
    });
  }

  const wGrid = document.getElementById('v-grid');
  if (wGrid) {
    const handleGridPick = (ev) => {
      if (!vGrid || !vGrid.pickPointCloud) return;
      const rect = wGrid.getBoundingClientRect();
      const hit = vGrid.pickPointCloud(ev.clientX - rect.left, ev.clientY - rect.top, { cloudId: 'grid-cloud', minPickPx: 14 });
      if (!hit) return;
      const pid = hit.categories && hit.categories.pocket ? hit.categories.pocket.id : 0;
      const pot = hit.values['electrostatics.potential'];
      const fld = hit.values['electrostatics.field_magnitude'];
      const pol = hit.values['electrostatics.polarity'];
      const vh = hit.values['volsite_smooth.vsHydrophobic'];
      const va = hit.values['volsite_smooth.vsAromatic'];
      document.getElementById('s-grid').textContent = [
        `Picked grid voxel #${hit.index} (pocket ${pid}) @ [${hit.point.map((x) => x.toFixed(2)).join(', ')}]`,
        `potential=${pot !== undefined ? pot.toFixed(4) : '-'} | |E|=${fld !== undefined ? fld.toFixed(4) : '-'} | polarity=${pol !== undefined ? pol.toFixed(3) : '-'} | vsHydrophobic=${vh !== undefined ? vh.toFixed(2) : '-'} | vsAromatic=${va !== undefined ? va.toFixed(2) : '-'}`,
      ].join('\n');
    };
    wGrid.addEventListener('mousemove', handleGridPick);
    wGrid.addEventListener('click', handleGridPick);
  }
}

window.addEventListener('load', async () => {
  wireEvents();
  await bootBundledDemo();
  window.__p2rankShowcase = {
    get viewers() {
      return {
        pockets: vPockets,
        sas: vSas,
        features: vFeatures,
        surfLab: vSurfLab,
        cmpA: vCmpA,
        cmpB: vCmpB,
        cmpC: vCmpC,
        micro: vMicro,
        grid: vGrid,
        desc: vDesc,
        blobs: vBlobs,
        adv: vAdv,
      };
    },
    allViewers,
    state,
    loadPack: ensurePackLoaded,
    switchFeature: switchFeatureLayer,
    upgradeCompare: upgradeComparePanesOnDemand,
    applyGridRecipe,
    applyDescMode,
    applyBlobPreset,
    applyAdvRecipe,
  };
  window.__p2rankShowcaseReady = true;
});
