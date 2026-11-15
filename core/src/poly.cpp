// Polyphonic wrapper around qs::Engine. See qs/poly.h for the contract.
#include "qs/poly.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace qs {
namespace {
constexpr real kPi = 3.14159265358979323846;
}

PolyEngine::PolyEngine(int maxVoices, int gridPoints) : slots_(static_cast<size_t>(std::clamp(maxVoices, 1, kMaxVoices))) {
    for (auto& s : slots_) s.engine = std::make_unique<Engine>(gridPoints);
    prepare(sampleRate_, maxBlock_);
}

PolyEngine::~PolyEngine() = default;

void PolyEngine::prepare(double sampleRate, int maxBlockSize) {
    sampleRate_ = sampleRate > 0 ? sampleRate : 48000.0;
    maxBlock_ = std::max(maxBlockSize, 1);
    for (auto& s : slots_) s.engine->prepare(sampleRate_, maxBlock_);
    const int fade = std::max(1, static_cast<int>(std::lround(kStealSeconds * sampleRate_)));
    ramp_.assign(static_cast<size_t>(fade), 0.0f);
    for (int j = 0; j < fade; ++j)  // raised cosine from just below 1 down to exactly 0
        ramp_[static_cast<size_t>(j)] = static_cast<float>(0.5 * (1.0 + std::cos(kPi * (j + 1) / fade)));
    for (auto& s : slots_) s.fadePos = std::min(s.fadePos, fade - 1);
    vl_.assign(static_cast<size_t>(maxBlock_), 0.0f);
    vr_.assign(static_cast<size_t>(maxBlock_), 0.0f);
    mixL_.assign(static_cast<size_t>(maxBlock_), 0.0);
    mixR_.assign(static_cast<size_t>(maxBlock_), 0.0);
    rawL_.assign(static_cast<size_t>(maxBlock_), 0.0);
    rawR_.assign(static_cast<size_t>(maxBlock_), 0.0);
    slotL_.assign(slots_.size() * static_cast<size_t>(maxBlock_), 0.0f);
    slotR_.assign(slots_.size() * static_cast<size_t>(maxBlock_), 0.0f);
}

void PolyEngine::setParams(const Params& p) {
    for (auto& s : slots_) s.engine->setParams(p);
}

void PolyEngine::setReferenceEnergy(real eRef) {
    for (auto& s : slots_) s.engine->setReferenceEnergy(eRef);
}

void PolyEngine::setDrive(real eFrom, real eTo, real dipole) {
    for (auto& s : slots_) s.engine->setDrive(eFrom, eTo, dipole);
}

bool PolyEngine::sounding(const Slot& s) const { return s.state != Slot::State::Free && s.engine->active(); }

void PolyEngine::setPolyphony(int voices) {
    const int v = std::clamp(voices, 1, maxVoices());
    if (v == polyphony_) return;
    const bool crossing = (v == 1) != (polyphony_ == 1);
    for (int i = 0; i < maxVoices(); ++i) {
        Slot& s = slots_[static_cast<size_t>(i)];
        if (crossing || i >= v) {
            s.pending.active = false;  // a note waiting on a voice that goes away is dropped
            s.key = -1;
            s.held = false;
            s.offCountdown = 0;
            if (sounding(s)) startFade(s);
            else if (s.state != Slot::State::Fading) s.state = Slot::State::Free;
        }
    }
    polyphony_ = v;
    shareSteps();
}

void PolyEngine::startFade(Slot& s) {
    if (s.state != Slot::State::Fading) {
        s.state = Slot::State::Fading;
        s.fadePos = 0;
    }
    s.key = -1;
    s.held = false;
    s.offCountdown = 0;
}

void PolyEngine::startNow(Slot& s, int key, real freqHz, float velocity, std::uint64_t order) {
    s.engine->noteOn(freqHz, velocity);
    s.state = Slot::State::On;
    s.key = key;
    s.held = true;
    s.startOrder = order;
    s.offCountdown = 0;
    s.raw = polyphony_ == 1;
    lastStarted_ = static_cast<int>(&s - slots_.data());
}

