// WebGL2 background: the whole scene under the synth UI in one canvas, a snowy night we
// travel through, leaving behind what the sound makes. NoteHighway (highway.js) owns it
// when WebGL2 is available and feeds it each frame; the 2D road and Landscape's 2D picture
// are the fallback.
//   - The camera is the scenery's pinhole (scene.js): a point at world (X, Y, Z), the
//     ground at Y = -1, projects to x = vx + f X / Z, y = hy - f Y / Z in CSS px, with f
//     the horizon-to-near-edge distance. Z = 1 is the near edge (the piano's top), so the
//     lanes, the keys and the 2D fallback agree; a lane is a line of constant X. The world
//     tilts a little after the pointer about the near edge (tilt()), so the lanes still
//     meet their keys.
//   - Everything recedes with the ground, placed by the distance travelled since it was
//     made (highway.js integrates it; uMove here), so a change of speed moves nothing
//     already out there.
//   - The snow surface is one mesh of shared vertices: columns vertical on screen, graded
//     to be densest at the centre, rows uniform in 1 / Z. Its height is the wavefunction's
//     history (Landscape's RidgeRing, copied into a texture ring a row per 1 / ROWS_PER_Z
//     of distance): |psi|^2 its height; plain snow (the phase's tint and V's ice and rock
//     only with their settings on); plus far mountains and drifts, read filtered over each
//     vertex's patch so the distance does not alias.
//   - Light ribbons: each partial of every sounding note (its energy levels, as the engine
//     plays them: levelPartials) deposits, a row per 1 / ROWS_PER_Z of distance in a texture
//     ring, just ahead of the eye: where it wanders around its note's axis (on its key's
//     line, Sleigh drop below the eye; wanderOffset), brightness, width and tint; nothing
//     deposited changes after, and the ribbons are drawn between consecutive deposits,
//     streaming away from under the sleigh with the ground.
//   - Energy levels on the road (off by default): the same partials sprayed into the snow of
//     each lane, a ring of rows 8 texels to a semitone read through a lane lookup texture
//     built from keyLayout(), static once laid.
//   - Left behind: pines (ten models at random) planted around the packet's <x> (within its
//     sigma_x, with twins mirrored across the road) while notes sound, as tall as the sound
//     is loud, leaning with the probability flow; a background forest no signal plants; and
//     the notes' presents (seventeen models, papers and sizes at random), thrown from their
//     note's lane as hard as |<p>| says, tumbling until they land. All are instanced from
//     ring pools and stand on the filtered surface.
//   - Snow falls in the scene as point sprites hanging in the air as we pass, as hard as
//     probability leaks out of the wavefunction (DrainMeter).
//
// The mappings shared between the shaders and JS are pure and exported for
// test/highway_gl_test.mjs; nothing here touches the DOM at module load.
import { RING, POINTS } from './landscape.js';
import { PRESENT_MODELS, PART, RIBBON, CANDY } from './present-models.js';
import { TREE_MODELS, WOOD, triangleEdges } from './tree-models.js';

export { POINTS };

export const SPEC_RATE = 60;      // spectrum rows per second at 1x (ROWS_PER_Z times BASE_SPEED)
export const SPEC_ROWS = 1024;    // the energy levels' paint: 25.6 units (46 m) of distance, fading out over its last quarter
export const PAINT_Z0 = 0.2;      // the paint is laid this far ahead of the eye (true lengths), under the keys at any eye height
export const LANE_W = 2048;       // lane lookup texels over the keyboard's width
// The ground's world grid (true lengths: the standard eye, 1.8 m, is 1): columns uniform
// (xs) out to xb either side, then each wider by xr out to reach; rows from the eye each
// deeper by zr out to reach, and a few behind it (zback apart, nBack of them).
export const GRID = (() => {
  const xs = 0.012, xn0 = Math.round(1.4 / 0.012), xb = xn0 * xs, xr = 1.045, zs = 0.012, zr = 1.06, zback = 0.1, nBack = 15, reach = 400;
  const nx = xn0 + Math.ceil(Math.log(1 + ((reach - xb) * (xr - 1)) / xs) / Math.log(xr));
  const nz = Math.ceil(Math.log(1 + (reach * (zr - 1)) / zs) / Math.log(zr));
  return { xs, xn0, xb, xr, zs, zr, zback, nBack, reach, nx, nz };
})();
// World X and depth of grid column i and row j (0 at the eye), and the cell sizes there.
export function gridX(i) { const a = Math.abs(i), g = GRID; return Math.sign(i) * (a <= g.xn0 ? a * g.xs : g.xb + (g.xs * (g.xr ** (a - g.xn0) - 1)) / (g.xr - 1)); }
export function gridZ(j) { const g = GRID; return j >= 0 ? (g.zs * (g.zr ** j - 1)) / (g.zr - 1) : j * g.zback; }
export function gridRow(z) { const g = GRID; return z >= 0 ? Math.log(1 + (z * (g.zr - 1)) / g.zs) / Math.log(g.zr) : z / g.zback; }
export function cellX(x) { const g = GRID; x = Math.abs(x); return x <= g.xb ? g.xs : g.xs + (x - g.xb) * (g.xr - 1); }
export function cellZ(z) { const g = GRID; return z >= 0 ? g.zs + z * (g.zr - 1) : g.zback; }
const ROWS = 150;                 // rows of the old screen mesh (the probe's "before" footprint)
export const SCROLL_PERIOD = 26 * 315;   // world Z the shaders' travel runs before it starts over (91 minutes at 1x): placed things are rebased then
// The drifts' rates along the ground, each a whole number of turns over SCROLL_PERIOD, so the
// drifts are the same after the travel starts over.
export const DRIFT_W = [1.3, 1.9, 5.0, 0.6].map((f) => (2 * Math.PI * Math.round((f * SCROLL_PERIOD) / (2 * Math.PI))) / SCROLL_PERIOD);
// Where the paint at true point (Xt, Zt) was painted: its row (the ring's position, rowPos
// the newest) and its place across the lanes then (u, 0..1 over roadX0..roadX0 + roadW),
// from the eye's height cOf(row) when that row was painted: GROUND_FS's lookup, so a crane
// move never slides the paint. rate: rows per unit of distance.
export function paintAt(Xt, Zt, rowPos, rows, rate, cOf, roadX0, roadW, out = [0, 0]) {
  const back = (Zt - PAINT_Z0) * rate, row = rowPos - back;
  const c = cOf((((Math.floor(row + 0.5)) % rows) + rows) % rows);
  out[0] = row; out[1] = (Xt / Math.max(c, 1e-3) - roadX0) / roadW;
  return out;
}
// The near hills' height (true lengths) at ground point Xt, w (true lengths: w the ground's
// own depth, travelling with it) ax from the band's middle: the shader's (HEIGHT groundAt),
// so a present's flight meets the same snow. amount: Near hills.
export function hillHeight(Xt, w, ax, amount) {
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const pass = ss(1.4, 4.0, ax);
  if (!(pass > 0)) return 0;
  let n = 0.5 + 0.3 * Math.sin(Xt * 0.55 + w * HILL_W[0] + 0.7) * Math.sin(Xt * 0.23 - w * HILL_W[1] + 2.1)
    + 0.2 * Math.sin(Xt * 0.41 + w * HILL_W[2] + 4.0);
  n = Math.min(1, Math.max(0, n));
  return pass * (0.3 + 0.05 * Math.min(ax, 24)) * n * n * 2.4 * amount;
}
// The depth (true lengths ahead of the eye; negative behind) out to which the land is final:
// emitted at emit, unfaded out to LAND_FINAL of the history it holds (terrain, true lengths).
export function landFinalZ(emit, terrain) { return emit + LAND_FINAL * terrain; }
// A history row (RGBA per grid point, |psi|^2 in .r) with its band's level (the mean |psi|^2
// over grid points k0..k1) written into every point's .w: the row as it goes into the texture.
export function bandRow(row, k0, k1, out = new Float32Array(row.length)) {
  const P = row.length / 4;
  let sum = 0, n = 0;
  for (let k = Math.max(0, k0); k <= Math.min(P - 1, k1); ++k) { sum += row[4 * k]; n++; }
  const lvl = n ? sum / n : 0;
  out.set(row);
  for (let k = 0; k < P; ++k) out[4 * k + 3] = lvl;
  return out;
}
// The near hills' rates along the ground, quantised the same way (they travel with it).
export const HILL_W = [0.45, 0.31, 0.62].map((f) => (2 * Math.PI * Math.round((f * SCROLL_PERIOD) / (2 * Math.PI))) / SCROLL_PERIOD);
// A ground point's height where something stands on it (a tree's seat, a resting present, the
// ribbons' ground) is read over this fixed patch (true lengths), the same at any distance:
// so it never changes as the point recedes (the drawn mesh reads wider patches farther off).
export const SEAT_FOOT = 0.15;
// The land is final (unfaded) out to this share of the history it holds (the Terrain
// distance), easing flat after; the forest is gone by then (landFinalZ).
export const LAND_FINAL = 0.85;
// The snowfall's: its travel repeats every SNOW_TRAVEL (each flake's rate a whole number of
// its turns over it) and its clock every SNOW_CLOCK s (rates quantised the same way).
export const SNOW_TRAVEL = 1024, SNOW_CLOCK = 3600;
export const MOON_RADIUS = 0.022;  // radians
export const MOON_WRAP = 0.35;     // how far the moonlight wraps round the snow
// The moon's share of light on snow facing N ([x, y, z]) with the light towards L: wrapped
// Lambert, as the shaders' moonlit().
export function moonShare(N, L) { return Math.max(0, (N[0] * L[0] + N[1] * L[1] + N[2] * L[2] + MOON_WRAP) / (1 + MOON_WRAP)); }
// The forest's ring pool (signal, twins and background), oldest replaced first: at most
// SIGNAL_DENSITY + 2 BG_DENSITY trees per unit of travel at Tree density 2, over the farthest Tree distance plus 8 units planted
// behind, with room to spare (tested), so no tree is ever retired while it can be seen.
export const TREES = 6144;        // the forest's trees at most, all models (TREE_POOL each, a model chosen at random)
export const TREE_POOL = 1024;
export const PLANT_DZ = 0.5;      // true lengths of travel between the signal's plantings (2 sites and their twins at most) at Tree density 1
export const TREE_FOG = [12, 16];  // world Z over which trees and gifts go into the fog (gone before their slot is reused)
export const GIFTS = 48;          // each present model's ring pool         // each kind's ring pool (presents, candy canes)
const HISTORY_BLEND = 0.3;        // weight of the newest snapshot in each history row (about 3 rows', 3 frames', memory)
const Z_FAR = 200;
const CLIP_NEAR = 0.05, CLIP_FAR = 400;
export const FLAKES = 2000;
export const SNOW_TILE = 6;       // true lengths: the snowfall's world field repeats this far upwards (the box round the eye)
export const SKIP_PINES = 16;
export const SKIP_GROUND = 1, SKIP_SKY = 2, SKIP_SNOW = 4;

// ---------------------------------------------------------------- mappings (pure)
// Screen position (CSS px) of world point (X, Y, Z) seen from a camera whose vanishing
// point is (vx, hy) with focal length f px. Writes [x, y] into out.
export function projectPoint(X, Y, Z, vx, hy, f, out) {
  out[0] = vx + (f * X) / Z;
  out[1] = hy - (f * Y) / Z;
  return out;
}

// The camera's tilt as the shaders apply it (COMMON tilt()): the world swung sideways by
// yaw (Z - 1), pitched about the near edge (Y -1, Z 1) and rolled about the depth axis by roll (1 - 1 / Z), 0 at the near
// edge. Returns [X, Y, Z].
export function tiltPoint(p, pitch, roll, yaw = 0) {
  const x0 = p[0] + yaw * (p[2] - 1);
  let y = p[1] + 1, z = p[2] - 1;
  const ca = Math.cos(pitch), sa = Math.sin(pitch);
  const X = x0, Y = y * ca - z * sa - 1, Z = y * sa + z * ca + 1;
  const r = roll * Math.max(0, 1 - 1 / Math.max(Z, 1e-3)), cr = Math.cos(r), sr = Math.sin(r);
  y = Y + 1;
  return [X * cr - y * sr, X * sr + y * cr - 1, Z];
}

// The depth of the mesh's nearest row: the ground there must reach below the canvas's
// bottom edge, h px below the horizon (f px to the near edge), with the world pitched up by
// pitch about the near edge (tilt()), which lifts the ground under the keys. A ground point
// at Z = 1 - q pitched by a sits at y = horizon + f (1 - q sin a) / (1 - q cos a).
export function nearestZ(f, h, pitch) {
  const floor = CLIP_NEAR * 2;
  let q = 1 - f / Math.max(1, h);                       // untilted: Z = f / h
  if (pitch > 0) {
    const den = h * Math.cos(pitch) - f * Math.sin(pitch);
    q = den > 0 ? (h - f) / den : 1;
  }
  return Math.max(floor, 0.88 * (1 - q));
}

// The world direction (unit [x, y, z]) seen at CSS pixel (sx, sy) through the tilted camera
// (v: vx, hy, f, pitch, roll, yaw): the sky shader's skyRay(), the inverse of tilt() at infinity.
export function skyRay(sx, sy, v) {
  let x = (sx - v.vx) / v.f, y = (v.hy - sy) / v.f, z = 1;
  const cr = Math.cos(v.roll), sr = Math.sin(v.roll);
  [x, y] = [x * cr + y * sr, -x * sr + y * cr];
  const ca = Math.cos(v.pitch), sa = Math.sin(v.pitch);
  [y, z] = [y * ca + z * sa, -y * sa + z * ca];
  x -= v.yaw * z;
  const n = Math.hypot(x, y, z);
  return [x / n, y / n, z / n];
}

// A point in the camera's frame in true lengths (the eye at the origin, eye above the snow,
// so the snow at Y = -eye and the near edge Zn = eye ahead) as the shaders take it: divided
// by Zn. The projection x = f X / Z is the same either way: this is the eye moved, not the
// world resized (tested: a tree projects as a pinhole at that height predicts).
export function toView(p, eye) { return [p[0] / eye, p[1] / eye, p[2] / eye]; }

// ---------------------------------------------------------------- the northern lights (pure)
// A few curtains hang far off in the sky, away from the moon (SKY_FS). Their folds and their
// brightness come from the phase of psi across the box, in gauge-free quantities only (the
// engine's global phase spins freely, sampled at random points by the snapshots):
//   - the path: the phase unwrapped across x from its steps between neighbouring points (each
//     step weighted by |psi|^2 there, so where psi is nearly nothing the path runs flat and
//     no noise is scribbled), less its |psi|^2-weighted mean: the global phase cancels;
//   - the brightness: the size of those steps (the local wavenumber), so where psi winds
//     fastest the curtain glows brightest.
// AURORA_N samples of each, followed in time (auroraFollow), relaxing in silence.
export const AURORA_N = 32;
const wrapPi = (x) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));
// |psi|^2 weight: nothing below lo, whole from hi (heights as the ring keeps them, 0..1.5)
export function auroraWeight(h) { const t = Math.min(1, Math.max(0, (h - 0.02) / 0.13)); return t * t * (3 - 2 * t); }
// The target shape (-1..1) and brightness (0..1), AURORA_N each, from one snapshot's phase and
// height (P points from base). Returns false when psi is nowhere (nothing to follow).
export function auroraTarget(phase, height, base, P, shape, bright, scratch = new Float64Array(P)) {
  if (P < 2) return false;
  let acc = 0, sw = 0, sum = 0;
  scratch[0] = 0;
  for (let k = 1; k < P; ++k) {
    const w = Math.min(auroraWeight(height[base + k]), auroraWeight(height[base + k - 1]));
    acc += wrapPi(phase[base + k] - phase[base + k - 1]) * w;
    scratch[k] = acc;
  }
  for (let k = 0; k < P; ++k) { const w = auroraWeight(height[base + k]); sw += w; sum += w * scratch[k]; }
  if (!(sw > 1e-6)) return false;
  const mean = sum / sw;
  let most = Math.PI;
  for (let k = 0; k < P; ++k) most = Math.max(most, Math.abs(scratch[k] - mean));
  const N = shape.length, win = Math.max(1, Math.round(P / N));
  for (let i = 0; i < N; ++i) {
    const x = (i / (N - 1)) * (P - 1), k0 = Math.floor(x), k1 = Math.min(P - 1, k0 + 1), f = x - k0;
    shape[i] = (scratch[k0] + (scratch[k1] - scratch[k0]) * f - mean) / most;
    // how fast it winds here: the mean step over the window around it
    let g = 0, n = 0;
    for (let k = Math.max(1, k0 - win); k <= Math.min(P - 1, k0 + win); ++k) { g += Math.abs(scratch[k] - scratch[k - 1]); n++; }
    bright[i] = 1 - Math.exp(-(n ? g / n : 0) / 0.35);
  }
  return true;
}
// One step of the curtains' shape and brightness after the target (tau seconds), or with no
// target relaxing slowly to flat and dim (relaxTau).
export function auroraFollow(shape, bright, tShape, tBright, dt, tau = 0.5, relaxTau = 8, floor = 0.15) {
  const has = !!tShape, k = 1 - Math.exp(-Math.max(0, dt) / (has ? tau : relaxTau));
  for (let i = 0; i < shape.length; ++i) {
    shape[i] += ((has ? tShape[i] : 0) - shape[i]) * k;
    bright[i] += ((has ? tBright[i] : floor) - bright[i]) * k;
  }
}
// The aurora's colour at height t up a curtain (0 its bottom edge, 1 its top) and brightness b
// (0..1), before its strength: the real palette, as SKY_FS's auroraColour. Oxygen green
// (557.7 nm) the bright core, from the hem up through most of the curtain, fading out before
// the oxygen red (630 nm) at the top of a tall curtain takes over (never both at once, so
// never a yellow); nitrogen violet only along the hem, and only in the brightest moments.
export const AURORA_GREEN = [0.24, 0.86, 0.52], AURORA_GREEN_HI = [0.36, 1.0, 0.6], AURORA_RED = [0.62, 0.05, 0.21], AURORA_VIOLET = [0.49, 0.34, 0.76];
export function auroraColour(t, b, out = [0, 0, 0]) {
  const ss = (a, c, x) => { const u = Math.min(1, Math.max(0, (x - a) / (c - a))); return u * u * (3 - 2 * u); };
  const edge = ss(-0.03, 0.02, t);                                         // a sharp-ish bottom edge
  const green = edge * Math.exp(-3.5 * Math.max(t, 0)) * (1 - ss(0.5, 0.62, t));
  const red = ss(0.62, 0.78, t) * (1 - ss(0.86, 1.0, t)) * 0.55;
  const violet = edge * (1 - ss(0.0, 0.07, t)) * ss(0.55, 1.0, b);
  const hi = ss(0.6, 1.0, b);
  for (let c = 0; c < 3; ++c) {
    const g = AURORA_GREEN[c] + (AURORA_GREEN_HI[c] - AURORA_GREEN[c]) * hi;
    out[c] = (g + (AURORA_VIOLET[c] - g) * violet) * Math.max(green, violet) + AURORA_RED[c] * red;
  }
  return out;
}

// The direction towards the moon (unit [x, y, z]) for its height above the horizon and its
// side (degrees, negative to the left), the light the snow is lit by.
export function moonDirection(heightDeg, sideDeg, out = [0, 0, 0]) {
  const e = (heightDeg * Math.PI) / 180, a = (sideDeg * Math.PI) / 180;
  out[0] = Math.sin(a) * Math.cos(e); out[1] = Math.sin(e); out[2] = Math.cos(a) * Math.cos(e);
  return out;
}

// The most the world may pitch down (radians, negative) and keep the horizon, as the sky
// shader draws it, at or below screen y `top` everywhere across the canvas (width cw, the
// vanishing point at vx, f px from horizon to near edge, untilted horizon at hy), at roll
// and yaw. The horizon is y = hy + f tan(pitch) / cos(roll) + (x - vx) (-tan roll).
export function pitchFloor(hy, f, cw, vx, roll, yaw, top) {
  const slope = -Math.tan(roll), xc = vx;   // yaw shears sideways: it does not move the horizon
  const lowest = Math.min(0, slope * (0 - xc), slope * (cw - xc));   // the rise at the canvas's higher end
  return Math.atan(((top - hy - lowest) * Math.cos(roll)) / f);
}

