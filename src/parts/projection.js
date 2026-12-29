// ============================================================================
// src/parts/projection.js
// -----------------------
// AI Context: ROTATION, VIEW-SPAN & SCREEN PROJECTION (a part of Pseudo3DRenderer)
// Extracted from src/core/mol.js via window.py2dmolMolParts.
// ============================================================================
(function () {
'use strict';
(window.py2dmolMolParts = window.py2dmolMolParts || []).push({
    name: 'projection',
    proto: {
        _rotationCtx(object, c) {
            return {
                m: this.viewerState.rotation,
                objectRotation: (object && object.rotation_matrix && object.center)
                    ? object.rotation_matrix : null,
                objectCenter: (object && object.center) ? object.center : null,
                c,
            };
        },

        _viewInto(x, y, z, R, out) {
            // Step 1: Apply object-level rotation (best_view) if present
            if (R.objectRotation && R.objectCenter) {
                const oc = R.objectCenter; const orr = R.objectRotation;
                const cx = x - oc[0];
                const cy = y - oc[1];
                const cz = z - oc[2];
                const rotX = orr[0][0] * cx + orr[0][1] * cy + orr[0][2] * cz;
                const rotY = orr[1][0] * cx + orr[1][1] * cy + orr[1][2] * cz;
                const rotZ = orr[2][0] * cx + orr[2][1] * cy + orr[2][2] * cz;
                x = rotX + oc[0]; y = rotY + oc[1]; z = rotZ + oc[2];
            }
            // Step 2: Apply user rotation
            const c = R.c; const m = R.m;
            const subX = x - c.x, subY = y - c.y, subZ = z - c.z;
            out.x = m[0][0] * subX + m[0][1] * subY + m[0][2] * subZ;
            out.y = m[1][0] * subX + m[1][1] * subY + m[1][2] * subZ;
            out.z = m[2][0] * subX + m[2][1] * subY + m[2][2] * subZ;
        },

        _rotateAt(i, R) {
            const v = this.coords[i];
            this._viewInto(v.x, v.y, v.z, R, this.rotatedCoords[i]);
        },

        _modelToView(p, R, xf) {
            let x = p[0]; let y = p[1]; let z = p[2];
            if (xf) {
                const t = xf.t; const u = xf.u;
                const ax = t[0] + u[0] * x + u[1] * y + u[2] * z;
                const ay = t[1] + u[3] * x + u[4] * y + u[5] * z;
                const az = t[2] + u[6] * x + u[7] * y + u[8] * z;
                x = ax; y = ay; z = az;
            }
            const out = { x: 0, y: 0, z: 0 };
            this._viewInto(x, y, z, R, out);
            return [out.x, out.y, out.z];
        },

        _growRotated() {
            while (this.rotatedCoords.length < this.coords.length) {
                this.rotatedCoords.push(new Vec3(0, 0, 0));
            }
        },

        _rotateCoords(object, c) {
            this._rotPending = false;
            this._growRotated();
            const R = this._rotationCtx(object, c);
            const coords = this.coords;
            const len = coords.length;
            if (!R.objectRotation || !R.objectCenter) {
                const rc = this.rotatedCoords;
                const rcCenter = R.c, m = R.m;
                const cx = rcCenter.x, cy = rcCenter.y, cz = rcCenter.z;
                const m00 = m[0][0], m01 = m[0][1], m02 = m[0][2];
                const m10 = m[1][0], m11 = m[1][1], m12 = m[1][2];
                const m20 = m[2][0], m21 = m[2][1], m22 = m[2][2];
                for (let i = 0; i < len; i++) {
                    const v = coords[i], out = rc[i];
                    const sx = v.x - cx, sy = v.y - cy, sz = v.z - cz;
                    out.x = m00 * sx + m01 * sy + m02 * sz;
                    out.y = m10 * sx + m11 * sy + m12 * sz;
                    out.z = m20 * sx + m21 * sy + m22 * sz;
                }
            } else {
                for (let i = 0; i < len; i++) this._rotateAt(i, R);
            }
        },

        _ensureRotated() {
            if (!this._rotPending) return;
            // HOW OFTEN THE WHOLE STRUCTURE IS ROTATED ON THE CPU, and what it
            // costs. It is O(positions) and the GPU path does not draw from it
            // - the mesh is model space and the camera is a uniform - so every
            // one of these is a debt some reader created: a capture, a pick, a
            // halo. Counted so "which reader, and does it have to" is a
            // question with an answer.
            if (typeof window !== 'undefined') {
                (window.__py2dmolDebug || (window.__py2dmolDebug = {})).rotations = ((window.__py2dmolDebug || (window.__py2dmolDebug = {})).rotations || 0) + 1;
            }
            const object = this.objectsData[this.currentObjectName];
            if (object) this._rotateCoords(object, this._computeViewCentre(object));
            else this._rotPending = false;
        },

        _positionRadiiPx(i, base, wm, pe, scale) {
            const lone = this._loneAtoms;
            if (lone && lone.has(i) && this.elementAt) {
                const api = typeof window !== 'undefined' && window.py2dmolCartoon;
                const el = this.elementAt(i);
                if (el && api && api.loneAtomRadiusA) {
                    const d = api.loneAtomRadiusA(el) * scale * pe;
                    return { drawn: d, pick: Math.max(2, d) };
                }
            }
            const pick = Math.max(2, base * wm * 0.5 * pe);
            return { drawn: pick * SELECTION_HALO_RADIUS_FRAC, pick };
        },

        _invalidateScreenProjection() {
            this.screenFrameId++;
            this._pickPending = null;
            this._appPickPending = null;
        },

        _projectionCtx(displayWidth, displayHeight, scale) {
            const p = this._projCtxScratch || (this._projCtxScratch = {
                cx: 0, cy: 0, persp: false, fl: 0, base: 1, types: null, tw: null, scale: 1,
            });
            p.cx = displayWidth / 2;
            p.cy = displayHeight / 2;
            p.persp = isPerspective(this.viewerState);
            p.fl = this.viewerState.focalLength;
            p.base = this.lineWidth * scale;
            p.types = this.positionTypes;
            p.tw = this.typeWidthMultipliers;
            p.scale = scale;
            return p;
        },

        _projectAt(i, P, fid) {
            const sx = this.screenX; const sy = this.screenY;
            const sr = this.screenRadius; const sv = this.screenValid;
            const sdr = this.screenDrawRadius;
            const v = this.rotatedCoords[i];
            let pe = 1;
            if (P.persp) {
                const dz = P.fl - v.z;
                if (dz <= 0.1) { sv[i] = 0; return; }
                pe = P.fl / dz;
            }
            const wm = (P.types && P.tw && P.tw[P.types[i]]) || 0.5;
            sx[i] = P.cx + v.x * P.scale * pe;
            sy[i] = P.cy - v.y * P.scale * pe;
            const rr = this._positionRadiiPx(i, P.base, wm, pe, P.scale);
            sr[i] = rr.pick;
            if (sdr) sdr[i] = rr.drawn;
            sv[i] = fid;
        },

        _projectMarks(marks) {
            const ap = this._appPickPending;
            if (ap && marks && marks.size) {
                const G = (typeof window !== 'undefined') ? window.py2dmolCartoonGPU : null;
                if (G && typeof G.projectPending === 'function') {
                    return G.projectPending(this, ap, marks);
                }
            }
            const p = this._pickPending;
            if (!p || !marks || !marks.size) return false;
            const np = this.coords.length;
            const sx = this.screenX; const sv = this.screenValid;
            if (!sx || !sv || sx.length < np) return false;
            const object = this.objectsData[this.currentObjectName];
            if (!object) return false;
            this._growRotated();
            const R = this._rotationCtx(object, this._computeViewCentre(object));
            const P = this._projectionCtx(p.dw, p.dh, p.scale);
            this.screenFrameId++;
            const fid = this.screenFrameId;
            const mask = this.visiblePositions;
            // the same rule the full loop applies: a SELECTED position is
            // projected whether or not it is drawn
            const marked = this.selectionInk ? this.selectionInk() : this.residueSelection;
            for (const i of marks) {
                if (!(i >= 0 && i < np)) continue;
                if (mask && !mask.has(i) && !(marked && marked.has(i))) {
                    sv[i] = 0;
                    continue;
                }
                this._rotateAt(i, R);
                this._projectAt(i, P, fid);
            }
            if (typeof window !== 'undefined') {
                (window.__py2dmolDebug || (window.__py2dmolDebug = {})).markProjections = ((window.__py2dmolDebug || (window.__py2dmolDebug = {})).markProjections || 0) + 1;
            }
            return true;
        },

        _projectForPicking(displayWidth, displayHeight, scale) {
            if (typeof window !== 'undefined') {
                (window.__py2dmolDebug || (window.__py2dmolDebug = {})).projections = ((window.__py2dmolDebug || (window.__py2dmolDebug = {})).projections || 0) + 1;
            }
            const np = this.coords.length;
            const sx = this.screenX; const sy = this.screenY;
            const sr = this.screenRadius; const sv = this.screenValid;
            const sdr = this.screenDrawRadius;
            if (!sx || !sv || sx.length < np) return;
            const rotated = this.rotatedCoords;
            this.screenFrameId++;
            const fid = this.screenFrameId;
            const P = this._projectionCtx(displayWidth, displayHeight, scale);
            const mask = this.visiblePositions;
            // A SELECTED POSITION IS PROJECTED WHETHER OR NOT IT IS DRAWN. The
            // band over it is a UI indicator, not part of the molecule: it says
            // where the selection is, and a selection you have hidden is
            // precisely the one you need told about. Over nothing, if that is
            // what is there.
            const marked = this.selectionInk ? this.selectionInk() : this.residueSelection;
            const wanted = (i) => !mask || mask.has(i) || (marked && marked.has(i));
            for (let i = 0; i < np; i++) {
                if (!wanted(i)) { sv[i] = 0; continue; }
                this._projectAt(i, P, fid);
            }
        },

        _orthoSetting() {
            if (this.orthoSlider) return parseFloat(this.orthoSlider.value);
            const v = this.config && this.config.rendering
                && this.config.rendering.ortho;
            return (typeof v === 'number' && v >= 0 && v <= 1) ? v : 1;
        },

        _viewHalfSpan(object) {
            const framed = (this.drawnStats && this.drawnStats()) || object;
            const maxExtent = (framed && framed.maxExtent > 0)
                ? framed.maxExtent : 30.0;
            const extent = this.viewerState.extent || maxExtent;
            const a = this.viewerState.extentAspect;
            const half = halfSpanOf(extent, a, this.viewerState.zoom)
                || { x: 1, y: 1 };
            // A PLUGIN'S GEOMETRY JOINS THE FIT. The span is otherwise the
            // structure's, and a shell drawn outside it would be cut off by the
            // canvas edge. A radius about the view centre - the same at every
            // rotation, so the picture does not zoom as it turns - and never a
            // reason to zoom IN: the span only grows, and the reader's zoom still
            // divides it. 0 for a viewer with no plugin, which leaves `half`
            // exactly as it was. See parts/plugins.js.
            //
            // ...AND ONLY THE FIT. A span that orient, focus or the app has SET
            // (viewerState.extent, written through setViewSpan) is a target, and
            // flooring it at the plugin's radius would stop a focus on one
            // residue from zooming closer than a shell drawn around it. Released
            // (null: "orient to all", a fresh load) the plugin is framed again.
            const P = (typeof window !== 'undefined') ? window.py2dmolPlugins : null;
            const pr = (P && P.extent && !this.viewerState.extent) ? P.extent(this, object) : 0;
            if (pr > 0) {
                const z = this.viewerState.zoom > 0 ? this.viewerState.zoom : 1;
                return { x: Math.max(half.x, pr / z), y: Math.max(half.y, pr / z) };
            }
            return half;
        },

        _viewportScale(displayWidth, displayHeight, object) {
            if (object === undefined && this.objectsData && this.currentObjectName) {
                object = this.objectsData[this.currentObjectName];
            }
            // 0.85 IS MEASURED, NOT CHOSEN. The half-spans are the exact
            // projected extent of the POSITIONS, and a fit exact on the points
            // clips the ink drawn around them - at 0.9 the globular fixture's
            // ink crosses the canvas edge, which parts/orient.js predicted and
            // tests/python_multi.py checks. 0.85 is the largest of
            // 0.9 / 0.85 / 0.82 / 0.78 that clears it.
            //
            // A CONSTANT, and it has to be: cartoon/paintgl.js draws a cached
            // mesh by dividing out the view span it was captured under and
            // applying the live one, which only works while the view span is the
            // whole of the scale. Paying for the ink explicitly - the ribbon's
            // half-width in Angstrom, the outline in pixels - was written,
            // measured and reverted for exactly that: a reused mesh came out
            // at 1.099 of the wanted scale.
            const padding = 0.85;
            const half = this._viewHalfSpan(object);
            const base = Math.min((displayWidth * padding) / (half.x * 2),
                                  (displayHeight * padding) / (half.y * 2));
            if (typeof this._viewportScaleTransform === 'function') {
                const adj = this._viewportScaleTransform(base, displayWidth, displayHeight, object);
                if (typeof adj === 'number' && Number.isFinite(adj) && adj > 0) return adj;
            }
            return base;
        },

    },
});
}());
