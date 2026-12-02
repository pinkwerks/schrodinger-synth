// Schrodinger synth engine: the physics core shared by the plugin, the offline
// renderer, and (later) the Daisy firmware.
//
// C++17 standard library only. The constructor, prepare() and analyse() allocate
// or take time; every other method is real-time safe (no allocation, locks, I/O
// or exceptions) and is meant to be called from the audio thread only.
//
// Units are dimensionless with hbar = 1. The time integrator is Crank-Nicolson
// on a second-order finite-difference grid with psi = 0 just outside both ends:
//
//   (1 + i dt/2 H) psi(t+dt) = (1 - i dt/2 H) psi(t),   H = -1/(2m) d2/dx2 + V(x,t)
//
// H is tridiagonal, so a step is one O(N) tridiagonal solve. It is unitary for
// any dt and any V, which is why it replaced split-step Fourier: steep walls cost
// nothing extra, and V may change every step. Its only error is a phase lag that
// grows with (E dt)^2, so the solver runs in a shifted gauge (V - E_mean, which
// keeps |E dt| small) and rotates the output back by exp(-i E_mean t) exactly.
// The reference implementation is python/reference_cn.py.
#pragma once

#include <array>
#include <complex>
#include <cstdint>

namespace qs {

using real = double;
using cplx = std::complex<double>;

// Grid extent per potential (x units, same as python/schro.py presets):
//   Harmonic   [-20, 20]                V = 0.5 m x^2               (omega = 1)
//   SquareWell [-(w/2+3), w/2+3]        walls of height `depth` at +-w/2, edge 0.15
//   DoubleWell [-L/2, L/2], L = max(20, 2w+12)   V = depth ((x/a)^2 - 1)^2, a = w/2
//   BarrierBox [-(b/2+1), b/2+1]        walls (height 40) at +-b/2, b = boxWidth; N = barriers equal
//                                       barriers of height `depth`, width w, smoothed edges 0.08,
//                                       centred at (k - (N-1)/2) a, a = (b + w)/(N + 1), so the N + 1
//                                       wells between the walls are all (b - N w)/(N + 1) long
// The grid is rebuilt at noteOn only. Modulation (below) moves V on the existing grid.
enum class Potential : int { Harmonic = 0, SquareWell = 1, DoubleWell = 2, BarrierBox = 3 };

enum class Mapping : int {
    Probe = 0,  // psi(x_probe, t) once per audio sample: the partials are energy levels
    Scan = 1,   // psi over the classically allowed region, read as one band-limited
                // wavetable cycle at the note pitch; the solver runs at scanSpeed
};

enum class Output : int {
    ReIm = 0,       // L = Re psi, R = Im psi
    Prob = 1,       // L = R = |psi|^2 (DC-blocked)
    Mono = 2,       // L = R = Re psi
    // Stereo from where the particle is. Probe: L = Re psi at -d, R = Re psi at +d,
    // d = max(|probePos + LFO|, dx), two ears fixed about x = 0 (Follow packet does not move
    // them). Scan: the band is panned across the stereo field with equal-power weights,
    // L = cos(pi s/2) Re psi and R = sin(pi s/2) Re psi at fraction s of the band.
    Position = 3,
    // Stereo from where it is going: L = Re of the left-moving part of psi, R = Re of the
    // right-moving part. Scan: an exact split of each cycle's spectrum by the sign of the
    // wavenumber. Probe: a local plane-wave split from psi and its central difference at the
    // probe, with the wavenumber sqrt(2 m |E - V|) the packet has there; exact for one plane
    // wave, a component of wavenumber k' leaks about |k' - k| / 2k into the other ear, and a
    // standing wave or an evanescent tail sounds in both. Near a turning point (V = E) that
    // wavenumber is floored at the Airy scale (2 m |V'|)^(1/3) and at the packet's momentum
    // spread 1 / (2 sigma), so L + R stays near Mono's level there.
    Direction = 4,
};

// Two LFOs can move any continuous parameter while a note sounds; with s = amount *
// sin(phase), their effects add. Factors and spans per target:
enum class LfoTarget : int {
    Depth = 0,        // depth * (1 + s); on Harmonic, the curvature
    Width = 1,        // width * (1 + 0.5 s)
    Shift = 2,        // V(x - 2 s): shakes the potential sideways
    Tilt = 3,         // V + s * eMean * x / (half grid): a field scaled to the packet's energy
    Mass = 4,         // mass * (1 + 0.8 s)
    BoxWidth = 5,     // boxWidth + 12 s, within 6..30
    Anharmonic = 6,   // anharmonic + 0.05 s, at least 0
    Field = 7,        // field + s
    Leak = 8,         // leak + 0.5 s, within 0..1
    Lean = 9,         // lean (Stretch) + s, within -1..1
    ProbePos = 10,    // probePos + 6 s
    ScanSpeed = 11,   // scanSpeed * (1 + 0.9 s)
    PacketPos = 12,   // the state is pushed sideways by the change in 4 s
    Momentum = 13,    // the state gets a momentum kick of the change in 3 s
    PacketWidth = 14, // the state is stretched by the change in (1 + 0.5 s)
    Gain = 15,        // gain * (1 + s), at least 0
    DriveAmount = 16, // driveAmount + 0.5 s, within 0..1
    ProbeWidth = 17,  // probeWidth + 3 s, within 0..6
};
constexpr int kLfoTargetCount = 18;

// All fields are in simulation units. The plugin owns ranges, skew and presets.
struct Params {
    Potential potential = Potential::Harmonic;
    Mapping mapping = Mapping::Probe;
    Output output = Output::ReIm;

