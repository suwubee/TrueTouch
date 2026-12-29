#!/usr/bin/env python3
"""Measure how the voices of a multi-track MIDI score relate to each other, on a sixteenth-note grid:
vertical intervals (mod 12) on strong and weak beats, kinds of motion between voices, rhythmic independence, melodic
intervals by role, spacing between neighbouring voices, and how many voices are active. Writes JSON; the counterpoint
solver in the orchestra engine uses these as its cost tables (cost = -log probability).

usage:  python measure_polyphony.py out.json file1.mid [file2.mid ...]
Tracks are taken in score order (top voice first). Tracks with fewer than 50 notes are left out.
"""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from midi2tsv import midi_events  # noqa: E402


def norm(d):
    s = sum(d.values()) or 1
    return {k: round(v / s, 4) for k, v in sorted(d.items(), key=lambda kv: int(kv[0]) if str(kv[0]).lstrip('-').isdigit() else 0)}


def inc(d, k, by=1):
    d[k] = d.get(k, 0) + by


def main():
    out, files = sys.argv[1], sys.argv[2:]
    vert_strong, vert_weak, motion, step_role = {}, {}, {}, {'top': {}, 'inner': {}, 'bass': {}}
    co, tot, active = {}, {}, []
    spacing = {}
    for path in files:
        ev = list(midi_events(path))
        div = next(e for e in ev if e[0] == 'H')[3]
        beat4 = div                                      # quarter
        ts = next((e for e in ev if e[0] == 'M' and e[3] == 'timesig'), None)
        num = int(str(ts[4]).split('/')[0]) if ts else 4
        den = int(str(ts[4]).split('/')[1]) if ts else 4
        bar = num * div * 4 // den
        tracks = {}
        for e in ev:
            if e[0] == 'N':
                tracks.setdefault(e[1], []).append((e[2], e[3], e[4]))
        keys = [k for k in sorted(tracks) if len(tracks[k]) >= 50]
        grid = div // 4
        length = max(t + d for k in keys for t, d, m in tracks[k])
        lanes = []
        for k in keys:
            lane = {}
            for t, d, m in tracks[k]:
                for g in range(round(t / grid), max(round(t / grid) + 1, round((t + d) / grid))):
                    if g not in lane or m > lane[g][0]:
                        lane[g] = (m, g == round(t / grid))
            lanes.append(lane)
        n = length // grid
        for g in range(n):
            names = [i for i, l in enumerate(lanes) if g in l]
            onsets = [i for i in names if lanes[i][g][1]]
            active.append(len(names))
            strong = (g * grid) % beat4 == 0
            for a in range(len(names)):
                for b in range(a + 1, len(names)):
                    i, j = names[a], names[b]
                    if i in onsets or j in onsets:
                        iv = abs(lanes[i][g][0] - lanes[j][g][0]) % 12
                        inc(vert_strong if strong else vert_weak, str(iv))
            # adjacent sounding voices: spacing against the height of the lower one
            pitches = sorted(lanes[i][g][0] for i in names)
            for p, q in zip(pitches, pitches[1:]):
                band = str((p // 12) * 12)
                spacing.setdefault(band, []).append(q - p)
            for i in range(len(lanes)):
                for j in range(len(lanes)):
                    if i != j and i in onsets:
                        inc(tot, f'{i}')
                        if j in onsets:
                            inc(co, f'{i}')
        # motion and melodic intervals: consecutive onsets per voice
        seqs = []
        for lane in lanes:
            seqs.append([(g, lane[g][0]) for g in sorted(lane) if lane[g][1]])
        for vi, s in enumerate(seqs):
            role = 'top' if vi <= 2 else 'bass' if vi == len(seqs) - 1 else 'inner'
            for (g0, a), (g1, b) in zip(s, s[1:]):
                if g1 - g0 <= 16:
                    inc(step_role[role], str(abs(b - a)))
        for a in range(len(lanes)):
            for b in range(a + 1, len(lanes)):
                common = sorted(g for g in lanes[a] if g in lanes[b] and lanes[a][g][1] and lanes[b][g][1])
                for g0, g1 in zip(common, common[1:]):
                    if g1 - g0 > 8:
                        continue
                    da = lanes[a][g1][0] - lanes[a][g0][0]
                    db = lanes[b][g1][0] - lanes[b][g0][0]
                    if da == 0 and db == 0:
                        inc(motion, 'static')
                    elif da == 0 or db == 0:
                        inc(motion, 'oblique')
                    elif (da > 0) != (db > 0):
                        inc(motion, 'contrary')
                    elif da == db:
                        inc(motion, 'parallel')
                    else:
                        inc(motion, 'similar')
    sp = {k: {'median': sorted(v)[len(v) // 2], 'p10': sorted(v)[len(v) // 10]} for k, v in sorted(spacing.items(), key=lambda kv: int(kv[0]))}
    res = {
        'about': 'Voice relations measured from: ' + ', '.join(os.path.basename(f) for f in files),
        'verticalStrong': norm(vert_strong), 'verticalWeak': norm(vert_weak), 'motion': norm(motion),
        'melodic': {r: norm(d) for r, d in step_role.items()},
        'coincidence': round(sum(co.values()) / max(1, sum(tot.values())), 3),
        'activeMean': round(sum(active) / max(1, len(active)), 2),
        'spacingByRegister': sp,
    }
    with open(out, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    print(json.dumps(res, ensure_ascii=False))


if __name__ == '__main__':
    main()
