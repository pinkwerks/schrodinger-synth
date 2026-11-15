// Headless acceptance test: drives the real SchrodingerAudioProcessor offline and
// writes what it plays to a WAV. Opens no audio device and no window.
//
//   qs_plugin_render <out.wav> [preset] [mode]
//
// preset is a name ("Harmonic", "Square well", "Double well", "Barrier box"), an
// index 0..3 or "random"; default Harmonic. 48 kHz / 512, 16-bit stereo. mode:
//   (none)  MIDI 45 (110 Hz) from t = 0 to 2 s (the note-off mid-block, to exercise
//           sample-accurate MIDI), 3 s, at the default Voices (8).
//   mono    the same with Voices = Mono: the output must equal the single-Engine
//           plugin's, sample for sample.
//   chord   MIDI 45, 52, 57, 61 pressed inside the first block and released around
//           t = 2 s, rendered until every release has ended. 4 voices must sound while
//           held, none at the end, the tail must be silent, and the chord must differ
//           from MIDI 45 alone (rendered next, same patch) by at least a quarter of its
//           level.
//   switch  Voices changed while keys are held: Mono (MIDI 45) -> 8 at 0.5 s (45 off,
//           then 52) -> Mono at 1.3 s, where MIDI 57 must start a note; then a poly
//           pair (60, 64) at 2.1 s ended by All Notes Off at 2.4 s.
// Exits non-zero if the output is silent or not finite, or a mode's check fails.
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_events/juce_events.h>

#include "../Source/PluginProcessor.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <vector>

namespace {

constexpr double kRate = 48000.0;
constexpr int kBlock = 512;

int at(double seconds) { return static_cast<int>(seconds * kRate); }

// One timed action: a MIDI message, or (voices >= 0) a Voices parameter change, which
// takes effect at the start of the block that contains it.
struct Event {
    int at;
    juce::MidiMessage msg;
    int voices = -1;  // Voices choice index (0 = Mono)
};
Event noteOn(int when, int note) { return {when, juce::MidiMessage::noteOn(1, note, 0.8f)}; }
Event noteOff(int when, int note) { return {when, juce::MidiMessage::noteOff(1, note)}; }
Event voicesAt(int when, int index) { return {when, juce::MidiMessage(), index}; }

// soundingVoices() must equal `expect` at the end of the block containing `at`.
struct VoiceCheck {
    int at;
    int expect;
};

void setVoices(SchrodingerAudioProcessor& proc, int index) {
    auto* p = proc.apvts.getParameter(qsp::id::voices);
    p->beginChangeGesture();
    p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(index)));
    p->endChangeGesture();
}

// Renders `total` samples of `events` into a new buffer; false if a voice check fails.
bool render(SchrodingerAudioProcessor& proc, const std::vector<Event>& events,
            const std::vector<VoiceCheck>& checks, int total, juce::AudioBuffer<float>& result) {
    result.setSize(2, total);
    juce::AudioBuffer<float> block(2, kBlock);
    juce::MidiBuffer midi;
    bool ok = true;
    for (int start = 0; start < total; start += kBlock) {
        const int n = std::min(kBlock, total - start);
        block.setSize(2, n, false, false, true);
        block.clear();
        midi.clear();
        for (const auto& e : events) {
            if (e.at < start || e.at >= start + n) continue;
            if (e.voices >= 0)
                setVoices(proc, e.voices);
            else
                midi.addEvent(e.msg, e.at - start);
        }
        proc.processBlock(block, midi);
        for (int ch = 0; ch < 2; ++ch) result.copyFrom(ch, start, block, ch, 0, n);
        for (const auto& c : checks) {
            if (c.at < start || c.at >= start + n) continue;
            const int got = proc.soundingVoices();
            std::printf("voices sounding at %.3f s: %d (want %d)\n", c.at / kRate, got, c.expect);
            if (got != c.expect) ok = false;
        }
    }
    return ok;
}

double rms(const juce::AudioBuffer<float>& b, int from, int to) {
    from = std::max(0, from);
    to = std::min(b.getNumSamples(), to);
    double sum = 0.0;
    for (int ch = 0; ch < 2; ++ch)
        for (int i = from; i < to; ++i) sum += static_cast<double>(b.getSample(ch, i)) * b.getSample(ch, i);
    return std::sqrt(sum / (2.0 * std::max(1, to - from)));
}

