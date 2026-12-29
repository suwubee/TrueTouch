/* 编曲台 audio: recordings, computed drum kit, voices, mixer, hall, live scheduler, offline render, WAV.
 * Global StudioAudio (also module.exports in Node, where only the pure parts work: Kit, hallIR, wavBytes, bandShare).
 * Default: compute only the requested instruments with TrueTouch.Orchestra.synthBank.
 * ?samples=1 opts in to local sample folders. A missing or unreadable folder falls back to synthesis.
 */
(function (root) {
'use strict';

const SR = 44100;                      // what the engine decodes at, the kit is computed at, and WAV export uses
const LOOKAHEAD = 0.12, TICK_MS = 25, HIDDEN_LOOKAHEAD = 1.5, START_DELAY = 0.06, CUT = 0.01, LATE_OK = 0.03;
const AUDITION = '\u0000audition';
const MAX_VOICES = 192;

// ===================================================================================================================
// Pure DSP (no Web Audio; runs in Node)
// ===================================================================================================================
function rng32(seed) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const dB = x => 20 * Math.log10(Math.max(1e-12, x));
const fromDb = d => Math.pow(10, d / 20);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const r1 = x => Math.round(x * 10) / 10;

// RBJ biquad, applied to a whole array; returns a new Float32Array
function biquad(x, type, f0, q, sr) {
  const w = 2 * Math.PI * Math.min(f0, sr * 0.45) / sr, cw = Math.cos(w), al = Math.sin(w) / (2 * q);
  let b0, b1, b2;
  if (type === 'lp') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; }
  else if (type === 'hp') { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; }
  else { b0 = al; b1 = 0; b2 = -al; }   // band-pass, 0 dB peak
  const a0 = 1 + al, a1 = -2 * cw, a2 = 1 - al, y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const p = i + k, q = p + len / 2, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}
// share of a signal's energy between lo and hi Hz
function bandShare(x, sr, lo, hi) {
  let N = 1; while (N < x.length) N <<= 1;
  const re = new Float64Array(N), im = new Float64Array(N);
  re.set(x);
  fft(re, im);
  let tot = 0, band = 0;
  for (let k = 1; k <= N / 2; k++) { const p = re[k] * re[k] + im[k] * im[k], f = k * sr / N; tot += p; if (f >= lo && f < hi) band += p; }
  return tot > 0 ? band / tot : 0;
}
// peak of what lies above f Hz in the first ms milliseconds (two cascaded high-passes)
function highPeak(x, sr, f, ms) {
  const n = Math.min(x.length, Math.round(ms / 1000 * sr));
  const y = biquad(biquad(x.subarray(0, n), 'hp', f, 0.7071, sr), 'hp', f, 0.7071, sr);
  let p = 0; for (let i = 0; i < n; i++) p = Math.max(p, Math.abs(y[i]));
  return p;
}
function peakOf(x) { let p = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > p) p = a; } return p; }
function rmsOf(x, a = 0, b = x.length) { a = Math.max(0, a | 0); b = Math.min(x.length, b | 0); let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return b > a ? Math.sqrt(s / (b - a)) : 0; }

// ---- the computed kit: each voice is a pure function of (seed, sample rate) ----
const KIT_PEAK = { kick: 0.62, snare: 0.5, hat: 0.2, ohat: 0.2, clap: 0.42, tomL: 0.5, tomM: 0.48, tomH: 0.45, ride: 0.2, crash: 0.3 };
const KIT_IDS = Object.keys(KIT_PEAK);
const KIT_VARIANTS = 4;

