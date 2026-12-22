// ============================================================================
// src/parts/frames.js
// -------------------
// AI Context: OBJECT & FRAME MANAGEMENT (a part of Pseudo3DRenderer)

// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'frames',
    proto: {
        _switchToObject(newObjectName, opts) {
            const skipRender = !!(opts && opts.skipRender);
            this._switchQuiet = !skipRender;
            if (!skipRender && typeof requestAnimationFrame === 'function') {
                // 🔴 ONE SETTLE, HOWEVER MANY SWITCHES ARRIVE IN ONE TASK.
                //
                // "One draw per switch" is not the same rule as one draw per
                // BATCH, and loading a single file makes two switches -
                // addObject makes one and applyPendingObjects makes another
                // for the object it decided to show. Both queued their own
                // frame callback, both fired in the same animation frame, and
                // the first drew a full picture that the second overwrote
                // before anything could see it. Measured on 1AOI at the
                // provisional 100x100 canvas the load starts at: 129.6 ms and
                // 101.4 ms of 2D painting in a 581 ms load, one of them for
                // nothing.
                //
                // The TAIL is re-bound rather than dropped, so the focus
                // recall belongs to the LAST switch and reads that switch's
                // own `mergedMask` - which is why it is a closure and not two
                // saved arguments: `mergedMask` is declared below this point,
                // and reading it here would be a temporal dead zone.
                this._switchSettleTail = () => {
                    // ...then the focus mode's memory - see parts/focus.js.
                    if (this._focusRecallAfterSwitch) {
                        this._focusRecallAfterSwitch(newObjectName, mergedMask);
                    }
                };
                if (!this._switchSettlePending) {
                    this._switchSettlePending = true;
                    requestAnimationFrame(() => {
                        this._switchSettlePending = false;
                        this._switchQuiet = false;
                        this.render('object switch settled');
                        const tail = this._switchSettleTail;
                        this._switchSettleTail = null;
                        if (tail) tail();
                    });
                }
            } else {
                this._switchQuiet = false;
            }
            // THE MASK IS NOT ONE OBJECT'S WHILE SEVERAL ARE DRAWN. It covers
            // everything on screen, in merged indices, so filing it under the
            // object being switched away from would write another object's
            // hidden residues into its record - and restoring the new object's
            // copy below would hide most of the picture. Each object's share is
            // recovered from the live mask when the merge is rebuilt; see
            // _maskForObject.
            const mergedMask = (this.multiState && this.multiState.enabled)
                || this._mergeWanted();
            // ...and whether this is a switch at all. Several callers ask for
            // the object already current - the sequence strip when a residue
            // of it is clicked, the session restore to put a selection back -
            // and for those nothing about the timeline may move.
            const wasShowing = this.currentObjectName;
            // Save current object's selection state and viewer state
            if (this.currentObjectName && this.currentObjectName !== newObjectName && this.objectsData[this.currentObjectName]) {
                const obj = this.objectsData[this.currentObjectName];
                this._saveVisibilityToObjects();
                obj.viewerState = {
                    rotation: this._deepCopyMatrix(this.viewerState.rotation),
                    zoom: this.viewerState.zoom,
                    ortho: this.viewerState.ortho,
                    focalLength: this.viewerState.focalLength,
                    center: this.viewerState.center ? { ...this.viewerState.center } : null,
                    extent: this.viewerState.extent,
                    extentAspect: this.viewerState.extentAspect ? { ...this.viewerState.extentAspect } : null,
                    _wholeSceneSpan: !!this.viewerState._wholeSceneSpan,
                    _baseHalf: this.viewerState._baseHalf ? { ...this.viewerState._baseHalf } : null,
                    currentFrame: this.currentFrame,
                    // THE CLIP TRAVELS WITH THE OBJECT. A slab is Angstrom along
                    // the camera's depth, and objects differ in size by orders
                    // of magnitude - a slab set on a peptide cuts a ribosome in
                    // half, and one set on a ribosome does nothing to a peptide.
                    // It rides with the rest of the per-object view state.
                    clipNear: this.clipNear,
                    clipFar: this.clipFar,
                    clipFade: this.clipFade,
                    // ...AND SO DOES THE STYLE. A ribosome is drawn as a tube
                    // because a ribbon of it is a tangle; a peptide beside it
                    // is not, and switching between the two should not mean
                    // setting the style again each time. The flag rides along
                    // with it so an automatic choice stays automatic and a
                    // hand-picked one stays picked.
                    style: this.style,
                    styleChosen: !!this.styleChosen
                };

                // Persist scatter metadata (labels/limits) from renderer before switching away
                if (this.scatterRenderer && this.objectHasScatter(this.currentObjectName)) {
                    const meta = obj.scatterConfig || {};
                    meta.xlabel = this.scatterRenderer.xLabel || meta.xlabel || 'X';
                    meta.ylabel = this.scatterRenderer.yLabel || meta.ylabel || 'Y';
                    meta.xlim = [this.scatterRenderer.xMin, this.scatterRenderer.xMax];
                    meta.ylim = [this.scatterRenderer.yMin, this.scatterRenderer.yMax];
                    obj.scatterConfig = meta;
                }
            }

            // Switch to new object
            // ... and drop the residue selection with it: the selection is a set
            // of position indices, meaningful only against the object it was
            // made on (see clearResidueSelection).
            //
            // NOT WHILE SEVERAL ARE MERGED. There the indices are the merged
            // array's and mean the same thing whichever object is being
            // edited - and the strip SETS the edited object from where you
            // clicked, so clearing here would throw away the selection that
            // asked for the switch.
            // ...BUT THE FOCUS MODE KEEPS ONE PER OBJECT. The camera already
            // is per object, so dropping the selection alone left a returning
            // reader parked at the pocket they had focused with nothing marked
            // and no side chains. parts/focus.js holds the memory; it is the
            // MODE's and is dropped with it.
            if (this._focusRememberBeforeSwitch) {
                this._focusRememberBeforeSwitch(this.currentObjectName, mergedMask);
            }
            if (this.currentObjectName !== newObjectName && !mergedMask) {
                this.clearResidueSelection(opts && opts.skipRender ? { skipRender: true } : undefined);
            }
            this.currentObjectName = newObjectName;

            // Get new object reference
            let newObject = this.objectsData[newObjectName];

            // Exit overlay mode if switching to single-frame object
            if (this.overlayState.enabled && newObject && newObject.frames) {
                if (newObject.frames.length <= 1) {
                    // Exit overlay mode for single-frame objects
                    this._exitOverlayMode(newObject, 0);
                }
            }

            // Invalidate segment cache to ensure contacts and other object-specific data are regenerated
            this._invalidateSegmentCache();

            // Invalidate shadow cache since shadows depend on object geometry, not just rotation
            // Different objects have different geometries, so shadows must be recalculated
            this._invalidateShadowCache();
            this.lastShadowRotationMatrix = null;

            // Clear renderer bonds (will be restored from object data when frames load)
            this.bonds = null;

            // Ensure object has visibilityState initialized
            if (!this.objectsData[newObjectName]) {
                this.objectsData[newObjectName] = {};
            }
            if (!this.objectsData[newObjectName].visibilityState) {
                this.objectsData[newObjectName].visibilityState = {
                    positions: new Set(),
                    chains: new Set(),
                    heatmapBoxes: [],
                    visibilityMode: 'default'
                };
            }

            // Get the correct coords length from the new object's first frame for normalization
            // This ensures normalization uses the correct size, not the previous object's coords
            newObject = this.objectsData[newObjectName];
            const firstFrame = newObject?.frames?.[0];
            const correctCoordsLength = firstFrame?.coords?.length || 0;

            // Restore selection state
            const savedState = this.objectsData[newObjectName].visibilityState;

            // ...and it is not restored under a merge either: what is hidden on
            // screen stays hidden, whichever object is being edited. Only the
            // PAE boxes travel, since the map belongs to the new object.
            if (mergedMask) {
                this.visibilityModel.heatmapBoxes = (savedState.heatmapBoxes || []).map((b) => ({ ...b }));
            } else {
                // Apply the saved selection directly to visibilityModel (bypassing setVisibility's normalization)
                this.visibilityModel.positions = new Set(savedState.positions);
                this.visibilityModel.chains = new Set(savedState.chains);
                this.visibilityModel.heatmapBoxes = savedState.heatmapBoxes.map(box => ({ ...box }));
                this.visibilityModel.visibilityMode = savedState.visibilityMode;

                // Only normalize if in default mode with empty positions, using correct coords length
                if (this.visibilityModel.visibilityMode === 'default' &&
                    (!this.visibilityModel.positions || this.visibilityModel.positions.size === 0)) {
                    this.visibilityModel.positions = new Set();
                    for (let i = 0; i < correctCoordsLength; i++) {
                        this.visibilityModel.positions.add(i);
                    }
                }
            }

            // Populate entropy data from MSA if available
            if (this.objectsData[newObjectName]?.msa?.msasBySequence && this.objectsData[newObjectName]?.msa?.chainToSequence && window.MSA) {
                // ...for everything DRAWN, not the object just switched to
                this.entropy = this.entropyForDrawn();
                this._updateEntropyOptionVisibility();
            } else if (this.colorMode === 'entropy') {
                // If entropy mode is active but no MSA, try to map it anyway
                const objectName = this.currentObjectName;
                if (objectName && this.objectsData[objectName] && window.MSA) {
                    this.entropy = this.entropyForDrawn();
                    this._updateEntropyOptionVisibility();
                } else {
                    this.entropy = undefined;
                }
            } else {
                // No MSA data - clear entropy
                this.entropy = undefined;
            }

            // Save the restored selection state (setVisibility would do this,
            // but we're bypassing it) - per object under a merge, where the
            // live mask is not any one object's.
            this._saveVisibilityToObjects();

            // Restore viewer state from new object (fallback to defaults if missing)
            const obj = this.objectsData[newObjectName];
            const saved = obj.viewerState || {
                rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                zoom: 1.0,
                // seeded from the control - see the first of these three defaults
                ortho: this._orthoSetting(),
                focalLength: 200.0,
                center: null,
                extent: null,
                extentAspect: null,
                currentFrame: -1,
                clipNear: null,
                clipFar: null,
                clipFade: CLIP_FADE_DEFAULT,
                style: null,
                styleChosen: false
            };
            // THE CAMERA DOES NOT MOVE WHEN SEVERAL OBJECTS ARE ON SCREEN.
            //
            // Picking a different object to work on is not a request to look
            // somewhere else: both structures are in front of you, framed
            // together, and swinging to one object's saved pose would throw the
            // other off the screen - the same complaint as clicking a name
            // hiding the other, in a different disguise. Only the frame index
            // is taken, since that is which frame of the new object to draw.
            const merged = (this.multiState && this.multiState.enabled)
                || this._mergeWanted();
            // ...AND NEITHER DOES THE TIMELINE, by the same argument. The
            // frame index used to be the one thing taken from the object being
            // switched TO - correct while each object had a timeline of its
            // own, and wrong once they share one: picking a one-frame
            // reference to work on dropped the position to 0 and took the
            // trajectory beside it back to its first frame. Which object you
            // are editing is not a request to move anything.
            this.viewerState = merged ? {
                ...this.viewerState,
                currentFrame: this.currentFrame
            } : {
                rotation: this._deepCopyMatrix(saved.rotation),
                zoom: saved.zoom,
                // older saves carry the boolean instead; false meant orthographic
                ortho: (typeof saved.ortho === 'number') ? saved.ortho
                    : (saved.perspectiveEnabled ? 0.5 : 1),
                focalLength: saved.focalLength,
                center: saved.center ? { ...saved.center } : null,
                extent: saved.extent,
                extentAspect: saved.extentAspect ? { ...saved.extentAspect } : null,
                _wholeSceneSpan: !!saved._wholeSceneSpan,
                _baseHalf: saved._baseHalf ? { ...saved._baseHalf } : null,
                // 🔴 THE LIVE POSITION WHERE THIS IS NOT A SWITCH. Asking for
                // the object already shown restored its SAVED frame over the
                // one on screen, so a reader who had scrubbed to the middle
                // of a trajectory was dropped back at whatever position that
                // object was last left at - by clicking a residue of it in
                // the sequence strip, which calls this with the current name.
                // Older than the last-frame rule below and found with it.
                currentFrame: newObjectName === wasShowing
                    ? this.currentFrame : saved.currentFrame
            };

            // ...and its clip. An object that has never been clipped comes back
            // unclipped, rather than inheriting the slab of whatever was on
            // screen before it.
            // ...and neither does the clip, for the same reason: a slab set on
            // one of two merged structures is a slab through the picture, and
            // the picture has not changed.
            if (!merged) {
                this.clipNear = (typeof saved.clipNear === 'number') ? saved.clipNear : null;
                this.clipFar = (typeof saved.clipFar === 'number') ? saved.clipFar : null;
                this.clipFade = (typeof saved.clipFade === 'number')
                    ? saved.clipFade : CLIP_FADE_DEFAULT;
            }

            // ...AND ITS STYLE, for the same reason the clip travels: what is
            // right for a ribosome is not right for the peptide beside it.
            // An object that has never been drawn (no saved style) keeps
            // whatever is on screen, and the loader's size rule decides for it
            // a moment later - see tubeByDefaultIfBig in src/app/.
            //
            // setStyle, not an assignment: a style carries a whole profile of
            // defaults with it, and half-switching leaves the panel describing
            // one style while the renderer draws another.
            // ...AND THE STYLE FOLLOWS UNDER A MERGE TOO, now that the style
            // belongs to the object. It used to be held back here: one array
            // was drawn one way, so adopting the newly picked object's style
            // would have restyled every other structure with it. It no longer
            // does - each drawn object is painted in its own style (see
            // drawnStyleGroups) - so what this changes is only which object
            // the Style panel is describing, which is exactly what picking an
            // object in Multi is asking for.
            this.styleChosen = merged ? this.styleChosen : !!saved.styleChosen;
            const ownStyle = merged
                ? (newObject && (newObject.style
                    || (newObject.viewerState && newObject.viewerState.style)))
                : saved.style;
            if (merged && ownStyle && ownStyle !== this.style && this.setStyle) {
                // quiet: the frames are not loaded yet, and the picture does
                // not change anyway - only the panel does
                this.setStyle(ownStyle, true);
            }
            if (!merged && saved.style && saved.style !== this.style && this.setStyle) {
                // ...ASKED ABOUT THE OBJECT BEING SWITCHED TO, not the one on
                // screen. The frames are loaded by the caller, after this, so
                // this.coords is still the PREVIOUS object's - and a small
                // structure following a huge one had its cartoon refused on
                // the huge one's size and came back as a tube.
                const fr = obj.frames && obj.frames[
                    (saved.currentFrame >= 0 ? saved.currentFrame : 0)];
                const nPos = (fr && fr.coords && fr.coords.length) || 0;
                const fits = saved.style !== 'cartoon' || this.cartoonForce
                    || !this._cartoonWouldFit || this._cartoonWouldFit(nPos).ok;
                if (fits) {
                    const force = this.cartoonForce;
                    this.cartoonForce = true;      // the size question is settled
                    // ...AND NOT A PIXEL DRAWN HERE. setStyle ends in a render,
                    // and at this point the new object's frames are not loaded
                    // yet - this.coords still holds the PREVIOUS object's. On a
                    // switch from a ribosome to a peptide that render built a
                    // full cartoon of the ribosome and threw it away a moment
                    // later when 68 positions replaced 17,550: measured 1,150
                    // to 1,550 ms of the 2 s the switch took, all of it wasted.
                    // The caller draws once the frames are in.
                    this.setStyle(saved.style, true);
                    this.cartoonForce = force;
                }
            }

            // Restore currentFrame from viewerState
            this.currentFrame = this.viewerState.currentFrame;

            // 🔴 SWITCHING TO AN OBJECT SHOWS ITS LAST FRAME, WHICH IS THE ONE
            // IT ENDED ON. Asked for: "when switching between objects, can we
            // have the last frame displayed? since that is the final". For a
            // fold the first frame is the coarsest sampler step - half
            // collapsed, backbone that does not join up - and the last is the
            // answer the model gives.
            //
            // 🔴 AND A REMEMBERED POSITION IS NOT KEPT, because the one that
            // matters most is STALE. An object's frame is written when you
            // switch AWAY from it, so a fold left at frame 0 while it had one
            // frame keeps that 0 while the sampler goes on filling it - and
            // coming back lands at the beginning of a trajectory whose end the
            // reader has never seen. Keeping the old position sounds kinder
            // and is wrong exactly where it was asked about. Measured: 0 of 4.
            //
            // Never on the MERGED path: several objects share one timeline
            // there, and moving it is what "picking an object to work on does
            // not move anything" refuses.
            // 🔴 AND ONLY WHEN THE OBJECT ACTUALLY CHANGES. `_switchToObject`
            // is called with the name already current by two paths that are
            // not switches at all - `panels/seq.js` when a residue of the
            // drawn object is clicked, and `app/session.js` to put a
            // selection back - and moving the frame there takes a reader who
            // has scrubbed to the middle of a trajectory and drops them at
            // the end for clicking on it. Reported as: this broke something.
            if (!merged && newObjectName !== wasShowing) {
                const frameCount = (obj.frames && obj.frames.length) || 0;
                if (frameCount > 0) {
                    this.currentFrame = frameCount - 1;
                    this.viewerState.currentFrame = this.currentFrame;
                }
            }

            // Restore scatter plot for the new object using its stored data/metadata
            if (this.scatterRenderer) {
                this.updateScatterData(newObjectName);
                // ...THIS OBJECT'S OWN FRAME. The scatter holds one point
                // per frame of the object being edited, so a timeline
                // position past its end would highlight a point it has not
                // got. _parkedFrameIndex is the resolved answer.
                this.scatterRenderer.currentFrameIndex =
                    this._parkedFrameIndex(this.currentObjectName);
                this.scatterRenderer.render();
                // Update visibility to hide scatter container if new object has no scatter data
                this.updateScatterContainerVisibility();
            }

            // Rebuild sequence viewer for the new object to prevent stale data
            if (typeof window !== 'undefined' && window.SEQ && window.SEQ.buildView) {
                // Rebuild sequence view for the new object without tearing down the strip first,
                // avoiding a blank painted frame and skipping untouched merged strips.
                (window.SEQ.buildViewDeferred || window.SEQ.buildView)();
            }

            // Focal length is derived from the ortho value AND the object's
            // size, so it cannot simply be carried across with the restored
            // viewer state - a saved 200 belongs to whatever object saved it.
            // Re-run the control, which is the one thing that knows how to turn
            // an ortho value into a focal length for the object now in view.
            if (this.orthoSlider) {
                this.orthoSlider.dispatchEvent(new Event('input'));
            }

            // ...AND THE CAPTURE PANEL, if it is open. A different object has a
            // different answer to "is there a trajectory to record": switching
            // from one with frames to one without left a Frames button that
            // recorded nothing, and switching the other way left the button
            // missing until the panel was closed and opened again.
            if (this._savePanel && !this._captureBusy) this._rebuildSavePanel();

            // ...AND THE PAE PANEL, which follows the object being edited when
            // that object is drawn. Under a merge nothing else here reloads a
            // frame, so this is the only thing that would ask.
            this._syncPaeToDrawn();
            if (skipRender && this._focusRecallAfterSwitch) {
                this._focusRecallAfterSwitch(newObjectName, mergedMask);
            }

            // Note: _composeAndApplyMask will be called by setFrame after the frame data is loaded
        },

        // Add a new object
        addObject(name) {
            if (this._disposed) return;
            // A NEW OBJECT JOINS WHAT IS ON SCREEN. The shown set is a list of
            // names, and one that does not mention the object just loaded
            // leaves it invisible - so a fetch, a Copy or a drag-and-drop while
            // two structures are up would appear to have done nothing.
            //
            // INCLUDING FROM AN EMPTY SET. Everything switched off is a state
            // the user can be in, and loading a file from there is a request
            // to see that file: leaving the set empty made the load look like
            // it had failed. Only a set at all - a null set is the resting
            // state, where the object being edited is drawn and this one is
            // about to become it.
            if (this.shownObjects instanceof Set) {
                this.shownObjects.add(name);
            }
            // ...and it is new to the CAMERA, which will widen once to take it
            // in. A re-fetch under the same name counts: the structure behind
            // it can be anywhere.
            if (this._framedObjects) this._framedObjects.delete(name);
            const objectExists = this.hasObject(name);
            const existingScatterConfig = objectExists
                ? (this.objectsData[name].scatterConfig || null)
                : null;

            this.stopAnimation();

            // If object with same name already exists, only clear if it has no frames
            // (preserves loaded frames during data refresh)
            if (objectExists) {
                const hasFrames = this.objectsData[name].frames && this.objectsData[name].frames.length > 0;

                if (hasFrames) {
                    // Object already has frames (from data load), switch to it if inactive and keep frames intact
                    if (this.currentObjectName !== name) {
                        this._switchToObject(name);
                        if (this.objectSelect) {
                            this.objectSelect.value = name;
                        }
                    }
                    return;
                } else {
                    // Object exists but is empty, preserve scatter config if it exists
                    const preservedScatterConfig = existingScatterConfig;

                    this.objectsData[name].frames = [];
                    this.objectsData[name].maxExtent = 0;
                    this.objectsData[name].stdDev = 0;
                    this.objectsData[name].globalCenterSum = new Vec3(0, 0, 0);
                    this.objectsData[name].totalPositions = 0;
                    this.objectsData[name]._lastPlddtFrame = -1;
                    this.objectsData[name]._lastPaeFrame = -1;
                    // Don't clear visibilityState - preserve it
                    // Don't clear scatterConfig - preserve it
                    if (preservedScatterConfig) {
                        this.objectsData[name].scatterConfig = preservedScatterConfig;
                    }
                }
            } else {
                // Create new object
                this.objectsData[name] = {
                    maxExtent: 0,
                    stdDev: 0,
                    frames: [],
                    globalCenterSum: new Vec3(0, 0, 0),
                    totalPositions: 0,
                    _lastPlddtFrame: -1,
                    _lastPaeFrame: -1,
                    bonds: null,
                    contacts: null,
                    visibilityState: {
                        positions: new Set(),
                        chains: new Set(),
                        heatmapBoxes: [],
                        visibilityMode: 'default'
                    },
                    viewerState: {
                        rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                        zoom: 1.0,
                        ortho: this._orthoSetting(),
                        focalLength: 200.0,
                        center: null,
                        extent: null,
                extentAspect: null,
                        currentFrame: -1
                    },
                    // Initialize scatterConfig with neutral defaults; labels/limits can be set per object
                    scatterConfig: {
                        xlabel: 'X',
                        ylabel: 'Y',
                        xlim: null,
                        ylim: null
                    }
                };

                // Add to dropdown
                if (this.objectSelect) {
                    const existingOption = Array.from(this.objectSelect.options).find(opt => opt.value === name);
                    if (!existingOption) {
                        const option = document.createElement('option');
                        option.value = name;
                        option.textContent = name;
                        this.objectSelect.appendChild(option);
                    }
                }
            }

            // Switch to object (handles save/restore)
            this._switchToObject(name);

            this.currentFrame = -1;
            this._invalidateSegmentCache();

            if (this.objectSelect) {
                this.objectSelect.value = name;
            }

            this.setFrame(-1);
        },

        // Add a frame (data is raw parsed JSON)
        addFrame(data, objectName) {
            if (this._disposed) return;
            let targetObjectName = objectName;
            if (!targetObjectName) {
                targetObjectName = this.currentObjectName;
            }

            if (!targetObjectName) {
                // This can happen if addFrame is called before new_obj
                console.warn("addFrame: No object active. Creating '0'.");
                this.addObject("0");
                targetObjectName = "0";
            }

            if (!this.hasObject(targetObjectName)) {
                console.error(`addFrame: Object '${targetObjectName}' does not exist. Creating it.`);
                this.addObject(targetObjectName);
            }

            const object = this.objectsData[targetObjectName];
            const newFrameIndex = object.frames.length; // Index of frame we're about to add

            // SUPERPOSE ONTO THE FRAME BEFORE IT, which viewer.py used to do
            // with numpy before the payload was built.
            //
            // TO THE PREVIOUS FRAME, because Python chained it: each frame was
            // aligned to the running result, which then became the reference.
            //
            // The two are all but indistinguishable in practice - Kabsch is very
            // nearly transitive, and chained against align-to-frame-zero differs
            // by at most 0.0006 A over rigid, sheared and twisting trajectories
            // measured against numpy. This matches what the notebook did, which
            // is the reason to prefer it; do not expect a test to catch a change
            // here, because none can.
            //
            // Only when the shapes match: a frame with a different number of
            // positions is a different structure, and Kabsch has nothing to say
            // about it. That was Python's test too.
            //
            // It runs HERE because addFrame is the one funnel - a static load
            // from show(), a frame streamed into a live cell, and an embed's
            // own addFrame all arrive through it.
            if (data && data.align && data.coords && newFrameIndex > 0
                && typeof align_a_to_b === 'function') {
                const prev = object.frames[newFrameIndex - 1];
                if (prev && prev.coords && prev.coords.length === data.coords.length) {
                    if (typeof kabschRigidTransform === 'function' && typeof applyRigidTransformPoints === 'function') {
                        const xf = kabschRigidTransform(data.coords, prev.coords, data.allow_reflection === true);
                        data.coords = applyRigidTransformPoints(data.coords, xf);
                        data.coordsFlat = null;
                        const u = xf.u, t = xf.t;
                        if (data.sidechains && data.sidechains.frameOf && data.sidechains.coef) {
                            const fo = data.sidechains.frameOf;
                            let loose = false;
                            for (let k = 0; k < fo.length; k++) if (fo[k] === -1) { loose = true; break; }
                            if (loose) {
                                const coef = Float32Array.from(data.sidechains.coef);
                                for (let k = 0; k < fo.length; k++) {
                                    if (fo[k] !== -1) continue;
                                    const x = coef[k * 3], y = coef[k * 3 + 1], z = coef[k * 3 + 2];
                                    coef[k * 3] = u[0] * x + u[1] * y + u[2] * z;
                                    coef[k * 3 + 1] = u[3] * x + u[4] * y + u[5] * z;
                                    coef[k * 3 + 2] = u[6] * x + u[7] * y + u[8] * z;
                                }
                                data.sidechains = Object.assign({}, data.sidechains, { coef });
                            }
                        }
                        if (data.heavyAtoms && data.heavyAtoms.coords && data.heavyAtoms.coords.length) {
                            const src = data.heavyAtoms.coords;
                            const dst = new Float32Array(src.length);
                            for (let k = 0; k + 2 < src.length; k += 3) {
                                const x = src[k], y = src[k + 1], z = src[k + 2];
                                dst[k] = t[0] + u[0] * x + u[1] * y + u[2] * z;
                                dst[k + 1] = t[1] + u[3] * x + u[4] * y + u[5] * z;
                                dst[k + 2] = t[2] + u[6] * x + u[7] * y + u[8] * z;
                            }
                            data.heavyAtoms = Object.assign({}, data.heavyAtoms, { coords: dst });
                        }
                    } else {
                        data.coords = align_a_to_b(data.coords, data.coords, prev.coords,
                            data.allow_reflection === true);
                        data.coordsFlat = null;
                    }
                }
            }

            // 🔴 A TRAJECTORY'S FRAMES DESCRIBE ONE MOLECULE, AND ONLY ITS
            // COORDINATES MOVE. Every model of a multi-model file is parsed on
            // its own, so each frame arrived carrying its OWN chains, names,
            // residue numbers, types and elements - thirty copies of five
            // identical arrays on a thirty-frame trajectory. Beyond the memory,
            // nothing downstream could tell that two frames' metadata were the
            // same thing, because they were not the same object: every cache
            // that could have compared them by identity had to compare them by
            // content, or give up and recompute.
            //
            // Shared here, at the one funnel every frame arrives through, and
            // only where the contents are equal - so this cannot change what
            // any frame says, only how many arrays say it. Chained through the
            // previous frame, so a whole trajectory collapses onto frame 0's.
            //
            // 🔴 IT IS SAFE BECAUSE THESE ARRAYS ARE READ AND NEVER WRITTEN.
            // Both writers copy first: _materialiseSidechains slices before it
            // appends, and the length padding in the segment build now builds a
            // new array instead of pushing into this one - which it had no
            // right to do even when the array belonged to one frame.
            const prevFrame = newFrameIndex > 0
                ? this.objectsData[targetObjectName].frames[newFrameIndex - 1]
                : null;
            if (prevFrame && data) {
                const sameContents = (a, b) => {
                    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
                    return true;
                };
                for (const f of ['chains', 'position_types', 'position_names',
                    'residue_numbers', 'position_elements', 'plddts']) {
                    const a = data[f]; const b = prevFrame[f];
                    if (a && b && a !== b && a.length === b.length
                        && a.length > 0 && sameContents(a, b)) {
                        data[f] = b;
                    }
                }
            }

            // Add frame to object
            this.objectsData[targetObjectName].frames.push(data);

            // ...and NOT the ligand groups, which are derived from the
            // frame whenever something asks - see ligandGroupsForFrame.

            // If this was the active object and it was on last frame, stay on last frame.
            // Store contacts if provided in data (object-level)
            if (data.contacts !== undefined && data.contacts !== null) {
                object.contacts = data.contacts;
            }

            // Store explicit bonds if provided in data (object-level)
            if (data.bonds !== undefined && data.bonds !== null) {
                object.bonds = data.bonds;
            }
            // ...and the file's own disulfides, BY RESIDUE. Object-level and
            // not per frame, which is the whole point: a disulfide is a fact
            // about the molecule, and re-deciding it from this frame's
            // geometry is what made the count flicker. See
            // _materialiseSidechains.
            if (data.disulfideResidues !== undefined
                && data.disulfideResidues !== null) {
                object.disulfideResidues = data.disulfideResidues;
            }
            // ...and the file's other covalent links, by residue and atom name
            // - a haem's thioether bonds to its cysteines, an inhibitor bonded
            // to a side chain. Same reasoning, same lifetime.
            if (data.covalentLinks !== undefined && data.covalentLinks !== null) {
                object.covalentLinks = data.covalentLinks;
                // ...and the residues they name open with their side chains
                // out, because the link cannot be drawn without them. See
                // _seedCovalentSidechains: once, at load, never per frame.
                if (this._seedCovalentSidechains) this._seedCovalentSidechains(object);
            }

            // Store frame-level color if provided in data
            // Color is handled entirely through the hierarchy resolver in getAtomColor
            if (data.color !== undefined && data.color !== null) {
                this._invalidateSegmentCache();
            }

            // Update object-level tracking (for optimization during resolution)
            if (this._hasPlddtData(data)) {
                object._lastPlddtFrame = newFrameIndex;
            } else if (newFrameIndex === 0) {
                object._lastPlddtFrame = -1; // No plddt in first frame
            }

            if (window.Heatmap && window.Heatmap.isValid(data.pae)) {
                object._lastPaeFrame = newFrameIndex;
            } else if (newFrameIndex === 0) {
                object._lastPaeFrame = -1; // No PAE in first frame
            }

            // Update scatter renderer if new frame has scatter data
            if (this.scatterRenderer && data.scatter && Array.isArray(data.scatter) && data.scatter.length === 2) {
                try {
                    this.scatterRenderer.addPoint(data.scatter[0], data.scatter[1]);
                } catch (e) {
                    console.error("Error adding scatter point:", e);
                }
            }

            // If this is the first frame and overlay should be auto-enabled, enable it now
            // Use _enterOverlayMode instead of toggleOverlay for atomic state management
            let justAutoEnabledOverlay = false;
            if (this.overlayState.shouldAutoEnable && object.frames.length === 1 && !this.overlayState.enabled) {
                // Use atomic entry to overlay mode
                this._enterOverlayMode(object, false);
                this.overlayState.shouldAutoEnable = false;  // Only auto-enable once
                justAutoEnabledOverlay = true;  // Flag to skip re-merge on this frame
            }

            // Set view to this object
            if (this.currentObjectName !== targetObjectName) {
                this.stopAnimation(); // Stop if playing on another obj
                this.clearResidueSelection();   // indices belong to the old object
                this.currentObjectName = targetObjectName;
                this.lastRenderedFrame = -1; // Reset frame tracking on object change
                if (this.objectSelect) {
                    this.objectSelect.value = targetObjectName;
                }
            }

            // If color was provided and we're not in batch mode, render immediately to apply new colors
            if (data.color !== undefined && data.color !== null && !this._batchLoading) {
                this.render('addFrame-color');
            }

            // a replaceFrame of the same molecule keeps its measurements - see there
            if (this._heldStats && this._heldStats.object === object) {
                this._growHeldObjectStats(object, this._heldStats);
            } else {
                this._recomputeObjectStats(object);
            }
            // ...AND THE CAMERA'S DISTANCE, when nothing else will set it. The
            // ortho slider recomputes the focal length on every input; a shell
            // without one (an embed, a notebook) never did, so a config asking
            // for perspective would have got the 200 default - a distance with
            // no relation to the structure in front of it. Here, because this
            // is where stdDev becomes known.
            if (!this.orthoSlider && isPerspective(this.viewerState)) {
                this.viewerState.focalLength =
                    focalLengthFor(this.drawnStats() || object,
                        this.viewerState.ortho);
            }

            // First frame in: re-apply the Ortho slider, which sets both the
            // perspective flag and a focal length scaled to the object's size.
            // This used to be gated on perspective already being on, which was
            // circular - the slider is what turns it on. With the old default of
            // 1.0 (fully orthographic) that was invisible, but any default below
            // 1.0 never reached the renderer for the first object loaded: the
            // slider showed perspective while the view stayed flat.
            // Skip during batch loading to avoid unnecessary renders.
            if (object.frames.length === 1 && this.orthoSlider && !this._batchLoading) {
                this.orthoSlider.dispatchEvent(new Event('input'));
            }

            // If in overlay mode, re-merge to include the new frame
            // Skip re-merge if we just auto-enabled overlay on this frame (toggleOverlay already did it)
            if (this.overlayState.enabled && !this._batchLoading && !justAutoEnabledOverlay) {
                // Re-merge all frames when new frame added in overlay mode
                const merged = this._mergeFrameRange(object, 0, object.frames.length - 1);

                if (merged) {
                    // Store overlay-specific data from merge result
                    this.overlayState.frameIdMap = merged.frameIdMap;
                    this.overlayState.autoColor = merged.autoColor;

                    this._invalidateSegmentCache();

                    // Load re-merged data
                    this._loadDataIntoRenderer(merged, false);
                }
            }

            // Skip setFrame during batch loading to avoid expensive renders
            // We'll render once at the end in updateViewerFromGlobalBatch
            // In overlay mode, DON'T call setFrame - it would load individual frame data instead of merged
            if (!this.isPlaying && !this._batchLoading) {
                if (!this.overlayState.enabled) {
                    // Non-overlay: load the new frame normally
                    this.setFrame(object.frames.length - 1);
                } else {
                    // Overlay mode: just set currentFrame without loading individual frame data
                    this.currentFrame = 0;
                    this.render('addFrame-overlay');
                }
            } else if (!this.isPlaying) {
                // During batch loading, just update the frame index without rendering
                if (!this.overlayState.enabled) {
                    this.currentFrame = object.frames.length - 1;
                } else {
                    // Overlay mode: keep frame 0 which has merged data
                    this.currentFrame = 0;
                }
                this.lastRenderedFrame = -1; // Mark as needing render
            }

            // UI updates moved to handleIncrementalStateUpdate for performance

            // Handle autoplay
            if (this.autoplay && !this.isPlaying && this.currentObjectName) {
                // Check if the current object now has multiple frames
                const obj = this.objectsData[this.currentObjectName];
                if (obj && obj.frames.length > 1) {
                    this.startAnimation();
                }
            }
        },

        /**
         * Replace the LAST frame of an object rather than appending one.
         *
         * THE FRAME COUNT DOES NOT MOVE, which is the whole point: an
         * animation that walks a structure from one conformation to another
         * wants to change what is drawn sixty times a second, and doing that
         * with addFrame leaves sixty frames on the play bar and a viewer that
         * has to be rebuilt to get rid of them. Replacing in place costs
         * nothing but the redraw that was going to happen anyway.
         *
         * IT ALREADY EXISTED, in `parts/ui.js`'s handleReplaceFrame - pop, then
         * addFrame - and only a notebook could reach it, over a
         * BroadcastChannel. Same shape as the slab, the side chains and the
         * superposition before it, and ui.js calls this now so there is one
         * copy of the pop.
         *
         * THE LAST ONE, not an arbitrary index. `addFrame` pushes, and it is
         * where the alignment against the previous frame and the pLDDT/PAE
         * tracking are done - reaching those for a frame in the middle means
         * taking addFrame apart, and no caller has wanted it.
         *
         * @param {Object} frame the replacement, in addFrame's shape
         * @param {string} [objectName] defaults to the current object
         * @returns {this},
         */
        _resetPositionKeyedState(object, name, nextLen) {
            if (!object) return;
            for (const field of OBJECT_STATE) {
                if (!field.remap || field.remap.name === 'remapWhole') continue;
                if (field.key === 'color') {
                    if (object.color && object.color.type === 'advanced' && object.color.value && object.color.value.position) {
                        const nextVal = Object.assign({}, object.color.value);
                        delete nextVal.position;
                        object.color = Object.keys(nextVal).length ? { type: 'advanced', value: nextVal } : null;
                    }
                } else if (field.key === 'contacts') {
                    if (Array.isArray(object.contacts)) {
                        const kept = object.contacts.filter((c) => Array.isArray(c) && typeof c[0] === 'string');
                        object.contacts = kept.length ? kept : null;
                    } else {
                        object.contacts = null;
                    }
                } else {
                    object[field.key] = null;
                }
            }
            object.visibilityState = {
                positions: new Set(),
                chains: new Set(),
                heatmapBoxes: [],
                visibilityMode: 'default',
            };
            const merged = (this.multiState && this.multiState.enabled)
                || (typeof this._mergeWanted === 'function' && this._mergeWanted());
            if (name === this.currentObjectName && !merged && this.visibilityModel) {
                const posSet = new Set();
                const cnt = Math.max(0, nextLen | 0);
                for (let i = 0; i < cnt; i++) posSet.add(i);
                this.visibilityModel.positions = posSet;
                this.visibilityModel.chains = new Set();
                this.visibilityModel.heatmapBoxes = [];
                this.visibilityModel.visibilityMode = 'default';
                if (typeof this.clearResidueSelection === 'function') this.clearResidueSelection();
            }
            this._opacityVersion = (this._opacityVersion || 0) + 1;
            if (this._drawnOpacityCache) this._drawnOpacityCache.valid = false;
            this.colorsNeedUpdate = true;
            this.plddtColorsNeedUpdate = true;
            this._segmentColourKeyValue = null;
        },

        replaceFrame(frame, objectName, opts = {}) {
            if (this._disposed) return this;
            const name = objectName || this.currentObjectName
                || Object.keys(this.objectsData)[0];
            if (!this.hasObject(name)) {
                throw new Error(`replaceFrame: no object ${JSON.stringify(name)}`);
            }
            let nextLen = 0;
            let validCoords = false;
            if (frame && typeof frame === 'object') {
                if (frame.coordsFlat && frame.coordsFlat.length > 0) {
                    const cf = frame.coordsFlat;
                    if (typeof cf.length === 'number' && cf.length >= 3 && cf.length % 3 === 0) {
                        validCoords = true;
                        for (let i = 0; i < cf.length; i++) {
                            if (typeof cf[i] !== 'number' || !Number.isFinite(cf[i])) {
                                validCoords = false;
                                break;
                            }
                        }
                        if (validCoords) nextLen = (cf.length / 3) | 0;
                    }
                } else if (Array.isArray(frame.coords) && frame.coords.length > 0) {
                    validCoords = true;
                    for (let i = 0; i < frame.coords.length; i++) {
                        const c = frame.coords[i];
                        if (!c || typeof c !== 'object') { validCoords = false; break; }
                        const isSeq = Array.isArray(c) || ArrayBuffer.isView(c);
                        const x = isSeq ? c[0] : c.x;
                        const y = isSeq ? c[1] : c.y;
                        const z = isSeq ? c[2] : c.z;
                        if (typeof x !== 'number' || !Number.isFinite(x)
                            || typeof y !== 'number' || !Number.isFinite(y)
                            || typeof z !== 'number' || !Number.isFinite(z)) {
                            validCoords = false;
                            break;
                        }
                    }
                    if (validCoords) nextLen = frame.coords.length;
                }
            }
            if (!validCoords || !(nextLen > 0)) {
                throw new Error('replaceFrame: frame must be an object with non-empty coords (finite numbers required)');
            }
            const object = this.objectsData[name];
            const resetObj = !!(opts && opts.resetObject);
            const snapKeys = new Set([
                'center', 'maxExtent', 'stdDev', 'totalPositions', '_statsAcc', '_extentSum',
                '_lastPlddtFrame', '_lastPaeFrame', 'alignTransform', 'contacts', 'bonds',
                'disulfideResidues', 'covalentLinks', 'sse', 'pairs', 'sidechains', 'bases',
                'elements', 'hiddenBackbone', 'sidechainColor', 'opacity', 'color',
            ]);
            if (typeof OBJECT_STATE !== 'undefined' && Array.isArray(OBJECT_STATE)) {
                for (let i = 0; i < OBJECT_STATE.length; i++) {
                    if (OBJECT_STATE[i] && OBJECT_STATE[i].key) snapKeys.add(OBJECT_STATE[i].key);
                }
            }
            const objSnap = [];
            for (const k of snapKeys) {
                const had = Object.prototype.hasOwnProperty.call(object, k);
                objSnap.push([k, had, had ? object[k] : undefined]);
            }
            const prevVisState = object.visibilityState ? {
                positions: object.visibilityState.positions ? new Set(object.visibilityState.positions) : new Set(),
                chains: object.visibilityState.chains ? new Set(object.visibilityState.chains) : new Set(),
                heatmapBoxes: Array.isArray(object.visibilityState.heatmapBoxes) ? object.visibilityState.heatmapBoxes.slice() : [],
                visibilityMode: object.visibilityState.visibilityMode,
            } : object.visibilityState;
            const prevVisModel = this.visibilityModel ? {
                positions: this.visibilityModel.positions ? new Set(this.visibilityModel.positions) : new Set(),
                chains: this.visibilityModel.chains ? new Set(this.visibilityModel.chains) : new Set(),
                heatmapBoxes: Array.isArray(this.visibilityModel.heatmapBoxes) ? this.visibilityModel.heatmapBoxes.slice() : [],
                visibilityMode: this.visibilityModel.visibilityMode,
            } : null;
            const prevGcObj = this._gcObj;
            const prevOpacityVer = this._opacityVersion;
            const prevDrawnOpValid = this._drawnOpacityCache ? this._drawnOpacityCache.valid : undefined;
            const prevColorsNeedUpdate = this.colorsNeedUpdate;
            const prevPlddtColorsNeedUpdate = this.plddtColorsNeedUpdate;
            const prevSegColKey = this._segmentColourKeyValue;

            // Measure previous length before any reset or pop.
            let held = null;
            const last = object.frames && object.frames[object.frames.length - 1];
            const prevLen = last ? (last.coordsFlat && last.coordsFlat.length >= 3
                ? ((last.coordsFlat.length / 3) | 0)
                : (last.coords ? last.coords.length : 0)) : 0;
            if (!resetObj && last && prevLen === nextLen && object.maxExtent > 0 && object.center) {
                held = { object, center: object.center.slice(), maxExtent: object.maxExtent };
            }
            const popped = (object.frames && object.frames.length > 0) ? object.frames.pop() : null;
            const preAddLen = object.frames ? object.frames.length : 0;
            if (popped !== null) {
                // ...and the trackers, which name a frame index that has just
                // stopped existing. addFrame will set them again for the
                // replacement; what must not happen is their pointing past the
                // end in between.
                if (object._lastPlddtFrame >= object.frames.length) {
                    object._lastPlddtFrame = object.frames.length - 1;
                }
                if (object._lastPaeFrame >= object.frames.length) {
                    object._lastPaeFrame = object.frames.length - 1;
                }
            }
            this._heldStats = held;
            try {
                if (resetObj) {
                    object.center = null;
                    object.maxExtent = 0;
                    object.stdDev = 0;
                    object.totalPositions = 0;
                    object._statsAcc = null;
                    object._extentSum = null;
                    object._lastPlddtFrame = -1;
                    object._lastPaeFrame = -1;
                    object.alignTransform = null;
                    object.contacts = null;
                    object.bonds = null;
                    object.disulfideResidues = null;
                    object.covalentLinks = null;
                    delete object.sse;
                    delete object.pairs;
                    delete object.sidechains;
                    delete object.bases;
                    delete object.elements;
                    delete object.hiddenBackbone;
                    delete object.sidechainColor;
                    delete object.opacity;
                    delete object.color;
                    if (this._gcObj === object) this._gcObj = null;
                }
                if (prevLen > 0 && nextLen !== prevLen) {
                    this._resetPositionKeyedState(object, name, nextLen);
                }
                this.addFrame(frame, name);
            } catch (err) {
                if (object.frames) object.frames.length = preAddLen;
                if (popped !== null) object.frames.push(popped);
                for (let i = 0; i < objSnap.length; i++) {
                    const [k, had, val] = objSnap[i];
                    if (had) object[k] = val;
                    else delete object[k];
                }
                object.visibilityState = prevVisState;
                if (prevVisModel && this.visibilityModel) {
                    this.visibilityModel.positions = prevVisModel.positions;
                    this.visibilityModel.chains = prevVisModel.chains;
                    this.visibilityModel.heatmapBoxes = prevVisModel.heatmapBoxes;
                    this.visibilityModel.visibilityMode = prevVisModel.visibilityMode;
                }
                this._gcObj = prevGcObj;
                this._opacityVersion = prevOpacityVer;
                if (this._drawnOpacityCache && prevDrawnOpValid !== undefined) {
                    this._drawnOpacityCache.valid = prevDrawnOpValid;
                }
                this.colorsNeedUpdate = prevColorsNeedUpdate;
                this.plddtColorsNeedUpdate = prevPlddtColorsNeedUpdate;
                this._segmentColourKeyValue = prevSegColKey;
                throw err;
            } finally {
                this._heldStats = null;
            }
            if (resetObj) {
                if (opts.setFrame !== false && typeof this.setFrame === 'function') {
                    this.setFrame(0);
                }
                this.invalidateCaches({ geometry: true, shadows: true, gpuFast: true });
            }
            return this;
        },

        /**
         * Update an object's frame data in place in memory without creating,
         * deleting, or switching objects and without resetting camera state.
         *
         * When `opts.keepTopology` is true and the coordinate length matches with
         * no active side-chain, overlay, or merge state changes, mutates
         * coordinates (and optional `opts.sse`) in place so the WebGL2 station
         * fast path updates in memory without rebuilding meshes or reallocating
         * frame arrays. Otherwise replaces `object.frames[frameIndex]` and
         * reloads drawn arrays in place while keeping `viewerState` untouched
         * unless `opts.preserveCamera === false`.
         *
         * @param {Object} frame Frame payload in addFrame/replaceFrame shape.
         * @param {Object} [opts]
         * @returns {this},
         */
        updateFrameInPlace(frame, opts = {}) {
            if (this._disposed) return this;
            const name = (opts && opts.objectName) || this.currentObjectName
                || Object.keys(this.objectsData)[0];
            if (!this.hasObject(name)) {
                throw new Error(`updateFrameInPlace: no object ${JSON.stringify(name)}`);
            }
            const object = this.objectsData[name];
            const fi = (opts && opts.frameIndex !== undefined)
                ? Number(opts.frameIndex)
                : (this.currentFrame >= 0 ? this.currentFrame : 0);
            if (!Number.isInteger(fi)) {
                throw new Error(`updateFrameInPlace: invalid frame index ${String(opts && opts.frameIndex)}`);
            }
            if (!frame || typeof frame !== 'object') {
                throw new Error('updateFrameInPlace: invalid frame');
            }

            const skipRender = !!(opts && opts.skipRender);
            const preserveCamera = !opts || opts.preserveCamera !== false;
            const keepTopology = !!(opts && opts.keepTopology);
            const hasSidechainsOpt = !!(opts && opts.sidechains !== undefined);
            const hasSseOpt = !!(opts && opts.sse !== undefined);

            if (!object.frames) object.frames = [];
            if (fi < 0 || fi > object.frames.length) {
                throw new Error(`updateFrameInPlace: frame index ${fi} out of range`);
            }

            const srcFlat = frame.coordsFlat && frame.coordsFlat.length > 0 ? frame.coordsFlat : null;
            const srcArr = !srcFlat && frame.coords && frame.coords.length > 0 ? frame.coords : null;
            const newLen = srcFlat ? ((srcFlat.length / 3) | 0) : (srcArr ? srcArr.length : 0);
            if (!(newLen > 0)) {
                throw new Error('updateFrameInPlace: frame has no coordinates');
            }

            const canFastTopologyPath = keepTopology
                && newLen > 0
                && !hasSidechainsOpt
                && !(object.sidechains && object.sidechains.size > 0)
                && (!this.sidechainMap || this.sidechainMap.size === 0)
                && !(this.overlayState && this.overlayState.enabled)
                && !(this.multiState && this.multiState.enabled)
                && !(typeof this._mergeWanted === 'function' && this._mergeWanted())
                && name === this.currentObjectName
                && this.currentFrame === fi
                && object.frames[fi]
                && this.coords && this.coords.length === newLen
                && frame.bonds === undefined
                && frame.chains === undefined
                && frame.position_types === undefined
                && frame.position_names === undefined
                && frame.residue_numbers === undefined
                && frame.position_elements === undefined
                && frame.color === undefined
                && frame.contacts === undefined
                && frame.disulfideResidues === undefined
                && frame.pae === undefined
                && frame.heavyAtoms === undefined
                && frame.sidechains === undefined
                && !object.alignTransform;

            if (canFastTopologyPath) {
                const target = object.frames[fi];
                if (this._frameSums && target.coords) {
                    this._frameSums.delete(target.coords);
                }
                const oc = object.center;
                const prevExt = object.maxExtent || 0;
                let maxSq = prevExt * prevExt;
                if (srcFlat) {
                    if (!target.coordsFlat || target.coordsFlat.length !== srcFlat.length) {
                        target.coordsFlat = new Float32Array(srcFlat.length);
                    }
                    target.coordsFlat.set(srcFlat);
                    if (target.coords && target.coords.length === newLen) {
                        for (let i = 0; i < newLen; i++) {
                            const o3 = i * 3;
                            const x = srcFlat[o3], y = srcFlat[o3 + 1], z = srcFlat[o3 + 2];
                            const dst = target.coords[i];
                            if (dst) { dst[0] = x; dst[1] = y; dst[2] = z; }
                            const v = this.coords[i];
                            v.x = x; v.y = y; v.z = z;
                            if (oc) {
                                const dx = x - oc[0], dy = y - oc[1], dz = z - oc[2];
                                const dSq = dx * dx + dy * dy + dz * dz;
                                if (dSq > maxSq) maxSq = dSq;
                            }
                        }
                    } else {
                        target.coords = null;
                        for (let i = 0; i < newLen; i++) {
                            const o3 = i * 3;
                            const x = srcFlat[o3], y = srcFlat[o3 + 1], z = srcFlat[o3 + 2];
                            const v = this.coords[i];
                            v.x = x; v.y = y; v.z = z;
                            if (oc) {
                                const dx = x - oc[0], dy = y - oc[1], dz = z - oc[2];
                                const dSq = dx * dx + dy * dy + dz * dz;
                                if (dSq > maxSq) maxSq = dSq;
                            }
                        }
                    }
                } else if (srcArr) {
                    target.coordsFlat = null;
                    if (!target.coords || target.coords.length !== newLen) {
                        target.coords = new Array(newLen);
                    }
                    for (let i = 0; i < newLen; i++) {
                        const c = srcArr[i];
                        const x = c[0], y = c[1], z = c[2];
                        if (target.coords[i]) {
                            target.coords[i][0] = x;
                            target.coords[i][1] = y;
                            target.coords[i][2] = z;
                        } else {
                            target.coords[i] = [x, y, z];
                        }
                        const v = this.coords[i];
                        v.x = x;
                        v.y = y;
                        v.z = z;
                        if (oc) {
                            const dx = x - oc[0], dy = y - oc[1], dz = z - oc[2];
                            const dSq = dx * dx + dy * dy + dz * dz;
                            if (dSq > maxSq) maxSq = dSq;
                        }
                    }
                }
                if (oc && prevExt > 0) {
                    const needExt = Math.sqrt(maxSq);
                    if (needExt > prevExt) object.maxExtent = needExt * 1.25;
                }

                if (frame.plddts && frame.plddts.length === newLen) {
                    if (!target.plddts || target.plddts.length !== newLen) {
                        target.plddts = frame.plddts.slice();
                    } else {
                        for (let i = 0; i < newLen; i++) target.plddts[i] = frame.plddts[i];
                    }
                    if (this.plddts && this.plddts.length === newLen) {
                        for (let i = 0; i < newLen; i++) this.plddts[i] = frame.plddts[i];
                    }
                    this.plddtColorsNeedUpdate = true;
                    this._segmentColourKeyValue = null;
                    this._colorVersion = (this._colorVersion || 0) + 1;
                    object._lastPlddtFrame = fi;
                }

                if (hasSseOpt) {
                    object.sse = opts.sse ? { ...opts.sse } : null;
                    this._invalidateSegmentCache();
                }
                object._stationEligible = true;
                this._coordsVersion = (this._coordsVersion || 0) + 1;
                target._coordsVersion = (target._coordsVersion || 0) + 1;
                this._gpuFastSnap = null;
                if (typeof this._invalidateScreenProjection === 'function') {
                    this._invalidateScreenProjection();
                }
                this._invalidateShadowCache();
                this.lastShadowRotationMatrix = null;
                if (!skipRender) {
                    this.render('updateFrameInPlace-fast');
                }
                return this;
            }

            const prevFrame = object.frames[fi];
            const prevLen = prevFrame ? (prevFrame.coordsFlat && prevFrame.coordsFlat.length >= 3
                ? ((prevFrame.coordsFlat.length / 3) | 0)
                : (prevFrame.coords ? prevFrame.coords.length : 0)) : 0;
            const data = Object.assign({}, frame);
            if (data.coordsFlat && data.coordsFlat.length > 0 && !data.coords) {
                const cf = data.coordsFlat;
                const cLen = (cf.length / 3) | 0;
                const expanded = new Array(cLen);
                for (let ci = 0; ci < cLen; ci++) {
                    const o3 = ci * 3;
                    expanded[ci] = [cf[o3], cf[o3 + 1], cf[o3 + 2]];
                }
                data.coords = expanded;
            }
            if (this._frameSums) {
                if (prevFrame && prevFrame.coords) this._frameSums.delete(prevFrame.coords);
                if (data.coords) this._frameSums.delete(data.coords);
            }
            if (prevLen > 0 && newLen !== prevLen) {
                this._resetPositionKeyedState(object, name, newLen);
            }
            this._coordsVersion = (this._coordsVersion || 0) + 1;
            data._coordsVersion = (data._coordsVersion || 0) + 1;
            object.frames[fi] = data;

            if (hasSidechainsOpt) {
                object.sidechains = opts.sidechains instanceof Set
                    ? new Set(opts.sidechains)
                    : (Array.isArray(opts.sidechains) ? new Set(opts.sidechains) : null);
            }
            if (hasSseOpt) {
                object.sse = opts.sse ? { ...opts.sse } : null;
            }
            if (data.contacts !== undefined) object.contacts = data.contacts ?? null;
            if (data.bonds !== undefined) object.bonds = data.bonds ?? null;
            if (data.disulfideResidues !== undefined) {
                object.disulfideResidues = data.disulfideResidues ?? null;
            }
            if (this._hasPlddtData(data)) object._lastPlddtFrame = fi;
            else if (fi === 0) object._lastPlddtFrame = -1;
            if (window.Heatmap && window.Heatmap.isValid(data.pae)) object._lastPaeFrame = fi;
            else if (fi === 0) object._lastPaeFrame = -1;

            object._statsAcc = null;
            object._stationEligible = true;
            this._coordsVersion = (this._coordsVersion || 0) + 1;
            this._gpuFastSnap = null;
            this._recomputeObjectStats(object, !preserveCamera);

            this.cachedPlddts = null;
            this.cachedChains = null;
            this.cachedPositionTypes = null;
            this.cachedPositionNames = null;
            this.cachedResidueNumbers = null;
            this.cachedPositionAtoms = null;
            this.cachedPositionElements = null;
            this._segmentColourKeyValue = null;
            this._invalidateSegmentCache();
            this._invalidateShadowCache();
            this.lastShadowRotationMatrix = null;

            if (this.overlayState && this.overlayState.enabled) {
                const merged = this._mergeFrameRange(object, 0, object.frames.length - 1);
                if (merged) {
                    this.overlayState.frameIdMap = merged.frameIdMap;
                    this.overlayState.autoColor = merged.autoColor;
                    this._loadDataIntoRenderer(merged, true);
                    this._composeAndApplyMask(true);
                }
            } else if ((this.multiState && this.multiState.enabled)
                || (typeof this._mergeWanted === 'function' && this._mergeWanted())) {
                this._applyShownObjects(true);
            } else if (name === this.currentObjectName) {
                this.currentFrame = fi;
                this.viewerState.currentFrame = fi;
                const resolvedData = this._resolvedFrame(object, fi);
                if (resolvedData) {
                    this._loadDataIntoRenderer(resolvedData, true);
                    this._noteArrayLoaded();
                }
            }

            if (!skipRender) {
                this.render('updateFrameInPlace');
            }
            return this;
        },
    },
});
}());
