<!-- Source baseline: farion1231/cc-switch v4.0.67, commit 60e977cdca622636e9b0a7400de2b8a85625a070 -->

# Frontend session_manager 本地规则与设计考量（AGENTS.md）

本文件适用于 **frontend/src/components/session_manager/** 整个目录（含所有子目录、组件、支撑模块、README.md 等），是对根 AGENTS.md 的目录级补充。凡本文件标注为「用户明确决定」的条目（尤其是 **middot 豁免** 与 **零第三方 UI/数据依赖**），在本目录内按用户授权优先于根规则的一般性样式或黑名单条款；filebox 的只读安全边界绝不可放宽。

**来源基线**：https://github.com/farion1231/cc-switch，上游 main 分支，版本 **v4.0.67**，commit **60e977cdca622636e9b0a7400de2b8a85625a070**。同步上游后必须更新本行、README.md 和所有源码文件头注中的版本与 commit（见文末同步清单）。

## 1. 总体原则：「非裁剪点与上游尽可能一致」高于一般性风格偏好
用户明确要求在裁剪点之外尽量与上游保持一致，以便后续持续 sync。这里的「一致」包括：
- **信息架构与交互流程**：默认「全部应用」、按项目/按时间分组切换、按项目默认折叠（localStorage 只记展开项）、虚拟列表、正文命中片段行、阅读页分栏、搜索防抖（250ms）与取消逻辑、键盘快捷键等行为与上游一致。
- **组件结构、props 数据流与文案布局顺序**：非必要不重排 JSX 层级或改组件名；上游 hooks、query key、回调命名的骨架尽量保留，方便对照上游逐行合并。
- **视觉与文本细节（含分隔符）**：上游阅读器的间距层级、状态色映射、块标题格式、元信息拼接顺序和分隔符都尽量保持原样。
- **裁剪点（必须偏离上游的地方）**收敛在以下几项，除此之外不要自行扩大与上游的差异：
  1. 只保留英文界面文案；
  2. 移除 Tauri 桌面 IPC/事件/系统对话框，改走自定义 protocol + 可插拔 transport；
  3. cc-switch 存储（localStorage、设置文件）改用 filebox 存储；
  4. 删除「在外部 App / 终端中恢复会话」的启动按钮、回调与终端设置入口（见第 5 节）；
  5. 不引入 Tailwind、Radix UI、TanStack（Query/Virtual）、lucide-react、react-i18next、CodeMirror Markdown 包，全部改用本地零新增依赖实现；
  6. 遵守 filebox 只读安全红线，不在远端 Agent 上执行会话文件删除。

## 2. Middot（· /  · ）在本目录明确允许（用户授权例外）
- 根 AGENTS.md 的黑名单有「No middot separators in UI text or metadata strings」。**在本目录，用户已明确决定保留上游的 middot 分隔符**（用户原话先提出「界面允许 midpoint 以和上游尽可能一致」，随后在我们尝试把 · 改成逗号/斜杠时明确说「这个就不用改这个了吧」）。
- 因此在本目录内：
  - **允许且应保留上游原有的 · 与  · **，例如行首副标题的项目名与摘要分隔、会话元信息拼接（.join(" · ")）、阅读器状态摘要（turnsCount、timelineSummary 等）、GlyphCell / Dot 的 ·、aria-label 和导出 Markdown 中的分隔符、以及 i18n 英文词条自带的 ·。
  - **不要把 · 改成逗号、斜杠或竖线**，也不要为了迎合根黑名单在每次 sync 后做「清除 middot」替换——那会制造无意义的上游 diff 并违背用户明确意愿。在后续自动或人工 sync 时，上游新增或修改含 · 的文案可以原样合入。
- 本豁免**仅适用于 middot 分隔符**（以及用户后续在会话中明确点名的其他上游细节），不扩大到其他根规则：例如 emoji 在本模块生成的 i18n 词典中仍被剔除（避免违背根 no-emoji 规则）、UI 标签仍保持自然大小写（不做强制全大写）。如果你在移植代码里发现残留的散点箭头符号，不要与允许保留的 · 混淆；以本文件记录的用户决定为准。

## 3. 存储全部改为 filebox 存储（browser 与 Agent 两侧分清）
- 会话代码原先读取两处持久化：浏览器 localStorage 和 cc 的后端配置。这里严格拆开：
  1. **前端浏览器 localStorage（UI 偏好）**：key 一律用 **filebox.*** 前缀（原上游的 cc-switch 前缀已全部禁用），当前 4 个键为：
     - filebox.sessionManager.groupMode
     - filebox.sessionManager.expandedProjects
     - filebox.sessionReader.expandTimelines
     - filebox.sessionReader.outline
  2. **Agent 侧持久化设置（功能开关、索引与目录覆盖）**：正文搜索开关 sessionContentSearchEnabled 和 Pi 会话目录发现**不能**写进浏览器 localStorage（因为扫描发生在 Agent 机器上，多浏览器/多客户端访问同一 Agent 时应看到一致的 Agent 设置），统一通过自定义协议 sessionsApi.getSettings() / sessionsApi.updateSettings() 和 getPiSessionDiscovery() 读写 Agent 上的 filebox 数据目录（<data_dir>/session_manager/settings.json）。
- 同步时严禁把上游的 cc-switch 存储、Tauri store、cc-switch.* 键名重新引入，也不要把 Agent 侧的设置改存 localStorage。

## 4. 去 Tauri：SessionManagerTransport 接口与可插拔设计
- 所有 @tauri-apps/*、invoke、Channel、listen 调用已移除（代码残留为 0），桌面专属行为的取舍如下：
  - **Channel 流式读取** → SessionManagerTransport.streamMessages 回调（或默认缓冲 chunks 按顺序回放给 onChunk）。上游 query/sessions.ts 的分块合流逻辑（header → messages(start) → done，1 个 chunk 都没收到前的错误回退）保持不变。
  - **索引进度事件 listen('session-index-status')** → sessionsApi.subscribeIndexStatus 订阅。默认 HTTP transport 每 1s 轮询一次 getIndexStatus，且 hooks/useSessionContentSearch.ts 只在正文搜索开关开启时才订阅（关闭开关时 0 后台轮询，避免给 Hub/Agent 造成无意义压力）；自定义 transport 可覆盖该方法改为 WSS/SSE 推送。
  - **正文搜索取消**：不仅前端 AbortController 中止请求，同时发 cancel_session_content_search（带 requestId）通知后端停止 SQLite 搜索任务，因为远端 Agent 的 CPU 扫描不会自动随浏览器断开而终止。
  - **图片加载**：getImage 在默认 JSON 接口下返回 base64 并解码为 ArrayBuffer，继续复用上游 query/sessions.ts 里的 LRU（上限 32 张、引用计数、generation 防竞态）生成 Blob URL，保留原有性能特性。
  - **导出 Markdown**：后端只返回净化后的文件名与 Markdown 文本（不在 Agent 写文件），前端用 Blob + <a download> 触发浏览器下载。
  - **Finder 显示（reveal）**：远端桌面 Finder 定位对远端 Agent 机器无意义且涉及本机路径，已删除按钮与 invoke；PathChip 保留点击复制路径。Markdown 外链 open_external 改为浏览器 window.open(..., 'noopener,noreferrer') 且仅限 http/https/mailto。
- 注入方式：组件不直接依赖 fetch URL，统一通过 sessionsApi → getSessionTransport()；在宿主页面挂载时用 SessionManagerTransportProvider（或 setSessionManagerTransport）注入自定义 transport（例如后续接 filebox 现有 Agent WSS 通道或带 CSRF 头的 fetch）。接入后仍遵循根规则的安全模型：浏览器只连 Hub、Hub 鉴权转发给 Agent，Agent 只做本机只读扫描。

## 5. 移除「在 xxx App 恢复」功能的精确范围与取舍
- 按用户原话「前端 drop 掉在 xxx app 恢复的按钮和功能」，删除的是**在外部 App / 终端中启动恢复会话**的动作：
  - 列表行悬停 ▶「Resume in {terminal}」按钮；
  - 阅读页主区域的分裂式恢复按钮 + 终端下拉选择项 + 更换终端项；
  - 删除参数、状态与 API：launchTerminal、onLaunch、handleLaunch、terminalName、onOpenTerminalSettings 传递链，以及 ⋯ 菜单中的 Preferred terminal 项；
  - 对应的 noResume 文案横幅（提示去某桌面 App 恢复）也一并删除，避免变相引导去外部应用恢复。
- **保留「被动元数据 + 复制文本」**：SessionMeta 中的 resumeCommand 字段仍由后端只读产出，前端保留「Copy resume command」复制按钮。理由：它只是把一段文本复制到剪贴板，不在本机或远端启动任何应用；并且上游大量 UI 分支以「是否有恢复命令」决定提示显示，保留它可最小化与上游差异。若用户后续连复制恢复命令也要求去掉，只需删除 SessionItem 中的 onCopyResume 按钮入口和 reader 对应复制项（在标记内注明删除）。

## 6. 零新增依赖的裁剪架构（Tailwind / Radix / TanStack 等全剥离）
- 硬约束：frontend/package.json 和 lock 文件**不得因为本模块新增任何依赖**。上游用这些库只是为了构建桌面 WebView UI，在 filebox 中可用现有栈替代；禁止为省事重新装上它们。
- 各替代件的设计与后续修改注意事项：
  1. **Tailwind → 编译期内联样式（styleUtils.ts / mergeStyles）**：
     - 转换发生在提取/移植时而非运行时：生成的代码是 style={{...}} 内联对象（含 theme.ts 的令牌引用），浏览器 bundle 里没有 Tailwind 类名解析器或 CSS 文件。修改样式时直接改这些内联 style 对象或 mergeStyles(...) 参数，不要重新写 className 字符串（运行时没有 Tailwind CSS 去解释它们）。
     - mergeStyles 规则：上游原有的 style 属性会作为后面的参数覆盖类名转出的样式（保持上游 style 优先级语义）；hiddenStyle 包裹处理原生 hidden 属性的元素，防止内联 display:flex 覆盖 hidden 导致隐藏面板残留显示（阅读页切换时列表隐藏依赖这个属性）。
     - 已知取舍：自动转换只映射基础静态类；hover:、focus-visible:、group-hover: 等伪类没有全局 CSS 无法静态展开，本地 UI 基础组件（Button 等）自行用 React state 处理 hover，列表项等原生元素的少量 hover 视觉在接入主 App 前可做一轮有针对性补强（用 React state 而非 Tailwind）。
  2. **Radix UI → 本地 ui/ 组件**：它们是受控/非受控 React 组件，接受上游传入的 props 形状（如 DropdownMenu 的 onSelect(event) 支持 event.preventDefault()、Select 泛型 onValueChange、SegmentedControl 的 items/value/onValueChange 签名）。保留这些接口可让上游组件文件保持原样，不需要改写交互状态流。
  3. **TanStack Query → queryRuntime.ts**：上游 SessionManagerPage 与 query/sessions.ts 仍使用 useQuery / useMutation / useQueryClient / queryClient.invalidateQueries 等调用形态。修改 queryRuntime 时必须保留上游依赖的语义：queryKey 结构共享与缓存键序列化、['sessions'] 列表缓存键（与页面缓存更新/失效共用）、mutationKey 对应的 useIsMutating 跨组件锁定（正文搜索开关依赖它在 remount 后仍能防并发切换）、AbortSignal 传递给 queryFn 并在新请求时 abort 旧请求。
  4. **TanStack Virtual → virtualizer.ts**：保持实例引用稳定（避免上游 useEffect 依赖 listVirtualizer 时死循环）并提供 getVirtualItems/getTotalSize/measure/scrollToIndex/measureElement/range/scrollOffset 字段，Item 包含 start/end/size。
  5. **lucide-react → icons.tsx**：28 个同名 16×16 stroke SVG 导出（currentColor，符合根图标规则，尺寸由内联 style 覆盖）。
  6. **react-i18next → 本地 i18n.ts**：静态英文词典 + 简单 {{param}} 插值，数据源自上游 en.json 的 sessionManager/common/usage 段。不要改回中文 defaultValue，也不要引入 i18next。
  7. **@codemirror/lang-markdown → react-markdown**：SessionMarkdown.tsx 用 filebox 已有的 react-markdown + remark-gfm（它们已经在根 package.json 和 Vite markdown vendor chunk 中），避免再引入 Lezer/CodeMirror 解析器。它保留了对调用方要求的导出与 props，链接与本地路径 chip 行为尽量贴近上游。
  8. **宿主级 scoped reset（frontend/src/index.css 中的 `[data-session-manager-host]` 规则）**：移植组件按 Tailwind preflight 语义书写，内联样式假定普通 `<button>` 没有浏览器默认的 ButtonFace 背景和 outset 边框。filebox 宿主没有 preflight，因此 index.css 里加了一条只作用于 Session Manager 宿主内的 button reset（background transparent、border 0、font/color inherit、appearance none），以及同作用域的 input/textarea 字体颜色继承。不要删除或扩大到全站：删掉后 SessionItem 的全行透明打开按钮会盖住会话标题、项目分组头会重新出现 UA 边框，普通按钮字体也会回退为系统默认；也不要把它改成颜色令牌。原生表单元素仅有 SearchField 与阅读器 Find 两个 `<input>`（无 `<select>`/`<textarea>`）：SearchField 用 fieldClass 的内联边框/底色/字体，Find 输入框保留 UA 边框与底色、字体颜色由本作用域规则继承。

## 7. 只读删除按钮的处理取舍
- 列表与阅读器里原有的「删除会话」交互代码在源码中基本保留（减少上游 diff），但前端不会发任何删除请求：单条删除走 useDeleteSessionMutation 直接 reject 并弹出英文只读提示，批量删除走 sessionsApi.deleteMany 返回每项 success: false 和英文原因，后端的公开删除入口同样拒绝执行。
- 这是**双重保险**（前端不发请求 + 后端也不执行删除），目的是在后续 sync 时不用在上百行批量选择/缓存清理代码里制造巨大删除块。若后续产品决定完全隐藏删除按钮，应在对应的 JSX 块外层用成对注释标记注明「Deleted session deletion UI (read-only filebox)」后再移除。

## 8. 头注、标记与同步后更新 commit 规则
- **逐文件头注**：本目录所有 .ts / .tsx 源文件（包括自写的 ui/、compat/、支撑模块和测试文件）第 1 行起都要标注版本（当前 v4.0.67）与完整 commit；新写的自写模块注明 Source baseline 与 commit 即可，但要说明是自定义实现。
- **<FILEBOX_SPECIFIC_CODE> 标记**（大小写与拼写固定为该标签名）：
  - 所有对上游逻辑的修改/替换和删除块用成对标记包围（TS 顶层用 //，参数/对象内部用 /* */，JSX 子节点位置用 {/* */}）。纯删除处在标记之间写明删掉了哪些上游 props、函数、按钮或模块（用注释文字描述，不要在说明文字里写单个未配对的尖括号标签字面量，避免后续计数检查误报）。
  - 自动转换生成的密集行内标记不要为了好看随意删改半侧；开标签数与闭标签数在提交前应保持相等，且文件 tsc 语法检查通过。
- **每次 sync 必须完成**：
  1. 对照上游新旧 commit 做 diff：只把未标记区域的变更合入本地；标记内是 filebox 自定义替代层，保留它们并用本文档记录的契约核对接口是否仍兼容上游新 props。
  2. 若上游新增了**恢复启动**或**中文文案**或 **Tauri 调用**或 **cc-switch 存储**代码，按本文件的裁剪边界剔除/替换并打上标记，而不是原样合入；但上游新增的 **middot · 分隔符照常保留**（见第 2 节用户豁免）。
  3. **同步后同一批次更新所有版本/commit 记录**：根 AGENTS.md 的 Source Commit Field、本目录所有文件头注、本目录 README.md、本 AGENTS.md 顶部 Source baseline，以及后端 crates/session_manager 对应字段。
  4. 运行验证（全部必须通过）：在 frontend/ 下运行 ./node_modules/.bin/tsc -p tsconfig.app.json --noEmit（项目使用 tsconfig.app.json 配置），运行 sessionManager 的 vitest 测试，运行 npm run build，并确认 frontend/package.json 未改动、生产 dist 产物未引入任何被禁第三方库。
