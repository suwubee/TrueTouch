import csv
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from functools import partial
from http.client import HTTPConnection

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'scripts'))
from serve_receive import Handler, Server


class Tools(unittest.TestCase):
    def test_optional_sample_recipes(self):
        path = ROOT / 'assets/samples/orchestra.table.tsv'
        with path.open(encoding='utf8') as f:
            rows = list(csv.reader((r for r in f if not r.startswith('#')), delimiter='\t'))
        self.assertEqual(len({r[0] for r in rows}), 28)
        self.assertTrue(all(len(r) >= 5 for r in rows))

    def test_tsv_to_analysis(self):
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder)
            src = data / 'test.tsv'
            src.write_text('1\tRH\t0\t1\t60\n1\tLH\t0\t1\t48\n', encoding='utf-8')
            label = 'A </script> "sample"'
            js = subprocess.check_output([sys.executable, 'scripts/analysis/tsv2refs.py',
                src, 'one', label, '100', '0 0'], cwd=ROOT, text=True)
            self.assertNotIn('</script>', js)
            (data/'one.data.js').write_text(js, encoding='utf-8')
            subprocess.run([sys.executable, 'scripts/analysis/build_bundle.py', data],
                           cwd=ROOT, check=True, capture_output=True)
            self.assertTrue((data/'analysis.bundle.html').is_file())
            check = """global.window=globalThis; require(process.argv[1]);
              require('./scripts/analysis/analyze.js');
              console.log(JSON.stringify([REFS[0].name, analyseRefs().length]))"""
            result = subprocess.check_output(['node', '-e', check, data/'one.data.js'], cwd=ROOT)
            self.assertEqual(json.loads(result), [label, 1])

    def test_bundle_copies_license_and_only_requested_bank(self):
        with tempfile.TemporaryDirectory() as folder:
            src = Path(folder)/'input.html'
            # Test the packager with metadata only. No recording is required.
            bank = src.parent/'samples'/'mock'
            bank.mkdir(parents=True)
            (bank/'manifest.tsv').write_text('file\\troot\\n', encoding='utf-8')
            src.write_text('<!doctype html><meta charset="utf-8"><style>[hidden]{display:none!important}</style>'
                           '<script>const bank="assets/samples/mock"</script>', encoding='utf-8')
            out = src.parent/'page'
            cmd = [sys.executable, 'scripts/build_page.py', src, out]
            subprocess.run(cmd, cwd=ROOT, check=True, capture_output=True)
            self.assertTrue((out/'LICENSE').is_file())
            self.assertTrue((out/'samples/LICENSE.txt').is_file())
            self.assertTrue((out/'samples/mock/manifest.tsv').is_file())
            self.assertFalse((out/'samples/piano').exists())
            self.assertIn('"samples/mock"', (out/src.name).read_text())
            self.assertNotEqual(subprocess.run(cmd, cwd=ROOT, capture_output=True).returncode, 0)

    def test_save_media_is_same_origin_and_never_replaces(self):
        with tempfile.TemporaryDirectory() as folder:
            class Sink(Handler):
                out_dir = folder
            with Server(('127.0.0.1', 0), partial(Sink, directory=folder)) as srv:
                thread = threading.Thread(target=srv.serve_forever, daemon=True)
                thread.start()
                def post(origin, body, name='test.wav'):
                    conn = HTTPConnection(*srv.server_address, timeout=5)
                    try:
                        conn.request('POST', '/save?name=' + name, body, {'Origin': origin})
                        return conn.getresponse().status
                    finally:
                        conn.close()
                try:
                    local = 'http://127.0.0.1:' + str(srv.server_port)
                    self.assertEqual(post('https://example.org', b'1'), 403)
                    self.assertEqual(post(local, b'1', 'data.html'), 400)
                    self.assertEqual(post(local, b'1'), 200)
                    self.assertEqual(post(local, b'2'), 409)
                    self.assertEqual((Path(folder)/'test.wav').read_bytes(), b'1')
                finally:
                    srv.shutdown()
                    thread.join()


if __name__ == '__main__':
    unittest.main()
