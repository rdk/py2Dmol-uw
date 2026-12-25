// ============================================================================
// src/parts/playback.js
// ---------------------
// AI Context: PLAYBACK, FRAME STEP & OVERLAY MODE (a part of Pseudo3DRenderer)
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'playback',
    proto: {
        _loadFrameForPlayback(frameIndex) {
            if (this.overlayState && this.overlayState.enabled) return;
            if ((this.multiState && this.multiState.enabled) || this._mergeWanted()) {
                this._applyShownObjects(true);
                return;
            }
            this._loadFrameData(frameIndex, true);
        },

        // Set the current frame and render it
        setFrame(frameIndex, skipRender = false) {
            frameIndex = parseInt(frameIndex);

            // Handle clearing the canvas based on transparency
            const clearCanvas = () => {
                // Use cached display dimensions
                const displayWidth = this.displayWidth;
                const displayHeight = this.displayHeight;
                if (this.isTransparent) {
                    this.ctx.clearRect(0, 0, displayWidth, displayHeight);
                } else {
                    this.ctx.fillStyle = this.backgroundColor || '#ffffff';
                    this.ctx.fillRect(0, 0, displayWidth, displayHeight);
                }
            };

            // Handle null object name
            if (!this.currentObjectName) {
                this.currentFrame = -1;
                this.coords = [];
                this._invalidateScreenProjection();
                this._loadedKey = null;
                clearCanvas();
                if (this.heatmapRenderer) { this.heatmapRenderer.setData(null); }
                this.updateUIControls();
                // Prevent "spinning wheel" on reload
                this.setUIEnabled(true);
                return;
            }

            const object = this.objectsData[this.currentObjectName];
            // ...AGAINST THE TIMELINE, which is as long as the longest drawn
            // object. Bounded by the EDITED object's count, every position
            // past its end blanked the canvas outright - so a one-frame
            // reference structure beside a trajectory could not be the object
            // you were editing while the trajectory played.
            if (!object || frameIndex < 0 || frameIndex >= this._timelineLength()) {
                this.currentFrame = -1;
                this.viewerState.currentFrame = -1;
                this.coords = [];
                this._invalidateScreenProjection();
                this._loadedKey = null;
                clearCanvas();
                if (this.heatmapRenderer) { this.heatmapRenderer.setData(null); }
                this.updateUIControls();
                this.setUIEnabled(true); // Enable, even if frame is invalid (so user can change obj)
                return;
            }

            this.currentFrame = frameIndex;
            this.viewerState.currentFrame = frameIndex;

            // Invalidate shadow cache when frame changes (different geometry needs new shadows)
            this._invalidateShadowCache();
            this.lastShadowRotationMatrix = null;

            // Make setFrame overlay-aware
            // In overlay mode, DON'T reload frame data (would destroy merged data)
            // Just update display and render
            if (this.overlayState.enabled) {
                // Overlay mode: keep merged data, just update display focus
                // 🔴 COMPOSE QUIETLY: _composeAndApplyMask RENDERS unless told
                // not to, so passing skipRender through drew the frame twice
                // on every step - once from inside the compose and once below.
                // See the branch after this one for the measurement.
                this._composeAndApplyMask(true);

                if (!skipRender) {
                    this.render('setFrame-overlay');
                }
            } else if (this.multiState.enabled || this._mergeWanted()) {
                // SEVERAL OBJECTS: the merge is rebuilt, not replaced by one
                // frame. This object stepping a frame changes its share of the
                // array and nothing else's, and loading the frame on its own
                // would drop every other object off the screen - which is what
                // switching the current object does, since that is a switch
                // followed by setFrame(0). It is also how the merge STARTS:
                // the second object to load makes drawnObjects answer with two
                // names, and the next frame load builds it.
                this._applyShownObjects(skipRender);
            } else {
                // Normal mode: load individual frame data
                this._loadFrameData(frameIndex, true); // Load without render

                // Apply selection mask after frame data is loaded
                // 🔴 QUIETLY, AND THE COMMENT BELOW USED TO BE WRONG BECAUSE OF
                // IT. _composeAndApplyMask renders unless told not to, so
                // "render once unless skipped" was two renders a frame - every
                // step of every trajectory drew the picture twice. Counted by
                // wrapping render() during playback of _traj_1tim.pdb:
                // ["_composeAndApplyMask", "setFrame"] on every frame.
                //
                // The load beside it already knew: _loadFrameData is passed
                // `true` on the line above, for exactly this reason.
                //
                // It also hid the reason a frame rebuilt: stationDecline is
                // cleared at the top of each frame, so the second render wiped
                // what the first had recorded and every decline read "no reason
                // recorded".
                this._composeAndApplyMask(true);

                if (!skipRender) {
                    this.render('setFrame'); // Render once unless skipped
                }
            }

            this.lastRenderedFrame = frameIndex;

            // Update PAE container visibility and data
            if (window.Heatmap) {
                window.Heatmap.updateFrame(this, object, frameIndex);
            }
            if (this._slots) this._slots.refresh();

            this.setUIEnabled(true); // Make sure controls are enabled

            // Notify listeners (e.g., scatter plot) of frame change
            try {
                if (typeof document !== 'undefined') {
                    document.dispatchEvent(new CustomEvent('py2dmol-frame-change', {
                        detail: { frameIndex }
                    }));
                }
            } catch (e) {
                // Ignore dispatch errors
            }

            // Directly update scatter renderer highlight if present
            if (this.scatterRenderer) {
                // ...the object's own frame, not the timeline position
                this.scatterRenderer.currentFrameIndex =
                    this._parkedFrameIndex(this.currentObjectName);
                // The marker moves now; the redraw, which is every point, waits
                // for the next frame. A live add() lands here once per frame
                // added, and several between two frames are one draw.
                if (this.scatterRenderer.scheduleRender) this.scatterRenderer.scheduleRender();
                else this.scatterRenderer.render();
            }
        },



        // Check if frame has valid plddt data
        _hasPlddtData(frame) {
            return frame && frame.plddts && Array.isArray(frame.plddts) && frame.plddts.length > 0;
        },

        // Resolve plddt data for a frame (returns actual data or null)
        // Searches backward from frameIndex to find most recent frame with plddt
        _resolvePlddtData(object, frameIndex) {
            if (frameIndex < 0 || frameIndex >= object.frames.length) return null;

            const currentFrame = object.frames[frameIndex];

            // If frame explicitly has plddts (even if null), don't inherit
            if ('plddts' in currentFrame) {
                return currentFrame.plddts;
            }

            // Check current frame first
            if (this._hasPlddtData(currentFrame)) {
                return currentFrame.plddts;
            }

            // Use object-level tracking for optimization (if available and valid)
            if (object._lastPlddtFrame >= 0 && object._lastPlddtFrame < frameIndex) {
                if (this._hasPlddtData(object.frames[object._lastPlddtFrame])) {
                    return object.frames[object._lastPlddtFrame].plddts;
                }
            }

            // Search backward for most recent frame with plddt
            for (let i = frameIndex - 1; i >= 0; i--) {
                if (this._hasPlddtData(object.frames[i])) {
                    return object.frames[i].plddts;
                }
            }

            return null;
        },

        togglePlay() {
            if (this.isPlaying) {
                this.stopAnimation();
            } else {
                // Ensure we're not in a recording state when starting normal playback
                if (this.isRecording) {
                    console.warn("Cannot start playback while recording");
                    return;
                }
                // Ensure we're not in overlay mode
                if (this.overlayState.enabled) {
                    console.warn("Cannot start playback while in overlay mode");
                    return;
                }
                this.startAnimation();
            }
        },


        /**
         * THE OVERLAY BUTTON SAYS WHETHER OVERLAY IS ON.
         *
         * It used to be styled inside the toggle, which was the only thing that
         * could change the state - until showing several objects started
         * putting the overlay down on its way in. The button then stayed lit
         * over a view that was not overlaid, which is worse than no indicator:
         * pressing it again would have turned overlay ON and read as off.
         */
        _syncOverlayButton() {
            if (!this.overlayButton) return;
            const on = !!(this.overlayState && this.overlayState.enabled);
            this.overlayButton.classList.toggle('btn-primary', on);
            this.overlayButton.classList.toggle('btn-secondary', !on);
        },

        /**
         * Atomically enter overlay mode for the current object.
         * Merges all frames and loads the merged data.
         * This is the SINGLE PATH to enter overlay mode.
         */
        _enterOverlayMode(object, skipRender = false) {
            if (!object || object.frames.length === 0) {
                return false;
            }

            // THE TWO MERGES ARE EXCLUSIVE - the object merge puts one frame of
            // several objects in the array, this one puts every frame of one.
            // Entering here with the other still on left a coordinate array
            // described by two maps at once: sourceGroups would answer with the
            // frames while every per-object set was still read at merge
            // offsets. The objects are put down first, and the shown set is
            // left alone so leaving overlay can pick them back up.
            if (this.multiState && this.multiState.enabled) {
                const keep = Array.from(this.shownObjects);
                this.setShownObjects([this.currentObjectName], true);
                this._overlaySuspendedShow = keep;
            }

            // Merge all frames
            const merged = this._mergeFrameRange(object, 0, object.frames.length - 1);
            if (!merged) {
                return false;
            }

            // Atomically set all overlay state
            this.overlayState.enabled = true;
            this.overlayState.frameIdMap = merged.frameIdMap;
            this.overlayState.autoColor = merged.autoColor;
            this.lastOperationMode = 'overlay-enter';
            this._syncOverlayButton();

            // Disable speed button in overlay mode (no animation)
            if (this.speedButton) {
                this.speedButton.disabled = true;
                this.speedButton.style.opacity = '0.5';
                this.speedButton.style.cursor = 'not-allowed';
            }

            this._invalidateSegmentCache();

            // Set current frame to 0 for merged view
            this.currentFrame = 0;

            // Load merged data
            this._loadDataIntoRenderer(merged, skipRender);

            return true;
        },

        /**
         * Atomically exit overlay mode and return to single frame view.
         * Clears all overlay state and loads the target frame.
         * This is the SINGLE PATH to exit overlay mode.
         */
        _exitOverlayMode(object, targetFrame = 0, skipRender = false) {
            if (!object || object.frames.length === 0) {
                return false;
            }

            // Validate target frame
            targetFrame = Math.max(0, Math.min(targetFrame, object.frames.length - 1));

            // Atomically clear all overlay state
            this.overlayState.enabled = false;
            this.overlayState.frameIdMap = null;
            this.overlayState.autoColor = null;
            this.lastOperationMode = 'overlay-exit';
            this._syncOverlayButton();

            // Re-enable speed button when exiting overlay mode
            if (this.speedButton) {
                this.speedButton.disabled = false;
                this.speedButton.style.opacity = '1.0';
                this.speedButton.style.cursor = 'pointer';
            }

            // Invalidate segment cache (critical after exiting overlay)
            this._invalidateSegmentCache();

            // ...and pick the objects back up, if entering overlay put them
            // down. Not when the object merge itself is what asked to leave -
            // it is about to load its own array, and re-merging here would have
            // the two calling each other.
            const resume = this._overlaySuspendedShow;
            this._overlaySuspendedShow = null;
            if (resume && resume.length > 1 && !this._leavingOverlayForMerge) {
                this.overlayState.enabled = false;
                this.setShownObjects(resume.filter((n) => this.objectsData[n]), skipRender);
                return true;
            }

            // Load the target single frame (NOT merged)
            this._loadFrameData(targetFrame, skipRender);

            return true;
        },

        // Toggle overlay mode (merge all frames in same view)
        toggleOverlay() {
            // Stop any playing animation
            if (this.isPlaying) {
                this.stopAnimation();
            }

            if (!this.currentObjectName) return;

            const object = this.objectsData[this.currentObjectName];
            if (!object || object.frames.length === 0) return;

            // Use atomic state transition methods
            if (!this.overlayState.enabled) {
                // Enter overlay mode using unified method
                this._enterOverlayMode(object, false);
            } else {
                // Exit overlay mode using unified method
                const targetFrame = Math.max(0, this.currentFrame);
                this._exitOverlayMode(object, targetFrame, false);
            }

            this._syncOverlayButton();
            this.updateUIControls();
        },

        // Start playback
        startAnimation() {
            // Check for null
            if (!this.currentObjectName) return;
            const object = this.objectsData[this.currentObjectName];
            // ...and there is something to play when ANY drawn object has
            // more than one frame, not only the one being edited.
            const T = this._timelineLength();
            if (!object || T < 2) return;

            // If we're at the last frame and not recording, reset to first frame for looping
            if (!this.isRecording && this.currentFrame >= T - 1) {
                this.currentFrame = 0;
                this._loadFrameForPlayback(0);
            }

            this.isPlaying = true;

            // Start independent timer for frame advancement
            if (this.frameAdvanceTimer) {
                clearInterval(this.frameAdvanceTimer);
            }

            this.frameAdvanceTimer = setInterval(() => {
                if (this.isPlaying && this.currentObjectName) {
                    // Skip if recording (recording uses its own sequential method)
                    if (this.isRecording) {
                        return; // Recording handles its own frame advancement
                    }

                    const obj = this.objectsData[this.currentObjectName];
                    // ...ALONG THE TIMELINE. Advancing over the edited
                    // object's own count stopped a shorter object's playback
                    // dead while a longer one beside it still had frames to
                    // show. Each object resolves the position for itself.
                    const T = this._timelineLength();
                    if (obj && T > 1) {
                        let nextFrame = this.currentFrame + 1;

                        // Normal playback - loop
                        if (nextFrame >= T) {
                            nextFrame = 0;
                        }

                        // Update the frame index - shared scheduler will paint it
                        this.currentFrame = nextFrame;
                        this._loadFrameForPlayback(nextFrame);
                        this.updateUIControls(); // Update slider
                        py2dmolScheduler.wake(this);
                    } else {
                        this.stopAnimation();
                    }
                }
            }, this.animationSpeed);

            this.updateUIControls();
        },

        // Stop playback
        stopAnimation() {
            this.isPlaying = false;

            // Clear frame advancement timer
            if (this.frameAdvanceTimer) {
                clearInterval(this.frameAdvanceTimer);
                this.frameAdvanceTimer = null;
            }

            // Clear recording sequence if active
            if (this.recordingFrameSequence) {
                clearTimeout(this.recordingFrameSequence);
                this.recordingFrameSequence = null;
            }

            this.updateUIControls();
        },
    },
});
}());
