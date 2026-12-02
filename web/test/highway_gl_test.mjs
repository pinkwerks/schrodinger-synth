// The WebGL background's pure mappings (gl-scene.js, highway.js noteRect): its camera
// against the 2D road and scenery, note footprints and timing, the lane lookup, the
// spectrum's pitch reduction and ring, the ridge ring's rows and the wake's decay.
// No browser and no GL: the shaders run these same formulas.
//
//   node web/test/highway_gl_test.mjs
import {
  projectPoint, worldX, meshRowZ, ridgeRow, specPos, specAdvance, nearFade, NEAR_FADE_IN, midiFreq,
  noteBinEdges, noteLevels, laneTable, SPEC_RATE, SPEC_ROWS, LANE_W,
  tiltPoint, levelOf, treeHeight, packetSites, backgroundTree, mirrorX, BG_WIDTH, BG_DENSITY, SIGNAL_DENSITY, TREES, TREE_POOL, treeClear, TREE_GAP, TREE_NEAR, hash01, TREE_MIN_M, DistanceLog, tempoAt, roadSpeed, BASE_SPEED, REFERENCE_QPM, envLevel, releaseTime, envPeak, ENV_DEFAULT, treeLean, LEAN_MAX, nearestZ, skyRay, pitchFloor, pitchCeil, cranePose, cranePitch, treeShow, TREE_FADE_FROM, paintAt, PAINT_Z0, strongestPartials, RIBBON_FLOOR, landFinalZ, bandRow, SEAT_FOOT, LAND_FINAL, HILL_W, AURORA_N, auroraTarget, auroraFollow, auroraSpectrum, auroraSpecFollow, auroraDrift, AURORA_PERIODS, auroraColour, auroraWeight, notesCrane, songCraneRange, easeCrane, notesEye, MIN_CRANE_SPAN, CRANE_PERCENTILE, craneFollow, rollLimit, rollWithin, toView, GLScene, SCROLL_PERIOD, DRIFT_W, SNOW_TRAVEL, SNOW_CLOCK, moonShare, levelPartials, paintTracks, TRACK_SLOTS, TRACKS, scanWeights, wanderStart, wanderStep, runnerHeights, runnerLevel, runnerBase, RUNNER_CLEAR, RUNNER_Z, GOLDEN_ANGLE, TRAIL_SLOTS, TRAIL_ROWS, ROWS_PER_Z, SWITCHES as GL_SWITCHES, DEBUG_VIEWS, SPEC_W, DrainMeter, snowCount, flakeAt, flakeFall, snowDown, SNOW_FALL, SNOW_TILE, SNOW_FULL, DRAIN_FULL, DRAIN_GAP, SNOW_FLURRY, FLAKES, GRID, gridX, gridZ, gridRow, cellX, cellZ, handheld, HANDHELD_AMP,
} from '../gl-scene.js';
import {
  NoteHighway, NoteLog, LIVE, TRAVEL, approachDepth as depthAt, recedeSpan, depthTime, depthScale, depthX, depthY, noteRect, songNotes,
} from '../highway.js';
import { ridgeDepth, ridgeScale, groundX, groundY, SNAP_RATE, FLOW, RING, flowAt, packetStats, RidgeRing, distanceRidges, RIDGE_STEP } from '../landscape.js';
import { SNAP, SNAP_HEADER, SNAP_FLOATS } from '../qs-api.js';
import { keyLayout } from '../keyboard.js';
import { defaultSettings, clampSettings, loadSettings, saveSettings, SETTINGS_KEY, ADVANCED, RANGES, SWITCHES as SCENE_SWITCHES, SECTIONS, sectionOpen, encodeScene, decodeScene, LINK_NAMES } from '../scene-settings.js';
import { DEFAULTS as PARAM_DEFAULTS } from '../params.js';
import { TREE_MODELS, triangleEdges } from '../tree-models.js';
import { SLEIGH, SLEIGH_PART, SLEIGH_GAUGE, SLEIGH_TAIL, SLEIGH_LENGTH } from '../sleigh-model.js';
import { readFileSync } from 'node:fs';

let failures = 0, passes = 0;
const check = (c, what) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${what}`); if (c) passes++; else failures++; };
const approachDepth = (dt) => depthAt(dt, 0);  // depth dt seconds from the keys
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));

// a viewport and a piano as the page has them
const CW = 1853, CH = 1025, HY = CH * 0.03, VX = CW / 2, PX = 16, PW = 1820, NY = 836;
const F = NY - HY;
const L = keyLayout(36, 96);
const P = new Float64Array(2);

console.log('-- camera: the GL projection is the 2D road and scenery perspective');
{
  let worst = 0;
  for (const dt of [0, 0.01, 0.5, 1.7, 3.5, 5]) {
    const s = depthScale(dt);
    for (const xNear of [0, PX, VX, PX + PW, CW]) {
      projectPoint(worldX(xNear, VX, F), -1, 1 + approachDepth(dt), VX, HY, F, P);
      worst = Math.max(worst, Math.abs(P[0] - depthX(xNear, s, VX)), Math.abs(P[1] - depthY(s, HY, NY)));
    }
  }
  check(worst < 1e-9, `ground points dt s from the keys land where the 2D road puts them (worst ${worst.toExponential(2)} px)`);
  // heights: h px above the ground at the near edge is h / f world units
  let hw = 0;
  for (const dt of [0, 1, 3]) {
    const s = depthScale(dt), h = 37;
    projectPoint(0, -1 + h / F, 1 + approachDepth(dt), VX, HY, F, P);
    hw = Math.max(hw, Math.abs(P[1] - (depthY(s, HY, NY) - h * s)));
  }
  check(hw < 1e-9, `a height of h px at the near edge shrinks as the 2D peaks do (worst ${hw.toExponential(2)} px)`);
  // the scenery's ridges: age a snapshots at Z = 1 + ridgeDepth(a), the same perspective
  let rw = 0;
  for (const a of [0, 1, 37, RING - 1]) {
    const s = ridgeScale(a);
    projectPoint(worldX(300, VX, F), -1, 1 + ridgeDepth(a), VX, HY, F, P);
    rw = Math.max(rw, Math.abs(P[0] - groundX(300, s, VX)), Math.abs(P[1] - groundY(s, HY, NY)));
  }
  check(rw < 1e-9, `Landscape's ridges project where its 2D picture draws them (worst ${rw.toExponential(2)} px)`);
  check(near(approachDepth(1), FLOW), `notes and ridges move at one speed: ${approachDepth(1)} and ${FLOW} depth per second`);
  check(projectPoint(123, -1, 1e9, VX, HY, F, P) && near(P[0], VX, 1e-6) && near(P[1], HY, 1e-6), 'lanes (constant X) meet at the vanishing point on the horizon');
}

console.log('\n-- mesh rows: uniform in 1 / Z, so evenly spaced on screen');
{
  const rows = 180, zMin = 0.6, zFar = 200;
  check(near(meshRowZ(0, rows, zMin, zFar), zMin) && near(meshRowZ(rows - 1, rows, zMin, zFar), zFar), 'the first row is at zMin, the last at zFar');
  const ys = [];
  for (let r = 0; r < rows; ++r) ys.push(projectPoint(0, -1, meshRowZ(r, rows, zMin, zFar), VX, HY, F, new Float64Array(2))[1]);
  const steps = ys.slice(1).map((y, i) => ys[i] - y);
  check(steps.every((d) => near(d, steps[0], 1e-6)), `every row ${steps[0].toFixed(3)} px above the last`);
}

console.log('\n-- note footprints: lanes and timing as the 2D peaks');
{
  const R = new Float64Array(4);
  noteRect(L, 60, 0, 1, TRAVEL, R);
  const i = 60 - 36, w = L.width[i];
  check(near(R[0], L.left[i] + 0.1 * w) && near(R[1], L.left[i] + 0.9 * w), 'a white key\'s note spans its lane inset by a tenth either side, as drawPeak');
  noteRect(L, 61, 0, 1, TRAVEL, R);
  check(near(R[0], L.left[25] + 0.06 * L.width[25]) && near(R[1], L.left[25] + 0.94 * L.width[25]), 'a black key\'s note is inset by 6 %');
  check(R[2] === 1 && near(R[3], 1 + approachDepth(1)), 'sounding: its near end at Z 1 (the piano\'s top), its far end 1 s up the road');
  // on screen: the footprint's near-left corner is the 2D peak's
  let worst = 0;
  for (const [dtNear, dtFar] of [[0, 0.4], [0.7, 1.9], [2.5, 3.4]]) {
    noteRect(L, 72, dtNear, dtFar, TRAVEL, R);
    const sN = depthScale(dtNear), sF = depthScale(dtFar), xn = PX + R[0] * PW;
    projectPoint(worldX(xn, VX, F), -1, R[2], VX, HY, F, P);
    worst = Math.max(worst, Math.abs(P[0] - depthX(xn, sN, VX)), Math.abs(P[1] - depthY(sN, HY, NY)));
    projectPoint(worldX(xn, VX, F), -1, R[3], VX, HY, F, P);
    worst = Math.max(worst, Math.abs(P[0] - depthX(xn, sF, VX)), Math.abs(P[1] - depthY(sF, HY, NY)));
  }
  check(worst < 1e-9, `its corners project onto the 2D peak's (worst ${worst.toExponential(2)} px)`);
  noteRect(L, 64, 1, 1.01, TRAVEL, R);
  check(near(R[3] - R[2], approachDepth(0.06)), 'a very short note is drawn 0.06 s long, as the 2D peak');
  noteRect(L, 30, 0, 1, TRAVEL, R);
  const lowOut = R[1] < 0 && R[0] > -0.1;
  noteRect(L, 100, 0, 1, TRAVEL, R);
  check(lowOut && R[0] > 1 && R[1] < 1.1, 'notes beyond the keys sit just outside the road');
  // a note sounding from 10 to 10.5 s: it grows from its key, then recedes at 1.5 depth per second
  const S = new Float64Array(2);
  let ok = true;
  for (const now of [10, 10.25, 10.5, 11, 13]) {
    const sounding = recedeSpan(10, 10.5, now, S);
    noteRect(L, 67, S[0], S[1], TRAVEL, R);
    ok &&= sounding === now < 10.5 && near(R[2], now < 10.5 ? 1 : 1 + 1.5 * (now - 10.5)) && near(R[3], 1 + 1.5 * Math.max(now - 10, 0.06));
  }
  check(ok, 'a note grows from its key while it sounds and then recedes up the road at 1.5 depth per second, its length its duration');
}

console.log('\n-- the notes on the road, as both renderers see them: everything recedes');
// a stand-in for the highway's state: eachNote and songPeaks are what the 2D and GL frames share
function standIn(horizon = TRAVEL) {
  return {
    log: new NoteLog(), travel: TRAVEL, win: new Int32Array(2), span: new Float64Array(2), recede: new Float64Array(2),
    semis: 0, prevSemis: 0, shiftFrom: -Infinity, lastNow: 0, ghostLive: false,
    ghost: NoteHighway.songSlot(), ghostPrev: NoteHighway.songSlot(), horizon: () => horizon,
    songPeaks: NoteHighway.prototype.songPeaks, advance: NoteHighway.prototype.advance,
  };
}
{
  const song = { duration: 8, events: [] };
  for (let k = 0; k < 16; ++k) {
    song.events.push({ type: 'noteOn', time: 0.5 * k, note: 60 + (k % 5), velocity: 0.5 + 0.03 * k });
    song.events.push({ type: 'noteOff', time: 0.5 * k + 0.4, note: 60 + (k % 5) });
  }
  const me = standIn();
  const player = { playing: true, song, t0: 100, loop: false, pass: 0, passLength: () => 8.5 };
  me.log.on(48, 101, LIVE);
  me.log.off(48, 101.5, LIVE);
  const seenAt = (now) => {
    const seen = [];
    NoteHighway.prototype.advance.call(me, now, player);
    NoteHighway.prototype.eachNote.call(me, now, (pitch, dtNear, dtFar, sounding, vel) => { seen.push({ pitch, dtNear, dtFar, sounding, vel }); return true; });
    return seen;
  };
  const before = seenAt(99.9);
  check(before.length === 0, 'before the song starts none of its notes is on the road');
  const now = 104.2;
  const seen = seenAt(now);
  const sn = songNotes(song);
  let shown = 0;
  for (let i = 0; i < sn.count; ++i) if (100 + sn.start[i] <= now && now - (100 + sn.end[i]) < TRAVEL) shown++;
  const liveOne = seen.find((x) => x.pitch === 48);
  check(seen.length === shown + 1, `every song note that has sounded and is still on the road (${shown}) and the live note are visited, none still to come`);
  check(seen.every((x) => x.dtNear >= 0 && x.dtFar >= x.dtNear && x.dtNear < TRAVEL), 'every note is between the keys and the far end, receding');
  check(liveOne && near(liveOne.dtNear, 2.7) && near(liveOne.dtFar, 3.2) && !liveOne.sounding && liveOne.vel === 0.8,
    'a released live note: near end 2.7 s up the road, far end 3.2 s, at the live velocity');
  const sounding = seen.filter((x) => x.sounding);
  check(sounding.length === 1 && sounding[0].pitch === 63 && near(sounding[0].dtNear, 0) && near(sounding[0].dtFar, 0.2) && near(sounding[0].vel, 0.5 + 0.03 * 8, 1e-6),
    'the song note sounding at 4.2 s is at its key, 0.2 s long so far, with its own velocity');
  check(!seen.some((x) => x.pitch === 60 && near(x.dtFar, 4.2)), 'the first note (0 to 0.4 s) has gone past the far end');
  // Stop: what was played stays out on the road, cut where it stopped, then goes
  player.playing = false;
  const after = seenAt(104.6);
  check(after.length > 0 && after.every((x) => x.dtNear >= 0) && !after.some((x) => x.sounding), 'after Stop the notes played stay on the road and recede, none sounding');
  check(seenAt(104.6 + TRAVEL + 0.1).filter((x) => x.pitch !== 48).length === 0 && me.ghost.notes === null, 'and once they have gone past the far end the song is forgotten');
}

console.log('\n-- the lane lookup: the piano\'s keys, black over white');
{
  const out = new Uint8Array(LANE_W * 4);
  const { whites, c0 } = laneTable(L, LANE_W, out);
  check(whites === 36 && c0 === 0, `36 white keys, the first a C (${whites}, ${c0})`);
  const at = (u) => out[4 * Math.min(LANE_W - 1, Math.floor(u * LANE_W))];
  let ok = true, bad = '';
  for (let i = 0; i <= L.hi - L.lo; ++i) {
    const c = L.left[i] + L.width[i] / 2;
    const n = L.lo + i;
    // a white key's centre is never under a black key in this layout
    if (at(c) !== n) { ok = false; bad = `${n} at ${c}`; }
  }
  check(ok, `every key's centre reads back as that key ${bad}`);
  const e = L.left[1] + L.width[1] + 0.002;  // just right of C#2: D2
  check(at(e) === 38 && out[4 * Math.floor(e * LANE_W) + 1] === 0 && out[4 * Math.floor((L.left[1] + 0.001) * LANE_W) + 1] === 255,
    'just right of a black key is the white key, and black keys are flagged');
}

console.log('\n-- the spectrum: a level per pitch');
{
  const SR = 48000, FFT = 8192, binHz = SR / FFT;
  const edges = noteBinEdges(SR, FFT);
  let mono = true;
  for (let n = 0; n < 128; ++n) mono &&= edges[n] < edges[n + 1];
  check(mono && edges[69] < 440 / binHz && 440 / binHz < edges[70], 'pitch ranges are ordered and A4 (440 Hz) falls in pitch 69');
  check(near(midiFreq(69), 440) && near(midiFreq(81), 880), 'midiFreq: A4 440 Hz, A5 880 Hz');
  const bins = new Uint8Array(FFT / 2);
  const put = (hz, v) => { const b = Math.round(hz / binHz); bins[b] = Math.max(bins[b], v); };
  put(440, 240); put(880, 200); put(midiFreq(36), 230);
  const lv = noteLevels(bins, bins.length, edges, new Uint8Array(128));
  check(lv[69] === 240 && lv[81] === 200 && lv[68] === 0 && lv[70] === 0, `a partial lights its own pitch only (68 ${lv[68]}, 69 ${lv[69]}, 70 ${lv[70]}, 81 ${lv[81]})`);
  check(lv[36] > 100 && (edges[37] - edges[36]) < 1, `C2, narrower than a bin, reads the spectrum interpolated at its pitch (${lv[36]})`);
}

