// Main thread: UI, parameter state, analysis scheduling, visuals, note input and
// the MIDI file player. Audio runs in worklet.js; analyse() runs in
// analysis-worker.js. Both get their own instance of qs.wasm from bytes fetched
// here once.
import {
  PRESETS, DEFAULTS, FLOATS, BOOLS, CHOICES, CHOICE_NAMES, RATIOS, LFO_RATIOS, LFO_RATIO_LABELS, GROUPS,
  STEPS, DRIVE_STEPS, DRIVE_STEP_LABELS, TARGETS, LFO_TARGETS, LFO_TARGET_IDS,
  toNormalised, fromNormalised, ratioIndex, roundParam, applyPreset, decodeParams, SHOWN_WHEN, TARGET_SHOWN_WHEN,
  TRANSPOSE, clampTranspose, transposeSemitones, transposeNote, encodeLink, decodeTranspose, START, LINK_VERSION,
  VOICE_CHOICES, VOICES_DEFAULT, clampVoices, decodeVoices,
} from './params.js';
import { packParams } from './qs-api.js';
import { AnalysisScheduler } from './analysis.js';
import { parseMidi, base64ToBytes } from './midi.js';
import { SongPlayer } from './player.js';
import { SONGS, VOICE_PALETTE, VOICE_TICK } from './songs.js';
import { VOWELS, decodeVoice } from './voice.js';
import { PlotView, readoutText } from './plot.js';
import { helpFor } from './help.js';
import { Landscape } from './landscape.js';
import { PianoKeyboard, ComputerKeyboard, noteName } from './keyboard.js';
import { NoteHighway } from './highway.js';
import { encodeScene, decodeScene, applyScene, onSceneChange, defaultSettings } from './scene-settings.js';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- state
// the engine defaults, rounded to float32 like the plugin's parameter atomics
let params = { ...START };  // the page opens on the Barrier box (START_PRESET)
let eRef = 0;
let drive = [0, 0, 0];  // the drive's level pair, published with eRef: [driveFrom, driveTo, driveDipole]
let wasmBytes = null;
let ctx = null, node = null, masterGain = null;
let startingAudio = null;
const pendingToWorklet = [];
let volume = 0.3;

function post(msg) {
  if (node) node.port.postMessage(msg);
  else if (msg.type !== 'params' && msg.type !== 'eRef') pendingToWorklet.push(msg);  // params/eRef are re-sent on start
}

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

// ---------------------------------------------------------------- analysis
const analysisWorker = new Worker(new URL('./analysis-worker.js', import.meta.url), { type: 'module' });
let analysisId = 1;
const analysisWaiting = new Map();
analysisWorker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'result' || (m.type === 'error' && m.id)) {
    const resolve = analysisWaiting.get(m.id);
    analysisWaiting.delete(m.id);
    if (resolve) resolve(m.type === 'result' ? m : { eRef: 0, error: m.message });
  } else if (m.type === 'error') {
    setStatus(`analysis worker: ${m.message}`, true);
  }
};
analysisWorker.onerror = (e) => setStatus(`analysis worker failed: ${e.message || 'module workers unsupported?'}`, true);

const analysis = new AnalysisScheduler({
  runAnalysis: (p) => new Promise((resolve) => {
    const id = analysisId++;
    analysisWaiting.set(id, resolve);
    analysisWorker.postMessage({ type: 'analyse', id, params: packParams(p) });
  }),
  publish: (value, result) => {
    eRef = value;
    // one set with eRef; zeros while an analysis is pending (result null), when it failed, or
    // when the engine would not drive the pair (the analysis's driveValid, its own test)
    const d = result && result.valid && result.driveValid && Array.isArray(result.drive) ? result.drive.map(Number) : null;
    drive = d && d.length === 3 && d.every(Number.isFinite) ? d : [0, 0, 0];
    post({ type: 'eRef', value, drive });
    // "Drive to" is dimmed while the analysis finds no level the drive can reach (off the
    // spectrum, or forbidden by symmetry); a pending analysis leaves it as it was
    if (result && !result.error) controls.get('driveStep')?.wrap.classList.toggle('inactive', !(drive[2] > 0));
    // the scene's lanes glow at the partials the physics plays: the analysed levels
    highway.setLevels?.(value > 0 && result && result.energy ? { eRef: value, energy: result.energy, population: result.population } : null);
    // the plot's readout line shows the eRef in use; only a failure is reported here
    if (result && result.error) setStatus(`analysis failed: ${result.error}`, true);
  },
});

// ---------------------------------------------------------------- controls
const controls = new Map();  // key -> { set(value), wrap }

function formatValue(v, f) {
  if (f && f.int) return String(Math.round(v));
  return Math.abs(v) < 10 ? v.toFixed(3) : v.toFixed(2);
}

function addChoice(fs, key, name, labels, toValue, fromValue) {
  const wrap = document.createElement('label');
  wrap.className = 'choice';
  const span = document.createElement('span');
  span.textContent = name;
  const sel = document.createElement('select');
  labels.forEach((c, i) => sel.add(new Option(c, String(i))));
  sel.addEventListener('change', () => { setParam(key, toValue(+sel.value)); sel.blur(); });  // give the keys back to play
  wrap.title = helpFor(key);
  wrap.append(span, sel);
  fs.appendChild(wrap);
  controls.set(key, { wrap, sel, set: (v) => { sel.value = String(fromValue(v)); } });
}

function addToggle(fs, key) {
  const b = BOOLS[key];
  const wrap = document.createElement('label');
  wrap.className = 'toggle';
  const box = document.createElement('input');
  box.type = 'checkbox';
  const span = document.createElement('span');
  span.textContent = b.name;
  box.addEventListener('change', () => { setParam(key, box.checked ? 1 : 0); box.blur(); });
  wrap.title = helpFor(key);
  wrap.append(box, span);
  fs.appendChild(wrap);
  controls.set(key, { wrap, set: (v) => { box.checked = v >= 0.5; updateSyncState(key); } });
}

