#!/usr/bin/env python3
"""Turn a Standard MIDI File into a window.REFS entry for analyze.js.
Track order matters to the analyser: the first track with notes is read as the melody, the last as the bass, the rest
as accompaniment. Pick and order them with trackList (comma-separated MIDI track numbers, e.g. "1,3,2").

usage:  python midi2refs.py file.mid id "name" [trackList] > refs/id.data.js
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from common import utf8_console, write_reference  # noqa: E402
from midi2tsv import midi_events  # noqa: E402


def main():
    utf8_console()
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    path, rid, name = sys.argv[1:4]
    order = [int(x) for x in sys.argv[4].split(',')] if len(sys.argv) > 4 else None
    div, tempo, ts, ks = 480, 500000, '4/4', '0 0'
    notes, tname = {}, {}
    for r in midi_events(path):
        if r[0] == 'H':
            div = r[3]
        elif r[0] == 'T':
            tname.setdefault(r[1], r[2])
        elif r[0] == 'M':
            if r[3] == 'tempo' and tempo == 500000:
                tempo = r[4]
            elif r[3] == 'timesig':
                ts = r[4]
            elif r[3] == 'keysig':
                ks = r[4]
        elif r[0] == 'N':
            notes.setdefault(r[1], []).append([r[2], r[3], r[4], r[5]])
    tracks = order or sorted(notes)
    out = []
    for t in tracks:
        if t not in notes:
            continue
        ns = sorted(notes[t], key=lambda x: (x[0], -x[2]))
        out.append(dict(name=tname.get(t, f'track{t}'), notes=ns))
    if not out:
        sys.exit('no notes in the chosen tracks')
    write_reference(rid, name, div, tempo, ts, ks, out)


if __name__ == '__main__':
    main()
