#!/usr/bin/env python3
"""Check a rendered or exported file the way a listener's device will see it.

  MP4 / M4A: duration and the codecs in the file (walks the ISO boxes: avc1/hvc1 video, mp4a audio);
  any audio: decoded peak in dBFS and the number of samples at full scale. WAV is read directly; MP4/M4A audio is
  decoded with ffmpeg (Windows/Linux/macOS, if installed) or afconvert (macOS). Without either, open the piece's page
  and run  await TrueTouch.checkMedia('piece.mp4')  in the browser console, which decodes it with the browser.
A master at −1.5 dBFS should decode with a peak under −1 dBFS and no full-scale samples.

usage:  python media_check.py file.(mp4|m4a|wav)
"""
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile

from common import utf8_console


def mp4_info(d):
    codecs, dur = [], None

    def walk(a, b):
        nonlocal dur
        while a + 8 <= b:
            ln, typ = struct.unpack_from('>I', d, a)[0], d[a + 4:a + 8]
            hdr = 8
            if ln == 1:
                ln, hdr = struct.unpack_from('>Q', d, a + 8)[0], 16
            elif ln == 0:
                ln = b - a
            if ln < 8:
                break
            if typ == b'mvhd':
                v = d[a + 8]
                ts, du = struct.unpack_from('>IQ', d, a + 28) if v else struct.unpack_from('>II', d, a + 20)
                dur = du / ts
            if typ in (b'moov', b'trak', b'mdia', b'minf', b'stbl'):
                walk(a + hdr, a + ln)
            if typ == b'stsd':
                n, q = struct.unpack_from('>I', d, a + 12)[0], a + 16
                for _ in range(n):
                    el = struct.unpack_from('>I', d, q)[0]
                    codecs.append(d[q + 4:q + 8].decode('latin-1'))
                    q += el
            a += ln
    walk(0, len(d))
    return dur, codecs


def wav_peak(path):
    with open(path, 'rb') as f:
        d = f.read()
    if d[:4] != b'RIFF' or d[8:12] != b'WAVE':
        raise ValueError('not a WAV file')
    p, ch, rate, bits, tag, data = 12, None, None, None, None, None
    while p + 8 <= len(d):
        cid, ln = d[p:p + 4], struct.unpack_from('<I', d, p + 4)[0]
        if cid == b'fmt ':
            tag, ch, rate = struct.unpack_from('<HHI', d, p + 8)
            bits = struct.unpack_from('<H', d, p + 22)[0]
        if cid == b'data':
            data = d[p + 8:p + 8 + ln]
            break
        p += 8 + ln + (ln & 1)
    if bits == 16:
        import array
        a = array.array('h'); a.frombytes(data[:len(data) // 2 * 2])
        if sys.byteorder == 'big':
            a.byteswap()
        peak = max(abs(min(a)), max(a)) / 32767 if a else 0
        full = sum(1 for x in a if x >= 32766 or x <= -32767)
        n = len(a)
    elif bits == 32 and tag in (3, 0xFFFE):
        import array
        a = array.array('f'); a.frombytes(data[:len(data) // 4 * 4])
        peak = max((abs(x) for x in a), default=0)
        full = sum(1 for x in a if abs(x) >= 0.99997)
        n = len(a)
    else:
        raise ValueError(f'unsupported WAV format ({bits}-bit, tag {tag})')
    return ch, rate, n / ch / rate, peak, full


def main():
    utf8_console()
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    f = sys.argv[1]
    with open(f, 'rb') as h:
        d = h.read()
    print(f'file      {f} ({len(d)} bytes)')
    wav = f
    tmp = None
    if d[4:8] == b'ftyp':
        dur, codecs = mp4_info(d)
        print(f'duration  {dur if dur is not None else -1:.2f} s\ncodecs    {", ".join(codecs)}')
        tmp = tempfile.mkdtemp()
        wav = os.path.join(tmp, 'a.wav')
        if shutil.which('ffmpeg'):
            subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', f, '-vn', '-acodec', 'pcm_s16le', wav], check=True)
        elif shutil.which('afconvert'):
            subprocess.run(['afconvert', '-f', 'WAVE', '-d', 'LEI16', f, wav], check=True)
        else:
            print("no ffmpeg or afconvert: audio peak not checked here. In the page's browser console run\n"
                  f"  await TrueTouch.checkMedia('{os.path.basename(f)}')")
            shutil.rmtree(tmp)
            return
    try:
        ch, rate, secs, peak, full = wav_peak(wav)
        print(f'audio     {ch} ch, {rate} Hz, {secs:.2f} s\npeak      {20 * math.log10(peak or 1e-9):.2f} dBFS\nfull-scale samples {full}')
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()