function noise(n, r) { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = r() * 2 - 1; return x; }
function finish(y, peak, sr) {
  const fade = Math.min(y.length, Math.round(0.004 * sr));
  for (let i = 0; i < fade; i++) y[y.length - 1 - i] *= i / fade;
  const p = peakOf(y) || 1;
  for (let i = 0; i < y.length; i++) y[i] *= peak / p;
  return y;
}
function metal(n, r, sr, mul) {   // six detuned square waves, the 808 cymbal recipe
  const f = [205.3, 304.4, 369.6, 522.7, 540, 800].map(v => v * mul * (1 + (r() - 0.5) * 0.012)), ph = f.map(() => r()), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / sr; let s = 0; for (let k = 0; k < 6; k++) s += ((f[k] * t + ph[k]) % 1) < 0.5 ? 1 : -1; y[i] = s / 6; }
  return y;
}
// decaying sines summed by rotating phasors (a sin() per sample per partial is too slow to build during playback)
function partials(P, n, sr) {
  const y = new Float64Array(n);
  for (const p of P) {
    const w = 2 * Math.PI * p.f / sr, c = Math.cos(w), sn = Math.sin(w), dk = Math.exp(-1 / (p.tau * sr));
    let re = Math.cos(p.ph) * p.a, im = Math.sin(p.ph) * p.a;
    for (let i = 0; i < n; i++) { y[i] += im; const r2 = (re * c - im * sn) * dk; im = (re * sn + im * c) * dk; re = r2; }
  }
  return y;
}
const KIT = {
  kick(sr, r) {
    const n = Math.round(0.55 * sr), y = new Float32Array(n), fEnd = 50 * (1 + (r() - 0.5) * 0.02), drive = 1.9, tn = Math.tanh(drive);
    let ph = r() * 0.02;
    for (let i = 0; i < n; i++) {
      const t = i / sr, f = fEnd + 110 * Math.exp(-t / 0.028) + 260 * Math.exp(-t / 0.0035);
      ph += 2 * Math.PI * f / sr;
      const a = Math.min(1, t / 0.0008) * (0.82 * Math.exp(-t / 0.32) + 0.18 * Math.exp(-t / 0.05));
      y[i] = Math.tanh(drive * Math.sin(ph)) / tn * a;   // the saturation gives harmonics a phone can play
    }
    // the beater: a short burst above 2 kHz, so the kick is heard where a phone has no bass
    const m = Math.round(0.02 * sr), c0 = noise(m, r);
    for (let i = 0; i < m; i++) c0[i] *= Math.exp(-i / sr / 0.0018);
    const c = biquad(biquad(c0, 'hp', 2200, 0.7071, sr), 'hp', 2200, 0.7071, sr);
    for (let i = 0; i < m; i++) { const t = i / sr; y[i] += 0.55 * c[i] + 0.12 * Math.sin(2 * Math.PI * 3200 * t) * Math.exp(-t / 0.0025); }
    return y;
  },
  snare(sr, r) {
    const n = Math.round(0.4 * sr), y = new Float32Array(n), nz = biquad(biquad(noise(n, r), 'hp', 1500, 0.7, sr), 'lp', 9000, 0.7, sr);
    let p1 = r(), p2 = r();
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      p1 += 180 * (1 + 0.25 * Math.exp(-t / 0.01)) / sr; p2 += 330 / sr;
      const tone = Math.sin(2 * Math.PI * p1) * Math.exp(-t / 0.045) + 0.6 * Math.sin(2 * Math.PI * p2) * Math.exp(-t / 0.03);
      y[i] = 0.55 * tone + 0.9 * nz[i] * Math.exp(-t / 0.12) * (1 - Math.exp(-t / 0.0008));
    }
    return y;
  },
  hat(sr, r) { return KIT._hat(sr, r, 0.12, t => Math.exp(-t / 0.02)); },
  ohat(sr, r) { return KIT._hat(sr, r, 0.9, t => 0.7 * Math.exp(-t / 0.35) + 0.3 * Math.exp(-t / 0.03)); },
  _hat(sr, r, len, env) {
    const n = Math.round(len * sr), m = biquad(biquad(metal(n, r, sr, 2.1), 'bp', 9500, 0.9, sr), 'hp', 6500, 0.7, sr), nz = biquad(noise(n, r), 'hp', 7000, 0.7, sr), y = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i / sr; y[i] = (0.6 * m[i] + 0.5 * nz[i]) * env(t) * Math.min(1, t / 0.0005); }
    return y;
  },
  clap(sr, r) {
    const n = Math.round(0.4 * sr), nz = biquad(biquad(noise(n, r), 'bp', 1100 * (1 + (r() - 0.5) * 0.05), 0.8, sr), 'hp', 600, 0.7, sr), y = new Float32Array(n);
    const at = [0, 0.011, 0.022, 0.031].map((v, k) => v + (k ? (r() - 0.5) * 0.002 : 0));
    for (let i = 0; i < n; i++) {
      const t = i / sr; let e = 0;
      for (const a of at) if (t >= a) e += Math.exp(-(t - a) / 0.004);
      if (t >= at[3]) e += 0.7 * Math.exp(-(t - at[3]) / 0.09);
      y[i] = nz[i] * e;
    }
    return y;
  },
  tomL(sr, r) { return KIT._tom(sr, r, 98, 0.32); },
  tomM(sr, r) { return KIT._tom(sr, r, 139, 0.28); },
  tomH(sr, r) { return KIT._tom(sr, r, 196, 0.24); },
  _tom(sr, r, f0, tau) {
    const n = Math.round(0.8 * sr), y = new Float32Array(n), nz = biquad(noise(n, r), 'hp', 1000, 0.7, sr), f1 = f0 * (1 + (r() - 0.5) * 0.01);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr; ph += 2 * Math.PI * f1 * (1 + 0.5 * Math.exp(-t / 0.04)) / sr;
      y[i] = Math.tanh(1.3 * Math.sin(ph)) * Math.exp(-t / tau) * Math.min(1, t / 0.001) + 0.15 * nz[i] * Math.exp(-t / 0.01);
    }
    return y;
  },
  ride(sr, r) {
    const n = Math.round(2.4 * sr), y = new Float32Array(n), R = [1, 1.483, 1.932, 2.546, 2.91, 3.67, 4.43, 5.21, 6.47, 7.88];
    const P = R.map((q, i) => ({ f: 430 * q * (1 + (r() - 0.5) * 0.01), a: 1 / (1 + i * 0.5), tau: 1.8 / (1 + i * 0.25), ph: r() * 6.2832 }));
    const hiss = biquad(noise(n, r), 'hp', 5000, 0.7, sr), stick = biquad(noise(Math.round(0.03 * sr), r), 'hp', 3000, 0.7, sr);
    const s = partials(P, n, sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      y[i] = 0.25 * s[i] + 0.35 * hiss[i] * Math.exp(-t / 0.6) + (i < stick.length ? 0.6 * stick[i] * Math.exp(-t / 0.006) : 0);
    }
    return biquad(y, 'hp', 300, 0.7, sr);
  },
  crash(sr, r) {
    const n = Math.round(3.0 * sr), y = new Float32Array(n), nz = biquad(biquad(noise(n, r), 'hp', 3000, 0.7, sr), 'lp', 12000, 0.7, sr);
    const P = Array.from({ length: 18 }, () => ({ f: 2000 + 6000 * r(), a: 0.3 + 0.7 * r(), tau: 0.8 + 0.8 * r(), ph: r() * 6.2832 }));
    const s = partials(P, n, sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      y[i] = (nz[i] + 0.04 * s[i]) * (1 - Math.exp(-t / 0.0015)) * (0.75 * Math.exp(-t / 1.1) + 0.25 * Math.exp(-t / 0.12));
    }
    return y;
  },
};
// one voice, one variant: always the same samples for the same (id, seed, sr)
function kitRender(id, seed = 0, sr = SR) {
  if (!KIT_PEAK[id]) throw new Error('unknown kit voice ' + id);
  const r = rng32((hashStr(id) ^ Math.imul(seed + 1, 0x9E3779B1)) | 0);
  return finish(KIT[id](sr, r), KIT_PEAK[id], sr);
}

// the hall: decorrelated noise per ear, highs dying first, 18 ms pre-delay, unit energy per channel
function hallIR(sr, rt = 1.8, seed = 7) {
  const n = Math.ceil(sr * (rt + 0.15)), pre = Math.round(0.018 * sr), out = [];
  for (let ch = 0; ch < 2; ch++) {
    const r = rng32(seed * 131 + ch * 7919), y = new Float32Array(n);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr, fc = 1500 + 7500 * Math.exp(-t / 0.5), a = 1 - Math.exp(-2 * Math.PI * fc / sr);
      lp += a * ((r() * 2 - 1) - lp);
      y[i] = lp * Math.exp(-6.9078 * t / rt) * Math.min(1, t / 0.008);
    }
    const taps = [[0.011, 0.5], [0.019, 0.42], [0.027, 0.35], [0.037, 0.3], [0.049, 0.24]];
    for (const [ts, g] of taps) { const k = Math.round((ts + (ch ? 0.0023 : 0)) * sr); if (k < n) y[k] += (r() < 0.5 ? -g : g) * 0.08; }
    let e = 0; for (let i = 0; i < n; i++) e += y[i] * y[i];
    const k = 1 / Math.sqrt(e || 1);
    for (let i = 0; i < n; i++) y[i] *= k;
    out.push(y);
  }
  return out;
}

function wavBytes(L, R, sampleRate) {
  const n = L.length, ab = new ArrayBuffer(44 + n * 4), v = new DataView(ab);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 4, true);
  const R2 = R || L;
  for (let i = 0, o = 44; i < n; i++, o += 4) {
    v.setInt16(o, Math.round(clamp(L[i], -1, 1) * 32767), true);
    v.setInt16(o + 2, Math.round(clamp(R2[i], -1, 1) * 32767), true);
  }
  return ab;
}

