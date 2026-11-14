"""1D time-dependent Schrodinger solver and audio mappings.

Units are dimensionless with hbar = 1. The solver is split-step Fourier
(Strang splitting): half a potential step, an exact kinetic step in k-space,
then another half potential step. It is unitary, so the norm is conserved to
rounding error at any timestep.

The grid is periodic, so every potential used here confines the packet
(walls or a well) well inside the domain.
"""

from dataclasses import dataclass, field

import numpy as np


@dataclass
class Grid:
    n: int = 512
    length: float = 40.0

    def __post_init__(self):
        self.dx = self.length / self.n
        self.x = (np.arange(self.n) - self.n // 2) * self.dx
        self.k = 2 * np.pi * np.fft.fftfreq(self.n, d=self.dx)


# ---------------------------------------------------------------- potentials

def harmonic(grid, omega=1.0, mass=1.0):
    return 0.5 * mass * omega**2 * grid.x**2


def smooth_step(x, edge):
    """0 -> 1 across x = 0 over roughly `edge` length units."""
    return 0.5 * (1 + np.tanh(x / edge))


def walls(grid, width, height=30.0, edge=0.15):
    """Finite, smoothed walls at +-width/2.

    Hard walls (very high V with a jump inside one grid cell) break the
    split-step method: energy grew 1.39 -> 172 in the square well. Keep the wall a few times
    above the packet energy and its edge a few grid cells wide.
    """
    d = np.abs(grid.x) - width / 2
    return height * smooth_step(d, edge)


def square_well(grid, width=10.0, height=30.0):
    return walls(grid, width, height)


def double_well(grid, a=2.0, depth=4.0):
    # V = depth * ((x/a)^2 - 1)^2 : minima at +-a, barrier of height `depth` at 0
    return depth * ((grid.x / a) ** 2 - 1.0) ** 2


def box_with_barrier(grid, width=30.0, barrier_height=2.2, barrier_width=0.6, height=40.0):
    bump = smooth_step(grid.x + barrier_width / 2, 0.08) * smooth_step(barrier_width / 2 - grid.x, 0.08)
    return walls(grid, width, height) + barrier_height * bump


# ---------------------------------------------------------------- states

def gaussian(grid, x0=0.0, k0=0.0, sigma=1.0):
    psi = np.exp(-((grid.x - x0) ** 2) / (4 * sigma**2) + 1j * k0 * grid.x)
    return normalize(grid, psi)


def normalize(grid, psi):
    return psi / np.sqrt(np.sum(np.abs(psi) ** 2) * grid.dx)


# ---------------------------------------------------------------- solver

@dataclass
class Solver:
    grid: Grid
    v: np.ndarray
    psi: np.ndarray
    dt: float
    mass: float = 1.0
    t: float = 0.0
    _half_v: np.ndarray = field(init=False, repr=False)
    _kin: np.ndarray = field(init=False, repr=False)

    def __post_init__(self):
        self.psi = self.psi.astype(np.complex128)
        self._half_v = np.exp(-0.5j * self.v * self.dt)
        self._kin = np.exp(-0.5j * self.grid.k**2 / self.mass * self.dt)

    def step(self):
        p = self._half_v * self.psi
        p = np.fft.ifft(self._kin * np.fft.fft(p))
        self.psi = self._half_v * p
        self.t += self.dt

    def norm(self):
        return float(np.sum(np.abs(self.psi) ** 2) * self.grid.dx)

    def energy(self):
        g = self.grid
        pk = np.fft.fft(self.psi)
        # Parseval: sum|psi|^2 dx = sum|pk|^2 dx / n
        kinetic = np.sum(np.abs(pk) ** 2 * g.k**2 / (2 * self.mass)) * g.dx / g.n
        potential = np.sum(self.v * np.abs(self.psi) ** 2) * g.dx
        return float(kinetic + potential)


def hamiltonian(grid, v, mass=1.0):
    """Dense Hamiltonian with the same spectral kinetic operator as the solver."""
    n = grid.n
    f = np.fft.fft(np.eye(n), axis=0)
    finv = np.fft.ifft(np.eye(n), axis=0)
    kinetic = finv @ np.diag(grid.k**2 / (2 * mass)) @ f
    return kinetic + np.diag(v)


# ---------------------------------------------------------------- audio mappings

def render_probe(solver, x_probe, seconds, sr, substeps=1):
    """Probe mapping: psi read at x_probe once per audio sample.

    The solver takes `substeps` steps per sample, so simulated time per sample
    is substeps * dt. Returns psi(x_probe, t) as a complex time series: Re/Im
    give a stereo pair, |psi|^2 gives the probability at that point.
    """
    i = int(np.argmin(np.abs(solver.grid.x - x_probe)))
    out = np.empty(int(seconds * sr), dtype=np.complex128)
    for s in range(out.size):
        out[s] = solver.psi[i]
        for _ in range(substeps):
            solver.step()
    return out


def render_scan(solver, freq, seconds, sr, x_range, hop=64):
    """Scan mapping: psi(x) over x_range is read as one wavetable cycle at `freq`.

    The solver advances one step per `hop` samples; the table is crossfaded
    linearly between consecutive states so the timbre morphs without steps.
    """
    g = solver.grid
    sel = (g.x >= x_range[0]) & (g.x <= x_range[1])
    n_samples = int(seconds * sr)
    out = np.empty(n_samples, dtype=np.complex128)
    phase = (np.arange(hop) * freq / sr)
    phase0 = 0.0
    prev = solver.psi[sel].copy()
    tab_n = prev.size
    for start in range(0, n_samples, hop):
        solver.step()
        cur = solver.psi[sel].copy()
        ph = (phase0 + phase) % 1.0
        pos = ph * tab_n
        i0 = pos.astype(int)
        frac = pos - i0
        i1 = (i0 + 1) % tab_n
        a = prev[i0] * (1 - frac) + prev[i1] * frac
        b = cur[i0] * (1 - frac) + cur[i1] * frac
        w = np.arange(hop) / hop
        block = a * (1 - w) + b * w
        m = min(hop, n_samples - start)
        out[start:start + m] = block[:m]
        phase0 = (phase0 + hop * freq / sr) % 1.0
        prev = cur
    return out


# ---------------------------------------------------------------- output conditioning

def dc_block(x, sr, cutoff=20.0):
    r = np.exp(-2 * np.pi * cutoff / sr)
    y = np.empty_like(x)
    prev_x = 0.0
    prev_y = 0.0
    for i, xi in enumerate(x):
        prev_y = xi - prev_x + r * prev_y
        prev_x = xi
        y[i] = prev_y
    return y


def finish(channels, sr, peak=0.8, fade=0.01):
    """DC-block, normalise to a common peak, and fade the ends to avoid clicks."""
    chans = [dc_block(np.asarray(c, dtype=np.float64), sr) for c in channels]
    top = max(np.max(np.abs(c)) for c in chans) or 1.0
    n_fade = int(fade * sr)
    ramp = np.linspace(0, 1, n_fade)
    for c in chans:
        c *= peak / top
        c[:n_fade] *= ramp
        c[-n_fade:] *= ramp[::-1]
    return np.stack(chans, axis=1)


def write_wav(path, data, sr):
    import wave

    pcm = np.clip(data, -1, 1)
    pcm = (pcm * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(pcm.shape[1])
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
