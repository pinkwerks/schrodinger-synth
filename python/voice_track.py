"""Write the choir's phoneme timeline for each song with lyrics, for the web version.

Usage (from the repository root):
  uv run --with cmudict python python/voice_track.py            # every scores/*.json with lyrics
  uv run --with cmudict python python/voice_track.py scores/o_holy_night.json

For each score it writes web/songs/voice/<slug>.json:
  {"slug": "...", "language": "en", "fields": 13,
   "frames": [[t, F1, F2, F3, F4, B1, B2, B3, B4, voiced, aspiration, frication, fricF, fricB], ...]}
t is in seconds from the song's start, on the same clock as the song's MIDI file
(tools/score_to_midi.py writes the notes with the same timing and gate). The frame
fields are core/include/qs/voice.h's; the web player schedules them sample-accurately.
The phonemes come from python/choir.py (CMU Pronouncing Dictionary for English,
letter-to-sound rules for German and Ukrainian).
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import choir  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "songs" / "voice"


def track(score_path):
    score = json.loads(score_path.read_text())
    if not any(b.get("lyrics") for b in score["bars"]):
        return None
    notes, _ = choir.notes_with_lyrics(score)
    words = choir.syllable_spans(notes)
    lang = score.get("lyrics_language", "en")
    keys = choir.keyframes(words, lang)
    frames = []
    last = None
    for t, v in keys:
        row = [round(t, 4)] + [round(x, 1) if i < 8 or i >= 11 else round(x, 3) for i, x in enumerate(v)]
        if row[1:] == (last[1:] if last else None) and frames and abs(row[0] - frames[-1][0]) < 1e-4:
            continue
        frames.append(row)
        last = row
    return {"slug": score_path.stem, "language": lang, "fields": 13, "frames": frames}


def main():
    paths = [Path(a) for a in sys.argv[1:]] or sorted((ROOT / "scores").glob("*.json"))
    OUT.mkdir(parents=True, exist_ok=True)
    for p in paths:
        t = track(p)
        if t is None:
            continue
        out = OUT / f"{t['slug']}.json"
        out.write_text(json.dumps(t, separators=(",", ":")))
        print(f"{out.relative_to(ROOT)}: {len(t['frames'])} frames, {t['language']}, {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
