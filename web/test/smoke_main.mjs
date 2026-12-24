// Runs main.js under Node with a stub DOM, to catch load-time and wiring errors
// without a browser. Not a rendering test: canvases are stubs. It checks that:
//   - main.js and every module it imports load and boot;
//   - qs.wasm is fetched and the analysis worker protocol publishes an eRef;
//   - the first click anywhere builds the worklet node and sends params + eRef;
//   - a computer-keyboard key sends noteOn / noteOff with a velocity;
//   - a preset button changes params and re-runs analysis (0 published first);
//   - a snapshot from the real engine goes through the frame loop and is recycled;
//   - keys resume a context the browser suspended; Pause holds a song's place and Play picks it up;
//   - an unplugged MIDI input releases its notes; the song controls give focus back;
//   - the song mode (Once / Loop song / Play all) defaults to Play all, is remembered,
//     and decides what happens at a song's end;
//   - the Choir toggle (off on every load), Vowel, Mix (0.5) and Octave (+1); the last three are remembered
//     and reach the worklet, Mix and Octave dimmed while the choir is off; a song posts its choir timeline at its own times, untouched by
//     transposition, and Stop sends voiceClear;
//   - Voices (Mono, 2 to 8, 6 on every load) has the plugin's hover help, reaches the
//     worklet, and travels in the link when it is not the default; a link's voices are used.
//
//   Further runs of this file (SMOKE_STORED) boot with Mix, Octave and Voices already in
//   storage, valid and invalid, or as a phone (Voices starts at Mono), and check what the
//   controls and the worklet get.
//
//   node web/test/smoke_main.mjs      (run by node_test.mjs)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { instantiateQs, SNAP_HEADER } from '../qs-api.js';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasm = readFileSync(join(web, 'qs.wasm'));
let failures = 0;
const check = (c, what) => { console.log(`${c ? 'PASS' : 'FAIL'}  smoke: ${what}`); if (!c) failures++; };

// ---- a permissive fake element: records listeners, swallows everything else
const listeners = new Map();  // element -> { type: [fn] }
function fakeElement(id = '') {
  const classes = new Set();
  const classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on = !classes.has(c)) => { if (on) classes.add(c); else classes.delete(c); return on; } };
  const store = { id, value: '', textContent: '', dataset: {}, style: {}, children: [], files: [], classList };
  const target = function () {};
  const proxy = new Proxy(target, {
    get(_, prop) {
      if (prop in store) return store[prop];
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      if (prop === 'addEventListener') return (type, fn) => {
        const m = listeners.get(proxy) || {};
        (m[type] ??= []).push(fn);
        listeners.set(proxy, m);
      };
      if (prop === 'getContext') return () => (id === 'highway' ? highwayContext() : fakeElement());
      if (prop === 'appendChild' || prop === 'append' || prop === 'add') return (...xs) => { store.children.push(...xs); return xs[0]; };
      if (prop === 'getBoundingClientRect') return () => (id === 'piano' ? PIANO_RECT : { left: 0, top: 0, width: 10, height: 100 });
      if (prop === 'clientWidth') return 800;
      if (prop === 'clientHeight') return id === 'highway' ? 900 : 200;  // the highway covers an 800 x 900 viewport
      if (prop === 'contains') return () => true;
      if (prop === 'blur') return () => { store.blurs = (store.blurs || 0) + 1; };
      const f = fakeElement();
      store[prop] = f;
      return f;
    },
    set(_, prop, v) { store[prop] = v; return true; },
    apply() { return fakeElement(); },
  });
  return proxy;
}
// The note highway's 2D context records each filled path (its points) and rect
// with the fill style in force.
const PIANO_RECT = { left: 40, top: 700, width: 720, height: 110 };  // where the piano sits on screen
const hwRects = [];
const hwImages = [];  // sources drawn with drawImage, in order
function highwayContext() {
  const state = { fillStyle: '', globalAlpha: 1, shadowBlur: 0, shadowColor: '' };
  let pts = [];
  return new Proxy(state, {
    get(st, prop) {
      if (prop === 'fillRect') return (x, y, w, h) => hwRects.push({ x, y, w, h, style: st.fillStyle });
      if (prop === 'beginPath') return () => { pts = []; };
      if (prop === 'moveTo' || prop === 'lineTo') return (x, y) => { pts.push([x, y]); };
      if (prop === 'fill') return () => hwRects.push({ pts, style: st.fillStyle });
      if (prop === 'createLinearGradient') return () => ({ addColorStop() {} });
      if (prop === 'drawImage') return (img) => { hwImages.push(img); };
      if (prop in st) return st[prop];
      return () => {};
    },
    set(st, prop, v) { st[prop] = v; return true; },
  });
}
const byId = new Map();
const fire = (el, type, ev = {}) => Promise.all(((listeners.get(el) || {})[type] || []).map((fn) => fn({ preventDefault() {}, ...ev })));

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
// A shared link: the page must boot with these settings (checked below).
globalThis.location = { hash: '#v=1&potential=3&mapping=1&depth=2.2&lfoSync=1&lfoRatio=2', href: 'http://localhost:8765/#v=1', pathname: '', search: '' };
globalThis.history = { replaceState: (_s, _t, url) => { globalThis.location.hash = String(url); } };
const winListeners = {};
globalThis.addEventListener = (type, fn) => { (winListeners[type] ??= []).push(fn); };
globalThis.removeEventListener = (type, fn) => { winListeners[type] = (winListeners[type] || []).filter((f) => f !== fn); };
globalThis.document = {
  getElementById: (id) => { if (!byId.has(id)) byId.set(id, fakeElement(id)); return byId.get(id); },
  createElement: () => fakeElement(),
  elementFromPoint: () => null,
  body: fakeElement('body'),
  documentElement: fakeElement('html'),
};
globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
let frameFn = null;
globalThis.requestAnimationFrame = (fn) => { frameFn = fn; return 1; };
globalThis.fetch = async (url) => {
  if (!String(url).endsWith('/qs.wasm')) throw new Error(`unexpected fetch ${url}`);
  return { ok: true, arrayBuffer: async () => wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) };
};