// ===================================================================================================================
// Tables
// ===================================================================================================================
const KEY_OF = { violin: 'vn', viola: 'va', cello: 'vc', piano: 'pf' };    // folder → the engine's key (bowed keys get flattened)
const BOWED = new Set(['violin', 'viola', 'cello']);
// where a note starts inside a recording (s), by length: a short stroke skips a slow bow or breath attack (orchestra.js OFF)
const OFF = {
  strs: [0.07, 0.05, 0], violin: [0.13, 0.09, 0.02], viola: [0.12, 0.08, 0.02], cello: [0.2, 0.14, 0.04], cb: [0.12, 0.08, 0.02],
  fl: [0.02, 0.05, 0], pc: [0.03, 0.05, 0], ob: [0.03, 0.07, 0], eh: [0.08, 0.1, 0], cl: [0.01, 0.04, 0], bn: [0.01, 0.03, 0],
  hns: [0.01, 0.04, 0], tp: [0, 0.03, 0], tb: [0.01, 0.04, 0], tu: [0, 0.03, 0], brs: [0.02, 0.05, 0], cha: [0.13, 0.09, 0], cho: [0.03, 0.02, 0],
};
const RING = { wbk: 0.18, tim: 2.6, hp: 2.4, ce: 1.8, gl: 2.2, xy: 1.0, sn: 0.8, bd: 2.1, cr: 3.5, sp: 2.6, tri: 1.5, tm: 0.45, pzz: 1.1 };   // orchestra.js RING
// used only when StudioCore is absent or lacks an id
const FALLBACK_DRUMS = {
  obd: { kit: 'orch', sample: 'bd', low: true }, osn: { kit: 'orch', sample: 'sn' }, ocr: { kit: 'orch', sample: 'cr' }, osp: { kit: 'orch', sample: 'sp' },
  tri: { kit: 'orch', sample: 'tri' }, tamb: { kit: 'orch', sample: 'tm' },
  kick: { kit: 'kit', low: true }, snare: { kit: 'kit' }, hat: { kit: 'kit' }, ohat: { kit: 'kit' }, clap: { kit: 'kit' },
  tomL: { kit: 'kit' }, tomM: { kit: 'kit' }, tomH: { kit: 'kit' }, ride: { kit: 'kit' }, crash: { kit: 'kit' },
};
// gain staging; selfTest reports where these land. Track vol 0.8 is unity.
const LEVELS = {
  master: 0.5, limitDb: -3, hallReturn: 0.4, hallSec: 1.8,
  velPow: 1.5, drumVelPow: 1.2,
  orch: { obd: 1.3, osn: 0.8, ocr: 0.6, osp: 0.6, tri: 0.6, tamb: 0.6 },
  sendMin: 0.08, sendDepth: 0.5, sendKit: 0.05, sendOrch: 0.4,
  attack: 0.03, piano: { release: 0.15, ff: 0.7 },
};
const volGain = v => { v = clamp(+v, 0, 1); return v > 0 ? (v / 0.8) * (v / 0.8) : 0; };

// ===================================================================================================================
// Browser state
// ===================================================================================================================
const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
const preferSamples = isBrowser && new URLSearchParams(root.location.search).get('samples') === '1';
const scriptBase = (() => { try { const s = document.currentScript && document.currentScript.src; return s ? s.slice(0, s.lastIndexOf('/') + 1) : ''; } catch (e) { return ''; } })();
let G = null;                 // the live graph
let manualClock = false;      // tests drive tick() themselves
const banks = new Map();      // folder → { recs } | { piano: { MF, FF } }
const kitBufs = new Map();    // kit voice id → [AudioBuffer × KIT_VARIANTS]
const idJobs = new Map(), folderJobs = new Map(), failedAt = new Map(), errors = {};
const pending = new Set();
const prog = { done: 0, total: 0 };
const liveMix = {};
const hallCache = new Map();

const core = () => root.StudioCore || null;
function drumOf(id) {
  const c = core(), t = c && c.DRUM_VOICES;
  if (t && t[id]) return t[id];
  return FALLBACK_DRUMS[id] ? Object.assign({ id }, FALLBACK_DRUMS[id]) : null;
}
function instOf(id) { const c = core(), t = c && c.INSTRUMENTS; return (t && t[id]) || null; }
function sourceOf(id) {
  if (typeof id !== 'string' || !id) return null;
  const d = drumOf(id);
  if (d) return d.kit === 'kit' ? { type: 'kit', id, d } : { type: 'rec', folder: d.sample || (FALLBACK_DRUMS[id] || {}).sample || id, drum: true, d };
  const i = instOf(id);
  if (i) return { type: 'rec', folder: i.sample || id, drum: false, i };
  if (core() && core().INSTRUMENTS) return null;   // core is there and does not know it
  return { type: 'rec', folder: id, drum: false, i: { id, sample: id, depth: 0.4, level: 0 } };
}
const nameOf = id => { const x = drumOf(id) || instOf(id); return (x && x.name) || id; };

function makeBuffer(ch, len, sr, ctx) {
  if (typeof AudioBuffer === 'function') { try { return new AudioBuffer({ numberOfChannels: ch, length: len, sampleRate: sr }); } catch (e) { /* old Safari */ } }
  if (ctx || G) return (ctx || G.ctx).createBuffer(ch, len, sr);
  const OC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
  return new OC(1, 1, sr).createBuffer(ch, len, sr);
}
function hallBuffer(ctx) {
  const sr = ctx.sampleRate;
  if (!hallCache.has(sr)) { const [l, r] = hallIR(sr, LEVELS.hallSec), b = makeBuffer(2, l.length, sr, ctx); b.getChannelData(0).set(l); b.getChannelData(1).set(r); hallCache.set(sr, b); }
  return hallCache.get(sr);
}

// old Safari had only prefixed contexts with callback-only decodeAudioData; give the engine's loaders the promise form
(function shim() {
  if (!isBrowser || root.OfflineAudioContext || !root.webkitOfflineAudioContext) return;
  const W = root.webkitOfflineAudioContext;
  root.OfflineAudioContext = function (ch, len, sr) {
    const c = new W(ch, len, sr), dec = c.decodeAudioData.bind(c);
    c.decodeAudioData = (ab, ok, bad) => new Promise((res, rej) => dec(ab, b => { if (ok) ok(b); res(b); }, e => { if (bad) bad(e); rej(e || new Error('decode failed')); }));
    return c;
  };
})();

