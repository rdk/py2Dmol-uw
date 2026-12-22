// ============================================================================
// src/parts/controls.js
// ---------------------
// AI Context: UI CONTROLS, SCATTER & SPEED HELPERS (a part of Pseudo3DRenderer)
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'controls',
    proto: {
        _updateSpeedButtonLabel() {
            if (!this.speedButton) return;
            const label = `${Math.round(100 / this.animationSpeed)}x`;
            // ...and guarded like the play button above: this is called from
            // updateUIControls, which the frame timer runs on every tick.
            if (this.speedButton.textContent !== label) {
                this.speedButton.textContent = label;
            }
        },

        _cycleSpeed() {
            const wasPlaying = this.isPlaying;
            this.speedIndex = (this.speedIndex + 1) % this.speedOptions.length;
            this.animationSpeed = this.speedOptions[this.speedIndex];
            this._updateSpeedButtonLabel();
            if (wasPlaying) {
                this.stopAnimation();
                this.startAnimation();
            }
        },

        // Set UI controls from main script
        setUIControls(controlsContainer, playButton, overlayButton, recordButton, saveImageButton, frameSlider, frameCounter, objectSelect, speedButton, rotationCheckbox, lineWidthSlider, outlineWidthSlider, outlineModeButton, outlineModeSelect, colorblindCheckbox, orthoSlider, shadowSlider) {
            this.controlsContainer = controlsContainer;
            this.playButton = playButton;
            this.overlayButton = overlayButton;
            this.recordButton = recordButton;
            this.saveImageButton = saveImageButton;
            this.frameSlider = frameSlider;
            this.frameCounter = frameCounter;
            this.objectSelect = objectSelect;
            this.speedButton = speedButton;
            this.rotationCheckbox = rotationCheckbox;
            this.lineWidthSlider = lineWidthSlider;
            this.outlineWidthSlider = outlineWidthSlider;
            this.outlineModeButton = outlineModeButton;
            this.outlineModeSelect = outlineModeSelect;
            this.colorblindCheckbox = colorblindCheckbox;
            this.orthoSlider = orthoSlider;
            this.shadowSlider = shadowSlider;
            this.lineWidth = this.lineWidthSlider ? parseFloat(this.lineWidthSlider.value) : (this.lineWidth || 3.0); // Read default from slider or use existing/default
            // ?? not ||, for the same reason as the slider sync below: with no
            // slider in the DOM (an embedded viewer with the controls hidden)
            // this is the only seed, and || would raise a deliberate 0 to 1.0.
            this.relativeOutlineWidth = this.outlineWidthSlider ? parseFloat(this.outlineWidthSlider.value) : (this.relativeOutlineWidth ?? 3.0);
            this.autoRotate = this.rotationCheckbox ? this.rotationCheckbox.checked : false; // Read default from checkbox
            this.shadowStrength = this.shadowSlider ? parseFloat(this.shadowSlider.value) : 0.5; // Read default from slider or use 0.5

            // Bind all event listeners
            this.playButton.addEventListener('click', () => {
                this.togglePlay();
            });

            if (this.overlayButton) {
                this.overlayButton.addEventListener('click', () => {
                    this.toggleOverlay();
                });
            }

            // A page may still supply a record button; recording now lives in
            // the Save panel, so its absence is the normal case and not a
            // warning. toggleRecording() stays public either way.
            if (this.recordButton) {
                this.recordButton.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this.toggleRecording();
                });
            }

            if (this.saveImageButton) {
                this._syncSaveButtonMode();
                this.saveImageButton.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    // shift-click skips the panel and writes a PNG at whatever
                    // DPI was last used, for when the settings are already right
                    if (e.shiftKey) this.saveImage(this.captureOpts());
                    else this._toggleSaveImagePanel(this.saveImageButton);
                });
            }

            if (this.objectSelect) {
                this.objectSelect.addEventListener('change', () => {
                    this.stopAnimation();
                    const newObjectName = this.objectSelect.value;

                    if (this.currentObjectName === newObjectName) {
                        return;
                    }

                    this._switchToObject(newObjectName);
                    // ...AND THE FRAME IS THE ONE THE SWITCH SETTLED ON, which
                    // is where the two answers to this question became one.
                    // The timeline stays where it was while several objects
                    // are on screen, for the same reason the camera does (see
                    // _switchToObject): both structures are in front of you
                    // and picking which one to work on is not a request to
                    // move anything. Alone, an object opens on its LAST frame
                    // - the one it ended on, which for a prediction is the
                    // answer and for a fold's first frame is the coarsest
                    // sampler step.
                    //
                    // 🔴 AND THIS LINE USED TO SAY 0 AND WIN. `_switchToObject`
                    // sets the frame and this ran straight after it, so the
                    // last-frame rule was true of every caller except the one
                    // a reader uses - the picker. Reported as: switching
                    // between objects should start at the last frame, since
                    // that is the final prediction for each object.
                    const frames = (this.objectsData[newObjectName]
                        && this.objectsData[newObjectName].frames) || [];
                    const at = frames.length
                        ? Math.min(Math.max(0, this.currentFrame), frames.length - 1) : 0;
                    this.setFrame(at);
                    // ...AND THE PLAY STRIP IS RE-ASKED. setFrame does not
                    // touch it on the ordinary path, and nothing else on a
                    // switch did either - so the slider and the counter went on
                    // describing the object you had just left. Harmless while
                    // every object had a timeline of its own and the number was
                    // reset by the next load; now the timeline is the LONGEST
                    // drawn object's, and switching can change it - an object
                    // longer than anything on screen becoming the current one
                    // lengthens it.
                    this.updateUIControls();
                    // PAE visibility updated by setFrame -> updateFrame
                    this.updateScatterContainerVisibility();
                });
            }

            if (this.speedButton) {
                this._updateSpeedButtonLabel();
                this.speedButton.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this._cycleSpeed();
                });
            }

            this.rotationCheckbox.addEventListener('change', (e) => {
                this.autoRotate = e.target.checked;
                this._syncSaveButtonMode();
                // Stop inertia if user clicks auto-rotate
                this.spinVelocityX = 0;
                this.spinVelocityY = 0;
                if (!this.autoRotate && this._needsAOSettle) {
                    this._scheduleAOSettle(20);
                }
            });

            if (this.lineWidthSlider) {
                this.lineWidthSlider.addEventListener('input', (e) => {
                    // 🔴 ASK FOR THE STATION TABLE, THE WAY THICKNESS AND FLAT
                    // DO. The width is in the full mesh signature and OUT of
                    // the topological one (cartoon/paintgl.js) precisely so the
                    // station path can answer it - widthScale moves each
                    // station's halfW and nothing else - but the path is only
                    // armed automatically for a TRAJECTORY, and a single
                    // structure has to ask. Thickness and Flat ask from
                    // parts/ui.js; this slider is wired here instead, and was
                    // simply never told.
                    // Measured by dragging every control of the Style panel on
                    // 1TIM and counting mesh rebuilds: Width was 7 of 7 steps,
                    // the only control in the panel that rebuilt on every one,
                    // against 1 for Flat and 2 for Thickness - which is the
                    // single build that MAKES the table. What the path then
                    // draws is right: tests/station_controls.py puts a
                    // 3 -> 5.5 width at 0.0002% of the frame against its own
                    // 6.69% effect, the same figure thickness and flat report.
                    const G = window.py2dmolCartoonGPU;
                    if (G && G.setStationDraw) G.setStationDraw(true);
                    this.lineWidth = parseFloat(e.target.value);
                    // THE USER, NOT THE APP. A width the user dragged is
                    // remembered against the style it was dragged in, and a
                    // style switch restores that style's own (see
                    // _applyLookDefaults) - so this must only record an actual
                    // gesture.
                    //
                    // Restoring saved state sets the slider and dispatches a
                    // synthetic 'input' to push the value through. Recording
                    // that as a drag would make every load look like a choice,
                    // and the style's profile width would never apply again.
                    //
                    // isTrusted is false for any event dispatched from script
                    // and true only for one the browser raised from real input,
                    // which is exactly the distinction wanted here.
                    if (e.isTrusted) {
                        if (!this._widthByStyle) this._widthByStyle = {};
                        this._widthByStyle[this.style] = this.lineWidth;
                    }
                    if (!this.isPlaying) {
                        this.renderSoon('updateUIControls: lineWidthSlider');
                    }
                });
            }

            if (this.outlineWidthSlider) {
                this.outlineWidthSlider.addEventListener('input', (e) => {
                    const w = parseFloat(e.target.value);
                    this.relativeOutlineWidth = w;
                    // Width IS the outline switch: 0 turns it off. Skipped when a
                    // separate mode control exists, so such a page keeps its own
                    // none/partial/full behaviour.
                    if (!this.outlineModeButton && !this.outlineModeSelect) {
                        this.outlineMode = w > 0 ? 'full' : 'none';
                    }
                    if (!this.isPlaying) {
                        this.render('updateUIControls: outlineWidthSlider');
                    }
                });
            }

            // Ortho slider: controls perspective/orthographic projection
            // Value range: 0.0 (strongest perspective) to 1.0 (full orthographic)
            if (this.orthoSlider) {
                // Constants for perspective focal length calculation
                this.orthoSlider.addEventListener('input', (e) => {
                    const normalizedValue = parseFloat(e.target.value);

                    // ORTHO IS THE STATE; there is no separate "perspective is
                    // on" flag to keep in step with it. One used to exist and
                    // could disagree with the slider - it was written only from
                    // here, so a value supplied by config or a restored session
                    // left the slider showing perspective while the projection
                    // stayed flat.
                    this.viewerState.ortho = normalizedValue;
                    this.viewerState.focalLength =
                        focalLengthFor(this.drawnStats(), normalizedValue);

                    if (!this.isPlaying) {
                        this.render('orthoSlider');
                    }
                });
            }

            if (this.shadowSlider) {
                this.shadowSlider.addEventListener('input', (e) => {
                    const s = parseFloat(e.target.value);
                    this.shadowStrength = s;
                    // Strength IS the shadow switch: 0 turns it off. Skipped when a
                    // separate toggle exists. Cartoon reads only the on/off flag.
                    this.shadowEnabled = s > 0;
                    // Invalidate shadow cache to force recalculation with new strength
                    this._invalidateShadowCache();
                    if (!this.isPlaying) {
                        this.render('shadowSlider');
                    }
                });
            }


            if (this.outlineModeButton) {
                // Button mode (index.html) - cycles through modes
                this.outlineModeButton.addEventListener('click', (e) => {
                    e.preventDefault();
                    // Cycle through modes: none -> partial -> full -> none
                    if (this.outlineMode === 'none') {
                        this.outlineMode = 'partial';
                    } else if (this.outlineMode === 'partial') {
                        this.outlineMode = 'full';
                    } else { // full
                        this.outlineMode = 'none';
                    }
                    this.updateOutlineButtonStyle();
                    this.render('outlineModeButton');
                });
                // Initialize button style
                this.updateOutlineButtonStyle();
            } else if (this.outlineModeSelect) {
                // Dropdown mode (viewer.html) - already handled in initialization
                this.outlineModeSelect.value = this.outlineMode || 'full';
            }

            if (this.colorblindCheckbox) {
                this.colorblindCheckbox.addEventListener('change', (e) => {
                    this.colorblindMode = e.target.checked;
                    // Mark colors as needing update - will be recalculated on next render
                    this.colorsNeedUpdate = true;
                    this.plddtColorsNeedUpdate = true;
                    // Re-render main canvas
                    this.render('colorblindCheckbox');
                    // Dispatch event to notify sequence viewer
                    document.dispatchEvent(new CustomEvent('py2dmol-color-change'));
                    // Re-render PAE canvas
                    if (this.heatmapRenderer) {
                        this.heatmapRenderer.render();
                    }
                });
            }


            // Prevent canvas drag from interfering with slider
            const handleSliderChange = (e) => {
                this.stopAnimation();
                this.setFrame(parseInt(e.target.value));
            };

            // Track when user is interacting with slider
            this.frameSlider.addEventListener('mousedown', (e) => {
                this.isDragging = false;
                this.isSliderDragging = true;
                e.stopPropagation();
            });

            this.frameSlider.addEventListener('mouseup', (e) => {
                this.isSliderDragging = false;
            });

            // Also clear on window mouseup in case user releases outside slider
            const onWindowMouseUp = () => { this.isSliderDragging = false; };
            window.addEventListener('mouseup', onWindowMouseUp);
            this._onDispose(() => window.removeEventListener('mouseup', onWindowMouseUp));

            this.frameSlider.addEventListener('input', handleSliderChange);
            this.frameSlider.addEventListener('change', handleSliderChange);

            // Also prevent canvas drag when interacting with other controls
            const allControls = [this.playButton, this.objectSelect, this.speedButton,
            this.rotationCheckbox, this.lineWidthSlider,
            this.shadeSlider, this.outlineModeButton, this.outlineModeSelect,
            this.colorblindCheckbox, this.orthoSlider];
            allControls.forEach(control => {
                if (control) {
                    control.addEventListener('mousedown', (e) => {
                        this.isDragging = false;
                        e.stopPropagation();
                    });
                }
            });
        },

        objectHasScatter(objectName = null) {
            const name = objectName || this.currentObjectName;
            if (!name || !this.objectsData[name]) {
                return false;
            }

            const object = this.objectsData[name];
            const frames = object.frames || [];

            // Check if any frame has valid scatter data (directly or via inheritance)
            let lastScatter = null;
            for (let i = 0; i < frames.length; i++) {
                const frame = frames[i];
                const scatterPoint = frame.scatter !== undefined ? frame.scatter : lastScatter;

                if (scatterPoint && Array.isArray(scatterPoint) && scatterPoint.length === 2) {
                    return true;
                }
                lastScatter = scatterPoint;
            }

            // If no scatter data but scatter is explicitly enabled in config (e.g., viewer.py with scatter=True),
            // show empty scatter plot waiting for data on the active object
            if ((!objectName || name === this.currentObjectName)
                && this.config && this.config.scatter && this.config.scatter.enabled) {
                return true;
            }
            return false;
        },

        // Update scatter plot data for current object
        updateScatterData(objectName = null) {
            if (!this.scatterRenderer) {
                return;
            }

            const name = objectName || this.currentObjectName;

            if (!name || !this.objectsData[name]) {
                this.scatterRenderer.setData([], [], 'X', 'Y');
                this.scatterRenderer.render();
                return;
            }

            const object = this.objectsData[name];
            const frames = object.frames || [];

            if (frames.length === 0) {
                return;
            }

            // If object truly has no scatter data, note it explicitly
            // (no-op here; scatter presence is derived from frames below)

            // Collect scatter data from all frames (same logic as initialization)
            const xData = [];
            const yData = [];
            let lastScatter = null;

            for (let i = 0; i < frames.length; i++) {
                const frame = frames[i];
                const scatterPoint = frame.scatter !== undefined ? frame.scatter : lastScatter;

                if (scatterPoint && Array.isArray(scatterPoint) && scatterPoint.length === 2) {
                    xData.push(scatterPoint[0]);
                    yData.push(scatterPoint[1]);
                    lastScatter = scatterPoint;
                } else {
                    // Frame has no scatter point - use NaN for gap
                    xData.push(NaN);
                    yData.push(NaN);
                }
            }

            // Ensure scatter_config is initialized (labels/limits)
            const cfg = object.scatterConfig || {};
            cfg.xlabel = cfg.xlabel || 'X';
            cfg.ylabel = cfg.ylabel || 'Y';
            cfg.xlim = cfg.xlim || null;
            cfg.ylim = cfg.ylim || null;
            object.scatterConfig = cfg;

            const xlabel = cfg.xlabel;
            const ylabel = cfg.ylabel;
            const xlim = cfg.xlim;
            const ylim = cfg.ylim;

            // Update scatter renderer with new data
            this.scatterRenderer.setData(xData, yData, xlabel, ylabel);

            // Apply limits from object-specific metadata
            if (xlim && Array.isArray(xlim) && xlim.length === 2) {
                this.scatterRenderer.xMin = xlim[0];
                this.scatterRenderer.xMax = xlim[1];
            }
            if (ylim && Array.isArray(ylim) && ylim.length === 2) {
                this.scatterRenderer.yMin = ylim[0];
                this.scatterRenderer.yMax = ylim[1];
            }

            this.scatterRenderer.render();
        },

        // Update scatter container visibility based on current object's scatter data
        updateScatterContainerVisibility() {
            // Use viewer-specific canvas reference to avoid capturing wrong container
            // when multiple py2Dmol viewers exist (e.g., in different notebook cells)
            let scatterContainer = null;
            let scatterCanvas = null;

            if (this.scatterRenderer && this.scatterRenderer.canvas) {
                scatterCanvas = this.scatterRenderer.canvas;
                scatterContainer = scatterCanvas.parentElement;
            }

            if (!scatterContainer) return;

            const hasScatter = this.objectHasScatter();

            scatterContainer.style.display = hasScatter ? 'flex' : 'none';

            if (scatterCanvas) {
                scatterCanvas.style.display = hasScatter ? 'block' : 'none';
            }

            // Update data if scatter exists
            if (hasScatter) {
                this.updateScatterData();
            }
        },

        // Update outline button style based on current mode
        updateOutlineButtonStyle() {
            if (!this.outlineModeButton) return;

            // Get the inner span element (the actual styled element)
            const spanElement = this.outlineModeButton.querySelector('span');
            if (!spanElement) return;

            // Remove all mode classes from button
            this.outlineModeButton.classList.remove('outline-none', 'outline-partial', 'outline-full');

            // Reset all inline styles first (on the span, not the button)
            spanElement.style.backgroundColor = '';
            spanElement.style.border = '';
            spanElement.style.color = '';
            spanElement.style.fontWeight = '';
            spanElement.style.transition = 'none'; // Disable animations

            // Apply appropriate class and style based on mode
            // All modes use grey background, only border style differs
            if (this.outlineMode === 'none') {
                this.outlineModeButton.classList.add('outline-none');
                spanElement.style.backgroundColor = '#e5e7eb'; // light grey background
                spanElement.style.border = '3px solid #e5e7eb'; // match background color to make border invisible
                spanElement.style.color = '#000000';
                spanElement.style.fontWeight = '500';
            } else if (this.outlineMode === 'partial') {
                this.outlineModeButton.classList.add('outline-partial');
                spanElement.style.backgroundColor = '#e5e7eb'; // grey background
                spanElement.style.border = '3px dashed #000000';
                spanElement.style.color = '#000000';
                spanElement.style.fontWeight = '500';
            } else { // full
                this.outlineModeButton.classList.add('outline-full');
                spanElement.style.backgroundColor = '#e5e7eb'; // grey background
                spanElement.style.border = '3px solid #000000';
                spanElement.style.color = '#000000';
                spanElement.style.fontWeight = '500';
            }
        },

        // Update UI element states (e.g., disabled)
        setUIEnabled(enabled) {
            // THE CURSOR IS THE ONLY PART A PANEL-LESS VIEWER HAS. An embed is
            // a canvas in someone's page and none of these controls exist;
            // updateUIControls below already returns early on the same test,
            // and this method used to throw on the first of them instead.
            this.canvas.style.cursor = enabled ? 'grab' : 'wait';
            // ...and EVERY ONE OF THEM IS OPTIONAL, not just most. An embed
            // that offers a play strip and no style panel has playButton and
            // frameSlider and none of the sliders below, so the three that were
            // dereferenced bare here threw on the first frame it loaded.
            if (!this.playButton) return;
            this.playButton.disabled = !enabled;
            if (this.frameSlider) this.frameSlider.disabled = !enabled;
            if (this.objectSelect) this.objectSelect.disabled = !enabled;
            if (this.speedButton) this.speedButton.disabled = !enabled;
            if (this.rotationCheckbox) this.rotationCheckbox.disabled = !enabled;
            if (this.lineWidthSlider) this.lineWidthSlider.disabled = !enabled;
            if (this.shadeSlider) this.shadeSlider.disabled = !enabled;
            if (this.outlineModeButton) this.outlineModeButton.disabled = !enabled;
            if (this.outlineModeSelect) this.outlineModeSelect.disabled = !enabled;
            if (this.colorblindCheckbox) this.colorblindCheckbox.disabled = !enabled;
            if (this.orthoSlider) this.orthoSlider.disabled = !enabled;
        },

        // Update the text/slider values
        updateUIControls() {
            // the panel's nucleic rows depend on what is loaded
            if (this._syncStylePanel) this._syncStylePanel();
            if (!this.playButton) return;

            // Handle null object
            const object = this.currentObjectName ? this.objectsData[this.currentObjectName] : null;
            // THE TIMELINE'S LENGTH, not the edited object's - see
            // _timelineLength. With several objects drawn the strip governs
            // all of them, so it has to reach the longest one's last frame
            // whichever object is being edited.
            const total = object ? this._timelineLength() : 0;
            const current = Math.max(0, this.currentFrame) + 1;

            // Check config.display.controls before showing
            // Unified check for all object/frame totals
            const controlsEnabled = this.config.display?.controls !== false;
            // ...guarded like the second use of it ninety lines down. An embed
            // can hand over a play strip and no container, and this threw on
            // the first frame it loaded.
            if (this.controlsContainer) {
                this.controlsContainer.style.display = controlsEnabled ? 'flex' : 'none';
            }

            // Get container element from canvas (for finding parent containers)
            const containerElement = this.canvas ? this.canvas.closest('.py2dmol-container') ||
                this.canvas.parentElement?.closest('#mainContainer')?.parentElement : null;

            // THE OBJECT ROW IS ALWAYS THERE. It used to appear only with a
            // second object, on the reasoning that there is nothing to pick
            // between with one - but the row is now what the panels below it
            // act on: the picker names the object whose style, clip and
            // settings the rest of the panel is editing. A control that
            // appears once a second file loads makes that relationship
            // invisible until then, and Multi unavailable for the one object
            // that IS loaded.
            if (this.objectSelect) {
                // The picker is not shown at all any more - the strip's
                // sections say which object you are working on, and clicking
                // in one is how you change it. The element stays because
                // everything drives the current object through it.
                // ...found the way the picker is: within this viewer's own
                // container if it lives there, and from the document only when
                // the page holds exactly one of them. Several viewers can share
                // a document, and the first match would be another's.
                const doc = this.objectSelect.ownerDocument || document;
                const only = (id) => {
                    const mine = containerElement && containerElement.querySelector('#' + id);
                    if (mine) return mine;
                    const all = doc.querySelectorAll('#' + id);
                    return all.length === 1 ? all[0] : null;
                };
                const row = only('objectRow');
                if (row) row.style.display = 'flex';
                // 🔴 AND THE PICKER IS SHOWN FOR ONE OBJECT TOO. It used to
                // hide itself where it was all its row held - a label and a
                // dropdown that can only say what it already says - which
                // reads as economy and costs the reader the one place the
                // page NAMES what they are looking at. Every panel below it
                // edits the object named there, so with the row absent that
                // relationship is invisible until a second object arrives,
                // and the name of the fold on screen is nowhere.
                //
                // Asked for: the first object always shows in the menu, in
                // every shell. What is left of the old rule is the element
                // lookup above; nothing now decides on a COUNT.
                const pickerRow = this.objectSelect.closest
                    ? this.objectSelect.closest('.toggle-item') : null;
                if (pickerRow) pickerRow.style.display = '';
                // ...the LIST still follows the mode, and the mode is the
                // button's business: hiding it here on a count would close a
                // list the user had opened.

                // Also handle container visibility (for backward compatibility)
                if (containerElement) {
                    const mainControlsContainer = containerElement.querySelector('#mainControlsContainer');
                    const objectContainer = containerElement.querySelector('#objectContainer');

                    // Prioritize new structure, then old structure
                    // Don't hide styleAppearanceContainer as it contains other controls in index.html
                    const containerToShow = mainControlsContainer || objectContainer;
                    if (containerToShow) {
                        // Always show if controls are enabled (regardless of number of objects)
                        containerToShow.style.display = this.config.display?.controls ? 'flex' : 'none';
                    }
                }
            }

            this.frameSlider.max = Math.max(0, total - 1);

            // Don't update slider value while user is dragging it
            if (!this.isSliderDragging) {
                this.frameSlider.value = this.currentFrame;
            }

            if (this.frameCounter) {
                this.frameCounter.textContent = `${total > 0 ? current : 0} / ${total}`;
            }

            // Hide frame/play controls when only one frame (or none)
            const hasMultipleFrames = total > 1;
            const frameControls = [
                this.playButton,
                this.frameSlider,
                this.frameCounter,
                this.speedButton
            ];
            frameControls.forEach((el) => {
                if (el) {
                    el.style.display = hasMultipleFrames && controlsEnabled ? '' : 'none';
                }
            });

            // Hide controls container if no multiple frames (prevents empty white box)
            // controlsContainer in index.html only contains frame-related controls
            // In viewer.html, it may have other controls, so check what's inside
            if (this.controlsContainer) {
                // Show container only if controls are enabled AND there are multiple frames
                this.controlsContainer.style.display = (controlsEnabled && hasMultipleFrames) ? 'flex' : 'none';
            }

            this._updateSpeedButtonLabel();

            // Update overlay button
            if (this.overlayButton) {
                // Disable overlay button if only 1 frame
                this.overlayButton.disabled = (total <= 1);

                // Hide overlay button if only 1 frame
                this.overlayButton.style.display = (total <= 1) ? 'none' : '';
            }

            // Unified frame control state
            const shouldDisableFrameControls = this.overlayState.enabled || (total <= 1);

            // Update play button - checkbox style (grey when off, blue when on)
            //
            // 🔴 THE ICON IS MUTATED, NEVER REPLACED, AND THAT IS WHAT MAKES THE
            // BUTTON CLICKABLE WHILE IT PLAYS. This function is called from the
            // frame-advance timer on EVERY tick - 100 ms at 1x, 25 ms at 4x -
            // and it used to assign `innerHTML`, which destroys the <i> the
            // pointer went down on and builds a fresh one. Chrome fires `click`
            // only when mousedown and mouseup share a live common ancestor, so
            // a tick landing between a human's press and release (about 100 ms,
            // i.e. most of them) SWALLOWS THE PRESS ENTIRELY. Reported as the
            // play button not always responding when you press it to stop, and
            // needing several clicks - and it gets worse the faster you play,
            // which is the tell that it is the tick and not the handler.
            //
            // The record button below has always done it this way (it assigns
            // `icon.className`), which is why only Play had the fault.
            if (this.playButton) {
                const icon = this.playButton.querySelector('i');
                if (icon) {
                    // Web version with Font Awesome - use icons
                    const want = this.isPlaying
                        ? 'fa-solid fa-pause' : 'fa-solid fa-play';
                    if (icon.className !== want) icon.className = want;
                    // Checkbox-style: change button class based on state
                    if (this.isPlaying) {
                        this.playButton.classList.remove('btn-secondary');
                        this.playButton.classList.add('btn-primary');
                    } else {
                        this.playButton.classList.remove('btn-primary');
                        this.playButton.classList.add('btn-secondary');
                    }
                } else {
                    // Use symbols for play/pause. Guarded for the same reason:
                    // assigning textContent replaces the text node every tick.
                    const glyph = this.isPlaying ? '❚❚' : '▶︎';
                    if (this.playButton.textContent !== glyph) {
                        this.playButton.textContent = glyph;
                    }
                }
                this.playButton.disabled = shouldDisableFrameControls;
            }

            // Update record button - checkbox style (grey when off, red when on)
            if (this.recordButton) {
                const icon = this.recordButton.querySelector('i');
                if (icon) {
                    // index.html: has icon with Font Awesome
                    if (this.isRecording) {
                        icon.className = 'fa-solid fa-stop';
                        this.recordButton.classList.remove('btn-secondary');
                        this.recordButton.classList.add('btn-danger');
                    } else {
                        icon.className = 'fa-solid fa-video';
                        this.recordButton.classList.remove('btn-danger');
                        this.recordButton.classList.add('btn-secondary');
                    }
                } else {
                    // viewer.html: just emoji, change button background color
                    if (this.isRecording) {
                        this.recordButton.style.background = '#ef4444';
                        this.recordButton.style.color = '#fff';
                        this.recordButton.style.borderColor = '#dc2626';
                    } else {
                        this.recordButton.style.background = '';
                        this.recordButton.style.color = '';
                        this.recordButton.style.borderColor = '';
                    }
                }
                const canRecord = this.currentObjectName &&
                    this.objectsData[this.currentObjectName] &&
                    this.objectsData[this.currentObjectName].frames.length >= 2;
                // Disable if can't record OR if frame controls are disabled
                this.recordButton.disabled = !canRecord || shouldDisableFrameControls;

                // Hide record button if only 1 frame
                const recordButtonParent = this.recordButton.closest('.toggle-item');
                if (recordButtonParent) {
                    // viewer.html: hide the toggle-item container
                    recordButtonParent.style.display = (total <= 1) ? 'none' : 'flex';
                } else {
                    // index.html: hide the button itself
                    this.recordButton.style.display = (total <= 1) ? 'none' : '';
                }
            }

            // Update frame slider
            if (this.frameSlider) {
                this.frameSlider.disabled = this.overlayState.enabled;
                this.frameSlider.style.opacity = this.overlayState.enabled ? '0.5' : '';
            }
        },

        _updateEntropyOptionVisibility() {
            const entropyOption = document.getElementById('entropyColorOption');
            if (entropyOption) {
                // Show entropy option if we have valid entropy data
                const hasEntropy = this.entropy && this.entropy.some(val => val !== undefined && val >= 0);
                entropyOption.hidden = !hasEntropy;

                // If entropy option is hidden and currently selected, switch to auto
                if (!hasEntropy && this.colorMode === 'entropy') {
                    this.colorMode = 'auto';
                    if (this.colorSelect) {
                        this.colorSelect.value = 'auto';
                    }
                    this.colorsNeedUpdate = true;
                    this.render('_updateEntropyOptionVisibility: auto switch');
                }
            }
        },
    },
});
}());
