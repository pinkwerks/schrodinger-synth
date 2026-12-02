// Parameter IDs, ranges and the APVTS layout. One parameter per qs::Params field,
// whose ID is the field name, plus "voices", the polyphony (qs::PolyEngine::setPolyphony),
// which is not a Params field: ParamReader::polyphony() reads it.
#pragma once

#include <juce_audio_processors/juce_audio_processors.h>

#include <qs/engine.h>
#include <qs/poly.h>

#include <cmath>
#include <functional>

namespace qsp {

namespace id {
inline constexpr const char* potential = "potential";
inline constexpr const char* mapping = "mapping";
inline constexpr const char* output = "output";
inline constexpr const char* mass = "mass";
inline constexpr const char* depth = "depth";
inline constexpr const char* width = "width";
inline constexpr const char* boxWidth = "boxWidth";
inline constexpr const char* anharmonic = "anharmonic";
inline constexpr const char* field = "field";
inline constexpr const char* leak = "leak";
inline constexpr const char* lean = "lean";
inline constexpr const char* packetPos = "packetPos";
inline constexpr const char* momentum = "momentum";
inline constexpr const char* packetWidth = "packetWidth";
inline constexpr const char* probePos = "probePos";
inline constexpr const char* scanSpeed = "scanSpeed";
inline constexpr const char* lfoTarget = "lfoTarget";
inline constexpr const char* lfoRate = "lfoRate";
inline constexpr const char* lfoAmount = "lfoAmount";
inline constexpr const char* lfoSync = "lfoSync";
inline constexpr const char* lfoRatio = "lfoRatio";
inline constexpr const char* lfo2Target = "lfo2Target";
inline constexpr const char* lfo2Rate = "lfo2Rate";
inline constexpr const char* lfo2Amount = "lfo2Amount";
inline constexpr const char* lfo2Sync = "lfo2Sync";
inline constexpr const char* lfo2Ratio = "lfo2Ratio";
inline constexpr const char* gain = "gain";
inline constexpr const char* attack = "attack";
inline constexpr const char* decay = "decay";
inline constexpr const char* sustain = "sustain";
inline constexpr const char* release = "release";
inline constexpr const char* voices = "voices";
inline constexpr const char* barriers = "barriers";
inline constexpr const char* driveAmount = "driveAmount";
inline constexpr const char* driveStep = "driveStep";
inline constexpr const char* probeFollow = "probeFollow";
inline constexpr const char* probeWidth = "probeWidth";
}  // namespace id

inline const juce::StringArray& potentialChoices() {
    static const juce::StringArray c{"Harmonic", "Square well", "Double well", "Barrier box"};
    return c;
}
inline const juce::StringArray& mappingChoices() {
    static const juce::StringArray c{"Probe", "Scan"};
    return c;
}
inline const juce::StringArray& outputChoices() {
    static const juce::StringArray c{"Re / Im", "Prob", "Mono", "Position", "Direction"};
    return c;
}
inline const juce::StringArray& probeFollowChoices() {
    static const juce::StringArray c{"Fixed", "Follow packet"};
    return c;
}

// Drive to (qs::Params::driveStep): the level the drive links to the main one, counted up
// or down the spectrum. A choice list; the parameter holds the index, the engine the step.
inline constexpr int kDriveSteps[] = {1, -1, 2, -2, 3, -3};
inline constexpr int kNumDriveSteps = static_cast<int>(sizeof(kDriveSteps) / sizeof(kDriveSteps[0]));
inline const juce::StringArray& driveStepChoices() {
    static const juce::StringArray c{"1 up", "1 down", "2 up", "2 down", "3 up", "3 down"};
    jassert(c.size() == kNumDriveSteps);
    return c;
}
inline int driveStepIndex(int step) {
    for (int i = 0; i < kNumDriveSteps; ++i)
        if (kDriveSteps[i] == step) return i;
    return 0;
}
// The parameters' defaults: the engine's defaults with the Barrier box preset on top
// (the same values as PluginProcessor::applyPreset's "Barrier box"). The engine keeps
// its own defaults, which its tests and the numpy reference are anchored to.
inline qs::Params uiDefaults() {
    qs::Params d;
    d.potential = qs::Potential::BarrierBox;
    d.mapping = qs::Mapping::Scan;
    d.output = qs::Output::ReIm;
    d.depth = 2.2;
    d.width = 3.0;
    d.packetPos = -8.0;
    d.momentum = 2.0;
    d.packetWidth = 1.5;
    d.scanSpeed = 4.0;
    return d;
}

// Voices: index 0 is Mono (one voice, last-note-priority legato), index i is i + 1 voices.
inline const juce::StringArray& voicesChoices() {
    static const juce::StringArray c{"Mono", "2", "3", "4", "5", "6", "7", "8"};
    jassert(c.size() == qs::kMaxVoices);
    return c;
}
inline constexpr int kDefaultVoicesIndex = qs::kMaxVoices - 1;  // 8 voices

// The LFO targets offered, in menu order: qs::LfoTarget's order without Gain. The LFOs move
// the physics, the packet and the read-out, not the output level (the engine's
// LfoTarget::Gain stays, unused). The parameter holds the menu index; lfoTargetAt maps it to
// the engine's target, so Drive (index 15) reads as LfoTarget::DriveAmount (16).
inline constexpr qs::LfoTarget kLfoTargets[] = {
    qs::LfoTarget::Depth,     qs::LfoTarget::Width,      qs::LfoTarget::Shift,     qs::LfoTarget::Tilt,
    qs::LfoTarget::Mass,      qs::LfoTarget::BoxWidth,   qs::LfoTarget::Anharmonic, qs::LfoTarget::Field,
    qs::LfoTarget::Leak,      qs::LfoTarget::Lean,       qs::LfoTarget::ProbePos,  qs::LfoTarget::ScanSpeed,
    qs::LfoTarget::PacketPos, qs::LfoTarget::Momentum,   qs::LfoTarget::PacketWidth, qs::LfoTarget::DriveAmount,
    qs::LfoTarget::ProbeWidth};
inline constexpr int kNumLfoTargets = static_cast<int>(sizeof(kLfoTargets) / sizeof(kLfoTargets[0]));
inline const juce::StringArray& lfoTargetChoices() {
    static const juce::StringArray c{"Depth", "Width", "Shift", "Tilt", "Mass", "Box width", "Anharmonic", "Field",
                                     "Leak", "Stretch", "Probe pos", "Scan speed", "Packet pos", "Momentum",
                                     "Packet width", "Drive", "Probe width"};
    jassert(c.size() == kNumLfoTargets);
    return c;
}
inline qs::LfoTarget lfoTargetAt(int index) { return kLfoTargets[juce::jlimit(0, kNumLfoTargets - 1, index)]; }
// The menu index of an engine target; 0 (Depth) for one not offered (Gain).
inline int lfoTargetIndex(qs::LfoTarget t) {
    for (int i = 0; i < kNumLfoTargets; ++i)
        if (kLfoTargets[i] == t) return i;
    return 0;
}

// Synced-LFO ratios (LFO frequency / note frequency). A choice list rather than a
// float, so the musically useful ratios (1/2, 1, 3/2, 2, 3, 4 ...) are single
// steps and automation lands on them exactly.
inline constexpr double kLfoRatios[] = {0.25, 1.0 / 3.0, 0.5, 2.0 / 3.0, 0.75, 1.0, 1.25, 4.0 / 3.0,
                                        1.5,  2.0,       2.5, 3.0,       4.0,  5.0, 6.0,  8.0};
inline constexpr int kNumLfoRatios = static_cast<int>(sizeof(kLfoRatios) / sizeof(kLfoRatios[0]));
inline const juce::StringArray& lfoRatioChoices() {
    static const juce::StringArray c{"x 1/4", "x 1/3", "x 1/2", "x 2/3", "x 3/4", "x 1",
                                     "x 5/4", "x 4/3", "x 3/2", "x 2",   "x 5/2", "x 3",
                                     "x 4",   "x 5",   "x 6",   "x 8"};
    jassert(c.size() == kNumLfoRatios);
    return c;
}
inline int lfoRatioIndex(double ratio) {
    int best = 0;
    for (int i = 1; i < kNumLfoRatios; ++i)
        if (std::abs(kLfoRatios[i] - ratio) < std::abs(kLfoRatios[best] - ratio)) best = i;
    return best;
}

inline juce::NormalisableRange<float> skewedRange(float lo, float hi, float centre) {
    juce::NormalisableRange<float> r{lo, hi};
    r.setSkewForCentre(centre);
    return r;
}

inline juce::AudioProcessorValueTreeState::ParameterLayout createLayout() {
    using juce::AudioParameterBool;
    using juce::AudioParameterChoice;
    using juce::AudioParameterFloat;
    using juce::AudioParameterFloatAttributes;
    using juce::NormalisableRange;
    using juce::ParameterID;

    const qs::Params d = uiDefaults();  // the Barrier box, not the engine's own defaults
    auto f = [](const char* pid, const char* name, NormalisableRange<float> range, double def,
                const char* label = "") {
        return std::make_unique<AudioParameterFloat>(
            ParameterID{pid, 1}, name, range, static_cast<float>(def),
            AudioParameterFloatAttributes().withLabel(label).withStringFromValueFunction(
                [](float v, int) { return juce::String(v, std::abs(v) < 10.0f ? 3 : 2); }));
    };
    auto c = [](const char* pid, const char* name, const juce::StringArray& choices, int def) {
        return std::make_unique<AudioParameterChoice>(ParameterID{pid, 1}, name, choices, def);
    };

    auto b = [](const char* pid, const char* name, bool def) {
        return std::make_unique<AudioParameterBool>(ParameterID{pid, 1}, name, def);
    };
    auto i = [](const char* pid, const char* name, int lo, int hi, int def) {
        return std::make_unique<juce::AudioParameterInt>(ParameterID{pid, 1}, name, lo, hi, def);
    };

    juce::AudioProcessorValueTreeState::ParameterLayout layout;
    layout.add(c(id::potential, "Potential", potentialChoices(), static_cast<int>(d.potential)),
               c(id::mapping, "Mapping", mappingChoices(), static_cast<int>(d.mapping)),
               c(id::output, "Output", outputChoices(), static_cast<int>(d.output)),
               f(id::mass, "Mass", skewedRange(0.05f, 5.0f, 1.0f), d.mass),
               f(id::depth, "Depth", skewedRange(0.1f, 50.0f, 5.0f), d.depth),
               f(id::width, "Width", {0.5f, 14.0f}, d.width),
               f(id::boxWidth, "Box width", {6.0f, 30.0f}, d.boxWidth),
               f(id::anharmonic, "Anharmonic", skewedRange(0.0f, 0.1f, 0.01f), d.anharmonic),
               f(id::field, "Field", {-1.0f, 1.0f}, d.field),
               f(id::leak, "Leak", {0.0f, 1.0f}, d.leak),
               f(id::lean, "Stretch", {-1.0f, 1.0f}, d.lean),
               f(id::packetPos, "Packet pos", {-12.0f, 12.0f}, d.packetPos),
               f(id::momentum, "Momentum", {-6.0f, 6.0f}, d.momentum),
               f(id::packetWidth, "Packet width", {0.2f, 3.0f}, d.packetWidth),
               f(id::probePos, "Probe pos", {-12.0f, 12.0f}, d.probePos),
               f(id::scanSpeed, "Scan speed", skewedRange(0.1f, 40.0f, 4.0f), d.scanSpeed),
               c(id::lfoTarget, "LFO 1 target", lfoTargetChoices(), lfoTargetIndex(d.lfoTarget)),
               f(id::lfoRate, "LFO 1 rate", skewedRange(0.01f, 20.0f, 1.0f), d.lfoRate, "Hz"),
               f(id::lfoAmount, "LFO 1 amount", {0.0f, 1.0f}, d.lfoAmount),
               b(id::lfoSync, "LFO 1 sync", d.lfoSync),
               c(id::lfoRatio, "LFO 1 ratio", lfoRatioChoices(), lfoRatioIndex(d.lfoRatio)),
               c(id::lfo2Target, "LFO 2 target", lfoTargetChoices(), lfoTargetIndex(d.lfo2Target)),
               f(id::lfo2Rate, "LFO 2 rate", skewedRange(0.01f, 20.0f, 1.0f), d.lfo2Rate, "Hz"),
               f(id::lfo2Amount, "LFO 2 amount", {0.0f, 1.0f}, d.lfo2Amount),
               b(id::lfo2Sync, "LFO 2 sync", d.lfo2Sync),
               c(id::lfo2Ratio, "LFO 2 ratio", lfoRatioChoices(), lfoRatioIndex(d.lfo2Ratio)),
               f(id::gain, "Gain", {0.0f, 1.0f}, d.gain),
               f(id::attack, "Attack", skewedRange(0.001f, 5.0f, 0.1f), d.attack, "s"),
               f(id::decay, "Decay", skewedRange(0.001f, 5.0f, 0.3f), d.decay, "s"),
               f(id::sustain, "Sustain", {0.0f, 1.0f}, d.sustain),
               f(id::release, "Release", skewedRange(0.001f, 10.0f, 0.5f), d.release, "s"),
               c(id::voices, "Voices", voicesChoices(), kDefaultVoicesIndex),
               // appended after the rest, so the host's parameter indices stay as they were
               i(id::barriers, "Barriers", 1, 8, d.barriers),
               f(id::driveAmount, "Drive", skewedRange(0.0f, 1.0f, 0.05f), d.driveAmount),
               c(id::driveStep, "Drive to", driveStepChoices(), driveStepIndex(d.driveStep)),
               c(id::probeFollow, "Probe point", probeFollowChoices(), d.probeFollow),
               f(id::probeWidth, "Probe width", skewedRange(0.0f, 6.0f, 1.5f), d.probeWidth));
    return layout;
}

// Raw atomics for every parameter, looked up once. Reading them is lock-free, so
// read() is safe on the audio thread and on the analysis thread.
class ParamReader {
public:
    explicit ParamReader(const juce::AudioProcessorValueTreeState& s)
        : potential(get(s, id::potential)), mapping(get(s, id::mapping)), output(get(s, id::output)),
          mass(get(s, id::mass)), depth(get(s, id::depth)), width(get(s, id::width)), boxWidth(get(s, id::boxWidth)), anharmonic(get(s, id::anharmonic)), field(get(s, id::field)), leak(get(s, id::leak)), lean(get(s, id::lean)),
          packetPos(get(s, id::packetPos)), momentum(get(s, id::momentum)),
          packetWidth(get(s, id::packetWidth)), probePos(get(s, id::probePos)),
          scanSpeed(get(s, id::scanSpeed)), lfoTarget(get(s, id::lfoTarget)),
          lfoRate(get(s, id::lfoRate)), lfoAmount(get(s, id::lfoAmount)),
          lfoSync(get(s, id::lfoSync)), lfoRatio(get(s, id::lfoRatio)),
          lfo2Target(get(s, id::lfo2Target)), lfo2Rate(get(s, id::lfo2Rate)),
          lfo2Amount(get(s, id::lfo2Amount)), lfo2Sync(get(s, id::lfo2Sync)),
          lfo2Ratio(get(s, id::lfo2Ratio)), gain(get(s, id::gain)),
          attack(get(s, id::attack)), decay(get(s, id::decay)), sustain(get(s, id::sustain)),
          release(get(s, id::release)), voices(get(s, id::voices)), barriers(get(s, id::barriers)),
          driveAmount(get(s, id::driveAmount)), driveStep(get(s, id::driveStep)),
          probeFollow(get(s, id::probeFollow)), probeWidth(get(s, id::probeWidth)) {}

