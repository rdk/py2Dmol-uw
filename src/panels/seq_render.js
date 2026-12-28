// ============================================================================
// src/panels/seq_render.js
// ------------------------
// AI Context: SEQUENCE STRIP CANVAS RENDERING HELPERS
// Split out of src/panels/seq.js via the _h host-bridge factory.
// ============================================================================
const _py2dmolSeqRender = (function () {
'use strict';
return function (_h) {
const {
    ALL_POSITIONS,
    FLASH_MS,
    SCROLLBAR_PADDING,
    SCROLLBAR_THUMB_COLOR,
    SCROLLBAR_THUMB_COLOR_NO_SCROLL,
    SCROLLBAR_TRACK_COLOR,
    SCROLLBAR_WIDTH,
    cellsOfChain,
    chainPositionSet,
    drawFlash,
    flashLevel,
    flashStarted,
    getLocalPreview,
    scheduleRender,
} = _h;

function drawChainLabelOnCanvas(ctx, chainId, x, y, width, height, isSelected, chainColor, charHeight) {
    // Draw background
    let bgColor;
    let textColor;

    if (isSelected) {
        bgColor = `rgb(${chainColor.r}, ${chainColor.g}, ${chainColor.b})`;
        // Calculate contrast color
        const luminance = (0.299 * chainColor.r + 0.587 * chainColor.g + 0.114 * chainColor.b) / 255;
        textColor = luminance > 0.5 ? '#000000' : '#ffffff';
    } else {
        // Dim unselected chains
        const dimmed = {
            r: Math.round(chainColor.r * 0.3 + 255 * 0.7),
            g: Math.round(chainColor.g * 0.3 + 255 * 0.7),
            b: Math.round(chainColor.b * 0.3 + 255 * 0.7)
        };
        bgColor = `rgb(${dimmed.r}, ${dimmed.g}, ${dimmed.b})`;
        textColor = '#000000';
    }

    ctx.fillStyle = bgColor;
    ctx.fillRect(x, y, width, height);

    // Draw text
    ctx.fillStyle = textColor;
    ctx.font = '12px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(chainId, x + width / 2, y + height / 2);

    // Draw border if selected
    if (isSelected) {
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y + height);
        ctx.lineTo(x + width, y + height);
        ctx.stroke();
    }
}

function drawResidueCharOnCanvas(ctx, letter, x, y, width, height, color, isSelected, dimFactor) {
    // Apply dimming if not selected
    let r = color.r;
    let g = color.g;
    let b = color.b;

    if (!isSelected) {
        r = Math.round(r * dimFactor + 255 * (1 - dimFactor));
        g = Math.round(g * dimFactor + 255 * (1 - dimFactor));
        b = Math.round(b * dimFactor + 255 * (1 - dimFactor));
    }

    // Draw background
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.fillRect(x, y, width, height);

    // Draw text
    ctx.fillStyle = '#000000';
    ctx.font = '12px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, x + width / 2, y + height / 2);

    // Draw border if selected
    if (isSelected) {
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y + height);
        ctx.lineTo(x + width, y + height);
        ctx.stroke();
    }
}

function drawLigandTokenOnCanvas(ctx, ligandName, x, y, width, height, color, isSelected, dimFactor) {
    // Apply dimming if not selected
    let r = color.r;
    let g = color.g;
    let b = color.b;

    if (!isSelected) {
        r = Math.round(r * dimFactor + 255 * (1 - dimFactor));
        g = Math.round(g * dimFactor + 255 * (1 - dimFactor));
        b = Math.round(b * dimFactor + 255 * (1 - dimFactor));
    }

    // Draw background
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.fillRect(x, y, width, height);

    // Draw text (smaller font, truncated to fit in 2 char widths)
    ctx.fillStyle = '#000000';
    ctx.font = '9px monospace'; // Smaller font for ligand name
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Truncate ligand name to fit in 2 character widths (approximately 20px)
    const maxLength = 8; // Approximate max chars that fit in 2 char widths with smaller font
    const displayName = ligandName.length > maxLength ? ligandName.substring(0, maxLength - 1) + '…' : ligandName;
    ctx.fillText(displayName, x + width / 2, y + height / 2);

    // Draw border if selected
    if (isSelected) {
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y + height);
        ctx.lineTo(x + width, y + height);
        ctx.stroke();
    }
}