// ---- loading ----
function loadScript(url) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = url; s.onload = () => res(); s.onerror = () => rej(new Error('cannot load ' + url)); document.head.appendChild(s); });
}
let enginePromise = null;
function engine() {
  const ok = () => root.TrueTouch && root.TrueTouch.Orchestra && root.TrueTouch.Orchestra.synthBank;
  if (ok()) return Promise.resolve(root.TrueTouch);
  if (!enginePromise) {
    enginePromise = (async () => {
      if (!isBrowser) throw new Error('audio banks need a browser');
      if (!root.TrueTouch) await loadScript(scriptBase + '../assets/engine/truetouch.js');
      if (!root.TrueTouch.Orchestra) await loadScript(scriptBase + '../assets/engine/orchestra.js');
      if (!ok()) await loadScript(scriptBase + '../assets/engine/synth.js');
      if (!ok()) throw new Error('TrueTouch.Orchestra.synthBank is unavailable');
      return root.TrueTouch;
    })();
    enginePromise.catch(() => { enginePromise = null; });
  }
  return enginePromise;
}
let running = 0;
const queue = [];
function limited(fn) { return new Promise((res, rej) => { queue.push({ fn, res, rej }); pump(); }); }
function pump() {
  while (running < 3 && queue.length) {
    const j = queue.shift(); running++;
    Promise.resolve().then(j.fn).then(j.res, j.rej).then(() => { running--; pump(); });
  }
}
// The engine returns trimmed recordings at 44.1 kHz with loopStart/loopLen in samples. Its player loops by jumping back
// J = whole loops from E (80 ms before the end) with a 50 ms crossfade; that crossfade is baked into the buffer here so
// a plain AudioBufferSourceNode loop from E − J to E is seamless.
// Where a recording loops, in samples at its own rate; bakes the crossfade into chans (Float32Arrays, changed in place).
// First choice is the engine's: jump back J = whole manifest loops from E (80 ms before the end), 50 ms linear crossfade.
// When no whole manifest loop fits before E (brs, org, some hns and strs), the last 1.2–1.6 s before E, starting no
// earlier than where the attack has settled, with a 0.2 s equal-power crossfade. Shorter than that: no loop.
function bakeLoop(chans, N, loopStart, loopLen, steadySec, sr = SR) {
  if (!(loopLen > 0)) return null;
  const E = N - Math.round(0.08 * sr);
  const X = Math.round(0.05 * sr), k = Math.floor((E - loopStart - 0.06 * sr) / loopLen), J = k >= 1 ? Math.round(k * loopLen) : 0;
  if (J > 2 * X && E - J - X >= 0) {
    for (const d of chans) for (let i = 0; i < X; i++) { const w = i / X, a = E - X + i; d[a] = d[a] * (1 - w) + d[a - J] * w; }
    return { start: E - J, end: E, fallback: false };
  }
  const X2 = Math.round(0.2 * sr), from = Math.round((steadySec > 0 ? steadySec : 0.6) * sr);
  const J2 = Math.min(Math.round(1.6 * sr), E - from);
  if (J2 < Math.round(1.2 * sr) || E - J2 - X2 < 0) return null;
  for (const d of chans) for (let i = 0; i < X2; i++) { const w = (i / X2) * Math.PI / 2, a = E - X2 + i; d[a] = d[a] * Math.cos(w) + d[a - J2] * Math.sin(w); }
  return { start: E - J2, end: E, fallback: true };
}
function recOf(r, folder) {
  const N = r.L.length, ch = r.R ? 2 : 1, buf = makeBuffer(ch, N, SR);
  buf.getChannelData(0).set(r.L); if (r.R) buf.getChannelData(1).set(r.R);
  const chans = []; for (let c = 0; c < ch; c++) chans.push(buf.getChannelData(c));
  const lp = bakeLoop(chans, N, r.loopStart, r.loopLen, r.steady, SR);
  const loop = lp ? { start: lp.start / SR, end: lp.end / SR, fallback: lp.fallback } : null;
  const rec = { buf, root: r.root, tune: r.tune, pitch: r.pitch, pitch0: r.pitch0, gain: r.gain, loop, folder };
  return rec;
}
// Roots and loop metadata for selfTest. The engine may reuse its bank, so keep the source arrays intact.
function recordingsOf(folder) {
  const B = banks.get(folder); if (!B) return null;
  const list = B.recs || B.piano.MF.concat(B.piano.FF);
  return list.map(r => ({ root: r.root, pitch: +soundsAt(r, 8).toFixed(3), seconds: +r.buf.duration.toFixed(3), loop: r.loop ? (r.loop.fallback ? 'fallback' : 'manifest') : 'none', loopSec: r.loop ? +(r.loop.end - r.loop.start).toFixed(3) : 0 }));
}
function pianoRec(r) {
  const N = r.L.length, buf = makeBuffer(2, N, SR);
  buf.getChannelData(0).set(r.L); buf.getChannelData(1).set(r.R || r.L);
  const rec = { buf, root: r.root, tune: r.tune, gain: r.gain, loop: null, folder: 'piano' };
  return rec;
}
function prepareBank(folder, data, source) {
  if (folder === 'piano') {
    if (!data.MF?.length || !data.FF?.length) throw new Error('incomplete piano layers');
    return { source, piano: { MF: data.MF.map(pianoRec), FF: data.FF.map(pianoRec) } };
  }
  if (!data.length) throw new Error('empty bank for ' + folder);
  return { source, recs: data.map(r => recOf(r, folder)) };
}
function soundSource(id) {
  const s = sourceOf(id);
  if (!s || !loaded(id)) return null;
  return s.type === 'kit' ? 'synth' : banks.get(s.folder).source;
}
function loadFolder(folder) {
  if (folderJobs.has(folder)) return folderJobs.get(folder);
  const p = limited(async () => {
    const TT = await engine(), key = KEY_OF[folder] || folder;
    if (preferSamples) {
      const dir = (StudioAudio.base != null ? StudioAudio.base : scriptBase + '../assets/') + 'samples/' + folder;
      try {
        const data = key === 'pf' ? (await TT.loadBank({ pf: dir })).pf : await TT.Orchestra.loadKey(key, dir);
        return prepareBank(folder, data, 'samples');
      } catch (error) {
        console.warn('StudioAudio: using synthesis for ' + folder + '. ' + error.message);
      }
    }
    return prepareBank(folder, await TT.Orchestra.synthBank(key), 'synth');
  }).then(b => { banks.set(folder, b); return b; });
  folderJobs.set(folder, p);
  p.catch(() => folderJobs.delete(folder));
  return p;
}
// one variant per task, so a build during playback never holds the scheduler's timer for long
async function buildKit(id) {
  const out = [];
  for (let s = 0; s < KIT_VARIANTS; s++) {
    await new Promise(res => setTimeout(res, 0));
    const y = kitRender(id, s, SR), b = makeBuffer(1, y.length, SR); b.getChannelData(0).set(y); out.push(b);
  }
  return out;
}

function loaded(id) {
  const s = sourceOf(id);
  if (!s) return false;
  return s.type === 'kit' ? kitBufs.has(id) : banks.has(s.folder);
}
function ensureOne(id) {
  if (loaded(id)) return Promise.resolve();
  if (idJobs.has(id)) return idJobs.get(id);
  const s = sourceOf(id);
  let p;
  if (!s) p = Promise.reject(new Error('unknown instrument or drum voice: ' + id));
  else if (s.type === 'kit') p = buildKit(id).then(b => { kitBufs.set(id, b); });
  else p = loadFolder(s.folder).then(() => {});
  prog.total++; pending.add(id);
  const settle = err => {
    idJobs.delete(id); pending.delete(id); prog.done++;
    if (err) { failedAt.set(id, Date.now()); errors[id] = String((err && err.message) || err); if (typeof StudioAudio.onError === 'function') StudioAudio.onError(id, errors[id]); else if (isBrowser) console.warn('StudioAudio:', id, errors[id]); }
    else { failedAt.delete(id); delete errors[id]; }
    if (typeof StudioAudio.onProgress === 'function') { try { StudioAudio.onProgress(prog.done, prog.total, nameOf(id)); } catch (e) { /* UI error, not ours */ } }
    if (!pending.size) { prog.done = 0; prog.total = 0; }
  };
  p = p.then(() => settle(null), e => { settle(e); throw e; });
  idJobs.set(id, p);
  return p;
}
// resolves (never rejects) with what loaded and what failed
function ensure(ids) {
  const list = [...new Set([].concat(ids || []))].filter(x => typeof x === 'string' && x);
  return Promise.all(list.map(id => ensureOne(id).then(() => ({ id, ok: true }), e => ({ id, ok: false, error: String((e && e.message) || e) }))))
    .then(rs => ({ loaded: rs.filter(r => r.ok).map(r => r.id), failed: rs.filter(r => !r.ok).map(r => ({ id: r.id, error: r.error })) }));
}
function autoEnsure(events) {
  const want = new Set();
  for (const e of events) if (!want.has(e.inst) && !loaded(e.inst) && !idJobs.has(e.inst) && !(Date.now() - (failedAt.get(e.inst) || -1e9) < 10000)) want.add(e.inst);
  if (want.size) ensure([...want]);
}