function addKnob(fs, key) {
  const f = FLOATS[key];
  const wrap = document.createElement('div');
  wrap.className = 'knob';
  const name = document.createElement('label');
  name.textContent = f.name + (f.label ? ` (${f.label})` : '');
  const range = document.createElement('input');
  range.type = 'range';
  range.min = '0';
  range.max = '1000';
  range.step = '1';
  const help = helpFor(key);
  wrap.title = help;
  range.title = help ? `${help}\n\nDouble-click: back to the default.` : 'Double-click: back to the default.';
  range.id = `p-${key}`;
  name.htmlFor = range.id;
  const num = document.createElement('input');
  num.type = 'text';
  num.inputMode = 'decimal';
  num.className = 'value';
  num.setAttribute('aria-label', `${f.name} value`);
  range.addEventListener('input', () => setParam(key, fromNormalised(f, +range.value / 1000), { fromSlider: true }));
  range.addEventListener('dblclick', () => setParam(key, f.def));
  num.addEventListener('change', () => {
    const v = parseFloat(num.value);
    if (Number.isFinite(v)) setParam(key, Math.min(f.hi, Math.max(f.lo, v)));
    else controls.get(key).set(params[key]);
    num.blur();
  });
  wrap.append(name, range, num);
  fs.appendChild(wrap);
  controls.set(key, {
    wrap,
    set: (v, fromSlider = false) => {
      if (!fromSlider) range.value = String(Math.round(toNormalised(f, v) * 1000));
      num.value = formatValue(v, f);
    },
  });
}

function buildControls() {
  const host = $('groups');
  for (const [title, ids] of GROUPS) {
    const fs = document.createElement('fieldset');
    fs.className = 'group';
    const lg = document.createElement('legend');
    lg.textContent = title;
    fs.appendChild(lg);
    for (const key of ids) {
      if (TARGETS.has(key)) addChoice(fs, key, CHOICE_NAMES[key], LFO_TARGETS, (i) => LFO_TARGET_IDS[i], (v) => Math.max(0, LFO_TARGET_IDS.indexOf(v)));
      else if (key in CHOICES) addChoice(fs, key, CHOICE_NAMES[key], CHOICES[key], (i) => i, (v) => v | 0);
      else if (key in RATIOS) addChoice(fs, key, RATIOS[key].name, LFO_RATIO_LABELS, (i) => LFO_RATIOS[i], ratioIndex);
      else if (key in STEPS) addChoice(fs, key, STEPS[key].name, DRIVE_STEP_LABELS, (i) => DRIVE_STEPS[i], (v) => Math.max(0, DRIVE_STEPS.indexOf(v)));
      else if (key in BOOLS) addToggle(fs, key);
      else addKnob(fs, key);
    }
    host.appendChild(fs);
  }

  const presetHost = $('presets');
  PRESETS.forEach((pr, i) => {
    const b = document.createElement('button');
    b.textContent = pr.name;
    b.title = `${pr.help}\n\nSets the potential, packet and readout; keeps LFO, gain and envelope.`;
    b.addEventListener('click', () => {
      params = applyPreset(params, i);
      refreshControls();
      paramsChanged();
    });
    presetHost.appendChild(b);
  });

  $('share').addEventListener('click', copyLink);
}

// ---------------------------------------------------------------- layer toggles
// Synth hides the panel (the piano stays), Scene hides the background canvas. Each is
// remembered in this browser and is not part of the link. showLayers() shows both (Reset all).
const layerSetters = [];
for (const [id, cls] of [['synthToggle', 'synth-hidden'], ['sceneToggle', 'scene-hidden']]) {
  const btn = $(id);
  let on = true;
  const show = (v) => {
    on = v;
    document.body.classList.toggle(cls, !on);
    btn.setAttribute('aria-pressed', String(on));
  };
  try { on = localStorage.getItem(id) !== '0'; } catch { /* no storage */ }
  show(on);
  const set = (v) => {
    show(v);
    try { localStorage.setItem(id, on ? '1' : '0'); } catch { /* no storage */ }
  };
  layerSetters.push(set);
  btn.addEventListener('click', () => {
    set(!on);
    btn.blur();  // give the keys back to play
  });
}
const showLayers = () => { for (const set of layerSetters) set(true); };

// ---------------------------------------------------------------- shareable link
// The settings live in the URL fragment (see encodeParams in params.js): kept up to
// date as you play, so the address bar is always a link to the current sound.
let linkTimer = null;
// The page's own address with the settings' fragment; no fragment at all for the
// opening settings (START, no transposition), so Reset all leaves a clean address.
// While the choir is on, Voices is its Mono and stays out of the link: the choir is not in
// the link, so voices=1 would only open the sound in Mono without it.
function linkUrl() {
  const q = new URLSearchParams(encodeLink(params, transpose, choir ? voicesDefault : voices, voicesDefault));
  for (const [k, v] of encodeScene(highway.settings)) q.set(k, v);  // the scene's look, what differs from its defaults
  const frag = q.toString();
  return frag === `v=${LINK_VERSION}` ? location.pathname + location.search : '#' + frag;
}
function scheduleLinkUpdate() {
  if (linkTimer !== null) clearTimeout(linkTimer);
  linkTimer = setTimeout(() => {
    linkTimer = null;
    try { history.replaceState(null, '', linkUrl()); } catch { /* sandboxed frame: no URL updates */ }
  }, 250);
}

