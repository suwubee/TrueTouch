#!/usr/bin/env python3
"""Read a SoundFont 2 file, resolve one preset (default bank 0 program 0, the GM Acoustic Grand Piano) into its
sample zones, print them as a table, and optionally write a zones TSV (for sf2_extract_piano.py / sf2_extract_loop.py)
and dump the used samples as 16-bit mono WAV files.

usage:  python sf2_zones.py file.sf2 [bank] [program] [--zones zones.tsv] [--wav-dir DIR] [--list]
        --list prints every preset (bank, program, name) instead.
"""
import argparse
import os
import re
import struct
import sys

from common import pnum, utf8_console, write_wav16


def read_sf2(path):
    with open(path, 'rb') as f:
        d = f.read()
    if d[:4] != b'RIFF' or d[8:12] != b'sfbk':
        raise ValueError('not a SoundFont')
    ck, p = {}, 12
    while p < len(d):
        cid, ln = d[p:p + 4], struct.unpack_from('<I', d, p + 4)[0]
        if cid == b'LIST':
            q, e = p + 12, p + 8 + ln
            while q < e:
                sid, sl = d[q:q + 4].rstrip(b' '), struct.unpack_from('<I', d, q + 4)[0]
                ck[sid.decode('latin-1')] = (q + 8, sl)
                q += 8 + sl + (sl & 1)
        p += 8 + ln + (ln & 1)
    return d, ck


