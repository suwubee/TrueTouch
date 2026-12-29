// One compiled score feeds both the offline mixer and the picture, including swing.
(function (root) {
  'use strict';

  function timeline(song, score) {
    const seconds = q => q * 60 / song.bpm;
    const melody = new Set(song.tracks.filter(t => t.kind === 'melody').map(t => t.id));
    const silent = new Set(song.tracks.filter(t => t.vol === 0).map(t => t.id));
    const events = score.events.filter(e => !silent.has(e.tr)).map(e => ({
      t: seconds(e.t), dur: Math.max(0.12, seconds(e.d)), v: e.v,
      inst: e.inst, m: e.m ?? 36, voice: melody.has(e.tr) ? 'mel' : 'part',
    }));
    return {
      events, beatsPerBar: score.barQ, tAt: seconds, plan: { seed: song.seed ?? 1 },
      sections: Array.from({ length: Math.ceil(song.bars / 4) }, (_, i) => ({ from: 4 * i })),
    };
  }

  const extension = type => {
    if (type.startsWith('video/mp4')) return 'mp4';
    if (type.startsWith('video/webm')) return 'webm';
    throw new Error('未知的视频格式');
  };
  const api = { timeline, extension };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  root.StudioVideo = api;

  async function exportVideo() {
    const ui = root.StudioUI, audio = root.StudioAudio;
    const button = document.getElementById('exportVideo'), label = button.textContent;
    if (button.disabled) return;
    const song = ui.song();
    button.disabled = true;
    try {
      button.textContent = '正在混音…';
      const score = root.StudioCore.compile(song), perf = timeline(song, score);
      if (!perf.events.length) throw new Error('没有可播放的音符，请检查静音和独奏设置。');
      if (!root.OffscreenCanvas) throw new Error('浏览器缺少 OffscreenCanvas，请升级浏览器。');
      const mix = ui.mixOf(song);
      const out = await audio.renderOffline({ ...score, bpm: song.bpm, mix, tailSec: 2.5 });
      if (!out.peak) throw new Error('混音没有声音，请检查音量和音色。');
      const tt = root.TrueTouch;
      if (tt.SR !== out.sampleRate) throw new Error('采样率不匹配。');
      // Optional local dependency. With no npm installation, use the built-in recorder.
      if (!root.Mp4Muxer && root.VideoEncoder && root.AudioEncoder) {
        try { root.Mp4Muxer = await import('../node_modules/mp4-muxer/build/mp4-muxer.mjs'); }
        catch { /* TrueTouch falls back to MediaRecorder. */ }
      }
      await document.fonts.ready;
      const title = Array.from(song.title);
      const draw = tt.visual(perf, out, {
        title: title.length > 14 ? title.slice(0, 13).join('') + '…' : song.title,
        subtitle: song.meter + '   ·   ' + song.bpm + ' BPM',
      });
      ui.showMsg('正在生成视频，请保持此标签页可见。实时录制可能需要整首曲子的时长。', 'info', 12000);
      const info = await tt.exportMp4(out, draw, {
        W: 1280, H: 720, FPS: 30,
        onProgress(p) { button.textContent = '视频 ' + Math.round(100 * p) + '%'; },
      });
      if (!info.bytes) throw new Error('录制结果为空。');
      const name = ui.fileBase(song.title) + '.' + extension(info.blob.type);
      ui.download(info.blob, name);
      ui.showMsg('已导出 ' + name + '（' + info.route + '）', 'ok');
    } catch (e) {
      ui.showMsg('视频导出失败。' + e.message, 'error', 15000);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }
  document.getElementById('exportVideo').addEventListener('click', exportVideo);
})(globalThis);
