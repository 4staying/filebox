<!-- Source: farion1231/cc-switch v4.0.67, commit 60e977cdca622636e9b0a7400de2b8a85625a070, https://github.com/farion1231/cc-switch -->

# session_manager（前端会话管理模块）

本目录的目录级开发规则、设计取舍与本地豁免（含保留上游 middot 分隔符）见同目录 [AGENTS.md](AGENTS.md)，后续修改或同步本模块前必读。

## 来源与版本
- 上游版权和 MIT 许可见 [NOTICE](../../../../NOTICE) 和随前端分发的 [NOTICE-adapted.txt](../../../../frontend/public/NOTICE-adapted.txt)。同步时一并核对版权、版本和提交号。
- 在仓库根目录执行 `python3 scripts/check_session_upstream.py` 可从 `_reference` 的固定提交核对文件头、标记配对以及未标记代码行的顺序。行内替换和删除仍需按文件映射人工复核。
- 上游仓库：https://github.com/farion1231/cc-switch（main 分支）
- 上游版本：**v4.0.67**
- 上游 commit：**60e977cdca622636e9b0a7400de2b8a85625a070**
- 本地目录：frontend/src/components/session_manager/。已完成 Hub/Agent WSS 与 HTTPS 接入，并通过 `frontend/src/app/SessionManagerView.tsx`（注入 `sessionTransport.ts`）在 `WorkspaceContent.tsx` 中以 `React.lazy` 按需挂载到侧栏 **Sessions** 视图（按 `capabilities.session_manager` 显示）；`App.tsx` 不直接引用本目录。

## 重连与分页

Filebox 宿主把请求绑定到当前 Agent 注册，包括队列中的操作和只读重试。重连后保留所选会话，列表成功加载后才判断该会话是否仍存在。分页时校验 `snapshot`、消息总数与游标。收到关闭正文搜索的 `indexCleared` 回执后，界面跳过上游单独的清理调用，兼容旧版本的回退路径仍保留。

## 文件映射

| 上游来源（v4.0.67） | 本地位置 | 说明 |
|---|---|---|
| src/components/sessions/SessionManagerPage.tsx、SessionItem.tsx、SessionDialogs.tsx、utils.ts 及 reader/ 下其余文件 | 同名根目录与 reader/ 子目录 | 会话列表、搜索、按时间/项目分组、阅读器、弹窗与工具函数主体逻辑保留 |
| src/components/sessions/reader/SessionMarkdown.tsx | reader/SessionMarkdown.tsx | 重写渲染层：用 filebox 已有的 react-markdown + remark-gfm 替代 @codemirror/lang-markdown 语法树解析；保留 SessionMarkdown、SessionPlainText、createCollapsedMarkdownPreview、hasHighlightableMarkdownMatch、openSessionLink 等导出签名 |
| src/types.ts 会话类型段 | types.ts | SessionMeta、SessionMessage、SessionBlock、ContentRef、ImageRef、TranscriptChunk 等类型原样提取 |
| src/hooks/useSessionSearch.ts、useSessionContentSearch.ts | hooks/ 同名文件 | 元数据搜索不变；正文搜索去掉 Tauri listen，改用 transport 订阅 |
| src/lib/query/sessions.ts | query/sessions.ts | 保留上游分块合流、LRU 图片 Blob 缓存与分页逻辑，import 改到本地运行时 |
| src/lib/api/sessions.ts | api/sessions.ts（去 Tauri 重写） | 改为调用 SessionManagerTransport 的 sessionsApi；删除 invoke/Channel 以及恢复启动与删除调用 |
| src/components/shell/AppGlyph.tsx、src/icons/extracted/index.ts 与 antigravity.svg | compat/AppGlyph.tsx、compat/appMarks.tsx | 按上游应用 ID 映射 19 个来源。16 像素内联 SVG 简化渐变、蒙版和模糊效果，Hermes、ZCode 依据同目录的 PNG 重绘。颜色取自 theme.ts，未知应用回退到首字。 |
| 本地支撑模块 | ui/、compat/、icons.tsx、queryRuntime.ts、virtualizer.ts、i18n.ts、api/transport.ts、api/protocol.ts、styleUtils.ts | filebox 自写的零第三方依赖替代层（头注同样注明上游基线 commit 与版本） |