function drawScrollbars(ctx, canvasWidth, canvasHeight, scrollableAreaHeight, fullContentHeight) {
    if (!_h.sequenceCanvasData) return;

    // Vertical scrollbar dimensions
    const maxScrollTop = Math.max(0, fullContentHeight - scrollableAreaHeight);
    const scrollRatio = maxScrollTop > 0 ? _h.scrollTop / maxScrollTop : 0;
    const thumbHeight = Math.max(20, (scrollableAreaHeight / fullContentHeight) * scrollableAreaHeight);
    const thumbY = scrollRatio * (scrollableAreaHeight - thumbHeight);
    const vScrollbarX = canvasWidth - SCROLLBAR_WIDTH;

    // Draw vertical scrollbar track
    ctx.fillStyle = SCROLLBAR_TRACK_COLOR;
    ctx.fillRect(vScrollbarX, 0, SCROLLBAR_WIDTH, scrollableAreaHeight);

    // Draw vertical scrollbar thumb
    if (maxScrollTop > 0) {
        ctx.fillStyle = SCROLLBAR_THUMB_COLOR;
        ctx.fillRect(vScrollbarX + SCROLLBAR_PADDING, thumbY,
            SCROLLBAR_WIDTH - SCROLLBAR_PADDING * 2, thumbHeight);
    } else {
        // No scrolling needed - show disabled thumb
        ctx.fillStyle = SCROLLBAR_THUMB_COLOR_NO_SCROLL;
        ctx.fillRect(vScrollbarX + SCROLLBAR_PADDING, 0,
            SCROLLBAR_WIDTH - SCROLLBAR_PADDING * 2, scrollableAreaHeight);
    }
}