console.log('\n-- the spectrum ring: rows on the clock, flowing away');
{
  const out = new Float64Array(2);
  specAdvance(-Infinity, 10, SPEC_RATE, SPEC_ROWS, out);
  check(out[0] === 600 && out[1] === 600, 'the first frame writes the newest row only');
  specAdvance(600, 10 + 2.5 / 60, SPEC_RATE, SPEC_ROWS, out);
  check(out[0] === 601 && out[1] === 602, 'a frame 2.5 rows later writes the rows the clock passed');
  specAdvance(602, 10 + 2.5 / 60, SPEC_RATE, SPEC_ROWS, out);
  check(out[0] > out[1], 'the same row again writes nothing');
  specAdvance(602, 100, SPEC_RATE, SPEC_ROWS, out);
  check(out[1] - out[0] + 1 === SPEC_ROWS, 'after a long gap the whole ring once, no more');
  specAdvance(6000, 3, SPEC_RATE, SPEC_ROWS, out);
  check(out[0] === 180 && out[1] === 180, 'a clock that went back (a new AudioContext) starts again');
  // sampling: the newest position lies between the two newest rows written, and a row of
  // age a s is a * rate rows back
  let ok = true;
  for (const now of [0.01, 3.3, 77.777, 1234.5678]) {
    const pos = specPos(now, 0), idx = Math.floor(now * SPEC_RATE) % SPEC_ROWS;
    const upper = Math.floor(pos + 0.5) % SPEC_ROWS;   // the later texel bilinear filtering reads
    ok &&= upper === idx;
    const back = (specPos(now, 0) - specPos(now, 1) + SPEC_ROWS) % SPEC_ROWS;
    ok &&= near(back, SPEC_RATE, 1e-6);
  }
  check(ok, 'the shader reads the newest row written, never one still to come, and 1 s back is 60 rows back');
  check(SPEC_ROWS / SPEC_RATE > TRAVEL + 0.5, `the ring holds ${(SPEC_ROWS / SPEC_RATE).toFixed(2)} s, more than the road's ${TRAVEL} s`);
  // depth of a row: emitted age s ago it is at Z = 1 + age * road speed, as a released live note
  check(near(1 + approachDepth(2), 1 + 2 * approachDepth(1)), 'rows flow away at the road\'s speed');
}

console.log('\n-- the ridge ring as a texture');
{
  const spz = SNAP_RATE / FLOW, rows = RING;
  check(ridgeRow(1, 17, 320, rows, spz) === 17 && ridgeRow(0.7, 17, 320, rows, spz) === 17, 'Z 1 and nearer read the newest row');
  check(near(ridgeRow(1 + ridgeDepth(5), 17, 320, rows, spz), 12), 'the ridge 5 snapshots old is 5 rows back');
  check(near(ridgeRow(1 + ridgeDepth(30), 17, 320, rows, spz), 307), 'and wraps around the ring');
  check(near(ridgeRow(1 + ridgeDepth(200), 17, 40, rows, spz), (17 - 39 + rows) % rows), 'beyond the rows filled it holds the oldest (never crosses the seam)');
}

console.log('\n-- a note is kept while it can still sound');
{
  const me = standIn(TRAVEL * 1.3);
  me.log.on(60, 10, LIVE);
  me.log.off(60, 10.5, LIVE);
  const seen = (now) => NoteHighway.prototype.eachNote.call(me, now, () => true);
  check(seen(10.5 + TRAVEL + 0.5) === 1 && seen(10.5 + TRAVEL * 1.3 + 0.01) === 0, 'a released note is kept past TRAVEL, up to the notes\' horizon (its release)');
}

console.log('\n-- the camera: a pinhole at the eye, turning about itself');
{
  // a rotation about the eye: every point keeps its distance from it, and the turn undone by
  // the sky's ray (skyRay) gives back the direction the point is in
  let worstLen = 0, worstDir = 0;
  const f = 768, vx = 640, hy = 240;
  for (const pitch of [-0.5, 0, 0.07, 0.5]) for (const roll of [-0.3, 0, 0.3]) for (const yaw of [-0.03, 0, 0.03]) for (const q of [[-2, -1, 3], [0.3, 0.4, 0.8], [1.1, -1, 40], [3, 2, 9]]) {
    const p = tiltPoint(q, pitch, roll, yaw);
    worstLen = Math.max(worstLen, Math.abs(Math.hypot(...p) - Math.hypot(...q)));
    if (p[2] > 0) {
      const d = skyRay(vx + (f * p[0]) / p[2], hy - (f * p[1]) / p[2], { vx, hy, f, pitch, roll, yaw }), n = Math.hypot(...q);
      worstDir = Math.max(worstDir, Math.abs(d[0] - q[0] / n), Math.abs(d[1] - q[1] / n), Math.abs(d[2] - q[2] / n));
    }
  }
  check(worstLen < 1e-12 && worstDir < 1e-9, `the view turns about the eye: distances kept (worst ${worstLen.toExponential(1)}), and a point projects (x = vx + f X / Z after the turn) where the sky's ray for that pixel points at it (worst ${worstDir.toExponential(1)})`);
  const pt = tiltPoint([0, -1, 2], 0, 0, 0);
  check(pt[0] === 0 && pt[1] === -1 && pt[2] === 2, 'level, a point stays where it is: a plain pinhole, x = vx + f X / Z, y = hy - f Y / Z');
  const far = tiltPoint([0, -1, 200], 0.12, 0);
  check(far[1] < -20, 'a positive pitch lowers what is ahead (the view looks up)');
  const r = tiltPoint([1, 0, 1e6], 0, 0.14);
  check(near(Math.atan2(r[1], r[0]), 0.14, 1e-5) && near(Math.atan2(tiltPoint([1, 0, 1], 0, 0.14)[1], tiltPoint([1, 0, 1], 0, 0.14)[0]), 0.14, 1e-5), 'the roll is the same angle near and far: a rigid turn about the line of sight');
}

console.log('\n-- the forest: where the trees grow and how tall');
{
  check(levelOf(0) === 0 && levelOf(10 ** (-54 / 20)) === 0 && near(levelOf(10 ** (-12 / 20)), 1) && near(levelOf(10 ** (-33 / 20)), 0.5), 'level: -54 dBFS 0, -33 dBFS 0.5, -12 dBFS 1');
  check(near(treeHeight(0, 0.5, 2, 15), 2) && near(treeHeight(1, 0.5, 2, 15), 15) && treeHeight(1, 0, 2, 15) < treeHeight(1, 1, 2, 15) && TREE_MIN_M === 2 && defaultSettings().treeMax === 15,
    'quiet plants 2 m saplings, loud the tallest pines (15 m by default), with some variation');
  let hashOk = true;
  for (let i = 0; i < 1000; ++i) { const h = hash01(i); hashOk &&= h >= 0 && h < 1 && h === hash01(i); }
  check(hashOk, 'hash01 is repeatable and in 0..1');
  // the signal's forest follows the packet: a Gaussian at <x> with sigma_x, off the band
  const P = 128, x0 = -20, perX = 4, X = new Float64Array(3), K = new Int32Array(3);
  const bandL = -0.5, bandR = 1;
  const draw = (meanK, sigmaK) => {
    let sum = 0, sq = 0, n = 0, inBand = 0, nearest = Infinity;
    for (let seq = 0; seq < 2000; ++seq) {
      const m = packetSites(meanK, sigmaK, P, x0, perX, bandL, bandR, 2, (j) => hash01(seq * 8 + j), X, K);
      for (let j = 0; j < m; ++j) { const k = (X[j] - x0) * perX; sum += k; sq += k * k; n++; if (X[j] > bandL && X[j] < bandR) inBand++; nearest = Math.min(nearest, Math.abs(X[j] - 0.25)); }
    }
    const mean = sum / n;
    return { mean, sd: Math.sqrt(sq / n - mean * mean), inBand, nearest };
  };
  const a1 = draw(20, 6), a2 = draw(115, 4);
  check(Math.abs(a1.mean - 20) < 0.6 && Math.abs(a1.sd - 6) < 0.6 && Math.abs(a2.mean - 115) < 0.6,
    `trees are planted around the packet's <x> with its spread (mean ${a1.mean.toFixed(1)}, sd ${a1.sd.toFixed(1)} for 20 and 6)`);
  const a3 = draw(81, 3);
  check(a1.inBand === 0 && a3.inBand === 0 && a3.nearest >= 0.75 + 1.4 - 1e-9, `none in the notes' band or its clearing: a packet under it plants beyond (nearest ${a3.nearest.toFixed(2)} from the centre)`);
  check(near(mirrorX(1.3, 0.5), -0.3) && near(mirrorX(mirrorX(2, 0.4), 0.4), 2), 'each has a twin mirrored across the road\'s centre');
  // the background field: off the band, out to BG_WIDTH, thin by the road, in groves
  const B = new Float64Array(3), bins = new Float64Array(12);
  let bgOk = true, kept = 0;
  for (let i = 0; i < 20000; ++i) {
    const d = i * 0.12, k = backgroundTree(i, d, bandL, bandR, B), B2 = new Float64Array(3);
    bgOk &&= (B[0] < bandL || B[0] > bandR) && B[1] >= 0 && B[1] <= 1 && B[2] >= 0 && B[2] < 1 && backgroundTree(i, d, bandL, bandR, B2) === k && B2[0] === B[0];
    if (k) { kept++; bins[Math.min(11, Math.floor((B[0] < bandL ? bandL - B[0] : B[0] - bandR) - 2.2))]++; }
  }
  check(bgOk, 'background trees: off the band, levels and variations in 0..1, the same tree for the same index and distance');
  check(bins[0] < 0.5 * bins[4] && bins[10] > 0.5 * bins[4] && kept > 2000, `a field: thin by the road and filling in further out (${Array.from(bins.slice(0, 12), (x) => x | 0).join(' ')} per unit from the band)`);
  const farthest = ADVANCED.treeDistM[2] / 1.8;
  check(TREES >= (2 * SIGNAL_DENSITY + 4 * BG_DENSITY * 0.45) * (farthest + 8), `the pool (${TREES}) holds every tree the thickest forest (Tree density 2, Background trees 2, about 45% of background candidates kept) plants out to the farthest Tree distance (${ADVANCED.treeDistM[2]} m), planted 8 behind`);
  // trees keep apart
  const nr = new Float64Array(3 * 4); nr.set([0, 0, 4, 10, 10, 2]);
  check(!treeClear(0.5, 0.5, 4, nr, 4) && treeClear(1.7, 0, 4, nr, 4) && !treeClear(10.5, 10, 2, nr, 4) && treeClear(10, 11.2, 2, nr, 4) && TREE_NEAR >= 32,
    `a new pine stands at least ${TREE_GAP} times the mean of its and its neighbour's heights from the last trees planted`);
}

console.log('\n-- the forest\'s models');
{
  let ok = TREE_MODELS.length >= 8 && TREE_MODELS.length <= 12;
  for (const m of TREE_MODELS) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 1; i < m.data.length; i += 7) { lo = Math.min(lo, m.data[i]); hi = Math.max(hi, m.data[i]); }
    ok &&= near(lo, 0, 1e-6) && near(hi, 1, 1e-6) && m.verts % 3 === 0 && m.verts / 3 <= 200 && triangleEdges(m.verts).length === m.verts * 2;
  }
  check(ok && TREE_POOL * TREE_MODELS.length >= TREES * 1.5,
    `${TREE_MODELS.length} conifers (${TREE_MODELS.map((m) => `${m.name} ${m.verts / 3}`).join(', ')} triangles), each 1 tall on its base, each with its wireframe; a pool of ${TREE_POOL} each`);
}

console.log('\n-- the packet: <x>, sigma_x, <p>');
{
  const n = 400, xMin = -10, xMax = 10, dx = (xMax - xMin) / (n - 1);
  const snap = new Float32Array(SNAP_HEADER + 4 * n), re = SNAP_HEADER, im = re + n, pr = im + n;
  const fill = (x0, s, k, amp = 1) => { for (let i = 0; i < n; ++i) { const x = xMin + i * dx, a = amp * Math.exp(-((x - x0) ** 2) / (4 * s * s)); snap[re + i] = a * Math.cos(k * x); snap[im + i] = a * Math.sin(k * x); snap[pr + i] = a * a; } };
  const out = new Float64Array(4);
  fill(2.5, 0.8, 1.7);
  check(packetStats(snap, re, im, pr, n, xMin, xMax, out) && Math.abs(out[0] - 2.5) < 1e-3 && Math.abs(out[1] - 0.8) < 0.01 && Math.abs(out[2] - 1.7) < 0.01,
    `a Gaussian packet at 2.5, width 0.8, momentum 1.7: <x> ${out[0].toFixed(3)}, sigma_x ${out[1].toFixed(3)}, <p> ${out[2].toFixed(3)}`);
  fill(-4, 1.5, -2.2, 0.01);
  packetStats(snap, re, im, pr, n, xMin, xMax, out);
  check(Math.abs(out[0] + 4) < 1e-3 && Math.abs(out[1] - 1.5) < 0.01 && Math.abs(out[2] + 2.2) < 0.01, 'unnormalised, moving left: the same answers');
  fill(0, 1, 0, 0);
  check(!packetStats(snap, re, im, pr, n, xMin, xMax, out) && out[0] === 0 && out[2] === 0, 'no probability: none');
  // the ring maps them to grid points as it maps x
  const N = 256, full = new Float32Array(SNAP_FLOATS);
  full[SNAP.n] = N; full[SNAP.xMin] = -10; full[SNAP.xMax] = 10; full[SNAP.vDisplayMax] = 1;
  const r2 = SNAP_HEADER, i2 = r2 + N, p2 = i2 + N, ddx = 20 / (N - 1);
  for (let i = 0; i < N; ++i) { const x = -10 + i * ddx, a = Math.exp(-((x - 5) ** 2) / 2); full[r2 + i] = a; full[i2 + i] = 0; full[p2 + i] = a * a; }
  const ring = new RidgeRing(8, 128);
  ring.push(full);
  check(ring.packetOk && Math.abs(ring.meanK - (15 / 20) * 128 + 0.5) < 0.6 && Math.abs(ring.sigmaK - (Math.SQRT1_2 / 20) * 128) < 0.3,
    `the ridge ring keeps them in grid points (<x> at ${ring.meanK.toFixed(1)}, sigma ${ring.sigmaK.toFixed(2)})`);
}

console.log('\n-- scene settings: stored, clamped, defaulted');
{
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const d = defaultSettings();
  check(d.sway === 1 && d.terrain === 1 && d.trees && d.snow && d.trails, 'defaults: everything at 1 and on');
  check(d.spectrum === 0 && !('vSurface' in d) && !('phaseTint' in d), 'and plain snow: no paint on the road (the light ribbons carry the energy levels), no V surface, no phase colour');
  check(JSON.stringify(loadSettings(storage)) === JSON.stringify(d) && JSON.stringify(loadSettings(null)) === JSON.stringify(d), 'nothing stored (or no storage): the defaults');
  const c = clampSettings({ sway: 5, terrain: -1, spectrum: '0.5', trees: false, snow: 'no', extra: 1 });
  check(c.sway === 2 && c.terrain === 0 && c.spectrum === 0.5 && c.trees === false && c.snow === true && !('extra' in c), 'out of range numbers are clamped, junk falls back to the default, unknown keys go');
  check(saveSettings(storage, { ...d, sway: 0.25, snow: false }) && loadSettings(storage).sway === 0.25 && loadSettings(storage).snow === false, 'saved settings load back');
  store.set(SETTINGS_KEY, '{not json');
  check(JSON.stringify(loadSettings(storage)) === JSON.stringify(d), 'unreadable storage gives the defaults');
  store.set(SETTINGS_KEY, JSON.stringify({ v: 14, craneTau: 1.5 }));
  const olderDefault = loadSettings(storage).craneTau;
  store.set(SETTINGS_KEY, JSON.stringify({ v: 15, craneTau: 0.8 }));
  const oldDefault = loadSettings(storage).craneTau;
  store.set(SETTINGS_KEY, JSON.stringify({ v: 15, craneTau: 2.5 }));
  check(d.craneTau === 3 && olderDefault === 3 && oldDefault === 3 && loadSettings(storage).craneTau === 2.5,
    'Crane smoothing: 3 s by default; one saved at an old default (1.5 s, 0.8 s) gives way to it, one the user set stays');
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  check(saveSettings(broken, d) === false && loadSettings(broken).sway === 1, 'storage that throws (private mode) is survived');
}

console.log('\n-- scene settings: the Advanced constants');
{
  const d = defaultSettings();
  check(d.psiM === 0.5 && d.ribbonMinCm === 1 && d.ribbonMaxCm === 6 && d.fogM === 40 && d.lowEyeM === 1.2 && d.moonSide === -8 && d.terrainM === 81 && d.speedKmh === 9.7 && d.horizon === 0.3 && d.lookUpDeg === 12 && d.lookDownDeg === 11 && d.highAboveM === 5 && d.swayTau === 0.45 && d.bendRoll === 1 && d.fovDeg === 55 && d.laneWidthCm === 8,
    'the Advanced defaults: lengths in metres (|psi|² 0.5 m, ribbons 1 to 6 cm wide, fog 40 m, the eye 1.2 m in the seat and 5 m over the trees high), travel 9.7 km/h, the moon 8° left, the tilts 12° up low and 11° down high, a 55° field of view, 8 cm lanes');
  const c = clampSettings({ fogM: 5000, horizon: -1, lowEyeM: 0.01, swayTau: 0, ribbonMaxCm: 'x', markMaxCm: 30 });
  check(c.fogM === ADVANCED.fogM[2] && c.horizon === 0.15 && c.lowEyeM === 0.5 &&  c.swayTau === 0.05 && c.ribbonMaxCm === 6 && !('markMaxCm' in c),
    'each is clamped to a range that keeps the scene whole; junk falls back to the default');
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  saveSettings(storage, { ...d, fogM: 80, handheldSpeed: 2, wire: true });
  const l = loadSettings(storage);
  check(l.fogM === 80 && l.handheldSpeed === 2 && !('wire' in l), 'they are remembered (the Wireframe switch is not)');
  store.set(SETTINGS_KEY, JSON.stringify({ horizon: 0.03, fog: 0.07, speed: 2, treeSize: 10, sway: 1.5 }));
  const old = loadSettings(storage);
  check(old.horizon === 0.3 && old.speedKmh === 9.7 && old.treeMax === 15 && old.sway === 1.5 && !('fog' in old) && !('speed' in old),
    'old saved settings: the numbers in the old units (speed, tree size, fog, horizon 0.03) give way to the defaults; the rest stay');
}

