"""Render the test presets to WAV and PNG files in out/.

Usage: uv run python python/render.py [preset ...]   (writes out/ at the repository root)

Two audio mappings are compared:

  probe  psi read at one point x0 once per sample, so the sound's partials
         are the system's energy levels (Re/Im) or their differences (|psi|^2).
  scan   psi(x) read across the grid as one wavetable cycle at a fixed pitch,
         while the simulation runs slowly underneath and morphs the timbre.
"""

import sys
from pathlib import Path

import numpy as np

import schro as s

SR = 48000
OUT = Path(__file__).resolve().parent.parent / "out"


def sim_time_per_sample(energy, hz):
    """Simulated time per audio sample that puts `energy` at `hz`."""
    return 2 * np.pi * hz / (energy * SR)


def preset_ho_probe():
    g = s.Grid(512, 40.0)
    v = s.harmonic(g, omega=1.0)
    psi = s.gaussian(g, x0=3.0, sigma=1 / np.sqrt(2))  # coherent state, alpha^2 = 4.5
    tau = sim_time_per_sample(1.0, 110.0)  # omega = 1 -> 110 Hz
    return dict(grid=g, v=v, psi=psi, mapping="probe", x_probe=3.0, tau=tau,
                substeps=1, seconds=4.0, channels="prob+reim",
                note="Harmonic well, packet sloshing. |psi|^2 pulses once per orbit: 110 Hz with harmonics.")


def preset_square_probe():
    g = s.Grid(512, 16.0)
    v = s.square_well(g, width=10.0)
    psi = s.gaussian(g, x0=-2.0, k0=1.5, sigma=0.7)
    e1 = np.pi**2 / (2 * 10.0**2)  # infinite-well value; finite walls sit slightly lower
    tau = sim_time_per_sample(e1, 55.0)  # ground level -> 55 Hz
    return dict(grid=g, v=v, psi=psi, mapping="probe", x_probe=1.3, tau=tau,
                substeps=8, seconds=4.0, channels="reim",
                note="Square well. Levels go close to n^2, so partials sit near 1, 4, 9, 16... x 54.5 Hz, sagging slightly at high n.")


def preset_double_probe():
    g = s.Grid(512, 20.0)
    v = s.double_well(g, a=2.0, depth=3.0)
    psi = s.gaussian(g, x0=-2.6, sigma=0.45)
    tau = sim_time_per_sample(1.72, 130.0)  # in-well spacing ~1.72 -> ~130 Hz
    return dict(grid=g, v=v, psi=psi, mapping="probe", x_probe=-2.0, tau=tau,
                substeps=2, seconds=6.0, channels="prob+reim",
                note="Double well, probe in the left well. About 58% of the packet is below the barrier and tunnels (a ~1.6 Hz swell); the rest spills over the top.")


def preset_barrier_scan():
    g = s.Grid(512, 32.0)
    v = s.box_with_barrier(g, width=30.0, barrier_height=2.2, barrier_width=0.6)
    psi = s.gaussian(g, x0=-8.0, k0=2.0, sigma=1.5)
    hop = 64
    speed = 4.0  # simulated time units per audio second
    return dict(grid=g, v=v, psi=psi, mapping="scan", freq=110.0, x_range=(-15.0, 15.0),
                tau=speed * hop / SR, hop=hop, seconds=8.0, channels="reim",
                note="Box with a thin barrier. The packet hits it, splits, and the halves bounce around: the wavetable keeps changing.")


def preset_ho_scan():
    g = s.Grid(512, 40.0)
    v = s.harmonic(g, omega=1.0)
    psi = s.gaussian(g, x0=3.0, sigma=1 / np.sqrt(2))
    hop = 64
    speed = 2 * np.pi / 1.5  # one orbit every 1.5 s
    return dict(grid=g, v=v, psi=psi, mapping="scan", freq=110.0, x_range=(-8.0, 8.0),
                tau=speed * hop / SR, hop=hop, seconds=6.0, channels="reim",
                note="Harmonic well as a wavetable. The packet's orbit is a slow, periodic timbre sweep.")


PRESETS = {
    "ho_probe": preset_ho_probe,
    "square_probe": preset_square_probe,
    "double_probe": preset_double_probe,
    "barrier_scan": preset_barrier_scan,
    "ho_scan": preset_ho_scan,
}


def predicted_lines(p, top=8):
    """Audio frequencies the probe mapping should contain, from the eigenbasis."""
    g = p["grid"]
    evals, evecs = np.linalg.eigh(s.hamiltonian(g, p["v"]))
    c = evecs.conj().T @ p["psi"]
    i = int(np.argmin(np.abs(g.x - p["x_probe"])))
    amp = c * evecs[i, :]
    hz = evals * p["tau"] / (2 * np.pi) * SR
    reim = sorted(zip(np.abs(amp), hz), reverse=True)[:top]
    # |psi|^2 at the probe: differences of levels, weighted by |a_n a_m|
    strong = np.argsort(np.abs(amp))[::-1][:40]
    pairs = {}
    for a in strong:
        for b in strong:
            if a < b:
                f = abs(hz[a] - hz[b])
                pairs[round(f, 1)] = pairs.get(round(f, 1), 0) + abs(amp[a] * amp[b])
    prob = sorted(((w, f) for f, w in pairs.items()), reverse=True)[:top]
    return reim, prob


