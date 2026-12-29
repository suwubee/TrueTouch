#!/usr/bin/env python3
"""Measure the pitch each recording really sounds at and write it into its manifest.tsv as two columns, pitch and pitch0.

`tune` is left as it is: pieces made before read it and must not change. pitch is the sustain's pitch and pitch0 that of the first
0.45 s, which is what a short note plays (fractional MIDI; a low section can sit 8-17 cents flatter in its first half second). The
orchestra engine uses them with plan.retune (references/engine.md). Why: sf2_extract_orchestra.py reads `tune` with YIN, whose last
step looks for the lag peak within ±1.2 % of about 0.12 s, which is ±63 samples at 44.1 kHz. Above about 694 Hz a period is shorter
than that, the peak one period early or late can win, and the reading is 6-20 cents off; a steady synthetic G5 reads 18 cents flat.
Out of 176 orchestral recordings, 35 came out more than 10 cents off (lab/dynamics/pitch-check.md).

How: each harmonic's frequency from the phase advance between two Hann windows a quarter window apart, the harmonics weighted by
power, every 10 ms, the median over the sustain. A value is written only when a second method agrees within 5 cents (the peaks of
the spectrum, or YIN with its search kept within half a period); otherwise both columns stay empty and the engine keeps `tune`.
Plucked strings (pzz), the bars and drums (tim gl ce xy) and the kits are left empty: their pitch slides or is not harmonic.

usage:  python pitch_measure.py FOLDER [FOLDER ...]   a sample folder (holds manifest.tsv), or a folder of them (assets/samples;
                                                       assets/samples/dyn is a folder of them too and is not entered from above)
Reads name.wav when it is there (get_samples.py runs this before compressing), else decodes name.m4a with ffmpeg or afconvert.
Python 3.8+, standard library only.
"""
import math
import operator
import os
import shutil
import subprocess
import sys
import tempfile
from multiprocessing import Pool

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # the sibling scripts, also under python -I

from common import utf8_console   # noqa: E402
from dyn_import import read_wav, spectrum_pitch   # noqa: E402

SKIP = {'pzz', 'tim', 'gl', 'ce', 'xy', 'bd', 'sn', 'cr', 'sp', 'tri', 'tm', 'wbk', 'brn'}
DECAY = {'hp'}   # read from the strike while it rings, not over a sustain
AGREE = 0.05     # semitones
COLS = ('pitch', 'pitch0')


def freq_of(m):
    return 440 * 2 ** ((m - 69) / 12)


def midi_of(f):
    return 69 + 12 * math.log2(f / 440)


