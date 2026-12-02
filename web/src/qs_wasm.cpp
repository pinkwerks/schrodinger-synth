// Flat C API over qs::Engine for WebAssembly (and for the native test harness,
// which compiles this same file so both sides call the engine identically).
//
// Every value crosses as a number or a pointer into linear memory. Buffers are
// allocated with qs_malloc and released with qs_free.
//
// Params array: QS_PARAM_COUNT (36) doubles, in qs::Params field order. Enum fields
// carry their integer value; bool fields are 0 or 1.
//    0 potential    (0 Harmonic, 1 SquareWell, 2 DoubleWell, 3 BarrierBox)
//    1 mapping      (0 Probe, 1 Scan)
//    2 output       (0 ReIm, 1 Prob, 2 Mono, 3 Position, 4 Direction)
//    3 mass         4 depth        5 width
//    6 packetPos    7 momentum     8 packetWidth
//    9 probePos    10 scanSpeed
//   11 lfoTarget    (qs::LfoTarget, 0 Depth .. 15 Gain, 16 DriveAmount, 17 ProbeWidth)
//   12 lfoRate (Hz)  13 lfoAmount   14 lfoSync (0/1)   15 lfoRatio (x note frequency)
//   16 lfo2Target   17 lfo2Rate     18 lfo2Amount      19 lfo2Sync    20 lfo2Ratio
//   21 gain        22 attack      23 decay       24 sustain     25 release
//   26 boxWidth    27 anharmonic  28 field       29 leak
//   30 lean (shown as Stretch)
//   31 barriers (1..8)   32 driveAmount (0..1)   33 driveStep (+-1..3; 0 reads as 1)
//   34 probeFollow (0 Fixed, 1 Follow packet)   35 probeWidth (0..6)
//
// Snapshot buffer: QS_SNAP_HEADER floats, then n floats each of re, im, prob, v
// (header + 4 n floats in total; at most QS_SNAP_HEADER + 4 * kMaxGrid).
//    0 n            1 xMin         2 xMax         3 vDisplayMax
//    4 time         5 norm         6 energy       7 probeX
//    8 scanLo       9 scanHi      10 substeps    11 eRef
//   12 active (0/1) 13 serial (low 24 bits exact)
//   14 envelope (the ADSR's level 0..1, before velocity and gain; 0 when idle)  15 reserved (0)
//   16 probeX2     17 probeWidth  18 meanX       19 driveGap
//   20 preview (0/1)  21 driveField (D now)  22 driveAmp (A)  23 reserved (0)
//
// Analysis buffer (qs_analyse): QS_ANALYSIS_COUNT doubles
//    0 valid (0/1)  1 eRef  2 eMean  3 eSpread  4 eClassical  5 levels (n, at most 64)
//    6 .. 69   the n most populated levels' energies (by population; 0 past n)
//   70 .. 133  their populations
//  134 driveFrom  135 driveTo  136 driveDipole   the drive's level pair (qs::Analysis)
//  137 driveValid (0/1)   the engine will drive that pair (its own test, Analysis::driveValid)
//
// The drive's pair reaches an engine through qs_set_drive(h, from, to, dipole), with the
// values qs_analyse wrote (0, 0, 0 = not known), next to qs_set_reference_energy.
//
// Voice (the choir, qs::Voice in core/include/qs/voice.h): each engine handle owns
// one formant voice that shapes the engine's output in place. A voice frame is
// QS_VOICE_FIELDS (13) floats: F1 F2 F3 F4, B1 B2 B3 B4, voiced, aspiration,
// frication, fricF, fricB. Sample times are doubles counting the samples the voice
// has processed (qs_voice_now), exact integers up to 2^53; the caller keeps that
// clock aligned with its own. The voice starts disabled, prepared at 48 kHz, on "ah".
//    qs_voice_reset(h, sr)          a fresh voice: clock 0, nothing pending, filters at rest
//    qs_voice_prepare(h, sr)        sample rate only (keeps the clock and the queue)
//    qs_voice_enable(h, on)         qs_voice_process does nothing while disabled
//    qs_voice_set_vowel(h, i)       steady vowel 0..4 (ah eh ee oh oo), drops anything scheduled
//    qs_voice_set_now(h, frame)     steady shape from 13 floats, drops anything scheduled
//    qs_voice_vowel(i, out)         writes vowel i's 13 floats to out
//    qs_voice_schedule(h, at, f)    frame f at sample `at` (non-decreasing; an earlier one
//                                   clears what is pending); returns 0 when the queue is full
//    qs_voice_clear(h)              drops what is scheduled; the shape reached so far holds
//    qs_voice_process(h, l, r, n)   shapes l and r in place; run right after qs_process
//
// Poly (qs::PolyEngine in core/include/qs/poly.h, which documents voice allocation,
// stealing, the mix curve, the lanes and the pass budget): a handle of its own, separate
// from the qs_create handles above, with no formant voice.
//    qs_poly_create(maxVoices, n)        maxVoices 1..8 Engines on n grid points (allocates); mono
//    qs_poly_destroy(p)
//    qs_poly_prepare(p, sr, maxBlock)    allocates
//    qs_poly_set_params(p, params)       the params array above, for every voice
//    qs_poly_set_reference_energy(p, e)  each voice latches it at its own note-on
//    qs_poly_set_drive(p, from, to, dip) the drive's pair, as qs_set_drive; each voice latches it likewise
//    qs_poly_set_polyphony(p, v)         1 mono, 2..maxVoices poly (clamped)
//    qs_poly_note_on(p, key, hz, vel)    key: any int naming the note (its note-off uses it)
//    qs_poly_note_off(p, key)            mono: the key is ignored
//    qs_poly_set_pitch(p, hz)            mono legato only
//    qs_poly_set_pitch_bend(p, factor)   every voice's frequency times factor (1 = none)
//    qs_poly_all_notes_off(p)            releases every note
//    qs_poly_process(p, l, r, n, al, ar) overwrites l, r; al, ar (both 0, or n samples apart
//                                        from l, r) are mixed in as one more voice, before
//                                        the poly mix curve
//    qs_poly_snapshot(p, out)            the newest sounding voice, layout as qs_snapshot
//    qs_poly_active_voices(p)            voices producing sound, fading ones included
//    qs_poly_set_pass_budget(p, k), qs_poly_pass_budget(p)     solver passes per sample, 1..6
//    qs_poly_lane_isa(p), qs_poly_set_lane_isa(p, isa)         qs::LaneIsa (4 Simd128 here);
//                                        set returns 0 and changes nothing when unavailable
//    qs_poly_set_stepping(p, s), qs_poly_lane_residual(p)      qs::Stepping; test hooks
//    qs_poly_voice_substeps(p, i), qs_poly_voice_sounding(p, i), qs_poly_polyphony(p),
//    qs_poly_max_voices(p)               diagnostics
#include "qs/engine.h"
#include "qs/poly.h"
#include "qs/voice.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <new>

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#define QS_API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define QS_API extern "C"
#endif