async function copyLink() {
  const btn = $('share');
  try { history.replaceState(null, '', linkUrl()); } catch { /* ignore */ }
  const url = location.href;
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch { /* no clipboard permission */ }
  if (!ok) {
    const t = document.createElement('textarea');
    t.value = url;
    document.body.appendChild(t);
    t.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    t.remove();
  }
  const label = btn.textContent;
  btn.textContent = ok ? 'Link copied' : 'Copy failed: use the address bar';
  btn.blur();
  setTimeout(() => { btn.textContent = label; }, 1600);
}

function loadFromLink() {
  applyScene(decodeScene(location.hash));  // only when the link carries scene settings
  const v = decodeVoices(location.hash);
  if (v !== null) setVoices(v);  // only when the link carries voices
  const p = decodeParams(location.hash);
  if (!p) return false;
  params = p;
  setTranspose(decodeTranspose(location.hash));
  refreshControls();
  paramsChanged();
  return true;
}

// A synced LFO uses its ratio and ignores its rate; an unsynced one the reverse.
function updateSyncState(syncKey) {
  const b = BOOLS[syncKey];
  const on = params[syncKey] >= 0.5;
  controls.get(b.uses)?.wrap.classList.toggle('inactive', !on);
  controls.get(b.ignores)?.wrap.classList.toggle('inactive', on);
}

function refreshControls() {
  for (const [k, c] of controls) c.set(params[k]);
  updateVisibility();
}

// Hide knobs that do nothing in the current potential, mapping or output (SHOWN_WHEN).
function updateVisibility() {
  for (const [k, shown] of Object.entries(SHOWN_WHEN)) {
    const c = controls.get(k);
    if (c) c.wrap.hidden = !shown(params);
  }
  for (const k of ['lfoTarget', 'lfo2Target']) {
    const sel = controls.get(k)?.sel;
    if (!sel) continue;
    for (const [i, shown] of Object.entries(TARGET_SHOWN_WHEN)) {
      const opt = sel.options[+i];
      if (opt) opt.disabled = !shown(params);
    }
  }
}

function setParam(key, value, { fromSlider = false } = {}) {
  params[key] = roundParam(key, value);
  controls.get(key).set(params[key], fromSlider);
  if (key === 'potential' || key === 'mapping' || key === 'output') updateVisibility();
  paramsChanged();
}

function paramsChanged() {
  scheduleLinkUpdate();
  highway.setEnvelope(params);  // the note marks take the envelope's shape
  post({ type: 'params', values: packParams(params) });
  analysis.update(params);
  plotDirty = true;
}

// ---------------------------------------------------------------- audio
async function loadWasm() {
  const res = await fetch(new URL('./qs.wasm', import.meta.url));
  if (!res.ok) throw new Error(`qs.wasm: HTTP ${res.status} (run ./build.sh)`);
  return res.arrayBuffer();
}

async function startAudio() {
  if (ctx) {
    if (ctx.state !== 'running') await ctx.resume();
    updateAudioInfo();
    return;
  }
  if (startingAudio) return startingAudio;
  startingAudio = (async () => {
    if (!wasmBytes) throw new Error('qs.wasm is not loaded yet');
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    ctx.onstatechange = updateAudioInfo;
    const resumed = ctx.resume();  // inside the user gesture (a touch or pen tap only grants it at pointerup)
    await ctx.audioWorklet.addModule(new URL('./worklet.js', import.meta.url));
    node = new AudioWorkletNode(ctx, 'qs-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { wasmBytes: wasmBytes.slice(0) },
    });
    node.port.onmessage = onWorkletMessage;
    node.onprocessorerror = () => setStatus('audio processor error (see console)', true);
    masterGain = new GainNode(ctx, { gain: volume });
    node.connect(masterGain).connect(ctx.destination);
    // the spectrum on the lanes and the trees' heights, before the volume; the scene does
    // without it where there is no AnalyserNode
    try { highway.setAnalyser(node); } catch (err) { console.warn('no spectrum for the scene:', err); }
    node.port.postMessage({ type: 'params', values: packParams(params) });
    node.port.postMessage({ type: 'eRef', value: eRef, drive });
    sendVowel();
    sendChoirMix();
    sendChoirOctave();
    sendChoir();
    sendVoices();
    for (const m of pendingToWorklet.splice(0)) node.port.postMessage(m);
    await resumed;
    updateAudioInfo();
    enableMidi();
  })();
  try {
    await startingAudio;
  } catch (err) {
    setStatus(`audio failed to start: ${err.message}`, true);
    ctx = null; node = null;
  } finally {
    startingAudio = null;
  }
}

// Audio has no button of its own: the first click or key press anywhere starts it (see
// unlockAudio), and a song's Play / Pause is the song's alone.
function updateAudioInfo() {
  if (!ctx) return;
  $('audioInfo').textContent = `${ctx.sampleRate} Hz, ${ctx.state}` +
    (ctx.baseLatency ? `, base latency ${(ctx.baseLatency * 1000).toFixed(1)} ms` : '');
}

// Browsers let a page start audio only inside a user gesture, so the first click, tap
// or key press anywhere starts it. pointerdown and keydown come first; a touch or pen
// tap is only granted at pointerup, so that resumes the context pointerdown made.
const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'keydown', 'touchend'];
function unlockAudio(e) {
  if (ctx && ctx.state === 'running') {
    for (const type of UNLOCK_EVENTS) window.removeEventListener(type, unlockAudio, true);
    return;
  }
  if (!wasmBytes) return;
  if (audioWanted()) startAudio();
}
for (const type of UNLOCK_EVENTS) window.addEventListener(type, unlockAudio, true);