// The most the world may pitch up (radians) and keep the horizon at or above screen y
// `bottom` everywhere across the canvas, at roll (pitchFloor's mirror).
export function pitchCeil(hy, f, cw, vx, roll, bottom) {
  const slope = -Math.tan(roll);
  const highest = Math.max(0, slope * (0 - vx), slope * (cw - vx));   // the drop at the canvas's lower end
  return Math.atan(((bottom - hy - highest) * Math.cos(roll)) / f);
}


// The most the view may roll (radians) and still fit the tilted horizon across a canvas cw
// wide between screen y top and bottom (with a tenth to spare for pitch).
export function rollLimit(cw, top, bottom) { return Math.atan((0.9 * Math.max(0, bottom - top)) / Math.max(1, cw)); }

// The pointer's roll from its side u (0 at the window's left edge, 1 at its right, eased):
// one smooth range, R at the left to -R at the right (smoothstep: no zones, no kink at the
// centre, level in the middle). R is the end: the Roll amount brought inside rollLimit.
export function rollFromSide(u, R) {
  u = Math.min(1, Math.max(0, u));
  return R * (1 - 2 * u * u * (3 - 2 * u));
}
// The roll with extra (the bend and the handheld drift, at most extraMax either way) on top
// of the pointer's p, inside limit: the extra scaled down into the room p leaves, so the
// pointer's part is never clamped.
export function rollWithin(p, extra, extraMax, limit) {
  const room = Math.max(0, limit - Math.abs(p));
  return p + (extraMax > room && extraMax > 0 ? extra * (room / extraMax) : extra);
}

// The crane, between two ends: c (0 with the pointer at the window's bottom, 1 at its top,
// eased), through s = smoothstep(c), gives the eye's height (from low to high, evenly in
// log, so the low end has room) and the pitch it asks for (from lowTilt up to highTilt
// down). out: [eye height, pitch (radians, + up)].
export function cranePose(c, low, high, lowTilt, highTilt, out = [0, 0]) {
  c = Math.min(1, Math.max(0, c));
  const s = c * c * (3 - 2 * c);
  out[0] = Math.exp(Math.log(low) + (Math.log(high) - Math.log(low)) * s);
  out[1] = lowTilt + (-highTilt - lowTilt) * s;
  return out;
}

// The crane following the notes: the sounding notes' mean pitch (soundNotes rows of stride:
// MIDI note, envelope level, velocity, ...; weighted by level times velocity) over the
// keyboard lo..hi, 0 at its lowest key and 1 at its highest; null with nothing sounding (the
// crane then holds where it was).
export function notesCrane(sn, count, stride, lo, hi) {
  let sw = 0, sp = 0;
  for (let i = 0; i < count; ++i) { const o = stride * i, w = Math.max(0, sn[o + 1]) * Math.max(0, sn[o + 2]); sw += w; sp += w * sn[o]; }
  if (!(sw > 1e-9) || !(hi > lo)) return null;
  return Math.min(1, Math.max(0, (sp / sw - lo) / (hi - lo)));
}
// One step of a critically damped follow of target (two poles at -omega, omega = 2 / tau: it
// glides most of the way in about tau seconds, with no overshoot and no step), exact for any
// dt with the target held. state: [value, rate], updated in place.
export function craneFollow(state, target, tau, dt) {
  const w = 2 / Math.max(1e-3, tau), e0 = state[0] - target, v0 = state[1], t = Math.max(0, dt), ex = Math.exp(-w * t);
  state[0] = target + (e0 + (v0 + w * e0) * t) * ex;
  state[1] = (v0 - w * (v0 + w * e0) * t) * ex;
  return state;
}

// The pitch at crane value c within the pitch the view allows now, [lo, hi]: the two ends'
// tilts brought inside it, and between them as cranePose goes. Between two allowed pitches
// every pitch on the way is allowed, so the horizon stays in view with no stop mid-travel.
export function cranePitch(c, lo, hi, lowTilt, highTilt) {
  c = Math.min(1, Math.max(0, c));
  const s = c * c * (3 - 2 * c);
  const up = Math.min(hi, Math.max(lo, lowTilt)), down = Math.min(hi, Math.max(lo, -highTilt));
  return up + (down - up) * s;
}


// The most the world may pitch up (radians) and still have ground under the canvas's bottom
// corners: every ray through the bottom edge (h below the horizon, at most halfW to the side
// of the vanishing point, at roll) still looks down at the snow, by MAX_PITCH_MARGIN. (The
// ground mesh is fixed in the world around the eye, so wherever such a ray meets the snow
// there is ground to meet: no nearest row to keep in view.)
export const MAX_PITCH_MARGIN = 0.05;
export function maxPitch(f, h, most = 0.65, halfW = 0, roll = 0) {
  const down = (h / f) * Math.cos(roll) - (halfW / f) * Math.abs(Math.sin(roll));   // the shallowest bottom ray's slope, untilted
  return Math.min(most, Math.atan(Math.max(0, down)) - MAX_PITCH_MARGIN);
}

// World X of a point at CSS x on the near edge (Z = 1).
export function worldX(x, vx, f) { return (x - vx) / f; }

// World Z of mesh row r of rows (0 nearest), uniform in 1 / Z from zMin to zFar.
export function meshRowZ(r, rows, zMin, zFar) {
  const t = r / (rows - 1);
  return 1 / (1 / zMin + (1 / zFar - 1 / zMin) * t);
}

// Ridge-ring texture row (continuous, texel centre convention: v = (row + 0.5) / rows)
// for world Z: the ridge `age` snapshots old is at Z = 1 + age / snapsPerZ. The age is
// clamped to the rows that exist, so bilinear filtering never crosses the ring's seam.
export function ridgeRow(Z, head, filled, rows, snapsPerZ) {
  const age = Math.min(Math.max((Z - 1) * snapsPerZ, 0), Math.max(0, filled - 1));
  return (((head - age) % rows) + rows) % rows;
}

// Spectrum ring position (texture v times rows) of the row emitted `age` seconds before
// the clock now: rows are written at SPEC_RATE, row k holding times k / rate to
// (k + 1) / rate and centred half a row later, so the newest position falls between the
// two newest rows written and never on one still to come.
export function specPos(now, age, rate = SPEC_RATE, rows = SPEC_ROWS) {
  const p = (now - Math.max(0, age)) * rate - 0.5;
  return ((p % rows) + rows) % rows;
}

// Rows to write when the clock moves from row lastIdx to now: [from, to] inclusive, at
// most `rows` of them. lastIdx -Infinity (or a clock that went back) writes the newest only.
export function specAdvance(lastIdx, now, rate, rows, out) {
  const idx = Math.floor(now * rate);
  out[0] = !Number.isFinite(lastIdx) || lastIdx > idx ? idx : Math.max(lastIdx + 1, idx - rows + 1);
  out[1] = idx;  // out[0] > out[1]: nothing new
  return out;
}

// Where a note's stretch of road lies in the world (true lengths, eye frame) now (a present
// that does not fly in appears on it, where its envelope peaked): each end laid down at
// the near edge (Zn = the eye's height then, c) when it was made, with the lanes' width and
// place then (the lane's middle laneX and half width laneW in the view's units, times c),
// and gone back with the ground since (the distance travelled then, d, to now, D).
// out: [near X, near half width, near depth, far X, far half width, far depth].
export function noteEnds(laneX, laneW, cNear, dNear, cFar, dFar, D, out = new Float64Array(6)) {
  out[0] = laneX * cNear; out[1] = laneW * cNear; out[2] = cNear + (D - dNear);
  out[3] = laneX * cFar; out[4] = laneW * cFar; out[5] = cFar + (D - dFar);
  return out;
}


export function midiFreq(n) { return 440 * Math.pow(2, (n - 69) / 12); }

// ---------------------------------------------------------------- the energy levels (pure)
// The lanes show what each sounding note is made of, as the engine plays it
// (core/src/engine.cpp): the Probe reads the state psi = sum c_n phi_n exp(-i E_n t), its
// sim time running 2 pi f / eRef a second for a note at f, so level n sounds at f |E_n| / eRef
// (Re / Im and Mono), and Prob, reading |psi|^2, at the differences f |E_n - E_m| / eRef; the
// Scan reads psi along x as a waveform, sounding harmonics h f (weighted by the snapshot's
// spatial spectrum, scanWeights). Each partial: [frequency (Hz), weight 0..1].
export const SPEC_W = 1024;      // the ring's texels across: 8 to a semitone, so a partial shows at its exact pitch
export const LEVEL_PAIRS = 24, SCAN_HARMONICS = 12;
// mapping: 0 Probe, 1 Scan; output: 0 Re / Im, 1 Prob, 2 Mono (params.js CHOICES).
// info (optional): per partial its identity (a level n, a pair n * 64 + m, or a harmonic h)
// and its frequency over the note's, [id, ratio].
export function levelPartials(mapping, output, f, eRef, energy, population, n, out, scanWeights = null, info = null) {
  let k = 0;
  const note = (id, r) => { if (info) { info[2 * k] = id; info[2 * k + 1] = r; } };
  if (mapping === 1) {
    for (let h = 1; h <= SCAN_HARMONICS && 2 * k + 1 < out.length; ++h) { note(h, h); out[2 * k] = h * f; out[2 * k + 1] = scanWeights ? scanWeights[h - 1] : 1 / h; k++; }
    return k;
  }
  if (!(eRef > 0) || !energy || n <= 0) return 0;
  let pmax = 0;
  for (let i = 0; i < n; ++i) pmax = Math.max(pmax, population[i]);
  if (!(pmax > 0)) return 0;
  if (output !== 1) {
    for (let i = 0; i < n && 2 * k + 1 < out.length; ++i) {
      const w = population[i] / pmax;
      if (w < 1e-3) continue;
      note(i, Math.abs(energy[i]) / eRef);
      out[2 * k] = (f * Math.abs(energy[i])) / eRef; out[2 * k + 1] = w; k++;
    }
    return k;
  }
  // Prob: the strongest pairs (by the product of their populations)
  const max = Math.min(LEVEL_PAIRS, (out.length / 2) | 0);
  for (let i = 0; i < n; ++i) for (let j = i + 1; j < n; ++j) {
    const w = (population[i] * population[j]) / (pmax * pmax);
    if (w < 1e-3) continue;
    const r = Math.abs(energy[i] - energy[j]) / eRef;
    if (k < max) { note(i * 64 + j, r); out[2 * k] = f * r; out[2 * k + 1] = w; k++; continue; }
    let lo = 0; for (let q = 1; q < k; ++q) if (out[2 * q + 1] < out[2 * lo + 1]) lo = q;
    if (w > out[2 * lo + 1]) { out[2 * lo] = f * r; out[2 * lo + 1] = w; if (info) { info[2 * lo] = i * 64 + j; info[2 * lo + 1] = r; } }
  }
  return k;
}
// The light ribbons stream from under the sleigh (the eye): each sounding note's partials
// wander around an axis set by its place on the keyboard (ribbonAxisX), Sleigh drop below
// the eye. Each partial moves
// left-right and up-down at its own two rates, both from its ratio r to the note's
// frequency: across A sin(Omega r t + a), up A v sin(Omega k r t + b) (Omega: Wander speed;
// k: Vertical rate, about 0.809, so the two never lock into a circle; A from its population,
// Wander size min..max; v: Up-down size), from phases a, b set by its index so a note's
// partials start spread. Figure-eights, loops and wandering lines: a harmonic partial's
// pattern repeats, an inharmonic one's drifts.
export const TRAIL_SLOTS = 64, TRAIL_ROWS = 512, TRAIL_W = 1 + 2 * TRAIL_SLOTS;   // partials at once; rows (12.8 units of distance)
export const TRAIL_NEAR = 0.15;   // a deposit's depth (in the view, so times the eye's height in true lengths): just ahead of the eye
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
// The starting phases [across, up] of the partial with this index in its note.
export function wanderStart(index, out = [0, 0]) { out[0] = GOLDEN_ANGLE * index; out[1] = GOLDEN_ANGLE * (2 * index + 1); return out; }
// How far a phase turns in dt seconds at speed (radians a second) times rate (the ratio, or k times it).
export function wanderStep(rate, speed, dt) { return (Number.isFinite(rate) ? rate : 0) * speed * Math.max(0, dt); }
// The offset [across, up] of a partial with population share w (0..1) at phases px, py.
export function wanderOffset(w, px, py, aMin, aMax, upDown, out = [0, 0]) {
  const A = inRange(w, Math.min(aMin, aMax), Math.max(aMin, aMax), false);
  out[0] = A * Math.sin(px); out[1] = A * upDown * Math.sin(py);
  return out;
}
// Which of a note's partials get ribbons: the identities of its strongest top (Ribbons per
// note), none below floor of its strongest. ids, weights: k of each (info's identities, the
// partials' weights). Decided at the note-on and when the analysed levels change, not each
// frame, so a held note's ribbons do not come and go as the weights wobble.
export const RIBBON_FLOOR = 0.05;
export function strongestPartials(ids, weights, k, top, floor = RIBBON_FLOOR) {
  let most = 0;
  for (let j = 0; j < k; ++j) most = Math.max(most, weights[j]);
  if (!(most > 0)) return [];
  const order = [];
  for (let j = 0; j < k; ++j) if (weights[j] >= floor * most) order.push(j);
  order.sort((a, b) => weights[b] - weights[a] || a - b);
  return order.slice(0, Math.max(0, Math.round(top))).map((j) => ids[j]);
}
// A note's ribbon bundle's axis across (true lengths): Ribbon spread times its place on the
// keyboard lo..hi, -1 at the lowest key to +1 at the highest (smoothstepped), about the
// camera's axis (X 0: the vanishing point), whatever the lanes.
export function ribbonAxisX(note, lo, hi, spread) {
  const t = Math.min(1, Math.max(0, (note - lo) / Math.max(1, hi - lo)));
  return spread * (2 * t * t * (3 - 2 * t) - 1);
}
// The axis's height above the snow (true lengths): Sleigh drop below the eye c, never under floor.
export function ribbonAxis(c, drop, floor) { return Math.max(c - drop, floor); }

// Lights a partial at frequency hz (Hz) with weight w (0..1) in a ring row (SPEC_W bytes
// over MIDI 0..128): a thin line at its exact pitch, its brightest seen.
export function lightPartial(row, hz, w) {
  if (!(hz > 0) || !(w > 0)) return;
  const pitch = 69 + 12 * Math.log2(hz / 440), x = (pitch + 0.5) * (SPEC_W / 128);
  const i0 = Math.max(0, Math.floor(x - 2)), i1 = Math.min(SPEC_W - 1, Math.ceil(x + 2));
  for (let i = i0; i <= i1; ++i) {
    const d = (i + 0.5 - x) / 0.7, v = Math.round(255 * Math.min(1, w) * Math.exp(-0.5 * d * d));
    if (v > row[i]) row[i] = v;
  }
}
// The Scan's harmonic weights from a snapshot's psi along x (its height |psi|^2 and phase
// per grid point, P of them): |its h-th spatial Fourier component|, the largest 1.
export function scanWeights(height, phase, base, P, out) {
  let max = 0;
  for (let h = 1; h <= out.length; ++h) {
    let re = 0, im = 0;
    for (let k = 0; k < P; ++k) { const a = Math.sqrt(Math.max(0, height[base + k])) * Math.cos(phase[base + k]), th = (2 * Math.PI * h * k) / P; re += a * Math.cos(th); im -= a * Math.sin(th); }
    out[h - 1] = Math.hypot(re, im); max = Math.max(max, out[h - 1]);
  }
  for (let h = 0; h < out.length; ++h) out[h] = max > 0 ? out[h] / max : 1 / (h + 1);
  return out;
}

// FFT bin edges per MIDI pitch: pitch n covers bins [edges[n], edges[n + 1]), the bins
// within half a semitone of it. Bins are binHz = sampleRate / fftSize apart.
export function noteBinEdges(sampleRate, fftSize, out = new Float64Array(129)) {
  const binHz = sampleRate / fftSize;
  for (let n = 0; n <= 128; ++n) out[n] = midiFreq(n - 0.5) / binHz;
  return out;
}

// Level per MIDI pitch (0..255) from byte FFT magnitudes: the loudest bin in the pitch's
// range, or where the range is narrower than a bin (low pitches), the spectrum
// interpolated at the pitch's centre. Writes out[0..127].
export function noteLevels(bins, count, edges, out) {
  for (let n = 0; n < 128; ++n) {
    const a = edges[n], b = edges[n + 1];
    let v = 0;
    const i0 = Math.ceil(a), i1 = Math.min(count - 1, Math.floor(b));
    if (i1 >= i0) {
      for (let i = i0; i <= i1; ++i) if (bins[i] > v) v = bins[i];
    } else {
      const c = (a + b) / 2, i = Math.floor(c), t = c - i;
      if (i + 1 < count) v = bins[i] + (bins[i + 1] - bins[i]) * t;
    }
    out[n] = v;
  }
  return out;
}

// Lane lookup over the keyboard's width (keyLayout() fractions): texel j covers
// u = (j + 0.5) / width and holds the key there, black keys over white. Writes RGBA bytes:
// R the MIDI note, G 255 for a black key. Returns the white-key count and the white
// index of the first C, for the lane lines.
export function laneTable(L, width, out) {
  const count = L.hi - L.lo + 1;
  for (let j = 0; j < width; ++j) {
    const u = (j + 0.5) / width;
    let key = -1;
    for (let i = 0; i < count && key < 0; ++i) if (L.black[i] && u >= L.left[i] && u < L.left[i] + L.width[i]) key = i;
    for (let i = 0; i < count && key < 0; ++i) if (!L.black[i] && u >= L.left[i] && u < L.left[i] + L.width[i]) key = i;
    if (key < 0) key = u < 0.5 ? 0 : count - 1;
    out[4 * j] = L.lo + key;
    out[4 * j + 1] = L.black[key] ? 255 : 0;
    out[4 * j + 2] = Math.round(255 * Math.min(1, Math.max(0, (u - L.left[key]) / L.width[key])));   // where across its lane: the pitch within the key
    out[4 * j + 3] = 255;
  }
  let whites = 0, c0 = -1;
  for (let i = 0; i < count; ++i) {
    if (L.black[i]) continue;
    if (c0 < 0 && (L.lo + i) % 12 === 0) c0 = whites;
    whites++;
  }
  return { whites, c0: c0 < 0 ? 0 : c0 % 7 };
}

// ---------------------------------------------------------------- the distance travelled (pure)
// Everything that recedes is placed by the distance the ground has travelled since it was
// made (world Z), not by time: the speed changes (the Travel speed setting, a song's
// tempo), and integrating the distance keeps what is already out there where it is.
export const BASE_SPEED = 1.5;     // world Z per second at 1x: notes, terrain and trees move together
export const ROWS_PER_Z = 40;      // terrain and spectrum rows per unit of distance (60 a second at 1x)
export const HISTORY_ROWS = 2048;  // the terrain's history: 51 units of distance, out into the fog (128 x 2048 half floats, 2 MB)
export const REFERENCE_QPM = 120;  // a song at this tempo travels at the set speed

// The tempo (quarter notes per minute) at pos seconds into a song (song.tempos, from midi.js).
export function tempoAt(tempos, pos) {
  if (!tempos || tempos.length === 0) return REFERENCE_QPM;
  let q = tempos[0].qpm;
  for (let i = 1; i < tempos.length && tempos[i].time <= pos; ++i) q = tempos[i].qpm;
  return q;
}

// Every signal reaches what it shapes through one range, MIN to MAX, smoothly: the signal
// normalised to 0..1, through smoothstep, and across the range in log where the thing is a
// size, height or speed (lin otherwise). No zones, no middle anchor.
export function smooth01(x) { x = Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0)); return x * x * (3 - 2 * x); }
export function inRange(x, min, max, log = false) {
  const s = smooth01(x);
  return log && min > 0 && max > 0 ? Math.exp(Math.log(min) + (Math.log(max) - Math.log(min)) * s) : min + (max - min) * s;
}

