// The choir's data on the main thread: the live vowels and the decoding of a song's
// embedded timeline (songs.js, written by tools/embed-songs.mjs).
//
// A decoded timeline is { times: Float64Array (seconds from the song's start, on the
// clock of its .mid), frames: Float32Array (VOICE_FIELDS floats per time) }; the song
// player schedules it with the notes and the worklet's qs::Voice plays it.
export const VOICE_FIELDS = 13;  // qs::kVoiceFields (src/qs_wasm.cpp)
export const VOWELS = ['ah', 'eh', 'ee', 'oh', 'oo'];  // qs::voiceVowel(0..4)

export function decodeVoice(voice, palette, tick = 1e4) {
  if (!voice || !Array.isArray(voice.dt) || !Array.isArray(voice.i) || voice.dt.length !== voice.i.length) return null;
  const n = voice.dt.length;
  const times = new Float64Array(n), frames = new Float32Array(n * VOICE_FIELDS);
  let t = 0;
  for (let k = 0; k < n; ++k) {
    t += voice.dt[k];
    times[k] = t / tick;  // the integer count of steps divided once: exactly the JSON's decimal
    const f = palette[voice.i[k]];
    if (!f || f.length !== VOICE_FIELDS) return null;
    frames.set(f, k * VOICE_FIELDS);
  }
  return n > 0 ? { times, frames } : null;
}
