// SIMD lane kernels. See lanes.h for the layout and the arithmetic.
#include "lanes.h"

#include <cstddef>
#include <cstdint>
#include <cstring>

#if defined(__x86_64__) || defined(_M_X64)
#define QS_LANES_SSE2 1
#include <emmintrin.h>
#endif
#if defined(__x86_64__) && (defined(__GNUC__) || defined(__clang__))
#define QS_LANES_AVX 1
#include <immintrin.h>
#endif
#if defined(__wasm_simd128__)
#define QS_LANES_SIMD128 1
#include <wasm_simd128.h>
#endif

namespace qs {
namespace lanes {

void Bank::allocate(int gridPoints) {
    n = gridPoints;
    const std::size_t rowsQ = static_cast<std::size_t>(n) + 2, rowsC = static_cast<std::size_t>(n);
    store.assign((2 * rowsQ + 4 * rowsC + 1) * kLanes, 0.0);  // one spare row for the alignment
    double* p = store.data();
    const auto misalign = reinterpret_cast<std::uintptr_t>(p) % 64;
    if (misalign != 0) p += (64 - misalign) / sizeof(double);
    qr = p; p += rowsQ * kLanes;
    qi = p; p += rowsQ * kLanes;
    er = p; p += rowsC * kLanes;
    ei = p; p += rowsC * kLanes;
    cr = p; p += rowsC * kLanes;
    ci = p;
}

namespace {

// ---------------------------------------------------------------- 2-lane kernels: Sse2 and Portable
// One body for both, over C vectors of 2 lanes: only the vectors holding an active lane
// are computed, and Masked blends the inactive lanes of those back. Multiply and add are
// rounded separately, so the two kernels agree bit for bit. O supplies the vector type
// and its operations: SSE2 intrinsics, or for Portable the compiler's generic vectors
// (GCC and Clang lower them to SSE2, NEON, wasm SIMD128 or scalar code), or plain doubles
// on other compilers.
template <class O, int C, bool Masked>
void run2(const Bank& b, const int* off, const typename O::M* sel) {
    using V = typename O::V;
    const int n = b.n;
    double* QR = b.qr + kLanes;  // grid point 0
    double* QI = b.qi + kLanes;
    // y: the running forward value (then the back-substituted one); m, z: q_{j-1} and q_j as
    // they were before this step (q_j is overwritten by y_j as the sweep passes it)
    V yr[C], yi[C], mr[C], mi[C], zr[C], zi[C];
    for (int c = 0; c < C; ++c) {
        yr[c] = yi[c] = mr[c] = mi[c] = O::zero();
        zr[c] = O::ld(QR + off[c]);
        zi[c] = O::ld(QI + off[c]);
    }
    for (int j = 0; j < n; ++j) {
        for (int c = 0; c < C; ++c) {
            const int o = j * kLanes + off[c];
            const V pr = O::ld(QR + o + kLanes), pi = O::ld(QI + o + kLanes);  // q_{j+1}; the ghost row past the end is 0
            const V er = O::ld(b.er + o), ei = O::ld(b.ei + o);
            const V cr = O::ld(b.cr + o), ci = O::ld(b.ci + o);
            const V sr = O::add(mr[c], pr), si = O::add(mi[c], pi);
            V ur = O::sub(O::mul(er, zr[c]), O::mul(ei, zi[c]));
            ur = O::sub(ur, O::mul(cr, sr));
            ur = O::add(ur, O::mul(ci, si));
            V ui = O::add(O::mul(er, zi[c]), O::mul(ei, zr[c]));
            ui = O::sub(ui, O::mul(cr, si));
            ui = O::sub(ui, O::mul(ci, sr));
            const V nr = O::sub(O::add(ur, O::mul(ci, yi[c])), O::mul(cr, yr[c]));
            const V ni = O::sub(O::sub(ui, O::mul(ci, yr[c])), O::mul(cr, yi[c]));
            yr[c] = nr;
            yi[c] = ni;
            O::st(QR + o, Masked ? O::pick(sel[c], zr[c], nr) : nr);
            O::st(QI + o, Masked ? O::pick(sel[c], zi[c], ni) : ni);
            mr[c] = zr[c];
            mi[c] = zi[c];
            zr[c] = pr;
            zi[c] = pi;
        }
    }
    for (int j = n - 2; j >= 0; --j) {  // q'_{n-1} = y_{n-1} is in place already
        for (int c = 0; c < C; ++c) {
            const int o = j * kLanes + off[c];
            const V cr = O::ld(b.cr + o), ci = O::ld(b.ci + o);
            const V vr = O::ld(QR + o), vi = O::ld(QI + o);
            const V nr = O::sub(O::add(vr, O::mul(ci, yi[c])), O::mul(cr, yr[c]));
            const V ni = O::sub(O::sub(vi, O::mul(ci, yr[c])), O::mul(cr, yi[c]));
            yr[c] = nr;
            yi[c] = ni;
            O::st(QR + o, Masked ? O::pick(sel[c], vr, nr) : nr);
            O::st(QI + o, Masked ? O::pick(sel[c], vi, ni) : ni);
        }
    }
}

template <class O>
void step2(const Bank& b, unsigned mask) {
    int off[4];
    typename O::M sel[4];
    int count = 0;
    bool full = true;
    for (int h = 0; h < 4; ++h) {
        const unsigned m = (mask >> (2 * h)) & 3u;
        if (m == 0) continue;
        off[count] = 2 * h;
        sel[count] = O::mask(m);
        full = full && m == 3u;
        ++count;
    }
    switch (count * 2 + (full ? 0 : 1)) {
        case 2: run2<O, 1, false>(b, off, sel); break;
        case 3: run2<O, 1, true>(b, off, sel); break;
        case 4: run2<O, 2, false>(b, off, sel); break;
        case 5: run2<O, 2, true>(b, off, sel); break;
        case 6: run2<O, 3, false>(b, off, sel); break;
        case 7: run2<O, 3, true>(b, off, sel); break;
        case 8: run2<O, 4, false>(b, off, sel); break;
        case 9: run2<O, 4, true>(b, off, sel); break;
        default: break;  // no lane active
    }
}

#if defined(__GNUC__) || defined(__clang__)
struct PortableOps {
    typedef double V __attribute__((vector_size(16)));
    typedef long long M __attribute__((vector_size(16)));
    static V ld(const double* p) { V v; std::memcpy(&v, p, sizeof v); return v; }
    static void st(double* p, V v) { std::memcpy(p, &v, sizeof v); }
    static V zero() { return V{0.0, 0.0}; }
    static V add(V a, V c) { return a + c; }
    static V sub(V a, V c) { return a - c; }
    static V mul(V a, V c) { return a * c; }
    static V pick(M m, V a, V c) { return (V)(((M)c & m) | ((M)a & ~m)); }  // m ? c : a
    static M mask(unsigned bits) { return M{-static_cast<long long>(bits & 1u), -static_cast<long long>((bits >> 1) & 1u)}; }
};
#else
struct PortableOps {
    struct V { double x0, x1; };
    using M = unsigned;  // bit 0: the first lane, bit 1: the second
    static V ld(const double* p) { return {p[0], p[1]}; }
    static void st(double* p, V v) { p[0] = v.x0; p[1] = v.x1; }
    static V zero() { return {0.0, 0.0}; }
    static V add(V a, V c) { return {a.x0 + c.x0, a.x1 + c.x1}; }
    static V sub(V a, V c) { return {a.x0 - c.x0, a.x1 - c.x1}; }
    static V mul(V a, V c) { return {a.x0 * c.x0, a.x1 * c.x1}; }
    static V pick(M m, V a, V c) { return {(m & 1u) ? c.x0 : a.x0, (m & 2u) ? c.x1 : a.x1}; }
    static M mask(unsigned bits) { return bits; }
};
#endif

void stepPortable(const Bank& b, unsigned mask) { step2<PortableOps>(b, mask); }

#if QS_LANES_SSE2
struct Sse2Ops {
    using V = __m128d;
    using M = __m128d;
    static V ld(const double* p) { return _mm_load_pd(p); }
    static void st(double* p, V v) { _mm_store_pd(p, v); }
    static V zero() { return _mm_setzero_pd(); }
    static V add(V a, V c) { return _mm_add_pd(a, c); }
    static V sub(V a, V c) { return _mm_sub_pd(a, c); }
    static V mul(V a, V c) { return _mm_mul_pd(a, c); }
    static V pick(M m, V a, V c) { return _mm_or_pd(_mm_and_pd(m, c), _mm_andnot_pd(m, a)); }  // m ? c : a
    static M mask(unsigned bits) {
        return _mm_castsi128_pd(_mm_set_epi64x(-static_cast<long long>((bits >> 1) & 1u), -static_cast<long long>(bits & 1u)));
    }
};

void stepSse2(const Bank& b, unsigned mask) { step2<Sse2Ops>(b, mask); }
#endif  // QS_LANES_SSE2

#if QS_LANES_SIMD128
// WebAssembly SIMD128: f64x2, the widest vector wasm has, so the same 2-lane body as Sse2.
// SIMD128 has no fused multiply-add (only the relaxed-SIMD extension does, with results
// that differ between machines), so its roundings are Sse2's and Portable's.
struct Simd128Ops {
    using V = v128_t;
    using M = v128_t;
    static V ld(const double* p) { return wasm_v128_load(p); }
    static void st(double* p, V v) { wasm_v128_store(p, v); }
    static V zero() { return wasm_f64x2_splat(0.0); }
    static V add(V a, V c) { return wasm_f64x2_add(a, c); }
    static V sub(V a, V c) { return wasm_f64x2_sub(a, c); }
    static V mul(V a, V c) { return wasm_f64x2_mul(a, c); }
    static V pick(M m, V a, V c) { return wasm_v128_bitselect(c, a, m); }  // m ? c : a
    static M mask(unsigned bits) {
        return wasm_i64x2_make(-static_cast<long long>(bits & 1u), -static_cast<long long>((bits >> 1) & 1u));
    }
};

void stepSimd128(const Bank& b, unsigned mask) { step2<Simd128Ops>(b, mask); }
#endif  // QS_LANES_SIMD128

#if QS_LANES_AVX
// ---------------------------------------------------------------- AVX2 + FMA: C vectors of 4 lanes
#define QS_TARGET_AVX2 __attribute__((target("avx2,fma")))
#define QS_TARGET_AVX512 __attribute__((target("avx512f")))

template <int C, bool Masked>
QS_TARGET_AVX2 void avx2Run(const Bank& b, const int* off, const __m256d* sel) {
    const int n = b.n;
    double* QR = b.qr + kLanes;
    double* QI = b.qi + kLanes;
    __m256d yr[C], yi[C], mr[C], mi[C], zr[C], zi[C];
    for (int c = 0; c < C; ++c) {
        yr[c] = yi[c] = mr[c] = mi[c] = _mm256_setzero_pd();
        zr[c] = _mm256_load_pd(QR + off[c]);
        zi[c] = _mm256_load_pd(QI + off[c]);
    }
    for (int j = 0; j < n; ++j) {
        for (int c = 0; c < C; ++c) {
            const int o = j * kLanes + off[c];
            const __m256d pr = _mm256_load_pd(QR + o + kLanes), pi = _mm256_load_pd(QI + o + kLanes);
            const __m256d er = _mm256_load_pd(b.er + o), ei = _mm256_load_pd(b.ei + o);
            const __m256d cr = _mm256_load_pd(b.cr + o), ci = _mm256_load_pd(b.ci + o);
            const __m256d sr = _mm256_add_pd(mr[c], pr), si = _mm256_add_pd(mi[c], pi);
            __m256d ur = _mm256_fmsub_pd(er, zr[c], _mm256_mul_pd(ei, zi[c]));
            ur = _mm256_fnmadd_pd(cr, sr, ur);
            ur = _mm256_fmadd_pd(ci, si, ur);
            __m256d ui = _mm256_fmadd_pd(er, zi[c], _mm256_mul_pd(ei, zr[c]));
            ui = _mm256_fnmadd_pd(cr, si, ui);
            ui = _mm256_fnmadd_pd(ci, sr, ui);
            const __m256d nr = _mm256_fnmadd_pd(cr, yr[c], _mm256_fmadd_pd(ci, yi[c], ur));
            const __m256d ni = _mm256_fnmadd_pd(cr, yi[c], _mm256_fnmadd_pd(ci, yr[c], ui));
            yr[c] = nr;
            yi[c] = ni;
            _mm256_store_pd(QR + o, Masked ? _mm256_blendv_pd(zr[c], nr, sel[c]) : nr);
            _mm256_store_pd(QI + o, Masked ? _mm256_blendv_pd(zi[c], ni, sel[c]) : ni);
            mr[c] = zr[c];
            mi[c] = zi[c];
            zr[c] = pr;
            zi[c] = pi;
        }
    }
    for (int j = n - 2; j >= 0; --j) {
        for (int c = 0; c < C; ++c) {
            const int o = j * kLanes + off[c];
            const __m256d cr = _mm256_load_pd(b.cr + o), ci = _mm256_load_pd(b.ci + o);
            const __m256d vr = _mm256_load_pd(QR + o), vi = _mm256_load_pd(QI + o);
            const __m256d nr = _mm256_fnmadd_pd(cr, yr[c], _mm256_fmadd_pd(ci, yi[c], vr));
            const __m256d ni = _mm256_fnmadd_pd(cr, yi[c], _mm256_fnmadd_pd(ci, yr[c], vi));
            yr[c] = nr;
            yi[c] = ni;
            _mm256_store_pd(QR + o, Masked ? _mm256_blendv_pd(vr, nr, sel[c]) : nr);
            _mm256_store_pd(QI + o, Masked ? _mm256_blendv_pd(vi, ni, sel[c]) : ni);
        }
    }
}

QS_TARGET_AVX2 void stepAvx2(const Bank& b, unsigned mask) {
    int off[2];
    __m256d sel[2];
    int count = 0;
    bool full = true;
    for (int h = 0; h < 2; ++h) {
        const unsigned m = (mask >> (4 * h)) & 15u;
        if (m == 0) continue;
        off[count] = 4 * h;
        auto bit = [&](int k) { return -static_cast<long long>((m >> k) & 1u); };
        sel[count] = _mm256_castsi256_pd(_mm256_set_epi64x(bit(3), bit(2), bit(1), bit(0)));
        full = full && m == 15u;
        ++count;
    }
    switch (count * 2 + (full ? 0 : 1)) {
        case 2: avx2Run<1, false>(b, off, sel); break;
        case 3: avx2Run<1, true>(b, off, sel); break;
        case 4: avx2Run<2, false>(b, off, sel); break;
        case 5: avx2Run<2, true>(b, off, sel); break;
        default: break;
    }
}

// ---------------------------------------------------------------- AVX-512: one vector of 8 lanes
template <bool Masked>
QS_TARGET_AVX512 void avx512Run(const Bank& b, __mmask8 k) {
    const int n = b.n;
    double* QR = b.qr + kLanes;
    double* QI = b.qi + kLanes;
    __m512d yr = _mm512_setzero_pd(), yi = _mm512_setzero_pd();
    __m512d mr = _mm512_setzero_pd(), mi = _mm512_setzero_pd();
    __m512d zr = _mm512_load_pd(QR), zi = _mm512_load_pd(QI);
    for (int j = 0; j < n; ++j) {
        const int o = j * kLanes;
        const __m512d pr = _mm512_load_pd(QR + o + kLanes), pi = _mm512_load_pd(QI + o + kLanes);
        const __m512d er = _mm512_load_pd(b.er + o), ei = _mm512_load_pd(b.ei + o);
        const __m512d cr = _mm512_load_pd(b.cr + o), ci = _mm512_load_pd(b.ci + o);
        const __m512d sr = _mm512_add_pd(mr, pr), si = _mm512_add_pd(mi, pi);
        __m512d ur = _mm512_fmsub_pd(er, zr, _mm512_mul_pd(ei, zi));
        ur = _mm512_fnmadd_pd(cr, sr, ur);
        ur = _mm512_fmadd_pd(ci, si, ur);
        __m512d ui = _mm512_fmadd_pd(er, zi, _mm512_mul_pd(ei, zr));
        ui = _mm512_fnmadd_pd(cr, si, ui);
        ui = _mm512_fnmadd_pd(ci, sr, ui);
        const __m512d nr = _mm512_fnmadd_pd(cr, yr, _mm512_fmadd_pd(ci, yi, ur));
        const __m512d ni = _mm512_fnmadd_pd(cr, yi, _mm512_fnmadd_pd(ci, yr, ui));
        yr = nr;
        yi = ni;
        _mm512_store_pd(QR + o, Masked ? _mm512_mask_blend_pd(k, zr, nr) : nr);
        _mm512_store_pd(QI + o, Masked ? _mm512_mask_blend_pd(k, zi, ni) : ni);
        mr = zr;
        mi = zi;
        zr = pr;
        zi = pi;
    }
    for (int j = n - 2; j >= 0; --j) {
        const int o = j * kLanes;
        const __m512d cr = _mm512_load_pd(b.cr + o), ci = _mm512_load_pd(b.ci + o);
        const __m512d vr = _mm512_load_pd(QR + o), vi = _mm512_load_pd(QI + o);
        const __m512d nr = _mm512_fnmadd_pd(cr, yr, _mm512_fmadd_pd(ci, yi, vr));
        const __m512d ni = _mm512_fnmadd_pd(cr, yi, _mm512_fnmadd_pd(ci, yr, vi));
        yr = nr;
        yi = ni;
        _mm512_store_pd(QR + o, Masked ? _mm512_mask_blend_pd(k, vr, nr) : nr);
        _mm512_store_pd(QI + o, Masked ? _mm512_mask_blend_pd(k, vi, ni) : ni);
    }
}

QS_TARGET_AVX512 void stepAvx512(const Bank& b, unsigned mask) {
    const unsigned m = mask & 0xffu;
    if (m == 0) return;
    if (m == 0xffu) avx512Run<false>(b, static_cast<__mmask8>(m));
    else avx512Run<true>(b, static_cast<__mmask8>(m));
}
#endif  // QS_LANES_AVX

#if QS_LANES_AVX
// CPU support, read once (the first call is from PolyEngine's constructor, off the audio
// thread). GCC's and Clang's checks include the OS saving the vector registers.
struct Support {
    bool avx2 = false, avx512 = false;
    Support() {
        __builtin_cpu_init();
        avx2 = __builtin_cpu_supports("avx2") && __builtin_cpu_supports("fma");
        avx512 = __builtin_cpu_supports("avx512f");
    }
};

const Support& support() {
    static const Support s;
    return s;
}
#endif

}  // namespace

bool available(LaneIsa isa) {
    switch (isa) {
        case LaneIsa::Portable: return true;
#if QS_LANES_SSE2
        case LaneIsa::Sse2: return true;
#endif
#if QS_LANES_AVX
        case LaneIsa::Avx2: return support().avx2;
        case LaneIsa::Avx512: return support().avx512;
#endif
#if QS_LANES_SIMD128
        case LaneIsa::Simd128: return true;  // the module would not have loaded without SIMD128
#endif
        default: return false;
    }
}

LaneIsa best() {
    for (LaneIsa isa : {LaneIsa::Avx512, LaneIsa::Avx2, LaneIsa::Sse2, LaneIsa::Simd128})
        if (available(isa)) return isa;
    return LaneIsa::Portable;
}

Kernel kernel(LaneIsa isa) {
    if (!available(isa)) return nullptr;
    switch (isa) {
        case LaneIsa::Portable: return stepPortable;
#if QS_LANES_SSE2
        case LaneIsa::Sse2: return stepSse2;
#endif
#if QS_LANES_AVX
        case LaneIsa::Avx2: return stepAvx2;
        case LaneIsa::Avx512: return stepAvx512;
#endif
#if QS_LANES_SIMD128
        case LaneIsa::Simd128: return stepSimd128;
#endif
        default: return nullptr;
    }
}

}  // namespace lanes
}  // namespace qs
