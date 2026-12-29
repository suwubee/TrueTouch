/* TrueTouch (真奏层) engine — plays a notated score the way a person plays real instruments, in the browser.
 *
 *   notes (what the composer writes, in beats)  ──perform(notes, plan)──▶  events (seconds, pedal, bow, timing)
 *   events ──render(perf, {dirs})──▶ { L, R } stereo Float32 at 44.1 kHz (Web Worker), then play / WAV / MP4 / measure
 *
 * Instruments (event.inst):
 *   'pf'    recorded grand piano (MuseScore General MF/FF layers)            needs dirs.pf
 *   'vn' 'va' 'vc'  recorded solo violin / viola / cello, bowed model        needs dirs.vn / va / vc
 *   'bed'   string section (3 detuned players per note), event.k = 'vn' | 'va' | 'vc'
 *   'ens' 'hn'      recorded string ensemble / French horn, held notes       needs dirs.ens / hn
 *   'fpf'   formula piano (additive, inharmonic partials; no samples)
 *   'pluck' formula harp / guitar / pizzicato (Karplus–Strong), event.tone = 'harp' | 'guitar' | 'pizz'
 *   'bell'  formula celesta / glockenspiel (modal), event.tone = 'celesta' | 'glock'
 *
 * Every number here was tuned by rendering and measuring (see references/truetouch.md). No dependencies.
 * Exposes window.TrueTouch (or module.exports).
 */
(function (root) {
'use strict';
const SR = 44100;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
function rng32(seed) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function pick(rng, w) {
  let s = 0; for (const x of w) s += x;
  let r = rng() * s;
  for (let i = 0; i < w.length; i++) { r -= w[i]; if (r <= 0) return i; }
  return w.length - 1;
}
// Voss–McCartney 1/f noise, unit variance: row j is re-rolled every 2^j steps (Hennig 2011: human timing drifts as 1/f)
function voss(rng, n, rows = 5) {
  const r = Array.from({ length: rows }, () => rng() - 0.5), out = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < rows; j++) if (i % (1 << j) === 0) r[j] = rng() - 0.5;
    out.push(r.reduce((a, b) => a + b, 0));
  }
  const mu = out.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(out.reduce((a, b) => a + (b - mu) ** 2, 0) / n) || 1;
  return out.map(v => (v - mu) / sd);
}
const archAt = (u, peak) => Math.sin(Math.PI * clamp(u < peak ? 0.5 * u / peak : 0.5 + 0.5 * (u - peak) / (1 - peak), 0, 1));

