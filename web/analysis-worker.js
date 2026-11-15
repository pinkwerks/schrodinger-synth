// Web Worker (module) that owns a second qs.wasm instance and runs
// qs::Engine::analyse() off the main thread and off the audio thread.
//
//   in:  { type: 'init', bytes }            wasm bytes from the main thread
//        { type: 'analyse', id, params }    params: Float64Array(36), C field order
//   out: { type: 'ready' }
//        { type: 'result', id, eRef, valid, eRefRaw, eMean, eSpread, eClassical, levels, energy, population, drive, ms }
//        { type: 'error', id?, message }
import { instantiateQs } from './qs-api.js';

let qs = null;
const backlog = [];

function analyse(m) {
  const t0 = performance.now();
  try {
    const r = qs.analyse(m.params, 512);
    postMessage({ type: 'result', id: m.id, ...r, ms: performance.now() - t0 });
  } catch (err) {
    postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
  }
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      qs = await instantiateQs(m.bytes);
      postMessage({ type: 'ready' });
      while (backlog.length) analyse(backlog.shift());
    } catch (err) {
      postMessage({ type: 'error', message: String(err && err.message || err) });
    }
  } else if (m.type === 'analyse') {
    if (qs) analyse(m); else backlog.push(m);
  }
};
