"""Quantum choir: make the engine sing a song's lyrics with a formant filter.

Usage (from the repository root):
  uv run --with cmudict python python/choir.py scores/o_holy_night.json out/choir/o_holy_night.wav [preset] [key=value ...]

The score JSON needs a "lyrics" array per bar, parallel to "notes": a syllable
("ho-" when the word continues), "_" for a melisma note, or null for a rest.

How it sounds: classic source-filter speech synthesis (Bell Labs 1961, Votrax,
Klatt 1980), with the Schrodinger engine as the source instead of a glottal
pulse. The engine renders the melody (build-core/core/qs_song); this script turns
the lyrics into phonemes (CMU Pronouncing Dictionary), lays out formant targets,
voicing and noise over time, and tools/choir_filter.cpp shapes the engine's sound
with a cascade of four formant resonators plus band-passed noise for consonants.
"""

import json
import re
import struct
import subprocess
import sys
import tempfile
from fractions import Fraction
from pathlib import Path

import cmudict

ROOT = Path(__file__).resolve().parent.parent
SR = 48000
HOP = 64          # control frame = 64 samples (tools/choir_filter.cpp kHop)
GATE = 0.9        # tools/score_to_midi.py GATE: how much of each note sounds

# ---------------------------------------------------------------- phone table
# Formants F1..F3 (Hz) after Hillenbrand et al. 1995 (women), F4 fixed.
VOWELS = {
    "IY": (437, 2761, 3372), "IH": (483, 2365, 3053), "EH": (731, 2058, 2979),
    "AE": (669, 2349, 2972), "AH": (753, 1426, 2933), "AA": (936, 1551, 2815),
    "AO": (781, 1136, 2824), "UH": (519, 1225, 2827), "UW": (459, 1105, 2735),
    "ER": (523, 1588, 1929),
}
DIPHTHONGS = {"EY": ("EH", "IY"), "OW": ("AO", "UW"), "AY": ("AA", "IY"), "AW": ("AA", "UW"), "OY": ("AO", "IY")}
VOWEL_BW = (90, 110, 170, 250)
NEUTRAL = (500, 1500, 2500)

# consonants: formants, bandwidths, voiced, aspiration, frication, fricF, fricB, duration (s)
def C(f, voiced=0.0, asp=0.0, fric=0.0, ff=4000, fb=3000, dur=0.07, bw=(150, 150, 200, 250)):
    return dict(f=f, bw=bw, voiced=voiced, asp=asp, fric=fric, ff=ff, fb=fb, dur=dur)

CONSONANTS = {
    "M": C((280, 1000, 2300), voiced=0.45, dur=0.07, bw=(200, 200, 250, 300)),
    "N": C((280, 1700, 2600), voiced=0.45, dur=0.07, bw=(200, 200, 250, 300)),
    "NG": C((280, 2300, 2750), voiced=0.45, dur=0.07, bw=(200, 200, 250, 300)),
    "L": C((360, 1050, 2600), voiced=0.8, dur=0.06),
    "R": C((420, 1300, 1650), voiced=0.8, dur=0.06),
    "W": C((300, 700, 2200), voiced=0.8, dur=0.05),
    "Y": C((280, 2250, 3000), voiced=0.8, dur=0.05),
    "HH": C(NEUTRAL, asp=0.9, dur=0.05),
    "S": C(NEUTRAL, fric=0.9, ff=6500, fb=3000, dur=0.08),
    "Z": C(NEUTRAL, voiced=0.35, fric=0.6, ff=6500, fb=3000, dur=0.07),
    "SH": C(NEUTRAL, fric=0.9, ff=3000, fb=1500, dur=0.08),
    "ZH": C(NEUTRAL, voiced=0.35, fric=0.6, ff=3000, fb=1500, dur=0.07),
    "F": C(NEUTRAL, fric=0.45, ff=5000, fb=6000, dur=0.08),
    "V": C(NEUTRAL, voiced=0.5, fric=0.3, ff=5000, fb=6000, dur=0.06),
    "TH": C(NEUTRAL, fric=0.35, ff=5500, fb=6000, dur=0.07),
    "DH": C(NEUTRAL, voiced=0.6, fric=0.2, ff=5500, fb=6000, dur=0.05),
}
# plosives: a silent closure, then a burst of band-passed noise (voiced ones keep a little voicing)
PLOSIVES = {"P": (1200, 2000, 0.0), "B": (1200, 2000, 0.3), "T": (4500, 3000, 0.0),
            "D": (4000, 3000, 0.3), "K": (2200, 1500, 0.0), "G": (2200, 1500, 0.3)}
