// MIDI file player: schedules a parsed song's note events ahead on the
// AudioContext clock and posts them to the worklet with absolute times. The
// worklet applies them sample-accurately. Every track's notes go out, each with the
// index of the track it came from:
//   { type: 'noteOn' | 'noteOff', note, time, source: 'song', track, velocity (on), melody? }
// A song that names its melody track (song.melodyTrack, a track index) also marks every
// note melody: true on that track and false on the others. The worklet decides what
// plays where (worklet.js, "Voices"): in mono, last-note priority on one engine, so
// overlapping notes glide as in the plugin, and only the melody of a song that names it;
// with Voices 2 to 8, every part on a voice of its own.
//
// A song may carry a choir timeline, song.voice = { times, frames } (voice.js):
// its frames go out with the notes, same start and loop passes, as
//   { type: 'voiceFrames', times: Float64Array (absolute seconds), frames: Float32Array }
// A frame goes out once the frame before it is within the lookahead (the first of a
// pass, once it is itself), so the voice always has the end of the span it is gliding
// along, however far apart two frames are. The first batch of a pass carries
// hold: true and start (the pass's start in seconds): the worklet holds the shape
// until the pass starts instead of gliding to its first frame across the start delay
// or the loop gap.
// The player posts { type: 'voiceClear' } when a song starts, stops or ends, so the
// choir goes back to the live vowel; a song without a timeline leaves it there.
// Transposition does not touch the frames (formants do not follow the pitch).
//
// Dependencies are injected so the scheduler runs unchanged under Node:
//   now()        current AudioContext time in seconds
//   post(msg)    send a message to the worklet
//   setTimer(fn, ms) / clearTimer(id)

export const SONG_SOURCE = 'song';
const VOICE_FIELDS = 13;

export class SongPlayer {
  constructor({ now, post, setTimer = setInterval, clearTimer = clearInterval, lookahead = 0.3, interval = 25, onEnd = null }) {
    this.now = now;
    this.post = post;
    // Wrapped: browsers throw "Illegal invocation" if setInterval is called as a
    // method of another object (this.setTimer(...)).
    this.setTimer = (fn, ms) => setTimer(fn, ms);
    this.clearTimer = (id) => clearTimer(id);
    this.lookahead = lookahead;  // seconds scheduled ahead of now()
    this.interval = interval;    // ms between scheduling passes
    this.onEnd = onEnd;
    this.timer = null;
    this.song = null;
    this.loop = false;
    this.loopGap = 0.5;          // seconds of silence between loop passes
  }

  get playing() { return this.timer !== null; }

  // Length of one pass, including the gap before the next loop pass.
  passLength() { return this.song.duration + this.loopGap; }

  // `from` (seconds into the song) resumes a paused song there: the notes before it are
  // skipped, and the choir starts from the frame it was gliding from.
  start(song, { loop = this.loop, startDelay = 0.1, from = 0 } = {}) {
    if (!this.stop()) this.post({ type: 'voiceClear' });  // the voice holds until the first pass starts
    this.song = song;
    this.loop = loop;
    from = Math.min(Math.max(0, from), song.duration);
    this.t0 = this.now() + startDelay - from;
    this.pass = 0;
    this.index = 0;
    while (this.index < song.events.length && song.events[this.index].time < from) this.index++;
    this.voiceIndex = 0;
    const times = song.voice ? song.voice.times : [];
    while (this.voiceIndex + 1 < times.length && times[this.voiceIndex + 1] <= from) this.voiceIndex++;
    this.timer = this.setTimer(() => this.tick(), this.interval);
    this.tick();
  }

  // Turning loop off ends the song after the pass now playing. When the next pass
  // is already set up but none of its notes is posted (the last lookahead of a pass,
  // or the gap), step back so the pass that just played is the last.
  setLoop(loop) {
    if (!loop && this.loop && this.timer !== null && this.pass > 0 && this.index === 0) {
      this.pass--;
      this.index = this.song.events.length;
      this.voiceIndex = this.song.voice ? this.song.voice.times.length : 0;  // flushed before the pass moved on
    }
    this.loop = loop;
  }

  // Seconds into the current pass, for a progress display.
  position() {
    if (!this.playing) return 0;
    return Math.max(0, this.now() - this.t0 - this.pass * this.passLength());
  }

  tick() {
    if (!this.song) return;
    const horizon = this.now() + this.lookahead;
    const events = this.song.events;
    const melody = Number.isInteger(this.song.melodyTrack) ? this.song.melodyTrack : -1;
    for (;;) {
      const base = this.t0 + this.pass * this.passLength();
      while (this.index < events.length && base + events[this.index].time < horizon) {
        const e = events[this.index++];
        const track = e.track || 0;
        const msg = { type: e.type, note: e.note, time: base + e.time, source: SONG_SOURCE, track };
        if (e.type === 'noteOn') msg.velocity = e.velocity;
        if (melody >= 0) msg.melody = track === melody;
        this.post(msg);
      }
      this.postVoice(base, horizon);
      if (this.index < events.length) return;
      // every event of this pass is scheduled
      const end = base + this.song.duration;
      if (this.loop) {
        if (end < horizon) {
          // the pass's last frames (a timeline may end a little after the last note)
          // go before the next pass's first; any past the loop gap are dropped
          this.postVoice(base, base + this.passLength());
          this.post({ type: 'allNotesOff', time: end, source: SONG_SOURCE });
          this.pass++;
          this.index = 0;
          this.voiceIndex = 0;
          continue;
        }
        return;
      }
      if (this.now() >= end) {
        this.post({ type: 'allNotesOff', time: end, source: SONG_SOURCE });
        this.post({ type: 'voiceClear' });
        this.clearTimer(this.timer);
        this.timer = null;
        if (this.onEnd) this.onEnd();
      }
      return;
    }
  }

  // Posts this pass's choir frames as one batch: each frame whose predecessor is due
  // before `until` (frame 0 once it is itself), none at or past the loop gap's end.
  postVoice(base, until) {
    const v = this.song.voice;
    if (!v) return;
    const from = this.voiceIndex;
    const n = v.times.length, gapEnd = this.loop ? this.passLength() : Infinity;
    let to = from;
    while (to < n && base + v.times[to === 0 ? 0 : to - 1] < until && v.times[to] < gapEnd) to++;
    if (to === from) return;
    this.voiceIndex = to;
    const times = new Float64Array(to - from);
    for (let k = from; k < to; ++k) times[k - from] = base + v.times[k];
    const msg = { type: 'voiceFrames', times, frames: v.frames.slice(from * VOICE_FIELDS, to * VOICE_FIELDS), source: SONG_SOURCE };
    if (from === 0) { msg.hold = true; msg.start = base; }
    this.post(msg);
  }

  // Drops everything already queued in the worklet for the song, then releases, and
  // returns the choir to the live vowel. Returns whether a song was playing.
  stop() {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
      this.post({ type: 'voiceClear' });
      this.post({ type: 'cancel', source: SONG_SOURCE });
      this.post({ type: 'allNotesOff' });
      return true;
    }
    return false;
  }
}