## 异步扫描进度、分页列表与存储管理（Filebox 定制）
- **能力门控**：`SessionManagerView.tsx` 将 `agent.capabilities.session_scan_tasks` 传给 `createFileboxSessionTransport(agent.id, registrationId, supportsScanTasks)`，写入 `SessionManagerTransport.supportsScanTasks` 与 `sessionsApi.supportsScanTasks`。旧 Agent（无此能力）继续使用原 `sessionsApi.list()` 全量接口，界面不显示新进度卡片。
- **分页与增量列表**（`compat/query.ts` 的 `useSessionsQuery`）：先取 `list_session_page` 第 1 页 50 条立即展示缓存（随后触发 `ensureInitialScan()` 加入 Agent 上的共享扫描任务，按控制器生命周期去重，避免「完成 -> 刷新列表 -> 又启动新扫描」死循环），再按 100 条/页补齐剩余分页（上限 10,000 条保护内存）。`mergeStableSessions` 按 `getSessionKey` 去重并为未变化条目复用原对象引用，避免 `readerSession` 被意外置空导致阅读器关闭或列表跳动；扫描活跃时最多每 4s 合并一次列表更新，进入终态时再刷新一次。
- **独立进度组件**：`scanProgressStore.ts`（按 transport WeakMap 共享的 `ScanProgressController`）+ `React.memo` 封装的 `ScanProgress.tsx`。轮询、动作和计时状态只更新 `ScanProgress` 自身，绝不触发 `SessionManagerPage`、`SessionReader`、Markdown 或虚拟列表的重渲染与滚动重置。活跃时每 1.2s 轮询状态，标签页隐藏时 10s，空闲/终态 12s，监听 `visibilitychange` 立即调整。
- **无假进度**：只有 `total` 已知后才显示百分比和基于真实速率的 ETA；发现阶段显示不定进度条（`index.css` 中 `@keyframes sessionScanSlide`）与真实 `processed` 计数。桌面卡片在 `completed` 自动折叠为单行，`partial` 显示 `Completed with warnings`；慢存储显示 `waiting_storage` 与已隔离来源提示。移动端/阅读中显示单行紧凑条（`X / Y` 使用 `tabular-nums`）+ `Details` 底部抽屉（bottom sheet，无弹窗遮挡阅读）。
- **Provider 明细与缓存管理**：明细表固定 `Application | Discovered | Processed | Status` 四列（表头与行同一网格模板），按来源状态提供 Retry / Skip；存储区展示元数据缓存与 FTS 占用、已索引会话数、最近更新时间、`Rebuild index`（强制重新扫描元数据并在 FTS 开启时触发同步）与二次确认的 `Clear local cache`（明确提示原始 AI 会话文件永不修改或删除）。
- **快路径预算**：宿主 `sessionTransport.ts` 对扫描状态/分页/取消等请求（`FAST_SCAN_TYPES`）使用独立的 `fastActive < 4` 并发与 `fastQueue`（上限 24），不挤占原有两个重型请求槽位；首字节超时 20s、无进展超时 15s。只有幂等读取（`list_session_page`、`get_session_scan_status`）在 503 `session_unavailable` 时安全重试一次，任何变更类请求绝不自动重试。
- **全文搜索覆盖提示与控制**：开启正文搜索后，当索引尚未覆盖全部已知会话时显示 `Search results currently cover X of Y sessions.`，并在正文搜索提示条与进度详情里提供 FTS `Pause` / `Resume` / `Cancel`（通过 `control_session_index`）。`subscribeIndexStatus` 的去重键纳入 `state` / `indexedSources` / `indexedMessages` 以免漏掉节流或暂停状态更新。

## 去中文：只保留英文文案
- 所有 t(...) 的中文 defaultValue（约 160 处）以及 reader/i18n.ts 的 READER_DEFAULTS（117 个键）全部替换为上游 src/i18n/locales/en.json 中的官方英文。
- 中文多语言包（zh.json 等）与 react-i18next 未引入；本地 i18n.ts 提供基于静态英文词典的 translate / useTranslation，支持 {{param}} 插值与简单复数后缀回退。
- 代码注释中的中文保留（不属于 UI 文案），字符串字面量与 JSX 文本中中文残留为 **0**。分隔符 ·（用户确认不改）保留上游原样。

