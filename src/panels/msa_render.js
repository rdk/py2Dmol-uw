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
    };
})();
