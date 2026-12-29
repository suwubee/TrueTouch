# 在命令行导出 WAV 和 MP4

使用场景是批量出片或在无桌面的机器上渲染。输入可以是[编曲台](../studio/README.md)的「保存」文件，也可以是文本 AI 返回的 JSON 指令数组。[渲染脚本](../scripts/render.cjs)与页面共用编曲、混音和画面引擎。

## 准备环境

在仓库根目录工作。需要 Node.js、npm、Chromium 或 Chrome，以及带有 libx264 和 AAC 编码器的 FFmpeg。请让 `ffmpeg` 和 `ffprobe` 都能从 PATH 启动。中文片名还需要浏览器能找到中文字体。

```sh
npm ci --include=dev
npx playwright install chromium
```

已有浏览器时可以跳过第二条命令，用 `CHROME` 指定可执行文件的完整路径。默认用公式合成音色。若已按[音色说明](../references/sound-libraries.md)导入本地录音，可设置环境变量 TRUETOUCH_SAMPLES=1。播放 M4A 录音需要支持 AAC 解码。此脚本仅在安装依赖时可能需要联网。渲染期间 Playwright 在浏览器内部处理回环地址上的静态资源请求，拦截其他地址，不监听端口。输入 JSON 作为数据传入，过程中无需模型服务、API 密钥或上传文件。

## 运行

```sh
node scripts/render.cjs song.json take-01
node scripts/render.cjs ops.json take-02
```

每次指定一个尚不存在的输出目录，其父目录必须已经存在。即使目录为空，脚本也会拒绝覆盖。输入文件名为 `-` 时从标准输入读取。以下是一条可直接运行的验收命令。

```sh
printf '%s\n' '[{"op":"setMeta","bpm":230,"bars":4,"title":"Render"},{"op":"generateMelody","seed":37}]' | node scripts/render.cjs - check-01
```

指令数组按顺序应用到 `StudioCore.newSong()`，使用与 AI 编曲面板相同的检查规则。若要渲染对已有作品的改动，请先在编曲台中应用指令并保存完整歌曲，再把保存的文件交给脚本。空曲或无声混音会导致命令失败。失败时可能保留空目录或已写出的部分文件，重试请使用新目录。

## 输出与验收

- `mix.wav` 为 44.1 kHz 双声道 PCM。音频按编曲台的音量、声像、摇摆与轨道开关混音，结尾保留 2.5 秒余音。
- `video.mp4` 为 1280 × 720、30 fps、H.264 和双声道 AAC。每帧的时间等于帧序号除以 30。画面按相同乐谱事件和音频包络绘制，PNG 帧直接传给 FFmpeg。视频音轨来自刚导出的 WAV。
- 命令成功时输出包含路径、帧数、帧率和音频时长的 JSON。脚本通过 ffprobe 检查编码、尺寸、帧数、声道和时长。视频帧数向上取整，画面与混音时长的差值应在一帧以内。

上面的验收命令应得到约 6.674 秒的混音和 201 帧画面。可另行检查流信息并完整解码一遍。

```sh
ffprobe -v error -show_entries stream=codec_name,width,height,channels,avg_frame_rate,nb_frames,duration -of json check-01/video.mp4
ffmpeg -v error -xerror -i check-01/video.mp4 -f null -
```

测试环境为 Linux、Node.js 24、Playwright 和 Chromium。帧时间由乐谱决定，实际渲染耗时随曲长、声部数量和机器性能变化。
