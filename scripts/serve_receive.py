#!/usr/bin/env python3
"""Local helper for rendering and exporting pages (standard library only; listens on 127.0.0.1 only).

  GET  /<path>           static files under <root> (http://127.0.0.1 is a secure context, so WebCodecs works)
  POST /save?name=x.mp4  writes the request body to <outDir>/x.mp4 (name restricted to [A-Za-z0-9._-])
  Requests must come from the same origin. Stop with Ctrl-C.
  Saving never replaces an existing file.

usage:  python serve_receive.py <root> <outDir> [port]        (Windows: py serve_receive.py …; default port 8772)
The output folder is created if it is missing. Pages must be opened over http, not file://, or samples cannot load.
"""
import json
import os
import re
import sys
import threading
import tempfile
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

# explicit types: on Windows the registry can map .js to text/plain, which breaks scripts
TYPES = {
    '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css; charset=utf-8',
    '.tsv': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
    '.sfz': 'text/plain; charset=utf-8', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.flac': 'audio/flac',
    '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
}


class Server(ThreadingHTTPServer):
    request_queue_size = 128     # a page fetches dozens of samples at once; the default queue of 5 drops some
    daemon_threads = True


class Handler(SimpleHTTPRequestHandler):
    extensions_map = dict(SimpleHTTPRequestHandler.extensions_map, **TYPES)
    out_dir = '.'

    def end_headers(self):
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        pass

    def parse_request(self):
        if not super().parse_request():
            return False
        host = self.headers.get('Host', '')
        port = self.server.server_port
        if host not in (f'127.0.0.1:{port}', f'localhost:{port}'):
            self.send_error(403)
            return False
        if self.headers.get('Origin', 'http://' + host) != 'http://' + host:
            self.send_error(403)
            return False
        if self.command == 'POST' and not self.headers.get('Origin'):
            self.send_error(403)
            return False
        return True

    def send_head(self):
        target = os.path.realpath(self.translate_path(self.path))
        base = os.path.realpath(self.directory)
        if os.path.commonpath([base, target]) != base or any(
                part.startswith('.') for part in os.path.relpath(target, base).split(os.sep) if part != '.'):
            self.send_error(403)
            return None
        return super().send_head()

    def do_POST(self):
        u = urlparse(self.path)
        if u.path != '/save':
            return self._reply(404, b'', 'text/plain')
        name = (parse_qs(u.query).get('name') or [''])[0]
        if not re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9._-]{0,180}\.(mp4|wav|m4a|webm)', name, re.I):
            return self._reply(400, b'{"error":"bad media name"}', 'application/json')
        try:
            length = int(self.headers.get('Content-Length', ''))
        except ValueError:
            length = 0
        if not 0 < length <= 2**31:
            return self._reply(413, b'{"error":"invalid length"}', 'application/json')
        out = os.path.join(self.out_dir, name)
        left = length
        tmp = tempfile.NamedTemporaryFile(dir=self.out_dir, delete=False)
        try:
            with tmp:
                while left:
                    buf = self.rfile.read(min(left, 1 << 20))
                    if not buf:
                        return self._reply(400, b'{"error":"incomplete transfer"}', 'application/json')
                    tmp.write(buf)
                    left -= len(buf)
            try:
                os.link(tmp.name, out)
            except FileExistsError:
                return self._reply(409, b'{"error":"choose a new name"}', 'application/json')
        finally:
            os.unlink(tmp.name)
        msg = json.dumps({'bytes': length, 'name': name}).encode()
        self._reply(200, msg, 'application/json')
        print(f'saved {name} ({length} bytes)', flush=True)

    def _reply(self, code, body, ctype):
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    root, out_dir = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    port = int(sys.argv[3]) if len(sys.argv) > 3 else 8772
    os.makedirs(out_dir, exist_ok=True)
    Handler.out_dir = out_dir
    srv = Server(('127.0.0.1', port), partial(Handler, directory=root))
    print(f'serving {root} on http://127.0.0.1:{port}/ , saving to {out_dir}', flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    srv.server_close()


if __name__ == '__main__':
    main()
