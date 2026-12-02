// Schrodinger synth engine. See qs/engine.h for the contract and
// python/reference_cn.py for the matching numpy implementation.
#include "qs/engine.h"
#include "physics.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace qs {
namespace {

constexpr real kPi = 3.14159265358979323846;
constexpr real kTheta = 0.25;      // phase budget per step at 3 sigma (reference_cn.THETA)
constexpr int kControlInterval = 32;  // samples between potential/coefficient updates (slow LFOs)
constexpr int kUpdatesPerLfoCycle = 32;  // fast (synced) LFOs update the potential at least this often
constexpr int kScanHop = 64;          // samples between solver advances in Scan
constexpr int kTable = 1024;          // scan wavetable length (power of two)
constexpr real kDriveRabi = 0.25;     // drive: Rabi frequency / eRef at amount 1
constexpr real kFollowSeconds = 0.008;  // Follow packet: time constant of each of its two one-poles

// Symmetric tridiagonal eigenvalues by implicit QL (no vectors).
// d: diagonal (overwritten with eigenvalues), e: e[i] couples i and i+1, e[n-1] unused.
void tqli(std::vector<real>& d, std::vector<real> e) {
    const int n = static_cast<int>(d.size());
    if (n == 0) return;
    e[n - 1] = 0.0;
    for (int l = 0; l < n; ++l) {
        int iter = 0;
        int m;
        do {
            for (m = l; m < n - 1; ++m) {
                const real dd = std::abs(d[m]) + std::abs(d[m + 1]);
                if (std::abs(e[m]) <= 1e-15 * dd) break;
            }
            if (m != l) {
                if (iter++ == 200) break;
                real g = (d[l + 1] - d[l]) / (2.0 * e[l]);
                real r = std::hypot(g, 1.0);
                g = d[m] - d[l] + e[l] / (g + std::copysign(r, g));
                real s = 1.0, c = 1.0, p = 0.0;
                int i;
                bool underflow = false;
                for (i = m - 1; i >= l; --i) {
                    real f = s * e[i];
                    const real b = c * e[i];
                    r = std::hypot(f, g);
                    e[i + 1] = r;
                    if (r == 0.0) {
                        d[i + 1] -= p;
                        e[m] = 0.0;
                        underflow = true;
                        break;
                    }
                    s = f / r;
                    c = g / r;
                    g = d[i + 1] - p;
                    r = (d[i] - g) * s + 2.0 * c * b;
                    p = s * r;
                    d[i + 1] = g + p;
                    g = c * r - b;
                }
                if (underflow && i >= l) continue;
                d[l] -= p;
                e[l] = g;
                e[m] = 0.0;
            }
        } while (m != l);
    }
}

// Solve (T) x = rhs for tridiagonal T (sub = super = off, diagonal diag) with
// partial pivoting. off has n-1 entries. rhs is overwritten with x.
void tridiagSolvePivot(const std::vector<real>& diag, const std::vector<real>& off,
                       std::vector<real>& rhs, std::vector<real>& b, std::vector<real>& c,
                       std::vector<real>& c2, std::vector<real>& a) {
    const int n = static_cast<int>(diag.size());
    const real tiny = 1e-300;
    b = diag;
    for (int i = 0; i < n - 1; ++i) { a[i] = off[i]; c[i] = off[i]; c2[i] = 0.0; }
    for (int i = 0; i < n - 1; ++i) {
        if (std::abs(b[i]) >= std::abs(a[i])) {
            if (b[i] == 0.0) b[i] = tiny;
            const real f = a[i] / b[i];
            b[i + 1] -= f * c[i];
            rhs[i + 1] -= f * rhs[i];
            c2[i] = 0.0;
        } else {
            const real f = b[i] / a[i];
            const real nc2 = (i + 1 < n - 1) ? c[i + 1] : 0.0;
            const real newB1 = c[i] - f * b[i + 1];
            const real newC1 = -f * nc2;
            b[i] = a[i];
            c[i] = b[i + 1];
            c2[i] = nc2;
            b[i + 1] = newB1;
            if (i + 1 < n - 1) c[i + 1] = newC1;
            std::swap(rhs[i], rhs[i + 1]);
            rhs[i + 1] -= f * rhs[i];
        }
    }
    if (b[n - 1] == 0.0) b[n - 1] = tiny;
    rhs[n - 1] /= b[n - 1];
    if (n >= 2) rhs[n - 2] = (rhs[n - 2] - c[n - 2] * rhs[n - 1]) / b[n - 2];
    for (int i = n - 3; i >= 0; --i)
        rhs[i] = (rhs[i] - c[i] * rhs[i + 1] - c2[i] * rhs[i + 2]) / b[i];
}

// Unit eigenvector of the tridiagonal (diag, off) at eigenvalue l: three steps of inverse
// iteration from a smooth start vector set by `seed`, shifted by 1e-10 (1 + |l|), kept
// orthogonal to `against` if given (for a near-degenerate pair). The other vectors are scratch.
void eigenvector(const std::vector<real>& diag, const std::vector<real>& off, real l, real seed,
                 const std::vector<real>* against, std::vector<real>& y, std::vector<real>& rhs,
                 std::vector<real>& b, std::vector<real>& c, std::vector<real>& c2, std::vector<real>& a,
                 std::vector<real>& dshift) {
    const int n = static_cast<int>(diag.size());
    const real mu = l + 1e-10 * (1.0 + std::abs(l));
    for (int j = 0; j < n; ++j) dshift[j] = diag[j] - mu;
    for (int j = 0; j < n; ++j) y[j] = 1.0 + 0.5 * std::sin(0.37 * j + seed);
    for (int it = 0; it < 3; ++it) {
        rhs = y;
        tridiagSolvePivot(dshift, off, rhs, b, c, c2, a);
        if (against) {
            real dot = 0.0;
            for (int j = 0; j < n; ++j) dot += (*against)[j] * rhs[j];
            for (int j = 0; j < n; ++j) rhs[j] -= dot * (*against)[j];
        }
        real nn = 0.0;
        for (real z : rhs) nn += z * z;
        nn = std::sqrt(nn);
        for (int j = 0; j < n; ++j) y[j] = rhs[j] / nn;
    }
}

real classicalOmega(const Params& p, const real* v, int n, real dx, real e) {
    real period = 0.0;
    for (int j = 0; j < n; ++j)
        if (v[j] < e) period += dx / std::sqrt(2.0 * (e - v[j]) / p.mass);
    period *= 2.0;
    return period > 0.0 ? 2.0 * kPi / period : 1.0;
}

// In-place radix-2 complex FFT on split arrays. sign = -1 forward, +1 inverse (unscaled).
struct Fft {
    int n = 0;
    std::vector<int> rev;
    std::vector<real> cosT, sinT;
    void init(int size) {
        n = size;
        rev.assign(n, 0);
        int bits = 0;
        while ((1 << bits) < n) ++bits;
        for (int i = 0; i < n; ++i) {
            int r = 0;
            for (int b = 0; b < bits; ++b) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
            rev[i] = r;
        }
        cosT.resize(n / 2);
        sinT.resize(n / 2);
        for (int i = 0; i < n / 2; ++i) {
            cosT[i] = std::cos(2.0 * kPi * i / n);
            sinT[i] = std::sin(2.0 * kPi * i / n);
        }
    }
    void run(real* re, real* im, int sign) const {
        for (int i = 0; i < n; ++i)
            if (i < rev[i]) { std::swap(re[i], re[rev[i]]); std::swap(im[i], im[rev[i]]); }
        for (int len = 2; len <= n; len <<= 1) {
            const int half = len / 2, step = n / len;
            for (int i = 0; i < n; i += len) {
                for (int k = 0; k < half; ++k) {
                    const real wr = cosT[k * step], wi = sign * sinT[k * step];
                    const int a = i + k, b = a + half;
                    const real tr = re[b] * wr - im[b] * wi;
                    const real ti = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - tr; im[b] = im[a] - ti;
                    re[a] += tr; im[a] += ti;
                }
            }
        }
    }
};

// The parameters that shape what an idle snapshot shows (Snapshot::preview). Leak does
// not: V is real and the absorber is not drawn.
bool previewInputsDiffer(const Params& a, const Params& b) {
    return a.potential != b.potential || a.mapping != b.mapping || a.output != b.output || a.mass != b.mass ||
           a.depth != b.depth || a.width != b.width || a.boxWidth != b.boxWidth || a.barriers != b.barriers ||
           a.anharmonic != b.anharmonic || a.field != b.field || a.lean != b.lean || a.packetPos != b.packetPos ||
           a.momentum != b.momentum || a.packetWidth != b.packetWidth || a.probePos != b.probePos ||
           a.probeFollow != b.probeFollow || a.probeWidth != b.probeWidth;
}

}  // namespace

struct Engine::Impl {
    int n;
    double sr = 48000.0;
    Params p;          // latest parameters
    Params noteP;      // parameters the current grid/packet were built from

    // grid and potential
    std::vector<real> x, v0, v;   // v0 static, v current (modulated)
    real dx = 0.1, xMin = 0, xMax = 0;
    real invMdx2 = 1.0, offE = -0.5;
    bool potentialDirty = true;   // v (and coefficients) need a rebuild

    // state: q is psi in the gauge V - eShift, normalised as sum |q|^2 dx = 1
    std::vector<real> qr, qi, ypr, ypi;  // qr/qi have a zero ghost cell at each end
    real* QR = nullptr;
    real* QI = nullptr;
    real eShift = 0.0, eSpread = 0.0, eMean = 0.0;
    real t = 0.0;
    real ampScale = 1.0, probScale = 1.0;

    // CN coefficients for the current dt and v
    std::vector<real> ad, imr, imi, cpr, cpi;
    std::vector<real> absorb, gam;   // absorber Gamma(x) (leak), and alpha * Gamma for the current dt
    bool absorbing = false;          // absorb (so gam) is non-zero somewhere
    // The absorber has been on at some point of this note, so its norm is meant to be below
    // 1: the round-off renormalise is skipped from then on (CN alone is unitary).
    bool leaked = false;
    real coefDt = -1.0;
    real dt = 0.01;

    // pitch / stepping
    real freq = 110.0;
    real eRefExternal = 0.0, eRefUsed = 1.0, eClassical = 1.0;
    // eRefUsed is latched at noteOn so that moving the potential under a held note
    // changes its spectrum (the physics) but not its pitch scale. The one exception:
    // a note that started on the classical fallback takes the first analysis result.
    bool eRefLatched = false;
    int substeps = 1;
    int substepsWanted = 1;          // substeps without PolyEngine's cap (1..kMaxSubsteps)
    int maxSubsteps = kMaxSubsteps;  // PolyEngine's CPU budget for this voice (Engine::setMaxSubsteps)
    real tau = 0.0;      // Probe: sim time per sample; Scan: sim time per hop

