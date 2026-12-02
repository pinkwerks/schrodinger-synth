// Formant ("source-filter") voice: shapes a source WAV into speech-like sounds,
// driven by a control track. Used by python/choir.py to make the engine sing.
//
//   choir_filter <source.wav> <controls.f32> <out.wav>
//
// source.wav: 16-bit PCM, any channel count (the first channel is used).
// controls.f32: little-endian float32 frames of kFields values, one frame per kHop
// samples, linearly interpolated between frames:
//   F1 F2 F3 F4   formant frequencies (Hz)
//   B1 B2 B3 B4   formant bandwidths (Hz)
//   voiced        gain of the source into the formant cascade (0..1)
//   aspiration    gain of white noise into the same cascade (breathy /h/, 0..1)
//   frication     gain of band-passed noise added after the cascade (s, sh, f, bursts)
//   fricF fricB   centre and bandwidth of that noise band (Hz)
//
// The formants are a cascade of Klatt resonators (Klatt 1980):
//   y[n] = A x[n] + B y[n-1] + C y[n-2],  C = -exp(-2 pi bw T),
//   B = 2 exp(-pi bw T) cos(2 pi f T),  A = 1 - B - C  (unity gain at DC).
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <vector>

namespace {

constexpr int kFields = 13;
constexpr int kHop = 64;
constexpr double kPi = 3.14159265358979323846;

// Constant-peak band-pass (RBJ cookbook), for the frication noise: unlike the Klatt
// resonator, it passes nothing at DC, so a hiss stays a hiss.
struct BandPass {
    double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    double run(double x, double f, double bw, double T) {
        const double w0 = 2.0 * kPi * std::min(f, 0.45 / T) * T;
        const double q = std::max(0.3, f / std::max(bw, 1.0));
        const double alpha = std::sin(w0) / (2.0 * q);
        const double a0 = 1.0 + alpha;
        const double y = (alpha * x - alpha * x2 + 2.0 * std::cos(w0) * y1 - (1.0 - alpha) * y2) / a0;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        return y;
    }
};

struct Resonator {
    double y1 = 0, y2 = 0;
    double run(double x, double f, double bw, double T) {
        const double c = -std::exp(-2.0 * kPi * bw * T);
        const double b = 2.0 * std::exp(-kPi * bw * T) * std::cos(2.0 * kPi * f * T);
        const double a = 1.0 - b - c;
        const double y = a * x + b * y1 + c * y2;
        y2 = y1;
        y1 = y;
        return y;
    }
};

bool readWav(const char* path, std::vector<float>& out, int& sr) {
    FILE* f = std::fopen(path, "rb");
    if (!f) return false;
    std::vector<uint8_t> d;
    uint8_t buf[65536];
    size_t n;
    while ((n = std::fread(buf, 1, sizeof buf, f)) > 0) d.insert(d.end(), buf, buf + n);
    std::fclose(f);
    if (d.size() < 44 || std::memcmp(d.data(), "RIFF", 4) || std::memcmp(d.data() + 8, "WAVE", 4)) return false;
    int channels = 1, bits = 16;
    size_t p = 12;
    while (p + 8 <= d.size()) {
        const uint32_t len = d[p + 4] | d[p + 5] << 8 | d[p + 6] << 16 | uint32_t(d[p + 7]) << 24;
        if (!std::memcmp(d.data() + p, "fmt ", 4)) {
            channels = d[p + 10] | d[p + 11] << 8;
            sr = d[p + 12] | d[p + 13] << 8 | d[p + 14] << 16 | d[p + 15] << 24;
            bits = d[p + 22] | d[p + 23] << 8;
        } else if (!std::memcmp(d.data() + p, "data", 4)) {
            if (bits != 16) return false;
            const size_t frames = len / (2 * channels);
            out.resize(frames);
            for (size_t i = 0; i < frames; ++i) {
                const size_t o = p + 8 + i * 2 * channels;
                out[i] = static_cast<int16_t>(d[o] | d[o + 1] << 8) / 32768.0f;
            }
            return true;
        }
        p += 8 + len + (len & 1);
    }
    return false;
}

void writeWav(const char* path, const std::vector<float>& x, int sr) {
    FILE* f = std::fopen(path, "wb");
    if (!f) { std::perror(path); std::exit(1); }
    const uint32_t bytes = static_cast<uint32_t>(x.size() * 4);
    auto u32 = [&](uint32_t v) { std::fwrite(&v, 4, 1, f); };
    auto u16 = [&](uint16_t v) { std::fwrite(&v, 2, 1, f); };
    std::fwrite("RIFF", 1, 4, f); u32(36 + bytes); std::fwrite("WAVEfmt ", 1, 8, f);
    u32(16); u16(1); u16(2); u32(sr); u32(sr * 4); u16(4); u16(16);
    std::fwrite("data", 1, 4, f); u32(bytes);
    for (float s : x) {
        const int16_t v = static_cast<int16_t>(std::lround(std::fmax(-1.f, std::fmin(1.f, s)) * 32767));
        std::fwrite(&v, 2, 1, f);
        std::fwrite(&v, 2, 1, f);
    }
    std::fclose(f);
}

}  // namespace

