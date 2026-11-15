// Headless acceptance test: drives the real SchrodingerAudioProcessor offline and
// writes what it plays to a WAV. Opens no audio device and no window.
//
//   qs_plugin_render <out.wav> [preset]
//
// preset is a name ("Harmonic", "Square well", "Double well", "Barrier box") or an
// index 0..3; default Harmonic. 48 kHz / 512, note-on MIDI 45 (110 Hz) at t = 0,
// note-off at t = 2 s (mid-block, to exercise sample-accurate MIDI), 3 s total,
// 16-bit stereo. Exits non-zero if the output is silent or not finite.
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_events/juce_events.h>

#include "../Source/PluginProcessor.h"

#include <cmath>
#include <cstdio>

int main(int argc, char* argv[]) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: %s <out.wav> [preset name, 0..3, or random]\n", argv[0]);
        return 2;
    }

    constexpr double kRate = 48000.0;
    constexpr int kBlock = 512;
    constexpr int kTotal = static_cast<int>(3.0 * kRate);
    constexpr int kNoteOff = static_cast<int>(2.0 * kRate);
    constexpr int kNote = 45;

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

    auto out = juce::File::getCurrentWorkingDirectory().getChildFile(juce::String(argv[1]));

    auto proc = std::make_unique<SchrodingerAudioProcessor>();
    proc->setPlayConfigDetails(0, 2, kRate, kBlock);
    proc->prepareToPlay(kRate, kBlock);

    if (randomize)
        proc->randomize();
    else
        proc->applyPreset(preset);
    if (!proc->waitForAnalysis(30000)) {
        std::fprintf(stderr, "reference-energy analysis did not finish\n");
        return 1;
    }
    std::printf("preset %s, eRef %.6f\n", randomize ? "random" : names[preset].toRawUTF8(), proc->referenceEnergy());

    juce::AudioBuffer<float> result(2, kTotal);
    juce::AudioBuffer<float> block(2, kBlock);
    juce::MidiBuffer midi;

    for (int start = 0; start < kTotal; start += kBlock) {
        const int n = std::min(kBlock, kTotal - start);
        block.setSize(2, n, false, false, true);
        block.clear();
        midi.clear();
        if (start == 0) midi.addEvent(juce::MidiMessage::noteOn(1, kNote, 0.8f), 0);
        if (kNoteOff >= start && kNoteOff < start + n)
            midi.addEvent(juce::MidiMessage::noteOff(1, kNote), kNoteOff - start);
        proc->processBlock(block, midi);
        for (int ch = 0; ch < 2; ++ch) result.copyFrom(ch, start, block, ch, 0, n);
    }
    proc->releaseResources();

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

    double peak = 0.0, sumSq = 0.0, sumSqTail = 0.0;
    bool finite = true;
    for (int ch = 0; ch < 2; ++ch) {
        const float* d = result.getReadPointer(ch);
        for (int i = 0; i < kTotal; ++i) {
            const double s = d[i];
            if (!std::isfinite(s)) finite = false;
            peak = std::max(peak, std::abs(s));
            sumSq += s * s;
            if (i >= kNoteOff + static_cast<int>(kRate * 0.9)) sumSqTail += s * s;
        }
    }
    const double rms = std::sqrt(sumSq / (2.0 * kTotal));
    const int tailLen = kTotal - (kNoteOff + static_cast<int>(kRate * 0.9));
    const double tailRms = std::sqrt(sumSqTail / (2.0 * std::max(1, tailLen)));
    std::printf("peak %.4f  rms %.4f  last-100ms rms %.6f  finite %s\n", peak, rms, tailRms,
                finite ? "yes" : "NO");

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
    if (!writer->writeFromAudioSampleBuffer(result, 0, kTotal)) {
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
    return 0;
}
