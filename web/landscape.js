// Background scenery: the wavefunction's recent history as the ground the note highway's
// road crosses. It renders into a detached canvas (not in the page) that the highway draws
// under its road at the start of each frame (NoteHighway.setBackground), so the page has one
// animated background layer: a second full-viewport canvas updating on its own cost a whole
// vsync interval on the laptop's iGPU, whatever it drew.
//   - Every snapshot becomes a terrain ridge emitted at the near edge (the on-screen
//     piano's top, the road's near edge) and flowing away towards the horizon at the
//     road's speed, newest nearest, like a released live note. |psi|^2 is the height (peak-hold
//     scale, as plot.js), and the crest is coloured by phase (hue = arg psi / 2 pi + 0.5),
//     saturated only where there is probability and going
//     snow-white at the peaks. Each ridge is filled with the ground colour below its line,
//     so nearer ridges hide farther ones (painter's order, far to near), and the lines fade
//     into the night fog with distance. A bouncing packet reads as zig-zag mountain ridges
//     with snowy crests.
//   - The newest ridge also has a faint phase-coloured face, and V(x) is a dark pine
//     terrain silhouette behind it, clipped to vDisplayMax.
//   - Everything is drawn dim, so the road and its note-mountains stay the brightest things.
// The perspective is shared with the road (scene.js): depth z maps to scale
// s = depthFactor(z), a baseline to y = horizon + (near - horizon) * s, and x is scaled
// by s about the vanishing point. At the near edge the grid spans SPAN viewport widths, so
// the far ridges flank the road as mountain ranges on both sides.
// History is cleared when the grid (n, xMin, xMax) changes.
// With the WebGL highway (gl-scene.js) the ring is the only output: setRenderer('gl')
// stops the 2D picture and its colour strip, and the GL scene reads this.ring as a texture.
//
// The ring, the depth mapping and the colour are pure and exported for
// test/node_test.mjs; nothing here touches the DOM at module load.
import { SNAP, SNAP_HEADER, MAX_GRID } from './qs-api.js';
import { HORIZON_FRAC, VANISH_X_FRAC, depthFactor } from './scene.js';

export const RING = 320;        // snapshots kept: about 5.3 s at 60 per second
export const STRIDE = 10;       // every 10th is drawn as a ridge: 32 ridges plus the newest
export const POINTS = 128;      // points per ridge
export const SPAN = 3;          // grid width at the near edge, in viewport widths
export const SNAP_RATE = 60;    // snapshots per second (worklet.js: one per sampleRate / 60 samples)
// Depth travelled per second: the road's, d * (1 / FAR_SCALE - 1) / TRAVEL with d 1,
// FAR_SCALE 0.16 and TRAVEL 3.5 s in highway.js, so ridges and notes move together.
export const FLOW = 1.5;
const TAU = 2 * Math.PI;
// Backing-store scale: the canvas covers the whole viewport and sits under the road and the
// UI, so it is drawn at a fraction of CSS resolution (soft, like distant terrain) and scaled up.
const RES = 0.6;
const MAX_FPS = 30;             // redraws per second at most: the ridges drift slowly
const MIN_GROUND = 40;          // px from horizon to the piano's top below which the viewport bottom is the near edge

// ---------------------------------------------------------------- depth (pure)
// Depth and perspective scale of the ridge `age` snapshots old.
export function ridgeDepth(age) { return (FLOW * Math.max(0, age)) / SNAP_RATE; }
export function ridgeScale(age) { return depthFactor(ridgeDepth(age)); }

// Screen y of a baseline at scale s, between the horizon (s 0) and the near edge (s 1).
export function groundY(s, horizonY, nearY) { return horizonY + (nearY - horizonY) * s; }

// Screen x of a point that is at xNear on the near edge, at scale s, about the vanishing point vx.
export function groundX(xNear, s, vx) { return vx + (xNear - vx) * s; }

