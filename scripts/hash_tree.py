#!/usr/bin/env python3
"""SHA-256 of every file in a folder, one line per file in the same format as Linux `sha256sum` ("<hash>  <path>"),
paths relative to the folder with forward slashes, sorted bytewise (the same order as `LC_ALL=C sort -k2`).
Use it to prove an upload arrived intact: compare with the server's list.

usage:  python hash_tree.py <folder> > local.sha
        python hash_tree.py <folder> --compare remote.sha        (exit code 1 if anything differs)
On the (Linux) server:  cd <folder> && find . -type f -print0 | xargs -0 sha256sum | sed 's#  \\./#  #' | LC_ALL=C sort -k2
"""
import hashlib
import os
import sys

from common import utf8_console

SKIP = {'.DS_Store', 'Thumbs.db', 'desktop.ini'}


def tree(root):
    out = []
    for dp, dn, fn in os.walk(root):
        dn.sort()
        for f in fn:
            if f in SKIP:
                continue
            p = os.path.join(dp, f)
            h = hashlib.sha256()
            with open(p, 'rb') as fh:
                for chunk in iter(lambda: fh.read(1 << 20), b''):
                    h.update(chunk)
            out.append((os.path.relpath(p, root).replace(os.sep, '/'), h.hexdigest()))
    out.sort(key=lambda x: x[0].encode('utf-8'))
    return out


def main():
    utf8_console()
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    rows = tree(sys.argv[1])
    if len(sys.argv) > 3 and sys.argv[2] == '--compare':
        with open(sys.argv[3], encoding='utf-8') as f:
            other = {}
            for line in f:
                if line.strip():
                    h, p = line.rstrip('\n').split('  ', 1)
                    other[p] = h
        mine = {p: h for p, h in rows}
        bad = sorted(set(mine) ^ set(other)) + sorted(p for p in mine if p in other and mine[p] != other[p])
        print(f'{len(mine)} local, {len(other)} remote: ' + ('ALL HASHES MATCH' if not bad else f'{len(bad)} differ: ' + ', '.join(bad[:10])))
        sys.exit(1 if bad else 0)
    sys.stdout.write(''.join(f'{h}  {p}\n' for p, h in rows))


if __name__ == '__main__':
    main()