int main(int argc, char** argv) {
    if (argc != 4) {
        std::fprintf(stderr, "usage: %s <source.wav> <controls.f32> <out.wav>\n", argv[0]);
        return 2;
    }
    std::vector<float> src;
    int sr = 48000;
    if (!readWav(argv[1], src, sr)) { std::fprintf(stderr, "cannot read %s (16-bit PCM WAV)\n", argv[1]); return 1; }
    FILE* cf = std::fopen(argv[2], "rb");
    if (!cf) { std::perror(argv[2]); return 1; }
    std::vector<float> ctl;
    float frame[kFields];
    while (std::fread(frame, sizeof(float), kFields, cf) == kFields) ctl.insert(ctl.end(), frame, frame + kFields);
    std::fclose(cf);
    const size_t frames = ctl.size() / kFields;
    if (frames < 2) { std::fprintf(stderr, "control track too short\n"); return 1; }

    const double T = 1.0 / sr;
    Resonator cascade[4];
    BandPass fric;
    std::mt19937 rng(1847);
    std::normal_distribution<double> gauss(0.0, 1.0);
    std::vector<float> out(src.size());
    double peak = 0.0, dcx = 0.0, dcy = 0.0;
    const double dcR = std::exp(-2.0 * kPi * 30.0 / sr);
    for (size_t i = 0; i < src.size(); ++i) {
        const double pos = static_cast<double>(i) / kHop;
        const size_t f0 = std::min(static_cast<size_t>(pos), frames - 2);
        const double w = std::min(1.0, pos - f0);
        double c[kFields];
        for (int k = 0; k < kFields; ++k) c[k] = ctl[f0 * kFields + k] * (1 - w) + ctl[(f0 + 1) * kFields + k] * w;
        const double noise = gauss(rng);
        double v = c[8] * src[i] + c[9] * 0.125 * noise;  // qs::Voice::kAspirationGain
        for (int r = 0; r < 4; ++r) v = cascade[r].run(v, c[r], c[4 + r], T);
        const double fr = c[10] * fric.run(noise, c[11], c[12], T) * 0.06;  // qs::Voice::kFricationGain
        double y = v + fr;
        dcy = y - dcx + dcR * dcy;  // DC blocker: the cascade passes the source's DC at unity
        dcx = y;
        out[i] = static_cast<float>(dcy);
        peak = std::max(peak, std::abs(dcy));
    }
    const double g = peak > 0 ? 0.8 / peak : 1.0;
    for (float& s : out) s = static_cast<float>(s * g);
    writeWav(argv[3], out, sr);
    std::printf("%s: %.1f s, %zu control frames, gain %.3g -> %s\n", argv[1], src.size() / double(sr), frames, g, argv[3]);
    return 0;
}
