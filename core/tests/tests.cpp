// Engine tests: reference parity with python/reference_cn.py, conservation, pitch,
// band-limiting, real-time safety (no allocation) and cost.
// Run: build/core/qs_tests   (exit code 0 = all passed)
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <new>
#include <vector>

#include "qs/engine.h"
#include "qs/poly.h"
#include "qs/voice.h"
#include "reference_data.h"

// ---- allocation counter (counts only while armed)
static std::atomic<long> gAllocs{0};
static std::atomic<bool> gArmed{false};
void* operator new(std::size_t n) {
    if (gArmed.load()) ++gAllocs;
    if (void* p = std::malloc(n ? n : 1)) return p;
    throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

static int gFailures = 0;
#define CHECK(cond, ...)                                     \
    do {                                                     \
        if (!(cond)) {                                       \
            ++gFailures;                                     \
            std::printf("  FAIL %s:%d: ", __FILE__, __LINE__); \
            std::printf(__VA_ARGS__);                        \
            std::printf("\n");                               \
        }                                                    \
    } while (0)

static double relErr(double a, double b) { return std::abs(a - b) / std::max(1e-300, std::abs(b)); }

static qs::Params paramsFor(const ref::Case& c) {
    qs::Params p;
    p.potential = c.potential;
    p.mass = c.mass;
    p.depth = c.depth;
    p.width = c.width;
    p.packetPos = c.packetPos;
    p.momentum = c.momentum;
    p.packetWidth = c.packetWidth;
    p.attack = 0.002;
    p.decay = 0.1;
    p.sustain = 1.0;
    p.release = 0.1;
    p.gain = 0.5;
    return p;
}

// magnitude of the DFT of x at frequency f (Hz), Hann-windowed
static double dftMag(const std::vector<float>& x, double f, double sr) {
    double re = 0, im = 0;
    const double w = 2 * M_PI * f / sr;
    const size_t n = x.size();
    for (size_t k = 0; k < n; ++k) {
        const double win = 0.5 - 0.5 * std::cos(2 * M_PI * k / (n - 1));
        re += x[k] * win * std::cos(w * k);
        im -= x[k] * win * std::sin(w * k);
    }
    return std::hypot(re, im);
}

static void testAnalysis() {
    std::printf("analysis vs reference_cn.py\n");
    for (const auto& c : ref::kCases) {
        const auto a = qs::Engine::analyse(paramsFor(c));
        std::printf("  %-8s eRef %.6f (ref %.6f)  eMean %.6f  eSpread %.6f  eClassical %.6f\n", c.name, a.eRef, c.eRef,
                    a.eMean, a.eSpread, a.eClassical);
        CHECK(a.valid, "%s invalid", c.name);
        CHECK(relErr(a.eMean, c.eMean) < 1e-9, "%s eMean %.12g vs %.12g", c.name, a.eMean, c.eMean);
        CHECK(relErr(a.eSpread, c.eSpread) < 1e-9, "%s eSpread %.12g vs %.12g", c.name, a.eSpread, c.eSpread);
        CHECK(relErr(a.eClassical, c.eClassical) < 1e-9, "%s eClassical", c.name);
        CHECK(relErr(a.eRef, c.eRef) < 1e-6, "%s eRef %.12g vs %.12g", c.name, a.eRef, c.eRef);
    }
}

static void testSolverParity() {
    std::printf("Crank-Nicolson state vs reference_cn.py after %d steps\n", ref::kCases[0].steps);
    for (const auto& c : ref::kCases) {
        qs::Engine e;
        e.prepare(48000.0, 512);
        e.setParams(paramsFor(c));
        e.setReferenceEnergy(c.eRef);
        e.noteOn(220.0, 1.0f);
        CHECK(relErr(e.dt(), c.dt) < 1e-12, "%s dt %.17g vs %.17g", c.name, e.dt(), c.dt);
        for (int s = 0; s < c.steps; ++s) e.stepOnce();
        const qs::cplx* q = e.psi();
        double worst = 0.0;
        for (int k = 0; k < 7; ++k) {
            const int i = ref::kProbeIdx[k];
            worst = std::max(worst, std::abs(q[i] - qs::cplx(c.qr[k], c.qi[k])));
        }
        std::printf("  %-8s max |q - q_ref| = %.3g\n", c.name, worst);
        CHECK(worst < 1e-9, "%s state differs by %.3g", c.name, worst);
    }
}

static void testConservation() {
    std::printf("conservation over 20000 steps\n");
    for (const auto& c : ref::kCases) {
        qs::Engine e;
        e.prepare(48000.0, 512);
        e.setParams(paramsFor(c));
        e.setReferenceEnergy(c.eRef);
        e.noteOn(440.0, 1.0f);
        const double e0 = e.energy();
        for (int s = 0; s < 20000; ++s) e.stepOnce();
        std::printf("  %-8s norm-1 = %.2e   energy drift = %.2e\n", c.name, e.norm() - 1.0, relErr(e.energy(), e0));
        CHECK(std::abs(e.norm() - 1.0) < 1e-10, "%s norm %.15g", c.name, e.norm());
        CHECK(relErr(e.energy(), e0) < 1e-9, "%s energy %.15g vs %.15g", c.name, e.energy(), e0);
    }
}

static std::vector<float> renderLeft(qs::Engine& e, double seconds, int block = 256) {
    std::vector<float> l(static_cast<size_t>(seconds * 48000)), r(l.size());
    for (size_t k = 0; k < l.size(); k += block) {
        const int m = static_cast<int>(std::min<size_t>(block, l.size() - k));
        e.process(l.data() + k, r.data() + k, m);
    }
    return l;
}

static void testPitch() {
    std::printf("pitch: harmonic well, probe |psi|^2, note = 110 Hz and 440 Hz\n");
    for (double note : {110.0, 440.0}) {
        auto p = paramsFor(ref::kCases[0]);
        p.mapping = qs::Mapping::Probe;
        p.output = qs::Output::Prob;
        p.probePos = 3.0;
        const auto a = qs::Engine::analyse(p);
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(a.eRef);
        e.noteOn(note, 1.0f);
        auto l = renderLeft(e, 1.0);
        double best = 0, bestF = 0;
        for (double f = note * 0.9; f <= note * 1.1; f += note * 0.0005) {
            const double m = dftMag(l, f, 48000.0);
            if (m > best) { best = m; bestF = f; }
        }
        const double cents = 1200.0 * std::log2(bestF / note);
        std::printf("  note %.0f Hz -> fundamental %.2f Hz (%+.1f cents), substeps %d\n", note, bestF, cents, e.substeps());
        CHECK(std::abs(cents) < 10.0, "fundamental off by %.1f cents", cents);
    }
}

static void testScanBandLimit() {
    std::printf("scan band-limiting at a high note (1760 Hz)\n");
    auto p = paramsFor(ref::kCases[3]);
    p.mapping = qs::Mapping::Scan;
    p.output = qs::Output::ReIm;
    p.scanSpeed = 1.0;
    const auto a = qs::Engine::analyse(p);
    qs::Engine e;
    e.prepare(48000.0, 256);
    e.setParams(p);
    e.setReferenceEnergy(a.eRef);
    const double f0 = 1760.0;
    e.noteOn(f0, 1.0f);
    renderLeft(e, 0.1);  // past the attack
    auto l = renderLeft(e, 0.5);
    double onHarm = 0, total = 0;
    for (double f = 100.0; f < 23900.0; f += 20.0) {
        const double m = dftMag(l, f, 48000.0);
        const double hk = f / f0;
        const double dist = std::abs(hk - std::round(hk)) * f0;
        total += m * m;
        if (dist <= 60.0) onHarm += m * m;
    }
    const double frac = onHarm / total;
    std::printf("  power within 60 Hz of a harmonic: %.4f\n", frac);
    CHECK(frac > 0.98, "only %.4f of the power is harmonic (aliasing?)", frac);
}

static void testRealtimeSafety() {
    std::printf("real-time safety: allocations in setParams/noteOn/process/snapshot/noteOff\n");
    auto p = paramsFor(ref::kCases[2]);
    p.lfoAmount = 0.5;
    p.lfoTarget = qs::LfoTarget::Shift;
    p.lfo2Amount = 0.3;
    p.lfo2Target = qs::LfoTarget::Tilt;
    p.lfo2Sync = true;
    p.lfo2Ratio = 2.0;
    qs::Engine e;
    e.prepare(48000.0, 256);
    auto* snap = new qs::Snapshot;
    std::vector<float> l(256), r(256);
    gAllocs = 0;
    gArmed = true;
    for (auto m : {qs::Mapping::Probe, qs::Mapping::Scan}) {
        p.mapping = m;
        e.setParams(p);
        e.setReferenceEnergy(1.4);
        e.noteOn(330.0, 0.8f);
        for (int b = 0; b < 200; ++b) {
            if (b == 50) { p.depth = 2.0; e.setParams(p); }
            if (b == 100) e.setPitch(440.0);
            e.process(l.data(), r.data(), 256);
            e.snapshot(*snap);
        }
        e.noteOff();
        for (int b = 0; b < 100; ++b) e.process(l.data(), r.data(), 256);
    }
    gArmed = false;
    std::printf("  allocations: %ld\n", gAllocs.load());
    CHECK(gAllocs.load() == 0, "%ld allocations on the audio path", gAllocs.load());
    delete snap;
}

static void testLiveChanges() {
    std::printf("live changes: pitch change stays unitary; reference latched at noteOn\n");
    {
        auto p = paramsFor(ref::kCases[2]);
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[2].eRef);
        e.noteOn(110.0, 1.0f);
        std::vector<float> l(512), r(512);
        e.process(l.data(), r.data(), 10);
        const double e0 = e.energy();
        e.setPitch(220.0);
        e.process(l.data(), r.data(), 512);
        e.setPitch(880.0);
        e.process(l.data(), r.data(), 512);
        std::printf("  energy drift across two pitch changes: %.2e\n", relErr(e.energy(), e0));
        CHECK(relErr(e.energy(), e0) < 1e-9, "energy changed across setPitch: %.3g", relErr(e.energy(), e0));
    }
    {
        auto p = paramsFor(ref::kCases[2]);
        qs::Engine e;
        qs::Snapshot* s = new qs::Snapshot;
        std::vector<float> l(64), r(64);
        e.prepare(48000.0, 64);
        e.setParams(p);
        e.setReferenceEnergy(1.4);
        e.noteOn(110.0, 1.0f);
        e.setReferenceEnergy(0.0);
        e.setReferenceEnergy(0.9);
        e.process(l.data(), r.data(), 64);
        e.snapshot(*s);
        CHECK(s->eRef == 1.4, "held note re-pitched: eRef %.6g", s->eRef);
        e.noteOff();
        e.setReferenceEnergy(0.0);
        e.noteOn(110.0, 1.0f);  // starts on the classical estimate
        e.snapshot(*s);
        const double classical = s->eRef;
        e.setReferenceEnergy(1.4);
        e.snapshot(*s);
        const double adopted = s->eRef;
        e.setReferenceEnergy(0.9);
        e.snapshot(*s);
        std::printf("  latched 1.4 -> %.4g; fallback %.4g adopts %.4g, then ignores 0.9 -> %.4g\n", 1.4, classical,
                    adopted, s->eRef);
        CHECK(adopted == 1.4 && s->eRef == 1.4, "fallback note did not latch the first analysis");
        delete s;
    }
}