// =====================================================================================================================
// Layer 3: sound. Self-contained (no outer references) so that its source text can run inside a Web Worker.
// =====================================================================================================================
function dspFactory(scope) {
  'use strict';
  const SR = 44100;
  let BANK = null;
  const smooth01 = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  // mix groups: level, reverb send, pan (−1 left … 1 right). Levels were set by rendering each layer alone and measuring.
  const DEFAULT_MIX = {
    pf: { g: 1.0, send: 0.24 },
    fpf: { g: 1.0, send: 0.26 },
    solo_vn: { g: 0.89, send: 0.42, pan: -0.28 },
    solo_va: { g: 0.89, send: 0.42, pan: 0.05 },
    solo_vc: { g: 0.92, send: 0.40, pan: 0.3 },
    bvn: { g: 0.19, send: 0.55, pan: -0.5 },
    bva: { g: 0.21, send: 0.55, pan: 0.12 },
    bvc: { g: 0.25, send: 0.50, pan: 0.45 },
    ens: { g: 0.42, send: 0.55, width: 0.85 },
    hn: { g: 0.34, send: 0.60, pan: 0.18 },
    pluck: { g: 0.14, send: 0.34, pan: 0.32 },
    bell: { g: 0.7, send: 0.48, pan: -0.15 },
  };
  let MIX = DEFAULT_MIX;
  const cubic = (x, k, f) => { const a0 = x[k - 1], a1 = x[k], a2 = x[k + 1], a3 = x[k + 2]; return (((0.5 * (a3 - a0) + 1.5 * (a1 - a2)) * f + (a0 - 2.5 * a1 + 2 * a2 - 0.5 * a3)) * f + 0.5 * (a2 - a0)) * f + a1; };
  const pickZone = (list, m) => {
    let best = null, bd = 1e9;
    for (const s of list) { const out = m >= s.klo && m <= s.khi ? 0 : 1; const d = out * 100 + Math.abs(m - s.root); if (d < bd) { bd = d; best = s; } }
    return best;
  };
  // round robin: the rr-th recording among those within 3 semitones of the key (nearest first)
  const pickRR = (list, m, rr) => {
    if (!rr) return pickZone(list, m);
    const c = list.map(s => ({ s, d: (m >= s.klo && m <= s.khi ? 0 : 100) + Math.abs(m - s.root) })).sort((a, z) => a.d - z.d);
    const alt = c.filter(q => Math.abs(m - q.s.root) <= 3);
    return (alt.length ? alt[rr % alt.length] : c[0]).s;
  };
  function rng32(seed) {
    return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  // slow 1/f-like noise for one note: octave-spaced sines with power falling as 1/f, unit standard deviation
  function slowNoise(seed, fLo) {
    const r = rng32(Math.floor(seed * 1e6) | 0), parts = [];
    for (let k = 0; k < 5; k++) parts.push({ f: fLo * Math.pow(2, k) * (0.85 + 0.3 * r()), a: Math.pow(2, -k / 2), p: 6.2832 * r() });
    const norm = 1 / Math.sqrt(parts.reduce((s, q) => s + q.a * q.a / 2, 0));
    return t => { let s = 0; for (const q of parts) s += q.a * Math.sin(6.2832 * q.f * t + q.p); return s * norm; };
  }
  const panGains = pan => { const p = Math.max(-1, Math.min(1, pan)); return [Math.cos((p + 1) * Math.PI / 4) * Math.SQRT2, Math.sin((p + 1) * Math.PI / 4) * Math.SQRT2]; };
  // the damper model: e.damps = [[startSec, endSec|null, tau], …] relative to the onset; each multiplies the level by
  // exp(−dt/tau) while it is active (key released, pedal up, re-strike)
  function damperEnv(e, nMax, floor) {
    const D = (e.damps || []).map(([a, b, tau]) => ({ a: Math.round(a * SR), b: b === null ? Infinity : Math.round(b * SR), f: Math.exp(-1 / (tau * SR)) }));
    const env = new Float32Array(nMax);
    let lvl = 1, n = nMax;
    for (let i = 0; i < nMax; i++) {
      for (const d of D) if (i >= d.a && i < d.b) lvl *= d.f;
      env[i] = lvl;
      if ((i & 255) === 0 && i > 0 && lvl < floor) { n = i; break; }
    }
    return { env, n };
  }

  // ----- the recorded grand piano (MF/FF), re-pitched by at most three semitones, shaped by the pedal and damper model.
  // TrueTouch: a quick repeat of a key takes the next recording in the rotation and sits 1.5 cents off; the treble reaches
  // The recording's own spectrum is kept: a softer touch is darker, and nothing else is taken from the top.
  // e.sing (0–1): the recording's fall is taken back by this share of its depth (a line can only sing if a note is still
  // sounding when the next one comes); e.att (s): a soft touch's slower onset. Both default to 0.
  function levelCurve(s) {
    if (s.curve) return s.curve;
    const H = 256, W = 1024, n = Math.floor(s.L.length / H), raw = new Float32Array(n);
    let ref = 1e-9;
    for (let k = 0; k < n; k++) {
      let e2 = 0, c = 0;
      for (let i = k * H; i < Math.min(s.L.length, k * H + W); i += 2) { e2 += s.L[i] * s.L[i] + s.R[i] * s.R[i]; c += 2; }
      raw[k] = Math.sqrt(e2 / Math.max(1, c)) + 1e-9;
      if (k * H < 0.12 * SR && raw[k] > ref) ref = raw[k];
    }
    const out = new Float32Array(n), half = Math.round(0.15 * SR / H);   // smooth over 0.3 s, so the beating of the strings stays
    for (let k = 0; k < n; k++) { let d = 0, c = 0; for (let j = Math.max(0, k - half); j <= Math.min(n - 1, k + half); j++) { d += Math.log10(raw[j] / ref); c++; } out[k] = Math.min(0, 20 * d / c); }
    s.curve = out;
    return out;
  }
  function pianoNote(e, bank) {
    const m = e.m, v = Math.max(0.05, Math.min(1, e.v)), rr = e.rr || 0, cents = [0, 1.5, -1.5][rr % 3];
    const wFF = bank.FF.length ? smooth01((v - 0.58) / 0.3) : 0;
    const layers = [[pickRR(bank.MF, m, rr), 1 - wFF]];
    if (wFF > 0.01) layers.push([pickRR(bank.FF, m, rr), wFF]);
    let nMax = 0;
    for (const [s] of layers) { const ratio = Math.pow(2, ((m - s.root) * 100 + s.tune + cents) / 1200); nMax = Math.max(nMax, Math.floor((s.L.length - 3) / ratio)); }
    nMax = Math.min(nMax, Math.ceil(Math.min(10, e.hold + 8) * SR));
    const { env, n } = damperEnv(e, nMax, 1e-3);
    const L = new Float32Array(n), R = new Float32Array(n);
    for (const [s, w0] of layers) {
      const ratio = Math.pow(2, ((m - s.root) * 100 + s.tune + cents) / 1200), xl = s.L, xr = s.R, w = w0 * (s.gain || 1);
      let pos = 1;
      for (let i = 0; i < n; i++) {
        const k = Math.floor(pos), f = pos - k;
        if (k + 2 >= xl.length) break;
        L[i] += w * cubic(xl, k, f); R[i] += w * cubic(xr, k, f);
        pos += ratio;
      }
    }
    const fc = (e.uc ? 0.6 : 1) * (2500 + 16000 * Math.pow(v, 1.4)), al = 1 - Math.exp(-2 * Math.PI * Math.min(fc, 18000) / SR);
    const amp = Math.pow(v, 2.2) * 2.8 * (MIX[e.k] || MIX.pf).g * (e.g || 1), fadeN = Math.min(n, Math.floor(0.03 * SR));
    let zl = 0, zr = 0;
    for (let i = 0; i < n; i++) {
      zl += al * (L[i] - zl); zr += al * (R[i] - zr);
      const g = env[i] * amp * (i > n - fadeN ? (n - i) / fadeN : 1);
      L[i] = zl * g; R[i] = zr * g;
    }
    if (e.sing) {
      const s0 = layers[0][0], C = levelCurve(s0), ratio = Math.pow(2, ((m - s0.root) * 100 + s0.tune + cents) / 1200), last = C.length - 1;
      for (let i = 0; i < n; i++) { const f = i * ratio / 256, k = Math.min(last - 1, Math.floor(f)), d = C[k] + (C[k + 1] - C[k]) * (f - k), lift = Math.pow(10, e.sing * Math.min(36, -d) / 20); L[i] *= lift; R[i] *= lift; }
    }
    if (e.att) { const na = Math.min(n, Math.round(e.att * SR)); for (let i = 0; i < na; i++) { const w = 0.5 - 0.5 * Math.cos(Math.PI * i / na); L[i] *= w; R[i] *= w; } }
    return { L, R };
  }

  // ----- the formula piano: inharmonic partials (Fletcher), stretched tuning, two-stage decay, three detuned strings,
  // key-bed thump and felt noise. Used when no samples are available, or on purpose for a "digital" colour.
  const stretchCents = m => 3.5e-4 * Math.pow(m - 64, 3);
  const keyCents = m => 3 * ((((Math.sin(m * 12.9898) * 43758.5453) % 1) + 1) % 1 - 0.5);
  const inharm = m => (m >= 60 ? 4e-4 * Math.pow(2, (m - 60) / 10) : 4e-4 * Math.pow(2, (m - 60) / 24));
  const tauAfter = m => 14 * Math.pow(2, -(m - 36) / 15) * (m >= 60 ? 1.3 : 1);
  function formulaPianoNote(e) {
    const m = e.m, v = Math.max(0.05, Math.min(1, e.v)), uc = e.uc || 0, rng = rng32(Math.floor((e.ph || 0.5) * 1e7) + m);
    const f0 = 440 * Math.pow(2, (m - 69) / 12 + (stretchCents(m) + keyCents(m)) / 1200);
    const B = inharm(m), tau2 = tauAfter(m), tau1 = tau2 / 8, rho = 0.4 + 0.12 * uc;
    const nMax = Math.ceil(Math.min(10, e.hold + (m >= 89 ? 6 : 10)) * SR);
    const de = damperEnv(e, nMax, 3e-4), env = de.env, n = de.n;
    const out = new Float32Array(n);
    const fc = (600 + 4500 * v * v) * (1 - 0.4 * uc), x0 = 0.118 + 0.012 * rng();
    const nStr = m >= 46 ? 3 : m >= 34 ? 2 : 1, dc = 0.25 + 0.9 * rng();
    const cents = nStr === 3 ? [-dc, (rng() - 0.5) * 0.3, dc * (0.7 + 0.6 * rng())] : nStr === 2 ? [-dc / 2, dc / 2] : [0];
    const decVar = cents.map(() => 0.95 + 0.1 * rng());
    for (let k = 1; k <= 30; k++) {
      const fk = k * f0 * Math.sqrt(1 + B * k * k);
      if (fk > 11000) break;
      const A = Math.abs(Math.sin(k * Math.PI * x0)) * Math.pow(k, -0.8) / (1 + (fk / fc) ** 2);
      if (A < 1e-3) continue;
      const damp = 1 + 0.25 * (k - 1), multi = k <= 8 ? cents.length : 1;
      for (let si = 0; si < multi; si++) {
        const ratio = multi > 1 ? Math.pow(2, cents[si] / 1200) : 1, dv = multi > 1 ? decVar[si] : 1;
        const w = 2 * Math.PI * fk * ratio / SR, c = Math.cos(w), s = Math.sin(w);
        const r1 = Math.exp(-damp * dv / (tau1 * SR)), r2 = Math.exp(-damp * dv / (tau2 * SR));
        let x = 1, y = 0, a1 = A * (1 - rho) / multi, a2 = A * rho / multi;
        for (let i0 = 0; i0 < n; i0 += 1024) {
          const i1 = Math.min(n, i0 + 1024);
          for (let i = i0; i < i1; i++) { out[i] += (a1 + a2) * y; const nx = x * c - y * s; y = x * s + y * c; x = nx; a1 *= r1; a2 *= r2; }
          if ((a1 + a2) * env[i1 - 1] < 2e-6) break;
        }
      }
    }
    let lp = 0, hp = 0, px = 0;
    const tn = Math.min(n, Math.floor(0.06 * SR)), ng = 0.017 * v * (1 - 0.6 * uc);
    for (let i = 0; i < tn; i++) {
      const t = i / SR, x = rng() * 2 - 1;
      lp += 0.35 * (x - lp); hp = 0.6 * (hp + lp - px); px = lp;
      out[i] += 0.022 * v * Math.sin(2 * Math.PI * 92 * t) * Math.exp(-t / 0.018) + (t < 0.005 ? ng * hp * (1 - t / 0.005) : 0);
    }
    const amp = v * v * 0.55 * MIX.fpf.g * (e.g || 1), atk = Math.max(8, Math.floor((0.003 + 0.005 * (1 - v)) * SR)), fadeN = Math.min(n, Math.floor(0.05 * SR));
    for (let i = 0; i < n; i++) { let g = env[i] * amp; if (i < atk) g *= i / atk; if (i > n - fadeN) g *= (n - i) / fadeN; out[i] *= g; }
    const [gl, gr] = panGains((m - 64) / 60), L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = out[i] * gl; R[i] = out[i] * gr; }
    return { L, R, body: true };
  }
  // the formula piano's soundboard: broad wooden resonances and air absorption above 9 kHz (applied to its own bus)
  function soundboard(L, R) {
    const res = [[95, 2.5, 0.04], [190, 3, 0.03], [380, 3.5, 0.08], [620, 4, 0.07], [1150, 4, 0.06], [2600, 2, 0.06]];
    for (const ch of [L, R]) {
      const n = ch.length, add = new Float32Array(n);
      for (const [f, q, g] of res) {
        const w = 2 * Math.PI * f / SR, al = Math.sin(w) / (2 * q), a0 = 1 + al;
        const b0 = al / a0, b2 = -al / a0, a1 = -2 * Math.cos(w) / a0, a2 = (1 - al) / a0;
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        for (let i = 0; i < n; i++) { const x = ch[i], y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; add[i] += g * y; }
      }
      const a = 1 - Math.exp(-2 * Math.PI * 9000 / SR);
      let lp = 0;
      for (let i = 0; i < n; i++) { lp += a * (0.85 * ch[i] + add[i] - lp); ch[i] = lp; }
    }
  }

  // ----- TrueTouch bowed string. The recordings had their own vibrato flattened when they were loaded, so everything
  // that moves is played here: the bow (attack, pressure, release), the left hand (vibrato, slides) and the room.
  // e: { k (bank), mx (mix group), m, v, dur (s until the bow leaves), rel, type: 'det' | 'chg' | 'slur', att, noise,
  //      mdv (dB swell), gFrom/gMs (slide in), gTo/gOut (slide out under a slur), vib: {delay, ramp, rate, depth, widen},
  //      cents, rr, ph, pan }
  function stringNote(e, list) {
    const s = pickRR(list, e.m, e.rr || 0), mix = MIX[e.mx] || { g: 0.89, send: 0.42, pan: 0 };   // unknown group: a solo default
    const v = Math.max(0.03, Math.min(1, e.v)), dur = Math.max(0.05, e.dur), rel = Math.max(0.03, e.rel);
    const n = Math.ceil((dur + rel + 0.01) * SR);
    const L = new Float32Array(n);
    const x = s.L, N = x.length, X = Math.round(0.08 * SR), E = N - Math.round(0.1 * SR);
    const kLoops = Math.floor((E - s.loopStart - 0.06 * SR) / s.loopLen), J = s.loopLen > 0 && kLoops >= 1 ? kLoops * s.loopLen : 0;   // no loop: the note ends with the recording
    const base = (e.m - s.root) * 100 + s.tune + (e.cents || 0);
    const vb = e.vib || null, hasVib = vb && dur >= 0.3;
    const nzR = slowNoise(e.ph + 0.17, 0.35), nzD = slowNoise(e.ph + 0.41, 0.25), nzL = slowNoise(e.ph + 0.73, 0.3);
    let p = Math.max(1, (e.type === 'det' ? 0 : e.type === 'chg' ? 0.08 : 0.3) * SR), q = -1, xf = 0, end = n, vphi = 6.2832 * ((e.ph * 3.7) % 1);
    const vibOut = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let c = base;
      if (e.gMs && t < e.gMs) c += (e.gFrom - e.m) * 100 * (1 - smooth01(t / e.gMs));
      if (e.gOut && t > dur) c += (e.gTo - e.m) * 100 * smooth01((t - dur) / e.gOut);
      if (hasVib) {
        const rate = vb.rate * (1 + 0.05 * nzR(t)), ramp = smooth01((t - vb.delay) / vb.ramp);
        const widen = t > dur * 0.7 ? 1 + (vb.widen - 1) * smooth01((t - dur * 0.7) / Math.max(0.05, dur * 0.3 + rel)) : 1;
        vphi += 6.2832 * rate / SR;
        const vd = vb.depth * (1 + 0.15 * nzD(t)) * ramp * widen;
        c += vd * Math.sin(vphi);
        vibOut[i] = vd > 0 ? Math.sin(vphi - 0.6) * vd : 0;
      }
      const r = Math.pow(2, c / 1200);
      if (q < 0 && J > 0 && p >= E - X * r) { q = p - J; xf = 0; }
      if (p + 3 >= N || (q >= 0 && q + 3 >= N)) { end = i; break; }
      const k = Math.floor(p), f = p - k;
      let y = cubic(x, k, f);
      if (q >= 0) { const kq = Math.floor(q), fq = q - kq, w = xf / X; y += (cubic(x, kq, fq) - y) * w; }
      L[i] = y;
      p += r;
      if (q >= 0) { q += r; if (++xf >= X) { p = q; q = -1; } }
    }
    const amp = v * v * (s.gain || 1) * mix.g * (e.g || 1), att = Math.max(0.004, e.att), mdv = e.mdv || 0;
    const solo = String(e.mx).startsWith('solo');
    const fc = (solo ? 1200 + 6200 * Math.pow(v, 1.4) : 1000 + 5000 * Math.pow(v, 1.4)), al = 1 - Math.exp(-2 * Math.PI * fc / SR);
    const nr = rng32(Math.floor(e.ph * 9e5) | 0);
    let z1 = 0, z2 = 0, nl = 0, nh = 0, np = 0;
    const nAmp = (e.noise || 0) * s.rms * 5;
    const aN = 1 - Math.exp(-2 * Math.PI * 2200 / SR), aNh = 1 - Math.exp(-2 * Math.PI * 500 / SR);
    for (let i = 0; i < n; i++) {
      const t = i / SR, u = Math.min(1, t / dur);
      let g;
      if (e.type === 'det') g = t < att ? 0.5 - 0.5 * Math.cos(Math.PI * t / att) : 1;
      else g = t < att ? Math.sin(0.5 * Math.PI * t / att) : 1;                                // equal-power join
      if (e.type === 'chg' && t < 0.045) g *= 1 - 0.22 * Math.sin(Math.PI * t / 0.045);          // bow-change dip ≈ 2.5 dB
      let db = 0;
      if (mdv) db += mdv * (Math.sin(Math.PI * (u < 0.4 ? 0.5 * u / 0.4 : 0.5 + 0.5 * (u - 0.4) / 0.6)) - 0.15);   // messa di voce
      db += 0.18 * nzL(t) + 0.018 * vibOut[i];
      g *= Math.pow(10, db / 20);
      if (t > dur) g *= e.slurOut ? Math.cos(0.5 * Math.PI * Math.min(1, (t - dur) / rel)) : 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, (t - dur) / rel));
      if (i >= end - 64) g *= Math.max(0, (end - i) / 64);
      z1 += al * (L[i] - z1); z2 += al * (z1 - z2);
      let y = z2 * g;
      if (nAmp && t < 0.06) { const w = nr() * 2 - 1; nl += aN * (w - nl); nh += aNh * (nl - nh); np = nl - nh; y += nAmp * np * Math.exp(-t / 0.014) * (t < 0.003 ? t / 0.003 : 1); }
      L[i] = y * amp;
    }
    const [gl, gr] = panGains((mix.pan || 0) + (e.pan || 0)), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { R[i] = L[i] * gr; L[i] *= gl; }
    return { L, R };
  }

  // ----- held recordings (horn, string ensemble): an attack, a swell and a release over the looped sample
  function heldNote(e, list) {
    const s = pickZone(list, e.m), mix = MIX[e.mx] || { g: 0.4, send: 0.5, pan: 0 };   // unknown group (organ, winds…): set its level with opts.mix
    const v = Math.max(0.03, Math.min(1, e.v)), att = Math.max(0.004, e.att), rel = Math.max(0.04, e.rel), dur = Math.max(0.05, e.dur);
    const ratio0 = Math.pow(2, ((e.m - s.root) * 100 + s.tune + (e.cents || 0)) / 1200);
    const n = Math.ceil((dur + rel + 0.01) * SR);
    const L = new Float32Array(n), R = new Float32Array(n);
    const xl = s.L, xr = s.R || s.L, stereo = !!s.R, N = xl.length, X = Math.round(0.08 * SR);
    const E = N - Math.round(0.1 * SR);
    const kLoops = Math.floor((E - s.loopStart - 0.06 * SR) / s.loopLen), J = s.loopLen > 0 && kLoops >= 1 ? kLoops * s.loopLen : 0;   // no loop: the note ends with the recording
    const nz = slowNoise(e.ph + 0.29, 0.2);
    let p = Math.max(1, (e.off || 0) * SR), q = -1, xf = 0, end = n;
    for (let i = 0; i < n; i++) {
      const t = i / SR, dr = nz(t), r = ratio0 * (1 + 1.0e-3 * dr);
      if (q < 0 && J > 0 && p >= E - X * r) { q = p - J; xf = 0; }
      if (p + 3 >= N || (q >= 0 && q + 3 >= N)) { end = i; break; }
      const k = Math.floor(p), f = p - k;
      let yl = cubic(xl, k, f), yr = stereo ? cubic(xr, k, f) : yl;
      if (q >= 0) { const kq = Math.floor(q), fq = q - kq, w = xf / X; const zl = cubic(xl, kq, fq), zr = stereo ? cubic(xr, kq, fq) : zl; yl += (zl - yl) * w; yr += (zr - yr) * w; }
      L[i] = yl * (1 + 0.04 * dr); R[i] = yr * (1 + 0.04 * dr);
      p += r;
      if (q >= 0) { q += r; if (++xf >= X) { p = q; q = -1; } }
    }
    const amp = v * v * (s.gain || 1) * mix.g * (e.g || 1);
    const fc = e.k === 'hn' ? 700 + 5200 * v * v : 1400 + 8000 * Math.pow(v, 1.4), al = 1 - Math.exp(-2 * Math.PI * Math.min(fc, 18000) / SR);
    let zl = 0, zr = 0, zl2 = 0, zr2 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let g = t < att ? 0.5 - 0.5 * Math.cos(Math.PI * t / att) : 1;
      if (e.sw) g *= 1 + e.sw * (Math.sin(Math.PI * Math.min(1, t / dur)) - 0.35);
      if (t > dur) g *= 0.5 + 0.5 * Math.cos(Math.PI * Math.min(1, (t - dur) / rel));
      if (i >= end - 64) g *= Math.max(0, (end - i) / 64);
      zl += al * (L[i] - zl); zr += al * (R[i] - zr); zl2 += al * (zl - zl2); zr2 += al * (zr - zr2);
      L[i] = zl2 * g * amp; R[i] = zr2 * g * amp;
    }
    if (!stereo) { const [gl, gr] = panGains(mix.pan || 0); for (let i = 0; i < n; i++) { L[i] *= gl; R[i] *= gr; } }
    else if (mix.width !== undefined) { const a = (1 + mix.width) / 2, b = (1 - mix.width) / 2; for (let i = 0; i < n; i++) { const l = L[i], rr = R[i]; L[i] = a * l + b * rr; R[i] = b * l + a * rr; } }
    return { L, R };
  }

  // ----- formula plucked string (Karplus–Strong with a fractional-delay allpass, a pluck-position shape, and a player
  // damping the string at e.dur). harp: long and round; guitar: medium; pizz: short
  function pluckNote(e) {
    const tone = e.tone || 'harp', f = 440 * Math.pow(2, (e.m - 69) / 12) * Math.pow(2, (e.cents || 0) / 1200);
    const P = SR / f, N = Math.max(2, Math.floor(P - 0.6)), D = P - 0.5 - N, C = (1 - D) / (1 + D);
    const T60 = tone === 'pizz' ? Math.min(1.6, 0.35 + 90 / f) : tone === 'guitar' ? Math.min(4, 0.8 + 260 / f) : Math.min(6, 1.2 + 420 / f);
    const rho = Math.pow(0.001, 1 / (f * T60)), rng = rng32(Math.floor((e.ph || 0.37) * 1e7) + e.m);
    const hold = e.dur && e.dur > 0 ? e.dur : T60, n = Math.ceil(Math.min(T60 * 1.1, hold + 0.6) * SR);
    const buf = new Float32Array(N), pos = (tone === 'harp' ? 0.5 : 0.2) + 0.06 * rng();
    for (let i = 0; i < N; i++) { const x = i / N; buf[i] = (x < pos ? x / pos : (1 - x) / (1 - pos)) - 0.5 + 0.04 * (rng() - 0.5); }
    let mean = 0; for (let i = 0; i < N; i++) mean += buf[i]; mean /= N; for (let i = 0; i < N; i++) buf[i] -= mean;
    let idx = 0, prev = 0, ax = 0, ay = 0, lp = 0;
    const v = Math.max(0.03, Math.min(1, e.v)), soft = (tone === 'harp' ? 0.15 : 0.25) + 0.5 * v, g = v * 1.6 * MIX.pluck.g * (e.g || 1);
    const out = new Float32Array(n), dampAt = Math.floor(hold * SR), dampF = Math.exp(-1 / (0.12 * SR));
    let dmp = 1;
    for (let i = 0; i < n; i++) {
      const cur = buf[idx], avg = 0.5 * (cur + prev); prev = cur;
      const ap = C * avg + ax - C * ay; ax = avg; ay = ap;
      buf[idx] = rho * ap; if (++idx === N) idx = 0;
      lp += soft * (cur - lp);
      if (i > dampAt) dmp *= dampF;
      out[i] = lp * g * dmp * (i < 40 ? i / 40 : 1);
    }
    const [gl, gr] = panGains((MIX.pluck.pan || 0) + (e.m - 64) / 90), L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = out[i] * gl; R[i] = out[i] * gr; }
    return { L, R };
  }

  // ----- formula struck bar (modal synthesis): celesta (a bar over a wooden resonator, nearly harmonic) or glockenspiel
  // (free steel bar, partials 1 : 2.76 : 5.40 : 8.93), with a soft mallet click
  function bellNote(e) {
    const tone = e.tone || 'celesta', f0 = 440 * Math.pow(2, (e.m - 69) / 12);
    const modes = tone === 'glock' ? [[1, 1, 1], [2.76, 0.32, 0.45], [5.40, 0.14, 0.25], [8.93, 0.06, 0.15]] : [[1, 1, 1], [2.0, 0.1, 0.6], [4.0, 0.1, 0.35], [10.2, 0.02, 0.12]];
    const tau = (tone === 'glock' ? 3.2 : 2.2) * Math.pow(2, -(e.m - 72) / 24), v = Math.max(0.03, Math.min(1, e.v));
    const hold = e.dur && e.dur > 0 ? e.dur : 99, n = Math.ceil(Math.min(tau * 5, hold + 0.5) * SR), out = new Float32Array(n);
    for (const [r, a, td] of modes) {
      const f = f0 * r; if (f > 16000) continue;
      const w = 2 * Math.PI * f / SR, c = Math.cos(w), s = Math.sin(w), dk = Math.exp(-1 / (tau * td * SR)), amp = a * (0.5 + 0.5 * v * (r > 1 ? v : 1));
      let x = 1, y = 0, g = amp;
      for (let i = 0; i < n; i++) { out[i] += g * y; const nx = x * c - y * s; y = x * s + y * c; x = nx; g *= dk; if (g < 1e-5) break; }
    }
    const rng = rng32(Math.floor((e.ph || 0.61) * 1e7) + e.m);
    let lp = 0;
    for (let i = 0; i < Math.min(n, 0.006 * SR); i++) { lp += 0.5 * ((rng() * 2 - 1) - lp); out[i] += 0.08 * v * lp * (1 - i / (0.006 * SR)); }
    const g = v * v * MIX.bell.g * (e.g || 1), dampAt = Math.floor(hold * SR), dampF = Math.exp(-1 / (0.08 * SR));
    let dmp = 1;
    for (let i = 0; i < n; i++) { if (i > dampAt) dmp *= dampF; out[i] *= g * dmp * (i < 24 ? i / 24 : 1); }
    const [gl, gr] = panGains((MIX.bell.pan || 0) + (e.m - 72) / 80), L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = out[i] * gl; R[i] = out[i] * gr; }
    return { L, R };
  }

  // 8-line feedback delay network with a Householder matrix; the input is high-passed at 220 Hz so the bass does not
  // build up in the tail. Defaults: RT60 2.0 s, damping 0.5, 28 ms pre-delay
  function fdnReverb(L, R, RT = 2.0, damp = 0.5, preS = 0.028) {
    const n = L.length, N = 8, lens = [1433, 1601, 1867, 2053, 2251, 2399, 2617, 2797];
    const g = lens.map(l => Math.pow(10, -3 * l / (SR * RT)));
    const bufs = lens.map(l => new Float32Array(l)), idx = new Int32Array(N), lp = new Float64Array(N), y = new Float64Array(N);
    const apL = [142, 107, 379, 277], apB = apL.map(l => new Float32Array(l)), apI = new Int32Array(4);
    const pre = Math.round(preS * SR), oL = new Float32Array(n), oR = new Float32Array(n);
    const aH = 1 - Math.exp(-2 * Math.PI * 220 / SR);
    let hs = 0;
    for (let i = 0; i < n; i++) {
      let x = i >= pre ? 0.5 * (L[i - pre] + R[i - pre]) : 0;
      hs += aH * (x - hs); x -= hs;
      for (let k = 0; k < 4; k++) { const b = apB[k][apI[k]], v = x + 0.7 * b; apB[k][apI[k]] = v; x = b - 0.7 * v; if (++apI[k] === apL[k]) apI[k] = 0; }
      let s = 0;
      for (let j = 0; j < N; j++) { y[j] = bufs[j][idx[j]]; lp[j] = y[j] * (1 - damp) + lp[j] * damp; s += lp[j]; }
      s *= 2 / N;
      for (let j = 0; j < N; j++) { bufs[j][idx[j]] = 0.35 * x + g[j] * (lp[j] - s); if (++idx[j] === lens[j]) idx[j] = 0; }
      oL[i] = y[0] - y[1] + y[2] - y[3] + y[4] - y[5] + y[6] - y[7];
      oR[i] = y[0] + y[1] - y[2] - y[3] + y[4] + y[5] - y[6] - y[7];
    }
    return [oL, oR];
  }
  // RBJ cookbook biquad, in place: 'peak' (peaking EQ), 'shelf' (high shelf), 'lp' or 'hp'; gain in dB
  function biquad(x, type, f0, q, dB = 0) {
    const A = Math.pow(10, dB / 40), w = 2 * Math.PI * f0 / SR, cw = Math.cos(w), al = Math.sin(w) / (2 * q);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'peak') { b0 = 1 + al * A; b1 = -2 * cw; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cw; a2 = 1 - al / A; }
    else if (type === 'lp' || type === 'hp') { const s = type === 'lp' ? 1 - cw : 1 + cw; b0 = s / 2; b1 = type === 'lp' ? s : -s; b2 = s / 2; a0 = 1 + al; a1 = -2 * cw; a2 = 1 - al; }
    else { const sA = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) + (A - 1) * cw + sA); b1 = -2 * A * ((A - 1) + (A + 1) * cw); b2 = A * ((A + 1) + (A - 1) * cw - sA); a0 = (A + 1) - (A - 1) * cw + sA; a1 = 2 * ((A - 1) - (A + 1) * cw); a2 = (A + 1) - (A - 1) * cw - sA; }
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) { const xi = x[i], y = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = xi; y2 = y1; y1 = y; x[i] = y; }
  }
  const rms = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i] + (b ? b[i] * b[i] : 0); return Math.sqrt(s / (a.length * (b ? 2 : 1))) || 1e-12; };
  // small speakers: the bass an ear can rebuild from its harmonics, and a little body. No treble is taken away.
  function phoneChain(L, R, n, o = {}) {
    const lo = new Float32Array(n);
    for (let i = 0; i < n; i++) lo[i] = 0.5 * (L[i] + R[i]);
    biquad(lo, 'lp', 140, 0.707); biquad(lo, 'lp', 140, 0.707);
    const loRms = rms(lo), aA = Math.exp(-1 / (0.005 * SR)), aR = Math.exp(-1 / (0.08 * SR)), hm = new Float32Array(n);
    let env = 0;
    for (let i = 0; i < n; i++) {
      const ax = Math.abs(lo[i]); env = ax > env ? aA * env + (1 - aA) * ax : aR * env + (1 - aR) * ax;
      const Ev = Math.max(env, 1e-5), xx = Math.max(-1, Math.min(1, lo[i] / Ev));
      hm[i] = Ev * (0.6 * (2 * xx * xx - 1) + 0.45 * (4 * xx * xx * xx - 3 * xx));
    }
    biquad(hm, 'hp', 150, 0.707); biquad(hm, 'hp', 150, 0.707); biquad(hm, 'lp', 600, 0.707);
    const gH = Math.pow(10, -1 / 20) * loRms / rms(hm);
    for (let i = 0; i < n; i++) { L[i] += hm[i] * gH; R[i] += hm[i] * gH; }
    for (const ch of [L, R]) biquad(ch, 'peak', 300, 0.6, o.body ?? 1.5);
  }

  // opts: { mix: {group: {g, send, pan, width}} overrides, reverb: {rt, damp, pre, wetDb}, phone: true,
  //         peak: 0.84 (−1.5 dBFS), knee: 0.74, raw: false (return the mix before normalisation, for stems) }
  function render(events, finalEnd, onProgress, opts) {
    opts = opts || {};
    MIX = {};
    for (const k in DEFAULT_MIX) MIX[k] = Object.assign({}, DEFAULT_MIX[k], (opts.mix || {})[k] || {});
    for (const k in opts.mix || {}) if (!MIX[k]) MIX[k] = Object.assign({ g: 1, send: 0.3 }, opts.mix[k]);
    const bank = BANK || opts.bank || {};
    const n = Math.ceil((finalEnd + 5) * SR);
    const L = new Float32Array(n), R = new Float32Array(n), SL = new Float32Array(n), SRr = new Float32Array(n);
    let BL = null, BR = null;
    events.forEach((e, idx) => {
      const off = Math.max(0, Math.round(e.t * SR));
      if (off >= n) return;
      let st;
      if (e.damps && e.k !== 'fpf') { if (!bank[e.k] || !bank[e.k].MF) throw new Error(`samples for '${e.k}' not loaded (dirs.${e.k})`); st = pianoNote(e, bank[e.k]); }   // piano and any other struck/plucked sample set (manifest with a layer column)
      else if (e.k === 'fpf') st = formulaPianoNote(e);
      else if (e.k === 'pluck') st = pluckNote(e);
      else if (e.k === 'bell') st = bellNote(e);
      else { if (!bank[e.k] || !bank[e.k].length) throw new Error(`samples for '${e.k}' not loaded`); st = e.bw ? stringNote(e, bank[e.k]) : heldNote(e, bank[e.k]); }
      const grp = e.damps || e.k === 'pluck' || e.k === 'bell' ? e.k : (e.mx || e.k);
      const sd = (MIX[grp] || { send: 0.3 }).send, m = Math.min(st.L.length, n - off);
      let dL = L, dR = R;
      if (st.body) { if (!BL) { BL = new Float32Array(n); BR = new Float32Array(n); } dL = BL; dR = BR; }
      for (let i = 0; i < m; i++) { const l = st.L[i], r = st.R[i]; dL[off + i] += l; dR[off + i] += r; SL[off + i] += l * sd; SRr[off + i] += r * sd; }
      if (onProgress && idx % 25 === 0) onProgress(0.8 * idx / events.length);
    });
    if (BL) { soundboard(BL, BR); for (let i = 0; i < n; i++) { L[i] += BL[i]; R[i] += BR[i]; } }
    // the hall: wet about −11 dB under the dry signal
    const rv = opts.reverb || {};
    const dry = rms(L, R), [wL, wR] = fdnReverb(SL, SRr, rv.rt || 2.0, rv.damp ?? 0.5, rv.pre ?? 0.028), gW = Math.pow(10, (rv.wetDb ?? -11) / 20) * dry / rms(wL, wR);
    for (let i = 0; i < n; i++) { L[i] += wL[i] * gW; R[i] += wR[i] * gW; }
    if (onProgress) onProgress(0.92);
    // tone for small speakers: a phone plays almost nothing under 200 Hz and resonates at 2–5 kHz.
    // (1) missing-fundamental bass: the band under 140 Hz drives Chebyshev T2 and T3 on its own envelope-normalised
    //     signal, so each bass partial f adds 2f and 3f at the note's own level; kept to 150–600 Hz, −1 dB re the low band;
    // (2) +3.5 dB at 300 Hz (Q 0.6), −4.5 dB at 3.2 kHz (Q 0.7), a −3 dB high shelf from 7 kHz
    if (opts.phone !== false) phoneChain(L, R, n);
    if (onProgress) onProgress(0.97);
    let peak = 1e-9;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    if (opts.raw) return { L, R, stats: { seconds: +(n / SR).toFixed(2), nan: 0, peak } };
    // master: the loudest sample at −1.5 dBFS so an AAC encoder's overshoot cannot clip; a soft knee above 0.74
    const g = (opts.peak || 0.84) / peak, fadeN = Math.floor(2.5 * SR), kn = opts.knee || 0.74;
    const knee = xv => { const ax = Math.abs(xv); return ax < kn ? xv : Math.sign(xv) * (kn + 0.18 * Math.tanh((ax - kn) / 0.18)); };
    let nan = 0;
    for (let i = 0; i < n; i++) {
      const f = i > n - fadeN ? Math.pow((n - i) / fadeN, 2) : 1;
      L[i] = knee(L[i] * g) * f; R[i] = knee(R[i] * g) * f;
      if (L[i] !== L[i] || R[i] !== R[i]) nan++;
    }
    return { L, R, stats: { seconds: +(n / SR).toFixed(2), nan, gain: g } };
  }

  if (scope && typeof scope.importScripts === 'function') {
    scope.onmessage = ev => {
      const d = ev.data;
      if (d.type === 'bank') { BANK = d.bank; scope.postMessage({ type: 'bankok' }); return; }
      try {
        const out = render(d.events, d.finalEnd, p => scope.postMessage({ type: 'progress', p }), d.opts);
        scope.postMessage({ type: 'done', L: out.L, R: out.R, stats: out.stats }, [out.L.buffer, out.R.buffer]);
      } catch (err) { scope.postMessage({ type: 'error', message: String(err) }); }
    };
  }
  return { render, SR, setBank: b => { BANK = b; }, biquad, phoneChain, pianoNote };
}