$('volume').value = String(volume);
$('volume').addEventListener('input', () => {
  volume = +$('volume').value;
  $('volumeValue').textContent = volume.toFixed(2);
  if (masterGain) masterGain.gain.setTargetAtTime(volume, ctx.currentTime, 0.02);
});
$('volumeValue').textContent = volume.toFixed(2);

// ---------------------------------------------------------------- snapshots
const received = [];
let lastSnap = null;
let plotDirty = true;

function onWorkletMessage(e) {
  const m = e.data;
  if (m.type === 'snapshot') {
    received.push(m.buffer);
  } else if (m.type === 'ready') {
    setStatus('');  // audioInfo shows the rate and that it runs
  } else if (m.type === 'error') {
    setStatus(`audio engine: ${m.message}`, true);
  }
}

const plot = new PlotView($('plot'));
{
  // Fade with envelope: on unless switched off before (this browser)
  let on = true;
  try { on = localStorage.getItem('plotFade') !== '0'; } catch { /* no storage */ }
  plot.fade = on;
  $('plotFade').checked = on;
  $('plotFade').addEventListener('change', () => {
    setPlotFade($('plotFade').checked);
    $('plotFade').blur();  // give the keys back to play
  });
}
function setPlotFade(on) {
  plot.fade = on;
  $('plotFade').checked = on;
  try { localStorage.setItem('plotFade', on ? '1' : '0'); } catch { /* no storage */ }
  plotDirty = true;
}
// the background scenery, drawn by the highway under its road (one animated background
// layer); its near edge is the piano's top, as the road's
const landscape = new Landscape($('highway'), $('piano'));

function frame() {
  if (received.length > 0) {
    for (const buf of received) landscape.push(buf);
    const newest = received[received.length - 1];
    plot.setSnapshot(newest);
    // return every buffer except the one the plot keeps
    for (const buf of received) if (buf !== newest) node?.port.postMessage({ type: 'recycle', buffer: buf }, [buf.buffer]);
    if (lastSnap) node?.port.postMessage({ type: 'recycle', buffer: lastSnap }, [lastSnap.buffer]);
    lastSnap = newest;
    received.length = 0;
    plotDirty = true;
    $('readout').textContent = readoutText(newest);
  }
  if (plotDirty) {
    plot.draw(params);
    plotDirty = false;
  }
  landscape.draw();  // at most 30 fps, and only when a snapshot arrived or the viewport or piano moved
  if (player.playing) $('songPos').textContent = `${player.position().toFixed(1)} / ${player.song.duration.toFixed(1)} s`;
  highway.draw(audioNow(), player);
  requestAnimationFrame(frame);
}
window.addEventListener('resize', () => { plotDirty = true; });

// ---------------------------------------------------------------- notes
// Live notes only (keys, mouse/touch, Web MIDI): song notes go straight to post().
// The highway times them on the audio clock, null until audio exists.
const audioNow = () => (ctx ? ctx.currentTime : null);

// Transposition: the one place a played note becomes the pitch that sounds, for
// live and song notes alike, so the engine, the lit keys and the highway agree. A
// note keeps the pitch it started at until its note-off, whatever changes meanwhile.
let transpose = clampTranspose(0, 0);
const soundingPitch = new Map();  // source -> Int16Array(128): played note -> pitch sounding (-1 none)
function toPitch(type, note, source) {
  if (!(note >= 0 && note < 128)) return note;
  let m = soundingPitch.get(source);
  if (!m) { m = new Int16Array(128).fill(-1); soundingPitch.set(source, m); }
  if (type === 'noteOn') return (m[note] = transposeNote(note, transposeSemitones(transpose)));
  const p = m[note];
  m[note] = -1;
  return p >= 0 ? p : transposeNote(note, transposeSemitones(transpose));
}
function forgetPitches() { for (const m of soundingPitch.values()) m.fill(-1); }
function setTranspose(t) {
  transpose = clampTranspose(t.key, t.oct);
  // song notes not yet posted to the worklet take the new shift on the highway too
  highway.setTranspose(transposeSemitones(transpose));
  const sign = (v) => (v > 0 ? `+${v}` : v < 0 ? `\u2212${-v}` : '0');
  $('transposeReset').textContent = `Key ${sign(transpose.key)}, Oct ${sign(transpose.oct)}`;
  $('keyDown').disabled = transpose.key <= TRANSPOSE.key.lo;
  $('keyUp').disabled = transpose.key >= TRANSPOSE.key.hi;
  $('octDown').disabled = transpose.oct <= TRANSPOSE.oct.lo;
  $('octUp').disabled = transpose.oct >= TRANSPOSE.oct.hi;
}
for (const [id, dKey, dOct] of [['keyDown', -1, 0], ['keyUp', 1, 0], ['octDown', 0, -1], ['octUp', 0, 1], ['transposeReset', 0, 0]]) {
  $(id).addEventListener('click', () => {
    setTranspose(id === 'transposeReset' ? { key: 0, oct: 0 } : { key: transpose.key + dKey, oct: transpose.oct + dOct });
    scheduleLinkUpdate();
    $(id).blur();  // give the keys back to play
  });
}

// A key starts audio, and resumes a context the browser left suspended.
const audioWanted = () => !ctx || ctx.state !== 'running';
function noteOn(note, velocity, source) {
  if (audioWanted()) startAudio();
  note = toPitch('noteOn', note, source);
  post({ type: 'noteOn', note, velocity, source });
  piano.setLit(note, true);
  highway.liveOn(note, audioNow());
}
function noteOff(note, source) {
  note = toPitch('noteOff', note, source);
  post({ type: 'noteOff', note, source });
  piano.setLit(note, false);
  highway.liveOff(note, audioNow());
}
function allNotesOff() {
  forgetPitches();
  midiHeld.clear();
  post({ type: 'allNotesOff' });
  piano.clearLit();
  highway.liveAllOff(audioNow());
}

