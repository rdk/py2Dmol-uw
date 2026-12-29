// ============================================================================
// src/panels/msa_views.js
// -----------------------
// AI Context: MSA VIEW BUILDERS, CANVAS RENDER, FREQUENCIES & SUBSETTING
// Split out of src/panels/msa.js via the _h host-bridge factory.
// ============================================================================
const _py2dmolMsaViews = (function () {
'use strict';
return function (_h) {

    function buildSelectionMask(sourceMSAData, chains, msaSelectedPositions) {
        if (!sourceMSAData || !sourceMSAData.sequences || sourceMSAData.sequences.length === 0) {
            return sourceMSAData;
        }

        const queryLength = sourceMSAData.queryLength || sourceMSAData.querySequence?.length || 0;
        const selectionMask = new Array(queryLength);

        // If null or undefined, all positions are selected (default mode)
        if (msaSelectedPositions === null || msaSelectedPositions === undefined) {
            selectionMask.fill(true);
        } else if (msaSelectedPositions.size === 0) {
            // Empty Map - dim everything (Hide All was clicked)
            selectionMask.fill(false);
        } else {
            // Check each position - show if at least one chain has it selected
            for (let pos = 0; pos < queryLength; pos++) {
                if (!chains || chains.length === 0) {
                    selectionMask[pos] = true;
                    continue;
                }

                let isSelected = false;
                for (const chainId of chains) {
                    const chainSelected = msaSelectedPositions.get(chainId);
                    if (chainSelected && chainSelected.has(pos)) {
                        isSelected = true;
                        break; // Early exit optimization
                    }
                }
                selectionMask[pos] = isSelected;
            }
        }

        return {
            ...sourceMSAData,
            selectionMask
        };
    }

    function renderMSACanvas() {
        if (!_h.msaCanvasData || !_h.displayedMSA) return;

        const { canvas, ctx } = _h.msaCanvasData;
        if (!canvas || !ctx) return;

        const { logicalWidth, logicalHeight } = _h.getLogicalCanvasDimensions(canvas);
        _h.clearCanvas(ctx, logicalWidth, logicalHeight);

        _h.clampScrollTop(logicalHeight);
        const visibleRange = _h.getVisibleSequenceRange(logicalHeight);
        _h.visibleSequenceStart = visibleRange.start;
        _h.visibleSequenceEnd = visibleRange.end;

        const MSA_CHAR_WIDTH = _h.getCharWidthForMode('msa');
        const { scrollableAreaX, scrollableAreaY, scrollableAreaWidth, scrollableAreaHeight } =
            _h.getScrollableAreaForMode('msa', logicalWidth, logicalHeight);

        const queryRowHeight = _h.SEQUENCE_ROW_HEIGHT;
        const queryY = _h.TICK_ROW_HEIGHT;

        // Draw fixed name column background
        ctx.fillStyle = '#f0f0f0';
        ctx.fillRect(0, 0, _h.NAME_COLUMN_WIDTH, logicalHeight);
        ctx.strokeStyle = '#ccc';
        ctx.lineWidth = 1;
        // Draw stroke at the right edge of name column, not overlapping text area
        ctx.beginPath();
        ctx.moveTo(_h.NAME_COLUMN_WIDTH, 0);
        ctx.lineTo(_h.NAME_COLUMN_WIDTH, logicalHeight);
        ctx.stroke();

        // Draw tick marks (background will be redrawn after labels to cover them)
        _h.drawTickMarks(ctx, logicalWidth, _h.scrollLeft, MSA_CHAR_WIDTH, scrollableAreaX, scrollableAreaX, logicalWidth);

        // Calculate visible position range
        const visibleStartPos = Math.floor(_h.scrollLeft / MSA_CHAR_WIDTH);
        const visibleEndPos = Math.min(_h.displayedMSA.queryLength, visibleStartPos + Math.ceil(scrollableAreaWidth / MSA_CHAR_WIDTH) + 1);

        // Draw visible sequences (virtual scrolling)
        // Calculate Y position based on actual sequence index to prevent jumping
        // Sequence 1 starts at scrollableAreaY when scrollTop = 0
        // As we scroll down (scrollTop increases), sequences move up

        // Pre-calculate constants for performance
        const minX = scrollableAreaX;
        const maxX = logicalWidth - _h.SCROLLBAR_WIDTH;
        const scrollLeftMod = _h.scrollLeft % MSA_CHAR_WIDTH;
        const halfCharWidth = MSA_CHAR_WIDTH / 2;
        const halfRowHeight = _h.SEQUENCE_ROW_HEIGHT / 2;

        // Get selection data and chain mappings for dimming
        // null = all selected (no dimming), Map = selection data, undefined = not initialized
        const { positions: msaSelectedPositions, chains: chainsForMSA } = _h.getSelectionState();

        // Label rendering options
        const labelOptions = {
            padding: 8,
            fontSize: 12,
            fontFamily: 'monospace',
            textColor: '#333'
        };

        // Draw labels for visible sequences (same visibility as sequences - can go under query and tick bar)
        for (let i = _h.visibleSequenceStart; i < _h.visibleSequenceEnd && i < _h.displayedMSA.sequences.length; i++) {
            if (i === 0) continue; // Skip query (drawn separately)

            const seq = _h.displayedMSA.sequences[i];
            // Calculate Y based on actual sequence index and scrollTop
            // Sequence i (where i >= 1) should be at: scrollableAreaY + (i-1) * rowHeight - scrollTop
            const y = scrollableAreaY + (i - 1) * _h.SEQUENCE_ROW_HEIGHT - _h.scrollTop;

            // Draw labels that are visible on canvas (same check as sequences)
            // Labels can go under query and tick bar - they will be covered by white backgrounds
            if (y + _h.SEQUENCE_ROW_HEIGHT >= 0 && y <= logicalHeight) {
                _h.drawSequenceLabel(ctx, seq.name, y, _h.SEQUENCE_ROW_HEIGHT, _h.NAME_COLUMN_WIDTH, labelOptions);
            }

            // Draw sequence
            let xOffset = scrollableAreaX - scrollLeftMod;

            // Set text properties for amino acids once per sequence
            ctx.font = '10px monospace';
            ctx.textAlign = 'center';

            for (let pos = visibleStartPos; pos < visibleEndPos && pos < seq.sequence.length; pos++) {
                if (xOffset + MSA_CHAR_WIDTH < minX) {
                    xOffset += MSA_CHAR_WIDTH;
                    continue;
                }
                if (xOffset >= maxX) break;

                const aa = seq.sequence[pos];
                const color = _h.getDayhoffColor(aa);
                let r = color.r, g = color.g, b = color.b;

                // Apply dimming if this position is not selected
                const dimFactor = 0.3;
                const isSelected = !_h.displayedMSA.selectionMask || _h.displayedMSA.selectionMask[pos];
                if (!isSelected) {
                    r = Math.round(r * dimFactor + 255 * (1 - dimFactor));
                    g = Math.round(g * dimFactor + 255 * (1 - dimFactor));
                    b = Math.round(b * dimFactor + 255 * (1 - dimFactor));
                }

                // Draw cell with clipping
                if (xOffset + MSA_CHAR_WIDTH >= minX && xOffset < maxX) {
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(minX, scrollableAreaY, maxX - minX, scrollableAreaHeight);
                    ctx.clip();

                    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                    ctx.fillRect(xOffset, y, MSA_CHAR_WIDTH, _h.SEQUENCE_ROW_HEIGHT);

                    ctx.fillStyle = '#000';
                    ctx.globalAlpha = isSelected ? 1.0 : 0.4; // Dim text too
                    ctx.fillText(aa, xOffset + halfCharWidth, y + halfRowHeight);
                    ctx.globalAlpha = 1.0;

                    ctx.restore();
                }

                xOffset += MSA_CHAR_WIDTH;
            }
        }

        // Redraw tick bar background to cover any labels that scrolled up into it
        // This provides a natural hiding space for labels
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, queryY - _h.TICK_ROW_HEIGHT, logicalWidth, _h.TICK_ROW_HEIGHT);
        // Redraw tick marks on top
        _h.drawTickMarks(ctx, logicalWidth, _h.scrollLeft, MSA_CHAR_WIDTH, scrollableAreaX, scrollableAreaX, logicalWidth, queryY - _h.TICK_ROW_HEIGHT);

        // Draw query sequence (on top - must be drawn last to appear above other labels)
        if (_h.displayedMSA.sequences.length > 0) {
            const querySeq = _h.displayedMSA.sequences[0];

            // White background for query row - covers name column too
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, queryY, logicalWidth, queryRowHeight);

            // Draw query label using the same function as other labels (drawn last so it's on top)
            _h.drawSequenceLabel(ctx, querySeq.name, queryY, queryRowHeight, _h.NAME_COLUMN_WIDTH, labelOptions);

            // Draw query sequence
            let xOffset = scrollableAreaX - (_h.scrollLeft % MSA_CHAR_WIDTH);
            const minX = scrollableAreaX;
            const maxX = logicalWidth - _h.SCROLLBAR_WIDTH;

            for (let pos = visibleStartPos; pos < visibleEndPos && pos < querySeq.sequence.length; pos++) {
                if (xOffset + MSA_CHAR_WIDTH < minX) {
                    xOffset += MSA_CHAR_WIDTH;
                    continue;
                }
                if (xOffset >= maxX) break;

                const aa = querySeq.sequence[pos];
                const color = _h.getDayhoffColor(aa);
                let r = color.r, g = color.g, b = color.b;

                // Apply dimming if this position is not selected
                const dimFactor = 0.3;
                const isSelected = !_h.displayedMSA.selectionMask || _h.displayedMSA.selectionMask[pos];
                if (!isSelected) {
                    r = Math.round(r * dimFactor + 255 * (1 - dimFactor));
                    g = Math.round(g * dimFactor + 255 * (1 - dimFactor));
                    b = Math.round(b * dimFactor + 255 * (1 - dimFactor));
                }

                // Draw cell with clipping
                if (xOffset + MSA_CHAR_WIDTH >= minX && xOffset < maxX) {
                    ctx.save();
                    ctx.beginPath();
                    ctx.rect(minX, queryY, maxX - minX, queryRowHeight);
                    ctx.clip();

                    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                    ctx.fillRect(xOffset, queryY, MSA_CHAR_WIDTH, queryRowHeight);

                    ctx.fillStyle = '#000';
                    ctx.font = '10px monospace';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.globalAlpha = isSelected ? 1.0 : 0.4; // Dim text too
                    ctx.fillText(aa, xOffset + MSA_CHAR_WIDTH / 2, queryY + queryRowHeight / 2);
                    ctx.globalAlpha = 1.0;

                    ctx.restore();
                }

                xOffset += MSA_CHAR_WIDTH;
            }

            // Draw underline
            ctx.strokeStyle = '#333';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(0, queryY + queryRowHeight);
            ctx.lineTo(logicalWidth, queryY + queryRowHeight);
            ctx.stroke();
        }

        // The chain boundaries, full height over the rows - drawn after the
        // residues so the rule is not painted over by the cell it falls on,
        // and before the scrollbars so it does not cross them.
        const chainBlocks = _h.activeChainBlocks();
        if (chainBlocks) {
            _h.drawChainBoundaries(ctx, {
                blocks: chainBlocks,
                xOf: (col) => scrollableAreaX - _h.scrollLeft + col * MSA_CHAR_WIDTH,
                top: queryY,
                bottom: scrollableAreaY + scrollableAreaHeight,
                minX: scrollableAreaX,
                maxX: logicalWidth - _h.SCROLLBAR_WIDTH
            });
        }

        // Draw custom scrollbars on canvas
        drawScrollbars(ctx, logicalWidth, logicalHeight, scrollableAreaX, scrollableAreaY, scrollableAreaWidth, scrollableAreaHeight);
    }

    function drawScrollbars(ctx, canvasWidth, canvasHeight, scrollableAreaX, scrollableAreaY, scrollableAreaWidth, scrollableAreaHeight) {
        if (!_h.msaCanvasData || !_h.displayedMSA) return;

        // Calculate scrollable content dimensions
        const totalScrollableHeight = (_h.displayedMSA.sequences.length - 1) * _h.SEQUENCE_ROW_HEIGHT;
        const MSA_CHAR_WIDTH = _h.getCharWidthForMode('msa');
        const totalScrollableWidth = _h.displayedMSA.queryLength * MSA_CHAR_WIDTH;

        // Vertical scrollbar
        const maxScroll = Math.max(0, totalScrollableHeight - scrollableAreaHeight);
        const scrollRatio = maxScroll > 0 ? _h.scrollTop / maxScroll : 0;
        const vScrollbarHeight = scrollableAreaHeight;
        const thumbHeight = Math.max(20, (vScrollbarHeight / totalScrollableHeight) * vScrollbarHeight);
        const thumbY = scrollableAreaY + scrollRatio * (vScrollbarHeight - thumbHeight);
        const vScrollbarX = canvasWidth - _h.SCROLLBAR_WIDTH;

        // Draw vertical scrollbar track
        ctx.fillStyle = _h.SCROLLBAR_TRACK_COLOR;
        ctx.fillRect(vScrollbarX, scrollableAreaY, _h.SCROLLBAR_WIDTH, vScrollbarHeight);

        // Draw vertical scrollbar thumb
        if (maxScroll > 0) {
            ctx.fillStyle = _h.SCROLLBAR_THUMB_COLOR;
            ctx.fillRect(vScrollbarX + _h.SCROLLBAR_PADDING, thumbY, _h.SCROLLBAR_WIDTH - _h.SCROLLBAR_PADDING * 2, thumbHeight);
        } else {
            ctx.fillStyle = _h.SCROLLBAR_THUMB_COLOR_NO_SCROLL;
            ctx.fillRect(vScrollbarX + _h.SCROLLBAR_PADDING, scrollableAreaY, _h.SCROLLBAR_WIDTH - _h.SCROLLBAR_PADDING * 2, vScrollbarHeight);
        }

        // Horizontal scrollbar
        const maxScrollX = Math.max(0, totalScrollableWidth - scrollableAreaWidth);
        const scrollRatioX = maxScrollX > 0 ? _h.scrollLeft / maxScrollX : 0;
        const hScrollbarWidth = scrollableAreaWidth;
        const thumbWidth = Math.max(20, (hScrollbarWidth / totalScrollableWidth) * hScrollbarWidth);
        const thumbX = scrollableAreaX + scrollRatioX * (hScrollbarWidth - thumbWidth);
        const hScrollbarY = canvasHeight - _h.SCROLLBAR_WIDTH;

        // Draw white box over name column at bottom
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, hScrollbarY, scrollableAreaX, _h.SCROLLBAR_WIDTH);

        // Draw position range info
        if (_h.displayedMSA && _h.displayedMSA.queryLength > 0) {
            const visibleStartPos = Math.floor(_h.scrollLeft / MSA_CHAR_WIDTH);
            const visibleEndPos = Math.min(_h.displayedMSA.queryLength, visibleStartPos + Math.ceil(scrollableAreaWidth / MSA_CHAR_WIDTH));
            const positionText = `${visibleStartPos + 1}-${visibleEndPos} / ${_h.displayedMSA.queryLength}`;

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, hScrollbarY, scrollableAreaX, _h.SCROLLBAR_WIDTH);
            ctx.strokeStyle = '#999';
            ctx.lineWidth = 1;
            ctx.strokeRect(0, hScrollbarY, scrollableAreaX, _h.SCROLLBAR_WIDTH);

            ctx.fillStyle = '#333';
            ctx.font = '11px monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(positionText, scrollableAreaX / 2, hScrollbarY + _h.SCROLLBAR_WIDTH / 2);
        }

        // Draw horizontal scrollbar track
        ctx.fillStyle = _h.SCROLLBAR_TRACK_COLOR;
        ctx.fillRect(scrollableAreaX, hScrollbarY, hScrollbarWidth, _h.SCROLLBAR_WIDTH);

        // Draw horizontal scrollbar thumb
        if (maxScrollX > 0) {
            ctx.fillStyle = _h.SCROLLBAR_THUMB_COLOR;
            ctx.fillRect(thumbX, hScrollbarY + _h.SCROLLBAR_PADDING, thumbWidth, _h.SCROLLBAR_WIDTH - _h.SCROLLBAR_PADDING * 2);
        } else {
            ctx.fillStyle = _h.SCROLLBAR_THUMB_COLOR_NO_SCROLL;
            ctx.fillRect(scrollableAreaX, hScrollbarY + _h.SCROLLBAR_PADDING, hScrollbarWidth, _h.SCROLLBAR_WIDTH - _h.SCROLLBAR_PADDING * 2);
        }
    }

    function computePositionFrequencies() {
        if (!_h.displayedMSA) return null;

        // Check if already computed and stored in displayedMSA
        if (_h.displayedMSA.frequencies) {
            return _h.displayedMSA.frequencies;
        }

        const frequencies = [];
        const queryLength = _h.displayedMSA.queryLength;
        const numSequences = _h.displayedMSA.sequences.length;

        // Amino acid code mapping to array index
        const aaCodeMap = {
            'A': 0, 'R': 1, 'N': 2, 'D': 3, 'C': 4, 'Q': 5, 'E': 6, 'G': 7, 'H': 8,
            'I': 9, 'L': 10, 'K': 11, 'M': 12, 'F': 13, 'P': 14, 'S': 15, 'T': 16,
            'W': 17, 'Y': 18, 'V': 19
        };
        const aaCodes = ['A', 'R', 'N', 'D', 'C', 'Q', 'E', 'G', 'H', 'I', 'L', 'K', 'M', 'F', 'P', 'S', 'T', 'W', 'Y', 'V'];

        // Pre-extract all sequence strings to avoid repeated property access
        const sequenceStrings = new Array(numSequences);
        const sequenceLengths = new Uint16Array(numSequences);
        for (let seqIdx = 0; seqIdx < numSequences; seqIdx++) {
            const seqStr = _h.displayedMSA.sequences[seqIdx].sequence;
            sequenceStrings[seqIdx] = seqStr;
            sequenceLengths[seqIdx] = seqStr.length;
        }

        // Character code lookup table for fast AA code mapping
        const charCodeToAACode = new Int8Array(128);
        charCodeToAACode.fill(-1);
        charCodeToAACode[65] = 0; charCodeToAACode[97] = 0;  // A/a
        charCodeToAACode[82] = 1; charCodeToAACode[114] = 1; // R/r
        charCodeToAACode[78] = 2; charCodeToAACode[110] = 2; // N/n
        charCodeToAACode[68] = 3; charCodeToAACode[100] = 3; // D/d
        charCodeToAACode[67] = 4; charCodeToAACode[99] = 4;  // C/c
        charCodeToAACode[81] = 5; charCodeToAACode[113] = 5; // Q/q
        charCodeToAACode[69] = 6; charCodeToAACode[101] = 6; // E/e
        charCodeToAACode[71] = 7; charCodeToAACode[103] = 7; // G/g
        charCodeToAACode[72] = 8; charCodeToAACode[104] = 8; // H/h
        charCodeToAACode[73] = 9; charCodeToAACode[105] = 9; // I/i
        charCodeToAACode[76] = 10; charCodeToAACode[108] = 10; // L/l
        charCodeToAACode[75] = 11; charCodeToAACode[107] = 11; // K/k
        charCodeToAACode[77] = 12; charCodeToAACode[109] = 12; // M/m
        charCodeToAACode[70] = 13; charCodeToAACode[102] = 13; // F/f
        charCodeToAACode[80] = 14; charCodeToAACode[112] = 14; // P/p
        charCodeToAACode[83] = 15; charCodeToAACode[115] = 15; // S/s
        charCodeToAACode[84] = 16; charCodeToAACode[116] = 16; // T/t
        charCodeToAACode[87] = 17; charCodeToAACode[119] = 17; // W/w
        charCodeToAACode[89] = 18; charCodeToAACode[121] = 18; // Y/y
        charCodeToAACode[86] = 19; charCodeToAACode[118] = 19; // V/v

        for (let pos = 0; pos < queryLength; pos++) {
            // Use typed array for counts (faster than object)
            const counts = new Uint32Array(20);
            let total = 0;

            // Count amino acids at this position - optimized inner loop
            for (let seqIdx = 0; seqIdx < numSequences; seqIdx++) {
                if (pos < sequenceLengths[seqIdx]) {
                    const charCode = sequenceStrings[seqIdx].charCodeAt(pos);
                    // Fast lookup: skip gaps (45='-') and X (88='X', 120='x')
                    if (charCode !== 45 && charCode !== 88 && charCode !== 120) {
                        const code = charCodeToAACode[charCode];
                        if (code >= 0) {
                            counts[code]++;
                            total++;
                        }
                    }
                }
            }

            // Build frequency object
            const freq = {};
            const invTotal = total > 0 ? 1 / total : 0;
            for (let i = 0; i < 20; i++) {
                if (counts[i] > 0) {
                    freq[aaCodes[i]] = counts[i] * invTotal;
                }
            }
            frequencies.push(freq);
        }

        // Store in displayedMSA for persistence
        _h.displayedMSA.frequencies = frequencies;

        return frequencies;
    }

    function computeLogOddsScores(frequencies) {
        if (!frequencies) return null;

        // Check if already computed and stored in displayedMSA
        if (_h.displayedMSA && _h.displayedMSA.logOdds) {
            return _h.displayedMSA.logOdds;
        }

        const logOdds = [];
        for (const freq of frequencies) {
            const logOddsPos = {};
            for (const aa in freq) {
                const backgroundFreq = _h.getBackgroundFrequency(aa);
                logOddsPos[aa] = Math.log2(freq[aa] / backgroundFreq);
            }
            logOdds.push(logOddsPos);
        }

        // Store in displayedMSA for persistence
        if (_h.displayedMSA) {
            _h.displayedMSA.logOdds = logOdds;
        }
        return logOdds;
    }

    function getCanvasDataForMode(mode) {
        if (mode === 'msa') return _h.msaCanvasData;
        if (mode === 'pssm') return _h.pssmCanvasData;
        if (mode === 'logo') return _h.logoCanvasData;
        if (mode === 'coverage') return _h.coverageCanvasData;
        return null;
    }

    function setCanvasVisibility(currentMode) {
        if (_h.msaCanvasData?.container) {
            _h.msaCanvasData.container.style.display = currentMode === 'msa' ? 'block' : 'none';
        }
        if (_h.pssmCanvasData?.container) {
            _h.pssmCanvasData.container.style.display = currentMode === 'pssm' ? 'block' : 'none';
        }
        if (_h.logoCanvasData?.container) {
            _h.logoCanvasData.container.style.display = currentMode === 'logo' ? 'block' : 'none';
        }
        if (_h.coverageCanvasData?.container) {
            _h.coverageCanvasData.container.style.display = currentMode === 'coverage' ? 'block' : 'none';
        }
    }

    function getRenderFunction(mode) {
        if (mode === 'msa' && typeof renderMSACanvas === 'function') return renderMSACanvas;
        if (mode === 'pssm' && typeof _h.renderPSSMCanvas === 'function') return _h.renderPSSMCanvas;
        if (mode === 'logo' && typeof _h.renderLogoCanvas === 'function') return _h.renderLogoCanvas;
        if (mode === 'coverage' && typeof _h.renderCoverageCanvas === 'function') return _h.renderCoverageCanvas;
        return null;
    }

    function createViewCanvas(mode, config) {
        const DEFAULT_CONTAINER_PADDING = 12;
        const { viewElementId, calculateDimensions, additionalCanvasData } = config;
        const hasCustomPadding = typeof config.contentPadding === 'number' && Number.isFinite(config.contentPadding);
        const resolvedPadding = Math.max(0, hasCustomPadding ? config.contentPadding : DEFAULT_CONTAINER_PADDING);

        const viewEl = document.getElementById(viewElementId);
        if (!viewEl) {
            console.warn('MSA Viewer: View element not found');
            return null;
        }
        if (!_h.displayedMSA) {
            console.warn('MSA Viewer: No MSA data available');
            return null;
        }

        // Check if canvas already exists for this mode - reuse if possible
        const existing = getCanvasDataForMode(mode);
        if (existing?.canvas?.parentElement) {
            // Reuse existing canvas, just update dimensions
            setCanvasVisibility(mode);
            existing.container.style.visibility = 'visible';

            const dimensions = _h.ensureValidDimensions(calculateDimensions());
            const { canvasWidth, canvasHeight } = dimensions;

            // Canvas already exists, return it
            return {
                canvas: existing.canvas,
                container: existing.container,
                canvasData: existing,
                dimensions: { ...dimensions, canvasWidth, canvasHeight }
            };
        }

        // New canvas - ensure stage is visible and positioned before calculating dimensions
        viewEl.classList.remove('hidden');
        viewEl.style.position = viewEl.style.position || 'relative';

        // Force layout recalculation to ensure stage has dimensions BEFORE clearing
        void viewEl.offsetHeight; // Force reflow

        // Calculate dimensions BEFORE clearing (stage still has content/height)
        const dimensions = _h.ensureValidDimensions(calculateDimensions());
        const { canvasWidth, canvasHeight, totalWidth, totalHeight } = dimensions;

        // Clear only canvases for this mode, not all canvases
        // This preserves canvases for other modes
        const existingForThisMode = getCanvasDataForMode(mode);
        const parentEl = viewEl.parentElement || viewEl;

        if (existingForThisMode?.container?.parentElement) {
            // Remove only the canvas for this mode if it exists
            existingForThisMode.container.parentElement.removeChild(existingForThisMode.container);
        }
        // Also remove any orphaned canvas containers (safety check)
        // Containers are appended to parentEl, so search there
        const existingContainers = parentEl.querySelectorAll('.msa-canvas');
        existingContainers.forEach(container => {
            // Only remove if it's not associated with any canvas data
            const isOrphaned = !Array.from(container.querySelectorAll('canvas')).some(canvas => {
                return (_h.msaCanvasData?.canvas === canvas) ||
                    (_h.pssmCanvasData?.canvas === canvas) ||
                    (_h.logoCanvasData?.canvas === canvas) ||
                    (_h.coverageCanvasData?.canvas === canvas);
            });
            if (isOrphaned) {
                container.parentElement?.removeChild(container);
            }
        });

        // Create canvas container - ensure minimum width of 948px, the layout width
        const minWidth = _h.MIN_CANVAS_WIDTH;
        const finalWidth = _h.clampMin(canvasWidth > 0 ? canvasWidth : minWidth, minWidth);
        const container = _h.createCanvasContainer(finalWidth, canvasHeight);
        if (mode) {
            container.dataset.mode = mode;
            container.classList.add(`msa-canvas--${mode}`);
        }
        container.style.padding = `${resolvedPadding}px`;

        // Create canvas element - account for padding (2 * resolvedPadding)
        const paddingToSubtract = resolvedPadding * 2;
        const minContentWidth = Math.max(1, minWidth - paddingToSubtract);
        const canvasContentWidth = Math.max(minContentWidth, finalWidth - paddingToSubtract);
        const canvas = _h.createCanvasElement(canvasContentWidth, canvasHeight, _h.DPI_MULTIPLIER);

        container.appendChild(canvas);
        container.appendChild(_h.createResizeHandle());

        // Append canvas container outside the buttons container (as sibling)
        (viewEl.parentElement || viewEl).appendChild(container);

        // Set visibility for all canvases
        setCanvasVisibility(mode);

        const canvasData = {
            canvas,
            ctx: canvas.getContext('2d'),
            container,
            totalWidth,
            contentPadding: resolvedPadding,
            ...(totalHeight !== undefined && { totalHeight }),
            ...additionalCanvasData
        };
        canvasData.ctx.scale(_h.DPI_MULTIPLIER, _h.DPI_MULTIPLIER);

        // Setup resize observer to update canvas when container is resized
        if (window.ResizeObserver) {
            const resizeObserver = new ResizeObserver(entries => {
                for (const entry of entries) {
                    const { width, height } = entry.contentRect;
                    if (width > 0 && height > 0) {
                        // Update canvas backing store to match container size
                        const newCanvasWidth = _h.ensurePositive(Math.floor(width * _h.DPI_MULTIPLIER));
                        const newCanvasHeight = _h.ensurePositive(Math.floor(height * _h.DPI_MULTIPLIER));

                        if (canvas.width !== newCanvasWidth || canvas.height !== newCanvasHeight) {
                            canvas.width = newCanvasWidth;
                            canvas.height = newCanvasHeight;
                            // Get fresh context after resize
                            canvasData.ctx = canvas.getContext('2d');
                            canvasData.ctx.scale(_h.DPI_MULTIPLIER, _h.DPI_MULTIPLIER);

                            // Ensure canvas CSS fills container
                            canvas.style.width = '100%';
                            canvas.style.height = '100%';

                            // Recalculate scale factors for PSSM and Logo modes
                            _h.recalculateScaleFactors(mode, height, canvasData);

                            // For coverage mode, recalculate sequence row height based on new height
                            if (mode === 'coverage' && canvasData.sequencesWithIdentity) {
                                const COVERAGE_LINE_HEIGHT = canvasData.COVERAGE_LINE_HEIGHT || 30;
                                const TICK_ROW_HEIGHT_COVERAGE = canvasData.TICK_ROW_HEIGHT_COVERAGE || 20;
                                const numSequences = canvasData.numSequences || canvasData.sequencesWithIdentity.length;
                                const availableHeatmapHeight = height - COVERAGE_LINE_HEIGHT - TICK_ROW_HEIGHT_COVERAGE;
                                canvasData.sequenceRowHeight = Math.max(0.5, availableHeatmapHeight / numSequences);
                            }

                            // Invalidate cached scroll extents and clamp to new bounds
                            if (_h.activeInteractionManager) {
                                _h.activeInteractionManager._invalidateCache();
                            }
                            const charWidth = _h.getCharWidthForMode(mode);
                            if (mode !== 'coverage') {
                                _h.clampScrollLeft(width, charWidth);
                                _h.clampScrollTop(height);
                            }

                            // Re-render the canvas
                            const renderFn = getRenderFunction(mode);
                            if (renderFn) renderFn();
                        }
                    }
                }
            });
            resizeObserver.observe(container);
            // Store observer for cleanup if needed
            canvasData.resizeObserver = resizeObserver;
        }

        return { canvas, container, canvasData, dimensions };
    }

    function buildMSAView() {
        const MSA_CHAR_WIDTH = _h.getCharWidthForMode('msa');
        const totalWidth = _h.NAME_COLUMN_WIDTH + (_h.displayedMSA.queryLength * MSA_CHAR_WIDTH);
        const totalHeight = (_h.displayedMSA.sequences.length + 1) * _h.SEQUENCE_ROW_HEIGHT;

        // Calculate canvas dimensions
        const { width: containerWidth, height: containerHeight } = _h.getContainerDimensions();

        const result = createViewCanvas('msa', {
            viewElementId: 'msa-buttons',
            calculateDimensions: () => ({
                canvasWidth: containerWidth,
                canvasHeight: containerHeight,
                totalWidth: totalWidth,
                totalHeight: totalHeight
            })
        });

        if (!result) return;

        const { canvas, canvasData } = result;
        _h.msaCanvasData = canvasData;

        // Ensure canvas is visible when reusing
        if (canvasData.container) {
            canvasData.container.style.display = 'block';
            canvasData.container.style.visibility = 'visible';
        }

        _h.clampScrollTop(result.dimensions.canvasHeight);
        _h.clampScrollLeft(result.dimensions.canvasWidth, MSA_CHAR_WIDTH);

        // Cleanup previous interaction manager if exists
        if (_h.activeInteractionManager) {
            _h.activeInteractionManager.cleanup();
        }

        // Setup interaction manager with MSA-specific configuration
        const interactionConfig = {
            charWidth: MSA_CHAR_WIDTH,
            supportsVerticalScroll: true,
            clampScrollTop: (h) => _h.clampScrollTop(h),
            getScrollableArea: (w, h) => _h.getScrollableAreaForMode('msa', w, h),
            getScrollLimits: (w, h) => _h.getScrollLimitsForMode('msa', MSA_CHAR_WIDTH, w, h)
        };

        _h.activeInteractionManager = new _h.ViewInteractionManager(canvas, 'msa', interactionConfig);
        _h.activeInteractionManager.setupWheelScrolling();
        _h.activeInteractionManager.setupPointerInteractions();

        // Always render - even if canvas was reused, ensure it's drawn
        renderMSACanvas();
    }

    function buildPSSMView() {
        const LABEL_WIDTH = _h.CHAR_WIDTH * 0.5; // Labels are 1/2 width for PSSM
        const boxWidth = _h.CHAR_WIDTH * 0.5; // Boxes are 1/2 width
        const totalWidth = LABEL_WIDTH + (_h.displayedMSA.queryLength * boxWidth);
        const { width: containerWidth } = _h.getContainerDimensions();
        const canvasWidth = Math.max(_h.MIN_CANVAS_WIDTH, containerWidth);

        // DYNAMIC HEIGHT for PSSM mode - scale based on container height
        const queryRowHeight = _h.CHAR_WIDTH;
        const NUM_AMINO_ACIDS = _h.AMINO_ACIDS_ORDERED.length;
        const baseAaRowHeight = _h.SEQUENCE_ROW_HEIGHT; // Base height for MSA characters
        const baseHeatmapHeight = NUM_AMINO_ACIDS * baseAaRowHeight;

        // Get container height for scaling
        const { height: containerHeight } = _h.getContainerDimensions();

        // Calculate available height for heatmap
        const fixedElementsHeight = _h.TICK_ROW_HEIGHT + queryRowHeight + _h.SCROLLBAR_WIDTH;
        const availableHeatmapHeight = containerHeight ?
            _h.ensurePositive(containerHeight - fixedElementsHeight) :
            baseHeatmapHeight;

        // Calculate scale factor, but never let rows shrink below MSA character height
        const pssmScaleFactor = Math.max(1, availableHeatmapHeight / baseHeatmapHeight);
        const aaRowHeight = baseAaRowHeight * pssmScaleFactor;
        const heatmapHeight = NUM_AMINO_ACIDS * aaRowHeight;
        const canvasHeight = _h.TICK_ROW_HEIGHT + queryRowHeight + heatmapHeight + _h.SCROLLBAR_WIDTH;

        const result = createViewCanvas('pssm', {
            viewElementId: 'msa-buttons',
            calculateDimensions: () => ({
                canvasWidth: canvasWidth,
                canvasHeight: canvasHeight,
                totalWidth: totalWidth
            }),
            additionalCanvasData: {
                canvasWidth: containerWidth,
                totalHeight: canvasHeight,
                pssmScaleFactor: pssmScaleFactor,
                aaRowHeight: aaRowHeight
            }
        });

        if (!result) return;

        const { canvas, container, canvasData } = result;
        _h.pssmCanvasData = canvasData;

        _h.clampScrollLeft(result.dimensions.canvasWidth, boxWidth);

        // Cleanup previous interaction manager if exists
        if (_h.activeInteractionManager) {
            _h.activeInteractionManager.cleanup();
        }

        // Setup interaction manager with PSSM-specific configuration
        const interactionConfig = {
            charWidth: boxWidth, // Use boxWidth for scrolling
            supportsVerticalScroll: false,
            getScrollableArea: (w, h) => _h.getScrollableAreaForMode('pssm', w, h),
            getScrollLimits: (w, h) => _h.getScrollLimitsForMode('pssm', boxWidth, w, h)
        };

        _h.activeInteractionManager = new _h.ViewInteractionManager(canvas, 'pssm', interactionConfig);
        _h.activeInteractionManager.setupWheelScrolling();
        _h.activeInteractionManager.setupPointerInteractions();

        // Create tooltip element for hover information
        const tooltip = document.createElement('div');
        tooltip.style.position = 'absolute';
        tooltip.style.backgroundColor = 'rgba(0, 0, 0, 0.85)';
        tooltip.style.color = '#fff';
        tooltip.style.padding = '4px 8px';
        tooltip.style.borderRadius = '4px';
        tooltip.style.fontSize = '12px';
        tooltip.style.fontFamily = 'monospace';
        tooltip.style.pointerEvents = 'none';
        tooltip.style.zIndex = '1000';
        tooltip.style.display = 'none';
        tooltip.style.whiteSpace = 'nowrap';
        _h.pssmCanvasData.container.appendChild(tooltip);

        // Add hover tooltip functionality
        const onPssmMouseMove = (e) => {
            const pos = _h.getCanvasPositionFromMouse(e, canvas);
            const { logicalWidth, logicalHeight } = _h.getLogicalCanvasDimensions(canvas);
            const { scrollableAreaX, scrollableAreaY } = _h.getScrollableAreaForMode('pssm', logicalWidth, logicalHeight);

            const LABEL_WIDTH = _h.CHAR_WIDTH;
            const heatmapY = scrollableAreaY;
            const heatmapX = LABEL_WIDTH;
            const NUM_AMINO_ACIDS = _h.AMINO_ACIDS_ORDERED.length;
            const aaRowHeight = _h.CHAR_WIDTH;

            // Check if mouse is over heatmap area
            if (pos.x >= heatmapX && pos.x < logicalWidth &&
                pos.y >= heatmapY && pos.y < heatmapY + NUM_AMINO_ACIDS * aaRowHeight) {

                // Calculate position (column)
                const relativeX = pos.x - heatmapX + _h.scrollLeft;
                const position = Math.floor(relativeX / _h.CHAR_WIDTH);

                // Calculate amino acid (row)
                const relativeY = pos.y - heatmapY;
                const aaIndex = Math.floor(relativeY / aaRowHeight);

                if (position >= 0 && position < _h.displayedMSA.queryLength &&
                    aaIndex >= 0 && aaIndex < NUM_AMINO_ACIDS) {

                    const frequencies = computePositionFrequencies();
                    if (frequencies && frequencies[position]) {
                        const aa = _h.AMINO_ACIDS_ORDERED[aaIndex];
                        const probability = frequencies[position][aa] || 0;

                        // Show tooltip
                        tooltip.textContent = `${position + 1}${aa} - ${probability.toFixed(2)}`;
                        tooltip.style.display = 'block';

                        // Position tooltip near cursor (relative to container)
                        const containerRect = _h.pssmCanvasData.container.getBoundingClientRect();
                        tooltip.style.left = (e.clientX - containerRect.left + 10) + 'px';
                        tooltip.style.top = (e.clientY - containerRect.top - 25) + 'px';
                    }
                } else {
                    tooltip.style.display = 'none';
                }
            } else {
                tooltip.style.display = 'none';
            }
        };
        const onPssmMouseLeave = () => {
            tooltip.style.display = 'none';
        };
        canvas.addEventListener('mousemove', onPssmMouseMove);
        canvas.addEventListener('mouseleave', onPssmMouseLeave);
        _h.pssmCanvasData.listeners = [
            { element: canvas, event: 'mousemove', handler: onPssmMouseMove },
            { element: canvas, event: 'mouseleave', handler: onPssmMouseLeave },
        ];

        _h.renderPSSMCanvas();
    }

    function buildLogoView() {
        const LABEL_WIDTH = _h.Y_AXIS_WIDTH;
        const totalWidth = LABEL_WIDTH + (_h.displayedMSA.queryLength * _h.CHAR_WIDTH);
        const { width: containerWidth } = _h.getContainerDimensions();
        const canvasWidth = Math.max(_h.MIN_CANVAS_WIDTH, containerWidth);

        // DYNAMIC HEIGHT for Logo mode - scale based on container height
        // Layout: Logo at top (extends to query), black bar above query, query sequence below, tick marks below query, scrollbar at bottom
        const queryRowHeight = _h.CHAR_WIDTH;
        const NUM_AMINO_ACIDS = _h.AMINO_ACIDS_ORDERED.length;
        const LOGO_VERTICAL_PADDING = 12;
        const baseLogoHeight = NUM_AMINO_ACIDS * _h.CHAR_WIDTH * 0.5; // Base logo height is 1/2 the size

        // Get container height for scaling
        const msaHeader = document.getElementById('msaHeader');
        const headerHeight = msaHeader ? msaHeader.offsetHeight + 8 : 40; // header + margin
        const { height: containerHeight } = _h.getContainerDimensions();

        // Calculate available height for logo
        const fixedElementsHeight = LOGO_VERTICAL_PADDING + queryRowHeight + _h.TICK_ROW_HEIGHT + _h.SCROLLBAR_WIDTH;
        const availableLogoHeight = containerHeight ?
            (containerHeight - headerHeight - fixedElementsHeight) :
            baseLogoHeight;

        // Calculate scale factor
        const logoScaleFactor = availableLogoHeight / baseLogoHeight;
        const originalLogoHeight = baseLogoHeight * logoScaleFactor;
        const logoStartY = LOGO_VERTICAL_PADDING;
        const queryY = logoStartY + originalLogoHeight; // Logo extends all the way to query with no gap
        const tickY = queryY + queryRowHeight;
        const canvasHeight = tickY + _h.TICK_ROW_HEIGHT + _h.SCROLLBAR_WIDTH;

        const result = createViewCanvas('logo', {
            viewElementId: 'msa-buttons',
            calculateDimensions: () => ({
                canvasWidth: canvasWidth,
                canvasHeight: canvasHeight,
                totalWidth: totalWidth
            }),
            additionalCanvasData: {
                canvasWidth: containerWidth,
                totalHeight: canvasHeight,
                logoScaleFactor: logoScaleFactor,
                originalLogoHeight: originalLogoHeight
            }
        });

        if (!result) return;

        const { canvas, canvasData } = result;
        _h.logoCanvasData = canvasData;

        _h.clampScrollLeft(result.dimensions.canvasWidth, _h.CHAR_WIDTH);

        // Cleanup previous interaction manager if exists
        if (_h.activeInteractionManager) {
            _h.activeInteractionManager.cleanup();
        }

        // Setup interaction manager with Logo-specific configuration
        const interactionConfig = {
            charWidth: _h.CHAR_WIDTH,
            supportsVerticalScroll: false,
            getScrollableArea: (w, h) => _h.getScrollableAreaForMode('logo', w, h),
            getScrollLimits: (w, h) => _h.getScrollLimitsForMode('logo', _h.CHAR_WIDTH, w, h)
        };

        _h.activeInteractionManager = new _h.ViewInteractionManager(canvas, 'logo', interactionConfig);
        _h.activeInteractionManager.setupWheelScrolling();
        _h.activeInteractionManager.setupPointerInteractions();

        _h.renderLogoCanvas();
    }

    function computeCoverageDataset() {
        if (!_h.displayedMSA || !Array.isArray(_h.displayedMSA.sequences) || _h.displayedMSA.sequences.length === 0) {
            return null;
        }

        // Initialize cache on sourceMSA if not present
        if (_h.sourceMSA && !_h.sourceMSA._coverageCache) {
            _h.sourceMSA._coverageCache = {
                displayedMSA: null,
                dataset: null
            };
        }

        // Return cached result if displayedMSA hasn't changed
        if (_h.sourceMSA && _h.sourceMSA._coverageCache &&
            _h.sourceMSA._coverageCache.displayedMSA === _h.displayedMSA) {
            return _h.sourceMSA._coverageCache.dataset;
        }

        const querySequence = _h.displayedMSA.querySequence || '';
        const queryLength = _h.displayedMSA.queryLength || querySequence.length;
        if (!queryLength) return null;

        const normalizedQuery = _h.padOrTruncateSequence(querySequence, queryLength);

        const selectionMask = _h.displayedMSA.selectionMask;

        const blocks = _h.displayedMSA.chainBlocks || null;
        const paired = !!(blocks && blocks.length > 1);

        const sequencesWithIdentity = _h.displayedMSA.sequences.map((seq, index) => {
            const normalizedSequence = _h.padOrTruncateSequence(seq.sequence || '', queryLength);
            const identity = _h.computeSequenceIdentity(normalizedSequence, normalizedQuery,
                _h.scoringMaskFor(seq, blocks, queryLength, selectionMask));
            return {
                ...seq,
                sequence: normalizedSequence,
                identity,
                _originalIndex: index
            };
        });

        // Paired rows above unpaired ones, so the block-diagonal staircase is
        // a shape rather than a speckle - see sortByIdentity, which says why.
        sequencesWithIdentity.sort((a, b) => {
            const aIsQuery = a.name && _h.isQuerySequence(a.name);
            const bIsQuery = b.name && _h.isQuerySequence(b.name);
            if (aIsQuery && !bIsQuery) return -1;
            if (!aIsQuery && bIsQuery) return 1;
            if (paired) {
                const rank = (b.pairedBlocks || 0) - (a.pairedBlocks || 0);
                if (rank !== 0) return rank;
            }
            if (b.identity === a.identity) {
                return (a._originalIndex ?? 0) - (b._originalIndex ?? 0);
            }
            return b.identity - a.identity;
        });

        const coveragePerPosition = new Array(queryLength).fill(0);
        for (const seq of sequencesWithIdentity) {
            const sequenceString = seq.sequence;
            for (let i = 0; i < queryLength; i++) {
                if (!_h.isGapResidue(sequenceString[i])) {
                    coveragePerPosition[i]++;
                }
            }
            delete seq._originalIndex;
        }

        const result = {
            sequencesWithIdentity,
            coveragePerPosition,
            queryLength,
            residueNumbers: _h.displayedMSA.residueNumbers
                ? [..._h.displayedMSA.residueNumbers]
                : null
        };

        // Cache the result on sourceMSA
        if (_h.sourceMSA && _h.sourceMSA._coverageCache) {
            _h.sourceMSA._coverageCache.displayedMSA = _h.displayedMSA;
            _h.sourceMSA._coverageCache.dataset = result;
        }

        return result;
    }

    function applyFiltersAndRender() {
        if (!_h.sourceMSA) return;

        // Get selection data and chain mappings
        const { positions: msaSelectedPositions, chains: chainsForMSA } = _h.getSelectionState();

        const oldSequenceCount = _h.displayedMSA ? _h.displayedMSA.sequences.length : 0;

        // Apply unified filtering pipeline
        _h.displayedMSA = _h.computeFilteredMSA(_h.sourceMSA, {
            selectedPositions: msaSelectedPositions,
            chains: chainsForMSA,
            minCoverage: _h.minCoverageThreshold,
            minIdentity: _h.minIdentityThreshold,
            shouldSort: _h.shouldSortByIdentity
        });

        _h.positionToResidueMap = _h.displayedMSA.residueNumbers || null;

        const newSequenceCount = _h.displayedMSA.sequences.length;
        if (oldSequenceCount > 0 && newSequenceCount !== oldSequenceCount) {
            let canvasHeight = 400;
            if (_h.msaCanvasData && _h.msaCanvasData.canvas) {
                canvasHeight = _h.msaCanvasData.canvas.height / _h.DPI_MULTIPLIER;
            }
            _h.clampScrollTop(canvasHeight);
        }

        // Invalidate interaction manager cache (scroll limits depend on sequences.length)
        if (_h.activeInteractionManager) {
            _h.activeInteractionManager._invalidateCache();
        }

        // Notify callback that filtered MSA has changed
        if (_h.callbacks.onMSAFilterChange) {
            _h.callbacks.onMSAFilterChange(_h.displayedMSA, _h.activeChainId);
        }

        // Render the current mode
        const canvasDataMap = {
            'msa': _h.msaCanvasData,
            'pssm': _h.pssmCanvasData,
            'logo': _h.logoCanvasData,
            'coverage': _h.coverageCanvasData
        };

        const canvasData = canvasDataMap[_h.msaViewMode];
        if (canvasData && canvasData.canvas) {
            _h.scheduleRender();
        } else {
            _h.buildViewForMode(_h.msaViewMode);
        }
    }

    function buildCoverageView() {
        const dataset = computeCoverageDataset();
        if (!dataset) {
            if (!_h.displayedMSA) {
                console.warn('MSA Viewer: displayedMSA is not set');
            } else if (!Array.isArray(_h.displayedMSA.sequences)) {
                console.warn('MSA Viewer: displayedMSA.sequences is not an array:', _h.displayedMSA.sequences);
            } else if (_h.displayedMSA.sequences.length === 0) {
                console.warn('MSA Viewer: All sequences were filtered out for coverage view. Consider lowering coverage/identity filter thresholds.');
            } else if (!_h.displayedMSA.queryLength && !_h.displayedMSA.querySequence?.length) {
                console.warn('MSA Viewer: Query sequence has no length');
            } else {
                console.warn('MSA Viewer: Unknown issue preventing coverage view build');
            }
            return;
        }

        const stageDimensions = _h.getMSAStageDimensions();
        const { width: containerWidth, height: containerHeight } = _h.getContainerDimensions();
        const canvasWidth = Math.max(_h.MIN_CANVAS_WIDTH, stageDimensions?.width || containerWidth || 0);
        const canvasHeight = containerHeight > 150 ? containerHeight : _h.DEFAULT_COVERAGE_HEIGHT;
        const AXIS_LABEL_HEIGHT = 32;
        const Y_AXIS_LABEL_WIDTH = 55;

        const result = createViewCanvas('coverage', {
            viewElementId: 'msa-buttons',
            contentPadding: 0,
            calculateDimensions: () => ({
                canvasWidth,
                canvasHeight
            }),
            additionalCanvasData: {
                axisLabelHeight: AXIS_LABEL_HEIGHT,
                yAxisLabelWidth: Y_AXIS_LABEL_WIDTH
            }
        });

        if (!result) return;

        const { canvas, container, canvasData } = result;
        container.classList.add('msa-canvas--coverage');
        if (canvas) {
            canvas.style.borderRadius = 'var(--radius-lg)';
        }

        _h.coverageCanvasData = canvasData;

        if (_h.activeInteractionManager) {
            _h.activeInteractionManager.cleanup();
            _h.activeInteractionManager = null;
        }

        _h.renderCoverageCanvas();
    }

    function extractMSASubset(sourceObject, extractedObject, frame, selectedIndices) {
        if (!sourceObject.msa || !sourceObject.msa.msasBySequence || !sourceObject.msa.chainToSequence) {
            return;
        }

        const selectedPositionsSet = new Set(selectedIndices);
        const extractedFrame = extractedObject.frames[0];
        if (!extractedFrame || !extractedFrame.chains) {
            return;
        }

        // Initialize MSA structure for extracted object
        extractedObject.msa = {
            msasBySequence: {},
            chainToSequence: {},
            availableChains: [],
            defaultChain: null,
            msaToChains: {}
        };

        // Extract chain sequences from extracted frame using internal helper
        const extractedChainSequences = _h.extractSequences(extractedFrame);

        // For each chain in the original MSA
        for (const [chainId, querySeq] of Object.entries(sourceObject.msa.chainToSequence)) {
            const msaEntry = sourceObject.msa.msasBySequence[querySeq];
            if (!msaEntry) continue;

            // Use msaData directly - it is now always the canonical unfiltered source
            // (We no longer mutate msaEntry.msaData with filtered data)
            const originalMSAData = msaEntry.msaData;
            if (!originalMSAData) continue;

            const originalQuerySequence = originalMSAData.querySequence; // Query sequence has no gaps (removed during parsing)

            // Extract chain sequence from original frame
            const originalChainSequences = _h.extractSequences(frame);
            const originalChainSequence = originalChainSequences[chainId];
            if (!originalChainSequence) continue;

            // Find representative positions for this chain in original frame (position_types === 'P')
            const chainPositions = [];
            const positionCount = frame.chains.length;

            for (let i = 0; i < positionCount; i++) {
                if (frame.chains[i] === chainId && frame.position_types && frame.position_types[i] === 'P') {
                    chainPositions.push(i);
                }
            }

            if (chainPositions.length === 0) continue;

            // Sort positions by residue number to match sequence order
            chainPositions.sort((a, b) => {
                const residueNumA = frame.residue_numbers ? frame.residue_numbers[a] : a;
                const residueNumB = frame.residue_numbers ? frame.residue_numbers[b] : b;
                return residueNumA - residueNumB;
            });

            // Map MSA positions to structure positions and find which MSA positions are selected
            // Query sequence has no gaps, so mapping is straightforward
            const msaQueryUpper = originalQuerySequence.toUpperCase();
            const chainSeqUpper = originalChainSequence.toUpperCase();
            const minLength = Math.min(msaQueryUpper.length, chainSeqUpper.length, chainPositions.length);
            const selectedMSAPositions = new Set(); // MSA position indices that correspond to selected structure positions

            for (let i = 0; i < minLength; i++) {
                // Check if this MSA position matches the chain sequence position
                if (msaQueryUpper[i] === chainSeqUpper[i]) {
                    // Match found - check if this structure position is selected
                    const positionIndex = chainPositions[i];
                    if (selectedPositionsSet.has(positionIndex)) {
                        selectedMSAPositions.add(i); // Store MSA position index
                    }
                }
            }

            if (selectedMSAPositions.size === 0) continue;

            // Extract selected MSA positions from ALL sequences (not filtered by coverage/identity)
            // Use sequencesOriginal to include all sequences, even those hidden by coverage/identity filters
            const allSequences = originalMSAData.sequencesOriginal || originalMSAData.sequences;
            const seqStrFull = (q) => (Array.isArray(q.sequence) ? q.sequence.join('') : q.sequence);
            const extractedSequences = [];
            const extractedQuerySequence = [];

            // Extract from query sequence (only selected positions/columns)
            for (let i = 0; i < originalQuerySequence.length; i++) {
                if (selectedMSAPositions.has(i)) {
                    extractedQuerySequence.push(originalQuerySequence[i]);
                }
            }

            // Extract from ALL sequences (including those hidden by coverage/identity filters)
            // But only extract the selected MSA positions (columns)
            for (const seq of allSequences) {
                const extractedSeq = {
                    name: seq.name || 'Unknown',
                    sequence: ''
                };

                // Copy any other properties from the original sequence
                if (seq.id !== undefined) extractedSeq.id = seq.id;
                if (seq.description !== undefined) extractedSeq.description = seq.description;
                // ...INCLUDING WHAT THE FILTERS MEASURED on the full alignment.
                // Without them, anything that re-runs the filters on the subset
                // measures coverage over its shorter length, admits a different
                // set, and moves the entropy of residues nobody touched - which
                // is what a sequence-strip rebuild after a delete was doing.
                const cov = (typeof seq.coverage === 'number') ? seq.coverage
                    : _h.computeSequenceCoverage(seqStrFull(seq), originalQuerySequence.length);
                const idt = (typeof seq.identity === 'number') ? seq.identity
                    : _h.computeSequenceIdentity(seqStrFull(seq), originalQuerySequence);
                extractedSeq.coverage = cov;
                extractedSeq.identity = idt;

                // Handle both string and array sequence formats
                const seqStr = seqStrFull(seq);

                // Extract only the selected MSA positions (columns) from this sequence
                for (let i = 0; i < seqStr.length; i++) {
                    if (selectedMSAPositions.has(i)) {
                        extractedSeq.sequence += seqStr[i];
                    }
                }

                extractedSequences.push(extractedSeq);
            }

            // Create new MSA data with extracted sequences (selected positions only, but all sequences)
            const extractedQuerySeq = extractedQuerySequence.join('');
            const extractedQuerySeqNoGaps = extractedQuerySeq.replace(/-/g, '').toUpperCase();

            if (extractedQuerySeqNoGaps.length === 0) continue;

            // Find query sequence in original MSA and extract its name
            // Use sequencesOriginal to find query in all sequences
            let queryName = '>query';
            const originalQueryIndex = originalMSAData.queryIndex !== undefined ? originalMSAData.queryIndex : 0;
            if (allSequences && allSequences[originalQueryIndex]) {
                queryName = allSequences[originalQueryIndex].name || '>query';
            }

            // Ensure query sequence is first and has proper name
            const querySeqIndex = extractedSequences.findIndex(s =>
                s.name && s.name.toLowerCase().includes('query')
            );
            if (querySeqIndex === -1 && extractedSequences.length > 0) {
                // No query found, make first sequence the query
                extractedSequences[0].name = queryName;
            } else if (querySeqIndex > 0) {
                // Query found but not first, move it to first position
                const querySeq = extractedSequences.splice(querySeqIndex, 1)[0];
                extractedSequences.unshift(querySeq);
            }

            // Build residue_numbers mapping for extracted MSA
            // Map extracted MSA positions to extracted structure residue_numbers values
            const extractedResidueNumbers = new Array(extractedQuerySeq.length).fill(null);

            // Get sorted selected indices for THIS CHAIN ONLY to match sequence order
            const selectedIndicesForChain = chainPositions.filter(posIdx => selectedPositionsSet.has(posIdx));
            const sortedSelectedIndicesForChain = selectedIndicesForChain.sort((a, b) => {
                const residueNumA = frame.residue_numbers ? frame.residue_numbers[a] : a;
                const residueNumB = frame.residue_numbers ? frame.residue_numbers[b] : b;
                return residueNumA - residueNumB;
            });

            let extractedSeqIdx = 0; // Position in extracted sequence (no gaps, sorted by residue_numbers)

            // Map extracted MSA positions to extracted structure residue numbers
            for (let i = 0; i < extractedQuerySeq.length; i++) {
                const msaChar = extractedQuerySeq[i];
                if (msaChar === '-') {
                    // Gap - leave as null
                    continue;
                }
                // Find corresponding position in extracted frame (for this chain only)
                if (extractedSeqIdx < sortedSelectedIndicesForChain.length) {
                    const originalPositionIdx = sortedSelectedIndicesForChain[extractedSeqIdx];
                    // Get residue_numbers from original frame
                    if (frame.residue_numbers && originalPositionIdx < frame.residue_numbers.length) {
                        extractedResidueNumbers[i] = frame.residue_numbers[originalPositionIdx];
                    }
                    extractedSeqIdx++;
                }
            }

            // NO `chainBlocks` HERE, AND THAT IS THE ANSWER RATHER THAN AN
            // OMISSION. An extract keeps the columns of ONE chain's selection,
            // so the concatenation it was cut from is not a fact about it any
            // more - it is an ordinary single-chain alignment, and scoring it
            // over the whole of its own width is correct.
            const extractedMSAData = {
                sequences: extractedSequences,
                querySequence: extractedQuerySeq,
                queryLength: extractedQuerySeqNoGaps.length,
                sequencesOriginal: extractedSequences, // All sequences included (not filtered by cov/qid)
                queryIndex: 0, // Query is always first after extraction
                residueNumbers: extractedResidueNumbers // Map to structure residue_numbers
            };

            // INVARIANT: THE PARENT'S OWN NUMBERS, SLICED - not recomputed.
            // Full note: docs/INCIDENT_HISTORIES.md#msa-l2848-the-parent-s-own-numbers-sl
            const sliceByColumn = (arr) => {
                if (!arr) return undefined;
                const out = [];
                for (let i = 0; i < arr.length; i++) {
                    if (selectedMSAPositions.has(i)) out.push(arr[i]);
                }
                return out.length ? out : undefined;
            };
            extractedMSAData.entropy = sliceByColumn(originalMSAData.entropy);
            extractedMSAData.frequencies = sliceByColumn(originalMSAData.frequencies);
            // ...and only where the parent had none: a fresh alignment with no
            // numbers on it yet.
            if (!extractedMSAData.entropy || !extractedMSAData.frequencies) {
                _h.computeMSAProperties(extractedMSAData);
            }

            // Check if extracted chain sequence matches the extracted query sequence (no gaps)
            const extractedChainSeq = extractedChainSequences[chainId];
            if (extractedChainSeq && extractedChainSeq.toUpperCase() === extractedQuerySeqNoGaps) {
                // Store MSA in extracted object
                if (!extractedObject.msa.msasBySequence[extractedQuerySeqNoGaps]) {
                    extractedObject.msa.msasBySequence[extractedQuerySeqNoGaps] = {
                        msaData: extractedMSAData,
                        chains: [chainId]
                    };
                }

                extractedObject.msa.chainToSequence[chainId] = extractedQuerySeqNoGaps;

                if (!extractedObject.msa.availableChains.includes(chainId)) {
                    extractedObject.msa.availableChains.push(chainId);
                }

                if (!extractedObject.msa.defaultChain) {
                    extractedObject.msa.defaultChain = chainId;
                }
            }
        }

        // Update MSA container visibility and chain selector after extraction
        if (typeof window !== 'undefined') {
            // Trigger MSA viewer update if available
            if (window.updateMSAContainerVisibility) {
                const tid = setTimeout(() => {
                    _h.msaDeferredTimers.delete(tid);
                    window.updateMSAContainerVisibility();
                }, 100);
                _h.msaDeferredTimers.add(tid);
            }
            if (window.updateMSAChainSelectorIndex) {
                const tid2 = setTimeout(() => {
                    _h.msaDeferredTimers.delete(tid2);
                    window.updateMSAChainSelectorIndex();
                }, 100);
                _h.msaDeferredTimers.add(tid2);
            }
        }

        return extractedObject.msa;
    }

    return {
        buildSelectionMask,
        renderMSACanvas,
        drawScrollbars,
        computePositionFrequencies,
        computeLogOddsScores,
        getCanvasDataForMode,
        setCanvasVisibility,
        getRenderFunction,
        createViewCanvas,
        buildMSAView,
        buildPSSMView,
        buildLogoView,
        computeCoverageDataset,
        applyFiltersAndRender,
        buildCoverageView,
        extractMSASubset,
    };
};
})();