    // modulation
    real lfoPhase = 0.0, lfoPhase2 = 0.0;
    // Modulation from both LFOs, recomputed each control tick (see LfoTarget).
    struct Mod {
        real depthF = 1, widthF = 1, shift = 0, tilt = 0, massF = 1, box = 0, anh = 0, field = 0, leak = 0,
             lean = 0, probe = 0, scanF = 1, pos = 0, mom = 0, pwidthF = 1, gainF = 1, drive = 0, pwidth = 0;
    } mod;
    bool anyLfo = false;
    // The modulation the potential and the absorber were last built from (rebuildPotential).
    // A control tick rebuilds them only when this changes: an LFO on a target that leaves
    // V and the absorber alone (the probe, the scan speed, the gain, the packet) rebuilds
    // neither, nor the coefficients unless a packet change re-gauged the state. The result
    // is the same bit for bit, since V and the absorber are functions of these, the knobs
    // (setParams marks a change) and the note (noteOn rebuilds).
    struct VMod {
        real depthF, widthF, shift, tilt, massF, box, anh, field, lean, leakEff;
        bool operator==(const VMod& o) const {
            return depthF == o.depthF && widthF == o.widthF && shift == o.shift && tilt == o.tilt && massF == o.massF &&
                   box == o.box && anh == o.anh && field == o.field && lean == o.lean && leakEff == o.leakEff;
        }
    } vBuilt{};
    VMod vMod() const {
        return {mod.depthF, mod.widthF, mod.shift, mod.tilt, mod.massF, mod.box, mod.anh, mod.field, mod.lean, leakEff};
    }
    // Packet knobs act on the running state: the values already applied to it, so a
    // change (knob or LFO) becomes a push, a kick or a stretch of that size.
    real posApplied = 0, momApplied = 0, widthApplied = 1;
    real probeEff = 0, scanSpeedEff = 4, gainEff = 0.5, leakEff = 0;
    real driveEff = 0, widthEff = 0;  // driveAmount and probeWidth, knob plus LFO
    int controlCounter = 0;
    int controlInterval = kControlInterval;

    // drive (Params::driveAmount): H = H0 + D(t) x, D = A sin(phi). The pair is latched at
    // noteOn (setDrive); phi(t) = drivePhase0 + driveOmega (t - driveT0), re-anchored when
    // driveOmega changes so the phase stays continuous.
    real driveExtFrom = 0, driveExtTo = 0, driveExtDipole = 0;  // the last setDrive()
    bool driveLatched = false;
    real driveFrom = 0, driveTo = 0, driveDipole = 0;
    real driveOmega = 0;               // |gap| as Crank-Nicolson evolves it at this dt and eShift
    real drivePhase0 = 0, driveT0 = 0;
    real driveA = 0;                   // field amplitude this control tick
    bool driving = false;              // the drive is on this control tick
    // The field D is held between updates and applied as a kick exp(-i D tau x_j) before each
    // sample's solver steps (per hop in Scan), so the solver's coefficients stay H0's: one
    // complex multiply per grid point per sample, where a field inside H would refactorise
    // the tridiagonal at every update (about 1.4 solver steps).
    std::vector<real> kickC, kickS;    // cos and -sin of D tau x_j for the field in use
    bool kickOn = false;               // the drive kicks the state (driving, D != 0)
    std::uint64_t coefRebuilds = 0;    // test hook (Engine::coefficientRebuilds)

    // Probe read-out beyond the point read (Follow packet, Probe width, Position, Direction),
    // set up per control tick by readSetup().
    real follow1 = 0, follow2 = 0;     // two cascaded one-poles on <x>; follow2 offsets the probe
    bool following = false;            // follow2 is in probeEff (Follow on, or gliding back to 0)
    // Follow on: <x> summed at every sample of the control interval, so a control tick sees its
    // average (a box filter whose nulls fall on the notes that would alias to near 0 Hz).
    bool followMeasure = false;
    real followSum = 0;
    int followCount = 0;
    bool rampOn = false;               // following (not Position): the read point ramps per sample
    bool rampWas = false;              // rampOn at the previous control tick
    real rampPos = 0, rampStep = 0, rampTarget = 0;  // fractional grid index, step per sample
    bool winOn = false;                // Probe width > 0
    bool earsOn = false, dirOn = false;  // Position / Direction set up for this tick
    real earX[2] = {0, 0};             // read points: [0] the probe (right ear), [1] the left ear
    int i0b = 0;                       // the left ear's point read
    real fb = 0;
    std::vector<real> winW[2];         // window weights (already divided by their norm) per ear
    int winLo[2] = {0, 0}, winHi[2] = {-1, -1};
    real dirScale = 0;                 // Direction: 1 / (2 dx k_num)
    // Follow with a window: the window for this tick's read point is built in slot winRead
    // and the previous tick's stays in the other slot (free: Position, which uses both, does
    // not follow); the read crossfades from the old to the new over the interval, as the point
    // read ramps, so the window moves smoothly at the cost of one build per tick.
    int winRead = 0;
    bool fadeOn = false;
    real fadeA = 0, fadeStep = 0;      // weight of the new window, its step per sample

    // Scan Position: equal-power pan weights across the band
    std::vector<real> panL, panR;

    // idle preview (Snapshot::preview), computed by previewSnapshot() into these buffers
    bool previewOn = true;             // the landscape changed since the last noteOn
    mutable bool previewValid = false;
    mutable Params previewKey;
    mutable std::vector<float> pvRe, pvIm, pvProb, pvV;
    mutable std::vector<real> pvQr, pvQi, pvVd;
    mutable real pvXMin = 0, pvXMax = 0, pvDisplayMax = 1, pvEnergy = 0, pvNorm = 1, pvProbeX = 0, pvProbeX2 = 0,
                 pvWidth = 0, pvMeanX = 0, pvScanLo = 0, pvScanHi = 0, pvClassical = 1;

    // envelope and output
    enum class Stage { Idle, Attack, Decay, Sustain, Release } stage = Stage::Idle;
    real env = 0.0, velGain = 1.0;
    real dcxL = 0, dcyL = 0, dcxR = 0, dcyR = 0, dcR = 0.997;

    // scan
    Fft fft;
    std::vector<real> tabPrevR, tabPrevI, tabCurR, tabCurI, fr, fi;
    real scanLo = 0, scanHi = 0;   // grid index range (fractional)
    int hopCounter = 0;
    real scanPhase = 0.0;

    mutable std::uint64_t serial = 0;

    // SIMD lane (Engine::attachLane). inLane: the lane holds the current state and QR/QI
    // are stale. Otherwise QR/QI are current, and laneCopy says the lane holds the same
    // values (so the next lane step need not copy them in). laneCoef: the lane holds the
    // coefficients for the current dt and V.
    Engine::Lane lane;
    mutable bool inLane = false;
    mutable bool laneCopy = false;
    bool laneCoef = false;

    // Makes QR/QI current: copies the state back from the lane if the lane holds it.
    void fromLane() const {
        if (!inLane) return;
        const int st = lane.stride;
        for (int j = 0; j < n; ++j) {
            QR[j] = lane.qr[j * st];
            QI[j] = lane.qi[j * st];
        }
        inLane = false;
        laneCopy = true;
    }

    // Before changing the state in QR/QI: makes them current, and the lane's copy stale.
    void ownState() {
        fromLane();
        laneCopy = false;
    }

    // The state where it is, for the per-sample reads and the drive's kick: QR/QI, or the
    // lane while it holds the state (the same values and the same arithmetic, so the same
    // result). Grid point j is at r[j * st]; j = -1 and j = n are zero ghost cells either way.
    struct State {
        real* r;
        real* i;
        int st;
    };
    State state() const {
        if (inLane) return {lane.qr, lane.qi, lane.stride};
        return {QR, QI, 1};
    }

    explicit Impl(int gridPoints) : n(std::clamp(gridPoints, 16, kMaxGrid)) {
        auto sz = [&](std::vector<real>& a) { a.assign(n, 0.0); };
        for (auto* a : {&x, &v0, &v, &ypr, &ypi, &ad, &imr, &imi, &cpr, &cpi, &absorb, &gam}) sz(*a);
        qr.assign(n + 2, 0.0);
        qi.assign(n + 2, 0.0);
        QR = qr.data() + 1;
        QI = qi.data() + 1;
        fft.init(kTable);
        for (auto* a : {&tabPrevR, &tabPrevI, &tabCurR, &tabCurI, &fr, &fi}) a->assign(kTable, 0.0);
        for (auto& w : winW) w.assign(n, 0.0);
        kickC.assign(n, 1.0);
        kickS.assign(n, 0.0);
        panL.resize(kTable);
        panR.resize(kTable);
        for (int k = 0; k < kTable; ++k) {
            panL[k] = std::cos(0.5 * kPi * k / kTable);
            panR[k] = std::sin(0.5 * kPi * k / kTable);
        }
        for (auto* a : {&pvRe, &pvIm, &pvProb, &pvV}) a->assign(n, 0.0f);
        for (auto* a : {&pvQr, &pvQi, &pvVd}) a->assign(n, 0.0);
    }

    // ---------------------------------------------------------------- idle preview
    // What a note started now would begin with: the grid and V for p (no LFO, no drive),
    // the starting packet at t = 0, its mean energy (for vDisplayMax and the scan band), and
    // the probe point. Recomputed only when one of its inputs changes.
    void computePreview() const {
        if (previewValid && !previewInputsDiffer(previewKey, p)) return;
        previewKey = p;
        previewValid = true;
        const Params& q = p;
        const real pdx = gridExtent(q) / n;
        auto xAt = [&](int j) { return (j - n / 2) * pdx; };
        pvXMin = xAt(0);
        pvXMax = xAt(n - 1);
        real x0 = 0.0, sigma = 1.0;
        packetPlacement(q, pvXMin, pvXMax, pdx, x0, sigma);
        real nrm = 0.0;
        for (int j = 0; j < n; ++j) {
            const real xj = xAt(j);
            pvVd[j] = potentialAt(q, xj, q.depth, q.width, 1.0);
            const real d = xj - x0;
            const real a = std::exp(-d * d / (4.0 * sigma * sigma));
            pvQr[j] = a * std::cos(q.momentum * xj);
            pvQi[j] = a * std::sin(q.momentum * xj);
            nrm += a * a;
        }
        const real sc = nrm > 0.0 ? 1.0 / std::sqrt(nrm * pdx) : 0.0;
        const real inv = 1.0 / (q.mass * pdx * pdx), off = -0.5 * inv;
        real m1 = 0.0, w = 0.0, mx = 0.0;
        for (int j = 0; j < n; ++j) {
            pvQr[j] *= sc;
            pvQi[j] *= sc;
        }
        for (int j = 0; j < n; ++j) {
            const real dj = inv + pvVd[j];
            real hr = dj * pvQr[j], hi = dj * pvQi[j];
            if (j > 0) { hr += off * pvQr[j - 1]; hi += off * pvQi[j - 1]; }
            if (j < n - 1) { hr += off * pvQr[j + 1]; hi += off * pvQi[j + 1]; }
            const real pr = pvQr[j] * pvQr[j] + pvQi[j] * pvQi[j];
            m1 += pvQr[j] * hr + pvQi[j] * hi;
            w += pr;
            mx += pr * xAt(j);
            pvRe[j] = static_cast<float>(pvQr[j]);
            pvIm[j] = static_cast<float>(pvQi[j]);
            pvProb[j] = static_cast<float>(pr);
            pvV[j] = static_cast<float>(pvVd[j]);
        }
        const real mean = w > 0.0 ? m1 / w : 0.0;
        pvEnergy = mean;
        pvNorm = w * pdx;
        pvMeanX = w > 0.0 ? mx / w : 0.0;
        pvDisplayMax = std::max({3.0 * mean, 1.2 * q.depth, 1.0});
        pvClassical = classicalOmega(q, pvVd.data(), n, pdx, mean);
        // the scan band, by initScanRegion's rule
        int lo = n - 1, hi = 0;
        const real limit = 2.0 * std::max(mean, 1e-6);
        for (int j = 0; j < n; ++j)
            if (pvVd[j] < limit) { lo = std::min(lo, j); hi = std::max(hi, j); }
        if (hi <= lo) { lo = 0; hi = n - 1; }
        const real pad = 0.08 * (hi - lo);
        pvScanLo = pvXMin + std::max(0.0, lo - pad) * pdx;
        pvScanHi = pvXMin + std::min(static_cast<real>(n - 1), hi + pad) * pdx;
        // the probe as a note would start it
        const bool probe = q.mapping == Mapping::Probe;
        if (probe && q.output == Output::Position) {
            pvProbeX = std::max(std::abs(q.probePos), pdx);
            pvProbeX2 = -pvProbeX;
        } else {
            pvProbeX = q.probePos + (probe && q.probeFollow != 0 ? pvMeanX : 0.0);
            pvProbeX2 = pvProbeX;
        }
        pvWidth = probe ? std::clamp(q.probeWidth, 0.0, 6.0) : 0.0;
    }