// Parametric resonance: modulating a harmonic well's stiffness at twice its frequency
// pumps energy in exponentially; off resonance the energy only wobbles.
static void testParametricResonance() {
    std::printf("parametric resonance: harmonic well, depth LFO synced to the note\n");
    double grown[2] = {0, 0};
    const double ratios[2] = {2.0, 1.3};
    for (int k = 0; k < 2; ++k) {
        auto p = paramsFor(ref::kCases[0]);
        p.lfoTarget = qs::LfoTarget::Depth;
        p.lfoAmount = 0.15;
        p.lfoSync = true;
        p.lfoRatio = ratios[k];
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        e.noteOn(110.0, 1.0f);
        const double e0 = e.energy();
        double peak = e0;
        std::vector<float> l(256), r(256);
        for (int b = 0; b < 48000 / 256; ++b) {  // 1 s = 110 oscillation periods
            e.process(l.data(), r.data(), 256);
            peak = std::max(peak, e.energy());
        }
        grown[k] = peak / e0;
        std::printf("  ratio %.1f: peak <H> over 1 s = %.2f x initial\n", ratios[k], grown[k]);
    }
    CHECK(grown[0] > 3.0, "no parametric growth at ratio 2 (%.2f x)", grown[0]);
    CHECK(grown[1] < 1.6, "energy grew off resonance (%.2f x)", grown[1]);
}

// Settings the UI allows but the grid cannot hold must not produce NaN, and the
// solver must stay within its CPU cap at very high notes.
static void testEdgeCases() {
    std::printf("edge cases: packet off a small grid; very high note\n");
    auto p = paramsFor(ref::kCases[1]);  // square well, grid about +-3.25 at width 0.5
    p.width = 0.5;
    p.packetPos = 12.0;
    p.packetWidth = 0.2;
    const auto a = qs::Engine::analyse(p);
    qs::Engine e;
    e.prepare(48000.0, 256);
    e.setParams(p);
    e.setReferenceEnergy(a.eRef);
    e.noteOn(220.0, 1.0f);
    std::vector<float> l(4800), r(4800);
    e.process(l.data(), r.data(), 4800);
    bool finite = std::isfinite(a.eRef) && std::isfinite(e.energy());
    double peak = 0;
    for (float s : l) { finite = finite && std::isfinite(s); peak = std::max(peak, double(std::abs(s))); }
    std::printf("  off-grid packet: eRef %.4g, energy %.4g, peak %.3f, all finite: %s\n", a.eRef, e.energy(), peak, finite ? "yes" : "NO");
    CHECK(finite && peak > 0.0, "off-grid packet gave non-finite or silent output");
    auto h = paramsFor(ref::kCases[3]);
    qs::Engine e2;
    e2.prepare(48000.0, 256);
    e2.setParams(h);
    e2.setReferenceEnergy(ref::kCases[3].eRef);
    e2.noteOn(440.0 * std::pow(2.0, (108 - 69) / 12.0), 1.0f);  // MIDI 108, C8
    std::printf("  C8 on the barrier box: %d substeps (cap 6)\n", e2.substeps());
    CHECK(e2.substeps() <= 6, "substeps %d above the cap", e2.substeps());
}

// The barrier box's outer walls move with boxWidth: a narrower box spaces the levels
// further apart (higher eRef), and squeezing it under a held note adds energy.
static void testBoxWidth() {
    std::printf("barrier box width: level spacing and a live squeeze\n");
    auto p = paramsFor(ref::kCases[3]);
    const auto wide = qs::Engine::analyse(p);
    p.boxWidth = 14.0;
    p.packetPos = -3.0;
    const auto narrow = qs::Engine::analyse(p);
    std::printf("  eRef: box 30 -> %.4f, box 14 -> %.4f\n", wide.eRef, narrow.eRef);
    CHECK(narrow.eRef > 1.5 * wide.eRef, "narrow box did not raise the level spacing");
    auto q = paramsFor(ref::kCases[3]);
    q.packetPos = -3.0;
    qs::Engine e;
    e.prepare(48000.0, 256);
    e.setParams(q);
    e.setReferenceEnergy(qs::Engine::analyse(q).eRef);
    e.noteOn(110.0, 1.0f);
    std::vector<float> l(256), r(256);
    e.process(l.data(), r.data(), 256);
    const double e0 = e.energy();
    q.boxWidth = 12.0;
    e.setParams(q);
    for (int b = 0; b < 20; ++b) e.process(l.data(), r.data(), 256);
    std::printf("  <H> before squeeze %.4f, after squeezing the box 30 -> 12: %.4f\n", e0, e.energy());
    CHECK(e.energy() > e0, "squeezing the box did not add energy");
}

// The extra physics knobs: anharmonic spreads the levels unevenly, a field detunes
// the double well and stops tunnelling, and a leak drains a square well with low walls.
static void testExtraPhysics() {
    std::printf("extra physics: anharmonic, field, leak\n");
    {
        auto p = paramsFor(ref::kCases[0]);
        p.anharmonic = 0.02;
        const auto a = qs::Engine::analyse(p);
        std::vector<double> lv(a.energy.begin(), a.energy.begin() + std::min(a.levels, 8));
        std::sort(lv.begin(), lv.end());
        double prevGap = 0.0;
        bool widening = lv.size() >= 4;
        for (size_t k = 1; k < lv.size(); ++k) {
            const double gap = lv[k] - lv[k - 1];
            if (k > 1 && gap <= prevGap) widening = false;
            prevGap = gap;
        }
        std::printf("  anharmonic 0.02: populated level gaps grow with energy: %s (first %.3f, last %.3f)\n",
                    widening ? "yes" : "NO", lv.size() > 1 ? lv[1] - lv[0] : 0.0, prevGap);
        CHECK(widening, "anharmonic term did not stretch the level spacing");
    }
    auto leftFraction = [](double field) {
        auto p = paramsFor(ref::kCases[2]);  // double well, packet resting low in the left well,
        p.packetPos = -2.0;                  // below the barrier, so it can only tunnel
        p.field = field;
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(qs::Engine::analyse(p).eRef);
        e.noteOn(110.0, 1.0f);
        double minLeft = 1.0;
        for (int s = 0; s < 40000; ++s) {  // well past one tunnelling period (about 300 time units)
            e.stepOnce();
            if (s % 500 == 0) {
                const qs::cplx* q = e.psi();
                const double* x = e.x();
                double left = 0, all = 0;
                for (int j = 0; j < e.gridSize(); ++j) { all += std::norm(q[j]); if (x[j] < 0) left += std::norm(q[j]); }
                minLeft = std::min(minLeft, left / all);
            }
        }
        return minLeft;
    };
    const double f0 = leftFraction(0.0), f1 = leftFraction(0.3);  // +field lowers the left well (x < 0)
    std::printf("  double well, lowest left-well probability: field 0 -> %.2f, field +0.3 -> %.2f\n", f0, f1);
    CHECK(f1 > f0 + 0.2, "a field did not hold the packet in its well");
    {
        auto p = paramsFor(ref::kCases[0]);
        const auto a0 = qs::Engine::analyse(p);
        p.lean = 1.0;
        const auto a1 = qs::Engine::analyse(p);
        std::printf("  stretch: harmonic level spacing %.4f -> %.4f at +1 (expect about 0.5x)\n", a0.eRef, a1.eRef);
        CHECK(a1.eRef > 0.45 * a0.eRef && a1.eRef < 0.55 * a0.eRef, "stretch +1 did not halve the harmonic level spacing");
    }
    {
        auto p = paramsFor(ref::kCases[1]);  // square well, packet above low walls
        p.depth = 1.0;
        p.leak = 1.0;
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(qs::Engine::analyse(p).eRef);
        e.noteOn(110.0, 1.0f);
        std::vector<float> l(256), r(256);
        for (int b = 0; b < 48000 / 256; ++b) e.process(l.data(), r.data(), 256);
        std::printf("  square well, walls 1.0, leak 1: norm after 1 s = %.3f\n", e.norm());
        CHECK(e.norm() < 0.5, "leak did not drain the well");
    }
}

// The formant voice: "ee" has its first formant low (437 Hz) where "ah" has it high
// (936 Hz), the level stays near the dry sound, and nothing allocates.
static void testVoice() {
    std::printf("formant voice: vowels, level, real-time safety\n");
    auto p = paramsFor(ref::kCases[0]);
    p.output = qs::Output::Prob;  // a bright harmonic source
    auto render = [&](int vowel, double& dryRms, double& wetRms, double& hiFrac) {
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        e.noteOn(110.0, 1.0f);
        qs::Voice v(48000.0);
        v.setNow(qs::voiceVowel(vowel));
        std::vector<float> l(256), r(256), wet;
        double d2 = 0, w2 = 0;
        for (int b = 0; b < 48000 / 256; ++b) {
            e.process(l.data(), r.data(), 256);
            for (float s : l) d2 += s * s;
            v.process(l.data(), r.data(), 256);
            for (float s : l) { w2 += s * s; wet.push_back(s); }
        }
        dryRms = std::sqrt(d2 / wet.size());
        wetRms = std::sqrt(w2 / wet.size());
        double lo = 0, hi = 0;  // power near 'ee' F1 (300-600 Hz) against near 'ah' F1 (800-1100 Hz)
        std::vector<float> seg(wet.end() - 24000, wet.end());
        for (double f = 110; f < 1200; f += 110) {
            const double m = dftMag(seg, f, 48000.0);
            if (f >= 300 && f <= 600) lo += m * m;
            if (f >= 800 && f <= 1100) hi += m * m;
        }
        hiFrac = lo / std::max(hi, 1e-30);
    };
    double dA, wA, hA, dI, wI, hI;
    render(0, dA, wA, hA);
    render(2, dI, wI, hI);
    std::printf("  'ah': rms %.3f -> %.3f, power 300-600 Hz / 800-1100 Hz = %.2f | 'ee': rms %.3f -> %.3f, ratio %.2f\n",
                dA, wA, hA, dI, wI, hI);
    CHECK(hI > 4.0 * hA, "'ee' does not put its first formant lower than 'ah'");
    CHECK(wA > 0.3 * dA && wA < 3.0 * dA, "voice level far from the dry level (%.3f vs %.3f)", wA, dA);
    qs::Voice v(48000.0);
    std::vector<float> l(256, 0.1f), r(256, 0.1f);
    gAllocs = 0;
    gArmed = true;
    for (int k = 0; k < 100; ++k) v.schedule(v.now() + 100 * k, qs::voiceVowel(k % 5));
    for (int b = 0; b < 200; ++b) v.process(l.data(), r.data(), 256);
    v.clear();
    gArmed = false;
    std::printf("  allocations while scheduling and processing: %ld, pending after 51200 samples: %d\n", gAllocs.load(), v.pending());
    CHECK(gAllocs.load() == 0, "voice allocated on the audio path");
}