// ---- graph and mixer: one builder for live and offline ----
function buildGraph(ctx, o = {}) {
  const g = { ctx, voices: new Set(), tracks: new Map(), offline: !!o.offline, dry: !!o.dry, mix: o.mix || liveMix };
  g.master = ctx.createGain(); g.master.gain.value = LEVELS.master;
  g.comp = ctx.createDynamicsCompressor();   // a safety limiter, not a sound
  g.comp.threshold.value = LEVELS.limitDb; g.comp.knee.value = 0; g.comp.ratio.value = 20; g.comp.attack.value = 0.003; g.comp.release.value = 0.2;
  g.master.connect(g.comp);
  if (o.measure) {   // channels 0–1 after the limiter, 2–3 before it
    const mg = ctx.createChannelMerger(4), s1 = ctx.createChannelSplitter(2), s2 = ctx.createChannelSplitter(2);
    g.comp.connect(s1); g.master.connect(s2);
    s1.connect(mg, 0, 0); s1.connect(mg, 1, 1); s2.connect(mg, 0, 2); s2.connect(mg, 1, 3);
    try { ctx.destination.channelCount = 4; ctx.destination.channelInterpretation = 'discrete'; } catch (e) { /* already 4 */ }
    mg.connect(ctx.destination);
  } else g.comp.connect(ctx.destination);
  if (!g.dry) {
    g.hallIn = ctx.createGain(); g.conv = ctx.createConvolver(); g.conv.normalize = false; g.conv.buffer = hallBuffer(ctx);
    g.hallOut = ctx.createGain(); g.hallOut.gain.value = LEVELS.hallReturn;
    g.hallIn.connect(g.conv); g.conv.connect(g.hallOut); g.hallOut.connect(g.master);
  }
  if (!g.offline && ctx.createAnalyser) { g.meter = ctx.createAnalyser(); g.meter.fftSize = 2048; g.comp.connect(g.meter); g.meterBuf = new Float32Array(g.meter.fftSize); }
  return g;
}
function mixFor(g, tr, inst) {
  const m = g.mix[tr] || {}, i = instOf(inst);
  return { vol: m.vol != null ? m.vol : 0.8, pan: m.pan != null ? m.pan : (i && i.pan != null ? i.pan : 0) };
}
function trackOf(g, tr, inst) {
  let T = g.tracks.get(tr);
  if (!T) {
    const ctx = g.ctx, m = mixFor(g, tr, inst);
    T = { vol: ctx.createGain(), pan: ctx.createStereoPanner ? ctx.createStereoPanner() : null, send: ctx.createGain(), sends: new Map() };
    T.vol.gain.value = volGain(m.vol); T.send.gain.value = volGain(m.vol);
    if (T.pan) { T.pan.pan.value = clamp(+m.pan || 0, -1, 1); T.vol.connect(T.pan); T.pan.connect(g.master); } else T.vol.connect(g.master);
    if (g.hallIn) T.send.connect(g.hallIn);
    g.tracks.set(tr, T);
  }
  return T;
}
function sendOf(g, T, level) {
  if (g.dry || !(level > 0)) return null;
  const k = Math.round(level * 100);
  let n = T.sends.get(k);
  if (!n) { n = g.ctx.createGain(); n.gain.value = k / 100; n.connect(T.send); T.sends.set(k, n); }
  return n;
}
function dropTrack(g, tr) {
  const T = g.tracks.get(tr); if (!T) return;
  for (const n of [T.vol, T.pan, T.send, ...T.sends.values()]) if (n) { try { n.disconnect(); } catch (e) { /* gone */ } }
  g.tracks.delete(tr);
}
function pruneTracks(g, events) {
  const used = new Set(events.map(e => e.tr));
  for (const v of g.voices) used.add(v.tr);
  for (const tr of [...g.tracks.keys()]) if (!used.has(tr)) dropTrack(g, tr);
}
function setMix(m) {
  for (const tr in m || {}) {
    const x = m[tr] || {}, cur = liveMix[tr] || {};
    liveMix[tr] = { vol: x.vol != null ? +x.vol : cur.vol, pan: x.pan != null ? +x.pan : cur.pan };
    const T = G && G.tracks.get(tr);
    if (T) {
      const now = G.ctx.currentTime;
      if (liveMix[tr].vol != null) { const v = volGain(liveMix[tr].vol); T.vol.gain.setTargetAtTime(v, now, 0.015); T.send.gain.setTargetAtTime(v, now, 0.015); }
      if (T.pan && liveMix[tr].pan != null) T.pan.pan.setTargetAtTime(clamp(liveMix[tr].pan, -1, 1), now, 0.015);
    }
  }
}

