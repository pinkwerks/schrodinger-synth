// The presents' models: low-poly gifts, each normalised so its largest dimension is 1 and
// it stands on y = 0, centred on x = z = 0. Per vertex: position, normal, and the part it
// belongs to (PART), which the shader colours: paper (the random wrapping), ribbon (the
// random ribbon colour, metallic), tissue, the tag, or metal (a tin). A model also says
// where its middle is (pivot: it tumbles about it), how far it reaches from there (radius:
// a thrown present touches the snow when that reaches it) and how the shader ties a
// ribbon round its body (RIBBON). Pure: built once, at load.

export const PART = { PAPER: 0, RIBBON: 1, TISSUE: 2, TAG: 3, METAL: 4 };
export const RIBBON = { NONE: 0, CROSS: 1, BAND: 2 };

function builder() {
  const out = [];
  const flat = (a, b, c, part) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    n = n.map((x) => x / l);
    for (const p of [a, b, c]) out.push(p[0], p[1], p[2], n[0], n[1], n[2], part, 0);
  };
  const smooth = (a, na, b, nb, c, nc, part) => { for (const [p, n] of [[a, na], [b, nb], [c, nc]]) out.push(p[0], p[1], p[2], n[0], n[1], n[2], part, 0); };
  const quad = (a, b, c, d, part) => { flat(a, b, c, part); flat(a, c, d, part); };
  const B = {
    // an axis-aligned box: centre x, z, base y0, size w h d (no top for an open bag)
    box(cx, y0, cz, w, h, d, part, open = false) {
      const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2, y1 = y0 + h;
      if (!open) quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], part);
      quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], part);
      quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], part);
      quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], part);
      quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], part);
      quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], part);
    },
    // a cylinder (or a cone frustum with r1) up y, smooth sides, flat caps
    cyl(cx, y0, cz, r, h, part, seg = 14, r1 = r, caps = true) {
      const y1 = y0 + h, slope = (r - r1) / h;
      for (let i = 0; i < seg; ++i) {
        const a0 = (i / seg) * 2 * Math.PI, a1 = ((i + 1) / seg) * 2 * Math.PI;
        const p = (a, rr, y) => [cx + Math.cos(a) * rr, y, cz + Math.sin(a) * rr];
        const n = (a) => { const l = Math.hypot(1, slope); return [Math.cos(a) / l, slope / l, Math.sin(a) / l]; };
        smooth(p(a0, r, y0), n(a0), p(a1, r1, y1), n(a1), p(a1, r, y0), n(a1), part);
        smooth(p(a0, r, y0), n(a0), p(a0, r1, y1), n(a0), p(a1, r1, y1), n(a1), part);
        if (caps) {
          flat([cx, y1, cz], p(a1, r1, y1), p(a0, r1, y1), part);
          flat([cx, y0, cz], p(a0, r, y0), p(a1, r, y0), part);
        }
      }
    },
    // a cylinder lying along x
    tubeX(cx, cy, cz, r, len, part, seg = 12) {
      const x0 = cx - len / 2, x1 = cx + len / 2;
      for (let i = 0; i < seg; ++i) {
        const a0 = (i / seg) * 2 * Math.PI, a1 = ((i + 1) / seg) * 2 * Math.PI;
        const p = (a, x) => [x, cy + Math.cos(a) * r, cz + Math.sin(a) * r], n = (a) => [0, Math.cos(a), Math.sin(a)];
        smooth(p(a0, x0), n(a0), p(a1, x1), n(a1), p(a0, x1), n(a0), part);
        smooth(p(a0, x0), n(a0), p(a1, x0), n(a1), p(a1, x1), n(a1), part);
        flat([x1, cy, cz], p(a0, x1), p(a1, x1), part);
        flat([x0, cy, cz], p(a1, x0), p(a0, x0), part);
      }
    },
    // a prism: polygon pts [x, z] (star-shaped about its first point's centroid) from y0 up h
    prism(pts, y0, h, part) {
      const c = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]), y1 = y0 + h;
      for (let i = 0; i < pts.length; ++i) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        flat([c[0], y1, c[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], part);
        flat([c[0], y0, c[1]], [a[0], y0, a[1]], [b[0], y0, b[1]], part);
        quad([a[0], y0, a[1]], [a[0], y1, a[1]], [b[0], y1, b[1]], [b[0], y0, b[1]], part);
      }
    },
    // an ellipsoid, smooth
    blob(cx, cy, cz, rx, ry, rz, part, seg = 12, rings = 7) {
      const P = (i, j) => { const th = (i / seg) * 2 * Math.PI, ph = (j / rings) * Math.PI; return [cx + rx * Math.sin(ph) * Math.cos(th), cy + ry * Math.cos(ph), cz + rz * Math.sin(ph) * Math.sin(th)]; };
      const N = (i, j) => { const th = (i / seg) * 2 * Math.PI, ph = (j / rings) * Math.PI; const n = [Math.sin(ph) * Math.cos(th) / rx, Math.cos(ph) / ry, Math.sin(ph) * Math.sin(th) / rz], l = Math.hypot(...n); return n.map((x) => x / l); };
      for (let j = 0; j < rings; ++j) for (let i = 0; i < seg; ++i) {
        smooth(P(i, j), N(i, j), P(i, j + 1), N(i, j + 1), P(i + 1, j + 1), N(i + 1, j + 1), part);
        smooth(P(i, j), N(i, j), P(i + 1, j + 1), N(i + 1, j + 1), P(i + 1, j), N(i + 1, j), part);
      }
    },
    // a bow: two loops leaning out and a knot, at (cx, y, cz), s across
    bow(cx, y, cz, s, part = PART.RIBBON) {
      for (const sx of [-1, 1]) {
        const k = [cx, y, cz], tip = [cx + sx * 0.45 * s, y + 0.3 * s, cz];
        const f = [cx + sx * 0.4 * s, y + 0.18 * s, cz + 0.16 * s], bk = [cx + sx * 0.4 * s, y + 0.18 * s, cz - 0.16 * s];
        flat(k, f, tip, part); flat(k, tip, bk, part); flat(k, bk, f, part);
      }
      B.box(cx, y, cz, 0.12 * s, 0.08 * s, 0.12 * s, part);
    },
    // a thin arch (a bag's handle) in the x-y plane at depth cz
    arch(cx, y, cz, w, h, t, part) {
      const seg = 6;
      for (let i = 0; i < seg; ++i) {
        const a0 = Math.PI * (i / seg), a1 = Math.PI * ((i + 1) / seg);
        const p = (a, d) => [cx + Math.cos(a) * w / 2, y + Math.sin(a) * h, cz + d];
        quad(p(a0, -t), p(a1, -t), p(a1, t), p(a0, t), part);
      }
    },
    out,
  };
  return B;
}

