<!-- Source: farion1231/cc-switch v4.0.67, commit 60e977cdca622636e9b0a7400de2b8a85625a070, https://github.com/farion1231/cc-switch -->

# session_manager（后端会话管理模块）

本目录的目录级开发规则、设计取舍与 sync 纪律见同目录 [AGENTS.md](AGENTS.md)，后续修改或同步本模块前必读。

## 来源与版本
- 上游版权和 MIT 许可见 [NOTICE](../../NOTICE) 和随前端分发的 [NOTICE-adapted.txt](../../frontend/public/NOTICE-adapted.txt)。同步时一并核对版权、版本和提交号。
- 在仓库根目录执行 `python3 scripts/check_session_upstream.py` 可从 `_reference` 的固定提交核对文件头、标记配对以及未标记代码行的顺序。行内替换和删除仍需按文件映射人工复核。
- 上游仓库：https://github.com/farion1231/cc-switch（main 分支）
- 上游版本：**v4.0.67**
- 上游 commit：**60e977cdca622636e9b0a7400de2b8a85625a070**
- 本地位置：crates/session_manager；Cargo package 名为 filebox-session-manager（遵循 filebox 命名），[lib] name = "session_manager"（Rust crate 与模块名为 session_manager）。
- 上游内部代码置于 src/session_manager/，保持上游 crate::session_manager::... 内部路径不变，便于后续逐行同步。对外统一入口为 crate 根导出的 **SessionManagerService**（以及 storage 模块）。

## 文件映射
| 上游来源（v4.0.67） | 本地位置 | 说明 |
|---|---|---|
| src-tauri/src/session_manager/（7 个顶层 .rs + 25 个 provider + terminal/mod.rs） | src/session_manager/（共 33 个 .rs） | 扫描、解析、模型、缓存、全文索引；核心逻辑原样保留 |
| src-tauri/src/session_manager/terminal/mod.rs | src/session_manager/terminal/mod.rs | 仅保留纯字符串转义 shell_escape 供 resumeCommand 文本元数据使用；所有终端启动代码已删除 |
| src-tauri/src/{codex_rollout_file.rs, codex_state_db.rs, kimi_session.rs} | src/ 同名文件 | provider 依赖的上游本地读取辅助模块 |
| src-tauri/src/commands/session_manager.rs | src/service.rs（自定义替代） | 整个 Tauri 命令文件未照搬，替换为传输无关服务；具体删除项见 service.rs 顶部标记块 |
| search/tests/cancellation.rs、commands/session_manager_tests.rs | 未提取 | 测试夹具依赖 cc-switch 测试环境与 Tauri；同时移除了源文件内 49 处 #[cfg(test)] 块（约 15,049 行），均留删除标记 |
| src/ 顶层各 *_config.rs 等小型兼容模块、src/storage.rs、src/config.rs、src/settings.rs | 同名本地模块 | filebox 自写的路径/开关/存储适配（头注同样标明基线 commit 与版本） |
| 自定义线协议 | crates/protocol/src/session_manager.rs | 自定义 SessionManagerRequest、SessionManagerResponse、SessionTranscriptChunk 等 |