def med(v):
    v = sorted(v)
    return v[len(v) // 2] if v else None


def region(x, rate, decay):
    """Where to read the pitch: past the attack, while the note still sounds (samples)."""
    H = int(0.01 * rate)
    lv = [math.sqrt(sum(v * v for v in x[i:i + H]) / H) for i in range(0, len(x) - H, H)]
    top = max(lv) or 1e-9
    on = next(i for i, v in enumerate(lv) if v > top * 0.03)
    if decay:
        pk = max(range(len(lv)), key=lambda i: lv[i])
        a = (pk + 3) * H
        z = next((i for i in range(pk, len(lv)) if lv[i] < top * 0.06), len(lv)) * H
        z = min(z, a + int(1.5 * rate))
    else:
        a = (on + 10) * H
        sus = sorted(lv[on + 10:])[len(lv[on + 10:]) // 2] if len(lv) > on + 20 else top
        z = next((i for i in range(len(lv) - 1, on, -1) if lv[i] > sus * 0.3), len(lv)) * H
        z = min(z, len(x) - int(0.08 * rate))   # the engine's last 80 ms are a release
    return a, max(a + 1, z)


def phase_track(x, rate, f0, a, z, nh=8):
    """Every 10 ms from a to z: the frequency of each harmonic from the phase advance over a quarter window. [(t, [(n, power, f_n / n), ...]), ...]"""
    P = rate / f0
    W = max(64, int(round(8 * P)))
    h = W // 4
    win = [0.5 - 0.5 * math.cos(2 * math.pi * (i + 0.5) / W) for i in range(W)]
    tables = []
    for n in range(1, nh + 1):
        fc = n * f0
        if fc > min(9000, 0.42 * rate):
            break
        w = 2 * math.pi * fc / rate
        tables.append((n, fc, [win[i] * complex(math.cos(w * i), -math.sin(w * i)) for i in range(W)]))
    out = []
    for t in range(a, z - W - h, int(0.01 * rate)):
        s1, s2 = x[t:t + W], x[t + h:t + h + W]
        row = []
        for n, fc, tb in tables:
            X1 = sum(map(operator.mul, s1, tb))
            X2 = sum(map(operator.mul, s2, tb))
            p = abs(X1) ** 2
            if p <= 0:
                continue
            c = X2 * X1.conjugate()
            d = math.atan2(c.imag, c.real) - 2 * math.pi * fc * h / rate
            d = (d + math.pi) % (2 * math.pi) - math.pi
            row.append((n, p, (fc + d * rate / (2 * math.pi * h)) / n))
        if row:
            out.append(((t + h / 2 + W / 2) / rate, row))
    return out


def summarise(track, t0=None, t1=None):
    """The per-frame pitch (Hz, sorted) and each harmonic's own readings, over t0..t1 s or all."""
    fr, per_n = [], {}
    for t, row in track:
        if t0 is not None and not (t0 <= t <= t1):
            continue
        top = max(p for _, p, _ in row)
        use = [(p, f) for _, p, f in row if p > top * 1e-3]   # harmonics 30 dB under the strongest carry noise, not pitch
        fr.append(sum(p * f for p, f in use) / sum(p for p, _ in use))
        for n, p, f in row:
            if p > top * 1e-2:
                per_n.setdefault(n, []).append(f)
    if not fr:
        return None
    fr.sort()
    return fr, per_n


def yin_half(x, rate, nominal):
    """yin_pitch of sf2_extract_orchestra.py with one change: the refinement looks for the lag peak within half a period of k periods, never further."""
    f = freq_of(nominal)
    D = max(1, int(rate / (f * 24)))
    start = min(len(x) // 3, int(0.25 * rate))
    y = []
    for i in range(start, len(x) - D, D):
        y.append(sum(x[i:i + D]) / D)
        if len(y) > 1600:
            break
    r = rate / D
    lo, hi = max(2, int(r / (f * 4))), int(r / (f / 4)) + 2
    W = min(len(y) - hi - 2, max(4 * hi, 300))
    if W < 32:
        return None
    run, cm = 0.0, [1.0] * (hi + 2)
    for t in range(1, hi + 2):
        s = 0.0
        for i in range(W):
            e = y[i] - y[i + t]
            s += e * e
        run += s
        cm[t] = s * t / (run or 1e-12)
    best = None
    for t in range(lo, hi):
        if cm[t] < 0.12 and cm[t] <= cm[t - 1] and cm[t] <= cm[t + 1]:
            best = t
            break
    if best is None:
        best = min(range(lo, hi + 1), key=lambda t: cm[t])
    a, b, c = cm[best - 1], cm[best], cm[best + 1]
    den = a - 2 * b + c
    tau = best + (0.5 * (a - c) / den if den > 0 else 0)
    per = tau * D
    k = max(1, int(0.12 * rate / per))
    i0 = start
    L = min(len(x) - i0 - int(per * k) - 4, int(0.05 * rate))
    if L > 64:
        c0 = int(round(per * k))
        span = max(2, min(int(c0 * 0.012), int(0.45 * per)))
        vals = [sum(x[i0 + i] * x[i0 + i + lag] for i in range(0, L, 2)) for lag in range(c0 - span, c0 + span + 1)]
        j = max(range(len(vals)), key=lambda q: vals[q])
        if 0 < j < len(vals) - 1:
            a, b, c = vals[j - 1], vals[j], vals[j + 1]
            den = a - 2 * b + c
            lag = c0 - span + j + (0.5 * (a - c) / den if den < 0 else 0)
            per = lag / k
    return 69 + 12 * math.log2(rate / per / 440)


def measure(x, rate, root, assumed, decay=False):
    """(pitch, pitch0, checked by) in fractional MIDI, or None when no second method agrees or the reading is over 60 cents from `assumed`."""
    a, z = region(x, rate, decay)
    f = freq_of(root)
    s = None
    for _ in range(2):   # from the name, then again from its own answer so the windows sit on the harmonics
        tr = phase_track(x, rate, f, a, z)
        s = summarise(tr)
        if not s:
            return None
        f = med(s[0])
    pitch = midi_of(f)
    if abs(pitch - assumed) > 0.6:
        return None
    ea = summarise(tr, 0, 0.45)
    pitch0 = midi_of(med(ea[0])) if ea else pitch
    sp = spectrum_pitch(x, rate, root, a, z)
    if sp is not None and abs(sp - pitch) <= AGREE:
        return pitch, pitch0, 'spectrum'
    yh = yin_half(x, rate, pitch)
    if yh is not None and abs(yh - pitch) <= AGREE:
        return pitch, pitch0, 'yin'
    return None


def decoder():
    if shutil.which('ffmpeg'):
        return lambda a, b: subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', a, '-c:a', 'pcm_s16le', b], check=False).returncode == 0
    if shutil.which('afconvert'):
        return lambda a, b: subprocess.run(['afconvert', '-f', 'WAVE', '-d', 'LEI16', a, b], check=False, stderr=subprocess.DEVNULL).returncode == 0
    return None


def one(job):
    folder, key, name, root, assumed, tmp = job
    base = os.path.join(folder, name)
    path = base if os.path.splitext(name)[1] else (base + '.wav' if os.path.exists(base + '.wav') else base + '.m4a')
    if not path.lower().endswith('.wav'):
        dec = decoder()
        wav = os.path.join(tmp, f'{key}-{os.path.basename(path)}.wav')
        if not dec or not dec(path, wav):
            return None
        path = wav
    x, rate = read_wav(path)
    try:
        return measure(x, rate, root, assumed, key in DECAY)
    except (ValueError, StopIteration, ZeroDivisionError):
        return None


def folders(args):
    for p in args:
        if os.path.isfile(os.path.join(p, 'manifest.tsv')):
            yield p
        else:
            for d in sorted(os.listdir(p)):
                if os.path.isfile(os.path.join(p, d, 'manifest.tsv')):
                    yield os.path.join(p, d)


def main():
    utf8_console()
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    todo = []
    for folder in folders(sys.argv[1:]):
        key = os.path.basename(os.path.normpath(folder))
        with open(os.path.join(folder, 'manifest.tsv'), encoding='utf-8', newline='') as f:
            lines = f.read().split('\n')
        hdr = lines[0].split('\t')
        if key in SKIP or 'layer' in hdr or 'root' not in hdr:   # the piano has its own engine
            continue
        todo.append((folder, key, hdr, [l.split('\t') for l in lines[1:] if l]))
    with tempfile.TemporaryDirectory() as tmp:
        jobs = [(folder, key, r[hdr.index('file')], int(r[hdr.index('root')]), int(r[hdr.index('root')]) - float(r[hdr.index('tune')]) / 100, tmp)
                for folder, key, hdr, rows in todo for r in rows]
        with Pool(min(8, os.cpu_count() or 1)) as p:
            res = iter(p.map(one, jobs, chunksize=1))
    for folder, key, hdr, rows in todo:
        new = [c for c in COLS if c not in hdr]
        cols = hdr + new
        idx = [cols.index(c) for c in COLS]
        n = off = 0
        worst = 0.0
        for r in rows:
            r += [''] * len(new)
            m = next(res)
            assumed = int(r[cols.index('root')]) - float(r[cols.index('tune')]) / 100
            r[idx[0]], r[idx[1]] = (f'{m[0]:.3f}', f'{m[1]:.3f}') if m else ('', '')
            if m:
                n += 1
                c = 100 * (m[0] - assumed)
                worst = max(worst, abs(c))
                off += abs(c) > 10
        with open(os.path.join(folder, 'manifest.tsv'), 'w', encoding='utf-8', newline='\n') as f:
            f.write('\n'.join('\t'.join(r) for r in [cols] + rows) + '\n')
        print(f'{key:8s} measured {n:3d}/{len(rows):3d}   off by more than 10 cents from tune: {off:2d}   largest {worst:5.1f} cents')


if __name__ == '__main__':
    main()
