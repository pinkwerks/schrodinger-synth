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
        {"output", "Re / Im: real part left, imaginary part right. Prob: the probability on both sides (brighter). "
                   "Mono: the real part on both. Position: ears at minus and plus Probe pos (Scan: a pan across the band), "
                   "so a packet on the left sounds left. Direction: the left-moving wave left, the right-moving right; a "
                   "reflection swaps ears."},
        {"mass", "The particle's mass. Lighter particles move and spread faster, and more of them get over or "
                 "through barriers."},
        {"depth", "Height of the barrier (double well), of each barrier (barrier box) or of the walls (square well)."},
        {"width", "Square well: width of the well. Double well: distance between the two dips. Barrier box: width "
                  "of each barrier."},
        {"boxWidth", "Barrier box only: distance between the outer walls. Narrower spreads the energy levels "
                     "(brighter). Works live on a held note: squeezing the box adds energy."},
        {"barriers", "Barrier box only: how many equal barriers (height Depth, width Width) stand evenly spaced in the "
                     "box. More make a small crystal: each partial becomes a cluster of close, beating partials, one per "
                     "well. Depth, Width, Box width and the count move the clusters live."},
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
        {"driveAmount", "Drives the particle at the gap between its main level and the Drive to level, so its probability "
                        "swings between the two and the tone breathes, faster with more amount, up to a ceiling the "
                        "landscape sets. It needs unevenly spaced levels. In Scan it is slow: raise Scan speed to hear it."},
        {"driveStep", "Drive to: the level, counted up or down from the packet's main level, that the drive links it to. "
                      "On a lattice a step of 1 usually stays inside a band, where several close levels join in. In a "
                      "symmetric landscape a step of 2 needs Field. Dimmed when the drive cannot reach the level."},
        {"probePos", "Probe mapping: where the wavefunction is listened to, like moving a pickup along a string. "
                     "With Probe point on Follow packet it is an offset from the packet; in Position output it is "
                     "how far each ear sits from the centre."},
        {"probeFollow", "Probe point. Fixed: the probe stays at Probe pos. Follow packet: it rides on the packet's smoothed "
                        "average position, plus Probe pos, so a push from a knob or an LFO keeps the sound. A split "
                        "packet's average lies between its halves. Position output ignores it."},
        {"probeWidth", "Probe mapping: listen over a window as wide as this (in the units of Probe pos) instead of a point. "
                       "It keeps waves of the packet's own wavelength and fades the rest, so a narrow, fast packet sounds "
                       "purer; a broad, slow one changes little. 0 is a single point."},
        {"scanSpeed", "Scan mapping: how fast the simulation runs under the wavetable (simulated time per second)."},
        {"lfoTarget", "What this LFO moves: any physics, packet, drive or probe parameter. Targets that do nothing in the "
                      "current mode are greyed out."},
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
                   "On processors without AVX2, and in the browser, poly voices take at most 2 solver steps, so "
                   "the highest notes go slightly flat."},
    };
    // LFO 2 shares LFO 1's text
    const juce::String key = id.replace("lfo2", "lfo");
    for (const auto& [k, text] : kHelp)
        if (key == k) return text;
    return {};
}

}  // namespace qsp