    // The Voices parameter as a PolyEngine polyphony: 1 (Mono) .. qs::kMaxVoices.
    int polyphony() const noexcept { return index(*voices, qs::kMaxVoices - 1) + 1; }

    qs::Params read() const noexcept {
        qs::Params p;
        p.potential = static_cast<qs::Potential>(index(*potential, 3));
        p.mapping = static_cast<qs::Mapping>(index(*mapping, 1));
        p.output = static_cast<qs::Output>(index(*output, static_cast<int>(qs::Output::Direction)));
        p.mass = mass->load();
        p.depth = depth->load();
        p.width = width->load();
        p.boxWidth = boxWidth->load();
        p.anharmonic = anharmonic->load();
        p.field = field->load();
        p.leak = leak->load();
        p.lean = lean->load();
        p.packetPos = packetPos->load();
        p.momentum = momentum->load();
        p.packetWidth = packetWidth->load();
        p.probePos = probePos->load();
        p.scanSpeed = scanSpeed->load();
        p.lfoTarget = lfoTargetAt(index(*lfoTarget, kNumLfoTargets - 1));
        p.lfoRate = lfoRate->load();
        p.lfoAmount = lfoAmount->load();
        p.lfoSync = lfoSync->load() >= 0.5f;
        p.lfoRatio = kLfoRatios[index(*lfoRatio, kNumLfoRatios - 1)];
        p.lfo2Target = lfoTargetAt(index(*lfo2Target, kNumLfoTargets - 1));
        p.lfo2Rate = lfo2Rate->load();
        p.lfo2Amount = lfo2Amount->load();
        p.lfo2Sync = lfo2Sync->load() >= 0.5f;
        p.lfo2Ratio = kLfoRatios[index(*lfo2Ratio, kNumLfoRatios - 1)];
        p.gain = gain->load();
        p.attack = attack->load();
        p.decay = decay->load();
        p.sustain = sustain->load();
        p.release = release->load();
        p.barriers = juce::jlimit(1, 8, static_cast<int>(std::lround(barriers->load())));
        p.driveAmount = driveAmount->load();
        p.driveStep = kDriveSteps[index(*driveStep, kNumDriveSteps - 1)];
        p.probeFollow = index(*probeFollow, 1);
        p.probeWidth = probeWidth->load();
        return p;
    }

private:
    static std::atomic<float>* get(const juce::AudioProcessorValueTreeState& s, const char* pid) {
        auto* a = s.getRawParameterValue(pid);
        jassert(a != nullptr);
        return a;
    }
    static int index(const std::atomic<float>& a, int maxIndex) noexcept {
        return juce::jlimit(0, maxIndex, static_cast<int>(std::lround(a.load())));
    }

