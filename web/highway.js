// Note highway: a rhythm-game road in perspective on a full-screen layer under the synth
// UI. The 2D road's near edge is the on-screen piano's top, read from the piano's
// screen rectangle every frame so it follows scrolling and resizing: the lanes leave
// the keyboard key for key (keyLayout() in keyboard.js places both), converge on the
// vanishing point the scenery shares (scene.js) at the top of the window, and
// continue a little under the (semi-transparent) keys.
//   - Everything travels away from the keys towards the horizon at the road's speed.
//     A note, from a song or played live, appears at its key at the AudioContext time
//     it sounds: the key glows and a snowy ridge grows from it while it sounds, its
//     length the time it has sounded, and after its end the ridge recedes up the road
//     (recedeSpan()). Song notes come from the parsed song's whole note list (loop
//     passes and transposition applied); live notes are the computer keys, the
//     on-screen piano and Web MIDI.
//   - Snow falls over the road and recedes with it (the scene settings' Falling snow, off for
//     reduced motion; the Leak drain sets how much). The 2D road and its terrain travel by the
//     same distance as the WebGL scene (travelOn).
//
// In the WebGL scene each signal drives exactly one thing, through one range from a MIN to
// a MAX setting, smoothly (smoothstep of the normalised signal; in log for sizes, heights and
// speeds):
//   The camera is our eye in a sleigh's seat, facing backward (sleigh-model.js; Show sleigh:
//   its rear rail at the bottom of the view, the ribbons rising from behind it); the sleigh goes where the
//   eye goes, riding the snow in the crane's lower half and flying with it above (its runners
//   the seated eye's height, Low eye height, under the eye, never into the snow). Each of its
//   two runners leaves a light ribbon where it is (Runner spacing apart), so the ribbons are
//   the sleigh's path: in the air where it flew, on the snow where it rode, staying where they
//   were laid as we travel on. The sounding notes' chosen partials (their energy
//   levels, as the engine plays them; Ribbons per note) are summed as a phasor, each turning
//   at Ribbon wave speed times its ratio to its note: its real part -> the left runner's
//   ribbon's height over its runner, its imaginary part -> the right's (Ribbon height .. + Ribbon swing; as
//   the synth's Re / Im output, left and right); their loudness together (population times
//   envelope) -> the ribbons' brightness; velocity (the hardest sounding) -> their thickness
//   (Ribbon thickness min..max); the loudest note's key colour -> their tint (a white key's
//   holly red, a black key's gold). Note pitch -> which partials (and, with the other notes',
//   the crane: below). |psi|^2 -> the land's height (0..|psi|² height); the land
//   is plain snow (V and the phase tint nothing on it); the phase of psi along the box -> the northern lights' folds (its
//   unwrapped path: a gentle sideways waviness); the energy levels sounding (each note's
//   ribbons' partials) -> the northern lights' rays too, laid along each curtain like a
//   keyboard (asked for by the user as a second use); the packet's <x> and sigma_x -> where trees are planted
//   while notes sound (and their mirrored twins); probability flow -> how trees lean (0..Tree
//   lean max); |<p>| -> nothing (unused); output loudness -> tree height (Shortest..
//   Tallest trees); probability leaking away -> how hard it snows (Snow min..max); song
//   tempo -> travel speed (Speed min..max over 60..180 beats a minute; live playing: Travel
//   speed); with Note tracks on the road (off by default), note pitch -> which lane a note's
//   tracks run in (the lanes in the world, Lane width a key, lowest key left), and its energy levels (its ribbons' partials) -> its stripes' brightness
//   within the lane, a stripe each; the sounding notes' pitch (their mean, weighted by envelope
//   and velocity, over the playing song's own range, else the keyboard; eased by smoothstep so
//   the middle of the range moves most; held through silence; glided to over Crane smoothing)
//   -> the crane (the eye from the seat on the ground at the range's bottom to Top note height,
//   among the trees, at its top; Low..High tilt), as the user asked, in place of the pointer's
//   height (Crane follows the notes off: the pointer's height again; on, the pointer moves
//   nothing); pitch bend -> the roll (with the handheld drift).
//   Random, not a signal: the trees' models, and which way each tree faces.
// Note timing uses only the AudioContext's currentTime, the clock the player
// schedules on.
//
// Two renderers draw this. With WebGL2 (chosen in the constructor: the first getContext
// on the canvas) gl-scene.js draws the whole background as one snowy night seen from the
// sleigh: a pinhole camera at the eye (Field of view, Horizon height), the road a band of
// snow behind us, lane for lane in the world, over Landscape's history as snowy terrain,
// with the runners' light ribbons above it; the ground always travels away at the road's
// speed, snow falls in the scene, and the view turns about the eye with the crane, a pitch
// bend and a little handheld drift.
// Otherwise, or with
// ?gl=0 in the page's address, or while the WebGL context is lost (on a second canvas
// laid over it), the 2D road below draws over Landscape's 2D picture.
//
// The time-to-position mappings, the song window and the live-note log are pure,
// exported for test/node_test.mjs and test/highway_gl_test.mjs.
import { keyLayout } from './keyboard.js';
import { transposeNote, START } from './params.js';
import { HORIZON_FRAC, VANISH_X_FRAC, DEPTH_SCALE, depthFactor } from './scene.js';
import { GLScene, SWITCHES, DEBUG_VIEWS, TRAIL_SLOTS, TRAIL_ROWS, wanderStart, wanderStep, runnerHeights, runnerLevel, RUNNER_Z, tiltPoint, DRIFT_W, levelPartials, paintTracks, scanWeights, SPEC_W, midiFreq as noteHz, DrainMeter, snowCount, moonDirection, pitchFloor, pitchCeil, cranePose, cranePitch, strongestPartials, landFinalZ, AURORA_N, auroraTarget, auroraFollow, auroraSpectrum, auroraSpecFollow, auroraDrift, AURORA_PERIODS, notesCrane, songCraneRange, easeCrane, notesEye, craneFollow, rollLimit, rollWithin, handheld, HANDHELD_AMP, treeLean, inRange, ENV_DEFAULT, envLevel, DistanceLog, ROWS_PER_Z, BASE_SPEED, tempoAt, roadSpeed, PLANT_DZ, treeClear, TREE_NEAR, levelOf, TREE_MIN_M, treeHeight, packetSites, backgroundTree, BG_STEP, mirrorX, hash01, SPEC_RATE, SPEC_ROWS, specAdvance, specPos, noteBinEdges, noteLevels } from './gl-scene.js';
import { HEIGHT_FRAC, SNAP_RATE } from './landscape.js';
import { mountSceneSettings, loadSettings, SETTINGS_2D, setSettingCap } from './scene-settings.js';

export const TRAVEL = 3.5;     // seconds of road: how far ahead song notes show, how long live notes take to leave
export const FAR_SCALE = 0.16; // size of a note TRAVEL seconds from the keys, relative to the near edge
const MAX_DPR = 1;             // backing-store scale cap: a viewport-sized canvas on an integrated GPU
const GL_MAX_DPR = 1;          // the same for the WebGL scene: the iGPU's fill rate is the budget
const GL_RES = 0.8;            // and the scene's backing store at this fraction of that, scaled up: it sits
                               // under the frosted panels, and fill is most of its GPU time
const GL_MAX_FPS = 60;         // scene renders per second at most (the laptop's panel refreshes at 240 Hz);
                               // the snapshots and the spectrum rows come at 60 per second too

// Depth of a song note starting at t when the clock reads now: proportional to
// (t - now) while it is still coming, 0 from t on (it is at the keys).
export function approachDepth(t, now, travel = TRAVEL, farScale = FAR_SCALE) {
  return (Math.max(0, t - now) / travel) * DEPTH_SCALE * (1 / farScale - 1);
}

// Depth of a live note released (or pressed) at t: 0 until t, then proportional to (now - t).
export function emitDepth(t, now, travel = TRAVEL, farScale = FAR_SCALE) {
  return approachDepth(now, t, travel, farScale);
}

// A note sounding from start to end, seen at clock now (start <= now): its near end
// out[0] seconds up the road from the keys (0 while it sounds) and its far end out[1]
// (the time since it started). Returns whether it is sounding.
export function recedeSpan(start, end, now, out) {
  const sounding = now < end;
  out[0] = sounding ? 0 : now - end;
  out[1] = now - start;
  return sounding;
}

