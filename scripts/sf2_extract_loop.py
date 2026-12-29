#!/usr/bin/env python3
"""Extract looped (sustained) instrument samples from a SoundFont 2 file as WAVs with the loop UNROLLED to a fixed
length, plus a manifest.tsv the browser sampler reads (file root tune klo khi seconds rate atten loopStart loopLen
attack release ch). Works with the zones TSV written by sf2_zones.py. Samples whose names end in L / R
(e.g. "Strings E4L", "Strings E4R") are paired into one stereo file; everything else is mono. The loop region is
repeated verbatim (SF2 loops are designed to be seamless), so the sampler can keep looping past the end of the file
by jumping back a whole number of loop lengths.

usage:  python sf2_extract_loop.py file.sf2 zones.tsv outDir prefix [vel=40] [rootLo=0] [rootHi=127] [seconds=4]
"""
import argparse
import array
import os
import re
import sys

from common import utf8_console, write_wav16
from sf2_extract_piano import pcm16, read_zones
from sf2_zones import read_sf2


def unroll(d, smpl, z, n):
    s = pcm16(d, smpl, z['start'], z['end'] - z['start'])
    ls, le = z['ls'] - z['start'], z['le'] - z['start']
    o = s[:le]
    if le > ls:
        while len(o) < n:
            o.extend(s[ls:le])
    if len(o) < n:
        o.extend(array.array('h', bytes(2 * (n - len(o)))))
    return o[:n]


def main():
    utf8_console()
    ap = argparse.ArgumentParser()
    ap.add_argument('sf2'); ap.add_argument('zones'); ap.add_argument('out'); ap.add_argument('prefix')
    ap.add_argument('vel', nargs='?', type=int, default=40)
    ap.add_argument('lo', nargs='?', type=int, default=0)
    ap.add_argument('hi', nargs='?', type=int, default=127)
    ap.add_argument('secs', nargs='?', type=float, default=4)
    a = ap.parse_args()
    d, ck = read_sf2(a.sf2)
    smpl = ck['smpl'][0]
    first, rng, order = {}, {}, []
    for r in read_zones(a.zones):
        if not (r['vlo'] <= a.vel <= r['vhi']) or r['root'] < a.lo or r['root'] > a.hi:
            continue
        n = r['sample']
        if n not in first:
            order.append(n)
            first[n] = r
        g = rng.setdefault(n, [127, 0])
        g[0], g[1] = min(g[0], r['klo']), max(g[1], r['khi'])
    os.makedirs(a.out, exist_ok=True)
    lines = ['\t'.join('file root tune klo khi seconds rate atten loopStart loopLen attack release ch'.split())]
    done, count = set(), 0
    for name in order:
        if name in done:
            continue
        z = first[name]
        m = re.match(r'^(.*?)\s*([LR])$', name)
        zl, zr = z, None
        if m:
            ln, rn = m.group(1) + 'L', m.group(1) + 'R'
            zl, zr = first.get(ln), first.get(rn)
            if not (zl and zr):
                zl, zr = z, None
            done.update((ln, rn))
        done.add(name)
        rate = zl['rate']
        n = int(a.secs * rate)
        L = unroll(d, smpl, zl, n)
        if zr:
            R = unroll(d, smpl, zr, n)
            st = array.array('h', bytes(4 * n))
            st[0::2], st[1::2] = L, R
        else:
            st = L
        if sys.byteorder == 'big':
            st.byteswap()
        ch = 2 if zr else 1
        fn = f"{a.prefix}-{zl['root']}".lower()
        write_wav16(os.path.join(a.out, fn + '.wav'), rate, ch, st.tobytes())
        g = rng[zl['sample']]
        if zr:
            g2 = rng[zr['sample']]
            g = [min(g[0], g2[0]), max(g[1], g2[1])]
        lines.append('%s\t%d\t%d\t%d\t%d\t%.3f\t%d\t%.1f\t%.5f\t%.5f\t%.3f\t%.3f\t%d' % (
            fn, zl['root'], zl['tune'], g[0], g[1], n / rate, rate, zl['atten'],
            (zl['ls'] - zl['start']) / rate, (zl['le'] - zl['ls']) / rate, zl['attack'], 0, ch))
        count += 1
    with open(os.path.join(a.out, 'manifest.tsv'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')
    print(f'{count} files written to {a.out}')


if __name__ == '__main__':
    main()