    // ---------------------------------------------------------------- setup
    void buildGrid(const Params& q) {
        const real length = gridExtent(q);
        dx = length / n;
        for (int j = 0; j < n; ++j) x[j] = (j - n / 2) * dx;
        xMin = x[0];
        xMax = x[n - 1];
        invMdx2 = 1.0 / (q.mass * dx * dx);
        offE = -0.5 * invMdx2;
        for (int j = 0; j < n; ++j) v0[j] = potentialAt(q, x[j], q.depth, q.width, 1.0);
    }

    real lfoHz(bool sync, real ratio, real rate) const { return sync ? ratio * freq : rate; }

    void computeMod() {
        mod = Mod{};
        anyLfo = false;
        auto apply = [&](LfoTarget target, real amount, real phase) {
            if (amount <= 0.0) return;
            anyLfo = true;
            const real a = std::clamp(amount, 0.0, 1.0) * std::sin(phase);
            switch (target) {
                case LfoTarget::Depth: mod.depthF += a; break;
                case LfoTarget::Width: mod.widthF += 0.5 * a; break;
                case LfoTarget::Shift: mod.shift += 2.0 * a; break;
                case LfoTarget::Tilt: mod.tilt += a; break;
                case LfoTarget::Mass: mod.massF += 0.8 * a; break;
                case LfoTarget::BoxWidth: mod.box += 12.0 * a; break;
                case LfoTarget::Anharmonic: mod.anh += 0.05 * a; break;
                case LfoTarget::Field: mod.field += a; break;
                case LfoTarget::Leak: mod.leak += 0.5 * a; break;
                case LfoTarget::Lean: mod.lean += a; break;
                case LfoTarget::ProbePos: mod.probe += 6.0 * a; break;
                case LfoTarget::ScanSpeed: mod.scanF += 0.9 * a; break;
                case LfoTarget::PacketPos: mod.pos += 4.0 * a; break;
                case LfoTarget::Momentum: mod.mom += 3.0 * a; break;
                case LfoTarget::PacketWidth: mod.pwidthF += 0.5 * a; break;
                case LfoTarget::Gain: mod.gainF += a; break;
                case LfoTarget::DriveAmount: mod.drive += 0.5 * a; break;
                case LfoTarget::ProbeWidth: mod.pwidth += 3.0 * a; break;
            }
        };
        apply(p.lfoTarget, p.lfoAmount, lfoPhase);
        apply(p.lfo2Target, p.lfo2Amount, lfoPhase2);
        mod.depthF = std::max(mod.depthF, 0.02);
        mod.widthF = std::max(mod.widthF, 0.1);
        mod.massF = std::max(mod.massF, 0.1);
        mod.scanF = std::max(mod.scanF, 0.05);
        mod.pwidthF = std::max(mod.pwidthF, 0.2);
        mod.gainF = std::max(mod.gainF, 0.0);
        probeEff = p.probePos + mod.probe;
        scanSpeedEff = std::max(p.scanSpeed * mod.scanF, 1e-4);
        gainEff = p.gain * mod.gainF;
        leakEff = std::clamp(p.leak + mod.leak, 0.0, 1.0);
        driveEff = std::clamp(p.driveAmount + mod.drive, 0.0, 1.0);
        widthEff = std::clamp(p.probeWidth + mod.pwidth, 0.0, 6.0);
    }

    // Every live parameter (knob value plus LFO) on top of the grid and potential type
    // fixed at noteOn.
    Params livePotential() const {
        Params g = noteP;
        g.mass = p.mass * mod.massF;
        g.boxWidth = std::clamp(p.boxWidth + mod.box, 6.0, 30.0);
        g.anharmonic = std::max(0.0, p.anharmonic + mod.anh);
        g.field = p.field + mod.field;
        g.lean = std::clamp(p.lean + mod.lean, -1.0, 1.0);
        g.barriers = p.barriers;
        return g;
    }

    void rebuildPotential() {
        const Params g = livePotential();
        const real depth = p.depth * mod.depthF, width = p.width * mod.widthF;
        const real curvature = mod.depthF / (mod.widthF * mod.widthF);  // Harmonic: depth scales, width stretches
        const real slope = mod.tilt * std::max(eMean, 1e-3) / std::max(0.5 * (xMax - xMin), 1e-6);
        for (int j = 0; j < n; ++j) {
            v[j] = potentialAt(g, x[j] - mod.shift, depth, width, curvature) + slope * x[j];
            absorb[j] = absorberAt(leakEff, x[j], xMin, xMax);
        }
        invMdx2 = 1.0 / (g.mass * dx * dx);
        offE = -0.5 * invMdx2;
        coefDt = -1.0;  // force coefficient rebuild
        potentialDirty = false;
        vBuilt = vMod();
        absorbing = leakEff > 0.0;
        leaked = leaked || absorbing;
    }

    // ---------------------------------------------------------------- packet knobs, live
    // Cubic (Catmull-Rom) read of the state at fractional grid index u; 0 off the grid.
    void sampleAt(real u, real& r, real& i) const {
        const int j = static_cast<int>(std::floor(u));
        const real f = u - j;
        auto at = [&](int k, const real* a) { return (k < 0 || k >= n) ? 0.0 : a[k]; };
        auto cr = [&](const real* a) {
            const real p0 = at(j - 1, a), p1 = at(j, a), p2 = at(j + 1, a), p3 = at(j + 2, a);
            return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
        };
        r = cr(QR);
        i = cr(QI);
    }

    // Push by dxShift, stretch by `stretch` about the mean position, kick by dk; then
    // re-centre the gauge on the new mean energy so the solver stays accurate. The norm
    // comes back to what it was before the change (the resampling and the grid edge move
    // it slightly): 1, or for a note that has leaked, what the absorber left.
    void applyPacketChange(real dxShift, real stretch, real dk) {
        ownState();
        const real s0 = leaked ? normNow() : 1.0;
        if (dxShift != 0.0 || stretch != 1.0) {
            real m = 0.0, w = 0.0;
            for (int j = 0; j < n; ++j) { const real pr = QR[j] * QR[j] + QI[j] * QI[j]; m += pr * x[j]; w += pr; }
            const real c = w > 0 ? m / w : 0.0;
            const real amp = 1.0 / std::sqrt(stretch);
            for (int j = 0; j < n; ++j) {  // read the old state into the scratch rows
                const real src = c + (x[j] - dxShift - c) / stretch;
                sampleAt((src - xMin) / dx, ypr[j], ypi[j]);
            }
            for (int j = 0; j < n; ++j) { QR[j] = ypr[j] * amp; QI[j] = ypi[j] * amp; }
        }
        if (dk != 0.0) {
            for (int j = 0; j < n; ++j) {
                const real c = std::cos(dk * x[j]), s = std::sin(dk * x[j]);
                const real r = QR[j] * c - QI[j] * s;
                QI[j] = QR[j] * s + QI[j] * c;
                QR[j] = r;
            }
        }
        if (!leaked) {
            renormalise();
        } else {
            const real s1 = normNow();
            if (s1 > 0.0 && s0 > 0.0) {
                const real k = std::sqrt(s0 / s1);
                for (int j = 0; j < n; ++j) { QR[j] *= k; QI[j] *= k; }
            }
        }
        // physical psi = q exp(-i eShift t); move eShift to the new mean, keeping psi
        real mean = 0.0, spread = 0.0;
        moments(mean, spread);
        const real c = std::cos(mean * t), s = std::sin(mean * t);  // q' = q exp(+i mean_s t)
        for (int j = 0; j < n; ++j) {
            const real r = QR[j] * c - QI[j] * s;
            QI[j] = QR[j] * s + QI[j] * c;
            QR[j] = r;
        }
        eShift += mean;
        eSpread = spread;
        updatePitch();
        coefDt = -1.0;
    }

    void applyPacketKnobs() {
        const real pos = p.packetPos + mod.pos;
        const real mom = p.momentum + mod.mom;
        const real width = std::max(p.packetWidth * mod.pwidthF, 0.05);
        const real dPos = pos - posApplied, dMom = mom - momApplied, ratio = width / widthApplied;
        if (std::abs(dPos) < 1e-6 && std::abs(dMom) < 1e-6 && std::abs(ratio - 1.0) < 1e-6) return;
        applyPacketChange(dPos, ratio, dMom);
        posApplied = pos;
        momApplied = mom;
        widthApplied = width;
    }

    void rebuildCoefficients() {
        const real alpha = 0.5 * dt;
        const real bI = alpha * offE;  // b = i * bI
        real prevCr = 0.0, prevCi = 0.0;
        for (int j = 0; j < n; ++j) {
            const real dj = invMdx2 + v[j] - eShift;
            ad[j] = alpha * dj;
            gam[j] = alpha * absorb[j];  // H gets -i Gamma: a_j = (1 + alpha Gamma) + i alpha d_j
            // m_j = a_j - b c'_{j-1};  a_j = 1 + i ad_j;  b c' = (-bI ci, bI cr)
            const real mr = 1.0 + gam[j] + (j > 0 ? bI * prevCi : 0.0);
            const real mi = ad[j] - (j > 0 ? bI * prevCr : 0.0);
            const real den = mr * mr + mi * mi;
            imr[j] = mr / den;
            imi[j] = -mi / den;
            // c'_j = b / m_j = i bI (imr + i imi) = (-bI imi, bI imr)
            cpr[j] = -bI * imi[j];
            cpi[j] = bI * imr[j];
            prevCr = cpr[j];
            prevCi = cpi[j];
        }
        coefDt = dt;
        ++coefRebuilds;
        laneCoef = false;
    }

    // The coefficients in the lane kernel's form (lanes.h): e_j = (1 - gam_j - i ad_j) / m_j
    // and c_j = (cpr_j, cpi_j), where 1 / m_j = (imr_j, imi_j).
    void exportCoefficients() {
        const int st = lane.stride;
        for (int j = 0; j < n; ++j) {
            const real keep = 1.0 - gam[j];
            lane.er[j * st] = keep * imr[j] + ad[j] * imi[j];
            lane.ei[j * st] = keep * imi[j] - ad[j] * imr[j];
            lane.cr[j * st] = cpr[j];
            lane.ci[j * st] = cpi[j];
        }
        laneCoef = true;
    }

    // Before a lane step: what step() checks first, then whatever the lane lacks.
    void lanePrepare() {
        if (coefDt != dt) rebuildCoefficients();
        if (!laneCoef) exportCoefficients();
        if (!inLane) {
            if (!laneCopy) {
                const int st = lane.stride;
                for (int j = 0; j < n; ++j) {
                    lane.qr[j * st] = QR[j];
                    lane.qi[j * st] = QI[j];
                }
            }
            inLane = true;
        }
    }

    void ensureCoefficients() {
        if (potentialDirty) rebuildPotential();
        if (coefDt != dt) rebuildCoefficients();
    }

    // <H_s> and <H_s^2> - <H_s>^2 for the current state, H_s = H - eShift
    void moments(real& mean, real& spread) const {
        fromLane();
        real m1 = 0.0, m2 = 0.0, nrm = 0.0;
        for (int j = 0; j < n; ++j) {
            const real dj = invMdx2 + v[j] - eShift;
            real hr = dj * QR[j], hi = dj * QI[j];
            if (j > 0) { hr += offE * QR[j - 1]; hi += offE * QI[j - 1]; }
            if (j < n - 1) { hr += offE * QR[j + 1]; hi += offE * QI[j + 1]; }
            m1 += QR[j] * hr + QI[j] * hi;
            m2 += hr * hr + hi * hi;
            nrm += QR[j] * QR[j] + QI[j] * QI[j];
        }
        mean = m1 / nrm;
        spread = std::sqrt(std::max(m2 / nrm - mean * mean, 0.0));
    }

