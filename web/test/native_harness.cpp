// Native counterpart of the wasm build, for test/node_test.mjs. It links the same
// core/src/engine.cpp and web/src/qs_wasm.cpp, so both sides call the engine
// through the same C API.
//
// p0 .. pN below are the qs_param_count() params (src/qs_wasm.cpp).
//
//   native_harness render <out.f32> <sr> <block> <freq> <vel> <frames> <offFrame> p0 .. pN
//       analyse, set eRef and the drive pair, noteOn at frame 0, noteOff at offFrame;
//       process in chunks of <block> frames, split at offFrame, with setParams +
//       setReferenceEnergy + setDrive at the start of every chunk. Writes interleaved
//       float32 L, R. Prints "eRef <v> substeps <k> driveGap <gap at the last chunk start
//       before offFrame>".
//   native_harness voice <out.f32> <sr> <block> <freq> <vel> <frames> <offFrame> <sched.f64> p0 .. pN
//       as render, with the engine's formant voice enabled: every record of sched.f64
//       (14 doubles: sample time, then the 13 frame fields) is scheduled up front, and
//       qs_voice_process runs right after each qs_process on the same buffers.
//   native_harness analyse p0 .. pN
//       Prints "eRef <published> valid <0|1> raw <eRef> eMean <> eSpread <> eClassical <> levels <>
//       driveFrom <> driveTo <> driveDipole <> driveValid <0|1>".
//   native_harness bench <grid> <steps> p0 .. pN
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
void qs_set_drive(Handle*, double, double, double);
int qs_snapshot(Handle*, float*);
int qs_snapshot_header();
int qs_max_grid();
void qs_note_on(Handle*, double, float);
void qs_note_off(Handle*);
void qs_process(Handle*, float*, float*, int);
int qs_substeps(Handle*);
void qs_step(Handle*, int);
double qs_analyse(const double*, int, double*);
int qs_analysis_count();
void qs_voice_enable(Handle*, int);
int qs_voice_schedule(Handle*, double, const float*);
void qs_voice_process(Handle*, float*, float*, int);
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
        std::vector<double> a(static_cast<size_t>(qs_analysis_count()));  // the whole analysis buffer
        const double e = qs_analyse(p.data(), 512, a.data());
        std::printf("eRef %.17g valid %d raw %.17g eMean %.17g eSpread %.17g eClassical %.17g levels %d "
                    "driveFrom %.17g driveTo %.17g driveDipole %.17g driveValid %d\n", e,
                    static_cast<int>(a[0]), a[1], a[2], a[3], a[4], static_cast<int>(a[5]), a[134], a[135], a[136],
                    static_cast<int>(a[137]));
        return 0;
    }
    const bool voice = !std::strcmp(argv[1], "voice");
    if (!std::strcmp(argv[1], "render") || voice) {
        if (argc < 9) return 2;
        const char* out = argv[2];
        const double sr = std::strtod(argv[3], nullptr);
        const int block = std::atoi(argv[4]);
        const double freq = std::strtod(argv[5], nullptr);
        const float vel = static_cast<float>(std::strtod(argv[6], nullptr));
        const int frames = std::atoi(argv[7]);
        const int offFrame = std::atoi(argv[8]);
        const auto p = readParams(argv, voice ? 10 : 9, argc);
        std::vector<double> ana(static_cast<size_t>(qs_analysis_count()));
        const double eRef = qs_analyse(p.data(), 512, ana.data());
        const double drive[3] = {ana[134], ana[135], ana[136]};
        Handle* h = qs_create(512);
        std::vector<float> snap(static_cast<size_t>(qs_snapshot_header() + 4 * qs_max_grid()));
        double driveGap = 0.0;
        qs_prepare(h, sr, block);
        // both calls together, as QsEngine.process in qs-api.js (a no-op voice when disabled)
        auto process = [h](float* l, float* r, int n) { qs_process(h, l, r, n); qs_voice_process(h, l, r, n); };
        if (voice) {
            FILE* f = std::fopen(argv[9], "rb");
            if (!f) { std::perror(argv[9]); return 1; }
            double rec[14];
            while (std::fread(rec, sizeof rec, 1, f) == 1) {
                float fr[13];
                for (int k = 0; k < 13; ++k) fr[k] = static_cast<float>(rec[1 + k]);
                qs_voice_schedule(h, rec[0], fr);
            }
            std::fclose(f);
            qs_voice_enable(h, 1);
        }
        std::vector<float> l(frames), r(frames);
        bool on = false;
        for (int pos = 0; pos < frames;) {
            qs_set_params(h, p.data());
            qs_set_reference_energy(h, eRef);
            qs_set_drive(h, drive[0], drive[1], drive[2]);
            if (!on) { qs_note_on(h, freq, vel); on = true; }
            if (pos > 0 && pos < offFrame) {
                qs_snapshot(h, snap.data());
                driveGap = snap[19];  // the drive in use while the note is held
            }
            const int end = std::min(frames, pos + block);
            if (offFrame > pos && offFrame < end) {
                process(&l[pos], &r[pos], offFrame - pos);
                qs_note_off(h);
                process(&l[offFrame], &r[offFrame], end - offFrame);
            } else {
                if (offFrame == pos) qs_note_off(h);
                process(&l[pos], &r[pos], end - pos);
            }
            pos = end;
        }
        std::printf("eRef %.17g substeps %d driveGap %.9g\n", eRef, qs_substeps(h), driveGap);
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
        std::vector<double> ana(static_cast<size_t>(qs_analysis_count()));
        qs_set_reference_energy(h, qs_analyse(p.data(), grid, ana.data()));
        qs_set_drive(h, ana[134], ana[135], ana[136]);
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
