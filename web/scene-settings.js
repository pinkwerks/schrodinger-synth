// Scene settings: how the WebGL background moves and what it leaves behind. A "Scene
// settings" button after the header's Scene button opens a small panel; each setting is
// remembered per browser and applies at once. The highway (highway.js) reads them every
// frame from the object mountSceneSettings() returns.
//
// The defaults, the clamping and the storage format are pure and exported for
// test/highway_gl_test.mjs; nothing here touches the DOM at module load.

export const SETTINGS_KEY = 'qs.scene';

// name: [default, min, max] for the sliders; booleans default on. Lengths are in metres
// and speeds in km/h, as the panel shows them; the scene converts (highway.js, EYE_M).
export const RANGES = {
  speedKmh: [9.7, 2.4, 29],  // how fast everything travels away with no song's tempo to follow (a log slider)
  sway: [1, 0, 2],       // the camera's sway after the pointer, times the default
  handheld: [1, 0, 2],   // the camera's slow handheld drift, times the default
  bendRoll: [1, 0, 2],   // roll with the pitch bend, leaning into it, times the default
  treeMinM: [2, 0.5, 10],  // the shortest pines (the quietest sound plants them), metres
  treeMax: [15, 2, 25],  // the tallest pines (the loudest), metres
  bgTrees: [1, 0, 2],    // the background forest's density, times the default
  terrain: [1, 0, 2],    // the wavefunction terrain's height, times the default
  spectrum: [0, 0, 2],   // the sounding notes' energy levels sprayed on the road, times their brightness (0: off, the default)
  wanderSpeed: [1.5, 0.1, 10],  // how fast the ribbons wave: radians a second for a note's own frequency, times each partial's ratio (a log slider)
  runnerSpacingM: [1.1, 0.6, 2],  // the sleigh's runners this far apart, metres (each leaves a ribbon)
  ribbonBaseM: [0.05, 0, 1],      // the ribbons' lowest over their runners, metres
  ribbonSwingM: [0.6, 0, 2],      // and how far above that they swing, metres
  ribbonsPerNote: [6, 1, 12],    // how many of each note's strongest partials feed the ribbons (and its note tracks)
  ribbonMinCm: [1, 0.2, 20],   // a light ribbon's width at the softest velocity, centimetres
  ribbonMaxCm: [6, 0.5, 40],   // ... at the hardest
};
// the constants that shape the look, each clamped to a range that keeps the scene whole (the
// ground covers the screen, the lanes meet the keys); the panel shows them with RANGES, by
// subject (SECTIONS)
export const ADVANCED = {
  psiM: [0.5, 0, 0.9],            // |psi|^2 terrain height at its peak, metres
  bandFlat: [0.6, 0, 1],          // how far the land smooths to its own level under the notes' band (1: fully)
  leanMaxDeg: [12, 0, 30],        // how far the trees lean with the strongest probability flow, degrees
  snowMin: [150, 0, 900],         // flakes falling with no leak (a calm flurry)
  snowMax: [900, 50, 2000],       // ... in a full storm (a drain of 1 a second)
  speedMinKmh: [4.9, 1, 30],      // the travel speed for a song at 60 quarter notes a minute (following its tempo)
  speedMaxKmh: [14.6, 2, 60],     // ... at 180
  mountains: [1, 0, 2],           // the near hills on the snow, times the usual
  mountainM: [400, 0, 1500],      // the far range's peaks, metres high two and a half kilometres off
  treeDistM: [180, 30, 400],      // how far back the trees are kept, metres (180: where the fog is full)
  detail: [1, 0, 3],              // drifts and sastrugi, times the usual
  fogM: [40, 12, 360],            // how far you see into the night fog, metres (a log slider)
  lowEyeM: [1.2, 0.5, 1.8],       // the eye's height over the sleigh's runners (in its seat), so over the snow through the crane's lower half, metres (under a seated eye's height the sleigh fades)
  fovDeg: [55, 30, 90],           // the camera's field of view, top to bottom, degrees
  laneWidthCm: [8, 3, 20],        // each key's lane across the road (the note tracks), centimetres
  topNoteM: [8, 1, 35],          // the eye's height for the song's highest notes with the crane following them, metres (8: among the trees)
  highAboveM: [5, 0, 30],         // ... with it at the top: this far above the tallest trees (looking down)
  horizon: [0.3, 0.15, 0.5],      // where the horizon crosses with the view level, as a fraction of the window from the top
  lookUpDeg: [12, 0, 40],         // degrees the view tilts up with the crane at its bottom (Camera sway 1; the window may cap it: tiltCap)
  lookDownDeg: [11, 0, 34],       // degrees it tilts down with the eye high (the horizon always stays in view)
  swayTau: [0.45, 0.05, 2],       // seconds the sway takes to follow the pointer
  craneTau: [3, 0.2, 6],        // seconds the crane takes to glide to the notes' pitch (Crane follows the notes)
  handheldSpeed: [1, 0.25, 3],    // how fast the handheld drift wanders, times the usual
  moonHeight: [9, 2, 60],         // degrees above the horizon: the moon, and the light on the snow
  moonSide: [-8, -180, 180],      // degrees to the side (negative: left; 180 behind)
  terrainM: [81, 15, 90],         // how far out the wavefunction's history reaches, metres (the ring holds 92)
  auroraGain: [1, 0, 3],          // the northern lights' brightness, times the usual
  auroraHeight: [1, 0.4, 2],      // how tall their curtains hang, times the usual
  auroraDirDeg: [0, -180, 180],   // where their arc is centred, degrees from straight ahead (negative: left)
  auroraWidthDeg: [120, 30, 240], // how wide an arc of sky they spread across, degrees
  auroraDrift: [0.15, 0, 1],      // how far their rays drift back and forth along them, in curtain lengths
  auroraPeriod: [40, 5, 240],     // seconds a drift takes there and back (a log slider)
  sheen: [1, 0, 2],               // the moon's sheen on the snow and the trees, times the usual
  treeDensity: [1, 0.25, 2],      // how thick the forests grow, times the default (trees still keep apart)
  treeVariety: [1, 0, 2],         // how much the pines differ: width, taper, a few degrees off upright
  treesBehindM: [7, 2, 15],       // metres behind the viewer trees are planted, to come into view from the edges
  treeFadeM: [4, 0, 15],          // trees nearer the eye than this are seen through (fully within 3/8 of it), metres (0: never)
};
export const SWITCHES = ['tempo', 'trees', 'snow', 'trails', 'craneNotes', 'aurora', 'sleigh'];
const INT = new Set(['ribbonsPerNote']);   // whole-number sliders
const LOG = new Set(['auroraPeriod', 'wanderSpeed', 'speedKmh', 'treeMax', 'treeMinM', 'fogM', 'speedMinKmh', 'speedMaxKmh']);   // sliders that move in ratios: the input is log2 of the value
const UNITS = { fovDeg: '°', laneWidthCm: ' cm', runnerSpacingM: ' m', ribbonBaseM: ' m', ribbonSwingM: ' m', speedKmh: ' km/h', treeMax: ' m', treeMinM: ' m', leanMaxDeg: '°', speedMinKmh: ' km/h', speedMaxKmh: ' km/h', psiM: ' m', fogM: ' m', lowEyeM: ' m', ribbonMinCm: ' cm', ribbonMaxCm: ' cm', highAboveM: ' m', topNoteM: ' m', mountainM: ' m', treeDistM: ' m', treeFadeM: ' m', terrainM: ' m', treesBehindM: ' m', moonHeight: '°', moonSide: '°', lookUpDeg: '°', lookDownDeg: '°', auroraDirDeg: '°', auroraWidthDeg: '°', auroraPeriod: ' s' };