def measured_peaks(x, top=8, fmin=20.0):
    win = np.hanning(x.size)
    spec = np.abs(np.fft.rfft(x * win))
    f = np.fft.rfftfreq(x.size, 1 / SR)
    spec[f < fmin] = 0
    # local maxima only
    is_peak = (spec[1:-1] > spec[:-2]) & (spec[1:-1] > spec[2:])
    idx = np.where(is_peak)[0] + 1
    idx = idx[np.argsort(spec[idx])[::-1][:top]]
    return [(float(spec[i] / spec[idx[0]]), float(f[i])) for i in idx]


def snapshot_png(p, frames, path, title):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    g = p["grid"]
    fig, axes = plt.subplots(len(frames), 1, figsize=(9, 1.9 * len(frames)), sharex=True)
    vmax = np.max(p["v"][p["v"] < 100]) if np.any(p["v"] < 100) else 1.0
    for ax, (t, psi) in zip(axes, frames):
        prob = np.abs(psi) ** 2
        scale = 1.0 / max(np.max(np.abs(psi)), 1e-12)
        ax.fill_between(g.x, np.clip(p["v"], 0, vmax) / (vmax or 1), color="0.85", label="V(x)")
        ax.plot(g.x, psi.real * scale, lw=0.9, label="Re psi")
        ax.plot(g.x, psi.imag * scale, lw=0.9, label="Im psi")
        ax.plot(g.x, prob / max(prob.max(), 1e-12), lw=1.6, color="k", label="|psi|^2")
        ax.set_ylim(-1.1, 1.1)
        ax.set_ylabel(f"t={t:.2f}")
    axes[0].legend(loc="upper right", fontsize=7, ncol=4)
    axes[0].set_title(title)
    axes[-1].set_xlabel("x")
    fig.tight_layout()
    fig.savefig(path, dpi=90)
    plt.close(fig)


def render(name):
    p = PRESETS[name]()
    g = p["grid"]
    solver = s.Solver(g, p["v"], p["psi"], dt=p["tau"] / p.get("substeps", 1))
    n0, e0 = solver.norm(), solver.energy()

    if p["mapping"] == "probe":
        sig = s.render_probe(solver, p["x_probe"], p["seconds"], SR, p["substeps"])
    else:
        sig = s.render_scan(solver, p["freq"], p["seconds"], SR, p["x_range"], p["hop"])

    n1, e1 = solver.norm(), solver.energy()
    files = []
    if "prob" in p["channels"]:
        prob = np.abs(sig) ** 2
        data = s.finish([prob, prob], SR)
        files.append((f"{name}_prob.wav", data))
    if "reim" in p["channels"]:
        data = s.finish([sig.real, sig.imag], SR)
        files.append((f"{name}_reim.wav", data))

    OUT.mkdir(exist_ok=True)
    print(f"\n== {name}: {p['note']}")
    print(f"   norm {n0:.6f} -> {n1:.6f}   energy {e0:.5f} -> {e1:.5f}   sim time {solver.t:.2f}")
    for fname, data in files:
        s.write_wav(OUT / fname, data, SR)
        rms = np.sqrt(np.mean(data**2))
        clipped = int(np.sum(np.abs(data) >= 0.999))
        print(f"   {fname}: peak {np.max(np.abs(data)):.2f}  rms {rms:.3f}  clipped samples {clipped}")
        peaks = measured_peaks(data[:, 0])
        print("     measured peaks (L, Hz):", ", ".join(f"{f:.1f}" for _, f in peaks))

    if p["mapping"] == "probe":
        reim, prob = predicted_lines(p)
        print("     predicted Re/Im lines (Hz):", ", ".join(f"{f:.1f}" for _, f in reim))
        print("     predicted |psi|^2 lines (Hz):", ", ".join(f"{f:.1f}" for _, f in prob))

    # snapshots: rerun the physics alone at a coarse step for the picture
    snap = s.Solver(g, p["v"], p["psi"], dt=p["tau"] / p.get("substeps", 1))
    total = solver.t
    if p["mapping"] == "probe":
        total = min(total, 8 * np.pi)  # a few orbits of an omega = 1 well
    frames = []
    marks = np.linspace(0, total, 6)
    for m in marks:
        while snap.t < m - 1e-12:
            snap.step()
        frames.append((snap.t, snap.psi.copy()))
    snapshot_png(p, frames, OUT / f"{name}.png", f"{name}: {p['note']}")


if __name__ == "__main__":
    names = sys.argv[1:] or list(PRESETS)
    for n in names:
        render(n)
