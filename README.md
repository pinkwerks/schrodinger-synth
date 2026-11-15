# Schrodinger synth

A synthesizer whose sound is read out of a live simulation of the 1D time-dependent
Schrodinger equation. It comes as a VST3 plugin and standalone app (JUCE), and as a
browser version (WebAssembly + WebGL2) that runs from GitHub Pages:
https://pinkwerks.github.io/schrodinger-synth/ (live once the repository is public).

## Layout

| Path | What it is |
|---|---|
| `core/include/qs/engine.h` | The engine's interface and contract (units, threading, potentials, mappings) |
| `core/src/engine.cpp` | Crank-Nicolson solver, analysis, probe and scan read-outs, envelope |
| `core/include/qs/poly.h`, `core/src/poly.cpp` | `PolyEngine`: up to 8 Engine voices with voice allocation, click-free stealing and a soft-clipped mix, stepped side by side in SIMD lanes; mono mode is a plain Engine |
| `core/src/lanes.h`, `core/src/lanes.cpp` | The lane kernels: one Crank-Nicolson step for up to 8 voices at once, as AVX-512, AVX2, SSE2, WebAssembly SIMD128 or portable code chosen at run time |
| `core/tests/tests.cpp` | Parity with the Python reference, conservation, pitch, aliasing, the lanes against the scalar solver, no allocation on the audio path, CPU cost |
| `python/reference_cn.py` | numpy reference of the engine; regenerates `core/tests/reference_data.h` |
| `tools/qs_render.cpp` | Offline renderer: one note to a WAV |
| `python/choir.py`, `tools/choir_filter.cpp` | "Quantum choir": the engine sings a song's lyrics through a formant filter (`uv run --with cmudict python python/choir.py scores/o_holy_night.json out/choir/x.wav harmonic transpose=-12`) |
| `plugin/` | JUCE 9 plugin: VST3 and a standalone app, with an OpenGL waterfall view |
| `web/` | Browser version: the same engine and `PolyEngine` compiled to WebAssembly (SIMD128 lanes), AudioWorklet, WebGL2 waterfall, MIDI input and a song player that plays every part of a song (see `web/README.md`) |
| `scores/` | Carols transcribed from public-domain scores, as JSON: the melody with its lyrics, and optionally the other parts (format at the top of `tools/score_to_midi.py`, which turns a score into a type-1 MIDI file, melody in track 0 and one track per part; `python3 tools/test_score_to_midi.py` checks it); the scans go in `scores/pdf/`, which is not committed |
| `python/schro.py`, `python/render.py` | First split-step prototype and its test renders (`out/`) |

## Build

