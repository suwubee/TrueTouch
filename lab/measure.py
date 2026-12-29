"""Descriptive statistics of a score. Here note onsets are relative to each bar."""
import collections
import math

def bar_len(notes):
    by = collections.defaultdict(float)
    for n in notes: by[n['bar']] = max(by[n['bar']], n['on'] + n['dur'])
    return by

def skyline(notes, staff=None):
    """the highest pitch at each onset"""
    best = {}
    for n in notes:
        if staff is not None and n['staff'] != staff: continue
        k = (n['bar'], round(n['on'], 3))
        if k not in best or n['m'] > best[k]['m']: best[k] = n
    return [best[k] for k in sorted(best)]

def lowline(notes):
    best = {}
    for n in notes:
        k = (n['bar'], round(n['on'], 3))
        if k not in best or n['m'] < best[k]['m']: best[k] = n
    return [best[k] for k in sorted(best)]

def entropy(counter):
    t = sum(counter.values())
    return -sum(v / t * math.log2(v / t) for v in counter.values()) if t else 0

def lz_complexity(seq):
    """LZ78 phrases per symbol: low means the sequence is built by reusing what came before"""
    seen, cur, phrases = set(), (), 0
    for s in seq:
        cur = cur + (s,)
        if cur not in seen:
            seen.add(cur); phrases += 1; cur = ()
    return (phrases + (1 if cur else 0)) / max(1, len(seq))

def repeat_coverage(tokens, n):
    """share of positions inside an n-gram that occurs at least twice"""
    grams = collections.Counter(tuple(tokens[i:i + n]) for i in range(len(tokens) - n + 1))
    cov = [False] * len(tokens)
    for i in range(len(tokens) - n + 1):
        if grams[tuple(tokens[i:i + n])] > 1:
            for j in range(i, i + n): cov[j] = True
    return sum(cov) / max(1, len(tokens))

def time_of(n, starts): return starts[n['bar']] + n['on']