namespace {

constexpr int kParamCount = 36;
constexpr int kSnapHeader = 24;
constexpr int kAnalysisLevels = 64;  // qs::Analysis::energy / population
constexpr int kAnalysisCount = 6 + 2 * kAnalysisLevels + 4;

struct Handle {
    qs::Engine engine;
    qs::Snapshot snap;  // ~16 KB: lives on the heap with the engine, not on the stack
    qs::Voice voice;    // ~246 KB (its frame queue): never copied or built on the stack
    bool voiceOn = false;
    explicit Handle(int n) : engine(n) {}
};

struct PolyHandle {
    qs::PolyEngine poly;
    qs::Snapshot snap;
    PolyHandle(int voices, int n) : poly(voices, n) {}
};

// The snapshot buffer layout (see the top of this file); returns the floats written.
int writeSnapshot(const qs::Snapshot& s, float* out) {
    const int n = std::clamp(s.n, 0, qs::kMaxGrid);
    out[0] = static_cast<float>(n);
    out[1] = static_cast<float>(s.xMin);
    out[2] = static_cast<float>(s.xMax);
    out[3] = static_cast<float>(s.vDisplayMax);
    out[4] = static_cast<float>(s.time);
    out[5] = static_cast<float>(s.norm);
    out[6] = static_cast<float>(s.energy);
    out[7] = static_cast<float>(s.probeX);
    out[8] = static_cast<float>(s.scanLo);
    out[9] = static_cast<float>(s.scanHi);
    out[10] = static_cast<float>(s.substeps);
    out[11] = static_cast<float>(s.eRef);
    out[12] = s.active ? 1.0f : 0.0f;
    out[13] = static_cast<float>(s.serial & 0xFFFFFFu);
    out[14] = static_cast<float>(s.envelope);
    out[15] = 0.0f;
    out[16] = static_cast<float>(s.probeX2);
    out[17] = static_cast<float>(s.probeWidth);
    out[18] = static_cast<float>(s.meanX);
    out[19] = static_cast<float>(s.driveGap);
    out[20] = s.preview ? 1.0f : 0.0f;
    out[21] = static_cast<float>(s.driveField);
    out[22] = static_cast<float>(s.driveAmp);
    out[23] = 0.0f;
    float* re = out + kSnapHeader;
    float* im = re + n;
    float* prob = im + n;
    float* v = prob + n;
    std::copy(s.re.begin(), s.re.begin() + n, re);
    std::copy(s.im.begin(), s.im.begin() + n, im);
    std::copy(s.prob.begin(), s.prob.begin() + n, prob);
    std::copy(s.v.begin(), s.v.begin() + n, v);
    return kSnapHeader + 4 * n;
}

qs::VoiceFrame readFrame(const float* f) {
    qs::VoiceFrame v;
    for (int k = 0; k < qs::kVoiceFields; ++k) v[k] = f[k];
    return v;
}

template <typename E>
E choice(double v, int maxIndex) {
    const long i = std::lround(v);
    return static_cast<E>(std::clamp<long>(i, 0, maxIndex));
}

qs::Params readParams(const double* a) {
    qs::Params p;
    p.potential = choice<qs::Potential>(a[0], 3);
    p.mapping = choice<qs::Mapping>(a[1], 1);
    p.output = choice<qs::Output>(a[2], static_cast<int>(qs::Output::Direction));
    p.mass = a[3];
    p.depth = a[4];
    p.width = a[5];
    p.packetPos = a[6];
    p.momentum = a[7];
    p.packetWidth = a[8];
    p.probePos = a[9];
    p.scanSpeed = a[10];
    p.lfoTarget = choice<qs::LfoTarget>(a[11], qs::kLfoTargetCount - 1);
    p.lfoRate = a[12];
    p.lfoAmount = a[13];
    p.lfoSync = a[14] >= 0.5;
    p.lfoRatio = a[15];
    p.lfo2Target = choice<qs::LfoTarget>(a[16], qs::kLfoTargetCount - 1);
    p.lfo2Rate = a[17];
    p.lfo2Amount = a[18];
    p.lfo2Sync = a[19] >= 0.5;
    p.lfo2Ratio = a[20];
    p.gain = a[21];
    p.attack = a[22];
    p.decay = a[23];
    p.sustain = a[24];
    p.release = a[25];
    p.boxWidth = a[26];
    p.anharmonic = a[27];
    p.field = a[28];
    p.leak = a[29];
    p.lean = a[30];
    p.barriers = static_cast<int>(std::clamp<long>(std::lround(a[31]), 1, 8));
    p.driveAmount = a[32];
    {
        const long step = std::clamp<long>(std::lround(a[33]), -3, 3);
        p.driveStep = step == 0 ? 1 : static_cast<int>(step);
    }
    p.probeFollow = a[34] >= 0.5 ? 1 : 0;
    p.probeWidth = a[35];
    return p;
}

}  // namespace