    void initPacket() {
        const Params& q = noteP;
        real x0 = 0.0, sigma = 1.0;
        packetPlacement(q, xMin, xMax, dx, x0, sigma);
        inLane = false;  // a new state, in QR/QI
        laneCopy = false;
        real nrm = 0.0, peak = 0.0;
        for (int j = 0; j < n; ++j) {
            const real d = x[j] - x0;
            const real a = std::exp(-d * d / (4.0 * sigma * sigma));
            QR[j] = a * std::cos(q.momentum * x[j]);
            QI[j] = a * std::sin(q.momentum * x[j]);
            nrm += a * a;
        }
        const real s = 1.0 / std::sqrt(nrm * dx);
        for (int j = 0; j < n; ++j) {
            QR[j] *= s;
            QI[j] *= s;
            peak = std::max(peak, std::hypot(QR[j], QI[j]));
        }
        ampScale = peak > 0 ? 1.0 / peak : 1.0;
        probScale = ampScale * ampScale;
    }

    void updatePitch() {
        if (p.mapping == Mapping::Probe) {
            tau = 2.0 * kPi * freq / (eRefUsed * sr);
        } else {
            tau = scanSpeedEff * kScanHop / sr;
        }
        const int want = static_cast<int>(std::ceil(3.0 * eSpread * tau / kTheta));
        substepsWanted = std::clamp(want, 1, kMaxSubsteps);
        substeps = std::min(substepsWanted, maxSubsteps);
        dt = tau / substeps;  // step() rebuilds the coefficients before using a new dt
        if (driveLatched) updateDriveOmega();
    }

    // ---------------------------------------------------------------- drive
    // Crank-Nicolson evolves a level of energy E (in the shifted gauge) at (2/dt) atan(E dt/2)
    // instead of E, so the drive runs at the difference of those for its pair.
    void updateDriveOmega() {
        const real h = 0.5 * dt;
        const real w = std::abs(std::atan((driveTo - eShift) * h) - std::atan((driveFrom - eShift) * h)) / h;
        if (w == driveOmega) return;
        drivePhase0 = std::fmod(drivePhase0 + driveOmega * (t - driveT0), 2.0 * kPi);
        driveT0 = t;
        driveOmega = w;
    }

    bool drivePairValid(real eFrom, real eTo, real dipole) const {
        return drivePairUsable(eFrom, eTo, dipole, xMax - xMin);
    }

    // Takes the last setDrive() pair; the phase starts at 0 now. The caller sets driveOmega
    // (updateDriveOmega) once dt is known.
    void latchDrive() {
        driveLatched = true;
        driveFrom = driveExtFrom;
        driveTo = driveExtTo;
        driveDipole = driveExtDipole;
        drivePhase0 = 0.0;
        driveT0 = t;
        driveOmega = 0.0;
    }

    // Per control tick: the field amplitude for the drive amount, and whether the drive is
    // on. Omega = amount x 0.25 x eRef (one population cycle per 4 / amount note periods in
    // Probe), A = Omega / dipole, at most the field of LfoTarget::Tilt at full amount.
    void updateDrive() {
        driving = driveLatched && driveEff > 0.0 && driveOmega > 0.0;
        if (!driving) {
            driveA = 0.0;
            kickOn = false;
            return;
        }
        const real omega = driveEff * kDriveRabi * eRefUsed;
        const real cap = std::max(eMean, 1e-3) / std::max(0.5 * (xMax - xMin), 1e-6);
        driveA = std::min(omega / driveDipole, cap);
    }

    // The field at sim time tMid, held until the next update: its kick over one sample (one
    // hop in Scan), exp(-i D tau x_j), by a phasor recurrence over j in four interleaved
    // chains (a quarter of the grid each) so the multiplies overlap.
    void setDriveField(real tMid) {
        const real d = driveA * std::sin(drivePhase0 + driveOmega * (tMid - driveT0));
        kickOn = d != 0.0;
        if (!kickOn) return;
        const real a = d * tau;
        const int q = n / 4;
        const real sc = std::cos(a * dx), ss = -std::sin(a * dx);
        real c[4], z[4];
        for (int g = 0; g < 4; ++g) {
            c[g] = std::cos(a * x[g * q]);
            z[g] = -std::sin(a * x[g * q]);
        }
        for (int k = 0; k < q; ++k) {
            for (int g = 0; g < 4; ++g) {
                kickC[g * q + k] = c[g];
                kickS[g * q + k] = z[g];
                const real c2 = c[g] * sc - z[g] * ss;
                z[g] = c[g] * ss + z[g] * sc;
                c[g] = c2;
            }
        }
        for (int j = 4 * q; j < n; ++j) {
            kickC[j] = std::cos(a * x[j]);
            kickS[j] = -std::sin(a * x[j]);
        }
    }

    // The kick on the state where it is (state()); in QR/QI it makes the lane's copy stale.
    void applyKick() {
        const real* kc = kickC.data();
        const real* ks = kickS.data();
        const State q = state();
        const int st = q.st;
        for (int j = 0; j < n; ++j) {
            const real r = q.r[j * st] * kc[j] - q.i[j * st] * ks[j];
            q.i[j * st] = q.r[j * st] * ks[j] + q.i[j * st] * kc[j];
            q.r[j * st] = r;
        }
        if (!inLane) laneCopy = false;
    }

    void initScanRegion() {
        // classically allowed region at twice the mean energy, padded by 8%
        int lo = n - 1, hi = 0;
        const real limit = 2.0 * std::max(eMean, 1e-6);
        for (int j = 0; j < n; ++j)
            if (v0[j] < limit) { lo = std::min(lo, j); hi = std::max(hi, j); }
        if (hi <= lo) { lo = 0; hi = n - 1; }
        const real pad = 0.08 * (hi - lo);
        scanLo = std::max(0.0, lo - pad);
        scanHi = std::min(static_cast<real>(n - 1), hi + pad);
    }

    // ---------------------------------------------------------------- solver
    void step() {
        ownState();
        if (coefDt != dt) rebuildCoefficients();
        // forward sweep with the CN right-hand side computed on the fly
        const real bI = 0.5 * dt * offE;
        real yr = 0.0, yi = 0.0;
        for (int j = 0; j < n; ++j) {
            const real sr_ = QR[j - 1] + QR[j + 1];  // ghost cells are zero
            const real si_ = QI[j - 1] + QI[j + 1];
            const real keep = 1.0 - gam[j];  // (1 - alpha Gamma) on the right-hand side
            const real rr = keep * QR[j] + ad[j] * QI[j] + bI * si_;
            const real ri = keep * QI[j] - ad[j] * QR[j] - bI * sr_;
            const real tr = rr + bI * yi;
            const real ti = ri - bI * yr;
            yr = tr * imr[j] - ti * imi[j];
            yi = tr * imi[j] + ti * imr[j];
            ypr[j] = yr;
            ypi[j] = yi;
        }
        // back substitution; the running value stays in registers (re-reading the
        // element just stored puts store-to-load forwarding in the dependency chain)
        real nr = ypr[n - 1], ni = ypi[n - 1];
        QR[n - 1] = nr;
        QI[n - 1] = ni;
        for (int j = n - 2; j >= 0; --j) {
            const real r = ypr[j] - (cpr[j] * nr - cpi[j] * ni);
            const real i = ypi[j] - (cpr[j] * ni + cpi[j] * nr);
            QR[j] = r;
            QI[j] = i;
            nr = r;
            ni = i;
        }
        t += dt;
    }

    // The norm and the renormalise read the state where it is (QR/QI or the lane), with the
    // same arithmetic either way.
    real normNow() const {
        real s = 0.0;
        if (inLane) {
            const int st = lane.stride;
            for (int j = 0; j < n; ++j) s += lane.qr[j * st] * lane.qr[j * st] + lane.qi[j * st] * lane.qi[j * st];
        } else {
            for (int j = 0; j < n; ++j) s += QR[j] * QR[j] + QI[j] * QI[j];
        }
        return s * dx;
    }

    void renormalise() {
        const real s = normNow();
        if (s > 0.0 && std::abs(s - 1.0) > 1e-12) {
            const real k = 1.0 / std::sqrt(s);
            if (inLane) {
                const int st = lane.stride;
                for (int j = 0; j < n; ++j) { lane.qr[j * st] *= k; lane.qi[j * st] *= k; }
            } else {
                for (int j = 0; j < n; ++j) { QR[j] *= k; QI[j] *= k; }
                laneCopy = false;
            }
        }
    }

    // ---------------------------------------------------------------- scan
    void buildTable(std::vector<real>& outR, std::vector<real>& outI) {
        fromLane();
        const real c = std::cos(eShift * t), s = -std::sin(eShift * t);  // exp(-i eShift t)
        const real span = scanHi - scanLo;
        for (int k = 0; k < kTable; ++k) {
            const real pos = scanLo + span * k / kTable;
            const int j0 = std::min(static_cast<int>(pos), n - 2);
            const real f = pos - j0;
            const real ar = QR[j0] * (1 - f) + QR[j0 + 1] * f;
            const real ai = QI[j0] * (1 - f) + QI[j0 + 1] * f;
            if (p.output == Output::Prob) {
                fr[k] = (ar * ar + ai * ai) * probScale;
                fi[k] = 0.0;
            } else if (p.output == Output::Position) {  // Re psi panned across the band
                const real re = (ar * c - ai * s) * ampScale;
                fr[k] = panL[k] * re;
                fi[k] = panR[k] * re;
            } else {
                fr[k] = (ar * c - ai * s) * ampScale;
                fi[k] = (ar * s + ai * c) * ampScale;
            }
        }
        // band-limit: keep harmonics |h| <= H with H * freq below ~0.45 sr; drop DC
        fft.run(fr.data(), fi.data(), -1);
        const int hmax = std::clamp(static_cast<int>(0.45 * sr / std::max(freq, 1.0)), 1, kTable / 2 - 1);
        if (p.output == Output::Direction) {
            // The table index grows with x, so harmonic h > 0 is a wave moving right (k > 0) and
            // kTable - h one moving left. With F that spectrum, G below holds Re(left part) +
            // i Re(right part): G[h] = (conj F[N-h] + i F[h]) / 2, G[N-h] = (F[N-h] + i conj F[h]) / 2.
            for (int h = 1; h <= hmax; ++h) {
                const real ar = fr[h], ai = fi[h], br = fr[kTable - h], bi = fi[kTable - h];
                fr[h] = 0.5 * (br - ai);
                fi[h] = 0.5 * (ar - bi);
                fr[kTable - h] = 0.5 * (br + ai);
                fi[kTable - h] = 0.5 * (bi + ar);
            }
        }
        fr[0] = fi[0] = 0.0;
        for (int h = hmax + 1; h <= kTable - hmax - 1; ++h) fr[h] = fi[h] = 0.0;
        fft.run(fr.data(), fi.data(), +1);
        const real inv = 1.0 / kTable;
        for (int k = 0; k < kTable; ++k) { outR[k] = fr[k] * inv; outI[k] = fi[k] * inv; }
    }