void PolyEngine::finishFade(Slot& s, bool deferOrder) {
    s.fadePos = 0;
    Pending& p = s.pending;
    if (!p.active) {
        s.state = Slot::State::Free;
        s.key = -1;
        s.held = false;
        return;
    }
    p.active = false;
    startNow(s, p.key, p.freq, p.velocity, p.order);
    if (p.released) {
        s.held = false;
        if (deferOrder) s.orderDue = true;
        else s.releaseOrder = ++order_;
        s.offCountdown = std::max(1, p.heldFor);
    }
}

void PolyEngine::noteOn(int key, real freqHz, float velocity) {
    const std::uint64_t order = ++order_;
    auto queue = [&](Slot& s) {
        Pending& p = s.pending;
        p.active = true;
        p.key = key;
        p.freq = freqHz;
        p.velocity = velocity;
        p.released = false;
        p.age = 0;
        p.heldFor = 0;
        p.order = order;
        startFade(s);
        s.key = key;  // the slot now belongs to the new key: a late noteOff of the old one is a no-op
        s.held = true;
    };

    if (polyphony_ == 1) {
        Slot& s = slots_[0];
        if (s.state == Slot::State::Fading) queue(s);  // only after a mode switch
        else startNow(s, key, freqHz, velocity, order);
        shareSteps();
        return;
    }

    const int n = polyphony_;
    // 1. the same key, still sounding or waiting: retrigger that voice
    for (int i = 0; i < n; ++i) {
        Slot& s = slots_[static_cast<size_t>(i)];
        if (s.key != key) continue;
        if (s.state == Slot::State::Fading || sounding(s)) {
            queue(s);
            shareSteps();
            return;
        }
    }
    // 2. a free voice
    for (int i = 0; i < n; ++i) {
        Slot& s = slots_[static_cast<size_t>(i)];
        if (s.state == Slot::State::Free || (s.state == Slot::State::On && !s.engine->active())) {
            startNow(s, key, freqHz, velocity, order);
            shareSteps();
            return;
        }
    }
    // 3. a voice already fading with nothing to start next, 4. the voice releasing
    // longest, 5. the oldest held voice
    Slot* releasing = nullptr;
    Slot* oldest = nullptr;
    Slot* fadingFree = nullptr;
    Slot* fadingOldest = nullptr;
    for (int i = 0; i < n; ++i) {
        Slot& s = slots_[static_cast<size_t>(i)];
        if (s.state == Slot::State::On) {
            if (!s.held) {
                if (!releasing || s.releaseOrder < releasing->releaseOrder) releasing = &s;
            } else if (!oldest || s.startOrder < oldest->startOrder) {
                oldest = &s;
            }
        } else if (s.state == Slot::State::Fading) {
            if (!s.pending.active) {
                if (!fadingFree) fadingFree = &s;
            } else if (!fadingOldest || s.pending.order < fadingOldest->pending.order) {
                fadingOldest = &s;
            }
        }
    }
    // A voice fading with nothing to start next (after a polyphony switch) is free within
    // kStealSeconds, no later than a steal would start the note, so it goes before any steal.
    // queue() leaves its ramp running. When every voice is fading with a note waiting (more
    // than `polyphony` notes inside one fade), the oldest waiting note is replaced.
    Slot* target = fadingFree ? fadingFree : releasing ? releasing : oldest ? oldest : fadingOldest;
    if (target) queue(*target);
    shareSteps();
}

void PolyEngine::noteOff(int key) {
    if (polyphony_ == 1) {
        Slot& s = slots_[0];
        if (s.state == Slot::State::Fading) {
            if (s.pending.active && !s.pending.released) {
                s.pending.released = true;
                s.pending.heldFor = s.pending.age;
            }
            s.held = false;
            return;
        }
        s.engine->noteOff();
        s.held = false;
        s.releaseOrder = ++order_;
        return;
    }
    for (auto& s : slots_) {
        if (s.key != key || !s.held) continue;
        if (s.state == Slot::State::Fading) {
            if (s.pending.active && !s.pending.released) {
                s.pending.released = true;
                s.pending.heldFor = s.pending.age;
            }
        } else if (s.state == Slot::State::On) {
            s.engine->noteOff();
            s.offCountdown = 0;
            s.releaseOrder = ++order_;
        }
        s.held = false;
    }
}