QS_API int qs_param_count() { return kParamCount; }
QS_API int qs_snapshot_header() { return kSnapHeader; }
QS_API int qs_max_grid() { return qs::kMaxGrid; }
QS_API int qs_analysis_count() { return kAnalysisCount; }

QS_API void* qs_malloc(int bytes) { return std::malloc(static_cast<size_t>(std::max(bytes, 1))); }
QS_API void qs_free(void* p) { std::free(p); }

QS_API Handle* qs_create(int gridPoints) { return new (std::nothrow) Handle(gridPoints); }
QS_API void qs_destroy(Handle* h) { delete h; }

QS_API void qs_prepare(Handle* h, double sampleRate, int maxBlock) { h->engine.prepare(sampleRate, maxBlock); }
QS_API void qs_set_params(Handle* h, const double* params) { h->engine.setParams(readParams(params)); }
QS_API void qs_set_reference_energy(Handle* h, double eRef) { h->engine.setReferenceEnergy(eRef); }
QS_API void qs_set_drive(Handle* h, double eFrom, double eTo, double dipole) { h->engine.setDrive(eFrom, eTo, dipole); }
QS_API void qs_note_on(Handle* h, double freqHz, float velocity) { h->engine.noteOn(freqHz, velocity); }
QS_API void qs_note_off(Handle* h) { h->engine.noteOff(); }
QS_API void qs_set_pitch(Handle* h, double freqHz) { h->engine.setPitch(freqHz); }
QS_API void qs_process(Handle* h, float* left, float* right, int n) { h->engine.process(left, right, n); }

