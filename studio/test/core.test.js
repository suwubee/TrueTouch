// Node tests for studio/core.js. No dependencies.
// Prints one PASS/FAIL line per check and measured numbers as INFO lines; exit code 1 on any failure.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const C = require('../core.js');

let failed = 0, passed = 0;
function check(name, ok, detail) {
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
const info = s => console.log('INFO ' + s);
const pct = x => (x * 100).toFixed(1) + '%';
const f2 = x => x.toFixed(2);
const EPS = 1e-6;
const json = x => JSON.stringify(x);
const SAMPLES = path.join(__dirname, '..', '..', 'assets', 'samples');

// a song with no tracks in a given meter, for building cases
function bare(meter, opts) {
  const s = C.newSong({ meter });
  return Object.assign(s, { tracks: [] }, opts || {});
}
function noOverlapSamePitch(notes) {
  const by = new Map();
  for (const n of notes) { if (!by.has(n[0])) by.set(n[0], []); by.get(n[0]).push(n); }
  for (const list of by.values()) {
    list.sort((a, b) => a[1] - b[1]);
    for (let i = 1; i < list.length; i++) if (list[i][1] < list[i - 1][1] + list[i - 1][2] - EPS) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// 0. Tables
// ---------------------------------------------------------------------------------------------------------------
{
  const programs = fs.readFileSync(path.join(SAMPLES, 'orchestra.table.tsv'), 'utf8');
  const keys = new Set(programs.trim().split('\n').filter(r => !r.startsWith('#')).map(r => r.split('\t')[0]));
  const special = ['piano', 'violin', 'viola', 'cello', 'horn', 'ensemble', 'org'];
  const required = [...Object.values(C.INSTRUMENTS), ...Object.values(C.DRUM_VOICES)];
  const missing = required.filter(x => x.sample && !keys.has(x.sample) && !special.includes(x.sample));
  check('0.1 every voice maps to a known bank or generated sound', missing.length === 0, missing.map(x => x.id).join(', '));
  const want = ['strs', 'strs_va', 'cello', 'cb', 'violin', 'pzz', 'fl', 'pc', 'ob', 'eh', 'cl', 'bn', 'hns', 'tp', 'tb', 'tu', 'brs', 'piano', 'hp', 'ce', 'org', 'cha', 'cho', 'tim', 'gl', 'xy'];
  check('0.2 the v0.1 instrument list is complete', want.every(id => C.INSTRUMENTS[id]), `${Object.keys(C.INSTRUMENTS).length} instruments`);
  const badI = Object.values(C.INSTRUMENTS).filter(I => !(I.range[0] < I.range[1] && I.pan >= -1 && I.pan <= 1 && I.depth >= 0 && I.depth <= 1 && typeof I.sustain === 'boolean' && typeof I.level === 'number' && /[一-鿿]/.test(I.name)));
  check('0.3 instrument fields are sane', badI.length === 0, badI.map(I => I.id).join(', '));
  // ranges from PARTS in orchestra.js
  const orch = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'engine', 'orchestra.js'), 'utf8');
  const parts = {};
  for (const m of orch.matchAll(/^\s+(\w+): \{ name: '[^']*', players: \d+, fam: '\w+', x: (-?[\d.]+), d: ([\d.]+),[^\n]*?range: \[(\d+), (\d+)\]/gm)) parts[m[1]] = { x: +m[2], d: +m[3], range: [+m[4], +m[5]] };
  const map = { strs: 'v1', strs_va: 'vl', cello: 'vc', cb: 'cb', fl: 'fl', pc: 'pc', ob: 'ob', eh: 'eh', cl: 'cl', bn: 'bn', hns: 'hn', tp: 'tp', tb: 'tb', tu: 'tu', piano: 'pf', org: 'org', tim: 'tim' };
  const off = Object.entries(map).filter(([id, k]) => { const P = parts[k], I = C.INSTRUMENTS[id]; return !P || json(P.range) !== json(I.range) || P.x !== I.pan || P.d !== I.depth; });
  check('0.4 ranges, pans and depths match PARTS in orchestra.js', off.length === 0, off.map(e => e[0]).join(', ') || `${Object.keys(map).length} compared`);
  const lows = Object.values(C.DRUM_VOICES).filter(d => d.low).map(d => d.id).sort();
  check('0.5 drum voices: two kits, low on kick and obd', json(lows) === json(['kick', 'obd']) && Object.values(C.DRUM_VOICES).every(d => d.kit === 'orch' ? !!d.sample : !d.sample), lows.join(','));
  check('0.6 at least 7 progressions, 8 templates, 9 orchestral presets', Object.keys(C.PROGRESSIONS).length >= 7 && Object.keys(C.TEMPLATES).length === 8 && Object.keys(C.ORCH).length === 9);
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Grooves
// ---------------------------------------------------------------------------------------------------------------
{
  const gs = Object.values(C.GROOVES);
  const names = ['流行八拍', '摇滚', '四踩舞曲', '十六分律动', '半拍慢摇', '摇摆', '波萨诺瓦', '探戈', '进行曲', '史诗鼓', '交响强拍', '华尔兹', '波莱罗', '管弦圆舞曲', '6/8 摇滚', '塔兰泰拉', '船歌'];
  check('1.0 at least 14 grooves, all the named ones', gs.length >= 14 && names.every(n => gs.some(g => g.name === n)), `${gs.length} grooves`);
  for (const g of gs) {
    const s = bare(g.meter);
    const r = C.dispatch(s, { op: 'addTrack', kind: 'drums', groove: g.id });
    const c = C.compile(r), spb = C.stepsPerBar(g.meter);
    const rowsOk = g.rows.every(x => x.steps.length === spb && C.DRUM_VOICES[x.voice]);
    const low = g.rows.filter(x => C.DRUM_VOICES[x.voice].low);
    const lowSteps = low.length ? low.map(x => x.steps.filter(v => v > 0).length).reduce((a, b) => Math.max(a, b)) : 0;
    const lowOne = low.some(x => x.steps[0] > 0);
    const lowRule = lowOne && (lowSteps >= 2 || (g.lowOnce && g.about.length > 10));
    const vels = new Set(); g.rows.forEach(x => x.steps.forEach(v => v > 0 && vels.add(v)));
    const downs = c.events.filter(e => C.DRUM_VOICES[e.inst].low && Math.abs(e.t % c.barQ) < EPS).length;
    const swingOk = g.id !== 'swing' || g.swing === 0.6 && g.rows.some(x => x.voice === 'ride');
    check(`1.${g.id} ${g.name} (${g.meter}, ${g.kit})`, rowsOk && lowRule && vels.size >= 3 && downs === r.bars && /[一-鿿]/.test(g.about) && swingOk,
      `${spb} steps/row, low on ${lowSteps} step(s)${g.lowOnce ? ' (about says why)' : ''}, ${vels.size} velocity levels, low on ${downs}/${r.bars} downbeats`);
  }
  // named-groove details the spec asks for
  const G = C.GROOVES;
  const has = (g, v) => G[g].rows.some(x => x.voice === v && x.steps.some(s => s > 0));
  check('1.x orch grooves: 进行曲 orch, 史诗鼓 toms and obd, 交响强拍 obd+ocr on one and osn roll, 波莱罗 osn ostinato',
    G.march.kit === 'orch' && has('epic', 'obd') && has('epic', 'tomL') && G.symph.rows.find(r => r.voice === 'ocr').steps[0] > 0 && G.symph.rows.find(r => r.voice === 'obd').steps[0] > 0 &&
    G.symph.rows.find(r => r.voice === 'osn').steps.filter(v => v > 0).length >= 6 && G.bolero.rows.find(r => r.voice === 'osn').steps.filter(v => v > 0).length >= 7);
  // backbeat placement in the kit grooves: snare or clap on beats 2 and 4
  const bb = ['pop8', 'rock', 'fourfloor', 'funk16'].every(id => G[id].rows.some(r => ['snare', 'clap'].includes(r.voice) && r.steps[4] >= 0.8 && r.steps[12] >= 0.8));
  check('1.y backbeat on 2 and 4 in pop, rock, four-on-the-floor and funk; half-time snare on 3', bb && G.halftime.rows.find(r => r.voice === 'snare').steps[8] >= 0.8);
  // fills: last bar of every 4, crash on the next downbeat, the low drum kept
  const s = C.dispatch(C.dispatch(bare('4/4'), { op: 'addTrack', kind: 'drums', groove: 'pop8', fill: 4 }), { op: 'setMeta', bars: 8 });
  const ev = C.compile(s).events;
  const fillBar = ev.filter(e => e.t >= 12 && e.t < 16).map(e => e.inst);
  check('1.z fill 4: toms in bar 4, crash on bar 5, kick still on every downbeat',
    fillBar.includes('tomH') && fillBar.includes('tomL') && ev.some(e => e.inst === 'crash' && e.t === 16) && [0, 4, 8, 12, 16, 20, 24, 28].every(t => ev.some(e => e.inst === 'kick' && e.t === t)) && !ev.some(e => e.inst === 'crash' && e.t >= 32));
}

// ---------------------------------------------------------------------------------------------------------------
// 2. Roles: every role and variant, in every meter it lists, over every progression, on every instrument
// ---------------------------------------------------------------------------------------------------------------
{
  let cases = 0, bad = [];
  const insts = Object.keys(C.INSTRUMENTS);
  const stats = { padMove: [], walkRoot: 0, walkBars: 0, walkBigIv: 0, walkIv: 0, oomBassLow: 0, oomBars: 0, quarterRoot: 0, quarterN: 0 };
  for (const role of Object.values(C.ROLES)) for (const v of role.variants) for (const meter of v.meters) {
    for (const prog of Object.values(C.PROGRESSIONS)) {
      const mode = prog.mode, key = mode === 'major' ? 'F' : 'D';
      let base = C.newSong({ meter, mode, key });
      base = C.dispatch(base, { op: 'applyProgression', id: prog.id });
      const mel = base.tracks.find(t => t.kind === 'melody');
      base.tracks = [mel];
      const L = C.lengthQ(base), barQ = C.barQ(meter);
      for (const inst of insts) for (const octave of [-2, 0, 2]) {
        cases++;
        const s = C.dispatch(base, { op: 'addTrack', kind: 'part', inst, role: role.id, variant: v.id, octave });
        const tr = s.tracks[1], notes = C.trackNotes(s, tr), I = C.INSTRUMENTS[inst];
        const out = notes.filter(n => n[0] < I.range[0] || n[0] > I.range[1]);
        const why = [];
        if (!notes.length) why.push('no notes');
        if (out.length) why.push(`${out.length} out of range`);
        if (notes.some(n => !(n[2] > 0))) why.push('length <= 0');
        if (notes.some(n => n[1] >= L - EPS)) why.push('starts at or after lengthQ');
        if (!noOverlapSamePitch(notes)) why.push('same-pitch overlap');
        if (why.length) bad.push(`${role.id}/${v.id} ${meter} ${prog.id} ${inst} oct ${octave}: ${why.join(', ')}`);
        if (octave !== 0) continue;
        const chords = s.chords.map(c => C.chordInfo(c, C.keyPc(s.key), s.mode));
        // idiom measurements on the default octave
        if (role.id === 'pad' && v.id === 'pulse') {
          for (let b = 1; b < s.bars; b++) {
            const a = notes.filter(n => Math.abs(n[1] - (b - 1) * barQ) < EPS).map(n => n[0]).sort((x, y) => x - y);
            const z = notes.filter(n => Math.abs(n[1] - b * barQ) < EPS).map(n => n[0]).sort((x, y) => x - y);
            if (a.length === 3 && z.length === 3) stats.padMove.push((Math.abs(a[0] - z[0]) + Math.abs(a[1] - z[1]) + Math.abs(a[2] - z[2])) / 3);
          }
        }
        if (role.id === 'bass' && v.id === 'walking') {
          for (let b = 0; b < s.bars; b++) {
            const bn = notes.filter(n => n[1] >= b * barQ - EPS && n[1] < (b + 1) * barQ - EPS);
            stats.walkBars++; if (bn.length && bn[0][0] % 12 === chords[b].root && Math.abs(bn[0][1] - b * barQ) < EPS) stats.walkRoot++;
          }
          for (let i = 1; i < notes.length; i++) { stats.walkIv++; if (Math.abs(notes[i][0] - notes[i - 1][0]) > 7) stats.walkBigIv++; }
        }
        if (role.id === 'chords' && v.id === 'oompah' && I.range[1] - I.range[0] >= 24) {
          for (let b = 0; b < s.bars; b++) {
            const one = notes.filter(n => Math.abs(n[1] - b * barQ) < EPS), rest = notes.filter(n => n[1] > b * barQ + EPS && n[1] < b * barQ + 1.01 + (meter === '6/8' ? 0 : 0));
            stats.oomBars++;
            if (one.length === 1 && one[0][0] % 12 === chords[b].root && rest.length && rest.every(n => n[0] > one[0][0])) stats.oomBassLow++;
          }
        }
        if (role.id === 'bass' && v.id === 'quarter') { stats.quarterN += notes.length; stats.quarterRoot += notes.filter(n => chords[Math.floor(n[1] / barQ + EPS)].root === n[0] % 12).length; }
      }
    }
  }
  check('2.1 every role, variant, meter, progression, instrument and octave: in range, length > 0, inside the song, no same-pitch overlap',
    bad.length === 0, `${cases} cases${bad.length ? '; first: ' + bad.slice(0, 3).join(' | ') : ''}`);
  const padMean = stats.padMove.reduce((a, b) => a + b, 0) / stats.padMove.length;
  check('2.2 pad: three voices move little between chords (mean per voice <= 2.5 semitones)', padMean <= 2.5, `mean movement ${f2(padMean)} semitones per voice over ${stats.padMove.length} changes`);
  check('2.3 walking bass: root on beat one of every bar, almost no leaps over a fifth', stats.walkRoot === stats.walkBars && stats.walkBigIv / stats.walkIv < 0.05,
    `${stats.walkRoot}/${stats.walkBars} bars start on the root, ${pct(stats.walkBigIv / stats.walkIv)} of moves over a fifth`);
  check('2.4 oom-pah-pah (instruments with two octaves or more): a single low root on one, the chord above it', stats.oomBassLow === stats.oomBars, `${stats.oomBassLow}/${stats.oomBars} bars`);
  check('2.5 quarter-note bass plays the chord root', stats.quarterRoot === stats.quarterN, `${stats.quarterRoot}/${stats.quarterN}`);
  // timpani roll into every fourth bar's end
  const s = C.dispatch(Object.assign(bare('4/4'), {}), { op: 'addTrack', kind: 'part', inst: 'tim', role: 'timp', variant: 'down' });
  const tn = C.trackNotes(s, s.tracks[0]);
  check('2.6 timpani: root on every downbeat and a 16th roll at the end of bars 4 and 8', [0, 4, 8, 12, 16, 20, 24, 28].every(t => tn.some(n => n[1] === t)) &&
    tn.filter(n => n[1] >= 15 && n[1] < 16).length === 4 && tn.filter(n => n[1] >= 31 && n[1] < 32).length === 4 && tn.filter(n => n[1] >= 7 && n[1] < 8).length === 0);
  // double follows its melody at the octave
  const d = C.dispatch(C.newSong(), { op: 'addTrack', kind: 'part', inst: 'fl', role: 'double', variant: 'same', octave: 1 });
  const melN = d.tracks[0].notes, dn = C.trackNotes(d, d.tracks[d.tracks.length - 1]);
  check('2.7 double: same rhythm as the melody, an octave or more above', dn.length === melN.length && dn.every((n, i) => n[1] === melN[i][1] && (n[0] - melN[i][0]) % 12 === 0 && n[0] > melN[i][0]));
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Templates and orchestral presets
// ---------------------------------------------------------------------------------------------------------------
{
  for (const meter of ['4/4', '3/4', '6/8']) {
    const base = C.newSong({ meter });
    for (const tp of Object.values(C.TEMPLATES)) {
      const s = C.dispatch(base, { op: 'applyTemplate', id: tp.id });
      const p = C.validate(s), c = C.compile(s);
      const known = c.events.every(e => (e.m === null ? C.DRUM_VOICES[e.inst] : C.INSTRUMENTS[e.inst]));
      const drums = s.tracks.filter(t => t.kind === 'drums');
      const lowDrum = drums.some(t => t.rows.some(r => C.DRUM_VOICES[r.voice].low && r.steps[0] > 0));
      const kitVoices = c.events.some(e => e.m === null && C.DRUM_VOICES[e.inst].kit === 'kit');
      const melodyKept = json(s.tracks.find(t => t.kind === 'melody').notes) === json(base.tracks[0].notes) || s.meter !== base.meter;
      const grooveMeter = drums.every(t => !t.groove || C.GROOVES[t.groove].meter === s.meter);
      const lowOk = tp.id === 'film' ? !kitVoices && c.events.filter(e => e.inst === 'obd').every(e => e.t % (4 * c.barQ) < EPS) : lowDrum && c.events.some(e => C.DRUM_VOICES[e.inst] && C.DRUM_VOICES[e.inst].low);
      check(`3.${meter} ${tp.name}`, p.length === 0 && known && c.events.length > 0 && melodyKept && grooveMeter && lowOk,
        `${s.meter}, ${s.tracks.length} tracks, ${c.events.length} events${p.length ? ', ' + p[0] : ''}`);
    }
    for (const o of Object.values(C.ORCH)) {
      const s = C.dispatch(base, { op: 'applyOrch', id: o.id });
      const p = C.validate(s), c = C.compile(s);
      const kept = base.tracks.every(t => s.tracks.some(x => x.id === t.id));
      const known = c.events.every(e => (e.m === null ? C.DRUM_VOICES[e.inst] : C.INSTRUMENTS[e.inst]));
      check(`3.${meter} 交响功能 ${o.name}`, p.length === 0 && known && kept && s.tracks.length > base.tracks.length, `${s.tracks.length - base.tracks.length} tracks added`);
    }
  }
  const s = C.dispatch(C.newSong({ bars: 16 }), { op: 'applyOrch', id: 'crescEntry' });
  const added = s.tracks.slice(-4).map(t => t.active.indexOf(true));
  check('3.c 渐强进入: staggered entries and rising intensity', json(added) === json([0, 4, 8, 12]) && s.intensity.every((v, i) => i === 0 || v >= s.intensity[i - 1]), `entries at bars ${added.join(', ')}`);
}

// ---------------------------------------------------------------------------------------------------------------
// 4. harmonize generated melodies across keys and meters
// ---------------------------------------------------------------------------------------------------------------
{
  for (let i = 0; i < 12; i++) {
    const song = C.newSong({ seed: i, key: C.KEYS[i], mode: C.MODES[i % 2], meter: Object.keys(C.METERS)[i % 3], bars: 16 });
    const tune = { ...song, id: i, name: song.meter, notes: song.tracks[0].notes, nBars: song.bars };
    const ch = C.harmonize(tune.notes, tune.key, tune.mode, tune.meter, tune.nBars);
    const tonicName = tune.mode === 'major' ? 'I' : 'i';
    const barQ = C.barQ(tune.meter);
    let on = 0, all = 0;
    for (const n of tune.notes) {
      for (let b = Math.floor(n[1] / barQ); b * barQ < n[1] + n[2] - EPS && b < tune.nBars; b++) {
        const a = Math.max(n[1], b * barQ), z = Math.min(n[1] + n[2], (b + 1) * barQ);
        all += z - a;
        if (C.chordTones(ch[b], tune.key, tune.mode).includes(n[0] % 12)) on += z - a;
      }
    }
    const again = json(C.harmonize(tune.notes, tune.key, tune.mode, tune.meter, tune.nBars)) === json(ch);
    const ok = ch.length === tune.nBars && ch[0] === tonicName && ch[ch.length - 1] === tonicName && again;
    check(`4.${tune.id} ${tune.name} (${tune.key} ${tune.mode})`, ok, `chord tones ${pct(on / all)} of melody time; ${ch.join(' ')}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 5. generateMelody: 20 seeds in each meter, measured against the targets below
// ---------------------------------------------------------------------------------------------------------------
{
  const KEYS = [['C', 'major', 'pop'], ['A', 'minor', 'epic'], ['F', 'major', 'fifties'], ['E', 'minor', 'minorpop']];
  const targets = [
    ['pent', 0.85, 0.95, 'pentatonic share (about 90 %)'],
    ['e8', 0.43, 0.47, 'eighths'], ['s16', 0.12, 0.23, 'sixteenths'], ['q4', 0.11, 0.19, 'quarters'],
    ['nps', 2.0, 2.7, 'notes a second'], ['rest', 0.15, 0.25, 'rest share of time (about 20 %)'],
    ['steps', 0.7, 1, 'moves of 3 semitones or less (mostly steps)'], ['leapBack', 0.57, 1, 'leaps answered by a step back (pop 57-59 %)'],
  ];
  const runs = [['4/4', 104], ['3/4', 96], ['6/8', 90]];
  for (const [meter, bpm] of runs) for (const bars of [8, 16]) {
    const barQ = C.barQ(meter), L = bars * barQ;
    const acc = {}, lo = {}, hi = {};
    let fails = [];
    for (let seed = 1; seed <= 20; seed++) {
      const [key, mode, prog] = KEYS[seed % 4];
      const chords = Array.from({ length: bars }, (_, i) => C.PROGRESSIONS[prog].chords[i % C.PROGRESSIONS[prog].chords.length]);
      const o = { key, mode, meter, bars, chords, seed, bpm };
      const n = C.generateMelody(o);
      const why = [];
      if (json(C.generateMelody(o)) !== json(n)) why.push('not deterministic');
      // bars add up: sorted, no overlaps, nothing crosses a bar line or the end
      for (let i = 0; i < n.length; i++) {
        if (i && n[i][1] < n[i - 1][1] + n[i - 1][2] - EPS) why.push('overlap at ' + n[i][1]);
        const b = Math.floor(n[i][1] / barQ + EPS);
        if (n[i][1] + n[i][2] > (b + 1) * barQ + EPS || n[i][1] + n[i][2] > L + EPS) why.push('crosses a bar at ' + n[i][1]);
      }
      const m = C.measureMelody(n, o);
      if (!m.endsTonic) why.push('does not end on the tonic');
      if (!m.peakUnique || m.peakPos < 0.5 || m.peakPos >= 0.75) why.push(`peak ${m.peakUnique ? 'at ' + f2(m.peakPos) : 'not unique'}`);
      if (m.firstBack < 0.5) why.push(`first four bars come back only ${pct(m.firstBack)}`);
      // one rhythm cell in most bars: a bar uses it when its onsets are the cell's, or the cell's less its last note
      const pats = Array.from({ length: bars }, (_, b) => n.filter(x => x[1] >= b * barQ - EPS && x[1] < (b + 1) * barQ - EPS).map(x => f2(x[1] - b * barQ) + ':' + x[2]).join(' '));
      const count = {}; pats.forEach(p => { count[p] = (count[p] || 0) + 1; });
      const cell = Object.keys(count).sort((a, b) => count[b] - count[a])[0].split(' ');
      const uses = pats.filter(p => { const q = p.split(' '); return p === cell.join(' ') || q.length === cell.length - 1 && q.every((x, i) => x === cell[i]); }).length;
      if (uses / bars < 0.6) why.push(`cell in only ${uses}/${bars} bars`);
      if (why.length) fails.push(`seed ${seed}: ${why.slice(0, 2).join(', ')}`);
      const f = { pent: m.pent, e8: m.values.e8, s16: m.values.s16, q4: m.values.q4, nps: m.notesPerSec, rest: m.rest, steps: m.steps, leapBack: m.leapBack };
      for (const k in f) { acc[k] = (acc[k] || 0) + f[k] / 20; lo[k] = Math.min(lo[k] === undefined ? 9 : lo[k], f[k]); hi[k] = Math.max(hi[k] || 0, f[k]); }
    }
    check(`5.${meter} ${bars} bars ♩=${bpm}: 20 seeds deterministic, bars add up, tonic ending, single peak in the third quarter, first 4 bars return, one cell in most bars`, fails.length === 0, fails.slice(0, 3).join(' | '));
    for (const [k, a, b, label] of targets) {
      const v = acc[k], fmt = k === 'nps' ? f2 : pct;
      check(`5.${meter} ${bars} bars ${label}: mean ${fmt(v)} (target ${fmt(a)}-${fmt(b)})`, v >= a - EPS && v <= b + EPS, `per tune ${fmt(lo[k])}-${fmt(hi[k])}`);
    }
  }
  // structure at the other bar counts (one section, and eight)
  for (const bars of [4, 32]) for (const [meter, bpm] of runs) {
    const fails = [];
    for (let seed = 1; seed <= 20; seed++) {
      const [key, mode] = KEYS[seed % 4], o = { key, mode, meter, bars, seed, bpm };
      const n = C.generateMelody(o), m = C.measureMelody(n, o);
      if (json(C.generateMelody(o)) !== json(n) || !m.endsTonic || !m.peakUnique || m.peakPos < 0.5 || m.peakPos >= 0.75 || (bars >= 8 && m.firstBack < 0.5) || n.some(x => x[1] >= bars * C.barQ(meter))) fails.push(seed);
    }
    check(`5.${meter} ${bars} bars: deterministic, tonic ending, single peak in the third quarter${bars >= 8 ? ', first 4 bars return' : ''}`, fails.length === 0, fails.length ? 'seeds ' + fails.join(',') : '');
  }
  // informational: the waltz template's tempo, where the density target and the eighth-note target pull apart
  {
    const acc = {};
    for (let seed = 1; seed <= 20; seed++) {
      const m = C.measureMelody(C.generateMelody({ key: 'C', mode: 'major', meter: '3/4', bars: 16, seed, bpm: 162 }), { key: 'C', mode: 'major', meter: '3/4', bars: 16, bpm: 162 });
      const f = { pent: m.pent, e8: m.values.e8, s16: m.values.s16, q4: m.values.q4, nps: m.notesPerSec, rest: m.rest };
      for (const k in f) acc[k] = (acc[k] || 0) + f[k] / 20;
    }
    info(`3/4 at ♩=162 (圆舞曲 tempo), not a pass/fail target: pentatonic ${pct(acc.pent)}, eighths ${pct(acc.e8)}, sixteenths ${pct(acc.s16)}, quarters ${pct(acc.q4)}, ${f2(acc.nps)} notes/s, rests ${pct(acc.rest)}. The generator keeps notes a second in range, so quarters dominate here.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 6. Every op on a default song: valid result, input unchanged; bad ops throw
// ---------------------------------------------------------------------------------------------------------------
{
  const s0 = C.newSong();
  const before = json(s0);
  const mel = s0.tracks.find(t => t.kind === 'melody').id, drum = s0.tracks.find(t => t.kind === 'drums').id, part = s0.tracks.find(t => t.kind === 'part').id;
  const ops = [
    { op: 'setMeta', title: '测试', bpm: 90, swing: 0.3 }, { op: 'setMeta', key: 'Eb' }, { op: 'setMeta', mode: 'minor' }, { op: 'setMeta', meter: '3/4' },
    { op: 'setMeta', meter: '6/8' }, { op: 'setMeta', bars: 16 }, { op: 'setMeta', bars: 4 },
    { op: 'setChord', bar: 2, chord: 'ii' }, { op: 'setChords', chords: ['I', 'IV', 'V', 'I', 'vi', 'ii', 'V', 'I'] }, { op: 'applyProgression', id: 'canon' },
    { op: 'applyProgression', id: 'andalusian' }, { op: 'setIntensity', bar: 0, value: 0.2 },
    ...['flat', 'rise', 'arch', 'steps'].map(shape => ({ op: 'applyIntensity', shape })), { op: 'applyIntensity', shape: 'rise', lo: 0.1, hi: 1 },
    { op: 'addTrack', kind: 'drums', groove: 'funk16', fill: 8 }, { op: 'addTrack', kind: 'part', inst: 'hp', role: 'arp', variant: 'alberti', octave: 1 },
    { op: 'addTrack', kind: 'melody', inst: 'fl', notes: [[72, 0, 1], [74, 1, 1, 0.9]] }, { op: 'addTrack', kind: 'part', inst: 'ob', role: 'double', of: mel },
    { op: 'removeTrack', id: mel }, { op: 'removeTrack', id: drum },
    { op: 'updateTrack', id: part, vol: 0.5, pan: -0.3, mute: true }, { op: 'updateTrack', id: part, solo: true }, { op: 'updateTrack', id: part, inst: 'tu', role: 'bass', variant: 'walking', octave: -1 },
    { op: 'updateTrack', id: part, role: 'double' }, { op: 'updateTrack', id: drum, fill: 0, name: '鼓' }, { op: 'updateTrack', id: mel, active: new Array(8).fill(false) },
    { op: 'moveTrack', id: mel, to: 3 }, { op: 'toggleActive', id: part, bar: 1 }, { op: 'toggleActive', id: part, bar: 1, value: true },
    { op: 'setGroove', id: drum, groove: 'swing' }, { op: 'setGroove', id: drum, groove: 'rock', tempo: true }, { op: 'setStep', id: drum, row: 0, step: 3, v: 0.5 },
    { op: 'addDrumRow', id: drum, voice: 'tamb' }, { op: 'removeDrumRow', id: drum, row: 2 }, { op: 'setFill', id: drum, fill: 8 },
    { op: 'setNotes', id: mel, notes: [[60, 0, 1], [62, 1, 0.5, 0.7]] }, { op: 'addNote', id: mel, note: [67, 4, 2] }, { op: 'removeNote', id: mel, index: 0 },
    { op: 'removeNote', id: mel, t: s0.tracks[0].notes[1][1], m: s0.tracks[0].notes[1][0] },
    { op: 'generateMelody', seed: 7 }, { op: 'generateMelody' }, { op: 'generateMelody', seed: 'abc', id: mel },
    { op: 'harmonize' }, ...Object.keys(C.TEMPLATES).map(id => ({ op: 'applyTemplate', id })), { op: 'applyTemplate', id: 'jazz', keepTempo: true },
    ...Object.keys(C.ORCH).map(id => ({ op: 'applyOrch', id })), { op: 'transpose', semitones: 5 }, { op: 'transpose', semitones: -12 },
  ];
  const opNames = new Set(ops.map(o => o.op));
  const missing = Object.keys(C.OPS_DOC).filter(k => !opNames.has(k));
  check('6.0 the list covers every op in OPS_DOC and the spec', missing.length === 0 && ['setMeta', 'setChord', 'setChords', 'applyProgression', 'setIntensity', 'applyIntensity', 'addTrack', 'removeTrack', 'updateTrack', 'moveTrack', 'toggleActive', 'setGroove', 'setStep', 'addDrumRow', 'removeDrumRow', 'setFill', 'setNotes', 'addNote', 'removeNote', 'generateMelody', 'harmonize', 'applyTemplate', 'applyOrch', 'transpose'].every(k => C.OPS_DOC[k]), missing.join(', '));
  const bad = [];
  for (const op of ops) {
    try {
      const r = C.dispatch(s0, op);
      const p = C.validate(r);
      if (p.length) bad.push(`${op.op}: ${p[0]}`);
      C.compile(r);
      if (json(s0) !== before) { bad.push(`${op.op} mutated its input`); break; }
    } catch (e) { bad.push(`${op.op} threw: ${e.message}`); }
  }
  check(`6.1 ${ops.length} ops on the default song: valid songs that compile, input unchanged`, bad.length === 0 && json(s0) === before, bad.slice(0, 3).join(' | '));
  const wrong = [
    { op: 'nope' }, { op: 'setMeta' }, { op: 'setMeta', bpm: 1000 }, { op: 'setMeta', meter: '5/4' }, { op: 'setMeta', bars: 7 }, { op: 'setMeta', colour: 'red' },
    { op: 'setChord', bar: 99, chord: 'I' }, { op: 'setChord', bar: 0, chord: 'VII' }, { op: 'setChords', chords: ['I'] }, { op: 'applyProgression', id: 'x' },
    { op: 'addTrack', kind: 'part', inst: 'kazoo', role: 'bass' }, { op: 'addTrack', kind: 'part', inst: 'cb', role: 'bass', variant: 'waltz' }, { op: 'addTrack', kind: 'drums', groove: 'waltz' },
    { op: 'removeTrack', id: 'zz' }, { op: 'updateTrack', id: part, octave: 3 }, { op: 'updateTrack', id: drum, role: 'pad' }, { op: 'moveTrack', id: part, to: 99 },
    { op: 'setGroove', id: part, groove: 'rock' }, { op: 'setStep', id: drum, row: 0, step: 16, v: 1 }, { op: 'addDrumRow', id: drum, voice: 'kick' }, { op: 'setFill', id: drum, fill: 3 },
    { op: 'setNotes', id: mel, notes: [[60, -1, 1]] }, { op: 'addNote', id: mel, note: [60, 100, 1] }, { op: 'removeNote', id: mel, index: 999 },
    { op: 'applyTemplate', id: 'metal' }, { op: 'applyOrch', id: 'kazoo' }, { op: 'transpose', semitones: 1.5 }, { op: 'setIntensity', bar: 0, value: 2 },
  ];
  const noThrow = [];
  for (const op of wrong) { try { C.dispatch(s0, op); noThrow.push(json(op)); } catch (e) { /* expected */ } }
  check(`6.2 ${wrong.length} bad ops throw`, noThrow.length === 0 && json(s0) === before, noThrow.slice(0, 3).join(' | '));
  const noMel = C.dispatch(s0, { op: 'removeTrack', id: mel });
  let threw = false; try { C.dispatch(noMel, { op: 'applyOrch', id: 'wwDouble' }); } catch (e) { threw = true; }
  check('6.3 木管叠旋律 without a melody throws; removing the melody unlinks doubles', threw && noMel.tracks.every(t => t.role !== 'double' || t.of === null));
  // meter change re-applies the groove; bars change tiles chords and cuts the melody
  const m3 = C.dispatch(C.dispatch(s0, { op: 'setGroove', id: drum, groove: 'rock' }), { op: 'setMeta', meter: '3/4' });
  const m4 = C.dispatch(m3, { op: 'setMeta', meter: '4/4' });
  const g3 = m3.tracks.find(t => t.id === drum).groove, g4 = m4.tracks.find(t => t.id === drum).groove;
  check('6.4 meter change: 4/4 rock becomes the first 3/4 groove, and back in 4/4 the first 4/4 groove', g3 === C.groovesFor('3/4')[0].id && g4 === C.groovesFor('4/4')[0].id, `rock → ${g3} → ${g4}`);
  const b16 = C.dispatch(s0, { op: 'setMeta', bars: 16 }), b4 = C.dispatch(s0, { op: 'setMeta', bars: 4 });
  check('6.5 bars: 8 → 16 tiles chords, intensity and active; 8 → 4 cuts the melody', json(b16.chords) === json(s0.chords.concat(s0.chords)) && b16.tracks.every(t => t.active.length === 16) &&
    b4.tracks[0].notes.every(n => n[1] < 16) && b4.tracks[0].notes.length < s0.tracks[0].notes.length);
  const lt = C.dispatch(s0, { op: 'setNotes', id: mel, notes: s0.tracks[0].notes });
  check('6.6 edited melodies are marked manual', lt.tracks[0].source === 'manual');
  let refused = false;
  try { C.dispatch(lt, { op: 'applyTemplate', id: 'waltz' }); } catch (e) { refused = /3\/4/.test(e.message); }
  const regen = C.dispatch(s0, { op: 'applyTemplate', id: 'waltz' });
  check('6.6b a template that needs another meter: refused for a manual melody, a generated melody is written again in 3/4', refused && regen.meter === '3/4' &&
    regen.tracks[0].source === s0.tracks[0].source && regen.tracks[0].notes.every(n => n[1] < 24) && C.measureMelody(regen.tracks[0].notes, Object.assign({}, regen, { meter: '3/4' })).endsTonic);
  const k = C.dispatch(s0, { op: 'setMeta', key: 'D' });
  check('6.7 key change moves the melody by the nearest interval', k.tracks[0].notes.every((n, i) => n[0] === s0.tracks[0].notes[i][0] + 2));
  check('6.8 describe and OPS_DOC are text a model can read', typeof C.describe(s0) === 'string' && C.describe(s0).includes(drum) && Object.values(C.OPS_DOC).every(d => typeof d.doc === 'string' && d.fields));
}

// ---------------------------------------------------------------------------------------------------------------
// 7. Swing, the event contract, mute, solo and active
// ---------------------------------------------------------------------------------------------------------------
{
  let s = bare('4/4');
  s = C.dispatch(s, { op: 'addTrack', kind: 'melody', inst: 'fl', notes: [[72, 0, 0.5], [74, 0.5, 0.5], [76, 1, 1]] });
  s = C.dispatch(s, { op: 'addTrack', kind: 'drums', groove: 'pop8' });
  s = C.dispatch(s, { op: 'setMeta', swing: 0.6 });
  const c = C.compile(s);
  const off = c.events.find(e => e.m === 74), on = c.events.find(e => e.m === 72);
  const hatOff = c.events.filter(e => e.inst === 'hat' && e.t < 1).map(e => e.t);
  const sorted = c.events.every((e, i) => i === 0 || e.t >= c.events[i - 1].t);
  check('7.1 swing 0.6: the off-beat eighth starts 0.1 Q late, the note before it fills the gap, events stay sorted',
    Math.abs(off.t - 0.6) < EPS && Math.abs(off.d - 0.4) < EPS && Math.abs(on.d - 0.6) < EPS && json(hatOff) === json([0, 0.6]) && sorted, `off-beat at ${off.t}, hats at ${hatOff.join(', ')}`);
  const s68 = C.dispatch(C.dispatch(s, { op: 'setMeta', meter: '6/8' }), { op: 'setMeta', swing: 0.6 });
  check('7.2 swing is ignored in 6/8', C.compile(s68).events.every(e => Math.abs(e.t * 4 - Math.round(e.t * 4)) < EPS));
  const d = C.newSong(), cd = C.compile(d);
  const keysOk = cd.events.every(e => json(Object.keys(e)) === json(['t', 'd', 'tr', 'inst', 'm', 'v']));
  const drumsOk = cd.events.filter(e => C.DRUM_VOICES[e.inst]).every(e => e.m === null && e.d === 0);
  const notesOk = cd.events.filter(e => !C.DRUM_VOICES[e.inst]).every(e => Number.isInteger(e.m) && e.d > 0 && C.INSTRUMENTS[e.inst]);
  check('7.3 compile: { events, lengthQ, barQ, stepsPerBar }, events { t, d, tr, inst, m, v } sorted, drums m null d 0, nothing at or after lengthQ, v 0..1',
    json(Object.keys(cd)) === json(['events', 'lengthQ', 'barQ', 'stepsPerBar']) && keysOk && drumsOk && notesOk && cd.events.every(e => e.t >= 0 && e.t < cd.lengthQ && e.v >= 0 && e.v <= 1) &&
    cd.events.every((e, i) => i === 0 || e.t >= cd.events[i - 1].t) && cd.lengthQ === 32 && cd.stepsPerBar === 16, `${cd.events.length} events`);
  const drum = d.tracks.find(t => t.kind === 'drums').id, mel = d.tracks[0].id;
  const muted = C.compile(C.dispatch(d, { op: 'updateTrack', id: drum, mute: true })).events;
  const solo = C.compile(C.dispatch(d, { op: 'updateTrack', id: mel, solo: true })).events;
  const offBar = C.compile(C.dispatch(d, { op: 'toggleActive', id: drum, bar: 2 })).events;
  check('7.4 mute removes a track, solo keeps only soloed tracks, a bar switched off is silent', !muted.some(e => e.tr === drum) && solo.every(e => e.tr === mel) && solo.length > 0 &&
    !offBar.some(e => e.tr === drum && e.t >= 8 && e.t < 12) && offBar.some(e => e.tr === drum && e.t >= 12 && e.t < 16));
  // intensity scales velocity by 0.55 + 0.6 * intensity
  const lo = C.dispatch(d, { op: 'applyIntensity', shape: 'flat', lo: 0, hi: 0 }), hi = C.dispatch(d, { op: 'applyIntensity', shape: 'flat', lo: 1, hi: 1 });
  const k0 = C.compile(lo).events.find(e => e.inst === 'kick'), k1 = C.compile(hi).events.find(e => e.inst === 'kick');
  check('7.5 intensity: velocity × (0.55 + 0.6 × intensity), capped at 1', Math.abs(k0.v - 0.55) < 0.002 && k1.v === 1, `kick on one: ${k0.v} at 0, ${k1.v} at 1`);
  // pad notes stop at a bar that is switched off, and come back after it
  const p = C.dispatch(bare('4/4'), { op: 'addTrack', kind: 'part', inst: 'strs', role: 'pad', variant: 'hold' });
  const pid = p.tracks[0].id, pOff = C.dispatch(p, { op: 'toggleActive', id: pid, bar: 3 });
  const pe = C.compile(pOff).events;
  check('7.6 held pad notes are cut at a bar that is off and start again after it', pe.every(e => e.t + e.d <= 12 + EPS || e.t >= 16 - EPS) && pe.some(e => e.t === 16));
  check('7.7 the default song: low drum on every downbeat', [0, 4, 8, 12, 16, 20, 24, 28].every(t => cd.events.some(e => e.inst === 'kick' && e.t === t)));
  const ids = C.usedIds(d);
  check('7.8 usedIds lists every sound the song can make, fills included', cd.events.every(e => ids.includes(e.inst)) && ids.includes('crash'), ids.join(','));
}

// ---------------------------------------------------------------------------------------------------------------
// 8. Browser scripts load without CommonJS or external song data
{
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'core.js'), 'utf8'), ctx);
  const b = vm.runInContext('StudioCore.newSong().tracks[0]', ctx);
  check('8.1 a fresh song gets a generated melody', !!ctx.StudioCore && /^gen:/.test(b.source) && b.notes.length > 0);
}

// ---------------------------------------------------------------------------------------------------------------
// 9. Review changes: melody range, repeat on more bars, default pan, default vol by role
// ---------------------------------------------------------------------------------------------------------------
{
  let s = bare('4/4');
  const low = [[48, 0, 1], [50, 1, 1], [55, 2, 1], [57, 3, 1], [60, 4, 1]];
  s = C.dispatch(s, { op: 'addTrack', kind: 'melody', inst: 'fl', notes: low });
  s = C.dispatch(s, { op: 'addTrack', kind: 'part', inst: 'ob', role: 'double', variant: 'same' });
  const mel = s.tracks[0], ev = C.compile(s).events;
  const sounds = ev.filter(e => e.tr === mel.id).map(e => e.m), dbl = ev.filter(e => e.tr === s.tracks[1].id).map(e => e.m);
  check('9.1 a melody below its instrument sounds one octave up as a whole; stored notes unchanged; the double follows it as it sounds',
    json(sounds) === json([60, 62, 67, 69, 72]) && json(mel.notes) === json(low) && json(dbl) === json([60, 62, 67, 69, 72]), `flute plays ${sounds.join(' ')}, oboe ${dbl.join(' ')}`);
  const wide = C.dispatch(s, { op: 'setNotes', id: mel.id, notes: [[40, 0, 1], [70, 1, 1], [100, 2, 1]] });
  const w = C.compile(wide).events.filter(e => e.tr === mel.id).map(e => e.m);
  check('9.2 no single shift fits [40, 70, 100] on the flute: the shift with fewest outside (+24), and only 124 folds', json(w) === json([64, 94, 88]), `two octaves up leaves one note out: ${w.join(' ')}`);
  const d = C.newSong(), g = C.dispatch(d, { op: 'setMeta', bars: 16 });
  const a = d.tracks[0].notes, b = g.tracks[0].notes, L = 32;
  check('9.3 8 → 16 bars: the melody repeats from the start to fill the new bars', b.length === 2 * a.length && b.every((n, i) => json(n) === json(i < a.length ? a[i] : [a[i - a.length][0], a[i - a.length][1] + L].concat(a[i - a.length].slice(2)))));
  const src = g.tracks[0].notes;
  const manual = C.dispatch(g, { op: 'setNotes', id: g.tracks[0].id, notes: src });
  const t16 = C.dispatch(manual, { op: 'setMeta', bars: 32 }), got = t16.tracks[0].notes;
  check('9.4 a manual melody also repeats (16 → 32 bars), and 32 → 16 cuts it back', got.length === 2 * src.length && json(got.slice(src.length).map(n => [n[0], n[1] - 64, ...n.slice(2)])) === json(src) &&
    json(C.dispatch(t16, { op: 'setMeta', bars: 16 }).tracks[0].notes) === json(src));
  const pans = Object.fromEntries(d.tracks.map(t => [t.kind === 'part' ? t.role : t.kind, t.pan]));
  const I = C.INSTRUMENTS;
  check('9.5 default pan: seat × 0.3 for melody, bass role, cb and tu; × 0.7 otherwise; drums 0', pans.melody === +(I.violin.pan * 0.3).toFixed(3) && pans.bass === +(I.cb.pan * 0.3).toFixed(3) &&
    pans.chords === +(I.piano.pan * 0.7).toFixed(3) && pans.drums === 0 && C.dispatch(d, { op: 'addTrack', kind: 'part', inst: 'tu', role: 'chords' }).tracks.slice(-1)[0].pan === +(I.tu.pan * 0.3).toFixed(3) &&
    C.dispatch(d, { op: 'addTrack', kind: 'part', inst: 'strs', role: 'pad' }).tracks.slice(-1)[0].pan === +(I.strs.pan * 0.7).toFixed(3), JSON.stringify(pans));
  // addTrack without vol takes the role's default; a role change moves a default vol along
  const vols = {};
  for (const [role, inst, variant] of [['bass', 'cb', 'eighth'], ['pad', 'strs', 'hold'], ['chords', 'piano', 'block8'], ['chords', 'brs', 'stabs'], ['arp', 'hp', 'up8'], ['ostinato', 'strs', 's16'], ['double', 'fl', 'same'], ['timp', 'tim', 'down']]) {
    const t = C.dispatch(d, { op: 'addTrack', kind: 'part', inst, role, variant }).tracks.slice(-1)[0];
    vols[`${role}/${variant}/${inst}`] = t.vol;
  }
  const melT = C.dispatch(d, { op: 'addTrack', kind: 'melody', inst: 'fl' }).tracks.slice(-1)[0];
  const explicit = C.dispatch(d, { op: 'addTrack', kind: 'part', inst: 'cb', role: 'bass', vol: 0.3 }).tracks.slice(-1)[0];
  const bassId = d.tracks.find(t => t.role === 'bass').id, moved = C.dispatch(d, { op: 'updateTrack', id: bassId, role: 'pad' }).tracks.find(t => t.id === bassId);
  check('9.6 addTrack without vol: melody 1, each role its default; an explicit vol is kept; a role change moves a default vol',
    melT.vol === 1 && explicit.vol === 0.3 && Object.entries(vols).every(([k, v]) => { const [role, variant, inst] = k.split('/'); return v === C.defaultVol({ kind: 'part', role, variant, inst }); }) &&
    vols['pad/hold/strs'] < vols['bass/eighth/cb'] && moved.vol === C.defaultVol(moved), JSON.stringify(vols));
  // the balance rule, predicted with the fitted model (not a measurement): every template track against the melody, while on
  const B = C.ROLE_BALANCE, want = { drums: [1, 5], bass: [-5, 0], chords: [-7, -3], arp: [-7, -3], ostinato: [-7, -3], pad: [-10, -5], double: [-8, -3], timp: [-8, -2] };
  // drum tracks' RMS above one note at vol 0.8, from the measurements (epic and swing grooves changed by about -1 and +1 dB)
  const DRUMS = { pop: 5.2, epic: 7.4, waltz: 5.9, march: 7.9, jazz: 4.9, bossa: 6.0, dance: 7.6 };
  // a timpani on only at phrase starts plays one hit there instead of a hit a bar and rolls: measured D -3.6 in 电影慢板
  const phraseOnly = t => t.active.every((a, i) => a === (i % 4 === 0));
  const lvl = t => (t.kind === 'melody' ? B.DENSITY.melody : (t.role === 'timp' && phraseOnly(t) ? -3.6 : B.DENSITY[t.role][t.variant]) + (B.STRUCK[t.inst] || 0)) + 40 * Math.log10(t.vol / 0.8);
  const off = [];
  for (const tp of Object.keys(C.TEMPLATES)) {
    const song = C.dispatch(C.newSong({ meter: Object.keys(C.TEMPLATES[tp].meters)[0] }), { op: 'applyTemplate', id: tp });
    const m = lvl(song.tracks.find(t => t.kind === 'melody'));
    const parts = [];
    for (const t of song.tracks) {
      if (t.kind === 'melody' || (t.kind === 'drums' && tp === 'film')) continue;
      const rel = (t.kind === 'drums' ? DRUMS[tp] + 40 * Math.log10(t.vol / 0.8) : lvl(t)) - m, [lo, hi] = want[t.kind === 'drums' ? 'drums' : t.role];
      parts.push(`${t.kind === 'drums' ? 'drums' : t.inst + ' ' + t.role} ${rel >= 0 ? '+' : ''}${rel.toFixed(1)}`);
      if (rel < lo - 0.05 || rel > hi + 0.05) off.push(`${tp} ${t.inst || 'drums'} ${rel.toFixed(1)}`);
    }
    info(`balance model, ${C.TEMPLATES[tp].name}: ${parts.join(', ')}`);
  }
  check('9.7 by the fitted model, every template track lands in its role\'s window against the melody', off.length === 0, off.join(', '));
}

// ---------------------------------------------------------------------------------------------------------------
// 10. validate: Chinese messages, safe track ids
// ---------------------------------------------------------------------------------------------------------------
{
  const d = C.newSong();
  const bad = JSON.parse(JSON.stringify(d));
  bad.bpm = 1000; bad.meter = '5/4';
  const p1 = C.validate(bad);
  const t2 = JSON.parse(JSON.stringify(d)); t2.tracks[1].kind = 'part'; t2.tracks[2].inst = 'kazoo<b>';
  const p2 = C.validate(t2);
  const cjk = x => /[一-鿿]/.test(x);
  check('10.1 validate speaks Chinese and names the field', p1.includes('速度 bpm 要在 30 到 300 之间') && p1.some(x => x.includes('拍子')) && p2.some(x => x === '第 3 轨：没有这种乐器 kazoob') &&
    [...p1, ...p2].every(cjk) && ![...p1, ...p2].some(x => /[<>]/.test(x)), [...p1, ...p2].slice(0, 3).join(' | '));
  const withId = id => { const s = JSON.parse(JSON.stringify(d)); s.tracks[1].id = id; return C.validate(s); };
  const dup = JSON.parse(JSON.stringify(d)); dup.tracks[2].id = dup.tracks[1].id;
  const dbl = C.dispatch(d, { op: 'addTrack', kind: 'part', inst: 'fl', role: 'double' });
  const badOf = JSON.parse(JSON.stringify(dbl)); badOf.tracks[badOf.tracks.length - 1].of = '"><img src=x>';
  check('10.2 track ids: ^[A-Za-z0-9_-]{1,24}$ and unique; of on a double too; ids from addTrack pass',
    withId('<b>x</b>').length === 1 && withId('').length === 1 && withId('a'.repeat(25)).length === 1 && withId('drum_1-A').length === 0 &&
    C.validate(dup).some(x => x.includes('重复')) && C.validate(badOf).some(x => x.includes('of')) && C.validate(dbl).length === 0,
    [withId('<b>x</b>')[0], C.validate(dup)[0], C.validate(badOf)[0]].join(' | '));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
