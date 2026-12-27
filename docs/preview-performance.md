# 多标签预览的浏览器实测

在同一台开发机比较 `d1ddf79` 与 `codex/preview-workspace` 工作树的前端生产构建。两版使用相同的 Vite 构建选项、依赖、模拟接口和测试文件。Chrome 159.0.8154.113 无头模式，桌面视口 1600 × 850 CSS px，无网络或 CPU 限速。仅使用合成文件。

## 单栏切换

每组来回切换两份文件，先预热 5 次，再采 50 次。表中的中位数和 P95 单位为毫秒。统计从触发标签点击到浏览器下一次能观察到目标状态的动画帧。反馈要求标签选中、路径正确，正文还要求目标 Markdown 标题或 PDF 第一页画布已经布局。时间包含必要的主线程布局开销，不能用来确定物理屏幕的实际显示时刻。正文列按内容出现计时，位置误差单独统计。

| 场景 | 版本 | 反馈中位数 / P95 | 正文中位数 / P95 | 额外 stat / raw | 最大位置误差 |
| --- | --- | ---: | ---: | ---: | ---: |
| 100 KiB Markdown，普通标签 | 基线 | 28.6 / 33.7 | 28.7 / 33.7 | 50 / 50 | 1753 px |
| 100 KiB Markdown，普通标签 | 新版 | 25.3 / 29.9 | 25.3 / 29.9 | 1 / 0 | 0 px |
| 42 页 PDF，两份均已固定且保活 | 基线 | 17.8 / 18.4 | 17.8 / 18.4 | 0 / 0 | 本组不测 |
| 42 页 PDF，两份均已固定且保活 | 新版 | 17.5 / 17.8 | 17.5 / 17.8 | 1 / 0 | 本组不测 |

Markdown 两份文件都预先滚到 1753 px。基线回到了顶部。新版 50 次都保留了位置，模拟接口少返回了 4.88 MiB 的 Markdown 正文。新版的两个场景都在采样期间跨过了 2 秒新鲜度窗口，随后按需检查元数据。基线的保活 PDF 没有这项检查。

Playwright 路由关闭浏览器 HTTP 缓存，文件接口返回完整的 200 响应。上述读数只比较本地重读、应用内复用和已保活正文。冷启动、HTTP 304、真实慢网和 Office 转换的等待时间不能从这组样本推算。实际传输还受缓存头、压缩和网络影响。单机一次采样中几毫秒的差异不宜作为普遍的提速承诺。

## 多格式与压力校验

[查看器端到端用例](../frontend/e2e/preview-viewers.e2e.ts)在独立生产构建中分别通过了 Chrome 和 Playwright WebKit 的 6 个场景。测试包括以下行为。

- 普通及固定 Markdown、CSV 表格与原文的横纵滚动、SVG 的缩放与旋转均可恢复。Markdown 和 CSV 各往返 20 次，误差上限 2 CSS px，开启刷新恢复后只读取当前可见文件。
- 两个窗格并发打开一份 PDF，关闭一个窗格后另一个继续完成读取，共 1 次 stat、1 次 raw。使用横竖混排的 42 页 PDF，左右各停在第 5、37 页，右栏选择 125% 缩放。强制切走、刷新及缩窄至 390 px 后再拉宽，页内比例偏差不超过 1%。另测 4 份固定 PDF 退到后台时淘汰最老一份，再次打开恢复到第 9 页。
- 搜索连续跳转同一份 3600 行文件的第 120、3286 行，复用同一 Monaco 编辑器。越界跳转显示提示，切走再返回保留文末位置。

另用 Chrome 做了 6 轮压力测试。每轮新开 20 份文件，PDF、Markdown、CSV、Python、SVG 各 4 份。固定全部 PDF，依次切换 100 次，等待每次目标正文出现，再取消固定并批量关闭。每轮均为 20 次原文件读取，后台正文最多 3 个。关闭后未发现残留的预览正文、画布、Monaco 编辑器 DOM 或未撤销的图片 Blob URL，页面未报告未捕获异常。

每轮关闭后请求垃圾回收，等待一个动画帧后再请求回收，浏览器报告的页面 JavaScript 堆依次为 27.88、28.66、28.97、29.82、30.09、30.16 MB（十进制）。第六轮比首轮多 2.28 MB，末两轮增幅为 0.07 MB。这些样本无法排除长期内存增长，也不包含全部 Worker、解码位图和 GPU 内存。排查长期增长时需另外比对更长运行时间下的堆快照与对象保留链。

## 真实 Hub 与 Agent

[预览联调](../frontend/e2e/preview-workspace.live.ts)使用回环地址、隔离的本机开发配置和 1640 × 900 视口。Chrome 和 Playwright WebKit 均完成下面的检查。表中的字节为响应正文大小，未计 HTTP 头。这里验证请求路径和数据量，耗时对照仍以第一节的 50 次切换为准。

| 路径 | 观察结果 |
| --- | --- |
| 首次打开测试 Markdown | 1 次 stat，1 次原文读取，HTTP 200，4,337 字节 |
| 复制到另一栏 | 沿用原文，额外 stat 和正文请求均为 0 |
| 刷新浏览器页面 | 两个实例共用 1 次原文请求。分别恢复到 1753 px 和 900 px |
| 显式条件校验 | 用首次响应的 ETag 独立发送条件请求，HTTP 304，0 字节 |
| 工具栏强制刷新 | 两个实例共用 1 次无条件原文请求，4,337 字节。两栏各自保留位置 |
| 重启 Agent 并改写文件 | 离线期间仍显示旧版本。重新注册后两栏均显示新版，保留各自位置。随后删除文件并刷新，两栏均撤下正文 |
| LibreOfficeDev 26.8 本机转换 | 用合成的 CSV 生成 ODS，交给 Agent 转换。两栏显示相同单元格，1 次转换、1 次工作表读取。多表切换和重新排序另用受控接口覆盖 |

## 复测方法

[性能探针](../frontend/e2e/preview-performance.ts)会自行启动并关闭本机生产静态预览服务。进入 `frontend` 目录，安装锁定依赖和 Chrome 后使用支持直接运行 TypeScript 的 Node.js 版本（本次为 25.9.0）。端口默认 4187，可用 `PLAYWRIGHT_PORT` 覆盖。

```bash
npm run build
node e2e/preview-performance.ts
PREVIEW_STRESS=6 node e2e/preview-performance.ts
npm run test:browser -- e2e/preview-viewers.e2e.ts
```

性能探针可把其他版本的静态构建目录作为唯一参数。为了复测旧版，可在当前工作树下把基线前端导出到一个新的临时子目录，使用相同依赖构建并运行普通切换探针。混合压力脚本使用新版的标签菜单和正文属性，仅适用于新版。

```bash
mkdir -p .vite
baseline=$(mktemp -d .vite/preview-baseline.XXXXXX)
git -C .. archive d1ddf79:frontend | tar -xf - -C "$baseline"
./node_modules/.bin/vite build "$baseline"
node e2e/preview-performance.ts "$baseline/dist"
```

最后一条浏览器回归命令遵循仓库默认的开发服务器配置。生产包使用 `FILEBOX_TEST_STACK=production npm run test:browser`。若已安装 Playwright WebKit，可同时设置 `PLAYWRIGHT_CHANNEL=webkit`。Playwright WebKit 的结果不等同于真机 Safari 测试。
