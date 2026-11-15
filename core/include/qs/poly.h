// Polyphonic wrapper around qs::Engine: up to kMaxVoices engines on one grid size,
// mixed into one stereo output.
//
// C++17 standard library only. The constructor and prepare() allocate (every voice's
// Engine and the mixing scratch); every other method is real-time safe (no
// allocation, locks, I/O or exceptions) and is meant to be called from the audio
// thread only, exactly as in engine.h.
//
// Modes (setPolyphony):
//   1      Mono. Voice 0 is a plain Engine: every call is forwarded to it unchanged and
//          process() writes its output directly, so the result is bit-identical to a
//          single Engine fed the same calls. noteOn on a sounding voice restarts it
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
//          setPitch is ignored in poly mode.
//
// Mixing (poly only): out = tanh(kMixDrive * sum of the voices' outputs), per channel.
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
// serial sweep over the grid per voice that leaves the CPU waiting on its dependency
// chain. process() therefore runs every sounding voice sample by sample and steps all
// the voices that need a solver step at that sample in one fused loop over the grid
// (Engine::stepTogether), so their chains overlap. A voice with fewer substeps drops out
// of the later passes. The output equals rendering each voice on its own
// (setFusedStepping(false), kept for the test "fused stepping against per-voice
// stepping", which allows 1e-6): bit-identical in the default -O3 build; a build that
// contracts to FMA may differ at rounding (not measured).
// The ceiling is the multiplier throughput of scalar code, not the chain: fusing roughly
// halves the cost of 4 or more Probe voices, and Scan, whose cost is its wavetable FFTs,
// gains about 5%.
//
// CPU budget (poly): the solver passes of one sample may cost at most kPolyStepBudget,
// where a fused pass that steps g voices costs max(g, 2). That is the measured price: one
// fused pass costs 10.5% of a core for 1 voice, 11% for 2, then about 5% per voice (39%
// for 8; Ryzen 9 9955HX3D, 2026-11-14). 12 is one voice at kMaxSubsteps (6 passes of 2,
// 63% of a core), so a chord costs about what the dearest mono note does: every chord
// shape measured at the budget, high voices over low ones included, takes 58% to 67%.
// Before each chunk of process(), and after noteOn and setPolyphony, the sounding Probe
// voices share it (Engine::setMaxSubsteps): caps come down one step at a time, first
// where a cap is above its voice's need, then on voices fading out, then on the voice
// with the most steps (on a tie, the larger need, then the later slot), so the highest
// notes give way first and only notes that need fewer steps than the rest get keep their
// need. A capped voice takes longer steps, and Crank-Nicolson pulls its levels toward the
// packet's mean energy: the note goes flat, its outer partials most, as a single note
// above kMaxSubsteps does but further. Harmonic preset, note pitch (the population-
// weighted level spacing) / most-detuned partial below 0.45 sr, computed from the analysed
// levels (exact for a still potential; a render matched it to 0.5 Hz), 2026-11-14:
//   A4 (wants 2)   2 steps  -2 / -22 cents     1 step  -7 / -85
//   C7 (wants 8)   6 steps  -4 / -54           2 steps -37 / -417     1 step -129 / -1149
//   E7 (wants 9)   6 steps  -7 / -85           2 steps -57 / -606     1 step -189 / -1484
// At this budget 8 x A4 and the chord C5..E7 both get 2 2 2 2 1 1 1 1 steps (the top four
// notes of the chord 1 to 2 semitones flat); 16 would give every voice of either 2 steps,
// at about 80% of a core. Scan voices step once per hop and are not capped.
// Mono is not capped either: voice 0 is a plain Engine, and for the kStealSeconds after a
// switch to mono the chord fading out keeps its caps while voice 0 adds its own steps.
// The price is the fused path's; per-voice stepping (setFusedStepping(false)) costs about
// twice as much. A cap moves only between chunks, so a voice whose release or fade ends
// inside a chunk hands its share on at the next one, and a note that starts at the end of
// a fade keeps that voice's cap until then: over the budget, the output depends on where
// the host's blocks fall.
//
// The drive (Params::driveAmount) is not in the budget, which counts solver passes only. It
// never rebuilds the coefficients: each driving voice multiplies its state by a phase kick
// once per sample and rebuilds the kick's table at least 16 times per drive cycle (every 2
// samples from about 1.5 kHz for a gap near eRef, or from about A4 at Drive to 3 up). That
// costs about a quarter of a fused pass per voice, a price that does not grow with the pitch
// (the rows below). Follow packet (a sum over the grid per sample, about 1% of a core per
// voice) and a followed window (two window reads per sample) are outside the budget too:
// 8 voices on the narrowest square well with Follow and Probe width 6 measured 39% -> 62% of
// a core (2026-11-15).
//
// Measured 2026-11-14 by the test "poly cost" (Ryzen 9 9955HX3D, plain -O3, harmonic
// preset, % of one core, per-voice stepping -> fused, best of 3 runs of the test):
//   Probe A2, 8 voices (1 step each)             84% -> 39%
//   Probe A2..A4 chord, 8 voices (1..2 steps)   105% -> 50%
//   Probe A4, 8 voices (want 2, get 1..2)       125% -> 59%    uncapped 168% -> 79%
//   Probe C5..E7 chord, 8 voices (want 2..6, get 1..2)  126% -> 59%    uncapped 368% -> 178%
//   Probe C7, 8 voices (want 6, get 1..2)       125% -> 58%    uncapped 496% -> 235%
//   Probe A4, 8 voices, absorber on (leak 0.2)  125% -> 65%
//   Probe A4, 8 voices, drive 0.1               131% -> 66%    (2026-11-15, load average 4 to 7)
//   Probe C7, 8 voices, drive 0.1               135% -> 70%    (2026-11-15)
//   Probe A4, 8 voices, drive 0.1, Drive to 3   135% -> 70%    (2026-11-15)
//   Scan, 8 voices                             10.3% -> 9.7%
#pragma once

#include <cstdint>
#include <memory>
#include <vector>

#include "qs/engine.h"

namespace qs {

constexpr int kMaxVoices = 8;
constexpr real kMixDrive = 1.08;       // see "Mixing" above
constexpr real kStealSeconds = 0.005;  // fade-out of a stolen or retriggered voice
constexpr int kPolyStepBudget = 12;    // see "CPU budget" above
static_assert(kPolyStepBudget >= kMaxVoices, "every voice needs at least one step per sample");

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

    void process(float* left, float* right, int numSamples);  // RT, overwrites

    // RT. The most recently started voice that is still sounding, otherwise the last
    // one started, as silent: its frozen state, or the idle preview (Snapshot::preview) when
    // the landscape has changed since it started. serial counts snapshot() calls on this
    // PolyEngine.
    void snapshot(Snapshot& out) const;

    int activeVoices() const;  // RT. Voices producing sound, fading ones included

    // Diagnostics and test hooks.
    int polyphony() const;
    int maxVoices() const;
    const Engine& voice(int index) const;  // 0 <= index < maxVoices()
    bool voiceSounding(int index) const;
    // RT. true (the default): fused stepping; false: each voice rendered on its own by
    // Engine::process, the reference the fused path is tested against.
    void setFusedStepping(bool fused);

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
    static int stepCost(const int* steps, int count);
    void renderSlot(Slot& s, float* l, float* r, int n);
    void renderMix(float* left, float* right, int n);
    void renderMixFused(float* left, float* right, int n);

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
    bool fused_ = true;
};

}  // namespace qs
