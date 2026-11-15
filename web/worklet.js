// AudioWorkletProcessor that owns one qs::Engine (qs.wasm) and renders it.
//
// Self-contained on purpose: no imports, no fetch, no timers. The main thread posts
// the wasm bytes in processorOptions.wasmBytes; the module is instantiated here.
//
// Messages in (port):
//   { type: 'params', values: Float64Array(30) }   C field order (src/qs_wasm.cpp)
//   { type: 'eRef', value }                         0 = engine's classical estimate
//   { type: 'noteOn', note, velocity, time?, source? }   velocity 0..1
//   { type: 'noteOff', note, time?, source? }
//   { type: 'allNotesOff', time?, source? }
//   { type: 'cancel', source }                      drop queued events from source
//   { type: 'recycle', buffer }                     return a snapshot buffer
// `time` is in seconds on the AudioContext clock; an event without one, or one
// already in the past, applies at the start of the next render quantum. Events are
// sample-accurate: the quantum is split at each event's frame, and events on the
// same frame keep their arrival order.
//
// A note-off without `time` (a live key or MIDI release) that would end the only
// held note less than MIN_GATE seconds after it started is deferred to MIN_GATE
// after that start. Live events sent before the processor renders (while the
// context opens, the wasm compiles, or audio is paused) all land on one frame, and
// a press and release on the same sample would make no sound. Timed (song) events
// are never moved.
//
// Messages out:
//   { type: 'ready', sampleRate }
//   { type: 'snapshot', buffer: Float32Array, count }   at most ~60 per second, transferred
//   { type: 'error', message }
//
// Params and eRef are applied at the start of every quantum, before its events,
// as the plugin's processBlock does. Note handling is monophonic, last-note
// priority, as SchrodingerAudioProcessor::handleMidi (which has no minimum gate).

const SNAP_HEADER = 16;
const MAX_GRID = 1024;
const SNAP_FLOATS = SNAP_HEADER + 4 * MAX_GRID;
const PARAM_COUNT = 30;  // src/qs_wasm.cpp; checked against qs_param_count() at init
const GRID_POINTS = 512;
const MAX_BLOCK = 128;
const MAX_SNAPSHOTS_IN_FLIGHT = 4;
const MIN_GATE = 0.03;  // seconds: the shortest live note

function midiToHz(note) {
  return 440 * Math.pow(2, (note - 69) / 12);
}

class QsProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ready = false;
    this.queue = [];          // { frame, ev }, sorted by frame, stable
    this.params = null;       // Float64Array(PARAM_COUNT)
    this.paramsDirty = false;
    this.eRef = 0;
    this.held = [];
    this.pool = [];
    this.inFlight = 0;
    this.samplesPerSnapshot = Math.max(1, Math.ceil(sampleRate / 60));
    this.samplesToSnapshot = 0;
    this.onFrame = -Infinity;   // frame at which the held notes started from idle
    this.minGate = Math.round(MIN_GATE * sampleRate);
    this.gated = null;          // the queue entry of a deferred live note-off
    this.port.onmessage = (e) => this.onMessage(e.data);

    const bytes = options && options.processorOptions && options.processorOptions.wasmBytes;
    if (!bytes) {
      this.port.postMessage({ type: 'error', message: 'no wasmBytes in processorOptions' });
      return;
    }
    WebAssembly.compile(bytes)
      .then((module) => {
        const imports = {};
        for (const imp of WebAssembly.Module.imports(module)) {
          if (imp.kind !== 'function') throw new Error(`unsupported import ${imp.module}.${imp.name}`);
          (imports[imp.module] = imports[imp.module] || {})[imp.name] =
            imp.name === 'proc_exit' ? () => { throw new Error('proc_exit'); } : () => 0;
        }
        return WebAssembly.instantiate(module, imports);
      })
      .then((instance) => this.init(instance.exports))
      .catch((err) => this.port.postMessage({ type: 'error', message: String(err && err.message || err) }));
  }

  init(x) {
    if (x._initialize) x._initialize();
    if (x.qs_param_count() !== PARAM_COUNT) throw new Error(`qs.wasm takes ${x.qs_param_count()} params, worklet.js sends ${PARAM_COUNT}`);
    this.x = x;
    this.h = x.qs_create(GRID_POINTS);
    x.qs_prepare(this.h, sampleRate, MAX_BLOCK);
    this.lPtr = x.qs_malloc(4 * MAX_BLOCK);
    this.rPtr = x.qs_malloc(4 * MAX_BLOCK);
    this.pPtr = x.qs_malloc(8 * PARAM_COUNT);
    this.sPtr = x.qs_malloc(4 * SNAP_FLOATS);
    // Memory is fixed-size (no growth), so these views stay valid.
    this.heapL = new Float32Array(x.memory.buffer, this.lPtr, MAX_BLOCK);
    this.heapR = new Float32Array(x.memory.buffer, this.rPtr, MAX_BLOCK);
    this.heapP = new Float64Array(x.memory.buffer, this.pPtr, PARAM_COUNT);
    this.heapS = new Float32Array(x.memory.buffer, this.sPtr, SNAP_FLOATS);
    for (let i = 0; i < 3; ++i) this.pool.push(new Float32Array(SNAP_FLOATS));
    this.ready = true;
    this.port.postMessage({ type: 'ready', sampleRate });
  }

  onMessage(m) {
    switch (m.type) {
      case 'params':
        if (!m.values || m.values.length !== PARAM_COUNT) break;
        this.params = m.values;
        this.paramsDirty = true;
        break;
      case 'eRef':
        this.eRef = +m.value || 0;
        break;
      case 'noteOn':
      case 'noteOff':
      case 'allNotesOff':
        this.enqueue(m);
        break;
      case 'cancel':
        this.queue = this.queue.filter((q) => q.ev.source !== m.source);
        break;
      case 'recycle':
        this.inFlight = Math.max(0, this.inFlight - 1);
        if (m.buffer && m.buffer.length === SNAP_FLOATS && this.pool.length < 8) this.pool.push(m.buffer);
        break;
      default:
        break;
    }
  }

  enqueue(ev) {
    const frame = typeof ev.time === 'number' ? Math.round(ev.time * sampleRate) : currentFrame;
    // upper bound: after every queued event at the same frame (arrival order)
    let lo = 0, hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.queue[mid].frame <= frame) lo = mid + 1; else hi = mid;
    }
    const entry = { frame, ev };
    this.queue.splice(lo, 0, entry);
    return entry;
  }

  removeHeld(note) {
    const i = this.held.indexOf(note);
    if (i >= 0) this.held.splice(i, 1);
  }

  handle(ev) {
    const x = this.x, h = this.h;
    if (ev.type === 'noteOn') {
      const wasIdle = this.held.length === 0;
      this.removeHeld(ev.note);
      this.held.push(ev.note);
      const hz = midiToHz(ev.note);
      if (wasIdle) x.qs_note_on(h, hz, Math.min(1, Math.max(0, +ev.velocity)));
      else x.qs_set_pitch(h, hz);  // legato
    } else if (ev.type === 'noteOff') {
      if (this.held.length === 0) return;
      const wasSounding = this.held[this.held.length - 1] === ev.note;
      const before = this.held.length;
      this.removeHeld(ev.note);
      if (this.held.length === before) return;  // not held
      if (this.held.length === 0) x.qs_note_off(h);
      else if (wasSounding) x.qs_set_pitch(h, midiToHz(this.held[this.held.length - 1]));
    } else if (ev.type === 'allNotesOff') {
      if (this.held.length > 0) {
        this.held.length = 0;
        x.qs_note_off(h);
      }
    }
  }

  render(from, to) {
    if (to > from) this.x.qs_process(this.h, this.lPtr + 4 * from, this.rPtr + 4 * from, to - from);
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    if (!L) return true;
    const R = out[1];
    const n = L.length;
    if (!this.ready) {
      L.fill(0);
      if (R) R.fill(0);
      return true;
    }
    const x = this.x, h = this.h;

    if (this.params) {
      if (this.paramsDirty) { this.heapP.set(this.params); this.paramsDirty = false; }
      x.qs_set_params(h, this.pPtr);
    }
    x.qs_set_reference_energy(h, this.eRef);

    const start = currentFrame;
    let pos = 0;
    while (this.queue.length > 0 && this.queue[0].frame < start + n) {
      const { frame, ev } = this.queue.shift();
      const at = Math.min(n, Math.max(pos, frame - start));
      this.render(pos, at);
      pos = at;
      if (ev.type === 'noteOff' && typeof ev.time !== 'number' && this.held.length === 1 &&
          this.held[0] === ev.note && start + pos < this.onFrame + this.minGate) {
        this.gated = this.enqueue({ ...ev, time: (this.onFrame + this.minGate) / sampleRate });
        continue;
      }
      if (this.gated && ev === this.gated.ev) this.gated = null;
      else if (this.gated && ev.type === 'noteOn' && ev.note === this.gated.ev.note) {
        // struck again before its deferred release: that press now owns the release
        const i = this.queue.indexOf(this.gated);
        if (i >= 0) this.queue.splice(i, 1);
        this.gated = null;
      }
      const wasIdle = this.held.length === 0;
      this.handle(ev);
      if (ev.type === 'noteOn' && wasIdle) this.onFrame = start + pos;
    }
    this.render(pos, n);

    L.set(this.heapL.subarray(0, n));
    if (R) R.set(this.heapR.subarray(0, n));
    for (let c = 2; c < out.length; ++c) out[c].fill(0);

    this.samplesToSnapshot -= n;
    if (this.samplesToSnapshot <= 0) {
      this.samplesToSnapshot += this.samplesPerSnapshot;
      if (this.samplesToSnapshot <= 0) this.samplesToSnapshot = this.samplesPerSnapshot;
      this.postSnapshot();
    }
    return true;
  }

  postSnapshot() {
    let buf = this.pool.pop();
    if (!buf) {
      if (this.inFlight >= MAX_SNAPSHOTS_IN_FLIGHT) return;  // the main thread is behind: skip
      buf = new Float32Array(SNAP_FLOATS);
    }
    const count = this.x.qs_snapshot(this.h, this.sPtr);
    buf.set(this.heapS.subarray(0, count));
    this.inFlight++;
    this.port.postMessage({ type: 'snapshot', buffer: buf, count }, [buf.buffer]);
  }
}

registerProcessor('qs-processor', QsProcessor);
