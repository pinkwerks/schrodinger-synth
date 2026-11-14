// Parameter definitions and presets, mirroring plugin/Source/Parameters.h and
// SchrodingerAudioProcessor::applyPreset in plugin/Source/PluginProcessor.cpp.
// test/node_test.mjs checks the ranges and presets against those C++ sources.

export const CHOICES = {
  potential: ['Harmonic', 'Square well', 'Double well', 'Barrier box'],
  mapping: ['Probe', 'Scan'],
  output: ['Re / Im', 'Prob', 'Mono'],
  lfoTarget: ['Depth', 'Width', 'Shift', 'Tilt'],
  lfo2Target: ['Depth', 'Width', 'Shift', 'Tilt'],
};

// Float parameters: range lo..hi, skew centre (null for linear), default and unit
// label. Defaults are the qs::Params defaults in core/include/qs/engine.h.
export const FLOATS = {
  mass: { name: 'Mass', lo: 0.05, hi: 5.0, centre: 1.0, def: 1.0 },
  depth: { name: 'Depth', lo: 0.1, hi: 50.0, centre: 5.0, def: 3.0 },
  width: { name: 'Width', lo: 0.5, hi: 14.0, centre: null, def: 4.0 },
  packetPos: { name: 'Packet pos', lo: -12.0, hi: 12.0, centre: null, def: 3.0 },
  momentum: { name: 'Momentum', lo: -6.0, hi: 6.0, centre: null, def: 0.0 },
  packetWidth: { name: 'Packet width', lo: 0.2, hi: 3.0, centre: null, def: 0.7 },
  probePos: { name: 'Probe pos', lo: -12.0, hi: 12.0, centre: null, def: 3.0 },
  scanSpeed: { name: 'Scan speed', lo: 0.1, hi: 40.0, centre: 4.0, def: 4.0 },
  lfoRate: { name: 'Rate', lo: 0.01, hi: 20.0, centre: 1.0, def: 0.5, label: 'Hz' },
  lfoAmount: { name: 'Amount', lo: 0.0, hi: 1.0, centre: null, def: 0.0 },
  lfo2Rate: { name: 'Rate', lo: 0.01, hi: 20.0, centre: 1.0, def: 0.2, label: 'Hz' },
  lfo2Amount: { name: 'Amount', lo: 0.0, hi: 1.0, centre: null, def: 0.0 },
  gain: { name: 'Gain', lo: 0.0, hi: 1.0, centre: null, def: 0.5 },
  attack: { name: 'Attack', lo: 0.001, hi: 5.0, centre: 0.1, def: 0.005, label: 's' },
  decay: { name: 'Decay', lo: 0.001, hi: 5.0, centre: 0.3, def: 0.3, label: 's' },
  sustain: { name: 'Sustain', lo: 0.0, hi: 1.0, centre: null, def: 1.0 },
  release: { name: 'Release', lo: 0.001, hi: 10.0, centre: 0.5, def: 0.25, label: 's' },
};

export const CHOICE_NAMES = { potential: 'Potential', mapping: 'Mapping', output: 'Output', lfoTarget: 'Target', lfo2Target: 'Target' };

// Bool parameters (0 / 1). A synced LFO runs at ratio x the note frequency and
// ignores its rate in Hz; an unsynced one runs at the rate and ignores the ratio.
export const BOOLS = {
  lfoSync: { name: 'Sync', def: 0, uses: 'lfoRatio', ignores: 'lfoRate' },
  lfo2Sync: { name: 'Sync', def: 0, uses: 'lfo2Ratio', ignores: 'lfo2Rate' },
};

// Synced-LFO ratios (LFO frequency / note frequency): a choice list, as the plugin's
// kLfoRatios / lfoRatioChoices in Parameters.h. The params hold the ratio itself
// (the qs::Params field), as an exact double: it is not rounded to float32, because
// the plugin passes kLfoRatios[index] to the engine unrounded.
export const LFO_RATIOS = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 1.25, 4 / 3, 1.5, 2, 2.5, 3, 4, 5, 6, 8];
export const LFO_RATIO_LABELS = ['x 1/4', 'x 1/3', 'x 1/2', 'x 2/3', 'x 3/4', 'x 1', 'x 5/4', 'x 4/3',
  'x 3/2', 'x 2', 'x 5/2', 'x 3', 'x 4', 'x 5', 'x 6', 'x 8'];