void PolyEngine::setPitch(real freqHz) {
    if (polyphony_ != 1) return;
    Slot& s = slots_[0];
    if (s.state == Slot::State::Fading && s.pending.active) s.pending.freq = freqHz;
    else s.engine->setPitch(freqHz);
}

void PolyEngine::allNotesOff() {
    if (polyphony_ == 1) {
        noteOff(slots_[0].key);
        return;
    }
    for (auto& s : slots_)
        if (s.held) noteOff(s.key);
}

int PolyEngine::stepCost(const int* steps, int count) {
    int cost = 0;
    for (int pass = 1; pass <= kMaxSubsteps; ++pass) {
        int g = 0;
        for (int i = 0; i < count; ++i) g += steps[i] >= pass ? 1 : 0;
        if (g > 0) cost += std::max(g, 2);
    }
    return cost;
}

// Runs only between calls and between chunks of process(), never inside one: the fused
// and per-voice paths reach the voices' samples in different orders, so a cap changed
// mid-chunk would reach them at different samples.
void PolyEngine::shareSteps() {
    if (polyphony_ == 1) {  // a plain Engine, uncapped; voices fading out of poly mode keep their caps
        slots_[0].engine->setMaxSubsteps(kMaxSubsteps);
        return;
    }
    const int voices = maxVoices();
    int need[kMaxVoices], cap[kMaxVoices], idx[kMaxVoices];
    bool fading[kMaxVoices];
    int count = 0;
    for (int i = 0; i < voices; ++i) {
        const Slot& s = slots_[static_cast<size_t>(i)];
        const int want = sounding(s) ? s.engine->substepNeed() : 0;
        if (want <= 0) {  // silent, or Scan: no cap
            s.engine->setMaxSubsteps(kMaxSubsteps);
            continue;
        }
        idx[count] = i;
        need[count] = want;
        cap[count] = kMaxSubsteps;
        fading[count] = s.state == Slot::State::Fading;
        ++count;
    }
    // Take one step at a time until the passes fit: first from caps above a voice's need
    // (no audible change), then from voices fading out, then from the voice with the most
    // steps (the larger need, then the later slot, on a tie): the highest notes give way.
    while (stepCost(cap, count) > kPolyStepBudget) {
        int pick = -1;
        auto rank = [&](int c) { return std::array<int, 5>{cap[c] > need[c], fading[c], cap[c], need[c], c}; };
        for (int c = 0; c < count; ++c)
            if (cap[c] > 1 && (pick < 0 || rank(c) > rank(pick))) pick = c;
        if (pick < 0) break;  // every voice at 1 step (count <= kMaxVoices <= kPolyStepBudget: not reached)
        --cap[pick];
    }
    for (int c = 0; c < count; ++c) slots_[static_cast<size_t>(idx[c])].engine->setMaxSubsteps(cap[c]);
}

void PolyEngine::renderSlot(Slot& s, float* l, float* r, int n) {
    int k = 0;
    const int fade = static_cast<int>(ramp_.size());
    while (k < n) {
        if (s.state == Slot::State::Free) {
            std::fill(l + k, l + n, 0.0f);
            std::fill(r + k, r + n, 0.0f);
            return;
        }
        if (s.state == Slot::State::Fading) {
            const int m = std::min(n - k, fade - s.fadePos);
            s.engine->process(l + k, r + k, m);
            for (int j = 0; j < m; ++j) {
                const float g = ramp_[static_cast<size_t>(s.fadePos++)];
                l[k + j] *= g;
                r[k + j] *= g;
            }
            if (s.pending.active) s.pending.age += m;
            k += m;
            if (s.fadePos >= fade) {
                finishFade(s);
                restartAt_ = k;
            }
            continue;
        }
        int m = n - k;
        if (s.offCountdown > 0) m = std::min(m, s.offCountdown);
        s.engine->process(l + k, r + k, m);
        k += m;
        if (s.offCountdown > 0) {
            s.offCountdown -= m;
            if (s.offCountdown == 0) s.engine->noteOff();
        }
        if (!s.engine->active()) {  // release finished (or the engine's NaN guard ended it)
            s.state = Slot::State::Free;
            s.key = -1;
            s.held = false;
        }
    }
}