// The ages drawn, far to near, into out (Int32Array): every age whose snapshot number
// (count - 1 - age, counted from the last clear) is a multiple of stride, so a ridge keeps
// being drawn as it ages and moves away smoothly, and age 0, the newest, always.
// Returns how many were written.
export function drawnAges(count, filled, stride, out) {
  let k = 0;
  if (filled <= 0) return 0;
  const newest = count - 1;
  let age = (newest % stride);   // the youngest age on the stride
  let oldest = age;
  while (oldest + stride < filled) oldest += stride;
  for (age = oldest; age >= 1 && k < out.length; age -= stride) out[k++] = age;
  if (k < out.length) out[k++] = 0;
  return k;
}

// The ridges the 2D picture draws, placed by the distance the ground has travelled (as the
// WebGL scene places its terrain): one every RIDGE_STEP of distance, at fixed marks of the
// distance (so they glide away as it grows), each showing the newest snapshot pushed by the
// time its ground was at the keys (slotDist: the distance at each ring slot's push; with no
// snapshot since, the newest: the terrain keeps cruising when the engine is idle). Out to
// RIDGE_FAR, and no farther than the ring's oldest row. Writes far to near into out as
// [depth, age] pairs (age: of the ring row to draw); returns how many.
export const RIDGE_STEP = (FLOW * STRIDE) / SNAP_RATE;
export function distanceRidges(D, ring, slotDist, out, far) {
  const n = ring.filled;
  if (n <= 0) return 0;
  const oldest = slotDist[ring.slot(n - 1)];
  const top = Math.floor(D / RIDGE_STEP);
  let j = 0;
  while ((j + 1) * RIDGE_STEP <= far && (top - j - 1) * RIDGE_STEP >= oldest - 1e-9) j++;
  let age = n - 1, k = 0;
  for (; j >= 0 && 2 * k + 1 < out.length; --j) {
    const m = (top - j) * RIDGE_STEP, z = D - m;
    if (z <= 1e-9 || m < oldest - 1e-9) continue;
    while (age > 0 && slotDist[ring.slot(age - 1)] <= m + 1e-9) age--;
    out[2 * k] = z; out[2 * k + 1] = age; k++;
  }
  return k;
}

// ---------------------------------------------------------------- row ring (pure)
// RING rows of POINTS points: height = |psi|^2 / the peak-hold scale at push time (0..1.5)
// and phase = arg psi, both taken at the bin's most probable sample so that a fast-winding
// phase does not cancel and a narrow peak is not lost.
export class RidgeRing {
  constructor(rows = RING, points = POINTS) {
    this.rows = rows;
    this.points = points;
    this.height = new Float32Array(rows * points);
    this.phase = new Float32Array(rows * points);
    this.vTop = new Float32Array(points);   // V / vDisplayMax of the newest snapshot, 0..1
    this.flow = new Float32Array(points);   // probability flow velocity of the newest snapshot (flowAt, m 1)
    // the newest snapshot's packet (packetStats): <x> and sigma_x in grid points, <p> (hbar 1)
    this.meanK = 0; this.sigmaK = 0; this.meanP = 0; this.packetOk = false;
    this.norm = NaN; this.snapTime = NaN;   // the newest snapshot's norm and engine time (the snowfall's drain)
    this.stats = new Float64Array(4);
    this.n = -1;
    this.xMin = NaN;
    this.xMax = NaN;
    this.generation = 0;  // counts clears
    this.clear();
  }

  clear() {
    this.head = -1;
    this.filled = 0;
    this.count = 0;       // snapshots pushed since the last clear
    this.probScale = 0;
    this.generation++;
  }

  // Ring slot of the row `age` snapshots old (0 newest). Valid for age < filled.
  slot(age) {
    return (this.head - age + this.rows) % this.rows;
  }