export const RATIOS = { lfoRatio: { name: 'Ratio to note', def: 1 }, lfo2Ratio: { name: 'Ratio to note', def: 1 } };
export const EXACT_FIELDS = new Set(Object.keys(RATIOS));
export function ratioIndex(r) {
  let best = 0;
  for (let i = 1; i < LFO_RATIOS.length; ++i) if (Math.abs(LFO_RATIOS[i] - r) < Math.abs(LFO_RATIOS[best] - r)) best = i;
  return best;
}
// Plugin parameter storage: float32 for every parameter except the ratio choices.
export function roundParam(key, v) { return EXACT_FIELDS.has(key) ? +v : Math.fround(v); }

export const DEFAULTS = {
  potential: 0, mapping: 0, output: 0,
  ...Object.fromEntries(Object.entries(FLOATS).map(([k, f]) => [k, f.def])),
  ...Object.fromEntries(Object.entries(BOOLS).map(([k, b]) => [k, b.def])),
  ...Object.fromEntries(Object.entries(RATIOS).map(([k, r]) => [k, r.def])),
  lfoTarget: 0,   // Depth
  lfo2Target: 2,  // Shift
};

// Groups and control order as the plugin editor (PluginEditor.cpp): [title, ids].
// Each id is a choice (CHOICES), a ratio choice (RATIOS), a toggle (BOOLS) or a
// slider (FLOATS).
export const GROUPS = [
  ['Potential', ['potential', 'mass', 'depth', 'width']],
  ['Packet', ['packetPos', 'momentum', 'packetWidth']],
  ['Readout', ['mapping', 'output', 'probePos', 'scanSpeed']],
  ['LFO 1', ['lfoTarget', 'lfoAmount', 'lfoSync', 'lfoRate', 'lfoRatio']],
  ['LFO 2', ['lfo2Target', 'lfo2Amount', 'lfo2Sync', 'lfo2Rate', 'lfo2Ratio']],
  ['Output / Envelope', ['gain', 'attack', 'decay', 'sustain', 'release']],
];

// JUCE NormalisableRange::setSkewForCentre: proportion = ((v - lo) / (hi - lo))^skew.
export function skewOf(f) {
  return f.centre == null ? 1 : Math.log(0.5) / Math.log((f.centre - f.lo) / (f.hi - f.lo));
}
export function toNormalised(f, v) {
  const t = Math.min(1, Math.max(0, (v - f.lo) / (f.hi - f.lo)));
  return Math.pow(t, skewOf(f));
}
export function fromNormalised(f, t) {
  const c = Math.min(1, Math.max(0, t));
  return f.lo + (f.hi - f.lo) * (c > 0 ? Math.exp(Math.log(c) / skewOf(f)) : 0);
}

// The analysis-relevant inputs (plugin Parameters.h sameAnalysisInputs): everything
// except probePos, scanSpeed, the LFO, gain and the envelope. Compared exactly, after
// the float32 rounding the plugin's parameter atomics apply.
export const ANALYSIS_FIELDS = ['potential', 'mapping', 'output', 'mass', 'depth', 'width', 'packetPos', 'momentum', 'packetWidth'];
export function sameAnalysisInputs(a, b) {
  return ANALYSIS_FIELDS.every((k) => Math.fround(a[k]) === Math.fround(b[k]));
}

// The fields applyPreset resets to the engine defaults before applying a preset.
const PHYSICS_FIELDS = ['potential', 'mapping', 'output', 'mass', 'depth', 'width', 'packetPos', 'momentum', 'packetWidth', 'probePos', 'scanSpeed'];

