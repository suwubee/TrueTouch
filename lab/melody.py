"""Top-down melody generator. All candidates are synthesized from style parameters."""
import collections
import json
import random
import statistics as st

from .laws import features, chord_tones, notes_of, bar_quarters, metric_weight
from .styles import GROUPS

SC = {'major': [0, 2, 4, 5, 7, 9, 11], 'minor': [0, 2, 3, 5, 7, 8, 10], 'harm': [0, 2, 3, 5, 7, 8, 11], 'mixo': [0, 2, 4, 5, 7, 9, 10], 'gong': [0, 2, 4, 7, 9]}
PICK = {'G01': [[.5], [.5, .5]], 'G03': [[1]], 'G04': [[1]], 'G05': [[1]], 'G06': [[1], [.5]], 'G07': [[1]], 'G08': [[1], [.5, .5]], 'G11': [[1]], 'G12': [[1]], 'G13': [[.5]], 'G14': [[.5]], 'G17': [[1]], 'G18': [[1]], 'G23': [[1]], 'G26': [[.5]]}


def sign(x):
    return (x > 0) - (x < 0)

def semi(step, scale):
    n = len(scale)
    o, r = divmod(step, n)
    return o * 12 + scale[r]

def motif(n, g, rng):
    """the contour of the idea, in scale steps from its first note. A leap comes back by step; a run keeps going"""
    head = rng.choice(g['head'])
    c = [0, head] if n > 1 else [0]
    while len(c) < n:
        p = c[-1] - c[-2]
        r = rng.random()
        if abs(p) >= 3: d = -sign(p) * rng.choice([1, 1, 1, 2])
        elif p == 0: d = rng.choice([1, -1, 1, -1, 2, -2] + ([0, 0] if g.get('repeats') else []))
        elif g.get('repeats') and r < g['repeats']: d = 0
        elif r < .5: d = sign(p)
        elif r < .5 + g['leap']: d = rng.choice([-1, 1]) * rng.choice([2, 2, 3, 4])
        else: d = -sign(p)
        c.append(c[-1] + d)
    return c

def line_to(a, b, n, rng, wiggle=.25):
    """n notes from a to b, mostly by step; the last note is exactly b"""
    out = [a]
    for i in range(1, n):
        left = n - i
        gap = b - out[-1]
        if left == 1: out.append(b); continue
        ideal = gap / left
        d = round(ideal + rng.choice([-1, 0, 0, 1]) * wiggle * 2)
        if d == 0 and rng.random() < .7: d = sign(gap) or rng.choice([-1, 1])
        d = max(-3, min(3, d))
        out.append(out[-1] + d)
    return out

def enrich(cell, rng):
    """Break a quarter into two eighths, or dot a pair"""
    out = [list(b) for b in cell]
    for _ in range(rng.choice([0, 1, 1, 2])):
        b = rng.choice(out)
        idx = [i for i, d in enumerate(b) if d == 1.0]
        if not idx: continue
        i = rng.choice(idx)
        if i + 1 < len(b) and b[i + 1] == 1.0 and rng.random() < .5: b[i:i + 2] = [1.5, .5]
        else: b[i:i + 1] = [.5, .5]
    return out

def bar_durs(cell):
    return [d for bar in cell for d in bar]

