#!/usr/bin/env python3
"""Turn TinySOL (CC BY 4.0) into dynamic layers the engine can load: assets/samples/dyn/<key>/ with audio and manifest.tsv.

Each key gets the pp, mf and ff layers of one instrument, every second semitone. Each recording is trimmed to its first sound, its real pitch is measured from its spectrum, a loop
is found in its sustain and unrolled to the file's end, and the time it takes to reach its sustain is written down. Levels are left alone: the engine scales every
recording to one sustain level, so a layer carries timbre and the gain carries loudness.

usage:  python dyn_import.py TINYSOL_ROOT METADATA.csv OUT_DIR [--seconds 3.6] [--step 2] [--jobs 8] [--only tp,hns]
TINYSOL_ROOT holds Brass/, Strings/, Winds/. get_samples.py --dyn calls this. Python 3.8+, standard library only.
"""
import argparse
import array
import csv
import math
import os
import re
import struct
import sys
from multiprocessing import Pool

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # the sibling scripts, also under python -I

from common import utf8_console, write_wav16

# engine key: TinySOL instrument, and for bowed strings the order to try strings in (the highest string that holds the note, as a player in first position would)
KEYS = {'tp': 'TpC', 'hns': 'Hn', 'tb': 'Tbn', 'tu': 'BTb', 'fl': 'Fl', 'ob': 'Ob', 'cl': 'ClBb', 'bn': 'Bn', 'vn': 'Vn', 'va': 'Va', 'vc': 'Vc', 'cb': 'Cb'}
# where a layer sits on the score's v. mf falls midway between pp and ff in dB in every instrument measured (0.41–0.66 of the way, lab/dynamics); that makes it about the geometric mean
DYN_V = {'pp': 0.25, 'mf': 0.48, 'ff': 0.92}


