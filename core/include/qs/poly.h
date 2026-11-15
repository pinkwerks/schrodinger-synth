// Polyphonic wrapper around qs::Engine: up to kMaxVoices engines on one grid size,
// mixed into one stereo output.
//
// C++17 standard library only, plus compiler intrinsics in core/src/lanes.cpp behind
// run-time CPU checks. The constructor and prepare() allocate (every voice's Engine, the
// mixing scratch and the SIMD lane bank); every other method is real-time safe (no
// allocation, locks, I/O or exceptions) and is meant to be called from the audio
// thread only, exactly as in engine.h.
//
// Modes (setPolyphony):
//   1      Mono. Voice 0 is a plain Engine: every call is forwarded to it unchanged and
//          process() writes its output directly, so the result is bit-identical to a
//          single Engine fed the same calls (setPitchBend scales the frequencies it is
//          given; at 1, the default, they reach it unchanged). noteOn on a sounding voice restarts it
//          (Engine::noteOn), noteOff ignores the key, and the caller owns legato
//          through setPitch, as the plugin's held-key stack does today.
//   2..8   Poly with that many voices. Each key gets its own voice, chosen in order:
//            1. the voice already sounding that key (a retrigger),
//            2. a free voice (idle, or its release has finished),
//            3. a voice already fading out with nothing to start next (after a polyphony
//               switch): the note starts when that fade ends, never later than a steal,
//            4. the voice that has been releasing longest,
//            5. the oldest held voice (by noteOn order).
//          Every takeover of a voice that still sounds (retrigger or steal) fades that
//          voice out over kStealSeconds (a raised-cosine ramp on its own output, kept
//          in the voice slot) and starts the new note on it when the fade ends, sample
//          accurately inside the block. A stolen note therefore starts kStealSeconds
//          late, and the voice count never exceeds the polyphony. A noteOff for a note
//          still waiting for its fade is kept: the note starts and is released after
//          sounding for as long as its key was held. A second steal of a voice that is
//          already fading replaces the waiting note and does not restart the ramp.
//          setPitch is ignored in poly mode; setPitchBend moves every voice.
//
// Mixing (poly only): out = tanh(kMixDrive * sum of the voices' outputs), per channel, a
// sound passed to process() (addLeft / addRight) counting as one more voice in the sum.
// Each voice is a full Engine, so its output is already soft-clipped by its own tanh;
// the mix curve keeps the poly sum inside +-1. kMixDrive = 1.08 is the drive that keeps one
// voice at full gain closest to a single Engine. Measured 2026-11-14 by the test "poly
// mixing level" in core/tests/tests.cpp (the 4 reference cases x Probe/Scan, one
// 220 Hz note, velocity 1, RMS of both channels against the Engine alone):
//   gain 1.0  -3.6% .. +4.4%      gain 0.5  +3.4% .. +7.0%      gain 0.25  +6.7% .. +7.7%
// Quiet voices come out up to 8% (0.6 dB) louder, because the curve's small-signal slope
// is kMixDrive. An 8-note chord at gain 1.0 (Probe) sits 1.9 to 3.7 dB below the linear
// sum, with 0.1% to 4.7% of its samples above 0.95: saturated softly, never flat-topped.
//
// setPolyphony takes effect at once. Lowering the count fades out the voices above
// it; switching between mono and poly fades out every voice (held keys are forgotten).
// A voice keeps the mix of the mode it started in while it fades, so a mono note fades
// out without the curve and a poly chord fades out through it. For those kStealSeconds
// after any switch between mono and poly, a note started in the new mode adds to the
// voices fading out of the old one (a new poly note to the raw mono one, or a new raw
// mono note to the chord's curve), so the output is not strictly bounded by 1: the test
// "switching polyphony" measures a mono note started on a free voice 0 over a fading
// chord. The default is mono, so a caller that replaces an Engine with a PolyEngine keeps
// today's sound unchanged.
//
// Stepping (poly, and mono while a voice fades): the cost is the Crank-Nicolson step, a
// serial sweep over the grid per voice whose dependency chain, not its arithmetic, sets
// its speed. process() therefore runs every sounding voice sample by sample and steps the
// voices that need a solver step at that sample together, in one of three ways
// (setStepping):
//   Lanes     The default. Each voice owns one lane of a lane-major bank (grid point j of
//             all 8 voices side by side; core/src/lanes.h), and one vector sweep steps
//             them all: their chains run in the vector's lanes. On Avx512 one vector holds
//             all 8 lanes, so 8 voices cost about what one does; Avx2 costs about a quarter
//             more for 8 voices than for one, and Sse2 and Portable nearly three times
//             as much (see "CPU budget"). The kernel solves the same system as Engine's own
//             step, rearranged so that the chain from one grid point to the next is a
//             single complex multiply-add (fused, on AVX2 and AVX-512), so it is equal up
//             to rounding, not bit for bit. One lane step is within 2.9e-15 of Engine's
//             scalar step from the same input, relative to the peak |psi|, on all four
//             patches in Probe (the square well and the barrier box with the absorber) on
//             the best kernel, and within 1.3e-14 on each of the four kernels on the square
//             well with the absorber and high notes (Stepping::LanesChecked; the tests allow
//             1e-13). With that step's result kept in the lane, the output and every state
//             equal the fused sweep's bit for bit. Over a whole run
//             the roundings add up differently: the test "lanes against the scalar fused
//             sweep" (3.1 s of chords with steals, retriggers, two LFOs, the absorber, live
//             packet changes and a trip through mono, each patch in Probe) measures the
//             output within 6e-8 (one float step) and, on the harmonic, square and double
//             well, every voice's state within 6e-11 of its peak |psi| up to a global phase,
//             with the same simulated time; the tests allow 2.5e-7 and 1e-8. That phase is
//             the solver's gauge: a packet change moves it by the packet's mean energy,
//             which carries rounding, and for one packet change the read-out turns the
//             state back by the same amount. Repeated packet changes (an LFO on a packet
//             target changes the packet at every control tick) feed the rounding back
//             through the next mean energy and amplify it: on the barrier box the lanes'
//             state parts from the fused sweep's by 8.4e-7 in that test, and a build of the
//             scalar sweep that contracts to FMA parts from the default build by about as
//             much (7.3e-7 at the point where the lanes reach 8.4e-7), so no whole-run
//             state bound holds there for any change of rounding. The norm drifts as in
//             the scalar sweep: 3.5e-11 against 3.8e-11 over 2.3 million voice steps
//             without the end-of-block renormalise. A note started in mono and every
//             Scan voice (one solver advance per hop) stay on the scalar fused sweep, so
//             mono is a plain Engine, bit for bit.
//   Fused     The scalar sweep of Engine::stepTogether for every voice: the voices' loops
//             interleaved, grid point j of each before j + 1, so their chains overlap; about
//             half the cost of PerVoice from 4 Probe voices up. Bit-identical to PerVoice in
//             the default -O3 build (a build that contracts to FMA may differ at rounding).
//   PerVoice  Each voice rendered on its own by Engine::process.
// A fourth, Stepping::LanesChecked, is the lanes with every step checked (a test hook).
// A voice that needs fewer steps than another at that sample sits out the later passes:
// its lane is masked (computed and not stored), so every voice takes exactly its own
// substeps and a held note is bit for bit the same whatever the other keys do (the test
// "a held note in the lanes"). Giving every lane the pass count of the dearest voice
// instead (each with dt = tau / passes) would cost no less (an Avx512 pass computes all 8
// lanes, and the narrower kernels skip only the vectors whose lanes have all finished),
// and make the low notes more accurate, but a held note would change whenever a key that
// needs more steps comes or goes. Rendered on the harmonic preset (Probe, 1 s), a held A4
// forced from its 2 steps to 6 moves its |psi|^2 pitch by 1.7 cents and its levels (the
// partials of Re psi) by -3.1 to +6.2 cents; C5 (2 steps) by 1.1 and -4.3 to +8.7 cents;
// G5 (3 steps) by 2.3 and -3.6 to +7.3 cents (2026-11-14).
//
// The lane kernel is chosen at run time from what the CPU has (bestLaneIsa; setLaneIsa
// forces another): Avx512 (one 8-lane vector per grid point), Avx2 (two of 4 lanes), Sse2
// (four of 2, the x86-64 baseline), Simd128 (four of 2 in WebAssembly SIMD128's f64x2, the
// widest vector wasm has: the browser's kernel, in every build with -msimd128, as
// web/build.sh makes qs.wasm) and Portable (2-lane generic vectors in plain C++: the only
// kernel elsewhere off x86-64). The library is a baseline x86-64 build: the AVX2 and AVX-512
// kernels get their instruction sets per function, so one binary runs on any x86-64 CPU.
// Avx512 and Avx2 agree bit for bit, and so do Sse2, Simd128 and Portable (Simd128 against
// Portable in wasm: web/test/node_test.mjs, which also measures one SIMD128 lane step within
// 1.8e-14 of the scalar step on the square well, the test allowing 1e-13, and the wasm
// output within one float step of native SSE2 at the same budget).
//
// CPU budget (poly): every sounding Probe voice may take at most passBudget() solver
// steps per sample (Engine::setMaxSubsteps), whatever the other voices do. On Avx512, and
// nearly on Avx2, a sample costs its number of passes times the price of one pass whatever
// the number of voices in it (8 x C7 at 6 steps against one C7: 54% and 53% of a core on
// AVX-512, 66% and 52% on AVX2). The 2-lane kernels price a pass by the vectors it uses
// (Sse2: 151% and 56%), so their budget is sized for 8 voices. passBudgetFor sets the
// budget from the CPU's best kernel, so that the dearest chord costs about what the
// dearest mono note does (one Engine at kMaxSubsteps, 62% of a core):
//   Avx512, Avx2     kPassBudgetFma = kMaxSubsteps, which never binds: every note from C7
//                    up takes kMaxSubsteps, and 8 voices at 6 steps cost 54% (AVX-512) and
//                    66% (AVX2), so every chord up to C8 at 48 kHz plays at its full need.
//   Sse2, Simd128,   kPassBudgetBase = 2: 8 voices at 2 steps cost 50%; at 6 they would
//   Portable         cost about 150%. Sse2 is what an x86-64 CPU without AVX2 and FMA gets,
//                    and every MSVC build (the AVX kernels need GCC or Clang); Simd128 is
//                    what the browser gets (the wasm table below: 8 voices at 2 steps take
//                    60% of the 2.67 ms quantum, at 6 about 150%); Portable is what every
//                    other architecture gets, ARM included. Portable's budget comes from
//                    its timings on x86-64: no other architecture was measured.
// The cap holds for a note played alone too, so on Sse2 and Portable a lone C7 in poly
// mode takes 2 steps: its |psi|^2 pitch is 8.5 cents below the same note at 6 steps (E7:
// 14.8 cents; the test "pitch of every voice of a chord", whose capped voices take the
// same steps alone or together), and its note pitch is -37 cents (the table below). A
// budget shared between the sounding voices would give a lone note more steps, but then a
// held note's steps, and so its pitch, would change whenever another key comes or goes.
// A capped voice takes longer steps, and Crank-Nicolson pulls its levels toward the
// packet's mean energy: the note goes flat, its outer partials most, as a single note
// above kMaxSubsteps does but further. Harmonic preset, note pitch (the population-
// weighted level spacing) / most-detuned partial below 0.45 sr, computed from the analysed
// levels (exact for a still potential; a render matched it to 0.5 Hz), 2026-11-14:
//   A4 (wants 2)   2 steps  -2 / -22 cents     1 step  -7 / -85
//   C7 (wants 8)   6 steps  -4 / -54           2 steps -37 / -417     1 step -129 / -1149
//   E7 (wants 9)   6 steps  -7 / -85           2 steps -57 / -606     1 step -189 / -1484
// Scan voices step once per hop and are not capped. Mono is not capped either: voice 0 is
// a plain Engine, and for the kStealSeconds after a switch to mono the chord fading out
// keeps its caps while voice 0 adds its own steps. A voice's cap depends only on the
// budget, so the output does not depend on where the host's blocks fall.
// The budget counts solver passes only. A control tick comes every 32 samples while an LFO
// is slow, but every 2 samples for one synced at twice a note from about C4 up, and each
// tick costs scalar code per voice on every kernel. An LFO on the probe, the scan speed or
// the gain costs nothing there (the row "probe x2"). Any target that moves V or the
// absorber makes the tick rebuild the voice's potential and its coefficients: about 14% of
// a core per voice at that rate on the harmonic preset, the coefficient recurrence most of
// it, and more on the square well and the barrier box, whose potential takes longer to
// build. A packet target moves the state at every tick and re-gauges it, which needs new
// coefficients too, and costs more still. With such an LFO 2 voices cost about 80% of a
// core, and 4 voices already exceed one core on every kernel (the rows "LFO x2"); 8 voices
// on a packet target cost about 2.8 to 2.9 cores on the AVX kernels and 3.6 on the 2-lane
// ones.
//
// The drive (Params::driveAmount) is not in the budget, which counts solver passes only. It
// never rebuilds the coefficients: each driving voice multiplies its state by a phase kick
// once per sample (in its lane, when the lane holds the state) and rebuilds the kick's table
// at least 16 times per drive cycle (every 2 samples from about 1.5 kHz for a gap near eRef,
// or from about A4 at Drive to 3 up). Follow packet (a sum over the grid per sample) and a
// followed window (two window reads per sample) are outside the budget too. All three read
// or change the state where it is, so a voice that uses them keeps its lane: the drive adds
// about 14 points of a core to 8 voices at A4 on AVX-512 (19% -> 33%), Follow with Probe
// width 2 about 12 to the C5..E7 chord (54% -> 66%; the rows "drive" and "follow w2" below).
//
// Measured 2026-11-14 by the test "poly cost" (Ryzen 9 9955HX3D, which has AVX-512; load
// average 4.6 to 8.6 from other work; plain -O3, harmonic preset, every voice at its full
// need, % of one core; each cell the lowest of 3 runs of the test, each the best of 3):
//   notes              voices steps  avx512   avx2   sse2  portable   fused  per-voice
//   A2 (110 Hz)           8      1    10.1   11.5   26.0    26.0     39.1     83.1
//   A4 (440 Hz)           8      2    19.1   22.2   50.3    51.1     76.2    165.5
//   C5..E7                8   2..6    55.2   64.6  140.3   140.8    171.9    363.9
//   C7 (2093 Hz)          8      6    53.6   65.8  151.0   152.9    230.6    497.9
//   C7 (2093 Hz)          1      6    52.9   52.2   55.6    56.0     62.2     61.9
//   A4, leak 0.2          8      2    19.1   22.2   50.2    50.8     84.5    165.4
//   C5..E7, LFO 3 Hz      8   2..6    61.6   71.3  146.0   145.1    173.9    367.6
//   C5..E7, LFO x2        8   2..6   164.9  173.4  245.1   243.6    258.5    453.1
//   C5..E7, LFO x2        4   2..6   108.7  105.3  120.6   120.1    130.3    220.8
//   C5, E7, LFO x2        2   2..6    80.5   79.1   80.9    81.1     85.7    104.6
//   C5, LFO x2            1      2    32.1   31.0   31.8    32.0     32.1     31.8
//   C5..E7, probe x2      8   2..6    55.4   65.8  142.8   141.6    168.8    362.5
//   C5..E7, packet x2     8   3..6   275.8  288.8  364.9   365.8    377.0    595.7
//   A4, drive 0.1         8      2    33.1   36.8   64.1    65.6     84.2    174.9   (*)
//   C7, drive 0.1         8      6    71.3   83.0  165.7   169.8    238.2    505.7   (*)
//   A4, drive to 3        8      2    37.1   40.8   68.2    69.4     88.4    178.1   (*)
//   C5..E7, follow w2     8   2..6    66.2   76.3  150.3   149.5    175.4    365.4   (*)
//   C5..E7, Scan          8      1    10.4   10.4   10.4    10.4     10.4     10.8
// (*) measured 2026-11-15, one run of the test (load average 3.5), the drive at amount 0.1
// to the next level up or 3 up, Follow packet with Probe width 2.
// The LFO rows put LFO 1 on depth (amount 0.3) at 3 Hz or synced at twice the note, the
// rows "probe x2" and "packet x2" on the probe and the packet position, synced at twice the
// note. The absorber costs the lanes nothing (its factor is folded into their
// coefficients). Scan voices stay on the fused sweep, so the lane columns of the Scan row
// are that sweep.
//
// WebAssembly (qs.wasm, web/build.sh): measured 2026-11-15 in Node 24 on the same laptop
// (load average 6 to 8 from other work), microseconds per 128-sample quantum at 48 kHz
// (2667 is real time), harmonic preset, every voice its own key, each cell the best of 3
// means over 1 s; Chrome 157 headless gave the same within 10% (762 and 1565 for C5..E7 x 4
// and x 8 at budget 2, 1686 for one Engine at A6):
//   notes        voices budget steps  simd128 portable  fused
//   A2 (110 Hz)     4      2      1       370      369     676
//   A2 (110 Hz)     8      2      1       839      810    1395
//   A4 (440 Hz)     4      2      2       811      788    1375
//   A4 (440 Hz)     8      2      2      1616     1627    2734
//   C5..E7          4      2      2       793      786    1378
//   C5..E7          4      6   2..6      1880     1910    2742
//   C5..E7          8      2      2      1600     1588    2656
//   C5..E7          8      3   2..3      2513     2640    3819
//   C5..E7          8      6   2..6      4000     4189    5870
// A pass costs about 200 per pair of sounding voices (the kernel alone: 1.6 us per 2-lane
// vector and step), so the cost grows with the voices, as Sse2's does natively; one scalar
// Engine step costs about 280, an Engine at A6 (6 steps) about 1700. Simd128 measures the same
// as Portable, whose generic vectors the compiler already lowers to f64x2.
#pragma once

