// Grid extents and potentials shared by the engine and the benchmarks.
// python/reference_cn.py mirrors these formulas.
#pragma once

#include <algorithm>
#include <cmath>

#include "qs/engine.h"

namespace qs {

inline real smoothStep(real x, real edge) { return 0.5 * (1.0 + std::tanh(x / edge)); }

// Params::barriers as the engine uses it (1..8).
inline int barrierCount(const Params& p) { return std::clamp(p.barriers, 1, 8); }

// Params::driveStep as the engine uses it: -3..3, with 0 read as +1.
inline int driveStepOf(const Params& p) {
    const int s = std::clamp(p.driveStep, -3, 3);
    return s == 0 ? 1 : s;
}

// A drive pair the engine latches (Engine::setDrive) and analyse() reports as driveValid:
// finite, two distinct levels, and a dipole above 1e-6 of the grid's length (a step that
// symmetry forbids leaves about 1e-15).
inline bool drivePairUsable(real eFrom, real eTo, real dipole, real gridLength) {
    return std::isfinite(eFrom) && std::isfinite(eTo) && std::isfinite(dipole) && eFrom != eTo && dipole > 1e-6 * gridLength;
}

inline real gridExtent(const Params& p) {
    switch (p.potential) {
        case Potential::Harmonic: return 40.0;
        case Potential::SquareWell: return p.width + 6.0;
        case Potential::DoubleWell: return std::max(20.0, 2.0 * p.width + 12.0);
        case Potential::BarrierBox: return p.boxWidth + 2.0;
    }
    return 40.0;
}

// V at position x for the given (possibly modulated) depth and width.
// curvature scales the harmonic well (the LFO's Depth target on Harmonic).
inline real shapeAt(const Params& p, real x, real depth, real width, real curvature) {
    switch (p.potential) {
        case Potential::Harmonic:
            return 0.5 * p.mass * curvature * x * x;
        case Potential::SquareWell:
            return depth * smoothStep(std::abs(x) - width / 2.0, 0.15);
        case Potential::DoubleWell: {
            const real a = std::max(width / 2.0, 1e-3);
            const real u = (x / a) * (x / a) - 1.0;
            return depth * u * u;
        }
        case Potential::BarrierBox: {
            const real walls = 40.0 * smoothStep(std::abs(x) - 0.5 * p.boxWidth, 0.15);
            const int count = barrierCount(p);
            if (count == 1) {
                const real bump = smoothStep(x + width / 2.0, 0.08) * smoothStep(width / 2.0 - x, 0.08);
                return walls + depth * bump;
            }
            // N barriers at c_k = (k - (N-1)/2) a, a = (b + w)/(N + 1): N + 1 equal wells.
            // A barrier is exactly 0.0 more than w/2 + 1.8 from its centre: its edge's tanh
            // is then past 22.5 edge widths, and tanh is exactly +-1 from 19.06 on (glibc;
            // musl from 20), so only the barriers near x are evaluated. Overlapping barriers
            // (w > a) merge into one plateau of height depth.
            const real a = (p.boxWidth + width) / (count + 1);
            const real mid = 0.5 * (count - 1);
            const real reach = 0.5 * width + 1.8;
            const int lo = std::max(0, static_cast<int>(std::ceil((x - reach) / a + mid)));
            const int hi = std::min(count - 1, static_cast<int>(std::floor((x + reach) / a + mid)));
            real bump = 0.0;
            for (int k = lo; k <= hi; ++k) {
                const real u = x - (k - mid) * a;
                bump = std::max(bump, smoothStep(u + width / 2.0, 0.08) * smoothStep(width / 2.0 - u, 0.08));
            }
            return walls + depth * bump;
        }
    }
    return 0.0;
}

// The potential's shape plus the extra terms every potential shares.
inline real potentialAt(const Params& p, real x, real depth, real width, real curvature) {
    const real x2 = x * x;
    const real squeeze = std::exp2(-p.lean);  // "Stretch": +1 is twice as wide, -1 half as wide
    return shapeAt(p, x * squeeze, depth, width, curvature) + p.anharmonic * x2 * x2 + p.field * x;
}

// Absorbing strength (imaginary potential, in energy units) at x for leak in 0..1:
// zero inside, rising smoothly over the outer 2.5 units of the grid.
inline real absorberAt(real leak, real x, real xMin, real xMax) {
    if (leak <= 0.0) return 0.0;
    const real w = 2.5;
    const real d = std::min(x - xMin, xMax - x);
    if (d >= w) return 0.0;
    const real u = 1.0 - std::max(d, 0.0) / w;
    return leak * 4.0 * u * u;
}

// Where the initial packet actually goes: the requested centre, pulled inside the
// grid so that at least 3 sigma fit on each side, and sigma no narrower than two
// grid cells. Without this a packet placed off a small grid (packetPos ranges over
// +-12 while a square well's grid can be +-3.25) has zero norm, and normalising it
// fills the state with NaN.
inline void packetPlacement(const Params& p, real xMin, real xMax, real dx, real& x0, real& sigma) {
    sigma = std::max(p.packetWidth, 2.0 * dx);
    const real lo = xMin + 3.0 * sigma, hi = xMax - 3.0 * sigma;
    x0 = lo <= hi ? std::clamp(p.packetPos, lo, hi) : 0.5 * (xMin + xMax);
}

}  // namespace qs
