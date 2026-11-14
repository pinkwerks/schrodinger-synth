// Benchmark: how many probe voices fit on one core if voices share SIMD lanes?
//
//   qs_bench_lanes            (built with -march=native)
//   qs_bench_lanes_avx2       (built for x86-64-v3: what an AVX2-only machine would see)
//
// 1. Correctness: every lane must reproduce its own scalar qs::Engine
//    (double: to rounding; float: error reported after 1 s of steps).
// 2. Speed: solver steps per second for L voices at once, by precision, lane
//    count and grid size, reported as % of one core at one step per sample at
//    48 kHz, next to the scalar engine.
#include <chrono>
#include <cmath>
#include <complex>
#include <cstdio>
#include <memory>
#include <string>
#include <vector>

#if defined(__x86_64__)
#include <immintrin.h>
#endif

#include "cn_lanes.h"
#include "physics.h"
#include "qs/engine.h"

namespace {

constexpr double kSr = 48000.0;

struct Voice {
    qs::Params p;
    double freq;
    // captured from a scalar engine right after noteOn
    std::vector<double> v;
    std::vector<std::complex<double>> q0;
    double dx, invMdx2, eShift, dt;
};

qs::Params presetParams(int k) {
    qs::Params p;
    switch (k % 4) {
        case 0:
            p.potential = qs::Potential::Harmonic; p.packetPos = 3; p.packetWidth = 1 / std::sqrt(2.0); break;
        case 1:
            p.potential = qs::Potential::SquareWell; p.depth = 30; p.width = 10; p.packetPos = -2; p.momentum = 1.5;
            p.packetWidth = 0.7; break;
        case 2:
            p.potential = qs::Potential::DoubleWell; p.depth = 3; p.width = 4; p.packetPos = -2.6; p.packetWidth = 0.45; break;
        default:
            p.potential = qs::Potential::BarrierBox; p.depth = 2.2; p.width = 0.6; p.packetPos = -8; p.momentum = 2;
            p.packetWidth = 1.5; break;
    }
    return p;
}

// Voice k: preset k % 4, notes spread over two octaves from A2.
Voice makeVoice(int k, int n) {
    Voice vo;
    vo.p = presetParams(k);
    vo.freq = 110.0 * std::pow(2.0, (k * 5 % 24) / 12.0);
    const auto a = qs::Engine::analyse(vo.p, n);
    qs::Engine e(n);
    e.prepare(kSr, 256);
    e.setParams(vo.p);
    e.setReferenceEnergy(a.eRef);
    e.noteOn(vo.freq, 1.0f);
    const double* x = e.x();
    vo.dx = x[1] - x[0];
    vo.invMdx2 = 1.0 / (vo.p.mass * vo.dx * vo.dx);
    vo.eShift = e.energy();
    vo.dt = e.dt();
    vo.v.resize(n);
    vo.q0.assign(e.psi(), e.psi() + n);
    for (int j = 0; j < n; ++j) vo.v[j] = qs::potentialAt(vo.p, x[j], vo.p.depth, vo.p.width, 1.0);
    return vo;
}

template <typename T, int L>
std::unique_ptr<qs::LaneSolver<T, L>> load(const std::vector<Voice>& voices, int n) {
    auto s = std::make_unique<qs::LaneSolver<T, L>>(n);
    for (int l = 0; l < L; ++l) {
        const Voice& v = voices[l];
        s->setLane(l, v.v.data(), v.invMdx2, v.eShift, v.dt, v.q0.data());
    }
    return s;
}

// Max over lanes of max_j |q_lane - q_engine| / max_j |q_engine| after `steps` steps.
template <typename T, int L>
double laneError(int n, int steps, double* normDrift) {
    std::vector<Voice> voices;
    for (int k = 0; k < L; ++k) voices.push_back(makeVoice(k, n));
    auto s = load<T, L>(voices, n);
    std::vector<double> dx(L);
    for (int l = 0; l < L; ++l) dx[l] = voices[l].dx;
    for (int i = 0; i < steps; ++i) {
        s->step();
        if ((i + 1) % 256 == 0) s->renormalise(dx.data());  // the engine renormalises per block
    }
    double worst = 0.0, drift = 0.0;
    for (int l = 0; l < L; ++l) {
        const Voice& v = voices[l];
        const auto a = qs::Engine::analyse(v.p, n);
        qs::Engine e(n);
        e.prepare(kSr, 256);
        e.setParams(v.p);
        e.setReferenceEnergy(a.eRef);
        e.noteOn(v.freq, 1.0f);
        for (int i = 0; i < steps; ++i) e.stepOnce();
        const qs::cplx* q = e.psi();
        double peak = 0.0, err = 0.0, nrm = 0.0;
        for (int j = 0; j < n; ++j) {
            peak = std::max(peak, std::abs(q[j]));
            err = std::max(err, std::abs(s->at(j, l) - q[j]));
            nrm += std::norm(s->at(j, l));
        }
        worst = std::max(worst, err / peak);
        drift = std::max(drift, std::abs(nrm * v.dx - 1.0));
    }
    if (normDrift) *normDrift = drift;
    return worst;
}

double scalarStepMicros(int n) {
    const Voice v = makeVoice(0, n);
    qs::Engine e(n);
    e.prepare(kSr, 256);
    e.setParams(v.p);
    e.setReferenceEnergy(qs::Engine::analyse(v.p, n).eRef);
    e.noteOn(v.freq, 1.0f);
    const int steps = 20000;
    double best = 1e9;
    for (int rep = 0; rep < 3; ++rep) {
        const auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < steps; ++i) e.stepOnce();
        best = std::min(best, std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / steps);
    }
    std::printf("      (checksum %.3g)\n", e.norm());
    return best;
}