// =====================================================================================================================
// Samples: MuseScore General extracts, one folder per instrument with manifest.tsv (see references/timbres.md)
// =====================================================================================================================
// A bowed recording in MuseScore General carries ±20 cents of vibrato from its first millisecond and loops one vibrato
// cycle, which is what makes it sound like a machine. The vibrato is taken out here so the player model can start it
// late, ramp it in and let it drift: pitch tracked every 128 samples, the recording re-read at a speed that cancels the
// wobble, the level ripple divided out, and a new loop of a whole number of periods (≈ 0.5 s) made.
function flattenBowed(x, f0) {
  const N = x.length, lag0 = SR / f0, hop = 128, W = Math.max(256, Math.round(lag0 * 3)), lo = Math.floor(lag0 * 0.92), hi = Math.ceil(lag0 * 1.08);
  const nf = Math.max(2, Math.floor((N - W - hi - 2) / hop)), fr = new Float64Array(nf);
  let last = f0;
  for (let j = 0; j < nf; j++) {
    const i0 = j * hop, rv = [];
    for (let l = lo; l <= hi; l++) { let s = 0, a = 0, b = 0; for (let i = 0; i < W; i += 2) { const p = x[i0 + i], q = x[i0 + i + l]; s += p * q; a += p * p; b += q * q; } rv.push(s / Math.sqrt(a * b + 1e-15)); }
    let bk = 0; for (let k = 1; k < rv.length; k++) if (rv[k] > rv[bk]) bk = k;
    let lag = lo + bk;
    if (bk > 0 && bk < rv.length - 1) { const y0 = rv[bk - 1], y1 = rv[bk], y2 = rv[bk + 1], d = y0 - 2 * y1 + y2; if (d < 0) lag += 0.5 * (y0 - y2) / d; }
    fr[j] = rv[bk] > 0.7 ? SR / lag : last; last = fr[j];
  }
  const fm = Float64Array.from(fr, (_, j) => { const w = []; for (let k = -2; k <= 2; k++) w.push(fr[Math.max(0, Math.min(nf - 1, j + k))]); return w.sort((a, z) => a - z)[2]; });
  const fc = [...fm.slice(Math.floor(0.15 * SR / hop))].sort((a, z) => a - z)[Math.floor((nf - Math.floor(0.15 * SR / hop)) / 2)];
  const fAt = pos => { const fj = (pos - W / 2) / hop; if (fj <= 0) return fm[0]; if (fj >= nf - 1) return fm[nf - 1]; const j = Math.floor(fj), u = fj - j; return fm[j] + (fm[j + 1] - fm[j]) * u; };
  const out = [];
  for (let p = 1; p + 3 < N;) {
    const k = Math.floor(p), f = p - k, a0 = x[k - 1], a1 = x[k], a2 = x[k + 1], a3 = x[k + 2];
    out.push((((0.5 * (a3 - a0) + 1.5 * (a1 - a2)) * f + (a0 - 2.5 * a1 + 2 * a2 - 0.5 * a3)) * f + 0.5 * (a2 - a0)) * f + a1);
    p += fc / fAt(p);
  }
  const y = Float32Array.from(out), M = y.length, P = Math.max(2, Math.round(SR / fc));
  const e = new Float32Array(M); let acc = 0;
  for (let i = 0; i < M; i++) { acc += y[i] * y[i] - (i >= P ? y[i - P] * y[i - P] : 0); e[i] = Math.sqrt(Math.max(acc, 0) / P); }
  const E = Float32Array.from(e), aS = Math.exp(-1 / (0.25 * SR));
  for (let i = 1; i < M; i++) E[i] = aS * E[i - 1] + (1 - aS) * E[i];
  for (let i = M - 2; i >= 0; i--) E[i] = aS * E[i + 1] + (1 - aS) * E[i];
  const Em = [...E.slice(Math.floor(0.3 * SR))].sort((a, z) => a - z)[Math.floor((M - Math.floor(0.3 * SR)) / 2)] || 1e-6;
  for (let i = 0; i < M; i++) { const t = i / SR, w = smooth((t - 0.1) / 0.1), tgt = E[i] + (Em - E[i]) * smooth((t - 0.1) / 0.2); if (w > 0 && e[i] > 1e-6) y[i] *= 1 + w * (clamp(tgt / e[i], 0.5, 2) - 1); }
  const nPer = Math.max(1, Math.round(0.5 * fc)), loopLen = nPer * SR / fc, loopStart = Math.min(1.0 * SR, M - loopLen - 0.25 * SR);
  return { y, loopStart, loopLen, fc };
}
// bowed sample sets: vibrato flattened at load, played by the bow model. Add your own key before loading, e.g. TT.BOWED.add('erhu')
const BOWED = new Set(['vn', 'va', 'vc']);
const bankCache = new Map();
// dirs: { pf: 'samples/piano', vn: 'samples/violin', va: 'samples/viola', vc: 'samples/cello', ens: 'samples/ensemble', hn: 'samples/horn' }
// (any subset). Returns { pf: {MF, FF}, vn: [...], … } with every recording level-matched.
function loadBank(dirs, o = {}) {
  const key = JSON.stringify(dirs);
  if (bankCache.has(key)) return bankCache.get(key);
  const p = (async () => {
    const oc = new OfflineAudioContext(2, 1, SR), bank = {};
    const lists = await Promise.all(Object.entries(dirs).map(async ([k, dir]) => {
      const res = await fetch(`${dir}/manifest.tsv`);
      if (!res.ok) throw new Error(`cannot read ${dir}/manifest.tsv (${res.status}) — serve the page over http`);
      const [hdr, ...lines] = (await res.text()).trim().split('\n'), cols = hdr.split('\t');
      return lines.map(l => { const r = {}; l.split('\t').forEach((v, i) => { r[cols[i]] = v; }); r.k = k; r.dir = dir; return r; });
    }));
    const rows = lists.flat();
    let done = 0;
    await Promise.all(rows.map(async r => {
      const name = /\.(m4a|mp4|wav|flac|ogg|oga|mp3)$/i.test(r.file) ? r.file : r.file + '.m4a';   // the file column may carry its own extension
      const res = await fetch(`${r.dir}/${name}`);
      if (!res.ok) throw new Error(`cannot read ${r.dir}/${name} (${res.status})`);
      const buf = await oc.decodeAudioData(await res.arrayBuffer());
      const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
      let s0 = 0; while (s0 < L.length && Math.abs(L[s0]) < 2e-4 && (!R || Math.abs(R[s0]) < 2e-4)) s0++;   // encoder priming
      s0 = Math.max(0, s0 - 24);
      let Ls = L.slice(s0), Rs = R ? R.slice(s0) : null, loopStart = Math.max(0, (+r.loopStart || 0) * SR - s0), loopLen = (+r.loopLen || 0) * SR;
      if (BOWED.has(r.k)) {
        const f0 = 440 * Math.pow(2, (+r.root - 69) / 12 - (+r.tune) / 1200), fl = flattenBowed(Ls, f0);
        Ls = fl.y; loopStart = fl.loopStart; loopLen = fl.loopLen;
      }
      // loudness of the sample: the attack for the piano (first 0.3 s), the sustain for bowed and blown notes
      const struck = !!r.layer, a = struck ? 0 : Math.floor(0.35 * SR), nE = Math.min(Ls.length - a, Math.floor((struck ? 0.3 : 0.8) * SR));
      let e2 = 0; for (let i = a; i < a + nE; i++) e2 += Ls[i] * Ls[i] + (Rs ? Rs[i] * Rs[i] : Ls[i] * Ls[i]);
      const s = { root: +r.root, tune: +r.tune, klo: +r.klo, khi: +r.khi, rms: Math.sqrt(e2 / (2 * nE)) || 1e-6, L: Ls, R: struck ? (Rs || Ls) : Rs };
      if (struck) { bank[r.k] = bank[r.k] || { MF: [], FF: [] }; bank[r.k][r.layer === 'FF' ? 'FF' : 'MF'].push(s); }   // a layer column: struck or plucked, played like the piano
      else { s.loopStart = loopStart; s.loopLen = loopLen; (bank[r.k] = bank[r.k] || []).push(s); }
      done++; if (o.onProgress) o.onProgress(done / rows.length, done, rows.length);
    }));
    // the recordings arrive in whatever order they finish decoding; sort them, or a key that lies exactly between two
    // recordings would pick a different one on each page load (the audio would differ slightly from load to load)
    const byRoot = (a, z) => a.root - z.root || a.tune - z.tune;
    for (const k in bank) { if (bank[k].MF) { bank[k].MF.sort(byRoot); bank[k].FF.sort(byRoot); } else bank[k].sort(byRoot); }
    // piano attacks on one smooth curve (−0.06 dB per semitone toward the treble, FF +4 dB) against a fixed reference;
    // every string and horn sample to the same sustain level
    for (const k in bank) if (bank[k].MF) for (const layer of ['MF', 'FF']) for (const s of bank[k][layer]) s.gain = (0.105 / s.rms) * Math.pow(10, (-(s.root - 72) * 0.06 + (layer === 'FF' ? 4 : 0)) / 20);
    for (const k in bank) if (!bank[k].MF) for (const s of bank[k]) s.gain = 0.12 / s.rms;
    return bank;
  })();
  bankCache.set(key, p);
  p.catch(() => bankCache.delete(key));
  return p;
}

