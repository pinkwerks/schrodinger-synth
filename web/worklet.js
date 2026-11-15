// AudioWorkletProcessor that owns one qs::Engine (qs.wasm) and renders it.
//
// Self-contained on purpose: no imports, no fetch, no timers. The main thread posts
// the wasm bytes in processorOptions.wasmBytes; the module is instantiated here.
//
// Messages in (port):
//   { type: 'params', values: Float64Array(31) }   C field order (src/qs_wasm.cpp)
//   { type: 'eRef', value }                         0 = engine's classical estimate
//   { type: 'noteOn', note, velocity, time?, source? }   velocity 0..1
//   { type: 'noteOff', note, time?, source? }
//   { type: 'allNotesOff', time?, source? }
//   { type: 'cancel', source }                      drop queued events from source
//   { type: 'recycle', buffer }                     return a snapshot buffer
//   { type: 'choir', on }                           the formant voice on or off
//   { type: 'voiceVowel', index | frame }           the live vowel: 0..4 (ah eh ee oh oo)
//                                                   or 13 floats (src/qs_wasm.cpp)
//   { type: 'voiceFrames', times, frames, hold?, start? }
//                                                   schedule a batch: times in seconds
//                                                   on the AudioContext clock (ascending),
//                                                   frames 13 floats each, flat; hold marks
//                                                   the first batch of a song pass, which
//                                                   starts at `start` seconds
//   { type: 'voiceClear' }                          drop the frames not yet reached; a song's
//                                                   shape is muted and the live vowel
//                                                   returns once the engine is idle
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
// The choir (qs::Voice, owned by the engine handle) shapes each quantum in place right
// after the engine has rendered it. A voice frame for time T lands on sample
// round(T * sampleRate) of the worklet's clock (currentFrame). The voice counts only
// the samples it processes, so the worklet keeps its own copy of the scheduled frames
// (absolute frames, a fixed ring) and the last one reached. Turning the choir on
// starts a fresh voice whose clock 0 is that quantum's currentFrame and replays the
// copy into it; while it runs, a new frame goes to both. So frames posted while the
// choir is off still land on time when it is turned on mid-song. On and off fade
// over one quantum. With the choir off, the voice does not run at all and the output
// is the engine's alone.
//
// The live vowel is the shape with no song timeline active. From the first voiceFrames
// to the next voiceClear a change of vowel waits; otherwise it glides in over
// VOICE_GLIDE. voiceClear during a song mutes the song's shape (voicing and noise to 0,
// formants kept) over VOICE_GLIDE, so the release tail decays instead of turning into
// the live vowel, and glides to the live vowel once no note is held and the engine is
// idle, or at once when a note starts from idle. With nothing of a song active it
// glides to the live vowel at once.
//
// A batch with hold (a pass's first) first holds the shape the queue ends on, its noise
// fading out from now, until VOICE_LEAD before the pass's start; the first frame then
// holds from the pass's start (as python/choir.py holds its first key). A song's first
// consonant so starts with its note instead of gliding in across the start delay or the
// loop gap.
//
// The aspiration and frication noise does not pass through the engine's sound, so it is
// scaled by Gain (relative to its default 0.5, at most 1) where frames enter the voice.
//
// Params and eRef are applied at the start of every quantum, before its events,
// as the plugin's processBlock does. Note handling is monophonic, last-note
// priority, as SchrodingerAudioProcessor::handleMidi (which has no minimum gate).

