// Runs main.js under Node with a stub DOM, to catch load-time and wiring errors
// without a browser. Not a rendering test: canvases are stubs and WebGL2 is
// reported as unavailable. It checks that:
//   - main.js and every module it imports load and boot;
//   - qs.wasm is fetched and the analysis worker protocol publishes an eRef;
//   - Start audio builds the worklet node and sends params + eRef;
//   - a computer-keyboard key sends noteOn / noteOff with a velocity;
//   - a preset button changes params and re-runs analysis (0 published first);
//   - a snapshot from the real engine goes through the frame loop and is recycled.
//
//   node web/test/smoke_main.mjs      (run by node_test.mjs)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { instantiateQs } from '../qs-api.js';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasm = readFileSync(join(web, 'qs.wasm'));
let failures = 0;
const check = (c, what) => { console.log(`${c ? 'PASS' : 'FAIL'}  smoke: ${what}`); if (!c) failures++; };

// ---- a permissive fake element: records listeners, swallows everything else
const listeners = new Map();  // element -> { type: [fn] }
function fakeElement(id = '') {
  const store = { id, value: '', textContent: '', dataset: {}, style: {}, children: [], files: [] };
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
      if (prop === 'getContext') return (kind) => (kind === 'webgl2' ? null : id === 'highway' ? highwayContext() : fakeElement());
      if (prop === 'appendChild' || prop === 'append' || prop === 'add') return (...xs) => { store.children.push(...xs); return xs[0]; };
      if (prop === 'getBoundingClientRect') return () => (id === 'piano' ? PIANO_RECT : { left: 0, top: 0, width: 10, height: 100 });
      if (prop === 'clientWidth') return 800;
      if (prop === 'clientHeight') return id === 'highway' ? 900 : 200;  // the highway covers an 800 x 900 viewport
      if (prop === 'contains') return () => true;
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
globalThis.location = { hash: '#v=1&potential=3&mapping=1&depth=2.2&lfoSync=1&lfoRatio=2', href: 'http://localhost:8765/#v=1' };
globalThis.history = { replaceState: (_s, _t, url) => { globalThis.location.hash = String(url); } };
const winListeners = {};
globalThis.addEventListener = (type, fn) => { (winListeners[type] ??= []).push(fn); };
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
  async resume() { this.state = 'running'; }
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

await import(pathToFileURL(join(web, 'main.js')).href);
for (let i = 0; i < 100 && !workerMessages.includes('analyse'); ++i) await tick();
await tick(); await tick();
check(workerMessages[0] === 'init' && workerMessages.includes('analyse'), `analysis worker got init then analyse (${workerMessages.join(',')})`);
// Booted from the link: barrier box, scan, depth 2.2 (the harmonic default would give eRef
// 0.9958). The page no longer prints the analysis; the eRef it published is checked below,
// where Start audio sends it to the engine.
check(!/error|fail/i.test(document.getElementById('status').textContent), `status: "${document.getElementById('status').textContent}"`);
check(document.getElementById('groups').children.length === 6, 'six control groups built (LFO 1 and LFO 2 rows)');
check(document.getElementById('presets').children.length === 4, 'four preset buttons');

await fire(document.getElementById('audio'), 'click');
for (let i = 0; i < 50 && !nodePort; ++i) await tick();
check(nodePort !== null, 'Start audio creates the worklet node');
const types = nodeMessages.map((x) => x.m.type);
check(types[0] === 'params' && types[1] === 'eRef' && Math.abs(nodeMessages[1].m.value - 0.2208) < 1e-3, `node got params then eRef (${types.join(',')}, eRef ${nodeMessages[1] && nodeMessages[1].m.value})`);
check(nodeMessages[0].m.values[0] === 3 && nodeMessages[0].m.values[1] === 1 && Math.abs(nodeMessages[0].m.values[4] - 2.2) < 1e-6 && nodeMessages[0].m.values[14] === 1 && nodeMessages[0].m.values[15] === 2,
  'the engine received the linked settings (barrier box, scan, depth 2.2, LFO 1 synced at x2)');
check(nodeMessages[0].m.values instanceof Float64Array && nodeMessages[0].m.values.length === 30, 'params message is a Float64Array(30)');

for (const fn of winListeners.keydown || []) fn({ code: 'KeyA', repeat: false, target: {}, preventDefault() {} });
for (const fn of winListeners.keyup || []) fn({ code: 'KeyA', target: {}, preventDefault() {} });
const notes = nodeMessages.filter((x) => x.m.type === 'noteOn' || x.m.type === 'noteOff').map((x) => x.m);
check(notes.length === 2 && notes[0].note === 60 && notes[0].velocity === 0.8 && notes[1].type === 'noteOff', 'key A plays C4 (noteOn 60, then noteOff)');

const before = nodeMessages.length;
const presetButtons = document.getElementById('presets').children;
await fire(presetButtons[1], 'click');
await tick(); await tick();
const after = nodeMessages.slice(before).map((x) => x.m);
check(after[0].type === 'params' && after[0].values[0] === 1 && after.some((m) => m.type === 'eRef' && m.value === 0), 'Square well preset sends params and publishes 0 while pending');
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
const snaps = [eng.snapshot(), eng.snapshot()].map((s) => { const b = new Float32Array(16 + 4 * 1024); b.set(s); return b; });
for (const s of snaps) nodePort.onmessage({ data: { type: 'snapshot', buffer: s, count: 16 + 4 * 512 } });
const nBefore = nodeMessages.length;
const hw = document.getElementById('highway').noteHighway;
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

  // Play the first song (index 0 is selected at boot)
  const t0 = audioCtx.currentTime + 0.1;  // SongPlayer's default start delay
  await fire(document.getElementById('play'), 'click');
  const evOn = parseMidi(base64ToBytes(SONGS[0].b64)).events.filter((e) => e.type === 'noteOn');
  const sn = songNotes(parseMidi(base64ToBytes(SONGS[0].b64)));
  frame(t0 - 0.05);
  const ahead = (now) => { let n = 0; for (let i = 0; i < sn.count; ++i) if (t0 + sn.end[i] > now && t0 + sn.start[i] < now + TRAVEL) n++; return n; };
  check(ahead(t0 - 0.05) > 3 && bars().length === ahead(t0 - 0.05), `song: before it starts, ${bars().length} peaks are already coming (${ahead(t0 - 0.05)} notes due in ${TRAVEL} s)`);
  frame(t0 + evOn[0].time);
  check(atKey(evOn[0].note), 'the first song note reaches its key exactly when it sounds');
  audioCtx.currentTime = t0 + 1;
  for (let i = 0; i < 8; ++i) await tick();  // the scheduler runs every 25 ms
  frame(t0 + 1);
  check(bars().length === ahead(t0 + 1), `1 s in: ${bars().length} peaks on the road for ${ahead(t0 + 1)} notes sounding or due`);
  await fire(document.getElementById('play'), 'click');  // Stop
  frame(t0 + 1.1);
  check(bars().length === 0, 'Stop clears the song from the road');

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

console.log(failures === 0 ? 'SMOKE PASS' : `SMOKE ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