// Live changes on a held note: Field reaches the engine at once, the packet knobs
// push, kick and stretch the running state, LFOs can move any parameter, and none of
// it allocates.
static void testLiveModulation() {
    std::printf("live modulation: field on a held note, packet knobs, any LFO target\n");
    auto meanX = [](qs::Engine& e) {
        const qs::cplx* q = e.psi(); const double* x = e.x(); double m = 0, w = 0;
        for (int j = 0; j < e.gridSize(); ++j) { m += std::norm(q[j]) * x[j]; w += std::norm(q[j]); }
        return m / w;
    };
    std::vector<float> l(256), r(256);
    {   // field turned on while a double-well note holds: tunnelling stops from then on
        auto p = paramsFor(ref::kCases[2]);
        p.packetPos = -2.0;
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(qs::Engine::analyse(p).eRef);
        e.noteOn(110.0, 1.0f);
        e.process(l.data(), r.data(), 256);
        p.field = 0.3;
        e.setParams(p);
        double minLeft = 1.0;
        for (int s = 0; s < 40000; ++s) {
            e.stepOnce();
            if (s % 500 == 0) {
                const qs::cplx* q = e.psi(); const double* x = e.x(); double left = 0, all = 0;
                for (int j = 0; j < e.gridSize(); ++j) { all += std::norm(q[j]); if (x[j] < 0) left += std::norm(q[j]); }
                minLeft = std::min(minLeft, left / all);
            }
        }
        std::printf("  field 0.3 set on a held note: lowest left-well probability %.2f (tunnels to ~0.01 without)\n", minLeft);
        CHECK(minLeft > 0.8, "a field set on a held note did not reach the engine");
    }
    {   // momentum kick and push on a held harmonic note
        auto p = paramsFor(ref::kCases[0]);
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        e.noteOn(110.0, 1.0f);
        const double e0 = e.energy();  // packet at rest at its turning point
        p.momentum = 2.0;               // applied at the first control tick: + k^2 / 2m = 2
        e.setParams(p);
        e.process(l.data(), r.data(), 64);
        const double e1 = e.energy();
        const double x1 = meanX(e);
        p.packetPos = p.packetPos - 2.0;
        e.setParams(p);
        e.process(l.data(), r.data(), 33);
        const double x2 = meanX(e);
        std::printf("  kick +2: <H> %.3f -> %.3f;  push -2: <x> moves by %.3f\n", e0, e1, x2 - x1);
        CHECK(std::abs(e1 - (e0 + 2.0)) < 0.3, "momentum kick of 2 did not add about 2 to the energy");
        CHECK(x2 - x1 < -1.0, "packet push did not move the state");
    }
    {   // an LFO on Probe pos moves the read point
        auto p = paramsFor(ref::kCases[0]);
        p.lfoTarget = qs::LfoTarget::ProbePos;
        p.lfoAmount = 1.0;
        p.lfoRate = 5.0;
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        e.noteOn(110.0, 1.0f);
        auto* snap = new qs::Snapshot;
        double lo = 1e9, hi = -1e9;
        for (int b = 0; b < 100; ++b) {
            e.process(l.data(), r.data(), 256);
            e.snapshot(*snap);
            lo = std::min(lo, snap->probeX);
            hi = std::max(hi, snap->probeX);
        }
        std::printf("  LFO on Probe pos: read point swept %.2f .. %.2f\n", lo, hi);
        CHECK(hi - lo > 6.0, "LFO did not move the probe");
        delete snap;
    }
    {   // no allocation with every target and moving packet knobs
        auto p = paramsFor(ref::kCases[3]);
        p.lfoAmount = 0.5;
        p.lfo2Amount = 0.5;
        qs::Engine e;
        e.prepare(48000.0, 256);
        gAllocs = 0;
        gArmed = true;
        for (int t = 0; t < qs::kLfoTargetCount; ++t) {
            p.lfoTarget = static_cast<qs::LfoTarget>(t);
            p.lfo2Target = static_cast<qs::LfoTarget>((t + 7) % qs::kLfoTargetCount);
            e.setParams(p);
            e.setReferenceEnergy(0.21);
            e.noteOn(220.0, 1.0f);
            for (int b = 0; b < 20; ++b) {
                p.momentum += 0.01;
                e.setParams(p);
                e.process(l.data(), r.data(), 256);
            }
        }
        gArmed = false;
        bool finite = true;
        for (float v : l) finite = finite && std::isfinite(v);
        std::printf("  every LFO target, moving packet knobs: %ld allocations, output finite: %s\n", gAllocs.load(), finite ? "yes" : "NO");
        CHECK(gAllocs.load() == 0 && finite, "allocation or non-finite output under modulation");
    }
}

// The solver runs in a shifted gauge and the Probe read-out rotates its state back by
// exp(-i eShift t). A packet change (knob or LFO) moves eShift mid-block, so the read-out
// must follow it there: the output may not depend on the host's block size. Harmonic
// note at 220 Hz, ReIm, 1 s at blocks of 1 against blocks of 256: a packetPos knob step
// at sample 24064 and an LFO on PacketPos, through an Engine and a 4-voice PolyEngine.
static void testPacketGauge() {
    std::printf("packet changes re-gauge the state: Probe output independent of the block size\n");
    const int total = 48000, stepAt = 24064;
    for (int mode = 0; mode < 4; ++mode) {
        const bool lfo = mode % 2 == 1, poly = mode >= 2;
        auto p = paramsFor(ref::kCases[0]);
        if (lfo) {
            p.lfoTarget = qs::LfoTarget::PacketPos;
            p.lfoAmount = 0.2;
            p.lfoRate = 2.0;
        }
        auto render = [&](int block) {
            auto q = p;
            std::vector<float> out(2 * total), l(256), r(256);
            qs::Engine e;
            qs::PolyEngine pe(4);
            e.prepare(48000.0, 256);
            pe.prepare(48000.0, 256);
            pe.setPolyphony(4);
            e.setParams(q);
            pe.setParams(q);
            e.setReferenceEnergy(ref::kCases[0].eRef);
            pe.setReferenceEnergy(ref::kCases[0].eRef);
            e.noteOn(220.0, 1.0f);
            pe.noteOn(57, 220.0, 1.0f);
            for (int k = 0; k < total; k += block) {
                const int m = std::min(block, total - k);
                if (!lfo && k == stepAt) {
                    q.packetPos = 4.0;
                    e.setParams(q);
                    pe.setParams(q);
                }
                if (poly) pe.process(l.data(), r.data(), m);
                else e.process(l.data(), r.data(), m);
                for (int j = 0; j < m; ++j) { out[2 * (k + j)] = l[j]; out[2 * (k + j) + 1] = r[j]; }
            }
            return out;
        };
        const auto a = render(1), b = render(256);
        double worst = 0, diff2 = 0, sig2 = 0;
        for (size_t k = 0; k < a.size(); ++k) {
            const double d = double(a[k]) - b[k];
            worst = std::max(worst, std::abs(d));
            diff2 += d * d;
            sig2 += double(b[k]) * b[k];
        }
        const char* name = mode == 0 ? "Engine, packetPos 3 -> 4" : mode == 1 ? "Engine, LFO on PacketPos"
                         : mode == 2 ? "PolyEngine, packetPos 3 -> 4" : "PolyEngine, LFO on PacketPos";
        std::printf("  %-30s blocks of 1 vs 256: max |diff| %.3g, RMS diff %.3g, signal RMS %.3f\n", name, worst,
                    std::sqrt(diff2 / a.size()), std::sqrt(sig2 / a.size()));
        CHECK(worst < 1e-6, "%s: the output depends on the block size (max diff %.3g)", name, worst);
        CHECK(sig2 / a.size() > 1e-4, "%s: too quiet for the comparison to mean anything", name);
    }
}

// Probability that the absorber removed stays removed. The end-of-block renormalise
// (round-off only: CN is unitary) must not run for the rest of a note once the absorber
// has been on, although the absorber can turn off again: an LFO on Leak with the knob at
// 0 is off for half of every cycle, and the knob can be turned back to 0 on a held note.
// Square well with walls 1.0, momentum 2, through an Engine and a 2-voice PolyEngine.
static void testLeakLatch() {
    std::printf("leak: a drained note stays drained when the absorber turns off\n");
    for (int mode = 0; mode < 4; ++mode) {
        const bool knobBack = mode % 2 == 1, poly = mode >= 2;
        auto p = paramsFor(ref::kCases[1]);
        p.depth = 1.0;
        p.momentum = 2.0;
        if (knobBack) {
            p.leak = 0.5;
        } else {
            p.lfoTarget = qs::LfoTarget::Leak;
            p.lfoAmount = 1.0;
            p.lfoRate = 1.0;
        }
        qs::Engine e;
        qs::PolyEngine pe(2);
        e.prepare(48000.0, 256);
        pe.prepare(48000.0, 256);
        pe.setPolyphony(2);
        e.setParams(p);
        pe.setParams(p);
        const double eRef = qs::Engine::analyse(p).eRef;
        e.setReferenceEnergy(eRef);
        pe.setReferenceEnergy(eRef);
        e.noteOn(220.0, 1.0f);
        pe.noteOn(57, 220.0, 1.0f);
        std::vector<float> l(256), r(256);
        auto norm = [&]() { return poly ? pe.voice(0).norm() : e.norm(); };
        double prev = norm(), rise = 0, lowest = 1;
        for (int b = 0; b < 3 * 48000 / 256; ++b) {
            if (knobBack && b == 48000 / 256) {  // after 1 s, the knob back to 0
                p.leak = 0.0;
                e.setParams(p);
                pe.setParams(p);
            }
            if (poly) pe.process(l.data(), r.data(), 256);
            else e.process(l.data(), r.data(), 256);
            const double now = norm();
            rise = std::max(rise, now - prev);
            lowest = std::min(lowest, now);
            prev = now;
        }
        const char* name = mode == 0 ? "Engine, LFO on Leak, knob 0" : mode == 1 ? "Engine, leak 0.5 then 0"
                         : mode == 2 ? "PolyEngine, LFO on Leak, knob 0" : "PolyEngine, leak 0.5 then 0";
        std::printf("  %-32s lowest norm %.3f, final %.3f, largest rise between blocks %.2g\n", name, lowest, prev, rise);
        CHECK(rise < 1e-9 && prev < 0.5, "%s: the drained norm came back (rise %.3g, final %.3f)", name, rise, prev);
    }
}

