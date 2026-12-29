"""Run from the repository root with python3 -m lab."""
import argparse
import json
import sys

from .api import PRESETS, analyse, compare, generate, studio_ops


def read_theme(path):
    if path == "-":
        return json.load(sys.stdin)
    with open(path, encoding="utf-8") as src:
        return json.load(src)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("styles", help="list style presets")
    gen = commands.add_parser("generate", help="write a new symbolic theme to stdout")
    gen.add_argument("--style", choices=PRESETS, default="G06")
    gen.add_argument("--seed", type=int, default=1)
    gen.add_argument("--tries", type=int, default=64)
    gen.add_argument("--avoid", action="append", default=[], metavar="THEME")
    gen.add_argument("--studio", action="store_true", help="output Studio operations")
    gen.add_argument("--track", default="t5", help="target melody track for --studio")
    inspect = commands.add_parser("analyse", help="measure one theme")
    inspect.add_argument("theme", help="theme JSON file or - for stdin")
    pair = commands.add_parser("compare", help="compare two themes")
    pair.add_argument("left")
    pair.add_argument("right")
    args = parser.parse_args()
    try:
        if args.command == "styles":
            out = [{k: g[k] for k in ("id", "name", "meter", "bpm", "bars", "hint")}
                   for g in PRESETS.values()]
        elif args.command == "generate":
            out = generate(args.style, seed=args.seed, tries=args.tries,
                           avoid=map(read_theme, args.avoid))
            if args.studio:
                out = studio_ops(out, args.track)
        elif args.command == "analyse":
            out = analyse(read_theme(args.theme))
        else:
            out = compare(read_theme(args.left), read_theme(args.right))
        print(json.dumps(out, ensure_ascii=False, allow_nan=False, indent=None if
                         getattr(args, "studio", False) else 2))
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
