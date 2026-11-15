// The sleigh we ride: a low-poly traditional horse-drawn sleigh, built here as triangles
// (non-indexed: 7 floats a vertex, position x y z in metres, normal x y z, part). Its frame:
// x across (the runners at -/+ SLEIGH_GAUGE / 2), y up from the snow, z along the road, 0 under
// the eye: we sit at its front facing backward, looking along +z, on the seat at z 0 (the
// backrest, the dash and the curled runner ends behind us at -z), with the rest of it, the
// floor, the side panels, the rear rail and the runners' tails, ahead of us at +z.
// Parts: SLEIGH_PART.BODY (deep red), TRIM (gold), IRON (the runners), WOOD (the floor).
// gl-scene.js draws it under the eye, flying with it (SLEIGH_VS).

export const SLEIGH_PART = { BODY: 0, TRIM: 1, IRON: 2, WOOD: 3 };
export const SLEIGH_GAUGE = 1.1;    // metres between the runners as built (the shader scales it to Runner spacing)
export const SLEIGH_TAIL = 1.85;    // metres ahead of the eye's ground point where the runners end (their ribbons start there)
export const SLEIGH_LENGTH = 2.4;   // metres, curl to tail

function build() {
  const out = [];
  const tri = (a, b, c, part) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...n) || 1;
    n = n.map((x) => x / l);
    for (const p of [a, b, c]) out.push(p[0], p[1], p[2], n[0], n[1], n[2], part);
  };
  const quad = (a, b, c, d, part) => { tri(a, b, c, part); tri(a, c, d, part); };
  // an axis-aligned box, outward faces
  const box = (x0, x1, y0, y1, z0, z1, part) => {
    const P = (x, y, z) => [x, y, z];
    quad(P(x0, y1, z0), P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), part);   // top
    quad(P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1), part);   // bottom
    quad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), part);   // +z
    quad(P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), P(x1, y0, z0), part);   // -z
    quad(P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1), part);   // +x
    quad(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), part);   // -x
  };
  // a bar of half width hw and half height hh swept along a path of [z, y] points at x
  const sweep = (x, path, hw, hh, part) => {
    const frames = path.map((p, i) => {
      const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
      let tz = b[0] - a[0], ty = b[1] - a[1];
      const l = Math.hypot(tz, ty) || 1;
      tz /= l; ty /= l;
      const nz = -ty, ny = tz;   // the bar's up, square to its way
      return [[x - hw, p[1] - ny * hh, p[0] - nz * hh], [x + hw, p[1] - ny * hh, p[0] - nz * hh], [x + hw, p[1] + ny * hh, p[0] + nz * hh], [x - hw, p[1] + ny * hh, p[0] + nz * hh]];
    });
    for (let i = 0; i + 1 < frames.length; ++i) {
      const f = frames[i], g = frames[i + 1];
      for (let k = 0; k < 4; ++k) quad(f[k], f[(k + 1) % 4], g[(k + 1) % 4], g[k], part);
    }
  };
  const g = SLEIGH_GAUGE / 2, W = 0.6, front = SLEIGH_TAIL - SLEIGH_LENGTH;   // body half width; the curl's far end
  // the runners: flat from the tail, then curling up and back over the front
  const runner = [[SLEIGH_TAIL, 0.03], [SLEIGH_TAIL - 0.08, 0.025]];
  for (let z = SLEIGH_TAIL - 0.2; z > front + 0.4; z -= 0.3) runner.push([z, 0.025]);
  for (let i = 0; i <= 10; ++i) {   // the curl: a half turn of radius 0.3 rising to 0.65
    const a = (i / 10) * Math.PI * 1.15, r = 0.32;
    runner.push([front + 0.4 - r * Math.sin(a), 0.025 + r * (1 - Math.cos(a))]);
  }
  for (const s of [-1, 1]) {
    sweep(s * g, runner, 0.022, 0.018, SLEIGH_PART.IRON);
    for (const z of [1.6, 0.85, 0.05]) box(s * g - 0.02, s * g + 0.02, 0.04, 0.36, z - 0.02, z + 0.02, SLEIGH_PART.IRON);   // struts
    box(s * g - 0.03, s * g + 0.03, 0.34, 0.37, -0.45, 1.75, SLEIGH_PART.WOOD);   // the bearers the floor sits on
  }
  box(-W, W, 0.37, 0.41, -0.45, 1.75, SLEIGH_PART.WOOD);   // the floor
  for (const s of [-1, 1]) {
    box(s * W - 0.015, s * W + 0.015, 0.41, 0.74, -0.4, 1.75, SLEIGH_PART.BODY);   // the side panels
    box(s * W - 0.03, s * W + 0.03, 0.74, 0.77, -0.4, 1.77, SLEIGH_PART.TRIM);     // their gold rails
  }
  box(-W, W, 0.41, 0.6, 1.71, 1.75, SLEIGH_PART.BODY);      // the low rear panel, across the far end before us
  box(-W - 0.02, W + 0.02, 0.6, 0.63, 1.7, 1.77, SLEIGH_PART.TRIM);   // its rail
  box(-W, W, 0.41, 0.52, -0.25, 0.2, SLEIGH_PART.BODY);     // our seat
  box(-W, W, 0.52, 1.02, -0.31, -0.25, SLEIGH_PART.BODY);   // its backrest, behind us
  box(-W - 0.02, W + 0.02, 1.02, 1.05, -0.33, -0.23, SLEIGH_PART.TRIM);
  // the dash at the front, raked back
  const dash = [[-0.45, 0.41], [-0.52, 0.7], [-0.55, 0.95]];
  for (let x = -W; x < W - 1e-6; x += 2 * W / 6) sweep(x + W / 6, dash, W / 6, 0.015, SLEIGH_PART.BODY);
  box(-W - 0.02, W + 0.02, 0.95, 0.98, -0.59, -0.51, SLEIGH_PART.TRIM);   // its gold top
  return new Float32Array(out);
}

const data = build();
export const SLEIGH = { data, verts: data.length / 7 };