// ---- voices ----
function soundsAt(rec, dSec) {
  if (rec.pitch != null && isFinite(rec.pitch)) return dSec < 0.5 && !BOWED.has(rec.folder) && rec.pitch0 != null ? rec.pitch0 : rec.pitch;
  return rec.root - rec.tune / 100;
}
function nearest(list, m, dSec) {
  let best = list[0], bd = Infinity;
  for (const r of list) { const d = Math.abs(m - soundsAt(r, dSec)); if (d < bd) { bd = d; best = r; } }
  return best;
}
function envAt(vo, t) {
  if (t <= vo.start) return 0;
  if (t < vo.start + vo.att) return vo.amp * (t - vo.start) / vo.att;
  if (t < vo.holdEnd) return vo.amp;
  if (t < vo.end && vo.end > vo.holdEnd) return vo.amp * (1 - (t - vo.holdEnd) / (vo.end - vo.holdEnd));
  return t < vo.end ? vo.amp : 0;
}
function endVoice(vo) {
  if (vo.done) return;
  vo.done = true;
  try { vo.src.disconnect(); } catch (e) { /* gone */ }
  try { vo.env.disconnect(); } catch (e) { /* gone */ }
  const g = vo.g;
  g.voices.delete(vo);
  if (g === G && S.song && !S.song.trs.has(vo.tr)) { for (const o of g.voices) if (o.tr === vo.tr) return; dropTrack(g, vo.tr); }   // a track that left the song goes when its last note ends
}
function safeStop(src, t) { try { src.stop(t); return true; } catch (e) { return false; } }
// not started yet: it never sounds
function cancelVoice(vo, now) {
  const p = vo.env.gain;
  p.cancelScheduledValues(0); p.setValueAtTime(0, now);
  safeStop(vo.src, now);
  endVoice(vo);
}
function releaseVoice(vo, t, fade) {
  if (vo.done || vo.end <= t) return;
  if (vo.start >= t) { cancelVoice(vo, vo.g.ctx.currentTime); return; }
  const p = vo.env.gain, v = envAt(vo, t);
  p.cancelScheduledValues(t); p.setValueAtTime(v, t); p.linearRampToValueAtTime(0, t + fade);
  vo.amp = v; vo.att = 0; vo.holdEnd = t; vo.end = t + fade;
  safeStop(vo.src, t + fade + 0.02);   // if a second stop() is refused the gain is already at 0
}
function startVoice(g, ev, when, dSec, pass) {
  const s = sourceOf(ev.inst);
  if (!s) return null;
  const ctx = g.ctx, v = clamp(ev.v != null ? +ev.v : 0.8, 0, 1);
  if (!(v > 0)) return null;
  let buf, rate = 1, offset = 0, amp, att = 0, holdEnd, end, loop = null, send;
  const h = hashStr(ev.tr + '|' + ev.inst + '|' + ev.t + '|' + (pass | 0));
  if (s.type === 'kit') {
    const bufs = kitBufs.get(ev.inst); if (!bufs) return null;
    buf = bufs[h % bufs.length];
    rate = 1 + (((h >>> 8) & 255) / 255 - 0.5) * 0.008;
    amp = Math.pow(v, LEVELS.drumVelPow) * fromDb((((h >>> 16) & 255) / 255 - 0.5) * 1.2);
    holdEnd = end = when + buf.duration / rate;
    send = g.dry ? 0 : LEVELS.sendKit;
  } else {
    const B = banks.get(s.folder); if (!B) return null;
    if (s.drum) {
      const rec = B.recs ? B.recs[0] : null; if (!rec) return null;
      buf = rec.buf;
      rate = 1 + (((h >>> 8) & 255) / 255 - 0.5) * 0.006;
      amp = rec.gain * Math.pow(v, LEVELS.drumVelPow) * (LEVELS.orch[ev.inst] || 0.8);
      end = when + Math.min(RING[s.folder] || 2.5, buf.duration / rate);
      holdEnd = Math.max(when, end - 0.12);
      send = g.dry ? 0 : LEVELS.sendOrch;
    } else {
      const m = +ev.m; if (!isFinite(m)) return null;
      const info = s.i || {}, trim = fromDb(+info.level || 0);
      send = g.dry ? 0 : LEVELS.sendMin + LEVELS.sendDepth * clamp(info.depth != null ? +info.depth : 0.4, 0, 1);
      dSec = Math.max(0.03, dSec || 0);
      if (B.piano) {
        const list = v > LEVELS.piano.ff && B.piano.FF.length ? B.piano.FF : B.piano.MF, rec = nearest(list, m, dSec);
        buf = rec.buf; rate = Math.pow(2, (m - soundsAt(rec, dSec)) / 12);
        amp = rec.gain * Math.pow(v, LEVELS.velPow) * trim; att = 0.002;
        holdEnd = when + dSec;
        end = Math.min(holdEnd + LEVELS.piano.release, when + buf.duration / rate);
        holdEnd = Math.min(holdEnd, end);
      } else {
        const rec = nearest(B.recs, m, dSec), sustain = info.sustain != null ? !!info.sustain : !!rec.loop;
        buf = rec.buf; rate = Math.pow(2, (m - soundsAt(rec, dSec)) / 12);
        amp = rec.gain * Math.pow(v, LEVELS.velPow) * trim;
        if (sustain) {
          const o = OFF[s.folder]; offset = o ? (dSec < 0.25 ? o[0] : dSec < 0.8 ? o[1] : o[2]) : 0;
          att = Math.min(LEVELS.attack, dSec * 0.4);
          const rel = clamp(0.12 + 0.06 * dSec, 0.12, 0.25);
          holdEnd = when + dSec; end = holdEnd + rel;
          if (rec.loop) loop = rec.loop;
          else { const lim = when + Math.max(0.02, (buf.duration - offset) / rate); if (end > lim) { end = lim; holdEnd = Math.max(when + att, end - rel); } }
        } else {
          end = when + Math.min(RING[s.folder] || 3, buf.duration / rate);
          holdEnd = Math.max(when, end - 0.1);
        }
      }
    }
  }
  if (!(end > when)) return null;
  const T = trackOf(g, ev.tr, ev.inst), sn = sendOf(g, T, send);
  const src = ctx.createBufferSource(), env = ctx.createGain();
  src.buffer = buf; src.playbackRate.value = rate;
  if (loop) { src.loop = true; src.loopStart = loop.start; src.loopEnd = loop.end; }
  const p = env.gain;
  p.value = 0;
  if (att > 0) { p.setValueAtTime(0, when); p.linearRampToValueAtTime(amp, when + att); } else p.setValueAtTime(amp, when);
  if (end > holdEnd) { p.setValueAtTime(amp, holdEnd); p.linearRampToValueAtTime(0, end); }
  src.connect(env); env.connect(T.vol); if (sn) env.connect(sn);
  src.start(when, offset); src.stop(end + 0.02);
  const vo = { g, src, env, tr: ev.tr, inst: ev.inst, start: when, att, holdEnd, end, amp, done: false };
  src.onended = () => endVoice(vo);
  if (ev.inst === 'hat') for (const o of g.voices) if (o.inst === 'ohat' && o.tr === ev.tr && o.start < when && o.end > when) releaseVoice(o, when, 0.03);   // the closed hat chokes the open one
  g.voices.add(vo);
  if (!g.offline && g.voices.size > MAX_VOICES) {
    let old = null; for (const o of g.voices) if (o !== vo && o.start <= ctx.currentTime && (!old || o.start < old.start)) old = o;
    if (old) releaseVoice(old, ctx.currentTime, 0.03);
  }
  return vo;
}

// ===================================================================================================================
// Live playback
// ===================================================================================================================
// Position is an unwrapped Q count; anchor maps it to context time. k and pos are how far scheduling has got: pass k,
// position pos inside the pass. Windows are half-open, so nothing is scheduled twice and nothing is skipped.
const S = { song: null, playing: false, anchor: null, prev: null, k: 0, pos: 0, timer: null, stopQ: 0, startT: 0, startQ: 0 };
function qAt(t) { const a = S.prev && t < S.anchor.t0 ? S.prev : S.anchor; return a.q0 + (t - a.t0) * a.bpm / 60; }
function tAt(q) { const a = S.anchor; return a.t0 + (q - a.q0) * 60 / a.bpm; }
function lowerBound(ev, x) { let lo = 0, hi = ev.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ev[m].t < x) lo = m + 1; else hi = m; } return lo; }
const hidden = () => { try { return isBrowser && document.hidden; } catch (e) { return false; } };

function fire(e, qAbs, pass, now) {
  let when = tAt(qAbs);
  if (when < now) { if (now - when > LATE_OK) return; when = now; }
  if (!loaded(e.inst)) return;
  startVoice(G, e, when, (e.d || 0) * 60 / S.anchor.bpm, pass);
}
function tick() {
  if (!S.playing || !G || !S.song || !(S.song.L > 0) || !S.anchor) return;
  const now = G.ctx.currentTime, song = S.song, L = song.L, ev = song.events;
  const qNow = qAt(now);
  if (S.k * L + S.pos < qNow - 1e-6) {   // fell behind (background tab, stalled thread): skip what is past
    let k = Math.floor(qNow / L), pos = qNow - k * L;
    if (pos >= L) { k++; pos = 0; }
    S.k = k; S.pos = Math.max(0, pos);
  }
  const qEnd = qAt(now + (hidden() ? HIDDEN_LOOKAHEAD : LOOKAHEAD));
  for (let guard = 0; guard < 64; guard++) {
    const base = S.k * L, b = Math.min(qEnd - base, L);
    if (!(b > S.pos)) break;
    for (let i = lowerBound(ev, S.pos); i < ev.length && ev[i].t < b; i++) fire(ev[i], base + ev[i].t, S.k, now);
    if (b >= L) { S.k++; S.pos = 0; } else { S.pos = b; break; }
  }
}
function startTimer() {
  if (manualClock || S.timer) return;
  S.timer = setInterval(tick, TICK_MS);
}
function stopTimer() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }
if (isBrowser) { try { document.addEventListener('visibilitychange', () => tick()); } catch (e) { /* no document events */ } }