QS_API int qs_voice_fields() { return qs::kVoiceFields; }
QS_API int qs_voice_capacity() { return qs::Voice::kCapacity; }
QS_API void qs_voice_reset(Handle* h, double sampleRate) {
    // in place: a Voice is too large for the stack, so no temporary and no assignment
    h->voice.~Voice();
    new (&h->voice) qs::Voice(sampleRate);
}
QS_API void qs_voice_prepare(Handle* h, double sampleRate) { h->voice.prepare(sampleRate); }
QS_API void qs_voice_enable(Handle* h, int on) { h->voiceOn = on != 0; }
QS_API int qs_voice_enabled(Handle* h) { return h->voiceOn ? 1 : 0; }
QS_API void qs_voice_vowel(int index, float* out) {
    const qs::VoiceFrame v = qs::voiceVowel(index);
    std::copy(v.begin(), v.end(), out);
}
QS_API void qs_voice_set_vowel(Handle* h, int index) { h->voice.setNow(qs::voiceVowel(index)); }
QS_API void qs_voice_set_now(Handle* h, const float* frame) { h->voice.setNow(readFrame(frame)); }
QS_API int qs_voice_schedule(Handle* h, double at, const float* frame) {
    const double t = std::isfinite(at) && at > 0 ? std::floor(at + 0.5) : 0.0;  // a negative time would wrap
    return h->voice.schedule(static_cast<std::uint64_t>(t), readFrame(frame)) ? 1 : 0;
}
QS_API void qs_voice_clear(Handle* h) { h->voice.clear(); }
QS_API int qs_voice_pending(Handle* h) { return h->voice.pending(); }
QS_API double qs_voice_now(Handle* h) { return static_cast<double>(h->voice.now()); }
QS_API void qs_voice_process(Handle* h, float* left, float* right, int n) {
    if (h->voiceOn) h->voice.process(left, right, n);
}

QS_API int qs_active(Handle* h) { return h->engine.active() ? 1 : 0; }
QS_API int qs_substeps(Handle* h) { return h->engine.substeps(); }
// The steps per sample the note wants before any cap (0 when idle or in Scan), and the cap
// (qs::Engine::setMaxSubsteps: 1..6, 6 = none).
QS_API int qs_substep_need(Handle* h) { return h->engine.substepNeed(); }
QS_API void qs_set_max_substeps(Handle* h, int cap) { h->engine.setMaxSubsteps(cap); }
QS_API double qs_dt(Handle* h) { return h->engine.dt(); }
QS_API double qs_sim_time(Handle* h) { return h->engine.simTime(); }
QS_API double qs_norm(Handle* h) { return h->engine.norm(); }

// Benchmark hook: `count` solver steps of dt() with the current V.
QS_API void qs_step(Handle* h, int count) {
    for (int i = 0; i < count; ++i) h->engine.stepOnce();
}

// Fills `out` (QS_SNAP_HEADER + 4 n floats) and returns the number of floats written.
QS_API int qs_snapshot(Handle* h, float* out) {
    h->engine.snapshot(h->snap);
    return writeSnapshot(h->snap, out);
}

