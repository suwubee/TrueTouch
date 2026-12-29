/* TrueTouch Orchestra (多声部配器): multi-voice writing and a hundred-player orchestra. Load after truetouch.js.
 *
 *   Part 1  the mathematics of voices   chord(), roughness(), voiceChain(), counterLine(), check()
 *   Part 2  the players                 PARTS, perform(notes, plan)
 *   Part 3  the sound                   render(perf, { dirs }) in parallel Web Workers: composite sections, stage, hall
 *   Part 4  the picture                 visual(perf, out, o): every player on the stage lights up with their part
 *
 * Order of priorities: the score must be complete first (voice leading, strong-beat harmony, independent lines), the
 * performance second, and imperfection last and small. See references/orchestration.md.
 * Exposes TrueTouch.Orchestra.
 */
(function (root) {
'use strict';
const TT = root.TrueTouch;
if (!TT) throw new Error('load truetouch.js before orchestra.js');
const { SR, clamp, smooth, rng32, voss, timeMap } = TT;

// =====================================================================================================================
// Part 1: the mathematics of voices
// =====================================================================================================================
const PC = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
const QUAL = { '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], dim: [0, 3, 6], dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10], sus4: [0, 5, 7], 9: [0, 4, 7, 10, 2] };
// 'G', 'Am', 'D7', 'F#dim7', 'G/B' → { sym, root, pcs, third, seventh, bass, dom }
function chord(sym) {
  const [head, over] = sym.split('/'), mm = head.match(/^([A-G][#b]?)(.*)$/);
  if (!mm || !QUAL[mm[2]]) throw new Error('unknown chord ' + sym);
  const r = PC[mm[1]], iv = QUAL[mm[2]], pcs = iv.map(i => (r + i) % 12);
  return { sym, root: r, pcs, third: pcs[1], seventh: iv.length > 3 ? pcs[3] : null, bass: over ? PC[over] : r, dom: mm[2] === '7' || mm[2] === '9' };
}
// a key's scale as pitch classes; 'min' is natural minor with the raised seventh also allowed
const scale = (tonic, mode = 'maj') => { const t = typeof tonic === 'string' ? PC[tonic] : tonic; return (mode === 'min' ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11]).map(i => (t + i) % 12); };

// Sethares (1993): sensory roughness of two complex tones, from Plomp & Levelt's curve applied to six partials. It explains
// by itself why voices must be spaced wide at the bottom and may be close at the top: a third at C2 is far rougher than at C5.
const roughMemo = new Map();
function pairRough(a, b) {
  const key = a * 128 + b;
  if (roughMemo.has(key)) return roughMemo.get(key);
  const fa = 440 * Math.pow(2, (a - 69) / 12), fb = 440 * Math.pow(2, (b - 69) / 12);
  let s = 0;
  for (let i = 1; i <= 6; i++) for (let j = 1; j <= 6; j++) {
    const f1 = fa * i, f2 = fb * j, lo = Math.min(f1, f2), d = Math.abs(f1 - f2), q = 0.24 / (0.021 * lo + 19);
    s += Math.pow(0.88, i + j - 2) * (Math.exp(-3.5 * q * d) - Math.exp(-5.75 * q * d));
  }
  roughMemo.set(key, s);
  return s;
}
function roughness(pitches) { let s = 0; for (let i = 0; i < pitches.length; i++) for (let j = i + 1; j < pitches.length; j++) s += pairRough(pitches[i], pitches[j]); return s; }

// Solve the voicing of a whole chord sequence at once (Viterbi): every voice moves as little as possible, no parallel
// fifths or octaves, sevenths fall and leading tones rise, the sonority is complete and not rough, and the top stays
// under the melody. Input: slots [{ chord, under? (the melody's lowest pitch in this slot) }], ranges [[lo, hi], …] from
// the bass upward. Output: for each slot the pitches from the bass upward.
function voiceChain(slots, ranges, o = {}) {
  const W = Object.assign({ rough: 2.2, move: 0.32, bassMove: 0.08, parallel: 9, keep: 70, clear: 25 }, o);
  const nv = ranges.length;
  const local = (c, v, under) => {
    let cost = W.rough * roughness(v);
    const have = v.map(m => m % 12), count = pc => have.filter(x => x === pc).length;
    if (!count(c.root)) cost += 40;
    if (!count(c.third)) cost += 40;
    if (c.seventh !== null && !count(c.seventh)) cost += 18;
    if (count(c.pcs[2]) === 0) cost += 1.5;
    if (count(c.third) > 1) cost += 4;
    if (c.seventh !== null && count(c.seventh) > 1) cost += 12;
    for (let i = 1; i < nv; i++) { const g = v[i] - v[i - 1]; if (g < 1) cost += 30; if (i > 1 && g > 12) cost += 3; if (i === 1 && g < 7 && v[0] < 52) cost += 4; }
    if (under !== undefined && v[nv - 1] >= under) cost += W.clear + 3 * (v[nv - 1] - under);
    return cost;
  };
  const candidates = s => {
    const c = s.chord, out = [], lists = ranges.map(([lo, hi], i) => { const l = []; for (let m = lo; m <= hi; m++) { const pc = m % 12; if (i === 0 ? pc === c.bass : c.pcs.includes(pc)) l.push(m); } return l; });
    const rec = (i, v) => { if (i === nv) { out.push({ v: v.slice(), c: local(c, v, s.under) }); return; } for (const m of lists[i]) { if (i && m <= v[i - 1]) continue; v.push(m); rec(i + 1, v); v.pop(); } };
    rec(0, []);
    out.sort((a, z) => a.c - z.c);
    return out.slice(0, W.keep);
  };
  const trans = (a, z, ca, cz) => {
    let cost = 0;
    for (let i = 0; i < nv; i++) {
      const d = z[i] - a[i];
      cost += Math.abs(d) * (i === 0 ? W.bassMove : W.move);
      if (ca.seventh !== null && a[i] % 12 === ca.seventh && (d > 0 || d < -2) && !(d === 0)) cost += 3;
      if (ca.dom && a[i] % 12 === ca.third && cz.root === (ca.third + 1) % 12 && d !== 1 && i !== 0) cost += 3;
    }
    for (let i = 0; i < nv; i++) for (let j = i + 1; j < nv; j++) {
      const p = (a[j] - a[i]) % 12, q = (z[j] - z[i]) % 12, di = z[i] - a[i], dj = z[j] - a[j];
      if (di && dj && p === q && (p === 0 || p === 7) && Math.sign(di) === Math.sign(dj)) cost += W.parallel;
    }
    return cost;
  };
  let layer = candidates(slots[0]).map(x => ({ v: x.v, c: x.c, back: null }));
  if (!layer.length) throw new Error('no voicing for ' + slots[0].chord.sym);
  const hist = [layer];
  for (let i = 1; i < slots.length; i++) {
    const cand = candidates(slots[i]);
    if (!cand.length) throw new Error('no voicing for ' + slots[i].chord.sym + ' at slot ' + i);
    const next = cand.map(x => {
      let best = Infinity, back = null;
      for (const p of layer) { const c = p.c + trans(p.v, x.v, slots[i - 1].chord, slots[i].chord); if (c < best) { best = c; back = p; } }
      return { v: x.v, c: best + x.c, back };
    });
    layer = next; hist.push(layer);
  }
  let end = layer.reduce((a, z) => (z.c < a.c ? z : a));
  const res = [];
  for (let n = end; n; n = n.back) res.unshift(n.v);
  return res;
}

// Write one independent line (Viterbi over its onsets). Its pitches are chosen, not its rhythm: `slots` are the onsets
// [{ xb, lb }]. Costs: melodic intervals from the measured distribution; vertical intervals with the melody from the
// measured table; chord tones on strong beats, stepwise non-chord tones elsewhere; no parallel fifths or octaves against
// the fixed lines; contrary motion rewarded. o: { slots, chordAt(xb), scaleAt(xb), against: [(xb) → pitch|null, …] (the
// first is the melody), lo, hi, center, above (stay above the melody), strong(xb), tables: { melodic, vertical }, start, end }
function counterLine(o) {
  const T = o.tables || {}, mel = T.melodic || DEFAULT_MELODIC, vert = T.vertical || DEFAULT_VERTICAL;
  const logp = (t, k, floor = 0.002) => -Math.log(Math.max(t[k] || 0, floor));
  const strong = o.strong || (xb => Math.abs(xb % 3) < 1e-6), against = o.against || [], center = o.center ?? (o.lo + o.hi) / 2;
  const allowed = s => {
    const c = o.chordAt(s.xb), sc = o.scaleAt(s.xb).slice();
    for (const pc of c.pcs) if (!sc.includes(pc)) { const i = sc.indexOf((pc + 11) % 12); if (i >= 0) sc.splice(i, 1); }
    const out = [];
    for (let m = o.lo; m <= o.hi; m++) if (c.pcs.includes(m % 12) || sc.includes(m % 12)) out.push(m);
    return { c, list: out };
  };
  const steps = o.slots.map(s => Object.assign({}, s, allowed(s)));
  const local = (s, m) => {
    const isCt = s.c.pcs.includes(m % 12), st = strong(s.xb);
    let cost = isCt ? 0 : st ? 45 : 1.2;
    if (s.c.bass === m % 12 && m < 60) cost += 0;
    const dev = (m - center) / Math.max(4, (o.hi - o.lo) / 2);
    cost += 1.5 * dev * dev;
    const a0 = against[0] ? against[0](s.xb) : null;
    if (a0 !== null && a0 !== undefined) {
      const iv = Math.abs(m - a0) % 12;
      cost += 0.9 * logp(vert, iv);
      if (st && [1, 2, 6, 10, 11].includes(iv)) cost += isCt ? 2 : 25;
      if (m === a0) cost += 9;
      if (o.above ? m < a0 : m > a0) cost += 22;
    }
    for (let i = 1; i < against.length; i++) { const b = against[i](s.xb); if (b !== null && b !== undefined && m === b) cost += 2; }
    return cost;
  };
  const trans = (s0, s1, a, z) => {
    const d = z - a, ad = Math.abs(d);
    let cost = 1.1 * logp(mel, Math.min(ad, 12));
    if (ad > 12) cost += 30;
    if (!s0.c.pcs.includes(a % 12) && ad > 2) cost += 14;       // a non-chord tone is left by step
    if (!s1.c.pcs.includes(z % 12) && ad > 2) cost += 14;       // and approached by step
    if (ad === 6 || ad === 10 || ad === 11) cost += 6;
    for (let i = 0; i < against.length; i++) {
      const p0 = against[i](s0.xb), p1 = against[i](s1.xb);
      if (p0 === null || p1 === null || p0 === undefined || p1 === undefined) continue;
      const dp = p1 - p0, iv0 = Math.abs(a - p0) % 12, iv1 = Math.abs(z - p1) % 12;
      if (d && dp && Math.sign(d) === Math.sign(dp) && iv0 === iv1 && (iv0 === 0 || iv0 === 7)) cost += 30;
      if (i === 0 && d && dp && Math.sign(d) !== Math.sign(dp)) cost -= 1.0;   // contrary motion against the melody
    }
    return cost;
  };
  // o.memory: the search also remembers the note before last, so a line cannot swing between two pitches (a b a b), a step
  // tends to go on and a leap tends to turn back. Each state is a pair of notes; slower, and the line it finds is not the same.
  if (o.memory) {
    const back = o.back ?? 3.2;
    const mem = (a, b, z) => { const d0 = b - a, d1 = z - b; if (!d0 || !d1) return 0; const same = Math.sign(d0) === Math.sign(d1); return (z === a ? back : 0) + (Math.abs(d0) <= 2 ? (same ? -0.45 : 0.25) : Math.abs(d0) >= 5 ? (same ? 2.2 : -0.4) : 0); };
    let lay = new Map();
    for (const m of steps[0].list) lay.set(m * 128 + m, { c: local(steps[0], m) + (o.start !== undefined ? 0.5 * Math.abs(m - o.start) : 0), m, p: m, back: null });
    for (let i = 1; i < steps.length; i++) {
      const next = new Map();
      for (const q of lay.values()) for (const z of steps[i].list) {
        const c = q.c + trans(steps[i - 1], steps[i], q.m, z) + local(steps[i], z) + (i > 1 ? mem(q.p, q.m, z) : 0), key = q.m * 128 + z, old = next.get(key);
        if (!old || c < old.c) next.set(key, { c, m: z, p: q.m, back: q });
      }
      lay = next;
    }
    let bestE = null, bestC = Infinity;
    for (const q of lay.values()) { const c = q.c + (o.end !== undefined ? 2 * Math.abs(q.m - o.end) : 0); if (c < bestC) { bestC = c; bestE = q; } }
    const pts = [];
    for (let n = bestE; n; n = n.back) pts.unshift(n.m);
    return o.slots.map((s, i) => Object.assign({}, s, { m: pts[i] }));
  }
  let layer = steps[0].list.map(m => ({ m, c: local(steps[0], m) + (o.start !== undefined ? 0.5 * Math.abs(m - o.start) : 0), back: null }));
  for (let i = 1; i < steps.length; i++) {
    layer = steps[i].list.map(m => {
      let best = Infinity, back = null;
      for (const p of layer) { const c = p.c + trans(steps[i - 1], steps[i], p.m, m); if (c < best) { best = c; back = p; } }
      return { m, c: best + local(steps[i], m), back };
    });
  }
  let end = layer.reduce((a, z) => (z.c < a.c ? z : a));
  if (o.end !== undefined) end = layer.reduce((a, z) => (z.c + 2 * Math.abs(z.m - o.end) < a.c + 2 * Math.abs(a.m - o.end) ? z : a));
  const pitches = [];
  for (let n = end; n; n = n.back) pitches.unshift(n.m);
  return o.slots.map((s, i) => Object.assign({}, s, { m: pitches[i] }));
}
// Aggregate interval weights. Callers may supply their own distributions.
const DEFAULT_MELODIC = { 0: 0.061, 1: 0.162, 2: 0.303, 3: 0.127, 4: 0.05, 5: 0.088, 6: 0.009, 7: 0.084, 8: 0.042, 9: 0.027, 10: 0.01, 11: 0.003, 12: 0.033 };
const DEFAULT_VERTICAL = { 0: 0.0853, 1: 0.015, 2: 0.0439, 3: 0.1698, 4: 0.1163, 5: 0.0742, 6: 0.0557, 7: 0.1117, 8: 0.0482, 9: 0.0571, 10: 0.0442, 11: 0.0082 };   // the unison and octave share is cut to a third: a line of its own should not double

// The score check, before anyone listens. notes need { inst, voice, line, xb, lb, m }. Percussion (no line) is ignored.
// o: { chordAt(xb), sections, strong(xb) } → per section: lines (independent voices), parts, players, onsets per second
// handled by the caller's tempo; overall: strong-beat chord tones by role, parallels, melody crossings, out-of-range notes,
// contrary motion of melody and bass, coincidence of onsets, mean roughness.
function check(notes, o) {
  const bpb = o.beatsPerBar || 6, strong = o.strong || (xb => Math.abs(xb % 3) < 1e-6), parts = PARTS;
  const pitched = notes.filter(n => n.line !== undefined && n.line !== null);
  const res = { notes: notes.length, strongChordTone: {}, offenders: [], outOfRange: [], parallels: [], crossings: 0, crossBySection: {}, sections: {} };
  const tally = {};
  for (const n of pitched) {
    const P = parts[n.inst];
    if (P && P.range && (n.m < P.range[0] || n.m > P.range[1])) res.outOfRange.push(`${n.inst} ${n.m} @${n.xb}`);
    if (strong(n.xb) && o.chordAt) {
      const ok = o.chordAt(n.xb).pcs.includes(n.m % 12), t = tally[n.voice] = tally[n.voice] || [0, 0];
      t[1]++; if (ok) t[0]++;
      else if (res.offenders.length < 40 && n.voice !== 'mel') res.offenders.push(`${n.inst}/${n.voice} ${n.m} bar ${Math.floor(n.xb / bpb)}+${n.xb % bpb} over ${o.chordAt(n.xb).sym}`);
    }
  }
  for (const k in tally) res.strongChordTone[k] = +(tally[k][0] / tally[k][1]).toFixed(3);
  // one sequence per line
  const seq = new Map();
  for (const n of pitched) { if (!seq.has(n.line)) seq.set(n.line, new Map()); const s = seq.get(n.line), r = Math.round(n.xb * 8); if (!s.has(r) || n.m > s.get(r).m) s.set(r, n); }
  const lines = [...seq.keys()], arr = new Map(lines.map(l => [l, [...seq.get(l).entries()].sort((a, z) => a[0] - z[0])]));
  const at = (l, r) => seq.get(l).get(r);
  let par = 0, pairs = 0, real = 0;
  for (let a = 0; a < lines.length; a++) for (let b = a + 1; b < lines.length; b++) {
    const A = arr.get(lines[a]);
    for (let i = 0; i + 1 < A.length; i++) {
      const [r0, n0] = A[i], [r1, n1] = A[i + 1], p0 = at(lines[b], r0), p1 = at(lines[b], r1);
      if (!p0 || !p1 || r1 - r0 > 48) continue;
      pairs++;
      const da = n1.m - n0.m, db = p1.m - p0.m, i0 = Math.abs(n0.m - p0.m) % 12, i1 = Math.abs(n1.m - p1.m) % 12;
      if (da && db && Math.sign(da) === Math.sign(db) && i0 === i1 && (i0 === 0 || i0 === 7)) { par++; if (n0.voice !== 'inner' && p0.voice !== 'inner') { real++; if (res.parallels.length < 30) res.parallels.push(`${lines[a]}|${lines[b]} bar ${Math.floor(n0.xb / bpb)}+${n0.xb % bpb}: ${i0 ? 'P5' : 'P8'}`); } }
    }
  }
  res.parallelCount = par; res.parallelsRealLines = real; res.pairsCompared = pairs;
  // melody against everything else on an eighth-note grid
  const end = Math.max(...pitched.map(n => n.xb + n.lb)), active = (f, xb) => pitched.filter(n => f(n) && n.xb <= xb + 1e-6 && n.xb + n.lb > xb + 1e-6);
  let cross = 0, cSame = 0, cTot = 0, moved = 0, contrary = 0, rough = 0, roughN = 0, prevM = null, prevB = null;
  const onsetAt = new Map();
  for (const n of pitched) { const r = Math.round(n.xb); if (!onsetAt.has(r)) onsetAt.set(r, new Set()); onsetAt.get(r).add(n.line); }
  for (let xb = 0; xb < end; xb += 1) {
    const here = pitched.filter(n => n.xb <= xb + 1e-6 && n.xb + n.lb > xb + 1e-6);
    const mel = here.filter(n => n.voice === 'mel' && !n.octaved), acc = here.filter(n => n.voice !== 'mel' && !n.above);
    const bass = here.filter(n => n.voice === 'bass');
    const melTop = mel.length ? mel.reduce((p, n) => (n.m > p.m ? n : p)) : null, loudAbove = melTop && acc.some(n => n.m > melTop.m && n.v >= melTop.v * 0.85);   // something competing above the melody: as loud as it, or nearly
    if (loudAbove) { cross++; const sc = (o.sections || []).find(q => xb >= q.from * bpb && xb < q.to * bpb); if (sc) res.crossBySection[sc.id] = (res.crossBySection[sc.id] || 0) + 1; }
    const M = mel.length ? Math.max(...mel.map(n => n.m)) : null, B = bass.length ? Math.min(...bass.map(n => n.m)) : null;
    if (M !== null && B !== null && prevM !== null && prevB !== null && M !== prevM && B !== prevB) { moved++; if (Math.sign(M - prevM) !== Math.sign(B - prevB)) contrary++; }
    if (M !== null) prevM = M; if (B !== null) prevB = B;
    if (strong(xb) && here.length > 1) { const set = [...new Set(here.map(n => n.m))].sort((a, z) => a - z); if (set.length > 1) { rough += roughness(set) / (set.length * (set.length - 1) / 2); roughN++; } }
    const on = onsetAt.get(xb);
    if (on) { const nl = new Set(here.map(n => n.line)).size; cTot += nl; cSame += on.size; }
  }
  res.crossings = cross; res.contraryMelBass = moved ? +(contrary / moved).toFixed(3) : null;
  res.coincidence = cTot ? +(cSame / cTot).toFixed(3) : null; res.meanRoughnessPerPair = roughN ? +(rough / roughN).toFixed(4) : null;
  // eighth-note slots with at least one onset: rhythm never stands still
  let filled = 0;
  for (let xb = 0; xb < end; xb += 1) if (onsetAt.has(xb)) filled++;
  res.slotsWithOnset = +(filled / Math.ceil(end)).toFixed(3);
  for (const s of o.sections || []) {
    const a = s.from * bpb, z = s.to * bpb, sn = notes.filter(n => n.xb >= a && n.xb < z);
    const barsN = s.to - s.from, ln = new Map();
    for (const n of sn) if (n.line !== undefined && n.line !== null) ln.set(n.line, 1);
    let sumL = 0, sumP = 0, sumN = 0;
    for (let b = s.from; b < s.to; b++) {
      const here = notes.filter(n => n.xb < (b + 1) * bpb && n.xb + n.lb > b * bpb), pl = new Set(here.map(n => n.inst));
      sumL += new Set(here.filter(n => n.line !== undefined && n.line !== null).map(n => n.line)).size; sumP += [...pl].reduce((acc, k) => acc + (parts[k] ? parts[k].players : 1), 0); sumN += pl.size;
    }
    res.sections[s.id] = { lines: +(sumL / barsN).toFixed(1), parts: +(sumN / barsN).toFixed(1), players: Math.round(sumP / barsN), onsetsPerBar: +(sn.length / barsN).toFixed(1) };
  }
  return res;
}

// =====================================================================================================================
// Part 2: the players. A hundred on the stage: x −1 (left) … 1 (right) from the conductor, d 0 (front) … 1 (back).
// A part is a composite: the recorded section gives body, solo recordings give edge. Lw is a design value: a player's
// fortissimo acoustic power in dB against one violin (after Meyer's tables, rounded); the section adds 10·log10(players). The scores so far are balanced
// with it. Measured, winds and brass are 6–14 dB stronger than this and the harp 13 dB weaker: LW_MEAS, which the ensemble layer uses by default (balance: false keeps Lw).
// =====================================================================================================================
const PARTS = {
  v1: { name: '第一小提琴', players: 18, fam: 'str', x: -0.62, d: 0.12, spread: 0.26, Lw: 0, range: [55, 100], layers: [{ k: 'strs', n: 3, g: 1 }, { k: 'vn', n: 2, g: 0.62 }] },
  v2: { name: '第二小提琴', players: 15, fam: 'str', x: -0.28, d: 0.26, spread: 0.2, Lw: 0, range: [55, 96], layers: [{ k: 'strs', n: 3, g: 1 }, { k: 'vn', n: 2, g: 0.5 }] },
  vl: { name: '中提琴', players: 12, fam: 'str', x: 0.2, d: 0.26, spread: 0.2, Lw: 0, range: [48, 84], layers: [{ k: 'strs', n: 3, g: 1 }, { k: 'va', n: 2, g: 0.62 }] },
  vc: { name: '大提琴', players: 10, fam: 'str', x: 0.54, d: 0.16, spread: 0.2, Lw: 3, range: [36, 79], layers: [{ k: 'vc', n: 3, g: 1 }, { k: 'strs', n: 2, g: 0.7 }] },
  cb: { name: '低音提琴', players: 8, fam: 'str', x: 0.78, d: 0.44, spread: 0.12, Lw: 4, range: [28, 60], layers: [{ k: 'cb', n: 4, g: 1 }] },
  fl: { name: '长笛', players: 3, fam: 'ww', x: -0.16, d: 0.52, spread: 0.07, Lw: 3, range: [60, 98], layers: [{ k: 'fl', n: 2, g: 1 }] },
  pc: { name: '短笛', players: 1, fam: 'ww', x: -0.28, d: 0.52, spread: 0, Lw: 6, range: [74, 108], layers: [{ k: 'pc', n: 1, g: 1 }] },
  ob: { name: '双簧管', players: 3, fam: 'ww', x: 0.1, d: 0.52, spread: 0.07, Lw: 4, range: [58, 91], layers: [{ k: 'ob', n: 2, g: 1 }] },
  eh: { name: '英国管', players: 1, fam: 'ww', x: 0.22, d: 0.52, spread: 0, Lw: 3, range: [52, 81], layers: [{ k: 'eh', n: 1, g: 1 }] },
  cl: { name: '单簧管', players: 3, fam: 'ww', x: -0.14, d: 0.64, spread: 0.07, Lw: 5, range: [50, 94], layers: [{ k: 'cl', n: 2, g: 1 }] },
  bn: { name: '大管', players: 3, fam: 'ww', x: 0.14, d: 0.64, spread: 0.07, Lw: 3, range: [34, 75], layers: [{ k: 'bn', n: 2, g: 1 }] },
  hn: { name: '圆号', players: 6, fam: 'br', x: -0.44, d: 0.76, spread: 0.14, Lw: 11, range: [36, 79], layers: [{ k: 'hns', n: 2, g: 1 }] },
  tp: { name: '小号', players: 4, fam: 'br', x: 0.06, d: 0.86, spread: 0.1, Lw: 12, range: [55, 91], layers: [{ k: 'tp', n: 3, g: 1 }] },
  tb: { name: '长号', players: 3, fam: 'br', x: 0.36, d: 0.86, spread: 0.09, Lw: 13, range: [40, 74], layers: [{ k: 'tb', n: 3, g: 1 }] },
  tu: { name: '大号', players: 1, fam: 'br', x: 0.52, d: 0.86, spread: 0, Lw: 12, range: [26, 58], layers: [{ k: 'tu', n: 1, g: 1 }] },
  pf: { name: '钢琴', players: 1, fam: 'pn', x: -0.06, d: 0.03, spread: 0, Lw: 0, range: [21, 108], piano: true, layers: [{ k: 'pf', n: 1, g: 1 }] },
  // the chorus stands behind the orchestra. Ahh and Ooh recordings make the composite; there are no words. Singers' numbers and Lw are design values
  so: { name: '女高音', players: 20, fam: 'vo', x: -0.42, d: 1, spread: 0.13, Lw: 2, range: [60, 84], layers: [{ k: 'cha', n: 4, g: 1 }, { k: 'cho', n: 2, g: 0.55 }] },
  al: { name: '女低音', players: 18, fam: 'vo', x: -0.14, d: 1, spread: 0.13, Lw: 2, range: [53, 77], layers: [{ k: 'cha', n: 4, g: 1 }, { k: 'cho', n: 2, g: 0.55 }] },
  te: { name: '男高音', players: 14, fam: 'vo', x: 0.14, d: 1, spread: 0.13, Lw: 3, range: [47, 69], layers: [{ k: 'cha', n: 4, g: 1 }, { k: 'cho', n: 2, g: 0.55 }] },
  ba: { name: '男低音', players: 16, fam: 'vo', x: 0.42, d: 1, spread: 0.13, Lw: 4, range: [38, 62], layers: [{ k: 'cha', n: 4, g: 1 }, { k: 'cho', n: 2, g: 0.55 }] },
  // signature sounds, on stage only when a piece asks for them
  org: { name: '管风琴', players: 1, fam: 'or', x: 0, d: 0.98, spread: 0.3, Lw: 16, range: [24, 108], optional: true, layers: [{ k: 'org', n: 2, g: 1 }] },
  rog: { name: '簧风琴', players: 1, fam: 'or', x: 0.1, d: 0.9, spread: 0.1, Lw: 6, range: [36, 96], optional: true, layers: [{ k: 'rog', n: 1, g: 1 }] },
  pan: { name: '排箫', players: 1, fam: 'ww', x: -0.1, d: 0.5, spread: 0, Lw: 3, range: [48, 96], optional: true, layers: [{ k: 'pan', n: 1, g: 1 }] },
  shk: { name: '尺八', players: 1, fam: 'ww', x: 0.05, d: 0.3, spread: 0, Lw: 3, range: [55, 88], optional: true, layers: [{ k: 'shk', n: 1, g: 1 }] },
  whi: { name: '口哨', players: 1, fam: 'ww', x: 0, d: 0.7, spread: 0, Lw: 0, range: [79, 108], optional: true, layers: [{ k: 'whi', n: 1, g: 1 }] },
  shn: { name: '唢呐类簧管', players: 1, fam: 'ww', x: 0.1, d: 0.4, spread: 0, Lw: 6, range: [50, 90], optional: true, layers: [{ k: 'shn', n: 1, g: 1 }] },
  gls: { name: '玻璃音垫', players: 1, fam: 'or', x: 0, d: 0.9, spread: 0.5, Lw: 2, range: [36, 108], optional: true, layers: [{ k: 'gls', n: 2, g: 1 }] },
  hal: { name: '光环音垫', players: 1, fam: 'or', x: 0, d: 0.9, spread: 0.5, Lw: 2, range: [36, 108], optional: true, layers: [{ k: 'hal', n: 2, g: 1 }] },
  wpd: { name: '暖音垫', players: 1, fam: 'or', x: 0, d: 0.9, spread: 0.5, Lw: 2, range: [24, 96], optional: true, layers: [{ k: 'wpd', n: 2, g: 1 }] },
  spc: { name: '太空人声', players: 1, fam: 'or', x: 0, d: 0.9, spread: 0.5, Lw: 2, range: [36, 100], optional: true, layers: [{ k: 'spc', n: 2, g: 1 }] },
  wbk: { name: '钟摆', players: 1, fam: 'pc', x: 0.02, d: 0.6, spread: 0, Lw: 0, range: [40, 90], hit: true, optional: true, layers: [{ k: 'wbk', n: 1, g: 1 }] },
  tim: { name: '定音鼓', players: 1, fam: 'pc', x: -0.04, d: 0.97, spread: 0, Lw: 14, range: [38, 57], hit: true, layers: [{ k: 'tim', n: 1, g: 1 }] },
  hp: { name: '竖琴', players: 2, fam: 'pl', x: -0.8, d: 0.4, spread: 0.03, Lw: 6, hit: true, layers: [{ k: 'hp', n: 1, g: 1 }] },
  ce: { name: '钢片琴', players: 1, fam: 'pl', x: -0.68, d: 0.54, spread: 0, Lw: 2, hit: true, layers: [{ k: 'ce', n: 1, g: 1 }] },
  gl: { name: '钟琴', players: 1, fam: 'pc', x: -0.32, d: 0.97, spread: 0, Lw: 4, hit: true, layers: [{ k: 'gl', n: 1, g: 1 }] },
  xy: { name: '木琴', players: 0, fam: 'pc', x: -0.24, d: 0.97, spread: 0, Lw: 4, hit: true, layers: [{ k: 'xy', n: 1, g: 1 }] },
  sn: { name: '小军鼓', players: 1, fam: 'pc', x: 0.2, d: 0.97, spread: 0, Lw: 8, hit: true, layers: [{ k: 'sn', n: 1, g: 1 }] },
  bd: { name: '大鼓', players: 1, fam: 'pc', x: 0.34, d: 0.97, spread: 0, Lw: 12, hit: true, layers: [{ k: 'bd', n: 1, g: 1 }] },
  cr: { name: '大镲', players: 1, fam: 'pc', x: 0.46, d: 0.97, spread: 0, Lw: 12, hit: true, layers: [{ k: 'cr', n: 1, g: 1 }] },
  sp: { name: '吊镲', players: 0, fam: 'pc', x: 0.46, d: 0.97, spread: 0, Lw: 8, hit: true, layers: [{ k: 'sp', n: 1, g: 1 }] },
  tri: { name: '三角铁', players: 0, fam: 'pc', x: -0.16, d: 0.97, spread: 0, Lw: 2, hit: true, layers: [{ k: 'tri', n: 1, g: 1 }] },
  tm: { name: '铃鼓', players: 0, fam: 'pc', x: 0.1, d: 0.97, spread: 0, Lw: 4, hit: true, layers: [{ k: 'tm', n: 1, g: 1 }] },
};
// where in each recording a note starts, by how it is played: a short stroke must skip a slow bow attack (measured:
// recorded section 50 % at 40–100 ms; solo violin 50–150 ms; cello 120–210 ms; winds 10–55 ms; trumpet 5–10 ms)
const OFF = {
  strs: { s: 0.07, l: 0.05, n: 0 }, vn: { s: 0.13, l: 0.09, n: 0.02 }, va: { s: 0.12, l: 0.08, n: 0.02 }, vc: { s: 0.2, l: 0.14, n: 0.04 }, cb: { s: 0.12, l: 0.08, n: 0.02 },
  fl: { s: 0.02, l: 0.05, n: 0 }, pc: { s: 0.03, l: 0.05, n: 0 }, ob: { s: 0.03, l: 0.07, n: 0 }, eh: { s: 0.08, l: 0.1, n: 0 }, cl: { s: 0.01, l: 0.04, n: 0 }, bn: { s: 0.01, l: 0.03, n: 0 },
  hns: { s: 0.01, l: 0.04, n: 0 }, tp: { s: 0, l: 0.03, n: 0 }, tb: { s: 0.01, l: 0.04, n: 0 }, tu: { s: 0, l: 0.03, n: 0 }, brs: { s: 0.02, l: 0.05, n: 0 },
  cha: { s: 0.13, l: 0.09, n: 0 }, cho: { s: 0.03, l: 0.02, n: 0 }, vox: { s: 0.03, l: 0.02, n: 0 },   // measured: Ahh 50 % at 130 ms, Ooh and solo voice at 25 ms
};
const ART = {   // dur: seconds from the written span; att, rel (s); acc: accent; bright: filter opening at the attack; noise: bow bite
  str: {
    spic: { d: s => Math.min(0.13, s * 0.62), att: 0.005, rel: 0.05, acc: 0.5, bright: 1.0, noise: 0.3, off: 's' }, stac: { d: s => Math.min(0.22, s * 0.68), att: 0.008, rel: 0.07, acc: 0.35, bright: 0.7, noise: 0.25, off: 's' },
    det: { d: s => s * 0.96, att: 0.02, rel: 0.08, acc: 0.2, bright: 0.3, noise: 0.12, off: 's' }, marc: { d: s => s * 0.8, att: 0.006, rel: 0.1, acc: 0.8, bright: 1, noise: 0.4, off: 's' },
    leg: { d: s => s + 0.03, att: 0.05, rel: 0.12, acc: 0, bright: 0, noise: 0, off: 'l' }, long: { d: s => s, att: 0.13, rel: 0.32, acc: 0, bright: 0, noise: 0.03, off: 'n' }, trem: { d: s => s, att: 0.06, rel: 0.15, acc: 0, bright: 0, noise: 0, off: 'l', trem: 13 },
  },
  ww: { spic: { d: s => Math.min(0.12, s * 0.55), att: 0.004, rel: 0.04, acc: 0.35, bright: 0.4, off: 's' }, stac: { d: s => Math.min(0.17, s * 0.6), att: 0.005, rel: 0.045, acc: 0.3, bright: 0.4, off: 's' }, det: { d: s => s * 0.86, att: 0.008, rel: 0.05, acc: 0.2, bright: 0.2, off: 's' }, marc: { d: s => s * 0.75, att: 0.005, rel: 0.06, acc: 0.5, bright: 0.5, off: 's' }, leg: { d: s => s + 0.025, att: 0.035, rel: 0.08, acc: 0, bright: 0, off: 'l' }, long: { d: s => s, att: 0.09, rel: 0.22, acc: 0, bright: 0, off: 'n' }, trem: { d: s => s, att: 0.05, rel: 0.1, acc: 0, off: 'l', trem: 12 } },
  or: { spic: { d: s => Math.min(0.2, s * 0.6), att: 0.012, rel: 0.09, acc: 0, bright: 0, off: 's' }, stac: { d: s => Math.min(0.3, s * 0.65), att: 0.015, rel: 0.12, acc: 0, bright: 0, off: 's' }, det: { d: s => s * 0.92, att: 0.03, rel: 0.2, acc: 0, bright: 0, off: 'l' }, marc: { d: s => s * 0.85, att: 0.014, rel: 0.2, acc: 0.25, bright: 0.2, off: 's' }, leg: { d: s => s + 0.05, att: 0.05, rel: 0.25, acc: 0, bright: 0, off: 'l' }, long: { d: s => s, att: 0.14, rel: 0.6, acc: 0, bright: 0, off: 'n' }, trem: { d: s => s, att: 0.05, rel: 0.2, acc: 0, off: 'l', trem: 6 } },
  vo: { spic: { d: s => Math.min(0.16, s * 0.55), att: 0.012, rel: 0.05, acc: 0.2, bright: 0.2, off: 's' }, stac: { d: s => Math.min(0.24, s * 0.62), att: 0.014, rel: 0.07, acc: 0.2, bright: 0.2, off: 's' }, det: { d: s => s * 0.9, att: 0.04, rel: 0.1, acc: 0.1, bright: 0.1, off: 'l' }, marc: { d: s => s * 0.8, att: 0.014, rel: 0.1, acc: 0.4, bright: 0.3, off: 's' }, leg: { d: s => s + 0.04, att: 0.07, rel: 0.16, acc: 0, bright: 0, off: 'l' }, long: { d: s => s, att: 0.16, rel: 0.38, acc: 0, bright: 0, off: 'n' }, trem: { d: s => s, att: 0.08, rel: 0.15, acc: 0, off: 'l', trem: 7 } },
  br: { spic: { d: s => Math.min(0.13, s * 0.55), att: 0.003, rel: 0.05, acc: 0.3, bright: 0.5, off: 's' }, stac: { d: s => Math.min(0.2, s * 0.6), att: 0.003, rel: 0.05, acc: 0.3, bright: 0.5, off: 's' }, det: { d: s => s * 0.86, att: 0.005, rel: 0.06, acc: 0.25, bright: 0.3, off: 's' }, marc: { d: s => s * 0.76, att: 0.003, rel: 0.08, acc: 0.6, bright: 0.8, off: 's' }, leg: { d: s => s + 0.02, att: 0.035, rel: 0.09, acc: 0, bright: 0, off: 'l' }, long: { d: s => s, att: 0.07, rel: 0.2, acc: 0, bright: 0, off: 'n' }, trem: { d: s => s, att: 0.05, rel: 0.1, acc: 0, off: 'l', trem: 12 } },
};
const RING = { wbk: 0.18, tim: 2.6, hp: 2.4, ce: 1.8, gl: 2.2, xy: 1.0, sn: 0.8, bd: 2.1, cr: 3.5, sp: 2.6, tri: 1.5, tm: 0.45, pzz: 1.1 };
const DECAY = { hp: m => 0.35 + 42 / Math.max(30, m), ce: () => 1.0, gl: () => 1.4 };
const DET = [-5.2, 4.1, -1.7, 6.3, -3.4, 2.2, -6.1, 0.9];
const VIB = { cha: [4, 5.2], cho: [4, 5.0], vox: [18, 5.4], vn: [15, 5.3], va: [15, 5.1], vc: [18, 5.0], strs: [4, 5.0], cb: [8, 4.8], fl: [11, 5.0], pc: [8, 5.2], ob: [11, 5.0], eh: [10, 4.8], bn: [6, 4.8], hns: [2, 4.5] };
const IMP = { timing: 0.0035, level: 0.035 };   // conductor-tight: 1/f drift of 3.5 ms and ±3.5 % level. The music comes first.
// The ensemble layer, on with plan.ensemble: 'standard' (or true), 'wide' (the timing doubled), or { level, time, tune, scale, parts, legato, follow, register, layers }: time moves the timing alone, tune the
// pitch alone, scale everything, parts one part's own values ({ tp: { noteTune: 3 } }), legato the joins (false, or { time, slide }), follow how closely the band follows the piano (false, or a factor), register how far each instrument's strength follows its pitch (false, a factor, or { scale, parts, keep }), balance how far each part's strength moves from Lw to the measured LW_MEAS (1, all the way, unless set: false, a factor, or { scale, parts, keep }). Two people never land together or sit on one pitch, every note misses again, and each
// instrument misses in its own way. part: one part's 1/f drift against the others (ms); note: that part's miss on one note (ms); seat: one player against the rest of the
// part (ms); tune: where a player sits and noteTune: how far one note misses it (cents); keyTune: an instrument tuned beforehand keeps one error per key and none per note (cents);
// strike: a drum with no pitch, how far one hit differs (cents, heard as spectrum); bias: where the family sits (cents); lvl: dB; drift: slow wander (cents); vibRate, vibDepth:
// how far players' vibrato differ. What was measured and what is a design value is in references/ensemble.md. The recordings keep what they carry: nothing here adds a scoop or a vibrato to brass.
const ENS_LEVELS = { standard: {}, wide: { time: 2 } };
const ENS = {
  str: { part: 14, note: 6, seat: 10, tune: 5, noteTune: 5, bias: 2, lvl: 1.2, drift: 1.6, vibRate: 0.07, vibDepth: 0.25 },
  ww: { part: 9.5, note: 4, seat: 6, tune: 3, noteTune: 3, bias: 2, lvl: 1, drift: 2, vibRate: 0.05, vibDepth: 0.2 },
  br: { part: 10, note: 4, seat: 6, tune: 3, noteTune: 2.5, bias: -2, lvl: 0.8, drift: 2.5, vibRate: 0, vibDepth: 0 },
  vo: { part: 14, note: 8, seat: 12, tune: 9, noteTune: 8, bias: 0, lvl: 1.2, drift: 3, vibRate: 0.08, vibDepth: 0.3 },
  pc: { part: 3.5, note: 2.5, seat: 0, tune: 0, noteTune: 0, bias: 0, lvl: 1.5, drift: 0, vibRate: 0, vibDepth: 0 },
  pl: { part: 5, note: 3, seat: 3, tune: 1.5, noteTune: 1, bias: 0, lvl: 1, drift: 0, vibRate: 0, vibDepth: 0 },
  or: { part: 2, note: 1, seat: 2, tune: 1, noteTune: 0, bias: 0, lvl: 0.3, drift: 0.5, vibRate: 0, vibDepth: 0 },
};
// each part against its family's row. Nothing fixes a string's pitch; the bass has the longest string to set moving and the widest shifts. Winds differ by what holds the pitch and
// how fast the note speaks: reeds fastest, the flute's air slowest, the clarinet barely moves. A slide fixes less than a valve; the horn plays where the partials lie close. Bars, keys and
// the harp's strings are set beforehand. The crash cymbals are two arms swinging, the snare two fingers.
const ENS_PART = {
  vl: { note: 6.5, seat: 10.5, noteTune: 5.5 }, vc: { part: 15, note: 7, seat: 11, noteTune: 6 }, cb: { part: 17, note: 9, seat: 13, tune: 6, noteTune: 8, lvl: 1.5 },
  fl: { part: 10.5, note: 4.5, tune: 3.5, noteTune: 4 }, pc: { part: 9, note: 3.5, tune: 5, noteTune: 5, bias: 4 }, ob: { part: 8, note: 3, seat: 5, tune: 2.5, noteTune: 2.5 }, eh: { part: 8.5, note: 3, seat: 5, tune: 2.5, noteTune: 3 },
  cl: { part: 9, note: 3.5, seat: 5.5, tune: 2, noteTune: 1.5 }, bn: { part: 10.5, note: 5, seat: 6.5, tune: 4, noteTune: 4 },
  pan: { noteTune: 4 }, shk: { noteTune: 5 }, whi: { noteTune: 8 }, shn: { noteTune: 6 },
  tp: { part: 8.5, note: 3.5, seat: 5, tune: 2.5, noteTune: 2 }, hn: { part: 12, note: 6, seat: 8, tune: 4, noteTune: 5 }, tb: { note: 4.5, noteTune: 4 }, tu: { part: 12, note: 5, seat: 0, noteTune: 3 },
  tim: { keyTune: 4 }, gl: { note: 3, keyTune: 1.5 }, xy: { part: 3, keyTune: 2 }, sn: { part: 3, note: 2, strike: 18 }, bd: { part: 4.5, note: 4, strike: 8 }, cr: { part: 6, note: 5, strike: 20, lvl: 2 }, sp: { part: 4, note: 3, strike: 15 }, tri: { strike: 3 }, tm: { part: 4, note: 3, strike: 15, lvl: 2 }, wbk: { part: 3, note: 2, strike: 4 },
  hp: { note: 4, seat: 3, tune: 0, noteTune: 0, keyTune: 3, lvl: 1.2 }, ce: { part: 4, seat: 0, tune: 0, noteTune: 0, keyTune: 1 }, org: { keyTune: 1 }, rog: { keyTune: 1 },
};
const ensValues = (inst, over) => Object.assign({}, ENS[PARTS[inst].fam] || ENS.or, ENS_PART[inst], over && over[inst]);
function ensembleOf(o) {
  if (!o || o === 'off') return null;
  const q = o === true ? {} : typeof o === 'string' ? { level: o } : o, L = ENS_LEVELS[q.level || 'standard'];
  if (!L) throw new Error('unknown ensemble level ' + q.level + ': ' + Object.keys(ENS_LEVELS).join(', '));
  return Object.assign({ scale: 1, time: 1, tune: 1, legato: true, follow: 1, register: 1, layers: true, balance: 1 }, L, q);
}
// Optional register curves use [pitch, pp dB, ff dB]. See references/ensemble.md.
// No register or measured balance data is bundled. Empty tables preserve the API and bypass the measured corrections.
const REG = {};
// a note's dB on a curve: between the knots by pitch, flat past the ends, between pp and ff by u (0 to 1)
const regAt = (K, m, u) => {
  let i = 0;
  while (i < K.length - 2 && m > K[i + 1][0]) i++;
  const a = K[i], z = K[i + 1], f = clamp((m - a[0]) / (z[0] - a[0]), 0, 1), pp = a[1] + (z[1] - a[1]) * f, ff = a[2] + (z[2] - a[2]) * f;
  return pp + (ff - pp) * u;
};
// how a note's v becomes amplitude. REG_R: how far ff is above pp on the real instrument (dB, measured, mean over the part's range): a flute has 9 dB to work with, a clarinet 27, so the same v sits nearer pp on the flute
const GAMMA = { str: 2, ww: 1.6, br: 2.2, pc: 1.7, pl: 1.6, vo: 1.8, or: 1.4 };
const REG_R = {};
// Each note's dB from its part's curve. keep (on unless false): each part is then moved as a whole so that its energy over this piece, notes as loud and as long as they are, stays what it was: the curve moves level between registers, it does not make a part louder.
function registerLevels(ev, o) {
  const q = typeof o === 'object' ? o : { scale: o === true ? 1 : o }, k = q.scale ?? 1, parts = q.parts || {}, sum = {};
  for (const e of ev) {
    const P = PARTS[e.inst], over = parts[e.inst], K = Array.isArray(over) ? over : REG[e.inst];
    if (!K || over === false || P.piano || e.art === 'pizz') continue;
    const gamma = GAMMA[P.fam] || 2, v = clamp(e.v, 0.03, 1.15), u = clamp(1 + 20 * gamma * Math.log10(v) / (REG_R[e.inst] || 20), 0, 1);
    const db = k * (typeof over === 'number' ? over : 1) * regAt(K, e.m, u), w = Math.pow(v, 2 * gamma) * (e.g || 1) ** 2 * (e.solo ? 6.3 : 1) * Math.max(0.05, e.dur), S = (sum[e.inst] = sum[e.inst] || [0, 0]);
    e.regDb = db; S[0] += w; S[1] += w * Math.pow(10, db / 10);
  }
  const keep = {};
  for (const p in sum) keep[p] = q.keep === false ? 0 : 10 * Math.log10(sum[p][1] / sum[p][0]);
  for (const e of ev) if (e.regDb !== undefined) e.regDb -= keep[e.inst];
  return keep;
}
// Optional solo fortissimo levels in dB relative to a violin.
const LW_MEAS = {};
// Each note's dB from its part's move, Lw toward LW_MEAS by the factor (parts: { tp: 0.5 | false | { Lw: 16 } }). keep (on unless false): the whole band, every part by the same dB, is then moved
// so that its energy over the piece stays what it was. The parts change against each other and the piano does not move; what the scores' v did to balance them is not undone.
function balanceLevels(ev, o) {
  const q = typeof o === 'object' ? o : { scale: o === true ? 1 : o }, k = q.scale ?? 1, parts = q.parts || {}, out = {};
  let before = 0, after = 0;
  for (const e of ev) {
    const P = PARTS[e.inst];
    if (P.piano) continue;
    const over = parts[e.inst], meas = over && over.Lw !== undefined ? over.Lw : LW_MEAS[e.inst], f = over === false || meas === undefined ? 0 : k * (typeof over === 'number' ? over : 1);
    const d = f ? f * (meas - (P.Lw || 0)) : 0, N = e.solo ? 1 : Math.max(1, P.players), v = clamp(e.v, 0.03, 1.15);
    const w = Math.pow(10, ((P.Lw || 0) + 10 * Math.log10(N) + (e.solo ? 8 : 0) + (e.regDb || 0)) / 10) * Math.pow(v, 2 * (GAMMA[P.fam] || 2)) * (e.g || 1) ** 2 * Math.max(0.05, e.dur) / (1 + 0.35 * P.d) ** 2;
    e.balDb = d; before += w; after += w * Math.pow(10, d / 10);
    if (!out[e.inst]) out[e.inst] = { Lw: P.Lw || 0, to: +((P.Lw || 0) + d).toFixed(1) };
  }
  const keep = q.keep === false || !before ? 0 : 10 * Math.log10(after / before);
  for (const e of ev) if (e.balDb !== undefined) e.balDb -= keep;
  for (const p in out) out[p].moveDb = +(out[p].to - out[p].Lw - keep).toFixed(1);
  return { keepDb: +(-keep).toFixed(1), parts: out };
}
// One note turning into the next under one bow or one breath: not an overlap. w: how long both notes sound (ms). over: how far the old note outlasts the new one's rise, as a share of w, which sets the sag: 0 is 3 dB,
// 0.1 is 1.75, 0.17 is 1, 0.3 is none. settle: how far the new note starts off its pitch, from the old note's side (cents, 50 ms). shift: from this many semitones a string player slides, glide ms long; share: how many of
// a section slide at that moment. Winds and valves change discretely (flute: keys 10–16 ms, fingers 10–20 ms apart, Almeida et al. 2009); a clean shift is under 50 ms (arXiv 2604.22037);
// singers always glide, and the glide follows the tempo (de Krom & Bloothooft 1995). The rest are design values: references/ensemble.md.
const JOIN = {
  str: { w: 35, over: 0.17, settle: 8, shift: 5, glide: 45, share: 0.5 }, ww: { w: 25, over: 0.17, settle: 6 }, br: { w: 30, over: 0.12, settle: 12 }, vo: { w: 70, over: 0.17, settle: 0 }, or: { w: 40, over: 0.25, settle: 0 }, pl: { w: 30, over: 0.17, settle: 0 }, pc: { w: 30, over: 0.17, settle: 0 },
};
const JOIN_PART = {
  vl: { w: 38, glide: 50 }, vc: { w: 45, glide: 55 }, cb: { w: 60, glide: 70, settle: 12 },
  fl: { w: 28, over: 0.12, settle: 8 }, ob: { w: 20 }, eh: { w: 22 }, cl: { w: 20, over: 0.2, settle: 4 }, bn: { w: 30, settle: 8 },
  tp: { w: 25, settle: 10 }, hn: { w: 40, settle: 20 }, tb: { w: 50, over: 0, settle: 12 }, tu: { w: 50, over: 0.08, settle: 12 },
};
function joinNotes(a, z, o) {
  const P = PARTS[z.inst], J = Object.assign({}, JOIN[P.fam] || JOIN.or, JOIN_PART[z.inst]), k = o.time ?? 1, iv = z.m - a.m, gap = z.t - a.t;
  let T = 0;
  if (P.fam === 'vo') T = (z.solo ? clamp(0.45 * gap, 0.07, 0.3) : clamp(0.35 * gap, 0.06, 0.22)) * k;
  else if (J.shift && Math.abs(iv) >= J.shift) T = (z.solo ? 0.07 : 0.001 * J.glide) * k * (o.slide ?? 1);
  const share = P.fam === 'vo' || z.solo ? 1 : J.share || 0, w = Math.max(0.001 * J.w * k, T);
  a.dur = Math.max(0.05, gap - w / 2 + w * J.over); a.rel = w; a.joinTo = iv && T ? { iv, at: gap - T / 2, T, share, xb: z.xb } : null;
  z.pre = w / 2; z.att = w; z.joinFrom = { iv, T, share, settle: J.settle, xb: z.xb };
}
// what the band hears from the piano, one value per beat (seconds against the plan): louder notes count most, null where the piano rests
function pianoLead(ev, steps, who, fT, fV, fAt) {
  const sum = new Float64Array(steps), wt = new Float64Array(steps), n = {};
  for (const e of ev) {
    if (!PARTS[e.inst].piano) continue;
    const w = who(e), k = (n[w] = (n[w] ?? -1) + 1) % 2048, v = Math.min(1, clamp(e.v * fAt(e.xb) * (1 + IMP.level * fV[w][k]), 0.03, 1.15)), b = clamp(Math.floor(e.xb), 0, steps - 1);
    sum[b] += v * v * (PF.timing * fT[w][k] + TT.travel(v) - TT.travel(0.5)); wt[b] += v * v;
  }
  return Array.from(sum, (x, i) => (wt[i] ? x / wt[i] : null));
}
// each part corrects part of its gap to the piano once a beat (Wing et al. 2014: about 0.2 per partner in a quartet). The back of the stage hears later and watches the conductor; with the piano silent the part drifts back to the plan.
function followField(lead, part, gain) {
  const a = 0.25 * gain * (1 - 0.6 * PARTS[part].d), f = new Float64Array(lead.length);
  for (let n = 1; n < lead.length; n++) f[n] = lead[n - 1] === null ? 0.9 * f[n - 1] : f[n - 1] + a * (lead[n - 1] - f[n - 1]);
  return f;
}
// Dynamic layers (plan.ensemble layers, on unless false; they need o.dirs.dyn, recordings a user downloads with get_samples.py --dyn): real pp, mf and ff recordings, chosen by the note's v, in place of one recording made louder and
// duller. Each layer is scaled to the same sustain level as any recording, so a layer carries timbre and the gain still carries loudness. The horn recording is one player, where the old one is a section: more voices, same total level.
// on: how long the old recording took to reach 6 dB under its sustain (s), so a slower new one can speak at the same moment: references/ensemble.md section 9.
const DYN_KEYS = ['tp', 'hns', 'tb', 'tu', 'fl', 'ob', 'cl', 'bn', 'vn', 'va', 'vc', 'cb'];
const GROUP_REC = new Set(['strs', 'hns', 'brs', 'cha', 'cho']);   // these recordings already are several players: a voice made from one is a group, and carries its own spread
const SHARED_REC = new Set(['strs', 'pzz', 'cha', 'cho']), TAKE = { v2: 1, vl: 2, vc: 3, cb: 4, al: 1, te: 2, ba: 3 };   // parts that draw on one recording start on different takes, or a unison is one take a few ms apart: a comb filter
const LEAD = { v1: -0.004, v2: 0.004, vl: 0.004, cb: 0.006 };   // the first violins lead the inner strings; the heaviest strings speak last (seconds)
const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(6.2832 * r());
// Hennig 2014, eq. 1, for N parts: each part's beat carries its own 1/f clock noise and corrects most of the gap to the others. A family
// hears itself better than it hears the rest (weights 1 and 0.35); pull keeps the band on the conductor's plan. One value per beat, unit SD.
function ensembleDrift(names, steps, seed) {
  const W = 0.85, pull = 0.08, C = names.map((p, i) => voss(rng32(seed * 13 + 101 + i), steps)), a = names.map(() => new Float64Array(steps)), fam = names.map(p => PARTS[p].fam);
  for (let n = 1; n < steps; n++) names.forEach((_, i) => {
    let gap = 0, w = 0;
    names.forEach((_, j) => { if (j !== i) { const q = fam[i] === fam[j] ? 1 : 0.35; gap += q * (a[i][n - 1] - a[j][n - 1]); w += q; } });
    a[i][n] = a[i][n - 1] + C[i][n] - W * (w ? gap / w : 0) - pull * a[i][n - 1];
  });
  const out = {};
  names.forEach((p, i) => { const s = a[i], mu = s.reduce((x, y) => x + y, 0) / steps, sd = Math.sqrt(s.reduce((x, y) => x + (y - mu) ** 2, 0) / steps) || 1; out[p] = s.map(x => (x - mu) / sd); });
  return out;
}
// one player keeps their own habits through the piece: the same seat stays a little flat, a little late, a little faster in the vibrato
const seatMemo = {};
function seatOf(inst, li, d) {
  const key = inst + '|' + li + '|' + d;
  if (seatMemo[key]) return seatMemo[key];
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  const r = rng32(h);
  return (seatMemo[key] = { t: gauss(r), c: gauss(r), l: gauss(r), rate: gauss(r), depth: gauss(r), br: gauss(r), hz: r() });
}

// notes: { inst (part key), voice ('mel' | 'counter' | 'inner' | 'bass' | 'perc' …), line, xb, lb, m, v, art, solo?, g?, sord?, ring?, gFrom?, swell? }
function perform(notesIn, plan) {
  const bpb = plan.beatsPerBar || 6, seed = plan.seed || 1, totalBeats = (plan.bars || Math.ceil(Math.max(...notesIn.map(n => n.xb + n.lb)) / bpb)) * bpb;
  const { tAt, beatAt } = timeMap(plan, totalBeats);
  const secs = plan.sections || [{ id: 'all', from: 0, to: totalBeats / bpb, f: [1, 1] }];
  const secAt = xb => secs.find(s => xb >= s.from * bpb && xb < s.to * bpb) || secs[secs.length - 1];
  const fAt = xb => { const s = secAt(xb), f = s.f || [1, 1], u = clamp((xb - s.from * bpb) / Math.max(1e-6, (s.to - s.from) * bpb), 0, 1); return f[0] + (f[1] - f[0]) * u; };
  const ev = notesIn.map(n => Object.assign({}, n)).sort((a, z) => a.xb - z.xb || a.m - z.m);
  mergeStrikes(ev);
  const who = e => (PARTS[e.inst].piano ? 'pf' + (e.hand || 'R') : e.inst);
  const players = [...new Set(ev.map(who))], fT = {}, fV = {}, idx = {};
  players.forEach((p, i) => { fT[p] = voss(rng32(seed * 7 + 21 + i), 2048); fV[p] = voss(rng32(seed * 7 + 41 + i), 2048); idx[p] = 0; });
  const phR = rng32(seed * 17 + 3);
  const ens = ensembleOf(plan.ensemble), ensScale = ens ? ens.scale : 0, ensR = rng32(seed * 19 + 5), ensLast = {}, ensTake = {};
  const ensField = ens ? ensembleDrift(players.filter(p => PARTS[p] && !PARTS[p].piano), Math.ceil(totalBeats) + 2, seed) : null;
  const fieldAt = (p, xb) => { const s = ensField[p], q = clamp(xb, 0, s.length - 1.001), i = Math.floor(q); return s[i] + (s[i + 1] - s[i]) * (q - i); };
  const hasPiano = ev.some(e => PARTS[e.inst].piano), lead = ens && ens.follow && hasPiano ? pianoLead(ev, Math.ceil(totalBeats) + 2, who, fT, fV, fAt) : null, follow = {};
  const followAt = (p, xb) => { if (!lead) return 0; const s = follow[p] || (follow[p] = followField(lead, p, ens.follow)), q = clamp(xb, 0, s.length - 1.001), i = Math.floor(q); return s[i] + (s[i + 1] - s[i]) * (q - i); };
  for (const e of ev) {
    const P = PARTS[e.inst];
    if (!P) throw new Error('unknown part ' + e.inst);
    const w = who(e), k = idx[w]++ % 2048, t0 = tAt(e.xb), t1 = tAt(e.xb + e.lb), span = t1 - t0;
    e.v = clamp(e.v * fAt(e.xb) * (1 + IMP.level * fV[w][k]), 0.03, 1.15);
    e.t = Math.max(0, t0 + IMP.timing * fT[w][k] + (e.roll || 0));
    e.ph = phR();
    if (ens && !P.piano) {
      // long notes scatter more than short ones (Rasch: the asynchrony shrinks as the tempo rises), and whoever has the tune leads
      const E = ensValues(e.inst, ens.parts), short = P.hit || ['spic', 'stac', 'marc', 'pizz'].includes(e.art), S = (P.hit ? 1 : clamp(0.7 + 0.6 * span, 0.7, 1.4) * (short ? 0.85 : 1)) * ensScale * ens.time;
      e.t = Math.max(0, t0 + (e.roll || 0) + 0.001 * S * (E.part * fieldAt(w, e.xb) + E.note * gauss(ensR)) + ensScale * ((LEAD[e.inst] || 0) - (e.voice === 'mel' ? 0.005 : 0)) + followAt(e.inst, e.xb) * (e.voice === 'mel' ? 0.5 : 1));
      e.ens = { E, S, scale: ensScale, tune: ensScale * ens.tune, layers: !!ens.layers };
      // nobody plays the same stretch of the same take twice running (the piano's rule, §1 of truetouch.md)
      const rk = e.inst + '|' + e.m;
      ensTake[rk] = ensLast[rk] !== undefined && t0 - ensLast[rk] < 2.5 ? ensTake[rk] + 1 : 0; ensLast[rk] = t0;
      e.rr = (e.rr || 0) + ensTake[rk];
    }
    if (P.piano) { e.v = Math.min(1, e.v); e.t = Math.max(0, t0 + (e.roll || 0) + PF.timing * fT[w][k] + TT.travel(e.v) - TT.travel(0.5)); continue; }
    if (P.hit || e.art === 'pizz') {
      const key = e.art === 'pizz' ? 'pzz' : P.layers[0].k;
      e.dur = e.ring !== undefined ? e.ring : RING[key] || 1.5; e.att = 0.001; e.rel = 0.12; e.off = 0; e.acc = 0; e.bright = 0; e.noise = 0;
      continue;
    }
    const a = ART[P.fam][e.art || 'det'];
    if (!a) throw new Error('unknown articulation ' + e.art + ' for ' + e.inst);
    e.dur = Math.max(0.05, a.d(span)); e.att = a.att; e.rel = a.rel; e.offKey = a.off; e.acc = a.acc * (e.accent ?? 1); e.bright = a.bright; e.noise = a.noise || 0; e.trem = e.trem ?? a.trem;
    // a held note sings: a soft start, a swell to about 40 % of its length, a taper, and vibrato that arrives late.
    // Solo lines are softer at the attack and taper further, so that no long note stands hard and straight.
    if (e.art === 'long' || (e.art === 'leg' && span > 0.42)) {
      const so = e.solo ? 1 : 0;
      e.swell = e.swell ?? Math.min(so ? 6 : 4.5, 1.2 + span * (so ? 2.2 : 1.5));
      e.att = e.art === 'long' ? a.att + (so ? 0.05 : 0) : a.att;
      e.rel = e.art === 'long' ? a.rel + (so ? 0.12 : 0) : a.rel;
      e.vibOn = true;
    } else e.vibOn = e.art === 'leg';
  }
  // joins within a line: legato notes run into the next one, with a small portamento on big leaps in a solo bowed line
  const byLine = new Map();
  for (const e of ev) if ((e.art === 'leg' || e.art === 'long') && e.line !== undefined && !PARTS[e.inst].hit) { const key = e.inst + '|' + e.line; if (!byLine.has(key)) byLine.set(key, []); byLine.get(key).push(e); }
  for (const list of byLine.values()) for (let i = 0; i + 1 < list.length; i++) {
    const a = list[i], z = list[i + 1];
    if (Math.abs(a.xb + a.lb - z.xb) > 1e-6) continue;
    if (z.art === 'leg' && ens && ens.legato) joinNotes(a, z, ens.legato === true ? {} : ens.legato);
    else if (z.art === 'leg') { a.dur = Math.max(0.05, z.t - a.t + 0.035); a.rel = 0.07; if (PARTS[z.inst].fam === 'str' && Math.abs(z.m - a.m) >= 5 && z.solo) { z.gFrom = z.gFrom ?? a.m; z.gMs = z.gMs || 0.07; } }
  }
  pianoTiming(ev, tAt, plan);
  const regKeep = ens && ens.register ? registerLevels(ev, ens.register) : null;
  const balance = ens && ens.balance ? balanceLevels(ev, ens.balance) : null;
  const lastEnd = Math.max(...ev.map(e => e.t + (PARTS[e.inst].hit ? Math.min(e.dur, 0.6) : e.dur)));
  const finalEnd = lastEnd + (plan.tail ?? 3.2);
  for (const e of ev) if (e.damps) e.damps.push([finalEnd - e.t, null, 0.6]);
  ev.sort((a, z) => a.t - z.t);
  return { events: ev, finalEnd, tAt, beatAt, barAt: t => beatAt(t) / bpb, plan, sections: secs, beatsPerBar: bpb, totalBeats, log: { merged: 0, dropped: 0, rr: 0 }, spb: 60 / plan.bpm, regKeep, balance };
}

// A piano on the stage. One key cannot be struck twice at once: strikes of one key within 0.13 beats become one, and the melody wins.
function mergeStrikes(ev) {
  if (!ev.some(e => PARTS[e.inst] && PARTS[e.inst].piano)) return;
  const seen = new Map(), keep = [];
  for (const e of ev) {
    if (!PARTS[e.inst].piano) { keep.push(e); continue; }
    const p = seen.get(e.m);
    if (p && e.xb - p.xb < 0.13) { const lb = Math.max(p.lb, e.xb + e.lb - p.xb), v = Math.max(p.v, e.v); if (e.voice === 'mel' && p.voice !== 'mel') Object.assign(p, e, { xb: p.xb }); p.lb = lb; p.v = v; continue; }
    seen.set(e.m, e); keep.push(e);
  }
  ev.length = 0; ev.push(...keep);
}
const PF = { timing: 0.006, gain: 0.2 };   // a soloist's 1/f drift is wider than a conductor's band; gain: the piano against the band (design)
const tauDamper = m => (m >= 89 ? null : m >= 72 ? 0.05 : m >= 48 ? 0.07 : 0.10);   // no dampers above F6
// plan.pedal: { changes: [beats where the pedal changes], lift (s), depth: xb → τ of a released key under the pedal (s), or null for an open ring }.
// A melody key is held into the next note (legato: 30–100 ms, growing with the interval); a phrase's last note is let go a little early
function pianoTiming(ev, tAt, plan) {
  const pf = ev.filter(e => PARTS[e.inst].piano);
  if (!pf.length) return;
  const ped = Object.assign({ changes: [], lift: 0.12, depth: () => 1.2 }, plan.pedal || {});
  const lifts = ped.changes.map(xb => tAt(xb) + 0.03).sort((a, z) => a - z);
  for (const e of pf) {
    const span = tAt(e.xb + e.lb) - tAt(e.xb);
    e.dur = Math.max(0.06, e.legato ? (e.last ? span * (e.lastHold ?? 0.92) : span + Math.min(0.1, 0.03 + 0.05 * span)) : span * (e.art ?? 0.92));
    const up = e.t + e.dur, td = tauDamper(e.m), dp = ped.depth(e.xb);
    e.damps = [];
    if (td) {
      if (dp) e.damps.push([up - e.t, null, dp * (e.m < 48 ? 1.5 : 1)]);
      for (const p of lifts) { if (p + ped.lift <= up) continue; if (p > e.t + 12) break; e.damps.push([Math.max(p, up) - e.t, p + ped.lift - e.t, td]); }
    }
  }
  // a key struck again: the old vibration gives way, and a quick repeat takes the next recording in the rotation
  const byKey = new Map();
  pf.slice().sort((a, z) => a.t - z.t).forEach(e => { if (!byKey.has(e.m)) byKey.set(e.m, []); byKey.get(e.m).push(e); });
  for (const list of byKey.values()) for (let i = 0; i + 1 < list.length; i++) {
    const gap = list[i + 1].t - list[i].t;
    if (gap < 12) list[i].damps.push([Math.max(0.01, gap), null, 0.1]);
    list[i + 1].rr = gap < 2.5 ? ((list[i].rr || 0) + 1) % 3 : 0;
  }
}

// one performed note → the players who sound it
function toVoices(events, parts = PARTS) {
  const out = [];
  for (const e of events) {
    const P = parts[e.inst], pizz = e.art === 'pizz';
    if (P.piano) {
      const pan = P.x, gl = Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2, gr = Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2;
      out.push({ piano: true, k: 'pf', t: e.t, m: e.m, v: e.v, g: PF.gain * (e.g || 1), hold: e.dur, damps: e.damps, uc: e.uc || 0, rr: e.rr || 0, ph: e.ph, sing: e.sing || 0, att: e.touch ?? 0.002 + 0.012 * (1 - e.v) ** 2, gl, gr, width: P.width ?? 0.72, send: e.send ?? 1 });
      continue;
    }
    // a chorus can lean to one vowel: e.vowel 'oo' or 'ah'; a solo singer is the solo-voice recording
    const vowel = P.fam === 'vo' ? (e.vowel === 'oo' ? [{ k: 'cho', n: 5, g: 1 }, { k: 'cha', n: 1, g: 0.3 }] : e.vowel === 'ah' ? [{ k: 'cha', n: 5, g: 1 }, { k: 'cho', n: 1, g: 0.3 }] : null) : null;
    let layers = pizz ? [{ k: 'pzz', n: 2, g: 1 }] : e.solo && P.fam === 'vo' ? [{ k: 'vox', n: 1, g: 1 }] : vowel ? vowel : e.solo ? [{ k: P.layers[0].k === 'strs' ? P.layers[1].k : P.layers[0].k, n: 1, g: 1 }] : P.layers;
    if (e.layers) layers = e.layers;
    const short = e.art === 'spic' || e.art === 'stac';
    const counts = layers.map(l => (short && e.voice !== 'mel' && !e.solo ? Math.max(1, Math.ceil(l.n * 0.67)) : l.n));
    const norm = 1 / Math.sqrt(layers.reduce((s, l, i) => s + l.g * l.g * counts[i], 0));
    const N = e.solo ? 1 : Math.max(1, P.players);
    const Lpart = (P.Lw || 0) + 10 * Math.log10(N) + (e.solo ? 8 : 0);   // a soloist is placed in front of the band
    const v = clamp(e.v, 0.03, 1.15), gamma = GAMMA[P.fam] || 2, A0 = Math.pow(10, (Lpart + (e.regDb || 0) + (e.balDb || 0)) / 20) * Math.pow(v, gamma) * (e.g || 1) * 0.1;
    const air = 1 - 0.15 * P.d, dist = 1 / (1 + 0.35 * P.d), delay = P.d * 0.022;
    const r = rng32(Math.floor(e.ph * 1e7) + 11);
    layers.forEach((l, li) => {
      for (let d = 0; d < counts[li]; d++) {
        const nd = counts[li], u = nd > 1 ? d / (nd - 1) - 0.5 : 0;
        const pan = clamp(P.x + (e.solo ? 0 : 2 * u * (P.spread || 0)), -1, 1);
        const gl = Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2, gr = Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2;
        const itd = Math.round(Math.abs(pan) * 0.00035 * SR);
        const k = l.k, base = P.hit || pizz, offs = OFF[k], fam = P.fam;
        let det = base ? (k === 'pzz' ? DET[(d + li) % 8] * 0.8 : 0) : e.solo ? 0 : DET[(d + 3 * li) % 8] * (fam === 'str' ? 1 : 0.55);
        let lag = base ? (k === 'pzz' ? 0.003 * d : 0) : e.solo ? 0 : (d + li) * (fam === 'str' ? (short ? 0.0022 : 0.0045) : 0.0018) + 0.002 * r();
        // the ensemble layer replaces the fixed table of desks: each player keeps a habit and misses each note in their own way
        let aMul = 1, fcMul = 1, durJ = 0, attM = 1, relM = 1, offJ = 0, famC = 0, seat = null, driftV = base ? 0 : e.solo ? 1 : 1.6, driftHz = 0;
        let gFrom = e.gFrom, gMs = e.gMs || 0, gAt = 0, slTo = 0, slAt = 0, slMs = 0;
        const E = e.ens ? e.ens.E : null, q = E ? e.ens.scale : 0, qc = E ? e.ens.tune : 0;
        if (E) {
          const S = e.ens.S, alone = e.solo || P.hit, g = () => gauss(r), pt = seatOf(e.inst, -1, 0);
          seat = seatOf(e.inst, li, d);
          lag = alone ? 0 : 0.001 * E.seat * S * (0.7 * seat.t + 0.7 * g());
          // whoever finds the pitch on each note misses on each note; a key, a bar or a drum was tuned beforehand and keeps one small error
          det = P.hit ? qc * (E.keyTune || 0) * seatOf(e.inst, 'k' + e.m, 0).c : e.solo ? 0.7 * qc * E.noteTune * g() : qc * (E.tune * seat.c + E.noteTune * g()) * (GROUP_REC.has(k) && !l.one ? 0.6 : 1);
          famC = P.hit ? 0 : qc * (E.bias + 1.5 * pt.c);
          aMul = Math.pow(10, q * E.lvl * ((alone ? 0 : 0.6 * seat.l) + 0.8 * g()) / 20);
          fcMul = clamp(1 + q * (0.08 * seat.br + (E.strike ? 0.1 : 0.04) * g()), 0.7, 1.3);
          if (!P.hit) { durJ = 0.0012 * E.seat * S * g(); attM = clamp(1 + 0.25 * q * g(), 0.7, 1.5); relM = clamp(1 + 0.25 * q * g(), 0.7, 1.5); offJ = alone ? 0 : (e.art === 'long' || e.art === 'leg' ? 0.03 : 0.006) * r() * Math.min(1, q); }
          if (!base) { driftV = qc * E.drift * (e.solo ? 0.7 : 1); driftHz = 0.18 + 0.5 * seat.hz; }
          // the players of a section do not change note together: each has their own moment, and only some slide
          const slides = q => q.share && (seat.hz + 0.618 * Math.floor(q.xb * 4)) % 1 < q.share;
          if (e.joinTo && slides(e.joinTo)) { slTo = e.joinTo.iv; slMs = e.joinTo.T * (0.8 + 0.4 * r()); slAt = Math.max(0, e.joinTo.at - lag + (e.pre || 0)); }
          if (e.joinFrom && e.gFrom === undefined) {
            const J = e.joinFrom;
            if (J.T && J.iv && slides(J)) { gFrom = e.m - J.iv; gMs = J.T * (0.8 + 0.4 * r()); gAt = Math.max(0, e.pre - gMs / 2); }
            else if (J.iv && J.settle) { gFrom = e.m - Math.sign(J.iv) * q * J.settle * (0.6 + 0.8 * r()) / 100; gMs = e.pre + 0.05; }
          }
          if (e.joinTo || e.joinFrom) durJ *= 0.5;
        }
        let fc;
        // a recording keeps its own top; only playing softly darkens it. Brass changes most with force, as it does in the air
        if (fam === 'str') fc = 3000 + 15000 * Math.pow(v, 1.2);
        else if (fam === 'ww') fc = 6000 + 14000 * Math.pow(v, 1.2);
        else if (fam === 'br') fc = 1800 + 13000 * Math.pow(v, 1.7);
        else if (fam === 'vo') fc = 3600 + 15000 * Math.pow(v, 1.2);
        else fc = 6000 + 14000 * v;
        if (k === 'bd' || k === 'tim') fc = Math.min(fc, 7000);
        if (e.sord) fc *= 0.55;
        fc *= air * fcMul;
        // with real layers the recording does the darkening: the filter stays where v = 1 has it
        const dyn = E && e.ens.layers && !base, fcD = dyn ? (fam === 'str' ? 18000 : fam === 'ww' ? 20000 : fam === 'br' ? 14800 : fam === 'vo' ? 18600 : 20000) * (e.sord ? 0.55 : 1) * air * fcMul : 0;
        const vd = VIB[k] || (e.vibrato ? [e.vibrato.depth, e.vibrato.rate] : null), vibOn = e.vibOn && vd && !base;
        const send = fam === 'str' ? 0.3 + 0.25 * P.d : fam === 'ww' ? 0.42 : fam === 'br' ? 0.5 : fam === 'pl' ? 0.42 : 0.46;
        const miss = E ? (E.strike ? q * E.strike * gauss(r) : 0) : base ? (k === 'tim' ? 0 : (r() - 0.5) * 6) : (r() - 0.5) * (e.solo ? 1 : 2);
        out.push({
          k, t: Math.max(0, e.t + lag + delay - (e.pre || 0)), m: e.m, a: A0 * norm * l.g * dist * aMul, dur: Math.max(0.03, e.dur + durJ + (e.pre || 0)), rel: e.rel * relM, att: e.att * attM, off: base ? 0 : E && e.joinFrom ? 0.004 * d + offJ : e.offKey ? (offs ? offs[e.offKey] : 0) + 0.004 * d + offJ : 0, steady: !!(E && e.joinFrom) && !base,
          cents: det + famC + (e.cents || 0) + miss, rr: d + (e.rr || 0) + (E && SHARED_REC.has(k) ? TAKE[e.inst] || 0 : 0), ph: (e.ph + 0.31 * (d + 1) + 0.17 * li) % 1, gl, gr, dl: pan > 0 ? itd : 0, dr: pan < 0 ? itd : 0,
          wa: 0.75, wb: 0.25, send, fc, swell: e.swell || 0, acc: base ? 0 : e.acc, bright: e.bright || 0, noise: d === 0 && li <= 1 && !base ? (e.noise || 0) * (0.6 + 0.8 * v) : 0, trem: e.trem || 0,
          dv: dyn ? v : undefined, dj: d, dn: nd, du: e.ph, fcD, offK: e.offKey, decay: base && DECAY[k] ? DECAY[k](e.m) : 0, gFrom, gMs, gAt, slTo, slAt, slMs, fall: e.fall || 0, fallMs: e.fallMs || 0, air: li === 0 && d === 0 ? e.air || 0 : 0, airLead: e.airLead ?? 0.09, drift: driftV, driftHz,
          vib: vibOn ? { delay: (e.vibrato && e.vibrato.delay) ?? (E && e.joinFrom ? e.pre + 0.04 + 0.06 * r() : (e.solo ? 0.24 : 0.2) + 0.12 * r()), ramp: (e.vibrato && e.vibrato.ramp) ?? (E && e.joinFrom ? 0.12 : e.solo ? 0.45 : 0.35), rate: (e.vibrato ? e.vibrato.rate : vd[1]) * (E ? 1 + q * E.vibRate * seat.rate + 0.02 * gauss(r) : 1 + 0.08 * (r() - 0.5)), depth: (e.vibrato ? e.vibrato.depth : vd[0]) * (E ? Math.max(0.4, 1 + q * E.vibDepth * seat.depth + 0.08 * gauss(r)) : 0.75 + 0.5 * r()) * (e.solo ? 1 : 0.8) } : null,
        });
      }
    });
  }
  return out;
}

// =====================================================================================================================
// Part 3: the sound. Self-contained: its source runs in Web Workers, one per group of parts, and one for the hall.
// =====================================================================================================================
function orchWorker(scope, base) {
  'use strict';
  const SR = 44100, BANK = {};
  const smooth01 = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const cubic = (x, k, f) => { const a0 = x[k - 1], a1 = x[k], a2 = x[k + 1], a3 = x[k + 2]; return (((0.5 * (a3 - a0) + 1.5 * (a1 - a2)) * f + (a0 - 2.5 * a1 + 2 * a2 - 0.5 * a3)) * f + 0.5 * (a2 - a0)) * f + a1; };
  function rng32(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  // plan.retune: where a recording really sounds (manifest columns pitch, and pitch0 for a note under half a second) instead of root - tune/100, which YIN read
  // up to 20 cents off above F5 (references/timbres.md). A bowed recording is flattened to its own median at load, so it takes the sustain's pitch. Without the columns, tune
  const FLAT = new Set(['vn', 'va', 'vc']);
  const sounds = (e, s) => (e && e.rt && s.pitch !== undefined ? (e.dur < 0.5 && !FLAT.has(e.k.replace('~', '')) ? s.pitch0 : s.pitch) : null);
  // desks take neighbouring recordings, so the players of a section are different takes and not one take detuned
  const pick = (list, m, rr, e) => {
    const c = list.map(s => { const p = sounds(e, s); return { s, d: Math.abs(m - (p === null ? s.root - s.tune / 100 : p)) }; }).sort((a, z) => a.d - z.d || a.s.root - z.s.root);
    const alt = c.filter(q => q.d <= 3.2);
    return (alt.length ? alt[rr % alt.length] : c[0]).s;
  };
  function pianoVoice(e, L, R, S, n) {
    const st = base.pianoNote(e, BANK.pf), off = Math.round(e.t * SR), m = Math.min(st.L.length, n - off), w = e.width, sd = e.send * 0.5, gl = e.gl, gr = e.gr;
    for (let i = 0; i < m; i++) { const a = st.L[i], b = st.R[i], mid = 0.5 * (a + b), sid = 0.5 * (a - b) * w, ol = (mid + sid) * gl, or = (mid - sid) * gr; L[off + i] += ol; R[off + i] += or; S[off + i] += (ol + or) * sd; }
  }
  // The layers of a key, softest first, on a log scale of v (a layer sits where its level does). Two recordings of one pitch held together cancel or add depending on their phase: a soft clarinet is nearly one sine, and a crossfade
  // moved it by −10 to +4 dB. So the players of a section each play one recording: the share of them on the brighter layer follows v, and which ones changes from note to note. A part of one player crossfades, at equal power.
  const dynOf = {};
  const dynLayers = k => dynOf[k] || (dynOf[k] = [...new Set(BANK[k].map(s => s.dynV))].sort((a, z) => a - z).map(dv => ({ dv, list: BANK[k].filter(s => s.dynV === dv) })));
  function dynMix(e) {
    const D = dynLayers(e.k), v = e.dv;
    if (v <= D[0].dv) return [[D[0].list, 1]];
    if (v >= D[D.length - 1].dv) return [[D[D.length - 1].list, 1]];
    let i = 0; while (v > D[i + 1].dv) i++;
    const x = Math.log(v / D[i].dv) / Math.log(D[i + 1].dv / D[i].dv);
    if (e.dn > 1) return [[(((e.dj + 7.3 * e.du) % e.dn) / e.dn < x ? D[i + 1] : D[i]).list, 1]];
    const a = Math.cos(x * Math.PI / 2), b = Math.sin(x * Math.PI / 2);
    return a < 0.03 ? [[D[i + 1].list, 1]] : b < 0.03 ? [[D[i].list, 1]] : [[D[i].list, a], [D[i + 1].list, b]];
  }
  const DYN_ON_OLD = { bn: 0.024, cb: 0.12, cl: 0.02, fl: 0.032, hns: 0.028, ob: 0.04, tb: 0.028, tp: 0.004, tu: 0.018, va: 0.064, vc: 0.138, vn: 0.1 }, DYN_BOWED = new Set(['vn', 'va', 'vc', 'cb']);
  function voice(e, L, R, S, n) {
    if (e.piano) return pianoVoice(e, L, R, S, n);
    const list = BANK[e.k];
    if (!list || !list.length) throw new Error(`samples for '${e.k}' not loaded`);
    if (e.k.endsWith('~')) {
      dynMix(e).forEach(([ls, w], i) => play(i ? Object.assign({}, e, { noise: 0, air: 0 }) : e, pick(ls, e.m, e.rr, e), w, L, R, S, n));
      return;
    }
    play(e, pick(list, e.m, e.rr, e), 1, L, R, S, n);
  }
  function play(e, s, w, L, R, S, n) {
    const xl = s.L, xr = s.R, st = !!xr, N = xl.length;
    // a recording that takes longer to speak than the old one: a bow is started further in, a breath starts a little early and the rest further in. A held note keeps its slow start
    let early = 0, into = 0;
    if (s.on !== undefined && !e.steady && (e.offK === 's' || e.offK === 'l')) {
      const k0 = e.k.slice(0, -1), extra = Math.max(0, s.on - (DYN_ON_OLD[k0] || 0));
      early = DYN_BOWED.has(k0) ? 0 : Math.min(extra, 0.04, e.t);
      into = extra - early;
    }
    const off0 = Math.round((e.t - early) * SR), oL = off0 + (e.dl | 0), oR = off0 + (e.dr | 0);
    const P0 = sounds(e, s), base0 = (P0 === null ? (e.m - s.root) * 100 + s.tune : (e.m - P0) * 100) + (e.cents || 0), ratio0 = Math.pow(2, base0 / 1200);
    const X = Math.round(0.05 * SR), E = N - Math.round(0.08 * SR);
    const kLoops = s.loopLen > 0 ? Math.floor((E - s.loopStart - 0.06 * SR) / s.loopLen) : 0, J = kLoops >= 1 ? kLoops * s.loopLen : 0;
    let p = Math.max(1, ((e.off || 0) + into + (e.steady ? s.steady || 0 : 0)) * SR), q = -1, xf = 0;
    const dur = e.dur + early, rel = Math.max(0.02, e.rel), att = Math.max(0.001, e.att);
    let total = Math.min(Math.ceil((dur + rel) * SR), n - Math.max(oL, oR) - 1);
    if (!J) total = Math.min(total, Math.floor((N - 4 - p) / ratio0));
    if (total <= 8) return;
    const tEnd = total / SR, gl = e.gl, gr = e.gr, wa = st ? e.wa : 1, wb = st ? e.wb : 0, sd = e.send * 0.5, amp = e.a * s.gain * w;
    const swell = e.swell || 0, acc = e.acc || 0, bright = e.bright || 0, decay = e.decay || 0, trem = e.trem || 0, vb = e.vib, drift = e.drift || 0, gMs = e.gMs || 0, gAt = e.gAt || 0, slTo = e.slTo || 0, ph = e.ph;
    let z1 = 0, z2 = 0, y1 = 0, y2 = 0, gP = 0, vphi = 6.2832 * ((ph * 3.7) % 1), i = 0, stop = false;
    const BL = 32;
    while (i < total && !stop) {
      const t = i / SR, end = Math.min(total, i + BL);
      let g = t < att ? 0.5 - 0.5 * Math.cos(Math.PI * t / att) : 1, db = 0;
      if (swell) { const u = Math.min(1, t / dur); db = swell * (Math.sin(Math.PI * (u < 0.4 ? 0.5 * u / 0.4 : 0.5 + 0.5 * (u - 0.4) / 0.6)) - 0.2); g *= Math.pow(10, db / 20); }
      if (acc) g *= 1 + acc * Math.exp(-t / 0.045);
      if (decay) g *= Math.exp(-t / decay);
      if (trem) g *= 1 - 0.36 * (0.5 + 0.5 * Math.sin(6.2832 * trem * (1 + 0.1 * ph) * t + ph * 40));
      if (t > dur) g *= 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, (t - dur) / rel));
      if (tEnd - t < 0.012) g *= Math.max(0, (tEnd - t) / 0.012);
      let c = base0;
      if (gMs && t < gMs + gAt) c += (e.gFrom - e.m) * 100 * (1 - smooth01((t - gAt) / gMs));
      if (slTo && t > e.slAt) c += slTo * 100 * smooth01((t - e.slAt) / e.slMs);
      if (e.fall && t > dur - e.fallMs) c += e.fall * 100 * smooth01((t - (dur - e.fallMs)) / Math.max(0.01, e.fallMs));
      if (vb) { vphi += 6.2832 * vb.rate * BL / SR; c += vb.depth * smooth01((t - vb.delay) / vb.ramp) * Math.sin(vphi); }
      if (drift) c += drift * (e.driftHz ? Math.sin(6.2832 * e.driftHz * t + ph * 17) + 0.6 * Math.sin(6.2832 * 2.37 * e.driftHz * t + ph * 29) : Math.sin(6.2832 * 0.31 * t + ph * 17));
      const r = Math.pow(2, c / 1200);
      let fc = e.fc * (1 + bright * Math.exp(-t / 0.05));
      if (db) fc *= Math.pow(10, db / 26);
      if (fc > 19000) fc = 19000;
      const w = 6.2832 * fc / SR, a = w / (1 + w), dg = (g * amp - gP) / (end - i);
      for (; i < end; i++) {
        if (q < 0 && J > 0 && p >= E - X * r) { q = p - J; xf = 0; }
        if (p + 3 >= N || (q >= 0 && q + 3 >= N)) { stop = true; break; }
        const k = Math.floor(p), f = p - k;
        let yl = cubic(xl, k, f), yr = st ? cubic(xr, k, f) : yl;
        if (q >= 0) { const kq = Math.floor(q), fq = q - kq, wx = xf / X, zl = cubic(xl, kq, fq), zr = st ? cubic(xr, kq, fq) : zl; yl += (zl - yl) * wx; yr += (zr - yr) * wx; }
        const ml = wa * yl + wb * yr, mr = wb * yl + wa * yr;
        z1 += a * (ml - z1); z2 += a * (z1 - z2); y1 += a * (mr - y1); y2 += a * (y1 - y2);
        gP += dg;
        const ol = z2 * gP * gl, or = y2 * gP * gr;
        L[oL + i] += ol; R[oR + i] += or; S[off0 + i] += (ol + or) * sd;
        p += r;
        if (q >= 0) { q += r; if (++xf >= X) { p = q; q = -1; } }
      }
    }
    if (e.air) {   // the air in the note: a band of noise that starts a breath before it and follows its shape ("on each note you hear the exhale")
      const lead = Math.round(e.airLead * SR), f0 = 440 * Math.pow(2, (e.m - 69) / 12), hi = Math.min(9000, Math.max(2500, f0 * 8)), lo = Math.max(500, f0 * 1.5), aN = 1 - Math.exp(-6.2832 * hi / SR), aH = 1 - Math.exp(-6.2832 * lo / SR);
      const nr = rng32(Math.floor(ph * 7e5) + 3), m = Math.min(total + lead, n - Math.max(oL, oR) - 1 + lead), level = e.air * e.a * 0.5;
      let nl = 0, nh = 0;
      for (let j = 0; j < m; j++) {
        const w0 = nr() * 2 - 1; nl += aN * (w0 - nl); nh += aH * (nl - nh);
        const tt = (j - lead) / SR;
        let g = tt < 0 ? 0.55 * smooth01(j / Math.max(1, lead)) : tt < att ? 0.55 + 0.45 * smooth01(tt / att) : 1;
        if (tt > dur) g *= 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, (tt - dur) / rel));
        const y = level * g * (nl - nh), iL = oL + j - lead, iR = oR + j - lead, iS = off0 + j - lead;
        if (iL >= 0) L[iL] += y * gl;
        if (iR >= 0) R[iR] += y * gr;
        if (iS >= 0) S[iS] += y * (gl + gr) * sd;
      }
    }
    if (e.noise) {   // the bow biting the string
      const nr = rng32(Math.floor(ph * 9e5) | 0), m = Math.min(total, Math.floor(0.03 * SR)), aN = 0.27, aH = 0.07, nA = e.noise * e.a * 0.42;
      let nl = 0, nh = 0;
      for (let j = 0; j < m; j++) { const w0 = nr() * 2 - 1; nl += aN * (w0 - nl); nh += aH * (nl - nh); const y = nA * (nl - nh) * Math.exp(-j / (0.011 * SR)); L[oL + j] += y * gl; R[oR + j] += y * gr; S[off0 + j] += y * (gl + gr) * sd; }
    }
  }
  // early reflections from the walls: a part further back reaches the side walls sooner relative to its direct sound
  function early(L, R, S, zone, n) {
    if (!zone) return;
    const d = zone.d || 0.3, x = zone.x || 0;
    const taps = [[0.011, -0.5], [0.017, 0.55], [0.023, -0.42], [0.031, 0.45], [0.041, -0.34], [0.053, 0.32], [0.067, -0.24], [0.083, 0.2]];
    for (const [ts, gn] of taps) {
      const dl = Math.round((ts * (1 - 0.25 * d)) * SR), side = gn < 0 ? L : R, side2 = gn < 0 ? R : L, wgt = Math.abs(gn) * (1 + (gn < 0 ? -x : x) * 0.35) * (0.8 + 0.5 * d);
      for (let i = dl; i < n; i++) { const v = S[i - dl]; if (v) { side[i] += v * wgt; side2[i] += v * wgt * 0.25; } }
    }
  }
  // the hall's late sound: decorrelated noise per ear, each band decaying at its own rate (highs die first), convolved by FFT
  function hallIR(rt, seed) {
    const len = Math.min(131072 - 2048, Math.ceil(rt * 1.3 * SR)), bands = [[rt * 1.08], [rt], [rt * 0.72], [rt * 0.42]], ch = [];
    const pre = Math.round(0.018 * SR);
    for (let c = 0; c < 2; c++) {
      const r = rng32(seed + c * 7919), h = new Float64Array(len);
      let a = 0, b = 0, d = 0;
      const k0 = 1 - Math.exp(-6.2832 * 350 / SR), k1 = 1 - Math.exp(-6.2832 * 2000 / SR), k2 = 1 - Math.exp(-6.2832 * 6000 / SR);
      const e0 = Math.exp(-6.91 / (bands[0][0] * SR)), e1 = Math.exp(-6.91 / (bands[1][0] * SR)), e2 = Math.exp(-6.91 / (bands[2][0] * SR)), e3 = Math.exp(-6.91 / (bands[3][0] * SR));
      let g0 = 0.8, g1 = 1, g2 = 0.85, g3 = 0.5;
      for (let i = 0; i < len - pre; i++) {
        const w = r() * 2 - 1;
        a += k0 * (w - a); b += k1 * (w - b); d += k2 * (w - d);
        const fade = i < 0.03 * SR ? i / (0.03 * SR) : 1;
        h[i + pre] = fade * (g0 * a + g1 * (b - a) + g2 * (d - b) + g3 * (w - d));
        g0 *= e0; g1 *= e1; g2 *= e2; g3 *= e3;
      }
      let en = 0; for (let i = 0; i < len; i++) en += h[i] * h[i];
      const nm = 1 / Math.sqrt(en); for (let i = 0; i < len; i++) h[i] *= nm;
      ch.push(h);
    }
    return ch;
  }
  // A hall from its geometry. Image sources give the early sound (Allen & Berkley 1979), each wall taking its share and
  // each bounce a little more top; the rest is decorrelated noise with a decay per band. The two are mixed so that the
  // energy before and after 80 ms follows Barron & Lee's (1988) formula for this volume, RT and distance.
  function hallImpulse(H, seed) {
    const c = 343, len = Math.min((H.long ? 524288 : 131072) - 2048, Math.ceil(H.rt * 1.5 * SR)), [Lx, Ly, Lz] = H.dim, [sx, sy, sz] = H.src, [rx, ry, rz] = H.rcv, B = H.beta;
    const d0 = Math.hypot(sx - rx, sy - ry, sz - rz), ord = H.order || 4, r = rng32(seed + 17);
    const bins = [0, 1, 2].map(() => [new Float64Array(len), new Float64Array(len)]);
    const axis = (s, L, n) => { const out = []; for (let k = -n; k <= n; k++) for (const q of [0, 1]) { const b0 = Math.abs(k - q), b1 = Math.abs(k); if (b0 + b1 <= n) out.push({ p: 2 * k * L + (q ? -s : s), b0, b1 }); } return out; };
    const X = axis(sx, Lx, ord), Y = axis(sy, Ly, ord), Z = axis(sz, Lz, ord);
    let taps = 0, first = Infinity;
    for (const a of X) for (const b of Y) for (const d of Z) {
      const o = a.b0 + a.b1 + b.b0 + b.b1 + d.b0 + d.b1;
      if (!o || o > ord) continue;
      const dx = a.p - rx, dy = b.p - ry, dz = d.p - rz, dist = Math.hypot(dx, dy, dz), tau = (dist - d0) / c;
      if (tau < 0.008 || tau > 0.16) continue;               // a reflection under 8 ms would only comb-filter; the seats have absorbed it
      const g = (d0 / dist) * Math.pow(B.x0, a.b0) * Math.pow(B.x1, a.b1) * Math.pow(B.y0, b.b0) * Math.pow(B.y1, b.b1) * Math.pow(B.z0, d.b0) * Math.pow(B.z1, d.b1) * (dy > 0 ? 0.75 : 1);
      const sin = dx / dist, gL = Math.sqrt(0.5 * (1 - 0.9 * sin)), gR = Math.sqrt(0.5 * (1 + 0.9 * sin)), itd = 0.00066 * sin * SR, bin = bins[Math.min(2, o - 1)];
      const parts = o === 1 ? 1 : 4;                          // plaster and balconies scatter what has bounced more than once
      for (let q = 0; q < parts; q++) {
        const jit = parts > 1 ? (r() - 0.5) * 0.004 * SR : 0, at = Math.round(tau * SR + jit), w = g / Math.sqrt(parts) * (q % 2 && parts > 1 ? -1 : 1);
        const iL = at + (itd > 0 ? Math.round(itd) : 0), iR = at + (itd < 0 ? Math.round(-itd) : 0);
        if (iL < len) bin[0][iL] += w * gL;
        if (iR < len) bin[1][iR] += w * gR;
      }
      if (tau < first) first = tau;
      taps++;
    }
    const early = [new Float64Array(len), new Float64Array(len)];
    bins.forEach((bin, bi) => { const al = 1 - Math.exp(-6.2832 * [14000, 8000, 4800][bi] / SR); for (let ch = 0; ch < 2; ch++) { let z = 0; for (let i = 0; i < len; i++) { z += al * (bin[ch][i] - z); early[ch][i] += z; } } });
    const i80 = Math.round(0.08 * SR), band = H.bands || [1.15, 1, 0.82, 0.5], pre = Math.round(0.02 * SR), ir = [];
    let Ee = 0, Le = 0, Ll = 0;
    for (let i = 0; i < i80; i++) Ee += early[0][i] ** 2 + early[1][i] ** 2;
    for (let i = i80; i < len; i++) Ee += 0;
    const late = [];
    for (let ch = 0; ch < 2; ch++) {
      const nr = rng32(seed + ch * 7919), h = new Float64Array(len);
      let a = 0, b = 0, d = 0;
      const k0 = 1 - Math.exp(-6.2832 * 350 / SR), k1 = 1 - Math.exp(-6.2832 * 2000 / SR), k2 = 1 - Math.exp(-6.2832 * 6000 / SR);
      const e = band.map(q => Math.exp(-6.91 / (q * H.rt * SR)));
      let g0 = 0.9, g1 = 1, g2 = 0.9, g3 = 0.6;
      const tailFrom = len - Math.round(0.25 * SR);
      for (let i = pre; i < len; i++) {
        const w = nr() * 2 - 1;
        a += k0 * (w - a); b += k1 * (w - b); d += k2 * (w - d);
        const fade = Math.min(1, (i - pre) / (0.06 * SR)) * (i > tailFrom ? (len - i) / (len - tailFrom) : 1);
        h[i] = fade * (g0 * a + g1 * (b - a) + g2 * (d - b) + g3 * (w - d));
        g0 *= e[0]; g1 *= e[1]; g2 *= e[2]; g3 *= e[3];
      }
      late.push(h);
      for (let i = 0; i < len; i++) { if (i < i80) Le += h[i] * h[i]; else Ll += h[i] * h[i]; }
    }
    // Barron & Lee: early and late energy relative to the room term; only their ratio is used here
    const dist = d0, T = H.rt, V = Lx * Ly * Lz, decay = Math.exp(-0.04 * dist / T), lateTerm = decay * Math.exp(-1.11 / T), earlyTerm = decay * (1 - Math.exp(-1.11 / T)), share = earlyTerm / lateTerm;
    const k2n = Ee / Math.max(1e-9, share * Ll - Le), kN = Math.sqrt(Math.max(0, k2n));
    let en = 0;
    for (let ch = 0; ch < 2; ch++) { const h = new Float64Array(len); for (let i = 0; i < len; i++) { h[i] = early[ch][i] + kN * late[ch][i]; en += h[i] * h[i]; } ir.push(h); }
    const nm = 1 / Math.sqrt(en);
    for (const h of ir) for (let i = 0; i < len; i++) h[i] *= nm;
    return { ir, info: { taps, itdg_ms: +(first * 1000).toFixed(1), distance_m: +d0.toFixed(1), volume_m3: Math.round(V), barronEarlyToLate_dB: +(10 * Math.log10(share)).toFixed(1) } };
  }
  // what the impulse response really does: Schroeder's integral per band, and clarity with the direct sound at the set ratio
  function irStats(ir, ratioDb) {
    const n = ir[0].length, bandRT = (lo, hi) => {
      const x = new Float32Array(n);
      for (let i = 0; i < n; i++) x[i] = ir[0][i] + ir[1][i];
      base.biquad(x, 'hp', lo, 0.707); base.biquad(x, 'lp', hi, 0.707);
      const E = new Float64Array(n); let s = 0;
      for (let i = n - 1; i >= 0; i--) { s += x[i] * x[i]; E[i] = s; }
      const at = db => { const th = E[0] * Math.pow(10, db / 10); let i = 0; while (i < n - 1 && E[i] > th) i++; return i / SR; };
      return { edt: +(6 * at(-10)).toFixed(2), t20: +(3 * (at(-25) - at(-5))).toFixed(2) };
    };
    const mid = bandRT(500, 1000), low = bandRT(125, 250), high = bandRT(4000, 8000), i80 = Math.round(0.08 * SR);
    let e80 = 0, tot = 0;
    for (let i = 0; i < n; i++) { const q = ir[0][i] ** 2 + ir[1][i] ** 2; tot += q; if (i < i80) e80 += q; }
    const wet = Math.pow(10, ratioDb / 10), C80 = 10 * Math.log10((1 + wet * e80 / tot) / (wet * (1 - e80 / tot)));
    let lr = 0, ll = 0, rr = 0;
    for (let i = 0; i < i80; i++) { lr += ir[0][i] * ir[1][i]; ll += ir[0][i] ** 2; rr += ir[1][i] ** 2; }
    const direct = 1 / (wet * e80 / tot) * (ll + rr) / 2, iacc = (direct + lr) / (direct + Math.sqrt(ll * rr));
    return { rt_mid: mid.t20, edt_mid: mid.edt, rt_low: low.t20, rt_high: high.t20, bassRatio: +(low.t20 / mid.t20).toFixed(2), c80_dB: +C80.toFixed(1), iaccEarly: +iacc.toFixed(2), wetRatio_dB: ratioDb };
  }
  function fft(re, im, inv) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = 2 * Math.PI / len * (inv ? 1 : -1), half = len >> 1, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let j = 0; j < half; j++) {
          const a = i + j, b = a + half, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
    if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
  // mono send through a stereo impulse response. One forward and one inverse transform per block: the two ears ride on
  // the real and imaginary parts of the same inverse transform.
  function convolve(S, irL, irR, n, onP) {
    let M = 262144; while (M < 2 * irL.length) M *= 2;   // a long hall needs a longer block; the short ones are unchanged
    const B = M / 2, hLr = new Float64Array(M), hLi = new Float64Array(M), hRr = new Float64Array(M), hRi = new Float64Array(M);
    hLr.set(irL); hRr.set(irR); fft(hLr, hLi, false); fft(hRr, hRi, false);
    const oL = new Float32Array(n), oR = new Float32Array(n), xr = new Float64Array(M), xi = new Float64Array(M);
    for (let b0 = 0; b0 < n; b0 += B) {
      xr.fill(0); xi.fill(0);
      const m = Math.min(B, n - b0);
      for (let i = 0; i < m; i++) xr[i] = S[b0 + i];
      fft(xr, xi, false);
      for (let i = 0; i < M; i++) {
        const ar = xr[i], ai = xi[i], lr = ar * hLr[i] - ai * hLi[i], li = ar * hLi[i] + ai * hLr[i], rr = ar * hRr[i] - ai * hRi[i], ri = ar * hRi[i] + ai * hRr[i];
        xr[i] = lr - ri; xi[i] = li + rr;   // L + i·R
      }
      fft(xr, xi, true);
      for (let i = 0; i < M && b0 + i < n; i++) { oL[b0 + i] += xr[i]; oR[b0 + i] += xi[i]; }
      if (onP) onP(b0 / n);
    }
    return [oL, oR];
  }
  // a gentle peak limiter: only transients above the ceiling are held down; section levels stay as composed
  function limit(L, R, ceil) {
    const n = L.length, look = Math.round(0.004 * SR), relC = Math.exp(-1 / (0.14 * SR)), atkC = Math.exp(-1 / (0.0015 * SR));
    const need = new Float32Array(n);
    for (let i = 0; i < n; i++) { const a = Math.max(Math.abs(L[i]), Math.abs(R[i])); need[i] = a > ceil ? ceil / a : 1; }
    // minimum over the look-ahead window (simple backward spreading)
    let run = 1, hold = 0;
    for (let i = n - 1; i >= 0; i--) { if (need[i] <= run) { run = need[i]; hold = look; } else if (hold > 0) hold--; else run = 1; need[i] = run; }
    let g = 1, active = 0, minG = 1;
    for (let i = 0; i < n; i++) { const tg = need[i]; g = tg < g ? atkC * g + (1 - atkC) * tg : relC * g + (1 - relC) * tg; if (g < 0.995) active++; if (g < minG) minG = g; L[i] *= g; R[i] *= g; }
    return { reducedFraction: +(active / n).toFixed(4), maxReduction_dB: +(-20 * Math.log10(minG)).toFixed(2) };
  }
  function master(d) {
    const { L, R, S, n, opts } = d, o = opts || {}, rv = o.reverb || {};
    const post = (p) => scope.postMessage({ type: 'progress', p });
    // keep the bass out of the hall's tail
    const aH = 1 - Math.exp(-6.2832 * (rv.hall ? rv.hall.lowCut || 70 : 180) / SR); let hs = 0;
    for (let i = 0; i < n; i++) { hs += aH * (S[i] - hs); S[i] -= hs; }
    const built = rv.hall ? hallImpulse(rv.hall, 4242) : null, [irL, irR] = built ? built.ir : hallIR(rv.rt || 2.0, 4242);
    const [wL, wR] = convolve(S, irL, irR, n, p => post(0.5 * p));
    let gW = Math.pow(10, (rv.wetDb ?? -3) / 20);
    let dryE = 0, wetE = 0;
    for (let i = 0; i < n; i += 7) { dryE += L[i] * L[i] + R[i] * R[i]; wetE += wL[i] * wL[i] + wR[i] * wR[i]; }
    if (built) gW = Math.pow(10, (rv.hall.ratioDb ?? -4) / 20) * Math.sqrt(dryE / Math.max(1e-20, wetE));
    const hallStats = built ? Object.assign(built.info, irStats(built.ir, rv.hall.ratioDb ?? -4)) : undefined;
    for (let i = 0; i < n; i++) { L[i] += wL[i] * gW; R[i] += wR[i] * gW; }
    const wetRatio_dB = +(10 * Math.log10((wetE * gW * gW + 1e-20) / (dryE + 1e-20))).toFixed(1);
    post(0.6);
    if (o.phone !== false) { base.phoneChain(L, R, n); if (o.presence) { base.biquad(L, 'peak', 3200, 0.7, o.presence); base.biquad(R, 'peak', 3200, 0.7, o.presence); } }
    post(0.8);
    let peak = 1e-9; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    if (o.raw) return { L, R, stats: { seconds: +(n / SR).toFixed(2), peak, wetRatio_dB, hall: hallStats } };
    let lim = null;
    if ((o.limitDb ?? 2.5) > 0) { lim = limit(L, R, peak * Math.pow(10, -(o.limitDb ?? 2.5) / 20)); peak = 1e-9; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); }
    const g = (o.peak || 0.84) / peak, fadeN = Math.floor(2.5 * SR);
    let nan = 0;
    for (let i = 0; i < n; i++) { const f = i > n - fadeN ? Math.pow((n - i) / fadeN, 2) : 1; L[i] *= g * f; R[i] *= g * f; if (L[i] !== L[i] || R[i] !== R[i]) nan++; }
    return { L, R, stats: { seconds: +(n / SR).toFixed(2), nan, gain: g, wetRatio_dB, limiter: lim, hall: hallStats } };
  }
  scope.onmessage = ev => {
    const d = ev.data;
    try {
      if (d.type === 'bank') { Object.assign(BANK, d.bank); scope.postMessage({ type: 'bankok' }); return; }
      if (d.type === 'voices') {
        const n = d.n, L = new Float32Array(n), R = new Float32Array(n), S = new Float32Array(n), V = d.voices;
        for (let i = 0; i < V.length; i++) { voice(V[i], L, R, S, n); if (i % 200 === 0) scope.postMessage({ type: 'progress', p: i / V.length }); }
        early(L, R, S, d.zone, n);
        scope.postMessage({ type: 'done', L, R, S }, [L.buffer, R.buffer, S.buffer]);
        return;
      }
      if (d.type === 'master') { const out = master(d); scope.postMessage({ type: 'done', L: out.L, R: out.R, stats: out.stats }, [out.L.buffer, out.R.buffer]); }
    } catch (err) { scope.postMessage({ type: 'error', message: String(err && err.stack || err) }); }
  };
}

const GROUPS = [
  { parts: ['v1'], zone: { x: -0.62, d: 0.12 } }, { parts: ['v2'], zone: { x: -0.28, d: 0.26 } }, { parts: ['vl'], zone: { x: 0.2, d: 0.26 } }, { parts: ['vc', 'cb'], zone: { x: 0.6, d: 0.25 } },
  { parts: ['fl', 'pc', 'ob', 'eh'], zone: { x: 0, d: 0.52 } }, { parts: ['cl', 'bn'], zone: { x: 0, d: 0.64 } }, { parts: ['hn', 'tp'], zone: { x: -0.2, d: 0.8 } }, { parts: ['tb', 'tu'], zone: { x: 0.4, d: 0.86 } },
  { parts: ['tim', 'gl', 'xy', 'sn', 'bd', 'cr', 'sp', 'tri', 'tm', 'hp', 'ce'], zone: { x: 0, d: 0.9 } },
  { parts: ['so', 'al'], zone: { x: -0.28, d: 1 } }, { parts: ['te', 'ba'], zone: { x: 0.28, d: 1 } },
  { parts: ['pf'], zone: { x: -0.06, d: 0.03 } }, { parts: [], zone: { x: -0.06, d: 0.03 } }, { parts: [], zone: { x: -0.06, d: 0.03 } },   // the piano's notes shared by three workers
  { parts: ['org', 'rog'], zone: { x: 0, d: 0.95 } }, { parts: ['pan', 'shk', 'whi', 'shn', 'wbk'], zone: { x: 0, d: 0.4 } }, { parts: ['gls', 'hal', 'wpd', 'spc'], zone: { x: 0, d: 0.9 } },
];
const SUS_NORM = 0.12, HIT_NORM = 0.2;
const BOWED_KEYS = new Set(['vn', 'va', 'vc']);
const bankMemo = new Map();
async function loadKey(k, dir, onEach) {
  if (bankMemo.has(k + dir)) return bankMemo.get(k + dir);
  const job = (async () => {
    const res = await fetch(`${dir}/manifest.tsv`);
    if (!res.ok) throw new Error(`cannot read ${dir}/manifest.tsv (${res.status}) — serve the page over http`);
    const [hdr, ...lines] = (await res.text()).trim().split('\n'), cols = hdr.split('\t');
    const rows = lines.map(l => { const r = {}; l.split('\t').forEach((v, i) => { r[cols[i]] = v; }); return r; });
    const oc = new OfflineAudioContext(2, 1, SR), out = [];
    for (const r of rows) {
      const name = /\.(m4a|mp4|wav|flac|ogg|oga|mp3)$/i.test(r.file) ? r.file : r.file + '.m4a';
      const rs = await fetch(`${dir}/${name}`);
      if (!rs.ok) throw new Error(`cannot read ${dir}/${name} (${rs.status})`);
      const buf = await oc.decodeAudioData(await rs.arrayBuffer());
      const L0 = buf.getChannelData(0), R0 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
      let s0 = 0; while (s0 < L0.length && Math.abs(L0[s0]) < 2e-4 && (!R0 || Math.abs(R0[s0]) < 2e-4)) s0++;
      s0 = Math.max(0, s0 - 24);
      let L = L0.slice(s0), R = R0 ? R0.slice(s0) : null, loopStart = Math.max(0, (+r.loopStart || 0) * SR - s0), loopLen = (+r.loopLen || 0) * SR;
      if (BOWED_KEYS.has(k)) { const f0 = 440 * Math.pow(2, (+r.root - 69) / 12 - (+r.tune) / 1200), fl = TT.flattenBowed(L, f0); L = fl.y; loopStart = fl.loopStart; loopLen = fl.loopLen; }
      const sus = loopLen > 0 && +r.seconds > 2.2 && !['hp', 'gl', 'ce', 'xy'].includes(k), a = sus ? Math.floor(0.35 * SR) : 0, nE = Math.min(L.length - a, Math.floor((sus ? 0.8 : 0.25) * SR));
      let e2 = 0; for (let i = a; i < a + nE; i++) e2 += L[i] * L[i] + (R ? R[i] * R[i] : L[i] * L[i]);
      const rms = Math.sqrt(e2 / (2 * nE)) || 1e-6;
      // how far in a recording has settled: a slur starts there, because a string already vibrating has no attack
      let steady = 0;
      if (sus) { const w = Math.floor(0.02 * SR), lim = Math.min(L.length - w, Math.floor(0.5 * SR)); steady = 0.5; for (let c = 0; c < lim; c += w >> 1) { let q = 0; for (let j = c; j < c + w; j++) q += L[j] * L[j] + (R ? R[j] * R[j] : L[j] * L[j]); if (Math.sqrt(q / (2 * w)) >= 0.9 * rms) { steady = c / SR; break; } } }
      const rec = { root: +r.root, tune: +r.tune, L, R, loopStart, loopLen, gain: (sus ? SUS_NORM : HIT_NORM) / rms, rms, steady };
      if (r.dyn) { rec.dyn = r.dyn; rec.dynV = +r.dynV; rec.on = +r.on; }
      // what plan.retune plays from: the pitch measured in the recording (scripts/pitch_measure.py), the sustain's and the first 0.45 s's; empty when two methods disagreed
      if (r.pitch) { rec.pitch = +r.pitch; rec.pitch0 = r.pitch0 ? +r.pitch0 : +r.pitch; }
      out.push(rec);
      if (onEach) onEach();
    }
    out.sort((x, z) => x.root - z.root || x.tune - z.tune);
    return out;
  })();
  bankMemo.set(k + dir, job);
  job.catch(() => bankMemo.delete(k + dir));
  return job;
}

// Dynamic layers: which keys have them in a folder (dirs.dyn), read from the manifests without loading the sound. A user who has not downloaded them has none, and nothing changes.
const dynDirs = root => Object.fromEntries(DYN_KEYS.map(k => [k, `${root}/${k}`]));
const dynSeen = {};
async function dynAvailable(dirs) {
  const on = new Set();
  await Promise.all(Object.entries(dirs || {}).map(async ([k, dir]) => {
    try {
      if (!(k in dynSeen) || dynSeen[k].dir !== dir) {
        const r = await fetch(`${dir}/manifest.tsv`);
        if (!r.ok) return;
        const [hdr, ...lines] = (await r.text()).trim().split('\n'), c = hdr.split('\t'), i = c.indexOf('dyn'), j = c.indexOf('dynV'), names = {};
        if (i < 0) return;
        for (const l of lines) { const f = l.split('\t'); names[f[i]] = +f[j]; }
        dynSeen[k] = { dir, names: Object.entries(names).sort((a, z) => a[1] - z[1]) };
      }
      on.add(k);
    } catch (e) { /* no folder: this key plays as before */ }
  }));
  return on;
}
// built when a render starts, not when the engine loads, so that parts a page adds (O.PARTS.vs and the like) are in it
const dynParts = () => Object.assign({}, PARTS, { hn: Object.assign({}, PARTS.hn, { layers: [{ k: 'hns', n: 4, g: 1, one: true }] }) });
let pool = null, poolHasBank = {};
function workerSource() { return `(${orchWorker.toString()})(self, (${TT.dspFactory.toString()})(null));`; }
function makeWorker() { return new Worker(URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }))); }
const call = (w, msg, transfer, onP) => new Promise((res, rej) => {
  w.onmessage = e => { const d = e.data; if (d.type === 'progress') { if (onP) onP(d.p); } else if (d.type === 'error') rej(new Error(d.message)); else res(d); };
  w.onerror = e => { e.preventDefault(); rej(new Error(e.message || 'worker error')); };
  w.postMessage(msg, transfer || []);
});

