#!/usr/bin/env python3
"""Bundle every *.data.js in a folder with analyze.js into one self-contained page (a browser cannot always load
relative scripts from file://). Open the result; the analysis is printed on the page and kept in window.ANALYSIS.

usage:  python build_bundle.py <dataDir> [out.html]      (*.data.js come from tsv2refs.py or midi2refs.py)
"""
import glob
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    data = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(data, 'analysis.bundle.html')
    rd = lambda p: open(p, encoding='utf-8').read()
    parts = ['<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>参考乐谱分析</title></head><body><pre id="out">分析中…</pre>\n']
    files = sorted(glob.glob(os.path.join(data, '*.data.js')))
    if not files:
        sys.exit(f'no *.data.js in {data}')
    for f in files:
        parts.append('<script>\n' + rd(f) + '\n</script>\n')
    parts.append('<script>\n' + rd(os.path.join(HERE, 'analyze.js')) + '\n</script>\n')
    parts.append('<script>window.ANALYSIS = window.analyseRefs(); document.getElementById("out").textContent = JSON.stringify(window.ANALYSIS, null, 1);</script></body></html>\n')
    with open(out, 'w', encoding='utf-8', newline='\n') as f:
        f.write(''.join(parts))
    print(out)


if __name__ == '__main__':
    main()