#include <cstdint>
#include <memory>
#include <vector>

#include "qs/engine.h"

namespace qs {

constexpr int kMaxVoices = 8;
constexpr real kMixDrive = 1.08;       // see "Mixing" above
constexpr real kStealSeconds = 0.005;  // fade-out of a stolen or retriggered voice

// The instruction set of the lane kernel (see "Stepping" above).
enum class LaneIsa : int { Portable = 0, Sse2 = 1, Avx2 = 2, Avx512 = 3, Simd128 = 4 };
// How process() steps the voices: Lanes (the default); Fused, every voice in the scalar
// fused sweep (Engine::stepTogether); PerVoice, each voice by its own Engine::process.
// Fused and PerVoice are the references the tests compare the lanes with. LanesChecked, a
// test hook, runs the lanes and checks every lane step against Engine's scalar step from
// the same input (so it is dearer than Lanes: each lane step also runs that scalar step
// for each of its voices), then keeps the scalar result in the lane: laneCheckResidual()
// is the kernel's error per step, and the output is the fused sweep's bit for bit while
// everything around the kernel (the lane's hand-offs, read-out and renormalise) is right.
enum class Stepping : int { Lanes = 0, Fused = 1, PerVoice = 2, LanesChecked = 3 };

// Most solver passes per sample (see "CPU budget" above), by the CPU's best lane kernel.
constexpr int kPassBudgetFma = kMaxSubsteps;  // Avx512, Avx2: never binds
constexpr int kPassBudgetBase = 2;            // Sse2, Simd128, Portable

namespace lanes {
struct Bank;
}

class PolyEngine {
public:
    // maxVoices is clamped to 1..kMaxVoices; gridPoints as Engine. Allocates.
    explicit PolyEngine(int maxVoices = kMaxVoices, int gridPoints = 512);
    ~PolyEngine();
    PolyEngine(const PolyEngine&) = delete;
    PolyEngine& operator=(const PolyEngine&) = delete;