const star = (n, r0, r1) => Array.from({ length: 2 * n }, (_, i) => { const a = (i / (2 * n)) * 2 * Math.PI - Math.PI / 2, r = i % 2 ? r1 : r0; return [Math.cos(a) * r, Math.sin(a) * r]; });
const heart = (k = 20) => Array.from({ length: k }, (_, i) => {
  const t = (i / k) * 2 * Math.PI;
  return [0.5 * Math.pow(Math.sin(t), 3), -(0.4 * Math.cos(t) - 0.15 * Math.cos(2 * t) - 0.06 * Math.cos(3 * t) - 0.03 * Math.cos(4 * t)) - 0.05];
});

// name: [build(B), ribbon]
const MODELS = [
  ['cube', (B) => { B.box(0, 0, 0, 1, 0.9, 1, PART.PAPER); B.bow(0, 0.9, 0, 0.5); }, RIBBON.CROSS],
  ['tall box', (B) => { B.box(0, 0, 0, 0.55, 1, 0.55, PART.PAPER); B.bow(0, 1, 0, 0.35); }, RIBBON.CROSS],
  ['flat box', (B) => { B.box(0, 0, 0, 1, 0.32, 0.8, PART.PAPER); B.bow(0, 0.32, 0, 0.45); }, RIBBON.CROSS],
  ['slim box', (B) => { B.box(0, 0, 0, 1, 0.22, 0.28, PART.PAPER); B.bow(0, 0.22, 0, 0.22); }, RIBBON.CROSS],
  ['hatbox', (B) => { B.cyl(0, 0, 0, 0.5, 0.48, PART.PAPER); B.cyl(0, 0.48, 0, 0.52, 0.08, PART.RIBBON); B.bow(0, 0.56, 0, 0.4); }, RIBBON.NONE],
  ['stack', (B) => { B.box(0, 0, 0, 1, 0.45, 0.9, PART.PAPER); B.box(0.05, 0.45, 0, 0.62, 0.35, 0.6, PART.PAPER); B.bow(0.05, 0.8, 0, 0.35); }, RIBBON.CROSS],
  ['gift bag', (B) => {
    B.box(0, 0, 0, 0.7, 0.85, 0.42, PART.PAPER, true);
    B.arch(-0.0, 0.85, 0.12, 0.34, 0.2, 0.012, PART.RIBBON); B.arch(0, 0.85, -0.12, 0.34, 0.2, 0.012, PART.RIBBON);
    B.cyl(-0.12, 0.8, 0, 0.12, 0.25, PART.TISSUE, 5, 0.0, false); B.cyl(0.14, 0.78, 0.03, 0.1, 0.22, PART.TISSUE, 5, 0.0, false);
  }, RIBBON.NONE],
  ['bottle', (B) => { B.cyl(0, 0, 0, 0.17, 0.62, PART.PAPER); B.cyl(0, 0.62, 0, 0.17, 0.18, PART.PAPER, 14, 0.06); B.cyl(0, 0.8, 0, 0.06, 0.08, PART.RIBBON); B.cyl(0, 0.88, 0, 0.09, 0.12, PART.PAPER, 8, 0.0); }, RIBBON.BAND],
  ['pyramid', (B) => { B.cyl(0, 0, 0, 0.6, 0.75, PART.PAPER, 4, 0.0); B.bow(0, 0.72, 0, 0.3); }, RIBBON.NONE],
  ['star box', (B) => { B.prism(star(5, 0.5, 0.22), 0, 0.3, PART.PAPER); B.bow(0, 0.3, 0, 0.3); }, RIBBON.NONE],
  ['heart box', (B) => { B.prism(heart(), 0, 0.3, PART.PAPER); B.bow(0, 0.3, 0.05, 0.3); }, RIBBON.NONE],
  ['soft parcel', (B) => { B.blob(0, 0.2, 0, 0.5, 0.2, 0.36, PART.PAPER); B.bow(0, 0.38, 0, 0.3); }, RIBBON.CROSS],
  ['tube', (B) => { B.tubeX(0, 0.1, 0, 0.1, 1, PART.PAPER); B.cyl(-0.42, 0.0, 0, 0.105, 0.2, PART.RIBBON, 10, 0.105, false); }, RIBBON.NONE],
  ['big bow', (B) => { B.box(0, 0, 0, 0.75, 0.6, 0.75, PART.PAPER); B.bow(0, 0.6, 0, 1.0); }, RIBBON.CROSS],
  ['round tin', (B) => { B.cyl(0, 0, 0, 0.5, 0.3, PART.METAL); B.cyl(0, 0.3, 0, 0.52, 0.07, PART.METAL); }, RIBBON.BAND],
  ['candy tube', (B) => { B.cyl(0, 0, 0, 0.28, 0.8, PART.PAPER); B.bow(0, 0.8, 0, 0.3); }, RIBBON.NONE],
  ['tagged box', (B) => { B.box(0, 0, 0, 0.8, 0.6, 0.7, PART.PAPER); B.bow(0, 0.6, 0, 0.4); B.box(0.46, 0.25, 0.25, 0.02, 0.2, 0.14, PART.TAG); }, RIBBON.CROSS],
];
export const CANDY = MODELS.findIndex((m) => m[0] === 'candy tube');

