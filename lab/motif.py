"""Pulse, interval and complexity descriptors for the first 8 and 16 notes."""
import collections
import math
import statistics as st

JI = {0: (1, 1), 1: (16, 15), 2: (9, 8), 3: (6, 5), 4: (5, 4), 5: (4, 3), 6: (7, 5), 7: (3, 2), 8: (8, 5), 9: (5, 3), 10: (9, 5), 11: (15, 8)}
def height(iv):
    """Tenney height of a melodic interval: log2(numerator x denominator). Octaves add one bit each"""
    a, b = JI[abs(iv) % 12]
    return math.log2(a * b) + abs(iv) // 12

def entropy(xs):
    c = collections.Counter(xs)
    n = len(xs)
    return -sum(v / n * math.log2(v / n) for v in c.values()) if n else 0.0

def lz(tokens):
    """LZ78 phrase count per token: lower means more of the line is made of what came before"""
    seen, cur, count = set(), (), 0
    for t in tokens:
        cur = cur + (t,)
        if cur not in seen:
            seen.add(cur); count += 1; cur = ()
    return (count + (1 if cur else 0)) / max(1, len(tokens))

def pulse(t, ns):
    """how the notes sit on the notated beat: on-beat share, beats with an onset, and the Povel-Essens counter-evidence per tick"""
    u = t['beatQ']
    on = [n['on'] for n in ns]
    a = t.get('pickup', 0)
    onbeat = sum(1 for x in on if abs(((x - a) / u) - round((x - a) / u)) < 1e-6) / len(on)
    first = math.floor((on[0] - a) / u + 1e-9)
    last = math.floor((ns[-1]['on'] - a) / u + 1e-9)
    ticks = [a + k * u for k in range(first, last + 1)]
    S = set(round(x, 4) for x in on)
    fill = sum(1 for x in ticks if round(x, 4) in S) / len(ticks)
    return onbeat, fill

def pe_score(ns, u, a):
    """Heuristic inspired by Povel & Essens (1985). Accents: isolated tones, the second of a pair, first and last of a longer run. Counter-evidence: 4 per silent tick, 1 per unaccented tick"""
    on = [n['on'] for n in ns]
    if len(on) < 4: return None
    ioi = [y - x for x, y in zip(on, on[1:])]
    if not ioi: return None
    g = min(i for i in ioi if i > 0)
    i = 0
    accent = set()
    while i < len(ioi):
        j = i
        while j + 1 < len(ioi) and abs(ioi[j + 1] - g) < 1e-6 and abs(ioi[i] - g) < 1e-6: j += 1
        if abs(ioi[i] - g) < 1e-6:
            length = j - i + 2
            idx = list(range(i, j + 2))
            if length == 2: accent.add(idx[1])
            else: accent.update([idx[0], idx[-1]])
            i = j + 1
        else:
            accent.add(i + 1 if i + 1 < len(on) else i)
            i += 1
    A = {round(on[k], 4) for k in accent}
    O = {round(x, 4) for x in on}
    ticks, c = 0, 0
    x = a + math.ceil((on[0] - a) / u - 1e-9) * u
    while x <= on[-1] + 1e-9:
        r = round(x, 4)
        ticks += 1
        if r not in O: c += 4
        elif r not in A: c += 1
        x += u
    return c / ticks if ticks else None

def features(t):
    ns = t['notes']
    if not ns: return {}
    head = ns[:16]
    p8, p16 = [n['m'] for n in ns[:8]], [n['m'] for n in head]
    iv8 = [b - a for a, b in zip(p8, p8[1:])]
    iv16 = [b - a for a, b in zip(p16, p16[1:])]
    d16 = [round(n['dur'], 3) for n in head]
    d8 = d16[:8]
    tonic = t['tonic']
    deg = [(m - tonic) % 12 for m in p16]
    dur_total = sum(d16) or 1
    onbeat, fill = pulse(t, head)
    pe = pe_score(head, t['beatQ'], t.get('pickup', 0))
    tok = list(zip(iv16, d16[1:]))
    out = dict(
        pcs8=len({m % 12 for m in p8}), pcs16=len({m % 12 for m in p16}), H_pc16=entropy([m % 12 for m in p16]),
        range8=max(p8) - min(p8), range16=max(p16) - min(p16),
        dur_kinds8=len(set(d8)), dur_kinds16=len(set(d16)), H_dur16=entropy(d16), H_iv16=entropy(iv16), iv_kinds8=len({abs(i) for i in iv8}),
        height_mean=st.mean(height(i) for i in iv8) if iv8 else 0, first_leap_perfect=1 if any(abs(i) in (5, 7, 12) for i in iv8[:3]) else 0, first_big_height=max((height(i) for i in iv8[:3]), default=0),
        step_share=sum(1 for i in iv16 if 1 <= abs(i) <= 2) / max(1, len(iv16)), same_share=sum(1 for i in iv16 if i == 0) / max(1, len(iv16)), leap_share=sum(1 for i in iv16 if abs(i) >= 5) / max(1, len(iv16)),
        lz=lz(tok), onbeat=onbeat, beat_fill=fill, pe=pe,
        fifth_share=sum(d for g, d in zip(deg, d16) if g == 7) / dur_total, tonic_share=sum(d for g, d in zip(deg, d16) if g == 0) / dur_total, one_five=sum(d for g, d in zip(deg, d16) if g in (0, 7)) / dur_total,
        anchor_share=collections.Counter(m % 12 for m in p16).most_common(1)[0][1] / len(p16),
        returns=next((k for k in range(1, len(p8)) if p8[k] == p8[0]), None),
        minor=1 if t['mode'] == 'minor' else 0,
        longest_pos=max(range(len(head)), key=lambda i: head[i]['dur']) / max(1, len(head) - 1),
        peak_pos=max(range(len(head)), key=lambda i: head[i]['m']) / max(1, len(head) - 1),
        notes_per_beat=len(head) / max(t['beatQ'], (head[-1]['on'] + head[-1]['dur'] - head[0]['on'])) * t['beatQ'],
    )
    return out
