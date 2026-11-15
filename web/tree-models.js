// The forest's models: low-poly conifers, each normalised to stand 1 tall on y = 0, centred
// on x = z = 0. Per vertex: position, normal, and its part (0 needles, 1 bare wood); the
// pine shader puts snow on the needles' upward faces. A tree's model is chosen by its hash
// (random variety, not a signal). Pure: built once, at load.

export const WOOD = 1;

function builder(segments = 7) {
  const out = [];
  const tri = (a, na, b, nb, c, nc, part) => { for (const [p, n] of [[a, na], [b, nb], [c, nc]]) out.push(p[0], p[1], p[2], n[0], n[1], n[2], part); };
  const B = {
    // a cone: base centre (x, y0, z), radius r, height h, tip shifted by (dx, dz); droop
    // pulls the rim down at its edge (a drooping tier)
    cone(x, y0, z, r, h, part = 0, dx = 0, dz = 0, droop = 0, seg = segments) {
      const tip = [x + dx, y0 + h, z + dz];
      for (let s = 0; s < seg; ++s) {
        const a0 = (s / seg) * 2 * Math.PI, a1 = ((s + 1) / seg) * 2 * Math.PI, am = (a0 + a1) / 2;
        const k = Math.hypot(h, r);
        const n = (a) => [(Math.cos(a) * h) / k, r / k, (Math.sin(a) * h) / k];
        const rim = (a) => [x + Math.cos(a) * r, y0 - droop, z + Math.sin(a) * r];
        tri(tip, n(am), rim(a0), n(a0), rim(a1), n(a1), part);
        tri([x, y0 - droop * 0.4, z], [0, -1, 0], rim(a1), [0, -1, 0], rim(a0), [0, -1, 0], part);   // its underside
      }
    },
    // a trunk: a thin tapered cylinder of bare wood
    trunk(x, y0, z, r, h, r1 = r * 0.6, seg = 5) {
      for (let s = 0; s < seg; ++s) {
        const a0 = (s / seg) * 2 * Math.PI, a1 = ((s + 1) / seg) * 2 * Math.PI;
        const p = (a, rr, y) => [x + Math.cos(a) * rr, y, z + Math.sin(a) * rr], n = (a) => [Math.cos(a), 0, Math.sin(a)];
        tri(p(a0, r, y0), n(a0), p(a1, r1, y0 + h), n(a1), p(a1, r, y0), n(a1), WOOD);
        tri(p(a0, r, y0), n(a0), p(a0, r1, y0 + h), n(a0), p(a1, r1, y0 + h), n(a1), WOOD);
      }
    },
    // a bare branch: a thin wedge from (x, y, z) out by (dx, dy, dz)
    branch(x, y, z, dx, dy, dz, w = 0.012) {
      const a = [x, y - w, z], b = [x, y + w, z], c = [x + dx, y + dy, z + dz], n = [0, 0, 1], m = [0, 0, -1];
      tri(a, n, c, n, b, n, WOOD); tri(a, m, b, m, c, m, WOOD);
    },
    out,
  };
  return B;
}

// tiers from y0 to the top: n of them, radius from r0 at the bottom to r1 at the top
function tiers(B, n, y0, top, r0, r1, { droop = 0, dx = 0, overlap = 1.6, lean = 0 } = {}) {
  const step = (top - y0) / n;
  for (let i = 0; i < n; ++i) {
    const f = n > 1 ? i / (n - 1) : 0, r = r0 + (r1 - r0) * f, y = y0 + i * step;
    B.cone(dx * f, y, 0, r, step * overlap, 0, lean, 0, droop * (1 - f));
  }
}

const MODELS = [
  ['norway spruce', (B) => { B.trunk(0, 0, 0, 0.035, 0.2); tiers(B, 6, 0.08, 0.86, 0.42, 0.1, { droop: 0.06 }); }],
  ['fir', (B) => { B.trunk(0, 0, 0, 0.03, 0.2); tiers(B, 7, 0.12, 0.88, 0.27, 0.07); }],
  ['scots pine', (B) => { B.trunk(0, 0, 0, 0.035, 0.75, 0.02); B.cone(0, 0.62, 0, 0.32, 0.22); B.cone(0.05, 0.74, 0.03, 0.26, 0.2); B.cone(-0.04, 0.83, -0.02, 0.18, 0.17); }],
  ['sapling', (B) => { B.trunk(0, 0, 0, 0.03, 0.3); tiers(B, 3, 0.18, 0.78, 0.3, 0.12, { overlap: 1.8 }); }],
  ['subalpine spire', (B) => { B.trunk(0, 0, 0, 0.025, 0.15); tiers(B, 8, 0.08, 0.92, 0.17, 0.05, { overlap: 1.5 }); }],
  ['wind-shaped', (B) => { B.trunk(0, 0, 0, 0.03, 0.5); tiers(B, 5, 0.18, 0.82, 0.34, 0.1, { dx: 0.16, lean: 0.06 }); }],
  ['snow-laden', (B) => { B.trunk(0, 0, 0, 0.04, 0.2); tiers(B, 4, 0.1, 0.78, 0.46, 0.16, { droop: 0.1, overlap: 1.9 }); }],
  ['old broken', (B) => {
    B.trunk(0, 0, 0, 0.045, 1.0, 0.012);
    B.cone(0, 0.18, 0, 0.36, 0.2, 0, 0, 0, 0.05); B.cone(0, 0.42, 0, 0.26, 0.16); B.cone(0.02, 0.6, 0, 0.16, 0.12);
    B.branch(0, 0.78, 0, 0.12, 0.03, 0.02); B.branch(0, 0.86, 0, -0.1, 0.02, -0.01);
  }],
  ['loaded skirts', (B) => { B.trunk(0, 0, 0, 0.035, 0.2); B.cone(0, 0.08, 0, 0.5, 0.26, 0, 0, 0, 0.1); tiers(B, 5, 0.3, 0.9, 0.3, 0.08); }],
  ['dead snag', (B) => {
    B.trunk(0, 0, 0, 0.05, 1.0, 0.015, 6);
    for (const [y, dx, dz, dy] of [[0.35, 0.18, 0.05, 0.06], [0.5, -0.15, 0.02, 0.05], [0.62, 0.12, -0.08, 0.07], [0.74, -0.09, 0.06, 0.04], [0.84, 0.07, 0.03, 0.05]]) B.branch(0, y, 0, dx, dy, dz);
  }],
];

// [{ name, data (Float32Array: pos3 nrm3 part per vertex), verts }]
export const TREE_MODELS = MODELS.map(([name, build]) => {
  const B = builder();
  build(B);
  const d = B.out;
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < d.length; i += 7) for (let k = 0; k < 3; ++k) { lo[k] = Math.min(lo[k], d[i + k]); hi[k] = Math.max(hi[k], d[i + k]); }
  const s = 1 / (hi[1] - lo[1]);
  for (let i = 0; i < d.length; i += 7) { d[i] *= s; d[i + 1] = (d[i + 1] - lo[1]) * s; d[i + 2] *= s; }
  return { name, data: new Float32Array(d), verts: d.length / 7 };
});

// Line pairs (a vertex index list) for a triangle list's edges: the wireframe.
export function triangleEdges(verts) {
  const e = new Uint16Array(verts * 2);
  for (let t = 0, k = 0; t < verts; t += 3) { e[k++] = t; e[k++] = t + 1; e[k++] = t + 1; e[k++] = t + 2; e[k++] = t + 2; e[k++] = t; }
  return e;
}