def compose(g, rng, pickup=False):
    """one candidate as a theme dict; the sections below are the classical theme types"""
    mode = 'minor' if g['mode'] in ('minor', 'harm') else 'major'
    scale = SC[g.get('scale') or g['mode']]
    N = len(scale)
    q = bar_quarters(g['meter'])
    plan = list(rng.choice(g['plans']))
    form = rng.choice(g['forms'])
    basic, frag, con, cad = enrich(rng.choice(g['basic']), rng), enrich([rng.choice(g['frag'])], rng)[0], enrich(rng.choice(g['contrast']), rng), rng.choice(g['cad'])
    m = motif(len(bar_durs(basic)), g, rng)
    if max(m) - min(m) > N + 1: return None
    fr = motif(len(frag), g, rng)
    s0 = rng.choice(g['start'])
    if N == 5: s0 = {0: 0, 1: 1, 2: 2, 3: 2, 4: 3, 7: 5}.get(s0, s0)
    if s0 >= N + 1: s0 -= N
    top = s0 + rng.randint(3, N + 3)   # where the line is heading
    def fit_of(tr, first_bar):
        """how many strong notes of the idea land on chord tones if it starts tr steps from s0 at this bar"""
        hit = 0
        i = 0
        for k, b in enumerate(basic):
            pos = 0.0
            for d in b:
                bar = first_bar + k
                if bar < len(plan):
                    parts = plan[bar].split('|')
                    c = chord_tones(parts[min(len(parts) - 1, int(pos / q * len(parts)))], mode)
                    if metric_weight(pos, g['meter']) >= 2 and c and semi(s0 + tr + m[i], scale) % 12 in c: hit += 1
                i += 1; pos += d
        return hit
    opts = [x for x in (-4, -3, -2, -1, 1, 2, 3, 4)]
    rng.shuffle(opts)
    resp = max(opts, key=lambda x: fit_of(x, 2))
    tonic_end = rng.choice([0, N]) if s0 >= 2 else 0
    units = []  # (list of bars of durations, list of steps)
    def add_unit(cell, steps):
        units.append((cell, steps))
    def fragments(start, up):
        for k in range(2):
            add_unit([frag], [start + up * k + x for x in fr])
    def closing(kind, frm):
        if kind == 'HC':
            to = rng.choice([1, 4, -1]) if N == 7 else rng.choice([1, 3])
        else:
            to = tonic_end
        add_unit(cad, line_to(frm, to, len(bar_durs(cad)), rng))
    def contrast(frm):
        to = rng.choice([1, 4]) if N == 7 else rng.choice([1, 3])
        add_unit(con, line_to(frm, to, len(bar_durs(con)), rng, .35))
    def section(kind, close, lift=0):
        if kind == 'sentence' or kind == 'aaba8':
            add_unit(basic, [s0 + x for x in m])
            add_unit(basic, [s0 + resp + x for x in m])
            up = rng.choice([1, 1, 1, 2]) if rng.random() < .8 else -1
            st_ = s0 + resp + max(0, m[-1]) + lift
            st_ = max(s0, min(st_, top - 2))
            fragments(st_, up)
            closing(close, min(top + lift, st_ + 2 * up + 1))
        elif kind == 'period':
            add_unit(basic, [s0 + x for x in m])
            contrast(s0 + m[-1] + rng.choice([0, 1, 2]))
            add_unit(basic, [s0 + x + (1 if lift else 0) for x in m])
            closing(close, top + lift)
        elif kind == 'sequence':
            step = rng.choice([1, -1, -1, 2])
            add_unit(basic, [s0 + x for x in m])
            add_unit(basic, [s0 + step + x for x in m])
            add_unit(basic, [s0 + 2 * step + x for x in m])
            closing(close, top + lift)
        elif kind == 'fugue':
            add_unit(basic, [s0 + x for x in m])
            add_unit(basic, [s0 + (4 if N == 7 else 3) + x for x in m])
            fragments(s0 + m[-1] + 1, 1)
            closing(close, top + lift)
        elif kind == 'climb':
            for k in range(3):
                add_unit(basic, [s0 + k + x for x in m])
            closing(close, top + lift)
    if form == 'aaba' and g['bars'] == 16:
        add_unit(basic, [s0 + x for x in m]); contrast(s0 + m[-1])
        add_unit(basic, [s0 + x for x in m]); contrast(s0 + m[-1] + 1)
        hi = max(s0 + 2, top - 3)
        fragments(hi, 1); add_unit(con, line_to(hi + 3, 1, len(bar_durs(con)), rng, .3))
        add_unit(basic, [s0 + x for x in m]); closing('PAC', top)
    elif g['bars'] == 16:
        section(form, 'HC')
        section(form, 'PAC', lift=1)
    else:
        if form == 'period':
            add_unit(basic, [s0 + x for x in m]); contrast(s0 + m[-1] + rng.choice([0, 1]))
            add_unit(basic, [s0 + x for x in m]); closing('PAC', top)
        else:
            section(form, 'PAC')
    # lay out onto the bars and fit to the harmony
    bars, flat, bar_i = [], [], 0
    for cell, steps in units:
        i = 0
        for b in cell:
            row = []
            pos = 0.0
            for d in b:
                flat.append(dict(bar=bar_i, pos=pos, dur=d, step=steps[i]))
                row.append(d); i += 1; pos += d
            bars.append(row); bar_i += 1
    if bar_i != g['bars']: return None
    harm = plan
    def chord_at(bar, pos):
        parts = harm[bar].split('|')
        return chord_tones(parts[min(len(parts) - 1, int(pos / q * len(parts)))], mode)
    durs = [n['dur'] for n in flat]
    med = st.median(durs)
    out = []
    prev = None
    scale_pcs = set(scale)
    sigh = g.get('sigh', 0)
    force = None
    for i, n in enumerate(flat):
        c = chord_at(n['bar'], n['pos'])
        w = metric_weight(n['pos'], g['meter'])
        x = semi(n['step'], scale)
        strong = w == 3 or (w == 2 and n['dur'] >= 1) or n['dur'] >= max(1.5, 1.6 * med)
        opts = [p for p in c if p in scale_pcs] if N == 5 else c
        if not opts: opts = c
        if force is not None:
            x = force; force = None
        elif strong:
            cand = sorted(range(x - 6, x + 7), key=lambda y: (abs(y - x), 0 if (prev is None or sign(y - prev) == sign(x - prev)) else 1))
            near = next(y for y in cand if y % 12 in opts)
            if w == 3 and n['dur'] >= 1 and i + 1 < len(flat) and flat[i + 1]['bar'] == n['bar'] and sigh and rng.random() < sigh and N == 7:
                # appoggiatura: a step above the chord tone, on the beat, falling onto it
                k = next((s for s in range(n['step'] - 8, n['step'] + 9) if semi(s, scale) == near), None)
                if k is not None and semi(k + 1, scale) % 12 not in c:
                    x = semi(k + 1, scale); force = near
                else: x = near
            else: x = near
        elif N == 7:
            pc = x % 12
            if pc not in c:
                for t in c:
                    if t not in scale_pcs and (abs(t - pc) == 1 or abs(t - pc) == 11):
                        x += ((t - pc + 6) % 12) - 6
                        break
        if mode == 'minor' or (g.get('scale') == 'mixo'):
            if x % 12 == 10 and 11 in c: x += 1
        out.append(x); prev = x
    if mode == 'minor' and not g.get('aug2'):
        for i in range(len(out) - 1):
            if out[i] % 12 == 8 and out[i + 1] - out[i] == 3: out[i] += 1
    # End on the tonic. The ranker prefers a stepwise approach.
    if out[-1] % 12 != 0: return None
    th = dict(id='cand', title=g['name'], mode=mode, tonic=g['root'] % 12, meter=g['meter'], bpm=g['bpm'], harmony=list(harm), phrases=[2] * (g['bars'] // 2), form=form)
    th['bars'] = []
    i = 0
    for row in bars:
        th['bars'].append([[d, out[i + k]] for k, d in enumerate(row)])
        i += len(row)
    pk = PICK.get(g['id'])
    if pickup and pk and rng.random() < .55:
        p = rng.choice(pk)
        first = th['bars'][0][0][1]
        cand = [first - 5, first - 1, first - 2, first - 7]
        low = rng.choice(cand)
        if len(p) == 1:
            row = [[p[0], low]]
        else:
            row = [[p[0], first - 3 if (first - 3) % 12 in scale_pcs else first - 4], [p[1], first - 1 if (first - 1) % 12 in scale_pcs else first - 2]]
        row = [[d, (x if x % 12 in scale_pcs else x - 1)] for d, x in row]
        th['bars'].insert(0, row)
        th['harmony'].insert(0, 'V' if rng.random() < .6 else th['harmony'][0])
        th['pickup'] = True
    th['_basic'] = basic
    return th

def melodic_faults(t, g):
    """hard rules from common practice; each counts once per occurrence"""
    d = [n['deg'] for n in notes_of(t)]
    iv = [b - a for a, b in zip(d, d[1:])]
    bad = 0
    bad += sum(abs(i) in (6, 10, 11) or abs(i) > 12 for i in iv) * 3
    if not g.get('aug2'): bad += sum(abs(i) == 3 and {(a % 12), (b % 12)} in ({8, 11},) for a, b, i in zip(d, d[1:], iv)) * 3
    for a, b in zip(iv, iv[1:]):
        if abs(a) >= 5 and abs(b) >= 5 and a * b > 0: bad += 2
    # a big leap belongs to a note with weight: not out of a short one, not landing on one
    ns = notes_of(t)
    med = st.median(n['dur'] for n in ns)
    for a, b in zip(ns, ns[1:]):
        if abs(b['deg'] - a['deg']) >= 7 and b['dur'] < med: bad += 1
    # no see-saw: a-b-a-b-a
    for i in range(len(d) - 4):
        if d[i] == d[i + 2] == d[i + 4] and d[i + 1] == d[i + 3] and d[i] != d[i + 1]: bad += 3
    # no four of one pitch in a row
    run = 1
    limit = 4 if g.get('repeats') else 3
    for a, b in zip(d, d[1:]):
        run = run + 1 if a == b else 1
        if run >= limit: bad += 2
    # no scale running more than six notes without a turn, unless the style is made of runs
    mono = 1
    for a, b in zip(iv, iv[1:]):
        mono = mono + 1 if a * b > 0 and abs(a) <= 2 and abs(b) <= 2 else 1
        if mono >= (9 if g.get('run') else 6): bad += 1
    return bad

def score(t, g):
    f = features(t)
    if f is None: return None
    loss = 3.0 * melodic_faults(t, g)
    lo, hi = g['range']
    if f['range'] < lo or f['range'] > hi: loss += abs(f['range'] - (lo if f['range'] < lo else hi)) * .6
    if f['peak_pos'] > .92: loss += 3
    if f['peak_hits'] > 3: loss += 1.5
    d = [n['deg'] for n in notes_of(t)]
    if abs(d[-1] - d[-2]) > 2: loss += 2
    if d[-2] % 12 not in (2, 11, 10): loss += .8
    # a head worth remembering: a real gesture within the first bar or two
    head = [abs(a - b) for a, b in zip(d[:5], d[1:6])]
    if max(head) < 3 and len(set(t['_basic'][0])) < 2: loss += 2
    if g.get('avoid'):
        loss += .4 * sum(1 for n in notes_of(t) if n['w'] == 3 and n['deg'] % 12 in (5, 11))
    return loss, f

def similar(a, b):
    x, y = [n['deg'] for n in notes_of(a)], [n['deg'] for n in notes_of(b)]
    i, j = [q - p for p, q in zip(x, x[1:])][:10], [q - p for p, q in zip(y, y[1:])][:10]
    n = min(len(i), len(j))
    return sum(p == q for p, q in zip(i, j)) / max(1, n)

def corpus_grams(themes, n=6):
    g = set()
    for t in themes:
        ns = notes_of(t)
        iv = [(b['deg'] - a['deg']) for a, b in zip(ns, ns[1:])]
        for i in range(len(iv) - n + 1): g.add(tuple(iv[i:i + n]))
    return g

def run_group(g, grams, tries=64, keep=1, seed=1, pickup=False):
    rng = random.Random(seed + int(g['id'][1:]) * 1009)
    pool = []
    for _ in range(tries):
        t = compose(g, rng, pickup=pickup)
        if not t: continue
        ns = notes_of(t)
        iv = [(b['deg'] - a['deg']) for a, b in zip(ns, ns[1:])]
        if any(tuple(iv[i:i + 6]) in grams for i in range(len(iv) - 5)): continue
        s = score(t, g)
        if not s: continue
        pool.append((s[0], rng.random(), t, s[1]))
    pool.sort(key=lambda x: (x[0], x[1]))
    chosen, used = [], collections.Counter()
    for loss, _, t, f in pool:
        k = json.dumps(t['_basic'])
        if used[k] >= 2: continue
        if any(similar(t, c[2]) > .45 for c in chosen): continue
        chosen.append((loss, _, t, f)); used[k] += 1
        if len(chosen) >= keep: break
    return chosen, len(pool)

CENTER = {'v1': 76, 'vc': 56, 'hn': 60, 'ob': 74, 'fl': 79, 'cl': 66, 'pf': 74}
def place(t, g):
    """the octave that suits the lead instrument, and how far up the violins take it in the tutti"""
    d = [m for bar in t['bars'] for _, m in bar if m is not None]
    c = (min(d) + max(d)) / 2
    root = g['root'] + 12 * round((CENTER[g['lead']] - g['root'] - c) / 12)
    return root, 12 * round((76 - root - c) / 12)