JUCE 9.0.4 is expected at `~/src/JUCE` (override with `-DJUCE_DIR=...`).

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
ninja -C build
```

Engine only, without JUCE:

```bash
cmake -S . -B build-core -G Ninja -DCMAKE_BUILD_TYPE=Release -DQS_BUILD_PLUGIN=OFF
ninja -C build-core
```

Both build the engine, the plugin and the tools for baseline x86-64 (no `-march`), so they
run on any x86-64 CPU; `PolyEngine` picks its AVX-512 or AVX2 kernel at run time when the
CPU has one. The exceptions are the SIMD benchmarks `qs_bench_lanes` (`-march=native`) and
`qs_bench_lanes_avx2` (`-march=x86-64-v3`). On an x86-64 CPU without AVX2 and FMA, in an
MSVC build (the AVX kernels need GCC or Clang), in the browser (WebAssembly SIMD128) and on
every other architecture, the lanes run 2-lane kernels and every poly Probe voice takes at
most 2 solver steps per sample, a note played alone included, so high notes in poly mode go
flat; mono is not capped (`core/include/qs/poly.h`, "CPU budget").

## Test

```bash
build-core/core/qs_tests
```

`build-core/core/qs_tests Poly` runs only the tests whose function name contains `Poly`.

After changing the physics in `engine.cpp`, make the same change in `python/reference_cn.py`
and regenerate its data with `uv run python python/reference_cn.py`.

## Render a note

```bash
build-core/core/qs_render double out/double.wav note=48 hold=4 lfo=depth lforate=0.3 lfoamount=0.6
```

Presets: `harmonic`, `square`, `double`, `barrier`. Keys are listed at the top of
`tools/qs_render.cpp`. `uv run python tools/spectrograms.py <folder>` plots every WAV in a folder.

## How the sound is made

- **Probe**: psi is read at one point once per audio sample, so the partials are the
  system's energy levels (Re/Im output) or their differences (|psi|^2). The note sets
  how much simulated time passes per sample; the reference energy that maps to the note
  is the population-weighted spacing between adjacent levels near the packet's energy.
- **Scan**: psi across the classically allowed region is one band-limited wavetable
  cycle at the note pitch, while the simulation runs underneath at `scanSpeed`.
- **Modulation**: two LFOs move the potential (depth, width, sideways shift or tilt) while
  the note sounds, and knob moves on a held note act as sudden changes. An LFO can run in
  Hz or synced to the note (a ratio of its frequency): slow LFOs make partials glide, fast
  ones drive the particle, and depth at x2 on the harmonic well is parametric resonance.
  A prior-art search (2026-11-14) found no other synth moving the potential under a
  probed wavefunction; that is the result of a search, not proof.
- **Pitch**: the note sets the time scale, so intervals track the keyboard, but the
  loudest partial is often not the played note: Re/Im of the harmonic well sits an
  octave down (levels at (n+1/2)w), and the square well's partials follow n^2.

The solver is unitary, so a note never decays on its own: the ADSR shapes the output.

## Songs

`web/songs/` holds the built-in songs. The melodies are public domain. Each carol in
`scores/` holds verse 1 of the melody (voice or soprano line) with its lyrics, and the other
parts printed with it (alto, tenor and bass; a second voice and guitar; or piano),
transcribed from the IMSLP scan listed here. The melody was checked bar by bar against the
scan by a second reader, and each part against the scan. Greensleeves is the melody alone.

| Song | Notes | Source |
|---|---|---|
| The One Horse Open Sleigh (Pierpont, 1857) | the original Jingle Bells, with piano intro and postlude | https://imslp.org/wiki/Special:ReverseLookup/166827 |
| O Holy Night (Adam, 1847) | | https://imslp.org/wiki/Special:ReverseLookup/261700 |
| Stille Nacht (Gruber, 1818) | the original version, which differs from today's tune in three places | https://imslp.org/wiki/Special:ReverseLookup/877291 |
| The First Nowell | | https://imslp.org/wiki/Special:ReverseLookup/593459 |
| God Rest Ye Merry, Gentlemen | | https://imslp.org/wiki/Special:ReverseLookup/404686 |
| Hark! The Herald Angels Sing (Mendelssohn) | | https://imslp.org/wiki/Special:ReverseLookup/404689 |
| O Come, All Ye Faithful | | https://imslp.org/wiki/Special:ReverseLookup/404812 |
| Joy to the World (Antioch) | | https://imslp.org/wiki/Special:ReverseLookup/404758 |
| O Little Town of Bethlehem | Walford Davies' setting, not the Redner tune | https://imslp.org/wiki/Special:ReverseLookup/263625 |
| Shchedryk (Leontovych) | the whole piece, all four voices; the source of Carol of the Bells | https://imslp.org/wiki/Special:ReverseLookup/304704 |
| Greensleeves | the early Folger lute version, not the tune as usually sung | https://imslp.org/wiki/Special:ReverseLookup/895787 |

Jingle Bells (chorus and full) is the tune as usually sung today, written from memory.
The scans are not redistributed here.

## Licence

This repository's code is MIT licensed (see `LICENSE`).

The plugin links JUCE, which is licensed under AGPLv3 or a commercial JUCE licence. A
distributed plugin binary is therefore covered by the AGPL (or needs a JUCE licence);
the browser version and the engine in `core/` do not use JUCE.
