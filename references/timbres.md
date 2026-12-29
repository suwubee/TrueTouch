# 接入音色、测量音准和设计合成音色

仓库仅提供音色算法和导入工具，不含音频文件。默认使用 [synth.js](../assets/engine/synth.js) 即可试听和导出。以下录音导入流程可选，先在单独的导入目录中处理已获许可的录音。保留原文件与原许可，试听通过后再修改页面使用的目录。本文中的 `work` 是自选的工作目录，命令从仓库根目录运行。

## 每组录音的清单

`manifest.tsv` 为制表符分隔的 UTF-8 文本，第一行为字段名。完成本地导入后可查看 `assets/samples/piano/manifest.tsv` 和 `assets/samples/fl/manifest.tsv`，分别了解击奏与持续音的列结构。

| 字段 | 单位和用途 |
| --- | --- |
| `file` | 相对文件名。省略扩展名时加载器补 `.m4a`。WAV 等格式请写完整文件名 |
| `root`、`tune` | MIDI 根音和音分校正。默认估计的录音音高为 `root − tune / 100` |
| `klo`、`khi` | 键位区间，钢琴选区时使用 |
| `seconds`、`rate`、`ch` | 音频长度、采样率和声道数。浏览器解码后引擎以 44.1 kHz 工作 |
| `layer` | 击奏类钢琴录音的 `MF` 或 `FF`，至少需要 `MF` |
| `loopStart`、`loopLen` | 以秒计的循环起点和长度，普通持续录音的长度为 0 表示不循环 |
| `pitch`、`pitch0` | 可选的实测持续段与起音段音高，单位为可带小数的 MIDI 音高 |
| `dyn`、`dynV`、`on` | 乐团多力度录音的层名、代表力度和起音时间 |

基础引擎的击奏类键除 `pf` 外要登记到 `plan.struck`。弓弦类在首次载入前调用 `TT.BOWED.add(key)`，长录音会先平滑原有揉弦，再由演奏层控制。普通持续音直接配置 `dirs[key]`。乐团另有声部表和采样层，参阅[音色映射](sound-libraries.md)。

## SFZ

```sh
python3 scripts/sfz_import.py work/keys.sfz work/keys --kind piano --vel 64,110
python3 scripts/sfz_import.py work/wind.sfz work/wind --kind sustain --vel 64
```

输出目录需要尚未存在。默认击奏取两个力度，持续音取一个。`--rr` 选择轮换序号，`--max-seconds` 限制时长，`--encode` 通过 FFmpeg 转为 AAC。对于不转码的非 WAV 输入，裁切和起点偏移可能不生效。导入器会跳过释放触发区，复杂音源的脚本与效果器需要额外处理。核对输入文件里的 `#include` 和采样路径，避免将无关素材带入发布目录。

## SoundFont 2

```sh
python3 scripts/sf2_zones.py work/bank.sf2 --list
python3 scripts/sf2_zones.py work/bank.sf2 0 0 --zones work/zones.tsv
```

第二条命令中的两个整数是 bank 与 program，按第一条命令的实际输出选择。然后按音色类型执行相应提取器。

| 工具 | 输入与输出 |
| --- | --- |
| [sf2_extract_piano.py](../scripts/sf2_extract_piano.py) | `file.sf2 zones.tsv outDir`。按文件名匹配立体声与力度层，其他命名用 `--pattern` 和 `--layers` 调整 |
| [sf2_extract_loop.py](../scripts/sf2_extract_loop.py) | `file.sf2 zones.tsv outDir prefix`。展开持续音循环，可追加力度、最低与最高根音和秒数 |
| [sf2_extract_orchestra.py](../scripts/sf2_extract_orchestra.py) | `file.sf2 table.tsv outDir`。按表逐组处理持续、衰减、自然余音及无固定音高的录音 |

低层 SF2 提取器写出 WAV，清单中的文件名可能省略扩展名。发布前将清单的 `file` 写成实际的 `.wav` 文件名，或将录音编码成同名 `.m4a`。通过 `python3 scripts/get_samples.py --sf2 work/MuseScore_General.sf2` 可执行项目预设的提取、测音和编码流程，`--no-encode` 保留 WAV。这个流程会写入仓库的 `assets/samples`，日常播放无需运行。

## 录音音准

`python3 scripts/pitch_measure.py work/wind` 会**改写该目录的清单**。也可给出包含多组采样的父目录，脚本只查一级子目录。输入应满足脚本的原始 WAV 或 M4A 命名约定。压缩录音解码需要 FFmpeg 或系统提供的 afconvert。

算法按相邻窗的谐波相位变化估计频率，以谐波能量加权，每 10 毫秒采样一次，再取持续段中位数。第二种估计若相差超过约 5 音分，就保留空值。部分拨弦、钟鼓和非谐波打击乐会跳过。别把空值填成 0。

`plan.retune = true` 只在乐团的非钢琴录音上读取实测列。普通短于半秒的音使用头 0.45 秒的 `pitch0`，长音使用 `pitch`。经过揉弦平滑的 `vn va vc` 使用持续段音高。缺少测量值时保留 `tune`。开启此选项还可能改变相邻录音的选取顺序。

查看 `out.stats.retune` 中的 `measured`、`recordings` 和 `none`，分别表示有测量值的录音数、参与统计的录音数以及整组没有测量值的键。排查音准时先关闭合奏偏差，逐个检查音区。基础引擎直接使用 `tune`。

## 多力度录音

可选的 [dyn_import.py](../scripts/dyn_import.py) 读取 TinySOL 格式的目录和元数据，截取起音、寻找循环点并生成力度层。录音本身需另行取得并核对使用条件。若已有解包目录，可使用以下命令在独立位置处理少量乐器。

```sh
python3 scripts/dyn_import.py work/TinySOL work/TinySOL_metadata.csv work/dyn --only fl,ob --jobs 2
```

检查生成文件的扩展名和清单后，设置 `dirs.dyn = O.dynDirs(root)`，其中 `root` 是动态录音目录的 URL。还要启用 `plan.ensemble` 并保留 `layers`。可用键见 `O.DYN_KEYS`。试听同一音高在相邻力度之间是否发生突兀的音色变化，检查音量是否因相位抵消而下陷。缺少合适力度层时保留基础音色。

## 公式音色

基础引擎包含公式钢琴 `fpf`、拨弦 `pluck` 和钟类 `bell`。拨弦采用 Karplus–Strong 延迟反馈，`tone` 可选 `harp`、`guitar`、`pizz`。钟类用 `celesta` 或 `glock`，以不同衰减速度的分音表现材质。`damp` 表示止音前的拍数。乐团的 [synth.js](../assets/engine/synth.js) 则按采样键生成内存音库。

如果要新增公式乐器，先明确激励、共鸣、能量衰减、演奏动作和可用音区。检查高音分音是否超过采样率的一半，低音是否只有基频，起音是否每次完全相同。基础引擎需同时更新 `perform`、`toPayload`、`render` 的采样检查和 `dspFactory` 分派。Worker 使用函数源码独立运行，依赖的常量与辅助函数应在工厂内部可用。
