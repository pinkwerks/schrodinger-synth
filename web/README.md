# Schrodinger synth in the browser

The engine in `../core/src/engine.cpp` and its polyphonic wrapper `../core/src/poly.cpp`,
compiled unchanged to WebAssembly, running in an AudioWorklet, with the plugin's parameters,
presets and plot, over a background of the note highway and the wavefunction's recent
history as terrain.

## Build

Needs Emscripten (`em++` on PATH; built with 3.1.69) and Node.

```bash
./build.sh
```

It writes `qs.wasm` (standalone: no Emscripten JS glue, no imports, no threads, fixed
16 MiB memory) from `engine.cpp`, `poly.cpp` and its lane kernels in `lanes.cpp` (the
WebAssembly SIMD128 kernel, f64x2), and the formant voice in `../core/include/qs/voice.h`,
and regenerates `songs.js` from `songs/*.mid` and their choir timelines in `songs/voice/`.
The module uses SIMD128, as it already did for `engine.cpp`.

## Serve

The page fetches `qs.wasm` and loads ES modules, so it must come from a web server, not
`file://`. `localhost` counts as a secure context, which AudioWorklet and Web MIDI need.

```bash
cd web
python3 -m http.server 8000
# open http://localhost:8000/
```

No COOP/COEP headers are needed: nothing uses SharedArrayBuffer.

GitHub Pages serves what `tools/build-site.mjs` builds from the committed files. A browser
keeps each file from Pages for 10 minutes, so every version's files get a folder of their
own (`v/<commit>/`) and only `index.html` stays at one URL: a page always runs the scripts
it was published with. To build it locally: `node tools/build-site.mjs /path/to/an/empty/folder`.

## Play