// perf from perform(). o: { dirs: { key: folder }, reverb: { rt, wetDb }, phone, presence (extra dB at 3.2 kHz), raw, limitDb, peak, only: event => bool, onLoad(n), onProgress(p) }
async function render(perf, o = {}) {
  const t0 = performance.now(), n = Math.ceil((perf.finalEnd + 0.5) * SR);
  const events = o.only ? perf.events.filter(e => o.only(e)) : perf.events;
  const partGroup = {}; GROUPS.forEach((g, i) => g.parts.forEach(p => { partGroup[p] = i; }));
  const perGroup = GROUPS.map(() => []), keySet = new Set();
  let nVoices = 0;
  let nPf = 0;
  const dynOn = o.dirs && o.dirs.dyn ? await dynAvailable(o.dirs.dyn) : null;
  // plan.retune (off unless true): each recording is played from the pitch measured in it, not from its tune column (see sounds() in the worker). Pieces made before stay as they were
  const retune = !!(perf.plan && perf.plan.retune), DYN_PARTS = dynOn && dynOn.has('hns') ? dynParts() : null;
  for (const e of events) {
    for (const v of toVoices([e], DYN_PARTS && e.ens && e.ens.layers ? DYN_PARTS : PARTS)) {
      if (v.dv !== undefined && dynOn && dynOn.has(v.k)) { v.k += '~'; v.fc = v.fcD; }
      if (retune && !v.piano) v.rt = 1;
      perGroup[partGroup[e.inst] + (v.piano ? nPf++ % 3 : 0)].push(v); keySet.add(v.k); nVoices++;
    }
  }
  const keys = [...keySet], dirOf = k => (k.endsWith('~') ? o.dirs.dyn[k.slice(0, -1)] : (o.dirs || {})[k]);
  // an instrument with no recording folder uses the computed sound of synth.js (a page plays with no download)
  const synthKeys = keys.filter(k => !dirOf(k));
  if (synthKeys.length && !TT.Orchestra.synthBank) throw new Error(`the score needs samples '${synthKeys[0]}': set o.dirs.${synthKeys[0]} or load synth.js`);
  // total recordings for the load bar
  let doneN = 0;
  const lists = await Promise.all(keys.map(k => (!dirOf(k) ? TT.Orchestra.synthBank(k, () => { doneN++; o.onLoad && o.onLoad(doneN); }) : k === 'pf' ? TT.loadBank({ pf: o.dirs.pf }).then(b => b.pf) : loadKey(k.replace('~', ''), dirOf(k), () => { doneN++; o.onLoad && o.onLoad(doneN); }))));
  const bank = Object.fromEntries(keys.map((k, i) => [k, lists[i]]));
  if (!pool) pool = { voices: [], hall: makeWorker() };
  const progress = GROUPS.map(() => 0), tell = () => { if (o.onProgress) o.onProgress(0.8 * progress.reduce((a, b) => a + b, 0) / GROUPS.length); };
  const jobs = GROUPS.map(async (g, i) => {
    const V = perGroup[i];
    if (!V.length) return null;
    const need = [...new Set(V.map(v => v.k))], w = pool.voices[i] = pool.voices[i] || makeWorker(), has = poolHasBank[i] = poolHasBank[i] || new Set(), missing = need.filter(k => !has.has(k));
    if (missing.length) { await call(w, { type: 'bank', bank: Object.fromEntries(missing.map(k => [k, bank[k]])) }); missing.forEach(k => has.add(k)); }
    const d = await call(w, { type: 'voices', voices: V, n, zone: o.reverb && o.reverb.hall ? null : g.zone }, [], p => { progress[i] = p; tell(); });
    progress[i] = 1; tell();
    return d;
  });
  const parts = await Promise.all(jobs);
  const L = new Float32Array(n), R = new Float32Array(n), S = new Float32Array(n);
  for (const d of parts) { if (!d) continue; for (let i = 0; i < n; i++) { L[i] += d.L[i]; R[i] += d.R[i]; S[i] += d.S[i]; } }
  const opts = { reverb: o.reverb, phone: o.phone, raw: o.raw, limitDb: o.limitDb, peak: o.peak, presence: o.presence };
  const d = await call(pool.hall, { type: 'master', L, R, S, n, opts }, [L.buffer, R.buffer, S.buffer], p => { if (o.onProgress) o.onProgress(0.8 + 0.2 * p); });
  const stats = Object.assign(d.stats, { voices: nVoices, notes: events.length, computed: synthKeys });
  // with retune: how many of the loaded recordings carry a measured pitch; the folders with none were not measured (run scripts/pitch_measure.py) and play from tune
  if (retune) {
    const rec = keys.filter(k => k !== 'pf' && dirOf(k)).map(k => [k, bank[k].filter(s => s.pitch !== undefined).length, bank[k].length]);
    stats.retune = { measured: rec.reduce((a, r) => a + r[1], 0), recordings: rec.reduce((a, r) => a + r[2], 0), none: rec.filter(r => !r[1]).map(r => r[0]) };
  }
  return { L: d.L, R: d.R, stats, ms: Math.round(performance.now() - t0), seconds: d.L.length / SR };
}
// How far the players are from each other, measured from what will actually sound: gaps against the written time, with the fixed stage delay
// taken out. Per family: between parts, within a part, tuning between players, the share of same-family pairs more than 20 ms apart on one chord. res.parts, per part: how far the whole
// part misses (timeMs), the same player on the same pitch from note to note (sameNoteCents), between players (seatCents), between keys (keyCents); the piano is here too.
function ensembleCheck(perf) {
  const byChord = new Map(), res = {};
  for (const e of perf.events) {
    const P = PARTS[e.inst];
    if (P.piano) continue;
    const key = e.xb.toFixed(4), t0 = perf.tAt(e.xb) + (e.roll || 0);
    if (!byChord.has(key)) byChord.set(key, []);
    for (const v of toVoices([e])) byChord.get(key).push({ fam: P.fam, inst: e.inst, dev: 1000 * (v.t + (e.pre || 0) - t0 - P.d * 0.022), cents: v.cents - (e.cents || 0), m: e.m, k: v.k });
  }
  const sd = x => { const m = x.reduce((a, b) => a + b, 0) / x.length; return Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / x.length); };
  const tally = {};
  const T = f => (tally[f] = tally[f] || { between: [], within: [], tune: [], pairs: 0, far: 0 });
  for (const list of byChord.values()) {
    const fams = [...new Set(list.map(v => v.fam))];
    for (const f of fams) {
      const here = list.filter(v => v.fam === f), parts = [...new Set(here.map(v => v.inst))], t = T(f);
      if (parts.length >= 2) t.between.push(sd(parts.map(p => { const x = here.filter(v => v.inst === p).map(v => v.dev); return x.reduce((a, b) => a + b, 0) / x.length; })));
      for (const p of parts) { const x = here.filter(v => v.inst === p); if (x.length >= 2) { t.within.push(sd(x.map(v => v.dev))); const y = x.filter(v => v.m === x[0].m).map(v => v.cents); if (y.length >= 2) t.tune.push(sd(y)); } }
      for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) { t.pairs++; if (Math.abs(here[i].dev - here[j].dev) > 20) t.far++; }
    }
  }
  const med = x => { if (!x.length) return null; const s = [...x].sort((a, b) => a - b); return +s[Math.floor(s.length / 2)].toFixed(1); };
  const rows = {};
  for (const e of perf.events) {
    const P = PARTS[e.inst], t0 = perf.tAt(e.xb) + (e.roll || 0), R = (rows[e.inst] = rows[e.inst] || { notes: 0, time: [], same: {} });
    R.notes++;
    if (P.piano) { R.time.push(1000 * (e.t - t0 - TT.travel(e.v) + TT.travel(0.5))); continue; }
    R.time.push(1000 * (e.t - t0));
    toVoices([e]).forEach((v, i) => { const q = i + '|' + e.m; (R.same[q] = R.same[q] || []).push(v.cents - (e.cents || 0)); });
  }
  const mean = x => x.reduce((a, b) => a + b, 0) / x.length;
  // does the band follow the piano? Beat by beat: the piano's deviation against the band's, now and one beat later
  const pfB = {}, bandB = {};
  for (const e of perf.events) {
    const P = PARTS[e.inst], b = Math.floor(e.xb), dev = 1000 * (e.t - perf.tAt(e.xb) - (e.roll || 0));
    if (P.piano) { const w = e.v * e.v; (pfB[b] = pfB[b] || [0, 0])[0] += w * dev; pfB[b][1] += w; }
    else if (!P.hit) (bandB[b] = bandB[b] || []).push(dev);
  }
  const corr = (x, y) => { const mx = mean(x), my = mean(y); let a = 0, b = 0, c = 0; x.forEach((v, i) => { a += (v - mx) * (y[i] - my); b += (v - mx) ** 2; c += (y[i] - my) ** 2; }); return +(a / Math.sqrt(b * c + 1e-9)).toFixed(2); };
  const beats = Object.keys(pfB).filter(b => bandB[b]).map(Number).sort((a, z) => a - z);
  if (beats.length > 8) {
    const x = beats.map(b => pfB[b][0] / pfB[b][1]), y = beats.map(b => mean(bandB[b])), next = beats.filter(b => bandB[b + 1]);
    res.follow = { beats: beats.length, together: corr(x, y), oneBeatLater: next.length > 8 ? corr(next.map(b => pfB[b][0] / pfB[b][1]), next.map(b => mean(bandB[b + 1]))) : null, gapMeanMs: +mean(x.map((v, i) => v - y[i])).toFixed(1), gapSdMs: +sd(x.map((v, i) => v - y[i])).toFixed(1) };
  }
  const leg = perf.events.filter(e => e.joinFrom && e.joinFrom.iv);
  res.legato = { joined: leg.length, sliding: leg.filter(e => e.joinFrom.T).length };
  // the register curves as this piece uses them: per part, how far notes move (dB) and how far the whole part had to be moved back. melodyDown: band melody notes the curve lowers by 3 dB or more. They may be covered, and nothing raises them: read them, and decide in the score
  if (perf.regKeep) {
    const reg = {}, down = {};
    for (const e of perf.events) {
      if (e.regDb === undefined) continue;
      const R = (reg[e.inst] = reg[e.inst] || { notes: 0, lowDb: Infinity, highDb: -Infinity, keepDb: +perf.regKeep[e.inst].toFixed(1), lowM: 127, highM: 0 });
      R.notes++; R.lowDb = Math.min(R.lowDb, e.regDb); R.highDb = Math.max(R.highDb, e.regDb); R.lowM = Math.min(R.lowM, e.m); R.highM = Math.max(R.highM, e.m);
      if (e.voice === 'mel' && e.regDb <= -3) { const D = (down[e.inst] = down[e.inst] || { notes: 0, worstDb: 0, lowM: 127 }); D.notes++; D.worstDb = Math.min(D.worstDb, e.regDb); D.lowM = Math.min(D.lowM, e.m); }
    }
    for (const p in reg) { reg[p].lowDb = +reg[p].lowDb.toFixed(1); reg[p].highDb = +reg[p].highDb.toFixed(1); }
    for (const p in down) down[p].worstDb = +down[p].worstDb.toFixed(1);
    res.register = { parts: reg, melodyDown: down };
  }
  // the balance as this piece uses it: each part's Lw, where it went, and how far it moved after the whole band was moved back (keepDb). melodyDown: band melody notes the move lowers by 3 dB or more against the piano
  if (perf.balance) {
    const down = {};
    for (const e of perf.events) if (e.voice === 'mel' && e.balDb !== undefined && e.balDb <= -3) { const D = (down[e.inst] = down[e.inst] || { notes: 0, moveDb: +e.balDb.toFixed(1) }); D.notes++; }
    res.balance = Object.assign({}, perf.balance, { melodyDown: down });
  }
  // dynamic layers: per part, the layers of each recording it plays and how many of its notes sit nearest each. After render() or dynAvailable(). A key with one recording shows 1: it still has the low-pass by v
  res.layers = {};
  for (const p in rows) {
    const P = PARTS[p]; if (P.piano) { res.layers[p] = { pf: { layers: 2, names: ['MF', 'FF'] } }; continue; }
    const q = {};
    for (const l of P.layers) {
      const D = dynSeen[l.k], on = perf.events.some(e => e.inst === p && e.ens && e.ens.layers);
      if (!D || !on) { q[l.k] = { layers: 1 }; continue; }
      const share = Object.fromEntries(D.names.map(n => [n[0], 0])); let c = 0;
      for (const e of perf.events) { if (e.inst !== p || e.art === 'pizz') continue; const v = clamp(e.v, 0.03, 1.15); share[D.names.reduce((a, z) => (Math.abs(Math.log(v / z[1])) < Math.abs(Math.log(v / a[1])) ? z : a))[0]]++; c++; }
      for (const n in share) share[n] = +(share[n] / Math.max(1, c)).toFixed(2);
      q[l.k] = { layers: D.names.length, names: D.names.map(n => n[0]), share };
    }
    res.layers[p] = q;
  }
  res.parts = {};
  for (const p in rows) {
    const R = rows[p], keys = Object.keys(R.same), rep = keys.filter(q => R.same[q].length >= 3), seats = {}, pitches = {};
    for (const q of keys) { const [i, m] = q.split('|'); (seats[i] = seats[i] || []).push(mean(R.same[q])); if (i === '0') pitches[m] = mean(R.same[q]); }
    const sv = Object.values(seats).map(mean), pv = Object.values(pitches);
    res.parts[p] = { notes: R.notes, timeMs: +sd(R.time).toFixed(1), sameNoteCents: rep.length ? med(rep.map(q => sd(R.same[q]))) : 0, seatCents: sv.length > 1 ? +sd(sv).toFixed(1) : 0, keyCents: pv.length > 1 ? +sd(pv).toFixed(1) : 0 };
  }
  for (const f in tally) { const t = tally[f]; res[f] = { chords: t.between.length, betweenMs: med(t.between), withinMs: med(t.within), tuneCents: med(t.tune), over20ms: t.pairs ? +(t.far / t.pairs).toFixed(3) : 0 }; }
  return res;
}
function closeWorkers() { if (pool) { pool.voices.forEach(w => w && w.terminate()); pool.hall.terminate(); pool = null; poolHasBank = {}; } }

