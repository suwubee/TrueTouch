"""Metre, harmony and descriptive statistics for symbolic melodies."""
import collections
import statistics as st

NUM = {'i': 0, 'ii': 2, 'iii': 4, 'iv': 5, 'v': 7, 'vi': 9, 'vii': 11}

def bar_quarters(meter):
    a, b = meter.split('/')
    return int(a) * 4 / int(b)

def beat_unit(meter):
    a, b = map(int, meter.split('/'))
    if b == 8 and a % 3 == 0: return 1.5
    if b == 2: return 2.0
    return 4 / b

def metric_weight(pos, meter):
    """3 downbeat, 2 middle of a duple bar, 1 beat, 0 off the beat"""
    if abs(pos) < 1e-6: return 3
    q, u = bar_quarters(meter), beat_unit(meter)
    beats = round(q / u)
    if beats in (2, 4) and abs(pos - q / 2) < 1e-6: return 2
    return 1 if abs(pos / u - round(pos / u)) < 1e-6 else 0

def chord_tones(sym, mode):
    """pitch classes above the tonic for a roman numeral, or None when it cannot be read"""
    s = sym.strip()
    if '/' in s:
        head, tail = s.split('/', 1)
        base = chord_tones(tail, mode)
        inner = chord_tones(head, 'major')
        if base is None or inner is None: return None
        return [(p + base[0]) % 12 for p in inner]
    acc = 0
    while s[:1] in ('b', '♭', '#', '♯'):
        acc += -1 if s[0] in 'b♭' else 1
        s = s[1:]
    j = 0
    while j < len(s) and s[j].lower() in 'iv': j += 1
    head, rest = s[:j], s[j:]
    if head.lower() not in NUM: return None
    root = NUM[head.lower()] + acc
    if mode == 'minor' and acc == 0 and head.lower() in ('iii', 'vi', 'vii') and head.isupper(): root -= 1
    third = 4 if head.isupper() else 3
    fifth = 6 if ('°' in rest or 'o' in rest or 'dim' in rest) else 7
    tones = [root, root + third, root + fifth]
    if '7' in rest: tones.append(root + (11 if 'maj' in rest.lower() or 'M7' in rest else (9 if '°7' in rest else 10)))
    return [p % 12 for p in tones]

def notes_of(t):
    """a theme flattened into notes: on, dur, deg, bar, pos, w, chord; rests are kept out of the pitch line but they do take time"""
    q = bar_quarters(t['meter'])
    out, x = [], 0.0
    harm = t.get('harmony') or []
    for i, bar in enumerate(t['bars']):
        length = sum(d for d, _ in bar)
        start = x
        pos = 0.0
        if i == 0 and t.get('pickup'): pos = q - length
        for d, m in bar:
            if m is not None:
                h = harm[i] if i < len(harm) else None
                c = None
                if h:
                    parts = h.split('|')
                    frac = pos / q if q else 0
                    c = chord_tones(parts[min(len(parts) - 1, int(frac * len(parts)))], t['mode'])
                out.append(dict(on=x, dur=d, deg=m, bar=i, pos=pos, w=metric_weight(pos, t['meter']), chord=c))
            x += d
            pos += d
        x = start + length
    return out

def pct(a, b): return 100 * a / b if b else 0.0

def scale_step(deg, mode):
    """the number of diatonic steps above the tonic, fractions for notes outside the scale"""
    scale = [0, 2, 4, 5, 7, 9, 11] if mode == 'major' else [0, 2, 3, 5, 7, 8, 10]
    o, r = divmod(deg, 12)
    if r in scale: return o * 7 + scale.index(r)
    if mode == 'minor' and r == 11: return o * 7 + 6
    if mode == 'minor' and r == 9: return o * 7 + 5
    below = max(s for s in scale if s < r)
    return o * 7 + scale.index(below) + 0.5

def rhythm_of_bar(ns, length):
    return tuple(round(n['pos'], 3) for n in ns)