// The road's speed (world Z per second): while a song plays and its tempo is followed, from
// minSpeed at TEMPO_MIN to maxSpeed at TEMPO_MAX quarter notes a minute (inRange, in log);
// otherwise (live playing, or not following) the one Travel speed. Speeds in world Z a second.
export const TEMPO_MIN = 60, TEMPO_MAX = 180;
export function roadSpeed(speed, qpm, minSpeed = speed * TEMPO_MIN / REFERENCE_QPM, maxSpeed = speed * TEMPO_MAX / REFERENCE_QPM) {
  return qpm ? inRange((qpm - TEMPO_MIN) / (TEMPO_MAX - TEMPO_MIN), minSpeed, maxSpeed, true) : speed;
}

// Clock time -> distance travelled, sampled each frame (times non-decreasing), in a fixed
// ring: notes, timed on the audio clock, find where the ground was when they sounded.
export class DistanceLog {
  // slope: how the value runs before the oldest sample (BASE_SPEED for distance; 0 holds it)
  constructor(capacity = 4096, slope = BASE_SPEED) {
    this.slope = slope;
    this.t = new Float64Array(capacity);
    this.d = new Float64Array(capacity);
    this.capacity = capacity;
    this.next = 0;   // samples written
  }
  get size() { return Math.min(this.next, this.capacity); }
  clear() { this.next = 0; }
  slot(i) { return (this.next - this.size + i) % this.capacity; }   // i-th oldest
  lastT() { return this.next ? this.t[(this.next - 1) % this.capacity] : -Infinity; }
  // The distance d at clock time t (a repeated time keeps its latest distance).
  record(t, d) {
    if (this.next && t === this.lastT()) { this.d[(this.next - 1) % this.capacity] = d; return; }
    const j = this.next++ % this.capacity;
    this.t[j] = t; this.d[j] = d;
  }
  // The distance at time t, interpolated; before the oldest sample at BASE_SPEED.
  at(t) {
    const n = this.size;
    if (n === 0) return 0;
    const o = this.slot(0), l = this.slot(n - 1);
    if (t <= this.t[o]) return this.d[o] - (this.t[o] - t) * this.slope;
    if (t >= this.t[l]) return this.d[l];
    let lo = 0, hi = n - 1;   // t[lo] <= t < t[hi]
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (this.t[this.slot(mid)] <= t) lo = mid; else hi = mid; }
    const a = this.slot(lo), b = this.slot(hi);
    return this.d[a] + ((this.d[b] - this.d[a]) * (t - this.t[a])) / (this.t[b] - this.t[a]);
  }
  // The latest time at which the distance was at most d; before the oldest sample at BASE_SPEED.
  timeAt(d) {
    const n = this.size;
    if (n === 0) return -Infinity;
    const o = this.slot(0), l = this.slot(n - 1);
    if (d < this.d[o]) return this.slope > 0 ? this.t[o] - (this.d[o] - d) / this.slope : -Infinity;
    if (d >= this.d[l]) return this.t[l];
    let lo = 0, hi = n - 1;   // d[lo] <= d < d[hi]
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (this.d[this.slot(mid)] <= d) lo = mid; else hi = mid; }
    const a = this.slot(lo), b = this.slot(hi);
    return this.t[a] + ((this.t[b] - this.t[a]) * (d - this.d[a])) / (this.d[b] - this.d[a]);
  }
}

// ---------------------------------------------------------------- the handheld drift (pure)
// A slow sway as if the camera were held: per axis three sines at incommensurate rates
// (0.11 to 0.53 Hz), normalised to about -1..1. axis 0 pitch, 1 roll, 2 yaw.
const HANDHELD = [
  [[0.13, 0.0], [0.31, 1.7], [0.53, 4.1]],
  [[0.11, 2.3], [0.27, 0.6], [0.47, 3.3]],
  [[0.17, 5.1], [0.23, 2.9], [0.41, 0.4]],
];
export function handheld(t, axis) {
  const w = HANDHELD[axis];
  return (Math.sin(2 * Math.PI * w[0][0] * t + w[0][1]) + 0.6 * Math.sin(2 * Math.PI * w[1][0] * t + w[1][1])
    + 0.3 * Math.sin(2 * Math.PI * w[2][0] * t + w[2][1])) / 1.9;
}
export const HANDHELD_AMP = [0.02, 0.025, 0.015];   // radians at 1x: pitch, roll, yaw

// ---------------------------------------------------------------- the envelope (pure)
// The engine's ADSR (core/src/engine.cpp nextEnv): linear segments, from 0 at note-on up
// to 1 over attack a, down to sustain s over decay d, s while held; at note-off it falls
// from whatever level it reached at full scale per release r. tau: seconds since note-on,
// held: seconds the note was held (Infinity while it sounds). The engine's minimum segment
// length is 1e-4 s.
export const ENV_DEFAULT = { attack: 0.005, decay: 0.3, sustain: 1, release: 0.25 };
export function envLevel(tau, held, a, d, s, r) {
  a = Math.max(a, 1e-4); d = Math.max(d, 1e-4); r = Math.max(r, 1e-4);
  s = Math.min(1, Math.max(0, s));
  const at = (x) => (x <= 0 ? 0 : x < a ? x / a : x < a + d ? Math.max(s, 1 - ((1 - s) * (x - a)) / d) : s);
  if (tau <= held) return at(tau);
  return Math.max(0, at(held) - (tau - held) / r);
}
// How long the release tail of a note held for `held` seconds lasts.
export function releaseTime(held, a, d, s, r) { return envLevel(held, held, a, d, s, r) * Math.max(r, 1e-4); }
// When the envelope peaks: the end of the attack, or the note-off if that came first.
export function envPeak(held, a) { return Math.min(Math.max(a, 1e-4), held); }

// ---------------------------------------------------------------- the snowfall (pure)
// It snows as hard as probability leaks out of the wavefunction: the drain, the fall of the
// snapshots' norm per second (never its rise: a note-on resets it to 1, a renormalising
// engine keeps it there), smoothed over DRAIN_TAU s; a drain of DRAIN_FULL per second is a
// full storm. With no drain it still snows: SNOW_FLURRY flakes of FLAKES.
export const DRAIN_FULL = 1, DRAIN_TAU = 0.3, DRAIN_GAP = 0.5, SNOW_FLURRY = 150, SNOW_FULL = 900;
export class DrainMeter {
  constructor() { this.n = NaN; this.t = NaN; this.raw = 0; this.level = 0; this.since = Infinity; }
  // A snapshot's norm at engine time t (s).
  sample(norm, t) {
    if (!Number.isFinite(norm) || !Number.isFinite(t)) return;
    if (Number.isFinite(this.t) && t > this.t && t - this.t <= DRAIN_GAP) {
      const d = (this.n - norm) / (t - this.t);
      this.raw = d > 0 ? d : 0;
    } else this.raw = 0;   // the first, after a gap, or the clock went back: no rate to go by
    this.n = norm; this.t = t; this.since = 0;
  }
  // dt wall-clock seconds on: the drain eased towards the latest (0 once no snapshot has
  // come for DRAIN_GAP s); returns the storm's strength, 0..1.
  step(dt) {
    this.since += dt;
    const target = this.since > DRAIN_GAP ? 0 : Math.min(1, this.raw / DRAIN_FULL);
    this.level += (target - this.level) * (1 - Math.exp(-Math.max(0, dt) / DRAIN_TAU));
    return this.level;
  }
}
// How many of the FLAKES fall for a storm strength 0..1: from min (calm: a flurry) to max (a
// storm), inRange (the box round the eye is the same size at any height, so the density is too).
export function snowCount(level, min = SNOW_FLURRY, max = SNOW_FULL) { return Math.min(FLAKES, inRange(level, min, max)); }
// A flake's world position (true lengths: X, height above the snow, depth) at clock t with
// the ground travelled dist, as the snow shader places it with the eye at eye above the snow;
// null when that copy is below the snow. seed: its 4 numbers (aSeed).
export function flakeAt(seed, t, dist, eye, halfW = 0.6) {
  const fr = (x) => x - Math.floor(x);
  const rz = (62 + Math.floor(seed[3] * 4.999)) / 64;
  const rf = Math.floor(((0.025 + 0.03 * seed[3]) * 2.5 / SNOW_TILE) * SNOW_CLOCK + 0.5) / SNOW_CLOCK;
  const rw = (2 * Math.PI * Math.floor(((0.5 + seed[3]) * SNOW_CLOCK) / (2 * Math.PI) + 0.5)) / SNOW_CLOCK;
  t %= SNOW_CLOCK; dist %= SNOW_TRAVEL;
  const z = fr(seed[2] + (dist / 16) * rz), Z = 0.25 + 16 * z;
  const X = (seed[0] * 2 - 1) * (0.6 + Z * halfW) + 0.06 * Math.sin(t * rw + seed[2] * 40);
  let yw = SNOW_TILE * fr(seed[1] - t * rf);
  yw += SNOW_TILE * Math.floor((eye - yw) / SNOW_TILE + 0.5);
  return yw < -0.05 ? null : [X, yw, Z];
}

// ---------------------------------------------------------------- the forest (pure)
export const SIGNAL_DENSITY = 4 / PLANT_DZ;   // signal trees per unit of travel, at most, at Tree density 1
// Trees keep apart: a new trunk stands at least TREE_GAP times the mean of its height and
// a neighbour's from each of the last TREE_NEAR trees planted (treeClear), or is not planted.
export const TREE_GAP = 0.4, TREE_NEAR = 64;
// Whether a tree at (X, w), h tall (true lengths), keeps clear of the last trees planted:
// ring holds [X, w, h] for each of n slots (unused slots have h 0).
export function treeClear(X, w, h, ring, n) {
  for (let i = 0; i < n; ++i) {
    const hn = ring[3 * i + 2];
    if (!(hn > 0)) continue;
    const dx = X - ring[3 * i], dw = w - ring[3 * i + 1], gap = TREE_GAP * 0.5 * (h + hn);
    if (dx * dx + dw * dw < gap * gap) return false;
  }
  return true;
}
export const TREE_MIN_M = 2;      // metres: the quietest tree planted by default (Shortest trees; the loudest: Tallest trees)

// The output level, 0..1, from its RMS amplitude: -54 dBFS (and below) 0, -12 dBFS 1.
export function levelOf(rms) {
  const db = 20 * Math.log10(Math.max(rms, 1e-9));
  return Math.min(1, Math.max(0, (db + 54) / 42));
}

// How tall a tree planted at level lvl (0..1) is, with variation (0..1), between the
// heights lo (quiet) and hi (loud), in log (inRange). The shader does the same with the
// settings of the moment, so the forest already standing follows them.
export function treeHeight(lvl, variation, lo, hi) {
  return inRange(lvl, lo, hi, true) * (0.85 + 0.3 * variation);
}
// How much of a tree shows at a point dist from the eye (PINE_VS vClear; any one length
// unit): seen through within NEAR_FADE_IN of fadeAt, whole from fadeAt on (Fade trees near
// the camera; 0: never faded), so a trunk passing by the lens does not fill the screen. The
// distance alone: not the lanes, the eye's height or the pitch. Its size never changes.
export const NEAR_FADE_IN = 0.375;
export function nearFade(dist, fadeAt) {
  if (!(fadeAt > 0)) return 1;
  const a = NEAR_FADE_IN * fadeAt, t = Math.min(1, Math.max(0, (dist - a) / (fadeAt - a)));
  return t * t * (3 - 2 * t);
}

// Where the signal's trees grow: n world X positions drawn from a Gaussian at the packet's
// mean position meanK with its spread sigmaK (grid points, sigma clamped to 2..P/4), each
// mapped to world X as the terrain maps the grid (point k at x0 + k / perX), so the forest
// follows the packet. A draw inside the notes' band [bandL, bandR] is mirrored out across
// the nearer edge, keeping its side. rand(j) gives the j-th uniform 0..1 number (two per
// tree). Writes the positions to outX and their grid points (for the flow there) to outK.
// widen > 1 spreads that across a wider field about the road's centre. A draw that lands
// within the band (or within a random clearance of 0.15 to 1.15 units of it) moves out to
// that clearance on its own side, so the forest keeps a soft edge, not a line.
export function packetSites(meanK, sigmaK, P, x0, perX, bandL, bandR, n, rand, outX, outK, widen = 1) {
  const sig = Math.min(P / 4, Math.max(2, sigmaK));
  const c = 0.5 * (bandL + bandR), half = 0.5 * (bandR - bandL);
  for (let j = 0; j < n; ++j) {
    const u1 = Math.max(1e-9, rand(3 * j)), u2 = rand(3 * j + 1);
    const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const k = Math.min(P - 1, Math.max(0, meanK + sig * g));
    let X = c + (x0 + k / perX - c) * widen;
    const clear = half + 1.4 + 2 * rand(3 * j + 2);   // a clearing of 2.5 to 6 m beside the band
    if (Math.abs(X - c) < clear) X = c + (X < c ? -clear : clear);
    outX[j] = X;
    outK[j] = Math.min(P - 1, Math.max(0, Math.round((c + (X - c) / widen - x0) * perX)));
  }
  return n;
}

// The background forest, planted by no signal, a field either side of the road: the i-th
// candidate, planted at travel distance d, stands up to BG_WIDTH units beyond the notes'
// band, kept by a density that is low at the band's edge and fills in over the first 3
// units, times groves and clearings from a low-frequency noise over the ground. Writes
// its world X, its level (0..1, as a signal tree's loudness), its variation and its yaw (radians
// about its trunk); returns whether it is planted. From hashes of i (and d's groves) alone.
export const BG_STEP = 0.3;      // true lengths of travel between background candidates at density 1
export const BG_WIDTH = 12;
export const BG_CLEAR = 2.2;     // true lengths (4 m): the clearing either side of the road
export const BG_DENSITY = 1 / BG_STEP;   // candidates per unit of travel at density 1, at most
export function valueNoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const h = (a, b) => hash01(a * 157 + b * 311 + 17);
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const top = h(ix, iy) + (h(ix + 1, iy) - h(ix, iy)) * sx, bot = h(ix, iy + 1) + (h(ix + 1, iy + 1) - h(ix, iy + 1)) * sx;
  return top + (bot - top) * sy;
}
export function backgroundTree(i, d, bandL, bandR, out) {
  const off = BG_CLEAR + BG_WIDTH * hash01(4 * i + 1);
  const left = hash01(4 * i) < 0.5;
  out[0] = left ? bandL - off : bandR + off;
  out[1] = 0.5 * (hash01(4 * i + 2) + hash01(4 * i + 5));   // its level: mid heights the likeliest, so a mixed forest
  out[2] = hash01(4 * i + 6);
  out[3] = 2 * Math.PI * hash01(4 * i + 7);   // its yaw about its trunk
  const edge = Math.min(1, (off - BG_CLEAR) / 3), keep = edge * edge * (3 - 2 * edge);
  const grove = Math.min(1, Math.max(0, (valueNoise(out[0] * 0.3, d * 0.3) - 0.3) / 0.4));
  return hash01(4 * i + 3) < keep * grove;
}

// A twin across the road's centre line c: the signal's forest stands on both sides.
export function mirrorX(X, c) { return 2 * c - X; }

// A note leaves a present: its box is PRESENT_SIZE world units across, scaled to the
// Present size setting (metres) by the scene.
export const PRESENT = 0;
export const PRESENT_SIZE = 0.016;
// Thrown: a present leaves from behind and above the viewer with a velocity of its own
// (mostly on into the scene, some to the side, a little up) and falls under GIFT_G in the
// ground's frame, tumbling at a constant rate about its own axis, until it first touches the
// snow; there it stops dead, at whatever angle it hit, and travels on with the ground.
export const GIFT_G = 6;          // world units per s^2
export const GIFT_LAUNCH_Z = -0.4;
export const GIFT_SINK = 0.25;    // of its size: how far it settles into the snow where it stops
// Where it is t s after launch, in the ground's frame: launch L and velocity V as
// [x, y, ground depth]; adding the ground's travel then gives world Z.
export function giftPos(L, V, t, out = [0, 0, 0]) {
  out[0] = L[0] + V[0] * t;
  out[1] = L[1] + V[1] * t - 0.5 * GIFT_G * t * t;
  out[2] = L[2] + V[2] * t;
  return out;
}
// Where a present leaves from, across: u, its note's place across the keyboard (0 the
// lowest key, 1 the highest), mapped across the launch area behind the viewer so the
// extremes come from just outside the view's edges (halfWidth, its half width there); and
// the heading it is thrown at (radians off the road's axis, + to the right): leaning out
// on its side, 40 degrees at the ends, with spread (0..1) adding up to 20 either way.
// Where a present leaves from, in the eye's frame (true lengths: x, height above the snow,
// depth): the eye (eye above the snow) a little below and to its note's side (u across the
// keyboard), just in front so it is in view at once: we ride the sleigh and toss it off.
// Where a present leaves from (true lengths: X, height above the snow, depth): the eye, as
// if tossed off the back of the sleigh, wherever the crane has it (eye: its height above the
// snow), on its note's side (side -1 left, 1 right) just past the frame's edge there (halfW:
// the view's half width over depth, X / Z at the screen's edge), a little ahead and below.
// Going on into the scene, it flies into view from that edge.
export const LAUNCH_MARGIN = 1.3;
export function presentLaunch(side, eye, halfW) {
  const z = Math.max(0.3, 0.15 * eye);
  return [side * (z * halfW * LAUNCH_MARGIN + 0.05), Math.max(0.05, eye - 0.1), z];
}
export function presentLaunchX(u, halfWidth) { return (2 * Math.min(1, Math.max(0, u)) - 1) * 1.1 * halfWidth; }
// How fast a present is thrown (true lengths per second): the packet's momentum |<p>| at
// that moment over a typical one, pRef, from min (a still packet: dropped close by) to max (a
// fast one: hurled far), in log (inRange), with spread (0..1) a little either way.
export const THROW_MIN = 1.3, THROW_MAX = 5.2;   // true lengths a second (2.3 and 9.4 m/s)
export function throwSpeed(p, pRef, spread, min = THROW_MIN, max = THROW_MAX) {
  const r = Math.abs(Number.isFinite(p) ? p : 0) / Math.max(1e-6, pRef);
  return inRange(r, min, max, true) * (0.85 + 0.3 * spread);
}
export function presentHeading(u, spread) { return (((2 * Math.min(1, Math.max(0, u)) - 1) * 40 + (spread - 0.5) * 40) * Math.PI) / 180; }

// When it first touches the snow: the first t at which its lowest reach (centre less r) is
// at the ground's height ground(x, groundDepth, t), found by marching then bisecting. tMax
// if it never does.
export function presentContact(L, V, r, ground, tMax = 8) {
  const p = [0, 0, 0];
  const f = (t) => { giftPos(L, V, t, p); return p[1] - r - ground(p[0], p[2], t); };
  let lo = 0, flo = f(0);
  if (flo <= 0) return 0;
  for (let t = 1 / 120; t <= tMax; t += 1 / 120) {
    const ft = f(t);
    if (ft <= 0) {
      let hi = t;
      for (let i = 0; i < 30; ++i) { const m = 0.5 * (lo + hi); if (f(m) > 0) lo = m; else hi = m; }
      return hi;
    }
    lo = t;
  }
  return tMax;
}
// Its tumble angle t s after launch, at rate radians per second, frozen at contact tc.
export function tumbleAt(t, tc, rate) { return rate * Math.min(Math.max(t, 0), tc); }

// How far a tree leans (radians, + towards +X) for the probability flow v where it grows:
// in the flow's direction, from 0 to max (inRange of |v| over LEAN_FLOW), none where
// |psi|^2 is tiny (h: |psi|^2 over its peak there).
export const LEAN_MAX = 0.21, LEAN_FLOW = 4;   // 12 degrees by default, reached at a flow of 4
export function treeLean(v, h, max = LEAN_MAX) {
  if (!(h > 0.02) || !Number.isFinite(v)) return 0;
  return Math.sign(v) * inRange(Math.abs(v) / LEAN_FLOW, 0, max) * Math.min(1, h / 0.1);
}

