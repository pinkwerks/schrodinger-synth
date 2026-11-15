#include "PluginProcessor.h"

#include "PluginEditor.h"

#include <cmath>
#include <map>
#include <string>

//==============================================================================
// Reference-energy analysis, off the audio thread.
//
// The thread polls the parameter atomics every kPollMs (polling rather than a
// listener-driven wake-up, because parameterChanged() can arrive on the audio
// thread, where signalling an event would take a lock). When the
// analysis-relevant inputs differ from the last analysed set and have then held
// still for kDebounceMs, it runs qs::Engine::analyse() and publishes the result:
// eRef and the drive's level pair as one set through a triple buffer, which the audio
// thread reads at every block start, and eRef again through the processor's
// std::atomic<double> for referenceEnergy(). The first analysis, at startup, is not
// debounced.
class SchrodingerAudioProcessor::AnalysisThread final : public juce::Thread {
public:
    AnalysisThread(const qsp::ParamReader& reader, std::atomic<double>& eRefOut,
                   qsp::TripleBuffer<AnalysisOut>& resultsOut, std::atomic<int>& drivePairOut)
        : juce::Thread("qs reference energy"), reader_(reader), eRefOut_(eRefOut),
          resultsOut_(resultsOut), drivePairOut_(drivePairOut) {}

    ~AnalysisThread() override { stopThread(kStopTimeoutMs); }

    // True when the published eRef came from inputs equal to `p`'s.
    bool isCurrentFor(const qs::Params& p) const {
        std::lock_guard<std::mutex> lock(mutex_);
        return haveAnalysed_ && qsp::sameAnalysisInputs(p, analysed_);
    }

private:
    static constexpr int kPollMs = 15;
    static constexpr double kDebounceMs = 150.0;
    static constexpr int kStopTimeoutMs = 10000;  // > worst-case analyse()

    void run() override {
        bool havePending = false;
        qs::Params pending;
        double pendingSince = 0.0;

        while (!threadShouldExit()) {
            const double now = juce::Time::getMillisecondCounterHiRes();
            const qs::Params p = reader_.read();

            bool first = false;
            bool needed = false;
            {
                std::lock_guard<std::mutex> lock(mutex_);
                first = !haveAnalysed_;
                needed = first || !qsp::sameAnalysisInputs(p, analysed_);
            }

            if (!needed) {
                // Back to the analysed inputs while a 0 was published for a pending
                // change: that result is current again (web/analysis.js does the same).
                if (havePending) publish(last_, true);
                havePending = false;
                wait(kPollMs);
                continue;
            }

            if (!havePending || !qsp::sameAnalysisInputs(p, pending)) {
                pending = p;
                pendingSince = now;
                havePending = true;
                // The published eRef belongs to other parameters now: until the new
                // analysis lands, let the engine use its classical estimate.
                if (!first) publish(AnalysisOut{}, false);
            }

            if (first || now - pendingSince >= kDebounceMs) {
                last_ = analyse(pending);
                publish(last_, true);
                {
                    std::lock_guard<std::mutex> lock(mutex_);
                    analysed_ = pending;
                    haveAnalysed_ = true;
                }
                havePending = false;
                continue;  // re-read at once: the parameters may have moved meanwhile
            }

            wait(kPollMs);
        }
    }

    // eRef 0 tells the engine to use its classical estimate; a pair of zeros, that no
    // pair the engine would drive is known.
    static AnalysisOut analyse(const qs::Params& p) {
        AnalysisOut out;
        try {
            const qs::Analysis a = qs::Engine::analyse(p, kGridPoints);
            if (a.valid && std::isfinite(a.eRef) && a.eRef > 0.0) out.eRef = a.eRef;
            if (a.valid && a.driveValid) {
                out.driveFrom = a.driveFrom;
                out.driveTo = a.driveTo;
                out.driveDipole = a.driveDipole;
            }
        } catch (const std::exception&) {
        }
        return out;
    }

