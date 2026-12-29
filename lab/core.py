"""Find repeated phrases by matching transposition-invariant intervals and onset gaps."""
import collections

def tokens(ns):
    return [(b['m'] - a['m'], round(b['on'] - a['on'], 3)) for a, b in zip(ns, ns[1:])]

def find_best(ns, lo, hi, min_count=2, view='both', min_pitches=2):
    """the phrase of lo..hi notes covering the most notes"""
    if lo < 2 or hi < lo or min_count < 2 or view not in ("pitch", "rhythm", "both"):
        raise ValueError("invalid phrase search parameters")
    tk = tokens(ns)
    if view == 'pitch': tk = [(a, 0) for a, b in tk]
    if view == 'rhythm': tk = [(0, b) for a, b in tk]
    best = None
    for L in range(lo, hi + 1):
        if L - 1 > len(tk): break
        pos = collections.defaultdict(list)
        for i in range(len(tk) - L + 2):
            pos[tuple(tk[i:i + L - 1])].append(i)
        for pat, where in pos.items():
            if len(where) < min_count: continue
            # greedy non-overlapping
            chosen, end = [], -1
            for w in where:
                if w >= end:
                    chosen.append(w); end = w + L
            if len(chosen) < min_count: continue
            if view != 'rhythm' and min_pitches > 1:
                x = 0; seen = {0}
                for a, b in pat:
                    x += a; seen.add(x)
                if len(seen) < min_pitches: continue
            cover = len(chosen) * L
            if best is None or cover > best['cover'] or (cover == best['cover'] and L > best['L']):
                best = dict(L=L, count=len(chosen), cover=cover, starts=chosen, pat=pat)
    return best

def cell_stats(ns, b, barQ, beatQ, total_q):
    """numbers about one core phrase"""
    i0 = b['starts'][0]
    head = ns[i0:i0 + b['L']]
    pitches = [n['m'] for n in head]
    gaps = [x[1] for x in tokens(head)]
    span_q = head[-1]['on'] - head[0]['on']
    starts_q = [ns[i]['on'] for i in b['starts']]
    periods = [round(y - x, 3) for x, y in zip(starts_q, starts_q[1:])]
    period = collections.Counter(periods).most_common(1)[0][0] if periods else None
    out = dict(L=b['L'], count=b['count'], cover=b['cover'] / len(ns), pcs=len({p % 12 for p in pitches}), rng=max(pitches) - min(pitches), gaps=len(set(gaps)), span_q=span_q,
               start_beat=round(ns[i0].get('pos', ns[i0]['on'] % barQ) / beatQ, 3), first=starts_q[0] / total_q if total_q else 0, last=(ns[b['starts'][-1] + b['L'] - 1]['on']) / total_q if total_q else 0, period_bars=period / barQ if period else None,
               net=pitches[-1] - pitches[0], onbeat=sum(1 for n in head if abs((n.get('pos', n['on']) / beatQ) - round(n.get('pos', n['on']) / beatQ)) < 1e-6) / len(head),
               exact=sum(1 for s in b['starts'] if ns[s]['m'] == pitches[0]) / b['count'],
               deg_first=head[0].get('deg'), deg_last=head[-1].get('deg'), pattern=b['pat'])
    return out

def shuffled(ns, rng):
    """the same pitches and the same gaps, each in a new order. Repeats left in this version are chance"""
    if not ns: return []
    p = [n['m'] for n in ns]
    g = [b['on'] - a['on'] for a, b in zip(ns, ns[1:])]
    rng.shuffle(p); rng.shuffle(g)
    out, x = [], ns[0]['on']
    for i, m in enumerate(p):
        out.append(dict(on=x, dur=1, m=m, deg=None))
        if i < len(g): x += g[i]
    return out

def analyse(t):
    ns = t['notes']
    if not ns: return {'n': 0}
    total = t['lengthQ']
    m = find_best(ns, 8, 64)
    c = find_best(ns, 4, 12, min_count=3)
    out = dict(n=len(ns))
    if m: out['long'] = cell_stats(ns, m, t['barQ'], t['beatQ'], total)
    if c: out['cell'] = cell_stats(ns, c, t['barQ'], t['beatQ'], total)
    return out