    // ---------------------------------------------------------------- envelope
    real nextEnv() {
        const real a = std::max(p.attack, 1e-4) * sr;
        const real d = std::max(p.decay, 1e-4) * sr;
        const real r = std::max(p.release, 1e-4) * sr;
        const real sus = std::clamp(p.sustain, 0.0, 1.0);
        switch (stage) {
            case Stage::Idle: env = 0.0; break;
            case Stage::Attack:
                env += 1.0 / a;
                if (env >= 1.0) { env = 1.0; stage = Stage::Decay; }
                break;
            case Stage::Decay:
                env -= (1.0 - sus) / d;
                if (env <= sus) { env = sus; stage = Stage::Sustain; }
                break;
            case Stage::Sustain: env = sus; break;
            case Stage::Release:
                env -= 1.0 / r;
                if (env <= 0.0) { env = 0.0; stage = Stage::Idle; }
                break;
        }
        return env;
    }

    void controlTick() {
        const bool l1 = p.lfoAmount > 0.0, l2 = p.lfo2Amount > 0.0;
        const real scanBefore = scanSpeedEff;
        computeMod();
        if ((l1 || l2) && !(vMod() == vBuilt)) potentialDirty = true;
        applyPacketKnobs();
        if (p.mapping == Mapping::Scan && scanSpeedEff != scanBefore) updatePitch();
        real fastest = 0.0;
        if (l1) fastest = std::max(fastest, lfoHz(p.lfoSync, p.lfoRatio, p.lfoRate));
        if (l2) fastest = std::max(fastest, lfoHz(p.lfo2Sync, p.lfo2Ratio, p.lfo2Rate));
        controlInterval = fastest > 0.0
            ? std::clamp(static_cast<int>(sr / (kUpdatesPerLfoCycle * fastest)), 2, kControlInterval)
            : kControlInterval;
        updateDrive();
        const bool probe = p.mapping == Mapping::Probe;
        if (driving && probe) {
            // at least 16 field updates per drive cycle, each sampled at the middle of its
            // interval (Scan updates once per hop instead, in preSample)
            const real per = 2.0 * kPi / (16.0 * driveOmega * tau);
            const int iv = per >= kControlInterval ? kControlInterval : std::max(2, static_cast<int>(per));
            controlInterval = std::min(controlInterval, iv);
            setDriveField(t + 0.5 * controlInterval * tau);
        }
        if (probe && (p.probeFollow != 0 || following)) updateFollow();
        ensureCoefficients();
    }

    // ---------------------------------------------------------------- Follow packet
    real meanPosition() const {
        const State q = state();
        const int st = q.st;
        real m = 0.0, w = 0.0;
        for (int j = 0; j < n; ++j) {
            const real pr = q.r[j * st] * q.r[j * st] + q.i[j * st] * q.i[j * st];
            m += pr * x[j];
            w += pr;
        }
        return w > 0.0 ? m / w : 0.0;
    }

    // Per control tick (Probe): the two one-poles move toward <x> while Follow packet is on
    // (not in Position output), and back toward 0 once it is off, so switching it either way
    // on a held note glides instead of jumping; their output offsets the probe. <x> is the
    // average over the samples since the last tick: the packet's own swing at the note
    // frequency would otherwise alias, near multiples of sr / interval, to a slow wander.
    void updateFollow() {
        const bool on = p.probeFollow != 0 && p.output != Output::Position;
        const real target = on ? (followCount > 0 ? followSum / followCount : meanPosition()) : 0.0;
        followSum = 0.0;
        followCount = 0;
        followMeasure = on;
        const real alpha = 1.0 - std::exp(-controlInterval / (kFollowSeconds * sr));
        follow1 += alpha * (target - follow1);
        follow2 += alpha * (follow1 - follow2);
        following = on || std::abs(follow1) > 1e-9 || std::abs(follow2) > 1e-9;
        if (!following) follow1 = follow2 = 0.0;
        else probeEff += follow2;
    }

    void advanceLfo(int samples) {
        auto adv = [&](real& ph, real hz) {
            ph += 2.0 * kPi * hz * samples / sr;
            if (ph > 2.0 * kPi) ph -= 2.0 * kPi * std::floor(ph / (2.0 * kPi));
        };
        adv(lfoPhase, lfoHz(p.lfoSync, p.lfoRatio, p.lfoRate));
        adv(lfoPhase2, lfoHz(p.lfo2Sync, p.lfo2Ratio, p.lfo2Rate));
    }

    // One block: the per-sample pieces below with this voice's own solver steps between
    // them. PolyEngine (Engine::stepTogether) runs the same pieces with the steps of all
    // its voices fused, so both paths share every line of the read-out.
    void process(float* left, float* right, int numSamples) {
        if (!beginBlock()) {
            std::fill(left, left + numSamples, 0.0f);
            std::fill(right, right + numSamples, 0.0f);
            return;
        }
        ownState();  // this path steps QR/QI (after PolyEngine's lanes stepped the voice)
        for (int k = 0; k < numSamples; ++k) {
            const int steps = preSample();
            for (int s2 = 0; s2 < steps; ++s2) step();
            if (!postSample(left[k], right[k])) {  // the note ended (or the NaN guard ended it)
                std::fill(left + k + 1, left + numSamples, 0.0f);
                std::fill(right + k + 1, right + numSamples, 0.0f);
                break;
            }
        }
        endBlock();
    }

    // ---------------------------------------------------------------- process(), split per sample
    // A block is beginBlock(), then per sample preSample(), its solver steps and
    // postSample(), then endBlock(). The state that lives across the samples of a block
    // is kept in `run`.
    struct Run {
        bool probe = true;
        int i0 = 0;
        real f = 0.0;
        real rotC = 1, rotS = 0, stepC = 1, stepS = 0, rotTau = 0, rotShift = 0;
        bool hop = false;  // Scan: the solver advances this sample (table rebuilt after)
        real outL = 0, outR = 0;
    } run;

    // The probe read state for the current control tick. A point read at probeEff unless
    // Follow, a window, Position or Direction is in use (readSetup). Idempotent between
    // control ticks, so beginBlock() can re-run it: the ramp of a followed read (point or
    // window), which has history, moves only in tickProbe() and preSample().
    void runProbeIndex() {
        const bool probe = p.mapping == Mapping::Probe;
        if (!(probe && (following || widthEff > 0.0 || p.output == Output::Position || p.output == Output::Direction))) {
            earsOn = dirOn = winOn = rampOn = false;
            const real pos = (probeEff - xMin) / dx;
            run.i0 = std::clamp(static_cast<int>(std::floor(pos)), 0, n - 2);
            run.f = std::clamp(pos - run.i0, 0.0, 1.0);
            return;
        }
        readSetup();
    }

    // After a control tick: the read state, and the followed read's ramp toward the new
    // read point over the coming interval (linear in the fractional index).
    void tickProbe() {
        const bool hadWindow = rampOn && winOn;  // last tick's followed window: keep it to fade from
        if (hadWindow) winRead = 1 - winRead;
        runProbeIndex();
        fadeOn = false;
        if (!rampOn) {
            rampWas = false;
            winRead = 0;
            return;
        }
        const real target = (probeEff - xMin) / dx;
        rampPos = rampWas ? rampTarget : target;
        rampTarget = target;
        rampStep = (rampTarget - rampPos) / controlInterval;
        rampWas = true;
        if (winOn && hadWindow) {
            fadeOn = true;
            fadeA = 0.0;
            fadeStep = 1.0 / controlInterval;
        }
    }

    // A point read at fractional grid index pos: i0 in 0..n-2, or 1..n-3 for Direction,
    // which also reads the neighbours on either side.
    void pointIndex(real pos, int& i0, real& f) const {
        const int lo = dirOn ? 1 : 0, hi = dirOn ? n - 3 : n - 2;
        i0 = std::clamp(static_cast<int>(std::floor(pos)), lo, hi);
        f = std::clamp(pos - i0, 0.0, 1.0);
    }

    real potentialAtIndex(real pos) const {
        const real u = std::clamp(pos, 0.0, static_cast<real>(n - 1));
        const int j = std::min(static_cast<int>(u), n - 2);
        const real f = u - j;
        return v[j] * (1 - f) + v[j + 1] * f;
    }

    void readSetup() {
        const bool probe = p.mapping == Mapping::Probe;
        earsOn = probe && p.output == Output::Position;
        dirOn = probe && p.output == Output::Direction;
        winOn = probe && widthEff > 0.0;
        rampOn = probe && following && !earsOn;  // Position's ears stay put while Follow glides back
        if (earsOn) {  // fixed about x = 0: Follow does not move them
            const real d = std::max(std::abs(p.probePos + mod.probe), dx);
            earX[0] = d;
            earX[1] = -d;
        } else {
            earX[0] = earX[1] = probeEff;
        }
        pointIndex((earX[0] - xMin) / dx, run.i0, run.f);
        if (earsOn) pointIndex((earX[1] - xMin) / dx, i0b, fb);
        const real mEff = p.mass * mod.massF;
        if (dirOn) {
            // The packet's local wavenumber at the probe, floored where a local plane wave has
            // no meaning: within an Airy length (2 m |V'|)^(-1/3) of a turning point (V = E,
            // where sqrt(2 m |E - V|) goes to 0 and S'/k would swell the level by up to n / 2 pi),
            // below the packet's momentum spread 1 / (2 sigma), or below one wavelength per grid.
            const real u = (earX[0] - xMin) / dx;
            const real vp = potentialAtIndex(u);
            const int jc = std::clamp(static_cast<int>(std::lround(u)), 1, n - 2);
            const real slope = std::abs(v[jc + 1] - v[jc - 1]) / (2.0 * dx);
            const real kFloor = std::max({std::cbrt(2.0 * mEff * slope), 0.5 / widthApplied, kPi / (xMax - xMin)});
            const real k = std::max(std::sqrt(2.0 * mEff * std::abs(eShift - vp)), kFloor);
            dirScale = 0.5 / std::sin(std::min(k * dx, 0.5 * kPi));  // 1 / (2 dx k_num), k_num = sin(k dx) / dx
        }
        if (winOn) {
            buildWindow(rampOn ? winRead : 0, earX[0], mEff);
            if (earsOn) buildWindow(1, earX[1], mEff);
        }
    }

    // Probe width: weights w_j = tri_j cos(k (x_j - xp)) / Nrm over the triangle tri of
    // half-width dx + W/2 about xp, with k the packet's local wavenumber there (0 where it is
    // classically forbidden) and Nrm = (sum tri + sum tri cos(2 k (x_j - xp))) / 2, so a plane
    // wave e^(+-ikx) keeps its level. k fades in over the first 2 dx of width, so the window
    // starts from the point read's own triangle (half-width dx) as the width leaves 0.
    void buildWindow(int e, real xp, real mEff) {
        const real u = (xp - xMin) / dx;
        const real half = 1.0 + 0.5 * widthEff / dx;  // in grid steps
        const int lo = std::max(0, static_cast<int>(std::ceil(u - half)));
        const int hi = std::min(n - 1, static_cast<int>(std::floor(u + half)));
        real vsum = 0.0, tsum = 0.0;  // V averaged over the window, so k moves smoothly with it
        for (int j = lo; j <= hi; ++j) {
            const real tri = std::max(0.0, 1.0 - std::abs(j - u) / half);
            vsum += tri * v[j];
            tsum += tri;
        }
        const real vp = tsum > 0.0 ? vsum / tsum : potentialAtIndex(u);
        const real k = std::sqrt(2.0 * mEff * std::max(eShift - vp, 0.0)) * std::min(1.0, widthEff / (2.0 * dx));
        const real th = k * dx;
        real c = std::cos(th * (lo - u)), s = std::sin(th * (lo - u));
        const real cs = std::cos(th), sn = std::sin(th);
        real* w = winW[e].data();
        real sumTri = 0.0, sumTri2 = 0.0;
        for (int j = lo; j <= hi; ++j) {
            const real tri = std::max(0.0, 1.0 - std::abs(j - u) / half);
            w[j] = tri * c;
            sumTri += tri;
            sumTri2 += tri * (2.0 * c * c - 1.0);
            const real c2 = c * cs - s * sn;
            s = s * cs + c * sn;
            c = c2;
        }
        const real nrm = 0.5 * (sumTri + sumTri2);
        const real inv = nrm > 0.0 ? 1.0 / nrm : 0.0;
        for (int j = lo; j <= hi; ++j) w[j] *= inv;
        winLo[e] = lo;
        winHi[e] = hi;
    }

