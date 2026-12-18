// Parameter definitions and presets, mirroring plugin/Source/Parameters.h and
// SchrodingerAudioProcessor::applyPreset in plugin/Source/PluginProcessor.cpp.
// test/node_test.mjs checks the ranges and presets against those C++ sources.

// LFO targets, in menu order: qs::LfoTarget's order without Gain (engine target 15), as the
// plugin's kLfoTargets / lfoTargetChoices() in Parameters.h. The params, and links, hold the
// engine's target (lfoTarget=16 is Drive); the plugin stores the menu index.
export const LFO_TARGETS = ['Depth', 'Width', 'Shift', 'Tilt', 'Mass', 'Box width', 'Anharmonic', 'Field',
  'Leak', 'Stretch', 'Probe pos', 'Scan speed', 'Packet pos', 'Momentum', 'Packet width', 'Drive', 'Probe width'];
export const LFO_TARGET_IDS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17];
export const TARGETS = new Set(['lfoTarget', 'lfo2Target']);
// The offered target nearest to v: a whole engine target 0..17, Gain (15, not offered) read
// as Packet width (14), as a link from before Drive and Probe width existed opened it.
export function snapTarget(v) {
  const r = Math.min(17, Math.max(0, Math.round(Number(v))));
  if (!Number.isFinite(r)) return 0;
  return r === 15 ? 14 : r;
}

export const CHOICES = {
  potential: ['Harmonic', 'Square well', 'Double well', 'Barrier box'],
  mapping: ['Probe', 'Scan'],
  output: ['Re / Im', 'Prob', 'Mono', 'Position', 'Direction'],
  probeFollow: ['Fixed', 'Follow packet'],
  lfoTarget: LFO_TARGETS,
  lfo2Target: LFO_TARGETS,
};