const piano = new PianoKeyboard($('piano'), {
  lo: 36, hi: 96,
  noteOn: (n, v) => noteOn(n, v, 'ui'),
  noteOff: (n) => noteOff(n, 'ui'),
});
// Touch and pen taps grant user activation at pointerup, not at the pointerdown that
// played the note, so the context the first tap created may still be suspended.
for (const type of ['pointerup', 'touchend']) {
  $('piano').addEventListener(type, () => { if (ctx && audioWanted()) startAudio(); });
}
// The scene's renderer: WebGL2 (the full scene) or the plain 2D road, chosen with the
// header's renderer button and remembered in this browser. A canvas keeps the kind of
// context it was first given, so switching reloads the page (the link keeps the settings).
const RENDERER_KEY = 'qs.renderer';
let renderer2d = false;
try { renderer2d = localStorage.getItem(RENDERER_KEY) === '2d'; } catch { /* no storage */ }
const highway = new NoteHighway($('highway'), piano, { renderer: renderer2d ? '2d' : 'auto' });
{
  const btn = $('rendererToggle');
  const usingGL = !!highway.scene;
  // the label names what a click switches to
  btn.textContent = usingGL ? '▭ Use 2D' : renderer2d ? '◆ Use WebGL' : '▭ 2D only';
  btn.title = usingGL
    ? 'Now drawing the full WebGL scene. Click to switch to the plain 2D road (lighter on the graphics chip); the page reloads'
    : renderer2d ? 'Now drawing the plain 2D road. Click to switch to the full WebGL scene; the page reloads'
      : 'WebGL is not available here, so the plain 2D road is drawn';
  btn.disabled = !usingGL && !renderer2d;
  btn.addEventListener('click', () => {
    try { localStorage.setItem(RENDERER_KEY, usingGL ? '2d' : 'auto'); } catch { /* no storage: nothing to switch */ return; }
    location.reload();
  });
}
highway.setBackground(landscape);
const computerKeys = new ComputerKeyboard({
  noteOn: (n, v) => noteOn(n, v, 'keys'),
  noteOff: (n) => noteOff(n, 'keys'),
  onOctave: (base) => { $('octave').textContent = `keys A..K = ${noteName(base)}..${noteName(base + 12)}`; },
});
$('octave').textContent = `keys A..K = ${noteName(computerKeys.base)}..${noteName(computerKeys.base + 12)}`;
$('panic').addEventListener('click', () => { player.stop(); songStopped(); allNotesOff(); });

// ---------------------------------------------------------------- Web MIDI
let midiAccess = null;
async function enableMidi() {
  if (midiAccess) return;
  if (!navigator.requestMIDIAccess) {
    $('midi').textContent = 'MIDI: not available in this browser';
    return;
  }
  try {
    midiAccess = await navigator.requestMIDIAccess({ sysex: false });
  } catch (err) {
    $('midi').textContent = `MIDI: ${err.name === 'SecurityError' || err.name === 'NotAllowedError' ? 'permission denied' : err.message}`;
    return;
  }
  const attach = () => {
    const names = [];
    for (const input of midiAccess.inputs.values()) {
      input.onmidimessage = onMidiMessage;
      names.push(input.name);
    }
    $('midi').textContent = names.length ? `MIDI: ${names.join(', ')}` : 'MIDI: no inputs connected';
  };
  midiAccess.onstatechange = (e) => {
    // an unplugged controller sends no note-offs: release what it was holding
    if (e.port && e.port.type === 'input' && e.port.state === 'disconnected') {
      for (const n of midiHeld.get(e.port.id) || []) noteOff(n, 'midi');
      midiHeld.delete(e.port.id);
    }
    attach();
  };
  attach();
}

const BEND_RANGE = 2;        // semitones at full pitch-bend, the MIDI default
const midiHeld = new Map();  // MIDI input id -> Set of notes it holds
function onMidiMessage(e) {
  const [status, d1 = 0, d2 = 0] = e.data;
  const hi = status & 0xf0;
  const port = e.target && e.target.id;
  if (!midiHeld.has(port)) midiHeld.set(port, new Set());
  if (hi === 0x90 && d2 > 0) { midiHeld.get(port).add(d1); noteOn(d1, d2 / 127, 'midi'); }
  else if (hi === 0x80 || hi === 0x90) { midiHeld.get(port).delete(d1); noteOff(d1, 'midi'); }
  else if (hi === 0xb0 && (d1 === 120 || d1 === 123)) allNotesOff();
  else if (hi === 0xe0) {  // pitch bend: +-BEND_RANGE semitones, and the camera leans into it
    const v = Math.max(-1, Math.min(1, (((d2 << 7) | d1) - 8192) / 8192));
    post({ type: 'bend', semitones: v * BEND_RANGE });
    highway.setBend(v);
  }
}

