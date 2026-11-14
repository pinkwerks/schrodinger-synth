"""Plot a spectrogram per WAV in a folder into one PNG: uv run python tools/spectrograms.py out/rt"""
import sys, wave
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

folder = Path(sys.argv[1])
files = sorted(folder.glob("*.wav"))
fig, axes = plt.subplots(len(files), 1, figsize=(10, 1.9 * len(files)))
for ax, f in zip(np.atleast_1d(axes), files):
    with wave.open(str(f)) as w:
        sr = w.getframerate()
        x = np.frombuffer(w.readframes(w.getnframes()), "<i2").reshape(-1, w.getnchannels())[:, 0] / 32768.0
    ax.specgram(x, NFFT=4096, Fs=sr, noverlap=3072, cmap="magma", vmin=-120)
    ax.set_ylim(0, 3000)
    ax.set_ylabel("Hz")
    ax.set_title(f"{f.name}   peak {np.max(np.abs(x)):.2f}  nan {int(np.isnan(x).sum())}", fontsize=8, loc="left")
fig.tight_layout()
out = folder / "spectrograms.png"
fig.savefig(out, dpi=80)
print(out)