    // Both hand-offs, before the caller records the analysed inputs, so that
    // waitForAnalysis() returning means the result is visible to the audio thread.
    // `analysed`: r is an analysis result (false: the zeros published while one is pending).
    void publish(const AnalysisOut& r, bool analysed) {
        resultsOut_.writeSlot() = r;
        resultsOut_.publish();
        eRefOut_.store(r.eRef, std::memory_order_relaxed);
        // the editor's "Drive to" dimming keeps its last state while an analysis is pending
        if (analysed) drivePairOut_.store(drivePairUsable(r) ? 1 : -1, std::memory_order_relaxed);
    }

    const qsp::ParamReader& reader_;
    std::atomic<double>& eRefOut_;
    qsp::TripleBuffer<AnalysisOut>& resultsOut_;
    std::atomic<int>& drivePairOut_;

    mutable std::mutex mutex_;  // analysis thread vs. waitForAnalysis(); never the audio thread
    qs::Params analysed_;
    bool haveAnalysed_ = false;
    AnalysisOut last_;  // the result published for analysed_ (thread-local to run())
};

//==============================================================================
SchrodingerAudioProcessor::SchrodingerAudioProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "SchrodingerSynth", qsp::createLayout()),
      reader_(apvts),
      results_(std::make_unique<qsp::TripleBuffer<AnalysisOut>>()),
      snapshots_(std::make_unique<qsp::TripleBuffer<qs::Snapshot>>()) {
    // A fresh instance starts on the Barrier box preset (a host restoring a saved
    // state overrides it); before the analysis thread starts, so it analyses this.
    applyPreset(presetNames().indexOf("Barrier box"));
    analysis_ = std::make_unique<AnalysisThread>(reader_, eRef_, *results_, drivePair_);
    analysis_->startThread();
}

SchrodingerAudioProcessor::~SchrodingerAudioProcessor() {
    analysis_.reset();  // joins before reader_ and eRef_ go away
}

//==============================================================================
void SchrodingerAudioProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
    maxBlock_ = juce::jmax(1, samplesPerBlock);
    engine_.prepare(sampleRate, maxBlock_);
    scratch_.assign(static_cast<size_t>(maxBlock_), 0.0f);
    samplesPerSnapshot_ = juce::jmax(1, static_cast<int>(std::ceil(sampleRate / 60.0)));
    samplesToSnapshot_ = 0;
    numHeld_ = 0;
    keyboardState.reset();
}

void SchrodingerAudioProcessor::releaseResources() {}

bool SchrodingerAudioProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    const auto& out = layouts.getMainOutputChannelSet();
    if (out != juce::AudioChannelSet::mono() && out != juce::AudioChannelSet::stereo()) return false;
    return layouts.getMainInputChannelSet().isDisabled();
}

double SchrodingerAudioProcessor::getTailLengthSeconds() const {
    return reader_.read().release;
}

//==============================================================================
void SchrodingerAudioProcessor::processBlock(juce::AudioBuffer<float>& buffer,
                                             juce::MidiBuffer& midi) {
    juce::ScopedNoDenormals noDenormals;
    const int numSamples = buffer.getNumSamples();
    const int numChannels = buffer.getNumChannels();

    keyboardState.processNextMidiBuffer(midi, 0, numSamples, true);

    if (numChannels == 0 || maxBlock_ == 0) {
        buffer.clear();
        return;
    }

    // Voices. A switch between mono and poly fades every voice out and forgets the held
    // keys, so the mono key stack starts empty: a stale entry would turn the next mono
    // noteOn into a legato setPitch on a voice that no longer sounds.
    const int polyphony = reader_.polyphony();
    if (polyphony != polyphony_) {
        if ((polyphony == 1) != (polyphony_ == 1)) numHeld_ = 0;
        engine_.setPolyphony(polyphony);
        polyphony_ = polyphony;
    }

    const qs::Params params = reader_.read();
    engine_.setParams(params);
    if (results_->update()) analysed_ = results_->readSlot();
    engine_.setReferenceEnergy(analysed_.eRef);
    engine_.setDrive(analysed_.driveFrom, analysed_.driveTo, analysed_.driveDipole);

    float* left = buffer.getWritePointer(0);
    float* right = numChannels > 1 ? buffer.getWritePointer(1) : nullptr;
    // A mono bus hears the average of the two channels for the outputs whose right channel
    // is half the picture (Position's right ear, Direction's right-moving part); the others
    // keep their left channel, as before.
    downmix_ = right == nullptr && (params.output == qs::Output::Position || params.output == qs::Output::Direction);

    // Sample-accurate MIDI: render up to each event, then apply it.
    int pos = 0;
    for (const auto metadata : midi) {
        if (metadata.numBytes > 3) continue;  // sysex: unused, and copying it would allocate
        const int at = juce::jlimit(pos, numSamples, metadata.samplePosition);
        renderRange(left, right, pos, at);
        pos = at;
        handleMidi(metadata.getMessage());
    }
    renderRange(left, right, pos, numSamples);

    for (int ch = 2; ch < numChannels; ++ch) buffer.clear(ch, 0, numSamples);

    samplesToSnapshot_ -= numSamples;
    if (samplesToSnapshot_ <= 0) {
        engine_.snapshot(snapshots_->writeSlot());
        snapshots_->publish();
        samplesToSnapshot_ += samplesPerSnapshot_;
        if (samplesToSnapshot_ <= 0) samplesToSnapshot_ = samplesPerSnapshot_;
    }
}