// A packet change on a leaking note keeps the norm the absorber left, rather than
// renormalising it to 1, which undoes the decay. Square well, walls 1.0, leak 0.5:
// about 1 s of draining, then packetPos nudged by 0.01, through an Engine and a 2-voice
// PolyEngine; and with an LFO on PacketPos, which changes the packet every control tick,
// the note must still drain.
static void testLeakPacketChange() {
    std::printf("leak: a packet change keeps the norm a leaking note has left\n");
    for (int mode = 0; mode < 4; ++mode) {
        const bool lfo = mode % 2 == 1, poly = mode >= 2;
        auto p = paramsFor(ref::kCases[1]);
        p.depth = 1.0;
        p.leak = 0.5;
        if (lfo) {
            p.lfoTarget = qs::LfoTarget::PacketPos;
            p.lfoAmount = 0.2;
            p.lfoRate = 2.0;
        }
        qs::Engine e;
        qs::PolyEngine pe(2);
        e.prepare(48000.0, 256);
        pe.prepare(48000.0, 256);
        pe.setPolyphony(2);
        e.setParams(p);
        pe.setParams(p);
        const double eRef = qs::Engine::analyse(p).eRef;
        e.setReferenceEnergy(eRef);
        pe.setReferenceEnergy(eRef);
        e.noteOn(220.0, 1.0f);
        pe.noteOn(57, 220.0, 1.0f);
        std::vector<float> l(256), r(256);
        auto norm = [&]() { return poly ? pe.voice(0).norm() : e.norm(); };
        auto run = [&](int n) { if (poly) pe.process(l.data(), r.data(), n); else e.process(l.data(), r.data(), n); };
        for (int b = 0; b < 200; ++b) run(256);
        const char* name = mode == 0 ? "Engine, packetPos nudged 0.01" : mode == 1 ? "Engine, LFO on PacketPos"
                         : mode == 2 ? "PolyEngine, packetPos nudged 0.01" : "PolyEngine, LFO on PacketPos";
        if (lfo) {
            std::printf("  %-34s norm after 200 blocks %.3f\n", name, norm());
            CHECK(norm() < 0.5, "%s: the leaking note did not decay (norm %.3f)", name, norm());
            continue;
        }
        const double before = norm();
        p.packetPos += 0.01;
        e.setParams(p);
        pe.setParams(p);
        run(32);  // one control interval: the nudge is applied
        const double after = norm();
        std::printf("  %-34s norm %.4f before, %.4f after\n", name, before, after);
        CHECK(before < 0.5, "%s: the note did not drain before the nudge (norm %.3f)", name, before);
        CHECK(after > 0.95 * before && after < 1.02 * before, "%s: the nudge moved the norm %.4f -> %.4f", name, before, after);
    }
}

// ---- PolyEngine

static double midiHz(int key) { return 440.0 * std::pow(2.0, (key - 69) / 12.0); }

// Mono mode forwards every call to one Engine: both channels must match a plain Engine
// fed the same calls exactly, through re-pitching, a live quench, a retrigger in the
// release and uneven block sizes.
static void testPolyMonoIdentity() {
    std::printf("poly: mono mode is bit-identical to a single Engine\n");
    const int blocks[] = {37, 256, 1, 511, 128, 64};
    long mismatches = 0, samples = 0;
    bool idle = true;
    for (auto mapping : {qs::Mapping::Probe, qs::Mapping::Scan}) {
        auto p = paramsFor(ref::kCases[2]);
        p.mapping = mapping;
        p.lfoAmount = 0.3;
        p.lfoTarget = qs::LfoTarget::Width;
        qs::Engine e;
        qs::PolyEngine pe;
        e.prepare(48000.0, 512);
        pe.prepare(48000.0, 512);
        std::vector<float> l1(512), r1(512), l2(512), r2(512);
        for (int b = 0; b < 220; ++b) {
            switch (b) {
                case 0:
                    e.setParams(p); pe.setParams(p);
                    e.setReferenceEnergy(ref::kCases[2].eRef); pe.setReferenceEnergy(ref::kCases[2].eRef);
                    e.noteOn(midiHz(57), 0.9f); pe.noteOn(57, midiHz(57), 0.9f);
                    break;
                case 20: e.setPitch(midiHz(60)); pe.setPitch(midiHz(60)); break;  // legato
                case 30: p.depth = 2.0; e.setParams(p); pe.setParams(p); break;   // quench
                case 40: e.noteOff(); pe.noteOff(57); break;  // the key is ignored in mono
                case 50: e.noteOn(midiHz(64), 0.7f); pe.noteOn(64, midiHz(64), 0.7f); break;  // in the release
                case 60: e.setReferenceEnergy(0.0); pe.setReferenceEnergy(0.0); break;
                case 70: e.noteOff(); pe.allNotesOff(); break;
                case 80: e.noteOn(midiHz(45), 1.0f); pe.noteOn(45, midiHz(45), 1.0f); break;
                case 100: e.noteOff(); pe.noteOff(99); break;
                case 180:  // after the release has finished: a restart from idle
                    idle = idle && pe.activeVoices() == 0;
                    e.noteOn(midiHz(50), 0.5f); pe.noteOn(50, midiHz(50), 0.5f);
                    break;
            }
            const int n = blocks[b % 6];
            e.process(l1.data(), r1.data(), n);
            pe.process(l2.data(), r2.data(), n);
            for (int k = 0; k < n; ++k) mismatches += (l1[k] != l2[k]) + (r1[k] != r2[k]);
            samples += 2 * n;
        }
    }
    std::printf("  %ld of %ld samples differ (idle before the last restart: %s)\n", mismatches, samples, idle ? "yes" : "NO");
    CHECK(mismatches == 0, "mono PolyEngine differs from Engine in %ld samples", mismatches);
    CHECK(idle, "the mono note had not finished its release before the restart");
}

// Renders `voices` independent Engines with the same calls a PolyEngine got, and
// returns tanh(kMixDrive * sum) per channel, summed in slot order as PolyEngine does.
struct PolyRef {
    std::vector<std::unique_ptr<qs::Engine>> e;
    std::vector<float> l, r;
    std::vector<double> ml, mr, peak;  // peak: each voice's largest |sample| in the last block
    explicit PolyRef(int voices, const qs::Params& p, double eRef) : l(256), r(256), ml(256), mr(256), peak(voices) {
        for (int i = 0; i < voices; ++i) {
            e.push_back(std::make_unique<qs::Engine>());
            e.back()->prepare(48000.0, 256);
            e.back()->setParams(p);
            e.back()->setReferenceEnergy(eRef);
        }
    }
    void process(float* outL, float* outR, int n) {
        std::fill(ml.begin(), ml.end(), 0.0);
        std::fill(mr.begin(), mr.end(), 0.0);
        for (size_t i = 0; i < e.size(); ++i) {
            e[i]->process(l.data(), r.data(), n);
            peak[i] = 0;
            for (int k = 0; k < n; ++k) { ml[k] += l[k]; mr[k] += r[k]; peak[i] = std::max(peak[i], double(std::abs(l[k]))); }
        }
        for (int k = 0; k < n; ++k) {
            outL[k] = static_cast<float>(std::tanh(qs::kMixDrive * ml[k]));
            outR[k] = static_cast<float>(std::tanh(qs::kMixDrive * mr[k]));
        }
    }
};

static double maxDiff(const std::vector<float>& a, const std::vector<float>& b, int n) {
    double d = 0;
    for (int k = 0; k < n; ++k) d = std::max(d, double(std::abs(a[k] - b[k])));
    return d;
}

