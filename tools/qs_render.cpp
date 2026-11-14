// Offline renderer: plays one note through qs::Engine and writes a 16-bit stereo WAV.
//
//   qs_render <preset> <out.wav> [key=value ...]
//
// presets: harmonic | square | double | barrier
// keys: note (MIDI, default 45 = 110 Hz), hold (s, 2), tail (s, 1), mapping (probe|scan),
//       output (reim|prob|mono), lfo and lfo2 (depth|width|shift|tilt), lforate, lfoamount,
//       lfo2rate, lfo2amount, lfosync=<ratio> and lfo2sync=<ratio> (rate = ratio x note), depth, width,
//       packetpos, momentum, packetwidth, probepos, scanspeed, mass, gain,
//       stepat (s) + stepdepth: jump `depth` to a new value mid-note (a sudden quench)
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "qs/engine.h"

static bool preset(const std::string& name, qs::Params& p) {
    p = qs::Params{};
    if (name == "harmonic") {
        p.potential = qs::Potential::Harmonic;
        p.packetPos = 3.0; p.momentum = 0.0; p.packetWidth = 1.0 / std::sqrt(2.0); p.probePos = 3.0;
        p.output = qs::Output::Prob;
    } else if (name == "square") {
        p.potential = qs::Potential::SquareWell;
        p.depth = 30.0; p.width = 10.0; p.packetPos = -2.0; p.momentum = 1.5; p.packetWidth = 0.7; p.probePos = 1.3;
    } else if (name == "double") {
        p.potential = qs::Potential::DoubleWell;
        p.depth = 3.0; p.width = 4.0; p.packetPos = -2.6; p.momentum = 0.0; p.packetWidth = 0.45; p.probePos = -2.0;
        p.output = qs::Output::Prob;
    } else if (name == "barrier") {
        p.potential = qs::Potential::BarrierBox;
        p.depth = 2.2; p.width = 0.6; p.packetPos = -8.0; p.momentum = 2.0; p.packetWidth = 1.5; p.probePos = -5.0;
        p.mapping = qs::Mapping::Scan; p.scanSpeed = 4.0;
    } else {
        return false;
    }
    p.attack = 0.005; p.decay = 0.3; p.sustain = 0.8; p.release = 0.4; p.gain = 0.6;
    return true;
}

static void writeWav(const char* path, const std::vector<float>& l, const std::vector<float>& r, int sr) {
    FILE* f = std::fopen(path, "wb");
    if (!f) { std::perror(path); std::exit(1); }
    const uint32_t frames = static_cast<uint32_t>(l.size()), dataBytes = frames * 4;
    auto u32 = [&](uint32_t v) { std::fwrite(&v, 4, 1, f); };
    auto u16 = [&](uint16_t v) { std::fwrite(&v, 2, 1, f); };
    std::fwrite("RIFF", 1, 4, f); u32(36 + dataBytes); std::fwrite("WAVEfmt ", 1, 8, f);
    u32(16); u16(1); u16(2); u32(sr); u32(sr * 4); u16(4); u16(16);
    std::fwrite("data", 1, 4, f); u32(dataBytes);
    for (uint32_t k = 0; k < frames; ++k) {
        for (float s : {l[k], r[k]}) {
            const int16_t v = static_cast<int16_t>(std::lround(std::fmax(-1.f, std::fmin(1.f, s)) * 32767));
            std::fwrite(&v, 2, 1, f);
        }
    }
    std::fclose(f);
}

