#!/usr/bin/env python3
"""Convert a transcription table into a window.REFS entry for analyze.js. Columns (tab-separated, quarter notes):
  bar  staff(RH|LH)  onset  dur  midiPitch        (lines starting with # are ignored; pitch R = rest)
The right hand is split into its top line (the melody) and its inner notes.

usage:  python tsv2refs.py file.tsv id "name" bpm "keysig sf mi" [pickupBeats] >> refs/id.data.js
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from common import utf8_console, write_reference  # noqa: E402


def main():
    utf8_console()
    if len(sys.argv) < 6:
        sys.exit(__doc__)
    path, rid, name, bpm, keysig = sys.argv[1:6]
    pickup = float(sys.argv[6]) if len(sys.argv) > 6 else 0
    div = 480
    rh, lh = {}, []
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.rstrip('\r\n')
            if not line.strip() or line.lstrip().startswith('#'):
                continue
            c = line.split('\t')
            if len(c) < 5 or c[4] == 'R' or not c[4].isdigit():
                continue
            bar, staff, on, dur, p = int(c[0]), c[1], float(c[2]), float(c[3]), int(c[4])
            # bar 0 is a pickup: its onsets count from the start of the pickup, which sits at the end of a full bar
            beat = (4 - pickup) + on if bar == 0 else bar * 4 + on
            if not pickup:
                beat -= 4        # scores that start at bar 1 begin at beat 0
            tick, ln = int(beat * div + 0.5), int(dur * div + 0.5)
            if staff == 'RH':
                rh.setdefault(tick, []).append([tick, ln, p, 80])
            else:
                lh.append([tick, ln, p, 80])
    top, inner = [], []
    for t in sorted(rh):
        n = sorted(rh[t], key=lambda x: -x[2])
        top.append(n[0]); inner.extend(n[1:])
    lh.sort(key=lambda x: x[0])
    tempo = int(60e6 / float(bpm) + 0.5)
    if not top:
        sys.exit('expected right-hand notes for the top line')
    tracks = [dict(name='rh-top', notes=top), dict(name='rh-inner', notes=inner),
              dict(name='lh', notes=lh)]
    write_reference(rid, name, div, tempo, '4/4', keysig, tracks)


if __name__ == '__main__':
    main()