// Float parameters: range lo..hi, skew centre (null for linear), default and unit
// label. Defaults are the qs::Params defaults in core/include/qs/engine.h. An int one
// (Barriers, the plugin's AudioParameterInt) holds whole numbers only (roundParam).
export const FLOATS = {
  mass: { name: 'Mass', lo: 0.05, hi: 5.0, centre: 1.0, def: 1.0 },
  depth: { name: 'Depth', lo: 0.1, hi: 50.0, centre: 5.0, def: 3.0 },
  width: { name: 'Width', lo: 0.5, hi: 14.0, centre: null, def: 4.0 },
  boxWidth: { name: 'Box width', lo: 6.0, hi: 30.0, centre: null, def: 30.0 },
  barriers: { name: 'Barriers', lo: 1, hi: 8, centre: null, def: 1, int: true },
  anharmonic: { name: 'Anharmonic', lo: 0.0, hi: 0.1, centre: 0.01, def: 0.0 },
  field: { name: 'Field', lo: -1.0, hi: 1.0, centre: null, def: 0.0 },
  leak: { name: 'Leak', lo: 0.0, hi: 1.0, centre: null, def: 0.0 },
  lean: { name: 'Stretch', lo: -1.0, hi: 1.0, centre: null, def: 0.0 },
  packetPos: { name: 'Packet pos', lo: -12.0, hi: 12.0, centre: null, def: 3.0 },
  momentum: { name: 'Momentum', lo: -6.0, hi: 6.0, centre: null, def: 0.0 },
  packetWidth: { name: 'Packet width', lo: 0.2, hi: 3.0, centre: null, def: 0.7 },
  driveAmount: { name: 'Drive', lo: 0.0, hi: 1.0, centre: 0.05, def: 0.0 },
  probePos: { name: 'Probe pos', lo: -12.0, hi: 12.0, centre: null, def: 3.0 },
  probeWidth: { name: 'Probe width', lo: 0.0, hi: 6.0, centre: 1.5, def: 0.0 },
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

export const CHOICE_NAMES = { potential: 'Potential', mapping: 'Mapping', output: 'Output', probeFollow: 'Probe point', lfoTarget: 'Target', lfo2Target: 'Target' };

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
// Drive to (qs::Params::driveStep): the level the drive links to the main one, counted up
// or down the spectrum, a choice list as the plugin's kDriveSteps / driveStepChoices. The
// params, and links, hold the step itself (driveStep=-2); the plugin stores the index.
export const DRIVE_STEPS = [1, -1, 2, -2, 3, -3];
export const DRIVE_STEP_LABELS = ['1 up', '1 down', '2 up', '2 down', '3 up', '3 down'];
export const STEPS = { driveStep: { name: 'Drive to', def: 1 } };
// The valid step nearest to v (0 reads as 1 up, as the engine reads it).
export function snapStep(v) {
  const r = Math.round(Math.min(3, Math.max(-3, Number(v))));
  return Number.isFinite(r) && r !== 0 ? r : 1;
}

// Plugin parameter storage: float32 for every parameter except the ratio choices; Barriers
// is an integer parameter.
export function roundParam(key, v) {
  if (EXACT_FIELDS.has(key)) return +v;
  return FLOATS[key]?.int ? Math.round(v) : Math.fround(v);
}

export const DEFAULTS = {
  potential: 0, mapping: 0, output: 0,
  ...Object.fromEntries(Object.entries(FLOATS).map(([k, f]) => [k, f.def])),
  ...Object.fromEntries(Object.entries(BOOLS).map(([k, b]) => [k, b.def])),
  ...Object.fromEntries(Object.entries(RATIOS).map(([k, r]) => [k, r.def])),
  ...Object.fromEntries(Object.entries(STEPS).map(([k, r]) => [k, r.def])),
  probeFollow: 0,
  lfoTarget: 0,   // Depth
  lfo2Target: 2,  // Shift
};

// Groups and control order as the plugin editor (PluginEditor.cpp): [title, ids].
// Each id is a choice (CHOICES), a ratio choice (RATIOS), a step choice (STEPS), a
// toggle (BOOLS) or a slider (FLOATS).
export const GROUPS = [
  ['Potential', ['potential', 'mass', 'depth', 'width', 'boxWidth', 'barriers', 'anharmonic', 'field', 'lean', 'leak']],
  ['Packet', ['packetPos', 'momentum', 'packetWidth']],
  ['Drive', ['driveStep', 'driveAmount']],
  ['Readout', ['mapping', 'output', 'probeFollow', 'probePos', 'probeWidth', 'scanSpeed']],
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
// except probePos, scanSpeed, the LFO, gain, the envelope, driveAmount, probeFollow and
// probeWidth. Compared exactly, after the float32 rounding the plugin's parameter atomics apply.
export const ANALYSIS_FIELDS = ['potential', 'mapping', 'output', 'mass', 'depth', 'width', 'packetPos', 'momentum', 'packetWidth', 'boxWidth', 'anharmonic', 'field', 'lean', 'barriers', 'driveStep'];
export function sameAnalysisInputs(a, b) {
  return ANALYSIS_FIELDS.every((k) => Math.fround(a[k]) === Math.fround(b[k]));
}

// Knobs that only mean something in some modes, and when they are shown. Everything
// not listed is always shown. (Mirrored in plugin/Source/PluginEditor.cpp.)
export const SHOWN_WHEN = {
  depth: (p) => p.potential !== 0,       // the harmonic well has no depth or width
  width: (p) => p.potential !== 0,
  boxWidth: (p) => p.potential === 3,    // barrier box only
  barriers: (p) => p.potential === 3,
  probePos: (p) => p.mapping === 0,      // probe mapping only
  probeWidth: (p) => p.mapping === 0,
  probeFollow: (p) => p.mapping === 0 && p.output !== 3,  // and not Position, whose ears stay put
  scanSpeed: (p) => p.mapping === 1,     // scan mapping only
};

// LFO targets that do nothing in the current potential or mapping: greyed out in the
// target lists (as the plugin editor). Indices into LFO_TARGETS (menu indices).
export const TARGET_SHOWN_WHEN = {
  5: (p) => p.potential === 3,    // Box width
  10: (p) => p.mapping === 0,     // Probe pos
  11: (p) => p.mapping === 1,     // Scan speed
  16: (p) => p.mapping === 0,     // Probe width
};

// The fields applyPreset resets to the engine defaults before applying a preset.
const PHYSICS_FIELDS = ['potential', 'mapping', 'output', 'mass', 'depth', 'width', 'boxWidth', 'anharmonic', 'field', 'leak', 'lean', 'packetPos', 'momentum', 'packetWidth', 'probePos', 'scanSpeed',
  'barriers', 'driveAmount', 'driveStep', 'probeFollow', 'probeWidth'];

// The plugin presets set only the physics fields, starting from the engine
// defaults, and leave the LFO, gain and envelope as they are (applyPreset).
// resetPreset() is the preset plus defaults everywhere else (START, and Reset all).
export const PRESETS = [
  {
    name: 'Harmonic',
    help: 'A parabolic bowl with the packet started off to one side: it rocks back and forth, and the evenly spaced levels give a clean tone of harmonic partials.',
    physicsOnly: true,
    values: { potential: 0, mapping: 0, output: 0, mass: 1.0, packetPos: 3.0, momentum: 0.0, packetWidth: 0.707, probePos: 3.0 },
  },
  {
    name: 'Square well',
    help: 'A flat box with steep walls: the packet bounces between them, and the levels spread as n squared, a hollow, glassy tone.',
    physicsOnly: true,
    values: { potential: 1, depth: 30.0, width: 10.0, packetPos: -2.0, momentum: 1.5, packetWidth: 0.7, probePos: 1.3, output: 0 },
  },
  {
    name: 'Double well',
    help: 'Two dips with a barrier between them: the packet starts in one and tunnels to the other and back, heard as slow beats.',
    physicsOnly: true,
    values: { potential: 2, depth: 3.0, width: 4.0, packetPos: -2.6, momentum: 0.0, packetWidth: 0.45, probePos: -2.0, output: 1 },
  },
  {
    name: 'Barrier box',
    help: 'How the page opens: a long box with one bump that the moving packet splits on, part reflected and part let through, read as a wavetable (Scan) so you hear its shape change.',
    physicsOnly: true,
    values: { potential: 3, depth: 2.2, width: 3.0, packetPos: -8.0, momentum: 2.0, packetWidth: 1.5, mapping: 1, scanSpeed: 4.0, output: 0 },
  },
  {
    name: 'Lattice',
    help: 'Five equal barriers in the box, a small crystal: each partial becomes a cluster of close partials that beat against each other, a chorus made by the physics.',
    physicsOnly: true,
    values: { potential: 3, mapping: 0, output: 0, barriers: 5, depth: 10.0, width: 0.5, boxWidth: 30.0, packetPos: -7.6, momentum: 2.0, packetWidth: 1.0, probePos: 2.5 },
  },
  {
    name: 'Rabi',
    help: 'A slightly uneven bowl with the Drive on: the probability swings between the lowest level and the next one up, so the tone slowly breathes, about 1.6 times a second at A3.',  // Drive to: 1 up, the default
    physicsOnly: true,
    values: { potential: 0, mapping: 0, output: 0, anharmonic: 0.02, packetPos: 0.0, momentum: 0.0, packetWidth: 0.707, probePos: 1.0, driveAmount: 0.03 },
  },
  {
    name: 'Tunnel pan',
    help: 'The double well with an ear in each dip (Position output): as the packet tunnels, the sound moves from one side to the other and back.',
    physicsOnly: true,
    values: { potential: 2, mapping: 0, output: 3, depth: 3.0, width: 4.0, packetPos: -2.0, momentum: 0.0, packetWidth: 0.5, probePos: 2.0 },
  },
  {
    name: 'Split',
    help: 'The barrier box in Direction output: what gets through the bump goes to the right ear, what bounces off goes to the left.',
    physicsOnly: true,
    values: { potential: 3, mapping: 1, output: 4, depth: 2.2, width: 0.6, packetPos: -8.0, momentum: 2.0, packetWidth: 1.5, scanSpeed: 4.0 },
  },
  {
    name: 'Follow',
    help: 'A packet held in one well of a wide double well, with the listening point riding on it (Follow packet): push it with Packet pos or an LFO on Shift and the sound stays with it.',
    physicsOnly: true,
    values: { potential: 2, mapping: 0, output: 0, depth: 4.0, width: 8.0, packetPos: -4.0, momentum: 0.0, packetWidth: 0.54, probePos: 0.0, probeFollow: 1 },
  },
];

// Every parameter back to its default, then preset `index` (or none, -1).
export function resetPreset(index) {
  const base = Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, roundParam(k, v)]));
  return index >= 0 && index < PRESETS.length ? applyPreset(base, index) : base;
}