// The four plugin presets set only the physics fields, starting from the engine
// defaults, and leave the LFO, gain and envelope as they are (applyPreset).
// resetPreset() is the web version's Reset: the preset plus defaults everywhere else.
export const PRESETS = [
  {
    name: 'Harmonic',
    physicsOnly: true,
    values: { potential: 0, mapping: 0, output: 0, mass: 1.0, packetPos: 3.0, momentum: 0.0, packetWidth: 0.707, probePos: 3.0 },
  },
  {
    name: 'Square well',
    physicsOnly: true,
    values: { potential: 1, depth: 30.0, width: 10.0, packetPos: -2.0, momentum: 1.5, packetWidth: 0.7, probePos: 1.3, output: 0 },
  },
  {
    name: 'Double well',
    physicsOnly: true,
    values: { potential: 2, depth: 3.0, width: 4.0, packetPos: -2.6, momentum: 0.0, packetWidth: 0.45, probePos: -2.0, output: 1 },
  },
  {
    name: 'Barrier box',
    physicsOnly: true,
    values: { potential: 3, depth: 2.2, width: 0.6, packetPos: -8.0, momentum: 2.0, packetWidth: 1.5, mapping: 1, scanSpeed: 4.0, output: 0 },
  },
];

// Reset: every parameter back to its default, then preset `index` (or none, -1).
export function resetPreset(index) {
  const base = Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, roundParam(k, v)]));
  return index >= 0 && index < PRESETS.length ? applyPreset(base, index) : base;
}

// Returns the full parameter set after applying preset `index` to `current`.
export function applyPreset(current, index) {
  const pr = PRESETS[index];
  if (!pr) return { ...current };
  const next = pr.physicsOnly ? { ...current } : { ...DEFAULTS };
  if (pr.physicsOnly) for (const k of PHYSICS_FIELDS) next[k] = DEFAULTS[k];
  Object.assign(next, pr.values);
  for (const k of Object.keys(next)) next[k] = roundParam(k, next[k]);
  return next;
}

// ---------------------------------------------------------------- shareable links
// Settings travel in the URL fragment as key=value pairs, only for parameters that
// differ from their defaults, e.g. #v=1&potential=3&depth=2.2&lfoSync=1&lfoRatio=2.
// The fragment never reaches a server. Decoding is defensive: unknown keys are
// ignored, numbers are clamped to their ranges, choices and ratios are snapped to
// valid values, so a hand-edited or truncated link still opens.
export const LINK_VERSION = 1;

function short(v) { return String(Number.parseFloat(Number(v).toPrecision(7))); }

export function encodeParams(p) {
  const q = new URLSearchParams();
  q.set('v', String(LINK_VERSION));
  for (const k of Object.keys(DEFAULTS)) {
    const v = p[k];
    if (v === undefined || roundParam(k, v) === roundParam(k, DEFAULTS[k])) continue;
    if (k in RATIOS) q.set(k, LFO_RATIO_LABELS[ratioIndex(v)].replace('x ', ''));
    else q.set(k, short(v));
  }
  return q.toString();
}

function parseRatio(s) {
  const m = /^(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?$/.exec(s.trim());
  if (!m) return null;
  const r = m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1]);
  return Number.isFinite(r) && r > 0 ? LFO_RATIOS[ratioIndex(r)] : null;
}

// Returns a full parameter set, or null when the fragment holds no settings.
export function decodeParams(fragment) {
  const q = new URLSearchParams(String(fragment || '').replace(/^#/, ''));
  if (!q.has('v')) return null;
  const out = resetPreset(-1);
  for (const [k, raw] of q) {
    if (!(k in DEFAULTS)) continue;
    if (k in RATIOS) {
      const r = parseRatio(raw);
      if (r !== null) out[k] = r;
      continue;
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    if (k in CHOICES) out[k] = Math.min(CHOICES[k].length - 1, Math.max(0, Math.round(n)));
    else if (k in BOOLS) out[k] = n >= 0.5 ? 1 : 0;
    else if (k in FLOATS) out[k] = roundParam(k, Math.min(FLOATS[k].hi, Math.max(FLOATS[k].lo, n)));
  }
  return out;
}
