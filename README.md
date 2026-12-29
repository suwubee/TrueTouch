# TrueTouch

**用代码写旋律，在浏览器里编曲，把同一份谱渲染成音乐和视频。**

TrueTouch is an open-source toolkit for composing with code and text models. Edit a score in the browser, synthesize instruments locally, and export a stereo WAV or a synchronized music video. No audio files, model API keys or remote inference services are required.

![TrueTouch 编曲台。上方按小节编辑和弦和力度，中间排列乐器声部，底部编辑鼓点。](docs/studio.png)

你可以让文本模型把「保留主旋律，副歌加入弦乐，最后四小节逐渐收弱」拆成一组编辑操作。每个音都有音高、起点、时值和力度。检查模型给出的修改，试听后可以整批撤销，或只改某个小节。

## 打开编曲台

```sh
git clone https://github.com/suwubee/TrueTouch.git
cd TrueTouch
python3 -m http.server 8773 --bind 127.0.0.1
```

打开 [http://127.0.0.1:8773/studio/](http://127.0.0.1:8773/studio/)，按空格播放。点轨道上的小节格子可以让一件乐器退出或重新加入，点轨名可以改旋律、节奏或配器。用「保存」下载可编辑的工程 JSON。

网页直接加载 JavaScript。默认音色由公式合成，首播时按需计算。**仓库没有内置作品、第三方录音或生成的音频。** 已有可用的音色库时，可按[音色接入说明](references/sound-libraries.md)在本地启用。

## 试一次 AI 编曲

打开「AI 编曲」，将歌曲上下文和要求复制给你选用的文本模型，粘贴它返回的 JSON。也可以先粘贴下列操作，听听速度、弦乐铺底和力度的变化。

```json
[
  {"op":"setMeta","bpm":96},
  {"op":"applyOrch","id":"strPad"},
  {"op":"applyIntensity","shape":"rise","lo":0.4,"hi":0.85}
]
```

点击「检查指令」，核对预览再应用。出错时整批不生效。页面不直连模型，不执行返回的代码。上下文中有标题、轨道及旋律音符，发送给第三方前请自行确认。详见[编辑器和 24 种操作](studio/README.md)。

## 用代码生成，再渲染

```sh
python3 -m lab styles
python3 -m lab generate --style G06 --seed 17 --studio
```

第二条命令输出一组能粘贴到新工程的编辑指令。固定随机种子，改变节奏和乐句参数，可以比较两次生成的差异。实验室提供 25 组规则，其中 23 组支持直接送到编曲台，另外两组使用 2/4 拍。

编曲台可以直接下载 WAV 和视频。浏览器决定实时录制时可用的编码。需要固定的 H.264 和 AAC 格式时，准备 Node.js、FFmpeg 和 Chromium，再运行下列命令。

```sh
npm ci
npx playwright install chromium
python3 -m lab generate --style G06 --seed 17 --studio | node scripts/render.cjs - take-01
```

输出目录必须是新目录。`take-01/mix.wav` 与 `take-01/video.mp4` 共用一次混音。保存过的工程也可以用 `node scripts/render.cjs song.json take-02` 渲染。见[视频导出与验收](docs/render.zh-CN.md)。

## 按用途找组件

| 想做什么 | 入口 | 关键约定 |
| --- | --- | --- |
| 设计能反复辨认的主题 | [旋律实验室](lab/README.md) · [作曲方法](references/composition.md) | 比较节奏型、重复动机、音程与轮廓 |
| 让文本模型改谱 | [编曲工作流](SKILL.md) · [JSON 接口](studio/arrange.js) | 模型给出数据，使用同一套编辑器规则验证 |
| 改速度、和弦、配器 | [Studio 核心](studio/core.js) · [实时混音](studio/audio.js) | 17 种节奏型、26 件乐器、16 种鼓声、8 种风格、9 种交响编配 |
| 写钢琴、弦乐与交响总谱 | [演奏引擎](references/engine.md) · [配器](references/orchestration.md) | 在拍位上写谱，渲染前展开为秒，单个声部可独立校验 |
| 调整触键、弓法与空间 | [真奏层](references/truetouch.md) · [合奏](references/ensemble.md) | 处理踏板、换弓、揉弦、声部时差和舞台位置 |
| 接入本地采样或分析自有谱面 | [音色处理](references/timbres.md) · [工具清单](docs/tools.zh-CN.md) | 保留原始授权，分析与导出文件放在工作目录 |
| 复核音量和制作过程 | [检查清单](references/checks.md) · [设计沿革](docs/design-history.zh-CN.md) | 区分历史测量、当前自动化验证和主观试听 |

编曲台的交互混音和全乐团引擎是两条渲染路径。后者可在代码中设置演奏计划、分部和演奏员。编曲台使用更轻量的混音器，CLI 按相同方式还原工程。不同路径的音色和响度可能有差别。

## 开发和验证

```sh
npm test
npm run test:browser
```

第一条使用 Node.js 与 Python 标准库。第二条需要按上文安装依赖，另需 `ffprobe`。可用 `CHROME` 指定浏览器。详见[贡献和发布检查](CONTRIBUTING.md)。

## 许可

代码与项目文档采用 [MIT 许可](LICENSE)。自行导入的音色库、乐谱和演出录音各自遵循其原有许可。[可选音源的署名文本](assets/samples/LICENSE.txt)供导入这些音源时参考。
