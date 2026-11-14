// Checks WaterfallMath.h: per-row normalisation and the ring-buffer indexing that
// the waterfall's fragment shader mirrors. Exits non-zero on the first failure.
#include "WaterfallMath.h"

#include <cmath>
#include <cstdio>
#include <memory>
#include <vector>

namespace wf = qsp::waterfall;

static int failures = 0;

#define CHECK(cond)                                                          \
    do {                                                                     \
        if (!(cond)) {                                                       \
            std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__,      \
                         __LINE__, #cond);                                   \
            ++failures;                                                      \
        }                                                                    \
    } while (0)

static bool near(float a, float b, float tol = 1e-6f) { return std::abs(a - b) <= tol; }

static void testNormalise() {
    auto s = std::make_unique<qs::Snapshot>();
    s->n = 4;
    s->vDisplayMax = 10.0;
    // psi = (3+4i), (0+2i), (-1+0i), (0+0i); prob = |psi|^2
    const float re[] = {3, 0, -1, 0}, im[] = {4, 2, 0, 0}, v[] = {0, 5, 20, -3};
    for (int i = 0; i < 4; ++i) {
        s->re[i] = re[i];
        s->im[i] = im[i];
        s->prob[i] = re[i] * re[i] + im[i] * im[i];
        s->v[i] = v[i];
    }
    std::vector<float> out(wf::kFloatsPerRow, -9.0f);
    CHECK(wf::normaliseRow(*s, out.data()) == 4);

    // Peak |psi|^2 = 25, peak |psi| = 5.
    CHECK(near(out[0], 0.6f) && near(out[1], 0.8f) && near(out[2], 1.0f));
    CHECK(near(out[4], 0.0f) && near(out[5], 0.4f) && near(out[6], 4.0f / 25.0f));
    CHECK(near(out[8], -0.2f) && near(out[9], 0.0f) && near(out[10], 1.0f / 25.0f));
    // |(R, G)| equals sqrt(B): phase brightness and probability agree.
    for (int i = 0; i < 4; ++i)
        CHECK(near(std::hypot(out[4 * i], out[4 * i + 1]), std::sqrt(out[4 * i + 2]), 1e-5f));
    // V / vDisplayMax, clamped to 0..1.
    CHECK(near(out[3], 0.0f) && near(out[7], 0.5f) && near(out[11], 1.0f) && near(out[15], 0.0f));
    // Nothing written past n.
    CHECK(out[16] == -9.0f);

    // A silent row: psi zeroed, V kept.
    for (int i = 0; i < 4; ++i) s->re[i] = s->im[i] = s->prob[i] = 0.0f;
    wf::normaliseRow(*s, out.data());
    CHECK(out[0] == 0.0f && out[2] == 0.0f && near(out[7], 0.5f));

    // Non-finite input never reaches the texture.
    s->prob[1] = NAN;
    s->re[0] = INFINITY;
    s->prob[0] = 1.0f;
    wf::normaliseRow(*s, out.data());
    for (int i = 0; i < 16; ++i) CHECK(std::isfinite(out[i]));

    // n is clamped to the texture width.
    s->n = qs::kMaxGrid + 100;
    CHECK(wf::normaliseRow(*s, out.data()) == wf::kTexWidth);
}

static void testRing() {
    CHECK(wf::advanceHead(0) == 1);
    CHECK(wf::advanceHead(wf::kRows - 1) == 0);
    CHECK(wf::rowForAge(10, 0) == 10);
    CHECK(wf::rowForAge(10, 3) == 7);
    CHECK(wf::rowForAge(2, 5) == wf::kRows - 3);
    CHECK(wf::rowForAge(0, wf::kRows - 1) == 1);

    // Push rows 0..299 the way renderOpenGL does: the row of age k is push number
    // (last - k), for every age the ring still holds.
    std::vector<int> ring(wf::kRows, -1);
    int head = wf::kRows - 1;  // value after a clear
    const int pushes = 300;
    for (int p = 0; p < pushes; ++p) {
        head = wf::advanceHead(head);
        ring[head] = p;
    }
    for (int age = 0; age < wf::kRows; ++age) CHECK(ring[wf::rowForAge(head, age)] == pushes - 1 - age);

    // The shader's float version: mod(head - age, rows) with GLSL's mod (x - y floor(x/y)).
    for (int age = 0; age < wf::kRows; ++age) {
        const float x = static_cast<float>(head - age), y = static_cast<float>(wf::kRows);
        const float glslMod = x - y * std::floor(x / y);
        CHECK(static_cast<int>(glslMod) == wf::rowForAge(head, age));
    }
}

static void testGeometry() {
    auto a = std::make_unique<qs::Snapshot>();
    auto b = std::make_unique<qs::Snapshot>();
    a->n = b->n = 512;
    a->xMin = b->xMin = -20;
    a->xMax = b->xMax = 19.921875;
    CHECK(wf::sameGeometry(*a, *b));
    b->xMax = 15.9375;
    CHECK(!wf::sameGeometry(*a, *b));
    b->xMax = a->xMax;
    b->n = 256;
    CHECK(!wf::sameGeometry(*a, *b));
}

int main() {
    testNormalise();
    testRing();
    testGeometry();
    if (failures == 0) std::printf("waterfall math: all checks passed\n");
    return failures == 0 ? 0 : 1;
}