const SNAP_HEADER = 16;
const MAX_GRID = 1024;
const SNAP_FLOATS = SNAP_HEADER + 4 * MAX_GRID;
const PARAM_COUNT = 31;  // src/qs_wasm.cpp; checked against qs_param_count() at init
const GRID_POINTS = 512;
const MAX_BLOCK = 128;
const MAX_SNAPSHOTS_IN_FLIGHT = 4;
const MIN_GATE = 0.03;  // seconds: the shortest live note
const VOICE_FIELDS = 13;  // checked against qs_voice_fields() at init
const VOICE_CAP = 4096;   // scheduled frames held at once (qs::Voice::kCapacity)
const VOICE_GLIDE = 0.02; // seconds: glide to a new live vowel, or to the muted shape
const VOICE_LEAD = 0.005; // seconds: a pass's held shape glides to its first frame this early
const GAIN_INDEX = 21;    // gain in the packed params (src/qs_wasm.cpp)
const GAIN_DEFAULT = 0.5; // the noise is at full level from this gain up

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
    // choir: the worklet's copy of the scheduled voice frames, in absolute frames
    this.choirOn = false;       // wanted
    this.voiceLive = false;     // the wasm voice is running (also during a fade out)
    this.voiceBase = 0;         // currentFrame at the voice's sample 0
    this.voiceDone = 0;         // samples the voice has processed
    this.voiceSync = false;     // the wasm queue must be rebuilt from the copy
    this.voiceDropped = 0;      // frames dropped because the ring was full
    this.vT = new Float64Array(VOICE_CAP);
    this.vF = new Float32Array(VOICE_CAP * VOICE_FIELDS);
    this.vHead = 0;
    this.vCount = 0;
    this.songAhead = false;     // a song timeline is active, from voiceFrames to voiceClear (the live vowel waits)
    this.livePending = false;   // voiceClear muted a song: glide to the live vowel once the engine is idle
    this.earlyFrames = [];      // voiceFrames batches that arrived before init, replayed there
    this.noiseScale = 1;        // aspiration and frication scale from Gain
    this.voiceQuiet = 0;        // samples of verified silence from the idle voice
    this.voiceRested = false;   // the voice was rebuilt in this silence
    this.anchorT = -1;          // frame of the last scheduled frame reached (-1: none)
    this.anchorF = new Float32Array(VOICE_FIELDS);
    this.liveF = new Float32Array(VOICE_FIELDS);   // the live vowel
    this.liveIndex = 0;         // vowel index to load at init (-1: liveF is a custom frame)
    this.curF = new Float32Array(VOICE_FIELDS);    // scratch
    this.dryL = new Float32Array(MAX_BLOCK);
    this.dryR = new Float32Array(MAX_BLOCK);
    this.nextFrame = 0;         // first frame not yet rendered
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
    if (x.qs_voice_fields() !== VOICE_FIELDS) throw new Error(`qs.wasm voice frames have ${x.qs_voice_fields()} fields, worklet.js ${VOICE_FIELDS}`);
    this.fPtr = x.qs_malloc(4 * VOICE_FIELDS);
    this.heapF = new Float32Array(x.memory.buffer, this.fPtr, VOICE_FIELDS);
    if (this.liveIndex >= 0) this.loadVowel(this.liveIndex);
    if (this.anchorT < 0) this.anchorF.set(this.liveF);  // nothing reached yet: the live vowel
    this.nextFrame = Math.max(this.nextFrame, currentFrame);
    for (let i = 0; i < 3; ++i) this.pool.push(new Float32Array(SNAP_FLOATS));
    this.ready = true;
    for (const b of this.earlyFrames.splice(0)) this.addVoiceFrames(...b);  // a pass's hold needs the live vowel
    this.port.postMessage({ type: 'ready', sampleRate });
  }

  onMessage(m) {
    switch (m.type) {
      case 'params':
        if (!m.values || m.values.length !== PARAM_COUNT) break;
        {
          const ns = Math.min(1, Math.max(0, +m.values[GAIN_INDEX] || 0) / GAIN_DEFAULT);
          if (ns !== this.noiseScale) { this.noiseScale = ns; this.voiceSync = true; }
        }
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
      case 'choir':
        this.choirOn = !!m.on;
        break;
      case 'voiceVowel':
        this.setLiveVowel(m);
        break;
      case 'voiceFrames':
        this.addVoiceFrames(m.times, m.frames, !!m.hold, m.start);
        break;
      case 'voiceClear':
        this.clearVoice();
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
      if (wasIdle && this.livePending) {  // a note in a muted release tail sings the live vowel
        this.livePending = false;
        this.glideToLive();
      }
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

  // ---- choir

  loadVowel(index) {
    this.x.qs_voice_vowel(Math.max(0, Math.min(4, index | 0)), this.fPtr);
    this.liveF.set(this.heapF);
  }

  setLiveVowel(m) {
    if (m.frame && m.frame.length >= VOICE_FIELDS) {
      for (let k = 0; k < VOICE_FIELDS; ++k) this.liveF[k] = +m.frame[k] || 0;
      this.liveIndex = -1;
    } else {
      this.liveIndex = Math.max(0, Math.min(4, m.index | 0));
      if (!this.ready) return;  // loaded at init, where the vowel table is
      this.loadVowel(this.liveIndex);
    }
    if (!this.ready) return;
    // during a song it waits for voiceClear; after one, for the pending glide
    if (!this.songAhead && !this.livePending) this.glideToLive();
  }

  // From the current shape to the live vowel over VOICE_GLIDE.
  glideToLive() {
    const at = this.nextFrame;
    this.songAhead = false;
    this.pruneVoice(at);
    this.shapeAt(at, this.curF);
    this.vCount = 0;
    this.voiceSync = true;
    this.pushVoice(at, this.curF, 0);
    this.pushVoice(at + Math.round(VOICE_GLIDE * sampleRate), this.liveF, 0);
  }

  clearVoice() {
    if (!this.ready) {  // nothing has played yet: forget everything scheduled
      this.vCount = 0;
      this.songAhead = false;
      this.anchorT = -1;
      this.anchorF.set(this.liveF);
      this.earlyFrames.length = 0;
      return;
    }
    if (!this.songAhead && !this.livePending) { this.glideToLive(); return; }  // no song: the live vowel at once
    // a song: mute its shape where it is, and wait for the engine to go idle
    const at = this.nextFrame;
    this.pruneVoice(at);
    this.shapeAt(at, this.curF);
    const muted = Float32Array.from(this.curF);
    muted[8] = muted[9] = muted[10] = 0;  // voiced, aspiration, frication: the noise does not follow the input
    this.vCount = 0;
    this.voiceSync = true;
    this.songAhead = false;
    this.pushVoice(at, this.curF, 0);
    this.pushVoice(at + Math.round(VOICE_GLIDE * sampleRate), muted, 0);
    this.livePending = true;
  }

  addVoiceFrames(times, frames, hold, start) {
    if (!times || !frames) return;
    if (!this.ready) { this.earlyFrames.push([times, frames, hold, start]); return; }  // Play as the first gesture
    const n = Math.min(times.length, Math.floor(frames.length / VOICE_FIELDS));
    this.livePending = false;  // a song's frames replace the pending glide
    if (hold && n > 0 && Number.isFinite(+times[0])) {
      // a pass starts: hold the shape the queue ends on, its noise fading out, until just
      // before the pass's start, instead of gliding to its first frame across the start delay or the gap
      const last = (this.vHead + this.vCount - 1) % VOICE_CAP;
      const held = this.vCount > 0 ? this.vF.slice(last * VOICE_FIELDS, (last + 1) * VOICE_FIELDS) : Float32Array.from(this.anchorF);
      held[9] = held[10] = 0;
      const t0 = Math.max(0, Math.round(+times[0] * sampleRate));
      const first = Number.isFinite(+start) ? Math.min(t0, Math.max(0, Math.round(+start * sampleRate))) : t0;
      const at = Math.max(this.vCount > 0 ? this.vT[last] : this.nextFrame, this.nextFrame, first - Math.round(VOICE_LEAD * sampleRate));
      if (at < first) {
        // a shape already reached fades from now, not from when it was reached
        if (this.vCount === 0 && at > this.nextFrame) this.pushVoice(this.nextFrame, this.anchorF, 0);
        this.pushVoice(at, held, 0);
      }
      if (first < t0 && first >= at) this.pushVoice(first, frames, 0);  // the first frame holds from the pass's start
    }
    for (let i = 0; i < n; ++i) {
      const t = +times[i];
      if (!Number.isFinite(t)) continue;
      this.pushVoice(Math.max(0, Math.round(t * sampleRate)), frames, i * VOICE_FIELDS);
      this.songAhead = true;
    }
  }

  // Append a frame at absolute `frame` to the copy, and to the running voice.
  pushVoice(frame, src, off) {
    if (this.vCount > 0 && frame < this.vT[(this.vHead + this.vCount - 1) % VOICE_CAP]) {
      // as qs::Voice::schedule: an earlier frame clears what is pending
      this.vCount = 0;
      this.voiceSync = true;
    }
    if (this.vCount === VOICE_CAP) { this.voiceDropped++; return; }
    const slot = (this.vHead + this.vCount) % VOICE_CAP;
    this.vT[slot] = frame;
    for (let k = 0; k < VOICE_FIELDS; ++k) this.vF[slot * VOICE_FIELDS + k] = src[off + k];
    this.vCount++;
    if (this.voiceLive && !this.voiceSync && this.ready) this.scheduleWasm(frame, this.vF, slot * VOICE_FIELDS);
  }

  scheduleWasm(frame, src, off) {
    for (let k = 0; k < VOICE_FIELDS; ++k) this.heapF[k] = src[off + k];
    this.heapF[9] *= this.noiseScale;
    this.heapF[10] *= this.noiseScale;
    this.x.qs_voice_schedule(this.h, Math.max(0, frame - this.voiceBase), this.fPtr);
  }

  // Frames at or before `frame` have been reached: the last of them is the anchor.
  pruneVoice(frame) {
    while (this.vCount > 0 && this.vT[this.vHead] <= frame) {
      this.anchorT = this.vT[this.vHead];
      for (let k = 0; k < VOICE_FIELDS; ++k) this.anchorF[k] = this.vF[this.vHead * VOICE_FIELDS + k];
      this.vHead = (this.vHead + 1) % VOICE_CAP;
      this.vCount--;
    }
  }

  // The interpolated shape at `frame` (after pruneVoice(frame)), as qs::Voice computes it.
  // Before any frame is reached, the anchor is the live vowel and the glide to the
  // first frame starts where the voice starts.
  shapeAt(frame, out) {
    if (this.vCount === 0 || this.anchorT < 0) { for (let k = 0; k < VOICE_FIELDS; ++k) out[k] = this.anchorF[k]; return; }
    const t1 = this.vT[this.vHead], span = t1 - this.anchorT;
    const w = span > 0 ? (frame - this.anchorT) / span : 1;
    const o = this.vHead * VOICE_FIELDS;
    for (let k = 0; k < VOICE_FIELDS; ++k) out[k] = this.anchorF[k] + (this.vF[o + k] - this.anchorF[k]) * w;
  }

  // Rebuild the wasm voice's queue from the copy, at the start of the quantum at
  // `start`: the shape there (the anchor, or on the way from it to the next frame)
  // holds from now, then the frames ahead follow, so a glide carries on along the same line.
  syncVoice(start) {
    const x = this.x, h = this.h;
    this.shapeAt(start, this.heapF);
    this.heapF[9] *= this.noiseScale;
    this.heapF[10] *= this.noiseScale;
    x.qs_voice_set_now(h, this.fPtr);  // also drops what the voice had pending
    for (let i = 0; i < this.vCount; ++i) {
      const slot = (this.vHead + i) % VOICE_CAP;
      this.scheduleWasm(this.vT[slot], this.vF, slot * VOICE_FIELDS);
    }
    this.voiceSync = false;
  }

  // A fresh voice whose sample 0 is `start`.
  startVoice(start) {
    const x = this.x, h = this.h;
    x.qs_voice_reset(h, sampleRate);
    x.qs_voice_enable(h, 1);
    this.voiceBase = start;
    this.voiceDone = 0;
    this.voiceLive = true;
    this.syncVoice(start);
  }

  // Shapes lPtr/rPtr[0..n) of the quantum starting at `start`.
  runVoice(start, n) {
    const x = this.x, h = this.h;
    let fade = 0;  // +1 fade in, -1 fade out, over this quantum
    if (this.choirOn && !this.voiceLive) { this.startVoice(start); fade = 1; }
    else if (this.voiceBase + this.voiceDone !== start) this.startVoice(start);  // the clock jumped: realign
    else if (this.voiceSync) this.syncVoice(start);
    if (!this.choirOn) fade = -1;
    if (fade !== 0) for (let i = 0; i < n; ++i) { this.dryL[i] = this.heapL[i]; this.dryR[i] = this.heapR[i]; }
    x.qs_voice_process(h, this.lPtr, this.rPtr, n);
    this.voiceDone += n;
    if (fade !== 0) {
      const L = this.heapL, R = this.heapR, dL = this.dryL, dR = this.dryR;
      for (let i = 0; i < n; ++i) {
        const g = fade > 0 ? (i + 1) / n : 1 - (i + 1) / n;  // wet share
        L[i] = dL[i] + (L[i] - dL[i]) * g;
        R[i] = dR[i] + (R[i] - dR[i]) * g;
      }
    }
    // qs::Voice's double filter state decays into subnormals after a note and stays
    // there (wasm has no flush-to-zero), which triples the idle choir's CPU cost. Once
    // the engine is idle, nothing is scheduled, the shape makes no noise and the output
    // has been exactly zero for 1 s, rebuild the voice: its output is already 0, so the
    // reset is inaudible, and from a zero state with zero input it stays exactly 0.
    let quiet = fade === 0 && this.vCount === 0 && x.qs_active(h) === 0;
    if (quiet) {
      this.shapeAt(start + n, this.curF);
      quiet = this.curF[9] === 0 && this.curF[10] === 0 || this.noiseScale === 0;
    }
    if (quiet) {
      const L = this.heapL, R = this.heapR;
      for (let i = 0; i < n && quiet; ++i) if (L[i] !== 0 || R[i] !== 0) quiet = false;
    }
    if (!quiet) { this.voiceQuiet = 0; this.voiceRested = false; }
    else if (!this.voiceRested && (this.voiceQuiet += n) >= sampleRate) {
      this.startVoice(start + n);  // clock 0 at the next quantum's start: no realign there
      this.voiceRested = true;
    }
    if (fade < 0) {
      x.qs_voice_enable(h, 0);
      this.voiceLive = false;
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

    this.pruneVoice(start);  // the copy stays current with the choir off too
    if (this.choirOn || this.voiceLive) this.runVoice(start, n);
    this.nextFrame = start + n;
    if (this.livePending && this.held.length === 0 && x.qs_active(h) === 0) {
      this.livePending = false;  // the muted release tail is over
      this.glideToLive();
    }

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
