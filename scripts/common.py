"""Small helpers shared by the scripts (standard library only, Python 3.8+, Windows / macOS / Linux)."""
import json
import os
import struct
import sys


def utf8_console():
    """Print Chinese text safely on a Windows console or when output is redirected."""
    for s in (sys.stdout, sys.stderr):
        if hasattr(s, 'reconfigure'):
            try:
                s.reconfigure(encoding='utf-8', errors='replace')
            except Exception:
                pass


def pnum(x):
    """Format a number the way the original tools did: integers without a decimal point, others with up to 15 digits."""
    if isinstance(x, float):
        if x.is_integer() and abs(x) < 1e15:
            return str(int(x))
        return format(x, '.15g')
    return str(x)


def read_text(path):
    with open(path, 'r', encoding='utf-8', newline='') as f:
        return f.read()


def write_text(path, text):
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)


def write_wav16(path, rate, channels, pcm_bytes):
    """Write 16-bit PCM (little-endian, interleaved) with a plain 44-byte header."""
    n = len(pcm_bytes)
    with open(path, 'wb') as w:
        w.write(b'RIFF' + struct.pack('<I', 36 + n) + b'WAVE')
        w.write(b'fmt ' + struct.pack('<IHHIIHH', 16, 1, channels, rate, rate * 2 * channels, 2 * channels, 16))
        w.write(b'data' + struct.pack('<I', n))
        w.write(pcm_bytes)


def read_wav_info(path):
    """Return (channels, rate, bits, frames, fmt_tag) of a WAV file without loading it."""
    with open(path, 'rb') as f:
        head = f.read(12)
        if head[:4] != b'RIFF' or head[8:12] != b'WAVE':
            raise ValueError(f'{path}: not a WAV file')
        ch = rate = bits = tag = None
        while True:
            h = f.read(8)
            if len(h) < 8:
                break
            cid, ln = h[:4], struct.unpack('<I', h[4:])[0]
            if cid == b'fmt ':
                body = f.read(ln)
                tag, ch, rate = struct.unpack('<HHI', body[:8])
                bits = struct.unpack('<H', body[14:16])[0]
                if ln & 1:
                    f.read(1)
            elif cid == b'data':
                return ch, rate, bits, ln // (ch * bits // 8), tag
            else:
                f.seek(ln + (ln & 1), os.SEEK_CUR)
    raise ValueError(f'{path}: no data chunk')


def read_flac_info(path):
    """Return (channels, rate, bits, frames) from a FLAC file's STREAMINFO block."""
    with open(path, 'rb') as f:
        if f.read(4) != b'fLaC':
            raise ValueError(f'{path}: not a FLAC file')
        while True:
            h = f.read(4)
            last, btype, ln = h[0] & 0x80, h[0] & 0x7F, int.from_bytes(h[1:4], 'big')
            body = f.read(ln)
            if btype == 0:
                x = int.from_bytes(body[10:18], 'big')
                rate = x >> 44
                ch = ((x >> 41) & 7) + 1
                bits = ((x >> 36) & 31) + 1
                frames = x & ((1 << 36) - 1)
                return ch, rate, bits, frames
            if last:
                raise ValueError(f'{path}: no STREAMINFO')


def write_reference(rid, name, div, tempo, ts, ks, tracks):
    """Emit a self-contained entry safe to inline in the analysis page."""
    data = dict(id=rid, name=name, division=div, tempo=tempo,
                timesig=ts, keysig=ks, tracks=tracks)
    payload = json.dumps(data, allow_nan=False, separators=(',', ':')).replace('<', r'\u003c')
    print('window.REFS = window.REFS || [];')
    print('window.REFS.push(' + payload + ');')
