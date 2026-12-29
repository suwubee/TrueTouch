// 编曲台 core: song model, theory, grooves, roles, generators, compile and dispatch. No DOM, no audio.
// Loads as a plain browser script (global StudioCore) and in Node (module.exports).
(function (root) {
  'use strict';

  // ---------------------------------------------------------------------------------------------------------------
  // Units and theory
  // ---------------------------------------------------------------------------------------------------------------
  const EPS = 1e-6;
  const hasKey = (table, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);
  const METERS = {
    '4/4': { id: '4/4', name: '4/4', barQ: 4, steps: 16, beats: 4 },
    '3/4': { id: '3/4', name: '3/4', barQ: 3, steps: 12, beats: 3 },
    '6/8': { id: '6/8', name: '6/8', barQ: 3, steps: 12, beats: 2 },
  };
  const BARS = [4, 8, 16, 32];
  const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const PC_OF = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
  const MODES = ['major', 'minor'];
  const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
  const PENTS = { major: [0, 2, 4, 7, 9], minor: [0, 3, 5, 7, 10] };
  // roman → [root above the tonic, quality]; V in minor has the raised leading tone
  const ROMANS = {
    major: { I: [0, 'maj'], ii: [2, 'min'], iii: [4, 'min'], IV: [5, 'maj'], V: [7, 'maj'], vi: [9, 'min'] },
    minor: { i: [0, 'min'], III: [3, 'maj'], iv: [5, 'min'], v: [7, 'min'], V: [7, 'maj'], VI: [8, 'maj'], VII: [10, 'maj'] },
  };
  const CHORD_NAMES = { major: Object.keys(ROMANS.major), minor: Object.keys(ROMANS.minor) };
  const TONIC = { major: 'I', minor: 'i' };
  // changing the mode maps each chord by scale degree, and melody notes on the 3rd, 6th and 7th degrees
  const MODE_MAP = {
    major: { I: 'i', ii: 'iv', iii: 'III', IV: 'iv', V: 'V', vi: 'VI' },
    minor: { i: 'I', III: 'iii', iv: 'IV', v: 'V', V: 'V', VI: 'vi', VII: 'V' },
  };
  const MODE_NOTE_MAP = { major: { 4: 3, 9: 8, 11: 10 }, minor: { 3: 4, 8: 9, 10: 11 } };

  const mod = (a, n) => ((a % n) + n) % n;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const r6 = x => Math.round(x * 1e6) / 1e6;
  const r3 = x => Math.round(x * 1000) / 1000;
  const clone = x => JSON.parse(JSON.stringify(x));
  const tile = (arr, n) => Array.from({ length: n }, (_, i) => arr[i % arr.length]);
  const isMult = (x, q) => Math.abs(x / q - Math.round(x / q)) < EPS;

  function keyPc(k) { return PC_OF[k] !== undefined ? PC_OF[k] : 0; }
  function keyName(pc) { return KEYS[mod(pc, 12)]; }

  function chordInfo(roman, tonicPc, mode) {
    const e = ROMANS[mode] && ROMANS[mode][roman];
    if (!e) return null;
    const root = mod(tonicPc + e[0], 12);
    const pcs = [root, mod(root + (e[1] === 'maj' ? 4 : 3), 12), mod(root + 7, 12)];
    return { name: roman, root, pcs, quality: e[1] };
  }
  // chord tones of a roman numeral in a key, as pitch classes
  function chordTones(roman, key, mode) { const c = chordInfo(roman, keyPc(key), mode); return c ? c.pcs.slice() : []; }

  // metric weight of a position inside the bar: 3 downbeat, 2 secondary strong beat, 1.5 beat, 1 off-beat eighth, 0.5 sixteenth
  function strength(pos, meter) {
    const at = x => Math.abs(pos - x) < EPS;
    if (at(0)) return 3;
    if (meter === '6/8') { if (at(1.5)) return 2; return isMult(pos, 0.5) ? 1 : 0.5; }
    if (meter === '4/4' && at(2)) return 2;
    if (isMult(pos, 1)) return 1.5;
    if (isMult(pos, 0.5)) return 1;
    return 0.5;
  }
  const DEFAULT_VEL = { 3: 0.8, 2: 0.74, 1.5: 0.7, 1: 0.66, 0.5: 0.62 };

  // deterministic generator: mulberry32 over a 32-bit hash of the seed
  function seedNum(seed) {
    if (typeof seed === 'number' && isFinite(seed)) return seed >>> 0;
    const s = String(seed === undefined ? 1 : seed);
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function makeRng(seed) {
    let a = seedNum(seed) + 0x9e3779b9 >>> 0;
    return function () {
      a = a + 0x6d2b79f5 >>> 0;
      let t = a;
      t = Math.imul(t ^ t >>> 15, t | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Instruments and drum voices (ranges and stage positions from PARTS in orchestra.js; others marked "design")
  // ---------------------------------------------------------------------------------------------------------------
  const FAMILIES = [
    { id: 'drums', name: '鼓' }, { id: 'str', name: '弦乐' }, { id: 'ww', name: '木管' }, { id: 'br', name: '铜管' },
    { id: 'kb', name: '键盘与拨弦' }, { id: 'vo', name: '人声' }, { id: 'mal', name: '有音高的打击' },
  ];
  // level: trim in dB so that one middle note at v 0.7 measures about -30 dB RMS (measured in audio.js, 2026-11-21)
  const INSTRUMENTS = {};
  function inst(id, name, fam, sample, lo, hi, sustain, pan, depth, level) {
    INSTRUMENTS[id] = { id, name, fam, sample, range: [lo, hi], sustain, pan, depth, level };
  }
  inst('strs', '小提琴组', 'str', 'strs', 55, 100, true, -0.62, 0.12, -1.5);   // v1
  inst('strs_va', '中提琴组', 'str', 'strs', 48, 84, true, 0.2, 0.26, -2);  // vl
  inst('cello', '大提琴组', 'str', 'cello', 36, 79, true, 0.54, 0.16, 1);  // vc
  inst('cb', '低音提琴', 'str', 'cb', 28, 60, true, 0.78, 0.44, 1.5);        // cb
  inst('violin', '小提琴独奏', 'str', 'violin', 55, 100, true, -0.5, 0.06, 1); // design: soloist in front, v1 range
  inst('pzz', '拨弦', 'str', 'pzz', 36, 91, false, 0.3, 0.3, 0);           // design: recorded roots 36-89
  inst('fl', '长笛', 'ww', 'fl', 60, 98, true, -0.16, 0.52, 0.5);
  inst('pc', '短笛', 'ww', 'pc', 74, 108, true, -0.28, 0.52, -0.5);
  inst('ob', '双簧管', 'ww', 'ob', 58, 91, true, 0.1, 0.52, 1.5);
  inst('eh', '英国管', 'ww', 'eh', 52, 81, true, 0.22, 0.52, 2.5);
  inst('cl', '单簧管', 'ww', 'cl', 50, 94, true, -0.14, 0.64, 0.5);
  inst('bn', '大管', 'ww', 'bn', 34, 75, true, 0.14, 0.64, 1);
  inst('hns', '圆号', 'br', 'hns', 36, 79, true, -0.44, 0.76, 0);
  inst('tp', '小号', 'br', 'tp', 55, 91, true, 0.06, 0.86, 1.5);
  inst('tb', '长号', 'br', 'tb', 40, 74, true, 0.36, 0.86, 1.5);
  inst('tu', '大号', 'br', 'tu', 26, 58, true, 0.52, 0.86, 1);
  inst('brs', '铜管齐奏', 'br', 'brs', 36, 84, true, 0.2, 0.82, 2);       // design: between trumpets and trombones
  inst('piano', '钢琴', 'kb', 'piano', 21, 108, false, -0.06, 0.03, 2.5);
  inst('hp', '竖琴', 'kb', 'hp', 24, 103, false, -0.8, 0.4, 0);            // design range: concert harp
  inst('ce', '钢片琴', 'kb', 'ce', 60, 108, false, -0.68, 0.54, -2);        // design range
  inst('org', '管风琴', 'kb', 'org', 24, 108, true, 0, 0.98, 0.5);
  inst('cha', '合唱“啊”', 'vo', 'cha', 40, 84, true, -0.1, 1, -1);          // design: union of so-al-te-ba, centre stage
  inst('cho', '合唱“呜”', 'vo', 'cho', 48, 84, true, 0.1, 1, -1.5);           // design: recorded roots 48-84
  inst('tim', '定音鼓', 'mal', 'tim', 38, 57, false, -0.04, 0.97, 2);
  inst('gl', '钟琴', 'mal', 'gl', 79, 108, false, -0.32, 0.97, -0.5);        // design range: sounding pitch
  inst('xy', '木琴', 'mal', 'xy', 65, 108, false, -0.24, 0.97, -1);        // design range: sounding pitch

  const DRUM_VOICES = {};
  function dv(id, name, kit, sample, low) {
    DRUM_VOICES[id] = sample ? { id, name, kit, sample } : { id, name, kit };
    if (low) DRUM_VOICES[id].low = true;
  }
  dv('obd', '大鼓', 'orch', 'bd', true); dv('osn', '小军鼓', 'orch', 'sn'); dv('ocr', '大镲', 'orch', 'cr');
  dv('osp', '吊镲', 'orch', 'sp'); dv('tri', '三角铁', 'orch', 'tri'); dv('tamb', '铃鼓', 'orch', 'tm');
  dv('kick', '底鼓', 'kit', null, true); dv('snare', '军鼓', 'kit'); dv('hat', '闭镲', 'kit'); dv('ohat', '开镲', 'kit');
  dv('clap', '拍手', 'kit'); dv('tomL', '低通鼓', 'kit'); dv('tomM', '中通鼓', 'kit'); dv('tomH', '高通鼓', 'kit');
  dv('ride', '叮叮镲', 'kit'); dv('crash', '吊镲', 'kit');

  // ---------------------------------------------------------------------------------------------------------------
  // Grooves. A row is written one character per sixteenth: '.' off, '1'..'9' velocity d/9.
  // ---------------------------------------------------------------------------------------------------------------
  function pat(s) { return Array.from(s, ch => (ch === '.' ? 0 : Math.round(Number(ch) / 9 * 100) / 100)); }
  const GROOVES = {};
  function groove(id, name, meter, kit, bpm, swing, rows, about, lowOnce) {
    const g = { id, name, meter, kit, bpm, swing, rows: Object.keys(rows).map(v => ({ voice: v, steps: pat(rows[v]) })), about };
    if (lowOnce) g.lowOnce = true;
    GROOVES[id] = g;
  }
  // 4/4
  groove('pop8', '流行八拍', '4/4', 'kit', 100, 0, {
    kick: '9.....6.9.......', snare: '....9..2....9..3', hat: '7.4.6.4.7.4.6.5.',
  }, '底鼓在一拍、二拍后半和三拍，军鼓在二、四拍，八分闭镲有轻有重');
  groove('rock', '摇滚', '4/4', 'kit', 120, 0, {
    kick: '9.......9.7.....', snare: '....9.......9...', hat: '8.5.7.5.8.5.7...', ohat: '..............6.',
  }, '底鼓一、三拍加三拍后半，军鼓二、四拍重击，八分闭镲，四拍后半开镲');
  groove('fourfloor', '四踩舞曲', '4/4', 'kit', 124, 0, {
    kick: '9...8...9...8...', clap: '....8.......8...', hat: '43.343.343.343.3', ohat: '..7...7...7...7.',
  }, '每拍一下底鼓，二、四拍拍手，反拍开镲，十六分闭镲垫底');
  groove('funk16', '十六分律动', '4/4', 'kit', 96, 0, {
    kick: '9.....6...8..5..', snare: '....9..2.3..9.2.', hat: '7363736373637363',
  }, '十六分闭镲一强三弱，底鼓切分，军鼓二、四拍之间夹着鬼音');
  groove('halftime', '半拍慢摇', '4/4', 'kit', 76, 0, {
    kick: '9.....5...7.....', snare: '........9.....2.', hat: '6.3.5.3.6.3.5.4.',
  }, '军鼓只落在第三拍，听起来速度减半；底鼓在一拍和两处切分');
  groove('swing', '摇摆', '4/4', 'kit', 132, 0.6, {
    ride: '8...9.6.8...9.6.', hat: '....7.......7...', kick: '7...5...6...5...', snare: '..3.......4.....',
  }, '叮叮镲“叮—叮嗒”的爵士摇摆，踩镲二、四拍，底鼓每拍轻踩，军鼓偶尔垫一下');
  groove('bossa', '波萨诺瓦', '4/4', 'kit', 132, 0, {
    kick: '9.....6.8.....6.', snare: '6..4..5...5..4..', hat: '5.3.4.3.5.3.4.3.',
  }, '底鼓“咚—哒咚”的附点，军鼓边击打巴西节奏型，八分闭镲很轻');
  groove('tango', '探戈', '4/4', 'kit', 116, 0, {
    kick: '9.......8.......', snare: '...59.6....59.7.',
  }, '哈巴涅拉“咚—哒哒嗒”：底鼓在一、三拍，军鼓接后面三下，最后一下最重');
  groove('march', '进行曲', '4/4', 'orch', 112, 0, {
    obd: '9...5...8...5...', osn: '9.4.7.4.8.4.6344',
  }, '大鼓每拍一下，一、三拍重；小军鼓八分加重音，第四拍一串十六分推向下一小节');
  groove('epic', '史诗鼓', '4/4', 'orch', 92, 0, {
    obd: '8.....6.7.......', tomL: '..4....4..5..6..', tomM: '....7.......7...', tomH: '..............56',
  }, '大鼓在一拍、二拍后半和三拍，低通鼓接力，二、四拍中通鼓重击，小节末高通鼓推进');
  groove('symph', '交响强拍', '4/4', 'orch', 84, 0, {
    obd: '9.......7.......', ocr: '7...............', osn: '........34567789',
  }, '大鼓和大镲落在强拍，小军鼓在后半小节滚奏渐强，推向下一个强拍');
  // 3/4
  groove('waltz', '华尔兹', '3/4', 'kit', 162, 0, {
    kick: '9...........', snare: '....6...5...', hat: '4.2.7.3.7.3.',
  }, '嘣—嚓—嚓：底鼓只在第一拍，这是圆舞曲的重心；军鼓和闭镲在二、三拍', true);
  groove('bolero', '波莱罗', '3/4', 'orch', 72, 0, {
    osn: '8.559.558.6.', obd: '9.......6...',
  }, '《波莱罗》式的小军鼓固定音型（三连十六分用两个十六分近似），大鼓在一、三拍');
  groove('orchwaltz', '管弦圆舞曲', '3/4', 'orch', 162, 0, {
    obd: '9...........', tri: '....6...5...',
  }, '大鼓只在第一拍（嘣），三角铁在二、三拍（嚓嚓），维也纳圆舞曲的写法', true);
  // 6/8 (bpm counts quarter notes: the dotted beat is bpm * 2 / 3)
  groove('rock68', '6/8 摇滚', '6/8', 'kit', 90, 0, {
    kick: '9...5.....4.', snare: '......9.....', hat: '8.4.5.7.4.5.',
  }, '6/8 慢摇滚：底鼓在第一拍和第三个八分，军鼓在第四个八分，闭镲三个一组');
  groove('tarantella', '塔兰泰拉', '6/8', 'orch', 210, 0, {
    obd: '9.....8.....', tamb: '9.5.6.8.5.6.',
  }, '快 6/8：大鼓在两个大拍，铃鼓八分三个一组带重音');
  groove('barcarolle', '船歌', '6/8', 'orch', 84, 0, {
    obd: '7.....5.....', tri: '......5...3.',
  }, '船歌：大鼓轻轻落在两个大拍，三角铁点在第四个八分');

  function groovesFor(meter) { return Object.values(GROOVES).filter(g => g.meter === meter); }

  // ---------------------------------------------------------------------------------------------------------------
  // Roles
  // ---------------------------------------------------------------------------------------------------------------
  const ALL = ['4/4', '3/4', '6/8'];
  const ROLES = {
    bass: { id: 'bass', name: '低音', variants: [
      { id: 'long', name: '长音', meters: ALL },
      { id: 'quarter', name: '四分根音', meters: ALL },
      { id: 'rootfifth', name: '根五交替', meters: ALL },
      { id: 'eighth', name: '八分律动', meters: ALL },
      { id: 'synco', name: '切分', meters: ['4/4'] },
      { id: 'walking', name: '行走低音', meters: ['4/4', '3/4'] },
      { id: 'waltz', name: '圆舞曲低音', meters: ['3/4'] },
      { id: 'jig', name: '6/8 长短低音', meters: ['6/8'] },
    ] },
    pad: { id: 'pad', name: '铺底', variants: [
      { id: 'hold', name: '连音长音', meters: ALL },
      { id: 'pulse', name: '每小节重奏', meters: ALL },
    ] },
    chords: { id: 'chords', name: '节奏和弦', variants: [
      { id: 'backbeat', name: '后拍', meters: ['4/4', '3/4'] },
      { id: 'oompah', name: '嘣嚓嚓', meters: ['3/4', '6/8', '4/4'] },
      { id: 'block8', name: '八分柱式', meters: ALL },
      { id: 'synco', name: '切分', meters: ['4/4'] },
      { id: 'stabs', name: '强音', meters: ALL },
    ] },
    arp: { id: 'arp', name: '分解和弦', variants: [
      { id: 'up8', name: '上行八分', meters: ['4/4', '3/4'] },
      { id: 'updown16', name: '上下行十六分', meters: ALL },
      { id: 'alberti', name: '阿尔贝蒂', meters: ['4/4', '3/4'] },
      { id: 'arp68', name: '6/8 琶音', meters: ['6/8'] },
    ] },
    ostinato: { id: 'ostinato', name: '固定音型', variants: [
      { id: 's16', name: '十六分音型', meters: ALL },
      { id: 'e8', name: '八分音型', meters: ALL },
    ] },
    double: { id: 'double', name: '叠旋律', variants: [
      { id: 'same', name: '同度或八度', meters: ALL },
      { id: 'third', name: '下方三度', meters: ALL },
    ] },
    timp: { id: 'timp', name: '定音鼓', variants: [
      { id: 'down', name: '强拍根音', meters: ALL },
      { id: 'pulse', name: '根五', meters: ALL },
    ] },
  };
  function variantsFor(role, meter) { return ROLES[role] ? ROLES[role].variants.filter(v => v.meters.includes(meter)) : []; }
  function variantOk(role, variant, meter) { return variantsFor(role, meter).some(v => v.id === variant); }
  function pickVariant(role, prefs, meter) {
    for (const p of [].concat(prefs || [])) if (variantOk(role, p, meter)) return p;
    return variantsFor(role, meter)[0].id;
  }

  // ---- balance. Track RMS at vol 0.8 = the instrument's one-note level (about -30 dB after its trim)
  // + DENSITY[role][variant] + STRUCK[inst]; fitted from the per-track measurements of the eight templates.
  // The default vol puts each role OFFSET dB from the melody, whose default vol is 1.
  // audio.js: track vol v gives 40·log10(v / 0.8) dB.
  const DENSITY = {
    melody: -0.6,
    bass: { long: 0.6, quarter: 0, rootfifth: 1.2, eighth: -0.7, synco: 0, walking: 1.5, waltz: -2, jig: -1 },
    pad: { hold: 3.3, pulse: 3.3 },
    chords: { backbeat: 0.5, oompah: 1.5, block8: 2, synco: 2.4, stabs: 5.8 },
    arp: { up8: 0, updown16: 1.5, alberti: 0, arp68: 0 },
    ostinato: { s16: 1, e8: -2.7 },
    double: { same: -1, third: -1 },
    timp: { down: 1.7, pulse: 3.5 },
  };
  // struck and plucked parts read hotter than one sustained note of the same instrument (estimates from 1-3 tracks each)
  const STRUCK = { piano: 7, hp: 5, pzz: 4.5, ce: 3, gl: 3, xy: 3 };
  // wanted level of each role against the melody, in dB, while the part is on
  const OFFSET = { bass: -2.5, pad: -7.5, chords: -5, arp: -5, ostinato: -5, double: -5.5, timp: -5 };
  const MELODY_VOL = 1, DRUM_VOL = 0.8;
  const ROLE_BALANCE = { DENSITY, STRUCK, OFFSET, MELODY_VOL, DRUM_VOL };
  // default track vol for a track-like { kind, inst, role, variant }
  function defaultVol(t) {
    if (!t || t.kind === 'drums') return DRUM_VOL;
    if (t.kind === 'melody') return MELODY_VOL;
    const d = (DENSITY[t.role] && DENSITY[t.role][t.variant]) || 0;
    const melodyAbove = DENSITY.melody + 40 * Math.log10(MELODY_VOL / 0.8);
    const db = melodyAbove + (OFFSET[t.role] || -5) - d - (STRUCK[t.inst] || 0);
    return Math.round(clamp(0.8 * Math.pow(10, db / 40), 0.2, 1) * 100) / 100;
  }
  // default pan: the seat on stage, narrowed: x 0.3 for the melody, the bass role and the low bass instruments, x 0.7 for the rest
  function defaultPan(t) {
    if (!t || t.kind === 'drums' || !INSTRUMENTS[t.inst]) return 0;
    const narrow = t.kind === 'melody' || t.role === 'bass' || t.inst === 'cb' || t.inst === 'tu';
    return r3(INSTRUMENTS[t.inst].pan * (narrow ? 0.3 : 0.7));
  }

  // pitch with this pitch class nearest ref inside [lo, hi]; ties go low
  function nearestPc(pc, ref, lo, hi) {
    let best = null;
    for (let m = lo; m <= hi; m++) if (mod(m, 12) === pc && (best === null || Math.abs(m - ref) < Math.abs(best - ref))) best = m;
    if (best === null) { best = ref - mod(ref - pc, 12); while (best < lo) best += 12; while (best > hi) best -= 12; }
    return best;
  }
  function fold(m, lo, hi) { while (m < lo) m += 12; while (m > hi) m -= 12; return m < lo ? lo : m; }

  // smallest-movement triad voicing: one note per chord tone, span at most an octave, near the centre
  function voiceChord(pcs, prev, c, lo, hi) {
    const a = Math.max(lo, c - 12), b = Math.min(hi, c + 12);
    const cand = pcs.map(pc => { const l = []; for (let m = a; m <= b; m++) if (mod(m, 12) === pc) l.push(m); return l; });
    let best = null, bestCost = Infinity;
    for (const x of cand[0]) for (const y of cand[1]) for (const z of cand[2]) {
      const v = [x, y, z].sort((p, q) => p - q);
      if (v[0] === v[1] || v[1] === v[2] || v[2] - v[0] > 12) continue;
      const mean = (v[0] + v[1] + v[2]) / 3;
      let cost = prev ? Math.abs(v[0] - prev[0]) + Math.abs(v[1] - prev[1]) + Math.abs(v[2] - prev[2]) + 0.15 * Math.abs(mean - c)
        : Math.abs(mean - c) + (v[0] % 12 === pcs[0] ? 0 : 0.5);
      if (cost < bestCost - EPS) { bestCost = cost; best = v; }
    }
    if (!best) best = pcs.map(pc => nearestPc(pc, c, lo, hi)).sort((p, q) => p - q);
    return best;
  }

  function bassWindow(lo, hi, oct) { return clamp(Math.max(lo, 31) + 12 * oct, lo, Math.max(lo, hi - 12)); }
  function centre(lo, hi, oct) {
    if (hi - lo < 14) return Math.round((lo + hi) / 2);
    return clamp(Math.round((lo + hi) / 2) - 4 + 12 * oct, lo + 7, hi - 7);
  }

  // per-bar shapes as [offset, dur, vel] (pitch chosen by the role)
  const BASS_SHAPES = {
    long: { '4/4': [[0, 4, 0.72, 'R']], '3/4': [[0, 3, 0.72, 'R']], '6/8': [[0, 3, 0.72, 'R']] },
    quarter: {
      '4/4': [[0, 0.92, 0.82, 'R'], [1, 0.92, 0.64, 'R'], [2, 0.92, 0.74, 'R'], [3, 0.92, 0.64, 'R']],
      '3/4': [[0, 0.92, 0.82, 'R'], [1, 0.92, 0.6, 'R'], [2, 0.92, 0.62, 'R']],
      '6/8': [[0, 1.4, 0.82, 'R'], [1.5, 1.4, 0.68, 'R']],
    },
    rootfifth: {
      '4/4': [[0, 1.9, 0.82, 'R'], [2, 1.9, 0.72, 'F']],
      '3/4': [[0, 1.9, 0.82, 'R'], [2, 0.92, 0.64, 'F']],
      '6/8': [[0, 1.4, 0.82, 'R'], [1.5, 1.4, 0.7, 'F']],
    },
    eighth: {
      '4/4': [0.84, 0.52, 0.64, 0.52, 0.76, 0.52, 0.64, 0.58].map((v, i) => [i * 0.5, 0.45, v, i === 7 ? 'A' : 'R']),
      '3/4': [0.84, 0.52, 0.66, 0.52, 0.66, 0.56].map((v, i) => [i * 0.5, 0.45, v, i === 5 ? 'A' : 'R']),
      '6/8': [0.84, 0.5, 0.6, 0.76, 0.5, 0.58].map((v, i) => [i * 0.5, 0.45, v, i === 5 ? 'A' : 'R']),
    },
    synco: { '4/4': [[0, 1.4, 0.84, 'R'], [1.5, 1.4, 0.72, 'R'], [3, 0.92, 0.74, 'F']] },
    waltz: { '3/4': [[0, 0.95, 0.84, 'W']] },
    jig: { '6/8': [[0, 0.95, 0.84, 'R'], [1, 0.45, 0.56, 'R'], [1.5, 0.95, 0.74, 'F'], [2.5, 0.45, 0.56, 'R']] },
  };

  function genBass(x) {
    const { lo, hi } = x, w = bassWindow(lo, hi, x.oct), top = Math.min(hi, w + 14);
    const roots = [];
    let prev = null;
    for (let i = 0; i < x.bars; i++) {
      const pc = x.chords[i].root;
      let r;
      if (prev === null) r = nearestPc(pc, w, w, top);
      else r = nearestPc(pc, prev, w, top);
      roots.push(r); prev = r;
    }
    const fifthOf = (r) => {
      const up = r + 7, dn = r - 5, mid = w + 7;
      const ok = m => m >= lo && m <= hi;
      if (ok(up) && ok(dn)) return Math.abs(dn - mid) <= Math.abs(up - mid) ? dn : up;
      return ok(dn) ? dn : ok(up) ? up : r;
    };
    const out = [];
    if (x.variant === 'walking') return walkingBass(x, roots, w, top);
    const shape = BASS_SHAPES[x.variant][x.meter];
    let lastWaltz = null;
    for (let i = 0; i < x.bars; i++) {
      const R = roots[i], next = roots[(i + 1) % x.bars], t0 = i * x.barQ;
      for (const [o, d, v, k] of shape) {
        let m = R;
        if (k === 'F') m = fifthOf(R);
        else if (k === 'A' && next !== R) m = approach(next, R, x.scale, lo, hi);
        else if (k === 'W') {
          // waltz bass alternates root and fifth while the chord stays
          const same = i > 0 && x.chords[i - 1].name === x.chords[i].name;
          m = same && lastWaltz === R ? fifthOf(R) : R;
          lastWaltz = m;
        }
        out.push([m, t0 + o, d, v]);
      }
    }
    return out;
  }
  // the scale tone next to the target on the side we come from (a lower or upper neighbour)
  function approach(target, from, scale, lo, hi) {
    const dir = target > from ? -1 : 1;
    for (let s = 1; s <= 2; s++) { const m = target + dir * s; if (scale.has(mod(m, 12)) && m >= lo && m <= hi) return m; }
    return clamp(target + dir, lo, hi);
  }
  // quarter-note walk: root on one, chord or scale tones between, a step or half step into the next root
  function walkingBass(x, roots, w, top) {
    const out = [], beats = x.meter === '3/4' ? 3 : 4, lo = Math.max(x.lo, w - 3), hi = Math.min(x.hi, top + 5);
    for (let i = 0; i < x.bars; i++) {
      const R = roots[i], N = roots[(i + 1) % x.bars], ch = x.chords[i], t0 = i * x.barQ;
      const pool = [];
      for (let m = lo; m <= hi; m++) if (x.scale.has(mod(m, 12)) || ch.pcs.includes(mod(m, 12))) pool.push(m);
      const lastPool = pool.slice();
      for (const m of [N - 1, N + 1]) if (m >= lo && m <= hi && !lastPool.includes(m)) lastPool.push(m);
      const ivc = a => (a === 0 ? 4 : a <= 2 ? 0 : a <= 4 ? 0.6 : a === 5 ? 1.4 : a === 7 ? 1.8 : 4);
      let best = null, bestCost = Infinity;
      const free = beats - 1;
      const rec = (seq, cost) => {
        if (cost >= bestCost) return;
        if (seq.length === free) {
          const last = seq[seq.length - 1], a = Math.abs(N - last);
          const c = cost + (a === 1 ? -0.4 : a === 2 ? 0 : a === 0 ? 4 : 3);
          if (c < bestCost - EPS) { bestCost = c; best = seq.slice(); }
          return;
        }
        const k = seq.length, prev = k === 0 ? R : seq[k - 1], isLast = k === free - 1;
        for (const m of isLast ? lastPool : pool) {
          let c = ivc(Math.abs(m - prev));
          if (!x.scale.has(mod(m, 12)) && !ch.pcs.includes(mod(m, 12)) && !isLast) c += 5;
          if (k === free - 2 && ch.pcs.includes(mod(m, 12))) c -= 0.4;     // chord tone on the beat before the approach
          if (k > 0 && Math.sign(m - prev) !== Math.sign(prev - (k === 1 ? R : seq[k - 2]))) c += 0.3; // keep a direction
          seq.push(m); rec(seq, cost + c); seq.pop();
        }
      };
      rec([], 0);
      const seq = [R].concat(best || tile([R], free));
      seq.forEach((m, b) => out.push([m, t0 + b, 0.92, b === 0 ? 0.82 : 0.68 + (b === 2 ? 0.04 : 0)]));
    }
    return out;
  }

  function voicings(x, c, lo) {
    const out = [];
    let prev = null;
    for (let i = 0; i < x.bars; i++) { prev = voiceChord(x.chords[i].pcs, prev, c, lo === undefined ? x.lo : lo, x.hi); out.push(prev); }
    return out;
  }

  function genPad(x) {
    const c = centre(x.lo, x.hi, x.oct), vs = voicings(x, c), out = [];
    for (let i = 0; i < x.bars; i++) for (const m of vs[i]) out.push([m, i * x.barQ, x.barQ, x.variant === 'pulse' ? (i % 2 ? 0.52 : 0.58) : 0.56]);
    return x.variant === 'hold' ? mergeTies(out, x) : out;
  }
  // join a note to the same pitch starting where it ends, but never across a bar that is switched off
  function mergeTies(notes, x) {
    notes.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const open = new Map(), out = [];
    for (const n of notes) {
      const o = open.get(n[0]), bar = Math.round(n[1] / x.barQ);
      if (o && Math.abs(o[1] + o[2] - n[1]) < EPS && x.active[bar] && x.active[bar - 1]) { o[2] = r6(o[2] + n[2]); continue; }
      const c = n.slice(); out.push(c); open.set(n[0], c);
    }
    return out;
  }

  const CHORD_SHAPES = {
    backbeat: { '4/4': [[1, 0.6, 0.7], [3, 0.6, 0.72]], '3/4': [[1, 0.6, 0.64], [2, 0.6, 0.6]] },
    block8: {
      '4/4': [0.76, 0.5, 0.6, 0.5, 0.7, 0.5, 0.6, 0.56].map((v, i) => [i * 0.5, 0.42, v]),
      '3/4': [0.76, 0.5, 0.62, 0.5, 0.62, 0.52].map((v, i) => [i * 0.5, 0.42, v]),
      '6/8': [0.76, 0.48, 0.55, 0.7, 0.48, 0.55].map((v, i) => [i * 0.5, 0.42, v]),
    },
    synco: { '4/4': [[0, 1.4, 0.78], [1.5, 1.4, 0.7], [3, 0.9, 0.72]] },
    stabs: { '4/4': [[0, 0.6, 0.96], [2.5, 0.4, 0.76], [3, 0.6, 0.88]], '3/4': [[0, 0.6, 0.96], [2, 0.4, 0.78]], '6/8': [[0, 0.6, 0.96], [1.5, 0.6, 0.86]] },
  };
  // oom-pah: [offset, dur, vel, 'B' bass | 'F' bass fifth | 'C' chord]
  const OOMPAH = {
    '3/4': [[0, 0.9, 0.82, 'B'], [1, 0.55, 0.6, 'C'], [2, 0.55, 0.56, 'C']],
    '6/8': [[0, 0.45, 0.82, 'B'], [0.5, 0.4, 0.52, 'C'], [1, 0.4, 0.5, 'C'], [1.5, 0.45, 0.74, 'F'], [2, 0.4, 0.52, 'C'], [2.5, 0.4, 0.5, 'C']],
    '4/4': [[0, 0.9, 0.82, 'B'], [1, 0.55, 0.62, 'C'], [2, 0.9, 0.74, 'F'], [3, 0.55, 0.6, 'C']],
  };
  function genChords(x) {
    const out = [];
    if (x.variant === 'oompah') {
      // the chord sits at least an octave above the bottom of the range, so the bass on one always fits below it
      const cLo = Math.min(x.lo + 12, x.hi - 7);
      const c = clamp(centre(x.lo, x.hi, x.oct) + 5, cLo + 4, x.hi - 5), vs = voicings(x, c, cLo);
      let prevB = null;
      for (let i = 0; i < x.bars; i++) {
        const ch = x.chords[i], low = vs[i][0], bLo = x.lo, bHi = Math.max(x.lo, low - 1);
        const B = nearestPc(ch.root, prevB === null ? low - 12 : prevB, bLo, bHi);
        const F = nearestPc(ch.pcs[2], B, bLo, bHi);
        prevB = B;
        for (const [o, d, v, k] of OOMPAH[x.meter]) {
          const t = i * x.barQ + o;
          if (k === 'C') for (const m of vs[i]) out.push([m, t, d, v]);
          else out.push([k === 'B' ? B : F, t, d, v]);
        }
      }
      return out;
    }
    const c = centre(x.lo, x.hi, x.oct), vs = voicings(x, c), shape = CHORD_SHAPES[x.variant][x.meter];
    for (let i = 0; i < x.bars; i++) {
      const v3 = vs[i].slice();
      // brass stabs get the root doubled an octave below when it fits
      if (x.variant === 'stabs') {
        let r = v3[0] - mod(v3[0] - x.chords[i].root, 12);
        if (r >= v3[0]) r -= 12;
        if (r >= x.lo) v3.unshift(r);
      }
      for (const [o, d, v] of shape) for (const m of v3) out.push([m, i * x.barQ + o, d, v]);
    }
    return out;
  }

  // ascending chord-tone ladder from a base pitch; open = root, fifth, octave, tenth ...
  function ladder(base, pcs, hi, n, open) {
    const want = open ? [pcs[0], pcs[2], pcs[0], pcs[1], pcs[2], pcs[0], pcs[1]] : null, out = [base];
    let m = base;
    while (out.length < n) {
      m++;
      if (m > hi + 24) break;
      const k = out.length;
      if (open ? mod(m, 12) === want[k] : pcs.includes(mod(m, 12))) out.push(m);
    }
    return out.map(p => fold(p, -Infinity, hi));
  }
  const ARP = {
    up8: { '4/4': [0, 1, 2, 3, 0, 1, 2, 3], '3/4': [0, 1, 2, 3, 4, 5], step: 0.5 },
    updown16: { '4/4': [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1], '3/4': [0, 1, 2, 3, 4, 5, 4, 3, 2, 1, 2, 3], '6/8': [0, 1, 2, 3, 4, 5, 4, 3, 2, 1, 2, 3], step: 0.25 },
    alberti: { '4/4': [0, 2, 1, 2, 0, 2, 1, 2], '3/4': [0, 2, 1, 2, 1, 2], step: 0.5 },
    arp68: { '6/8': [0, 1, 2, 3, 2, 1], step: 0.5, open: true },
    s16: { '4/4': [0, 1, 2, 0, 1, 2, 0, 1, 0, 1, 2, 0, 1, 2, 0, 1], '3/4': [0, 1, 2, 1, 0, 1, 2, 1, 0, 1, 2, 1], '6/8': [0, 1, 2, 1, 2, 1, 0, 1, 2, 1, 2, 1], step: 0.25 },
    e8: { '4/4': [0, 3, 0, 2, 0, 3, 0, 4], '3/4': [0, 3, 0, 2, 0, 4], '6/8': [0, 3, 0, 2, 0, 4], step: 0.5 },
  };
  // accents: ostinato s16 groups 3+3+2 in 4/4, beats elsewhere
  function figureVel(variant, meter, j, step) {
    const pos = j * step;
    if (variant === 's16') {
      if (meter === '4/4') return [0, 3, 6, 8, 11, 14].includes(j) ? 0.86 : 0.54;
      return isMult(pos, meter === '6/8' ? 1.5 : 1) ? 0.84 : 0.54;
    }
    const s = strength(pos, meter);
    return s >= 3 ? 0.74 : s >= 1.5 ? 0.64 : 0.56;
  }
  function genFigure(x, below) {
    const spec = ARP[x.variant], idx = spec[x.meter], step = spec.step, out = [];
    const c = centre(x.lo, x.hi, x.oct);
    let base = null;
    for (let i = 0; i < x.bars; i++) {
      const ch = x.chords[i], ref = base === null ? c - below : base;
      base = nearestPc(ch.root, ref, Math.max(x.lo, c - 14), Math.max(x.lo, Math.min(x.hi, c - 1)));
      const lad = ladder(base, ch.pcs, x.hi, 7, spec.open);
      idx.forEach((k, j) => {
        const m = lad[k % lad.length];
        out.push([m, i * x.barQ + j * step, step * (x.variant === 's16' || x.variant === 'e8' ? 0.8 : 1), figureVel(x.variant, x.meter, j, step)]);
      });
    }
    return out;
  }
  const genArp = x => genFigure(x, 7);
  const genOstinato = x => genFigure(x, 5);

  function genDouble(x) {
    const src = x.melody || [];
    if (!src.length) return [];
    // one shift for the whole line keeps its contour; then octave, then any stray note folds in
    let bestK = 0, bestIn = -1;
    for (const k of [0, -1, 1, -2, 2, -3, 3]) {
      const n = src.filter(nt => nt[0] + 12 * k >= x.lo && nt[0] + 12 * k <= x.hi).length;
      if (n > bestIn) { bestIn = n; bestK = k; }
    }
    return src.map(nt => {
      let m = nt[0] + 12 * (bestK + x.oct);
      if (x.variant === 'third') m = diatonicShift(m, -2, x.tonic, x.mode);
      return [fold(m, x.lo, x.hi), nt[1], nt[2], r3((nt[3] !== undefined ? nt[3] : DEFAULT_VEL[strength(mod(nt[1], x.barQ), x.meter)]) * 0.85)];
    });
  }
  // move a pitch by scale degrees; a note outside the scale moves by a minor third per two degrees
  function diatonicShift(m, k, tonic, mode) {
    const sc = SCALES[mode], rel = mod(m - tonic, 12), di = sc.indexOf(rel);
    if (di < 0) return m + (k < 0 ? -3 : 3) * Math.abs(k) / 2;
    const oct = Math.floor((m - tonic) / 12), idx = di + k;
    return tonic + 12 * (oct + Math.floor(idx / 7)) + sc[mod(idx, 7)];
  }

  function genTimp(x) {
    const out = [], barQ = x.barQ, mid = Math.round((x.lo + x.hi) / 2) + 12 * x.oct;
    let prev = null;
    for (let i = 0; i < x.bars; i++) {
      const ch = x.chords[i], t0 = i * barQ;
      const R = fold(nearestPc(ch.root, prev === null ? mid - 4 : prev, x.lo - 24, x.hi + 24), x.lo, x.hi);
      const up = R + 7, dn = R - 5, F = dn >= x.lo ? dn : up <= x.hi ? up : R;
      prev = R;
      const roll = (i + 1) % 4 === 0;
      out.push([R, t0, 1, 0.84]);
      if (x.variant === 'pulse') {
        if (x.meter === '4/4') out.push([F, t0 + 2, 1, 0.7]);
        if (x.meter === '6/8') out.push([F, t0 + 1.5, 1, 0.7]);
      }
      if (roll) {
        // a crescendo roll on the root through the last beat, into the next downbeat
        const start = barQ - 1;
        for (let j = 0; j < 4; j++) out.push([R, t0 + start + j * 0.25, 0.25, r3(0.38 + 0.17 * j)]);
      }
    }
    return out;
  }

  const ROLE_GEN = { bass: genBass, pad: genPad, chords: genChords, arp: genArp, ostinato: genOstinato, double: genDouble, timp: genTimp };

  // drop or shorten a note when the next note of the same pitch starts before it ends
  function cleanSamePitch(notes) {
    notes.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const last = new Map(), keep = notes.map(() => true);
    notes.forEach((n, i) => {
      const j = last.get(n[0]);
      if (j !== undefined) {
        const p = notes[j];
        if (n[1] < p[1] + p[2] - EPS) {
          p[2] = r6(n[1] - p[1]);
          if (p[2] <= EPS) keep[j] = false;
        }
      }
      last.set(n[0], i);
    });
    return notes.filter((_, i) => keep[i]);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Progressions
  // ---------------------------------------------------------------------------------------------------------------
  const PROGRESSIONS = {
    pop: { id: 'pop', name: '流行 I–V–vi–IV', mode: 'major', chords: ['I', 'V', 'vi', 'IV'] },
    fifties: { id: 'fifties', name: '五十年代 I–vi–IV–V', mode: 'major', chords: ['I', 'vi', 'IV', 'V'] },
    canon: { id: 'canon', name: '卡农', mode: 'major', chords: ['I', 'V', 'vi', 'iii', 'IV', 'I', 'IV', 'V'] },
    epic: { id: 'epic', name: '小调史诗 i–VI–III–VII', mode: 'minor', chords: ['i', 'VI', 'III', 'VII'] },
    andalusian: { id: 'andalusian', name: '安达卢西亚 i–VII–VI–V', mode: 'minor', chords: ['i', 'VII', 'VI', 'V'] },
    blues: { id: 'blues', name: '十二小节布鲁斯', mode: 'major', chords: ['I', 'I', 'I', 'I', 'IV', 'IV', 'I', 'I', 'V', 'IV', 'I', 'V'] },
    minorpop: { id: 'minorpop', name: '小调流行 i–iv–VII–III', mode: 'minor', chords: ['i', 'iv', 'VII', 'III'] },
    cadence: { id: 'cadence', name: '古典终止 I–IV–V–I', mode: 'major', chords: ['I', 'IV', 'V', 'I'] },
    minorcad: { id: 'minorcad', name: '小调终止 i–iv–V–i', mode: 'minor', chords: ['i', 'iv', 'V', 'i'] },
  };
  function mapChordMode(ch, toMode) {
    if (CHORD_NAMES[toMode].includes(ch)) return ch;
    const from = toMode === 'major' ? 'minor' : 'major';
    return MODE_MAP[from][ch] || TONIC[toMode];
  }
  function progressionChords(id, mode, bars) {
    const p = PROGRESSIONS[id];
    return tile(p.chords.map(c => (p.mode === mode ? c : mapChordMode(c, mode))), bars);
  }
  function defaultProgFor(mode) { return mode === 'minor' ? 'epic' : 'pop'; }

  // ---------------------------------------------------------------------------------------------------------------
  // Melody generator
  // ---------------------------------------------------------------------------------------------------------------
  // One-bar rhythm cells (durations in Q; negative = rest) and cadence bars. Densities span about 4 to 9 notes a bar so
  // that the cell can be chosen to give 2.0-2.7 notes a second at the song's tempo.
  const MEL_CELLS = {
    '4/4': [
      { id: 'dot', name: '附点长短', r: [0.75, 0.25, 0.75, 0.25, 1, 1] },
      { id: 'pickup', name: '空半拍进', r: [-0.5, 0.5, 0.5, 0.5, 0.75, 0.25, 1] },
      { id: 'turn', name: '十六分绕一下', r: [0.25, 0.25, 0.5, 1.5, 0.5, 1] },
      { id: 'gallop', name: '马蹄长短短', r: [0.5, 0.25, 0.25, 0.5, 0.25, 0.25, 2] },
      { id: 'walk', name: '八分走句', r: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1] },
      { id: 'synco', name: '切分', r: [0.5, 1, 0.5, 0.75, 0.25, 1] },
      { id: 'push', name: '抢拍', r: [1, 0.5, 0.5, 0.5, 1.5] },
      { id: 'answer', name: '长音回答', r: [1.5, 0.5, 0.5, 0.5, 1] },
      { id: 'run', name: '长短短落长音', r: [0.5, 0.25, 0.25, 1.5, 0.5, 1] },
      { id: 'skip', name: '跳音', r: [0.5, 0.5, 1, 0.5, 0.5, 1] },
      { id: 'hold', name: '附点落长音', r: [0.75, 0.25, 0.5, 0.5, 2] },
      { id: 'lilt', name: '附点加八分', r: [0.75, 0.25, 0.5, 0.5, 0.5, 0.5, 1] },
      // denser cells for slow tempi
      { id: 'dense', name: '密句一', r: [0.75, 0.25, 0.5, 0.25, 0.25, 0.5, 0.5, 1] },
      { id: 'dense2', name: '密句二', r: [0.5, 0.5, 0.75, 0.25, 0.5, 0.25, 0.25, 1] },
      { id: 'dense3', name: '密句三', r: [0.25, 0.25, 0.5, 0.5, 0.5, 0.75, 0.25, 1] },
    ],
    '3/4': [
      { id: 'w-q', name: '三拍', r: [1, 1, 1] },
      { id: 'w-dq', name: '附点四分', r: [1.5, 0.5, 1] },
      { id: 'w-e', name: '八分走', r: [0.5, 0.5, 0.5, 0.5, 1] },
      { id: 'w-qe', name: '一长两短', r: [1, 0.5, 0.5, 1] },
      { id: 'w-dot', name: '附点八分', r: [0.75, 0.25, 1, 1] },
      { id: 'w-turn', name: '回旋', r: [0.25, 0.25, 0.5, 1.5, 0.5] },
      { id: 'w-pick', name: '空半拍', r: [-0.5, 0.5, 0.5, 0.5, 1] },
      { id: 'w-lilt', name: '两次附点', r: [0.75, 0.25, 1.5, 0.5] },
      { id: 'w-run', name: '附点起步', r: [0.75, 0.25, 0.5, 1, 0.5] },
      { id: 'w-h', name: '二分加两个八分', r: [2, 0.5, 0.5] },
      { id: 'w-dot2', name: '附点加八分', r: [0.75, 0.25, 0.5, 0.5, 1] },
      { id: 'w-dqe', name: '附点四分加三个八分', r: [1.5, 0.5, 0.5, 0.5] },
    ],
    '6/8': [
      { id: 'sic', name: '西西里', r: [0.75, 0.25, 0.5, 1, 0.5] },
      { id: 'jig', name: '三个八分加附点四分', r: [0.5, 0.5, 0.5, 1.5] },
      { id: 'ls', name: '长短长短', r: [1, 0.5, 1, 0.5] },
      { id: 'lse', name: '长短加附点', r: [1, 0.5, 0.75, 0.25, 0.5] },
      { id: 'run', name: '十六分起步', r: [0.25, 0.25, 0.5, 0.5, 1.5] },
      { id: 'dq', name: '附点四分', r: [1.5, 0.5, 0.5, 0.5] },
      { id: 'flow', name: '八分附点落四分', r: [0.5, 0.5, 0.75, 0.25, 1] },
      { id: 'pick', name: '空一个八分', r: [-0.5, 0.5, 0.5, 1, 0.5] },
      { id: 'sic2', name: '西西里落长音', r: [0.75, 0.25, 0.5, 1.5] },
      { id: 'ed', name: '二连音加三个八分', r: [0.75, 0.75, 0.5, 0.5, 0.5] },
    ],
  };
  const MEL_CADS = {
    '4/4': [[0.5, 0.5, 1, -2], [0.75, 0.25, 1, -2], [0.5, 0.5, 0.5, 0.5, 1, -1], [1.5, 0.5, -2], [1, 0.5, 0.5, 0.5, -1.5]],
    '3/4': [[2, -1], [1, 0.5, -1.5], [0.75, 0.25, 1, -1], [1.5, -1.5]],
    '6/8': [[1, 0.5, -1.5], [0.5, 0.5, 0.5, -1.5], [1.5, 0.5, -1], [0.75, 0.25, 0.5, -1.5]],
  };
  // a section is four bars: cell, the cell with its last note given to a breath, the cell again, a cadence bar.
  // fresh = new material; copy = the source's first three bars note for note and a new cadence; raise = the copy's
  // highest note in its first two bars becomes the single highest note of the tune; peakBar = that bar holds it.
  const MEL_PLANS = {
    1: [{ kind: 'fresh', name: 'A', end: 'final', peakBar: 2, noSeq: true }],
    2: [{ kind: 'fresh', name: 'A', end: 'half' }, { kind: 'copy', src: 0, end: 'final', raise: true }],
    4: [{ kind: 'fresh', name: 'A', end: 'half' }, { kind: 'copy', src: 0, end: 'tonic' },
      { kind: 'fresh', name: 'B', end: 'half', peakBar: 1 }, { kind: 'copy', src: 0, end: 'final' }],
    8: [{ kind: 'fresh', name: 'A', end: 'half' }, { kind: 'copy', src: 0, end: 'tonic' }, { kind: 'fresh', name: 'B', end: 'half' },
      { kind: 'copy', src: 0, end: 'tonic' }, { kind: 'fresh', name: 'C', end: 'half' }, { kind: 'copy', src: 4, end: 'half', raise: true },
      { kind: 'copy', src: 2, end: 'half' }, { kind: 'copy', src: 0, end: 'final' }],
  };
  const IV_COST = [0.75, 0.25, 0, 0.1, 0.55, 1.0, 2.6, 1.5, 2.6, 2.8, 3.4, 4, 3.2];

  function cellNotes(r) { return r.filter(x => x > 0).length; }

  function generateMelody(o) {
    o = o || {};
    const meter = METERS[o.meter] ? o.meter : '4/4', barQ = METERS[meter].barQ;
    const bars = BARS.includes(o.bars) ? o.bars : 8;
    const mode = o.mode === 'minor' ? 'minor' : 'major';
    const tonic = keyPc(o.key || 'C');
    const bpm = clamp(Number(o.bpm) || 104, 30, 300);
    const names = o.chords && o.chords.length ? tile(o.chords, bars) : progressionChords(defaultProgFor(mode), mode, bars);
    const chords = names.map(c => chordInfo(c, tonic, mode) || chordInfo(TONIC[mode], tonic, mode));
    const rng = makeRng(o.seed === undefined ? 1 : o.seed);
    const pick = arr => arr[Math.floor(rng() * arr.length)];
    const scale = new Set(SCALES[mode].map(x => mod(x + tonic, 12)));
    const pent = new Set(PENTS[mode].map(x => mod(x + tonic, 12)));
    const T = 57 + mod(tonic - 9, 12);   // the tonic between A3 and G#4: the tune lies about A3-A5 at most

    // rhythm: the cell whose section density lands in 2.0-2.7 notes a second at this tempo
    const secSec = 4 * barQ * 60 / bpm;
    const cads = MEL_CADS[meter], cadMean = cads.reduce((s, c) => s + cellNotes(c), 0) / cads.length;
    const rated = MEL_CELLS[meter].map(c => ({ c, nps: (3 * cellNotes(c.r) - 1 + cadMean) / secSec }));
    let fit = rated.filter(e => e.nps >= 2.0 && e.nps <= 2.7);
    if (fit.length < 3) fit = rated.slice().sort((a, b) => Math.abs(a.nps - 2.35) - Math.abs(b.nps - 2.35)).slice(0, 3);
    // the seed walks through the fitting cells in turn, so consecutive seeds give different rhythms
    const cell = fit.slice().sort((a, b) => a.nps - b.nps)[seedNum(o.seed === undefined ? 1 : o.seed) % fit.length].c;
    const breath = cell.r.slice(); breath[breath.length - 1] = -breath[breath.length - 1];
    const cadHalf = pick(cads), cadEnd = pick(cads);

    const nSec = Math.max(1, Math.floor(bars / 4)), plan = MEL_PLANS[nSec];
    const pentIn = (lo, hi) => { const l = []; for (let m = lo; m <= hi; m++) if (pent.has(mod(m, 12))) l.push(m); return l; };
    // the peak: a pentatonic tone a fifth to an octave above the tonic, a chord tone of its bar when possible
    const peakSec = plan.findIndex(s => s.raise || s.peakBar !== undefined);
    const peakBarGlobal = peakSec * 4 + (plan[peakSec].peakBar !== undefined ? plan[peakSec].peakBar : 0);
    const peakCands = pentIn(T + 9, T + 12);
    const chordPeaks = peakCands.filter(m => chords[Math.min(bars - 1, peakBarGlobal)].pcs.includes(mod(m, 12)));
    const P = pick(chordPeaks.length ? chordPeaks : peakCands);
    const floor = Math.max(T - 5, 55), ceil = P - 1;
    const below = m => { for (let k = m - 1; k >= floor; k--) if (pent.has(mod(k, 12))) return k; return m - 2; };
    const apexA = below(P);

    const notes = [];
    const st = { prev: null, prevInt: 0, prev2: null };
    const slotsOf = (r, t0) => { const s = []; let p = 0; for (const d of r) { if (d > 0) s.push({ t: t0 + p, d, str: strength(p, meter) }); p += Math.abs(d); } return s; };
    const chordAt = t => chords[Math.min(bars - 1, Math.floor(t / barQ + EPS))];

    function choose(slot, target, forced, pull) {
      if (forced !== undefined) return forced;
      const ch = chordAt(slot.t);
      let best = null, bestC = Infinity;
      for (let m = floor; m <= ceil; m++) {
        const pc = mod(m, 12);
        if (!scale.has(pc)) continue;
        let c = 0;
        if (st.prev !== null) {
          const iv = m - st.prev, a = Math.abs(iv);
          c += a < IV_COST.length ? IV_COST[a] : 4 + 0.3 * a;
          // after a leap, a step back the other way
          if (Math.abs(st.prevInt) >= 5 && (a === 0 || a > 3 || Math.sign(iv) === Math.sign(st.prevInt))) c += 6;
          if (m === st.prev2 && a > 0 && Math.abs(st.prevInt) <= 3) c += 0.45;       // no neighbour-note zigzag
          else if (a > 0 && a <= 3 && Math.sign(iv) === Math.sign(st.prevInt)) c -= 0.12; // runs keep their direction
        }
        const ct = ch.pcs.includes(pc);
        if (slot.str >= 2 && !ct) c += 2.5;
        else if (slot.str >= 1.5 && !ct) c += 0.7;
        if (!pent.has(pc)) c += slot.str <= 1 ? 0.55 : slot.str < 2 ? 1.4 : 2.6;
        c += 0.32 * Math.abs(m - target);
        // the note before a fixed ending stays close to it, so the ending is not a leap
        if (pull !== undefined) c += 1.5 * Math.max(0, Math.abs(m - pull) - 2) + (Math.abs(m - pull) >= 5 ? 4 : 0);
        c += rng() * 0.9;
        if (c < bestC) { bestC = c; best = m; }
      }
      return best;
    }
    function put(slot, m, vel) {
      notes.push([m, slot.t, slot.d, vel !== undefined ? vel : r3(DEFAULT_VEL[slot.str] + 0.04)]);
      if (st.prev !== null) st.prevInt = m - st.prev;
      st.prev2 = st.prev; st.prev = m;
    }
    // where a section lands: the tonic, or for a half close the 5th, 2nd or 3rd degree that is in the chord.
    // next = the first note of the section that follows, so the join is not a leap
    function endPitch(kind, ch, ref, next) {
      if (kind === 'final' || kind === 'tonic') {
        const c = [T, T + 12, T - 12].filter(m => m >= floor && m <= ceil);
        return c.sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref) + (a - b) * 1e-3)[0];
      }
      const opts = [7, 2, 4].map(x => mod(tonic + x, 12)).filter(pc => ch.pcs.includes(pc) && pent.has(pc));
      if (!opts.length) opts.push(mod(tonic + 7, 12));
      let best = null, bestC = Infinity;
      for (const pc of opts) for (let m = floor; m <= ceil; m++) {
        if (mod(m, 12) !== pc) continue;
        const c = Math.abs(m - ref) * 0.5 + (next !== null ? Math.abs(m - next) : 0) + opts.indexOf(pc) * 0.5;
        if (c < bestC) { bestC = c; best = m; }
      }
      return best;
    }
    // walk a list of slots toward a piecewise-linear target; the last slot may be forced
    function walk(slots, x0, x1, contour, forcedLast, forcedAt) {
      slots.forEach((s, i) => {
        const x = x0 + (x1 - x0) * (slots.length > 1 ? i / (slots.length - 1) : 0);
        let target = contourAt(contour, x);
        let forced = forcedAt && forcedAt.slot === s ? forcedAt.m : undefined;
        if (i === slots.length - 1 && forcedLast !== undefined) forced = forcedLast;
        const pull = i === slots.length - 2 && forcedLast !== undefined ? forcedLast : undefined;
        if (pull !== undefined) target = (target + forcedLast) / 2;
        const m = choose(s, target, forced, pull);
        put(s, m, forced !== undefined && forcedAt && forcedAt.slot === s ? 0.92 : undefined);
      });
    }
    function contourAt(c, x) {
      for (let i = 1; i < c.length; i++) if (x <= c[i][0] + EPS) { const [xa, ya] = c[i - 1], [xb, yb] = c[i]; return ya + (yb - ya) * (xb > xa ? (x - xa) / (xb - xa) : 0); }
      return c[c.length - 1][1];
    }
    // bar 3 of a section: the motif of bar 1 moved by scale degrees to fit the new chord. A step up or down is
    // preferred to an exact repeat, which the copied sections already supply
    const SEQ_COST = { 0: 0.9, 1: 0.2, '-1': 0.2, 2: 0.45, '-2': 0.45, 3: 0.9, '-3': 0.9 };
    function sequenceBar(motif, slots) {
      let best = null, bestC = Infinity;
      for (const k of [1, -1, 2, -2, 0, 3, -3]) {
        const ms = motif.map(m => diatonicShift(m, k, tonic, mode));
        let c = SEQ_COST[k] + rng() * 0.3;
        ms.forEach((m, i) => {
          const pc = mod(m, 12), s = slots[i];
          if (m < floor || m > ceil) c += 100;
          if (s.str >= 2 && !chordAt(s.t).pcs.includes(pc)) c += 2;
          if (!pent.has(pc)) c += 1;
        });
        if (st.prev !== null) {
          const j = ms[0] - st.prev, a = Math.abs(j);
          if (a > 7) c += 3;
          // entering by a leap is fine only when the motif then steps back
          if (a >= 5 && ms.length > 1) { const nx = ms[1] - ms[0]; if (nx === 0 || Math.abs(nx) > 3 || Math.sign(nx) === Math.sign(j)) c += 1.5; }
          if (Math.abs(st.prevInt) >= 5 && (a === 0 || a > 3 || Math.sign(j) === Math.sign(st.prevInt))) c += 1.5;
        }
        if (c < bestC) { bestC = c; best = ms; }
      }
      return bestC >= 100 ? null : best;
    }

    const secNotes = [];
    plan.forEach((sec, si) => {
      const t0 = si * 4 * barQ, startIdx = notes.length;
      const barR = [cell.r, breath, cell.r, sec.end === 'final' ? cadEnd : cadHalf];
      const slots = barR.map((r, b) => slotsOf(r, t0 + b * barQ));
      const cadCh = chords[Math.min(bars - 1, si * 4 + 3)];
      const nextSec = plan[si + 1], nextFirst = nextSec && nextSec.kind === 'copy' && secNotes[nextSec.src] ? secNotes[nextSec.src][0][0] : null;
      if (sec.kind === 'copy') {
        const src = secNotes[sec.src], off = t0 - sec.src * 4 * barQ;
        const copied = src.filter(n => n[1] < sec.src * 4 * barQ + 3 * barQ - EPS).map(n => [n[0], r6(n[1] + off), n[2], n[3]]);
        if (sec.raise) {
          let k = -1;
          // among the highest notes of the two bars (within a whole tone of the top), one whose chord holds the peak
          const zone = copied.filter(n => n[1] < t0 + 2 * barQ - EPS), top = Math.max(...zone.map(n => n[0]));
          const rank = n => (n[0] >= top - 2 ? 100 : 0) + (chordAt(n[1]).pcs.includes(mod(P, 12)) ? 10 : 0) + n[0] * 0.1 + n[2] * 0.1;
          copied.forEach((n, i) => { if (n[1] < t0 + 2 * barQ - EPS && (k < 0 || rank(n) > rank(copied[k]))) k = i; });
          if (k >= 0) {
            copied[k][0] = P; copied[k][3] = 0.92;
            // the note after the peak steps back down
            const nx = copied[k + 1];
            if (nx && (P - nx[0] > 3 || nx[0] >= P)) nx[0] = below(P);
          }
        }
        for (const n of copied) { if (st.prev !== null) st.prevInt = n[0] - st.prev; st.prev2 = st.prev; st.prev = n[0]; notes.push(n); }
        const e = endPitch(sec.end, cadCh, st.prev, nextFirst);
        walk(slots[3], 0.75, 1, [[0.75, st.prev], [1, e]], e);
      } else {
        const hasPeak = sec.peakBar !== undefined;
        const start = pick(pentIn(sec.name === 'A' ? T : T + 3, sec.name === 'A' ? T + 5 : T + 7));
        const apex = hasPeak ? P : apexA;
        const apexX = hasPeak ? (sec.peakBar + 0.3) / 4 : 0.4;
        const e = endPitch(sec.end, cadCh, apex - 4, nextFirst);
        const contour = [[0, start], [apexX, apex], [1, e]];
        let forcedAt = null;
        if (hasPeak) {
          const ps = slots[sec.peakBar];
          let best = ps[0];
          for (const s of ps) if (s.d * 2 + s.str > best.d * 2 + best.str) best = s;
          forcedAt = { slot: best, m: P };
        }
        walk(slots[0], 0, 0.25, contour, undefined, forcedAt);
        walk(slots[1], 0.25, 0.5, contour, undefined, forcedAt);
        const motif = notes.slice(startIdx, startIdx + slots[0].length).map(n => n[0]);
        const seq = !sec.noSeq && sequenceBar(motif, slots[2]);
        if (seq) seq.forEach((m, i) => put(slots[2][i], m));
        else walk(slots[2], 0.5, 0.75, contour, undefined, forcedAt);
        walk(slots[3], 0.75, 1, contour, e, forcedAt);
      }
      secNotes[si] = notes.slice(startIdx);
    });
    return notes.map(n => [n[0], r6(n[1]), r6(n[2]), n[3]]);
  }

  // measured facts about a melody
  function measureMelody(notes, o) {
    const meter = o.meter || '4/4', barQ = METERS[meter].barQ, bars = o.bars, L = bars * barQ;
    const tonic = keyPc(o.key || 'C'), mode = o.mode || 'major';
    const pent = new Set(PENTS[mode].map(x => mod(x + tonic, 12)));
    const n = notes.length;
    const val = { s16: 0, e8: 0, q4: 0, other: 0 };
    let sung = 0, steps = 0, moves = 0, leaps = 0, leapBack = 0, repeats = 0;
    notes.forEach((nt, i) => {
      const d = nt[2];
      if (Math.abs(d - 0.25) < EPS) val.s16++; else if (Math.abs(d - 0.5) < EPS) val.e8++; else if (Math.abs(d - 1) < EPS) val.q4++; else val.other++;
      sung += d;
      if (i > 0) {
        const iv = nt[0] - notes[i - 1][0], a = Math.abs(iv);
        if (a === 0) repeats++; else { moves++; if (a <= 3) steps++; }
        if (a >= 5) {
          leaps++;
          if (i + 1 < n) { const nx = notes[i + 1][0] - nt[0]; if (nx !== 0 && Math.abs(nx) <= 3 && Math.sign(nx) !== Math.sign(iv)) leapBack++; }
        }
      }
    });
    const max = Math.max(...notes.map(x => x[0])), atMax = notes.filter(x => x[0] === max);
    // share of the first four bars' notes that come back, same pitch and rhythm, a whole number of four-bar spans later
    let back = 0;
    const first = notes.filter(x => x[1] < 4 * barQ - EPS);
    for (const f of first) {
      for (let k = 1; k * 4 < bars; k++) {
        const t = f[1] + k * 4 * barQ;
        if (notes.some(x => x[0] === f[0] && Math.abs(x[1] - t) < EPS && Math.abs(x[2] - f[2]) < EPS)) { back++; break; }
      }
    }
    return {
      notes: n,
      pent: n ? notes.filter(x => pent.has(mod(x[0], 12))).length / n : 0,
      values: { s16: val.s16 / n, e8: val.e8 / n, q4: val.q4 / n, other: val.other / n },
      notesPerSec: n / (L * 60 / o.bpm),
      rest: 1 - sung / L,
      steps: moves ? steps / moves : 0,
      repeats: n > 1 ? repeats / (n - 1) : 0,
      leapBack: leaps ? leapBack / leaps : 1,
      leaps,
      firstBack: first.length && bars >= 8 ? back / first.length : null,
      peakUnique: atMax.length === 1,
      peakPos: atMax[0][1] / L,
      endsTonic: n > 0 && mod(notes[n - 1][0], 12) === tonic,
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Harmonize: Viterbi over one chord per bar
  // ---------------------------------------------------------------------------------------------------------------
  const GOOD_MOVES = {
    major: ['I>IV', 'I>V', 'I>vi', 'I>ii', 'ii>V', 'iii>vi', 'iii>IV', 'IV>V', 'IV>I', 'IV>ii', 'V>I', 'V>vi', 'vi>IV', 'vi>ii', 'vi>V'],
    minor: ['i>iv', 'i>VI', 'i>VII', 'i>V', 'i>III', 'iv>V', 'iv>i', 'iv>VII', 'V>i', 'V>VI', 'VI>III', 'VI>VII', 'VI>iv', 'VI>V', 'VII>III', 'VII>i', 'III>VI', 'III>iv', 'III>VII', 'v>i', 'v>VI'],
  };
  function harmonize(notes, key, mode, meter, bars) {
    mode = mode === 'minor' ? 'minor' : 'major';
    const tonic = keyPc(key), barQ = METERS[meter].barQ, names = CHORD_NAMES[mode];
    const infos = names.map(nm => chordInfo(nm, tonic, mode));
    const scale = new Set(SCALES[mode].map(x => mod(x + tonic, 12)));
    const good = new Set(GOOD_MOVES[mode]);
    // local score per bar and chord: chord tones weighted by sounding time and beat strength
    const local = [];
    for (let b = 0; b < bars; b++) {
      const s = b * barQ, e = s + barQ, row = infos.map(() => 0);
      let wsum = 0;
      for (const n of notes) {
        const a = Math.max(s, n[1]), z = Math.min(e, n[1] + n[2]);
        if (z <= a + EPS) continue;
        const onset = n[1] >= s - EPS ? strength(mod(n[1] - s, barQ), meter) : 1.2;   // a tie from the bar before counts as a beat
        const w = (z - a) * (0.5 + onset / 2), pc = mod(n[0], 12);
        wsum += w;
        infos.forEach((c, k) => {
          if (c.pcs.includes(pc)) row[k] += w * (pc === c.root ? 1.15 : 1);
          else row[k] -= w * (scale.has(pc) ? 0.35 : 0.6);
        });
      }
      local.push(wsum > 0 ? row.map(x => x / wsum) : row);
    }
    const T = names.indexOf(TONIC[mode]), V = names.indexOf('V');
    const NEG = -1e9;
    const score = [], from = [];
    for (let b = 0; b < bars; b++) {
      score.push([]); from.push([]);
      for (let k = 0; k < names.length; k++) {
        let base = local[b][k];
        if ((b === 0 || b === bars - 1) && k !== T) base = NEG;
        if (b === bars - 2 && k === V) base += 0.12;            // a dominant before the final tonic
        if (names[k] === 'v') base -= 0.05;                      // the minor v only when the tune asks for it
        if (b === 0) { score[b][k] = base; from[b][k] = -1; continue; }
        let best = NEG, arg = 0;
        for (let j = 0; j < names.length; j++) {
          const tr = good.has(names[j] + '>' + names[k]) ? 0.15 : j === k ? -0.04 : 0;
          const v = score[b - 1][j] + tr;
          if (v > best + EPS) { best = v; arg = j; }
        }
        score[b][k] = best + base; from[b][k] = arg;
      }
    }
    let k = T;
    if (bars > 1) { let best = NEG; score[bars - 1].forEach((v, j) => { if (v > best) { best = v; k = j; } }); }
    const out = new Array(bars);
    for (let b = bars - 1; b >= 0; b--) { out[b] = names[k]; k = from[b][k]; }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Song, tracks, templates
  // ---------------------------------------------------------------------------------------------------------------
  function nextId(song) {
    let n = 0;
    for (const t of song.tracks) { const m = /^t(\d+)$/.exec(t.id); if (m) n = Math.max(n, Number(m[1])); }
    return 't' + (n + 1);
  }
  function enterActive(bars, spec) {
    if (spec && spec.phrase) return Array.from({ length: bars }, (_, i) => i % 4 === 0);
    const from = spec && spec.enter ? Math.floor(spec.enter * bars) : 0;
    return Array.from({ length: bars }, (_, i) => i >= from);
  }
  function baseTrack(song, kind, o) {
    return { id: nextId(song), name: o.name || '', kind, vol: o.vol !== undefined ? o.vol : DRUM_VOL, pan: o.pan !== undefined ? o.pan : 0, mute: false, solo: false, active: o.active || enterActive(song.bars, o) };
  }
  function drumTrack(song, o) {
    const g = o.groove ? GROOVES[o.groove] : null;
    const t = baseTrack(song, 'drums', o);
    t.name = o.name || (g ? g.name : '鼓');
    t.rows = o.rows ? clone(o.rows) : clone(g ? g.rows : groovesFor(song.meter)[0].rows);
    t.groove = o.rows ? (o.groove || null) : (g ? g.id : groovesFor(song.meter)[0].id);
    t.edited = !!o.rows;
    t.fill = o.fill || 0;
    return t;
  }
  function partTrack(song, o) {
    const I = INSTRUMENTS[o.inst];
    const t = baseTrack(song, 'part', o);
    t.name = o.name || I.name;
    t.inst = o.inst; t.role = o.role; t.variant = pickVariant(o.role, o.variant, song.meter); t.octave = o.octave || 0;
    if (o.vol === undefined) t.vol = defaultVol(t);
    if (o.pan === undefined) t.pan = defaultPan(t);
    if (o.role === 'double') { const mel = song.tracks.find(x => x.kind === 'melody'); t.of = o.of !== undefined ? o.of : mel ? mel.id : null; }
    return t;
  }
  function melodyTrack(song, o) {
    const I = INSTRUMENTS[o.inst || 'violin'];
    const t = baseTrack(song, 'melody', o);
    t.name = o.name || '旋律';
    t.inst = I.id; t.notes = clone(o.notes || []); t.source = o.source || 'manual';
    if (o.vol === undefined) t.vol = defaultVol(t);
    if (o.pan === undefined) t.pan = defaultPan(t);
    return t;
  }
  function addTrackTo(song, o) {
    const t = o.kind === 'drums' ? drumTrack(song, o) : o.kind === 'melody' ? melodyTrack(song, o) : partTrack(song, o);
    song.tracks.push(t);
    return t;
  }

  function intensityShape(shape, bars, lo, hi) {
    lo = lo === undefined ? 0.45 : lo; hi = hi === undefined ? 0.9 : hi;
    return Array.from({ length: bars }, (_, i) => {
      const x = bars > 1 ? i / (bars - 1) : 1;
      let v;
      if (shape === 'flat') v = (lo + hi) / 2;
      else if (shape === 'rise') v = lo + (hi - lo) * x;
      else if (shape === 'arch') v = x <= 0.7 ? lo + (hi - lo) * x / 0.7 : hi - (hi - lo) * 0.6 * (x - 0.7) / 0.3;
      else { const n = Math.max(1, Math.ceil(bars / 4)); v = lo + (hi - lo) * (n > 1 ? Math.floor(i / 4) / (n - 1) : 1); }
      return r3(v);
    });
  }
  const SHAPES = ['flat', 'rise', 'arch', 'steps'];

  // 一键风格. meters: the meters it can be played in, with its groove and tempo there; the first is its home meter.
  const TEMPLATES = {
    pop: { id: 'pop', name: '流行乐队', about: '流行八拍鼓、八分低音、钢琴八分柱式和弦，后半段加弦乐铺底', intensity: 'steps',
      meters: { '4/4': { groove: 'pop8', bpm: 104 }, '6/8': { groove: 'rock68', bpm: 90 }, '3/4': { groove: 'waltz', bpm: 150 } },
      tracks: [{ kind: 'drums', fill: 4 }, { kind: 'part', inst: 'cb', role: 'bass', variant: ['eighth'] },
        { kind: 'part', inst: 'piano', role: 'chords', variant: ['block8'] },
        { kind: 'part', inst: 'strs', role: 'pad', variant: ['hold'], enter: 0.5 }] },
    epic: { id: 'epic', name: '交响史诗', about: '史诗鼓和定音鼓，弦乐十六分固定音型，圆号铺底，后半段铜管强音和合唱', intensity: 'rise',
      meters: { '4/4': { groove: 'epic', bpm: 92 }, '3/4': { groove: 'bolero', bpm: 96 } },
      tracks: [{ kind: 'drums', fill: 4 }, { kind: 'part', inst: 'cb', role: 'bass', variant: ['long'] },
        { kind: 'part', inst: 'strs', role: 'ostinato', variant: ['s16'] },
        { kind: 'part', inst: 'cello', role: 'ostinato', variant: ['e8'] },
        { kind: 'part', inst: 'hns', role: 'pad', variant: ['hold'], enter: 0.25 },
        { kind: 'part', inst: 'brs', role: 'chords', variant: ['stabs'], enter: 0.5 },
        { kind: 'part', inst: 'tim', role: 'timp', variant: ['down'] },
        { kind: 'part', inst: 'cha', role: 'pad', variant: ['hold'], enter: 0.75 }] },
    waltz: { id: 'waltz', name: '圆舞曲', about: '低音提琴在第一拍，中提琴在二、三拍，大鼓和三角铁打“嘣嚓嚓”，后半段长笛高八度叠旋律', intensity: 'arch',
      meters: { '3/4': { groove: 'orchwaltz', bpm: 162 } },
      tracks: [{ kind: 'drums', fill: 8 }, { kind: 'part', inst: 'cb', role: 'bass', variant: ['waltz'] },
        { kind: 'part', inst: 'strs_va', role: 'chords', variant: ['backbeat'] },
        { kind: 'part', inst: 'hp', role: 'arp', variant: ['up8'], enter: 0.25 },
        { kind: 'part', inst: 'fl', role: 'double', variant: ['same'], octave: 1, enter: 0.5 }] },
    march: { id: 'march', name: '进行曲', about: '大鼓小军鼓，大号一、三拍根五，圆号二、四拍后拍和弦，定音鼓，后半段小号叠旋律', intensity: 'flat',
      meters: { '4/4': { groove: 'march', bpm: 112 } },
      tracks: [{ kind: 'drums', fill: 4 }, { kind: 'part', inst: 'tu', role: 'bass', variant: ['rootfifth'] },
        { kind: 'part', inst: 'hns', role: 'chords', variant: ['backbeat'] },
        { kind: 'part', inst: 'tim', role: 'timp', variant: ['pulse'] },
        { kind: 'part', inst: 'tp', role: 'double', variant: ['same'], enter: 0.5 },
        { kind: 'part', inst: 'gl', role: 'double', variant: ['same'], octave: 1, enter: 0.75 }] },
    jazz: { id: 'jazz', name: '爵士三重奏', about: '摇摆鼓、拨弦行走低音、钢琴切分和弦', intensity: 'flat',
      meters: { '4/4': { groove: 'swing', bpm: 132 } },
      tracks: [{ kind: 'drums', fill: 8 }, { kind: 'part', inst: 'pzz', role: 'bass', variant: ['walking'] },
        { kind: 'part', inst: 'piano', role: 'chords', variant: ['synco'] }] },
    bossa: { id: 'bossa', name: '波萨诺瓦', about: '波萨诺瓦鼓、拨弦根五低音、钢琴切分和弦，后半段弦乐轻铺', intensity: 'flat',
      meters: { '4/4': { groove: 'bossa', bpm: 132 } },
      tracks: [{ kind: 'drums', fill: 8 }, { kind: 'part', inst: 'pzz', role: 'bass', variant: ['rootfifth'] },
        { kind: 'part', inst: 'piano', role: 'chords', variant: ['synco'] },
        { kind: 'part', inst: 'strs', role: 'pad', variant: ['hold'], enter: 0.5 }] },
    film: { id: 'film', name: '电影慢板', about: '没有鼓组：大鼓和定音鼓只在每句开头；弦乐铺底、竖琴分解和弦，后半段大提琴低八度叠旋律和合唱', intensity: 'arch',
      meters: { '4/4': { bpm: 72 }, '3/4': { bpm: 66 }, '6/8': { bpm: 84 } },
      tracks: [{ kind: 'drums', name: '大鼓', phrase: true, rows: 'phrase' },
        { kind: 'part', inst: 'tim', role: 'timp', variant: ['down'], phrase: true },
        { kind: 'part', inst: 'cb', role: 'bass', variant: ['long'] },
        { kind: 'part', inst: 'strs', role: 'pad', variant: ['hold'] },
        { kind: 'part', inst: 'hp', role: 'arp', variant: ['up8', 'arp68'] },
        { kind: 'part', inst: 'cello', role: 'double', variant: ['same'], octave: -1, enter: 0.5 },
        { kind: 'part', inst: 'cho', role: 'pad', variant: ['hold'], enter: 0.5 }] },
    dance: { id: 'dance', name: '舞曲', about: '四踩底鼓、八分低音、钢琴后拍和弦、弦乐十六分音型和管风琴长音', intensity: 'steps',
      meters: { '4/4': { groove: 'fourfloor', bpm: 124 } },
      tracks: [{ kind: 'drums', fill: 8 }, { kind: 'part', inst: 'cb', role: 'bass', variant: ['eighth'] },
        { kind: 'part', inst: 'piano', role: 'chords', variant: ['backbeat'] },
        { kind: 'part', inst: 'strs', role: 'ostinato', variant: ['s16'], enter: 0.25 },
        { kind: 'part', inst: 'org', role: 'pad', variant: ['hold'], enter: 0.5 }] },
  };
  // a bass drum on the first beat only, for parts that mark phrases
  function lowRows(meter, beats) {
    const steps = new Array(METERS[meter].steps).fill(0);
    steps[0] = 0.9;
    if (beats) { if (meter === '4/4') steps[8] = 0.7; if (meter === '6/8') steps[6] = 0.65; }
    return [{ voice: 'obd', steps }];
  }

  // 交响功能: each returns the track specs it adds
  const ORCH = {
    strPad: { id: 'strPad', name: '弦乐铺底', about: '小提琴组三声部长音铺底，大提琴组长音低音', add: () => [
      { kind: 'part', inst: 'strs', role: 'pad', variant: ['hold'] }, { kind: 'part', inst: 'cello', role: 'bass', variant: ['long'] }] },
    strOst: { id: 'strOst', name: '弦乐固定音型', about: '小提琴组十六分固定音型，大提琴组八分音型', add: () => [
      { kind: 'part', inst: 'strs', role: 'ostinato', variant: ['s16'] }, { kind: 'part', inst: 'cello', role: 'ostinato', variant: ['e8'] }] },
    brassStabs: { id: 'brassStabs', name: '铜管强音', about: '铜管齐奏强音和弦，长号低八度加厚', add: () => [
      { kind: 'part', inst: 'brs', role: 'chords', variant: ['stabs'] }, { kind: 'part', inst: 'tb', role: 'chords', variant: ['stabs'], octave: -1 }] },
    wwDouble: { id: 'wwDouble', name: '木管叠旋律', about: '长笛高八度、单簧管同度叠在旋律上', needsMelody: true, add: () => [
      { kind: 'part', inst: 'fl', role: 'double', variant: ['same'], octave: 1 }, { kind: 'part', inst: 'cl', role: 'double', variant: ['same'] }] },
    timpBd: { id: 'timpBd', name: '定音鼓和大鼓', about: '定音鼓强拍根音、每四小节一次滚奏，大鼓在强拍', add: () => [
      { kind: 'part', inst: 'tim', role: 'timp', variant: ['down'] }, { kind: 'drums', name: '大鼓', rows: 'beats' }] },
    choirPad: { id: 'choirPad', name: '合唱铺底', about: '合唱“啊”三声部长音', add: () => [
      { kind: 'part', inst: 'cha', role: 'pad', variant: ['hold'] }] },
    harpArp: { id: 'harpArp', name: '竖琴琶音', about: '竖琴十六分上下行琶音', add: () => [
      { kind: 'part', inst: 'hp', role: 'arp', variant: ['updown16'] }] },
    tutti: { id: 'tutti', name: '全奏', about: '弦乐铺底和固定音型、铜管强音、定音鼓和大鼓、合唱，有旋律时木管叠上', add: (song) => [
      ...ORCH.strPad.add(), ...ORCH.strOst.add(), ...ORCH.brassStabs.add(), ...ORCH.timpBd.add(), ...ORCH.choirPad.add(),
      ...(song.tracks.some(t => t.kind === 'melody') ? ORCH.wwDouble.add() : [])] },
    crescEntry: { id: 'crescEntry', name: '渐强进入', about: '弦乐铺底先进，大提琴音型、铜管强音、定音鼓依次加入，力度一路上升', intensity: 'rise', add: () => [
      { kind: 'part', inst: 'strs', role: 'pad', variant: ['hold'] },
      { kind: 'part', inst: 'cello', role: 'ostinato', variant: ['e8'], enter: 0.25 },
      { kind: 'part', inst: 'brs', role: 'chords', variant: ['stabs'], enter: 0.5 },
      { kind: 'part', inst: 'tim', role: 'timp', variant: ['down'], enter: 0.75 }] },
  };

  function specToTrack(song, spec) {
    const o = Object.assign({}, spec);
    if (o.phrase && o.vol === undefined) o.vol = 1;   // a sound heard once a phrase plays at full track volume
    if (o.kind === 'drums' && (o.rows === 'phrase' || o.rows === 'beats')) {
      o.rows = lowRows(song.meter, o.rows === 'beats'); o.groove = null;
    }
    return addTrackTo(song, o);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Song-level helpers used by dispatch
  // ---------------------------------------------------------------------------------------------------------------
  function lengthQ(song) { return song.bars * METERS[song.meter].barQ; }
  function sortNotes(notes) { notes.sort((a, b) => a[1] - b[1] || a[0] - b[0]); return notes; }
  function cutNotes(notes, L) {
    return notes.filter(n => n[1] < L - EPS).map(n => n.slice());
  }
  function genSeed(source) { const m = /^gen:(.*)$/.exec(source || ''); if (!m) return null; return /^\d+$/.test(m[1]) ? Number(m[1]) : m[1]; }

  function regenGenerated(song) {
    for (const t of song.tracks) {
      if (t.kind !== 'melody') continue;
      const seed = genSeed(t.source);
      if (seed !== null) t.notes = generateMelody({ key: song.key, mode: song.mode, meter: song.meter, bars: song.bars, chords: song.chords, seed, bpm: song.bpm });
    }
  }
  function setBars(song, bars) {
    const L0 = lengthQ(song), L1 = bars * METERS[song.meter].barQ;
    if (L1 > L0) for (const t of song.tracks) {
      if (t.kind !== 'melody') continue;
      const base = t.notes.filter(n => n[1] < L0 - EPS), out = [];
      for (let k = 0; k * L0 < L1 - EPS; k++) for (const n of base) { const tt = r6(n[1] + k * L0); if (tt < L1 - EPS) out.push([n[0], tt].concat(n.slice(2))); }
      t.notes = sortNotes(out);
    }
    song.chords = tile(song.chords, bars);
    song.intensity = tile(song.intensity, bars);
    for (const t of song.tracks) t.active = tile(t.active, bars);
    song.bars = bars;
    const L = lengthQ(song);
    for (const t of song.tracks) if (t.kind === 'melody') t.notes = cutNotes(t.notes, L);
  }
  function setMeter(song, meter) {
    if (meter === song.meter) return;
    song.meter = meter;
    if (meter === '6/8') song.swing = 0;
    const steps = METERS[meter].steps;
    for (const t of song.tracks) {
      if (t.kind === 'drums') {
        const g = t.groove && GROOVES[t.groove];
        if (g && g.meter === meter) { t.rows = clone(g.rows); t.edited = false; }
        else if (t.groove === null) {
          // a hand-made row keeps its downbeat
          for (const r of t.rows) { const s = new Array(steps).fill(0); s[0] = r.steps[0]; r.steps = s; }
        } else { const g2 = groovesFor(meter)[0]; t.rows = clone(g2.rows); t.groove = g2.id; t.edited = false; t.name = g2.name; }
      } else if (t.kind === 'part' && !variantOk(t.role, t.variant, meter)) t.variant = pickVariant(t.role, [], meter);
    }
    regenGenerated(song);
    const L = lengthQ(song);
    for (const t of song.tracks) if (t.kind === 'melody') t.notes = cutNotes(t.notes, L);
  }
  function setKey(song, key) {
    const d = mod(keyPc(key) - keyPc(song.key) + 6, 12) - 6;
    song.key = key;
    for (const t of song.tracks) if (t.kind === 'melody') t.notes.forEach(n => { n[0] = clamp(n[0] + d, 0, 127); });
  }
  function setMode(song, mode) {
    if (mode === song.mode) return;
    const map = MODE_NOTE_MAP[song.mode], tonic = keyPc(song.key);
    song.chords = song.chords.map(c => mapChordMode(c, mode));
    for (const t of song.tracks) if (t.kind === 'melody') t.notes.forEach(n => {
      const rel = mod(n[0] - tonic, 12);
      if (map[rel] !== undefined) n[0] += map[rel] - rel;
    });
    song.mode = mode;
  }
  function firstMelody(song, id) {
    const t = id ? song.tracks.find(x => x.id === id) : song.tracks.find(x => x.kind === 'melody');
    return t && t.kind === 'melody' ? t : null;
  }

  function applyTemplateTo(song, id, keepTempo) {
    const tp = TEMPLATES[id];
    const meter = tp.meters[song.meter] ? song.meter : Object.keys(tp.meters)[0];
    // a generated melody is written again in the new meter; a hand-written one would be cut and shifted
    if (meter !== song.meter && song.tracks.some(t => t.kind === 'melody' && t.notes.length && genSeed(t.source) === null)) {
      throw new Error(`${tp.name}只能用 ${Object.keys(tp.meters).join('、')} 拍，现在的旋律是 ${song.meter} 拍：先换一条旋律，或者清空旋律再用这个风格`);
    }
    setMeter(song, meter);
    const m = tp.meters[meter];
    if (!keepTempo) song.bpm = m.bpm;
    song.swing = m.groove && meter !== '6/8' ? GROOVES[m.groove].swing : 0;
    song.tracks = song.tracks.filter(t => t.kind === 'melody');
    for (const spec of tp.tracks) {
      if (spec.role === 'double' && !song.tracks.some(t => t.kind === 'melody')) continue;
      specToTrack(song, Object.assign({}, spec, spec.kind === 'drums' && !spec.rows ? { groove: m.groove } : {}));
    }
    song.intensity = intensityShape(tp.intensity, song.bars);
  }
  function applyOrchTo(song, id) {
    const o = ORCH[id];
    if (o.needsMelody && !song.tracks.some(t => t.kind === 'melody')) throw new Error('木管叠旋律需要一条旋律轨');
    for (const spec of o.add(song)) specToTrack(song, spec);
    if (o.intensity) song.intensity = intensityShape(o.intensity, song.bars);
  }

  function newSong(opts) {
    opts = opts || {};
    const mode = opts.mode === 'minor' ? 'minor' : 'major';
    const meter = METERS[opts.meter] ? opts.meter : '4/4';
    const bars = BARS.includes(opts.bars) ? opts.bars : 8;
    const key = KEYS.includes(opts.key) ? opts.key : 'C';
    const song = { v: 1, title: opts.title || '未命名', bpm: 104, meter, key, mode, bars, swing: 0,
      chords: progressionChords(defaultProgFor(mode), mode, bars), intensity: new Array(bars).fill(0.7), tracks: [] };
    const seed = opts.seed !== undefined ? opts.seed : 1;
    const tpl = TEMPLATES[opts.template] ? opts.template : 'pop';
    applyTemplateTo(song, tpl, false);
    if (opts.bpm) song.bpm = clamp(Number(opts.bpm), 30, 300);
    const notes = generateMelody({ key, mode, meter: song.meter, bars, chords: song.chords, seed, bpm: song.bpm });
    const mel = melodyTrack(song, { notes, source: 'gen:' + seed, inst: 'violin' });
    song.tracks.unshift(mel);
    for (const t of song.tracks) if (t.kind === 'part' && t.role === 'double' && !t.of) t.of = mel.id;
    // the template ran before the melody existed: add its melody doublings now
    const tp = TEMPLATES[tpl];
    for (const spec of tp.tracks) if (spec.role === 'double') specToTrack(song, spec);
    return song;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------------------------------------------
  const isNum = x => typeof x === 'number' && isFinite(x);
  const isInt = x => Number.isInteger(x);
  const ID_RE = /^[A-Za-z0-9_-]{1,24}$/;
  // a value from the file, short and without markup characters, for a message the user will read
  function shown(x) { const v = typeof x === 'string' ? x : JSON.stringify(x); return String(v === undefined ? '（空）' : v).replace(/[<>&"'`]/g, '').slice(0, 24); }
  // problems with a song, in Simplified Chinese; empty when valid
  function validate(song) {
    const p = [];
    const need = (c, msg) => { if (!c) p.push(msg); };
    if (!song || typeof song !== 'object' || Array.isArray(song)) return ['文件里不是一首歌'];
    need(song.v === 1, '版本 v 要是 1');
    need(typeof song.title === 'string', '标题 title 要是文字');
    need(isNum(song.bpm) && song.bpm >= 30 && song.bpm <= 300, '速度 bpm 要在 30 到 300 之间');
    need(hasKey(METERS, song.meter), `没有这种拍子 ${shown(song.meter)}：只能是 4/4、3/4、6/8`);
    need(KEYS.includes(song.key), `没有这种调 ${shown(song.key)}：只能是 ${KEYS.join(' ')}`);
    need(MODES.includes(song.mode), `大小调 mode 只能是 major 或 minor，现在是 ${shown(song.mode)}`);
    need(BARS.includes(song.bars), '小节数 bars 只能是 4、8、16 或 32');
    need(isNum(song.swing) && song.swing >= 0 && song.swing <= 1, '摇摆 swing 要在 0 到 1 之间');
    if (p.length) return p;
    const L = lengthQ(song), steps = METERS[song.meter].steps, modeName = song.mode === 'major' ? '大调' : '小调';
    need(Array.isArray(song.chords) && song.chords.length === song.bars, `和弦 chords 要每小节一个，共 ${song.bars} 个`);
    if (Array.isArray(song.chords)) song.chords.forEach((c, i) => need(CHORD_NAMES[song.mode].includes(c), `第 ${i + 1} 小节的和弦 ${shown(c)} 不在${modeName}里：可用 ${CHORD_NAMES[song.mode].join(' ')}`));
    need(Array.isArray(song.intensity) && song.intensity.length === song.bars && song.intensity.every(x => isNum(x) && x >= 0 && x <= 1), `力度 intensity 要每小节一个 0 到 1 的数，共 ${song.bars} 个`);
    if (!Array.isArray(song.tracks)) return p.concat('轨道 tracks 要是一个列表');
    const ids = new Set();
    song.tracks.forEach((t, k) => {
      const w = `第 ${k + 1} 轨`;
      if (!t || typeof t !== 'object') { p.push(`${w}：不是一条轨道`); return; }
      if (typeof t.id !== 'string' || !ID_RE.test(t.id)) p.push(`${w}：编号 id 只能用 1 到 24 个英文字母、数字、_ 或 -`);
      else if (ids.has(t.id)) p.push(`${w}：编号 ${t.id} 和前面的轨重复了`);
      ids.add(t.id);
      need(typeof t.name === 'string', `${w}：名字 name 要是文字`);
      need(['drums', 'part', 'melody'].includes(t.kind), `${w}：种类 kind 只能是 drums、part 或 melody`);
      need(isNum(t.vol) && t.vol >= 0 && t.vol <= 1, `${w}：音量 vol 要在 0 到 1 之间`);
      need(isNum(t.pan) && t.pan >= -1 && t.pan <= 1, `${w}：声像 pan 要在 -1 到 1 之间`);
      need(typeof t.mute === 'boolean' && typeof t.solo === 'boolean', `${w}：静音 mute 和独奏 solo 要是 true 或 false`);
      need(Array.isArray(t.active) && t.active.length === song.bars && t.active.every(x => typeof x === 'boolean'), `${w}：开关 active 要每小节一个 true 或 false，共 ${song.bars} 个`);
      if (t.kind === 'drums') {
        need(Array.isArray(t.rows), `${w}：鼓的行 rows 要是一个列表`);
        (Array.isArray(t.rows) ? t.rows : []).forEach((r, i) => {
          need(r && hasKey(DRUM_VOICES, r.voice), `${w}第 ${i + 1} 行：没有这种鼓 ${shown(r && r.voice)}`);
          need(r && Array.isArray(r.steps) && r.steps.length === steps && r.steps.every(v => isNum(v) && v >= 0 && v <= 1), `${w}第 ${i + 1} 行：要有 ${steps} 格，每格 0 到 1`);
        });
        need(t.groove === null || hasKey(GROOVES, t.groove), `${w}：没有这种节奏型 ${shown(t.groove)}`);
        need(typeof t.edited === 'boolean', `${w}：edited 要是 true 或 false`);
        need([0, 4, 8].includes(t.fill), `${w}：加花 fill 只能是 0、4 或 8`);
      } else if (t.kind === 'part') {
        need(hasKey(INSTRUMENTS, t.inst), `${w}：没有这种乐器 ${shown(t.inst)}`);
        need(hasKey(ROLES, t.role), `${w}：没有这种声部功能 ${shown(t.role)}`);
        if (hasKey(ROLES, t.role)) need(variantOk(t.role, t.variant, song.meter), `${w}：${ROLES[t.role].name}没有能在 ${song.meter} 拍用的型 ${shown(t.variant)}`);
        need(isInt(t.octave) && t.octave >= -2 && t.octave <= 2, `${w}：八度 octave 要是 -2 到 2 的整数`);
        if (t.role === 'double') {
          if (t.of !== null && (typeof t.of !== 'string' || !ID_RE.test(t.of))) p.push(`${w}：叠旋律的 of 要是一条轨的编号`);
          else need(t.of === null || song.tracks.some(x => x && x.id === t.of && x.kind === 'melody'), `${w}：叠旋律的 of 要指向一条旋律轨，没有 ${t.of}`);
        }
      } else if (t.kind === 'melody') {
        need(hasKey(INSTRUMENTS, t.inst), `${w}：没有这种乐器 ${shown(t.inst)}`);
        need(typeof t.source === 'string', `${w}：来源 source 要是文字`);
        need(Array.isArray(t.notes) && t.notes.every(n => noteOk(n, L)), `${w}：音符 notes 每个要是 [音高 0–127, 起点 0 到 ${L} 拍之前, 时值大于 0, 力度 0–1 可不给]`);
      }
    });
    return p;
  }
  function noteOk(n, L) {
    return Array.isArray(n) && (n.length === 3 || n.length === 4) && isInt(n[0]) && n[0] >= 0 && n[0] <= 127 &&
      isNum(n[1]) && n[1] >= 0 && n[1] < L - EPS && isNum(n[2]) && n[2] > 0 && n[2] <= 64 && (n.length === 3 || isNum(n[3]) && n[3] >= 0 && n[3] <= 1);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Compile
  // ---------------------------------------------------------------------------------------------------------------
  // keep a note when its bar is on; cut it at the next bar that is off
  function applyActive(notes, active, barQ, bars) {
    const out = [];
    for (const n of notes) {
      const b = Math.floor(n[1] / barQ + EPS);
      if (b >= bars || !active[b]) continue;
      let end = n[1] + n[2];
      for (let k = b + 1; k < bars && k * barQ < end - EPS; k++) if (!active[k]) { end = k * barQ; break; }
      out.push([n[0], n[1], r6(end - n[1]), n[3]]);
    }
    return out;
  }
  // a melody as it sounds: one whole-octave shift for the track into its instrument's range (the shift that leaves
  // the fewest notes outside, nearest 0 on a tie); only notes still outside fold. The stored notes do not change.
  function soundingMelody(tr) {
    const I = INSTRUMENTS[tr.inst], lo = I.range[0], hi = I.range[1];
    let bestK = 0, bestOut = Infinity;
    for (const k of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
      const out = tr.notes.filter(n => n[0] + 12 * k < lo || n[0] + 12 * k > hi).length;
      if (out < bestOut) { bestOut = out; bestK = k; }
    }
    return tr.notes.map(n => { const m = n[0] + 12 * bestK; return [m < lo || m > hi ? fold(m, lo, hi) : m].concat(n.slice(1)); });
  }
  // the notes a part or melody track plays (active applied, velocities before intensity)
  function trackNotes(song, track) {
    const tr = typeof track === 'string' ? song.tracks.find(t => t.id === track) : track;
    if (!tr || tr.kind === 'drums') return [];
    const M = METERS[song.meter], barQ = M.barQ;
    if (tr.kind === 'melody') {
      return applyActive(sortNotes(soundingMelody(tr).map(n => [n[0], n[1], n[2], n[3] !== undefined ? n[3] : DEFAULT_VEL[strength(mod(n[1], barQ), song.meter)]])), tr.active, barQ, song.bars);
    }
    const I = INSTRUMENTS[tr.inst], tonic = keyPc(song.key);
    const x = {
      bars: song.bars, barQ, meter: song.meter, variant: tr.variant, oct: tr.octave, lo: I.range[0], hi: I.range[1],
      chords: song.chords.map(c => chordInfo(c, tonic, song.mode)), active: tr.active, tonic, mode: song.mode,
      scale: new Set(SCALES[song.mode].map(s => mod(s + tonic, 12))),
      melody: tr.role === 'double' ? (() => { const m = song.tracks.find(t => t.id === tr.of && t.kind === 'melody'); return m ? soundingMelody(m) : []; })() : null,
    };
    let notes = ROLE_GEN[tr.role](x).map(n => [fold(n[0], x.lo, x.hi), r6(n[1]), r6(n[2]), n[3]]);
    notes = cleanSamePitch(notes.filter(n => n[2] > EPS && n[1] < song.bars * barQ - EPS));
    return applyActive(notes, tr.active, barQ, song.bars);
  }
  function drumKit(tr) {
    const g = tr.groove && GROOVES[tr.groove];
    if (g) return g.kit;
    return tr.rows.some(r => DRUM_VOICES[r.voice] && DRUM_VOICES[r.voice].kit === 'kit') ? 'kit' : 'orch';
  }
  // the fill zone: the last beat (fill 4) or last half bar (fill 8) of the bar before every Nth downbeat
  function fillZone(meter, fill) {
    const steps = METERS[meter].steps;
    if (meter === '4/4') return fill === 8 ? [8, 16] : [12, 16];
    if (meter === '3/4') return fill === 8 ? [6, 12] : [8, 12];
    return fill === 8 ? [6, 12] : [8, steps];
  }
  // drum hits of a track: [{ t, voice, v }]
  function drumHits(song, tr) {
    const M = METERS[song.meter], barQ = M.barQ, hits = [], kit = drumKit(tr);
    for (let b = 0; b < song.bars; b++) {
      if (!tr.active[b]) continue;
      const isFill = tr.fill > 0 && (b + 1) % tr.fill === 0;
      const [z0, z1] = isFill ? fillZone(song.meter, tr.fill) : [M.steps, M.steps];
      for (const r of tr.rows) {
        const low = DRUM_VOICES[r.voice] && DRUM_VOICES[r.voice].low;
        r.steps.forEach((v, s) => { if (v > 0 && (s < z0 || s >= z1 || low)) hits.push({ t: b * barQ + s * 0.25, voice: r.voice, v }); });
      }
      if (isFill) {
        const L = z1 - z0;
        for (let j = 0; j < L; j++) {
          const f = j / L, s = z0 + j;
          const voice = kit === 'kit' ? (f < 0.25 ? 'snare' : f < 0.5 ? 'tomH' : f < 0.75 ? 'tomM' : 'tomL') : 'osn';
          const v = kit === 'kit' ? 0.62 + 0.3 * f + (j % 2 ? 0 : 0.06) : 0.36 + 0.6 * f;
          hits.push({ t: b * barQ + s * 0.25, voice, v: r3(Math.min(1, v)) });
        }
        if (b + 1 < song.bars && tr.active[b + 1]) hits.push({ t: (b + 1) * barQ, voice: kit === 'kit' ? 'crash' : 'ocr', v: 0.86 });
      }
    }
    return hits;
  }
  function swingT(x, swing) { const f = x - Math.floor(x); return Math.abs(f - 0.5) < EPS ? x + swing / 6 : x; }

  function compile(song) {
    const M = METERS[song.meter], barQ = M.barQ, L = lengthQ(song);
    const sw = song.meter === '6/8' ? 0 : song.swing || 0;
    const anySolo = song.tracks.some(t => t.solo);
    const factor = t => 0.55 + 0.6 * song.intensity[Math.min(song.bars - 1, Math.floor(t / barQ + EPS))];
    const ev = [];
    song.tracks.forEach((tr, ti) => {
      if (tr.mute || anySolo && !tr.solo) return;
      if (tr.kind === 'drums') {
        for (const h of drumHits(song, tr)) if (h.t < L - EPS) ev.push({ k: ti, e: { t: r6(swingT(h.t, sw)), d: 0, tr: tr.id, inst: h.voice, m: null, v: r3(clamp(h.v * factor(h.t), 0, 1)) } });
      } else {
        for (const n of trackNotes(song, tr)) {
          if (n[1] >= L - EPS) continue;
          const t = swingT(n[1], sw), e = swingT(n[1] + n[2], sw);
          ev.push({ k: ti, e: { t: r6(t), d: r6(e - t), tr: tr.id, inst: tr.inst, m: n[0], v: r3(clamp(n[3] * factor(n[1]), 0, 1)) } });
        }
      }
    });
    ev.sort((a, b) => a.e.t - b.e.t || a.k - b.k || (a.e.m === null ? -1 : a.e.m) - (b.e.m === null ? -1 : b.e.m));
    return { events: ev.map(x => x.e), lengthQ: L, barQ, stepsPerBar: M.steps };
  }

  // every instrument and drum voice a song can sound, for preloading
  function usedIds(song) {
    const s = new Set();
    for (const t of song.tracks) {
      if (t.kind === 'drums') {
        t.rows.forEach(r => s.add(r.voice));
        if (t.fill) (drumKit(t) === 'kit' ? ['snare', 'tomH', 'tomM', 'tomL', 'crash'] : ['osn', 'ocr']).forEach(v => s.add(v));
      } else s.add(t.inst);
    }
    return [...s];
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Dispatch
  // ---------------------------------------------------------------------------------------------------------------
  // field types: 'int a..b', 'num a..b', 'str', 'bool', 'enum:a|b', plus a description; '?' before the type = optional
  const OPS_DOC = {
    setMeta: { doc: '改歌曲的基本信息。至少给一个字段。改调会移动旋律，改大小调会把和弦和旋律按级数换过去，改拍子会重新套用鼓的节奏型，改小节数会平铺或截断和弦、力度和每轨的开关；小节变多时旋律从头重复填满，变少时截断',
      fields: { title: '?str 标题，最多 80 字符', bpm: '?num 30..300 每分钟四分音符数（6/8 显示附点四分 = bpm×2/3）', meter: '?enum:4/4|3/4|6/8', key: '?enum:' + KEYS.join('|'), mode: '?enum:major|minor', bars: '?enum:4|8|16|32', swing: '?num 0..1 摇摆：反拍八分后移 swing/6 拍，6/8 不用' } },
    setChord: { doc: '改一个小节的和弦', fields: { bar: 'int 0..bars-1 小节序号，从 0 开始', chord: 'str 罗马数字。大调 I ii iii IV V vi，小调 i III iv v V VI VII' } },
    setChords: { doc: '一次给出所有小节的和弦', fields: { chords: 'array 每小节一个罗马数字，长度等于 bars' } },
    applyProgression: { doc: '套用和弦进行，平铺或截断到小节数', fields: { id: 'enum:' + Object.keys(PROGRESSIONS).join('|') } },
    setIntensity: { doc: '改一个小节的力度（音符力度乘以 0.55 + 0.6 × 力度）', fields: { bar: 'int 0..bars-1', value: 'num 0..1' } },
    applyIntensity: { doc: '整首的力度走向', fields: { shape: 'enum:' + SHAPES.join('|') + ' 平、渐强、拱形、阶梯', lo: '?num 0..1 默认 0.45', hi: '?num 0..1 默认 0.9' } },
    addTrack: { doc: '加一轨，放在最后，id 自动给。不给 vol 就按声部功能给默认音量（旋律最响，低音、内声部、铺底依次轻一些），不给 pan 就按乐器座位收窄', fields: { kind: 'enum:drums|part|melody', inst: '?str 乐器 id（part、melody 必填）', role: '?str 声部功能（part 必填）', variant: '?str 型（不给就用第一个能用的）', octave: '?int -2..2', name: '?str 最多 40 字符', vol: '?num 0..1', pan: '?num -1..1', groove: '?str 鼓的节奏型 id（drums）', fill: '?enum:0|4|8 加花（drums）', of: '?str 叠哪条旋律（role double）', notes: '?array 旋律音符（melody）' } },
    removeTrack: { doc: '删掉一轨', fields: { id: 'str 轨 id' } },
    updateTrack: { doc: '改一轨的设置。只改给出的字段', fields: { id: 'str', name: '?str 最多 40 字符', vol: '?num 0..1', pan: '?num -1..1', mute: '?bool', solo: '?bool', inst: '?str', role: '?str', variant: '?str', octave: '?int -2..2', of: '?str', fill: '?enum:0|4|8', active: '?array 每小节一个开关' } },
    moveTrack: { doc: '把一轨挪到第 to 位', fields: { id: 'str', to: 'int 0..tracks-1' } },
    toggleActive: { doc: '一轨在一个小节里开或关', fields: { id: 'str', bar: 'int 0..bars-1', value: '?bool 不给就反转' } },
    setGroove: { doc: '鼓轨套用节奏型（同时把歌曲的摇摆设成节奏型的摇摆）', fields: { id: 'str 鼓轨 id', groove: 'str 节奏型 id，拍子要和歌曲一致', tempo: '?bool 同时用节奏型的速度' } },
    setStep: { doc: '鼓轨一行的一格', fields: { id: 'str', row: 'int 行序号', step: 'int 0..stepsPerBar-1', v: 'num 0..1，0 = 不打' } },
    addDrumRow: { doc: '鼓轨加一行鼓件', fields: { id: 'str', voice: 'str 鼓件 id' } },
    removeDrumRow: { doc: '鼓轨删一行', fields: { id: 'str', row: 'int' } },
    setFill: { doc: '每 N 小节最后一小节加花，下一小节第一拍加镲', fields: { id: 'str', fill: 'enum:0|4|8' } },
    setNotes: { doc: '整条旋律换成给出的音符', fields: { id: 'str 旋律轨 id', notes: 'array [[音高, 起点Q, 时值Q, 力度?], ...]' } },
    addNote: { doc: '旋律加一个音', fields: { id: 'str', note: 'array [音高, 起点Q, 时值Q, 力度?]' } },
    removeNote: { doc: '旋律删一个音：给序号，或给起点和音高', fields: { id: 'str', index: '?int', t: '?num', m: '?int' } },
    generateMelody: { doc: '按规则生成一条旋律（用歌曲的调、拍子、和弦和速度）', fields: { seed: '?int|str 非负整数或 1 到 40 字符的字符串，同一个种子同一条旋律', id: '?str 旋律轨 id' } },
    harmonize: { doc: '按旋律自动配和弦（首尾是主和弦）', fields: { id: '?str 旋律轨 id' } },
    applyTemplate: { doc: '一键风格：换掉除旋律以外的所有轨，设速度、摇摆、力度走向。拍子不合时换到它的拍子（按规则生成的旋律会按新拍子重写；手写的旋律不能换拍子，这时报错）', fields: { id: 'enum:' + Object.keys(TEMPLATES).join('|'), keepTempo: '?bool' } },
    applyOrch: { doc: '交响功能：加几轨，保留已有的', fields: { id: 'enum:' + Object.keys(ORCH).join('|') } },
    transpose: { doc: '整首移调（调号和旋律一起移）', fields: { semitones: 'int -12..12' } },
  };

  function fail(msg) { throw new Error(msg); }
  const req = (c, msg) => { if (!c) fail(msg); };
  function getTrack(song, id, kind) {
    const t = song.tracks.find(x => x.id === id);
    req(t, 'no track ' + id);
    if (kind) req(t.kind === kind, `track ${id} is not a ${kind} track`);
    return t;
  }
  const num = (x, lo, hi, name) => { req(isNum(x) && x >= lo && x <= hi, `${name} must be a number ${lo}..${hi}`); return x; };
  const int = (x, lo, hi, name) => { req(isInt(x) && x >= lo && x <= hi, `${name} must be an integer ${lo}..${hi}`); return x; };
  function cleanNote(n, L) {
    req(noteOk(n, L), 'bad note ' + JSON.stringify(n));
    return n.length === 4 ? [n[0], r6(n[1]), r6(n[2]), r3(n[3])] : [n[0], r6(n[1]), r6(n[2])];
  }

  const OPS = {
    setMeta(s, o) {
      const keys = Object.keys(o).filter(k => k !== 'op');
      req(keys.length > 0, 'setMeta needs at least one field');
      if ('title' in o) { req(typeof o.title === 'string' && o.title.length <= 80, 'title must be a string up to 80'); s.title = o.title; }
      if ('bpm' in o) s.bpm = r3(num(o.bpm, 30, 300, 'bpm'));
      if ('swing' in o) s.swing = r3(num(o.swing, 0, 1, 'swing'));
      if ('key' in o) { req(KEYS.includes(o.key), 'unknown key ' + o.key); setKey(s, o.key); }
      if ('mode' in o) { req(MODES.includes(o.mode), 'unknown mode ' + o.mode); setMode(s, o.mode); }
      if ('bars' in o) { req(BARS.includes(o.bars), 'bars must be 4, 8, 16 or 32'); setBars(s, o.bars); }
      if ('meter' in o) { req(hasKey(METERS, o.meter), 'unknown meter ' + o.meter); setMeter(s, o.meter); }
    },
    setChord(s, o) { int(o.bar, 0, s.bars - 1, 'bar'); req(CHORD_NAMES[s.mode].includes(o.chord), `chord ${o.chord} is not in ${s.mode}`); s.chords[o.bar] = o.chord; },
    setChords(s, o) {
      req(Array.isArray(o.chords) && o.chords.length === s.bars, 'chords needs one per bar');
      o.chords.forEach(c => req(CHORD_NAMES[s.mode].includes(c), `chord ${c} is not in ${s.mode}`));
      s.chords = o.chords.slice();
    },
    applyProgression(s, o) { req(hasKey(PROGRESSIONS, o.id), 'unknown progression ' + o.id); s.chords = progressionChords(o.id, s.mode, s.bars); },
    setIntensity(s, o) { int(o.bar, 0, s.bars - 1, 'bar'); s.intensity[o.bar] = r3(num(o.value, 0, 1, 'value')); },
    applyIntensity(s, o) {
      req(SHAPES.includes(o.shape), 'shape must be one of ' + SHAPES.join(', '));
      if ('lo' in o) num(o.lo, 0, 1, 'lo'); if ('hi' in o) num(o.hi, 0, 1, 'hi');
      s.intensity = intensityShape(o.shape, s.bars, o.lo, o.hi);
    },
    addTrack(s, o) {
      req(['drums', 'part', 'melody'].includes(o.kind), 'kind must be drums, part or melody');
      const spec = { kind: o.kind };
      for (const k of ['name', 'vol', 'pan', 'octave', 'fill', 'of']) if (k in o) spec[k] = o[k];
      if ('vol' in o) num(o.vol, 0, 1, 'vol');
      if ('pan' in o) num(o.pan, -1, 1, 'pan');
      if ('name' in o) req(typeof o.name === 'string' && o.name.length <= 40, 'name must be a string up to 40');
      if (o.kind === 'drums') {
        if ('groove' in o) req(hasKey(GROOVES, o.groove), 'unknown groove ' + o.groove);
        const g = o.groove !== undefined ? GROOVES[o.groove] : groovesFor(s.meter)[0];
        req(g && g.meter === s.meter, `groove ${o.groove} does not exist in ${s.meter}`);
        spec.groove = g.id;
        if ('fill' in o) req([0, 4, 8].includes(o.fill), 'fill must be 0, 4 or 8');
        for (const k of ['inst', 'role', 'variant', 'octave', 'of', 'notes']) req(!(k in o), `${k} is not for drum tracks`);
      } else {
        req(hasKey(INSTRUMENTS, o.inst), 'unknown instrument ' + o.inst);
        spec.inst = o.inst;
        req(!('groove' in o) && !('fill' in o), 'groove and fill are for drum tracks');
        if (o.kind === 'part') {
          req(hasKey(ROLES, o.role), 'unknown role ' + o.role);
          spec.role = o.role;
          if ('variant' in o) { req(variantOk(o.role, o.variant, s.meter), `variant ${o.variant} not available for ${o.role} in ${s.meter}`); spec.variant = o.variant; }
          if ('octave' in o) int(o.octave, -2, 2, 'octave');
          if ('of' in o) { req(o.role === 'double', 'of is for role double'); getTrack(s, o.of, 'melody'); }
          req(!('notes' in o), 'notes are for melody tracks');
        } else {
          req(!('role' in o) && !('variant' in o) && !('of' in o) && !('octave' in o), 'role, variant, octave and of are for part tracks');
          const L = lengthQ(s);
          if ('notes' in o) { req(Array.isArray(o.notes), 'notes must be an array'); spec.notes = sortNotes(o.notes.map(n => cleanNote(n, L))); }
        }
      }
      addTrackTo(s, spec);
    },
    removeTrack(s, o) {
      const t = getTrack(s, o.id);
      s.tracks = s.tracks.filter(x => x !== t);
      const mel = s.tracks.find(x => x.kind === 'melody');
      for (const x of s.tracks) if (x.kind === 'part' && x.role === 'double' && x.of === t.id) x.of = mel ? mel.id : null;
    },
    updateTrack(s, o) {
      const t = getTrack(s, o.id);
      const keys = Object.keys(o).filter(k => k !== 'op' && k !== 'id');
      req(keys.length > 0, 'updateTrack needs a field to change');
      const volWasDefault = Math.abs(t.vol - defaultVol(t)) < EPS, panWasDefault = Math.abs(t.pan - defaultPan(t)) < EPS;
      if ('name' in o) { req(typeof o.name === 'string' && o.name.length <= 40, 'name must be a string up to 40'); t.name = o.name; }
      if ('vol' in o) t.vol = r3(num(o.vol, 0, 1, 'vol'));
      if ('pan' in o) t.pan = r3(num(o.pan, -1, 1, 'pan'));
      if ('mute' in o) { req(typeof o.mute === 'boolean', 'mute must be a boolean'); t.mute = o.mute; }
      if ('solo' in o) { req(typeof o.solo === 'boolean', 'solo must be a boolean'); t.solo = o.solo; }
      if ('active' in o) { req(Array.isArray(o.active) && o.active.length === s.bars && o.active.every(x => typeof x === 'boolean'), 'active needs one boolean per bar'); t.active = o.active.slice(); }
      if ('fill' in o) { req(t.kind === 'drums', 'fill is for drum tracks'); req([0, 4, 8].includes(o.fill), 'fill must be 0, 4 or 8'); t.fill = o.fill; }
      if ('inst' in o) {
        req(t.kind !== 'drums', 'drum tracks have no instrument');
        req(hasKey(INSTRUMENTS, o.inst), 'unknown instrument ' + o.inst);
        const old = INSTRUMENTS[t.inst];
        if (!('name' in o) && old && t.name === old.name) t.name = INSTRUMENTS[o.inst].name;
        t.inst = o.inst;
      }
      if ('role' in o || 'variant' in o || 'octave' in o || 'of' in o) req(t.kind === 'part', 'role, variant, octave and of are for part tracks');
      if ('role' in o) {
        req(hasKey(ROLES, o.role), 'unknown role ' + o.role);
        t.role = o.role;
        if (!('variant' in o) && !variantOk(t.role, t.variant, s.meter)) t.variant = pickVariant(t.role, [], s.meter);
        if (t.role === 'double') { if (!('of' in o)) { const mel = s.tracks.find(x => x.kind === 'melody'); t.of = mel ? mel.id : null; } }
        else delete t.of;
      }
      if ('variant' in o) { req(variantOk(t.role, o.variant, s.meter), `variant ${o.variant} not available for ${t.role} in ${s.meter}`); t.variant = o.variant; }
      if ('octave' in o) t.octave = int(o.octave, -2, 2, 'octave');
      if ('of' in o) { req(t.role === 'double', 'of is for role double'); getTrack(s, o.of, 'melody'); t.of = o.of; }
      if (t.kind !== 'drums' && ('inst' in o || 'role' in o || 'variant' in o)) {
        if (!('vol' in o) && volWasDefault) t.vol = defaultVol(t);
        if (!('pan' in o) && panWasDefault) t.pan = defaultPan(t);
      }
    },
    moveTrack(s, o) {
      const t = getTrack(s, o.id); int(o.to, 0, s.tracks.length - 1, 'to');
      s.tracks = s.tracks.filter(x => x !== t); s.tracks.splice(o.to, 0, t);
    },
    toggleActive(s, o) {
      const t = getTrack(s, o.id); int(o.bar, 0, s.bars - 1, 'bar');
      if ('value' in o) req(typeof o.value === 'boolean', 'value must be a boolean');
      t.active[o.bar] = 'value' in o ? o.value : !t.active[o.bar];
    },
    setGroove(s, o) {
      const t = getTrack(s, o.id, 'drums'), g = GROOVES[o.groove];
      req(hasKey(GROOVES, o.groove), 'unknown groove ' + o.groove); req(g.meter === s.meter, `groove ${g.id} is ${g.meter}, the song is ${s.meter}`);
      if ('tempo' in o) req(typeof o.tempo === 'boolean', 'tempo must be a boolean');
      const named = !t.groove || (GROOVES[t.groove] && t.name === GROOVES[t.groove].name) || t.name === '鼓';
      t.rows = clone(g.rows); t.groove = g.id; t.edited = false;
      if (named) t.name = g.name;
      if (s.meter !== '6/8') s.swing = g.swing;
      if (o.tempo) s.bpm = g.bpm;
    },
    setStep(s, o) {
      const t = getTrack(s, o.id, 'drums');
      int(o.row, 0, t.rows.length - 1, 'row'); int(o.step, 0, METERS[s.meter].steps - 1, 'step');
      t.rows[o.row].steps[o.step] = r3(num(o.v, 0, 1, 'v')); t.edited = true;
    },
    addDrumRow(s, o) {
      const t = getTrack(s, o.id, 'drums');
      req(hasKey(DRUM_VOICES, o.voice), 'unknown drum voice ' + o.voice);
      req(!t.rows.some(r => r.voice === o.voice), `track ${t.id} already has a ${o.voice} row`);
      t.rows.push({ voice: o.voice, steps: new Array(METERS[s.meter].steps).fill(0) }); t.edited = true;
    },
    removeDrumRow(s, o) { const t = getTrack(s, o.id, 'drums'); int(o.row, 0, t.rows.length - 1, 'row'); t.rows.splice(o.row, 1); t.edited = true; },
    setFill(s, o) { const t = getTrack(s, o.id, 'drums'); req([0, 4, 8].includes(o.fill), 'fill must be 0, 4 or 8'); t.fill = o.fill; },
    setNotes(s, o) {
      const t = getTrack(s, o.id, 'melody'); req(Array.isArray(o.notes), 'notes must be an array');
      t.notes = sortNotes(o.notes.map(n => cleanNote(n, lengthQ(s)))); t.source = 'manual';
    },
    addNote(s, o) { const t = getTrack(s, o.id, 'melody'); t.notes = sortNotes(t.notes.concat([cleanNote(o.note, lengthQ(s))])); t.source = 'manual'; },
    removeNote(s, o) {
      const t = getTrack(s, o.id, 'melody');
      let i;
      if ('index' in o) { req(!('t' in o) && !('m' in o), 'give index, or t and m'); i = int(o.index, 0, t.notes.length - 1, 'index'); }
      else { req(isNum(o.t) && isInt(o.m), 'give index, or t and m'); i = t.notes.findIndex(n => Math.abs(n[1] - o.t) < EPS && n[0] === o.m); req(i >= 0, `no note ${o.m} at ${o.t}`); }
      t.notes.splice(i, 1); t.source = 'manual';
    },
    generateMelody(s, o) {
      let t = 'id' in o ? getTrack(s, o.id, 'melody') : firstMelody(s);
      if (!t) t = addTrackTo(s, { kind: 'melody', inst: 'violin' });
      let seed = o.seed;
      if (seed === undefined) { const old = genSeed(t.source); seed = typeof old === 'number' ? old + 1 : 1; }
      req(isInt(seed) && seed >= 0 || typeof seed === 'string' && seed.length > 0 && seed.length <= 40, 'seed must be a whole number or a short string');
      t.notes = generateMelody({ key: s.key, mode: s.mode, meter: s.meter, bars: s.bars, chords: s.chords, seed, bpm: s.bpm });
      t.source = 'gen:' + seed;
      if (t.name === '' || /^旋律|^mel/.test(t.name)) t.name = '旋律';
    },
    harmonize(s, o) {
      const t = 'id' in o ? getTrack(s, o.id, 'melody') : firstMelody(s);
      req(t, 'no melody track to harmonize');
      s.chords = harmonize(t.notes, s.key, s.mode, s.meter, s.bars);
    },
    applyTemplate(s, o) {
      req(hasKey(TEMPLATES, o.id), 'unknown template ' + o.id);
      if ('keepTempo' in o) req(typeof o.keepTempo === 'boolean', 'keepTempo must be a boolean');
      applyTemplateTo(s, o.id, !!o.keepTempo);
    },
    applyOrch(s, o) { req(hasKey(ORCH, o.id), 'unknown orchestral preset ' + o.id); applyOrchTo(s, o.id); },
    transpose(s, o) {
      int(o.semitones, -12, 12, 'semitones');
      s.key = keyName(keyPc(s.key) + o.semitones);
      for (const t of s.tracks) if (t.kind === 'melody') t.notes.forEach(n => { n[0] = clamp(n[0] + o.semitones, 0, 127); });
    },
  };

  function dispatch(song, op) {
    if (!op || typeof op !== 'object' || typeof op.op !== 'string') fail('an op is an object with a string "op"');
    if (!hasKey(OPS, op.op)) fail('unknown op: ' + op.op);
    for (const k of Object.keys(op)) if (k !== 'op' && !hasKey(OPS_DOC[op.op].fields, k)) fail(`${op.op}: unknown field "${k}"`);
    for (const [k, spec] of Object.entries(OPS_DOC[op.op].fields)) if (spec[0] !== '?' && !hasKey(op, k)) fail(`${op.op}: missing field "${k}"`);
    const s = clone(song);
    OPS[op.op](s, clone(op));
    const problems = validate(s);
    if (problems.length) fail(`${op.op} gave an invalid song: ${problems.slice(0, 3).join('; ')}`);
    return s;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Describe
  // ---------------------------------------------------------------------------------------------------------------
  function describe(song) {
    const lines = [];
    const M = METERS[song.meter];
    lines.push(`歌曲「${song.title}」 ${song.key} ${song.mode === 'major' ? '大调' : '小调'} ${song.meter} ♩=${song.bpm}${song.meter === '6/8' ? `（附点四分 ${r3(song.bpm * 2 / 3)}）` : ''} ${song.bars} 小节 摇摆 ${song.swing}`);
    lines.push('和弦: ' + song.chords.map((c, i) => `${i}:${c}`).join(' '));
    lines.push('力度: ' + song.intensity.join(' '));
    lines.push(`轨道（${song.tracks.length}，开关一格一小节，■ 开 □ 关）:`);
    for (const t of song.tracks) {
      const act = t.active.map(a => (a ? '■' : '□')).join('');
      const flags = (t.mute ? ' 静音' : '') + (t.solo ? ' 独奏' : '');
      let what;
      if (t.kind === 'drums') {
        const g = t.groove && GROOVES[t.groove];
        what = `鼓 节奏型 ${t.groove || '自定义'}${g ? `(${g.name})` : ''}${t.edited ? ' 已改' : ''} 加花 ${t.fill} 行: ` +
          t.rows.map((r, i) => `${i}:${r.voice} ` + r.steps.map(v => (v === 0 ? '.' : String(Math.max(1, Math.round(v * 9))))).join('')).join(' | ');
      } else if (t.kind === 'part') {
        what = `${t.inst} ${t.role}/${t.variant} 八度 ${t.octave}${t.role === 'double' ? ' 叠 ' + t.of : ''}`;
      } else {
        what = `旋律 ${t.inst} 来源 ${t.source} ${t.notes.length} 个音`;
      }
      lines.push(`- ${t.id} 「${t.name}」 ${what} 音量 ${t.vol} 声像 ${t.pan}${flags} ${act}`);
    }
    lines.push(`每小节 ${M.barQ} 拍（Q），${M.steps} 格`);
    return lines.join('\n');
  }

  const api = {
    METERS, BARS, KEYS, MODES, SCALES, PENTS, CHORD_NAMES, FAMILIES,
    INSTRUMENTS, DRUM_VOICES, GROOVES, ROLES, PROGRESSIONS, TEMPLATES, ORCH, OPS_DOC, MEL_CELLS,
    newSong, validate, compile, dispatch, harmonize, generateMelody, describe,
    measureMelody, trackNotes, defaultVol, defaultPan, ROLE_BALANCE, soundingMelody, drumHits, usedIds, chordTones, chordInfo, keyPc, strength, groovesFor, variantsFor,
    stepsPerBar: meter => METERS[meter].steps, barQ: meter => METERS[meter].barQ, lengthQ,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.StudioCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