// =====================================================================================================================
// Layer 2: performance (TrueTouch). Notated notes in beats → performed events in seconds.
// =====================================================================================================================
// A note as the composer writes it:
//   { inst, voice ('mel' | 'inner' | 'acc' | 'bass' | …), xb (start, beats from 0), lb (length, beats), m (MIDI), v (0–1),
//     hand?   (player id for the 1/f timing drift; default: piano melody / m ≥ 60 → 'R', else 'L'; others → inst)
//     legato? last? (phrase end: released at 82%), art? (fraction held when not legato, default 0.9), roll? (s), g? (gain)
//     bowed (vn/va/vc/bed): type 'det' | 'chg' | 'slur', phraseEnd?, gFrom?+gMs? (slide in), dsOf? (double stop: the other note),
//                           k (for 'bed': which section 'vn' | 'va' | 'vc'), mdv? (swell dB)
//     held (ens/hn): leg? (joined to the previous note), sw? (swell)
//     pluck/bell: tone?, damp? (beats until the player damps it; default: let it ring) }
// The plan:
//   { bpm, beatsPerBar (4), bars, seed,
//     tempo?: xb → factor (1 = nominal, 1.1 = 10 % slower here); see tempoCurve(),
//     sections: [{ id, name?, from, to (bars), f: [start, end] velocity factor, texture: 'busy' | 'quiet' | 'open', dB? (target re climax) }],
//     changes?: beats where the harmony changes (the pedal is changed there; default every bar),
//     pedal?: { lift: 0.16, busy: 0.9, quiet: 2.0 }, tail?: seconds of ring after the last note ends (2.5),
//     dropRepeats?: true (thin out accompaniment re-strikes) }
function tempoCurve(o = {}) {
  const P = o.phraseBeats || 16, peak = o.peak ?? 0.27;
  return xb => {
    const p = (xb % P) / P;
    let r = 0.06 * (0.5 - archAt(p, peak));                    // move toward the phrase peak, relax after it
    if (p < 0.0625) r += 0.05 * (1 - p / 0.0625);              // a small hesitation as each phrase begins
    if (p > 0.875) r += 0.22 * ((p - 0.875) / 0.125) ** 2;     // breathe at the end of the phrase
    for (const [a, b, dr] of o.spans || []) if (xb >= a && xb < b) r += typeof dr === 'function' ? dr(xb) : dr;
    if (o.ritFrom !== undefined && xb >= o.ritFrom) r += (o.ritAmount ?? 0.6) * Math.min(1, (xb - o.ritFrom) / (o.ritBeats || 14)) ** 2;
    for (const pk of o.peaks || []) r += 0.14 * Math.exp(-(((xb - pk + 0.25) / 0.45) ** 2));   // linger on high notes
    return 1 + r;
  };
}
function timeMap(plan, totalBeats) {
  const DX = 1 / 96, spb = 60 / plan.bpm, tf = plan.tempo || (() => 1), n = Math.ceil((totalBeats + 16) / DX) + 2, TM = new Float64Array(n);
  for (let i = 1; i < n; i++) TM[i] = TM[i - 1] + DX * spb * tf((i - 0.5) * DX);
  const tAt = xb => { const f = clamp(xb, 0, (n - 2) * DX) / DX, i = Math.floor(f); return TM[i] + (TM[i + 1] - TM[i]) * (f - i); };
  const beatAt = t => { let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; TM[m] <= t ? lo = m : hi = m; } return lo * DX; };
  return { tAt, beatAt };
}
const travel = v => 0.022 + 0.085 * (1 - v) ** 2;            // hammer travel time (Goebl 2001): louder lands sooner
const tauD = m => (m >= 89 ? null : m >= 72 ? 0.05 : m >= 48 ? 0.07 : 0.10);   // damper speed by register; no dampers above F6
// held instruments: attack [base, extra when soft] (s), attack and sample offset when joined (leg), release, release when joined
const HELD = {
  ens: { att: [0.30, 0.35], legAtt: 0.18, legOff: 0.12, rel: 0.9, legRel: 0.35 },
  hn: { att: [0.06, 0.08], legAtt: 0.045, legOff: 0.06, rel: 0.35, legRel: 0.12 },
  other: { att: [0.05, 0.08], legAtt: 0.04, legOff: 0.05, rel: 0.4, legRel: 0.12 },
};
const SIG = { R: 0.009, L: 0.009, vn: 0.012, va: 0.012, vc: 0.012, bed: 0.014, ens: 0.014, hn: 0.012, pluck: 0.01, bell: 0.01 };