console.log('\n-- scene settings in the link');
{
  const d = defaultSettings();
  check(encodeScene(d).length === 0 && decodeScene('#v=2&mass=1.2') === null && decodeScene('') === null, 'the defaults put nothing in the link; a link without scene keys leaves the look alone');
  const mine = { ...d, sway: 1.5, treeMax: 9, trees: false, fogM: 120, moonSide: -10, wire: true };
  const pairs = encodeScene(mine);
  const frag = '#v=2&mass=1.2&' + new URLSearchParams(pairs).toString();
  const back = decodeScene(frag);
  check(pairs.length === 5 && back && back.sway === 1.5 && back.treeMax === 9 && back.trees === false && back.fogM === 120 && back.moonSide === -10 && !('wire' in back) && !('mass' in back),
    `a round trip carries exactly what differs (${pairs.map((p) => p.join('=')).join('&')}), never Wireframe`);
  const clamped = decodeScene('#sTree=999&sSway=abc&sTrees=maybe&sFog=1');
  check(clamped && clamped.treeMax === 25 && !('sway' in clamped) && !('trees' in clamped) && clamped.fogM === 12, 'link values are clamped, junk is ignored');
  const paramKeys = new Set(['v', 'tk', 'to', ...Object.keys(PARAM_DEFAULTS)]);
  const names = Object.values(LINK_NAMES);
  check(names.every((n) => !paramKeys.has(n) && /^s[A-Z]/.test(n)) && new Set(names).size === names.length && Object.keys(LINK_NAMES).length === Object.keys(d).length,
    `every setting has its own link name, s and a capital, none of params.js's (${names.length} names)`);
}

console.log('\n-- travel speed: the tempo, and the distance integrated');
{
  check(roadSpeed(1.5, null) === 1.5 && near(roadSpeed(1.5, 60, 0.75, 2.25), 0.75) && near(roadSpeed(1.5, 180, 0.75, 2.25), 2.25) && near(roadSpeed(1.5, 30, 0.75, 2.25), 0.75) && near(roadSpeed(1.5, 400, 0.75, 2.25), 2.25),
    'live playing travels at the one speed; a song from Speed min at 60 beats a minute to Speed max at 180, and no further');
  let tempoMono = true;
  for (let q = 61; q <= 180; ++q) tempoMono &&= roadSpeed(1.5, q, 0.75, 2.25) > roadSpeed(1.5, q - 1, 0.75, 2.25);
  check(tempoMono && near(roadSpeed(1.5, 120, 0.75, 2.25), Math.sqrt(0.75 * 2.25)), 'one smooth range in between (the middle tempo at the middle speed, in log), quicker songs always faster');
  const tempos = [{ time: 0, qpm: 120 }, { time: 10, qpm: 60 }, { time: 20, qpm: 90 }];
  check(tempoAt(tempos, 0) === 120 && tempoAt(tempos, 9.99) === 120 && tempoAt(tempos, 10) === 60 && tempoAt(tempos, 25) === 90 && tempoAt(undefined, 3) === 120, 'the tempo at a position follows the tempo map');
  // integrate frames at changing speed; positions already out there do not jump
  const log = new DistanceLog(64);
  let d = 0, t = 100;
  const speeds = [];
  for (let i = 0; i < 200; ++i) { const v = i < 100 ? 1.5 : 4.5; speeds.push(v); t += 1 / 60; d += v / 60; log.record(t, d); }
  const tEvent = 100 + 150 / 60;   // during the fast stretch, inside the ring
  const before = d - log.at(tEvent);
  t += 1 / 60; d += 0.1 / 60; log.record(t, d);   // the speed drops: the event moves on by this frame's step only
  check(near(d - log.at(tEvent) - before, 0.1 / 60, 1e-9), 'a change of speed moves what is out there by the frame\'s own step, no jump');
  check(near(log.at(log.t[log.slot(0)] - 2), log.d[log.slot(0)] - 2 * BASE_SPEED), 'before the oldest sample the distance runs back at the base speed');
  check(near(log.timeAt(log.at(tEvent)), tEvent, 1e-9) && log.timeAt(d + 1) === t, 'timeAt inverts at');
  log.record(t, d + 1);
  check(log.size === 64 && log.at(t) === d + 1, 'a repeated time keeps its latest distance; the ring holds its capacity');
}

console.log('\n-- the envelope (core/src/engine.cpp nextEnv: linear segments)');
{
  const A = 0.1, D = 0.2, S = 0.5, R = 0.4;
  const L = (tau, held) => envLevel(tau, held, A, D, S, R);
  check(L(0, 1) === 0 && near(L(0.05, 1), 0.5) && near(L(0.1, 1), 1) && near(L(0.2, 1), 0.75) && near(L(0.3, 1), 0.5) && near(L(0.9, 1), 0.5),
    'held: up over the attack, down to sustain over the decay, then sustain');
  check(near(L(1.2, 1), 0.5 - 0.2 / R) && near(L(1.2, 1), 0) && L(1.5, 1) === 0 && near(releaseTime(1, A, D, S, R), 0.2),
    'after the note-off it falls at full scale per release from the sustain level (0.5 takes 0.2 s)');
  check(near(L(0.05, 0.05), 0.5) && near(L(0.1, 0.05), 0.5 - 0.05 / R) && near(releaseTime(0.05, A, D, S, R), 0.2) && envPeak(0.05, A) === 0.05,
    'released mid-attack it falls from the level it reached, and peaks at the note-off');
  check(envPeak(1, A) === A && near(envLevel(0.003, Infinity, 0, 0, 1, 0), 1),
    'otherwise it peaks at the end of the attack; segments are at least 1e-4 s as in the engine');
  // frozen at the note-on: the highway's envelope history
  const me = { envT: [-Infinity], envP: [{ ...ENV_DEFAULT }], lastNow: 10 };
  NoteHighway.prototype.setEnvelope.call(me, { attack: 0.5, decay: 0.1, sustain: 0.3, release: 1 });
  me.lastNow = 20;
  NoteHighway.prototype.setEnvelope.call(me, { attack: 0.01, decay: 0.1, sustain: 0.3, release: 1 });
  const at = (t) => NoteHighway.prototype.envelopeAt.call(me, t);
  check(at(5).attack === ENV_DEFAULT.attack && at(10).attack === 0.5 && at(19.9).attack === 0.5 && at(25).attack === 0.01,
    'each note takes the envelope in force at its note-on: turning a knob later leaves the notes already sounding as they were');
}

console.log('\n-- Re and Im: trees lean with the probability flow');
{
  // a plane wave e^{i k x} flows at v = k (hbar 1, m 1); a real psi does not flow
  const n = 200, dx = 0.05, k = 3;
  const snap = new Float32Array(SNAP_HEADER + 4 * n), re = SNAP_HEADER, im = re + n;
  const fill = (kk, amp = (x) => Math.exp(-x * x)) => { for (let i = 0; i < n; ++i) { const x = (i - n / 2) * dx; snap[re + i] = amp(x) * Math.cos(kk * x); snap[im + i] = amp(x) * Math.sin(kk * x); } };
  fill(k);
  check(Math.abs(flowAt(snap, re, im, n, n / 2, dx) - k) < 0.02, `a packet moving with k ${k} flows at ${flowAt(snap, re, im, n, n / 2, dx).toFixed(3)}`);
  fill(-k);
  check(Math.abs(flowAt(snap, re, im, n, n / 2, dx) + k) < 0.02, 'one moving the other way flows the other way');
  fill(0);
  check(Math.abs(flowAt(snap, re, im, n, n / 2, dx)) < 1e-6 && flowAt(snap, re, im, n, 0, dx) === 0, 'a real psi does not flow; the grid\'s ends give 0');
  fill(k, () => 0);
  check(flowAt(snap, re, im, n, n / 2, dx) === 0, 'nor does an empty one');
  check(treeLean(2, 0.5) > 0 && treeLean(-2, 0.5) < 0 && near(treeLean(2, 0.5), -treeLean(-2, 0.5)) && near(treeLean(100, 1), LEAN_MAX) && near(treeLean(-100, 1), -LEAN_MAX) && near(treeLean(100, 1, 0.4), 0.4),
    'trees lean with the flow, in proportion, up to 12 degrees either way');
  check(treeLean(5, 0.01) === 0 && treeLean(NaN, 1) === 0 && Math.abs(treeLean(2, 0.05)) < Math.abs(treeLean(2, 0.5)), 'and hardly or not at all where there is little probability');
  // the ring keeps the newest snapshot's flow per grid point
  const N = 256, full = new Float32Array(SNAP_FLOATS);
  full[SNAP.n] = N; full[SNAP.xMin] = -10; full[SNAP.xMax] = 10; full[SNAP.vDisplayMax] = 1;
  const r2 = SNAP_HEADER, i2 = r2 + N, p2 = i2 + N;
  const ddx = 20 / (N - 1);
  for (let i = 0; i < N; ++i) { const x = -10 + i * ddx, a = Math.exp(-((x - 2) ** 2)); full[r2 + i] = a * Math.cos(2 * x); full[i2 + i] = a * Math.sin(2 * x); full[p2 + i] = a * a; }
  const ring = new RidgeRing(8, 128);
  ring.push(full);
  const kPeak = Math.round(((2 + 10) / 20) * 128);
  check(Math.abs(ring.flow[kPeak] - 2) < 0.1, `the ridge ring holds the newest flow per grid point (${ring.flow[kPeak].toFixed(3)} at the packet, k 2)`);
}

console.log('\n-- the sky turns with the land');
{
  // a far world point projected through the tilted camera, then the ray at that pixel turned
  // back: the same direction, so stars and moon stay where the land says they are
  let worst = 0;
  for (const [pitch, roll, yaw] of [[0, 0, 0], [0.24, 0, 0], [-0.3, 0.14, 0.02], [0.5, -0.4, -0.03]]) {
    for (const dir of [[0, 0.1, 1], [-0.5, 0.2, 0.84], [0.3, 0.5, 0.8], [0.7, 0.05, 0.7]]) {
      const n = Math.hypot(...dir), w = dir.map((x) => x / n), far = 1e7;
      const p = tiltPoint([w[0] * far, w[1] * far, w[2] * far], pitch, roll, yaw);
      const v = { vx: 700, hy: 30, f: 806, pitch, roll, yaw };
      const r = skyRay(v.vx + (v.f * p[0]) / p[2], v.hy - (v.f * p[1]) / p[2], v);
      worst = Math.max(worst, Math.hypot(r[0] - w[0], r[1] - w[1], r[2] - w[2]));
    }
  }
  check(worst < 1e-9, `each pixel's ray is the direction the land's projection puts there, at any pitch, roll and yaw (worst ${worst.toExponential(1)})`);
}

console.log('\n-- looking down, the horizon stays on screen');
{
  let ok = true, worst = Infinity;
  for (const [cw, ch, hfrac, top] of [[1853, 1025, 0.03, 50], [900, 700, 0.1, 90], [420, 800, 0.25, 180]]) {
    const hy = ch * hfrac, f = ch * 0.9 - hy, vx = cw / 2;
    for (const roll of [-0.45, 0, 0.3]) for (const yaw of [-0.03, 0, 0.03]) {
      const p = Math.max(-0.65, pitchFloor(hy, f, cw, vx, roll, yaw, top + 0.08 * ch));
      for (const x of [0, cw / 3, cw]) {
        // the horizon at x through the camera: skyRay's elevation is 0 there
        let lo = -5 * ch, hi = 5 * ch;
        for (let i = 0; i < 60; ++i) { const m = (lo + hi) / 2; if (skyRay(x, m, { vx, hy, f, pitch: p, roll, yaw })[1] > 0) lo = m; else hi = m; }
        const y = (lo + hi) / 2;
        worst = Math.min(worst, y - (top + 0.08 * ch));
        ok &&= y >= top + 0.08 * ch - 0.5 || p === -0.65;
      }
    }
  }
  check(ok, `at the most downward pitch the horizon stays 8% of the canvas below the header across the width, at any roll and yaw (margin ${worst.toFixed(2)} px at worst)`);
}

console.log('\n-- a real camera height: the eye moves, the world keeps its size');
{
  const V = { cw: 1600, ch: 1000, vx: 800, hy: 220, f: 700 };
  const proj = (p) => [V.vx + (V.f * p[0]) / p[2], V.hy - (V.f * p[1]) / p[2]];
  let worst = 0, lanes = 0;
  for (const eye of [0.22, 0.6, 1, 1.7, 11.1]) {
    // a pine 4 units tall standing 6 out, its foot on the snow (Y = -eye from the eye)
    const foot = proj(toView([1.5, -eye, 6], eye)), top = proj(toView([1.5, -eye + 4, 6], eye));
    worst = Math.max(worst, Math.abs(foot[1] - top[1] - (V.f * 4) / 6));
    // a lane's edge 0.3 to the side, 5 ahead: where it is in the world, seen from that height
    lanes = Math.max(lanes, Math.abs(proj(toView([0.3, -eye, 5], eye))[0] - (V.vx + (V.f * 0.3) / 5)), Math.abs(proj(toView([0.3, -eye, 5], eye))[1] - (V.hy + (V.f * eye) / 5)));
  }
  check(worst < 1e-9, 'a tree keeps its true height at any eye height: on screen it is f H / Z, perspective alone');
  check(lanes < 1e-9, 'and the lanes are in the world: a point of the road projects as a pinhole at the eye\'s height predicts');
}

console.log('\n-- the crane: in the seat looking up, lifted high looking down, the horizon always in view');
{
  let mono = true, seat = true, prev = null;
  for (let i = 0; i <= 40; ++i) {
    const p = cranePose(i / 40, 1.2, 20, 0.36, 0.19);
    if (prev) mono &&= (i <= 20 ? p[0] === 1.2 : p[0] > prev[0]) && p[1] < prev[1];
    prev = p.slice();
  }
  const lo = cranePose(0, 1.2, 20, 0.36, 0.19), hi = cranePose(1, 1.2, 20, 0.36, 0.19), mid = cranePose(0.5, 1.2, 20, 0.36, 0.19), up = cranePose(0.75, 1.2, 20, 0.36, 0.19);
  check(mono && near(lo[0], 1.2) && near(lo[1], 0.36) && near(hi[0], 20) && near(hi[1], -0.19) && near(mid[0], 1.2) && near(mid[1], (0.36 - 0.19) / 2) && near(up[0], Math.sqrt(1.2 * 20)),
    'the eye stays in the seat (1.2 m) over the crane\'s lower half, tilting from looking up; its upper half lifts it to 20 m (smoothstep, the height in log), looking down');
  let ok = true, worst = Infinity;
  for (const [cw, ch, header] of [[1600, 1000, 50], [1920, 1080, 50], [900, 700, 90], [1280, 800, 93]]) {
    const hy = 0.3 * ch, f = (0.5 * ch) / Math.tan((55 * Math.PI) / 360), vx = cw / 2, top = header + 0.08 * ch, bottom = 0.95 * ch;
    const rl = rollLimit(cw, top, bottom);
    for (const want0 of [-0.3, 0, 0.14]) for (let i = 0; i <= 20; ++i) {
      const roll = Math.max(-rl, Math.min(rl, want0));
      let l = pitchFloor(hy, f, cw, vx, roll, 0, top), h = pitchCeil(hy, f, cw, vx, roll, bottom);
      if (l > h) l = h = 0.5 * (l + h);
      const p = cranePitch(i / 20, l, h, 0.36, 0.19);
      for (const x of [0, cw / 2, cw]) {
        const y = hy + (f * Math.tan(p)) / Math.cos(roll) + (x - vx) * -Math.tan(roll);
        worst = Math.min(worst, y - top, bottom - y);
        ok &&= y >= top - 1e-6 && y <= bottom + 1e-6;
      }
    }
  }
  check(ok, `the horizon stays between just below the header and just above the canvas's bottom at every crane height, roll and window (margin ${worst.toFixed(1)} px)`);
  let together = true;
  for (let i = 1; i <= 40; ++i) together &&= cranePitch(i / 40, -0.15, 0.4, 0.36, 0.19) < cranePitch((i - 1) / 40, -0.15, 0.4, 0.36, 0.19);
  check(together && near(cranePitch(1, -0.15, 0.4, 0.36, 0.19), -0.15) && near(cranePitch(0, -0.15, 0.4, 0.36, 0.19), 0.36),
    'the pitch the view allows shapes the same smooth curve: its ends brought inside, never a stop mid-travel');
}

