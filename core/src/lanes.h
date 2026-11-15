// SIMD lanes: one Crank-Nicolson step for up to kLanes voices at once. Grid point j of
// every voice sits side by side in memory (lane-major, row j = kLanes doubles), so each
// vector operation of the tridiagonal sweep acts on several voices, whose dependency
// chains are independent. Internal to qs_core and qs.wasm: PolyEngine (poly.cpp) owns the
// bank and runs the kernel; Engine (engine.cpp) copies a voice's state and coefficients into
// its lane and back (Engine::Lane).
//
// The kernel solves the same system as Engine::Impl::step(), rearranged so that the
// chain from one grid point to the next is a single complex multiply-add:
//   forward  y_j  = e_j q_j - c_j (q_{j-1} + q_{j+1}) - c_j y_{j-1}
//   back     q'_j = y_j - c_j q'_{j+1},   q'_{n-1} = y_{n-1}
// where c_j = b / m_j is Engine's (cpr, cpi) and e_j = (1 - alpha Gamma_j - i alpha d_j) / m_j,
// both complex and per lane; m_j are the pivots of the LU factorisation. That is the same
// arithmetic up to rounding, not bit for bit: qs/poly.h ("Stepping") states the measured
// difference. y is written over q in place, so a step reads and writes the state once.
//
// Kernels, chosen at run time (PolyEngine::bestLaneIsa):
//   Avx512  one 8-lane vector per row, FMA          (x86-64, GCC or Clang)
//   Avx2    two 4-lane vectors per row, FMA         (x86-64, GCC or Clang)
//   Sse2    up to four 2-lane vectors per row       (any x86-64 build: the baseline)
//   Simd128 up to four 2-lane f64x2 vectors per row (WebAssembly built with -msimd128)
//   Portable up to four 2-lane generic vectors      (every build; the only one elsewhere)
// Avx512 and Avx2 run the same operations in the same order, so they agree bit for bit; so
// do Sse2, Simd128 and Portable (multiply and add rounded separately: SIMD128 has no fused
// multiply-add, and lanes.cpp is compiled with -ffp-contract=off so that no compiler fuses
// them).
#pragma once

#include <vector>

#include "qs/poly.h"

namespace qs {
namespace lanes {

constexpr int kLanes = 8;
static_assert(kLanes >= kMaxVoices, "one lane per voice");

// The bank: n rows per array, each row kLanes doubles, 64-byte aligned. Grid point j of
// lane l is at qr[(j + 1) * kLanes + l]: rows 0 and n + 1 of qr/qi are the zero ghost cells
// just outside the grid, which the kernel reads and never writes. Coefficients have no
// ghost rows: er[j * kLanes + l].
struct Bank {
    int n = 0;
    double* qr = nullptr;
    double* qi = nullptr;
    double* er = nullptr;
    double* ei = nullptr;
    double* cr = nullptr;
    double* ci = nullptr;
    std::vector<double> store;
    void allocate(int gridPoints);  // allocates; every value 0
};

// One CN step of each lane whose bit is set in `mask`; the other lanes keep their state
// exactly (their arithmetic may run, but nothing of it is stored). RT.
using Kernel = void (*)(const Bank& bank, unsigned mask);

bool available(LaneIsa isa);  // this build has the kernel and this CPU runs it
LaneIsa best();               // the fastest available: Avx512, then Avx2, Sse2, Portable
Kernel kernel(LaneIsa isa);   // nullptr when not available

}  // namespace lanes
}  // namespace qs
