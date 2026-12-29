# 合成音色与可选的本地音色库

**仓库不提供任何音频文件。** 默认播放、编曲和导出都能使用代码生成的音色，无需下载录音库。先用合成模式确认乐谱和演奏，再根据需要在自己的工作副本导入有权使用的录音。

## 选择音源

| 入口 | 默认合成 | 可选录音 |
| --- | --- | --- |
| [编曲台](../studio/README.md) | 打开 `/studio/`，通过 [synth.js](../assets/engine/synth.js) 生成乐器音色 | 完成本地导入后打开 `/studio/?samples=1` |
| [命令行渲染器](../docs/render.zh-CN.md) | `node scripts/render.cjs song.json take-01` | `TRUETOUCH_SAMPLES=1 node scripts/render.cjs song.json take-02` |
| 自定义乐团页面 | 按顺序加载 `truetouch.js`、`orchestra.js`、`synth.js`，调用 `O.render(perf)` | 用 `O.render(perf, { dirs })` 指向已经存在的录音目录 |
| 自定义基础引擎页面 | 使用 `fpf` 公式钢琴、`pluck` 拨弦或 `bell` 钟类 | 在 `TT.render` 中为其他乐器提供目录 |

编曲台和命令行在启用本地录音后，会尝试按乐器读取采样。目录缺失或无法解码时，该乐器回退到合成音色。若需要核实录音是否生效，请同时查看控制台提示。

命令行示例使用已有的歌曲文件和两个尚不存在的输出目录。切换音源后重新测量声部平衡和余音。浏览器只在读入录音时才需要支持对应文件的解码格式。命令行的 MP4 编码始终需要 FFmpeg。

## 需要录音时再导入

已有 MuseScore General 音色库的用户可以在仓库根目录运行以下命令。

```sh
python3 scripts/get_samples.py --sf2 work/MuseScore_General.sf2
```

也可显式运行 `python3 scripts/get_samples.py` 下载脚本指定的 SoundFont，约 216 MB。脚本将音色写入当前工作副本的 `assets/samples/`，生成清单和音频。已有同名录音时先保留副本。使用 `--no-encode` 可以保留 WAV。需要 AAC 压缩时准备 FFmpeg 或 afconvert。

默认提取配置为 **34 组**，由 [orchestra.table.tsv](../assets/samples/orchestra.table.tsv) 的 28 行乐器配置和 [get_samples.py](../scripts/get_samples.py) 中另行处理的钢琴、独奏小提琴、中提琴、大提琴、弦乐合奏和圆号组成。该数字表示可提取的音色组数。多力度录音另行配置，详见[导入与校音](timbres.md)。

## 自定义页面的目录映射

导入后每组有一份 `manifest.tsv` 和若干音频文件。基础引擎的常用键如下。这里假设入口 HTML 位于仓库根目录，子目录页面需相应调整 URL。

```js
const dirs = {
  pf: 'assets/samples/piano',
  vn: 'assets/samples/violin',
  va: 'assets/samples/viola',
  vc: 'assets/samples/cello',
  ens: 'assets/samples/ensemble',
  hn: 'assets/samples/horn'
}
```

乐团谱面的 `inst` 是声部键，`O.render` 则按各音色层的 `k` 查找目录。可通过 `O.toVoices(perf.events)` 查看实际展开的键。第一小提琴可能同时需要两组音色，拨弦又会换用另一组。

| 乐团声部 | 音色键 | 导入后的目录名 |
| --- | --- | --- |
| `pf` 钢琴 | `pf` | `piano` |
| `v1 v2` 第一、第二小提琴 | `strs vn` | `strs violin` |
| `vl` 中提琴 | `strs va` | `strs viola` |
| `vc` 大提琴 | `vc strs` | `cello strs` |
| `cb` 低音提琴 | `cb` | `cb` |
| 各弦乐的 `pizz` | `pzz` | `pzz` |
| `fl pc ob eh cl bn` 木管 | 同声部键 | 同音色键 |
| `hn` 圆号 | `hns` | `hns` |
| `tp tb tu` 小号、长号、大号 | 同声部键 | 同音色键 |
| `so al te ba` 人声 | 合唱 `cha cho`，独唱 `vox` | 同音色键 |
| `hp ce gl xy` 竖琴、钢片琴、钟琴、木琴 | 同声部键 | 同音色键 |
| `tim sn bd cr sp tri tm` 打击乐 | 同声部键 | 同音色键 |

自定义乐团页面可仅配置已有目录，其余键由 `synth.js` 计算。配置了不存在的路径会触发读取错误。部分特色音色未列入提取表，可继续使用合成音色。乐团渲染结果的 `out.stats.computed` 列出实际通过代码生成的音色键。

## 素材管理

单独保存外部库的版本、来源、授权文本、作者、使用文件和修改。核对录音再分发条件，避免将工作副本内生成的采样、下载缓存或音视频成品提交到源码仓库。项目的 MIT 许可不改变另行取得的录音所附条件。
