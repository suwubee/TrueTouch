#!/usr/bin/env python3
"""Render every page of a PDF score to PNG, for transcribing reference scores bar by bar.

Needs PyMuPDF (pip install pymupdf). Without it: open the PDF in a browser and screenshot each page, or on macOS run
  osascript -l JavaScript pdf2png_macos.js <in.pdf> <outDir> <prefix> [scale]

usage:  python pdf2png.py <in.pdf> <outDir> <prefix> [scale=2.5]
"""
import os
import sys


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    src, out, prefix = sys.argv[1:4]
    scale = float(sys.argv[4]) if len(sys.argv) > 4 else 2.5
    try:
        import fitz  # PyMuPDF
    except ImportError:
        sys.exit('PyMuPDF is not installed: run  pip install pymupdf  (or see the other options in this script\'s help)')
    os.makedirs(out, exist_ok=True)
    doc = fitz.open(src)
    for i, page in enumerate(doc):
        p = os.path.join(out, f'{prefix}-{i + 1:02d}.png')
        page.get_pixmap(matrix=fitz.Matrix(scale, scale)).save(p)
        print(p)


if __name__ == '__main__':
    main()