function perform(notesIn, plan) {
  const bpb = plan.beatsPerBar || 4, seed = plan.seed || 1, totalBeats = (plan.bars || Math.ceil(Math.max(...notesIn.map(n => n.xb + n.lb)) / bpb)) * bpb;
  const { tAt, beatAt } = timeMap(plan, totalBeats);
  const secs = plan.sections || [{ id: 'all', from: 0, to: totalBeats / bpb, f: [1, 1], texture: 'quiet' }];
  const secAt = xb => secs.find(s => xb >= s.from * bpb && xb < s.to * bpb) || secs[secs.length - 1];
  const fAt = xb => { const s = secAt(xb), f = s.f || [1, 1], u = clamp((xb - s.from * bpb) / Math.max(1e-6, (s.to - s.from) * bpb), 0, 1); return f[0] + (f[1] - f[0]) * u; };
  const STRUCK = new Set(['pf', 'fpf', ...(plan.struck || [])]), isPf = e => STRUCK.has(e.inst);   // plan.struck: other sample sets played like the piano
  const isHeld = e => !isPf(e) && !BOWED.has(e.inst) && e.inst !== 'bed' && e.inst !== 'pluck' && e.inst !== 'bell';
  const ev = notesIn.map(n => Object.assign({}, n));
  notesIn.forEach((n, i) => { ev[i]._src = n; });
  for (const e of ev) if (e.dsOf) e.dsOf = ev.find(q => q._src === e.dsOf) || null;
  const log = { merged: 0, dropped: 0, rr: 0 };
  // (1) one key cannot be struck twice at once: piano strikes of one key within 0.13 beats merge (the melody wins)
  ev.sort((a, z) => a.xb - z.xb);
  {
    const seen = new Map(), keep = [];
    for (const e of ev) {
      if (!isPf(e)) { keep.push(e); continue; }
      const p = seen.get(e.inst + e.m);
      if (p && e.xb - p.xb < 0.13) {
        const lb = Math.max(p.lb, e.xb + e.lb - p.xb), v = Math.max(p.v, e.v);
        if (e.voice === 'mel' && p.voice !== 'mel') Object.assign(p, e, { xb: p.xb });
        p.lb = lb; p.v = v; log.merged++; continue;
      }
      seen.set(e.inst + e.m, e); keep.push(e);
    }
    ev.length = 0; ev.push(...keep);
  }
  // (2) a sequencer re-strikes one recording on every beat; a pianist does not. An accompaniment strike is dropped when
  // the same key was struck ≥ 3 times in the last 4 beats and once within the last 1.5 beats
  if (plan.dropRepeats !== false) {
    const hist = new Map(), keep = [];
    for (const e of ev) {
      if (!isPf(e)) { keep.push(e); continue; }
      const h = (hist.get(e.inst + e.m) || []).filter(x => e.xb - x < 4);
      if (e.voice !== 'mel' && h.length >= 3 && h.some(x => e.xb - x < 1.5)) { log.dropped++; continue; }
      h.push(e.xb); hist.set(e.inst + e.m, h); keep.push(e);
    }
    ev.length = 0; ev.push(...keep);
  }
  // (3) the section plan (top-down loudness), then 1/f imperfection per player (Hennig 2011)
  for (const e of ev) if (!e.dsOf) e.v = clamp(e.v * fAt(e.xb), 0.03, 1);
  for (const e of ev) if (e.dsOf) e.v = clamp(e.dsOf.v * 0.78, 0.03, 1);
  const handOf = e => e.hand || (isPf(e) ? (e.voice === 'mel' || e.m >= 60 ? 'R' : 'L') : e.inst);
  const players = [...new Set(ev.map(handOf))];
  const fT = {}, fV = {}, iH = {};
  players.forEach((p, i) => { fT[p] = voss(rng32(seed * 7 + 21 + i), 2048); fV[p] = voss(rng32(seed * 7 + 41 + i), 2048); iH[p] = 0; });
  for (const e of ev) {
    if (e.dsOf) continue;
    const h = handOf(e), k = iH[h]++ % 2048;
    if (e.voice !== 'mel') e.v = clamp(e.v * (1 + 0.07 * fV[h][k]), 0.03, 1);
    e.err = (SIG[h] ?? 0.01) * fT[h][k];
  }
  // (4) the pedal: up 40 ms after each harmony change, down 0.16 s later. Busy textures change every half bar and are
  // half pedalled (a released key fades with τ ≈ 0.9 s); quiet ones are pedalled deep (τ ≈ 2 s, the bass ×1.5); 'open'
  // sections ring until the next harmony change
  const ped = Object.assign({ lift: 0.16, busy: 0.9, quiet: 2.0 }, plan.pedal || {});
  const changes = new Set((plan.changes || Array.from({ length: totalBeats / bpb }, (_, b) => b * bpb)).map(x => Math.round(x * 96)));
  const liftsB = new Set();
  for (let xb = 0; xb < totalBeats; xb += bpb / 2) {
    const s = secAt(xb), onBar = Math.abs(xb % bpb) < 1e-9, ch = [...changes].some(c => Math.abs(c / 96 - xb) < 1e-6);
    if (s.texture === 'open') { if (ch && xb > 0) liftsB.add(xb); }
    else if (ch || (onBar && xb > 0) || s.texture === 'busy') liftsB.add(xb);
  }
  for (const c of changes) if (c > 0) liftsB.add(c / 96);
  const lifts = [...liftsB].map(xb => tAt(xb) + 0.04).sort((a, z) => a - z), LIFT = ped.lift;
  const depthOf = xb => { const s = secAt(xb); return s.texture === 'open' ? null : s.texture === 'busy' ? ped.busy : (s.pedalDepth || ped.quiet); };
  const phR = rng32(seed * 17 + 3), T0 = travel(0.5), spb = 60 / plan.bpm;
  for (const e of ev) {
    if (e.dsOf) continue;
    const t0 = tAt(e.xb), t1 = tAt(e.xb + e.lb), span = t1 - t0;
    if (isPf(e)) {
      e.t = Math.max(0, t0 + (e.roll || 0) + e.err + travel(e.v) - T0);
      // Jacobs & Bullock 1997: legato overlap 25–70 ms, growing with the interval; KTH punctuation: a phrase end at 82 %
      e.dur = Math.max(0.08, e.legato ? (e.last ? span * 0.82 : span + Math.min(0.07, 0.025 + 0.04 * span)) : span * (e.art ?? 0.9));
      const up = e.t + e.dur, td = tauD(e.m), dp = depthOf(e.xb);
      e.damps = [];
      if (td) {
        if (dp) e.damps.push([up - e.t, null, dp * (e.m < 48 ? 1.5 : 1)]);
        for (const p of lifts) { if (p + LIFT <= up) continue; if (p > e.t + 12) break; e.damps.push([Math.max(p, up) - e.t, p + LIFT - e.t, td]); }
      }
      e.ph = phR();
    } else if (BOWED.has(e.inst) || e.inst === 'bed') {
      const v = e.v, solo = e.inst !== 'bed';
      e.type = e.type || 'det'; e.ph = phR(); e.cents = (phR() - 0.5) * (solo ? 4 : 2);
      if (solo) {
        // the bow: a fresh stroke speaks in 40–120 ms (quicker when louder) with a little rosin noise; a bow change or
        // a slur joins in 45 ms. It lifts over 80–250 ms (longest at a phrase end) into the hall.
        e.att = e.type === 'det' ? 0.12 - 0.08 * clamp(v, 0, 1) : 0.045;
        e.noise = e.type === 'det' ? 0.15 : 0;
        e.rel = e.phraseEnd ? 0.25 : 0.14;
        e.mdv = e.mdv ?? (span > 1.2 ? 3 : span > 0.6 ? 2 : 0);
        // vibrato: starts 150–300 ms in, ramps in over 300 ms, 5–6.5 Hz, ±15–30 cents, drifting; continues under a slur;
        // a phrase-end note widens a little as it fades
        const rate = 5.2 + 0.9 * ((e.xb * 0.618) % 1), depth = 15 + 9 * clamp(v, 0, 1) + (e.inst === 'vc' ? 3 : 0);
        e.vib = e.type === 'slur' ? { delay: 0.03, ramp: 0.12, rate, depth, widen: e.phraseEnd ? 1.3 : 1 } : { delay: 0.15 + 0.15 * (1 - clamp(v, 0, 1)), ramp: 0.3, rate, depth, widen: e.phraseEnd ? 1.3 : 1 };
        e.k = e.inst; e.mx = e.mx || 'solo_' + e.inst;
      } else {
        // the section: slow swells, long releases, a gentle join at chord changes; vibrato per player at render
        e.att = e.type === 'det' ? 0.25 + 0.2 * (1 - clamp(v, 0, 1)) : 0.12;
        e.rel = 0.6;
        e.mdv = e.mdv ?? (e.lb >= 2 ? 3 : 1.5);
        e.k = e.k || 'vn'; e.mx = e.mx || 'b' + e.k;
      }
      e.bw = true;
      e.t = Math.max(0, t0 + e.err - (e.type === 'det' ? 0.3 * e.att : 0.01));
      e.dur = Math.max(0.1, t1 - e.t);
    } else if (isHeld(e)) {   // held recordings: ens, hn and any other sustained sample set (organ, winds, choir…)
      const v = e.v, k = e.inst, H = HELD[k] || HELD.other, base = H.att;
      e.att = e.leg ? H.legAtt : base[0] + base[1] * (1 - v);
      e.off = e.leg ? H.legOff : 0;
      e.rel = H.rel;
      e.t = Math.max(0, t0 + e.err - (e.leg ? 0.015 : 0.3 * e.att));
      e.dur = Math.max(0.1, t1 - e.t);
      e.cents = (phR() - 0.5) * 4; e.ph = phR(); e.k = k; e.mx = e.mx || k;
    } else {   // pluck, bell: the player damps after e.damp beats if given, else the note rings
      e.t = Math.max(0, t0 + (e.roll || 0) + e.err);
      e.ring = e.damp !== undefined ? tAt(e.xb + e.damp) - t0 : 0;
      e.dur = Math.max(0.1, span);
      e.ph = phR(); e.cents = (phR() - 0.5) * 3;
    }
  }
  // joins between consecutive solo bowed notes of one instrument: a slur starts the new note as the old one leaves and
  // slides the old one toward the new pitch; a bow change overlaps by 10 ms; otherwise a small breath (40 ms)
  for (const inst of BOWED) {
    const solo = ev.filter(e => e.inst === inst && !e.dsOf).sort((a, z) => a.xb - z.xb);
    for (let i = 0; i + 1 < solo.length; i++) {
      const a = solo[i], z = solo[i + 1];
      if (Math.abs(a.xb + a.lb - z.xb) > 1e-6) { a.dur = Math.max(0.1, a.dur - 0.04); continue; }
      if (z.type === 'slur') { a.dur = Math.max(0.1, z.t - a.t); a.rel = 0.05; a.gOut = 0.05; a.gTo = z.m; a.slurOut = true; }
      else if (z.type === 'chg') { a.dur = Math.max(0.1, z.t - a.t + 0.01); a.rel = 0.06; }
    }
  }
  // section notes joined to the next chord tone of the same section; held notes joined under leg
  for (const k of ['vn', 'va', 'vc']) {
    const bed = ev.filter(e => e.inst === 'bed' && e.k === k).sort((a, z) => a.xb - z.xb);
    for (const e of bed) { const nx = bed.find(q => q !== e && q.type !== 'det' && Math.abs(q.xb - (e.xb + e.lb)) < 1e-6); if (nx) { e.dur = Math.max(0.1, nx.t - e.t + 0.02); e.rel = 0.12; } }
  }
  for (const e of ev) if (isHeld(e)) {
    const nx = ev.find(q => q !== e && q.inst === e.inst && q.leg && Math.abs(q.xb - (e.xb + e.lb)) < 1e-6 && Math.abs(q.m - e.m) <= 9);
    if (nx) { e.dur = Math.max(0.1, nx.t - e.t + 0.04); e.rel = (HELD[e.inst] || HELD.other).legRel; }
    else if (e.inst !== 'ens') e.dur = Math.max(0.1, e.dur - 0.05);   // a small breath before the next note
  }
  // double stops: the same bow and the same hand — same timing, envelope and vibrato, 3 cents apart
  for (const e of ev) if (e.dsOf) {
    const o = e.dsOf;
    Object.assign(e, { inst: o.inst, k: o.k, mx: o.mx, bw: true, t: o.t, dur: o.dur, att: o.att, rel: o.rel, noise: (o.noise || 0) * 0.7, type: o.type, vib: o.vib && Object.assign({}, o.vib, { depth: o.vib.depth * 0.9 }), ph: o.ph, cents: (o.cents || 0) + 3, mdv: o.mdv, slurOut: false, gMs: 0, gOut: 0 });
  }
  // the end of the piece: everything still ringing fades from the final time
  const lastEnd = Math.max(...ev.map(e => e.t + e.dur));
  const finalEnd = lastEnd + (plan.tail ?? 2.5);
  for (const e of ev) if (isPf(e)) { const td = tauD(e.m); if (finalEnd > e.t) e.damps.push([finalEnd - e.t, null, Math.max(td || 0.3, 0.35)]); }
  ev.sort((a, z) => a.t - z.t);
  // re-striking a key that still sounds: the old vibration gives way with τ ≈ 0.1 s (not a 50 ms cut), and a repeat
  // within 2.5 s takes the next recording in the rotation (round robin)
  const byPitch = new Map();
  ev.filter(isPf).forEach(e => { const key = e.inst + e.m; if (!byPitch.has(key)) byPitch.set(key, []); byPitch.get(key).push(e); });
  for (const list of byPitch.values()) for (let i = 0; i + 1 < list.length; i++) {
    const gap = list[i + 1].t - list[i].t;
    if (gap < 12) list[i].damps.push([Math.max(0.01, gap), null, 0.1]);
    list[i + 1].rr = gap < 2.5 ? ((list[i].rr || 0) + 1) % 3 : 0;
    if (list[i + 1].rr) log.rr++;
  }
  for (const e of ev) delete e._src;
  return { events: ev, finalEnd, tAt, beatAt, barAt: t => beatAt(t) / bpb, plan, sections: secs, beatsPerBar: bpb, totalBeats, log, spb };
}

