"""Checks of tools/score_to_midi.py on small scores built here (standard library only).

Usage: python3 tools/test_score_to_midi.py      (exit status 1 on a failure)

Each score in scores/ converts with every melody note on the tick of the note-by-note sum of its
rounded lengths, gated as GATE says; web/test/node_test.mjs reads a multi-part file from this
converter with web/midi.js.
"""

import copy
import json
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import score_to_midi as s2m  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
failures = 0


def check(cond, what):
    global failures
    print(f"{'PASS' if cond else 'FAIL'}  {what}")
    if not cond:
        failures += 1


def read_midi(data):
    """(format, [track: {"name", "lyrics": [(tick, text)], "notes": [(tick, on, channel, pitch)], "end"}])"""
    assert data[:4] == b"MThd"
    _, fmt, ntrk, tpq = struct.unpack(">IHHH", data[4:14])
    assert tpq == s2m.TPQ
    p, tracks = 14, []
    for _ in range(ntrk):
        assert data[p:p + 4] == b"MTrk"
        (n,) = struct.unpack(">I", data[p + 4:p + 8])
        p += 8
        end, tick = p + n, 0
        tr = {"name": None, "lyrics": [], "notes": [], "metas": []}
        while p < end:
            d = 0
            while True:
                c = data[p]; p += 1
                d = d * 128 + (c & 0x7F)
                if not c & 0x80:
                    break
            tick += d
            c = data[p]; p += 1
            if c == 0xFF:
                kind, ln = data[p], data[p + 1]
                body = data[p + 2:p + 2 + ln]
                p += 2 + ln
                tr["metas"].append((tick, kind))
                if kind == 0x03:
                    tr["name"] = body.decode()
                elif kind == 0x05:
                    tr["lyrics"].append((tick, body.decode()))
                elif kind == 0x2F:
                    tr["end"] = tick
                continue
            assert c & 0x80, "no running status in this converter's output"
            tr["notes"].append((tick, c & 0xF0 == 0x90, c & 0x0F, data[p]))
            p += 2
        tracks.append(tr)
    return fmt, tracks


SCORE = {
    "title": "Test carol", "time_signature": [3, 4], "tempo_qpm": 120, "pickup_beats": 1,
    "melody_name": "Soprano", "melody_range": "soprano",
    "bars": [
        {"n": 1, "notes": [[67, 1]], "lyrics": ["Glo-"]},
        {"n": 2, "notes": [[72, 2.0], [71, 1.0]], "lyrics": ["ri-", "_"]},
        {"n": 3, "notes": [[69, 6.0]], "partial": True, "lyrics": ["a"]},   # tied into bar 4: one note
        {"n": 4, "notes": [], "partial": True},
        {"n": 5, "notes": [[67, "1/3"], [69, "1/3"], [71, "1/3"], [72, 2.0]], "lyrics": ["in", "ex-", "cel-", "sis"]},
    ],
    "parts": [
        {"name": "Alto", "role": "harmony", "range": "alto", "bars": [
            {"n": 1, "notes": [[None, 1]]},
            {"n": 2, "notes": [[64, 3.0]]},
            {"n": 3, "notes": [[65, 6.0]], "partial": True},
            {"n": 4, "notes": [], "partial": True},
            {"n": 5, "notes": [[64, 3.0]]},
        ]},
        {"name": "Piano", "role": "accompaniment", "range": "keyboard", "bars": [
            {"n": 1, "notes": [[None, 1.0]]},
            {"n": 2, "notes": [[[48, 55, 64], 1.5], [None, 1.5]]},
            {"n": 3, "notes": [[53, 3.0]]},                                  # moves where the melody holds
            {"n": 4, "notes": [[[43, 50], 3.0]]},
            {"n": 5, "notes": [[48, 3.0]]},
        ]},
    ],
}