// analysis worker: runs the real module code path (qs-api) in-process
const workerMessages = [];
globalThis.Worker = class {
  constructor(url, opts) {
    this.url = String(url);
    this.opts = opts;
    this.qs = null;
    this.backlog = [];
  }
  async postMessage(m) {
    workerMessages.push(m.type);
    if (m.type === 'init') {
      this.qs = await instantiateQs(m.bytes);
      for (const b of this.backlog.splice(0)) { workerMessages.pop(); this.postMessage(b); }
    } else if (m.type === 'analyse') {
      if (!this.qs) { this.backlog.push(m); return; }
      const r = this.qs.analyse(m.params);
      setTimeout(() => this.onmessage({ data: { type: 'result', id: m.id, ...r, ms: 1 } }), 0);
    }
  }
};

// audio: a fake context and node whose port records what main.js sends
const nodeMessages = [];
let audioCtx = null;
let nodePort = null;
globalThis.AudioContext = class {
  constructor() { this.state = 'suspended'; this.sampleRate = 48000; this.currentTime = 0; this.baseLatency = 0.005; this.destination = {}; audioCtx = this; }
  async resume() { this.resumes = (this.resumes || 0) + 1; if (!this.holdResume) this.state = 'running'; }
  async suspend() { this.state = 'suspended'; }
  get audioWorklet() { return { addModule: async (url) => { this.module = String(url); } }; }
};
globalThis.AudioWorkletNode = class {
  constructor(ctx, name, opts) {
    this.name = name;
    this.opts = opts;
    this.port = { postMessage: (m, transfer) => nodeMessages.push({ m, transfer }), onmessage: null };
    nodePort = this.port;
  }
  connect(x) { return x; }
};
globalThis.GainNode = class { constructor(ctx, o) { this.gain = { value: o.gain, setTargetAtTime() {} }; } connect(x) { return x; } };

const tick = () => new Promise((r) => setTimeout(r, 5));
const parseMidiFirst = (s) => { const { events } = midiModule.parseMidi(midiModule.base64ToBytes(s.b64)); return events.find((e) => e.type === 'noteOn'); };
const midiModule = await import('../midi.js');

// per-browser storage
const stored = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => { stored.set(k, String(v)); }, removeItem: (k) => { stored.delete(k); } },
});
// a run that boots with these already stored: { stored: {key: value}, mix, octave } (what the page should end up with)
const preStored = process.env.SMOKE_STORED ? JSON.parse(process.env.SMOKE_STORED) : null;
if (preStored) for (const [k, v] of Object.entries(preStored.stored)) stored.set(k, v);
// a phone: a 390 x 844 screen (main.js starts it in Mono)
if (preStored && preStored.phone) globalThis.screen = { width: 390, height: 844 };
// Web MIDI: two inputs
const midiInputs = new Map([['a', { id: 'a', name: 'Pad A' }], ['b', { id: 'b', name: 'Pad B' }]]);
let midiAccess = null;
navigator.requestMIDIAccess = async () => (midiAccess = { inputs: midiInputs, onstatechange: null });

// the page's NoteHighway, caught when main.js gives it its scenery (same module instance)
const { NoteHighway } = await import(pathToFileURL(join(web, 'highway.js')).href);
let pageHighway = null;
const setBackground = NoteHighway.prototype.setBackground;
NoteHighway.prototype.setBackground = function (bg) { pageHighway = this; return setBackground.call(this, bg); };

