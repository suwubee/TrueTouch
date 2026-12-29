"""Regression checks. All inputs are algorithmic fixtures or new generated data."""
import json
from pathlib import Path
import random
import shutil
import subprocess
import sys
import unittest

from lab import core, laws, measure, melody
from lab.api import PRESETS, analyse, compare, flatten, generate, studio_ops

ROOT = Path(__file__).resolve().parents[1]


def fixture(bars, **overrides):
    result = dict(mode="major", meter="4/4", root=60, bpm=120, bars=bars)
    result.update(overrides)
    return result


class Analysis(unittest.TestCase):
    def test_transposed_phrases_and_overlap(self):
        notes = [dict(m=40 + i, on=i, dur=1) for i in range(12)]
        best = core.find_best(notes, 4, 4)
        self.assertEqual(best["starts"], [0, 4, 8])
        self.assertEqual(best["cover"], 12)
        self.assertIsNone(core.find_best(notes[:7], 4, 4))
        self.assertIsNone(core.find_best([dict(n, m=60) for n in notes], 4, 4))

    def test_views(self):
        notes = [dict(m=40 + i, on=i*i, dur=1) for i in range(12)]
        self.assertIsNone(core.find_best(notes, 4, 4))
        self.assertEqual(core.find_best(notes, 4, 4, view="pitch")["count"], 3)
        shuffled = core.shuffled(notes, random.Random(5))
        self.assertCountEqual((n["m"] for n in notes), (n["m"] for n in shuffled))

    def test_rests_and_pickup(self):
        t = fixture([[[1, 0]], [[2, None], [2, -1]]], pickup=True)
        a = flatten(t)
        self.assertEqual(a["lengthQ"], 5)
        self.assertEqual([n["on"] for n in a["notes"]], [0, 3])
        self.assertEqual([n["pos"] for n in a["notes"]], [3, 2])
        self.assertEqual([n["m"] for n in a["notes"]], [60, 59])
        self.assertAlmostEqual(analyse(t)["rhythm"]["rest"], 0.4)

    def test_short_and_silent(self):
        for offset in (None, 0):
            t = fixture([[[4, offset]]])
            result = analyse(t)
            self.assertIsNone(result["line"])
            self.assertIsNone(compare(t, t)["time_distance"])
            json.dumps(result, allow_nan=False)

    def test_transposition_and_tempo(self):
        t = fixture([[[1, 0]] * 4] * 2)
        self.assertEqual(compare(t, dict(t, root=63)),
                         dict(bar_jaccard=1, interval_jaccard=1, time_distance=0))
        self.assertEqual(compare(t, dict(t, bpm=60))["time_distance"], 1)
        self.assertEqual(analyse(t)["rhythm"]["nps"], 2)

    def test_registers(self):
        notes = [dict(bar=0, on=0, dur=1, m=x) for x in range(55, 66)]
        self.assertEqual(measure.skyline(notes)[0]["m"], 65)
        self.assertEqual(measure.lowline(notes)[0]["m"], 55)
        self.assertEqual(measure.analyse(notes)["spanMax"], 10)

    def test_metre_and_chords(self):
        self.assertEqual(laws.bar_quarters("6/8"), 3)
        self.assertEqual(laws.beat_unit("6/8"), 1.5)
        self.assertEqual(laws.metric_weight(1.5, "6/8"), 2)
        self.assertEqual(laws.chord_tones("V7/V", "major"), [2, 6, 9, 0])
        self.assertIsNone(laws.chord_tones("?", "minor"))

    def test_bad_input(self):
        for bar in ([], [[5, 0]], [[-1, 0]], [[4, 100]], [[4, True]],
                    [[float("nan"), 0]], [[4]], [[4, 0, 1]]):
            with self.subTest(bar=bar), self.assertRaises(ValueError):
                analyse(fixture([bar]))


class Generation(unittest.TestCase):
    def test_style_invariants(self):
        for key, group in PRESETS.items():
            with self.subTest(style=key):
                q = laws.bar_quarters(group["meter"])
                for role in ("basic", "contrast", "cad"):
                    for candidate in group[role]:
                        self.assertTrue(all(sum(bar) == q for bar in candidate))
                self.assertTrue(all(sum(b) == q for b in group["frag"]))
                self.assertTrue(all(len(p) == group["bars"] for p in group["plans"]))
                t = generate(key, seed=17, tries=8)
                self.assertEqual(len(t["bars"]), group["bars"])
                self.assertEqual(t["bars"][-1][-1][1] % 12, 0)
                json.dumps(analyse(t), allow_nan=False)

    def test_repeatability_and_exclusion(self):
        t = generate(seed=17, tries=8)
        self.assertEqual(t, generate(seed=17, tries=8))
        other = generate(seed=17, tries=64, avoid=[t])
        self.assertFalse(melody.corpus_grams([t]) & melody.corpus_grams([other]))

    def test_invalid_choices(self):
        with self.assertRaises(ValueError):
            generate("unknown")
        with self.assertRaises(ValueError):
            generate(tries=0)
        with self.assertRaises(ValueError):
            studio_ops(generate("G15", seed=17, tries=8))

    def test_command_line(self):
        def run(*args, data=None):
            return subprocess.run([sys.executable, "-B", "-m", "lab", *args], cwd=ROOT,
                                  text=True, input=data, capture_output=True, check=True).stdout

        data = run("generate", "--tries", "8", "--seed", "17")
        self.assertEqual(json.loads(run("analyse", "-", data=data))["core"]["n"],
                         len(flatten(json.loads(data))["notes"]))
        ops = json.loads(run("generate", "--studio", "--tries", "8", "--track", "tx"))
        self.assertEqual(ops[1]["id"], "tx")
        self.assertEqual(ops[2]["id"], "tx")

    @unittest.skipUnless(shutil.which("node") and (ROOT / "studio/core.js").is_file(),
                         "Studio integration requires Node.js and studio/core.js")
    def test_studio_dispatch(self):
        batches = [studio_ops(generate(s, seed=17, tries=8))
                   for s, g in PRESETS.items() if g["meter"] != "2/4"]
        check = """
const assert = require('node:assert/strict');
const C = require('./studio/core.js');
const batches = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
for (const ops of batches) {
    let song = C.newSong({seed: 7});
    for (const op of ops) song = C.dispatch(song, op);
    assert.deepEqual(C.validate(song), []);
    assert.deepEqual(song.tracks.find(t => t.id === ops[1].id).notes, ops[1].notes);
    assert.ok(C.compile(song).events.some(e => e.tr === ops[1].id));
}
"""
        subprocess.run(["node", "-e", check], input=json.dumps(batches), text=True,
                       cwd=ROOT, check=True)


if __name__ == "__main__":
    unittest.main()
