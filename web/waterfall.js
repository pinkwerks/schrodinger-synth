// WebGL2 waterfall: an RGBA32F ring texture of 1024 x 256 texels, one row per
// snapshot, newest row drawn at the top and history scrolling down. The row
// layout and the ring indexing follow plugin/Source/WaterfallMath.h:
//   R, G = Re psi, Im psi divided by the row's peak |psi|   (|(R, G)| <= 1)
//   B    = |psi|^2 divided by the row's peak |psi|^2          (0..1)
//   A    = V / vDisplayMax, clamped to 0..1
// Two shading modes: probability heat (colormap of sqrt(B)) and phase domain
// colouring (hue = arg psi, brightness = |psi|). V is a faint grey wash in both.
// History is cleared when n, xMin or xMax change.
import { SNAP, SNAP_HEADER } from './qs-api.js';

export const ROWS = 256;
export const TEX_WIDTH = 1024;

// Pure: snapshot -> RGBA row (Float32Array(4 * TEX_WIDTH)). Returns texels written.
export function normaliseRow(snap, out) {
  const n = Math.min(Math.max(snap[SNAP.n] | 0, 0), TEX_WIDTH);
  const re = SNAP_HEADER, im = re + n, pr = im + n, v = pr + n;
  let probPeak = 0;
  for (let i = 0; i < n; ++i) {
    const p = snap[pr + i];
    if (Number.isFinite(p) && p > probPeak) probPeak = p;
  }
  const has = probPeak > 1e-30;
  const invProb = has ? 1 / probPeak : 0;
  const invAbs = has ? 1 / Math.sqrt(probPeak) : 0;
  const vMax = snap[SNAP.vDisplayMax] > 0 ? snap[SNAP.vDisplayMax] : 1;
  const fin = (x) => (Number.isFinite(x) ? x : 0);
  const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
  for (let i = 0; i < n; ++i) {
    out[4 * i] = clamp(fin(snap[re + i] * invAbs), -1, 1);
    out[4 * i + 1] = clamp(fin(snap[im + i] * invAbs), -1, 1);
    out[4 * i + 2] = clamp(fin(snap[pr + i] * invProb), 0, 1);
    out[4 * i + 3] = clamp(fin(snap[v + i] / vMax), 0, 1);
  }
  return n;
}

const VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 frag;
uniform sampler2D uTex;
uniform int uHead;     // ring row of the newest snapshot
uniform int uFilled;   // rows written since the last clear
uniform int uN;        // texels per row in use
uniform int uMode;     // 0 heat, 1 phase

vec3 heat(float t) {   // night pine -> holly red -> ribbon gold -> snow
  t = clamp(t, 0.0, 1.0);
  vec3 a = vec3(0.02, 0.06, 0.04);
  vec3 b = vec3(0.10, 0.36, 0.20);
  vec3 c = vec3(0.80, 0.16, 0.22);
  vec3 d = vec3(0.98, 0.78, 0.36);
  vec3 e = vec3(1.0, 0.99, 0.95);
  if (t < 0.25) return mix(a, b, t / 0.25);
  if (t < 0.55) return mix(b, c, (t - 0.25) / 0.30);
  if (t < 0.82) return mix(c, d, (t - 0.55) / 0.27);
  return mix(d, e, (t - 0.82) / 0.18);
}

vec3 hsv(float h, float s, float v) {
  vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return v * mix(vec3(1.0), k, s);
}

void main() {
  int age = int(floor((1.0 - vUv.y) * float(${ROWS})));
  age = clamp(age, 0, ${ROWS - 1});
  if (age >= uFilled || uN <= 0) { frag = vec4(0.024, 0.07, 0.047, 1.0); return; }
  int row = (uHead - age + ${ROWS}) % ${ROWS};   // age <= ROWS - 1, so never negative
  int col = clamp(int(floor(vUv.x * float(uN))), 0, uN - 1);
  vec4 t = texelFetch(uTex, ivec2(col, row), 0);
  vec3 c;
  if (uMode == 0) {
    c = heat(sqrt(t.b));
  } else {
    float mag = clamp(length(t.rg), 0.0, 1.0);
    float hue = atan(t.g, t.r) / 6.28318530718 + 0.5;
    c = hsv(hue, 0.85, mag);
  }
  c += (1.0 - c) * t.a * 0.22;   // V as a faint grey wash (screen blend)
  frag = vec4(c, 1.0);
}`;

export class Waterfall {
  constructor(canvas) {
    this.canvas = canvas;
    this.mode = 0;
    this.head = -1;
    this.filled = 0;
    this.n = 0;
    this.geom = null;
    this.row = new Float32Array(4 * TEX_WIDTH);
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false });
    this.gl = gl;
    if (!gl) { this.error = 'WebGL2 is not available'; return; }

    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.prog = prog;
    this.u = {};
    for (const name of ['uTex', 'uHead', 'uFilled', 'uN', 'uMode']) this.u[name] = gl.getUniformLocation(prog, name);
    this.vao = gl.createVertexArray();

    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, TEX_WIDTH, ROWS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.clear();
  }

  clear() {
    this.head = -1;
    this.filled = 0;
    const gl = this.gl;
    if (!gl) return;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    this.zeros ??= new Float32Array(4 * TEX_WIDTH * ROWS);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_WIDTH, ROWS, gl.RGBA, gl.FLOAT, this.zeros);
  }

  push(snap) {
    const geom = [snap[SNAP.n], snap[SNAP.xMin], snap[SNAP.xMax]];
    if (!this.geom || geom.some((g, i) => g !== this.geom[i])) {
      this.geom = geom;
      this.clear();
    }
    const n = normaliseRow(snap, this.row);
    this.n = n;
    if (!this.gl || n === 0) return;
    this.head = (this.head + 1) % ROWS;
    this.filled = Math.min(ROWS, this.filled + 1);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.head, n, 1, gl.RGBA, gl.FLOAT, this.row, 0);
  }

  draw() {
    const gl = this.gl;
    if (!gl) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(this.u.uTex, 0);
    gl.uniform1i(this.u.uHead, Math.max(0, this.head));
    gl.uniform1i(this.u.uFilled, this.filled);
    gl.uniform1i(this.u.uN, this.n);
    gl.uniform1i(this.u.uMode, this.mode);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
