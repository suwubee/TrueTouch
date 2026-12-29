#!/usr/bin/env node
'use strict';

// Render the Studio score without realtime capture, uploads or a listening socket.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { pipeline } = require('node:stream/promises');
const Core = require('../studio/core.js');
const Arrange = require('../studio/arrange.js');

const ROOT = path.resolve(__dirname, '..');
const ORIGIN = 'http://127.0.0.1';
const FPS = 30;
const preferSamples = process.env.TRUETOUCH_SAMPLES === '1';
const USAGE = 'Usage: node scripts/render.cjs <song.json|ops.json|-> <new-directory>';

function readSong(file) {
  const text = fs.readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, '');
  const raw = JSON.parse(text);
  const song = Array.isArray(raw) ? Arrange.preview(Core.newSong(), text).song : raw;
  const errors = Core.validate(song);
  if (errors.length) throw new Error(errors.slice(0, 3).join('\n'));
  return song;
}

// Local static files are served by Playwright itself, not an HTTP server.
// A minimal page avoids starting the transport, autosave or unrelated sample banks.
async function openPage(browser) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin !== ORIGIN || req.method() !== 'GET') return route.abort();
    if (u.pathname === '/studio/') {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html lang="zh-CN"><body><button id="exportVideo"></button>' +
          '<script src="../assets/engine/truetouch.js"></script><script src="../assets/engine/orchestra.js"></script>' +
          '<script src="../assets/engine/synth.js"></script>' +
          '<script src="core.js"></script><script src="audio.js"></script><script src="video.js"></script></body></html>',
      });
    }
    if (!/^\/(?:studio\/(?:core|audio|video)\.js|assets\/engine\/(?:truetouch|orchestra|synth)\.js|assets\/samples\/[\w-]+\/(?:manifest\.tsv|[\w.-]+\.(?:m4a|wav|flac|ogg|oga|mp3)))$/.test(u.pathname)) return route.abort();
    const file = path.join(ROOT, u.pathname);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ path: file });
  });
  if (preferSamples) page.on('console', msg => {
    if (msg.type() === 'warning' && msg.text().startsWith('StudioAudio:')) console.error(msg.text());
  });
  await page.goto(ORIGIN + '/studio/' + (preferSamples ? '?samples=1' : ''));
  return page;
}

async function prepare(page, song) {
  return page.evaluate(async ({ song, fps }) => {
    const score = StudioCore.compile(song);
    const perf = StudioVideo.timeline(song, score);
    if (!perf.events.length) throw new Error('No audible events. Check the mute, solo and volume settings.');
    const banks = await StudioAudio.ensure(score.events.map(e => e.inst));
    if (banks.failed.length) throw new Error('Audio bank loading failed: ' + JSON.stringify(banks.failed));
    const mix = Object.fromEntries(song.tracks.map(t => [t.id, { vol: t.vol, pan: t.pan }]));
    const out = await StudioAudio.renderOffline({ ...score, bpm: song.bpm, mix, tailSec: 2.5 });
    if (!(out.peak > 0) || out.sampleRate !== TrueTouch.SR) throw new Error('Silent mix or sample-rate mismatch');
    await document.fonts.ready;
    const title = Array.from(song.title);
    const draw = TrueTouch.visual(perf, out, {
      title: title.length > 14 ? title.slice(0, 13).join('') + '…' : song.title,
      subtitle: song.meter + '   ·   ' + song.bpm + ' BPM',
    });
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    window.framePNG = index => {
      draw(ctx, canvas.width, canvas.height, index / fps);
      return canvas.toDataURL('image/png').split(',')[1];
    };
    const wav = StudioAudio.encodeWav(out.L, out.R, out.sampleRate);
    window.audioChunk = start => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(wav.slice(start, start + 524288));
    });
    const seconds = out.L.length / out.sampleRate;
    return { seconds, frames: Math.ceil(seconds * fps), bytes: wav.size };
  }, { song, fps: FPS });
}

async function* frames(page, count) {
  for (let i = 0; i < count; i++) {
    const png = await page.evaluate(n => window.framePNG(n), i);
    yield Buffer.from(png, 'base64');
    if ((i + 1) % 300 === 0) console.error('Frames ' + (i + 1) + '/' + count);
  }
}

async function encode(page, count, wav, video) {
  const encoder = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-n',
    '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', 'pipe:0',
    '-i', wav, '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'libx264', '-threads', '3', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', video,
  ], { stdio: ['pipe', 'ignore', 'inherit'] });
  try {
    const [[code]] = await Promise.all([once(encoder, 'close'), pipeline(frames(page, count), encoder.stdin)]);
    if (code !== 0) throw new Error('FFmpeg exited with code ' + code);
  } finally {
    if (encoder.exitCode === null) encoder.kill();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) return console.log(USAGE);
  if (args.length !== 2) throw new Error(USAGE);
  const song = readSong(args[0]), dir = path.resolve(args[1]);
  const wav = path.join(dir, 'mix.wav'), video = path.join(dir, 'video.mp4');
  const { chromium } = require('playwright');
  fs.mkdirSync(dir, { mode: 0o700 }); // Fail on an existing directory, even if empty.
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  try {
    const page = await openPage(browser);
    const meta = await prepare(page, song);
    const fd = fs.openSync(wav, 'wx');
    try {
      for (let offset = 0; offset < meta.bytes; offset += 524288) {
        const data = await page.evaluate(n => window.audioChunk(n), offset);
        fs.writeFileSync(fd, Buffer.from(data, 'base64'));
      }
    } finally {
      fs.closeSync(fd);
    }
    if (fs.statSync(wav).size !== meta.bytes) throw new Error('Incomplete WAV');
    await encode(page, meta.frames, wav, video);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', video]));
    const v = probe.streams.find(s => s.codec_type === 'video');
    const a = probe.streams.find(s => s.codec_type === 'audio');
    if (v?.codec_name !== 'h264' || v.width !== 1280 || v.height !== 720 || +v.nb_frames !== meta.frames ||
        a?.codec_name !== 'aac' || a.channels !== 2 || !(Math.abs(+a.duration - meta.seconds) <= 1 / FPS) ||
        !(Math.abs(+v.duration - meta.seconds) <= 1 / FPS + 1e-6)) throw new Error('MP4 verification failed');
    console.log(JSON.stringify({ wav, video, fps: FPS, frames: meta.frames, seconds: meta.seconds }));
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