// ---------------------------------------------------------------- poly
QS_API PolyHandle* qs_poly_create(int maxVoices, int gridPoints) { return new (std::nothrow) PolyHandle(maxVoices, gridPoints); }
QS_API void qs_poly_destroy(PolyHandle* p) { delete p; }
QS_API void qs_poly_prepare(PolyHandle* p, double sampleRate, int maxBlock) { p->poly.prepare(sampleRate, maxBlock); }
QS_API void qs_poly_set_params(PolyHandle* p, const double* params) { p->poly.setParams(readParams(params)); }
QS_API void qs_poly_set_reference_energy(PolyHandle* p, double eRef) { p->poly.setReferenceEnergy(eRef); }
QS_API void qs_poly_set_drive(PolyHandle* p, double eFrom, double eTo, double dipole) { p->poly.setDrive(eFrom, eTo, dipole); }
QS_API void qs_poly_set_polyphony(PolyHandle* p, int voices) { p->poly.setPolyphony(voices); }
QS_API int qs_poly_polyphony(PolyHandle* p) { return p->poly.polyphony(); }
QS_API int qs_poly_max_voices(PolyHandle* p) { return p->poly.maxVoices(); }
QS_API void qs_poly_note_on(PolyHandle* p, int key, double freqHz, float velocity) { p->poly.noteOn(key, freqHz, velocity); }
QS_API void qs_poly_note_off(PolyHandle* p, int key) { p->poly.noteOff(key); }
QS_API void qs_poly_set_pitch(PolyHandle* p, double freqHz) { p->poly.setPitch(freqHz); }
QS_API void qs_poly_set_pitch_bend(PolyHandle* p, double factor) { p->poly.setPitchBend(factor); }
QS_API void qs_poly_all_notes_off(PolyHandle* p) { p->poly.allNotesOff(); }
QS_API void qs_poly_process(PolyHandle* p, float* left, float* right, int n, const float* addLeft, const float* addRight) {
    p->poly.process(left, right, n, addLeft, addRight);
}
QS_API int qs_poly_snapshot(PolyHandle* p, float* out) {
    p->poly.snapshot(p->snap);
    return writeSnapshot(p->snap, out);
}
QS_API int qs_poly_active_voices(PolyHandle* p) { return p->poly.activeVoices(); }
QS_API void qs_poly_set_pass_budget(PolyHandle* p, int passes) { p->poly.setPassBudget(passes); }
QS_API int qs_poly_pass_budget(PolyHandle* p) { return p->poly.passBudget(); }
QS_API int qs_poly_lane_isa(PolyHandle* p) { return static_cast<int>(p->poly.laneIsa()); }
QS_API int qs_poly_set_lane_isa(PolyHandle* p, int isa) {
    return isa >= 0 && isa <= static_cast<int>(qs::LaneIsa::Simd128) && p->poly.setLaneIsa(static_cast<qs::LaneIsa>(isa)) ? 1 : 0;
}
QS_API void qs_poly_set_stepping(PolyHandle* p, int stepping) {
    p->poly.setStepping(static_cast<qs::Stepping>(std::clamp(stepping, 0, static_cast<int>(qs::Stepping::LanesChecked))));
}
QS_API double qs_poly_lane_residual(PolyHandle* p) { return p->poly.laneCheckResidual(); }
QS_API int qs_poly_voice_substeps(PolyHandle* p, int index) { return p->poly.voice(index).substeps(); }
QS_API int qs_poly_voice_sounding(PolyHandle* p, int index) { return p->poly.voiceSounding(index) ? 1 : 0; }

// Not real-time. Writes QS_ANALYSIS_COUNT doubles to `out` (may be null) and returns
// the eRef to publish: the analysed eRef when valid, finite and positive, else 0
// (0 tells the engine to use its classical estimate), as the plugin's analysis thread.
QS_API double qs_analyse(const double* params, int gridPoints, double* out) {
    const qs::Analysis a = qs::Engine::analyse(readParams(params), gridPoints);
    if (out != nullptr) {
        out[0] = a.valid ? 1.0 : 0.0;
        out[1] = a.eRef;
        out[2] = a.eMean;
        out[3] = a.eSpread;
        out[4] = a.eClassical;
        out[5] = a.levels;
        for (int i = 0; i < kAnalysisLevels; ++i) {
            const bool in = i < a.levels;
            out[6 + i] = in ? a.energy[i] : 0.0;
            out[6 + kAnalysisLevels + i] = in ? a.population[i] : 0.0;
        }
        out[6 + 2 * kAnalysisLevels] = a.driveFrom;
        out[7 + 2 * kAnalysisLevels] = a.driveTo;
        out[8 + 2 * kAnalysisLevels] = a.driveDipole;
        out[9 + 2 * kAnalysisLevels] = a.driveValid ? 1.0 : 0.0;
    }
    return (a.valid && std::isfinite(a.eRef) && a.eRef > 0.0) ? a.eRef : 0.0;
}