// =====================================================================================================================
// A piano line that sings, and a hall to sing in
// =====================================================================================================================
// How fast the recorded piano falls: dB re its first 50 ms at 0.25, 0.5, 1, 2 and 3 s, measured on the MF recordings.
const PF_FALL = [[27, -0.1, -1.6, -4.6, -9.5, -13.6], [33, -0.4, -2.8, -7.2, -14.8, -19.2], [40, -4, -7.8, -12.4, -18.3, -25.3], [48, -2.6, -5.2, -9.6, -15.5, -21], [55, -1.3, -5.7, -12.2, -19.6, -26.6], [60, -5.4, -11.8, -24.1, -26, -30], [64, -3.7, -9.4, -20.6, -32.6, -33], [67, -4.6, -13.5, -26.2, -29.1, -35.6], [72, -5.1, -13.2, -30.4, -45.4, -51.6], [76, -6.2, -14.9, -31.3, -38.6, -46.2], [79, -9.8, -19.5, -40.4, -46.2, -49.9], [85, -16, -27.9, -31.8, -38.2, -45.5], [91, -12.2, -27.6, -44.2, -51.2, -55]];
const FALL_T = [0.25, 0.5, 1, 2, 3];
function pianoFall(m, dt) {
  let row = PF_FALL[0];
  for (const r of PF_FALL) if (Math.abs(r[0] - m) < Math.abs(row[0] - m)) row = r;
  if (dt <= FALL_T[0]) return row[1] * dt / FALL_T[0];
  for (let i = 1; i < FALL_T.length; i++) if (dt <= FALL_T[i]) return row[i] + (row[i + 1] - row[i]) * (dt - FALL_T[i - 1]) / (FALL_T[i] - FALL_T[i - 1]);
  return row[5];
}
// Solve the levels of a line on a struck instrument. A note can only join the last one if it begins near what is left of
// it, so each note is pulled two ways: toward the phrase's shape, and toward where the previous note has faded to (plus a
// small rise, so that it is heard). That is a tridiagonal least-squares system, solved exactly per phrase.
// line: [{ xb, lb, m, c (target level in dB), start? (a new phrase) }]; o: { tAt, sing, lambda, rise, cap }. Returns levels in dB.
function singLevels(line, o = {}) {
  const lam = o.lambda ?? 0.7, rise = o.rise ?? 2, cap = o.cap ?? 10, sing = o.sing ?? 0.5, n = line.length, out = new Array(n);
  let i0 = 0;
  const solve = (a, z) => {
    const N = z - a, lo = new Float64Array(N), di = new Float64Array(N), up = new Float64Array(N), rhs = new Float64Array(N);
    for (let i = 0; i < N; i++) { di[i] = 1; rhs[i] = line[a + i].c; }
    for (let i = 1; i < N; i++) {
      const p = line[a + i - 1], q = line[a + i], loss = Math.min(cap, -(1 - sing) * pianoFall(p.m, o.tAt(q.xb) - o.tAt(p.xb))), want = (q.rise ?? rise) - loss;   // a_i ≈ a_{i−1} + want (q.rise: a repeated key comes back gently)
      di[i] += lam; di[i - 1] += lam; lo[i] -= lam; up[i - 1] -= lam; rhs[i] += lam * want; rhs[i - 1] -= lam * want;
    }
    for (let i = 1; i < N; i++) { const w = lo[i] / di[i - 1]; di[i] -= w * up[i - 1]; rhs[i] -= w * rhs[i - 1]; }
    out[a + N - 1] = rhs[N - 1] / di[N - 1];
    for (let i = N - 2; i >= 0; i--) out[a + i] = (rhs[i] - up[i] * out[a + i + 1]) / di[i];
  };
  for (let i = 1; i <= n; i++) if (i === n || line[i].start) { solve(i0, i); i0 = i; }
  return out;
}
// The guard for a melody's rhythm: how regular it is, bar by bar. Run it on the approved version and on the new one; a fix to
// touch, level or tone must leave it unchanged. barsThatRecur: share of bars whose onset pattern occurs in another bar.
// syncopationPerNote: Longuet-Higgins & Lee, how far notes reach from a weak position across a stronger one.
function rhythmCheck(line, bpb = 4) {
  const L = line.slice().sort((a, z) => a.xb - z.xb), bars = new Map();
  for (const n of L) { const b = Math.floor(n.xb / bpb); if (!bars.has(b)) bars.set(b, []); bars.get(b).push(+(n.xb - b * bpb).toFixed(3)); }
  const pats = [...bars.values()].map(o => o.join(',')), count = {};
  pats.forEach(p => { count[p] = (count[p] || 0) + 1; });
  let H = 0; for (const k in count) { const q = count[k] / pats.length; H -= q * Math.log2(q); }
  const W = x => (x % bpb === 0 ? 0 : x % (bpb / 2) === 0 ? -1 : x % 1 === 0 ? -2 : x % 0.5 === 0 ? -3 : -4);
  let sync = 0, onBeat = 0;
  L.forEach((n, i) => {
    const end = i + 1 < L.length ? Math.min(n.xb + n.lb, L[i + 1].xb) : n.xb + n.lb;
    if (n.xb % 1 === 0) onBeat++;
    let top = -9; for (let x = Math.ceil((n.xb + 0.001) * 2) / 2; x < end - 1e-6; x += 0.5) top = Math.max(top, W(x));
    if (top > W(n.xb)) sync += top - W(n.xb);
  });
  return { notes: L.length, bars: pats.length, distinctBarPatterns: Object.keys(count).length, barsThatRecur: +(pats.filter(p => count[p] > 1).length / pats.length).toFixed(2), entropyBits: +H.toFixed(2), onBeat: +(onBeat / L.length).toFixed(2), syncopationPerNote: +(sync / L.length).toFixed(2) };
}
// Ties repeated pitches, which CHANGES THE RHYTHM. Use it only on a line that is still being written, never on a theme the user has accepted (references/checks.md).
function tieRepeats(list, max = 3.5) {
  const out = [];
  for (const n of list) {
    const p = out[out.length - 1];
    if (p && p.m === n.m && n.xb - (p.xb + p.lb) <= 0.5 + 1e-6 && n.xb + n.lb - p.xb <= max && !n.start) p.lb = n.xb + n.lb - p.xb;
    else out.push(Object.assign({}, n));
  }
  return out;
}
// Stern Auditorium's occupied RT, 1.8 s, is the published value (Beranek 2008); the bands overlap, so rt 1.65 here measures about 1.8. The shape, volume, seat and wall shares are design values for a shoebox of that order.
const HALLS = {
  cathedral: { name: '大教堂（设计值）', rt: 3.1, long: true, dim: [24, 60, 30], src: [12, 12, 2], rcv: [14, 30, 1.6], beta: { x0: 0.88, x1: 0.88, y0: 0.9, y1: 0.86, z0: 0.5, z1: 0.86 }, bands: [1.25, 1, 0.78, 0.48], ratioDb: -2.5, lowCut: 45 },
  carnegie: { name: '卡内基音乐厅（按公开混响时间和设计几何合成，不是实测脉冲响应）', rt: 1.65, dim: [27, 40, 24], src: [12.5, 5, 1.4], rcv: [15.5, 16.5, 2], beta: { x0: 0.8, x1: 0.8, y0: 0.9, y1: 0.6, z0: 0.15, z1: 0.8 }, bands: [1.3, 1, 0.82, 0.5], ratioDb: -4, lowCut: 70 },
};