  // Adds one snapshot. Returns the slot written, or -1 for an empty or invalid grid.
  push(snap) {
    const n = Math.min(Math.max(snap[SNAP.n] | 0, 0), MAX_GRID);
    const xMin = snap[SNAP.xMin], xMax = snap[SNAP.xMax];
    if (n !== this.n || xMin !== this.xMin || xMax !== this.xMax) {
      this.n = n;
      this.xMin = xMin;
      this.xMax = xMax;
      this.clear();
    }
    if (n < 2 || !(xMax > xMin)) return -1;
    const re = SNAP_HEADER, im = re + n, pr = im + n, v = pr + n;
    let peak = 0;
    for (let i = 0; i < n; ++i) {
      const p = snap[pr + i];
      if (p > peak && Number.isFinite(p)) peak = p;
    }
    this.probScale = Math.max(peak, this.probScale * 0.985);
    const inv = this.probScale > 1e-30 ? 1 / this.probScale : 0;
    const vMax = snap[SNAP.vDisplayMax] > 0 ? snap[SNAP.vDisplayMax] : 1;
    this.head = (this.head + 1) % this.rows;
    this.filled = Math.min(this.rows, this.filled + 1);
    this.count++;
    const P = this.points, base = this.head * P;
    for (let k = 0; k < P; ++k) {
      const i0 = Math.min(n - 1, Math.floor((k * n) / P));
      const i1 = Math.min(n, Math.max(i0 + 1, Math.floor(((k + 1) * n) / P)));
      let best = i0, bp = -1, vm = 0;
      for (let i = i0; i < i1; ++i) {
        const p = snap[pr + i];
        if (p > bp && Number.isFinite(p)) { bp = p; best = i; }
        const vv = snap[v + i];
        if (vv > vm) vm = vv;
      }
      const h = bp > 0 ? bp * inv : 0;
      this.height[base + k] = h > 1.5 ? 1.5 : h;
      const a = Math.atan2(snap[im + best], snap[re + best]);
      this.phase[base + k] = Number.isFinite(a) ? a : 0;
      const t = vm / vMax;
      this.vTop[k] = t > 1 ? 1 : t > 0 ? t : 0;   // NaN fails both tests: 0
      this.flow[k] = flowAt(snap, re, im, n, best, (xMax - xMin) / (n - 1));
    }
    this.norm = snap[SNAP.norm];
    this.snapTime = snap[SNAP.time];
    const st = this.stats;
    this.packetOk = packetStats(snap, re, im, pr, n, xMin, xMax, st);
    // grid point k covers the k-th of P equal stretches of xMin..xMax
    this.meanK = ((st[0] - xMin) / (xMax - xMin)) * P - 0.5;
    this.sigmaK = (st[1] / (xMax - xMin)) * P;
    this.meanP = st[2];
    return this.head;
  }
}

// The packet's mean position <x> = sum x |psi|^2 dx, its spread sigma_x (the square root
// of the variance) and its mean momentum <p> = sum Im(conj(psi) dpsi/dx) dx (hbar 1), each
// over the probability (so an unnormalised psi gives the same). out: [<x>, sigma_x, <p>].
// Returns false (and zeros) when there is no probability.
export function packetStats(snap, re, im, pr, n, xMin, xMax, out) {
  out[0] = out[1] = out[2] = 0;
  if (n < 3 || !(xMax > xMin)) return false;
  const dx = (xMax - xMin) / (n - 1);
  let norm = 0, mx = 0, mxx = 0, mp = 0;
  for (let i = 0; i < n; ++i) {
    const p = snap[pr + i];
    if (!(p > 0)) continue;
    const x = xMin + i * dx;
    norm += p; mx += x * p; mxx += x * x * p;
    if (i > 0 && i < n - 1) {
      const a = snap[re + i], b = snap[im + i];
      const dre = (snap[re + i + 1] - snap[re + i - 1]) / (2 * dx), dim = (snap[im + i + 1] - snap[im + i - 1]) / (2 * dx);
      const j = a * dim - b * dre;
      if (Number.isFinite(j)) mp += j;
    }
  }
  if (!(norm > 1e-30) || !Number.isFinite(norm)) return false;
  out[0] = mx / norm;
  out[1] = Math.sqrt(Math.max(0, mxx / norm - out[0] * out[0]));
  out[2] = mp / norm;
  return true;
}

