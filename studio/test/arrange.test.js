'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const C = require('../core.js');
const A = require('../arrange.js');

test('the prompt describes the live song, notes, track ids and the complete op vocabulary', () => {
  const song = C.newSong({ title: 'A "quoted" title', bars: 4, meter: '6/8', seed: 18 });
  const prompt = A.context(song);
  assert.ok(prompt.includes(JSON.stringify(C.OPS_DOC)));
  assert.ok(prompt.includes(JSON.stringify(song.tracks[0].notes)));
  assert.ok(prompt.includes(song.tracks[0].id));
  assert.ok(prompt.includes('6/8'));
  for (const table of [C.INSTRUMENTS, C.GROOVES, C.DRUM_VOICES, C.ROLES, C.TEMPLATES, C.PROGRESSIONS, C.ORCH]) {
    for (const id of Object.keys(table)) assert.ok(prompt.includes(JSON.stringify(id)), id);
  }
});

test('preview runs dependent edits in order without touching the input', () => {
  const song = C.newSong();
  const before = JSON.stringify(song);
  const ops = [
    { op: 'setMeta', bpm: 96, bars: 16 },
    { op: 'setChord', bar: 15, chord: 'V' },
    { op: 'applyOrch', id: 'strPad' },
  ];
  const p = A.preview(song, JSON.stringify(ops));
  assert.equal(p.count, ops.length);
  assert.deepEqual(p.song, ops.reduce(C.dispatch, song));
  assert.equal(p.song.bpm, 96);
  assert.equal(p.song.chords[15], 'V');
  assert.equal(p.song.tracks.length, song.tracks.length + 2);
  assert.equal(JSON.stringify(song), before);
});

test('an invalid last op rejects the whole batch and reports its one-based position', () => {
  const song = C.newSong();
  const before = JSON.stringify(song);
  const ops = [{ op: 'removeTrack', id: song.tracks[0].id }, { op: 'harmonize' }];
  assert.throws(() => A.preview(song, JSON.stringify(ops)), /第 2 条/);
  assert.equal(JSON.stringify(song), before);
});

test('only JSON with valid operations and values is accepted', () => {
  const song = C.newSong();
  for (const text of [
    '', '[]', 'null', '["setMeta"]', '{', 'alert(1)', '{"op":"toString"}', '{"op":"constructor"}',
    '{"op":"setMeta","__proto__":{}}', '{"op":"setMeta","bpm":99,"constructor":true}',
    '{"op":"setMeta","meter":"constructor"}', '{"op":"setMeta","bpm":1e300}',
    '{"op":"applyOrch","id":"__proto__"}', '{"op":"applyTemplate","id":["epic"]}',
    '{"op":"addTrack","kind":"melody","inst":"constructor"}',
    '{"op":"addTrack","kind":"melody","inst":["piano"]}', '{"op":"setMeta","bpm":-5}',
    '{"op":"addTrack","kind":"part","inst":"cb","role":"toString"}',
    JSON.stringify({ op: 'addDrumRow', id: song.tracks.find(t => t.kind === 'drums').id, voice: 'constructor' }),
    JSON.stringify(Array(65).fill({ op: 'transpose', semitones: 0 })),
    JSON.stringify(Array(32).fill({ op: 'applyOrch', id: 'tutti' })),
    ' '.repeat(65536) + '{"op":"setMeta","bpm":100}',
  ]) assert.throws(() => A.preview(song, text), undefined, text.slice(0, 60));
});

test('a single object works in a browser script environment', () => {
  const ctx = vm.createContext({});
  for (const file of ['core.js', 'arrange.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ctx);
  }
  const p = ctx.StudioArrange.preview(ctx.StudioCore.newSong(), '{"op":"setMeta","bpm":92}');
  assert.equal(p.count, 1);
  assert.equal(p.song.bpm, 92);
});
