"""Turn a transcribed melody (scores/<name>.json) into a type-0 Standard MIDI File.

Usage: uv run python tools/score_to_midi.py scores/<name>.json web/songs/<name>.mid [bpm]
       then: node web/tools/embed-songs.mjs   (and add a title to web/songs/songs.json)

JSON format:
{
  "title": "...", "composer": "...", "year": 1857,
  "source": "PDF file name, pages used",
  "time_signature": [6, 8],          # beats counted in quarter notes below
  "tempo_qpm": 100,                  # quarter notes per minute
  "pickup_beats": 0.5,               # length of an incomplete first bar, 0 if none
  "bars": [                          # melody only, repeats written out in playing order
    {"n": 1, "notes": [[67, 1.0], [null, 0.5], [69, 0.5]]},   # [MIDI pitch or null for a rest, length in quarter notes]
    ...
  ],
  "uncertain_bars": [12, 40],        # bars the transcriber could not read confidently
  "notes": "free text: what was left out (accompaniment, verses 2-3 lyrics), ties, fermatas"
}
Ties are written as one longer note. Every full bar must sum to the time signature's
length in quarter notes (6/8 = 3.0, 4/4 = 4.0, 3/4 = 3.0); the converter checks this.
"""

import json
import struct
import sys
from pathlib import Path

TPQ = 480
GATE = 0.9  # fraction of each note that sounds, so repeated pitches re-strike


def varlen(n):
    out = [n & 0x7F]
    n >>= 7
    while n:
        out.append((n & 0x7F) | 0x80)
        n >>= 7
    return bytes(reversed(out))


def check(score):
    num, den = score["time_signature"]
    bar_len = num * 4.0 / den
    problems = []
    for i, bar in enumerate(score["bars"]):
        total = sum(length for _, length in bar["notes"])
        if i == 0 and score.get("pickup_beats"):
            expected = score["pickup_beats"]
        else:
            expected = bar_len
        if abs(total - expected) > 1e-6 and not bar.get("partial"):
            problems.append(f"bar {bar.get('n', i + 1)}: {total:g} quarter notes, expected {expected:g}")
    return problems


def main():
    src = Path(sys.argv[1])
    out = Path(sys.argv[2])
    score = json.loads(src.read_text())
    bpm = float(sys.argv[3]) if len(sys.argv) > 3 else float(score["tempo_qpm"])
    problems = check(score)
    for p in problems:
        print("warning:", p)
    track = bytearray()
    track += varlen(0) + b"\xff\x51\x03" + int(60_000_000 / bpm).to_bytes(3, "big")
    name = score["title"].encode()
    track += varlen(0) + b"\xff\x03" + varlen(len(name)) + name
    pending = 0
    count = 0
    for bar in score["bars"]:
        for pitch, length in bar["notes"]:
            total = int(round(length * TPQ))
            if pitch is None:
                pending += total
                continue
            on = max(1, int(round(total * GATE)))
            track += varlen(pending) + bytes([0x90, int(pitch), 96])
            track += varlen(on) + bytes([0x80, int(pitch), 0])
            pending = total - on
            count += 1
    track += varlen(pending) + b"\xff\x2f\x00"
    data = b"MThd" + struct.pack(">IHHH", 6, 0, 1, TPQ) + b"MTrk" + struct.pack(">I", len(track)) + track
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    print(f"wrote {out}: {count} notes, {len(score['bars'])} bars at {bpm:g} qpm"
          + (f", {len(problems)} bar-length warnings" if problems else ""))


if __name__ == "__main__":
    main()
