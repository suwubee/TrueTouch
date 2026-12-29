#!/usr/bin/env python3
"""Import an SFZ instrument (the format of many open sample libraries) into a sample folder the engine can load:
audio files + manifest.tsv.

  python sfz_import.py piano.sfz out/piano --kind piano [--vel 64,110] [--max-seconds 8]
  python sfz_import.py cello.sfz out/cello --kind sustain [--vel 64] [--max-seconds 6]

--kind piano    two velocity layers become the MF and FF layers (key 'pf' in the engine's dirs, or your own key)
--kind sustain  one velocity layer, with loop points if the SFZ has them (bowed strings, winds, organ, choir…)
--vel           which velocities to pick regions at (default 64,110 for piano, 64 for sustain)
--max-seconds   trim WAV samples to this length with a 0.25 s fade (FLAC/OGG are copied unchanged unless --encode)
--encode        convert every sample to AAC .m4a with ffmpeg (needs ffmpeg on PATH; recommended for publishing:
                about one tenth of WAV)
--rr N          which round robin to take when the SFZ has seq_length (default 1)

Understood: <control> default_path note_offset octave_offset, <global> <master> <group> <region> inheritance, #define,
#include, // and /* */ comments, sample, pitch_keycenter, key, lokey, hikey, lovel, hivel, tune, transpose, offset,
end, loop_mode, loop_start/loopstart, loop_end/loopend, trigger (release regions are skipped), seq_position, volume.
Note names (c4 = 60, c#4, db4) work wherever a key is expected. Check the library's licence before publishing.
"""
import argparse
import os
import re
import shutil
import struct
import subprocess
import sys

from common import read_flac_info, read_wav_info, utf8_console

NOTE = {'c': 0, 'd': 2, 'e': 4, 'f': 5, 'g': 7, 'a': 9, 'b': 11}


def key_of(v, ctrl):
    v = v.strip().lower()
    m = re.fullmatch(r'([a-g])([#b]?)(-?\d+)', v)
    if m:
        k = NOTE[m.group(1)] + (1 if m.group(2) == '#' else -1 if m.group(2) == 'b' else 0) + 12 * (int(m.group(3)) + 1)
    else:
        k = int(float(v))
    return k + ctrl.get('note_offset', 0) + 12 * ctrl.get('octave_offset', 0)


def load_text(path, defines, depth=0):
    with open(path, encoding='utf-8', errors='replace') as f:
        txt = f.read()
    txt = re.sub(r'/\*.*?\*/', ' ', txt, flags=re.S)
    txt = re.sub(r'//[^\n]*', '', txt)
    out = []
    for line in txt.split('\n'):
        m = re.match(r'\s*#define\s+(\$\w+)\s+(\S+)', line)
        if m:
            defines[m.group(1)] = m.group(2)
            continue
        m = re.match(r'\s*#include\s+"([^"]+)"', line)
        if m and depth < 8:
            out.append(load_text(os.path.join(os.path.dirname(path), m.group(1).replace('\\', os.sep)), defines, depth + 1))
            continue
        for k in sorted(defines, key=len, reverse=True):
            line = line.replace(k, defines[k])
        out.append(line)
    return '\n'.join(out)


def parse_sfz(path):
    """Return (control, regions); each region is a dict of opcodes with headers already inherited."""
    text = load_text(path, {})
    ctrl, scope = {}, {'global': {}, 'master': {}, 'group': {}}
    regions, cur, where = [], None, None
    tokens = re.split(r'(<\w+>)', text)
    for tok in tokens:
        h = re.fullmatch(r'<(\w+)>', tok)
        if h:
            where = h.group(1)
            if where == 'region':
                cur = {**scope['global'], **scope['master'], **scope['group']}
                regions.append(cur)
            elif where in scope:
                scope[where] = {} if where != 'master' else {}
                if where == 'global':
                    scope['master'], scope['group'] = {}, {}
                if where == 'master':
                    scope['group'] = {}
            continue
        # opcodes: name=value, where a value (e.g. a sample path) may contain spaces up to the next opcode
        starts = [m for m in re.finditer(r'(?:(?<=\s)|^)([A-Za-z_][A-Za-z0-9_]*)=', tok)]
        for i, m in enumerate(starts):
            end = starts[i + 1].start() if i + 1 < len(starts) else len(tok)
            k, v = m.group(1), tok[m.end():end].strip()
            if where == 'control':
                ctrl[k] = int(v) if k in ('note_offset', 'octave_offset') else v
            elif where == 'region' and cur is not None:
                cur[k] = v
            elif where in scope:
                scope[where][k] = v
    return ctrl, regions