def read_wav(path):
    with open(path, 'rb') as f:
        d = f.read()
    if d[:4] != b'RIFF' or d[8:12] != b'WAVE':
        raise ValueError('not WAV: ' + path)
    p, ch, rate, bits, raw = 12, 1, 44100, 16, b''
    while p + 8 <= len(d):
        cid, ln = d[p:p + 4], struct.unpack_from('<I', d, p + 4)[0]
        if cid == b'fmt ':
            _, ch, rate = struct.unpack_from('<HHI', d, p + 8)
            bits = struct.unpack_from('<H', d, p + 22)[0]
        elif cid == b'data':
            raw = d[p + 8:p + 8 + ln]
        p += 8 + ln + (ln & 1)
    if bits != 16:
        raise ValueError(f'{bits} bits: {path}')
    a = array.array('h')
    a.frombytes(raw[:len(raw) // 2 * 2])
    if sys.byteorder == 'big':
        a.byteswap()
    if ch == 2:
        return [(x + y) / 65536 for x, y in zip(a[0::2], a[1::2])], rate
    return [v / 32768 for v in a], rate


def power(x):
    """Power spectrum of a real list of length 2^k."""
    n = len(x)
    bits = int(math.log2(n))
    rev = [0] * n
    for i in range(n):
        rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1))
    re_, im = [x[r] for r in rev], [0.0] * n
    cs, sn = [math.cos(2 * math.pi * k / n) for k in range(n // 2)], [-math.sin(2 * math.pi * k / n) for k in range(n // 2)]
    size = 2
    while size <= n:
        half, step = size // 2, n // size
        for start in range(0, n, size):
            k = 0
            for i in range(start, start + half):
                j = i + half
                c, d = cs[k], sn[k]
                a, b = re_[j], im[j]
                tr, ti = a * c - b * d, a * d + b * c
                re_[j], im[j] = re_[i] - tr, im[i] - ti
                re_[i] += tr
                im[i] += ti
                k += step
        size *= 2
    return [re_[k] * re_[k] + im[k] * im[k] for k in range(n // 2)]


def spectrum_pitch(x, rate, midi, a, z):
    """Sounding pitch (fractional MIDI) from the peaks of the strongest low harmonics, in three windows of the sustain. YIN in sf2_extract_orchestra.py reads high notes
    20 cents or more off (a period of a few dozen samples): a flute's C#6 that TinySOL tuned to within a cent read 28 cents flat. None if nothing is found within 60 cents."""
    N = 16384
    f0 = 440 * 2 ** ((midi - 69) / 12)
    if z - a < N:
        a, z = max(0, z - N), z
    if len(x) < N:
        return None
    w = [0.5 - 0.5 * math.cos(2 * math.pi * i / N) for i in range(N)]
    span = max(0, z - a - N)
    out = []
    for c in range(3):
        o = min(len(x) - N, a + span * c // 2)
        P = power([x[o + i] * w[i] for i in range(N)])
        df = rate / N
        best = []
        for n in range(1, 7):
            fc = n * f0
            if fc > 0.4 * rate:
                break
            lo, hi = max(2, int(fc * 2 ** (-60 / 1200) / df)), min(N // 2 - 3, int(fc * 2 ** (60 / 1200) / df) + 1)
            k = max(range(lo, hi + 1), key=lambda q: P[q])
            if P[k] <= P[k - 1] or P[k] <= P[k + 1]:
                continue
            A, B, C = math.log(P[k - 1] + 1e-20), math.log(P[k] + 1e-20), math.log(P[k + 1] + 1e-20)
            den = A - 2 * B + C
            cents = 1200 * math.log2((k + (0.5 * (A - C) / den if den else 0)) * df / fc)
            best.append((P[k], cents))
        if best:
            tot = sum(p for p, _ in best)
            out.append(sum(p * q for p, q in best) / tot)
    if not out:
        return None
    out.sort()
    return midi + out[len(out) // 2] / 100


def frames(x, H):
    return [math.sqrt(sum(v * v for v in x[i:i + H]) / H) for i in range(0, len(x) - H, H)]


def find_loop(x, rate, start, stop, lo_s, hi_s):
    """The loop length (a whole number of periods, near hi_s when the sustain allows) with the best match between a window at start and one a loop later. start and stop in samples."""
    W = int(0.05 * rate)
    lo, hi = int(lo_s * rate), min(int(hi_s * rate), stop - start - W - 1)
    if hi <= lo or start + W >= len(x):
        return None
    a = x[start:start + W:2]
    ea = sum(v * v for v in a) or 1e-12
    best, best_lag = -2.0, None
    for lag in range(hi, lo, -1):
        b = x[start + lag:start + lag + W:2]
        if len(b) < len(a):
            continue
        eb = sum(v * v for v in b) or 1e-12
        c = sum(p * q for p, q in zip(a, b)) / math.sqrt(ea * eb)
        # lengths near the top keep more of the note's life: a small preference that only decides among near ties
        c += 0.01 * (lag - lo) / (hi - lo)
        if c > best:
            best, best_lag = c, lag
    return (best_lag, best) if best_lag else None


def one(job):
    key, dyn, midi, src, out, secs, step = job
    x, rate = read_wav(src)
    H = int(0.004 * rate)
    fr = frames(x, H)
    if len(fr) < 20:
        return None
    # the level the engine scales to (0.35–1.15 s after the sound starts), on the first pass from the file's own loud part
    srt = sorted(fr)
    ref = srt[int(len(srt) * 0.75)] or 1e-9
    first = next((i for i, v in enumerate(fr) if v >= ref * 10 ** (-40 / 20)), 0)
    t0 = max(0, first * H - int(0.002 * rate))
    x = x[t0:]
    a0, z0 = int(0.35 * rate), min(len(x), int(1.15 * rate))
    if z0 - a0 < int(0.2 * rate):
        a0, z0 = len(x) // 3, len(x)
    sus = math.sqrt(sum(v * v for v in x[a0:z0]) / max(1, z0 - a0)) or ref
    fr = frames(x, H)
    on = next((i for i, v in enumerate(fr) if v >= sus * 0.5), 0) * H / rate
    above = [i for i, v in enumerate(fr) if v >= sus * 0.5]
    last = above[-1] * H if above else len(x)
    # real pitch; a measurement is trusted within 60 cents of the name, or it is an octave error
    pitch = spectrum_pitch(x, rate, midi, int(max(on + 0.1, 0.2) * rate), last)
    if pitch is None or abs(pitch - midi) > 0.6:
        pitch = midi
    tune = (midi - pitch) * 100
    # the loop: as late as the file allows while most of the note still sounds as itself
    N = int(secs * rate)
    earliest = int(max(on + 0.1, 0.2) * rate)
    stop = min(last, len(x))
    ls = max(earliest, min(stop, N) - int(0.75 * rate))
    found = find_loop(x, rate, ls, min(stop, ls + int(0.75 * rate)), 0.3, 0.6) if stop - ls > int(0.42 * rate) else None
    if not found:
        ls = earliest
        found = find_loop(x, rate, ls, stop, 0.1, 0.5)
    if not found:
        return (key, dyn, midi, 'no loop', os.path.basename(src))
    L, score = found
    XF = min(int(0.03 * rate), ls)
    loop = x[ls:ls + L]
    if XF:                                     # the seam: the loop's end fades into what led up to its start
        for i in range(XF):
            w = (i + 1) / (XF + 1)
            loop[L - XF + i] = loop[L - XF + i] * (1 - w) + x[ls - XF + i] * w
    y = x[:ls] + loop
    while len(y) < N:
        y += loop
    y = y[:N]
    peak = max(abs(v) for v in y) or 1
    pcm = array.array('h', (max(-32768, min(32767, int(v * 32767))) for v in y))
    if sys.byteorder == 'big':
        pcm.byteswap()
    name = f'{key}-{dyn}-{midi}'
    write_wav16(os.path.join(out, key, name + '.wav'), rate, 1, pcm.tobytes())
    return dict(key=key, row=[name, midi, f'{tune:.1f}', midi - step // 2, midi + step - step // 2 - 1, f'{len(y) / rate:.3f}', rate, '0.0', f'{ls / rate:.5f}', f'{L / rate:.5f}', '0.000', '0.000', 1, dyn, DYN_V[dyn], f'{on:.3f}', f'{score:.3f}', os.path.basename(src)])


def choose(rows, step):
    """For one instrument: which pitches, on which string. The same pitches and string in every layer. A note resampled from its neighbour (tag R) is avoided, and the grid moves to miss it."""
    by = {}
    for r in rows:
        by.setdefault(int(r['Pitch ID']), {}).setdefault(r['Dynamics'], []).append(r)
    both = sorted(m for m, d in by.items() if all(q in d for q in DYN_V))
    if not both:
        return []
    picks, m, top = [], both[0], both[-1]
    while m <= top:
        c = [q for q in (m, m + 1, m - 1) if q in by and all(d in by[q] for d in DYN_V) and q not in [p[0] for p in picks]]
        natural = [q for q in c if not any(re.search(r'R\d+[ud]', r['Path']) for d in DYN_V for r in by[q][d])]
        q = (natural or c or [None])[0]
        if q is not None:
            strings = set.intersection(*[{r['String ID (if applicable)'] for r in by[q][d]} for d in DYN_V])
            # highest string that holds the note; TinySOL numbers the highest string 1
            s = min(strings, key=lambda v: float(v) if v else 0) if strings else None
            take = {}
            for d in DYN_V:
                rs = [r for r in by[q][d] if s is None or r['String ID (if applicable)'] == s]
                rs.sort(key=lambda r: (bool(re.search(r'R\d+[ud]', r['Path'])), r['Path']))
                take[d] = rs[0]
            picks.append((q, take))
        m += step
    return picks


def main():
    utf8_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('root'); ap.add_argument('meta'); ap.add_argument('out')
    ap.add_argument('--seconds', type=float, default=3.6)
    ap.add_argument('--step', type=int, default=2)
    ap.add_argument('--jobs', type=int, default=max(1, (os.cpu_count() or 2) - 1))
    ap.add_argument('--only', default='')
    a = ap.parse_args()
    with open(a.meta, encoding='utf-8') as f:
        meta = list(csv.DictReader(f))
    want = [k for k in KEYS if not a.only or k in a.only.split(',')]
    jobs = []
    for k in want:
        rows = [r for r in meta if r['Instrument (abbr.)'] == KEYS[k]]
        os.makedirs(os.path.join(a.out, k), exist_ok=True)
        for midi, take in choose(rows, a.step):
            for d, r in take.items():
                jobs.append((k, d, midi, os.path.join(a.root, *r['Path'].split('/')), a.out, a.seconds, a.step))
    print(f'{len(jobs)} recordings for {len(want)} instruments', flush=True)
    res = {}
    with Pool(a.jobs) as pool:
        for r in pool.imap_unordered(one, jobs, chunksize=4):
            if isinstance(r, dict):
                res.setdefault(r['key'], []).append(r['row'])
            elif r:
                print('skipped', r, flush=True)
    head = 'file root tune klo khi seconds rate atten loopStart loopLen attack release ch dyn dynV on loopScore source'.split()
    for k, rows in res.items():
        rows.sort(key=lambda q: (q[1], DYN_V[q[13]]))
        with open(os.path.join(a.out, k, 'manifest.tsv'), 'w', encoding='utf-8', newline='\n') as f:
            f.write('\t'.join(head) + '\n' + ''.join('\t'.join(str(v) for v in q) + '\n' for q in rows))
        sc = sorted(float(q[16]) for q in rows)
        print(f"{k}: {len(rows)} recordings, roots {rows[0][1]}–{rows[-1][1]}, loop match median {sc[len(sc) // 2]:.3f}, worst {sc[0]:.3f}", flush=True)


if __name__ == '__main__':
    main()
