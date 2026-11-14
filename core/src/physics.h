// Grid extents and potentials shared by the engine and the benchmarks.
// reference_cn.py mirrors these formulas.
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
        case Potential::BarrierBox: return 32.0;
    }
    return 40.0;
}

// V at position x for the given (possibly modulated) depth and width.
// curvature scales the harmonic well (the LFO's Depth target on Harmonic).
inline real potentialAt(const Params& p, real x, real depth, real width, real curvature) {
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
            const real walls = 40.0 * smoothStep(std::abs(x) - 15.0, 0.15);
            const real bump = smoothStep(x + width / 2.0, 0.08) * smoothStep(width / 2.0 - x, 0.08);
            return walls + depth * bump;
        }
    }
    return 0.0;
}

}  // namespace qs