// The engine was prepared for maxBlock_ samples. PolyEngine chunks longer blocks
// itself in poly but passes mono straight to its Engine, so hosts that send more are
// served in chunks here. A mono layout renders the right channel into scratch_ and, for
// Position and Direction (downmix_), averages it into the left.
void SchrodingerAudioProcessor::renderRange(float* left, float* right, int from, int to) noexcept {
    while (from < to) {
        const int n = juce::jmin(to - from, maxBlock_);
        engine_.process(left + from, right != nullptr ? right + from : scratch_.data(), n);
        if (right == nullptr && downmix_)
            for (int k = 0; k < n; ++k) left[from + k] = 0.5f * (left[from + k] + scratch_[static_cast<size_t>(k)]);
        from += n;
    }
}

void SchrodingerAudioProcessor::removeHeld(int note) noexcept {
    int w = 0;
    for (int r = 0; r < numHeld_; ++r)
        if (held_[static_cast<size_t>(r)] != note) held_[static_cast<size_t>(w++)] = held_[static_cast<size_t>(r)];
    numHeld_ = w;
}

// Poly: each key gets its own voice (qs/poly.h picks it, stealing when all are busy).
// Mono: handleMidiMono, the last-note-priority legato.
void SchrodingerAudioProcessor::handleMidi(const juce::MidiMessage& m) noexcept {
    if (polyphony_ == 1) {
        handleMidiMono(m);
        return;
    }
    if (m.isNoteOn()) {
        const int note = m.getNoteNumber();
        engine_.noteOn(note, juce::MidiMessage::getMidiNoteInHertz(note), m.getFloatVelocity());
    } else if (m.isNoteOff()) {
        engine_.noteOff(m.getNoteNumber());
    } else if (m.isAllNotesOff() || m.isAllSoundOff()) {
        engine_.allNotesOff();
    }
}

void SchrodingerAudioProcessor::handleMidiMono(const juce::MidiMessage& m) noexcept {
    if (m.isNoteOn()) {
        const int note = m.getNoteNumber();
        const bool wasIdle = numHeld_ == 0;
        removeHeld(note);
        held_[static_cast<size_t>(numHeld_++)] = note;
        const double hz = juce::MidiMessage::getMidiNoteInHertz(note);
        if (wasIdle)
            engine_.noteOn(note, hz, m.getFloatVelocity());
        else
            engine_.setPitch(hz);  // legato
    } else if (m.isNoteOff()) {
        const int note = m.getNoteNumber();
        if (numHeld_ == 0) return;
        const bool wasSounding = held_[static_cast<size_t>(numHeld_ - 1)] == note;
        const int before = numHeld_;
        removeHeld(note);
        if (numHeld_ == before) return;  // not held
        if (numHeld_ == 0)
            engine_.noteOff(note);
        else if (wasSounding)
            engine_.setPitch(juce::MidiMessage::getMidiNoteInHertz(held_[static_cast<size_t>(numHeld_ - 1)]));
    } else if (m.isAllNotesOff() || m.isAllSoundOff()) {
        if (numHeld_ > 0) {
            numHeld_ = 0;
            engine_.allNotesOff();
        }
    }
}

