// Formant voice: shapes the engine's output into vowels and consonants, so the
// Schrodinger particle can sing. The real-time counterpart of tools/choir_filter.cpp
// (same control fields and the same filters), header-only and real-time safe after
// construction: no allocation, locks or I/O in schedule(), clear() or process().
//
// Control frame (kVoiceFields floats):
//   F1 F2 F3 F4   formant frequencies (Hz)
//   B1 B2 B3 B4   formant bandwidths (Hz)
//   voiced        gain of the engine's sound into the formant cascade (0..1)
//   aspiration    gain of white noise into the same cascade (breathy /h/)
//   frication     gain of band-passed noise added after the cascade (s, sh, f, bursts)
//   fricF fricB   centre and bandwidth of that noise band (Hz)
//
// Frames are scheduled at absolute sample times (the voice counts the samples it has
// processed) and interpolated linearly between consecutive frames. With nothing
// scheduled ahead, the last frame holds, so a single frame is a steady vowel.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>

namespace qs {

constexpr int kVoiceFields = 13;
using VoiceFrame = std::array<float, kVoiceFields>;

// Steady vowels for live playing (Hillenbrand et al. 1995, women; F4 fixed).
inline VoiceFrame voiceVowel(int index) {
    static constexpr float f[5][3] = {
        {936, 1551, 2815},  // 0  "ah" (AA)
        {731, 2058, 2979},  // 1  "eh" (EH)
        {437, 2761, 3372},  // 2  "ee" (IY)
        {555, 1035, 2828},  // 3  "oh" (OW onset)
        {459, 1105, 2735},  // 4  "oo" (UW)
    };
    const auto& v = f[std::clamp(index, 0, 4)];
    return {v[0], v[1], v[2], 4000.0f, 90, 110, 170, 250, 1.0f, 0.0f, 0.0f, 4000.0f, 3000.0f};
}

class Voice {
public:
    static constexpr int kCapacity = 4096;  // scheduled frames held at once

    explicit Voice(double sampleRate = 48000.0) { prepare(sampleRate); setNow(voiceVowel(0)); }

    void prepare(double sampleRate) {
        T_ = 1.0 / (sampleRate > 0 ? sampleRate : 48000.0);
        dcR_ = std::exp(-2.0 * kPi * 30.0 / (1.0 / T_));
    }

    // Sample position of the next sample process() will produce.
    std::uint64_t now() const { return now_; }

    // Replace the current shape at once and drop anything scheduled.
    void setNow(const VoiceFrame& f) {
        clear();
        cur_ = f;
        prev_ = f;
        prevT_ = now_;
    }

    // Schedule a frame at an absolute sample time. Frames must arrive in
    // non-decreasing time; an earlier one clears what is pending first.
    // Returns false when the queue is full (the frame is dropped).
    bool schedule(std::uint64_t at, const VoiceFrame& f) {
        if (count_ > 0 && at < times_[(head_ + count_ - 1) % kCapacity]) clear();
        if (count_ == kCapacity) return false;
        const int slot = (head_ + count_) % kCapacity;
        times_[slot] = at;
        frames_[slot] = f;
        ++count_;
        return true;
    }

    void clear() { head_ = count_ = 0; }
    int pending() const { return count_; }

    // Shapes left/right in place (each channel through its own filters).
    void process(float* left, float* right, int n) {
        for (int i = 0; i < n; ++i, ++now_) {
            advance();
            const double noise = nextNoise();
            left[i] = static_cast<float>(sample(chan_[0], left[i], noise));
            right[i] = static_cast<float>(sample(chan_[1], right[i], noise));
        }
    }

private:
    static constexpr double kPi = 3.14159265358979323846;
    // Brings the cascade's gain (unity at DC, large at the formant peaks) back to about
    // the engine's level; measured in core/tests/tests.cpp against the dry sound.
    static constexpr double kMakeup = 0.85;
    // The consonant noise at full aspiration or frication, as gains on unit-variance noise
    // (tools/choir_filter.cpp uses the same). Set by ear in the browser, 2026-12-01: at
    // 0.25 and 0.12 every sung word's first consonant came out as a hiss.
    static constexpr double kAspirationGain = 0.125;
    static constexpr double kFricationGain = 0.06;

    struct Resonator {
        double y1 = 0, y2 = 0;
        double run(double x, double f, double bw, double T) {
            const double c = -std::exp(-2.0 * kPi * bw * T);
            const double b = 2.0 * std::exp(-kPi * bw * T) * std::cos(2.0 * kPi * f * T);
            const double y = (1.0 - b - c) * x + b * y1 + c * y2;
            y2 = y1;
            y1 = y;
            return y;
        }
    };
    struct BandPass {
        double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        double run(double x, double f, double bw, double T) {
            const double w0 = 2.0 * kPi * std::min(f, 0.45 / T) * T;
            const double q = std::max(0.3, f / std::max(bw, 1.0));
            const double alpha = std::sin(w0) / (2.0 * q);
            const double y = (alpha * x - alpha * x2 + 2.0 * std::cos(w0) * y1 - (1.0 - alpha) * y2) / (1.0 + alpha);
            x2 = x1; x1 = x; y2 = y1; y1 = y;
            return y;
        }
    };
    struct Channel {
        Resonator cascade[4];
        BandPass fric;
        double dcx = 0, dcy = 0;
    };

    // Move cur_ to the interpolated frame for sample now_.
    void advance() {
        while (count_ > 0 && times_[head_] <= now_) {
            prev_ = frames_[head_];
            prevT_ = times_[head_];
            head_ = (head_ + 1) % kCapacity;
            --count_;
        }
        if (count_ == 0) {
            cur_ = prev_;
            return;
        }
        const double span = static_cast<double>(times_[head_] - prevT_);
        const double w = span > 0 ? static_cast<double>(now_ - prevT_) / span : 1.0;
        const VoiceFrame& next = frames_[head_];
        for (int k = 0; k < kVoiceFields; ++k) cur_[k] = static_cast<float>(prev_[k] + (next[k] - prev_[k]) * w);
    }

    double sample(Channel& ch, double in, double noise) {
        const VoiceFrame& c = cur_;
        double v = c[8] * in + c[9] * kAspirationGain * noise;
        for (int r = 0; r < 4; ++r) v = ch.cascade[r].run(v, c[r], c[4 + r], T_);
        const double y = (v + c[10] * kFricationGain * ch.fric.run(noise, c[11], c[12], T_)) * kMakeup;
        ch.dcy = y - ch.dcx + dcR_ * ch.dcy;
        ch.dcx = y;
        return std::tanh(ch.dcy);
    }

    double nextNoise() {  // xorshift64*, mapped to roughly unit-variance noise
        rng_ ^= rng_ >> 12;
        rng_ ^= rng_ << 25;
        rng_ ^= rng_ >> 27;
        const std::uint64_t r = rng_ * 2685821657736338717ULL;
        return (static_cast<double>(r >> 11) * (1.0 / 9007199254740992.0) - 0.5) * 3.46;
    }

    double T_ = 1.0 / 48000.0, dcR_ = 0.996;
    std::uint64_t now_ = 0, prevT_ = 0, rng_ = 0x9E3779B97F4A7C15ULL;
    VoiceFrame cur_{}, prev_{};
    std::array<std::uint64_t, kCapacity> times_{};
    std::array<VoiceFrame, kCapacity> frames_{};
    int head_ = 0, count_ = 0;
    Channel chan_[2];
};

}  // namespace qs
