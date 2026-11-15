// MIDI file player: schedules a parsed song's note events ahead on the
// AudioContext clock and posts them to the worklet with absolute times. The
// worklet applies them sample-accurately and plays them monophonically with last
// note priority, so overlapping notes glide as in the plugin.
//
// Dependencies are injected so the scheduler runs unchanged under Node:
//   now()        current AudioContext time in seconds
//   post(msg)    send a message to the worklet
//   setTimer(fn, ms) / clearTimer(id)

export const SONG_SOURCE = 'song';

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

  start(song, { loop = this.loop, startDelay = 0.1 } = {}) {
    this.stop();
    this.song = song;
    this.loop = loop;
    this.t0 = this.now() + startDelay;
    this.pass = 0;
    this.index = 0;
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
    for (;;) {
      const base = this.t0 + this.pass * this.passLength();
      while (this.index < events.length && base + events[this.index].time < horizon) {
        const e = events[this.index++];
        const msg = { type: e.type, note: e.note, time: base + e.time, source: SONG_SOURCE };
        if (e.type === 'noteOn') msg.velocity = e.velocity;
        this.post(msg);
      }
      if (this.index < events.length) return;
      // every event of this pass is scheduled
      const end = base + this.song.duration;
      if (this.loop) {
        if (end < horizon) {
          this.post({ type: 'allNotesOff', time: end, source: SONG_SOURCE });
          this.pass++;
          this.index = 0;
          continue;
        }
        return;
      }
      if (this.now() >= end) {
        this.post({ type: 'allNotesOff', time: end, source: SONG_SOURCE });
        this.clearTimer(this.timer);
        this.timer = null;
        if (this.onEnd) this.onEnd();
      }
      return;
    }
  }

  // Drops everything already queued in the worklet for the song, then releases.
  stop() {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
      this.post({ type: 'cancel', source: SONG_SOURCE });
      this.post({ type: 'allNotesOff' });
    }
  }
}