// =====================================================================================================================
// Part 4: the picture. Every player sits on the stage and lights up with their part.
// =====================================================================================================================
const FAM_COL = { str: [255, 206, 140], ww: [140, 225, 195], br: [255, 150, 105], pc: [205, 190, 255], pl: [245, 190, 225], vo: [190, 215, 255], pn: [255, 240, 215], or: [235, 225, 190] };
function seats(W, H, used) {
  const out = [], cx = W / 2, cy = H * 0.985, R = H * 0.86;
  const place = (P, key) => {
    const count = Math.max(1, P.players), a0 = P.x * 1.28, wid = Math.max(0.06, (P.spread || 0.02) * 1.28 + 0.035 * Math.sqrt(count)), rad = 0.3 + 0.66 * P.d;
    const rows = Math.max(1, Math.round(Math.sqrt(count / 2.2))), perRow = Math.ceil(count / rows);
    let placed = 0;
    for (let r = 0; r < rows && placed < count; r++) for (let c = 0; c < perRow && placed < count; c++, placed++) {
      const u = perRow > 1 ? c / (perRow - 1) - 0.5 : 0, rr = rad + (rows > 1 ? (r / (rows - 1) - 0.5) * 0.075 * Math.min(3, rows) : 0), th = a0 + u * 2 * wid;
      out.push({ part: key, idx: placed, x: cx + Math.sin(th) * R * rr * 1.45, y: cy - Math.cos(th) * R * rr, ph: placed * 1.37 + rr * 17 });
    }
  };
  // the piano and the chorus come on stage only when the piece asks for them
  for (const k in PARTS) if (PARTS[k].players > 0 && !((PARTS[k].piano || PARTS[k].fam === 'vo' || PARTS[k].optional) && !(used && used.has(k)))) place(PARTS[k], k);
  return out;
}
// o: { title, subtitle, text: [{ at, out, lines, n? }], captions: [{ at, out, text }], fonts, palette }
function visual(perf, out, o = {}) {
  const fonts = Object.assign({ title: '"Ma Shan Zheng","Kaiti SC","STKaiti",serif', text: '"Noto Serif SC","Songti SC","STSong",serif' }, o.fonts || {});
  const END = out.L.length / SR, fps = 30, nF = Math.ceil(END * fps) + 2, act = {}, lineCount = new Float32Array(nF), playerCount = new Float32Array(nF);
  const soloOn = {};
  for (const k in PARTS) { act[k] = new Float32Array(nF); soloOn[k] = new Uint8Array(nF); }
  const lineAt = Array.from({ length: nF }, () => null), partsAt = Array.from({ length: nF }, () => null);
  for (const e of perf.events) {
    const P = PARTS[e.inst], a = act[e.inst], f0 = Math.max(0, Math.floor(e.t * fps)), hold = Math.max(0.08, P.hit ? 0.1 : e.dur), f1 = Math.min(nF - 1, Math.ceil((e.t + hold) * fps));
    const lvl = (e.voice === 'mel' ? 1 : e.voice === 'counter' ? 0.8 : 0.55) * Math.min(1, 0.35 + 0.8 * e.v);
    for (let f = f0; f <= f1; f++) { if (a[f] < lvl) a[f] = lvl; if (e.solo) soloOn[e.inst][f] = 1; if (e.line !== undefined && e.line !== null) (lineAt[f] = lineAt[f] || new Set()).add(e.line); (partsAt[f] = partsAt[f] || new Set()).add(e.inst); }
  }
  for (const k in act) { const a = act[k]; let s = 0; for (let f = 0; f < nF; f++) { s = a[f] > s ? s + (a[f] - s) * 0.6 : s * 0.86; a[f] = s; } }
  for (let f = 0; f < nF; f++) {
    // a slow count: how many independent voices and how many players are sounding around now
    const w0 = Math.max(0, f - 14), w1 = Math.min(nF - 1, f + 14), ls = new Set(), ps = new Set();
    for (let j = w0; j <= w1; j += 3) { if (lineAt[j]) lineAt[j].forEach(x => ls.add(x)); if (partsAt[j]) partsAt[j].forEach(x => ps.add(x)); }
    lineCount[f] = ls.size; let c = 0; ps.forEach(x => { c += PARTS[x].players; }); playerCount[f] = c;
  }
  const env = TT.envelope(out), secT = perf.sections.map(s => perf.tAt(s.from * perf.beatsPerBar));
  const sprites = new Map(), sprite = rgb => { const k = rgb.join(','); if (!sprites.has(k)) { const c = new OffscreenCanvas(96, 96), g = c.getContext('2d'), gr = g.createRadialGradient(48, 48, 0, 48, 48, 48); gr.addColorStop(0, `rgba(${k},1)`); gr.addColorStop(0.18, `rgba(${k},0.62)`); gr.addColorStop(0.5, `rgba(${k},0.13)`); gr.addColorStop(1, `rgba(${k},0)`); g.fillStyle = gr; g.fillRect(0, 0, 96, 96); sprites.set(k, c); } return sprites.get(k); };
  let bg = null, seatList = null, centers = {};
  const ls = (g, em, px) => { if ('letterSpacing' in g) g.letterSpacing = `${(em * px).toFixed(2)}px`; };
  return function draw(g, W, H, t, opt = {}) {
    if (!W || !H) return;
    const k = H / 720, f = clamp(Math.round(t * fps), 0, nF - 1), loud = env[clamp(Math.round(t * 30), 0, env.length - 1)], calm = !!opt.calm;
    if (!bg || bg.W !== W || bg.H !== H) {
      const c = new OffscreenCanvas(W, H), b = c.getContext('2d');
      let gr = b.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, '#05060C'); gr.addColorStop(0.55, '#0C0E18'); gr.addColorStop(1, '#17120F'); b.fillStyle = gr; b.fillRect(0, 0, W, H);
      const cx = W / 2, cy = H * 0.985, R = H * 0.86;
      b.strokeStyle = 'rgba(214,190,150,0.075)'; b.lineWidth = 1 * k;
      for (const q of [0.3, 0.46, 0.62, 0.78, 0.96]) { b.beginPath(); b.ellipse(cx, cy, R * q * 1.45, R * q, 0, Math.PI * 1.02, Math.PI * 1.98); b.stroke(); }
      bg = { c, W, H }; seatList = seats(W, H, new Set(perf.events.map(e => e.inst)));
      centers = {};
      for (const key of ['v1', 'v2', 'vl', 'vc', 'cb', 'fl', 'ob', 'cl', 'bn', 'hn', 'tp', 'tb', 'hp', 'tim']) { const q = seatList.filter(s => s.part === key); centers[key] = { x: q.reduce((a, s) => a + s.x, 0) / q.length, y: Math.max(...q.map(s => s.y)) + 15 * k }; }
    }
    g.save(); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.filter = 'none';
    g.drawImage(bg.c, 0, 0);
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = 0.04 + 0.22 * loud; g.drawImage(sprite([255, 200, 140]), W * 0.5 - H * 1.1, H * 0.15, H * 2.2, H * 1.4);
    for (const s of seatList) {
      const P = PARTS[s.part], a = act[s.part][f], col = FAM_COL[P.fam], tw = calm ? 1 : 0.86 + 0.14 * Math.sin(t * 5.3 + s.ph);
      const R0 = (2.3 + 0.6 * (P.players > 3 ? 0 : 1)) * k, on = a * tw * (soloOn[s.part][f] && s.idx !== 0 ? 0.04 : 1);   // in a solo only the first chair lights up
      g.globalAlpha = 0.16 + 0.1 * Math.min(1, on * 3); g.drawImage(sprite(col), s.x - R0 * 2, s.y - R0 * 2, R0 * 4, R0 * 4);
      if (on > 0.02) { const R1 = (7 + 21 * on) * k; g.globalAlpha = Math.min(1, 0.95 * on); g.drawImage(sprite(col), s.x - R1, s.y - R1, 2 * R1, 2 * R1); }
    }
    g.globalCompositeOperation = 'source-over';
    // who is who: each section's name brightens while it plays
    const lab = Math.round(12 * k);
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `300 ${lab}px ${fonts.text}`; ls(g, 0.1, lab);
    for (const key in centers) { const c = centers[key], a = act[key][f]; g.globalAlpha = (0.2 + 0.7 * Math.min(1, a * 1.4)) * smooth((t - 1.2) / 1.5); g.fillStyle = '#E9DFCB'; g.fillText(PARTS[key].name, c.x, c.y); }
    // the live count: independent voices and players sounding now
    const small = Math.round(15 * k);
    g.textAlign = 'right'; g.textBaseline = 'alphabetic'; g.font = `300 ${small}px ${fonts.text}`; ls(g, 0.12, small);
    const fadeIn = smooth((t - 1.5) / 1.5) * (1 - smooth((t - (END - 6)) / 2));
    g.globalAlpha = 0.72 * fadeIn; g.fillStyle = '#D9CDB8';
    g.fillText(`${Math.round(lineCount[f])} 个声部 · ${Math.round(playerCount[f])} 人在演奏`, W - 28 * k, 34 * k);
    const cap = (o.captions || []).find(c => t >= c.at && t < c.out);
    if (cap) { const ca = smooth((t - cap.at) / 0.8) * (1 - smooth((t - cap.out + 0.8) / 0.8)); g.textAlign = 'left'; g.globalAlpha = 0.78 * ca; g.fillStyle = '#E8DCC6'; g.fillText(cap.text, 28 * k, 34 * k); }
    // text stanzas, centred over the hall
    const S = (o.text || []).find(q => t >= q.at - 0.1 && t < q.out + 1.6);
    if (S) {
      const vfs = 27 * k, lh = 1.8 * vfs, n = S.lines.length, top0 = H * 0.095;
      g.font = `300 ${vfs.toFixed(1)}px ${fonts.text}`; ls(g, 0.08, vfs); g.textAlign = 'center';
      const outF = 1 - clamp((t - S.out) / 1.5, 0, 1), maxW = Math.max(...S.lines.map(l => g.measureText(l).width));
      const fadeP = clamp((t - (S.at - 0.1)) / 1.2, 0, 1) * outF;
      const cx = W / 2, cy = top0 + (n - 0.5) * lh / 2, vg = g.createRadialGradient(cx, cy, 0, cx, cy, maxW * 0.75);
      vg.addColorStop(0, `rgba(4,5,10,${(0.5 * fadeP).toFixed(3)})`); vg.addColorStop(1, 'rgba(4,5,10,0)');
      g.save(); g.translate(cx, cy); g.scale(1, (n * lh * 1.5) / (maxW * 1.5)); g.translate(-cx, -cy); g.fillStyle = vg; g.fillRect(cx - maxW, cy - maxW, maxW * 2, maxW * 2); g.restore();
      S.lines.forEach((line, i) => {
        const u = clamp((t - (S.at + i * (S.step || 1.9))) / 1.1, 0, 1); if (u <= 0) return;
        const e = smooth(u), y = top0 + i * lh + (calm ? 0 : (1 - e) * 7 * k);
        g.globalAlpha = e * outF; g.shadowColor = 'rgba(255,204,140,0.42)'; g.shadowBlur = 13 * k; g.fillStyle = '#F1E8D6'; g.fillText(line, W / 2, y); g.shadowBlur = 0;
      });
    }
    const ta = t < 10 ? smooth((t - 0.3) / 1.2) * (1 - smooth((t - 4.2) / 1.4)) : smooth((t - (END - 8.5)) / 1.6) * (1 - smooth((t - (END - 3.6)) / 1.6));
    if (ta > 0.003 && o.title) {
      const ts = Math.round(66 * k);
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `${ts}px ${fonts.title}`; ls(g, 0.12, ts); g.shadowColor = 'rgba(255,214,160,0.4)'; g.shadowBlur = 20 * k; g.fillStyle = '#F6EBD6';
      g.globalAlpha = ta; g.fillText(o.title, W / 2, 0.2 * H); g.shadowBlur = 0;
      if (o.subtitle) { g.globalAlpha = 0.8 * ta; g.fillStyle = '#CFC7B6'; g.font = `300 ${Math.round(18 * k)}px ${fonts.text}`; ls(g, 0.26, 18 * k); g.fillText(o.subtitle, W / 2, 0.2 * H + ts * 0.92); }
    }
    const yb = H - 10 * k, x0 = 0.06 * W, x1 = 0.94 * W;
    g.textBaseline = 'alphabetic'; g.globalAlpha = 0.2; g.fillStyle = '#B9AE9A'; g.fillRect(x0, yb, x1 - x0, 1 * k);
    g.globalAlpha = 0.42; secT.forEach(a => g.fillRect(x0 + (x1 - x0) * a / END, yb - 2 * k, 1 * k, 5 * k));
    g.globalAlpha = 0.85; g.fillStyle = '#F0E6D4'; g.beginPath(); g.arc(x0 + (x1 - x0) * clamp(t / END, 0, 1), yb + 0.5 * k, 2.4 * k, 0, 6.283); g.fill();
    const black = Math.max(1 - smooth(t / 1.2), smooth((t - (END - 2.8)) / 2.8));
    if (black > 0.002) { g.globalAlpha = black; g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
    g.restore();
  };
}