//==============================================================================
bool SchrodingerAudioProcessor::fetchSnapshot(qs::Snapshot& out) {
    if (!snapshots_->update()) return false;
    out = snapshots_->readSlot();
    return true;
}

bool SchrodingerAudioProcessor::waitForAnalysis(int timeoutMs) {
    const auto deadline = juce::Time::getMillisecondCounterHiRes() + timeoutMs;
    while (!analysis_->isCurrentFor(reader_.read())) {
        if (juce::Time::getMillisecondCounterHiRes() > deadline) return false;
        juce::Thread::sleep(5);
    }
    return true;
}

//==============================================================================
const juce::StringArray& SchrodingerAudioProcessor::presetNames() {
    static const juce::StringArray names{"Harmonic", "Square well", "Double well", "Barrier box",
                                         "Lattice",  "Rabi",        "Tunnel pan",  "Split",
                                         "Follow"};
    return names;
}

void SchrodingerAudioProcessor::randomize() {
    namespace id = qsp::id;
    auto& rng = juce::Random::getSystemRandom();
    auto uni = [&](float lo, float hi) { return lo + (hi - lo) * rng.nextFloat(); };
    auto logUni = [&](float lo, float hi) { return lo * std::pow(hi / lo, rng.nextFloat()); };
    auto pick = [&](int n) { return static_cast<float>(rng.nextInt(n)); };
    std::map<std::string, float> v{
        // free over the useful part of their ranges
        {id::potential, pick(4)}, {id::mapping, pick(2)}, {id::output, pick(5)},
        {id::mass, logUni(0.1f, 3.0f)}, {id::depth, logUni(0.5f, 30.0f)}, {id::width, uni(0.5f, 12.0f)},
        {id::boxWidth, uni(8.0f, 30.0f)}, {id::anharmonic, rng.nextFloat() < 0.5f ? 0.0f : logUni(0.001f, 0.05f)},
        {id::field, rng.nextFloat() < 0.5f ? 0.0f : uni(-0.5f, 0.5f)}, {id::lean, uni(-1.0f, 1.0f)},
        {id::packetPos, uni(-6.0f, 6.0f)}, {id::momentum, uni(-3.0f, 3.0f)}, {id::packetWidth, uni(0.3f, 2.0f)},
        {id::probePos, uni(-4.0f, 4.0f)}, {id::scanSpeed, logUni(0.5f, 20.0f)},
        {id::barriers, rng.nextFloat() < 0.5f ? 1.0f : static_cast<float>(2 + rng.nextInt(7))},
        {id::driveAmount, rng.nextFloat() < 0.7f ? 0.0f : logUni(0.01f, 0.2f)}, {id::driveStep, pick(qsp::kNumDriveSteps)},
        {id::probeFollow, rng.nextFloat() < 0.3f ? 1.0f : 0.0f},
        {id::probeWidth, rng.nextFloat() < 0.6f ? 0.0f : uni(0.5f, 3.0f)},
        {id::lfoTarget, pick(qs::kLfoTargetCount)}, {id::lfoAmount, uni(0.0f, 0.6f)},
        {id::lfoRate, logUni(0.05f, 8.0f)}, {id::lfoSync, pick(2)}, {id::lfoRatio, pick(qsp::kNumLfoRatios)},
        {id::lfo2Target, pick(qs::kLfoTargetCount)}, {id::lfo2Amount, uni(0.0f, 0.6f)},
        {id::lfo2Rate, logUni(0.05f, 8.0f)}, {id::lfo2Sync, pick(2)}, {id::lfo2Ratio, pick(qsp::kNumLfoRatios)},
        // kept musical: never silent at once, never a 5 s attack
        {id::leak, rng.nextFloat() < 0.7f ? 0.0f : uni(0.0f, 0.3f)}, {id::gain, uni(0.4f, 0.8f)},
        {id::attack, logUni(0.002f, 0.3f)}, {id::decay, logUni(0.05f, 2.0f)}, {id::sustain, uni(0.5f, 1.0f)},
        {id::release, logUni(0.05f, 2.0f)},
    };
    for (const auto& [pid, value] : v) {
        if (auto* p = apvts.getParameter(pid)) {
            p->beginChangeGesture();
            p->setValueNotifyingHost(p->convertTo0to1(value));  // choices take their index
            p->endChangeGesture();
        }
    }
}

