// Falling snow over the page, moving toward the viewer. Purely decorative: the canvas takes no clicks, the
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

// Forward motion: flakes start near the vanishing point at the top centre and, as
// they fall, spread outward, grow and speed up, as if we were moving into the snow.
// p = y / h is how far down the screen a flake is (0 at the top, 1 at the bottom).
const SPREAD = 0.55;   // outward speed per second, as a fraction of the distance from centre
const GROW = 1.6;      // a flake is (1 + GROW * p) times its base size near the bottom

function newFlake(anywhere) {
  const r = 0.6 + Math.random() * 1.8;
  const y = anywhere ? Math.random() * h : -6;
  // spawn concentrated around the centre; anywhere-spawns are spread as if already travelling
  const spawnHalf = 0.18 + (anywhere ? 0.6 * (y / Math.max(h, 1)) : 0);
  return {
    x: w * (0.5 + (Math.random() * 2 - 1) * spawnHalf),
    y,
    r,
    vy: 14 + r * 12 + Math.random() * 10,   // px per second at the top; grows with depth
    sway: 6 + Math.random() * 18,
    phase: Math.random() * Math.PI * 2,
    freq: 0.4 + Math.random() * 0.8,
    alpha: 0.35 + Math.random() * 0.5,
  };
}

function draw(t) {
  frame = 0;
  if (!on) return;
  const dt = last ? Math.min((t - last) / 1000, 0.05) : 0;
  last = t;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const cx = w * 0.5;
  g.fillStyle = '#ffffff';
  for (const f of flakes) {
    const p = Math.min(1, Math.max(0, f.y / h));
    f.y += f.vy * (0.6 + 1.2 * p) * dt;
    f.x += (f.x - cx) * SPREAD * (0.25 + p) * dt;
    f.phase += f.freq * dt;
    if (f.y > h + 8 || f.x < -40 || f.x > w + 40) Object.assign(f, newFlake(false));
    const x = f.x + Math.sin(f.phase) * f.sway * (0.4 + p);
    g.globalAlpha = f.alpha * (0.55 + 0.45 * p);
    g.beginPath();
    g.arc(x, f.y, f.r * (1 + GROW * p), 0, Math.PI * 2);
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
