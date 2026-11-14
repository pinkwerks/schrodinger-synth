// Standard MIDI File parser (formats 0 and 1), a port of parseMidi() in
// tools/qs_song.cpp: note on/off from every track merged by tick (file order
// breaks ties), running status, and the tempo map applied across all tracks.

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
  const tpq = div;
  p += hlen - 6;

  const raw = [];  // { tick, order, kind: 0 off | 1 on | 2 tempo, note, vel, tempo }
  let order = 0;
  for (let t = 0; t < ntrk; ++t) {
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
        else p += mlen;
        continue;
      }
      if (c === 0xf0 || c === 0xf7) { p += varlen(); continue; }
      let d1;
      if (c & 0x80) { status = c; d1 = u8(); } else { d1 = c; }  // running status
      const hi = status & 0xf0;
      if (hi === 0xc0 || hi === 0xd0) continue;  // one data byte
      const d2 = u8();
      if (hi === 0x90 && d2 > 0) raw.push({ tick, order: order++, kind: 1, note: d1, vel: d2 });
      else if (hi === 0x80 || hi === 0x90) raw.push({ tick, order: order++, kind: 0, note: d1, vel: 0 });
    }
    p = end;
  }
  raw.sort((a, c) => (a.tick !== c.tick ? a.tick - c.tick : a.order - c.order));

  // tick -> seconds through the tempo map
  let usPerQ = 500000, seconds = 0, lastTick = 0;
  const events = [];
  for (const e of raw) {
    seconds += ((e.tick - lastTick) * usPerQ) / (1e6 * tpq);
    lastTick = e.tick;
    if (e.kind === 2) { usPerQ = e.tempo; continue; }
    events.push({ time: seconds, type: e.kind === 1 ? 'noteOn' : 'noteOff', note: e.note, velocity: e.vel / 127 });
  }
  const noteCount = events.filter((e) => e.type === 'noteOn').length;
  return { format, tracks: ntrk, tpq, events, duration: seconds, noteCount };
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
