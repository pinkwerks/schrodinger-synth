#pragma once

#include <juce_audio_processors/juce_audio_processors.h>

#include <qs/engine.h>
#include <qs/poly.h>

#include <array>
#include <atomic>
#include <memory>
#include <mutex>
#include <vector>

#include "Parameters.h"
#include "TripleBuffer.h"

class SchrodingerAudioProcessor final : public juce::AudioProcessor {
public:
    static constexpr int kGridPoints = 512;

    SchrodingerAudioProcessor();
    ~SchrodingerAudioProcessor() override;

    void prepareToPlay(double sampleRate, int samplesPerBlock) override;
    void releaseResources() override;
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;

    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    using AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override;

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock& destData) override;
    void setStateInformation(const void* data, int sizeInBytes) override;

    // Presets: physics fields reset to the engine defaults, then the preset's values.
    // The LFO, gain and envelope are left as they are. Call from the message thread
    // (or, headless, from the thread that owns the processor).
    static const juce::StringArray& presetNames();
    void applyPreset(int index);
    // Random but playable settings (see the ranges in the .cpp).
    void randomize();

    // Blocks until the reference energy published to the audio thread was computed
    // from the current analysis-relevant parameters. Not for the audio thread.
    bool waitForAnalysis(int timeoutMs);

    // Current parameter values as engine params; lock-free.
    qs::Params currentParams() const noexcept { return reader_.read(); }

    // GUI side of the snapshot hand-off. Only one consumer (the editor) may call this.
    // Returns true and copies into `out` when a newer snapshot has been published.
    bool fetchSnapshot(qs::Snapshot& out);

    double referenceEnergy() const noexcept { return eRef_.load(std::memory_order_relaxed); }

    // Whether the latest analysis found a level the drive can reach (Drive to): +1 yes,
    // -1 no (off the spectrum, or forbidden by symmetry), 0 not analysed yet. For the editor.
    int drivePairState() const noexcept { return drivePair_.load(std::memory_order_relaxed); }

    // Voices producing sound, fading ones included. Reads audio-thread state: for the
    // headless render test, which calls it between processBlock() calls on one thread.
    int soundingVoices() const noexcept { return engine_.activeVoices(); }

    juce::AudioProcessorValueTreeState apvts;
    juce::MidiKeyboardState keyboardState;

private:
    class AnalysisThread;

    // One analysis result for the engine: setReferenceEnergy(eRef) and setDrive(from, to,
    // dipole). All 0 = not known (pending, or the analysis failed).
    struct AnalysisOut {
        double eRef = 0.0, driveFrom = 0.0, driveTo = 0.0, driveDipole = 0.0;
    };
    // A pair the drive can use. The engine's own test (qs::Engine::setDrive) scales its
    // threshold with the grid; this one only has to fall between a forbidden step's dipole
    // (about 1e-15) and an allowed one's (0.01 and up).
    static bool drivePairUsable(const AnalysisOut& r) noexcept {
        return r.driveDipole > 1.0e-5 && std::not_equal_to<double>{}(r.driveFrom, r.driveTo);
    }

    void renderRange(float* left, float* right, int from, int to) noexcept;
    void handleMidi(const juce::MidiMessage& m) noexcept;
    void handleMidiMono(const juce::MidiMessage& m) noexcept;
    void removeHeld(int note) noexcept;

    qsp::ParamReader reader_;
    // Every voice is allocated here, so changing Voices never allocates on the audio thread.
    qs::PolyEngine engine_{qs::kMaxVoices, kGridPoints};
    int polyphony_ = 1;  // last value passed to engine_.setPolyphony (PolyEngine starts mono)

    // Reference energy, written by the analysis thread, for referenceEnergy(). The audio
    // thread takes it, with the drive pair, from results_.
    std::atomic<double> eRef_{0.0};  // 0 = engine's classical estimate
    static_assert(std::atomic<double>::is_always_lock_free);
    std::atomic<int> drivePair_{0};  // drivePairState()

    // Analysis results, analysis thread -> audio thread; analysed_ is the audio thread's copy.
    std::unique_ptr<qsp::TripleBuffer<AnalysisOut>> results_;
    AnalysisOut analysed_;

    std::unique_ptr<AnalysisThread> analysis_;

    // Snapshot hand-off, audio thread -> editor.
    std::unique_ptr<qsp::TripleBuffer<qs::Snapshot>> snapshots_;
    int samplesPerSnapshot_ = 800;
    int samplesToSnapshot_ = 0;

    // Mono (Voices = Mono) last-note priority: held notes in press order, top = sounding.
    // Unused in poly, where PolyEngine tracks each key; cleared on a switch between mono
    // and poly, which makes PolyEngine forget its held keys.
    std::array<int, 128> held_{};
    int numHeld_ = 0;

    std::vector<float> scratch_;  // right channel for mono layouts
    int maxBlock_ = 0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(SchrodingerAudioProcessor)
};