    // The window's sum of q (and, for Direction, of q_{j+1} - q_{j-1}).
    template <bool Diff>
    void windowRead(int e, real& sr_, real& si_, real& dr, real& di) const {
        const real* w = winW[e].data();
        const State q = state();
        const real* qr_ = q.r;
        const real* qi_ = q.i;
        const int st = q.st;
        real a = 0.0, b = 0.0, c = 0.0, d = 0.0;
        for (int j = winLo[e]; j <= winHi[e]; ++j) {
            a += w[j] * qr_[j * st];
            b += w[j] * qi_[j * st];
            if (Diff) {
                c += w[j] * (qr_[(j + 1) * st] - qr_[(j - 1) * st]);  // ghost cells are zero
                d += w[j] * (qi_[(j + 1) * st] - qi_[(j - 1) * st]);
            }
        }
        sr_ = a;
        si_ = b;
        dr = c;
        di = d;
    }

    bool beginBlock() {
        if (stage == Stage::Idle) return false;
        run.probe = p.mapping == Mapping::Probe;
        runProbeIndex();
        run.rotC = std::cos(eShift * t); run.rotS = -std::sin(eShift * t);
        run.stepC = std::cos(eShift * tau); run.stepS = -std::sin(eShift * tau);
        run.rotTau = tau;
        run.rotShift = eShift;
        return true;
    }

    int preSample() {
        if (controlCounter <= 0) {
            controlTick();
            advanceLfo(controlInterval);
            controlCounter = controlInterval;
            tickProbe();
        }
        --controlCounter;
        run.outL = run.outR = 0.0;
        if (run.probe) {
            if (rampOn) {  // the followed point or window moves every sample, not once per tick
                const real pos = rampPos;
                rampPos += rampStep;
                if (!winOn) pointIndex(pos, run.i0, run.f);
            }
            const int i0 = run.i0;
            const real f = run.f;
            real ar, ai, dr = 0.0, di = 0.0;
            if (winOn) {
                if (dirOn) windowRead<true>(winRead, ar, ai, dr, di);
                else windowRead<false>(winRead, ar, ai, dr, di);
                if (fadeOn) {  // Follow: from the last tick's window to this one's
                    real br, bi, er = 0.0, ei = 0.0;
                    if (dirOn) windowRead<true>(1 - winRead, br, bi, er, ei);
                    else windowRead<false>(1 - winRead, br, bi, er, ei);
                    const real a = fadeA;
                    fadeA += fadeStep;
                    ar = br + a * (ar - br);
                    ai = bi + a * (ai - bi);
                    dr = er + a * (dr - er);
                    di = ei + a * (di - ei);
                }
            } else {
                const State q = state();
                ar = q.r[i0 * q.st] * (1 - f) + q.r[(i0 + 1) * q.st] * f;
                ai = q.i[i0 * q.st] * (1 - f) + q.i[(i0 + 1) * q.st] * f;
            }
            // pitch changed mid-block, or a packet change re-gauged the state
            if (run.rotTau != tau || run.rotShift != eShift) {
                run.rotC = std::cos(eShift * t); run.rotS = -std::sin(eShift * t);
                run.stepC = std::cos(eShift * tau); run.stepS = -std::sin(eShift * tau);
                run.rotTau = tau;
                run.rotShift = eShift;
            }
            const real rotC = run.rotC, rotS = run.rotS;
            const real pr = ar * rotC - ai * rotS, pi = ar * rotS + ai * rotC;
            const real nc = rotC * run.stepC - rotS * run.stepS;
            run.rotS = rotC * run.stepS + rotS * run.stepC;
            run.rotC = nc;
            switch (p.output) {
                case Output::ReIm: run.outL = pr * ampScale; run.outR = pi * ampScale; break;
                case Output::Mono: run.outL = run.outR = pr * ampScale; break;
                case Output::Prob: run.outL = run.outR = (ar * ar + ai * ai) * probScale; break;
                case Output::Position: {
                    real br = ar, bi = ai;  // the left ear (until readSetup has set one up)
                    if (earsOn) {
                        if (winOn) {
                            real unusedR, unusedI;
                            windowRead<false>(1, br, bi, unusedR, unusedI);
                        } else {
                            const State q = state();
                            br = q.r[i0b * q.st] * (1 - fb) + q.r[(i0b + 1) * q.st] * fb;
                            bi = q.i[i0b * q.st] * (1 - fb) + q.i[(i0b + 1) * q.st] * fb;
                        }
                    }
                    run.outL = (br * rotC - bi * rotS) * ampScale;
                    run.outR = pr * ampScale;
                    break;
                }
                case Output::Direction: {
                    if (!winOn) {  // central difference of the point read (i0 is in 1..n-3)
                        const State q = state();
                        const real* sr = q.r;
                        const real* si = q.i;
                        const int st = q.st;
                        dr = (sr[(i0 + 1) * st] - sr[(i0 - 1) * st]) * (1 - f) + (sr[(i0 + 2) * st] - sr[i0 * st]) * f;
                        di = (si[(i0 + 1) * st] - si[(i0 - 1) * st]) * (1 - f) + (si[(i0 + 2) * st] - si[i0 * st]) * f;
                    }
                    // S' / k_num; right-moving part (S - i S'/k) / 2, left-moving (S + i S'/k) / 2
                    dr *= dirScale;
                    di *= dirScale;
                    const real rr = 0.5 * (ar + di), ri = 0.5 * (ai - dr);
                    const real lr = 0.5 * (ar - di), li = 0.5 * (ai + dr);
                    run.outL = (lr * rotC - li * rotS) * ampScale;
                    run.outR = (rr * rotC - ri * rotS) * ampScale;
                    break;
                }
            }
            if (followMeasure) {
                followSum += meanPosition();
                ++followCount;
            }
            if (kickOn) applyKick();  // the drive over this sample, before its solver steps
            return substeps;
        }
        run.hop = hopCounter <= 0;
        if (!run.hop) return 0;
        std::swap(tabPrevR, tabCurR);
        std::swap(tabPrevI, tabCurI);
        if (driving) {  // Scan: the field once per hop
            setDriveField(t + 0.5 * tau);
            if (kickOn) applyKick();
        }
        return substeps;
    }

    bool postSample(float& left, float& right) {
        if (!run.probe) {
            if (run.hop) {
                buildTable(tabCurR, tabCurI);
                hopCounter = kScanHop;
            }
            const real w = 1.0 - static_cast<real>(hopCounter) / kScanHop;
            --hopCounter;
            const real ph = scanPhase * kTable;
            const int j0 = static_cast<int>(ph) & (kTable - 1);
            const int j1 = (j0 + 1) & (kTable - 1);
            const real fr_ = ph - std::floor(ph);
            auto lerpTab = [&](const std::vector<real>& a) { return a[j0] * (1 - fr_) + a[j1] * fr_; };
            const real r = lerpTab(tabPrevR) * (1 - w) + lerpTab(tabCurR) * w;
            const real i = lerpTab(tabPrevI) * (1 - w) + lerpTab(tabCurI) * w;
            switch (p.output) {
                case Output::ReIm: run.outL = r; run.outR = i; break;
                case Output::Mono:
                case Output::Prob: run.outL = run.outR = r; break;
                case Output::Position:
                case Output::Direction: run.outL = r; run.outR = i; break;  // the tables hold L and R
            }
            scanPhase += freq / sr;
            scanPhase -= std::floor(scanPhase);
        }
        const real outL = run.outL, outR = run.outR;
        // A non-finite sample would poison the DC blocker and everything after it: end
        // the note instead (not expected after packetPlacement; a last guard).
        if (!std::isfinite(outL) || !std::isfinite(outR)) {
            stage = Stage::Idle;
            left = right = 0.0f;
            dcxL = dcyL = dcxR = dcyR = 0.0;
            return false;
        }
        // DC block, envelope, gain, soft clip
        dcyL = outL - dcxL + dcR * dcyL; dcxL = outL;
        dcyR = outR - dcxR + dcR * dcyR; dcxR = outR;
        const real e = nextEnv() * velGain * gainEff;
        left = static_cast<float>(std::tanh(dcyL * e));
        right = static_cast<float>(std::tanh(dcyR * e));
        return stage != Stage::Idle;
    }

    void endBlock() {
        if (!leaked) renormalise();
    }

    // Engine::stepTogether for G voices: Impl::step() with the voices' loops interleaved.
    // Per voice the arithmetic is the same expressions in the same order as step(), so the
    // result is bit-identical (in a build without FMA contraction). Leak = false is the case
    // gam == 0, where (1 - gam) * q is q exactly; it skips 2 of the 16 multiplies per grid
    // point, and multiplies are the bottleneck once the chains overlap.
    template <int G, bool Leak>
    static void stepGroup(Impl* const* v) {
        const int n = v[0]->n;
        real bI[G], yr[G], yi[G];
        const real* qr[G];
        const real* qi[G];
        const real* gam[G];
        const real* ad[G];
        const real* imr[G];
        const real* imi[G];
        real* ypr[G];
        real* ypi[G];
        for (int g = 0; g < G; ++g) {
            Impl& m = *v[g];
            bI[g] = 0.5 * m.dt * m.offE;
            yr[g] = yi[g] = 0.0;
            qr[g] = m.QR; qi[g] = m.QI;
            gam[g] = m.gam.data(); ad[g] = m.ad.data();
            imr[g] = m.imr.data(); imi[g] = m.imi.data();
            ypr[g] = m.ypr.data(); ypi[g] = m.ypi.data();
        }
        for (int j = 0; j < n; ++j) {
            for (int g = 0; g < G; ++g) {
                const real* QR = qr[g];
                const real* QI = qi[g];
                const real sr_ = QR[j - 1] + QR[j + 1];  // ghost cells are zero
                const real si_ = QI[j - 1] + QI[j + 1];
                real rr, ri;
                if (Leak) {
                    const real keep = 1.0 - gam[g][j];
                    rr = keep * QR[j] + ad[g][j] * QI[j] + bI[g] * si_;
                    ri = keep * QI[j] - ad[g][j] * QR[j] - bI[g] * sr_;
                } else {
                    rr = QR[j] + ad[g][j] * QI[j] + bI[g] * si_;
                    ri = QI[j] - ad[g][j] * QR[j] - bI[g] * sr_;
                }
                const real tr = rr + bI[g] * yi[g];
                const real ti = ri - bI[g] * yr[g];
                yr[g] = tr * imr[g][j] - ti * imi[g][j];
                yi[g] = tr * imi[g][j] + ti * imr[g][j];
                ypr[g][j] = yr[g];
                ypi[g][j] = yi[g];
            }
        }
        real nr[G], ni[G];
        real* QR[G];
        real* QI[G];
        const real* cpr[G];
        const real* cpi[G];
        for (int g = 0; g < G; ++g) {
            Impl& m = *v[g];
            QR[g] = m.QR; QI[g] = m.QI;
            cpr[g] = m.cpr.data(); cpi[g] = m.cpi.data();
            nr[g] = ypr[g][n - 1];
            ni[g] = ypi[g][n - 1];
            QR[g][n - 1] = nr[g];
            QI[g][n - 1] = ni[g];
        }
        for (int j = n - 2; j >= 0; --j) {
            for (int g = 0; g < G; ++g) {
                const real r = ypr[g][j] - (cpr[g][j] * nr[g] - cpi[g][j] * ni[g]);
                const real i = ypi[g][j] - (cpr[g][j] * ni[g] + cpi[g][j] * nr[g]);
                QR[g][j] = r;
                QI[g][j] = i;
                nr[g] = r;
                ni[g] = i;
            }
        }
        for (int g = 0; g < G; ++g) v[g]->t += v[g]->dt;
    }

