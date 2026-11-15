// On-screen piano (mouse, pen and touch, with glissando) and computer-keyboard
// play. Both call the same noteOn/noteOff callbacks.

const BLACK = new Set([1, 3, 6, 8, 10]);
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (n) => `${NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
export const isBlack = (n) => BLACK.has(n % 12);

// Key positions as fractions of the keyboard's width, indexed by note - lo: white keys
// share the width equally, a black key is 0.64 of a white one centred on the boundary
// to its left. The piano's CSS and the note highway (highway.js) both come from this.
export function keyLayout(lo, hi) {
  const count = hi - lo + 1;
  const left = new Float64Array(count), width = new Float64Array(count), black = new Uint8Array(count);
  let whites = 0;
  for (let n = lo; n <= hi; ++n) if (!BLACK.has(n % 12)) whites++;
  const ww = 1 / whites;
  let wi = 0;
  for (let n = lo; n <= hi; ++n) {
    const i = n - lo;
    if (BLACK.has(n % 12)) {
      black[i] = 1;
      left[i] = (wi - 0.32) * ww;
      width[i] = 0.64 * ww;
    } else {
      left[i] = wi * ww;
      width[i] = ww;
      wi++;
    }
  }
  return { lo, hi, left, width, black };
}

export class PianoKeyboard {
  constructor(container, { lo = 36, hi = 96, noteOn, noteOff }) {
    this.el = container;
    this.lo = lo;
    this.hi = hi;
    this.noteOn = noteOn;
    this.noteOff = noteOff;
    this.keys = new Map();      // note -> element
    this.lit = new Map();       // note -> count of sources holding it
    this.pointers = new Map();  // pointerId -> note
    this.build();
  }

  build() {
    this.el.textContent = '';
    this.el.classList.add('piano');
    // read by the note highway, which redraws its lanes when the version changes
    this.layout = keyLayout(this.lo, this.hi);
    this.layoutVersion = (this.layoutVersion || 0) + 1;
    for (let n = this.lo; n <= this.hi; ++n) {
      const k = document.createElement('div');
      const i = n - this.lo;
      const black = this.layout.black[i] === 1;
      k.className = black ? 'key black' : 'key white';
      k.dataset.note = String(n);
      k.style.left = `${this.layout.left[i] * 100}%`;
      k.style.width = `${this.layout.width[i] * 100}%`;
      if (!black && n % 12 === 0) {
        const lab = document.createElement('span');
        lab.textContent = noteName(n);
        k.appendChild(lab);
      }
      this.el.appendChild(k);
      this.keys.set(n, k);
    }
    this.el.addEventListener('pointerdown', (e) => this.down(e));
    this.el.addEventListener('pointermove', (e) => this.move(e));
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) this.el.addEventListener(t, (e) => this.up(e));
    this.el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  noteAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const key = el && el.closest && el.closest('.key');
    return key && this.el.contains(key) ? +key.dataset.note : null;
  }

  // Velocity from how far down the key was struck: higher on the key is softer.
  velocityAt(note, y) {
    const r = this.keys.get(note).getBoundingClientRect();
    return Math.min(1, Math.max(0.2, 0.35 + 0.65 * ((y - r.top) / Math.max(1, r.height))));
  }

  down(e) {
    const note = this.noteAt(e.clientX, e.clientY);
    if (note === null) return;
    e.preventDefault();
    this.el.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, note);
    this.noteOn(note, this.velocityAt(note, e.clientY));
  }

  move(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const note = this.noteAt(e.clientX, e.clientY);
    const prev = this.pointers.get(e.pointerId);
    if (note === null || note === prev) return;
    this.pointers.set(e.pointerId, note);
    this.noteOn(note, this.velocityAt(note, e.clientY));  // on first, so the glide is legato
    this.noteOff(prev);
  }

  up(e) {
    if (!this.pointers.has(e.pointerId)) return;
    const note = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    this.noteOff(note);
  }

  setLit(note, on) {
    const c = (this.lit.get(note) || 0) + (on ? 1 : -1);
    if (c <= 0) this.lit.delete(note); else this.lit.set(note, c);
    this.keys.get(note)?.classList.toggle('down', c > 0);
  }

  clearLit() {
    for (const n of this.lit.keys()) this.keys.get(n)?.classList.remove('down');
    this.lit.clear();
  }
}

// A W S E D F T G Y H U J K = C .. C (by physical key position), Z / X = octave down / up.
const CODES = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ', 'KeyK'];
const PLAY_CODES = new Set([...CODES, 'KeyZ', 'KeyX']);

export class ComputerKeyboard {
  constructor({ noteOn, noteOff, onOctave, base = 60 }) {
    this.noteOn = noteOn;
    this.noteOff = noteOff;
    this.onOctave = onOctave;
    this.base = base;
    this.down = new Map();  // code -> note (as struck, so an octave change mid-hold releases correctly)
    window.addEventListener('keydown', (e) => this.keydown(e));
    window.addEventListener('keyup', (e) => this.keyup(e));
    window.addEventListener('blur', () => this.releaseAll());
  }

  // A focused select keeps only the keys that do not play: a select can hold focus
  // without a change event (a click on its label, Escape out of its list), and a played
  // key would otherwise pick an option by type-ahead.
  static typingInto(e) {
    const t = e.target;
    if (t && t.tagName === 'SELECT') return !PLAY_CODES.has(e.code);
    return t && (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox' && t.type !== 'radio' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  keydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || ComputerKeyboard.typingInto(e)) return;
    if (e.target && e.target.tagName === 'SELECT') e.target.blur();  // give the keys back; preventDefault below stops the type-ahead
    if (e.code === 'KeyZ' || e.code === 'KeyX') {
      if (!e.repeat) {
        this.base = Math.min(96, Math.max(24, this.base + (e.code === 'KeyZ' ? -12 : 12)));
        this.onOctave?.(this.base);
      }
      e.preventDefault();
      return;
    }
    const i = CODES.indexOf(e.code);
    if (i < 0) return;
    e.preventDefault();
    if (e.repeat || this.down.has(e.code)) return;
    const note = this.base + i;
    this.down.set(e.code, note);
    this.noteOn(note, 0.8);
  }

  keyup(e) {
    const note = this.down.get(e.code);
    if (note === undefined) return;
    this.down.delete(e.code);
    this.noteOff(note);
  }

  releaseAll() {
    for (const note of this.down.values()) this.noteOff(note);
    this.down.clear();
  }
}