export function defaultSettings() {
  const s = {};
  for (const [k, [d]] of Object.entries(RANGES)) s[k] = d;
  for (const [k, [d]] of Object.entries(ADVANCED)) s[k] = d;
  for (const k of SWITCHES) s[k] = true;
  return s;
}

// Settings from anything (a parsed object, possibly old or tampered with): known keys
// only, numbers clamped to their range, booleans as booleans, the default for the rest.
export function clampSettings(x) {
  const s = defaultSettings();
  if (!x || typeof x !== 'object') return s;
  for (const [k, [, lo, hi]] of [...Object.entries(RANGES), ...Object.entries(ADVANCED)]) {
    const v = Number(x[k]);
    if (x[k] !== undefined && x[k] !== null && x[k] !== '' && Number.isFinite(v)) s[k] = Math.min(hi, Math.max(lo, v));
  }
  for (const k of SWITCHES) if (typeof x[k] === 'boolean') s[k] = x[k];
  return s;
}

// The settings that were radians before version 10: [old name, new name in degrees, old default].
// Renamed in version 11 (and their link names read under the new ones): [old, new].
const RENAMED = [['spiralSpeed', 'wanderSpeed']];
const RADIAN_KEYS = [['lookUp', 'lookUpDeg', 0.36], ['lookDown', 'lookDownDeg', 0.19]];

// From a Storage (localStorage), or the defaults when it is missing, empty, unreadable or
// not JSON.
export const SETTINGS_VERSION = 16;   // 3: lengths in metres and km/h, under new names (older numbers are dropped); 4: the crane; 5: the spectrum off
export function loadSettings(storage) {
  try {
    const raw = storage ? storage.getItem(SETTINGS_KEY) : null;
    const x = raw ? JSON.parse(raw) : null;
    // version 1 kept the horizon at 0.03, behind the header, leaving no room to look down
    if (x && typeof x === 'object' && x.v !== SETTINGS_VERSION && x.horizon === 0.03) delete x.horizon;
    // before the crane (version 4), Look down was a pointer tilt of 0.14
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 4) && x.lookDown === 0.14) delete x.lookDown;
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 5)) delete x.spectrum;   // 5: off by default
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 6)) delete x.lookDown;   // 6: the crane's high tilt
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 7)) {
      // 7: every signal through a min..max range
      if (x.moonSide === -35) delete x.moonSide;   // still the old default: the new one
    }
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 8)) delete x.spectrum;   // 8: the energy levels, on by default
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 9)) { delete x.spectrum; }
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 10)) {
      // 10: the tilts and the roll in degrees, under new names (the old radians converted; the
      // old defaults give way to the new ones)
      for (const [from, to, old] of RADIAN_KEYS) {
        if (typeof x[from] === 'number' && Math.abs(x[from] - old) > 1e-9) x[to] = (x[from] * 180) / Math.PI;
        delete x[from];
      }
    }   // 9: plain snow, and the light trails carry the energy levels (the paint off)
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 11)) {
      // 11: the ribbons wander rather than spiral, the same three settings renamed
      for (const [from, to] of RENAMED) if (x[from] !== undefined && x[to] === undefined) x[to] = x[from];
    }
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 12)) {
      // 12: no presents, and no roll from the pointer
      for (const k of ['gifts', 'giftsFly', 'presentMinM', 'presentMaxM', 'throwMinMs', 'throwMaxMs', 'rollDeg', 'rollAmt']) delete x[k];
    }
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 13)) {
      // 13: the ribbons are the runners' two (the per-note bundles' settings gone)
      for (const k of ['sleighDropM', 'wanderMinM', 'wanderMaxM', 'verticalRate', 'upDownSize', 'ribbonSpreadM']) delete x[k];
    }
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 14)) {
      // 14: a camera in the sleigh's seat, turning about the eye with a lens of its own (the
      // low eye, the horizon and the low tilt mean other things now: their new defaults)
      for (const k of ['lowEyeM', 'horizon', 'lookUpDeg']) delete x[k];
    }
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 15) && x.craneTau === 1.5) {
      delete x.craneTau;   // 15: Crane smoothing 0.8 s by default (still the old default: the new one)
    }
    if (x && typeof x === 'object' && (x.v === undefined || x.v < 16) && x.craneTau === 0.8) {
      delete x.craneTau;   // 16: Crane smoothing 3 s by default (still the old default: the new one)
    }
    return clampSettings(x);
  } catch {
    return defaultSettings();
  }
}

