#!/usr/bin/env python3
"""Minimal Standard MIDI File reader. Prints one TSV line per event:
  H  format ntracks division
  T  track name
  M  track tick kind value        (tempo usPerQuarter | timesig n/d | keysig sf mi | program ch prog)
  N  track tick durTicks pitch velocity channel

usage:  python midi2tsv.py file.mid > file.tsv
Also importable: midi_events(path) yields the same rows as tuples.
"""
import struct
import sys

from common import utf8_console


def midi_events(path):
    with open(path, 'rb') as f:
        d = f.read()
    p = 0

    def rd(n):
        nonlocal p
        s = d[p:p + n]
        p += n
        return s

    def vlq():
        nonlocal p
        v = 0
        while True:
            b = d[p]
            p += 1
            v = (v << 7) | (b & 0x7F)
            if not b & 0x80:
                return v

    if rd(4) != b'MThd':
        raise ValueError('not a MIDI file')
    hl = struct.unpack('>I', rd(4))[0]
    fmt, nt, div = struct.unpack('>HHH', rd(6))
    p += hl - 6
    yield ('H', fmt, nt, div)
    for t in range(nt):
        while d[p:p + 4] != b'MTrk':
            if p >= len(d):
                raise ValueError('bad chunk')
            p += 8 + struct.unpack('>I', d[p + 4:p + 8])[0]
        p += 4
        ln = struct.unpack('>I', rd(4))[0]
        end = p + ln
        tick, run, on = 0, 0, {}
        while p < end:
            tick += vlq()
            st = d[p]
            if st & 0x80:
                p += 1
            else:
                st = run
            if st == 0xFF:
                typ = rd(1)[0]
                data = rd(vlq())
                if typ == 0x03:
                    yield ('T', t, data.decode('utf-8', errors='replace'))
                elif typ == 0x51:
                    yield ('M', t, tick, 'tempo', (data[0] << 16) | (data[1] << 8) | data[2])
                elif typ == 0x58:
                    yield ('M', t, tick, 'timesig', f'{data[0]}/{2 ** data[1]}')
                elif typ == 0x59:
                    sf, mi = struct.unpack('bB', data[:2])
                    yield ('M', t, tick, 'keysig', f'{sf} {mi}')
                elif typ == 0x2F:
                    break
                continue
            if st in (0xF0, 0xF7):
                p += vlq()
                continue
            run = st
            hi, ch = st & 0xF0, st & 0x0F
            if hi in (0xC0, 0xD0):
                a = rd(1)[0]
                if hi == 0xC0:
                    yield ('M', t, tick, 'program', f'{ch} {a}')
                continue
            a, b = rd(2)
            if hi == 0x90 and b > 0:
                on.setdefault(f'{ch}:{a}', []).append((tick, b))
            elif hi == 0x80 or (hi == 0x90 and b == 0):
                q = on.get(f'{ch}:{a}')
                if not q:
                    continue
                s, v = q.pop(0)
                yield ('N', t, s, tick - s, a, v, ch)
        p = end


def main():
    utf8_console()
    if len(sys.argv) < 2:
        sys.exit('usage: midi2tsv.py file.mid')
    for row in midi_events(sys.argv[1]):
        print('\t'.join(str(x) for x in row))


if __name__ == '__main__':
    main()