// A gift's turn (radians, -pi/2..pi/2) from the packet's mean momentum <p>: towards the
// way the packet moves (+: to the right), in proportion up to P_SCALE.
export const P_SCALE = 3;
export function giftYaw(p) { return Number.isFinite(p) ? Math.max(-1, Math.min(1, p / P_SCALE)) * (Math.PI / 2) : 0; }

// A repeatable uniform 0..1 number for integer i (no Math.random in the frame loop).
export function hash01(i) {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// ---------------------------------------------------------------- shaders
const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
/*SWITCHES*/
uniform vec4 uView;    // canvas width, height (CSS px), vanishing point x, horizon y
uniform vec4 uCam;     // f (px), 1 / zMin, 1 / zFar, mesh rows - 1
uniform vec4 uTilt;    // pitch, roll and yaw (radians) of the world about the near edge; 1 / Zn
// The camera is an eye at a height above the snow; the near edge (where the snow meets the
// piano's top) is the snow Zn ahead, Zn the eye's height in true lengths (the standard eye,
// 1.8 m, is 1). The shaders draw in the camera's frame divided by Zn: the snow at -1, the
// near edge at Z 1. A pinhole projects a point the same whatever it is divided by, so this
// is the eye moved, not the world resized; trueZ() turns a view depth back into true length.
float trueZ(float Z) { return Z / max(uTilt.w, 1e-3); }
const float TAU = 6.28318530718;
// The world tilted about the near edge (the line Y -1, Z 1, where the lanes meet the keys,
// which stays put): swung sideways in proportion to the distance from it (yaw), pitched
// about that line, and rolled about the depth axis by an angle that is 0 at the near edge
// and grows to the full roll at the horizon.
vec3 tilt(vec3 p) {
  p.x += uTilt.z * (p.z - 1.0);   // yaw: the distance swings sideways, the near edge stays
  float y = p.y + 1.0, z = p.z - 1.0, ca = cos(uTilt.x), sa = sin(uTilt.x);
  p = vec3(p.x, y * ca - z * sa - 1.0, y * sa + z * ca + 1.0);
  float r = uTilt.y * max(0.0, 1.0 - 1.0 / max(p.z, 1e-3)), cr = cos(r), sr = sin(r);
  y = p.y + 1.0;
  return vec3(p.x * cr - y * sr, p.x * sr + y * cr - 1.0, p.z);
}
vec4 project(vec3 p) {
  p = tilt(p);
  float cx = 2.0 * (uView.z * p.z + uCam.x * p.x) / uView.x - p.z;
  float cy = p.z - 2.0 * (uView.w * p.z - uCam.x * p.y) / uView.y;
  float cz = p.z * ${((CLIP_FAR + CLIP_NEAR) / (CLIP_FAR - CLIP_NEAR)).toFixed(8)} - ${((2 * CLIP_FAR * CLIP_NEAR) / (CLIP_FAR - CLIP_NEAR)).toFixed(8)};
  return vec4(cx, cy, cz, p.z);
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
`;

// moonlit haze: the fog colour at a screen point, brighter around the moon low on the horizon
const FOG = `
uniform vec4 uMoon;    // moon x (px), glow radius x, glow radius y (px)
uniform vec4 uHor;     // the tilted horizon on screen: its y at x uHor.z (where the vanishing point went), its slope
float horizonY(float x) { return uHor.x + (x - uHor.z) * uHor.y; }
vec3 fogColour(vec2 s) {
  vec2 d = (s - vec2(uMoon.x, horizonY(uMoon.x))) / uMoon.yz;
  return vec3(0.030, 0.042, 0.075) + vec3(0.075, 0.085, 0.115) * exp(-dot(d, d));
}
`;

// The snow surface's height, shared by the ground and the pines standing on it. World
// units: the camera is 1 above flat ground (Y = -1) and Z = 1 is the near edge.
const HEIGHT = `
uniform vec4 uRoad;    // world X of lane fraction 0, band width (world), band shown (0 or 1), 0
uniform vec4 uRidgeA;  // ring position of the newest row (texture v times rows), rows filled, world X of grid point 0, grid points per world unit
uniform vec4 uRidgeB;  // rows per unit Z, |psi|^2 height, the depth the history is emitted at (true, behind the eye), ring rows
uniform vec4 uMove;    // how far the ground has travelled away (world Z), 0, 0, 0
uniform vec4 uLook;    // the scene settings' look: band flattening, 0, far mountains, drifts
uniform vec4 uLook2;   // the scene settings' look: fog density, heights' scale (1 / camera height), terrain distance, the camera's rise (world)
uniform sampler2D uRidge;
// The ground mesh is fixed in the eye's horizontal frame, in true lengths: columns at
// fixed X (uniform across the road, graded geometrically beyond it), rows at fixed depths
// (graded geometrically away from the eye). Neither the eye's height nor the pitch moves a
// vertex, and each vertex reads the field filtered over a fixed patch of ground (about its
// cell, and never less than a pixel's true footprint, Z / f): so the height at a ground point
// depends on where it is, never on the camera. One grid, so no seams between levels.
const float GX_S = ${GRID.xs.toFixed(4)}, GX_B = ${GRID.xb.toFixed(4)}, GX_R = ${GRID.xr.toFixed(4)}, GX_N0 = ${GRID.xn0.toFixed(1)};
const float GZ_S = ${GRID.zs.toFixed(4)}, GZ_R = ${GRID.zr.toFixed(4)}, GZ_BACK = ${GRID.zback.toFixed(4)};
const float GZ_NBACK = ${GRID.nBack.toFixed(1)}, GZ_ROWS = ${(GRID.nBack + GRID.nz + 1).toFixed(1)};
float gridX(float i) { float a = abs(i); return sign(i) * (a <= GX_N0 ? a * GX_S : GX_B + GX_S * (pow(GX_R, a - GX_N0) - 1.0) / (GX_R - 1.0)); }
float gridZ(float j) { return j >= 0.0 ? GZ_S * (pow(GZ_R, j) - 1.0) / (GZ_R - 1.0) : j * GZ_BACK; }
float gridRow(float z) { return z >= 0.0 ? log(1.0 + z * (GZ_R - 1.0) / GZ_S) / log(GZ_R) : z / GZ_BACK; }
float cellX(float x) { x = abs(x); return x <= GX_B ? GX_S : GX_S + (x - GX_B) * (GX_R - 1.0); }
float cellZ(float z) { return z >= 0.0 ? GZ_S + z * (GZ_R - 1.0) : GZ_BACK; }
// the patch a ground point (true X, Z) is read over: its cells, at least a pixel across
float footX(float x, float z) { return max(cellX(x), 1.5 * max(z, 0.05) / uCam.x); }
float footZ(float z) { return max(cellZ(z), 1.5 * max(z, 0.05) / uCam.x); }
uniform vec4 uProbe;   // 1: the old screen-anchored footprint (the probe's "before"), 0, 0, 0
// the old screen mesh's row spacing at view depth Z (kept for the probe's comparison)
float screenRowDepth(float Z) { return Z * Z * abs(uCam.z - uCam.y) / uCam.w; }
vec4 ridgeAt(float X, float Z, float dx, float dz) {
  float filled = min(uRidgeA.y, uLook2.z * uRidgeB.x);   // rows out to the Terrain distance
  if (filled < 1.0) return vec4(0.0);
  // the history and its grid are kept in true lengths (the standard eye's units); the view
  // is the true world scaled by uLook2.y (the standard eye over the eye) about the eye
  float c = 1.0 / uLook2.y;
  // emitted at a fixed depth behind the eye (uRidgeB.z: behind where the trees are planted,
  // so the land under a tree is final before the tree is there), whatever the eye's height
  float Zt = Z * c, emit = uProbe.x > 0.5 ? c : uRidgeB.z;
  float age = (Zt - emit) * uRidgeB.x;
  float F = filled - 1.0;
  float a = clamp(age, 0.0, F);
  float k = (X * c - uRidgeA.z) * uRidgeA.w;
  // The mesh rows stay put on screen while the history slides through them, so the field is
  // band-limited to them: a Gaussian along the history about two mesh rows wide (5 taps,
  // each read at the mip level of the tap spacing), across it the column spacing. Anything
  // finer would change shape as it passes between the rows (swimming).
  float R = ON_FILTER * dz * c * uRidgeB.x;                // history rows per mesh row
  float step = 0.6 * R;
  float across = ON_FILTER * dx * c * uRidgeA.w;           // grid points per column
  float lod = log2(max(1.0, max(across, 0.5 * step)));
  float u = (k + 0.5) / ${POINTS.toFixed(1)};
  vec4 s = vec4(0.0);
  for (int i = -2; i <= 2; ++i) {
    float fi = float(i), wt = exp(-0.5 * fi * fi / 1.4);
    float ai = clamp(a + fi * step, 0.0, F);
    s += wt * textureLod(uRidge, vec2(u, (uRidgeA.x - ai) / uRidgeB.w), lod);
  }
  s /= 1.0 + 2.0 * exp(-0.5 / 1.4) + 2.0 * exp(-2.0 / 1.4);
  float w = (1.0 - smoothstep(${LAND_FINAL.toFixed(2)} * F, F + 0.5, age)) * smoothstep(emit - 0.3, emit, Zt)
          * smoothstep(-1.0, 28.0, k) * (1.0 - smoothstep(${(POINTS - 29).toFixed(1)}, ${POINTS.toFixed(1)}, k));   // the grid's ends fade over a fifth of it, not in a seam
  return s * w;
}
float groundAt(float X, float Z, float dx, float dz, out vec4 psi);
// The snow's height at a ground point (true X, Z) as the mesh reads it there (its patch),
// in the view's units.
float groundTrue(float Xt, float Zt, out vec4 psi) {
  float s = uLook2.y;
  return groundAt(Xt * s, Zt * s, footX(Xt, Zt) * s, footZ(Zt) * s, psi);
}
// The snow's height under something standing at (X, Z) (view units): read over the fixed
// SEAT_FOOT patch, so it is the same from the moment the land there is emitted until the
// land eases flat past LAND_FINAL, however far off it is (the mesh's own patch widens with
// distance; a trunk reaches a little into the snow to cover the difference).
float seatAt(float X, float Z) {
  vec4 psi;
  float f = ${SEAT_FOOT.toFixed(3)} * uLook2.y;
  return groundAt(X, Z, f, f, psi);
}
float groundAt(float X, float Z, float dx, float dz, out vec4 psi) {
  psi = ridgeAt(X, Z, dx, dz);
  // the road's band in fixed world lengths (its width at the standard eye), wherever the eye
  // is (the lanes follow the eye to stay on the keys; the land does not)
  float c = uRoad.x + 0.5 * uRoad.y, hw = 0.5 * uRoad.y, ax = abs(X / uLook2.y - c);
  // the land's own level under the band, averaged across it when its row was emitted (the
  // history's .w): the band follows it (over hills and dips), so the road never runs in a
  // cut; one value per ground row, which never changes after
  float land = psi.x * uRidgeB.y;   // |psi|^2 alone shapes the land
  float bandLand = psi.w * uRidgeB.y;
  // within the band the land smooths towards that level (Band flattening): the ribbons run over an even road
  float m = uRoad.z * (1.0 - smoothstep(0.6 * hw, hw + 0.5, ax));
  float h = mix(land, bandLand, m * uLook.x) - uLook2.w;   // and less the camera's rise over the land at the keys
  float w = Z / uLook2.y - uMove.x, Xt = X / uLook2.y;   // where on the ground, in true lengths
  float dzt = dz / uLook2.y, dxt = dx / uLook2.y;
  // the near hills either side, rising away from the road and travelling with the ground (in
  // the world: they are where they are, not at a distance from the eye), leaving the band clear
  {
    float pass = smoothstep(1.4, 4.0, ax);
    if (pass > 0.0) {
      // (broad enough that the mesh's coarsest cells out to the sides still draw them whole, so
      // a tree's fixed-patch seat and the drawn snow agree)
      float n = 0.5 + 0.3 * sin(Xt * 0.55 + w * ${HILL_W[0].toFixed(9)} + 0.7) * sin(Xt * 0.23 - w * ${HILL_W[1].toFixed(9)} + 2.1)
              + 0.2 * sin(Xt * 0.41 + w * ${HILL_W[2].toFixed(9)} + 4.0);
      n = clamp(n, 0.0, 1.0);
      h += pass * (0.3 + 0.05 * min(ax, 24.0)) * n * n * 2.4 * uLook.z;
    }
  }
  // drifts and wind-cut sastrugi, travelling away with the ground (w: the ground's own depth)
  // (each faded where the patch spans a fifth of its wavelength, in true lengths)
  h += ON_DETAIL * uLook.w * (1.0 - smoothstep(0.15, 0.3, dzt * 0.3)) * 0.03 * sin(Xt * 2.1 + w * ${DRIFT_W[0].toFixed(9)}) * sin(Xt * 0.7 - w * ${DRIFT_W[1].toFixed(9)} + 1.0);
  h += ON_DETAIL * uLook.w * (1.0 - smoothstep(0.15, 0.3, max(dzt * 0.8, dxt * 1.4))) * 0.01 * sin(Xt * 9.0 + w * ${DRIFT_W[2].toFixed(9)} + 1.5 * sin(Xt * 1.7 - w * ${DRIFT_W[3].toFixed(9)}));
  return h * ON_DISPLACE * uLook2.y;
}
`;

// the moon's light and its sheen: shared by the lit surfaces' shaders
const SHEEN = `
uniform vec4 uLight;   // towards the moon (unit vector; the scene settings' Moon height and side)
const vec3 MOON = vec3(0.36, 0.44, 0.64);
const float MOON_WRAP = ${MOON_WRAP.toFixed(2)};
uniform vec4 uEyeS;    // the eye in the world (view units, the tilt undone), Snow sheen
// The moon's sheen (Blinn-Phong, Schlick fresnel): at view point p with normal N, a lobe of
// exponent n (roughened where the patch a pixel sees is large: dist, its true distance, in
// place of the normal's variance there), f0 its reflectance at normal incidence (a colour for
// metal), strength its share. Fogs with the surface it is added to.
vec3 moonSheen(vec3 p, vec3 N, float n, vec3 f0, float strength, float dist) {
  vec3 V = normalize(uEyeS.xyz - p), L = uLight.xyz, H = normalize(L + V);
  float ne = n / (1.0 + n * 0.0015 * dist);
  float spec = pow(max(dot(N, H), 0.0), ne) * (ne + 2.0) / 8.0 * max(dot(N, L), 0.0);
  vec3 F = f0 + (1.0 - f0) * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  return MOON * F * spec * strength * uEyeS.w;
}
`;

// moonlit snow
const LIGHT = SHEEN + `
const vec3 SNOW = vec3(0.80, 0.86, 0.96);
const vec3 HOLLY = vec3(0.95, 0.24, 0.30);
const vec3 GOLD = vec3(0.98, 0.76, 0.34);
const vec3 AMB = vec3(0.10, 0.13, 0.21);     // the night sky's fill, from above
vec3 moonlit(vec3 alb, vec3 N, float Z) {
  N = normalize(mix(vec3(0.0, 1.0, 0.0), N, ON_LIGHT));
  // the moon's light wrapped a little round the snow (snow scatters it), so flat snow under
  // a low moon is still moonlit rather than near-black; slopes facing the moon the brightest
  float d = max((dot(N, uLight.xyz) + MOON_WRAP) / (1.0 + MOON_WRAP), 0.0);
  vec3 l = alb * (AMB * (0.55 + 0.45 * N.y) + MOON * d);
  return l * mix(0.55, 1.0, smoothstep(0.45, 1.0, Z));   // the ground right under the keys (view depth) a little darker
}
vec3 phaseColour(float phase, float h) {      // landscape.js shade()
  float a = clamp(h, 0.0, 1.0);
  float mag = sqrt(a);
  float sat = 0.85 * smoothstep(0.04, 0.35, mag);
  float val = 0.5 + 0.5 * mag;
  vec3 k = clamp(abs(mod((phase / TAU + 0.5) * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  vec3 v = val * (1.0 + sat * (k - 1.0));
  return v + (1.0 - v) * smoothstep(0.55, 0.97, a);
}
float fogAt(float Z) { return ON_FOG * (1.0 - exp(-max(trueZ(Z) - 0.6, 0.0) * uLook2.x)); }   // by true distance
`;

// The ground: one grid of shared vertices across the whole width, no seams. Columns are
// vertical lines on screen, graded (sinh) to be densest at the centre, where the keys' band
// and the distance are; rows are uniform in 1 / Z, so uniform on screen.
const GROUND_VS = COMMON + FOG + HEIGHT + LIGHT + `
layout(location = 0) in vec2 aGrid;   // column and row index on the world grid (0: the eye's own X and depth)
out vec3 vPos;
out vec3 vLit;         // the snow as the moon lights it
out vec3 vFogC;
out float vFog;
void main() {
  float Xt = gridX(aGrid.x), Zt = gridZ(aGrid.y), sc = uLook2.y;
  float X = Xt * sc, Z = Zt * sc;
  vec4 psi, q;
  float h = groundTrue(Xt, Zt, psi);
  // normals over the patch, from the same filtered field
  float ex = footX(Xt, Zt), ez = footZ(Zt);
  float hx = groundTrue(Xt + ex, Zt, q), hz = groundTrue(Xt, Zt + ez, q);
  vec3 N = normalize(vec3(-(hx - h) / (ex * sc), 1.0, -(hz - h) / (ez * sc)));
  vec3 alb = SNOW;   // plain snow: |psi|^2 shapes the land, nothing tints it
  vPos = vec3(X, h - 1.0, Z);
  vLit = moonlit(alb, N, Z) + moonSheen(vPos, N, 18.0, vec3(0.04), 0.9, length(vec2(Xt, Zt)));   // snow: broad, faint, brighter grazing
  // the Debug panel's views of the ground
  int dv = DEBUG_VIEW;
  if (dv == 1) vLit = moonlit(vec3(0.75), N, Z);                                        // lighting only: flat albedo
  else if (dv == 2) vLit = alb * 0.6;                                                   // albedo only: no lighting
  else if (dv == 3) vLit = N * 0.5 + 0.5;                                               // normals
  else if (dv == 4) vLit = phaseColour(atan(psi.z, psi.y), max(psi.x, 0.25)) * 0.6;   // the phase of psi (a debug view: nothing else draws it on the land)
  else if (dv == 5) vLit = vec3(smoothstep(0.15, 0.85, psi.w));                          // the potential V (a debug view)
  vec4 cp = project(vPos);
  gl_Position = cp;
  vFogC = fogColour(vec2((cp.x / cp.w + 1.0) * 0.5 * uView.x, (1.0 - cp.y / cp.w) * 0.5 * uView.y));
  vFog = max(fogAt(Z), smoothstep(${(0.6 * GRID.reach).toFixed(1)}, ${GRID.reach.toFixed(1)}, max(abs(Xt), Zt)));   // and into the night before the mesh ends
}
`;

const GROUND_FS = COMMON + `
in vec3 vPos;
in vec3 vLit;
in vec3 vFogC;
in float vFog;
uniform vec4 uRoad;
uniform vec4 uRoad2;   // nearest Z of the keys' band (a little under the keys), 0, 0, 0
uniform vec4 uSpec;    // ring position of the newest row, ring rows, rows per unit of distance (true), spectrum brightness (0 off)
uniform vec4 uMove;
uniform vec4 uLook2;   // (.y: the view over true lengths)
uniform sampler2D uLaneTex;
uniform sampler2D uSpecTex;
uniform sampler2D uSpecC;   // each painted row's eye height then (true lengths; 0: never painted): the lanes' world place when it was painted
uniform vec4 uWire;    // 1: drawing the mesh's edges (the Wireframe setting), in one colour
out vec4 o;
void main() {
  if (uWire.x > 0.0) { o = vec4(mix(vec3(0.15, 1.0, 0.55), vec3(0.05, 0.3, 0.2), vFog), 1.0); return; }
  // the paint is in the world: this point's true place (the view is the true world over the eye)
  float Xt = vPos.x / uLook2.y, Zt = vPos.z / uLook2.y;
  // the row painted here: laid at PAINT_Z0 ahead of the eye, gone back with the ground since
  float back = (Zt - ${PAINT_Z0.toFixed(3)}) * uSpec.z, row = uSpec.x - back;
  // and where the lanes lay in the world when it was painted (the eye's height then): this
  // point's place across them then, so the paint never moves with the camera after
  float cRow = texelFetch(uSpecC, ivec2(int(mod(floor(row + 0.5), uSpec.y)), 0), 0).r;
  float u = (Xt / max(cRow, 1e-3) - uRoad.x) / uRoad.y;
  // derivatives first, outside any branch
  float rowFw = fwidth(back), laneFw = fwidth(u) * ${(SPEC_W * 0.6).toFixed(1)};   // the paint's rows and texels a pixel covers
  vec3 col = vLit;
  vec3 emis = vec3(0.0);
  // the spectrum, faintly in the snow of each key's lane as it was, flowing away
  float band = uRoad.z * smoothstep(-0.004, 0.004, u) * smoothstep(-0.004, 0.004, 1.0 - u) * step(0.0, back) * step(1e-3, cRow);
  if (band > 0.0 && uSpec.w * ON_SPECTRUM > 0.0) {   // (off by default: uSpec.w 0 skips it all)
    // Spray paint: each row was painted once and only recedes with the ground since (fading
    // over the ring's last quarter and into the fog, never with what sounds now)
    float fade = 1.0 - smoothstep(0.75, 0.97, back / uSpec.y);
    if (fade > 0.0) {
      vec4 lane = texture(uLaneTex, vec2(u, 0.5));
      float note = floor(lane.r * 255.0 + 0.5), within = lane.b;   // its key, and where across its lane
      float x = (note + within) / 128.0;
      float e = texture(uSpecTex, vec2(x, row / uSpec.y)).r;   // the levels painted at this exact pitch
      // speckled like spray on snow: a static grain per painted row and texel (it rides with
      // the paint), smoothed away where a pixel covers many of them
      float rowAt = floor(mod(row, uSpec.y)), texel = floor(x * ${SPEC_W.toFixed(1)});
      float speck = hash12(vec2(texel, rowAt)) * 0.7 + hash12(vec2(texel * 0.37 + 3.1, rowAt * 1.7)) * 0.3;
      float fine = 1.0 - smoothstep(0.6, 2.0, max(rowFw, laneFw));
      e *= mix(1.0, 0.35 + 1.1 * speck, fine);
      emis += mix(vec3(0.02, 0.10, 0.24), vec3(0.20, 0.48, 0.85), e) * e * 0.34 * fade * band * uSpec.w;
    }
  }
  o = vec4(mix(col, vFogC, vFog) + emis * (1.0 - 0.6 * vFog), 1.0);
}
`;

// The forest: pines planted by the sound at the keys' depth (NoteHighway.plantTrees),
// standing on the snow surface and travelling away with it, so the trees are a record of
// the sound left behind. One instance per tree: where, when, how tall, and the phase there.
const PINE_VS = COMMON + FOG + HEIGHT + LIGHT + `
layout(location = 0) in vec3 aPos;    // in tree heights, base at 0
layout(location = 1) in vec3 aNrm;
layout(location = 2) in vec4 aTree;   // world X, ground depth planted at (its Z less the travel then), 1 + level (0 not planted), variation
layout(location = 4) in float aPart; // 0 needles, 1 bare wood (tree-models.js)
layout(location = 3) in vec4 aLean;   // lean (radians, towards +X: the probability flow where it was planted), 1 for a background tree, yaw (radians about its trunk), 0
uniform vec4 uTree;    // the quietest tree's height and the tallest (true lengths), Tree variety, Tree distance (true)
uniform vec4 uSeatRow; // this model's row in the seat texture, 1 if it is there, the first slot of this run, 0
uniform sampler2D uSeat;
out vec3 vCol;
out vec3 vFogC;
out float vFog;
out float vClear;      // how much of it shows (nearFade): 0 right by the eye
uniform vec4 uTreeFade; // seen through within .x of the eye, whole from .y (true lengths; .y 0: never faded)
const vec3 PINE = vec3(0.10, 0.22, 0.15);
void main() {
  float Z = (aTree.y + uMove.x) * uLook2.y;   // planted in true lengths, seen from the eye
  // not planted, wholly behind the viewer (they are planted behind and come into view from
  // the frame's edges, the near plane clipping the rest), or gone into the fog
  float lv = clamp(aTree.z - 1.0, 0.0, 1.0); lv = lv * lv * (3.0 - 2.0 * lv);   // treeHeight: smoothstep, then log
  float H = exp(mix(log(uTree.x), log(uTree.y), lv)) * (0.85 + 0.3 * aTree.w) * uLook2.y;
  // its size is its own, never the camera's (how near the eye it passes only fades it: vClear below)
  // kept out to Tree distance, and drawn only while more than a pixel and a half tall
  // (smaller, they have faded into the fog already: see vFog)
  if (aTree.z <= 0.0 || Z + 0.6 * H < 0.02 || trueZ(Z) > uTree.w || H * uCam.x < 1.5 * max(Z, 0.05)) { vClear = 1.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float X = aTree.x * uLook2.y;
  int slot = (int(uSeatRow.z) + gl_InstanceID) % ${TREE_POOL};   // its pool slot: what it is keeps with it
  float id = float(slot);
  // no two alike (Tree variety): its width, its taper, and its up a few degrees off true
  float var = uTree.z;
  float wide = 1.0 + 0.3 * var * (hash12(vec2(id, 3.7)) - 0.5), shade = hash12(vec2(id, 11.3));
  float taper = 1.0 + 0.3 * var * (hash12(vec2(id, 13.1)) - 0.5) * (aPos.y - 0.5);
  float tip = 0.07 * var * hash12(vec2(id, 17.3)), dir = 6.2831853 * hash12(vec2(id, 19.9));
  // the snow as the mesh draws it there: from this frame's seat pass, or worked out here
  float g = uSeatRow.y > 0.5 ? texelFetch(uSeat, ivec2(slot, int(uSeatRow.x)), 0).r : seatAt(X, Z);
  // turned about its trunk by its yaw, set at planting (a signal tree's: the phase of psi
  // where it was planted; a background tree's: its hash), then leaning like a tree in a wind
  // blowing where the particle flowed, about its foot
  float cy = cos(aLean.z), sy = sin(aLean.z);
  vec3 mp = vec3(aPos.x * cy - aPos.z * sy, aPos.y, aPos.x * sy + aPos.z * cy);
  vec3 mn = vec3(aNrm.x * cy - aNrm.z * sy, aNrm.y, aNrm.x * sy + aNrm.z * cy);
  float cl = cos(aLean.x), sl = sin(aLean.x);
  vec3 lp = vec3(mp.x * wide * taper * cl + mp.y * sl, -mp.x * wide * taper * sl + mp.y * cl, mp.z * wide * taper);
  lp.xz += aPos.y * tip * vec2(cos(dir), sin(dir));   // tipped about its foot
  vec3 p = vec3(X + lp.x * H, g - 1.0 + (lp.y - 0.04) * H, Z + lp.z * H);
  vec4 cp = project(p);
  gl_Position = cp;
  // seen through right by the eye (the sleigh), by its true distance from it alone (nearFade),
  // dithered, needles, snow and sheen alike
  vClear = uTreeFade.y > 0.0 ? smoothstep(uTreeFade.x, uTreeFade.y, length(tilt(p)) / uLook2.y) : 1.0;
  vec3 N = normalize(vec3(mn.x * cl + mn.y * sl, -mn.x * sl + mn.y * cl, mn.z));
  float snow = smoothstep(0.45, 0.8, N.y + 0.3 * (fract(shade * 13.7 + aPos.y * 3.1) - 0.5)) * (aPart > 0.5 ? 0.4 : 1.0);
  vec3 needles = aPart > 0.5 ? vec3(0.16, 0.11, 0.07) * (0.8 + 0.4 * shade) : PINE * (0.7 + 0.6 * shade);   // bare wood or needles
  needles *= 1.0 - 0.3 * aLean.y;   // background trees a little dimmer
  vec3 wp = vec3(X + lp.x * H, g - 1.0 + (lp.y - 0.04) * H, Z + lp.z * H);
  vCol = moonlit(mix(needles, SNOW * 0.9, snow), N, Z)
       + mix(moonSheen(wp, N, 6.0, vec3(0.02, 0.05, 0.03), 0.25, trueZ(Z)), moonSheen(wp, N, 18.0, vec3(0.04), 0.9, trueZ(Z)), snow);
  vFogC = fogColour(vec2((cp.x / cp.w + 1.0) * 0.5 * uView.x, (1.0 - cp.y / cp.w) * 0.5 * uView.y));
  // into the fog with distance, and before the tree is a few pixels tall, where its
  // edges would only alias
  // into the night fog as the ground does, and wholly by Tree distance, so no edge where they end
  vFog = max(max(fogAt(max(Z, 0.0)), smoothstep(0.7 * uTree.w, uTree.w, trueZ(Z))), 1.0 - smoothstep(1.5, 9.0, H * uCam.x / max(Z, 0.05)));
}
`;

// The notes' presents: thrown in, tumbling, resting on the snow wherever they land; each
// travels with the ground.
const GIFT_VS = COMMON + FOG + HEIGHT + LIGHT + `
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNrm;
layout(location = 2) in vec2 aAux;
layout(location = 3) in vec4 aGift;   // launch x, y (world), ground depth, size (world, at Tree size 1)
layout(location = 4) in vec4 aVel;    // velocity x, y, ground depth (per s), gold (black key)
layout(location = 5) in vec4 aTime;   // launch (flight clock, s), contact (s after launch), centre's height over the snow at rest, its seed (0..1)
uniform vec4 uModel;   // the model's middle (its pivot's height), its ribbon (RIBBON), 1 for the candy tube, 0
uniform vec4 uGift;    // kind, the flight clock now (s), 1, Present size (over PRESENT_SIZE)
out vec3 vLocal;
out vec2 vAux;
out vec3 vLit;         // moonlight on the surface, white
out vec3 vN;           // its normal and where it is (view units), for the sheen
out vec3 vP;
out float vDist;
out vec3 vFogC;
out float vFog;
flat out float vGold;
flat out float vSeed;
out vec3 vON;          // its normal on the model itself, for the paper's pattern
// rotation of v about the unit axis k by angle a (Rodrigues)
vec3 turn(vec3 v, vec3 k, float a) { float c = cos(a), s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }
void main() {
  float id = float(gl_InstanceID);
  float t = clamp(uGift.y - aTime.x, 0.0, aTime.y);        // s since launch, held at contact
  bool resting = uGift.y - aTime.x >= aTime.y;
  vec3 g = vec3(aGift.x + aVel.x * t, aGift.y + aVel.y * t - ${(0.5 * GIFT_G).toFixed(2)} * t * t, aGift.z + aVel.z * t);
  float Z = (g.z + uMove.x) * uLook2.y;   // thrown in true lengths, seen from the eye
  if (aGift.w <= 0.0 || trueZ(Z) > ${TREE_FOG[1].toFixed(1)} || (resting && Z < 0.3)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float S = aGift.w * uLook2.y * uGift.z * uGift.w * (0.85 + 0.3 * hash12(vec2(id, 8.9)));
  if (aTime.y > 0.0) S *= smoothstep(0.0, 0.15, uGift.y - aTime.x);   // thrown: it grows in as it leaves the near edge
  // where it rests, it follows the snow as the mesh draws it there
  float gx = g.x * uLook2.y;
  vec3 at = resting ? vec3(gx, seatAt(gx, Z) - 1.0 + aTime.z * S, Z) : vec3(gx, g.y * uLook2.y - 1.0, Z);
  // tumbling freely about its own axis, from the way <p> faced it, frozen at contact
  vec3 axis = normalize(vec3(hash12(vec2(id, 1.1)), hash12(vec2(id, 3.7)), hash12(vec2(id, 5.9))) - 0.5 + 1e-3);
  float a = (4.0 + 6.0 * hash12(vec2(id, 7.7))) * t;
  float yaw = 6.2831853 * aTime.w, cy = cos(yaw), sy = sin(yaw);
  vec3 pivot = vec3(0.0, uModel.x, 0.0);
  vec3 q = turn(aPos - pivot, axis, a), n = turn(aNrm, axis, a);
  vec3 lp = vec3(q.x * cy - q.z * sy, q.y, q.x * sy + q.z * cy);
  vec3 N = normalize(vec3(n.x * cy - n.z * sy, n.y, n.x * sy + n.z * cy));
  vec4 cp = project(at + lp * S);
  gl_Position = cp;
  float Zf = max(Z, 0.3);
  vLocal = aPos;
  vAux = aAux;
  // moonlit, snow-dusted tops catching more of it, and a little of the snow's glow from
  // below so the colours read at night
  vLit = moonlit(vec3(1.0), N, Zf) * (1.6 + 0.8 * smoothstep(0.7, 0.95, N.y)) + vec3(0.07, 0.08, 0.11);
  vN = N; vP = at + lp * S; vDist = trueZ(Zf);
  vFogC = fogColour(vec2((cp.x / cp.w + 1.0) * 0.5 * uView.x, (1.0 - cp.y / cp.w) * 0.5 * uView.y));
  vFog = max(max(fogAt(Zf), smoothstep(${TREE_FOG[0].toFixed(1)}, ${TREE_FOG[1].toFixed(1)}, trueZ(Zf))), 1.0 - smoothstep(2.0, 6.0, S * uCam.x / Zf));
  vGold = aVel.w;
  vSeed = aTime.w;
  vON = aNrm;
}
`;

const GIFT_FS = COMMON + FOG + SHEEN + `
in vec3 vN;
in vec3 vP;
in float vDist;
in vec3 vLocal;
in vec2 vAux;
in vec3 vLit;
in vec3 vFogC;
in float vFog;
in vec3 vON;
flat in float vGold;
flat in float vSeed;
uniform vec4 uGift;    // 0, the flight clock, 1, Present size
uniform vec4 uModel;   // the model's middle, its ribbon, 1 for the candy tube, 0
uniform vec4 uWire;    // 1: drawing the edges (the Wireframe switch)
out vec4 o;
const vec3 CREAM = vec3(0.98, 0.95, 0.90);
// wrapping papers and ribbons (a Christmas palette)
vec3 paperColour(float h) {
  int i = int(h * 8.0);
  return i == 0 ? vec3(0.80, 0.10, 0.14) : i == 1 ? vec3(0.08, 0.40, 0.20) : i == 2 ? vec3(0.08, 0.16, 0.48) : i == 3 ? vec3(0.85, 0.65, 0.22)
       : i == 4 ? vec3(0.92, 0.92, 0.90) : i == 5 ? vec3(0.68, 0.70, 0.74) : i == 6 ? vec3(0.45, 0.06, 0.12) : vec3(0.05, 0.38, 0.42);
}
vec3 ribbonColour(float h) {
  int i = int(h * 4.0);
  return i == 0 ? vec3(0.95, 0.72, 0.30) : i == 1 ? vec3(0.82, 0.84, 0.88) : i == 2 ? vec3(0.85, 0.12, 0.16) : vec3(0.97, 0.96, 0.94);
}
// a pattern's share (0..1) at q (cells), antialiased: as its cells grow smaller than a pixel
// it fades to its average share rather than shimmering
float pattern(int kind, vec2 q) {
  vec2 w2 = fwidth(q); float w = max(w2.x, w2.y);
  float m, avg;
  if (kind == 1) { float x = q.x + q.y, f = abs(fract(x) - 0.5); m = smoothstep(0.25 - w, 0.25 + w, f); avg = 0.5; }
  else if (kind == 2) { float d = length(fract(q) - 0.5); m = 1.0 - smoothstep(0.22 - w, 0.22 + w, d); avg = 0.15; }
  else if (kind == 3) { vec2 s = sin(3.14159265 * q); m = smoothstep(-w * 3.0, w * 3.0, s.x * s.y); avg = 0.5; }
  else { vec2 c = abs(fract(q) - 0.5); float d = sqrt(c.x) + sqrt(c.y); m = 1.0 - smoothstep(0.62 - w, 0.62 + w, d); avg = 0.12; }
  return mix(m, avg, smoothstep(0.2, 0.5, w));
}
void main() {
  if (uWire.x > 0.0) { o = vec4(1.0, 0.3, 0.8, 1.0); return; }
  int part = int(vAux.x + 0.5);
  float h1 = hash12(vec2(vSeed * 97.0, 1.7)), h2 = hash12(vec2(vSeed * 97.0, 5.3)), h3 = hash12(vec2(vSeed * 97.0, 9.1)), h4 = hash12(vec2(vSeed * 97.0, 13.9));
  vec3 paper = paperColour(h1), ribbon = ribbonColour(h3);
  if (length(paper - ribbon) < 0.3) ribbon = ribbonColour(fract(h3 + 0.5));   // never a ribbon lost on its paper
  vec3 N = normalize(vN);
  // the paper's pattern, on the model's own faces
  vec2 q = (abs(vON.y) > 0.6 ? vLocal.xz : (abs(vON.x) > abs(vON.z) ? vLocal.zy : vLocal.xy)) * 7.0;
  vec3 alb = paper, sheenC;
  if (uModel.z > 0.5) {
    // the candy tube: red and white stripes winding round it
    float x = vLocal.y * 6.0 + atan(vLocal.z, vLocal.x) / 6.2831853 * 2.0, w = fwidth(x);
    float red = mix(smoothstep(0.25 - w, 0.25 + w, abs(fract(x) - 0.5)), 0.5, smoothstep(0.15, 0.4, w));
    alb = mix(CREAM, vec3(0.86, 0.12, 0.18), red);
  } else {
    int kind = h2 < 0.45 ? 0 : 1 + int(fract(h2 * 7.0) * 4.0);
    if (kind > 0) alb = mix(paper, h4 < 0.5 ? CREAM : ribbon, pattern(kind, q) * 0.85);
  }
  // a ribbon tied round the body: a cross (or a single band) over a box, a band round a cylinder
  float rib = part == ${PART.RIBBON} ? 1.0 : 0.0;
  if (part == ${PART.PAPER} && uModel.y > 0.5) {
    float d = uModel.y < 1.5 ? (h4 < 0.3 ? abs(vLocal.x) : min(abs(vLocal.x), abs(vLocal.z))) : abs(vLocal.y - uModel.x);
    float fw = fwidth(d), half_ = 0.06;
    rib = mix(1.0 - smoothstep(half_ - fw, half_ + fw, d), 0.25, smoothstep(0.1, 0.3, fw));
  }
  if (part == ${PART.TISSUE}) { alb = vec3(0.95, 0.95, 0.97); rib = 0.0; }
  if (part == ${PART.TAG}) { alb = CREAM; rib = 0.0; }
  vec3 metalC = part == ${PART.METAL} ? (h1 < 0.5 ? vec3(0.95, 0.72, 0.30) : vec3(0.82, 0.84, 0.88)) : ribbon;
  float metal = part == ${PART.METAL} ? 1.0 : rib;
  // glossy paper in its own colour; ribbons and tins metallic, little diffuse
  vec3 gloss = moonSheen(vP, N, 60.0, alb * 0.25 + 0.04, 1.6, vDist);
  vec3 shine = moonSheen(vP, N, 90.0, metalC, 3.0, vDist);
  sheenC = mix(gloss, shine, metal);
  alb = mix(alb, metalC * 0.45, metal);
  o = vec4(mix(alb * vLit + sheenC, vFogC, vFog), 1.0);
}
`;

// The probe: the snow's height (true lengths) and normal at given ground points, read with
// exactly the ground's functions; uProbe.x 1 reads them as the old screen-anchored mesh did
// (its row and column footprint, the history emitted at the moving near edge).
const PROBE_VS = COMMON + FOG + HEIGHT + LIGHT + `
layout(location = 0) in vec3 aP;   // true X, true depth, clip x of its output pixel
out vec4 vOut;
void main() {
  float s = uLook2.y;
  vec4 psi;
  float h, hx, hz, ex, ez;
  if (uProbe.x > 0.5) {
    float X = aP.x * s, Z = aP.y * s, dz = screenRowDepth(Z), dx = 4.0 * Z / uCam.x;
    h = groundAt(X, Z, dx, dz, psi);
    ex = max(0.0035 * Z + 0.002, dx); ez = max(0.008 * Z + 0.004, dz);
    hx = groundAt(X + ex, Z, dx, dz, psi); hz = groundAt(X, Z + ez, dx, dz, psi);
  } else {
    h = groundTrue(aP.x, aP.y, psi);
    ex = footX(aP.x, aP.y); ez = footZ(aP.y);
    hx = groundTrue(aP.x + ex, aP.y, psi); hz = groundTrue(aP.x, aP.y + ez, psi);
    ex *= s; ez *= s;
  }
  vOut = vec4(h / s, normalize(vec3(-(hx - h) / ex, 1.0, -(hz - h) / ez)));
  gl_Position = vec4(aP.z, 0.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}
`;
const PROBE_FS = `#version 300 es
precision highp float;
in vec4 vOut;
out vec4 o;
void main() { o = vOut; }
`;

// The trees' seats: one point per live slot of a model's pool, writing the snow's height
// there (seatAt, as the mesh draws it) into the seat texture's row for that model.
const SEAT_VS = COMMON + FOG + HEIGHT + `
layout(location = 2) in vec4 aTree;   // as PINE_VS's
uniform vec4 uSeatRow; // the model's row, rows, 0, 0
uniform vec4 uTree;
out float vSeat;
void main() {
  float Z = (aTree.y + uMove.x) * uLook2.y, X = aTree.x * uLook2.y;
  vSeat = aTree.z > 0.0 && trueZ(Z) <= uTree.w + 1.0 ? seatAt(X, Z) : 0.0;   // behind the eye too: its own depth, never clamped
  gl_Position = vec4((float(gl_VertexID) + 0.5) / ${TREE_POOL.toFixed(1)} * 2.0 - 1.0, (uSeatRow.x + 0.5) / uSeatRow.y * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}
`;
const SEAT_FS = `#version 300 es
precision highp float;
in float vSeat;
out vec4 o;
void main() { o = vec4(vSeat, 0.0, 0.0, 1.0); }
`;

// The light ribbons: one per partial, each segment between two deposits (rows of the trail
// texture: texel 0 the depth it was laid at, just ahead of the eye then; texels 1 + 2k and
// 2 + 2k the partial in slot k: world X, height above the snow, brightness, its ribbon's tag;
// its width (true lengths), its key (1 black), its own hue), facing the camera, as wide as
// its velocity made it.
const TRAIL_VS = COMMON + FOG + HEIGHT + LIGHT + `
layout(location = 0) in vec2 aCorner;   // along (0 the newer deposit, 1 the older), across (-1..1)
uniform sampler2D uTrails;
uniform vec4 uTrail;   // the newest row's ring position (fractional), rows, rows per unit of distance, the glow's strength
out float vAcross;
out float vGlow;
out float vFog;
out vec3 vCol;
float trailGround(float Xt, float Zt) {
  // the snow under the ribbon, as a tree's seat reads it (true lengths)
  return seatAt(Xt * uLook2.y, Zt * uLook2.y) / uLook2.y;
}
vec3 hue(float h) { return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
void main() {
  int k = gl_InstanceID % ${TRAIL_SLOTS}, j = gl_InstanceID / ${TRAIL_SLOTS};
  int rows = int(uTrail.y), newest = int(floor(uTrail.x));
  int rA = ((newest - j) % rows + rows) % rows, rB = ((newest - j - 1) % rows + rows) % rows;
  vec4 a = texelFetch(uTrails, ivec2(1 + 2 * k, rA), 0), b = texelFetch(uTrails, ivec2(1 + 2 * k, rB), 0);
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vAcross = 0.0; vGlow = 0.0; vFog = 1.0; vCol = vec3(0.0);
  if (a.z <= 0.0 || b.z <= 0.0 || a.w != b.w || ON_TRAILS < 0.5) return;
  vec4 a2 = texelFetch(uTrails, ivec2(2 + 2 * k, rA), 0), b2 = texelFetch(uTrails, ivec2(2 + 2 * k, rB), 0);
  float cA = texelFetch(uTrails, ivec2(0, rA), 0).x, cB = texelFetch(uTrails, ivec2(0, rB), 0).x;
  float fr = uTrail.x - floor(uTrail.x);
  float zA = cA + (float(j) + fr) / uTrail.z, zB = cB + (float(j) + 1.0 + fr) / uTrail.z;   // true depths now
  float s = uLook2.y;
  vec3 qA = vec3(a.x * s, (trailGround(a.x, zA) + a.y) * s - 1.0, zA * s), qB = vec3(b.x * s, (trailGround(b.x, zB) + b.y) * s - 1.0, zB * s);
  vec4 pA = project(qA), pB = project(qB);
  if (pA.w <= 0.02 || pB.w <= 0.02) return;
  float along = aCorner.x;
  vec4 p = mix(pA, pB, along);
  vec2 sA = pA.xy / pA.w * uView.xy, sB = pB.xy / pB.w * uView.xy;
  vec2 dir = sB - sA;
  dir = length(dir) > 1e-4 ? normalize(dir) : vec2(1.0, 0.0);
  // its width on screen, from its true width at its true depth; under a pixel it stays a
  // pixel wide and dims instead, so a far ribbon fades rather than thinning to nothing
  float z = mix(zA, zB, along), wPx = mix(a2.x, b2.x, along) * uCam.x / max(z, 0.02);
  float w = clamp(wPx, 0.75, 48.0);   // (right under the eye it would fill the screen)
  p.xy += vec2(-dir.y, dir.x) * aCorner.y * w / uView.xy * p.w * 2.0;
  gl_Position = p;
  vAcross = aCorner.y;
  float back = float(j) + along;
  // (fading in as it comes out from under the sleigh, by its true distance from the eye: over
  // 0.4 to 1.4 m, so a ribbon passing right by the lens is no glare across the screen, at any
  // eye height; and a ribbon wider than 8 px on screen spreads the same light over its width
  // rather than adding it all, so many near ribbons do not burn to white)
  float eyeDist = length(tilt(mix(qA, qB, along))) / s;
  vGlow = mix(a.z, b.z, along) * uTrail.w * min(1.0, wPx / 0.75) * clamp(8.0 / wPx, 0.15, 1.0)
        * (1.0 - smoothstep(0.7 * uTrail.y, uTrail.y, back)) * smoothstep(0.22, 0.78, eyeDist);
  vFog = fogAt(z * s);
  // its key's colour (a white key's holly red, a black key's gold) with a little of its own hue
  vec3 key = mix(vec3(1.0, 0.30, 0.26), vec3(1.0, 0.74, 0.30), step(0.5, a2.y));
  vCol = mix(key, hue(a2.z), 0.15);
}
`;
const TRAIL_FS = `#version 300 es
precision highp float;
in float vAcross;
in float vGlow;
in float vFog;
in vec3 vCol;
out vec4 o;
void main() {
  float x2 = vAcross * vAcross, g = exp(-3.0 * x2) * vGlow * (1.0 - vFog);
  // a warm white core, the key's colour in its glow
  vec3 c = mix(vCol, vec3(1.0, 0.95, 0.86), exp(-14.0 * x2) * 0.7);
  o = vec4(c * g + c * g * g * 0.3, 1.0);
}
`;

const PINE_FS = `#version 300 es
precision mediump float;
in vec3 vCol;
in vec3 vFogC;
in float vFog;
in float vClear;
uniform vec4 uWire;    // 1: drawing the edges (the Wireframe switch)
out vec4 o;
void main() {
  // seen through as much as it is cleared (nearFade): a fixed dither, so no sorting
  float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (vClear < 0.999 && vClear <= dither) discard;
  if (uWire.x > 0.0) { o = vec4(mix(vec3(1.0, 0.75, 0.2), vec3(0.3, 0.22, 0.06), vFog), 1.0); return; }
  o = vec4(mix(vCol, vFogC, vFog), 1.0);
}
`;


const TRI_VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) * 4 - 1), float((gl_VertexID >> 1) * 4 - 1));
  gl_Position = vec4(p, 1.0, 1.0);
}
`;

// The sky as directions: each pixel's ray turned back through the camera's tilt (the
// inverse of tilt() at infinity, skyRay() in JS), so the horizon's glow, the stars and the
// moon turn exactly with the land. Stars sit on a cube-face grid of directions, each drawn
// as a soft spot at least a pixel wide with its light spread over it, so none flickers as
// the sky turns.
const SKY_FS = COMMON + FOG + `
uniform vec2 uPix;
uniform vec4 uAur;       // the northern lights: strength (0 off), height (times the usual), side (+1 right, -1 left: away from the moon), 0
uniform vec4 uAurS[${AURORA_N / 4}];   // the curtains' path, AURORA_N samples (-1..1: auroraTarget)
uniform vec4 uAurB[${AURORA_N / 4}];   // ... and their brightness (0..1)
uniform vec4 uLight;   // towards the moon
const vec3 MOON = vec3(0.36, 0.44, 0.64);   // its light (as SHEEN's)
uniform vec4 uMount;   // the far range's peak height as an angle (radians), 0, 0, 0
out vec4 o;
// The far mountains' skyline at azimuth az (radians, 0 down the road): elevation angle.
// The range two and a half kilometres off, foothills nearer and lower, both leaving a gap
// where the road heads away.
float rangeAt(float az) {
  float n = 0.55 * vnoise(vec2(az * 6.0, 1.3)) + 0.3 * vnoise(vec2(az * 13.0, 4.1)) + 0.15 * vnoise(vec2(az * 29.0, 7.7));
  return uMount.x * (0.25 + 1.2 * n * n) * mix(0.3, 1.0, smoothstep(0.08, 0.35, abs(az)));
}
float hillsAt(float az) {
  float n = 0.6 * vnoise(vec2(az * 9.0, 11.3)) + 0.4 * vnoise(vec2(az * 21.0, 5.9));
  return uMount.x * 0.45 * (0.15 + 0.85 * n) * mix(0.1, 1.0, smoothstep(0.05, 0.25, abs(az)));
}
vec3 skyRay(vec2 s) {
  vec3 d = vec3((s.x - uView.z) / uCam.x, (uView.w - s.y) / uCam.x, 1.0);
  float cr = cos(uTilt.y), sr = sin(uTilt.y);
  d = vec3(d.x * cr + d.y * sr, -d.x * sr + d.y * cr, d.z);
  float ca = cos(uTilt.x), sa = sin(uTilt.x);
  d = vec3(d.x, d.y * ca + d.z * sa, -d.y * sa + d.z * ca);
  d.x -= uTilt.z * d.z;
  return normalize(d);
}
// the curtains' path or brightness at u (0..1 along a curtain)
float aurSample(bool path, float u) {
  float x = clamp(u, 0.0, 1.0) * ${(AURORA_N - 1).toFixed(1)};
  int i = int(floor(x)), j = min(i + 1, ${AURORA_N - 1});
  float a = path ? uAurS[i >> 2][i & 3] : uAurB[i >> 2][i & 3], b = path ? uAurS[j >> 2][j & 3] : uAurB[j >> 2][j & 3];
  return mix(a, b, x - float(i));
}
// the real palette by height t up a curtain and brightness b (gl-scene.js auroraColour)
vec3 auroraColour(float t, float b) {
  float edge = smoothstep(-0.03, 0.02, t);
  float green = edge * exp(-3.5 * max(t, 0.0)) * (1.0 - smoothstep(0.5, 0.62, t));
  float red = smoothstep(0.62, 0.78, t) * (1.0 - smoothstep(0.86, 1.0, t)) * 0.55;
  float violet = edge * (1.0 - smoothstep(0.0, 0.07, t)) * smoothstep(0.55, 1.0, b);
  vec3 g = mix(vec3(${AURORA_GREEN.join(', ')}), vec3(${AURORA_GREEN_HI.join(', ')}), smoothstep(0.6, 1.0, b));
  return mix(g, vec3(${AURORA_VIOLET.join(', ')}), violet) * max(green, violet) + vec3(${AURORA_RED.join(', ')}) * red;
}
// The northern lights by direction (az, el radians): three curtains hanging far off, low over
// the horizon on the side away from the moon, their bottom edges folding with the path and
// glowing with the brightness, striped by static rays.
vec3 aurora(float az, float el) {
  vec3 add = vec3(0.0);
  for (int j = 0; j < 3; ++j) {
    float cA = uAur.z * (j == 0 ? 0.42 : j == 1 ? 0.88 : 0.08), wA = j == 0 ? 0.45 : j == 1 ? 0.32 : 0.28;
    float u = (az - cA) / (2.0 * wA) + 0.5;
    if (u <= 0.0 || u >= 1.0) continue;
    float us = (j == 0 ? 0.0 : j == 1 ? 0.3 : 0.15) + 0.7 * (uAur.z > 0.0 ? u : 1.0 - u);   // where along the box this curtain reads
    float sh = aurSample(true, us), br = aurSample(false, us);
    float base = j == 0 ? 0.14 : j == 1 ? 0.11 : 0.19, hgt = (j == 0 ? 0.36 : j == 1 ? 0.28 : 0.2) * uAur.y;   // radians: bottoms 6 to 11 degrees up, over the mountains
    float t = (el - base * (1.0 + 0.55 * sh)) / max(hgt, 1e-3);
    if (t < -0.05 || t > 1.0) continue;
    float rays = (0.55 + 0.45 * vnoise(vec2(u * 140.0 + float(j) * 17.0, 0.5))) * (0.7 + 0.3 * vnoise(vec2(u * 420.0 + float(j) * 5.0, 3.1)));
    float ends = smoothstep(0.0, 0.18, u) * smoothstep(0.0, 0.18, 1.0 - u);
    add += auroraColour(t, br) * (0.25 + 0.75 * br) * rays * ends * (j == 2 ? 0.6 : 1.0);
  }
  return add * uAur.x * 0.45;
}
const float STAR_N = 200.0;   // cells across each cube face
vec3 faceDir(float face, vec2 uv) {
  vec3 d = face < 1.5 ? vec3(face < 0.5 ? 1.0 : -1.0, uv.x, uv.y)
         : face < 3.5 ? vec3(uv.x, face < 2.5 ? 1.0 : -1.0, uv.y)
         : vec3(uv.x, uv.y, face < 4.5 ? 1.0 : -1.0);
  return normalize(d);
}
void main() {
  vec2 s = vec2(gl_FragCoord.x * uPix.x, uView.y - gl_FragCoord.y * uPix.y);
  vec3 d = skyRay(s);
  float pxAng = 1.0 / uCam.x;          // radians per CSS px
  float up = d.y / pxAng;              // px above the true horizon
  vec3 c = fogColour(s);
  if (up > 0.0) {
    c = mix(c, vec3(0.006, 0.010, 0.030), 1.0 - exp(-up / 60.0));
    if (ON_STARS > 0.0) {
      vec3 a = abs(d);
      float face; vec2 uv;
      if (a.x >= a.y && a.x >= a.z) { face = d.x > 0.0 ? 0.0 : 1.0; uv = d.yz / a.x; }
      else if (a.y >= a.z) { face = d.y > 0.0 ? 2.0 : 3.0; uv = d.xz / a.y; }
      else { face = d.z > 0.0 ? 4.0 : 5.0; uv = d.xy / a.z; }
      vec2 cell = floor((uv * 0.5 + 0.5) * STAR_N);
      float r = hash12(cell + face * 517.0);
      if (r > 0.985) {
        vec2 at = (cell + 0.25 + 0.5 * vec2(hash12(cell + face * 517.0 + 7.1), hash12(cell + face * 517.0 + 3.3))) / STAR_N * 2.0 - 1.0;
        float dpx = length(cross(d, faceDir(face, at))) / pxAng;   // px from the star
        float size = 0.35 + 0.5 * hash12(cell + 11.7);              // its own size (px)
        float sig = max(0.75, size);                                  // drawn at least this wide,
        float e = (size * size) / (sig * sig);                        // its light spread over it
        c += vec3(0.55, 0.60, 0.75) * (r - 0.985) / 0.015 * 1.6 * e * exp(-0.5 * dpx * dpx / (sig * sig)) * smoothstep(1.0, 10.0, up);
      }
    }
  }
  // the moon, where the light comes from: a crisp disc with faint seas and a soft halo (this
  // pass only draws where no ground is, so the land hides it)
  if (ON_MOON > 0.0) {
    vec3 L = uLight.xyz;
    float R = ${MOON_RADIUS.toFixed(4)};
    float ang = acos(clamp(dot(d, L), -1.0, 1.0));
    if (ang < 12.0 * R) {
      vec3 e1 = normalize(cross(L, vec3(0.0, 1.0, 0.0))), e2 = cross(e1, L);
      vec2 m = vec2(dot(d, e1), dot(d, e2)) / R;
      float dd = ang / R, px = pxAng / R;
      float disc = 1.0 - smoothstep(1.0 - px, 1.0 + px, dd);
      float seas = 0.5 * vnoise(m * 2.3 + 4.0) + 0.3 * vnoise(m * 5.1 + 1.3);
      vec3 face = vec3(0.93, 0.94, 0.97) * (0.82 - 0.22 * smoothstep(0.45, 0.75, seas)) * (0.9 + 0.1 * sqrt(max(0.0, 1.0 - dd * dd)));
      c = mix(c, face, disc);
      c += vec3(0.30, 0.34, 0.45) * exp(-max(dd - 1.0, 0.0) * 1.6) * 0.35 * (1.0 - disc);
    }
  }
  // the northern lights, in front of the moon and the stars and behind the mountains (added
  // after them, where they leave the sky clear)
  vec3 aur = vec3(0.0);
  if (ON_AURORA > 0.0 && uAur.x > 0.0 && d.y > -0.02) aur = aurora(atan(d.x, d.z), asin(clamp(d.y, -1.0, 1.0)));
  float hidden = 0.0;
  // the far mountains on the horizon, in front of the moon and the stars: by direction, so
  // they turn with the camera and stay put in the world. Lit as the moon lights them: each
  // point's face turned towards us, tipped up a little and sideways with the skyline's
  // slope; with the moon ahead their faces are in shadow (silhouettes darker than the sky
  // behind), with a thin bright rim along the ridges nearest the moon; seen through a little
  // haze, the far range lighter than the near hills, never brighter than the sky behind
  // (down past the true horizon to where the ground ends as seen from the eye's height, so
  // the far snow meets the range's foot: no band of bare fog between them)
  if (ON_MOUNTAINS > 0.0 && uMount.x > 0.0 && d.y > -((1.0 / max(uTilt.w, 1e-3)) / ${GRID.reach.toFixed(1)} + 0.01)) {
    float az = atan(d.x, d.z), el = asin(clamp(d.y, -1.0, 1.0)), pa = pxAng;
    vec3 sky = c, L = uLight.xyz;
    vec3 back = normalize(vec3(-d.x, 0.0, -d.z)), side = vec3(cos(az), 0.0, -sin(az));
    vec2 Lh = normalize(L.xz + 1e-6);
    float towardMoon = max(dot(normalize(d.xz + 1e-6), Lh), 0.0);
    for (int layer = 0; layer < 2; ++layer) {
      float e = layer == 0 ? rangeAt(az) : hillsAt(az);
      float cover = 1.0 - smoothstep(e - pa, e + pa, el);
      if (cover <= 0.0) continue;
      float slope = (layer == 0 ? (rangeAt(az + 0.004) - rangeAt(az - 0.004)) : (hillsAt(az + 0.004) - hillsAt(az - 0.004))) / 0.008;
      // the face turns with the skyline's slope near the ridge only, and tips up with depth
      // below it, so no lit edge runs straight down
      float below = clamp((e - el) / max(e, 1e-4), 0.0, 1.0), nearRidge = exp(-below / 0.15);
      vec3 N = normalize(back + vec3(0.0, 0.55 + 0.8 * below, 0.0) - side * clamp(slope * 6.0, -2.0, 2.0) * nearRidge);
      float lit = smoothstep(-0.1, 0.6, dot(N, L));
      // relative to the sky behind: always darker (a silhouette), its moonlit faces less so
      vec3 m = sky * mix(0.2, 0.6, lit) * (layer == 0 ? 1.0 : 0.85);
      m = mix(m, sky, layer == 0 ? 0.15 : 0.05);                                   // a little haze, more on the far range
      // the rim: snow and ice on the ridge lit from behind, brightest towards the moon,
      // faint all along so the ridgeline reads everywhere
      float rim = exp(-max(e - el, 0.0) / (1.6 * pa)) * max(pow(towardMoon, 6.0), 0.08) * smoothstep(0.0, 0.25, L.y + 0.2);
      m += MOON * 0.55 * rim;
      c = mix(c, m, cover);
      hidden = max(hidden, cover);
    }
  }
  c += aur * (1.0 - hidden);
  o = vec4(c, 1.0);
}
`;

const SNOW_VS = COMMON + `
layout(location = 0) in vec4 aSeed;   // across, height, depth phase, speed: each 0..1
uniform vec4 uSnow;    // time (s), backing px per CSS px, alpha, the distance the ground has travelled (world Z)
uniform vec4 uSnow2;   // flakes falling (eased: those above it fade out), their size's scale, the view's half width at depth 1 (true), 0
out float vA;
void main() {
  float t = uSnow.x;
  // the flakes hang in the air: as we travel they recede with the ground, a little wind
  // apart; they fall and drift sideways on the clock
  // (each rate quantised so the travel's and the clock's wraps are no jump: SNOW_TRAVEL, SNOW_CLOCK)
  float rz = (62.0 + floor(aSeed.w * 4.999)) / 64.0;
  float rf = floor((0.025 + 0.03 * aSeed.w) * 2.5 / ${SNOW_TILE.toFixed(1)} * ${SNOW_CLOCK.toFixed(1)} + 0.5) / ${SNOW_CLOCK.toFixed(1)};
  float rw = 6.2831853 * floor((0.5 + aSeed.w) * ${SNOW_CLOCK.toFixed(1)} / 6.2831853 + 0.5) / ${SNOW_CLOCK.toFixed(1)};
  float z = fract(aSeed.z + uSnow.w / 16.0 * rz);
  // in the world, true lengths: each flake's height above the snow is a field SNOW_TILE tall
  // (repeating upwards), falling on the clock; the air around the eye shows each flake's
  // nearest copy (so moving the eye leaves every flake where it is), none below the snow,
  // and those near the box's top or bottom fade (so the wrap never pops)
  float s = uTilt.w, eye = 1.0 / max(s, 1e-3), tile = ${SNOW_TILE.toFixed(1)};
  float Z = 0.25 + 16.0 * z;
  // across the whole view at its depth, not a corridor down the road
  float X = (aSeed.x * 2.0 - 1.0) * (0.6 + Z * uSnow2.z) + 0.06 * sin(t * rw + aSeed.z * 40.0);
  float yw = tile * fract(aSeed.y - t * rf);   // its height above the snow
  yw += tile * floor((eye - yw) / tile + 0.5);          // the copy nearest the eye
  float dy = yw - eye;
  vec4 p = project(vec3(X * s, dy * s, Z * s));
  gl_Position = p;
  float r = (0.005 + 0.007 * fract(aSeed.w * 7.3)) * uSnow2.y * uCam.x / Z;   // CSS px
  gl_PointSize = clamp(2.0 * r * uSnow.y, 1.0, 22.0);
  float fog = 1.0 - exp(-Z * 0.09);
  float inAir = step(-0.05, yw) * (1.0 - smoothstep(0.38 * tile, 0.5 * tile, abs(dy)));   // above the snow; faded at the box's faces
  vA = uSnow.z * inAir * clamp((uSnow2.x - float(gl_VertexID)) / 40.0, 0.0, 1.0) * smoothstep(0.0, 0.05, z) * (1.0 - smoothstep(0.7, 1.0, z)) * (0.4 + 0.5 * aSeed.y) * (1.0 - fog);
}
`;

const SNOW_FS = `#version 300 es
precision mediump float;
in float vA;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float a = vA * (1.0 - smoothstep(0.15, 0.5, length(d)));
  o = vec4(vec3(0.85, 0.89, 0.98) * a, a);
}
`;


// ---------------------------------------------------------------- GL plumbing
function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`shader: ${log}`);
  }
  return s;
}

// Debug switches (GLScene options.off, the Debug panel, ?gloff=): parts of the scene left
// out, read by the shaders as uniforms (setOn), so they change live. (15 at most: the
// fourth uniform's last place is the debug view.)
export const SWITCHES = ['filter', 'moon', 'mountains', 'gifts', 'spectrum', 'trails', 'detail', 'displace', 'light', 'snow', 'stars', 'fog', 'pines', 'aurora'];
// The Debug panel's views of the ground (0: the scene as it is).
export const DEBUG_VIEWS = ['scene', 'lighting only', 'albedo only', 'normals', 'phase of psi', 'potential V'];
function switches(off) {
  // uniforms, so the Debug panel can turn parts off live (uOnD.w: the debug view, DEBUG_VIEWS)
  return 'uniform vec4 uOnA, uOnB, uOnC, uOnD;\n' + SWITCHES.map((n, i) => `#define ON_${n.toUpperCase()} uOn${'ABCD'[i >> 2]}.${'xyzw'[i & 3]}`).join('\n') + '\n#define DEBUG_VIEW int(uOnD.w + 0.5)';
}

function program(gl, vs, fs, uniforms, off = new Set()) {
  const sw = switches(off);
  vs = vs.replace('/*SWITCHES*/', sw);
  fs = fs.replace('/*SWITCHES*/', sw);
  const p = gl.createProgram();
  const v = compile(gl, gl.VERTEX_SHADER, vs), f = compile(gl, gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`link: ${gl.getProgramInfoLog(p)}`);
  const u = {};
  for (const name of [...uniforms, 'uOnA', 'uOnB', 'uOnC', 'uOnD']) u[name] = gl.getUniformLocation(p, name);
  return { p, u };
}

function texture(gl, w, h, internal, { filter = gl.LINEAR, wrapT = gl.CLAMP_TO_EDGE, levels = 1, minFilter = filter } = {}) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, levels, internal, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
  return t;
}

// ---------------------------------------------------------------- the scene
export class GLScene {
  // gl: a WebGL2 context. Throws if a shader does not compile.
  // options.off: debug switches (SWITCHES) to leave out.
  constructor(gl, { off = new Set() } = {}) {
    this.gl = gl;
    this.off = off;
    this.view = 0;   // the Debug panel's view of the ground (DEBUG_VIEWS)
    const U_VIEW = this.uView = ['uView', 'uCam', 'uTilt', 'uHor'];
    const U_HEIGHT = this.uHeight = ['uEyeS', 'uRoad', 'uRidgeA', 'uRidgeB', 'uMove', 'uProbe', 'uLook', 'uLook2', 'uLight', 'uRidge', 'uMoon'];
    this.ground = program(gl, GROUND_VS, GROUND_FS, [...U_VIEW, ...U_HEIGHT, 'uRoad2', 'uSpec', 'uLaneTex', 'uSpecTex', 'uSpecC', 'uWire'], off);
    this.pine = program(gl, PINE_VS, PINE_FS, [...U_VIEW, ...U_HEIGHT, 'uTree', 'uTreeFade', 'uWire', 'uSeatRow', 'uSeat'], off);
    this.giftProg = program(gl, GIFT_VS, GIFT_FS, [...U_VIEW, ...U_HEIGHT, 'uGift', 'uModel', 'uWire'], off);
    this.sky = program(gl, TRI_VS, SKY_FS, [...U_VIEW, 'uPix', 'uMoon', 'uLight', 'uMount', 'uAur', 'uAurS', 'uAurB'], off);
    this.snow = program(gl, SNOW_VS, SNOW_FS, [...U_VIEW, 'uSnow', 'uSnow2']);

    // ground mesh: the world grid's (column, row) per vertex, triangles between
    const cols = 2 * GRID.nx + 1, nrows = GRID.nBack + GRID.nz + 1;
    const grid = new Float32Array(cols * nrows * 2);
    for (let r = 0, k = 0; r < nrows; ++r) for (let c = 0; c < cols; ++c) { grid[k++] = c - GRID.nx; grid[k++] = r - GRID.nBack; }
    const idx = new Uint32Array((cols - 1) * (nrows - 1) * 6);
    // each quad split along the diagonal that points away from the road's axis, so lines
    // running away into the distance lie along the triangles' edges
    const left = (c) => c < GRID.nx;
    const ROWS = nrows;
    for (let r = 0, k = 0; r < ROWS - 1; ++r) {
      for (let c = 0; c < cols - 1; ++c) {
        const a = r * cols + c, b = a + cols;
        if (left(c)) {
          idx[k++] = a; idx[k++] = a + 1; idx[k++] = b + 1;
          idx[k++] = a; idx[k++] = b + 1; idx[k++] = b;
        } else {
          idx[k++] = a; idx[k++] = a + 1; idx[k++] = b;
          idx[k++] = a + 1; idx[k++] = b + 1; idx[k++] = b;
        }
      }
    }
    this.groundCount = idx.length;
    // the same mesh's edges, for the Wireframe setting
    const edges = new Uint32Array(((cols - 1) * ROWS + cols * (ROWS - 1) + (cols - 1) * (ROWS - 1)) * 2);
    for (let r = 0, k = 0; r < ROWS; ++r) {
      for (let c = 0; c < cols; ++c) {
        const a = r * cols + c, b = a + cols;
        if (c + 1 < cols) { edges[k++] = a; edges[k++] = a + 1; }
        if (r + 1 < ROWS) { edges[k++] = a; edges[k++] = b; }
        if (c + 1 < cols && r + 1 < ROWS) { if (left(c)) { edges[k++] = a; edges[k++] = b + 1; } else { edges[k++] = a + 1; edges[k++] = b; } }
      }
    }
    this.edgeCount = edges.length;
    this.edgeBuf = gl.createBuffer();
    this.groundVao = gl.createVertexArray();
    gl.bindVertexArray(this.groundVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, grid, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.triBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.triBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, edges, gl.STATIC_DRAW);
    gl.bindVertexArray(this.groundVao);

    this.emptyVao = gl.createVertexArray();

    // the gifts: a present and a candy cane, each instanced from a ring pool
    this.giftData = new Float32Array(12);
    this.gifts = PRESENT_MODELS.map((model) => {
      const mesh = model.data;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
      for (const [loc, n, off] of [[0, 3, 0], [1, 3, 12], [2, 2, 24]]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 32, off);
      }
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, GIFTS * 48, gl.DYNAMIC_DRAW);   // zeros: size 0, not drawn
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, triangleEdges(model.verts), gl.STATIC_DRAW);
      for (const [loc, off] of [[3, 0], [4, 16], [5, 32]]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 48, off);
        gl.vertexAttribDivisor(loc, 1);
      }
      return { vao, buf, verts: model.verts, head: 0, count: 0, model, cpu: new Float32Array(GIFTS * 12) };
    });

    // the forest: a ring pool per tree model, each tree written once, instanced; and each
    // model's edges for the Wireframe switch
    this.treeData = new Float32Array(8);
    this.treeCount = 0;
    this.treeSeq = 0;
    this.forest = TREE_MODELS.map((model) => {
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, model.data, gl.STATIC_DRAW);
      for (const [loc, n, off] of [[0, 3, 0], [1, 3, 12], [4, 1, 24]]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 28, off);
      }
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, TREE_POOL * 32, gl.DYNAMIC_DRAW);   // zeros: height 0, not drawn
      for (const [loc, off] of [[2, 0], [3, 16]]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 32, off);
        gl.vertexAttribDivisor(loc, 1);
      }
      const edges = triangleEdges(model.verts);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, edges, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      // the same instances as plain vertices, for the seat pass (one point per slot)
      const seatVao = gl.createVertexArray();
      gl.bindVertexArray(seatVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 0);
      gl.bindVertexArray(null);
      return { vao, buf, seatVao, verts: model.verts, edgeCount: edges.length, head: 0, tail: 0, count: 0, cpu: new Float32Array(TREE_POOL * 8) };
    });
    // each tree's seat on the snow, computed once a frame per live tree (SEAT_VS) where the
    // GPU can render to a float texture; per vertex otherwise
    this.seatOk = !!gl.getExtension('EXT_color_buffer_float');
    if (this.seatOk) {
      this.seatTex = texture(gl, TREE_POOL, this.forest.length, gl.R32F, { filter: gl.NEAREST });
      this.seatFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.seatFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.seatTex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.seatProg = program(gl, SEAT_VS, SEAT_FS, [...U_VIEW, ...U_HEIGHT, 'uSeatRow', 'uTree'], off);
    }
    this.travelEpoch = 0;
    // the light trails: deposits in a float ring, a ribbon segment between neighbours
    this.trailTex = texture(gl, TRAIL_W, TRAIL_ROWS, gl.RGBA32F, { filter: gl.NEAREST, wrapT: gl.REPEAT });
    this.trailEver = false;
    this.trailProg = program(gl, TRAIL_VS, TRAIL_FS, [...U_VIEW, ...U_HEIGHT, 'uTrails', 'uTrail'], off);
    this.trailVao = gl.createVertexArray();
    gl.bindVertexArray(this.trailVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // snowflakes: fixed seeds, animated in the vertex shader
    const seeds = new Float32Array(FLAKES * 4);
    for (let i = 0; i < seeds.length; ++i) seeds[i] = Math.random();
    this.snowVao = gl.createVertexArray();
    gl.bindVertexArray(this.snowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);

    // textures
    // the ridge ring, mipmapped where 16-bit float textures can be rendered to (generateMipmap needs it)
    this.ridgeMips = !!gl.getExtension('EXT_color_buffer_float');
    this.ridgeTex = texture(gl, POINTS, HISTORY_ROWS, gl.RGBA16F, this.ridgeMips
      ? { wrapT: gl.REPEAT, levels: Math.floor(Math.log2(HISTORY_ROWS)) + 1, minFilter: gl.LINEAR_MIPMAP_LINEAR }
      : { wrapT: gl.REPEAT });
    this.avgRow = new Float32Array(POINTS * 4);   // the history's running average (uploadRidges)
    this.bandOut = new Float32Array(POINTS * 4);
    this.avgFresh = true;
    this.ridgeRows = HISTORY_ROWS;
    this.ridgeRow = new Float32Array(POINTS * 4);
    this.ridgeCount = 0;
    this.ridgeGen = -1;
    this.rowIdx = -Infinity;
    this.rowSpan = new Float64Array(2);
    this.rowsFilled = 0;
    this.ridgePos = 0;
    this.laneTex = texture(gl, LANE_W, 1, gl.RGBA8, { filter: gl.NEAREST });
    this.laneBytes = new Uint8Array(LANE_W * 4);
    this.specTex = texture(gl, SPEC_W, SPEC_ROWS, gl.R8, { wrapT: gl.REPEAT });
    this.specCTex = texture(gl, SPEC_ROWS, 1, gl.R32F, { filter: gl.NEAREST });
    this.specC = new Float32Array(SPEC_ROWS);
    this.groundUnits = [[2, this.laneTex, this.ground.u.uLaneTex], [3, this.specTex, this.ground.u.uSpecTex], [4, this.specCTex, this.ground.u.uSpecC]];

    // GPU time per frame, when the timer extension is offered
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.queries = [];      // in flight, oldest first
    this.freeQueries = [];
    this.stats = { frames: 0, gpuMs: NaN, gpuSamples: 0, gpuSum: 0, gpuMax: 0 };
    this.skip = 0;  // passes left out, for profiling (test/highway-gl.html): SKIP_* bits
  }

  // The keyboard's key layout (keyLayout()): the lane lookup texture.
  setLayout(L) {
    const gl = this.gl;
    laneTable(L, LANE_W, this.laneBytes);
    gl.bindTexture(gl.TEXTURE_2D, this.laneTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LANE_W, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.laneBytes);
  }

  // The terrain's history as a texture ring of its own, one row per 1 / ROWS_PER_Z of the
  // distance travelled d: each row holds the newest of Landscape's RidgeRing rows by then,
  // so the terrain keeps flowing away (at whatever speed) when the engine is idle and pushes
  // nothing, and stands still when the ground does. A row holds height, phase as cos and sin
  // (so filtering never wraps through -pi), and V, each an average over the last few
  // snapshots. Sets this.ridgePos and this.rowsFilled; returns whether it wrote.
  // k0..k1: the grid points under the road's band (in fixed world lengths), whose mean
  // |psi|^2 each row keeps in .w as it is written: the band's level there, for good.
  uploadRidges(ring, d, k0 = 0, k1 = -1) {
    const gl = this.gl, rows = this.ridgeRows;
    if (ring.generation !== this.ridgeGen) { this.ridgeGen = ring.generation; this.ridgeCount = 0; this.rowsFilled = 0; this.avgFresh = true; }
    const fresh = Math.max(0, Math.min(ring.count - this.ridgeCount, ring.filled));
    this.ridgeCount = ring.count;
    const span = this.rowSpan;
    const first = !Number.isFinite(this.rowIdx);
    specAdvance(this.rowIdx, d, ROWS_PER_Z, rows, span);
    if (first && fresh > 1) span[0] = span[1] - Math.min(fresh, rows) + 1;  // the history so far, a row each
    let wrote = false;
    if (span[0] <= span[1]) {
      const from = Math.max(span[0], span[1] - rows + 1);
      gl.bindTexture(gl.TEXTURE_2D, this.ridgeTex);
      let made = -2;  // the ring age the row buffer holds
      const avg = this.avgRow, row = this.ridgeRow;
      for (let j = from; j <= span[1]; ++j) {
        const age = fresh > 0 ? Math.min(span[1] - j, fresh - 1) : 0;
        if (age !== made) { this.ridgeRowFrom(ring, age); made = age; }
        // each row an exponential average over the last few snapshots: a fast packet's
        // consecutive snapshots barely overlap, and neighbouring rows should still agree
        const k = this.avgFresh || this.off.has('filter') ? 1 : HISTORY_BLEND;
        for (let i = 0; i < avg.length; ++i) avg[i] += (row[i] - avg[i]) * k;
        this.avgFresh = false;
        avg.set(bandRow(avg, k0, k1, this.bandOut));   // .w: the band's level in this row
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, ((j % rows) + rows) % rows, POINTS, 1, gl.RGBA, gl.FLOAT, avg);
      }
      if (this.ridgeMips) gl.generateMipmap(gl.TEXTURE_2D);
      this.rowsFilled = Math.min(rows, this.rowsFilled + span[1] - from + 1);
      this.rowIdx = span[1];
      wrote = true;
    }
    // the newest row's position, between the two newest rows, so the terrain glides
    // (never past the newest row written: beyond it is the ring's oldest row)
    // (taken round the ring here, in doubles: the shader reads it through a repeating texture)
    const pos = Math.min(d * ROWS_PER_Z - 0.5, this.rowIdx);
    this.ridgePos = ((pos % rows) + rows) % rows;
    return wrote;
  }

  // The row buffer from the RidgeRing row `age` snapshots old (zeros before any).
  ridgeRowFrom(ring, age) {
    const row = this.ridgeRow, P = POINTS;
    if (ring.filled === 0 || ring.points !== P) { row.fill(0); return; }
    const base = ring.slot(Math.min(age, ring.filled - 1)) * P;
    for (let k = 0; k < P; ++k) {
      const ph = ring.phase[base + k];
      row[4 * k] = ring.height[base + k];
      row[4 * k + 1] = Math.cos(ph);
      row[4 * k + 2] = Math.sin(ph);
      row[4 * k + 3] = 0;   // the band's level: set per row as it is written (uploadRidges)
    }
  }

  // Spectrum rows from ring index `from` to `to` (inclusive, at most SPEC_ROWS), all
  // holding these 128 levels.
  // The trail ring's rows from..to, each the row of deposits given (TRAIL_W x 4 floats).
  writeTrails(row, from, to) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.trailTex);
    for (let k = Math.max(from, to - TRAIL_ROWS + 1); k <= to; ++k) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, ((k % TRAIL_ROWS) + TRAIL_ROWS) % TRAIL_ROWS, TRAIL_W, 1, gl.RGBA, gl.FLOAT, row);
    }
    this.trailEver = true;
  }

  // The ring's rows from..to, each the row of SPEC_W bytes given (lightPartial), painted with
  // the eye at c (true lengths): where the lanes lay in the world then (uSpecC).
  writeSpectrum(row, from, to, c = 1) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (let k = Math.max(from, to - SPEC_ROWS + 1); k <= to; ++k) {
      const r = ((k % SPEC_ROWS) + SPEC_ROWS) % SPEC_ROWS;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r, SPEC_W, 1, gl.RED, gl.UNSIGNED_BYTE, row);
      this.specC[r] = c;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.specCTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SPEC_ROWS, 1, gl.RED, gl.FLOAT, this.specC);
  }

  // Plants a tree: at world X, at ground depth w (its Z less the ground's travel, uMove),
  // level (0..1: quiet to loud, how tall it is between the quietest and the Tallest trees)
  // with its variation, leaning lean radians towards +X, background for the forest no
  // signal planted, turned yaw radians about its trunk. Replaces the oldest when the
  // pool is full. Returns its slot.
  plantTree(X, w, level, variation, lean, background = false, yaw = 0) {
    // its model at random (a hash of how many have been planted: variety, not a signal)
    const gl = this.gl, d = this.treeData, k = this.forest[Math.min(this.forest.length - 1, Math.floor(hash01(this.treeSeq++ * 7 + 3) * this.forest.length))];
    const slot = k.head;
    d[0] = X; d[1] = w; d[2] = 1 + level; d[3] = variation; d[4] = lean; d[5] = background ? 1 : 0; d[6] = yaw;
    gl.bindBuffer(gl.ARRAY_BUFFER, k.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, slot * 32, d);
    k.cpu.set(d, slot * 8);
    k.head = (slot + 1) % TREE_POOL;
    if (k.count < TREE_POOL) { k.count++; this.treeCount++; } else k.tail = (k.tail + 1) % TREE_POOL;   // full: the oldest goes
    return slot;
  }

  // Throws a present of model kind (PRESENT_MODELS): launch L and velocity V ([x, y, ground
  // depth], the ground's frame, true lengths; y above the snow), its largest side size (true
  // lengths, before Present size), gold (its note's key black: carried, not drawn), at
  // flight clock t0, touching the snow tc s later with its middle rest of its size above it,
  // seed (0..1) choosing its facing, paper, pattern and ribbon. tc 0 places it at L, resting.
  placeGift(kind, L, V, size, gold, t0, tc, rest, seed) {
    const gl = this.gl, k = this.gifts[kind], d = this.giftData, slot = k.head;
    d[0] = L[0]; d[1] = L[1]; d[2] = L[2]; d[3] = size;
    d[4] = V[0]; d[5] = V[1]; d[6] = V[2]; d[7] = gold;
    d[8] = t0; d[9] = tc; d[10] = rest; d[11] = seed;
    gl.bindBuffer(gl.ARRAY_BUFFER, k.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, slot * 48, d);
    k.cpu.set(d, slot * 12);
    k.head = (slot + 1) % GIFTS;
    if (k.count < GIFTS) k.count++;
  }

  // The Debug panel's switches and view for program P (this.off: the parts left out; this.view).
  setOn(P) {
    const gl = this.gl, u = P.u, v = (n) => (this.off.has(n) ? 0 : 1);
    const S = SWITCHES;
    if (u.uOnA) gl.uniform4f(u.uOnA, v(S[0]), v(S[1]), v(S[2]), v(S[3]));
    if (u.uOnB) gl.uniform4f(u.uOnB, v(S[4]), v(S[5]), v(S[6]), v(S[7]));
    if (u.uOnC) gl.uniform4f(u.uOnC, v(S[8]), v(S[9]), v(S[10]), v(S[11]));
    if (u.uOnD) gl.uniform4f(u.uOnD, v(S[12]), v(S[13]), v(S[14]), this.view | 0);
  }

  // The ground's travel as the shaders see it (uMove): planting depths are relative to it.
  // When it passes a whole period, every tree and present placed against the old one is
  // moved by that period (their depths are against the travel), so nothing jumps.
  groundTravel(v) {
    const epoch = Math.floor(v.scroll / SCROLL_PERIOD);
    if (epoch !== this.travelEpoch) this.rebaseTravel((epoch - this.travelEpoch) * SCROLL_PERIOD, epoch);
    return v.scroll - epoch * SCROLL_PERIOD;
  }
  rebaseTravel(shift, epoch) {
    const gl = this.gl;
    this.travelEpoch = epoch;
    for (const k of this.forest) {
      for (let i = 0; i < TREE_POOL; ++i) if (k.cpu[i * 8 + 2] > 0) k.cpu[i * 8 + 1] += shift;   // the travel dropped by shift: depth = w + travel kept
      gl.bindBuffer(gl.ARRAY_BUFFER, k.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, k.cpu);
    }
    for (const k of this.gifts) {
      for (let i = 0; i < GIFTS; ++i) if (k.cpu[i * 12 + 3] > 0) k.cpu[i * 12 + 2] += shift;
      gl.bindBuffer(gl.ARRAY_BUFFER, k.buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, k.cpu);
    }
  }

  // Each tree model's live window: past its oldest trees once they are beyond Tree distance
  // (they were planted in order, the oldest the farthest), so only the living are drawn.
  pruneForest(travel, far) {
    let total = 0;
    for (const k of this.forest) {
      while (k.count > 0) {
        const o = k.tail * 8;
        if (k.cpu[o + 2] > 0 && k.cpu[o + 1] + travel <= far) break;
        k.tail = (k.tail + 1) % TREE_POOL; k.count--;
      }
      total += k.count;
    }
    this.treeCount = total;
  }

  // Draws model k's live trees, in at most two runs (its window may wrap the pool): the
  // instance data re-pointed at each run's first slot, which the shader is told.
  drawForest(k, u, mode, verts, wire) {
    const gl = this.gl;
    const runs = [[k.tail, Math.min(k.count, TREE_POOL - k.tail)], [0, k.count - Math.min(k.count, TREE_POOL - k.tail)]];
    for (const [start, n] of runs) {
      if (n <= 0) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, k.buf);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, start * 32);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 32, start * 32 + 16);
      gl.uniform4f(u.uSeatRow, this.forest.indexOf(k), this.seatOk ? 1 : 0, start, 0);
      if (wire) gl.drawElementsInstanced(gl.LINES, verts, gl.UNSIGNED_SHORT, 0, n);
      else gl.drawArraysInstanced(mode, 0, verts, n);
    }
  }

  // One frame. v: the view (NoteHighway.glView): backing size, CSS size, vanishing point,
  // horizon, focal length, road and textures' ranges, flags. t: seconds (frame clock), dt
  // the frame's length.
  render(v, t, dt) {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    this.pollTimer();
    const q = this.beginTimer();

    // the scene
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, v.bw, v.bh);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.clearColor(0.03, 0.042, 0.075, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const zMin = nearestZ(v.f, v.ch - v.hy, v.pitch);
    const pixX = v.cw / v.bw, pixY = v.ch / v.bh;
    // the moon in the light's direction, seen through the tilted camera: a far point that way
    const L = v.light, far = 1e4, mp = tiltPoint([L[0] * far, -1 + L[1] * far, 1 + L[2] * far], v.pitch, v.roll, v.yaw);
    const moonOn = mp[2] > 0 ? 1 : 0;
    const moonSX = v.vx + (v.f * mp[0]) / Math.max(1e-3, mp[2]), moonSY = v.hy - (v.f * mp[1]) / Math.max(1e-3, mp[2]);
    const moonX = moonOn ? moonSX : v.cw * 0.25, moonRx = v.cw * 0.32, moonRy = Math.max(60, (v.ch - v.hy) * 0.3);

    const G = this.ground, gu = G.u;
    gl.useProgram(G.p); this.setOn(G);
    this.setHeight(gu, v, zMin, moonX, moonRx, moonRy);
    gl.uniform4f(gu.uRoad2, v.roadZ0, 0, 0, 0);
    gl.uniform4f(gu.uSpec, v.specPos, SPEC_ROWS, ROWS_PER_Z, v.specOn ? v.specGain : 0);
    for (const [i, tex, loc] of this.groundUnits) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(loc, i);
    }
    gl.bindVertexArray(this.groundVao);
    if (!(this.skip & SKIP_GROUND)) {
      gl.uniform4f(gu.uWire, 0, 0, 0, 0);
      if (v.wire) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1); }
      gl.drawElements(gl.TRIANGLES, this.groundCount, gl.UNSIGNED_INT, 0);
      if (v.wire) {
        // the edges over the shaded ground (pushed back by the offset): same vertices, same shader
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.uniform4f(gu.uWire, 1, 0, 0, 0);
        gl.depthFunc(gl.LEQUAL);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf);
        gl.drawElements(gl.LINES, this.edgeCount, gl.UNSIGNED_INT, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.triBuf);
        gl.depthFunc(gl.LESS);
      }
    }

    if (v.giftsOn && !this.off.has('gifts')) {
      const P = this.giftProg;
      let set = false;
      for (const k of this.gifts) {
        if (k.count === 0) continue;
        if (!set) { gl.useProgram(P.p); this.setOn(P); this.setHeight(P.u, v, zMin, moonX, moonRx, moonRy); gl.uniform4f(P.u.uGift, 0, v.flyNow, 1, v.presentScale); set = true; }
        gl.uniform4f(P.u.uModel, k.model.pivot, k.model.ribbon, PRESENT_MODELS.indexOf(k.model) === CANDY ? 1 : 0, 0);
        gl.bindVertexArray(k.vao);
        gl.uniform4f(P.u.uWire, 0, 0, 0, 0);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, k.verts, k.count);
        if (v.wire) {
          gl.uniform4f(P.u.uWire, 1, 0, 0, 0);
          gl.depthFunc(gl.LEQUAL);
          gl.drawElementsInstanced(gl.LINES, k.verts * 2, gl.UNSIGNED_SHORT, 0, k.count);
          gl.depthFunc(gl.LESS);
        }
      }
      gl.bindVertexArray(null);
    }


    // the forest's live trees, and their seats on the snow (one point each, offscreen)
    this.pruneForest(this.groundTravel(v), v.treeDist);
    if (this.seatOk && this.treeCount > 0 && v.treesOn && !this.off.has('pines')) {
      const P = this.seatProg;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.seatFbo);
      gl.viewport(0, 0, TREE_POOL, this.forest.length);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(P.p); this.setOn(P);
      this.setHeight(P.u, v, zMin, moonX, moonRx, moonRy);
      gl.uniform4f(P.u.uTree, v.treeMin, v.treeMax, v.treeVariety, v.treeDist);
      this.forest.forEach((k, row) => {
        if (k.count === 0) return;
        gl.uniform4f(P.u.uSeatRow, row, this.forest.length, 0, 0);
        gl.bindVertexArray(k.seatVao);
        const n1 = Math.min(k.count, TREE_POOL - k.tail);
        gl.drawArrays(gl.POINTS, k.tail, n1);
        if (k.count > n1) gl.drawArrays(gl.POINTS, 0, k.count - n1);
      });
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, v.bw, v.bh);
      gl.enable(gl.DEPTH_TEST);
    }
    if (this.treeCount > 0 && v.treesOn && !(this.skip & SKIP_PINES) && !this.off.has('pines')) {
      const T = this.pine;
      gl.useProgram(T.p); this.setOn(T);
      this.setHeight(T.u, v, zMin, moonX, moonRx, moonRy);
      gl.uniform4f(T.u.uTree, v.treeMin, v.treeMax, v.treeVariety, v.treeDist);
      gl.uniform4f(T.u.uTreeFade, NEAR_FADE_IN * (v.treeFade || 0), v.treeFade || 0, 0, 0);
      if (this.seatOk) { gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, this.seatTex); gl.uniform1i(T.u.uSeat, 5); }
      for (const k of this.forest) {
        if (k.count === 0) continue;
        gl.bindVertexArray(k.vao);
        gl.uniform4f(T.u.uWire, 0, 0, 0, 0);
        this.drawForest(k, T.u, gl.TRIANGLES, k.verts, false);
        if (v.wire) {   // its edges, over it
          gl.uniform4f(T.u.uWire, 1, 0, 0, 0);
          gl.depthFunc(gl.LEQUAL);
          this.drawForest(k, T.u, gl.LINES, k.edgeCount, true);
          gl.depthFunc(gl.LESS);
        }
      }
      gl.bindVertexArray(null);
    }

    // the night sky, where the ground left the canvas clear
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    const S = this.sky;
    gl.useProgram(S.p); this.setOn(S);
    gl.uniform4f(S.u.uView, v.cw, v.ch, v.vx, v.hy);
    gl.uniform4f(S.u.uCam, v.f, 1 / zMin, 1 / Z_FAR, ROWS - 1);
    gl.uniform4f(S.u.uTilt, v.pitch, v.roll, v.yaw, v.look[5]);
    gl.uniform4f(S.u.uHor, v.hy + v.f * Math.tan(v.pitch) / Math.cos(v.roll), -Math.tan(v.roll), v.vx, 0);
    gl.uniform2f(S.u.uPix, pixX, pixY);
    gl.uniform4f(S.u.uMoon, moonX, moonRx, moonRy, 0);
    gl.uniform4f(S.u.uLight, v.light[0], v.light[1], v.light[2], 0);
    gl.uniform4f(S.u.uMount, v.mountAngle, 0, 0, 0);
    gl.uniform4f(S.u.uAur, v.auroraOn ? v.auroraGain : 0, v.auroraHeight || 1, v.auroraSide || 1, 0);
    if (v.auroraOn && v.auroraShape) { gl.uniform4fv(S.u.uAurS, v.auroraShape); gl.uniform4fv(S.u.uAurB, v.auroraBright); }
    gl.bindVertexArray(this.emptyVao);
    if (!(this.skip & SKIP_SKY)) gl.drawArrays(gl.TRIANGLES, 0, 3);

    // the light trails, glowing in the air (added on, behind trees and hills, over the sky)
    if (v.trailsOn && this.trailEver && !this.off.has('trails')) {
      gl.depthFunc(gl.LESS);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      const T = this.trailProg;
      gl.useProgram(T.p); this.setOn(T);
      this.setHeight(T.u, v, zMin, moonX, moonRx, moonRy);
      gl.uniform4f(T.u.uTrail, v.trailPos, TRAIL_ROWS, ROWS_PER_Z, v.trailGain);
      gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, this.trailTex); gl.uniform1i(T.u.uTrails, 7);
      gl.bindVertexArray(this.trailVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, TRAIL_SLOTS * (TRAIL_ROWS - 1));
      gl.disable(gl.BLEND);
      gl.depthFunc(gl.LEQUAL);
    }

    if (v.snow && !(this.skip & SKIP_SNOW) && !this.off.has('snow')) {
      gl.depthFunc(gl.LESS);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const F = this.snow;
      gl.useProgram(F.p); this.setOn(F);
      gl.uniform4f(F.u.uView, v.cw, v.ch, v.vx, v.hy);
      gl.uniform4f(F.u.uCam, v.f, 1 / zMin, 1 / Z_FAR, ROWS - 1);
      gl.uniform4f(F.u.uTilt, v.pitch, v.roll, v.yaw, v.look[5]);
      gl.uniform4f(F.u.uSnow, v.snowTime % SNOW_CLOCK, 1 / pixX, 1, v.scroll % SNOW_TRAVEL);
      gl.uniform4f(F.u.uSnow2, v.snowCount, 1, (1.1 * Math.max(v.vx, v.cw - v.vx)) / v.f, 0);   // the leak sets how many fall, not their size
      gl.bindVertexArray(this.snowVao);
      gl.drawArrays(gl.POINTS, 0, FLAKES);
      gl.disable(gl.BLEND);
    }
    gl.depthMask(true);
    gl.bindVertexArray(null);
    this.endTimer(q);
    this.stats.frames++;
  }


  // The snow at ground points pts ([[true X, true depth], ...]) for view v as the ground's
  // shader reads it: [height (true lengths), normal x, y, z] each. before: as the old
  // screen-anchored mesh read it. For the swim test (test/highway-gl.html hwSwim).
  probe(v, pts, before = false) {
    const gl = this.gl, n = pts.length;
    if (!this.probeProg) {
      this.probeProg = program(gl, PROBE_VS, PROBE_FS, [...this.uView, ...this.uHeight], this.off);
      this.probeVao = gl.createVertexArray();
      this.probeBuf = gl.createBuffer();
      gl.bindVertexArray(this.probeVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.probeBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
    }
    if (!this.probeTex || this.probeN < n) {
      this.probeN = n;
      this.probeTex = texture(gl, n, 1, gl.RGBA32F, { filter: gl.NEAREST });
      this.probeFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.probeFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.probeTex, 0);
    }
    const data = new Float32Array(n * 3);
    for (let i = 0; i < n; ++i) { data[3 * i] = pts[i][0]; data[3 * i + 1] = pts[i][1]; data[3 * i + 2] = ((i + 0.5) / this.probeN) * 2 - 1; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.probeFbo);
    gl.viewport(0, 0, this.probeN, 1);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    const P = this.probeProg;
    gl.useProgram(P.p); this.setOn(P);
    this.setHeight(P.u, v, nearestZ(v.f, v.ch - v.hy, v.pitch), v.cw * 0.25, v.cw * 0.32, 60);
    gl.uniform4f(P.u.uProbe, before ? 1 : 0, 0, 0, 0);
    gl.bindVertexArray(this.probeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.probeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.POINTS, 0, n);
    const out = new Float32Array(this.probeN * 4);
    gl.readPixels(0, 0, this.probeN, 1, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out.subarray(0, n * 4);
  }

  // The uniforms and textures of the snow surface's height (HEIGHT), on units 0 and 6.
  setHeight(u, v, zMin, moonX, moonRx, moonRy) {
    const gl = this.gl;
    gl.uniform4f(u.uView, v.cw, v.ch, v.vx, v.hy);
    gl.uniform4f(u.uCam, v.f, 1 / zMin, 1 / Z_FAR, ROWS - 1);
    gl.uniform4f(u.uTilt, v.pitch, v.roll, v.yaw, v.look[5]);
    gl.uniform4f(u.uHor, v.hy + v.f * Math.tan(v.pitch) / Math.cos(v.roll), -Math.tan(v.roll), v.vx, 0);
    gl.uniform4f(u.uRoad, v.roadX0, v.roadW, v.roadOk ? 1 : 0, 0);
    gl.uniform4f(u.uRidgeA, this.ridgePos, this.rowsFilled, v.gridX0, v.gridPerX);
    gl.uniform4f(u.uRidgeB, v.snapsPerZ, v.psiH, v.emitZ, this.ridgeRows);
    gl.uniform4f(u.uMove, this.groundTravel(v), 0, 0, 0);
    gl.uniform4f(u.uProbe, 0, 0, 0, 0);
    gl.uniform4f(u.uLook, v.look[0], v.look[1], v.look[2], v.look[3]);
    gl.uniform4f(u.uLook2, v.look[4], v.look[5], v.look[6], v.camRise);
    gl.uniform4f(u.uLight, v.light[0], v.light[1], v.light[2], 0);
    gl.uniform4f(u.uEyeS, v.eyeW[0], v.eyeW[1], v.eyeW[2], v.sheen);
    gl.uniform4f(u.uMoon, moonX, moonRx, moonRy, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.ridgeTex);
    gl.uniform1i(u.uRidge, 0);
  }

  beginTimer() {
    const ext = this.timer;
    if (!ext || this.queries.length >= 4) return null;
    const gl = this.gl, q = this.freeQueries.pop() || gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    return q;
  }

  endTimer(q) {
    if (!q) return;
    this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
    this.queries.push(q);
  }

  pollTimer() {
    const gl = this.gl, ext = this.timer;
    if (!ext) return;
    while (this.queries.length > 0) {
      const q = this.queries[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
      this.queries.shift();
      this.freeQueries.push(q);
      if (disjoint) continue;
      const ms = ns / 1e6, s = this.stats;
      s.gpuMs = ms;
      s.gpuSamples++;
      s.gpuSum += ms;
      if (ms > s.gpuMax) s.gpuMax = ms;
    }
  }
}
