#!/usr/bin/env python3
"""Extract a whole orchestra from a SoundFont 2 file into sample folders the engine can read.

Each line of the table (TSV, see below) is one instrument. For every sample of the preset it writes a WAV and a row of
manifest.tsv, and it MEASURES each recording's real pitch (YIN), because fine tuning differs from recording to recording
by up to 45 cents, which is audible in a chord. A measurement is trusted only within 60 cents of what the preset says;
further away it is an octave error or an inharmonic sound (timpani, glockenspiel), so the preset's value is kept and the
report marks the row with "preset".

table columns (tab separated, # starts a comment):
  key  bank  program  kind  seconds  [keyLo  keyHi]  [sampleRegex]
    kind:  sustain  the loop is unrolled to `seconds`; loopStart/loopLen are written so the player can keep going
           decay    a recording that dies away by itself; cut at `seconds` with a short fade, no loop
           ring     a short recording with a loop in its tail (harp, glockenspiel): unrolled to `seconds`, the player
                    supplies the decay
           unpitched  like decay, no pitch measurement, one key
    keyLo keyHi: only recordings whose measured pitch lies in this range are kept
    sampleRegex: only samples whose name matches (percussion kits)

usage:  python sf2_extract_orchestra.py file.sf2 table.tsv outDir
Then encode the WAVs (references/timbres.md); manifest.tsv names files without an extension, so .m4a is looked for first.
"""
import math
import os
import re
import subprocess
import sys
import tempfile

from common import utf8_console, write_wav16
from sf2_extract_loop import unroll
from sf2_extract_piano import pcm16, read_zones
from sf2_zones import read_sf2

HERE = os.path.dirname(os.path.abspath(__file__))


def yin_pitch(x, rate, nominal):
    """Sounding pitch (fractional MIDI) of a mono sequence, searched from two octaves under to two over `nominal`."""
    f = 440 * 2 ** ((nominal - 69) / 12)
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
    d = [0.0] * (hi + 2)
    run = 0.0
    cm = [1.0] * (hi + 2)
    for t in range(1, hi + 2):
        s = 0.0
        for i in range(W):
            e = y[i] - y[i + t]
            s += e * e
        d[t] = s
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
    # refine at the full rate over many periods: the period grows to a few hundred samples and is read to a fraction
    per = tau * D
    k = max(1, int(0.12 * rate / per))
    i0 = start
    L = min(len(x) - i0 - int(per * k) - 4, int(0.05 * rate))
    if L > 64:
        c0 = int(round(per * k))
        span = max(2, int(c0 * 0.012))
        vals = []
        for lag in range(c0 - span, c0 + span + 1):
            vals.append(sum(x[i0 + i] * x[i0 + i + lag] for i in range(0, L, 2)))
        j = max(range(len(vals)), key=lambda q: vals[q])
        if 0 < j < len(vals) - 1:
            a, b, c = vals[j - 1], vals[j], vals[j + 1]
            den = a - 2 * b + c
            lag = c0 - span + j + (0.5 * (a - c) / den if den < 0 else 0)
            per = lag / k
    return 69 + 12 * math.log2(rate / per / 440)


