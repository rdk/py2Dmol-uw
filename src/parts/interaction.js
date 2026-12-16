// ============================================================================
// src/parts/interaction.js
// ------------------------
// AI Context: UNIFIED MOUSE, WHEEL & TOUCH INTERACTION CONTROLLER
// - Registers drag-render coalescing and setupInteraction() / getTouchDistance()
//   on Pseudo3DRenderer via window.py2dmolMolParts.
// - Shares rotation/inertia math, zoom-settle scheduling, and idempotent drag
//   completion/cancellation across canvas/window mouse and touch paths.
// ============================================================================
(function () {
'use strict';

function applyRotationAndInertia(renderer, dx, dy, timeDelta) {
    if (dy !== 0) {
        const rot = rotationMatrixX(dy * 0.01);
        renderer.viewerState.rotation = multiplyMatrices(rot, renderer.viewerState.rotation);
    }
    if (dx !== 0) {
        const rot = rotationMatrixY(dx * 0.01);
        renderer.viewerState.rotation = multiplyMatrices(rot, renderer.viewerState.rotation);
    }

    const enableInertia = renderer._inertiaAllowed();
    if (enableInertia && timeDelta > 0) {
        const smoothing = 0.5;
        const dt = Math.max(0.5, timeDelta);
        const vx = Math.max(-60, Math.min(60, (dx / dt) * 20));
        const vy = Math.max(-60, Math.min(60, (dy / dt) * 20));
        renderer.spinVelocityX = (renderer.spinVelocityX * (1 - smoothing)) + (vx * smoothing);
        renderer.spinVelocityY = (renderer.spinVelocityY * (1 - smoothing)) + (vy * smoothing);
    } else {
        renderer.spinVelocityX = 0;
        renderer.spinVelocityY = 0;
    }
}

function isLargeMoleculeForShadow(renderer, countVisibleOnly) {
    const object = renderer.currentObjectName ? renderer.objectsData[renderer.currentObjectName] : null;
    const totalSegmentCount = object && renderer.segmentIndices ? renderer.segmentIndices.length : 0;
    if (!countVisibleOnly || !renderer.visiblePositions || !renderer.segmentIndices) {
        return totalSegmentCount > renderer.LARGE_MOLECULE_CUTOFF;
    }
    let visibleSegmentCount = 0;
    for (let i = 0; i < renderer.segmentIndices.length; i++) {
        const seg = renderer.segmentIndices[i];
        if (renderer.visiblePositions.has(seg.idx1) && renderer.visiblePositions.has(seg.idx2)) {
            visibleSegmentCount++;
        }
    }
    return visibleSegmentCount > renderer.LARGE_MOLECULE_CUTOFF;
}

function scheduleZoomSettle(renderer, settleMs) {
    clearTimeout(renderer.zoomTimeout);
    renderer.zoomTimeout = setTimeout(() => {
        renderer.zoomTimeout = null;
        renderer.isZooming = false;
        if (renderer._needsAOSettle && typeof renderer._scheduleAOSettle === 'function') {
            renderer._scheduleAOSettle(20);
        }
    }, settleMs);
}

function cancelOrientIfActive(renderer) {
    if (typeof window !== 'undefined' && window.py2dmolOrient && window.py2dmolOrient.cancelOrient) {
        window.py2dmolOrient.cancelOrient(renderer);
    }
}

function stopAutoRotateIfInteractive(renderer) {
    // Pause auto-rotate only when not already held by the Capture pause state.
    if (renderer.autoRotate && !renderer._uiPaused) renderer._setAutoRotate(false);
}

function finishDragGesture(renderer, opts) {
    const cancel = !!(opts && opts.cancel);
    const flushRender = !(opts && opts.flushRender === false);
    const allowInertia = !cancel && !(opts && opts.allowInertia === false);
    const renderReason = (opts && opts.renderReason) || undefined;
    const countVisibleOnly = !!(opts && opts.countVisibleOnly);
    const forceEnsureLoop = !!(opts && opts.forceEnsureLoop);

    if (flushRender) renderer._flushDragRender();
    else renderer._cancelDragRender();

    renderer.isDragging = false;
    renderer.isPanning = false;
    if (renderer._activeDragCleanup) renderer._activeDragCleanup();

    renderer._invalidateShadowCache();
    renderer.lastShadowRotationMatrix = null;

    if (!cancel && isLargeMoleculeForShadow(renderer, countVisibleOnly)) {
        if (renderReason) renderer.render(renderReason);
        else renderer.render();
    }

    const now = performance.now();
    const timeDelta = now - renderer.lastDragTime;
    if (!allowInertia || timeDelta > 100
        || (Math.abs(renderer.spinVelocityX || 0) <= 1e-4 && Math.abs(renderer.spinVelocityY || 0) <= 1e-4)) {
        renderer.spinVelocityX = 0;
        renderer.spinVelocityY = 0;
        if (renderer._needsAOSettle && typeof renderer._scheduleAOSettle === 'function') {
            renderer._scheduleAOSettle(20);
        }
    }

    if (forceEnsureLoop
        || renderer.autoRotate
        || renderer.isPlaying
        || Math.abs(renderer.spinVelocityX) > 1e-4
        || Math.abs(renderer.spinVelocityY) > 1e-4) {
        renderer.ensureAnimationLoop();
    }
}

function applySelectionClick(renderer, e) {
    const i = renderer.pickResidueAt(e.clientX, e.clientY);
    if (i < 0) {
        // empty background: deselect, as in PyMOL
        renderer.clearResidueSelection();
        return;
    }
    if (e.shiftKey) {
        const pick = renderer.pickGroupAt(i);
        const next = new Set(renderer.residueSelection || []);
        const whole = pick.every((k) => next.has(k));
        for (const k of pick) {
            if (whole) next.delete(k); else next.add(k);
        }
        renderer.setResidueSelection(next);
        return;
    }
    renderer.setResidueSelection(new Set(renderer.pickGroupAt(i)));
}

window.py2dmolMolParts = window.py2dmolMolParts || [];
window.py2dmolMolParts.push({
    name: 'interaction',
    proto: {
        _cancelDragRender() {
            if (this._dragRenderRaf && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(this._dragRenderRaf);
            }
            this._dragRenderRaf = 0;
            this._dragNeedsFlush = false;
        },

        _flushDragRender() {
            const flushFinal = !!this._dragNeedsFlush;
            this._cancelDragRender();
            if (flushFinal && !this._disposed) {
                this.render();
            }
        },

        _scheduleDragRender() {
            if (this._disposed) return;
            if (typeof requestAnimationFrame !== 'function') {
                this.render();
                return;
            }
            if (this._dragRenderRaf) {
                this._dragNeedsFlush = true;
                return;
            }
            const flush = () => {
                if (this._disposed) {
                    this._dragRenderRaf = 0;
                    this._dragNeedsFlush = false;
                    return;
                }
                this._dragNeedsFlush = false;
                this.render();
                this._dragRenderRaf = requestAnimationFrame(() => {
                    this._dragRenderRaf = 0;
                    if (this._disposed) {
                        this._dragNeedsFlush = false;
                        return;
                    }
                    if (this._dragNeedsFlush) flush();
                });
            };
            flush();
        },

        getTouchDistance(touch1, touch2) {
            const dx = touch1.clientX - touch2.clientX;
            const dy = touch1.clientY - touch2.clientY;
            return Math.sqrt(dx * dx + dy * dy);
        },

        setupInteraction() {
            const onCanvas = (type, fn, opts) => {
                if (!this.canvas || typeof this.canvas.addEventListener !== 'function') return;
                const wrapped = (e) => {
                    if (this._disposed) return;
                    return fn(e);
                };
                this.canvas.addEventListener(type, wrapped, opts);
                this._onDispose(() => {
                    if (this.canvas && typeof this.canvas.removeEventListener === 'function') {
                        try { this.canvas.removeEventListener(type, wrapped, opts); } catch (_) {}
                    }
                });
            };

            const finishMouseDrag = (e) => {
                if (!this.isDragging) return;
                const wasPanning = this.isPanning;
                const moved = this._maxDragMove || 0;
                const canClick = this.selectionEnabled
                    && e && e.target === this.canvas
                    && this._pressX !== undefined && !wasPanning && moved < 4;
                if (canClick) {
                    applySelectionClick(this, e);
                }
                finishDragGesture(this, {
                    cancel: false,
                    flushRender: true,
                    allowInertia: true,
                });
            };

            onCanvas('mousemove', (e) => {
                if (this.isDragging || this.isZooming) return;
                if (!(window.SEQ && window.SEQ.setHoveredResidue)) return;
                const i = this.pickResidueAt(e.clientX, e.clientY);
                if (i === this._hoverIdx) return;
                this._hoverIdx = i;
                if (i < 0) { window.SEQ.setHoveredResidue(null); return; }
                const num = this.residueNumbers && this.residueNumbers[i];
                const own = this.ownerOf ? this.ownerOf(i) : null;
                window.SEQ.setHoveredResidue({
                    object: own ? own.name : this.currentObjectName,
                    chain: (this.chains && this.chains[i]) || '?',
                    resName: (this.positionNames && this.positionNames[i]) || 'UNK',
                    resSeq: (num === undefined || num === null) ? i : num,
                });
            });

            onCanvas('mouseleave', () => {
                this._hoverIdx = -1;
                if (window.SEQ && window.SEQ.setHoveredResidue) {
                    window.SEQ.setHoveredResidue(null);
                }
            });

            onCanvas('mousedown', (e) => {
                if (e.target !== this.canvas) return;
                if (typeof e.button === 'number' && e.button !== 0 && e.button !== 1) return;

                this.isPanning = (e.button === 1) || e.metaKey || e.ctrlKey;
                if (this.isPanning) e.preventDefault();
                cancelOrientIfActive(this);

                this._cancelDragRender();
                this.isDragging = true;
                this.spinVelocityX = 0;
                this.spinVelocityY = 0;
                this._pressX = e.clientX;
                this._pressY = e.clientY;
                this._maxDragMove = 0;
                this.lastDragX = e.clientX;
                this.lastDragY = e.clientY;
                this.lastDragTime = performance.now();
                stopAutoRotateIfInteractive(this);

                const handleMove = (ev) => {
                    if (!this.isDragging) return;

                    const tagName = ev.target && ev.target.tagName;
                    if (tagName === 'INPUT' || tagName === 'SELECT' || tagName === 'BUTTON') {
                        finishDragGesture(this, {
                            cancel: true,
                            flushRender: false,
                            allowInertia: false,
                        });
                        return;
                    }

                    const now = performance.now();
                    const timeDelta = now - this.lastDragTime;
                    const dx = ev.clientX - this.lastDragX;
                    const dy = ev.clientY - this.lastDragY;
                    if (dx === 0 && dy === 0) return;

                    if (this._pressX !== undefined && this._pressY !== undefined) {
                        const distFromPress = Math.hypot(ev.clientX - this._pressX, ev.clientY - this._pressY);
                        if (distFromPress > (this._maxDragMove || 0)) {
                            this._maxDragMove = distFromPress;
                        }
                    }

                    if (this.isPanning) {
                        const sc = this._viewScale;
                        const c0 = this.viewerState.center || this._viewCenter;
                        const m = this.viewerState.rotation;
                        if (sc && c0 && m) {
                            const rx = dx / sc;
                            const ry = -dy / sc;
                            this.viewerState.center = {
                                x: c0.x - (m[0][0] * rx + m[1][0] * ry),
                                y: c0.y - (m[0][1] * rx + m[1][1] * ry),
                                z: c0.z - (m[0][2] * rx + m[1][2] * ry),
                            };
                        }
                        this.lastDragX = ev.clientX;
                        this.lastDragY = ev.clientY;
                        this.lastDragTime = now;
                        this.spinVelocityX = 0;
                        this.spinVelocityY = 0;
                        this._scheduleDragRender();
                        return;
                    }

                    applyRotationAndInertia(this, dx, dy, timeDelta);
                    this.lastDragX = ev.clientX;
                    this.lastDragY = ev.clientY;
                    this.lastDragTime = now;
                    this._scheduleDragRender();
                };

                const cleanupDrag = () => {
                    window.removeEventListener('mousemove', handleMove);
                    window.removeEventListener('mouseup', handleUp);
                    if (this._activeDragCleanup === cleanupDrag) this._activeDragCleanup = null;
                };

                const handleUp = (ev) => {
                    finishMouseDrag(ev);
                };

                if (this._activeDragCleanup) this._activeDragCleanup();
                this._activeDragCleanup = cleanupDrag;
                window.addEventListener('mousemove', handleMove);
                window.addEventListener('mouseup', handleUp);
            });

            onCanvas('dblclick', (e) => {
                if (!this.selectionEnabled) return;
                if (e.target !== this.canvas) return;
                const i = this.pickResidueAt(e.clientX, e.clientY);
                if (i < 0 || !this.chains) return;
                const chain = this.chainKeyAt(i);
                if (chain === undefined) return;
                const next = e.shiftKey ? new Set(this.residueSelection || []) : new Set();
                for (let k = 0; k < this.chains.length; k++) {
                    if (this.chainKeyAt(k) === chain) next.add(k);
                }
                this.setResidueSelection(next);
            });

            onCanvas('mouseup', finishMouseDrag);

            onCanvas('wheel', (e) => {
                const wp = this._wheelZoomPolicy;
                if (wp === false) return;
                if (wp && wp.filter && !wp.filter(e)) return;
                e.preventDefault();
                cancelOrientIfActive(this);
                this.isZooming = true;
                const minZoom = (wp && wp.minZoom > 0) ? wp.minZoom : 0.1;
                const maxZoom = (wp && wp.maxZoom >= minZoom) ? wp.maxZoom : 5;
                if (wp && wp.mode === 'exp') {
                    const step = (e.altKey && wp.altStep > 0) ? wp.altStep : wp.step;
                    this.viewerState.zoom *= Math.exp(-e.deltaY * step);
                } else {
                    const step = (wp && e.altKey && wp.altStep > 0) ? wp.altStep : (wp ? wp.step : 0.001);
                    this.viewerState.zoom *= (1 - e.deltaY * step);
                }
                this.viewerState.zoom = Math.max(minZoom, Math.min(maxZoom, this.viewerState.zoom));
                if (!this._zoomRaf) {
                    this._zoomRaf = true;
                    const sched = (typeof window !== 'undefined') ? window.py2dmolScheduler : null;
                    if (sched && typeof sched.markDirty === 'function') {
                        sched.markDirty(this, 'wheel-zoom');
                    }
                }
                const settleMs = (wp && wp.settleMs >= 0) ? wp.settleMs : 100;
                scheduleZoomSettle(this, settleMs);
                if (wp && wp.onZoom) {
                    try { wp.onZoom(this.viewerState.zoom, e); } catch (_) {}
                }
            }, { passive: false });

            onCanvas('touchstart', (e) => {
                e.preventDefault();
                cancelOrientIfActive(this);

                if (e.touches.length === 1) {
                    this._cancelDragRender();
                    this.isDragging = true;
                    this.spinVelocityX = 0;
                    this.spinVelocityY = 0;
                    this._pressX = e.touches[0].clientX;
                    this._pressY = e.touches[0].clientY;
                    this._maxDragMove = 0;
                    this.lastDragX = e.touches[0].clientX;
                    this.lastDragY = e.touches[0].clientY;
                    this.lastDragTime = performance.now();
                    stopAutoRotateIfInteractive(this);
                } else if (e.touches.length === 2) {
                    this._flushDragRender();
                    this.isDragging = false;
                    this.initialPinchDistance = this.getTouchDistance(e.touches[0], e.touches[1]);
                }
            }, { passive: false });

            onCanvas('touchmove', (e) => {
                e.preventDefault();

                if (e.touches.length === 1 && this.isDragging) {
                    const now = performance.now();
                    const timeDelta = now - this.lastDragTime;
                    const touch = e.touches[0];
                    const dx = touch.clientX - this.lastDragX;
                    const dy = touch.clientY - this.lastDragY;
                    if (dx === 0 && dy === 0) return;

                    applyRotationAndInertia(this, dx, dy, timeDelta);
                    this.lastDragX = touch.clientX;
                    this.lastDragY = touch.clientY;
                    this.lastDragTime = now;
                    this._scheduleDragRender();
                } else if (e.touches.length === 2) {
                    if (this.initialPinchDistance <= 0) return;

                    this.isZooming = true;
                    const currentPinchDistance = this.getTouchDistance(e.touches[0], e.touches[1]);
                    const scale = currentPinchDistance / this.initialPinchDistance;

                    this.viewerState.zoom *= scale;
                    this.viewerState.zoom = Math.max(0.1, Math.min(5, this.viewerState.zoom));
                    this._scheduleDragRender();

                    this.initialPinchDistance = currentPinchDistance;
                    scheduleZoomSettle(this, 100);
                }
            }, { passive: false });

            onCanvas('touchend', (e) => {
                if (e.touches.length === 0 && this.isDragging) {
                    finishDragGesture(this, {
                        cancel: false,
                        flushRender: true,
                        allowInertia: true,
                        renderReason: 'touchend: large molecule',
                        countVisibleOnly: true,
                        forceEnsureLoop: false,
                    });
                }

                if (e.touches.length < 2) {
                    this.initialPinchDistance = 0;
                }

                if (e.touches.length === 1) {
                    // Pinch-to-single-finger transition resumes 1-finger rotation cleanly.
                    this.isDragging = true;
                    this.isPanning = false;
                    this.spinVelocityX = 0;
                    this.spinVelocityY = 0;
                    this.lastDragX = e.touches[0].clientX;
                    this.lastDragY = e.touches[0].clientY;
                    this.lastDragTime = performance.now();
                } else if (e.touches.length === 0) {
                    this.isDragging = false;
                    this.isPanning = false;
                }
            });

            onCanvas('touchcancel', () => {
                if (this.zoomTimeout) {
                    clearTimeout(this.zoomTimeout);
                    this.zoomTimeout = null;
                }
                this.isZooming = false;
                this.initialPinchDistance = 0;
                if (this.isDragging) {
                    finishDragGesture(this, {
                        cancel: true,
                        flushRender: true,
                        allowInertia: false,
                        forceEnsureLoop: false,
                    });
                } else {
                    this.isPanning = false;
                }
            });
        },
    },
});
})();