    std::atomic<float>*potential, *mapping, *output, *mass, *depth, *width, *boxWidth, *anharmonic, *field, *leak, *lean, *packetPos, *momentum,
        *packetWidth, *probePos, *scanSpeed, *lfoTarget, *lfoRate, *lfoAmount, *lfoSync, *lfoRatio,
        *lfo2Target, *lfo2Rate, *lfo2Amount, *lfo2Sync, *lfo2Ratio, *gain, *attack,
        *decay, *sustain, *release, *voices, *barriers, *driveAmount, *driveStep, *probeFollow, *probeWidth;
};

// True when two parameter sets give the same analyse() result: everything except
// probePos, scanSpeed, the LFO, gain, the envelope, driveAmount, probeFollow and probeWidth.
inline bool sameAnalysisInputs(const qs::Params& a, const qs::Params& b) noexcept {
    // Exact comparison on purpose: any change at all means a new analysis.
    const std::equal_to<qs::real> eq;
    return a.potential == b.potential && a.mapping == b.mapping && a.output == b.output &&
           eq(a.mass, b.mass) && eq(a.depth, b.depth) && eq(a.width, b.width) && eq(a.boxWidth, b.boxWidth) && eq(a.anharmonic, b.anharmonic) && eq(a.field, b.field) && eq(a.lean, b.lean) &&
           eq(a.packetPos, b.packetPos) && eq(a.momentum, b.momentum) &&
           eq(a.packetWidth, b.packetWidth) && a.barriers == b.barriers && a.driveStep == b.driveStep;
}

}  // namespace qsp