    real mass = 1.0;
    real depth = 3.0;        // see Potential
    real width = 4.0;        // see Potential; unused by Harmonic
    real packetPos = 3.0;    // initial packet centre (x)
    real momentum = 0.0;     // initial k0
    real packetWidth = 0.7;  // initial sigma
    real probePos = 3.0;     // Probe read point (x)
    real scanSpeed = 4.0;    // Scan: simulated time per audio second

    // A synced LFO runs at ratio x the note frequency instead of `rate` Hz. That reaches
    // the regime where the potential moves as fast as the particle: at ratio 2 on the
    // harmonic well's depth, parametric resonance pumps energy into the packet.
    LfoTarget lfoTarget = LfoTarget::Depth;
    real lfoRate = 0.5;      // Hz
    real lfoAmount = 0.0;    // 0..1
    bool lfoSync = false;
    real lfoRatio = 1.0;
    LfoTarget lfo2Target = LfoTarget::Shift;
    real lfo2Rate = 0.2;     // Hz
    real lfo2Amount = 0.0;   // 0..1
    bool lfo2Sync = false;
    real lfo2Ratio = 1.0;

    real gain = 0.5;         // linear, before the tanh soft clip
    real attack = 0.005;     // seconds
    real decay = 0.3;        // seconds
    real sustain = 1.0;      // 0..1
    real release = 0.25;     // seconds

    // BarrierBox only: distance between the outer walls. Last in the struct so the
    // web build's flat params array (web/src/qs_wasm.cpp) keeps its earlier indices.
    // The grid is sized for it at noteOn; moving it on a held note squeezes or widens
    // the box live (walls past the grid edge stop at the edge).
    real boxWidth = 30.0;

    // Extra physics, appended for the same reason (web params indices 27-29). All
    // default to 0, which leaves every potential exactly as above.
    real anharmonic = 0.0;   // + anharmonic * x^4: uneven level spacing (bell-like partials)
    real field = 0.0;        // + field * x: a steady tilt (Stark effect); detunes a double well
    real leak = 0.0;         // 0..1: an absorber near both grid edges. Probability that escapes
                             // past the walls is lost, so the note decays physically, upper
                             // levels first (they tunnel out faster). No effect on a packet that
                             // never reaches the edges (e.g. the harmonic well).
    real lean = 0.0;         // -1..1, shown as "Stretch": the shape is scaled about x = 0 to
                             // 2^lean times its width (twice as wide at +1, half at -1), so the
                             // levels close up or spread at once and the tone moves. Field tilts.
                             // Web params index 30 (the ID stays "lean" for saved states and links).

