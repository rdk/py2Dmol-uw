// ============================================================================
// src/parts/recording.js
// ----------------------
// AI Context: RECORDING (a part of Pseudo3DRenderer)

// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'recording',
    proto: {
        // Sequential frame recording (ensures all frames are captured)
        recordFrameSequence() {
            if (!this.isRecording) return;

            const object = this.objectsData[this.currentObjectName];
            if (!object) {
                this.stopRecording();
                return;
            }

            const currentFrame = this.currentFrame;

            // Check if we've reached the end
            if (currentFrame > this.recordingEndFrame) {
                this.stopRecording();
                return;
            }

            // Load and render current frame - see _loadFrameForPlayback
            this._loadFrameForPlayback(currentFrame);
            // The sink renders when it is recording at its own size (see
            // _makeVideoSink); rendering here as well would draw every frame
            // twice, and on the GPU path at two different sizes, which rebuilds
            // the mesh both times.
            if (this._recSpin) {
                this.viewerState.rotation = multiplyMatrices(
                    rotationMatrixY((2 * Math.PI * this._recSpin.turns * currentFrame)
                        / this._recSpin.n),
                    this._recSpin.R0);
            }
            if (!this._recSink || !this._recSink.rendersItself) this.render();
            this.lastRenderedFrame = currentFrame;
            this.updateUIControls();

            // Wait for frame to be captured, then advance
            // Use requestAnimationFrame to ensure render is complete
            requestAnimationFrame(() => {
                // Update scatter plot for current frame if present
                if (this.scatterRenderer) {
                    this.scatterRenderer.currentFrameIndex =
                        this._parkedFrameIndex(this.currentObjectName);
                    this.scatterRenderer.render();
                }

                // Update composite canvas if recording with scatter plot
                if (this.updateCompositeCanvas) {
                    this.updateCompositeCanvas();
                }
                // ...and hand the frame over. The stream used to be left to
                // sample the canvas on its own clock, which is why every frame
                // had to be held on screen for 50 ms whatever the frame rate
                // asked for; the sink takes the frame that was just rendered.
                if (this._recSink) this._recSink.frame();

                // PACED BY THE FRAME RATE THAT WAS ASKED FOR. A recording is
                // timestamped by the wall clock, so how long each frame is held
                // here IS the frame rate of the file - and this used to hold
                // each one for the viewer's animation speed instead, which has
                // nothing to do with the FPS box. Floored at 60 fps: past that
                // the render cannot keep up and the pacing stops meaning
                // anything.
                const fps2 = (this._recSink && this._recSink.fps) || 30;
                const captureDelay = Math.max(1000 / 60, 1000 / fps2);

                this.recordingFrameSequence = setTimeout(() => {
                    // Advance to next frame
                    this.currentFrame = currentFrame + 1;
                    // Recursively record next frame
                    this.recordFrameSequence();
                }, captureDelay);
            });
        },

        // Toggle recording
        toggleRecording(opts) {
            if (this.isRecording) {
                this.stopRecording();
            } else {
                this.startRecording(opts);
            }
        },

        // Start recording animation
        startRecording(opts) {
            // Check if we have frames to record
            if (!this.currentObjectName) {
                console.warn("Cannot record: No object loaded");
                return;
            }

            const object = this.objectsData[this.currentObjectName];
            if (!object || object.frames.length < 2) {
                console.warn("Cannot record: Need at least 2 frames");
                return;
            }

            // Check if MediaRecorder is supported
            if (typeof MediaRecorder === 'undefined' || !this.canvas.captureStream) {
                console.error("Recording not supported in this browser");
                alert("Video recording is not supported in this browser. Please use Chrome, Edge, or Firefox.");
                return;
            }

            // Stop any existing animation first
            this.stopAnimation();

            // Clean up any recording still standing
            if (this._recSink) {
                try { this._recSink.cancel(); } catch (e) { /* already gone */ }
                this._recSink = null;
            }

            // Set recording state
            this.isRecording = true;
            // ...THE TIMELINE, so a recording of two objects plays both.
            this.recordingEndFrame = this._timelineLength() - 1;

            // Disable interaction during recording
            this.isDragging = false; // Stop any active drag
            this.spinVelocityX = 0; // Stop inertia
            this.spinVelocityY = 0; // Stop inertia
            // Temporarily disable drag by preventing mousedown
            this.canvas.style.pointerEvents = 'none'; // Disable all mouse interaction

            // Check if scatter plot is visible
            // Use viewer-specific canvas reference to avoid capturing scatter from wrong viewer
            // when multiple py2Dmol viewers exist (e.g., in different notebook cells)
            let scatterCanvas = null;
            let scatterContainer = null;

            if (this.scatterRenderer && this.scatterRenderer.canvas) {
                // The scatter renderer already has the correct canvas reference for THIS viewer
                scatterCanvas = this.scatterRenderer.canvas;
                scatterContainer = scatterCanvas.parentElement;
            }

            const hasScatter = scatterCanvas && scatterContainer &&
                scatterContainer.style.display !== 'none' &&
                this.scatterRenderer;

            // The panel's settings drive this recording too - format, size,
            // frame rate and bitrate all come from captureOpts through the
            // shared sink. It used to be a fourth copy of the MediaRecorder
            // dance, hard-coded to 30 fps and 20 Mbps.
            const vopts = Object.assign(this.captureOpts(), opts || {});
            const fps = Math.max(5, Math.min(60, Number(vopts.fps) || 30));
            // ...AND IT CAN TURN WHILE IT PLAYS, if that is what was asked for.
            // One revolution over the whole trajectory, driven per frame like
            // the other two recorders drive theirs, rather than left to
            // auto-rotate's wall clock - so the file does not depend on how
            // fast this machine happens to render.
            this._recSpin = vopts.spin
                ? { R0: this.viewerState.rotation.map((row) => [...row]),
                    n: Math.max(2, object.frames.length), was: this.autoRotate,
                    turns: Math.max(1, Math.min(10, Number(vopts.rotations) || 1)) }
                : null;
            if (this._recSpin) this.autoRotate = false;

            if (hasScatter) {
                // Create composite canvas for both molecular viewer and scatter plot
                this.recordingCompositeCanvas = document.createElement('canvas');
                const molHeight = this.canvas.height;
                const molWidth = this.canvas.width;
                const scatterHeight = scatterCanvas.height;
                const scatterWidth = scatterCanvas.width;

                // Calculate scatter dimensions when scaled to match mol height
                const scatterScale = molHeight / scatterHeight;
                const scatterScaledWidth = scatterWidth * scatterScale;
                const scatterScaledHeight = molHeight;

                // Set composite canvas size (side by side, same height)
                this.recordingCompositeCanvas.height = molHeight;
                this.recordingCompositeCanvas.width = molWidth + scatterScaledWidth;

                const ctx = this.recordingCompositeCanvas.getContext('2d');

                // Create a function to composite both canvases
                this.updateCompositeCanvas = () => {
                    // Clear composite canvas
                    ctx.fillStyle = this.backgroundColor || '#ffffff';
                    ctx.fillRect(0, 0, this.recordingCompositeCanvas.width, this.recordingCompositeCanvas.height);

                    // Draw molecular viewer on the left
                    ctx.drawImage(this.canvas, 0, 0, molWidth, molHeight);

                    // Draw scatter plot on the right, scaled to match molecular viewer height
                    ctx.drawImage(scatterCanvas, molWidth, 0, scatterScaledWidth, scatterScaledHeight);
                };

            }

            try {
                // A COMPOSITE IS RECORDED AS IT IS. The scatter plot beside the
                // structure is a second canvas drawn into a third; re-rendering
                // that at a larger size would mean re-rendering the scatter
                // too, which is not this renderer's to do. So the size option
                // applies to the plain path and the composite records at the
                // size it composites at.
                this._recSink = this._makeVideoSink(Object.assign({}, vopts, {
                    fps,
                    sourceCanvas: hasScatter ? this.recordingCompositeCanvas : null,
                }));
                if (!this._recSink) throw new Error('no recorder for this format');

                // Update UI to show recording state
                this.updateUIControls();

                // Stop any existing animation first
                this.stopAnimation();

                // Go to first frame (this will render frame 0)
                this.setFrame(0);

                // Start sequential recording (don't use startAnimation)
                // Wait a moment for MediaRecorder to start capturing
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        // Update scatter plot and composite for frame 0 before starting
                        if (this.scatterRenderer) {
                            this.scatterRenderer.currentFrameIndex = 0;
                            this.scatterRenderer.render();
                        }
                        if (this.updateCompositeCanvas) {
                            this.updateCompositeCanvas();
                        }

                        // Start sequential frame recording
                        this.recordFrameSequence();
                    });
                });

            } catch (error) {
                console.error("Failed to start recording:", error);
                this.isRecording = false;
                this.updateUIControls();
                alert("Failed to start recording: " + error.message);
            }
        },

        // Stop recording
        stopRecording() {
            if (!this.isRecording) {
                return;
            }

            // Stop sequential recording
            if (this.recordingFrameSequence) {
                clearTimeout(this.recordingFrameSequence);
                this.recordingFrameSequence = null;
            }

            // Re-enable interaction
            this.canvas.style.pointerEvents = 'auto'; // Re-enable mouse interaction

            // Stop animation (this also clears interval timer)
            this.stopAnimation();

            // Hand the frames over. finishRecording is the callback rather
            // than a MediaRecorder event, so the GIF path - which has no
            // recorder to fire one - ends the same way.
            const sink = this._recSink;
            this._recSink = null;
            if (sink) sink.finish((blob, ext) => this.finishRecording(blob, ext, sink));
            else this.finishRecording(null, null, null);
        },

        // Finish recording and download file
        finishRecording(blob, ext, sink) {
            this._captureBusy = false;
            // put the view back where the recording found it, and hand rotation
            // back to whoever had it
            if (this._recSpin) {
                this.viewerState.rotation = this._recSpin.R0.map((row) => [...row]);
                this.autoRotate = this._recSpin.was;
                this._recSpin = null;
            }
            if (blob) {
                const frames = (this.recordingEndFrame || 0) + 1;
                this._deliverVideo(blob, ext, 'Frames',
                    `${frames} frames`
                    + (sink ? `, ${sink.width}x${sink.height}${sink.note}` : ''));
            } else {
                this._captureStatus('No video data recorded', true);
                if (this._savePanel) this._pauseForSavePanel();
            }

            // Clean up all recording state
            this.isRecording = false;
            this._recSink = null;
            this.updateCompositeCanvas = null;
            this.recordingCompositeCanvas = null;

            // Ensure animation is fully stopped and state is clean
            this.stopAnimation();

            // Reset currentFrame to last valid frame before updating UI
            const object = this.currentObjectName ? this.objectsData[this.currentObjectName] : null;
            if (object && object.frames.length > 0) {
                this.currentFrame = Math.max(0, object.frames.length - 1);
            }

            this.updateUIControls();
        },
    },
});
}());
