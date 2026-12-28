// ============================================================================
// src/panels/msa_interact.js
// --------------------------
// AI Context: MSA VIEW INTERACTION MANAGER (SCROLLBARS, WHEEL & PAN)
// Split out of src/panels/msa.js via the _h host-bridge factory.
// ============================================================================
const _py2dmolMsaInteract = (function () {
'use strict';
return function (_h) {
const {
    SCROLLBAR_WIDTH,
    getCanvasPositionFromMouse,
    getLogicalCanvasDimensions,
    scheduleRender,
} = _h;

class ViewInteractionManager {
        constructor(canvas, mode, config) {
            this.canvas = canvas;
            this.mode = mode;
            this.config = config; // { charWidth, supportsVerticalScroll, getScrollLimits }
            this.listeners = [];
            this._dragCleanups = new Set();
            this.scrollbarDragState = {
                isDragging: false,
                dragType: null,
                dragStartY: 0,
                dragStartScroll: 0
            };
            this.panDragState = null;
            // Cache for canvas dimensions to avoid repeated calculations
            this._cachedDimensions = null;
            this._cachedScrollableArea = null;
            this._cachedScrollLimits = null;
        }

        _getCanvasDimensions() {
            // Cache dimensions (only invalidate on resize, which rebuilds the view)
            if (!this._cachedDimensions) {
                this._cachedDimensions = getLogicalCanvasDimensions(this.canvas);
            }
            return this._cachedDimensions;
        }

        _getScrollableArea() {
            if (!this._cachedScrollableArea) {
                const { logicalWidth, logicalHeight } = this._getCanvasDimensions();
                this._cachedScrollableArea = this.config.getScrollableArea(logicalWidth, logicalHeight);
            }
            return this._cachedScrollableArea;
        }

        _getScrollLimits() {
            if (!this._cachedScrollLimits) {
                const { logicalWidth, logicalHeight } = this._getCanvasDimensions();
                this._cachedScrollLimits = this.config.getScrollLimits(logicalWidth, logicalHeight);
            }
            return this._cachedScrollLimits;
        }

        _invalidateCache() {
            this._cachedDimensions = null;
            this._cachedScrollableArea = null;
            this._cachedScrollLimits = null;
        }

        setupWheelScrolling() {
            const handler = (e) => {
                e.preventDefault();
                const { logicalWidth: canvasWidth, logicalHeight: canvasHeight } = this._getCanvasDimensions();
                const { scrollableAreaX, scrollableAreaWidth } = this._getScrollableArea();
                const limits = this._getScrollLimits();

                const hasHorizontalDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY);
                const isShiftScroll = e.shiftKey && Math.abs(e.deltaY) > 0;

                if (hasHorizontalDelta || isShiftScroll) {
                    const delta = hasHorizontalDelta ? e.deltaX : (isShiftScroll ? e.deltaY : 0);
                    if (delta !== 0 && limits.horizontal.max > 0) {
                        _h.scrollLeft = Math.max(0, Math.min(limits.horizontal.max, _h.scrollLeft + delta));
                        scheduleRender();
                        return;
                    }
                }

                if (this.config.supportsVerticalScroll && Math.abs(e.deltaY) > 0 && !hasHorizontalDelta && !isShiftScroll) {
                    _h.scrollTop = Math.max(0, Math.min(limits.vertical.max, _h.scrollTop + e.deltaY));
                    if (this.config.clampScrollTop) {
                        this.config.clampScrollTop(canvasHeight);
                    }
                    scheduleRender();
                }
            };

            this.canvas.addEventListener('wheel', handler, { passive: false });
            this.listeners.push({ element: this.canvas, event: 'wheel', handler });
        }

        setupPointerInteractions() {
            const handlePointerDown = (e) => {
                // For mouse events, only handle left button
                if (e.button !== undefined && e.button !== 0) return;
                // For touch events, only handle single touch
                if (e.touches && e.touches.length !== 1) return;

                const pos = getCanvasPositionFromMouse(e, this.canvas);
                const { logicalWidth: canvasWidth, logicalHeight: canvasHeight } = this._getCanvasDimensions();
                const { scrollableAreaX, scrollableAreaY, scrollableAreaWidth, scrollableAreaHeight } =
                    this._getScrollableArea();
                // Always get fresh scroll limits (cache is invalidated when filters change)
                const limits = this._getScrollLimits();

                // Check scrollbars (vertical for MSA, horizontal for all)
                if (this.config.supportsVerticalScroll) {
                    const vScrollbarX = canvasWidth - SCROLLBAR_WIDTH;
                    const vScrollbarYEnd = canvasHeight - SCROLLBAR_WIDTH;

                    if (pos.x >= vScrollbarX && pos.x <= canvasWidth && pos.y >= scrollableAreaY && pos.y < vScrollbarYEnd) {
                        if (this.config.clampScrollTop) {
                            this.config.clampScrollTop(canvasHeight);
                        }
                        const maxScroll = limits.vertical.max;
                        const scrollRatio = maxScroll > 0 ? Math.min(1, Math.max(0, _h.scrollTop / maxScroll)) : 0;
                        const thumbHeight = Math.max(20, (scrollableAreaHeight / limits.vertical.total) * scrollableAreaHeight);
                        const thumbY = scrollableAreaY + scrollRatio * (scrollableAreaHeight - thumbHeight);

                        if (pos.y >= thumbY && pos.y <= thumbY + thumbHeight) {
                            this.startVerticalScrollbarDrag(pos.y, scrollableAreaHeight, thumbHeight, maxScroll, canvasHeight);
                            e.preventDefault();
                            return;
                        } else if (pos.y >= scrollableAreaY) {
                            const newScrollRatio = Math.max(0, Math.min(1, (pos.y - scrollableAreaY - thumbHeight / 2) / (scrollableAreaHeight - thumbHeight)));
                            _h.scrollTop = Math.max(0, Math.min(maxScroll, newScrollRatio * maxScroll));
                            if (this.config.clampScrollTop) {
                                this.config.clampScrollTop(canvasHeight);
                            }
                            scheduleRender();
                            e.preventDefault();
                            return;
                        }
                    }
                }

                // Check horizontal scrollbar
                const hScrollbarY = canvasHeight - SCROLLBAR_WIDTH;
                const hScrollbarXEnd = canvasWidth - (this.config.supportsVerticalScroll ? SCROLLBAR_WIDTH : 0);

                if (pos.y >= hScrollbarY && pos.y <= canvasHeight && pos.x >= scrollableAreaX && pos.x < hScrollbarXEnd) {
                    if (limits.horizontal.max > 0) {
                        const scrollRatioX = _h.scrollLeft / limits.horizontal.max;
                        const thumbWidth = Math.max(20, (scrollableAreaWidth / limits.horizontal.total) * scrollableAreaWidth);
                        const thumbX = scrollableAreaX + scrollRatioX * (scrollableAreaWidth - thumbWidth);

                        if (pos.x >= thumbX && pos.x <= thumbX + thumbWidth) {
                            this.startHorizontalScrollbarDrag(pos.x, scrollableAreaWidth, thumbWidth, limits.horizontal.max);
                            e.preventDefault();
                            return;
                        } else if (pos.x >= scrollableAreaX) {
                            const newScrollRatioX = Math.max(0, Math.min(1, (pos.x - scrollableAreaX - thumbWidth / 2) / (scrollableAreaWidth - thumbWidth)));
                            _h.scrollLeft = Math.max(0, Math.min(limits.horizontal.max, newScrollRatioX * limits.horizontal.max));
                            scheduleRender();
                            e.preventDefault();
                            return;
                        }
                    }
                }

                // Grab and drag panning
                const scrollbarWidth = this.config.supportsVerticalScroll ? SCROLLBAR_WIDTH : 0;
                if (pos.x >= scrollableAreaX && pos.x < canvasWidth - scrollbarWidth &&
                    pos.y >= scrollableAreaY && pos.y < canvasHeight - SCROLLBAR_WIDTH) {
                    this.startPanDrag(pos, scrollableAreaX, scrollableAreaWidth, scrollableAreaY, scrollableAreaHeight, canvasWidth, canvasHeight);
                    e.preventDefault();
                    return;
                }
            };

            this.canvas.addEventListener('mousedown', handlePointerDown);
            this.listeners.push({ element: this.canvas, event: 'mousedown', handler: handlePointerDown });

            const touchHandler = (e) => {
                e.preventDefault();
                handlePointerDown(e);
            };
            this.canvas.addEventListener('touchstart', touchHandler, { passive: false });
            this.listeners.push({ element: this.canvas, event: 'touchstart', handler: touchHandler });
        }

        startVerticalScrollbarDrag(startY, scrollableAreaHeight, thumbHeight, maxScroll, canvasHeight) {
            this.scrollbarDragState.isDragging = true;
            this.scrollbarDragState.dragType = 'vertical';
            this.scrollbarDragState.dragStartY = startY;
            this.scrollbarDragState.dragStartScroll = _h.scrollTop;
            this.scrollbarDragState.scrollableAreaHeight = scrollableAreaHeight;
            this.scrollbarDragState.canvasHeight = canvasHeight;

            const handleDrag = (e) => {
                if (!this.scrollbarDragState.isDragging || this.scrollbarDragState.dragType !== 'vertical') return;
                e.preventDefault();
                // Recalculate scroll limits dynamically (in case displayedMSA.sequences.length changed during filtering)
                this._invalidateCache();
                const limits = this._getScrollLimits();
                const currentMaxScroll = limits.vertical.max;
                const currentScrollableAreaHeight = this.scrollbarDragState.scrollableAreaHeight;
                // Recalculate thumbHeight based on current sequence count (it depends on totalScrollableHeight)
                const currentThumbHeight = Math.max(20, (currentScrollableAreaHeight / limits.vertical.total) * currentScrollableAreaHeight);

                const dragPos = getCanvasPositionFromMouse(e, this.canvas);
                const deltaY = dragPos.y - this.scrollbarDragState.dragStartY;
                if (Math.abs(deltaY) > 2) {
                    const scrollDelta = (deltaY / (currentScrollableAreaHeight - currentThumbHeight)) * currentMaxScroll;
                    _h.scrollTop = Math.max(0, Math.min(currentMaxScroll, this.scrollbarDragState.dragStartScroll + scrollDelta));
                    if (this.config.clampScrollTop) {
                        this.config.clampScrollTop(this.scrollbarDragState.canvasHeight);
                    }
                    scheduleRender();
                }
            };

            const cleanupVDrag = () => {
                this.scrollbarDragState.isDragging = false;
                this.scrollbarDragState.dragType = null;
                window.removeEventListener('mousemove', handleDrag);
                window.removeEventListener('mouseup', handleDragEnd);
                window.removeEventListener('touchmove', handleDrag);
                window.removeEventListener('touchend', handleDragEnd);
                this._dragCleanups.delete(cleanupVDrag);
            };
            const handleDragEnd = () => { cleanupVDrag(); };
            this._dragCleanups.add(cleanupVDrag);

            window.addEventListener('mousemove', handleDrag);
            window.addEventListener('mouseup', handleDragEnd);
            window.addEventListener('touchmove', handleDrag, { passive: false });
            window.addEventListener('touchend', handleDragEnd);
        }

        startHorizontalScrollbarDrag(startX, scrollableAreaWidth, thumbWidth, maxScrollX) {
            this.scrollbarDragState.isDragging = true;
            this.scrollbarDragState.dragType = 'horizontal';
            this.scrollbarDragState.dragStartY = startX; // Reusing field name for X coordinate
            this.scrollbarDragState.dragStartScroll = _h.scrollLeft;
            this.scrollbarDragState.scrollableAreaWidth = scrollableAreaWidth;
            this.scrollbarDragState.thumbWidth = thumbWidth;

            const handleDrag = (e) => {
                if (!this.scrollbarDragState.isDragging || this.scrollbarDragState.dragType !== 'horizontal') return;
                e.preventDefault();
                // Recalculate scroll limits dynamically (in case displayedMSA.queryLength changed during filtering)
                this._invalidateCache();
                const limits = this._getScrollLimits();
                const currentMaxScrollX = limits.horizontal.max;
                const currentScrollableAreaWidth = this.scrollbarDragState.scrollableAreaWidth;
                // Recalculate thumbWidth based on current queryLength (it depends on totalScrollableWidth)
                const currentThumbWidth = Math.max(20, (currentScrollableAreaWidth / limits.horizontal.total) * currentScrollableAreaWidth);

                const dragPos = getCanvasPositionFromMouse(e, this.canvas);
                const deltaX = dragPos.x - this.scrollbarDragState.dragStartY;
                if (Math.abs(deltaX) > 2) {
                    const scrollDelta = (deltaX / (currentScrollableAreaWidth - currentThumbWidth)) * currentMaxScrollX;
                    _h.scrollLeft = Math.max(0, Math.min(currentMaxScrollX, this.scrollbarDragState.dragStartScroll + scrollDelta));
                    scheduleRender();
                }
            };

            const cleanupHDrag = () => {
                this.scrollbarDragState.isDragging = false;
                this.scrollbarDragState.dragType = null;
                window.removeEventListener('mousemove', handleDrag);
                window.removeEventListener('mouseup', handleDragEnd);
                window.removeEventListener('touchmove', handleDrag);
                window.removeEventListener('touchend', handleDragEnd);
                this._dragCleanups.delete(cleanupHDrag);
            };
            const handleDragEnd = () => { cleanupHDrag(); };
            this._dragCleanups.add(cleanupHDrag);

            window.addEventListener('mousemove', handleDrag);
            window.addEventListener('mouseup', handleDragEnd);
            window.addEventListener('touchmove', handleDrag, { passive: false });
            window.addEventListener('touchend', handleDragEnd);
        }

        startPanDrag(pos, scrollableAreaX, scrollableAreaWidth, scrollableAreaY, scrollableAreaHeight, canvasWidth, canvasHeight) {
            this.panDragState = {
                isDragging: true,
                startX: pos.x,
                startY: pos.y,
                startScrollLeft: _h.scrollLeft,
                startScrollTop: _h.scrollTop
            };

            this.canvas.style.cursor = 'grabbing';

            const handlePanDrag = (e) => {
                if (!this.panDragState || !this.panDragState.isDragging) return;
                e.preventDefault();
                const dragPos = getCanvasPositionFromMouse(e, this.canvas);
                const deltaX = this.panDragState.startX - dragPos.x;
                const deltaY = this.panDragState.startY - dragPos.y;

                // Horizontal scrolling
                const limits = this._getScrollLimits();
                _h.scrollLeft = Math.max(0, Math.min(limits.horizontal.max, this.panDragState.startScrollLeft + deltaX));

                // Vertical scrolling (MSA only)
                if (this.config.supportsVerticalScroll) {
                    _h.scrollTop = Math.max(0, Math.min(limits.vertical.max, this.panDragState.startScrollTop + deltaY));
                    if (this.config.clampScrollTop) {
                        this.config.clampScrollTop(canvasHeight);
                    }
                }

                scheduleRender();
            };

            const cleanupPanDrag = () => {
                if (this.panDragState) {
                    this.panDragState.isDragging = false;
                }
                this.canvas.style.cursor = 'default';
                window.removeEventListener('mousemove', handlePanDrag);
                window.removeEventListener('mouseup', handlePanDragEnd);
                window.removeEventListener('touchmove', handlePanDrag);
                window.removeEventListener('touchend', handlePanDragEnd);
                this._dragCleanups.delete(cleanupPanDrag);
            };
            const handlePanDragEnd = () => { cleanupPanDrag(); };
            this._dragCleanups.add(cleanupPanDrag);

            window.addEventListener('mousemove', handlePanDrag);
            window.addEventListener('mouseup', handlePanDragEnd);
            window.addEventListener('touchmove', handlePanDrag, { passive: false });
            window.addEventListener('touchend', handlePanDragEnd);
        }

        cleanup() {
            if (this._dragCleanups) {
                for (const fn of Array.from(this._dragCleanups)) {
                    try { fn(); } catch (_) {}
                }
                this._dragCleanups.clear();
            }
            this.listeners.forEach(({ element, event, handler }) => {
                element.removeEventListener(event, handler);
            });
            this.listeners = [];
            this.scrollbarDragState.isDragging = false;
            this.panDragState = null;
        }
    }

return {
    ViewInteractionManager,
};
};
})();
