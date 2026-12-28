// ============================================================================
// src/panels/seq_interact.js
// --------------------------
// AI Context: SEQUENCE STRIP POINTER, SCROLL & SELECTION HANDLERS
// Split out of src/panels/seq.js via the _h host-bridge factory.
// ============================================================================
const _py2dmolSeqInteract = (function () {
'use strict';
return function (_h) {
const {
    SCROLLBAR_WIDTH,
    cellsOfChain,
    getCanvasPositionFromMouse,
    getChainLabelAtCanvasPosition,
    getLocalPreview,
    getResidueAtCanvasPosition,
    getSelectableItemAtPosition,
    pushHover,
    scheduleRender,
    setHoverAtoms,
    setLocalPreview,
} = _h;

function setupCanvasSequenceEvents() {
    if (!_h.sequenceCanvasData) return;

    const renderer = _h.callbacks.getRenderer ? _h.callbacks.getRenderer() : null;
    if (!renderer) return;

    // One gesture's worth of state, whichever pointer opened it. The
    // field list is the whole of it - endChainId used to be added on the
    // fly, which left the block below describing four fields that no
    // longer existed and none of the ones that did.
    const dragState = {
        active: false,           // has the press turned into a drag?
        startItem: null,         // item the press landed on
        endItemIndex: -1,        // item the drag currently ends on
        endChainId: null,        // ...or chain, when dragging the chain strip
        initialPositions: null,  // the selection before the press
        unselectMode: false,     // started on a selected item, so this drag removes
    };

    // ...no chainBoundaries or sortedPositionEntries: those describe ONE
    // section, and every chain-wide act here goes through cellsOfChain,
    // which asks the layout and knows which object the caller meant.
    const { canvas, allResidueData, layout } = _h.sequenceCanvasData;

    // Remove old event listeners by cloning the canvas
    const newCanvas = canvas.cloneNode(false);
    canvas.parentNode.replaceChild(newCanvas, canvas);
    _h.sequenceCanvasData.canvas = newCanvas;
    _h.sequenceCanvasData.ctx = newCanvas.getContext('2d');
    // Apply DPI multiplier scaling to match the canvas resolution (200 DPI)
    const targetDPI = 200;
    const standardDPI = 96;
    const dpiMultiplier = targetDPI / standardDPI;
    _h.sequenceCanvasData.ctx.scale(dpiMultiplier, dpiMultiplier);

    // Mouse wheel scrolling
    newCanvas.addEventListener('wheel', (e) => {
        e.preventDefault();

        const fullContentHeight = layout.fullContentHeight || 0;
        const logicalHeight = newCanvas.height / dpiMultiplier;
        const scrollableAreaHeight = logicalHeight;
        const maxScrollTop = Math.max(0, fullContentHeight - scrollableAreaHeight);

        // Vertical scrolling
        const delta = e.deltaY;
        _h.scrollTop = Math.max(0, Math.min(maxScrollTop, _h.scrollTop + delta));

        scheduleRender();
    }, { passive: false });

    // Helper: Apply selection to renderer
    const applyResidueSelection = (positions) => {
        // ...and there IS something loaded to select in. Asked of the
        // current object's frames, a selection in another object's section
        // would be refused whenever the edited object happened to have
        // none - which is a state a Copy passes through.
        if (!renderer.coords || !renderer.coords.length) return;

        // WHERE YOU SELECT IS WHAT YOU ARE WORKING ON. The strip shows a
        // section per object on screen, so a click already says which one -
        // there is no separate picker to keep in step, and the panels, the
        // PAE map and Copy/Delete all follow the section you are in.
        adoptObjectOfSelection(positions);

        // Record the selection and stop. Deliberately does NOT call
        // setVisibility - that is what recomputes visiblePositions, and a
        // selection must not change what is on screen.
        //
        // 🔴 THROUGH THE RENDERER'S SETTER, not by writing the field. It does
        // exactly what these three lines did - store a Set or null, and
        // dispatch - and being the one funnel is what lets anything else hang
        // off a selection. Focus does: parts/ui.js wraps setResidueSelection,
        // so a click in the strip transports you there the same as a click on
        // the canvas. Writing the field went past that and the strip alone
        // stayed dead.
        renderer.setResidueSelection(positions);
        scheduleRender();
        return;

    };

    /**
     * Make the object a selection lands in the one being edited.
     *
     * Only when the whole selection is inside ONE object: a span that
     * reaches two of them says nothing about which to work on, and
     * changing it out from under the user would be worse than leaving it.
     * Nothing about the picture moves - see _switchToObject, which freezes
     * the camera, the clip, the style and the mask while several objects
     * are on screen.
     */
    const adoptObjectOfSelection = (positions) => {
        if (!positions || !positions.size || !renderer.ownerOf) return;
        let owner = null;
        for (const i of positions) {
            const o = renderer.ownerOf(i);
            const name = o ? o.name : renderer.currentObjectName;
            if (owner === null) owner = name;
            else if (owner !== name) return;      // spans two objects
        }
        if (!owner || owner === renderer.currentObjectName) return;
        const select = _h.callbacks.getObjectSelect ? _h.callbacks.getObjectSelect() : null;
        if (select && select.value !== owner) {
            select.value = owner;
            select.dispatchEvent(new Event('change'));
        } else if (renderer._switchToObject) {
            renderer._switchToObject(owner);
        }
    };

    // Every position belonging to a chain, for click-a-chain-label.
    // In the renderer's indices, like every other position this file hands
    // out: the frame is the object's, the selection is the viewer's.
    const positionsOfChain = (chainId, objectName) => {
        // FROM THE LAYOUT, which already knows which object each cell
        // belongs to and carries the renderer's indices. Read from one
        // object's frame instead, a click on chain A selected chain A of
        // whichever object happened to be current - and with two of them
        // on screen that is a coin toss.
        const lay = _h.sequenceCanvasData && _h.sequenceCanvasData.layout;
        const out = new Set(cellsOfChain(lay, chainId, objectName));
        if (out.size) return out;
        // ...and the old route as a fallback, for a layout that has not
        // been built yet
        const obj = renderer.objectsData[objectName || renderer.currentObjectName];
        const frame = obj?.frames?.[0];
        const off = renderer.sourceOffsetOf
            ? renderer.sourceOffsetOf(objectName || renderer.currentObjectName) : 0;
        if (frame?.chains) {
            for (let i = 0; i < frame.chains.length; i++) {
                if (frame.chains[i] === chainId) out.add(i + off);
            }
        }
        return out;
    };

    // What a click/drag toggles AGAINST. This has to follow the intent:
    // in 'style' the baseline is the style target, in 'show' it is the
    // visible set. Using the visible set for both was the bug - with
    // everything visible, the baseline was every residue, so the clicked
    // item counted as already-selected, unselectMode came out true, and a
    // drag SUBTRACTED its range from the whole structure. The committed
    // target was the exact inverse of what had been dragged over.
    const baselinePositions = () => {
        // 🔴 ...AND IN FOCUS MODE IT IS EMPTY, because there the gesture means
        // something else. The strip BUILDS a selection - click to add, click
        // again to take away, drag for a range - and a canvas click in focus
        // mode REPLACES: one residue, its neighbourhood, the camera moved in.
        // Toggling against the standing selection made a strip click add to
        // the focus instead of moving it, so each click focused the UNION:
        // measured on 4HHB, three clicks took the side chains 5 -> 14 -> 23
        // and walked the camera off to the centroid of everything ever
        // clicked. The mode is "look at this one thing", and the way to see
        // two things at once is to leave it.
        if (renderer && renderer._focusMode) return new Set();
        return renderer?.residueSelection ? new Set(renderer.residueSelection) : new Set();
    };

    // Helper: Toggle positions in an item
    const toggleItemPositions = (item, currentPositions) => {
        const newPositions = new Set(currentPositions);
        if (item.positionIndices && item.positionIndices.length > 0) {
            item.positionIndices.forEach(positionIndex => {
                if (newPositions.has(positionIndex)) {
                    newPositions.delete(positionIndex);
                } else {
                    newPositions.add(positionIndex);
                }
            });
        }
        return newPositions;
    };

    // Helper: Compute selection from item range
    const computeSelectionFromRange = (startIndex, endIndex, basePositions, unselectMode) => {
        const [min, max] = [Math.min(startIndex, endIndex), Math.max(startIndex, endIndex)];
        const newPositions = new Set(basePositions);

        for (let i = min; i <= max; i++) {
            const item = layout.selectableItems[i];
            if (item && item.positionIndices) {
                item.positionIndices.forEach(positionIndex => {
                    if (unselectMode) {
                        newPositions.delete(positionIndex);
                    } else {
                        newPositions.add(positionIndex);
                    }
                });
            }
        }

        return newPositions;
    };

    // Mouse down handler

    // Mouse move handler - only handle hover
    newCanvas.addEventListener('mousemove', (e) => {
        if (!_h.sequenceCanvasData || _h.sequenceCanvasData.canvas !== newCanvas) return;

        // Don't handle hover during drag
        if (dragState.active) return;

        const pos = getCanvasPositionFromMouse(e, newCanvas);
        const chainLabelPos = getChainLabelAtCanvasPosition(pos.x, pos.y, layout);
        const residuePos = getResidueAtCanvasPosition(pos.x, pos.y, layout);

        if (residuePos && residuePos.residueData) {
            const residueData = residuePos.residueData;
            if (residueData.isLigandToken && residueData.positionIndices) {
                // the whole ligand marks as one thing
                setHoverAtoms(new Set(residueData.positionIndices));
                _h.hoveredResidueInfo = {
                    object: residueData.object,
                    chain: residueData.chain,
                    resName: residueData.ligandName || residueData.resName,
                    resSeq: residueData.resSeq
                };
            } else if (residueData.positionIndex >= 0) {
                setHoverAtoms(new Set([residueData.positionIndex]));
                // Store hovered position info for tooltip
                _h.hoveredResidueInfo = {
                    object: residueData.object,
                    chain: residueData.chain,
                    resName: residueData.resName,
                    resSeq: residueData.resSeq
                };
            } else {
                setHoverAtoms(null);
                _h.hoveredResidueInfo = null;
            }
        } else if (chainLabelPos) {
            // In both sequence mode and chain mode, highlight entire chain on hover over chain button
            // ...OF THAT OBJECT. Found through the first section's chain
            // boundaries, hovering the second object's chain A lit up the
            // first object's chain A in the 3D view.
            const own = cellsOfChain(layout, chainLabelPos.chainId,
                chainLabelPos.object);
            if (own.length) setHoverAtoms(new Set(own));
            // Clear tooltip when hovering over chain button (in both modes)
            _h.hoveredResidueInfo = null;
        } else {
            setHoverAtoms(null);
            _h.hoveredResidueInfo = null; // Clear tooltip when not hovering over position
        }
        pushHover();
    });

    newCanvas.addEventListener('mouseup', () => {
        // Cleanup handled by window listener
    });
    newCanvas.addEventListener('mouseleave', () => {
        // Clear hover state when mouse leaves
        setHoverAtoms(null);
        _h.hoveredResidueInfo = null;
        pushHover();
    });

    // Touch event handlers - same logic as mouse handlers

    // === Unified selection handlers (press → optional drag → release) ===
    // Applies to chain, sequence, and ligand. Chain toggles on release (no drag),
    // sequence/ligand preview during drag; commit on release.
    // ---- ONE GESTURE PATH FOR MOUSE AND TOUCH ---------------------------
    //
    // These used to be two independent handlers with two copies of the
    // selection logic, and the touch copy was the older of the two: a tap
    // on a chain label toggled that chain's VISIBILITY (the pre-selection
    // behaviour) while a click on desktop toggled its SELECTION, dragging
    // across chain labels did nothing, and the scrollbar - the only way to
    // reach a long sequence, since a phone has no wheel event - could not
    // be touched at all. Any behaviour added to one path silently skipped
    // the other.
    //
    // So there is one path now. A gesture is opened with a canvas position
    // and the modifier state, and is driven by moveTo/finish; the mouse and
    // touch listeners below do nothing but translate their own events into
    // those three calls. A new behaviour cannot land on one pointer type
    // only, because there is only one place to put it.

    // Where a range extends FROM: the last item committed by a plain click
    // or drag, plus the selection as it stood once that click had landed.
    // A shift-click is `anchorBase + the span from the anchor`, so
    // stretching the same range shorter SHRINKS it instead of leaving the
    // longer one behind - which is what every list in every file manager
    // does, and the only version in which the anchor is observable at all.
    let anchorItem = null;
    let anchorBase = new Set();

    // Called wherever a plain gesture commits.
    const setAnchor = (item) => {
        anchorItem = item;
        anchorBase = new Set(renderer.residueSelection || []);
    };

    // ...IN LABEL ORDER, AND EACH WITH ITS OBJECT. Two objects both have a
    // chain A, so a range walked by bare id both picks the wrong end and
    // sweeps up the other object's chain on the way.
    const chainOrder = () => (layout.chainLabelPositions || [])
        .map((c) => ({ chain: c.chainId, object: c.object }));
    const chainSlot = (order, chainId, objectName) => order.findIndex(
        (c) => c.chain === chainId
            && (!objectName || !c.object || c.object === objectName));

    // Union of every chain from a to b in label order, inclusive.
    const chainRangePositions = (chainA, chainB, objectA, objectB) => {
        const order = chainOrder();
        const i0 = chainSlot(order, chainA, objectA);
        const i1 = chainSlot(order, chainB, objectB);
        const picked = new Set();
        if (i0 < 0 || i1 < 0) return picked;
        for (let k = Math.min(i0, i1); k <= Math.max(i0, i1); k++) {
            for (const i of positionsOfChain(order[k].chain, order[k].object)) {
                picked.add(i);
            }
        }
        return picked;
    };

    // SHIFT EXTENDS, it does not toggle. Two chain items extend over the
    // chain strip; two residue items extend over the item list. A mixed
    // pair has no meaningful span between them - in sequence mode the item
    // list runs every chain label first and then every residue, so the
    // indices between a chain and a residue sweep up unrelated chains -
    // and falls back to plain toggle rather than selecting something the
    // user cannot see the shape of.
    const shiftExtend = (item) => {
        if (!anchorItem) return null;
        const base = new Set(anchorBase);
        if (anchorItem.type === 'chain' && item.type === 'chain') {
            const picked = chainRangePositions(anchorItem.chainId, item.chainId,
                anchorItem.object, item.object);
            for (const i of base) picked.add(i);
            return picked;
        }
        if (anchorItem.type !== 'chain' && item.type !== 'chain') {
            return computeSelectionFromRange(anchorItem.index, item.index, base, false);
        }
        return null;
    };

    // Double click/tap takes the whole chain the item belongs to. Chains
    // are the one grouping the strip already draws, so this is the gesture
    // people reach for after clicking one residue of a long chain.
    //
    // It does NOT apply to a chain label, where a single click already
    // takes the whole chain: there, re-selecting on the second click would
    // undo the toggle-off that a quick second click is asking for, so a
    // chain label that is clicked twice in a hurry would stick on.
    const chainIdOfItem = (item) => {
        if (!item) return null;
        if (item.type === 'chain') return item.chainId;
        const rd = item.residueData;
        if (rd && rd.chain) return rd.chain;
        // ...FROM THE OBJECT THAT OWNS the position, not the one being
        // edited: an item of the second object read the first object's
        // frame, and at an index that meant nothing there.
        const first = item.positionIndices && item.positionIndices[0];
        if (first === undefined) return null;
        const own = renderer.ownerOf ? renderer.ownerOf(first) : null;
        const name = own ? own.name : renderer.currentObjectName;
        const frame = renderer.objectsData[name]?.frames?.[0];
        const local = own ? own.local
            : first - (renderer.sourceOffsetOf ? renderer.sourceOffsetOf(name) : 0);
        return frame?.chains ? frame.chains[local] : null;
    };

    const selectWholeChain = (item, additive) => {
        const chainId = chainIdOfItem(item);
        if (!chainId) return;
        const owner = (item && (item.object
            || (item.residueData && item.residueData.object))) || null;
        const all = positionsOfChain(chainId, owner);
        if (additive) for (const i of baselinePositions()) all.add(i);
        applyResidueSelection(all);
        setAnchor(item);
        setLocalPreview(null);
        _h.lastSequenceUpdateHash = null;
        scheduleRender();
    };

    // Scrollbar drag, shared. `finish` is a no-op for it; the caller just
    // stops feeding it positions.
    const beginScrollDrag = (pos) => {
        const logicalHeight = newCanvas.height / dpiMultiplier;
        const fullContentHeight = layout.fullContentHeight || 0;
        const maxScrollTop = Math.max(0, fullContentHeight - logicalHeight);
        if (maxScrollTop <= 0) return { moveTo() {}, finish() {} };
        const seek = (p) => {
            const ratio = Math.max(0, Math.min(1, p.y / logicalHeight));
            _h.scrollTop = Math.max(0, Math.min(maxScrollTop, ratio * fullContentHeight));
            scheduleRender();
        };
        seek(pos);
        return { moveTo: seek, finish() {} };
    };

    const onScrollbar = (pos) => {
        const logicalWidth = newCanvas.width / dpiMultiplier;
        const logicalHeight = newCanvas.height / dpiMultiplier;
        return pos.x >= logicalWidth - SCROLLBAR_WIDTH && pos.y <= logicalHeight;
    };

    // Open a gesture at `pos`. Returns null when there is nothing under it
    // and the click has already been dealt with (clearing the selection).
    const beginGesture = (pos, shiftKey) => {
        if (onScrollbar(pos)) return beginScrollDrag(pos);

        const item = getSelectableItemAtPosition(pos.x, pos.y, layout, _h.sequenceViewMode);
        if (!item) {
            // Clicking empty space clears the STYLE TARGET, the way clicking
            // the background deselects in PyMOL. Only in style intent: in
            // show intent the selection is the visible set, and an empty
            // explicit selection means "show nothing" - clicking a gap would
            // blank the structure.
            if (renderer?.residueSelection) {
                // ...and the same funnel on the way out - see above.
                renderer.clearResidueSelection();
                anchorItem = null;
                anchorBase = new Set();
                _h.lastSequenceUpdateHash = null;
                scheduleRender();
            }
            return null;
        }

        // A shift-click is a click, not a drag: it commits its span at once
        // and opens no gesture, so a wobbling finger cannot turn it into a
        // freehand range from the wrong end.
        if (shiftKey) {
            const extended = shiftExtend(item);
            if (extended) {
                applyResidueSelection(extended);
                setLocalPreview(null);
                _h.lastSequenceUpdateHash = null;
                scheduleRender();
                return null;
            }
        }

        const currentPositions = baselinePositions();
        dragState.active = false;
        dragState.startItem = item;
        dragState.endItemIndex = item.index;
        dragState.endChainId = null;
        dragState.initialPositions = new Set(currentPositions);
        dragState.unselectMode = !!(item.positionIndices && item.positionIndices.length > 0
            && item.positionIndices.every((pi) => currentPositions.has(pi)));

        if (item.type !== 'chain') {
            setLocalPreview(computeSelectionFromRange(
                item.index, item.index, dragState.initialPositions, dragState.unselectMode
            ));
            _h.lastSequenceUpdateHash = null;
            scheduleRender();
        }

        const moveTo = (dragPos) => {
            const over = getSelectableItemAtPosition(dragPos.x, dragPos.y, layout, _h.sequenceViewMode);
            if (!over) return;

            if (item.type === 'chain') {
                // DRAG ACROSS CHAINS. In chain mode the strip is a row of
                // chain blocks, so dragging over them is the natural way to
                // pick several - previously only a single click worked and a
                // drag did nothing at all.
                if (over.type !== 'chain') return;
                dragState.active = true;
                // ...by (object, chain): dragging from one object's chain
                // A onto another's looked like staying still.
                const overKey = (over.object || '') + '\u0000' + over.chainId;
                if (overKey === dragState.endChainId) return;
                dragState.endChainId = overKey;
                setLocalPreview(chainRangePositions(item.chainId, over.chainId,
                    item.object, over.object));
                _h.lastSequenceUpdateHash = null;
                scheduleRender();
                return;
            }

            dragState.active = true;
            if (over.index === dragState.endItemIndex) return;
            dragState.endItemIndex = over.index;
            setLocalPreview(computeSelectionFromRange(
                dragState.startItem.index, over.index,
                dragState.initialPositions, dragState.unselectMode
            ));
            _h.lastSequenceUpdateHash = null;
            scheduleRender();
        };

        const finish = (endPos) => {
            const startItem = dragState.startItem;
            if (startItem?.type === 'chain') {
                // a drag across chain blocks commits its preview; a plain
                // click falls through to the single-chain toggle
                const dragged = getLocalPreview();
                if (dragState.active && dragged && dragged.size) {
                    applyResidueSelection(dragged);
                    setAnchor(startItem);
                } else {
                    const over = endPos
                        ? getSelectableItemAtPosition(endPos.x, endPos.y, layout, _h.sequenceViewMode)
                        : null;
                    if (over && over.type === 'chain' && over.chainId === startItem.chainId
                        && over.object === startItem.object) {
                        // Select the WHOLE chain - THAT object's chain.
                        // Clicking it again clears it, so the label toggles
                        // rather than only ever adding.
                        const all = positionsOfChain(over.chainId, over.object);
                        const cur = renderer.residueSelection;
                        const already = all.size > 0 && cur
                            && [...all].every((i) => cur.has(i));
                        applyResidueSelection(already ? new Set() : all);
                        setAnchor(startItem);
                    }
                }
            } else if (startItem) {
                const previewSet = getLocalPreview();
                if (dragState.active && previewSet) applyResidueSelection(previewSet);
                else applyResidueSelection(toggleItemPositions(startItem, dragState.initialPositions));
                setAnchor(startItem);
            }

            setLocalPreview(null);
            dragState.active = false;
            dragState.startItem = null;
            dragState.endItemIndex = -1;
            dragState.endChainId = null;
            dragState.initialPositions = null;
            _h.lastSequenceUpdateHash = null;
            scheduleRender();
        };

        return { moveTo, finish };
    };

    newCanvas.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const pos = getCanvasPositionFromMouse(e, newCanvas);
        if (onScrollbar(pos)) e.preventDefault();
        const gesture = beginGesture(pos, e.shiftKey);
        if (!gesture) return;

        const cleanupMouseDrag = () => {
            window.removeEventListener('mousemove', handleMove);
            window.removeEventListener('mouseup', handleUp);
            if (_h.activeSequenceDragCleanup === cleanupMouseDrag) _h.activeSequenceDragCleanup = null;
        };
        const handleMove = (ev) => {
            const buttons = ev.buttons !== undefined ? ev.buttons : (ev.which || 0);
            if (!(buttons & 1)) return;
            gesture.moveTo(getCanvasPositionFromMouse(ev, newCanvas));
        };
        const handleUp = (ev) => {
            cleanupMouseDrag();
            gesture.finish(getCanvasPositionFromMouse(ev, newCanvas));
        };
        if (_h.activeSequenceDragCleanup) _h.activeSequenceDragCleanup();
        _h.activeSequenceDragCleanup = cleanupMouseDrag;
        window.addEventListener('mousemove', handleMove);
        window.addEventListener('mouseup', handleUp);
    });

    // Whole chain on a double click. The two clicks underneath it have
    // already toggled the item on and back off, so the selection this
    // replaces is the one the user started with.
    newCanvas.addEventListener('dblclick', (e) => {
        const pos = getCanvasPositionFromMouse(e, newCanvas);
        if (onScrollbar(pos)) return;
        const item = getSelectableItemAtPosition(pos.x, pos.y, layout, _h.sequenceViewMode);
        if (!item || item.type === 'chain') return;
        e.preventDefault();
        selectWholeChain(item, e.shiftKey);
    });

    // Double TAP is the same gesture. There is no dblclick on a phone, so
    // it is measured here: two taps close together in time and place.
    let lastTapAt = 0;
    let lastTapPos = null;
    const DOUBLE_TAP_MS = 320;
    const DOUBLE_TAP_PX = 24;

    newCanvas.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        const pos = getCanvasPositionFromMouse(e.touches[0], newCanvas);

        const now = (typeof performance !== 'undefined' && performance.now)
            ? performance.now() : Date.now();
        const isDoubleTap = lastTapPos
            && (now - lastTapAt) < DOUBLE_TAP_MS
            && Math.abs(pos.x - lastTapPos.x) < DOUBLE_TAP_PX
            && Math.abs(pos.y - lastTapPos.y) < DOUBLE_TAP_PX;
        lastTapAt = now;
        lastTapPos = pos;

        if (isDoubleTap && !onScrollbar(pos)) {
            const item = getSelectableItemAtPosition(pos.x, pos.y, layout, _h.sequenceViewMode);
            if (item && item.type !== 'chain') {
                e.preventDefault();
                lastTapAt = 0;
                lastTapPos = null;
                selectWholeChain(item, false);
                return;
            }
        }

        e.preventDefault();
        const gesture = beginGesture(pos, false);
        if (!gesture) return;

        const cleanupTouchDrag = () => {
            window.removeEventListener('touchmove', handleMove);
            window.removeEventListener('touchend', handleEnd);
            window.removeEventListener('touchcancel', handleEnd);
            if (_h.activeSequenceDragCleanup === cleanupTouchDrag) _h.activeSequenceDragCleanup = null;
        };
        const handleMove = (ev) => {
            if (ev.touches.length !== 1) return;
            ev.preventDefault();
            gesture.moveTo(getCanvasPositionFromMouse(ev.touches[0], newCanvas));
        };
        const handleEnd = (ev) => {
            ev.preventDefault();
            cleanupTouchDrag();
            const t = (ev.changedTouches && ev.changedTouches[0]) || null;
            gesture.finish(t ? getCanvasPositionFromMouse(t, newCanvas) : null);
        };
        if (_h.activeSequenceDragCleanup) _h.activeSequenceDragCleanup();
        _h.activeSequenceDragCleanup = cleanupTouchDrag;
        window.addEventListener('touchmove', handleMove, { passive: false });
        window.addEventListener('touchend', handleEnd, { passive: false });
        window.addEventListener('touchcancel', handleEnd, { passive: false });
    });
    // === End unified selection handlers ===
}

return {
    setupCanvasSequenceEvents,
};
};
})();
