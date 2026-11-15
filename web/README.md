# Schrodinger synth in the browser

The engine in `../core/src/engine.cpp`, compiled unchanged to WebAssembly, running in an
AudioWorklet, with the plugin's parameters, presets and plot, over a background of the
note highway and the wavefunction's recent history as terrain.

## Build

Needs Emscripten (`em++` on PATH; built with 3.1.69) and Node.

```bash
./build.sh
```

It writes `qs.wasm` (standalone: no Emscripten JS glue, no imports, no threads, fixed
16 MiB memory) and regenerates `songs.js` from `songs/*.mid`.

## Serve

The page fetches `qs.wasm` and loads ES modules, so it must come from a web server, not
`file://`. `localhost` counts as a secure context, which AudioWorklet and Web MIDI need.

```bash
cd web
python3 -m http.server 8000
# open http://localhost:8000/
```

No COOP/COEP headers are needed: nothing uses SharedArrayBuffer.

## Play

- **Start audio** first (browsers only start audio after a click or key press). Pressing a
  key or Play also starts it, and a key resumes audio the browser left suspended (on touch
  and pen, the tap's release does), but not audio paused with **Pause audio**. A tap
  shorter than 30 ms, or one made while audio is starting, still sounds for 30 ms.
- On-screen keyboard: mouse, pen or touch; drag across keys to glide.
- Computer keyboard, by physical key position: `A W S E D F T G Y H U J K` play C to C,
  `Z` / `X` move an octave down / up.
- Web MIDI input is enabled with audio where the browser has it (not Safari). Unplugging a
  controller releases the notes it was holding.
- Songs: pick one and press Play. At a song's end, **Once** stops, **Loop song** plays it
  again and **Play all** (the default) plays the next one in the list after 1.5 s, wrapping
  round. A change of mode during a song applies at its end; the page remembers the mode in
  this browser. Load a `.mid` with the file picker or drop it anywhere on the page.
  Playback is monophonic with last-note priority, as in the plugin: overlapping notes
  glide. Where a pitch is struck again on the tick its previous note ends, the parser puts
  the note-off first, so it sounds twice.
- LFO 1 and LFO 2: with **Sync** off an LFO runs at Rate in Hz; with it on, at its Ratio
  to the note frequency (x 1/4 to x 8, the plugin's list). The control not in use is dimmed.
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

Copy the `.mid` into `songs/`, optionally give it a title in `songs/songs.json`, and run
`./build.sh` (or just `node tools/embed-songs.mjs`). For example:

```bash
cp ../out/song/o_holy_night.mid songs/ && node tools/embed-songs.mjs
```

## Files

| File | Role |
|---|---|
| `src/qs_wasm.cpp` | Flat C API over `qs::Engine`; documents the params, snapshot and analysis layouts |
| `worklet.js` | AudioWorkletProcessor: one engine, sample-accurate scheduled note events, snapshots at about 60 per second |
| `analysis-worker.js` | Web Worker with a second wasm instance that runs `analyse()` |
| `analysis.js` | Debounce of the analysis, as the plugin's analysis thread (publishes 0 while pending) |
| `main.js` | UI, parameter state, note input, Web MIDI, song player wiring, frame loop |
| `params.js` | Parameter ranges, defaults, groups and presets (mirrors the plugin) |
| `qs-api.js` | JS wrapper over `qs.wasm`, used by the worker and the tests |
| `plot.js` | Canvas2D wavefunction plot and its readout line |
| `landscape.js` | Background scenery: each snapshot becomes a phase-coloured terrain ridge at the piano's edge that flows to the horizon; drawn into a detached canvas that the highway paints under its road, so the page has one animated background layer |
| `midi.js`, `player.js` | MIDI file parser and the look-ahead scheduler |
| `keyboard.js` | On-screen piano and computer-keyboard play |
| `highway.js` | Note highway: the background road of song notes coming to the keys and live notes leaving them, and its snow |
| `scene.js` | Horizon, vanishing point and depth factor shared by the background layers |
| `songs.js` | Generated: the `songs/*.mid` files as base64 |
| `test/` | Node tests and the native harness |

## Test

```bash
node test/node_test.mjs
```

It rebuilds `qs.wasm`, builds `test/native_harness.cpp` with g++ from the same
`engine.cpp`, compares wasm with native sample by sample and `analyse()` by value, checks
presets and ranges against the plugin's sources, tests the MIDI parser, the scheduler, the
worklet (under stubbed AudioWorklet globals), the analysis debounce, the plot's scale, the
scenery and `main.js` (under a stub DOM: audio start and resume, Web MIDI, the song modes),
and reports the solver speed. It does not open a browser or play audio.
