// Headless acceptance test: drives the real SchrodingerAudioProcessor offline and
// writes what it plays to a WAV. Opens no audio device and no window.
//
//   qs_plugin_render <out.wav> [preset] [mode]
//
// preset is a name (SchrodingerAudioProcessor::presetNames(): "Harmonic", "Square well",
// "Double well", "Barrier box", "Lattice", "Rabi", "Tunnel pan", "Split", "Follow"), an index 0..8
// or "random"; default Harmonic. 48 kHz / 512, 16-bit stereo. mode:
//   (none)  MIDI 45 (110 Hz) from t = 0 to 2 s (the note-off mid-block, to exercise
//           sample-accurate MIDI), 3 s, at the default Voices (8). With Drive on, the
//           snapshot at 1 s must show the drive running at the analysed level gap; with
//           Position or Direction output, the two channels must differ, and the same
//           patch on a mono bus must play (L + R) / 2.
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
//   lfo     every LFO menu index must reach the engine params as its engine target (Drive
//           and Probe width past the unoffered Gain), and MIDI 45
//           with LFO 1 on Mass must differ from the same with LFO 1 on Tilt (a target
//           read as another would sound the same).
//   layout  builds the editor without showing it and, at its default and minimum sizes,
//           for every potential, mapping and output, checks that the controls shown are
//           exactly those the mode uses (web/params.js SHOWN_WHEN), and that each lies inside
//           the editor, at least kMinControlWidth wide, overlapping no other. Renders nothing.
// Exits non-zero if the output is silent or not finite, or a mode's check fails.
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_events/juce_events.h>

#include "../Source/Help.h"
#include "../Source/PluginEditor.h"
#include "../Source/PluginProcessor.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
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

void setParam(SchrodingerAudioProcessor& proc, const char* pid, float value) {
    auto* p = proc.apvts.getParameter(pid);
    p->beginChangeGesture();
    p->setValueNotifyingHost(p->convertTo0to1(value));
    p->endChangeGesture();
}

