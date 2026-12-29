# 分轨、响度校准和交付检查

## 先确认默认合成路径

首次验证无需下载录音。通过 HTTP 打开 `/studio/`，播放、停止并导出 WAV，按[命令行渲染说明](../docs/render.zh-CN.md)复核视频。使用默认合成时不要设置 `TRUETOUCH_SAMPLES`。若要比较录音音色，先按[音色库说明](sound-libraries.md)在本地导入，再用 `/studio/?samples=1` 或 `TRUETOUCH_SAMPLES=1` 重渲染同一份歌曲。两次输出分别保存。

## 先固定要比较的版本

保存乐谱、随机种子、速度曲线、踏板设置、音源模式与引擎版本。保留至少一个听者已确认的短段作为对照。每次改动写清受影响的小节、期望改善的听感、要保留的内容和如何复核。

1. 只改演奏时，逐音比较主奏的 `line`、`xb`、`lb` 和 `m`。`O.rhythmCheck(line, beatsPerBar)` 还能报告起音型数、重复率、熵、落拍比例和切分程度。汇总值相同仍要比对原谱。
2. 只改音色时，检查 `perf.events` 的起音与时长，核对合成音色键或自选采样。不同浏览器解码同一录音可能有细微差别。
3. 只改空间或母带时，保留相同的演奏事件。用相近的回放响度试听，检查改动对弱段、高潮和结束处的影响。

## 在同一电平基准下比较

单独给每个声部做峰值归一化会抹掉编曲时设定的声部差。使用同一份 `perf`、相同音源配置和混响选项，串行渲染分轨。

```js
async function rawStem(O, perf, options, voice) {
  return O.render(perf, {
    ...options,
    raw: true,
    only: e => e.voice === voice
  })
}

function rmsDb(TT, out, start, end) {
  const a = Math.max(0, Math.floor(start * TT.SR))
  const b = Math.min(out.L.length, Math.floor(end * TT.SR))
  if (b <= a) throw new RangeError('Empty measurement window')
  let energy = 0
  for (let i = a; i < b; i++) {
    energy += out.L[i] ** 2 + out.R[i] ** 2
  }
  return 10 * Math.log10(energy / (2 * (b - a)))
}
```

选择两个声部都在活动的窗口，计算主奏的 `rmsDb` 减去另一声部的值。每段首尾用 `perf.tAt(bar * perf.beatsPerBar)` 定位。遇到静音要单独标注，避免拿无穷值调参。多个分轨都很长时，先计算并保留每段电平，再释放缓冲。

`O.stem(notes, plan, keep, options)` 也会强制 `raw: true`，但它先筛音符、再重新演奏。随机序列分配、跟奏和尾长都可能随之改变。逐事件对照优先使用上面的过滤方式。基础引擎可将 `perf.events` 过滤后放进 `perf` 的浅拷贝，再传给 `TT.render`。两条路径的 `raw` 仍包含混响和已启用的扬声器处理。

### 层次调整

主旋律需要清楚突出的情况下，可以先尝试以下段内 RMS 差。对话、赋格或刻意让低声部领奏的段落，优先按创作目标调整。

| 比较对象 | 主奏高出的参考值 |
| --- | ---: |
| 对位 | 3 dB |
| 内声部 | 6 dB |
| 低音 | 1.5 dB |
| 打击乐 | 5 dB |
| 单独的钢琴伴奏 | 6–10 dB |

电平差合适仍听不清时，检查频段重叠、同拍重击、各乐器起音的快慢。先尝试移开内声部的音区或让出主句重音。若只需降低伴奏 3 dB，将其原有 `g` 乘以 `10 ** (-3 / 20)`，约为 0.708。

## 校准每一段

`TT.measure(perf, out)` 默认以首个 `dB: 0` 的段为基准，找不到时使用第一段。也可通过第三个参数 `{ climax: id }` 显式指定。末段的测量一直延伸到 `perf.finalEnd`，尾音长度会影响平均值。

1. 先渲染全曲。确认参考段有声音，`out.stats.nan` 为零，所有用于校准的 `levels_dB` 都是有限值。
2. 计算每段的 `targets_dB − levels_dB`。如果目标是匹配预设动态，可把各段偏差不超过 0.5 dB 当作停止条件。
3. 调用 `TT.calibrate(plan, report)`，将段首和段尾的力度系数乘以 `10 ** (偏差 / 44)`，并限制在 0.05–1.6。这个近似来自钢琴振幅随力度约按 2.2 次方增长。
4. 用更新后的 `plan` 重做 `perform → render → measure`。先尝试两到四轮。若不收敛，检查静音、力度上限、乐器层的切换和跨段混响。保存最后一次已验证的倍率，重听过渡和段内强弱。

## 读测量报告

| 字段 | 含义和限制 |
| --- | --- |
| `levels_dB`、`targets_dB` | 相对参考段的双声道 RMS 和设计目标，单位 dB。不能直接当成平台 LUFS |
| `loudestAt` | 最响约 3 秒窗口的中心在全曲中的相对位置。短于窗口的渲染不适合判断高潮 |
| `peak_dBFS` | 左右声道的最大采样峰值。默认母带峰值目标系数 0.84，软限制与尾部淡出还会改变实际峰值 |
| `spectrum[id].body` | 150–400 Hz 相对全频段的能量，用于比较低中频厚度 |
| `spectrum[id].harsh` | 2–5 kHz 相对 250–1000 Hz 的能量，用于定位差异。是否刺耳还需试听 |
| `ringAfterKeyUp_s` | 各声部放键后制音器模型降至 −30 dB 的中位时间 |
| `sameKeyWithin0_5s`、`maxStrikesOneKey4s` | 半秒内重复和四秒内单键最大击键数。先确认重复是否为刻意写法 |

## 导出与复核

- WAV 或 MP4 文件用 `python3 scripts/media_check.py out/file.wav` 或 `python3 scripts/media_check.py out/file.mp4` 复查。压缩音轨需要 FFmpeg 或 afconvert 解码。浏览器也可用 `await TT.checkMedia(url)` 检查支持解码的文件。
- 检查声道、时长、音轨、解码峰值和满幅样本数。一般可先把满幅样本数为零、解码峰值低于 −1 dBFS 作为留余量的目标。采样峰值无法替代真峰值测量。
- 检查预览与导出的开头、段落交界和尾音，确认标题和文字没有因字体未加载而变化。实时录制回退可能生成 WebM，以 `blob.type` 为准。
- [page-audit.js](../scripts/page-audit.js) 和 [measure-render.js](../scripts/measure-render.js) 面向提供相应接口的宿主页面，先核对脚本头部的约定。普通引擎接入直接使用 `TT.measure` 和 `O.ensembleCheck` 即可。