// One held note in poly equals one Engine through the mix curve; a release tail keeps
// sounding while a new note starts; 8 notes sound together, each as its own Engine.
static void testPolyVoices() {
    std::printf("poly: one note, release tail under a new note, 8-note chord (against independent Engines)\n");
    const auto p = paramsFor(ref::kCases[0]);
    const double eRef = ref::kCases[0].eRef;
    std::vector<float> l(256), r(256), lr(256), rr(256);
    {
        qs::PolyEngine pe;
        pe.prepare(48000.0, 256);
        pe.setPolyphony(8);
        pe.setParams(p);
        pe.setReferenceEnergy(eRef);
        PolyRef ref1(1, p, eRef);
        pe.noteOn(57, 220.0, 1.0f);
        ref1.e[0]->noteOn(220.0, 1.0f);
        double worst = 0;
        for (int b = 0; b < 100; ++b) {
            if (b == 60) { pe.noteOff(57); ref1.e[0]->noteOff(); }
            pe.process(l.data(), r.data(), 256);
            ref1.process(lr.data(), rr.data(), 256);
            worst = std::max({worst, maxDiff(l, lr, 256), maxDiff(r, rr, 256)});
        }
        std::printf("  one note: max |poly - tanh(%.2f * engine)| = %.3g\n", qs::kMixDrive, worst);
        CHECK(worst <= 1e-6, "one poly note differs from the mixed Engine by %.3g", worst);
    }
    {
        qs::PolyEngine pe;
        pe.prepare(48000.0, 256);
        pe.setPolyphony(4);
        pe.setParams(p);
        pe.setReferenceEnergy(eRef);
        PolyRef ref2(2, p, eRef);
        pe.noteOn(45, 110.0, 1.0f);
        ref2.e[0]->noteOn(110.0, 1.0f);
        double worst = 0, tail = 0;
        int both = 0;
        for (int b = 0; b < 120; ++b) {
            if (b == 40) { pe.noteOff(45); ref2.e[0]->noteOff(); }
            if (b == 45) { pe.noteOn(52, midiHz(52), 1.0f); ref2.e[1]->noteOn(midiHz(52), 1.0f); both = pe.activeVoices(); }
            pe.process(l.data(), r.data(), 256);
            ref2.process(lr.data(), rr.data(), 256);
            if (b >= 45 && b < 50) tail = std::max(tail, ref2.peak[0]);
            worst = std::max({worst, maxDiff(l, lr, 256), maxDiff(r, rr, 256)});
        }
        std::printf("  release tail: %d voices when the new note starts, tail peak %.3f after it starts, max diff %.3g\n",
                    both, tail, worst);
        CHECK(both == 2 && tail > 0.01, "the release tail did not keep sounding under the new note");
        CHECK(worst <= 1e-6, "release tail + new note differ from independent Engines by %.3g", worst);
    }
    {
        const int keys[8] = {45, 48, 52, 57, 60, 64, 69, 72};
        qs::PolyEngine pe;
        pe.prepare(48000.0, 256);
        pe.setPolyphony(8);
        pe.setParams(p);
        pe.setReferenceEnergy(eRef);
        PolyRef ref8(8, p, eRef);
        for (int i = 0; i < 8; ++i) { pe.noteOn(keys[i], midiHz(keys[i]), 1.0f); ref8.e[i]->noteOn(midiHz(keys[i]), 1.0f); }
        double worst = 0, peak = 0;
        bool finite = true;
        for (int b = 0; b < 100; ++b) {
            pe.process(l.data(), r.data(), 256);
            ref8.process(lr.data(), rr.data(), 256);
            worst = std::max({worst, maxDiff(l, lr, 256), maxDiff(r, rr, 256)});
            for (int k = 0; k < 256; ++k) {
                finite = finite && std::isfinite(l[k]) && std::isfinite(r[k]);
                peak = std::max({peak, double(std::abs(l[k])), double(std::abs(r[k]))});
            }
        }
        bool energies = true;
        for (int i = 0; i < 8; ++i) energies = energies && std::isfinite(pe.voice(i).energy()) && pe.voiceSounding(i);
        std::printf("  8 notes: %d active, energies finite and sounding: %s, output finite: %s, peak %.3f, max diff %.3g\n",
                    pe.activeVoices(), energies ? "yes" : "NO", finite ? "yes" : "NO", peak, worst);
        CHECK(pe.activeVoices() == 8 && energies && finite && peak <= 1.0, "8-note chord not sounding cleanly");
        CHECK(worst <= 1e-6, "8-note chord differs from independent Engines by %.3g", worst);
    }
}

// Largest sample-to-sample step of either channel over [from, to).
static double maxStep(const std::vector<float>& l, const std::vector<float>& r, size_t from, size_t to) {
    double d = 0;
    for (size_t k = std::max<size_t>(from, 1); k < to; ++k)
        d = std::max({d, double(std::abs(l[k] - l[k - 1])), double(std::abs(r[k] - r[k - 1]))});
    return d;
}

// A 9th note steals the oldest held voice and a 10th the releasing one; neither may
// jump. A hard restart would drop the stolen voice from its current value to 0 at the
// steal; the check requires that value to be large against the signal's own steps, so
// it is not vacuous.
static void testPolySteal() {
    std::printf("poly: stealing without a click (scan, low notes)\n");
    auto p = paramsFor(ref::kCases[0]);
    p.mapping = qs::Mapping::Scan;
    p.gain = 1.0;
    p.release = 1.0;
    const double eRef = ref::kCases[0].eRef;
    const int keys[8] = {33, 36, 40, 45, 48, 52, 57, 60};
    qs::PolyEngine pe;
    pe.prepare(48000.0, 256);
    pe.setPolyphony(8);
    pe.setParams(p);
    pe.setReferenceEnergy(eRef);
    const int B = 256, off2 = 80, total = 120;
    // What voices 0 and 1 play alone, rendered first so that each steal can be placed
    // at the block boundary where the stolen voice is loudest (the worst case).
    std::vector<float> s0l(B * total), s0r(B * total), s1l(B * total), s1r(B * total);
    {
        qs::Engine solo0, solo1;
        for (auto* s : {&solo0, &solo1}) { s->prepare(48000.0, 256); s->setParams(p); s->setReferenceEnergy(eRef); }
        solo0.noteOn(midiHz(keys[0]), 1.0f);
        solo1.noteOn(midiHz(keys[1]), 1.0f);
        for (int b = 0; b < total; ++b) {
            if (b == off2) solo1.noteOff();
            solo0.process(&s0l[b * B], &s0r[b * B], B);
            solo1.process(&s1l[b * B], &s1r[b * B], B);
        }
    }
    auto level = [&](const std::vector<float>& l, const std::vector<float>& r, int b) {
        return std::max(std::abs(l[b * B - 1]), std::abs(r[b * B - 1]));
    };
    int steal1 = 60, steal2 = off2 + 1;
    for (int b = 60; b < 70; ++b) if (level(s0l, s0r, b) > level(s0l, s0r, steal1)) steal1 = b;
    for (int b = off2 + 1; b < off2 + 12; ++b) if (level(s1l, s1r, b) > level(s1l, s1r, steal2)) steal2 = b;
    for (int i = 0; i < 8; ++i) pe.noteOn(keys[i], midiHz(keys[i]), 1.0f);
    std::vector<float> L(B * total), R(B * total);
    int voicesAfter = 0;
    double age0 = 0, age2 = 0;
    for (int b = 0; b < total; ++b) {
        if (b == steal1) pe.noteOn(64, midiHz(64), 1.0f);  // 9th: steals key 33 (the oldest)
        if (b == off2) pe.noteOff(keys[1]);
        if (b == steal2) pe.noteOn(67, midiHz(67), 1.0f);  // 10th: steals the releasing key 36
        pe.process(&L[b * B], &R[b * B], B);
        if (b == steal1 + 2) { voicesAfter = pe.activeVoices(); age0 = pe.voice(0).simTime(); age2 = pe.voice(2).simTime(); }
    }
    const size_t fade = static_cast<size_t>(qs::kStealSeconds * 48000);
    const size_t t1 = B * steal1, t2 = B * steal2;
    const double steady = maxStep(L, R, B * 20, B * 60);
    const double across1 = maxStep(L, R, t1 - 1, t1 + fade + 480);
    const double across2 = maxStep(L, R, t2 - 1, t2 + fade + 480);
    const double hard1 = std::max(std::abs(s0l[t1 - 1]), std::abs(s0r[t1 - 1]));
    const double hard2 = std::max(std::abs(s1l[t2 - 1]), std::abs(s1r[t2 - 1]));
    std::printf("  signal's own max step %.4f; across the steal of the oldest %.4f (a hard restart would jump %.3f);\n"
                "  across the takeover of the releasing voice %.4f (a hard restart would jump %.3f)\n",
                steady, across1, hard1, across2, hard2);
    std::printf("  after the steal: %d voices, voice 0 restarted (sim time %.2f vs %.2f on voice 2)\n", voicesAfter, age0, age2);
    CHECK(voicesAfter == 8 && age0 < 0.2 * age2, "the 9th note did not take the oldest voice");
    CHECK(hard1 > 1.5 * steady && hard2 > 1.5 * steady, "stolen voices too quiet at the steal for the check to mean anything");
    CHECK(across1 < 1.25 * steady && across2 < 1.25 * steady, "the steal jumps: %.4f / %.4f against %.4f", across1, across2, steady);
}

// Switching modes with notes sounding fades them out inside +-1: poly to mono with an
// 8-note chord at full gain (the raw sum peaks near 4), and mono to poly with a held note.
// A note started in the new mode during the fade adds to it (the third case below).
static void testPolyModeSwitch() {
    std::printf("poly: switching polyphony with notes sounding\n");
    auto p = paramsFor(ref::kCases[0]);
    p.mapping = qs::Mapping::Scan;
    p.gain = 1.0;
    const int keys[8] = {33, 36, 40, 45, 48, 52, 57, 60};
    const int B = 256, sw = 40, total = 80;
    for (int dir = 0; dir < 2; ++dir) {
        qs::PolyEngine pe;
        pe.prepare(48000.0, B);
        pe.setPolyphony(dir == 0 ? 8 : 1);
        pe.setParams(p);
        pe.setReferenceEnergy(ref::kCases[0].eRef);
        for (int i = 0; i < (dir == 0 ? 8 : 1); ++i) pe.noteOn(keys[i], midiHz(keys[i]), 1.0f);
        std::vector<float> L(B * total), R(B * total);
        for (int b = 0; b < total; ++b) {
            if (b == sw) pe.setPolyphony(dir == 0 ? 1 : 8);
            pe.process(&L[b * B], &R[b * B], B);
        }
        const double steady = maxStep(L, R, B * 20, B * sw);
        const double across = maxStep(L, R, B * sw - 1, B * sw + 720);
        double peak = 0, after = 0;
        for (size_t k = 0; k < L.size(); ++k) peak = std::max({peak, double(std::abs(L[k])), double(std::abs(R[k]))});
        for (size_t k = B * sw + 480; k < L.size(); ++k) after = std::max({after, double(std::abs(L[k])), double(std::abs(R[k]))});
        std::printf("  %s: peak %.3f, signal's own max step %.4f, across the switch %.4f, after the fade %.3g, %d voices\n",
                    dir == 0 ? "8 notes, poly -> mono" : "1 note, mono -> poly", peak, steady, across, after, pe.activeVoices());
        CHECK(peak <= 1.0 && across < 1.25 * steady, "the polyphony switch jumps or leaves +-1");
        CHECK(after == 0.0 && pe.activeVoices() == 0, "voices still sound after a polyphony switch");
    }
    // Poly to mono with voice 0 free (the chord's lowest note released and finished): the
    // mono note starts at once and adds, without the curve, to the chord fading through it.
    // poly.h states that this exceeds 1 for up to kStealSeconds. Probe, where both are
    // loud; the check requires the overshoot (so the case is the one poly.h describes) and
    // keeps it below 2.
    {
        auto q = p;
        q.mapping = qs::Mapping::Probe;
        qs::PolyEngine pe;
        pe.prepare(48000.0, B);
        pe.setPolyphony(8);
        pe.setParams(q);
        pe.setReferenceEnergy(ref::kCases[0].eRef);
        for (int i = 0; i < 8; ++i) pe.noteOn(keys[i], midiHz(keys[i]), 1.0f);
        std::vector<float> L(B * total), R(B * total);
        for (int b = 0; b < total; ++b) {
            if (b == 10) pe.noteOff(keys[0]);  // slot 0; its release (0.1 s) ends before the switch
            if (b == sw) {
                pe.setPolyphony(1);
                pe.noteOn(33, midiHz(33), 1.0f);
            }
            pe.process(&L[b * B], &R[b * B], B);
        }
        double peak = 0, before = 0;
        for (size_t k = 0; k < L.size(); ++k) {
            const double a = std::max(std::abs(L[k]), std::abs(R[k]));
            (k < size_t(B * sw) ? before : peak) = std::max(k < size_t(B * sw) ? before : peak, a);
        }
        std::printf("  7 notes (probe), poly -> mono with voice 0 free and a mono note at the switch: peak %.3f "
                    "(chord before the switch %.3f)\n", peak, before);
        CHECK(before <= 1.0 && peak > 1.0 && peak < 2.0, "poly -> mono with a mono note at the switch: peak %.3f", peak);
    }
}

