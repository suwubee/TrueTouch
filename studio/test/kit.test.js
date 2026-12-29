// node studio/test/kit.test.js — the computed kit, the hall, WAV, and the live scheduler against a stand-in AudioContext.
// One PASS/FAIL line per check; exit code 1 on any failure.
'use strict';
const A = require('../audio.js');
const SR = A.SR;
let fails = 0;
const check = (ok, name, info = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  ' + info : ''}`); };
const dB = x => 20 * Math.log10(Math.max(1e-12, x));
const f1 = x => (Math.round(x * 10) / 10).toFixed(1);

// ---- 1. kit voices ----
console.log('\n# computed kit (variant 0; peak and RMS over the whole voice)');
console.log('voice   len_s  peak_dB  rms_dB  >2kHz_peak_dB(first 15 ms)');
for (const id of A.Kit.ids) {
  const y = A.Kit.render(id, 0), len = y.length / SR, pk = A.peakOf(y), rm = A.rmsOf(y);
  console.log(`${id.padEnd(7)} ${len.toFixed(2).padStart(5)}  ${f1(dB(pk)).padStart(7)}  ${f1(dB(rm)).padStart(6)}  ${f1(dB(A.highPeak(y, SR, 2000, 15))).padStart(6)}`);
  let finite = true; for (let i = 0; i < y.length; i++) if (!isFinite(y[i])) { finite = false; break; }
  check(finite, `${id}: no NaN`);
  check(Math.abs(pk - A.Kit.peaks[id]) < 1e-6 && pk <= 1, `${id}: peak is its design value`, f1(dB(pk)) + ' dBFS');
  check(Math.abs(y[y.length - 1]) < 1e-6, `${id}: ends at zero`);
  const z = A.Kit.render(id, 0), w = A.Kit.render(id, 1);
  let same = z.length === y.length; for (let i = 0; same && i < y.length; i++) if (z[i] !== y[i]) same = false;
  let diff = 0; for (let i = 0; i < Math.min(w.length, y.length); i++) diff = Math.max(diff, Math.abs(w[i] - y[i]));
  check(same, `${id}: same seed, same samples`);
  check(diff > 1e-4, `${id}: another seed is another hit`);
}
const kick = A.Kit.render('kick', 0);
const low = A.bandShare(kick, SR, 0, 120), band = A.bandShare(kick, SR, 45, 70), click = A.highPeak(kick, SR, 2000, 15) / A.peakOf(kick);
console.log(`kick: energy under 120 Hz ${(low * 100).toFixed(1)} %, in 45–70 Hz ${(band * 100).toFixed(1)} %, click above 2 kHz ${f1(dB(click))} dB re peak`);
check(low >= 0.6, 'kick: at least 60 % of its energy under 120 Hz', (low * 100).toFixed(1) + ' %');
check(band >= 0.3, 'kick: at least 30 % of its energy in 45–70 Hz', (band * 100).toFixed(1) + ' %');
check(click >= 0.1, 'kick: a click above 2 kHz no more than 20 dB under its peak', f1(dB(click)) + ' dB');
const sn = A.Kit.render('snare', 0), hat = A.Kit.render('hat', 0);
check(A.bandShare(sn, SR, 1000, 20000) > 0.4, 'snare: noise above 1 kHz carries the sound', (A.bandShare(sn, SR, 1000, 20000) * 100).toFixed(1) + ' %');
check(A.bandShare(hat, SR, 5000, 22050) > 0.7, 'hat: energy above 5 kHz', (A.bandShare(hat, SR, 5000, 22050) * 100).toFixed(1) + ' %');
check(A.bandShare(kick, SR, 0, 120) > A.bandShare(A.Kit.render('tomL', 0), SR, 0, 120), 'kick is lower than the low tom');

// ---- 2. hall impulse response ----
console.log('\n# hall');
const [hl, hr] = A.hallIR(48000, 1.8);
let e = 0; for (let i = 0; i < hl.length; i++) e += hl[i] * hl[i];
let corr = 0; for (let i = 0; i < hl.length; i++) corr += hl[i] * hr[i];
const seg = (x, a, b) => A.rmsOf(x, a * 48000, b * 48000);
const decay = dB(seg(hl, 1.2, 1.4) / seg(hl, 0.05, 0.25));
check(Math.abs(hl.length / 48000 - 1.95) < 0.01, 'hall: 1.8 s plus margin', (hl.length / 48000).toFixed(2) + ' s');
check(Math.abs(e - 1) < 1e-3, 'hall: unit energy per ear');
check(Math.abs(corr) < 0.1, 'hall: ears decorrelated', corr.toFixed(3));
check(decay < -35 && decay > -55, 'hall: about −40 dB from 0.15 s to 1.3 s (RT60 1.8 s)', f1(decay) + ' dB');

// ---- 3. WAV ----
const wl = new Float32Array([0, 0.5, -1, 2]), wb = new DataView(A.wavBytes(wl, wl, 44100));
check(wb.byteLength === 44 + 16 && wb.getUint32(24, true) === 44100 && wb.getUint16(34, true) === 16 && wb.getInt16(44 + 4, true) === 16384 && wb.getInt16(44 + 12, true) === 32767, 'wav: 16 bit stereo header and clipping');

// ---- 3b. loops baked into a recording ----
console.log('\n# loops');
{
  const tone = (sec, f = 220) => { const n = Math.round(sec * SR), x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin(2 * Math.PI * f * i / SR) * (1 + 0.2 * Math.sin(2 * Math.PI * 3.1 * i / SR)); return x; };
  const step = 2 * Math.PI * 220 / SR * 0.6;   // largest sample-to-sample change of the tone
  const seam = (x, lp) => Math.abs(x[lp.start] - x[lp.end - 1]);   // playback goes from end − 1 to start
  // brs 41: loop 3.53 + 1.74 s in a 3.5 s file, settled at 0.3 s
  const a = tone(3.5), la = A.bakeLoop([a], a.length, 3.53172 * SR, 1.74044 * SR, 0.3);
  check(la && la.fallback && Math.abs((la.end - la.start) / SR - 1.6) < 1e-3 && la.start >= 0.3 * SR, 'a manifest loop that does not fit gets a 1.6 s fallback loop', la ? `${(la.start / SR).toFixed(3)}–${(la.end / SR).toFixed(3)} s` : 'none');
  check(la && seam(a, la) <= step * 1.5, 'fallback loop seam is continuous', la ? seam(a, la).toFixed(4) : '');
  const b0 = tone(4), b = Float32Array.from(b0), lb = A.bakeLoop([b], b.length, 0.37103 * SR, 2.024 * SR, 0.3);
  check(lb && !lb.fallback && lb.end - lb.start === Math.round(2.024 * SR), 'a manifest loop that fits is kept', lb ? ((lb.end - lb.start) / SR).toFixed(3) + ' s' : 'none');
  let changed = 0; for (let i = 0; i < b.length; i++) if (b[i] !== b0[i]) { if (i < lb.end - Math.round(0.05 * SR) || i >= lb.end) changed++; }
  check(changed === 0, 'only its 50 ms crossfade is touched');
  const c = tone(1.3);
  check(A.bakeLoop([c], c.length, 1.0 * SR, 1.0 * SR, 0.3) === null, 'a recording too short for a fallback stays unlooped');
  check(A.bakeLoop([c], c.length, 0, 0, 0) === null, 'a struck recording (no loop) stays unlooped');
}

// ---- 4. the live scheduler against a stand-in context ----
console.log('\n# scheduler (stand-in AudioContext, bpm 60 so 1 Q = 1 s)');
function Param(v = 0) { return { value: v, calls: [], setValueAtTime(x, t) { this.calls.push(['set', x, t]); }, linearRampToValueAtTime(x, t) { this.calls.push(['lin', x, t]); }, setTargetAtTime(x, t, c) { this.calls.push(['tgt', x, t, c]); this.value = x; }, cancelScheduledValues(t) { this.calls.push(['cancel', t]); } }; }
let created = 0, disconnected = 0;
function Node(extra) { created++; return Object.assign({ outs: 0, connect(n) { this.outs++; return n; }, disconnect() { if (this.outs) disconnected++; this.outs = 0; } }, extra); }
const sources = [];
const ctx = {
  currentTime: 0, sampleRate: 48000, state: 'running', destination: { channelCount: 2 },
  createGain() { return Node({ gain: Param(1) }); },
  createStereoPanner() { return Node({ pan: Param(0) }); },
  createDynamicsCompressor() { return Node({ threshold: Param(), knee: Param(), ratio: Param(), attack: Param(), release: Param() }); },
  createConvolver() { return Node({ normalize: true, buffer: null }); },
  createAnalyser() { return Node({ fftSize: 2048, getFloatTimeDomainData() {} }); },
  createBuffer(ch, len, sr) { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { numberOfChannels: ch, length: len, sampleRate: sr, duration: len / sr, getChannelData: i => d[i] }; },
  createBufferSource() {
    const s = Node({ buffer: null, loop: false, playbackRate: Param(1), onended: null, startAt: null, stopAt: null, ended: false,
      start(t, off) { if (this.startAt !== null) throw new Error('start twice'); this.startAt = t; this.off = off || 0; },
      stop(t) { this.stopAt = t; } });
    sources.push(s); return s;
  },
};
// advance the clock in 25 ms steps, ticking and ending sources as a browser would
function run(to, tick = true) {
  while (ctx.currentTime < to - 1e-9) {
    ctx.currentTime = Math.min(to, +(ctx.currentTime + 0.025).toFixed(6));
    for (const s of sources) if (!s.ended && s.startAt !== null && s.stopAt !== null && s.stopAt <= ctx.currentTime) { s.ended = true; if (s.onended) s.onended(); }
    if (tick) A._test.tick();
  }
}
const sounding = s => s.startAt !== null && !(s.stopAt !== null && s.stopAt <= s.startAt + 1e-9);   // cancelled = stopped at or before its start
const kicksBetween = (a, b) => sources.filter(s => sounding(s) && s.startAt >= a && s.startAt < b && s.kind === 'kick').map(s => s.startAt);
// tag sources by the buffer they play: kick buffers are 0.55 s long, snare 0.4 s
const tag = () => { for (const s of sources) if (!s.kind && s.buffer) s.kind = Math.abs(s.buffer.duration - 0.55) < 0.01 ? 'kick' : Math.abs(s.buffer.duration - 0.4) < 0.01 ? 'snare' : 'other'; };

(async () => {
  A._test.attach(ctx);
  const errs = [];
  A.onError = (id, msg) => errs.push(id);
  // play before anything is loaded, with an event for a recording that cannot load here
  const song = { lengthQ: 4, bpm: 60, events: [0, 1, 2, 3].map(t => ({ t, d: 0, tr: 'd', inst: 'kick', m: null, v: 1 })).concat([{ t: 0.5, d: 1, tr: 'p', inst: 'strs', m: 60, v: 0.7 }, { t: 3.99, d: 0, tr: 'd', inst: 'snare', m: null, v: 0.8 }]) };
  song.events.sort((a, z) => a.t - z.t);
  let threw = false;
  try { A.setSong(song); A.play(0); run(0.5); } catch (err) { threw = err; }
  check(!threw, 'play before anything is loaded does not throw', threw ? String(threw) : '');
  check(sources.length === 0, 'nothing sounds before it is loaded', sources.length + ' sources');
  await A.ensure(['kick', 'snare']);
  await new Promise(r => setTimeout(r, 20));
  check(A.loaded('kick') && A.loaded('snare') && !A.loaded('strs'), 'kit voices load; the recording does not (no browser)', 'errors for: ' + errs.join(','));
  A.stop(); run(1);
  sources.length = 0;
  // loop, t = 0 on every pass, a hit just before the end
  ctx.currentTime = 10; A.play(0); const T0 = 10 + 0.06;
  run(10 + 9.0); tag();
  const k1 = kicksBetween(T0 - 0.01, T0 + 8.999);
  const want = Array.from({ length: 9 }, (_, i) => T0 + i);
  check(k1.length === 9 && want.every((w, i) => Math.abs(k1[i] - w) < 1e-6), 'loop: each kick once, t = 0 on every pass', k1.length + ' kicks in 9 Q');
  const sn1 = sources.filter(s => s.kind === 'snare' && sounding(s)).map(s => +(s.startAt - T0).toFixed(4));
  check(sn1.length === 2 && sn1[0] === 3.99 && sn1[1] === 7.99, 'loop: a hit at 3.99 Q plays on every pass', sn1.join(' '));
  const allK = sources.filter(s => s.kind === 'kick' && sounding(s)).map(s => s.startAt.toFixed(6));
  check(new Set(allK).size === allK.length, 'no hit sounds twice at one time', allK.length + ' kicks');
  const pastStart = sources.filter(s => s.startAt !== null && s.startAt < 10).length;
  check(pastStart === 0, 'nothing scheduled in the past');
  // setSong while playing, many times, same events: no doubles and no gaps
  const before = ctx.currentTime, cut0 = sources.length;
  for (let i = 0; i < 12; i++) { run(ctx.currentTime + 0.1); A.setSong(song); }
  run(before + 4); tag();
  const k2 = kicksBetween(before - 0.5, before + 3.5).map(t => +(t - T0).toFixed(6));
  const gaps = k2.slice(1).map((t, i) => +(t - k2[i]).toFixed(6));
  check(k2.length === 4 && gaps.every(g => Math.abs(g - 1) < 1e-6), 'setSong while playing: no double, no gap', 'kicks at ' + k2.join(' '));
  check(sources.length > cut0, 'setSong while playing goes on scheduling');
  // tempo change keeps the position in Q
  const tq = ctx.currentTime, q1 = A.posQ();
  A.setSong(Object.assign({}, song, { bpm: 120 }));
  const q2 = A.posQ();
  check(Math.abs(q1 - q2) < 0.02, 'tempo change keeps the position in Q', `${q1.toFixed(3)} → ${q2.toFixed(3)}`);
  run(tq + 3); tag();
  const k3 = kicksBetween(tq + 0.02, tq + 3);
  const g3 = k3.slice(1).map((t, i) => +(t - k3[i]).toFixed(6));
  check(k3.length >= 5 && g3.every(g => Math.abs(g - 0.5) < 1e-6), 'after the change kicks come every 0.5 s', g3.join(' '));
  check(Math.abs(((A.posQ() - q2) - (ctx.currentTime - tq) * 2 + 400) % 4) < 0.03 || Math.abs(((A.posQ() - q2) - (ctx.currentTime - tq) * 2 + 400) % 4 - 4) < 0.03, 'position runs at the new tempo');
  // a tab that was in the background: the clock jumps 7 s with no ticks
  const n0 = sources.length; run(ctx.currentTime + 7, false); const nowB = ctx.currentTime; A._test.tick(); tag();
  const burst = sources.slice(n0).filter(s => s.startAt !== null);
  check(burst.every(s => s.startAt >= nowB - 1e-9), 'after the background: nothing scheduled in the past', burst.length + ' new sources');
  check(burst.length <= 2, 'after the background: no burst of late notes');
  // stop releases everything; ended voices are disconnected
  run(ctx.currentTime + 1);
  A.stop();
  const live = A._test.voices();
  check(live.every(v => v.end <= ctx.currentTime + 0.2), 'stop: every voice ends within 0.2 s', live.length + ' voices fading');
  run(ctx.currentTime + 1, false);
  check(A._test.voices().length === 0, 'stop: no voice left after the fade');
  check(sources.every(s => s.outs === 0), 'every source disconnected', sources.filter(s => s.outs).length + ' still connected');
  // stop then play again from a position
  const n1 = sources.length; A.play(2); run(ctx.currentTime + 0.3); tag();
  const s1 = sources.slice(n1).filter(sounding);
  check(s1.length === 1 && s1[0].kind === 'kick' && Math.abs(A.posQ() - (2 + (0.3 - 0.06) * 2)) < 0.03, 'stop then play(2) starts at Q 2', 'posQ ' + A.posQ().toFixed(3));
  // a long session does not grow
  run(ctx.currentTime + 120);
  const v1 = A._test.voices().length, tr1 = A._test.tracks();
  run(ctx.currentTime + 120);
  check(A._test.voices().length <= v1 + 2 && A._test.voices().length < 12, 'long session: voices stay bounded', `${v1} → ${A._test.voices().length}`);
  check(A._test.tracks() === tr1, 'long session: tracks stay bounded', String(tr1));
  // removing a track lets its held notes go
  A.setSong({ lengthQ: 4, bpm: 60, events: [] });
  const hold = A._test.voices();
  check(hold.every(v => v.end <= ctx.currentTime + 0.12), 'a removed track releases its notes');
  run(ctx.currentTime + 0.5);
  check(A._test.voices().length === 0 && A._test.tracks() === 0, 'and its nodes are dropped');
  A.stop(); run(ctx.currentTime + 1);
  // setSong 3 ms before the loop end: the downbeat after it plays once
  await A.ensure(['hat', 'ohat']);
  A.setSong(song); const n2 = sources.length, P0 = ctx.currentTime + 0.06; A.play(0);
  ctx.currentTime = P0 + 3.997 - 0.025; run(P0 + 3.997);
  A.setSong(song); run(P0 + 5.5); tag();
  const k4 = sources.slice(n2).filter(s => s.kind === 'kick' && sounding(s)).map(s => +(s.startAt - P0).toFixed(4));
  check(k4.filter(t => Math.abs(t - 4) < 1e-3).length === 1 && k4.filter(t => Math.abs(t - 5) < 1e-3).length === 1, 'setSong at the loop end: the next downbeat once', k4.join(' '));
  A.stop(); run(ctx.currentTime + 1);
  // the closed hat chokes the open one
  const n3 = sources.length, P1 = ctx.currentTime + 0.06;
  A.setSong({ lengthQ: 4, bpm: 60, events: [{ t: 0, d: 0, tr: 'h', inst: 'ohat', m: null, v: 1 }, { t: 0.25, d: 0, tr: 'h', inst: 'hat', m: null, v: 1 }] });
  A.play(0); run(P1 + 0.5);
  const oh = sources.slice(n3).find(s => s.buffer && Math.abs(s.buffer.duration - 0.9) < 0.01);
  check(oh && Math.abs(oh.stopAt - (P1 + 0.25 + 0.05)) < 1e-6, 'closed hat cuts the open hat', oh ? (oh.stopAt - P1).toFixed(3) + ' s' : 'no open hat');
  A.stop();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch(err => { console.log('FAIL  crashed: ' + (err && err.stack || err)); process.exit(1); });