await import(pathToFileURL(join(web, 'main.js')).href);
for (let i = 0; i < 100 && !workerMessages.includes('analyse'); ++i) await tick();
await tick(); await tick();
check(workerMessages[0] === 'init' && workerMessages.includes('analyse'), `analysis worker got init then analyse (${workerMessages.join(',')})`);
// Booted from the link: barrier box, scan, depth 2.2 (the harmonic default would give eRef
// 0.9958). The page no longer prints the analysis; the eRef it published is checked below,
// where Start audio sends it to the engine.
check(!/error|fail/i.test(document.getElementById('status').textContent), `status: "${document.getElementById('status').textContent}"`);
check(document.getElementById('groups').children.length === 7, 'seven control groups built (Drive, and the LFO 1 and LFO 2 rows)');
check(document.getElementById('presets').children.length === 9, 'nine preset buttons');
const $ = (id) => document.getElementById(id);
if (preStored) {
  const { mix, octave, voices = 6 } = preStored;
  check($('choirMix').value === String(mix) && $('choirOctave').value === String(octave) && $('voices').value === String(voices) && $('choir').checked !== true,
    `stored ${JSON.stringify(preStored.stored)}: the controls open on Mix ${$('choirMix').value}, Octave ${$('choirOctave').value} and Voices ${$('voices').value} (want ${mix}, ${octave}, ${voices})`);
  for (const fn of [...(winListeners.pointerdown || [])]) fn({ target: {}, preventDefault() {} });  // the first click starts audio
  for (let i = 0; i < 50 && !nodePort; ++i) await tick();
  const sent = nodeMessages.map((x) => x.m);
  const m = sent.find((x) => x.type === 'choirMix'), o = sent.find((x) => x.type === 'choirOctave'), v = sent.find((x) => x.type === 'voices');
  check(m && m.value === mix && o && o.value === octave && v && v.value === voices,
    `stored ${JSON.stringify(preStored.stored)}: Start audio sends Mix ${m && m.value}, Octave ${o && o.value} and Voices ${v && v.value}`);
  check($('keysBar').hidden === !!preStored.phone,
    `stored ${JSON.stringify(preStored.stored)}: the keyboard help bar is ${preStored.phone ? 'hidden on a phone' : 'shown'}`);
  console.log(failures === 0 ? 'SMOKE PASS' : `SMOKE ${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
check($('modeAll').checked === true && $('modeOnce').checked === false && $('modeLoop').checked === false && !stored.has('songMode'),
  'song mode defaults to Play all');

check($('choir').checked === false && !stored.has('choir') && $('vowel').value === '0' && $('vowel').children.length === 5 &&
  $('vowel').children.map((o) => o.text).join(',') === 'ah,eh,ee,oh,oo', 'Choir defaults to off, Vowel offers ah eh ee oh oo and starts on ah');
check($('choirMix').value === '0.5' && $('choirOctave').value === '1' && $('choirOctave').children.map((o) => `${o.value}:${o.text}`).join(',') === '-1:-1,0:Unison,1:+1,2:+2' &&
  !stored.has('choirMix') && !stored.has('choirOctave') && $('choirMixLabel').classList.contains('inactive') && $('choirOctaveLabel').classList.contains('inactive'),
  'Mix defaults to 0.5 and Octave (-1, Unison, +1, +2) to +1, both dimmed while the choir is off');
{
  const { HELP } = await import('../help.js');
  const title = $('voicesLabel').title;
  check($('voices').value === '6' && $('voices').children.map((o) => `${o.value}:${o.text}`).join(',') === '1:Mono,2:2,3:3,4:4,5:5,6:6,7:7,8:8' &&
    !stored.has('voices') && title.startsWith(HELP.voices) && /Songs: in Mono only the melody plays/.test(title),
    "Voices offers Mono and 2 to 8 and defaults to 6, with the plugin's hover help and a line on what it means for songs");
}

// the first pointerdown anywhere on the page starts audio (main.js unlockAudio)
for (const fn of [...(winListeners.pointerdown || [])]) fn({ target: {}, preventDefault() {} });
for (let i = 0; i < 50 && !nodePort; ++i) await tick();
check(nodePort !== null && /48000 Hz/.test($('audioInfo').textContent),
  'the first click anywhere creates the worklet node');
const types = nodeMessages.map((x) => x.m.type);
check(types[0] === 'params' && types[1] === 'eRef' && Math.abs(nodeMessages[1].m.value - 0.2208) < 1e-3, `node got params then eRef (${types.join(',')}, eRef ${nodeMessages[1] && nodeMessages[1].m.value})`);
check(nodeMessages[0].m.values[0] === 3 && nodeMessages[0].m.values[1] === 1 && Math.abs(nodeMessages[0].m.values[4] - 2.2) < 1e-6 && nodeMessages[0].m.values[14] === 1 && nodeMessages[0].m.values[15] === 2,
  'the engine received the linked settings (barrier box, scan, depth 2.2, LFO 1 synced at x2)');
check(nodeMessages[0].m.values instanceof Float64Array && nodeMessages[0].m.values.length === 36, 'params message is a Float64Array(36)');
check(Array.isArray(nodeMessages[1].m.drive) && nodeMessages[1].m.drive.length === 3 && nodeMessages[1].m.drive.every(Number.isFinite),
  `the eRef message carries the drive pair (${JSON.stringify(nodeMessages[1].m.drive)})`);
check(types[2] === 'voiceVowel' && nodeMessages[2].m.index === 0 && types[3] === 'choirMix' && nodeMessages[3].m.value === 0.5 &&
  types[4] === 'choirOctave' && nodeMessages[4].m.value === 1 && types[5] === 'choir' && nodeMessages[5].m.on === false,
  `after params and eRef, the node gets the live vowel, the choir's mix (0.5) and octave (+1), then the choir state (${types.slice(2, 6).join(',')})`);
check(types[6] === 'voices' && nodeMessages[6].m.value === 6, `then the voices (${types[6]} ${nodeMessages[6] && nodeMessages[6].m.value})`);

for (const fn of winListeners.keydown || []) fn({ code: 'KeyA', repeat: false, target: {}, preventDefault() {} });
for (const fn of winListeners.keyup || []) fn({ code: 'KeyA', target: {}, preventDefault() {} });
const notes = nodeMessages.filter((x) => x.m.type === 'noteOn' || x.m.type === 'noteOff').map((x) => x.m);
check(notes.length === 2 && notes[0].note === 60 && notes[0].velocity === 0.8 && notes[1].type === 'noteOff', 'key A plays C4 (noteOn 60, then noteOff)');
{
  // a select focused without a change event (its label clicked): a piano key plays and
  // leaves it, without type-ahead; other keys still reach the select
  const sel = { tagName: 'SELECT', blurs: 0, blur() { this.blurs++; } };
  const key = (type, code) => { let prevented = false; for (const fn of winListeners[type] || []) fn({ code, repeat: false, target: sel, preventDefault() { prevented = true; } }); return prevented; };
  const at = nodeMessages.length;
  const prevented = key('keydown', 'KeyE');
  key('keyup', 'KeyE');
  const other = key('keydown', 'KeyQ');
  const sent = nodeMessages.slice(at).map((x) => x.m).filter((m) => m.type === 'noteOn' || m.type === 'noteOff');
  check(prevented && sel.blurs === 1 && sent.length === 2 && sent[0].note === 63 && !other,
    `key E on a focused select plays D#4, blurs the select and stops its type-ahead; key Q is left to the select (${sent.map((m) => `${m.type}:${m.note}`).join(',')})`);
}

const before = nodeMessages.length;
const presetButtons = document.getElementById('presets').children;
await fire(presetButtons[1], 'click');
await tick(); await tick();
const after = nodeMessages.slice(before).map((x) => x.m);
check(after[0].type === 'params' && after[0].values[0] === 1 && after.some((m) => m.type === 'eRef' && m.value === 0 && m.drive.every((v) => v === 0)),
  'Square well preset sends params and publishes 0 (and no drive pair) while pending');
for (let i = 0; i < 60; ++i) await tick();  // debounce 150 ms + analysis
const last = nodeMessages.filter((x) => x.m.type === 'eRef').at(-1).m.value;
check(Math.abs(last - 0.518225707381) < 1e-9, `Square well eRef published after the debounce (${last})`);

// one snapshot from the real engine through the frame loop
const qs = await instantiateQs(wasm);
const eng = qs.createEngine(512);
eng.prepare(48000, 128);
eng.setParams({ ...Object.fromEntries(Object.entries((await import('../params.js')).DEFAULTS)) });
eng.noteOn(220, 0.8);
const l = new Float32Array(128), r = new Float32Array(128);
eng.process(l, r, 128);
const snaps = [eng.snapshot(), eng.snapshot()].map((s) => { const b = new Float32Array(SNAP_HEADER + 4 * 1024); b.set(s); return b; });
for (const s of snaps) nodePort.onmessage({ data: { type: 'snapshot', buffer: s, count: SNAP_HEADER + 4 * 512 } });
const nBefore = nodeMessages.length;
const hw = pageHighway;
const scenery = hw && hw.background;
const sceneryVersion = scenery ? scenery.version : -1;
hwImages.length = 0;
frameFn(0);
const recycled = nodeMessages.slice(nBefore).filter((x) => x.m.type === 'recycle');
check(recycled.length === 1 && recycled[0].transfer.length === 1, 'frame loop draws the newest snapshot and recycles the other');
check(/^t \d+\.\d+ +norm 1\.0000/.test(document.getElementById('readout').textContent), `readout: "${document.getElementById('readout').textContent}"`);
// the scenery is one background layer with the road: a new snapshot gives it a new picture,
// which the highway draws first in its frame, under the road's lanes
check(!!scenery && scenery.version > sceneryVersion && hwImages[0] === scenery.canvas && hwImages[1] === hw.lanes && hw.bgVersion === scenery.version,
  `the highway draws the new scenery picture under its road (version ${sceneryVersion} -> ${scenery && scenery.version}, ${hwImages.length} images drawn)`);

// ---- note highway: a held key grows a note from the piano's top edge that recedes on
// release; a song's notes come down the road and reach their keys as they sound;
// transposition moves them to the keys that sound
{
  const { keyLayout } = await import('../keyboard.js');
  const { TRAVEL, songNotes } = await import('../highway.js');
  const { SONGS } = await import('../songs.js');
  const { parseMidi, base64ToBytes } = await import('../midi.js');
  const L = keyLayout(36, 96), PX = PIANO_RECT.left, PW = PIANO_RECT.width, NEAR = PIANO_RECT.top;
  // each note's face towards the viewer is the one path in a key colour
  const BAR = new Set(['#d93a4b', '#f2c35b', '#ffd6db', '#fff1cc']);
  const LIT = new Set(['#ffd6db', '#fff1cc']);
  const bars = () => hwRects.filter((r) => r.pts && BAR.has(r.style));
  const press = (type, code = 'KeyA') => { for (const fn of winListeners[type] || []) fn({ code, repeat: false, target: {}, preventDefault() {} }); };
  const laneX = (n) => { const i = n - 36, w = L.width[i] * PW; return PX + L.left[i] * PW + (L.black[i] ? 0.06 : 0.1) * w; };
  const atKey = (n) => bars().some((r) => Math.abs(r.pts[0][0] - laneX(n)) < 1e-9 && r.pts[0][1] === NEAR);
  const frame = (now) => { audioCtx.currentTime = now; hwRects.length = 0; frameFn(0); };

  audioCtx.currentTime = 5;
  press('keydown');
  frame(6);
  const held = bars(), face = held[0] && held[0].pts;
  const x60r = PX + L.left[24] * PW + 0.9 * L.width[24] * PW;
  check(held.length === 1 && face.length === 3 && Math.abs(face[0][0] - laneX(60)) < 1e-9 && Math.abs(face[2][0] - x60r) < 1e-9 && face[0][1] === NEAR && face[2][1] === NEAR && face[1][1] < NEAR && LIT.has(held[0].style),
    `held C4 glows on the piano's top edge exactly over its key (${JSON.stringify(face)}, key ${laneX(60).toFixed(3)}..${x60r.toFixed(3)})`);
  press('keyup');
  frame(6.5);
  const gone = bars();
  check(gone.length === 1 && gone[0].pts[0][1] < NEAR && !LIT.has(gone[0].style), 'released, it detaches from the key and recedes');
  frame(6 + TRAVEL + 0.1);
  check(bars().length === 0, 'and is gone after it has travelled to the far end');

  // The list opens on One Horse Open Sleigh. These checks play Greensleeves, one
  // part, so the notes posted match the file's note-ons one to one.
  check(document.getElementById('song').value === '0' && SONGS[0].file.endsWith('/one_horse_open_sleigh.mid'),
    `the song list opens on One Horse Open Sleigh (${SONGS[0].title})`);
  const ONE_PART = SONGS.findIndex((x) => x.file.endsWith('/greensleeves_familiar.mid'));
  document.getElementById('song').value = String(ONE_PART);
  const t0 = audioCtx.currentTime + 0.1;  // SongPlayer's default start delay
  await fire(document.getElementById('play'), 'click');
  const evOn = parseMidi(base64ToBytes(SONGS[ONE_PART].b64)).events.filter((e) => e.type === 'noteOn');
  const sn = songNotes(parseMidi(base64ToBytes(SONGS[ONE_PART].b64)));
  frame(t0 - 0.05);
  const ahead = (now) => { let n = 0; for (let i = 0; i < sn.count; ++i) if (t0 + sn.end[i] > now && t0 + sn.start[i] < now + TRAVEL) n++; return n; };
  // everything is left behind: a song note appears at its key when it sounds and travels away
  const behind = (now) => { let n = 0; for (let i = 0; i < sn.count; ++i) if (t0 + sn.start[i] <= now && now - (t0 + sn.end[i]) < TRAVEL) n++; return n; };
  check(ahead(t0 - 0.05) > 3 && bars().length === 0, `song: before it starts, nothing is on the road yet (${bars().length} peaks; ${ahead(t0 - 0.05)} notes due)`);
  frame(t0 + evOn[0].time);
  check(atKey(evOn[0].note), 'the first song note reaches its key exactly when it sounds');
  audioCtx.currentTime = t0 + 1;
  for (let i = 0; i < 8; ++i) await tick();  // the scheduler runs every 25 ms
  frame(t0 + 1);
  check(bars().length === behind(t0 + 1) && behind(t0 + 1) > 0, `1 s in: ${bars().length} peaks on the road for ${behind(t0 + 1)} notes played so far`);
  await fire(document.getElementById('play'), 'click');  // Pause
  frame(t0 + 1.1);
  check(bars().length > 0 && bars().length === behind(t0 + 1.1), `Pause leaves what was played on the road, receding (${bars().length} peaks)`);

  // ---- transposition: Key + twice, then Oct - while the note is held
  const sent = () => nodeMessages.map((x) => x.m).filter((m) => m.type === 'noteOn' || m.type === 'noteOff');
  const n0 = sent().length;
  await fire(document.getElementById('keyUp'), 'click');
  await fire(document.getElementById('keyUp'), 'click');
  press('keydown');
  await fire(document.getElementById('octDown'), 'click');
  press('keyup');
  press('keydown');
  press('keyup');
  const tr = sent().slice(n0).map((m) => `${m.type}:${m.note}`).join(',');
  check(tr === 'noteOn:62,noteOff:62,noteOn:50,noteOff:50', `Key +2 plays A as D4; a held note keeps its pitch across Oct - (${tr})`);
  const label = document.getElementById('transposeReset').textContent;
  check(label === 'Key +2, Oct −1', `transpose readout: "${label}"`);
  for (let i = 0; i < 70; ++i) await tick();  // the link updates 250 ms after a change
  check(/(^|&|#)tk=2(&|$)/.test(location.hash) && /(^|&)to=-1(&|$)/.test(location.hash), `the link carries the transposition (${location.hash})`);
  // a song under Key +2, Oct -1 sounds 10 semitones down and leaves from those keys
  await fire(document.getElementById('panic'), 'click');  // forget the paused place, so Play starts over
  const firstSong = nodeMessages.length;
  audioCtx.currentTime = 50;
  await fire(document.getElementById('play'), 'click');
  const songOn = nodeMessages.slice(firstSong).map((x) => x.m).filter((m) => m.type === 'noteOn' && m.source === 'song');
  check(songOn.length > 0 && songOn.every((m, i) => m.note === evOn[i].note - 10), `song notes posted transposed (${songOn.map((m) => m.note).join(',')} from ${evOn.slice(0, songOn.length).map((e) => e.note).join(',')})`);
  frame(50.1 + evOn[0].time);
  check(atKey(evOn[0].note - 10), 'the sounding song note leaves from the transposed key');
  await fire(document.getElementById('play'), 'click');  // Stop
  await fire(document.getElementById('transposeReset'), 'click');
  check(document.getElementById('transposeReset').textContent === 'Key 0, Oct 0', 'the readout button resets the transposition');

  // ---- Key + while a song plays: notes already posted keep their pitch (note-offs
  // included), later ones are a semitone up, on the road as in the engine
  const mid = nodeMessages.length;
  audioCtx.currentTime = 100;
  await fire(document.getElementById('play'), 'click');  // t0 = 100.1; posted up to 100.3
  const songT0 = 100.1;
  await fire(document.getElementById('keyUp'), 'click');
  const later = evOn.findIndex((e) => songT0 + e.time > 100.45);
  frame(songT0 + evOn[0].time);
  const oldKey = atKey(evOn[0].note);
  audioCtx.currentTime = songT0 + evOn[later].time;
  for (let i = 0; i < 12; ++i) await tick();  // let the scheduler run
  frame(songT0 + evOn[later].time);
  const newKey = atKey(evOn[later].note + 1);
  check(oldKey && newKey, `road: the already-posted note leaves its own key, a later one the key a semitone up (${oldKey}, ${newKey})`);
  const songMsgs = nodeMessages.slice(mid).map((x) => x.m).filter((m) => m.source === 'song' && (m.type === 'noteOn' || m.type === 'noteOff'));
  const ons = songMsgs.filter((m) => m.type === 'noteOn');
  const firstOff = songMsgs.find((m) => m.type === 'noteOff');
  const pitchesOk = ons.every((m, i) => m.note === (m.time < 100.45 ? evOn[i].note : evOn[i].note + 1));
  check(ons.length > later && pitchesOk && firstOff && firstOff.note === evOn[0].note,
    `engine: notes posted before Key + keep their pitch, later ones are +1, the sounding note's note-off keeps its pitch (${ons.map((m) => m.note).join(',')}; off ${firstOff && firstOff.note})`);
  await fire(document.getElementById('play'), 'click');  // Stop
  await fire(document.getElementById('transposeReset'), 'click');
}

// ---- focus: the song controls hand the keys back after use
await fire($('song'), 'change');
await fire($('songFile'), 'change');
await fire($('modeAll'), 'click');
check($('song').blurs >= 1 && $('songFile').blurs >= 1 && $('modeAll').blurs >= 1, 'choosing a song, loading a file or clicking a song mode blurs the control');

// ---- audio resume: keys resume a context the browser suspended
{
  const press = (code = 'KeyA') => {
    for (const fn of winListeners.keydown || []) fn({ code, repeat: false, target: {}, preventDefault() {} });
    for (const fn of winListeners.keyup || []) fn({ code, target: {}, preventDefault() {} });
  };
  check(audioCtx.state === 'running', 'audio is running');
  // a touch tap's pointerdown has no user activation: the browser keeps the context suspended
  audioCtx.state = 'suspended';
  audioCtx.holdResume = true;
  const r1 = audioCtx.resumes;
  press(); await tick();
  check(audioCtx.resumes === r1 + 1, 'a key tries to resume a context the browser left suspended');
  audioCtx.holdResume = false;
  await fire($('piano'), 'pointerup'); await tick();
  check(audioCtx.state === 'running', 'the tap\'s pointerup on the piano resumes it');
}

// ---- Web MIDI: unplugging an input releases only its notes
{
  check(!!midiAccess && typeof midiInputs.get('a').onmidimessage === 'function' && /Pad A, Pad B/.test($('midi').textContent), `MIDI inputs attached ("${$('midi').textContent}")`);
  const from = (id, data) => midiInputs.get(id).onmidimessage({ data, target: midiInputs.get(id) });
  const at = nodeMessages.length;
  from('a', [0x90, 64, 100]);
  from('b', [0x90, 67, 100]);
  for (const fn of winListeners.keydown || []) fn({ code: 'KeyA', repeat: false, target: {}, preventDefault() {} });
  const unplug = nodeMessages.length;
  const pad = midiInputs.get('a');
  midiInputs.delete('a');
  midiAccess.onstatechange({ port: { id: 'a', type: 'input', state: 'disconnected' } });
  const released = nodeMessages.slice(unplug).map((x) => x.m).map((m) => `${m.type}:${m.note ?? ''}`).join(',');
  check(released === 'noteOff:64' && $('midi').textContent === 'MIDI: Pad B', `unplugging Pad A releases its note only (${released}; "${$('midi').textContent}")`);
  from('b', [0x80, 67, 0]);
  for (const fn of winListeners.keyup || []) fn({ code: 'KeyA', target: {}, preventDefault() {} });
  midiInputs.set('a', pad);
  check(nodeMessages.slice(at).filter((x) => x.m.type === 'noteOn').length === 3, 'three notes were played');
}

// ---- choir: remembered, sent to the worklet; a song sings its timeline
{
  const { SONGS, VOICE_PALETTE, VOICE_TICK } = await import('../songs.js');
  const { decodeVoice } = await import('../voice.js');
  const tl = decodeVoice(SONGS[0].voice, VOICE_PALETTE, VOICE_TICK);
  const at = nodeMessages.length;
  const voicesBefore = $('voices').value;
  $('choir').checked = true;
  await fire($('choir'), 'change');
  const monoSent = nodeMessages.slice(at).map((x) => x.m).some((m) => m.type === 'voices' && m.value === 1);
  check(voicesBefore !== '1' && $('voices').value === '1' && !stored.has('voices') && monoSent,
    `Choir on switches Voices from ${voicesBefore} to Mono, so every note sings`);
  for (let i = 0; i < 70; ++i) await tick();  // the link updates 250 ms after a change
  check(!/voices=/.test(String(location.hash)), `the choir's Mono stays out of the link (${location.hash})`);
  $('vowel').value = '2';
  await fire($('vowel'), 'change');
  const lit = !$('choirMixLabel').classList.contains('inactive') && !$('choirOctaveLabel').classList.contains('inactive');
  $('choirMix').value = '0.8';
  await fire($('choirMix'), 'input');
  const live = nodeMessages.slice(at).map((x) => x.m).filter((m) => m.type === 'choirMix');
  const unstored = !stored.has('choirMix');
  await fire($('choirMix'), 'change');
  $('choirOctave').value = '-1';
  await fire($('choirOctave'), 'change');
  const sent = nodeMessages.slice(at).map((x) => x.m);
  check(!stored.has('choir') && stored.get('vowel') === '2' && sent.some((m) => m.type === 'choir' && m.on === true) &&
    sent.some((m) => m.type === 'voiceVowel' && m.index === 2) && $('choir').blurs >= 1 && $('vowel').blurs >= 1,
    'Choir on and Vowel ee are sent to the worklet and give the keys back; Vowel is remembered, Choir is not');
  check(lit && live.length === 1 && live[0].value === 0.8 && unstored && stored.get('choirMix') === '0.8' && stored.get('choirOctave') === '-1' &&
    sent.some((m) => m.type === 'choirOctave' && m.value === -1) && $('choirMix').blurs >= 1 && $('choirOctave').blurs >= 1 &&
    !/choir|mix/i.test(String(location.hash)),
    'with the choir on, Mix and Octave are lit; Mix 0.8 is sent while dragging and remembered on release, Octave -1 is remembered and sent, both give the keys back and stay out of the link');
  await fire($('choirMix'), 'dblclick');
  check($('choirMix').value === '0.5' && stored.get('choirMix') === '0.5' && nodeMessages.at(-1).m.type === 'choirMix' && nodeMessages.at(-1).m.value === 0.5,
    'double-clicking Mix resets it to 0.5');
  $('choirOctave').value = '1';
  await fire($('choirOctave'), 'change');
  // a song under Key +2 sings the same frames at t0 + t
  await fire($('keyUp'), 'click');
  await fire($('keyUp'), 'click');
  $('song').value = '0';
  audioCtx.currentTime = 150;
  const s0 = nodeMessages.length;
  await fire($('play'), 'click');
  audioCtx.currentTime = 151;
  for (let i = 0; i < 8; ++i) await tick();
  const msgs = nodeMessages.slice(s0).map((x) => x.m);
  const batches = msgs.filter((m) => m.type === 'voiceFrames');
  const times = batches.flatMap((m) => Array.from(m.times));
  const fr = batches.flatMap((m) => Array.from(m.frames));
  const n = times.length;
  const iClear = msgs.findIndex((m) => m.type === 'voiceClear'), iFrames = msgs.findIndex((m) => m.type === 'voiceFrames');
  check(iClear >= 0 && iClear < iFrames && n > 3 && times.every((t, k) => t === 150.1 + tl.times[k]) && fr.every((v, i) => v === tl.frames[i]) &&
    msgs.some((m) => m.type === 'noteOn' && m.note !== parseMidiFirst(SONGS[0]).note && m.note === parseMidiFirst(SONGS[0]).note + 2),
    `Play: voiceClear, then the song's choir frames at t0 + t, untransposed under Key +2 (${n} frames in the first 1.3 s)`);
  const st = nodeMessages.length;
  await fire($('play'), 'click');  // Pause, 0.9 s into the song
  const after = nodeMessages.slice(st).map((x) => x.m.type);
  check(after.join(',').startsWith('voiceClear,cancel,allNotesOff') && $('play').textContent === '▶ Play' && $('songPos').textContent.startsWith('0.9 / '),
    `Pause: ${after.join(',')}, the button says Play and the place stays shown (${$('songPos').textContent})`);
  // Play picks the song up where it was paused: the next note at its place after 160.1 s
  const first = midiModule.parseMidi(midiModule.base64ToBytes(SONGS[0].b64)).events.find((e) => e.type === 'noteOn' && e.time >= 0.9);
  audioCtx.currentTime = 160;
  const rs = nodeMessages.length;
  await fire($('play'), 'click');  // Play: resume
  const resumed = nodeMessages.slice(rs).map((x) => x.m).find((m) => m.type === 'noteOn' && m.source === 'song');
  check($('play').textContent === '⏸ Pause' && resumed && Math.abs(resumed.time - (160.1 + first.time - 0.9)) < 1e-6,
    `Play after Pause resumes at 0.9 s: the next note at ${resumed && resumed.time.toFixed(3)} (want ${(160.1 + first.time - 0.9).toFixed(3)})`);
  check($('playTop').textContent === '⏸ Pause', 'the top button says Pause while a song plays');
  await fire($('playTop'), 'click');  // Pause again, from the top of the page
  check($('playTop').textContent === '▶ Play' && $('play').textContent === '▶ Play', 'the top button pauses, and both buttons say Play');
  await fire($('playTop'), 'click');  // Play
  check($('playTop').textContent === '⏸ Pause' && $('play').textContent === '⏸ Pause', 'the top button plays, and both buttons say Pause');
  await fire($('play'), 'click');  // Pause again
  await fire($('panic'), 'click');  // All notes off forgets the place
  check($('play').textContent === '▶ Play' && $('songPos').textContent === '', 'All notes off forgets a paused song');
  await fire($('transposeReset'), 'click');
  $('choir').checked = false;
  await fire($('choir'), 'change');
  check(!stored.has('choir') && $('choirMixLabel').classList.contains('inactive') && $('choirOctaveLabel').classList.contains('inactive'),
    'Choir off: Mix and Octave are dimmed again');
  check($('voices').value === voicesBefore, `Choir off gives Voices back (${voicesBefore})`);
  // Voices picked by hand while the choir is on stays when the choir goes off
  $('choir').checked = true;
  await fire($('choir'), 'change');
  $('voices').value = '3';
  await fire($('voices'), 'change');
  $('choir').checked = false;
  await fire($('choir'), 'change');
  check($('voices').value === '3', 'Voices chosen while the choir is on stays when it goes off');
  $('voices').value = voicesBefore;
  await fire($('voices'), 'change');
}

// ---- song mode: what happens at the end of a song
{
  const { parseMidi, base64ToBytes } = await import('../midi.js');
  const { SONGS } = await import('../songs.js');
  const song = parseMidi(base64ToBytes(SONGS[0].b64));
  const songOns = (since) => nodeMessages.slice(since).map((x) => x.m).filter((m) => m.type === 'noteOn' && m.source === 'song');
  const wait = async (n = 10) => { for (let i = 0; i < n; ++i) await tick(); };
  const choose = async (id) => { $(id).checked = true; await fire($(id), 'change'); };
  let now = 200;
  const playFirst = async () => {
    $('song').value = '0';
    audioCtx.currentTime = now;
    await fire($('play'), 'click');
    return now + 0.1;  // the player's start delay
  };

  await choose('modeOnce');
  check(stored.get('songMode') === 'once' && $('modeOnce').checked && !$('modeAll').checked, 'choosing Once is remembered');
  let t0 = await playFirst();
  audioCtx.currentTime = t0 + song.duration + 0.05;
  let since = nodeMessages.length;
  await wait();
  check($('play').textContent === '▶ Play' && $('playTop').textContent === '▶ Play' && $('song').value === '0' && songOns(since).every((m) => m.time <= t0 + song.duration),
    `Once: the song stops at its end ("${$('play').textContent}", song ${$('song').value})`);

  // Loop song chosen while the song plays: the pass playing now loops
  now = 400;
  t0 = await playFirst();
  await wait(2);
  await choose('modeLoop');
  since = nodeMessages.length;
  const pass = song.duration + 0.5;  // with the loop gap
  audioCtx.currentTime = t0 + pass + 0.05;
  await wait();
  const again = songOns(since).filter((m) => m.time >= t0 + pass - 1e-9);
  check(stored.get('songMode') === 'loop' && $('play').textContent === '⏸ Pause' && $('song').value === '0' && again.length > 0,
    `Loop song, chosen during Once playback: the song plays again (${again.length} pass-2 notes so far)`);
  await fire($('play'), 'click');  // Stop

  now = 600;
  await choose('modeAll');
  t0 = await playFirst();
  const end = t0 + song.duration;
  audioCtx.currentTime = end + 0.05;
  await wait();
  since = nodeMessages.length;
  audioCtx.currentTime = end + 0.05 + 1.5 + 2;  // past the gap, into the next song
  await wait();
  const next = songOns(since);
  check(stored.get('songMode') === 'all' && $('song').value === '1' && $('play').textContent === '⏸ Pause' && next.length > 0 && next.every((m) => m.time >= end + 1.5),
    `Play all: the next song starts after the gap (song ${$('song').value}, ${next.length} notes from ${next.length ? (next[0].time - end).toFixed(2) : '-'} s after the end)`);
  await fire($('play'), 'click');  // Stop
}

// ---- Voices: sent, never remembered, in the link only when not the default; a link's voices are used
{
  let at = nodeMessages.length;
  $('voices').value = '8';
  await fire($('voices'), 'change');
  for (let i = 0; i < 70; ++i) await tick();  // the link updates 250 ms after a change
  const sent = nodeMessages.slice(at).map((x) => x.m).filter((m) => m.type === 'voices');
  check(!stored.has('voices') && sent.length === 1 && sent[0].value === 8 && $('voices').blurs >= 1 && /(^|&|#)voices=8(&|$)/.test(String(location.hash)),
    `Voices 8 is sent to the worklet (not remembered), gives the keys back and is in the link (${location.hash})`);
  $('voices').value = '6';
  await fire($('voices'), 'change');
  for (let i = 0; i < 70; ++i) await tick();
  check(!stored.has('voices') && !/voices=/.test(String(location.hash)), 'back at the default (6), the link leaves Voices out');
  at = nodeMessages.length;
  location.hash = '#v=2&voices=1';
  for (const fn of winListeners.hashchange || []) fn();
  const fromLink = nodeMessages.slice(at).map((x) => x.m).filter((m) => m.type === 'voices');
  check($('voices').value === '1' && !stored.has('voices') && fromLink.length === 1 && fromLink[0].value === 1,
    "a link carrying voices=1 sets Mono and sends it");
}

// ---- previous and next song, then Reset all
{
  const { SONGS } = await import('../songs.js');
  $('song').value = '0';
  await fire($('prevSong'), 'click');
  const wrapped = $('song').value === String(SONGS.length - 1);
  await fire($('nextSong'), 'click');
  await fire($('nextSong'), 'click');
  check(wrapped && $('song').value === '1' && $('play').textContent === '▶ Play' && $('nextSong').blurs >= 1,
    `Previous from the first song wraps to the last, Next steps on, neither starts a song (song ${$('song').value})`);
  audioCtx.currentTime = 900;
  await fire($('play'), 'click');
  let at = nodeMessages.length;
  await fire($('nextSong'), 'click');
  const restart = nodeMessages.slice(at).map((x) => x.m.type);
  check($('song').value === '2' && $('play').textContent === '⏸ Pause' && restart.includes('voiceClear') && restart.includes('noteOn'),
    `while a song plays, Next starts the next one at once (${restart.slice(0, 4).join(',')}...)`);
  await fire($('keyUp'), 'click');
  $('voices').value = '3';
  await fire($('voices'), 'change');
  $('choirMix').value = '0.9';
  await fire($('choirMix'), 'change');
  $('plotFade').checked = false;
  await fire($('plotFade'), 'change');
  await fire($('synthToggle'), 'click');  // hides the synth panel
  const hidden = document.body.classList.contains('synth-hidden');
  at = nodeMessages.length;
  await fire($('resetAll'), 'click');
  for (let i = 0; i < 70; ++i) await tick();  // the link updates 250 ms after a change
  const sent = nodeMessages.slice(at).map((x) => x.m);
  const pm = sent.filter((m) => m.type === 'params').at(-1);
  check($('play').textContent === '▶ Play' && $('transposeReset').textContent === 'Key 0, Oct 0' && $('voices').value === '6' &&
    pm && pm.values[0] === 3 && pm.values[1] === 1 && !/v=/.test(String(location.hash)) && $('resetAll').blurs >= 1,
    `Reset all stops the song and goes back to the Barrier box, Key 0, Voices 6 and an address with no settings (${location.hash})`);
  check(hidden && !document.body.classList.contains('synth-hidden') && $('plotFade').checked === true && stored.get('plotFade') === '1' &&
    $('choirMix').value === '0.5' && stored.get('choirMix') === '0.5' && sent.some((m) => m.type === 'choirMix' && m.value === 0.5) &&
    $('choirOctave').value === '1' && $('vowel').value === '0',
    'Reset all also restores the choir (Mix 0.5, Octave +1, Vowel ah), the plot fade and the hidden synth panel');
}

// ---- Mix and Octave read back from storage at load (valid values, then junk: the defaults); a Voices or Choir stored by an earlier version is ignored
for (const pre of [{ stored: { choirMix: '0.3', choirOctave: '-1', voices: '1', choir: '1' }, mix: 0.3, octave: -1, voices: 6 },
  { stored: { choirMix: '7', choirOctave: 'abc', voices: '9' }, mix: 0.5, octave: 1, voices: 6 },
  { stored: { choirMix: 'abc', choirOctave: '7', voices: 'x' }, mix: 0.5, octave: 1, voices: 6 },
  { stored: {}, phone: true, mix: 0.5, octave: 1, voices: 1 }]) {
  let out = '', ok = true;
  try {
    out = execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, SMOKE_STORED: JSON.stringify(pre) }, stdio: 'pipe', timeout: 60000 }).toString();
  } catch (e) { out = String(e.stdout || e.message); ok = false; }
  const lines = out.split('\n').filter((l) => /^(PASS|FAIL) {2}smoke: stored/.test(l));
  for (const l of lines) console.log(l);
  check(ok && lines.length === 3 && lines.every((l) => l.startsWith('PASS')), `a page loaded with ${JSON.stringify(pre.stored)} stored restores and sends Mix ${pre.mix}, Octave ${pre.octave} and Voices ${pre.voices}`);
}

console.log(failures === 0 ? 'SMOKE PASS' : `SMOKE ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
