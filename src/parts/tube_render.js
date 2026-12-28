// ============================================================================
// src/parts/tube_render.js
// ------------------------
// AI Context: TUBE SEGMENT PAINTER (a part of Pseudo3DRenderer)
// _tubePluginPrims and _paintTubeSegments.
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'tube_render',
    proto: {
        /**
         * The tube style, painted: every visible segment, its outline and its
         * shadow, in one pass over visibleOrder.
         *
         * TWO HUNDRED AND THIRTY LINES OUT OF _drawFrame, which is the biggest
         * single thing in this file after the cartoon. It takes a FRAME STATE
         * rather than nineteen arguments, the same shape cartoon/geom.js hands
         * its own painter - free_vars counted twenty-four names this range
         * closes over, and five of those are plain this.* aliases it can read
         * back itself.
         *
         * @param {object} S - everything _drawFrame computed for this frame
         */
        /* A PLUGIN'S GEOMETRY FOR THE 2D TUBE: the prims parts/plugins.js builds
         * for the cartoon, projected with this style's own arithmetic (the same
         * as projectPosition's), sorted far to near. null when there are none,
         * which is every viewer without a plugin.
         */
        _tubePluginPrims(ctx, displayWidth, displayHeight, object, scale) {
            const P = (typeof window !== 'undefined') ? window.py2dmolPlugins : null;
            if (!P || !P.collect) return null;
            const vs = this.viewerState;
            const persp = isPerspective(vs);
            const fl = vs.focalLength;
            const cx = displayWidth / 2;
            const cy = displayHeight / 2;
            const project = (x, y, z) => {
                if (persp) {
                    const dz = fl - z;
                    if (dz <= 0.1) return null;
                    const pe = fl / dz;
                    return [cx + x * scale * pe, cy - y * scale * pe, z, pe];
                }
                return [cx + x * scale, cy - y * scale, z, 1];
            };
            const prims = [];
            P.collect({ renderer: this, object, prims, project, scale, persp, fl, ctx,
                displayWidth, displayHeight });
            if (!prims.length) return null;
            prims.sort((a, b) => a.z - b.z);
            return prims;
        },

        _paintTubeSegments(S) {
            const { ctx, colors, segments, segData, visibleOrder, numRendered,
                    shadows, tints, zValues, displayWidth, displayHeight, isPerspective,
                    clipCull, pxScale, baseLineWidthPixels, outlineWidthPx,
                    renderShadows, SELECTION_INK_EXTRA, pluginPrims, overlays } = S;
            // ...and the five read straight off the instance
            const currentScreenFrameId = this.screenFrameId;
            // ...written by _markOuterEndpoints, which took its own alias with
            // it when it was lifted out - so this reads the instance, like the
            // rest of the frame's scratch arrays.
            const segmentEndpointFlags = this.segmentEndpointFlags;
            const rotated = this.rotatedCoords;
            const screenValid = this.screenValid;
            const screenX = this.screenX;
            const screenY = this.screenY;

        // OPTIMIZED DRAWING LOOP - Reduced property changes and string ops
        // ====================================================================
        // Track last canvas properties to avoid redundant changes
        let lastStrokeStyle = null;
        let lastLineWidth = null;
        let lastLineCap = null;

        const setCanvasProps = (strokeStyle, lineWidth, lineCap) => {
            if (strokeStyle !== lastStrokeStyle) {
                ctx.strokeStyle = strokeStyle;
                lastStrokeStyle = strokeStyle;
            }
            if (lineWidth !== lastLineWidth) {
                ctx.lineWidth = lineWidth;
                lastLineWidth = lineWidth;
            }
            if (lineCap !== lastLineCap) {
                ctx.lineCap = lineCap;
                lastLineCap = lineCap;
            }
        };

        // THE GPU TUBE FRAME WAS OFFERED THIS FRAME AND DECLINED IT.
        //
        // It used to be offered here instead, which meant a frame the GPU
        // did take had still paid for the depth sort, the cap flags and the
        // projection above - 36 ms of a 60 ms frame on 4UG0, all of it
        // discarded. The offer now happens before any of that
        // (_tubeGPUFrame), so reaching this line means WebGL2 is absent,
        // the context is lost, or this is an export - and the stroking loop
        // below is the answer, unchanged.

        // A PLUGIN'S PIECE, painted where the depth order puts it: before the
        // first segment nearer than it. The same marks the segments make - a
        // round stroke on a darker rim, a disc - with the rim only where the
        // plugin asked for ink; a triangle is filled flat, lit by its own
        // normal the way the cartoon's 2D painter lights a joint. It leaves the
        // canvas properties changed, so the cache above is forgotten.
        const pp = pluginPrims;
        let pi = 0;
        const rimOn = this.outlineMode !== 'none';
        const paintPlugin = (g) => {
            if (clipCull && !this.clipAccepts(g.z)) return;
            const c = g.c;
            const css = (k) => `rgb(${(c.r * k) | 0},${(c.g * k) | 0},${(c.b * k) | 0})`;
            if (g.kind === 'line') {
                ctx.lineCap = 'round';
                if (!g.noInk && rimOn) {
                    ctx.strokeStyle = css(0.7);
                    ctx.lineWidth = g.w + outlineWidthPx;
                    ctx.beginPath(); ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2); ctx.stroke();
                }
                ctx.strokeStyle = css(1);
                ctx.lineWidth = g.w;
                ctx.beginPath(); ctx.moveTo(g.x1, g.y1); ctx.lineTo(g.x2, g.y2); ctx.stroke();
            } else if (g.kind === 'dot') {
                if (!g.noInk && rimOn) {
                    ctx.fillStyle = css(0.7);
                    ctx.beginPath(); ctx.arc(g.x1, g.y1, g.r + outlineWidthPx / 2, 0, Math.PI * 2); ctx.fill();
                }
                ctx.fillStyle = css(1);
                ctx.beginPath(); ctx.arc(g.x1, g.y1, g.r, 0, Math.PI * 2); ctx.fill();
            } else if (g.kind === 'joint' && g.q && g.q.length >= 3) {
                const f = css(0.72 + 0.28 * Math.max(0, g.nl || 0));
                ctx.fillStyle = f;
                // a hairline of the fill's own colour closes the antialiased
                // seam between two triangles of one surface
                ctx.strokeStyle = f;
                ctx.lineWidth = 0.75;
                ctx.lineJoin = 'round';
                ctx.beginPath();
                ctx.moveTo(g.q[0][0], g.q[0][1]);
                for (let k = 1; k < g.q.length; k++) ctx.lineTo(g.q[k][0], g.q[k][1]);
                ctx.closePath(); ctx.fill(); ctx.stroke();
            }
            lastStrokeStyle = null; lastLineWidth = null; lastLineCap = null;
        };

        // Simplified loop - visibleOrder is already culled
        // Only iterate over visible segments - no need for visibility check inside loop
        const perspOn = isPerspective(this.viewerState);
        const focalLen = this.viewerState.focalLength;
        const outlineOn = this.outlineMode !== 'none';
        const fullOutlineOn = this.outlineMode === 'full';
        const ends = (typeof this._tubeEndpointColors === 'function')
            ? this._tubeEndpointColors(colors) : null;
        let lastFillStyle = null;
        for (let i = 0; i < numRendered; i++) {
            const idx = visibleOrder[i];
            if (pp) while (pi < pp.length && pp[pi].z <= zValues[idx]) {
                paintPlugin(pp[pi++]);
                lastFillStyle = null;
            }
            // ...except by the clip, which is applied here rather than to
            // the order, so that what it cuts is still projected
            if (clipCull && !this.clipAccepts(zValues[idx])) continue;

            const segInfo = segments[idx];
            // Projection (Use pre-computed SoA values)
            const idx1 = segInfo.idx1;
            const idx2 = segInfo.idx2;

            // If either endpoint is invalid (behind camera), skip segment
            if (screenValid[idx1] !== currentScreenFrameId || screenValid[idx2] !== currentScreenFrameId) {
                continue;
            }

            const x1 = screenX[idx1];
            const y1 = screenY[idx1];
            const x2 = screenX[idx2];
            const y2 = screenY[idx2];

            // Width Calculation: unified approach using helper (computed once for cull + draw)
            const s = segData[idx];
            const widthMultiplier = this._calculateSegmentWidthMultiplier(s, segInfo);
            let currentLineWidth = baseLineWidthPixels * widthMultiplier;

            // OFF-SCREEN CULL. "Visible" above means the user has not hidden
            // it; nothing until now asked whether it is actually on the
            // canvas. Zoomed in, most of a structure is outside the viewport
            // and every one of those segments was still being stroked for
            // the canvas to clip away. The margin covers the stroke's own
            // half-width plus its outline, so a segment whose centreline is
            // just outside still draws the part that reaches back in.
            {
                const m = (currentLineWidth + outlineWidthPx) * 0.5 + 2;
                if ((x1 < -m && x2 < -m)
                    || (x1 > displayWidth + m && x2 > displayWidth + m)
                    || (y1 < -m && y2 < -m)
                    || (y1 > displayHeight + m && y2 > displayHeight + m)) {
                    continue;
                }
            }

            if (perspOn) {
                // Apply perspective scaling to the segment width
                // Calculate the average perspective scale for this segment
                // based on the Z-coordinates of its endpoints
                const vec1 = rotated[idx1];
                const vec2 = rotated[idx2];
                const z1 = focalLen - vec1.z;
                const z2 = focalLen - vec2.z;
                if (z1 <= 0.1 || z2 <= 0.1) continue;

                // Average perspective scale for the segment
                const avgPerspectiveScale = (focalLen / z1 + focalLen / z2) * 0.5;

                // Apply perspective scale to the base width (which already includes widthMultiplier)
                currentLineWidth *= avgPerspectiveScale;
            }

            currentLineWidth = Math.max(0.5, currentLineWidth);

            // Color Calculation (split at midpoint when the two ends differ so
            // residue colours sit centred on their residue rather than late)
            const cObjA = (ends && ends.near[idx]) || colors[idx];
            const cObjB = (ends && ends.far[idx]) || cObjA;
            let rA = cObjA.r / 255;
            let gA = cObjA.g / 255;
            let bA = cObjA.b / 255;
            let rB = cObjB.r / 255;
            let gB = cObjB.g / 255;
            let bB = cObjB.b / 255;

            // Skip shadows/tints/depth for contact segments - keep them bright and flat
            if (segInfo.type !== 'C' && renderShadows) {
                const tintFactor = (0.50 * tints[idx]) / 3;
                const shadowFactor = (0.20 + 0.80 * shadows[idx]);
                rA = (rA + (1 - rA) * tintFactor) * shadowFactor;
                gA = (gA + (1 - gA) * tintFactor) * shadowFactor;
                bA = (bA + (1 - bA) * tintFactor) * shadowFactor;
                rB = (rB + (1 - rB) * tintFactor) * shadowFactor;
                gB = (gB + (1 - gB) * tintFactor) * shadowFactor;
                bB = (bB + (1 - bB) * tintFactor) * shadowFactor;
            }

            // --- 2. CONDITIONAL DRAWING ---
            const rA_int = rA * 255 | 0;
            const gA_int = gA * 255 | 0;
            const bA_int = bA * 255 | 0;
            const rB_int = rB * 255 | 0;
            const gB_int = gB * 255 | 0;
            const bB_int = bB * 255 | 0;
            const sameHalf = (idx1 === idx2)
                || (rA_int === rB_int && gA_int === gB_int && bA_int === bB_int);

            // Use rgb for opacity
            const color = `rgb(${rA_int},${gA_int},${bA_int})`;

            if (sameHalf) {
                if (outlineOn) {
                    // For gap filler (outline), also apply opacity
                    // Note: Gap filler is usually darker/lighter, here we just darken
                    const gapR = rA_int * 0.7 | 0;
                    const gapG = gA_int * 0.7 | 0;
                    const gapB = bA_int * 0.7 | 0;
                    const outlineCol = `rgb(${gapR},${gapG},${gapB})`;
                    const totalOutlineWidth = currentLineWidth + outlineWidthPx;

                    // For zero-length segments, draw single outline circle
                    if (idx1 === idx2) {
                        const outlineRadius = totalOutlineWidth * 0.5;
                        ctx.beginPath();
                        ctx.arc(x1, y1, outlineRadius, 0, Math.PI * 2);
                        if (outlineCol !== lastFillStyle) {
                            ctx.fillStyle = outlineCol;
                            lastFillStyle = outlineCol;
                        }
                        ctx.fill();
                    } else {
                        // Pass 1: Gap filler outline (butt caps)
                        ctx.beginPath();
                        ctx.moveTo(x1, y1);
                        ctx.lineTo(x2, y2);
                        setCanvasProps(outlineCol, totalOutlineWidth, 'butt');
                        ctx.stroke();

                        // Add rounded caps at outer endpoints if full outline mode
                        if (fullOutlineOn) {
                            const flags = segmentEndpointFlags[idx];
                            if (flags !== 0) {
                                const outlineRadius = totalOutlineWidth * 0.5;
                                if (outlineCol !== lastFillStyle) {
                                    ctx.fillStyle = outlineCol;
                                    lastFillStyle = outlineCol;
                                }
                                if ((flags & 1) !== 0) {
                                    ctx.beginPath();
                                    ctx.arc(x1, y1, outlineRadius, 0, Math.PI * 2);
                                    ctx.fill();
                                }
                                if ((flags & 2) !== 0) {
                                    ctx.beginPath();
                                    ctx.arc(x2, y2, outlineRadius, 0, Math.PI * 2);
                                    ctx.fill();
                                }
                            }
                        }
                    }
                }

                // --- MAIN DRAW (Always) ---
                // Pass 2: Main colored line (always round caps)
                // For zero-length segments, draw explicit circle instead of relying on stroke caps
                if (idx1 === idx2) {
                    const radius = currentLineWidth * 0.5;
                    ctx.beginPath();
                    ctx.arc(x1, y1, radius, 0, Math.PI * 2);
                    if (color !== lastFillStyle) {
                        ctx.fillStyle = color;
                        lastFillStyle = color;
                    }
                    ctx.fill();
                } else {
                    ctx.beginPath();
                    ctx.moveTo(x1, y1);
                    ctx.lineTo(x2, y2);
                    setCanvasProps(color, currentLineWidth, 'round');
                    ctx.stroke();
                }
            } else {
                const colorB = `rgb(${rB_int},${gB_int},${bB_int})`;
                const mx = (x1 + x2) * 0.5;
                const my = (y1 + y2) * 0.5;
                const segLenPx = Math.hypot(x2 - x1, y2 - y1);
                const ov = segLenPx > 1 ? 0.5 / segLenPx : 0;
                const nearIsA = rotated[idx1].z > rotated[idx2].z;
                const fx = nearIsA ? x2 : x1;
                const fy = nearIsA ? y2 : y1;
                const nx = nearIsA ? x1 : x2;
                const ny = nearIsA ? y1 : y2;
                const fCol = nearIsA ? colorB : color;
                const nCol = nearIsA ? color : colorB;
                const fOx = mx + (nx - mx) * (ov * 2);
                const fOy = my + (ny - my) * (ov * 2);

                if (outlineOn) {
                    const outlineColA = `rgb(${rA_int * 0.7 | 0},${gA_int * 0.7 | 0},${bA_int * 0.7 | 0})`;
                    const outlineColB = `rgb(${rB_int * 0.7 | 0},${gB_int * 0.7 | 0},${bB_int * 0.7 | 0})`;
                    const fOut = nearIsA ? outlineColB : outlineColA;
                    const nOut = nearIsA ? outlineColA : outlineColB;
                    const totalOutlineWidth = currentLineWidth + outlineWidthPx;

                    ctx.beginPath();
                    ctx.moveTo(fx, fy);
                    ctx.lineTo(fOx, fOy);
                    setCanvasProps(fOut, totalOutlineWidth, 'butt');
                    ctx.stroke();

                    ctx.beginPath();
                    ctx.moveTo(mx, my);
                    ctx.lineTo(nx, ny);
                    setCanvasProps(nOut, totalOutlineWidth, 'butt');
                    ctx.stroke();

                    if (fullOutlineOn) {
                        const flags = segmentEndpointFlags[idx];
                        if (flags !== 0) {
                            const outlineRadius = totalOutlineWidth * 0.5;
                            if ((flags & 1) !== 0) {
                                if (outlineColA !== lastFillStyle) {
                                    ctx.fillStyle = outlineColA;
                                    lastFillStyle = outlineColA;
                                }
                                ctx.beginPath();
                                ctx.arc(x1, y1, outlineRadius, 0, Math.PI * 2);
                                ctx.fill();
                            }
                            if ((flags & 2) !== 0) {
                                if (outlineColB !== lastFillStyle) {
                                    ctx.fillStyle = outlineColB;
                                    lastFillStyle = outlineColB;
                                }
                                ctx.beginPath();
                                ctx.arc(x2, y2, outlineRadius, 0, Math.PI * 2);
                                ctx.fill();
                            }
                        }
                    }
                }

                // Draw farther half first, then nearer half, with round caps only
                // at segment ends so the midpoint seam stays crisp at 0.5.
                const radius = currentLineWidth * 0.5;
                if (fCol !== lastFillStyle) {
                    ctx.fillStyle = fCol;
                    lastFillStyle = fCol;
                }
                ctx.beginPath();
                ctx.arc(fx, fy, radius, 0, Math.PI * 2);
                ctx.fill();
                ctx.beginPath();
                ctx.moveTo(fx, fy);
                ctx.lineTo(fOx, fOy);
                setCanvasProps(fCol, currentLineWidth, 'butt');
                ctx.stroke();

                if (nCol !== lastFillStyle) {
                    ctx.fillStyle = nCol;
                    lastFillStyle = nCol;
                }
                ctx.beginPath();
                ctx.arc(nx, ny, radius, 0, Math.PI * 2);
                ctx.fill();
                ctx.beginPath();
                ctx.moveTo(mx, my);
                ctx.lineTo(nx, ny);
                setCanvasProps(nCol, currentLineWidth, 'butt');
                ctx.stroke();
            }
        }

        // ...and the plugin pieces nearer than every segment
        if (pp) while (pi < pp.length) paintPlugin(pp[pi++]);

        // ====================================================================
        // END OF REFACTORED LOOP
        // ====================================================================

        // ====================================================================
        // STORE POSITION SCREEN POSITIONS for fast highlight drawing
        // ====================================================================
        // Removed redundant position loop
        // Screen positions are already computed in SoA arrays (screenX, screenY, screenRadius)
        // during the projection phase above.
        // The sequence viewer will access these arrays directly.

        // A real frame supersedes any snapshot taken from an older one.
        this._invalidateSelectionPreview();
        // over the finished drawing, so it is never occluded
        if (overlays) this._paintOverlays(ctx, this._exportPxScale || 1, true);
        },
    },
});
}());