    // Web params indices 31-35. The defaults leave every sound exactly as without them.
    int barriers = 1;        // BarrierBox: 1..8 equal barriers (see Potential); the levels gather
                             // into bands of N + 1, one per well. Live on a held note, like Depth.
    real driveAmount = 0.0;  // 0..1: a dipole drive A sin(omega t) x tuned to the gap between the
                             // packet's main level and the level driveStep away (setDrive), so the
                             // population swings between the two (Rabi oscillation) at
                             // Omega = driveAmount x 0.25 x eRef, A capped at Tilt's full field.
                             // The field is held between control ticks (16 or more per drive
                             // cycle) and applied as a phase kick exp(-i A sin tau x) before each
                             // sample's solver steps (each hop's in Scan), so it never rebuilds
                             // the solver's coefficients
    int driveStep = 1;       // +-1..3: the drive's target level, counted from the main level
    int probeFollow = 0;     // Probe: 1 = the read point is the packet's smoothed mean position
                             // <x> plus probePos; not in Position output. <x> is averaged over
                             // each control interval (so the packet's swing at the note frequency
                             // cannot alias), then smoothed by two one-poles of 8 ms
    real probeWidth = 0.0;   // 0..6 (x units): Probe reads a window instead of a point, a triangle
                             // of half-width dx + w/2 carrying the packet's local wavelength (from
                             // V averaged over the window), so a plane wave of that wavelength keeps
                             // its level; 0 = a point (linear interpolation between the two nearest
                             // grid points). With Follow packet the read crossfades from each
                             // control tick's window to the next, so the window glides.
};

// Result of analyse(): the spectrum the probe will play, from the static
// (unmodulated) Hamiltonian and the initial packet.
struct Analysis {
    bool valid = false;
    real eMean = 0;       // <H> of the initial packet
    real eSpread = 0;     // sqrt(<H^2> - <H>^2)
    real eRef = 1;        // population-weighted spacing between adjacent levels near
                          // eMean (near-degenerate levels merged): the note frequency
    real eClassical = 1;  // classical orbit frequency at eMean (fallback estimate)
    int levels = 0;                        // number of entries below
    std::array<real, 64> energy{};         // most populated levels, by population
    std::array<real, 64> population{};
    // The drive's pair for setDrive(): the main level (the most populated; among levels
    // within 2% of that population, the lowest) and the level driveStep above or below it,
    // with |<to|x|from>| in x units. All 0 when that level is off the spectrum; the dipole
    // is about 0 when parity forbids the step (a symmetric potential and an even step).
    real driveFrom = 0, driveTo = 0, driveDipole = 0;
    // The engine will drive this pair (setDrive's own test, with this grid's length): a host
    // that dims the drive's controls reads this rather than a threshold of its own.
    bool driveValid = false;
};

// Most solver steps one voice takes per audio sample (Probe) or per hop (Scan): its CPU
// bound, about 60% of a core at N = 512 in the browser and natively (10.5% per step,
// measured 2026-11-14 by the test "cost" on a Ryzen 9 9955HX3D). A note that wants more
// goes flat instead of the audio crackling (E7 on the harmonic well wants 9: -7 cents, its
// outer partials up to -85). PolyEngine caps a voice lower only where its lane kernel has
// neither AVX2 nor AVX-512 (qs/poly.h, "CPU budget").
constexpr int kMaxSubsteps = 6;

// Read-only copy of the state for a GUI. The audio thread fills it via snapshot();
// the caller owns any hand-off to another thread.
constexpr int kMaxGrid = 1024;
struct Snapshot {
    int n = 0;
    real xMin = 0, xMax = 0;
    std::array<float, kMaxGrid> re{}, im{}, prob{}, v{};
    real vDisplayMax = 1;        // V is drawn clipped to this
    real time = 0;               // simulated time since noteOn
    real norm = 1, energy = 0;
    real probeX = 0;
    real scanLo = 0, scanHi = 0;
    int substeps = 1;            // solver steps per sample (Probe) or per hop (Scan)
    real eRef = 1;               // reference energy in use
    bool active = false;         // sounding or releasing
    real envelope = 0;           // the ADSR's level 0..1 at the last sample rendered (before velocity and gain)
    std::uint64_t serial = 0;
    real probeX2 = 0;            // Position (Probe): the left ear (probeX is the right); else probeX
    real probeWidth = 0;         // the listening window in use (Probe), 0 = a point
    real meanX = 0;              // <x> of the state shown
    real driveGap = 0;           // |driveTo - driveFrom| of the drive in use, 0 = no drive
    real driveField = 0;         // the drive's field D at `time`: the state feels V(x) + D x
    real driveAmp = 0;           // the field's amplitude A (D swings between -A and A), 0 = no drive
    // While no note sounds and a parameter that shapes the landscape has changed since the
    // last note started: the grid, V, scan band and probe that a note started now would
    // have, and its starting packet (re, im, prob at t = 0). active is false.
    bool preview = false;
};

class Engine {
public:
    explicit Engine(int gridPoints = 512);  // gridPoints <= kMaxGrid; allocates
    ~Engine();
    Engine(const Engine&) = delete;
    Engine& operator=(const Engine&) = delete;

