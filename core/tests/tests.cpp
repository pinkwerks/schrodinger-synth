// Engine tests: reference parity with python/reference_cn.py, conservation, pitch,
// band-limiting, real-time safety (no allocation) and cost.
// Run: build/core/qs_tests [name]   (exit code 0 = all passed; with a name, only the tests whose
// function name contains it, e.g. "Poly")
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <new>
#include <string>
#include <vector>

#include "physics.h"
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
void* operator new(std::size_t n, std::align_val_t a) {  // over-aligned types count too
    if (gArmed.load()) ++gAllocs;
    const std::size_t al = static_cast<std::size_t>(a);
    if (void* p = std::aligned_alloc(al, (n + al - 1) / al * al)) return p;
    throw std::bad_alloc();
}
void operator delete(void* p, std::align_val_t) noexcept { std::free(p); }
void operator delete(void* p, std::size_t, std::align_val_t) noexcept { std::free(p); }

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
static constexpr double kPiTest = 3.14159265358979323846;
static double maxDiff(const std::vector<float>& a, const std::vector<float>& b, int n) {
    double d = 0;
    for (int k = 0; k < n; ++k) d = std::max(d, double(std::abs(a[k] - b[k])));
    return d;
}
static double midiHzTest(int key) { return 440.0 * std::pow(2.0, (key - 69) / 12.0); }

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

static qs::Params paramsForX(const ref::CaseX& c) {
    qs::Params p;
    p.potential = c.potential;
    p.mass = c.mass;
    p.depth = c.depth;
    p.width = c.width;
    p.boxWidth = c.boxWidth;
    p.anharmonic = c.anharmonic;
    p.barriers = c.barriers;
    p.driveStep = c.driveStep;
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

// ---- golden: settings that use none of the barrier lattice (Barriers 1), the drive
// (amount 0), the Position and Direction outputs, Follow packet, Probe width (0) or the
// idle preview are pinned bit for bit: their output (FNV-1a 64 over the raw float32
// samples), Snapshot fields and Analysis results equal kGolden. Each of those features
// is off through a branch on its own parameter, so these bits may never move. The
// constants hold for the default x86-64 -O3 build without FMA contraction, linked
// against glibc's libm: contracting to FMA, or another libm (exp, sin, cos and tanh
// round differently), changes the last bits. The test is skipped under __FMA__; read a
// mismatch on another platform against the libm first.
struct Fnv {
    std::uint64_t h = 0xcbf29ce484222325ull;
    void bytes(const void* p, size_t n) {
        const auto* b = static_cast<const unsigned char*>(p);
        for (size_t i = 0; i < n; ++i) { h ^= b[i]; h *= 0x100000001b3ull; }
    }
    void f32(float v) { bytes(&v, sizeof v); }
    void f64(double v) { bytes(&v, sizeof v); }
    void i32(int v) { bytes(&v, sizeof v); }
};

struct GoldenEntry { const char* name; std::uint64_t hash; };
static const GoldenEntry kGolden[] = {
    {"harmonic probe reim 110", 0xbe2da81e9840a431ull},
    {"harmonic probe reim 880", 0x5b00e22d3cfca23eull},
    {"harmonic probe prob 110", 0xde26769325282a35ull},
    {"harmonic probe prob 880", 0x2a51b7f6286f3e7dull},
    {"harmonic probe mono 110", 0xef7ebe8fbc6af2e5ull},
    {"harmonic probe mono 880", 0xfae91724bab8a7b1ull},
    {"harmonic scan reim 110", 0x94f553451469fd6full},
    {"harmonic scan reim 880", 0x7d4e0a5b98424c74ull},
    {"harmonic scan prob 110", 0xf772b4d26d4459edull},
    {"harmonic scan prob 880", 0xbdd66a919e8b725dull},
    {"harmonic scan mono 110", 0x22c6525650c9784dull},
    {"harmonic scan mono 880", 0xab046823d445d991ull},
    {"square probe reim 110", 0x885d97e8af3db363ull},
    {"square probe reim 880", 0xe9115c3309edb1ceull},
    {"square probe prob 110", 0xb5e7273a294dc461ull},
    {"square probe prob 880", 0x23346acd03380c61ull},
    {"square probe mono 110", 0xc275bf4df6f381ddull},
    {"square probe mono 880", 0x131b6d7b393df685ull},
    {"square scan reim 110", 0x02d8f7ff78802965ull},
    {"square scan reim 880", 0x6f467f551ace6dc4ull},
    {"square scan prob 110", 0xe2498db1158ab4edull},
    {"square scan prob 880", 0x14e76edc9ad18359ull},
    {"square scan mono 110", 0xfedcf8680fa7b21dull},
    {"square scan mono 880", 0x33a94166c6a4e5f1ull},
    {"double probe reim 110", 0x082dcba13e3907e7ull},
    {"double probe reim 880", 0x7717cdee3d526304ull},
    {"double probe prob 110", 0x66ad523c38f2b59dull},
    {"double probe prob 880", 0xa6ba617f4bbfac75ull},
    {"double probe mono 110", 0x47ec1be7a7f3fb31ull},
    {"double probe mono 880", 0x19a8d4d355fe9f01ull},
    {"double scan reim 110", 0x5ba095e4b73204c5ull},
    {"double scan reim 880", 0x258c36af725702beull},
    {"double scan prob 110", 0x6d8a3a473d1c7241ull},
    {"double scan prob 880", 0x7faacdedb4cf4489ull},
    {"double scan mono 110", 0xe811e20f4789d235ull},
    {"double scan mono 880", 0x31cebbeb5f84a4a5ull},
    {"barrier probe reim 110", 0x6c337b3895fe1e0aull},
    {"barrier probe reim 880", 0xa852b0c9155263c8ull},
    {"barrier probe prob 110", 0x87d0b6756108d2a9ull},
    {"barrier probe prob 880", 0xf577c21210dbdd05ull},
    {"barrier probe mono 110", 0xf80a60b15b23539dull},
    {"barrier probe mono 880", 0x47d7b1035b0a3c7dull},
    {"barrier scan reim 110", 0x6f5cac3658674919ull},
    {"barrier scan reim 880", 0xd552d3ea513d7d35ull},
    {"barrier scan prob 110", 0xd3db774dd44480b5ull},
    {"barrier scan prob 880", 0xe600d7c91586caa9ull},
    {"barrier scan mono 110", 0x9ae88e411f5890e9ull},
    {"barrier scan mono 880", 0x0053eb090d4b83b5ull},
    {"lfo sync depth 4/3 + tilt probe", 0xb4be6e65d15b1186ull},
    {"lfo sync depth 4/3 + tilt scan", 0x60ed2641044b873dull},
    {"packet lfos probe", 0xb16c2dd344fd69bdull},
    {"packet lfos scan", 0xdeeb8c8e92c52eb2ull},
    {"box + probe lfos probe", 0x949dd6db35eb5df7ull},
    {"box + probe lfos scan", 0xd6f21f93b9406c4cull},
    {"square leak 0.5 probe", 0xecd1d114fde2d030ull},
    {"poly chord probe", 0xfbd18e73447b06b5ull},
    {"poly chord scan", 0xd4910e36eeaae85dull},
    {"snapshot harmonic probe", 0x6084f7bc52987e88ull},
    {"snapshot harmonic scan", 0x9d98fb85fb95c74dull},
    {"snapshot square probe", 0x971fe55201b5ec83ull},
    {"snapshot square scan", 0xcac4a7c2c0b36f91ull},
    {"snapshot double probe", 0x50d6264ffff36231ull},
    {"snapshot double scan", 0xbc9323e796af9d09ull},
    {"snapshot barrier probe", 0xec2b4530c86546daull},
    {"snapshot barrier scan", 0x94ef69ebb4e17283ull},
    {"analysis harmonic", 0x9001d37d635124beull},
    {"analysis square", 0xec300089b1b98db6ull},
    {"analysis double", 0xd8557d7cc4ea8fb3ull},
    {"analysis barrier", 0x0682e088cdcb1c56ull},
};

static void goldenSnapshot(Fnv& h, const qs::Snapshot& s) {
    h.i32(s.n);
    h.f64(s.xMin); h.f64(s.xMax);
    for (int j = 0; j < s.n; ++j) { h.f32(s.re[j]); h.f32(s.im[j]); h.f32(s.prob[j]); h.f32(s.v[j]); }
    h.f64(s.vDisplayMax); h.f64(s.time); h.f64(s.norm); h.f64(s.energy);
    h.f64(s.probeX); h.f64(s.scanLo); h.f64(s.scanHi);
    h.i32(s.substeps); h.f64(s.eRef); h.i32(s.active ? 1 : 0);
}

// 0.5 s of one note, noteOff at 0.3 s; blocks cycle through `blocks`.
static std::uint64_t goldenRender(qs::Engine& e, const std::vector<int>& blocks) {
    Fnv h;
    const int total = 24000, off = 14400;
    std::vector<float> l(512), r(512);
    for (int k = 0, b = 0; k < total; ++b) {
        int m = std::min(blocks[b % blocks.size()], total - k);
        if (k < off && k + m > off) m = off - k;
        if (k == off) e.noteOff();
        e.process(l.data(), r.data(), m);
        for (int j = 0; j < m; ++j) { h.f32(l[j]); h.f32(r[j]); }
        k += m;
    }
    return h.h;
}

static std::vector<GoldenEntry> goldenCompute(std::vector<std::string>& names) {
    std::vector<GoldenEntry> out;
    auto add = [&](const std::string& name, std::uint64_t hash) {
        names.push_back(name);
        out.push_back({nullptr, hash});
    };
    const std::vector<int> b256{256}, odd{37, 256, 1, 511, 128, 64};
    const char* mapName[2] = {"probe", "scan"};
    const char* outName[3] = {"reim", "prob", "mono"};
    for (const auto& c : ref::kCases) {
        for (int m = 0; m < 2; ++m) {
            for (int o = 0; o < 3; ++o) {
                for (double note : {110.0, 880.0}) {
                    auto p = paramsFor(c);
                    p.mapping = static_cast<qs::Mapping>(m);
                    p.output = static_cast<qs::Output>(o);
                    qs::Engine e;
                    e.prepare(48000.0, 512);
                    e.setParams(p);
                    e.setReferenceEnergy(c.eRef);
                    e.noteOn(note, 1.0f);
                    add(std::string(c.name) + " " + mapName[m] + " " + outName[o] + " " + std::to_string(int(note)),
                        goldenRender(e, b256));
                }
            }
        }
    }
    // both LFOs, one synced: depth at 4/3 x the note plus a slow tilt (web/test/node_test.mjs),
    // in uneven blocks
    for (int m = 0; m < 2; ++m) {
        auto p = paramsFor(ref::kCases[0]);
        p.mapping = static_cast<qs::Mapping>(m);
        p.lfoTarget = qs::LfoTarget::Depth;
        p.lfoAmount = 0.3;
        p.lfoSync = true;
        p.lfoRatio = 4.0 / 3.0;
        p.lfo2Target = qs::LfoTarget::Tilt;
        p.lfo2Rate = 0.5;
        p.lfo2Amount = 0.4;
        qs::Engine e;
        e.prepare(48000.0, 512);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        e.noteOn(110.0, 0.8f);
        add(std::string("lfo sync depth 4/3 + tilt ") + mapName[m], goldenRender(e, odd));
    }
    // packet LFOs (re-gauging), a box-width and probe LFO, a draining leak
    for (int m = 0; m < 2; ++m) {
        auto p = paramsFor(ref::kCases[0]);
        p.mapping = static_cast<qs::Mapping>(m);
        p.lfoTarget = qs::LfoTarget::PacketPos;
        p.lfoAmount = 0.3;
        p.lfoRate = 3.0;
        p.lfo2Target = qs::LfoTarget::Momentum;
        p.lfo2Amount = 0.2;
        p.lfo2Rate = 0.7;
        qs::Engine e;
        e.prepare(48000.0, 512);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        e.noteOn(220.0, 1.0f);
        add(std::string("packet lfos ") + mapName[m], goldenRender(e, odd));
    }
    for (int m = 0; m < 2; ++m) {
        auto p = paramsFor(ref::kCases[3]);
        p.mapping = static_cast<qs::Mapping>(m);
        p.lfoTarget = qs::LfoTarget::BoxWidth;
        p.lfoAmount = 0.4;
        p.lfoRate = 2.0;
        p.lfo2Target = qs::LfoTarget::ProbePos;
        p.lfo2Amount = 0.5;
        p.lfo2Rate = 1.5;
        qs::Engine e;
        e.prepare(48000.0, 512);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[3].eRef);
        e.noteOn(220.0, 1.0f);
        add(std::string("box + probe lfos ") + mapName[m], goldenRender(e, b256));
    }
    {
        auto p = paramsFor(ref::kCases[1]);
        p.depth = 1.0;
        p.momentum = 2.0;
        p.leak = 0.5;
        qs::Engine e;
        e.prepare(48000.0, 512);
        e.setParams(p);
        e.setReferenceEnergy(qs::Engine::analyse(p).eRef);
        e.noteOn(220.0, 1.0f);
        add("square leak 0.5 probe", goldenRender(e, odd));
    }
    // a 4-note chord on the fused path (the lanes' last bits depend on the CPU's kernel;
    // testPolyStepping holds them to the fused path)
    for (int m = 0; m < 2; ++m) {
        auto p = paramsFor(ref::kCases[0]);
        p.mapping = static_cast<qs::Mapping>(m);
        qs::PolyEngine pe;
        pe.setStepping(qs::Stepping::Fused);
        pe.prepare(48000.0, 256);
        pe.setPolyphony(8);
        pe.setParams(p);
        pe.setReferenceEnergy(ref::kCases[0].eRef);
        for (int k : {45, 52, 57, 64}) pe.noteOn(k, 440.0 * std::pow(2.0, (k - 69) / 12.0), 1.0f);
        Fnv h;
        std::vector<float> l(256), r(256);
        for (int b = 0; b < 24000 / 256; ++b) {
            if (b == 56) pe.allNotesOff();
            pe.process(l.data(), r.data(), 256);
            for (int j = 0; j < 256; ++j) { h.f32(l[j]); h.f32(r[j]); }
        }
        auto* s = new qs::Snapshot;
        pe.snapshot(*s);
        goldenSnapshot(h, *s);
        delete s;
        add(std::string("poly chord ") + mapName[m], h.h);
    }
    // the Snapshot during a note (0.2 s) and after it has ended (frozen)
    for (const auto& c : ref::kCases) {
        for (int m = 0; m < 2; ++m) {
            auto p = paramsFor(c);
            p.mapping = static_cast<qs::Mapping>(m);
            qs::Engine e;
            e.prepare(48000.0, 256);
            e.setParams(p);
            e.setReferenceEnergy(c.eRef);
            e.noteOn(220.0, 1.0f);
            auto* s = new qs::Snapshot;
            std::vector<float> l(256), r(256);
            for (int k = 0; k < 9600; k += 240) e.process(l.data(), r.data(), 240);
            Fnv h;
            e.snapshot(*s);
            goldenSnapshot(h, *s);
            e.noteOff();
            for (int k = 0; k < 9600; k += 240) e.process(l.data(), r.data(), 240);
            e.snapshot(*s);
            goldenSnapshot(h, *s);
            delete s;
            add(std::string("snapshot ") + c.name + " " + mapName[m], h.h);
        }
    }
    for (const auto& c : ref::kCases) {
        const auto a = qs::Engine::analyse(paramsFor(c));
        Fnv h;
        h.i32(a.valid ? 1 : 0);
        h.f64(a.eMean); h.f64(a.eSpread); h.f64(a.eRef); h.f64(a.eClassical);
        h.i32(a.levels);
        for (int k = 0; k < a.levels; ++k) { h.f64(a.energy[k]); h.f64(a.population[k]); }
        add(std::string("analysis ") + c.name, h.h);
    }
    return out;
}

