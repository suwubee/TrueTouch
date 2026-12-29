#!/usr/bin/env python3
"""Build a deployable folder from a piece page written against assets/engine/truetouch.js.

  - every '../samples/<name>' or 'samples/<name>' string in the page is rewritten to 'samples/<name>' and that sample
    folder (audio files + manifest.tsv) is copied to <outDir>/samples/<name>, with assets/samples/LICENSE.txt;
  - every local <script src="…"> (not http/https) is inlined, so the page is one HTML file plus sample folders;
  - the page is checked for what a standalone page needs outside claude.ai: <!doctype html>, <meta charset="utf-8">,
    and the reset CSS with [hidden]{display:none!important} (otherwise Chinese shows as mojibake and hidden things show).
A Claude Artifact fragment (no doctype; starts with <meta charset> / <title>) is wrapped into a full document first.

usage:  python build_page.py <page.html> <outDir> [outName.html]
outDir must not exist yet: versions are never overwritten.
"""
import os
import re
import shutil
import sys

from common import read_text, utf8_console, write_text

AUDIO = ('.m4a', '.tsv', '.wav', '.flac', '.ogg', '.mp3')
RESET = ('<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)} '
         'body{margin:0;font:14px/1.5 system-ui,sans-serif} img{max-width:100%} [hidden]{display:none!important}</style>')


def wrap_fragment(page):
    i = page.find('<style>')
    if i < 0:
        sys.exit('no <style> in the page')
    j = page.find('</style>', i) + len('</style>')
    pre, style, rest = page[:i], page[i:j], page[j:]
    head = [l for l in re.split(r'\r?\n', pre) if l and not re.match(r'<meta charset=', l, re.I) and 'claude:viewport-fit-sides' not in l]
    rest = re.sub(r'^\r?\n', '', rest)
    return ('<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n'
            '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n'
            + '\n'.join(head) + '\n' + RESET + '\n' + style + '\n</head>\n<body>\n' + rest
            + ('' if rest.endswith('\n') else '\n') + '</body>\n</html>\n')


def main():
    utf8_console()
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    src, out = sys.argv[1], sys.argv[2]
    name = sys.argv[3] if len(sys.argv) > 3 else os.path.basename(src)
    if os.path.basename(name) != name or not name.lower().endswith('.html'):
        sys.exit('choose a single .html file name')
    if os.path.exists(out):
        sys.exit(f'{out} already exists; choose a new folder (versions are never overwritten)')
    page_dir = os.path.dirname(os.path.abspath(src))
    skill = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
    page = read_text(src)
    if not re.match(r'\s*<!doctype html>', page, re.I):
        page = wrap_fragment(page)
        print('wrapped the Artifact fragment into a full document')

    # sample folders (rewritten before the scripts are inlined, so strings inside the engine are left alone)
    dirs = []

    def sample_ref(m):
        if m.group(2) not in dirs:
            dirs.append(m.group(2))
        return f'{m.group(1)}samples/{m.group(2)}{m.group(1)}'
    page = re.sub(r'([\'"])(?:\.\./)*(?:assets/)?samples/([A-Za-z0-9_-]+)\1', sample_ref, page)

    inlined = 0

    def inline(m):
        nonlocal inlined
        p = os.path.join(page_dir, m.group(1).replace('/', os.sep))
        js = read_text(p)
        if re.search(r'</script', js, re.I):
            sys.exit(f'{p} contains </script>')
        inlined += 1
        return f'<script>\n/* inlined from {m.group(1)} */\n{js}\n</script>'
    page = re.sub(r'<script src="(?!https?://)([^"]+)"></script>', inline, page)

    missing = []
    if not re.match(r'\s*<!doctype html>', page, re.I):
        missing.append('<!doctype html>')
    if not re.search(r'<meta charset="?utf-8"?>', page, re.I):
        missing.append('<meta charset="utf-8">')
    if not re.search(r'\[hidden\]\s*\{\s*display:\s*none\s*!important\s*\}', page):
        missing.append('[hidden]{display:none!important}')
    if missing:
        sys.exit('page is missing: ' + ', '.join(missing))

    os.makedirs(out)
    shutil.copyfile(os.path.join(skill, 'LICENSE'), os.path.join(out, 'LICENSE'))
    n = 0
    if dirs:
        os.mkdir(os.path.join(out, 'samples'))
        for d in dirs:
            cands = [os.path.join(page_dir, '..', 'samples', d), os.path.join(page_dir, 'samples', d), os.path.join(skill, 'assets', 'samples', d)]
            frm = next((c for c in cands if os.path.isdir(c)), None)
            if not frm:
                print(f"recordings for '{d}' not found: the page will use its computed sound (scripts/get_samples.py downloads them)")
                continue
            os.mkdir(os.path.join(out, 'samples', d))
            for f in sorted(os.listdir(frm)):
                if f.lower().endswith(AUDIO):
                    shutil.copyfile(os.path.join(frm, f), os.path.join(out, 'samples', d, f))
                    n += 1
        if n:
            shutil.copyfile(os.path.join(skill, 'assets', 'samples', 'LICENSE.txt'), os.path.join(out, 'samples', 'LICENSE.txt'))
    write_text(os.path.join(out, name), page)
    size = os.path.getsize(os.path.join(out, name))
    where = ', '.join('samples/' + d for d in dirs) or 'no sample folders'
    print(f'{os.path.join(out, name)} ({size} bytes), {inlined} script(s) inlined, {n} sample files in {where}')


if __name__ == '__main__':
    main()