console.log('\n-- from the seat: the rear of the sleigh in view');
{
  // a 1280 x 800 window at the defaults, the crane in its middle (the eye in the seat): the
  // rear rail and the runners' tails (the sleigh's frame, metres) land inside the window, below
  // the horizon; the sleigh flies with the eye, so the same holds at any crane height for its tilt
  const d = defaultSettings(), cw = 1280, ch = 800, f = (0.5 * ch) / Math.tan((d.fovDeg * Math.PI) / 360), hy = d.horizon * ch;
  const pose = cranePose(0.5, d.lowEyeM, d.treeMax + d.highAboveM, d.lookUpDeg * Math.PI / 180, d.lookDownDeg * Math.PI / 180);
  const seen = (x, y, z, pitch) => { const p = tiltPoint([x, y - d.lowEyeM, z], pitch, 0, 0); return [cw / 2 + (f * p[0]) / p[2], hy - (f * p[1]) / p[2]]; };
  const rail = seen(0, 0.63, 1.73, pose[1]), tails = [-1, 1].map((k) => seen((k * d.runnerSpacingM) / 2, 0.03, SLEIGH_TAIL, pose[1]));
  const inside = ([x, y]) => x > 0 && x < cw && y > hy && y < ch;
  check(near(pose[0], d.lowEyeM) && inside(rail) && tails.every(inside),
    `at the default crane the eye is in the seat (${d.lowEyeM} m) and the sleigh's rear rail is in view at the bottom of a 1280 x 800 window (y ${rail[1].toFixed(0)}), with the runners' tails, where the ribbons start, in the frame below it (y ${tails[0][1].toFixed(0)}; hidden by the sleigh's own floor)`);
}

console.log('\n-- the forest and the land stay put in the world, whatever the eye');
{
  // plantTrees as the highway runs it, the same state and signal, the eye at 0.4, 1.8 and 20 m
  const ring = new RidgeRing(8, 128), N = 256, full = new Float32Array(SNAP_FLOATS);
  full[SNAP.n] = N; full[SNAP.xMin] = -10; full[SNAP.xMax] = 10; full[SNAP.vDisplayMax] = 1;
  for (let i = 0; i < N; ++i) { const x = -10 + (20 * i) / (N - 1), a = Math.exp(-((x + 4) ** 2)); full[SNAP_HEADER + i] = a * Math.cos(2 * x); full[SNAP_HEADER + N + i] = a * Math.sin(2 * x); full[SNAP_HEADER + 2 * N + i] = a * a; }
  for (let j = 0; j < 8; ++j) ring.push(full);
  const plant = (eyeM) => {
    const xs = [];
    const me = {
      glView: { look: new Float32Array([0.6, 1, 1, 1, 0.045, 1.8 / eyeM, 45]), roadOk: true, roadX0: -1, roadW: 2, gridX0: -6, gridPerX: 10, treeMin: 2 / 1.8, treeMax: 15 / 1.8, psiH: 0.3 },
      settings: { trees: true, bgTrees: 1, treeDensity: 1, treesBehindM: 7 },
      scene: { groundTravel: () => 0.7, plantTree: (X) => xs.push(+X.toFixed(9)) },
      roadOk: true, dist: 30, plantNext: 0, bgNext: 0, bgSeq: 0, plantSeq: 0, bgTree: new Float64Array(3), treeX: new Float64Array(3), treeK: new Int32Array(3),
      nearTrees: new Float64Array(3 * TREE_NEAR), nearHead: 0, rand: (j) => hash01(j * 13 + 5), level: () => 0.8,
      tryPlant: NoteHighway.prototype.tryPlant,
    };
    NoteHighway.prototype.plantTrees.call(me, 0, ring, false);
    return xs.join(',');
  };
  const a = plant(0.4), b = plant(1.8), c = plant(20);
  check(a.length > 0 && a === b && b === c, `every tree's world X is the same with the eye at 0.4, 1.8 and 20 m (${b.split(',').length} trees)`);
  // which way each faces, set once at planting: a way of its own (random), signal and background trees alike
  const planted = [];
  const me = {
    glView: { look: new Float32Array([0.6, 1, 1, 1, 0.045, 1, 45]), roadOk: true, roadX0: -1, roadW: 2, gridX0: -6, gridPerX: 10, treeMin: 2 / 1.8, treeMax: 15 / 1.8, psiH: 0.3 },
    settings: { trees: true, bgTrees: 1, treeDensity: 1, treesBehindM: 7, leanMaxDeg: 12 },
    scene: { groundTravel: () => 0.7, plantTree: (X, w, level, variation, lean, background, yaw) => planted.push({ X, background, yaw }) },
    roadOk: true, dist: 30, plantNext: 0, bgNext: 0, bgSeq: 0, plantSeq: 0, bgTree: new Float64Array(4), treeX: new Float64Array(3), treeK: new Int32Array(3),
    nearTrees: new Float64Array(3 * TREE_NEAR), nearHead: 0, level: () => 0.8, noteLevel: 1,
    rand: (() => { let n = 0; return (j) => hash01(++n * 131 + j * 13 + 5); })(),   // fresh draws, as the highway's
    tryPlant: NoteHighway.prototype.tryPlant,
  };
  NoteHighway.prototype.plantTrees.call(me, 0, ring, false);
  const sig = planted.filter((t) => !t.background), bg = planted.filter((t) => t.background);
  const sigYaws = sig.map((t) => t.yaw);
  check(sig.length > 2 && sigYaws.every((y) => y >= 0 && y < 2 * Math.PI) && new Set(sigYaws.map((y) => y.toFixed(9))).size === sig.length, `a signal tree faces a way of its own, its twin too (${sig.length} trees, all different)`);
  const bgYaws = bg.map((t) => t.yaw);
  check(bg.length > 4 && bgYaws.every((y) => y >= 0 && y < 2 * Math.PI) && new Set(bgYaws.map((y) => y.toFixed(9))).size === bg.length, `a background tree faces a way of its own, from its hash (${bg.length} trees)`);
  const o1 = new Float64Array(4), o2 = new Float64Array(4);
  let same = true; for (let i = 0; i < 50; ++i) { backgroundTree(i, 3, -1, 1, o1); backgroundTree(i, 3, -1, 1, o2); same &&= o1[3] === o2[3]; }
  check(same, 'and the same tree always the same way');
  // the yaw turns the model about its trunk only: the seat pass and the wireframe read the same
  // foot (aTree) and the same vertex shader, so neither changes
  const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
  const seatVs = src.slice(src.indexOf('const SEAT_VS'), src.indexOf('`;', src.indexOf('const SEAT_VS')));
  const pineVs = src.slice(src.indexOf('const PINE_VS'), src.indexOf('const PINE_FS'));
  check(!/aLean/.test(seatVs) && /vec3 mp = vec3\(aPos\.x \* cy - aPos\.z \* sy, aPos\.y, aPos\.x \* sy \+ aPos\.z \* cy\)/.test(pineVs) && !/aPos\.[xz]\b(?![^;]*cy)/.test(pineVs.slice(pineVs.indexOf('vec3 mp'))),
    'the seat pass does not read the yaw; the pine shader turns positions and normals about the trunk (y unchanged) before the lean, for the shaded and the wireframe pass alike');
}

console.log('\n-- the ground mesh: fixed in the world, one grid');
{
  let ok = true;
  for (let i = -GRID.nx; i < GRID.nx; ++i) ok &&= gridX(i + 1) > gridX(i) && near(gridX(i + 1) - gridX(i), cellX(gridX(i + (i >= 0 ? 0 : 1))), 0.06 * cellX(gridX(i)) + 1e-12);
  for (let j = -GRID.nBack; j < GRID.nz; ++j) ok &&= gridZ(j + 1) > gridZ(j) && near(gridRow(gridZ(j)), j, 1e-6);
  check(ok && gridX(0) === 0 && gridZ(0) === 0 && gridX(GRID.nx) >= GRID.reach && gridZ(GRID.nz) >= GRID.reach,
    `columns and rows are fixed world positions, graded smoothly (cells within 6% of their neighbours), out to ${GRID.reach} each way (${(2 * GRID.nx + 1) * (GRID.nBack + GRID.nz + 1)} vertices)`);
  check(cellX(0.5) === GRID.xs && near(gridX(GRID.xn0), GRID.xb), `across the road's band the columns are ${(GRID.xs * 1.8 * 100).toFixed(1)} cm apart, fine enough for the notes' marks`);
}

console.log('\n-- the snowfall: as hard as probability leaks away');
{
  const run = (series, dtFrame = 1 / 60) => {
    // series: [engine time, norm] per snapshot, one snapshot per frame unless the time jumps
    const m = new DrainMeter();
    let peak = 0, last = 0;
    for (const [t, n] of series) { m.sample(n, t); last = m.step(dtFrame); peak = Math.max(peak, last); }
    return { peak, last, m };
  };
  // a leaking note: the norm falls 0.5 per second, so the storm settles at half strength
  const leak = []; for (let i = 0; i < 240; ++i) leak.push([i / 60, 1 - (0.5 * i) / 60]);
  const a = run(leak);
  check(Math.abs(a.last - 0.5 / DRAIN_FULL) < 0.01, `a note leaking 0.5 of its probability a second snows at half strength (${a.last.toFixed(3)})`);
  // a renormalised note: the norm stays 1, no drain
  const flat = []; for (let i = 0; i < 240; ++i) flat.push([i / 60, 1 + 1e-7 * Math.sin(i)]);
  check(run(flat).peak < 1e-4, 'a note that keeps its probability (renormalised) does not drain');
  // a note-on in the middle of a leak resets the norm to 1: not a negative drain, not a spike
  const reset = []; for (let i = 0; i < 120; ++i) reset.push([i / 60, 1 - (0.5 * i) / 60]); for (let i = 0; i < 120; ++i) reset.push([(120 + i) / 60, 1 - (0.5 * i) / 60]);
  const r = run(reset);
  check(r.peak <= 0.5 + 0.01 && r.last > 0.45 && r.m.raw >= 0, 'a note-on resetting the norm to 1 reads as neither negative drain nor a spike');
  // gaps: a jump in the engine's time, or snapshots stopping, read as no drain rather than a burst
  const gap = [[0, 1], [1 / 60, 0.99], [2, 0.2], [2 + 1 / 60, 0.199]];
  const g = run(gap);
  check(g.peak < 0.35, `a gap in the snapshots (or a drop across it) is no burst of snow (peak ${g.peak.toFixed(3)})`);
  const stop = new DrainMeter(); stop.sample(1, 0); stop.sample(0.99, 1 / 60);
  for (let i = 0; i < 120; ++i) stop.step(1 / 60);
  check(stop.level < 0.01, 'and once snapshots stop coming the snow eases back to the flurry');
  check(near(snowCount(0), SNOW_FLURRY) && near(snowCount(1), SNOW_FULL) && snowCount(0.5) > SNOW_FLURRY && SNOW_FLURRY > 0, `from a flurry of ${SNOW_FLURRY} flakes at no drain to ${SNOW_FULL} in a full storm (a drain of ${DRAIN_FULL} a second), at the standard eye`);
  // the snowfall is in the world: the eye's height leaves every flake where it is
  let moved = 0, shared = 0, counts = [];
  for (const eyes of [[0.22, 1], [1, 2.5], [9.5, 11.1], [0.22, 2.4]]) {
    let n0 = 0;
    for (let i = 0; i < 400; ++i) {
      const seed = [hash01(4 * i), hash01(4 * i + 1), hash01(4 * i + 2), hash01(4 * i + 3)];
      const a = flakeAt(seed, 12.3, 7.9, eyes[0]), b = flakeAt(seed, 12.3, 7.9, eyes[1]);
      if (a) n0++;
      // a flake seen from both heights (within both boxes) is at the same place in the world
      // (the field repeats upwards: a copy that lies inside both eyes' boxes must be one point)
      const inA = (p) => Math.abs(p[1] - eyes[0]) < 0.38 * SNOW_TILE, inB = (p) => Math.abs(p[1] - eyes[1]) < 0.38 * SNOW_TILE;
      if (a && b && inA(b) && inB(a)) { shared++; moved = Math.max(moved, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])); }
    }
    counts.push(n0);
  }
  check(moved < 1e-9 && shared > 0, `moving the eye (0.4 to 4.5 m, 17 to 20 m) leaves every flake it can still see where it is in the world (${shared} seen from both, moved at most ${moved.toExponential(1)})`);
}

console.log('\n-- moonlight, the spectrum');
{
  const L = [-0.57, 0.156, 0.81], n = Math.hypot(...L), Ln = L.map((x) => x / n);
  const flat = moonShare([0, 1, 0], Ln), facing = moonShare([-0.3, 0.95, 0.1], Ln), away = moonShare([0.3, 0.95, -0.1], Ln);
  check(flat > 0.3 && facing > flat && away < flat, `flat snow under a low moon still gets ${(flat * 100).toFixed(0)}% of its light; slopes facing it more, slopes facing away less`);
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  store.set(SETTINGS_KEY, JSON.stringify({ v: 8, spectrum: 1, vSurface: 1, sway: 1.2 }));
  check(loadSettings(storage).spectrum === 0 && !('vSurface' in loadSettings(storage)) && loadSettings(storage).sway === 1.2, 'a browser that saved the paint on and V\'s surface (version 8) gets the new defaults, keeping the rest');
  store.set(SETTINGS_KEY, JSON.stringify({ v: 9, spectrum: 1.5, vSurface: 0.5, phaseTint: 1 }));
  check(loadSettings(storage).spectrum === 1.5 && !('vSurface' in loadSettings(storage)) && !('phaseTint' in loadSettings(storage)), 'and a choice saved since is kept; a saved V surface or phase tint is ignored (the land is plain snow)');
  const tinted = decodeScene('sV=1&sPhase=1');
  check(tinted === null, 'an old link with V surface or Phase colour on the land loads with nothing from them');
  {
    const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
    const gvs = src.slice(src.indexOf('const GROUND_VS'), src.indexOf('const GROUND_FS'));
    const normal = gvs.slice(0, gvs.indexOf('int dv = DEBUG_VIEW'));
    check(/vec3 alb = SNOW;/.test(normal) && !/phaseColour|psi\.w|uLand/.test(normal), 'the land is plain snow: nothing but the debug views reads the phase or V for its colour');
  }
}

console.log('\n-- the energy levels on the lanes');
{
  const E = new Float64Array([0.5, 1.5, 2.5, 3.5]), P = new Float64Array([0.6, 0.3, 0.08, 0.02]), out = new Float64Array(128);
  // Probe, Re / Im (and Mono): level n at f |E_n| / eRef, weighted by its population
  let k = levelPartials(0, 0, 220, 0.5, E, P, 4, out);
  check(k === 4 && near(out[0], 220) && near(out[2], 660) && near(out[4], 1100) && near(out[1], 1) && near(out[3], 0.5), 'Probe: each level at f E_n / eRef (the ground level at the note itself), weighted by its population');
  // Prob: the differences, the strongest pairs first by the product of populations
  k = levelPartials(0, 1, 220, 0.5, E, P, 4, out);
  let strongest = 0; for (let i = 1; i < k; ++i) if (out[2 * i + 1] > out[2 * strongest + 1]) strongest = i;
  check(k === 6 && near(out[2 * strongest], 440) && near(out[2 * strongest + 1], 0.5), 'Prob: the differences f |E_n - E_m| / eRef, the strongest pair (the two most populated levels) brightest');
  // Scan: harmonics of f, weighted by the snapshot's spatial spectrum (or 1/h)
  k = levelPartials(1, 0, 110, 0, null, null, 0, out);
  check(k === 12 && near(out[0], 110) && near(out[22], 1320) && near(out[3], 0.5), 'Scan: harmonics h f, 1/h with no snapshot to go by');
  const N = 128, ht = new Float32Array(N), ph = new Float32Array(N), w = new Float64Array(12);
  for (let i = 0; i < N; ++i) { ht[i] = Math.cos((2 * Math.PI * 3 * i) / N) ** 2; ph[i] = Math.cos((2 * Math.PI * 3 * i) / N) >= 0 ? 0 : Math.PI; }
  scanWeights(ht, ph, 0, N, w);
  check(near(w[2], 1) && w[0] < 0.01 && w[4] < 0.01, 'and a snapshot shaped like the third harmonic lights the third harmonic');
  check(levelPartials(0, 0, 220, 0, E, P, 4, out) === 0, 'no eRef published: no levels to show');
  // the note tracks: each note's chosen partials as stripes in its own key's lane
  const row = new Uint8Array(SPEC_W), S = 10, list = new Float64Array(S * 8);
  const put = (i, note, idx, w) => { list[S * i] = note; list[S * i + 9] = idx; list[S * i + 4] = w; };
  put(0, 60, 2, 0.5); put(1, 60, 0, 1); put(2, 60, 1, 0.25); put(3, 64, 0, 0.8); put(4, 64, 1, 0.4);
  paintTracks(row, list, 5, S);
  const lit = []; for (let i = 0; i < SPEC_W; ++i) if (row[i] > 0) lit.push(i);
  check(lit.every((i) => (Math.floor(i / TRACK_SLOTS) === 60 || Math.floor(i / TRACK_SLOTS) === 64)) && row[60 * TRACK_SLOTS + TRACK_SLOTS - 1] === 3 * 20 && row[64 * TRACK_SLOTS + TRACK_SLOTS - 1] === 2 * 20,
    'a note\'s stripes lie in its own key\'s lane, N stripes for N partials (C4 three, E4 two: chords do not collide)');
  check(row[60 * TRACK_SLOTS] === 255 && row[60 * TRACK_SLOTS + 1] === Math.round(0.25 * 255) && row[60 * TRACK_SLOTS + 2] === Math.round(0.5 * 255) && row[64 * TRACK_SLOTS] === Math.round(0.8 * 255) && TRACKS <= TRACK_SLOTS - 1,
    'left to right by partial index (the lowest at the lane\'s left edge), each as bright as its population times envelope when painted');
  // the lane table carries where across its key's lane each texel is
  const L3 = keyLayout(36, 96), lt = new Uint8Array(LANE_W * 4);
  laneTable(L3, LANE_W, lt);
  const i60 = 60 - 36, mid = Math.floor((L3.left[i60] + 0.5 * L3.width[i60]) * LANE_W);
  check(lt[4 * mid] === 60 && Math.abs(lt[4 * mid + 2] - 128) < 8 && Math.abs(lt[4 * mid + 3] - L3.width[i60] * LANE_W) <= 0.5, 'the lane lookup knows each lane\'s key, where across it the road is (its middle: half way) and the key\'s width in texels (so the stripes have smooth edges)');
}

