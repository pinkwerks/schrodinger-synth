#include "WaterfallComponent.h"

#include <algorithm>
#include <cstring>

namespace {

namespace wf = qsp::waterfall;

// Written in GLSL 1.10 style and passed through OpenGLHelpers::translate*ToV3,
// which adds "#version 150" and maps attribute/varying/texture2D/gl_FragColor.
const char* const kVertexShader = R"(
attribute vec2 position;
varying vec2 uv;
void main()
{
    uv = position * 0.5 + 0.5;
    gl_Position = vec4 (position, 0.0, 1.0);
}
)";

const char* const kFragmentShader = R"(
uniform sampler2D field;   // RGBA = Re/|psi|max, Im/|psi|max, |psi|^2/max, V/vDisplayMax
uniform float rows;        // ring height
uniform float headRow;     // ring row holding the newest snapshot
uniform float filled;      // rows of valid history
uniform float gridN;       // grid points in use (texture columns 0..gridN-1)
uniform float texWidth;    // allocated texture width
uniform float mode;        // 0 = |psi|^2 heat map, 1 = phase
varying vec2 uv;

const vec3 background = vec3 (0.039, 0.051, 0.067);

// Inferno, piecewise linear through six stops.
vec3 heat (float t)
{
    t = clamp (t, 0.0, 1.0) * 5.0;
    vec3 c0 = vec3 (0.001, 0.000, 0.014);
    vec3 c1 = vec3 (0.258, 0.039, 0.406);
    vec3 c2 = vec3 (0.578, 0.148, 0.404);
    vec3 c3 = vec3 (0.865, 0.317, 0.226);
    vec3 c4 = vec3 (0.988, 0.645, 0.040);
    vec3 c5 = vec3 (0.988, 0.998, 0.645);
    if (t < 1.0) return mix (c0, c1, t);
    if (t < 2.0) return mix (c1, c2, t - 1.0);
    if (t < 3.0) return mix (c2, c3, t - 2.0);
    if (t < 4.0) return mix (c3, c4, t - 3.0);
    return mix (c4, c5, t - 4.0);
}

