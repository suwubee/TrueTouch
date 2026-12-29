"""Stable entry points for generation, inspection and Studio interchange."""
import math

from . import core, laws, measure, melody, motif, rhythm
from .styles import GROUPS


PRESETS = {group["id"]: group for group in GROUPS}
KEYS = "C Db D Eb E F F# G Ab A Bb B".split()
METERS = ("4/4", "3/4", "6/8", "2/4")


def _positive(value):
    return (type(value) in (float, int) and 0 < value <= 1e6 and math.isfinite(value))


def flatten(theme):
    """Validate a single symbolic voice and attach absolute MIDI pitches and times."""
    if not isinstance(theme, dict):
        raise ValueError("expected a theme object")
    if theme.get("meter") not in METERS or theme.get("mode") not in ("major", "minor"):
        raise ValueError("invalid meter or mode")
    root = theme.get("root")
    if type(root) is not int or not 0 <= root <= 127 or not _positive(theme.get("bpm")):
        raise ValueError("expected a MIDI root and positive quarter-note bpm")
    q = laws.bar_quarters(theme["meter"])
    bars = theme.get("bars")
    if not isinstance(bars, list) or not bars:
        raise ValueError("expected a nonempty bars list")
    if type(theme.get("pickup", False)) is not bool:
        raise ValueError("pickup must be a boolean")
    harmony = theme.get("harmony", [])
    if not isinstance(harmony, list) or (harmony and len(harmony) != len(bars)):
        raise ValueError("harmony needs one entry per bar")
    for h in harmony:
        if (not isinstance(h, str) or len(h) > 128 or
                not all(laws.chord_tones(sym, theme["mode"]) for sym in h.split("|"))):
            raise ValueError("invalid harmony symbol")
    phrases = theme.get("phrases", [])
    if not isinstance(phrases, list) or any(type(p) is not int or p <= 0 for p in phrases):
        raise ValueError("phrases must contain positive integer bar counts")

    pickup = 0
    for i, bar in enumerate(bars):
        if not isinstance(bar, list) or not bar:
            raise ValueError(f"invalid bar {i}")
        length = 0
        for item in bar:
            if not isinstance(item, (list, tuple)) or len(item) != 2 or not _positive(item[0]):
                raise ValueError(f"expected [duration, semitones] in bar {i}")
            dur, offset = item
            if offset is not None and (type(offset) is not int or not 0 <= root + offset <= 127):
                raise ValueError(f"invalid MIDI pitch in bar {i}")
            if length + dur <= length:
                raise ValueError(f"duration too small in bar {i}")
            length += dur
        if i == 0 and theme.get("pickup"):
            if not length < q:
                raise ValueError("a pickup must be shorter than a bar")
            pickup = length
        elif abs(length - q) > 1e-6:
            raise ValueError(f"bar {i} has length {length}, expected {q}")

    notes = laws.notes_of(theme)
    for n in notes:
        n["m"] = root + n["deg"]
    if any(a["on"] >= b["on"] for a, b in zip(notes, notes[1:])):
        raise ValueError("onsets must increase")
    return dict(notes=notes, meter=theme["meter"], mode=theme["mode"],
                bpm=theme["bpm"], tonic=root % 12, n_bars=len(bars),
                barQ=q, beatQ=laws.beat_unit(theme["meter"]), pickup=pickup,
                lengthQ=(len(bars) - bool(pickup)) * q + pickup)


def generate(style="G06", *, seed=1, tries=64, avoid=(), pickup=False):
    """Rank fresh candidates using the preset, optionally excluding matching interval runs."""
    group = PRESETS.get(style)
    if group is None:
        raise ValueError(f"unknown style {style}")
    if type(tries) is not int or tries < 1:
        raise ValueError("tries must be a positive integer")
    avoid = list(avoid)
    for theme in avoid:
        flatten(theme)
    grams = melody.corpus_grams(avoid)
    chosen, _ = melody.run_group(group, grams, tries=tries, seed=seed, pickup=pickup)
    if not chosen:
        raise ValueError("no candidate met the constraints, increase tries or change the seed")
    result = chosen[0][2]
    result["root"], _ = melody.place(result, group)
    result["style"] = style
    result.pop("_basic")
    result.pop("id")
    flatten(result)
    return result


def analyse(theme):
    """Report independent metrics. A very short phrase cannot yield every descriptor."""
    t = flatten(theme)
    by_bar = [dict(n, on=n["pos"]) for n in t["notes"]]
    return dict(core=core.analyse(t), rhythm=rhythm.one(t), motif=motif.features(t),
                line=laws.features(theme),
                score=measure.analyse(by_bar, bar_q=t["barQ"], beat_q=t["beatQ"]))


def compare(left, right):
    """Compare bar rhythm sets, interval triples and onset gaps in real seconds."""
    def descriptors(theme):
        t = flatten(theme)
        patterns = set(rhythm.bar_rhythms(t))
        ivs = [iv for iv, _ in core.tokens(t["notes"])]
        triples = set(zip(ivs, ivs[1:], ivs[2:]))
        return patterns, triples, rhythm.hist(rhythm.gaps_sec(t))

    a, b, c = descriptors(left)
    x, y, z = descriptors(right)
    return dict(bar_jaccard=rhythm.jac(a, x) if a or x else None,
                interval_jaccard=rhythm.jac(b, y) if b or y else None,
                time_distance=rhythm.tv(c, z) if c and z else None)


def studio_ops(theme, track="t5"):
    """Replace the specified melody track and let Studio harmonize it."""
    t = flatten(theme)
    if t["pickup"] or t["meter"] == "2/4" or t["n_bars"] not in (4, 8, 16, 32):
        raise ValueError("Studio needs 4/8/16/32 full bars in 4/4, 3/4 or 6/8")
    if not 30 <= t["bpm"] <= 300 or not t["notes"] or not track:
        raise ValueError("Studio needs 30–300 bpm, a melody and a track ID")
    return [
        dict(op="setMeta", meter=t["meter"], bpm=t["bpm"], bars=t["n_bars"],
             key=KEYS[t["tonic"]], mode=t["mode"], swing=0),
        dict(op="setNotes", id=track, notes=[[n["m"], n["on"], n["dur"]] for n in t["notes"]]),
        dict(op="harmonize", id=track),
    ]
