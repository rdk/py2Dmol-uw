// ============================================================================
// src/panels/msa_render.js
// ------------------------
// AI Context: PURE MSA GLYPH, CANVAS, LAYOUT & LABEL DRAWING HELPERS
// Split out of src/panels/msa.js; shares internal classic-script binding
// _py2dmolMsaRender without adding any window.* global.
// ============================================================================
const _py2dmolMsaRender = (function () {
    'use strict';
    const { AMINO_ACIDS_ORDERED } = _py2dmolMsaData;

    const LETTER_BASE_FONT = 'bold 100px monospace'; // big base for precise metrics

    const glyphMetricsCache = new Map();

    function getGlyphMetrics(ctx, ch) {
        const key = ch;
        if (glyphMetricsCache.has(key)) return glyphMetricsCache.get(key);
        ctx.save();
        ctx.font = LETTER_BASE_FONT;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        const m = ctx.measureText(ch);
        ctx.restore();
        const left = m.actualBoundingBoxLeft ?? 0;
        const right = m.actualBoundingBoxRight ?? (m.width ?? 100);
        const ascent = m.actualBoundingBoxAscent ?? 80;
        const desc = m.actualBoundingBoxDescent ?? 20;

        // Special handling for Q: its tail can extend beyond normal bounds
        // Use measured width for Q to get more accurate bounds
        let glyphWidth = (left + right) || (m.width || 100);
        if (ch === 'Q' || ch === 'q') {
            // For Q, use the measured width which better captures the full glyph
            glyphWidth = m.width || 100;
        }

        const metrics = {
            left,
            width: glyphWidth || 1,
            ascent,
            descent: desc,
            height: (ascent + desc) || 1
        };
        glyphMetricsCache.set(key, metrics);
        return metrics;
    }

    function drawScaledLetter(ctx, ch, x, yBottom, w, h, color, clipRect) {
        if (h <= 0 || w <= 0) return;
        const g = getGlyphMetrics(ctx, ch);
        const sx = w / g.width;
        const sy = h / g.height;

        // Adjust vertical position upward for all letters to keep descenders visible
        // This ensures letters with parts extending below baseline (Q, S, G, etc.) stay within bounds
        const yOffset = g.descent * sy * 1.0; // Move up by 100% of descent (full descent amount)

        ctx.save();
        // Apply clipRect if provided
        if (clipRect) {
            ctx.beginPath();
            ctx.rect(clipRect.x, clipRect.y, clipRect.w, clipRect.h);
            ctx.clip();
        }
        ctx.translate(x + g.left * sx, yBottom - yOffset);
        ctx.scale(sx, sy);
        ctx.fillStyle = color;
        ctx.font = LETTER_BASE_FONT;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(ch, 0, 0);
        ctx.restore();
    }

    const SEQUENCE_ROW_HEIGHT = 20;

    const CHAR_WIDTH = 20;

    const NAME_COLUMN_WIDTH = 200;

    const Y_AXIS_WIDTH = 40; // For Logo mode Y-axis

    const TICK_ROW_HEIGHT = 15;

    const TICK_INTERVAL = 10;

    const TARGET_DPI = 200;

    const STANDARD_DPI = 96;

    const DPI_MULTIPLIER = TARGET_DPI / STANDARD_DPI;

    const SCROLLBAR_WIDTH = 15;

    const SCROLLBAR_PADDING = 2;

    const SCROLLBAR_TRACK_COLOR = '#f0f0f0';

    const SCROLLBAR_THUMB_COLOR = '#b0b0b0';

    const SCROLLBAR_THUMB_COLOR_NO_SCROLL = '#d0d0d0';

    const MIN_CANVAS_WIDTH = 948;

    const DEFAULT_COVERAGE_HEIGHT = 420;

    function clearCanvas(ctx, width, height) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
    }

    function getCanvasPositionFromMouse(e, canvas) {
        const rect = canvas.getBoundingClientRect();
        const clientX = e.clientX !== undefined ? e.clientX : (e.touches && e.touches[0] ? e.touches[0].clientX : e.changedTouches[0].clientX);
        const clientY = e.clientY !== undefined ? e.clientY : (e.touches && e.touches[0] ? e.touches[0].clientY : e.changedTouches[0].clientY);

        const displayX = clientX - rect.left;
        const displayY = clientY - rect.top;

        const scaleX = (canvas.width / DPI_MULTIPLIER) / rect.width;
        const scaleY = (canvas.height / DPI_MULTIPLIER) / rect.height;

        return { x: displayX * scaleX, y: displayY * scaleY };
    }

    function truncateSequenceName(name, maxLength = 32) {
        if (!name) return '';
        if (name.length <= maxLength) return name;
        return name.substring(0, maxLength - 3) + '...';
    }

    function getCharWidthForMode(mode) {
        if (mode === 'msa') {
            return CHAR_WIDTH / 2; // Half-width for MSA mode
        }
        return CHAR_WIDTH; // Full width for logo/PSSM
    }

    function getContainerDimensions() {
        const canvasContainer = document.querySelector('.msa-canvas');

        // If canvas container exists, use its dimensions
        if (canvasContainer) {
            const cr = canvasContainer.getBoundingClientRect();
            const padding = 12; // var(--container-padding)
            const width = Math.max(1, Math.floor(cr.width - (padding * 2)) || MIN_CANVAS_WIDTH);
            const height = Math.max(1, Math.floor(cr.height - (padding * 2)) || 420);
            return { width, height };
        }

        // Fallback: default dimensions
        return { width: MIN_CANVAS_WIDTH, height: 420 };
    }

    function getMSAStageDimensions() {
        const header = document.getElementById('msa-buttons');
        if (!header) return null;
        const parent = header.parentElement || header;
        const rect = parent.getBoundingClientRect();
        if (!rect || rect.width <= 0) return null;

        let paddingX = 0;
        if (window.getComputedStyle) {
            const styles = window.getComputedStyle(parent);
            const parseSize = (value) => {
                const parsed = parseFloat(value);
                return Number.isFinite(parsed) ? parsed : 0;
            };
            paddingX = parseSize(styles.paddingLeft) + parseSize(styles.paddingRight);
        }

        return {
            width: Math.max(1, Math.floor(rect.width - paddingX)),
            height: Math.max(1, Math.floor(rect.height))
        };
    }

    function getLogicalCanvasDimensions(canvas) {
        const logicalWidth = canvas.width / DPI_MULTIPLIER;
        const logicalHeight = canvas.height / DPI_MULTIPLIER;
        return { logicalWidth, logicalHeight };
    }

    function getScrollableAreaForMode(mode, logicalWidth, logicalHeight) {
        let scrollableAreaX, scrollableAreaY, scrollableAreaWidth, scrollableAreaHeight;

        if (mode === 'msa') {
            scrollableAreaX = NAME_COLUMN_WIDTH;
            scrollableAreaY = TICK_ROW_HEIGHT + SEQUENCE_ROW_HEIGHT;
            scrollableAreaWidth = logicalWidth - scrollableAreaX - SCROLLBAR_WIDTH;
            scrollableAreaHeight = logicalHeight - scrollableAreaY - SCROLLBAR_WIDTH;
        } else if (mode === 'pssm') {
            scrollableAreaX = CHAR_WIDTH;
            scrollableAreaY = TICK_ROW_HEIGHT + CHAR_WIDTH;
            scrollableAreaWidth = logicalWidth - scrollableAreaX; // No V-scroll
            scrollableAreaHeight = logicalHeight - scrollableAreaY - SCROLLBAR_WIDTH;
        } else if (mode === 'coverage') {
            scrollableAreaX = Y_AXIS_WIDTH;
            scrollableAreaY = 0;
            scrollableAreaWidth = logicalWidth - scrollableAreaX; // No scrolling, stretch to fill
            scrollableAreaHeight = logicalHeight; // Full height, no scrollbar
        } else { // logo
            scrollableAreaX = Y_AXIS_WIDTH;
            // Logo starts at top, query and ticks are below
            scrollableAreaY = 0; // Logo starts from top
            scrollableAreaWidth = logicalWidth - scrollableAreaX; // No V-scroll
            scrollableAreaHeight = logicalHeight - SCROLLBAR_WIDTH; // Full height minus scrollbar
        }

        return { scrollableAreaX, scrollableAreaY, scrollableAreaWidth, scrollableAreaHeight };
    }

    function getScrollableAreaDimensions(canvasHeight) {
        const queryRowHeight = SEQUENCE_ROW_HEIGHT;
        const scrollableAreaY = TICK_ROW_HEIGHT + queryRowHeight;
        const scrollableAreaHeight = canvasHeight - scrollableAreaY - SCROLLBAR_WIDTH;
        return { scrollableAreaY, scrollableAreaHeight };
    }

    const CHAIN_RULE_COLOR = '#3d6fb5';

    const CHAIN_LABEL_COLOR = '#1a4d8f';

    const CHAIN_LABEL_FONT = 'bold 10px monospace';

    const CHAIN_LABEL_PAD = 5;

    function chainLabelPlacements(ctx, { blocks, xOf, minX, maxX }) {
        if (!blocks || blocks.length < 2) return [];
        const placements = [];
        ctx.save();
        ctx.font = CHAIN_LABEL_FONT;
        for (const block of blocks) {
            const blockStart = xOf(block.start);
            const blockEnd = xOf(block.end);
            if (blockEnd < minX || blockStart > maxX) continue;
            const text = String(block.chain);
            const width = ctx.measureText(text).width;
            const x = Math.max(blockStart, minX) + CHAIN_LABEL_PAD;
            if (x + width > maxX) continue;
            placements.push({
                text, x,
                left: x - CHAIN_LABEL_PAD,
                right: x + width + CHAIN_LABEL_PAD
            });
        }
        ctx.restore();
        return placements;
    }

    function drawChainBoundaries(ctx, { blocks, xOf, top, bottom, minX, maxX,
                                        labelY = null, ruleWidth = 1 }) {
        if (!blocks || blocks.length < 2) return;

        ctx.save();
        ctx.strokeStyle = CHAIN_RULE_COLOR;
        ctx.lineWidth = ruleWidth;
        for (let i = 1; i < blocks.length; i++) {
            const x = Math.round(xOf(blocks[i].start)) + 0.5;
            if (x < minX || x > maxX) continue;
            ctx.beginPath();
            ctx.moveTo(x, top);
            ctx.lineTo(x, bottom);
            ctx.stroke();
        }

        if (labelY !== null) {
            ctx.fillStyle = CHAIN_LABEL_COLOR;
            ctx.font = CHAIN_LABEL_FONT;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            for (const placement of chainLabelPlacements(ctx, { blocks, xOf, minX, maxX })) {
                ctx.fillText(placement.text, placement.x, labelY);
            }
        }
        ctx.restore();
    }

    function truncateText(ctx, text, maxWidth) {
        const fullWidth = ctx.measureText(text).width;
        if (fullWidth <= maxWidth) {
            return text;
        }

        let truncated = text;
        while (ctx.measureText(truncated).width > maxWidth && truncated.length > 0) {
            truncated = truncated.slice(0, -1);
        }
        return truncated;
    }

    function drawSequenceLabel(ctx, labelText, rowY, rowHeight, nameColumnWidth, options = {}) {
        const {
            padding = 8,
            fontSize = 12,
            fontFamily = 'monospace',
            textColor = '#333',
            maxChars = 32 // Maximum characters to display (matches truncateSequenceName)
        } = options;

        // Calculate text position
        // X: padding from left edge
        const textX = padding;
        // Y: center of row (textBaseline: 'middle' means Y is the center)
        const textY = rowY + rowHeight / 2;

        // Set up text rendering context
        ctx.save();
        ctx.fillStyle = textColor;
        ctx.font = `${fontSize}px ${fontFamily}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle'; // Y coordinate is the center

        // Calculate available width: name column width minus left padding
        // No right padding - text should extend to the edge (but not beyond)
        // Use Math.floor to ensure we don't exceed the boundary
        const availableWidth = Math.floor(nameColumnWidth - padding);

        // Truncate to maxChars (32) characters first
        let displayText = labelText;
        if (displayText.length > maxChars) {
            displayText = displayText.substring(0, maxChars);
        }

        // Measure actual text width and ensure it fits within available width
        // Be conservative: ensure text width is strictly less than available width
        // to prevent any pixel-level cutoff
        let textWidth = ctx.measureText(displayText).width;
        if (textWidth >= availableWidth) {
            // Text is too wide or exactly at boundary, truncate to be safely within
            // Use availableWidth - 1 to ensure we're definitely within bounds
            displayText = truncateText(ctx, displayText, availableWidth - 1);
            textWidth = ctx.measureText(displayText).width;
        }

        // Clip to name column to prevent any overflow
        ctx.beginPath();
        ctx.rect(0, rowY, nameColumnWidth, rowHeight);
        ctx.clip();

        // Draw text
        ctx.fillText(displayText, textX, textY);

        ctx.restore();

        return {
            textX,
            textY,
            textWidth: ctx.measureText(displayText).width,
            wasTruncated: displayText !== labelText
        };
    }

    function downloadFile(content, baseName, extension, mimeType) {
        // Create filename with timestamp
        const now = new Date();
        const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, -5);
        const filename = `${baseName}_${timestamp}.${extension}`;

        // Create blob and download
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function ensureValidDimensions(dimensions, fallback) {
        let { canvasWidth, canvasHeight } = dimensions;
        if (canvasWidth <= 0 || canvasHeight <= 0) {
            const fb = fallback || getContainerDimensions();
            canvasWidth = Math.max(1, fb.width || MIN_CANVAS_WIDTH);
            canvasHeight = Math.max(1, fb.height || 450);
            dimensions.canvasWidth = canvasWidth;
            dimensions.canvasHeight = canvasHeight;
        }
        return dimensions;
    }

    function clampMin(value, min) {
        return Math.max(min, value);
    }

    function ensurePositive(value) {
        return Math.max(1, value);
    }

    function createCanvasElement(contentWidth, height, dpiMultiplier) {
        const canvas = document.createElement('canvas');
        canvas.width = ensurePositive(Math.floor(contentWidth * dpiMultiplier));
        canvas.height = ensurePositive(Math.floor(height * dpiMultiplier));
        canvas.style.width = '100%';
        canvas.style.height = '100%';
        canvas.style.display = 'block';
        canvas.style.pointerEvents = 'auto';
        canvas.style.cursor = 'default';
        return canvas;
    }

    function createCanvasContainer(width, height) {
        const container = document.createElement('div');
        container.className = 'msa-canvas';
        container.style.position = 'relative';
        container.style.overflow = 'hidden';
        container.style.display = 'block';
        container.style.visibility = 'visible';
        container.style.width = width + 'px';
        container.style.height = height + 'px';
        return container;
    }

    function createResizeHandle() {
        const resizeHandle = document.createElement('div');
        resizeHandle.className = 'resize-handle';
        return resizeHandle;
    }

    function recalculateScaleFactors(mode, height, canvasData) {
        if (mode === 'pssm') {
            const queryRowHeight = CHAR_WIDTH;
            const NUM_AMINO_ACIDS = AMINO_ACIDS_ORDERED.length;
            const baseAaRowHeight = SEQUENCE_ROW_HEIGHT;
            const baseHeatmapHeight = NUM_AMINO_ACIDS * baseAaRowHeight;
            const fixedElementsHeight = TICK_ROW_HEIGHT + queryRowHeight + SCROLLBAR_WIDTH;
            const availableHeatmapHeight = ensurePositive(height - fixedElementsHeight);
            const pssmScaleFactor = availableHeatmapHeight / baseHeatmapHeight;
            const aaRowHeight = baseAaRowHeight * pssmScaleFactor;
            canvasData.pssmScaleFactor = pssmScaleFactor;
            canvasData.aaRowHeight = aaRowHeight;
        } else if (mode === 'logo') {
            const queryRowHeight = CHAR_WIDTH;
            const NUM_AMINO_ACIDS = AMINO_ACIDS_ORDERED.length;
            const LOGO_VERTICAL_PADDING = 12;
            const baseLogoHeight = NUM_AMINO_ACIDS * CHAR_WIDTH * 0.5;
            const fixedElementsHeight = LOGO_VERTICAL_PADDING + queryRowHeight + TICK_ROW_HEIGHT + SCROLLBAR_WIDTH;
            const availableLogoHeight = ensurePositive(height - fixedElementsHeight);
            const logoScaleFactor = availableLogoHeight / baseLogoHeight;
            const originalLogoHeight = baseLogoHeight * logoScaleFactor;
            canvasData.logoScaleFactor = logoScaleFactor;
            canvasData.originalLogoHeight = originalLogoHeight;
        }
    }

    function createViewRenderers(_h) {
    const {
        AMINO_ACIDS_ORDERED,
        CHAR_WIDTH,
        DAYHOFF_GROUP_BOUNDARIES,
        SEQUENCE_ROW_HEIGHT,
        TICK_ROW_HEIGHT,
        Y_AXIS_WIDTH,
        clearCanvas,
        computeCoverageDataset,
        computeLogOddsScores,
        computePositionFrequencies,
        drawChainBoundaries,
        drawHorizontalScrollbar,
        drawQuerySequence,
        drawScaledLetter,
        drawTickMarks,
        getBackgroundFrequency,
        getCoverageColor,
        getDayhoffColor,
        getLogicalCanvasDimensions,
        getScrollableAreaForMode,
        isGapResidue,
    } = _h;

    function renderPSSMCanvas() {
            if (!_h.pssmCanvasData || !_h.displayedMSA) return;

            const { canvas, ctx } = _h.pssmCanvasData;
            if (!canvas || !ctx) return;

            const { logicalWidth, logicalHeight } = getLogicalCanvasDimensions(canvas);
            clearCanvas(ctx, logicalWidth, logicalHeight);

            const frequencies = computePositionFrequencies();
            if (!frequencies) return;

            const queryRowHeight = CHAR_WIDTH;
            const GAP_HEIGHT = 0;
            const { scrollableAreaX, scrollableAreaY, scrollableAreaWidth, scrollableAreaHeight } =
                getScrollableAreaForMode('pssm', logicalWidth, logicalHeight);

            const LABEL_WIDTH = CHAR_WIDTH * 0.5; // Labels are 1/2 width for PSSM
            const boxWidth = CHAR_WIDTH * 0.5; // Boxes are 1/2 width
            const visibleStartPos = Math.floor(_h.scrollLeft / boxWidth);
            const visibleEndPos = Math.min(frequencies.length, visibleStartPos + Math.ceil(scrollableAreaWidth / boxWidth) + 1);

            const tickMinX = LABEL_WIDTH;
            const tickMaxX = logicalWidth;
            drawTickMarks(ctx, logicalWidth, _h.scrollLeft, boxWidth, LABEL_WIDTH, tickMinX, tickMaxX);

            const queryY = TICK_ROW_HEIGHT;
            const heatmapY = scrollableAreaY + GAP_HEIGHT;

            const NUM_AMINO_ACIDS = AMINO_ACIDS_ORDERED.length;
            // Use scaled row height from canvas data if available
            const aaRowHeight = _h.pssmCanvasData.aaRowHeight || SEQUENCE_ROW_HEIGHT;
            const heatmapHeight = NUM_AMINO_ACIDS * aaRowHeight;

            const heatmapX = LABEL_WIDTH;
            const heatmapWidth = logicalWidth - LABEL_WIDTH;
            const minX = 0;
            const maxX = logicalWidth;

            // Draw labels
            for (let i = 0; i < NUM_AMINO_ACIDS; i++) {
                const aa = AMINO_ACIDS_ORDERED[i];
                const y = heatmapY + i * aaRowHeight;
                const dayhoffColor = getDayhoffColor(aa);

                ctx.fillStyle = `rgb(${dayhoffColor.r}, ${dayhoffColor.g}, ${dayhoffColor.b})`;
                ctx.fillRect(0, y, LABEL_WIDTH, aaRowHeight);

                ctx.fillStyle = '#000';
                ctx.font = '10px monospace';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(aa, LABEL_WIDTH / 2, y + aaRowHeight / 2);
            }

            // Draw heatmap (boxes are 1/2 width and height)
            let xOffset = heatmapX - (_h.scrollLeft % boxWidth);
            for (let pos = visibleStartPos; pos < visibleEndPos && pos < frequencies.length; pos++) {
                if (xOffset + boxWidth < heatmapX) {
                    xOffset += boxWidth;
                    continue;
                }
                if (xOffset >= maxX) break;

                const posData = frequencies[pos];

                // Check if position is selected for dimming
                const dimFactor = 0.3;
                const isSelected = !_h.displayedMSA.selectionMask || _h.displayedMSA.selectionMask[pos];

                for (let i = 0; i < NUM_AMINO_ACIDS; i++) {
                    const aa = AMINO_ACIDS_ORDERED[i];
                    const probability = posData[aa] || 0;
                    const y = heatmapY + i * aaRowHeight;

                    const white = { r: 255, g: 255, b: 255 };
                    const darkBlue = { r: 0, g: 0, b: 139 };
                    let finalR = Math.round(white.r + (darkBlue.r - white.r) * probability);
                    let finalG = Math.round(white.g + (darkBlue.g - white.g) * probability);
                    let finalB = Math.round(white.b + (darkBlue.b - white.b) * probability);

                    // Apply dimming if this position is not selected
                    if (!isSelected) {
                        finalR = Math.round(finalR * dimFactor + 255 * (1 - dimFactor));
                        finalG = Math.round(finalG * dimFactor + 255 * (1 - dimFactor));
                        finalB = Math.round(finalB * dimFactor + 255 * (1 - dimFactor));
                    }

                    if (xOffset + boxWidth >= heatmapX && xOffset < maxX) {
                        ctx.save();
                        ctx.beginPath();
                        ctx.rect(heatmapX, heatmapY, maxX - heatmapX, heatmapHeight);
                        ctx.clip();

                        ctx.fillStyle = `rgb(${finalR}, ${finalG}, ${finalB})`;
                        ctx.fillRect(xOffset, y, boxWidth, aaRowHeight);

                        ctx.restore();
                    }
                }

                xOffset += boxWidth;
            }

            // Draw black boxes around wildtype (boxes are 1/2 width and height)
            const querySeqForBoxes = _h.displayedMSA.sequences.length > 0 ? _h.displayedMSA.sequences[0].sequence : '';
            ctx.strokeStyle = '#000';
            ctx.lineWidth = 1;
            let boxXOffset = heatmapX - (_h.scrollLeft % boxWidth);
            for (let pos = visibleStartPos; pos < visibleEndPos && pos < frequencies.length; pos++) {
                if (boxXOffset + boxWidth < heatmapX) {
                    boxXOffset += boxWidth;
                    continue;
                }
                if (boxXOffset >= maxX) break;

                const wildtypeAA = pos < querySeqForBoxes.length ? querySeqForBoxes[pos].toUpperCase() : null;
                if (!wildtypeAA) {
                    boxXOffset += boxWidth;
                    continue;
                }

                // Apply dimming to wildtype box stroke if position not selected
                const isSelected = !_h.displayedMSA.selectionMask || _h.displayedMSA.selectionMask[pos];
                ctx.strokeStyle = isSelected ? '#000' : '#999';
                ctx.globalAlpha = isSelected ? 1.0 : 0.4;

                const wildtypeIndex = AMINO_ACIDS_ORDERED.indexOf(wildtypeAA);
                if (wildtypeIndex >= 0) {
                    const y = heatmapY + wildtypeIndex * aaRowHeight;
                    if (boxXOffset + boxWidth >= heatmapX && boxXOffset < maxX) {
                        ctx.save();
                        ctx.beginPath();
                        ctx.rect(heatmapX, heatmapY, maxX - heatmapX, heatmapHeight);
                        ctx.clip();

                        ctx.beginPath();
                        ctx.moveTo(boxXOffset, y);
                        ctx.lineTo(boxXOffset + boxWidth, y);
                        ctx.moveTo(boxXOffset, y + aaRowHeight);
                        ctx.lineTo(boxXOffset + boxWidth, y + aaRowHeight);
                        ctx.moveTo(boxXOffset, y);
                        ctx.lineTo(boxXOffset, y + aaRowHeight);
                        ctx.moveTo(boxXOffset + boxWidth, y);
                        ctx.lineTo(boxXOffset + boxWidth, y + aaRowHeight);
                        ctx.stroke();

                        ctx.restore();
                    }
                }

                ctx.globalAlpha = 1.0; // Reset alpha after each position
                boxXOffset += boxWidth;
            }

            // Draw group boundaries
            ctx.strokeStyle = '#000';
            ctx.lineWidth = 2;
            for (const boundaryIdx of DAYHOFF_GROUP_BOUNDARIES) {
                const y = heatmapY + boundaryIdx * aaRowHeight;
                ctx.beginPath();
                ctx.moveTo(heatmapX, y);
                ctx.lineTo(heatmapX + heatmapWidth, y);
                ctx.stroke();
            }

            // Draw query sequence on top (boxes are 1/2 width, align with heatmap)
            if (_h.displayedMSA.sequences.length > 0) {
                const querySeq = _h.displayedMSA.sequences[0];
                // Use heatmapX instead of scrollableAreaX to ensure perfect alignment with heatmap boxes
                drawQuerySequence(ctx, logicalWidth, queryY, queryRowHeight, querySeq, _h.scrollLeft, heatmapX, visibleStartPos, visibleEndPos, LABEL_WIDTH, _h.pssmCanvasData.totalWidth, true, boxWidth);
            }

            // Draw horizontal scrollbar (boxes are 1/2 width)
            const totalScrollableWidth = _h.displayedMSA.queryLength * boxWidth;
            drawHorizontalScrollbar(ctx, logicalWidth, logicalHeight, scrollableAreaX, scrollableAreaWidth, LABEL_WIDTH, totalScrollableWidth);
        }

    function renderLogoCanvas() {
            if (!_h.logoCanvasData || !_h.displayedMSA) return;

            const { canvas, ctx } = _h.logoCanvasData;
            if (!canvas || !ctx) return;

            const { logicalWidth, logicalHeight } = getLogicalCanvasDimensions(canvas);
            clearCanvas(ctx, logicalWidth, logicalHeight);

            const frequencies = computePositionFrequencies();
            if (!frequencies) return;

            const data = _h.useBitScore
                ? computeLogOddsScores(frequencies)
                : frequencies;
            if (!data) return;

            const queryRowHeight = CHAR_WIDTH;
            const { scrollableAreaX, scrollableAreaY, scrollableAreaWidth, scrollableAreaHeight } =
                getScrollableAreaForMode('logo', logicalWidth, logicalHeight);

            const LABEL_WIDTH = Y_AXIS_WIDTH;
            const visibleStartPos = Math.floor(_h.scrollLeft / CHAR_WIDTH);
            const visibleEndPos = Math.min(data.length, visibleStartPos + Math.ceil(scrollableAreaWidth / CHAR_WIDTH) + 1);

            // Add padding above logo area for y-axis labels, but extend logo all the way down to query
            const LOGO_VERTICAL_PADDING = 12;
            const NUM_AMINO_ACIDS = AMINO_ACIDS_ORDERED.length;
            const aaRowHeight = CHAR_WIDTH;
            // Use scaled logo height from canvas data if available
            const originalLogoHeight = _h.logoCanvasData.originalLogoHeight || (NUM_AMINO_ACIDS * CHAR_WIDTH * 0.5);

            // New layout: Logo at top, black bar above query, query sequence below, tick marks below query, scrollbar at bottom
            const logoY = scrollableAreaY + LOGO_VERTICAL_PADDING;
            const queryY = logoY + originalLogoHeight; // Logo extends all the way to query with no gap
            const effectiveLogoHeight = queryY - logoY; // Full height from logoY to queryY
            const tickY = queryY + queryRowHeight; // Below query sequence

            const minX = LABEL_WIDTH;
            const maxX = logicalWidth;

            // STACKED LOGO MODE
            const logoData = [];
            let maxInfoContent = 0; // For Y-axis scale

            if (_h.useBitScore) {
                const positionInfoContents = [];

                for (let pos = 0; pos < data.length; pos++) {
                    const posFreq = frequencies[pos];
                    let infoContent = 0;
                    const contributions = {};

                    for (const aa in posFreq) {
                        const freq = posFreq[aa];
                        if (freq > 0) {
                            const backgroundFreq = getBackgroundFrequency(aa);
                            const contribution = freq * Math.log2(freq / backgroundFreq);
                            if (contribution > 0) {
                                infoContent += contribution;
                                contributions[aa] = contribution;
                            }
                        }
                    }

                    positionInfoContents.push({ infoContent, contributions });
                    if (infoContent > maxInfoContent) {
                        maxInfoContent = infoContent;
                    }
                }

                for (let pos = 0; pos < positionInfoContents.length; pos++) {
                    const posInfo = positionInfoContents[pos];
                    const infoContent = posInfo.infoContent;
                    const contributions = posInfo.contributions;

                    const totalStackHeight = maxInfoContent > 0
                        ? (infoContent / maxInfoContent) * effectiveLogoHeight
                        : 0;

                    const letterHeights = {};
                    if (infoContent > 0) {
                        for (const aa in contributions) {
                            letterHeights[aa] = (contributions[aa] / infoContent) * totalStackHeight;
                        }
                    }

                    logoData.push({ infoContent, letterHeights, posData: data[pos] });
                }
            } else {
                // Probability mode: frequencies should sum to 1.0, and stack should fill full height
                // No gaps between letters, so use full effectiveLogoHeight
                for (let pos = 0; pos < frequencies.length; pos++) {
                    const posFreq = frequencies[pos];
                    const letterHeights = {};

                    let freqSum = 0;
                    for (const aa in posFreq) {
                        freqSum += posFreq[aa];
                    }

                    // Normalize frequencies to sum to 1.0, then scale to full logo height
                    const normalizationFactor = freqSum > 0 ? 1 / freqSum : 1;

                    for (const aa in posFreq) {
                        // Normalized frequency (sums to 1.0) * full height = letter height
                        letterHeights[aa] = (posFreq[aa] * normalizationFactor) * effectiveLogoHeight;
                    }

                    logoData.push({ infoContent: 0, letterHeights, posData: data[pos] });
                }
            }

            // Draw Y-axis
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, LABEL_WIDTH, logicalHeight);
            ctx.strokeStyle = '#333';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(LABEL_WIDTH, logoY - LOGO_VERTICAL_PADDING); // Start at top of logo area
            ctx.lineTo(LABEL_WIDTH, queryY); // End at queryY (logo extends all the way down)
            ctx.stroke();

            // Y-axis labels and scale
            const axisLabel = _h.useBitScore ? "Bits" : "Probability";
            // Axis range: top has padding, bottom extends to queryY
            const axisTopY = logoY - LOGO_VERTICAL_PADDING;
            const axisBottomY = queryY;

            // Position axis label centered vertically, offset to the left to avoid overlap with middle tick value
            const axisLabelY = (axisTopY + axisBottomY) / 2;

            ctx.save();
            ctx.translate(LABEL_WIDTH / 2 - 15, axisLabelY);
            ctx.rotate(-Math.PI / 2);
            ctx.fillStyle = '#333';
            ctx.font = '12px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(axisLabel, 0, 0);
            ctx.restore();

            // Y-axis ticks - map to full area including padding, so scale is accurate
            ctx.fillStyle = '#333';
            ctx.font = '10px sans-serif';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';

            const tickValues = [];
            if (_h.useBitScore) {
                const maxVal = maxInfoContent > 0 ? maxInfoContent : 1;
                tickValues.push({ value: 0, label: '0' });
                if (maxVal > 0) {
                    tickValues.push({ value: maxVal / 2, label: (maxVal / 2).toFixed(1) });
                    tickValues.push({ value: maxVal, label: maxVal.toFixed(1) });
                }
            } else {
                tickValues.push({ value: 0, label: '0.0' });
                tickValues.push({ value: 0.5, label: '0.5' });
                tickValues.push({ value: 1.0, label: '1.0' });
            }

            // Map tick values to the logo area (extending to queryY)
            // Ticks map to the full logo height: 0 at bottom (queryY), max at top of logo
            const logoBottomY = queryY; // Logo extends all the way to queryY
            const logoTopY = logoY;
            // effectiveLogoHeight already declared above

            for (const tick of tickValues) {
                let yPos;
                if (_h.useBitScore) {
                    const maxVal = maxInfoContent > 0 ? maxInfoContent : 1;
                    // Map value to position: 0 at bottom (queryY), max at top of logo
                    yPos = logoBottomY - (tick.value / maxVal) * effectiveLogoHeight;
                } else {
                    // Map value to position: 0 at bottom (queryY), 1.0 at top of logo
                    yPos = logoBottomY - tick.value * effectiveLogoHeight;
                }

                ctx.fillText(tick.label, LABEL_WIDTH - 8, yPos);
                ctx.beginPath();
                ctx.moveTo(LABEL_WIDTH - 5, yPos);
                ctx.lineTo(LABEL_WIDTH, yPos);
                ctx.stroke();
            }

            // Draw stacked logo
            let xOffset = scrollableAreaX - (_h.scrollLeft % CHAR_WIDTH);
            for (let pos = visibleStartPos; pos < visibleEndPos && pos < logoData.length; pos++) {
                if (xOffset + CHAR_WIDTH < minX) {
                    xOffset += CHAR_WIDTH;
                    continue;
                }
                if (xOffset >= maxX) break;

                const logoPos = logoData[pos];
                const letterHeights = logoPos.letterHeights;
                // Sort ascending (smallest first) so both modes stack from bottom: smallest at bottom, tallest at top
                const aas = Object.keys(letterHeights).sort((a, b) => letterHeights[a] - letterHeights[b]);

                // Check if position is selected for dimming
                const dimFactor = 0.3;
                const isSelected = !_h.displayedMSA.selectionMask || _h.displayedMSA.selectionMask[pos];

                // Start from bottom (queryY) and stack upward - extend all the way to query with no gap
                let yOffset = queryY;

                for (const aa of aas) {
                    const height = letterHeights[aa];
                    const isProbabilitiesMode = !_h.useBitScore;
                    const shouldDraw = isProbabilitiesMode ? true : height > 1;
                    const drawHeight = isProbabilitiesMode && height > 0 && height < 0.5 ? 0.5 : height;

                    if (shouldDraw && drawHeight > 0) {
                        const color = getDayhoffColor(aa);
                        let r = color.r, g = color.g, b = color.b;

                        // Apply dimming if this position is not selected
                        if (!isSelected) {
                            r = Math.round(r * dimFactor + 255 * (1 - dimFactor));
                            g = Math.round(g * dimFactor + 255 * (1 - dimFactor));
                            b = Math.round(b * dimFactor + 255 * (1 - dimFactor));
                        }

                        const drawWidth = CHAR_WIDTH;
                        if (drawWidth > 0) {
                            // Draw from bottom up, no gap between letters

                            // Clip logo rendering to extend all the way to queryY (no gap)
                            ctx.save();
                            ctx.beginPath();
                            ctx.rect(minX, logoY, scrollableAreaWidth, queryY - logoY);
                            ctx.clip();

                            // WebLogo-style letter mode: scale glyph bbox to fill full cell
                            // Extend clip rect to queryY so letters can extend all the way down
                            const colorStr = `rgb(${r}, ${g}, ${b})`;
                            const clipRect = { x: minX, y: logoY, w: scrollableAreaWidth, h: queryY - logoY };
                            if (drawHeight > 0) {
                                drawScaledLetter(ctx, aa, xOffset, yOffset, CHAR_WIDTH, drawHeight, colorStr, clipRect);
                            }

                            ctx.restore(); // Restore from clipping
                        }
                    }

                    // Update yOffset for next letter (move upward, no gap)
                    yOffset -= drawHeight;
                }

                xOffset += CHAR_WIDTH;
            }

            // Draw query sequence
            if (_h.displayedMSA.sequences.length > 0) {
                const querySeq = _h.displayedMSA.sequences[0];
                drawQuerySequence(ctx, logicalWidth, queryY, queryRowHeight, querySeq, _h.scrollLeft, scrollableAreaX, visibleStartPos, visibleEndPos, LABEL_WIDTH, _h.logoCanvasData.totalWidth, false);
            }

            // Redraw 0 tick mark to ensure it's visible (query sequence white background no longer covers it, but redraw to be safe)
            const zeroTickY = queryY;
            ctx.fillStyle = '#333';
            ctx.font = '10px sans-serif';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            const zeroLabel = _h.useBitScore ? '0' : '0.0';
            ctx.fillText(zeroLabel, LABEL_WIDTH - 8, zeroTickY);
            ctx.beginPath();
            ctx.moveTo(LABEL_WIDTH - 5, zeroTickY);
            ctx.lineTo(LABEL_WIDTH, zeroTickY);
            ctx.stroke();

            // Draw tick marks below query sequence
            const tickMinX = LABEL_WIDTH;
            const tickMaxX = logicalWidth;
            drawTickMarks(ctx, logicalWidth, _h.scrollLeft, CHAR_WIDTH, LABEL_WIDTH, tickMinX, tickMaxX, tickY);

            // Draw horizontal scrollbar at bottom
            const totalScrollableWidth = _h.displayedMSA.queryLength * CHAR_WIDTH;
            drawHorizontalScrollbar(ctx, logicalWidth, logicalHeight, scrollableAreaX, scrollableAreaWidth, LABEL_WIDTH, totalScrollableWidth);

            // Draw black bar above query sequence LAST so it appears on top (starting from scrollableAreaX, not from 0)
            const underlineY = queryY;
            const underlineStartX = scrollableAreaX;
            const underlineEndX = logicalWidth;
            ctx.strokeStyle = '#333';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(underlineStartX, underlineY);
            ctx.lineTo(underlineEndX, underlineY);
            ctx.stroke();
        }

    function renderCoverageCanvas() {
            if (!_h.coverageCanvasData || !_h.displayedMSA) return;

            const { canvas, ctx } = _h.coverageCanvasData;
            if (!canvas || !ctx) return;

            // Build dataset from current displayedMSA (like logo mode does with computePositionFrequencies)
            const coverageState = computeCoverageDataset();
            if (!coverageState) return;

            const { sequencesWithIdentity, coveragePerPosition, queryLength, residueNumbers } = coverageState;
            if (!sequencesWithIdentity || sequencesWithIdentity.length === 0 || !queryLength) return;

            const { logicalWidth, logicalHeight } = getLogicalCanvasDimensions(canvas);
            if (logicalWidth <= 0 || logicalHeight <= 0) return;

            const axisLabelHeight = _h.coverageCanvasData.axisLabelHeight || 32;
            const yAxisLabelWidth = _h.coverageCanvasData.yAxisLabelWidth || 40;
            const numSequences = sequencesWithIdentity.length;

            const topPadding = 20;
            const rightPadding = 65; // Space for colorbar and labels with extra padding
            const plotX = yAxisLabelWidth;
            const plotY = topPadding;
            const plotWidth = Math.max(10, logicalWidth - plotX - rightPadding);
            const heatmapHeight = Math.max(40, logicalHeight - axisLabelHeight - topPadding);
            const rowHeight = heatmapHeight / Math.max(1, numSequences);
            const charWidth = plotWidth / queryLength;
            if (!Number.isFinite(charWidth) || charWidth <= 0) return;

            clearCanvas(ctx, logicalWidth, logicalHeight);

            const SCALE_BOOST_X = 2;
            const SCALE_BOOST_Y = 2;
            const heatmapPixelWidth = Math.max(1, Math.round(plotWidth * SCALE_BOOST_X));
            const heatmapPixelHeight = Math.max(1, Math.round(heatmapHeight * SCALE_BOOST_Y));
            const charWidthPixels = heatmapPixelWidth / queryLength;
            const rowHeightPixels = heatmapPixelHeight / Math.max(1, numSequences);

            const imageData = ctx.createImageData(heatmapPixelWidth, heatmapPixelHeight);
            const data = imageData.data;
            for (let i = 0; i < data.length; i += 4) {
                data[i] = 255;
                data[i + 1] = 255;
                data[i + 2] = 255;
                data[i + 3] = 255;
            }

            const colorCache = sequencesWithIdentity.map(seq => getCoverageColor(seq.identity));
            const dimFactor = 0.3;

            for (let pos = 0; pos < queryLength; pos++) {
                const pixelXStart = Math.max(0, Math.floor(pos * charWidthPixels));
                const pixelXEnd = (pos === queryLength - 1)
                    ? heatmapPixelWidth
                    : Math.max(pixelXStart + 1, Math.floor((pos + 1) * charWidthPixels));

                // Check if position is selected for dimming
                const isSelected = !_h.displayedMSA.selectionMask || _h.displayedMSA.selectionMask[pos];

                for (let seqIdx = 0; seqIdx < numSequences; seqIdx++) {
                    const residue = sequencesWithIdentity[seqIdx].sequence[pos];
                    if (isGapResidue(residue)) continue;

                    const pixelYStart = Math.max(0, Math.floor(seqIdx * rowHeightPixels));
                    const pixelYEnd = (seqIdx === numSequences - 1)
                        ? heatmapPixelHeight
                        : Math.max(pixelYStart + 1, Math.floor((seqIdx + 1) * rowHeightPixels));

                    const rgb = colorCache[seqIdx];
                    let r = rgb[0], g = rgb[1], b = rgb[2];

                    // Apply dimming if this position is not selected
                    if (!isSelected) {
                        r = Math.round(r * dimFactor + 255 * (1 - dimFactor));
                        g = Math.round(g * dimFactor + 255 * (1 - dimFactor));
                        b = Math.round(b * dimFactor + 255 * (1 - dimFactor));
                    }

                    for (let py = pixelYStart; py < pixelYEnd; py++) {
                        const rowOffset = py * heatmapPixelWidth;
                        for (let px = pixelXStart; px < pixelXEnd; px++) {
                            const idx = (rowOffset + px) * 4;
                            data[idx] = r;
                            data[idx + 1] = g;
                            data[idx + 2] = b;
                            data[idx + 3] = 255;
                        }
                    }
                }
            }

            const offscreenCanvas = document.createElement('canvas');
            offscreenCanvas.width = heatmapPixelWidth;
            offscreenCanvas.height = heatmapPixelHeight;
            const offscreenCtx = offscreenCanvas.getContext('2d');
            offscreenCtx.putImageData(imageData, 0, 0);

            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(
                offscreenCanvas,
                0,
                0,
                heatmapPixelWidth,
                heatmapPixelHeight,
                plotX,
                plotY,
                plotWidth,
                heatmapHeight
            );
            ctx.restore();

            // 🔴 THE CHAIN BOUNDARIES BELONG HERE MOST OF ALL. This is the view
            // where a paired alignment is legible as a shape: the paired rows are
            // a solid slab across every block, and the unpaired ones are a
            // staircase, one tread per chain. Without a rule between the blocks the
            // reader is looking at a staircase with nothing to say where the steps
            // are - and the count curve above it steps at the same columns.
            const coverageBlocks = _h.displayedMSA.chainBlocks;
            if (coverageBlocks && coverageBlocks.length > 1) {
                drawChainBoundaries(ctx, {
                    blocks: coverageBlocks,
                    xOf: (col) => plotX + col * charWidth,
                    top: plotY,
                    bottom: plotY + heatmapHeight,
                    minX: plotX,
                    maxX: plotX + plotWidth,
                    labelY: plotY - 8
                });
            }

            const maxCoverage = Math.max(numSequences, 1);
            const normalizeCount = (value) => value / maxCoverage;
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = 2;
            ctx.beginPath();
            coveragePerPosition.forEach((value, pos) => {
                const x = pos === queryLength - 1 ? plotX + plotWidth : plotX + (pos * charWidth) + (charWidth / 2);
                const normalized = normalizeCount(value);
                const y = plotY + heatmapHeight - (normalized * heatmapHeight);
                if (pos === 0) {
                    ctx.moveTo(x, y);
                } else {
                    ctx.lineTo(x, y);
                }
            });
            ctx.stroke();

            const tickBaseY = plotY + heatmapHeight + 2;
            ctx.fillStyle = '#000000';
            ctx.font = '10px monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';

            // X-axis ticks: roughly every 32 pixels using "nice numbers"
            const targetPixelSpacing = 32;
            const approxNumTicks = Math.max(1, Math.floor(plotWidth / targetPixelSpacing));

            // Find the max residue number
            const maxTickValue = residueNumbers && residueNumbers.length > 0
                ? Math.max(...residueNumbers.filter(n => n !== null && n !== undefined))
                : queryLength;

            // Calculate nice tick interval (Excel-style: 1, 2, 5, 10, 20, 50, 100, ...)
            const rawInterval = maxTickValue / approxNumTicks;
            const magnitude = Math.pow(10, Math.floor(Math.log10(rawInterval)));
            const normalized = rawInterval / magnitude; // between 1 and 10

            let niceFactor;
            if (normalized <= 1) niceFactor = 1;
            else if (normalized <= 2) niceFactor = 2;
            else if (normalized <= 5) niceFactor = 5;
            else niceFactor = 10;

            const tickInterval = niceFactor * magnitude;

            // Draw ticks at multiples of the interval
            for (let pos = 0; pos < queryLength; pos++) {
                let tickValue = pos + 1; // Default: 1-based position

                // Use residue number if available
                if (residueNumbers && pos < residueNumbers.length) {
                    const residueNum = residueNumbers[pos];
                    if (residueNum !== null && residueNum !== undefined) {
                        tickValue = residueNum;
                    }
                }

                // Show tick if value is a multiple of our interval
                if (tickValue % tickInterval === 0) {
                    const x = pos >= queryLength - 1 ? plotX + plotWidth : plotX + (pos + 0.5) * charWidth;
                    ctx.fillText(String(tickValue), x, tickBaseY);
                }
            }
            const axisXLine = plotX;
            const axisYLine = plotY + heatmapHeight;
            ctx.strokeStyle = '#000000';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(axisXLine, plotY);
            ctx.lineTo(axisXLine, axisYLine);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(axisXLine, axisYLine);
            ctx.lineTo(plotX + plotWidth, axisYLine);
            ctx.stroke();

            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText('Positions', plotX + plotWidth / 2, tickBaseY + 12);
            ctx.restore();

            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';

            // Y-axis ticks: roughly every 16 pixels using "nice numbers"
            const targetYPixelSpacing = 16;
            const approxNumYTicks = Math.max(1, Math.floor(heatmapHeight / targetYPixelSpacing));

            // Calculate nice tick interval (Excel-style: 1, 2, 5, 10, 20, 50, 100, ...)
            const rawYInterval = maxCoverage / approxNumYTicks;
            const yMagnitude = Math.pow(10, Math.floor(Math.log10(rawYInterval)));
            const yNormalized = rawYInterval / yMagnitude; // between 1 and 10

            let yNiceFactor;
            if (yNormalized <= 1) yNiceFactor = 1;
            else if (yNormalized <= 2) yNiceFactor = 2;
            else if (yNormalized <= 5) yNiceFactor = 5;
            else yNiceFactor = 10;

            const yTickInterval = Math.max(1, yNiceFactor * yMagnitude); // Ensure at least 1

            // Generate tick values (only integers)
            const yTickValues = [];
            for (let val = yTickInterval; val <= maxCoverage; val += yTickInterval) {
                if (Number.isInteger(val)) {
                    yTickValues.push(val);
                }
            }

            ctx.strokeStyle = '#000000';
            ctx.lineWidth = 1;
            yTickValues.forEach(val => {
                const normalized = normalizeCount(val);
                const y = plotY + heatmapHeight - normalized * heatmapHeight;
                ctx.fillText(String(Math.round(val)), plotX - 6, y);
                ctx.beginPath();
                ctx.moveTo(plotX - 6, y);
                ctx.lineTo(plotX - 2, y);
                ctx.stroke();
            });
            ctx.textBaseline = 'middle';
            ctx.fillText('0', plotX - 6, axisYLine);
            ctx.save();
            ctx.translate(15, plotY + heatmapHeight / 2);
            ctx.rotate(-Math.PI / 2);
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText('Sequences', 0, -6);
            ctx.restore();

            // Draw colorbar for sequence identity
            const colorbarWidth = 15;
            const colorbarHeight = Math.min(120, heatmapHeight - 24); // Leave space for QID label at top (18px) + bottom padding (6px)
            const colorbarX = plotX + plotWidth + 15; // Symmetric padding from plot edge
            const colorbarSteps = 100;

            // Calculate panel dimensions (includes padding around colorbar and labels)
            const panelPadding = 6;
            const labelWidth = 22; // Space for labels like "100"
            const qidLabelHeight = 12;
            const panelX = colorbarX - panelPadding;
            const panelY = plotY; // Align panel top to bitmap top
            const colorbarY = panelY + qidLabelHeight + panelPadding; // Position colorbar below QID label
            const panelWidth = colorbarWidth + labelWidth + panelPadding * 2;
            const panelHeight = qidLabelHeight + panelPadding + colorbarHeight + panelPadding;

            // Draw panel background with subtle shadow
            ctx.fillStyle = '#f8f8f8';
            ctx.fillRect(panelX + 1, panelY + 1, panelWidth, panelHeight); // Shadow
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(panelX, panelY, panelWidth, panelHeight);

            // Draw panel border
            ctx.strokeStyle = '#d0d0d0';
            ctx.lineWidth = 1;
            ctx.strokeRect(panelX, panelY, panelWidth, panelHeight);

            // Draw gradient
            // Draw gradient with clipping to prevent bleed
            ctx.save();
            ctx.beginPath();
            ctx.rect(colorbarX, colorbarY, colorbarWidth, colorbarHeight);
            ctx.clip();
            for (let i = 0; i < colorbarSteps; i++) {
                const identity = 1 - (i / (colorbarSteps - 1)); // Top = 1.0 (blue), bottom = 0.0 (red)
                const rgb = getCoverageColor(identity);
                ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
                const stepHeight = colorbarHeight / colorbarSteps;
                const stepY = colorbarY + i * stepHeight;
                // Draw slightly larger to avoid gaps, clipping handles the overflow
                ctx.fillRect(colorbarX, stepY, colorbarWidth, stepHeight + 1);
            }
            ctx.restore();

            // Draw colorbar border
            ctx.strokeStyle = '#666666';
            ctx.lineWidth = 1;
            ctx.strokeRect(colorbarX, colorbarY, colorbarWidth, colorbarHeight);

            // Draw colorbar labels
            ctx.fillStyle = '#000000';
            ctx.font = '9px monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';

            const colorbarLabels = [
                { value: 1.0, label: '100' },
                { value: 0.75, label: '75' },
                { value: 0.5, label: '50' },
                { value: 0.25, label: '25' },
                { value: 0.0, label: '0' }
            ];

            colorbarLabels.forEach(({ value, label }) => {
                const labelY = colorbarY + (1 - value) * colorbarHeight;
                ctx.fillText(label, colorbarX + colorbarWidth + 4, labelY);
            });

            // Draw "QID" label at top inside panel
            ctx.fillStyle = '#333333';
            ctx.font = '10px monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText('QID', colorbarX + colorbarWidth / 2, panelY + 3);
        }

    function renderPSSMToContext(ctx, logicalWidth, logicalHeight, forExport) {
            if (!_h.displayedMSA) return;

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, logicalWidth, logicalHeight);

            const frequencies = computePositionFrequencies();
            if (!frequencies) return;

            const queryRowHeight = CHAR_WIDTH;
            const GAP_HEIGHT = 0;
            const { scrollableAreaX, scrollableAreaY } = getScrollableAreaForMode('pssm', logicalWidth, logicalHeight);

            const LABEL_WIDTH = CHAR_WIDTH * 0.5; // Labels are 1/2 width for PSSM
            const queryY = TICK_ROW_HEIGHT;
            const heatmapY = scrollableAreaY + GAP_HEIGHT;
            const NUM_AMINO_ACIDS = AMINO_ACIDS_ORDERED.length;
            // Use scaled row height from canvas data if available
            const aaRowHeight = _h.pssmCanvasData ? (_h.pssmCanvasData.aaRowHeight || SEQUENCE_ROW_HEIGHT) : SEQUENCE_ROW_HEIGHT;
            const heatmapHeight = NUM_AMINO_ACIDS * aaRowHeight;
            const heatmapX = LABEL_WIDTH;
            const boxWidth = CHAR_WIDTH * 0.5; // Boxes are 1/2 width
            const totalWidth = LABEL_WIDTH + (_h.displayedMSA.queryLength * boxWidth);

            // For export, render all positions; otherwise use visible range
            const startPos = forExport ? 0 : Math.floor(_h.scrollLeft / boxWidth);
            const endPos = forExport ? frequencies.length : Math.min(frequencies.length, startPos + Math.ceil((logicalWidth - scrollableAreaX) / boxWidth) + 1);
            const xOffsetStart = forExport ? heatmapX : heatmapX - (_h.scrollLeft % boxWidth);

            // Draw tick marks
            if (forExport) {
                // For export, draw all tick marks across full width
                drawTickMarks(ctx, logicalWidth, 0, boxWidth, LABEL_WIDTH, LABEL_WIDTH, logicalWidth);
            } else {
                drawTickMarks(ctx, logicalWidth, _h.scrollLeft, boxWidth, LABEL_WIDTH, LABEL_WIDTH, logicalWidth);
            }

            // Draw labels (1/2 width)
            for (let i = 0; i < NUM_AMINO_ACIDS; i++) {
                const aa = AMINO_ACIDS_ORDERED[i];
                const y = heatmapY + i * aaRowHeight;
                const dayhoffColor = getDayhoffColor(aa);

                ctx.fillStyle = `rgb(${dayhoffColor.r}, ${dayhoffColor.g}, ${dayhoffColor.b})`;
                ctx.fillRect(0, y, LABEL_WIDTH, aaRowHeight);

                ctx.fillStyle = '#000';
                ctx.font = '10px monospace';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(aa, LABEL_WIDTH / 2, y + aaRowHeight / 2);
            }

            // Draw heatmap
            let xOffset = xOffsetStart;
            for (let pos = startPos; pos < endPos && pos < frequencies.length; pos++) {
                const posData = frequencies[pos];

                for (let i = 0; i < NUM_AMINO_ACIDS; i++) {
                    const aa = AMINO_ACIDS_ORDERED[i];
                    const probability = posData[aa] || 0;
                    const y = heatmapY + i * aaRowHeight;

                    const white = { r: 255, g: 255, b: 255 };
                    const darkBlue = { r: 0, g: 0, b: 139 };
                    const finalR = Math.round(white.r + (darkBlue.r - white.r) * probability);
                    const finalG = Math.round(white.g + (darkBlue.g - white.g) * probability);
                    const finalB = Math.round(white.b + (darkBlue.b - white.b) * probability);

                    ctx.fillStyle = `rgb(${finalR}, ${finalG}, ${finalB})`;
                    ctx.fillRect(xOffset, y, boxWidth, aaRowHeight);
                }

                xOffset += boxWidth;
            }

            // Draw black boxes around wildtype (boxes are 1/2 width and height)
            const querySeqForBoxes = _h.displayedMSA.sequences.length > 0 ? _h.displayedMSA.sequences[0].sequence : '';
            ctx.strokeStyle = '#000';
            ctx.lineWidth = 1;
            let boxXOffset = xOffsetStart;
            for (let pos = startPos; pos < endPos && pos < frequencies.length; pos++) {
                const wildtypeAA = pos < querySeqForBoxes.length ? querySeqForBoxes[pos].toUpperCase() : null;
                if (wildtypeAA) {
                    const wildtypeIndex = AMINO_ACIDS_ORDERED.indexOf(wildtypeAA);
                    if (wildtypeIndex >= 0) {
                        const y = heatmapY + wildtypeIndex * aaRowHeight;
                        ctx.strokeRect(boxXOffset, y, boxWidth, aaRowHeight);
                    }
                }
                boxXOffset += boxWidth;
            }

            // Draw group boundaries
            ctx.strokeStyle = '#000';
            ctx.lineWidth = 2;
            for (const boundaryIdx of DAYHOFF_GROUP_BOUNDARIES) {
                const y = heatmapY + boundaryIdx * aaRowHeight;
                ctx.beginPath();
                ctx.moveTo(heatmapX, y);
                ctx.lineTo(heatmapX + (_h.displayedMSA.queryLength * boxWidth), y);
                ctx.stroke();
            }

            // Draw query sequence (boxes are 1/2 width, align with heatmap)
            if (_h.displayedMSA.sequences.length > 0) {
                const querySeq = _h.displayedMSA.sequences[0];
                // Use heatmapX instead of scrollableAreaX to ensure perfect alignment with heatmap boxes
                drawQuerySequence(ctx, totalWidth, queryY, queryRowHeight, querySeq, 0, heatmapX, 0, frequencies.length, LABEL_WIDTH, totalWidth, false, boxWidth);
            }
        }

    function renderLogoToContext(ctx, logicalWidth, logicalHeight, forExport) {
            if (!_h.displayedMSA) return;

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, logicalWidth, logicalHeight);

            const frequencies = computePositionFrequencies();
            if (!frequencies) return;

            const data = _h.useBitScore
                ? computeLogOddsScores(frequencies)
                : frequencies;
            if (!data) return;

            const queryRowHeight = CHAR_WIDTH;
            const { scrollableAreaX, scrollableAreaY } = getScrollableAreaForMode('logo', logicalWidth, logicalHeight);
            const LABEL_WIDTH = Y_AXIS_WIDTH;
            const LOGO_VERTICAL_PADDING = 12;
            const NUM_AMINO_ACIDS = AMINO_ACIDS_ORDERED.length;
            const aaRowHeight = CHAR_WIDTH;
            // Use scaled logo height from canvas data if available
            const originalLogoHeight = _h.logoCanvasData ? (_h.logoCanvasData.originalLogoHeight || (NUM_AMINO_ACIDS * CHAR_WIDTH * 0.5)) : (NUM_AMINO_ACIDS * CHAR_WIDTH * 0.5);
            const logoY = scrollableAreaY + LOGO_VERTICAL_PADDING;
            const queryY = logoY + originalLogoHeight;
            const effectiveLogoHeight = queryY - logoY;
            const tickY = queryY + queryRowHeight;

            // Calculate logo data (same as renderLogoCanvas)
            const logoData = [];
            let maxInfoContent = 0;

            if (_h.useBitScore) {
                const positionInfoContents = [];
                for (let pos = 0; pos < data.length; pos++) {
                    const posFreq = frequencies[pos];
                    let infoContent = 0;
                    const contributions = {};
                    for (const aa in posFreq) {
                        const freq = posFreq[aa];
                        if (freq > 0) {
                            const backgroundFreq = getBackgroundFrequency(aa);
                            const contribution = freq * Math.log2(freq / backgroundFreq);
                            if (contribution > 0) {
                                infoContent += contribution;
                                contributions[aa] = contribution;
                            }
                        }
                    }
                    positionInfoContents.push({ infoContent, contributions });
                    if (infoContent > maxInfoContent) {
                        maxInfoContent = infoContent;
                    }
                }
                for (let pos = 0; pos < positionInfoContents.length; pos++) {
                    const posInfo = positionInfoContents[pos];
                    const infoContent = posInfo.infoContent;
                    const contributions = posInfo.contributions;
                    const totalStackHeight = maxInfoContent > 0
                        ? (infoContent / maxInfoContent) * effectiveLogoHeight
                        : 0;
                    const letterHeights = {};
                    if (infoContent > 0) {
                        for (const aa in contributions) {
                            letterHeights[aa] = (contributions[aa] / infoContent) * totalStackHeight;
                        }
                    }
                    logoData.push({ infoContent, letterHeights, posData: data[pos] });
                }
            } else {
                for (let pos = 0; pos < frequencies.length; pos++) {
                    const posFreq = frequencies[pos];
                    const letterHeights = {};
                    let freqSum = 0;
                    for (const aa in posFreq) {
                        freqSum += posFreq[aa];
                    }
                    const normalizationFactor = freqSum > 0 ? 1 / freqSum : 1;
                    for (const aa in posFreq) {
                        letterHeights[aa] = (posFreq[aa] * normalizationFactor) * effectiveLogoHeight;
                    }
                    logoData.push({ infoContent: 0, letterHeights, posData: data[pos] });
                }
            }

            // Draw Y-axis
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, LABEL_WIDTH, logicalHeight);
            ctx.strokeStyle = '#333';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(LABEL_WIDTH, logoY - LOGO_VERTICAL_PADDING);
            ctx.lineTo(LABEL_WIDTH, queryY);
            ctx.stroke();

            // Y-axis labels
            const axisLabel = _h.useBitScore ? "Bits" : "Probability";
            const axisLabelY = (logoY - LOGO_VERTICAL_PADDING + queryY) / 2;
            ctx.save();
            ctx.translate(LABEL_WIDTH / 2 - 15, axisLabelY);
            ctx.rotate(-Math.PI / 2);
            ctx.fillStyle = '#333';
            ctx.font = '12px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(axisLabel, 0, 0);
            ctx.restore();

            // Y-axis ticks
            ctx.fillStyle = '#333';
            ctx.font = '10px sans-serif';
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            const tickValues = [];
            if (_h.useBitScore) {
                const maxVal = maxInfoContent > 0 ? maxInfoContent : 1;
                tickValues.push({ value: 0, label: '0' });
                if (maxVal > 0) {
                    tickValues.push({ value: maxVal / 2, label: (maxVal / 2).toFixed(1) });
                    tickValues.push({ value: maxVal, label: maxVal.toFixed(1) });
                }
            } else {
                tickValues.push({ value: 0, label: '0.0' });
                tickValues.push({ value: 0.5, label: '0.5' });
                tickValues.push({ value: 1.0, label: '1.0' });
            }

            const logoBottomY = queryY;
            const logoTopY = logoY;
            for (const tick of tickValues) {
                let yPos;
                if (_h.useBitScore) {
                    const maxVal = maxInfoContent > 0 ? maxInfoContent : 1;
                    yPos = logoBottomY - (tick.value / maxVal) * effectiveLogoHeight;
                } else {
                    yPos = logoBottomY - tick.value * effectiveLogoHeight;
                }
                ctx.fillText(tick.label, LABEL_WIDTH - 8, yPos);
                ctx.beginPath();
                ctx.moveTo(LABEL_WIDTH - 5, yPos);
                ctx.lineTo(LABEL_WIDTH, yPos);
                ctx.stroke();
            }

            // Draw stacked logo
            const startPos = forExport ? 0 : Math.floor(_h.scrollLeft / CHAR_WIDTH);
            const endPos = forExport ? logoData.length : Math.min(logoData.length, startPos + Math.ceil((logicalWidth - scrollableAreaX) / CHAR_WIDTH) + 1);
            let xOffset = forExport ? scrollableAreaX : scrollableAreaX - (_h.scrollLeft % CHAR_WIDTH);

            for (let pos = startPos; pos < endPos && pos < logoData.length; pos++) {
                const logoPos = logoData[pos];
                const letterHeights = logoPos.letterHeights;
                const aas = Object.keys(letterHeights).sort((a, b) => letterHeights[a] - letterHeights[b]);

                let currentY = queryY;
                for (const aa of aas) {
                    const h = letterHeights[aa];
                    if (h > 0) {
                        const color = getDayhoffColor(aa);
                        // drawScaledLetter takes x as left edge of cell (same as renderLogoCanvas)
                        drawScaledLetter(ctx, aa, xOffset, currentY, CHAR_WIDTH, h, `rgb(${color.r}, ${color.g}, ${color.b})`, null);
                        currentY -= h;
                    }
                }

                xOffset += CHAR_WIDTH;
            }

            // Draw black bar above query
            ctx.fillStyle = '#000';
            ctx.fillRect(scrollableAreaX, queryY, logicalWidth - scrollableAreaX, 1);

            // Draw query sequence
            if (_h.displayedMSA.sequences.length > 0) {
                const querySeq = _h.displayedMSA.sequences[0];
                // For export, ensure query sequence aligns with logo by using same xOffset calculation
                if (forExport) {
                    // Draw query sequence aligned with logo stacks
                    let queryXOffset = scrollableAreaX;
                    for (let pos = 0; pos < querySeq.sequence.length && pos < logoData.length; pos++) {
                        const aa = querySeq.sequence[pos];
                        const color = getDayhoffColor(aa);

                        ctx.fillStyle = `rgb(${color.r}, ${color.g}, ${color.b})`;
                        ctx.fillRect(queryXOffset, queryY, CHAR_WIDTH, queryRowHeight);

                        ctx.fillStyle = '#000';
                        ctx.font = '10px monospace';
                        ctx.textAlign = 'center';
                        ctx.textBaseline = 'middle';
                        ctx.fillText(aa, queryXOffset + CHAR_WIDTH / 2, queryY + queryRowHeight / 2);

                        queryXOffset += CHAR_WIDTH;
                    }
                } else {
                    drawQuerySequence(ctx, logicalWidth, queryY, queryRowHeight, querySeq, _h.scrollLeft, scrollableAreaX, startPos, endPos, LABEL_WIDTH, logicalWidth, false);
                }
            }

            // Draw tick marks
            drawTickMarks(ctx, logicalWidth, forExport ? 0 : _h.scrollLeft, CHAR_WIDTH, LABEL_WIDTH, LABEL_WIDTH, logicalWidth, tickY);
        }

    return {
        renderPSSMCanvas,
        renderLogoCanvas,
        renderCoverageCanvas,
        renderPSSMToContext,
        renderLogoToContext,
    };
    }

    return {
        LETTER_BASE_FONT,
        glyphMetricsCache,
        getGlyphMetrics,
        drawScaledLetter,
        SEQUENCE_ROW_HEIGHT,
        CHAR_WIDTH,
        NAME_COLUMN_WIDTH,
        Y_AXIS_WIDTH,
        TICK_ROW_HEIGHT,
        TICK_INTERVAL,
        TARGET_DPI,
        STANDARD_DPI,
        DPI_MULTIPLIER,
        SCROLLBAR_WIDTH,
        SCROLLBAR_PADDING,
        SCROLLBAR_TRACK_COLOR,
        SCROLLBAR_THUMB_COLOR,
        SCROLLBAR_THUMB_COLOR_NO_SCROLL,
        MIN_CANVAS_WIDTH,
        DEFAULT_COVERAGE_HEIGHT,
        clearCanvas,
        getCanvasPositionFromMouse,
        truncateSequenceName,
        getCharWidthForMode,
        getContainerDimensions,
        getMSAStageDimensions,
        getLogicalCanvasDimensions,
        getScrollableAreaForMode,
        getScrollableAreaDimensions,
        CHAIN_RULE_COLOR,
        CHAIN_LABEL_COLOR,
        CHAIN_LABEL_FONT,
        CHAIN_LABEL_PAD,
        chainLabelPlacements,
        drawChainBoundaries,
        truncateText,
        drawSequenceLabel,
        downloadFile,
        ensureValidDimensions,
        clampMin,
        ensurePositive,
        createCanvasElement,
        createCanvasContainer,
        createResizeHandle,
        recalculateScaleFactors,
        createViewRenderers,
    };
})();
