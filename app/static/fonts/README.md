# 字体

这两个字体只用于「时钟卡」的像素风和等宽风，不做全局字体。一共 197 KB，且用
`font-display: swap` 加载，不阻塞首屏。

| 文件 | 字体 | 用途 | 许可 |
|---|---|---|---|
| `press-start-2p.woff2` | Press Start 2P | 时钟卡 `variant=pixel` | SIL Open Font License 1.1 |
| `jetbrains-mono-regular.woff2` | JetBrains Mono Regular | 时钟卡 `variant=jetbrains` | SIL Open Font License 1.1 |
| `jetbrains-mono-bold.woff2` | JetBrains Mono Bold | 时钟卡 `variant=jetbrains` | SIL Open Font License 1.1 |

- Press Start 2P — https://fonts.google.com/specimen/Press+Start+2P （作者 CodeMan38）
- JetBrains Mono — https://www.jetbrains.com/lp/mono/ （作者 JetBrains）

字体文件来自 [Atlas](https://github.com/Mrkinte/Atlas)（MIT）的 `webui/src/assets/fonts/`，
本身以 SIL OFL 1.1 分发。OFL 允许打包、修改、再分发（包括商用），条件是：
不得单独售卖字体本身、修改后的衍生字体不得沿用原保留字体名、分发时需附带许可声明
（即本文件）。保留字体名：`Press Start 2P`、`JetBrains Mono`——所以这里没有做字形子集化。

**没有收录的字体**：Atlas 还有一个 3 MB 的中文手写体 `DaMengLuoShenFu`（大梦洛神赋），
用于 `variant=handwritten`。体积是前两者之和的 15 倍，为一张时钟卡不值得，
所以手写风直接走系统楷体回退链（`Kaiti SC / STKaiti / KaiTi / 楷体 / cursive`）——
这条回退链是 Atlas 自己 CSS 里就有的，缺字体时它也是这么降级的。
