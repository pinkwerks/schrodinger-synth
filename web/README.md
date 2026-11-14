# Schrodinger synth in the browser

The engine in `../core/src/engine.cpp`, compiled unchanged to WebAssembly, running in an
AudioWorklet, with the plugin's parameters, presets, plot and waterfall.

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
  key or Play also starts it.
- On-screen keyboard: mouse, pen or touch; drag across keys to glide.
- Computer keyboard, by physical key position: `A W S E D F T G Y H U J K` play C to C,
  `Z` / `X` move an octave down / up.
- Web MIDI input is enabled with audio where the browser has it (not Safari).
- Songs: pick one and press Play; Loop repeats it. Load a `.mid` with the file picker or
  drop it anywhere on the page. Playback is monophonic with last-note priority, as in the
  plugin: overlapping notes glide.
- LFO 1 and LFO 2: with **Sync** off an LFO runs at Rate in Hz; with it on, at its Ratio
  to the note frequency (x 1/4 to x 8, the plugin's list). The control not in use is dimmed.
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
| `plot.js`, `waterfall.js` | Canvas2D wavefunction plot and WebGL2 history waterfall |
| `midi.js`, `player.js` | MIDI file parser and the look-ahead scheduler |
| `keyboard.js` | On-screen piano and computer-keyboard play |
| `songs.js` | Generated: the `songs/*.mid` files as base64 |
| `test/` | Node tests and the native harness |

## Test

```bash
node test/node_test.mjs
```

It rebuilds `qs.wasm`, builds `test/native_harness.cpp` with g++ from the same
`engine.cpp`, compares wasm with native sample by sample and `analyse()` by value, checks
presets and ranges against the plugin's sources, tests the MIDI parser, the scheduler, the
worklet (under stubbed AudioWorklet globals), the analysis debounce and `main.js` (under a
stub DOM), and reports the solver speed. It does not open a browser or play audio.