double rmsDiff(const juce::AudioBuffer<float>& a, const juce::AudioBuffer<float>& b, int from, int to) {
    double sum = 0.0;
    for (int ch = 0; ch < 2; ++ch)
        for (int i = from; i < to; ++i) {
            const double d = static_cast<double>(a.getSample(ch, i)) - b.getSample(ch, i);
            sum += d * d;
        }
    return std::sqrt(sum / (2.0 * std::max(1, to - from)));
}

}  // namespace

int main(int argc, char* argv[]) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: %s <out.wav> [preset name, 0..3, or random] [mono | chord | switch]\n",
                     argv[0]);
        return 2;
    }

    // A message manager for the APVTS timer; nothing here connects to a display.
    juce::ScopedJuceInitialiser_GUI juceInit;

    const auto& names = SchrodingerAudioProcessor::presetNames();
    int preset = 0;
    bool randomize = false;
    if (argc >= 3 && juce::String(argv[2]) == "random") {
        randomize = true;
    } else if (argc >= 3) {
        const juce::String arg(argv[2]);
        preset = names.indexOf(arg, true);
        if (preset < 0 && arg.containsOnly("0123456789")) preset = arg.getIntValue();
        if (preset < 0 || preset >= names.size()) {
            std::fprintf(stderr, "unknown preset '%s'\n", argv[2]);
            return 2;
        }
    }
    const juce::String mode = argc >= 4 ? juce::String(argv[3]) : juce::String();
    if (mode.isNotEmpty() && mode != "mono" && mode != "chord" && mode != "switch") {
        std::fprintf(stderr, "unknown mode '%s'\n", argv[3]);
        return 2;
    }

    auto out = juce::File::getCurrentWorkingDirectory().getChildFile(juce::String(argv[1]));

    auto proc = std::make_unique<SchrodingerAudioProcessor>();
    proc->setPlayConfigDetails(0, 2, kRate, kBlock);
    proc->prepareToPlay(kRate, kBlock);

    if (randomize)
        proc->randomize();
    else
        proc->applyPreset(preset);
    if (mode == "mono" || mode == "switch") setVoices(*proc, 0);
    if (!proc->waitForAnalysis(30000)) {
        std::fprintf(stderr, "reference-energy analysis did not finish\n");
        return 1;
    }
    std::printf("preset %s, eRef %.6f, mode %s, voices %d\n", randomize ? "random" : names[preset].toRawUTF8(),
                proc->referenceEnergy(), mode.isEmpty() ? "single" : mode.toRawUTF8(),
                qsp::ParamReader(proc->apvts).polyphony());

    constexpr int kNote = 45;
    const int noteOffAt = at(2.0);
    const double release = proc->currentParams().release;
    std::vector<Event> events;
    std::vector<VoiceCheck> checks;
    int total = at(3.0);
    int tailFrom = noteOffAt + at(0.9);  // reported "last-100ms rms", as before
    bool checkSilentTail = false;

    if (mode == "chord") {
        const int notes[] = {45, 52, 57, 61};
        const int onAt[] = {0, 37, 101, 233};
        const int offAt[] = {noteOffAt, noteOffAt + 64, noteOffAt + 300, noteOffAt + 777};
        for (int i = 0; i < 4; ++i) {
            events.push_back(noteOn(onAt[i], notes[i]));
            events.push_back(noteOff(offAt[i], notes[i]));
        }
        const int releasedAt = offAt[3] + at(release) + at(qs::kStealSeconds) + kBlock;
        total = std::max(at(3.0), releasedAt + at(0.25));
        tailFrom = releasedAt;
        checks = {{at(1.0), 4}, {total - 1, 0}};
        checkSilentTail = true;
    } else if (mode == "switch") {
        events = {noteOn(0, 45),           voicesAt(at(0.5), 7),  noteOff(at(0.8), 45),
                  noteOn(at(0.9), 52),     noteOff(at(1.2), 52),  voicesAt(at(1.3), 0),
                  noteOn(at(1.5), 57),     noteOff(at(2.0), 57),  voicesAt(at(2.05), 7),
                  noteOn(at(2.1), 60),     noteOn(at(2.1) + 5, 64),
                  {at(2.4), juce::MidiMessage::allNotesOff(1)}};
        checks = {{at(0.3), 1}, {at(1.0), 1}, {at(1.7), 1}, {at(2.3), 2}};
        total = std::max(at(3.0), at(2.4) + at(release) + at(qs::kStealSeconds) + kBlock + at(0.1));
        checks.push_back({total - 1, 0});
    } else {
        events = {noteOn(0, kNote), noteOff(noteOffAt, kNote)};
    }

    juce::AudioBuffer<float> result;
    bool ok = render(*proc, events, checks, total, result);

    // The editor's side of the snapshot hand-off, read once at the end.
    qs::Snapshot snap;
    if (!proc->fetchSnapshot(snap) || snap.n < 2) {
        std::fprintf(stderr, "no usable snapshot was published\n");
        return 1;
    }
    std::printf("snapshot: n %d  x [%.2f, %.2f]  t %.3f  norm %.6f  E %.4f  substeps %d  "
                "serial %llu  eRef %.6f  active %s\n",
                snap.n, snap.xMin, snap.xMax, snap.time, snap.norm, snap.energy, snap.substeps,
                static_cast<unsigned long long>(snap.serial), snap.eRef, snap.active ? "yes" : "no");
    if (std::abs(snap.eRef - proc->referenceEnergy()) > 1.0e-9 * std::max(1.0, snap.eRef)) {
        std::fprintf(stderr, "engine eRef %.9f != published %.9f\n", snap.eRef, proc->referenceEnergy());
        return 1;
    }

    double peak = 0.0;
    bool finite = true;
    for (int ch = 0; ch < 2; ++ch) {
        const float* d = result.getReadPointer(ch);
        for (int i = 0; i < total; ++i) {
            if (!std::isfinite(d[i])) finite = false;
            peak = std::max(peak, static_cast<double>(std::abs(d[i])));
        }
    }
    const double tailRms = rms(result, tailFrom, total);
    std::printf("peak %.4f  rms %.4f  tail rms %.6f (from %.3f s)  finite %s\n", peak, rms(result, 0, total),
                tailRms, tailFrom / kRate, finite ? "yes" : "NO");
    if (checkSilentTail && !(tailRms < 1.0e-6)) {
        std::fprintf(stderr, "the chord did not release: tail rms %.6g\n", tailRms);
        ok = false;
    }

    if (mode == "chord") {
        // MIDI 45 alone on the same patch: the chord must not be one voice.
        juce::AudioBuffer<float> single;
        render(*proc, {noteOn(0, kNote), noteOff(noteOffAt, kNote)}, {}, at(3.0), single);
        const double singleRms = rms(single, at(0.2), at(1.9));
        const double diff = rmsDiff(result, single, at(0.2), at(1.9));
        std::printf("held 0.2..1.9 s: chord rms %.4f, MIDI 45 alone %.4f, difference rms %.4f\n",
                    rms(result, at(0.2), at(1.9)), singleRms, diff);
        if (!(diff > 0.25 * singleRms)) {
            std::fprintf(stderr, "the chord is not distinct from its lowest note alone\n");
            ok = false;
        }
    }
    if (mode == "switch") {
        const double r = rms(result, at(1.6), at(1.95));
        std::printf("mono note after the switches, 1.6..1.95 s: rms %.4f\n", r);
        if (!(r > 1.0e-3)) {
            std::fprintf(stderr, "no note sounded after switching back to Mono\n");
            ok = false;
        }
    }
    proc->releaseResources();

    out.deleteFile();
    std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream>(out);
    if (!static_cast<juce::FileOutputStream*>(stream.get())->openedOk()) {
        std::fprintf(stderr, "cannot open %s\n", out.getFullPathName().toRawUTF8());
        return 1;
    }
    juce::WavAudioFormat wav;
    auto writer = wav.createWriterFor(stream, juce::AudioFormatWriterOptions{}
                                                  .withSampleRate(kRate)
                                                  .withNumChannels(2)
                                                  .withBitsPerSample(16));
    if (writer == nullptr) {
        std::fprintf(stderr, "cannot create WAV writer\n");
        return 1;
    }
    if (!writer->writeFromAudioSampleBuffer(result, 0, total)) {
        std::fprintf(stderr, "write failed\n");
        return 1;
    }
    writer.reset();
    std::printf("wrote %s\n", out.getFullPathName().toRawUTF8());

    if (!finite) return 1;
    if (peak < 1.0e-4) {
        std::fprintf(stderr, "output is silent\n");
        return 1;
    }
    return ok ? 0 : 1;
}
