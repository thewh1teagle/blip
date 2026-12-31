# /// script
# dependencies = ["numpy", "scipy", "soundfile"]
# ///
"""Makes the notification sounds as WAV files: uv run make.py. Then: ffmpeg -i done.wav -c:a libvorbis -q:a 6 ../app/src/main/res/raw/done.ogg"""
import numpy as np, soundfile as sf
from scipy.signal import butter, sosfilt, fftconvolve
SR = 48000; rng = np.random.default_rng(7); T = np.arange(int(2.2 * SR)) / SR
hz = lambda n: 440 * 2 ** ((n - 69) / 12)
filt = lambda x, f, kind="low", order=2: sosfilt(butter(order, f, kind, fs=SR, output="sos"), x)
env = lambda a, d: (1 - np.exp(-T / a)) * np.exp(-T / d)
pan = lambda x, p: np.stack([x * np.cos((p + 1) * np.pi / 4), x * np.sin((p + 1) * np.pi / 4)])

def keys(n, warm=1.):
    """a soft electric piano: two slightly detuned FM voices, bright only in the first moment, with a quiet tine and a low body"""
    out = np.zeros((2, len(T)))
    for cents, p in ((-4, -.55), (4, .55)):
        f = hz(n + cents / 100); m = np.sin(2 * np.pi * f * T) * (.9 * np.exp(-T / .07) + .15 * np.exp(-T / .4)) * warm
        x = np.sin(2 * np.pi * f * T + m) * env(.005, .32); x += .035 * warm * np.sin(2 * np.pi * f * 7 * T) * env(.001, .035)
        out += pan(x, p)
    return out / 2 + pan(.22 * np.sin(2 * np.pi * hz(n - 12) * T) * env(.006, .16), 0)

def pad(ns, level):
    """a chord that blooms behind the notes"""
    return level * sum(pan(np.sin(2 * np.pi * hz(n + c / 100) * T) * env(.09, .34), p) for i, n in enumerate(ns) for c, p in ((-5, -.8), (6, .8))) / len(ns)

def at(x, s): k = int(s * SR); return np.pad(x, ((0, 0), (k, 0)))[:, :len(T)]

def room(x, wet, tail):
    t = np.arange(int(.9 * SR)) / SR; pre = int(.011 * SR); out = x.copy()
    for ch in (0, 1):
        ir = rng.normal(0, 1, len(t)) * np.exp(-t / tail) * (1 - np.exp(-t / .006)); ir = filt(filt(ir, 4200), 260, "high"); ir /= np.sqrt((ir ** 2).sum())
        out[ch] += wet * np.pad(fftconvolve(x.mean(0), ir), (pre, 0))[:x.shape[1]]
    return out

# notes: (start, MIDI note, level); then the chord behind them, its level, and its start
TUNES = dict(
    done=([(0, 69, .7), (.105, 76, 1)], (69, 76, 83), .30, .10),
    failed=([(0, 69, .8), (.15, 64, 1)], (57, 64), .22, .15),
    question=([(0, 67, .75), (.14, 76, .95)], (67, 74), .26, .13))
for name, (notes, chord, level, start) in TUNES.items():
    warm = .45 if name == "failed" else 1.
    x = sum(l * at(keys(n, warm), s) for s, n, l in notes) + at(pad(chord, level), start)
    x = filt(room(x, .20, .16), 3200 if name == "failed" else 6500, order=1); x = np.stack([filt(c, 150, "high") for c in x])
    e = np.sqrt(np.convolve((x ** 2).sum(0), np.ones(960) / 960, "same")); end = np.nonzero(e > e.max() * .015)[0][-1]; x = x[:, :end]
    k = int(.45 * end); x[:, -k:] *= np.cos(np.linspace(0, np.pi / 2, k)) ** 2
    x *= .10 / np.sqrt((x[:, :int(.4 * SR)] ** 2).mean()); x *= min(1, .8 / np.abs(x).max())
    sf.write(f"{name}.wav", x.T, SR, subtype="PCM_16")
