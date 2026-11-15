"""Reference for the C++ engine (core/src/engine.cpp): same grid, potentials,
packet, analysis and Crank-Nicolson step, in plain numpy.

Usage: uv run python python/reference_cn.py   -> writes core/tests/reference_data.h

The C++ tests compare against the numbers written here, so any change to the
physics in engine.cpp needs the same change here, and a regenerated header. The
header's kCases (the four PRESETS) must come out byte-identical: the script stops
without writing when they would change. kExtraCases (EXTRA) holds the barrier lattice
and the drive's level pair.
"""

from pathlib import Path

import numpy as np
from scipy.linalg import eigh_tridiagonal, solve_banded

SR = 48000.0
THETA = 0.25  # max phase error budget per step at 3 sigma from the mean energy


def smooth_step(x, edge):
    return 0.5 * (1 + np.tanh(x / edge))


def grid_extent(p):
    pot = p["potential"]
    if pot == "harmonic":
        return 40.0
    if pot == "square":
        return p["width"] + 6.0
    if pot == "double":
        return max(20.0, 2 * p["width"] + 12.0)
    return p.get("boxWidth", 30.0) + 2.0  # barrier box


def make_grid(p, n=512):
    length = grid_extent(p)
    dx = length / n
    x = (np.arange(n) - n // 2) * dx
    return x, dx


def shape(p, x):
    pot, m, depth, width = p["potential"], p["mass"], p["depth"], p["width"]
    if pot == "harmonic":
        return 0.5 * m * x**2
    if pot == "square":
        return depth * smooth_step(np.abs(x) - width / 2, 0.15)
    if pot == "double":
        a = width / 2
        return depth * ((x / a) ** 2 - 1) ** 2
    b = p.get("boxWidth", 30.0)
    walls = 40.0 * smooth_step(np.abs(x) - 0.5 * b, 0.15)
    count = barrier_count(p)
    if count == 1:
        bump = smooth_step(x + width / 2, 0.08) * smooth_step(width / 2 - x, 0.08)
        return walls + depth * bump
    # engine physics.h: N equal barriers at (k - (N-1)/2) a, a = (b + w) / (N + 1)
    a = (b + width) / (count + 1)
    bump = np.zeros_like(x)
    for k in range(count):
        u = x - (k - 0.5 * (count - 1)) * a
        bump = np.maximum(bump, smooth_step(u + width / 2, 0.08) * smooth_step(width / 2 - u, 0.08))
    return walls + depth * bump


def barrier_count(p):
    return int(min(max(p.get("barriers", 1), 1), 8))


def drive_step(p):
    s = int(min(max(p.get("driveStep", 1), -3), 3))
    return 1 if s == 0 else s


def potential(p, x):
    # engine physics.h potentialAt: the shape plus terms every potential shares
    squeeze = 2.0 ** -p.get("lean", 0.0)  # "Stretch": +1 twice as wide
    return shape(p, x * squeeze) + p.get("anharmonic", 0.0) * x**4 + p.get("field", 0.0) * x


def packet(p, x, dx):
    # engine physics.h packetPlacement: keep 3 sigma on the grid, sigma >= 2 cells
    sigma = max(p["packetWidth"], 2 * dx)
    lo, hi = x[0] + 3 * sigma, x[-1] - 3 * sigma
    x0 = min(max(p["packetPos"], lo), hi) if lo <= hi else 0.5 * (x[0] + x[-1])
    psi = np.exp(-((x - x0) ** 2) / (4 * sigma**2) + 1j * p["momentum"] * x)
    return psi / np.sqrt(np.sum(np.abs(psi) ** 2) * dx)


def hamiltonian(p, v, dx):
    inv = 1.0 / (p["mass"] * dx * dx)
    return inv + v, np.full(v.size - 1, -0.5 * inv)


def hmul(d, e, q):
    h = d * q
    h[1:] += e * q[:-1]
    h[:-1] += e * q[1:]
    return h


def analyse(p, n=512):
    x, dx = make_grid(p, n)
    v = potential(p, x)
    psi = packet(p, x, dx) * np.sqrt(dx)  # unit vector
    d, e = hamiltonian(p, v, dx)
    hp = hmul(d, e, psi)
    e_mean = float(np.real(np.vdot(psi, hp)))
    e_spread = float(np.sqrt(max(np.real(np.vdot(hp, hp)) - e_mean**2, 0.0)))
    lam, vec = eigh_tridiagonal(d, e)
    pop = np.abs(vec.T @ psi) ** 2
    sel = np.where(np.abs(lam - e_mean) <= 6 * e_spread + 1e-12)[0]
    if sel.size > 256:
        sel = sel[np.argsort(np.abs(lam[sel] - e_mean))[:256]]
    sel = np.sort(sel)
    lam_s, pop_s = lam[sel], pop[sel]
    # merge near-degenerate levels (gap < 0.2 x median gap) into clusters; a barrier
    # lattice merges each band of N + 1 levels (gap < 0.35 x the median of the largest
    # gapCount // (N + 1) gaps)
    gaps = np.diff(lam_s)
    med = np.median(gaps) if gaps.size else 0.0
    threshold = 0.2 * med
    wells = barrier_count(p) + 1
    if p["potential"] == "barrier" and wells >= 3 and gaps.size:
        largest = np.sort(gaps)[::-1][: max(1, gaps.size // wells)]
        threshold = max(threshold, 0.35 * float(np.median(largest)))
    clusters = [[0]]
    for k, g in enumerate(gaps):
        if g < threshold:
            clusters[-1].append(k + 1)
        else:
            clusters.append([k + 1])
    ce, cp = [], []
    for c in clusters:
        w = pop_s[c]
        cp.append(float(w.sum()))
        ce.append(float(np.sum(w * lam_s[c]) / w.sum()) if w.sum() > 0 else float(lam_s[c].mean()))
    ce, cp = np.array(ce), np.array(cp)
    if ce.size >= 2 and cp[:-1].sum() > 0:
        e_ref = float(np.sum(cp[:-1] * np.diff(ce)) / cp[:-1].sum())
    else:
        e_ref = classical_omega(p, v, dx, e_mean)
    # the drive's pair: the lowest level within 2% of the largest population, and the level
    # driveStep away (0 when that is off the spectrum)
    drive = (0.0, 0.0, 0.0)
    if sel.size:
        s0 = int(np.argmax(pop_s >= 0.98 * pop_s.max()))
        k0 = int(sel[s0])
        k1 = k0 + drive_step(p)
        if 0 <= k1 < n:
            drive = (float(lam[k0]), float(lam[k1]), float(abs(np.sum(vec[:, k0] * x * vec[:, k1]))))
    return dict(eMean=e_mean, eSpread=e_spread, eRef=e_ref,
                eClassical=classical_omega(p, v, dx, e_mean), popSum=float(pop_s.sum()),
                driveFrom=drive[0], driveTo=drive[1], driveDipole=drive[2])


def classical_omega(p, v, dx, e):
    allowed = v < e
    if not np.any(allowed):
        return 1.0
    vel = np.sqrt(2 * (e - v[allowed]) / p["mass"])
    period = 2 * np.sum(dx / vel)
    return 2 * np.pi / period


def cn_steps(p, dt, steps, n=512):
    """Run `steps` CN steps of `dt` in the gauge V - eMean. Returns the solver state q
    (shifted gauge, unit-normalised as sum |q|^2 dx = 1) and eMean."""
    x, dx = make_grid(p, n)
    v = potential(p, x)
    q = packet(p, x, dx)
    d, e = hamiltonian(p, v, dx)
    qs = q * np.sqrt(dx)
    e_mean = float(np.real(np.vdot(qs, hmul(d, e, qs))))
    ds = d - e_mean
    a = 0.5j * dt
    ab = np.zeros((3, n), complex)
    ab[0, 1:] = a * e
    ab[1] = 1 + a * ds
    ab[2, :-1] = a * e
    for _ in range(steps):
        rhs = (1 - a * ds) * q
        rhs[1:] -= a * e * q[:-1]
        rhs[:-1] -= a * e * q[1:]
        q = solve_banded((1, 1), ab, rhs, check_finite=False)
    return q, e_mean


PRESETS = {
    "harmonic": dict(potential="harmonic", mass=1.0, depth=3.0, width=4.0, packetPos=3.0, momentum=0.0, packetWidth=1 / np.sqrt(2)),
    "square": dict(potential="square", mass=1.0, depth=30.0, width=10.0, packetPos=-2.0, momentum=1.5, packetWidth=0.7),
    "double": dict(potential="double", mass=1.0, depth=3.0, width=4.0, packetPos=-2.6, momentum=0.0, packetWidth=0.45),
    "barrier": dict(potential="barrier", mass=1.0, depth=2.2, width=0.6, packetPos=-8.0, momentum=2.0, packetWidth=1.5),
}
# The lattice and the drive, kept apart from PRESETS so that everything built on kCases
# (analysis, solver parity, conservation, the poly mixing level) is unchanged.
EXTRA = {
    "lattice": dict(potential="barrier", mass=1.0, depth=10.0, width=0.5, boxWidth=30.0, barriers=5,
                    packetPos=-7.6, momentum=2.0, packetWidth=1.0),
    "rabi": dict(potential="harmonic", mass=1.0, depth=3.0, width=4.0, anharmonic=0.02, driveStep=1,
                 packetPos=0.0, momentum=0.0, packetWidth=0.707),
}
CPP_ENUM = {"harmonic": "Harmonic", "square": "SquareWell", "double": "DoubleWell", "barrier": "BarrierBox"}
PROBE_INDICES = [64, 160, 224, 256, 288, 352, 448]
STEPS = 400


def a3_dt(a):
    tau = 2 * np.pi * 220.0 / (a["eRef"] * SR)  # A3
    sub = max(1, int(np.ceil(3 * a["eSpread"] * tau / THETA)))
    return tau / sub, sub


def main():
    lines = [
        "// Generated by python/reference_cn.py. Do not edit by hand.",
        "#pragma once",
        "#include \"qs/engine.h\"",
        "namespace ref {",
        "struct Case { const char* name; qs::Potential potential; double mass, depth, width, packetPos, momentum, packetWidth;",
        "  double eMean, eSpread, eRef, eClassical, dt; int steps;",
        f"  double qr[{len(PROBE_INDICES)}], qi[{len(PROBE_INDICES)}]; }};",
        f"constexpr int kProbeIdx[{len(PROBE_INDICES)}] = {{{', '.join(map(str, PROBE_INDICES))}}};",
        "constexpr Case kCases[] = {",
    ]
    first = len(lines) - 1
    for name, p in PRESETS.items():
        a = analyse(p)
        dt, sub = a3_dt(a)
        q, _ = cn_steps(p, dt, STEPS)
        qr = ", ".join(f"{q[i].real:.17g}" for i in PROBE_INDICES)
        qi = ", ".join(f"{q[i].imag:.17g}" for i in PROBE_INDICES)
        print(f"{name:9s} eMean={a['eMean']:.6f} eSpread={a['eSpread']:.6f} eRef={a['eRef']:.6f} "
              f"eClassical={a['eClassical']:.6f} popSum={a['popSum']:.6f} dt={dt:.6g} substeps(A3)={sub}")
        lines.append(
            f"  {{\"{name}\", qs::Potential::{CPP_ENUM[name]}, {p['mass']!r}, {p['depth']!r}, {p['width']!r}, "
            f"{p['packetPos']!r}, {p['momentum']!r}, {p['packetWidth']:.17g},\n"
            f"   {a['eMean']:.17g}, {a['eSpread']:.17g}, {a['eRef']:.17g}, {a['eClassical']:.17g}, {dt:.17g}, {STEPS},\n"
            f"   {{{qr}}},\n   {{{qi}}}}},")
    lines.append("};")
    cases_block = "\n".join(lines[first:])
    out = Path(__file__).resolve().parent.parent / "core" / "tests" / "reference_data.h"
    if out.exists():
        old = out.read_text()
        start = old.index("constexpr Case kCases[] = {")
        if old[start:start + len(cases_block)] != cases_block:
            raise SystemExit("kCases changed: the physics of the four reference cases moved (not written)")
    lines += [
        "struct CaseX { const char* name; qs::Potential potential; double mass, depth, width, boxWidth, anharmonic;",
        "  int barriers, driveStep; double packetPos, momentum, packetWidth;",
        "  double eMean, eSpread, eRef, eClassical, driveFrom, driveTo, driveDipole, dt; int steps;",
        f"  double qr[{len(PROBE_INDICES)}], qi[{len(PROBE_INDICES)}]; }};",
        "constexpr CaseX kExtraCases[] = {",
    ]
    for name, p in EXTRA.items():
        a = analyse(p)
        dt, sub = a3_dt(a)
        q, _ = cn_steps(p, dt, STEPS)
        qr = ", ".join(f"{q[i].real:.17g}" for i in PROBE_INDICES)
        qi = ", ".join(f"{q[i].imag:.17g}" for i in PROBE_INDICES)
        print(f"{name:9s} eMean={a['eMean']:.6f} eSpread={a['eSpread']:.6f} eRef={a['eRef']:.6f} "
              f"eClassical={a['eClassical']:.6f} popSum={a['popSum']:.6f} drive {a['driveFrom']:.6f} -> "
              f"{a['driveTo']:.6f} dipole {a['driveDipole']:.6f} dt={dt:.6g} substeps(A3)={sub}")
        lines.append(
            f"  {{\"{name}\", qs::Potential::{CPP_ENUM[p['potential']]}, {p['mass']!r}, {p['depth']!r}, {p['width']!r}, "
            f"{p.get('boxWidth', 30.0)!r}, {p.get('anharmonic', 0.0)!r}, {barrier_count(p)}, {drive_step(p)}, "
            f"{p['packetPos']!r}, {p['momentum']!r}, {p['packetWidth']:.17g},\n"
            f"   {a['eMean']:.17g}, {a['eSpread']:.17g}, {a['eRef']:.17g}, {a['eClassical']:.17g},\n"
            f"   {a['driveFrom']:.17g}, {a['driveTo']:.17g}, {a['driveDipole']:.17g}, {dt:.17g}, {STEPS},\n"
            f"   {{{qr}}},\n   {{{qi}}}}},")
    lines += ["};", "}  // namespace ref", ""]
    out.write_text("\n".join(lines))
    print("wrote", out)


if __name__ == "__main__":
    main()