// [{ name, data (Float32Array: pos3 nrm3 part 0 per vertex), verts, pivot (y), radius, ribbon }]
export const PRESENT_MODELS = MODELS.map(([name, build, ribbon]) => {
  const B = builder();
  build(B);
  const d = B.out;
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < d.length; i += 8) for (let k = 0; k < 3; ++k) { lo[k] = Math.min(lo[k], d[i + k]); hi[k] = Math.max(hi[k], d[i + k]); }
  const s = 1 / Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const cx = (lo[0] + hi[0]) / 2, cz = (lo[2] + hi[2]) / 2;
  for (let i = 0; i < d.length; i += 8) { d[i] = (d[i] - cx) * s; d[i + 1] = (d[i + 1] - lo[1]) * s; d[i + 2] = (d[i + 2] - cz) * s; }
  const pivot = ((hi[1] - lo[1]) * s) / 2;
  let radius = 0;
  for (let i = 0; i < d.length; i += 8) radius = Math.max(radius, Math.hypot(d[i], d[i + 1] - pivot, d[i + 2]));
  return { name, data: new Float32Array(d), verts: d.length / 8, pivot, radius, ribbon };
});

// A present's largest dimension in metres from u (0..1, random): from min to max (10 cm to
// 1 m by default) in log, most small to medium (median about a quarter of the way in log),
// the big ones now and then.
export function presentSizeM(u, min = 0.1, max = 1) {
  const t = Math.pow(Math.min(1, Math.max(0, u)), 1.3);
  return Math.exp(Math.log(min) + (Math.log(max) - Math.log(min)) * t);
}
