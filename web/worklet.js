// AudioWorkletProcessor that owns the qs::Engine (qs.wasm) and renders it, a second
// engine that sings the choir an octave away, and a qs::PolyEngine for Voices 2 to 8.
//
// Self-contained on purpose: no imports, no fetch, no timers. The main thread posts
// the wasm bytes in processorOptions.wasmBytes; the module is instantiated here.
//
// Messages in (port):
//   { type: 'params', values: Float64Array(36) }   C field order (src/qs_wasm.cpp)
//   { type: 'eRef', value, drive? }                 0 = engine's classical estimate; drive is
//                                                   the analysis's [driveFrom, driveTo,
//                                                   driveDipole] when it is driveValid,
//                                                   one set with value (absent or
//                                                   [0, 0, 0] = none the engine drives)
//   { type: 'noteOn', note, velocity, time?, source?, track?, melody? }   velocity 0..1
//   { type: 'noteOff', note, time?, source?, track?, melody? }
//                                                   a song's notes carry their MIDI track;
//                                                   melody is true on the song's melody
//                                                   track and false on its other parts
//                                                   when the song names its melody
//   { type: 'allNotesOff', time?, source? }
//   { type: 'cancel', source }                      drop queued events from source
//   { type: 'voices', value }                       1 mono (the default here), 2..8 poly
//   { type: 'recycle', buffer }                     return a snapshot buffer
//   { type: 'choir', on }                           the formant voice on or off
//   { type: 'choirMix', value }                     0 the note alone .. 1 the choir alone
//   { type: 'choirOctave', value }                  -1, 0 (unison), 1 or 2 octaves from the note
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
// The choir (qs::Voice, owned by the engine handle) shapes a copy of each quantum right
// after the engine has rendered it, and that is mixed with the note (see Mix below).
// A voice frame for time T lands on sample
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
// Octave. In unison the voice shapes a copy of the engine's output. At -1, +1 or +2 it
// shapes a second engine (h2: same params, and the eRef and drive pair the held note latched) that plays
// every note at freq * 2^octave: each qs_note_on, qs_set_pitch and qs_note_off is mirrored
// to it on the same sample, and the quantum is split at the same frames. Snapshots come
// from the first engine only. h2 runs only while the choir sounds at an octave other than
// unison and the mix is above 0; it starts on the held note, if any (its own attack), and
// with no note held it stays silent until the next note starts (it has no reset, so what
// it held before is not replayed). A change of octave while the choir sounds fades the
// choir's part out over one quantum and back in over the next, with a fresh voice; the
// note keeps its mix gain through both. At -1 the formants F1..F4 are scaled by BASS_F
// and B1..B4 by BASS_B where frames enter the voice (the copy keeps the frames as
// scheduled), so the octave can change mid-song; the noise band is not.
//
// Step budget. On the Probe mapping both engines' solver steps per sample stay within
// STEP_BUDGET, what the dearest single note costs: where the wanted octave would pass it,
// the choir sings the nearest octave towards unison that fits (unison costs nothing). A
// legato note can move it towards unison at the next quantum (the second engine falls
// silent on the note's first sample), as can steps taken past the bound; only a note from
// idle, or a new octave, moves it back. Scan presets are not limited.
//
// Mix m: equal power on loudness-matched parts. Slow followers (BAL_TAU) of the note's and
// the choir's mean squares give bal, their level ratio within BAL_MAX either way (both start
// from the note's first level, so bal starts at 1 and moves at the followers' pace); the
// note goes out at cos(m pi / 2) * bal^-m and the choir at sin(m pi / 2) * bal^(1 - m),
// so at 0.5 both sit at the geometric mean of their levels, and the gains are exactly
// (1, 0) at 0 and (0, 1) at 1. Both are tanh outputs (|x| < 1), so the sum is bounded by
// the gain sum B. It goes through a soft knee: unchanged up to k = max(KNEE_MIN,
// (3 - B) / 2), above that k + (1 - k) tanh((|s| - k) / (1 - k)), which stays under 1 and
// is the identity for B <= 1. So mix 0 is the note alone and mix 1 the choir alone, bit
// for bit, and in between nothing reaches the output's clip. A change of the gains ramps
// across one quantum. The worklet starts at mix 1, unison (the page sends its own defaults).

