"""Turn a transcribed score (scores/<name>.json) into a type-1 Standard MIDI File.

Usage: uv run python tools/score_to_midi.py scores/<name>.json web/songs/<name>.mid [bpm] [--melody-only]
       then: node web/tools/embed-songs.mjs   (and add a title to web/songs/songs.json)

--melody-only writes track 0 alone (python/choir.py renders the melody through the mono qs_song).
Exit status 1 when a part does not line up with the melody or breaks the format; the bar-length
and pitch-range checks only warn.

JSON format:
{
  "title": "...", "composer": "...", "year": 1857,
  "source": "PDF file name, pages used",
  "time_signature": [6, 8],          # beats counted in quarter notes below
  "tempo_qpm": 100,                  # quarter notes per minute
  "pickup_beats": 0.5,               # length of an incomplete first bar, 0 if none
  "melody_name": "Soprano",          # optional: the melody's part name in messages (default "Melody")
  "melody_range": "soprano",         # optional: range to check the melody against (default: none)
  "bars": [                          # the melody, repeats written out in playing order
    {"n": 1, "notes": [[67, 1.0], [null, 0.5], [69, 0.5]],    # [MIDI pitch or null for a rest, length in quarter notes]
     "lyrics": ["Glo-", null, "ri-"]},                         # one entry per note or rest (see lyrics_notes)
    ...
  ],
  "parts": [                         # optional: the other parts, in score order (top staff first)
    {"name": "Alto", "role": "harmony", "range": "alto",
     "bars": [{"n": 1, "notes": [[62, 1.0], [null, 0.5], [64, 0.5]]}, ...]},
    {"name": "Piano", "role": "accompaniment", "range": "keyboard",
     "bars": [{"n": 1, "notes": [[[43, 50, 55], 1.5], [null, 0.5]]}, ...]}
  ],
  "uncertain_bars": [12, 40],        # bars the transcriber could not read confidently
  "notes": "free text: what was left out, ties, fermatas"
}

The melody is the top-level "bars"; it carries the lyrics the choir sings and is one line
(one pitch or a rest per entry). "parts" lists every other part; none of them is the melody.
  role   "harmony" (a sung or played line under or over the melody) or "accompaniment"
  range  "soprano" 60-81, "alto" 53-74, "tenor" 48-69, "bass" 40-62, "keyboard" 21-108
         (MIDI numbers; a pitch outside is a warning, and so is a part without "range")
A part's pitch may be a list of MIDI numbers, a chord whose notes all have that length;
a sung part is one line and does not use chords. Parts carry no lyrics. Pitches are as
sounding: a tenor line in treble clef with an 8 below sounds an octave under the written note.

A length is a number of quarter notes, or a string "p/q" for one that is not a finite
decimal: a triplet eighth is "1/3", a triplet quarter "2/3".

Ties are written as one longer note. Every full bar must sum to the time signature's
length in quarter notes (6/8 = 3.0, 4/4 = 4.0, 3/4 = 3.0) and the first bar to
pickup_beats when it is not 0; a bar that does not, such as one split at a double barline
or one a note tied over a barline has been merged into, is flagged "partial": true. The
converter warns about any other bar that does not sum.

Every part has as many bars as the melody, with the same "n" where both give it. Each part
bar starts where the melody's bar of the same index starts (rests where the part is silent,
the pickup included), and the part ends where the melody ends. The start is checked at every
bar flagged partial in neither the melody nor the part, so a run of partial bars only has to
come out even at its end:
  - a bar the melody's score splits at a double barline (2 + 2 in 4/4) is split the same way
    in each part and flagged partial there too;
  - where the melody has merged a tie into bars of 9, 0, 0 (3/4), a part that moves there
    writes its own 3, 3, 3;
  - where only the part ties a note over a barline, it merges the note into its first bar
    and flags the bars that no longer sum partial, as the melody does.

The MIDI file: tempo, time signature, the title (track 0's name) and the melody on channel 0
in track 0, with each syllable as a lyric event at its note (not "_" or null); part k on
track k and channel k (channel 9, the General MIDI drums, is skipped), named after the part.
Every note sounds for GATE of its length so repeated pitches re-strike, at velocity 96.
"""