    // Allocates. process() may be called with any n; blocks longer than maxBlockSize
    // are rendered in chunks in poly mode (mono passes n straight to the Engine).
    void prepare(double sampleRate, int maxBlockSize);

    void setParams(const Params& p);      // RT. Shared by every voice, forwarded as is
    void setReferenceEnergy(real eRef);   // RT. Forwarded; each voice latches it at its own noteOn
    void setDrive(real eFrom, real eTo, real dipole);  // RT. Forwarded; each voice latches it likewise
    void setPolyphony(int voices);        // RT. 1 = mono, 2..maxVoices() = poly (clamped)

    void noteOn(int key, real freqHz, float velocity);  // RT
    void noteOff(int key);                              // RT. Mono: key ignored
    void setPitch(real freqHz);                         // RT. Mono legato only
    void allNotesOff();                                 // RT. Releases every note (no cut)
    // RT. Pitch bend: every voice plays at its note's frequency times `factor` (1 = none;
    // a factor that is not finite and positive is ignored). The sounding voices move at once
    // (Engine::setPitch: no restart), and notes started later start bent. At 1 every
    // frequency reaches the voices unchanged, bit for bit.
    void setPitchBend(real factor);

    // RT, overwrites. addLeft / addRight (both null, or both n samples that do not overlap
    // left / right) are another sound mixed in as one more voice: in poly mode they join the
    // voices' sum before the mix curve, out = tanh(kMixDrive * (sum + add)), and in mono they
    // are added to the output as mono plays its voice, without the curve.
    void process(float* left, float* right, int numSamples, const float* addLeft = nullptr,
                 const float* addRight = nullptr);

