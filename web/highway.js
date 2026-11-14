// Note highway: a rhythm-game road in perspective on a transparent full-screen
// layer, over the scenery and under the synth UI (the page's snow canvas is over
// everything). Its near edge is the on-screen piano's top, read from the piano's
// screen rectangle every frame so it follows scrolling and resizing: the lanes leave
// the keyboard key for key (keyLayout() in keyboard.js places both), converge on the
// vanishing point the scenery shares (scene.js) at the top of the window, and
// continue a little under the (semi-transparent) keys.
//   - Song notes are snowy mountains coming down the road from the horizon, a long
//     note a ridge, and reach the keys at the AudioContext time they sound; while it
//     sounds the ridge slides into its key, which glows. They come from the parsed
//     song's whole note list (loop passes and transposition applied), so they show
//     TRAVEL seconds ahead, beyond the player's 0.3 s scheduling lookahead.
//   - Live notes (computer keys, the on-screen piano, Web MIDI) cannot be foreseen:
//     the key glows and a ridge grows from it while held, and recedes up the road
//     after release.
//   - With the page's snow on, flakes over the road come towards the viewer.
// Note timing uses only the AudioContext's currentTime, the clock the player
// schedules on.
//
// The time-to-position mappings, the song window and the live-note log are pure,
// exported for test/node_test.mjs.
import { keyLayout } from './keyboard.js';
import { transposeNote } from './params.js';
import { HORIZON_FRAC, VANISH_X_FRAC, DEPTH_SCALE, depthFactor } from './scene.js';

export const TRAVEL = 3.5;     // seconds of road: how far ahead song notes show, how long live notes take to leave
export const FAR_SCALE = 0.16; // size of a note TRAVEL seconds from the keys, relative to the near edge
const MAX_DPR = 1;             // backing-store scale cap: a viewport-sized canvas on an integrated GPU

// Depth of a song note starting at t when the clock reads now: proportional to
// (t - now) while it is still coming, 0 from t on (it is at the keys).
export function approachDepth(t, now, travel = TRAVEL, farScale = FAR_SCALE) {
  return (Math.max(0, t - now) / travel) * DEPTH_SCALE * (1 / farScale - 1);
}

// Depth of a live note released (or pressed) at t: 0 until t, then proportional to (now - t).
export function emitDepth(t, now, travel = TRAVEL, farScale = FAR_SCALE) {
  return approachDepth(now, t, travel, farScale);
}

// Perspective scale of something dt seconds from the keys (either way), through the
// scenery's shared depthFactor, d / (d + z): 1 at the near edge, farScale TRAVEL
// seconds out, towards 0 at the horizon.
export function depthScale(dt, travel = TRAVEL, farScale = FAR_SCALE) {
  return depthFactor(approachDepth(dt, 0, travel, farScale));
}

// Screen y of scale s, between the horizon (s 0) and the near edge (s 1); s > 1 is
// under the keys.
export function depthY(s, horizonY, nearY) {
  return horizonY + (nearY - horizonY) * s;
}

// Screen x of a point that is at xNear on the near edge, at scale s, about the
// vanishing point vx. At s 1 it is xNear: lanes meet their keys exactly.
export function depthX(xNear, s, vx) {
  return xNear * s + vx * (1 - s);  // (not vx + (xNear - vx) * s, which is off by rounding at s 1)
}


// A parsed song's on/off events paired into notes, sorted by start, in typed
// arrays. A note-off closes the earliest open note of its pitch; a note never
// closed ends at the song's end. maxLen bounds how far before a window a note can
// start and still reach into it.
export function songNotes(song) {
  const ev = song.events;
  let count = 0;
  for (const e of ev) if (e.type === 'noteOn') count++;
  const start = new Float64Array(count), end = new Float64Array(count);
  const note = new Uint8Array(count), vel = new Float32Array(count);
  const open = new Map();  // note -> indices still open, oldest first
  let k = 0;
  for (const e of ev) {
    if (e.type === 'noteOn') {
      start[k] = e.time;
      end[k] = NaN;
      note[k] = e.note;
      vel[k] = e.velocity;
      if (!open.has(e.note)) open.set(e.note, []);
      open.get(e.note).push(k++);
    } else {
      const q = open.get(e.note);
      if (q && q.length) end[q.shift()] = e.time;
    }
  }
  let maxLen = 0;
  for (let i = 0; i < count; ++i) {
    if (!(end[i] >= start[i])) end[i] = Math.max(start[i], song.duration);
    maxLen = Math.max(maxLen, end[i] - start[i]);
  }
  return { count, start, end, note, vel, maxLen, duration: song.duration };
}