## 存储全部改为 filebox 存储
- 浏览器 localStorage 键名从 cc-switch.* 改为 filebox.*（上游存储前缀不复用）：
  - filebox.sessionManager.groupMode
  - filebox.sessionManager.expandedProjects
  - filebox.sessionReader.expandTimelines
  - filebox.sessionReader.outline（仅用于宽屏常驻目录）
- compat/sessionLayout.ts 观察 Sessions 实际可用宽度。小于 720 像素时，目录改用临时对话框，选中条目后关闭。导出和复制恢复命令在阅读页更多菜单中，窄屏操作不改动宽屏目录偏好。
- 「搜索消息正文」开关不再写 cc-switch 设置或 Tauri store，而是通过自定义接口 getSettings / updateSettings 读写 Agent 上 filebox 存储的 <data_dir>/session_manager/settings.json。
- Pi 会话目录状态（piSessionDiscovery）由原本的 cc-switch piApi 改为调用自定义协议 sessionsApi.getPiSessionDiscovery()，数据来自后端 provider 原生扫描。

## 去 Tauri：自定义接口与可插拔 transport
- 所有 @tauri-apps/* import、invoke、Channel、listen 均已移除（代码残留为 0）。桌面专属能力处理如下：
  - reveal_session_path / Finder 定位按钮与 invoke 已删除（远端浏览器里定位服务器本机 Finder 无意义），路径仍可点击复制。
  - open_external 改为浏览器 window.open(url, '_blank', 'noopener,noreferrer')（仅允许 http/https/mailto）。
  - 宿主在浏览器中净化文件名，用 Blob 和下载链接导出 Markdown，正文无需再传回 Hub 或 Agent。
- 自定义接口层在 api/protocol.ts（与 crates/protocol/src/session_manager.rs 对齐的 camelCase 字段、snake_case tag 类型）与 api/transport.ts（SessionManagerTransport 接口）。
- 默认实现 createHttpSessionTransport('/api/session-manager') 通过 POST JSON（请求为 SessionManagerRequest，响应为 SessionManagerResponse）通信；索引进度 subscribeIndexStatus 默认每秒轮询一次状态且仅在开启正文搜索时订阅。
- Filebox 的 `SessionManagerTransportProvider` 在 `frontend/src/app/SessionManagerView.tsx` 为每次 Agent 注册注入独立的 transport 和查询缓存。组件使用 `useSessionsApi()` 获取当前作用域，`setSessionManagerTransport` 仅用于没有 Provider 的独立调用。
- 宿主 `frontend/src/app/sessionTransport.ts` 访问 `POST /api/agents/{agent_id}/session-manager`，携带 X-CSRF-Token，按页读取并校验游标，导出在浏览器本地完成。每个视图最多同时发出两个请求，图片最多占一个。索引运行时每秒检查一次，空闲时每五秒检查一次，失败后退避。前一次返回后才安排下一次，隐藏页面跳过轮询。离开 Sessions 视图会清理查询和订阅，保留页面选择及筛选条件。
- 本地虚拟列表使用缓存的行位置和二分查找。传入的 `rows` 必须按不可变数组更新，内容导致估算高度变化时调用 `measure()`。

## 去除「在 xxx app 恢复」的按钮和功能
按要求删除了在前端启动外部 App/终端恢复会话的全部入口与逻辑：
- 列表行悬停的 ▶「Resume in {terminal}」播放按钮（SessionItem.tsx）。
- 阅读页头部的分裂式主恢复按钮、播放图标、终端选择下拉、onLaunch 菜单项、更换首选终端菜单项（SessionReaderHeader.tsx 中仅保留纯文本「Copy resume command」按钮，无恢复命令时不显示）。
- 回调与状态：onLaunch、launchTerminal、handleLaunch、terminalName 计算、页面 ⋯ 菜单中的 Preferred terminal 项、onOpenTerminalSettings 传递链，以及后端 API 的 launchTerminal 调用。
- noResumeReason 横幅（用于提示去 Antigravity 桌面应用等处继续会话）也已一并删除。
- **保留项**：SessionMeta.resumeCommand 只读字符串元数据与「复制恢复命令」纯剪贴板按钮（仅复制文本，不会在任何 App 中启动程序；若后续连复制命令也想去掉，只需删除对应的 onCopyResume 按钮块）。

## 构建依赖裁剪（Tailwind、Radix UI、TanStack 等全部不引入）
- frontend/package.json 和 package-lock.json **零改动**，没有安装任何新 npm 依赖。上游用到但 filebox 本机没有的包全部在源码层替换：
  - **Tailwind**：不引入 Tailwind CSS/PostCSS。约 410 处 className 通过源码 codemod 编译为引用 theme.ts 令牌（c / font / radius / shadow）的内联 style={{...}} 对象（运行时无类名字符串拼接）。本地交互组件（Button/Menu/Select/Dialog 等）自带内联 hover 状态；上游少量伪类/状态变体（hover:、focus-visible: 等）未展开为静态 CSS。注意这些被编译的 style 属性已在 <FILEBOX_SPECIFIC_CODE> 标记中标注。
  - **Radix UI / cc-switch UI 封装**：由本地 ui/ 下的纯 React + 内联样式组件替代（Button、Checkbox、Dialog、DropdownMenu、HoverTip、HelpTip、Input 样式常量、Notice、SearchField、SegmentedControl、Select），不安装 @radix-ui/*。
  - **TanStack（@tanstack/react-query、@tanstack/react-virtual）**：由本地 queryRuntime.ts（兼容上游使用的 useQuery、useInfiniteQuery、useMutation、useIsMutating、useQueryClient，含请求去重与 signal 取消）和 virtualizer.ts（本地窗口虚拟列表 hook）替代。上游 query/sessions.ts 和页面虚拟化调用点保留上游调用形态。
  - **lucide-react**：替换为 icons.tsx 中 28 个同名导出的内联 16x16 SVG 组件（符合 filebox 自定义 SVG 图标规则）。
  - **react-i18next**：替换为本地英文词典 i18n.ts。
  - **@codemirror/lang-markdown**：改用 filebox 已有的 react-markdown 与 remark-gfm。
  - **@tauri-apps/api 及相关插件**：完全移除。
- **构建结果验证**：模块通过 `WorkspaceContent.tsx` 中的 `React.lazy` 按需加载，Vite 将其拆分为独立的 `SessionManagerView-*.js` chunk（约 277 KB，gzip 后约 82 KB），首屏主 `index` chunk 保持约 538 KB 且不包含会话管理代码；产物只使用本地组件和已有的 react-markdown，不引入 Tailwind/Radix/TanStack 等包。
- **接入 UI 前需知**：当前内联样式转换以保证结构/功能和类型正确为优先，接入主界面正式对用户开放前，建议做一次视觉细节走查（尤其是被跳过的 hover 伪类与非标准类名映射部分）并按 filebox AGENTS.md 规则检查 UI 细节。

## 只读安全边界
- Filebox 只读浏览会话。列表和阅读器不显示删除菜单、原应用删除提示、批量选择和确认弹窗。移植时已移除对应的选择状态、删除回调、前端删除接口和提示词条。后端仍拒绝删除操作。
- 同步后使用 frontend/e2e/session-mobile.live.ts 验证列表和阅读器菜单、应用图标、窄屏正文、查找、目录跳转和宽屏偏好。

## 修改/删除标记与同步规则
- 每个文件第 1 行起均写明上游来源 v4.0.67 与 commit（本地新写的替代模块也标明该基线 commit 与版本）。
- 所有修改、替换、删除代码块前后均有包含 <FILEBOX_SPECIFIC_CODE> 的标记（TS 顶层用 // 注释，对象/参数/字符串内用 /* */ 注释，JSX 子节点用 {/* */}）。标记与上游 diff 同步方法、同步后更新 commit 号的流程与后端一致：同步完必须同时更新前后端文件头注、两个 README 和根 AGENTS.md 中的版本/commit 字段，并运行验证。