// performed events → the worker's note list. A section ('bed') note becomes three players: detuned 4–8 cents either
// way, bows landing 5–15 ms apart, each with its own vibrato and its own recording (neighbouring sample roots)
function toPayload(events) {
  const out = [];
  for (const e of events) {
    if (e.damps) { out.push({ k: e.inst, t: e.t, m: e.m, v: e.v, g: e.g || 1, hold: e.dur, damps: e.damps, uc: e.uc || 0, rr: e.rr || 0, ph: e.ph }); continue; }
    if (e.inst === 'pluck' || e.inst === 'bell') { out.push({ k: e.inst, t: e.t, m: e.m, v: e.v, g: e.g || 1, dur: e.ring || 0, tone: e.tone, cents: e.cents, ph: e.ph }); continue; }
    if (!e.bw) { out.push({ k: e.k, mx: e.mx, t: e.t, m: e.m, v: e.v, g: e.g || 1, dur: e.dur, att: e.att, rel: e.rel, off: e.off, sw: e.sw || 0, cents: e.cents, ph: e.ph }); continue; }
    const base = { k: e.k, mx: e.mx, bw: true, m: e.m, g: e.g || 1, dur: e.dur, rel: e.rel, type: e.type, att: e.att, noise: e.noise || 0, mdv: e.mdv || 0, slurOut: !!e.slurOut, gFrom: e.gFrom, gMs: e.gMs || 0, gTo: e.gTo, gOut: e.gOut || 0 };
    if (e.inst !== 'bed') { out.push(Object.assign(base, { t: e.t, v: e.v, vib: e.vib, cents: e.cents, ph: e.ph, rr: 0 })); continue; }
    const r = rng32(Math.floor(e.ph * 1e7) + 11);
    for (let p = 0; p < 3; p++) {
      const det = (p % 2 ? 1 : -1) * (4 + 4 * r()), lag = p ? 0.005 + 0.010 * r() : 0;
      out.push(Object.assign({}, base, {
        t: e.t + lag, v: e.v * 0.76, cents: (e.cents || 0) + det, ph: (e.ph + 0.31 * (p + 1)) % 1, rr: p, pan: (p - 1) * 0.12,
        vib: { delay: 0.2 + 0.25 * r(), ramp: 0.35, rate: 4.9 + 1.1 * r(), depth: 10 + 7 * r(), widen: 1 },
      }));
    }
  }
  return out;
}

// =====================================================================================================================
// Rendering, playback, files
// =====================================================================================================================
let worker = null, workerBankKey = null, localDsp = null;
// perf: from perform(); o: { dirs (sample folders; only those the score needs are loaded), mix, reverb, phone, raw, onProgress }
async function render(perf, o = {}) {
  const used = new Set(perf.events.map(e => (e.inst === 'bed' ? e.k : e.inst)));
  const dirs = {};
  for (const k of Object.keys(o.dirs || {})) if (used.has(k)) dirs[k] = o.dirs[k];
  for (const k of used) if (!['fpf', 'pluck', 'bell'].includes(k) && !dirs[k]) throw new Error(`the score uses '${k}' but no sample folder was given (o.dirs.${k})`);
  const bank = Object.keys(dirs).length ? await loadBank(dirs, { onProgress: o.onLoad }) : {}, key = JSON.stringify(dirs);
  const payload = toPayload(perf.events), opts = { mix: o.mix, reverb: o.reverb, phone: o.phone, raw: o.raw, peak: o.peak };
  const local = () => { if (!localDsp) localDsp = dspFactory(null); localDsp.setBank(bank); return localDsp.render(payload, perf.finalEnd, o.onProgress, opts); };
  if (worker === null) {
    try { worker = new Worker(URL.createObjectURL(new Blob(['(' + dspFactory.toString() + ')(self);'], { type: 'text/javascript' }))); }
    catch (e) { worker = false; }
  }
  if (worker && workerBankKey !== key) {
    try {
      await new Promise((res, rej) => { worker.onmessage = e => (e.data.type === 'bankok' ? res() : rej(new Error('bank'))); worker.onerror = e => { e.preventDefault(); rej(new Error('worker')); }; worker.postMessage({ type: 'bank', bank }); });
      workerBankKey = key;
    } catch (err) { worker.terminate(); worker = false; }
  }
  const t0 = performance.now();
  const done = out => Object.assign(out, { ms: Math.round(performance.now() - t0), seconds: out.L.length / SR });
  if (!worker) return new Promise((res, rej) => setTimeout(() => { try { res(done(local())); } catch (err) { rej(err); } }, 30));
  return new Promise((resolve, reject) => {
    worker.onmessage = e => {
      const d = e.data;
      if (d.type === 'progress') o.onProgress && o.onProgress(d.p);
      else if (d.type === 'done') resolve(done(d));
      else reject(new Error(d.message));
    };
    worker.onerror = e => { e.preventDefault(); worker.terminate(); worker = false; try { resolve(done(local())); } catch (err) { reject(err); } };
    worker.postMessage({ type: 'render', events: payload, finalEnd: perf.finalEnd, opts });
  });
}

let actx = null, src = null, startAt = 0;
const playBuffers = new WeakMap();
// from: seconds into the piece to start at. time() is the position in the piece; −1 once it has stopped.
function play(out, onEnd, from = 0) {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume();
  stop();
  let buf = playBuffers.get(out);
  if (!buf) { buf = actx.createBuffer(2, out.L.length, SR); buf.copyToChannel(out.L, 0); buf.copyToChannel(out.R, 1); playBuffers.set(out, buf); }
  src = actx.createBufferSource(); src.buffer = buf; src.connect(actx.destination);
  src.onended = () => { src = null; onEnd && onEnd(); };
  startAt = actx.currentTime + 0.08; src.start(startAt, from);
  return { time: () => (src ? from + Math.max(0, actx.currentTime - startAt) : -1) };
}
// A timeline the listener can drag. range: <input type="range">; o: { now, end (elements for the clock), marks (element for
// section ticks), seconds, ticks: [seconds, …], onScrub(t) while dragging, onSeek(t) on release }. Returns { set(t), dragging() }.
function seekBar(range, o) {
  const clock = s => { const m = Math.floor(s / 60), q = Math.floor(s % 60); return `${m}:${q < 10 ? '0' : ''}${q}`; };
  let drag = false;
  range.min = 0; range.max = 1000; range.step = 1; range.disabled = false;
  if (o.end) o.end.textContent = clock(o.seconds);
  if (o.marks) o.marks.innerHTML = (o.ticks || []).map(a => `<i style="left:${(100 * a / o.seconds).toFixed(2)}%"></i>`).join('');
  const at = () => (+range.value / 1000) * o.seconds;
  range.addEventListener('input', () => { drag = true; if (o.now) o.now.textContent = clock(at()); if (o.onScrub) o.onScrub(at()); });
  range.addEventListener('change', () => { drag = false; if (o.onSeek) o.onSeek(at()); });
  return { set(s) { if (drag) return; range.value = Math.round(1000 * s / o.seconds); if (o.now) o.now.textContent = clock(s); }, dragging: () => drag };
}
function stop() { if (src) { src.onended = null; try { src.stop(); } catch (e) {} src = null; } }

function encodeWav(L, R) {
  const n = L.length, buf = new ArrayBuffer(44 + n * 4), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, SR, true);
  v.setUint32(28, SR * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 4, true);
  for (let i = 0, o = 44; i < n; i++, o += 4) { v.setInt16(o, clamp(L[i], -1, 1) * 32767, true); v.setInt16(o + 2, clamp(R[i], -1, 1) * 32767, true); }
  return new Blob([buf], { type: 'audio/wav' });
}
// Save a Blob: through the claude.ai downloads capability when the page runs as an Artifact, else a download link
async function saveBlob(blob, filename) {
  const host = window.claude && typeof window.claude.use === 'function' ? window.claude : null;
  if (host) {
    const dl = await host.use('downloads');
    if (!dl) return { ok: false, reason: 'unavailable' };
    try { await dl.save({ filename, data: blob }); return { ok: true }; }
    catch (e) { return { ok: false, reason: (e && e.code) || 'error' }; }
  }
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  return { ok: true };
}
// Hand a Blob to the local helper (scripts/serve_receive.py): POST /save?name=… writes it to its output folder
async function postBlob(blob, name, base = '') {
  const r = await fetch(`${base}/save?name=${encodeURIComponent(name)}`, { method: 'POST', body: blob });
  const result = await r.json();
  if (!r.ok) throw new Error(result.error || 'Save failed');
  return result;
}