AFFRICATES = {"CH": ("T", "SH"), "JH": ("D", "ZH")}


def base(p):
    return re.sub(r"\d", "", p)


def is_vowel(p):
    b = base(p)
    return b in VOWELS or b in DIPHTHONGS


# ---------------------------------------------------------------- words -> syllable phones
_dict = None


# ---------------------------------------------------------------- German and Ukrainian
# Letter-to-sound rules (in the spirit of the 1970s rule sets used by speech chips):
# both languages spell close to how they sound. Output uses the same ARPAbet names.
GERMAN_RULES = [  # longest match first, applied left to right
    ("tsch", ["CH"]), ("sch", ["SH"]), ("chs", ["K", "S"]), ("ck", ["K"]), ("ph", ["F"]),
    ("th", ["T"]), ("qu", ["K", "V"]), ("ng", ["NG"]), ("nk", ["NG", "K"]), ("pf", ["P", "F"]),
    ("tz", ["T", "S"]), ("ss", ["S"]), ("ß", ["S"]),
    ("ie", ["IY"]), ("ei", ["AY"]), ("ai", ["AY"]), ("eu", ["OY"]), ("äu", ["OY"]), ("au", ["AW"]),
    ("aa", ["AA"]), ("ah", ["AA"]), ("ee", ["EY"]), ("eh", ["EY"]), ("oo", ["OW"]), ("oh", ["OW"]),
    ("uh", ["UW"]), ("ih", ["IY"]), ("äh", ["EH"]), ("öh", ["ER"]), ("üh", ["IY"]),
    ("ä", ["EH"]), ("ö", ["ER"]), ("ü", ["IY"]),
    ("a", ["AA"]), ("e", ["EH"]), ("i", ["IH"]), ("o", ["AO"]), ("u", ["UH"]), ("y", ["IY"]),
    ("b", ["B"]), ("c", ["K"]), ("d", ["D"]), ("f", ["F"]), ("g", ["G"]), ("h", ["HH"]), ("j", ["Y"]),
    ("k", ["K"]), ("l", ["L"]), ("m", ["M"]), ("n", ["N"]), ("p", ["P"]), ("r", ["R"]), ("s", ["S"]),
    ("t", ["T"]), ("v", ["F"]), ("w", ["V"]), ("x", ["K", "S"]), ("z", ["T", "S"]),
]
GERMAN_BACK = set("aou")  # "ch" after these is the back sound (approximated by HH)


def german(word):
    w = word.lower()
    out, i = [], 0
    while i < len(w):
        if w.startswith("ch", i):
            out.append("HH" if i > 0 and w[i - 1] in GERMAN_BACK else "SH")  # ach-Laut / ich-Laut
            i += 2
            continue
        if i == 0 and w.startswith(("sp", "st")):
            out += ["SH", "P" if w[1] == "p" else "T"]
            i += 2
            continue
        if w[i] == "s" and i == 0 and len(w) > 1 and w[1] in "aeiouäöüy":
            out.append("Z")
            i += 1
            continue
        for g, ph in GERMAN_RULES:
            if w.startswith(g, i):
                out += ph
                i += len(g)
                break
        else:
            i += 1  # punctuation and anything unknown
    # double consonant letters (ll, mm, nn, tt...) are one sound
    out = [ph for k, ph in enumerate(out) if k == 0 or ph != out[k - 1] or ph in VOWELS or ph in DIPHTHONGS]
    # final devoicing, a vocalised final -er, and a schwa for unstressed final -e
    devoice = {"B": "P", "D": "T", "G": "K", "V": "F", "Z": "S"}
    if out and out[-1] in devoice:
        out[-1] = devoice[out[-1]]
    if w.endswith("er") and len(out) >= 2 and out[-2:] == ["EH", "R"]:
        out[-2:] = ["ER"]
    elif w.endswith("e") and len(w) > 2 and out and out[-1] == "EH":
        out[-1] = "AH"
    return out


UKRAINIAN = {
    "а": ["AA"], "е": ["EH"], "є": ["Y", "EH"], "и": ["IH"], "і": ["IY"], "ї": ["Y", "IY"], "о": ["AO"],
    "у": ["UW"], "ю": ["Y", "UW"], "я": ["Y", "AA"],
    "б": ["B"], "в": ["V"], "г": ["HH"], "ґ": ["G"], "д": ["D"], "ж": ["ZH"], "з": ["Z"], "й": ["Y"],
    "к": ["K"], "л": ["L"], "м": ["M"], "н": ["N"], "п": ["P"], "р": ["R"], "с": ["S"], "т": ["T"],
    "ф": ["F"], "х": ["HH"], "ц": ["T", "S"], "ч": ["CH"], "ш": ["SH"], "щ": ["SH", "CH"],
}