import json
import struct
import sys
from fractions import Fraction
from pathlib import Path

TPQ = 480
GATE = 0.9  # fraction of each note that sounds, so repeated pitches re-strike
VELOCITY = 96
RANGES = {"soprano": (60, 81), "alto": (53, 74), "tenor": (48, 69), "bass": (40, 62), "keyboard": (21, 108)}
ROLES = ("harmony", "accompaniment")


def varlen(n):
    out = [n & 0x7F]
    n >>= 7
    while n:
        out.append((n & 0x7F) | 0x80)
        n >>= 7
    return bytes(reversed(out))


def length_of(x):
    """A note length (quarter notes) as an exact fraction: a number or a "p/q" string."""
    if isinstance(x, str):
        return Fraction(x)
    return Fraction(str(x)) if isinstance(x, float) else Fraction(x)


def bar_total(bar):
    return sum((length_of(length) for _, length in bar["notes"]), Fraction(0))


def label(bar, i):
    return f"bar {bar.get('n', i + 1)}"


def check(score, bars=None, who=""):
    """Bar-length warnings: each bar not flagged partial sums to the time signature (the pickup for bar 1)."""
    num, den = score["time_signature"]
    bar_len = Fraction(num * 4, den)
    pickup = length_of(score.get("pickup_beats") or 0)
    problems = []
    for i, bar in enumerate(score["bars"] if bars is None else bars):
        total = bar_total(bar)
        expected = pickup if i == 0 and pickup else bar_len
        if total != expected and not bar.get("partial"):
            problems.append(f"{who}{label(bar, i)}: {float(total):g} quarter notes, expected {float(expected):g}")
    return problems


def pitches(entry):
    return [] if entry is None else entry if isinstance(entry, list) else [entry]


def check_part(score, part, k):
    """Errors (the part does not fit the format or the melody) and warnings (pitch range)."""
    name = part.get("name") or f"part {k}"
    who = f"{name}: "
    errors, warnings = [], []
    if part.get("role") not in ROLES:
        errors.append(f"{who}role is {part.get('role')!r}, expected one of {', '.join(ROLES)}"
                      " (the melody is the top-level bars)")
    melody, bars = score["bars"], part.get("bars") or []
    if len(bars) != len(melody):
        errors.append(f"{who}{len(bars)} bars, the melody has {len(melody)}")
    m_start = p_start = Fraction(0)
    for i, (mb, pb) in enumerate(zip(melody, bars)):
        if "n" in mb and "n" in pb and mb["n"] != pb["n"]:
            errors.append(f"{who}bar index {i + 1} is numbered {pb['n']}, the melody's is {mb['n']}")
        if not mb.get("partial") and not pb.get("partial") and m_start != p_start:
            errors.append(f"{who}{label(mb, i)} starts at quarter {float(p_start):g}, the melody's at {float(m_start):g}")
        if pb.get("lyrics"):
            errors.append(f"{who}{label(pb, i)} has lyrics; only the melody carries them")
        for entry, _ in pb["notes"]:
            for p in pitches(entry):
                if not isinstance(p, int) or not 0 <= p <= 127:
                    errors.append(f"{who}{label(pb, i)}: pitch {p!r} is not a MIDI number")
        m_start += bar_total(mb)
        p_start += bar_total(pb)
    if len(bars) == len(melody) and m_start != p_start:
        errors.append(f"{who}ends at quarter {float(p_start):g}, the melody at {float(m_start):g}")
    warnings += check(score, bars, who)
    if part.get("range") is None:
        warnings.append(f"{who}no range given; pitches not checked")
    warnings += range_warnings(bars, part.get("range"), who)
    return errors, warnings


def range_warnings(bars, rng, who):
    if rng is None:
        return []
    if rng not in RANGES:
        return [f"{who}range {rng!r} is not one of {', '.join(RANGES)}; not checked"]
    lo, hi = RANGES[rng]
    out = []
    for i, bar in enumerate(bars):
        bad = sorted({p for entry, _ in bar["notes"] for p in pitches(entry) if isinstance(p, int) and not lo <= p <= hi})
        if bad:
            out.append(f"{who}{label(bar, i)}: {', '.join(map(str, bad))} outside the {rng} range {lo}-{hi}")
    return out


