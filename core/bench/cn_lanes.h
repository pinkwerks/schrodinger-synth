// Crank-Nicolson for L independent voices in lockstep ("lanes").
//
// A single voice's tridiagonal sweep is a serial chain: each grid point waits on
// the previous one, so the CPU's vector units sit idle. Voices do not depend on
// each other, so storing grid point j of all L voices side by side (layout
// [j][lane]) lets every arithmetic operation in the sweep act on L voices at
// once. Each lane has its own grid spacing, potential, gauge shift and dt; all
// lanes share the grid size N and take one step together.
//
// The arithmetic per lane is exactly Engine::Impl::step() (core/src/engine.cpp);
// coefficients are computed in double and stored as T.
#pragma once

#include <algorithm>
#include <cmath>
#include <complex>
#include <cstddef>
#include <vector>

namespace qs {

template <typename T, int L>
struct alignas(sizeof(T) * L >= 64 ? 64 : sizeof(T) * L) Pack {
    T v[L];
};

template <typename T, int L>
class LaneSolver {
public:
    using P = Pack<T, L>;

    explicit LaneSolver(int n) : n_(n), q_r_(n + 2), q_i_(n + 2), yr_(n), yi_(n), ad_(n), imr_(n), imi_(n), cpr_(n), cpi_(n) {
        for (auto* a : {&q_r_, &q_i_, &yr_, &yi_, &ad_, &imr_, &imi_, &cpr_, &cpi_})
            for (auto& p : *a) for (auto& x : p.v) x = T(0);
        for (auto& x : bI_.v) x = T(0);
    }

    int size() const { return n_; }

    // Load one voice: potential v[n], 1/(m dx^2), gauge shift, timestep, initial state.
    void setLane(int l, const double* v, double invMdx2, double eShift, double dt, const std::complex<double>* q0) {
        const double offE = -0.5 * invMdx2;
        const double alpha = 0.5 * dt;
        const double bI = alpha * offE;
        bI_.v[l] = static_cast<T>(bI);
        double prevCr = 0.0, prevCi = 0.0;
        for (int j = 0; j < n_; ++j) {
            const double dj = invMdx2 + v[j] - eShift;
            const double ad = alpha * dj;
            const double mr = 1.0 + (j > 0 ? bI * prevCi : 0.0);
            const double mi = ad - (j > 0 ? bI * prevCr : 0.0);
            const double den = mr * mr + mi * mi;
            const double imr = mr / den, imi = -mi / den;
            const double cpr = -bI * imi, cpi = bI * imr;
            ad_[j].v[l] = static_cast<T>(ad);
            imr_[j].v[l] = static_cast<T>(imr);
            imi_[j].v[l] = static_cast<T>(imi);
            cpr_[j].v[l] = static_cast<T>(cpr);
            cpi_[j].v[l] = static_cast<T>(cpi);
            prevCr = cpr;
            prevCi = cpi;
        }
        for (int j = 0; j < n_; ++j) {
            q_r_[j + 1].v[l] = static_cast<T>(q0[j].real());
            q_i_[j + 1].v[l] = static_cast<T>(q0[j].imag());
        }
    }

    void step() {
        const P* __restrict qr = q_r_.data() + 1;  // qr[-1] and qr[n] are zero ghost cells
        const P* __restrict qi = q_i_.data() + 1;
        P* __restrict ypr = yr_.data();
        P* __restrict ypi = yi_.data();
        const P bI = bI_;
        T yr[L] = {}, yi[L] = {};
        for (int j = 0; j < n_; ++j) {
            const P& a = ad_[j];
            const P& mr = imr_[j];
            const P& mi = imi_[j];
#pragma GCC ivdep
            for (int l = 0; l < L; ++l) {
                const T sr = qr[j - 1].v[l] + qr[j + 1].v[l];
                const T si = qi[j - 1].v[l] + qi[j + 1].v[l];
                const T rr = qr[j].v[l] + a.v[l] * qi[j].v[l] + bI.v[l] * si;
                const T ri = qi[j].v[l] - a.v[l] * qr[j].v[l] - bI.v[l] * sr;
                const T tr = rr + bI.v[l] * yi[l];
                const T ti = ri - bI.v[l] * yr[l];
                yr[l] = tr * mr.v[l] - ti * mi.v[l];
                yi[l] = tr * mi.v[l] + ti * mr.v[l];
                ypr[j].v[l] = yr[l];
                ypi[j].v[l] = yi[l];
            }
        }
        P* __restrict wr = q_r_.data() + 1;
        P* __restrict wi = q_i_.data() + 1;
        // running value carried in registers, not re-read from the element just stored
        T nr[L], ni[L];
        for (int l = 0; l < L; ++l) { nr[l] = ypr[n_ - 1].v[l]; ni[l] = ypi[n_ - 1].v[l]; }
        wr[n_ - 1] = ypr[n_ - 1];
        wi[n_ - 1] = ypi[n_ - 1];
        for (int j = n_ - 2; j >= 0; --j) {
            const P& cr = cpr_[j];
            const P& ci = cpi_[j];
#pragma GCC ivdep
            for (int l = 0; l < L; ++l) {
                const T r = ypr[j].v[l] - (cr.v[l] * nr[l] - ci.v[l] * ni[l]);
                const T i = ypi[j].v[l] - (cr.v[l] * ni[l] + ci.v[l] * nr[l]);
                wr[j].v[l] = r;
                wi[j].v[l] = i;
                nr[l] = r;
                ni[l] = i;
            }
        }
    }

    // sum |q|^2 per lane times dx[l]; and renormalise each lane to 1
    void renormalise(const double* dx) {
        double s[L] = {};
        for (int j = 0; j < n_; ++j)
            for (int l = 0; l < L; ++l) {
                const double r = q_r_[j + 1].v[l], i = q_i_[j + 1].v[l];
                s[l] += r * r + i * i;
            }
        for (int l = 0; l < L; ++l) {
            const double k = s[l] > 0 ? 1.0 / std::sqrt(s[l] * dx[l]) : 1.0;
            for (int j = 0; j < n_; ++j) {
                q_r_[j + 1].v[l] = static_cast<T>(q_r_[j + 1].v[l] * k);
                q_i_[j + 1].v[l] = static_cast<T>(q_i_[j + 1].v[l] * k);
            }
        }
    }

    std::complex<double> at(int j, int l) const { return {double(q_r_[j + 1].v[l]), double(q_i_[j + 1].v[l])}; }

private:
    int n_;
    std::vector<P> q_r_, q_i_, yr_, yi_, ad_, imr_, imi_, cpr_, cpi_;
    P bI_;
};

}  // namespace qs
