// ============================================================================
// src/parts/style.js
// ------------------
// AI Context: STYLE, PRESETS & LOOK DEFAULTS (a part of Pseudo3DRenderer)

// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'style',
    proto: {

        /**
         * INSTALL A STYLE'S SETTINGS FOR THE DURATION OF ONE PASS, and hand
         * back what was there so the caller can put it straight.
         *
         * Field assignment and nothing else: no cache invalidation and no
         * panel sync. This runs TWICE PER FRAME on a mixed picture, where
         * dropping the segment cache would rebuild it sixty times a second and
         * syncing the panel would have the controls flickering between two
         * styles. What the fields affect is the geometry, and both mesh keys
         * already carry every one of them that does.
         */
        _installStyleProfile(style) {
            const keys = this.constructor.STYLE_SETTINGS;
            const prev = {};
            for (const k of keys) prev[k] = this[k];
            const held = this._styleSettings && this._styleSettings[style];
            if (held) {
                for (const k of keys) if (held[k] !== undefined) this[k] = held[k];
            } else {
                // NEVER SELECTED THIS STYLE IN THIS SESSION: its profile is its
                // defaults - the same ones setStyle would apply, arrived at the
                // same way, so that a style first met inside a mixed frame and
                // a style first chosen from the panel come out identical.
                // Cartoon's defaults are the PRESET's (a preset is a whole
                // look); tube has none, and no Richardson with it.
                const wasQuiet = this._quietStyleDefaults;
                this._quietStyleDefaults = true;
                try {
                    if (style === 'cartoon') {
                        const preset = this.stylePreset || 'richardson';
                        this.cartoonRichardson = (preset === 'richardson');
                        this._applyLookDefaults(preset);
                    } else {
                        this.cartoonRichardson = false;
                        this._applyLookDefaults('tube');
                    }
                } finally { this._quietStyleDefaults = wasQuiet; }
                this._keepStyleSettings(style);
            }
            return prev;
        },

        /** ...and put back what the pass found. */
        _restoreStyleProfile(prev) {
            if (!prev) return;
            for (const k of this.constructor.STYLE_SETTINGS) this[k] = prev[k];
        },

        /** Remember what this style is set to. */
        _keepStyleSettings(style) {
            const keys = this.constructor.STYLE_SETTINGS;
            const out = {};
            for (const k of keys) out[k] = this[k];
            (this._styleSettings || (this._styleSettings = {}))[style || this.style] = out;
        },

        /**
         * Put a style's settings back. Returns false when this style has never
         * been visited, and then the caller applies its defaults instead.
         */
        _recallStyleSettings(style) {
            const held = this._styleSettings && this._styleSettings[style];
            if (!held) return false;
            for (const k of this.constructor.STYLE_SETTINGS) {
                if (held[k] !== undefined) this[k] = held[k];
            }
            if (this._invalidateShadowCache) this._invalidateShadowCache();
            if (this._invalidateSegmentCache) this._invalidateSegmentCache();
            if (this._syncStyleControls) this._syncStyleControls();
            return true;
        },

        setStyle(style, quiet) {
            // QUIET IS A FLAG ON THE RENDERER, not a parameter threaded down.
            // The draw this has to stop is not the one at the end of this
            // method: setPreset draws too, and so does anything else the
            // switch reaches. Suppressing only the last one left the cost
            // exactly where it was (measured: 1,143 ms of a 1,144 ms call).
            if (quiet) {
                const prev = this._quietStyle;
                this._quietStyle = true;
                try { return this.setStyle(style); } finally { this._quietStyle = prev; }
            }
            // ...a preset name is a style name here. setStyle('richardson')
            // and setPreset('richardson') are the same request, and a caller
            // should not have to know which word this library files it under.
            const named = resolveStyleName(style);
            if (!named) {
                console.warn(`Invalid style "${style}" - expected one of `
                    + Object.keys(STYLE_ALIASES).join(', ') + '.');
                return;
            }
            // A NAMED PRESET IS TWO STEPS FROM TUBE, IN THIS ORDER.
            //
            // setPreset assigns this.style = 'cartoon' but does none of the work
            // of ARRIVING there - the heap check, the recalled per-style
            // settings, the cache invalidation below. Called from tube it left
            // every field saying cartoon while the canvas went on showing the
            // tube, and only a second switch repainted.
            //
            // Setting stylePreset and falling through does not work either: the
            // path below short-circuits on _recallStyleSettings, which restores
            // whatever cartoon was last set to and returns - so tube -> ribbon
            // drew richardson, the remembered one, while reporting ribbon.
            //
            // So: enter the cartoon by the normal route, then switch preset. The
            // guard is `style !== 'cartoon'`, because 'cartoon' resolves to
            // richardson too and would recurse here forever.
            if (named.preset && style !== 'cartoon') {
                if (this.style !== 'cartoon') {
                    this.setStyle('cartoon');
                    // ...refused: no cartoon file, or it would not fit
                    if (this.style !== 'cartoon') return;
                }
                if (named.preset !== this.stylePreset) this.setPreset(named.preset);
                return;
            }
            style = named.style;
            if (style === 'cartoon' && !window.py2dmolCartoon) {
                console.warn(`Style "${style}" requested but cartoon/geom.js is not loaded.`);
                return;
            }
            if (this.style === style) return;
            // WILL THE CARTOON EVEN FIT?
            //
            // The cartoon build materialises prims, one object per face and an
            // edge table all at once, and that costs about 20 kB PER POSITION -
            // measured 339 MB for 4UG0's 17,544. A capsid is 313,236 positions,
            // so it would ask for 6.3 GB on top of the ~1.9 GB the structure
            // already occupies, against a 4.2 GB heap. It does not fail
            // gracefully: the tab dies, and a structure that took sixteen
            // seconds to load dies with it.
            //
            // So the switch is refused before anything is allocated. This is a
            // ceiling, not a fix - see docs/archive/GPU3D_NOTES.md - and cartoonForce bypasses
            // it for anyone who wants to find their own limit.
            if (style === 'cartoon' && !this.cartoonForce) {
                const fit = this._cartoonWouldFit();
                if (!fit.ok) {
                    console.warn('py2dmol: staying in tube style - the cartoon '
                        + 'build needs about ' + fit.needMB + ' MB for '
                        + fit.positions + ' positions and only ' + fit.freeMB
                        + ' MB of heap is left. Set renderer.cartoonForce = true '
                        + 'to try anyway.');
                    if (this.onStyleRefused) this.onStyleRefused(fit);
                    if (this.styleSelect && this.styleSelect.value !== this.style) {
                        this.styleSelect.value = styleNameFor(this.style, this.stylePreset);
                    }
                    return;
                }
            }
            // WHAT THE STYLE BEING LEFT IS SET TO, before anything overwrites
            // it - and what the one being entered was left at, after.
            this._keepStyleSettings(this.style);
            this.style = style;
            // ...AND THE OBJECT BEING EDITED IS DRAWN IN IT. The style has
            // always been per object; with several on screen at once it has to
            // be recorded the moment it is picked rather than when the object
            // is switched away from, because the painters read it every frame.
            //
            // A QUIET call is the restore path putting an object's own style
            // back (see _switchToObject), so it says nothing about anyone
            // having CHOSEN: only a call from the panel marks that, and what
            // it marks is the size rule keeping its hands off this object.
            if (this.currentObjectName && this.objectsData
                    && this.objectsData[this.currentObjectName]) {
                const cur = this.objectsData[this.currentObjectName];
                cur.style = style;
                if (cur.viewerState) cur.viewerState.style = style;
                if (!this._quietStyle) cur.styleChosen = true;
            }
            // The build-up is cartoon-only, so leaving cartoon leaves the mode
            // too - otherwise the save button goes on offering to record a
            // drawing this style cannot make.
            if (style !== 'cartoon' && this.drawMode) this.setDrawMode(false);
            // ...AND A STYLE YOU HAVE BEEN IN BEFORE COMES BACK AS YOU LEFT IT.
            // Only a style's FIRST visit takes the defaults below.
            if (this._recallStyleSettings(style)) {
                const uiName = styleNameFor(style, this.stylePreset);
                // ...INCLUDING ITS PAGE. backgroundColor is deliberately not in
                // STYLE_SETTINGS - it is a property of the LOOK, not of the
                // style, and 'cartoon' holds three looks - so the recall above
                // cannot restore it and this is where it has to come from.
                //
                // Without this the black page was a first-visit-only effect.
                // 3d turns it black, tube turns it back to white, and 3d again
                // takes the short cut here and returns: the settings all came
                // back, the preset still said 3d, and the solid geometry drew
                // on white paper. Every visit after the first, on the website
                // dropdown as much as anywhere.
                this._applyLookBackground(uiName);
                if (this.styleSelect && this.styleSelect.value !== uiName) {
                    this.styleSelect.value = uiName;
                }
                if (this._syncStylePanel) this._syncStylePanel();
            // ...AND THE SAVE PANEL, WHOSE FORMATS DEPEND ON THE STYLE. It is
            // built fresh on open, so switching style while it is OPEN left it
            // offering what the old style could do: SVG stayed on the menu
            // after a tube became a cartoon on a build with no 2D painter, and
            // that combination writes a 359-byte file with nothing in it.
            if (this._savePanel && !this._captureBusy) this._rebuildSavePanel();
                if (!quiet) this.render('setStyle');
                return;
            }
            if (style === 'cartoon') {
                // Entering the cartoon path lands on its default preset, which
                // is what actually decides the look.
                this.setPreset(this.stylePreset || 'richardson');
                return;
            }
            this.cartoonRichardson = false;
            // stylePreset is deliberately NOT touched: tube has no preset, and
            // clobbering it lost which cartoon preset to come back to, so
            // Cartoon -> Tube -> Cartoon landed somewhere else than it left.
            this._applyLookBackground('tube');       // tube is drawn on paper
            this._applyLookDefaults('tube');
            // ...the flat name, which for tube is 'tube' either way - written
            // through the same helper so all four sites agree.
            const tubeName = styleNameFor(style, this.stylePreset);
            if (this.styleSelect && this.styleSelect.value !== tubeName) {
                this.styleSelect.value = tubeName;
            }
            if (this._syncStylePanel) this._syncStylePanel();
            // ...AND THE SAVE PANEL, WHOSE FORMATS DEPEND ON THE STYLE. It is
            // built fresh on open, so switching style while it is OPEN left it
            // offering what the old style could do: SVG stayed on the menu
            // after a tube became a cartoon on a build with no 2D painter, and
            // that combination writes a 359-byte file with nothing in it.
            if (this._savePanel && !this._captureBusy) this._rebuildSavePanel();
            if (!quiet) this.render('setStyle');
        },

        /**
         * CAN A CARTOON BUILD FOR THIS STRUCTURE FIT IN THE HEAP THAT IS LEFT?
         *
         * THE FIGURE IS THE BUILD'S PEAK, not what it keeps. Those are very
         * different numbers and the distinction matters, because it is the
         * peak that kills the tab:
         *
         *   retained after a build      163 bytes per position
         *   peak during the build    ~14,000 bytes per position
         *
         * The build holds the captured 2D primitives, a face object per quad,
         * the per-piece rails and the normals all at once, and only the mesh
         * survives. An earlier version of this comment quoted 20 kB as the
         * RETAINED cost, measured by watching the heap after a build without
         * forcing a collection first - most of what it saw was garbage, and
         * `window.gc` is a no-op unless Chrome is started with
         * --js-flags=--expose-gc. Measure live data only after a real
         * collection.
         *
         * 14 kB/position is the large-structure figure (135,780 positions,
         * peak 2.0 GB). Small structures cost more per position because the
         * build has fixed overheads; erring high is the right way to err.
         *
         * performance.memory is Chrome-only and non-standard. Where it is
         * missing there is no way to ask how much room is left, so the test
         * falls back to a flat position count - chosen as what fits in a 4 GB
         * heap with a typical structure already in it.
         */
        /**
         * @param {number} [nPositions] count to ask about, when it is not the
         *   one currently loaded. _switchToObject restores an object's style
         *   BEFORE its frames are loaded - this.coords is still the previous
         *   object's there, so a small structure following a huge one was
         *   refused its own cartoon and came back as a tube.
         */
        _cartoonWouldFit(nPositions) {
            const positions = (typeof nPositions === 'number') ? nPositions
                : ((this.coords && this.coords.length) || 0);
            const needMB = Math.round(positions * 14000 / 1048576);
            const m = (typeof performance !== 'undefined') && performance.memory;
            if (!m || !m.jsHeapSizeLimit) {
                const CAP = 120000;
                return { ok: positions <= CAP, positions, needMB, freeMB: -1 };
            }
            const freeMB = Math.round(
                (m.jsHeapSizeLimit - m.usedJSHeapSize) / 1048576);
            // 0.8 of what is left: the build's peak is higher than its
            // residue, and a tab that survives the allocation only to die on
            // the next one has not been saved from anything.
            return { ok: needMB < freeMB * 0.8, positions, needMB, freeMB };
        },

        /**
         * Select a cartoon PRESET: 'richardson' (the default), 'ribbon' or '3d'.
         * Presets are starting points - the sliders stay live and editing them
         * simply diverges from the named values.
         *
         * This is where richardson lives. The preset owns three things: the
         * geometry profile (cartoonRichardson), the slider values
         * (LOOK_DEFAULTS), and the page background. A preset always implies
         * the cartoon style, so choosing one switches to it.
         *
         * 'ribbon' is the plain cartoon - smooth off, no slab thickness, ink
         * on - and it is LOOK_DEFAULTS.ribbon, under its own name. It exists
         * as a named preset so there is a way back to plain cartoon after
         * richardson or 3d.
         */
        setPreset(name) {
            if (name !== 'richardson' && name !== 'ribbon' && name !== '3d') {
                console.warn(`Invalid preset "${name}" - expected "richardson", "ribbon" or "3d".`);
                return;
            }
            if (!window.py2dmolCartoon) {
                console.warn(`Preset "${name}" requested but cartoon/geom.js is not loaded.`);
                return;
            }
            this.style = 'cartoon';
            this.stylePreset = name;
            this.cartoonRichardson = (name === 'richardson');
            this._applyLookDefaults(name);
            this._applyLookBackground(name);
            const uiName = styleNameFor('cartoon', this.stylePreset);
            if (this.styleSelect && this.styleSelect.value !== uiName) {
                this.styleSelect.value = uiName;
            }
            if (this._syncStylePanel) this._syncStylePanel();
            // ...AND THE SAVE PANEL, WHOSE FORMATS DEPEND ON THE STYLE. It is
            // built fresh on open, so switching style while it is OPEN left it
            // offering what the old style could do: SVG stayed on the menu
            // after a tube became a cartoon on a build with no 2D painter, and
            // that combination writes a 359-byte file with nothing in it.
            if (this._savePanel && !this._captureBusy) this._rebuildSavePanel();
            this.render('setPreset');
        },

        /**
         * A LOOK carries its page background: '3d' is solid shaded geometry
         * and is meant to be seen on black; tube, ribbon and richardson are
         * drawings on paper. Applied as part of the look rather than left to
         * the user, for the same reason the sliders are - a look is a whole
         * look. Still just a starting point: the Dark toggle stays live
         * afterwards.
         */
        _applyLookBackground(look) {
            const want = (look === '3d') ? '#000000' : '#ffffff';
            if (this.backgroundColor === want) return;
            this.backgroundColor = want;
            const dark = this.containerElement
                ? this.containerElement.querySelector('#darkCheckbox')
                : (typeof document !== 'undefined' ? document.getElementById('darkCheckbox') : null);
            if (dark) dark.checked = (want === '#000000');
        },

        /**
         * Set every preset-controlled value to the given style's defaults and
         * sync the sliders. Values come from py2dmolCartoon.LOOK_DEFAULTS so
         * the renderer and the UI cannot disagree about what a style means.
         */
        /**
         * SET EVERY CONTROL TO WHAT ONE LOOK ASKS FOR.
         *
         * A LOOK is the `tube` STYLE or one of the cartoon style's presets -
         * `richardson`, `ribbon`, `3d` - and those four names are the table's
         * keys (cartoon/geom.js: LOOK_DEFAULTS). It used to be handed a
         * STYLE by some callers and a PRESET by others, with the plain-cartoon
         * entry keyed 'cartoon' so that both spellings resolved to something:
         * 'ribbon' had to be translated on the way in, and anything passing
         * the style name 'cartoon' got the ribbon look silently, whatever
         * preset was selected.
         */
        _applyLookDefaults(look) {
            const table = window.py2dmolCartoon && window.py2dmolCartoon.LOOK_DEFAULTS;
            const d = table && table[look];
            if (!d) return;
            // WIDTH: this style's own, if it was ever set by hand; the
            // profile's otherwise. The latch alone made it sticky ACROSS
            // styles, which carried a tube radius into a cartoon ribbon - see
            // _widthByStyle. Keyed on the current style, which setStyle has
            // already assigned by the time this runs, and not on the argument:
            // that is a PRESET name (richardson, 3d) on half the call sites.
            // PER STYLE, because the slider is one control and not one
            // quantity: in tube it is the radius of the tube, in cartoon it
            // scales the ribbon. This was a single "the user has taken it
            // over" flag, and once set the width stopped following ANY switch -
            // which is how a tube radius arrived in cartoon as a ribbon width.
            // A style that has never had its width dragged takes the profile's;
            // one that has takes its own back.
            const mine = this._widthByStyle && this._widthByStyle[this.style];
            this.lineWidth = (typeof mine === 'number') ? mine : d.width;
            this.cartoonThickness = d.thickness;
            this.cartoonOutlineTint = d.outlineTint;
            this.cartoonHighlight = d.highlight;
            this.cartoonSheetFlat = d.sheetFlat;
            this.cartoonPencil = d.pencil;
            if (d.smooth !== undefined) this.cartoonSmooth = d.smooth;
            // Every other style-owned control re-asserts too; anything left
            // out here inherits the previous style's slider silently -
            // invisible under richardson, whose panel hides the controls.
            if (d.outlineWidth !== undefined) {
                this.relativeOutlineWidth = d.outlineWidth;
                // width IS the outline switch (matches the slider handler):
                // the 3d preset's 0 must actually turn the ink off
                if (!this.outlineModeButton && !this.outlineModeSelect) {
                    this.outlineMode = d.outlineWidth > 0 ? 'full' : 'none';
                }
            }
            if (d.arrows !== undefined) this.cartoonArrows = d.arrows;
            if (d.detail !== undefined) this.cartoonDetail = d.detail;
            if (d.fade !== undefined) this.cartoonFade = d.fade;
            if (d.shade !== undefined) this.cartoonShade = d.shade;
            // ...UNLESS THIS IS A PASS OF A MIXED FRAME, which installs a
            // style's profile for the length of one draw: there is nothing to
            // invalidate (the mesh keys carry these fields) and the panel must
            // go on describing the object you selected, not whichever half of
            // the picture is being painted.
            if (this._quietStyleDefaults) return;
            if (this._invalidateShadowCache) this._invalidateShadowCache();
            if (this._invalidateSegmentCache) this._invalidateSegmentCache();
            if (this._syncStyleControls) this._syncStyleControls();
        },
    },
    statics: {
        get STYLE_SETTINGS() {
            return ['lineWidth', 'cartoonThickness', 'cartoonOutlineTint',
                'cartoonHighlight', 'cartoonSheetFlat', 'cartoonPencil',
                'cartoonSmooth', 'relativeOutlineWidth', 'outlineMode',
                'cartoonArrows', 'cartoonDetail', 'cartoonFade', 'cartoonShade',
                'cartoonRichardson', 'cartoonBasePlates', 'cartoonStyle',
                'cartoonGpuRibbonThick', 'cartoonGpuHelixTh',
                'cartoonHelixThRel', 'naSmooth'];
            // NOT stylePreset, deliberately, and setStyle says why where it
            // switches to tube: "tube has no preset, and clobbering it lost
            // which cartoon preset to come back to". Listed here it became
            // style-owned again through the back door - the tube's profile
            // captured whatever preset happened to be current and handed it
            // back on the way out, so a picture holding both styles would
            // drop into Ribbon on its own.
        },
    },
});
}());