// The page opens on this preset, and Reset all returns to it. Links store only what
// differs from START, so the opening sound is no fragment.
export const START_PRESET = 3;  // Barrier box, as the plugin's uiDefaults()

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
// differ from the page's opening settings (START), e.g. #v=2&depth=3&lfoSync=1&lfoRatio=2.
// Version 1 links stored differences from the engine defaults (DEFAULTS), and version 2
// from the Barrier box when its Width was 0.6; both still open as they were made. A key a link lacks takes the base's value, so a link made before
// a parameter existed opens with it at its default, which leaves the sound as it was.
// The fragment never reaches a server. Decoding is defensive: unknown keys are
// ignored, numbers are clamped to their ranges, choices, ratios and steps are snapped to
// valid values, so a hand-edited or truncated link still opens.
export const LINK_VERSION = 3;
export const START = resetPreset(START_PRESET);
const linkBase = (version) => (version === 1 ? resetPreset(-1) : version === 2 ? { ...START, width: roundParam('width', 0.6) } : START);

function short(v) { return String(Number.parseFloat(Number(v).toPrecision(7))); }

export function encodeParams(p) {
  const q = new URLSearchParams();
  q.set('v', String(LINK_VERSION));
  for (const k of Object.keys(DEFAULTS)) {
    const v = p[k];
    if (v === undefined || roundParam(k, v) === START[k]) continue;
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
  const out = { ...linkBase(Number(q.get('v'))) };
  for (const [k, raw] of q) {
    if (!(k in DEFAULTS)) continue;
    if (k in RATIOS) {
      const r = parseRatio(raw);
      if (r !== null) out[k] = r;
      continue;
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    if (k in STEPS) out[k] = snapStep(n);
    else if (TARGETS.has(k)) out[k] = snapTarget(n);
    else if (k in CHOICES) out[k] = Math.min(CHOICES[k].length - 1, Math.max(0, Math.round(n)));
    else if (k in BOOLS) out[k] = n >= 0.5 ? 1 : 0;
    else if (k in FLOATS) out[k] = roundParam(k, Math.min(FLOATS[k].hi, Math.max(FLOATS[k].lo, n)));
  }
  return out;
}

// ---------------------------------------------------------------- voices
// The plugin's "voices" parameter (Parameters.h voicesChoices(): index 0 Mono, index i is
// i + 1 voices): how many notes sound at once, 1 (Mono) to 8. Not an engine parameter:
// never in DEFAULTS or the packed params; worklet.js takes it as { type: 'voices', value }.
// Every load starts at the page's default, VOICES_DEFAULT or Mono on a phone (main.js), and
// a link carries it as voices=<count> when it differs from that default (the plugin's own
// default is 8). VOICES_DEFAULT plays every part of every built-in song but One Horse Open Sleigh's last; on that song, on Harmonic,
// the development laptop underran with 6 and kept up with 4 (web/README.md, "Voices").
export const VOICE_CHOICES = ['Mono', '2', '3', '4', '5', '6', '7', '8'];
export const VOICES_DEFAULT = 6;

export function clampVoices(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(VOICE_CHOICES.length, Math.max(1, n)) : VOICES_DEFAULT;
}

// The voices a fragment carries (clamped to 1..8), or null when it carries none.
export function decodeVoices(fragment) {
  const q = new URLSearchParams(String(fragment || '').replace(/^#/, ''));
  const raw = q.get('voices');
  if (raw === null || raw.trim() === '' || !Number.isFinite(Number(raw))) return null;
  return clampVoices(raw);
}

// ---------------------------------------------------------------- transposition
// Shifts everything played (songs, both keyboards, Web MIDI) by key semitones plus
// oct octaves. Not an engine parameter: never in DEFAULTS or the packed params. In
// a link it travels as tk (semitones) and to (octaves), only when non-zero.
export const TRANSPOSE = { key: { lo: -12, hi: 12 }, oct: { lo: -3, hi: 3 } };

const clampInt = (v, lo, hi) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : 0;
};

export function clampTranspose(key, oct) {
  return { key: clampInt(key, TRANSPOSE.key.lo, TRANSPOSE.key.hi), oct: clampInt(oct, TRANSPOSE.oct.lo, TRANSPOSE.oct.hi) };
}

export const transposeSemitones = (t) => t.key + 12 * t.oct;

// The pitch a played note sounds at, clamped to MIDI 0..127.
export function transposeNote(note, semitones) {
  return Math.min(127, Math.max(0, note + semitones));
}

// encodeParams plus the transposition keys and the voices (when not dflt, the page's
// default for this device).
export function encodeLink(p, t, voices = VOICES_DEFAULT, dflt = VOICES_DEFAULT) {
  const q = new URLSearchParams(encodeParams(p));
  if (t && t.key) q.set('tk', String(t.key));
  if (t && t.oct) q.set('to', String(t.oct));
  if (clampVoices(voices) !== clampVoices(dflt)) q.set('voices', String(clampVoices(voices)));
  return q.toString();
}

// The transposition in a fragment, clamped to whole steps in range; 0 when absent.
export function decodeTranspose(fragment) {
  const q = new URLSearchParams(String(fragment || '').replace(/^#/, ''));
  return clampTranspose(q.get('tk') ?? 0, q.get('to') ?? 0);
}
