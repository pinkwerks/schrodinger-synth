// JS wrapper over qs.wasm, shared by the analysis worker and the Node tests.
// worklet.js carries its own copy of the few calls it needs, so that the
// AudioWorklet module has no imports.
//
// The C API and the params/snapshot layouts are documented in src/qs_wasm.cpp.

export const PARAM_FIELDS = [
  'potential', 'mapping', 'output',
  'mass', 'depth', 'width',
  'packetPos', 'momentum', 'packetWidth',
  'probePos', 'scanSpeed',
  'lfoTarget', 'lfoRate', 'lfoAmount', 'lfoSync', 'lfoRatio',
  'lfo2Target', 'lfo2Rate', 'lfo2Amount', 'lfo2Sync', 'lfo2Ratio',
  'gain', 'attack', 'decay', 'sustain', 'release',
  'boxWidth', 'anharmonic', 'field', 'leak', 'lean',
  'barriers', 'driveAmount', 'driveStep', 'probeFollow', 'probeWidth',
];

export const SNAP_HEADER = 24;
export const SNAP = {
  n: 0, xMin: 1, xMax: 2, vDisplayMax: 3, time: 4, norm: 5, energy: 6, probeX: 7,
  scanLo: 8, scanHi: 9, substeps: 10, eRef: 11, active: 12, serial: 13,
  env: 14,  // the envelope's level 0..1 (the engine's; worklet.js puts its own mirror there in mono)
  probeX2: 16,     // Position (Probe): the left ear; probeX otherwise
  probeWidth: 17,  // the listening window in use, 0 = a point
  meanX: 18,       // <x> of the state shown
  driveGap: 19,    // the level gap the drive runs at, 0 = no drive
  preview: 20,     // 1: no note sounds, and this shows the landscape and packet the next note starts from
  driveField: 21,  // the drive's field D now: the state feels V(x) + D x
  driveAmp: 22,    // its amplitude A: D swings between -A and A (0 = no drive)
};
export const MAX_GRID = 1024;
export const VOICE_FIELDS = 13;  // qs::kVoiceFields: F1-F4, B1-B4, voiced, aspiration, frication, fricF, fricB
export const VOWELS = ['ah', 'eh', 'ee', 'oh', 'oo'];  // qs::voiceVowel(0..4)
export const SNAP_FLOATS = SNAP_HEADER + 4 * MAX_GRID;

// Params object -> Float64Array in C field order. Values are rounded to float32
// first, because the plugin stores every parameter in a std::atomic<float>; the
// two LFO ratios are the exception (the plugin maps a choice index to an exact
// double ratio).
const EXACT = new Set(['lfoRatio', 'lfo2Ratio']);
export function packParams(p, out = new Float64Array(PARAM_FIELDS.length)) {
  for (let i = 0; i < PARAM_FIELDS.length; ++i) {
    const k = PARAM_FIELDS[i];
    out[i] = EXACT.has(k) ? +p[k] : Math.fround(+p[k]);
  }
  return out;
}

// The module has no imports today (checked by test/node_test.mjs). If a future
// toolchain adds WASI imports, they are stubbed here by name; anything else fails
// loudly instead of being papered over.
export function wasmImports(module) {
  const known = {
    proc_exit: () => { throw new Error('qs.wasm called proc_exit'); },
    fd_write: () => 0, fd_close: () => 0, fd_seek: () => 0,
    environ_sizes_get: () => 0, environ_get: () => 0,
    emscripten_notify_memory_growth: () => {},
  };
  const imports = {};
  for (const imp of WebAssembly.Module.imports(module)) {
    if (imp.kind !== 'function' || !(imp.name in known)) {
      throw new Error(`qs.wasm needs an unknown import ${imp.module}.${imp.name}`);
    }
    (imports[imp.module] ??= {})[imp.name] = known[imp.name];
  }
  return imports;
}

export async function instantiateQs(bytes) {
  const module = await WebAssembly.compile(bytes);
  const instance = await WebAssembly.instantiate(module, wasmImports(module));
  instance.exports._initialize?.();
  return new QsWasm(instance.exports);
}

export class QsWasm {
  constructor(exports) {
    this.x = exports;
    this.memory = exports.memory;
    if (exports.qs_param_count() !== PARAM_FIELDS.length) {
      throw new Error(`qs.wasm takes ${exports.qs_param_count()} params, qs-api.js has ${PARAM_FIELDS.length}: rebuild`);
    }
    this.paramPtr = exports.qs_malloc(8 * PARAM_FIELDS.length);
    this.analysisPtr = exports.qs_malloc(8 * exports.qs_analysis_count());
  }

  f32(ptr, n) { return new Float32Array(this.memory.buffer, ptr, n); }
  f64(ptr, n) { return new Float64Array(this.memory.buffer, ptr, n); }

  writeParams(params) {
    const dst = this.f64(this.paramPtr, PARAM_FIELDS.length);
    if (params.length !== undefined && params.length !== PARAM_FIELDS.length) throw new Error(`params: expected ${PARAM_FIELDS.length} values`);
    if (params instanceof Float64Array || Array.isArray(params)) dst.set(params);
    else packParams(params, dst);
    return this.paramPtr;
  }