void PolyEngine::renderMix(float* left, float* right, int n) {
    std::fill(mixL_.begin(), mixL_.begin() + n, 0.0);
    std::fill(mixR_.begin(), mixR_.begin() + n, 0.0);
    std::fill(rawL_.begin(), rawL_.begin() + n, 0.0);
    std::fill(rawR_.begin(), rawR_.begin() + n, 0.0);
    for (auto& s : slots_) {
        if (s.state == Slot::State::Free) continue;
        const bool rawBefore = s.raw;
        restartAt_ = n;
        renderSlot(s, vl_.data(), vr_.data(), n);
        // A note that started inside this call (at the end of a fade) takes the mix of
        // the mode it started in from that sample on.
        for (int k = 0; k < n; ++k) {
            const bool raw = k < restartAt_ ? rawBefore : s.raw;
            (raw ? rawL_ : mixL_)[static_cast<size_t>(k)] += vl_[static_cast<size_t>(k)];
            (raw ? rawR_ : mixR_)[static_cast<size_t>(k)] += vr_[static_cast<size_t>(k)];
        }
    }
    // Poly voices through the curve (also the ones fading out after a switch to mono:
    // their raw sum can be far above 1); mono voices as the Engine made them.
    for (int k = 0; k < n; ++k) {
        left[k] = static_cast<float>(std::tanh(kMixDrive * mixL_[static_cast<size_t>(k)]) + rawL_[static_cast<size_t>(k)]);
        right[k] = static_cast<float>(std::tanh(kMixDrive * mixR_[static_cast<size_t>(k)]) + rawR_[static_cast<size_t>(k)]);
    }
}