// The time at the road's base speed that puts something at depth z (approachDepth's inverse).
export function depthTime(z, travel = TRAVEL, farScale = FAR_SCALE) {
  return (Math.max(0, z) * travel) / (DEPTH_SCALE * (1 / farScale - 1));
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

// The WebGL scene's footprint of a note (as drawPeak places it): lane fractions u0..u1
// across the keyboard (keyLayout() fractions, inset as the 2D peak; notes beyond the keys
// sit just outside 0..1) and world depth Z = 1 + approachDepth from its near end dtNear
// seconds from the keys to its far end dtFar. Writes [u0, u1, z0, z1] into out.
export function noteRect(L, note, dtNear, dtFar, travel, out) {
  if (dtNear < 0) dtNear = 0;
  if (dtFar < dtNear + MIN_LEN) dtFar = dtNear + MIN_LEN;
  const i = note - L.lo;
  if (i < 0) { out[0] = -0.035; out[1] = -0.008; }
  else if (note > L.hi) { out[0] = 1.008; out[1] = 1.035; }
  else {
    const inset = L.width[i] * (L.black[i] ? 0.06 : 0.1);
    out[0] = L.left[i] + inset;
    out[1] = L.left[i] + L.width[i] - inset;
  }
  out[2] = 1 + approachDepth(dtNear, 0, travel);
  out[3] = 1 + approachDepth(dtFar, 0, travel);
  return out;
}


// A parsed song's on/off events paired into notes, sorted by start, in typed
// arrays. A note-off closes the earliest open note of its pitch in its track (an
// event without a track is in track 0); a note never
// closed ends at the song's end. maxLen bounds how far before a window a note can
// start and still reach into it.
export function songNotes(song) {
  const ev = song.events;
  let count = 0;
  for (const e of ev) if (e.type === 'noteOn') count++;
  const start = new Float64Array(count), end = new Float64Array(count);
  const note = new Uint8Array(count), vel = new Float32Array(count);
  const open = new Map();  // track * 128 + note -> indices still open, oldest first
  let k = 0;
  for (const e of ev) {
    if (e.type === 'noteOn') {
      start[k] = e.time;
      end[k] = NaN;
      note[k] = e.note;
      vel[k] = e.velocity;
      const key = (e.track || 0) * 128 + e.note;
      if (!open.has(key)) open.set(key, []);
      open.get(key).push(k++);
    } else {
      const q = open.get((e.track || 0) * 128 + e.note);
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
const FLAKES = 220;             // the 2D road's flakes: half of them fall in a calm, all in a storm (the Leak drain)
const MIN_ROAD = 40;     // px from horizon to near edge below which no road is drawn (piano scrolled up)
const UNDER_KEYS = 0.4;  // the road continues under the piano for this fraction of its height
const LIVE_VELOCITY = 0.8; // live notes reach the highway without their velocity
const SOUND_STRIDE = 5, PART_STRIDE = 10;   // numbers per note sounding (soundNotes), per partial (partialList)
const EMIT_BEHIND_M = 3;   // the history is emitted this far behind where the trees are planted (metres)
const PHASE_SLOTS = 64;   // partials (per note instance) whose phases the ribbons' phasor keeps at once
const NOTE_TRAVEL = 1.3;   // the WebGL scene keeps a note this many TRAVELs after it (at 1x): its release
const NOTE_DEPTH = BASE_SPEED * TRAVEL * NOTE_TRAVEL;   // world Z: how far back that is
const CAMERA_RIDE = 0.25;  // s: the camera follows the snow under the sleigh this slowly
const RIDE_AT = [1.6 / 1.8, -0.3 / 1.8];   // true depths: the sleigh's rear and front, where its shader reads the snow (SLEIGH_VS)
// The scene's unit of length is the standard eye height: 1.8 m. The settings are in metres
// and km/h; the shaders draw the world divided by the eye's height, EYE_M / eye (uLook2.y):
// the eye moved, not the world resized.
const EYE_M = 1.8;
const DEG = Math.PI / 180;
const SIGNAL_WIDEN = 2.2;  // the signal's forest spreads this much wider than the terrain's grid maps <x>
const GL_MSAA = typeof location !== 'undefined' && /[?&]glmsaa=1(&|$)/.test(location.search || '');   // ?glmsaa=1: multisampled (smoother tree edges, about 1.4 ms more GPU)
const HORIZON_MARGIN = 0.08; // looking down, the horizon stays this much of the canvas below the header
const HORIZON_BOTTOM = 0.05; // looking up, it stays this much of the canvas above the canvas's bottom edge
const PSI_BOX = 10;        // true lengths (18 m): the width of the ground the wavefunction's box is laid across
const BEND_ROLL = 0.14;    // radians the view rolls into a full pitch bend (times Roll with pitch bend)
const MAX_ROLL = 0.45;     // radians: the most the view rolls (the bend and the handheld drift)

export class NoteHighway {
  // options.renderer: 'auto' (WebGL2 when available) or '2d'.
  constructor(canvas, piano, { travel = TRAVEL, renderer = 'auto' } = {}) {
    this.canvas = canvas;     // the canvas the 2D road draws on (a second one while WebGL is lost)
    this.piano = piano;
    this.travel = travel;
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
    // the song on the road, and the one before it while its notes are still out there:
    // { notes, t0, len (pass length), pass, loop, cut (end of the song when it stopped) }
    this.ghost = NoteHighway.songSlot();
    this.ghostPrev = NoteHighway.songSlot();
    this.ghostLive = false;
    this.win = new Int32Array(2);
    this.span = new Float64Array(2);
    this.recede = new Float64Array(2);
    this.semis = 0; this.prevSemis = 0;
    this.postedUntil = -Infinity;  // start of the last song note-on the player posted
    this.shiftFrom = -Infinity;    // postedUntil when the transposition last changed
    this.log = new NoteLog();      // live notes
    this.holdCount = new Int16Array(128);  // live sources holding each pitch
    this.held = 0;
    this.lastNow = 0;
    this.pulse = 1;           // the 2D peaks glow steadily: nothing pulses in place
    // the 2D peaks are placed by the distance travelled since each end, as the WebGL scene places things
    this.peak2D = (note, dtNear, dtFar, sounding) => this.drawPeak(note, this.distTime(dtNear), this.distTime(dtFar), sounding, this.pulse);
    this.peakGL = (note, dtNear, dtFar, sounding, vel) => this.addGLNote(note, dtNear, dtFar, sounding, vel);
    // the scene settings (scene-settings.js), as stored; the WebGL scene's panel edits them live
    this.settings = loadSettings((() => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } })());
    const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.reducedMotion = mq;  // read .matches per frame: the setting can change while open
    // the output's spectrum (setAnalyser), reduced to a level per MIDI pitch
    this.analyser = null;
    // the energy levels on the lanes: the engine's levels (setLevels), the notes sounding
    // this frame (pitch, how loud), their partials, and a ring row
    this.levelsE = new Float64Array(64); this.levelsP = new Float64Array(64); this.levelsN = 0; this.levelsRef = 0;
    this.soundNotes = new Float64Array(SOUND_STRIDE * 128); this.soundCount = 0;   // the notes sounding: see addGLNote
    this.auroraTShape = new Float32Array(AURORA_N); this.auroraTBright = new Float32Array(AURORA_N);   // the northern lights' folds' target (auroraTarget)
    this.auroraTSpec = new Float32Array(AURORA_N);   // ... and their rays' (auroraSpectrum)
    this.partialN = 0;
    this.auroraScratch = new Float64Array(4096);
    this.ribbonPicks = new Map();      // each sounding note instance's chosen partials (strongestPartials)
    this.pickIds = new Float64Array(64); this.pickW = new Float64Array(64); this.levelsGen = 0;
    this.craneHold = 0.5;              // the crane's target from the notes, held through silence
    this.craneState = [0.5, 0];         // the crane value and its rate (craneFollow)
    this.partials = new Float64Array(2 * 64);
    this.scanW = new Float64Array(12);
    this.specRow = new Uint8Array(SPEC_W);
    // the partials sounding this frame, and the phases of the ribbons' phasor
    this.partialList = new Float64Array(PART_STRIDE * 256);
    this.partialInfo = new Float64Array(2 * 64);
    // each slot's partial: its note (-1 free), its identity, its note's note-on time, its phase
    this.trailNote = new Float64Array(PHASE_SLOTS).fill(-1);
    this.trailId = new Float64Array(PHASE_SLOTS);
    this.trailOn = new Float64Array(PHASE_SLOTS);
    this.trailPhase = new Float64Array(PHASE_SLOTS);
    this.wanderOut = [0, 0];
    this.trailSeen = new Uint8Array(PHASE_SLOTS);
    this.trailGens = 0;
    this.trailIdx = -Infinity;
    this.trailSpan = new Float64Array(2);
    this.trailRow = new Float32Array(4 * (1 + 2 * TRAIL_SLOTS));
    this.runnerH = [0, 0];
    this.trailSounding = false;
    this.trailLit = -Infinity;
    this.synthParams = START;   // the page's starting preset, until setEnvelope brings the live parameters
    this.specIdx = -Infinity;      // the last spectrum row written
    this.specSeen = -Infinity;     // distance travelled at the last non-silent spectrum
    this.specEver = false;
    this.specSpan = new Float64Array(2);
    // the forest: when to plant next, the level, and scratch for the sites
    this.plantNext = 0;
    // the distance the ground has travelled (world Z), integrated over the frames at the
    // road's speed, and where it was at each audio clock time (for the notes)
    this.dist = 0;
    this.distLog = new DistanceLog();
    // the envelope in force from each audio time on (setEnvelope), so a note keeps the
    // envelope it started with (its release): times and parameters, oldest first
    this.envT = [-Infinity];
    this.envP = [{ ...ENV_DEFAULT }];
    this.lastAudio = null;
    this.drawnNow = undefined;     // the audio clock at the last frame drawn
    this.horizon2D = TRAVEL;
    this.last2D = 0;
    this.groundStep = 0;
    this.horizonT = TRAVEL * NOTE_TRAVEL;
    this.speedNow = BASE_SPEED;
    this.plantSeq = 0;
    this.rmsSmooth = 0;
    this.noteLevel = 0;            // loudest note sounding (its velocity), when there is no analyser
    this.wave = null;
    this.treeX = new Float64Array(3);
    this.treeK = new Int32Array(3);
    this.drain = new DrainMeter();
    this.drainClock = 0;
    this.drainSeen = -1;
    this.flyEpoch = (typeof performance !== 'undefined' ? performance.now() : 0) / 1000;   // the scene clock's zero (the snow's)
    this.bgNext = 0;               // distance at which the next background tree is planted
    this.bgSeq = 0;
    this.bgTree = new Float64Array(4);
    this.nearTrees = new Float64Array(3 * TREE_NEAR);   // the last trees planted: X, ground depth, height
    this.nearHead = 0;
    this.rand = (j) => hash01(this.plantSeq * 8 + j);

    this.g = null;            // the 2D road's context, once made
    this.gl = null;           // the WebGL2 context and its scene, while it works
    this.scene = null;
    this.glCanvas = null;
    this.overlay = null;      // the 2D road's canvas while the WebGL one is lost
    const forced2D = typeof location !== 'undefined' && /[?&]gl=0(&|$)/.test(location.search || '');
    // the view's state, the distance's and the pointer's: both renderers use them
    this.glView = {
      bw: 0, bh: 0, cw: 0, ch: 0, vx: 0, hy: 0, f: 1, roadX0: 0, roadW: 1, roadOk: false, 
      gridX0: 0, gridPerX: 1, snapsPerZ: ROWS_PER_Z, psiH: HEIGHT_FRAC, emitZ: -10 / 1.8,
      specPos: 0, roadSpeed: approachDepth(1, 0, this.travel), specOn: false, still: false, snow: false, snowTime: 0,
      camRise: 0, crane: 0.5, storm: 0, snowCount: 150, eye: 1.8, treeMin: 2 / 1.8, treeMax: 15 / 1.8, scroll: 0, pitch: 0, roll: 0, yaw: 0, swayPitch: 0, swayBend: 0, look: new Float32Array([0.6, 1, 1, 1, 0.045, 1, 45]), treeVariety: 1, sheen: 1, eyeW: [0, 0, 0], treeDist: 100, treeFade: 4 / 1.8, auroraOn: false, auroraGain: 1, auroraHeight: 1, auroraDir: 0, auroraWidth: (2 * Math.PI) / 3, auroraShape: new Float32Array(AURORA_N), auroraBright: new Float32Array(AURORA_N), auroraDrift: [0, 0, 0], mountAngle: 0.16, light: [0, 0, 1], audioNow: null, flyNow: 0, treesOn: true, specGain: 1, trailsOn: true, trailPos: 0, trailGain: 1,
    };
    // the pointer, for the camera's tilt (CSS px; NaN until it moves)
    this.pointerX = NaN; this.pointerY = NaN;
    this.pitchSpan = new Float64Array(2);
    this.pose = [0, 0];
    if (typeof window !== 'undefined') window.qsHighway = this;   // for looking into from the console
    this.bend = 0;
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('pointermove', (e) => { this.pointerX = e.clientX; this.pointerY = e.clientY; }, { passive: true });
    }
    if (renderer !== '2d' && !forced2D) this.initGL(canvas);
    // the 2D road too keeps the scene settings (a link's are applied, and kept in the link):
    // its panel shows those that apply to it
    if (!this.scene) this.settings = mountSceneSettings(() => {}, { renderer: '2d' });
    if (!this.scene) this.init2D(this.glCanvas ? this.makeOverlay() : canvas);
  }

  // WebGL2 on the page's canvas, if the browser has it and the shaders compile.
  initGL(canvas) {
    if (typeof WebGL2RenderingContext === 'undefined' || !canvas.getContext) return;
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', { alpha: false, antialias: GL_MSAA, depth: true, stencil: false,
        premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    } catch { gl = null; }
    if (!(gl instanceof WebGL2RenderingContext)) return;
    this.gl = gl;
    this.glCanvas = canvas;
    this.glLast = 0;
    this.glDirty = true;
    this.glLastFps = 0;
    this.glStats = { draws: 0, cpuMs: 0, cpuSum: 0, cpuMax: 0, skipped: 0 };
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lostGL(); });
    canvas.addEventListener('webglcontextrestored', () => this.restoredGL());
    if (this.startScene()) this.settings = mountSceneSettings(() => { this.glDirty = true; }, { renderer: 'gl', debug: this.debugHooks() });
  }

  startScene() {
    try {
      this.scene = new GLScene(this.gl, { off: this.glOff() });
    } catch (err) {
      console.warn('note highway: WebGL scene failed, drawing in 2D', err);
      this.scene = null;
      return false;
    }
    this.layoutVersion = -1;  // the lane texture is made on the next frame
    this.cw = 0;
    this.glDirty = true;
    if (this.background && this.background.setRenderer) this.background.setRenderer('gl');
    return true;
  }

  // The Debug panel's hooks: the parts left out (live), the view, Freeze time and the stats.
  // None of it is remembered or put in the link; ?gloff= ticks its boxes on load.
  debugHooks() {
    this.debug = this.debug || { freeze: false };
    const sc = () => this.scene;
    let lastT = 0, frameMs = 0;
    return {
      switches: SWITCHES,
      views: DEBUG_VIEWS,
      off: (name) => !!(sc() && sc().off.has(name)),
      setOff: (name, on) => { const s = sc(); if (!s) return; if (on) s.off.add(name); else s.off.delete(name); this.glDirty = true; },
      setView: (i) => { const s = sc(); if (s) s.view = i; this.glDirty = true; },
      setFreeze: (on) => { this.debug.freeze = on; },
      stats: () => {
        const s = sc(), t = typeof performance !== 'undefined' ? performance.now() : 0;
        frameMs = lastT ? (t - lastT) : 0; lastT = t;
        const st = s ? s.stats : null, ms = this.glStats;
        return {
          gpu: st && Number.isFinite(st.gpuMs) ? st.gpuMs : null,
          cpu: ms ? ms.cpuMs : null,
          trees: s ? s.treeCount : 0,
          flakes: Math.round(this.glView.snowCount || 0),
          fps: this.glLastFps || 0,
        };
      },
    };
  }

  // Debug: ?gloff=a,b,... in the page's address leaves those parts out of the WebGL scene
  // (gl-scene.js SWITCHES), to find which one does something.
  glOff() {
    const m = typeof location !== 'undefined' && /[?&]gloff=([^&]*)/.exec(location.search || '');
    return new Set(m ? decodeURIComponent(m[1]).split(',').map((x) => x.trim()).filter(Boolean) : []);
  }

  // The context is gone: the 2D road takes over on a canvas laid over this one.
  lostGL() {
    this.scene = null;
    if (!this.g) this.init2D(this.makeOverlay());
    this.overlay.style.display = '';
    this.cw = 0;
    this.needsPaint = true;
    if (this.background && this.background.setRenderer) this.background.setRenderer('2d');
  }

  restoredGL() {
    if (!this.startScene()) return;
    if (this.overlay) this.overlay.style.display = 'none';
  }

  // A canvas for the 2D road over the WebGL one, placed and sized as it.
  makeOverlay() {
    const c = document.createElement('canvas');
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = 'position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none; z-index: -1;';
    this.glCanvas.after(c);
    this.overlay = c;
    return c;
  }

  // The 2D road on canvas c.
  init2D(c) {
    this.canvas = c;
    this.g = c.getContext('2d');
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
    // snow over the road: lateral position (near half-widths from the centre), depth,
    // height above the road (in horizon-to-near-edge heights), radius, alpha and speeds
    this.fu = new Float32Array(FLAKES); this.fz = new Float32Array(FLAKES); this.fh = new Float32Array(FLAKES);
    this.fr = new Float32Array(FLAKES); this.fa = new Float32Array(FLAKES);
    this.fvz = new Float32Array(FLAKES); this.fvh = new Float32Array(FLAKES);
    for (let j = 0; j < FLAKES; ++j) this.spawnFlake(j, true);
    this.snowLast = 0;
  }

  // The pitch bend, -1..1 (MIDI's, centred 0): the view leans into it, rolling as the
  // pointer's roll does (the scene settings' Roll with pitch bend).
  setBend(v) {
    this.bend = Number.isFinite(+v) ? Math.max(-1, Math.min(1, +v)) : 0;
  }

  // The synth's envelope ({ attack, decay, sustain, release }: seconds and 0..1, as the
  // params hold them): notes from now on take it, notes already sounding keep theirs.
  // The engine's energy levels, as the analysis publishes them with its eRef (r: { eRef,
  // energy, population }, or null when it is reset): the lanes show each sounding note's.
  setLevels(r) {
    if (!r || !(r.eRef > 0) || !r.energy) { this.levelsN = 0; this.levelsRef = 0; return; }
    const n = Math.min(64, r.energy.length, r.population ? r.population.length : 0);
    for (let i = 0; i < n; ++i) { this.levelsE[i] = r.energy[i]; this.levelsP[i] = r.population[i]; }
    this.levelsN = n; this.levelsRef = r.eRef;
    this.levelsGen++;   // the ribbons' choice of partials is made again
  }

  setEnvelope(params) {
    this.synthParams = params;
    const { attack, decay, sustain, release } = params;
    const e = { attack: +attack, decay: +decay, sustain: +sustain, release: +release };
    const last = this.envP[this.envP.length - 1];
    if (e.attack === last.attack && e.decay === last.decay && e.sustain === last.sustain && e.release === last.release) return;
    const t = this.lastNow;
    if (this.envT[this.envT.length - 1] === t) this.envP[this.envP.length - 1] = e;
    else { this.envT.push(t); this.envP.push(e); }
    // forget envelopes no note can still be using (the one in force before the horizon stays)
    while (this.envT.length > 2 && this.envT[1] < t - 600) { this.envT.shift(); this.envP.shift(); }
  }

  // The envelope in force at audio time t.
  envelopeAt(t) {
    let i = this.envT.length - 1;
    while (i > 0 && this.envT[i] > t) i--;
    return this.envP[i];
  }

  // The synth's output for the spectrum on the lanes: an AnalyserNode, or any AudioNode,
  // which gets an analyser of its own (fine enough to tell semitones apart at C2).
  setAnalyser(source) {
    if (!source) { this.analyser = null; return; }
    let an = source;
    if (typeof source.getByteFrequencyData !== 'function') {
      an = new AnalyserNode(source.context, { fftSize: 8192, smoothingTimeConstant: 0.5, minDecibels: -88, maxDecibels: -28 });
      source.connect(an);
    }
    this.analyser = an;
    this.wave = typeof an.getFloatTimeDomainData === 'function' ? new Float32Array(an.fftSize) : null;
    this.specIdx = -Infinity;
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
  songCancel() {
    this.postedUntil = -Infinity; this.shiftFrom = -Infinity;
    if (this.ghostLive) this.ghost.cut = Math.min(this.ghost.cut, this.lastNow);  // what was not played never will be
  }

  static songSlot() {
    return { song: null, notes: null, t0: 0, len: 1, pass: 0, loop: false, cut: Infinity, passLength() { return this.len; } };
  }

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
    if (this.scene && source && source.setRenderer) source.setRenderer('gl');
  }

  bgChanged() {
    return !!this.background && this.background.version !== this.bgVersion;
  }

  // Snow falls in the scene: the Falling snow setting, and never for reduced motion.
  snowOn() {
    return !!this.settings.snow && !(this.reducedMotion && this.reducedMotion.matches);
  }

  // ------------------------------------------------------------ frame
  // now: ctx.currentTime, or null before audio exists. player: the SongPlayer.
  draw(now, player) {
    if (this.scene) { this.drawGL(now, player); return; }
    this.resize();
    if (this.cw <= 0 || this.ch <= 0) return;
    const song = this.advance(now, player);
    // the ground travels as in the WebGL scene: the same distance, the same log
    const t = (typeof performance !== 'undefined' ? performance.now() : 0) / 1000;
    const dt = this.last2D ? Math.min(0.1, t - this.last2D) : 0;
    this.last2D = t;
    const d0 = this.dist;
    this.travelOn(now, dt, !!(this.reducedMotion && this.reducedMotion.matches), player);
    this.groundStep = this.dist - d0;
    const ring = this.background && this.background.ring;
    if (this.background && this.background.setDistance) this.background.setDistance(this.dist);
    this.snowfall(ring, dt);
    const snow = this.snowOn();
    const songsOut = this.ghost.notes !== null || this.ghostPrev.notes !== null;
    if (!this.roadOk || !(song !== null || (now !== null && (this.log.size > 0 || songsOut)) || snow)) {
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
    this.peaksDrawn = this.eachNote(now, this.peak2D);
    if (snow) this.drawSnow(); else this.snowLast = 0;
  }

  // The clock moved to now: forgets live notes gone past the far end. Returns the song
  // on the road, or null.
  advance(now, player) {
    const log = this.log;
    if (now !== null) {
      if (now < this.lastNow - 0.5) {  // a new AudioContext restarted the clock
        log.clear();
        this.ghost.notes = this.ghostPrev.notes = null;
      }
      this.lastNow = now;
      log.prune(now, this.horizon());
    }
    const playing = !!(player && player.playing && player.song && now !== null);
    const g = this.ghost;
    if (playing) {
      if (g.song !== player.song || g.t0 !== player.t0 || !g.notes) {
        // a new song (or the same one again): the one before stays out on the road
        Object.assign(this.ghostPrev, g);
        if (this.ghostLive) this.ghostPrev.cut = Math.min(g.cut, now);
        g.song = player.song; g.notes = songNotes(player.song); g.t0 = player.t0; g.cut = Infinity;
      }
      g.len = player.passLength(); g.pass = player.pass; g.loop = player.loop;
    } else if (this.ghostLive && now !== null) {
      g.cut = Math.min(g.cut, now);
      g.loop = false;
    }
    this.ghostLive = playing;
    return playing ? player.song : null;
  }

  // Seconds a note stays on the road after it ends: the time the ground took to travel the
  // road's depth (in the WebGL scene NOTE_DEPTH).
  horizon() { return this.scene ? this.horizonT : this.horizon2D; }

  // The time at base speed that puts something made dt seconds ago at the depth the ground
  // has travelled since (depthTime): the 2D peaks' depths, as the WebGL scene's.
  distTime(dt) {
    if (!(dt > 0) || this.lastNow === -Infinity || this.distLog.size === 0) return Math.max(0, dt);
    return depthTime(this.dist - this.distLog.at(this.lastNow - dt), this.travel);
  }

  // Every note on the road at clock now, farthest first, as
  // peak(pitch, dtNear, dtFar, sounding, velocity): its near end dtNear seconds from the
  // keys (0 while it sounds) and its far end dtFar. Returns how many peak() took.
  eachNote(now, peak) {
    if (now === null) return 0;
    const log = this.log, travel = this.horizon(), rs = this.recede;
    let peaks = this.songPeaks(now, this.ghostPrev, peak) + this.songPeaks(now, this.ghost, peak);
    // live notes, oldest first: the farther out, the earlier drawn
    for (let seq = log.head; seq < log.next; ++seq) {
      const j = seq % log.capacity;
      if (!(log.start[j] <= now)) continue;  // dropped, or not yet sounding
      const sounding = recedeSpan(log.start[j], log.end[j], now, rs);
      if (rs[0] >= travel) continue;
      if (peak(log.note[j], rs[0], rs[1], sounding, LIVE_VELOCITY, true)) peaks++;
    }
    return peaks;
  }

  // The notes of one song slot (songSlot()) on the road at clock now, farthest first.
  songPeaks(now, g, peak) {
    if (!g.notes) return 0;
    if (now - g.cut >= this.horizon()) { g.notes = null; return 0; }   // stopped, and all its notes gone past the far end
    const notes = g.notes, travel = this.horizon(), rs = this.recede, passLen = g.passLength(), cut = g.cut;
    let peaks = 0;
    // the passes that sounded in the last `travel` seconds
    const span = passSpan(now - travel, g.t0, passLen, travel, g.loop ? Infinity : g.pass, this.span);
    // painter's order: the earlier pass and the earlier notes are farther away
    for (let k = span[0]; k <= span[1]; ++k) {
      const base = g.t0 + k * passLen;
      const lo = now - travel - base, hi = Math.min(now, cut) - base;
      const win = noteWindow(notes, lo, hi + 1e-9, this.win);  // started by now (and before a stop), ended within travel
      for (let i = win[0]; i < win[1]; ++i) {
        if (!overlaps(notes, i, lo, hi + 1e-9)) continue;
        const s = base + notes.start[i], e = Math.min(base + notes.end[i], cut);
        if (now - e >= travel) continue;
        const pitch = songPitch(notes.note[i], s, this.semis, this.prevSemis, this.shiftFrom);
        const sounding = recedeSpan(s, e, now, rs);
        if (peak(pitch, rs[0], rs[1], sounding, notes.vel[i], false)) peaks++;
      }
    }
    return peaks;
  }

  // ------------------------------------------------------------ WebGL frame
  // Measures the canvas into the scene's view (the camera's lens and the lanes in the
  // world); true when anything moved.
  measureGL() {
    const c = this.glCanvas, v = this.glView, set = this.settings;
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, GL_MAX_DPR) * GL_RES;
    const cw = c.clientWidth, ch = c.clientHeight;
    const cr = c.getBoundingClientRect(), r = this.piano.el.getBoundingClientRect();
    const px = r.left - cr.left, pw = r.width, ny = r.top - cr.top;
    const version = this.piano.layoutVersion;
    const lens = `${set.horizon} ${set.fovDeg} ${set.laneWidthCm} ${this.headerBottom()}`;
    if (cw === this.cw && ch === this.ch && dpr === this.dpr && px === this.px && pw === this.pw && ny === this.ny &&
        version === this.layoutVersion && lens === this.lensSeen) return false;
    this.lensSeen = lens;
    if (version !== this.layoutVersion || !this.layout) {
      this.layout = this.piano.layout || keyLayout(this.piano.lo, this.piano.hi);
      this.scene.setLayout(this.layout);
    }
    this.cw = cw; this.ch = ch; this.dpr = dpr;
    this.px = px; this.pw = pw; this.ny = ny;
    this.layoutVersion = version;
    const bw = Math.max(1, Math.round(cw * dpr)), bh = Math.max(1, Math.round(ch * dpr));
    if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
    // the 2D road's own layout, should the page fall back to it (layout2D)
    this.hy = ch * HORIZON_FRAC; this.vx = cw * VANISH_X_FRAC;
    this.roadOk = pw > 0 && ny - this.hy >= MIN_ROAD;
    // the lens: the Field of view (vertical) sets the focal length; the level horizon at
    // Horizon height, kept between the header and the canvas's bottom
    const top = this.headerBottom() + HORIZON_MARGIN * ch, bottom = ch * (1 - HORIZON_BOTTOM);
    const hy = Math.min(bottom, Math.max(top, ch * set.horizon)), vx = cw * VANISH_X_FRAC;
    const f = (0.5 * ch) / Math.tan(0.5 * set.fovDeg * DEG);
    v.bw = bw; v.bh = bh; v.cw = cw; v.ch = ch; v.vx = vx; v.hy = hy; v.f = f;
    // the lanes in the world (true lengths): a Lane width per key, lowest key left, centred on
    // the sleigh's track
    const keys = this.layout.hi - this.layout.lo + 1, roadW = (keys * set.laneWidthCm) / 100 / EYE_M;
    v.roadX0 = -0.5 * roadW; v.roadW = roadW; v.roadOk = true;
    // the wavefunction's box laid across a fixed width of ground
    v.gridX0 = -0.5 * PSI_BOX;
    v.gridPerX = 127 / PSI_BOX;
    return true;
  }

  // A note for the scene: while it sounds (or releases), its pitch, envelope level,
  // velocity, key colour and note-on for its light ribbons (updateSpectrum).
  addGLNote(note, dtNear, dtFar, sounding, vel) {
    if (sounding) this.noteLevel = Math.max(this.noteLevel, vel >= 0 && vel <= 1 ? vel : LIVE_VELOCITY);
    // still sounding (or in its release): its pitch and how loud, for the energy levels
    {
      const envNow = this.envelopeAt(this.lastNow - dtFar);
      const lv = envLevel(dtFar, sounding ? Infinity : Math.max(0, dtFar - dtNear), envNow.attack, envNow.decay, envNow.sustain, envNow.release);
      if (lv > 0.01 && this.soundCount < 128) {
        // the note, its envelope's level now, its velocity, its key's colour (1 black), its note-on time
        const o = SOUND_STRIDE * this.soundCount++, i = note - this.layout.lo, sn = this.soundNotes;
        sn[o] = note; sn[o + 1] = lv; sn[o + 2] = vel >= 0 && vel <= 1 ? vel : LIVE_VELOCITY;
        sn[o + 3] = i < 0 || note > this.layout.hi || this.layout.black[i] === 1 ? 1 : 0; sn[o + 4] = this.lastNow - dtFar;
      }
    }
    return true;
  }

  // The spectrum rows the clock passed since the last frame. Returns whether the
  // spectrum showed anything in the last TRAVEL seconds.
  updateSpectrum(now, dt = 0) {
    // the energy levels of the notes sounding: drawn into the air as light ribbons (Light
    // trails) and, with Note tracks on the road, sprayed as stripes in each note's lane; a
    // row per 1 / ROWS_PER_Z of distance in each ring; both off: no work at all
    const v = this.glView, d = this.dist, set = this.settings;
    const paint = set.spectrum > 0, trails = !!set.trails;
    v.specOn = false;
    v.trailsOn = trails;
    this.partialN = 0;
    const aurora = !!set.aurora && set.auroraGain > 0;   // the northern lights' rays read the same partials
    if (now === null || !(paint || trails || aurora)) return false;
    // this frame's partials, once (PART_STRIDE each): the note, the partial's identity, its
    // ratio to the note, Hz, population times the envelope, the velocity, the key's colour
    // (1 black), the note-on time, its population share (0..1), its index in its note
    const p = this.synthParams || {}, mapping = p.mapping | 0, output = p.output | 0;
    let sw = null;
    if (mapping === 1) {
      const ring = this.background && this.background.ring;
      if (ring && ring.filled > 0) sw = scanWeights(ring.height, ring.phase, ring.slot(0) * ring.points, ring.points, this.scanW);
    }
    const list = this.partialList, S = PART_STRIDE, sn = this.soundNotes;
    let n = 0;
    const picks = this.ribbonPicks, top = trails ? set.ribbonsPerNote : Infinity;
    for (const pk of picks.values()) pk.seen = false;
    for (let i = 0; i < this.soundCount; ++i) {
      const o = SOUND_STRIDE * i, note = sn[o], f = noteHz(note);
      const k = levelPartials(mapping, output, f, this.levelsRef, this.levelsE, this.levelsP, this.levelsN, this.partials, sw, this.partialInfo);
      // its strongest partials only (Ribbons per note), chosen at its note-on and again when
      // the analysed levels change (or the setting does), then held
      const inst = `${note}@${sn[o + 4].toFixed(3)}`;
      let pk = picks.get(inst);
      if (!pk || pk.gen !== this.levelsGen || pk.top !== top) {
        for (let j = 0; j < k; ++j) { this.pickIds[j] = this.partialInfo[2 * j]; this.pickW[j] = this.partials[2 * j + 1]; }
        pk = { gen: this.levelsGen, top, ids: new Set(strongestPartials(this.pickIds, this.pickW, k, top)), seen: true };
        picks.set(inst, pk);
      }
      pk.seen = true;
      for (let j = 0; j < k && n < list.length / S; ++j) {
        if (!pk.ids.has(this.partialInfo[2 * j])) continue;
        const q = S * n++;
        list[q] = note; list[q + 1] = this.partialInfo[2 * j]; list[q + 2] = this.partialInfo[2 * j + 1];
        list[q + 3] = this.partials[2 * j]; list[q + 4] = this.partials[2 * j + 1] * sn[o + 1];
        list[q + 5] = sn[o + 2]; list[q + 6] = sn[o + 3]; list[q + 7] = sn[o + 4];
        list[q + 8] = this.partials[2 * j + 1]; list[q + 9] = j;
      }
    }
    for (const [key, pk] of picks) if (!pk.seen) picks.delete(key);   // its note is over
    this.partialN = n;
    let changed = false;
    if (paint) {
      const span = specAdvance(this.specIdx, d, ROWS_PER_Z, SPEC_ROWS, this.specSpan);
      if (span[0] <= span[1]) {
        const row = this.specRow;
        row.fill(0);
        paintTracks(row, list, n, S);   // each note's tracks in its own lane, a stripe per chosen partial
        if (n > 0) { this.specSeen = d; this.specEver = true; }
        // silent for longer than the ring holds: its rows are all dark already
        if (d - this.specSeen < SPEC_ROWS / ROWS_PER_Z || this.specSeen > d) this.scene.writeSpectrum(row, span[0], span[1]);
        this.specIdx = span[1];
        changed = true;
      }
      v.specPos = specPos(d, 0, ROWS_PER_Z, SPEC_ROWS);
      // on whenever anything has been painted (the paint already on the road never switches off with what sounds now)
      v.specOn = !!this.specEver;
    }
    if (trails) changed = this.updateTrails(list, n, d, dt) || changed;
    return changed;
  }

  // The northern lights. Their folds: the newest snapshot's phase of psi across the box
  // (auroraTarget: gauge-free, weighted by |psi|^2), a gentle sideways waviness followed over
  // a couple of seconds (held, then relaxing, in silence). Their rays: lit by the partials
  // sounding (the ribbons' own: each note's chosen partials, population times envelope), laid
  // along each curtain like a keyboard across the sky (auroraSpectrum), rising in 0.3 s and
  // falling over 2 s, a faint glow in silence; and drifting back and forth along the curtains
  // (auroraDrift: a ping-pong, seamless forever). Nothing a signal does moves them up or down.
  updateAurora(ring, dt, still, t) {
    const v = this.glView, set = this.settings, L = this.layout;
    v.auroraOn = !!set.aurora && set.auroraGain > 0;
    v.auroraGain = set.auroraGain;
    v.auroraHeight = set.auroraHeight;
    if (!v.auroraOn) return;
    let has = false;
    if (ring && ring.filled > 0 && this.soundCount > 0 && !still) {
      has = auroraTarget(ring.phase, ring.height, ring.slot(0) * ring.points, ring.points, this.auroraTShape, this.auroraTBright, this.auroraScratch);
    }
    auroraFollow(v.auroraShape, this.auroraTBright, has ? this.auroraTShape : null, this.auroraTBright, still ? 0 : dt, 2);
    auroraSpectrum(this.partialList, this.partialN || 0, PART_STRIDE, L ? L.lo : 21, L ? L.hi : 108, this.auroraTSpec);
    auroraSpecFollow(v.auroraBright, this.auroraTSpec, still ? 0 : dt);
    for (let j = 0; j < 3; ++j) v.auroraDrift[j] = still ? 0 : auroraDrift(t + 17.3 * j, set.auroraPeriod * AURORA_PERIODS[j], set.auroraDrift);
  }

  // The light ribbons: one from each of the sleigh's runners, the two halves of the sound's
  // phasor. Each sounding note's chosen partials (Ribbons per note) turn, each a phase of
  // its own from its note-on (a slot per partial per note instance: wanderStart, then
  // wanderStep at Ribbon wave speed times its ratio to the note); summed as w exp(i theta)
  // (w: population times envelope), the left runner's ribbon rides at the real part and the
  // right's at the imaginary part, between Ribbon height and Ribbon height + Ribbon swing
  // over their runners (runnerHeights), a quarter-cycle apart for one partial. Each row of
  // distance both are laid at their runners (Runner spacing apart, at their tails, where the
  // sleigh is: runnerLevel), as bright as the partials are loud together, as wide as the hardest
  // note sounding, tinted by the loudest note's key. Nothing laid changes after; in silence
  // nothing is laid.
  updateTrails(list, n, d, dt) {
    const v = this.glView, set = this.settings, S = PART_STRIDE;
    const kNote = this.trailNote, kId = this.trailId, kOn = this.trailOn, ph = this.trailPhase, seen = this.trailSeen;
    const wMax = Math.max(set.ribbonMaxCm, 1e-3), wMin = Math.min(set.ribbonMinCm, wMax);
    seen.fill(0);
    let re = 0, im = 0, W = 0, vel = 0, loud = -1, loudW = 0;
    for (let i = 0; i < n; ++i) {
      const q = S * i, note = list[q], id = list[q + 1], on0 = list[q + 7];
      let k = -1;
      for (let j = 0; j < PHASE_SLOTS; ++j) if (kNote[j] === note && kId[j] === id && Math.abs(kOn[j] - on0) < 1e-3) { k = j; break; }
      const fresh = k < 0;
      if (fresh) {   // its note-on: a free slot, its starting phase
        k = kNote.indexOf(-1);
        if (k < 0) continue;
        kNote[k] = note; kId[k] = id; kOn[k] = on0;
        ph[k] = wanderStart(list[q + 9], this.wanderOut)[0];
      }
      seen[k] = 1;
      if (!fresh) ph[k] += wanderStep(list[q + 2], set.wanderSpeed, dt);
      const w = list[q + 4];
      re += w * Math.cos(ph[k]); im += w * Math.sin(ph[k]); W += w;
      vel = Math.max(vel, list[q + 5]);
      if (w > loudW) { loudW = w; loud = i; }
    }
    for (let k = 0; k < PHASE_SLOTS; ++k) if (!seen[k]) kNote[k] = -1;   // its partial is gone: free
    const span = specAdvance(this.trailIdx, d, ROWS_PER_Z, TRAIL_ROWS, this.trailSpan);
    v.trailPos = (((d * ROWS_PER_Z) % TRAIL_ROWS) + TRAIL_ROWS) % TRAIL_ROWS;
    v.trailGain = 1;
    if (span[0] > span[1]) return false;
    this.trailIdx = span[1];
    const sounding = W > 1e-6;
    if (sounding) { if (!this.trailSounding) this.trailGens++; this.trailLit = d; }   // after a silence, new ribbons (not joined across it)
    this.trailSounding = sounding;
    // silent for longer than the ring holds: its rows are all dark already (a row left
    // unwritten would show what was laid there a lap ago)
    if (!sounding && !(d - this.trailLit < TRAIL_ROWS / ROWS_PER_Z || this.trailLit > d)) return false;
    const row = this.trailRow, h = this.runnerH, level = runnerLevel(this.glView.camRise, this.glView.eye, set.lowEyeM);
    row.fill(0);
    row[0] = RUNNER_Z;   // the depth this row is laid at (true lengths): the runners' tails
    if (sounding) {
      runnerHeights(re, im, W, set.ribbonBaseM / EYE_M, set.ribbonSwingM / EYE_M, h);
      const half = 0.5 * set.runnerSpacingM / EYE_M, q = S * loud, pitch = 69 + 12 * Math.log2(list[q + 3] / 440);
      for (let r = 0; r < 2; ++r) {
        const o = 4 * (1 + 2 * r);
        row[o] = r === 0 ? -half : half; row[o + 1] = h[r]; row[o + 2] = Math.min(1, W); row[o + 3] = this.trailGens * 2 + r;
        row[o + 4] = inRange(vel, wMin, wMax, wMin > 0) / 100 / EYE_M;   // its width, true lengths
        row[o + 5] = list[q + 6];                                           // the loudest note's key: 0 white, 1 black
        row[o + 6] = ((pitch / 12) % 1 + 1) % 1;                           // and its hue
        row[o + 7] = level;                                                 // where the runners are now, in the world (runnerLevel)
      }
    }
    this.scene.writeTrails(row, span[0], span[1]);
    return true;
  }

  // The ground travels on: the distance grows by the road's speed (the Travel speed
  // setting, times the song's tempo over REFERENCE_QPM while one plays and Follow the tempo
  // is on); under reduced motion only while the audio clock runs, so the notes still
  // recede and nothing else moves. Then the time a note is kept (horizonT) is the time the
  // ground took to travel NOTE_DEPTH.
  travelOn(now, dt, still, player) {
    if (this.debug && this.debug.freeze) { this.lastAudio = now; this.glView.scroll = this.dist; return; }   // Freeze time: the ground stands
    const set = this.settings;
    const song = player && player.playing && player.song ? player.song : null;
    const qpm = song && set.tempo ? tempoAt(song.tempos, player.position()) : null;
    const kmh = (k) => k / (3.6 * EYE_M);   // km/h to world Z a second
    this.speedNow = roadSpeed(kmh(set.speedKmh), qpm, kmh(set.speedMinKmh), kmh(Math.max(set.speedMinKmh, set.speedMaxKmh)));
    // step by the audio clock when it moved (the notes' clock: after a hidden tab or scene
    // the ground has travelled as far as they have), by the frame's time when it did not
    const audioStep = now !== null && this.lastAudio !== null && now > this.lastAudio ? now - this.lastAudio : 0;
    const step = still || audioStep > 0 ? audioStep : dt;
    this.lastAudio = now;
    this.dist += this.speedNow * step;
    this.glView.scroll = this.dist;
    if (now !== null) {
      if (now < this.distLog.lastT() - 0.5) this.distLog.clear();  // a new AudioContext
      this.distLog.record(now, this.dist);
      this.horizonT = Math.min(120, Math.max(0, now - this.distLog.timeAt(this.dist - NOTE_DEPTH)));
      this.horizon2D = Math.min(120, Math.max(0, now - this.distLog.timeAt(this.dist - approachDepth(this.travel, 0, this.travel))));
    }
  }

  // How hard it snows: the newest snapshot's norm read for its drain (DrainMeter), and the
  // count of falling flakes eased over about a second so those above it fade out.
  snowfall(ring, dt) {
    const v = this.glView;
    // sampled on the frame's own clock when a new snapshot is in: the drain is a fall per
    // second, and the engine's time runs at another rate (Probe: 2 pi f / eRef a second)
    this.drainClock += Math.max(0, dt);
    if (ring && ring.count !== this.drainSeen) { this.drainSeen = ring.count; this.drain.sample(ring.norm, this.drainClock); }
    v.storm = this.drain.step(dt);
    v.snowCount += (snowCount(v.storm, this.settings.snowMin, Math.max(this.settings.snowMin, this.settings.snowMax)) - v.snowCount) * (1 - Math.exp(-Math.max(0, dt) / 0.5));
  }

  // The camera rides the land: it rises with the snow under the sleigh (its rear and its
  // front: the history rows there, as the shader reads them, each its own |psi|^2 under the
  // middle of the road eased to the band's level by Band flattening), smoothed over a few
  // tenths of a second, so the sleigh rides the snow with the eye the seat's height over it,
  // rather than climbing towards the eye on a rise or hanging over a dip. The shader lowers
  // everything by this rise.
  rideLand(ring, dt, still) {
    const v = this.glView;
    let target = 0;
    if (ring && ring.filled > 0) {
      const P = ring.points;
      // the band in fixed world lengths, as the shader smooths under it
      const k0 = Math.max(0, Math.floor((v.roadX0 - v.gridX0) * v.gridPerX)), k1 = Math.min(P - 1, Math.ceil((v.roadX0 + v.roadW - v.gridX0) * v.gridPerX));
      const kc = Math.min(P - 1, Math.max(0, Math.round(-v.gridX0 * v.gridPerX)));
      let sum = 0, n = 0;
      for (const z of RIDE_AT) {
        const age = Math.round((z - v.emitZ) * v.snapsPerZ);
        if (age < 0 || age >= ring.filled) continue;
        const base = ring.slot(age) * P;
        let band = 0;
        for (let k = k0; k <= k1; ++k) band += ring.height[base + k];
        band /= Math.max(1, k1 - k0 + 1);
        const own = ring.height[base + kc];
        sum += (own + (band - own) * this.settings.bandFlat) * v.psiH; n++;
      }
      target = n ? sum / n : 0;
    }
    const k = still ? 1 : 1 - Math.exp(-dt / CAMERA_RIDE);
    v.camRise += (target - v.camRise) * k;
  }



  // The output level now, 0..1 (levelOf), smoothed: from the analyser's waveform, or
  // without one from the loudest note sounding.
  level() {
    let rms;
    const an = this.analyser, w = this.wave;
    if (an && w) {
      an.getFloatTimeDomainData(w);
      let sum = 0;
      const from = Math.max(0, w.length - 2048);
      for (let i = from; i < w.length; ++i) sum += w[i] * w[i];
      rms = Math.sqrt(sum / (w.length - from));
    } else {
      rms = 0.25 * this.noteLevel;
    }
    this.rmsSmooth += (rms - this.rmsSmooth) * 0.3;
    return levelOf(this.rmsSmooth);
  }

  // The forest, planted Trees planted behind units behind the viewer, out of sight, fully
  // grown, so they come into view from the frame's edges as we pass them. Every PLANT_DZ
  // of travel while there is sound: one or two trees where the packet is (a Gaussian at
  // its <x> with its sigma_x, spread across a wide field, a soft clearance from the notes'
  // band), as tall as the sound is loud and leaning with the probability flow there, each
  // with a twin mirrored across the road. And, whatever the sound, a background field
  // (backgroundTree) by distance (the Background trees setting). By distance, so the forest
  // is as dense at any travel speed.
  plantTrees(t, ring, still) {
    const v = this.glView, set = this.settings, D = this.dist;
    if (still || !set.trees || !v.roadOk) { this.plantNext = D; this.bgNext = D; return; }
    // in the world (true lengths): beside the road's band, planted behind the eye
    const behind = -set.treesBehindM / EYE_M, travel = this.scene.groundTravel(v);
    const pad = 0.12 * v.roadW, bandL = v.roadX0 - pad, bandR = v.roadX0 + v.roadW + pad, c = v.roadX0 + 0.5 * v.roadW;
    // ground depth of a tree planted when the travel was dd: behind the viewer then
    const at = (dd) => behind - travel - (D - dd);
    if (D - this.bgNext > 40) this.bgNext = D;      // after a long gap, not a burst
    if (D - this.plantNext > 40) this.plantNext = D;
    if (set.bgTrees > 0 && set.treeDensity > 0) {
      const step = BG_STEP / (set.bgTrees * set.treeDensity);
      for (let guard = 0; this.bgNext <= D && guard < 256; ++guard) {
        if (backgroundTree(this.bgSeq++, this.bgNext, bandL, bandR, this.bgTree)) this.tryPlant(this.bgTree[0], at(this.bgNext), this.bgTree[1], this.bgTree[2], 0, true, this.bgTree[3]);
        this.bgNext += step;
      }
    } else this.bgNext = D;
    if (!ring || ring.filled === 0 || !ring.packetOk) { this.plantNext = D; return; }
    if (this.plantNext > D) return;
    const lvl = this.level();
    for (let guard = 0; this.plantNext <= D && guard < 64; ++guard) {
      const w = at(this.plantNext);
      this.plantNext += PLANT_DZ / Math.max(0.05, set.treeDensity);
      if (!(this.noteLevel > 0)) continue;   // planted while notes sound (loudness sets only their height)
      const P = ring.points, base = ring.slot(0) * P;
      this.plantSeq++;
      const n = packetSites(ring.meanK, ring.sigmaK, P, v.gridX0, v.gridPerX, bandL, bandR, 2, this.rand, this.treeX, this.treeK, SIGNAL_WIDEN);
      for (let j = 0; j < n; ++j) {
        const k = this.treeK[j], X = this.treeX[j];
        const vr = this.rand(10 + j), lean = treeLean(ring.flow[k], ring.height[base + k], (set.leanMaxDeg * Math.PI) / 180);
        // each turned about its trunk a way of its own (random, as the background trees: the
        // phase of psi goes to the northern lights)
        this.tryPlant(X, w, lvl, vr, lean, false, 2 * Math.PI * this.rand(20 + j));
        this.tryPlant(mirrorX(X, c), w, lvl, vr, -lean, false, 2 * Math.PI * this.rand(30 + j));   // its twin across the road, leaning the mirrored way
      }
    }
  }

  // Plants a tree unless it would stand too close to one of the last trees planted
  // (treeClear); its height is from its level as the shader makes it.
  tryPlant(X, w, level, variation, lean, background = false, yaw = 0) {
    const v = this.glView, h = treeHeight(level, variation, v.treeMin, v.treeMax);
    if (!treeClear(X, w, h, this.nearTrees, TREE_NEAR)) return false;
    const j = this.nearHead;
    this.nearTrees[3 * j] = X; this.nearTrees[3 * j + 1] = w; this.nearTrees[3 * j + 2] = h;
    this.nearHead = (j + 1) % TREE_NEAR;
    this.scene.plantTree(X, w, level, variation, lean, background, yaw);
    return true;
  }

  // The pitch range the crane follows the notes over: the playing song's (songCraneRange,
  // worked out once a song), else the keyboard's.
  craneRange() {
    const g = this.ghost;
    if (this.ghostLive && g && g.notes) {
      if (g.craneFor !== g.notes) { g.craneFor = g.notes; g.crane = songCraneRange(g.notes); }
      if (g.crane) return g.crane;
    }
    return [this.layout.lo, this.layout.hi];
  }

  // The camera's crane and tilt, smoothed: the eye's height and pitch from the notes (or the
  // pointer's height), roll with a pitch bend, turning about the eye (gl-scene.js tilt()),
  // with a handheld drift on top; level under reduced motion. Returns whether the pointer's sway is still settling.
  updateTilt(dt, still) {
    const v = this.glView, set = this.settings;
    let crane = 0.5;
    // the pointer's height moves the crane only with Crane follows the notes off; its side
    // moves nothing
    if (!still && Number.isFinite(this.pointerY) && this.cw > 0 && this.ch > 0) {
      const y = Math.max(-1, Math.min(1, (2 * this.pointerY) / this.ch - 1));
      crane = 0.5 - 0.5 * y;                        // 0 with the pointer at the bottom, 1 at the top
    }
    // Crane follows the notes (asked for by the user, over the pointer's height): their mean
    // pitch over the keyboard, held through silence, glided to (craneFollow, Crane smoothing)
    const byNotes = !still && set.craneNotes && this.layout;
    if (byNotes) {
      // over the song's own range while one plays (songCraneRange: its lowest moment on the
      // ground, its highest at Top note height), else over the keyboard; eased so the middle
      // of the range moves the eye most (easeCrane)
      const r = this.craneRange();
      const c = notesCrane(this.soundNotes, this.soundCount, SOUND_STRIDE, r[0], r[1]);
      if (c !== null) this.craneHold = easeCrane(c);
      crane = this.craneHold;
    }
    const lookUp = set.lookUpDeg * DEG, lookDown = set.lookDownDeg * DEG;
    const bend = still ? 0 : -BEND_ROLL * set.bendRoll * this.bend;   // leaning into a pitch bend
    const k = still ? 1 : 1 - Math.exp(-dt / set.swayTau);
    if (byNotes) { this.craneState[0] = v.crane; craneFollow(this.craneState, crane, set.craneTau, dt); v.crane = this.craneState[0]; }
    else { v.crane += (crane - v.crane) * k; this.craneState[1] = 0; }
    v.swayBend += (bend - v.swayBend) * k;
    // the crane: the eye's height and the pitch it asks for, both from the one crane value
    // (its lower half keeps the eye in the seat, Low eye height, and only tilts it)
    const high = Math.max(set.lowEyeM * 1.01, set.treeMax + set.highAboveM);
    const pose = cranePose(still ? 0.5 : v.crane, set.lowEyeM, high, lookUp * set.sway, lookDown * set.sway, this.pose);
    // following the notes: from the seat at the range's bottom to Top note height at its top,
    // among the trees rather than above them; the pointer: the seat over its lower half, then
    // up to High eye height (cranePose)
    v.eye = byNotes ? notesEye(v.crane, set.lowEyeM, set.topNoteM) : pose[0];
    // and the handheld drift on top, slow and smooth (the Handheld setting; none for reduced motion)
    const hand = still ? 0 : set.handheld;
    const t = ((typeof performance !== 'undefined' ? performance.now() : 0) / 1000) * set.handheldSpeed;
    // the roll: the pitch bend and the handheld drift, scaled into what lets the tilted
    // horizon fit on screen (rollLimit)
    const rl = Math.min(MAX_ROLL, rollLimit(v.cw, this.headerBottom() + HORIZON_MARGIN * v.ch, v.ch * (1 - HORIZON_BOTTOM)));
    const extraMax = BEND_ROLL * set.bendRoll + hand * HANDHELD_AMP[1];
    v.roll = rollWithin(0, v.swayBend + hand * HANDHELD_AMP[1] * handheld(t, 1), extraMax, rl);
    v.yaw = hand * HANDHELD_AMP[2] * handheld(t, 2);
    // the pitch from the same crane value, inside what keeps the horizon on screen now
    // (between just below the header and just above the canvas's bottom: pitchRange),
    // leaving room for the handheld drift on top
    const r = this.pitchRange(), drift = hand * HANDHELD_AMP[0];
    const lo = Math.min(r[0] + drift, r[1]), hi = Math.max(r[1] - drift, lo);
    v.swayPitch = cranePitch(still ? 0.5 : v.crane, lo, hi, lookUp * set.sway, lookDown * set.sway);
    // where this window caps Low tilt (level, as the pointer's middle has it): its slider shows it
    const hi0 = pitchCeil(v.hy, v.f, v.cw, v.vx, 0, v.ch * (1 - HORIZON_BOTTOM));
    if (v.cw > 0) setSettingCap('lookUpDeg', set.sway > 0 ? (hi0 - drift) / set.sway / DEG : null);
    v.pitch = Math.min(r[1], Math.max(r[0], v.swayPitch + hand * HANDHELD_AMP[0] * handheld(t, 0)));
    return Math.abs(crane - v.crane) > 1e-4 || Math.abs(this.craneState[1]) > 1e-4 || Math.abs(bend - v.swayBend) > 1e-5;
  }

  // The pitch the view may have now, [most down, most up] in radians: the horizon at least
  // HORIZON_MARGIN of the canvas below the header and HORIZON_BOTTOM of it above the canvas's
  // bottom edge, across the canvas at the current roll (pitchFloor, pitchCeil).
  pitchRange() {
    const v = this.glView, r = this.pitchSpan;
    const lo = pitchFloor(v.hy, v.f, v.cw, v.vx, v.roll, v.yaw, this.headerBottom() + HORIZON_MARGIN * v.ch);
    const hi = pitchCeil(v.hy, v.f, v.cw, v.vx, v.roll, v.ch * (1 - HORIZON_BOTTOM));
    if (lo <= hi) { r[0] = lo; r[1] = hi; } else { r[0] = r[1] = 0.5 * (lo + hi); }
    return r;
  }

  // The header's bottom edge in the canvas's CSS px (0 without one).
  headerBottom() {
    const h = typeof document !== 'undefined' && document.querySelector ? document.querySelector('header') : null;
    if (!h || typeof h.getBoundingClientRect !== 'function') return 0;
    const top = this.canvas && this.canvas.getBoundingClientRect ? this.canvas.getBoundingClientRect().top : 0;
    return Math.max(0, h.getBoundingClientRect().bottom - top);
  }

  // The page hides the scenery (body.scene-hidden): nothing to draw.
  sceneHidden() {
    const b = typeof document !== 'undefined' ? document.body : null;
    return !!(b && b.classList && b.classList.contains('scene-hidden'));
  }

  // One frame of the WebGL scene, at most GL_MAX_FPS a second. The ground always travels
  // away at the road's speed (on the frame clock), so it renders every frame, except under
  // reduced motion, where it renders only when something changed.
  drawGL(now, player) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    if (this.sceneHidden()) { this.glDirty = true; return; }
    const moved = this.measureGL();
    if (this.cw <= 0 || this.ch <= 0) return;
    if (!moved && t0 - this.glLast * 1000 < 1000 / GL_MAX_FPS - 2) return;  // the last frame still stands
    const sc = this.scene, v = this.glView;
    const song = this.advance(now, player);
    const still = !!(this.reducedMotion && this.reducedMotion.matches);
    const t = t0 / 1000;
    const dt = this.glLast ? Math.min(0.1, t - this.glLast) : 0;
    this.travelOn(now, dt, still, player);
    this.noteLevel = 0;
    this.soundCount = 0;
    this.peaksDrawn = this.layout ? this.eachNote(now, this.peakGL) : 0;
    const ring = this.background && this.background.ring;
    // the grid points under the road's band (in fixed world lengths): each history row keeps their mean
    const P = ring ? ring.points : 0, bk0 = Math.max(0, Math.floor((v.roadX0 - v.gridX0) * v.gridPerX)), bk1 = Math.min(P - 1, Math.ceil((v.roadX0 + v.roadW - v.gridX0) * v.gridPerX));
    const ridges = ring ? sc.uploadRidges(ring, this.dist, bk0, bk1) : false;
    this.rideLand(ring, dt, still);
    this.snowfall(ring, dt);
    const tilting = this.updateTilt(dt, still);   // (first: the runners lay the ribbons where the crane has the sleigh now)
    const spectrum = this.updateSpectrum(now, dt);
    this.updateAurora(ring, dt, still, t);
    this.plantTrees(t, ring, still);
    // (under reduced motion the notes only move when the audio clock does)
    if (still && !(moved || this.glDirty || ridges || spectrum || tilting || now !== this.drawnNow)) {
      this.glStats.skipped++;
      return;
    }
    this.glDirty = false;
    v.still = still;
    const set = this.settings;
    v.snow = this.snowOn();
    v.psiH = (set.psiM / EYE_M) * set.terrain;
    // the history is emitted behind where the trees are planted, so the land under a tree
    // is final before the tree stands on it
    v.emitZ = -(set.treesBehindM + EMIT_BEHIND_M) / EYE_M;
    v.treeMin = set.treeMinM / EYE_M;
    v.treeMax = Math.max(set.treeMinM, set.treeMax) / EYE_M;
    v.treeVariety = set.treeVariety;
    v.sheen = set.sheen;
    // the eye in the world's view frame (for the sheen): the view turns about it, so the origin
    v.eyeW[0] = 0; v.eyeW[1] = 0; v.eyeW[2] = 0;
    // no farther than the fog swallows them (fogAt reaches 0.995 there): past it they would only cost
    // the forest goes no farther than the land is final (beyond, the land eases flat and a
    // tree would float): landFinalZ, out to Terrain distance
    v.treeDist = Math.min(set.treeDistM / EYE_M, (0.6 * EYE_M + 5.3 * set.fogM) / EYE_M, landFinalZ(-(set.treesBehindM + EMIT_BEHIND_M) / EYE_M, set.terrainM / EYE_M));
    v.treeFade = set.treeFadeM / EYE_M;   // seen through near the eye (true lengths)
    v.mountAngle = Math.atan(set.mountainM / 2500);   // the range's peaks, seen from 2.5 km
    const lk = v.look;
    lk[0] = set.bandFlat; lk[1] = 0;
    lk[2] = set.mountains; lk[3] = set.detail; lk[4] = EYE_M / set.fogM; lk[5] = EYE_M / v.eye; lk[6] = set.terrainM / EYE_M;
    moonDirection(set.moonHeight, set.moonSide, v.light);
    v.auroraDir = set.auroraDirDeg * DEG; v.auroraWidth = set.auroraWidthDeg * DEG;   // the northern lights' arc
    v.specGain = set.spectrum;
    v.treesOn = set.trees;
    v.sleighOn = set.sleigh;
    v.runnerSpacing = set.runnerSpacingM / EYE_M;
    v.runnerLift = runnerLevel(0, v.eye, set.lowEyeM);   // the sleigh flies with the eye, its runners the seated eye's height under it
    v.wire = !!set.wire;
    v.snowTime = t;
    v.audioNow = now;
    if (this.debug && this.debug.freeze && this.frozenLast) this.flyEpoch += t - this.frozenLast;   // Freeze time: the snow's clock stands too
    this.frozenLast = t;
    v.flyNow = t - this.flyEpoch;
    v.snowTime = v.flyNow;
    v.snowSpeed = (this.debug && this.debug.freeze) || still ? 0 : this.speedNow || 0;   // the flakes recede at the travel's speed
    if (this.glLast) this.glLastFps += (1 / Math.max(1e-3, t - this.glLast) - this.glLastFps) * 0.1;   // frames drawn a second (smoothed)
    this.glLast = t;
    sc.render(v, t, dt);
    this.drawnNow = now;
    const ms = performance.now() - t0, st = this.glStats;
    st.draws++;
    st.cpuMs = ms;
    st.cpuSum += ms;
    if (ms > st.cpuMax) st.cpuMax = ms;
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
    this.fz[j] = anywhere ? Math.random() * zFar - 0.3 : -0.45 * Math.random();   // new ones under the keys (out of sight)
    this.fh[j] = 0.1 + Math.random() * 1.1;
    this.fr[j] = 0.8 + Math.random() * 1.6;
    this.fa[j] = 0.35 + Math.random() * 0.5;
    this.fvz[j] = 0.97 + Math.random() * 0.06; // how they recede with the ground (a little wind apart)
    this.fvh[j] = 0.04 + Math.random() * 0.08; // road heights per second, downwards
  }

  // Flakes hang in the air over the road: they recede with the ground and fall on frame
  // time; new ones come in from behind the keys.
  drawSnow() {
    const t = typeof performance !== 'undefined' ? performance.now() : 0;
    const dt = this.snowLast ? Math.min((t - this.snowLast) / 1000, 0.05) : 0;
    this.snowLast = t;
    const g = this.g, cw = this.cw, hy = this.hy, vx = this.vx, ny = this.ny, half = this.pw / 2;
    const sprite = this.flakeSprite;
    // hanging in the air as the ground travels: they recede with it, falling on the clock;
    // as many as the Leak drain says (half the pool calm, all of it in a storm)
    const step = this.groundStep, zFar = (1 / FAR_SCALE - 1) * 1.6, n = Math.round(FLAKES * (0.5 + 0.5 * (this.glView.storm || 0)));
    for (let j = 0; j < n; ++j) {
      this.fz[j] += this.fvz[j] * step;
      this.fh[j] -= this.fvh[j] * dt;
      if (this.fz[j] > zFar) { this.spawnFlake(j, false); continue; }   // gone into the distance: a new one behind us
      const s = 1 / (1 + this.fz[j]);
      const x = vx + this.fu[j] * half * s;
      const y = depthY(s, hy, ny) - this.fh[j] * (ny - hy) * s;
      if (this.fh[j] < 0) { this.spawnFlake(j, false); continue; }   // landed: a new one behind us
      if (y > ny + 6) continue;   // still under the keys
      if (x < -8 || x > cw + 8 || y < hy) continue;
      g.globalAlpha = this.fa[j] * Math.min(1, s / FAR_SCALE);
      const r = this.fr[j] * s * 2;  // the sprite's soft edge: about the old disc's size
      g.drawImage(sprite, x - r, y - r, 2 * r, 2 * r);
    }
    g.globalAlpha = 1;
  }
}
