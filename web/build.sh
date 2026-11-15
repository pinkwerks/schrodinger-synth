#!/usr/bin/env bash
# Builds web/qs.wasm from the engine (core/src/engine.cpp), the polyphonic wrapper and its
# SIMD lane kernels (core/src/poly.cpp, core/src/lanes.cpp), the formant voice
# (core/include/qs/voice.h) and the flat C API in web/src/qs_wasm.cpp, then regenerates
# web/songs.js from web/songs/*.mid.
#
# The module is standalone (no Emscripten JS glue): the page posts its bytes to the
# AudioWorklet and to the analysis worker, which instantiate it themselves. It has
# no threads, no SharedArrayBuffer and a fixed 16 MiB memory, so typed-array views
# over it never detach. It uses WebAssembly SIMD128 (-msimd128), which the lane kernel
# needs (f64x2); lanes.cpp is compiled without floating-point contraction, as in
# core/CMakeLists.txt, so no compiler fuses its multiplies and adds.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"

exports=(
  qs_param_count qs_snapshot_header qs_max_grid qs_analysis_count
  qs_malloc qs_free qs_create qs_destroy qs_prepare qs_set_params
  qs_set_reference_energy qs_set_drive qs_note_on qs_note_off qs_set_pitch qs_process
  qs_active qs_substeps qs_substep_need qs_set_max_substeps qs_dt qs_sim_time qs_norm qs_step qs_snapshot qs_analyse
  qs_voice_fields qs_voice_capacity qs_voice_reset qs_voice_prepare qs_voice_enable
  qs_voice_enabled qs_voice_vowel qs_voice_set_vowel qs_voice_set_now qs_voice_schedule
  qs_voice_clear qs_voice_pending qs_voice_now qs_voice_process
  qs_poly_create qs_poly_destroy qs_poly_prepare qs_poly_set_params qs_poly_set_reference_energy qs_poly_set_drive
  qs_poly_set_polyphony qs_poly_polyphony qs_poly_max_voices qs_poly_note_on qs_poly_note_off
  qs_poly_set_pitch qs_poly_set_pitch_bend qs_poly_all_notes_off qs_poly_process qs_poly_snapshot
  qs_poly_active_voices qs_poly_set_pass_budget qs_poly_pass_budget qs_poly_lane_isa
  qs_poly_set_lane_isa qs_poly_set_stepping qs_poly_lane_residual qs_poly_voice_substeps
  qs_poly_voice_sounding
)
list=$(printf '"_%s",' "${exports[@]}")
list="[${list%,}]"

flags=(-O3 -msimd128 -std=c++17 -fno-exceptions -fno-rtti -I "$root/core/include")
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
em++ "${flags[@]}" -ffp-contract=off -c "$root/core/src/lanes.cpp" -o "$tmp/lanes.o"

em++ "${flags[@]}" \
  "$root/core/src/engine.cpp" "$root/core/src/poly.cpp" "$tmp/lanes.o" "$here/src/qs_wasm.cpp" \
  --no-entry \
  -sSTANDALONE_WASM=1 \
  -sEXPORTED_FUNCTIONS="$list" \
  -sINITIAL_MEMORY=16777216 -sALLOW_MEMORY_GROWTH=0 -sSTACK_SIZE=262144 \
  -sFILESYSTEM=0 -sASSERTIONS=0 \
  -o "$here/qs.wasm"

echo "built $here/qs.wasm ($(stat -c %s "$here/qs.wasm") bytes) from engine.cpp sha256 $(sha256sum "$root/core/src/engine.cpp" | cut -c1-16)"

node "$here/tools/embed-songs.mjs"