static void testGolden() {
    std::printf("golden: settings without the lattice, drive, stereo outputs, follow, window or preview, bit for bit\n");
#ifdef __FMA__
    std::printf("  skipped: this build contracts to FMA, so the last bits differ by design\n");
    return;
#else
    std::vector<std::string> names;
    const auto got = goldenCompute(names);
    const size_t want = sizeof(kGolden) / sizeof(kGolden[0]);
    if (want == 0) {
        std::printf("  no constants yet; paste these into kGolden:\n");
        for (size_t i = 0; i < got.size(); ++i)
            std::printf("    {\"%s\", 0x%016llxull},\n", names[i].c_str(), static_cast<unsigned long long>(got[i].hash));
        CHECK(false, "kGolden is empty");
        return;
    }
    int bad = 0;
    for (size_t i = 0; i < got.size() && i < want; ++i) {
        if (names[i] != kGolden[i].name || got[i].hash != kGolden[i].hash) {
            ++bad;
            std::printf("  differs: %s (0x%016llx, want 0x%016llx for %s)\n", names[i].c_str(),
                        static_cast<unsigned long long>(got[i].hash), static_cast<unsigned long long>(kGolden[i].hash),
                        kGolden[i].name);
        }
    }
    std::printf("  %zu scenarios, %d differ\n", got.size(), bad);
    CHECK(got.size() == want && bad == 0, "%d of %zu golden scenarios differ (%zu expected)", bad, got.size(), want);
#endif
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

// The barrier lattice and the drive's level pair against reference_cn.py (kExtraCases):
// analysis (the lattice's eRef by the band rule), the pair and its dipole, and the
// Crank-Nicolson state in the lattice and the anharmonic well.
static void testExtraCases() {
    std::printf("lattice and drive pair vs reference_cn.py (kExtraCases)\n");
    for (const auto& c : ref::kExtraCases) {
        const auto p = paramsForX(c);
        const auto a = qs::Engine::analyse(p);
        std::printf("  %-8s eRef %.6f (ref %.6f)  eMean %.6f  eSpread %.6f  drive %.6f -> %.6f (ref %.6f -> %.6f), dipole %.6f (ref %.6f)\n",
                    c.name, a.eRef, c.eRef, a.eMean, a.eSpread, a.driveFrom, a.driveTo, c.driveFrom, c.driveTo, a.driveDipole,
                    c.driveDipole);
        CHECK(relErr(a.eMean, c.eMean) < 1e-9, "%s eMean %.12g vs %.12g", c.name, a.eMean, c.eMean);
        CHECK(relErr(a.eSpread, c.eSpread) < 1e-9, "%s eSpread %.12g vs %.12g", c.name, a.eSpread, c.eSpread);
        CHECK(relErr(a.eClassical, c.eClassical) < 1e-9, "%s eClassical", c.name);
        CHECK(relErr(a.eRef, c.eRef) < 1e-6, "%s eRef %.12g vs %.12g", c.name, a.eRef, c.eRef);
        CHECK(relErr(a.driveFrom, c.driveFrom) < 1e-9 && relErr(a.driveTo, c.driveTo) < 1e-9, "%s drive pair %.12g -> %.12g vs %.12g -> %.12g",
              c.name, a.driveFrom, a.driveTo, c.driveFrom, c.driveTo);
        CHECK(relErr(a.driveDipole, c.driveDipole) < 1e-6, "%s dipole %.12g vs %.12g", c.name, a.driveDipole, c.driveDipole);
        qs::Engine e;
        e.prepare(48000.0, 512);
        e.setParams(p);
        e.setReferenceEnergy(c.eRef);
        e.noteOn(220.0, 1.0f);
        CHECK(relErr(e.dt(), c.dt) < 1e-12, "%s dt %.17g vs %.17g", c.name, e.dt(), c.dt);
        for (int s = 0; s < c.steps; ++s) e.stepOnce();
        const qs::cplx* q = e.psi();
        double worst = 0.0;
        for (int k = 0; k < 7; ++k) worst = std::max(worst, std::abs(q[ref::kProbeIdx[k]] - qs::cplx(c.qr[k], c.qi[k])));
        std::printf("  %-8s max |q - q_ref| after %d steps = %.3g\n", c.name, c.steps, worst);
        CHECK(worst < 1e-9, "%s state differs by %.3g", c.name, worst);
    }
}

// ---- barrier lattice
// H of the engine's grid for p (static potential), as diagonal + constant off-diagonal.
struct GridH {
    std::vector<double> diag;
    double off = 0;
};
static GridH gridH(const qs::Params& p, int n = 512) {
    GridH h;
    const double dx = qs::gridExtent(p) / n, inv = 1.0 / (p.mass * dx * dx);
    h.diag.resize(n);
    for (int j = 0; j < n; ++j) h.diag[j] = inv + qs::potentialAt(p, (j - n / 2) * dx, p.depth, p.width, 1.0);
    h.off = -0.5 * inv;
    return h;
}
// Sturm count: eigenvalues of H below E (negative pivots of LDL^T of H - E).
static int levelsBelow(const GridH& h, double e) {
    int count = 0;
    double d = 1.0;
    for (size_t j = 0; j < h.diag.size(); ++j) {
        d = (h.diag[j] - e) - (j > 0 ? h.off * h.off / d : 0.0);
        if (d == 0.0) d = -1e-300;
        count += d < 0.0;
    }
    return count;
}
// The k-th eigenvalue (from 0), by bisection on the count, inside [lo, hi].
static double levelAt(const GridH& h, int k, double lo, double hi) {
    for (int it = 0; it < 80; ++it) {
        const double mid = 0.5 * (lo + hi);
        (levelsBelow(h, mid) > k ? hi : lo) = mid;
    }
    return 0.5 * (lo + hi);
}
// Kronig-Penney: allowed bands of a periodic array of square barriers V0 (width w, period a)
// below emax, where |cos k1 l cosh kw + (kappa^2 - k1^2) / (2 k1 kappa) sin k1 l sinh kw| <= 1.
static std::vector<std::pair<double, double>> kpBands(double a, double w, double v0, double emax) {
    const double l = a - w;
    auto rhs = [&](double e) {
        const double k1 = std::sqrt(2.0 * e), kap = std::sqrt(2.0 * (v0 - e));
        return std::cos(k1 * l) * std::cosh(kap * w) + (kap * kap - k1 * k1) / (2.0 * k1 * kap) * std::sin(k1 * l) * std::sinh(kap * w);
    };
    auto allowed = [&](double e) { return std::abs(rhs(e)) <= 1.0; };
    std::vector<std::pair<double, double>> bands;
    const int steps = 40000;
    double start = -1.0;
    bool prev = allowed(1e-6);
    if (prev) start = 1e-6;
    for (int i = 1; i <= steps; ++i) {
        const double e1 = 1e-6 + (emax - 1e-6) * i / steps, e0 = 1e-6 + (emax - 1e-6) * (i - 1) / steps;
        const bool now = allowed(e1);
        if (now != prev) {
            double lo = e0, hi = e1;
            for (int it = 0; it < 60; ++it) {
                const double mid = 0.5 * (lo + hi);
                (allowed(mid) == prev ? lo : hi) = mid;
            }
            const double edge = 0.5 * (lo + hi);
            if (now) start = edge;
            else bands.push_back({start, edge});
        }
        prev = now;
    }
    if (prev) bands.push_back({start, emax});
    return bands;
}

// N barriers make N + 1 equal wells: between the gaps of the matching infinite crystal
// (Kronig-Penney) the lattice has exactly N + 1 levels, and each band's levels centre on the
// crystal's band. Deeper barriers tunnel less, so the bands narrow.
static void testLatticeBands() {
    std::printf("barrier lattice: levels per Kronig-Penney band, band centres, narrowing with depth\n");
    struct L { int n; double depth, w, b; };
    for (const L& c : {L{5, 10.0, 0.5, 30.0}, L{4, 8.0, 0.8, 30.0}, L{8, 12.0, 0.4, 30.0}, L{3, 10.0, 0.5, 20.0}}) {
        qs::Params p;
        p.potential = qs::Potential::BarrierBox;
        p.barriers = c.n;
        p.depth = c.depth;
        p.width = c.w;
        p.boxWidth = c.b;
        const GridH h = gridH(p);
        const double a = (c.b + c.w) / (c.n + 1);
        const auto bands = kpBands(a, c.w, c.depth, 0.6 * c.depth);
        std::vector<double> mids{0.0};
        for (size_t i = 1; i < bands.size(); ++i) mids.push_back(0.5 * (bands[i - 1].second + bands[i].first));
        bool counts = bands.size() >= 3;
        double worstCentre = 0.0;
        std::printf("  N %d, depth %.0f, width %.1f, box %.0f: levels per band", c.n, c.depth, c.w, c.b);
        for (size_t i = 0; i + 1 < bands.size(); ++i) {
            const int below = levelsBelow(h, mids[i]), upto = levelsBelow(h, mids[i + 1]);
            std::printf(" %d", upto - below);
            counts = counts && upto - below == c.n + 1;
            if (i < 3 && upto - below == c.n + 1) {
                double sum = 0.0;
                for (int k = below; k < upto; ++k) sum += levelAt(h, k, mids[i], mids[i + 1]);
                const double centre = 0.5 * (bands[i].first + bands[i].second);
                const double gap = bands[i + 1].first - bands[i].second;
                worstCentre = std::max(worstCentre, std::abs(sum / (c.n + 1) - centre) / gap);
            }
        }
        std::printf(" (want %d each); band centroid off the crystal's by at most %.3f of the next gap\n", c.n + 1, worstCentre);
        CHECK(counts, "N %d depth %.0f: a band region does not hold N + 1 levels", c.n, c.depth);
        CHECK(worstCentre < 0.1, "N %d depth %.0f: a band's levels sit %.3f gaps off the crystal's band", c.n, c.depth, worstCentre);
    }
    // A band's N + 1 levels: N - 1 from the bulk of the crystal, whose spread is the tunnelling
    // band width, and a near-degenerate pair from the two end wells (a hard wall confines more
    // than a barrier), just above them. The bulk narrows fast with depth, the whole cluster less.
    double bulk[2], whole[2];
    for (int k = 0; k < 2; ++k) {
        qs::Params p;
        p.potential = qs::Potential::BarrierBox;
        p.barriers = 5;
        p.depth = k == 0 ? 8.0 : 16.0;
        p.width = 0.5;
        const GridH h = gridH(p);
        const auto bands = kpBands(30.5 / 6, 0.5, p.depth, 0.6 * p.depth);
        const double lo = 0.5 * (bands[0].second + bands[1].first), hi = 0.5 * (bands[1].second + bands[2].first);
        const int first = levelsBelow(h, lo);
        bulk[k] = levelAt(h, first + 3, lo, hi) - levelAt(h, first, lo, hi);
        whole[k] = levelAt(h, first + 5, lo, hi) - levelAt(h, first, lo, hi);
    }
    std::printf("  second band of 5 barriers, depth 8 -> 16: bulk levels' spread %.4f -> %.4f (x %.2f), all 6 levels "
                "%.4f -> %.4f (x %.2f)\n", bulk[0], bulk[1], bulk[1] / bulk[0], whole[0], whole[1], whole[1] / whole[0]);
    CHECK(bulk[1] < 0.5 * bulk[0], "deeper barriers did not narrow the band (%.4f -> %.4f)", bulk[0], bulk[1]);
    CHECK(whole[1] < whole[0], "deeper barriers did not tighten the cluster (%.4f -> %.4f)", whole[0], whole[1]);
}

// The barrier count moves live on a held note, like Depth: the potential is rebuilt with the
// new lattice, the state stays unitary, and nothing allocates.
static void testLatticeLive() {
    std::printf("barrier lattice: Barriers 1 -> 5 on a held note\n");
    auto p = paramsFor(ref::kCases[3]);
    qs::Engine e;
    e.prepare(48000.0, 256);
    e.setParams(p);
    e.setReferenceEnergy(ref::kCases[3].eRef);
    e.noteOn(220.0, 1.0f);
    auto* snap = new qs::Snapshot;
    std::vector<float> l(256), r(256);
    gAllocs = 0;
    gArmed = true;
    for (int b = 0; b < 20; ++b) e.process(l.data(), r.data(), 256);
    p.barriers = 5;
    e.setParams(p);
    for (int b = 0; b < 20; ++b) e.process(l.data(), r.data(), 256);
    e.snapshot(*snap);
    gArmed = false;
    const long allocs = gAllocs.load();
    const double a = (p.boxWidth + p.width) / 6.0;
    int bumps = 0;
    double between = 0.0;
    for (int k = 0; k < 5; ++k) {
        auto vAt = [&](double x) {
            const int j = static_cast<int>(std::lround((x - snap->xMin) / ((snap->xMax - snap->xMin) / (snap->n - 1))));
            return double(snap->v[j]);
        };
        bumps += vAt((k - 2) * a) > 0.9 * p.depth;
        between = std::max(between, vAt((k - 1.5) * a));
    }
    const double e0 = e.energy();
    for (int s = 0; s < 20000; ++s) e.stepOnce();
    std::printf("  snapshot V: %d of 5 barriers above 0.9 depth, largest V between them %.3g; after 20000 more steps "
                "norm-1 = %.2e, energy drift %.2e; %ld allocations\n", bumps, between, e.norm() - 1.0, relErr(e.energy(), e0), allocs);
    CHECK(bumps == 5 && between < 0.1 * p.depth, "the snapshot does not show the 5-barrier lattice");
    CHECK(std::abs(e.norm() - 1.0) < 1e-9 && relErr(e.energy(), e0) < 1e-9, "the lattice is not unitary on a held note");
    CHECK(allocs == 0, "%ld allocations changing the barrier count", allocs);
    delete snap;
}

// ---- level-to-level drive (Rabi)
static qs::Params rabiPreset() {
    qs::Params p;
    p.potential = qs::Potential::Harmonic;
    p.anharmonic = 0.02;
    p.packetPos = 0.0;
    p.momentum = 0.0;
    p.packetWidth = 0.707;
    p.probePos = 1.0;
    p.driveAmount = 0.05;
    p.driveStep = 1;
    p.attack = 0.002;
    p.decay = 0.1;
    p.sustain = 1.0;
    p.release = 0.1;
    p.gain = 0.5;
    return p;
}

struct RabiRun { double firstMax = 0, swing = 0, omega = 0; };
// A3, the drive on: <H0> per 32 samples over `seconds`; the first maximum's sim time and
// the swing (max - min) over the first two cycles of the expected Rabi period.
static RabiRun rabiRun(const qs::Params& p, const qs::Analysis& a, double toShift, double seconds) {
    qs::Engine e;
    e.prepare(48000.0, 256);
    e.setParams(p);
    e.setReferenceEnergy(a.eRef);
    e.setDrive(a.driveFrom, a.driveTo + toShift, a.driveDipole);
    e.noteOn(220.0, 1.0f);
    std::vector<float> l(32), r(32);
    RabiRun out;
    double lo = 1e300, hi = -1e300, best = -1e300;
    bool rising = true;
    const int blocks = static_cast<int>(seconds * 48000 / 32);
    for (int b = 0; b < blocks; ++b) {
        e.process(l.data(), r.data(), 32);
        const double en = e.energy();
        lo = std::min(lo, en);
        hi = std::max(hi, en);
        if (rising && en > best) { best = en; out.firstMax = e.simTime(); }
        else if (rising && en < best - 0.25 * (best - lo) && best - lo > 1e-3) rising = false;
    }
    out.swing = hi - lo;
    return out;
}

static void testRabi() {
    std::printf("drive: Rabi oscillation between two levels (anharmonic well, A3)\n");
    auto p = rabiPreset();
    const auto a = qs::Engine::analyse(p);
    const double gap = a.driveTo - a.driveFrom;
    double mainPop = 0.0;
    for (int k = 0; k < a.levels; ++k) if (a.energy[k] == a.driveFrom) mainPop = a.population[k];
    const double omega = 0.05 * 0.25 * a.eRef;
    const auto r1 = rabiRun(p, a, 0.0, 0.5);
    std::printf("  pair %.4f -> %.4f (gap %.4f, dipole %.4f), main population %.4f; first <H> maximum at t = %.1f "
                "(pi / Omega = %.1f), swing %.4f = %.3f x gap x P(main)\n", a.driveFrom, a.driveTo, gap, a.driveDipole, mainPop,
                r1.firstMax, kPiTest / omega, r1.swing, r1.swing / (gap * mainPop));
    CHECK(std::abs(r1.firstMax * omega / kPiTest - 1.0) < 0.05, "first maximum at %.1f, not pi / Omega = %.1f", r1.firstMax, kPiTest / omega);
    CHECK(std::abs(r1.swing / (gap * mainPop) - 1.0) < 0.10, "swing %.4f, not the gap x P(main) %.4f", r1.swing, gap * mainPop);
    // Omega is linear in the amount until the field reaches the cap (Tilt's field at full
    // amount, eMean / half grid): on this preset, from amount 0.06 on
    const double cap = std::max(a.eMean, 1e-3) / (0.5 * 511 * 40.0 / 512);
    auto p2 = p;
    p2.driveAmount = 0.025;
    const auto r2 = rabiRun(p2, a, 0.0, 1.0);
    std::printf("  amount 0.025: first maximum at t = %.1f (%.3f x amount 0.05's)\n", r2.firstMax, r2.firstMax / r1.firstMax);
    CHECK(std::abs(r2.firstMax / r1.firstMax - 2.0) < 0.1, "halving the amount did not double the Rabi period");
    p2.driveAmount = 0.10;
    const auto r4 = rabiRun(p2, a, 0.0, 0.3);
    const double capped = kPiTest / (cap * a.driveDipole);
    std::printf("  amount 0.10: the field is capped at %.4f; first maximum at t = %.1f (pi / (cap x dipole) = %.1f)\n", cap,
                r4.firstMax, capped);
    CHECK(std::abs(r4.firstMax / capped - 1.0) < 0.05, "amount 0.10 did not run at the capped field");
    // detuned below the gap (above it, 3 Omega lands on the 1 -> 2 gap of this ladder, 1.10):
    // the two-level swing is Omega^2 / (Omega^2 + delta^2) = 0.1 of the gap
    const auto r3 = rabiRun(p, a, -3.0 * omega, 0.5);
    std::printf("  detuned by -3 Omega: swing %.4f = %.3f x gap (two-level theory 0.100)\n", r3.swing, r3.swing / gap);
    CHECK(r3.swing < 0.2 * gap, "a detuned drive still swings %.3f of the gap", r3.swing / gap);
    // where the cap binds, per preset: amount = cap x dipole / (0.25 eRef)
    std::printf("  amount where the field cap binds:");
    auto capAmount = [](const qs::Params& q) {
        const auto an = qs::Engine::analyse(q);
        const double c = std::max(an.eMean, 1e-3) / (0.5 * 511 * qs::gridExtent(q) / 512);
        return an.driveDipole > 0 ? c * an.driveDipole / (0.25 * an.eRef) : 0.0;
    };
    for (const auto& c : ref::kCases) std::printf(" %s %.3f,", c.name, capAmount(paramsFor(c)));
    for (const auto& c : ref::kExtraCases) std::printf(" %s %.3f,", c.name, capAmount(paramsForX(c)));
    std::printf(" Rabi preset %.3f\n", capAmount(p));
    {
        auto q = p;
        q.driveStep = 2;
        const auto a2 = qs::Engine::analyse(q);
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(q);
        e.setReferenceEnergy(a2.eRef);
        e.setDrive(a2.driveFrom, a2.driveTo, a2.driveDipole);
        e.noteOn(220.0, 1.0f);
        const double e0 = e.energy();
        std::vector<float> l(256), r(256);
        double worst = 0.0;
        for (int b = 0; b < 48000 / 256 / 2; ++b) {
            e.process(l.data(), r.data(), 256);
            worst = std::max(worst, std::abs(e.energy() - e0));
        }
        std::printf("  step +2 on the symmetric well: dipole %.2e, energy drift %.2e\n", a2.driveDipole, worst);
        CHECK(worst < 1e-6, "a parity-forbidden step moved the energy by %.3g", worst);
    }
    // Analysis::driveValid is the engine's own test: a small dipole (a weak Field breaks the
    // parity that forbids step 2) is valid exactly when a note latches the pair.
    for (double field : {3e-4, 1e-3, 1e-2}) {
        auto q = p;
        q.driveStep = 2;
        q.driveAmount = 0.2;
        q.field = field;
        const auto aq = qs::Engine::analyse(q);
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(q);
        e.setReferenceEnergy(aq.eRef);
        e.setDrive(aq.driveFrom, aq.driveTo, aq.driveDipole);
        e.noteOn(220.0, 1.0f);
        std::vector<float> l(256), r(256);
        e.process(l.data(), r.data(), 256);
        auto* sn = new qs::Snapshot;
        e.snapshot(*sn);
        const bool latched = sn->driveGap > 0.0;
        delete sn;
        std::printf("  step 2 with Field %.0e: dipole %.3e, driveValid %d, the note drives: %d\n", field, aq.driveDipole,
                    aq.driveValid ? 1 : 0, latched ? 1 : 0);
        CHECK(aq.driveValid == latched, "driveValid (%d) disagrees with the engine's latch (%d)", aq.driveValid ? 1 : 0, latched ? 1 : 0);
    }
    // The drive is a kick between solver steps, so it never refactorises the solver: a held
    // note at C7, and at step 3 from A4 (field updates every 2 samples), rebuilds nothing.
    for (const auto& [hz, step] : {std::pair<double, int>{2093.0, 1}, {440.0, 3}}) {
        auto q = p;
        q.driveStep = step;
        q.driveAmount = 0.05;
        const auto aq = qs::Engine::analyse(q);
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(q);
        e.setReferenceEnergy(aq.eRef);
        e.setDrive(aq.driveFrom, aq.driveTo, aq.driveDipole);
        e.noteOn(hz, 1.0f);
        std::vector<float> l(256), r(256);
        e.process(l.data(), r.data(), 256);
        const auto before = e.coefficientRebuilds();
        const double e0 = e.energy();
        double moved = 0.0;
        for (int b = 0; b < 48000 / 256; ++b) {
            e.process(l.data(), r.data(), 256);
            moved = std::max(moved, std::abs(e.energy() - e0));
        }
        const auto rebuilt = e.coefficientRebuilds() - before;
        std::printf("  drive at %.0f Hz, step %d: %llu coefficient rebuilds in 1 s, <H0> moved up to %.3f\n", hz, step,
                    static_cast<unsigned long long>(rebuilt), moved);
        CHECK(rebuilt == 0, "the drive rebuilt the coefficients %llu times", static_cast<unsigned long long>(rebuilt));
        CHECK(moved > 0.05, "the drive at %.0f Hz, step %d, does nothing (%.3g)", hz, step, moved);
    }
    {   // latching, as setReferenceEnergy
        qs::Engine e;
        e.prepare(48000.0, 256);
        auto* s = new qs::Snapshot;
        std::vector<float> l(64), r(64);
        e.setParams(p);
        e.setReferenceEnergy(a.eRef);
        e.setDrive(a.driveFrom, a.driveTo, a.driveDipole);
        e.noteOn(220.0, 1.0f);
        e.setDrive(a.driveFrom, a.driveTo + 0.5, a.driveDipole);
        e.process(l.data(), r.data(), 64);
        e.snapshot(*s);
        const double held = s->driveGap;
        e.noteOff();
        e.setDrive(0.0, 0.0, 0.0);
        e.noteOn(220.0, 1.0f);
        e.process(l.data(), r.data(), 64);
        e.snapshot(*s);
        const double unknown = s->driveGap;
        e.setDrive(a.driveFrom, a.driveTo, a.driveDipole);
        e.setDrive(a.driveFrom, a.driveTo + 0.5, a.driveDipole);
        e.process(l.data(), r.data(), 64);
        e.snapshot(*s);
        const double adopted = s->driveGap;
        std::printf("  latch: held note keeps gap %.4f; a note started without a pair: %.4f, adopts the first: %.4f\n", held,
                    unknown, adopted);
        CHECK(held == gap && unknown == 0.0 && adopted == gap, "the drive pair does not latch like the reference energy");
        qs::PolyEngine pe(2);
        pe.prepare(48000.0, 256);
        pe.setPolyphony(2);
        pe.setParams(p);
        pe.setReferenceEnergy(a.eRef);
        pe.setDrive(a.driveFrom, a.driveTo, a.driveDipole);
        pe.noteOn(57, 220.0, 1.0f);
        pe.noteOn(64, midiHzTest(64), 1.0f);
        pe.process(l.data(), r.data(), 64);
        double g0, g1;
        pe.voice(0).snapshot(*s);
        g0 = s->driveGap;
        pe.voice(1).snapshot(*s);
        g1 = s->driveGap;
        std::printf("  PolyEngine: both voices drive the gap (%.4f, %.4f)\n", g0, g1);
        CHECK(g0 == gap && g1 == gap, "PolyEngine did not forward setDrive to every voice");
        delete s;
    }
}

// ---- stereo outputs, follow, window, preview
// Both channels of `seconds` of one held note, in blocks of `block`; `each` is called after
// every block with the engine and the sample count so far.
struct Stereo { std::vector<float> l, r; };
template <class F>
static Stereo renderStereo(qs::Engine& e, double seconds, int block, F&& each) {
    Stereo out;
    const size_t total = static_cast<size_t>(seconds * 48000);
    out.l.resize(total);
    out.r.resize(total);
    for (size_t k = 0; k < total; k += block) {
        const int m = static_cast<int>(std::min<size_t>(block, total - k));
        e.process(out.l.data() + k, out.r.data() + k, m);
        each(e, k + m);
    }
    return out;
}
static double energyOf(const std::vector<float>& a, size_t from, size_t to) {
    double s = 0.0;
    for (size_t k = from; k < std::min(to, a.size()); ++k) s += double(a[k]) * a[k];
    return s;
}
static double leftWellShare(const qs::Engine& e) {
    const qs::cplx* q = e.psi();
    const double* x = e.x();
    double left = 0, all = 0;
    for (int j = 0; j < e.gridSize(); ++j) { all += std::norm(q[j]); if (x[j] < 0) left += std::norm(q[j]); }
    return left / all;
}
static double meanXOf(const qs::Engine& e) {
    const qs::cplx* q = e.psi();
    const double* x = e.x();
    double m = 0, w = 0;
    for (int j = 0; j < e.gridSize(); ++j) { m += std::norm(q[j]) * x[j]; w += std::norm(q[j]); }
    return m / w;
}
static qs::Params boxPreset(double depth) {  // the barrier box case, its barrier lowered
    auto p = paramsFor(ref::kCases[3]);
    p.depth = depth;
    return p;
}
static void startNote(qs::Engine& e, const qs::Params& p, double hz) {
    const auto a = qs::Engine::analyse(p);
    e.prepare(48000.0, 256);
    e.setParams(p);
    e.setReferenceEnergy(a.eRef);
    e.setDrive(a.driveFrom, a.driveTo, a.driveDipole);
    e.noteOn(hz, 1.0f);
}

// Position: the ears hear where the probability is. Probe on a tunnelling double well with
// an ear on each minimum: the level difference between the ears follows the difference
// between the wells' probabilities. Scan: the band is panned left to right, so a packet
// crossing the box moves from the left ear to the right.
static void testPosition() {
    std::printf("Position output: the ears follow the probability\n");
    {
        auto p = paramsFor(ref::kCases[2]);  // Tunnel pan
        p.packetPos = -2.0;
        p.packetWidth = 0.5;
        p.output = qs::Output::Position;
        p.probePos = 2.0;
        p.probeWidth = 1.0;
        qs::Engine e;
        startNote(e, p, 220.0);
        std::vector<double> share;
        const int frame = 960;  // 20 ms
        const auto out = renderStereo(e, 0.8, frame, [&](qs::Engine& en, size_t) { share.push_back(leftWellShare(en)); });
        std::vector<double> a, b;
        for (size_t f = 0; f < share.size(); ++f) {
            a.push_back(energyOf(out.l, f * frame, (f + 1) * frame) - energyOf(out.r, f * frame, (f + 1) * frame));
            b.push_back(2.0 * share[f] - 1.0);
        }
        double ma = 0, mb = 0;
        for (size_t f = 0; f < a.size(); ++f) { ma += a[f]; mb += b[f]; }
        ma /= a.size(); mb /= b.size();
        double sab = 0, saa = 0, sbb = 0, lo = 1, hi = -1;
        for (size_t f = 0; f < a.size(); ++f) {
            sab += (a[f] - ma) * (b[f] - mb); saa += (a[f] - ma) * (a[f] - ma); sbb += (b[f] - mb) * (b[f] - mb);
            lo = std::min(lo, b[f]); hi = std::max(hi, b[f]);
        }
        const double corr = sab / std::sqrt(saa * sbb);
        const double first = energyOf(out.l, 0, 1440) / energyOf(out.r, 0, 1440);
        std::printf("  probe, tunnel pan (double well, ears at -+2, width 1): P_left - P_right swings %.2f .. %.2f; its "
                    "correlation with L^2 - R^2 per 20 ms %.3f; first 30 ms L/R energy %.1f\n", lo, hi, corr, first);
        CHECK(hi - lo > 1.5 && corr > 0.9, "the ears do not follow the tunnelling (correlation %.3f)", corr);
        CHECK(first > 3.0, "the packet starting in the left well is not on the left (L/R %.2f)", first);
    }
    {
        auto p = boxPreset(0.1);
        p.mapping = qs::Mapping::Scan;
        p.output = qs::Output::Position;
        qs::Engine e;
        startNote(e, p, 220.0);
        double xBefore = 0, xAfter = 0;
        const auto out = renderStereo(e, 2.2, 256, [&](qs::Engine& en, size_t k) {
            if (k == 256 * 47) xBefore = meanXOf(en);
            if (k == 256 * 356) xAfter = meanXOf(en);
        });
        const double before = energyOf(out.l, 4800, 19200) / energyOf(out.r, 4800, 19200);
        const double after = energyOf(out.r, 76800, 105600) / energyOf(out.l, 76800, 105600);
        std::printf("  scan, barrier box at depth 0.1: packet at <x> %.1f: L/R energy %.1f; at <x> %.1f: R/L %.1f\n", xBefore,
                    before, xAfter, after);
        CHECK(before > 2.0 && after > 2.0, "the scanned packet does not move from the left ear to the right");
    }
}

// Direction: a packet heading for the wall is in one ear, its reflection in the other.
// Probe at a 4 Hz note, so that one crossing of the box (30 sim units at speed 2) lasts
// 250 ms and the passes at the probe (x = 5) are apart: in at t = 6.5, back at 16.5.
static void testDirection() {
    std::printf("Direction output: right-moving part right, left-moving part left\n");
    for (double width : {0.0, 1.0}) {  // the point read, and a window (its sums of q and of q's difference)
        auto p = boxPreset(0.1);
        p.output = qs::Output::Direction;
        p.probePos = 5.0;
        p.probeWidth = width;
        qs::Engine e;
        startNote(e, p, 4.0);
        std::vector<double> simT;
        const auto out = renderStereo(e, 0.25, 64, [&](qs::Engine& en, size_t) { simT.push_back(en.simTime()); });
        double inL = 0, inR = 0, backL = 0, backR = 0;
        for (size_t b = 0; b < simT.size(); ++b) {
            const double l = energyOf(out.l, 64 * b, 64 * b + 64), r = energyOf(out.r, 64 * b, 64 * b + 64);
            if (simT[b] < 10.0) { inL += l; inR += r; }
            else if (simT[b] < 22.0) { backL += l; backR += r; }
        }
        std::printf("  probe at x = 5, width %.0f: incoming pass R/L energy %.1f, reflected pass L/R %.1f\n", width, inR / inL,
                    backL / backR);
        CHECK(inR > 20.0 * inL && backL > 10.0 * backR, "Probe Direction (width %.0f) does not split the passes (%.1f, %.1f)", width,
              inR / inL, backL / backR);
    }
    {
        auto p = boxPreset(0.1);
        p.mapping = qs::Mapping::Scan;
        p.output = qs::Output::Direction;
        p.packetWidth = 2.5;
        qs::Engine e;
        startNote(e, p, 220.0);
        std::vector<double> simT;
        const auto out = renderStereo(e, 5.5, 256, [&](qs::Engine& en, size_t) { simT.push_back(en.simTime()); });
        double inL = 0, inR = 0, backL = 0, backR = 0;
        for (size_t b = 0; b < simT.size(); ++b) {
            const double l = energyOf(out.l, 256 * b, 256 * b + 256), r = energyOf(out.r, 256 * b, 256 * b + 256);
            if (simT[b] > 0.3 && simT[b] < 5.0) { inL += l; inR += r; }
            else if (simT[b] > 15.0 && simT[b] < 20.0) { backL += l; backR += r; }
        }
        std::printf("  scan (packet width 2.5): before the wall R/L energy %.1f, after the reflection L/R %.1f\n", inR / inL,
                    backL / backR);
        CHECK(inR > 5.0 * inL && backL > 5.0 * backR, "Scan Direction does not split by direction (%.1f, %.1f)", inR / inL, backL / backR);
    }
    {   // Probe through a turning point (V = E at x = 3.16 on the harmonic well): the split's
        // wavenumber is floored there, so L + R stays below Mono's level instead of swelling
        auto p = paramsFor(ref::kCases[0]);
        p.packetPos = 3.0;
        p.gain = 0.05;
        double worst = -1e9, worstAt = 0;
        for (double x = 2.0; x <= 4.0 + 1e-9; x += (x >= 3.0 && x < 3.3) ? 0.01 : 0.1) {
            double lv[2];
            for (int k = 0; k < 2; ++k) {
                p.probePos = x;
                p.output = k == 0 ? qs::Output::Mono : qs::Output::Direction;
                qs::Engine e;
                startNote(e, p, 220.0);
                const auto out = renderStereo(e, 0.3, 256, [](qs::Engine&, size_t) {});
                lv[k] = energyOf(out.l, 4800, out.l.size()) + energyOf(out.r, 4800, out.r.size());
            }
            const double db = 10 * std::log10(lv[1] / lv[0]);
            if (db > worst) { worst = db; worstAt = x; }
        }
        std::printf("  probe swept 2..4 through the turning point (harmonic, E = V at 3.16): L + R at most %+.1f dB against "
                    "Mono (at %.2f)\n", worst, worstAt);
        CHECK(worst < 1.0, "Direction swells %.1f dB over Mono at probe %.2f", worst, worstAt);
    }
}

// Idle landscape, every control: after a note has finished, change one control that shapes
// the landscape, grid or starting packet with no note held. The next snapshot must equal
// a freshly started engine's with the same settings: n, the grid ends, V, and the packet.
// Leak is the exception: no view draws the absorber, so its change keeps the frozen state.
static bool sameLandscape(const qs::Snapshot& a, const qs::Snapshot& b, double& worst) {
    if (a.n != b.n || a.xMin != b.xMin || a.xMax != b.xMax || a.preview != b.preview) return false;
    worst = 0;
    for (int j = 0; j < a.n; ++j) {
        worst = std::max({worst, std::abs(double(a.v[j]) - b.v[j]), std::abs(double(a.re[j]) - b.re[j]),
                          std::abs(double(a.im[j]) - b.im[j]), std::abs(double(a.prob[j]) - b.prob[j])});
    }
    return worst == 0 && a.vDisplayMax == b.vDisplayMax;
}

static void testIdleEveryControl() {
    std::printf("idle landscape: each control, changed with no note held, matches a fresh engine\n");
    struct Change {
        const char* name;
        void (*apply)(qs::Params&);
    };
    const Change changes[] = {
        {"potential -> harmonic", [](qs::Params& p) { p.potential = qs::Potential::Harmonic; }},
        {"potential -> square", [](qs::Params& p) { p.potential = qs::Potential::SquareWell; }},
        {"potential -> double", [](qs::Params& p) { p.potential = qs::Potential::DoubleWell; }},
        {"potential -> barrier box", [](qs::Params& p) { p.potential = qs::Potential::BarrierBox; }},
        {"depth", [](qs::Params& p) { p.depth *= 1.7; }},
        {"width", [](qs::Params& p) { p.width *= 1.4; }},
        {"box width", [](qs::Params& p) { p.boxWidth = 18.0; }},
        {"anharmonic", [](qs::Params& p) { p.anharmonic = 0.04; }},
        {"field", [](qs::Params& p) { p.field = 0.3; }},
        {"stretch", [](qs::Params& p) { p.lean = 0.6; }},
        {"leak", [](qs::Params& p) { p.leak = 0.5; }},
        {"barriers", [](qs::Params& p) { p.barriers = 4; }},
        {"mass", [](qs::Params& p) { p.mass = 1.6; }},
        {"packet pos", [](qs::Params& p) { p.packetPos = -2.0; }},
        {"packet width", [](qs::Params& p) { p.packetWidth = 1.2; }},
        {"momentum", [](qs::Params& p) { p.momentum = 2.0; }},
    };
    const qs::Potential bases[] = {qs::Potential::Harmonic, qs::Potential::SquareWell, qs::Potential::DoubleWell,
                                   qs::Potential::BarrierBox};
    const char* baseNames[] = {"harmonic", "square", "double", "barrier box"};
    auto* got = new qs::Snapshot;
    auto* want = new qs::Snapshot;
    std::vector<float> l(256), r(256);
    int checked = 0, failed = 0, stale = 0;
    for (int bi = 0; bi < 4; ++bi) {
        for (const auto& c : changes) {
            qs::Params p;
            p.potential = bases[bi];
            if (p.potential == qs::Potential::BarrierBox) p.barriers = 2;
            qs::Engine e;
            e.prepare(48000.0, 256);
            e.setParams(p);
            e.setReferenceEnergy(qs::Engine::analyse(p).eRef);
            e.noteOn(220.0, 1.0f);
            for (int b = 0; b < 10; ++b) e.process(l.data(), r.data(), 256);
            e.noteOff();
            for (int b = 0; b < 100; ++b) e.process(l.data(), r.data(), 256);  // 0.53 s: the 0.25 s release is over
            e.snapshot(*got);
            const bool ended = !got->active && !got->preview;
            qs::Params q = p;
            c.apply(q);
            if (q.potential == p.potential && std::strncmp(c.name, "potential", 9) == 0) continue;  // not a change
            e.setParams(q);
            e.snapshot(*got);
            if (q.leak != p.leak) {  // no view draws the absorber, so the frozen state stays
                ++checked;
                if (!ended || got->preview || got->active) {
                    ++failed;
                    std::printf("  FAIL %s, leak: the frozen state was replaced\n", baseNames[bi]);
                }
                continue;
            }
            qs::Engine f;
            f.prepare(48000.0, 256);
            f.setParams(q);
            f.snapshot(*want);
            double worst = 0;
            const bool ok = ended && !got->active && got->preview && sameLandscape(*got, *want, worst);
            ++checked;
            if (!ok) {
                ++failed;
                if (!got->preview) ++stale;
                std::printf("  FAIL %s, %s: preview %s, n %d/%d, x %.4f..%.4f vs %.4f..%.4f, worst diff %.3g\n",
                            baseNames[bi], c.name, got->preview ? "yes" : "NO", got->n, want->n, got->xMin, got->xMax,
                            want->xMin, want->xMax, worst);
            }
        }
    }
    std::printf("  %d changes over 4 landscapes: %d as expected (leak keeps the frozen state, the rest match a fresh engine exactly), %d not (%d not previewed)\n", checked,
                checked - failed, failed, stale);
    CHECK(failed == 0, "%d idle changes did not match a fresh engine", failed);
    delete got;
    delete want;
}

// Idle landscape: with no note, a change to the potential, grid or packet shows at once in
// the snapshot (preview); after a note with nothing changed, the frozen state stays.
static void testIdleLandscape() {
    std::printf("idle landscape: the snapshot follows the knobs with no note held\n");
    auto* s = new qs::Snapshot;
    auto* frozen = new qs::Snapshot;
    qs::Engine e;
    e.prepare(48000.0, 256);
    e.snapshot(*s);
    const bool fresh = s->preview && s->n == 512 && std::abs(s->xMax - s->xMin - (40.0 - 40.0 / 512)) < 1e-12 && !s->active;
    auto p = paramsFor(ref::kCases[3]);
    gAllocs = 0;
    gArmed = true;
    e.setParams(p);
    e.snapshot(*s);
    gArmed = false;
    long allocs = gAllocs.load();
    const double dx = 32.0 / 512;
    bool vOk = s->preview;
    for (int j = 0; j < s->n; ++j)
        vOk = vOk && s->v[j] == static_cast<float>(qs::potentialAt(p, (j - 256) * dx, p.depth, p.width, 1.0));
    const bool extent = std::abs(s->xMax - s->xMin - (p.boxWidth + 2.0 - dx)) < 1e-12;
    const bool vmax = s->vDisplayMax >= 1.2 * p.depth;
    p.boxWidth = 12.0;
    e.setParams(p);
    e.snapshot(*s);
    const bool squeezed = std::abs(s->xMax - s->xMin - (14.0 - 14.0 / 512)) < 1e-12;
    std::printf("  new engine: preview %s (harmonic grid); barrier box: extent %s, V = potentialAt %s, vDisplayMax %.2f; "
                "box 12: extent %.4f\n", fresh ? "yes" : "NO", extent ? "ok" : "WRONG", vOk ? "exactly" : "NO", s->vDisplayMax,
                s->xMax - s->xMin);
    CHECK(fresh && extent && vOk && vmax && squeezed, "the idle snapshot does not show the landscape");
    // a note, then nothing changed: the frozen state, also through a redundant setParams
    p.boxWidth = 30.0;
    e.setParams(p);
    e.setReferenceEnergy(ref::kCases[3].eRef);
    e.noteOn(220.0, 1.0f);
    std::vector<float> l(256), r(256);
    for (int b = 0; b < 20; ++b) e.process(l.data(), r.data(), 256);
    e.noteOff();
    for (int b = 0; b < 40; ++b) e.process(l.data(), r.data(), 256);
    e.snapshot(*frozen);
    e.setParams(p);
    e.snapshot(*s);
    const bool same = !s->preview && !frozen->preview && s->time == frozen->time && s->re[200] == frozen->re[200] && !s->active;
    p.depth = 5.0;
    gAllocs = 0;
    gArmed = true;
    e.setParams(p);
    e.snapshot(*s);
    e.snapshot(*s);
    gArmed = false;
    allocs += gAllocs.load();
    const bool deeper = s->preview && std::abs(s->v[256] - 5.0f) < 0.05f && s->time == 0.0;
    std::printf("  after a note: frozen state kept through an unchanged setParams: %s; depth 5: preview with V(0) = %.3f\n",
                same ? "yes" : "NO", s->v[256]);
    CHECK(same, "an unchanged setParams after a note replaced the frozen state");
    CHECK(deeper, "a depth change after a note did not show the preview");
    {   // PolyEngine: a voice faded out with nothing to start next still holds its note
        qs::PolyEngine pe;
        pe.prepare(48000.0, 256);
        pe.setPolyphony(8);
        auto q = paramsFor(ref::kCases[0]);
        pe.setParams(q);
        pe.setReferenceEnergy(ref::kCases[0].eRef);
        pe.noteOn(57, 220.0, 1.0f);
        for (int b = 0; b < 4; ++b) pe.process(l.data(), r.data(), 256);
        pe.setPolyphony(1);
        for (int b = 0; b < 4; ++b) pe.process(l.data(), r.data(), 256);
        pe.snapshot(*s);
        const bool frozenPoly = !s->preview && !s->active;
        q.depth = 1.5;  // harmonic: the curvature does not depend on it, but V's display range does
        q.width = 6.0;
        q.potential = qs::Potential::DoubleWell;
        gAllocs = 0;
        gArmed = true;
        pe.setParams(q);
        pe.snapshot(*s);
        gArmed = false;
        allocs += gAllocs.load();
        const bool previewPoly = s->preview && !s->active && std::abs(s->xMax - s->xMin - (24.0 - 24.0 / 512)) < 1e-12;
        std::printf("  PolyEngine, voice faded after a polyphony switch: frozen %s, then a potential change: preview %s\n",
                    frozenPoly ? "yes" : "NO", previewPoly ? "yes" : "NO");
        CHECK(frozenPoly && previewPoly, "the PolyEngine snapshot does not show the preview for a faded voice");
    }
    std::printf("  allocations in setParams/snapshot/previewSnapshot: %ld\n", allocs);
    CHECK(allocs == 0, "%ld allocations in the idle snapshot", allocs);
    delete s;
    delete frozen;
}

// Follow packet: the probe rides on the packet's smoothed mean position. (a) The harmonic
// well shaken sideways by a slow LFO carries the packet along; the follower averages the
// bounce (110 Hz) and tracks the well's centre 2 sin(phase). (b) A double well with minima
// at -+4 holds the packet in one well; Packet pos -4 -> +4 moves it to the other, and the
// probe follows within 60 ms. (c) The output does not depend on the host's block size.
static void testFollow() {
    std::printf("Follow packet: the probe tracks the packet\n");
    auto* s = new qs::Snapshot;
    {
        auto p = paramsFor(ref::kCases[0]);
        p.probeFollow = 1;
        p.probePos = 0.0;
        p.lfoTarget = qs::LfoTarget::Shift;
        p.lfoAmount = 1.0;
        p.lfoRate = 0.5;
        qs::Engine e;
        startNote(e, p, 110.0);
        double worst = 0.0, swing = 0.0;
        renderStereo(e, 2.0, 240, [&](qs::Engine& en, size_t k) {
            en.snapshot(*s);
            if (k < 2400) return;
            const double want = 2.0 * std::sin(2.0 * kPiTest * 0.5 * k / 48000.0);
            worst = std::max(worst, std::abs(s->probeX - want));
            swing = std::max(swing, std::abs(s->probeX));
        });
        std::printf("  harmonic well, Shift LFO 0.5 Hz: probe within %.3f of the well centre 2 sin(phase) (peak %.2f)\n", worst, swing);
        CHECK(worst < 0.3 && swing > 1.8, "the probe does not track the shaken well (off by %.3f)", worst);
    }
    {
        qs::Params p;
        p.potential = qs::Potential::DoubleWell;
        p.depth = 4.0;
        p.width = 8.0;
        p.packetPos = -4.0;
        p.packetWidth = 0.54;
        p.momentum = 0.0;
        p.probePos = 0.0;
        p.probeFollow = 1;
        qs::Engine e;
        startNote(e, p, 110.0);
        std::vector<float> l(240), r(240);
        double xBefore = 0.0;
        for (int b = 0; b < 20; ++b) {
            e.process(l.data(), r.data(), 240);
            xBefore += meanXOf(e) / 20;
        }
        e.snapshot(*s);
        const double before = s->probeX;
        p.packetPos = 4.0;
        e.setParams(p);
        std::vector<double> probe, xs;
        for (int b = 0; b < 40; ++b) {
            e.process(l.data(), r.data(), 240);
            e.snapshot(*s);
            probe.push_back(s->probeX);
            xs.push_back(meanXOf(e));
        }
        double xAfter = 0.0, worstAfter = 0.0;
        for (int b = 11; b < 40; ++b) xAfter += xs[b] / 29;
        for (int b = 11; b < 40; ++b) worstAfter = std::max(worstAfter, std::abs(probe[b] - xAfter));
        // the packet sits near, not on, each minimum: the well is steeper outside than toward the barrier
        std::printf("  double well, minima at -+4: <x> %.3f, probe %.3f; Packet pos -4 -> +4: <x> averages %.3f, the probe "
                    "is %.3f after 60 ms and within %.3f of that from then on\n", xBefore, before, xAfter, probe[11], worstAfter);
        CHECK(std::abs(before - xBefore) < 0.2 && xAfter > 3.5 && worstAfter < 0.2, "the probe did not follow the pushed packet");
    }
    {   // The packet swings at the note frequency; control ticks every 32 samples would alias
        // a note near sr / 32 (1500 Hz) to a few Hz, which the 8 ms one-poles pass. On the
        // harmonic well <x> averages 0, so the followed probe must stay near 0.
        auto p = paramsFor(ref::kCases[0]);
        p.probeFollow = 1;
        p.probePos = 0.0;
        for (double hz : {1495.0, 1480.0, 1396.9 * 48000.0 / 44100.0}) {
            qs::Engine e;
            startNote(e, p, hz);
            double lo = 1e9, hi = -1e9;
            renderStereo(e, 1.0, 64, [&](qs::Engine& en, size_t k) {
                if (k < 4800) return;
                en.snapshot(*s);
                lo = std::min(lo, s->probeX);
                hi = std::max(hi, s->probeX);
            });
            std::printf("  harmonic well, note %.1f Hz, probe pos 0: the followed probe stays in %.3f .. %.3f\n", hz, lo, hi);
            CHECK(hi - lo < 0.1, "the followed probe wanders %.3f .. %.3f at %.1f Hz (aliased <x>)", lo, hi, hz);
        }
    }
    {
        auto p = paramsFor(ref::kCases[0]);
        p.probeFollow = 1;
        p.lfoTarget = qs::LfoTarget::Shift;
        p.lfoAmount = 0.5;
        p.lfoRate = 1.5;
        auto render = [&](int block) {
            qs::Engine e;
            startNote(e, p, 220.0);
            return renderStereo(e, 0.5, block, [](qs::Engine&, size_t) {});
        };
        const auto a = render(1), b = render(256);
        double worst = 0.0;
        for (size_t k = 0; k < a.l.size(); ++k) worst = std::max({worst, double(std::abs(a.l[k] - b.l[k])), double(std::abs(a.r[k] - b.r[k]))});
        std::printf("  follow, blocks of 1 vs 256: max |diff| %.3g\n", worst);
        CHECK(worst < 1e-6, "the followed probe depends on the block size (%.3g)", worst);
    }
    {   // Follow on, then Position on a held note: the follower glides back from the packet
        // (held at -3.8 in a double well) to 0 while the ears stay at -+2. The read-out never
        // changes the state, and before the switch both notes read where psi is about 0 (probe 15
        // off the packet), so from the switch on this note must sound as one without Follow; with
        // the right ear on the follower's glide instead, they differ by 0.025.
        qs::Params p;
        p.potential = qs::Potential::DoubleWell;
        p.depth = 4.0;
        p.width = 8.0;
        p.packetPos = -4.0;
        p.packetWidth = 0.54;
        p.probePos = 15.0;
        p.probeFollow = 1;
        auto q = p;
        q.probeFollow = 0;
        qs::Engine a, b;
        startNote(a, p, 110.0);
        startNote(b, q, 110.0);
        std::vector<float> la(64), ra(64), lb(64), rb(64);
        double before = 0.0;
        for (int k = 0; k < 40; ++k) {
            a.process(la.data(), ra.data(), 64);
            b.process(lb.data(), rb.data(), 64);
            before = std::max({before, maxDiff(la, lb, 64), maxDiff(ra, rb, 64)});
        }
        p.output = q.output = qs::Output::Position;
        p.probePos = q.probePos = 2.0;
        a.setParams(p);
        b.setParams(q);
        double worst = 0.0, level = 0.0;
        for (int k = 0; k < 60; ++k) {
            a.process(la.data(), ra.data(), 64);
            b.process(lb.data(), rb.data(), 64);
            worst = std::max({worst, maxDiff(la, lb, 64), maxDiff(ra, rb, 64)});
            for (int j = 0; j < 64; ++j) level = std::max(level, double(std::abs(lb[j])));
        }
        a.snapshot(*s);
        std::printf("  Follow then Position on a held note: ears at %.3f and %.3f; against the note without Follow, "
                    "max |diff| %.3g before and %.3g after the switch (left ear peak %.3f)\n", s->probeX, s->probeX2, before, worst, level);
        CHECK(s->probeX == 2.0 && s->probeX2 == -2.0 && before < 1e-9 && worst < 1e-9 && level > 0.01,
              "the Position ears moved with the follower (%.3g)", worst);
    }
    delete s;
}

// Power-spectrum centroid and spread (standard deviation) in Hz, last 2^15 samples, Hann.
struct Spectrum { double centroid = 0, spread = 0, above4k = 0; };  // above4k: share of the power
static Spectrum spectrumOf(const std::vector<float>& x) {
    const int n = 1 << 15;
    std::vector<double> re(n), im(n, 0.0);
    for (int k = 0; k < n; ++k) re[k] = x[x.size() - n + k] * (0.5 - 0.5 * std::cos(2 * kPiTest * k / (n - 1)));
    for (int i = 1, j = 0; i < n; ++i) {  // in-place radix-2 FFT
        int bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { std::swap(re[i], re[j]); std::swap(im[i], im[j]); }
    }
    for (int len = 2; len <= n; len <<= 1) {
        const double ang = -2 * kPiTest / len;
        for (int i = 0; i < n; i += len)
            for (int k = 0; k < len / 2; ++k) {
                const double wr = std::cos(ang * k), wi = std::sin(ang * k);
                const double tr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
                const double ti = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
                re[i + k + len / 2] = re[i + k] - tr; im[i + k + len / 2] = im[i + k] - ti;
                re[i + k] += tr; im[i + k] += ti;
            }
    }
    double all = 0, m1 = 0, m2 = 0, high = 0;
    for (int k = 1; k < n / 2; ++k) {
        const double pw = re[k] * re[k] + im[k] * im[k], f = k * 48000.0 / n;
        all += pw; m1 += pw * f; m2 += pw * f * f;
        if (f > 4000.0) high += pw;
    }
    Spectrum out;
    out.centroid = m1 / all;
    out.spread = std::sqrt(std::max(m2 / all - out.centroid * out.centroid, 0.0));
    out.above4k = high / all;
    return out;
}

// Probe width: at its minimum the window is the point read; it keeps the level of the
// packet's own ripple, and it fades partials whose wavenumber is far from the packet's,
// so the spectrum narrows about the packet's energy. That needs a packet whose wavenumbers
// spread wider than the window's pass band (about 2 pi / width): the barrier box case's
// packet (sigma 1.5, k spread 0.33) passes almost unchanged up to width 6; a narrow fast one
// (sigma 0.5, k 4, k spread 1) loses its outer partials.
static void testWindow() {
    std::printf("Probe width: a listening window instead of a point\n");
    auto render = [&](const qs::Params& p, double hz, double sec) {
        qs::Engine e;
        startNote(e, p, hz);
        return renderStereo(e, sec, 256, [](qs::Engine&, size_t) {});
    };
    auto level = [](const Stereo& a) { return energyOf(a.l, 4800, a.l.size()) + energyOf(a.r, 4800, a.r.size()); };
    {
        auto p = paramsFor(ref::kCases[0]);  // harmonic, probe at 3
        const auto a = render(p, 220.0, 0.5);
        p.probeWidth = 1e-6;
        const auto b = render(p, 220.0, 0.5);
        double d2 = 0, s2 = 0;
        for (size_t k = 0; k < a.l.size(); ++k) {
            d2 += double(a.l[k] - b.l[k]) * (a.l[k] - b.l[k]) + double(a.r[k] - b.r[k]) * (a.r[k] - b.r[k]);
            s2 += double(a.l[k]) * a.l[k] + double(a.r[k]) * a.r[k];
        }
        std::printf("  width 1e-6 against the point read (harmonic, probe 3): relative RMS difference %.3g\n", std::sqrt(d2 / s2));
        CHECK(std::sqrt(d2 / s2) < 1e-6, "a vanishing window differs from the point read by %.3g", std::sqrt(d2 / s2));
    }
    {
        auto p = paramsFor(ref::kCases[3]);  // barrier box, probe at 3
        const auto a = render(p, 220.0, 1.0);
        p.probeWidth = 3.0;
        const auto b = render(p, 220.0, 1.0);
        const double db = 10 * std::log10(level(b) / level(a));
        std::printf("  barrier box: width 3 level %+.2f dB against the point\n", db);
        CHECK(std::abs(db) < 1.5, "width 3 changed the level by %.2f dB", db);
    }
    {
        auto p = paramsFor(ref::kCases[3]);
        p.packetWidth = 0.5;
        p.momentum = 4.0;
        const auto a = render(p, 220.0, 1.0);
        const auto s0 = spectrumOf(a.l);
        double spread[2], db[2];
        for (int k = 0; k < 2; ++k) {
            p.probeWidth = k == 0 ? 3.0 : 6.0;
            const auto b = render(p, 220.0, 1.0);
            const auto s1 = spectrumOf(b.l);
            spread[k] = s1.spread / s0.spread;
            db[k] = 10 * std::log10(level(b) / level(a));
            std::printf("  narrow fast packet (sigma 0.5, k 4), width %.0f: spectral centroid %.0f Hz (point %.0f), spread x %.2f, "
                        "level %+.2f dB\n", p.probeWidth, s1.centroid, s0.centroid, spread[k], db[k]);
            CHECK(std::abs(s1.centroid / s0.centroid - 1.0) < 0.1, "the window moved the spectral centroid");
        }
        CHECK(spread[0] < 0.85 && spread[1] < 0.6, "the window did not narrow the spectrum (x %.2f, x %.2f)", spread[0], spread[1]);
        CHECK(std::abs(db[0]) < 1.5, "width 3 changed the level of the narrow packet by %.2f dB", db[0]);
    }
    {   // Follow with a window: the window moves with the packet every sample, and its
        // wavenumber comes from V averaged over it, so it neither steps once per control tick
        // (broadband noise) nor jumps where its centre crosses a barrier's edge (flutter).
        auto p = paramsFor(ref::kCases[3]);
        p.probeFollow = 1;
        p.probePos = 0.0;
        double high[2], span[2];
        for (int k = 0; k < 2; ++k) {
            p.probeWidth = k == 0 ? 0.0 : 6.0;
            const auto b = render(p, 110.0, 2.0);
            high[k] = spectrumOf(b.l).above4k;
            double lo = 1e300, hi = 0;
            for (size_t f = 14400; f + 480 <= b.l.size(); f += 480) {  // 10 ms frames from 0.3 s
                const double e = energyOf(b.l, f, f + 480);
                lo = std::min(lo, e);
                hi = std::max(hi, e);
            }
            span[k] = 10 * std::log10(hi / lo);
        }
        std::printf("  barrier box, Follow packet at 110 Hz: power above 4 kHz %.1f dB (width 0) and %.1f dB (width 6); "
                    "10 ms level span %.1f and %.1f dB\n", 10 * std::log10(high[0]), 10 * std::log10(high[1]), span[0], span[1]);
        CHECK(high[1] < 3.0 * high[0] && span[1] < 6.0, "a followed window is noisier than the followed point (%.1f dB, span %.1f dB)",
              10 * std::log10(high[1] / high[0]), span[1]);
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
    const long plain = gAllocs.load();
    // every new feature on: a lattice whose count changes live, the drive (latched mid-note,
    // with an LFO on its amount), Follow, a window with an LFO on its width, both new
    // outputs in both mappings, and idle previews between the notes
    auto q = rabiPreset();
    q.potential = qs::Potential::BarrierBox;
    q.barriers = 3;
    q.depth = 4.0;
    q.width = 0.5;
    q.packetPos = -6.0;
    q.momentum = 1.5;
    q.packetWidth = 1.0;
    q.probeFollow = 1;
    q.probeWidth = 3.0;
    q.lfoTarget = qs::LfoTarget::DriveAmount;
    q.lfoAmount = 0.5;
    q.lfoRate = 3.0;
    q.lfo2Target = qs::LfoTarget::ProbeWidth;
    q.lfo2Amount = 0.5;
    q.lfo2Rate = 1.0;
    const auto a = qs::Engine::analyse(q);
    gAllocs = 0;
    gArmed = true;
    for (auto m : {qs::Mapping::Probe, qs::Mapping::Scan}) {
        for (auto o : {qs::Output::Position, qs::Output::Direction}) {
            q.mapping = m;
            q.output = o;
            q.barriers = 3;
            e.setParams(q);
            e.snapshot(*snap);  // the idle preview
            e.setReferenceEnergy(a.eRef);
            e.setDrive(0.0, 0.0, 0.0);
            e.noteOn(330.0, 0.8f);
            for (int b = 0; b < 100; ++b) {
                if (b == 10) e.setDrive(a.driveFrom, a.driveTo, a.driveDipole);
                if (b == 30) { q.barriers = 6; e.setParams(q); }
                if (b == 60) { q.probeFollow = 0; e.setParams(q); }
                e.process(l.data(), r.data(), 256);
                e.snapshot(*snap);
            }
            e.noteOff();
            q.probeFollow = 1;
            for (int b = 0; b < 40; ++b) e.process(l.data(), r.data(), 256);
            q.depth += 0.5;
            e.setParams(q);
            e.snapshot(*snap);
            e.previewSnapshot(*snap);
        }
    }
    gArmed = false;
    bool finite = true;
    for (float v : l) finite = finite && std::isfinite(v);
    std::printf("  allocations: %ld; with every new feature on (lattice, drive, follow, window, Position, Direction, "
                "preview): %ld, output finite: %s\n", plain, gAllocs.load(), finite ? "yes" : "NO");
    CHECK(plain == 0 && gAllocs.load() == 0, "%ld + %ld allocations on the audio path", plain, gAllocs.load());
    CHECK(finite, "non-finite output with every feature on");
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

// A control tick rebuilds the potential and the coefficients only when the modulation of
// V or the absorber changed (engine.cpp, VMod): an LFO synced at twice the note on the
// probe, the scan speed, the gain, the drive or the probe width costs no rebuild. That is
// exact only if every target that moves V or the absorber is in VMod, and none that does
// not is: on Probe, an LFO on a target outside both leaves the solver state bit for bit that
// of the same note without it, and an LFO on any other target changes it on at least one
// patch. The drive moves the state by its kick, never through V, and only once a drive pair
// is latched: none is here, so an LFO on it leaves the state alone too.
static void testLfoRebuildSkip() {
    std::printf("LFO targets: which ones move the solver state (the control tick's rebuild skip)\n");
    auto render = [](qs::Params p, int target, std::vector<qs::cplx>& psi) {
        if (target >= 0) {
            p.lfoTarget = static_cast<qs::LfoTarget>(target);
            p.lfoAmount = 0.5;
            p.lfoSync = true;
            p.lfoRatio = 2.0;
        }
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(qs::Engine::analyse(p).eRef);
        e.noteOn(660.0, 1.0f);
        std::vector<float> l(256), r(256);
        for (int b = 0; b < 40; ++b) e.process(l.data(), r.data(), 256);
        psi.assign(e.psi(), e.psi() + e.gridSize());
    };
    const qs::LfoTarget neutral[] = {qs::LfoTarget::ProbePos, qs::LfoTarget::ScanSpeed, qs::LfoTarget::Gain,
                                     qs::LfoTarget::DriveAmount, qs::LfoTarget::ProbeWidth};
    constexpr int kNeutral = static_cast<int>(sizeof(neutral) / sizeof(neutral[0]));
    std::vector<qs::cplx> base, mod;
    bool moves[qs::kLfoTargetCount] = {};
    bool ok = true;
    for (const auto& c : ref::kCases) {
        auto p = paramsFor(c);
        p.mapping = qs::Mapping::Probe;
        render(p, -1, base);
        for (int t = 0; t < qs::kLfoTargetCount; ++t) {
            render(p, t, mod);
            const bool same = mod == base;
            moves[t] = moves[t] || !same;
            bool isNeutral = false;
            for (auto n : neutral) isNeutral = isNeutral || static_cast<int>(n) == t;
            if (isNeutral && !same) {
                std::printf("  %s: an LFO on target %d moved the state\n", c.name, t);
                ok = false;
            }
        }
    }
    int moving = 0;
    for (int t = 0; t < qs::kLfoTargetCount; ++t) {
        bool isNeutral = false;
        for (auto n : neutral) isNeutral = isNeutral || static_cast<int>(n) == t;
        if (!isNeutral) {
            moving += moves[t] ? 1 : 0;
            if (!moves[t]) std::printf("  target %d moved no patch's state\n", t);
        }
    }
    std::printf("  targets that move the state on some patch: %d of %d (the other %d leave it bit for bit)\n", moving,
                qs::kLfoTargetCount - kNeutral, kNeutral);
    CHECK(ok, "an LFO on the probe, the scan speed, the gain, the drive or the probe width changed the solver state");
    CHECK(moving == qs::kLfoTargetCount - kNeutral, "an LFO on a target that should move V, the absorber or the packet did not");
}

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

// setPitchBend: bend 1 changes nothing; a note started under a bend is the note at the
// bent frequency; a bend moves every sounding voice as Engine::setPitch(f * bend) would, on
// that sample; in mono it scales noteOn and setPitch. process() with an added sound: zeros
// change nothing, alone it comes out as tanh(kMixDrive x), and with voices it is mixed as one
// more voice (an Engine rendered outside, against the PolyEngine that holds it as a voice).
// Snapshot::envelope is the ADSR's level, 0 when nothing sounds.
static void testPolyBendAndInput() {
    std::printf("poly: pitch bend, a sound mixed in before the curve, the snapshot's envelope\n");
    const auto p = paramsFor(ref::kCases[0]);
    const double eRef = ref::kCases[0].eRef;
    const double bend = std::pow(2.0, 2.0 / 12.0);
    std::vector<float> l(256), r(256), lr(256), rr(256);
    auto fresh = [&](qs::PolyEngine& e, int voices, qs::Stepping s = qs::Stepping::Lanes) {
        e.prepare(48000.0, 256);
        e.setStepping(s);
        e.setPolyphony(voices);
        e.setParams(p);
        e.setReferenceEnergy(eRef);
    };
    {
        qs::PolyEngine a, c, d, f;
        fresh(a, 4); fresh(c, 4); fresh(d, 4); fresh(f, 4);
        c.setPitchBend(1.5);  // nothing sounds yet: nothing moves
        c.setPitchBend(1.0);
        c.setPitchBend(0.0);  // ignored, as is anything not finite and positive
        c.setPitchBend(std::nan(""));
        d.setPitchBend(bend);
        const int keys[3] = {57, 61, 64};
        for (int k : keys) {
            a.noteOn(k, midiHz(k), 1.0f);
            c.noteOn(k, midiHz(k), 1.0f);
            d.noteOn(k, midiHz(k), 1.0f);
            f.noteOn(k, midiHz(k) * bend, 1.0f);
        }
        long one = 0, started = 0;
        for (int b = 0; b < 40; ++b) {
            a.process(l.data(), r.data(), 256);
            c.process(lr.data(), rr.data(), 256);
            for (int k = 0; k < 256; ++k) one += (l[k] != lr[k]) + (r[k] != rr[k]);
            d.process(l.data(), r.data(), 256);
            f.process(lr.data(), rr.data(), 256);
            for (int k = 0; k < 256; ++k) started += (l[k] != lr[k]) + (r[k] != rr[k]);
        }
        std::printf("  bend 1 (and ignored factors): %ld samples differ; a chord started under a bend against the chord at "
                    "the bent pitches: %ld\n", one, started);
        CHECK(one == 0, "bend 1 changed the output (%ld samples)", one);
        CHECK(started == 0, "a note started under a bend differs from the note at the bent frequency (%ld samples)", started);
    }
    {
        // sounding voices bend at once, a note started later is bent, and a bend back moves them again
        qs::PolyEngine pe;
        fresh(pe, 8, qs::Stepping::Fused);
        PolyRef ref(4, p, eRef);
        const int keys[4] = {45, 52, 57, 64};
        for (int i = 0; i < 3; ++i) { pe.noteOn(keys[i], midiHz(keys[i]), 1.0f); ref.e[i]->noteOn(midiHz(keys[i]), 1.0f); }
        double worst = 0, moved = 0;
        std::vector<float> l0(256);
        for (int b = 0; b < 60; ++b) {
            if (b == 20) {
                pe.setPitchBend(bend);
                for (int i = 0; i < 3; ++i) ref.e[i]->setPitch(midiHz(keys[i]) * bend);
            }
            if (b == 30) { pe.noteOn(keys[3], midiHz(keys[3]), 1.0f); ref.e[3]->noteOn(midiHz(keys[3]) * bend, 1.0f); }
            if (b == 45) {
                pe.setPitchBend(1.0);
                for (int i = 0; i < 4; ++i) ref.e[i]->setPitch(midiHz(keys[i]));
            }
            pe.process(l.data(), r.data(), 256);
            ref.process(lr.data(), rr.data(), 256);
            worst = std::max({worst, maxDiff(l, lr, 256), maxDiff(r, rr, 256)});
        }
        // and the bend did move the pitch: the same chord unbent differs after block 20
        qs::PolyEngine flat;
        fresh(flat, 8, qs::Stepping::Fused);
        qs::PolyEngine bent;
        fresh(bent, 8, qs::Stepping::Fused);
        for (int i = 0; i < 3; ++i) { flat.noteOn(keys[i], midiHz(keys[i]), 1.0f); bent.noteOn(keys[i], midiHz(keys[i]), 1.0f); }
        for (int b = 0; b < 30; ++b) {
            if (b == 20) bent.setPitchBend(bend);
            flat.process(l.data(), r.data(), 256);
            bent.process(lr.data(), rr.data(), 256);
            if (b >= 21) moved = std::max(moved, maxDiff(l, lr, 256));
        }
        std::printf("  a bend on 3 sounding voices, a note started under it, the bend back: max |poly - Engines with "
                    "setPitch(f * bend)| = %.3g (the bend moves the output by up to %.3f)\n", worst, moved);
        CHECK(worst == 0.0, "a bend differs from setPitch(f * bend) on each voice by %.3g", worst);
        CHECK(moved > 0.05, "the bend did not move the chord (%.3g)", moved);
    }
    {
        // mono: noteOn and setPitch are scaled; the bend moves the held note
        qs::Engine e;
        qs::PolyEngine pe;
        e.prepare(48000.0, 256);
        fresh(pe, 1);
        e.setParams(p);
        e.setReferenceEnergy(eRef);
        pe.setPitchBend(bend);
        e.noteOn(midiHz(57) * bend, 0.9f);
        pe.noteOn(57, midiHz(57), 0.9f);
        long diff = 0;
        for (int b = 0; b < 40; ++b) {
            if (b == 10) { e.setPitch(midiHz(60) * bend); pe.setPitch(midiHz(60)); }
            if (b == 20) { e.setPitch(midiHz(60)); pe.setPitchBend(1.0); }
            e.process(l.data(), r.data(), 256);
            pe.process(lr.data(), rr.data(), 256);
            for (int k = 0; k < 256; ++k) diff += (l[k] != lr[k]) + (r[k] != rr[k]);
        }
        std::printf("  mono: a bent note, legato, the bend back: %ld samples differ from an Engine given f * bend\n", diff);
        CHECK(diff == 0, "mono bend differs from the Engine at the bent frequency (%ld samples)", diff);
    }
    {
        // the added sound: zeros change nothing; alone it is tanh(kMixDrive x); with two voices it
        // equals a third voice that renders it (fused stepping: each voice as Engine::process)
        const int keys[3] = {48, 55, 64};
        qs::PolyEngine three, two, plain, zero;
        fresh(three, 4, qs::Stepping::Fused);
        fresh(two, 4, qs::Stepping::Fused);
        fresh(plain, 4);
        fresh(zero, 4);
        qs::Engine outside;
        outside.prepare(48000.0, 256);
        outside.setParams(p);
        outside.setReferenceEnergy(eRef);
        for (int i = 0; i < 3; ++i) three.noteOn(keys[i], midiHz(keys[i]), 1.0f);
        for (int i = 0; i < 2; ++i) { two.noteOn(keys[i], midiHz(keys[i]), 1.0f); plain.noteOn(keys[i], midiHz(keys[i]), 1.0f); zero.noteOn(keys[i], midiHz(keys[i]), 1.0f); }
        outside.noteOn(midiHz(keys[2]), 1.0f);
        std::vector<float> al(256), ar(256), zl(256, 0.0f), zr(256, 0.0f), l3(256), r3(256);
        long asVoice = 0, zeros = 0;
        double peak = 0;
        for (int b = 0; b < 50; ++b) {
            if (b == 30) { three.noteOff(keys[2]); outside.noteOff(); }  // its release, mixed in too
            outside.process(al.data(), ar.data(), 256);
            three.process(l3.data(), r3.data(), 256);
            two.process(l.data(), r.data(), 256, al.data(), ar.data());
            for (int k = 0; k < 256; ++k) { asVoice += (l[k] != l3[k]) + (r[k] != r3[k]); peak = std::max(peak, double(std::abs(al[k]))); }
            plain.process(l.data(), r.data(), 256);
            zero.process(lr.data(), rr.data(), 256, zl.data(), zr.data());
            for (int k = 0; k < 256; ++k) zeros += (l[k] != lr[k]) + (r[k] != rr[k]);
        }
        // nothing sounding: the added sound alone through the curve; in mono, added as it is
        qs::PolyEngine idle, mono;
        fresh(idle, 4);
        fresh(mono, 1);
        long alone = 0, monoAdd = 0;
        for (int k = 0; k < 256; ++k) { al[k] = 0.9f * std::sin(0.05f * k); ar[k] = -0.5f * al[k]; }
        idle.process(l.data(), r.data(), 256, al.data(), ar.data());
        for (int k = 0; k < 256; ++k)
            alone += (l[k] != static_cast<float>(std::tanh(qs::kMixDrive * double(al[k])))) +
                     (r[k] != static_cast<float>(std::tanh(qs::kMixDrive * double(ar[k]))));
        mono.process(l.data(), r.data(), 256, al.data(), ar.data());
        for (int k = 0; k < 256; ++k) monoAdd += (l[k] != al[k]) + (r[k] != ar[k]);
        std::printf("  added sound: as a third voice %ld samples differ (its peak %.3f), zeros %ld, alone through the "
                    "curve %ld, in mono added as it is %ld\n", asVoice, peak, zeros, alone, monoAdd);
        CHECK(asVoice == 0 && peak > 0.05, "an added sound differs from the same sound as a voice (%ld samples)", asVoice);
        CHECK(zeros == 0, "adding zeros changed the output (%ld samples)", zeros);
        CHECK(alone == 0, "an added sound alone is not tanh(kMixDrive x) (%ld samples)", alone);
        CHECK(monoAdd == 0, "mono, silent: the added sound is not passed as it is (%ld samples)", monoAdd);
    }
    {
        // the envelope in the snapshot: the decay reaches the sustain level, nothing sounding is 0
        auto q = p;
        q.sustain = 0.6;
        q.decay = 0.05;
        q.release = 0.05;
        auto* snap = new qs::Snapshot;
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(q);
        e.setReferenceEnergy(eRef);
        e.snapshot(*snap);
        const double before = snap->envelope;
        e.noteOn(220.0, 1.0f);
        e.process(l.data(), r.data(), 64);  // inside the attack (2 ms = 96 samples)
        e.snapshot(*snap);
        const double attack = snap->envelope;
        for (int b = 0; b < 40; ++b) e.process(l.data(), r.data(), 256);
        e.snapshot(*snap);
        const double sustain = snap->envelope;
        e.noteOff();
        for (int b = 0; b < 40; ++b) e.process(l.data(), r.data(), 256);
        e.snapshot(*snap);
        const double after = snap->envelope;
        qs::PolyEngine pe;
        pe.prepare(48000.0, 256);
        pe.setPolyphony(4);
        pe.setParams(q);
        pe.setReferenceEnergy(eRef);
        pe.noteOn(57, 220.0, 1.0f);
        for (int b = 0; b < 40; ++b) pe.process(l.data(), r.data(), 256);
        pe.snapshot(*snap);
        const double poly = snap->envelope;
        pe.noteOff(57);
        for (int b = 0; b < 40; ++b) pe.process(l.data(), r.data(), 256);
        pe.snapshot(*snap);
        const double polyAfter = snap->envelope;
        const bool polyActive = snap->active;
        delete snap;
        std::printf("  envelope: %.3f before the note, %.3f in the attack, %.3f at sustain 0.6, %.3f after the release; "
                    "poly %.3f, then %.3f (active %s)\n", before, attack, sustain, after, poly, polyAfter, polyActive ? "yes" : "no");
        CHECK(before == 0.0 && attack > 0.5 && attack < 0.8 && std::abs(sustain - 0.6) < 1e-12 && after == 0.0,
              "Snapshot::envelope is not the ADSR's level");
        CHECK(std::abs(poly - 0.6) < 1e-12 && polyAfter == 0.0 && !polyActive, "PolyEngine::snapshot's envelope is wrong");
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

// The lanes compute the same solve as the scalar sweep with other roundings (qs/poly.h,
// "Stepping"). Bounds for "within rounding": the output (float, |x| <= 1) and each
// voice's state relative to its peak |psi|, over a whole run; and one lane step against
// Engine's scalar step from the same input (Stepping::LanesChecked), relative to its peak.
static constexpr double kLaneOut = 2.5e-7;
static constexpr double kLaneState = 1e-8;
static constexpr double kLaneStep = 1e-13;

// Largest difference between two PolyEngines' voice states: per voice, max |psi_a - psi_b|
// over the grid relative to the voice's peak |psi_b|, after turning psi_a by the global
// phase that best matches psi_b. That phase belongs to the solver's gauge: a packet change
// moves the gauge by the packet's mean energy, which carries rounding, and turns the state
// by that energy times the simulated time; for a single packet change the read-out turns
// the same amount back. Repeated packet changes (an LFO on a packet target, which changes
// the packet at every control tick) feed the rounding back through the next mean energy
// and the dispersion of Crank-Nicolson, and can amplify it until two roundings of the same
// patch part by far more than kLaneState, the output too: so the whole-run bounds hold
// only on the patches measured, and the checked lanes are the test that holds on every
// patch. `raw` (optional) gets the difference without the turn. psi() fills one shared
// buffer, so the first is copied before the second is read.
static double stateDiff(const qs::PolyEngine& a, const qs::PolyEngine& b, double* raw = nullptr) {
    double worst = 0, worstRaw = 0;
    std::vector<qs::cplx> pa;
    for (int i = 0; i < a.maxVoices(); ++i) {
        const int n = a.voice(i).gridSize();
        const qs::cplx* qa = a.voice(i).psi();
        pa.assign(qa, qa + n);
        const qs::cplx* pb = b.voice(i).psi();
        qs::cplx dot = 0.0;
        for (int j = 0; j < n; ++j) dot += std::conj(pa[j]) * pb[j];
        const qs::cplx turn = std::abs(dot) > 0.0 ? dot / std::abs(dot) : qs::cplx(1.0);
        double peak = 0, err = 0, errRaw = 0;
        for (int j = 0; j < n; ++j) {
            peak = std::max(peak, std::abs(pb[j]));
            err = std::max(err, std::abs(pa[j] * turn - pb[j]));
            errRaw = std::max(errRaw, std::abs(pa[j] - pb[j]));
        }
        if (peak > 0) {
            worst = std::max(worst, err / peak);
            worstRaw = std::max(worstRaw, errRaw / peak);
        }
    }
    if (raw) *raw = worstRaw;
    return worst;
}

// Same simulated time on every voice, and norm and energy within `tol` (relative).
static bool sameClock(const qs::PolyEngine& a, const qs::PolyEngine& b, double tol) {
    bool same = a.activeVoices() == b.activeVoices();
    for (int i = 0; i < a.maxVoices(); ++i) {
        const qs::Engine &x = a.voice(i), &y = b.voice(i);
        same = same && x.simTime() == y.simTime() && std::abs(x.norm() - y.norm()) <= tol &&
               std::abs(x.energy() - y.energy()) <= tol * (1.0 + std::abs(y.energy()));
    }
    return same;
}

// The ways of stepping the voices, fed the same calls: the lanes (the default) against the
// scalar fused sweep, and that against per-voice stepping (Engine::process). Fused
// stepping keeps each voice's arithmetic and its process() segments, so fused and
// per-voice must agree exactly: anything above 0 would be a segmentation bug. The lanes
// must agree with the fused sweep to rounding (kLaneOut, kLaneState) with the same
// simulated time on every voice, so their segments and substeps are the same too. The
// checked lanes must equal the fused sweep bit for bit, output and states, with every lane
// step within kLaneStep of the scalar step: that holds on every patch, where the
// whole-run state bound does not (see stateDiff), and tests both the kernel and
// everything around it. All four patches run in Probe (the lanes), and the double well
// and the barrier box also in Scan (which stays on the fused sweep).
// Covers mixed substep counts (A2..A5), LFOs on a potential and a packet target, live
// depth and packetPos moves, steals, a takeover of a releasing voice, a retrigger
// released while still waiting for its fade, a polyphony drop, a trip through mono,
// blocks of 1 sample and blocks larger than maxBlock, both mappings and the absorber.
static void testPolyStepping() {
    std::printf("poly: lanes against the scalar fused sweep, and that against per-voice stepping (same calls)\n");
    // stateBound: the lanes' state is held to kLaneState. The barrier-box Probe case is not:
    // its packet changes at every control tick (LFO 2 on Momentum) amplify any rounding
    // difference (see stateDiff): the lanes' state parts from the fused sweep's by 8.4e-7
    // of its peak here, and a build of the scalar sweep that contracts to FMA parts from
    // the default build by about as much (7.3e-7 at the same point; measured 2026-11-14).
    // The checked lanes cover every case exactly.
    // The last four cases turn on the newer features: the drive (on the anharmonic well),
    // Follow, a window, the lattice and both stereo outputs. In Probe their reads and the
    // drive's kick act on the state in the lane (testLaneReads takes them one at a time).
    struct Case {
        const char* name; int c; qs::Mapping mapping; double leak; bool sync; bool stateBound;
        qs::Output output = qs::Output::ReIm; double drive = 0, width = 0, anharmonic = 0; int follow = 0, barriers = 1;
    };
    const Case cases[] = {
        {"harmonic probe", 0, qs::Mapping::Probe, 0.0, false, true},
        {"square probe, leak 0.2, synced LFO", 1, qs::Mapping::Probe, 0.2, true, true},
        {"double probe", 2, qs::Mapping::Probe, 0.0, false, true},
        {"barrier probe, leak 0.2, synced LFO", 3, qs::Mapping::Probe, 0.2, true, false},
        {"double scan", 2, qs::Mapping::Scan, 0.0, false, true},
        {"barrier scan, leak 0.2, synced LFO", 3, qs::Mapping::Scan, 0.2, true, true},
        {"anharmonic probe, drive, follow, Position", 0, qs::Mapping::Probe, 0.0, false, true, qs::Output::Position, 0.1, 2.0, 0.02, 1, 1},
        {"lattice probe, follow, width 3, Direction", 3, qs::Mapping::Probe, 0.0, true, true, qs::Output::Direction, 0.0, 3.0, 0.0, 1, 4},
        {"lattice scan, drive, Position", 3, qs::Mapping::Scan, 0.0, false, true, qs::Output::Position, 0.2, 0.0, 0.0, 0, 5},
        {"anharmonic scan, drive, Direction", 0, qs::Mapping::Scan, 0.2, false, true, qs::Output::Direction, 0.3, 0.0, 0.02, 0, 1},
    };
    const int blocks[] = {37, 256, 1000, 1, 300, 129};
    const int keys[8] = {45, 50, 55, 60, 64, 69, 74, 81};
    bool allExact = true;
    double worstFused = 0, worstLane = 0, worstState = 0;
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
        p.output = c.output;
        p.driveAmount = c.drive;
        p.probeWidth = c.width;
        p.anharmonic = c.anharmonic;
        p.probeFollow = c.follow;
        p.barriers = c.barriers;
        const auto an = qs::Engine::analyse(p, 256);
        const double eRef = c.drive > 0.0 || c.barriers > 1 ? an.eRef : ref::kCases[c.c].eRef;
        qs::PolyEngine lanes(8, 256), fused(8, 256), serial(8, 256), checked(8, 256);
        fused.setStepping(qs::Stepping::Fused);
        serial.setStepping(qs::Stepping::PerVoice);
        checked.setStepping(qs::Stepping::LanesChecked);
        std::vector<float> l0(1000), r0(1000), l1(1000), r1(1000), l2(1000), r2(1000), l3(1000), r3(1000);
        double laneOut = 0, fusedOut = 0, checkedOut = 0, energy = 0, laneState = 0, laneRaw = 0, raw = 0;
        bool checkedState = true;
        long samples = 0;
        int maxActive = 0;
        for (int b = 0; b < 520; ++b) {
            auto all = [&](auto&& call) { call(lanes); call(fused); call(serial); call(checked); };
            switch (b) {
                case 0:
                    all([&](qs::PolyEngine& e) {
                        e.prepare(48000.0, 256);
                        e.setPolyphony(8);
                        e.setParams(p);
                        e.setReferenceEnergy(eRef);
                        e.setDrive(an.driveFrom, an.driveTo, an.driveDipole);
                        for (int k : keys) e.noteOn(k, midiHz(k), 0.9f);
                    });
                    break;
                case 30: p.depth *= 0.8; all([&](qs::PolyEngine& e) { e.setParams(p); }); break;    // quench
                case 45: p.packetPos += 1.0; all([&](qs::PolyEngine& e) { e.setParams(p); }); break;  // push
                case 60: all([&](qs::PolyEngine& e) { e.noteOn(84, midiHz(84), 1.0f); }); break;  // steals 45
                case 70: all([&](qs::PolyEngine& e) { e.noteOff(50); }); break;
                case 75: all([&](qs::PolyEngine& e) { e.noteOn(52, midiHz(52), 0.8f); }); break;  // takes 50's voice
                case 90:
                    all([&](qs::PolyEngine& e) {
                        e.noteOn(60, midiHz(60), 1.0f);  // retrigger,
                        e.noteOff(60);                   // released while waiting for its fade
                    });
                    break;
                case 120: all([&](qs::PolyEngine& e) { e.setPolyphony(5); }); break;
                case 140: all([&](qs::PolyEngine& e) { e.noteOn(47, midiHz(47), 1.0f); e.noteOn(57, midiHz(57), 0.6f); }); break;
                case 200: all([&](qs::PolyEngine& e) { e.allNotesOff(); }); break;
                case 230: all([&](qs::PolyEngine& e) { for (int k : {48, 55, 67}) e.noteOn(k, midiHz(k), 1.0f); }); break;
                case 280: all([&](qs::PolyEngine& e) { e.setPolyphony(1); e.noteOn(62, midiHz(62), 1.0f); }); break;
                case 300: all([&](qs::PolyEngine& e) { e.setPitch(midiHz(64)); }); break;
                case 330:
                    all([&](qs::PolyEngine& e) {
                        e.setPolyphony(8);
                        for (int k : {45, 57, 64, 76}) e.noteOn(k, midiHz(k), 1.0f);
                    });
                    break;
                case 380: p.lfoAmount = 0.6; p.depth /= 0.8; all([&](qs::PolyEngine& e) { e.setParams(p); }); break;
                case 450: all([&](qs::PolyEngine& e) { e.allNotesOff(); }); break;
            }
            const int n = blocks[b % 6];
            lanes.process(l0.data(), r0.data(), n);
            fused.process(l1.data(), r1.data(), n);
            serial.process(l2.data(), r2.data(), n);
            checked.process(l3.data(), r3.data(), n);
            for (int k = 0; k < n; ++k) {
                laneOut = std::max({laneOut, double(std::abs(l0[k] - l1[k])), double(std::abs(r0[k] - r1[k]))});
                fusedOut = std::max({fusedOut, double(std::abs(l1[k] - l2[k])), double(std::abs(r1[k] - r2[k]))});
                checkedOut = std::max({checkedOut, double(std::abs(l3[k] - l1[k])), double(std::abs(r3[k] - r1[k]))});
                energy += double(l2[k]) * l2[k] + double(r2[k]) * r2[k];
            }
            samples += n;
            maxActive = std::max(maxActive, serial.activeVoices());
            if (b % 40 == 39) {  // reads the lanes mid-note
                laneState = std::max(laneState, stateDiff(lanes, fused, &raw));
                laneRaw = std::max(laneRaw, raw);
                checkedState = checkedState && stateDiff(checked, fused, &raw) == 0.0 && raw == 0.0;
            }
        }
        laneState = std::max(laneState, stateDiff(lanes, fused, &raw));
        laneRaw = std::max(laneRaw, raw);
        checkedState = checkedState && stateDiff(checked, fused, &raw) == 0.0 && raw == 0.0 &&
                       sameClock(checked, fused, 0.0);
        const double residual = checked.laneCheckResidual();
        const bool fusedSame = sameClock(fused, serial, 1e-9), laneSame = sameClock(lanes, fused, 1e-9);
        bool exactState = true;
        for (int i = 0; i < 8; ++i)
            exactState = exactState && fused.voice(i).norm() == serial.voice(i).norm() &&
                         fused.voice(i).energy() == serial.voice(i).energy();
        const double rms = std::sqrt(energy / (2.0 * samples));
        std::printf("  %-36s %.2f s, up to %d voices, RMS %.3f: fused - per-voice %.3g (states %s); "
                    "lanes - fused %.3g, state %.2g (%.2g in the gauge; clock %s)%s; checked lanes - fused %.3g "
                    "(states %s), one lane step within %.2g of the scalar step\n",
                    c.name, samples / 48000.0, maxActive, rms, fusedOut, exactState ? "equal" : "DIFFER", laneOut, laneState,
                    laneRaw, laneSame ? "same" : "DIFFERS", c.stateBound ? "" : " (state not bounded)", checkedOut,
                    checkedState ? "equal" : "DIFFER", residual);
        CHECK(fusedOut < 1e-6 && fusedSame, "%s: fused stepping differs from per-voice stepping by %.3g", c.name, fusedOut);
        CHECK(laneOut < kLaneOut && (laneState < kLaneState || !c.stateBound) && laneSame,
              "%s: lanes differ from the fused sweep by %.3g (output), %.3g (state)", c.name, laneOut, laneState);
        CHECK(checkedOut == 0.0 && checkedState && residual < kLaneStep,
              "%s: checked lanes differ from the fused sweep by %.3g (states %s), one lane step by %.3g", c.name,
              checkedOut, checkedState ? "equal" : "differ", residual);
        CHECK(c.mapping == qs::Mapping::Scan || residual > 0.0, "%s: no lane step was checked", c.name);
        CHECK(rms > 0.02 && maxActive == 8, "%s: too quiet or too few voices for the comparison to mean anything", c.name);
        allExact = allExact && fusedOut == 0.0 && exactState;
        worstFused = std::max(worstFused, fusedOut);
        worstLane = std::max(worstLane, laneOut);
        worstState = std::max(worstState, laneState);
    }
    // Two notes released while waiting for their fades, whose fades end in the same chunk
    // with the lower slot ending later: per-voice rendering numbers their releases in slot
    // order, so the next steal ("the voice releasing longest") takes slot 1. The lanes and
    // the fused sweep must number them the same way, although slot 3 starts first.
    {
        const auto p = paramsFor(ref::kCases[0]);
        qs::PolyEngine lanes, fused, serial;
        fused.setStepping(qs::Stepping::Fused);
        serial.setStepping(qs::Stepping::PerVoice);
        std::vector<float> l0(256), r0(256), l1(256), r1(256), l2(256), r2(256);
        double worst = 0, lane = 0;
        auto all = [&](auto&& call) { call(lanes); call(fused); call(serial); };
        auto run = [&](int n) {
            lanes.process(l0.data(), r0.data(), n);
            fused.process(l1.data(), r1.data(), n);
            serial.process(l2.data(), r2.data(), n);
            worst = std::max({worst, maxDiff(l1, l2, n), maxDiff(r1, r2, n)});
            lane = std::max({lane, maxDiff(l0, l1, n), maxDiff(r0, r1, n)});
        };
        all([&](qs::PolyEngine& e) {
            e.prepare(48000.0, 256);
            e.setPolyphony(8);
            e.setParams(p);
            e.setReferenceEnergy(ref::kCases[0].eRef);
            for (int k : keys) e.noteOn(k, midiHz(k), 1.0f);  // slots 0..7 in order
        });
        run(256);
        run(256);
        all([&](qs::PolyEngine& e) { e.noteOn(keys[3], midiHz(keys[3]), 1.0f); });  // slot 3 starts its fade
        run(100);
        all([&](qs::PolyEngine& e) { e.noteOn(keys[1], midiHz(keys[1]), 1.0f); e.noteOff(keys[3]); });
        run(130);
        all([&](qs::PolyEngine& e) { e.noteOff(keys[1]); });
        run(256);  // slot 3's fade ends at sample 10 of this chunk, slot 1's at 110
        run(256);  // both deferred noteOffs (100 and 130 samples) land here: both releasing
        const double before1 = serial.voice(1).simTime(), before3 = serial.voice(3).simTime();
        all([&](qs::PolyEngine& e) { e.noteOn(90, midiHz(90), 1.0f); });  // takes the voice released first
        run(241);  // the steal's fade (240 samples) and one sample of the new note
        const bool slot1 = serial.voice(1).simTime() < before1 && serial.voice(3).simTime() > before3;
        const bool laneSlot1 = lanes.voice(1).simTime() == serial.voice(1).simTime() &&
                               lanes.voice(3).simTime() == serial.voice(3).simTime();
        for (int b = 0; b < 8; ++b) run(256);
        std::printf("  two deferred releases ending in one chunk, then a steal: %s taken (lanes: %s), "
                    "fused - per-voice %.3g, lanes - fused %.3g\n",
                    slot1 ? "slot 1" : "NOT slot 1", laneSlot1 ? "the same" : "NOT the same", worst, lane);
        CHECK(slot1, "the steal did not take slot 1: the scenario does not test the release order");
        CHECK(laneSlot1, "the lanes took another voice for the steal");
        CHECK(worst < 1e-6, "fused release order differs from per-voice rendering by %.3g", worst);
        CHECK(lane < kLaneOut, "lane release order differs from the fused sweep by %.3g", lane);
        allExact = allExact && worst == 0.0;
        worstFused = std::max(worstFused, worst);
        worstLane = std::max(worstLane, lane);
    }
    std::printf("  fused and per-voice bit-identical in every case: %s (largest difference %.3g); "
                "lanes within %.3g of the fused output, %.2g of its states\n",
                allExact ? "yes" : "no", worstFused, worstLane, worstState);
}

// The reads beyond the point read, and the drive's kick, act on the state where it is: in
// the lane while the lane holds it. Each case turns on one of them (two for the
// combinations with their own code paths) for an 8-note Probe chord, with a packet push
// and a quench on the way, and runs it on the lanes, the checked lanes and the scalar fused
// sweep. A read of QR/QI while the lane holds the state would read a state frozen when the
// voice entered its lane, and a kick on QR/QI would be lost at the next lane step: either
// shows at the level of the signal against the fused sweep, far above kLaneOut. The
// checked lanes, whose lane step leaves the scalar step's result in the lane, must equal
// the fused sweep bit for bit. Each case also checks that its feature is in use.
static void testLaneReads() {
    std::printf("poly: the drive's kick and the Follow, window, Position and Direction reads in the lanes\n");
    enum Feat { Drive = 1, Follow = 2, Width = 4, Position = 8, Direction = 16 };
    struct Case { const char* name; int c; int feat; };
    const Case cases[] = {
        {"drive (anharmonic well)", -1, Drive},
        {"Follow packet (barrier box)", 3, Follow},
        {"Probe width 3 (barrier box)", 3, Width},
        {"Position (square well)", 1, Position},
        {"Direction (double well)", 2, Direction},
        {"width 3 + Direction", 3, Width | Direction},
        {"width 3 + Position", 1, Width | Position},
        {"Follow + width 3 (the fade)", 3, Follow | Width},
        {"drive + Follow + width + Direction", 3, Drive | Follow | Width | Direction},
    };
    const int keys[8] = {45, 50, 55, 60, 64, 69, 74, 81};
    const int blocks[] = {37, 256, 1000, 1, 300, 129};
    double worstLane = 0;
    for (const auto& c : cases) {
        auto p = c.c < 0 ? rabiPreset() : paramsFor(ref::kCases[c.c]);
        p.mapping = qs::Mapping::Probe;
        p.driveAmount = (c.feat & Drive) ? 0.2 : 0.0;
        p.probeFollow = (c.feat & Follow) ? 1 : 0;
        p.probeWidth = (c.feat & Width) ? 3.0 : 0.0;
        p.output = (c.feat & Position) ? qs::Output::Position : (c.feat & Direction) ? qs::Output::Direction : qs::Output::ReIm;
        p.sustain = 1.0;
        const auto an = qs::Engine::analyse(p, 256);
        qs::PolyEngine lanes(8, 256), fused(8, 256), checked(8, 256);
        fused.setStepping(qs::Stepping::Fused);
        checked.setStepping(qs::Stepping::LanesChecked);
        auto all = [&](auto&& call) { call(lanes); call(fused); call(checked); };
        all([&](qs::PolyEngine& e) {
            e.prepare(48000.0, 256);
            e.setPolyphony(8);
            e.setParams(p);
            e.setReferenceEnergy(an.eRef);
            e.setDrive(an.driveFrom, an.driveTo, an.driveDipole);
            for (int k : keys) e.noteOn(k, midiHz(k), 0.9f);
        });
        std::vector<float> l0(1000), r0(1000), l1(1000), r1(1000), l3(1000), r3(1000);
        double laneOut = 0, checkedOut = 0, energy = 0, lr = 0;
        long samples = 0;
        bool live = true;
        auto* snap = new qs::Snapshot;
        for (int b = 0; b < 60; ++b) {
            if (b == 20) { p.packetPos += 1.0; all([&](qs::PolyEngine& e) { e.setParams(p); }); }  // push
            if (b == 35) { p.depth *= 0.8; all([&](qs::PolyEngine& e) { e.setParams(p); }); }      // quench
            const int n = blocks[b % 6];
            lanes.process(l0.data(), r0.data(), n);
            fused.process(l1.data(), r1.data(), n);
            checked.process(l3.data(), r3.data(), n);
            for (int k = 0; k < n; ++k) {
                laneOut = std::max({laneOut, double(std::abs(l0[k] - l1[k])), double(std::abs(r0[k] - r1[k]))});
                checkedOut = std::max({checkedOut, double(std::abs(l3[k] - l1[k])), double(std::abs(r3[k] - r1[k]))});
                energy += double(l1[k]) * l1[k] + double(r1[k]) * r1[k];
                lr = std::max(lr, double(std::abs(l1[k] - r1[k])));
            }
            samples += n;
            if (b == 30 || b == 50) {  // the feature is in use, on the lanes' newest voice
                lanes.snapshot(*snap);
                if (c.feat & Drive) live = live && snap->driveGap > 0.0;
                if (c.feat & Width) live = live && snap->probeWidth > 0.0;
                if (c.feat & Position) live = live && snap->probeX2 != snap->probeX;
                if (c.feat & Follow) live = live && std::abs(snap->probeX - p.probePos) > 1e-3;
            }
        }
        delete snap;
        const double state = stateDiff(lanes, fused);
        const double residual = checked.laneCheckResidual();
        const double rms = std::sqrt(energy / (2.0 * samples));
        const bool stereo = (c.feat & (Position | Direction)) ? lr > 1e-3 : true;  // the stereo outputs differ L from R
        std::printf("  %-34s RMS %.3f: lanes - fused %.3g (state %.2g), checked lanes - fused %.3g, one lane step "
                    "within %.2g; feature in use: %s\n",
                    c.name, rms, laneOut, state, checkedOut, residual, live && stereo ? "yes" : "NO");
        CHECK(laneOut < kLaneOut && state < kLaneState, "%s: the lanes differ from the fused sweep by %.3g (output), %.3g (state)",
              c.name, laneOut, state);
        CHECK(checkedOut == 0.0 && residual > 0.0 && residual < kLaneStep,
              "%s: checked lanes differ from the fused sweep by %.3g, one lane step by %.3g", c.name, checkedOut, residual);
        CHECK(live && stereo && rms > 0.02, "%s: the feature is not in use, or too quiet for the comparison to mean anything",
              c.name);
        worstLane = std::max(worstLane, laneOut);
    }
    std::printf("  lanes within %.3g of the fused output in every case\n", worstLane);
}

// A voice's state moves between its lane and the Engine's own arrays whenever something
// other than the lane kernel needs it. One PolyEngine switches its stepping every 10
// blocks (lanes, fused, per-voice, lanes, ...), reads voice states between blocks (psi,
// energy, snapshot), and its held notes change mapping (Probe -> Scan -> Probe) and get
// pushed by an LFO on PacketPos at every control tick. It must stay within rounding of a
// PolyEngine stepping per voice throughout: a lost or stale hand-off would show at the
// level of the signal (about 0.1), not 1e-7.
static void testPolyHandOff() {
    std::printf("poly: the state moves between the lanes and the scalar path (stepping switched every 10 blocks)\n");
    auto p = paramsFor(ref::kCases[2]);
    p.lfoTarget = qs::LfoTarget::PacketPos;
    p.lfoAmount = 0.15;
    p.lfoRate = 1.3;
    const double eRef = ref::kCases[2].eRef;
    qs::PolyEngine mixed, serial;
    serial.setStepping(qs::Stepping::PerVoice);
    auto* snap = new qs::Snapshot;
    for (auto* e : {&mixed, &serial}) {
        e->prepare(48000.0, 256);
        e->setPolyphony(8);
        e->setParams(p);
        e->setReferenceEnergy(eRef);
        for (int k : {45, 52, 57, 64, 69, 76}) e->noteOn(k, midiHz(k), 1.0f);  // lanes 6 and 7 stay free
    }
    const qs::Stepping modes[3] = {qs::Stepping::Lanes, qs::Stepping::Fused, qs::Stepping::PerVoice};
    std::vector<float> l1(256), r1(256), l2(256), r2(256);
    double worst = 0, sig = 0;
    for (int b = 0; b < 300; ++b) {
        if (b % 10 == 0) mixed.setStepping(modes[(b / 10) % 3]);
        if (b == 100 || b == 160) {
            p.mapping = b == 100 ? qs::Mapping::Scan : qs::Mapping::Probe;
            mixed.setParams(p);
            serial.setParams(p);
        }
        if (b == 200) { mixed.noteOn(81, midiHz(81), 1.0f); serial.noteOn(81, midiHz(81), 1.0f); }
        if (b == 250) { mixed.allNotesOff(); serial.allNotesOff(); }
        mixed.process(l1.data(), r1.data(), 256);
        serial.process(l2.data(), r2.data(), 256);
        worst = std::max({worst, maxDiff(l1, l2, 256), maxDiff(r1, r2, 256)});
        for (int k = 0; k < 256; ++k) sig = std::max(sig, double(std::abs(l2[k])));
        (void)mixed.voice(b % 8).energy();  // copies that voice's state out of its lane
        if (b % 7 == 0) mixed.snapshot(*snap);
    }
    const double state = stateDiff(mixed, serial);
    std::printf("  max |mixed - per-voice| %.3g (signal peak %.3f), state %.2g\n", worst, sig, state);
    CHECK(worst < kLaneOut && state < kLaneState, "the hand-off between lanes and scalar path lost the state (%.3g, %.3g)",
          worst, state);
    CHECK(sig > 0.05, "too quiet for the comparison to mean anything");
    delete snap;
}

// The CPU budget caps every Probe voice at passBudget() steps per sample, whatever the
// other voices do. Its default comes from the CPU's best lane kernel; with AVX2 or AVX-512
// it is kMaxSubsteps and never binds, so a held chord C5..E7 keeps every voice's need.
// Forced to 2, every voice takes min(need, 2), a held voice keeps its steps while the
// other notes come and go, the lanes stay within rounding of per-voice stepping under the
// same caps, and a mono note after the capped chord is a plain Engine, bit for bit.
static void testPolyBudget() {
    std::printf("poly: CPU budget, held 8-note chord C5..E7 (probe)\n");
    const auto p = paramsFor(ref::kCases[0]);
    const int keys[8] = {72, 76, 79, 84, 88, 91, 96, 100};
    std::vector<float> l1(256), r1(256), l2(256), r2(256);
    auto start = [&](qs::PolyEngine& e) {
        e.prepare(48000.0, 256);
        e.setPolyphony(8);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        for (int k : keys) e.noteOn(k, midiHz(k), 1.0f);
    };
    {
        qs::PolyEngine pe;
        start(pe);
        for (int b = 0; b < 40; ++b) pe.process(l1.data(), r1.data(), 256);
        const int budget = pe.passBudget();
        bool kept = true;
        std::printf("  default budget %d passes (best lane kernel %d): need", budget, static_cast<int>(qs::PolyEngine::bestLaneIsa()));
        for (int i = 0; i < 8; ++i) std::printf(" %d", pe.voice(i).substepNeed());
        std::printf(", substeps");
        for (int i = 0; i < 8; ++i) {
            std::printf(" %d", pe.voice(i).substeps());
            kept = kept && pe.voice(i).substeps() == std::min(pe.voice(i).substepNeed(), budget);
        }
        std::printf("\n");
        CHECK(budget == qs::PolyEngine::passBudgetFor(qs::PolyEngine::bestLaneIsa()), "default budget %d", budget);
        CHECK(kept, "a voice does not take min(need, budget) steps");
        CHECK(pe.voice(7).substepNeed() == qs::kMaxSubsteps, "the top note does not want the most steps: the case means nothing");
    }
    {
        qs::PolyEngine lanes, serial;
        serial.setStepping(qs::Stepping::PerVoice);
        for (auto* e : {&lanes, &serial}) {
            start(*e);
            e->setPassBudget(2);
        }
        double worst = 0;
        bool capped = true, steady = true;
        for (int b = 0; b < 160; ++b) {
            if (b == 60)  // release the inner six notes; the outer two keep sounding
                for (int i = 1; i < 7; ++i) { lanes.noteOff(keys[i]); serial.noteOff(keys[i]); }
            if (b == 120) { lanes.noteOn(60, midiHz(60), 1.0f); serial.noteOn(60, midiHz(60), 1.0f); }
            lanes.process(l1.data(), r1.data(), 256);
            serial.process(l2.data(), r2.data(), 256);
            worst = std::max({worst, maxDiff(l1, l2, 256), maxDiff(r1, r2, 256)});
            if (b == 40)
                for (int i = 0; i < 8; ++i)
                    capped = capped && lanes.voice(i).substeps() == std::min(lanes.voice(i).substepNeed(), 2);
            if (b >= 40) steady = steady && lanes.voice(0).substeps() == 2 && lanes.voice(7).substeps() == 2;
        }
        std::printf("  budget forced to 2: every voice min(need, 2): %s; C5 and E7 keep 2 steps while the others "
                    "release and a new note starts: %s; max |lanes - per-voice| %.3g\n",
                    capped ? "yes" : "NO", steady ? "yes" : "NO", worst);
        CHECK(capped && steady, "the caps depend on other voices or exceed the budget");
        CHECK(worst < kLaneOut, "lanes differ from per-voice stepping under the budget by %.3g", worst);
    }
    // Mono over a capped chord: setPolyphony(1) while the chord holds, and a mono note at
    // once, which waits on voice 0's fade (240 samples) and starts there. From then on it
    // is a plain Engine started at that sample, uncapped.
    {
        qs::PolyEngine pe;
        qs::Engine e;
        start(pe);
        pe.setPassBudget(1);
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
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
        std::printf("  mono note after a capped chord (voice 0 had %d step): %d steps, %ld samples differ from an Engine\n",
                    capped0, pe.voice(0).substeps(), mismatches);
        CHECK(capped0 == 1, "voice 0 was not capped: the case means nothing");
        CHECK(mismatches == 0 && pe.voice(0).substeps() == e.substeps(), "the mono note after a capped chord differs from an Engine");
    }
}

// Hann-windowed DFT magnitude of x at f, as dftMag, with the phasors advanced by rotation
// instead of a cos and a sin per sample.
static double dftMagFast(const std::vector<float>& x, double f, double sr) {
    const size_t n = x.size();
    const double w = 2 * M_PI * f / sr, wh = 2 * M_PI / (n - 1);
    const double stepC = std::cos(w), stepS = -std::sin(w), winC = std::cos(wh), winS = std::sin(wh);
    double cr = 1, ci = 0, hr = 1, hi = 0, re = 0, im = 0;
    for (size_t k = 0; k < n; ++k) {
        const double v = x[k] * (0.5 - 0.5 * hr);
        re += v * cr;
        im += v * ci;
        const double c = cr * stepC - ci * stepS;
        ci = cr * stepS + ci * stepC;
        cr = c;
        const double h = hr * winC - hi * winS;
        hi = hr * winS + hi * winC;
        hr = h;
    }
    return std::hypot(re, im);
}

// Frequency of the strongest component of x within +-5% of `guess`: the DFT magnitude
// scanned in 0.5 Hz steps, then refined by golden section to 0.001 Hz.
static double peakHz(const std::vector<float>& x, double guess, double sr) {
    double best = guess, top = -1;
    for (double f = 0.95 * guess; f <= 1.05 * guess; f += 0.5) {
        const double m = dftMagFast(x, f, sr);
        if (m > top) { top = m; best = f; }
    }
    double a = best - 0.5, b = best + 0.5;
    const double g = 0.5 * (std::sqrt(5.0) - 1.0);
    while (b - a > 1e-3) {
        const double c = b - g * (b - a), d = a + g * (b - a);
        if (dftMagFast(x, c, sr) > dftMagFast(x, d, sr)) b = d;
        else a = c;
    }
    return 0.5 * (a + b);
}

// Pitch of every voice of a held chord C5..E7 in the lanes against the same note played
// by a lone Engine at its full substep need (the uncapped scalar path). Harmonic well,
// Probe; |psi|^2 at the probe point oscillates at the level spacing, which is the note, so
// its peak frequency over 0.5 s (after 0.1 s) is the voice's pitch, read from each voice's
// own state. The same measurement with the budget forced to 2 passes must find the top
// notes flat, or it could not see a detuning at all.
static void testPolyLanePitch() {
    std::printf("poly: pitch of every voice of a chord C5..E7 in the lanes, against each note alone\n");
    const auto p = paramsFor(ref::kCases[0]);
    const double eRef = ref::kCases[0].eRef;
    const int keys[8] = {72, 76, 79, 84, 88, 91, 96, 100};
    const int skip = 4800, total = 24000;
    auto probeIndex = [&](const qs::Engine& e) {
        const double* x = e.x();
        return static_cast<int>(std::lround((p.probePos - x[0]) / (x[1] - x[0])));
    };
    // |psi(x_probe)|^2 of every voice of a PolyEngine, sample by sample
    auto chord = [&](int budget, std::vector<std::vector<float>>& out, int* steps) {
        qs::PolyEngine pe;
        pe.prepare(48000.0, 256);
        pe.setPolyphony(8);
        pe.setParams(p);
        pe.setReferenceEnergy(eRef);
        pe.setPassBudget(budget);
        for (int k : keys) pe.noteOn(k, midiHz(k), 1.0f);
        float l = 0, r = 0;
        out.assign(8, std::vector<float>(total));
        for (int k = 0; k < skip + total; ++k) {
            pe.process(&l, &r, 1);
            if (k < skip) continue;
            for (int i = 0; i < 8; ++i) out[i][k - skip] = static_cast<float>(std::norm(pe.voice(i).psi()[probeIndex(pe.voice(i))]));
        }
        for (int i = 0; i < 8; ++i) steps[i] = pe.voice(i).substeps();
    };
    std::vector<std::vector<float>> lane, capped;
    int laneSteps[8], cappedSteps[8];
    chord(qs::kMaxSubsteps, lane, laneSteps);
    chord(2, capped, cappedSteps);
    double worst = 0, topCapped = 0;
    std::printf("  %-5s %9s %6s %10s %10s %6s %10s\n", "note", "alone Hz", "steps", "lanes", "cents", "capped", "cents");
    for (int i = 0; i < 8; ++i) {
        qs::Engine e;
        e.prepare(48000.0, 256);
        e.setParams(p);
        e.setReferenceEnergy(eRef);
        e.noteOn(midiHz(keys[i]), 1.0f);
        std::vector<float> alone(total), l(1), r(1);
        for (int k = 0; k < skip + total; ++k) {
            e.process(l.data(), r.data(), 1);
            if (k >= skip) alone[k - skip] = static_cast<float>(std::norm(e.psi()[probeIndex(e)]));
        }
        const double f0 = peakHz(alone, midiHz(keys[i]), 48000.0);
        const double f1 = peakHz(lane[i], f0, 48000.0), f2 = peakHz(capped[i], f0, 48000.0);
        const double c1 = 1200.0 * std::log2(f1 / f0), c2 = 1200.0 * std::log2(f2 / f0);
        std::printf("  %-5d %9.2f %6d %10.3f %+10.4f %6d %+10.1f\n", keys[i], f0, e.substeps(), f1, c1, cappedSteps[i], c2);
        CHECK(laneSteps[i] == e.substeps(), "voice %d takes %d steps in the lanes, %d alone", i, laneSteps[i], e.substeps());
        worst = std::max(worst, std::abs(c1));
        if (i == 7) topCapped = c2;
    }
    std::printf("  largest lane detuning %.4f cents; the top note capped at 2 passes: %+.1f cents\n", worst, topCapped);
    CHECK(worst < 1.0, "a voice in the lanes is %.3f cents away from the note alone", worst);
    CHECK(topCapped < -10.0, "the capped top note is not flat (%.1f cents): the measurement cannot see a detuning", topCapped);
}

// A voice that needs fewer passes than another sits out the later ones (its lane masked),
// so a held note's own arithmetic never depends on the other keys (qs/poly.h, "Stepping").
// One PolyEngine holds A4 (2 passes) while it also gets a C7 (6 passes: the A4 sits out 4
// of them), then six more notes (all 8 lanes step: the unmasked kernel), releases and a
// retrigger; another holds the same A4 alone. Same calls otherwise, uneven blocks, an LFO
// on depth (coefficients rebuilt at every control tick). The A4's state, clock and steps
// must be bit-identical at every checkpoint: on the best kernel at its default budget, and
// on Sse2 at the full budget (masked 2-lane vectors) and at its own budget (C7 capped).
static void testPolyLaneIndependence() {
    std::printf("poly: a held note in the lanes is bit-identical whatever the other keys do\n");
    auto p = paramsFor(ref::kCases[0]);
    p.lfoTarget = qs::LfoTarget::Depth;
    p.lfoAmount = 0.2;
    p.lfoRate = 2.0;
    const double eRef = ref::kCases[0].eRef;
    struct Config { const char* name; qs::LaneIsa isa; int budget; };
    const qs::LaneIsa best = qs::PolyEngine::bestLaneIsa();
    const Config configs[] = {
        {"best kernel, default budget", best, qs::PolyEngine::passBudgetFor(best)},
        {"sse2, budget 6", qs::LaneIsa::Sse2, qs::kMaxSubsteps},
        {"sse2, default budget", qs::LaneIsa::Sse2, qs::PolyEngine::passBudgetFor(qs::LaneIsa::Sse2)},
    };
    std::vector<float> l(256), r(256);
    std::vector<qs::cplx> held;
    for (const auto& c : configs) {
        if (!qs::PolyEngine::laneIsaAvailable(c.isa)) continue;
        qs::PolyEngine busy, alone;
        for (auto* e : {&busy, &alone}) {
            e->prepare(48000.0, 256);
            e->setLaneIsa(c.isa);
            e->setPassBudget(c.budget);
            e->setPolyphony(8);
            e->setParams(p);
            e->setReferenceEnergy(eRef);
            e->noteOn(69, midiHz(69), 1.0f);  // slot 0 in both
        }
        bool same = true;
        int checks = 0, mostOther = 0, mostVoices = 0;
        for (int b = 0; b < 240; ++b) {
            if (b == 10) busy.noteOn(96, midiHz(96), 1.0f);
            if (b == 40)
                for (int k : {72, 79, 84, 88, 91, 100}) busy.noteOn(k, midiHz(k), 0.9f);
            if (b == 90) busy.noteOff(96);
            if (b == 110) busy.noteOn(88, midiHz(88), 1.0f);  // retrigger: that voice fades and restarts
            if (b == 140)
                for (int k : {72, 79, 84, 88, 91, 100}) busy.noteOff(k);
            if (b == 200) busy.noteOn(100, midiHz(100), 1.0f);
            const int n = b % 4 == 0 ? 1 : 256 - 5 * (b % 9);
            busy.process(l.data(), r.data(), n);
            alone.process(l.data(), r.data(), n);
            mostVoices = std::max(mostVoices, busy.activeVoices());
            for (int i = 1; i < busy.maxVoices(); ++i)
                if (busy.voiceSounding(i)) mostOther = std::max(mostOther, busy.voice(i).substeps());
            if (b % 12 == 11) {
                const qs::Engine &x = busy.voice(0), &y = alone.voice(0);
                const qs::cplx* qa = x.psi();
                held.assign(qa, qa + x.gridSize());
                const qs::cplx* qb = y.psi();
                bool eq = x.simTime() == y.simTime() && x.substeps() == y.substeps() && x.norm() == y.norm();
                for (int j = 0; j < x.gridSize(); ++j) eq = eq && held[static_cast<size_t>(j)] == qb[j];
                same = same && eq;
                ++checks;
            }
        }
        std::printf("  %-28s A4 at %d steps, others up to %d steps and %d voices: %d checkpoints, bit-identical: %s\n",
                    c.name, alone.voice(0).substeps(), mostOther, mostVoices, checks, same ? "yes" : "NO");
        CHECK(same, "%s: the held note depends on the other keys", c.name);
        CHECK(mostVoices == 8, "%s: the full-vector case (8 voices) was not reached", c.name);
        CHECK(mostOther > alone.voice(0).substeps() || c.budget <= alone.voice(0).substeps(),
              "%s: no other voice took more passes than the held one: masking was not exercised", c.name);
    }
}

// The lanes are unitary. 8 voices A2..E7 (1 to 6 steps per sample) held for 2 s on the
// harmonic well with the absorber on (leak 0.2): the harmonic packet never reaches it, but it
// latches off the end-of-block renormalise, so the norm shows the kernel's own drift. Against
// the scalar fused sweep over the same steps.
static void testPolyLaneNorm() {
    std::printf("poly: norm and energy drift in the lanes (8 voices, 2 s, renormalise off)\n");
    auto p = paramsFor(ref::kCases[0]);
    p.leak = 0.2;
    p.release = 5.0;
    const int keys[8] = {45, 52, 60, 67, 76, 84, 93, 100};
    qs::PolyEngine lanes, fused;
    fused.setStepping(qs::Stepping::Fused);
    double e0[2][8];
    std::vector<float> l(256), r(256);
    qs::PolyEngine* engines[2] = {&lanes, &fused};
    for (int w = 0; w < 2; ++w) {
        qs::PolyEngine& e = *engines[w];
        e.prepare(48000.0, 256);
        e.setPolyphony(8);
        e.setParams(p);
        e.setReferenceEnergy(ref::kCases[0].eRef);
        for (int k : keys) e.noteOn(k, midiHz(k), 1.0f);
        e.process(l.data(), r.data(), 256);
        for (int i = 0; i < 8; ++i) e0[w][i] = e.voice(i).energy();
    }
    double norm[2] = {0, 0}, drift[2] = {0, 0};
    long steps = 0;
    for (int b = 0; b < 2 * 48000 / 256; ++b) {
        for (auto* e : engines) e->process(l.data(), r.data(), 256);
        for (int i = 0; i < 8; ++i) steps += 256 * lanes.voice(i).substeps();
    }
    for (int w = 0; w < 2; ++w)
        for (int i = 0; i < 8; ++i) {
            norm[w] = std::max(norm[w], std::abs(engines[w]->voice(i).norm() - 1.0));
            drift[w] = std::max(drift[w], relErr(engines[w]->voice(i).energy(), e0[w][i]));
        }
    std::printf("  %ld voice steps: |norm - 1| lanes %.2e, fused %.2e; energy drift lanes %.2e, fused %.2e\n", steps,
                norm[0], norm[1], drift[0], drift[1]);
    CHECK(norm[0] < 1e-9 && drift[0] < 1e-9, "the lanes drift: norm %.3g, energy %.3g", norm[0], drift[0]);
}

// Every lane kernel this build and CPU have, forced in turn on the same calls: a 6-voice
// chord C5..E7 (2 to 6 steps, so later passes mask lanes out, and lanes 6 and 7 are never
// used), square well with leak 0.2 and an LFO on depth (coefficients rebuilt at every
// control tick), a steal and a release, 1 s. Each against the scalar fused sweep, and the
// kernels of one rounding family against each other, bit for bit (core/src/lanes.h).
static void testPolyDispatch() {
    std::printf("poly: lane kernels forced in turn, against the scalar fused sweep\n");
    auto p = paramsFor(ref::kCases[1]);
    p.leak = 0.2;
    p.lfoTarget = qs::LfoTarget::Depth;
    p.lfoAmount = 0.3;
    p.lfoRate = 2.0;
    const double eRef = ref::kCases[1].eRef;
    const int total = 48000 / 256;
    auto render = [&](qs::PolyEngine& e, std::vector<float>& out) {
        e.prepare(48000.0, 256);
        e.setPolyphony(6);
        e.setParams(p);
        e.setReferenceEnergy(eRef);
        for (int k : {72, 79, 84, 91, 96, 100}) e.noteOn(k, midiHz(k), 1.0f);
        std::vector<float> l(256), r(256);
        out.assign(2 * 256 * total, 0.0f);
        for (int b = 0; b < total; ++b) {
            if (b == 60) e.noteOn(88, midiHz(88), 1.0f);  // steals 72
            if (b == 120) e.noteOff(96);
            e.process(l.data(), r.data(), 256);
            std::copy(l.begin(), l.end(), out.begin() + 512 * b);
            std::copy(r.begin(), r.end(), out.begin() + 512 * b + 256);
        }
    };
    qs::PolyEngine fused;
    fused.setStepping(qs::Stepping::Fused);
    std::vector<float> ref;
    render(fused, ref);
    const qs::LaneIsa isas[4] = {qs::LaneIsa::Portable, qs::LaneIsa::Sse2, qs::LaneIsa::Avx2, qs::LaneIsa::Avx512};
    const char* names[4] = {"portable", "sse2", "avx2", "avx512"};
    std::unique_ptr<qs::PolyEngine> engines[4];
    std::vector<float> outs[4];
    for (int k = 0; k < 4; ++k) {
        engines[k] = std::make_unique<qs::PolyEngine>();
        qs::PolyEngine& e = *engines[k];
        const bool ok = e.setLaneIsa(isas[k]);
        CHECK(ok == qs::PolyEngine::laneIsaAvailable(isas[k]), "%s: setLaneIsa and laneIsaAvailable disagree", names[k]);
        if (!ok) {
            std::printf("  %-8s not available here (the engine keeps %d)\n", names[k], static_cast<int>(e.laneIsa()));
            CHECK(e.laneIsa() == qs::PolyEngine::bestLaneIsa(), "%s: a refused setLaneIsa changed the kernel", names[k]);
            engines[k].reset();
            continue;
        }
        CHECK(e.laneIsa() == isas[k], "%s: the engine reports another kernel", names[k]);
        render(e, outs[k]);
        double worst = 0, rms = 0;
        for (size_t j = 0; j < ref.size(); ++j) {
            worst = std::max(worst, double(std::abs(outs[k][j] - ref[j])));
            rms += double(ref[j]) * ref[j];
        }
        const double state = stateDiff(e, fused);
        qs::PolyEngine checked;  // the same kernel, every lane step checked against the scalar step
        checked.setLaneIsa(isas[k]);
        checked.setStepping(qs::Stepping::LanesChecked);
        std::vector<float> outChecked;
        render(checked, outChecked);
        double raw = 0;
        const bool exact = outChecked == ref && stateDiff(checked, fused, &raw) == 0.0 && raw == 0.0;
        const double residual = checked.laneCheckResidual();
        std::printf("  %-8s max |lanes - fused| %.3g (signal RMS %.3f), state %.2g; checked: one step within %.2g of "
                    "the scalar step, %s\n",
                    names[k], worst, std::sqrt(rms / ref.size()), state, residual,
                    exact ? "bit-identical to the fused sweep" : "NOT bit-identical to the fused sweep");
        CHECK(worst < kLaneOut && state < kLaneState, "%s kernel differs from the fused sweep", names[k]);
        CHECK(exact && residual < kLaneStep && residual > 0.0, "%s kernel: checked lanes failed (residual %.3g)", names[k],
              residual);
    }
    auto same = [&](int a, int b) {
        if (!engines[a] || !engines[b]) return;
        const bool out = outs[a] == outs[b];
        const double state = stateDiff(*engines[a], *engines[b]);
        std::printf("  %s and %s bit-identical: output %s, states %s\n", names[a], names[b], out ? "yes" : "NO",
                    state == 0.0 ? "yes" : "NO");
        CHECK(out && state == 0.0, "%s and %s differ (they share their roundings)", names[a], names[b]);
    };
    same(0, 1);
    same(2, 3);
    qs::PolyEngine dflt;
    std::printf("  default kernel %d, budget %d passes\n", static_cast<int>(dflt.laneIsa()), dflt.passBudget());
    CHECK(dflt.laneIsa() == qs::PolyEngine::bestLaneIsa() && dflt.stepping() == qs::Stepping::Lanes,
          "a new PolyEngine does not start on the lanes with the best kernel");
    CHECK(qs::PolyEngine::laneIsaAvailable(qs::LaneIsa::Portable), "no portable kernel");
    // the WebAssembly SIMD128 kernel exists only in a wasm build (web/test/node_test.mjs tests it there)
    qs::PolyEngine wasm;
    const bool simd128 = qs::PolyEngine::laneIsaAvailable(qs::LaneIsa::Simd128);
    CHECK(!simd128 && !wasm.setLaneIsa(qs::LaneIsa::Simd128) && wasm.laneIsa() == qs::PolyEngine::bestLaneIsa(),
          "a native build offers the SIMD128 kernel");
}

// Nothing on the audio path allocates: notes, steals, retriggers, a release still
// waiting for its fade, polyphony changes in both directions, mono, snapshots, a high
// chord, and a chord with the lattice, the drive, Follow, a window and the Direction and
// Position outputs, with previews between. Run on the lanes with every available kernel,
// with the budget forced low enough to bind, and on the fused and per-voice paths.
static void testPolyRealtime() {
    std::printf("poly: allocations across noteOn/noteOff/process/steal/snapshot/setPolyphony\n");
    struct Config { const char* name; qs::LaneIsa isa; int budget; qs::Stepping stepping; };
    const qs::LaneIsa best = qs::PolyEngine::bestLaneIsa();
    const Config configs[] = {
        {"lanes avx512", qs::LaneIsa::Avx512, 0, qs::Stepping::Lanes},
        {"lanes avx2", qs::LaneIsa::Avx2, 0, qs::Stepping::Lanes},
        {"lanes sse2", qs::LaneIsa::Sse2, 0, qs::Stepping::Lanes},
        {"lanes portable", qs::LaneIsa::Portable, 0, qs::Stepping::Lanes},
        {"lanes, budget 2", best, 2, qs::Stepping::Lanes},
        {"lanes checked", best, 0, qs::Stepping::LanesChecked},
        {"fused", best, 0, qs::Stepping::Fused},
        {"per-voice", best, 0, qs::Stepping::PerVoice},
    };
    auto* snap = new qs::Snapshot;
    std::vector<float> l(1000), r(1000);
    for (const auto& c : configs) {
        if (!qs::PolyEngine::laneIsaAvailable(c.isa)) continue;
        auto p = paramsFor(ref::kCases[3]);
        p.lfoAmount = 0.4;
        p.lfoTarget = qs::LfoTarget::Shift;
        auto feat = p;  // the newer features, for the chord at block 130
        feat.barriers = 4;
        feat.driveAmount = 0.1;
        feat.probeFollow = 1;
        feat.probeWidth = 2.0;
        feat.output = qs::Output::Direction;
        feat.lfo2Target = qs::LfoTarget::ProbeWidth;
        feat.lfo2Amount = 0.4;
        const auto featA = qs::Engine::analyse(feat);
        qs::PolyEngine pe;
        pe.prepare(48000.0, 256);
        bool capped = false;
        gAllocs = 0;
        gArmed = true;
        pe.setLaneIsa(c.isa);
        pe.setStepping(c.stepping);
        if (c.budget > 0) pe.setPassBudget(c.budget);
        pe.setParams(p);
        pe.setReferenceEnergy(ref::kCases[3].eRef);
        pe.setPolyphony(8);
        for (int b = 0; b < 200; ++b) {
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
            if (b == 125) {  // the new features on the next chord, and a preview while it is silent
                pe.setParams(feat);
                pe.setDrive(featA.driveFrom, featA.driveTo, featA.driveDipole);
            }
            if (b == 130)
                for (int k : {50, 57, 62}) pe.noteOn(k, midiHz(k), 1.0f);
            if (b == 145) {
                auto q = feat;
                q.output = qs::Output::Position;
                q.barriers = 7;
                pe.setParams(q);
            }
            if (b == 150) pe.allNotesOff();
            pe.process(l.data(), r.data(), b % 3 == 0 ? 1000 : 256);  // 1000 > maxBlock: chunked
            pe.snapshot(*snap);
            if (b == 110)
                for (int i = 0; i < pe.maxVoices(); ++i)
                    capped = capped || (pe.voiceSounding(i) && pe.voice(i).substeps() < pe.voice(i).substepNeed());
        }
        gArmed = false;
        bool finite = true;
        for (float v : l) finite = finite && std::isfinite(v);
        std::printf("  %-16s allocations: %ld, output finite: %s, voices left sounding: %d, budget binding: %s\n", c.name,
                    gAllocs.load(), finite ? "yes" : "NO", pe.activeVoices(), capped ? "yes" : "no");
        CHECK(gAllocs.load() == 0, "%s: %ld allocations on the poly audio path", c.name, gAllocs.load());
        CHECK(c.budget == 0 || capped, "%s: the high chord did not reach the budget: the caps were not exercised", c.name);
        CHECK(finite && pe.activeVoices() == 0, "%s: poly sequence did not end silent and finite", c.name);
    }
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

// Cost of the poly engine by stepping path, as a fraction of one core for 1 s of audio
// (best of 3 runs of 0.5 s; the paths timed back to back in each run). Harmonic preset,
// every voice at its full substep need (the budget set to kMaxSubsteps on every path):
// 8 voices at A2, at A4, spread evenly over C5..E7 and at C7, one voice at C7, and the
// absorbing arithmetic at A4 (leak 0.2; the harmonic packet never reaches the absorber, so
// only the cost changes). Then the chord C5..E7 with LFO 1 on depth, at 3 Hz and synced at
// twice the note: every control tick rebuilds each voice's potential and coefficients in
// scalar code, and a synced LFO ticks every 2 samples. Then the newer features: the drive
// at amount 0.1 (at A4 and C7, and at A4 to the level 3 up), whose kick runs once per
// sample and whose field table outside the step budget, and Follow packet with Probe width
// 2 over C5..E7. Last, 8 Scan voices over C5..E7.
// The lane columns force each kernel this CPU has; "fused" is the scalar fused sweep and
// "per-voice" each voice's own Engine::process.
static void testPolyTiming() {
    double load = -1;
    if (FILE* f = std::fopen("/proc/loadavg", "r")) {
        if (std::fscanf(f, "%lf", &load) != 1) load = -1;
        std::fclose(f);
    }
    std::printf("poly cost: %% of one core for 1 s of audio (harmonic, 48 kHz, blocks of 256; best of 3; "
                "load average %.1f)\n", load);
    struct Path { const char* name; qs::Stepping stepping; qs::LaneIsa isa; };
    const qs::LaneIsa best = qs::PolyEngine::bestLaneIsa();
    const Path paths[] = {
        {"avx512", qs::Stepping::Lanes, qs::LaneIsa::Avx512}, {"avx2", qs::Stepping::Lanes, qs::LaneIsa::Avx2},
        {"sse2", qs::Stepping::Lanes, qs::LaneIsa::Sse2},     {"portable", qs::Stepping::Lanes, qs::LaneIsa::Portable},
        {"fused", qs::Stepping::Fused, best},                 {"per-voice", qs::Stepping::PerVoice, best},
    };
    constexpr int kPaths = 6;
    std::printf("  %-18s %6s %8s", "notes", "voices", "substeps");
    for (const auto& path : paths) std::printf(" %9s", path.name);
    std::printf("\n");
    // lfo: 0 none, 1 on depth at 3 Hz, 2 on depth synced at twice the note, 3 on the probe
    // position and 4 on the packet position, both synced at twice the note
    // feat: 0 none, 1 drive 0.1, 2 drive 0.1 to the level 3 up, 3 Follow packet and Probe width 2
    struct Row { const char* name; int voices; int key; bool spread; bool leak; int lfo; qs::Mapping mapping; int feat = 0; };
    const qs::Mapping probe = qs::Mapping::Probe, scan = qs::Mapping::Scan;
    const Row rows[] = {
        {"A2 (110 Hz)", 8, 45, false, false, 0, probe},  {"A4 (440 Hz)", 8, 69, false, false, 0, probe},
        {"C5..E7", 8, 72, true, false, 0, probe},        {"C7 (2093 Hz)", 8, 96, false, false, 0, probe},
        {"C7 (2093 Hz)", 1, 96, false, false, 0, probe}, {"A4, leak 0.2", 8, 69, false, true, 0, probe},
        {"C5..E7, LFO 3 Hz", 8, 72, true, false, 1, probe}, {"C5..E7, LFO x2", 8, 72, true, false, 2, probe},
        {"C5..E7, LFO x2", 4, 72, true, false, 2, probe},   {"C5, E7, LFO x2", 2, 72, true, false, 2, probe}, 
        {"C5, LFO x2", 1, 72, false, false, 2, probe},      {"C5..E7, probe x2", 8, 72, true, false, 3, probe},
        {"C5..E7, packet x2", 8, 72, true, false, 4, probe},
        {"A4, drive 0.1", 8, 69, false, false, 0, probe, 1}, {"C7, drive 0.1", 8, 96, false, false, 0, probe, 1},
        {"A4, drive to 3", 8, 69, false, false, 0, probe, 2}, {"C5..E7, follow w2", 8, 72, true, false, 0, probe, 3},
        {"C5..E7, Scan", 8, 72, true, false, 0, scan},
    };
    std::vector<float> l(256), r(256);
    for (const auto& row : rows) {
        auto p = paramsFor(ref::kCases[0]);
        p.leak = row.leak ? 0.2 : 0.0;
        p.mapping = row.mapping;
        if (row.lfo > 0) {
            p.lfoTarget = row.lfo == 3 ? qs::LfoTarget::ProbePos
                          : row.lfo == 4 ? qs::LfoTarget::PacketPos : qs::LfoTarget::Depth;
            p.lfoAmount = 0.3;
            p.lfoRate = 3.0;
            p.lfoSync = row.lfo >= 2;
            p.lfoRatio = 2.0;
        }
        if (row.feat == 1 || row.feat == 2) {
            p.driveAmount = 0.1;
            p.driveStep = row.feat == 2 ? 3 : 1;
        }
        if (row.feat == 3) {
            p.probeFollow = 1;
            p.probeWidth = 2.0;
        }
        const auto an = qs::Engine::analyse(p);
        auto keyOf = [&](int i) { return row.spread ? 72 + static_cast<int>(std::lround(28.0 * i / (row.voices - 1))) : row.key; };
        double t[kPaths];
        for (double& x : t) x = 1e9;
        int subLo = 99, subHi = 0;
        for (int rep = 0; rep < 3; ++rep) {
            for (int k = 0; k < kPaths; ++k) {
                if (!qs::PolyEngine::laneIsaAvailable(paths[k].isa)) continue;
                qs::PolyEngine pe;
                pe.prepare(48000.0, 256);
                pe.setStepping(paths[k].stepping);
                pe.setLaneIsa(paths[k].isa);
                pe.setPassBudget(qs::kMaxSubsteps);
                pe.setPolyphony(8);
                pe.setParams(p);
                pe.setReferenceEnergy(ref::kCases[0].eRef);
                pe.setDrive(an.driveFrom, an.driveTo, an.driveDipole);
                // distinct keys, so repeated pitches get voices of their own
                for (int i = 0; i < row.voices; ++i) pe.noteOn(100 * i + keyOf(i), midiHz(keyOf(i)), 1.0f);
                pe.process(l.data(), r.data(), 256);  // past the first control tick
                const auto t0 = std::chrono::steady_clock::now();
                for (int b = 0; b < 24000 / 256; ++b) pe.process(l.data(), r.data(), 256);
                const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
                t[k] = std::min(t[k], s * 48000.0 / (24000 / 256 * 256));
                for (int i = 0; i < row.voices; ++i) {
                    subLo = std::min(subLo, pe.voice(i).substeps());
                    subHi = std::max(subHi, pe.voice(i).substeps());
                }
            }
        }
        char sub[16];
        std::snprintf(sub, sizeof sub, subLo == subHi ? "%d" : "%d..%d", subLo, subHi);
        std::printf("  %-18s %6d %8s", row.name, row.voices, sub);
        for (int k = 0; k < kPaths; ++k) {
            if (t[k] < 1e9) std::printf(" %8.1f%%", 100.0 * t[k]);
            else std::printf(" %9s", "n/a");
        }
        std::printf("\n");
    }
}

// Fraction of one core for 1 s of audio of one note (best of 3 runs of 0.5 s, after a
// first block past the first control tick), each setting timed in turn within a run.
static std::vector<double> coreFractions(const std::vector<qs::Params>& ps, double hz) {
    std::vector<double> best(ps.size(), 1e9);
    std::vector<float> l(256), r(256);
    for (int rep = 0; rep < 3; ++rep) {
        for (size_t i = 0; i < ps.size(); ++i) {
            qs::Engine e;
            startNote(e, ps[i], hz);
            e.process(l.data(), r.data(), 256);
            const auto t0 = std::chrono::steady_clock::now();
            for (int b = 0; b < 24000 / 256; ++b) e.process(l.data(), r.data(), 256);
            const double sec = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
            best[i] = std::min(best[i], sec * 48000.0 / (24000 / 256 * 256));
        }
    }
    return best;
}

// The newer features against the same note without them (Probe A4 unless noted).
static void testFeatureCost() {
    // Report only, as testCost: wall-clock ratios of 0.5 s runs move with the machine's load.
    std::printf("cost of the newer features: %% of one core for 1 s of audio (best of 3)\n");
    {
        auto off = rabiPreset();
        off.driveAmount = 0.0;
        auto on = rabiPreset();
        on.driveAmount = 0.1;
        // a kick of one complex multiply per grid point per sample, and its table at least 16
        // times per drive cycle: every 2 samples from about 1.5 kHz (for a gap near eRef)
        const auto c3 = coreFractions({off, on}, 220.0);
        const auto c = coreFractions({off, on}, 440.0);
        const auto c7 = coreFractions({off, on}, 2093.0);
        std::printf("  drive 0.1 (Rabi preset), A3:         %5.1f%% -> %5.1f%%  (x %.2f)\n", 100 * c3[0], 100 * c3[1], c3[1] / c3[0]);
        std::printf("  drive 0.1 (Rabi preset), A4:         %5.1f%% -> %5.1f%%  (x %.2f)\n", 100 * c[0], 100 * c[1], c[1] / c[0]);
        std::printf("  drive 0.1 (Rabi preset), C7:         %5.1f%% -> %5.1f%%  (x %.2f)\n", 100 * c7[0], 100 * c7[1], c7[1] / c7[0]);
    }
    {   // Follow sums <x> over the grid every sample; a followed window reads two windows (the
        // last tick's and this one's) every sample and builds one per tick. The narrowest
        // square well is the dearest window: width 6 spans about 470 of its 512 points.
        auto box = paramsFor(ref::kCases[3]);
        box.mapping = qs::Mapping::Probe;
        box.probePos = 0.0;
        qs::Params sq;
        sq.potential = qs::Potential::SquareWell;
        sq.depth = 30.0;
        sq.width = 0.5;
        sq.packetPos = 0.0;
        sq.packetWidth = 0.1;
        sq.probePos = 0.0;
        for (const auto& [name, base] : {std::pair<const char*, qs::Params>{"barrier box", box}, {"square well 0.5", sq}}) {
            auto fol = base, wide = base, folWide = base;
            fol.probeFollow = folWide.probeFollow = 1;
            wide.probeWidth = folWide.probeWidth = 6.0;
            const auto c = coreFractions({base, fol, wide, folWide}, 220.0);
            std::printf("  Follow, width 6, both (%s, A3): %5.1f%% -> %5.1f%%, %5.1f%%, %5.1f%%\n", name, 100 * c[0], 100 * c[1],
                        100 * c[2], 100 * c[3]);
        }
    }
    {
        auto point = paramsFor(ref::kCases[3]);
        auto wide = point;
        wide.probeWidth = 6.0;
        wide.output = qs::Output::Direction;
        const auto c = coreFractions({point, wide}, 440.0);
        std::printf("  width 6 + Direction (barrier box):   %5.1f%% -> %5.1f%%  (x %.2f)\n", 100 * c[0], 100 * c[1], c[1] / c[0]);
    }
    {
        auto one = paramsFor(ref::kCases[3]);
        one.lfoTarget = qs::LfoTarget::Depth;
        one.lfoAmount = 0.3;
        one.lfoSync = true;
        one.lfoRatio = 8.0;
        auto eight = one;
        eight.barriers = 8;
        // the LFO at 3.5 kHz rebuilds V every 2 samples; 8 barriers evaluate about 2 bumps per
        // grid point where 1 evaluates one, which doubles the cost of that rebuild
        const auto c = coreFractions({one, eight}, 440.0);
        std::printf("  8 barriers, Depth LFO synced x 8:    %5.1f%% -> %5.1f%%  (x %.2f against 1 barrier)\n", 100 * c[0],
                    100 * c[1], c[1] / c[0]);
    }
    {
        auto reim = paramsFor(ref::kCases[3]);
        reim.mapping = qs::Mapping::Scan;
        auto pos = reim, dir = reim;
        pos.output = qs::Output::Position;
        dir.output = qs::Output::Direction;
        const auto c = coreFractions({reim, pos, dir}, 440.0);
        std::printf("  scan Position, Direction:            %5.2f%% -> %5.2f%%, %5.2f%%  (x %.2f, x %.2f)\n", 100 * c[0],
                    100 * c[1], 100 * c[2], c[1] / c[0], c[2] / c[0]);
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

int main(int argc, char** argv) {
    // qs_tests [name ...]: only the tests whose name contains one of the arguments
    struct Test { const char* name; void (*run)(); };
    const Test tests[] = {
        {"testGolden", testGolden},
        {"testAnalysis", testAnalysis},
        {"testSolverParity", testSolverParity},
        {"testExtraCases", testExtraCases},
        {"testLatticeBands", testLatticeBands},
        {"testLatticeLive", testLatticeLive},
        {"testRabi", testRabi},
        {"testPosition", testPosition},
        {"testDirection", testDirection},
        {"testIdleLandscape", testIdleLandscape},
        {"testIdleEveryControl", testIdleEveryControl},
        {"testFollow", testFollow},
        {"testWindow", testWindow},
        {"testConservation", testConservation},
        {"testPitch", testPitch},
        {"testScanBandLimit", testScanBandLimit},
        {"testRealtimeSafety", testRealtimeSafety},
        {"testLiveChanges", testLiveChanges},
        {"testParametricResonance", testParametricResonance},
        {"testEdgeCases", testEdgeCases},
        {"testBoxWidth", testBoxWidth},
        {"testExtraPhysics", testExtraPhysics},
        {"testVoice", testVoice},
        {"testLiveModulation", testLiveModulation},
        {"testPacketGauge", testPacketGauge},
        {"testLeakLatch", testLeakLatch},
        {"testLeakPacketChange", testLeakPacketChange},
        {"testLfoRebuildSkip", testLfoRebuildSkip},
        {"testPolyMonoIdentity", testPolyMonoIdentity},
        {"testPolyVoices", testPolyVoices},
        {"testPolyBendAndInput", testPolyBendAndInput},
        {"testPolySteal", testPolySteal},
        {"testPolyModeSwitch", testPolyModeSwitch},
        {"testPolySnapshotSilent", testPolySnapshotSilent},
        {"testPolyFadingFreeFirst", testPolyFadingFreeFirst},
        {"testPolyStepping", testPolyStepping},
        {"testLaneReads", testLaneReads},
        {"testPolyHandOff", testPolyHandOff},
        {"testPolyBudget", testPolyBudget},
        {"testPolyLanePitch", testPolyLanePitch},
        {"testPolyLaneIndependence", testPolyLaneIndependence},
        {"testPolyLaneNorm", testPolyLaneNorm},
        {"testPolyDispatch", testPolyDispatch},
        {"testPolyRealtime", testPolyRealtime},
        {"testPolyMixLevel", testPolyMixLevel},
        {"testPolyTiming", testPolyTiming},
        {"testFeatureCost", testFeatureCost},
        {"testCost", testCost},
    };
    for (const auto& t : tests) {
        bool run = argc < 2;
        for (int i = 1; i < argc; ++i) run = run || std::strstr(t.name, argv[i]) != nullptr;
        if (run) t.run();
    }
    std::printf(gFailures ? "\n%d FAILURE(S)\n" : "\nall tests passed\n", gFailures);
    return gFailures ? 1 : 0;
}