def ogg_info(path):
    with open(path, 'rb') as f:
        d = f.read()
    i = d.find(b'\x01vorbis')
    if i < 0:
        raise ValueError(f'{path}: not Ogg Vorbis')
    ch, rate = d[i + 11], struct.unpack_from('<I', d, i + 12)[0]
    j = d.rfind(b'OggS')
    gran = struct.unpack_from('<q', d, j + 6)[0]
    return ch, rate, 16, gran


def info(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == '.wav':
        ch, rate, bits, frames, _ = read_wav_info(path)
        return ch, rate, bits, frames
    if ext == '.flac':
        return read_flac_info(path)
    if ext == '.ogg':
        return ogg_info(path)
    raise ValueError(f'{path}: unsupported sample format {ext} (use WAV, FLAC or OGG, or --encode with ffmpeg)')


def write_trimmed_wav(src, dst, start, frames, fade):
    """Copy frames [start, start+frames) of a PCM WAV (16/24/32-bit) with a linear fade over the last `fade` frames."""
    ch, rate, bits, total, tag = read_wav_info(src)
    bps = bits // 8
    with open(src, 'rb') as f:
        d = f.read()
    p = 12
    while True:
        cid, ln = d[p:p + 4], struct.unpack_from('<I', d, p + 4)[0]
        if cid == b'fmt ':
            fmt = d[p + 8:p + 8 + ln]
        if cid == b'data':
            data = d[p + 8:p + 8 + ln]
            break
        p += 8 + ln + (ln & 1)
    frame = ch * bps
    seg = bytearray(data[start * frame:(start + frames) * frame])
    if fade and bits in (16, 24) and tag in (1, 0xFFFE):
        n = len(seg) // frame
        for i in range(max(0, n - fade), n):
            g = (n - i) / fade
            for c in range(ch):
                o = i * frame + c * bps
                v = int.from_bytes(seg[o:o + bps], 'little', signed=True)
                seg[o:o + bps] = int(v * g).to_bytes(bps, 'little', signed=True)
    with open(dst, 'wb') as w:
        w.write(b'RIFF' + struct.pack('<I', 4 + 8 + len(fmt) + 8 + len(seg)) + b'WAVE')
        w.write(b'fmt ' + struct.pack('<I', len(fmt)) + fmt)
        w.write(b'data' + struct.pack('<I', len(seg)) + bytes(seg))


def main():
    utf8_console()
    ap = argparse.ArgumentParser(description='Import an SFZ instrument for the TrueTouch engine.')
    ap.add_argument('sfz'); ap.add_argument('out')
    ap.add_argument('--kind', choices=['piano', 'sustain'], required=True)
    ap.add_argument('--vel', default=None)
    ap.add_argument('--max-seconds', type=float, default=None)
    ap.add_argument('--encode', action='store_true')
    ap.add_argument('--rr', type=int, default=1)
    ap.add_argument('--prefix', default=None)
    a = ap.parse_args()
    if os.path.exists(a.out):
        sys.exit(f'{a.out} already exists; choose a new folder')
    vels = [int(x) for x in (a.vel or ('64,110' if a.kind == 'piano' else '64')).split(',')]
    layers = ['MF', 'FF'][:len(vels)] if a.kind == 'piano' else [None]
    if a.encode and not shutil.which('ffmpeg'):
        sys.exit('--encode needs ffmpeg on PATH (Windows: winget install ffmpeg, or download from ffmpeg.org)')
    ctrl, regions = parse_sfz(a.sfz)
    base = os.path.join(os.path.dirname(os.path.abspath(a.sfz)), ctrl.get('default_path', '').replace('\\', os.sep))
    os.makedirs(a.out)
    picked = {}
    for layer, vel in zip(layers, vels):
        for r in regions:
            if 'sample' not in r or r.get('trigger', 'attack') != 'attack':
                continue
            if int(r.get('seq_length', 1)) > 1 and int(r.get('seq_position', 1)) != a.rr:
                continue
            if not (int(r.get('lovel', 1)) <= vel <= int(r.get('hivel', 127))):
                continue
            kc = key_of(r['pitch_keycenter'], ctrl) if 'pitch_keycenter' in r else key_of(r['key'], ctrl) if 'key' in r else 60
            if 'key' in r:
                lo = hi = key_of(r['key'], ctrl)
            else:
                lo, hi = key_of(r.get('lokey', '0'), ctrl), key_of(r.get('hikey', '127'), ctrl)
            root = kc - int(float(r.get('transpose', 0)))
            src = os.path.normpath(os.path.join(base, r['sample'].replace('\\', os.sep)))
            k = (layer, src, root)
            if k in picked:
                p = picked[k]; p['klo'], p['khi'] = min(p['klo'], lo), max(p['khi'], hi)
                continue
            picked[k] = dict(layer=layer, src=src, root=root, tune=int(float(r.get('tune', 0))), klo=lo, khi=hi,
                             offset=int(float(r.get('offset', 0))), end=int(float(r['end'])) if 'end' in r else None,
                             mode=r.get('loop_mode', ''), ls=r.get('loop_start', r.get('loopstart')), le=r.get('loop_end', r.get('loopend')),
                             atten=0.0 - float(r.get('volume', 0)))
    if not picked:
        sys.exit('no regions matched (check --vel and --rr)')
    rows, names = [], set()
    for z in sorted(picked.values(), key=lambda z: (z['layer'] or '', z['root'])):
        if not os.path.exists(z['src']):
            sys.exit(f"sample not found: {z['src']}")
        ch, rate, bits, frames = info(z['src'])
        ext = os.path.splitext(z['src'])[1].lower()
        stem = (a.prefix + '-' if a.prefix else '') + (z['layer'].lower() + '-' if z['layer'] else '') + str(z['root'])
        while stem in names:
            stem += 'b'
        names.add(stem)
        start = z['offset']
        stop = min(frames, z['end'] + 1) if z['end'] else frames
        n = stop - start
        if a.max_seconds and n > int(a.max_seconds * rate):
            n = int(a.max_seconds * rate)
        ls = int(float(z['ls'])) - start if z['ls'] is not None else None
        le = int(float(z['le'])) - start + 1 if z['le'] is not None else None
        looped = ls is not None and le is not None and le > ls and z['mode'] not in ('no_loop', 'one_shot')
        if looped and le > n:          # keep the whole loop when trimming
            n = min(stop - start, le + int(0.1 * rate))
        if a.encode:
            out = stem + '.m4a'
            cmd = ['ffmpeg', '-loglevel', 'error', '-y', '-i', z['src'], '-ss', f'{start / rate:.6f}', '-t', f'{n / rate:.6f}', '-c:a', 'aac', '-b:a', '112k' if a.kind == 'piano' else '96k', os.path.join(a.out, out)]
            subprocess.run(cmd, check=True)
            fcol = stem
        elif ext == '.wav':
            out = stem + '.wav'
            write_trimmed_wav(z['src'], os.path.join(a.out, out), start, n, 0 if looped else (int(0.25 * rate) if n < stop - start else 0))
            fcol = out
        else:
            if start or n < stop - start:
                print(f"note: {os.path.basename(z['src'])} is copied untrimmed (offset/trim need WAV or --encode)")
                n, start = frames, 0
                ls = int(float(z['ls'])) if z['ls'] is not None else None
                le = int(float(z['le'])) + 1 if z['le'] is not None else None
            out = stem + ext
            shutil.copyfile(z['src'], os.path.join(a.out, out))
            fcol = out
        if a.kind == 'piano':
            rows.append([fcol, z['layer'], z['root'], z['tune'], z['klo'], z['khi'], f'{n / rate:.3f}', rate, f"{z['atten']:.1f}"])
        else:
            rows.append([fcol, z['root'], z['tune'], z['klo'], z['khi'], f'{n / rate:.3f}', rate, f"{z['atten']:.1f}",
                         f'{ls / rate:.5f}' if looped else '0', f'{(le - ls) / rate:.5f}' if looped else '0', '0.000', '0.000', ch])
    hdr = 'file layer root tune klo khi seconds rate atten' if a.kind == 'piano' else 'file root tune klo khi seconds rate atten loopStart loopLen attack release ch'
    with open(os.path.join(a.out, 'manifest.tsv'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('\t'.join(hdr.split()) + '\n' + ''.join('\t'.join(str(x) for x in r) + '\n' for r in rows))
    print(f"{len(rows)} samples from {len(regions)} regions -> {a.out} ({'MF/FF' if a.kind == 'piano' else 'sustain'}; "
          f"{sum(1 for r in rows if a.kind == 'sustain' and r[8] != '0')} looped)")


if __name__ == '__main__':
    main()