console.log('\n-- the 2D road travels as the WebGL scene does');
{
  // a stand-in: the same distance log, the speed changing half way
  const log = new DistanceLog(256);
  let D = 0;
  for (let i = 0; i <= 120; ++i) { D += (i < 60 ? 1.5 : 4.5) / 60; log.record(100 + i / 60, D); }
  const me = { dist: D, lastNow: 102, distLog: log, travel: TRAVEL };
  let worst = 0;
  for (const dt of [0.1, 0.5, 1.2, 1.9]) {
    const z2d = depthAt(NoteHighway.prototype.distTime.call(me, dt), 0, TRAVEL);
    const zgl = D - log.at(102 - dt);   // the ground the WebGL scene has travelled since: a note's far end, gone back from the keys
    worst = Math.max(worst, Math.abs(z2d - zgl));
  }
  check(worst < 1e-9 && near(depthTime(depthAt(1.3, 0, TRAVEL), TRAVEL), 1.3), `a 2D note's ends are as deep as the WebGL scene's at the same moment, the speed changing on the way (${worst.toExponential(1)})`);
  // the ridges by distance: they recede as the ground travels, and keep cruising when idle
  const ring = new RidgeRing(64, 16), slotDist = new Float64Array(64), N = 64, full = new Float32Array(SNAP_FLOATS);
  full[SNAP.n] = N; full[SNAP.xMin] = -1; full[SNAP.xMax] = 1; full[SNAP.vDisplayMax] = 1;
  for (let i = 0; i < N; ++i) full[SNAP_HEADER + 2 * N + i] = 0.5;
  for (let k = 0; k < 40; ++k) { const slot = ring.push(full); slotDist[slot] = k * 0.025; }   // 40 snapshots over a distance of 1
  const out = new Float64Array(200), far = 8;
  const n1 = distanceRidges(1.0, ring, slotDist, out, far), z1 = Array.from(out.slice(0, 2 * n1));
  const n2 = distanceRidges(1.1, ring, slotDist, out, far), z2 = Array.from(out.slice(0, 2 * n2));
  let ordered = true; for (let k = 1; k < n2; ++k) ordered &&= out[2 * k] < out[2 * k - 2];
  const marks1 = new Map(); for (let k = 0; k < n1; ++k) marks1.set(Math.round((1.0 - z1[2 * k]) / RIDGE_STEP), z1[2 * k]);
  let shared = 0, glide = true, onMarks = true;
  for (let k = 0; k < n2; ++k) {
    const m = (1.1 - z2[2 * k]) / RIDGE_STEP;
    onMarks &&= near(m, Math.round(m), 1e-9);
    if (marks1.has(Math.round(m))) { shared++; glide &&= near(z2[2 * k] - marks1.get(Math.round(m)), 0.1, 1e-9); }
  }
  check(n1 > 0 && ordered && onMarks && shared > 0 && glide,
    'ridges stand at fixed marks of the distance travelled, far to near, gliding away as it grows');
  const n3 = distanceRidges(3.0, ring, slotDist, out, far);
  let newest = true; for (let k = 0; k < n3; ++k) if (3 - out[2 * k] >= 0.975) newest &&= out[2 * k + 1] === 0;
  check(n3 > n1 && newest && 3 - out[0] >= -1e-9, 'with no snapshot since, the ground travelled on shows the newest row: the terrain keeps cruising when the engine is idle, no farther back than its oldest row');
}

console.log('\n-- the review: long sessions, the drain\'s clock, the live forest');
{
  // the travel passing a whole period: planted trees keep their depth
  const tree = new Float32Array(TREE_POOL * 8);
  tree[1] = -8187; tree[2] = 1.5;            // a tree 2 deep with the travel at 8189
  const fake = { travelEpoch: 0, forest: [{ cpu: tree, buf: null }], gl: { bindBuffer() {}, bufferSubData() {} }, rebaseTravel: GLScene.prototype.rebaseTravel };
  const t1 = GLScene.prototype.groundTravel.call(fake, { scroll: 8189 }), d1 = tree[1] + t1;
  const t2 = GLScene.prototype.groundTravel.call(fake, { scroll: 8191 }), d2 = tree[1] + t2;
  check(near(t1, 8189) && near(t2, 1) && near(d2 - d1, 2) && fake.travelEpoch === 1, 'when the travel starts over, every tree is rebased: each just goes 2 farther as the ground goes 2');
  let periodic = true;
  for (const f of DRIFT_W) periodic &&= near((f * SCROLL_PERIOD) / (2 * Math.PI), Math.round((f * SCROLL_PERIOD) / (2 * Math.PI)), 1e-6);
  check(periodic, 'the drifts are a whole number of turns over the period: the snow surface does not jump there');
  let same = true;
  for (let i = 0; i < 50; ++i) {
    const seed = [hash01(4 * i), hash01(4 * i + 1), hash01(4 * i + 2), hash01(4 * i + 3)];
    const a = flakeAt(seed, 3599.9, SNOW_TRAVEL - 0.1, 1.5, 0.9), b = flakeAt(seed, 3599.9 + SNOW_CLOCK, 2 * SNOW_TRAVEL - 0.1, 1.5, 0.9);
    same &&= (a === null && b === null) || (a && b && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6);
  }
  check(same, 'the snowfall is the same a whole travel and clock period later: no flake jumps at the wraps');
  // the live window: trees past Tree distance leave it, oldest first
  const cpu = new Float32Array(TREE_POOL * 8);
  for (let i = 0; i < 5; ++i) { cpu[i * 8 + 1] = 10 - 3 * i; cpu[i * 8 + 2] = 1.5; }   // depths 10, 7, 4, 1, -2 with no travel
  const fk = { forest: [{ cpu, count: 5, tail: 0 }], pruneForest: GLScene.prototype.pruneForest };
  fk.pruneForest(1, 9);   // travel 1: depths 11, 8, 5, 2, -1; Tree distance 9
  check(fk.forest[0].count === 4 && fk.forest[0].tail === 1 && fk.treeCount === 4, 'only the trees within Tree distance are drawn: the farthest, planted first, leaves the window');
  // the snowfall's drain on the frame's clock: a Probe engine's sim time races ahead, the snow does not care
  const me = { glView: { storm: 0, snowCount: 150 }, settings: { snowMin: 150, snowMax: 900 }, drain: new DrainMeter(), drainClock: 0, drainSeen: -1 };
  let norm = 1, simT = 0;
  for (let f = 0; f < 240; ++f) {
    norm -= 0.5 / 60; simT += 900;   // half the probability a second; the engine's clock 54,000 times as fast
    NoteHighway.prototype.snowfall.call(me, { count: f + 1, norm, snapTime: simT }, 1 / 60);
  }
  check(Math.abs(me.glView.storm - 0.5) < 0.02, `Leak snows by the probability lost per second of the frame's clock, whatever the engine's own time does (storm ${me.glView.storm.toFixed(3)})`);
}

console.log('\n-- the handheld drift: slow and smooth');
{
  let ok = true, maxStep = 0, peak = 0;
  for (let axis = 0; axis < 3; ++axis) {
    let prev = handheld(0, axis);
    for (let t = 1 / 60; t < 120; t += 1 / 60) {
      const h = handheld(t, axis);
      ok &&= Math.abs(h) <= 1.0001;
      maxStep = Math.max(maxStep, Math.abs(h - prev));
      peak = Math.max(peak, Math.abs(h));
      prev = h;
    }
  }
  check(ok && peak > 0.5, `within -1..1 and using most of it (peak ${peak.toFixed(2)})`);
  check(maxStep < 0.03, `no jitter: at most ${maxStep.toFixed(4)} per 60 Hz frame (under 0.6 Hz)`);
  check(HANDHELD_AMP.every((a) => a > 0 && a < 0.05), 'a few hundredths of a radian at 1x');
  // the nearest snow seen through the bottom edge's middle, at full sway (2x) plus full handheld (2x)
  const pitch = 2 * 0.24 + 2 * HANDHELD_AMP[0];
  const z = nearestZ(806, 994, pitch), p = tiltPoint([0, -1, z], pitch, 0, 0);
  check(p[2] > 0 && Math.abs((806 * -p[1]) / p[2] - 994) < 1e-6, 'the nearest snow in view (nearestZ) projects onto the canvas\'s bottom edge, pitched up at full sway and full handheld');
}