// ---------------------------------------------------------------- choir
// The engine's sound through a formant voice (qs::Voice in the worklet). A song with
// a timeline sings its lyrics; otherwise, and for live playing, it holds the chosen
// vowel. Mix sets the note against the choir (0 the note alone, 1 the choir alone);
// Octave is where the choir sings, -1 (bass formants), unison, +1 or +2. Off by
// default (see README); all four settings are remembered per browser and are not
// part of the shareable link.
const CHOIR_MIX_DEFAULT = 0.5;
const CHOIR_OCTAVES = [[-1, '-1'], [0, 'Unison'], [1, '+1'], [2, '+2']];
const CHOIR_OCTAVE_DEFAULT = 1;
// The choir starts off on every load (not remembered); Vowel, Mix and Octave are.
let choir = false;
let vowel = 0;
let choirMix = CHOIR_MIX_DEFAULT;
let choirOctave = CHOIR_OCTAVE_DEFAULT;
try { localStorage.removeItem('choir'); } catch { /* no storage */ }  // remembered by earlier versions
try {
  const v = localStorage.getItem('vowel');
  if (v !== null && /^[0-9]$/.test(v) && +v < VOWELS.length) vowel = +v;
  const m = localStorage.getItem('choirMix');
  if (m !== null && m !== '' && Number.isFinite(+m) && +m >= 0 && +m <= 1) choirMix = +m;
  const o = localStorage.getItem('choirOctave');
  if (o !== null && CHOIR_OCTAVES.some(([k]) => String(k) === o)) choirOctave = +o;
} catch { /* no storage */ }
// sent when the node exists, and again when audio starts
function sendChoir() { if (node) node.port.postMessage({ type: 'choir', on: choir }); }
function sendVowel() { if (node) node.port.postMessage({ type: 'voiceVowel', index: vowel }); }
function sendChoirMix() { if (node) node.port.postMessage({ type: 'choirMix', value: choirMix }); }
function sendChoirOctave() { if (node) node.port.postMessage({ type: 'choirOctave', value: choirOctave }); }
// Mix and Octave look disabled while the choir is off, and can still be set
function showChoirControls() {
  $('choirMixLabel').classList.toggle('inactive', !choir);
  $('choirOctaveLabel').classList.toggle('inactive', !choir);
}
VOWELS.forEach((name, i) => $('vowel').add(new Option(name, String(i))));
CHOIR_OCTAVES.forEach(([k, name]) => $('choirOctave').add(new Option(name, String(k))));
$('vowel').value = String(vowel);
$('choirMix').value = String(choirMix);
$('choirOctave').value = String(choirOctave);
$('choir').checked = choir;
showChoirControls();
// The choir sings only what the mono engine plays: with 2 to 8 voices that is a song's
// melody, and the keys, piano and MIDI play plain. So turning the choir on switches to
// Mono, where every note sings, and turning it off gives back the voices it replaced,
// unless Voices was changed in between.
let voicesBeforeChoir = null;
$('choir').addEventListener('change', () => {
  choir = !!$('choir').checked;
  sendChoir();
  showChoirControls();
  if (choir && voices !== 1) {
    voicesBeforeChoir = voices;
    setVoices(1);
  } else if (!choir && voicesBeforeChoir !== null) {
    if (voices === 1) setVoices(voicesBeforeChoir);
    voicesBeforeChoir = null;
  }
  scheduleLinkUpdate();  // Voices leaves or rejoins the link with the choir
  $('choir').blur();  // give the keys back to play
});
function setChoirMix(v) {
  if (!(v >= 0 && v <= 1)) return;
  choirMix = v;
  sendChoirMix();
}
$('choirMix').addEventListener('input', () => setChoirMix(+$('choirMix').value));
$('choirMix').addEventListener('change', () => {
  setChoirMix(+$('choirMix').value);
  try { localStorage.setItem('choirMix', String(choirMix)); } catch { /* no storage */ }
  $('choirMix').blur();
});
$('choirMix').addEventListener('dblclick', () => {  // as every slider: back to the default
  $('choirMix').value = String(CHOIR_MIX_DEFAULT);
  setChoirMix(CHOIR_MIX_DEFAULT);
  try { localStorage.setItem('choirMix', String(choirMix)); } catch { /* no storage */ }
  $('choirMix').blur();
});
$('choirOctave').addEventListener('change', () => {
  const o = +$('choirOctave').value;
  if (!CHOIR_OCTAVES.some(([k]) => k === o)) return;
  choirOctave = o;
  try { localStorage.setItem('choirOctave', String(choirOctave)); } catch { /* no storage */ }
  sendChoirOctave();
  $('choirOctave').blur();
});
$('vowel').addEventListener('change', () => {
  const v = +$('vowel').value;
  if (!(v >= 0 && v < VOWELS.length)) return;
  vowel = v;
  try { localStorage.setItem('vowel', String(vowel)); } catch { /* no storage */ }
  sendVowel();
  $('vowel').blur();
});

// ---------------------------------------------------------------- voices
// How many notes sound at once (the plugin's Voices): Mono, the one engine with last-note
// priority, or 2 to 8 poly voices, where every part of a song plays (worklet.js, "Voices").
// Every load starts at the device's default (not remembered): Mono on a phone, which has
// no CPU for poly voices, otherwise VOICES_DEFAULT. A phone is a screen whose short side
// is under 600 CSS px (the screen, not the window, so a small desktop window keeps the
// default). A link carries Voices when it is not the opener's default.
const isPhone = (() => {
  try { return Math.min(screen.width, screen.height) < 600; } catch { return false; }
})();
const voicesDefault = isPhone ? 1 : VOICES_DEFAULT;
// The bar over the piano is for a computer keyboard (A..K, Z / X, Space, dropping a file),
// so a phone does without it. Its All notes off goes too: a touch on the piano releases
// itself (keyboard.js, pointercancel), Pause stops a song, and a MIDI controller's own
// All Notes Off (CC 120 / 123) still works.
$('keysBar').hidden = isPhone;
let voices = voicesDefault;
try { localStorage.removeItem('voices'); } catch { /* no storage */ }  // remembered by earlier versions
function sendVoices() { if (node) node.port.postMessage({ type: 'voices', value: voices }); }
function setVoices(v) {
  voices = clampVoices(v);
  $('voices').value = String(voices);
  sendVoices();
}
VOICE_CHOICES.forEach((name, i) => $('voices').add(new Option(name, String(i + 1))));
$('voices').value = String(voices);
// the plugin's text, then what it means for the songs (the plugin has none)
$('voicesLabel').title = `${helpFor('voices')}\n\nSongs: in Mono only the melody plays; with 2 to 8 voices every part plays, the melody on a voice of its own (the one the choir sings).`;
$('voices').addEventListener('change', () => {
  const v = +$('voices').value;
  if (v >= 1 && v <= VOICE_CHOICES.length) {
    voicesBeforeChoir = null;  // chosen by hand: turning the choir off leaves it
    setVoices(v);
    scheduleLinkUpdate();
  }
  $('voices').blur();  // give the keys back to play
});