// Renders `total` samples of `events` into a new buffer; false if a voice check fails.
// With `held`, the snapshot published in the block containing `heldAt` is copied there
// (true in *heldOk); the editor's later fetch then gets the snapshots after it.
bool render(SchrodingerAudioProcessor& proc, const std::vector<Event>& events,
            const std::vector<VoiceCheck>& checks, int total, juce::AudioBuffer<float>& result,
            qs::Snapshot* held = nullptr, int heldAt = 0, bool* heldOk = nullptr) {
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
        if (held != nullptr && heldAt >= start && heldAt < start + n) *heldOk = proc.fetchSnapshot(*held);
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

// RMS of L - R over [from, to).
double sideRms(const juce::AudioBuffer<float>& b, int from, int to) {
    double sum = 0.0;
    for (int i = from; i < to; ++i) {
        const double d = static_cast<double>(b.getSample(0, i)) - b.getSample(1, i);
        sum += d * d;
    }
    return std::sqrt(sum / std::max(1, to - from));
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

// The controls a mode shows, as web/params.js SHOWN_WHEN (hidden ones listed; all else shown).
bool shownInMode(const juce::String& id, int potential, int mapping, int output) {
    namespace id_ = qsp::id;
    if (id == id_::depth || id == id_::width) return potential != 0;
    if (id == id_::boxWidth || id == id_::barriers) return potential == 3;
    if (id == id_::probePos || id == id_::probeWidth) return mapping == 0;
    if (id == id_::probeFollow) return mapping == 0 && output != 3;
    if (id == id_::scanSpeed) return mapping == 1;
    return true;
}

// The parameter a control is bound to: its tooltip is that parameter's help text, and the
// help texts are distinct, so it is found by tooltip. Empty for other components.
juce::String paramOf(juce::Component& c) {
    auto* withTip = dynamic_cast<juce::SettableTooltipClient*>(&c);
    for (auto* child : c.getChildren())
        if (auto* t = dynamic_cast<juce::SettableTooltipClient*>(child)) withTip = t;
    if (withTip == nullptr || withTip->getTooltip().isEmpty()) return {};
    for (auto* p : std::initializer_list<const char*>{
             qsp::id::potential, qsp::id::mapping, qsp::id::output, qsp::id::mass, qsp::id::depth, qsp::id::width,
             qsp::id::boxWidth, qsp::id::barriers, qsp::id::anharmonic, qsp::id::field, qsp::id::leak, qsp::id::lean,
             qsp::id::packetPos, qsp::id::momentum, qsp::id::packetWidth, qsp::id::driveAmount, qsp::id::driveStep,
             qsp::id::probePos, qsp::id::probeFollow, qsp::id::probeWidth, qsp::id::scanSpeed, qsp::id::gain,
             qsp::id::attack, qsp::id::decay, qsp::id::sustain, qsp::id::release, qsp::id::voices})
        if (withTip->getTooltip() == qsp::helpFor(p)) return p;
    return {};
}

constexpr int kMinControlWidth = 40;

bool checkLayout(SchrodingerAudioProcessor& proc) {
    std::unique_ptr<juce::AudioProcessorEditor> ed(proc.createEditor());
    auto* editor = dynamic_cast<SchrodingerAudioProcessorEditor*>(ed.get());
    if (editor == nullptr) return false;
    const int defaultW = editor->getWidth(), defaultH = editor->getHeight();
    const auto* limits = editor->getConstrainer();
    bool ok = true;
    int combos = 0, worstWidth = 1 << 30;
    for (const auto& size : {juce::Point<int>(defaultW, defaultH),
                             juce::Point<int>(limits->getMinimumWidth(), limits->getMinimumHeight())}) {
        editor->setSize(size.x, size.y);
        for (int potential = 0; potential < 4; ++potential)
            for (int mapping = 0; mapping < 2; ++mapping)
                for (int output = 0; output < 5; ++output) {
                    setParam(proc, qsp::id::potential, static_cast<float>(potential));
                    setParam(proc, qsp::id::mapping, static_cast<float>(mapping));
                    setParam(proc, qsp::id::output, static_cast<float>(output));
                    editor->syncToParameters();
                    ++combos;
                    std::vector<std::pair<juce::String, juce::Rectangle<int>>> shown;
                    for (auto* c : editor->getChildren()) {
                        const juce::String pid = paramOf(*c);
                        if (pid.isEmpty()) continue;
                        if (c->isVisible() != shownInMode(pid, potential, mapping, output)) {
                            std::fprintf(stderr, "layout %dx%d, potential %d mapping %d output %d: %s is %s\n", size.x,
                                         size.y, potential, mapping, output, pid.toRawUTF8(),
                                         c->isVisible() ? "shown" : "hidden");
                            ok = false;
                        }
                        if (!c->isVisible()) continue;
                        const auto b = c->getBounds();
                        worstWidth = std::min(worstWidth, b.getWidth());
                        if (b.getWidth() < kMinControlWidth || b.getHeight() < 30 ||
                            !editor->getLocalBounds().contains(b)) {
                            std::fprintf(stderr, "layout %dx%d, potential %d mapping %d output %d: %s at %s\n", size.x,
                                         size.y, potential, mapping, output, pid.toRawUTF8(),
                                         b.toString().toRawUTF8());
                            ok = false;
                        }
                        for (const auto& [other, ob] : shown)
                            if (ob.intersects(b)) {
                                std::fprintf(stderr, "layout %dx%d: %s overlaps %s\n", size.x, size.y,
                                             pid.toRawUTF8(), other.toRawUTF8());
                                ok = false;
                            }
                        shown.emplace_back(pid, b);
                    }
                    if (shown.size() < 15) {
                        std::fprintf(stderr, "layout: only %zu controls found\n", shown.size());
                        ok = false;
                    }
                }
    }
    std::printf("layout: %d mode and size combinations, narrowest control %d px (at least %d): %s\n", combos,
                worstWidth, kMinControlWidth, ok ? "ok" : "FAILED");
    return ok;
}

}  // namespace

int main(int argc, char* argv[]) {
    if (argc < 2) {
        std::fprintf(stderr, "usage: %s <out.wav> [preset name, 0..8, or random] [mono | chord | switch | lfo]\n",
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
    if (mode.isNotEmpty() && mode != "mono" && mode != "chord" && mode != "switch" && mode != "lfo" &&
        mode != "layout") {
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
    if (mode == "layout") return checkLayout(*proc) ? 0 : 1;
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

    bool ok = true;
    if (mode == "lfo") {
        // ParamReader: each menu index reads back as its engine target (no clamp below the
        // last; Drive and Probe width past the engine's unoffered Gain)
        for (int t = 0; t < qsp::kNumLfoTargets; ++t) {
            setParam(*proc, qsp::id::lfoTarget, static_cast<float>(t));
            setParam(*proc, qsp::id::lfo2Target, static_cast<float>(t));
            const qs::Params p = proc->currentParams();
            if (p.lfoTarget != qsp::kLfoTargets[t] || p.lfo2Target != qsp::kLfoTargets[t]) {
                std::fprintf(stderr, "LFO target %d reads as %d / %d\n", t, static_cast<int>(p.lfoTarget),
                             static_cast<int>(p.lfo2Target));
                ok = false;
            }
        }
        if (qsp::lfoTargetAt(15) != qs::LfoTarget::DriveAmount || qsp::lfoTargetAt(16) != qs::LfoTarget::ProbeWidth) {
            std::fprintf(stderr, "Drive and Probe width are not menu indices 15 and 16\n");
            ok = false;
        }
        setParam(*proc, qsp::id::lfo2Target, static_cast<float>(qsp::lfoTargetIndex(qs::LfoTarget::Shift)));
        setParam(*proc, qsp::id::lfoAmount, 0.8f);
        setParam(*proc, qsp::id::lfoRate, 3.0f);
        juce::AudioBuffer<float> tilt;
        setParam(*proc, qsp::id::lfoTarget, static_cast<float>(qsp::lfoTargetIndex(qs::LfoTarget::Tilt)));
        render(*proc, events, {}, total, tilt);
        setParam(*proc, qsp::id::lfoTarget, static_cast<float>(qsp::lfoTargetIndex(qs::LfoTarget::Mass)));
        juce::AudioBuffer<float> mass;
        render(*proc, events, {}, total, mass);
        const double diff = rmsDiff(mass, tilt, at(0.2), at(1.9));
        std::printf("LFO 1 on Mass vs on Tilt, 0.2..1.9 s: difference rms %.4f (Mass rms %.4f)\n", diff,
                    rms(mass, at(0.2), at(1.9)));
        if (!(diff > 0.05 * rms(mass, at(0.2), at(1.9)))) {
            std::fprintf(stderr, "an LFO on Mass sounds like one on Tilt\n");
            ok = false;
        }
    }

    juce::AudioBuffer<float> result;
    qs::Snapshot held;
    bool heldOk = false;
    ok = render(*proc, events, checks, total, result, &held, at(1.0), &heldOk) && ok;

    const qs::Params params = proc->currentParams();
    const auto lfoOn = [&](qs::LfoTarget t) {
        return (params.lfoTarget == t && params.lfoAmount > 0.0) || (params.lfo2Target == t && params.lfo2Amount > 0.0);
    };
    if (mode.isEmpty() && params.driveAmount > 0.0 && !lfoOn(qs::LfoTarget::DriveAmount)) {
        // the drive reached the engine: while the note is held it runs at the analysed gap,
        // or not at all where the analysis found no level it can reach
        const qs::Analysis a = qs::Engine::analyse(params, SchrodingerAudioProcessor::kGridPoints);
        const bool reachable = a.driveValid;
        const double gap = reachable ? std::abs(a.driveTo - a.driveFrom) : 0.0;
        std::printf("drive: snapshot at 1 s %s, gap %.6f, analysed %.6f (dipole %.4g)\n",
                    heldOk ? "taken" : "MISSING", held.driveGap, gap, a.driveDipole);
        if (!heldOk || (reachable && !(held.driveGap > 0.0)) || std::abs(held.driveGap - gap) > 1.0e-9 * std::max(1.0, gap)) {
            std::fprintf(stderr, "the drive did not reach the engine at the analysed gap\n");
            ok = false;
        }
    }
    if (mode.isEmpty() && (params.output == qs::Output::Position || params.output == qs::Output::Direction)) {
        const double side = sideRms(result, at(0.05), at(1.9)), level = rms(result, at(0.05), at(1.9));
        std::printf("stereo output: L - R rms %.4f against rms %.4f\n", side, level);
        if (!(side > 0.1 * level)) {
            std::fprintf(stderr, "Position / Direction output is not stereo\n");
            ok = false;
        }
        // on a mono bus the one channel is the average of the stereo pair, so neither ear
        // (nor the right-moving part) is lost
        auto monoProc = std::make_unique<SchrodingerAudioProcessor>();
        monoProc->setPlayConfigDetails(0, 1, kRate, kBlock);
        monoProc->prepareToPlay(kRate, kBlock);
        if (randomize) {
            for (auto* prm : proc->getParameters())
                if (auto* dst = monoProc->getParameters()[prm->getParameterIndex()]) dst->setValueNotifyingHost(prm->getValue());
        } else {
            monoProc->applyPreset(preset);
        }
        if (!monoProc->waitForAnalysis(30000)) {
            std::fprintf(stderr, "mono bus: the analysis did not finish\n");
            ok = false;
        } else {
            juce::AudioBuffer<float> block(1, kBlock);
            juce::MidiBuffer midi;
            double worst = 0.0, mono = 0.0;
            for (int start = 0; start < total; start += kBlock) {
                const int n = std::min(kBlock, total - start);
                block.setSize(1, n, false, false, true);
                block.clear();
                midi.clear();
                for (const auto& e : events)
                    if (e.voices < 0 && e.at >= start && e.at < start + n) midi.addEvent(e.msg, e.at - start);
                monoProc->processBlock(block, midi);
                for (int k = 0; k < n; ++k) {
                    const double want = 0.5 * (result.getSample(0, start + k) + result.getSample(1, start + k));
                    worst = std::max(worst, std::abs(block.getSample(0, k) - want));
                    mono += double(block.getSample(0, k)) * block.getSample(0, k);
                }
            }
            std::printf("mono bus: max |out - (L + R) / 2| %.3g (rms %.4f)\n", worst, std::sqrt(mono / total));
            if (!(worst < 1.0e-6) || !(mono > 0.0)) {
                std::fprintf(stderr, "a mono bus does not carry (L + R) / 2 for Position / Direction\n");
                ok = false;
            }
        }
    }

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