// Params, eRef and the drive pair are applied at the start of every quantum, before its
// events, as the plugin's processBlock does. In mono (Voices 1) note handling is monophonic,
// last-note priority, as SchrodingerAudioProcessor::handleMidiMono (which has no minimum
// gate): live notes and a song's melody play on the one engine, and a song that names its
// melody does not play its other parts. A song that names none plays every track there.
//
// Voices 2 to 8 (poly). A song's melody (the track it names as such) keeps the mono engine,
// a voice of its own that no other note takes over, with the choir path below unchanged: the
// choir sings the melody only. Every other note goes to a qs::PolyEngine with that many
// voices, by key (core/include/qs/poly.h: allocation, the 5 ms fade of a stolen voice, the mix
// curve tanh(1.08 x sum)): a live note's key is its pitch, a song note's 128 * (1 + track) +
// pitch, so a unison between two parts is two voices. The PolyEngine gets the same params,
// eRef and drive pair as the mono engine, each voice latching them at its own note-on. Live notes play plain. A note-off goes
// to the engine its note-on went to, so a change of Voices never leaves a note hanging. The
// mono path's output (the melody with its choir) joins the poly voices' sum before the
// curve, as one more voice, so the quantum renders in two passes: the mono engine split at
// its events, then the PolyEngine split at its own. On Probe presets every poly voice takes
// at most the PolyEngine's pass budget of solver steps per sample (2 in wasm, see qs/poly.h
// "CPU budget"), and the melody engine and the choir's second engine together take at most
// POLY_STEP_BUDGET: the melody engine is capped there, so its notes stay in tune to A5 on
// Harmonic, and the second engine, never capped (a capped octave sounds flat), sings away
// from unison only where both fit. On Scan presets nothing is capped, as in PolyEngine: the
// cap follows the mapping at the start of each quantum.
// Pitch bend moves every voice. The live minimum gate applies per key. Snapshots come from
// the mono engine while it sounds, otherwise from the PolyEngine's newest sounding voice,
// whose envelope level fills slot 14. Leaving poly fades the poly voices out over 5 ms (their
// keys are forgotten) and uncaps the mono engine; once they are silent the output is the mono
// path's alone, bit for bit.

const SNAP_HEADER = 24;
const MAX_GRID = 1024;
const SNAP_FLOATS = SNAP_HEADER + 4 * MAX_GRID;
const PARAM_COUNT = 36;  // src/qs_wasm.cpp; checked against qs_param_count() at init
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
const BASS_F = 0.8;       // formant scale at octave -1 (women's frames to about a bass)
const BASS_B = 0.9;       // bandwidth scale at octave -1
const STEP_BUDGET = 6;    // Probe solver steps per sample, both engines together: the dearest single note (qs::kMaxSubsteps)
const MAPPING_INDEX = 1;  // mapping in the packed params (0 Probe, 1 Scan)
const BAL_TAU = 0.4;      // seconds: the level followers behind the mix's loudness match
const BAL_MAX = 8;        // the match scales the level ratio by at most this either way (18 dB)
const BAL_FLOOR = 1e-8;   // a quantum quieter than this mean square (-80 dB) leaves the followers alone
const KNEE_MIN = 0.5;     // the soft knee never starts lower
const MAX_VOICES = 8;     // qs::kMaxVoices: the PolyEngine's voices, all allocated at init
const POLY_STEP_BUDGET = 3; // poly, Probe: the melody engine's and the choir's second engine's steps per sample together (the melody engine's cap)

