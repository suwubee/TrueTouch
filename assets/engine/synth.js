/* TrueTouch electronic sounds: every instrument computed, no recordings needed. Load after orchestra.js.
 *
 * O.render uses this for any instrument whose recording folder is not given, so a page plays out of the box.
 * Each sound is built as a small bank in the same form as a recording (root, tune, loop, gain), so the whole engine works
 * unchanged: desks, vibrato, articulations, stage, hall. It sounds electronic. To use recorded instruments, pass paths under assets/samples/ in dirs.
 */
(function (root) {
'use strict';
const TT = root.TrueTouch, O = TT.Orchestra, SR = TT.SR, rng32 = TT.rng32;
if (!O) throw new Error('load orchestra.js before synth.js');
const SUS_NORM = 0.12, HIT_NORM = 0.2, PF_NORM = 0.105;   // the levels the loaders give recordings
const hz = m => 440 * Math.pow(2, (m - 69) / 12);

// sustained sounds. p: how fast the harmonics fall; even: weight of the even ones; harm: explicit harmonics; f: formants
// [Hz, width in octaves, gain]; cycles: voices in the loop, offset by whole cycles so the loop still closes and they beat
// slowly; att: attack (s); noise: breath or bow
const SUS = {
  strs: { lo: 28, hi: 100, p: 1.05, f: [[450, 1, 1.4], [1200, 0.9, 1], [3000, 1, 0.7]], cycles: [0, -1, 1], w: [1, 0.7, 0.7], att: 0.1, noise: 0.004 },
  vn: { lo: 55, hi: 103, p: 0.95, f: [[500, 0.7, 1], [1400, 0.8, 1.2], [3200, 0.9, 0.9]], cycles: [0, 1], w: [1, 0.25], att: 0.06, noise: 0.006 },
  va: { lo: 48, hi: 91, p: 1, f: [[350, 0.7, 1], [1100, 0.8, 1.2], [2600, 0.9, 0.7]], cycles: [0, 1], w: [1, 0.25], att: 0.07, noise: 0.006 },
  vc: { lo: 36, hi: 79, p: 1, f: [[250, 0.8, 1.2], [800, 0.8, 1], [2200, 0.9, 0.6]], cycles: [0, 1], w: [1, 0.25], att: 0.08, noise: 0.005 },
  cb: { lo: 24, hi: 62, p: 1.1, f: [[120, 0.8, 1.5], [500, 0.8, 1]], cycles: [0, 1], w: [1, 0.3], att: 0.1, noise: 0.004 },
  fl: { lo: 60, hi: 98, harm: [1, 0.4, 0.14, 0.05, 0.02], att: 0.05, noise: 0.02 },
  pc: { lo: 72, hi: 108, harm: [1, 0.25, 0.06], att: 0.03, noise: 0.015 },
  ob: { lo: 58, hi: 93, p: 0.7, f: [[1200, 0.7, 2.2], [2900, 0.6, 1.4]], fund: 0.5, att: 0.03, noise: 0.003 },
  eh: { lo: 52, hi: 84, p: 0.8, f: [[900, 0.7, 2], [2300, 0.6, 1]], fund: 0.6, att: 0.035, noise: 0.003 },
  cl: { lo: 50, hi: 94, p: 0.8, even: 0.18, f: [[1500, 1, 0.5]], att: 0.03, noise: 0.004 },
  bn: { lo: 34, hi: 76, p: 0.85, f: [[480, 0.7, 2], [1100, 0.7, 1]], att: 0.035, noise: 0.003 },
  hns: { lo: 36, hi: 79, p: 1.5, f: [[400, 0.9, 1.4]], cycles: [0, 1], w: [1, 0.6], att: 0.06 },
  tp: { lo: 55, hi: 91, p: 0.85, f: [[1300, 0.8, 1.4], [2600, 0.7, 0.7]], att: 0.025 },
  tb: { lo: 40, hi: 74, p: 0.95, f: [[600, 0.8, 1.2], [1400, 0.8, 0.8]], att: 0.03 },
  tu: { lo: 26, hi: 58, p: 1.5, f: [[220, 0.8, 1.2]], att: 0.04 },
  brs: { lo: 36, hi: 84, p: 1.1, f: [[700, 0.9, 1.3], [1500, 0.8, 0.8]], cycles: [0, -1, 1], w: [1, 0.7, 0.7], att: 0.05 },
  cha: { lo: 36, hi: 84, p: 1.2, f: [[750, 0.35, 4], [1200, 0.35, 2.5], [2600, 0.3, 1]], cycles: [0, -1, 1, 2], w: [1, 0.7, 0.7, 0.5], att: 0.16, noise: 0.004 },
  cho: { lo: 36, hi: 88, p: 1.6, f: [[330, 0.35, 4], [800, 0.35, 1.5], [2300, 0.3, 0.3]], cycles: [0, -1, 1], w: [1, 0.7, 0.7], att: 0.05, noise: 0.003 },
  vox: { lo: 48, hi: 96, p: 1.2, f: [[800, 0.35, 4], [1300, 0.35, 2], [2900, 0.3, 1.2]], att: 0.05, noise: 0.003 },
};
const FALLBACK = { lo: 24, hi: 108, p: 1.2, att: 0.05 };

function tableOf(f0, S, r) {
  const N = 4096, t = new Float64Array(N), maxK = Math.floor(Math.min(15000, SR * 0.45) / f0);
  for (let k = 1; k <= maxK; k++) {
    let a;
    if (S.harm) { if (k > S.harm.length) break; a = S.harm[k - 1]; } else a = Math.pow(k, -S.p) * (k % 2 === 0 ? S.even ?? 1 : 1);
    const fk = k * f0;
    for (const [F, w, g] of S.f || []) { const d = Math.log2(fk / F) / w; a *= 1 + g * Math.exp(-d * d); }
    if (k === 1 && S.fund) a *= S.fund;
    a /= 1 + (fk / 6000) ** 2;   // formula sounds turn shrill without this; it brings the top to where the recordings are (measured on the demo)
    const ph = 6.2832 * r(), dw = 6.2832 * k / N;
    for (let i = 0; i < N; i++) t[i] += a * Math.sin(dw * i + ph);
  }
  let mx = 1e-9; for (let i = 0; i < N; i++) mx = Math.max(mx, Math.abs(t[i]));
  for (let i = 0; i < N; i++) t[i] /= mx;
  return t;
}
function sustained(k, m, S, seed) {
  const r = rng32(seed), f0 = hz(m), T = 1.5, A = 0.25, nL = Math.round(T * SR), nA = Math.round(A * SR), n = nA + nL + Math.round(0.2 * SR);
  const a0 = Math.max(2, Math.round(f0 * T)), f1 = a0 / T, tune = 1200 * Math.log2(f0 / f1);   // a whole number of cycles in the loop, so it closes
  const tb = tableOf(f1, S, r), M = tb.length, cy = S.cycles || [0], w = S.w || [1], out = new Float32Array(n), ws = w.reduce((x, y) => x + y * y, 0), nm = 1 / Math.sqrt(ws);
  cy.forEach((d, j) => {
    const step = M * (a0 + d) / nL, g = w[j] * nm;
    let ph = M * r();
    for (let i = 0; i < n; i++) { const q = Math.floor(ph), fr = ph - q, x = tb[q % M] + (tb[(q + 1) % M] - tb[q % M]) * fr; out[i] += g * x; ph += step; if (ph >= M * 1024) ph -= M * 1024; }
  });
  if (S.noise) {   // breath or bow: a filtered noise that repeats with the loop
    const nz = new Float32Array(nL), al = 1 - Math.exp(-6.2832 * 5200 / SR), ah = 1 - Math.exp(-6.2832 * 700 / SR);
    let lo = 0, hi = 0;
    for (let i = 0; i < nL; i++) { const x = r() * 2 - 1; lo += al * (x - lo); hi += ah * (lo - hi); nz[i] = lo - hi; }
    for (let i = 0; i < n; i++) out[i] += S.noise * 4 * nz[i % nL];
  }
  const nAtt = Math.max(16, Math.round(Math.min(A * 0.9, S.att * 2.5) * SR));
  for (let i = 0; i < nAtt; i++) { const u = i / nAtt; out[i] *= u * u * (3 - 2 * u); }
  let e2 = 0, c = 0; for (let i = nA; i < nA + nL; i += 3) { e2 += out[i] * out[i]; c++; }
  const rms = Math.sqrt(e2 / c) || 1e-6;
  return { root: m, tune, L: out, R: null, loopStart: nA, loopLen: nL, gain: SUS_NORM / rms, rms };
}

// sounds that die away by themselves: partials [ratio, level, tau multiplier], with an optional noise burst
const HIT = {
  pzz: { lo: 28, hi: 96, step: 4, len: 1.6, tau: f => 0.5 * Math.pow(220 / f, 0.3), harmonic: 18, p: 1.25 },
  hp: { lo: 24, hi: 103, step: 4, len: 3, tau: f => 1.5 * Math.pow(220 / f, 0.35), harmonic: 16, p: 1.5 },
  gl: { lo: 72, hi: 108, step: 6, len: 2.5, tau: () => 1.2, parts: [[1, 1, 1], [2.76, 0.4, 0.6], [5.4, 0.18, 0.35], [8.9, 0.07, 0.2]] },
  ce: { lo: 60, hi: 108, step: 6, len: 2.5, tau: () => 0.9, parts: [[1, 1, 1], [4, 0.25, 0.4], [8, 0.08, 0.2]] },
  xy: { lo: 53, hi: 96, step: 6, len: 1.2, tau: () => 0.17, parts: [[1, 1, 1], [3, 0.4, 0.55], [6.2, 0.14, 0.3]], burst: [0.1, 0.006, 4000] },
  tim: { lo: 38, hi: 57, step: 3, len: 3.2, tau: () => 1.2, parts: [[1, 1, 1], [1.5, 0.55, 0.7], [1.98, 0.35, 0.55], [2.44, 0.2, 0.4], [2.9, 0.1, 0.3]], burst: [0.25, 0.018, 900] },
  bd: { fixed: 60, len: 2.2, tau: () => 0.32, partsHz: [[62, 1, 1], [96, 0.4, 0.5]], burst: [0.35, 0.025, 500] },
  sn: { fixed: 60, len: 0.85, tau: () => 0.1, partsHz: [[190, 0.5, 1], [330, 0.25, 0.8]], burst: [1, 0.09, 5200] },
  cr: { fixed: 60, len: 3.6, tau: () => 1.3, metal: 40, burst: [0.8, 0.5, 9000] },
  sp: { fixed: 60, len: 2.7, tau: () => 0.9, metal: 30, burst: [0.7, 0.3, 10000] },
  tri: { fixed: 60, len: 1.6, tau: () => 0.55, partsHz: [[1420, 1, 1], [3810, 0.5, 0.8], [6230, 0.25, 0.6]] },
  tm: { fixed: 60, len: 0.5, tau: () => 0.08, burst: [1, 0.07, 8000], partsHz: [[5300, 0.2, 1], [7100, 0.15, 1]] },
};
function hit(k, m, H, seed) {
  const r = rng32(seed), n = Math.round(H.len * SR), out = new Float32Array(n), f0 = hz(m), tau = H.tau(f0), list = [];
  if (H.harmonic) { const x0 = 0.13 + 0.03 * r(); for (let q = 1; q <= H.harmonic && q * f0 < 12000; q++) list.push([q * f0, Math.abs(Math.sin(q * Math.PI * x0)) * Math.pow(q, -H.p), 1 / (1 + 0.28 * (q - 1))]); }
  for (const [ra, a, tm] of H.parts || []) list.push([ra * f0, a, tm]);
  for (const [f, a, tm] of H.partsHz || []) list.push([f, a, tm]);
  if (H.metal) for (let q = 0; q < H.metal; q++) { const f = 300 * Math.pow(30, r()); list.push([f, 0.25 + 0.75 * r(), 0.5 + 0.8 * r()]); }
  for (const [f, a, tm] of list) {
    if (f > SR * 0.45) continue;
    const w = 6.2832 * f / SR, c = Math.cos(w), s = Math.sin(w), rd = Math.exp(-1 / (tau * tm * SR));
    let x = Math.cos(6.2832 * r()), y = Math.sin(6.2832 * r()), g = a;
    for (let i = 0; i < n; i++) { out[i] += g * y; const nx = x * c - y * s; y = x * s + y * c; x = nx; g *= rd; if (g < 1e-5) break; }
  }
  if (H.burst) {
    const [lev, dec, fc] = H.burst, al = 1 - Math.exp(-6.2832 * fc / SR), ah = 1 - Math.exp(-6.2832 * Math.min(fc * 0.25, 2500) / SR), m0 = Math.min(n, Math.round(dec * 6 * SR));
    let mx = 1e-9, lo = 0, hi = 0; for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(out[i]));
    if (!list.length) mx = 1;
    for (let i = 0; i < m0; i++) { const x = r() * 2 - 1; lo += al * (x - lo); hi += ah * (lo - hi); out[i] += mx * lev * (lo - hi) * 2.4 * Math.exp(-i / (dec * SR)); }
  }
  const nE = Math.min(n, Math.round(0.25 * SR)); let e2 = 0; for (let i = 0; i < nE; i++) e2 += out[i] * out[i];
  const fade = Math.min(n, Math.round(0.02 * SR)); for (let i = 0; i < fade; i++) out[n - 1 - i] *= i / fade;
  const rms = Math.sqrt(e2 / nE) || 1e-6;
  return { root: m, tune: 0, L: out, R: null, loopStart: 0, loopLen: 0, gain: HIT_NORM / rms, rms };
}

// the piano: inharmonic partials (Fletcher), up to three strings a little apart, a two-stage decay, and a small knock
const inharm = m => (m >= 60 ? 4e-4 * Math.pow(2, (m - 60) / 10) : 4e-4 * Math.pow(2, (m - 60) / 24));
const tauAfter = m => 14 * Math.pow(2, -(m - 36) / 15) * (m >= 60 ? 1.3 : 1);
function pianoRoot(m, layer, seed) {
  const r = rng32(seed), f0 = hz(m), B = inharm(m), tau2 = tauAfter(m), tau1 = tau2 / 8, rho = 0.4, n = Math.round(Math.min(6, 1.5 + tau2 * 0.7) * SR);
  const L = new Float32Array(n), R = new Float32Array(n), fc = layer === 'FF' ? 4200 : 2000, x0 = 0.118 + 0.012 * r();
  const strs = m >= 46 ? [-0.8, 0.1, 0.9] : m >= 34 ? [-0.5, 0.5] : [0];
  for (let k = 1; k <= 30; k++) {
    const fk = k * f0 * Math.sqrt(1 + B * k * k);
    if (fk > 15000) break;
    const A = Math.abs(Math.sin(k * Math.PI * x0)) * Math.pow(k, -0.8) / (1 + (fk / fc) ** 2);
    if (A < 1e-3) continue;
    const damp = 1 + 0.25 * (k - 1), multi = k <= 8 ? strs.length : 1;
    for (let si = 0; si < multi; si++) {
      const ratio = multi > 1 ? Math.pow(2, strs[si] / 1200) : 1, w = 6.2832 * fk * ratio / SR, c = Math.cos(w), s = Math.sin(w), r1 = Math.exp(-damp / (tau1 * SR)), r2 = Math.exp(-damp / (tau2 * SR));
      const pan = multi > 1 ? (si / (multi - 1) - 0.5) * 0.5 : (k % 2 ? -0.12 : 0.12), gl = 0.5 - pan, gr = 0.5 + pan;
      let x = 1, y = 0, a1 = A * (1 - rho) / multi, a2 = A * rho / multi;
      for (let i0 = 0; i0 < n; i0 += 1024) {
        const i1 = Math.min(n, i0 + 1024);
        for (let i = i0; i < i1; i++) { const q = (a1 + a2) * y; L[i] += q * gl; R[i] += q * gr; const nx = x * c - y * s; y = x * s + y * c; x = nx; a1 *= r1; a2 *= r2; }
        if (a1 + a2 < 2e-5) break;
      }
    }
  }
  const tn = Math.min(n, Math.round(0.06 * SR)), hard = layer === 'FF' ? 0.06 : 0.03;
  let lp = 0, hp = 0, px = 0;
  for (let i = 0; i < tn; i++) { const t = i / SR, nz = r() * 2 - 1; lp += 0.35 * (nz - lp); hp = 0.6 * (hp + lp - px); px = lp; const q = 0.04 * Math.sin(6.2832 * 92 * t) * Math.exp(-t / 0.018) + (t < 0.005 ? hard * hp * (1 - t / 0.005) : 0); L[i] += q; R[i] += q; }
  const fade = Math.min(n, Math.round(0.05 * SR)); for (let i = 0; i < fade; i++) { const g = i / fade; L[n - 1 - i] *= g; R[n - 1 - i] *= g; }
  const nE = Math.min(n, Math.round(0.3 * SR)); let e2 = 0; for (let i = 0; i < nE; i++) e2 += L[i] * L[i] + R[i] * R[i];
  const rms = Math.sqrt(e2 / (2 * nE)) || 1e-6;
  return { root: m, tune: 0, klo: m - 1, khi: m + 1, L, R, rms, gain: (PF_NORM / rms) * Math.pow(10, (-(m - 72) * 0.06 + (layer === 'FF' ? 4 : 0)) / 20) };
}

const memo = new Map();
const pause = () => new Promise(res => setTimeout(res, 0));
// the bank of one instrument key, in the form the workers read
function synthBank(k, onEach) {
  if (memo.has(k)) return memo.get(k);
  const job = (async () => {
    let seed = 7919; for (let i = 0; i < k.length; i++) seed = seed * 31 + k.charCodeAt(i);
    if (k === 'pf') {
      const out = { MF: [], FF: [] };
      for (const layer of ['MF', 'FF']) for (let m = 22; m <= 106; m += 3) { out[layer].push(pianoRoot(m, layer, seed + m * (layer === 'FF' ? 3 : 2))); if (onEach) onEach(); await pause(); }
      out.MF[0].klo = out.FF[0].klo = 0; out.MF[out.MF.length - 1].khi = out.FF[out.FF.length - 1].khi = 127;
      return out;
    }
    const out = [], H = HIT[k];
    if (H && H.fixed) { out.push(hit(k, H.fixed, H, seed)); if (onEach) onEach(); return out; }
    if (H) { for (let m = H.lo; m <= H.hi; m += H.step) { out.push(hit(k, m, H, seed + m)); if (onEach) onEach(); } await pause(); return out; }
    const S = SUS[k] || FALLBACK;
    for (let m = S.lo; m <= S.hi; m += 3) { out.push(sustained(k, m, S, seed + m)); if (onEach) onEach(); }
    await pause();
    return out;
  })();
  memo.set(k, job);
  return job;
}
O.synthBank = synthBank;
})(typeof window !== 'undefined' ? window : globalThis);