def analyse(notes, line=None, *, bar_q=None, beat_q=1.0):
    if not notes: return dict(bars=0, notes=0)
    if line is None: line = skyline(notes)
    bars = sorted({n['bar'] for n in notes})
    blen = bar_len(notes)
    # the bar's length: the most common among bars that end on a plausible value
    L = {}
    common = bar_q or collections.Counter(round(blen[b]) for b in bars).most_common(1)[0][0] or 4
    for b in bars: L[b] = max(common, blen[b]) if blen[b] > common else common
    starts, t = {}, 0
    for b in range(bars[0], bars[-1] + 1):
        starts[b] = t; t += L.get(b, common)
    res = dict(bars=len(bars), notes=len(notes), notesPerBar=round(len(notes) / len(bars), 1))
    # ---- line
    p = [n['m'] for n in line]
    iv = [p[i + 1] - p[i] for i in range(len(p) - 1)]
    a = [abs(x) for x in iv]
    N = max(1, len(a))
    res['lineNotes'] = len(p)
    res['linePerBar'] = round(len(p) / len(bars), 2)
    res['repeat%'] = round(100 * sum(x == 0 for x in a) / N)
    res['step%'] = round(100 * sum(1 <= x <= 2 for x in a) / N)
    res['third%'] = round(100 * sum(3 <= x <= 4 for x in a) / N)
    res['leap%'] = round(100 * sum(x >= 5 for x in a) / N)
    res['range'] = max(p) - min(p) if p else 0
    res['median'] = sorted(p)[len(p) // 2] if p else 0
    pcs = collections.Counter(m % 12 for m in p)
    top = pcs.most_common(1)[0] if pcs else (0, 0)
    res['anchorPc'] = top[0]
    res['anchor%'] = round(100 * top[1] / max(1, len(p)))
    res['pcBits'] = round(entropy(pcs), 2)
    # how often the line comes home to the anchor within each bar, and whether the highest note of the bar is the anchor
    barTop = {}
    for n in line:
        if n['bar'] not in barTop or n['m'] > barTop[n['bar']]: barTop[n['bar']] = n['m']
    ht = collections.Counter(barTop.values())
    res['sameBarTop%'] = round(100 * ht.most_common(1)[0][1] / max(1, len(barTop))) if ht else 0
    # ---- rhythm of the line
    ons = [time_of(n, starts) for n in line]
    ioi = [round(ons[i + 1] - ons[i], 3) for i in range(len(ons) - 1)]
    res['ioiBits'] = round(entropy(collections.Counter(ioi)), 2)
    byBar = collections.defaultdict(list)
    for n in line: byBar[n['bar']].append(round(n['on'], 3))
    rp = collections.Counter(tuple(v) for v in byBar.values())
    res['rhythmPatterns'] = len(rp)
    res['rhythmTopShare%'] = round(100 * rp.most_common(1)[0][1] / max(1, len(byBar))) if rp else 0
    res['onBeat%'] = round(100 * sum(abs(n['on'] / beat_q - round(n['on'] / beat_q)) < 1e-6 for n in line) / max(1, len(line)))
    # ---- economy: how little material
    full = collections.defaultdict(list)
    for n in notes: full[n['bar']].append((round(n['on'], 3), n['m']))
    fullTok = [tuple(sorted(full[b])) for b in bars]
    res['barPatterns%'] = round(100 * len(set(fullTok)) / len(bars))
    pitchOnly = collections.defaultdict(list)
    for n in line: pitchOnly[n['bar']].append((round(n['on'], 3), n['m']))
    lineTok = [tuple(pitchOnly[b]) for b in sorted(pitchOnly)]
    res['lineBarPatterns%'] = round(100 * len(set(lineTok)) / max(1, len(lineTok)))
    tok = [(iv[i], ioi[i]) for i in range(min(len(iv), len(ioi)))]
    res['lzLine'] = round(lz_complexity(tok), 3)
    res['repeat4%'] = round(100 * repeat_coverage(tok, 4))
    res['repeat8%'] = round(100 * repeat_coverage(tok, 8))
    # ---- contour (after FANTASTIC, Müllensiefen): gradient between turning points, and the line's shape
    tp = [0]
    for i in range(1, len(p) - 1):
        if (p[i] - p[i - 1]) * (p[i + 1] - p[i]) < 0: tp.append(i)
    tp.append(len(p) - 1)
    grads = [abs(p[tp[i + 1]] - p[tp[i]]) / max(0.25, ons[tp[i + 1]] - ons[tp[i]]) for i in range(len(tp) - 1)] if len(p) > 2 else [0]
    res['gradient'] = round(sum(grads) / max(1, len(grads)), 2)
    res['turnsPerNote'] = round((len(tp) - 2) / max(1, len(p)), 2)
    # ---- bass and registers
    low = lowline(notes)
    lowPc = collections.Counter(n['m'] % 12 for n in low)
    res['bassTop%'] = round(100 * lowPc.most_common(1)[0][1] / max(1, len(low))) if low else 0
    res['bassIsAnchor'] = bool(low and lowPc.most_common(1)[0][0] == top[0])
    res['anchorInBass%'] = round(100 * lowPc[top[0]] / max(1, len(low))) if low else 0
    spans, gaps = [], []
    for b in bars:
        ms = sorted(m for _, m in full[b])
        spans.append(ms[-1] - ms[0])
        d = sorted((ms[i + 1] - ms[i]) for i in range(len(ms) - 1)) if len(ms) > 1 else [0]
        gaps.append(d[-1])
    res['span'] = sorted(spans)[len(spans) // 2]
    res['spanMax'] = max(spans)
    res['bigGap'] = sorted(gaps)[len(gaps) // 2]
    # ---- growth: notes per bar and span through the piece, and where the fullest place is
    k = max(1, len(bars) // 10)
    dens = [sum(len(full[b]) for b in bars[i:i + k]) / len(bars[i:i + k]) for i in range(0, len(bars), k)]
    res['density10'] = [round(x, 1) for x in dens][:12]
    res['peakAt'] = round(dens.index(max(dens)) / max(1, len(dens) - 1), 2)
    # ---- harmony: pitch classes sounding per bar, as a chord token
    tok2 = []
    for b in bars:
        c = collections.Counter()
        for n in notes:
            if n['bar'] == b: c[n['m'] % 12] += n['dur']
        tok2.append(tuple(sorted(x for x, _ in c.most_common(3))))
    res['chordTokens'] = len(set(tok2))
    res['lzHarmony'] = round(lz_complexity(tok2), 3)
    return res
