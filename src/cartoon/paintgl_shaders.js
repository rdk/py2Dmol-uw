// ============================================================================
// src/cartoon/paintgl_shaders.js
// ------------------------------
// AI Context: WEBGL2 GLSL SHADER SOURCES FOR CARTOON & TUBE RENDERING
// - Publishes window.py2dmolCartoonShaders consumed by src/cartoon/paintgl.js.
// - Stripped during bundling via tools/bundle.py (path contains 'cartoon/paintgl').
// ============================================================================
(function () {
'use strict';

if (typeof window === 'undefined') return;

// PyMOL'S CLIP, IN THE FRAGMENT.
//
// A slab in camera space: keep what lies between uClipFar and uClipNear along
// view z and discard the rest. Per FRAGMENT, not per face, because that is what
// makes it a CUT - a ribbon crossing the plane is drawn up to it and stops, and
// the interior it exposes is open to the camera. Dropping whole faces instead
// would only remove geometry near the plane, which is hiding, not clipping.
//
// Off is uClipNear <= uClipFar, which no live slab can be (setClipSlab keeps
// them half an Angstrom apart), so one comparison turns the whole thing off.
//
// AND A SOFT EDGE, IF ONE IS ASKED FOR. uClipFade is the width in Angstrom over
// which coverage ramps 1 -> 0 outside each plane; 0 is the knife.
//
// Partial coverage is drawn by DROPPING PIXELS, not by blending: a 4x4 ordered
// dither, so a half-covered fragment keeps half its pixels and those write
// depth like any other. Blended fills would need back-to-front order this path
// does not keep - a ghost in front of the slab would paint over what should
// show through it - and this needs no order at all, is exact against whatever
// is behind it, and at export resolution the pattern is finer than the ink.
const CLIP_GLSL = `
uniform float uClipNear, uClipFar, uClipFade;
uniform vec2 uViewportOrg;
uniform int uClipPlaneCount;
uniform vec4 uClipPlanes[4];
uniform vec4 uClipView;
float clipCover(float z) {
  if (uClipPlaneCount > 0) {
    float peC = uClipView.w > 0.5 ? uClipView.w / max(0.1, uClipView.w - z) : 1.0;
    vec2 pRel = (gl_FragCoord.xy - uViewportOrg) - 0.5 * uClipView.xy;
    vec3 vPos = vec3(pRel / max(1e-6, uClipView.z * peC), z);
    for (int i = 0; i < 4; i++) {
      if (i >= uClipPlaneCount) break;
      if (dot(uClipPlanes[i].xyz, vPos) + uClipPlanes[i].w < 0.0) return 0.0;
    }
  }
  if (uClipNear <= uClipFar) return 1.0;
  float d = min(uClipNear - z, z - uClipFar);
  if (d >= 0.0) return 1.0;
  if (uClipFade <= 0.0) return 0.0;
  return max(0.0, 1.0 + d / uClipFade);
}
bool clipped(float z, float fade) {
  float c = min(clipCover(z), fade);
  if (c >= 1.0) return false;
  if (c <= 0.0) return true;
  const float BAYER[16] = float[16](
     0.0,  8.0,  2.0, 10.0,
    12.0,  4.0, 14.0,  6.0,
     3.0, 11.0,  1.0,  9.0,
    15.0,  7.0, 13.0,  5.0);
  ivec2 pxy = ivec2(gl_FragCoord.xy - uViewportOrg);
  int bi = (pxy.y - (pxy.y / 4) * 4) * 4 + (pxy.x - (pxy.x / 4) * 4);
  return c < (BAYER[bi] + 0.5) / 16.0;
}
bool clipped(float z) { return clipped(z, 1.0); }
`;

const VS = `#version 300 es
in vec2 aPos; in float aZ; in vec3 aCol;
uniform vec2 uSize; uniform vec2 uZRange;
out vec3 vCol;
out float vCull;      // the shared fragment shader reads it; nothing to cull here
out float vZv;        // view z, for the clip slab in the fragment
out float vFade;      // ...and likewise: this pass has no residue to ghost
// DECLARED BECAUSE THE FRAGMENT SHADER IS SHARED, not because this pass has
// discs. A varying the fragment reads and no vertex shader writes does not
// warn, it fails the LINK - and since both programs are built in one try
// block, the whole GPU path falls back to the 2D one with a single line in the
// console. Every disc lives in the VS3D pass; here they are always off.
out vec2 vDisc;
out float vIsDisc;
void main() {
  vDisc = vec2(0.0);
  vIsDisc = 0.0;
  vec2 ndc = vec2(aPos.x / uSize.x * 2.0 - 1.0, 1.0 - aPos.y / uSize.y * 2.0);
  // z grows toward the eye, so NEAR must become SMALL depth for gl.LESS
  float t = (aZ - uZRange.x) / max(1e-6, uZRange.y - uZRange.x);
  gl_Position = vec4(ndc, 1.0 - 2.0 * t, 1.0);
  vCol = aCol;
  vCull = 0.0;
  vZv = aZ;
  vFade = 1.0;
}`;

// RESIDENT GEOMETRY. The mesh is uploaded ONCE in model space and the camera is
// a uniform, which is the whole structural argument for a 3D port: the ribbon
// is a function of coordinates and secondary structure, not of the view, so
// turning it should not rebuild it. Recovering the model mesh from the
// captured primitives is possible because the projection is ORTHOGRAPHIC and
// therefore invertible - see unproject().
//
// The tone is computed here rather than on the CPU, from the rotated face
// normal, because a resident mesh has no CPU pass left to compute it in. This
// is the first piece of shade() actually living in a shader.
// THE RENDERER'S OWN SHADING, ported. Every input faceLum() and faceTone()
// take is a dot product of the ribbon's LOCAL FRAME with either the view
// direction or the fixed light:
//
//   oB  = ub·v     the ±b face's facing        oLb = ub·L   face normal · light
//   oT  = t·v      the tangent's dive          oK  = ub·k   inner-ness, view-FREE
//
// so the frame is all that has to travel. It is recoverable from the face
// itself - ub is the face normal, t runs along the strip - which is why this
// can be done from captured geometry at all. Rotating those two vectors by the
// camera reproduces the dots exactly, and the rest is shade() transcribed.
const VS3D = `#version 300 es
// ONE INSTANCE PER FACE: the quad's four corners and the frames at its two
// ends, with the corner chosen off gl_VertexID. Per-face values are then
// stored once instead of six times - see the emit for what that saved.
in vec3 aC0; in vec3 aC1; in vec3 aC2; in vec3 aC3;
in vec3 aNA; in vec3 aNB; in vec3 aTA; in vec3 aTB;
in vec3 aBase;
// Ten per-face scalars, packed three-to-a-vec4. WebGL2 allows 16 vertex
// attributes; declared singly these wanted 18 and the program simply failed to
// link. They are unpacked into their own names at the top of main, so the rest
// of the shader is unchanged.
in vec4 aFlags0;        // k, top, iMul, stick
in vec4 aFlags1;        // side, cap, sheet, residue
in vec4 aFlags2;        // palette slot, colour mode, -, -
out float vCull;
out float vZv;        // view z, for the clip slab in the fragment
out float vFade;      // this residue's coverage, 1 unless it has been ghosted
// where in a lone atom's disc this corner is, and whether it is one
out vec2 vDisc;
out float vIsDisc;
in vec3 aDots;          // captured oB, oLb, oT - only true at the capture view
in vec3 aFlatN;         // the FACE's own OUTWARD normal, constant over it
in vec3 aFlatShade;     // ...and the normal a FLAT face shades from
uniform mat3 uRot; uniform vec2 uSize; uniform vec2 uZRange; uniform vec2 uShadeRange;
uniform float uScale; uniform vec3 uPaper;
// WHERE THE VIEW IS CENTRED, as an offset from where it was centred when the
// mesh was captured - model space, so it goes in before the rotation. Orient
// moves the centre onto a selection; without this the mesh stays framed on
// whatever it was built around. Zero on every frame that has not moved it.
uniform vec3 uShift;
uniform float uPersp, uFL;      // 0 = orthographic; uFL is the focal length
uniform float uFlatCull;
uniform float uShowRibbon, uShowSticks;
uniform sampler2D uVis;     // RG8 texel per residue: r = cover, g = state bits
uniform float uVisW;
uniform float uVisN;    // how many residues the texture actually holds
uniform float uStateOn;
uniform vec4 uHoverTint, uSelectTint, uDimTint;
uniform sampler2D uPal;     // three texels per segment: base, half a, half b
uniform float uPalW;
uniform float uShadeAmt, uInnerShade, uHiGain, uKnee, uDepthFloor, uCel, uExact;
uniform float uTintK0, uTintK1;
// the STANDARD knee, for sticks - richardson's broad one does not apply to a solid
uniform float uStickKnee;
out vec3 vCol;

const vec3 LIGHT = normalize(vec3(-0.45, 0.6, 0.75));
const float LIGHT_AMB = 0.72, LIGHT_DIFF = 0.28, LIGHT_HI = 0.22;
const float FLAT_TONE = 0.72;

float soft(float v) { return 1.0 + (v - 1.0) * uShadeAmt; }

// CEL. It is on whenever cartoonSmooth is not true, which is the lab's case
// and the plain cartoon's, and it quantises BOTH the facing tone and the
// luminance into 8 bands before they reach shade(). A smooth shader against a
// banded reference disagrees on almost every pixel by a little - which is
// exactly what the first measurement showed.
const float CEL_LEVELS = 8.0;
float quant(float v, float lo, float hi) {
  if (hi - lo < 1e-9) return v;
  float t = clamp((v - lo) / (hi - lo), 0.0, 1.0);
  return lo + (floor(t * (CEL_LEVELS - 1.0) + 0.5) / (CEL_LEVELS - 1.0)) * (hi - lo);
}

float faceTone(float b, float isTop) {
  float a = isTop > 0.5 ? b : -b;
  return soft(0.72 + 0.28 * clamp(a / 0.4, 0.0, 1.0));
}

float faceLum(float lb, float k, float isTop, float a, float t, float iMul,
        float flatCard) {
  float nL = isTop > 0.5 ? lb : -lb;
  // A CARD IS LIT FROM WHICHEVER SIDE YOU SEE. nL is the OUTWARD normal against
  // the light, which is right for an opaque surface - a face turned away from
  // the light does not catch a highlight. A ribbon twists, so its normals sweep
  // through the light and every part of it lights somewhere.
  //
  // A base plate cannot. Every plate in a duplex is normal to the SAME axis, so
  // nL has one sign for all of them at once: point that axis away from the
  // light and not one plate highlights, at any Hilite setting, while their thin
  // sides - whose normals run across the rung - light normally. That is the
  // reported bug, and it is not a slider problem, it is orientation.
  //
  // The plate is a card with the same colour on both faces, so it takes the
  // light two-sided.
  if (flatCard > 0.5) nL = abs(nL);
  float inner = isTop > 0.5 ? k : -k;
  float q = LIGHT_AMB + LIGHT_DIFF * max(0.0, nL);
  float shadowF = inner > 0.0 ? 1.0 - uInnerShade * iMul * min(1.0, inner) : 1.0;
  q *= shadowF;
  // flatCard = a base plate: it never turns edge-on the way a ribbon does, so
  // the convergence damper does not apply. Its normal runs along the helix
  // axis, which is perpendicular to the view for any side-on look at a duplex,
  // and w collapsed to zero there - no modelling and no highlight.
  float w = flatCard > 0.5 ? 1.0
      : min(1.0, max(0.0, a) / 0.35) * min(1.0, max(0.0, 1.0 - abs(t)) / 0.3);
  float LUM_NEUTRAL = LIGHT_AMB + LIGHT_DIFF * 0.5;
  float base = soft(LUM_NEUTRAL + (q - LUM_NEUTRAL) * w);
  if (uHiGain > 0.0 && nL > uKnee) {
    return base + LIGHT_HI * uHiGain * ((nL - uKnee) / (1.0 - uKnee)) * w * shadowF;
  }
  return base;
}

// shade(rgb, near, dim=1, extra=tone, lum)
vec3 shadeCol(vec3 rgb, float near, float extra, float lum) {
  float f = (uDepthFloor + (1.0 - uDepthFloor) * near) * extra;
  float mul = lum < 1.0 ? lum : 1.0;
  float hi = lum > 1.0 ? min(1.0, lum - 1.0) : 0.0;
  vec3 c = (rgb * f + uPaper * (1.0 - f)) * mul;
  return (hi > 0.0 ? c + (255.0 - c) * hi : c) / 255.0;
}

void main() {
  float aTop = aFlags0.y, aStick = aFlags0.w;
  float aCap = aFlags1.y, aRes = aFlags1.w;
  float show = aStick > 0.5 ? uShowSticks : uShowRibbon;
  if (show < 0.5) {
    vCull = 0.0; vZv = 0.0; vFade = 1.0; vDisc = vec2(0.0); vIsDisc = 0.0; vCol = vec3(0.0);
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return;
  }
  float aTwo = mod(aFlags2.z, 2.0) > 0.5 ? 1.0 : 0.0;
  float aDisc = mod(floor(aFlags2.z / 8.0), 2.0) > 0.5 ? 1.0 : 0.0;
  // Early-reject quads culled uniformly in orthographic view before corner/lighting/palette work.
  if (uPersp < 0.5 && aDisc < 0.5) {
    if (((aStick > 0.5 && aTwo < 0.5) || aCap > 0.5)
        && normalize(uRot * aFlatN).z < -0.02) {
      vCull = 1.0; vZv = 0.0; vFade = 1.0; vDisc = vec2(0.0); vIsDisc = 0.0; vCol = vec3(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return;
    }
    if (uFlatCull < 0.5 && min(aFlags1.z, aFlags2.w) > 0.5
        && ((aTop > 0.5) != ((uRot * aFlatShade).z > 0.0))) {
      vCull = 1.0; vZv = 0.0; vFade = 1.0; vDisc = vec2(0.0); vIsDisc = 0.0; vCol = vec3(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return;
    }
  }
  float resCover = 1.0;
  int resState = 0;
  if (uVisW > 0.5 && aRes >= 0.0) {
    int ri = clamp(int(aRes + 0.5), 0, int(uVisN) - 1);
    int w = int(uVisW);
    vec2 vs = texelFetch(uVis, ivec2(ri % w, ri / w), 0).rg;
    resCover = vs.r;
    if (resCover <= 0.0) {
      vCull = 0.0; vZv = 0.0; vFade = 1.0; vDisc = vec2(0.0); vIsDisc = 0.0; vCol = vec3(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return;
    }
    if (uStateOn > 0.5) resState = int(floor(vs.g * 255.0 + 0.5));
  }
  float aK = aFlags0.x, aIMul = aFlags0.z;
  float aSide = aFlags1.x;
  // aFlags2.z packs four flags: 1 = double-sided, 2 = unlit, 4 = base plate,
  // 8 = a lone atom's disc.
  // All per-face booleans, bit-packed into the one spare slot.
  float aPal = aFlags2.x, aColMode = aFlags2.y;
  // THE TWO-TONE, DECIDED HERE AND NOT BAKED. aColMode 3 marks a face that
  // CAN take the pale inner tint - a broad face of an uncoloured Richardson
  // helix - and this is where it finds out whether it does. aK is the piece's
  // concavity, and on the station path it is refetched from the piece texture
  // every frame, so this follows the geometry rather than the frame the mesh
  // was built at.
  //
  // BOTH the tint and the inner-shade multiplier come off the one sign, so
  // they cannot disagree. They could before: the colour was baked into the
  // instance row and aK was read fresh beside it, which drew a face tinted
  // pale by the build frame and shaded as the outside by this one.
  // ...AND IT IS AN AMOUNT, NOT A FLAG. The sign of aK only means "inner"
  // where the ribbon is curving enough for the word to mean anything, and a
  // transition interval - which ssCls gives to the helix for its COLOUR - is
  // half loop, so its concavity can cross zero inside one interval. Measured
  // on 6MRR: inside a helix |aK| is 0.72 to 0.98, on a transition piece 0.01
  // to 0.67, and one interval ran -0.47, -0.19, +0.22, +0.42 over its four
  // pieces - a pale patch in the loop leaving the helix with a hard step
  // across the ribbon where the sign flipped. The ramp is richTintAmount in
  // cartoon/geom.js, which has the measurement that set 0.15 and 0.6; these
  // ends are uTintK0 and uTintK1, handed in from cartoon/geom.js's own
  // constants rather than restated here - the SHADING bridge exists because
  // a second copy of a reference number drifts and nothing compares them.
  float kDec = clamp((abs(aK) - uTintK0) / max(1e-6, uTintK1 - uTintK0), 0.0, 1.0);
  float twoNow = (aColMode > 2.5 && (aTop > 0.5 ? aK : -aK) > 0.0) ? kDec : 0.0;
  // the shadow eases off by exactly as much as the hue came on, so the two
  // cannot double-count a face that is only partly tinted
  float aIMulE = aColMode > 2.5 ? (1.0 - (1.0 - 0.3) * twoNow) : aIMul;
  float aPlate = mod(floor(aFlags2.z / 4.0), 2.0) > 0.5 ? 1.0 : 0.0;
  // BIT 2, not ">= 2". This read the whole field as a magnitude, which was
  // right while it held only bits 1 and 2 (z was 0..3, so z >= 2 meant bit 2).
  // Adding the plate bit made z = 4 for every base plate and the test then
  // called it unlit - which skips the lighting outright, so no plate responded
  // to the Hilite slider at all. Extract the bit.
  float aUnlit = mod(floor(aFlags2.z / 2.0), 2.0) > 0.5 ? 1.0 : 0.0;
  // two triangles over the quad's four corners; 0 and 1 sit at the near
  // station, 2 and 3 at the far one, which is what picks the frame
  // drawn with an index buffer, so gl_VertexID IS the corner (see quadIdx)
  //
  // 🔴 ...BUT WHICH DIAGONAL SPLITS THE QUAD IS DECIDED BY THE GEOMETRY, NOT
  // BY THE LABELS. The index buffer cuts along 0-2. A ribbon frame's sign is a
  // direction, not an orientation - geom.js's loop pass negates a whole element
  // whenever that keeps a loop's twist under 90 degrees, and on a moving
  // structure that decision sits on a knife edge (dp crossing zero between two
  // frames). Negating the frame relabels the corners 0<->1 and 2<->3, so the
  // same four points were cut along the OTHER diagonal: a twisted quad is not
  // planar, so its silhouette moved and its normals blended across a different
  // pair of triangles - a loop's sides trading light and dark from one frame to
  // the next. The SHORTER diagonal names the same two points whichever way the
  // labels run. Rotating the labels by one keeps the winding, and everything
  // below reads the rotated label, so near and far still pick the right frame.
  int corner = gl_VertexID;
  {
    vec3 e02 = aC2 - aC0;
    vec3 e13 = aC3 - aC1;
    if (dot(e02, e02) > dot(e13, e13)) corner = (corner + 1) % 4;
  }
  // coincident at THIS end of the quad - corners 0 and 1 sit at the near
  // station, 2 and 3 at the far one, the same split the frames use. Declared
  // after the corner index because GLSL does not hoist: one line earlier
  // and the program does not link and the whole path falls back silently.
  float aSheet = (corner == 0 || corner == 1) ? aFlags1.z : aFlags2.w;
  vec3 aModel = corner == 0 ? aC0 : (corner == 1 ? aC1 : (corner == 2 ? aC2 : aC3));
  vec3 aNormal = (corner == 0 || corner == 1) ? aNA : aNB;
  vec3 aTangent = (corner == 0 || corner == 1) ? aTA : aTB;
  vec3 v = uRot * (aModel + uShift);
  // A LONE ATOM'S DISC FACES THE EYE, ALWAYS. The mesh is resident, so a flat
  // circle baked at the capture view would foreshorten to an ellipse and then
  // to a line as the model turned. Its four corners are placed here instead,
  // square to the screen about the centre the mesh carries - which is why the
  // quad is stored as a square: its half-diagonal IS the radius, in model
  // units, so the disc follows zoom and perspective like everything else.
  vDisc = vec2(0.0);
  vIsDisc = 0.0;
  if (aDisc > 0.5) {
    vec3 ctrD = (aC0 + aC1 + aC2 + aC3) * 0.25;
    float rD = length(aC0 - ctrD) * 0.70710678;
    vec2 loc = corner == 0 ? vec2(-1.0, -1.0)
        : (corner == 1 ? vec2(1.0, -1.0)
        : (corner == 2 ? vec2(1.0, 1.0) : vec2(-1.0, 1.0)));
    v = uRot * (ctrD + uShift) + vec3(loc * rD, 0.0);
    vDisc = loc;
    vIsDisc = 1.0;
  }
  vZv = v.z;
  // THE RENDERER'S OWN PROJECTION. pe = fl / (fl - z), applied to x and y and
  // not to z - which is what leaves z invertible on the way back in.
  float pe = uPersp > 0.5 ? uFL / max(0.1, uFL - v.z) : 1.0;
  vec2 px = vec2(uSize.x * 0.5 + v.x * uScale * pe, uSize.y * 0.5 - v.y * uScale * pe);
  vec2 ndc = vec2(px.x / uSize.x * 2.0 - 1.0, 1.0 - px.y / uSize.y * 2.0);
  float t01 = (v.z - uZRange.x) / max(1e-6, uZRange.y - uZRange.x);
  gl_Position = vec4(ndc, 1.0 - 2.0 * t01, 1.0);
  // DEPTH AND FADE ARE NOT THE SAME NUMBER, and using one for both is why the
  // Fade slider disagreed with the 2D pass by 84% of the frame.
  //
  // The depth buffer needs a range that CONTAINS every corner, or geometry
  // outside it is clipped - so uZRange is the model's bounding radius, which
  // has the further virtue of not changing as the model turns.
  //
  // The renderer's own 'near' is a different quantity: it normalises over the
  // actual span of PRIM CENTROID depths at this view, and it is one value for
  // the whole prim rather than per corner. So the shading takes its own range,
  // recomputed per frame from the face centroids, and evaluates at the face's
  // own centroid - which is what that near means.
  float tShade = 1.0;
  if (uDepthFloor < 1.0 && (aUnlit < 0.5 || aDisc > 0.5)) {
    vec3 ctr = (aC0 + aC1 + aC2 + aC3) * 0.25;
    float cz = (uRot * (ctr + uShift)).z;
    tShade = (cz - uShadeRange.x) / max(1e-6, uShadeRange.y - uShadeRange.x);
  }

  // SMOOTH OR FLAT, decided here rather than when the mesh was built. uCel is
  // already "not smooth", so the switch needs no new uniform: a smooth face
  // interpolates between its two stations' normals, a flat one takes the
  // single per-face normal - which for a width band is the PIECE mean,
  // because that is what the reference quantises.
  vec3 nSrc = uCel > 0.5 ? aFlatShade : aNormal;
  if (aPlate > 0.5 && aSide < 0.5 && aCap < 0.5) {
    vec3 fnA = normalize(cross(aTA, aC0 - aC1));
    vec3 fnB = normalize(cross(aTB, aC3 - aC2));
    nSrc = uCel > 0.5 ? (fnA + fnB) * 0.5 : ((corner == 0 || corner == 1) ? fnA : fnB);
  }
  vec3 ub = normalize(uRot * nSrc);
  vec3 tg = (aStick < 0.5 && aCap < 0.5 && aPlate < 0.5 && uExact < 0.5)
      ? normalize(uRot * aTangent) : vec3(0.0);         // along the strip
  // THE VIEW VECTOR, which under perspective is per point rather than (0,0,1).
  // Everything the renderer calls a facing term is this dotted with a frame
  // vector, so making it a variable is the whole of the perspective port.
  vec3 vd = uPersp > 0.5
      ? normalize(vec3(-v.x, -v.y, uFL - v.z))
      : vec3(0.0, 0.0, 1.0);
  // A DOUBLE-SIDED FACE HAS NO OUTWARD DIRECTION TO FIND, so the renderer
  // orients it at the eye - which both keeps it lit and makes it always drawn.
  // Its facing is therefore a property of the VIEW, and redoing it here is the
  // whole fix: baked from the capture, a flat side chain was lit from a camera
  // that had moved on and then back-face culled outright.
  if (aTwo > 0.5 && dot(ub, vd) < 0.0) ub = -ub;
  float oB = dot(ub, vd);
  float oT = dot(tg, vd);
  float oLb = dot(ub, LIGHT);
  // THE CONTROL. Recovering the frame from a projected drawing is accurate to
  // about 0.02-0.05 in these dots, which is invisible on its own and lands a
  // face one cel band out when it falls near a boundary. Feeding the
  // renderer's own numbers instead separates "is the shading port right" from
  // "is my capture hack precise". A real port builds the frame in model space
  // and never has this error.
  if (uExact > 0.5 && aStick < 0.5) { oB = aDots.x; oLb = aDots.y; oT = aDots.z; }

  float tone, lum;
  if (aCap > 0.5) {
    // A CAP IS A CROSS-SECTION, and caps only exist in the diving regime where
    // everything converges to neutral - so the renderer gives them exactly
    // that, with no light modelling at all.
    tone = soft(FLAT_TONE);
    lum = soft(LIGHT_AMB + LIGHT_DIFF * 0.5);
  } else if (aSide > 0.5) {
    // THE THICKNESS BAND. Lit by the WIDTH normal rather than the face normal,
    // with no inner shadow and a constant edge tone - it is the white card the
    // coloured face is mounted on, not part of the modelled surface.
    tone = soft(FLAT_TONE);
    lum = faceLum(oLb, 0.0, 1.0, oB, oT, 1.0, aPlate);
    // ...and it BANDS with everything else. This quantisation was missing, so
    // in cel mode the bands stayed continuous while every other surface
    // stepped - the same hole the 2D renderer had in paintSide, in the same
    // place, found by fixing that one and asking what its mirror was here.
    // The bounds are the face bounds with the inner-shadow term at zero,
    // which is what they collapse to at k = 0: a band off the faces' ladder
    // puts a visible step along an edge that should be continuous.
    if (uCel > 0.5) {
      lum = quant(lum, soft(LIGHT_AMB), soft(1.0) + LIGHT_HI * uHiGain);
    }
  } else if (aStick > 0.5) {
    // A STICK IS A SOLID, and takes none of the ribbon's treatment: no facing
    // wash (its side faces are edge-on at every angle and the ramp would
    // bleach exactly the faces that should read as its shaded sides), no
    // inner shadow, and the standard knee rather than richardson's broad one.
    // Only the light decides. Without this a side chain came out flat.
    float nl = oLb;
    float qv = LIGHT_AMB + LIGHT_DIFF * max(0.0, nl);
    // uStickKnee is HI_KNEE, handed in rather than written as 0.55 here. The
    // value is the same; the point is that it is the reference's copy, so it
    // cannot drift the way the outline weight did.
    if (uHiGain > 0.0 && nl > uStickKnee) {
      qv += LIGHT_HI * uHiGain * (nl - uStickKnee) / (1.0 - uStickKnee);
    }
    if (uCel > 0.5) qv = quant(qv, LIGHT_AMB, LIGHT_AMB + LIGHT_DIFF + LIGHT_HI * uHiGain);
    tone = 1.0;
    lum = soft(qv);
  } else {
    float a = aTop > 0.5 ? oB : -oB;
    tone = faceTone(oB, aTop);
    lum = faceLum(oLb, aK, aTop, a, oT, aIMulE, aPlate);
    if (uCel > 0.5) {
      // the same bounds the renderer quantises between, and they track iMul
      tone = quant(tone, soft(FLAT_TONE), 1.0);
      float lo = soft(LIGHT_AMB * (1.0 - uInnerShade * max(0.0, aIMulE)));
      float hi = soft(1.0 + uInnerShade * max(0.0, -aIMulE)) + LIGHT_HI * uHiGain;
      lum = quant(lum, lo, hi);
    }
  }
  // COLOUR COMES FROM A TEXTURE, not from the vertex. aBase is still there
  // as the fallback for anything whose palette slot the renderer could not
  // report, but where the slot exists the colour is looked up - so repainting
  // the whole structure is a texture upload against a mesh that never moves.
  //
  // The two derivations are redone here rather than baked: a sheet edge is
  // white in the Richardson convention, and a helix's inner face is tinted
  // 0.68 toward white. Baking them would have meant a palette entry per
  // DERIVED colour instead of per segment.
  vec3 base = aBase;
  if (uPalW > 0.5 && aPal >= 0.0) {
    int pi = int(aPal + 0.5);
    int pw = int(uPalW);
    base = texelFetch(uPal, ivec2(pi % pw, pi / pw), 0).rgb * 255.0;
  }
  // 3 IS THE PER-FRAME ONE, and it is tested first because it is also
  // greater than 1.5 and 0.5 and would otherwise be read as a white sheet edge.
  if (aColMode > 2.5) {
    base = base + (vec3(255.0) - base) * (0.68 * twoNow);
  }
  else if (aColMode > 1.5) base = vec3(244.0, 246.0, 240.0);
  else if (aColMode > 0.5) base = base + (vec3(255.0) - base) * 0.68;
  if (uStateOn > 0.5 && resState > 0) {
    if ((resState & 1) != 0) base = mix(base, uDimTint.rgb, uDimTint.a);
    if ((resState & 2) != 0) base = mix(base, uSelectTint.rgb, uSelectTint.a);
    if ((resState & 4) != 0) base = mix(base, uHoverTint.rgb, uHoverTint.a);
  }
  // straight through: no light, no depth blend, no cel banding (except a
  // lone-atom disc, which takes depth blend here and 2D band shading in FS)
  vCol = aUnlit > 0.5
      ? (aDisc > 0.5 ? shadeCol(base, tShade, 1.0, 1.0) : base / 255.0)
      : shadeCol(base, tShade, tone, lum);
  // A CAP IS CULLED THE SAME WAY, and for the same reason the stick faces
  // were: the renderer only draws one when its outward normal (the chain
  // tangent) faces the eye, and that is a per-VIEW decision. Emitting caps
  // unconditionally put a face at every piece end that the reference does not
  // draw at that angle.
  // CULLING IS PER FACE, NEVER INTERPOLATED. aFlatN is the face's own normal
  // and is identical at all six of its vertices, so vCull comes out constant
  // and the fragment test cannot cut a face part-way.
  //
  // It used to be computed from the SHADING normal, which is welded per vertex
  // and therefore varies across the face. Where it crossed zero the two
  // coincident faces of a flat sheet were each clipped at a slightly different
  // place, neither covered the seam, and paper showed through - a pale band
  // across the ribbon at a residue boundary.
  vec3 fn = normalize(uRot * aFlatN);
  // Hidden class / faded residues were already clipped before lighting.
  vFade = resCover;
  // ...and a double-sided face is never culled: there is no back of it to be on.
  vCull = (((aStick > 0.5 && aTwo < 0.5) || aCap > 0.5)
      && dot(fn, vd) < -0.02) ? 1.0 : 0.0;
  // A ZERO-THICKNESS PIECE has its two broad faces at the same depth, so a
  // depth test cannot separate them and the pale inner face breaks through the
  // outer one in patches - the helices that came out "all lighter". They are
  // not fighting if only the side facing the eye is drawn.
  // A zero-thickness piece keeps only the side turned toward the eye, and
  // aFlatN already points OUT of this particular face - so the pair is
  // exactly complementary by construction, rather than by an aTop/oB agreement
  // that per-vertex normals can break.
  // WHICH SIDE OF A ZERO-THICKNESS PIECE TO KEEP, and it has to be decided PER
  // FRAGMENT.
  //
  // A constant per-face normal is too coarse: a flat ribbon that twists through
  // edge-on WITHIN one quad keeps the side its first station faced for the
  // whole quad, while the next quad keeps the other - so the pale inner face
  // breaks through the coloured outer one in patches, on a plain helix with no
  // transition anywhere near it.
  //
  // The interpolated test partitions the quad exactly, and the reason is worth
  // stating: BOTH coincident faces carry the same aNormal - the +b direction -
  // with aTop saying which side each one is. So both compute the SAME oB, cross
  // zero at the same point, and one picks up precisely where the other leaves
  // off. Nothing falls through the gap because there is no gap.
  //
  // ...AND THE SIDE IS CHOSEN PER PIECE, WHICH IS WHAT THE REFERENCE DOES.
  //
  // The interpolated normal partitions a quad exactly where the surface turns
  // over, which sounds right and is not what the 2D pass draws: it paints both
  // faces of a piece back to front, keyed on bAvg - the piece MEAN - so one
  // side wins over the whole piece and a fold shows as a clean edge. Read per
  // fragment, the GPU flipped sides part-way through a piece the reference had
  // not cut, and the pale inner face came through the coloured outer one as a
  // wedge at every helix fold. That is the 6MRR report.
  //
  // aFlatShade is the piece mean for a broad face, and this branch only ever
  // sees broad faces (a side band is never marked thin). Measured over four
  // views each of 6MRR, 1TIM, 1UBQ and 3CHY: 1,047 pixels moved to agreeing
  // with the 2D pass, 149 away from it, and every structure's big-difference
  // count fell.
  //
  // __py2dmolDebug.flatCull = true restores the per-face test.
  if (aSheet > 0.5) {
    float oBcull = dot(normalize(uRot * aFlatShade), vd);
    bool away = uFlatCull > 0.5 ? (dot(fn, vd) <= 0.0) : ((aTop > 0.5) != (oBcull > 0.0));
    if (away) vCull = 1.0;
  }
}`;

/**
 * THE SAME SHADER, FED BY STATIONS INSTEAD OF BY CORNERS.
 *
 * A ribbon face is a piece, a station and a surface - tests/station_faces.js
 * asserts that corner for corner - and a station is a model-space frame and two
 * scalars, which tests/cartoon_station.js asserts to 0.0000%. So the corners and
 * the shading frames a face needs can be READ from two stations rather than
 * stored on the face, and the per-frame upload stops being the mesh:
 *
 *     1TIM   648 KB of faces a frame  ->  87 KB of stations
 *
 * 🔴 DERIVED FROM VS3D BY SUBSTITUTION, NOT COPIED. Everything below the corner
 * fetch - the culling, the palette, shade(), the disc path - is two hundred
 * lines that must not fork: a bug fixed in one copy and not the other is a
 * picture that differs by which path drew it, which is the hardest kind of
 * difference to see. Only the ATTRIBUTES change, and the four corners and four
 * frame vectors keep their names as globals, so every line downstream is
 * untouched.
 *
 * 🔴 AND IT IS NOT BIT-IDENTICAL TO VS3D, BY CONSTRUCTION. The shipped path
 * captures corners that geom.js has already PROJECTED and buildMeshPart
 * unprojects them again; this one never leaves model space. The two agree to
 * the accuracy of that round trip and no further, so the gate compares the
 * instance rows with a tolerance - __py2dmolDebug.fill under __gpuDiag - rather than
 * by equality.
 */
const VS3D_STATIONS = (() => {
    const src = VS3D;
    // 🔴 EVERY ATTRIBUTE THAT MOVES WITH THE GEOMETRY GOES. The corners, the
    // two ends' frames, the outward normal and the flat-shading normal are all
    // derivable from the two stations and the piece - proved slot by slot in
    // tests/station_corners.py, where nA, nB, tA, tB and the outward normal
    // come out at exactly 0.00e+00 against the rows buildMeshPart uploads.
    // What is left on the face is topology and colour, which do not move.
    // 🔴 MATCHED ON THE CODE, NEVER ON THE COMMENT BESIDE IT. tools/bundle.py
    // strips comments out of the shader literals, so a pattern that included
    // one matched in dev.html and matched nothing in the bundle - and the
    // throw below then fired at load, taking the whole painter down in the
    // built artefact while every source-loaded probe stayed green.
    // tests/bundles.js is what found it, by loading the bundle.
    const drop = [
        'in vec3 aC0; in vec3 aC1; in vec3 aC2; in vec3 aC3;\n'
        + 'in vec3 aNA; in vec3 aNB; in vec3 aTA; in vec3 aTB;',
        'in vec3 aFlatN;',
        'in vec3 aFlatShade;',
        'in vec3 aDots;',
    ];
    let out = src;
    for (const d of drop) {
        if (out.indexOf(d) < 0) {
            // A SUBSTITUTION THAT SILENTLY MATCHES NOTHING IS THE WORST
            // OUTCOME: the program links, reads an undeclared name as zero, and
            // draws an empty or unlit frame that looks like a culling bug.
            throw new Error('VS3D no longer declares verbatim: ' + d.slice(0, 40));
        }
        out = out.replace(d, '');
    }
    // 🔴 ONE LITERAL, AND IT OPENS WITH THE UNIFORMS ON PURPOSE.
    // tools/bundle.py strips comments and indentation out of shader
    // literals, but only from those that ANNOUNCE THEMSELVES as GLSL -
    // a template holding no `uniform`, `void main` or `#version` is not
    // one it will touch. Split into a declaration block and a function
    // block, the second announced nothing and twenty commented lines
    // rode into the bundle; tests/bundles.js counts them and says so.
    const block = `in float aStation;   // the NEAR station of this quad
in float aSurf;      // 0 +b, 1 -b, 2 +w, 3 -w, 4 start cap, 5 end cap
in float aPiece;     // which piece, for the two means below
uniform sampler2D uStations;  // four texels a station
uniform float uStationW;
uniform sampler2D uPieces;    // two texels a piece: nMean, wMean
uniform float uPieceW;
// The names VS3D uses, filled from the stations at the top of main.
vec3 aC0, aC1, aC2, aC3;
vec3 aNA, aNB, aTA, aTB;
vec3 aFlatN, aFlatShade, aDots;
// 🔴 THE PIECE'S CONCAVITY, FRESH. It rides in the instance row as aFlags0.x,
// which on this path is the install frame's while every normal beside it is
// this frame's - and it is a SIGN TEST: faceLum shades a face as the pale INNER
// one when it is positive. Measured over a 15-frame trajectory of 9FOG, 75 of
// 9,424 piece means cross zero, and about 11% sit within 0.05 of it. Frozen
// against fresh normals, those faces shade as the inside of a helix while the
// geometry says they are the outside.
float aKFresh;
// ...and whether this piece is a two-tone CANDIDATE, read from the piece
// texture rather than from the instance row. The row bakes it into colMode,
// and it is a secondary-structure test - see the note beside PP[po + 7].
// (No backticks in here: this is inside a JS template literal.)
float aCandFresh;

// 🔴 A STICK FACE'S OUTWARD NORMAL IS ITS OWN QUAD'S, NOT ITS SECTION'S AXIS.
// A ribbon section is perpendicular to the chain, so for surfaces 0..3 the
// frame vector IS the face normal and reading it back is exact. A STICK's
// section is not: a mitred junction and the flush cut where a side chain
// meets the backbone both slide the four corners along the bond, which tilts
// ub and wa out of the faces they are supposed to stand on while the
// faces themselves do not move. buildMeshPart takes a stick face's normal
// from the Newell sum over its own four corners; this is that sum, over the
// corners just reconstructed, so the two derivations answer with one number.
// The axis only chooses the SIGN, which is all it was ever reliable for.
//
// What it cost while the two disagreed: the cull is dot(fn, vd) < -0.02,
// so a face drawn near edge-on is decided by a few hundredths - and one side
// face of an ILE's arm was kept by the build and culled by the stations. A
// multi-frame object takes the station path (frames.length > 1) and a
// one-frame one does not, so the same structure drew a solid bar or a flat
// plate depending on how many frames it had been loaded with.
vec3 stickFaceN(vec3 axis) {
  vec3 q0 = aC0; vec3 q1 = aC1; vec3 q2 = aC2; vec3 q3 = aC3;
  vec3 n = vec3(
      (q0.y - q1.y) * (q0.z + q1.z) + (q1.y - q2.y) * (q1.z + q2.z)
    + (q2.y - q3.y) * (q2.z + q3.z) + (q3.y - q0.y) * (q3.z + q0.z),
      (q0.z - q1.z) * (q0.x + q1.x) + (q1.z - q2.z) * (q1.x + q2.x)
    + (q2.z - q3.z) * (q2.x + q3.x) + (q3.z - q0.z) * (q3.x + q0.x),
      (q0.x - q1.x) * (q0.y + q1.y) + (q1.x - q2.x) * (q1.y + q2.y)
    + (q2.x - q3.x) * (q2.y + q3.y) + (q3.x - q0.x) * (q3.y + q0.y));
  // A DEGENERATE QUAD KEEPS THE AXIS. A zero-length Newell sum normalises to
  // NaN, which discards the face at every angle rather than at the wrong one.
  if (dot(n, n) < 1e-20) return normalize(axis);
  return normalize(dot(n, axis) < 0.0 ? -n : n);
}

vec4 stTexel(int st, int slot) {
  int i = st * 4 + slot;
  int w = int(uStationW);
  return texelFetch(uStations, ivec2(i % w, i / w), 0);
}
vec4 pcTexel(int pc, int slot) {
  int i = pc * 2 + slot;
  int w = int(uPieceW);
  return texelFetch(uPieces, ivec2(i % w, i / w), 0);
}

void buildFromStations() {
  int k = int(aStation + 0.5);
  int surf = int(aSurf + 0.5);
  vec4 a0 = stTexel(k, 0);       vec4 a1 = stTexel(k, 1);
  vec4 a2 = stTexel(k, 2);       vec4 a3 = stTexel(k, 3);
  vec3 midA = a0.xyz; float hwA = a0.w;
  vec3 ubA  = a1.xyz; float htA = a1.w;
  vec3 waA  = a2.xyz; vec3 tvA  = a3.xyz;
  // A CAP IS THE CROSS-SECTION ITSELF, not a swept quad: one station, the four
  // corners in the order facesOf pushes them, and a normal from the winding
  // because a cap is not a rib face and buildMeshPart does not give it a frame.
  if (surf >= 4) {
    if (surf == 6) {
      aC0 = a0.xyz;
      aC1 = a1.xyz;
      aC2 = a2.xyz;
      aC3 = a3.xyz;
      vec3 wn = normalize(cross(aC1 - aC0, aC2 - aC0));
      aNA = wn; aNB = wn; aTA = vec3(0.0); aTB = vec3(0.0);
      aFlatN = wn; aFlatShade = wn; aDots = vec3(0.0);
      aKFresh = pcTexel(int(aPiece + 0.5), 0).w;
      aCandFresh = pcTexel(int(aPiece + 0.5), 1).w;
      return;
    }
    if (surf == 5) {
      aC0 = midA + waA * hwA + ubA * htA;
      aC1 = midA - waA * hwA + ubA * htA;
      aC2 = midA - waA * hwA - ubA * htA;
      aC3 = midA + waA * hwA - ubA * htA;
      aFlatN = stickFaceN(tvA);
      aNA = aFlatN; aNB = aFlatN; aTA = tvA; aTB = tvA;
      aFlatShade = aFlatN; aDots = vec3(0.0);
      aKFresh = pcTexel(int(aPiece + 0.5), 0).w;
      aCandFresh = pcTexel(int(aPiece + 0.5), 1).w;
      return;
    }
    if (surf == 4) {
      aC0 = midA + waA * hwA + ubA * htA;
      aC1 = midA + waA * hwA - ubA * htA;
      aC2 = midA - waA * hwA - ubA * htA;
      aC3 = midA - waA * hwA + ubA * htA;
      aFlatN = stickFaceN(-tvA);
      aNA = aFlatN; aNB = aFlatN; aTA = tvA; aTB = tvA;
      aFlatShade = aFlatN; aDots = vec3(0.0);
      aKFresh = pcTexel(int(aPiece + 0.5), 0).w;
      aCandFresh = pcTexel(int(aPiece + 0.5), 1).w;
      return;
    }
    vec4 b0 = stTexel(k + 1, 0);   vec4 b1 = stTexel(k + 1, 1);
    vec4 b2 = stTexel(k + 1, 2);   vec4 b3 = stTexel(k + 1, 3);
    vec3 midB = b0.xyz; float hwB = b0.w;
    vec3 ubB  = b1.xyz; float htB = b1.w;
    vec3 waB  = b2.xyz; vec3 tvB  = b3.xyz;
    if (surf == 7) {
      aC0 = midA + waA * hwA + ubA * htA;
      aC1 = midA - waA * hwA + ubA * htA;
      aC2 = midB - waB * hwB + ubB * htB;
      aC3 = midB + waB * hwB + ubB * htB;
      aFlatN = stickFaceN(ubA);
      aNA = aFlatN; aNB = aFlatN; aTA = tvA; aTB = tvB;
      aFlatShade = aFlatN; aDots = vec3(0.0);
      aKFresh = pcTexel(int(aPiece + 0.5), 0).w;
      aCandFresh = pcTexel(int(aPiece + 0.5), 1).w;
      return;
    }
    if (surf == 8) {
      aC0 = midA - waA * hwA + ubA * htA;
      aC1 = midA - waA * hwA - ubA * htA;
      aC2 = midB - waB * hwB - ubB * htB;
      aC3 = midB - waB * hwB + ubB * htB;
      aFlatN = stickFaceN(-waA);
      aNA = aFlatN; aNB = aFlatN; aTA = tvA; aTB = tvB;
      aFlatShade = aFlatN; aDots = vec3(0.0);
      aKFresh = pcTexel(int(aPiece + 0.5), 0).w;
      aCandFresh = pcTexel(int(aPiece + 0.5), 1).w;
      return;
    }
    if (surf == 9) {
      aC0 = midA - waA * hwA - ubA * htA;
      aC1 = midA + waA * hwA - ubA * htA;
      aC2 = midB + waB * hwB - ubB * htB;
      aC3 = midB - waB * hwB - ubB * htB;
      aFlatN = stickFaceN(-ubA);
      aNA = aFlatN; aNB = aFlatN; aTA = tvA; aTB = tvB;
      aFlatShade = aFlatN; aDots = vec3(0.0);
      aKFresh = pcTexel(int(aPiece + 0.5), 0).w;
      aCandFresh = pcTexel(int(aPiece + 0.5), 1).w;
      return;
    }
    if (surf == 10) {
      aC0 = midA + waA * hwA - ubA * htA;
      aC1 = midA + waA * hwA + ubA * htA;
      aC2 = midB + waB * hwB + ubB * htB;
      aC3 = midB + waB * hwB - ubB * htB;
      aFlatN = stickFaceN(waA);
      aNA = aFlatN; aNB = aFlatN; aTA = tvA; aTB = tvB;
      aFlatShade = aFlatN; aDots = vec3(0.0);
      aKFresh = pcTexel(int(aPiece + 0.5), 0).w;
      aCandFresh = pcTexel(int(aPiece + 0.5), 1).w;
      return;
    }
    return;
  }
  vec4 b0 = stTexel(k + 1, 0);   vec4 b1 = stTexel(k + 1, 1);
  vec4 b2 = stTexel(k + 1, 2);   vec4 b3 = stTexel(k + 1, 3);
  vec3 midB = b0.xyz; float hwB = b0.w;
  vec3 ubB  = b1.xyz; float htB = b1.w;
  vec3 waB  = b2.xyz; vec3 tvB  = b3.xyz;
  // WHICH TWO OF THE FOUR CORNER CURVES THIS SURFACE RUNS ALONG, as signs on
  // the width and thickness axes. facesOf's table, transcribed:
  //   0: Lp,Rp   1: Lm,Rm   2: Lp,Lm   3: Rp,Rm
  vec2 sA; vec2 sB;
  if (surf == 0)      { sA = vec2( 1.0,  1.0); sB = vec2(-1.0,  1.0); }
  else if (surf == 1) { sA = vec2( 1.0, -1.0); sB = vec2(-1.0, -1.0); }
  else if (surf == 2) { sA = vec2( 1.0,  1.0); sB = vec2( 1.0, -1.0); }
  else                { sA = vec2(-1.0,  1.0); sB = vec2(-1.0, -1.0); }
  // q = [A[k], B[k], B[k+1], A[k+1]] - corners 0 and 1 at the near station,
  // 2 and 3 at the far one, which is the split VS3D's frame pick already uses.
  aC0 = midA + waA * (hwA * sA.x) + ubA * (htA * sA.y);
  aC1 = midA + waA * (hwA * sB.x) + ubA * (htA * sB.y);
  aC2 = midB + waB * (hwB * sB.x) + ubB * (htB * sB.y);
  aC3 = midB + waB * (hwB * sA.x) + ubB * (htB * sA.y);
  bool broad = (surf < 2);
  // 🔴 ONE SIGN, USED TWO WAYS. buildMeshPart's sideSign is -1 on surface 2,
  // and the frame's w is stored NEGATED - R - L runs along -wa - so the shading
  // normal is sideSign * w = -sideSign * wa while the flat normal is
  // sideSign * wMean, which is already in the w convention. Deriving both from
  // one sign got the second flipped: a unit vector exactly 2.0 from the right
  // one, every width band lit from inside the ribbon.
  float sideSign = (surf == 2) ? -1.0 : 1.0;
  aNA = broad ? ubA : (waA * -sideSign);
  aNB = broad ? ubB : (waB * -sideSign);
  aTA = tvA;
  aTB = tvB;
  // The outward normal is the shading normal flipped by which side this is;
  // aFlags0.y is the top flag, read here rather than after main unpacks it.
  aFlatN = (broad && aFlags0.y < 0.5) ? -aNA : aNA;
  int pc = int(aPiece + 0.5);
  vec3 nMean = pcTexel(pc, 0).xyz;
  vec3 wMean = pcTexel(pc, 1).xyz;
  vec3 fShade = broad ? nMean : (wMean * sideSign);
  if (broad && aFlags0.y < 0.5 && aFlags0.w > 0.5) fShade = -fShade;
  aFlatShade = fShade;
  aKFresh = pcTexel(pc, 0).w;
  aCandFresh = pcTexel(pc, 1).w;
  // 🔴 THE CAPTURED DOTS ARE NOT REBUILT, AND uExact IS THE ONLY READER. They
  // are this frame's lighting already dotted at the capture view; the shader
  // computes its own from the frames for every other path. A station table has
  // no capture view to speak of, so uExact must stay off on this path.
  aDots = vec3(0.0);
}
`;
    const mainAt = 'void main() {\n';
    if (out.indexOf(mainAt) < 0) throw new Error('VS3D has no main to enter');
    out = out.replace(mainAt, block + mainAt + '  buildFromStations();\n');
    // ...and aK comes from the piece texture rather than the instance row. It
    // is the one value in aFlags0 that is geometry rather than topology.
    const kLine = 'float aK = aFlags0.x,';
    if (out.indexOf(kLine) < 0) throw new Error('VS3D no longer reads aK from aFlags0.x');
    out = out.replace(kLine, 'float aK = aKFresh,');
    // ...and the two-tone CANDIDACY the same way, for the same reason. The row
    // bakes `colMode` 3 for a Richardson helix's broad faces, and which pieces
    // are helices is the ASSIGNMENT - so on a frame whose letters have drifted
    // since the build, the row names the wrong pieces. The piece texture is
    // rewritten every frame and carries the answer in its spare slot.
    //
    // A SIDE face is never a candidate whatever its piece is (`!isSide` in
    // facesOf), and a piece that has STOPPED being one falls back to 0 - the
    // value the else branch there would have produced, since 1 and 2 both
    // require a palette slot the candidate branch does not take.
    // 🔴 THE ANCHOR IS THE WHOLE DECLARATION, because the substitution is a
    // STATEMENT plus a declaration and the old anchor sat INSIDE one:
    // `float aPal = aFlags2.x, aColMode = aFlags2.y;`. Replacing the second
    // half with anything that declares its own variable produced
    // `float aPal = aFlags2.x, float aCandBits = ...` and the program stopped
    // linking - "0:221: 'float' : syntax error" - which tests/station_shader.py
    // says out loud and every pixel probe downstream reports as a picture that
    // moved by 15%.
    const cLine = 'float aPal = aFlags2.x, aColMode = aFlags2.y;';
    if (out.indexOf(cLine) < 0) {
        throw new Error('VS3D no longer declares aPal and aColMode together');
    }
    // ...and BOTH bits of the slot, taken apart here. Bit 1 is the two-tone
    // candidate, which only a broad face can be; bit 2 is the pale side of a
    // Richardson strand or a nucleic rung, which only a side face can be. A
    // piece that has stopped being either falls back to what the row would have
    // said with no palette slot - 0 - and never to the stale 2 or 3 baked into
    // it, which is the whole point of reading them from the piece texture.
    out = out.replace(cLine,
        'float aCandBits = floor(aCandFresh + 0.5);'
        + ' float aPal = aFlags2.x,'
        + ' aColMode = (mod(aCandBits, 2.0) > 0.5 && aSurf < 1.5) ? 3.0'
        + ' : ((mod(floor(aCandBits / 2.0), 2.0) > 0.5 && aSurf > 1.5) ? 2.0'
        + ' : (aFlags2.y > 1.5 ? 0.0 : aFlags2.y));');
    // 🔴 NO BACKTICK SURVIVES INTO THE SHADER, and this has cost two rounds.
    // The GLSL above lives inside a JS template literal, so a backtick anywhere
    // in it - quoting an attribute name in a comment, which is the natural
    // thing to write - ends the string. The failure arrives as "Unexpected
    // identifier" pointing at a word inside a comment, which reads like
    // anything but what it is. Nothing can check this at runtime, because by
    // then the string has already ended; what the check below can catch is the
    // OTHER half of the same mistake, an unbalanced brace or a lost segment.
    if (out.indexOf('buildFromStations();') < 0 || out.indexOf('void main()') < 0) {
        throw new Error('the station shader lost its entry point in assembly');
    }
    return out;
})();

const VS3D_PACKED = (() => {
    let out = VS3D;
    const drop = [
        'in vec3 aC0; in vec3 aC1; in vec3 aC2; in vec3 aC3;\nin vec3 aNA; in vec3 aNB; in vec3 aTA; in vec3 aTB;\nin vec3 aBase;',
        'in vec4 aFlags0;',
        'in vec4 aFlags1;',
        'in vec4 aFlags2;',
        'in vec3 aDots;',
        'in vec3 aFlatN;',
        'in vec3 aFlatShade;',
    ];
    for (const d of drop) {
        if (out.indexOf(d) < 0) {
            throw new Error('VS3D_PACKED missing attr decl: ' + d.slice(0, 40));
        }
        out = out.replace(d, '');
    }
    const hdr = `in vec3 aC0; in vec3 aC1; in vec3 aC2; in vec3 aC3;
in vec4 aNOct; in vec4 aTOct; in vec4 aFOct; in vec4 aDotsK;
in vec4 aBaseIn; in vec4 aBits; in vec2 aIds;
vec3 decOct(vec2 e) {
  vec3 n = vec3(e.xy, 1.0 - abs(e.x) - abs(e.y));
  float t = max(-n.z, 0.0);
  n.xy += vec2(n.x >= 0.0 ? -t : t, n.y >= 0.0 ? -t : t);
  return normalize(n);
}
`;
    const unpack = `void main() {
  vec3 aNA = decOct(aNOct.xy);
  vec3 aNB = decOct(aNOct.zw);
  vec3 aTA = decOct(aTOct.xy);
  vec3 aTB = decOct(aTOct.zw);
  vec3 aFlatN = decOct(aFOct.xy);
  vec3 aFlatShade = decOct(aFOct.zw);
  vec3 aDots = aDotsK.xyz;
  vec3 aBase = aBaseIn.rgb;
  float bx = aBits.x;
  float aTopB = mod(bx, 2.0) > 0.5 ? 1.0 : 0.0;
  float aStickB = mod(floor(bx * 0.5), 2.0) > 0.5 ? 1.0 : 0.0;
  float aSideB = mod(floor(bx * 0.25), 2.0) > 0.5 ? 1.0 : 0.0;
  float aCapB = mod(floor(bx * 0.125), 2.0) > 0.5 ? 1.0 : 0.0;
  float aSheetAB = mod(floor(bx * 0.0625), 2.0) > 0.5 ? 1.0 : 0.0;
  float aSheetBB = mod(floor(bx * 0.03125), 2.0) > 0.5 ? 1.0 : 0.0;
  vec4 aFlags0 = vec4(aDotsK.w, aTopB, aBits.z * 0.01, aStickB);
  vec4 aFlags1 = vec4(aSideB, aCapB, aSheetAB, aIds.x);
  vec4 aFlags2 = vec4(aIds.y, aBaseIn.w, aBits.y, aSheetBB);
`;
    const mainAt = 'void main() {\n';
    if (out.indexOf(mainAt) < 0) throw new Error('VS3D_PACKED missing main');
    return out.replace(mainAt, hdr + unpack);
})();

// GPU HIDDEN-LINE OUTLINE.
//
// The point of difference from the renderer's `zbuf` ink backend, which was
// measured and rejected: that one keeps the analytic pass's shape - ONE binary
// visible/hidden decision per ink segment - and only swaps where the answer
// comes from. Every artefact in docs/archive/PERF_NOTES.md follows from that collapse, which is
// why supersampling the depth buffer made churn WORSE (4.74 -> 5.49) instead of
// better. You cannot supersample away a decision that was already reduced to
// one bit per segment.
//
// Here there is no query and no segment-level decision. The edge is real
// geometry and the depth test runs per FRAGMENT, so a line slides out from
// behind an occluder pixel by pixel. The failure mode changes from a segment
// blinking to a line stippling where it grazes its own surface, and stippling
// is what the depth bias (and later an ID buffer) is for.
//
// One instanced quad per edge; 6 vertices from gl_VertexID, no quad buffer.
const VSINK = `#version 300 es
precision highp float;
in vec3 aP0; in vec3 aP1; in vec3 aN0; in vec3 aN1; in float aAlways;
in float aEdgeStick;    // bit 1 = belongs to a stick, bit 2 = extreme-corner rule
in float aEdgePal;      // its palette slot, for the Ink tint
// THE COLOUR THE FACE WAS BUILT WITH, and a width multiplier. A slot is not
// always available: a prim whose colour did not come from the palette reports none
// (ss mode, any per-residue override), and the tint then had nothing to tint
// with, so the whole backbone inked black while side chains - which always
// carry a slot - tinted. This is the fallback, and it is also what lets a
// CONTACT ride through this same pass: a contact is an edge with its own colour
// and its own weight that is always drawn.
in vec3 aEdgeCol;
// 0 = an outline, and takes uWidth. Otherwise a stroke width in ANGSTROM,
// which uScale turns into device pixels - so it follows the zoom and the
// device ratio the way the geometry does, and the perspective factor the way
// the 2D pass does.
in float aEdgeW;
// WHOSE RESIDUE THIS EDGE OUTLINES, or -1 for an edge that belongs to none -
// a contact, which is annotation laid across the chain. The same coverage
// texture the fills are tested against, so an outline fades with the fill it
// draws the edge of rather than standing over a ghost at full strength.
in float aEdgeRes;
uniform sampler2D uVis;
uniform float uVisW, uVisN;
out vec3 vInk;
out float vFade;
out float vZv;        // view z, for the clip slab in the fragment
uniform mat3 uRot; uniform vec2 uSize, uZRange, uShadeRange;
uniform float uScale, uWidth, uBias, uPersp, uFL;
uniform vec3 uShift;            // see VS3D - the view centre's move since capture
uniform float uShowRibbon, uShowSticks;
uniform sampler2D uPal;
uniform float uPalW;
// the Ink control: 0 = black, 1 = the element's own colour at 0.7
uniform float uInkTint, uInkBase, uInkFloor, uBiasMax;
// how near zero a cross product counts as a handoff (see pairDraw)
uniform float uHandoff;
uniform vec3 uPaperInk;
vec2 toPx(vec3 v) {
    float pe = uPersp > 0.5 ? uFL / max(0.1, uFL - v.z) : 1.0;
    return vec2(uSize.x * 0.5 + v.x * uScale * pe, uSize.y * 0.5 - v.y * uScale * pe);
}
// facing, against the view vector at that point - (0,0,1) under ortho
bool faces(vec3 n, vec3 at) {
    vec3 vd = uPersp > 0.5 ? normalize(vec3(-at.x, -at.y, uFL - at.z)) : vec3(0.0, 0.0, 1.0);
    return dot(n, vd) > 0.0;
}
void main() {
  vInk = vec3(0.0);          // set on every path: an early return still runs
  // ...and so does this: a varying the fragment reads and a path leaves unset
  // is whatever was in the register.
  vFade = 1.0;
  if (aAlways < -0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float aStickBit = mod(aEdgeStick, 2.0) > 0.5 ? 1.0 : 0.0;
  if ((aStickBit > 0.5 ? uShowSticks : uShowRibbon) < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // hidden class: no outline either
    return;
  }
  if (uVisW > 0.5 && aEdgeRes >= 0.0) {
    int w = int(uVisW);
    int ri = clamp(int(aEdgeRes + 0.5), 0, int(uVisN) - 1);
    float cover = texelFetch(uVis, ivec2(ri % w, ri / w), 0).r;
    if (cover <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vFade = cover;
  }
  float aOuter = mod(floor(aEdgeStick / 2.0), 2.0) > 0.5 ? 1.0 : 0.0;
  vec3 r0 = uRot * aN0;
  vec3 r1 = uRot * aN1;
  vec3 v0, v1, mid;
  bool draw = true;
  if (uPersp < 0.5 && aAlways <= 1.5 && aOuter < 0.5) {
    if ((r0.z > 0.0) == (r1.z > 0.0)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    v0 = uRot * (aP0 + uShift);
    v1 = uRot * (aP1 + uShift);
    mid = (v0 + v1) * 0.5;
  } else if (uPersp < 0.5 && aAlways > 1.5 && aAlways <= 2.5) {
    if (!(r0.z > 0.0 || r1.z > 0.0)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    v0 = uRot * (aP0 + uShift);
    v1 = uRot * (aP1 + uShift);
    mid = (v0 + v1) * 0.5;
  } else {
    v0 = uRot * (aP0 + uShift);
    v1 = uRot * (aP1 + uShift);
    mid = (v0 + v1) * 0.5;
    if (aAlways <= 1.5) {
      bool f0 = faces(r0, mid);
      bool f1 = faces(r1, mid);
      if (aOuter > 0.5) {
        vec3 eDir = v1 - v0;
        float c0 = eDir.x * r0.y - eDir.y * r0.x;
        float c1 = eDir.x * r1.y - eDir.y * r1.x;
        float m0 = abs(c0), m1 = abs(c1);
        bool handoff = min(m0, m1) <= uHandoff * max(m0, m1);
        float eL = length(eDir.xy);
        bool usable = min(m0, m1) > 0.15 * max(1e-6, eL);
        draw = usable ? ((c0 * c1 > 0.0) || handoff) : (f0 != f1);
      } else {
        draw = (f0 != f1);
      }
    } else if (aAlways <= 2.5) {
      draw = faces(r0, mid) || faces(r1, mid);
    }
    if (!draw) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // clipped, no fragments at all
      return;
    }
  }
  vec2 s0 = toPx(v0);
  vec2 s1 = toPx(v1);
  vec2 d = s1 - s0;
  float L = length(d);
  vec2 dir = L > 1e-6 ? d / L : vec2(1.0, 0.0);
  float peW = uPersp > 0.5 ? uFL / max(0.1, uFL - mid.z) : 1.0;
  // a contact's ink BORDER is its core plus one outline width, which is what
  // the 2D pass strokes underneath it
  // the contact BORDER (4) is its core plus one outline width; the test is
  // bounded because 5 is an ordinary outline and must not collect it
  bool isContact = aAlways > 2.5 && aAlways < 4.5;
  float w = aEdgeW > 0.0
      ? max(0.5, aEdgeW * uScale * peW) + (aAlways > 3.5 && isContact ? uWidth : 0.0)
      : uWidth;
  vec2 perp = vec2(-dir.y, dir.x) * (w * 0.5);
  // drawn with an index buffer, so gl_VertexID IS the corner (see quadIdx)
  int c = gl_VertexID;
  bool far = (c == 1 || c == 2);
  vec2 p = far ? s1 : s0;
  p += (c >= 2) ? perp : -perp;
  // half a width of overshoot at each end, so consecutive edges of one strip
  // meet instead of leaving a notch at every station.
  //
  // NOT ON A STROKE. That overshoot exists because an outline turns corners
  // between segments; a contact does not turn, its pieces are collinear and
  // abut exactly, so butt ends meet with no notch to fill. Extending them
  // instead pushes the contact HALF A WIDTH past each of the two CAs it names -
  // and the width follows the zoom and the perspective, so that overhang
  // breathes as the view moves, which reads as the ends not sitting on the
  // residues. A contact should stop where it stops.
  // ...and only a CONTACT gives up the overshoot. A double-sided edge is an
  // outline like any other: it turns corners between segments, so without the
  // overshoot every station leaves a notch.
  float over = isContact ? 0.0 : (w * 0.5);
  p += dir * (far ? over : -over);
  float zv = far ? v1.z : v0.z;
  // ...and the clip slab reads the same depth this vertex is placed at, so an
  // outline crossing the plane is cut at it rather than dropping whole
  vZv = zv;
  vec2 ndc = vec2(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0);
  float t01 = (zv - uZRange.x) / max(1e-6, uZRange.y - uZRange.x);

  // BIAS SCALED BY WIDTH AND SLOPE, which is what stops the zigzag.
  //
  // The line is a screen-space quad straddling the edge, so half its width lies
  // OVER one of the two faces - at that face's depth, which is why it z-fights
  // at all. How much depth that half spans depends on two things the shader
  // already knows: how wide the line is, and how steeply the face recedes.
  //
  // On a face with normal n, moving one pixel sideways changes view depth by
  // |n.xy| / |n.z| / uScale. A constant bias therefore over-corrects a
  // face-on surface and under-corrects a grazing one, and under-correction
  // eats the quad in a slope-dependent pattern - a line that alternates
  // between drawn and missing along its length, which is the zigzag.
  //
  // The steeper of the two faces is the one to satisfy. |n.z| is floored
  // because a face exactly edge-on wants infinite bias and cannot have it.
  float sl0 = length(r0.xy) / max(0.08, abs(r0.z));
  float sl1 = length(r1.xy) / max(0.08, abs(r1.z));
  float slope = max(sl0, sl1);
  float dz = (w * 0.5 / max(1e-6, uScale)) * slope;   // in view units
  // the depth range maps to 2.0 of clip z, so convert before applying it
  float slopeBias = 2.0 * dz / max(1e-6, uZRange.y - uZRange.x);
  // AND CAP IT. A grazing face recedes arbitrarily fast, so the correction it
  // asks for is unbounded - and a line pushed that far forward stops being
  // hidden by anything, which surfaces interior edges the drawing should not
  // have. Capping the RESULT rather than the slope is what bounds the damage:
  // the cap is in clip depth, so it says directly how far in front of its own
  // surface a line may ever sit.
  slopeBias = min(slopeBias, uBiasMax);
  gl_Position = vec4(ndc, 1.0 - 2.0 * t01 - uBias - slopeBias, 1.0);

  // THE INK COLOUR, ported from inkColor():
  //     f  = inkFloor + (1 - inkFloor) * near        (the same depth fade the
  //                                                   fills get, so a faded
  //                                                   structure does not read
  //                                                   as a dark wireframe over
  //                                                   ghost geometry)
  //     ch = (tint == 0 ? INK_BASE : v * 0.7 * tint) * f + PAPER * (1 - f)
  //
  // Note the black term is DROPPED once the tint is non-zero - it is not a mix
  // between black and the colour, it is the colour scaled by 0.7 * tint. At
  // 0.5 an outline is a dark version of its own element rather than a grey.
  vec3 elem = aEdgeCol;
  bool core = aAlways > 2.5 && aAlways < 3.5;
  if (!core && uInkTint > 0.0 && uPalW > 0.5 && aEdgePal >= 0.0) {
    int pi = int(aEdgePal + 0.5);
    int pw = int(uPalW);
    elem = texelFetch(uPal, ivec2(pi % pw, pi / pw), 0).rgb * 255.0;
  }
  float f = 1.0;
  if (!core && uInkFloor < 1.0) {
    float tShade = (((v0.z + v1.z) * 0.5) - uShadeRange.x)
        / max(1e-6, uShadeRange.y - uShadeRange.x);
    f = uInkFloor + (1.0 - uInkFloor) * tShade;
  }
  vec3 ink = core ? aEdgeCol
      : (uInkTint <= 0.0 ? vec3(uInkBase) : elem * 0.7 * uInkTint);
  vInk = (f < 1.0 ? (ink * f + uPaperInk * (1.0 - f)) : ink) / 255.0;
}`;

const VSINK_PACKED = (() => {
    let out = VSINK;
    const drop = [
        'in vec3 aP0; in vec3 aP1; in vec3 aN0; in vec3 aN1; in float aAlways;',
        'in float aEdgeStick;',
        'in float aEdgePal;',
        'in vec3 aEdgeCol;',
        'in float aEdgeW;',
        'in float aEdgeRes;',
    ];
    for (const d of drop) {
        if (out.indexOf(d) < 0) {
            throw new Error('VSINK_PACKED missing attr decl: ' + d.slice(0, 40));
        }
        out = out.replace(d, '');
    }
    const hdr = `in vec3 aP0; in vec3 aP1;
in vec4 aN0In; in vec4 aN1In;
in vec2 aEdgeIds; in vec4 aEdgeColFlags; in float aEdgeW;
`;
    const unpack = `void main() {
  vec3 aN0 = aN0In.xyz;
  vec3 aN1 = aN1In.xyz;
  float aEdgeRes = aEdgeIds.x;
  float aEdgePal = aEdgeIds.y;
  vec3 aEdgeCol = aEdgeColFlags.rgb;
  float ew = aEdgeColFlags.w;
  float aAlways = mod(ew, 8.0) - 1.0;
  float aEdgeStick = mod(floor(ew * 0.125), 4.0);
`;
    const mainAt = 'void main() {\n';
    if (out.indexOf(mainAt) < 0) throw new Error('VSINK_PACKED missing main');
    return out.replace(mainAt, hdr + unpack);
})();

/* ======================================================= THE TUBE STYLE
 * A different drawing and a much simpler one. Where the cartoon builds a mesh
 * of ribbon slabs, the tube style is one CAPSULE per segment: the 2D pass
 * strokes a thick round-capped line between two projected positions and fills a
 * disc at each end. So there is nothing to capture and nothing to unproject -
 * the geometry IS the coordinates, and the whole port is one instanced quad per
 * segment with the capsule solved in the fragment shader.
 *
 * WHAT THE GPU DOES DIFFERENTLY, and it is the reason to do this at all: the 2D
 * pass has no depth buffer, so it sorts segments back to front and paints them
 * whole. Two tubes that genuinely cross therefore have to pick a winner, and
 * the loser passes behind at the crossing even where it should emerge in front.
 * Writing gl_FragDepth from the capsule's own surface makes them intersect.
 *
 * WHAT IT DOES NOT DO IS DECIDE THE COLOUR. The tube's shading is screen-space
 * occlusion - every segment darkened by whatever lies in front of it - which is
 * core/mol.js's own calculation, cached and recomputed when a gesture settles
 * rather than per frame. The colour arrives here already shaded, one per
 * segment, and is re-uploaded when that cache is rebuilt. During a drag there is
 * nothing to upload and the frame is one draw call.
 */
const VSTUBE = `#version 300 es
precision highp float;
in vec3 aP0;            // the segment's two ends, MODEL space
in vec3 aP1;
in float aRad;          // its radius in ANGSTROM, so it follows zoom like the rest
in vec3 aTCol;          // near-half colour, already shaded, 0..255
in float aTColB;        // far-half colour, packed r*65536 + g*256 + b
// 1 = this end is a free end of the chain, 0 = the next segment continues it
in float aCapA, aCapB;
// WHAT COLOUR THE BALL AT EACH END IS, packed as r*65536 + g*256 + b. At a
// joint both segments carry the SAME one - the owner's - see buildTube.
in vec2 aJCol;
// 1 = annotation (a contact): the 2D pass excludes these from shading
in float aNoAO;
// THE TWO POSITIONS THIS SEGMENT RUNS BETWEEN, and the per-residue coverage
// texture they index - the same texel the cartoon's fills are tested against,
// read here so a ghosted selection fades the tube too. Averaged over the two
// ends, so a segment between a faded residue and a solid one is half faded
// rather than snapping to whichever end happened to be written first.
in float aResA, aResB;
uniform sampler2D uVis;
uniform float uVisW, uVisN;
uniform float uStateOn;
uniform vec4 uHoverTint, uSelectTint, uDimTint;
out float vFade;
uniform mat3 uRot;
uniform vec2 uSize;
uniform vec2 uZRange;
uniform float uScale, uPersp, uFL;
// WHERE THE VIEW IS CENTRED, as an offset from the centre the instances were
// built about - model space, so it goes in before the rotation. Orient moves
// the centre onto a selection; without this the tube stays framed on the
// coordinate mean it was built around. Zero on every frame that has not
// moved it. Same idea and same name as VS3D's.
uniform vec3 uShift;
// extra radius in DISPLAY pixels, and a depth push, for the outline pass
uniform float uGrowPx, uPushZ, uRatio;
uniform float uDepthCue;   // per-segment depth darkening, the flat cue
out vec2 vA, vB;        // the ends in device pixels
out float vRpx;         // the radius actually DRAWN, in device pixels
// ...and the tube's own radius, which is not the same thing on the outline pass.
// The capsule's depth comes from its surface, and a grown radius bulges further
// toward the eye - by far more than the depth push meant to keep the outline
// behind its own fill, so the outline won everywhere and the whole drawing came
// out at 0.7. The halo is a flat skirt around the TRUE tube, not a fatter tube.
out float vRfill;
out float vZA, vZB;     // view-space depth at each end
out vec3 vTCol, vTColB;
out vec3 vJColA, vJColB;
out float vCapA, vCapB;
out float vNoAO;
void main() {
  vec3 a = uRot * (aP0 + uShift);
  vec3 b = uRot * (aP1 + uShift);
  float peA = uPersp > 0.5 ? uFL / max(0.1, uFL - a.z) : 1.0;
  float peB = uPersp > 0.5 ? uFL / max(0.1, uFL - b.z) : 1.0;
  vA = vec2(uSize.x * 0.5 + a.x * uScale * peA, uSize.y * 0.5 - a.y * uScale * peA);
  vB = vec2(uSize.x * 0.5 + b.x * uScale * peB, uSize.y * 0.5 - b.y * uScale * peB);
  vZA = a.z; vZB = b.z;
  vCapA = aCapA; vCapB = aCapB; vNoAO = aNoAO;
  // THIS SEGMENT'S COVERAGE, from the two residues it runs between. The same
  // texel VS3D reads, through the same clamp: an out-of-range texelFetch
  // returns 0, which reads as hidden, so a stray index must not delete
  // geometry. A contact is annotation laid across the chain and keeps its own
  // ends, so it is not ghosted with the residues it happens to touch.
  vFade = 1.0;
  int stA = 0, stB = 0;
  if (uVisW > 0.5 && aNoAO < 0.5) {
    int w = int(uVisW);
    int ra = clamp(int(aResA + 0.5), 0, int(uVisN) - 1);
    int rb = clamp(int(aResB + 0.5), 0, int(uVisN) - 1);
    vec2 va = texelFetch(uVis, ivec2(ra % w, ra / w), 0).rg;
    vec2 vb = texelFetch(uVis, ivec2(rb % w, rb / w), 0).rg;
    vFade = (va.r + vb.r) * 0.5;
    // ...and a segment with nothing left of it is dropped outright rather than
    // dithered down to no pixels, which is what the fills do at zero.
    if (vFade <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    if (uStateOn > 0.5) {
      stA = int(floor(va.g * 255.0 + 0.5));
      stB = int(floor(vb.g * 255.0 + 0.5));
    }
  }
  vJColA = vec3(floor(aJCol.x / 65536.0),
      floor(mod(aJCol.x / 256.0, 256.0)), floor(mod(aJCol.x, 256.0))) / 255.0;
  vJColB = vec3(floor(aJCol.y / 65536.0),
      floor(mod(aJCol.y / 256.0, 256.0)), floor(mod(aJCol.y, 256.0))) / 255.0;
  if (uStateOn > 0.5) {
    if (stA > 0) {
      if ((stA & 1) != 0) vJColA = mix(vJColA, uDimTint.rgb, uDimTint.a);
      if ((stA & 2) != 0) vJColA = mix(vJColA, uSelectTint.rgb, uSelectTint.a);
      if ((stA & 4) != 0) vJColA = mix(vJColA, uHoverTint.rgb, uHoverTint.a);
    }
    if (stB > 0) {
      if ((stB & 1) != 0) vJColB = mix(vJColB, uDimTint.rgb, uDimTint.a);
      if ((stB & 2) != 0) vJColB = mix(vJColB, uSelectTint.rgb, uSelectTint.a);
      if ((stB & 4) != 0) vJColB = mix(vJColB, uHoverTint.rgb, uHoverTint.a);
    }
  }
  // ONE TONE PER SEGMENT, and that is the point. The style is flat segments
  // with a dark rim, not lit tubes: the shading has to be constant across a
  // capsule or it stops reading as a flat mark. So the depth cue is computed
  // HERE, per instance, from the segment's own midpoint - free, and it cannot
  // vary across the fragment the way a surface normal does.
  //
  // It replaces the 2D pass's screen-space occlusion, which is a better cue and
  // costs ~90% of the frame (9FOG: 67 ms with, 6.8 ms without). This is the
  // cheap half of that idea: things further away are darker.
  float zMid = (a.z + b.z) * 0.5;
  float near01 = clamp((zMid - uZRange.x) / max(1e-6, uZRange.y - uZRange.x), 0.0, 1.0);
  float cue = uDepthCue > 0.5 ? (0.74 + 0.26 * near01) : 1.0;
  vTCol = (aTCol / 255.0) * cue;
  vTColB = (vec3(floor(aTColB / 65536.0),
      floor(mod(aTColB / 256.0, 256.0)), floor(mod(aTColB, 256.0))) / 255.0) * cue;
  if (uStateOn > 0.5 && aNoAO < 0.5) {
    if (stA > 0) {
      if ((stA & 1) != 0) vTCol = mix(vTCol, uDimTint.rgb, uDimTint.a);
      if ((stA & 2) != 0) vTCol = mix(vTCol, uSelectTint.rgb, uSelectTint.a);
      if ((stA & 4) != 0) vTCol = mix(vTCol, uHoverTint.rgb, uHoverTint.a);
    }
    if (stB > 0) {
      if ((stB & 1) != 0) vTColB = mix(vTColB, uDimTint.rgb, uDimTint.a);
      if ((stB & 2) != 0) vTColB = mix(vTColB, uSelectTint.rgb, uSelectTint.a);
      if ((stB & 4) != 0) vTColB = mix(vTColB, uHoverTint.rgb, uHoverTint.a);
    }
  }
  // THE RADIUS FOLLOWS THE PERSPECTIVE, averaged over the segment, which is
  // what the 2D pass does: it scales the stroke by the mean of its two ends'
  // perspective factors rather than per pixel.
  float pe = (peA + peB) * 0.5;
  vRfill = aRad * uScale * pe;
  // A PLUGIN'S CAPSULE THAT ASKED FOR NO INK (annotation slot 2) grows no
  // skirt: the outline and the fill are ONE pass that picks per fragment, so
  // the rim is taken away by giving it no width - dropping the instance would
  // leave the prepass's depth with nothing drawn over it, a paper-white hole.
  vRpx = vRfill + (aNoAO > 1.5 ? 0.0 : uGrowPx * uRatio);
  // A QUAD THAT COVERS THE CAPSULE: along the segment, extended by the radius
  // at each end so the round caps are inside it, and half a radius wider than
  // the tube on each side.
  vec2 d = vB - vA;
  float L = length(d);
  vec2 t = L > 1e-6 ? d / L : vec2(1.0, 0.0);
  vec2 n = vec2(-t.y, t.x);
  // drawn with an index buffer, so gl_VertexID IS the corner (see quadIdx)
  int c = gl_VertexID;
  float along = (c == 0 || c == 3) ? -vRpx : L + vRpx;
  float across = (c == 0 || c == 1) ? -vRpx : vRpx;
  vec2 p = vA + t * along + n * across;
  vec2 ndc = vec2(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0);
  // A CONSERVATIVE DEPTH FOR THE QUAD, WHICH IS WHAT BUYS BACK EARLY-Z.
  //
  // This used to be 0 - the quad sat at the middle of the depth range and the
  // fragment shader wrote the real depth. Writing gl_FragDepth switches off
  // early depth rejection on every GPU, so at a capsid's depth complexity every
  // layer of every capsule ran the full fragment shader whether it could be
  // seen or not. That is what made the draw 58 ms on 3J3Q.
  //
  // Declaring the fragment depth depth_greater gives the hardware permission
  // to reject against the POLYGON's depth first, and the promise it needs is
  // that the shader's depth is never nearer than this one. So the quad is
  // placed at the nearest point the capsule can reach: the nearer end's axis,
  // plus a radius for the bulge. Every fragment's own zSurf is at or behind it
  // by construction, and uPushZ only ever pushes further back.
  float zNear = max(vZA, vZB) + aRad;
  float tNear = clamp((zNear - uZRange.x) / max(1.0e-6, uZRange.y - uZRange.x),
                      0.0, 1.0);
  gl_Position = vec4(ndc, 1.0 - 2.0 * tNear, 1.0);
}`;

// A FULL-SCREEN TRIANGLE with no attributes at all - gl_VertexID is enough,
// and it keeps the tube's instanced attribute state from having to be torn
// down and rebuilt around the occlusion pass.
const VSQUAD = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// SCREEN-SPACE OCCLUSION, and the reason it exists rather than the CPU pass.
//
// The 2D renderer shades a segment by testing it against every other segment
// in front of it: two nested loops over the visible list, a grid above a size
// threshold. It is the single most expensive thing in the style - on 9FOG it
// is ~90% of the frame - and it grows with the structure, which is the wrong
// direction when the whole point of the GPU path is 3J3Q.
//
// The kernels below are the CPU's, unchanged: a rational stand-in for a
// sigmoid, c^2 / (c^2 + d^2 * 2), summed for shadow and maxed for tint, with
// the same cutoffs derived from the same reference bond lengths. What changes
// is WHAT IS SUMMED OVER. The CPU sums over segments; this sums over samples
// of the depth field the capsules just wrote, so the cost is a function of the
// number of PIXELS and not of the number of segments. Ten thousand segments
// cost exactly what five hundred do.
//
// Two consequences worth naming, because they are visible:
//
//  - It is better at crossings. The CPU compares segment CENTRES, so where one
//    strand passes over another the shadow is attributed to the whole segment
//    and the crossing softens into a general darkening. Sampling the depth
//    field puts the darkening where the strands actually cross, and the two
//    read as two, which is the thing a tube drawing has to get right.
//  - It only sees the front-most surface along each ray, where the CPU counts
//    every segment behind it too. That undercounts burial by a roughly
//    constant factor, which is what uDensity absorbs.
// THE MATCHING RESOLVE. A 4x4 box, which is exactly the period of the
// interleaved rotation above, so every output pixel averages one full set of
// sixteen sample orientations.
//
// It is depth-weighted, and that is not a refinement. A plain box would drag
// the dark band from behind a crossing out across the strand in front of it,
// and that halo is what makes screen-space occlusion look dirty. Weighting each
// tap by how near its depth is to the centre's keeps the average inside one
// surface: smooth along a tube, hard where one passes over another - which is
// the one place the drawing needs an edge.
const FBLUR = `#version 300 es
precision highp float;
uniform sampler2D uAOTex;
uniform sampler2D uZTex;
uniform vec2 uTexel;
uniform vec2 uUVMax;
out vec2 fragAO;
void main() {
  vec2 uvMin = 0.5 * uTexel;
  vec2 uv = clamp(gl_FragCoord.xy * uTexel, uvMin, uUVMax);
  float zc = texture(uZTex, uv).r;
  if (zc < -1.0e8) { fragAO = vec2(1.0, 1.0); return; }
  vec2 acc = vec2(0.0);
  float wsum = 0.0;
  for (int y = -2; y <= 1; y++) {
    for (int x = -2; x <= 1; x++) {
      vec2 uvk = clamp(uv + vec2(float(x), float(y)) * uTexel, uvMin, uUVMax);
      float zn = texture(uZTex, uvk).r;
      if (zn < -1.0e8) continue;
      float w = exp(-abs(zn - zc) * 1.5);
      acc += texture(uAOTex, uvk).rg * w;
      wsum += w;
    }
  }
  fragAO = wsum > 0.0 ? acc / wsum : texture(uAOTex, uv).rg;
}`;

const FSAO = `#version 300 es
precision highp float;
uniform sampler2D uZTex;
uniform vec2 uTexel;           // 1 / size of the depth texture, in pixels
uniform vec2 uUVMax;
uniform float uScale;          // device pixels per Angstrom at pe = 1
uniform float uPersp, uFL;
uniform float uShadowCut, uShadowMax;   // Angstrom, from REF_LENGTHS
uniform float uTintCut, uTintMax;
uniform float uStrength;       // the shadow slider
uniform float uIntensity;      // 0.95, the CPU's per-unit darkening
uniform float uDensity;        // segments per square Angstrom, times the gain
uniform float uSelfBias;       // Angstrom; below this a sample is the same tube
out vec2 fragAO;
const int NS = 28;             // burial: a wide disc, area-uniform
const int NT = 10;             // contact: a tight disc, where crossings live
void main() {
  vec2 uvMin = 0.5 * uTexel;
  vec2 uv = clamp(gl_FragCoord.xy * uTexel, uvMin, uUVMax);
  float zc = texture(uZTex, uv).r;
  if (zc < -1.0e8) { fragAO = vec2(1.0, 1.0); return; }   // paper
  float pe = uPersp > 0.5 ? uFL / max(0.1, uFL - zc) : 1.0;
  float pxPerA = max(1.0e-6, uScale * pe);
  float sc2 = uShadowCut * uShadowCut;
  float tc2 = uTintCut * uTintCut;
  float shadowSum = 0.0;
  float maxTint = 0.0;
  // BURIAL. Radii as sqrt(i/N) so the taps are uniform per unit AREA, which is
  // what lets one tap stand for a fixed patch of the disc and the whole sum be
  // scaled by a single density.
  float wArea = (3.14159265 * uShadowMax * uShadowMax / float(NS)) * uDensity;
  // INTERLEAVED SAMPLING. Twenty-odd taps is a coarse estimate of the disc
  // however they are placed, and placing them at the SAME angles for every
  // pixel makes the error identical across a neighbourhood - it shows up as
  // blotches and facets that look like shading and are not.
  //
  // A random per-pixel rotation fixes that but replaces it with grain, and
  // grain only averages out if you blur far enough to collect a fair sample of
  // rotations - which a small blur does not. So the rotation is not random: it
  // is the pixel's position in a 4x4 block, giving sixteen evenly spaced
  // angles, arranged so that EVERY 4x4 block contains each one exactly once.
  // The 4x4 blur that follows therefore averages a complete, fair set every
  // time, and the estimate lands at 16 x 28 effective taps for the cost of 28.
  ivec2 ip = ivec2(gl_FragCoord.xy) & 3;
  float rot = float(ip.x + (ip.y << 2)) * (6.2831853 / 16.0);
  for (int i = 0; i < NS; i++) {
    float fi = (float(i) + 0.5) / float(NS);
    float ang = float(i) * 2.39996323 + rot;   // golden angle, so no ring pattern
    float rr = sqrt(fi);
    float dA = rr * uShadowMax;
    vec2 off = vec2(cos(ang), sin(ang)) * dA * pxPerA;
    float zs = texture(uZTex, clamp(uv + off * uTexel, uvMin, uUVMax)).r;
    if (zs < -1.0e8) continue;
    float dz = zs - zc;
    if (dz <= uSelfBias) continue;          // behind, or the same tube's bulge
    shadowSum += (sc2 / (sc2 + (dA * dA + dz * dz) * 2.0)) * wArea;
  }
  // CONTACT. The tint cutoff is ~1.9 Angstrom, so this term is only alive
  // within a couple of Angstrom of something in front - which is exactly the
  // pixels beside a crossing. It is a max, not a sum: one occluder is enough.
  for (int i = 0; i < NT; i++) {
    float fi = (float(i) + 0.5) / float(NT);
    float ang = float(i) * 2.39996323 + rot + 1.1;
    float dA = sqrt(fi) * uTintMax;
    vec2 off = vec2(cos(ang), sin(ang)) * dA * pxPerA;
    float zs = texture(uZTex, clamp(uv + off * uTexel, uvMin, uUVMax)).r;
    if (zs < -1.0e8) continue;
    if (zs - zc <= uSelfBias) continue;
    maxTint = max(maxTint, tc2 / (tc2 + dA * dA * 2.0));
  }
  shadowSum = min(shadowSum * uStrength, 12.0);   // MAX_SHADOW_SUM
  fragAO = vec2(pow(uIntensity, shadowSum), 1.0 - maxTint * uStrength);
}`;

const FSTUBE = `#version 300 es
__CONSEXT__
precision highp float;
__CONSDECL__
in vec2 vA, vB;
in float vFade;         // this segment's coverage - see VSTUBE
in float vRpx;
in float vRfill;
in float vZA, vZB;
in vec3 vTCol, vTColB;
in vec3 vJColA, vJColB;
in float vCapA, vCapB;
in float vNoAO;
uniform vec2 uZRange;
uniform float uScale, uPersp, uFL, uPushZ;
${CLIP_GLSL}
// HOW WIDE THE SKIRT IS, in device pixels, and whether there is one at all.
// The vertex shader grows the quad by it; the fragment shader needs it too,
// now that a fragment decides for itself whether it is skirt or fill.
uniform float uGrowPx;
uniform float uSkirtZ;
uniform float uCapZ;
// 1 = a free end keeps its round skirt, 0 = every end is cut square
uniform float uEndCaps;
// the skirt is the fill darkened - the 2D pass's own gap-filler colour
uniform float uDarken;
// 1 = light the capsule per fragment, 0 = flat (the outline skirt)
uniform float uLit;
// THE OCCLUSION, computed on the GPU from a depth prepass rather than on the
// CPU from every pair of segments. uZOnly makes this the prepass itself: the
// shader writes the capsule's view depth in Angstrom instead of a colour.
uniform float uZOnly;
uniform float uUseAO;
uniform vec2 uSizeF;
uniform vec2 uAOTexel;
uniform vec2 uAOUVMax;
uniform sampler2D uAOTex;
out vec4 fragColor;
void main() {
  // THE FRAGMENT'S OWN POSITION, TAKEN FROM gl_FragCoord RATHER THAN
  // INTERPOLATED ACROSS THE QUAD.
  //
  // It used to arrive as a varying, which made it a function of the quad's
  // corners: the same pixel on a differently-sized quad interpolates to a
  // last-bit-different position, and since the bulge is sqrt(r^2 - dist^2),
  // whose slope is unbounded at the silhouette, that becomes a LARGE difference
  // in depth right at a tube's edge. The prepass and the draw both write depth
  // and the draw tests LEQUAL against the prepass, so they have to agree - and
  // with a varying the only way to make them agree was to rasterise the same
  // grown quad in both, which had the prepass shading four times the fragments
  // it kept, at a capsid's outline-to-tube ratio.
  //
  // Read from gl_FragCoord it is the pixel centre, exactly, whatever quad
  // carried the fragment there. The two passes agree by construction and the
  // prepass can go back to the tube's own quad. vA/vB measure y downward from
  // the top, gl_FragCoord upward from the bottom.
  vec2 vPx = vec2(gl_FragCoord.x - uViewportOrg.x, uSizeF.y - (gl_FragCoord.y - uViewportOrg.y));
  // distance to the segment, in pixels, and how far along it the nearest point is
  vec2 d = vB - vA;
  float L2 = dot(d, d);
  float tRaw = L2 > 1e-9 ? dot(vPx - vA, d) / L2 : 0.0;
  float t = clamp(tRaw, 0.0, 1.0);
  vec2 q = vA + d * t;
  float dist = length(vPx - q);
  if (dist > vRpx) discard;              // outside the capsule
  // SKIRT OR FILL, DECIDED PER FRAGMENT INSTEAD OF PER PASS.
  //
  // These were two draws over the same instances: one at the grown radius that
  // discarded everything inside the tube, then one at the true radius. Measured
  // on 4UG0 they were the two most expensive things in the frame by a wide
  // margin - 5.1 ms and 6.3 ms of a 13.6 ms GPU frame - because a capsule quad
  // is mostly overdraw and the shader writes gl_FragDepth, which switches off
  // early-Z, so every fragment of every layer runs in full.
  //
  // The two regions are disjoint by construction: the skirt is dist > vRfill
  // and the fill is dist <= it. Nothing needed them in separate passes except
  // the depth ordering, and that is carried by the depth each writes - the
  // skirt at its tube's nearest point, pushed back by uPushZ so its own fill
  // beats it on a tie - which is per fragment and does not care which draw it
  // arrived in. So the grown quad is rasterised ONCE and each fragment picks.
  bool skirt = dist > vRfill;
  // WHICH CAP THIS FRAGMENT IS BEYOND, if any: 2 a joint cap, 1 a free end,
  // 0 a butt cut. Declared out here because the depth block below needs it
  // too, and a GLSL block scope does not reach it.
  float capKind = 0.0;
  if (tRaw < 0.0) capKind = vCapA;
  else if (tRaw > 1.0) capKind = vCapB;
  // WHY THE OUTLINE STOPS SQUARE IN THE MIDDLE OF A CHAIN.
  // Every segment carries its own rim, so a round cap at a joint draws a dark
  // arc BETWEEN consecutive residues and the backbone reads as a string of
  // sausages rather than one tube. A joint is not an end of anything: the next
  // segment starts exactly there. So on the outline pass the halo is cut off
  // flush at any end another segment continues, and the neighbour's halo takes
  // over from the same plane. Only a genuinely free end - a chain terminus, a
  // break - keeps its round cap. The FILL is always round, which is what
  // closes the wedge on the outside of a bend.
  // This is the 2D pass's rule too (shouldRoundEndpoint / the butt-capped gap
  // filler); the GPU had simply been rounding everything.
  if (skirt) {
    // no outline asked for: the grown radius is the true one and there is no
    // skirt to draw
    if (uGrowPx <= 0.0) discard;
    // OUTLINE MODE 'partial' CUTS EVERY END SQUARE. The 2D pass strokes the rim
    // butt-capped along the segment and only adds the round cap at a free end
    // when the mode is 'full'; this path treated anything that was not 'none'
    // as 'full', so partial came out with rounded outline caps at every chain
    // terminus that the 2D pass does not draw.
    if (tRaw < 0.0 || tRaw > 1.0) {
        if (capKind < 0.5) discard;             // butt cut
        // 3 = round fill, no outline cap. See the builder: that is the state
        // cartoonJointCaps = false asks for, and it has to keep the round FILL
        // or the elbow opens up.
        if (capKind > 2.5) discard;
        // 'partial' drops EVERY round outline cap, joint and free end alike -
        // the 2D pass gates both on outlineMode === 'full', in one branch.
        if (uEndCaps < 0.5) discard;
    }
  }
  // THE SURFACE, not the centre line. A tube is round, so the fragment nearest
  // the eye at distance d from the axis stands proud of it by
  // sqrt(r^2 - dist^2) - in PIXELS, which becomes Angstrom by dividing out the
  // same scale that put it there. Without this the whole capsule sits at its
  // axis depth and two crossing tubes meet as a flat seam instead of one
  // passing over the other.
  float zAxis = mix(vZA, vZB, t);
  float pe = uPersp > 0.5 ? uFL / max(0.1, uFL - zAxis) : 1.0;
  // FROM THE TUBE, NOT FROM THE HALO. Clamped so the skirt outside the tube
  // sits at the tube's own rim depth rather than diving behind it.
  float dIn = min(dist, vRfill);
  float bulgePx = sqrt(max(0.0, vRfill * vRfill - dIn * dIn));
  float zSurf = zAxis + bulgePx / max(1e-6, uScale * pe);
  // THE CLIP SLAB CUTS THE SURFACE, NOT THE AXIS. zSurf is where this fragment
  // of the tube actually is in depth, so a capsule crossing the plane is opened
  // at it - a hole with the tube's own rim - which is what clipping into a
  // tube looks like. Cutting on the axis depth would take whole segments.
  if (clipped(zSurf, vFade)) discard;
  // THE OUTLINE IS A SKIRT OUTSIDE THE TUBE, NOT A FATTER TUBE BEHIND IT.
  // This is the whole of what makes a depth buffer behave like the 2D pass's
  // painter, which strokes each segment's rim and then its fill, in depth
  // order, so a rim covers whatever is behind it and is covered by whatever is
  // in front - and is never in a tie, because order decides.
  //
  // A depth buffer has no order, so the geometry has to avoid the tie instead.
  // Two things went wrong before, and they pull in opposite directions:
  //
  //  - Put the skirt at its own surface depth and it wins over its OWN fill,
  //    printing a dark disc over the tube.
  //  - Sink it behind the tube to stop that, and it starts losing to fills that
  //    are behind the tube but in front of the sunk skirt. That does not remove
  //    a tie, it CHOPS THE RIM UP: what should be one continuous outline
  //    survives only in fragments, and because each fragment is butt-cut square
  //    at the joints, two segments meeting at an angle leave two straight
  //    dashes crossing each other. Those are the crosses at the corners. Deeper
  //    sinking just erases more of the rim - measured, the dark pixels fell
  //    steadily and the crosses never went away.
  //
  // Discarding the part of the skirt that lies inside its own fill removes the
  // conflict at its source: there is then no pixel where a segment's outline
  // and its own fill both want to be, so the skirt can sit at the tube's rim
  // depth and win against everything genuinely behind it. Which it does for
  if (skirt) {
    // ...and the skirt carries the depth of the NEAREST point of the tube it
    // belongs to, not the depth of the rim it sits on.
    //
    // This is the part that took two wrong answers to find. The 2D painter
    // decides coverage per SEGMENT: it strokes a rim, fills it, and moves to
    // the next one, so a nearer segment's rim covers a farther segment
    // outright. A depth buffer decides per PIXEL, and the thing it compares
    // against is the far tube's BULGED surface - which stands up to a radius
    // proud of its axis and can therefore poke in front of the near tube's rim
    // even while the near tube is, as a whole, in front. Wherever it does, one
    // pixel of rim is erased. Strung along a segment that is exactly a rim
    // chopped into dashes, and where two segments meet at an angle the two sets
    // of dashes cross - the crosses at the corners.
    //
    // Giving the skirt zAxis + r makes it as near as its own tube ever gets, so
    // it beats everything its own tube beats and the rim comes back in one
    // piece. uPushZ then settles the exact ties (a joint, where both tubes'
    // front surfaces meet at the shared point) in the fill's favour.
    // HOW FAR TOWARD THE EYE THE SKIRT SITS, as a fraction of the tube's
    // radius, and it is the one number that decides whether the outline is
    // right. Too near and a rim punches through tubes that are in front of it,
    // which is ink the 2D pass does not draw; too far and other tubes' bulges
    // beat it and the rim breaks into dashes, which is ink the 2D pass does
    // draw and this one loses.
    // A JOINT CAP SITS AT THE JOINT'S OWN AXIS, not proud of it.
    //
    // The disc is centred on a position two tubes share, so both of their
    // fills bulge up to a full radius in front of it there - and that is
    // exactly what should hide it. At the axis it survives only where neither
    // fill reaches: outside the elbow, which is where the 2D pass's disc
    // survives too. Given the side bands' uSkirtZ it would instead print
    // across the joint, which is the artefact this whole thing has to avoid.
    float sz = (capKind > 1.5) ? uCapZ : uSkirtZ;
    zSurf = zAxis + sz * vRfill / max(1e-6, uScale * pe);
  }
  float t01 = (zSurf - uZRange.x) / max(1e-6, uZRange.y - uZRange.x);
  // NDC z is 1 - 2*t01, the same mapping the other programs put in gl_Position,
  // and the depth buffer wants (z + 1) / 2 - which is 1 - t01. Clamping the NDC
  // value to 0..1 BEFORE that conversion, as this did, throws away the whole
  // near half of the range: every fragment nearer than the midpoint came out at
  // exactly 0.5 and nothing occluded anything correctly.
  //
  // uPushZ moves it AWAY from the eye for the outline pass, so a segment's own
  // fill wins where the two coincide.
  // THE DRAW TESTS LEQUAL AGAINST WHAT THE PREPASS LEFT HERE, so the two have
  // to agree to the last bit. They do, and only because they rasterise the same
  // triangles: vPx is interpolated across the quad, and the same pixel on a
  // differently-sized quad lands on different barycentric weights. That is not
  // a rounding curiosity - the bulge is sqrt(r^2 - dist^2), whose slope is
  // unbounded at the silhouette, so a last-bit difference in vPx becomes a
  // large difference in depth exactly at a tube's edge. Trying to absorb it
  // with a tolerance instead cost every outline in the picture.
  gl_FragDepth = clamp(1.0 - t01 + (skirt ? uPushZ : 0.0), 0.0, 1.0);
  // THE CAPSULE'S OWN NORMAL, which is what the screen-space occlusion was
  // standing in for. The 2D pass has no surface to light, so it fakes depth by
  // darkening each segment by however much lies in front of it - an O(n^2)
  // pass over the whole structure, measured at ~90% of the frame. A capsule
  // HAS a surface: the offset from the axis gives x and y, the bulge gives z,
  // and one dot product does what the occlusion pass was approximating.
  //
  // It is not the same picture. It is a rounder, more literal one - the
  // original was always pseudo-3D - and it costs nothing per frame.
  // THE PREPASS. Same geometry, same depth, but the colour channel carries the
  // surface's view z so the occlusion pass can read a real depth field instead
  // of guessing one from segment centres.
  if (uZOnly > 0.5) { fragColor = vec4(zSurf, 0.0, 0.0, 1.0); return; }
  // THE BALL AT A JOINT IS ONE COLOUR, AND IT IS DECIDED ON THE CPU.
  //
  // Two segments meeting at an atom overlap in a lens, and a depth buffer
  // picks between their surfaces per pixel. Their surfaces cross right there,
  // so the pick flips inside the lens and the seam between two differently
  // coloured segments is a hard diagonal - two bonds that appear to cross in
  // the middle. Arbitrating that by depth was tried twice, by cutting the
  // unowned side out (which exposed the joint cap's rim, since that rim is
  // hidden precisely BY both fills being there) and by pushing it back (which
  // needs to know which end's ball a fragment is in, and a segment pointing at
  // the camera projects both its ends into the same disc).
  //
  // Nothing needs to win. Both segments paint the ball in the OWNER's colour,
  // so whichever surface the depth buffer picks, the colour is the same and
  // there is no seam to place. The geometry is untouched - every fill, every
  // rim, every depth is exactly what it was - and the boundary is the ball's
  // own circle, which is the arc the 2D pass draws.
  vec3 col = (tRaw < 0.5) ? vTCol : vTColB;
  if (!skirt) {
    // a free end (cap 1) keeps its own colour; a joint - owned (2, 3) or not
    // (0) - takes the ball's. Which end is decided by the half of the segment
    // this fragment sits on, which stays meaningful when the two ends land on
    // top of each other on screen.
    if (tRaw < 0.5) {
      if ((vCapA < 0.5 || vCapA > 1.5) && distance(vPx, vA) < vRfill) col = vJColA;
    } else if ((vCapB < 0.5 || vCapB > 1.5) && distance(vPx, vB) < vRfill) {
      col = vJColB;
    }
  }
  // EXACTLY THE 2D PASS'S TWO TERMS, applied to a per-pixel occlusion instead
  // of a per-segment one: whiten by how exposed the pixel is, then darken by
  // how much lies in front of it. Same constants, same order - see the
  // shading block in core/mol.js.
  if (uUseAO > 0.5 && vNoAO < 0.5) {
    vec2 ao = texture(uAOTex, clamp((gl_FragCoord.xy - uViewportOrg) * uAOTexel, 0.5 * uAOTexel, uAOUVMax)).rg;
    col += (1.0 - col) * ((0.50 * ao.g) / 3.0);
    col *= (0.20 + 0.80 * ao.r);
  }
  if (uLit > 0.5 && !skirt) {
    vec2 off = (vPx - q) / max(1e-6, vRfill);
    vec3 nrm = normalize(vec3(off.x, -off.y, bulgePx / max(1e-6, vRfill)));
    const vec3 L = normalize(vec3(-0.45, 0.6, 0.75));
    float dif = max(0.0, dot(nrm, L));
    // ambient floor plus diffuse, then a soft rim so a tube reads as round
    // even where it faces away from the light
    float lum = 0.62 + 0.38 * dif;
    lum += 0.14 * pow(max(0.0, 1.0 - nrm.z), 2.0) * dif;
    col = clamp(col * lum, 0.0, 1.0);
  }
  fragColor = vec4(col * (skirt ? uDarken : 1.0), 1.0);
}`;

// ---- THE PAPER ---------------------------------------------------------
// The pencil grain is not stroke geometry and never was: the 2D renderer builds
// ONE 128 px tile of three-octave value noise, repeats it across the canvas,
// masks it to the structure's alpha and multiplies it down at 0.54. Only the
// middle two steps are the canvas's; on the GPU the mask is free, because a
// fragment only exists where geometry drew, and the multiply is arithmetic.
//
// So this is the whole port: sample the SAME tile at the fragment's canvas
// position and scale the colour by it. It goes in BOTH fragment shaders,
// because the 2D pass grains the finished frame - outline included.
//
// THE GRAIN DOES NOT ZOOM, and here that is not a decision but a consequence:
// gl_FragCoord is in device pixels, so the tile is pinned to the canvas whatever
// the view does. The paper is the medium, not the subject.
const GRAIN_GLSL = `
uniform sampler2D uPaperTex;
uniform vec2 uPaperSize;    // the drawing buffer, in device pixels
uniform float uPencil;      // PENCIL_STRENGTH * amount; 0 is off
uniform float uGrainK;      // GRAIN_SCALE: <1 minifies, so finer
vec3 grainAt(vec3 c) {
  if (uPencil <= 0.001) return c;
  // MATCH THE 2D PATTERN TRANSFORM EXACTLY. It maps pattern space to canvas
  // space as x = k*u + (cx - k*cx), so u = (x - cx)/k + cx, about the canvas
  // centre. The phase is invisible on its own, but the lab diffs this against
  // the 2D frame and a half-tile shift in noise would swamp every real
  // difference. gl_FragCoord.y counts up and canvas y counts down.
  vec2 ctr = uPaperSize * 0.5;
  vec2 localP = gl_FragCoord.xy - uViewportOrg;
  vec2 p = vec2(localP.x, uPaperSize.y - localP.y);
  vec2 u = (p - ctr) / uGrainK + ctr;
  vec3 g = texture(uPaperTex, u / 128.0).rgb;
  // The canvas does dst*(1-a) + a*dst*src, which is dst * mix(1, src, a) -
  // a multiply that leaves the highlights alone, which is how a pencil lays
  // colour down. Straight multiplication at full strength reads as dirt.
  return c * mix(vec3(1.0), g, uPencil);
}`;

// THE PICTURE ONTO THE CANVAS. blitFramebuffer would be the obvious way and it
// is not available: the context is created with antialias: true, so the default
// framebuffer is multisampled, and blitting a single-sample buffer into one is
// an INVALID_OPERATION - silently, as far as the picture is concerned, which is
// what a blank white frame turned out to be. A textured triangle has no such
// restriction and costs nothing measurable.
const FSCOPY = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uViewportOrg;
out vec4 fragColor;
void main() { fragColor = texelFetch(uSrc, ivec2(gl_FragCoord.xy - uViewportOrg), 0); }`;

function buildInkFS(clean) {
    return `#version 300 es
precision highp float;
in vec3 vInk;${clean ? '' : ' in float vZv; in float vFade;'} out vec4 fragColor;
${clean ? 'uniform vec2 uViewportOrg;' : CLIP_GLSL}
${GRAIN_GLSL}
void main() {
${clean ? '' : 'if (clipped(vZv, vFade)) discard;\n'}fragColor = vec4(grainAt(vInk), 1.0);
}`;
}
const FSINK = buildInkFS(false);
const FSINK_CLEAN = buildInkFS(true);

// FS & FS_CLEAN share the lone-atom disc shading & rim logic below:
// - uZOnly makes this pass the depth prepass the shadow is computed from -
//   the same fragment writing its view depth in Angstrom instead of a colour -
//   and uAOTex is the answer coming back.
// - uDiscInk is the outline control, in device pixels, for a lone atom's disc
//   (the ink pass cannot draw it because the circle is only in the fragment).
// - Disc shading runs before uZOnly returns, or the shadow pass sees a square.
// - Disc rim is a fixed number of pixels wide via fwidth, clamped to [0, 0.3].
// - When uUseAO > 0.5, the shadow term darkens buried regions via uAOTex.
// - FS_CLEAN (software-GL fast path when clip/partial-fade/AO are all inactive)
//   omits clipped() discard, uZOnly, and uUseAO while keeping vCull, vIsDisc,
//   and grainAt.
const FS_DISC_GLSL = `float discQ = 1.0;
bool discRim = false;
if (vIsDisc > 0.5) {
float r = length(vDisc);
if (r > 1.0) discard;
float px = max(fwidth(vDisc.x), fwidth(vDisc.y));
float wG = clamp((2.0 / max(1e-4, px) - 2.0) / 3.0, 0.0, 1.0);
float gn = 0.35 * wG;
if (uShadeAmt > 0.001 && gn >= 0.02) {
vec2 ls = normalize(vec2(-0.45, 0.6));
int bands = uCel > 0.5 ? 8 : 4;
for (int k = 0; k < 8; k++) {
if (k >= bands) break;
float t2 = float(k) / float(bands - 1);
float rk = 1.0 - 0.75 * gn * t2;
float offk = (1.0 - rk) * t2;
if (length(vDisc - ls * offk) <= rk) {
float q = 0.72 + 0.28 * gn * t2 + ((uHiGain > 0.0 && k == bands - 1) ? 0.22 * uHiGain * gn : 0.0);
if (uCel > 0.5) {
float lo = 0.72, hi = 0.72 + (0.28 + 0.22 * uHiGain) * gn;
float qt = clamp((q - lo) / max(1e-9, hi - lo), 0.0, 1.0);
q = lo + (floor(qt * 7.0 + 0.5) / 7.0) * (hi - lo);
}
discQ = q;
}
}
}
float pen = clamp(uDiscInk * px, 0.0, 0.3);
if (pen > 0.004 && r > 1.0 - pen) discRim = true;
}`;

function buildCartoonFS(clean) {
    return `#version 300 es
precision highp float;
in vec3 vCol; in float vCull;${clean ? '' : ' in float vZv; in float vFade;'} out vec4 fragColor;
in vec2 vDisc; in float vIsDisc;
${clean ? '' : 'uniform float uZOnly, uUseAO;\n'}uniform float uShadeAmt, uHiGain, uCel;
uniform float uDiscInk;
${clean ? 'uniform vec2 uViewportOrg;\n' : `uniform float uAOAmt;
uniform vec2 uSizeF;
uniform vec2 uAOTexel;
uniform vec2 uAOUVMax;
uniform sampler2D uAOTex;
${CLIP_GLSL}
`}${GRAIN_GLSL}
void main() {
if (vCull > 0.5) discard;
${clean ? '' : 'if (clipped(vZv, vFade)) discard;\n'}${FS_DISC_GLSL}
${clean ? '' : 'if (uZOnly > 0.5) { fragColor = vec4(vZv, 0.0, 0.0, 1.0); return; }\n'}vec3 col = discRim ? (vCol * 0.55) : (discQ < 1.0 ? vCol * discQ : vCol + (vec3(1.0) - vCol) * min(1.0, discQ - 1.0));
${clean ? '' : `if (uUseAO > 0.5) {
vec2 ao = texture(uAOTex, clamp((gl_FragCoord.xy - uViewportOrg) * uAOTexel, 0.5 * uAOTexel, uAOUVMax)).rg;
col *= (1.0 - uAOAmt) + uAOAmt * ao.r;
}
`}fragColor = vec4(grainAt(col), 1.0);
}`;
}
const FS = buildCartoonFS(false);
const FS_CLEAN = buildCartoonFS(true);

window.py2dmolCartoonShaders = {
    CLIP_GLSL,
    VS,
    VS3D,
    VS3D_STATIONS,
    VS3D_PACKED,
    VSINK,
    VSINK_PACKED,
    VSTUBE,
    VSQUAD,
    FBLUR,
    FSAO,
    FSTUBE,
    GRAIN_GLSL,
    FSCOPY,
    buildInkFS,
    FSINK,
    FSINK_CLEAN,
    FS_DISC_GLSL,
    buildCartoonFS,
    FS,
    FS_CLEAN,
};
})();