def features(t):
    ns = notes_of(t)
    f = {}
    if len(ns) < 6: return None
    deg = [n['deg'] for n in ns]
    iv = [b - a for a, b in zip(deg, deg[1:])]
    N = len(iv)
    ab = [abs(i) for i in iv]
    # --- the line
    f['repeat_pct'] = pct(sum(a == 0 for a in ab), N)
    f['step_pct'] = pct(sum(a in (1, 2) for a in ab), N)
    f['third_pct'] = pct(sum(a in (3, 4) for a in ab), N)
    f['leap_pct'] = pct(sum(a >= 5 for a in ab), N)
    f['range'] = max(deg) - min(deg)
    turns = sum(1 for a, b in zip(iv, iv[1:]) if a * b < 0)
    f['turns_per_note'] = turns / max(1, N - 1)
    # after a leap the line turns back, and by step
    big = [i for i in range(N - 1) if ab[i] >= 5]
    f['leap_then_back_pct'] = pct(sum(iv[i] * iv[i + 1] < 0 for i in big), len(big)) if big else None
    f['leap_then_step_pct'] = pct(sum(ab[i + 1] in (1, 2) for i in big), len(big)) if big else None
    steps = [i for i in range(N - 1) if ab[i] in (1, 2)]
    f['step_inertia_pct'] = pct(sum(iv[i] * iv[i + 1] > 0 for i in steps), len(steps)) if steps else None
    # the peak: where, how often
    top = max(deg)
    tot = ns[-1]['on'] + ns[-1]['dur'] - ns[0]['on']
    first = next(n for n in ns if n['deg'] == top)
    f['peak_pos'] = (first['on'] - ns[0]['on']) / tot
    f['peak_hits'] = sum(d == top for d in deg)
    f['peak_w'] = first['w']
    f['peak_dur_ratio'] = first['dur'] / st.median(n['dur'] for n in ns)
    f['start_deg_is_stable'] = 100.0 if deg[0] % 12 in (0, 3, 4, 7) else 0.0
    f['end_on_tonic'] = 100.0 if deg[-1] % 12 == 0 else 0.0
    f['end_by_step'] = 100.0 if ab[-1] in (1, 2) else 0.0
    # --- rhythm
    bars = collections.defaultdict(list)
    for n in ns: bars[n['bar']].append(n)
    order = sorted(bars)
    pats = [rhythm_of_bar(bars[b], 0) for b in order]
    f['bars'] = len(order)
    f['notes_per_bar'] = len(ns) / len(order)
    f['rhythm_distinct_pct'] = pct(len(set(pats)), len(pats))
    f['rhythm_top_pct'] = pct(collections.Counter(pats).most_common(1)[0][1], len(pats))
    f['rhythm_lag1_pct'] = pct(sum(a == b for a, b in zip(pats, pats[1:])), len(pats) - 1)
    f['rhythm_lag2_pct'] = pct(sum(a == b for a, b in zip(pats, pats[2:])), max(1, len(pats) - 2))
    durs = [n['dur'] for n in ns]
    f['dur_kinds'] = len(set(durs))
    f['onbeat_pct'] = pct(sum(n['w'] >= 1 for n in ns), len(ns))
    f['npvi'] = 200 / (len(durs) - 1) * sum(abs(a - b) / (a + b) for a, b in zip(durs, durs[1:]))
    threshold = sorted(durs)[int(len(durs) * .85)]
    f['longest_on_strong_pct'] = pct(sum(n['w'] >= 2 for n in ns if n['dur'] >= threshold), sum(1 for n in ns if n['dur'] >= threshold))
    # phrase-end lengthening
    ends = []
    i = 0
    for ln in t.get('phrases') or []:
        i += ln
        cand = [n for n in ns if n['bar'] < i + (1 if t.get('pickup') else 0)]
        if cand: ends.append(cand[-1]['dur'])
    f['phrase_end_vs_median'] = st.mean(ends) / st.median(durs) if ends else None
    f['last_vs_median'] = durs[-1] / st.median(durs)
    # density: does the theme speed up towards its cadence?
    n_seg = [0, 0, 0, 0]
    for n in ns: n_seg[min(3, int(4 * (n['on'] - ns[0]['on']) / tot))] += 1
    f['density_q1'], f['density_q3'], f['density_q4'] = n_seg[0], n_seg[2], n_seg[3]
    f['accel_q3_over_q1'] = n_seg[2] / max(1, n_seg[0])
    # --- the same thing again: every bar is compared with all earlier bars
    def cell(b):
        s = bars[b]
        return ([round(n['pos'], 3) for n in s], [n['deg'] for n in s])
    exact = trans = dia = rhyt = new = 0
    seen = []
    for b in order:
        r, d = cell(b)
        if len(d) < 1: continue
        div = [x - d[0] for x in d]
        sstep = [scale_step(x, t['mode']) for x in d]
        sdiv = [x - sstep[0] for x in sstep]
        kind = 'new'
        for r0, d0 in seen:
            if r0 != r: continue
            if d0 == d: kind = 'exact'; break
            if kind in ('new', 'rhythm', 'dia') and [x - d0[0] for x in d0] == div: kind = 'trans'
            elif kind in ('new', 'rhythm'):
                s0 = [scale_step(x, t['mode']) for x in d0]
                if [x - s0[0] for x in s0] == sdiv and len(d) > 1: kind = 'dia'
                elif kind == 'new': kind = 'rhythm'
        seen.append((r, d))
        if kind == 'exact': exact += 1
        elif kind == 'trans': trans += 1
        elif kind == 'dia': dia += 1
        elif kind == 'rhythm': rhyt += 1
        else: new += 1
    B = len(order)
    f['bar_exact_pct'], f['bar_transposed_pct'], f['bar_sequence_pct'], f['bar_rhythm_only_pct'], f['bar_new_pct'] = pct(exact, B), pct(trans, B), pct(dia, B), pct(rhyt, B), pct(new, B)
    f['bar_any_pitch_copy_pct'] = pct(exact + trans + dia, B)
    # --- the line behind the line: the notes on the downbeats
    def sounding_at(x):
        c = None
        for n in ns:
            if n['on'] <= x + 1e-6: c = n
            else: break
        return c if c and c['on'] + c['dur'] > x + 1e-6 else None
    bar_on = {}
    for n in ns:
        bar_on.setdefault(n['bar'], n['on'] - n['pos'])
    bg = []
    for b in order:
        c = sounding_at(bar_on[b])
        if c: bg.append(c['deg'])
    biv = [abs(b - a) for a, b in zip(bg, bg[1:])]
    if biv:
        f['downbeat_step_or_same_pct'] = pct(sum(a <= 2 for a in biv), len(biv))
        f['downbeat_mean_jump'] = st.mean(biv)
    def share_chord(sel):
        s = [n for n in ns if sel(n) and n['chord']]
        return pct(sum(n['deg'] % 12 in n['chord'] for n in s), len(s)) if s else None
    f['downbeat_chord_tone_pct'] = share_chord(lambda n: n['w'] == 3)
    f['offbeat_chord_tone_pct'] = share_chord(lambda n: n['w'] == 0)
    nct = [i for i, n in enumerate(ns) if n['w'] == 3 and n['chord'] and n['deg'] % 12 not in n['chord']]
    res = sum(1 for i in nct if i + 1 < len(ns) and ns[i + 1]['deg'] - ns[i]['deg'] in (-1, -2))
    f['appoggiatura_per_8bars'] = res * 8 / len(order)
    outside = [0, 2, 4, 5, 7, 9, 11] if t['mode'] == 'major' else [0, 2, 3, 5, 7, 8, 10, 11, 9]
    f['outside_scale_pct'] = pct(sum(d % 12 not in outside for d in deg), len(deg))
    # --- harmony (a property of the tune's setting; it does not move under pitch nulls)
    syms = []
    for h in t.get('harmony') or []: syms.extend(h.split('|'))
    if syms:
        f['chords_per_bar'] = len(syms) / max(1, len(t.get('harmony')))
        ch = [a for a, b in zip(syms, [None] + syms) if a != b]
        f['chord_changes_per_bar'] = (len(ch) - 1) / max(1, len(t['harmony']))
        f['distinct_chords'] = len(set(syms))
        base = [s.replace('7', '') for s in syms]
        f['tonic_dominant_pct'] = pct(sum(s.lower() in ('i', 'v', 'vii°', 'viio') for s in base), len(base))
    return f