  // Returns { eRef, valid, eRefRaw, eMean, eSpread, eClassical, levels, energy, population,
  // drive }. eRef is the value to publish: 0 unless the analysis is valid, finite and positive.
  // energy and population (Float64Array(levels), copies) are the most populated
  // eigenlevels of the initial packet, by population: the partials the Probe read-out plays.
  // drive is [driveFrom, driveTo, driveDipole] for setDrive: the main level, the level
  // driveStep away, and |<to|x|from>| (all 0 when that level is off the spectrum); driveValid,
  // whether the engine will drive that pair (qs::Analysis::driveValid).
  analyse(params, gridPoints = 512) {
    const eRef = this.x.qs_analyse(this.writeParams(params), gridPoints, this.analysisPtr);
    const a = this.f64(this.analysisPtr, this.x.qs_analysis_count());
    const n = Math.max(0, Math.min(64, a[5] | 0));
    return { eRef, valid: a[0] === 1, eRefRaw: a[1], eMean: a[2], eSpread: a[3], eClassical: a[4], levels: a[5],
      energy: a.slice(6, 6 + n), population: a.slice(70, 70 + n), drive: [a[134], a[135], a[136]],
      driveValid: a[137] === 1 };
  }

  createEngine(gridPoints = 512) {
    return new QsEngine(this, gridPoints);
  }

  // qs::voiceVowel(index) as a Float32Array(VOICE_FIELDS).
  vowel(index) {
    const p = this.x.qs_malloc(4 * VOICE_FIELDS);
    this.x.qs_voice_vowel(index, p);
    const v = this.f32(p, VOICE_FIELDS).slice();
    this.x.qs_free(p);
    return v;
  }
}

export class QsEngine {
  constructor(qs, gridPoints) {
    this.qs = qs;
    const x = qs.x;
    this.h = x.qs_create(gridPoints);
    if (!this.h) throw new Error('qs_create failed');
    this.maxBlock = 0;
    this.lPtr = 0;
    this.rPtr = 0;
    this.snapPtr = x.qs_malloc(4 * SNAP_FLOATS);
    this.framePtr = x.qs_malloc(4 * VOICE_FIELDS);
  }

  // Frees the engine and its buffers; the object is unusable afterwards.
  destroy() {
    const x = this.qs.x;
    for (const p of [this.lPtr, this.rPtr, this.snapPtr, this.framePtr]) if (p) x.qs_free(p);
    x.qs_destroy(this.h);
    this.h = 0;
  }

  prepare(sampleRate, maxBlock) {
    const x = this.qs.x;
    if (this.lPtr) { x.qs_free(this.lPtr); x.qs_free(this.rPtr); }
    this.maxBlock = maxBlock;
    this.lPtr = x.qs_malloc(4 * maxBlock);
    this.rPtr = x.qs_malloc(4 * maxBlock);
    x.qs_prepare(this.h, sampleRate, maxBlock);
  }

  setParams(params) { this.qs.x.qs_set_params(this.h, this.qs.writeParams(params)); }
  setReferenceEnergy(e) { this.qs.x.qs_set_reference_energy(this.h, e); }
  setDrive(from, to, dipole) { this.qs.x.qs_set_drive(this.h, from, to, dipole); }
  noteOn(freq, vel) { this.qs.x.qs_note_on(this.h, freq, vel); }
  noteOff() { this.qs.x.qs_note_off(this.h); }
  setPitch(freq) { this.qs.x.qs_set_pitch(this.h, freq); }
  substeps() { return this.qs.x.qs_substeps(this.h); }
  active() { return this.qs.x.qs_active(this.h) === 1; }
  step(count) { this.qs.x.qs_step(this.h, count); }

  // Renders n <= maxBlock frames into left[offset..] and right[offset..]. With the
  // voice enabled, it shapes the same buffers right after the engine (as the worklet).
  process(left, right, n, offset = 0) {
    this.qs.x.qs_process(this.h, this.lPtr, this.rPtr, n);
    this.qs.x.qs_voice_process(this.h, this.lPtr, this.rPtr, n);
    left.set(this.qs.f32(this.lPtr, n), offset);
    right.set(this.qs.f32(this.rPtr, n), offset);
  }

  // The formant voice this engine owns (src/qs_wasm.cpp documents the calls).
  writeFrame(frame) { const f = this.qs.f32(this.framePtr, VOICE_FIELDS); f.set(frame.subarray ? frame.subarray(0, VOICE_FIELDS) : frame.slice(0, VOICE_FIELDS)); return this.framePtr; }
  voiceReset(sampleRate) { this.qs.x.qs_voice_reset(this.h, sampleRate); }
  voiceEnable(on) { this.qs.x.qs_voice_enable(this.h, on ? 1 : 0); }
  voiceVowel(index) { this.qs.x.qs_voice_set_vowel(this.h, index); }
  voiceSetNow(frame) { this.qs.x.qs_voice_set_now(this.h, this.writeFrame(frame)); }
  voiceSchedule(at, frame) { return this.qs.x.qs_voice_schedule(this.h, at, this.writeFrame(frame)) === 1; }
  voiceClear() { this.qs.x.qs_voice_clear(this.h); }
  voicePending() { return this.qs.x.qs_voice_pending(this.h); }
  voiceNow() { return this.qs.x.qs_voice_now(this.h); }

  // Returns a Float32Array copy (header + re, im, prob, v).
  snapshot() {
    const count = this.qs.x.qs_snapshot(this.h, this.snapPtr);
    return this.qs.f32(this.snapPtr, count).slice();
  }
}
