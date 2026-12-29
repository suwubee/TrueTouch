#!/usr/bin/env python3
"""Download the recorded instruments the skill can use, and unpack them into assets/samples/.

No recordings are included. The default synthesizer needs no download. This optional importer writes to local folders.
Use a fresh directory when changing libraries. It fetches MuseScore General (MIT, SoundFont 2, 215.6 MB), extracts the piano, the whole
orchestra and the chorus, and measures the real pitch of each recording. Pages find the folders by themselves. Levels differ
from the computed sounds, so recalibrate a piece after switching.

Needs about 400 MB while running. Afterwards about 18 MB if the recordings can be compressed (ffmpeg, or afconvert on a
Mac), or about 155 MB as WAV. The SoundFont is kept in assets/samples/_download/ and can be deleted. Python 3.8+, standard library only.

usage:  python get_samples.py                 download and unpack
        python get_samples.py --sf2 FILE      use a copy you already have
        python get_samples.py --no-encode     keep WAV files

Dynamic layers (optional, references/ensemble.md): real pp, mf and ff recordings of twelve instruments, so that loud brass is not soft brass made louder.
They come from TinySOL (CC BY 4.0: credit it, see assets/samples/LICENSE.txt). 1.03 GB to download, 1.7 GB more while running, about 33 MB afterwards when compressed, about 240 MB as WAV.
        python get_samples.py --dyn                         download TinySOL and build assets/samples/dyn/ (only this)
        python get_samples.py --dyn --tinysol FILE          use a TinySOL.tar.gz you already have
        python get_samples.py --dyn --tinysol-root DIR --tinysol-meta FILE   use an unpacked copy
"""
import argparse
import csv
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # the sibling scripts, also under python -I

from common import utf8_console

URL = 'https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2'
SIZE = 215614036
TINYSOL_URL = 'https://zenodo.org/api/records/3685367/files/TinySOL.tar.gz/content'
TINYSOL_SIZE = 1026917185
TINYSOL_META_URL = 'https://zenodo.org/api/records/3685367/files/TinySOL_metadata.csv/content'
TINYSOL_META_SIZE = 317576
HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLES = os.path.abspath(os.path.join(HERE, '..', 'assets', 'samples'))
# solo strings and the two older sets: folder, file prefix, bank, program
LOOPED = [('violin', 'vn', 0, 40), ('viola', 'va', 0, 41), ('cello', 'vc', 0, 42), ('ensemble', 'ens', 0, 48), ('horn', 'hn', 0, 60)]


def download(dest, url=URL, size=SIZE):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    have = os.path.getsize(dest) if os.path.exists(dest) else 0
    if have == size:
        print('already downloaded:', dest)
        return dest
    print(f'downloading {url}\n  {size / 1e6:.1f} MB to {dest}')
    req = urllib.request.Request(url, headers={'Range': f'bytes={have}-'} if have else {})
    with urllib.request.urlopen(req, timeout=60) as r, open(dest, 'ab' if have and r.status == 206 else 'wb') as f:
        done = have if r.status == 206 else 0
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            print(f'\r  {done / 1e6:.0f} / {size / 1e6:.0f} MB', end='', flush=True)
    print()
    if os.path.getsize(dest) != size:
        sys.exit(f'the download is {os.path.getsize(dest)} bytes, expected {size}. Run this again to resume.')
    return dest


def run(*args):
    subprocess.run([sys.executable, *args], cwd=HERE, check=True)


def run_on_download(script, *args):
    """For a script that reads what came from the net: isolated, so that nothing beside the data can be imported by accident."""
    subprocess.run([sys.executable, '-I', os.path.join(HERE, script), *args], cwd=HERE, check=True)


def encoder():
    if shutil.which('ffmpeg'):
        return lambda a, b, kbps: subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', a, '-ar', '44100', '-c:a', 'aac', '-b:a', f'{kbps}k', b], check=False).returncode == 0
    if shutil.which('afconvert'):
        return lambda a, b, kbps: subprocess.run(['afconvert', '-f', 'm4af', '-d', 'aac@44100', '-b', str(kbps * 1000), a, b], check=False, stderr=subprocess.DEVNULL).returncode == 0
    return None


def finish_folder(folder, enc):
    """Compress the WAVs if possible. The manifest names files without an extension (.m4a is assumed), so WAVs get theirs written in."""
    wavs = [f for f in os.listdir(folder) if f.lower().endswith('.wav')]
    kept = set()
    for f in wavs:
        a, b = os.path.join(folder, f), os.path.join(folder, f[:-4] + '.m4a')
        if enc and any(enc(a, b, kbps) for kbps in (96, 80, 64, 48)):
            os.remove(a)
        else:
            kept.add(f[:-4])
    if kept:
        path = os.path.join(folder, 'manifest.tsv')
        with open(path, encoding='utf-8', newline='') as h:
            rows = list(csv.reader(h, delimiter='\t'))
        col = rows[0].index('file')
        for r in rows[1:]:
            if r[col] in kept:
                r[col] += '.wav'
        with open(path, 'w', encoding='utf-8', newline='') as h:
            csv.writer(h, delimiter='\t', lineterminator='\n').writerows(rows)


