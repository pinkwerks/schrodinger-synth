// Falling snow over the page, receding from the viewer. Purely decorative: the canvas takes no clicks, the
// animation stops when hidden or switched off, and it starts off for people who
// ask their system for reduced motion. The on/off choice is remembered per browser.

const canvas = document.getElementById('snow');
const button = document.getElementById('snowToggle');
const KEY = 'qs.snow';

function stored() {
  try { return localStorage.getItem(KEY); } catch { return null; }
}
function store(v) {
  try { localStorage.setItem(KEY, v); } catch { /* private mode: not remembered */ }
}

const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let on = stored() === null ? !reduce : stored() === '1';

const g = canvas.getContext('2d');
let flakes = [];
let w = 0, h = 0, dpr = 1, last = 0, frame = 0;

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  w = window.innerWidth;
  h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const want = Math.round(Math.min(160, (w * h) / 9000));
  while (flakes.length < want) flakes.push(newFlake(true));
  flakes.length = want;
}

// Receding snow: flakes start wide and close around the viewer and drift in toward
// the vanishing point at the top centre (the road's horizon), shrinking and fading as
// they go, so the scene flows away from us. Each flake has a depth z (0 = at the
// viewer, 1 = at the horizon) and an offset (X, Y) from the vanishing point, which
// perspective shrinks by (1 - z).
const VANISH_Y = 0.03;   // as web/scene.js HORIZON_FRAC
const RECEDE = [0.10, 0.22];  // depth per second (5 to 10 s from the viewer to the horizon)

function newFlake(anywhere) {
  const r = 0.8 + Math.random() * 2.2;
  return {
    z: anywhere ? Math.random() * 0.9 : Math.random() * 0.05,
    X: (Math.random() * 2 - 1) * w * 0.75,                  // wide around us
    Y: (Math.random() * 1.15 - 0.05) * h,                   // mostly below the horizon
    r,
    dz: RECEDE[0] + Math.random() * (RECEDE[1] - RECEDE[0]),
    fall: 8 + Math.random() * 14,                           // a little gravity, px/s up close
    sway: 6 + Math.random() * 16,
    phase: Math.random() * Math.PI * 2,
    freq: 0.4 + Math.random() * 0.8,
    alpha: 0.4 + Math.random() * 0.5,
  };
}

function draw(t) {
  frame = 0;
  if (!on) return;
  const dt = last ? Math.min((t - last) / 1000, 0.05) : 0;
  last = t;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const vx = w * 0.5, vy = h * VANISH_Y;
  g.fillStyle = '#ffffff';
  for (const f of flakes) {
    f.z += f.dz * dt;
    f.Y += f.fall * dt;
    f.phase += f.freq * dt;
    if (f.z >= 0.97) Object.assign(f, newFlake(false));
    const k = 1 - f.z;                                       // perspective scale
    const x = vx + (f.X + Math.sin(f.phase) * f.sway) * k;
    const y = vy + f.Y * k;
    if (y < -10 || y > h + 10 || x < -10 || x > w + 10) continue;
    g.globalAlpha = f.alpha * Math.pow(k, 0.7);
    g.beginPath();
    g.arc(x, y, 0.3 + f.r * 2.2 * k, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
  frame = requestAnimationFrame(draw);
}

function apply() {
  button.setAttribute('aria-pressed', on ? 'true' : 'false');
  button.style.opacity = on ? '1' : '0.55';
  if (on) {
    canvas.style.display = '';
    last = 0;
    if (!frame) frame = requestAnimationFrame(draw);
  } else {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    g.clearRect(0, 0, canvas.width, canvas.height);
    canvas.style.display = 'none';
  }
}

button.addEventListener('click', () => {
  on = !on;
  store(on ? '1' : '0');
  apply();
  button.blur();  // keep computer-keyboard playing working after a click
});
window.addEventListener('resize', resize);
resize();
apply();