void SchrodingerAudioProcessor::applyPreset(int index) {
    namespace id = qsp::id;
    const qs::Params d;

    // Physics defaults first, so a preset never inherits another preset's fields.
    std::map<std::string, float> v{
        {id::potential, static_cast<float>(d.potential)},
        {id::mapping, static_cast<float>(d.mapping)},
        {id::output, static_cast<float>(d.output)},
        {id::mass, static_cast<float>(d.mass)},
        {id::depth, static_cast<float>(d.depth)},
        {id::width, static_cast<float>(d.width)},
        {id::boxWidth, static_cast<float>(d.boxWidth)},
        {id::anharmonic, static_cast<float>(d.anharmonic)},
        {id::field, static_cast<float>(d.field)},
        {id::leak, static_cast<float>(d.leak)},
        {id::lean, static_cast<float>(d.lean)},
        {id::packetPos, static_cast<float>(d.packetPos)},
        {id::momentum, static_cast<float>(d.momentum)},
        {id::packetWidth, static_cast<float>(d.packetWidth)},
        {id::probePos, static_cast<float>(d.probePos)},
        {id::scanSpeed, static_cast<float>(d.scanSpeed)},
        {id::barriers, static_cast<float>(d.barriers)},
        {id::driveAmount, static_cast<float>(d.driveAmount)},
        {id::driveStep, static_cast<float>(qsp::driveStepIndex(d.driveStep))},
        {id::probeFollow, static_cast<float>(d.probeFollow)},
        {id::probeWidth, static_cast<float>(d.probeWidth)},
    };
    auto choice = [](auto e) { return static_cast<float>(static_cast<int>(e)); };

    switch (index) {
        case 0:  // Harmonic
            v[id::potential] = choice(qs::Potential::Harmonic);
            v[id::mapping] = choice(qs::Mapping::Probe);
            v[id::output] = choice(qs::Output::ReIm);
            v[id::mass] = 1.0f;
            v[id::packetPos] = 3.0f;
            v[id::momentum] = 0.0f;
            v[id::packetWidth] = 0.707f;
            v[id::probePos] = 3.0f;
            break;
        case 1:  // Square well
            v[id::potential] = choice(qs::Potential::SquareWell);
            v[id::depth] = 30.0f;
            v[id::width] = 10.0f;
            v[id::packetPos] = -2.0f;
            v[id::momentum] = 1.5f;
            v[id::packetWidth] = 0.7f;
            v[id::probePos] = 1.3f;
            v[id::output] = choice(qs::Output::ReIm);
            break;
        case 2:  // Double well
            v[id::potential] = choice(qs::Potential::DoubleWell);
            v[id::depth] = 3.0f;
            v[id::width] = 4.0f;
            v[id::packetPos] = -2.6f;
            v[id::momentum] = 0.0f;
            v[id::packetWidth] = 0.45f;
            v[id::probePos] = -2.0f;
            v[id::output] = choice(qs::Output::Prob);
            break;
        case 3:  // Barrier box
            v[id::potential] = choice(qs::Potential::BarrierBox);
            v[id::depth] = 2.2f;
            v[id::width] = 0.6f;
            v[id::packetPos] = -8.0f;
            v[id::momentum] = 2.0f;
            v[id::packetWidth] = 1.5f;
            v[id::mapping] = choice(qs::Mapping::Scan);
            v[id::scanSpeed] = 4.0f;
            v[id::output] = choice(qs::Output::ReIm);
            break;
        case 4:  // Lattice: five barriers, so every partial is a cluster of six (one per well)
            v[id::potential] = choice(qs::Potential::BarrierBox);
            v[id::mapping] = choice(qs::Mapping::Probe);
            v[id::output] = choice(qs::Output::ReIm);
            v[id::barriers] = 5.0f;
            v[id::depth] = 10.0f;
            v[id::width] = 0.5f;
            v[id::boxWidth] = 30.0f;
            v[id::packetPos] = -7.6f;
            v[id::momentum] = 2.0f;
            v[id::packetWidth] = 1.0f;
            v[id::probePos] = 2.5f;
            break;
        case 5:  // Rabi: the drive swings the lowest level into the next (Drive to: 1 up, the default)
            v[id::potential] = choice(qs::Potential::Harmonic);
            v[id::mapping] = choice(qs::Mapping::Probe);
            v[id::output] = choice(qs::Output::ReIm);
            v[id::anharmonic] = 0.02f;
            v[id::packetPos] = 0.0f;
            v[id::momentum] = 0.0f;
            v[id::packetWidth] = 0.707f;
            v[id::probePos] = 1.0f;
            v[id::driveAmount] = 0.03f;
            break;
        case 6:  // Tunnel pan: the ears on the two wells, so the tunnelling passes between them
            v[id::potential] = choice(qs::Potential::DoubleWell);
            v[id::mapping] = choice(qs::Mapping::Probe);
            v[id::output] = choice(qs::Output::Position);
            v[id::depth] = 3.0f;
            v[id::width] = 4.0f;
            v[id::packetPos] = -2.0f;
            v[id::momentum] = 0.0f;
            v[id::packetWidth] = 0.5f;
            v[id::probePos] = 2.0f;
            break;
        case 7:  // Split: what the barrier lets through stays right, what it reflects goes left
            v[id::potential] = choice(qs::Potential::BarrierBox);
            v[id::mapping] = choice(qs::Mapping::Scan);
            v[id::output] = choice(qs::Output::Direction);
            v[id::depth] = 2.2f;
            v[id::width] = 0.6f;
            v[id::packetPos] = -8.0f;
            v[id::momentum] = 2.0f;
            v[id::packetWidth] = 1.5f;
            v[id::scanSpeed] = 4.0f;
            break;
        case 8:  // Follow: the probe rides on the packet, so pushing it (Packet pos, or an LFO on
                 // Shift or Packet pos) keeps the sound where a fixed probe would lose it
            v[id::potential] = choice(qs::Potential::DoubleWell);
            v[id::mapping] = choice(qs::Mapping::Probe);
            v[id::output] = choice(qs::Output::ReIm);
            v[id::depth] = 4.0f;
            v[id::width] = 8.0f;
            v[id::packetPos] = -4.0f;
            v[id::momentum] = 0.0f;
            v[id::packetWidth] = 0.54f;
            v[id::probePos] = 0.0f;
            v[id::probeFollow] = 1.0f;
            break;
        default:
            return;
    }

    for (const auto& [pid, value] : v) {
        if (auto* p = apvts.getParameter(pid)) {
            p->beginChangeGesture();
            p->setValueNotifyingHost(p->convertTo0to1(value));
            p->endChangeGesture();
        }
    }
}