// The probability flow velocity at grid sample i, v = j / |psi|^2 with
// j = Im(conj(psi) dpsi/dx) (hbar 1, m 1), by central differences over dx. 0 where there
// is no probability or at the grid's ends.
export function flowAt(snap, re, im, n, i, dx) {
  if (i <= 0 || i >= n - 1 || !(dx > 0)) return 0;
  const a = snap[re + i], b = snap[im + i];
  const rho = a * a + b * b;
  if (!(rho > 1e-12)) return 0;
  const dre = (snap[re + i + 1] - snap[re + i - 1]) / (2 * dx), dim = (snap[im + i + 1] - snap[im + i - 1]) / (2 * dx);
  const v = (a * dim - b * dre) / rho;
  return Number.isFinite(v) ? v : 0;
}

// ---------------------------------------------------------------- colour (pure)
// Phase hue, hue = arg psi / 2 pi + 0.5 (domain colouring), saturated
// only where there is probability (empty ground reads as pale fog), brighter with |psi|,
// and mixed to snow white towards the peaks. h is |psi|^2 over the peak-hold scale.
// Writes 8-bit RGB at out[o..o+2].
export function shade(phase, h, out, o) {
  const a = h > 1 ? 1 : h > 0 ? h : 0;
  const mag = Math.sqrt(a);
  const sat = 0.85 * smooth(0.04, 0.35, mag);
  const val = 0.5 + 0.5 * mag;
  const hue6 = (phase / TAU + 0.5) * 6;
  const snow = smooth(0.55, 0.97, a);
  for (let c = 0; c < 3; ++c) {
    const off = c === 0 ? 0 : c === 1 ? 4 : 2;
    let k = Math.abs((((hue6 + off) % 6) + 6) % 6 - 3) - 1;
    k = k < 0 ? 0 : k > 1 ? 1 : k;
    const v = val * (1 + sat * (k - 1));
    out[o + c] = Math.round(255 * (v + (1 - v) * snow));
  }
}

function smooth(e0, e1, x) {
  const t = x <= e0 ? 0 : x >= e1 ? 1 : (x - e0) / (e1 - e0);
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------- renderer
const C = {
  skyTop: '#02070c',
  skyLow: '#0d1e27',
  fog: [24, 42, 46],        // night fog at the horizon
  ground: [5, 14, 10],      // pine night at the near edge
  terrain: 'rgba(18, 48, 30, 0.55)',
  terrainEdge: 'rgba(95, 143, 104, 0.35)',
  crest: '#dfe8e0',         // crest colour where patterns are unavailable
};
const STRIP_H = 3;   // each colour row is written three times and the middle one sampled,
                     // so smoothing never bleeds a neighbouring row in
const FRONT_ALPHA = 0.8;      // the newest ridge's line; the farthest fades to FAR_ALPHA
const FAR_ALPHA = 0.12;
const FACE_ALPHA = 0.22;      // the newest ridge's phase-coloured face
export const HEIGHT_FRAC = 0.26;  // a ridge at the near edge: peak height over the horizon-to-near distance

const rgb = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const mixRgb = (a, b, t) => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t));