// A chord that arrives while a voice is still fading out after a mono-to-poly switch:
// that voice is free within kStealSeconds, so it takes a chord note rather than the last
// note stealing the first one. 4 voices, a mono note, then 4 notes at once.
static void testPolyFadingFreeFirst() {
    std::printf("poly: a voice fading out after a switch goes before a steal\n");
    qs::PolyEngine pe;
    pe.prepare(48000.0, 256);
    pe.setParams(paramsFor(ref::kCases[0]));
    pe.setReferenceEnergy(ref::kCases[0].eRef);
    std::vector<float> l(256), r(256);
    pe.noteOn(40, midiHz(40), 1.0f);  // mono
    pe.process(l.data(), r.data(), 256);
    pe.setPolyphony(4);  // the mono note fades out on slot 0
    const int keys[4] = {57, 60, 64, 67};
    for (int k : keys) pe.noteOn(k, midiHz(k), 1.0f);
    for (int b = 0; b < 20; ++b) pe.process(l.data(), r.data(), 256);
    bool all = true;
    for (int i = 0; i < 4; ++i) all = all && pe.voiceSounding(i);
    std::printf("  4 chord notes inside the fade: %d voices sounding afterwards\n", pe.activeVoices());
    CHECK(pe.activeVoices() == 4 && all, "a chord note was lost to a steal: %d voices", pe.activeVoices());
}

// A voice that fades out with nothing to start next (a polyphony switch or a lowered
// count) is silent from then on, so the snapshot must not show it as active.
static void testPolySnapshotSilent() {
    std::printf("poly: snapshot after every voice has faded out\n");
    auto* snap = new qs::Snapshot;
    std::vector<float> l(256), r(256);
    for (int to : {1, 2}) {
        qs::PolyEngine pe;
        pe.prepare(48000.0, 256);
        pe.setPolyphony(to == 1 ? 8 : 4);
        pe.setParams(paramsFor(ref::kCases[0]));
        pe.setReferenceEnergy(ref::kCases[0].eRef);
        pe.noteOn(57, 220.0, 1.0f);
        if (to == 2) {  // the note on slot 2, above the new count
            pe.noteOn(60, midiHz(60), 1.0f);
            pe.noteOn(64, midiHz(64), 1.0f);
            pe.process(l.data(), r.data(), 256);
            pe.noteOff(57);
            pe.noteOff(60);
            for (int b = 0; b < 40; ++b) pe.process(l.data(), r.data(), 256);  // both releases end (0.1 s)
        }
        pe.process(l.data(), r.data(), 256);
        pe.setPolyphony(to);
        double peak = 0;
        for (int b = 0; b < 10; ++b) {
            pe.process(l.data(), r.data(), 256);
            if (b == 0) continue;  // the fade (240 samples)
            for (int k = 0; k < 256; ++k) peak = std::max({peak, double(std::abs(l[k])), double(std::abs(r[k]))});
        }
        pe.snapshot(*snap);
        std::printf("  %s: %d voices, output peak after the fade %.3g, snapshot active: %s\n",
                    to == 1 ? "poly 8 -> mono" : "poly 4 -> 2, held note on slot 2", pe.activeVoices(), peak,
                    snap->active ? "yes" : "no");
        CHECK(pe.activeVoices() == 0 && peak == 0.0, "the faded-out voice still sounds");
        CHECK(!snap->active, "snapshot shows a note while every voice is silent");
    }
    delete snap;
}

// The fused path (the default) against every voice rendered on its own by
// Engine::process (setFusedStepping(false)), fed the same calls. Fused stepping keeps
// each voice's arithmetic and its process() segments, so the expected difference is
// exactly 0: anything above rounding would be a segmentation bug, not reordering.
// Covers mixed substep counts (A2..A5), LFOs on a potential and a packet target, live
// depth and packetPos moves, steals, a takeover of a releasing voice, a retrigger
// released while still waiting for its fade, a polyphony drop, a trip through mono,
// blocks of 1 sample and blocks larger than maxBlock, both mappings and the absorber.
static void testPolyFused() {
    std::printf("poly: fused stepping against per-voice stepping (same calls, sample by sample)\n");
    struct Case { const char* name; int c; qs::Mapping mapping; double leak; bool sync; };
    const Case cases[] = {
        {"harmonic probe", 0, qs::Mapping::Probe, 0.0, false},
        {"square probe, leak 0.2, synced LFO", 1, qs::Mapping::Probe, 0.2, true},
        {"double scan", 2, qs::Mapping::Scan, 0.0, false},
        {"barrier scan, leak 0.2", 3, qs::Mapping::Scan, 0.2, true},
    };
    const int blocks[] = {37, 256, 1000, 1, 300, 129};
    const int keys[8] = {45, 50, 55, 60, 64, 69, 74, 81};
    bool allExact = true;
    double worstAll = 0;
    for (const auto& c : cases) {
        auto p = paramsFor(ref::kCases[c.c]);
        p.mapping = c.mapping;
        p.leak = c.leak;
        p.lfoTarget = qs::LfoTarget::Depth;
        p.lfoAmount = 0.3;
        p.lfoRate = 3.0;
        p.lfoSync = c.sync;
        p.lfoRatio = 0.25;
        p.lfo2Target = qs::LfoTarget::Momentum;
        p.lfo2Amount = 0.2;
        p.lfo2Rate = 0.7;
        const double eRef = ref::kCases[c.c].eRef;
        qs::PolyEngine fused(8, 256), serial(8, 256);
        serial.setFusedStepping(false);
        std::vector<float> l1(1000), r1(1000), l2(1000), r2(1000);
        double worst = 0, energy = 0;
        long samples = 0;
        int maxActive = 0;
        for (int b = 0; b < 520; ++b) {
            auto both = [&](auto&& call) { call(fused); call(serial); };
            switch (b) {
                case 0:
                    both([&](qs::PolyEngine& e) {
                        e.prepare(48000.0, 256);
                        e.setPolyphony(8);
                        e.setParams(p);
                        e.setReferenceEnergy(eRef);
                        for (int k : keys) e.noteOn(k, midiHz(k), 0.9f);
                    });
                    break;
                case 30: p.depth *= 0.8; both([&](qs::PolyEngine& e) { e.setParams(p); }); break;    // quench
                case 45: p.packetPos += 1.0; both([&](qs::PolyEngine& e) { e.setParams(p); }); break;  // push
                case 60: both([&](qs::PolyEngine& e) { e.noteOn(84, midiHz(84), 1.0f); }); break;  // steals 45
                case 70: both([&](qs::PolyEngine& e) { e.noteOff(50); }); break;
                case 75: both([&](qs::PolyEngine& e) { e.noteOn(52, midiHz(52), 0.8f); }); break;  // takes 50's voice
                case 90:
                    both([&](qs::PolyEngine& e) {
                        e.noteOn(60, midiHz(60), 1.0f);  // retrigger,
                        e.noteOff(60);                   // released while waiting for its fade
                    });
                    break;
                case 120: both([&](qs::PolyEngine& e) { e.setPolyphony(5); }); break;
                case 140: both([&](qs::PolyEngine& e) { e.noteOn(47, midiHz(47), 1.0f); e.noteOn(57, midiHz(57), 0.6f); }); break;
                case 200: both([&](qs::PolyEngine& e) { e.allNotesOff(); }); break;
                case 230: both([&](qs::PolyEngine& e) { for (int k : {48, 55, 67}) e.noteOn(k, midiHz(k), 1.0f); }); break;
                case 280: both([&](qs::PolyEngine& e) { e.setPolyphony(1); e.noteOn(62, midiHz(62), 1.0f); }); break;
                case 300: both([&](qs::PolyEngine& e) { e.setPitch(midiHz(64)); }); break;
                case 330:
                    both([&](qs::PolyEngine& e) {
                        e.setPolyphony(8);
                        for (int k : {45, 57, 64, 76}) e.noteOn(k, midiHz(k), 1.0f);
                    });
                    break;
                case 380: p.lfoAmount = 0.6; p.depth /= 0.8; both([&](qs::PolyEngine& e) { e.setParams(p); }); break;
                case 450: both([&](qs::PolyEngine& e) { e.allNotesOff(); }); break;
            }
            const int n = blocks[b % 6];
            fused.process(l1.data(), r1.data(), n);
            serial.process(l2.data(), r2.data(), n);
            for (int k = 0; k < n; ++k) {
                worst = std::max({worst, double(std::abs(l1[k] - l2[k])), double(std::abs(r1[k] - r2[k]))});
                energy += double(l2[k]) * l2[k] + double(r2[k]) * r2[k];
            }
            samples += n;
            maxActive = std::max(maxActive, serial.activeVoices());
        }
        bool sameState = fused.activeVoices() == serial.activeVoices();
        bool exactState = true;
        for (int i = 0; i < 8; ++i) {
            const qs::Engine &a = fused.voice(i), &b = serial.voice(i);
            sameState = sameState && a.simTime() == b.simTime() && std::abs(a.norm() - b.norm()) < 1e-9 &&
                        std::abs(a.energy() - b.energy()) < 1e-9 * (1.0 + std::abs(b.energy()));
            exactState = exactState && a.norm() == b.norm() && a.energy() == b.energy();
        }
        const double rms = std::sqrt(energy / (2.0 * samples));
        std::printf("  %-36s %.2f s, up to %d voices, RMS %.3f: max |fused - per-voice| = %.3g, same voice state: %s\n",
                    c.name, samples / 48000.0, maxActive, rms, worst, sameState ? "yes" : "NO");
        CHECK(worst < 1e-6 && sameState, "%s: fused stepping differs from per-voice stepping by %.3g", c.name, worst);
        CHECK(rms > 0.02 && maxActive == 8, "%s: too quiet or too few voices for the comparison to mean anything", c.name);
        allExact = allExact && worst == 0.0 && exactState;
        worstAll = std::max(worstAll, worst);
    }
    // Two notes released while waiting for their fades, whose fades end in the same chunk
    // with the lower slot ending later: per-voice rendering numbers their releases in slot
    // order, so the next steal ("the voice releasing longest") takes slot 1. The fused
    // path must number them the same way, although slot 3 starts first.
    {
        const auto p = paramsFor(ref::kCases[0]);
        qs::PolyEngine fused, serial;
        serial.setFusedStepping(false);
        std::vector<float> l1(256), r1(256), l2(256), r2(256);
        double worst = 0;
        auto both = [&](auto&& call) { call(fused); call(serial); };
        auto run = [&](int n) {
            fused.process(l1.data(), r1.data(), n);
            serial.process(l2.data(), r2.data(), n);
            worst = std::max({worst, maxDiff(l1, l2, n), maxDiff(r1, r2, n)});
        };
        both([&](qs::PolyEngine& e) {
            e.prepare(48000.0, 256);
            e.setPolyphony(8);
            e.setParams(p);
            e.setReferenceEnergy(ref::kCases[0].eRef);
            for (int k : keys) e.noteOn(k, midiHz(k), 1.0f);  // slots 0..7 in order
        });
        run(256);
        run(256);
        both([&](qs::PolyEngine& e) { e.noteOn(keys[3], midiHz(keys[3]), 1.0f); });  // slot 3 starts its fade
        run(100);
        both([&](qs::PolyEngine& e) { e.noteOn(keys[1], midiHz(keys[1]), 1.0f); e.noteOff(keys[3]); });
        run(130);
        both([&](qs::PolyEngine& e) { e.noteOff(keys[1]); });
        run(256);  // slot 3's fade ends at sample 10 of this chunk, slot 1's at 110
        run(256);  // both deferred noteOffs (100 and 130 samples) land here: both releasing
        const double before1 = serial.voice(1).simTime(), before3 = serial.voice(3).simTime();
        both([&](qs::PolyEngine& e) { e.noteOn(90, midiHz(90), 1.0f); });  // takes the voice released first
        run(241);  // the steal's fade (240 samples) and one sample of the new note
        const bool slot1 = serial.voice(1).simTime() < before1 && serial.voice(3).simTime() > before3;
        for (int b = 0; b < 8; ++b) run(256);
        std::printf("  two deferred releases ending in one chunk, then a steal: %s taken, max diff %.3g\n",
                    slot1 ? "slot 1" : "NOT slot 1", worst);
        CHECK(slot1, "the steal did not take slot 1: the scenario does not test the release order");
        CHECK(worst < 1e-6, "fused release order differs from per-voice rendering by %.3g", worst);
        allExact = allExact && worst == 0.0;
        worstAll = std::max(worstAll, worst);
    }
    std::printf("  output and voice states bit-identical in every case: %s (largest output difference %.3g)\n",
                allExact ? "yes" : "no", worstAll);
}