function normSong(s) {
  s = s || {};
  let events = Array.isArray(s.events) ? s.events.filter(e => e && isFinite(e.t)) : [];
  for (let i = 1; i < events.length; i++) if (events[i].t < events[i - 1].t) { events = events.slice().sort((a, z) => a.t - z.t); break; }
  const L = Math.max(0, +s.lengthQ || 0);
  if (L > 0) events = events.filter(e => e.t >= 0 && e.t < L);
  return { events, L, bpm: clamp(+s.bpm || 120, 20, 400), trs: new Set(events.map(e => e.tr)) };
}
function setSong(s) {
  const nu = normSong(s);
  autoEnsure(nu.events);
  if (!S.playing || !G) { S.song = nu; return; }
  const now = G.ctx.currentTime;
  if (!S.song || !(S.song.L > 0) || !S.anchor) {
    S.song = nu; S.anchor = { t0: now + START_DELAY, q0: 0, bpm: nu.bpm }; S.prev = null; S.k = 0; S.pos = 0; S.startT = S.anchor.t0; S.startQ = 0;
    tick(); return;
  }
  // the old song plays until cutT, the new one from there; what was scheduled at or after cutT is cancelled
  const cutT = Math.max(now + CUT, S.anchor.t0), qc = qAt(cutT), Lold = S.song.L;
  let pos = ((qc % Lold) + Lold) % Lold;
  if (nu.L > 0 && pos >= nu.L) pos %= nu.L;
  const keep = new Set(nu.events.map(e => e.tr + '\u0001' + e.inst));
  for (const vo of [...G.voices]) {
    if (vo.tr === AUDITION) continue;
    if (vo.start >= cutT - 1e-6) cancelVoice(vo, now);
    else if (!keep.has(vo.tr + '\u0001' + vo.inst)) releaseVoice(vo, now, 0.08);   // a removed or muted track lets go of its held notes
  }
  // the old mapping, moved into the new frame, still serves the few ms before cutT (posQ, the behind check in tick)
  S.prev = { t0: S.anchor.t0, q0: S.anchor.q0 - (qc - pos), bpm: S.anchor.bpm };
  S.anchor = { t0: cutT, q0: pos, bpm: nu.bpm }; S.k = 0; S.pos = pos; S.song = nu;
  pruneTracks(G, nu.events);
  tick();
}
function init() {
  if (G) {
    const st = G.ctx.state;
    if ((st === 'suspended' || st === 'interrupted') && G.ctx.resume) { try { G.ctx.resume().catch(() => {}); } catch (e) { /* old Safari: no promise */ } }
    return true;
  }
  const AC = root.AudioContext || root.webkitAudioContext;
  if (!AC) { errors.audio = '这个浏览器不支持网页音频'; return false; }
  try { if (root.navigator && navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* Safari < 16.4 */ }
  let ctx;
  try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); }
  G = buildGraph(ctx, {});
  try {   // a silent sample started inside the gesture unlocks iOS output
    const b = ctx.createBuffer(1, 1, ctx.sampleRate), s = ctx.createBufferSource();
    s.buffer = b; s.connect(ctx.destination); s.onended = () => { try { s.disconnect(); } catch (e) { /* gone */ } }; s.start(0);
  } catch (e) { /* not needed */ }
  if (ctx.state !== 'running' && ctx.resume) { try { ctx.resume().catch(() => {}); } catch (e) { /* no promise */ } }
  return true;
}
function play(fromQ = 0) {
  if (!init()) return false;
  if (S.playing) stop();
  const L = S.song ? S.song.L : 0;
  let q = +fromQ || 0;
  q = L > 0 ? ((q % L) + L) % L : 0;
  const t0 = G.ctx.currentTime + START_DELAY;
  S.anchor = { t0, q0: q, bpm: S.song ? S.song.bpm : 120 }; S.prev = null; S.k = 0; S.pos = q; S.startT = t0; S.startQ = q;
  S.playing = true;
  startTimer(); tick();
  return true;
}
function stop() {
  if (S.playing) S.stopQ = posQ();
  S.playing = false; stopTimer();
  if (!G) return;
  const now = G.ctx.currentTime;
  for (const vo of [...G.voices]) { if (vo.tr === AUDITION) continue; if (vo.start >= now) cancelVoice(vo, now); else releaseVoice(vo, now, 0.12); }
  if (S.song) pruneTracks(G, []);
}
function posQ() {
  if (!S.playing || !G || !S.song || !(S.song.L > 0) || !S.anchor) return S.stopQ;
  const t = G.ctx.currentTime - (G.ctx.outputLatency || G.ctx.baseLatency || 0);
  if (t < S.startT) return S.startQ;
  const L = S.song.L, q = qAt(t);
  return ((q % L) + L) % L;
}
function audition(id, m, v = 0.8) {
  if (!init()) return;
  if (!loaded(id)) { const t0 = Date.now(); ensureOne(id).then(() => { if (Date.now() - t0 < 1500) audition(id, m, v); }, () => {}); return; }
  if (m == null) { const i = instOf(id); m = i && i.range ? Math.round((i.range[0] + i.range[1]) / 2) : 60; }
  startVoice(G, { t: 0, d: 0, tr: AUDITION, inst: id, m, v }, G.ctx.currentTime + 0.01, 0.6, Date.now() & 0xffff);
}
function meter() {
  if (!G || !G.meter) return { peak: -120, rms: -120 };
  G.meter.getFloatTimeDomainData(G.meterBuf);
  return { peak: dB(peakOf(G.meterBuf)), rms: dB(rmsOf(G.meterBuf)) };
}

// ===================================================================================================================
// Offline render, WAV, self test
// ===================================================================================================================
function renderCtx(ctx) {
  return new Promise((res, rej) => {
    ctx.oncomplete = e => res(e.renderedBuffer);
    try { const p = ctx.startRendering(); if (p && p.then) p.then(res, rej); } catch (e) { rej(e); }
  });
}
async function renderOffline(o = {}) {
  const song = normSong(o), tail = o.tailSec != null ? +o.tailSec : 2.5, spb = 60 / song.bpm;
  const { failed } = await ensure([...new Set(song.events.map(e => e.inst))]);
  if (failed.length) throw new Error("音色加载失败 " + failed.map(x => x.id).join(", "));
  const OC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
  if (!OC) throw new Error('no OfflineAudioContext');
  const lenSec = (song.L > 0 ? song.L : (song.events.length ? song.events[song.events.length - 1].t + 1 : 1)) * spb + tail;
  const n = Math.max(1, Math.ceil(lenSec * SR)), ch = o.measure ? 4 : 2;
  const ctx = new OC(ch, n, SR), g = buildGraph(ctx, { offline: true, measure: !!o.measure, dry: !!o.dry, mix: o.mix || liveMix });
  for (const e of song.events) if (loaded(e.inst)) startVoice(g, e, e.t * spb, (e.d || 0) * spb, 0);
  const buf = await renderCtx(ctx);
  const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const peak = Math.max(peakOf(L), peakOf(R)), rms = Math.sqrt((rmsOf(L) ** 2 + rmsOf(R) ** 2) / 2);
  const out = { L, R, sampleRate: SR, peak, rms, peak_dB: r1(dB(peak)), rms_dB: r1(dB(rms)) };
  if (o.measure && buf.numberOfChannels >= 4) {
    const pre = Math.max(peakOf(buf.getChannelData(2)), peakOf(buf.getChannelData(3)));
    out.preLimiterPeak_dB = r1(dB(pre));
    out.overLimiter_dB = r1(dB(pre) - LEVELS.limitDb);
    out.limiterReduction_dB = r1(Math.max(0, dB(pre) - dB(peak)));
  }
  return out;
}
function encodeWav(L, R, sampleRate = SR) { return new Blob([wavBytes(L, R, sampleRate)], { type: 'audio/wav' }); }