    template <bool Leak>
    static void stepGroupOf(Impl* const* v, int count) {
        switch (count) {
            case 1: stepGroup<1, Leak>(v); break;
            case 2: stepGroup<2, Leak>(v); break;
            case 3: stepGroup<3, Leak>(v); break;
            case 4: stepGroup<4, Leak>(v); break;
            default: break;
        }
    }

    // Voices per fused sweep. About four chains keep the multipliers busy; past that the
    // running values no longer fit in registers. Measured 2026-11-14 on a Ryzen 9 9955HX3D
    // (plain -O3, 8 probe voices at A4): four groups of 2 cost 93% of a core, two of 4
    // cost 81%, one of 8 cost 164%, as much as stepping the voices one by one.
    static constexpr int kFuseGroup = 4;
};

// ---------------------------------------------------------------- public API

Engine::Engine(int gridPoints) : impl_(new Impl(gridPoints)) {}
Engine::~Engine() { delete impl_; }

void Engine::prepare(double sampleRate, int /*maxBlockSize*/) {
    impl_->sr = sampleRate > 0 ? sampleRate : 48000.0;
    impl_->dcR = std::exp(-2.0 * kPi * 20.0 / impl_->sr);
}

void Engine::setParams(const Params& p) {
    Impl& m = *impl_;
    const bool live = p.depth != m.p.depth || p.width != m.p.width || p.mass != m.p.mass ||
                      p.lfoTarget != m.p.lfoTarget || p.lfoAmount != m.p.lfoAmount ||
                      p.lfo2Target != m.p.lfo2Target || p.lfo2Amount != m.p.lfo2Amount ||
                      p.boxWidth != m.p.boxWidth || p.anharmonic != m.p.anharmonic ||
                      p.field != m.p.field || p.leak != m.p.leak || p.lean != m.p.lean ||
                      p.barriers != m.p.barriers;
    const bool pitch = p.mapping != m.p.mapping || p.scanSpeed != m.p.scanSpeed;
    if (previewInputsDiffer(p, m.p)) m.previewOn = true;
    if (p.mapping != m.p.mapping) m.kickOn = false;  // its table is for the other mapping's tau
    m.p = p;
    if (live) m.potentialDirty = true;
    if (pitch && m.stage != Impl::Stage::Idle) {
        m.updatePitch();
        m.hopCounter = 0;
    }
}

void Engine::setReferenceEnergy(real eRef) {
    Impl& m = *impl_;
    m.eRefExternal = eRef;
    if (m.stage != Impl::Stage::Idle && !m.eRefLatched && eRef > 0.0) {
        m.eRefUsed = eRef;
        m.eRefLatched = true;
        m.updatePitch();
    }
}

void Engine::setDrive(real eFrom, real eTo, real dipole) {
    Impl& m = *impl_;
    m.driveExtFrom = eFrom;
    m.driveExtTo = eTo;
    m.driveExtDipole = dipole;
    if (m.stage != Impl::Stage::Idle && !m.driveLatched && m.drivePairValid(eFrom, eTo, dipole)) {
        m.latchDrive();
        m.updateDriveOmega();
    }
}

void Engine::noteOn(real freqHz, float velocity) {
    Impl& m = *impl_;
    m.previewOn = false;
    m.noteP = m.p;
    m.freq = std::max(freqHz, 1.0);
    m.velGain = 0.3 + 0.7 * std::clamp(static_cast<real>(velocity), 0.0, 1.0);
    m.buildGrid(m.noteP);
    m.t = 0.0;
    m.eShift = 0.0;
    m.lfoPhase = 0.0;
    m.lfoPhase2 = 0.0;
    m.computeMod();  // phases at 0: no LFO offset yet, but probe, scan speed and gain set
    m.posApplied = m.noteP.packetPos;
    m.momApplied = m.noteP.momentum;
    m.widthApplied = std::max(m.noteP.packetWidth, 0.05);
    std::copy(m.v0.begin(), m.v0.end(), m.v.begin());
    m.initPacket();
    real mean = 0.0, spread = 0.0;
    m.moments(mean, spread);  // physical gauge, eShift = 0
    m.eMean = mean;
    m.eShift = mean;
    m.eSpread = spread;
    m.eClassical = classicalOmega(m.noteP, m.v0.data(), m.n, m.dx, mean);
    m.initScanRegion();
    m.eRefLatched = m.eRefExternal > 0.0;
    m.eRefUsed = m.eRefLatched ? m.eRefExternal : m.eClassical;
    m.driveLatched = false;
    m.driving = false;
    m.kickOn = false;
    m.driveA = 0.0;
    m.driveOmega = 0.0;
    if (m.drivePairValid(m.driveExtFrom, m.driveExtTo, m.driveExtDipole)) m.latchDrive();  // omega: updatePitch
    m.updatePitch();
    m.potentialDirty = true;
    m.coefDt = -1.0;
    m.leaked = false;  // the state is normalised to 1; ensureCoefficients() below latches a leak
    m.controlCounter = 0;
    m.hopCounter = 0;
    m.scanPhase = 0.0;
    std::fill(m.tabCurR.begin(), m.tabCurR.end(), 0.0);
    std::fill(m.tabCurI.begin(), m.tabCurI.end(), 0.0);
    m.ensureCoefficients();
    m.buildTable(m.tabCurR, m.tabCurI);
    m.dcxL = m.dcyL = m.dcxR = m.dcyR = 0.0;
    m.env = 0.0;
    m.stage = Impl::Stage::Attack;
    // Follow packet starts on the packet, with no glide
    m.following = m.p.probeFollow != 0 && m.p.mapping == Mapping::Probe && m.p.output != Output::Position;
    m.follow1 = m.follow2 = m.following ? m.meanPosition() : 0.0;
    m.followMeasure = false;  // the first control tick measures the state directly
    m.followSum = 0.0;
    m.followCount = 0;
    if (m.following) m.probeEff += m.follow2;
    m.rampWas = false;
    m.winRead = 0;
    m.fadeOn = false;
    m.runProbeIndex();
}

void Engine::noteOff() {
    Impl& m = *impl_;
    if (m.stage != Impl::Stage::Idle) m.stage = Impl::Stage::Release;
}

void Engine::setPitch(real freqHz) {
    Impl& m = *impl_;
    m.freq = std::max(freqHz, 1.0);
    if (m.stage != Impl::Stage::Idle) m.updatePitch();
}

void Engine::process(float* left, float* right, int numSamples) { impl_->process(left, right, numSamples); }

void Engine::snapshot(Snapshot& out) const {
    const Impl& m = *impl_;
    if (m.stage == Impl::Stage::Idle && m.previewOn) {
        previewSnapshot(out);
        return;
    }
    m.fromLane();
    out.n = m.n;
    out.xMin = m.xMin;
    out.xMax = m.xMax;
    const real c = std::cos(-m.eShift * m.t), s = std::sin(-m.eShift * m.t);
    for (int j = 0; j < m.n; ++j) {
        out.re[j] = static_cast<float>(m.QR[j] * c - m.QI[j] * s);
        out.im[j] = static_cast<float>(m.QR[j] * s + m.QI[j] * c);
        out.prob[j] = static_cast<float>(m.QR[j] * m.QR[j] + m.QI[j] * m.QI[j]);
        out.v[j] = static_cast<float>(m.v[j]);
    }
    out.vDisplayMax = std::max({3.0 * m.eMean, 1.2 * m.p.depth, 1.0});
    out.time = m.t;
    out.norm = m.normNow();
    out.energy = energy();
    out.probeX = m.earsOn ? m.earX[0] : m.probeEff;
    out.scanLo = m.xMin + m.scanLo * m.dx;
    out.scanHi = m.xMin + m.scanHi * m.dx;
    out.substeps = m.substeps;
    out.eRef = m.eRefUsed;
    out.active = m.stage != Impl::Stage::Idle;
    out.envelope = out.active ? m.env : 0.0;
    out.serial = ++m.serial;
    out.probeX2 = m.earsOn ? m.earX[1] : out.probeX;
    out.probeWidth = m.winOn ? m.widthEff : 0.0;
    out.meanX = m.meanPosition();
    out.driveGap = m.driving ? std::abs(m.driveTo - m.driveFrom) : 0.0;
    out.driveAmp = m.driving ? m.driveA : 0.0;
    out.driveField = m.driving ? m.driveA * std::sin(m.drivePhase0 + m.driveOmega * (m.t - m.driveT0)) : 0.0;
    out.preview = false;
}

void Engine::previewSnapshot(Snapshot& out) const {
    const Impl& m = *impl_;
    m.computePreview();
    out.n = m.n;
    out.xMin = m.pvXMin;
    out.xMax = m.pvXMax;
    std::copy(m.pvRe.begin(), m.pvRe.end(), out.re.begin());
    std::copy(m.pvIm.begin(), m.pvIm.end(), out.im.begin());
    std::copy(m.pvProb.begin(), m.pvProb.end(), out.prob.begin());
    std::copy(m.pvV.begin(), m.pvV.end(), out.v.begin());
    out.vDisplayMax = m.pvDisplayMax;
    out.time = 0.0;
    out.norm = m.pvNorm;
    out.energy = m.pvEnergy;
    out.probeX = m.pvProbeX;
    out.scanLo = m.pvScanLo;
    out.scanHi = m.pvScanHi;
    out.substeps = 1;
    out.eRef = m.eRefExternal > 0.0 ? m.eRefExternal : m.pvClassical;
    out.active = false;
    out.serial = ++m.serial;
    out.probeX2 = m.pvProbeX2;
    out.probeWidth = m.pvWidth;
    out.meanX = m.pvMeanX;
    out.envelope = 0.0;
    out.driveGap = 0.0;
    out.driveField = 0.0;
    out.driveAmp = 0.0;
    out.preview = true;
}

bool Engine::previewWanted() const { return impl_->previewOn; }

real Engine::norm() const { return impl_->normNow(); }

real Engine::energy() const {
    real mean = 0.0, spread = 0.0;
    impl_->moments(mean, spread);
    return mean + impl_->eShift;
}

int Engine::substeps() const { return impl_->substeps; }
std::uint64_t Engine::coefficientRebuilds() const { return impl_->coefRebuilds; }
real Engine::dt() const { return impl_->dt; }
real Engine::simTime() const { return impl_->t; }
int Engine::gridSize() const { return impl_->n; }
const real* Engine::x() const { return impl_->x.data(); }
bool Engine::active() const { return impl_->stage != Impl::Stage::Idle; }

const cplx* Engine::psi() const {
    // assembled on demand into a thread-local buffer (test hook; not for the audio path)
    static thread_local std::vector<cplx> buf;
    impl_->fromLane();
    buf.resize(impl_->n);
    for (int j = 0; j < impl_->n; ++j) buf[j] = cplx(impl_->QR[j], impl_->QI[j]);
    return buf.data();
}

void Engine::stepOnce() {
    impl_->ensureCoefficients();
    impl_->step();
}

void Engine::setMaxSubsteps(int cap) {
    Impl& m = *impl_;
    const int c = std::clamp(cap, 1, kMaxSubsteps);
    if (c == m.maxSubsteps) return;
    m.maxSubsteps = c;
    if (m.stage != Impl::Stage::Idle) m.updatePitch();  // the next step rebuilds the coefficients for the new dt
}

void Engine::attachLane(const Lane& lane) {
    Impl& m = *impl_;
    m.fromLane();  // a previous lane's state back in QR/QI
    m.lane = lane;
    m.laneCopy = false;
    m.laneCoef = false;
}