export class Landscape {
  // view: the element whose size is the viewport drawn (the highway's full-screen canvas);
  // near: the element whose top is the near edge (the on-screen piano), or null for the
  // viewport bottom. The picture is this.canvas, detached; this.version counts its frames.
  constructor(view, near = null) {
    this.view = view;
    const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    this.canvas = canvas;
    this.version = 0;
    this.near = near;
    this.g = canvas ? canvas.getContext('2d', { alpha: false }) : null;
    this.ring = new RidgeRing();
    this.dirty = true;
    this.cw = 0; this.ch = 0; this.dpr = 0; this.nearY = -1;
    this.xs = new Float32Array(POINTS);
    this.ys = new Float32Array(POINTS);
    this.ages = new Int32Array(Math.ceil(RING / STRIDE) + 2);
    // the distance the ground has travelled (setDistance, from the highway) and at each push
    this.dist = 0;
    this.slotDist = new Float64Array(RING);
    this.ridges = new Float64Array(2 * (Math.ceil(ridgeDepth(RING - 1) / RIDGE_STEP) + 4));
    this.fillQ = Array.from({ length: 257 }, (_, i) => rgb(mixRgb(C.fog, C.ground, i / 256)));
    this.stats = { draws: 0, ms: 0, maxMs: 0, ridges: 0 };

    // per-age constants: scale, the ground colour at the ridge's baseline, line alpha
    this.scale = new Float32Array(RING);
    this.fill = new Array(RING);
    this.alpha = new Float32Array(RING);
    const sFar = ridgeScale(RING - 1);
    for (let age = 0; age < RING; ++age) {
      const s = ridgeScale(age);
      this.scale[age] = s;
      this.fill[age] = rgb(mixRgb(C.fog, C.ground, s));
      const t = (s - sFar) / (1 - sFar);
      this.alpha[age] = FAR_ALPHA + (FRONT_ALPHA - FAR_ALPHA) * Math.pow(t, 1.2);
    }

    // colour strip: one row per ring slot, written once on push
    const c = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    const sg = c ? c.getContext('2d') : null;
    this.strip = sg ? { c, g: sg } : null;
    if (this.strip) { c.width = POINTS; c.height = RING * STRIP_H; }
    this.rowImage = typeof ImageData === 'function' ? new ImageData(POINTS, STRIP_H) : null;
    // sky and ground, painted on a resize or scroll only
    const b = typeof document !== 'undefined' ? document.createElement('canvas') : null;
    const bgc = b ? b.getContext('2d') : null;
    this.bg = bgc ? { c: b, g: bgc } : null;
    this.lastDraw = -Infinity;
    this.lastTime = NaN;
    // the crest colours as a pattern over the strip, placed per ridge by one reused matrix
    this.m = typeof DOMMatrix === 'function' ? new DOMMatrix() : null;
    this.pattern = null;
    this.stripVersion = 0;
    this.patternVersion = -1;
    this.glMode = false;     // setRenderer('gl'): keep the ring only, draw nothing
    this.stripStale = false; // rows were pushed without their colours
  }

  // '2d' draws the picture (the default); 'gl' keeps the history only, for gl-scene.js.
  setRenderer(mode) {
    const gl = mode === 'gl';
    if (gl === this.glMode) return;
    this.glMode = gl;
    if (!gl) {
      if (this.stripStale) this.rebuildStrip();
      this.cw = 0;  // measure and draw again
      this.dirty = true;
    }
  }

  // The colour strip again from the ring, oldest row first.
  rebuildStrip() {
    this.stripStale = false;
    if (!this.rowImage || !this.strip) return;
    for (let age = this.ring.filled - 1; age >= 0; --age) this.shadeRow(this.ring.slot(age));
  }

  // One snapshot into the history (every snapshot, in order). Synchronous: the caller
  // may hand the buffer back afterwards.
  push(snap) {
    // a preview (no note: the landscape the next note starts in) is no history
    if (snap[SNAP.preview]) return;
    // an engine that is not stepping (no note) repeats its snapshot: nothing moves
    const t = snap[SNAP.time];
    if (t === this.lastTime && this.ring.filled > 0 && snap[SNAP.n] === this.ring.n) return;
    this.lastTime = t;
    const slot = this.ring.push(snap);
    this.dirty = true;
    if (slot < 0) return;
    this.slotDist[slot] = this.dist;
    if (this.glMode) { this.stripStale = true; return; }
    this.shadeRow(slot);
  }

  // The ring row in `slot` as a row of the colour strip.
  shadeRow(slot) {
    if (!this.rowImage || !this.strip) return;
    const d = this.rowImage.data, P = POINTS, base = slot * P;
    for (let k = 0; k < P; ++k) {
      const o = 4 * k;
      shade(this.ring.phase[base + k], this.ring.height[base + k], d, o);
      d[o + 3] = 255;
      for (let r = 1; r < STRIP_H; ++r) {
        const o2 = o + 4 * P * r;
        d[o2] = d[o]; d[o2 + 1] = d[o + 1]; d[o2 + 2] = d[o + 2]; d[o2 + 3] = 255;
      }
    }
    this.strip.g.putImageData(this.rowImage, 0, slot * STRIP_H);
    this.stripVersion++;
  }

