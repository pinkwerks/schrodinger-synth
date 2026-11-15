// Grid extents and potentials shared by the engine and the benchmarks.
// python/reference_cn.py mirrors these formulas.
#pragma once

#include <algorithm>
#include <cmath>

#include "qs/engine.h"

namespace qs {

inline real smoothStep(real x, real edge) { return 0.5 * (1.0 + std::tanh(x / edge)); }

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
            const real bump = smoothStep(x + width / 2.0, 0.08) * smoothStep(width / 2.0 - x, 0.08);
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