// The solver passes of one sample, priced as qs/poly.h "CPU budget" prices them: a pass
// that steps g voices costs max(g, 2).
static int polyStepCost(const qs::PolyEngine& pe) {
    int cost = 0;
    for (int pass = 1; pass <= qs::kMaxSubsteps; ++pass) {
        int g = 0;
        for (int i = 0; i < pe.maxVoices(); ++i) g += pe.voiceSounding(i) && pe.voice(i).substeps() >= pass;
        if (g > 0) cost += std::max(g, 2);
    }
    return cost;
}

// A held 8-note chord C5..E7 (Probe) wants about 3 times the budget: the voices share it,
// the lowest note keeping its need, and the fused path still equals per-voice stepping
// under the same caps. Once the other notes have been released and finished, the top
// note, left alone, gets its full need back. Then mono: a note after a capped chord is a
// plain Engine again, bit for bit.
static void testPolyBudget() {
    std::printf("poly: CPU budget, held 8-note chord C5..E7 (probe)\n");
    const auto p = paramsFor(ref::kCases[0]);
    const int keys[8] = {72, 76, 79, 84, 88, 91, 96, 100};
    qs::PolyEngine fused, serial;
    serial.setFusedStepping(false);
    for (auto* e : {&fused, &serial}) {
        e->prepare(48000.0, 256);
        e->setPolyphony(8);
        e->setParams(p);
        e->setReferenceEnergy(ref::kCases[0].eRef);
        for (int k : keys) e->noteOn(k, midiHz(k), 1.0f);
    }
    std::vector<float> l1(256), r1(256), l2(256), r2(256);
    int worstCost = 0, needCost = 0, alone = 0, aloneNeed = 0;
    bool lowestKept = false;
    double worst = 0;
    for (int b = 0; b < 160; ++b) {
        if (b == 100)
            for (int i = 0; i < 7; ++i) { fused.noteOff(keys[i]); serial.noteOff(keys[i]); }
        fused.process(l1.data(), r1.data(), 256);
        serial.process(l2.data(), r2.data(), 256);
        worst = std::max({worst, maxDiff(l1, l2, 256), maxDiff(r1, r2, 256)});
        worstCost = std::max({worstCost, polyStepCost(fused), polyStepCost(serial)});
        if (b == 50) {
            int need[8];
            for (int i = 0; i < 8; ++i) need[i] = fused.voice(i).substepNeed();
            int c = 0;
            for (int pass = 1; pass <= qs::kMaxSubsteps; ++pass) {
                int g = 0;
                for (int i = 0; i < 8; ++i) g += need[i] >= pass;
                if (g > 0) c += std::max(g, 2);
            }
            needCost = c;
            lowestKept = fused.voice(0).substeps() == need[0];
            std::printf("  held: need");
            for (int i = 0; i < 8; ++i) std::printf(" %d", need[i]);
            std::printf(" (cost %d), substeps", c);
            for (int i = 0; i < 8; ++i) std::printf(" %d", fused.voice(i).substeps());
            std::printf(" (cost %d, budget %d)\n", polyStepCost(fused), qs::kPolyStepBudget);
        }
    }
    alone = fused.voice(7).substeps();
    aloneNeed = fused.voice(7).substepNeed();
    std::printf("  highest cost over the run %d; top note alone after the release: %d of %d steps; "
                "max |fused - per-voice| %.3g\n", worstCost, alone, aloneNeed, worst);
    CHECK(needCost > qs::kPolyStepBudget, "the chord fits the budget uncapped (cost %d): the test means nothing", needCost);
    CHECK(worstCost <= qs::kPolyStepBudget, "the voices' solver passes cost %d, over the budget %d", worstCost, qs::kPolyStepBudget);
    CHECK(lowestKept, "the lowest note did not keep its need");
    CHECK(fused.activeVoices() == 1 && alone == aloneNeed && alone == qs::kMaxSubsteps,
          "the note left alone did not get its steps back (%d of %d)", alone, aloneNeed);
    CHECK(worst < 1e-6, "fused stepping differs from per-voice stepping under the budget by %.3g", worst);
    // Mono over a capped chord: setPolyphony(1) while the chord holds, and a mono note at
    // once, which waits on voice 0's fade (240 samples) and starts there. From then on it
    // is a plain Engine started at that sample, uncapped.
    {
        qs::PolyEngine pe;
        qs::Engine e;
        pe.prepare(48000.0, 256);
        e.prepare(48000.0, 256);
        pe.setPolyphony(8);
        pe.setParams(p);
        pe.setReferenceEnergy(ref::kCases[0].eRef);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        for (int k : keys) pe.noteOn(k, midiHz(k), 1.0f);
        for (int b = 0; b < 20; ++b) pe.process(l1.data(), r1.data(), 256);
        const int capped0 = pe.voice(0).substeps();
        pe.setPolyphony(1);
        pe.noteOn(100, midiHz(100), 1.0f);
        const int fade = static_cast<int>(std::lround(qs::kStealSeconds * 48000.0));
        pe.process(l1.data(), r1.data(), 256);
        e.process(l2.data(), r2.data(), fade);  // idle until the fade ends
        e.noteOn(midiHz(100), 1.0f);
        e.process(l2.data() + fade, r2.data() + fade, 256 - fade);
        long mismatches = 0;
        for (int k = fade; k < 256; ++k) mismatches += (l1[k] != l2[k]) + (r1[k] != r2[k]);
        for (int b = 0; b < 40; ++b) {
            pe.process(l1.data(), r1.data(), 256);
            e.process(l2.data(), r2.data(), 256);
            for (int k = 0; k < 256; ++k) mismatches += (l1[k] != l2[k]) + (r1[k] != r2[k]);
        }
        std::printf("  mono note after a capped chord (voice 0 had %d steps): %d steps, %ld samples differ from an Engine\n",
                    capped0, pe.voice(0).substeps(), mismatches);
        CHECK(capped0 < qs::kMaxSubsteps, "voice 0 was not capped: the case means nothing");
        CHECK(mismatches == 0 && pe.voice(0).substeps() == e.substeps(), "the mono note after a capped chord differs from an Engine");
    }
}