def errors_of(score):
    errs = []
    for k, part in enumerate(score["parts"], start=1):
        errs += s2m.check_part(score, part, k)[0]
    return errs


# ---- a score that fits: three tracks, channels 0 1 2, same end, exact ticks
check(errors_of(SCORE) == [], f"the example score has no part errors ({errors_of(SCORE)})")
warn = s2m.check(SCORE) + [w for k, p in enumerate(SCORE["parts"], 1) for w in s2m.check_part(SCORE, p, k)[1]]
check(warn == [], f"and no warnings ({warn})")
data, counts = s2m.to_midi(SCORE)
fmt, tracks = read_midi(data)
check(fmt == 1 and len(tracks) == 3, "type 1, one track per part after the melody")
check(counts == [8, 3, 3 + 1 + 2 + 1], f"note counts per track: melody 8, alto 3, piano 7 ({counts})")
check([t["name"] for t in tracks] == ["Test carol", "Alto", "Piano"], "track names: the title, then each part")
check({c for t, ch in zip(tracks, [0, 1, 2]) for _, _, c, _ in t["notes"]} == {0, 1, 2} and
      all(c == ch for t, ch in zip(tracks, [0, 1, 2]) for _, _, c, _ in t["notes"]), "each track on its own channel")
check(len({t["end"] for t in tracks}) == 1 and tracks[0]["end"] == 13 * s2m.TPQ, "every track ends at the melody's end (13 quarters)")
check([k for _, k in tracks[0]["metas"][:3]] == [0x51, 0x58, 0x03] and all(k != 0x51 for t in tracks[1:] for _, k in t["metas"]),
      "tempo and time signature only in track 0")
check(tracks[0]["lyrics"] == [(0, "Glo-"), (480, "ri-"), (1920, "a"), (4800, "in"), (4960, "ex-"), (5120, "cel-"), (5280, "sis")],
      f"lyric events at their notes, none for '_' ({tracks[0]['lyrics']})")
ons = [(t, p) for t, on, _, p in tracks[0]["notes"] if on]
check(ons == [(0, 67), (480, 72), (1440, 71), (1920, 69), (4800, 67), (4960, 69), (5120, 71), (5280, 72)],
      f"melody note-ons on exact ticks, triplets at 160-tick steps ({ons})")
offs = [t for t, on, _, p in tracks[0]["notes"] if not on]
check(offs[4] - 4800 == 144, f"a triplet eighth sounds round(160 x {s2m.GATE}) ticks ({offs[4] - 4800})")
piano_on = [(t, p) for t, on, _, p in tracks[2]["notes"] if on]
check(piano_on[:3] == [(480, 48), (480, 55), (480, 64)] and (1920, 53) in piano_on and (3360, 43) in piano_on,
      f"a chord is its notes on one tick; a part moves on where the melody holds ({piano_on})")

# ---- misalignment is an error
bad = copy.deepcopy(SCORE)
bad["parts"][0]["bars"][1]["notes"] = [[64, 2.0]]  # alto bar 2 one beat short
e = errors_of(bad)
check(any("bar 5 starts at quarter 9" in x for x in e) and any("ends at quarter 12" in x for x in e), f"a short part bar: later bar starts and the end disagree ({e})")
bad = copy.deepcopy(SCORE)
bad["parts"][1]["bars"].pop()
check(any("4 bars, the melody has 5" in x for x in errors_of(bad)), "a missing bar")
bad = copy.deepcopy(SCORE)
bad["parts"][1]["bars"][1]["lyrics"] = ["la", None]
bad["parts"][0]["role"] = "melody"
bad["parts"][0]["bars"][4]["n"] = 6
e = errors_of(bad)
check(any("lyrics" in x for x in e) and any("role is 'melody'" in x for x in e) and any("numbered 6" in x for x in e),
      f"lyrics in a part, role melody and a bar number off are errors ({e})")
