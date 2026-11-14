// Time history of the wavefunction, drawn with OpenGL.
//
// Each engine snapshot becomes one texture row: x across, newest at the top,
// older rows scrolling down. The texture is a ring of kRows rows of RGBA32F
// texels (Re psi, Im psi, |psi|^2, V), normalised per row on the message thread
// (see WaterfallMath.h). Only this component has an OpenGL context; the rest of
// the editor keeps the software renderer.
#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include <juce_opengl/juce_opengl.h>

#include <atomic>
#include <memory>
#include <vector>

#include "WaterfallMath.h"

class WaterfallComponent final : public juce::Component, private juce::OpenGLRenderer {
public:
    WaterfallComponent();
    ~WaterfallComponent() override;

    // Message thread: append a snapshot as the newest row. A snapshot on a
    // different grid (n, xMin or xMax) clears the history first. Idle snapshots
    // (no note sounding) are ignored, so the history holds still between notes.
    void pushSnapshot(const qs::Snapshot& snap);

    void paint(juce::Graphics&) override;
    void resized() override;

private:
    // OpenGLRenderer, all on the GL thread.
    void newOpenGLContextCreated() override;
    void renderOpenGL() override;
    void openGLContextClosing() override;

    void createGLObjects();
    void freeGLObjects();
    void updateModeButton();

    static constexpr int kQueueRows = 16;  // rows in flight between message and GL thread

    juce::OpenGLContext context_;
    juce::TextButton modeButton_;
    std::atomic<int> mode_{0};            // 0 = |psi|^2 heat map, 1 = phase (domain colouring)
    std::atomic<int> pixelWidth_{0}, pixelHeight_{0};
    std::atomic<bool> glFailed_{false};
    juce::String glError_;                // written by GL thread before glFailed_ is set

    // Message thread only.
    qs::Snapshot geometry_;               // n / xMin / xMax of the current history
    bool haveGeometry_ = false;
    std::vector<float> rowScratch_;

    // Shared hand-off, guarded by queueLock_. Neither side is the audio thread.
    juce::SpinLock queueLock_;
    std::vector<float> queue_;            // kQueueRows rows of kFloatsPerRow floats, a ring
    int queueStart_ = 0, queueCount_ = 0;
    int queueGridN_ = 0;
    bool queueClear_ = false;

    // GL thread only.
    std::vector<float> staging_;
    std::unique_ptr<juce::OpenGLShaderProgram> shader_;
    std::unique_ptr<juce::OpenGLShaderProgram::Attribute> position_;
    GLuint texture_ = 0, vao_ = 0, vbo_ = 0;
    int head_ = qsp::waterfall::kRows - 1;  // texture row holding the newest data
    int filled_ = 0;                        // rows of valid history
    int gridN_ = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(WaterfallComponent)
};