console.log('\n-- spray paint and light ribbons');
{
  // a partial's identity and its ratio to the note, per output mode
  const E = new Float64Array([0.5, 1.5, 2.6, 3.5]), P = new Float64Array([0.6, 0.3, 0.08, 0.02]), out = new Float64Array(128), info = new Float64Array(128);
  let k = levelPartials(0, 0, 220, 0.5, E, P, 4, out, null, info);
  check(k === 4 && info[0] === 0 && near(info[1], 1) && info[4] === 2 && near(info[5], 5.2), 'Probe: each level\'s identity is its index, its ratio |E_n| / eRef');
  k = levelPartials(0, 1, 220, 0.5, E, P, 4, out, null, info);
  let okPair = true; for (let i = 0; i < k; ++i) { const a = Math.floor(info[2 * i] / 64), b = info[2 * i] % 64; okPair &&= a < b && near(info[2 * i + 1], Math.abs(E[a] - E[b]) / 0.5) && near(out[2 * i], 220 * info[2 * i + 1]); }
  check(k === 6 && okPair, 'Prob: each pair\'s identity names both levels, its ratio their difference');
  k = levelPartials(1, 0, 110, 0, null, null, 0, out, null, info);
  check(info[0] === 1 && info[1] === 1 && info[22] === 12 && info[23] === 12, 'Scan: harmonic h, ratio h');
  // the sleigh we ride: its runners at -/+ half the gauge, ending where the ribbons start
  {
    const d = SLEIGH.data;
    let xMax = 0, zMax = -1e9, zMin = 1e9, yMin = 1e9, yMax = -1e9, bad = 0, ironTail = 0, parts = new Set();
    for (let i = 0; i < d.length; i += 7) {
      xMax = Math.max(xMax, Math.abs(d[i])); yMin = Math.min(yMin, d[i + 1]); yMax = Math.max(yMax, d[i + 1]);
      zMin = Math.min(zMin, d[i + 2]); zMax = Math.max(zMax, d[i + 2]);
      if (!near(Math.hypot(d[i + 3], d[i + 4], d[i + 5]), 1, 1e-4) || !Number.isFinite(d[i])) ++bad;
      parts.add(d[i + 6]);
      if (d[i + 6] === SLEIGH_PART.IRON && near(d[i + 2], SLEIGH_TAIL, 0.005) && near(Math.abs(d[i]), SLEIGH_GAUGE / 2, 0.03)) ++ironTail;
    }
    check(SLEIGH.verts % 3 === 0 && SLEIGH.verts < 65536 && bad === 0 && parts.size === 4 && near(zMax, SLEIGH_TAIL, 0.005) && Math.abs(zMax - zMin - SLEIGH_LENGTH) < 0.1
      && yMin >= 0 && yMax < 1.2 && xMax < 0.7 && ironTail >= 8,
      `the sleigh: ${SLEIGH.verts / 3} triangles of four materials, ${(zMax - zMin).toFixed(2)} m long, its iron runners ending ${SLEIGH_TAIL} m ahead at -/+ ${SLEIGH_GAUGE / 2} m, nothing under the snow`);
    check(near(RUNNER_Z, SLEIGH_TAIL / 1.8, 1e-9) && near(defaultSettings().runnerSpacingM, SLEIGH_GAUGE) && triangleEdges(SLEIGH.verts).length === SLEIGH.verts * 2,
      'the ribbons start at the runners\' tails; the sleigh is built at the default Runner spacing (the shader scales it to the setting); its edges for the Wireframe switch');
    const dss = defaultSettings();
    check(dss.sleigh === true && SCENE_SWITCHES.includes('sleigh') && LINK_NAMES.sleigh === 'sSleigh' && GL_SWITCHES.includes('sleigh') && GL_SWITCHES.length <= 15
      && decodeScene('#' + new URLSearchParams(encodeScene({ ...dss, sleigh: false })).toString()).sleigh === false,
      'Show sleigh: on by default, in links as sSleigh; the sleigh debug switch');
  }
  // the runners' ribbons: the summed phasor's real part left, imaginary part right
  const hh = runnerHeights(0.3, -0.3, 0.6, 0.05, 0.6);
  check(near(hh[0], 0.05 + 0.6 * 0.75) && near(hh[1], 0.05 + 0.6 * 0.25) && near(runnerHeights(-1, 1, 1, 0.05, 0.6)[0], 0.05) && near(runnerHeights(-1, 1, 1, 0.05, 0.6)[1], 0.65),
    'a runner\'s ribbon rides from Ribbon height (part at -1 of the whole) to Ribbon height + Ribbon swing (+1): never under the snow');
  const st = wanderStart(2), st1 = wanderStart(1);
  check(near(wanderStep(3, 1.5, 0.1), 0.45) && wanderStep(3, 1.5, -1) === 0 && near(st[0] - st1[0], GOLDEN_ANGLE), 'each partial\'s phase turns at Ribbon wave speed times its ratio, starting spread by its index');
  check(GL_SWITCHES.includes('trails') && GL_SWITCHES.length <= 15 && DEBUG_VIEWS[0] === 'scene' && DEBUG_VIEWS.length === 6 && TRAIL_SLOTS === 2, 'the debug checks: trails among the ?gloff switches; two ribbons, one a runner');
  const ds = defaultSettings();
  check(ds.trails === true && near(ds.runnerSpacingM, 1.1) && near(ds.ribbonBaseM, 0.05) && near(ds.ribbonSwingM, 0.6) && ds.wanderSpeed > 0 && LINK_NAMES.runnerSpacingM && LINK_NAMES.ribbonSwingM
    && ['sleighDropM', 'wanderMinM', 'wanderMaxM', 'verticalRate', 'upDownSize', 'ribbonSpreadM'].every((k) => !(k in ds) && !LINK_NAMES[k]),
    'Light trails on by default: runners 1.1 m apart, ribbons 5 cm up swinging 60 cm, in the link; the per-note bundles\' settings are gone');
  const oldLink = decodeScene('sSpiral=3&sSpiralMax=1.2&sRibbonSpread=1&sDrop=0.7&sVRate=1&sUpDown=2&sWanderMin=0.2&sTrailMin=0.3');
  check(oldLink && Object.keys(oldLink).join() === 'wanderSpeed' && oldLink.wanderSpeed === 3, 'an old link\'s bundle and spiral settings load and are ignored (its wave speed kept)');
  {
    const store = new Map();
    const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
    store.set(SETTINGS_KEY, JSON.stringify({ v: 12, ribbonSpreadM: 2, wanderMaxM: 1.1, sleighDropM: 1, wanderSpeed: 2.5 }));
    const l = loadSettings(storage);
    check(l.wanderSpeed === 2.5 && !('wanderMaxM' in l) && !('ribbonSpreadM' in l), 'and a browser\'s saved bundle settings are dropped');
  }

  // the highway's rows, on a stand-in scene that keeps the rings as textures would
  const L = keyLayout(36, 96);
  const paint = new Map(), trail = new Map();
  const hw = Object.create(NoteHighway.prototype);
  Object.assign(hw, {
    glView: { look: new Float64Array([0, 0, 0, 0, 0, 1 / 1.2]), roadX0: -0.5, roadW: 1, eye: 1.2, camRise: 0 },
    dist: 0, layout: L, settings: { ...ds, spectrum: 1, ribbonsPerNote: 6 }, synthParams: { mapping: 0, output: 0 },
    soundNotes: new Float64Array(5 * 128), soundCount: 0, partials: new Float64Array(128),
    levelsRef: 0.5, levelsE: new Float64Array([0.5]), levelsP: new Float64Array([1]), levelsN: 1,
    specIdx: -Infinity, specSpan: new Float64Array(2), specRow: new Uint8Array(SPEC_W), specSeen: -Infinity, specEver: false,
    partialList: new Float64Array(10 * 256), partialInfo: new Float64Array(128),
    trailNote: new Float64Array(64).fill(-1), trailId: new Float64Array(64), trailOn: new Float64Array(64), trailPhase: new Float64Array(64), wanderOut: [0, 0],
    trailSeen: new Uint8Array(64), trailGens: 0, trailIdx: -Infinity, trailSpan: new Float64Array(2), runnerH: [0, 0], trailSounding: false,
    trailRow: new Float32Array(4 * (1 + 2 * TRAIL_SLOTS)), trailLit: -Infinity,
    ribbonPicks: new Map(), pickIds: new Float64Array(64), pickW: new Float64Array(64), levelsGen: 0,
    scene: {
      writeSpectrum(row, from, to) { for (let i = Math.max(from, to - SPEC_ROWS + 1); i <= to; ++i) paint.set(((i % SPEC_ROWS) + SPEC_ROWS) % SPEC_ROWS, Uint8Array.from(row)); },
      writeTrails(row, from, to) { for (let i = Math.max(from, to - TRAIL_ROWS + 1); i <= to; ++i) trail.set(((i % TRAIL_ROWS) + TRAIL_ROWS) % TRAIL_ROWS, Float32Array.from(row)); },
    },
  });
  const dt = 1 / 60, step = BASE_SPEED * dt;
  let env = 1, vel = 0.8, onset = 0, t = 0;
  // one note sounding with one partial (its ground level, ratio 1): C4, a white key
  const laid = [];   // each frame that laid a row: [the phase, the row]
  const frame = () => {
    const idx0 = hw.trailIdx;
    t += dt; hw.dist += step; hw.soundCount = env > 0.01 ? 1 : 0; hw.soundNotes.set([60, env, vel, 0, onset]); hw.updateSpectrum(0, dt);
    if (hw.trailIdx !== idx0 && hw.soundCount) laid.push([hw.trailPhase[hw.trailNote.indexOf(60)], Float32Array.from(trail.get(((hw.trailIdx % TRAIL_ROWS) + TRAIL_ROWS) % TRAIL_ROWS))]);
  };
  hw.settings = { ...hw.settings, spectrum: 1 };   // the paint is off by default: on for its test
  for (let i = 0; i < 60; ++i) frame();   // a second of C4 at full level
  const before = Math.floor(hw.dist * ROWS_PER_Z) - 5;   // a row laid while it sounded
  const paintBefore = Uint8Array.from(paint.get(before % SPEC_ROWS)), trailBefore = Float32Array.from(trail.get(before % TRAIL_ROWS));
  let lit = 0; for (const x of paintBefore) lit = Math.max(lit, x);
  // note-off: the release fades the level to nothing within half a second
  for (let i = 0; i < 60; ++i) { env = Math.max(0, env - 1 / 30); frame(); }
  const paintAfter = paint.get(before % SPEC_ROWS), trailAfter = trail.get(before % TRAIL_ROWS);
  check(lit > 100 && paintAfter.every((x, i) => x === paintBefore[i]), 'note tracks: after a note-off, a row laid before it is exactly as bright a second later');
  check(hw.glView.specOn === true, 'and the paint stays on with nothing sounding');
  check(trailBefore[6] > 0.9 && trailBefore[8] > 0 && trailBefore[14] > 0.9 && trailAfter.every((x, i) => x === trailBefore[i]), 'the runners\' ribbons: a row laid before the note-off is unchanged after (place, height, brightness, width)');
  // where they were laid: at the runners' tails, Runner spacing apart about the centre line
  const half = 0.5 * ds.runnerSpacingM / 1.8;
  check(near(trailBefore[0], RUNNER_Z, 1e-6) && near(trailBefore[4], -half, 1e-6) && near(trailBefore[12], half, 1e-6), `two ribbons at the runners, ${ds.runnerSpacingM} m apart (-/+ half about the centre line), laid at the runners' tails`);
  // their heights: the real part left, the imaginary part right; one partial: a quarter-cycle apart
  let follows = true;
  for (const [phi, row] of laid) {
    const exp = runnerHeights(Math.cos(phi), Math.sin(phi), 1, ds.ribbonBaseM / 1.8, ds.ribbonSwingM / 1.8);
    follows &&= near(row[5], exp[0], 1e-5) && near(row[13], exp[1], 1e-5);
  }
  check(laid.length > 50 && follows, `the left runner\'s ribbon rides the real part of the partials\' phasor and the right\'s its imaginary part: for one partial, a quarter-cycle apart (${laid.length} rows)`);
  // silent: nothing laid (its rows dark), and the next sound starts new ribbons, not joined across the silence
  const tag0 = trailBefore[7];
  env = 1; onset = t; frame();
  const next = trail.get(((hw.trailIdx % TRAIL_ROWS) + TRAIL_ROWS) % TRAIL_ROWS);
  check(next[7] !== tag0 && next[15] !== trailBefore[15] && next[7] !== next[15], 'after a silence, new ribbons (new tags): not joined across it');
  // the sleigh flies with the eye: each row laid where the runners are, the seated eye's height
  // under the eye at any crane height (and the camera's rise over the land with it)
  {
    let at = true;
    for (const [eyeM, rise] of [[1.2, 0], [4.85, 0.1], [20, 0.03], [0.6, 0]]) {
      hw.glView.eye = eyeM; hw.glView.camRise = rise;
      hw.dist += 4 * step; t += 4 * dt; hw.soundCount = 1; hw.soundNotes.set([60, 1, 0.8, 0, onset], 0); hw.updateSpectrum(0, dt);
      const r = trail.get(((hw.trailIdx % TRAIL_ROWS) + TRAIL_ROWS) % TRAIL_ROWS);
      const eyeAbs = rise + eyeM / 1.8;   // the eye in the world, true lengths
      at &&= near(r[11], eyeAbs - ds.lowEyeM / 1.8, 1e-5) && r[19] === r[11] && near(r[11], runnerLevel(rise, eyeM, ds.lowEyeM), 1e-5);
    }
    hw.glView.eye = 1.2; hw.glView.camRise = 0;
    check(at, 'each row is laid at the runners: the eye\'s place in the world less the seat\'s offset (Low eye height), from the seat up to 20 m');
    check(runnerBase(0.5, 0.2) === 0.5 + RUNNER_CLEAR && runnerBase(-0.4, 0.2) === 0.2 && near(RUNNER_CLEAR * 1.8, 0.03),
      'and never into the snow: over land higher than that, the runners ride 3 cm over it (runnerBase), in the sleigh and the ribbons alike');
    const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
    check(/runnerAt\(a\.x, zA, a2\.w\)/.test(src) && /max\(seatAt\(0\.0, zr \* s\) \/ s \+ \$\{RUNNER_CLEAR\.toFixed\(6\)\}, uSleigh\.y\)/.test(src),
      'the shaders place both the same way: the ribbons from their rows\' runner level, the sleigh from its lift (uSleigh.y)');
  }
  // a chord: the phasor sums every note's chosen partials; brightness their sum, thickness the hardest note, tint the loudest's key
  hw.soundNotes.set([60, 0.6, 0.4, 0, onset, 61, 1, 0.9, 1, t], 0);
  hw.dist += step; t += dt; hw.soundCount = 2; hw.updateSpectrum(0, dt);
  const chord = trail.get(((hw.trailIdx % TRAIL_ROWS) + TRAIL_ROWS) % TRAIL_ROWS);
  check(near(chord[6], 1, 1e-6) && chord[9] === 1 && chord[17] === 1 && chord[8] > next[8] - 1e-9, 'a chord: brightness the partials\' loudness together, the loudest note\'s key colour (C#4: gold), as wide as the hardest note');
  // silent for longer than the ring: no more writes at all
  env = 0;
  const ringZ = Math.max(TRAIL_ROWS, SPEC_ROWS) / ROWS_PER_Z;
  for (let tt = 0; tt * step < ringZ + 1; ++tt) frame();
  let wrote = false;
  const save = hw.scene.writeTrails; hw.scene.writeTrails = () => { wrote = true; };
  const saveP = hw.scene.writeSpectrum; hw.scene.writeSpectrum = () => { wrote = true; };
  for (let i = 0; i < 30; ++i) frame();
  check(!wrote && [...trail.values()].every((row) => row.every((x, i) => i < 4 || (i % 4 !== 2) || x === 0)), 'silent past the rings\' length: every ribbon row dark, nothing more written to either');
  hw.scene.writeTrails = save; hw.scene.writeSpectrum = saveP;
  hw.settings = { ...hw.settings, trails: false, spectrum: 0, aurora: false };
  check(hw.updateSpectrum(0, dt) === false && hw.glView.trailsOn === false && hw.glView.specOn === false, 'all off: no work');
}

console.log('\n-- the notes leave no marks in the snow');
{
  const d = decodeScene('sMark=40&sMarkMin=3&sTrails=0&sRibbonMax=12');
  check(d && d.trails === false && d.ribbonMaxCm === 12 && !('markMaxCm' in d) && !('markMinCm' in d), 'an old link with the marks\' depths still loads: those are dropped, the rest applies');
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  store.set(SETTINGS_KEY, JSON.stringify({ v: 8, markMaxCm: 30, markMinCm: 5, sway: 1.3 }));
  const l = loadSettings(storage);
  check(!('markMaxCm' in l) && !('markMinCm' in l) && l.sway === 1.3, 'and so does a browser\'s saved marks\' depth');
  check(!GL_SWITCHES.includes('deform') && GL_SWITCHES.length <= 15, 'no Note marks switch (an old ?gloff=deform names nothing and is ignored)');
}

console.log('\n-- a tree is its own size, whatever the camera does');
{
  // the pine shader's height: set once from the tree's own level and variation, times the
  // view's scale (uLook2.y), and never changed after (the lanes' band fades it instead)
  const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
  const vs = src.slice(src.indexOf('const PINE_VS'), src.indexOf('const PINE_FS'));
  const hDef = vs.match(/float H = (.*);/);
  check(hDef && /\* uLook2\.y$/.test(hDef[1]) && !/uRoad|aTree\.x|uMove/.test(hDef[1]) && !/\bH\s*(\*|\/|\+|-)?=(?!=)/.test(vs.replace(hDef[0], '')),
    'the pine shader sets H once, from the tree alone, times the view\'s scale: nothing (the lanes, the eye) changes it after');
  // so its true height, H / uLook2.y, is the same at any eye; nearness to the eye only fades it
  const shaderH = (lv, w, lo, hi, s) => Math.exp(lo + (hi - lo) * lv * lv * (3 - 2 * lv)) * (0.85 + 0.3 * w) * s;   // as PINE_VS
  let same = true;
  for (const lvl of [0.1, 0.6, 1]) {
    const hs = [0.4, 1.8, 20].map((eyeM) => { const s = 1.8 / eyeM; return shaderH(lvl, 0.4, Math.log(2 / 1.8), Math.log(15 / 1.8), s) / s; });
    same &&= hs.every((h) => near(h, hs[0], 1e-12));
  }
  check(same, 'a tree\'s true height is identical with the eye at 0.4, 1.8 and 20 m');
  // the fade: by the true distance from the eye alone (the pine shader's: |tilt(p)| / uLook2.y, the
  // view over true lengths), so a tree far off shows whole at every crane height
  const fadeAt = 4 / 1.8;   // Fade trees near the camera, 4 m (true lengths)
  const trueDist = (Xt, Yt, Zt, eyeM) => { const s = 1.8 / eyeM; return Math.hypot(Xt * s, Yt * s, Zt * s) / s; };
  let far = true;
  for (const eyeM of [0.4, 1.8, 5, 20]) for (const [x, y, z] of [[0, -eyeM / 1.8, 30 / 1.8], [6, 0, 25 / 1.8], [-3, 2, 17]]) far &&= nearFade(trueDist(x, y, z, eyeM), fadeAt) === 1;
  check(far, 'a tree 30 m away (or 17 m, or off to the side) is whole at every crane height');
  check(nearFade(0.5 / 1.8, fadeAt) === 0 && nearFade(1.4 / 1.8, fadeAt) === 0 && nearFade(4 / 1.8, fadeAt) === 1 && nearFade(2.5 / 1.8, fadeAt) > 0 && nearFade(2.5 / 1.8, fadeAt) < 1 && near(NEAR_FADE_IN * 4, 1.5),
    'fully seen through within 1.5 m of the eye, whole from 4 m, in between a smooth dither');
  check(nearFade(0.01, 0) === 1, 'Fade trees near the camera 0: never faded');
  const pineVs = src.slice(src.indexOf('const PINE_VS'), src.indexOf('const PINE_FS'));
  const clearLine = (pineVs.match(/vClear = uTreeFade[^;]*;/) || [''])[0];
  check(/length\(tilt\(p\)\) \/ uLook2\.y/.test(clearLine) && !/uRoad|aTree|uMove|uTilt|uCam/.test(clearLine) && (pineVs.match(/vClear =/g) || []).length === 2,
    'the pine shader fades by the distance from the eye alone (no lanes, eye height or pitch in it)');
}

