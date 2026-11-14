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
      if (prop === 'getContext') return (kind) => (kind === 'webgl2' ? null : fakeElement());
      if (prop === 'appendChild' || prop === 'append' || prop === 'add') return (...xs) => { store.children.push(...xs); return xs[0]; };
      if (prop === 'getBoundingClientRect') return () => ({ left: 0, top: 0, width: 10, height: 100 });
      if (prop === 'clientWidth') return 800;
      if (prop === 'clientHeight') return 200;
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
let nodePort = null;
globalThis.AudioContext = class {
  constructor() { this.state = 'suspended'; this.sampleRate = 48000; this.currentTime = 0; this.baseLatency = 0.005; this.destination = {}; }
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
// Booted from the link: barrier box, scan, depth 2.2 (the harmonic default would give eRef 0.9958).
check(/eRef 0\.2208/.test(document.getElementById('analysis').textContent), `first analysis is for the linked settings: "${document.getElementById('analysis').textContent}"`);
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
check(nodeMessages[0].m.values instanceof Float64Array && nodeMessages[0].m.values.length === 26, 'params message is a Float64Array(26)');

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
frameFn(0);
const recycled = nodeMessages.slice(nBefore).filter((x) => x.m.type === 'recycle');
check(recycled.length === 1 && recycled[0].transfer.length === 1, 'frame loop draws the newest snapshot and recycles the other');
check(/^t \d+\.\d+ +norm 1\.0000/.test(document.getElementById('readout').textContent), `readout: "${document.getElementById('readout').textContent}"`);

console.log(failures === 0 ? 'SMOKE PASS' : `SMOKE ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
