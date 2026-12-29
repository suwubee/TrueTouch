const test = require('node:test');
const assert = require('node:assert/strict');
const TT = require('../assets/engine/truetouch.js');
globalThis.TrueTouch = TT;
require('../assets/engine/orchestra.js');
require('../assets/engine/synth.js');
const O = TT.Orchestra;
const studio = require('../studio/core.js');
const video = require('../studio/video.js');

test('tempo integration is monotone and invertible to a 96th of a beat', () => {
  const { tAt, beatAt } = TT.timeMap({ bpm: 88, tempo: TT.tempoCurve({ ritFrom: 28 }) }, 32);
  for (let i = 1; i <= 320; i++) {
    assert(tAt(i / 10) > tAt((i - 1) / 10));
    assert(Math.abs(beatAt(tAt(i / 10)) - i / 10) < 0.0105);
  }
});

test('same plan yields the same piano events, including simultaneous note merging', () => {
  const note = { inst: 'pf', m: 60, xb: 1, lb: 1, v: 0.7, voice:'mel' };
  const render = () => TT.perform([{ ...note }, { ...note, voice: 'inner' }], { seed: 123, bpm: 100, bars: 1 });
  const perf = render();
  assert.equal(perf.events.length, 1);
  assert.equal(perf.events[0].voice, 'mel');
  assert.deepEqual(perf.events, render().events);
  assert(perf.finalEnd > perf.events[0].t);
});

test('orchestra exposes synthetic banks and runs without measured register data', () => {
  assert.deepEqual(O.REG, {});
  assert.deepEqual(O.LW_MEAS, {});
  assert.equal(typeof O.synthBank, 'function');
  const score = [{ inst:'v1', m:72, xb:0, lb:1, line:1, v:0.6, voice:'mel' }];
  for (const ensemble of ['standard', 'wide']) {
    const perf = O.perform(score, { seed:7, bpm:120, beatsPerBar:4, bars:1, ensemble });
    assert(perf.events.length);
    assert(perf.events.every(e => Number.isFinite(e.t) && e.dur > 0));
  }
});

test('Studio frames follow compiled time including swing, solo and muted tracks', () => {
  for (const meter of ['3/4', '4/4', '6/8']) {
    const song = studio.newSong({ meter, seed:42 });
    song.swing = .7;
    song.tracks[0].solo = true;
    const cp = studio.compile(song);
    const perf = video.timeline(song, cp);
    assert(perf.events.length);
    assert.equal(perf.events.length, cp.events.length);
    perf.events.forEach((e, i) => assert.equal(e.t, cp.events[i].t * 60 / song.bpm));
    assert.equal(perf.beatsPerBar, cp.barQ);
    song.tracks[0].vol = 0;
    assert.equal(video.timeline(song, cp).events.length, 0);
  }
});

test('recorder file extension follows the actual container', () => {
  assert.equal(video.extension('video/mp4;codecs=avc1'), 'mp4');
  assert.equal(video.extension('video/webm'), 'webm');
  assert.throws(() => video.extension('audio/wav'));
});
