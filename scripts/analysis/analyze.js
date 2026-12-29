// Feature extraction for reference scores. Input: window.REFS entries
// { id, name, division, tempo (µs per quarter), timesig "n/d", keysig "sf mi", tracks: [{ name, notes: [[tick, dur, pitch, vel]] }] }.
// The first track is treated as the melody, the last as the bass, everything else as accompaniment.
(function () {
  'use strict';
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
  const quant = (a, q) => { const s = [...a].sort((x, y) => x - y); if (!s.length) return NaN; const i = (s.length - 1) * q, lo = Math.floor(i); return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (i - lo); };
  const entropy = counts => { const n = Object.values(counts).reduce((s, x) => s + x, 0); let h = 0; for (const c of Object.values(counts)) if (c) h -= (c / n) * Math.log2(c / n); return h; };
  const hist = (arr, key) => { const h = {}; for (const x of arr) { const k = key ? key(x) : x; h[k] = (h[k] || 0) + 1; } return h; };
  const norm = h => { const n = Object.values(h).reduce((s, x) => s + x, 0); const o = {}; for (const k of Object.keys(h).sort((a, b) => +a - +b)) o[k] = +(h[k] / n).toFixed(3); return o; };

  // keep the top note at each onset so a chordal line becomes a single melody
  function topLine(notes) {
    const by = new Map();
    for (const n of notes) { const o = by.get(n[0]); if (!o || n[2] > o[2]) by.set(n[0], n); }
    return [...by.values()].sort((a, b) => a[0] - b[0]);
  }

  const MAJ = [0, 4, 7], MIN = [0, 3, 7];
  function chordOfProfile(pc) {
    let best = null, bs = -1e9;
    for (let r = 0; r < 12; r++) for (const [q, tpl] of [['M', MAJ], ['m', MIN]]) {
      let s = 0;
      for (let k = 0; k < 12; k++) s += pc[(r + k) % 12] * (k === 0 ? 1.3 : tpl.includes(k) ? 1 : -0.6);
      if (s > bs) { bs = s; best = { root: r, q }; }
    }
    return best;
  }

  function analyseRef(ref) {
    const div = ref.division, bpm = 60e6 / ref.tempo, secPerTick = ref.tempo / 1e6 / div;
    const [tn, td] = ref.timesig.split('/').map(Number);
    const barTicks = tn * (4 / td) * div, beatTicks = td === 8 && tn % 3 === 0 ? 1.5 * div : div;
    const [sf, mi] = ref.keysig.split(' ').map(Number);
    const tonic = mi ? ((sf * 7) % 12 + 12 + 9) % 12 : ((sf * 7) % 12 + 12) % 12;
    const melT = ref.tracks[0], bassT = ref.tracks[ref.tracks.length - 1], accT = ref.tracks.slice(1);
    const mel = topLine(melT.notes);
    const end = Math.max(...ref.tracks.flatMap(t => t.notes.map(n => n[0] + n[1])));

    // register and texture (bass = lowest note of the last track in each bar, so broken chords count once)
    const lowBy = new Map(); for (const n of bassT.notes) { const k = Math.floor(n[0] / barTicks); const o = lowBy.get(k); if (!o || n[2] < o[2]) lowBy.set(k, n); }
    const mp = mel.map(n => n[2]), bassP = [...lowBy.values()].map(n => n[2]), accAll = accT.flatMap(t => t.notes);
    const melMed = quant(mp, 0.5), lo = quant(mp, 0.05), hi = quant(mp, 0.95);
    const overlap = accAll.filter(n => n[2] >= lo && n[2] <= hi).length / (accAll.length || 1);
    const gaps = [];
    for (const m of mel) {
      const under = accAll.filter(n => n[0] <= m[0] && m[0] < n[0] + n[1] && n[2] < m[2] && n !== m).map(n => m[2] - n[2]);
      if (under.length) gaps.push(Math.min(...under));
    }

    // intervals
    const ints = [];
    for (let i = 1; i < mel.length; i++) {
      const restBeats = (mel[i][0] - (mel[i - 1][0] + mel[i - 1][1])) / beatTicks;
      if (restBeats < 2) ints.push(mel[i][2] - mel[i - 1][2]);
    }
    const abs = ints.map(Math.abs);
    let leaps = 0, filled = 0;
    ints.forEach((d, i) => { if (Math.abs(d) >= 5 && i + 1 < ints.length) { leaps++; if (Math.sign(ints[i + 1]) === -Math.sign(d) && Math.abs(ints[i + 1]) <= 2) filled++; } });
    let run = 1, maxRun = 1;
    for (let i = 1; i < mel.length; i++) { run = mel[i][2] === mel[i - 1][2] ? run + 1 : 1; maxRun = Math.max(maxRun, run); }
    const big = {}; for (let i = 1; i < ints.length; i++) { const k = clamp(ints[i - 1], -7, 7) + '|' + clamp(ints[i], -7, 7); big[k] = (big[k] || 0) + 1; }
    const H1 = entropy(hist(ints.map(d => clamp(d, -12, 12))));
    const H2 = entropy(big) - entropy(hist(ints.slice(0, -1).map(d => clamp(d, -7, 7))));

    // rhythm
    const ioiBeats = mel.slice(1).map((n, i) => (n[0] - mel[i][0]) / beatTicks);
    const ioiSec = mel.slice(1).map((n, i) => (n[0] - mel[i][0]) * secPerTick);
    const durBins = hist(ioiBeats.map(b => { const c = [0.125, 0.25, 0.375, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8]; return c.reduce((a, x) => (Math.abs(x - b) < Math.abs(a - b) ? x : a), c[0]); }));
    const slots = 16, pos = hist(mel.map(n => Math.round(((n[0] % barTicks) / barTicks) * slots) % slots));
    const longOnStrong = mel.filter(n => n[1] >= beatTicks).length ? mel.filter(n => n[1] >= beatTicks && (n[0] % barTicks) % beatTicks === 0).length / mel.filter(n => n[1] >= beatTicks).length : NaN;

    // phrases: break at rests of at least half a beat or after notes of two beats or more
    const phrases = []; let cur = [mel[0]];
    for (let i = 1; i < mel.length; i++) {
      const prev = mel[i - 1], rest = mel[i][0] - (prev[0] + prev[1]);
      if (rest >= beatTicks / 2 || prev[1] >= 2 * beatTicks) { phrases.push(cur); cur = []; }
      cur.push(mel[i]);
    }
    phrases.push(cur);
    const ph = phrases.filter(p => p.length >= 4);
    const peakPos = ph.map(p => { const t0 = p[0][0], t1 = p[p.length - 1][0] + p[p.length - 1][1], mx = Math.max(...p.map(n => n[2])); const pk = p.find(n => n[2] === mx); return (pk[0] - t0) / (t1 - t0); });
    const endsDown = ph.filter(p => p[p.length - 1][2] < p[p.length - 2][2]).length / (ph.length || 1);
    const contour = new Array(10).fill(0).map((_, b) => mean(ph.map(p => { const t0 = p[0][0], t1 = p[p.length - 1][0] + p[p.length - 1][1], m0 = mean(p.map(n => n[2])); const inB = p.filter(n => Math.floor(((n[0] - t0) / (t1 - t0)) * 10) === b); return inB.length ? mean(inB.map(n => n[2])) - m0 : 0; })));

    // spectrum of the melody pitch on a sixteenth-note grid
    const grid = [], step = beatTicks / 4;
    for (let t = mel[0][0], j = 0; t < end; t += step) { while (j + 1 < mel.length && mel[j + 1][0] <= t) j++; grid.push(mel[j][2]); }
    const N = Math.min(grid.length, 1024), g = grid.slice(0, N), mu = mean(g), P = [];
    for (let k = 1; k < N / 2; k++) { let re = 0, im = 0; for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1)), x = (g[i] - mu) * w; re += x * Math.cos(2 * Math.PI * k * i / N); im -= x * Math.sin(2 * Math.PI * k * i / N); } P.push([Math.log10(k), Math.log10((re * re + im * im) / N + 1e-9)]); }
    const bins = []; for (let lo2 = 1; lo2 < N / 2; lo2 = Math.ceil(lo2 * Math.SQRT2)) { const grp = P.slice(lo2 - 1, Math.min(N / 2, Math.ceil(lo2 * Math.SQRT2)) - 1); if (grp.length) bins.push([mean(grp.map(q => q[0])), mean(grp.map(q => q[1]))]); }
    const mx2 = mean(bins.map(b => b[0])), my2 = mean(bins.map(b => b[1]));
    const beta = -bins.reduce((s, b) => s + (b[0] - mx2) * (b[1] - my2), 0) / bins.reduce((s, b) => s + (b[0] - mx2) ** 2, 0);

    // harmony, one chord per beat from every track
    const chords = [];
    for (let t = 0; t < end; t += beatTicks) {
      const pc = new Array(12).fill(0);
      for (const tr of ref.tracks) for (const n of tr.notes) { const ov = Math.min(t + beatTicks, n[0] + n[1]) - Math.max(t, n[0]); if (ov > 0) pc[n[2] % 12] += ov * (tr === bassT ? 1.5 : 1); }
      if (pc.some(x => x > 0)) chords.push(chordOfProfile(pc)); else chords.push(null);
    }
    const seq = []; chords.forEach(c => { if (!c) return; const last = seq[seq.length - 1]; if (last && last.root === c.root && last.q === c.q) last.beats++; else seq.push({ root: c.root, q: c.q, beats: 1 }); });
    const ROM = ['I', '♭II', 'II', '♭III', 'III', 'IV', '♯IV', 'V', '♭VI', 'VI', '♭VII', 'VII'];
    const rom = c => { const d = (c.root - tonic + 12) % 12; const r = ROM[d]; return c.q === 'm' ? r.toLowerCase() : r; };
    const motion = hist(seq.slice(1).map((c, i) => (c.root - seq[i].root + 12) % 12));
    const romHist = hist(seq.map(rom));
    const prog = seq.slice(0, 24).map(c => `${rom(c)}(${c.beats})`).join(' ');

    // accompaniment texture
    const acc = accT.map(t => {
      const on = t.notes, nb = (end / beatTicks);
      let rep = 0; const s = [...on].sort((a, b) => a[0] - b[0] || a[2] - b[2]);
      for (let i = 1; i < s.length; i++) if (s[i][2] === s[i - 1][2] && s[i][0] !== s[i - 1][0]) rep++;
      return { track: t.name, notesPerBeat: +(on.length / nb).toFixed(2), medianPitch: quant(on.map(n => n[2]), 0.5), medianDurBeats: +(quant(on.map(n => n[1]), 0.5) / beatTicks).toFixed(3), repeatedNoteRatio: +(rep / (s.length || 1)).toFixed(2) };
    });

    // extra measures used directly by the composer
    const CLS = ['0', 's+', 's-', 't+', 't-', 'L+', 'L-'];
    const cls = d => (d === 0 ? '0' : Math.abs(d) <= 2 ? (d > 0 ? 's+' : 's-') : Math.abs(d) <= 4 ? (d > 0 ? 't+' : 't-') : (d > 0 ? 'L+' : 'L-'));
    const classUni = Object.fromEntries(CLS.map(c => [c, 0])), classTrans = Object.fromEntries(CLS.map(a => [a, Object.fromEntries(CLS.map(b => [b, 0]))]));
    ints.forEach((d, i) => { classUni[cls(d)]++; if (i) classTrans[cls(ints[i - 1])][cls(d)]++; });
    const absHist = {}; for (let k = 0; k <= 12; k++) absHist[k] = 0; abs.forEach(a => absHist[Math.min(12, a)]++);
    // 4-slot onset patterns on the grid whose slot is closest to 0.42 s (an eighth at 72 BPM)
    const slotOpts = [beatTicks / 4, beatTicks / 2, beatTicks], slot = slotOpts.reduce((a, s) => (Math.abs(s * secPerTick - 0.42) < Math.abs(a * secPerTick - 0.42) ? s : a));
    const patterns = {};
    for (let t0 = mel[0][0] - (mel[0][0] % (4 * slot)); t0 < end; t0 += 4 * slot) {
      let s = ''; for (let k = 0; k < 4; k++) { const a = t0 + k * slot; s += mel.some(n => n[0] >= a - 1 && n[0] < a + slot - 1) ? '1' : '0'; }
      patterns[s] = (patterns[s] || 0) + 1;
    }
    const mxP = Math.max(...mp), climax = mel.find(n => n[2] === mxP)[0] / end;
    const fifthDown = (motion[5] || 0) / Math.max(1, seq.length - 1);
    const accRepeat = mean(acc.map(a => a.repeatedNoteRatio));
    const nps = mel.length / (end * secPerTick);
    // chord-to-chord transitions as Roman numerals relative to the tonic
    const chordTrans = {};
    seq.slice(1).forEach((c, i) => { const a = rom(seq[i]), b = rom(c); chordTrans[a] = chordTrans[a] || {}; chordTrans[a][b] = (chordTrans[a][b] || 0) + 1; });
    // bass-hand figuration per half bar: onsets on the slot grid and semitones above the half-bar's lowest note
    const half = 2 * beatTicks, lhFig = {};
    for (let t0 = 0; t0 < end; t0 += half) {
      const ns = bassT.notes.filter(n => n[0] >= t0 && n[0] < t0 + half);
      if (!ns.length) continue;
      const lo2 = Math.min(...ns.map(n => n[2]));
      const key = [...new Set(ns.map(n => `${Math.round((n[0] - t0) / (half / 8))}:${n[2] - lo2}`))].sort((a, b) => +a.split(':')[0] - +b.split(':')[0] || +a.split(':')[1] - +b.split(':')[1]).join(' ');
      lhFig[key] = (lhFig[key] || 0) + 1;
    }
    const lhTop = Object.entries(lhFig).sort((a, b) => b[1] - a[1]).slice(0, 10);

    const vel = melT.notes.map(n => n[3]);
    return {
      composer: { chordTrans, lhTop, classUni, classTrans, absHist, patterns, slotSec: +(slot * secPerTick).toFixed(3), climax: +climax.toFixed(3), fifthDown: +fifthDown.toFixed(3), accRepeat: +accRepeat.toFixed(3), nps: +nps.toFixed(2), peakMedian: +quant(peakPos, 0.5).toFixed(3), endsDown: +endsDown.toFixed(2) },
      id: ref.id, name: ref.name, bpm: +bpm.toFixed(1), meter: ref.timesig, tonicPc: tonic, mode: mi ? 'minor' : 'major',
      bars: +(end / barTicks).toFixed(1), seconds: +(end * secPerTick).toFixed(1), melodyNotes: mel.length,
      register: { p05: lo, median: melMed, p95: hi, bassMedian: quant(bassP, 0.5), melodyMinusBass: melMed - quant(bassP, 0.5), accompanimentInMelodyRange: +overlap.toFixed(2), medianGapToNoteBelow: quant(gaps, 0.5) },
      intervals: { histAbs: norm(hist(abs.map(a => Math.min(12, a)))), stepShare: +(abs.filter(a => a <= 2).length / abs.length).toFixed(3), repeatShare: +(abs.filter(a => a === 0).length / abs.length).toFixed(3), thirdShare: +(abs.filter(a => a === 3 || a === 4).length / abs.length).toFixed(3), leapShare: +(abs.filter(a => a >= 5).length / abs.length).toFixed(3), upShare: +(ints.filter(d => d > 0).length / ints.filter(d => d).length).toFixed(3), leapRecovery: leaps ? +(filled / leaps).toFixed(2) : null, longestRepeat: maxRun, entropyBits: +H1.toFixed(2), conditionalEntropyBits: +H2.toFixed(2) },
      rhythm: { ioiBeatsHist: norm(durBins), medianIoiSec: +quant(ioiSec, 0.5).toFixed(3), notesPerBeat: +(mel.length / (end / beatTicks)).toFixed(2), onsetSlots16: norm(pos), longNotesOnBeat: +longOnStrong.toFixed(2) },
      phrases: { count: ph.length, medianBeats: +(quant(ph.map(p => (p[p.length - 1][0] + p[p.length - 1][1] - p[0][0]) / beatTicks), 0.5)).toFixed(2), medianNotes: quant(ph.map(p => p.length), 0.5), peakPosMedian: +quant(peakPos, 0.5).toFixed(3), peakPosMean: +mean(peakPos).toFixed(3), endsDescending: +endsDown.toFixed(2), contour10: contour.map(x => +x.toFixed(2)) },
      spectrumBeta: +beta.toFixed(2),
      harmony: { chords: seq.length, medianBeatsPerChord: quant(seq.map(c => c.beats), 0.5), rootMotion: norm(motion), numerals: norm(romHist), opening: prog },
      accompaniment: acc,
      velocity: { min: Math.min(...vel), max: Math.max(...vel), distinct: new Set(vel).size },
    };
  }

  window.analyseRefs = () => (window.REFS || []).map(analyseRef);
})();