// renderMix with every voice advanced sample by sample and the solver steps of all the
// voices fused (Engine::stepTogether). Each voice keeps the segments renderMix gives it:
// renderSlot calls Engine::process once per stretch between its own events (the end of
// a fade, a deferred noteOff, the end of the chunk), and a segment here is exactly such
// a call, split by Engine::beginBlock .. endBlock. The slot logic between segments is
// renderSlot's, and the two effects shared between slots (order_ and lastStarted_) are
// applied after the chunk in slot order, as renderMix's slot-by-slot loop leaves them.
void PolyEngine::renderMixFused(float* left, float* right, int n) {
    const int voices = maxVoices();
    const int fade = static_cast<int>(ramp_.size());
    int segStart[kMaxVoices], segEnd[kMaxVoices], restart[kMaxVoices], steps[kMaxVoices];
    // begun: Engine::beginBlock returned true; running: and the note has not ended since
    bool open[kMaxVoices], begun[kMaxVoices], running[kMaxVoices], rawBefore[kMaxVoices], started[kMaxVoices];
    float* L[kMaxVoices];
    float* R[kMaxVoices];

    // One pass of renderSlot's loop from sample k: what the next Engine::process covers.
    auto openSegment = [&](int i, int k) {
        Slot& s = slots_[static_cast<size_t>(i)];
        if (k >= n) { open[i] = false; return; }
        if (s.state == Slot::State::Free) {
            std::fill(L[i] + k, L[i] + n, 0.0f);
            std::fill(R[i] + k, R[i] + n, 0.0f);
            open[i] = false;
            return;
        }
        int m = n - k;
        if (s.state == Slot::State::Fading) m = std::min(m, fade - s.fadePos);
        else if (s.offCountdown > 0) m = std::min(m, s.offCountdown);
        segStart[i] = k;
        segEnd[i] = k + m;
        begun[i] = running[i] = s.engine->beginBlock();
        if (!begun[i]) {  // Engine::process on an idle engine: silence
            std::fill(L[i] + k, L[i] + k + m, 0.0f);
            std::fill(R[i] + k, R[i] + k + m, 0.0f);
        }
        open[i] = true;
    };
    // The rest of that pass, after the Engine::process call.
    auto closeSegment = [&](int i) {
        Slot& s = slots_[static_cast<size_t>(i)];
        const int k = segStart[i], m = segEnd[i] - segStart[i];
        if (begun[i]) s.engine->endBlock();  // also after the note ended inside the segment
        if (s.state == Slot::State::Fading) {
            for (int j = 0; j < m; ++j) {
                const float g = ramp_[static_cast<size_t>(s.fadePos++)];
                L[i][k + j] *= g;
                R[i][k + j] *= g;
            }
            if (s.pending.active) s.pending.age += m;
            if (s.fadePos >= fade) {
                const bool wasPending = s.pending.active;
                finishFade(s, true);
                started[i] = wasPending;
                restart[i] = k + m;
            }
        } else {
            if (s.offCountdown > 0) {
                s.offCountdown -= m;
                if (s.offCountdown == 0) s.engine->noteOff();
            }
            if (!s.engine->active()) {
                s.state = Slot::State::Free;
                s.key = -1;
                s.held = false;
            }
        }
        openSegment(i, k + m);
    };

    for (int i = 0; i < voices; ++i) {
        Slot& s = slots_[static_cast<size_t>(i)];
        L[i] = slotL_.data() + static_cast<size_t>(i) * static_cast<size_t>(maxBlock_);
        R[i] = slotR_.data() + static_cast<size_t>(i) * static_cast<size_t>(maxBlock_);
        started[i] = false;
        restart[i] = n;
        rawBefore[i] = s.raw;
        open[i] = false;
        if (s.state != Slot::State::Free) openSegment(i, 0);  // renderMix skips free slots
    }
    bool live[kMaxVoices];
    for (int i = 0; i < voices; ++i) live[i] = open[i];

    Engine* group[kMaxVoices];
    int k = 0;
    while (true) {
        int until = n;
        bool any = false;
        for (int i = 0; i < voices; ++i)
            if (open[i]) { until = std::min(until, segEnd[i]); any = true; }
        if (!any) break;
        for (; k < until; ++k) {
            int most = 0;
            for (int i = 0; i < voices; ++i) {
                steps[i] = 0;
                if (!open[i] || !running[i]) continue;
                steps[i] = slots_[static_cast<size_t>(i)].engine->preSample();
                most = std::max(most, steps[i]);
            }
            for (int pass = 0; pass < most; ++pass) {
                int count = 0;
                for (int i = 0; i < voices; ++i)
                    if (steps[i] > pass) group[count++] = slots_[static_cast<size_t>(i)].engine.get();
                Engine::stepTogether(group, count);
            }
            for (int i = 0; i < voices; ++i) {
                if (!open[i] || !running[i]) continue;
                if (!slots_[static_cast<size_t>(i)].engine->postSample(L[i][k], R[i][k])) {
                    running[i] = false;  // the note ended: the rest of the segment is silent
                    std::fill(L[i] + k + 1, L[i] + segEnd[i], 0.0f);
                    std::fill(R[i] + k + 1, R[i] + segEnd[i], 0.0f);
                }
            }
        }
        for (int i = 0; i < voices; ++i)
            if (open[i] && segEnd[i] == until) closeSegment(i);
    }

    for (int i = 0; i < voices; ++i) {
        Slot& s = slots_[static_cast<size_t>(i)];
        if (s.orderDue) {
            s.orderDue = false;
            s.releaseOrder = ++order_;
        }
        if (started[i]) lastStarted_ = i;
    }
    std::fill(mixL_.begin(), mixL_.begin() + n, 0.0);
    std::fill(mixR_.begin(), mixR_.begin() + n, 0.0);
    std::fill(rawL_.begin(), rawL_.begin() + n, 0.0);
    std::fill(rawR_.begin(), rawR_.begin() + n, 0.0);
    for (int i = 0; i < voices; ++i) {
        if (!live[i]) continue;
        const bool raw1 = slots_[static_cast<size_t>(i)].raw;
        for (int j = 0; j < n; ++j) {
            const bool raw = j < restart[i] ? rawBefore[i] : raw1;
            (raw ? rawL_ : mixL_)[static_cast<size_t>(j)] += L[i][j];
            (raw ? rawR_ : mixR_)[static_cast<size_t>(j)] += R[i][j];
        }
    }
    for (int j = 0; j < n; ++j) {
        left[j] = static_cast<float>(std::tanh(kMixDrive * mixL_[static_cast<size_t>(j)]) + rawL_[static_cast<size_t>(j)]);
        right[j] = static_cast<float>(std::tanh(kMixDrive * mixR_[static_cast<size_t>(j)]) + rawR_[static_cast<size_t>(j)]);
    }
}

