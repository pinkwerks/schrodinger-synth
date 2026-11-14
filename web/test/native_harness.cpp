// Native counterpart of the wasm build, for test/node_test.mjs. It links the same
// core/src/engine.cpp and web/src/qs_wasm.cpp, so both sides call the engine
// through the same C API.
//
//   native_harness render <out.f32> <sr> <block> <freq> <vel> <frames> <offFrame> p0 .. p18
//       analyse, set eRef, noteOn at frame 0, noteOff at offFrame; process in chunks
//       of <block> frames, split at offFrame, with setParams + setReferenceEnergy at
//       the start of every chunk. Writes interleaved float32 L, R.
//       Prints "eRef <v> substeps <k>".
//   native_harness analyse p0 .. p18
//       Prints "eRef <published> valid <0|1> raw <eRef> eMean <> eSpread <> eClassical <> levels <>".
//   native_harness bench <grid> <steps> p0 .. p18
//       noteOn at 110 Hz, then times <steps> solver steps. Prints "us_per_step <v>".
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

struct Handle;
extern "C" {
int qs_param_count();
Handle* qs_create(int);
void qs_prepare(Handle*, double, int);
void qs_set_params(Handle*, const double*);
void qs_set_reference_energy(Handle*, double);
void qs_note_on(Handle*, double, float);
void qs_note_off(Handle*);
void qs_process(Handle*, float*, float*, int);
int qs_substeps(Handle*);
void qs_step(Handle*, int);
double qs_analyse(const double*, int, double*);
}

static std::vector<double> readParams(char** argv, int at, int argc) {
    const int n = qs_param_count();
    if (argc < at + n) { std::fprintf(stderr, "need %d params\n", n); std::exit(2); }
    std::vector<double> p(n);
    for (int i = 0; i < n; ++i) p[i] = std::strtod(argv[at + i], nullptr);
    return p;
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    if (!std::strcmp(argv[1], "analyse")) {
        const auto p = readParams(argv, 2, argc);
        double a[6];
        const double e = qs_analyse(p.data(), 512, a);
        std::printf("eRef %.17g valid %d raw %.17g eMean %.17g eSpread %.17g eClassical %.17g levels %d\n", e,
                    static_cast<int>(a[0]), a[1], a[2], a[3], a[4], static_cast<int>(a[5]));
        return 0;
    }
    if (!std::strcmp(argv[1], "render")) {
        if (argc < 9) return 2;
        const char* out = argv[2];
        const double sr = std::strtod(argv[3], nullptr);
        const int block = std::atoi(argv[4]);
        const double freq = std::strtod(argv[5], nullptr);
        const float vel = static_cast<float>(std::strtod(argv[6], nullptr));
        const int frames = std::atoi(argv[7]);
        const int offFrame = std::atoi(argv[8]);
        const auto p = readParams(argv, 9, argc);
        const double eRef = qs_analyse(p.data(), 512, nullptr);
        Handle* h = qs_create(512);
        qs_prepare(h, sr, block);
        std::vector<float> l(frames), r(frames);
        bool on = false;
        for (int pos = 0; pos < frames;) {
            qs_set_params(h, p.data());
            qs_set_reference_energy(h, eRef);
            if (!on) { qs_note_on(h, freq, vel); on = true; }
            const int end = std::min(frames, pos + block);
            if (offFrame > pos && offFrame < end) {
                qs_process(h, &l[pos], &r[pos], offFrame - pos);
                qs_note_off(h);
                qs_process(h, &l[offFrame], &r[offFrame], end - offFrame);
            } else {
                if (offFrame == pos) qs_note_off(h);
                qs_process(h, &l[pos], &r[pos], end - pos);
            }
            pos = end;
        }
        std::printf("eRef %.17g substeps %d\n", eRef, qs_substeps(h));
        FILE* f = std::fopen(out, "wb");
        if (!f) { std::perror(out); return 1; }
        for (int k = 0; k < frames; ++k) { std::fwrite(&l[k], 4, 1, f); std::fwrite(&r[k], 4, 1, f); }
        std::fclose(f);
        return 0;
    }
    if (!std::strcmp(argv[1], "bench")) {
        const int grid = std::atoi(argv[2]);
        const int steps = std::atoi(argv[3]);
        const auto p = readParams(argv, 4, argc);
        Handle* h = qs_create(grid);
        qs_prepare(h, 48000.0, 128);
        qs_set_params(h, p.data());
        qs_set_reference_energy(h, qs_analyse(p.data(), grid, nullptr));
        qs_note_on(h, 110.0, 0.8f);
        qs_step(h, steps / 10);  // warm-up
        const auto t0 = std::chrono::steady_clock::now();
        qs_step(h, steps);
        const auto t1 = std::chrono::steady_clock::now();
        std::printf("us_per_step %.4f\n", std::chrono::duration<double, std::micro>(t1 - t0).count() / steps);
        return 0;
    }
    return 2;
}