// ---------------------------------------------------------------- MIDI file player
const songTimers = new Set();
const player = new SongPlayer({
  now: () => ctx.currentTime,
  post: (m) => {
    // each track keeps its own pitches, so a unison between two parts shifts like two notes
    if (m.type === 'noteOn' || m.type === 'noteOff') m.note = toPitch(m.type, m.note, typeof m.track === 'number' ? `${m.source}:${m.track}` : m.source);
    post(m);
    // the highway previews the song itself; it needs to know which notes carry which shift
    if (m.type === 'noteOn') highway.songOn(m.note, m.time);
    else if (m.type === 'cancel') highway.songCancel();
    // light the keys in time with the audio (in Mono a song's other parts do not sound)
    if ((m.type === 'noteOn' || m.type === 'noteOff') && typeof m.time === 'number' && !(voices === 1 && m.melody === false)) {
      const id = setTimeout(() => { songTimers.delete(id); piano.setLit(m.note, m.type === 'noteOn'); },
        Math.max(0, (m.time - ctx.currentTime) * 1000));
      songTimers.add(id);
    }
  },
  onEnd: () => { songEnded(); },
});

// The built-in songs come from tools/score_to_midi.py (or were written melody first): track
// 0 is the melody, which the choir sings. A loaded .mid names no melody.
const songList = SONGS.map((s) => {
  let voice;  // decoded on first play
  return { title: s.title, melodyTrack: 0, bytes: () => base64ToBytes(s.b64), voice: () => (voice !== undefined ? voice : (voice = decodeVoice(s.voice, VOICE_PALETTE, VOICE_TICK))) };
});

function fillSongSelect(selectIndex = 0) {
  const sel = $('song');
  sel.textContent = '';
  songList.forEach((s, i) => sel.add(new Option(s.title, String(i))));
  sel.value = String(selectIndex);
}

function addSongFile(file) {
  file.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    try {
      parseMidi(bytes);
    } catch (err) {
      $('songInfo').textContent = `${file.name}: ${err.message}`;
      return;
    }
    songList.push({ title: file.name, bytes: () => bytes });
    fillSongSelect(songList.length - 1);
    describeSong();
  });
}

function describeSong() {
  const s = songList[+$('song').value];
  if (!s) return;
  try {
    const song = parseMidi(s.bytes());
    $('songInfo').textContent = `${song.noteCount} notes, ${song.duration.toFixed(1)} s`;
  } catch (err) {
    $('songInfo').textContent = err.message;
  }
}

// Play / Pause: Pause stops the song at once and keeps its place, and Play picks it up
// there, unless another song was chosen, the song ended, or All notes off or Reset all
// stopped it. Only the song pauses: the keys, the piano and MIDI play on.
let playingIndex = -1;    // the song playing (the list may have moved on to another)
let pausedSong = null;    // { index, at }: the song Pause stopped and its seconds in
const PLAY = '▶ Play', PAUSE = '⏸ Pause';
// Two buttons do the same: one beside the song, and one at the top of the page, in reach
// on a phone and while the synth panel is hidden.
const PLAY_BUTTONS = ['play', 'playTop'];
const labelPlay = (text) => { for (const id of PLAY_BUTTONS) $(id).textContent = text; };
function songStopped() {
  for (const id of songTimers) clearTimeout(id);
  songTimers.clear();
  piano.clearLit();
  pausedSong = null;
  labelPlay(PLAY);
  $('songPos').textContent = '';
}

$('song').addEventListener('change', () => { describeSong(); $('song').blur(); });  // give the keys back to play
// What happens at a song's end: Once stops, Loop song repeats it, Play all moves on
// through the list. A change while a song plays applies at its end. Remembered per
// browser.
const SONG_MODES = { once: 'modeOnce', loop: 'modeLoop', all: 'modeAll' };  // mode -> radio id
let songMode = 'all';
try { const m = localStorage.getItem('songMode'); if (m in SONG_MODES) songMode = m; } catch { /* no storage */ }
function setSongMode(mode) {
  songMode = mode;
  for (const [m, id] of Object.entries(SONG_MODES)) $(id).checked = m === mode;
  player.setLoop(mode === 'loop');
  try { localStorage.setItem('songMode', mode); } catch { /* no storage */ }
}
for (const [mode, id] of Object.entries(SONG_MODES)) {
  $(id).addEventListener('change', () => { if ($(id).checked) setSongMode(mode); });
  $(id).addEventListener('click', () => $(id).blur());  // give the keys back to play
}
for (const [m, id] of Object.entries(SONG_MODES)) $(id).checked = m === songMode;
$('songFile').addEventListener('change', () => {
  for (const f of $('songFile').files) addSongFile(f);
  $('songFile').value = '';
  $('songFile').blur();
});
function startSong(index, startDelay = 0.1, from = 0) {
  const s = songList[index];
  if (!s) return false;
  let song;
  try { song = parseMidi(s.bytes()); } catch (err) { $('songInfo').textContent = err.message; return false; }
  song.voice = s.voice ? s.voice() : null;  // a loaded .mid has no timeline: the choir holds the live vowel
  if (Number.isInteger(s.melodyTrack)) song.melodyTrack = s.melodyTrack;
  allNotesOff();
  player.start(song, { loop: songMode === 'loop', startDelay, from });
  playingIndex = index;
  pausedSong = null;
  labelPlay(PAUSE);
  return true;
}