// A pair the engine will drive (qs::Engine::setDrive), for mirroring its latch on the second
// engine. The main thread sends only pairs the analysis marked driveValid (the engine's own
// test), and zeros otherwise.
function drivePairValid(d) {
  return d[2] > 0 && d[0] !== d[1];
}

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
    this.drive = [0, 0, 0];     // the drive pair published with eRef
    this.held = [];
    this.bendMul = 1;           // pitch bend: every note's frequency times this
    // the envelope's level, mirrored from Engine::nextEnv (same segments, advanced once a
    // quantum, reset at the events that reset the engine's), sent in each snapshot (slot 14)
    this.envStage = 0;          // 0 idle, 1 attack, 2 decay, 3 sustain, 4 release
    this.env = 0;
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
    // mix and octave
    this.mix = 1;               // wanted: 0 the note alone .. 1 the choir alone
    this.gD = 1; this.gW = 0;   // note and choir gains at the end of the last quantum
    this.octave = 0;            // wanted
    this.octUsed = 0;           // the running voice's octave (changes with a fresh voice)
    this.octCap = 0;            // the octave the step budget allows for the wanted one
    this.capFor = 0;            // the wanted octave octCap was found for
    this.refadeAt = -1;         // frame of the fade in that follows an octave change's fade out
    this.pN = 0; this.pC = 0;   // slow mean squares of the note and the choir (0: none yet)
    this.bal = 1;               // the note's level over the choir's, clamped to BAL_MAX either way
    this.eNote = 0;             // the eRef the first engine latched for its note (0: its classical estimate)
    this.dNote = [0, 0, 0];     // the drive pair it latched (zeros: none yet)
    this.h2Run = false;         // the second engine is driven this quantum
    this.h2Note = false;        // it holds a note started since it was driven
    this.h2Mul = 1;             // its pitch factor
    this.noteVel = 0;           // velocity of the note that started from no key held
    this.nextFrame = 0;         // first frame not yet rendered
    // voices
    this.voices = 1;            // wanted: 1 mono, 2..MAX_VOICES poly (applied at the start of a quantum)
    this.poly = false;          // in use
    this.where = new Map();     // key of a note that started -> 1 the mono engine, 2 the PolyEngine
    this.pOn = new Map();       // PolyEngine key -> frame its note started (the live minimum gate)
    this.pGated = new Map();    // PolyEngine key -> queue entry of its deferred live note-off
    this.capSet = 6;            // the melody engine's step cap as last set (6, qs::kMaxSubsteps, is none)
    this.pEvents = [];          // this quantum's PolyEngine events, flat: offset, event, ...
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
    // the choir's own sound: a copy of the engine's (unison), or the second engine's
    this.h2 = x.qs_create(GRID_POINTS);
    x.qs_prepare(this.h2, sampleRate, MAX_BLOCK);
    this.wlPtr = x.qs_malloc(4 * MAX_BLOCK);
    this.wrPtr = x.qs_malloc(4 * MAX_BLOCK);
    this.heapWL = new Float32Array(x.memory.buffer, this.wlPtr, MAX_BLOCK);
    this.heapWR = new Float32Array(x.memory.buffer, this.wrPtr, MAX_BLOCK);
    // the poly voices (mono until Voices asks for more) and their output
    this.p = x.qs_poly_create(MAX_VOICES, GRID_POINTS);
    x.qs_poly_prepare(this.p, sampleRate, MAX_BLOCK);
    x.qs_poly_set_pitch_bend(this.p, this.bendMul);
    this.plPtr = x.qs_malloc(4 * MAX_BLOCK);
    this.prPtr = x.qs_malloc(4 * MAX_BLOCK);
    this.heapPL = new Float32Array(x.memory.buffer, this.plPtr, MAX_BLOCK);
    this.heapPR = new Float32Array(x.memory.buffer, this.prPtr, MAX_BLOCK);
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
      case 'eRef': {
        this.eRef = +m.value || 0;
        const d = Array.isArray(m.drive) && m.drive.length === 3 ? m.drive.map((v) => +v) : null;
        this.drive = d && d.every(Number.isFinite) ? d : [0, 0, 0];
        break;
      }
      case 'noteOn':
      case 'noteOff':
      case 'allNotesOff':
        this.enqueue(m);
        break;
      case 'bend': {  // pitch bend in semitones, applied at once to the sounding note (and the choir's)
        const s = +m.semitones;
        if (!Number.isFinite(s)) break;
        this.bendMul = Math.pow(2, Math.max(-24, Math.min(24, s)) / 12);
        if (this.x && this.held.length > 0) {
          const hz = midiToHz(this.held[this.held.length - 1]) * this.bendMul;
          this.x.qs_set_pitch(this.h, hz);
          if (this.h2Run && this.h2Note) this.h2Follow(hz, false);
        }
        if (this.x) this.x.qs_poly_set_pitch_bend(this.p, this.bendMul);  // every poly voice, and the notes still to come
        break;
      }
      case 'cancel':
        this.queue = this.queue.filter((q) => q.ev.source !== m.source);
        break;
      case 'voices': {
        const v = Math.round(+m.value);
        if (v >= 1 && v <= MAX_VOICES) this.voices = v;
        break;
      }
      case 'choir':
        this.choirOn = !!m.on;
        break;
      case 'choirMix': {
        const v = +m.value;
        if (Number.isFinite(v)) this.mix = Math.min(1, Math.max(0, v));
        break;
      }
      case 'choirOctave': {
        const v = Math.round(+m.value);
        if (v >= -1 && v <= 2) this.octave = v;
        break;
      }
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
      const hz = midiToHz(ev.note) * this.bendMul;
      if (wasIdle) {
        this.noteVel = Math.min(1, Math.max(0, +ev.velocity));
        x.qs_note_on(h, hz, this.noteVel);
        this.envStage = 1; this.env = 0;
        this.eNote = this.eRef > 0 ? this.eRef : 0;  // as Engine::noteOn latches it
        this.dNote = drivePairValid(this.drive) ? this.drive.slice() : [0, 0, 0];
        this.octCap = this.fitOctave(this.octave);   // a note from idle may take the choir back up
        this.capFor = this.octave;
      } else x.qs_set_pitch(h, hz);  // legato
      if (this.h2Run) this.h2Follow(hz, wasIdle || !this.h2Note);  // the choir's engine, on the same sample
    } else if (ev.type === 'noteOff') {
      if (this.held.length === 0) return;
      const wasSounding = this.held[this.held.length - 1] === ev.note;
      const before = this.held.length;
      this.removeHeld(ev.note);
      if (this.held.length === before) return;  // not held
      const two = this.h2Run && this.h2Note;
      if (this.held.length === 0) {
        x.qs_note_off(h);
        if (this.envStage !== 0) this.envStage = 4;
        if (two) x.qs_note_off(this.h2);
      } else if (wasSounding) {
        const hz = midiToHz(this.held[this.held.length - 1]) * this.bendMul;
        x.qs_set_pitch(h, hz);
        if (two) this.h2Follow(hz, false);
      }
    } else if (ev.type === 'allNotesOff') {
      if (this.held.length > 0) {
        this.held.length = 0;
        x.qs_note_off(h);
        if (this.envStage !== 0) this.envStage = 4;
        if (this.h2Run && this.h2Note) x.qs_note_off(this.h2);
      }
    }
  }

  // The second engine follows the first's note-on (`start`) or pitch change at hz, if the
  // two still fit the step budget at the octave in use. If they do not, it falls silent
  // here (on the note's first sample) and the next quantum moves the choir towards unison.
  h2Follow(hz, start) {
    const x = this.x;
    if (!this.stepsFit(this.octUsed)) { this.h2Note = false; return; }
    if (start) { x.qs_note_on(this.h2, hz * this.h2Mul, this.noteVel); this.h2Note = true; }
    else x.qs_set_pitch(this.h2, hz * this.h2Mul);
  }

  // Both engines' Probe solver steps per sample fit STEP_BUDGET with the choir at octave o.
  // The steps grow with the pitch (ceil of a constant times freq, the same constant for
  // both: same params, same eRef), so the second engine's are at most ceil(s1 * 2^o).
  // Scan steps once per hop and costs about the same at any octave.
  stepsFit(o) {
    if (o === 0 || !this.probe()) return true;
    if (this.poly) {
      // the melody engine is capped at POLY_STEP_BUDGET; the second engine is never capped
      // (a capped octave would sound flat), so it needs its note's full steps
      const need = this.x.qs_substep_need(this.h);
      return Math.min(need, POLY_STEP_BUDGET) + Math.min(6, Math.ceil(need * Math.pow(2, o))) <= POLY_STEP_BUDGET;
    }
    const s1 = this.x.qs_substeps(this.h);
    return s1 + Math.min(6, Math.ceil(s1 * Math.pow(2, o))) <= STEP_BUDGET;
  }

  probe() { return !this.params || Math.round(this.params[MAPPING_INDEX]) === 0; }

  // The octave nearest o, towards unison, that fits.
  fitOctave(o) {
    while (o !== 0 && !this.stepsFit(o)) o -= Math.sign(o);
    return o;
  }

  // ---- voices

  // Where a note starts: 1 the mono engine, 2 the PolyEngine, 0 nowhere (see Voices above).
  route(ev) {
    const song = typeof ev.track === 'number';
    if (this.poly) return song && ev.melody === true ? 1 : 2;
    return song && ev.melody === false ? 0 : 1;
  }

  // A note's key: its pitch when live, 128 * (1 + track) + pitch from a song.
  key(ev) { return typeof ev.track === 'number' ? 128 * (1 + ev.track) + ev.note : ev.note; }

  // A change of Voices, at the start of a quantum.
  applyVoices() {
    const x = this.x, poly = this.voices > 1;
    if (poly === this.poly && (!poly || x.qs_poly_polyphony(this.p) === this.voices)) return;
    if (poly) {
      x.qs_poly_set_polyphony(this.p, this.voices);  // a lower count fades out the voices above it
    } else {
      x.qs_poly_set_polyphony(this.p, 1);  // every poly voice fades out over 5 ms and its key is forgotten
      for (const [k, w] of this.where) if (w === 2) this.where.delete(k);
      this.pOn.clear();
      this.dropPGated();
    }
    this.poly = poly;
  }

  // A PolyEngine note event at offset `at` of the quantum starting at `start`, kept for the
  // second pass. A live note-off less than MIN_GATE after its key's note-on is deferred to
  // MIN_GATE after it, and a press of that key before then owns the release, as in mono.
  // A deferred note-off is tagged with its engine (`to`) and goes there whatever the key
  // was struck on since; an All notes off or a change to Mono drops the PolyEngine's.
  queueP(ev, k, start, at) {
    if (ev.type === 'noteOn') {
      const g = this.pGated.get(k);
      if (g) {
        const i = this.queue.indexOf(g);
        if (i >= 0) this.queue.splice(i, 1);
        this.pGated.delete(k);
      }
      this.where.set(k, 2);
      this.pOn.set(k, start + at);
    } else {
      const on = this.pOn.get(k);
      if (typeof ev.time !== 'number' && on !== undefined && start + at < on + this.minGate) {
        this.pGated.set(k, this.enqueue({ ...ev, time: (on + this.minGate) / sampleRate, to: 2 }));
        return;
      }
      if (this.pGated.get(k)?.ev === ev) this.pGated.delete(k);
      if (this.where.get(k) === 2) { this.where.delete(k); this.pOn.delete(k); }
    }
    this.pEvents.push(at, ev);
  }

  // Drops the PolyEngine's deferred live note-offs from the queue, so that one cannot
  // release the same key struck again after an All notes off or a change to Mono.
  dropPGated() {
    for (const g of this.pGated.values()) {
      const i = this.queue.indexOf(g);
      if (i >= 0) this.queue.splice(i, 1);
    }
    this.pGated.clear();
  }

  handleP(ev) {
    const x = this.x;
    if (ev.type === 'noteOn') x.qs_poly_note_on(this.p, this.key(ev), midiToHz(ev.note), Math.min(1, Math.max(0, +ev.velocity)));
    else if (ev.type === 'noteOff') x.qs_poly_note_off(this.p, this.key(ev));
    else x.qs_poly_all_notes_off(this.p);
  }

  // The PolyEngine over [from, to) of the quantum, with the mono path's output there (the
  // melody and its choir, or silence) mixed in as one more voice.
  renderP(from, to) {
    if (to <= from) return;
    this.x.qs_poly_process(this.p, this.plPtr + 4 * from, this.prPtr + 4 * from, to - from, this.lPtr + 4 * from, this.rPtr + 4 * from);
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
    this.toVoice(this.heapF);
    this.x.qs_voice_schedule(this.h, Math.max(0, frame - this.voiceBase), this.fPtr);
  }

  // A frame of the copy as the voice gets it: the noise follows Gain, and at octave -1
  // the formants are a bass's.
  toVoice(f) {
    f[9] *= this.noiseScale;
    f[10] *= this.noiseScale;
    if (this.octUsed === -1) {
      for (let k = 0; k < 4; ++k) { f[k] *= BASS_F; f[4 + k] *= BASS_B; }
    }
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
    this.toVoice(this.heapF);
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

  // Both engines that feed the output are idle (the second only counts while it holds a note).
  enginesIdle() {
    const x = this.x;
    return x.qs_active(this.h) === 0 && (!this.h2Run || !this.h2Note || x.qs_active(this.h2) === 0);
  }

  // Start driving the second engine at the start of a quantum, on the held note if any.
  startH2() {
    const x = this.x, h2 = this.h2;
    this.h2Run = true;
    this.h2Mul = Math.pow(2, this.octUsed);
    if (this.params) x.qs_set_params(h2, this.pPtr);
    // the reference the held note latched, so the two stay an exact octave apart even if
    // eRef has moved since (0: the note is on its classical estimate, and so is this one)
    x.qs_set_reference_energy(h2, this.eNote);
    x.qs_set_drive(h2, this.dNote[0], this.dNote[1], this.dNote[2]);
    this.h2Note = this.held.length > 0;
    if (this.h2Note) x.qs_note_on(h2, midiToHz(this.held[this.held.length - 1]) * this.h2Mul, this.noteVel);
    x.qs_set_reference_energy(h2, this.eRef);  // for the notes that start later (ignored by this one once latched)
    x.qs_set_drive(h2, this.drive[0], this.drive[1], this.drive[2]);
  }

  // The voice shapes the choir's sound in wlPtr/wrPtr[0..n) of the quantum starting at
  // `start`, and the note in lPtr/rPtr becomes the mix of the two.
  runVoice(start, n) {
    const x = this.x, h = this.h;
    const L = this.heapL, R = this.heapR, WL = this.heapWL, WR = this.heapWR;
    let fade = 0;  // +1 fade in, -1 fade out, over this quantum
    if (this.choirOn && !this.voiceLive) { this.startVoice(start); fade = 1; }
    else if (this.voiceBase + this.voiceDone !== start) this.startVoice(start);  // the clock jumped: realign
    else if (this.voiceSync) this.syncVoice(start);
    if (!this.choirOn || this.octCap !== this.octUsed) fade = -1;  // off, or a fresh voice at the new octave next
    // an octave change (the choir stays on) fades only the choir's part, out and then in;
    // turning the choir on or off crosses between the note alone and the mix
    const refresh = fade < 0 ? this.choirOn : fade > 0 && start === this.refadeAt;
    if (this.octUsed === 0) for (let i = 0; i < n; ++i) { WL[i] = L[i]; WR[i] = R[i]; }  // unison: a copy of the note
    else if (!this.h2Run) for (let i = 0; i < n; ++i) { WL[i] = 0; WR[i] = 0; }   // mix 0: the second engine rests
    x.qs_voice_process(h, this.wlPtr, this.wrPtr, n);
    this.voiceDone += n;

    // the loudness match: slow mean squares of the note and the choir, moved only by
    // quanta where both sound; bal is the ratio of their levels
    {
      let eN = 0, eC = 0;
      for (let i = 0; i < n; ++i) { eN += L[i] * L[i] + R[i] * R[i]; eC += WL[i] * WL[i] + WR[i] * WR[i]; }
      eN /= 2 * n; eC /= 2 * n;
      if (eN > BAL_FLOOR && eC > BAL_FLOOR) {
        if (this.pN === 0) { this.pN = eN; this.pC = eN; }  // the first: the ratio starts at 1 and moves at the followers' pace
        else {
          const a = 1 - Math.exp(-n / (BAL_TAU * sampleRate));
          this.pN += (eN - this.pN) * a;
          this.pC += (eC - this.pC) * a;
        }
        this.bal = Math.min(BAL_MAX, Math.max(1 / BAL_MAX, Math.sqrt(this.pN / this.pC)));
      }
    }

    // the mix: equal power on loudness-matched parts, note * cos(m pi / 2) * bal^-m and
    // choir * sin(m pi / 2) * bal^(1 - m), so at 0.5 both sit at the geometric mean of
    // their levels; exact at both ends; under a soft knee where the gains sum past 1
    const m = this.mix, r = this.bal;
    const td = m >= 1 ? 0 : m <= 0 ? 1 : Math.cos(m * Math.PI / 2) * Math.pow(r, -m);
    const tw = m <= 0 ? 0 : m >= 1 ? 1 : Math.sin(m * Math.PI / 2) * Math.pow(r, 1 - m);
    const pd = fade > 0 ? td : this.gD, pw = fade > 0 ? tw : this.gW;  // a fade in starts at the mix
    const ramp = pd !== td || pw !== tw;
    const knee = Math.max(KNEE_MIN, (3 - Math.max(pd + pw, td + tw)) / 2);
    const span = 1 - knee;
    for (let i = 0; i < n; ++i) {
      const dL = L[i], dR = R[i];
      let mL, mR;
      if (refresh) {  // the note keeps its gain, the choir's fades
        const a = ramp ? (i + 1) / n : 1;
        const g = fade > 0 ? (i + 1) / n : 1 - (i + 1) / n;
        const gd = pd + (td - pd) * a, gw = (pw + (tw - pw) * a) * g;
        mL = gd * dL + gw * WL[i];
        mR = gd * dR + gw * WR[i];
        if (knee < 1) {
          if (mL > knee) mL = knee + span * Math.tanh((mL - knee) / span);
          else if (mL < -knee) mL = -knee - span * Math.tanh((-mL - knee) / span);
          if (mR > knee) mR = knee + span * Math.tanh((mR - knee) / span);
          else if (mR < -knee) mR = -knee - span * Math.tanh((-mR - knee) / span);
        }
        L[i] = mL;
        R[i] = mR;
        continue;
      }
      if (!ramp && td === 0) { mL = WL[i]; mR = WR[i]; }        // the choir alone
      else if (!ramp && tw === 0) { mL = dL; mR = dR; }         // the note alone
      else {
        const a = ramp ? (i + 1) / n : 1;
        const gd = pd + (td - pd) * a, gw = pw + (tw - pw) * a;
        mL = gd * dL + gw * WL[i];
        mR = gd * dR + gw * WR[i];
        if (knee < 1) {
          if (mL > knee) mL = knee + span * Math.tanh((mL - knee) / span);
          else if (mL < -knee) mL = -knee - span * Math.tanh((-mL - knee) / span);
          if (mR > knee) mR = knee + span * Math.tanh((mR - knee) / span);
          else if (mR < -knee) mR = -knee - span * Math.tanh((-mR - knee) / span);
        }
      }
      if (fade !== 0) {
        const g = fade > 0 ? (i + 1) / n : 1 - (i + 1) / n;  // the choir's share
        L[i] = dL + (mL - dL) * g;
        R[i] = dR + (mR - dR) * g;
      } else {
        L[i] = mL;
        R[i] = mR;
      }
    }
    this.gD = td;
    this.gW = tw;

    // qs::Voice's double filter state decays into subnormals after a note and stays
    // there (wasm has no flush-to-zero), which triples the idle choir's CPU cost. Once
    // the engines are idle, nothing is scheduled, the shape makes no noise and the
    // voice's output has been exactly zero for 1 s, rebuild the voice: its output is
    // already 0, so the reset is inaudible, and from a zero state with zero input it stays exactly 0.
    let quiet = fade === 0 && this.vCount === 0 && this.enginesIdle();
    if (quiet) {
      this.shapeAt(start + n, this.curF);
      quiet = this.curF[9] === 0 && this.curF[10] === 0 || this.noiseScale === 0;
    }
    if (quiet) {
      for (let i = 0; i < n && quiet; ++i) if (WL[i] !== 0 || WR[i] !== 0) quiet = false;
    }
    if (!quiet) { this.voiceQuiet = 0; this.voiceRested = false; }
    else if (!this.voiceRested && (this.voiceQuiet += n) >= sampleRate) {
      this.startVoice(start + n);  // clock 0 at the next quantum's start: no realign there
      this.voiceRested = true;
    }
    if (fade < 0) {
      x.qs_voice_enable(h, 0);
      this.voiceLive = false;
      if (this.choirOn) this.refadeAt = start + n;  // an octave change: the next quantum fades the choir back in
    }
  }

  render(from, to) {
    if (to <= from) return;
    const x = this.x;
    x.qs_process(this.h, this.lPtr + 4 * from, this.rPtr + 4 * from, to - from);
    if (!this.h2Run) return;
    if (this.h2Note) x.qs_process(this.h2, this.wlPtr + 4 * from, this.wrPtr + 4 * from, to - from);
    else for (let i = from; i < to; ++i) { this.heapWL[i] = 0; this.heapWR[i] = 0; }  // no note since it started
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

    this.applyVoices();
    if (this.params) {
      if (this.paramsDirty) { this.heapP.set(this.params); this.paramsDirty = false; }
      x.qs_set_params(h, this.pPtr);
    }
    // the melody engine's cap: POLY_STEP_BUDGET beside the poly voices on Probe, as
    // PolyEngine::shareSteps caps only Probe voices; otherwise none (qs::kMaxSubsteps)
    const cap = this.poly && this.probe() ? POLY_STEP_BUDGET : 6;
    if (cap !== this.capSet) { x.qs_set_max_substeps(h, cap); this.capSet = cap; }
    x.qs_set_reference_energy(h, this.eRef);
    x.qs_set_drive(h, this.drive[0], this.drive[1], this.drive[2]);
    // the PolyEngine runs in poly mode, and after it until its voices have faded out
    const pUsed = this.poly || x.qs_poly_active_voices(this.p) > 0;
    if (pUsed) {
      if (this.params) x.qs_poly_set_params(this.p, this.pPtr);
      x.qs_poly_set_reference_energy(this.p, this.eRef);
      x.qs_poly_set_drive(this.p, this.drive[0], this.drive[1], this.drive[2]);
    }
    if (this.eNote === 0 && this.eRef > 0 && x.qs_active(h)) this.eNote = this.eRef;  // a note on the classical estimate takes the first one
    if (!drivePairValid(this.dNote) && drivePairValid(this.drive) && x.qs_active(h)) this.dNote = this.drive.slice();  // and the first drive pair
    // the step budget: a new wanted octave is fitted afresh; otherwise the choir only moves
    // towards unison here (a legato note went up), and back up at a note from idle
    if (this.octave !== this.capFor) { this.capFor = this.octave; this.octCap = this.fitOctave(this.octave); }
    else if (!this.stepsFit(this.octCap)) this.octCap = this.fitOctave(this.octCap);
    else if (this.h2Run && this.h2Note && this.octCap === this.octUsed && this.octCap !== 0 && this.probe() &&
             x.qs_substeps(h) + x.qs_substeps(this.h2) > (this.poly ? POLY_STEP_BUDGET : STEP_BUDGET)) {
      this.octCap = this.fitOctave(this.octCap - Math.sign(this.octCap));  // the steps taken, should they pass the bound
    }
    // the choir's engine: driven while the voice sounds at an octave other than unison and the mix lets it be heard
    if (this.choirOn && !this.voiceLive) this.octUsed = this.octCap;  // a fresh voice starts in this quantum
    const twoEngines = (this.choirOn || this.voiceLive) && this.octUsed !== 0 && (this.mix > 0 || this.gW !== 0);
    if (twoEngines && !this.h2Run) this.startH2();
    else if (!twoEngines) this.h2Run = false;
    else {
      if (this.params) x.qs_set_params(this.h2, this.pPtr);
      x.qs_set_reference_energy(this.h2, this.eRef);
      x.qs_set_drive(this.h2, this.drive[0], this.drive[1], this.drive[2]);
    }

    const start = currentFrame;
    let pos = 0, pPos = 0;  // where the mono engine and the PolyEngine's events have reached
    while (this.queue.length > 0 && this.queue[0].frame < start + n) {
      const { frame, ev } = this.queue.shift();
      let k = -1, w = 1;
      if (ev.type !== 'allNotesOff') {
        k = this.key(ev);
        w = ev.type === 'noteOn' ? this.route(ev) : ev.to ?? this.where.get(k) ?? this.route(ev);
        if (w === 0) continue;  // a song's other part, in mono
      }
      if (w === 2 || (ev.type === 'allNotesOff' && this.poly)) {  // the PolyEngine's, for the second pass
        const atP = Math.min(n, Math.max(pPos, frame - start));
        pPos = atP;
        if (w === 2) { this.queueP(ev, k, start, atP); continue; }
        this.pEvents.push(atP, ev);
      }
      if (ev.type === 'allNotesOff') { this.where.clear(); this.pOn.clear(); this.dropPGated(); }
      // the mono engine, as it always played
      const at = Math.min(n, Math.max(pos, frame - start));
      this.render(pos, at);
      pos = at;
      if (ev.type === 'noteOff' && typeof ev.time !== 'number' && this.held.length === 1 &&
          this.held[0] === ev.note && start + pos < this.onFrame + this.minGate) {
        this.gated = this.enqueue({ ...ev, time: (this.onFrame + this.minGate) / sampleRate, to: 1 });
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
      if (ev.type === 'noteOn') {
        this.where.set(k, 1);
        if (wasIdle) this.onFrame = start + pos;
      } else if (ev.type === 'noteOff' && this.where.get(k) === 1) this.where.delete(k);
    }
    this.render(pos, n);
    this.advanceEnv(n);

    this.pruneVoice(start);  // the copy stays current with the choir off too
    if (this.choirOn || this.voiceLive) this.runVoice(start, n);
    if (!this.voiceLive) this.h2Run = false;  // faded out: a later start begins afresh
    this.nextFrame = start + n;
    if (this.livePending && this.held.length === 0 && this.enginesIdle()) {
      this.livePending = false;  // the muted release tail is over
      this.glideToLive();
    }

    // the second pass: the PolyEngine split at its events, with the mono path mixed in
    let outL = this.heapL, outR = this.heapR;
    if (pUsed || this.pEvents.length > 0) {
      let p0 = 0;
      for (let i = 0; i < this.pEvents.length; i += 2) {
        const at = this.pEvents[i];
        this.renderP(p0, at);
        p0 = at;
        this.handleP(this.pEvents[i + 1]);
      }
      this.renderP(p0, n);
      this.pEvents.length = 0;
      outL = this.heapPL;
      outR = this.heapPR;
    }

    L.set(outL.subarray(0, n));
    if (R) R.set(outR.subarray(0, n));
    for (let c = 2; c < out.length; ++c) out[c].fill(0);

    this.samplesToSnapshot -= n;
    if (this.samplesToSnapshot <= 0) {
      this.samplesToSnapshot += this.samplesPerSnapshot;
      if (this.samplesToSnapshot <= 0) this.samplesToSnapshot = this.samplesPerSnapshot;
      this.postSnapshot();
    }
    return true;
  }

  // Advances the mirrored envelope by n samples (Engine::nextEnv, a segment at a time).
  advanceEnv(n) {
    const P = this.params;
    if (!P || this.envStage === 0) { this.env = 0; return; }
    const a = Math.max(P[22], 1e-4) * sampleRate, d = Math.max(P[23], 1e-4) * sampleRate;
    const s = Math.min(1, Math.max(0, P[24])), r = Math.max(P[25], 1e-4) * sampleRate;
    let left = n;
    while (left > 0 && this.envStage !== 0) {
      if (this.envStage === 1) {
        const need = Math.ceil((1 - this.env) * a);
        if (need > left) { this.env += left / a; left = 0; } else { this.env = 1; this.envStage = 2; left -= need; }
      } else if (this.envStage === 2) {
        const rate = (1 - s) / d, need = rate > 0 ? Math.ceil((this.env - s) / rate) : 0;
        if (need > left) { this.env -= left * rate; left = 0; } else { this.env = s; this.envStage = 3; left -= need; }
      } else if (this.envStage === 3) { this.env = s; left = 0; }
      else {
        const need = Math.ceil(this.env * r);
        if (need > left) { this.env -= left / r; left = 0; } else { this.env = 0; this.envStage = 0; left = 0; }
      }
    }
  }

  postSnapshot() {
    let buf = this.pool.pop();
    if (!buf) {
      if (this.inFlight >= MAX_SNAPSHOTS_IN_FLIGHT) return;  // the main thread is behind: skip
      buf = new Float32Array(SNAP_FLOATS);
    }
    // poly: the mono engine while it sounds (it plays only the sung melody there), otherwise
    // the PolyEngine's newest sounding voice with its envelope's level in slot 14
    const fromPoly = this.poly && !this.x.qs_active(this.h);
    const count = fromPoly ? this.x.qs_poly_snapshot(this.p, this.sPtr) : this.x.qs_snapshot(this.h, this.sPtr);
    buf.set(this.heapS.subarray(0, count));
    if (!fromPoly) buf[14] = this.x.qs_active(this.h) ? this.env : 0;  // the envelope's level (qs-api.js SNAP.env)
    this.inFlight++;
    this.port.postMessage({ type: 'snapshot', buffer: buf, count }, [buf.buffer]);
  }
}

registerProcessor('qs-processor', QsProcessor);