def ukrainian(word):
    return [p for ch in word.lower() for p in UKRAINIAN.get(ch, [])]  # soft sign and apostrophe are silent


def pronounce_lang(word, lang):
    if lang == "de":
        return german(word)
    if lang == "uk":
        return ukrainian(word)
    return pronounce(word)


def pronounce(word):
    global _dict
    if _dict is None:
        _dict = cmudict.dict()
    w = word.lower().strip("'")
    for cand in (w, w.replace("'", ""), w.replace("our", "or"), w.rstrip("s").rstrip("'")):
        if cand in _dict:
            phones = list(_dict[cand][0])
            if cand != w.replace("'", "") and w.endswith("s") and not cand.endswith("s"):
                phones.append("Z")
            return phones
    # crude letter-to-sound fallback for words the dictionary lacks
    table = {"a": "AE1", "e": "EH1", "i": "IH1", "o": "AA1", "u": "AH1", "y": "IY1"}
    return [table.get(ch, ch.upper() if ch.upper() in CONSONANTS or ch.upper() in PLOSIVES else "AH0")
            for ch in w if ch.isalpha()]


def split_syllables(phones, n):
    """Split a word's phones into n syllables of (onset, nucleus, coda)."""
    vidx = [i for i, p in enumerate(phones) if is_vowel(p)]
    if not vidx:
        return [([], ["AH0"], phones)] + [([], ["AH0"], [])] * (n - 1)
    if len(vidx) > n:  # more dictionary vowels than sung syllables: fold the rest into the last
        keep = vidx[: n - 1]
        groups = keep + [vidx[n - 1]]
        nuclei = [[phones[i]] for i in keep] + [[p for p in phones[vidx[n - 1]:] if is_vowel(p)]]
        tail_cons = [p for p in phones[vidx[n - 1]:] if not is_vowel(p)]
        vidx = groups
    else:
        nuclei = [[phones[i]] for i in vidx]
        tail_cons = phones[vidx[-1] + 1:]
        while len(nuclei) < n:
            nuclei.append([phones[vidx[-1]]])
            vidx.append(vidx[-1])
    sylls = []
    onset = phones[: vidx[0]]
    for k in range(len(nuclei)):
        if k + 1 < len(nuclei) and vidx[k + 1] > vidx[k]:
            between = [p for p in phones[vidx[k] + 1: vidx[k + 1]] if not is_vowel(p)]
            coda, nxt = (between[:1], between[1:]) if len(between) >= 2 else ([], between)
        else:
            coda, nxt = (tail_cons if k == len(nuclei) - 1 else []), []
        sylls.append((onset, nuclei[k], coda))
        onset = nxt
    return sylls


# ---------------------------------------------------------------- score -> timeline
def notes_with_lyrics(score):
    spq = 60.0 / score["tempo_qpm"]
    t = 0.0
    out = []
    for bar in score["bars"]:
        lyr = bar.get("lyrics") or [None] * len(bar["notes"])
        for (pitch, length), syl in zip(bar["notes"], lyr):
            dur = (float(Fraction(length)) if isinstance(length, str) else length) * spq  # "1/3": a triplet
            if pitch is not None:
                out.append(dict(t=t, dur=dur * GATE, syl=syl))
            t += dur
    return out, t


def syllable_spans(notes):
    """Group notes into sung syllables (melisma notes extend the previous one) and words."""
    sylls = []
    for n in notes:
        if n["syl"] == "_" and sylls:
            sylls[-1]["end"] = n["t"] + n["dur"]
            continue
        text = n["syl"] if n["syl"] not in (None, "_") else "ah"
        sylls.append(dict(text=text, start=n["t"], end=n["t"] + n["dur"]))
    words, cur = [], []
    for s in sylls:
        cur.append(s)
        if not s["text"].endswith("-"):
            words.append(cur)
            cur = []
    if cur:
        words.append(cur)
    return words


def vec(f, bw, voiced, asp, fric, ff, fb):
    return [*f, 4000.0, *bw, voiced, asp, fric, ff, fb]


def vowel_targets(nucleus):
    """List of formant vectors for a nucleus (diphthongs give two)."""
    out = []
    for p in nucleus:
        b = base(p)
        if b in DIPHTHONGS:
            out += [VOWELS[DIPHTHONGS[b][0]], VOWELS[DIPHTHONGS[b][1]]]
        else:
            out.append(VOWELS.get(b, VOWELS["AH"]))
    return out