int main(int argc, char** argv) {
    if (argc < 3) {
        std::fprintf(stderr, "usage: %s <harmonic|square|double|barrier> <out.wav> [key=value ...]\n", argv[0]);
        return 2;
    }
    qs::Params p;
    if (!preset(argv[1], p)) { std::fprintf(stderr, "unknown preset %s\n", argv[1]); return 2; }
    double note = 45, hold = 2.0, tail = 1.0, stepAt = -1.0, stepDepth = 0.0;
    for (int i = 3; i < argc; ++i) {
        std::string kv = argv[i];
        const auto eq = kv.find('=');
        if (eq == std::string::npos) { std::fprintf(stderr, "bad arg %s\n", argv[i]); return 2; }
        const std::string k = kv.substr(0, eq), v = kv.substr(eq + 1);
        const double d = std::atof(v.c_str());
        if (k == "note") note = d;
        else if (k == "hold") hold = d;
        else if (k == "tail") tail = d;
        else if (k == "mapping") p.mapping = v == "scan" ? qs::Mapping::Scan : qs::Mapping::Probe;
        else if (k == "output") p.output = v == "prob" ? qs::Output::Prob : v == "mono" ? qs::Output::Mono : qs::Output::ReIm;
        else if (k == "lfo") p.lfoTarget = v == "width" ? qs::LfoTarget::Width : v == "shift" ? qs::LfoTarget::Shift : v == "tilt" ? qs::LfoTarget::Tilt : qs::LfoTarget::Depth;
        else if (k == "lfo2") p.lfo2Target = v == "width" ? qs::LfoTarget::Width : v == "shift" ? qs::LfoTarget::Shift : v == "tilt" ? qs::LfoTarget::Tilt : qs::LfoTarget::Depth;
        else if (k == "lfo2rate") p.lfo2Rate = d;
        else if (k == "lfo2amount") p.lfo2Amount = d;
        else if (k == "lfosync") { p.lfoSync = true; p.lfoRatio = d; }
        else if (k == "lfo2sync") { p.lfo2Sync = true; p.lfo2Ratio = d; }
        else if (k == "lforate") p.lfoRate = d;
        else if (k == "lfoamount") p.lfoAmount = d;
        else if (k == "depth") p.depth = d;
        else if (k == "width") p.width = d;
        else if (k == "packetpos") p.packetPos = d;
        else if (k == "momentum") p.momentum = d;
        else if (k == "packetwidth") p.packetWidth = d;
        else if (k == "probepos") p.probePos = d;
        else if (k == "scanspeed") p.scanSpeed = d;
        else if (k == "mass") p.mass = d;
        else if (k == "gain") p.gain = d;
        else if (k == "stepat") stepAt = d;
        else if (k == "stepdepth") stepDepth = d;
        else { std::fprintf(stderr, "unknown key %s\n", k.c_str()); return 2; }
    }
    const int sr = 48000;
    const auto a = qs::Engine::analyse(p);
    qs::Engine e;
    e.prepare(sr, 256);
    e.setParams(p);
    e.setReferenceEnergy(a.eRef);
    const double freq = 440.0 * std::pow(2.0, (note - 69.0) / 12.0);
    e.noteOn(freq, 1.0f);
    const size_t total = static_cast<size_t>((hold + tail) * sr), holdN = static_cast<size_t>(hold * sr);
    std::vector<float> l(total), r(total);
    const size_t stepN = stepAt >= 0 ? static_cast<size_t>(stepAt * sr) : total + 1;
    for (size_t k = 0; k < total; k += 256) {
        if (k <= holdN && holdN < k + 256) e.noteOff();
        if (stepAt >= 0 && k <= stepN && stepN < k + 256) {
            const double before = e.energy();
            p.depth = stepDepth;
            e.setParams(p);
            float a[1], b[1];
            e.process(a, b, 1);  // apply at the next control tick
            std::printf("  depth step at %.2f s: <H> %.4f -> %.4f\n", stepAt, before, e.energy());
        }
        const int m = static_cast<int>(std::min<size_t>(256, total - k));
        e.process(l.data() + k, r.data() + k, m);
    }
    float peak = 0;
    for (size_t k = 0; k < total; ++k) peak = std::fmax(peak, std::fmax(std::fabs(l[k]), std::fabs(r[k])));
    writeWav(argv[2], l, r, sr);
    std::printf("%s: %.0f Hz, eRef %.5f, eMean %.4f, substeps %d, peak %.3f -> %s\n", argv[1], freq, a.eRef, a.eMean,
                e.substeps(), peak, argv[2]);
    return 0;
}