// One stem, unmastered. Mastering scales every render to its own peak, so two mastered stems cannot be compared (references/checks.md)
const stem = (notes, plan, keep, o = {}) => render(perform(notes.filter(keep).map(n => Object.assign({}, n)), plan), Object.assign({}, o, { raw: true }));
// What the accompaniment does, in the score: is it moving at all? Report only; the limits wait until someone has listened (复盘九)
function motion(notes, o = {}) {
  const parts = new Set(o.parts || ['v1', 'v2', 'vl', 'vc', 'cb']), byLine = new Map();
  const acc = notes.filter(n => n.voice !== 'mel' && parts.has(n.inst) && !(o.from !== undefined && n.xb < o.from));
  for (const n of acc) { const k = n.inst + '|' + (n.line ?? ''); if (!byLine.has(k)) byLine.set(k, []); byLine.get(k).push(n); }
  let same = 0, moves = 0, semis = 0, longB = 0, allB = 0;
  for (const l of byLine.values()) {
    l.sort((a, z) => a.xb - z.xb);
    for (let i = 1; i < l.length; i++) { const d = Math.abs(l[i].m - l[i - 1].m); moves++; semis += d; if (!d) same++; }
    for (const n of l) { allB += n.lb; if (n.art === 'long') longB += n.lb; }
  }
  const inner = acc.filter(n => n.voice === 'inner').map(n => n.m), all = acc.map(n => n.m);
  return { lines: byLine.size, samePitch: +(same / Math.max(1, moves)).toFixed(3), meanMove: +(semis / Math.max(1, moves)).toFixed(2), longShare: +(longB / Math.max(1, allB)).toFixed(3), innerSpan: inner.length ? Math.max(...inner) - Math.min(...inner) : 0, span: all.length ? Math.max(...all) - Math.min(...all) : 0 };
}

TT.Orchestra = { stem, motion, chord, scale, roughness, voiceChain, counterLine, check, PARTS, GROUPS, perform, toVoices, render, closeWorkers, ensembleCheck, ensembleDrift, ENS, ENS_PART, ENS_LEVELS, ensValues, JOIN, JOIN_PART, REG, regAt, LW_MEAS, DYN_KEYS, dynDirs, dynAvailable, loadKey, visual, seats, singLevels, tieRepeats, rhythmCheck, pianoFall, HALLS };
})(typeof window !== 'undefined' ? window : globalThis);