    // RT. The most recently started voice that is still sounding, otherwise the last
    // one started, as silent (active false, envelope 0): its frozen state, or the idle
    // preview (Snapshot::preview) when the landscape has changed since it started. serial
    // counts snapshot() calls on this PolyEngine.
    void snapshot(Snapshot& out) const;

    int activeVoices() const;  // RT. Voices producing sound, fading ones included

    // Diagnostics and test hooks.
    int polyphony() const;
    int maxVoices() const;
    const Engine& voice(int index) const;  // 0 <= index < maxVoices()
    bool voiceSounding(int index) const;
    // RT. See Stepping; Lanes is the default.
    void setStepping(Stepping stepping);
    Stepping stepping() const;
    // LanesChecked: the largest max |lane - scalar| / peak |psi| of one lane step since the
    // last setStepping (0 when no lane step was checked).
    double laneCheckResidual() const;
    // The lane kernel: bestLaneIsa() unless a test forces another. setLaneIsa is RT and
    // returns false, changing nothing, when this build or CPU lacks the kernel.
    static bool laneIsaAvailable(LaneIsa isa);
    static LaneIsa bestLaneIsa();
    bool setLaneIsa(LaneIsa isa);
    LaneIsa laneIsa() const;
    // RT. The CPU budget in solver passes per sample (1..kMaxSubsteps); the constructor
    // sets passBudgetFor(bestLaneIsa()), and setLaneIsa leaves it as it is.
    static int passBudgetFor(LaneIsa isa);
    void setPassBudget(int passes);
    int passBudget() const;

private:
    struct Pending {
        bool active = false;
        int key = -1;
        real freq = 110.0;
        float velocity = 1.0f;
        bool released = false;
        int age = 0;      // samples since it was requested
        int heldFor = 0;  // samples its key was held, once released
        std::uint64_t order = 0;
    };
    struct Slot {
        std::unique_ptr<Engine> engine;
        enum class State { Free, On, Fading } state = State::Free;
        int key = -1;
        real freq = 110.0;     // the note's frequency before the pitch bend
        bool held = false;
        std::uint64_t startOrder = 0, releaseOrder = 0;
        int fadePos = 0;
        int offCountdown = 0;  // samples until a deferred noteOff
        bool raw = false;      // started in mono: mixed without the curve, as mono plays it
        bool orderDue = false; // fused path: releaseOrder is assigned after the chunk
        Pending pending;
    };

