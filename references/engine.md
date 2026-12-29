# 浏览器引擎接口

加载顺序为 [truetouch.js](../assets/engine/truetouch.js)、[orchestra.js](../assets/engine/orchestra.js)、[synth.js](../assets/engine/synth.js)。仓库不含录音。默认乐团模式通过第三个脚本按需合成音色，直接调用 `O.render(perf)` 即可。基础引擎也可独立使用公式音色。通过 HTTP 提供页面和资源。

下文记 `TT = window.TrueTouch`、`O = TT.Orchestra`。不依赖外部 AI 服务即可演奏一份已有的乐谱。文本模型只要交付数据。应用应检查数据，再调用本地函数。不要直接执行模型返回的任意脚本。

下文针对直接调用引擎的自定义页面。[编曲台](../studio/README.md) 通过自己的音频模块调用合成音源或可选的本地录音，页面的数据格式和轨道混音参数见其单独说明。

## 从谱面到声音

| 步骤 | 调用 | 输入与结果 |
| --- | --- | --- |
| 演奏 | `TT.perform(notes, plan)` 或 `O.perform(notes, plan)` | 以拍记谱，得到以秒计的 `perf.events` |
| 合成 | `await TT.render(perf, options)` 或 `await O.render(perf, options)` | 选用同一套引擎，得到 `out.L` 和 `out.R` 两个 44.1 kHz 的 Float32Array |
| 分析 | `TT.measure(perf, out, {climax})` | 相对响度、频带能量、峰值和钢琴制音器指标 |
| 校准 | `TT.calibrate(plan, report)` | 原地更新 `plan.sections[].f`，重新演奏与渲染才会生效 |
| 播放 | `TT.play(out, onEnd, from)` | 从第 `from` 秒起播，返回对象的 `time()` 给出当前秒数，`TT.stop()` 停止 |
| 画面 | `TT.visual(perf, out, options)` 或 `O.visual(perf, out, options)` | 得到 `draw(ctx, width, height, seconds)`，供画布和导出共用 |
| 导出 | `TT.encodeWav(out.L, out.R)` 或 `await TT.exportMp4(out, draw, options)` | 前者返回 WAV Blob，后者返回含 `blob`、`bytes`、`seconds` 和 `route` 的对象 |

浏览器需要支持 Web Audio。本地导入录音时，还需支持相应的解码格式。乐团渲染还需要 Web Worker，页面安全策略要允许引擎创建 Blob Worker。共用 Worker 的渲染应串行执行。一个任务结束后可调用 `O.closeWorkers()` 释放乐团计算线程。切换同名采样目录时，先关闭 Worker。原路径下替换文件时刷新页面，避免重用旧缓存。

## 谱面约定

| 字段 | 类型和单位 | 约定 |
| --- | --- | --- |
| `inst` | 字符串 | 基础引擎用音色键，乐团用 `O.PARTS` 的声部键 |
| `voice` | 字符串 | `mel` 主旋律、`counter` 对位、`inner` 内声部、`bass` 低音、`perc` 打击乐。钢琴伴奏也常用 `acc` |
| `line` | 字符串或数字 | 独立旋律线的标识。乐团同度或八度叠奏可共用，独立的和声线各自编号 |
| `xb`、`lb` | 拍 | 从零开始的绝对起拍与正时值，允许分数。休止通过空出的拍位表示 |
| `m` | MIDI 音高 | 整数 0–127，中央 C 为 60。再检查实际乐器音域 |
| `v` | 力度 | 建议大于 0 且不超过 1。控制亮度、幅度及可用的力度层 |
| `g` | 线性增益 | 默认 1。若干路径把 0 当作默认值，要静音请过滤事件 |
| `roll` | 秒 | 有意错开的起音，适用于钢琴等支持该属性的乐器 |

检查每个数值是否有限，确保起拍非负、时值为正、声部有效且有至少一个音符。使用受控的乐器和奏法列表。给外部数据设置合理的总时长、音符数与同时发声数上限，避免浏览器耗尽内存。