def main():
    utf8_console()
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    sf2, table, out = sys.argv[1:]
    d, ck = read_sf2(sf2)
    smpl = ck['smpl'][0]
    report = []
    for line in open(table, encoding='utf-8'):
        line = line.split('#')[0].strip()
        if not line:
            continue
        f = re.split(r'\t+', line)
        key, bank, prog, kind, secs = f[0], f[1], f[2], f[3], float(f[4])
        lo = int(f[5]) if len(f) > 5 and f[5] != '-' else 0
        hi = int(f[6]) if len(f) > 6 and f[6] != '-' else 127
        rx = re.compile(f[7]) if len(f) > 7 else None
        with tempfile.TemporaryDirectory() as td:
            zt = os.path.join(td, 'z.tsv')
            subprocess.run([sys.executable, os.path.join(HERE, 'sf2_zones.py'), sf2, bank, prog, '--zones', zt], check=True, stdout=subprocess.DEVNULL)
            zones = read_zones(zt)
        vmax = max(z['vhi'] for z in zones)
        first = {}
        for z in zones:
            if z['vhi'] == vmax and z['sample'] not in first and (not rx or rx.search(z['sample'])):
                first[z['sample']] = z
        odir = os.path.join(out, key)
        os.makedirs(odir, exist_ok=True)
        done, rows, used_preset = set(), [], set()
        for name, z in first.items():
            if name in done:
                continue
            done.add(name)
            m = re.match(r'^(.*?)[\s(-]*([LR])\)?$', name)
            zl, zr = z, None
            if m:
                for lt, rt in ((m.group(1) + 'L', m.group(1) + 'R'), (m.group(1) + '-L', m.group(1) + '-R'), (m.group(1) + '(L)', m.group(1) + '(R)')):
                    if lt in first and rt in first:
                        zl, zr = first[lt], first[rt]
                        done.update((lt, rt))
                        break
            rate = zl['rate']
            n = int(secs * rate)
            if kind in ('sustain', 'ring'):
                L = unroll(d, smpl, zl, n)
                R = unroll(d, smpl, zr, n) if zr else None
            else:
                ln = min(n, zl['end'] - zl['start'])
                L = pcm16(d, smpl, zl['start'], ln)
                R = pcm16(d, smpl, zr['start'], min(ln, zr['end'] - zr['start'])) if zr else None
                n = len(L)
                fade = int(0.08 * rate)
                for i in range(max(0, n - fade), n):
                    w = (n - i) / fade
                    L[i] = int(L[i] * w)
                    if R is not None and i < len(R):
                        R[i] = int(R[i] * w)
            nominal = zl['root'] - zl['tune'] / 100
            if kind == 'unpitched':
                pitch = 60.0
            else:
                pitch = yin_pitch([v / 32768 for v in L], rate, nominal)
                if pitch is None or abs(pitch - nominal) > 0.6:
                    used_preset.add(name)
                    pitch = nominal
            if pitch < lo - 0.5 or pitch > hi + 0.5:
                continue
            rows.append((pitch, name, zl, L, R, rate, n))
        rows.sort(key=lambda r: r[0])
        lines = ['\t'.join('file root tune klo khi seconds rate atten loopStart loopLen attack release ch'.split())]
        for i, (pitch, name, zl, L, R, rate, n) in enumerate(rows):
            root = int(round(pitch))
            tune = round((root - pitch) * 100, 1)
            klo = 0 if i == 0 else int(math.floor((rows[i - 1][0] + pitch) / 2)) + 1
            khi = 127 if i == len(rows) - 1 else int(math.floor((pitch + rows[i + 1][0]) / 2))
            fn = f'{key}-{i:02d}-{root}'
            if R is not None:
                st = L.__class__('h', bytes(4 * min(len(L), len(R))))
                st[0::2], st[1::2] = L[:len(st) // 2], R[:len(st) // 2]
            else:
                st = L
            if sys.byteorder == 'big':
                st.byteswap()
            write_wav16(os.path.join(odir, fn + '.wav'), rate, 2 if R is not None else 1, st.tobytes())
            ls = (zl['ls'] - zl['start']) / rate if kind == 'sustain' else 0
            ll = (zl['le'] - zl['ls']) / rate if kind == 'sustain' else 0
            lines.append('%s\t%d\t%.1f\t%d\t%d\t%.3f\t%d\t%.1f\t%.5f\t%.5f\t%.3f\t%.3f\t%d' % (fn, root, tune, klo, khi, n / rate, rate, zl['atten'], ls, ll, zl['attack'], 0, 2 if R is not None else 1))
            nominal = zl['root'] - zl['tune'] / 100
            report.append(f'{key:5s} {name:26s} preset {nominal:6.1f}  used {pitch:7.2f}{" preset" if name in used_preset else ""}  keys {klo:3d}-{khi:3d}  {n / rate:5.2f}s  {"st" if R is not None else "mono"}')
        with open(os.path.join(odir, 'manifest.tsv'), 'w', encoding='utf-8', newline='\n') as t:
            t.write('\n'.join(lines) + '\n')
        print(f'{key}: {len(rows)} recordings')
    print('\n'.join(report))


if __name__ == '__main__':
    main()