    bool sounding(const Slot& s) const;
    void startFade(Slot& s);
    void finishFade(Slot& s, bool deferOrder = false);
    void startNow(Slot& s, int key, real freqHz, float velocity, std::uint64_t order);
    void shareSteps();
    void renderSlot(Slot& s, float* l, float* r, int n);
    void renderMix(float* left, float* right, int n, const float* addL, const float* addR);
    void renderMixFused(float* left, float* right, int n, const float* addL, const float* addR);
    void mixOut(float* left, float* right, int n, const float* addL, const float* addR);

    std::vector<Slot> slots_;
    int polyphony_ = 1;
    int maxBlock_ = 1024;
    double sampleRate_ = 48000.0;
    std::vector<float> ramp_, vl_, vr_;
    std::vector<float> slotL_, slotR_;  // fused path: each slot's output, maxBlock apart
    std::vector<double> mixL_, mixR_, rawL_, rawR_;
    std::uint64_t order_ = 0;
    int lastStarted_ = 0;
    int restartAt_ = 0;  // renderSlot: sample where a waiting note started
    mutable std::uint64_t serial_ = 0;
    Stepping stepping_ = Stepping::Lanes;
    double laneResidual_ = 0.0;
    std::unique_ptr<lanes::Bank> lanes_;           // allocated by the first prepare()
    void (*kernel_)(const lanes::Bank&, unsigned) = nullptr;
    LaneIsa laneIsa_ = LaneIsa::Portable;
    int passBudget_ = kMaxSubsteps;
    real bend_ = 1.0;  // setPitchBend
};

}  // namespace qs