## 存储：全部改用 filebox 存储
- 自有模块根目录：**<data_dir>/session_manager/**。其中 <data_dir> 解析规则与 crates/agent/src/config.rs 完全一致：优先环境变量 FILEBOX_AGENT_DATA_DIR，否则 dirs::data_local_dir()/filebox。推荐 Agent 启动时调用 SessionManagerService::with_data_dir(config.data_dir) 显式传入 Agent 配置目录。
- 全文搜索 SQLite 索引：**<data_dir>/session_manager/session-index.db**（替代上游 ~/.cc-switch/session-index.db）。
- 模块设置 JSON：**<data_dir>/session_manager/settings.json**（保存 sessionContentSearchEnabled 与 provider 目录覆盖 providerConfigDirs）。不读写 cc-switch 的 settings.json。
- 代码不访问 ~/.cc-switch，也不读取任何 CC_SWITCH_* 环境变量（test_home_override 恒为 None，agy.rs 的 CC_SWITCH_TEST_HOME 分支已删除）。
- 被浏览的数据源：各 AI 工具自身的会话记录目录（如 ~/.claude/projects、~/.codex/sessions、~/.dsh/sessions、~/.gemini 等）是原生会话数据，继续只读扫描，不属于 cc-switch 存储。

## 去 Tauri 与自定义 protocol 接口
- 已删除的 Tauri 内容：所有 #[tauri::command]、Channel / InvokeResponseBody / IpcResponse / Response IPC 类型、tauri::async_runtime、AppHandle、Emitter（session-index-status 事件）、tauri-plugin-dialog 保存对话框、host_open 定位、launch_session_terminal 与终端启动相关函数。代码中 Tauri API 引用为 0。
- 自定义接口在 crates/protocol/src/session_manager.rs（强类型 camelCase 字段、snake_case tag）。SessionManagerService 提供传输无关同步方法与异步封装、回调式流式输出 stream_session_messages（替代 Tauri Channel）、索引进度回调（替代 Tauri 事件）以及 handle_request 单信封分发。
- ContentRef / ImageRef 按上游契约作为不透明 JSON 原样回传；turns / messages 保留上游自定义 Serialize。图片提供 get_session_image 返回原始 Vec<u8>（JSON 信封中则为 base64）。
- 为减少外部依赖（并避免工作区外下载），copilot.rs 的 workspace.yaml 读取改为扁平字符串解析，去掉了 serde_yaml。
- Agent 端入口为 `crates/agent/src/connection/session_manager.rs`，Hub 端入口为 `crates/hub/src/session_proxy.rs`。浏览器只访问带鉴权和 CSRF 校验的 `POST /api/agents/{agent_id}/session-manager`。Agent 在本机扫描和解析，Hub 按块转发，正文通过 `read_session_transcript_page` 分页。
- Sessions 使用独立的出站 WebSocket。主连接只交换一次性票据和建连失败通知，文件读取队列、端口转发隧道、主连接的取消机制都不参与会话内容传输。每次 Agent 注册最多有两个并行会话请求，Agent 同时最多执行两个请求工作任务，其中列表扫描最多一个。已进入原生阻塞调用的任务在实际返回前仍占用名额。
- 两条 Sessions 连接仍共享物理链路。文件读取或端口转发繁忙时，Agent 按近期前台发送速率的约 1/32 调节会话发送速度，两条连接共用 8 KiB/s 的速率下限。消息分页目标从空闲时的 256 KiB 降至 32 KiB，单条大消息和页首元数据可超过目标。该策略只让会话发送端等待，无法保证链路满载时的前台延迟。
- Hub 和 Agent 的能力字段 `session_manager_data` 表示双方使用独立连接，浏览器看到的字段仍为 `session_manager`。滚动升级时，两端都更新后才开放 Sessions。网络要求和故障处理见 [Hub 与 Agent 安全模型](../../docs/hub-agent-security-model.md)。
- 分页响应的 `snapshot` 沿用上游缓存的源修改时间和长度。浏览器在版本变化时要求重新加载，避免混合不同版本的消息。该标识与缓存一样无法区分时间和长度均不变的改写。序列化消息总量超过上游缓存容量 96 MiB 时，阅读器会提示直接查看源文件，避免逐页重复解析全文。此限制只作用于会话分页。
- Agent 先保存关闭正文搜索的设置，再在同一个阻塞任务中清理 Filebox 索引。成功后以 `indexCleared` 确认清理，客户端断线不影响已开始的清理。写入和清理是两个磁盘操作，清理失败会报告错误。

## 只读安全边界（遵循根 AGENTS.md 硬规则）
- **会话文件删除被禁用**：公开 delete_session / delete_sessions 直接返回错误；config::write_json_file / atomic_write* 返回拒绝错误；protocol 无删除会话、启动终端请求。provider 内同名删除辅助函数仅为上游同步 diff 保留源码，但公开入口已截断不可达。
- Markdown 导出不调用系统保存对话框、不在服务端写文件，只净化文件名并返回 {fileName, content}，由前端浏览器下载。

## 文案与来源标记规范
- 生产代码中的中文错误提示、索引日志、计数文案全部替换为英文（字符串字面量中中文残留为 0）；代码注释里的中文保留，以降低后续同步 diff 噪音。
- 每个文件第 1 行起标注了来源版本 v4.0.67 与 commit；本 README 首行同样标明来源。
- **修改/删除标记**：所有被修改、替换、删除的代码位置都有包含 <FILEBOX_SPECIFIC_CODE> 的成对标记（行级 // <FILEBOX_SPECIFIC_CODE> ... // </FILEBOX_SPECIFIC_CODE>，内联 /* <FILEBOX_SPECIFIC_CODE> */ ... /* </FILEBOX_SPECIFIC_CODE> */）。删除处不保留被删代码，只在标记之间写明删除了哪些函数、组件、API 或行数。未标记代码与上游对应内容保持一致。

## 后续 sync 与 commit 更新规则
1. 将上游参考仓库拉取到目标新 commit，确认 package.json / src-tauri/Cargo.toml 版本号。
2. 对照上游差异：**未标记区域**按上游变更同步；**标记对内**的 filebox 替代实现保留。对删除标记记录的原函数，若上游有修改，人工评估是否需并入现有替代逻辑。
3. 同步不得带回：Tauri、cc-switch 私有存储（~/.cc-switch 或 CC_SWITCH_*）、文件删除/终端执行路径、中文 UI 文案、Tailwind/Radix/TanStack 依赖。
4. **同步完成后更新所有来源标识中的 commit 与版本号**：更新本 crate 所有文件头注、本 README 首行和「来源与版本」段、前端 frontend/src/components/session_manager 下文件头注与其 README、以及根 AGENTS.md 的「Session Manager Extraction & Upstream Sync」小节中的版本/commit 字段。
5. 验证：cargo check -p filebox-session-manager、cargo test -p filebox-session-manager，以及前端 npx tsc --noEmit -p tsconfig.app.json 与 vitest。
