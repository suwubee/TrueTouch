// Page audit for custom orchestra pages (it reads the page's notes, plan, dirs, REVERB, getPerf and, if set, MASTER_OPTS and LIMIT_DB).
// Without rendering: hashes of the notes, the voices and the piano's performance, so that two versions can be shown to play the same.
// With doRender: the mastered gain, limiter and RMS, and per section the unmastered piano and band stems, plain and K-weighted (ITU-R BS.1770) dB;
// dK is piano minus band, K-weighted: compare it between an old and a new version, it is what a listener hears first.
// In the page's console, with serve_receive.py serving the skill folder: (0, eval)(await (await fetch("/scripts/page-audit.js")).text()); then await __audit(true).
// Elsewhere, change the path to where scripts/ is served.
window.__audit = async function (doRender) {
  const H = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(16); };
  if (typeof getPerf !== 'function') throw new Error('Run on a custom page with getPerf()');
  const perf = getPerf(), vs = O.toVoices(perf.events), bpb = perf.beatsPerBar;
  const res = { url: location.pathname + location.search, notes: notes.length, voices: vs.length,
    noteHash: H(notes.map(n => [n.inst, n.xb, n.lb, n.m, n.art, n.v].join(',')).join(';')),
    voiceHash: H(vs.map(x => [x.k, x.t.toFixed(6), x.m, (x.a || 0).toFixed(6), (x.cents || 0).toFixed(4), x.dur && x.dur.toFixed(5)].join(',')).join(';')),
    pfHash: H(perf.events.filter(e => e.inst === 'pf').map(e => [e.m, e.t.toFixed(6), e.v.toFixed(6), e.dur.toFixed(6)].join(',')).join(';')),
    ens: JSON.stringify(plan.ensemble || null), retune: !!plan.retune };
  if (!doRender) return res;
  const kw = x => { const y = new Float32Array(x.length), SR = TT.SR, bq = (b0, b1, b2, a1, a2) => { let x1 = 0, x2 = 0, y1 = 0, y2 = 0; return v => { const o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = o; return o; }; };
    const sh = (() => { const K = Math.tan(Math.PI * 1681.974 / SR), Q = 0.70717, Vh = Math.pow(10, 3.99984 / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K; return bq((Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0); })();
    const hp = (() => { const K = Math.tan(Math.PI * 38.13547 / SR), Q = 0.50032, a0 = 1 + K / Q + K * K; return bq(1, -2, 1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0); })();
    for (let i = 0; i < x.length; i++) y[i] = hp(sh(x[i])); return y; };
  const ro = { dirs, reverb: REVERB }; if (typeof MASTER_OPTS !== 'undefined' && MASTER_OPTS.presence) ro.presence = MASTER_OPTS.presence; if (typeof LIMIT_DB !== 'undefined') ro.limitDb = LIMIT_DB;
  if (dirs.dyn) await O.dynAvailable(dirs.dyn);
  const full = await O.render(perf, ro), hasPf = perf.events.some(e => e.inst === 'pf');
  const pf = hasPf ? await O.render(perf, Object.assign({}, ro, { raw: true, only: e => e.inst === 'pf' })) : null, band = await O.render(perf, Object.assign({}, ro, { raw: true, only: e => e.inst !== 'pf' }));
  for (const x of [pf, band]) if (x) { x.KL = kw(x.L); x.KR = kw(x.R); }
  const END = full.L.length / TT.SR, secs = plan.sections;
  const lv = (x, a, z, k) => { const SR = TT.SR, i0 = Math.floor(a * SR), i1 = Math.min(x.L.length, Math.floor(z * SR)), L = k ? x.KL : x.L, R = k ? x.KR : x.R; let e = 0, n = 0; for (let i = i0; i < i1; i += 3) { e += L[i] * L[i] + R[i] * R[i]; n += 2; } return 10 * Math.log10(e / Math.max(1, n) + 1e-12); };
  let e = 0; for (let i = 0; i < full.L.length; i += 3) e += full.L[i] ** 2 + full.R[i] ** 2;
  res.gainDb = +(20 * Math.log10(full.stats.gain)).toFixed(2); res.limiter = full.stats.limiter; res.rms = +(10 * Math.log10(e / (2 * full.L.length / 3))).toFixed(2); res.seconds = +END.toFixed(1);
  res.secs = {}; secs.forEach((s, i) => { const a = perf.tAt(s.from * bpb), z = i === secs.length - 1 ? END : perf.tAt(s.to * bpb), r = { band: +lv(band, a, z).toFixed(1), bandK: +lv(band, a, z, true).toFixed(1) }; if (pf) { r.pf = +lv(pf, a, z).toFixed(1); r.dK = +(lv(pf, a, z, true) - lv(band, a, z, true)).toFixed(1); } res.secs[s.id] = r; });
  return res;
};
