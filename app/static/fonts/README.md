# 字体

只用于首页那个居中时钟（时间用 Bold，日期用 Regular），不做全局字体。两个文件共 187 KB，
`font-display: swap` 加载，不阻塞首屏。

| 文件 | 字重 | 许可 |
|---|---|---|
| `jetbrains-mono-regular.woff2` | 400 | SIL Open Font License 1.1 |
| `jetbrains-mono-bold.woff2` | 700 | SIL Open Font License 1.1 |

- JetBrains Mono — https://www.jetbrains.com/lp/mono/ （作者 JetBrains）

字体文件来自 [Atlas](https://github.com/Mrkinte/Atlas)（MIT）的 `webui/src/assets/fonts/`，
本身以 SIL OFL 1.1 分发。OFL 允许打包、修改、再分发（包括商用），条件是：不得单独售卖字体本身、
修改后的衍生字体不得沿用原保留字体名、分发时需附带许可声明（即本文件）。
保留字体名 `JetBrains Mono`——所以这里没有做字形子集化。

**为什么日期是 `YYYY-MM-DD TUE` 而不是中文**：JetBrains Mono 只有拉丁字形，配中文日期会掉进
系统 fallback 字体，和上面的数字摆在一起字形直接崩。Atlas 的数字时钟也是这么处理的
（`formatAsciiDate`），除非用的是含中文字形的手写体。

所以农历（v0.16.3 起）单独放一格 `.clock__lunar`、不跟等宽数字混排，字体走 `--lunar-font`
系统栈（v0.16.5 起）：`"LiSu" / "隶书" / "STLiti" / "华文隶书"` → 中文字体兜底。
这几个是系统/厂商字体（微软、华文等），**不打包进仓库**，设备装了才显示隶书。