// Check an exported file in the browser, for machines without ffmpeg: decodes its audio track and reports the peak.
// src: a Blob, an ArrayBuffer or a URL. A master at −1.5 dBFS should decode under −1 dBFS with no full-scale samples.
async function checkMedia(src) {
  const ab = src instanceof ArrayBuffer ? src : src instanceof Blob ? await src.arrayBuffer() : await (await fetch(src)).arrayBuffer();
  const buf = await new OfflineAudioContext(2, 1, SR).decodeAudioData(ab.slice(0));
  let peak = 0, full = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const x = buf.getChannelData(c); for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; if (a >= 0.99997) full++; } }
  return { bytes: ab.byteLength, seconds: +buf.duration.toFixed(2), channels: buf.numberOfChannels, peak_dBFS: +(20 * Math.log10(peak || 1e-9)).toFixed(2), fullScaleSamples: full };
}

// ----- MP4: WebCodecs H.264 + AAC into mp4-muxer (load https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.js);
// MediaRecorder in real time as the fallback. draw(g, W, H, t) paints one frame for time t (seconds of the audio).
const yieldTask = () => new Promise(r => { const ch = new MessageChannel(); ch.port1.onmessage = () => r(); ch.port2.postMessage(0); });
const waitDequeue = enc => new Promise(r => { let done = false; const h = () => { if (done) return; done = true; enc.removeEventListener('dequeue', h); r(); }; enc.addEventListener('dequeue', h); yieldTask().then(() => { if (enc.encodeQueueSize <= 2) h(); }); });
async function pickVideoConfig(W, H, FPS) {
  if (typeof VideoEncoder !== 'function' || typeof AudioEncoder !== 'function' || typeof AudioData !== 'function' || !root.Mp4Muxer) return null;
  let video = null, audio = null;
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.42e01f']) {
    const c = { codec, width: W, height: H, bitrate: 4_000_000, framerate: FPS, avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) { video = c; break; } } catch (e) {}
  }
  const a = { codec: 'mp4a.40.2', sampleRate: SR, numberOfChannels: 2, bitrate: 192000 };
  try { if ((await AudioEncoder.isConfigSupported(a)).supported) audio = a; } catch (e) {}
  return video && audio ? { video, audio } : null;
}
// o: { W: 1280, H: 720, FPS: 30, seconds (export only the start, for tests), onProgress(p, t, dur) } → { blob, bytes, seconds, codec, route, ms }
async function exportMp4(out, draw, o = {}) {
  const W = o.W || 1280, H = o.H || 720, FPS = o.FPS || 30, t0 = performance.now();
  const END = out.L.length / SR, dur = o.seconds ? Math.min(o.seconds, END) : END;
  const cfg = await pickVideoConfig(W, H, FPS);
  if (!cfg) return recordFallback(out, draw, dur, o);
  const muxer = new root.Mp4Muxer.Muxer({ target: new root.Mp4Muxer.ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H, frameRate: FPS }, audio: { codec: 'aac', numberOfChannels: 2, sampleRate: SR }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' });
  let err = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { err = e; } });
  venc.configure(cfg.video);
  const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => { err = e; } });
  aenc.configure(cfg.audio);
  const nA = Math.min(out.L.length, Math.round(dur * SR)), nF = Math.round(dur * FPS), CH = 2048;
  let ai = 0;
  const feedAudio = until => {
    for (; ai < Math.min(nA, until); ai += CH) {
      const n = Math.min(CH, nA - ai), buf = new Float32Array(n * 2);
      buf.set(out.L.subarray(ai, ai + n), 0); buf.set(out.R.subarray(ai, ai + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(ai / SR * 1e6), data: buf });
      aenc.encode(ad); ad.close();
    }
  };
  const cv = new OffscreenCanvas(W, H), g = cv.getContext('2d');
  for (let f = 0; f < nF; f++) {
    if (err) throw err;
    feedAudio(Math.round((f + 1) / FPS * SR));
    draw(g, W, H, f / FPS);
    const vf = new VideoFrame(cv, { timestamp: Math.round(f * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
    venc.encode(vf, { keyFrame: f % (FPS * 2) === 0 });
    vf.close();
    if (venc.encodeQueueSize > 6) await waitDequeue(venc);
    if (f % 10 === 0) { o.onProgress && o.onProgress(f / nF, f / FPS, dur); await yieldTask(); }
  }
  feedAudio(nA);
  await venc.flush(); await aenc.flush();
  if (err) throw err;
  muxer.finalize();
  const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
  return { blob, bytes: blob.size, seconds: dur, codec: cfg.video.codec, route: 'webcodecs', ms: Math.round(performance.now() - t0) };
}
async function recordFallback(out, draw, dur, o) {
  const types = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  const type = window.MediaRecorder && types.find(x => MediaRecorder.isTypeSupported(x));
  if (!type || !HTMLCanvasElement.prototype.captureStream) throw new Error('this browser can neither encode H.264/AAC with WebCodecs nor record a canvas');
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') await actx.resume();
  const cv = document.createElement('canvas'); cv.width = o.W || 1280; cv.height = o.H || 720;
  const g = cv.getContext('2d'), dest = actx.createMediaStreamDestination(), buf = actx.createBuffer(2, out.L.length, SR);
  buf.copyToChannel(out.L, 0); buf.copyToChannel(out.R, 1);
  const node = actx.createBufferSource(); node.buffer = buf; node.connect(dest);
  const rec = new MediaRecorder(new MediaStream([...cv.captureStream(o.FPS || 30).getVideoTracks(), ...dest.stream.getAudioTracks()]), { mimeType: type, videoBitsPerSecond: 6_000_000 }), parts = [];
  rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
  const stopped = new Promise((resolve, reject) => {
    rec.onstop = resolve;
    rec.onerror = e => reject(e.error || new Error('Video recording failed'));
  });
  draw(g, cv.width, cv.height, 0); rec.start(1000);
  const start = actx.currentTime + 0.15; node.start(start);
  await new Promise(res => {
    const step = () => { const t = actx.currentTime - start; draw(g, cv.width, cv.height, Math.max(0, t)); o.onProgress && o.onProgress(clamp(t / dur, 0, 1), t, dur); if (t >= dur) res(); else if (document.hidden) setTimeout(step, 33); else requestAnimationFrame(step); };
    step();
  });
  rec.stop(); try { node.stop(); } catch (e) {}
  try { await stopped; }
  finally {
    rec.stream.getTracks().forEach(track => track.stop());
    node.disconnect();
  }
  const blob = new Blob(parts, { type: type.split(';')[0] });
  return { blob, bytes: blob.size, seconds: dur, codec: type, route: 'mediarecorder' };
}

// =====================================================================================================================
// The picture for the page and the MP4: notes fall as threads of light and bloom on a horizon as they sound, with a
// title card, optional text stanzas, the form as a hairline and fades. o: { title, subtitle, text: [{ at, out, lines,
// n? }], palette: { bgTop, bgBottom, ground, line, text, accent, inst: { mel, pf, vn, va, vc, bed, ens, hn, pluck, bell, fpf } },
// fonts: { title, text } }. Returns draw(g, W, H, t, { calm }).
// =====================================================================================================================
function envelope(out, fps = 30) {
  const n = Math.ceil(out.L.length / SR * fps), env = new Float32Array(n), hop = SR / fps;
  let s = 0;
  for (let f = 0; f < n; f++) {
    let a = 0, c = 0;
    for (let i = Math.floor(f * hop), i1 = Math.min(out.L.length, Math.floor((f + 1) * hop)); i < i1; i += 3) { a += out.L[i] * out.L[i] + out.R[i] * out.R[i]; c += 2; }
    const x = clamp((10 * Math.log10(a / Math.max(1, c) + 1e-12) + 50) / 36, 0, 1);
    s += (x - s) * (x > s ? 0.3 : 0.05); env[f] = s;
  }
  return env;
}
function fontsReady(text, fonts, timeoutMs = 9000) {
  if (!document.fonts) return Promise.resolve(false);
  const jobs = fonts.map(f => document.fonts.load(f, text));
  return Promise.race([Promise.all(jobs).then(() => true, () => false), new Promise(r => setTimeout(() => r(false), timeoutMs))]);
}
function visual(perf, out, o = {}) {
  const P = Object.assign({ bgTop: '#04070F', bgBottom: '#0E1A33', ground: '#060B16', line: 'rgba(170,200,240,0.35)', text: '#F1E8D6', accent: '#D9B26A' }, o.palette || {});
  const IC = Object.assign({ mel: [255, 214, 150], pf: [120, 165, 235], fpf: [150, 175, 225], vn: [200, 220, 255], va: [170, 205, 240], vc: [150, 200, 210], bed: [130, 200, 200], ens: [130, 190, 200], hn: [230, 190, 120], pluck: [240, 170, 190], bell: [235, 240, 255] }, (o.palette || {}).inst || {});
  const fonts = Object.assign({ title: '"Ma Shan Zheng","Kaiti SC","STKaiti",serif', text: '"Noto Serif SC","Songti SC","STSong",serif' }, o.fonts || {});
  const END = out.L.length / SR, env = envelope(out);
  const notes = perf.events.map(e => ({ t: e.t, d: Math.max(0.15, e.dur), m: e.m, v: e.v, c: IC[e.voice === 'mel' ? 'mel' : (e.inst === 'bed' ? 'bed' : e.inst)] || IC.pf, mel: e.voice === 'mel' })).sort((a, z) => a.t - z.t);
  const maxD = notes.reduce((a, n) => Math.max(a, n.d), 0), lo = Math.min(...notes.map(n => n.m)) - 2, hi = Math.max(...notes.map(n => n.m)) + 2;
  const rr = rng32(perf.plan.seed * 13 + 5), motes = Array.from({ length: 140 }, () => ({ x: rr(), y: rr(), z: 0.3 + 0.7 * rr() ** 1.5, ph: rr() * 6.28, f: 0.2 + 0.5 * rr() }));
  const secT = perf.sections.map(s => perf.tAt(s.from * perf.beatsPerBar));
  const sprites = new Map(), sprite = rgb => { const k = rgb.join(','); if (!sprites.has(k)) { const c = new OffscreenCanvas(128, 128), g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, `rgba(${k},0.9)`); gr.addColorStop(0.14, `rgba(${k},0.45)`); gr.addColorStop(0.45, `rgba(${k},0.1)`); gr.addColorStop(1, `rgba(${k},0)`); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); sprites.set(k, c); } return sprites.get(k); };
  let bg = null;
  const ls = (g, em, px) => { if ('letterSpacing' in g) g.letterSpacing = `${(em * px).toFixed(2)}px`; };
  return function draw(g, W, H, t, opt = {}) {
    if (!W || !H) return;
    const k = H / 720, H0 = Math.round(0.6 * H), calm = !!opt.calm, loud = env[clamp(Math.round(t * 30), 0, env.length - 1)];
    if (!bg || bg.W !== W || bg.H !== H) {
      const c = new OffscreenCanvas(W, H), b = c.getContext('2d');
      let gr = b.createLinearGradient(0, 0, 0, H0); gr.addColorStop(0, P.bgTop); gr.addColorStop(1, P.bgBottom); b.fillStyle = gr; b.fillRect(0, 0, W, H0);
      gr = b.createLinearGradient(0, H0, 0, H); gr.addColorStop(0, P.bgBottom); gr.addColorStop(0.3, P.ground); gr.addColorStop(1, '#000'); b.fillStyle = gr; b.fillRect(0, H0, W, H - H0);
      gr = b.createLinearGradient(0, 0, W, 0); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.5, P.line); gr.addColorStop(1, 'rgba(0,0,0,0)'); b.fillStyle = gr; b.fillRect(0, H0 - 0.5 * k, W, 1.2 * k);
      const vg = b.createRadialGradient(W / 2, H * 0.45, H * 0.3, W / 2, H * 0.5, H * 0.95); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.5)'); b.fillStyle = vg; b.fillRect(0, 0, W, H);
      bg = { c, W, H };
    }
    g.save(); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.filter = 'none';
    g.drawImage(bg.c, 0, 0);
    g.globalCompositeOperation = 'lighter'; g.globalAlpha = 0.05 + 0.2 * loud; g.drawImage(sprite(IC.pf), W * 0.5 - H * 0.9, -H * 0.75, H * 1.8, H * 1.3);
    const X = m => W * (0.08 + 0.84 * (m - lo) / Math.max(1, hi - lo)), LOOK = 3.2, top = 0.05 * H, speed = (H0 - top) / LOOK;
    let a0 = 0, a1 = notes.length;
    while (a0 < a1) { const mi = (a0 + a1) >> 1; notes[mi].t < t - maxD - 2 ? (a0 = mi + 1) : (a1 = mi); }
    g.lineCap = 'round';
    for (let i = a0; i < notes.length && notes[i].t < t + LOOK; i++) {
      const e = notes[i], x = X(e.m), dt = e.t - t, col = `rgb(${e.c.join(',')})`, w = (e.mel ? 2.3 : 1.1) * k, base = e.mel ? 0.95 : 0.5;
      if (dt > 0) {
        const yh = H0 - dt * speed, y0 = Math.max(top, yh - Math.min(e.d, LOOK) * speed * 0.85);
        if (yh <= top) continue;
        const a = base * (0.45 + 0.55 * e.v) * smooth((yh - top) / (0.12 * H));
        g.strokeStyle = col; g.globalAlpha = a * 0.22; g.lineWidth = w * 3.2; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, yh); g.stroke();
        g.globalAlpha = a * 0.8; g.lineWidth = w; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, yh); g.stroke();
      } else {
        const age = -dt, rem = e.d - age;
        if (rem > 0) { const y0 = H0 - Math.min(rem, LOOK) * speed * 0.85, a = base * (0.45 + 0.55 * e.v) * 0.7; g.strokeStyle = col; g.globalAlpha = a * 0.2; g.lineWidth = w * 3; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, H0); g.stroke(); g.globalAlpha = a * 0.7; g.lineWidth = w; g.beginPath(); g.moveTo(x, y0); g.lineTo(x, H0); g.stroke(); }
        const bloom = e.v * Math.exp(-age / (e.mel ? 1.2 : 0.6));
        if (bloom > 0.015) { const R = (e.mel ? 46 : 22) * k * (0.7 + 0.7 * e.v), sp = sprite(e.c); g.globalAlpha = Math.min(1, bloom * (e.mel ? 1.05 : 0.8)); g.drawImage(sp, x - R, H0 - R, 2 * R, 2 * R); g.globalAlpha = bloom * 0.3; g.drawImage(sp, x - R * 0.22, H0, R * 0.44, R * 2.2); }
      }
    }
    // text stanzas, with a veil behind them; the motes thin out there
    const S = (o.text || []).find(s => t >= s.at - 0.1 && t < s.out + 1.6);
    let rect = null;
    const vfs = 30 * k, lh = 1.9 * vfs;
    if (S) {
      g.font = `300 ${vfs.toFixed(1)}px ${fonts.text}`; ls(g, 0.08, vfs);
      const maxW = Math.max(...S.lines.map(l => g.measureText(l).width)), top0 = 0.655 * H + (4 - S.lines.length) * lh / 2 - 0.5 * lh;
      rect = { x: W / 2 - maxW / 2 - 70 * k, y: top0 - 22 * k, w: maxW + 140 * k, h: S.lines.length * lh + 30 * k };
    }
    g.globalCompositeOperation = 'lighter';
    const sp0 = sprite([235, 242, 255]);
    for (let i = 0; i < (calm ? 60 : motes.length); i++) {
      const mo = motes[i];
      let x = (mo.x * W + Math.sin(t * mo.f + mo.ph) * 12 * k * mo.z) % W, y = ((mo.y * H - t * 6 * k * mo.z) % H + H) % H;
      let a = (0.08 + 0.3 * mo.z) * (0.7 + 0.4 * loud);
      if (rect && x > rect.x && x < rect.x + rect.w && y > rect.y && y < rect.y + rect.h) a *= 0.22;
      const r = (1 + 2.2 * mo.z) * k; g.globalAlpha = a; g.drawImage(sp0, x - 2 * r, y - 2 * r, 4 * r, 4 * r);
    }
    if (S && rect) {
      const fadeP = clamp((t - (S.at - 0.1)) / 1.2, 0, 1) * (1 - clamp((t - S.out) / 1.5, 0, 1));
      g.globalCompositeOperation = 'source-over';
      const cx = W / 2, cy = rect.y + rect.h / 2, vg = g.createRadialGradient(cx, cy, 0, cx, cy, rect.w * 0.62);
      vg.addColorStop(0, `rgba(3,6,14,${(0.55 * fadeP).toFixed(3)})`); vg.addColorStop(1, 'rgba(3,6,14,0)');
      g.save(); g.translate(cx, cy); g.scale(1, (rect.h * 1.25) / rect.w); g.translate(-cx, -cy); g.fillStyle = vg; g.fillRect(cx - rect.w, cy - rect.w, rect.w * 2, rect.w * 2); g.restore();
      g.font = `300 ${vfs.toFixed(1)}px ${fonts.text}`; ls(g, 0.08, vfs); g.textAlign = 'center'; g.textBaseline = 'alphabetic';
      const outF = 1 - clamp((t - S.out) / 1.5, 0, 1), top0 = rect.y + 22 * k + 0.5 * lh, step = S.step || 1.9;
      S.lines.forEach((line, i) => {
        const u = clamp((t - (S.at + i * step)) / 1.2, 0, 1); if (u <= 0) return;
        const e = smooth(u), y = top0 + i * lh + vfs * 0.36 + (calm ? 0 : (1 - e) * 7 * k);
        g.globalAlpha = e * outF; g.filter = !calm && e < 1 ? `blur(${((1 - e) * 5 * k).toFixed(2)}px)` : 'none';
        g.shadowColor = 'rgba(255,204,140,0.42)'; g.shadowBlur = 14 * k; g.fillStyle = P.text; g.fillText(line, W / 2, y); g.shadowBlur = 0; g.filter = 'none';
      });
      if (S.n) { g.globalAlpha = 0.8 * fadeP; g.font = `${Math.round(34 * k)}px ${fonts.title}`; ls(g, 0, 34 * k); g.textAlign = 'right'; g.fillStyle = P.accent; g.fillText(S.n, rect.x + 30 * k, top0 + vfs * 0.36); }
    }
    // title card at the opening, returning briefly before the end
    const ta = t < 10 ? smooth((t - 0.4) / 1.8) * (1 - smooth((t - 4.2) / 1.6)) : smooth((t - (END - 12.5)) / 2.2) * (1 - smooth((t - (END - 5.2)) / 2.2));
    if (ta > 0.003 && o.title) {
      const ts = Math.round(64 * k);
      g.globalCompositeOperation = 'source-over'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `${ts}px ${fonts.title}`; ls(g, 0.12, ts); g.shadowColor = 'rgba(255,214,160,0.35)'; g.shadowBlur = 18 * k; g.fillStyle = P.text;
      g.globalAlpha = ta; g.fillText(o.title, W / 2, 0.3 * H); g.shadowBlur = 0;
      if (o.subtitle) { g.globalAlpha = 0.8 * ta; g.fillStyle = '#C9D3E4'; g.font = `300 ${Math.round(18 * k)}px ${fonts.text}`; ls(g, 0.3, 18 * k); g.fillText(o.subtitle, W / 2, 0.3 * H + ts * 0.95); }
    }
    // the form as a hairline at the bottom
    const yb = H - 11 * k, x0 = 0.06 * W, x1 = 0.94 * W;
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 0.22; g.fillStyle = '#9FB2D3'; g.fillRect(x0, yb, x1 - x0, 1 * k);
    g.globalAlpha = 0.45; secT.forEach(a => g.fillRect(x0 + (x1 - x0) * a / END, yb - 2 * k, 1 * k, 5 * k));
    g.globalAlpha = 0.8; g.fillStyle = '#E8EEF8'; g.beginPath(); g.arc(x0 + (x1 - x0) * clamp(t / END, 0, 1), yb + 0.5 * k, 2.4 * k, 0, 6.283); g.fill();
    const black = Math.max(1 - smooth(t / 1.6), smooth((t - (END - 3)) / 3));
    if (black > 0.002) { g.globalAlpha = black; g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
    g.restore();
  };
}

