# 旋律实验室

用一组可读的规则写出单声部旋律，测量它的节奏、轮廓和反复，再送进 [Studio](../studio/README.md) 试听与配器。Python 3.8 以上版本即可运行，无需音色库、模型或外部曲库。以下命令从仓库根目录执行。

## 生成与试听

```sh
python3 -m lab styles
python3 -m lab generate --style G06 --seed 17 --studio
```

复制第二条命令输出的整个 JSON 数组，在编曲台新建工程，打开「AI 编曲」，粘贴后点击「检查指令」。核对预览，再点击「应用并关闭」。这组操作会调整全曲的调、拍号、速度、小节数和摇摆，替换指定旋律轨并重新配和弦。已有工程可先保存副本，按实际轨道 ID 指定 `--track`，默认是新建工程中的 `t5`。

实验室有 25 组风格参数，包括乐句结构、和声计划、音域和节奏单元。23 组可以直接送到 Studio。两组 2/4 拍参数 G15 和 G24 仅供实验室使用。Studio 当前支持 4/4、3/4 和 6/8，自动配和弦会按小节生成三和弦，原计划中的七和弦和小节内换和弦会随之改变。

## 分析与比较

去掉 `--studio` 就会得到实验室的主题 JSON。以下命令把一份主题直接送去分析，不在磁盘上创建文件。

```sh
python3 -m lab generate --style G06 --seed 17 | python3 -m lab analyse -
```

也可以把生成结果另存到自己的工作目录，再将文件名传给 `analyse` 或 `compare`。后者接受两个主题文件。Python 中可以直接操作这些数据。

```python
from lab.api import analyse, compare, generate, studio_ops

first = generate("G06", seed=17)
second = generate("G13", seed=18, avoid=[first])
print(analyse(first)["rhythm"])
print(compare(first, second))
operations = studio_ops(first, track="t5")
```

- `generate` 默认尝试 64 次。候选先确定乐句、和声与节奏，再把动机变形、连接到终止音，按音域、跳进和重复等条件排序。可用 `--tries` 修改次数，同一版本和参数下可用种子复现结果。
- `--avoid 文件名` 可重复传入。它排除和指定主题共享连续六个音程的候选，移调后仍会命中。这个局部筛查不能证明旋律独创，最终需自行试听和复核。
- `analyse` 返回核心句、节奏、开头动机、旋律和谱面统计。核心句按相邻音程与起音间隔匹配，重复位置互不重叠。长句至少 8 个音并出现两次，短动机为 4–12 个音并至少出现三次。找不到时省略对应字段。音符少于 6 个时 `line` 为 `null`。
- `compare` 的 `bar_jaccard` 和 `interval_jaccard` 越接近 1，共有的小节节奏和三音程片段越多。`time_distance` 比较按秒分组的起音间隔分布，0 表示分布相同，1 表示两者没有共用的时间区间。无法计算时返回 `null`。

## 数据和源码

主题 JSON 包含 `mode`（`major` 或 `minor`）、`meter`、`bpm`、`root` 和 `bars`。速度统一按每分钟四分音符数计，`root` 是主音的 MIDI 音高。`bars` 从外到内依次为各小节、各音符、`[四分音符时值, 相对主音的半音数]`，音高为空值表示休止。每小节总时值应与拍号相符。如有弱起，可在主题上标记 `pickup: true`，首小节应短于整小节，Studio 导出仅接受整小节。

| 模块 | 用途 |
| --- | --- |
| [api.py](api.py) | 验证主题，将相对音高和时值转换为 MIDI 音高与绝对起拍，生成 Studio 操作 |
| [styles.py](styles.py) 与 [melody.py](melody.py) | 风格参数、动机、乐句生成、声部音区与候选排序 |
| [laws.py](laws.py) | 节拍权重、和弦音、旋律轮廓与小节间的重复关系 |
| [core.py](core.py) 与 [motif.py](motif.py) | 核心句、动机复杂度与节拍重音 |
| [rhythm.py](rhythm.py) 与 [measure.py](measure.py) | 节奏对比、谱面密度、高低声部和音域 |

本目录从原有实验中提取通用方法，去掉了指定曲目、语料加载器和依赖私有统计表的评分项。生成结果与早期批量实验可能不同。方法演变见[设计沿革](../docs/design-history.zh-CN.md)。

## 验证

```sh
python3 -B -m unittest discover -s lab -p 'test_*.py'
```

测试用程序生成输入。安装 Node.js 并保留同级 `studio/core.js` 时，集成测试还会把所有兼容拍号的生成结果送入编曲台，检查指令执行、工程校验与事件编译。缺少任一条件时会跳过这项检查。
