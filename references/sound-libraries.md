# 录音目录和音色选择

[assets/samples](../assets/samples/) 随仓库提供 47 组录音。使用这些音色无需先下载整套 SoundFont。每组由一份 `manifest.tsv` 和若干短录音组成。先选适合乐谱的乐器，再把需要的采样键映射到 URL。引擎按谱面决定加载哪些组。

## 基础引擎

`TT.render(perf, { dirs })` 使用下列键。这里的路径假设入口 HTML 位于仓库根目录。部署到子目录时，按实际页面 URL 调整相对路径。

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

`bed` 从音符的 `k` 选择弦乐器。只用公式音色 `fpf`、`pluck` 或 `bell` 时无需传录音目录。

## 乐团引擎

`O.perform` 使用声部键，`O.render` 按录音层的 `k` 查目录。弦乐叠奏、拨弦、合唱最容易漏配。声部实际使用的录音可通过 `O.toVoices(perf.events)` 的每项 `k` 检查。动态力度层还有独立的目录映射。

| 乐团声部 | 采样键 | 位于 `assets/samples/` 下的目录 |
| --- | --- | --- |
| `pf` 钢琴 | `pf` | `piano` |
| `v1 v2` 第一、第二小提琴 | `strs vn` | `strs violin` |
| `vl` 中提琴 | `strs va` | `strs viola` |
| `vc` 大提琴 | `vc strs` | `cello strs` |
| `cb` 低音提琴 | `cb` | `cb` |
| 各弦乐的 `pizz` | `pzz` | `pzz` |
| `fl pc ob eh cl bn` 木管 | 同声部键 | 同采样键 |
| `hn` 圆号 | `hns` | `hns` |
| `tp tb tu` 小号、长号、大号 | 同声部键 | 同采样键 |
| `so al te ba` 人声 | 合唱 `cha cho`，独唱 `vox` | 同采样键 |
| `hp ce gl xy` 竖琴、钢片琴、钟琴、木琴 | 同声部键 | 同采样键 |
| `tim sn bd cr sp tri tm wbk` 打击乐 | 同声部键 | 同采样键 |
| `org rog pan shk whi shn` 风琴及特色管乐 | 同声部键 | 同采样键 |
| `gls hal wpd spc` 音垫 | 同声部键 | 同采样键 |

可以从已有的演奏事件生成基础目录表，避免在网页中为每一件乐器重复配置。

```js
function orchestraDirs(perf, base) {
  const names = { pf: 'piano', vn: 'violin', va: 'viola', vc: 'cello' }
  const keys = new Set(TrueTouch.Orchestra.toVoices(perf.events).map(v => v.k))
  return Object.fromEntries(Array.from(keys, k => [k, base + '/' + (names[k] || k)]))
}
```

`base` 为不带尾斜杠的采样根 URL。自定义音色键需自行补充映射。磁盘上有同名目录并不保证它已经登记成乐团声部。新增乐团录音优先考虑替换已有键的目录，或用音符的 `layers` 指向新采样并明确提供目录。

## 原录音与扩展库

随包录音来源和版权声明见 [LICENSE.txt](../assets/samples/LICENSE.txt)。将采样或包含采样的页面重新分发时保留其原有授权和署名。仓库根目录的 MIT 许可仅覆盖项目有权以该许可发布的内容。

- 需要从 SoundFont 重新提取时，先检查 [提取表](../assets/samples/orchestra.table.tsv) 与 [get_samples.py](../scripts/get_samples.py) 中的预设。提取范围由该表、钢琴和单独的循环乐器配置决定。目录里额外保存的音色可能没有对应提取条目。请在独立副本中重建并核对清单。
- 如果手头有其他允许使用的 SF2、SFZ 或多力度录音，可按[导入与校音](timbres.md)接入。TinySOL 的动态力度层属于单独选项，仓库不带这组录音。
- 记录每个外部库的版本、来源、授权文本、作者、实际使用的文件和修改。网页若能直接访问原始录音，还需单独核对样本再分发条件。对许可不清的材料先保留在自己的素材目录。

## 先听什么

用相同拍位、不同力度分别试听低、中、高音区。确认短音不会只剩气声，长音循环处没有突跳。接着听主奏和低音的组合，再加入内声部。乐团渲染后看 `out.stats.computed`，其中列出通过 [synth.js](../assets/engine/synth.js) 合成的键。如果期望全用录音，应为空数组。
