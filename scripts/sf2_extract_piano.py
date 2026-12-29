#!/usr/bin/env python3
"""Write stereo WAVs for the fast-attack MF and FF piano samples listed in a zones TSV (from sf2_zones.py), trimmed to
at most maxSec seconds with a 0.25 s fade, plus a manifest.tsv for the sampler (file layer root tune klo khi seconds rate).

The left/right pair and the layer are found from the sample names; the default pattern fits MuseScore General
("Piano MF A0(L)" / "Piano MF A0(R)"). For another SoundFont pass --pattern with one group for the layer name and a
literal (L) at the end, e.g. --pattern "^Grand (p|f) .*\\(L\\)$" --layers p=MF,f=FF.

usage:  python sf2_extract_piano.py file.sf2 zones.tsv outDir [maxSec=8] [minRoot=0] [maxRoot=127] [--pattern RE] [--layers a=MF,b=FF]
Then encode the WAVs (see references/timbres.md) and keep manifest.tsv next to them.
"""
import argparse
import array
import os
import re
import sys

from common import utf8_console, write_wav16
from sf2_zones import read_sf2


def read_zones(path):
    with open(path, encoding='utf-8') as t:
        hdr = t.readline().rstrip('\n').split('\t')
        rows = []
        for line in t:
            r = dict(zip(hdr, line.rstrip('\n').split('\t')))
            for k in ('klo', 'khi', 'vlo', 'vhi', 'root', 'tune', 'start', 'end', 'ls', 'le', 'rate'):
                r[k] = int(float(r[k]))
            for k in ('atten', 'attack'):
                r[k] = float(r[k])
            rows.append(r)
    return rows


def pcm16(d, off, start, n):
    a = array.array('h')
    a.frombytes(d[off + 2 * start:off + 2 * (start + n)])
    if sys.byteorder == 'big':
        a.byteswap()
    return a


def main():
    utf8_console()
    ap = argparse.ArgumentParser()
    ap.add_argument('sf2'); ap.add_argument('zones'); ap.add_argument('out')
    ap.add_argument('maxsec', nargs='?', type=float, default=8)
    ap.add_argument('lo', nargs='?', type=int, default=0)
    ap.add_argument('hi', nargs='?', type=int, default=127)
    ap.add_argument('--pattern', default=r'^Piano (MF|FF) .*\(L\)$')
    ap.add_argument('--layers', default='', help='rename layers, e.g. p=MF,f=FF')
    a = ap.parse_args()
    ren = dict(x.split('=') for x in a.layers.split(',') if x)
    d, ck = read_sf2(a.sf2)
    smpl = ck['smpl'][0]
    by_name, zone = {}, {}
    for r in read_zones(a.zones):
        if r['attack'] >= 1:
            continue
        by_name[r['sample']] = r
        zone.setdefault(r['sample'], []).append(r)
    os.makedirs(a.out, exist_ok=True)
    done = set()
    lines = ['\t'.join('file layer root tune klo khi seconds rate'.split())]
    for name in sorted(by_name):
        m = re.match(a.pattern, name)
        if not m:
            continue
        layer = ren.get(m.group(1), m.group(1))
        L, R = by_name[name], by_name.get(re.sub(r'\(L\)$', '(R)', name))
        if not R or L['root'] < a.lo or L['root'] > a.hi:
            continue
        key = f"{layer}-{L['root']}"
        if key in done:
            continue
        done.add(key)
        klo = min(z['klo'] for z in zone[name]); khi = max(z['khi'] for z in zone[name])
        rate = L['rate']
        n = min(L['end'] - L['start'], R['end'] - R['start'])
        cap = int(a.maxsec * rate)
        trim = n > cap
        if trim:
            n = cap
        l, r = pcm16(d, smpl, L['start'], n), pcm16(d, smpl, R['start'], n)
        if trim:
            f = int(0.25 * rate)
            for i in range(f):
                g = (f - i) / f
                l[n - f + i] = int(l[n - f + i] * g); r[n - f + i] = int(r[n - f + i] * g)
        st = array.array('h', bytes(4 * n))
        st[0::2], st[1::2] = l, r
        if sys.byteorder == 'big':
            st.byteswap()
        fn = key.lower()
        write_wav16(os.path.join(a.out, fn + '.wav'), rate, 2, st.tobytes())
        lines.append('\t'.join([fn, layer, str(L['root']), str(L['tune']), str(klo), str(khi), '%.3f' % (n / rate), str(rate)]))
    with open(os.path.join(a.out, 'manifest.tsv'), 'w', encoding='utf-8', newline='\n') as m:
        m.write('\n'.join(lines) + '\n')
    print(f'{len(done)} samples written')


if __name__ == '__main__':
    main()