def consonant_segments(p, next_vowel):
    """[(duration, vector)] for one consonant phone."""
    b = base(p)
    if b in AFFRICATES:
        a, f = AFFRICATES[b]
        return consonant_segments(a, next_vowel)[:1] + consonant_segments(f, next_vowel)
    if b in PLOSIVES:
        ff, fb, v = PLOSIVES[b]
        return [(0.04, vec(NEUTRAL, VOWEL_BW, v * 0.5, 0, 0, ff, fb)),
                (0.02, vec(NEUTRAL, VOWEL_BW, v, 0, 0.8, ff, fb))]
    c = CONSONANTS.get(b)
    if c is None:
        return []
    f = next_vowel if b == "HH" else c["f"]
    return [(c["dur"], vec(f, c["bw"], c["voiced"], c["asp"], c["fric"], c["ff"], c["fb"]))]


def keyframes(words, lang="en"):
    keys = []  # (time, vector)
    for word in words:
        texts = [s["text"].rstrip("-") for s in word]
        sylls = split_syllables(pronounce_lang("".join(texts), lang), len(word))
        for span, (onset, nucleus, coda) in zip(word, sylls):
            targets = vowel_targets(nucleus)
            first_v, last_v = targets[0], targets[-1]
            on = [seg for p in onset for seg in consonant_segments(p, first_v)]
            co = [seg for p in coda for seg in consonant_segments(p, last_v)]
            length = span["end"] - span["start"]
            cons = sum(d for d, _ in on + co)
            scale = min(1.0, 0.5 * length / cons) if cons > 0 else 1.0
            t = span["start"]
            for d, v in on:
                keys.append((t, v)); keys.append((t + d * scale * 0.8, v)); t += d * scale
            vt_end = span["end"] - sum(d for d, _ in co) * scale
            seg = (vt_end - t) / max(1, len(targets))
            for i, f in enumerate(targets):
                v = vec(f, VOWEL_BW, 1.0, 0.0, 0.0, 4000, 3000)
                keys.append((t + seg * i + min(0.03, seg * 0.3), v))
                keys.append((t + seg * (i + 1) - min(0.03, seg * 0.3), v))
            t = vt_end
            for d, v in co:
                keys.append((t, v)); keys.append((t + d * scale * 0.8, v)); t += d * scale
    return sorted(keys, key=lambda k: k[0])


def control_frames(keys, total_s):
    n = int(total_s * SR / HOP) + 2
    frames = []
    k = 0
    for i in range(n):
        t = i * HOP / SR
        while k + 1 < len(keys) and keys[k + 1][0] <= t:
            k += 1
        if t <= keys[0][0]:
            frames.append(keys[0][1]); continue
        if k + 1 >= len(keys):
            frames.append(keys[-1][1]); continue
        (t0, a), (t1, b) = keys[k], keys[k + 1]
        w = 0.0 if t1 <= t0 else min(1.0, (t - t0) / (t1 - t0))
        frames.append([x * (1 - w) + y * w for x, y in zip(a, b)])
    return frames


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    score_path, out_path = Path(sys.argv[1]), Path(sys.argv[2])
    preset = sys.argv[3] if len(sys.argv) > 3 and "=" not in sys.argv[3] else "harmonic"
    extra = [a for a in sys.argv[3:] if "=" in a]
    score = json.loads(score_path.read_text())
    if not any("lyrics" in b for b in score["bars"]):
        sys.exit(f"{score_path} has no lyrics")
    notes, total = notes_with_lyrics(score)
    words = syllable_spans(notes)
    keys = keyframes(words, score.get("lyrics_language", "en"))
    frames = control_frames(keys, total + 2.0)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        mid, src, ctl = Path(tmp) / "song.mid", Path(tmp) / "source.wav", Path(tmp) / "controls.f32"
        subprocess.run(["uv", "run", "python", str(ROOT / "tools/score_to_midi.py"), str(score_path), str(mid),
                        "--melody-only"], check=True,
                       cwd=ROOT, capture_output=True)
        defaults = ["attack=0.01", "decay=0.2", "sustain=0.9", "release=0.08"]
        if preset == "harmonic":
            defaults.append("output=prob")
        subprocess.run([str(ROOT / "build-core/core/qs_song"), str(mid), str(src), preset, *defaults, *extra], check=True)
        with open(ctl, "wb") as f:
            for fr in frames:
                f.write(struct.pack("<13f", *fr))
        subprocess.run([str(ROOT / "build-core/core/choir_filter"), str(src), str(ctl), str(out_path)], check=True)
    sung = " ".join("".join(s["text"].rstrip("-") for s in w) for w in words)
    print(f"{len(words)} words, {sum(len(w) for w in words)} syllables: {sung[:120]}...")


if __name__ == "__main__":
    main()
