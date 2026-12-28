// ============================================================================
// src/parts/draw_frame.js
// -----------------------
// AI Context: FRAME DRAWING & ANIMATION LOOP (a part of Pseudo3DRenderer)
// _drawFrame, motion-quality settling, and the rAF animate loop.
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'draw_frame',
    proto: {
        /**
         * @param {boolean} [overlays] paint the selection band and the hover
         *   marks on top. False only for a pass that is not the whole frame -
         *   the solid and ghosted halves _renderGhosted composites, which
         *   would otherwise each carry a band and fade one of them.
         */
        _drawFrame(ctx, displayWidth, displayHeight, overlays = true) {
            const clearBg = () => {
                if (ctx === this.ctx) this._overlay2dDirty = !this.isTransparent;
                ctx.save();
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                const cw = (ctx.canvas && ctx.canvas.width) || displayWidth;
                const ch = (ctx.canvas && ctx.canvas.height) || displayHeight;
                if (this.isTransparent) {
                    ctx.clearRect(0, 0, cw, ch);
                } else {
                    ctx.fillStyle = this.backgroundColor || '#ffffff';
                    ctx.fillRect(0, 0, cw, ch);
                }
                ctx.restore();
            };

            // Check segment length
            if ((this._surfaceLayer || (this._surfaceLayers && this._surfaceLayers.size > 0))
                && typeof this._syncSurfaceForCurrentFrame === 'function') {
                this._syncSurfaceForCurrentFrame();
            }
            const layers = (typeof window !== 'undefined') ? window.py2dmolLayers : null;
            const layersActive = !!(layers && typeof layers.hasActiveLayers === 'function' && layers.hasActiveLayers(this));
            let hideCartoon = !!(this._surfaceLayer && this._surfaceLayer.enabled && this._surfaceLayer.hideCartoon);
            if (!hideCartoon && this._surfaceLayers && this._surfaceLayers.size > 0) {
                for (const s of this._surfaceLayers.values()) {
                    if (s && s.enabled && s.hideCartoon) { hideCartoon = true; break; }
                }
            }
            if (this.coords.length === 0 || !this.currentObjectName) {
                clearBg();
                if (this.useGPU === true && !this.drawMode && layersActive
                    && typeof layers.renderStandalone === 'function'
                    && layers.renderStandalone(this, ctx, displayWidth, displayHeight)) {
                    this.gpuDrewLastFrame = true;
                    this._invalidateSelectionPreview();
                    if (overlays) this._paintOverlays(ctx, this._exportPxScale || 1, true);
                    return;
                }
                if (overlays && this._labelLayers && this._labelLayers.size > 0) {
                    this._paintOverlays(ctx, this._exportPxScale || 1, true);
                }
                return;
            }
            if (this.segmentIndices.length === 0 || hideCartoon) {
                if (this.useGPU === true && !this.drawMode && layersActive
                    && typeof layers.renderStandalone === 'function'
                    && layers.renderStandalone(this, ctx, displayWidth, displayHeight)) {
                    this.gpuDrewLastFrame = true;
                    this._invalidateSelectionPreview();
                    if (overlays) this._paintOverlays(ctx, this._exportPxScale || 1, true);
                    return;
                }
                if (this.segmentIndices.length === 0) {
                    clearBg();
                    if (overlays && this._labelLayers && this._labelLayers.size > 0) {
                        this._paintOverlays(ctx, this._exportPxScale || 1, true);
                    }
                    return;
                }
            }

            const object = this.objectsData[this.currentObjectName];
            if (!object) {
                clearBg();
                console.warn("Render called but object data is missing.");
                return;
            }

            const c = this._computeViewCentre(object);
            const multiShown = !!(this.shownObjects && this.shownObjects.size > 1);
            const groups = multiShown ? this.drawnStyleGroups() : null;
            const drawStyle = groups
                ? ((groups.size === 1) ? groups.keys().next().value : this.style)
                : ((this.shownObjects && this.shownObjects.size === 1)
                    ? this._drawStyle() : this.styleForObject(this.currentObjectName));
            const deferRot = this._gpuWillTake(ctx, drawStyle);
            // Preserve _overlay2dDirty here: DirectGroup and ViewportOverlay
            // clear stale 2D overlays on the next present before painting anew.
            let bgCleared = !deferRot || !!this.isTransparent;
            const ensureBgCleared = () => { if (!bgCleared) { bgCleared = true; clearBg(); } };
            if (bgCleared) clearBg();
            if (deferRot) this._rotPending = true; else this._rotateCoords(object, c);
            const rotated = this.rotatedCoords;

            // Segment generation is now just data lookup
            const n = this.segmentIndices.length;
            const segments = this.segmentIndices; // Use the pre-calculated segment definitions

            const effectiveColorMode = this._getEffectiveColorMode();

            // Select pre-calculated color array
            let colors;
            if (effectiveColorMode === 'plddt' || effectiveColorMode === 'deepmind') {
                if (!this.plddtColors || this.plddtColors.length !== n || this.plddtColorsNeedUpdate) {
                    this.plddtColors = this._calculatePlddtColors();
                    this._colorVersion = (this._colorVersion || 0) + 1;
                    this.plddtColorsNeedUpdate = false;
                }
                colors = this.plddtColors;
            } else {
                if (!this.colors || this.colors.length !== n || this.colorsNeedUpdate) {
                    // Pass effectiveColorMode to avoid redundant _getEffectiveColorMode() calls
                    this.colors = this._calculateSegmentColors(effectiveColorMode);
                    this._colorVersion = (this._colorVersion || 0) + 1;
                    this.colorsNeedUpdate = false;
                }
                colors = this.colors;
            }

            // Safety check: ensure color arrays match segment count
            if (!colors || colors.length !== n) {
                console.warn("Color array mismatch, recalculating.");
                this.colors = this._calculateSegmentColors(effectiveColorMode);
                this.plddtColors = this._calculatePlddtColors();
                this._colorVersion = (this._colorVersion || 0) + 1;
                this.colorsNeedUpdate = false;
                this.plddtColorsNeedUpdate = false;
                colors = (effectiveColorMode === 'plddt' || effectiveColorMode === 'deepmind') ? this.plddtColors : this.colors;
                if (colors.length !== n) {
                    console.error("Color array mismatch even after recalculation. Aborting render.");
                    return; // Still bad, abort render
                }
            }

            // TWO STYLES AT ONCE, when the objects on screen disagree about
            // which one they want and the GPU is available to draw both into
            // one depth buffer. Everything below is the single-style path, and
            // it stays exactly as it was: this branch either draws the frame
            // or declines, and declining means the picture is drawn in
            // whatever style `this.style` says, as it always was.
            if (deferRot) {
                if (groups && groups.size > 1
                    && this._mixedGPUFrame(ctx, displayWidth, displayHeight,
                        colors, object, groups)) {
                    this.gpuDrewLastFrame = true;
                    this._invalidateSelectionPreview();
                    if (overlays) this._paintOverlays(ctx, this._exportPxScale || 1, true);
                    return;
                }
            }

            // STYLE DELEGATION: 'cartoon' replaces the entire draw stage below.
            // The cartoon renderer (cartoon/geom.js) reuses the rotation and
            // per-segment colors computed above, plus this renderer's projection
            // parameters, and paints its own primitives (SS ribbons + tubes).
            if (drawStyle === 'cartoon'
                && window.py2dmolCartoon) {
                // THE GPU PATH, when it is asked for and it works. It paints
                // the same drawing from a mesh that lives on the card, so
                // turning the model is one draw call instead of a full repaint.
                // Everything after it here is unchanged: the halo, the sequence
                // overlay and both exports stay on the path they are on today,
                // because the GPU replaces the DRAW and not the frame.
                //
                // It returns false rather than throwing for anything it cannot
                // do - no WebGL2, a lost context, an export context, a shader
                // that will not link on some driver - and the 2D renderer below
                // then draws the frame as if the option had never been set.
                const gpuOk = this.useGPU === true
                    && !this.drawMode                      // see _gpuWillTake
                    && window.py2dmolCartoonGPU
                    && window.py2dmolCartoonGPU.render(this, ctx,
                        displayWidth, displayHeight, colors);
                // WHICH PATH DREW THIS FRAME. The GPU declining is silent by
                // design - that is the point of returning false - but it makes
                // the two paths indistinguishable from outside, and they differ
                // by more than an order of magnitude on a large structure.
                // Timing a render without knowing which one ran measures
                // nothing: on a 305,000-position assembly the same operation
                // read 740 ms and 0 ms on consecutive runs, purely because the
                // GPU was available in one and not the other.
                this.gpuDrewLastFrame = !!gpuOk;
                if (!gpuOk) {
                    ensureBgCleared();
                    this._ensureRotated();
                    // ...and tell us where the ribbon ran, if anything is
                    // selected. Nothing else reads it, so nothing else pays.
                    const wantTrace = this._wantRibbonTrace();
                    if (wantTrace) this._traceProbe = null;
                    window.py2dmolCartoon.render(this, ctx, displayWidth, displayHeight, colors);
                    if (wantTrace) {
                        this._storeRibbonTrace(this._traceProbe);
                        this._traceProbe = undefined;
                    }
                }
                // A real frame supersedes any snapshot taken from an older one.
                this._invalidateSelectionPreview();
                // over the finished drawing, so it is never occluded
                if (overlays) this._paintOverlays(ctx, this._exportPxScale || 1, true);
                return;
            }

            // THE TUBE STYLE ON THE GPU, TAKEN BEFORE THE 2D RECKONING.
            //
            // It used to be taken at the bottom, beside the stroking loop it
            // replaces, on the reasoning that everything it needs is decided by
            // then. That was true and it was still wrong: almost nothing it
            // needs is decided there. Measured on 4UG0 (17,789 positions), a
            // 60 ms GPU tube frame spent 15.5 ms sorting by depth, 10.7 ms
            // deciding which endpoints get round caps, 6.3 ms projecting
            // positions and 3.8 ms on depth normalisation - 36 ms of a 60 ms
            // frame computing answers the GPU throws away. The depth buffer
            // sorts, buildTube derives its own caps from the topology, and the
            // vertex shader projects. The actual GL work was 0.4 ms.
            //
            // So the branch moved up here, beside the cartoon one, and the
            // whole block below it is now what runs only when the GPU declines
            // the frame - which it still can, and then nothing above has been
            // skipped that the 2D pass needs.
            const tubeGPUTook = deferRot
                && this._tubeGPUFrame(ctx, displayWidth, displayHeight, colors, object);
            // see gpuDrewLastFrame in the cartoon branch: the two paths differ
            // by more than an order of magnitude and decline silently, so a
            // frame time means nothing without knowing which one produced it
            // WHICH PATH DREW THIS FRAME, on every frame and not only the ones
            // the GPU was asked about. Assigned under `if (deferRot)` it went
            // stale the moment the GPU was switched off: the flag still said
            // true while the 2D pass was drawing, and it is what the harnesses
            // read to know which renderer they just measured.
            this.gpuDrewLastFrame = deferRot ? tubeGPUTook : false;
            if (deferRot && !tubeGPUTook) {
                // declined - the 2D pass below reads what was skipped above
                ensureBgCleared();
                this._ensureRotated();
            } else if (deferRot) {
                this._invalidateSelectionPreview();
                if (overlays) this._paintOverlays(ctx, this._exportPxScale || 1, true);
                return;
            }
            ensureBgCleared();

            // Get visibility mask early to build visible segment list
            const visiblePositions = this.visiblePositions;

            // Build list of visible segment indices early - this is the key optimization
            // A segment is visible if both positions are visible (or no mask = all visible)
            // For contact segments, check visibility based on original contact endpoints, not intermediate positions
            const visibleSegmentIndices = [];
            const bbHidden = this.backboneHiddenSet();
            for (let i = 0; i < n; i++) {
                const segInfo = segments[i];
                let isVisible = false;
                // the backbone switch, before the visibility mask: a hidden
                // backbone is not a hidden RESIDUE, so its side chain stays.
                // BOTH ends, so the cut lands at the edge of the selection
                // rather than a residue short of it.
                if (bbHidden && !this._isSidechainSegment(segInfo)
                    && bbHidden.has(segInfo.idx1) && bbHidden.has(segInfo.idx2)) continue;

                if (!visiblePositions) {
                    // No mask = all segments visible (including overlay mode with no selection)
                    isVisible = true;
                } else if (segInfo.type === 'C' && segInfo.contactIdx1 !== undefined && segInfo.contactIdx2 !== undefined) {
                    // For contact segments, check visibility based on original contact endpoints
                    isVisible = visiblePositions.has(segInfo.contactIdx1) && visiblePositions.has(segInfo.contactIdx2);
                } else {
                    // For regular segments, check visibility based on segment endpoints
                    // In overlay mode, the visibility mask has been expanded to include all corresponding positions
                    isVisible = visiblePositions.has(segInfo.idx1) && visiblePositions.has(segInfo.idx2);
                }

                if (isVisible) {
                    visibleSegmentIndices.push(i);
                }
            }
            const numVisibleSegments = visibleSegmentIndices.length;

            // Combine Z-value/norm and update segData
            // Only calculate z-values for visible segments to avoid unnecessary computation
            const zValues = new Float32Array(n);
            let zMin = Infinity;
            let zMax = -Infinity;
            // Also track min/max from actual position coordinates (for outline width calculation)
            let zMinAtoms = Infinity;
            let zMaxAtoms = -Infinity;
            const segData = this.segData; // Use pre-allocated array

            // Calculate z-values without clamping (preserve actual range)
            for (let i = 0; i < numVisibleSegments; i++) {
                const segIdx = visibleSegmentIndices[i];
                const segInfo = segments[segIdx];
                const start = rotated[segInfo.idx1];
                const end = rotated[segInfo.idx2];

                const midX = (start.x + end.x) * 0.5;
                const midY = (start.y + end.y) * 0.5;
                const midZ = (start.z + end.z) * 0.5;
                // Use mean z-value for all segments
                const z = midZ;

                zValues[segIdx] = z;
                if (z < zMin) zMin = z;
                if (z > zMax) zMax = z;

                // Track position z-coordinates for outline calculation
                if (start.z < zMinAtoms) zMinAtoms = start.z;
                if (start.z > zMaxAtoms) zMaxAtoms = start.z;
                if (end.z < zMinAtoms) zMinAtoms = end.z;
                if (end.z > zMaxAtoms) zMaxAtoms = end.z;

                // Update pre-allocated segData object
                const s = segData[segIdx];
                s.x = midX;
                s.y = midY;
                s.z = z; // Use mean z-value for sorting
                s.len = segInfo.len; // Use pre-calculated length
                s.zVal = z;
                // gx/gy are reset in shadow logic
            }

            const zNorm = new Float32Array(n);

            // Count visible positions for performance mode determination
            let numVisiblePositions;
            if (!visiblePositions) {
                // All positions are visible
                numVisiblePositions = this.coords.length;
            } else {
                // Count positions in visibility mask
                numVisiblePositions = visiblePositions.size;
            }

            // Collect z-values from visible segments only (for depth calculation)
            const visibleZValues = [];
            for (let i = 0; i < numVisibleSegments; i++) {
                const segIdx = visibleSegmentIndices[i];
                visibleZValues.push(zValues[segIdx]);
            }

            // Calculate mean and std only from visible segments
            const numVisible = visibleZValues.length;
            let zSum = 0;
            for (let i = 0; i < numVisible; i++) {
                zSum += visibleZValues[i];
            }
            const zMean = numVisible > 0 ? zSum / numVisible : 0;

            // Calculate standard deviation from visible segments only
            let varianceSum = 0;
            for (let i = 0; i < numVisible; i++) {
                const diff = visibleZValues[i] - zMean;
                varianceSum += diff * diff;
            }
            const zVariance = numVisible > 0 ? varianceSum / numVisible : 0;
            const zStd = Math.sqrt(zVariance);

            // Map using std: zMean - 2*std → 0, zMean + 2*std → 1
            // Formula: zNorm = (z - (zMean - 2*std)) / (4*std)
            // Only normalize visible segments to avoid unnecessary computation
            if (zStd > 1e-6) {
                let zFront = zMean - 2.0 * zStd; // 2 std below mean (front)
                let zBack = zMean + 2.0 * zStd;  // 2 std above mean (back)

                // Apply symmetric range expansion: ensure minimum range of 64 units
                // Expand symmetrically around center if range is too small
                const DEPTH_RANGE = 64; // Minimum range (from -32 to +32)
                const zCenter = (zFront + zBack) / 2;
                const zRange = zBack - zFront;
                if (zRange < DEPTH_RANGE) {
                    // Expand symmetrically around center
                    zFront = zCenter - DEPTH_RANGE / 2;  // zCenter - 32
                    zBack = zCenter + DEPTH_RANGE / 2;   // zCenter + 32
                }
                const zRangeStd = zBack - zFront;  // Recalculate range

                // Only normalize visible segments
                for (let i = 0; i < numVisibleSegments; i++) {
                    const segIdx = visibleSegmentIndices[i];
                    // Map zFront to 0, zBack to 1
                    zNorm[segIdx] = (zValues[segIdx] - zFront) / zRangeStd;
                    // Clamp to [0, 1] for values outside range
                    zNorm[segIdx] = Math.max(0, Math.min(1, zNorm[segIdx]));
                }
            } else {
                // Fallback: if std is too small, use min/max approach
                // Apply symmetric range expansion: ensure minimum range of 64 units
                const DEPTH_RANGE = 64; // Minimum range (from -32 to +32)
                let expandedZMin = zMin;
                let expandedZMax = zMax;

                const zCenter = (zMin + zMax) / 2;
                const zRange = zMax - zMin;
                if (zRange < DEPTH_RANGE) {
                    // Expand symmetrically around center
                    expandedZMin = zCenter - DEPTH_RANGE / 2;  // zCenter - 32
                    expandedZMax = zCenter + DEPTH_RANGE / 2;   // zCenter + 32
                }
                const finalRange = expandedZMax - expandedZMin;

                if (finalRange > 1e-6) {
                    // Only normalize visible segments
                    for (let i = 0; i < numVisibleSegments; i++) {
                        const segIdx = visibleSegmentIndices[i];
                        zNorm[segIdx] = (zValues[segIdx] - expandedZMin) / finalRange;
                    }
                } else {
                    // Only set visible segments to 0.5
                    for (let i = 0; i < numVisibleSegments; i++) {
                        const segIdx = visibleSegmentIndices[i];
                        zNorm[segIdx] = 0.5;
                    }
                }
            }

            // WILL THE GPU TAKE THIS FRAME? It changes when the occlusion is
            // worth computing, not whether.
            //
            // `shadows` and `tints` ARE the style: every segment tested against
            // everything in front of it, which is what makes a buried loop sit
            // behind an exposed one. Nothing cheap looks like it - a depth ramp
            // darkens the whole back of the structure including the parts that
            // are plainly in the open - so the GPU keeps using these exact
            // numbers rather than an approximation of them.
            //
            // What it does not do is recompute them mid-gesture. The pass is
            // ~90% of a tube frame (9FOG: 67 ms against 6.8 ms without), and
            // this is already the policy for large structures, where the
            // occlusion is allowed to go stale during a drag and is brought up
            // to date the moment the view settles. Occlusion changes slowly
            // under rotation, so the staleness is nearly invisible; the cost is
            // not. On the GPU path the drawing itself is ~1 ms, so that policy
            // has to apply at EVERY size or the occlusion is the whole frame.
            //
            // Deliberately a guess, not a promise: renderTube may still decline
            // the frame, and the 2D pass then draws with whatever these hold -
            // possibly a gesture out of date, never wrong.
            //
            // ...ASKED OF THIS CONTEXT. An export context is one the GPU will
            // refuse, and skipping the occlusion for it is not a stale guess
            // but a missing pass - see _gpuWillDraw.
            const gpuWillDraw = this._gpuWillDraw(ctx);
            // The GPU computes its own occlusion now - a depth prepass and one
            // screen-space pass, whose cost is a function of pixels rather than
            // of segments - so the CPU pass is not just deferred but skipped.
            // That is the whole speed argument: this pass is ~90% of a tube
            // frame and it grows with the structure.
            const renderShadows = this.shadowEnabled && !gpuWillDraw;
            const framed = this.drawnStats() || object;
            const maxExtent = (framed && framed.maxExtent > 0) ? framed.maxExtent : 30.0;

            const shadows = new Float32Array(n);
            const tints = new Float32Array(n);

            // Initialize shadows and tints to default values (no shadow, no tint)
            // These will be overwritten by shadow calculation or cache, but initialize for safety
            shadows.fill(1.0);
            tints.fill(1.0);

            // Limit number of rendered segments for performance
            const RENDER_CUTOFF = 1000000; // Fully opaque segments


            // Allocation-free sorting
            // Sort visibleSegmentIndices in-place using zValues lookup
            // This avoids creating N objects and 2 intermediate arrays per frame
            // Sort by z-depth (back to front)
            visibleSegmentIndices.sort((a, b) => zValues[a] - zValues[b]);

            // Use the sorted array directly
            let visibleOrder = visibleSegmentIndices;

            // THE CLIP SLAB, on the 2D path, is a CULL rather than a cut: a
            // canvas paints whole segments, so one straddling a plane is kept
            // or dropped by its own depth and the cut comes out stepped at the
            // scale of one segment. The GPU path cuts per fragment and is
            // exact; this is the fallback, asking the same clipAccepts.
            //
            // CULLED AT THE PAINT, NOT HERE. visibleOrder is what gets
            // PROJECTED, and a position with no screen coordinates cannot carry
            // a selection band, a hover mark or a click - so dropping clipped
            // segments from this list made the selection vanish along with the
            // geometry, which it must not: the band is a UI indicator drawn over
            // the finished frame, and it says where the selection IS even when
            // that is behind something or outside the slab.
            const clipCull = this.clipSlabOn();

            // Apply culling immediately after sorting
            // visibleOrder is sorted back-to-front (index 0 is furthest, index N-1 is closest)
            // We want to keep the END of the array (closest segments)
            const totalVisible = visibleOrder.length;
            const maxRender = RENDER_CUTOFF;

            if (totalVisible > maxRender) {
                // Keep the last maxRender segments (closest to camera)
                visibleOrder = visibleOrder.slice(totalVisible - maxRender);
            }

            // Update numRendered to reflect the culled count
            // IMPORTANT: This variable is used in subsequent loops (grid, endpoint detection)
            // We must update it so those loops only process the segments we intend to render
            const numRendered = visibleOrder.length;

            // Removed redundant 'order' array sorting
            // Previously we sorted all N segments here, but it was never used for rendering
            // This saves O(N log N) operations and significant memory allocation

            // visiblePositions already declared above for depth calculation

            // Determine fast/slow mode based on visible positions (not total segments)
            // Fast mode: skip expensive operations when many visible positions
            // Slow mode: full quality rendering when few visible positions
            const isFastMode = numVisiblePositions > this.LARGE_MOLECULE_CUTOFF;
            const isLargeMolecule = n > this.LARGE_MOLECULE_CUTOFF;

            // Check if rotation changed (shadows depend on 3D positions, not width/ortho)
            // Shadows only need recalculation when rotation changes, not when width/ortho changes
            const rotationChanged = !this._rotationMatricesEqual(this.viewerState.rotation, this.lastShadowRotationMatrix);

            // For fast mode (many visible positions), skip expensive shadow calculations during dragging, zooming, or orient animation - use cached
            // During zoom, shadows don't change, so reuse cached values
            // During drag, use cached for performance, but recalculate after drag stops
            // During orient animation, use cached for performance, but recalculate after animation completes
            // Also skip if rotation hasn't changed (width/ortho changes don't affect shadows)
            const skipShadowCalc = (
                (isFastMode && (this.isDragging || this.isZooming || this.isOrientAnimating) && this.cachedShadows && this.cachedShadows.length === n) ||
                (!rotationChanged && this.cachedShadows && this.cachedShadows.length === n)
            );

            if (renderShadows && !skipShadowCalc) {
                // A MERGED VIEW SHADES EACH SOURCE ON ITS OWN. Frames of a
                // trajectory sit on top of each other, so a shared shadow pass
                // has them darkening each other into mud; objects placed side
                // by side for comparison have the same problem, and "do not
                // cast shadow between objects" was the ask. One pass per
                // source answers both.
                const shadowGroups = this.sourceGroups();
                if (shadowGroups) {
                    const segmentsBySource = new Map();
                    const sourceNumPositions = new Map();

                    for (let i = 0; i < visibleOrder.length; i++) {
                        const segIdx = visibleOrder[i];
                        const src = shadowGroups[segments[segIdx].idx1];
                        if (!segmentsBySource.has(src)) {
                            segmentsBySource.set(src, []);
                            sourceNumPositions.set(src, 0);
                        }
                        segmentsBySource.get(src).push(segIdx);
                    }

                    // how big each source is on its own, which is what the
                    // shadow pass sizes its grid from
                    for (let i = 0; i < this.coords.length; i++) {
                        const src = shadowGroups[i];
                        sourceNumPositions.set(src, (sourceNumPositions.get(src) || 0) + 1);
                    }

                    for (const [src, srcSegments] of segmentsBySource) {
                        this._calculateFrameShadows(srcSegments, sourceNumPositions.get(src),
                            segments, segData, maxExtent, shadows, tints);
                    }
                }
                // NORMAL MODE: Calculate shadows for all visible segments
                else {
                    this._calculateFrameShadows(visibleOrder, numVisiblePositions, segments, segData, maxExtent, shadows, tints);
                }

                // Cache shadows/tints when rotation hasn't changed (for reuse on width/ortho changes)
                // Store rotation matrix after calculation
                this.lastShadowRotationMatrix = this._deepCopyMatrix(this.viewerState.rotation);

                // Cache shadows/tints for reuse
                if (isLargeMolecule && !this.isDragging && !this.isZooming && !this.isOrientAnimating) {
                    this.cachedShadows = new Float32Array(shadows);
                    this.cachedTints = new Float32Array(tints);
                } else if (!isLargeMolecule) {
                    // Small molecules: cache if rotation hasn't changed
                    if (!rotationChanged) {
                        this.cachedShadows = new Float32Array(shadows);
                        this.cachedTints = new Float32Array(tints);
                    } else {
                        // Rotation changed, clear cache
                        this.cachedShadows = null;
                        this.cachedTints = null;
                    }
                }
            } else if (skipShadowCalc && this.cachedShadows && this.cachedShadows.length === n) {
                // Use cached shadows (rotation hasn't changed, or dragging/zooming)
                shadows.set(this.cachedShadows);
                tints.set(this.cachedTints);
            } else if (!renderShadows) {
                // Shadows disabled - use defaults (no shadows/tints)
                shadows.fill(1.0);
                tints.fill(1.0);
            }
            // If skipShadowCalc is true but cache is invalid, shadows/tints remain uninitialized
            // This should not happen, but if it does, they'll be filled with defaults elsewhere

            // ...and no dataRange: it was the extent doubled, computed here
            // and read by nothing once _viewportScale became the one place
            // that decides the scale.

            // ...AND THE SCALE, from the one place that decides it. This
            // was a second copy of _viewportScale's arithmetic - same padding,
            // same extent, same min() - and the GPU tube path never reaches
            // this block at all, so a fix written here was measured as no
            // change on the default build.
            const scale = this._viewportScale(displayWidth, displayHeight, object);
            // the scale this style drew at, for converting a pan drag from
            // screen pixels to Angstroms
            this._viewScale = scale;

            // baseLineWidth is this.lineWidth (in Angstroms) converted to pixels
            const baseLineWidthPixels = this.lineWidth * scale;
            // Outline width is set in PIXELS, so unlike everything derived from
            // Angstroms it does not follow the output resolution on its own. An
            // export renders the view at its own (larger) size, which would
            // leave a 300 dpi PNG with the same 3px outline around a structure
            // drawn three times bigger - a hairline where the screen shows a
            // firm edge. Scaling it here keeps the ratio the user set.
            const pxScale = this._exportPxScale || 1;
            const outlineWidthPx = this.relativeOutlineWidth * pxScale;

            const centerX = displayWidth / 2;
            const centerY = displayHeight / 2;

            // ====================================================================
            // ...and which of their ends are outer, and so rounded.
            this._markOuterEndpoints(segments, visibleOrder, numRendered);

            // SoA Projection Loop
            // Project all visible atoms once and store in SoA arrays
            this.screenFrameId++;
            const currentScreenFrameId = this.screenFrameId;
            const screenX = this.screenX;
            const screenY = this.screenY;
            const screenRadius = this.screenRadius;
            const screenDrawRadius = this.screenDrawRadius;
            const screenValid = this.screenValid;

            // Helper to project a position if not already projected
            const projectPosition = (idx) => {
                if (screenValid[idx] === currentScreenFrameId) return; // Already projected

                const vec = rotated[idx];
                let x, y, radius;

                // Calculate width multiplier (simplified for positions)
                let widthMultiplier = 0.5;
                if (this.positionTypes && idx < this.positionTypes.length) {
                    // Reuse logic: simplified width calculation for atoms
                    const type = this.positionTypes[idx];
                    widthMultiplier = (this.typeWidthMultipliers && this.typeWidthMultipliers[type]) || 0.5;
                }

                let pe = 1;
                if (isPerspective(this.viewerState)) {
                    const z = this.viewerState.focalLength - vec.z;
                    // Clamp z to prevent division by zero or negative values
                    // If z is too small, atom is too close to camera
                    if (z <= 0.1) {
                        screenValid[idx] = 0; // Mark invalid
                        return;
                    }
                    pe = this.viewerState.focalLength / z;
                    x = centerX + (vec.x * scale * pe);
                    y = centerY - (vec.y * scale * pe);
                } else {
                    x = centerX + vec.x * scale;
                    y = centerY - vec.y * scale;
                }

                // THE SAME TWO RADII _projectForPicking uses - see
                // _positionRadiiPx. This path used to compute its own, which is
                // how the two came to disagree about a metal.
                const rr = this._positionRadiiPx(idx, baseLineWidthPixels,
                    widthMultiplier, pe, scale);
                radius = rr.pick;
                screenDrawRadius[idx] = rr.drawn;

                screenX[idx] = x;
                screenY[idx] = y;
                screenRadius[idx] = radius;
                screenValid[idx] = currentScreenFrameId;
            };

            // ...and the selected positions the mask left out, for the same
            // reason _projectForPicking does: the band over a hidden selection
            // is the one you most need to see.
            const markedSel = this.selectionInk ? this.selectionInk() : this.residueSelection;
            if (markedSel && markedSel.size) {
                for (const i of markedSel) {
                    if (i >= 0 && i < rotated.length) projectPosition(i);
                }
            }

            // Iterate visible segments and project their endpoints
            for (let i = 0; i < numRendered; i++) {
                const segIdx = visibleOrder[i];
                const segInfo = segments[segIdx];
                projectPosition(segInfo.idx1);
                projectPosition(segInfo.idx2);
            }

            // Ensure highlighted atoms are projected even if not in visible segments
            const numPositions = rotated.length;
            if (this.highlightedAtoms && this.highlightedAtoms.size > 0) {
                for (const idx of this.highlightedAtoms) {
                    if (idx >= 0 && idx < numPositions) {
                        projectPosition(idx);
                    }
                }
            }
            if (this.highlightedAtom !== null && this.highlightedAtom !== undefined) {
                const idx = this.highlightedAtom;
                if (idx >= 0 && idx < numPositions) {
                    projectPosition(idx);
                }
            }

            // ...AND THE PLUGINS' GEOMETRY (parts/plugins.js), projected the way
            // the positions above were and sorted far to near, so the stroking
            // loop can lay each piece down between the segments it lies between.
            const pluginPrims = this._tubePluginPrims(ctx, displayWidth, displayHeight,
                object, scale);

            // ====================================================================
            // ...and paint them. The state the pass needs, in one object.
            this._paintTubeSegments({
                ctx, colors, segments, segData,
                visibleOrder, numRendered, shadows, tints,
                zValues, displayWidth, displayHeight, isPerspective,
                clipCull, pxScale, baseLineWidthPixels, outlineWidthPx,
                renderShadows, SELECTION_INK_EXTRA, pluginPrims, overlays,
            });
        },

        setMotionQuality(mode) {
            this._motionQuality = mode || 'auto';
            if (mode === 'full' && this._needsAOSettle) {
                this._needsAOSettle = false;
                this.renderSoon('motion-quality-full');
            }
        },

        noteMotion(durationMs = 140) {
            const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
            this._motionCoarseUntil = Math.max(this._motionCoarseUntil || 0, now + Math.max(16, durationMs));
            this._scheduleAOSettle(durationMs + 20);
        },

        _isInMotion() {
            if (this._motionQuality === 'coarse') return true;
            if (this._motionQuality === 'full') return false;
            if (this.isDragging || this.isZooming || this.isOrientAnimating || this.isSpinning) return true;
            if ((this.autoRotate && !this._uiPaused)
                || Math.abs(this.spinVelocityX || 0) > 1e-4
                || Math.abs(this.spinVelocityY || 0) > 1e-4) return true;
            if (this._motionCoarseUntil && typeof performance !== 'undefined'
                && performance.now() < this._motionCoarseUntil) return true;
            return false;
        },

        _scheduleAOSettle(delayMs = 140) {
            if (typeof setTimeout !== 'function') return;
            const d = Math.max(16, delayMs);
            const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
            if (this._aoSettleTimer && d >= 60 && (now - (this._aoSettleSetAt || 0)) < 60) {
                return;
            }
            if (this._aoSettleTimer) clearTimeout(this._aoSettleTimer);
            this._aoSettleSetAt = now;
            this._aoSettleTimer = setTimeout(() => {
                this._aoSettleTimer = null;
                if (!this._needsAOSettle) return;
                if (this._isInMotion()) {
                    this._scheduleAOSettle(80);
                    return;
                }
                this._needsAOSettle = false;
                this.renderSoon('ao-settle');
            }, d);
        },

        // Ensure the animation loop is running via the deck-wide dirty scheduler
        ensureAnimationLoop() {
            py2dmolScheduler.register(this);
            py2dmolScheduler.wake(this);
        },

        // Main animation loop (invoked by py2dmolScheduler only when dirty or active)
        animate(ts) {
            const nowMs = (typeof ts === 'number' && ts > 0) ? ts
                : (typeof performance !== 'undefined' ? performance.now() : Date.now());
            let needsRender = !!this._pendingSoon;
            const renderReason = this._pendingSoon ? (this._soonReason || 'scheduled') : 'animate loop';
            this._pendingSoon = false;
            this._zoomRaf = null;

            // 1. Handle inertia/spin - disabled during recording, large molecules, or active drag
            if (!this.isRecording && !this.isDragging) {
                const INERTIA_THRESHOLD = 0.0001; // Stop when velocity is below this
                if (Math.abs(this.spinVelocityX) > INERTIA_THRESHOLD
                    || Math.abs(this.spinVelocityY) > INERTIA_THRESHOLD) {
                    if (this._inertiaAllowed()) {
                        if (Math.abs(this.spinVelocityX) > INERTIA_THRESHOLD) {
                            const rot = rotationMatrixY(this.spinVelocityX * 0.005);
                            this.viewerState.rotation = multiplyMatrices(rot, this.viewerState.rotation);
                            this.spinVelocityX *= 0.95; // Damping
                            needsRender = true;
                        } else {
                            this.spinVelocityX = 0;
                        }

                        if (Math.abs(this.spinVelocityY) > INERTIA_THRESHOLD) {
                            const rot = rotationMatrixX(this.spinVelocityY * 0.005);
                            this.viewerState.rotation = multiplyMatrices(rot, this.viewerState.rotation);
                            this.spinVelocityY *= 0.95; // Damping
                            needsRender = true;
                        } else {
                            this.spinVelocityY = 0;
                        }
                    } else {
                        this.spinVelocityX = 0;
                        this.spinVelocityY = 0;
                    }
                } else {
                    this.spinVelocityX = 0;
                    this.spinVelocityY = 0;
                }
            }

            // 2. Handle auto-rotate (skip while actively dragging, orienting, or paused)
            if (!this.isDragging && !this.isOrientAnimating && this.autoRotate && !this._uiPaused
                && this.spinVelocityX === 0 && this.spinVelocityY === 0) {
                const dtSpin = (this._schedulerThrottled && this._lastAutoRotateMs > 0)
                    ? (nowMs - this._lastAutoRotateMs) : 0;
                const mult = (dtSpin > 22 && dtSpin < 500) ? Math.min(16, dtSpin / 16.6667) : 1;
                this._lastAutoRotateMs = nowMs;
                const ang = 0.005 * mult; // Constant rotation speed
                const c = Math.cos(ang), s = Math.sin(ang);
                const M = this.viewerState.rotation;
                const m00 = M[0][0], m01 = M[0][1], m02 = M[0][2];
                const m20 = M[2][0], m21 = M[2][1], m22 = M[2][2];
                this.viewerState.rotation = [
                    [c * m00 + s * m20, c * m01 + s * m21, c * m02 + s * m22],
                    [M[1][0], M[1][1], M[1][2]],
                    [c * m20 - s * m00, c * m21 - s * m01, c * m22 - s * m02],
                ];
                needsRender = true;
            } else {
                this._lastAutoRotateMs = 0;
            }

            // 3. Check if frame changed (decoupled frame advancement)
            const currentFrame = this.currentFrame;
            const previousFrame = this.lastRenderedFrame;
            if (previousFrame !== currentFrame && this.currentObjectName) {
                // Frame changed - ensure data is loaded (may have been loaded by timer)
                const object = this.objectsData[this.currentObjectName];
                // 🔴 DOES THE TIMELINE HAVE THIS POSITION - not "does the
                // EDITED object have a frame at this index". `currentFrame` is
                // a position now and the object being edited may be shorter
                // than the timeline, so `frames[currentFrame]` is undefined at
                // every position past its end: the timer advanced the counter,
                // _loadFrameForPlayback rebuilt the array correctly, and this
                // line then declined to set needsRender - so NOTHING WAS
                // PAINTED and every object on screen froze, the long ones
                // included. Reported as "the one with more frames also stops".
                //
                // Asked of the funnel, which answers -1 only when the object
                // has no frames at all - which is what the old guard meant.
                if (object && this._parkedFrameIndex(this.currentObjectName) >= 0) {
                    // Data should already be loaded by _loadFrameData in timer
                    // But ensure it's loaded if somehow it wasn't
                    // CRITICAL FIX: In overlay mode, DON'T call _loadFrameData - it would destroy merged data!
                    // In overlay mode, merged data is already loaded, so just render it
                    if (this.coords.length === 0 || this.lastRenderedFrame === -1) {
                        this._loadFrameForPlayback(currentFrame);
                    }
                    needsRender = true;
                }

                // Keep scatter highlight in sync during playback
                if (this.scatterRenderer) {
                    this.scatterRenderer.currentFrameIndex =
                        this._parkedFrameIndex(this.currentObjectName);
                    this.scatterRenderer.render();
                }
            }

            // 4. Final render if needed
            //
            // 🔴 NOT WHILE THE CANVAS CANNOT BE SEEN. A viewer in a container
            // that is display:none (a closed dialog, a collapsed panel) went on
            // drawing every frame it had a reason to, auto-rotation being one -
            // and the GPU painter keeps ONE mesh for the page, so each of its
            // draws replaced the visible viewer's mesh and each of the visible
            // viewer's draws rebuilt it back. Measured on protein_fighter: a
            // closed preview dialog left spinning beside a 1,068-residue arena
            // turned every arena draw into a full rebuild ("the topological key
            // moved at 0: preview -> arena"), 1.9 frames a second at CPU x4
            // against 4.3 with no second viewer. The draw is owed, not dropped:
            // held until the canvas is shown, then made, frame change included.
            // ...and which view is in which slot, before anything is drawn -
            // a signature compare that returns at once unless a structure, a
            // map or scatter data came or went (parts/slots.js).
            if (this._slots) this._slots.refresh();
            if (!needsRender && this._needsAOSettle && !this._isInMotion()) {
                this._needsAOSettle = false;
                needsRender = true;
            }
            if (needsRender || this._renderOwed) {
                const cv = this.canvas;
                const unseen = !!cv && (!cv.isConnected || (this._boxValid ? !this._boxOk : cv.getClientRects().length === 0));
                if (unseen) {
                    this._renderOwed = true;
                    if (!this._unseenRO && cv && typeof ResizeObserver === 'function') {
                        this._unseenRO = new ResizeObserver(() => {
                            if (this._renderOwed && this.canvas && this.canvas.isConnected && this.canvas.getClientRects().length > 0) {
                                py2dmolScheduler.wake(this);
                            }
                        });
                        this._unseenRO.observe(cv);
                    }
                } else {
                    this._renderOwed = false;
                    if (this._unseenRO) { this._unseenRO.disconnect(); this._unseenRO = null; }
                    this.render(renderReason);
                    this._hasRenderedFirstFrame = true;
                    if (previousFrame !== currentFrame) {
                        this.lastRenderedFrame = currentFrame;
                    }
                }
            }

            // 5. ...and the GPU frame's layer follows the canvas if the page
            // moved it without a draw (cartoon/paintgl.js, syncDirect). A no-op
            // unless this viewer owns a layer that is showing.
            const G = window.py2dmolCartoonGPU;
            if (G && typeof G.syncDirect === 'function') G.syncDirect(this);
        },
    },
});
}());
