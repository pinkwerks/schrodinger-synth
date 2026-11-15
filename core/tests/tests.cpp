// Engine tests: reference parity with python/reference_cn.py, conservation, pitch,
// band-limiting, real-time safety (no allocation) and cost.
// Run: build/core/qs_tests   (exit code 0 = all passed)
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <vector>

#include "qs/engine.h"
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
        std::printf("  lean: harmonic level spacing %.4f -> %.4f at lean 1 (expect about 1.6x)\n", a0.eRef, a1.eRef);
        CHECK(a1.eRef > 1.4 * a0.eRef && a1.eRef < 1.8 * a0.eRef, "lean did not squeeze the harmonic well by about 1.6x");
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
    testCost();
    std::printf(gFailures ? "\n%d FAILURE(S)\n" : "\nall tests passed\n", gFailures);
    return gFailures ? 1 : 0;
}
