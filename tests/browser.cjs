// End-to-end tests run in a temporary browser profile on an ephemeral loopback server.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { chromium } = require('playwright');

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'truetouch-'));
  const srv = spawn(process.env.PYTHON || 'python3', ['-u', '-m', 'http.server', '0', '--bind', '127.0.0.1'],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  let browser;
  try {
    const lines = createInterface({ input: srv.stdout });
    const [first] = await Promise.race([
      once(lines, 'line'), once(srv, 'exit').then(() => { throw Error('Static server exited'); }),
    ]);
    const url = 'http://127.0.0.1:' + first.match(/port (\d+)/)[1] + '/studio/';
    browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
    const errors = [];
    page.on('request', r => { if (r.url().includes('/assets/samples/')) errors.push('Unexpected sample request'); });
    page.on('pageerror', e => { errors.push(e.message); console.error(e); });
    page.on('response', r => { if (r.status() >= 400 && !r.url().includes('mp4-muxer')) errors.push(r.status() + ' ' + r.url()); });
    page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0, 300)); });
    await page.goto(url);
    await page.waitForFunction(() => globalThis.StudioUI && StudioUI.song()?.tracks.length, null, {timeout: 10000});
    const original = await page.evaluate(() => StudioUI.song());
    const initial = await page.evaluate(async () => {
      const p = await StudioAudio.ensure([...Object.keys(StudioCore.INSTRUMENTS), ...Object.keys(StudioCore.DRUM_VOICES)]);
      return [p, typeof VideoEncoder, typeof AudioEncoder !== 'undefined' && !!(await AudioEncoder.isConfigSupported({codec:'mp4a.40.2', numberOfChannels:2,sampleRate:44100,bitrate:192000})).supported];
    });
    console.log('Audio banks and WebCodecs:', initial);
    assert.deepEqual(initial[0].failed, []);
    const sources = await page.evaluate(ids => ids.map(id => StudioAudio.soundSource(id)), initial[0].loaded);
    assert.equal(sources.length, 42);
    assert(sources.every(source => source === 'synth'));
    const ensemble = await page.evaluate(async () => {
      const O = TrueTouch.Orchestra;
      const perf = O.perform([{inst:'v1', m:69, lb:1, xb:0, voice:'mel', line:1, v:.65}],
        { seed:21, beatsPerBar:4, bars:1, bpm:120, ensemble:'wide' });
      try {
        const out = await O.render(perf, { dirs: {} });
        return { frames: out.L.length, peak: Math.max(...out.L.slice(0,40000)), finite: out.L.every(Number.isFinite) };
      } finally { O.closeWorkers(); }
    });
    console.log('Orchestra synthetic render:', ensemble);
    assert(ensemble.frames > 22050 && ensemble.peak > 0.001 && ensemble.finite);

    if (process.env.STUDIO_SCREENSHOT) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: process.env.STUDIO_SCREENSHOT });
    }
    const ops = [{ op:'setMeta', bpm:230, bars:4, title:'Test' }, { op:'applyOrch', id:'strPad' }];
    await page.click('#aiBtn');
    await page.fill('#aiInput', JSON.stringify(ops));
    await page.click('#aiCheck');
    await page.click('#aiApply');
    const song = () => page.evaluate(() => StudioUI.song());
    assert.equal((await song()).bpm, 230);
    await page.evaluate(() => StudioUI.undo());
    assert.deepEqual(await song(), original);
    await page.evaluate(() => StudioUI.redo());
    assert.equal((await song()).bars, 4);
    await page.click('#play');
    await page.waitForFunction(() => StudioAudio.playing && StudioAudio.posQ() > 0.1);
    await page.click('#play');
    await page.waitForFunction(() => !StudioAudio.playing);
    for (const id of ['export', 'exportVideo']) {
      const [dl] = await Promise.all([page.waitForEvent('download', {timeout: 45000}), page.click('#' + id)])
        .catch(async e => { console.error(await page.locator('#msg').textContent()); throw e; });
      const file = path.join(tmp, dl.suggestedFilename());
      await dl.saveAs(file);
      assert(fs.statSync(file).size > 10000);
      const probe = spawnSync('ffprobe', ['-v','error','-show_entries','stream=codec_name,codec_type,width,height:format=duration','-of','json',file], { encoding:'utf8' });
      assert.equal(probe.status, 0, probe.stderr);
      const meta = JSON.parse(probe.stdout);
      console.log(dl.suggestedFilename(), meta);
      assert(meta.streams.some(s => s.codec_type === 'audio'));
      assert(Math.abs(Number(meta.format.duration) - (4 * 4 * 60 / 230 + 2.5)) < 1);
      if (id === 'exportVideo') {
        assert.match(file, /\.(mp4|webm)$/);
        assert(meta.streams.some(s => s.width === 1280 && s.height === 720));
      } else {
        const samples = fs.readFileSync(file).subarray(44);
        assert(samples.some(v => v !== 0));
      }
    }
    await page.setViewportSize({width:375, height:812});
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log('Browser checks passed');
  } finally {
    if (browser) await browser.close();
    srv.kill();
    fs.rmSync(tmp, {recursive:true, force:true});
  }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