vec3 hsv2rgb (vec3 c)
{
    vec3 p = abs (fract (c.xxx + vec3 (0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix (vec3 (1.0), clamp (p - 1.0, 0.0, 1.0), c.y);
}

vec4 fetchCell (float column, float ty)
{
    return texture2D (field, vec2 ((column + 0.5) / texWidth, ty));
}

void main()
{
    // Newest row at the top; each row down is one snapshot older.
    float age = min (floor ((1.0 - uv.y) * rows), rows - 1.0);
    if (age >= filled)
    {
        gl_FragColor = vec4 (background, 1.0);
        return;
    }
    float ringRow = mod (headRow - age, rows);
    float ty = (ringRow + 0.5) / rows;

    // Same x mapping as the line plot: column i sits at i / (gridN - 1).
    float fx = clamp (uv.x, 0.0, 1.0) * (gridN - 1.0);
    float i0 = floor (fx);
    float i1 = min (i0 + 1.0, gridN - 1.0);
    vec4 s = mix (fetchCell (i0, ty), fetchCell (i1, ty), fx - i0);

    vec3 c;
    if (mode < 0.5)
    {
        c = heat (sqrt (clamp (s.b, 0.0, 1.0)));
    }
    else
    {
        float mag = clamp (length (s.rg), 0.0, 1.0);
        float hue = atan (s.g, s.r) / 6.2831853 + 0.5;
        c = hsv2rgb (vec3 (hue, 0.9, sqrt (mag)));
    }

    // Faint grey wash where V is high, so a moving potential shows as a moving band.
    float v = clamp (s.a, 0.0, 1.0);
    c = mix (c, vec3 (0.62), 0.28 * v);

    gl_FragColor = vec4 (c, 1.0);
}
)";

}  // namespace

//==============================================================================
WaterfallComponent::WaterfallComponent()
    : rowScratch_(static_cast<size_t>(wf::kFloatsPerRow), 0.0f),
      queue_(static_cast<size_t>(kQueueRows * wf::kFloatsPerRow), 0.0f),
      staging_(static_cast<size_t>(kQueueRows * wf::kFloatsPerRow), 0.0f) {
    modeButton_.setClickingTogglesState(false);
    modeButton_.onClick = [this] {
        mode_.store(mode_.load() == 0 ? 1 : 0);
        updateModeButton();
        context_.triggerRepaint();
    };
    updateModeButton();
    addAndMakeVisible(modeButton_);

    // Component painting stays on, so JUCE draws the button (and paint()) over
    // each GL frame; a sibling component would be hidden under the native GL window.
    context_.setPreferredVersion({3, 2});
    context_.setPreferredProfile(juce::OpenGLProfile::core);
    context_.setRenderer(this);
    context_.setContinuousRepainting(false);
    context_.attachTo(*this);
}

WaterfallComponent::~WaterfallComponent() {
    // Stops the GL thread (calling openGLContextClosing) before any member goes away.
    context_.detach();
}

void WaterfallComponent::updateModeButton() {
    modeButton_.setButtonText(mode_.load() == 0 ? "|psi|^2" : "phase");
    modeButton_.setTooltip("Waterfall shading: probability heat map or phase colouring");
}

void WaterfallComponent::resized() {
    modeButton_.setBounds(getWidth() - 70, 4, 66, 20);
    pixelWidth_.store(getWidth());
    pixelHeight_.store(getHeight());
}

void WaterfallComponent::paint(juce::Graphics& g) {
    // Drawn over the GL frame, so leave everything transparent except messages.
    if (glFailed_.load()) {
        g.fillAll(juce::Colour(0xff0a0d11));
        g.setColour(juce::Colours::orange);
        g.setFont(juce::FontOptions(13.0f));
        g.drawFittedText("OpenGL waterfall unavailable: " + glError_, getLocalBounds().reduced(8),
                         juce::Justification::centred, 3);
    } else if (!haveGeometry_) {
        g.setColour(juce::Colours::grey);
        g.setFont(juce::FontOptions(13.0f));
        g.drawText("History appears here while a note sounds", getLocalBounds(),
                   juce::Justification::centred);
    }
}

//==============================================================================
void WaterfallComponent::pushSnapshot(const qs::Snapshot& snap) {
    if (!snap.active || snap.n < 2) return;

    const bool clear = !haveGeometry_ || !wf::sameGeometry(geometry_, snap);
    if (clear) {
        const bool wasEmpty = !haveGeometry_;
        geometry_.n = snap.n;
        geometry_.xMin = snap.xMin;
        geometry_.xMax = snap.xMax;
        haveGeometry_ = true;
        if (wasEmpty) repaint();  // drop the placeholder text
    }

    const int n = wf::normaliseRow(snap, rowScratch_.data());
    {
        const juce::SpinLock::ScopedLockType lock(queueLock_);
        if (clear) {
            queueClear_ = true;
            queueGridN_ = n;
            queueStart_ = 0;
            queueCount_ = 0;
        }
        int slot;
        if (queueCount_ < kQueueRows) {
            slot = (queueStart_ + queueCount_++) % kQueueRows;
        } else {  // GL thread is behind: overwrite the oldest pending row
            slot = queueStart_;
            queueStart_ = (queueStart_ + 1) % kQueueRows;
        }
        std::memcpy(queue_.data() + static_cast<size_t>(slot) * wf::kFloatsPerRow, rowScratch_.data(),
                    static_cast<size_t>(n) * 4 * sizeof(float));
    }
    context_.triggerRepaint();
}

//==============================================================================
void WaterfallComponent::newOpenGLContextCreated() {
    freeGLObjects();
    createGLObjects();
}

void WaterfallComponent::openGLContextClosing() {
    freeGLObjects();
}

void WaterfallComponent::createGLObjects() {
    using namespace juce::gl;

    auto program = std::make_unique<juce::OpenGLShaderProgram>(context_);
    if (!program->addVertexShader(juce::OpenGLHelpers::translateVertexShaderToV3(kVertexShader)) ||
        !program->addFragmentShader(juce::OpenGLHelpers::translateFragmentShaderToV3(kFragmentShader)) ||
        !program->link()) {
        glError_ = program->getLastError().upToFirstOccurrenceOf("\n", false, false);
        DBG("Waterfall shader failed: " << program->getLastError());
        glFailed_.store(true);
        juce::MessageManager::callAsync([safe = juce::Component::SafePointer<WaterfallComponent>(this)] {
            if (safe != nullptr) safe->repaint();
        });
        return;
    }
    shader_ = std::move(program);
    position_ = std::make_unique<juce::OpenGLShaderProgram::Attribute>(*shader_, "position");

    // Ring texture, allocated at the largest grid. Its contents start undefined;
    // filled_ = 0 keeps the shader from showing any of it until rows arrive.
    glGenTextures(1, &texture_);
    glBindTexture(GL_TEXTURE_2D, texture_);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F, wf::kTexWidth, wf::kRows, 0, GL_RGBA, GL_FLOAT, nullptr);
    glBindTexture(GL_TEXTURE_2D, 0);

    // One full-rect quad. A core profile needs a vertex array object bound to draw.
    static const GLfloat quad[] = {-1.0f, -1.0f, 1.0f, -1.0f, -1.0f, 1.0f, 1.0f, 1.0f};
    glGenVertexArrays(1, &vao_);
    glBindVertexArray(vao_);
    glGenBuffers(1, &vbo_);
    glBindBuffer(GL_ARRAY_BUFFER, vbo_);
    glBufferData(GL_ARRAY_BUFFER, sizeof(quad), quad, GL_STATIC_DRAW);
    glEnableVertexAttribArray(position_->attributeID);
    glVertexAttribPointer(position_->attributeID, 2, GL_FLOAT, GL_FALSE, 0, nullptr);
    glBindVertexArray(0);
    glBindBuffer(GL_ARRAY_BUFFER, 0);

    head_ = wf::kRows - 1;
    filled_ = 0;
}

