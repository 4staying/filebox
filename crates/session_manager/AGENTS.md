<!-- Source baseline: farion1231/cc-switch v4.0.67, commit 60e977cdca622636e9b0a7400de2b8a85625a070 -->

# Backend session_manager 本地规则与设计考量（AGENTS.md）

本文件适用于 **crates/session_manager/** 整个目录（src/、tests/、README.md 等全部文件），是对根 AGENTS.md 的目录级细化。凡本文件明确标注为「用户明确决定」的约定，在该目录内优先于根规则的一般性表述；filebox 的只读与安全红线则与根规则完全一致、不可放宽。

## 1. 总体设计取舍：非裁剪点尽可能贴近上游，便于持续 sync
- 本模块的长期定位是**跟踪上游升级（sync）的移植模块**，而不是一次性重写后分叉。凡未被明确裁剪的代码，都应尽量保持上游原貌：
  - 文件边界与目录层级：上游内部代码放在 src/session_manager/ 下，保持所有 crate::session_manager::... 内部路径原样成立，让逐行 diff 干净可读。
  - 函数签名、控制流、并发扫描模型（19 个 provider 并发扫描）、缓存策略、分块阈值、SQLite FTS 全文索引语义、ContentRef / ImageRef 引用模型、解析与容错顺序都沿用上游设计，不擅自「重构得更漂亮」。
  - 上游的外部 glue 依赖（路径解析、设置开关、锁恢复、用量辅助纯函数）通过本 crate 根部的同名兼容模块（config.rs、settings.rs、scope.rs、各 *_config.rs、services/ 等）承接，而不去大面积改写 provider 内的调用点。
  - 不做顺手格式化（不跑 cargo fmt / rustfmt 全量重排），不随意改变公开字段名或序列化命名，避免制造纯格式 diff。

## 2. 存储设计：自有存储全部使用 filebox 存储，严格区分「自有存储」与「数据源」
- 用户明确要求「cc-switch 的存储要变为 filebox 的存储」，因此严格区分两类路径：
  1. **cc-switch 私有存储（禁止读取，sync 不得带回）**：~/.cc-switch 目录、cc-switch 的 settings.json、cc-switch 应用配置目录、CC_SWITCH_* 环境变量（含测试变量 CC_SWITCH_TEST_HOME）。代码中均已清除（test_home_override 恒为 None）。
  2. **被浏览的会话数据源（保留只读扫描）**：~/.claude、~/.codex、~/.dsh、~/.gemini 等**各 AI 工具自身写入的会话记录目录**及其官方环境变量（CLAUDE_CONFIG_DIR、CODEX_HOME、DSH_HOME、XDG_DATA_HOME 等）。它们是本功能要展示的数据本身，不属于 cc-switch 存储。
- **模块自身的持久化数据**（索引与设置）统一放在 filebox Agent 数据目录下：
  - 目录解析规则与 crates/agent/src/config.rs 完全一致：显式传入 Agent 的 data_dir（推荐接入时调用 SessionManagerService::with_data_dir(config.data_dir)），或环境变量 FILEBOX_AGENT_DATA_DIR，或 dirs::data_local_dir()/filebox。
  - 模块根目录：**<data_dir>/session_manager/**。
    - session-index.db（含 -wal / -shm）：全文搜索索引，属于可重建的本地缓存；
    - settings.json：模块设置（sessionContentSearchEnabled、providerConfigDirs 目录覆盖），通过 storage.rs 临时文件原子替换并设 0600 权限；
    - agy/：agy key profile 扫描根（替代上游 ~/.cc-switch/agy），仅在存在时扫描，不读 cc-switch 目录。
- 写入边界：模块自有数据只允许写入上述 <data_dir>/session_manager/ 内部，绝不向用户目录或会话源目录写文件。

## 3. 去 Tauri 与自定义 protocol 接口的设计考量
- 上游是 Tauri 桌面应用：命令用 #[tauri::command] + invoke，正文流用 Channel，索引进度用 Emitter 发事件，保存文件弹系统对话框。filebox 架构是浏览器经 Hub 访问 Agent，Tauri 不存在也不应引入。
- 采用三层解耦：
  1. **线协议层（crates/protocol/src/session_manager.rs）**：纯 Serde DTO（SessionManagerRequest / SessionManagerResponse / SessionTranscriptChunk 等），camelCase 字段、snake_case tag，不依赖 Agent 或桌面类型，未来可直接映射到 WSS 消息或 Hub HTTPS 接口。
  2. **服务层（src/service.rs 的 SessionManagerService，替代上游 commands/session_manager.rs）**：
     - 同步阻塞方法用于放入 spawn_blocking，并提供 list_sessions_async / search_session_content_async 等异步封装；
     - stream_session_messages(..., on_chunk) 用**回调推送分块**替代 Tauri Channel，便于映射到真实流式传输（WSS 分帧 / SSE / NDJSON）；handle_request 单信封方法把 chunks 聚合进 Response::Transcript，供简单 JSON 请求/响应使用；
     - 索引进度通过 on_status 回调或 session_index_status() 查询获取，不再广播桌面事件。
  3. **安全与载荷契约**：ContentRef 与 ImageRef 是不透明 JSON 引用，前端不解析、原样回传，后端必须经过 content::validate_source 与 resolve_content_ref 做归属校验——**绝不能绕过 validate_source 按前端传来的偏移直接读文件**。turns / messages 用 JSON 值承载以保留上游自定义 Serialize（有 blocks 时省略冗余 content，显著降低大载荷）。
- 依赖取舍：为减少外部依赖并避免离线缓存缺失，copilot.rs 的 workspace.yaml 用扁平 YAML 标量解析替代 serde_yaml；新增 crate 依赖前先确认缓存与必要性，严禁引入任何 tauri* crate。
- 网络边界：会话文件在 Agent 机器上，**扫描与读取必须在 Agent 侧执行**，Hub 只做鉴权后的转发代理，不能把会话扫描放到 Hub 本机路径上跑。Sessions 按需使用独立的出站 WebSocket，主通道只传建连票据及建连失败通知，避免会话传输占用文件预览和端口转发的队列。

## 4. 只读与远程安全红线（遵循 filebox 架构）
- **会话文件删除硬禁用**：公开 delete_session / delete_sessions 在标记内直接返回拒绝；config.rs 的 write_json_file / atomic_write* 返回错误；protocol 枚举中没有 delete 或 launch 变体。provider 内残留的删除辅助函数仅为上游 diff 保留源码（crate 根 allow(dead_code)），公开入口不可达——**不要为了消除 dead code 去清理它们，更不能接回协议或路由**。
- **不启动外部程序/终端**：terminal/mod.rs 仅保留纯字符串引号转义 shell_escape 用于 resume_command 文本元数据，启动函数与系统 shell 调用已删除。绝不在 Agent 上执行 resume_command。
- Markdown 导出 export_session_markdown 只净化文件名并返回 {fileName, content}，由前端浏览器下载，不在服务端写用户指定路径。
- 测试策略：上游 49 处内联 #[cfg(test)]（约 1.5 万行）因耦合 cc-switch test_support / Tauri 且含大量中文测试夹具而移除，均留有删除行数与原因的标记。替代集成测试在 tests/read_only_storage.rs，重点守护「只写 data_dir/session_manager、绝不删除文件」底线，新增测试必须保持沙箱隔离（使用临时 data_dir，不改真实 HOME）。

## 5. 文案语言策略：用户文案英文，代码注释保留中文
- **用户可见文案与错误字符串一律英文**：面向调用方的错误信息、日志消息、计数格式串全部使用英文，生产字符串字面量中的中文残留已清零；后续新增任何错误/返回字符串同样必须英文。
- **代码注释中的中文刻意保留**：注释不进入 UI，保留上游原中文注释可以大幅减少与上游逐行对比时的噪音。不要为了「全英文」去批量翻译注释；新增注释中英文均可。

## 6. 头注、FILEBOX 标记与同步后 commit 更新规则
- **逐文件头注**：本目录下所有源码与测试文件第 1 行起必须包含来源版本（当前 v4.0.67）和完整 commit（自写兼容文件写明基线版本与 commit，并注明是自定义实现）。任何修改不得删掉文件头。
- **成对标记（统一字面量）**：
  - 标签文本固定为 FILEBOX_SPECIFIC_CODE（带尖括号时形如 <FILEBOX_SPECIFIC_CODE> 与闭合标记）；修改或替换代码段必须被开标签与闭标签成对包围（行级 // 注释或行内 /* */ 注释）。未标记代码区的改动要补标记。
  - **纯删除**处不要保留被删代码，而是在一对开/闭标记注释之间写明删除了什么（具体函数/命令/模块名、大致行数、原因）。
  - **避免污染配对计数**：说明文字中不要单独出现一个没有配对的尖括号开标签字面量；如需在文档中描述规则，用「FILEBOX_SPECIFIC_CODE 标记」文字表述。提交前可检查开闭标签计数为 1:1。
- **每次 sync 后的必做事项**：
  1. 对比新旧上游 commit，合入未标记区的上游改动；保留标记内的 filebox 替代实现；对删除标记处上游的新改动人工评估是否需同步进保留的替代逻辑。
  2. 确认未回退本文件第 2–5 条的任何约束。
  3. **在同一批变更中更新全部来源版本/commit 记录**：根 AGENTS.md 的 Source Commit Field、本目录所有文件头注、本目录 README.md（首行与来源段）、本 AGENTS.md 头部来源基线，以及前端 session_manager 目录下对应字段。
  4. 跑验证：cargo check -p filebox-session-manager、cargo test -p filebox-session-manager、cargo check --workspace。
