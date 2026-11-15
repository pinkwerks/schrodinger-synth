// Render a Standard MIDI File through qs::Engine to a 16-bit stereo WAV.
//
//   qs_song <in.mid> <out.wav> <preset> [key=value ...]
//
// Monophonic with last-note priority, like the plugin: overlapping notes glide
// (legato) and a note after silence re-strikes (the packet is re-initialised).
// Presets and keys are the same as qs_render's, plus transpose=<semitones>.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "qs/engine.h"

namespace {

struct Event {
    uint64_t tick;
    int order;    // file order, to keep simultaneous events stable
    int kind;     // 0 note off, 1 note on, 2 tempo
    int note = 0;
    int vel = 0;
    uint32_t tempo = 0;  // microseconds per quarter
    int rank = 1; // order within a tick: 0 = ends a note begun earlier, 1 = default, 2 = zero-length note's off
};

struct Reader {
    const std::vector<uint8_t>& b;
    size_t p;
    uint8_t u8() { if (p >= b.size()) throw 1; return b[p++]; }
    uint32_t be(int n) { uint32_t v = 0; while (n--) v = (v << 8) | u8(); return v; }
    uint32_t varlen() { uint32_t v = 0; uint8_t c; do { c = u8(); v = (v << 7) | (c & 0x7F); } while (c & 0x80); return v; }
};

bool parseMidi(const std::vector<uint8_t>& data, int& tpq, std::vector<Event>& out) {
    Reader r{data, 0};
    try {
        if (r.be(4) != 0x4D546864) return false;  // MThd
        const uint32_t hlen = r.be(4);
        r.be(2);  // format
        const int ntrk = static_cast<int>(r.be(2));
        const uint32_t div = r.be(2);
        if (div & 0x8000) { std::fprintf(stderr, "SMPTE time division not supported\n"); return false; }
        tpq = static_cast<int>(div);
        if (tpq <= 0) { std::fprintf(stderr, "invalid MIDI time division\n"); return false; }
        r.p += hlen - 6;
        int order = 0;
        for (int t = 0; t < ntrk; ++t) {
            if (r.be(4) != 0x4D54726B) return false;  // MTrk
            const size_t end = r.p + r.be(4);
            uint64_t tick = 0;
            uint64_t lastOn[128];
            for (auto& t0 : lastOn) t0 = UINT64_MAX;
            uint8_t status = 0;
            while (r.p < end) {
                tick += r.varlen();
                uint8_t c = r.u8();
                if (c == 0xFF) {
                    const uint8_t type = r.u8();
                    const uint32_t len = r.varlen();
                    if (type == 0x51 && len == 3) out.push_back({tick, order++, 2, 0, 0, r.be(3)});
                    else r.p += len;
                    continue;
                }
                if (c == 0xF0 || c == 0xF7) { r.p += r.varlen(); continue; }
                uint8_t d1;
                if (c & 0x80) { status = c; d1 = r.u8(); } else { d1 = c; }  // running status
                const int hi = status & 0xF0;
                if (hi == 0xC0 || hi == 0xD0) continue;  // one data byte
                const uint8_t d2 = r.u8();
                if (hi == 0x90 && d2 > 0) {
                    out.push_back({tick, order++, 1, d1, d2, 0, 1});
                    lastOn[d1 & 0x7F] = tick;
                } else if (hi == 0x80 || hi == 0x90) {
                    // An off that ends a note begun on an earlier tick goes before any on at
                    // this tick, so a note re-struck as the previous one ends is not cut off;
                    // a zero-length note keeps on-then-off (web/midi.js does the same).
                    const int rank = lastOn[d1 & 0x7F] == tick ? 2 : 0;
                    out.push_back({tick, order++, 0, d1, 0, 0, rank});
                }
            }
            r.p = end;
        }
    } catch (int) {
        return false;
    }
    std::stable_sort(out.begin(), out.end(), [](const Event& a, const Event& b) {
        if (a.tick != b.tick) return a.tick < b.tick;
        if (a.rank != b.rank) return a.rank < b.rank;
        return a.order < b.order;
    });
    return true;
}

bool preset(const std::string& name, qs::Params& p) {
    p = qs::Params{};
    if (name == "harmonic") {
        p.potential = qs::Potential::Harmonic;
        p.packetPos = 3.0; p.packetWidth = 1.0 / std::sqrt(2.0); p.probePos = 3.0; p.output = qs::Output::Prob;
    } else if (name == "square") {
        p.potential = qs::Potential::SquareWell;
        p.depth = 30.0; p.width = 10.0; p.packetPos = -2.0; p.momentum = 1.5; p.packetWidth = 0.7; p.probePos = 1.3;
    } else if (name == "double") {
        p.potential = qs::Potential::DoubleWell;
        p.depth = 3.0; p.width = 4.0; p.packetPos = -2.6; p.packetWidth = 0.45; p.probePos = -2.0; p.output = qs::Output::Prob;
    } else if (name == "barrier") {
        p.potential = qs::Potential::BarrierBox;
        p.depth = 2.2; p.width = 0.6; p.packetPos = -8.0; p.momentum = 2.0; p.packetWidth = 1.5; p.probePos = -5.0;
        p.mapping = qs::Mapping::Scan; p.scanSpeed = 4.0;
    } else {
        return false;
    }
    p.attack = 0.004; p.decay = 0.25; p.sustain = 0.6; p.release = 0.12; p.gain = 0.6;
    return true;
}

void writeWav(const char* path, const std::vector<float>& l, const std::vector<float>& r, int sr) {
    FILE* f = std::fopen(path, "wb");
    if (!f) { std::perror(path); std::exit(1); }
    const uint32_t frames = static_cast<uint32_t>(l.size()), bytes = frames * 4;
    auto u32 = [&](uint32_t v) { std::fwrite(&v, 4, 1, f); };
    auto u16 = [&](uint16_t v) { std::fwrite(&v, 2, 1, f); };
    std::fwrite("RIFF", 1, 4, f); u32(36 + bytes); std::fwrite("WAVEfmt ", 1, 8, f);
    u32(16); u16(1); u16(2); u32(sr); u32(sr * 4); u16(4); u16(16);
    std::fwrite("data", 1, 4, f); u32(bytes);
    for (uint32_t k = 0; k < frames; ++k)
        for (float s : {l[k], r[k]}) {
            const int16_t v = static_cast<int16_t>(std::lround(std::fmax(-1.f, std::fmin(1.f, s)) * 32767));
            std::fwrite(&v, 2, 1, f);
        }
    std::fclose(f);
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 4) {
        std::fprintf(stderr, "usage: %s <in.mid> <out.wav> <harmonic|square|double|barrier> [key=value ...]\n", argv[0]);
        return 2;
    }
    std::ifstream in(argv[1], std::ios::binary);
    std::vector<uint8_t> data((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    int tpq = 480;
    std::vector<Event> events;
    if (data.empty() || !parseMidi(data, tpq, events)) { std::fprintf(stderr, "cannot read MIDI file %s\n", argv[1]); return 1; }

    qs::Params p;
    if (!preset(argv[3], p)) { std::fprintf(stderr, "unknown preset %s\n", argv[3]); return 2; }
    int transpose = 0;
    for (int i = 4; i < argc; ++i) {
        const std::string kv = argv[i];
        const auto eq = kv.find('=');
        if (eq == std::string::npos) { std::fprintf(stderr, "bad arg %s\n", argv[i]); return 2; }
        const std::string k = kv.substr(0, eq), v = kv.substr(eq + 1);
        const double d = std::atof(v.c_str());
        if (k == "transpose") transpose = static_cast<int>(d);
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
        else if (k == "gain") p.gain = d;
        else if (k == "release") p.release = d;
        else if (k == "mass") p.mass = d;
        else if (k == "attack") p.attack = d;
        else if (k == "decay") p.decay = d;
        else if (k == "sustain") p.sustain = d;
        else { std::fprintf(stderr, "unknown key %s\n", k.c_str()); return 2; }
    }

    // tick -> sample position through the tempo map
    const int sr = 48000;
    double usPerQ = 500000.0, seconds = 0.0;
    uint64_t lastTick = 0;
    std::vector<std::pair<size_t, Event>> timeline;
    for (const auto& e : events) {
        seconds += (e.tick - lastTick) * usPerQ / (1e6 * tpq);
        lastTick = e.tick;
        if (e.kind == 2) { usPerQ = e.tempo; continue; }
        timeline.push_back({static_cast<size_t>(seconds * sr), e});
    }
    const size_t total = static_cast<size_t>((seconds + 1.5) * sr);

    const auto a = qs::Engine::analyse(p);
    qs::Engine eng;
    eng.prepare(sr, 256);
    eng.setParams(p);
    eng.setReferenceEnergy(a.eRef);

    std::vector<float> l(total), r(total);
    std::vector<int> held;
    auto hz = [&](int note) { return 440.0 * std::pow(2.0, (note + transpose - 69) / 12.0); };
    size_t pos = 0, next = 0;
    int notes = 0;
    while (pos < total) {
        while (next < timeline.size() && timeline[next].first <= pos) {
            const Event& e = timeline[next++].second;
            if (e.kind == 1) {
                const bool idle = held.empty();
                held.erase(std::remove(held.begin(), held.end(), e.note), held.end());
                held.push_back(e.note);
                if (idle) eng.noteOn(hz(e.note), e.vel / 127.0f); else eng.setPitch(hz(e.note));
                ++notes;
            } else if (!held.empty()) {
                const bool sounding = held.back() == e.note;
                held.erase(std::remove(held.begin(), held.end(), e.note), held.end());
                if (held.empty()) eng.noteOff();
                else if (sounding) eng.setPitch(hz(held.back()));
            }
        }
        size_t until = std::min(total, pos + 256);
        if (next < timeline.size()) until = std::min(until, std::max(pos + 1, timeline[next].first));
        eng.process(l.data() + pos, r.data() + pos, static_cast<int>(until - pos));
        pos = until;
    }
    float peak = 0;
    for (size_t k = 0; k < total; ++k) peak = std::fmax(peak, std::fmax(std::fabs(l[k]), std::fabs(r[k])));
    writeWav(argv[2], l, r, sr);
    std::printf("%s: %d notes, %.1f s, preset %s, peak %.3f -> %s\n", argv[1], notes, seconds, argv[3], peak, argv[2]);
    return 0;
}
