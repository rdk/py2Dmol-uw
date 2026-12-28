// ============================================================================
// src/cartoon/paint2d.js
// ------------------------------------
// AI Context: PRIMS TO PIXELS (window.py2dmolCartoonPaint)
// - The 2D painter: hidden-line ink, joints, halos, the paper grain and the
//   watercolour wash. It receives the primitive list cartoon/geom.js built
//   and turns it into canvas calls.
// - THE OTHER PAINTER IS cartoon/paintgl.js, which takes the same list and
//   rasterises it with WebGL2. Neither needs the other; both need the
//   geometry.
// ============================================================================
// `window` and not the self/this dance align/align.js uses: that file has to
// run inside a Worker, this one never does, and cartoon/geom.js publishes on
// window. Reading a different global from the one the other half writes is
// invisible in a browser, where they are the same object, and breaks the moment
// anything loads these outside one - which the node paint trace does.
(function () {
'use strict';
const V = window.py2dmolCartoonShared;
if (!V) throw new Error("cartoon/paint2d.js loaded before cartoon/geom.js"
    + " - it reads the shading vocabulary from there");
const {
    BACK_INNER_SHADE, CEL_LEVELS, GRAIN_SCALE, HI_KNEE, INNER_SHADE,
    LIGAND_MODEL, LIGHT, LIGHT_AMB, LIGHT_DIFF, LIGHT_HI,
    LOOP_DIM, OUTLINE_CSS, PENCIL_STRENGTH, RICH_HI_KNEE, RICH_INNER_TINT,
    richTintAmount,
    SHADE_W_FULL, SHADE_W_MIN, SHEET_EDGE_RGB, SKETCH_ALPHA, SKETCH_BANDS,
    SKETCH_CSS, SKETCH_ERASE_U, SKETCH_PX, SKETCH_UNDER, SKETCH_WOBBLE_PX,
    SS, WASH_BLEED_ALPHA, WASH_BLEED_PX, WASH_OFF_X, WASH_OFF_Y,
    WASH_SMEAR_FRAC, inkColor, paperTile, rgbCss, shade,
    tintWhite,
} = V;

/**
 * PRIMS TO PIXELS: the hidden-line ink pass, the joints, the halos and the
 * grain. Reads nothing the handoff above does not carry.
 */
function paintPrims(S) {
    // ...and ctx on its own, because the painter REASSIGNS it: the frame is
    // built on an offscreen canvas when there is a grain or a wash to
    // composite, and `ctx = realCtx` swaps back before the last pass. A
    // const destructure made that "Assignment to constant variable", which
    // the paint trace never saw - none of its nine fixtures ask for a grain
    // - and four browser probes did.
    let ctx = S.ctx;
    const {
        renderer, displayWidth, displayHeight, colors, SELECTION_INK_WIDTH, _t0,
        anim, at, baseLineWidthPixels, cacheRebuilt, chainU, edgeTone,
        fl, inkCurves, inkW, inkWanted, jointMinOrder, lightOn,
        nearOf, offCv, outlineW, paintInkW, painter, pencilWanted,
        perfectInk, persp, prims, project, pxScale, realCtx,
        rich, rotated, scale, sketchMax, sketchSegs, sketching,
        soft, strokePath, wobble, n, vis,
    } = S;
    // First pass: record the earliest draw order at every joint. A
    // primitive whose order IS the minimum at a joint is drawn before all
    // its neighbours there, so its round cap gets covered by them.
    for (let o = 0; o < prims.length; o++) {
        const g = prims[o];
        if (!g.joints) continue;
        g.order = o;
        for (const key of g.joints) {
            // An EMPTY slot is a joint that wants no cap, not a joint named
            // `undefined`: without this the empty slots of every such prim
            // collide on one key and whichever landed lowest draws a cap.
            // The slots are positional - [0] is the start point, [1] the end
            // - so a prim that caps only one of its ends has to be able to
            // say which.
            if (!key) continue;
            const cur = jointMinOrder.get(key);
            if (cur === undefined || o < cur) jointMinOrder.set(key, o);
        }
    }
    const capAt = (g, key) =>
        g.joints && (jointMinOrder.get(key) === g.order);
    // Outline colour: black by default, or a tint of the element's own
    // colour (matching ribbon mode) when cartoonOutlineTint > 0.
    const inkTint = renderer.cartoonOutlineTint !== undefined
        ? renderer.cartoonOutlineTint : 0;
    const inkOf = (g, near) => inkColor(g && g.c, inkTint, near);
    // Shading parameters shared by ribbons (slab faces) and loops (tubes).
    // Hoisted to render scope so the tube branch can band its cylinder
    // with the SAME levels the ribbon faces use - loops previously took
    // no lighting at all and read as pasted-on wire next to lit ribbons.
    const innerShade = renderer._innerShade !== undefined
        ? renderer._innerShade : INNER_SHADE;
    const hiGain = renderer.cartoonHighlight !== undefined
        ? renderer.cartoonHighlight : 1;
    // `smooth` names the STATE (gradients vs flat tone bands); the local
    // `cel` keeps the technique's name for the banding code below.
    const cel = renderer.cartoonSmooth !== true;
    // SVG EXPORT: one path per face strip with ONE multi-stop gradient,
    // instead of a fill (and often a 2-stop gradient def) per sub-quad.
    // Measured on 1TIM richardson: 9.8k fill paths + 4.1k gradient defs,
    // 3.3 MB. On screen the per-sub-quad path stays: a per-piece gradient
    // runs along a straight chord axis, and under ROTATION the tone seam
    // where neighbouring pieces' axes disagree jumps visibly - a static
    // export has no rotation, so the seam objection does not apply.
    const svgStrips = !!ctx.getSerializedSvg && !!ctx.createLinearGradient;
    // Stop thinning for the export gradients, by the SAME visibility rule
    // the canvas path uses to decide gradient vs solid (differences of
    // <= 3 RGB units are invisible): a slowly drifting tone keeps only
    // its endpoints and lets the gradient interpolate the middle.
    const parseRgb = (c) => {
        const m = /rgb\((\d+),(\d+),(\d+)\)/.exec(c);
        return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0];
    };
    const stopsThin = (stops) => {
        const out = [stops[0]];
        let last = parseRgb(stops[0][1]);
        for (let i = 1; i < stops.length; i++) {
            const cur = parseRgb(stops[i][1]);
            const d = Math.max(Math.abs(cur[0] - last[0]),
                Math.abs(cur[1] - last[1]), Math.abs(cur[2] - last[2]));
            if (d > 3 || i === stops.length - 1) {
                out.push(stops[i]);
                last = cur;
            }
        }
        return out;
    };
    // Fixed at 8. It was exposed as a "Bands" slider, but the low end
    // posterises hard enough to lose the shape's read and the high end is
    // indistinguishable from smooth shading, so the useful range was a
    // single value - a control with one good setting is not a control.
    const celLevels = CEL_LEVELS;
    // snap v (in [lo,hi]) to celLevels evenly spaced values.
    // Degenerate range guard: with the light off, faceTone and edgeTone
    // both collapse to 1, so lo === hi here and the division below is
    // 0/0 - the NaN propagated into shade() as an invalid fillStyle,
    // which canvas silently ignores, so faces painted with whatever
    // colour happened to be set last.
    const quant = (v, lo, hi) => {
        if (hi - lo < 1e-9) return v;
        const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
        return lo + (Math.round(t * (celLevels - 1))
            / (celLevels - 1)) * (hi - lo);
    };
    // Light direction projected into SCREEN space. project() maps world
    // +y to screen -y, so the y component flips; the z component drops
    // out because a tube's cross-section shading only depends on the
    // light's component perpendicular to the tube ON SCREEN.
    const LIGHT_SCREEN = (() => {
        const lx = LIGHT[0];
        const ly = -LIGHT[1];
        const m = Math.hypot(lx, ly) || 1;
        return [lx / m, ly / m];
    })();
    const blackCap = (x, y, r, ink) => {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = ink || OUTLINE_CSS;
        ctx.fill();
    };

    // ---- EXPORT OCCLUSION CULLING ---------------------------------------
    // The painter's algorithm draws back-to-front, so on a globular
    // structure a large share of the fills are completely buried under
    // nearer geometry - free on canvas (overdraw), permanent bytes in an
    // SVG. For exports, rasterise every opaque primitive into a depth
    // buffer first (a compact copy of the ink pass's zbuf backend, same
    // slope-scaled bias so a surface never occludes a point lying on
    // itself), then skip any rib piece or plate whose sampled corners are
    // ALL clearly behind something else. Conservative: one visible sample
    // keeps the piece. renderer._svgCull = false turns it off.
    let exportHidden = null;
    // renderer._paintCull = true enables the same culling for CANVAS
    // frames - an experiment gate, not a default: the depth raster costs
    // real per-frame CPU and the sliver risk becomes temporal flicker.
    if ((svgStrips && renderer._svgCull !== false) || renderer._paintCull === true) {
        const ZW2 = Math.max(1, Math.ceil(displayWidth));
        const ZH2 = Math.max(1, Math.ceil(displayHeight));
        const EMPTY2 = -Infinity;
        const zb = new Float32Array(ZW2 * ZH2).fill(EMPTY2);
        const BIAS2 = 4;
        const dOf = (pt) => (persp ? pt[3] : pt[2]);
        const zOf2 = (D) => (persp ? fl - fl / D : D);
        const tri2 = (p0, p1, p2) => {
            const x0 = p0[0]; const y0 = p0[1];
            const x1 = p1[0]; const y1 = p1[1];
            const x2 = p2[0]; const y2 = p2[1];
            let area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
            if (area > -1e-9 && area < 1e-9) return;
            let a0 = p0; let a1 = p1; let a2 = p2;
            if (area < 0) { a1 = p2; a2 = p1; area = -area; }
            const bx0 = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5));
            const bx1 = Math.min(ZW2 - 1, Math.floor(Math.max(x0, x1, x2) - 0.5));
            const by0 = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5));
            const by1 = Math.min(ZH2 - 1, Math.floor(Math.max(y0, y1, y2) - 0.5));
            if (bx1 < bx0 || by1 < by0) return;
            const ax = a0[0]; const ay = a0[1];
            const bxx = a1[0]; const byy = a1[1];
            const cxx = a2[0]; const cyy = a2[1];
            const da = dOf(a0); const db = dOf(a1); const dc = dOf(a2);
            const inv = 1 / area;
            const gx = ((db - da) * (cyy - ay) - (dc - da) * (byy - ay)) * inv;
            const gy = ((dc - da) * (bxx - ax) - (db - da) * (cxx - ax)) * inv;
            const bias = (Math.abs(gx) + Math.abs(gy)) * 0.5 * BIAS2;
            for (let py = by0; py <= by1; py++) {
                const sy = py + 0.5;
                const row = py * ZW2;
                for (let px = bx0; px <= bx1; px++) {
                    const sx = px + 0.5;
                    const w0 = (bxx - ax) * (sy - ay) - (sx - ax) * (byy - ay);
                    if (w0 < 0) continue;
                    const w1 = (cxx - bxx) * (sy - byy) - (sx - bxx) * (cyy - byy);
                    if (w1 < 0) continue;
                    const w2 = (ax - cxx) * (sy - cyy) - (sx - cxx) * (ay - cyy);
                    if (w2 < 0) continue;
                    const d = (w1 * da + w2 * db + w0 * dc) * inv - bias;
                    const k = row + px;
                    if (d > zb[k]) zb[k] = d;
                }
            }
        };
        const cap2 = (aP, bP, rr) => {
            if (rr <= 0.5) return;
            const bx0 = Math.max(0, Math.ceil(Math.min(aP[0], bP[0]) - rr - 0.5));
            const bx1 = Math.min(ZW2 - 1, Math.floor(Math.max(aP[0], bP[0]) + rr - 0.5));
            const by0 = Math.max(0, Math.ceil(Math.min(aP[1], bP[1]) - rr - 0.5));
            const by1 = Math.min(ZH2 - 1, Math.floor(Math.max(aP[1], bP[1]) + rr - 0.5));
            if (bx1 < bx0 || by1 < by0) return;
            const dx = bP[0] - aP[0];
            const dy = bP[1] - aP[1];
            const L2 = dx * dx + dy * dy;
            const invL2 = L2 > 1e-9 ? 1 / L2 : 0;
            const da = dOf(aP); const db = dOf(bP);
            const rr2 = rr * rr;
            const segLen = Math.sqrt(L2);
            const bias = segLen > 1e-6
                ? Math.abs(db - da) / segLen * 0.7071 * BIAS2 : 0;
            for (let py = by0; py <= by1; py++) {
                const sy = py + 0.5;
                const row = py * ZW2;
                for (let px = bx0; px <= bx1; px++) {
                    const sx = px + 0.5;
                    let t = ((sx - aP[0]) * dx + (sy - aP[1]) * dy) * invL2;
                    if (t < 0) t = 0; else if (t > 1) t = 1;
                    const ex = aP[0] + t * dx - sx;
                    const ey = aP[1] + t * dy - sy;
                    if (ex * ex + ey * ey >= rr2) continue;
                    const d = da + t * (db - da) - bias;
                    const k = row + px;
                    if (d > zb[k]) zb[k] = d;
                }
            }
        };
        for (const g of prims) {
            if (g.kind === 'rib') {
                const nsO = g.Lp.length;
                if (g.capStart) tri2(g.Lp[0], g.Lm[0], g.Rm[0]);
                if (g.capStart) tri2(g.Lp[0], g.Rm[0], g.Rp[0]);
                if (g.capEnd) tri2(g.Lp[nsO - 1], g.Lm[nsO - 1], g.Rm[nsO - 1]);
                if (g.capEnd) tri2(g.Lp[nsO - 1], g.Rm[nsO - 1], g.Rp[nsO - 1]);
                for (const [A, B] of [[g.Lp, g.Rp], [g.Lm, g.Rm],
                    [g.Lp, g.Lm], [g.Rp, g.Rm]]) {
                    for (let s = 0; s + 1 < nsO; s++) {
                        tri2(A[s], A[s + 1], B[s + 1]);
                        tri2(A[s], B[s + 1], B[s]);
                    }
                }
            } else if (g.kind === 'tube') {
                const rr = (Math.max(1.5, g.tubeA * 2 * scale * g.pe)
                    + outlineW) / 2 - 1;
                for (let j = 0; j + 1 < g.pts.length; j++) {
                    cap2(g.pts[j], g.pts[j + 1], rr);
                }
            } else if (g.kind === 'line' && g.pts) {
                // a run: every leg of it occludes
                for (let j = 0; j + 1 < g.pts.length; j++) {
                    cap2(g.pts[j], g.pts[j + 1], (g.w + (g.noInk ? 0 : outlineW)) / 2 - 1);
                }
            } else if (g.kind === 'joint') {
                for (let k2 = 1; k2 + 1 < g.q.length; k2++) {
                    tri2(g.q[0], g.q[k2], g.q[k2 + 1]);
                }
            } else if (g.kind === 'stickFace') {
                // FANNED, because a tube's end cap is an n-gon. A quad is
                // the two-triangle case of the same loop.
                for (let k2 = 1; k2 + 1 < g.q.length; k2++) {
                    tri2(g.q[0], g.q[k2], g.q[k2 + 1]);
                }
            } else if (g.kind === 'dot' && g.pA) {
                cap2(g.pA, g.pA, g.r + (g.noInk ? 0 : outlineW / 2) - 1);
            }
        }
        const EPS2 = 0.15;
        exportHidden = (pt) => {
            const px = pt[0] | 0;
            const py = pt[1] | 0;
            if (px < 0 || py < 0 || px >= ZW2 || py >= ZH2) return true; // offscreen
            const d = zb[py * ZW2 + px];
            if (d === EMPTY2) return false;
            return zOf2(d) > pt[2] + EPS2;
        };
    }
    // THE MIDDLE IS SAMPLED TOO, not just the four corner curves. A piece
    // is dropped only when every sample is behind something else, so a
    // sample set that covers only the RIM will drop a piece whose edges are
    // occluded while its wide face is in plain view - the ribbon passes
    // behind something that hides its two borders and not its middle. The
    // test is a conservative one by design (a single visible sample keeps
    // the piece), and adding samples can only keep more, never fewer.
    const ribHidden = (g) => {
        const nsH = g.Lp.length;
        const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2,
            (a[2] + b[2]) / 2];
        for (let s = 0; s < nsH; s++) {
            if (!exportHidden(g.Lp[s]) || !exportHidden(g.Lm[s])
                || !exportHidden(g.Rp[s]) || !exportHidden(g.Rm[s])) return false;
            // the centre of the section, and the middle of each wide face
            if (!exportHidden(mid(g.Lp[s], g.Rm[s]))
                || !exportHidden(mid(g.Lp[s], g.Rp[s]))
                || !exportHidden(mid(g.Lm[s], g.Rm[s]))) return false;
        }
        return true;
    };
    // Same reasoning for a flat quad: its corners can all be covered while
    // the middle shows through.
    const quadHidden = (q) => {
        if (!q.every(exportHidden)) return false;
        let cx = 0; let cy = 0; let cz = 0;
        for (const p of q) { cx += p[0]; cy += p[1]; cz += p[2]; }
        const k = q.length || 1;
        return exportHidden([cx / k, cy / k, cz / k]);
    };

    // INVARIANT: ROUND SHADING FOR ANYTHING STROKED AS A CYLINDER: the backbone tube, and now ligand bonds too.
    // Full note: docs/INCIDENT_HISTORIES.md#paint2d-l328-round-shading-for-anything-s
    const strokeRound = (P, lw, col, near, dim, ext, gain) => {
        // Modelling FADES IN with width rather than switching on at a
        // threshold. Bond widths vary with perspective and with the width
        // control, so a fixed cutoff put some bonds of one ligand either
        // side of it: half the sticks came out round and half flat, and
        // zooming flipped them. Below MIN a band is thinner than the line
        // it sits in and there is nothing to show; above FULL it is the
        // full effect; between, the bands converge in tone, which reads as
        // the same shape lit more softly.
        const wG = Math.max(0, Math.min(1,
            (lw - SHADE_W_MIN) / (SHADE_W_FULL - SHADE_W_MIN)));
        const gn = (gain === undefined ? 1 : gain) * wG;
        const bands = (!lightOn || gn < 0.02) ? 0 : (cel ? celLevels : 4);
        ctx.lineCap = 'round';
        if (bands < 2) {
            ctx.strokeStyle = shade(col, near, dim);
            ctx.lineWidth = lw;
            strokePath(P);
            return;
        }
        const last = P.length - 1;
        const push = new Array(P.length);
        const E = (ext && ext.length === P.length + 2 && ext.every(Boolean))
            ? ext : null;
        for (let i = 0; i <= last; i++) {
            const a = E ? E[i] : P[Math.max(0, i - 1)];
            const b = E ? E[i + 2] : P[Math.min(last, i + 1)];
            let tx = b[0] - a[0];
            let ty = b[1] - a[1];
            const m = Math.hypot(tx, ty);
            if (m < 1e-6) { push[i] = [0, 0, 0, 0, 0]; continue; }
            tx /= m; ty /= m;
            const nx = -ty;
            const ny = tx;
            const d = nx * LIGHT_SCREEN[0] + ny * LIGHT_SCREEN[1];
            push[i] = [nx * Math.sign(d), ny * Math.sign(d),
                Math.abs(d), tx, ty];
        }
        const half = lw / 2;
        for (let k = 0; k < bands; k++) {
            const t2 = k / (bands - 1);            // 0 shadow -> 1 lit
            let q = LIGHT_AMB + LIGHT_DIFF * gn * t2;
            if (hiGain > 0 && t2 > 0.999) q += LIGHT_HI * hiGain * gn;
            if (cel) {
                q = quant(q, LIGHT_AMB,
                    LIGHT_AMB + (LIGHT_DIFF + LIGHT_HI * hiGain) * gn);
            }
            ctx.strokeStyle = shade(col, near, dim, 1, q);
            ctx.lineWidth = Math.max(1, lw * (1 - 0.8 * gn * t2));
            const bandHalf = ctx.lineWidth / 2;
            if (k === 0) { strokePath(P); continue; }
            const off = (half - bandHalf) * t2;
            const shifted = P.map((q2, i) => [
                q2[0] + push[i][0] * push[i][2] * off,
                q2[1] + push[i][1] * push[i][2] * off,
            ]);
            const e = half - bandHalf;
            if (e > 0.01) {
                const p0 = shifted[0];
                const t0 = push[0];
                const pN = shifted[last];
                const tN = push[last];
                shifted.unshift([p0[0] - t0[3] * e, p0[1] - t0[4] * e]);
                shifted.push([pN[0] + tN[3] * e, pN[1] + tN[4] * e]);
            }
            strokePath(shifted);
        }
    };

    // ...and the same idea for a lone atom, which is a SPHERE rather than a
    // cylinder: concentric discs shrinking toward a centre offset along the
    // light, which is the 2D read of a highlight sitting off-centre on a
    // ball. Discs, not a radial gradient, for the same export reason.
    const fillRound = (x, y, r, col, near, dim, gain) => {
        const wG = Math.max(0, Math.min(1,
            (2 * r - SHADE_W_MIN) / (SHADE_W_FULL - SHADE_W_MIN)));
        const gn = (gain === undefined ? 1 : gain) * wG;
        const bands = (!lightOn || gn < 0.02) ? 0 : (cel ? celLevels : 4);
        if (bands < 2) {
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fillStyle = shade(col, near, dim);
            ctx.fill();
            return;
        }
        for (let k = 0; k < bands; k++) {
            const t2 = k / (bands - 1);
            let q = LIGHT_AMB + LIGHT_DIFF * gn * t2;
            if (hiGain > 0 && t2 > 0.999) q += LIGHT_HI * hiGain * gn;
            if (cel) {
                q = quant(q, LIGHT_AMB,
                    LIGHT_AMB + (LIGHT_DIFF + LIGHT_HI * hiGain) * gn);
            }
            const rr = r * (1 - 0.75 * gn * t2);
            const off = (r - rr) * t2;
            ctx.beginPath();
            ctx.arc(x + LIGHT_SCREEN[0] * off, y + LIGHT_SCREEN[1] * off,
                rr, 0, Math.PI * 2);
            ctx.fillStyle = shade(col, near, dim, 1, q);
            ctx.fill();
        }
    };

    ctx.lineJoin = 'round';
    // COLOUR WASH. The fills go down over the sketch, slightly off
    // register - a hand colouring a drawing does not follow its own pencil
    // exactly, and that near-miss is most of what makes it read as painted
    // rather than as computed. The offset is applied to the whole layer, so
    // it costs one transform rather than a shift per piece.
    const animWash = anim ? anim.wash : 1;
    // Does this piece bleed? Deterministic per piece, so the same places
    // run on every frame and the smear sits still instead of crawling.
    const smearOf = (g) => (wobble(g.gs0 === undefined ? 0 : g.gs0, 3.7)
        + 0.5) < WASH_SMEAR_FRAC;
    // WHERE THE PAINT RAN. A minority of pieces get one extra translucent
    // copy, offset past their own edge and mostly DOWNWARD - a wet edge
    // runs with gravity, and matching the colour layer's own offset would
    // only look like a thicker ribbon.
    //
    // Filled as ONE closed path per piece - up the top face's left edge and
    // back down its right - never as the quads the piece is really made of.
    // That is the whole trick: a translucent quad strip shows every seam
    // inside it and reads as wireframe, while a single translucent
    // silhouette reads as a stain. It is also cheaper than the painting it
    // replaces, since it skips shading, lighting and edges entirely.
    // animWash > 0: before the brush has touched the paper there is no
    // paint to have run, and `>` alone would leave the first piece's stain
    // sitting there through the entire pencil phase.
    if (anim && animWash > 0) {
        ctx.save();
        ctx.translate((WASH_OFF_X * 2 + WASH_BLEED_PX * 0.4) * pxScale,
            (WASH_OFF_Y * 2 + WASH_BLEED_PX) * pxScale);
        ctx.globalAlpha = WASH_BLEED_ALPHA;
        for (const g of prims) {
            if (chainU(g) > animWash || !smearOf(g)) continue;
            if (g.kind === 'rib') {
                const A = g.Lp;
                const B = g.Rp;
                if (!A || A.length < 2) continue;
                ctx.fillStyle = `rgb(${g.c.r},${g.c.g},${g.c.b})`;
                ctx.beginPath();
                ctx.moveTo(A[0][0], A[0][1]);
                for (let s = 1; s < A.length; s++) ctx.lineTo(A[s][0], A[s][1]);
                for (let s = B.length - 1; s >= 0; s--) ctx.lineTo(B[s][0], B[s][1]);
                ctx.closePath();
                ctx.fill();
            }
        }
        ctx.restore();
    }
    if (anim) {
        ctx.save();
        ctx.translate(WASH_OFF_X * pxScale, WASH_OFF_Y * pxScale);
    }
    // PAINT GOES DOWN OPAQUE. A piece used to fade up over a short "wet
    // frontier", which sounded right and looked wrong: a ribbon is built
    // from many quads that overlap along their shared edges, plus hairline
    // strokes that seal the seams between them, and at any alpha below 1
    // every one of those doubles up and shows. The result was a visible
    // mesh over the drawing - the tessellation of the model, which is the
    // one thing the illusion cannot survive. Anything translucent here has
    // to be flattened first (see the bleed pass, which fills ONE silhouette
    // path per piece for exactly this reason).
    const _LUM_NEUTRAL = LIGHT_AMB + LIGHT_DIFF * 0.5;
    const _SOFT_NEUTRAL = soft(_LUM_NEUTRAL);
    const _CULL_EPS = renderer._cullEps !== undefined ? renderer._cullEps : 0.12;
    const _CAP_T = renderer._capT !== undefined ? renderer._capT : 0.85;
    const _HI_KNEE = rich ? RICH_HI_KNEE : HI_KNEE;
    const _ribSurfKeys = new Float64Array(6);
    const _ribSurfIds = new Int32Array(6);
    const _fillQuadSafe = (a0x, a0y, a1x, a1y, b1x, b1y, b0x, b0y) => {
        painter.quad(a0x, a0y, a1x, a1y, b1x, b1y, b0x, b0y,
            ctx.fillStyle, ctx.strokeStyle, ctx.lineWidth);
    };
    const _ribQuad = (a, b, c2, d) => {
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.lineTo(c2[0], c2[1]);
        ctx.lineTo(d[0], d[1]);
        ctx.lineTo(a[0], a[1]);
        ctx.fill();
    };
    const _ribPathStrip = (A, B, ns) => {
        ctx.beginPath();
        ctx.moveTo(A[0][0], A[0][1]);
        for (let s = 1; s < ns; s++) ctx.lineTo(A[s][0], A[s][1]);
        for (let s = ns - 1; s >= 0; s--) ctx.lineTo(B[s][0], B[s][1]);
        ctx.lineTo(A[0][0], A[0][1]);
        ctx.fill();
        ctx.stroke();
    };
    const _ribFaceTone = (b, isTop) => {
        if (!lightOn) return 1;
        const a = isTop ? b : -b;
        const t = a < 0 ? 0 : (a > 0.4 ? 1 : a / 0.4);
        return soft(0.72 + 0.28 * t);
    };
    const _ribFaceLum = (g, lb, k, isTop, a, t, innerMul) => {
        const nLs = isTop ? lb : -lb;
        const nL = g.naRung ? Math.abs(nLs) : nLs;
        const inner = isTop ? k : -k;
        let q = LIGHT_AMB + LIGHT_DIFF * (nL > 0 ? nL : 0);
        const shadowF = inner > 0
            ? 1 - innerShade * (innerMul === undefined ? 1 : innerMul)
                * (inner > 1 ? 1 : inner)
            : 1;
        q *= shadowF;
        let w;
        if (g.naRung) {
            w = 1;
        } else {
            const wa = a < 0 ? 0 : (a > 0.35 ? 1 : a / 0.35);
            const wt = 1 - Math.abs(t);
            w = wa * (wt < 0 ? 0 : (wt > 0.3 ? 1 : wt / 0.3));
        }
        const base = soft(_LUM_NEUTRAL + (q - _LUM_NEUTRAL) * w);
        if (hiGain > 0 && nL > _HI_KNEE) {
            return base + LIGHT_HI * hiGain
                * ((nL - _HI_KNEE) / (1 - _HI_KNEE)) * w * shadowF;
        }
        return base;
    };
    const _ribPaintSide = (g, A, B, ns, nearS, outward, cullWind) => {
        const gc = (rich && (g.ss === 'E' || g.naRung))
            ? SHEET_EDGE_RGB : g.c;
        ctx.lineWidth = 1;
        ctx.lineJoin = 'round';
        if (cel) {
            const isPos = outward > 0;
            let lnA = 0, nA = 0, tA = 0;
            for (let s = 0; s < ns; s++) {
                lnA += g.oLn ? g.oLn[s] : g.oN[s];
                nA += g.oN[s];
                tA += g.oT[s];
            }
            const invNs = 1 / Math.max(1, ns);
            lnA *= invNs; nA *= invNs; tA *= invNs;
            const lv = quant(
                _ribFaceLum(g, lnA, 0, isPos, isPos ? nA : -nA, tA),
                soft(LIGHT_AMB), soft(1) + LIGHT_HI * hiGain);
            const flat = shade(gc, nearS, 1, edgeTone(), lv);
            ctx.fillStyle = flat;
            ctx.strokeStyle = flat;
            _ribPathStrip(A, B, ns);
            return;
        }
        if (svgStrips && ns >= 2) {
            if (exportHidden) {
                let anyVis = false;
                for (let s = 0; s < ns && !anyVis; s++) {
                    if (!exportHidden(A[s]) || !exportHidden(B[s])) anyVis = true;
                }
                if (!anyVis) return;
            }
            const x0 = (A[0][0] + B[0][0]) / 2;
            const y0 = (A[0][1] + B[0][1]) / 2;
            const x1 = (A[ns - 1][0] + B[ns - 1][0]) / 2;
            const y1 = (A[ns - 1][1] + B[ns - 1][1]) / 2;
            const axL2 = (x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0);
            if (axL2 > 1 && !cullWind) {
                const stops = [];
                let prevOff = 0;
                for (let s = 0; s < ns; s++) {
                    const mx = (A[s][0] + B[s][0]) / 2 - x0;
                    const my = (A[s][1] + B[s][1]) / 2 - y0;
                    let off = (mx * (x1 - x0) + my * (y1 - y0)) / axL2;
                    off = Math.max(prevOff, Math.min(1, off));
                    off = Math.round(off * 1000) / 1000;
                    const lm = outward
                        ? _ribFaceLum(g, g.oLn ? g.oLn[s] : g.oN[s], 0,
                            outward > 0,
                            outward > 0 ? g.oN[s] : -g.oN[s], g.oT[s])
                        : _SOFT_NEUTRAL;
                    stops.push([off, shade(gc, nearS, 1, edgeTone(), lm)]);
                    prevOff = off;
                }
                const th = stopsThin(stops);
                const uni = th.every((st) => st[1] === th[0][1]);
                let style2 = th[0][1];
                if (!uni) {
                    const gr = ctx.createLinearGradient(x0, y0, x1, y1);
                    for (const st of th) gr.addColorStop(st[0], st[1]);
                    style2 = gr;
                }
                ctx.fillStyle = style2;
                ctx.strokeStyle = style2;
                _ribPathStrip(A, B, ns);
                return;
            }
        }
        const canGrad2 = !!ctx.createLinearGradient;
        const et = edgeTone();
        const isPosSide = outward > 0;
        let prevL = outward
            ? _ribFaceLum(g, g.oLn ? g.oLn[0] : g.oN[0], 0,
                isPosSide, isPosSide ? g.oN[0] : -g.oN[0], g.oT[0])
            : _SOFT_NEUTRAL;
        for (let s = 0; s + 1 < ns; s++) {
            const l0v = prevL;
            const l1v = outward
                ? _ribFaceLum(g, g.oLn ? g.oLn[s + 1] : g.oN[s + 1], 0,
                    isPosSide, isPosSide ? g.oN[s + 1] : -g.oN[s + 1], g.oT[s + 1])
                : _SOFT_NEUTRAL;
            prevL = l1v;
            if (cullWind) {
                const ax = A[s][0], ay = A[s][1];
                const bx2 = A[s + 1][0], by2 = A[s + 1][1];
                const cx2 = B[s + 1][0], cy2 = B[s + 1][1];
                const dx2 = B[s][0], dy2 = B[s][1];
                const t1 = (bx2 - ax) * (cy2 - ay) - (cx2 - ax) * (by2 - ay);
                const t2 = (cx2 - ax) * (dy2 - ay) - (dx2 - ax) * (cy2 - ay);
                if (t1 * outward >= 0 && t2 * outward >= 0) continue;
            }
            let style = null;
            if (canGrad2 && Math.abs(l0v - l1v) * et * 255 > 3) {
                const x0 = (A[s][0] + B[s][0]) * 0.5;
                const y0 = (A[s][1] + B[s][1]) * 0.5;
                const x1 = (A[s + 1][0] + B[s + 1][0]) * 0.5;
                const y1 = (A[s + 1][1] + B[s + 1][1]) * 0.5;
                if ((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0) >= 1) {
                    try {
                        const gr = ctx.createLinearGradient(x0, y0, x1, y1);
                        gr.addColorStop(0, shade(gc, nearS, 1, et, l0v));
                        gr.addColorStop(1, shade(gc, nearS, 1, et, l1v));
                        style = gr;
                    } catch (err) { /* solid fallback */ }
                }
            }
            if (!style) {
                style = shade(gc, nearS, 1, et, (l0v + l1v) * 0.5);
            }
            ctx.fillStyle = style;
            ctx.strokeStyle = style;
            _fillQuadSafe(A[s][0], A[s][1], A[s + 1][0], A[s + 1][1],
                B[s + 1][0], B[s + 1][1], B[s][0], B[s][1]);
        }
    };
    const _ribPaintFace = (g, A, B, ns, nearS, bAvg, kAvg, lbAvg, tAvg, isTop) => {
        const inward = (isTop ? kAvg : -kAvg) > 0;
        const kDec = richTintAmount(kAvg);
        let fc = g.c;
        if (inward && kDec > 0 && rich && g.ss === 'H' && !g.co) {
            fc = g._cIn || (g._cIn = tintWhite(g.c, RICH_INNER_TINT * kDec));
        }
        const iMul = (fc === g.c) ? 1 : 1 - (1 - BACK_INNER_SHADE) * kDec;
        if (cel) {
            const tv = quant(_ribFaceTone(bAvg, isTop), edgeTone(), 1);
            const lv = quant(_ribFaceLum(g, lbAvg, kAvg, isTop,
                isTop ? bAvg : -bAvg, tAvg, iMul),
                soft(LIGHT_AMB * (1 - innerShade * Math.max(0, iMul))),
                soft(1 + innerShade * Math.max(0, -iMul))
                    + LIGHT_HI * hiGain);
            const flat = shade(fc, nearS, 1, tv, lv);
            ctx.fillStyle = flat;
            ctx.strokeStyle = flat;
            ctx.lineWidth = 1;
            ctx.lineJoin = 'round';
            _ribPathStrip(A, B, ns);
            return;
        }
        if (svgStrips && ns >= 2) {
            if (exportHidden) {
                let anyVis = false;
                for (let s = 0; s < ns && !anyVis; s++) {
                    if (!exportHidden(A[s]) || !exportHidden(B[s])) anyVis = true;
                }
                if (!anyVis) return;
            }
            const x0 = (A[0][0] + B[0][0]) / 2;
            const y0 = (A[0][1] + B[0][1]) / 2;
            const x1 = (A[ns - 1][0] + B[ns - 1][0]) / 2;
            const y1 = (A[ns - 1][1] + B[ns - 1][1]) / 2;
            const axL2 = (x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0);
            if (axL2 > 1) {
                const stops = [];
                let prevOff = 0;
                for (let s = 0; s < ns; s++) {
                    const mx = (A[s][0] + B[s][0]) / 2 - x0;
                    const my = (A[s][1] + B[s][1]) / 2 - y0;
                    let off = (mx * (x1 - x0) + my * (y1 - y0)) / axL2;
                    off = Math.max(prevOff, Math.min(1, off));
                    off = Math.round(off * 1000) / 1000;
                    stops.push([off, shade(fc, nearS, 1,
                        _ribFaceTone(g.oB[s], isTop),
                        _ribFaceLum(g, g.oLb[s], g.oK[s], isTop,
                            isTop ? g.oB[s] : -g.oB[s], g.oT[s], iMul))]);
                    prevOff = off;
                }
                const th = stopsThin(stops);
                const uni = th.every((st) => st[1] === th[0][1]);
                let style2 = th[0][1];
                if (!uni) {
                    const gr = ctx.createLinearGradient(x0, y0, x1, y1);
                    for (const st of th) gr.addColorStop(st[0], st[1]);
                    style2 = gr;
                }
                ctx.fillStyle = style2;
                ctx.strokeStyle = style2;
                ctx.lineWidth = 1;
                _ribPathStrip(A, B, ns);
                return;
            }
        }
        const canGrad = !!ctx.createLinearGradient;
        ctx.lineWidth = 1;
        ctx.lineJoin = 'round';
        let prevT = _ribFaceTone(g.oB[0], isTop);
        let prevLum = _ribFaceLum(g, g.oLb[0], g.oK[0], isTop,
            isTop ? g.oB[0] : -g.oB[0], g.oT[0], iMul);
        for (let s = 0; s + 1 < ns; s++) {
            const t0v = prevT, l0v = prevLum;
            const t1v = _ribFaceTone(g.oB[s + 1], isTop);
            const l1v = _ribFaceLum(g, g.oLb[s + 1], g.oK[s + 1], isTop,
                isTop ? g.oB[s + 1] : -g.oB[s + 1], g.oT[s + 1], iMul);
            prevT = t1v; prevLum = l1v;
            let style = null;
            if (canGrad && Math.abs(t0v * l0v - t1v * l1v) * 255 > 3) {
                const x0 = (A[s][0] + B[s][0]) * 0.5;
                const y0 = (A[s][1] + B[s][1]) * 0.5;
                const x1 = (A[s + 1][0] + B[s + 1][0]) * 0.5;
                const y1 = (A[s + 1][1] + B[s + 1][1]) * 0.5;
                if ((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0) >= 1) {
                    try {
                        const gr = ctx.createLinearGradient(x0, y0, x1, y1);
                        gr.addColorStop(0, shade(fc, nearS, 1, t0v, l0v));
                        gr.addColorStop(1, shade(fc, nearS, 1, t1v, l1v));
                        style = gr;
                    } catch (err) { /* solid fallback */ }
                }
            }
            if (!style) {
                style = shade(fc, nearS, 1, (t0v + t1v) * 0.5, (l0v + l1v) * 0.5);
            }
            ctx.fillStyle = style;
            ctx.strokeStyle = style;
            _fillQuadSafe(A[s][0], A[s][1], A[s + 1][0], A[s + 1][1],
                B[s + 1][0], B[s + 1][1], B[s][0], B[s][1]);
        }
    };
    for (const g of prims) {
        // `>` alone lets the piece at chainU 0 through while the brush is
        // still at 0 - so the first piece of the chain, and its bleed
        // stain, sat on the paper through the whole pencil phase as a
        // smudge in the middle of a drawing that had no colour in it yet.
        if (anim && (animWash <= 0 || chainU(g) > animWash)) continue;
        // A PLUGIN'S PRIM CAN LIE OUTSIDE THE STRUCTURE'S DEPTH SPAN, which is what
        // nearOf normalises over: clamp it, as the GPU clamps near01, or a
        // ball behind the structure extrapolates to paper-white and one in front
        // past its own colour.
        const near = g.plugin ? Math.min(1, Math.max(0, nearOf(g.z))) : nearOf(g.z);
        // export culling: a piece whose every sampled corner is clearly
        // behind other geometry paints nothing visible - skip it entirely
        if (exportHidden) {
            if (g.kind === 'rib' && ribHidden(g)) continue;
            if (g.kind === 'stickFace' && quadHidden(g.q)) continue;
            if (g.kind === 'joint' && quadHidden(g.q)) continue;
            // strokes kept by the interval culling's safety pad but lying
            // fully outside the canvas: nothing of them can show
            if (g.kind === 'tube' || (g.kind === 'line' && g.pA && g.pB)
                || (g.kind === 'dot' && g.pA)) {
                const mOut = (g.kind === 'dot' ? g.r
                    : g.kind === 'line' ? g.w / 2
                        : Math.max(1.5, g.tubeA * 2 * scale * g.pe) / 2)
                    + outlineW + 2;
                const P = (g.kind === 'tube' || g.kind === 'line')
                    ? g.pts : [g.pA];
                let x0b = Infinity; let y0b = Infinity;
                let x1b = -Infinity; let y1b = -Infinity;
                for (const q of P) {
                    if (q[0] < x0b) x0b = q[0];
                    if (q[0] > x1b) x1b = q[0];
                    if (q[1] < y0b) y0b = q[1];
                    if (q[1] > y1b) y1b = q[1];
                }
                if (x1b < -mOut || x0b > displayWidth + mOut
                    || y1b < -mOut || y0b > displayHeight + mOut) continue;
            }
        }
        if (g.kind === 'rib') {
            const Lp = g.Lp;
            const Lm = g.Lm;
            const Rp = g.Rp;
            const Rm = g.Rm;
            const ns = Lp.length;
            const nearS = g.zShade !== undefined ? nearOf(g.zShade) : near;
            let bAvg = 0, nAvg = 0;
            const nSub = Math.max(1, ns - 1);
            for (let s = 0; s + 1 < ns; s++) {
                bAvg += (g.oB[s] + g.oB[s + 1]) * 0.5;
                nAvg += (g.oN[s] + g.oN[s + 1]) * 0.5;
            }
            bAvg /= nSub;
            nAvg /= nSub;
            let nMax = -2, nMin = 2, bMax = -2, bMin = 2;
            for (let s = 0; s < ns; s++) {
                if (g.oN[s] > nMax) nMax = g.oN[s];
                if (g.oN[s] < nMin) nMin = g.oN[s];
                if (g.oB[s] > bMax) bMax = g.oB[s];
                if (g.oB[s] < bMin) bMin = g.oB[s];
            }
            let showL = nMax > -_CULL_EPS;
            let showR = nMin < _CULL_EPS;
            let showTop = bMax > -_CULL_EPS;
            let showBot = bMin < _CULL_EPS;
            let flatSlab = true;
            for (let s2 = 0; s2 < ns; s2++) {
                const a2 = Lp[s2], b2 = Lm[s2];
                const dx2 = a2[0] - b2[0], dy2 = a2[1] - b2[1];
                if (dx2 * dx2 + dy2 * dy2 > 0.0625) {
                    flatSlab = false;
                    break;
                }
            }
            if (flatSlab) {
                showL = false;
                showR = false;
                let bSum = 0;
                for (let s2 = 0; s2 < ns; s2++) bSum += g.oB[s2];
                showTop = bSum >= 0;
                showBot = !showTop;
            }
            if (paintInkW && (g.capStart || g.capEnd)) {
                ctx.strokeStyle = inkOf(g, nearS);
                ctx.lineWidth = outlineW;
                ctx.lineCap = 'butt';
                ctx.lineJoin = 'round';
                ctx.beginPath();
                if (g.capStart) {
                    ctx.moveTo(Lp[0][0], Lp[0][1]);
                    ctx.lineTo(Lm[0][0], Lm[0][1]);
                    ctx.lineTo(Rm[0][0], Rm[0][1]);
                    ctx.lineTo(Rp[0][0], Rp[0][1]);
                    ctx.lineTo(Lp[0][0], Lp[0][1]);
                }
                if (g.capEnd) {
                    const e = ns - 1;
                    ctx.moveTo(Lp[e][0], Lp[e][1]);
                    ctx.lineTo(Lm[e][0], Lm[e][1]);
                    ctx.lineTo(Rm[e][0], Rm[e][1]);
                    ctx.lineTo(Rp[e][0], Rp[e][1]);
                    ctx.lineTo(Lp[e][0], Lp[e][1]);
                }
                ctx.stroke();
            }
            const capCol = shade((rich && (g.ss === 'E' || g.naRung))
                ? SHEET_EDGE_RGB : g.c,
                nearS, 1, edgeTone(), _SOFT_NEUTRAL);
            const showCapStart = g.capStart && g.oT[0] < _CULL_EPS;
            const showCapEnd = g.capEnd && g.oT[ns - 1] > -_CULL_EPS;
            if (Math.abs(g.oT[0]) > _CAP_T) {
                ctx.fillStyle = capCol;
                _ribQuad(Lp[0], Lm[0], Rm[0], Rp[0]);
            }
            if (Math.abs(g.oT[ns - 1]) > _CAP_T) {
                ctx.fillStyle = capCol;
                _ribQuad(Lp[ns - 1], Lm[ns - 1], Rm[ns - 1], Rp[ns - 1]);
            }
            let kAvg = 0, lbAvg = 0, tAvg = 0;
            if (showTop || showBot) {
                for (let s = 0; s < ns; s++) {
                    kAvg += g.oK[s];
                    lbAvg += g.oLb[s];
                    tAvg += g.oT[s];
                }
                const invNs = 1 / Math.max(1, ns);
                kAvg *= invNs; lbAvg *= invNs; tAvg *= invNs;
            }
            let nSurf = 0;
            if (showTop) { _ribSurfKeys[nSurf] = bAvg; _ribSurfIds[nSurf++] = 0; }
            if (showBot) { _ribSurfKeys[nSurf] = -bAvg; _ribSurfIds[nSurf++] = 1; }
            const windSides = !!g.arrow && !flatSlab;
            if (showL || windSides) { _ribSurfKeys[nSurf] = nAvg; _ribSurfIds[nSurf++] = 2; }
            if (showR || windSides) { _ribSurfKeys[nSurf] = -nAvg; _ribSurfIds[nSurf++] = 3; }
            if (showCapStart) { _ribSurfKeys[nSurf] = -g.oT[0]; _ribSurfIds[nSurf++] = 4; }
            if (showCapEnd) { _ribSurfKeys[nSurf] = g.oT[ns - 1]; _ribSurfIds[nSurf++] = 5; }
            for (let i = 1; i < nSurf; i++) {
                const kv = _ribSurfKeys[i], idv = _ribSurfIds[i];
                let j = i - 1;
                while (j >= 0 && _ribSurfKeys[j] > kv) {
                    _ribSurfKeys[j + 1] = _ribSurfKeys[j];
                    _ribSurfIds[j + 1] = _ribSurfIds[j];
                    j--;
                }
                _ribSurfKeys[j + 1] = kv;
                _ribSurfIds[j + 1] = idv;
            }
            for (let i = 0; i < nSurf; i++) {
                switch (_ribSurfIds[i]) {
                case 0: _ribPaintFace(g, Lp, Rp, ns, nearS, bAvg, kAvg, lbAvg, tAvg, true); break;
                case 1: _ribPaintFace(g, Lm, Rm, ns, nearS, bAvg, kAvg, lbAvg, tAvg, false); break;
                case 2: _ribPaintSide(g, Lp, Lm, ns, nearS, 1, windSides); break;
                case 3: _ribPaintSide(g, Rp, Rm, ns, nearS, -1, windSides); break;
                case 4: ctx.fillStyle = capCol; _ribQuad(Lp[0], Lm[0], Rm[0], Rp[0]); break;
                case 5: ctx.fillStyle = capCol; _ribQuad(Lp[ns - 1], Lm[ns - 1], Rm[ns - 1], Rp[ns - 1]); break;
                }
            }
        } else if (g.kind === 'ribStroke') {
            if (paintInkW) {
                ctx.strokeStyle = inkOf(g, near);
                ctx.lineWidth = inkW;
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                strokePath(g.pts);
            }
        } else if (g.kind === 'tube') {
            const lw = Math.max(1.5, g.tubeA * 2 * scale * g.pe);
            if (paintInkW) {
                const ink = inkOf(g, near);
                ctx.lineCap = 'butt';
                ctx.strokeStyle = ink;
                ctx.lineWidth = lw + outlineW;
                strokePath(g.pts);
                const r = (lw + outlineW) / 2;
                const last = g.pts.length - 1;
                if (capAt(g, g.joints[0])) blackCap(g.pts[0][0], g.pts[0][1], r, ink);
                if (capAt(g, g.joints[1])) blackCap(g.pts[last][0], g.pts[last][1], r, ink);
            }
            // INVARIANT: BUTT caps for the banded path.
            // Full note: docs/INCIDENT_HISTORIES.md#paint2d-l1407-butt-caps-for-the-banded-pat
            strokeRound(g.pts, lw, g.c, near, LOOP_DIM, g.ext);
        } else if (g.kind === 'line') {
            const pts = g.pts.map((q2) => [q2[0], q2[1]]);
            // `noInk`: a plugin's stroke is its own colour and nothing else - no
            // dark rim, and (in the occluder grids) no extra reach for one
            if ((paintInkW && !g.noInk) || g.sel) {
                const ink = g.sel ? SELECTION_INK_CSS : inkOf(g, near);
                ctx.lineCap = 'butt';
                ctx.strokeStyle = ink;
                ctx.lineWidth = g.w + (g.sel
                    ? Math.max(paintInkW, SELECTION_INK_WIDTH * 2) : paintInkW);
                strokePath(pts);
                const r = ctx.lineWidth / 2;
                // only the run's own ends can be free ends
                if (capAt(g, g.joints[0])) blackCap(g.x1, g.y1, r, ink);
                if (capAt(g, g.joints[1])) blackCap(g.x2, g.y2, r, ink);
            }
            // What reaches here is a contact - an annotation drawn over
            // the structure, which stays flat and bright because lighting
            // one makes it read as another bond - or a bond whose box could
            // not be built (a zero-length or unprojectable one), which is
            // better as a plain stroke than as nothing.
            ctx.lineCap = 'round';
            ctx.strokeStyle = g.flat
                ? `rgb(${g.c.r},${g.c.g},${g.c.b})`
                : shade(g.c, near, 1);
            ctx.lineWidth = g.w;
            strokePath(pts);
        } else if (g.kind === 'joint') {
            // The polygon a mitred junction leaves in the middle, above and
            // below. Its edges are all shared with the legs' own faces, so
            // none of them is ever a silhouette and it carries no ink of
            // its own - it is simply the top of the joint.
            const nearS = g.plugin ? Math.min(1, Math.max(0, nearOf(g.z))) : nearOf(g.z);
            // Same material as the legs it bridges, so the same rule: no
            // facing wash. A joint lies between two sticks that keep their
            // full tone, and fading only this one toward the paper as the
            // junction turns edge-on made it read as a hole between them.
            const tv = 1;
            let qv = LIGHT_AMB + LIGHT_DIFF * Math.max(0, g.nl);
            if (hiGain > 0 && g.nl > HI_KNEE) {
                qv += LIGHT_HI * hiGain * (g.nl - HI_KNEE) / (1 - HI_KNEE);
            }
            if (cel) {
                qv = quant(qv, LIGHT_AMB,
                    LIGHT_AMB + LIGHT_DIFF + LIGHT_HI * hiGain);
            }
            // ONE FLAT COLOUR, where the prim asks for it. A contact is an
            // annotation: it is drawn as a solid so that it can attach to
            // the ribbon's face and be occluded properly, but it is not
            // MADE of anything, and lighting it gives it a material and a
            // direction it should not have. Unlit, a cylinder reads as a
            // single bright tie whose outline happens to be round - which
            // is the flat stroke it replaced, with the ends trimmed to the
            // surfaces it joins.
            const body = g.unlit ? rgbCss(g.c)
                : shade(g.c, nearS, 1, tv, soft(qv));
            ctx.fillStyle = body;
            ctx.strokeStyle = body;
            ctx.lineWidth = 1;
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(g.q[0][0], g.q[0][1]);
            for (let k2 = 1; k2 < g.q.length; k2++) {
                ctx.lineTo(g.q[k2][0], g.q[k2][1]);
            }
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        } else if (g.kind === 'stickFace') {
            // ONE FACE OF A LIGAND BOND, lit the way a ribbon face is lit -
            // same shade(), same facing ramp, same response to the Shade
            // and Hilite controls - so a ligand is made of the same
            // material as the structure it sits in.
            //
            // NOTHING HERE DRAWS INK. Every line a stick carries comes from
            // the silhouette curves emitted when its box was built. In
            // particular there is no cross-section rim: that stroke is what
            // ruled a line across every stick in the previous attempt.
            if (!g.draw) continue;
            const nearS = nearOf(g.z);
            // NO FACING WASH. The ribbon fades toward the paper as it turns
            // edge-on, which is what makes a ribbon look thin and airy. A
            // stick is a solid rod, and its SIDE faces are near edge-on at
            // every angle - so that same ramp bleaches precisely the faces
            // that should read as the shaded sides, and the stick loses its
            // dark side and its depth with it. A solid keeps its full tone
            // and lets the light alone decide how dark a face is.
            const tv = 1;
            let qv = LIGHT_AMB + LIGHT_DIFF * Math.max(0, g.nl);
            if (hiGain > 0 && g.nl > HI_KNEE) {
                qv += LIGHT_HI * hiGain * (g.nl - HI_KNEE) / (1 - HI_KNEE);
            }
            if (cel) {
                qv = quant(qv, LIGHT_AMB,
                    LIGHT_AMB + LIGHT_DIFF + LIGHT_HI * hiGain);
            }
            const body = shade(g.c, nearS, 1, tv, soft(qv));
            ctx.fillStyle = body;
            // stroked in its own colour at 1px, like the base plates: two
            // abutting fills otherwise let the paper through as a hairline,
            // which on a box reads as a ruled crease
            ctx.strokeStyle = body;
            ctx.lineWidth = 1;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'butt';
            ctx.beginPath();
            ctx.moveTo(g.q[0][0], g.q[0][1]);
            for (let k2 = 1; k2 < g.q.length; k2++) ctx.lineTo(g.q[k2][0], g.q[k2][1]);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        } else { // dot
            if ((paintInkW && !g.noInk) || g.sel) {
                const ow = g.sel
                    ? Math.max(paintInkW, SELECTION_INK_WIDTH * 2) : paintInkW;
                ctx.beginPath();
                ctx.arc(g.x1, g.y1, g.r + ow / 2, 0, Math.PI * 2);
                ctx.fillStyle = g.sel ? SELECTION_INK_CSS : inkOf(g, near);
                ctx.fill();
            }
            // A lone atom is the one thing here with no axis, so it stays
            // round: a box drawn for it would take its roll from nowhere
            // and read as a die rolled onto the page.
            fillRound(g.x1, g.y1, g.r, g.c, near, 1, LIGAND_MODEL);
        }
    }
    if (anim) ctx.restore();   // end of the off-register colour layer

    if (renderer._dumpInk) {
        renderer._inkDump = prims
            .filter((g) => g.kind === 'ribStroke')
            .map((g) => ({ z: +g.z.toFixed(2), pts: g.pts.map((q) => [+q[0].toFixed(1), +q[1].toFixed(1)]) }));
    }
    if (renderer._inkDebug) {
        ctx.strokeStyle = 'rgb(255,0,0)';
        ctx.lineWidth = 0.8;
        ctx.lineCap = 'butt';
        for (const g of prims) {
            if (g.kind === 'ribStroke') strokePath(g.pts);
        }
    }

    // --- HIDDEN-LINE INK PASS (CAD-style exact vector visibility) ---
    // Ink is drawn LAST, on top of every fill, so paint order can never
    // erase or leak a line. Visibility is computed geometrically: an
    // edge segment draws iff its corner is self-visible (orientation
    // test at collection) AND no other surface covers its midpoint at a
    // clearly nearer depth. Occluders are the slab sub-quads and tube
    // capsules, indexed in a screen-space grid so each query touches a
    // handful of candidates. Pure vector: fast, and SVG-exportable.
    if (perfectInk && inkWanted && inkCurves.length) {
        const _pt = () => (typeof performance !== 'undefined' ? performance.now() : 0);
        const _ph = renderer._phase;
        if (_ph) _ph.inkStart = _pt();
        // INVARIANT: Occluder grid pitch, sized from the occluder COUNT rather than fixed.
        // Full note: docs/INCIDENT_HISTORIES.md#paint2d-l1582-occluder-grid-pitch-sized-f
        const inkMode = renderer._inkMode || 'grid';
        const useZBuf = inkMode !== 'grid';
        let CELL;
        if (typeof renderer._inkCell === 'number' && renderer._inkCell > 0) {
            CELL = renderer._inkCell;
        } else {
            let occN = 0;
            for (const g of prims) {
                if (g.kind === 'rib') {
                    const nsO = g.Lp.length;
                    occN += 4 * Math.max(0, nsO - 1)
                        + (g.capStart ? 1 : 0) + (g.capEnd ? 1 : 0);
                } else if (g.kind === 'tube') {
                    occN += Math.max(0, g.pts.length - 1);
                }
            }
            const target = renderer._inkTarget > 0 ? renderer._inkTarget : 3;
            const area = Math.max(1, displayWidth * displayHeight);
            CELL = Math.round(Math.sqrt(area * target / Math.max(1, occN)));
            CELL = Math.max(2, Math.min(24, CELL || 24));
        }
        const gw = Math.max(1, Math.ceil(displayWidth / CELL));
        const gh = Math.max(1, Math.ceil(displayHeight / CELL));
        const gridLen = gw * gh;
        let grid = null;
        if (!useZBuf) {
            grid = renderer._occGrid || (renderer._occGrid = []);
            for (let k = 0; k < gridLen; k++) {
                if (grid[k]) grid[k].length = 0;
            }
        }
        let cellGen = null;
        let curGen = 0;
        if (!useZBuf) {
            grid = renderer._occGrid || (renderer._occGrid = []);
            for (let k = 0; k < gridLen; k++) {
                if (grid[k]) grid[k].length = 0;
            }
            if (!renderer._occCellGen || renderer._occCellGen.length < gridLen) {
                renderer._occCellGen = new Int32Array(gridLen);
                renderer._occGen = 0;
            }
            cellGen = renderer._occCellGen;
            curGen = (renderer._occGen || 0) + 1;
            if (curGen >= 0x3fffffff) {
                cellGen.fill(0, 0, gridLen);
                curGen = 1;
            }
            renderer._occGen = curGen;
        }
        let soa = renderer._occSoA;
        if (!soa) {
            const cap = 4096;
            soa = renderer._occSoA = {
                cap,
                flags: new Uint8Array(cap),
                x0: new Float64Array(cap), y0: new Float64Array(cap),
                x1: new Float64Array(cap), y1: new Float64Array(cap),
                zM: new Float64Array(cap),
                p0x: new Float64Array(cap), p0y: new Float64Array(cap), p0d: new Float64Array(cap),
                p1x: new Float64Array(cap), p1y: new Float64Array(cap), p1d: new Float64Array(cap),
                p2x: new Float64Array(cap), p2y: new Float64Array(cap), p2d: new Float64Array(cap),
                p3x: new Float64Array(cap), p3y: new Float64Array(cap), p3d: new Float64Array(cap),
            };
        }
        let oCap = soa.cap;
        let oFlags = soa.flags;
        let oX0 = soa.x0, oY0 = soa.y0, oX1 = soa.x1, oY1 = soa.y1, oZM = soa.zM;
        let oP0x = soa.p0x, oP0y = soa.p0y, oP0d = soa.p0d;
        let oP1x = soa.p1x, oP1y = soa.p1y, oP1d = soa.p1d;
        let oP2x = soa.p2x, oP2y = soa.p2y, oP2d = soa.p2d;
        let oP3x = soa.p3x, oP3y = soa.p3y, oP3d = soa.p3d;
        let occUsed = 0;
        const growOcc = () => {
            const cap = oCap * 2;
            const gF = (old) => { const next = new Float64Array(cap); next.set(old); return next; };
            const nextFlags = new Uint8Array(cap); nextFlags.set(oFlags);
            oCap = soa.cap = cap;
            oFlags = soa.flags = nextFlags;
            oX0 = soa.x0 = gF(oX0); oY0 = soa.y0 = gF(oY0);
            oX1 = soa.x1 = gF(oX1); oY1 = soa.y1 = gF(oY1);
            oZM = soa.zM = gF(oZM);
            oP0x = soa.p0x = gF(oP0x); oP0y = soa.p0y = gF(oP0y); oP0d = soa.p0d = gF(oP0d);
            oP1x = soa.p1x = gF(oP1x); oP1y = soa.p1y = gF(oP1y); oP1d = soa.p1d = gF(oP1d);
            oP2x = soa.p2x = gF(oP2x); oP2y = soa.p2y = gF(oP2y); oP2d = soa.p2d = gF(oP2d);
            oP3x = soa.p3x = gF(oP3x); oP3y = soa.p3y = gF(oP3y); oP3d = soa.p3d = gF(oP3d);
        };

        // ---- depth buffer ------------------------------------------------
        // Stores the DEPTH ATTRIBUTE d (= pe under perspective, z under
        // ortho) of the nearest occluder at each pixel. d is what
        // interpolates linearly across a projected triangle - raw z does
        // not - which is the same projective invariant the analytic path
        // relies on, so both backends compare depths in identical terms.
        // Larger d is nearer. EMPTY marks "no occluder here".
        const SS = renderer._inkSS > 0 ? renderer._inkSS : 1;
        // Bias multiplier. The half-pixel minimum (k=1) is the theoretical floor
        // for "never self-occlude", but measured against the analytic path a
        // larger margin is strictly better on BOTH axes - fidelity and
        // flicker - because the query point is not the only thing sampled
        // coarsely: neighbouring surfaces land in the same pixel. Swept
        // k = 0,1,2,4,8 on three structures; both metrics improve to k=4 and
        // flatten after it.
        const BIAS_K = renderer._inkBias > 0 ? renderer._inkBias : 4;
        const ZW = Math.max(1, Math.ceil(displayWidth * SS));
        const ZH = Math.max(1, Math.ceil(displayHeight * SS));
        const EMPTY = -Infinity;
        let zbuf = null;
        if (useZBuf) {
            if (!renderer._zbuf || renderer._zbuf.length < ZW * ZH) {
                renderer._zbuf = new Float32Array(ZW * ZH);
            }
            zbuf = renderer._zbuf;
            zbuf.fill(EMPTY, 0, ZW * ZH);
        }
        // Rasterise one triangle, keeping the nearest d per pixel. Standard
        // edge-function scan over the bounding box; the triangles here are
        // small (a slab sub-quad is a few pixels across), so the bbox is a
        // tight bound and there is no benefit to anything cleverer.
        const rasterTri = (p0, p1, p2) => {
            const x0 = p0[0] * SS; const y0 = p0[1] * SS;
            const x1 = p1[0] * SS; const y1 = p1[1] * SS;
            const x2 = p2[0] * SS; const y2 = p2[1] * SS;
            let area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
            if (area > -1e-9 && area < 1e-9) return;
            // orient consistently so the inside test is one sign
            let a0 = p0; let a1 = p1; let a2 = p2;
            if (area < 0) { a1 = p2; a2 = p1; area = -area; }
            const bx0 = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5));
            const bx1 = Math.min(ZW - 1, Math.floor(Math.max(x0, x1, x2) - 0.5));
            const by0 = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5));
            const by1 = Math.min(ZH - 1, Math.floor(Math.max(y0, y1, y2) - 0.5));
            if (bx1 < bx0 || by1 < by0) return;
            const ax = a0[0] * SS; const ay = a0[1] * SS;
            const bxx = a1[0] * SS; const byy = a1[1] * SS;
            const cxx = a2[0] * SS; const cyy = a2[1] * SS;
            const da = persp ? a0[3] : a0[2];
            const db = persp ? a1[3] : a1[2];
            const dc = persp ? a2[3] : a2[2];
            const inv = 1 / area;
            // SLOPE-SCALED BIAS. The analytic path evaluates an occluder's
            // depth exactly AT the query point; a depth buffer can only
            // store it at the pixel CENTRE. On a slanted surface those
            // differ by up to half a pixel of depth gradient, which is
            // enough for an edge to be occluded by its OWN surface - and
            // the result was outlines dropping out all over the ribbon.
            // d is linear in screen space, so the minimum over a pixel is
            // exactly d(centre) - (|dd/dx| + |dd/dy|)/2. Store that: a
            // surface then never hides a point lying on itself, and still
            // hides anything genuinely behind it.
            const gx = ((db - da) * (cyy - ay) - (dc - da) * (byy - ay)) * inv;
            const gy = ((dc - da) * (bxx - ax) - (db - da) * (cxx - ax)) * inv;
            const bias = (Math.abs(gx) + Math.abs(gy)) * 0.5 * BIAS_K;
            for (let py = by0; py <= by1; py++) {
                const sy = py + 0.5;
                const row = py * ZW;
                for (let px = bx0; px <= bx1; px++) {
                    const sx = px + 0.5;
                    const w0 = (bxx - ax) * (sy - ay) - (sx - ax) * (byy - ay);
                    if (w0 < 0) continue;
                    const w1 = (cxx - bxx) * (sy - byy) - (sx - bxx) * (cyy - byy);
                    if (w1 < 0) continue;
                    const w2 = (ax - cxx) * (sy - cyy) - (sx - cxx) * (ay - cyy);
                    if (w2 < 0) continue;
                    // barycentric: w1 weights a0, w2 weights a1, w0 weights a2
                    const d = (w1 * da + w2 * db + w0 * dc) * inv - bias;
                    const k = row + px;
                    if (d > zbuf[k]) zbuf[k] = d;
                }
            }
        };
        // Capsule (round-capped thick segment), rasterised directly over its
        // bounding box with the same point-to-segment distance test the
        // analytic path used - so a tube occludes identically under both
        // backends, round joints included.
        const rasterCapsule = (aIn, bIn, rIn) => {
            const a = [aIn[0] * SS, aIn[1] * SS, aIn[2], aIn[3]];
            const b = [bIn[0] * SS, bIn[1] * SS, bIn[2], bIn[3]];
            const rr = rIn * SS;
            const bx0 = Math.max(0, Math.ceil(Math.min(a[0], b[0]) - rr - 0.5));
            const bx1 = Math.min(ZW - 1, Math.floor(Math.max(a[0], b[0]) + rr - 0.5));
            const by0 = Math.max(0, Math.ceil(Math.min(a[1], b[1]) - rr - 0.5));
            const by1 = Math.min(ZH - 1, Math.floor(Math.max(a[1], b[1]) + rr - 0.5));
            if (bx1 < bx0 || by1 < by0) return;
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const L2 = dx * dx + dy * dy;
            const invL2 = L2 > 1e-9 ? 1 / L2 : 0;
            const da = persp ? a[3] : a[2];
            const db = persp ? b[3] : b[2];
            const rr2 = rr * rr;
            // same half-pixel slope bias as rasterTri; depth varies only
            // along the segment, so the gradient is (db-da)/|segment|
            const segLen = Math.sqrt(L2);
            const bias = segLen > 1e-6
                ? Math.abs(db - da) / segLen * 0.7071 * BIAS_K : 0;
            for (let py = by0; py <= by1; py++) {
                const sy = py + 0.5;
                const row = py * ZW;
                for (let px = bx0; px <= bx1; px++) {
                    const sx = px + 0.5;
                    let t = ((sx - a[0]) * dx + (sy - a[1]) * dy) * invL2;
                    if (t < 0) t = 0; else if (t > 1) t = 1;
                    const ex = a[0] + t * dx - sx;
                    const ey = a[1] + t * dy - sy;
                    if (ex * ex + ey * ey >= rr2) continue;
                    const d = da + t * (db - da) - bias;
                    const k = row + px;
                    if (d > zbuf[k]) zbuf[k] = d;
                }
            }
        };
        const invCell = 1 / CELL;
        const addToGrid = (id, x0, y0, x1, y1) => {
            const c0 = Math.max(0, Math.floor(x0 * invCell));
            const r0 = Math.max(0, Math.floor(y0 * invCell));
            const c1 = Math.min(gw - 1, Math.floor(x1 * invCell));
            const r1 = Math.min(gh - 1, Math.floor(y1 * invCell));
            for (let r = r0; r <= r1; r++) {
                const rowOff = r * gw;
                for (let c = c0; c <= c1; c++) {
                    const k = rowOff + c;
                    (grid[k] || (grid[k] = [])).push(id);
                }
            }
        };
        // Occluders carry their bbox and max depth so a query can
        // reject almost every candidate with one comparison.
        const addQuad4 = (q0, q1, q2, q3) => {
            if (useZBuf) {
                rasterTri(q0, q1, q2);
                if (q3 !== q0) rasterTri(q0, q2, q3);
                return;
            }
            const q0x = q0[0]; const q0y = q0[1]; const q0z = q0[2];
            const q1x = q1[0]; const q1y = q1[1]; const q1z = q1[2];
            const q2x = q2[0]; const q2y = q2[1]; const q2z = q2[2];
            let x0 = q0x < q1x ? q0x : q1x; if (q2x < x0) x0 = q2x;
            let x1 = q0x > q1x ? q0x : q1x; if (q2x > x1) x1 = q2x;
            let y0 = q0y < q1y ? q0y : q1y; if (q2y < y0) y0 = q2y;
            let y1 = q0y > q1y ? q0y : q1y; if (q2y > y1) y1 = q2y;
            let zM = q0z > q1z ? q0z : q1z; if (q2z > zM) zM = q2z;
            const hasTri2 = q3 !== q0;
            if (hasTri2) {
                const q3x = q3[0]; const q3y = q3[1]; const q3z = q3[2];
                if (q3x < x0) x0 = q3x; else if (q3x > x1) x1 = q3x;
                if (q3y < y0) y0 = q3y; else if (q3y > y1) y1 = q3y;
                if (q3z > zM) zM = q3z;
            }
            if (occUsed >= oCap) growOcc();
            const id = occUsed++;
            oFlags[id] = hasTri2 ? 2 : 0;
            oX0[id] = x0; oY0[id] = y0; oX1[id] = x1; oY1[id] = y1; oZM[id] = zM;
            oP0x[id] = q0x; oP0y[id] = q0y; oP0d[id] = persp ? q0[3] : q0z;
            oP1x[id] = q1x; oP1y[id] = q1y; oP1d[id] = persp ? q1[3] : q1z;
            oP2x[id] = q2x; oP2y[id] = q2y; oP2d[id] = persp ? q2[3] : q2z;
            if (hasTri2) {
                oP3x[id] = q3[0]; oP3y[id] = q3[1]; oP3d[id] = persp ? q3[3] : q3[2];
            }
            addToGrid(id, x0, y0, x1, y1);
        };
        const addQuad = (q) => {
            if (q.length === 4) {
                addQuad4(q[0], q[1], q[2], q[3]);
                return;
            }
            for (let k2 = 1; k2 + 1 < q.length; k2++) {
                addQuad4(q[0], q[k2], q[k2 + 1], q[0]);
            }
        };
        // One round-capped thick segment, into whichever backend is active.
        const addCapsule = (a, b, rr) => {
            if (rr <= 0.5) return;
            if (useZBuf) { rasterCapsule(a, b, rr); return; }
            const ax = a[0], ay = a[1], az = a[2];
            const bx = b[0], by = b[1], bz = b[2];
            const x0 = (ax < bx ? ax : bx) - rr;
            const y0 = (ay < by ? ay : by) - rr;
            const x1 = (ax > bx ? ax : bx) + rr;
            const y1 = (ay > by ? ay : by) + rr;
            if (occUsed >= oCap) growOcc();
            const id = occUsed++;
            oFlags[id] = 1;
            oX0[id] = x0; oY0[id] = y0; oX1[id] = x1; oY1[id] = y1;
            oZM[id] = az > bz ? az : bz;
            oP0x[id] = ax; oP0y[id] = ay; oP0d[id] = persp ? a[3] : az;
            oP1x[id] = bx; oP1y[id] = by; oP1d[id] = persp ? b[3] : bz;
            oP2x[id] = rr * rr;
            addToGrid(id, x0, y0, x1, y1);
        };
        const addOccStrip = (A, B, nsO) => {
            for (let s = 0; s + 1 < nsO; s++) {
                addQuad4(A[s], A[s + 1], B[s + 1], B[s]);
            }
        };
        for (const g of prims) {
            // Only what the drawing has REACHED can hide anything - ink
            // already on the paper must not be erased by a ribbon that has
            // not been drawn yet, or finished strokes wink out as the
            // drawing advances past them. Sketched geometry counts as well
            // as painted: while the pencil is still working there is no
            // colour anywhere, and an empty occluder set would let it draw
            // every hidden line on the far side of the form.
            const reached = Math.max(animWash > 0 ? animWash : -1, sketchMax);
            if (anim && chainU(g) > reached) continue;
            if (g.kind === 'rib') {
                const nsO = g.Lp.length;
                let allFlat = true;
                for (let s = 0; s < nsO; s++) {
                    const lp = g.Lp[s], lm = g.Lm[s], rp = g.Rp[s], rm = g.Rm[s];
                    if (lp[0] !== lm[0] || lp[1] !== lm[1] || lp[2] !== lm[2]
                        || rp[0] !== rm[0] || rp[1] !== rm[1] || rp[2] !== rm[2]) {
                        allFlat = false;
                        break;
                    }
                }
                if (!allFlat) {
                    if (g.capStart) {
                        addQuad4(g.Lp[0], g.Lm[0], g.Rm[0], g.Rp[0]);
                    }
                    if (g.capEnd) {
                        addQuad4(g.Lp[nsO - 1], g.Lm[nsO - 1],
                            g.Rm[nsO - 1], g.Rp[nsO - 1]);
                    }
                }
                addOccStrip(g.Lp, g.Rp, nsO);
                if (!allFlat) {
                    addOccStrip(g.Lm, g.Rm, nsO);
                    addOccStrip(g.Lp, g.Lm, nsO);
                    addOccStrip(g.Rp, g.Rm, nsO);
                }
            } else if (g.kind === 'tube') {
                // slightly shrunk so tangential contact at junctions
                // does not eat the ribbon's edge
                const rr = (Math.max(1.5, g.tubeA * 2 * scale * g.pe)
                    + outlineW) / 2 - 1;
                for (let j = 0; j + 1 < g.pts.length; j++) {
                    addCapsule(g.pts[j], g.pts[j + 1], rr);
                }
            } else if (g.kind === 'line' && g.pts) {
                // GENERIC SEGMENTS OCCLUDE: ligand bonds, explicit bonds,
                // cyclic closures and contacts. They are painted as opaque
                // strokes (width w, plus their own outline), but were never
                // in the occluder set, so a backbone outline - inked last,
                // on top of every fill, and tested only against what this
                // grid holds - drew straight over any ligand standing in
                // front of it. Same omission the base plates had.
                //
                // Contacts are included: nothing here is dashed, so a
                // contact line covers what is behind it exactly like any
                // other stroke. Radius matches the painted extent (stroke +
                // outline), shrunk by 1 like tubes so a bond touching the
                // ribbon does not eat the ribbon's own edge.
                for (let k2 = 0; k2 + 1 < g.pts.length; k2++) {
                    addCapsule(g.pts[k2], g.pts[k2 + 1],
                        (g.w + (g.noInk ? 0 : outlineW)) / 2 - 1);
                }
            } else if (g.kind === 'joint') {
                for (let k2 = 1; k2 + 1 < g.q.length; k2++) {
                    addQuad4(g.q[0], g.q[k2], g.q[k2 + 1], g.q[0]);
                }
            } else if (g.kind === 'stickFace') {
                // every face, turned away or not: a box's back faces and
                // its caps at a shared atom are what hide the neighbouring
                // box's buried edges
                addQuad(g.q);
            } else if (g.kind === 'dot' && g.pA) {
                // lone-position dot: a capsule of zero length is a disc
                addCapsule(g.pA, g.pA, g.r + (g.noInk ? 0 : outlineW / 2) - 1);
            }
        }
        // Cells are sorted lazily on their first hiddenGrid query using an
        // inlined descending sort by oZM[id] (zero comparator closure).
        if (_ph) _ph.inkGrid = _pt();
        const sortStack = [];
        const sortCellDesc = (cell, len) => {
            if (len <= 24) {
                for (let i = 1; i < len; i++) {
                    const cur = cell[i];
                    const curZ = oZM[cur];
                    let j = i - 1;
                    while (j >= 0 && oZM[cell[j]] < curZ) {
                        cell[j + 1] = cell[j];
                        j--;
                    }
                    cell[j + 1] = cur;
                }
                return;
            }
            sortStack.length = 0;
            sortStack.push(0, len - 1);
            while (sortStack.length > 0) {
                const hi = sortStack.pop();
                const lo = sortStack.pop();
                if (hi - lo <= 20) {
                    for (let i = lo + 1; i <= hi; i++) {
                        const cur = cell[i];
                        const curZ = oZM[cur];
                        let j = i - 1;
                        while (j >= lo && oZM[cell[j]] < curZ) {
                            cell[j + 1] = cell[j];
                            j--;
                        }
                        cell[j + 1] = cur;
                    }
                    continue;
                }
                const mid = (lo + hi) >> 1;
                const piv = oZM[cell[mid]];
                let i = lo, j = hi;
                while (i <= j) {
                    while (oZM[cell[i]] > piv) i++;
                    while (oZM[cell[j]] < piv) j--;
                    if (i <= j) {
                        const tmp = cell[i]; cell[i] = cell[j]; cell[j] = tmp;
                        i++; j--;
                    }
                }
                if (lo < j) { sortStack.push(lo, j); }
                if (i < hi) { sortStack.push(i, hi); }
            }
        };
        if (_ph) {
            _ph.inkSorted = _pt();
            let cells = 0; let occs = 0;
            if (grid) {
                for (let k = 0; k < gridLen; k++) {
                    if (grid[k] && grid[k].length) { cells++; occs += grid[k].length; }
                }
            }
            _ph.inkCell = CELL; _ph.inkCells = cells; _ph.inkOccRefs = occs;
            _ph.inkQueries = 0;
        }
        const EPS_OCC = 0.15;
        const dAt = (pt) => (persp ? pt[3] : pt[2]);
        const zOf = (D) => (persp ? fl - fl / D : D);
        let _nq = 0; let _nscan = 0;
        const hiddenGrid = (x, y, z, gs) => {
            _nq++;
            const c = Math.floor(x * invCell);
            const r = Math.floor(y * invCell);
            if (c < 0 || r < 0 || c >= gw || r >= gh) return false;
            const cellIdx = r * gw + c;
            const list = grid[cellIdx];
            if (!list) return false;
            const nList = list.length;
            if (!nList) return false;
            if (nList > 1 && cellGen[cellIdx] !== curGen) {
                cellGen[cellIdx] = curGen;
                sortCellDesc(list, nList);
            }
            const zCut = z + EPS_OCC;
            for (let i = 0; i < nList; i++) {
                const id = list[i];
                if (oZM[id] <= zCut) break; // sorted: nothing nearer remains
                _nscan++;
                if (x < oX0[id] || x > oX1[id] || y < oY0[id] || y > oY1[id]) continue;
                const flg = oFlags[id];
                if ((flg & 1) === 0) {
                    const p0x = oP0x[id], p0y = oP0y[id], p0d = oP0d[id];
                    const p1x = oP1x[id], p1y = oP1y[id], p1d = oP1d[id];
                    const p2x = oP2x[id], p2y = oP2y[id], p2d = oP2d[id];
                    let dy12 = p1y - p2y;
                    let dx21 = p2x - p1x;
                    let d = dy12 * (p0x - p2x) + dx21 * (p0y - p2y);
                    if (d <= -1e-9 || d >= 1e-9) {
                        const dx = x - p2x;
                        const dy = y - p2y;
                        const invD = 1 / d;
                        const w0 = (dy12 * dx + dx21 * dy) * invD;
                        if (w0 >= 0 && w0 <= 1) {
                            const w1 = ((p2y - p0y) * dx + (p0x - p2x) * dy) * invD;
                            if (w1 >= 0 && w0 + w1 <= 1) {
                                const w2 = 1 - w0 - w1;
                                const zo = persp
                                    ? fl - fl / (w0 * p0d + w1 * p1d + w2 * p2d)
                                    : w0 * p0d + w1 * p1d + w2 * p2d;
                                if (zo > zCut) return true;
                            }
                        }
                    }
                    if ((flg & 2) !== 0) {
                        const p3x = oP3x[id], p3y = oP3y[id], p3d = oP3d[id];
                        dy12 = p2y - p3y;
                        dx21 = p3x - p2x;
                        d = dy12 * (p0x - p3x) + dx21 * (p0y - p3y);
                        if (d <= -1e-9 || d >= 1e-9) {
                            const dx = x - p3x;
                            const dy = y - p3y;
                            const invD = 1 / d;
                            const w0 = (dy12 * dx + dx21 * dy) * invD;
                            if (w0 >= 0 && w0 <= 1) {
                                const w1 = ((p3y - p0y) * dx + (p0x - p3x) * dy) * invD;
                                if (w1 >= 0 && w0 + w1 <= 1) {
                                    const w2 = 1 - w0 - w1;
                                    const zo = persp
                                        ? fl - fl / (w0 * p0d + w1 * p2d + w2 * p3d)
                                        : w0 * p0d + w1 * p2d + w2 * p3d;
                                    if (zo > zCut) return true;
                                }
                            }
                        }
                    }
                } else {
                    const ax = oP0x[id], ay = oP0y[id];
                    const dx = oP1x[id] - ax;
                    const dy = oP1y[id] - ay;
                    const L2 = dx * dx + dy * dy;
                    let t = L2 > 1e-9
                        ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
                    if (t < 0) t = 0;
                    else if (t > 1) t = 1;
                    const ex = ax + t * dx - x;
                    const ey = ay + t * dy - y;
                    if (ex * ex + ey * ey < oP2x[id]) {
                        const dd = oP0d[id] + t * (oP1d[id] - oP0d[id]);
                        const zo = persp ? fl - fl / dd : dd;
                        if (zo > zCut) return true;
                    }
                }
            }
            return false;
        };
        // Depth-buffer query: one lookup. Samples the pixel CONTAINING the
        // query point rather than filtering, because the points tested are
        // on silhouette edges - a filtered sample would mix in the
        // background on one side and bias every silhouette toward hidden.
        // The EPS_OCC margin does the rest: an edge lies on its own surface,
        // which wrote that pixel at the same depth, so a surface only hides
        // it by standing clearly in front.
        const hiddenZPoint = (xIn, yIn, z) => {
            _nq++;
            const x = xIn * SS;
            const y = yIn * SS;
            const px = x | 0;
            const py = y | 0;
            if (px < 0 || py < 0 || px >= ZW || py >= ZH) return false;
            const d = zbuf[py * ZW + px];
            if (d === EMPTY) return false;
            return zOf(d) > z + EPS_OCC;
        };
        // BILINEAR depth sample. Nearest-pixel sampling makes the stored
        // depth a STEP function of position, so as the view turns an edge
        // crosses a pixel boundary and its visibility flips - measured at
        // 2.5-4.7x the segment churn of the analytic path, which is the
        // outline flicker you see while dragging. Interpolating makes
        // depth continuous in x and y, so the decision moves smoothly with
        // the geometry instead of snapping.
        //
        // Empty samples (background) are DROPPED and the weights
        // renormalised rather than treated as infinitely far: letting a
        // background sample into the average would drag the interpolated
        // depth behind the query point near every silhouette and turn
        // hidden lines back on.
        const hiddenZBilinear = (xIn, yIn, z) => {
            _nq++;
            const fx = xIn * SS - 0.5;
            const fy = yIn * SS - 0.5;
            let x0 = Math.floor(fx);
            let y0 = Math.floor(fy);
            const tx = fx - x0;
            const ty = fy - y0;
            let acc = 0;
            let wsum = 0;
            for (let j = 0; j < 2; j++) {
                const yy = y0 + j;
                if (yy < 0 || yy >= ZH) continue;
                const wy = j ? ty : 1 - ty;
                if (wy <= 0) continue;
                const row = yy * ZW;
                for (let i = 0; i < 2; i++) {
                    const xx = x0 + i;
                    if (xx < 0 || xx >= ZW) continue;
                    const w = wy * (i ? tx : 1 - tx);
                    if (w <= 0) continue;
                    const d = zbuf[row + xx];
                    if (d === EMPTY) continue;
                    acc += w * d;
                    wsum += w;
                }
            }
            if (wsum <= 0) return false;
            return zOf(acc / wsum) > z + EPS_OCC;
        };
        const hiddenZ = renderer._inkSample === 'point'
            ? hiddenZPoint : hiddenZBilinear;
        const hidden = useZBuf ? hiddenZ : hiddenGrid;
        ctx.lineWidth = inkW;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // One batched path per ink colour. With tint 0 every curve inks
        // black and this collapses to the single path it always was;
        // with a tint the curves group by element colour instead.
        // Grouped by FADED colour: each curve's depth (mean z, the same
        // scale the fills use) picks one of 12 fade levels, so background
        // outlines pale with their fills instead of floating full-black
        // over ghost geometry. 12 levels keeps stroke batching coarse.
        const clipInk = !!(renderer.clipSlabOn && renderer.clipSlabOn());
        const bbHideInk = renderer.backboneHiddenSet
            ? renderer.backboneHiddenSet() : null;
        const inkGroups = new Map();
        const selKey = '\u0000sel';   // cannot collide with a colour string
        const sketchKey = '\u0000sketch';
        for (const cv of inkCurves) {
            // ...and the outline of a backbone the user hid, which is
            // collected nowhere near the prim list above
            if (bbHideInk && cv.bb
                && bbHideInk.has(Math.round(cv.gs0
                    + (typeof cv.gsStep === 'number' ? cv.gsStep : 0)
                        * ((cv.pts ? cv.pts.length : 1) - 1) / 2))) continue;
            // Selected curves batch under one key and skip the depth fade -
            // an indicator that pales into the background is not doing its
            // job. Unselected curves are dropped entirely when the style
            // has no outline, so turning the outline off still leaves the
            // selection visible and nothing else.
            let key;
            if (cv.sel) {
                key = selKey;
            } else if (!outlineW) {
                // No ink in this style - but the pencil still traces these
                // curves, so they are kept under a key that collects their
                // visibility and strokes nothing.
                if (!sketching) continue;
                key = sketchKey;
            } else {
                let zSum = 0;
                for (const q2 of cv.pts) zSum += q2[2];
                const nearQ = Math.round(nearOf(zSum / cv.pts.length) * 11) / 11;
                key = inkColor(cv.c, inkTint, nearQ);
            }
            let arr = inkGroups.get(key);
            if (!arr) { arr = []; inkGroups.set(key, arr); }
            arr.push(cv);
        }
        let _strokeMs = 0;
        // NO INK WHILE A DRAWING IS UP. The look is watercolour over
        // pencil, and a dark outline is neither. The pass still runs: the
        // pencil's lines are collected from its visibility decisions, which
        // is the whole reason the two layers agree about what is visible.
        //
        // The selection indicator is exempt - it is an indicator, not ink,
        // and has to stay legible whatever the drawing is doing.
        let _midsScratch = new Uint8Array(256);
        for (const [inkCss, group] of inkGroups) {
        const isSel = inkCss === selKey;
        // Collected for the pencil only: this group exists because the
        // style has no ink at all, so nothing is stroked from it.
        const sketchOnly = inkCss === sketchKey;
        ctx.strokeStyle = isSel ? SELECTION_INK_CSS : inkCss;
        ctx.lineWidth = isSel ? SELECTION_INK_WIDTH : inkW;
        ctx.beginPath();
        for (const cv of group) {
            const pts = cv.pts;
            const vis = cv.vis;
            // sample every station once, plus each segment's midpoint;
            // a segment draws only if ALL THREE samples are visible -
            // half-hidden segments vanish rather than poke through
            // TRANSITION-REFINED sampling: midpoint-test every visible
            // segment, then endpoint-test ONLY the segments at
            // visibility boundaries (run ends, or a hidden neighbour).
            // Interior segments of a fully visible run never needed
            // their endpoint tests - both neighbours share them and
            // agree - so this makes the SAME decisions as the uniform
            // 3-sample rule wherever the outcome can differ, for about
            // a third of the queries.
            const nSeg = vis.length;
            if (_midsScratch.length < nSeg) {
                _midsScratch = new Uint8Array(Math.max(nSeg, _midsScratch.length * 2));
            }
            const mids = _midsScratch;
            for (let s = 0; s < nSeg; s++) {
                if (!vis[s]) {
                    mids[s] = 0;
                    continue;
                }
                const mx = (pts[s][0] + pts[s + 1][0]) * 0.5;
                const my = (pts[s][1] + pts[s + 1][1]) * 0.5;
                // z at the SCREEN midpoint: pe interpolates linearly
                // there, raw z does not (perspective)
                const mz = zOf((dAt(pts[s]) + dAt(pts[s + 1])) * 0.5);
                mids[s] = hidden(mx, my, mz,
                    cv.gs0 + (s + 0.5) * cv.gsStep) ? 1 : 0;
            }
            const okAt = (s) => vis[s] && !mids[s];
            const mIn = 4 + outlineW;
            const onCanvas = (s) => {
                const ax = pts[s][0]; const ay = pts[s][1];
                const bx = pts[s + 1][0]; const by = pts[s + 1][1];
                return !((ax < -mIn && bx < -mIn)
                    || (ax > displayWidth + mIn && bx > displayWidth + mIn)
                    || (ay < -mIn && by < -mIn)
                    || (ay > displayHeight + mIn && by > displayHeight + mIn));
            };
            const inSlab = (s) => !clipInk
                || renderer.clipAccepts((pts[s][2] + pts[s + 1][2]) / 2);
            let open = false;
            for (let s = 0; s < nSeg; s++) {
                let visible = okAt(s) && onCanvas(s) && inSlab(s);
                if (visible && (s === 0 || !okAt(s - 1)
                    || s + 1 >= nSeg || !okAt(s + 1))) {
                    if (hidden(pts[s][0], pts[s][1], pts[s][2],
                        cv.gs0 + s * cv.gsStep)
                        || hidden(pts[s + 1][0], pts[s + 1][1],
                            pts[s + 1][2],
                            cv.gs0 + (s + 1) * cv.gsStep)) visible = false;
                }
                // clamped for the same reason chainU is: a closure curve
                // runs past the end of the chain
                const uSeg = anim
                    ? Math.min(1, (cv.gs0 + (s + 0.5) * cv.gsStep)
                        / Math.max(1, n - 1))
                    : 0;
                // THE PENCIL TRACES THE INK. An artist does not sketch the
                // creases inside a form or the edges hidden behind it -
                // they draw the outline they can see and then work into it.
                // Collecting here, from the same `visible`, is what
                // guarantees that: the two layers cannot disagree, because
                // there is only one decision.
                if (visible && sketching && uSeg <= sketchMax) {
                    sketchSegs.push(pts[s][0], pts[s][1],
                        pts[s + 1][0], pts[s + 1][1], uSeg, cv.id || 0, s);
                }
                const draw = visible && !sketchOnly;
                // Optional visibility trace: one bit per ink segment, in a
                // deterministic order, so a test can measure how many
                // segments FLIP between two nearly identical views. That is
                // the direct measure of outline flicker - a pixel diff is
                // dominated by the geometry's own motion and cannot see it.
                if (renderer._inkTrace) renderer._inkTrace.push(draw ? 1 : 0);
                if (draw) {
                    if (!open) {
                        ctx.moveTo(pts[s][0], pts[s][1]);
                        open = true;
                    }
                    ctx.lineTo(pts[s + 1][0], pts[s + 1][1]);
                } else {
                    open = false;
                }
            }
        }
        const _s0 = _ph ? _pt() : 0;
        if (!sketchOnly && (!anim || isSel)) ctx.stroke();
        if (_ph) _strokeMs += _pt() - _s0;
        }

        // --- THE PENCIL --------------------------------------------------
        // One continuous line, drawn on exactly the edges the ink pass just
        // decided are visible - an artist draws neither the creases inside
        // a form nor the edges behind it.
        //
        // Full strength ahead of the wash, and SKETCH_UNDER of it behind:
        // paint dulls the graphite under it but does not remove it, and an
        // illustrator only rubs the pencil out at the end, once the ink is
        // down. That final erase is the ERASE window in animateDrawing.
        //
        // Drawn after the ink, which is both where its visibility comes
        // from and where it belongs: under-drawing shows THROUGH a
        // transparent wash, so painting it over the colour is what it
        // looks like from the front.
        if (sketching && sketchSegs.length) {
            ctx.save();
            ctx.strokeStyle = SKETCH_CSS;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.lineWidth = SKETCH_PX * pxScale;
            const wet = anim.wash;
            for (let band = 0; band <= SKETCH_BANDS; band++) {
                // band 0 is everything the brush has already passed; the
                // rest step up across SKETCH_ERASE_U to full strength.
                const lo = (band === 0) ? -Infinity
                    : wet + ((band - 1) / SKETCH_BANDS) * SKETCH_ERASE_U;
                const hi = (band === SKETCH_BANDS) ? Infinity
                    : wet + (band / SKETCH_BANDS) * SKETCH_ERASE_U;
                ctx.globalAlpha = SKETCH_ALPHA
                    * (SKETCH_UNDER + (1 - SKETCH_UNDER) * band / SKETCH_BANDS);
                ctx.beginPath();
                let prevId = -1;
                let prevS = -99;
                for (let k = 0; k < sketchSegs.length; k += 7) {
                    const u = sketchSegs[k + 4];
                    if (u < lo || u >= hi) { prevId = -1; continue; }
                    const id = sketchSegs[k + 5];
                    const st = sketchSegs[k + 6];
                    const amp = SKETCH_WOBBLE_PX * pxScale;
                    const jx = (x, kk) => x + amp * wobble(kk, id);
                    const jy = (y, kk) => y + amp * wobble(id, kk);
                    if (id !== prevId || st !== prevS + 1) {
                        ctx.moveTo(jx(sketchSegs[k], st),
                            jy(sketchSegs[k + 1], st));
                    }
                    ctx.lineTo(jx(sketchSegs[k + 2], st + 1),
                        jy(sketchSegs[k + 3], st + 1));
                    prevId = id;
                    prevS = st;
                }
                ctx.stroke();
            }
            ctx.restore();
        }
        if (_ph) {
            _ph.inkStroke = _strokeMs;
            _ph.inkQueries = _nq;
            _ph.inkScans = _nscan;
            _ph.inkEnd = _pt();
        }
    }

    // INVARIANT: One composite pass over the finished frame, not a change to how any surface is painted.
    // Full note: docs/INCIDENT_HISTORIES.md#paint2d-l2343-one-composite-pass-over-the
    const _pencilT0 = (renderer._phase && typeof performance !== 'undefined')
        ? performance.now() : 0;
    // SVG EXPORT: hand the amount to the serializer, which expresses the
    // same effect with an feTurbulence filter. The canvas compositing below
    // needs a real canvas and is skipped for this context.
    if (pencilWanted > 0.001 && ctx.getSerializedSvg) {
        ctx.pencilAmount = PENCIL_STRENGTH * pencilWanted;
    }
    if (realCtx && offCv) {
        const dw = offCv.width;
        const dh = offCv.height;
        let tile = paperTile(renderer);
        let gc = renderer._pencilGrain;
        if (tile) {
            if (!gc) {
                gc = document.createElement('canvas');
                renderer._pencilGrain = gc;
            }
            if (gc.width !== dw || gc.height !== dh) {
                gc.width = dw;
                gc.height = dh;
            }
            const g2 = gc.getContext('2d');
            const oc = offCv.getContext('2d');
            if (g2 && oc) {
                // grain sheet, then keep it only where the structure is
                g2.setTransform(1, 0, 0, 1, 0, 0);
                g2.globalCompositeOperation = 'source-over';
                g2.globalAlpha = 1;
                g2.clearRect(0, 0, dw, dh);
                let pat = renderer._pencilPat;
                if (!pat || renderer._pencilPatTile !== tile
                    || renderer._pencilPatW !== dw || renderer._pencilPatH !== dh) {
                    pat = g2.createPattern(tile, 'repeat');
                    if (pat) {
                        // INVARIANT: THE GRAIN DOES NOT ZOOM. The paper is the MEDIUM, not part of the subject: a drawing is made on one sheet at one tooth, and...
                        // Full note: docs/INCIDENT_HISTORIES.md#paint2d-l2396-the-grain-does-not-zoom-the
                        const zoomK = GRAIN_SCALE;
                        if (pat.setTransform && typeof DOMMatrix !== 'undefined') {
                            try {
                                const cx = dw / 2;
                                const cy = dh / 2;
                                pat.setTransform(new DOMMatrix([
                                    zoomK, 0, 0, zoomK,
                                    cx - zoomK * cx, cy - zoomK * cy,
                                ]));
                            } catch (err) { /* unscaled grain is still fine */ }
                        }
                        renderer._pencilPat = pat;
                        renderer._pencilPatTile = tile;
                        renderer._pencilPatW = dw;
                        renderer._pencilPatH = dh;
                    }
                }
                if (pat) {
                    g2.fillStyle = pat;
                    g2.fillRect(0, 0, dw, dh);
                    g2.globalCompositeOperation = 'destination-in';
                    g2.drawImage(offCv, 0, 0);
                    // multiply it onto the structure; transparent grain
                    // outside the structure is a no-op, so paper is safe
                    oc.setTransform(1, 0, 0, 1, 0, 0);
                    oc.globalCompositeOperation = 'multiply';
                    oc.globalAlpha = PENCIL_STRENGTH * pencilWanted;
                    oc.drawImage(gc, 0, 0);
                    oc.globalAlpha = 1;
                    oc.globalCompositeOperation = 'source-over';
                }
            }
        }
        // blit the finished structure onto the real canvas
        const prevT = realCtx.getTransform ? realCtx.getTransform() : null;
        realCtx.setTransform(1, 0, 0, 1, 0, 0);
        realCtx.drawImage(offCv, 0, 0);
        if (prevT) realCtx.setTransform(prevT.a, prevT.b, prevT.c, prevT.d, prevT.e, prevT.f);
        ctx = realCtx;
    }
    if (renderer._phase && typeof performance !== 'undefined') {
        renderer._phase.pencilMs = performance.now() - _pencilT0;
    }

    // --- populate the screen-position SoA arrays so the sequence viewer's
    //     hover/highlight machinery keeps working in cartoon mode ---
    if (painter.end) painter.end();
    if (renderer._phase) {
        renderer._phase.painted = (typeof performance !== 'undefined'
            ? performance.now() : 0);
    }
    renderer.screenFrameId++;
    const fid = renderer.screenFrameId;
    // THE BASE PLATES BELONG TO THIS FRAME AND NO OTHER. _naPick is a list
    // of screen-space outlines, filled by the pass above and read by
    // pickResidueAt; nothing else in the codebase writes it. The tube style
    // and the GPU cartoon path never run this pass, so without a stamp the
    // outlines from the last CPU cartoon frame simply stayed clickable -
    // through a style change, through a rotation that moved every plate,
    // and through switching every object off, where they were the last
    // things on an empty canvas still answering a click.
    renderer._naPickId = fid;
    if (renderer.screenX && renderer.screenX.length >= n) {
        // A SELECTED POSITION IS PROJECTED WHETHER OR NOT IT IS DRAWN. The
        // band over it is a UI indicator: it says where the selection is,
        // and a selection that has been hidden is the one that most needs
        // saying. Over nothing, if that is what is left there. The same
        // rule is in _projectForPicking and in the GPU's projectPositions.
        const marked = renderer.selectionInk
            ? renderer.selectionInk() : renderer.residueSelection;
        for (let i = 0; i < n; i++) {
            if (!vis(i) && !(marked && marked.has(i))) {
                renderer.screenValid[i] = 0; continue;
            }
            // The DRAWN position, not the input one. These feed hover,
            // click-picking and the highlight overlay, and sheet flattening
            // moves a strand up to ~2 A (median 0.89 A on 1TIM) from where
            // its atom actually is - so picking against the raw coordinate
            // meant the ribbon you can see and the thing you hit were in
            // different places. `at()` falls back to the raw position for
            // anything the cartoon does not reposition.
            const v = at(i) || rotated[i];
            const A = project(v.x, v.y, v.z);
            if (!A) { renderer.screenValid[i] = 0; continue; }
            renderer.screenX[i] = A[0];
            renderer.screenY[i] = A[1];
            // BOTH RADII, FROM THE RENDERER'S OWN RULE. There are four
            // projections in this codebase - this one, _projectForPicking,
            // projectPosition and the GPU's - and each used to size a
            // position itself. They agreed until something was drawn at a
            // size none of them knew about: a lone atom is a ball of its
            // element's van der Waals radius, so the selection band over a
            // zinc was drawn from the width of a bond.
            //
            // wm 0.5 reproduces this line's own `base * 0.25 * pe` exactly,
            // so nothing else moves.
            const rr = renderer._positionRadiiPx
                ? renderer._positionRadiiPx(i, baseLineWidthPixels, 0.5, A[3], scale)
                : null;
            renderer.screenRadius[i] = rr
                ? rr.pick : Math.max(2, baseLineWidthPixels * 0.25 * A[3]);
            if (rr && renderer.screenDrawRadius) {
                renderer.screenDrawRadius[i] = rr.drawn;
            }
            renderer.screenValid[i] = fid;
        }
    }
    // INVARIANT: WHAT A FULL-QUALITY FRAME COSTS, which is what the gesture degrade decides on.
    // Full note: docs/INCIDENT_HISTORIES.md#paint2d-l2527-what-a-full-quality-frame-co
    {
        const px = Math.round((renderer.displayWidth || 0)
            * (renderer.displayHeight || 0) / 1e4);
        const costKey = `${renderer.currentObjectName}|${n}|${px}`;
        if (renderer._inkedMsKey !== costKey) {
            renderer._inkedMsKey = costKey;
            renderer._inkedMs = [];
            renderer._bareMs = [];
            renderer._lastInkedMs = undefined;
            renderer._lastBareMs = undefined;
            renderer._inkRatio = undefined;
            renderer._inkDegraded = false;
        }
    }
    if (!cacheRebuilt) {
        const _t1 = (typeof performance !== 'undefined' && performance.now)
            ? performance.now() : Date.now();
        // INVARIANT: THE MINIMUM OF THE LAST FIVE, not the last one and not their median.
        // Full note: docs/INCIDENT_HISTORIES.md#paint2d-l2583-the-minimum-of-the-last-five
        const inked = renderer._inkRan;
        const hist = inked
            ? (renderer._inkedMs || (renderer._inkedMs = []))
            : (renderer._bareMs || (renderer._bareMs = []));
        hist.push(_t1 - _t0);
        if (hist.length > 5) hist.shift();
        let best = hist[0];
        for (let i = 1; i < hist.length; i++) {
            if (hist[i] < best) best = hist[i];
        }
        if (inked) renderer._lastInkedMs = best;
        else renderer._lastBareMs = best;
        // INVARIANT: What the ink COSTS, as a multiplier on a bare frame.
        // Full note: docs/INCIDENT_HISTORIES.md#paint2d-l2628-what-the-ink-costs-as-a-mul
        if (inked && renderer._lastBareMs > 0.01
            && renderer._inkedMs.length >= 3 && renderer._bareMs.length >= 3) {
            renderer._inkRatio = Math.max(1,
                renderer._lastInkedMs / renderer._lastBareMs);
        }
    }
}

window.py2dmolCartoonPaint = paintPrims;
})();