console.log('\n-- the roll: the pitch bend and the handheld drift, never the pointer');
{
  // the bend and the handheld drift, scaled into the room the horizon allows
  const lim = 0.2;
  let inside = true;
  for (const e of [-1, -0.5, 0, 0.5, 1]) inside &&= Math.abs(rollWithin(0, e * 0.3, 0.3, lim)) <= lim + 1e-12;
  check(inside && rollWithin(0, 0, 0.3, lim) === 0 && near(rollWithin(0, 0.05, 0.12, 0.2), 0.05), 'the pitch bend and the handheld drift roll the view, scaled to stay inside the limit');
  const hwSrc = readFileSync(new URL('../highway.js', import.meta.url), 'utf8');
  const tilt = hwSrc.slice(hwSrc.indexOf('  updateTilt(dt, still) {'), hwSrc.indexOf('  pitchRange() {'));
  check(!/pointerX/.test(tilt) && /v\.roll = rollWithin\(0, /.test(tilt) && !('rollDeg' in defaultSettings()) && !LINK_NAMES.rollDeg && decodeScene('sRollDeg=5&sRoll=0.1') === null,
    'the pointer\'s side rolls nothing (no Roll amount; an old link\'s sRoll or sRollDeg is ignored)');
  // with Crane follows the notes off, the pointer's height still moves the crane (tested under "the crane follows the notes")
}

console.log('\n-- the settings panel: sections by subject');
{
  const all = [...Object.keys(RANGES), ...Object.keys(ADVANCED), ...SCENE_SWITCHES];
  const placed = SECTIONS.flatMap((x) => x.keys);
  const once = all.every((k) => placed.filter((p) => p === k).length === 1) && placed.length === all.length;
  check(once, `every setting in exactly one section (${all.length} settings, ${SECTIONS.length} sections)`);
  check(SECTIONS.map((x) => x.name).join('|') === 'Travel|Camera|Ribbons (notes)|Forest|Land|Snow and sky' && SECTIONS.every((x) => x.help && x.keys.length), 'Travel, Camera, Ribbons, Forest, Land, Snow and sky, each with its help (and Debug after them)');
  check(sectionOpen({}, 'Travel', 0) && sectionOpen(null, 'Camera', 1) && !sectionOpen({}, 'Presents', 3) && !sectionOpen({}, 'Debug', SECTIONS.length) && sectionOpen({ Presents: true }, 'Presents', 3) && !sectionOpen({ Travel: false }, 'Travel', 0),
    'the first two open at first, Debug and the rest closed, then each as it was left');
}

console.log('\n-- the tilts and the roll in degrees');
{
  check(ADVANCED.lookUpDeg[2] === 40 && ADVANCED.lookUpDeg[0] === 12 && ADVANCED.lookDownDeg[0] === 11, 'Low tilt 12 degrees up to 40, High tilt 11');
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  store.set(SETTINGS_KEY, JSON.stringify({ v: 9, lookUp: 0.5, lookDown: 0.3, rollAmt: 0.2, sway: 1.1 }));
  const l = loadSettings(storage);
  check(l.lookUpDeg === 12 && near(l.lookDownDeg, 17.1887, 1e-3) && !('lookUp' in l) && l.sway === 1.1, 'a browser\'s saved radians come back as the same angles in degrees (Low tilt, for a camera that turned about the near edge, gives way to the seat camera\'s default)');
  store.set(SETTINGS_KEY, JSON.stringify({ v: 13, lowEyeM: 0.4, horizon: 0.22, lookUpDeg: 30, lookDownDeg: 20, fogM: 60 }));
  const l13 = loadSettings(storage);
  check(l13.lowEyeM === 1.2 && l13.horizon === 0.3 && l13.lookUpDeg === 12 && l13.lookDownDeg === 20 && l13.fogM === 60, 'a version 13 save: the low eye, the horizon and the low tilt give way to the seat camera\'s defaults, the rest stay');
  const oldCam = decodeScene('sLow=0.4&sHor=0.2&sFog=60'), newCam = decodeScene('sEye=1.5&sHorizon=0.4&sFov=70&sLane=10');
  check(oldCam && !('lowEyeM' in oldCam) && !('horizon' in oldCam) && oldCam.fogM === 60 && newCam.lowEyeM === 1.5 && newCam.horizon === 0.4 && newCam.fovDeg === 70 && newCam.laneWidthCm === 10,
    'an old link\'s low eye and horizon (sLow, sHor) are ignored; the new names (sEye, sHorizon, sFov, sLane) load');
  store.set(SETTINGS_KEY, JSON.stringify({ v: 9, lookUp: 0.36 }));
  check(loadSettings(storage).lookUpDeg === 12, 'and the old defaults give way to the new ones');
  const a = decodeScene('sUp=0.5&sDown=0.2&sRoll=0.1'), b = decodeScene('sUp=0.5&sUpDeg=40');
  check(near(a.lookUpDeg, 28.6479, 1e-3) && near(a.lookDownDeg, 11.4592, 1e-3) && b.lookUpDeg === 40, 'an old link\'s radians (sUp, sDown) load as degrees; a new link\'s degrees (sUpDeg) win');
  const e = encodeScene({ ...defaultSettings(), lookUpDeg: 40 });
  check(e.some(([n, v]) => n === 'sUpDeg' && v === '40') && !e.some(([n]) => n === 'sUp'), 'and a link is written in degrees, under the new names');
  // the most it can tilt up: the horizon just above the canvas's bottom (pitchCeil)
  const cw = 1280, ch = 800, hy = 0.3 * ch, f = (0.5 * ch) / Math.tan((55 * Math.PI) / 360);
  const cap = pitchCeil(hy, f, cw, cw / 2, 0, 0.95 * ch);
  const yH = hy + f * Math.tan(cap);
  check(cap > ADVANCED.lookUpDeg[0] * Math.PI / 180 && Math.abs(yH - 0.95 * ch) < 1e-6, `looking up, the horizon may come down to 5% of the window above its bottom (${(cap * 180 / Math.PI).toFixed(1)} degrees in a 1280 x 800 window at a 55 degree field of view), past the default Low tilt`);
}

console.log('\n-- the crane follows the notes');
{
  // the weighted mean pitch over the keyboard (rows: note, envelope level, velocity, key, note-on)
  const sn = new Float64Array([36, 1, 1, 0, 0, 96, 1, 0.5, 0, 0, 60, 0, 1, 0, 0]);
  check(near(notesCrane(sn, 1, 5, 36, 96), 0) && near(notesCrane(sn, 2, 5, 36, 96), (36 + 0.5 * 96) / 1.5 / 60 - 0.6) && notesCrane(sn.subarray(10), 1, 5, 36, 96) === null && notesCrane(sn, 0, 5, 36, 96) === null,
    'the target: the sounding notes\' pitch, weighted by envelope level times velocity, over the keyboard (its lowest key 0, its highest 1); nothing sounding: none');
  // the glide: critically damped, no step, no overshoot, most of the way in about tau
  const st = [0, 0];
  let prev = 0, smooth = true, mono = true, maxStep = 0;
  for (let i = 0; i < 600; ++i) {
    craneFollow(st, 1, 1.5, 1 / 60);
    mono &&= st[0] >= prev - 1e-12 && st[0] <= 1 + 1e-12;
    maxStep = Math.max(maxStep, st[0] - prev);
    prev = st[0];
    if (i === 89) check(st[0] > 0.55 && st[0] < 0.75, `after 1.5 s it is ${(100 * st[0]).toFixed(0)}% of the way (Crane smoothing 1.5 s)`);
  }
  check(mono && maxStep < 0.02 && st[0] > 0.999, `it glides without overshoot or a step (at most ${(maxStep * 100).toFixed(2)}% a frame) and arrives`);
  const a = [0.2, 0.1], b = [0.2, 0.1];
  craneFollow(a, 0.8, 1.5, 0.5); for (let i = 0; i < 30; ++i) craneFollow(b, 0.8, 1.5, 0.5 / 30);
  check(near(a[0], b[0], 1e-9) && near(a[1], b[1], 1e-9), 'exact for any frame length: one long step is thirty short ones');
  // the song's own range: its sounding notes' mean pitch at its lowest and highest
  {
    const n = { count: 4, start: Float64Array.from([0, 0, 1, 2]), end: Float64Array.from([1, 1, 2, 3]), note: Uint8Array.from([48, 60, 67, 50]), vel: Float32Array.from([1, 1, 1, 1]), maxLen: 1, duration: 3 };
    const r = songCraneRange(n);
    check(r && near(r[0], 50, 1e-9) && near(r[1], 67, 1e-9), `songCraneRange: a chord counts as its mean (C3 + C4 is 54), so the range is the lowest and highest moments, 50..67 (${r && r.map((x) => x.toFixed(1)).join('..')})`);
    const one = songCraneRange({ ...n, count: 1 });
    check(one && near(one[1] - one[0], MIN_CRANE_SPAN, 1e-9) && near(0.5 * (one[0] + one[1]), 48, 1e-9), 'a song of one pitch gets the least span, about its middle');
    // a brief outlier (a bass note alone for 0.1 s of 20) does not set the range
    const o = { count: 3, start: Float64Array.from([0, 10, 10.1]), end: Float64Array.from([10, 10.1, 20]), note: Uint8Array.from([60, 30, 72]), vel: Float32Array.from([1, 1, 1]), maxLen: 9.9, duration: 20 };
    const ro = songCraneRange(o);
    check(ro && near(ro[0], 60, 1e-9) && near(ro[1], 72, 1e-9), `an outlier moment in the song's lowest ${CRANE_PERCENTILE}% (a low note alone for 0.1 s of 20) leaves the range at 60..72 (${ro && ro.map((x) => x.toFixed(1)).join('..')})`);
    check(songCraneRange({ count: 0 }) === null && songCraneRange(null) === null, 'no notes: no range');
    check(easeCrane(0) === 0 && easeCrane(1) === 1 && near(easeCrane(0.5), 0.5) && near((easeCrane(0.51) - easeCrane(0.49)) / 0.02, 1.5, 1e-3) && easeCrane(0.05) < 0.05,
      'easeCrane: smoothstep, so the middle of the range moves the eye 1.5 times as fast as evenly and the ends slowly');
    check(near(notesEye(0, 1.2, 8), 1.2) && near(notesEye(1, 1.2, 8), 8) && near(notesEye(0.5, 1.2, 8), 4.6) && near(notesEye(1, 1.2, 0.5), 1.2),
      'notesEye: the seat at the bottom, Top note height at the top, evenly in metres between (never below the seat)');
  }
  // through the highway: notes, then silence, then the pointer
  const L = keyLayout(36, 96);
  const me = Object.create(NoteHighway.prototype);
  Object.assign(me, {
    settings: { ...defaultSettings(), handheld: 0, craneNotes: true, craneTau: 0.8 /* the timings below are at 0.8 s */ }, layout: L, soundNotes: new Float64Array(5 * 128), soundCount: 0,
    craneHold: 0.5, craneState: [0.5, 0], pose: [0, 0], pitchSpan: new Float64Array(2), bend: 0, cw: 1280, ch: 800, ny: 545, pointerX: 640, pointerY: 0,
    glView: { crane: 0.5, side: 0.5, swayBend: 0, eye: 1.8, vx: 640, hy: 176, f: 369, cw: 1280, ch: 800, roll: 0, yaw: 0, pitch: 0, swayPitch: 0, roadOk: true },
    headerBottom: () => 50,
  });
  const run = (sec) => { const out = []; for (let i = 0; i < sec * 60; ++i) { me.updateTilt(1 / 60, false); out.push(me.glView.crane); } return out; };
  me.soundNotes.set([84, 1, 0.8, 0, 0]); me.soundCount = 1;   // C6: high on the keyboard
  const ease = (x) => x * x * (3 - 2 * x);
  const up = run(8);
  check(near(up[up.length - 1], ease((84 - 36) / 60), 1e-3) && up.every((c, i) => i === 0 || Math.abs(c - up[i - 1]) < 0.02), `with the pointer at the top it still goes where the note is (${up[up.length - 1].toFixed(3)} for C6), smoothly`);
  me.soundCount = 0;
  const held = run(3);
  check(held.every((c) => near(c, ease((84 - 36) / 60), 1e-3)), 'through silence it holds there (no drift to the middle)');
  me.soundNotes.set([48, 1, 1, 0, 0, 72, 1, 1, 0, 0]); me.soundCount = 2;
  const chord = run(9);
  check(near(chord[chord.length - 1], ease(0.4), 1e-3), 'a chord: its mean pitch (C3 and C5 together: 0.4 of the way up C2..C7, eased: 0.352)');
  check(near(me.glView.eye, notesEye(ease(0.4), me.settings.lowEyeM, me.settings.topNoteM), 1e-2), `and the eye goes with it, from the seat toward Top note height (${me.glView.eye.toFixed(2)} m)`);
  // a song playing: its own range, not the keyboard's
  const song = { count: 2, start: Float64Array.from([0, 1]), end: Float64Array.from([1, 2]), note: Uint8Array.from([60, 72]), vel: Float32Array.from([1, 1]), maxLen: 1, duration: 2 };
  me.ghost = { notes: song }; me.ghostLive = true;
  me.soundNotes.set([72, 1, 1, 0, 0]); me.soundCount = 1;
  const top = run(9);
  check(near(top[top.length - 1], 1, 1e-3) && near(me.glView.eye, me.settings.topNoteM, 1e-2), `a song: its highest note takes the crane to its top, the eye to Top note height (${me.glView.eye.toFixed(2)} m)`);
  me.soundNotes.set([60, 1, 1, 0, 0]);
  const bottom = run(9);
  check(near(bottom[bottom.length - 1], 0, 1e-3) && near(me.glView.eye, me.settings.lowEyeM, 1e-2), `and its lowest to the seat on the ground (${me.glView.eye.toFixed(2)} m)`);
  me.ghostLive = false;
  // Mouse: the pointer's height again
  me.settings.craneNotes = false; me.pointerY = 800;   // the bottom
  const mouse = run(4);
  check(near(mouse[mouse.length - 1], 0, 1e-3), 'Crane follows the notes off: the pointer\'s height moves it (the bottom: low)');
}

console.log('\n-- the northern lights');
{
  // a snapshot: a packet at x = -2 moving right (phase 2x), nothing beyond x = 4
  const P = 128, ph = new Float64Array(P), ht = new Float64Array(P), xs = (k) => -10 + (20 * k) / (P - 1);
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const fill = (alpha, noise = 0) => { for (let k = 0; k < P; ++k) { const x = xs(k); ht[k] = x < 4 ? Math.exp(-((x + 2) ** 2) / 8) : 0; ph[k] = wrap(2 * x + alpha + (x >= 4 ? noise * Math.sin(k * 12.9898) * 43758.5453 % 3 : 0)); } };
  const s1 = new Float64Array(AURORA_N), b1 = new Float64Array(AURORA_N), s2 = new Float64Array(AURORA_N), b2 = new Float64Array(AURORA_N);
  fill(0); auroraTarget(ph, ht, 0, P, s1, b1);
  let gauge = 0;
  for (const alpha of [0.7, 2.9, -1.3, 100.1]) { fill(alpha); auroraTarget(ph, ht, 0, P, s2, b2); for (let i = 0; i < AURORA_N; ++i) gauge = Math.max(gauge, Math.abs(s2[i] - s1[i]), Math.abs(b2[i] - b1[i])); }
  check(gauge < 1e-9, `the whole snapshot's psi times exp(i alpha), any alpha: the curtains are the same (${gauge.toExponential(1)})`);
  // where psi is nearly nothing (x >= 4: index past 0.7 of the box), noise in its phase draws nothing: the path runs flat
  fill(0, 1); auroraTarget(ph, ht, 0, P, s2, b2);
  let flat = true, quiet = true;
  for (let i = 0; i < AURORA_N; ++i) { const x = -10 + 20 * i / (AURORA_N - 1); if (x > 5) { flat &&= Math.abs(s2[i] - s2[AURORA_N - 1]) < 1e-9; quiet &&= b2[i] < 1e-6; } }
  check(flat && quiet, 'where psi is nearly nothing the curtain runs flat and dark, whatever noise its phase holds');
  let winds = 0; for (let i = 0; i < AURORA_N; ++i) winds = Math.max(winds, b1[i]);
  check(winds > 0.4, `where psi winds (phase 2x across the packet) the curtain glows (${winds.toFixed(2)})`);
  const none = new Float64Array(P);
  check(auroraTarget(ph, none, 0, P, s2, b2) === false && auroraWeight(0.01) === 0 && auroraWeight(0.2) === 1, 'psi nowhere: nothing to follow');
  // the follow: about half a second to the target; with none, a slow relax to flat and dim
  const sh = new Float64Array(AURORA_N), br = new Float64Array(AURORA_N).fill(0.15);
  for (let i = 0; i < 30; ++i) auroraFollow(sh, br, s1, b1, 1 / 60);   // half a second
  const frac = sh[3] / s1[3];
  check(frac > 0.55 && frac < 0.7, `it follows over about half a second (${(100 * frac).toFixed(0)}% there after 0.5 s): it flows, not jitters`);
  for (let i = 0; i < 600; ++i) auroraFollow(sh, br, s1, b1, 1 / 60);
  const held = sh[3];
  for (let i = 0; i < 60; ++i) auroraFollow(sh, br, null, null, 1 / 60);
  check(near(sh[3], held * Math.exp(-1 / 8), 1e-6) && Math.abs(sh[3]) > 0.8 * Math.abs(held), 'in silence it holds, relaxing slowly (an eighth of the way to flat a second)');
  // the palette: no hue outside it (green, violet and the blues between them on the hem, red at the top)
  const hue = ([r, g, b]) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (d < 1e-4) return null; let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; return h < 0 ? h + 360 : h; };
  let bad = 0, seen = new Set();
  for (let t = -0.05; t <= 1.0; t += 0.0025) for (const b of [0, 0.25, 0.5, 0.75, 1]) {
    const c = auroraColour(t, b), h = hue(c);
    if (h === null || Math.max(...c) < 0.003) continue;
    if ((h > 10 && h < 125) || (h > 275 && h < 320)) bad++;
    seen.add(h < 125 || h > 320 ? (h > 320 || h < 10 ? 'red' : 'other') : h < 170 ? 'green' : 'violet-blue');
  }
  check(bad === 0 && seen.has('green') && seen.has('red') && seen.has('violet-blue'), `the colours stay in the aurora's palette: oxygen green, oxygen red at the top, nitrogen violet on the hem (no yellow, orange or magenta: ${bad} outside)`);
  check(GL_SWITCHES.includes('aurora') && GL_SWITCHES.length <= 15, 'and the debug checks can turn it off (?gloff=aurora)');
  const ds = defaultSettings();
  check(ds.aurora === true && ds.auroraGain === 1 && ds.auroraHeight === 1 && LINK_NAMES.aurora && LINK_NAMES.auroraGain, 'Northern lights on by default, in the link');
  check(ds.auroraDirDeg === 0 && ds.auroraWidthDeg === 120 && LINK_NAMES.auroraDirDeg && LINK_NAMES.auroraWidthDeg, 'centred straight ahead by default, across 120 degrees of sky');
  {
    const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('vec3 aurora(float az'), src.indexOf('const float STAR_N'));
    // the three curtains' middles, as the shader places them: about the direction, symmetric across the arc
    const mids = [-0.3, 0.3, 0.02], halves = [0.21, 0.21, 0.26];
    const lo = Math.min(...mids.map((m, i) => m - halves[i])), hi = Math.max(...mids.map((m, i) => m + halves[i]));
    check(/float cA = uAur\.z \+ uAur\.w \* \(j == 0 \? -0\.3 : j == 1 \? 0\.3 : 0\.02\), wA = uAur\.w \* \(j == 2 \? 0\.26 : 0\.21\);/.test(fn) && !/uLight/.test(fn) && near(lo, -hi, 1e-12) && near(hi, 0.51, 1e-12),
      'the curtains spread evenly either side of the direction (no bias to either side; the moon does not place them), over about the width given');
    check(/\* \(1\.0 - 0\.9 \* moonCover\)/.test(src), 'and the moon stays readable where they overlap (the aurora dimmed over its disc and halo)');
  }
}