def meta(kind, data):
    return b"\xff" + bytes([kind]) + varlen(len(data)) + data


def track_bytes(bars, channel, name, head=b"", lyrics=False):
    """One MTrk body: metas at tick 0, then each note on/off at its exact tick from the bar start."""
    out = bytearray(head + varlen(0) + meta(0x03, name.encode()))  # head: delta-timed metas, or b""
    now = 0       # tick of the last event written
    start = Fraction(0)
    count = 0
    for bar in bars:
        syllables = bar.get("lyrics") if lyrics else None
        for j, (entry, length) in enumerate(bar["notes"]):
            t0 = int(round(start * TPQ))
            start += length_of(length)
            notes = pitches(entry)
            if not notes:
                continue
            total = int(round(start * TPQ)) - t0
            on = max(1, int(round(total * GATE)))
            syl = syllables[j] if syllables and j < len(syllables) else None
            if syl not in (None, "_"):
                out += varlen(t0 - now) + meta(0x05, syl.encode())
                now = t0
            for p in notes:
                out += varlen(t0 - now) + bytes([0x90 | channel, int(p), VELOCITY])
                now = t0
            for p in notes:
                out += varlen(t0 + on - now) + bytes([0x80 | channel, int(p), 0])
                now = t0 + on
            count += len(notes)
    end = int(round(start * TPQ))
    out += varlen(end - now) + b"\xff\x2f\x00"
    return bytes(out), count


def channel_of(k):
    return k if k < 9 else k + 1  # channel 9 is the General MIDI drum channel


def to_midi(score, bpm=None, melody_only=False):
    """(MIDI bytes, note count per track). main() checks the score first."""
    bpm = float(score["tempo_qpm"]) if bpm is None else bpm
    parts = [] if melody_only else score.get("parts") or []
    num, den = score["time_signature"]
    head = varlen(0) + meta(0x51, int(60_000_000 / bpm).to_bytes(3, "big"))
    head += varlen(0) + meta(0x58, bytes([num, den.bit_length() - 1, 24, 8]))
    tracks = [track_bytes(score["bars"], 0, score["title"], head, lyrics=True)]
    for k, part in enumerate(parts, start=1):
        tracks.append(track_bytes(part["bars"], channel_of(k), part.get("name") or f"Part {k}"))
    data = b"MThd" + struct.pack(">IHHH", 6, 1, len(tracks), TPQ)
    for body, _ in tracks:
        data += b"MTrk" + struct.pack(">I", len(body)) + body
    return data, [count for _, count in tracks]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    melody_only = "--melody-only" in sys.argv[1:]
    src, out = Path(args[0]), Path(args[1])
    score = json.loads(src.read_text())
    bpm = float(args[2]) if len(args) > 2 else float(score["tempo_qpm"])
    warnings = check(score, who=f"{score.get('melody_name', 'Melody')}: ")
    warnings += range_warnings(score["bars"], score.get("melody_range"), f"{score.get('melody_name', 'Melody')}: ")
    errors = [f"{label(bar, i)}: the melody is one line, {entry!r} is not a MIDI number or null"
              for i, bar in enumerate(score["bars"]) for entry, _ in bar["notes"]
              if entry is not None and (not isinstance(entry, int) or not 0 <= entry <= 127)]
    parts = [] if melody_only else score.get("parts") or []
    if len(parts) > 14:
        errors.append(f"{len(parts)} parts; at most 14 fit the MIDI channels besides the melody and the drums")
    for k, part in enumerate(parts, start=1):
        e, w = check_part(score, part, k)
        errors += e
        warnings += w
    for w in warnings:
        print("warning:", w)
    for e in errors:
        print("error:", e, file=sys.stderr)
    if errors:
        sys.exit(1)
    data, counts = to_midi(score, bpm, melody_only)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    print(f"wrote {out}: {len(counts)} track(s), {' + '.join(map(str, counts))} notes, {len(score['bars'])} bars"
          f" at {bpm:g} qpm" + (f", {len(warnings)} warnings" if warnings else ""))


if __name__ == "__main__":
    main()