    void prepare(double sampleRate, int maxBlockSize);  // allocates

    // Not real-time: builds the grid, V and packet for `p` and finds the levels
    // the packet populates (tridiagonal eigenvalues + inverse iteration). Run it
    // off the audio thread whenever a parameter other than probePos, scanSpeed,
    // LFO, gain, envelope, driveAmount, probeFollow or probeWidth changes; pass eRef to
    // setReferenceEnergy() and driveFrom, driveTo, driveDipole to setDrive().
    static Analysis analyse(const Params& p, int gridPoints = 512);

    void setParams(const Params& p);         // RT. depth/width/mass/barriers apply live (a quench)
    // RT. 0 = not known yet. Latched at noteOn: a held note keeps its pitch scale
    // while the potential moves; only a note that started without one (on the
    // classical estimate) adopts the first non-zero value that arrives.
    void setReferenceEnergy(real eRef);
    // RT. The drive's levels from Analysis (driveFrom, driveTo, driveDipole); (0, 0, 0) = not
    // known yet. Latched at noteOn like the reference energy: a held note keeps its pair (moving
    // the potential under it detunes the drive: the swing gets faster and shallower), and a note
    // that started without a valid pair (the test behind Analysis::driveValid) adopts the
    // first valid one. The drive runs at the gap the solver evolves the pair at, so a capped or
    // re-gauged note stays on resonance.
    void setDrive(real eFrom, real eTo, real dipole);
    void noteOn(real freqHz, float velocity);  // RT. rebuilds grid + packet, sets pitch
    void noteOff();                            // RT. starts the release
    void setPitch(real freqHz);                // RT. new pitch without re-initialising

    void process(float* left, float* right, int numSamples);  // RT, overwrites

    // RT. While idle with the landscape changed since the last noteOn (Snapshot::preview),
    // the same as previewSnapshot(); otherwise the state, frozen after the note ends.
    void snapshot(Snapshot& out) const;
    // RT. The grid, V (no LFO, no drive), starting packet at t = 0, vDisplayMax, scan band and
    // probe point a note started now would have; preview = true, active = false. It recomputes
    // only when those inputs change, into buffers allocated by the constructor.
    void previewSnapshot(Snapshot& out) const;