// First index i in [0, count) with arr[i] >= x (count if none). arr is sorted.
export function lowerBound(arr, count, x) {
  let lo = 0, hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// Candidate index range [out[0], out[1]) for notes overlapping the song-time window
// [from, to): every note with start < to and end > from is inside it. Candidates
// can still have ended before from (shorter notes that started earlier), so test
// each with overlaps(). Writes into out so the frame loop allocates nothing.
export function noteWindow(notes, from, to, out) {
  out[0] = lowerBound(notes.start, notes.count, from - notes.maxLen);
  out[1] = lowerBound(notes.start, notes.count, to);
  return out;
}
export function overlaps(notes, i, from, to) {
  return notes.end[i] > from && notes.start[i] < to;
}

// Passes of a song (pass k starts at t0 + k * passLen; passLen includes the loop
// gap) that overlap [now, now + ahead], clamped to [0, lastPass]. lastPass is the
// player's current pass when not looping (it will not schedule another) and
// Infinity when looping. The pass is derived from the clock, not from the player's
// pass counter, which moves on up to its scheduling lookahead early. out[0] > out[1]
// means nothing is visible.
export function passSpan(now, t0, passLen, ahead, lastPass, out) {
  out[0] = Math.max(0, Math.floor((now - t0) / passLen));
  out[1] = Math.min(lastPass, Math.floor((now + ahead - t0) / passLen));
  return out;
}


// The pitch a song note sounds at under transposition. The player maps each note
// when it posts it, up to its lookahead early, so a change applies from the first
// note not yet posted: notes starting at or before shiftFrom (the last note-on
// posted when the shift changed) keep the previous shift.
export function songPitch(note, absStart, semis, prevSemis, shiftFrom) {
  return transposeNote(note, absStart <= shiftFrom ? prevSemis : semis);
}

export const LIVE = 0, SONG = 1;  // note sources in the log

// Emitted notes, oldest first, in a fixed ring (no allocation per note): pitch,
// start and end times on the AudioContext clock (end Infinity while it sounds) and
// source. The highway logs live notes here; a source can also log notes ahead of
// time and cancel() drops those that never start. Sequence numbers are absolute:
// entry seq lives at slot seq % capacity.
export class NoteLog {
  constructor(capacity = 512) {
    this.capacity = capacity;
    this.note = new Uint8Array(capacity);
    this.start = new Float64Array(capacity);
    this.end = new Float64Array(capacity);
    this.src = new Uint8Array(capacity);
    this.head = 0;  // seq of the oldest entry
    this.next = 0;  // seq the next entry gets
    this.open = new Int32Array(2 * 128).fill(-1);  // source * 128 + pitch -> seq of its sounding entry
  }

  get size() { return this.next - this.head; }

  // A note starts at t. The same pitch from the same source still sounding ends there.
  on(note, t, src) {
    if (!(note >= 0 && note < 128)) return;
    const o = src * 128 + note;
    if (this.open[o] >= this.head) this.end[this.open[o] % this.capacity] = t;
    if (this.next - this.head === this.capacity) this.head++;  // full: drop the oldest
    const j = this.next % this.capacity;
    this.note[j] = note; this.start[j] = t; this.end[j] = Infinity; this.src[j] = src;
    this.open[o] = this.next++;
  }

  // The sounding note of this pitch and source ends at t (ignored if none is).
  off(note, t, src) {
    if (!(note >= 0 && note < 128)) return;
    const o = src * 128 + note, seq = this.open[o];
    this.open[o] = -1;
    if (seq < this.head) return;
    const j = seq % this.capacity;
    this.end[j] = Math.max(this.start[j], t);
  }

  // Everything from src still sounding at t ends at t.
  allOff(t, src) {
    for (let seq = this.head; seq < this.next; ++seq) {
      const j = seq % this.capacity;
      if (this.src[j] === src && this.end[j] > t && this.start[j] <= t) this.end[j] = t;
    }
    this.open.fill(-1, src * 128, src * 128 + 128);
  }

  // The source stopped at now: its notes not yet started never will (they are
  // dropped), the ones sounding end now.
  cancel(now, src) {
    for (let seq = this.head; seq < this.next; ++seq) {
      const j = seq % this.capacity;
      if (this.src[j] !== src) continue;
      if (this.start[j] > now) this.start[j] = NaN;
      else if (this.end[j] > now) this.end[j] = now;
    }
    this.open.fill(-1, src * 128, src * 128 + 128);
  }

  // Forgets entries gone past the far end (and dropped ones) from the oldest on.
  prune(now, travel = TRAVEL) {
    while (this.head < this.next) {
      const j = this.head % this.capacity;
      if (!(Number.isNaN(this.start[j]) || now - this.end[j] > travel)) break;
      this.head++;
    }
  }

  clear() { this.head = this.next; this.open.fill(-1); }
}

// Christmas palette, as style.css :root (canvas cannot read the CSS variables
// without getComputedStyle; plot.js does the same).
const C = {
  roadEdge: 'rgba(0, 0, 0, 0.45)',      // dark shoulder either side of the road
  roadFar: 'rgba(10, 31, 21, 0.50)',    // the surface is see-through: the terrain shows faintly
  roadNear: 'rgba(14, 38, 26, 0.60)',   // night pine
  laneBlack: 'rgba(0, 0, 0, 0.26)',
  laneLine: 'rgba(255, 255, 255, 0.10)',
  laneC: 'rgba(242, 195, 91, 0.32)',
  hitLine: 'rgba(242, 195, 91, 0.6)',
  rockShade: '#1b3627',    // mountain slopes: pine and rock
  rockLit: '#3a6a4c',
  white: '#d93a4b',        // near face: holly red for white keys
  black: '#f2c35b',        //            ribbon gold for black keys
  whiteLit: '#ffd6db',     // sounding: towards snow white
  blackLit: '#fff1cc',
  snow: '#fbf7ef',
  halo: 'rgba(255, 255, 255, 0.95)',
  edge: '#f2c35b',
};
const MIN_LEN = 0.06;    // s: shorter notes are drawn as this long, so they stay a peak
const SNOW_CAP = 0.3;    // fraction of a slope under snow, from the ridge down
const RIDGE_TAIL = 0.45; // height of a ridge's far end relative to its summit: it falls away behind
const GLOW_H = 44;       // px: the key glow above the near edge
const FLAKES = 110;
const MIN_ROAD = 40;     // px from horizon to near edge below which no road is drawn (piano scrolled up)
const UNDER_KEYS = 0.4;  // the road continues under the piano for this fraction of its height

export class NoteHighway {
  constructor(canvas, piano, { travel = TRAVEL } = {}) {
    this.canvas = canvas;
    this.piano = piano;
    this.travel = travel;
    this.g = canvas.getContext('2d');
    // the road and its lanes, cached offscreen and redrawn only when the geometry changes
    this.lanes = document.createElement('canvas');
    this.lg = this.lanes.getContext('2d');
    // a soft white glow, rendered once and stamped where a note sounds (shadowBlur per shape is costly)
    this.glowSprite = document.createElement('canvas');
    this.glowSprite.width = this.glowSprite.height = 64;
    {
      const sg = this.glowSprite.getContext('2d');
      const rg = sg.createRadialGradient(32, 32, 0, 32, 32, 32);
      rg.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
      rg.addColorStop(0.45, 'rgba(255, 255, 255, 0.35)');
      rg.addColorStop(1, 'rgba(255, 255, 255, 0)');
      sg.fillStyle = rg;
      sg.fillRect(0, 0, 64, 64);
    }
    // one snowflake, rendered once and stamped per flake (a path per flake costs GPU time)
    this.flakeSprite = document.createElement('canvas');
    this.flakeSprite.width = this.flakeSprite.height = 16;
    {
      const fg = this.flakeSprite.getContext('2d');
      const rg = fg.createRadialGradient(8, 8, 0, 8, 8, 8);
      rg.addColorStop(0, 'rgba(255, 255, 255, 1)');
      rg.addColorStop(0.55, 'rgba(255, 255, 255, 0.9)');
      rg.addColorStop(1, 'rgba(255, 255, 255, 0)');
      fg.fillStyle = rg;
      fg.fillRect(0, 0, 16, 16);
    }
    this.cost = 0;  // ms per drawn frame, smoothed (CPU side; for measuring)
    canvas.noteHighway = this;  // debugging handle: document.getElementById('highway').noteHighway
    // canvas size (CSS px), backing scale, and the road: near edge from px to px + pw
    // at y ny (the piano's top), horizon at hy, vanishing point at x vx, and ext px
    // more of road under the keys
    this.cw = 0; this.ch = 0; this.dpr = 0;
    this.px = 0; this.pw = 0; this.ny = 0; this.hy = 0; this.vx = 0; this.ext = 0;
    this.roadOk = false;
    this.layoutVersion = -1;
    this.layout = null;
    this.glowGrad = null;
    this.needsPaint = true;   // the canvas does not show the current road yet (geometry changed)
    this.wasActive = false;
    this.background = null;   // the scenery under the road (setBackground), and its frame shown
    this.bgVersion = -1;
    this.peaksDrawn = 0;      // notes drawn in the last frame (for the tests)
    // song notes, rebuilt when the player's song changes, and the transposition
    this.songRef = null;
    this.notes = null;
    this.win = new Int32Array(2);
    this.span = new Float64Array(2);
    this.semis = 0; this.prevSemis = 0;
    this.postedUntil = -Infinity;  // start of the last song note-on the player posted
    this.shiftFrom = -Infinity;    // postedUntil when the transposition last changed
    this.log = new NoteLog();      // live notes
    this.holdCount = new Int16Array(128);  // live sources holding each pitch
    this.held = 0;
    this.lastNow = 0;
    // snow over the road: lateral position (near half-widths from the centre), depth,
    // height above the road (in horizon-to-near-edge heights), radius, alpha and speeds
    this.fu = new Float32Array(FLAKES); this.fz = new Float32Array(FLAKES); this.fh = new Float32Array(FLAKES);
    this.fr = new Float32Array(FLAKES); this.fa = new Float32Array(FLAKES);
    this.fvz = new Float32Array(FLAKES); this.fvh = new Float32Array(FLAKES);
    for (let j = 0; j < FLAKES; ++j) this.spawnFlake(j, true);
    this.snowLast = 0;
    this.snowButton = typeof document !== 'undefined' && document.getElementById ? document.getElementById('snowToggle') : null;
    const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.reducedMotion = mq;  // read .matches per frame: the setting can change while open
  }

  // ------------------------------------------------------------ notes in
  // Live notes, at the pitch that sounds. now: AudioContext time, or null before
  // audio exists (such a note is not drawn). Several sources can hold one pitch: it
  // is emitted on the first and released on the last.
  liveOn(note, now) {
    if (!(note >= 0 && note < 128)) return;
    if (this.holdCount[note]++ === 0) {
      this.held++;
      if (now !== null && now !== undefined) this.log.on(note, now, LIVE);
    }
  }

  liveOff(note, now) {
    if (!(note >= 0 && note < 128) || this.holdCount[note] <= 0) return;  // unbalanced off
    if (--this.holdCount[note] > 0) return;
    this.held--;
    if (now !== null && now !== undefined) this.log.off(note, now, LIVE);
  }

  liveAllOff(now) {
    for (let n = 0; n < 128; ++n) {
      while (this.holdCount[n] > 0) this.liveOff(n, now);
    }
  }

  // The player posted a song note-on for time (notes up to it carry the shift in force then).
  songOn(note, time) { if (time > this.postedUntil) this.postedUntil = time; }
  // The song stopped: nothing is posted any more.
  songCancel() { this.postedUntil = -Infinity; this.shiftFrom = -Infinity; }

  // A new transposition (semitones). Song notes not yet posted take it; posted ones keep the old.
  setTranspose(semis) {
    if (semis === this.semis) return;
    this.prevSemis = this.semis;
    this.semis = semis;
    this.shiftFrom = this.postedUntil;
  }

  // ------------------------------------------------------------ geometry
  // Measures the canvas and the piano; redraws the background layer when either moved.
  resize() {
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, MAX_DPR);
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    const c = this.canvas.getBoundingClientRect(), r = this.piano.el.getBoundingClientRect();
    const px = r.left - c.left, pw = r.width, ny = r.top - c.top, ext = Math.round(r.height * UNDER_KEYS);
    const version = this.piano.layoutVersion;
    if (cw === this.cw && ch === this.ch && dpr === this.dpr && px === this.px && pw === this.pw && ny === this.ny &&
        ext === this.ext && version === this.layoutVersion) return;
    if (cw !== this.cw || ch !== this.ch || dpr !== this.dpr) {
      const bw = Math.max(1, Math.round(cw * dpr)), bh = Math.max(1, Math.round(ch * dpr));
      this.canvas.width = bw; this.canvas.height = bh;
      this.lanes.width = bw; this.lanes.height = bh;
    }
    this.cw = cw; this.ch = ch; this.dpr = dpr;
    this.px = px; this.pw = pw; this.ny = ny; this.ext = ext;
    this.hy = ch * HORIZON_FRAC;
    this.vx = cw * VANISH_X_FRAC;
    this.roadOk = pw > 0 && ny - this.hy >= MIN_ROAD;
    this.layoutVersion = version;
    this.layout = this.piano.layout || keyLayout(this.piano.lo, this.piano.hi);
    this.glowGrad = this.g.createLinearGradient(0, ny, 0, ny - GLOW_H);
    this.glowGrad.addColorStop(0, C.halo);
    this.glowGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    if (cw > 0 && ch > 0) this.drawLanes();
    this.needsPaint = true;
  }

  // The still part: the road and its lanes. Transparent elsewhere: the scenery shows.
  drawLanes() {
    const g = this.lg, L = this.layout, cw = this.cw, ch = this.ch;
    const px = this.px, pw = this.pw, ny = this.ny, hy = this.hy, vx = this.vx;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    if (!this.roadOk) return;
    // the road runs from under the keys (scale se > 1, ext px below their top edge) to
    // the vanishing point, between dark shoulders (outside it only, so the see-through
    // surface stays see-through); X(x) is a near-edge x at that depth
    const se = 1 + this.ext / (ny - hy), yb = ny + this.ext;
    const X = (x) => depthX(x, se, vx);
    g.fillStyle = C.roadEdge;
    g.beginPath(); g.moveTo(X(px - 28), yb); g.lineTo(X(px), yb); g.lineTo(vx, hy); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(X(px + pw), yb); g.lineTo(X(px + pw + 28), yb); g.lineTo(vx, hy); g.closePath(); g.fill();
    const road = g.createLinearGradient(0, hy, 0, yb);
    road.addColorStop(0, C.roadFar);
    road.addColorStop(1, C.roadNear);
    g.fillStyle = road;
    g.beginPath(); g.moveTo(X(px), yb); g.lineTo(X(px + pw), yb); g.lineTo(vx, hy); g.closePath(); g.fill();
    // lanes in perspective: black-key lanes darker, white-key boundaries as lines, C in gold
    g.fillStyle = C.laneBlack;
    for (let i = 0; i <= L.hi - L.lo; ++i) {
      if (!L.black[i]) continue;
      g.beginPath();
      g.moveTo(X(px + L.left[i] * pw), yb); g.lineTo(X(px + (L.left[i] + L.width[i]) * pw), yb); g.lineTo(vx, hy);
      g.closePath(); g.fill();
    }
    g.lineWidth = 1;
    for (const gold of [false, true]) {
      g.strokeStyle = gold ? C.laneC : C.laneLine;
      g.beginPath();
      for (let i = 0; i <= L.hi - L.lo; ++i) {
        if (L.black[i] || ((L.lo + i) % 12 === 0) !== gold) continue;
        g.moveTo(X(px + L.left[i] * pw), yb); g.lineTo(vx, hy);
      }
      if (gold) { g.moveTo(X(px), yb); g.lineTo(vx, hy); g.moveTo(X(px + pw), yb); g.lineTo(vx, hy); }
      g.stroke();
    }
    g.fillStyle = C.hitLine;
    g.fillRect(px, ny - 1, pw, 1);
  }

  // The scenery drawn under the road: { canvas, version } (landscape.js), a detached canvas
  // covering the viewport whose version changes with each new picture. Drawing it here
  // keeps one animated background layer on the page.
  setBackground(source) {
    this.background = source;
    this.bgVersion = -1;
  }

  bgChanged() {
    return !!this.background && this.background.version !== this.bgVersion;
  }

  snowOn() {
    const b = this.snowButton;
    return !!(b && typeof b.getAttribute === 'function' && b.getAttribute('aria-pressed') === 'true');
  }

  // ------------------------------------------------------------ frame
  // now: ctx.currentTime, or null before audio exists. player: the SongPlayer.
  draw(now, player) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    this.drawFrame(now, player);
    if (this.wasActive && t0) this.cost += ((performance.now() - t0) - this.cost) * 0.05;
  }

  drawFrame(now, player) {
    this.resize();
    if (this.cw <= 0 || this.ch <= 0) return;
    const log = this.log, travel = this.travel;
    if (now !== null) {
      if (now < this.lastNow - 0.5) log.clear();  // a new AudioContext restarted the clock
      this.lastNow = now;
      log.prune(now, travel);
    }
    const song = player && player.playing && player.song && now !== null ? player.song : null;
    const snow = this.snowOn();
    if (!this.roadOk || !(song !== null || (now !== null && log.size > 0) || snow)) {
      // nothing moving (or the piano is scrolled up out of reach): paint the bare road
      // once per change, then stop drawing
      if (this.needsPaint || this.wasActive || this.bgChanged()) this.paintRoad();
      this.wasActive = false;
      this.peaksDrawn = 0;
      this.snowLast = 0;
      return;
    }
    this.wasActive = true;
    this.paintRoad();
    const pulse = this.reducedMotion && this.reducedMotion.matches ? 1 : 0.8 + 0.2 * Math.sin((now ?? 0) * Math.PI * 4);
    let peaks = 0;
    if (song) {
      if (song !== this.songRef) { this.songRef = song; this.notes = songNotes(song); }
      const notes = this.notes;
      const passLen = player.passLength();
      const span = passSpan(now, player.t0, passLen, travel, player.loop ? Infinity : player.pass, this.span);
      // painter's order: the later pass and the later notes are farther away
      for (let k = span[1]; k >= span[0]; --k) {
        const base = player.t0 + k * passLen;
        const from = now - base, to = now + travel - base;
        const win = noteWindow(notes, from, to, this.win);
        for (let i = win[1] - 1; i >= win[0]; --i) {
          if (!overlaps(notes, i, from, to)) continue;
          const s = base + notes.start[i], e = base + notes.end[i];
          const pitch = songPitch(notes.note[i], s, this.semis, this.prevSemis, this.shiftFrom);
          if (this.drawPeak(pitch, s - now, e - now, s <= now && now < e, pulse)) peaks++;
        }
      }
    }
    if (now !== null) {
      // live notes, oldest first: the farther out, the earlier drawn
      for (let seq = log.head; seq < log.next; ++seq) {
        const j = seq % log.capacity;
        const start = log.start[j], end = log.end[j];
        if (!(start <= now)) continue;  // dropped, or a song note not yet sounding
        const sounding = end > now;
        const nearAge = sounding ? 0 : now - end;
        if (nearAge >= travel) continue;
        if (this.drawPeak(log.note[j], nearAge, now - start, sounding, pulse)) peaks++;
      }
    }
    this.peaksDrawn = peaks;
    if (snow) this.drawSnow(); else this.snowLast = 0;
  }

  // Repaints the band anything moves in (from just above the horizon to below the road
  // under the keys, where glows reach) from the cached road; the whole canvas after a
  // geometry change, and always over the scenery when there is one.
  paintRoad() {
    const g = this.g, W = this.canvas.width;
    g.setTransform(1, 0, 0, 1, 0, 0);
    const bg = this.background;
    if (bg && bg.canvas) {
      g.drawImage(bg.canvas, 0, 0, W, this.canvas.height);  // opaque: no clear needed
      g.drawImage(this.lanes, 0, 0);
      this.bgVersion = bg.version;
    } else if (this.needsPaint) {
      g.clearRect(0, 0, W, this.canvas.height);
      g.drawImage(this.lanes, 0, 0);
    } else {
      const top = Math.max(0, Math.floor((this.hy - 40) * this.dpr));
      const h = Math.min(this.canvas.height, Math.ceil((this.ny + Math.max(80, this.ext + 20)) * this.dpr)) - top;
      if (h > 0) {
        g.clearRect(0, top, W, h);
        g.drawImage(this.lanes, 0, top, W, h, 0, top, W, h);
      }
    }
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.needsPaint = false;
  }

  // One note as a snowy mountain in its lane: its near end dtNear seconds from the key
  // (0 while it sounds), its far end dtFar. A long note is a ridge. Returns true if drawn.
  drawPeak(note, dtNear, dtFar, sounding, pulse) {
    const L = this.layout, px = this.px, pw = this.pw, ny = this.ny, hy = this.hy, vx = this.vx, ahead = this.travel;
    if (dtNear < 0) dtNear = 0;
    if (dtFar < dtNear + MIN_LEN) dtFar = dtNear + MIN_LEN;
    const fade = Math.min(1, (ahead - dtNear) / (0.15 * ahead));  // faint at the far end of the road
    if (fade <= 0) return false;
    const sN = depthScale(dtNear, ahead), sF = depthScale(dtFar, ahead);
    const yN = depthY(sN, hy, ny), yF = depthY(sF, hy, ny);
    const g = this.g;
    const i = note - L.lo;
    g.globalAlpha = fade;
    if (i < 0 || note > L.hi) {
      // beyond the keys: a small gold peak at that edge of the road, so it is not lost
      const x = depthX(i < 0 ? px : px + pw, sN, vx), d = (i < 0 ? 1 : -1) * 12 * sN;
      g.fillStyle = C.edge;
      g.beginPath(); g.moveTo(x, yN); g.lineTo(x + d, yN); g.lineTo(x + d * 0.35, yN - 16 * sN); g.closePath(); g.fill();
      g.globalAlpha = 1;
      return true;
    }
    const black = L.black[i] === 1;
    const kx = px + L.left[i] * pw, lw = L.width[i] * pw, inset = lw * (black ? 0.06 : 0.1);
    const x0 = kx + inset, x1 = kx + lw - inset, xc = (x0 + x1) / 2;
    const peak = (x1 - x0) * (black ? 1.5 : 1.15);
    const lN = depthX(x0, sN, vx), rN = depthX(x1, sN, vx), cN = depthX(xc, sN, vx), aN = yN - peak * sN;
    const lF = depthX(x0, sF, vx), rF = depthX(x1, sF, vx), cF = depthX(xc, sF, vx), aF = yF - peak * RIDGE_TAIL * sF;
    if (sounding) {
      // the key's glow at the near edge
      g.globalAlpha = pulse;
      g.fillStyle = this.glowGrad;
      g.fillRect(kx, ny - GLOW_H, lw, GLOW_H);
      g.globalAlpha = fade;
    }
    // slopes along the ridge: shaded left, moonlit right
    g.fillStyle = C.rockShade;
    g.beginPath(); g.moveTo(lN, yN); g.lineTo(cN, aN); g.lineTo(cF, aF); g.lineTo(lF, yF); g.closePath(); g.fill();
    g.fillStyle = C.rockLit;
    g.beginPath(); g.moveTo(rN, yN); g.lineTo(cN, aN); g.lineTo(cF, aF); g.lineTo(rF, yF); g.closePath(); g.fill();
    // snow down both slopes from the ridge line
    const k = SNOW_CAP;
    g.fillStyle = C.snow;
    g.beginPath();
    g.moveTo(cN, aN);
    g.lineTo(cN + (lN - cN) * k, aN + (yN - aN) * k);
    g.lineTo(cF + (lF - cF) * k, aF + (yF - aF) * k);
    g.lineTo(cF, aF);
    g.lineTo(cF + (rF - cF) * k, aF + (yF - aF) * k);
    g.lineTo(cN + (rN - cN) * k, aN + (yN - aN) * k);
    g.closePath(); g.fill();
    // the face towards us in the key's colour, glowing while it sounds
    if (sounding) {
      const r = (x1 - x0) * 1.4;
      g.globalAlpha = pulse;
      g.drawImage(this.glowSprite, cN - r, aN - r, 2 * r, 2 * r);
      g.globalAlpha = fade;
    }
    g.fillStyle = sounding ? (black ? C.blackLit : C.whiteLit) : (black ? C.black : C.white);
    g.beginPath(); g.moveTo(lN, yN); g.lineTo(cN, aN); g.lineTo(rN, yN); g.closePath(); g.fill();
    g.fillStyle = C.snow;
    g.beginPath(); g.moveTo(cN, aN); g.lineTo(cN + (lN - cN) * k, aN + (yN - aN) * k); g.lineTo(cN + (rN - cN) * k, aN + (yN - aN) * k); g.closePath(); g.fill();
    g.globalAlpha = 1;
    return true;
  }

  // ------------------------------------------------------------ snow towards us
  spawnFlake(j, anywhere) {
    const zFar = (1 / FAR_SCALE - 1) * 1.6;
    this.fu[j] = (Math.random() * 2 - 1) * 1.5;
    this.fz[j] = anywhere ? Math.random() * zFar - 0.3 : zFar * (0.8 + 0.2 * Math.random());
    this.fh[j] = 0.1 + Math.random() * 1.1;
    this.fr[j] = 0.8 + Math.random() * 1.6;
    this.fa[j] = 0.35 + Math.random() * 0.5;
    this.fvz[j] = 0.8 + Math.random() * 0.7;   // depth units per second, towards the viewer
    this.fvh[j] = 0.04 + Math.random() * 0.08; // road heights per second, downwards
  }

  // Flakes come out of the distance along the road and grow as they near, while
  // drifting down. Decorative, so it runs on frame time, not the audio clock.
  drawSnow() {
    const t = typeof performance !== 'undefined' ? performance.now() : 0;
    const dt = this.snowLast ? Math.min((t - this.snowLast) / 1000, 0.05) : 0;
    this.snowLast = t;
    const g = this.g, cw = this.cw, hy = this.hy, vx = this.vx, ny = this.ny, half = this.pw / 2;
    const sprite = this.flakeSprite;
    for (let j = 0; j < FLAKES; ++j) {
      this.fz[j] -= this.fvz[j] * dt;
      this.fh[j] -= this.fvh[j] * dt;
      const s = 1 / (1 + this.fz[j]);
      const x = vx + this.fu[j] * half * s;
      const y = depthY(s, hy, ny) - this.fh[j] * (ny - hy) * s;
      if (this.fz[j] < -0.45 || this.fh[j] < 0 || y > ny + 6) { this.spawnFlake(j, false); continue; }  // past the piano's top
      if (x < -8 || x > cw + 8 || y < hy) continue;
      g.globalAlpha = this.fa[j] * Math.min(1, s / FAR_SCALE);
      const r = this.fr[j] * s * 2;  // the sprite's soft edge: about the old disc's size
      g.drawImage(sprite, x - r, y - r, 2 * r, 2 * r);
    }
    g.globalAlpha = 1;
  }
}