  // Measures the viewport and the near edge; makes the gradients again when they moved.
  measure() {
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 1) * RES;
    const cw = this.view.clientWidth, ch = this.view.clientHeight;
    const hy = ch * HORIZON_FRAC;
    let ny = ch;
    if (this.near) {
      const r = this.near.getBoundingClientRect();
      if (r.top - hy >= MIN_GROUND) ny = r.top;
    }
    if (cw === this.cw && ch === this.ch && dpr === this.dpr && ny === this.nearY) return;
    if (cw !== this.cw || ch !== this.ch || dpr !== this.dpr) {
      this.canvas.width = Math.max(1, Math.round(cw * dpr));
      this.canvas.height = Math.max(1, Math.round(ch * dpr));
      this.lastDraw = -Infinity;  // resizing cleared the picture: redraw it this frame
    }
    this.cw = cw; this.ch = ch; this.dpr = dpr; this.nearY = ny;
    this.horizonY = hy;
    this.vx = cw * VANISH_X_FRAC;
    // the thin sky above the horizon and the ground from the fog to the near edge, painted
    // once into the background canvas and copied on each draw
    const bg = this.bg;
    if (bg) {
      bg.c.width = this.canvas.width;
      bg.c.height = this.canvas.height;
      const g = bg.g;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const sky = g.createLinearGradient(0, 0, 0, hy);
      sky.addColorStop(0, C.skyTop);
      sky.addColorStop(1, C.skyLow);
      g.fillStyle = sky;
      g.fillRect(0, 0, cw, hy);
      const ground = g.createLinearGradient(0, hy, 0, ny);
      ground.addColorStop(0, rgb(C.fog));
      ground.addColorStop(1, rgb(C.ground));
      g.fillStyle = ground;
      g.fillRect(0, hy, cw, ch - hy);
    }
    this.dirty = true;
  }

  // The distance the ground has travelled (world Z, as the highway integrates it): the ridges
  // recede with it.
  setDistance(d) {
    if (Number.isFinite(d) && Math.abs(d - this.dist) > 1e-6) { this.dist = d; this.dirty = true; }
  }

  // Draws when something changed (a snapshot, a resize, a scroll that moved the piano),
  // at most MAX_FPS times a second. Returns whether it drew.
  draw() {
    if (this.glMode) return false;
    this.measure();
    if (!this.dirty) return false;
    const t0 = performance.now();
    if (t0 - this.lastDraw < 1000 / MAX_FPS - 4) return false;  // stays dirty for the next frame
    this.lastDraw = t0;
    this.dirty = false;
    const g = this.g, dpr = this.dpr;
    const w = this.cw, h = this.ch, hy = this.horizonY, ny = this.nearY, vx = this.vx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    if (this.bg) g.drawImage(this.bg.c, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.imageSmoothingEnabled = true;

    const ring = this.ring;
    if (ring.filled === 0) { this.time(t0, 0); return true; }
    const P = POINTS, xs = this.xs, ys = this.ys, pattern = this.stripPattern();
    g.lineJoin = 'round';
    const dx = (SPAN * w) / (P - 1), x0 = vx - (SPAN * w) / 2;
    const peakH = HEIGHT_FRAC * (ny - hy);
    // the ridges by distance, far to near, then the newest at the keys
    const far = ridgeDepth(RING - 1), sFar = ridgeScale(RING - 1), rs = this.ridges;
    const nr = distanceRidges(this.dist, ring, this.slotDist, rs, far);
    let drawn = 0;
    for (let j = 0; j <= nr; ++j) {
      const z = j < nr ? rs[2 * j] : 0, age = j < nr ? rs[2 * j + 1] : 0;
      const sc = depthFactor(z);
      const baseY = groundY(sc, hy, ny);
      const slot = ring.slot(age), base = slot * P;
      const hScale = peakH * sc;
      let top = baseY;
      for (let k = 0; k < P; ++k) {
        xs[k] = groundX(x0 + k * dx, sc, vx);
        const y = baseY - ring.height[base + k] * hScale;
        ys[k] = y;
        if (y < top) top = y;
      }
      if (top > h) continue;  // below the viewport (the piano is scrolled down)
      drawn++;
      if (j === nr) this.drawTerrain(sc, baseY, hScale, x0, dx, vx);
      // the ground under the line hides the farther ridges
      g.beginPath();
      g.moveTo(xs[0], baseY + 1);
      for (let k = 0; k < P; ++k) g.lineTo(xs[k], ys[k]);
      g.lineTo(xs[P - 1], baseY + 1);
      g.closePath();
      const tf = Math.min(1, Math.max(0, (sc - sFar) / (1 - sFar)));
      const fade = j < nr ? Math.min(1, (far - z) / (2 * RIDGE_STEP)) : 1;   // gone into the fog before the end
      if (fade <= 0) continue;
      g.globalAlpha = fade;
      g.fillStyle = this.fillQ[Math.round(sc * 256)];
      g.fill();
      g.globalAlpha = 1;
      const lw = 0.6 + 1.6 * sc;
      if (pattern) {
        // the strip's row for this ridge, its pixel k centred on point k, stretched over
        // the ridge's height
        const m = this.m, bandH = baseY - top + 2 * lw;
        m.a = dx * sc; m.b = 0; m.c = 0; m.d = bandH;
        m.e = vx * (1 - sc) + (x0 - 0.5 * dx) * sc;
        m.f = top - lw - (slot * STRIP_H + 1) * bandH;
        pattern.setTransform(m);
        if (j === nr) {
          // the newest ridge's face, faintly phase-coloured
          g.globalAlpha = FACE_ALPHA;
          g.fillStyle = pattern;
          g.fill();
        }
        g.strokeStyle = pattern;
      } else {
        g.strokeStyle = C.crest;
      }
      // the crest line, coloured along x by phase and faded into the fog
      g.beginPath();
      g.moveTo(xs[0], ys[0]);
      for (let k = 1; k < P; ++k) g.lineTo(xs[k], ys[k]);
      g.globalAlpha = (FAR_ALPHA + (FRONT_ALPHA - FAR_ALPHA) * Math.pow(tf, 1.2)) * fade;
      g.lineWidth = lw;
      g.stroke();
      g.globalAlpha = 1;
    }
    this.time(t0, drawn);
    return true;
  }

  // The strip as a pattern, taken again only after a push changed it (a pattern holds a
  // copy of its canvas).
  stripPattern() {
    if (!this.strip || !this.m) return null;
    if (this.patternVersion !== this.stripVersion) {
      this.pattern = this.g.createPattern(this.strip.c, 'repeat');
      this.patternVersion = this.stripVersion;
    }
    return this.pattern;
  }

  // V(x) of the newest snapshot as a dark pine silhouette, at the newest ridge's depth.
  drawTerrain(sc, baseY, hScale, x0, dx, vx) {
    const g = this.g, v = this.ring.vTop, P = POINTS;
    g.beginPath();
    g.moveTo(groundX(x0, sc, vx), baseY + 1);
    for (let k = 0; k < P; ++k) g.lineTo(groundX(x0 + k * dx, sc, vx), baseY - v[k] * 1.1 * hScale);
    g.lineTo(groundX(x0 + (P - 1) * dx, sc, vx), baseY + 1);
    g.closePath();
    g.fillStyle = C.terrain;
    g.fill();
    g.strokeStyle = C.terrainEdge;
    g.lineWidth = 1;
    g.stroke();
  }

  time(t0, ridges) {
    this.version++;
    const ms = performance.now() - t0;
    this.stats.draws++;
    this.stats.ms += ms;
    this.stats.ridges = ridges;
    if (ms > this.stats.maxMs) this.stats.maxMs = ms;
  }
}
