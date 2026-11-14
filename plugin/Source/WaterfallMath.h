// CPU-side helpers for the waterfall view, free of JUCE and OpenGL so they can be
// unit-tested: row normalisation, the ring-buffer indexing (rowForAge mirrors the
// fragment shader), and the geometry check that decides when history is cleared.
#pragma once

#include <qs/engine.h>

#include <algorithm>
#include <cmath>
#include <functional>

namespace qsp::waterfall {

constexpr int kRows = 256;                  // history length, in snapshots
constexpr int kTexWidth = qs::kMaxGrid;     // texture is allocated at the largest grid
constexpr int kFloatsPerRow = kTexWidth * 4;

// Writes snap.n RGBA texels to `out`:
//   R, G = Re psi, Im psi divided by the row's peak |psi|   (so |(R, G)| <= 1)
//   B    = |psi|^2 divided by the row's peak |psi|^2         (0..1)
//   A    = V / vDisplayMax, clamped to 0..1
// A row whose peak is zero or not finite gets R = G = B = 0 (V is still written).
// Returns the number of texels written.
inline int normaliseRow(const qs::Snapshot& s, float* out) noexcept {
    const int n = std::clamp(s.n, 0, kTexWidth);

    float probPeak = 0.0f;
    for (int i = 0; i < n; ++i) {
        const float p = s.prob[static_cast<std::size_t>(i)];
        if (std::isfinite(p)) probPeak = std::max(probPeak, p);
    }
    const bool hasSignal = probPeak > 1.0e-30f;
    const float invProb = hasSignal ? 1.0f / probPeak : 0.0f;
    const float invAbs = hasSignal ? 1.0f / std::sqrt(probPeak) : 0.0f;
    const float vMax = s.vDisplayMax > 0.0 ? static_cast<float>(s.vDisplayMax) : 1.0f;

    auto finite = [](float x) { return std::isfinite(x) ? x : 0.0f; };
    for (int i = 0; i < n; ++i) {
        const auto k = static_cast<std::size_t>(i);
        float* t = out + 4 * i;
        t[0] = std::clamp(finite(s.re[k] * invAbs), -1.0f, 1.0f);
        t[1] = std::clamp(finite(s.im[k] * invAbs), -1.0f, 1.0f);
        t[2] = std::clamp(finite(s.prob[k] * invProb), 0.0f, 1.0f);
        t[3] = std::clamp(finite(s.v[k] / vMax), 0.0f, 1.0f);
    }
    return n;
}

// Ring buffer: the newest row is written at `head`; the row `age` snapshots older
// sits at rowForAge(head, age). The fragment shader computes the same thing with
// mod(), so the newest row is drawn at the top and history scrolls down.
constexpr int advanceHead(int head) noexcept { return (head + 1) % kRows; }
constexpr int rowForAge(int head, int age) noexcept { return ((head - age) % kRows + kRows) % kRows; }

// History is only meaningful on one grid: a new size or extent clears it.
inline bool sameGeometry(const qs::Snapshot& a, const qs::Snapshot& b) noexcept {
    const std::equal_to<double> eq;  // exact on purpose: the grid is rebuilt, not drifted
    return a.n == b.n && eq(a.xMin, b.xMin) && eq(a.xMax, b.xMax);
}

}  // namespace qsp::waterfall