- Audio starts with the first click, tap or key press anywhere on the page (browsers only
  start audio inside a user gesture), and has no button of its own. A key resumes audio
  the browser left suspended (on touch and pen, the tap's release does). A tap shorter than 30 ms, or one made while audio is
  starting, still sounds for 30 ms.
- On-screen keyboard: mouse, pen or touch; drag across keys to glide.
- Computer keyboard, by physical key position: `A W S E D F T G Y H U J K` play C to C,
  `Z` / `X` move an octave down / up.
- Web MIDI input is enabled when audio starts, where the browser has it (not Safari). Unplugging a
  controller releases the notes it was holding.
- Songs: pick one and press **Play**, beside the song or at the top of the page; **Pause** stops it at once and Play picks it up where
  it was (another song, All notes off or Reset all start over). Only the song pauses: the
  keys, the piano and MIDI play on. At a song's end, **Once** stops, **Loop song** plays it
  again and **Play all** (the default) plays the next one in the list after 1.5 s, wrapping
  round. A change of mode during a song applies at its end; the page remembers the mode in
  this browser. Load a `.mid` with the file picker or drop it anywhere on the page.
  The player sends every track's notes; what plays where is set by **Voices** (below).
  Where a pitch is struck again on the tick its previous note in the same track ends, the
  parser puts the note-off first, so it sounds twice.
- **Voices** (next to Choir) is the plugin's Voices: Mono, or 2 to 8 notes at once, each
  its own simulation; the default is 6, and Mono on a phone. In Mono the one engine plays with last-note
  priority, as in the plugin, so overlapping notes glide; a built-in song plays its melody
  alone (its first track; the road still shows the other parts), and a loaded `.mid`, which
  names no melody, plays every track into that one voice. With 2 to 8, every note gets a
  voice of its own (a unison between two parts is two voices); past that count the note
  released longest ago, or else the oldest held one, is taken over with a 5 ms fade. A
  built-in song's melody plays on a voice of its own besides those, the one the choir
  sings, so no other note takes it over, and its other parts on the 2 to 8: the four-part
  carols need 3 more voices, Stille Nacht 5, O Holy Night 6 and The One Horse Open Sleigh 7.
  The voices are mixed through the plugin's soft curve, tanh(1.08 x sum), the melody as one
  of them; pitch bend moves every voice; the 30 ms minimum gate for a tap holds per key.
  On Probe presets in the browser every poly voice takes at most 2 solver steps per sample
  (as the plugin without AVX2), where Mono gives a note up to 6. That holds for live keys
  too, so at the default Voices 4 notes on Harmonic from D#5 up go flat: by the table in
  `../core/include/qs/poly.h` the note pitch at C7 is 37 cents flat at 2 steps against 4
  at 6, and at E7 57 against 7. The melody's own voice takes at most 3 (in tune to A5),
  its choir's second engine included (see Choir). Scan presets are not capped. A
  change of Voices applies at once: notes keep sounding where they started, leaving poly
  fades its voices out over 5 ms, and Mono is then bit for bit what it always was. The plot
  shows the melody while it sounds, otherwise the newest poly voice. Every load starts at
  6 voices, or Mono on a phone (a screen whose short side is under 600 px, where the
  computer-keyboard help bar over the piano, with All notes off, is left out too), and a link carries Voices (`voices=`) when it is not the opener's default.
  Cost, in microseconds per 128-sample quantum (2667 is real time at 48 kHz), Harmonic, the
  whole worklet on the development laptop (2026-11-15, load average 8 to 20 from other
  work), mean over 1 to 4 s, Node 24 and Chrome 157 headless (an OfflineAudioContext, no
  audio output) within 10% of each other: every voice at 2 steps (A4 or C5 up) costs about
  750 with 4 voices and 1450 to 1600 with 8, at A2 (1 step) 380 and 750 to 800; a built-in
  song's melody on its own voice with the choir at +1 adds 600 to 900; the dearest mono note
  (A6, 6 steps) costs about 1700. So the default 4 stays under what one high mono note costs,
  a sung melody included (about 1430); 8 voices of high notes with a sung melody take 85 to
  90% of the quantum on this laptop, which leaves real time no margin. Measured in real
  time on the same laptop (2026-11-15, Chrome 157 headless, muted, no output device; the
  context's `playbackStats` and the DevTools render capacity; one run per setting, the load
  average 3 to 16 at the start of a run and 12 to 17 by its end, the headless browser
  included), the whole One Horse Open Sleigh on Harmonic, the densest song (it uses 7 poly
  voices): with 8 voices 731 underruns, 7.8 s of 64 s, render capacity up to 0.998 (mean
  0.63); with 7 325, 3.5 s; with 6 86, 0.9 s; with 5 100, 1.1 s; with 4 none (up to 0.95,
  mean 0.54), and none with the key moved +2 and an octave up mid-song (up to 0.997); in
  Mono none (up to 0.81, mean 0.30). So 5 voices and more can underrun on a dense song, and
  4 kept up with little to spare; the default of 6 trades that for every part of the
  carols. On Scan presets such as the Barrier box (the page opens
  on it) a voice steps once per 64-sample hop: 4 voices cost about 160 and 8 about 330, with
  a sung melody and the choir at +1 about 260 and 440 (Node, load average 7).
- **Choir** (next to the song controls) sings with the note: a formant voice
  (`qs::Voice`: four Klatt resonators and band-passed noise) shapes a copy of the sound,
  and **Mix** sets the plain note against it: 0 the note alone, 1 the choir alone, 0.5
  (the default) both. The two are matched in loudness first: slow followers (0.4 s) of
  each part's level give their ratio r, at most 18 dB either way, and at mix m the note
  goes out at cos(m x 90 degrees) x r^-m and the choir at sin(m x 90 degrees) x r^(1 - m).
  The ratio starts at 1 and moves at the followers' pace. At 0.5 both sit at the
  geometric mean of their levels. In Node on a note held 2.5 s (levels from 0.64 s on),
  the two parts are within about 1 dB on Harmonic and Barrier box at A3 and A4, where
  plain equal power left one part up to 16 dB under the other. The vowel and the
  wavefunction move the choir's level faster than that: on a line of 0.3 s notes with a
  vowel each, 0.6 s windows of the two parts are 0 to 13 dB apart (Harmonic at +1),
  and Barrier box's choir starts about 30 dB under the note, so on the first note the
  note dips by up to 9 dB from about 0.2 s to 0.8 s. Where the two together could pass full scale, a soft knee takes
  the sum under 1: it starts at (3 - B) / 2 for a gain sum B, never below 0.5, and is the
  identity at both ends, so mix 0 is bit for bit the choir off and mix 1 the choir alone.
  A change of Mix ramps over one 128-sample block. **Octave** is where the choir sings:
  -1, Unison, +1 (the default) or +2. Unison shapes the note's own sound; the others shape
  a second engine, with the same settings and the same reference energy as the note, that
  plays every note at that octave on the same samples (it joins a note already held with
  its own attack). At Mix 0 the second engine does not run. Octave -1 also scales the
  formants F1 to F4 by 0.8 and their bandwidths by 0.9, lowering the vowels (women's
  averages from Hillenbrand et al. 1995) towards a bass's; the consonant noise band stays
  where it is. A change of Octave while the choir sounds fades the choir out and in over
  two blocks while the note keeps its level. Mix and Octave are dimmed while the choir is
  off and can still be set. A built-in song then sings
  its lyrics, from the phoneme timeline in `songs/voice/<name>.json` on the clock of its
  `.mid`; keys, the piano, MIDI input and a loaded `.mid` hold the **Vowel** (ah, eh, ee,
  oh, oo). A new vowel glides in over 20 ms, or after the song when one is singing.
  Pause and the end of a song silence the choir over 20 ms (voicing and noise off, the
  song's last formants kept), so the release does not turn into the vowel; the vowel
  returns once the sound has ended, or at once with a key played. A song's first
  consonant starts with its first note; in **Loop song** the noise of the song's end
  fades out across the gap. The consonant noise follows Gain (at full level from the
  default 0.5 up). Transposition leaves the formants where they are. Turning the choir
  on or off fades over one 128-sample block.
  Vowel, Mix and Octave are remembered in this browser; the choir itself starts off on every
  load. None of the four is part of the link. The choir is off by default: on the default Harmonic preset (Re / Im) the vowels hardly
  differ (power 300-600 Hz over 800-1100 Hz, ee against ah, is 1.0 to 1.2 times, against
  280 to 9600 times on Square well, Double well and Barrier box), and on those four presets the choir alone
  (Mix 1) moves by -13 to +15 dB with the vowel and the note, with 14% of samples in the
  output saturation for "ah" at 220 Hz on Harmonic (measured 2026-11-14 at 220 and
  440 Hz). The voice costs about 1% of one core. The second engine
  costs as much again as the note or more, since a higher note takes more solver steps,
  so on Probe presets the two engines together take at most 6 steps per sample, what the
  dearest single note takes: where the chosen octave would pass that, the choir sings
  the nearest octave towards unison that fits (on Harmonic, +2 sings +1 from E4 up, +1
  and +2 sing in unison from E5 up, and -1 from E6 up). Turning the choir on switches
  Voices to Mono, where every note sings, and turning it off gives back the count it
  replaced, unless Voices was changed in between. With Voices 2 to 8 the choir sings
  a built-in song's melody only (its own voice: the other parts, the keys, the piano and
  MIDI play plain), and the melody and the second engine together take at most 3 steps
  (the melody's cap), the second engine never capped: on Harmonic, +1 and +2 sing +1 up to
  D4 and in unison above, and -1 sings up to D5. A legato note can move
  it towards unison; a note started from silence, or a new Octave, moves it back. In Node on the
  development laptop (2026-11-14, microseconds per 2667 us block, mean, Mix 0.5),
  Harmonic at A3 costs 287 with the choir off, 302 in unison, 583 at -1, 869 at +1 and
  1143 at +2; at A5 846 off and 1435 at -1, and at A6 1687 off and about 1700 at any octave,
  with no block over the budget. Scan presets such as Barrier box cost about 100 at any
  octave and are not limited.
- LFO 1 and LFO 2: with **Sync** off an LFO runs at Rate in Hz; with it on, at its Ratio
  to the note frequency (x 1/4 to x 8, the plugin's list). The control not in use is dimmed.
- The controls are the plugin's, with its hover help and its rules for what each mode
  shows (Barriers only on the Barrier box, Probe point and Probe width only in Probe,
  Probe point not in Position output). **Drive to** is dimmed while the analysis finds no
  level the drive can reach. Once audio has started, the plot follows the knobs with no
  note held: it shows the landscape and, faint and marked `[preview]`, the packet the next
  note starts from. Before audio has started there is no engine, so the plot waits.
- The note highway is the page's background: a road from the horizon down to the
  piano, continuing under its see-through keys. A song's notes come down it as snowy
  mountains (3.5 s ahead) and reach their keys as they sound; notes you play grow from
  their key while held and recede up the road after release. Notes beyond the keys show
  as small gold peaks at the road's edge.
- The ground the road crosses is the wavefunction's last five seconds: each snapshot
  becomes a ridge at the piano's edge (height |psi|^2, crest hue the phase arg psi, snow
  white at the peaks, V as a dark terrain behind the newest) and flows to the horizon at
  the speed of a released note, so a bouncing packet draws zig-zag mountain ranges on
  both sides of the road. The grid spans three viewport widths at the piano's edge.
- Transpose (Key -/+ in semitones, Oct -/+) shifts everything played: songs, both
  keyboards and MIDI input. Click the readout to reset it. A held note keeps its pitch;
  a playing song changes from its next scheduled note. Z / X still choose which keys
  the computer keyboard plays.
- Double-click a slider to reset it to its default.

## Adding a song

Copy the `.mid` into `songs/`, optionally give it a title in `songs/songs.json` and a
choir timeline in `songs/voice/<name>.json` (`{"fields": 13, "frames": [[t, 13 values],
...]}`, t in seconds on the `.mid`'s clock, a multiple of 1e-4 s), and run `./build.sh`
(or just `node tools/embed-songs.mjs`). For example:

```bash
cp ../out/song/o_holy_night.mid songs/ && node tools/embed-songs.mjs
```

A song in `songs/` is taken to have its melody in its first track (track 0), as
`../tools/score_to_midi.py` writes it: that track plays on the voice the choir sings, with
last-note priority at any Voices, so a single-track file of chords plays one note at a time
there, and in Mono its other tracks are not played. Load such a file with the file picker
instead, where every track's notes get voices of their own.

## Files

| File | Role |
|---|---|
| `src/qs_wasm.cpp` | Flat C API over `qs::Engine` and the `qs::Voice` each engine owns, and over `qs::PolyEngine`; documents the params, snapshot, analysis and voice-frame layouts |
| `worklet.js` | AudioWorkletProcessor: the engine and its voice, the choir's second engine an octave away, the choir mix, the `qs::PolyEngine` for Voices 2 to 8 and the routing of notes between them, sample-accurate scheduled note events and voice frames, snapshots at about 60 per second |
| `analysis-worker.js` | Web Worker with a second wasm instance that runs `analyse()` |
| `analysis.js` | Debounce of the analysis, as the plugin's analysis thread (publishes 0 while pending); the drive's level pair travels to the worklet with each eRef |
| `main.js` | UI, parameter state, note input, Web MIDI, song player wiring, frame loop |
| `params.js` | Parameter ranges, defaults, groups and presets (mirrors the plugin) |
| `qs-api.js` | JS wrapper over `qs.wasm`, used by the worker and the tests |
| `plot.js` | Canvas2D wavefunction plot and its readout line |
| `landscape.js` | Background scenery: each snapshot becomes a phase-coloured terrain ridge at the piano's edge that flows to the horizon; drawn into a detached canvas that the highway paints under its road, so the page has one animated background layer |
| `midi.js`, `player.js` | MIDI file parser (formats 0 and 1: every track's notes merged in time order, each event with its track index and channel) and the look-ahead scheduler (every track's notes with their track, the melody marked when the song names it, and choir frames) |
| `voice.js` | The vowel names and the decoder of a song's embedded choir timeline |
| `keyboard.js` | On-screen piano and computer-keyboard play |
| `highway.js` | Note highway: the background road of song notes coming to the keys and live notes leaving them, and its snow |
| `scene.js` | Horizon, vanishing point and depth factor shared by the background layers |
| `songs.js` | Generated: the `songs/*.mid` files as base64, and their choir timelines as indices into one palette of the distinct frames |
| `test/` | Node tests and the native harness |

## Test

```bash
node test/node_test.mjs
```

It rebuilds `qs.wasm`, builds `test/native_harness.cpp` with g++ from the same
`engine.cpp`, `poly.cpp` and `lanes.cpp`, compares wasm with native sample by sample and
`analyse()` by value (the drive's level pair included, and the drive running at its gap
mid-note), checks presets, ranges, choice lists, help and which knobs each mode shows
against the plugin's sources, tests the MIDI parser (also on a multi-part score it converts
with `../tools/score_to_midi.py`, run with `python3`), the scheduler, the
worklet (under stubbed AudioWorklet globals), the choir (embedded timelines against their
JSON, the voice in wasm against native, voice frames landing on the sample
`round(T * sampleRate)`, choir off bit-identical to the engine alone, mix 0 bit-identical
to choir off and mix 1 unison to the choir alone, the second engine's note events,
render splits, pitch and reference energy, the step budget, the bass formants at -1,
the octave change's fade, the Mix ramp, the loudness match and the knee, the cost per
block at each octave, the player's frames across loop passes), the poly voices (the
SIMD128 kernel against the portable one and the scalar sweep, wasm against native, and
the worklet with Voices 2 to 8 against direct `PolyEngine` calls: chords, releases, steals,
the melody's own voice in the mix curve, bend, the gate (a deferred release kept with its engine
across All notes off and a change of Voices), the melody's step cap on Probe only, snapshots,
the choir on the melody only, Mono bit for bit after poly, the cost per quantum), the analysis debounce, the plot's
scale, the scenery, the published site's files and `main.js` (under a stub DOM: audio start and resume, Web MIDI, the
song modes, the choir's settings and Voices, also read back from storage at load, and the
link),
and reports the solver speed. It does not open a browser or play audio.