def records(d, ck, cid, size):
    o, l = ck[cid]
    return [d[o + i * size:o + (i + 1) * size] for i in range(l // size)]


def zname(b):
    return b.split(b'\0')[0].decode('latin-1')


def parse(d, ck):
    phdr = [dict(name=zname(r[:20]), preset=struct.unpack_from('<H', r, 20)[0], bank=struct.unpack_from('<H', r, 22)[0], bag=struct.unpack_from('<H', r, 24)[0]) for r in records(d, ck, 'phdr', 38)]
    pbag = [struct.unpack('<HH', r) for r in records(d, ck, 'pbag', 4)]
    pgen = [(struct.unpack_from('<H', r)[0], r[2:4]) for r in records(d, ck, 'pgen', 4)]
    inst = [dict(name=zname(r[:20]), bag=struct.unpack_from('<H', r, 20)[0]) for r in records(d, ck, 'inst', 22)]
    ibag = [struct.unpack('<HH', r) for r in records(d, ck, 'ibag', 4)]
    igen = [(struct.unpack_from('<H', r)[0], r[2:4]) for r in records(d, ck, 'igen', 4)]
    shdr = []
    for r in records(d, ck, 'shdr', 46):
        s, e, ls, le, sr, op, pc, link, typ = struct.unpack_from('<IIIIIBbHH', r, 20)
        shdr.append(dict(name=zname(r[:20]), start=s, end=e, ls=ls, le=le, rate=sr, pitch=op, corr=pc, link=link, type=typ))
    return phdr, pbag, pgen, inst, ibag, igen, shdr


def zones_of(d, ck, bank, prog):
    phdr, pbag, pgen, inst, ibag, igen, shdr = parse(d, ck)

    def gens(bags, gs, i):
        return {op: raw for op, raw in gs[bags[i][0]:bags[i + 1][0]]}
    s16 = lambda raw: struct.unpack('<h', raw)[0]
    rng = lambda raw: (raw[0], raw[1])
    ph = next((i for i in range(len(phdr) - 1) if phdr[i]['bank'] == bank and phdr[i]['preset'] == prog), None)
    if ph is None:
        raise ValueError(f'preset {bank}:{prog} not found')
    zones, pglob = [], {}
    for b in range(phdr[ph]['bag'], phdr[ph + 1]['bag']):
        pg = gens(pbag, pgen, b)
        if 41 not in pg:
            pglob = pg
            continue
        pz = {**pglob, **pg}
        ii = struct.unpack('<H', pz[41])[0]
        pk = rng(pz[43]) if 43 in pz else (0, 127)
        pv = rng(pz[44]) if 44 in pz else (0, 127)
        iglob = {}
        for ib in range(inst[ii]['bag'], inst[ii + 1]['bag']):
            ig = gens(ibag, igen, ib)
            if 53 not in ig:
                iglob = ig
                continue
            z = {**iglob, **ig}
            k = rng(z[43]) if 43 in z else (0, 127)
            v = rng(z[44]) if 44 in z else (0, 127)
            klo, khi = max(k[0], pk[0]), min(k[1], pk[1])
            vlo, vhi = max(v[0], pv[0]), min(v[1], pv[1])
            if klo > khi or vlo > vhi:
                continue
            sh = shdr[struct.unpack('<H', z[53])[0]]

            def add(op, default):
                a = s16(z[op]) if op in z else default
                if op in pz:
                    a += s16(pz[op])
                return a

            def tc(op, default):
                t = add(op, default)
                return 0 if t <= -32768 else 2 ** (t / 1200)
            zones.append(dict(
                inst=inst[ii]['name'], sample=sh['name'], klo=klo, khi=khi, vlo=vlo, vhi=vhi,
                start=sh['start'] + add(0, 0) + 32768 * add(4, 0), end=sh['end'] + add(1, 0) + 32768 * add(12, 0),
                ls=sh['ls'] + add(2, 0) + 32768 * add(45, 0), le=sh['le'] + add(3, 0) + 32768 * add(50, 0),
                rate=sh['rate'], root=s16(z[58]) if 58 in z and s16(z[58]) >= 0 else sh['pitch'],
                tune=add(51, 0) * 100 + add(52, 0) + sh['corr'], atten=add(48, 0) / 10, pan=add(17, 0) / 10,
                loop=add(54, 0) & 3, type=sh['type'],
                attack=tc(34, -12000), hold=tc(35, -12000), decay=tc(36, -12000), sustain=add(37, 0) / 10, release=tc(38, -12000),
            ))
    return phdr[ph]['name'], zones


def main():
    utf8_console()
    ap = argparse.ArgumentParser(description='List the sample zones of one SoundFont preset.')
    ap.add_argument('sf2')
    ap.add_argument('bank', nargs='?', type=int, default=0)
    ap.add_argument('program', nargs='?', type=int, default=0)
    ap.add_argument('--zones', default=os.environ.get('ZONES_TSV'), help='write a zones TSV for the extraction step')
    ap.add_argument('--wav-dir', help='also dump every used sample as a 16-bit mono WAV')
    ap.add_argument('--list', action='store_true', help='list all presets and exit')
    a = ap.parse_args()
    d, ck = read_sf2(a.sf2)
    if a.list:
        for ph in parse(d, ck)[0][:-1]:
            print(f"{ph['bank']:3d} {ph['preset']:3d}  {ph['name']}")
        return
    name, zones = zones_of(d, ck, a.bank, a.program)
    print(f'preset: {name}', file=sys.stderr)
    print('%-20s %7s %7s %5s %6s %8s %8s %6s %5s %4s %5s %6s %6s %7s %6s' % tuple('sample keys vel root tune len_s loop_s atten pan typ loop atk decay sust rel'.split()))
    seen = set()
    smpl = ck['smpl'][0]
    for z in sorted(zones, key=lambda z: (z['klo'], z['vlo'])):
        print('%-20s %3d-%-3d %3d-%-3d %5d %6d %8.2f %8.2f %6.1f %5.1f %4d %5d %6.3f %6.2f %7.1f %6.2f' % (
            z['sample'], z['klo'], z['khi'], z['vlo'], z['vhi'], z['root'], z['tune'], (z['end'] - z['start']) / z['rate'], (z['le'] - z['ls']) / z['rate'],
            z['atten'], z['pan'], z['type'], z['loop'], z['attack'], z['decay'], z['sustain'], z['release']))
        if a.wav_dir and z['sample'] not in seen:
            seen.add(z['sample'])
            pcm = d[smpl + 2 * z['start']:smpl + 2 * z['end']]
            fn = re.sub(r'[^A-Za-z0-9_.-]+', '_', z['sample'])
            write_wav16(os.path.join(a.wav_dir, fn + '.wav'), z['rate'], 1, pcm)
    print(f"zones: {len(zones)}, distinct samples: {len({z['sample'] for z in zones})}", file=sys.stderr)
    if a.zones:
        cols = 'sample klo khi vlo vhi root tune start end ls le rate atten pan type attack'.split()
        with open(a.zones, 'w', encoding='utf-8', newline='\n') as t:
            t.write('\t'.join(cols) + '\n')
            for z in zones:
                t.write('\t'.join(pnum(z[c]) for c in cols) + '\n')


if __name__ == '__main__':
    main()
