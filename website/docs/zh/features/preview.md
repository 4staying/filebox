# 预览

点击文件即可在 Filebox 中只读查看。要对照不同文件，或同时查看同一份 PDF 的两个页面，请使用[多标签预览](/zh/features/tabs)。对于支持恢复的格式，Filebox 会自动记住每个标签的阅读位置。

## 加载和刷新

切换标签时，Filebox 可以复用刚读过的内容。缓存有容量上限，系统会优先保留常看或最近看过的文件。同一份 PDF、图片或文本在两栏打开时可以共用一次读取。关闭一边，另一边仍可继续加载。若想减少后台缓存，在 **Tab actions → Preview options** 中关闭 **Cache inactive files**。阅读位置仍会保留。

| 看到的提示 | 可以采取的操作 |
| --- | --- |
| 文件较大，需要确认 | 选择 **Load anyway** 继续，或下载文件。文本、Markdown、CSV、TSV、HTML 达到 2 MiB 时会询问。图片、PDF 和笔记本的确认门槛为 15 MiB。部分格式另有上限，见下文。 |
| 加载较慢或请求失败 | 查看进度，点 **Cancel** 停止等待，失败后可用 **Retry** 重试。只要传输仍在推进，就不会仅因耗时较长而自动取消。 |
| 远端文件有变化 | 读完当前内容后，点 **Reload** 加载新版本。也可随时点文件标题栏里的 **Refresh preview** 主动重新读取。 |
| Agent 离线 | 已经显示的内容可能仍可阅读。重连后会重新检查可见文件。确认文件已不存在或访问权限被撤回时，旧内容会被撤下。 |

切回文件或让页面重新回到前台时，Filebox 会按需检查变更。两秒内快速切换可能复用上次检查的结果。如果文件被覆盖后大小和修改时间都没变，请点 **Refresh preview** 主动刷新。

## 图片

用滚轮、双指手势或工具栏缩放，放大后可以拖动图片。工具栏的旋转按钮可调整方向，点 **Reset** 恢复初始视图。切换标签后会记住缩放、旋转和平移位置。支持 TIFF 图片。

![图片预览 plot.png](/screenshots/08-preview-image.png)

## Markdown 和文本

Markdown 文件以排版后的文档显示。Filebox 会记录正在阅读的内容块和滚动位置。窗格宽度改变后，会尽量让同一段文字留在视野内。

![排版后的 Markdown 文档](/screenshots/08b-preview-markdown.png)

文本、代码和支持的日志文件会在只读 Monaco 编辑器中打开。使用 **Find**（`Ctrl+F` 或 `Cmd+F`）查找，点 **Wrap** 切换自动换行，点 **Copy** 复制。切回标签时，如果文件版本相同，会恢复编辑器视图。文件更新后，会优先定位到记住的行。

在[工作区搜索](/zh/features/search)的内容匹配结果上点 **Open in preview pane**，代码查看器会跳到目标行并短暂高亮。如果文件变短导致目标行不存在，界面会提示并定位到最后一行。

![带语法高亮的 Python 源码](/screenshots/08c-preview-code.png)

## Markdown 数学公式

Markdown 使用本地 KaTeX 渲染数学公式。支持 `$...$`、`$$...$$`（行内或多行）、`\\(...\\)`、`\\[...\\]`、GitHub 的 `` $`...`$ ``，以及 `math`、`latex`、`tex`、`katex` 围栏代码块。也可识别独立的 `math`、`displaymath`、`equation`、`align`、`alignat`、`gather`、`aligned`、`gathered` 环境及受支持的星号变体。

普通代码保持原样。单美元符号内的公式首尾不能是空白，结束符后不能紧跟数字。要显示美元符号本身，写作 `\\$`。独立展示的公式可用双美元符号或 LaTeX 定界符。宽公式可以横向滚动，不支持的 TeX 会保留为可读文本。

![Markdown 中的 KaTeX 数学公式](/screenshots/08j-preview-math.png)

## Quarto 和 R Markdown

`.qmd`、`.rmd` 和 `.rmarkdown` 会以源码形式在 Monaco 中打开。高亮覆盖 YAML 文件头、`{r}` 和 `{python}` 等代码块、围栏区块和行内表达式。可以像阅读其他代码一样查找内容、恢复行号。Filebox 不会执行代码块。

![Quarto 源码预览 qc-methods.qmd](/screenshots/08g-preview-quarto.png)

## PDF

可以连续滚动浏览多页。选择 **Adaptive** 自适应窗格宽度，或选择 50% 到 200% 的固定倍率。每个标签分别记住页码、页内位置和缩放方式。刷新后如果 PDF 页数减少，原页码超出范围时会回到最后一页。

![内置查看器中的 PDF 报告](/screenshots/08d-preview-pdf.png)

## CSV 和 TSV

工具栏显示记录数和检测到的分隔符。点 **Raw** 或 **Table** 切换原文与表格，两种视图分别记录滚动位置，包括横向浏览到的列。

两种视图最多显示前 100 条记录，包含表头。**Copy** 会复制已加载的完整文本。文件大于 15 MiB 时，界面会提供 **Download original file** 下载原件。

![CSV 表格视图](/screenshots/08e-preview-csv.png)

## Office

配置[Office 预览](/zh/ops/office)后，Agent 会通过 LibreOffice 将 Word 和 PowerPoint 文件转为 PDF，将 Excel 或 ODS 文档的每张工作表分别转为 CSV。通过 **Worksheet** 切换工作表。两栏可以共用转换结果，分别查看不同工作表并记住各自位置。点 **Download** 下载原始文档。

![PowerPoint 转换为 PDF 后的预览](/screenshots/08f-preview-office.png)

Agent 需要配置 `FILEBOX_AGENT_SOFFICE`。**Settings** 中的 **Office preview** 是浏览器本地偏好，默认开启。如果转换不可用或预览已关闭，仍可下载原件。

## HTML

`.html` 和 `.htm` 会在沙箱中打开。每个视图都有独立的限时会话，访问范围限于文档所在目录。复制 HTML 标签时会新建会话，原报告中调整过的控件只在原视图中保留。支持目录内的相对链接和页内锚点，禁止通过 `../` 访问上级目录。Hub 会应用内容安全策略，并支持自包含 Quarto 或 Pandoc 报告中嵌入的脚本和样式。超过 64 MiB 的文档无法预览。

点 **Open in new window** 可在新窗口中查看沙箱内容。会话过期后，点 **Reload preview** 重新加载。切换标签、收起预览或在手机上返回时，Filebox 会尽量保留原来的沙箱。两栏共用的后台容量有限，会话被回收后重新打开，文档内部的滚动位置和控件状态可能重置。如需检查 HTML 源码，请下载原件。

![沙箱中的 HTML 报告](/screenshots/08i-preview-html.png)

## Jupyter 笔记本

`.ipynb` 沿用 HTML 沙箱。Hub 生成只读文档，展示 Markdown、代码、执行序号和已保存的输出，包括文本、错误信息和受支持的 PNG、JPEG 或 SVG 图片。Filebox 不会启动内核，也不渲染原始 HTML、JavaScript 或交互式组件输出。

预览最多显示 5,000 个单元格。较大的 PNG 和 JPEG 图片可能经过压缩，过大的输出会省略并附提示。下载原始笔记本即可检查完整的单元格和输出。

![笔记本单元格和已保存的输出](/screenshots/08h-preview-ipynb.png)