    // Diagnostics and test hooks (RT, except psi(), which copies into a buffer it
    // allocates on first use).
    real norm() const;
    real energy() const;    // <H> in the physical gauge
    int substeps() const;
    // Crank-Nicolson factorisations since construction: one per change of dt or V (the drive
    // does not cause any; it acts as a kick between steps).
    std::uint64_t coefficientRebuilds() const;
    // The steps per sample the note wants, without the cap below (1..kMaxSubsteps); 0 when
    // idle or in Scan, whose steps run once per 64-sample hop and cost little.
    int substepNeed() const;
    // RT. A CPU budget: at most `cap` solver steps per sample or hop, clamped to
    // 1..kMaxSubsteps (the default, no cap). It applies at once: a lower cap lowers substeps()
    // and lengthens dt, as a note above kMaxSubsteps does. PolyEngine sets it on its voices
    // (qs/poly.h, "CPU budget"); the web worklet on its melody engine in poly mode.
    void setMaxSubsteps(int cap);
    real dt() const;
    real simTime() const;
    int gridSize() const;
    const cplx* psi() const;  // solver state (shifted gauge; |psi| is gauge-free)
    const real* x() const;
    void stepOnce();          // one CN step of dt() with the current V
    bool active() const;

private:
    // process() split per sample, for PolyEngine (core/src/poly.cpp), which steps all
    // its voices together (in SIMD lanes, or in one fused loop over the grid). One call
    // process(l, r, n) is exactly:
    //   if (!beginBlock()) { l = r = 0 for n samples; return; }
    //   for each sample k:  s = preSample();  s solver steps (stepTogether or the lanes);
    //                       if (!postSample(l[k], r[k])) { l = r = 0 after k; break; }
    //   endBlock();
    // with the same arithmetic in the same order, so with stepTogether the output is
    // bit-identical (in a build that does not contract to FMA, such as the default -O3 for
    // x86-64); with the lanes it is equal to rounding (qs/poly.h, "Stepping").
    // All of these are RT.
    friend class PolyEngine;
    bool beginBlock();                    // false: idle, the block is silent (no endBlock)
    int preSample();                      // control tick and read-out; steps this sample needs
    bool postSample(float& left, float& right);  // false: the note ended at this sample
    void endBlock();
    // One CN step of each voice's own dt and V, the voices' grid sweeps interleaved
    // (grid point j of every voice before j + 1): the voices' dependency chains are
    // independent, so the CPU overlaps them. Same expressions per voice as stepOnce().
    // All voices must have the same gridSize(); count <= 64.
    static void stepTogether(Engine* const* voices, int count);

    // SIMD lanes (core/src/lanes.h): PolyEngine gives each voice one lane of a lane-major
    // bank, grid point j of the voice at array[j * stride] in each array below, and its
    // lane kernel then steps up to 8 voices at once. While the lane steps a voice, the lane
    // holds its state: everything else that reads or changes the whole state (packet
    // changes, moments, snapshot, the scalar steps) first copies it back, and the per-sample
    // reads (the probe point or window, Position's second ear, Direction's difference, Follow
    // packet's <x>), the drive's kick and the end-of-block renormalise use the lane directly.
    // All RT.
    struct Lane {
        real* qr = nullptr;  // state, in the solver's gauge as QR/QI
        real* qi = nullptr;
        real* er = nullptr;  // coefficients in the kernel's form (lanes.h): e_j and c_j
        real* ei = nullptr;
        real* cr = nullptr;
        real* ci = nullptr;
        int stride = 0;
    };
    void attachLane(const Lane& lane);  // the state stays where it is until the first lane step
    bool laneReady() const;             // this segment is a Probe note (its steps may run in the lane)
    void lanePrepare();                 // before a lane step: coefficients for dt, state into the lane
    void laneStepped();                 // after it: the lane holds the state, simTime() advanced by dt
    // Test hook (Stepping::LanesChecked), in place of lanePrepare and laneStepped: before
    // the lane step, QR/QI hold its input as well as the lane; after it, laneChecked runs
    // the scalar step() on that input, returns max |lane - scalar| over the grid relative to
    // the scalar result's peak |psi|, and puts the scalar result in the lane.
    void laneCheckPrepare();
    real laneChecked();
    // The landscape changed since this voice's last noteOn (Snapshot::preview), for PolyEngine's
    // snapshot of a voice that is no longer processed.
    bool previewWanted() const;

    struct Impl;
    Impl* impl_;
};

}  // namespace qs