async function selfTest() {
  const c = core();
  if (!c || !c.INSTRUMENTS) throw new Error('selfTest needs StudioCore');
  const t0 = Date.now(), out = { instruments_dB: {}, drums: {}, song: null, failed: [] };
  const instIds = Object.keys(c.INSTRUMENTS), drumIds = Object.keys(c.DRUM_VOICES || FALLBACK_DRUMS);
  const ld = await ensure(instIds.concat(drumIds));
  out.failed = ld.failed;
  // one middle note per instrument at v 0.7, 4 s apart, dry, one render
  const gap = 4, ev = [];
  instIds.forEach((id, i) => { const r = c.INSTRUMENTS[id].range || [48, 72]; ev.push({ t: i * gap, d: 1, tr: 'st:' + id, inst: id, m: Math.round((r[0] + r[1]) / 2), v: 0.7 }); });
  const mixI = Object.fromEntries(ev.map(e => [e.tr, { vol: 0.8, pan: 0 }]));
  const ri = await renderOffline({ events: ev, lengthQ: ev.length * gap, bpm: 60, mix: mixI, dry: true, tailSec: 0 });
  ev.forEach(e => { if (loaded(e.inst)) { const a = e.t * SR, b = a + SR; out.instruments_dB[e.inst] = r1(dB(Math.sqrt((rmsOf(ri.L, a, b) ** 2 + rmsOf(ri.R, a, b) ** 2) / 2))); } });
  // each drum voice at v 1
  const dv = drumIds.map((id, i) => ({ t: i * gap, d: 0, tr: 'sd:' + id, inst: id, m: null, v: 1 }));
  const rd = await renderOffline({ events: dv, lengthQ: dv.length * gap, bpm: 60, mix: Object.fromEntries(dv.map(e => [e.tr, { vol: 0.8, pan: 0 }])), dry: true, tailSec: 0 });
  dv.forEach(e => {
    if (!loaded(e.inst)) return;
    const a = e.t * SR, seg = new Float32Array(Math.round(0.5 * SR));
    for (let i = 0; i < seg.length; i++) seg[i] = 0.5 * (rd.L[a + i] + rd.R[a + i]);
    const x = { peak_dB: r1(dB(Math.max(peakOf(rd.L.subarray(a, a + gap * SR)), peakOf(rd.R.subarray(a, a + gap * SR))))), rms300ms_dB: r1(dB(rmsOf(seg, 0, 0.3 * SR))) };
    if ((drumOf(e.inst) || {}).low) { x.under120Hz = +bandShare(seg, SR, 0, 120).toFixed(3); x.hz45to70 = +bandShare(seg, SR, 45, 70).toFixed(3); }
    out.drums[e.inst] = x;
  });
  // held: an 8 s note at every recording of every sustained instrument (one folder once), level late against early, and seams
  out.held = { endsEarly: [], seams: [], notes: 0, fallbackLoops: [] };
  const seenF = new Set();
  for (const id of instIds) {
    const inf = c.INSTRUMENTS[id], f = inf.sample || id;
    if (!inf.sustain || seenF.has(f) || !loaded(id)) continue;
    seenF.add(f);
    const recs = recordingsOf(f) || [], hv = recs.map((r, i) => ({ t: i * 9, d: 8, tr: 'sh:' + id, inst: id, m: r.pitch, v: 0.7 }));
    recs.forEach(r => { if (r.loop === 'fallback') out.held.fallbackLoops.push(f + ':' + r.root); });
    if (!hv.length) continue;
    const rh = await renderOffline({ events: hv, lengthQ: hv.length * 9, bpm: 60, mix: { ['sh:' + id]: { vol: 0.8, pan: 0 } }, dry: true, tailSec: 0 });
    const lv = (a, b) => { let s2 = 0; const i0 = Math.round(a * SR), i1 = Math.round(b * SR); for (let i = i0; i < i1; i++) { const x = 0.5 * (rh.L[i] + rh.R[i]); s2 += x * x; } return dB(Math.sqrt(s2 / Math.max(1, i1 - i0))); };
    hv.forEach((e, i) => {
      out.held.notes++;
      const t = e.t, tag = id + '(' + f + '):' + recs[i].root;
      if (lv(t + 6.5, t + 7.5) < lv(t + 1, t + 2) - 6) out.held.endsEarly.push(tag);
      const w = []; for (let a = 1; a + 0.05 <= 7.5 + 1e-9; a += 0.05) w.push(lv(t + a, t + a + 0.05));
      const med = w.slice().sort((x, z) => x - z)[w.length >> 1];
      if (w.some(x => x < med - 12)) out.held.seams.push(tag);
    });
  }
  // the default song, whole and track by track
  if (c.newSong && c.compile) {
    const song = c.newSong(), cp = c.compile(song), mix = Object.fromEntries(song.tracks.map(t => [t.id, { vol: t.vol, pan: t.pan }]));
    const base = { lengthQ: cp.lengthQ, bpm: song.bpm, mix, tailSec: 2 };
    const full = await renderOffline(Object.assign({ events: cp.events, measure: true }, base));
    const s = { peak_dB: full.peak_dB, rms_dB: full.rms_dB, preLimiterPeak_dB: full.preLimiterPeak_dB, overLimiter_dB: full.overLimiter_dB, limiterReduction_dB: full.limiterReduction_dB, tracks: {} };
    let loudPitched = -Infinity;
    for (const t of song.tracks) {
      const e = cp.events.filter(x => x.tr === t.id); if (!e.length) continue;
      const r = await renderOffline(Object.assign({ events: e }, base));
      s.tracks[t.id + ' ' + (t.name || '')] = r.peak_dB;
      if (t.kind !== 'drums') loudPitched = Math.max(loudPitched, r.peak_dB);
    }
    const lowIds = new Set(drumIds.filter(id => (drumOf(id) || {}).low)), ke = cp.events.filter(x => lowIds.has(x.inst));
    if (ke.length) {
      const r = await renderOffline(Object.assign({ events: ke }, base));
      s.lowDrumPeak_dB = r.peak_dB;
      if (isFinite(loudPitched)) { s.loudestPitchedPeak_dB = loudPitched; s.lowDrumMinusPitched_dB = r1(r.peak_dB - loudPitched); s.lowDrumWithin6dB = Math.abs(r.peak_dB - loudPitched) <= 6; }
    }
    s.limiterWithin3dB = !(full.overLimiter_dB > 3);
    out.song = s;
  }
  out.ms = Date.now() - t0;
  if (isBrowser) { console.table(out.instruments_dB); console.table(out.drums); if (out.song) console.table(out.song.tracks); console.log('StudioAudio.selfTest', JSON.stringify(out, null, 1)); }
  return out;
}

const StudioAudio = {
  SR, LEVELS, base: null,
  init, ensure, loaded, soundSource, setSong, setMix, play, stop, posQ, audition, renderOffline, encodeWav, selfTest, meter,
  get playing() { return S.playing; },
  get ready() { return !!G; },
  pending: () => [...pending],
  errors: () => Object.assign({}, errors),
  onProgress: null, onError: null,
  Kit: { ids: KIT_IDS, peaks: KIT_PEAK, variants: KIT_VARIANTS, render: kitRender },
  hallIR, wavBytes, bakeLoop, bandShare, highPeak, peakOf, rmsOf, biquad,
  // for test/kit.test.js: drive the scheduler with a stand-in context and no timer
  _test: {
    attach(ctx) { stopTimer(); manualClock = true; G = buildGraph(ctx, {}); },
    tick, state: () => S, voices: () => (G ? [...G.voices] : []), tracks: () => (G ? G.tracks.size : 0),
    recordings: recordingsOf,
  },
};
if (typeof module === 'object' && module.exports) module.exports = StudioAudio;
root.StudioAudio = StudioAudio;
})(typeof window !== 'undefined' ? window : globalThis);