bool Engine::laneReady() const { return impl_->run.probe && impl_->lane.stride > 0; }
void Engine::lanePrepare() { impl_->lanePrepare(); }
void Engine::laneStepped() { impl_->t += impl_->dt; }

void Engine::laneCheckPrepare() {
    Impl& m = *impl_;
    m.fromLane();  // QR/QI current, and the lane holds the same values
    m.lanePrepare();
}

real Engine::laneChecked() {
    Impl& m = *impl_;
    // The lane holds the kernel's result, QR/QI the step's input.
    m.inLane = false;
    m.laneCopy = false;
    m.step();  // the scalar step from the same input; advances t
    const int st = m.lane.stride;
    real peak = 0.0, err = 0.0;
    for (int j = 0; j < m.n; ++j) {
        peak = std::max(peak, std::hypot(m.QR[j], m.QI[j]));
        err = std::max(err, std::hypot(m.lane.qr[j * st] - m.QR[j], m.lane.qi[j * st] - m.QI[j]));
        m.lane.qr[j * st] = m.QR[j];
        m.lane.qi[j * st] = m.QI[j];
    }
    m.inLane = true;  // as after a lane step: the read-out and the renormalise use the lane
    return peak > 0.0 ? err / peak : err;
}

int Engine::substepNeed() const {
    const Impl& m = *impl_;
    return m.stage == Impl::Stage::Idle || m.p.mapping != Mapping::Probe ? 0 : m.substepsWanted;
}

bool Engine::beginBlock() { return impl_->beginBlock(); }
int Engine::preSample() { return impl_->preSample(); }
bool Engine::postSample(float& left, float& right) { return impl_->postSample(left, right); }
void Engine::endBlock() { impl_->endBlock(); }

void Engine::stepTogether(Engine* const* voices, int count) {
    Impl* v[64];
    count = std::clamp(count, 0, 64);
    for (int i = 0; i < count; ++i) {
        v[i] = voices[i]->impl_;
        v[i]->ownState();  // the state in QR/QI, if the voice was last stepped in a lane
        if (v[i]->coefDt != v[i]->dt) v[i]->rebuildCoefficients();  // as step() does
    }
    // Even groups of at most kFuseGroup (8 voices: 4 + 4, 7: 3 + 4, 5: 2 + 3), each
    // group in the leak-free kernel unless one of its voices absorbs.
    const int groups = (count + Impl::kFuseGroup - 1) / Impl::kFuseGroup;
    for (int k = 0, g = 0; g < groups; ++g) {
        const int size = (count - k) / (groups - g);
        bool leak = false;
        for (int i = k; i < k + size; ++i) leak = leak || v[i]->absorbing;
        if (leak) Impl::stepGroupOf<true>(v + k, size);
        else Impl::stepGroupOf<false>(v + k, size);
        k += size;
    }
}

// ---------------------------------------------------------------- analysis

Analysis Engine::analyse(const Params& p, int gridPoints) {
    Analysis out;
    const int n = std::clamp(gridPoints, 16, kMaxGrid);
    const real length = gridExtent(p);
    const real dx = length / n;
    std::vector<real> xs(n), v(n), diag(n), off(n - 1);
    std::vector<cplx> psi(n);
    real nrm = 0.0;
    for (int j = 0; j < n; ++j) {
        xs[j] = (j - n / 2) * dx;
        v[j] = potentialAt(p, xs[j], p.depth, p.width, 1.0);
    }
    real x0 = 0.0, sigma = 1.0;
    packetPlacement(p, xs[0], xs[n - 1], dx, x0, sigma);
    for (int j = 0; j < n; ++j) {
        const real d = xs[j] - x0;
        psi[j] = std::exp(-d * d / (4.0 * sigma * sigma)) *
                 cplx(std::cos(p.momentum * xs[j]), std::sin(p.momentum * xs[j]));
        nrm += std::norm(psi[j]);
    }
    for (auto& z : psi) z /= std::sqrt(nrm);  // unit vector
    const real inv = 1.0 / (p.mass * dx * dx);
    for (int j = 0; j < n; ++j) diag[j] = inv + v[j];
    for (int j = 0; j < n - 1; ++j) off[j] = -0.5 * inv;

    // moments
    real m1 = 0.0, m2 = 0.0;
    for (int j = 0; j < n; ++j) {
        cplx h = diag[j] * psi[j];
        if (j > 0) h += off[j - 1] * psi[j - 1];
        if (j < n - 1) h += off[j] * psi[j + 1];
        m1 += std::real(std::conj(psi[j]) * h);
        m2 += std::norm(h);
    }
    out.eMean = m1;
    out.eSpread = std::sqrt(std::max(m2 - m1 * m1, 0.0));
    out.eClassical = classicalOmega(p, v.data(), n, dx, m1);

    // eigenvalues
    std::vector<real> lam = diag, e(n, 0.0);
    for (int j = 0; j < n - 1; ++j) e[j] = off[j];
    tqli(lam, e);
    std::sort(lam.begin(), lam.end());

    // levels within 6 sigma of the mean, at most 256 nearest
    std::vector<int> sel;
    for (int k = 0; k < n; ++k)
        if (std::abs(lam[k] - m1) <= 6.0 * out.eSpread + 1e-12) sel.push_back(k);
    if (sel.size() > 256) {
        std::sort(sel.begin(), sel.end(), [&](int a, int b) { return std::abs(lam[a] - m1) < std::abs(lam[b] - m1); });
        sel.resize(256);
        std::sort(sel.begin(), sel.end());
    }

    // populations by inverse iteration (with Gram-Schmidt inside near-degenerate groups)
    std::vector<real> pop(sel.size(), 0.0);
    std::vector<std::vector<real>> group;  // vectors of the current near-degenerate group
    std::vector<real> rhs(n), bb(n), cc(n), c2(n), aa(n), dshift(n);
    real prevLam = -1e300;
    for (size_t s = 0; s < sel.size(); ++s) {
        const real l = lam[sel[s]];
        if (std::abs(l - prevLam) > 1e-7 * (1.0 + std::abs(l))) group.clear();
        prevLam = l;
        const real mu = l + 1e-10 * (1.0 + std::abs(l));
        for (int j = 0; j < n; ++j) dshift[j] = diag[j] - mu;
        std::vector<real> y(n);
        for (int j = 0; j < n; ++j) y[j] = 1.0 + 0.5 * std::sin(0.37 * j + 1.3 * s);
        for (int it = 0; it < 3; ++it) {
            rhs = y;
            tridiagSolvePivot(dshift, off, rhs, bb, cc, c2, aa);
            for (const auto& g : group) {
                real dot = 0.0;
                for (int j = 0; j < n; ++j) dot += g[j] * rhs[j];
                for (int j = 0; j < n; ++j) rhs[j] -= dot * g[j];
            }
            real nn = 0.0;
            for (real z : rhs) nn += z * z;
            nn = std::sqrt(nn);
            for (int j = 0; j < n; ++j) y[j] = rhs[j] / nn;
        }
        group.push_back(y);
        cplx c = 0.0;
        for (int j = 0; j < n; ++j) c += y[j] * psi[j];
        pop[s] = std::norm(c);
    }

    // clusters of near-degenerate levels, then population-weighted spacing
    std::vector<real> ce, cp;
    if (!sel.empty()) {
        std::vector<real> gaps;
        for (size_t s = 1; s < sel.size(); ++s) gaps.push_back(lam[sel[s]] - lam[sel[s - 1]]);
        real med = 0.0;
        if (!gaps.empty()) {
            std::vector<real> g2 = gaps;
            std::nth_element(g2.begin(), g2.begin() + g2.size() / 2, g2.end());
            med = g2[g2.size() / 2];
            if (g2.size() % 2 == 0) {
                const real hi = med;
                const real lo = *std::max_element(g2.begin(), g2.begin() + g2.size() / 2);
                med = 0.5 * (lo + hi);
            }
        }
        // A barrier lattice's levels come in bands of N + 1 (one per well) whose inner gaps
        // are far below the median: each band merges into one cluster, so eRef is the
        // spacing between bands. The threshold is 0.35 x the typical band gap (the median of
        // the largest gapCount / (N + 1) gaps); above the barrier tops the gaps differ by
        // less than that, so nothing merges there.
        real threshold = 0.2 * med;
        const int wells = barrierCount(p) + 1;
        if (p.potential == Potential::BarrierBox && wells >= 3 && !gaps.empty()) {
            std::vector<real> g3 = gaps;
            std::sort(g3.begin(), g3.end(), [](real a, real b) { return a > b; });
            const size_t nb = std::max<size_t>(1, g3.size() / static_cast<size_t>(wells));
            const real band = nb % 2 == 1 ? g3[nb / 2] : 0.5 * (g3[nb / 2 - 1] + g3[nb / 2]);
            threshold = std::max(threshold, 0.35 * band);
        }
        real wsum = pop[0], esum = pop[0] * lam[sel[0]], esimple = lam[sel[0]];
        int count = 1;
        auto flush = [&]() {
            cp.push_back(wsum);
            ce.push_back(wsum > 0 ? esum / wsum : esimple / count);
        };
        for (size_t s = 1; s < sel.size(); ++s) {
            if (gaps[s - 1] < threshold) {
                wsum += pop[s]; esum += pop[s] * lam[sel[s]]; esimple += lam[sel[s]]; ++count;
            } else {
                flush();
                wsum = pop[s]; esum = pop[s] * lam[sel[s]]; esimple = lam[sel[s]]; count = 1;
            }
        }
        flush();
    }
    real num = 0.0, den = 0.0;
    for (size_t k = 0; k + 1 < ce.size(); ++k) { num += cp[k] * (ce[k + 1] - ce[k]); den += cp[k]; }
    out.eRef = (ce.size() >= 2 && den > 0) ? num / den : out.eClassical;

    // most populated levels
    std::vector<size_t> order(sel.size());
    for (size_t s = 0; s < sel.size(); ++s) order[s] = s;
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return pop[a] > pop[b]; });
    out.levels = static_cast<int>(std::min<size_t>(order.size(), out.energy.size()));
    for (int k = 0; k < out.levels; ++k) {
        out.energy[k] = lam[sel[order[k]]];
        out.population[k] = pop[order[k]];
    }

    // the drive's pair: the main level (the lowest of those within 2% of the largest
    // population, so a double well's doublet gives its lower level) and the level driveStep
    // away, with their dipole matrix element from inverse-iterated eigenvectors
    if (!sel.empty()) {
        const real top = *std::max_element(pop.begin(), pop.end());
        size_t s0 = 0;
        while (s0 + 1 < sel.size() && pop[s0] < 0.98 * top) ++s0;
        const int k0 = sel[s0], k1 = k0 + driveStepOf(p);
        if (k1 >= 0 && k1 < n) {
            std::vector<real> y0(n), y1(n);
            eigenvector(diag, off, lam[k0], 0.7, nullptr, y0, rhs, bb, cc, c2, aa, dshift);
            const bool close = std::abs(lam[k1] - lam[k0]) < 1e-7 * (1.0 + std::abs(lam[k0]));
            eigenvector(diag, off, lam[k1], 2.9, close ? &y0 : nullptr, y1, rhs, bb, cc, c2, aa, dshift);
            real d = 0.0;
            for (int j = 0; j < n; ++j) d += y0[j] * xs[j] * y1[j];
            out.driveFrom = lam[k0];
            out.driveTo = lam[k1];
            out.driveDipole = std::abs(d);
            out.driveValid = drivePairUsable(out.driveFrom, out.driveTo, out.driveDipole, xs[n - 1] - xs[0]);
        }
    }
    out.valid = true;
    return out;
}

}  // namespace qs
