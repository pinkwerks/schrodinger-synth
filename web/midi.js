// Standard MIDI File parser (formats 0 and 1), a port of parseMidi() in
// tools/qs_song.cpp: note on/off from every track merged by tick, running status,
// and the tempo map applied across all tracks. Each event carries the index of the
// track it came from (0 in a format 0 file; tools/score_to_midi.py puts the melody in
// track 0 and one part per track after it) and its channel. Within a tick, a note-off
// that ends a note its track began on an earlier tick comes first, so a pitch struck
// again where it ends sounds twice; everything else keeps file order (a zero-length
// note stays on then off, and tracks come in file order).

export function parseMidi(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let p = 0;
  const u8 = () => {
    if (p >= b.length) throw new Error('unexpected end of MIDI data');
    return b[p++];
  };
  const be = (n) => { let v = 0; while (n--) v = v * 256 + u8(); return v; };
  const varlen = () => { let v = 0, c; do { c = u8(); v = v * 128 + (c & 0x7f); } while (c & 0x80); return v; };

  if (be(4) !== 0x4d546864) throw new Error('not a MIDI file (no MThd)');
  const hlen = be(4);
  const format = be(2);
  const ntrk = be(2);
  const div = be(2);
  if (div & 0x8000) throw new Error('SMPTE time division is not supported');
  if (div === 0) throw new Error('invalid MIDI time division (0 ticks per quarter note)');
  const tpq = div;
  p += hlen - 6;

  const raw = [];  // { tick, order, kind: 0 off | 1 on | 2 tempo, note, vel, tempo, track, channel }
  const trackNames = [];  // each track's first name meta (FF 03), '' if none
  let order = 0;
  for (let t = 0; t < ntrk; ++t) {
    trackNames.push('');
    if (be(4) !== 0x4d54726b) throw new Error('bad track header (no MTrk)');
    const len = be(4);
    const end = p + len;
    let tick = 0;
    let status = 0;
    while (p < end) {
      tick += varlen();
      const c = u8();
      if (c === 0xff) {
        const type = u8();
        const mlen = varlen();
        if (type === 0x51 && mlen === 3) raw.push({ tick, order: order++, kind: 2, tempo: be(3) });
        else if (type === 0x03 && !trackNames[t] && p + mlen <= end) {
          trackNames[t] = new TextDecoder().decode(b.subarray(p, p + mlen));
          p += mlen;
        } else p += mlen;
        continue;
      }
      if (c === 0xf0 || c === 0xf7) { p += varlen(); continue; }
      let d1;
      if (c & 0x80) { status = c; d1 = u8(); } else { d1 = c; }  // running status
      const hi = status & 0xf0;
      if (hi === 0xc0 || hi === 0xd0) continue;  // one data byte
      const d2 = u8();
      const channel = status & 0x0f;
      if (hi === 0x90 && d2 > 0) raw.push({ tick, order: order++, kind: 1, note: d1, vel: d2, track: t, channel });
      else if (hi === 0x80 || hi === 0x90) raw.push({ tick, order: order++, kind: 0, note: d1, vel: 0, track: t, channel });
    }
    p = end;
  }
  raw.sort((a, c) => (a.tick !== c.tick ? a.tick - c.tick : a.order - c.order));
  // per tick: note-offs of notes open before the tick first (see the header)
  const open = new Map();  // track * 128 + pitch -> notes sounding, as of the previous tick
  const key = (e) => e.track * 128 + e.note;
  for (let i = 0; i < raw.length;) {
    let j = i;
    while (j < raw.length && raw[j].tick === raw[i].tick) j++;
    if (j - i > 1) {
      const before = new Map(open), first = [], rest = [];
      for (let k = i; k < j; ++k) {
        const e = raw[k];
        if (e.kind === 0 && before.get(key(e)) > 0) { before.set(key(e), before.get(key(e)) - 1); first.push(e); } else rest.push(e);
      }
      if (first.length) raw.splice(i, j - i, ...first, ...rest);
    }
    for (let k = i; k < j; ++k) {
      const e = raw[k];
      if (e.kind === 1) open.set(key(e), (open.get(key(e)) || 0) + 1);
      else if (e.kind === 0 && open.get(key(e)) > 0) open.set(key(e), open.get(key(e)) - 1);
    }
    i = j;
  }

  // tick -> seconds through the tempo map
  // (tempos: the map in seconds, { time, qpm } from 0 on, for the note highway's speed)
  let usPerQ = 500000, seconds = 0, lastTick = 0;
  const events = [], tempos = [{ time: 0, qpm: 120 }];
  for (const e of raw) {
    seconds += ((e.tick - lastTick) * usPerQ) / (1e6 * tpq);
    lastTick = e.tick;
    if (e.kind === 2) {
      usPerQ = e.tempo;
      const last = tempos[tempos.length - 1], qpm = 6e7 / Math.max(1, e.tempo);
      if (last.time === seconds) last.qpm = qpm; else tempos.push({ time: seconds, qpm });
      continue;
    }
    events.push({ time: seconds, type: e.kind === 1 ? 'noteOn' : 'noteOff', note: e.note, velocity: e.vel / 127,
      track: e.track, channel: e.channel });
  }
  const noteCount = events.filter((e) => e.type === 'noteOn').length;
  return { format, tracks: ntrk, trackNames, tpq, events, tempos, duration: seconds, noteCount };
}

export function base64ToBytes(b64) {
  if (typeof atob === 'function') {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; ++i) out[i] = s.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}