// Play all: when a song ends, select the next one (wrapping round) and start it
// after a short breath. A song that fails to parse is skipped.
const PLAY_ALL_GAP = 1.5;  // seconds between songs
function songEnded() {
  songStopped();
  if (songMode !== 'all' || !ctx || songList.length === 0) return;
  let next = +$('song').value;
  for (let tries = 0; tries < songList.length; ++tries) {
    next = (next + 1) % songList.length;
    $('song').value = String(next);
    describeSong();
    if (startSong(next, PLAY_ALL_GAP)) return;
  }
}

async function playOrPause() {
  if (player.playing) {
    const at = player.position(), { duration } = player.song;
    player.stop();
    songStopped();
    pausedSong = { index: playingIndex, at };
    $('songPos').textContent = `${at.toFixed(1)} / ${duration.toFixed(1)} s`;
    return;
  }
  await startAudio();
  if (!ctx) return;
  const i = +$('song').value;
  startSong(i, 0.1, pausedSong && pausedSong.index === i ? pausedSong.at : 0);
}
for (const id of PLAY_BUTTONS) $(id).addEventListener('click', playOrPause);

// Previous and next select the song before or after, wrapping round; while a song plays,
// the new one starts at once.
function stepSong(d) {
  if (songList.length === 0) return;
  const i = (+$('song').value + d + songList.length) % songList.length;
  $('song').value = String(i);
  describeSong();
  if (player.playing) { player.stop(); songStopped(); startSong(i); }
}
for (const [id, d] of [['prevSong', -1], ['nextSong', 1]]) {
  $(id).addEventListener('click', () => { stepSong(d); $(id).blur(); });  // give the keys back to play
}

// Reset all: the sound (START), transposition, Voices, the choir's Mix, Octave and Vowel,
// and every visual setting (the scene, the plot's fade, both layers shown, the WebGL
// renderer) go back to their defaults, the song and every note stop, and the address loses
// its fragment. Choir on or off and the song mode stay; with the choir on, Voices stays
// Mono and gives back the default when the choir goes off. Leaving the 2D renderer needs
// a fresh canvas, so from there Reset all reloads the page.
$('resetAll').addEventListener('click', () => {
  if (player.playing) { player.stop(); songStopped(); }
  allNotesOff();
  params = { ...START };
  setTranspose({ key: 0, oct: 0 });
  if (choir) { setVoices(1); voicesBeforeChoir = voicesDefault; } else { setVoices(voicesDefault); voicesBeforeChoir = null; }
  setChoirMix(CHOIR_MIX_DEFAULT);
  $('choirMix').value = String(CHOIR_MIX_DEFAULT);
  choirOctave = CHOIR_OCTAVE_DEFAULT;
  $('choirOctave').value = String(choirOctave);
  sendChoirOctave();
  vowel = 0;
  $('vowel').value = '0';
  sendVowel();
  try {
    localStorage.setItem('choirMix', String(choirMix));
    localStorage.setItem('choirOctave', String(choirOctave));
    localStorage.setItem('vowel', String(vowel));
  } catch { /* no storage */ }
  applyScene(defaultSettings());
  setPlotFade(true);
  showLayers();
  refreshControls();
  paramsChanged();  // rewrites the address: no fragment, as everything in it is back at its default
  $('resetAll').blur();
  if (renderer2d) {
    try { localStorage.setItem(RENDERER_KEY, 'auto'); } catch { return; }
    if (linkTimer !== null) { clearTimeout(linkTimer); linkTimer = null; }
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* sandboxed frame */ }
    location.reload();
  }
});

// Space plays or pauses the selected song, wherever the focus is, except while typing
// into a text field. Captured first and swallowed (keyup too), so a focused button or
// checkbox is not also pressed by it.
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey || ComputerKeyboard.typingInto(e)) return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) playOrPause();
}, true);
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && !ComputerKeyboard.typingInto(e)) { e.preventDefault(); e.stopPropagation(); }
}, true);

// drag and drop a .mid anywhere on the page
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dropping'); });
window.addEventListener('dragleave', (e) => { if (e.target === document.documentElement || !e.relatedTarget) document.body.classList.remove('dropping'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dropping');
  for (const f of e.dataTransfer?.files || []) if (/\.midi?$/i.test(f.name)) addSongFile(f);
});

// ---------------------------------------------------------------- boot
buildControls();
{
  // A shared link opens with its settings. Applied before the engine exists, so it
  // only sets params; starting the audio and the first analysis pick them up.
  const linked = decodeParams(location.hash);
  if (linked) params = linked;
  const linkedVoices = decodeVoices(location.hash);
  if (linkedVoices !== null) setVoices(linkedVoices);  // a link's voices; otherwise the default
  setTranspose(decodeTranspose(location.hash));
  applyScene(decodeScene(location.hash));  // a link's scene settings, if it has any; otherwise the viewer's own stay
  onSceneChange(scheduleLinkUpdate);
}
refreshControls();
window.addEventListener('hashchange', () => { loadFromLink(); });
fillSongSelect();
describeSong();
requestAnimationFrame(frame);

loadWasm().then((bytes) => {
  wasmBytes = bytes;
  analysisWorker.postMessage({ type: 'init', bytes: bytes.slice(0) });
  analysis.update(params);
  setStatus('ready: play a key or press Play');
}).catch((err) => {
  setStatus(`${err.message}. Serve web/ over http (see README), not file://`, true);
});

if (!navigator.requestMIDIAccess) $('midi').textContent = 'MIDI: not available in this browser';