//==============================================================================
void SchrodingerAudioProcessor::getStateInformation(juce::MemoryBlock& destData) {
    if (auto xml = apvts.copyState().createXml()) copyXmlToBinary(*xml, destData);
}

void SchrodingerAudioProcessor::setStateInformation(const void* data, int sizeInBytes) {
    auto xml = getXmlFromBinary(data, sizeInBytes);
    if (xml == nullptr || !xml->hasTagName(apvts.state.getType())) return;

    // A state saved before a parameter existed has no entry for it, and replaceState()
    // would leave that parameter at whatever value it has now. Give it its default.
    auto tree = juce::ValueTree::fromXml(*xml);
    for (auto* p : getParameters()) {
        auto* ranged = dynamic_cast<juce::RangedAudioParameter*>(p);
        if (ranged == nullptr) continue;
        if (tree.getChildWithProperty("id", ranged->paramID).isValid()) continue;
        juce::ValueTree child("PARAM");
        child.setProperty("id", ranged->paramID, nullptr);
        child.setProperty("value", ranged->convertFrom0to1(ranged->getDefaultValue()), nullptr);
        tree.appendChild(child, nullptr);
    }
    apvts.replaceState(tree);
    // The analysis thread polls the parameters, so a restored state is picked up.
}

juce::AudioProcessorEditor* SchrodingerAudioProcessor::createEditor() {
    return new SchrodingerAudioProcessorEditor(*this);
}

//==============================================================================
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
    return new SchrodingerAudioProcessor();
}