void WaterfallComponent::freeGLObjects() {
    using namespace juce::gl;
    if (texture_ != 0) glDeleteTextures(1, &texture_);
    if (vbo_ != 0) glDeleteBuffers(1, &vbo_);
    if (vao_ != 0) glDeleteVertexArrays(1, &vao_);
    texture_ = vbo_ = vao_ = 0;
    position_.reset();
    shader_.reset();
}

void WaterfallComponent::renderOpenGL() {
    using namespace juce::gl;

    // Take the pending rows, oldest first.
    int count = 0;
    bool clear = false;
    int gridN = 0;
    {
        const juce::SpinLock::ScopedLockType lock(queueLock_);
        clear = queueClear_;
        gridN = queueGridN_;
        count = queueCount_;
        for (int r = 0; r < count; ++r) {
            const int slot = (queueStart_ + r) % kQueueRows;
            std::memcpy(staging_.data() + static_cast<size_t>(r) * wf::kFloatsPerRow,
                        queue_.data() + static_cast<size_t>(slot) * wf::kFloatsPerRow,
                        static_cast<size_t>(gridN) * 4 * sizeof(float));
        }
        queueClear_ = false;
        queueStart_ = 0;
        queueCount_ = 0;
    }
    if (clear) {
        head_ = wf::kRows - 1;
        filled_ = 0;
    }
    gridN_ = gridN;

    const auto scale = static_cast<float>(context_.getRenderingScale());
    glViewport(0, 0, juce::roundToInt(scale * static_cast<float>(pixelWidth_.load())),
               juce::roundToInt(scale * static_cast<float>(pixelHeight_.load())));
    glDisable(GL_DEPTH_TEST);
    glDisable(GL_BLEND);
    glClearColor(0.039f, 0.051f, 0.067f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);

    if (shader_ == nullptr || texture_ == 0) return;

    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, texture_);
    for (int r = 0; r < count; ++r) {
        head_ = wf::advanceHead(head_);
        glTexSubImage2D(GL_TEXTURE_2D, 0, 0, head_, gridN_, 1, GL_RGBA, GL_FLOAT,
                        staging_.data() + static_cast<size_t>(r) * wf::kFloatsPerRow);
        filled_ = std::min(filled_ + 1, wf::kRows);
    }

    if (filled_ > 0 && gridN_ >= 2) {
        shader_->use();
        shader_->setUniform("field", static_cast<GLint>(0));
        shader_->setUniform("rows", static_cast<GLfloat>(wf::kRows));
        shader_->setUniform("headRow", static_cast<GLfloat>(head_));
        shader_->setUniform("filled", static_cast<GLfloat>(filled_));
        shader_->setUniform("gridN", static_cast<GLfloat>(gridN_));
        shader_->setUniform("texWidth", static_cast<GLfloat>(wf::kTexWidth));
        shader_->setUniform("mode", static_cast<GLfloat>(mode_.load()));

        glBindVertexArray(vao_);
        glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
        glBindVertexArray(0);
        glUseProgram(0);
    }
    glBindTexture(GL_TEXTURE_2D, 0);
}
