"""Rhythm profiles and pairwise comparisons. Times are in quarter notes."""
import collections
import math

def bar_rhythms(t):
    by = collections.defaultdict(list)
    for n in t['notes']: by[n['bar']].append((round(n['pos'], 3), round(n['dur'], 3)))
    return [(t['meter'], tuple(by[k])) for k in range(t['n_bars']) if by[k]]

def onsets_only(t):
    return [(m, tuple(x for x, _ in r)) for m, r in bar_rhythms(t)]

def gaps_sec(t):
    q = 60 / t['bpm']
    return [(b['on'] - a['on']) * q for a, b in zip(t['notes'], t['notes'][1:])]

def hist(g):
    # a third of an octave per bin: 0.19 s and 0.25 s are different to the ear, 0.25 s and 0.26 s are not
    c = collections.Counter(round(3 * math.log2(x)) for x in g)
    n = sum(c.values())
    return {k: v / n for k, v in c.items()}

def tv(a, b):
    return 0.5 * sum(abs(a.get(k, 0) - b.get(k, 0)) for k in set(a) | set(b))

def one(t):
    n = len(t['notes'])
    secs = t['lengthQ'] * 60 / t['bpm']
    d = collections.Counter(round(x['dur'], 3) for x in t['notes'])
    sounding = sum(x['dur'] for x in t['notes'])
    br = bar_rhythms(t)
    c = collections.Counter(br)
    if not n: return dict(n=0, rest=1.0)
    return dict(n=n, nps=n / secs, q=d[1.0] / n, e=d[0.5] / n, s=d[0.25] / n, de=d[0.75] / n, dq=d[1.5] / n, long=sum(v for k, v in d.items() if k >= 2) / n,
                rest=1 - sounding / (t['lengthQ']), kinds=len(c), top=c.most_common(1)[0][1] / len(br), rep=sum(1 for a, b in zip(t['notes'], t['notes'][1:]) if a['m'] == b['m']) / max(1, n - 1),
                rng=max(x['m'] for x in t['notes']) - min(x['m'] for x in t['notes']))

def jac(a, b):
    return len(a & b) / max(1, len(a | b))
