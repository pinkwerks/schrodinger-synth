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
  'boxWidth', 'anharmonic', 'field', 'leak',
];

export const SNAP_HEADER = 16;
export const SNAP = {
  n: 0, xMin: 1, xMax: 2, vDisplayMax: 3, time: 4, norm: 5, energy: 6, probeX: 7,
  scanLo: 8, scanHi: 9, substeps: 10, eRef: 11, active: 12, serial: 13,
};
export const MAX_GRID = 1024;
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

  // Returns { eRef, valid, eRefRaw, eMean, eSpread, eClassical, levels }. eRef is the
  // value to publish: 0 unless the analysis is valid, finite and positive.
  analyse(params, gridPoints = 512) {
    const eRef = this.x.qs_analyse(this.writeParams(params), gridPoints, this.analysisPtr);
    const a = this.f64(this.analysisPtr, 6);
    return { eRef, valid: a[0] === 1, eRefRaw: a[1], eMean: a[2], eSpread: a[3], eClassical: a[4], levels: a[5] };
  }

  createEngine(gridPoints = 512) {
    return new QsEngine(this, gridPoints);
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
  noteOn(freq, vel) { this.qs.x.qs_note_on(this.h, freq, vel); }
  noteOff() { this.qs.x.qs_note_off(this.h); }
  setPitch(freq) { this.qs.x.qs_set_pitch(this.h, freq); }
  substeps() { return this.qs.x.qs_substeps(this.h); }
  active() { return this.qs.x.qs_active(this.h) === 1; }
  step(count) { this.qs.x.qs_step(this.h, count); }

  // Renders n <= maxBlock frames into left[offset..] and right[offset..].
  process(left, right, n, offset = 0) {
    this.qs.x.qs_process(this.h, this.lPtr, this.rPtr, n);
    left.set(this.qs.f32(this.lPtr, n), offset);
    right.set(this.qs.f32(this.rPtr, n), offset);
  }

  // Returns a Float32Array copy (header + re, im, prob, v).
  snapshot() {
    const count = this.qs.x.qs_snapshot(this.h, this.snapPtr);
    return this.qs.f32(this.snapPtr, count).slice();
  }
}
