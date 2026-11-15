// Hover help for every control: what it does physically and what you will hear.
// The web page carries the same text in web/help.js; keep the two in step.
#pragma once

#include <juce_core/juce_core.h>

namespace qsp {

inline juce::String helpFor(const juce::String& id) {
    static const std::pair<const char*, const char*> kHelp[] = {
        {"potential", "The landscape the particle lives in. Harmonic: a parabolic bowl, even harmonic partials. "
                      "Square well: a flat box with walls, partials spaced as n squared (hollow, glassy). "
                      "Double well: two dips with a barrier between them (tunnelling beats). "
                      "Barrier box: a long box with one or more bumps (Barriers) that the packet splits on."},
        {"mapping", "How the wavefunction becomes sound. Probe: listen at one point once per sample, so the partials "
                    "are the system's energy levels. Scan: read the whole wavefunction as one wavetable cycle at the "
                    "note's pitch while the simulation runs underneath."},
        {"output", "Re / Im: real part left, imaginary part right (stereo). Prob: the probability at the probe, on "
                   "both sides (differences between levels; often brighter). Mono: the real part on both sides. "
                   "Position: two ears in the box, at minus and plus Probe pos (Probe) or panned across the scanned "
                   "band (Scan), so a packet on the left is heard on the left. Direction: the left-moving part of the "
                   "wave in the left ear and the right-moving part in the right, so a reflection swaps ears. In Probe "
                   "the particle crosses the box at the note's own frequency, so the bounce becomes stereo width and "
                   "only slow motion, such as tunnelling between two wells, is heard moving; in Scan you hear the "
                   "particle travel."},
        {"mass", "The particle's mass. Lighter particles move and spread faster, and more of them get over or "
                 "through barriers."},
        {"depth", "Height of the barrier (double well), of each barrier (barrier box) or of the walls (square well)."},
        {"width", "Square well: width of the well. Double well: distance between the two dips. Barrier box: width "
                  "of each barrier."},
        {"boxWidth", "Barrier box only: distance between the outer walls. Narrower spreads the energy levels "
                     "(brighter). Works live on a held note: squeezing the box adds energy."},
        {"barriers", "Barrier box only: how many equal barriers (height Depth, width Width) stand evenly spaced in "
                     "the box. 1 is a single bump. More make a small crystal: the levels gather into bands with gaps "
                     "between them, so each partial becomes a cluster of close, beating partials, one per well, like "
                     "a unison chorus. Deeper or wider barriers tighten the clusters, and Depth, Width and Box width "
                     "move the bands live. The count changes live on a held note too."},
        {"anharmonic", "Adds an x to the fourth term: the levels stop being evenly spaced, so the partials stretch "
                       "like a bell or a piano."},
        {"field", "A steady tilt, a force pushing the particle sideways. It changes the motion more than the levels: "
                  "on the double well it detunes the wells and stops the tunnelling."},
        {"lean", "Stretch: scales the landscape. Right makes it up to twice as wide (levels close up, darker), "
                 "left up to twice as narrow (levels spread, brighter). The tone moves at once."},
        {"leak", "Lets probability escape past the walls into an absorber at the edges, so the note decays "
                 "physically, upper partials first. No effect if the packet never reaches the edges."},
        {"packetPos", "Where the particle starts. On a held note, moving it pushes the wavefunction sideways."},
        {"momentum", "The particle's starting push. On a held note, a change is a momentum kick."},
        {"packetWidth", "Starting width of the wave packet: narrow covers many levels (brighter), wide few "
                        "(purer). On a held note it stretches or squeezes the wavefunction."},
        {"driveAmount", "Drives the particle with a field that oscillates at exactly the gap between its main level "
                        "and the one set by Drive to, so its probability swings between the two (Rabi oscillation) "
                        "and the tone breathes. More amount breathes faster: in Probe about amount x note frequency / "
                        "4 (0.05 at A3 is about 2.75 times a second), up to a ceiling where the field reaches its "
                        "limit, lower the less energy the packet has (about 0.06 on the Rabi preset, whose packet "
                        "sits in the lowest level). In Scan it runs with Scan speed. It needs uneven level spacing: "
                        "on the plain harmonic well every step has the same gap, so the drive pumps the packet up the "
                        "ladder instead. The gap is taken when the note starts; moving the potential afterwards "
                        "detunes the drive, and the breathing gets faster and shallower."},
        {"driveStep", "Drive to: the level the drive links to the packet's main (most populated) level, counted up "
                      "or down the spectrum. In a symmetric landscape a step of 2 joins two levels of the same "
                      "symmetry, which this drive cannot do: those steps need Field to break the symmetry. Dimmed "
                      "when the chosen level does not exist or the drive cannot reach it."},
        {"probePos", "Probe mapping: where the wavefunction is listened to, like moving a pickup along a string. "
                     "With Probe point on Follow packet it is an offset from the packet; in Position output it is "
                     "how far each ear sits from the centre."},
        {"probeFollow", "Probe point. Fixed: the probe stays at Probe pos. Follow packet: it moves with the "
                        "packet's average position, smoothed over about 15 ms, plus Probe pos. In Probe the particle "
                        "bounces at the note's own frequency, so the probe follows its slower drift: a push from a "
                        "knob or an LFO, or a packet held in one well. When the packet splits in two, its average "
                        "lies between the halves. Position output keeps its ears fixed and ignores it."},
        {"probeWidth", "Probe mapping: listen over a window instead of a point. The window carries the wave's own "
                       "ripple there, so a wave of that wavelength keeps its level while parts with other "
                       "wavelengths, far from the packet's energy, fade. That narrows the spectrum about the "
                       "packet's energy when the packet holds a wide spread of wavelengths (a narrow packet with a "
                       "strong push); on a broad, slow packet it changes little. 0 is a single point."},
        {"scanSpeed", "Scan mapping: how fast the simulation runs under the wavetable (simulated time per second)."},
        {"lfoTarget", "What this LFO moves: any continuous parameter. Targets that do nothing in the current mode "
                      "are greyed out."},
        {"lfoAmount", "How far the LFO moves its target (0 = off)."},
        {"lfoSync", "Run the LFO at a ratio of the note's frequency instead of a rate in Hz. Ratios near the "
                    "particle's own motion drive it: x2 on the harmonic well's Depth is parametric resonance."},
        {"lfoRate", "LFO speed in Hz (when Sync is off)."},
        {"lfoRatio", "LFO speed as a multiple of the note's frequency (when Sync is on)."},
        {"gain", "Output level before the soft clipper."},
        {"attack", "Envelope: time to rise to full level after a note starts."},
        {"decay", "Envelope: time to fall from full level to the sustain level."},
        {"sustain", "Envelope: the level held while the key is down."},
        {"release", "Envelope: time to fade out after the key is released. The physics never decays on its own, "
                    "unless Leak is on."},
        {"voices", "How many notes can sound at once, each its own simulation. Mono: one note, and a key pressed "
                   "while another is held moves the sounding note to its pitch without restarting it (last note wins). 2 to 8: "
                   "chords; past that, the note released longest ago, or else the oldest held one, is taken over. "
                   "Many high notes at once share a CPU budget, and the highest may go flat."},
    };
    // LFO 2 shares LFO 1's text
    const juce::String key = id.replace("lfo2", "lfo");
    for (const auto& [k, text] : kHelp)
        if (key == k) return text;
    return {};
}

}  // namespace qsp