// =====================================================================================================================
// Measurement (TrueTouch checks): run after every render and compare with the plan
// =====================================================================================================================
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
// → { levels_dB (re the climax section), targets_dB, loudestAt (fraction of the piece), peak_dBFS, ringAfterKeyUp_s (median
//     per voice, from the damper model), sameKeyWithin0_5s, maxStrikesOneKey4s, spectrum: { harsh, body } per section }
function measure(perf, out, o = {}) {
  const ev = perf.events, secs = perf.sections, bpb = perf.beatsPerBar;
  const climax = o.climax || (secs.find(s => s.dB === 0) || secs[0]).id;
  const envAt = (e, dt) => { let db = 0; for (const [a, b, tau] of e.damps || []) { const s = Math.max(a, 0), z = Math.min(b === null ? Infinity : b, dt); if (z > s) db += -8.686 * (z - s) / tau; } return db; };
  const ring = e => { for (let x = e.dur; x < e.dur + 12; x += 0.01) if (envAt(e, x) < -30) return x - e.dur; return 12; };
  const med = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? +s[Math.floor(s.length / 2)].toFixed(2) : null; };
  const pf = ev.filter(e => e.damps);
  const voices = [...new Set(pf.map(e => e.voice))];
  const ringAfterKeyUp_s = Object.fromEntries(voices.map(v => [v, med(pf.filter(e => e.voice === v).map(ring))]));
  const byM = new Map();
  pf.forEach(e => { if (!byM.has(e.m)) byM.set(e.m, []); byM.get(e.m).push(e.t); });
  let quick = 0, max4 = 0;
  for (const ts of byM.values()) {
    ts.sort((a, z) => a - z);
    for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] < 0.5) quick++;
    for (let i = 0, j = 0; i < ts.length; i++) { while (ts[i] - ts[j] > 4) j++; max4 = Math.max(max4, i - j + 1); }
  }
  const L = out.L, R = out.R, END = perf.finalEnd;
  const span = (s, i) => [perf.tAt(s.from * bpb), i === secs.length - 1 ? END : perf.tAt(s.to * bpb)];
  const seg = (a, b) => { const i0 = Math.max(0, Math.floor(a * SR)), i1 = Math.min(L.length, Math.floor(b * SR)), x = new Float32Array(Math.max(1, i1 - i0)); for (let i = i0; i < i1; i++) x[i - i0] = 0.5 * (L[i] + R[i]); return x; };
  const secRms = (a, b) => { const i0 = Math.floor(a * SR), i1 = Math.min(L.length, Math.floor(b * SR)); let s = 0; for (let i = i0; i < i1; i++) s += L[i] * L[i] + R[i] * R[i]; return Math.sqrt(s / Math.max(1, 2 * (i1 - i0))); };
  const lv = secs.map((s, i) => ({ id: s.id, rms: secRms(...span(s, i)) })), ref = (lv.find(x => x.id === climax) || lv[0]).rms;
  const spectrum = Object.fromEntries(secs.map((s, i) => { const x = seg(...span(s, i)), tot = bandPow(x, 20, 16000); return [s.id, { harsh: db10(bandPow(x, 2000, 5000) / bandPow(x, 250, 1000)), body: db10(bandPow(x, 150, 400) / tot) }]; }));
  let peak = 0;
  for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  let best = 0, bt = 0;
  const W = 3 * SR;
  for (let i = 0; i + W < L.length; i += SR / 2) { let s = 0; for (let j = i; j < i + W; j += 4) s += L[j] * L[j] + R[j] * R[j]; if (s > best) { best = s; bt = i / SR + 1.5; } }
  return {
    levels_dB: Object.fromEntries(lv.map(x => [x.id, +(20 * Math.log10(x.rms / ref)).toFixed(1)])),
    targets_dB: Object.fromEntries(secs.filter(s => s.dB !== undefined).map(s => [s.id, s.dB])),
    loudestAt: +(bt / END).toFixed(3), peak_dBFS: +(20 * Math.log10(peak)).toFixed(2),
    ringAfterKeyUp_s, sameKeyWithin0_5s: quick, maxStrikesOneKey4s: max4, spectrum,
    counts: ev.reduce((a, e) => (a[e.inst] = (a[e.inst] || 0) + 1, a), {}), log: perf.log,
  };
}
// One calibration round: move each section's velocity factors toward its dB target. Rendered amplitude grows about as
// v^2.2 (piano) to v^2 (strings), so Δ dB needs a factor of 10^(Δ/44). Repeat render → measure → calibrate until every
// section is within 0.5 dB (two to four rounds).
function calibrate(plan, m) {
  for (const s of plan.sections) {
    if (s.dB === undefined || m.levels_dB[s.id] === undefined) continue;
    const d = s.dB - m.levels_dB[s.id], k = Math.pow(10, d / 44);
    s.f = (s.f || [1, 1]).map(x => +clamp(x * k, 0.05, 1.6).toFixed(3));
  }
  return plan;
}

const TrueTouch = { SR, BOWED, rng32, pick, voss, archAt, clamp, smooth, tempoCurve, timeMap, perform, toPayload, loadBank, render, play, stop, seekBar, encodeWav, saveBlob, postBlob, checkMedia, exportMp4, visual, envelope, fontsReady, measure, calibrate, dspFactory, flattenBowed, travel };
if (typeof module === 'object' && module.exports) module.exports = TrueTouch;
root.TrueTouch = TrueTouch;
})(typeof window !== 'undefined' ? window : globalThis);
