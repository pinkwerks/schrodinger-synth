"""Write Jingle Bells (Pierpont, 1857; public domain) as a type-0 Standard MIDI File.

Usage: uv run python tools/jingle_bells.py <out.mid> [bpm] [chorus|full]

"chorus" is the chorus alone; "full" is the song as usually sung today: four verses,
each followed by the chorus. Pierpont's 1857 chorus tune differed from this one.
"""

import struct
import sys
from pathlib import Path

D4, E4, FS4, G4, A4, B4, C5, D5, E5 = 62, 64, 66, 67, 69, 71, 72, 74, 76

# (pitch, beats); quarter note = 1 beat
CHORUS_A = [(B4, 1), (B4, 1), (B4, 2), (B4, 1), (B4, 1), (B4, 2), (B4, 1), (D5, 1), (G4, 1.5), (A4, 0.5), (B4, 4)]
LINE_2 = [(C5, 1), (C5, 1), (C5, 1.5), (C5, 0.5), (C5, 1), (B4, 1), (B4, 1), (B4, 0.5), (B4, 0.5)]
END_1 = [(B4, 1), (A4, 1), (A4, 1), (B4, 1), (A4, 2), (D5, 2)]
END_2 = [(D5, 1), (D5, 1), (C5, 1), (A4, 1), (G4, 4)]
MELODY = CHORUS_A + LINE_2 + END_1 + CHORUS_A + LINE_2 + END_2

# "Dashing through the snow ..." (16 bars)
VERSE = [
    (D4, 1), (B4, 1), (A4, 1), (G4, 1), (D4, 3), (D4, 0.5), (D4, 0.5),
    (D4, 1), (B4, 1), (A4, 1), (G4, 1), (E4, 4),
    (E4, 1), (C5, 1), (B4, 1), (A4, 1), (FS4, 4),
    (D5, 1), (D5, 1), (C5, 1), (A4, 1), (B4, 4),
    (D4, 1), (B4, 1), (A4, 1), (G4, 1), (D4, 4),
    (D4, 1), (B4, 1), (A4, 1), (G4, 1), (E4, 3), (E4, 1),
    (E4, 1), (C5, 1), (B4, 1), (A4, 1), (D5, 1), (D5, 1), (D5, 1), (D5, 1),
    (E5, 1), (D5, 1), (C5, 1), (A4, 1), (G4, 4),
]
FULL = (VERSE + MELODY) * 4

TPQ = 480
GATE = 0.85  # fraction of each note that sounds, so every note re-strikes


def varlen(n):
    out = [n & 0x7F]
    n >>= 7
    while n:
        out.append((n & 0x7F) | 0x80)
        n >>= 7
    return bytes(reversed(out))


def main():
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "jingle_bells.mid")
    bpm = float(sys.argv[2]) if len(sys.argv) > 2 else 132.0
    melody = FULL if (len(sys.argv) > 3 and sys.argv[3] == "full") else MELODY
    track = bytearray()
    track += varlen(0) + b"\xff\x51\x03" + int(60_000_000 / bpm).to_bytes(3, "big")
    track += varlen(0) + b"\xff\x03" + varlen(12) + b"Jingle Bells"
    pending = 0  # ticks since the last event
    for pitch, beats in melody:
        total = int(round(beats * TPQ))
        on = int(round(total * GATE))
        track += varlen(pending) + bytes([0x90, pitch, 96])
        track += varlen(on) + bytes([0x80, pitch, 0])
        pending = total - on
    track += varlen(pending) + b"\xff\x2f\x00"
    data = b"MThd" + struct.pack(">IHHH", 6, 0, 1, TPQ) + b"MTrk" + struct.pack(">I", len(track)) + track
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    print(f"wrote {path}: {len(melody)} notes, {sum(b for _, b in melody):g} beats at {bpm:g} bpm")


if __name__ == "__main__":
    main()
