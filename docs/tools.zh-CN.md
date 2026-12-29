# 从自有乐谱到可检查的演奏

下列工具均从仓库根目录调用。把乐谱、录音、分析结果和成片放到 Git 之外。`work/` 是已忽略的临时目录。

## 从 MIDI 或手工转录提取统计量

```sh
mkdir -p work/refs
python3 scripts/midi2tsv.py work/score.mid > work/events.tsv
python3 scripts/analysis/midi2refs.py work/score.mid source "My score" > work/refs/source.data.js
python3 scripts/analysis/build_bundle.py work/refs
python3 scripts/analysis/measure_polyphony.py work/voices.json work/score.mid
```

打开生成的 `work/refs/analysis.bundle.html`，查看音程分布、节奏、乐句和声部特征。文件包含输入谱的音符，只供本地分析。打包器会内联目录里的 `*.data.js`，应使用自己生成的可信输入。多声部统计按总谱顺序读取轨道，少于 50 个音符的轨道不计入。

`midi2refs.py` 支持用最后一个参数指定逗号分隔的轨道序号。旋律轨放在最前面，低音轨放在末尾。`midi2tsv.py` 输出 MIDI 事件，时间单位是 tick，不能直接作为下面手工转录工具的输入。

手工记录 4/4 钢琴谱时，用制表符分隔小节编号、左右手（RH 或 LH）、小节内起点、时值、MIDI 音高。起点和时值用四分音符，休止写 R。常规小节从 1 开始，弱起写在第 0 小节，最后一个可选参数指定弱起长度。

```sh
python3 scripts/analysis/tsv2refs.py work/score.tsv piano "Piano" 96 "0 0" > work/refs/piano.data.js
python3 scripts/analysis/build_bundle.py work/refs
```

PDF 可先用 [pdf2png.py](../scripts/pdf2png.py) 转为图片，供人工读谱。此工具不自动识别音符。实验室的主题特征和重复检测另见 [Lab](../lab/README.md)。

## 演奏页的调试与打包

自定义演奏页可用 [TrueTouch 和 Orchestra 的接口](../references/engine.md)。需要把浏览器输出保存到本机文件夹时，在受信任的工作目录使用下列回环服务。

```sh
python3 scripts/serve_receive.py . work/exports 8772
```

从 `http://127.0.0.1:8772/` 打开自制页面，调用 `TrueTouch.postBlob(blob, 'take-01.wav')`。保存只接受同源请求和新的媒体文件名，按 Ctrl-C 结束。只做试听时使用普通静态服务器即可。

- [measure-render.js](../scripts/measure-render.js) 为提供 `score`、`getRender`、`tAt`、`SECTIONS` 和 `FINAL_END` 的自定义页面测量分段指标。
- [page-audit.js](../scripts/page-audit.js) 需要页面提供总谱与渲染设置。用它比较两次演奏的音符、声部和分轨响度。两个脚本依赖不同的页面对象，不能直接套用到 Studio。
- [build_page.py](../scripts/build_page.py) 把单个自制 HTML 页引用的本地脚本内联，复制显式引用的本地音色目录及许可。输出目录必须尚未创建。Studio 可直接部署 `studio/` 和 `assets/engine/`，同时保留相对路径和使用的说明文件。
- [media_check.py](../scripts/media_check.py) 检查 WAV、M4A、MP4 的声道、峰值与满幅采样数。检查编码后的音频需 FFmpeg 或 macOS 的 afconvert。
- [hash_tree.py](../scripts/hash_tree.py) 生成文件校验清单，用于比较发布前后内容。

音色导入工具会产生录音文件。运行前阅读[音色库](../references/sound-libraries.md)，不要把生成的采样或自带素材提交到公开仓库。