volatile double gSink = 0.0;

template <typename T, int L>
double laneStepMicros(int n) {
    std::vector<Voice> voices;
    for (int k = 0; k < L; ++k) voices.push_back(makeVoice(k, n));
    auto s = load<T, L>(voices, n);
    const int steps = 20000;
    double best = 1e9;
    for (int rep = 0; rep < 3; ++rep) {
        const auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < steps; ++i) s->step();
        best = std::min(best, std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / steps);
    }
    double sum = 0.0;
    for (int l = 0; l < L; ++l) sum += std::norm(s->at(n / 2, l));
    gSink = gSink + sum;
    return best;
}

double pctCore(double microsPerStep) { return microsPerStep * kSr / 1e4; }  // 1 step per sample

template <typename T, int L>
void row(const char* type, int n, double scalarMicros) {
    const double us = laneStepMicros<T, L>(n);
    std::printf("  %-6s %3d lanes  N=%3d  %7.3f us/step  %6.1f%% of a core for %2d voices  (%5.1f%% per voice, %4.1fx vs scalar)\n",
                type, L, n, us, pctCore(us), L, pctCore(us) / L, scalarMicros * L / us);
}

}  // namespace

int main() {
#if defined(__x86_64__)
    _mm_setcsr(_mm_getcsr() | 0x8040);  // flush-to-zero + denormals-are-zero, as JUCE's ScopedNoDenormals
#endif
#if defined(__AVX512F__)
    std::printf("build: AVX-512\n");
#elif defined(__AVX2__)
    std::printf("build: AVX2\n");
#else
    std::printf("build: baseline x86-64\n");
#endif

    std::printf("\ncorrectness (each lane vs its own scalar engine)\n");
    {
        double drift = 0;
        const double e8 = laneError<double, 8>(512, 2000, &drift);
        std::printf("  double x8, 2000 steps:   max error %.2e of peak |psi|, norm drift %.1e\n", e8, drift);
        const double f16a = laneError<float, 16>(512, 2000, &drift);
        std::printf("  float x16, 2000 steps:   max error %.2e of peak |psi|, norm drift %.1e\n", f16a, drift);
        const double f16b = laneError<float, 16>(512, 48000, &drift);
        std::printf("  float x16, 48000 steps:  max error %.2e of peak |psi|, norm drift %.1e  (1 s at 1 step/sample)\n", f16b, drift);
        if (e8 > 1e-9) { std::printf("FAIL: double lanes do not reproduce the engine\n"); return 1; }
    }

    std::printf("\nspeed (best of 3 x 20000 steps; %% of one core at ONE solver step per sample, 48 kHz.\n"
                "  Lanes step together, so a chord costs this times the largest substep count among its voices:\n"
                "  1 up to ~220 Hz, 2 to ~440 Hz, 3-5 to ~880 Hz.)\n");
    for (int n : {512, 256, 128}) {
        const double sc = scalarStepMicros(n);
        std::printf("  scalar engine        N=%3d  %7.3f us/step  %6.1f%% of a core for  1 voice\n", n, sc, pctCore(sc));
        row<double, 1>("double", n, sc);
        row<double, 4>("double", n, sc);
        row<double, 8>("double", n, sc);
        row<double, 16>("double", n, sc);
        row<float, 8>("float", n, sc);
        row<float, 16>("float", n, sc);
        row<float, 32>("float", n, sc);
        std::printf("\n");
    }
    return 0;
}