function renderSequenceCanvas() {
    if (!_h.sequenceCanvasData) return;

    // ...one section's rows are not what this draws: it walks the layout,
    // which carries every section's cells with the object each belongs to.
    const { canvas, ctx, allResidueData, layout } = _h.sequenceCanvasData;
    const renderer = _h.callbacks.getRenderer ? _h.callbacks.getRenderer() : null;
    if (!renderer) return;

    // Calculate logical dimensions (accounting for DPI multiplier)
    const targetDPI = 200;
    const standardDPI = 96;
    const dpiMultiplier = targetDPI / standardDPI;
    const logicalWidth = canvas.width / dpiMultiplier;
    const logicalHeight = canvas.height / dpiMultiplier;

    // Calculate scrollable area
    const fullContentHeight = layout.fullContentHeight || logicalHeight;
    const scrollableAreaHeight = logicalHeight; // Scrollbar is on the right side, not adding to height
    const maxScrollTop = Math.max(0, fullContentHeight - scrollableAreaHeight);

    // Clamp scrollTop to valid range
    _h.scrollTop = Math.max(0, Math.min(maxScrollTop, _h.scrollTop));

    // Clear canvas
    ctx.clearRect(0, 0, logicalWidth, logicalHeight);

    // Get selection state - use visibilityModel directly to avoid expensive getVisibility() copy
    const visibilityModel = renderer.visibilityModel;
    const previewSelectionSet = getLocalPreview();

    // The drag preview describes a SELECTION, not a visibility change, so it
    // must not feed the dim/undim path - letting it through made the
    // structure appear to vanish while dragging out a region to recolour.
    // It is drawn as the selection outline instead.
    const stylePreview = previewSelectionSet;
    const visibilityPreview = null;

    // Determine visible positions - avoid unnecessary Set copies
    let visiblePositions;
    if (visibilityPreview && visibilityPreview.size > 0) {
        // Use preview selection directly (already a Set, no need to copy)
        visiblePositions = visibilityPreview;
    } else {
        if (visibilityModel && visibilityModel.positions && visibilityModel.positions.size > 0) {
            // Use visibilityModel directly (no copy needed for read-only access)
            visiblePositions = visibilityModel.positions;
        } else if (renderer.visiblePositions === null) {
            // 🔴 EVERY POSITION, WITHOUT BUILDING A SET OF THEM. `null` means
            // "all", and materialising that cost one Set insert per position
            // EVERY FRAME - 511,631 of them on 7Y7A, allocated and thrown away
            // again on each scroll step. That is what made the sequence strip
            // slow to scroll on a large structure, and it is the ordinary case
            // rather than a corner: nothing hidden is what a viewer starts in.
            // The two readers below only ever ask `.has`.
            visiblePositions = ALL_POSITIONS;
        } else if (renderer.visiblePositions && renderer.visiblePositions.size > 0) {
            // Use visiblePositions directly (no copy needed for read-only access)
            visiblePositions = renderer.visiblePositions;
        } else {
            visiblePositions = new Set();
        }
    }

    const dimFactor = 0.3; // Same as PAE plot

    // Draw chain labels (with virtual scrolling)
    // THE OBJECT HEADINGS, one before each section - only present when
    // more than one object is on screen (see buildSequenceView).
    if (layout.objectLabelPositions && layout.objectLabelPositions.length) {
        ctx.save();
        ctx.font = `600 ${Math.round(layout.charHeight * 0.8)}px monospace`;
        ctx.textBaseline = 'middle';
        // ...and LEFT, explicitly. Every text setting is inherited from
        // whatever drew last, and the residue pass leaves it centred - so
        // the heading was centred on its own left edge and the name came
        // out with its first characters off the canvas: "1BBH" as "3BH".
        ctx.textAlign = 'left';
        for (const lab of layout.objectLabelPositions) {
            const yOffset = lab.y - _h.scrollTop;
            if (yOffset + lab.height < 0 || yOffset > scrollableAreaHeight) continue;
            // THE ONE BEING EDITED IS MARKED. Copy, Delete, the side-chain
            // toggles and the PAE map all act on one object, and with two
            // sections on screen there is otherwise nothing to say which -
            // clicking in a section is what changes it.
            const edited = lab.object === renderer.currentObjectName;
            ctx.fillStyle = edited ? '#3b82f6' : '#9ca3af';
            ctx.fillText(lab.object, lab.x, yOffset + lab.height / 2);
            // a hairline across the rest of the row, so the sections read
            // as sections rather than as a stray word
            const textW = ctx.measureText(lab.object).width;
            ctx.strokeStyle = edited ? '#bfdbfe' : '#e5e7eb';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(lab.x + textW + 6, Math.round(yOffset + lab.height / 2) + 0.5);
            ctx.lineTo(lab.x + lab.width, Math.round(yOffset + lab.height / 2) + 0.5);
            ctx.stroke();
        }
        ctx.restore();
    }

    if (layout.chainLabelPositions) {
        // Chain labels show VISIBILITY, and only visibility. A drag preview
        // describes the pending SELECTION now, so it must not touch these -
        // this block used to rewrite chainSelection from the preview and
        // force 'explicit', which made every chain outside the drag render
        // as unselected. Dragging one chain appeared to fade all the others.
        // The pending selection is shown by the yellow box instead.
        const chainSelection = visibilityModel?.chains;
        const visibilityMode = visibilityModel?.visibilityMode;

        // Only render chains that are visible in the current scroll position
        for (const chainPos of layout.chainLabelPositions) {
            const yOffset = chainPos.y - _h.scrollTop;

            // Skip if chain is outside visible area
            if (yOffset + chainPos.height < 0 || yOffset > scrollableAreaHeight) {
                continue;
            }

            const chainId = chainPos.chainId;
            // ...by (object, chain): chain A of one object is not chain A
            // of the other, and a bare id lit both labels
            const chainKey = renderer.chainKeyFor
                ? renderer.chainKeyFor(chainId, chainPos.object) : chainId;
            const isSelected = chainSelection?.has(chainKey) ||
                (visibilityMode === 'default' && (!chainSelection || chainSelection.size === 0));
            // If the WHOLE chain carries the same explicit colour, the label
            // shows that instead of the chain palette entry - otherwise
            // recolouring a chain left its label advertising a colour the
            // structure no longer uses.
            let chainColor = renderer?.getChainColorForChainId?.(chainId,
                chainPos.object || renderer.currentObjectName)
                || { r: 128, g: 128, b: 128 };
            if (renderer?.getColorOverride) {
                // THIS chain of THIS object, in the renderer's indices.
                // Walked over the current object's frame with raw indices,
                // a second object's label asked about the first object's
                // residues - and about the wrong ones at that.
                const own = cellsOfChain(layout, chainId, chainPos.object);
                let uniform = null;
                let all = own.length > 0;
                for (let k = 0; k < own.length && all; k++) {
                    const ov = renderer.getColorOverride(own[k]);
                    if (!ov) { all = false; break; }
                    if (uniform === null) uniform = ov;
                    else if (ov.r !== uniform.r || ov.g !== uniform.g
                        || ov.b !== uniform.b) { all = false; }
                }
                if (all && uniform) chainColor = uniform;
            }

            drawChainLabelOnCanvas(
                ctx,
                chainId,
                chainPos.x,
                yOffset,
                chainPos.width,
                chainPos.height,
                isSelected,
                chainColor,
                layout.charHeight
            );
        }
    }

    // 🔴 THE VISIBLE WINDOW IS A SLICE, AND IT IS FOUND BY BISECTION. The two
    // loops below each walked EVERY cell to skip the ones off screen -
    // "virtual scrolling" that still pays for the whole document on every
    // frame. On 7Y7A that is 309,416 cells for the few hundred on screen, and
    // it measured 70 ms of a 91 ms scroll step. `residuePositions` is built
    // row by row so its `y` only ever increases (checked: 0 out of order in
    // those 309,416), which makes the rows on screen contiguous.
    //
    // The per-cell guards below STAY. This only decides where to start and
    // when to stop; cells sharing a row have the same y and differing
    // heights, so the exact answer is still the one each cell gives.
    const RP = layout.residuePositions || [];
    let visFrom = 0;
    {
        let lo = 0, hi = RP.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            const p = RP[mid];
            if (p.y + (p.height || 0) < _h.scrollTop) lo = mid + 1; else hi = mid;
        }
        visFrom = Math.max(0, lo - 2);      // a row's worth of slack
    }
    const pastBottom = (p) => (p.y - _h.scrollTop) > scrollableAreaHeight;
    // Draw position characters and ligand tokens (with virtual scrolling)
    if (layout.residuePositions && allResidueData) {
        // Get renderer's getAtomColor function for dynamic color computation
        const hasGetAtomColor = renderer?.getAtomColor;
        // Cache effective color mode to avoid redundant lookups in the loop
        const effectiveColorMode = renderer?._getEffectiveColorMode?.() || 'auto';
        const flashNow = performance.now();
        // expired ones go here, not when drawn: a cell scrolled out of view is never drawn
        for (const [key, at] of flashStarted) if (flashNow - at >= FLASH_MS) flashStarted.delete(key);

        for (let ri = visFrom; ri < RP.length; ri++) {
            const pos = RP[ri];
            if (pastBottom(pos)) break;
            const yOffset = pos.y - _h.scrollTop;

            // Skip if residue is outside visible area
            if (yOffset + pos.height < 0 || yOffset > scrollableAreaHeight) {
                continue;
            }

            const residueData = pos.residueData;
            if (!residueData) continue;

            // Compute color dynamically based on current renderer state
            let color = { r: 128, g: 128, b: 128 }; // Default fallback grey

            if (residueData.positionIndex === -1) {
                // Gap markers (missing positions) use stored light grey color
                color = residueData.color || { r: 240, g: 240, b: 240 };
            } else if (residueData.isLigandToken && residueData.positionIndices && residueData.positionIndices.length > 0) {
                // For ligand tokens, use first position's color
                const firstPositionIndex = residueData.positionIndices[0];
                if (hasGetAtomColor && !Number.isNaN(firstPositionIndex) && firstPositionIndex >= 0) {
                    color = renderer.getAtomColor(firstPositionIndex, effectiveColorMode);
                }
            } else if (residueData.positionIndex >= 0) {
                // For regular positions, use position's color
                if (hasGetAtomColor && !Number.isNaN(residueData.positionIndex)) {
                    color = renderer.getAtomColor(residueData.positionIndex, effectiveColorMode);
                }
            }

            // Check if this is a ligand token (has positionIndices array)
            if (residueData.isLigandToken && residueData.positionIndices) {
                // For ligand tokens, check if any position in the ligand is selected
                const isSelected = residueData.positionIndices.some(positionIndex => visiblePositions.has(positionIndex));

                drawLigandTokenOnCanvas(
                    ctx,
                    residueData.ligandName || 'LIG',
                    pos.x,
                    yOffset,
                    pos.width,
                    pos.height,
                    color,
                    isSelected,
                    dimFactor
                );
            } else if (residueData.positionIndex === -1) {
                // Gap marker (missing positions) - always draw as "-"
                drawResidueCharOnCanvas(
                    ctx,
                    '-', // Always use "-" for gaps
                    pos.x,
                    yOffset,
                    pos.width,
                    pos.height,
                    color,
                    false, // Gaps are never selected
                    dimFactor
                );
            } else if (residueData.positionIndex >= 0) {
                // Regular position character
                const isSelected = visiblePositions.has(residueData.positionIndex);

                drawResidueCharOnCanvas(
                    ctx,
                    residueData.letter,
                    pos.x,
                    yOffset,
                    pos.width,
                    pos.height,
                    color,
                    isSelected,
                    dimFactor
                );
                const level = flashStarted.size ? flashLevel(residueData, flashNow) : 0;
                if (level > 0) {
                    drawFlash(ctx, residueData.letter, pos.x, yOffset, pos.width, pos.height, level);
                }
            }
        }
        // ...and while anything is still lit, the next frame of the fade
        if (flashStarted.size) scheduleRender();

        // STYLE TARGET OUTLINE. Drawn as a box around each contiguous run
        // rather than per residue, so a targeted stretch reads as one
        // region. Deliberately a different visual vocabulary from the
        // dim/undim used for visibility - a style target and a visibility
        // selection must never look alike.
        // during a drag the outline tracks the pending range, so the box
        // follows the cursor instead of only appearing on release
        const target = (stylePreview && stylePreview.size) ? stylePreview
            : renderer?.residueSelection;
        if (target && target.size) {
            const rects = new Map();
            for (let ri = visFrom; ri < RP.length; ri++) {
                const pos = RP[ri];
                if (pastBottom(pos)) break;
                const rd = pos.residueData;
                if (!rd) continue;
                // A LIGAND TOKEN is one cell standing for several atoms, so
                // it carries positionIndices (plural) and no positionIndex -
                // keying only off the singular skipped ligands entirely and
                // a selected ligand got no box.
                const idxs = (rd.isLigandToken && rd.positionIndices
                    && rd.positionIndices.length)
                    ? rd.positionIndices
                    : (rd.positionIndex >= 0 ? [rd.positionIndex] : []);
                if (!idxs.some((i) => target.has(i))) continue;
                const yOffset = pos.y - _h.scrollTop;
                if (yOffset + pos.height < 0 || yOffset > scrollableAreaHeight) continue;
                // keyed by the token's FIRST index so run adjacency still
                // works against neighbouring residues
                rects.set(idxs[0], { x: pos.x, y: yOffset, w: pos.width, h: pos.height });
            }
            if (rects.size) {
                // Collect the run edges once, then stroke them TWICE: a dark
                // casing first, the yellow on top. The strip is rainbow /
                // chain coloured, so a plain yellow line disappears wherever
                // it crosses a yellow-green residue; the casing makes the box
                // read against any residue colour underneath.
                const edges = [];
                for (const [idx, r] of rects) {
                    // An edge is drawn only where the run actually ends.
                    // Adjacency is decided GEOMETRICALLY as well as by
                    // index, so a run that wraps to the next line is closed
                    // off at both ends instead of drawing a stray edge
                    // across the strip.
                    const prev = rects.get(idx - 1);
                    const next = rects.get(idx + 1);
                    const joinsPrev = prev && prev.y === r.y
                        && Math.abs(prev.x + prev.w - r.x) < 0.5;
                    const joinsNext = next && next.y === r.y
                        && Math.abs(r.x + r.w - next.x) < 0.5;
                    const x0 = r.x + 0.5, y0 = r.y + 0.5;
                    const x1 = r.x + r.w - 0.5, y1 = r.y + r.h - 0.5;
                    edges.push([x0, y0, x1, y0]);            // top
                    edges.push([x0, y1, x1, y1]);            // bottom
                    if (!joinsPrev) edges.push([x0, y0, x0, y1]);
                    if (!joinsNext) edges.push([x1, y0, x1, y1]);
                }
                ctx.save();
                ctx.lineCap = 'square';
                const strokeEdges = (style, width) => {
                    ctx.strokeStyle = style;
                    ctx.lineWidth = width;
                    ctx.beginPath();
                    for (const [ax, ay, bx, by] of edges) {
                        ctx.moveTo(ax, ay);
                        ctx.lineTo(bx, by);
                    }
                    ctx.stroke();
                };
                strokeEdges('rgba(17, 24, 39, 0.85)', 4);
                strokeEdges('#ffd400', 2);
                ctx.restore();
            }
        }

        // CHAIN LABELS get the same box when the whole chain is selected.
        // In chain mode the strip shows labels rather than residues, so
        // without this a chain click selected the chain and nothing on
        // screen said so.
        if (target && target.size && layout.chainLabelPositions) {
            // PER (OBJECT, CHAIN): two objects both have a chain A, and
            // counting them together lit the wrong label. Every cell the
            // layout drew already knows its object and carries the
            // renderer's index, so the tally is taken from the layout
            // rather than from any one object's frame.
            const total = new Map();
            const picked = new Map();
            const keyOf = (o, c) => (o || '') + '\u0000' + c;
            // CHAIN MODE HAS NO CELLS TO COUNT. The tally below walks the cells
            // the layout drew, and in chain mode it drew none - only labels -
            // so every chain came out with a total of zero and no label was
            // ever boxed. Selecting a chain lit the structure and left the
            // strip blank, which reads as the click not working at all.
            if (!(layout.residuePositions || []).length) {
                for (const cp of layout.chainLabelPositions) {
                    const set = chainPositionSet(renderer, layout, cp.chainId, cp.object);
                    if (!set.size) continue;
                    const k = keyOf(cp.object, cp.chainId);
                    total.set(k, set.size);
                    let hit = 0;
                    for (const i of set) if (target.has(i)) hit++;
                    if (hit) picked.set(k, hit);
                }
            }
            for (const rp of (layout.residuePositions || [])) {
                const rd = rp.residueData;
                if (!rd) continue;
                const ids = rd.positionIndices
                    || (rd.positionIndex >= 0 ? [rd.positionIndex] : []);
                if (!ids.length) continue;
                const k = keyOf(rd.object, rd.chain);
                total.set(k, (total.get(k) || 0) + ids.length);
                let hit = 0;
                for (const i of ids) if (target.has(i)) hit++;
                if (hit) picked.set(k, (picked.get(k) || 0) + hit);
            }
            {
                const boxes = layout.chainLabelPositions.filter((cp) => {
                    const k = keyOf(cp.object, cp.chainId);
                    const t = total.get(k) || 0;
                    return t > 0 && picked.get(k) === t;
                });
                if (boxes.length) {
                    ctx.save();
                    ctx.lineCap = 'square';
                    const strokeBoxes = (style, width) => {
                        ctx.strokeStyle = style;
                        ctx.lineWidth = width;
                        ctx.beginPath();
                        for (const cp of boxes) {
                            const y = cp.y - _h.scrollTop;
                            if (y + cp.height < 0 || y > scrollableAreaHeight) continue;
                            ctx.rect(cp.x + 0.5, y + 0.5, cp.width - 1, cp.height - 1);
                        }
                        ctx.stroke();
                    };
                    strokeBoxes('rgba(17, 24, 39, 0.85)', 4);
                    strokeBoxes('#ffd400', 2);
                    ctx.restore();
                }
            }
        }
    }

    // Draw scrollbar
    drawScrollbars(ctx, logicalWidth, logicalHeight, scrollableAreaHeight, fullContentHeight);

    // Draw hover highlight if needed (will be handled in event handlers)
}

return {
    drawChainLabelOnCanvas,
    drawResidueCharOnCanvas,
    drawLigandTokenOnCanvas,
    drawScrollbars,
    renderSequenceCanvas,
};
};
})();