def unpack_wavs(tar, out):
    """Only plain .wav files, and only where the name says they belong. An archive from the net is data, not something to trust with paths."""
    n = 0
    with tarfile.open(tar, 'r:*') as t:
        for m in t:
            parts = [p for p in m.name.replace('\\', '/').split('/') if p not in ('', '.')]
            if not m.isfile() or not parts or parts[0] not in ('Brass', 'Strings', 'Winds') or '..' in parts or ':' in m.name or not parts[-1].lower().endswith('.wav'):
                continue
            p = os.path.join(out, *parts)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with t.extractfile(m) as a, open(p, 'wb') as b:
                shutil.copyfileobj(a, b, 1 << 20)
            n += 1
    return n


def dyn_layers(a, enc):
    out = os.path.join(SAMPLES, 'dyn')
    dl = os.path.join(SAMPLES, '_download')
    if a.tinysol_root:
        root, meta = os.path.abspath(a.tinysol_root), os.path.abspath(a.tinysol_meta)
        run_on_download('dyn_import.py', root, meta, out)
    else:
        meta = download(os.path.join(dl, 'TinySOL_metadata.csv'), TINYSOL_META_URL, TINYSOL_META_SIZE)
        tar = os.path.abspath(a.tinysol) if a.tinysol else download(os.path.join(dl, 'TinySOL.tar.gz'), TINYSOL_URL, TINYSOL_SIZE)
        with tempfile.TemporaryDirectory() as tmp:
            print('unpacking', unpack_wavs(tar, tmp), 'recordings')
            run_on_download('dyn_import.py', tmp, meta, out)
    run_on_download('pitch_measure.py', out)
    n = 0
    for d in sorted(os.listdir(out)):
        folder = os.path.join(out, d)
        if os.path.isfile(os.path.join(folder, 'manifest.tsv')):
            finish_folder(folder, enc)
            n += 1
    print(f'{n} instruments with dynamic layers in {out}')
    print("A page uses them with dirs.dyn = TT.Orchestra.dynDirs('<that folder>'). The layers are an option of plan.ensemble: { layers: false } turns them off.")


def main():
    utf8_console()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--sf2', help='a MuseScore_General.sf2 you already have')
    ap.add_argument('--no-encode', action='store_true', help='keep WAV files')
    ap.add_argument('--dyn', action='store_true', help='build the dynamic layers from TinySOL, and only those')
    ap.add_argument('--tinysol', help='a TinySOL.tar.gz you already have')
    ap.add_argument('--tinysol-root', help='an unpacked TinySOL (holds Brass/, Strings/, Winds/); needs --tinysol-meta')
    ap.add_argument('--tinysol-meta', help='TinySOL_metadata.csv, with --tinysol-root')
    a = ap.parse_args()
    if a.dyn:
        dyn_layers(a, None if a.no_encode else encoder())
        return
    sf2 = os.path.abspath(a.sf2) if a.sf2 else download(os.path.join(SAMPLES, '_download', 'MuseScore_General.sf2'))
    if not os.path.exists(sf2):
        sys.exit(f'no such file: {sf2}')
    enc = None if a.no_encode else encoder()
    print('compressing with', 'ffmpeg or afconvert' if enc else 'nothing: keeping WAV files (about 155 MB)')
    with tempfile.TemporaryDirectory() as tmp:
        zones = os.path.join(tmp, 'zones.tsv')
        print('piano')
        run('sf2_zones.py', sf2, '0', '0', '--zones', zones)
        run('sf2_extract_piano.py', sf2, zones, os.path.join(SAMPLES, 'piano'), '8', '21', '108')
        for folder, prefix, bank, prog in LOOPED:
            print(folder)
            run('sf2_zones.py', sf2, str(bank), str(prog), '--zones', zones)
            run('sf2_extract_loop.py', sf2, zones, os.path.join(SAMPLES, folder), prefix, '64', '0', '127', '4')
    print('orchestra and chorus')
    run('sf2_extract_orchestra.py', sf2, os.path.join(SAMPLES, 'orchestra.table.tsv'), SAMPLES)
    # the tune column stays YIN's, as pieces made before were heard with it; the measured pitch goes into two more columns, for plan.retune
    print('measuring the pitch of each recording')
    run_on_download('pitch_measure.py', SAMPLES)
    n = 0
    for d in sorted(os.listdir(SAMPLES)):
        folder = os.path.join(SAMPLES, d)
        if d not in ('_download', 'dyn') and os.path.isfile(os.path.join(folder, 'manifest.tsv')):
            finish_folder(folder, enc)
            n += 1
    print(f'{n} instruments in {SAMPLES}')
    print('Pages find them by themselves. Recalibrate a piece after switching, because the levels differ from the computed sounds.')


if __name__ == '__main__':
    main()
