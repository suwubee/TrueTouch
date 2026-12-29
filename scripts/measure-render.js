// TrueTouch (真奏层) checks for a rendered piece. Load it in the piece's page (served over http):
//   const { measure } = await import('/scripts/measure-render.js'); await measure(window.piece)
// The page object must expose score (or score()), getRender(), tAt(beat), SECTIONS and FINAL_END.
// Reports, per section, the level relative to the climax section, the loudest 3 s window, how long released keys keep
// sounding (from the damper model), same-key repeats, and the spectral balance that decides how a phone speaker sounds.
const SR = 44100;

function filt(inp, f0, hp) {
  const w = 2 * Math.PI * f0 / SR, c = Math.cos(w), al = Math.sin(w) / (2 * 0.707);
  let b0 = hp ? (1 + c) / 2 : (1 - c) / 2, b1 = hp ? -(1 + c) : 1 - c, b2 = b0, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  const o = new Float32Array(inp.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < inp.length; i++) { const y = b0 * inp[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = inp[i]; y2 = y1; y1 = y; o[i] = y; }
  return o;
}
const bandPow = (x, lo, hi) => { const y = filt(filt(x, lo, true), hi, false); let s = 0; for (let i = 0; i < y.length; i++) s += y[i] * y[i]; return s / y.length; };
const db10 = x => +(10 * Math.log10(x)).toFixed(1);

export async function measure(fn, opts = {}) {
  const climax = opts.climax || 'B2';
  const sc = typeof fn.score === 'function' ? fn.score() : fn.score;
  const ev = sc.events.filter(e => e.voice !== 'rain');
  // envelope from the damper model alone (dB after the onset), and the time after key-up until it is 30 dB down
  const envAt = (e, dt) => { let db = 0; for (const [a, b, tau] of e.damps || []) { const s = Math.max(a, 0), z = Math.min(b === null ? Infinity : b, dt); if (z > s) db += -8.686 * (z - s) / tau; } return db; };
  const ring = e => { for (let x = e.dur; x < e.dur + 12; x += 0.01) if (envAt(e, x) < -30) return x - e.dur; return 12; };
  const med = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? +s[Math.floor(s.length / 2)].toFixed(2) : null; };
  const voices = [...new Set(ev.map(e => e.voice))];
  const ringMedian = Object.fromEntries(voices.map(v => [v, med(ev.filter(e => e.voice === v).map(ring))]));
  // same key struck again within 0.5 s, and the largest number of strikes of one key in any 4 s window
  const byM = new Map();
  ev.forEach(e => { if (!byM.has(e.m)) byM.set(e.m, []); byM.get(e.m).push(e.t); });
  let quick = 0, max4 = 0;
  for (const ts of byM.values()) {
    ts.sort((a, z) => a - z);
    for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] < 0.5) quick++;
    for (let i = 0, j = 0; i < ts.length; i++) { while (ts[i] - ts[j] > 4) j++; max4 = Math.max(max4, i - j + 1); }
  }
  const out = await fn.getRender(), L = out.L, R = out.R;
  const seg = (a, b) => { const i0 = Math.max(0, Math.floor(a * SR)), i1 = Math.min(L.length, Math.floor(b * SR)), x = new Float32Array(i1 - i0); for (let i = i0; i < i1; i++) x[i - i0] = 0.5 * (L[i] + R[i]); return x; };
  const secRms = (a, b) => { const i0 = Math.floor(a * SR), i1 = Math.min(L.length, Math.floor(b * SR)); let s = 0; for (let i = i0; i < i1; i++) s += L[i] * L[i] + R[i] * R[i]; return Math.sqrt(s / (2 * (i1 - i0))); };
  const span = s => [fn.tAt(s.from * 4), s === fn.SECTIONS[fn.SECTIONS.length - 1] ? fn.FINAL_END : fn.tAt(s.to * 4)];
  const lv = fn.SECTIONS.map(s => ({ id: s.id, rms: secRms(...span(s)) })), ref = (lv.find(x => x.id === climax) || lv[0]).rms;
  // spectral balance: harsh = P(2–5 kHz) / P(250–1000 Hz); body = share of 150–400 Hz in the whole band
  const spectrum = Object.fromEntries(fn.SECTIONS.map(s => {
    const x = seg(...span(s)), tot = bandPow(x, 20, 16000);
    return [s.id, { harsh: db10(bandPow(x, 2000, 5000) / bandPow(x, 250, 1000)), body: db10(bandPow(x, 150, 400) / tot) }];
  }));
  let peak = 0;
  for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  let best = 0, bt = 0;
  const W = 3 * SR;
  for (let i = 0; i + W < L.length; i += SR / 2) { let s = 0; for (let j = i; j < i + W; j += 4) s += L[j] * L[j] + R[j] * R[j]; if (s > best) { best = s; bt = i / SR + 1.5; } }
  return {
    levels_dB: Object.fromEntries(lv.map(x => [x.id, +(20 * Math.log10(x.rms / ref)).toFixed(1)])),
    loudestAt: +(bt / fn.FINAL_END).toFixed(3), peak_dBFS: +(20 * Math.log10(peak)).toFixed(2),
    ringAfterKeyUp_s: ringMedian, sameKeyWithin0_5s: quick, maxStrikesOneKey4s: max4, spectrum,
    counts: ev.reduce((a, e) => (a[e.voice] = (a[e.voice] || 0) + 1, a), {}),
  };
}