# a part tying over the barline where the melody does not: flagged partial, it re-syncs
tied = copy.deepcopy(SCORE)
tied["parts"][0]["bars"][4:] = [{"n": 5, "notes": [[64, 3.0]]}]
tied["bars"].append({"n": 6, "notes": [[67, 3.0]], "lyrics": ["De-"]})
tied["bars"].append({"n": 7, "notes": [[67, 3.0]], "lyrics": ["o"]})
tied["parts"][0]["bars"] += [{"n": 6, "notes": [[62, 4.0]], "partial": True}, {"n": 7, "notes": [[60, 2.0]], "partial": True}]
tied["parts"][1]["bars"] += [{"n": 6, "notes": [[43, 3.0]]}, {"n": 7, "notes": [[48, 3.0]]}]
check(errors_of(tied) == [] and s2m.check(tied, tied["parts"][0]["bars"]) == [], "a part's own tie over a barline, flagged partial, fits")
tied["parts"][0]["bars"][6].pop("partial")
check(s2m.check(tied, tied["parts"][0]["bars"], "Alto: ") == ["Alto: bar 7: 2 quarter notes, expected 3"], "unflagged, its short bar warns")

# ---- ranges warn
low = copy.deepcopy(SCORE)
low["parts"][0]["bars"][2]["notes"] = [[50, 6.0]]
w = s2m.check_part(low, low["parts"][0], 1)[1]
check(w == ["Alto: bar 3: 50 outside the alto range 53-74"] and errors_of(low) == [], f"a pitch outside its range warns, no error ({w})")
low["parts"][0].pop("range")
w = s2m.check_part(low, low["parts"][0], 1)[1]
check(w == ["Alto: no range given; pitches not checked"], f"a part without a range warns that it is not checked ({w})")

# ---- the command line: exit 1 on misalignment, --melody-only writes the melody alone
with tempfile.TemporaryDirectory() as tmp:
    good, wrong, mid = Path(tmp) / "good.json", Path(tmp) / "wrong.json", Path(tmp) / "x.mid"
    good.write_text(json.dumps(SCORE))
    bad = copy.deepcopy(SCORE)
    bad["parts"][1]["bars"].pop()
    wrong.write_text(json.dumps(bad))
    tool = str(ROOT / "tools/score_to_midi.py")
    r = subprocess.run([sys.executable, tool, str(wrong), str(mid)], capture_output=True, text=True)
    check(r.returncode == 1 and not mid.exists() and "4 bars" in r.stderr, "the converter exits 1 and writes nothing for a misaligned part")
    r = subprocess.run([sys.executable, tool, str(good), str(mid), "--melody-only"], capture_output=True, text=True)
    fmt, tr = read_midi(mid.read_bytes())
    check(r.returncode == 0 and len(tr) == 1 and tr[0]["notes"] == tracks[0]["notes"], "--melody-only: track 0 alone, the same notes")

# ---- the scores in scores/: melody ticks as the note-by-note sum of rounded lengths
def summed_ticks(score):
    """(tick, on, channel, pitch) of each melody note: lengths rounded to ticks one by one, then summed."""
    out, t = [], 0
    for bar in score["bars"]:
        for pitch, length in bar["notes"]:
            total = int(round(length * s2m.TPQ))
            if pitch is not None:
                on = max(1, int(round(total * s2m.GATE)))
                out += [(t, True, 0, pitch), (t + on, False, 0, pitch)]
            t += total
    return out


for path in sorted((ROOT / "scores").glob("*.json")):
    score = json.loads(path.read_text())
    fmt, tr = read_midi(s2m.to_midi(score)[0])
    check(tr[0]["notes"] == summed_ticks(score) and len(tr) == 1 + len(score.get("parts") or []),
          f"{path.name}: melody ticks are the summed note lengths, one track per part ({len(tr[0]['notes']) // 2} notes)")

print(f"\n{failures} failure(s)")
sys.exit(1 if failures else 0)