// Into a Storage; false if it could not be written (private mode, quota).
export function saveSettings(storage, s) {
  try {
    if (!storage) return false;
    storage.setItem(SETTINGS_KEY, JSON.stringify({ ...clampSettings(s), v: SETTINGS_VERSION }));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the link
// The page's link carries the scene settings that differ from the defaults, each under 's'
// and a capitalised short name (never one of params.js's link keys: those start lower
// case, as do v, tk and to); Wireframe never. main.js owns the URL: it asks encodeScene for
// the pairs, decodeScene to read a link, applyScene to use what it read, and onSceneChange
// to hear when to refresh the link.
export const LINK_NAMES = {
  speedKmh: 'sSpeed', tempo: 'sTempo', sway: 'sSway', handheld: 'sHand', bendRoll: 'sBend', treeMax: 'sTree', treeMinM: 'sTreeMin', leanMaxDeg: 'sLean', snowMin: 'sSnowMin', snowMax: 'sSnowMax', speedMinKmh: 'sSpeedMin', speedMaxKmh: 'sSpeedMax',
  bgTrees: 'sBg', terrain: 'sTerrain', spectrum: 'sSpec', trees: 'sTrees', snow: 'sSnow',
  highAboveM: 'sHigh', topNoteM: 'sTopNote', psiM: 'sPsi', bandFlat: 'sBand', mountains: 'sMtn', detail: 'sDrift',
  fogM: 'sFog', lowEyeM: 'sEye', horizon: 'sHorizon', fovDeg: 'sFov', laneWidthCm: 'sLane', lookUpDeg: 'sUpDeg', craneNotes: 'sCraneNotes', sleigh: 'sSleigh', ribbonsPerNote: 'sRibbons', aurora: 'sAurora', auroraGain: 'sAuroraGain', auroraHeight: 'sAuroraHeight', auroraDirDeg: 'sAuroraDir', auroraWidthDeg: 'sAuroraWidth', auroraDrift: 'sAuroraDrift', auroraPeriod: 'sAuroraPeriod', craneTau: 'sCraneTau', lookDownDeg: 'sDownDeg',
  swayTau: 'sTau', handheldSpeed: 'sHandRate', moonHeight: 'sMoonH', moonSide: 'sMoonS', terrainM: 'sDist', treesBehindM: 'sBehind', treeFadeM: 'sTreeFade', treeVariety: 'sVariety', treeDensity: 'sDensity', mountainM: 'sMount', sheen: 'sSheen', trails: 'sTrails', wanderSpeed: 'sWander', runnerSpacingM: 'sRunners', ribbonBaseM: 'sRibbonBase', ribbonSwingM: 'sRibbonSwing', ribbonMinCm: 'sRibbonMin', ribbonMaxCm: 'sRibbonMax', treeDistM: 'sTreeDist',
};
const short = (v) => String(Number.parseFloat(Number(v).toPrecision(5)));

// [key, value] pairs for the settings that differ from the defaults.
export function encodeScene(settings) {
  const d = defaultSettings(), s = clampSettings(settings), out = [];
  for (const [k, name] of Object.entries(LINK_NAMES)) {
    if (s[k] === d[k]) continue;
    out.push([name, typeof s[k] === 'boolean' ? (s[k] ? '1' : '0') : short(s[k])]);
  }
  return out;
}

// The scene settings a link fragment carries (clamped), or null when it carries none.
export function decodeScene(fragment) {
  const q = new URLSearchParams(String(fragment || '').replace(/^#/, ''));
  const byName = new Map(Object.entries(LINK_NAMES).map(([k, n]) => [n, k]));
  const out = {};
  let any = false;
  const oldNames = { sUp: 'lookUpDeg', sDown: 'lookDownDeg' };   // radians, before version 10 (sRoll: gone, ignored)
  const renamed = { sSpiral: 'wanderSpeed' };   // the same units, before version 11
  for (const [name, raw] of q) {
    const k = byName.get(name) || oldNames[name] || renamed[name];
    if (!k) continue;
    if (SWITCHES.includes(k)) { if (raw === '1' || raw === '0') { out[k] = raw === '1'; any = true; } continue; }
    if ((oldNames[name] || renamed[name]) && q.has(LINK_NAMES[k])) continue;   // the new name wins
    const v = Number(raw) * (oldNames[name] ? 180 / Math.PI : 1);
    if (raw.trim() === '' || !Number.isFinite(v)) continue;
    const [, lo, hi] = RANGES[k] || ADVANCED[k];
    out[k] = Math.min(hi, Math.max(lo, v));
    any = true;
  }
  return any ? out : null;
}

let live = null;                       // the mounted panel's settings, storage and redraw
const listeners = new Set();
let notifyTimer = null;
function notify() {
  if (notifyTimer !== null) clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => { notifyTimer = null; for (const cb of listeners) { try { cb(); } catch { /* a listener's own error */ } } }, 300);
}

// Where the window caps a setting now (the highway: Low tilt, as far as the horizon may come
// down above the keys), in the setting's own units, or null for none. The slider marks it, and
// its value shows the cap when it is set past it: the cap is shown, never silently applied.
export function setSettingCap(key, value) {
  if (!live) return;
  const v = Number.isFinite(value) ? value : null;
  if (live.caps[key] === v || (v !== null && live.caps[key] !== undefined && live.caps[key] !== null && Math.abs(live.caps[key] - v) < 0.05)) return;
  live.caps[key] = v;
  live.showCap(key);
}

// Uses (and saves) the settings in partial, a link's (decodeScene); the rest stay.
export function applyScene(partial) {
  if (!partial || !live) return false;
  const wire = live.settings.wire;
  Object.assign(live.settings, clampSettings({ ...live.settings, ...partial }), { wire });
  saveSettings(live.storage, live.settings);
  live.onChange(live.settings);
  live.show();
  return true;
}

// cb() is called (debounced) whenever the viewer changes a scene setting.
export function onSceneChange(cb) { listeners.add(cb); return () => listeners.delete(cb); }

const HELP = {
  moonHeight: 'How high the moon hangs: low, it rakes the snow and lights the slopes facing it',
  moonSide: 'Where the moon hangs, left (negative) or right: the snow is lit from there',
  mountainM: 'How high the far mountains stand on the horizon, in metres two and a half kilometres away',
  treeDistM: 'How far back the forest goes before the night swallows it',
  treeFadeM: 'Trees nearer your eye than this are seen through, so a trunk passing the sleigh does not fill the screen: 0 never fades them',
  sheen: 'How much the moon gleams on the snow and the pines',
  trails: 'A light ribbon from each of the sleigh\'s runners: the left rides the real part of the sounding energy levels\' phasor, the right its imaginary part, so they wave a quarter-cycle apart',
  sleigh: 'The sleigh we sit in, facing backward: its rear rail at the bottom of the view, the ribbons rising from behind it. It goes where the eye goes, riding the snow and flying up with the crane, and its runners\' ribbons trace its path',
  runnerSpacingM: 'How far apart the sleigh\'s runners, and so its two ribbons, run',
  ribbonBaseM: 'The ribbons\' lowest height over their runners',
  ribbonSwingM: 'How far above their lowest the ribbons swing with the sound',
  ribbonMinCm: 'How wide the softest note\'s light ribbons are',
  ribbonMaxCm: 'How wide the hardest note\'s light ribbons are',
  wanderSpeed: 'How fast the ribbons wave: each partial turns this fast times its ratio to its note, so harmonics repeat and inharmonic partials drift',
  treeDensity: 'How thick the forests grow, the signal\'s and the background\'s; however thick, no two pines stand on top of each other',
  treeVariety: 'How much each pine differs from the next: its width, its taper, and a few degrees off upright',
  treesBehindM: 'How far behind you the trees are planted, so they are standing long before they come into view',
  terrainM: 'How far out the wavefunction\'s history reaches before it settles into the snowfield',
  treeMinM: 'How tall the pines a quiet sound plants are',
  leanMaxDeg: 'How far the pines lean where the probability flows fastest',
  snowMin: 'How many flakes fall when no probability is leaking away',
  snowMax: 'How many flakes fall when it leaks away fast (a note with Leak up)',
  speedMinKmh: 'How fast we travel through a slow song (60 beats a minute), following its tempo',
  speedMaxKmh: 'How fast we travel through a quick song (180 beats a minute), following its tempo',
  treeMax: 'How tall the tallest pines grow: a loud passage plants them, a quiet one 2 m saplings',
  bgTrees: 'How thick the background forest is: pines no signal planted, scattered either side',
  bendRoll: 'How far the view leans into a pitch bend, like into a turn: 0 keeps it level',
  psiM: 'How high |psi|² raises the snow where it peaks',
  bandFlat: 'How smooth the land runs in front of the keys, following its own level, so the light ribbons run over an even road: 1 smooths it fully',

  mountains: 'How tall the far mountains on the horizon stand',
  detail: 'How deep the wind-cut drifts in the snow are',
  fogM: 'How far you see into the night fog',
  lowEyeM: 'The eye\'s height in the sleigh\'s seat, where the crane leaves it over its lower half (low notes, or the pointer low); lower than a seated eye and the sleigh fades away',
  fovDeg: 'How much the camera takes in, top to bottom: wider sees more of the sleigh and the sky at once, narrower brings the distance closer',
  laneWidthCm: 'How wide each key\'s lane is on the road, for the note tracks: the lanes run in the keys\' order, lowest left, centred on the sleigh\'s track',
  topNoteM: 'How high the eye rises for the song\'s highest notes, with Crane follows the notes on: its lowest notes keep it in the seat on the ground, and the middle of its range moves it most',
  highAboveM: 'How far above the tallest trees the eye rises, looking down over the forest, with the pointer at the top (Crane follows the notes off)',
  horizon: 'Where the horizon crosses the window with the view level, from its top: lower shows more sky, higher more of the road and the sleigh',
  lookUpDeg: 'How far the view tilts up with the eye low (the pointer at the bottom), showing the trees and the sky above you; the horizon stays above the window\'s bottom, so the window may cap it (the mark on the slider)',
  ribbonsPerNote: 'How many of each note\'s strongest energy levels feed the ribbons (and its note tracks), chosen as it starts (faint ones, under a twentieth of its strongest, never)',
  aurora: 'Curtains of northern lights far off in the sky ahead: their rays light up with the notes sounding, laid along them like a keyboard, and they fold gently with the phase of the wavefunction',
  auroraGain: 'How bright the northern lights glow (0: off)',
  auroraHeight: 'How tall the northern lights\' curtains hang',
  auroraDirDeg: 'Where the northern lights are centred: degrees from straight ahead down the road (negative: left)',
  auroraDrift: 'How far the northern lights\' rays drift back and forth along their curtains',
  auroraPeriod: 'How long the rays\' drift takes there and back, in seconds',
  auroraWidthDeg: 'How wide an arc of the sky the northern lights\' curtains spread across',
  craneNotes: 'The eye rises with the music: the song\'s lowest notes put it in the seat on the ground, looking up; its highest lift it to Top note height, looking down. Untick: the pointer\'s height moves it instead',
  craneTau: 'How slowly the eye glides to where the notes take it: longer is calmer',
  lookDownDeg: 'How far the view tilts down with the eye high (the pointer at the top), over the forest; the horizon never leaves the window',
  swayTau: 'How slowly the view follows the pointer, in seconds',
  handheldSpeed: 'How quickly the handheld drift wanders',
  speedKmh: 'How fast the road, the terrain and everything left on it travel away (9.7 km/h, a horse\'s trot, is the usual pace)',
  tempo: 'While a song plays, travel at its tempo, so a beat covers the same stretch of road in a slow carol as in a fast one',
  sway: 'How far the view leans after the pointer: 0 holds it still, 1 is the usual sway, 2 twice that',
  handheld: 'How much the view drifts, as if the camera were held: 0 holds it steady',
  terrain: 'How high the wavefunction\'s mountains rise: 0 flattens the snow, 2 doubles them',
  spectrum: 'Each sounding note sprays tracks into the snow of its own lane as you pass, a stripe per energy level (its ribbons\' own), as bright as each sounds, left there to recede: 0 turns them off',
  trees: 'The sound plants pines where the particle is likely, as tall as it is loud, and leaves them behind',
  snow: 'Snow falling in the scene, hanging in the air as we pass',
};
const LABEL = { sleigh: 'Show sleigh', ribbonsPerNote: 'Ribbons per note', aurora: 'Northern lights', auroraGain: 'Aurora brightness', auroraHeight: 'Aurora height', auroraDirDeg: 'Aurora direction', auroraWidthDeg: 'Aurora width', auroraDrift: 'Aurora drift', auroraPeriod: 'Aurora drift period', craneNotes: 'Crane follows the notes', craneTau: 'Crane smoothing (s)', ribbonMinCm: 'Ribbon thickness min', ribbonMaxCm: 'Ribbon thickness max', trails: 'Light trails', wanderSpeed: 'Ribbon wave speed', runnerSpacingM: 'Runner spacing', ribbonBaseM: 'Ribbon height', ribbonSwingM: 'Ribbon swing', sheen: 'Snow sheen', mountainM: 'Mountain height', treeDistM: 'Tree distance', treeFadeM: 'Fade trees near the camera', treeDensity: 'Tree density', treeVariety: 'Tree variety', treeMinM: 'Shortest trees', leanMaxDeg: 'Tree lean max', snowMin: 'Snow min', snowMax: 'Snow max', speedMinKmh: 'Speed min (tempo)', speedMaxKmh: 'Speed max (tempo)', treesBehindM: 'Trees planted behind', treeMax: 'Tallest trees', bgTrees: 'Background trees', moonHeight: 'Moon height', moonSide: 'Moon side', highAboveM: 'High eye height', topNoteM: 'Top note height', terrainM: 'Terrain distance', bendRoll: 'Roll with pitch bend', psiM: '|psi|² height', bandFlat: 'Band flattening', 
  mountains: 'Near hills', detail: 'Drifts', fogM: 'Fog visibility', lowEyeM: 'Low eye height', horizon: 'Horizon height', fovDeg: 'Field of view', laneWidthCm: 'Lane width', lookUpDeg: 'Low tilt', lookDownDeg: 'High tilt',
  swayTau: 'Sway smoothing (s)', handheldSpeed: 'Handheld speed', speedKmh: 'Travel speed', tempo: 'Follow the tempo', sway: 'Camera sway', handheld: 'Handheld', terrain: 'Terrain height', spectrum: 'Note tracks on the road', trees: 'Trees', snow: 'Falling snow' };

const CSS = `
#sceneSettings { position: relative; }
#sceneSettingsPanel {
  position: fixed; z-index: 60; min-width: 0; width: max-content; max-width: calc(100vw - 16px); overflow-y: auto; box-sizing: border-box;
  background: rgba(16, 37, 27, 0.92); border: 1px solid var(--glass-border, #3a6b49); border-radius: 6px;
  padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; color: var(--text, #f4efe2);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
}
#sceneSettingsPanel[hidden] { display: none; }
#sceneSettingsPanel label { display: flex; align-items: center; justify-content: space-between; gap: 10px; white-space: nowrap; }
#sceneSettingsPanel input[type="range"] { width: 120px; }
#sceneSettingsPanel .val { font-family: ui-monospace, monospace; font-size: 12px; width: 4.6em; text-align: right; color: var(--muted, #a7b8a4); }
#sceneSettingsPanel .ss-row { display: flex; flex-wrap: nowrap; gap: 6px; align-items: center; }
#sceneSettingsPanel .ss-track { position: relative; display: inline-flex; }
#sceneSettingsPanel .ss-cap { position: absolute; top: 15%; bottom: 15%; width: 2px; margin-left: -1px; background: rgba(200, 200, 200, 0.75); pointer-events: auto; }
#sceneSettingsPanel .ss-cap[hidden] { display: none; }
#sceneSettingsPanel button { align-self: flex-end; }
#sceneSettingsPanel details { display: flex; flex-direction: column; gap: 6px; }
#sceneSettingsPanel details > label { margin-top: 6px; }
#sceneSettingsPanel summary { cursor: pointer; color: var(--gold, #f2c35b); }
#sceneSettingsPanel { overflow-x: hidden; }
#sceneSettingsPanel details.section { border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 4px; }
#sceneSettingsPanel details.section > summary { font-weight: 600; }
#sceneSettingsPanel button.small { font-size: 11px; padding: 1px 6px; opacity: 0.85; }
#sceneSettingsPanel pre.stats { margin: 4px 0 0; font-size: 11px; color: var(--muted, #a7b8a4); white-space: pre-wrap; }
`;

// The button and its panel, after #sceneToggle (or at the end of the header). Returns the
// live settings object (updated in place), or the stored settings without a panel when
// there is no page to put it in.
// The panel's sections by subject, each setting in exactly one, the most used first; the
// first two open at first, then each remembers being open or closed (SECTIONS_KEY).
export const SECTIONS = [
  { name: 'Travel', help: 'How fast the sleigh carries you through the night, and whether a song\'s tempo sets it', keys: ['speedKmh', 'tempo', 'speedMinKmh', 'speedMaxKmh'] },
  { name: 'Camera', help: 'Where the eye goes: in the sleigh\'s seat and looking up for the song\'s lowest notes, lifted among the trees and looking down for its highest (with Crane follows the notes off, the pointer\'s height instead); a pitch bend rolls it', keys: ['craneNotes', 'craneTau', 'lowEyeM', 'lookUpDeg', 'topNoteM', 'highAboveM', 'lookDownDeg', 'bendRoll', 'handheld', 'handheldSpeed', 'swayTau', 'sway', 'horizon', 'fovDeg'] },
  { name: 'Ribbons (notes)', help: 'The two light ribbons the sleigh\'s runners leave behind us: the sound\'s phasor, real part left, imaginary part right', keys: ['trails', 'sleigh', 'ribbonsPerNote', 'runnerSpacingM', 'ribbonBaseM', 'ribbonSwingM', 'ribbonMinCm', 'ribbonMaxCm', 'wanderSpeed', 'spectrum', 'laneWidthCm'] },
  { name: 'Forest', help: 'The pines the sound plants where the packet is, and the background forest', keys: ['trees', 'treeMax', 'treeMinM', 'treeDensity', 'bgTrees', 'treeVariety', 'leanMaxDeg', 'treeDistM', 'treesBehindM', 'treeFadeM'] },
  { name: 'Land', help: 'The snow\'s shape: the wavefunction\'s history as hills, the road\'s band, drifts and mountains', keys: ['terrain', 'psiM', 'terrainM', 'bandFlat', 'detail', 'mountains', 'mountainM'] },
  { name: 'Snow and sky', help: 'The falling snow, the fog and the moon', keys: ['snow', 'snowMin', 'snowMax', 'fogM', 'aurora', 'auroraGain', 'auroraHeight', 'auroraDirDeg', 'auroraWidthDeg', 'auroraDrift', 'auroraPeriod', 'moonHeight', 'moonSide', 'sheen'] },
];
export const SECTIONS_KEY = 'qs.scene.sections';
// Whether section i is open: as remembered, else the first two.
export function sectionOpen(remembered, name, i) {
  return remembered && typeof remembered[name] === 'boolean' ? remembered[name] : i < 2;
}

// The settings the 2D road uses (its panel shows only these).
export const SETTINGS_2D = new Set(['speedKmh', 'tempo', 'speedMinKmh', 'speedMaxKmh', 'snow']);
export function mountSceneSettings(onChange = () => {}, { renderer = 'gl', debug = null } = {}) {
  const shows = (k) => renderer !== '2d' || SETTINGS_2D.has(k);
  const storage = (() => { try { return window.localStorage; } catch { return null; } })();
  const settings = loadSettings(storage);
  live = { settings, storage, onChange, show: () => {}, caps: {}, showCap: () => {} };
  settings.wire = typeof location !== 'undefined' && /[?&]glwire=1(&|$)/.test(location.search || '');
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined' || typeof document.addEventListener !== 'function') return settings;
  const anchor = document.getElementById('sceneToggle');
  const header = document.querySelector('header');
  if (!anchor && !header) return settings;

  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const wrap = document.createElement('span');
  wrap.id = 'sceneSettings';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '⚙ Scene settings';
  button.title = 'How the scenery moves and what it leaves behind';
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'sceneSettingsPanel');
  const panel = document.createElement('div');
  panel.id = 'sceneSettingsPanel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Scene settings');
  wrap.append(button, panel);
  if (anchor) anchor.after(wrap); else header.appendChild(wrap);

  const inputs = {};
  const changed = (el) => {
    saveSettings(storage, settings);
    onChange(settings);
    notify();
    if (el) el.blur();  // keep computer-keyboard playing working after a change
  };
  const slider = (k, lo, hi, parent) => {
    const label = document.createElement('label');
    label.title = HELP[k];
    const name = document.createElement('span');
    name.textContent = LABEL[k];
    const row = document.createElement('span');
    row.className = 'ss-row';   // (not .row: the page's own .row is a bordered, wrapping box)
    const input = document.createElement('input');
    const log = LOG.has(k);
    input.type = 'range';
    input.min = String(log ? Math.log2(lo) : lo); input.max = String(log ? Math.log2(hi) : hi); input.step = log ? '0.01' : INT.has(k) ? '1' : String((hi - lo) / 200);
    const val = document.createElement('span');
    val.className = 'val';
    input.addEventListener('input', () => {
      settings[k] = log ? Math.min(hi, Math.max(lo, 2 ** +input.value)) : +input.value;
      showCap(k);
      val.textContent = shown(k);
      onChange(settings);
      notify();
    });
    input.addEventListener('change', () => changed(input));
    // the input on a track that can carry a mark: where the window caps it (setSettingCap)
    const track = document.createElement('span');
    track.className = 'ss-track';
    const cap = document.createElement('span');
    cap.className = 'ss-cap';
    cap.hidden = true;
    track.append(input, cap);
    row.append(track, val);
    label.append(name, row);
    parent.appendChild(label);
    inputs[k] = { input, val, cap, lo, hi, log };
  };
  const toggle = (k, parent) => {
    const label = document.createElement('label');
    label.title = HELP[k];
    const name = document.createElement('span');
    name.textContent = LABEL[k];
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => { settings[k] = input.checked; changed(input); });
    label.append(name, input);
    parent.appendChild(label);
    inputs[k] = { input };
  };
  // the sections, each folding, remembered open or closed
  const remembered = (() => { try { return JSON.parse(storage && storage.getItem(SECTIONS_KEY)) || {}; } catch { return {}; } })();
  const remember = (name, on) => { remembered[name] = on; try { if (storage) storage.setItem(SECTIONS_KEY, JSON.stringify(remembered)); } catch { /* private mode */ } };
  const section = (name, help, i) => {
    const sec = document.createElement('details');
    sec.className = 'section';
    sec.open = sectionOpen(remembered, name, i);
    const sum = document.createElement('summary');
    sum.textContent = name;
    sum.title = help;
    sec.appendChild(sum);
    sec.addEventListener('toggle', () => { remember(name, sec.open); place(); });
    panel.appendChild(sec);
    return sec;
  };
  const defaults = defaultSettings();
  SECTIONS.forEach(({ name, help, keys }, i) => {
    const ks = keys.filter(shows);
    if (!ks.length) return;
    const sec = section(name, help, i);
    for (const k of ks) {
      if (SWITCHES.includes(k)) toggle(k, sec);
      else { const [, lo, hi] = RANGES[k] || ADVANCED[k]; slider(k, lo, hi, sec); }
    }
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'small';
    back.textContent = '↺ ' + name;
    back.title = `Back to the usual ${name.toLowerCase()} settings`;
    back.addEventListener('click', () => { for (const k of ks) settings[k] = defaults[k]; show(); changed(back); });
    sec.appendChild(back);
  });
  if (renderer !== '2d') {
    // Debug: for isolating what goes wrong. Live, not remembered, not in the link; ?gloff= ticks it.
    const dbg = section('Debug', 'Turn parts of the scene off, or look at one thing alone, to see where a problem comes from (none of these settings are remembered)', SECTIONS.length);
    const box = (text, title, checked, onToggle) => {
      const label = document.createElement('label');
      label.title = title;
      const name = document.createElement('span');
      name.textContent = text;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = checked;
      input.addEventListener('change', () => { onToggle(input.checked); input.blur(); });
      label.append(name, input);
      dbg.appendChild(label);
    };
    box('Wireframe', 'Draws the edges of the meshes (snow, trees, sleigh) over them', !!settings.wire, (on) => { settings.wire = on; onChange(settings); });
    if (debug) {
      const names = { filter: 'Terrain filter', moon: 'Moon', mountains: 'Far mountains', spectrum: 'Note tracks', trails: 'Light trails', detail: 'Drifts', displace: 'Ground shape',
        aurora: 'Northern lights', sleigh: 'Sleigh', light: 'Lighting', snow: 'Falling snow', stars: 'Stars', fog: 'Fog', pines: 'Trees' };
      for (const n of debug.switches) box(`Show: ${names[n] || n}`, `Untick to leave ${names[n] || n} out of the scene (?gloff=${n})`, !debug.off(n), (on) => debug.setOff(n, !on));
      const label = document.createElement('label');
      label.title = 'Look at one part of the ground\'s shading alone';
      const name = document.createElement('span');
      name.textContent = 'View';
      const sel = document.createElement('select');
      debug.views.forEach((v, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = v; sel.appendChild(o); });
      sel.addEventListener('change', () => { debug.setView(+sel.value); sel.blur(); });
      label.append(name, sel);
      dbg.appendChild(label);
      box('Freeze time', 'Stop the travel and the scene\'s clock (the picture keeps drawing): to look at one moment', false, (on) => debug.setFreeze(on));
      const stats = document.createElement('pre');
      stats.className = 'stats';
      dbg.appendChild(stats);
      setInterval(() => {
        if (panel.hidden || !dbg.open) return;
        const st = debug.stats();
        stats.textContent = `GPU ${st.gpu === null ? 'n/a' : st.gpu.toFixed(2) + ' ms'}   CPU ${st.cpu === null ? 'n/a' : st.cpu.toFixed(2) + ' ms'}\n${st.fps.toFixed(0)} frames/s   ${st.trees} trees   ${st.flakes} flakes`;
      }, 500);
    }
  }
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = '↺ Reset all';
  reset.title = 'Back to the usual scene: every section';
  reset.addEventListener('click', () => { const wire = settings.wire; Object.assign(settings, defaultSettings(), { wire }); show(); changed(reset); });
  panel.appendChild(reset);

  function fmt(k, x) {
    const u = UNITS[k];
    if (INT.has(k)) return String(Math.round(x));
    if (u) return `${x >= 10 ? x.toFixed(0) : x.toFixed(x >= 1 ? 1 : 2)}${u}`;
    return x.toFixed(Math.abs(x) < 0.1 && x !== 0 ? 3 : 2);
  }
  function shown(k) {
    const c = live.caps[k];
    return c !== null && c !== undefined && settings[k] > c + 0.05 ? `${fmt(k, c)}*` : fmt(k, settings[k]);
  }
  // a setting's cap on its slider: a grey mark where the window stops it, its value starred
  // (showing the cap) while it is set past it
  function showCap(k) {
    const it = inputs[k];
    if (!it || !it.cap) return;
    const c = live.caps[k];
    if (c === null || c === undefined || c >= it.hi) { it.cap.hidden = true; it.val.title = ''; it.val.textContent = shown(k); return; }
    const at = it.log ? (Math.log2(Math.max(c, it.lo)) - Math.log2(it.lo)) / (Math.log2(it.hi) - Math.log2(it.lo)) : (Math.max(c, it.lo) - it.lo) / (it.hi - it.lo);
    it.cap.hidden = false;
    it.cap.style.left = `${(100 * Math.min(1, Math.max(0, at))).toFixed(2)}%`;
    it.cap.title = `This window lets it go to ${fmt(k, c)} (the horizon stays above the keys)`;
    it.val.title = settings[k] > c + 0.05 ? `Set to ${fmt(k, settings[k])}; this window stops it at ${fmt(k, c)}` : '';
    it.val.textContent = shown(k);
  }
  function show() {
    for (const [k, { input, val }] of Object.entries(inputs)) {
      if (input.type === 'checkbox') input.checked = settings[k];
      else { input.value = String(LOG.has(k) ? Math.log2(settings[k]) : settings[k]); val.textContent = shown(k); showCap(k); }
    }
  }
  // fixed to the viewport under the button, kept on screen: the header wraps on narrow windows
  function place() {
    if (panel.hidden) return;
    const b = button.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    panel.style.width = '';
    const w = Math.min(panel.offsetWidth, vw - 16);
    panel.style.width = `${w}px`;
    const top = Math.max(8, Math.min(b.bottom + 6, vh - 120));
    panel.style.top = `${top}px`;
    panel.style.left = `${Math.min(Math.max(b.right - w, 8), vw - w - 8)}px`;
    panel.style.maxHeight = `${Math.max(80, vh - top - 8)}px`;
    // scrolling: room for the scrollbar too, so nothing scrolls sideways
    const bar = panel.offsetWidth - panel.clientWidth - 2;   // (less the border)
    if (bar > 0 && panel.scrollWidth > panel.clientWidth) {
      const w2 = Math.min(w + bar, vw - 16);
      panel.style.width = `${w2}px`;
      panel.style.left = `${Math.min(Math.max(b.right - w2, 8), vw - w2 - 8)}px`;
    }
  }
  function open(on) {
    panel.hidden = !on;
    button.setAttribute('aria-expanded', on ? 'true' : 'false');
    place();
  }
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, { passive: true });
  show();
  live.show = show;
  live.showCap = showCap;
  for (const k of Object.keys(live.caps)) showCap(k);
  button.addEventListener('click', () => { open(panel.hidden); button.blur(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) open(false); });
  document.addEventListener('pointerdown', (e) => { if (!panel.hidden && !wrap.contains(e.target)) open(false); });
  return settings;
}