### 两条路径的区别

| 项目 | `TT` | `O` |
| --- | --- | --- |
| 小节拍数默认值 | 4 | 6 |
| 钢琴 | `pf` 录音或 `fpf` 公式 | `pf`，支持 `sing`、`touch` |
| 钢琴踏板变更 | `plan.changes` | `plan.pedal.changes` |
| 独奏弓弦 | `vn va vc`，用 `type` 标记弓法 | `v1 v2 vl vc cb`，用 `art` 和 `solo` |
| 钢琴 `art` | 数字，非连奏键按住的时值比例 | 同左，不能传乐团奏法字符串 |
| 其他奏法 | 持续采样用 `leg`、`sw`，公式拨弦用 `tone`、`damp` | 非钢琴持续声部用 `art` 字符串，打击乐可用 `ring` 秒 |
| 不使用录音时 | 仅用 `fpf pluck bell` | 加载 `synth.js` 并省略 `dirs` |

详见[真奏层](truetouch.md)、[乐团](orchestration.md)和[采样映射](sound-libraries.md)。

## 演奏计划

始终显式填写正数 `bpm`、`beatsPerBar`、`bars` 和非零整数 `seed`。`bpm` 与 `xb` 必须用同一单位。例如以八分音符为一拍记录 6/8，附点四分音符的速度要乘三。多段作品还要提供按时间排列的 `sections`。

- `id` 是唯一段名，`from`、`to` 是从零开始的小节边界，左闭右开。各段首尾相接，覆盖整首。遗漏区间会回落到最后一段的设置。
- `f: [start, end]` 是段内线性插值的力度倍率。`dB` 是相对目标，校准会改变倍率。不要给纯静音段设置有限的响度目标。
- 基础引擎使用 `texture` 控制踏板。乐团使用 `ensemble` 控制合奏，`retune` 控制管弦采样音准，两项可以独立开关。
- `tail` 是额外尾音秒数，基础引擎默认 2.5，乐团默认 3.2。确认结尾休止和混响留有足够时间，最后以 PCM 长度 `out.seconds` 核对实际文件。
- `tempo` 接受由拍位返回正数的函数，返回每拍时长倍率。1.1 表示同一拍用时增加 10%。`TT.tempoCurve` 接受 `phraseBeats`、`peak`、`spans`、`peaks`、`ritFrom`、`ritBeats` 和 `ritAmount`。对于外部 JSON，在应用中从允许的参数构造函数。

`TT.timeMap(plan, totalBeats)` 以 1/96 拍为步长积分。演奏结果中的 `tAt(xb)`、`beatAt(t)` 和 `barAt(t)` 保留该映射。标注小节用 `perf.tAt(bar * perf.beatsPerBar)`。画面中的单个起音用 `event.t`，它还包含触键或合奏偏差。`event.dur` 是演奏时长，实际响声还会受制音和混响影响。

## 渲染和播放

使用本地录音时，`options.dirs` 从采样键映射到目录 URL，按需加载。`raw: true` 跳过母带归一化，`onProgress(p)` 反馈渲染进度。基础引擎的 `onLoad(p, done, total)` 报告加载比例，乐团的 `onLoad(n)` 报告已处理条数。基础引擎 `mix` 可逐组覆盖 `g`、`send`、`pan`。乐团按舞台座位定位，`only` 接受演奏事件过滤函数。大编制先做短段试渲染，再评估全曲，立体声 PCM 每分钟本身约占 20 MiB，分组工作缓冲还要额外内存。

`TT.seekBar(input, { now, end, marks, seconds, ticks, onScrub, onSeek })` 连接时间轴。拖动时只更新预览，松开时从目标秒数重新播放。画面文字先等待 `TT.fontsReady(text, fonts)`。视频编码依赖浏览器能力与页面载入的封装器。检查实际返回的 `route` 和媒体类型，再用 `TT.saveBlob` 下载或在已配置接收端时调用 `TT.postBlob`。导出后见[检查清单](checks.md)。