console.log('\n-- a ground point is final before anything stands on it');
{
  const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
  const hwSrc = readFileSync(new URL('../highway.js', import.meta.url), 'utf8');
  // the history is emitted behind where the trees are planted (2 to 15 m behind the eye)
  const emitM = /const EMIT_BEHIND_M = ([\d.]+)/.exec(hwSrc);
  check(emitM && +emitM[1] >= 2 && /v\.emitZ = -\(set\.treesBehindM \+ EMIT_BEHIND_M\) \/ EYE_M/.test(hwSrc) && /emit = uProbe\.x > 0\.5 \? c : uRidgeB\.z/.test(src),
    `the land's history is emitted ${emitM ? emitM[1] : '?'} m behind where the trees are planted, so the land under a tree is written before the tree is there`);
  // the band's level: per history row (its .w, the mean over the band's grid points when the row was written), not per mesh row
  const row = new Float32Array(4 * 6); for (let k = 0; k < 6; ++k) row[4 * k] = k;
  const out = bandRow(row, 2, 4);
  check(out.every((x, i) => (i % 4 === 3 ? x === 3 : x === row[i])) && /float bandLand = psi\.w \* uRidgeB\.y;/.test(src) && !/uBand\b|bandLevel\(/.test(src),
    'the band\'s level is kept with each history row as it is written (the mean of its |psi|^2 over the band), so it never changes under a ground point');
  // a seat reads a fixed patch, the same at any distance
  const seat = src.slice(src.indexOf('float seatAt('), src.indexOf('return groundAt(X, Z, f, f, psi);', src.indexOf('float seatAt(')) + 40);
  check(/float f = \$\{SEAT_FOOT\.toFixed\(3\)\} \* uLook2\.y;/.test(seat) && /groundAt\(X, Z, f, f, psi\)/.test(seat) && !/footX|footZ|gridRow/.test(seat),
    `a tree's (or a resting present's) seat reads the snow over a fixed ${(SEAT_FOOT * 1.8 * 100).toFixed(0)} cm patch, never the mesh's distance-widened one`);
  // the near hills are in the world: no distance from the eye in them
  const hills = src.slice(src.indexOf('// the near hills either side'), src.indexOf('// drifts and wind-cut'));
  check(!/trueZ|Zf|uTilt/.test(hills) && /w \* \$\{HILL_W\[0\]/.test(hills), 'the near hills travel with the ground (no distance from the eye in their shape)');
  const hillW = HILL_W.every((f) => near((f * SCROLL_PERIOD) / (2 * Math.PI), Math.round((f * SCROLL_PERIOD) / (2 * Math.PI)), 1e-6));
  check(hillW && /smoothstep\(1\.4, 4\.0, ax\)/.test(hills), 'and repeat over the travel\'s period (their rates whole turns over it), the band clear of them');
  // the forest goes no farther than the land is final
  check(/landFinalZ\(-\(set\.treesBehindM \+ EMIT_BEHIND_M\) \/ EYE_M, set\.terrainM \/ EYE_M\)/.test(hwSrc) && near(landFinalZ(-2, 40), -2 + LAND_FINAL * 40) && new RegExp(`smoothstep\\(\\$\\{LAND_FINAL`).test(src),
    'the trees are kept only out to where the land is still final (it eases flat beyond)');
}

console.log('\n-- the ribbons\' partials: each note\'s strongest');
{
  const ids = [10, 11, 12, 13, 14, 15, 16, 17], w = [0.2, 1, 0.03, 0.5, 0.6, 0.04, 0.3, 0.1];
  const top3 = strongestPartials(ids, w, 8, 3), all = strongestPartials(ids, w, 8, 12);
  check(top3.join() === '11,14,13' && all.length === 6 && !all.includes(12) && !all.includes(15) && RIBBON_FLOOR === 0.05,
    'a note keeps its strongest partials (Ribbons per note), none under a twentieth of its strongest');
  // through the highway: a held note keeps its choice while the weights wobble; new levels choose again
  const L = keyLayout(36, 96), sets = [];
  const hw = Object.create(NoteHighway.prototype);
  Object.assign(hw, {
    glView: { look: new Float64Array([0, 0, 0, 0, 0, 1]), roadX0: -0.5, roadW: 1 }, dist: 0, layout: L,
    settings: { ...defaultSettings(), ribbonsPerNote: 2 }, synthParams: { mapping: 0, output: 0 },
    soundNotes: new Float64Array(5 * 128), soundCount: 1, partials: new Float64Array(128), partialInfo: new Float64Array(128), partialList: new Float64Array(10 * 256),
    levelsRef: 0.5, levelsE: new Float64Array([0.5, 1.5, 2.5, 3.5]), levelsP: new Float64Array([0.5, 0.4, 0.38, 0.01]), levelsN: 4, levelsGen: 0,
    ribbonPicks: new Map(), pickIds: new Float64Array(64), pickW: new Float64Array(64),
    updateTrails(list, n) { const ids = []; for (let i = 0; i < n; ++i) ids.push(list[10 * i + 1]); sets.push(ids.sort().join()); return false; },
  });
  hw.soundNotes.set([60, 1, 0.8, 0, 5]);
  hw.updateSpectrum(0, 1 / 60);
  hw.levelsP.set([0.38, 0.4, 0.5, 0.01]);   // the weights wobble: the third now strongest, without new levels
  hw.updateSpectrum(0, 1 / 60);
  const held = sets[0] === sets[1] && sets[0] === '0,1';
  hw.setLevels({ eRef: 0.5, energy: new Float64Array([0.5, 1.5, 2.5, 3.5]), population: new Float64Array([0.38, 0.4, 0.5, 0.01]) });
  hw.updateSpectrum(0, 1 / 60);
  check(held && sets[2] === '1,2', `a held note keeps its ribbons while its weights wobble (${sets[0]} then ${sets[1]}); new analysed levels choose again (${sets[2]})`);
  hw.soundNotes.set([60, 1, 0.8, 0, 9]);   // a new note-on of the same key
  hw.updateSpectrum(0, 1 / 60);
  check(sets[3] === '1,2' && hw.ribbonPicks.size === 1, 'a note-on chooses for itself; a finished note\'s choice is forgotten');
  const ds = defaultSettings();
  check(ds.ribbonsPerNote === 6 && LINK_NAMES.ribbonsPerNote === 'sRibbons', 'six partials a note feed the ribbons by default, in the link (sRibbons)');
}

console.log('\n-- the paint on the road stays where it was painted');
{
  // rows painted while the crane swept, then time frozen
  const rows = SPEC_ROWS, rate = ROWS_PER_Z, roadX0 = -0.62, roadW = 1.24, rowPos = 700.3;
  // the lookup takes nothing of the eye now: the same ground point reads the same paint at any crane height
  const pts = [[0.1, 3], [-0.4, 9.5], [1.2, 17]];
  const first = pts.map(([x, z]) => paintAt(x, z, rowPos, rate, roadX0, roadW).slice());
  let same = true;
  for (const eyeM of [0.4, 1.8, 20]) pts.forEach(([x, z], i) => { const p = paintAt(x, z, rowPos, rate, roadX0, roadW); same &&= p[0] === first[i][0] && p[1] === first[i][1]; });
  const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
  const fs = src.slice(src.indexOf('const GROUND_FS'), src.indexOf('const PINE_VS'));
  const hwSrc = readFileSync(new URL('../highway.js', import.meta.url), 'utf8');
  check(same && /float Xt = vPos\.x \/ uLook2\.y, Zt = vPos\.z \/ uLook2\.y;/.test(fs) && /float u = \(Xt - uRoad\.x\) \/ uRoad\.y;/.test(fs) && !/ROWS_PER_Z \/ v\.look\[5\]/.test(src) && /writeSpectrum\(row, span\[0\], span\[1\]\)/.test(hwSrc),
    'the paint is looked up by true ground position across lanes that are in the world: sweeping the crane with time frozen moves nothing');
  // a row painted with the eye at 1.8 m: a partial on its key's line in the world as it is painted
  const uKey = 0.4375;   // a key's lane middle, as a fraction of the keyboard
  const onLine = paintAt(roadX0 + roadW * uKey, PAINT_Z0, 512, rate, roadX0, roadW);
  check(near(onLine[1], uKey, 1e-12) && near(onLine[0], 512, 1e-12) && near(PAINT_Z0, RUNNER_Z), 'a row sits on its key\'s line in the world as it is painted, at the runners\' tails (and recedes from there with the ground)');
}

console.log('\n-- the northern lights: fixed in height, rays drifting and lit by the notes');
{
  const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('vec3 aurora(float az'), src.indexOf('const float STAR_N'));
  const baseLine = (fn.match(/float base = [^;]*;/) || [''])[0], tLine = (fn.match(/float t = [^;]*;/) || [''])[0];
  check(baseLine && !/sh|br|uAurS|uAurB|uAurD|aurSample/.test(baseLine) && tLine === 'float t = (el - base) / max(hgt, 1e-3);',
    'the curtains\' hems and tops are fixed (Aurora height alone): no signal moves them up or down');
  // the drift: back and forth, periodic, smooth through its turns
  const P = 40, A = 0.15, d = (t) => auroraDrift(t, P, A);
  let periodic = true, smooth = true, maxJump = 0;
  for (let t = 0; t < 80; t += 0.37) periodic &&= near(d(t), d(t + P), 1e-9);
  const h = 1e-3;
  for (let t = 0; t < 2 * P; t += 0.01) { const s1 = (d(t + h) - d(t)) / h, s0 = (d(t) - d(t - h)) / h; maxJump = Math.max(maxJump, Math.abs(s1 - s0)); }
  smooth = maxJump < 1e-3;
  check(periodic && smooth && near(d(0), -A / 2) && near(d(P / 2), A / 2) && AURORA_PERIODS.length === 3, `the rays drift back and forth by Aurora drift over its period, seamlessly forever and smooth through the turns (slope jumps at most ${maxJump.toExponential(1)})`);
  // the rays' light: each partial at its pitch along the curtain, low at the left
  const list = new Float64Array(10 * 4), out = new Float64Array(AURORA_N);
  let last = -1, mono = true;
  for (const note of [40, 52, 64, 76, 88]) {
    list[3] = 440 * Math.pow(2, (note - 69) / 12); list[4] = 1;
    auroraSpectrum(list, 1, 10, 36, 96, out);
    let peak = 0; for (let k = 1; k < AURORA_N; ++k) if (out[k] > out[peak]) peak = k;
    mono &&= peak > last; last = peak;
  }
  check(mono, 'a partial lights the rays at its pitch along each curtain, like a keyboard laid across the sky (low at its left end, high at its right)');
  // in silence it falls back to the faint glow
  const cur = new Float64Array(AURORA_N).fill(0.8), none = new Float64Array(AURORA_N);
  for (let i = 0; i < 600; ++i) auroraSpecFollow(cur, none, 1 / 60);
  const up = new Float64Array(AURORA_N); auroraSpecFollow(up, new Float64Array(AURORA_N).fill(1), 0.3);
  check(Math.max(...cur) < 0.01 && near(up[0], 1 - Math.exp(-1), 1e-9) && /\(0\.25 \+ 0\.75 \* br\)/.test(fn), 'it rises in about 0.3 s and falls over about 2 s; in silence the curtains fall back to their faint glow');
}

console.log('\n-- no presents');
{
  const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8'), hwSrc = readFileSync(new URL('../highway.js', import.meta.url), 'utf8');
  const ds = defaultSettings();
  check(!/present|gift|throwSpeed|GIFT_/i.test(src.replace(/throw new Error|Throws if/g, '')) && !/present-models|throwPresent|placeGift|groundMirror/.test(hwSrc) && !GL_SWITCHES.includes('gifts'),
    'the scene draws no presents: no models, no throw, no shaders, no debug switch');
  const old = decodeScene('sGifts=0&sFly=0&sGiftMin=0.2&sGiftMax=2&sThrowMin=3&sThrowMax=9&sSway=1.4');
  check(old && Object.keys(old).join() === 'sway' && !('gifts' in ds) && !('presentMinM' in ds) && !SECTIONS.some((x) => x.name === 'Presents'),
    'an old link\'s present settings load and are ignored (the rest applies); no Presents section');
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  store.set(SETTINGS_KEY, JSON.stringify({ v: 11, gifts: false, presentMaxM: 2, throwMaxMs: 20, rollDeg: 12, sway: 1.3 }));
  const l = loadSettings(storage);
  check(!('gifts' in l) && !('presentMaxM' in l) && !('rollDeg' in l) && l.sway === 1.3, 'and a browser\'s saved present and roll values are dropped');
}

console.log('\n-- the snow always reads as falling');
{
  check(near(flakeFall(0), 0.5 / 1.8, 2e-3) && near(flakeFall(1), 1.5 / 1.8, 2e-3) && near(SNOW_FALL[0] * 1.8, 0.5) && near(SNOW_FALL[1] * 1.8, 1.5), 'flakes fall 0.5 to 1.5 m/s, each its own');
  // the share of the visible snow (weighted by how much of each flake shows) moving up the
  // screen, at low, mid and high crane, at the usual travel speed and three times it
  const f = 600, hy = 200, dt = 1 / 60, worst = [];
  for (const eyeM of [0.4, 1.8, 20]) for (const mult of [1, 3]) {
    const eye = eyeM / 1.8, speed = BASE_SPEED * mult;
    let up = 0, all = 0;
    for (let i = 0; i < 3000; ++i) {
      const seed = [hash01(i * 4 + 1), hash01(i * 4 + 2), hash01(i * 4 + 3), hash01(i * 4 + 4)];
      const rz = (62 + Math.floor(seed[3] * 4.999)) / 64, dist = 37.1;
      const a = flakeAt(seed, 50, dist, eye), b = flakeAt(seed, 50 + dt, dist + speed * dt, eye);
      if (!a || !b || Math.abs(b[2] - a[2]) > 1 || Math.abs(b[1] - a[1]) > 1) continue;   // a wrap this frame
      const dy = a[1] - eye, ya = hy - (f * dy) / a[2], yb = hy - (f * (b[1] - eye)) / b[2];
      const w = snowDown(a[2], dy, flakeFall(seed[3]), speed * rz) * (1 - Math.exp(-a[2] * 0.09) < 0.95 ? 1 : 0) * (Math.abs(dy) < 0.38 * SNOW_TILE ? 1 : 0);
      all += w; if (yb < ya - 1e-9) up += w;
    }
    worst.push([eyeM, mult, up / all]);
  }
  const most = Math.max(...worst.map((x) => x[2]));
  check(most < 0.05, `the visible flakes moving up the screen: at most ${(100 * most).toFixed(1)}% (eye 0.4, 1.8, 20 m; travel 1x and 3x): snow reads as falling`);
  check(snowDown(1, 0.5, 0.5, 1.5) === 1 && snowDown(0.3, -0.5, 0.3, 4.5) === 0, 'a flake above the eye always shows; one close below it, carried up the screen faster than it falls, does not');
}

console.log('\n-- no tree pops out');
{
  // every limit that removes a tree sits where it has already faded to nothing
  const cap = 30;
  let smooth = true, prev = treeShow(0, cap, 200);
  for (let z = 0; z <= cap + 1; z += 0.01) { const a = treeShow(z, cap, 200); smooth &&= Math.abs(a - prev) < 0.01; prev = a; }
  let small = true; prev = treeShow(5, cap, 0);
  for (let px = 0; px <= 20; px += 0.01) { const a = treeShow(5, cap, px); small &&= Math.abs(a - prev) < 0.01; prev = a; }
  check(treeShow(cap, cap, 200) === 0 && treeShow(TREE_FADE_FROM * cap, cap, 200) === 1 && treeShow(5, cap, 1.5) === 0 && smooth && small,
    'a tree fades out over the last fifth before its far limit and as it shrinks to a pixel and a half: at either cull it is already invisible, and no frame changes it by more than a hair');
  const src = readFileSync(new URL('../gl-scene.js', import.meta.url), 'utf8');
  const vs = src.slice(src.indexOf('const PINE_VS'), src.indexOf('const PINE_FS'));
  check(/trueZ\(Z\) > uTree\.w \|\| H \* uCam\.x < 1\.5 \* max\(Z, 0\.05\)/.test(vs) && /vClear \*= \(1\.0 - smoothstep\(\$\{TREE_FADE_FROM\.toFixed\(2\)\} \* uTree\.w, uTree\.w, trueZ\(Z\)\)\) \* smoothstep\(1\.5, 9\.0, H \* uCam\.x \/ max\(Z, 0\.05\)\)/.test(vs) && /vFog = fogAt\(max\(Z, 0\.0\)\);/.test(vs),
    'the pine shader culls exactly where its fade ends (and fogs only as the land does: no silhouette in fog colour)');
  // a full pool plants no more: it never takes a tree that still shows
  const gl = { bindBuffer() {}, bufferSubData() {} };
  const k = { cpu: new Float32Array(TREE_POOL * 8), head: 5, tail: 5, count: TREE_POOL, buf: null };
  const me = { gl, treeData: new Float32Array(8), forest: [k], treeSeq: 0, treeCount: TREE_POOL };
  const slot = GLScene.prototype.plantTree.call(me, 1, 2, 0.5, 0.5, 0);
  check(slot === -1 && k.tail === 5 && k.count === TREE_POOL && me.treesSkipped === 1, 'a model\'s pool full: the new tree is not planted, no live tree is taken');
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} (${passes} passed)`);
process.exit(failures === 0 ? 0 : 1);
