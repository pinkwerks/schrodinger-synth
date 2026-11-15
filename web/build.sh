#!/usr/bin/env bash
# Builds web/qs.wasm from the unchanged engine (core/src/engine.cpp) and formant
# voice (core/include/qs/voice.h) plus the flat C API in web/src/qs_wasm.cpp, then regenerates web/songs.js from web/songs/*.mid.
#
# The module is standalone (no Emscripten JS glue): the page posts its bytes to the
# AudioWorklet and to the analysis worker, which instantiate it themselves. It has
# no threads, no SharedArrayBuffer and a fixed 16 MiB memory, so typed-array views
# over it never detach.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"

exports=(
  qs_param_count qs_snapshot_header qs_max_grid qs_analysis_count
  qs_malloc qs_free qs_create qs_destroy qs_prepare qs_set_params
  qs_set_reference_energy qs_set_drive qs_note_on qs_note_off qs_set_pitch qs_process
  qs_active qs_substeps qs_dt qs_sim_time qs_norm qs_step qs_snapshot qs_analyse
  qs_voice_fields qs_voice_capacity qs_voice_reset qs_voice_prepare qs_voice_enable
  qs_voice_enabled qs_voice_vowel qs_voice_set_vowel qs_voice_set_now qs_voice_schedule
  qs_voice_clear qs_voice_pending qs_voice_now qs_voice_process
)
list=$(printf '"_%s",' "${exports[@]}")
list="[${list%,}]"

em++ -O3 -msimd128 -std=c++17 -fno-exceptions -fno-rtti \
  -I "$root/core/include" \
  "$root/core/src/engine.cpp" "$here/src/qs_wasm.cpp" \
  --no-entry \
  -sSTANDALONE_WASM=1 \
  -sEXPORTED_FUNCTIONS="$list" \
  -sINITIAL_MEMORY=16777216 -sALLOW_MEMORY_GROWTH=0 -sSTACK_SIZE=262144 \
  -sFILESYSTEM=0 -sASSERTIONS=0 \
  -o "$here/qs.wasm"

echo "built $here/qs.wasm ($(stat -c %s "$here/qs.wasm") bytes) from engine.cpp sha256 $(sha256sum "$root/core/src/engine.cpp" | cut -c1-16)"

node "$here/tools/embed-songs.mjs"
