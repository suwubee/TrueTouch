"""Review the staged public tree before publishing. Does not touch local assets."""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT = {'.cjs', '.css', '.html', '.js', '.json', '.md', '.py', '.tsv', '.txt'}
NAMES = {'.gitattributes', '.gitignore', 'LICENSE'}
PRIVATE = re.compile(
    r'-----BEGIN (?:OPENSSH|RSA|EC|DSA)? ?PRIVATE KEY-----|'
    r'\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{20,}|'
    r'/(?:Users|home|root)/[\w.-]+/|'
    r'\b(?:api_key|password|access_token)\s*[:=]\s*["\x27][\w/+=.-]{12,}', re.I)
AUDIO = re.compile(r'data:(?:audio|video)/[^,]+;base64,', re.I)


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def review():
    entries = git('ls-files', '-s', '-z').decode().strip('\0').split('\0')
    errors = []
    for entry in entries:
        meta, name = entry.split('\t', 1)
        mode, oid, stage = meta.split()
        if stage != '0' or mode not in ('100644', '100755'):
            errors.append('Unexpected index entry: ' + name)
            continue
        data = git('cat-file', 'blob', oid)
        if name == 'docs/studio.png' and data.startswith(b'\x89PNG\r\n\x1a\n'):
            continue
        if name not in NAMES and Path(name).suffix not in TEXT:
            errors.append('Not a source or documentation file: ' + name)
            continue
        if name.startswith('assets/samples/') and name not in (
            'assets/samples/LICENSE.txt', 'assets/samples/orchestra.table.tsv'
        ):
            errors.append('Local sample data: ' + name)
        try:
            text = data.decode()
        except UnicodeDecodeError:
            errors.append('Unexpected binary: ' + name)
            continue
        if '\0' in text or PRIVATE.search(text) or AUDIO.search(text):
            errors.append('Check private data or embedded media: ' + name)
    if errors:
        sys.exit('\n'.join(errors))
    print('Reviewed', len(entries), 'staged files. No audio, video or private markers detected.')


if __name__ == '__main__':
    review()