void PolyEngine::process(float* left, float* right, int numSamples) {
    shareSteps();
    if (polyphony_ == 1) {
        bool plain = slots_[0].offCountdown == 0;
        for (const auto& s : slots_) plain = plain && s.state != Slot::State::Fading;
        if (plain) {  // plain Engine: bit-identical to a single voice
            Slot& s = slots_[0];
            if (s.state == Slot::State::Free) {  // never started, finished, or faded out:
                std::fill(left, left + numSamples, 0.0f);  // a faded voice's engine may still
                std::fill(right, right + numSamples, 0.0f);  // hold a note, kept silent
                return;
            }
            s.engine->process(left, right, numSamples);
            if (s.state == Slot::State::On && !s.engine->active()) {
                s.state = Slot::State::Free;
                s.held = false;
            }
            return;
        }
    }
    for (int off = 0; off < numSamples; off += maxBlock_) {
        const int n = std::min(maxBlock_, numSamples - off);
        if (off > 0) shareSteps();  // releases and fades that ended in the last chunk
        if (fused_) renderMixFused(left + off, right + off, n);
        else renderMix(left + off, right + off, n);
    }
}

void PolyEngine::snapshot(Snapshot& out) const {
    int best = -1;
    for (int pass = 0; pass < 2 && best < 0; ++pass) {
        std::uint64_t newest = 0;
        for (int i = 0; i < maxVoices(); ++i) {
            const Slot& s = slots_[static_cast<size_t>(i)];
            const bool ok = pass == 0 ? (s.state == Slot::State::On && s.engine->active()) : sounding(s);
            if (ok && (best < 0 || s.startOrder > newest)) {
                best = i;
                newest = s.startOrder;
            }
        }
    }
    // Nothing sounds: show the last voice started, as silent. Its Engine may still hold a
    // note (a voice faded out with nothing to start next is never processed again), so its
    // own snapshot() would show that state frozen even after the landscape has changed.
    const bool none = best < 0;
    if (none) best = lastStarted_;
    const Engine& e = *slots_[static_cast<size_t>(best)].engine;
    if (none && e.previewWanted()) e.previewSnapshot(out);
    else e.snapshot(out);
    if (none) out.active = false;
    out.serial = ++serial_;
}

int PolyEngine::activeVoices() const {
    int count = 0;
    for (const auto& s : slots_) count += sounding(s) ? 1 : 0;
    return count;
}

int PolyEngine::polyphony() const { return polyphony_; }
int PolyEngine::maxVoices() const { return static_cast<int>(slots_.size()); }
const Engine& PolyEngine::voice(int index) const {
    return *slots_[static_cast<size_t>(std::clamp(index, 0, maxVoices() - 1))].engine;
}
void PolyEngine::setFusedStepping(bool fused) { fused_ = fused; }
bool PolyEngine::voiceSounding(int index) const {
    return index >= 0 && index < maxVoices() && sounding(slots_[static_cast<size_t>(index)]);
}

}  // namespace qs