// Nothing on the audio path allocates: notes, steals, retriggers, a release still
// waiting for its fade, polyphony changes in both directions, mono, snapshots, and a high
// chord over the CPU budget, whose voices share it.
// PolyEngine's default is the fused path, so that is the path measured here.
static void testPolyRealtime() {
    std::printf("poly: allocations across noteOn/noteOff/process/steal/snapshot/setPolyphony\n");
    auto p = paramsFor(ref::kCases[3]);
    p.lfoAmount = 0.4;
    p.lfoTarget = qs::LfoTarget::Shift;
    qs::PolyEngine pe;
    pe.prepare(48000.0, 256);
    auto* snap = new qs::Snapshot;
    std::vector<float> l(1000), r(1000);
    bool capped = false;
    gAllocs = 0;
    gArmed = true;
    pe.setParams(p);
    pe.setReferenceEnergy(ref::kCases[3].eRef);
    pe.setPolyphony(8);
    for (int b = 0; b < 160; ++b) {
        if (b < 10) pe.noteOn(40 + b, midiHz(40 + b), 0.8f);   // 10 notes: two steals
        if (b == 12) {
            pe.noteOn(44, midiHz(44), 1.0f);  // retrigger
            pe.noteOff(44);                   // released while still waiting for its fade
        }
        if (b == 20) { p.depth = 2.0; pe.setParams(p); }
        if (b == 30) pe.setPolyphony(3);
        if (b == 40) pe.allNotesOff();
        if (b == 50) pe.setPolyphony(1);
        if (b == 50) pe.noteOn(60, midiHz(60), 1.0f);          // mono, while the poly voices fade
        if (b == 70) pe.setPitch(midiHz(62));
        if (b == 90) pe.setPolyphony(8);
        if (b == 92) pe.noteOn(70, midiHz(70), 1.0f);
        if (b == 95)
            for (int k : {84, 88, 91, 96, 100, 103, 106}) pe.noteOn(k, midiHz(k), 0.8f);
        if (b == 120) pe.allNotesOff();
        pe.process(l.data(), r.data(), b % 3 == 0 ? 1000 : 256);  // 1000 > maxBlock: chunked
        pe.snapshot(*snap);
        if (b == 110)
            for (int i = 0; i < pe.maxVoices(); ++i)
                capped = capped || (pe.voiceSounding(i) && pe.voice(i).substeps() < pe.voice(i).substepNeed());
    }
    gArmed = false;
    bool finite = true;
    for (float v : l) finite = finite && std::isfinite(v);
    std::printf("  allocations: %ld, output finite: %s, voices left sounding: %d, CPU budget binding: %s\n", gAllocs.load(),
                finite ? "yes" : "NO", pe.activeVoices(), capped ? "yes" : "NO");
    CHECK(gAllocs.load() == 0, "%ld allocations on the poly audio path", gAllocs.load());
    CHECK(capped, "the high chord did not reach the CPU budget: the sharing was not exercised");
    CHECK(finite && pe.activeVoices() == 0, "poly sequence did not end silent and finite");
    delete snap;
}

// The measurement behind kMixDrive (see qs/poly.h): one voice through the curve
// against the Engine alone, and how much an 8-note chord at full gain loses to it.
static void testPolyMixLevel() {
    std::printf("poly mixing level: tanh(%.2f * sum)\n", qs::kMixDrive);
    std::vector<float> l(256), r(256);
    double worstFull = 0;
    for (double gain : {0.25, 0.5, 1.0}) {
        double lo = 1e9, hi = -1e9;
        for (const auto& c : ref::kCases) {
            for (auto mapping : {qs::Mapping::Probe, qs::Mapping::Scan}) {
                auto p = paramsFor(c);
                p.mapping = mapping;
                p.gain = gain;
                qs::Engine e;
                e.prepare(48000.0, 256);
                e.setParams(p);
                e.setReferenceEnergy(c.eRef);
                e.noteOn(220.0, 1.0f);
                double a = 0, m = 0;
                for (int b = 0; b < 24000 / 256; ++b) {
                    e.process(l.data(), r.data(), 256);
                    for (int k = 0; k < 256; ++k)
                        for (float s : {l[k], r[k]}) { a += double(s) * s; const double t = std::tanh(qs::kMixDrive * s); m += t * t; }
                }
                const double d = 100.0 * (std::sqrt(m / a) - 1.0);
                lo = std::min(lo, d);
                hi = std::max(hi, d);
            }
        }
        if (gain == 1.0) worstFull = std::max(std::abs(lo), std::abs(hi));
        std::printf("  one voice, gain %.2f: RMS %+.1f%% .. %+.1f%% against the Engine\n", gain, lo, hi);
    }
    CHECK(worstFull < 5.0, "one voice at full gain is %.1f%% away from the Engine", worstFull);
    const int keys[8] = {45, 48, 52, 57, 60, 64, 69, 72};
    for (const auto& c : ref::kCases) {
        auto p = paramsFor(c);
        p.gain = 1.0;
        PolyRef chord(8, p, c.eRef);
        for (int i = 0; i < 8; ++i) chord.e[i]->noteOn(midiHz(keys[i]), 1.0f);
        double lin = 0, out = 0, top = 0;
        long n = 0;
        for (int b = 0; b < 24000 / 256; ++b) {
            chord.process(l.data(), r.data(), 256);
            for (int k = 0; k < 256; ++k) {
                lin += qs::kMixDrive * qs::kMixDrive * (chord.ml[k] * chord.ml[k] + chord.mr[k] * chord.mr[k]);
                out += double(l[k]) * l[k] + double(r[k]) * r[k];
                top += (std::abs(l[k]) > 0.95f) + (std::abs(r[k]) > 0.95f);
                n += 2;
            }
        }
        std::printf("  8-note chord, %-8s probe, gain 1: %.1f dB below the linear sum, %.1f%% of samples above 0.95\n", c.name,
                    10.0 * std::log10(lin / out), 100.0 * top / n);
    }
}

// Cost of the poly engine, per-voice stepping (setFusedStepping(false), stage 1) against
// fused stepping (the default), as a fraction of one core for 1 s of audio (best of 3
// runs of 0.5 s; both paths timed back to back in each run). Harmonic preset; the
// chords spread the voices evenly over A2..A4 and C5..E7, so their substep counts differ.
// The upper-register rows (C5..E7, C7) want more than the CPU budget, so their substeps
// are what the budget gives them (both paths get the same). The "leak" rows run the
// absorbing kernel (leak 0.2; the harmonic packet never reaches the absorber, so only the
// cost changes).
static void testPolyTiming() {
    std::printf("poly cost: %% of one core for 1 s of audio (harmonic, 48 kHz, blocks of 256; best of 3)\n");
    std::printf("  %-5s %-12s %6s %8s %9s %9s %8s\n", "map", "notes", "voices", "substeps", "per-voice", "fused", "speedup");
    const auto p0 = paramsFor(ref::kCases[0]);
    std::vector<float> l(256), r(256);
    for (int variant = 0; variant < 3; ++variant) {
        const auto mapping = variant == 1 ? qs::Mapping::Scan : qs::Mapping::Probe;
        for (int notes = 0; notes < 5; ++notes) {
            for (int voices : {1, 4, 8}) {
                if ((notes == 2 || notes == 3) && voices == 1) continue;  // a one-note chord is the A2 or C5 row
                if (variant == 2 && notes != 1) continue;  // leak: A4 only
                if (variant == 1 && notes >= 3) continue;  // scan: its cost does not depend on the pitch
                auto p = p0;
                p.mapping = mapping;
                p.leak = variant == 2 ? 0.2 : 0.0;
                auto keyOf = [&](int i) {
                    if (notes == 0) return 45;
                    if (notes == 1) return 69;
                    if (notes == 4) return 96;
                    if (notes == 3) return 72 + static_cast<int>(std::lround(28.0 * i / (voices - 1)));
                    return 45 + static_cast<int>(std::lround(24.0 * i / (voices - 1)));
                };
                double best[2] = {1e9, 1e9};
                int subLo = 99, subHi = 0;
                for (int rep = 0; rep < 3; ++rep) {
                    for (int fusedPath = 0; fusedPath < 2; ++fusedPath) {
                        qs::PolyEngine pe;
                        pe.prepare(48000.0, 256);
                        pe.setFusedStepping(fusedPath == 1);
                        pe.setPolyphony(8);
                        pe.setParams(p);
                        pe.setReferenceEnergy(ref::kCases[0].eRef);
                        // distinct keys, so repeated pitches get voices of their own
                        for (int i = 0; i < voices; ++i) pe.noteOn(100 * i + keyOf(i), midiHz(keyOf(i)), 1.0f);
                        pe.process(l.data(), r.data(), 256);  // past the first control tick
                        const auto t0 = std::chrono::steady_clock::now();
                        for (int b = 0; b < 24000 / 256; ++b) pe.process(l.data(), r.data(), 256);
                        const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
                        best[fusedPath] = std::min(best[fusedPath], s * 48000.0 / (24000 / 256 * 256));
                        for (int i = 0; i < voices; ++i) {
                            subLo = std::min(subLo, pe.voice(i).substeps());
                            subHi = std::max(subHi, pe.voice(i).substeps());
                        }
                    }
                }
                char sub[16];
                std::snprintf(sub, sizeof sub, subLo == subHi ? "%d" : "%d..%d", subLo, subHi);
                const char* label = notes == 0 ? "A2 (110 Hz)" : notes == 1 ? "A4 (440 Hz)" : notes == 2 ? "A2..A4"
                                  : notes == 3 ? "C5..E7" : "C7 (2093 Hz)";
                std::printf("  %-5s %-12s %6d %8s %8.1f%% %8.1f%% %7.2fx\n", variant == 0 ? "probe" : variant == 1 ? "scan" : "leak",
                            label, voices, sub, 100.0 * best[0], 100.0 * best[1], best[0] / best[1]);
            }
        }
    }
}

static void testCost() {
    std::printf("cost: fraction of one core for 1 s of audio\n");
    for (const auto& c : ref::kCases) {
        for (auto mapping : {qs::Mapping::Probe, qs::Mapping::Scan}) {
            for (double note : {110.0, 440.0, 880.0}) {
                auto p = paramsFor(c);
                p.mapping = mapping;
                qs::Engine e;
                e.prepare(48000.0, 256);
                e.setParams(p);
                e.setReferenceEnergy(c.eRef);
                e.noteOn(note, 1.0f);
                const auto t0 = std::chrono::steady_clock::now();
                renderLeft(e, 1.0);
                const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
                std::printf("  %-8s %-5s %4.0f Hz  substeps %2d  %5.1f%% of a core\n", c.name,
                            mapping == qs::Mapping::Probe ? "probe" : "scan", note, e.substeps(), 100.0 * s);
            }
        }
    }
}

int main() {
    testAnalysis();
    testSolverParity();
    testConservation();
    testPitch();
    testScanBandLimit();
    testRealtimeSafety();
    testLiveChanges();
    testParametricResonance();
    testEdgeCases();
    testBoxWidth();
    testExtraPhysics();
    testVoice();
    testLiveModulation();
    testPacketGauge();
    testLeakLatch();
    testLeakPacketChange();
    testPolyMonoIdentity();
    testPolyVoices();
    testPolySteal();
    testPolyModeSwitch();
    testPolySnapshotSilent();
    testPolyFadingFreeFirst();
    testPolyFused();
    testPolyBudget();
    testPolyRealtime();
    testPolyMixLevel();
    testPolyTiming();
    testCost();
    std::printf(gFailures ? "\n%d FAILURE(S)\n" : "\nall tests passed\n", gFailures);
    return gFailures ? 1 : 0;
}
